import type { Page, Request } from "playwright";
import { axInfo, call } from "../browser/call.ts";
import { bodyOf } from "../browser/session.ts";
import { readDecision, runReads } from "../lib/reads.ts";
import type { States } from "../lib/rundata.ts";
import { isWriteOrigin, runWrites } from "../lib/writes.ts";
import { contextState, SETTLE_MS, type Described } from "./activate.ts";

export const MAX_SETTINGS = 60;

/**
 * Phrases with which a text names a change of context itself, such as "de pagina wordt meteen bijgewerkt", "u gaat direct
 * naar" or "opens in a new window". A word that also means something else ("opnieuw" in "probeer het opnieuw", "opent" in
 * "het loket opent om 9.00 uur") counts only with what it says of the page, screen or window.
 */
const CHANGE_PHRASES: RegExp[] = [
  /\b(?:pagina|scherm|venster|overzicht|inhoud|resultaten)\b[^.!?]{0,40}?\b(?:opnieuw|bijgewerkt|herla(?:den|adt|ad)|ververst|vernieuwd|geladen|aangepast)\b/i,
  /\b(?:meteen|direct|automatisch|onmiddellijk|gelijk)\s+(?:\S+\s+){0,3}?(?:toegepast|bijgewerkt|ververst|vernieuwd|herladen|geladen|doorgestuurd|verstuurd|opgeslagen|getoond)\b/i,
  /\b(?:herlaadt|herladen|doorgestuurd|ververst)\b/i,
  /\b(?:gaat|gaan|springt|springen|doorgestuurd)\b[^.!?]{0,30}?\bnaar\b/i,
  /\b(?:opent|openen|geopend)\s+(?:zich\s+)?in\b|\bnieuw(?:e)? (?:venster|tabblad)\b/i,
  /\b(?:reload(?:s|ed)?|refresh(?:es|ed)?|redirect(?:s|ed)?)\b|\b(?:is|are|will be|gets?) updated\b|\bupdates? (?:automatically|immediately|instantly)\b/i,
  /\b(?:goes|will go|you go|takes you|go(?:es)? directly) to\b|\bopens? in a new (?:window|tab)\b/i,
];

/** A sentence with a date or "laatst" in it says when something was changed, not that a choice changes the page. */
const DATED = /\b(?:laatst|last)\b|\b\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}\b|\b\d{1,2} (?:jan|feb|maart|mrt|apr|mei|jun|jul|aug|sep|okt|oct|nov|dec)[a-z]*\b/i;

/** The tail of both marks: the judge decides, the probe only points. */
const CANDIDATE = "(kandidaat, geen oordeel)";

/** Said on a row whose change of context no text near the control names: a candidate for the judge, not a decision. */
export const NO_WARNING_NL = `geen waarschuwing gevonden in de tekst bij het element ${CANDIDATE}`;

/** Said when the text near the control could not be read. */
export const NOT_READ_NL = "tekst bij het element niet gelezen";

/**
 * Whether the text near a control names the change of context; read for a row whose context changed.
 * A sentence that only explains the purpose ("Kies uw wijk om uw ophaaldag te zien.") names none.
 * The quote is a window around the matched phrase, so it always holds the words that matched.
 */
export function changeWarning(nearText: string | null): string {
  if (nearText === null) return NOT_READ_NL;
  for (const sentence of nearText.split(/(?<=[.!?:])\s+/)) {
    if (DATED.test(sentence)) continue;
    for (const phrase of CHANGE_PHRASES) {
      const match = phrase.exec(sentence);
      if (!match) continue;
      const start = Math.max(0, match.index - 70);
      const end = Math.min(sentence.length, match.index + match[0].length + 70);
      const quote = `${start > 0 ? "..." : ""}${sentence.slice(start, end).trim()}${end < sentence.length ? "..." : ""}`;
      return `tekst bij het element noemt mogelijk de verandering: "${quote}" ${CANDIDATE}`;
    }
  }
  return NO_WARNING_NL;
}

export interface SettingsProbeOptions {
  label: string;
  openedVia: string | null;
  /** Kinds of control that were changed before; shared by the caller, so each kind is changed once in a run. */
  seen: Set<string>;
  /** How many kinds `seen` may hold before the probe stops changing more; left out, 60. The states of the site model get a limit of their own. */
  cap?: number;
  /** Set to true when a kind was left alone because the limit was reached. */
  capped?: { hit: boolean };
  /** Controls an earlier sweep already changed, by their description in `control`: left alone, and not counted against the limit. */
  known?: Set<string>;
  /** Whether the window holds back every request that can change something, as it does in a state of the site model. Left out, the permission of the run decides per request. */
  writesHeld?: boolean;
}

