import { join } from "node:path";
import type { ElementHandle, Frame, Page, Request, Response } from "playwright";
import { axInfo, call, handleFor } from "../browser/call.ts";
import { loadPage } from "../browser/session.ts";
import { bodyOf } from "../browser/session.ts";
import { readDecision, runReads } from "../lib/reads.ts";
import { isWriteOrigin, runWrites } from "../lib/writes.ts";
import { slugForUrl } from "../lib/canonical.ts";
import { fittingTestValue, readConstraints } from "../lib/fitting-value.ts";
import { REGULAR_PATH, type FormErrorState } from "../lib/rundata.ts";
import { TEST_VALUES } from "../session/safety.ts";
import { contextState, SETTLE_MS, where, type Described } from "./activate.ts";
import { spokenByItself, startListening, stopListening } from "./methods/speech.ts";

interface Field extends Described {
  type: string | null;
  required: boolean;
  ariaInvalid: boolean;
  nativeInvalid: boolean;
  validationMessage: string | null;
  describedBy: string | null;
  autocomplete: string | null;
  value: string | null;
}

/** How a field looks, from `fieldLooks` in the page. */
export interface FieldLook {
  look: Record<string, string | null>;
  focused: boolean;
  /** The visible text of the field's group, its label and what it names with aria-describedby. */
  text: string[];
}

/**
 * The attempts after which a changed look can be an error shown by colour alone. After valid values a
 * field may turn green: that is no error, so those attempts are not compared.
 */
const LOOK_COMPARED: ReadonlySet<string> = new Set(["leeg verstuurd", "ongeldige invoer"]);

/**
 * The fields whose look after a submission differs from how they looked before the first attempt,
 * while nothing else says something is wrong with them: no aria-invalid, no invalid state of the
 * browser, and no new text in their group, label or description. `invalid` says per field whether it
 * is listed as invalid already. Both looks are read without focus and with the pointer away; a field
 * that still had focus in one of them is left out altogether, because whatever changed may be its
 * focus indicator. Empty when the number of fields changed: the form was built anew and fields can no
 * longer be paired. The look before the first attempt is the one compared with, also for invalid
 * input: a field that turns red when it is left (on blur) counts, and the red of an attempt before
 * that went away again does not.
 */
export function lookOnlyChanges(pristine: FieldLook[], after: FieldLook[], invalid: boolean[]): { index: number; changes: string[] }[] {
  if (pristine.length !== after.length) return [];
  const found: { index: number; changes: string[] }[] = [];
  for (const [index, now] of after.entries()) {
    const was = pristine[index]!;
    if (invalid[index] || was.focused !== now.focused || now.focused) continue;
    const known = new Set(was.text);
    if (now.text.some((chunk) => !known.has(chunk))) continue;
    const changes = Object.keys(now.look)
      .filter((property) => now.look[property] !== was.look[property])
      .map((property) => `${property}: ${was.look[property] ?? "geen"} -> ${now.look[property] ?? "geen"}`);
    if (changes.length > 0) found.push({ index, changes });
  }
  return found;
}

/** How the fields of a form look with the pointer away from them, read without focus (see `fieldLooks`). */
async function readLooks(page: Page, formRef: number, blur = true): Promise<FieldLook[] | null> {
  await page.mouse.move(0, 0).catch(() => undefined);
  return call<FieldLook[] | null>(page, "fieldLooks", formRef, blur).catch(() => null);
}

interface FormReport extends Described {
  fields: Field[];
  submit: Described | null;
  action: string | null;
}

