import type { ElementHandle, Page } from "playwright";
import type { WriteGuard } from "../browser/session.ts";
import { TEST_VALUES } from "../session/safety.ts";

/**
 * Pasting into a field the way a user does (WCAG 3.3.8): the value goes on the clipboard and the
 * paste shortcut is pressed, so whatever the page does on a paste happens. The session command
 * `paste` and the sweep share these steps; the sweep goes over every password field and every
 * field for a one-time code, and restores what the field held.
 */

/** The value the sweep pastes: the harmless word of `loep paste <ref> text`, which says it comes from loep. */
export const PASTE_KIND = "text";

/**
 * What in the name, id, label or placeholder of a text field marks it as a field for a one-time code. Passed to the
 * page as a string: the same pattern decides there and in Node.
 */
export const CODE_FIELD_PATTERN = String.raw`(?:eenmalige|verificatie|bevestigings|beveiligings|inlog|sms|toegangs|activerings|authenticatie|verification|security|authentication|login|access)[\s_-]*code|one[\s_-]*time|\botp\b|\btotp\b|\b2fa\b|\bmfa\b|tweestaps|two[\s_-]*factor`;

/** Input types that hold typed text; a code field among other types (a checkbox named "sms-code") is no field to paste a code in. */
const TEXT_TYPES = ["", "text", "password", "tel", "number", "email", "search", "url"];

export interface PasteWatched {
  paste: { fired: boolean; prevented: boolean };
  beforeinput: { fired: boolean; prevented: boolean };
}

export interface PasteFieldState {
  length: number;
  holds: boolean;
  focused: boolean;
  readOnly: boolean;
  disabled: boolean;
  type: string;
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
    return { length: held.length, holds: held.includes(wanted), focused: active === element, readOnly: field.readOnly === true, disabled: field.disabled === true, type: field.type ?? (element as Element).localName };
  }, value);
}