/**
 * Watch a page for requests that can change something while an action runs, such as a select list
 * that sends its form when it changes. A read the site model allows is no such request. `stop` ends
 * the watch and says in one sentence what was sent, and whether it was held back; null when nothing was.
 */
export function watchWrites(page: Page, held: boolean): { stop: () => string | null } {
  const seen: string[] = [];
  let heldBack = false;
  let form = false;
  const onRequest = (request: Request): void => {
    const method = request.method();
    if (method === "GET" || method === "HEAD") return;
    if (readDecision(runReads(), method, request.url(), request.headers(), bodyOf(request))?.pass === true) return;
    const target = new URL(request.url());
    seen.push(`${method} ${target.pathname}`);
    if (request.isNavigationRequest()) form = true;
    if (held || !isWriteOrigin(runWrites(), request.url())) heldBack = true;
  };
  page.on("request", onRequest);
  return {
    stop: () => {
      page.off("request", onRequest);
      if (seen.length === 0) return null;
      const what = form ? "verstuurde zijn formulier" : "verstuurde een verzoek dat iets kan wijzigen";
      return `${what}: ${[...new Set(seen)].slice(0, 3).join(", ")}${heldBack ? " (tegengehouden)" : ""}`;
    },
  };
}

type SettingControl = Described & { type: string | null; options: number | null };

const settingKey = ({ tag, type, region, text, ariaLabel }: SettingControl, openedVia: string | null): string =>
  `${tag}|${type}|${region}|${openedVia}|${text.slice(0, 30)}|${String(ariaLabel).slice(0, 30)}`;

/** Use the first settled page to determine whether a clean reload could add settings evidence. */
export async function hasNewSettings(page: Page, seen: ReadonlySet<string>): Promise<boolean> {
  if (seen.size >= MAX_SETTINGS) return false;
  const controls = await call<SettingControl[]>(page, "settingControls");
  return controls.some((control) => !seen.has(settingKey(control, null)));
}

/**
 * Change every kind of checkbox, switch, radio button and select list that is visible now,
 * and record what assistive technology is told and whether the context changes (WCAG 4.1.2 and 3.2.2).
 */