export interface FormProbeOptions {
  /** Label of the page in dossiers and reports. */
  label: string;
  url: string;
  /** Directory that the screenshot paths in the result are relative to. */
  outDir: string;
  /** Trigger that revealed the form, or null when it is on the page itself. */
  openedVia: string | null;
  /** How many WebSocket messages the browser has held back so far. */
  socketMessagesBlocked: () => number;
  /**
   * Whether a submission really reaches the server: only on a test environment where the run
   * may write. Left out, the permission of the run decides for the origin of the page.
   */
  writes?: boolean;
  /**
   * Bring the page back to the page under test after a submission took it elsewhere, in the
   * state a probe expects (whatever covers the page closed). Left out, the page is loaded again.
   */
  restore?: (page: Page) => Promise<void>;
  /**
   * Take a form on before its first attempt: false when it was already tried elsewhere, on another
   * page or in another window of the same run. Such a form is left alone, so it is not sent twice.
   * Left out, every form is tried.
   */
  claim?: (form: FormErrorState) => boolean;
  /**
   * Called for each form as soon as the probe is done with it, before the next one starts. A probe
   * that runs out of time halfway takes its results with it; with this, the caller keeps what was
   * finished and hands only the rest back (#723).
   */
  onDone?: (form: FormErrorState) => void;
  /**
   * Called as soon as an attempt of a form sends a request that can change something. The answer
   * can take seconds, and a step that runs out in that time must not hand the form to another page:
   * the site could get the same submission twice (#723). A request that is then refused or dropped
   * keeps the form taken as well: that costs a try, it never sends twice.
   */
  onSend?: (form: FormErrorState) => void;
}

/** The kind of fixed test value a server will accept, by the type of the field: the fixed test values of a session, so that what reaches a person says it comes from loep. */
const VALID_KINDS: Record<string, string> = { email: "email", tel: "phone", url: "url", number: "number", date: "date" };

type Attempt = FormErrorState["attempts"][number];
type Input = "leeg verstuurd" | "ongeldige invoer" | typeof REGULAR_PATH | "geldige testwaarden";
const NAVIGATION_WAIT_MS = 10_000;
/** Why an attempt has no outcome although it left: the run itself closed the page, because the step ran out of time (#723). */
const STEP_ENDED_NL = "de stap liep af op zijn tijdslimiet voordat de proef dit kon aflezen";
const SHOT_NAMES: Record<Input, string> = { "leeg verstuurd": "leeg", "ongeldige invoer": "ongeldig", [REGULAR_PATH]: "gewoon", "geldige testwaarden": "geldig" };

/** The kind of fixed test value for a field: by its type, and for a plain text field by what it says it expects. */
function validKind(field: Field, byHint: boolean): string {
  const byType = VALID_KINDS[field.type ?? ""];
  if (byType) return byType;
  if (!byHint) return "text";
  const hint = (field.autocomplete ?? "").toLowerCase();
  for (const type of ["email", "tel", "url"]) if (hint.includes(type)) return VALID_KINDS[type]!;
  return hint.includes("postal-code") ? "postcode" : "text";
}

/** The fixed test value of that kind, fitted to the min, max, step, length and pattern of the field on the page. */
async function validValue(handle: ElementHandle<Element> | null, field: Field, byHint = true): Promise<string> {
  const kind = validKind(field, byHint);
  const constraints = handle ? await readConstraints(handle) : null;
  return constraints ? fittingTestValue(kind, TEST_VALUES, constraints) : TEST_VALUES[kind]!;
}

/**
 * Fill in what the form asks for and empty the rest. Returns the required fields the probe has
 * no value for (a file to upload), so that a refusal by the form is not read as a silent failure.
 */
async function fillRegularPath(page: Page, fields: Field[]): Promise<string[]> {
  const unfilled: string[] = [];
  for (const field of fields) {
    const handle = await handleFor(page, field.ref);
    const type = field.type ?? "";
    const typed = ["input", "textarea"].includes(field.tag) ? !["checkbox", "radio", "file", "range", "color"].includes(type) : field.tag !== "select";
    if (!field.required) {
      if (typed) await handle?.fill("", { timeout: 2000 }).catch(() => undefined);
      continue;
    }
    if (type === "checkbox" || type === "radio") await handle?.check({ timeout: 2000 }).catch(() => undefined);
    else if (field.tag === "select") {
      // The first choice that is a choice: an empty value is the invitation to choose.
      await handle
        ?.evaluate((select) => {
          const element = select as unknown as HTMLSelectElement;
          if (element.value !== "") return;
          const option = [...element.options].find((entry) => entry.value !== "" && !entry.disabled);
          if (!option) return;
          element.value = option.value;
          element.dispatchEvent(new Event("input", { bubbles: true }));
          element.dispatchEvent(new Event("change", { bubbles: true }));
        })
        .catch(() => undefined);
    } else if (type === "file") unfilled.push(where(field));
    else if (typed) await handle?.fill(await validValue(handle, field), { timeout: 2000 }).catch(() => unfilled.push(where(field)));
  }
  return unfilled;
}

