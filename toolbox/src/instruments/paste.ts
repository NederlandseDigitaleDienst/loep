import type { BrowserContext, ElementHandle, Page, Route } from "playwright";
import { holdSockets, releaseSockets } from "../browser/hold.ts";
import type { WriteGuard } from "../browser/session.ts";
import { TEST_VALUES } from "../session/safety.ts";
import { isNotMeasured, orDocumentGone, type NotMeasured } from "../lib/not-measured.ts";

/**
 * Pasting into a field the way a user does (WCAG 3.3.8): the value goes on the clipboard and the
 * paste shortcut is pressed, so whatever the page does on a paste happens. The session command
 * `paste` and the sweep share these steps; the sweep goes over every password field and every
 * field for a one-time code, holds back every request and socket message of the page while it
 * pastes, and puts back what the field held.
 */

/** What the sweep pastes in a password field: the harmless sentence of `loep paste <ref> text`, which says it comes from loep. */
export const PASTE_KIND = "text";
/** What the sweep pastes in a field for a one-time code: the digits of `loep paste <ref> number`, cut to the length the field takes. A code field often takes only digits. */
export const CODE_PASTE_KIND = "number";

/**
 * What in the name, id, label or placeholder of a text field marks it as a field for a one-time code. Passed to the
 * page as a string: the same pattern decides there and in Node.
 */
export const CODE_FIELD_PATTERN = String.raw`(?:eenmalige|verificatie|bevestigings|beveiligings|inlog|sms|toegangs|activerings|authenticatie|verification|security|authentication|login|access|kaartlezer|card[\s_-]*reader)[\s_-]*code|one[\s_-]*time|\botp\b|\btotp\b|\b2fa\b|\bmfa\b|tweestaps|two[\s_-]*factor`;

/** What marks a field by its name as part of a payment card, such as the security code of a card (CVC): no code to log in with. A code from a card reader of a bank is one. */
export const CARD_FIELD_PATTERN = String.raw`cvc|cvv|\bcsc\b|card(?![\s_-]*(?:reader|lezer))|kaart(?![\s_-]*lezer)|\bcc[\s_-]`;

/** Input types that hold typed text; a code field among other types (a checkbox named "sms-code") is no field to paste a code in. */
const TEXT_TYPES = ["", "text", "password", "tel", "number", "email", "search", "url"];

/** Whether the words of a text field and its autocomplete make it a field for a one-time code. The same in the page and in Node. */
function isCodeField(words: string, autocomplete: string | null, codePattern: string, cardPattern: string): boolean {
  if (/\bone-time-code\b/i.test(autocomplete ?? "")) return true;
  if (/\bcc-/i.test(autocomplete ?? "")) return false;
  return new RegExp(codePattern, "i").test(words) && !new RegExp(cardPattern, "i").test(words);
}

export interface PasteWatched {
  /** `onField`: whether the paste event went to the field itself, and not to something else that had the focus. */
  paste: { fired: boolean; prevented: boolean; onField?: boolean };
  beforeinput: { fired: boolean; prevented: boolean };
}

export interface PasteFieldState {
  /** What the field holds. Only compared here; it is not written to any file. */
  value: string;
  length: number;
  holds: boolean;
  focused: boolean;
  readOnly: boolean;
  disabled: boolean;
  type: string;
  /** The maxlength of the field; null when it has none. */
  maxLength: number | null;
}

/** Put a value on the clipboard of the browser, through the page: its own API where the page may use it, the old copy command where it may not. Null when neither worked. */
export async function fillClipboard(page: Page, value: string): Promise<"clipboard-api" | "copy-command" | null> {
  await page
    .context()
    .grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(page.url()).origin })
    .catch(() => undefined);
  await page.bringToFront().catch(() => undefined);
  return page.evaluate(async (text) => {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return "clipboard-api" as const;
      }
    } catch {
      // Not allowed here; the copy command below does not need permission.
    }
    const holder = document.createElement("textarea");
    holder.value = text;
    holder.setAttribute("aria-hidden", "true");
    holder.style.cssText = "position:fixed;left:0;top:0;width:1px;height:1px;opacity:0";
    document.body.append(holder);
    holder.select();
    const copied = document.execCommand("copy");
    holder.remove();
    return copied ? ("copy-command" as const) : null;
  }, value);
}

