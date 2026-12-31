import { join } from "node:path";
import type { Dialog, ElementHandle, Frame, Page, Request, Response } from "playwright";
import { axInfo, call, handleFor } from "../browser/call.ts";
import { pictureFile } from "../browser/screenshot.ts";
import { loadPage } from "../browser/session.ts";
import { bodyOf, wasRefused } from "../browser/session.ts";
import { readDecision, runReads } from "../lib/reads.ts";
import { isWriteOrigin, runWrites, type WriteAccess } from "../lib/writes.ts";
import { sha256, slugForUrl } from "../lib/canonical.ts";
import { isLogout } from "../lib/login.ts";
import { fittingTestValue, readConstraints } from "../lib/fitting-value.ts";
import { isNotMeasured, measuredOr, orNotMeasured, type NotMeasured } from "../lib/not-measured.ts";
import { REGULAR_PATH, type ConfirmationStep, type FormErrorState } from "../lib/rundata.ts";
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
  return lookChanges(pristine, after, invalid).flatMap(({ newText, ...field }) => (newText.length === 0 ? [field] : []));
}

/** The same comparison, with the fields that got new text in their group, label or description as well: `newText` is that text. */
export function lookChanges(pristine: FieldLook[], after: FieldLook[], invalid: boolean[]): { index: number; changes: string[]; newText: string[] }[] {
  if (pristine.length !== after.length) return [];
  const found: { index: number; changes: string[]; newText: string[] }[] = [];
  for (const [index, now] of after.entries()) {
    const was = pristine[index]!;
    if (invalid[index] || was.focused !== now.focused || now.focused) continue;
    const known = new Set(was.text);
    const changes = Object.keys(now.look)
      .filter((property) => now.look[property] !== was.look[property])
      .map((property) => `${property}: ${was.look[property] ?? "geen"} -> ${now.look[property] ?? "geen"}`);
    if (changes.length > 0) found.push({ index, changes, newText: now.text.filter((chunk) => !known.has(chunk)) });
  }
  return found;
}

/** Whether any of the new text next to a field is in its accessible name or description, so that a screen reader reads it with the field. */
export function textIsLinked(newText: string[], spoken: (string | null | undefined)[]): boolean {
  const flat = (text: string): string => text.replace(/\s+/g, " ").trim().toLowerCase();
  const read = spoken.map((text) => flat(text ?? ""));
  return newText.some((chunk) => flat(chunk) !== "" && read.some((text) => text.includes(flat(chunk))));
}

/** How the fields of a form look with the pointer away from them, read without focus (see `fieldLooks`). */
async function readLooks(page: Page, formRef: number, blur = true): Promise<FieldLook[] | null | NotMeasured> {
  await page.mouse.move(0, 0).catch(() => undefined);
  return orNotMeasured("hoe de velden van het formulier eruitzien", call<FieldLook[] | null>(page, "fieldLooks", formRef, blur));
}

interface FormReport extends Described {
  fields: Field[];
  submit: Described | null;
  action: string | null;
}

/** What the markup of a form says about a step before sending, read by `confirmationFacts` in the page. */
export interface ConfirmationFacts {
  /** The names of every control that submits the form, hidden ones included. */
  submitNames: string[];
  /** The control that submits the form: the first one shown, else the first one (the hidden last step of a form in steps). */
  primarySubmit: string | null;
  /** Where the form sends to, as a full address. */
  actionUrl: string | null;
  /** Whether the control that submits says it opens a dialog (aria-haspopup="dialog", or aria-controls naming a dialog). */
  dialogTrigger: boolean;
  headings: string[];
  formName: string;
  textBefore: string;
  /** The label of a checkbox with which the user confirms, or null. */
  checkbox: string | null;
  /** A heading or control that announces a step to read back the input, with the control to change it; null when the form has none. */
  review: string | null;
  /** Whether an attribute of the form or its submit control calls confirm(). */
  inlineConfirm: boolean;
  hasPassword: boolean;
  search: boolean;
  method: string;
}