/**
 * One submission of one form. Null when the form or its submit control is not on the page
 * (any more). The page may be another page afterwards: `navigated` says so, and what is
 * recorded then is what that page shows.
 */
async function attemptSubmit(page: Page, input: Input, formIndex: number, state: FormErrorState, real: boolean, options: FormProbeOptions, pristine: FieldLook[] = []): Promise<Attempt | null> {
  const { url, outDir, openedVia, socketMessagesBlocked } = options;
  // Look the form up again: every call re-registers elements.
  const current = (await call<FormReport[]>(page, "formsReport"))[formIndex];
  if (!current?.submit) return null;
  const formRef = current.ref;
  if (input === "ongeldige invoer") {
    const before = await contextState(page);
    for (const field of current.fields) {
      if (!["input", "textarea"].includes(field.tag)) continue;
      const handle = await handleFor(page, field.ref);
      await handle?.fill(field.type === "email" ? "geen-emailadres" : field.type === "url" ? "geen adres" : "x").catch(() => undefined);
      await page.keyboard.press("Tab");
    }
    await page.waitForTimeout(SETTLE_MS);
    // Entering a value and leaving the field must not move the user somewhere else (WCAG 3.2.2).
    const after = await contextState(page);
    state.changeOnInput = before === after ? "geen: adres en vensters bleven gelijk na invullen en verlaten van elk veld" : `na invullen veranderde de context: ${after}`;
  }
  if (input === "geldige testwaarden") {
    for (const field of current.fields) {
      const handle = await handleFor(page, field.ref);
      if (field.type === "checkbox" && field.required) await handle?.check({ timeout: 2000 }).catch(() => undefined);
      if (!["input", "textarea"].includes(field.tag) || ["checkbox", "radio", "file"].includes(field.type ?? "")) continue;
      await handle?.fill(await validValue(handle, field, false)).catch(() => undefined);
    }
    await page.waitForTimeout(SETTLE_MS);
  }
  let unfilled: string[] = [];
  if (input === REGULAR_PATH) {
    unfilled = await fillRegularPath(page, current.fields);
    await page.waitForTimeout(SETTLE_MS);
  }
  const sent: { method: string; path: string; status: number }[] = [];
  /** Every request the submission set in motion that can carry the form: a write, another page, or a call by a script. */
  const tried: string[] = [];
  let writesTried = 0;
  let leaving: Request | null = null;
  let navigations = 0;
  let blocked = 0;
  // A read request of the site model (a question to a search service) passes and is no write.
  const isWrite = (request: Request): boolean => request.method() !== "GET" && request.method() !== "HEAD" && readDecision(runReads(), request.method(), request.url(), request.headers(), bodyOf(request))?.pass !== true;
  let announced = false;
  const onRequest = (request: Request): void => {
    if (isWrite(request)) writesTried++;
    // The moment the submission leaves. What follows takes seconds, and a step that runs out in that
    // time must already know the form may have been sent, or another page sends the same thing again (#723).
    if (real && !announced && isWrite(request)) {
      announced = true;
      options.onSend?.(state);
    }
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) leaving = request;
    if (isWrite(request) || request.isNavigationRequest() || ["xhr", "fetch"].includes(request.resourceType())) {
      const target = new URL(request.url());
      // Never the query or the body: what was typed stays out of the record.
      tried.push(`${request.method()} ${target.origin === origin ? "" : target.origin}${target.pathname}`);
    }
  };
  const onResponse = (response: Response): void => {
    if (!real || !isWrite(response.request())) return;
    sent.push({ method: response.request().method(), path: new URL(response.url()).pathname, status: response.status() });
  };
  const onNavigated = (frame: Frame): void => void (frame === page.mainFrame() && navigations++);
  // Only a request that could change something counts: leaving a page also cuts off whatever it was still fetching.
  const onFailed = (request: Request): void => void (isWrite(request) && blocked++);
  const document = (): Promise<number> => page.evaluate(() => performance.timeOrigin);
  const chunksBefore = new Set(await call<string[]>(page, "textChunks"));
  const valuesBefore = JSON.stringify((await call<Field[]>(page, "fieldStates", formRef)).map((field) => field.value));
  const addressBefore = page.url();
  const origin = new URL(addressBefore).origin;
  const liveBefore = new Set(await call<string[]>(page, "liveRegionTexts"));
  const documentBefore = await document();
  const socketMessagesBefore = socketMessagesBlocked();
  page.on("request", onRequest);
  page.on("response", onResponse);
  page.on("framenavigated", onNavigated);
  page.on("requestfailed", onFailed);
  let navigated = false;
  let submitted = false;
  let unanswered = false;
  // A simulated screen reader listens from just before the click; it costs a few hundredths of a second per attempt.
  const listening = await startListening(page).then(() => true, () => false);
  try {
    const submit = await handleFor(page, current.submit.ref);
    submitted = (await submit?.click({ timeout: 2000 }).then(() => true).catch(() => false)) ?? false;
    await page.waitForTimeout(SETTLE_MS * 2);
    // The click counts as done when it set a request for another page in motion, also when that page is slow to come.
    if (leaving !== null) submitted = true;
    // A submission that asks for another page is waited for: reading a page that is being replaced fails.
    const pending = leaving as Request | null;
    if (pending && navigations === 0) {
      // A server that never answers must not hold the probe: the wait is limited. A page with a navigation
      // still under way cannot be read, so that navigation is then called off.
      const response = await Promise.race([pending.response().catch(() => null), new Promise<"late">((resolve) => setTimeout(() => resolve("late"), NAVIGATION_WAIT_MS))]);
      if (response === "late") {
        unanswered = true;
        const cdp = await page.context().newCDPSession(page);
        await cdp.send("Page.stopLoading").catch(() => undefined);
        await cdp.detach().catch(() => undefined);
      } else
      // "No content" is how a refused submission is answered; the page stays.
      if (response && response.status() !== 204 && navigations === 0) await page.waitForEvent("framenavigated", { predicate: (frame) => frame === page.mainFrame(), timeout: NAVIGATION_WAIT_MS }).catch(() => undefined);
    }
    if (navigations > 0) {
      await page.waitForLoadState("load", { timeout: 20_000 }).catch(() => undefined);
      await page.waitForTimeout(SETTLE_MS);
    }
    // An address that changed inside the same document (a hash, a script) leaves the form where it was.
    navigated = (await document()) !== documentBefore;
  } finally {
    page.off("request", onRequest);
    page.off("response", onResponse);
    page.off("framenavigated", onNavigated);
    page.off("requestfailed", onFailed);
  }
  blocked += socketMessagesBlocked() - socketMessagesBefore;
  // Null when the submission replaced the page: the reader went with the page it listened to.
  const heard = listening ? await stopListening(page) : null;

  const fieldsAfter = await call<Field[]>(page, "fieldStates", formRef);
  const cdpAfter = await page.context().newCDPSession(page);
  const invalidFields: Attempt["invalidFields"] = [];
  for (const field of fieldsAfter.filter((entry) => entry.ariaInvalid || entry.nativeInvalid)) {
    const info = await axInfo(cdpAfter, field.ref);
    invalidFields.push({ name: info?.name ?? null, describedBy: info?.description || null, browserValidation: field.nativeInvalid ? field.validationMessage : null });
  }
  const focus = await call<Described | null>(page, "focusState");
  const shot = join("states", `${slugForUrl(url)}-form${formIndex + 1}-${SHOT_NAMES[input]}${openedVia ? `-${slugForUrl(`https://x/${openedVia}`)}` : ""}.png`);
  await page.screenshot({ path: join(outDir, shot), animations: "disabled" });
  const chunksAfter = await call<string[]>(page, "textChunks");
  const newVisibleMessages = chunksAfter.filter((chunk) => !chunksBefore.has(chunk)).slice(0, 20);
  const liveRegionMessages = (await call<string[]>(page, "liveRegionTexts")).filter((chunk) => !liveBefore.has(chunk)).slice(0, 20);
  // Last, because reading the look takes focus away: compared with how the fields looked before the first attempt, after an empty or invalid submission on the same page only.
  const looksAfter = !navigated && pristine.length > 0 && LOOK_COMPARED.has(input) ? await readLooks(page, formRef) : null;
  const styleChangedOnly: NonNullable<Attempt["styleChangedOnly"]> = [];
  for (const { index, changes } of looksAfter ? lookOnlyChanges(pristine, looksAfter, fieldsAfter.map((field) => field.ariaInvalid || field.nativeInvalid)) : []) {
    const info = fieldsAfter[index] ? await axInfo(cdpAfter, fieldsAfter[index].ref) : null;
    styleChangedOnly.push({ name: info?.name ?? null, changes });
  }
  await cdpAfter.detach();
  // Without a test environment every request that can change something is refused, whatever the page was told.
  const requestBlocked = blocked > 0 || (!real && writesTried > 0);
  const present = new Set(chunksAfter);
  const pageChanged = navigated || page.url() !== addressBefore || [...chunksBefore].some((chunk) => !present.has(chunk)) || JSON.stringify(fieldsAfter.map((field) => field.value)) !== valuesBefore;
  return {
    input,
    submitted,
    requestBlocked,
    ...(real ? { sent } : {}),
    navigated,
    ...(unanswered ? { failed: `de server gaf binnen ${NAVIGATION_WAIT_MS / 1000} seconden geen antwoord op het versturen` } : {}),
    ...(navigated ? { urlAfterSubmit: page.url(), titleAfterSubmit: await page.title() } : {}),
    invalidFields,
    ...(looksAfter ? { styleChangedOnly } : {}),
    newVisibleMessages,
    liveRegionMessages,
    ...(heard ? { spokenByItself: spokenByItself([heard]) } : {}),
    focusAfterSubmit: focus ? `${focus.tag} "${focus.text.slice(0, 40)}" [${focus.region ?? "-"}]` : null,
    screenshot: shot,
    outcome: outcomeOf({
      request: requestBlocked ? "tegengehouden" : tried.length > 0 ? "verstuurd" : "geen",
      requests: [...new Set(tried)].slice(0, 5),
      message: newVisibleMessages.length > 0 || liveRegionMessages.length > 0 || invalidFields.length > 0,
      pageChanged,
      unfilled,
    }),
  };
}