/** What the field holds and whether it can take a paste at all. */
export function readPasteField(handle: ElementHandle, value: string): Promise<PasteFieldState> {
  return handle.evaluate((element, wanted) => {
    const field = element as HTMLInputElement;
    const held = typeof field.value === "string" ? field.value : (element.textContent ?? "");
    let active: Element | null = document.activeElement;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    const maxLength = typeof field.maxLength === "number" && field.maxLength >= 0 ? field.maxLength : null;
    return { value: held, length: held.length, holds: held.includes(wanted), focused: active === element, readOnly: field.readOnly === true, disabled: field.disabled === true, type: field.type ?? (element as Element).localName, maxLength };
  }, value);
}

/** Focus the field and watch the paste from the window: after the page's own handlers ran, whether one of them refused it, and whether it went to the field. */
export async function watchPasteOn(handle: ElementHandle): Promise<void> {
  await handle.evaluate((element) => {
    (element as HTMLElement).focus();
    const watched = { paste: { fired: false, prevented: false, onField: false }, beforeinput: { fired: false, prevented: false } };
    const note = (event: Event): void => {
      if (event.type === "beforeinput" && (event as InputEvent).inputType !== "insertFromPaste") return;
      const record = watched[event.type as "paste" | "beforeinput"];
      record.fired = true;
      if (event.type === "paste") watched.paste.onField = event.composedPath().includes(element);
      setTimeout(() => void (record.prevented = event.defaultPrevented), 0);
    };
    window.addEventListener("paste", note, true);
    window.addEventListener("beforeinput", note, true);
    (window as unknown as { __loepPaste?: { watched: typeof watched; stop: () => void } }).__loepPaste = {
      watched,
      stop: () => {
        window.removeEventListener("paste", note, true);
        window.removeEventListener("beforeinput", note, true);
      },
    };
  });
}

/** End the watch of `watchPasteOn` and return what it saw; null when the page went away or did not answer. */
export function stopPasteWatch(page: Page): Promise<PasteWatched | null> {
  return page
    .evaluate(() => {
      const scope = window as unknown as { __loepPaste?: { watched: PasteWatched; stop: () => void } };
      const found = scope.__loepPaste ?? null;
      found?.stop();
      delete scope.__loepPaste;
      return found?.watched ?? null;
    })
    .catch(() => null); // empty: `pasteOutcome` says that the watch was not read
}

/** Press the paste shortcut, and read what the watch saw right after the key, while this is still the same page: a paste may also submit a form. */
export async function pressPaste(page: Page): Promise<PasteWatched | null> {
  await page.keyboard.press("ControlOrMeta+V");
  await page.waitForTimeout(50);
  return stopPasteWatch(page);
}

export interface PasteOutcome {
  arrived: boolean;
  /** The kind of handler of the page that refused the paste, or null. */
  prevented: "paste" | "beforeinput" | null;
  /** Why the value did not arrive; null when it did. */
  reasonNl: string | null;
}

/** What the paste added to the field: the new value without what was there before. */
function insertedBy(before: string, after: string): string {
  if (after.startsWith(before)) return after.slice(before.length);
  if (after.endsWith(before)) return after.slice(0, after.length - before.length);
  return after;
}

/**
 * Whether the pasted value arrived, and when it did not, why. `after` is null when the page navigated. A field
 * that holds only the start of the value, or only its digits, took the paste too: a maxlength cuts it, and a
 * field for digits keeps only those. That counts when the field kept the focus, so it was this paste that did it.
 */
export function pasteOutcome(before: PasteFieldState, after: PasteFieldState | null, watched: PasteWatched | null, pasted: string): PasteOutcome {
  const whole = after !== null && after.holds && after.length > before.length;
  const part = after !== null && after.value !== before.value ? insertedBy(before.value, after.value) : "";
  const digits = pasted.replace(/\D/g, "");
  const cut = after !== null && after.focused && part.length > 0 && (pasted.startsWith(part) || (digits.length > 0 && digits.startsWith(part)));
  const arrived = whole || cut;
  const prevented = watched?.paste.prevented ? "paste" : watched?.beforeinput.prevented ? "beforeinput" : null;
  const reasonNl = arrived
    ? null
    : prevented
      ? `een ${prevented}-handler van de pagina hield het plakken tegen`
      : before.disabled
        ? "het veld is uitgeschakeld"
        : before.readOnly
          ? "het veld is alleen-lezen"
          : !before.focused
            ? "het veld kreeg geen focus"
            : watched && !watched.paste.fired
              ? "de pagina kreeg geen plakgebeurtenis"
              : after === null
                ? "de pagina navigeerde bij het plakken"
                : !after.focused
                  ? "het veld verloor de focus bij het plakken"
                  : watched === null
                    ? "de waarde staat er niet; of een handler van de pagina het plakken tegenhield, is niet gemeten"
                    : "de waarde staat er niet, zonder dat een handler het plakken tegenhield (mogelijk daarna weggehaald door script)";
  return { arrived, prevented, reasonNl };
}

