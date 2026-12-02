import type { Page, Request } from "playwright";
import { axInfo, call } from "../browser/call.ts";
import { bodyOf } from "../browser/session.ts";
import { readDecision, runReads } from "../lib/reads.ts";
import type { States } from "../lib/rundata.ts";
import { isWriteOrigin, runWrites } from "../lib/writes.ts";
import { contextState, SETTLE_MS, type Described } from "./activate.ts";

export const MAX_SETTINGS = 60;

/** Words with which a text names a change of context itself, such as "de pagina wordt meteen bijgewerkt" or "u gaat direct naar". */
const CHANGE_WORDS = /\b(?:bijgewerkt|herla(?:den|adt|ad)|opnieuw|direct naar|ga naar|gaat naar|wordt geladen|nieuw (?:venster|tabblad)|opent)\b/i;

/** Said on a row whose change of context no text near the control names: a candidate for the judge, not a decision. */
export const NO_WARNING_NL = "geen waarschuwing gevonden in de tekst bij het element (kandidaat, geen oordeel)";

/**
 * Whether the text near a control names the change of context; read for a row whose context changed.
 * A sentence that only explains the purpose ("Kies uw wijk om uw ophaaldag te zien.") names none.
 */
export function changeWarning(nearText: string | null): string {
  if (nearText === null) return "tekst bij het element niet gelezen";
  const sentence = nearText.split(/(?<=[.!?:])\s+/).find((part) => CHANGE_WORDS.test(part));
  return sentence ? `tekst bij het element noemt mogelijk de verandering: "${sentence.trim().slice(0, 160)}"` : NO_WARNING_NL;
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

/**
 * Change every kind of checkbox, switch, radio button and select list that is visible now,
 * and record what assistive technology is told and whether the context changes (WCAG 4.1.2 and 3.2.2).
 */
export async function probeSettings(page: Page, options: SettingsProbeOptions): Promise<NonNullable<States["settings"]>> {
  const { label, openedVia, seen } = options;
  const results: NonNullable<States["settings"]> = [];
  const controls = await call<(Described & { type: string | null; options: number | null })[]>(page, "settingControls");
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
          // a hint, the legend of its fieldset, and the block just before the control and before each of its nearest few
          // ancestors, such as an introduction, up to the main content. Text after the wrapper, in the header or navigation (such
          // as "Ga naar de inhoud") or elsewhere on the page warns of nothing here.
          const short = (node: Element | null, limit: number): string => {
            const text = node ? clean(node) : "";
            return text.length <= limit ? text : "";
          };
          const around = short(element.parentElement, 200);
          const legend = short(element.closest("fieldset")?.querySelector("legend") ?? null, 200);
          const before: string[] = [];
          let node: Element | null = element;
          for (let level = 0; node && node !== document.body && level < 4; level++, node = node.parentElement) {
            if (node.matches("main, [role=main]")) break;
            const previous = node.previousElementSibling;
            if (previous && !previous.matches("header, nav, footer, aside, [role=banner], [role=navigation]") && !previous.querySelector("nav, [role=navigation]")) before.push(short(previous, 400));
            if (node.matches("form, fieldset")) break;
          }
          return [...own, legend, ...before, around].filter(Boolean).join(" ");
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