export interface FormProbeOptions {
  /** Label of the page in dossiers and reports. */
  label: string;
  url: string;
  /** Directory that the screenshot paths in the result are relative to. */
  outDir: string;
  /** Trigger that revealed the form, or null when it is on the page itself. */
  openedVia: string | null;
  /**
   * How many writes the run has refused so far that the browser does not see fail: socket messages, and
   * navigations that could change something, answered with "no content" so the page stays (#860).
   */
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
/**
 * What makes a form the same form on another page: where it sends to and the names of its fields. Two
 * forms that send to different addresses are never one form. A field without a name counts by its type
 * and place, so that two forms whose fields have no name are not taken for one.
 */
export const formKey = (form: Pick<FormErrorState, "fields" | "action">): string =>
  [form.action ?? "", ...form.fields.map((field, index) => field.name ?? `${index}:${field.type ?? field.role ?? "?"}`)].join("|");

/**
 * The part of the name of a picture of an attempt that says which form it is: by its key, not by its place on the page, so
 * that another form at that place in a later sweep does not write over it.
 */
export const formShotName = (form: Pick<FormErrorState, "fields" | "action">): string => `form-${sha256(formKey(form)).slice(0, 10)}`;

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
async function attemptSubmit(page: Page, input: Input, state: FormErrorState, real: boolean, options: FormProbeOptions, pristine: FieldLook[] | NotMeasured = []): Promise<Attempt | string> {
  const { url, outDir, openedVia, socketMessagesBlocked } = options;
  // Look the form up again: every call re-registers elements. Forms come and go between attempts (a notice, a menu),
  // so it is looked up by where it is and where it sends to, never by its place in the list. A form without fields is never
  // the one: an inserted sibling can move one (an "Intrekken" button posting to the same action) onto the path of this form.
  const current = (await call<FormReport[]>(page, "formsReport", true)).find((report) => where(report) === state.form && (report.action ?? null) === (state.action ?? null) && report.fields.length > 0);
  if (!current) return "het formulier stond bij deze poging niet meer op de pagina, of niet meer met dezelfde bestemming";
  if (!current.submit) return "het formulier had bij deze poging geen knop om te versturen";
  const formRef = current.ref;
  const actionPath = current.action?.split(" ")[1] ?? null;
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
  /**
   * A write that is the form going out (WCAG 3.3.4): to the action of the form, as a new page, or by a script of the
   * site itself. A count of the visit sent to another party on the same click (analytics) is not.
   */
  const isFormWrite = (request: Request): boolean => isWrite(request) && writeSendsForm({ url: request.url(), mainFrameNavigation: request.isNavigationRequest() && request.frame() === page.mainFrame(), resourceType: request.resourceType() }, origin, actionPath);
  let formWrites = 0;
  let formWriteElsewhere = false;
  let announced = false;
  const onRequest = (request: Request): void => {
    if (isWrite(request)) writesTried++;
    if (isFormWrite(request)) {
      formWrites++;
      if (new URL(request.url()).origin !== origin) formWriteElsewhere = true;
    }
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
    // The "no content" with which the run refuses a navigation looks like an answer of the server, and is none (#860).
    if (!real || !isWrite(response.request()) || wasRefused(response.request())) return;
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
  // For WCAG 3.3.4: what stands between the click and sending. The values typed in, to recognise a step that shows them again.
  const typedValues = (await call<Field[]>(page, "fieldStates", formRef))
    .filter((field) => field.tag === "textarea" || (field.tag === "input" && !["checkbox", "radio", "file", "hidden", "range", "color"].includes(field.type ?? "")))
    .map((field) => (field.value ?? "").trim())
    .filter((value) => value.length >= 3);
  const dialogsBefore = (await call<unknown[]>(page, "visibleDialogs")).length;
  const editBefore = new Set((await call<{ editControls: string[] }>(page, "reviewSignals", [], formRef)).editControls);
  const boxChecked = await call<boolean | null>(page, "confirmationBoxChecked", formRef);
  // The control that is actually clicked: whether it submits the form, and whether it or a script of its own decides where the form goes.
  const clicked = await call<{ submits: boolean; ownRoute: boolean; listens: boolean } | null>(page, "clickedControlFacts", current.submit.ref, formRef);
  const nativeDialogs: string[] = [];
  // A window of the browser itself is dismissed, never accepted: accepting a confirm() could send.
  const onDialog = (dialog: Dialog): void => {
    nativeDialogs.push(dialog.type());
    dialog.dismiss().catch(() => undefined);
  };
  const documentBefore = await document();
  const socketMessagesBefore = socketMessagesBlocked();
  let navigated = false;
  let submitted = false;
  let unanswered = false;
  // A simulated screen reader listens from just before the click; it costs a few hundredths of a second per attempt.
  const listening = await startListening(page).then(() => true, () => false);
  try {
    page.on("request", onRequest);
    page.on("response", onResponse);
    page.on("framenavigated", onNavigated);
    page.on("requestfailed", onFailed);
    page.on("dialog", onDialog);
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
      const response = await Promise.race([pending.response().catch(() => null) /* empty: the request failed, so no page is on its way */, new Promise<"late">((resolve) => setTimeout(() => resolve("late"), NAVIGATION_WAIT_MS))]);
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
    page.off("dialog", onDialog);
  }
  // A refused navigation fails in no browser: the run answers it with "no content" and counts it with the guard (#860).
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
  const shot = join("states", `${slugForUrl(url)}-${formShotName(state)}-${SHOT_NAMES[input]}${openedVia ? `-${slugForUrl(`https://x/${openedVia}`)}` : ""}.png`);
  await pictureFile(page, join(outDir, shot));
  const chunksAfter = await call<string[]>(page, "textChunks");
  const newVisibleMessages = chunksAfter.filter((chunk) => !chunksBefore.has(chunk)).slice(0, 20);
  const liveRegionMessages = (await call<string[]>(page, "liveRegionTexts")).filter((chunk) => !liveBefore.has(chunk)).slice(0, 20);
  // Last, because reading the look takes focus away: compared with how the fields looked before the first attempt, after an empty or invalid submission on the same page only.
  const compareLooks = !navigated && LOOK_COMPARED.has(input) && (isNotMeasured(pristine) || pristine.length > 0);
  const looksAfter = !compareLooks ? null : isNotMeasured(pristine) ? pristine : await readLooks(page, formRef);
  let styleChangedOnly: Attempt["styleChangedOnly"];
  const styleChangedWithText: NonNullable<Attempt["styleChangedWithText"]> = [];
  if (isNotMeasured(looksAfter)) styleChangedOnly = looksAfter;
  else if (looksAfter && !isNotMeasured(pristine)) {
    styleChangedOnly = [];
    for (const { index, changes, newText } of lookChanges(pristine, looksAfter, fieldsAfter.map((field) => field.ariaInvalid || field.nativeInvalid))) {
      const info = fieldsAfter[index] ? await axInfo(cdpAfter, fieldsAfter[index].ref) : null;
      if (newText.length === 0) styleChangedOnly.push({ name: info?.name ?? null, changes });
      else if (info) styleChangedWithText.push({ name: info.name ?? null, changes, newText: newText.slice(0, 5), linked: textIsLinked(newText, [info.name, info.description]) });
    }
  }
  await cdpAfter.detach();
  // Without a test environment every request that can change something is refused, whatever the page was told.
  const requestBlocked = blocked > 0 || (!real && writesTried > 0);
  const present = new Set(chunksAfter);
  const control = `${current.submit.tag} "${current.submit.text.slice(0, 40)}"`;
  const confirmation = confirmationSeen({
    nativeDialogs,
    dialogOpened: !navigated && (await call<unknown[]>(page, "visibleDialogs")).length > dialogsBefore,
    review: await call<{ editControls: string[]; valuesShown: number }>(page, "reviewSignals", typedValues, navigated ? null : formRef),
    editBefore,
    navigated,
    invalid: invalidFields.length > 0,
    newChunks: newVisibleMessages,
    wrote: formWrites > 0,
  });
  // Complete valid input: what a visitor fills in, with nothing left that the probe had no value for, and nothing marked invalid.
  const completeInput = invalidFields.length === 0 && (input === REGULAR_PATH || input === "geldige testwaarden") && unfilled.length === 0;
  if (confirmation) {
    confirmation.complete = completeInput;
    // A write counts as the form going out only from a control that submits it and goes where the form goes, not to another window.
    confirmation.submitControl = clicked?.submits === true && clicked.ownRoute === false;
    if (clicked?.listens) confirmation.listens = true;
  }
  if (confirmation?.seen === "write") {
    confirmation.elsewhere = formWriteElsewhere;
    confirmation.heldBack = requestBlocked;
    if (boxChecked !== null) confirmation.boxChecked = boxChecked;
  }
  const pageChanged = navigated || page.url() !== addressBefore || [...chunksBefore].some((chunk) => !present.has(chunk)) || JSON.stringify(fieldsAfter.map((field) => field.value)) !== valuesBefore;
  return {
    input,
    submitted,
    completeInput,
    requestBlocked,
    ...(real ? { sent } : {}),
    navigated,
    ...(unanswered ? { failed: `de server gaf binnen ${NAVIGATION_WAIT_MS / 1000} seconden geen antwoord op het versturen` } : {}),
    ...(navigated ? { urlAfterSubmit: page.url(), titleAfterSubmit: await page.title() } : {}),
    invalidFields,
    ...(styleChangedOnly ? { styleChangedOnly } : {}),
    ...(styleChangedWithText.length > 0 ? { styleChangedWithText } : {}),
    newVisibleMessages,
    liveRegionMessages,
    ...(confirmation ? { confirmation: { ...confirmation, control } } : {}),
    ...(isNotMeasured(heard) ? { spokenByItself: heard } : heard ? { spokenByItself: spokenByItself([heard]) } : {}),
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

/**
 * Whether a write that a click set in motion is the form going out: to the action of the form on its own
 * site, as a new page in the main frame, or a fetch or XHR to the site itself. A beacon or POST of a
 * tracking service on another origin is not, and a socket frame never comes here.
 */
export function writeSendsForm(write: { url: string; mainFrameNavigation: boolean; resourceType: string }, origin: string, actionPath: string | null): boolean {
  if (write.mainFrameNavigation) return true;
  let target: URL;
  try {
    target = new URL(write.url);
  } catch {
    return false;
  }
  if (target.origin !== origin) return false;
  return ["xhr", "fetch"].includes(write.resourceType) || (actionPath !== null && target.pathname === actionPath);
}
type SeenConfirmation = NonNullable<Attempt["confirmation"]>;

/** A new text that announces a step to read back the input (WCAG 3.3.4). */
const REVIEW_TEXT = /controleer|controleren|overzicht|samenvatting|nalezen|nakijken/i;
/** The name of a control that takes the user to a next step, not one that performs the transaction itself. */
const NEXT_STEP = /volgende|verder|doorgaan|ga door|controleer|naar (?:het )?overzicht|bekijk|stap \d/i;
/** Words for a transaction with a legal or financial consequence, or one that cannot be undone. */
const STRONG_WORDS = /\p{L}*(?:intrek|ingetrokken|betal|betaal|afreken|bestel|definitief|annuleer|annuler|opzeg|verwijder|onderteken|machtig|bezwaar|doneer|doneren|onherroepelijk)\p{L}*/giu;
/** Words for sending that are a transaction only when the text around the form names a consequence. */
const WEAK_WORDS = /\p{L}*(?:aanvragen|aanvraag|indienen|verzenden|versturen|insturen)\p{L}*/giu;
/** A consequence in the text before the form, as whole words: "geen kosten" is none, and "Europese" holds no euro. */
const CONSEQUENCE = /(?<!\p{L})(?:niet (?:meer )?(?:terug|ongedaan)\p{L}*|onherroepelijk\p{L}*|definitie(?:f|ve)|leges|(?<!geen )kosten|euro|€|verplicht (?:om )?te betalen|rechtsgevolg\p{L}*)(?!\p{L})/giu;

const wordsIn = (texts: string[], pattern: RegExp): string[] => [...new Set(texts.flatMap((entry) => [...entry.matchAll(pattern)].map((match) => match[0].toLowerCase())))];

/**
 * The words that make a form a transaction for WCAG 3.3.4: a strong word in the name of the control that
 * submits it, its name or a heading in it; or a word for sending there together with a consequence in
 * the text just before it. The other submit controls do not count: "Annuleren" next to "Opslaan" is no
 * transaction. A search form and a form with a password are none, and a form that reads (GET) neither,
 * unless it has fields and an attempt saw it write all the same.
 */
export function transactionWords(facts: ConfirmationFacts, seen: { fieldless?: boolean; wrote?: boolean } = {}): string[] {
  if (facts.search || facts.hasPassword) return [];
  if (facts.method === "get" && (seen.fieldless === true || seen.wrote !== true)) return [];
  const own = [facts.primarySubmit ?? "", facts.formName, ...facts.headings];
  const strong = wordsIn(own, STRONG_WORDS);
  if (strong.length > 0) return strong;
  const weak = wordsIn(own, WEAK_WORDS);
  if (weak.length === 0) return [];
  const context = [...wordsIn([facts.textBefore], STRONG_WORDS), ...wordsIn([facts.textBefore], CONSEQUENCE)];
  return context.length > 0 ? [...weak, ...context] : [];
}

/** Whether a form may really send: the page and the address it sends to must both be on a test environment where the run may write. */
export const mayWrite = (access: WriteAccess | null | undefined, pageUrl: string, actionUrl: string | null): boolean => isWriteOrigin(access, pageUrl) && (actionUrl === null || isWriteOrigin(access, actionUrl));

/** What one attempt showed between the click and sending; null when nothing of it. */
export function confirmationSeen(seen: { nativeDialogs: string[]; dialogOpened: boolean; review: { editControls: string[]; valuesShown: number }; editBefore: Set<string>; navigated: boolean; invalid: boolean; newChunks: string[]; wrote: boolean }): Omit<SeenConfirmation, "control"> | null {
  if (seen.nativeDialogs.includes("confirm")) return { seen: "nativeConfirm", detail: "een venster van de browser vroeg om bevestiging; de proef koos annuleren" };
  const newEdit = seen.review.editControls.filter((name) => seen.navigated || !seen.editBefore.has(name));
  // On a new page the input itself has to be there again: a page with a link to change something is not yet a step to check.
  const shows = seen.navigated ? seen.review.valuesShown > 0 : seen.review.valuesShown > 0 || seen.newChunks.some((chunk) => REVIEW_TEXT.test(chunk));
  if (!seen.invalid && newEdit.length > 0 && shows) return { seen: "reviewPage", detail: `de invoer werd getoond met een knop om te wijzigen (${newEdit.slice(0, 2).join(", ")})` };
  if (seen.dialogOpened && !seen.wrote && !seen.invalid) return { seen: "dialog", detail: "er opende een dialoog van de pagina zonder dat er iets werd verstuurd" };
  if (seen.wrote) return { seen: "write" };
  return null;
}

const originOf = (address: string | null | undefined): string | null => {
  try {
    return address ? new URL(address).origin : null;
  } catch {
    return null;
  }
};

/**
 * The step before sending of one form (WCAG 3.3.4). A form without fields is never submitted: only its
 * markup speaks, and without a step there it is `cannotTell`, a candidate when it points at a transaction.
 * For a form with fields only attempts with complete valid input count. A step they showed comes first. A
 * write of the form decides `none` when it reached a test environment, or when it was held back and the
 * control that sent it submits the form and is itself the transaction; the server's answer is then not
 * seen, and the text says so. A form that goes to another origin (a payment provider) is `cannotTell`.
 */
export function decideConfirmation(facts: ConfirmationFacts | null, attempts: Attempt[], pageUrl: string | null = null, fieldless = false): Pick<FormErrorState, "confirmationStep" | "confirmation"> {
  const complete = attempts.filter((attempt) => attempt.completeInput === true && attempt.submitted && !attempt.failed);
  const writes = complete.filter((attempt) => attempt.confirmation?.seen === "write");
  const anyWrite = attempts.some((attempt) => attempt.confirmation?.seen === "write");
  const transaction = facts ? transactionWords(facts, { fieldless, wrote: anyWrite }) : [];
  const first = complete[0];
  const firstSubmitWrote = first ? first.confirmation?.seen === "write" : null;
  const result = (step: ConfirmationStep, seenBy: "proef" | "opmaak" | null, nl: string, writeHeldBack: boolean | null = null): Pick<FormErrorState, "confirmationStep" | "confirmation"> => ({ confirmationStep: step, confirmation: { seenBy, firstSubmitWrote, writeHeldBack, transactionWords: transaction, nl } });
  const markup = (): Pick<FormErrorState, "confirmationStep" | "confirmation"> | null => {
    if (facts?.checkbox) return result("checkbox", "opmaak", `het formulier heeft een selectievakje om te bevestigen: "${facts.checkbox}"`);
    if (facts?.review) return result("reviewPage", "opmaak", `het formulier heeft een stap om de invoer na te lezen en te wijzigen (${facts.review})`);
    if (facts?.inlineConfirm) return result("nativeConfirm", "opmaak", "het formulier of zijn verzendknop roept confirm() aan");
    if (facts?.dialogTrigger) return result("dialog", "opmaak", "de verzendknop zegt dat hij een dialoog opent");
    return null;
  };
  if (fieldless)
    return markup() ?? result("cannotTell", "opmaak", "een formulier zonder velden wordt nooit verstuurd; de opmaak toont geen stap (geen selectievakje om te bevestigen, stap om na te lezen, aanroep van confirm() of knop die een dialoog opent), dus het is een kandidaat om zelf na te gaan");
  const shown = complete.map((attempt) => attempt.confirmation).find((entry) => entry !== undefined && entry.seen !== "write");
  if (shown) return result(shown.seen as ConfirmationStep, "proef", `na een klik op ${shown.control} met volledige geldige invoer: ${shown.detail ?? shown.seen}`);
  // A checkbox to confirm that did not stop the form from going out is no step.
  const pastBox = writes.find((attempt) => attempt.confirmation!.boxChecked === false && !attempt.confirmation!.elsewhere && attempt.confirmation!.submitControl !== false);
  if (pastBox) return result("none", "proef", `een klik op ${pastBox.confirmation!.control} verstuurde het formulier terwijl het selectievakje om te bevestigen niet was aangevinkt${pastBox.confirmation!.heldBack ? "; de bewaking hield het verzoek tegen, dus het antwoord van de server is niet gezien" : ""}`, pastBox.confirmation!.heldBack ?? null);
  const fromMarkup = markup();
  if (fromMarkup) return fromMarkup;
  const elsewhere = writes.find((attempt) => attempt.confirmation!.elsewhere) ?? null;
  const actionElsewhere = facts?.actionUrl && pageUrl ? originOf(facts.actionUrl) !== originOf(pageUrl) : false;
  if (elsewhere || actionElsewhere) return result("cannotTell", null, "het formulier gaat naar een andere partij (bijvoorbeeld een betaaldienst); die kan zelf een stap om te controleren of te bevestigen tonen, en die is niet gezien");
  const decisive = writes.find((attempt) => attempt.confirmation!.submitControl !== false && (!attempt.confirmation!.heldBack || !NEXT_STEP.test(attempt.confirmation!.control)));
  if (decisive) {
    const heldBack = decisive.confirmation!.heldBack === true;
    return result("none", "proef", `een klik op ${decisive.confirmation!.control} met volledige geldige invoer verstuurde het formulier meteen, zonder venster, dialoog of stap om de invoer na te lezen ervoor${heldBack ? "; de bewaking hield het verzoek tegen, dus wat de server daarna had getoond, is niet gezien" : " (op de testomgeving)"}`, heldBack);
  }
  const primary = facts?.primarySubmit ?? null;
  if (transaction.length > 0 && primary !== null && wordsIn([primary], STRONG_WORDS).length + wordsIn([primary], WEAK_WORDS).length > 0 && !NEXT_STEP.test(primary))
    return result("none", "opmaak", `de verzendknop "${primary}" voert de handeling zelf uit, en het formulier heeft geen selectievakje, stap om na te lezen of aanroep van confirm(); wat de server na het versturen toont, is niet gezien`);
  const heldBack = attempts.find((attempt) => attempt.confirmation?.seen === "write" && attempt.confirmation.heldBack);
  return result("cannotTell", null, heldBack ? `een klik op ${heldBack.confirmation!.control} wilde versturen; de bewaking hield het verzoek tegen, en wat de server daarna toont (misschien een controlestap) is niet gezien` : first ? "de pogingen met volledige geldige invoer lieten geen stap zien en ook geen verzoek dat het formulier verstuurde" : "geen poging met volledige geldige invoer kwam tot versturen, en de opmaak zegt niet of er een stap is");
}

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
  const keep = (form: FormErrorState, facts: ConfirmationFacts | null | NotMeasured): void => {
    const decided = decideConfirmation(measuredOr(facts, null), form.attempts, url, form.fields.length === 0);
    // Without the markup, a step that an attempt showed still counts; that there is no step can not be said.
    const seenStep = decided.confirmation!.seenBy === "proef" && decided.confirmationStep !== "none";
    Object.assign(form, decided, isNotMeasured(facts) && !seenStep ? { confirmationStep: "cannotTell", confirmation: { ...decided.confirmation, seenBy: null, writeHeldBack: null, nl: facts.reasonNl }, markupNotRead: facts } : {});
    results.push(form);
    options.onDone?.(form);
  };
  const pageUrl = page.url();
  /** Whether a form really sends: its page and the address it sends to both on a test environment where the run may write. */
  const realFor = (facts: ConfirmationFacts | null): boolean => options.writes ?? mayWrite(runWrites(), pageUrl, facts?.actionUrl ?? null);
  const reports = await call<FormReport[]>(page, "formsReport", true);
  // The fields of every form are read before the first attempt: an attempt can load the page again, and the references of the forms after it then point into a page that is gone.
  const cdp = await page.context().newCDPSession(page);
  const fieldsPerForm: FormErrorState["fields"][] = [];
  // How the fields look before any attempt: a field that only loses the red of the attempt before has not changed look.
  const pristinePerForm: (FieldLook[] | NotMeasured)[] = [];
  // The markup of every form is read before the first attempt too, for the step before sending (WCAG 3.3.4).
  const factsPerForm: (ConfirmationFacts | null | NotMeasured)[] = [];
  for (const report of reports) {
    // Without taking focus away: a field with autofocus that checks itself when it is left keeps its focus, and is not compared.
    pristinePerForm.push((await readLooks(page, report.ref, false)) ?? []);
    factsPerForm.push(await orNotMeasured("of de opmaak van het formulier een stap voor het versturen heeft", call<ConfirmationFacts | null>(page, "confirmationFacts", report.ref)));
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
    const facts = factsPerForm[formIndex] ?? null;
    const fieldless = initial.fields.length === 0;
    const real = realFor(measuredOr(facts, null));
    const allInputs = ["leeg verstuurd", "ongeldige invoer", REGULAR_PATH, ...(real ? ["geldige testwaarden"] : [])] as Input[];
    // A form without fields is only taken on when it is a transaction (WCAG 3.3.4), and never when its button or address logs out.
    if (fieldless && !isNotMeasured(facts) && (openedVia !== null || !facts || transactionWords(facts, { fieldless: true }).length === 0 || facts.submitNames.some((name) => isLogout({ text: name })) || isLogout({ text: initial.submit?.text ?? null, href: facts.actionUrl ?? initial.action?.split(" ")[1] ?? null }))) continue;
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
    // A form without fields (a button to withdraw, cancel or remove) is never submitted: on a real site one click could do it. Only its markup is read.
    if (fieldless) state.notAttemptedNl = "een formulier zonder velden wordt nooit verstuurd; alleen de opmaak is gelezen";
    // A form that marks nothing as required has no path of its own to try: submitting it empty is that path.
    const inputs = fieldless ? [] : initial.fields.some((field) => field.required) ? allInputs : allInputs.filter((input) => input !== REGULAR_PATH);
    // Whether this form's attempts send something on: what a step that runs out reports as submitted.
    let sentSomething = false;
    const watched: FormProbeOptions = options.onSend === undefined ? options : { ...options, onSend: (form: FormErrorState) => { sentSomething = true; options.onSend!(form); } };
    for (const input of inputs) {
      const attempt = await attemptSubmit(page, input, state, real, watched, pristinePerForm[formIndex]!).catch((error: Error) => ({
        // A page that the run itself closed is no failure of the site: the step ran out while this attempt was under way.
        threw: page.isClosed() ? STEP_ENDED_NL : (error.message ?? String(error)).split("\n")[0]!,
        sentSomething,
        navigated: true,
      }));
      if (typeof attempt === "string") {
        state.notAttemptedNl = `poging "${input}" niet gedaan: ${attempt}`;
        break;
      }
      if ("threw" in attempt) {
        // The page did something the probe did not survive, such as going elsewhere halfway. Say so and go on with the rest.
        state.attempts.push({ input, submitted: attempt.sentSomething, requestBlocked: false, navigated: true, invalidFields: [], newVisibleMessages: [], liveRegionMessages: [], focusAfterSubmit: null, screenshot: null, failed: attempt.threw });
      } else state.attempts.push(attempt);
      // The submission took the user to another page; the next attempt, or the next form, starts from the page under test again.
      if (attempt.navigated) {
        // A form that a trigger revealed is not there after a reload: what was not tried stays untried.
        if (openedVia !== null) {
          keep(state, facts);
          return results;
        }
        // No way back to the page: what was found so far is what there is.
        if (!(await restore(page).then(() => true, () => false))) {
          keep(state, facts);
          return results;
        }
      }
    }
    keep(state, facts);
  }
  return results;
}