/** A password field or a field for a one-time code, as the page has it. */
export interface PasteCandidate {
  kind: "password" | "code";
  /** A selector that finds the field again: its id, its name, or its type, with `>> nth=` when more fields match it. */
  where: string;
  type: string;
  name: string | null;
  autocomplete: string | null;
  /** The `onpaste` attribute in the code of the field, null when there is none. A handler set from script does not show here; the paste itself decides. */
  onpaste: string | null;
  visible: boolean;
}

/** One field the sweep pasted into, or tried to. */
export interface PasteField extends PasteCandidate {
  /** The test value that was pasted, by its name (`text` or `number`). Absent when it was not tried. */
  pasted?: string;
  /** Null when it was not tried (`notTriedNl`) or not read afterwards (`notRead`). */
  arrived: boolean | null;
  prevented: "paste" | "beforeinput" | null;
  reasonNl: string | null;
  notTriedNl?: string;
  /** Whether the paste event went to the field itself. */
  eventOnField?: boolean;
  /** Whether the field holds what it held before the paste again, read once more after the page had time to put its own value back. */
  restored?: boolean | NotMeasured;
  /** Set when the paste was done and the field could not be read afterwards: whether the value arrived is then not known. */
  notRead?: NotMeasured;
}

export interface PasteProbe {
  note: string;
  /** The test value for a password field, by its name. Per field in `pasted`. */
  pasted: string;
  fields: PasteField[];
  /** What the page tried to send while the sweep pasted, and that never left: requests and socket messages. */
  heldBack?: { requests: number; socketMessages: number; socketsRefused?: number; examples: string[] };
  /** Set when the page had no field to paste in, according to the facts, so it was not loaded for this. */
  skippedNl?: string;
  /** Set when the facts count more password fields than the probe found (in a frame, for instance): those were not tried. */
  notFoundNl?: string;
}

export const PASTE_NOTE =
  "Per wachtwoordveld is de vaste testwaarde `text` op het klembord gezet en met Ctrl+V (Cmd+V) geplakt, zoals een gebruiker plakt; per veld voor een eenmalige code de cijfers van `number`, ingekort tot wat het veld toelaat. Vastgelegd is of de waarde aankwam (`arrived`, ook als het veld alleen het begin of de cijfers hield en de focus hield), of een handler van de pagina het plakken tegenhield (`prevented`), wat `autocomplete` zegt en of er een `onpaste` in de code staat. Er is geen toets behalve plakken ingedrukt en niets aangeklikt. Vanaf het begin van het plakken tot de pagina gesloten was, hield loep elk verzoek van de pagina en van een venster dat ze opende tegen, ook naar een testomgeving, elk bericht over een socket en elke nieuwe socket (`heldBack`); een navigatie kreeg een leeg antwoord. De pagina is daarna gestopt zonder dat ze verlaten werd, zodat ook wat ze bij het verlaten verstuurt niet wegging. Daarna kreeg het veld zijn oude waarde terug, zonder gebeurtenis; `restored` zegt of het die na even wachten nog had. De pagina is daarna gesloten.";

/**
 * The words of a control in the facts that can make it a field for a one-time code, or its password type: whether the
 * page has a field the sweep pastes into. What the page decides is in `pasteCandidates`; this only spares a load.
 */
export function mayHoldPasteField(controls: { tag?: string; type?: string | null; autocomplete?: string | null; name?: string | null; labelText?: string | null; placeholder?: string | null; ariaLabel?: string | null; ax?: { name?: string } | null; path?: string[] }[]): boolean {
  return controls.some((control) => {
    if (control.tag !== undefined && control.tag !== "input") return false;
    const type = (control.type ?? "").toLowerCase();
    if (type === "password") return true;
    if (!TEXT_TYPES.includes(type)) return false;
    // The id of the field itself, which the page also reads, from the last step of its path; the ids of what is around it do not count.
    const words = [control.name, control.labelText, control.placeholder, control.ariaLabel, control.ax?.name, ownId(control.path)].filter(Boolean).join(" ");
    return isCodeField(words, control.autocomplete ?? null, CODE_FIELD_PATTERN, CARD_FIELD_PATTERN);
  });
}