/** Focus the field and watch the paste from the window: after the page's own handlers ran, whether one of them refused it. */
export async function watchPasteOn(handle: ElementHandle): Promise<void> {
  await handle.evaluate((element) => {
    (element as HTMLElement).focus();
    const watched = { paste: { fired: false, prevented: false }, beforeinput: { fired: false, prevented: false } };
    const note = (event: Event): void => {
      if (event.type === "beforeinput" && (event as InputEvent).inputType !== "insertFromPaste") return;
      const record = watched[event.type as "paste" | "beforeinput"];
      record.fired = true;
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

/** End the watch of `watchPasteOn` and return what it saw. */
export function stopPasteWatch(page: Page): Promise<PasteWatched | null> {
  return page
    .evaluate(() => {
      const scope = window as unknown as { __loepPaste?: { watched: PasteWatched; stop: () => void } };
      const found = scope.__loepPaste ?? null;
      found?.stop();
      delete scope.__loepPaste;
      return found?.watched ?? null;
    })
    .catch(() => null);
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

/** Whether the pasted value arrived, and when it did not, why. `after` is null when the page navigated. */
export function pasteOutcome(before: PasteFieldState, after: PasteFieldState | null, watched: PasteWatched | null): PasteOutcome {
  const arrived = after !== null && after.holds && after.length > before.length;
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
                : "de waarde staat er niet, zonder dat een handler het plakken tegenhield (mogelijk daarna weggehaald door script)";
  return { arrived, prevented, reasonNl };
}

/** A password field or a field for a one-time code, as the page has it. */
export interface PasteCandidate {
  kind: "password" | "code";
  /** A selector that finds the field again: its id, its name, or its type. */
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
  /** Null when it was not tried; `notTriedNl` then says why. */
  arrived: boolean | null;
  prevented: "paste" | "beforeinput" | null;
  reasonNl: string | null;
  notTriedNl?: string;
  /** Whether the field holds what it held before the paste again. */
  restored?: boolean;
}

export interface PasteProbe {
  note: string;
  /** The test value that was pasted, by its name. */
  pasted: string;
  fields: PasteField[];
  /** Set when the page had no field to paste in, according to the facts, so it was not loaded for this. */
  skippedNl?: string;
}

export const PASTE_NOTE =
  "Per wachtwoordveld en per veld voor een eenmalige code is de vaste testwaarde `text` op het klembord gezet en met Ctrl+V (Cmd+V) geplakt, zoals een gebruiker plakt. Vastgelegd is of de waarde aankwam (`arrived`), of een handler van de pagina het plakken tegenhield (`prevented`), wat `autocomplete` zegt en of er een `onpaste` in de code staat. Er is niets verstuurd: geen Enter, geen klik, en het veld kreeg daarna zijn oude waarde terug.";

/**
 * The words of a control in the facts that can make it a field for a one-time code, or its password type: whether the
 * page has a field the sweep pastes into. What the page decides is in `pasteCandidates`; this only spares a load.
 */
export function mayHoldPasteField(controls: { tag?: string; type?: string | null; autocomplete?: string | null; name?: string | null; labelText?: string | null; placeholder?: string | null; ariaLabel?: string | null; ax?: { name?: string } | null; path?: string[] }[]): boolean {
  const code = new RegExp(CODE_FIELD_PATTERN, "i");
  return controls.some((control) => {
    if (control.tag !== undefined && control.tag !== "input") return false;
    const type = (control.type ?? "").toLowerCase();
    if (type === "password") return true;
    if (!TEXT_TYPES.includes(type)) return false;
    if (/\bone-time-code\b/i.test(control.autocomplete ?? "")) return true;
    // The path holds the id of the field, which the page also reads.
    return code.test([control.name, control.labelText, control.placeholder, control.ariaLabel, control.ax?.name, ...(control.path ?? [])].filter(Boolean).join(" "));
  });
}

/** Every password field and field for a one-time code on the page, also in open shadow roots, with a handle to it. */
export async function pasteCandidates(page: Page): Promise<{ candidate: PasteCandidate; handle: ElementHandle }[]> {
  const handles = await page.locator("input").elementHandles();
  const found: { candidate: PasteCandidate; handle: ElementHandle }[] = [];
  for (const handle of handles) {
    const candidate = await handle
      .evaluate(
        (element, [pattern, textTypes]) => {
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
          const kind = type === "password" ? "password" : (textTypes as string[]).includes(type) && (/\bone-time-code\b/i.test(autocomplete ?? "") || new RegExp(pattern as string, "i").test(words)) ? "code" : null;
          if (!kind) return null;
          const box = input.getBoundingClientRect();
          const style = getComputedStyle(input);
          const visible = box.width > 0 && box.height > 0 && style.visibility !== "hidden" && style.display !== "none";
          const fieldName = input.getAttribute("name");
          const where = input.id ? `input#${CSS.escape(input.id)}` : fieldName ? `input[name="${fieldName.replace(/"/g, '\\"')}"]` : `input[type="${type || "text"}"]`;
          return { kind, where, type: type || "text", name, autocomplete, onpaste: input.getAttribute("onpaste"), visible } as const;
        },
        [CODE_FIELD_PATTERN, TEXT_TYPES] as const,
      )
      .catch(() => null);
    if (candidate) found.push({ candidate: { ...candidate }, handle });
    else await handle.dispose().catch(() => undefined);
  }
  return found;
}

/** How long the page gets after the paste before the field is read again. */
const SETTLE_MS = 300;

/**
 * Paste the harmless test value into every password field and field for a one-time code on the page. Nothing is sent:
 * no key but the paste shortcut is pressed, nothing is clicked, and afterwards the field gets back what it held, without
 * an event. While it runs, the guard keeps the sockets of the page silent. A field that is hidden, disabled or read-only
 * is noted and not tried; after a paste that navigated, no other field on the page is tried.
 */
export async function pasteProbe(page: Page, guard?: WriteGuard): Promise<PasteProbe> {
  const value = TEST_VALUES[PASTE_KIND]!;
  const wasActive = guard?.active ?? false;
  if (guard) guard.active = true;
  const fields: PasteField[] = [];
  try {
    const candidates = await pasteCandidates(page);
    let navigated = false;
    const onNavigation = (frame: unknown): void => {
      if (frame === page.mainFrame()) navigated = true;
    };
    page.on("framenavigated", onNavigation);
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
        const original = await handle.evaluate((element) => (element as HTMLInputElement).value).catch(() => null);
        if (original === null) {
          notTried("niet geprobeerd: het veld is van de pagina verdwenen");
          continue;
        }
        const wrote = await fillClipboard(page, value).catch(() => null);
        if (!wrote) {
          notTried("niet geprobeerd: het klembord kon in deze pagina niet gevuld worden");
          continue;
        }
        const before = await readPasteField(handle, value);
        if (before.disabled || before.readOnly) {
          notTried(`niet geprobeerd: het veld is ${before.disabled ? "uitgeschakeld" : "alleen-lezen"}`);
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
        const after = navigated ? null : await readPasteField(handle, value).catch(() => null);
        const outcome = pasteOutcome(focused, after, watched);
        // Back to what the field held, through the setter of the element itself and without an event: no handler of the page sees it.
        const restored = navigated
          ? false
          : await handle
              .evaluate((element, earlier) => {
                const input = element as HTMLInputElement;
                Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, earlier);
                return input.value === earlier;
              }, original)
              .catch(() => false);
        fields.push({ ...candidate, ...outcome, restored });
      }
    } finally {
      page.off("framenavigated", onNavigation);
      await Promise.all(candidates.map(({ handle }) => handle.dispose().catch(() => undefined)));
    }
  } finally {
    if (guard) guard.active = wasActive;
  }
  return { note: PASTE_NOTE, pasted: PASTE_KIND, fields };
}