type Outcome = NonNullable<Attempt["outcome"]>;

/** Say in one sentence what a submission led to. Nothing at all is the signal: the visitor cannot tell whether the form was sent. */
export function outcomeOf(seen: Omit<Outcome, "nothing" | "nl" | "unfilled"> & { unfilled?: string[] }): Outcome {
  const { unfilled = [], ...signals } = seen;
  const nothing = signals.request === "geen" && !signals.message && !signals.pageChanged;
  const parts: string[] = [];
  const requests = signals.requests.length > 0 ? ` (${signals.requests.join(", ")})` : "";
  if (signals.request === "verstuurd") parts.push(`het verzoek ging weg${requests}`);
  if (signals.request === "tegengehouden") parts.push(`het formulier wilde versturen${requests}; de bewaking hield het verzoek tegen, dus het antwoord van de server is niet gezien en een melding hierna kan van het tegenhouden komen`);
  if (signals.message) parts.push("er verscheen een melding of een veld werd als ongeldig gemarkeerd");
  if (signals.pageChanged) parts.push("de pagina veranderde");
  if (nothing) parts.push("er gebeurde niets: geen verzoek, geen melding en geen verandering van de pagina");
  if (unfilled.length > 0) parts.push(`voor ${unfilled.length} verplicht(e) veld(en) had de proef geen waarde (${unfilled.join(", ")}), dus een weigering kan daaraan liggen`);
  return { ...signals, nothing, ...(unfilled.length > 0 ? { unfilled } : {}), nl: parts.join("; ") };
}