/** The id of an element from the last step of its path in the facts (`form#a > input#otp` gives `otp`), or null. */
export function ownId(path: string[] | undefined): string | null {
  const last = (path?.at(-1) ?? "").trim().split(/\s*>\s*|\s+/).at(-1) ?? "";
  const found = /#((?:\\.|[\w-])+)/.exec(last);
  return found ? found[1]!.replace(/\\(.)/g, "$1") : null;
}

/** The password fields in the facts of a page: what the probe should find. */
export function passwordFieldsIn(controls: { tag?: string; type?: string | null }[]): number {
  return controls.filter((control) => (control.tag === undefined || control.tag === "input") && (control.type ?? "").toLowerCase() === "password").length;
}

/** Every password field and field for a one-time code on the page, also in open shadow roots, with a handle to it. */
export async function pasteCandidates(page: Page): Promise<{ candidate: PasteCandidate; handle: ElementHandle }[]> {
  const handles = await page.locator("input").elementHandles();
  const found: { candidate: PasteCandidate; handle: ElementHandle }[] = [];
  for (const handle of handles) {
    const candidate = await handle
      .evaluate(
        (element, [codePattern, cardPattern, textTypes]) => {
          const input = element as HTMLInputElement;
          const type = (input.getAttribute("type") ?? "").toLowerCase();
          const autocomplete = input.getAttribute("autocomplete");
          const root = input.getRootNode() as Document | ShadowRoot;
          const labelledBy = (input.getAttribute("aria-labelledby") ?? "")
            .split(/\s+/)
            .filter(Boolean)
            .map((id) => root.getElementById?.(id)?.textContent?.trim() ?? "")
            .join(" ");
          const labels = input.labels ? [...input.labels].map((label) => label.textContent?.trim() ?? "").join(" ") : "";
          const name = input.getAttribute("aria-label")?.trim() || labelledBy.trim() || labels.trim() || input.getAttribute("placeholder")?.trim() || input.getAttribute("title")?.trim() || null;
          const words = [name, input.getAttribute("name"), input.id, input.getAttribute("placeholder")].filter(Boolean).join(" ");
          // The same decision as `isCodeField` in Node; written out here, as a page may forbid building a function from text.
          const codeField = /\bone-time-code\b/i.test(autocomplete ?? "") || (!/\bcc-/i.test(autocomplete ?? "") && new RegExp(codePattern as string, "i").test(words) && !new RegExp(cardPattern as string, "i").test(words));
          const kind = type === "password" ? "password" : (textTypes as string[]).includes(type) && codeField ? "code" : null;
          if (!kind) return null;
          const box = input.getBoundingClientRect();
          const style = getComputedStyle(input);
          const visible = box.width > 0 && box.height > 0 && style.visibility !== "hidden" && style.display !== "none";
          const fieldName = input.getAttribute("name");
          const where = input.id ? `input#${CSS.escape(input.id)}` : fieldName ? `input[name="${fieldName.replace(/"/g, '\\"')}"]` : `input[type="${type || "text"}"]`;
          return { kind, where, type: type || "text", name, autocomplete, onpaste: input.getAttribute("onpaste"), visible } as const;
        },
        [CODE_FIELD_PATTERN, CARD_FIELD_PATTERN, TEXT_TYPES] as const,
      );
    if (candidate) found.push({ candidate: { ...candidate }, handle });
    else await handle.dispose().catch(() => undefined);
  }
  // A selector that more fields on the page match (an unnamed password field, an id used twice) gets the place of this field among them.
  for (const entry of found) {
    const matching = await page.locator(entry.candidate.where).elementHandles();
    if (matching.length > 1) {
      for (const [index, other] of matching.entries()) {
        if (await entry.handle.evaluate((element, that) => element === that, other)) entry.candidate.where = `${entry.candidate.where} >> nth=${index}`;
      }
    }
    await Promise.all(matching.map((other) => other.dispose().catch(() => undefined)));
  }
  return found;
}