export async function probeSettings(page: Page, options: SettingsProbeOptions): Promise<NonNullable<States["settings"]>> {
  const { label, openedVia, seen } = options;
  const results: NonNullable<States["settings"]> = [];
  const controls = await call<SettingControl[]>(page, "settingControls");
  for (const control of controls) {
    const described = `${control.tag}${control.type ? `[${control.type}]` : ""} "${(control.text || String(control.ariaLabel ?? "")).slice(0, 50)}" [${control.region ?? "-"}]`;
    if (options.known?.has(described)) continue;
    const key = `${control.tag}|${control.type}|${control.region}|${openedVia}|${control.text.slice(0, 30)}|${String(control.ariaLabel).slice(0, 30)}`;
    if (seen.has(key)) continue;
    if (seen.size >= (options.cap ?? MAX_SETTINGS)) {
      if (options.capped) options.capped.hit = true;
      continue;
    }
    seen.add(key);
    const cdp = await page.context().newCDPSession(page);
    const read = async (): Promise<string> => {
      // Element references shift with every in-page call; look the control up again by its path.
      const ref = await page.evaluate((chain) => {
        const library = (window as unknown as { __loep: { resolve: (chain: string[]) => Element | null; registry: Element[] } }).__loep;
        const element = library.resolve(chain);
        if (!element) return -1;
        library.registry.push(element);
        return library.registry.length - 1;
      }, control.path);
      const info = ref >= 0 ? await axInfo(cdp, ref) : null;
      if (!info) return "onbekend";
      const state = ["checked", "selected", "pressed", "expanded"].filter((name) => name in info.properties).map((name) => `${name}=${String(info.properties[name])}`);
      const value = await page.evaluate((chain) => {
        const element = (window as unknown as { __loep: { resolve: (chain: string[]) => HTMLSelectElement | null } }).__loep.resolve(chain);
        return element && element.localName === "select" ? (element.selectedOptions[0]?.textContent?.trim() ?? "") : null;
      }, control.path);
      return [`rol ${info.role}`, ...state, ...(value !== null ? [`gekozen "${value}"`] : [])].join(", ");
    };
    try {
      const contextBefore = await contextState(page);
      // Read before the change: a control that takes the visitor elsewhere leaves nothing to read after.
      const nearText = await page
        .evaluate((chain) => {
          const element = (window as unknown as { __loep: { resolve: (chain: string[]) => HTMLElement | null } }).__loep.resolve(chain);
          if (!element) return null;
          const clean = (node: Element): string => {
            const copy = node.cloneNode(true) as Element;
            copy.querySelectorAll("option, script, style, template").forEach((child) => child.remove());
            return (copy.textContent ?? "").replace(/\s+/g, " ").trim();
          };
          const own = [
            ...[...((element as HTMLInputElement).labels ?? [])].map(clean),
            element.getAttribute("aria-label") ?? "",
            element.getAttribute("title") ?? "",
            ...(element.getAttribute("aria-describedby") ?? "").split(/\s+/).map((id) => (id ? document.getElementById(id) : null)).map((node) => (node ? clean(node) : "")),
          ];
          // The text that stands before or at the control: the wrapper of the control when its text is as short as a label with
          // a hint, the legend of its fieldset, a short block directly after the control or its wrapper, and the block just before
          // the control and before each of its nearest few ancestors, such as an introduction, up to the main content. Text
          // further on, in the header or navigation (such as "Ga naar de inhoud") or elsewhere on the page warns of nothing here.
          const ASIDE = "header, nav, footer, aside, [role=banner], [role=navigation]";
          const short = (node: Element | null, limit: number): string => {
            // The raw length first: a long block is not cloned only to be dropped. Options are removed after, so allow for them.
            if (!node || node.matches(ASIDE) || node.querySelector("nav, [role=navigation]") || (node.textContent ?? "").length > limit * 4) return "";
            const text = clean(node);
            return text.length <= limit ? text : "";
          };
          const around = short(element.parentElement, 200);
          const legend = short(element.closest("fieldset")?.querySelector("legend") ?? null, 200);
          const after = [short(element.nextElementSibling, 200), short(element.parentElement?.nextElementSibling ?? null, 200)];
          const before: string[] = [];
          let node: Element | null = element;
          for (let level = 0; node && node !== document.body && level < 4; level++, node = node.parentElement) {
            if (node.matches("main, [role=main]")) break;
            before.push(short(node.previousElementSibling, 400));
            if (node.matches("form, fieldset")) break;
          }
          // Each part ends a sentence, so a label without a full stop is not read as one sentence with the text after it.
          return [...own, legend, ...before, ...after, around]
            .filter(Boolean)
            .map((part) => (/[.!?:]$/.test(part) ? part : `${part}.`))
            .join(" ");
        }, control.path)
        .catch(() => null);
      const stateBefore = await read();
      const handle = (await page.evaluateHandle((chain) => (window as unknown as { __loep: { resolve: (chain: string[]) => HTMLElement | null } }).__loep.resolve(chain), control.path)).asElement();
      if (!handle) continue;
      // A change that sends a form is a change of context, also when the guard held the request back and the page stayed.
      const writes = watchWrites(page, options.writesHeld === true);
      if (control.tag === "select") {
        const index = await handle.evaluate((element) => ((element as HTMLSelectElement).selectedIndex + 1) % Math.max(1, (element as HTMLSelectElement).options.length));
        await handle.selectOption({ index }).catch(() => undefined);
      } else {
        await handle.focus().catch(() => undefined);
        await page.keyboard.press("Space");
      }
      await page.waitForTimeout(SETTLE_MS);
      const sentNl = writes.stop();
      const stateAfter = await read().catch(() => "onbekend");
      const contextAfter = await contextState(page).catch(() => `adres ${page.url()}`);
      const contextChange = [contextBefore === contextAfter ? null : contextAfter, sentNl].filter(Boolean).join("; ") || null;
      results.push({
        page: label,
        openedVia,
        control: described,
        kind: control.tag === "select" ? "keuzelijst: andere optie gekozen" : "spatiebalk ingedrukt",
        stateBefore,
        stateAfter,
        stateChanged: stateBefore !== stateAfter,
        contextChange,
        ...(contextChange ? { warningNl: changeWarning(nearText) } : {}),
      });
    } finally {
      await cdp.detach().catch(() => undefined);
    }
  }
  return results;
}