/**
 * Submit every visible form empty, with invalid input, and the way a visitor does: what the
 * form asks for filled in with the fixed test values and everything else left empty. Each
 * attempt records whether it had an outcome at all. A request that can change something never
 * leaves the browser, unless the page is on a test environment where the run may write: then
 * each submission is really sent, one more follows with every field filled in, and what the
 * server answered is recorded with it. A request that was held back still shows that the form
 * submits. A submission that takes the user
 * to another page (a search form does) is recorded with where it went, and the probe goes back.
 */
export async function probeForms(page: Page, options: FormProbeOptions): Promise<FormErrorState[]> {
  const { label, url, openedVia } = options;
  const restore = options.restore ?? (async (left: Page): Promise<void> => void (await loadPage(left, url)));
  const results: FormErrorState[] = [];
  const keep = (form: FormErrorState): void => {
    results.push(form);
    options.onDone?.(form);
  };
  const real = options.writes ?? isWriteOrigin(runWrites(), page.url());
  const allInputs = ["leeg verstuurd", "ongeldige invoer", REGULAR_PATH, ...(real ? ["geldige testwaarden"] : [])] as Input[];
  const reports = await call<FormReport[]>(page, "formsReport");
  // The fields of every form are read before the first attempt: an attempt can load the page again, and the references of the forms after it then point into a page that is gone.
  const cdp = await page.context().newCDPSession(page);
  const fieldsPerForm: FormErrorState["fields"][] = [];
  // How the fields look before any attempt: a field that only loses the red of the attempt before has not changed look.
  const pristinePerForm: FieldLook[][] = [];
  for (const report of reports) {
    // Without taking focus away: a field with autofocus that checks itself when it is left keeps its focus, and is not compared.
    pristinePerForm.push((await readLooks(page, report.ref, false)) ?? []);
    const fields: FormErrorState["fields"] = [];
    for (const field of report.fields) {
      const info = await axInfo(cdp, field.ref);
      fields.push({ role: info?.role ?? field.tag, name: info?.name ?? null, required: field.required, type: field.type, invalidBeforeInput: field.ariaInvalid });
    }
    fieldsPerForm.push(fields);
  }
  await cdp.detach();
  for (const [formIndex, initial] of reports.entries()) {
    const fields = fieldsPerForm[formIndex]!;
    const state: FormErrorState = {
      page: label,
      form: where(initial),
      action: initial.action,
      openedVia,
      fields,
      submitControl: initial.submit ? `${initial.submit.tag} "${initial.submit.text.slice(0, 40)}"` : null,
      attempts: [],
    };
    if (options.claim && !options.claim(state)) continue;
    // A form that marks nothing as required has no path of its own to try: submitting it empty is that path.
    const inputs = initial.fields.some((field) => field.required) ? allInputs : allInputs.filter((input) => input !== REGULAR_PATH);
    // Whether this form's attempts send something on: what a step that runs out reports as submitted.
    let sentSomething = false;
    const watched: FormProbeOptions = options.onSend === undefined ? options : { ...options, onSend: (form: FormErrorState) => { sentSomething = true; options.onSend!(form); } };
    for (const input of inputs) {
      const attempt = await attemptSubmit(page, input, formIndex, state, real, watched, pristinePerForm[formIndex]!).catch((error: Error) => ({
        // A page that the run itself closed is no failure of the site: the step ran out while this attempt was under way.
        threw: page.isClosed() ? STEP_ENDED_NL : (error.message ?? String(error)).split("\n")[0]!,
        sentSomething,
        navigated: true,
      }));
      if (attempt === null) break;
      if ("threw" in attempt) {
        // The page did something the probe did not survive, such as going elsewhere halfway. Say so and go on with the rest.
        state.attempts.push({ input, submitted: attempt.sentSomething, requestBlocked: false, navigated: true, invalidFields: [], newVisibleMessages: [], liveRegionMessages: [], focusAfterSubmit: null, screenshot: null, failed: attempt.threw });
      } else state.attempts.push(attempt);
      // The submission took the user to another page; the next attempt, or the next form, starts from the page under test again.
      if (attempt.navigated) {
        // A form that a trigger revealed is not there after a reload: what was not tried stays untried.
        if (openedVia !== null) {
          keep(state);
          return results;
        }
        // No way back to the page: what was found so far is what there is.
        if (!(await restore(page).then(() => true, () => false))) {
          keep(state);
          return results;
        }
      }
    }
    keep(state);
  }
  return results;
}