/** How long the page gets after the paste, and after the old value is back, before the field is read again. */
const SETTLE_MS = 300;

/**
 * End every page of the context without running what it does when it is left: in Chromium its renderer is stopped.
 * The crash of every tab is listened for before any renderer is stopped, as tabs (a popup) can share one, and a tab
 * that is already gone is passed by. A crash that does not come in a few seconds is left to the closing of the context,
 * which does not wait for unload handlers either; only where stopping is not possible at all (not Chromium) does a page
 * go to an empty document first.
 */
async function endWithoutUnload(context: BrowserContext): Promise<void> {
  const tabs = context.pages().filter((tab) => !tab.isClosed());
  const gone = new Set<Page>();
  const ended = tabs.map(
    (tab) =>
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 5000);
        const done = (): void => {
          gone.add(tab);
          clearTimeout(timer);
          resolve();
        };
        tab.once("crash", done);
        tab.once("close", done);
      }),
  );
  for (const tab of tabs) {
    if (gone.has(tab) || tab.isClosed()) continue;
    const cdp = await context.newCDPSession(tab).catch(() => null); // empty: only Chromium has one; another browser goes to an empty page below
    if (!cdp) {
      await tab.goto("about:blank", { timeout: 5000 }).catch(() => undefined);
      continue;
    }
    // The answer to the command never comes, as the renderer is gone: the crash event says it.
    void cdp.send("Page.crash").catch(() => undefined);
  }
  await Promise.all(ended);
}

/** The browser context the page really is in: a frame measured as a page gives a wrapper of it. */
const contextOf = (page: Page): BrowserContext => page.mainFrame().page().context();

/**
 * Paste the harmless test values into every password field and field for a one-time code on the page. Nothing is sent:
 * no key but the paste shortcut is pressed, and nothing is clicked. From the start, every request of the context of the
 * page (also of a window it opens) and every socket message is held back, also to a write origin of a test environment,
 * and counted; a navigation gets an empty answer. Afterwards the field gets back what it held, without an event. A field
 * that is hidden, disabled, read-only, already full or does not take the focus is noted and not tried.
 *
 * The probe ends by closing the context of the page, before it lifts the hold: a check of a code that the page put off
 * (a debounce) would otherwise leave once the hold is gone. The page cannot be used after this; give it a context of its own.
 */
export async function pasteProbe(page: Page, guard?: WriteGuard, options: { passwordFieldsInFacts?: number } = {}): Promise<PasteProbe> {
  const textValue = TEST_VALUES[PASTE_KIND]!;
  const codeDigits = TEST_VALUES[CODE_PASTE_KIND]!;
  const wasActive = guard?.active ?? false;
  if (guard) guard.active = true;
  const real = page.mainFrame().page();
  const context = contextOf(page);
  const held = { requests: 0, examples: [] as string[] };
  // Every request: the page is thrown away after this, so nothing it asks for is needed, and a GET can check a code too.
  const holdRequest = (route: Route): Promise<void> => {
    const request = route.request();
    held.requests++;
    if (held.examples.length < 5) held.examples.push(`${request.method()} ${request.url().split("?")[0]!.slice(0, 200)}`);
    return (request.isNavigationRequest() ? route.fulfill({ status: 204, body: "" }) : route.abort("blockedbyclient")).catch(() => undefined);
  };
  // On the context, registered last so it goes first: a window the page opens is held too.
  await context.route("**/*", holdRequest);
  const sockets = holdSockets(context);
  const fields: PasteField[] = [];
  try {
    const candidates = await pasteCandidates(page);
    let navigated = false;
    const onNavigation = (frame: unknown): void => {
      if (frame === page.mainFrame()) navigated = true;
    };
    real.on("framenavigated", onNavigation);
    try {
      for (const { candidate, handle } of candidates) {
        const notTried = (notTriedNl: string): void => void fields.push({ ...candidate, arrived: null, prevented: null, reasonNl: null, notTriedNl });
        if (navigated) {
          notTried("niet geprobeerd: de pagina navigeerde bij een eerder veld");
          continue;
        }
        if (!candidate.visible) {
          notTried("niet geprobeerd: het veld is niet zichtbaar");
          continue;
        }
        const original = await handle.evaluate((element) => (element as HTMLInputElement).value).catch((error: Error) => error);
        if (original instanceof Error) {
          notTried(`niet geprobeerd: het veld was niet te lezen (${original.message.split("\n")[0]!.slice(0, 120)})`);
          continue;
        }
        const before = await readPasteField(handle, textValue);
        if (before.disabled || before.readOnly) {
          notTried(`niet geprobeerd: het veld is ${before.disabled ? "uitgeschakeld" : "alleen-lezen"}`);
          continue;
        }
        if (before.maxLength !== null && before.maxLength > 0 && before.length >= before.maxLength) {
          notTried("niet geprobeerd: het veld is al vol (maxlength)");
          continue;
        }
        const kind = candidate.kind === "code" ? CODE_PASTE_KIND : PASTE_KIND;
        const room = before.maxLength !== null && before.maxLength > 0 ? before.maxLength : Infinity;
        const value = candidate.kind === "code" ? codeDigits.slice(0, room) : textValue;
        const wrote = await fillClipboard(page, value).catch(() => null); // empty: said below, as not tried
        if (!wrote) {
          notTried("niet geprobeerd: het klembord kon in deze pagina niet gevuld worden");
          continue;
        }
        await watchPasteOn(handle);
        const focused = await readPasteField(handle, value);
        if (!focused.focused) {
          // A paste would land elsewhere, so it says nothing about this field: often a dialog of the page that keeps the focus.
          await stopPasteWatch(page);
          notTried("niet geprobeerd: het veld kreeg geen focus");
          continue;
        }
        const watched = await pressPaste(page);
        await page.waitForTimeout(SETTLE_MS);
        const read = navigated ? null : await orDocumentGone("wat er na het plakken in het veld staat", readPasteField(handle, value));
        // The page can go away while the field is read: that is a navigation, and no field that could not be read.
        const after = navigated ? null : read;
        const outcome = isNotMeasured(after) ? { arrived: null, prevented: null, reasonNl: null, notRead: after } : pasteOutcome(focused, after, watched, value);
        // Back to what the field held, through the setter of the element itself and without an event: no handler of the page sees it.
        // Read again after a while: a component that keeps its own copy of the value can put the pasted one back.
        let restored: boolean | NotMeasured = false;
        if (!navigated) {
          await handle
            .evaluate((element, earlier) => {
              Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(element as HTMLInputElement, earlier);
            }, original)
            .catch(() => undefined);
          await page.waitForTimeout(SETTLE_MS);
          const back = await orDocumentGone("of het veld zijn oude waarde terugkreeg", handle.evaluate((element, earlier) => (element as HTMLInputElement).value === earlier, original));
          restored = navigated ? false : (back ?? false);
        }
        fields.push({ ...candidate, pasted: kind, ...outcome, ...(watched ? { eventOnField: watched.paste.onField === true } : {}), restored });
      }
    } finally {
      real.off("framenavigated", onNavigation);
      await Promise.all(candidates.map(({ handle }) => handle.dispose().catch(() => undefined)));
    }
  } finally {
    // The page goes while the hold is on; only then is the hold lifted. What a page sends as it is left (a beacon or a
    // keepalive fetch on pagehide) is sent by the browser itself, past every route and past offline: so the page is not
    // left but stopped, its renderer ended without unload. Where that is not possible (not Chromium), every page goes to
    // an empty document with the context offline, which holds what the route still sees.
    await context.setOffline(true).catch(() => undefined);
    await endWithoutUnload(context);
    const closed = await context
      .close()
      .then(() => true)
      .catch(() => context.pages().length === 0);
    // A context that did not close keeps its hold: nothing it does reaches the site any more.
    if (closed) {
      releaseSockets(context);
      await context.unroute("**/*", holdRequest).catch(() => undefined);
    }
    if (guard) guard.active = wasActive;
  }
  const foundPasswords = fields.filter((field) => field.kind === "password").length;
  const expected = options.passwordFieldsInFacts ?? 0;
  return {
    note: PASTE_NOTE,
    pasted: PASTE_KIND,
    fields,
    heldBack: { requests: held.requests, socketMessages: sockets.frames, socketsRefused: sockets.connections, examples: held.examples },
    ...(expected > foundPasswords ? { notFoundNl: `De feiten tellen ${expected} wachtwoordvelden, de proef vond er ${foundPasswords}: de andere (bijvoorbeeld in een ingesloten venster) zijn niet geprobeerd.` } : {}),
  };
}
