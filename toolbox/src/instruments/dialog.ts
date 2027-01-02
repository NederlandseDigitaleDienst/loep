import { join } from "node:path";
import type { Page, Request } from "playwright";
import { axInfo, call } from "../browser/call.ts";
import { clipboardLine, clipboardMark, clipboardSince, COPIES_BY_NAME, NOTHING_WRITTEN_NL, refusedByBrowser } from "../browser/clipboard.ts";
import { pictureFile } from "../browser/screenshot.ts";
import { slugForUrl } from "../lib/canonical.ts";
import { holdWritesUntilClosed, withWritesHeld } from "../browser/session.ts";
import { allNodesOf, enginesWithoutResult, runEngines, type EngineRun } from "../lib/engines.ts";
import { isNotMeasured, measuredOr, notMeasuredBecause, orNotMeasured, type NotMeasured } from "../lib/not-measured.ts";
import type { Appeared, DialogState, EngineFailure, FormErrorState, RevealedRegion, ShownByAnswer, States, TriggerAttributes, UnknownDialogMeasurements } from "../lib/rundata.ts";
import type { Postcondition } from "../lib/sitemodel.ts";
import { compareCriterionIds, criterionById } from "../lib/wcag.ts";
import { holds } from "../session/recipe.ts";
import { activate, namesWithin, revealedScreenshot, SETTLE_MS, where, type Described, type TextWatch } from "./activate.ts";
import { pageContrast, type ContrastMeasurement } from "./contrast.ts";
import { probeForms } from "./forms.ts";
import { focusBack, tabWalk } from "./keyboard.ts";
import { probeSettings } from "./settings.ts";
import { MINIMUM_TARGET, tooClose } from "./target.ts";

export const DESKTOP = "1280x800";
const MAX_TABS_IN_DIALOG = 40;
/** How far Tab goes from the trigger to find what opened (#824): far enough for a menu that stands after the footer of a long page. */
export const MAX_TABS_TO_OPENED = 80;
/** The Tab stops between the trigger and what opened that a row names; the count says how many there were. */
const BETWEEN_NAMED = 6;
const MAX_CONTROLS_NAMED = 20;
const UNKNOWN_DIALOG_TAB_STOPS = 12;
const UNKNOWN_DIALOG_ROWS = 15;
/** How often the rule engines look at what an expander revealed on one page: an FAQ of many questions shares one build. */
const REVEALED_ENGINES_PER_PAGE = 5;
/** How long the page is left alone before the baseline of what is visible is taken a second time. */
const IDLE_BASELINE_MS = 400;

/** A state of the site model that a trigger may open: the probe says which one it opened by its postcondition. */
export interface ModelPart {
  id: string;
  postcondition: Postcondition;
}

export interface TriggerProbeOptions {
  /** Label of the page in dossiers and reports. */
  label: string;
  url: string;
  /** Directory that the screenshot paths in the result are relative to. */
  outDir: string;
  /** Window size as text, e.g. "1280x800"; part of the screenshot name when it is not the desktop size. */
  viewport: string;
  /** Writes the run refused so far that the browser does not see fail: socket messages and navigations answered with "no content". */
  socketMessagesBlocked: () => number;
  /** Socket messages that went to a server so far in this group, also on sockets opened before the trigger was activated. */
  socketMessagesSent?: () => number;
  seenSettings: Set<string>;
  /** Passed on to the settings probe: whether `seenSettings` reached a limit (`SettingsProbeOptions.full`). */
  settingsFull?: (cap: number) => boolean;
  /** Passed on to the form probe: a form already tried elsewhere is not tried again. */
  claimForm?: (form: FormErrorState) => boolean;
  /** Passed on to the form probe: each form as soon as it is done, so that a step that runs out of time keeps what was finished. */
  onFormDone?: (form: FormErrorState) => void;
  /** Passed on to the form probe: a form as soon as an attempt sends a request, so that it is not sent twice. */
  onFormSend?: (form: FormErrorState) => void;
  /** Text that changes by itself on this page in this window size, shared by its triggers so the page is watched once. */
  textWatch?: TextWatch;
  /**
   * The states of the site model with a postcondition. With them the probe records which state the trigger opened,
   * and measures contrast, target size and focus in a dialog that is none of them. Without them it records no state.
   */
  modelParts?: ModelPart[];
  /**
   * Nothing leaves the page while the trigger is pressed and after it, whatever the run may send, and the page goes nowhere:
   * for an answer that can send its form, and for an answer that is pressed on top of what the sweep did before.
   */
  holdAll?: boolean;
  /** The state of the site model the trigger is pressed in. */
  state?: string;
  /** How many more times the rule engines may run on what an expander revealed; shared by every trigger of a run. Unlimited when absent. */
  revealedEngines?: RevealedEngines;
}

/** What is left of the runs of the rule engines on revealed content, for the run and per page. */
export interface RevealedEngines {
  /** Whether the run has used them all. */
  spent(): boolean;
  /** Whether this page has used `limit` of them. */
  fullOn(label: string, limit: number): boolean;
  /** Use one, on this page. */
  take(label: string): void;
}

const place = (state: Described): string => `${state.tag} "${state.text.slice(0, 40)}" ${where(state)}`;
const controlLabel = (state: Described): string => `${state.tag} "${state.text.slice(0, 40)}"`;

/** The ids of the model states whose postcondition holds on the page now. Throws when the page could not be asked. */
async function heldParts(page: Page, parts: ModelPart[]): Promise<Set<string>> {
  const held = new Set<string>();
  for (const part of parts) {
    const answer = await holds(page, part.postcondition);
    if (answer.unchecked) throw new Error(`${part.id}: ${answer.detail}`);
    if (answer.holds) held.add(part.id);
  }
  return held;
}

/**
 * Hold back every time the page itself wants to go somewhere else: an answer that submits its form, also with GET, or a script
 * that opens the next page. The browser gets "no content", so the page stays, and `went` names the address without the query.
 */
async function holdNavigation(page: Page): Promise<{ count: () => number; went: () => string | null }> {
  const addresses: string[] = [];
  await page.route("**/*", (route) => {
    const request = route.request();
    if (!request.isNavigationRequest() || request.frame() !== page.mainFrame()) return route.fallback();
    addresses.push(`${request.method()} ${request.url().split(/[?#]/)[0]!}`);
    return route.fulfill({ status: 204, body: "" });
  });
  return { count: () => addresses.length, went: () => addresses[0] ?? null };
}

/** The fields, buttons and contrast of what an answer brought on screen: content that no state of the site model and no other probe looks at. */
async function shownByAnswer(page: Page, trigger: Described, appeared: Appeared | null): Promise<ShownByAnswer> {
  const parts = await call<{ roots: string[][]; fields: string[]; buttons: string[] }>(page, "shownParts", trigger.path);
  // Other text in a part that was on screen already is no new part: the places of what appeared name it.
  const places = [...parts.roots.map((path) => path.join(" >>> ")), ...(appeared?.texts ?? []).map((text) => text.where)];
  const focus = await call<Described | null>(page, "focusState");
  const contrast: ShownByAnswer["contrast"] = await (async () => {
    const own = (await pageContrast(page, { moveSliders: false })).measurements.filter((row) => places.some((place) => row.where === place || row.where.startsWith(`${place} > `) || row.where.startsWith(`${place} >>> `)));
    return { measured: own.length, rows: contrastRows(own) };
  })().catch((error: Error) => ({ error: error.message.split("\n")[0]! }));
  // The contrast probe presses Tab; what follows starts where the answer left focus.
  await focusBack(page, focus?.path ?? null);
  return { fields: parts.fields, buttons: parts.buttons, contrast };
}

/** The pieces of text that do not reach their contrast, or of which it could not be told. */
const contrastRows = (measurements: ContrastMeasurement[]): { text: string; ratio: number | null; required: number; foreground: string; background: string | null; outcome: string; reason: string | null }[] =>
  measurements
    .filter((row) => row.outcome === "failed" || row.outcome === "cantTell")
    .slice(0, UNKNOWN_DIALOG_ROWS)
    .map((row) => ({ text: row.text.slice(0, 60), ratio: row.ratio, required: row.required, foreground: row.foreground, background: row.background, outcome: row.outcome, reason: row.reason }));

const TARGETS_NAMED = 3;
/** The rule of the one row that says the engines' findings could not be placed inside or outside what opened. */
export const NOT_PLACED_RULE = "binnen-niet-vast-te-stellen";

/**
 * Engine failures and open questions on elements inside a region: what the engines say about what opened, without
 * the page around it. Every element a rule named counts, also past what a result keeps (`allNodesOf`). An element
 * that cannot be found back in the page is kept as `notLocated`: it may be inside. When the region itself cannot be
 * asked, one row says so for every criterion the engines had something for, instead of a row per rule.
 * Never throws: a failure here does not lose the row of what opened.
 */
export async function failuresWithin(page: Page, ref: number, engines: EngineRun): Promise<EngineFailure[]> {
  const failing = engines.results.filter((result) => (result.outcome === "failed" || result.outcome === "cantTell") && result.criteria.some((id) => criterionById(id) && criterionById(id)?.level !== "AAA"));
  const found: EngineFailure[] = [];
  for (const result of failing) {
    const every = allNodesOf(result);
    const places = await call<(boolean | null)[] | null>(page, "targetsWithin", ref, every.map((node) => ({ target: node.target, deep: node.deep ?? null }))).catch(() => null); // empty: read as "could not be asked", the row below
    if (places === null) {
      const criteria = [...new Set(failing.flatMap((entry) => entry.criteria))].sort(compareCriterionIds);
      return [{ engine: "loep", rule: NOT_PLACED_RULE, outcome: "cantTell", criteria, nodes: 0, message: "binnen het venster niet vast te stellen: wat openging, was niet meer in de pagina te vinden toen de uitkomsten van de engines werden geplaatst" }];
    }
    const inside = every.filter((_node, index) => places[index] === true);
    const notLocated = every.filter((_node, index) => places[index] === null || places[index] === undefined).length;
    if (inside.length === 0 && notLocated === 0) continue;
    found.push({
      engine: result.engine,
      rule: result.rule,
      outcome: result.outcome,
      criteria: result.criteria,
      nodes: inside.length,
      // Only the elements a result keeps have a message; past those, the first one stands for the rule.
      message: inside.find((node) => node.message)?.message ?? result.nodes[0]?.message ?? result.description,
      targets: inside.slice(0, TARGETS_NAMED).map((node) => node.target),
      ...(notLocated > 0 ? { notLocated } : {}),
    });
  }
  return found;
}

/** What the rule engines find inside a region now, or that they did not get to look there; and when only one of them gave no answer, that. */
async function enginesWithin(page: Page, ref: number): Promise<Pick<DialogState, "engineFailures" | "enginesNotRun">> {
  const whatNl = "wat de regel-engines in het geopende deel vinden";
  const run = await runEngines(page);
  const silent = enginesWithoutResult(run);
  const mark = notMeasuredBecause(`${whatNl}, is niet gemeten: ${silent.map(({ engine, error }) => `${engine} gaf geen uitslag (${error.slice(0, 120)})`).join(", ")}`);
  if (silent.length === Object.keys(run.status).length) return { engineFailures: mark };
  return { engineFailures: await orNotMeasured(whatNl, failuresWithin(page, ref, run)), ...(silent.length > 0 ? { enginesNotRun: mark } : {}) };
}

/**
 * Tab inside what opened, from where focus stands: the distinct controls reached, and where focus went when it left.
 * Focus often starts on the last one, and Tab then passes the browser itself before it comes back to the first:
 * leaving for the browser does not end the walk, only the page behind it or a full circle does.
 */
async function walkInside(page: Page, ref: number, start: Described | null): Promise<{ stops: string[]; left: boolean; leftTo?: string }> {
  const reached = new Set<string>();
  if (start && (await call<boolean>(page, "contains", ref))) reached.add(place(start));
  let left = false;
  let leftTo: string | undefined;
  let throughBrowser = 0;
  for (let index = 0; index < MAX_TABS_IN_DIALOG; index++) {
    await page.keyboard.press("Tab");
    const state = await call<Described | null>(page, "focusState");
    if (state && (await call<boolean>(page, "contains", ref))) {
      const here = place(state);
      if (reached.has(here)) break;
      reached.add(here);
      continue;
    }
    left = true;
    // Where focus went matters: to the browser itself is fine, to the page behind a modal dialog is not.
    if (state) {
      leftTo = `${state.tag} "${state.text.slice(0, 40)}" [${state.region ?? "-"}] op de pagina achter het venster`;
      break;
    }
    leftTo ??= "de browser zelf (buiten de pagina)";
    if (++throughBrowser > 1) break;
  }
  return { stops: [...reached], left, ...(leftTo !== undefined ? { leftTo } : {}) };
}

type ToOpened = NonNullable<DialogState["focusToOpened"]>;

/**
 * Tab (or Shift+Tab) from the trigger until focus is inside what opened. Counts the stops on the page in between;
 * leaving the page for the browser is no stop, and a second time ends the walk. Null when focus could not be put on the trigger.
 */
async function walkToOpened(page: Page, triggerRef: number, regionRef: number, key: "Tab" | "Shift+Tab"): Promise<{ reached: boolean; stopsBefore: number | null; stopsWalked: number; between: string[] } | null> {
  // From the trigger, as a keyboard user who just pressed it goes on. Without focus on it the count would start elsewhere.
  if (!(await call<boolean>(page, "focusRef", triggerRef).catch(() => false))) return null; // empty: the caller says that focus could not be put there
  const between: string[] = [];
  let outside = 0;
  for (let index = 0; index < MAX_TABS_TO_OPENED; index++) {
    await page.keyboard.press(key);
    const state = await call<Described | null>(page, "focusState");
    if (!state) {
      if (++outside > 1) break;
      continue;
    }
    if (await call<boolean>(page, "contains", regionRef)) return { reached: true, stopsBefore: between.length, stopsWalked: between.length + 1, between: between.slice(0, BETWEEN_NAMED) };
    between.push(controlLabel(state));
  }
  return { reached: false, stopsBefore: null, stopsWalked: between.length, between: between.slice(0, BETWEEN_NAMED) };
}

/**
 * Whether focus gets into what opened, and after how many Tab stops from the trigger (#824). When Tab does not get
 * there, Shift+Tab is tried as well. A region with nothing that takes focus has no answer: null. Focus is put back
 * on the trigger afterwards, where a visitor who pressed it has it.
 */
async function focusToOpened(page: Page, triggerRef: number, region: { ref: number; focusables: number }): Promise<ToOpened | null> {
  if (region.focusables === 0) return null;
  const now = await call<Described | null>(page, "focusState");
  // Focus inside what opened counts only when it is not on the trigger, or inside it.
  if (now && (await call<boolean>(page, "contains", region.ref)) && !(await call<boolean>(page, "holdsRef", triggerRef, now.ref))) return { movedOnOpen: true, stopsBefore: 0, reached: true, stopsWalked: 0, between: [] };
  const forward = await walkToOpened(page, triggerRef, region.ref, "Tab");
  if (!forward) return { movedOnOpen: false, stopsBefore: null, reached: false, stopsWalked: 0, between: [], reasonNl: "de focus kwam niet op de knop; er is niet getabd" };
  const result: ToOpened = { movedOnOpen: false, ...forward };
  if (!forward.reached) {
    const backward = await walkToOpened(page, triggerRef, region.ref, "Shift+Tab");
    if (backward) result.backward = { reached: backward.reached, stopsBefore: backward.stopsBefore };
  }
  await call<boolean>(page, "focusRef", triggerRef).catch(() => false);
  return result;
}

/**
 * The whole accessible name says close: "Sluiten", "Sluit venster", "Close dialog", "×". Never the start of a longer
 * name such as "Annuleer aanvraag", "Close account" or "Sluitingstijden", and never a bare "Annuleren" or "Cancel": in
 * a question such as "Wilt u uw afspraak annuleren?" that button is the action itself.
 */
export const CLOSE_NAME = /^(sluit(en)?|close|dismiss|×|✕|✖|x)( (het )?(venster|dialoog|menu|popup|pop-up|melding|scherm))?$/i;

type Candidate = Described & { glyph: boolean; keyboard: boolean };

const squashName = (name: string | null | undefined): string => (name ?? "").replace(/\s+/g, " ").trim().replace(/[.:!]$/, "");

/**
 * The close control of a dialog or overlay: the first control whose accessible name, as the browser computes it
 * (aria-labelledby, aria-label, text, title), says close; otherwise a single close sign that is no control.
 */
export async function closeControlOf(page: Page, ref: number): Promise<{ candidate: Candidate; name: string } | null> {
  const candidates = await call<Candidate[]>(page, "closeCandidates", ref);
  const cdp = await page.context().newCDPSession(page);
  try {
    for (const candidate of candidates.filter((entry) => !entry.glyph)) {
      const name = squashName((await axInfo(cdp, candidate.ref))?.name);
      if (CLOSE_NAME.test(name)) return { candidate, name };
    }
  } finally {
    await cdp.detach();
  }
  const glyph = candidates.find((entry) => entry.glyph);
  return glyph ? { candidate: glyph, name: glyph.text.trim() } : null;
}

const FOCUS_AFTER_CLOSING_NL = "waar de focus na het sluiten staat";

/** Which document is loaded: a new one after a real navigation, the same after a change of fragment or pushState. */
const documentOf = (page: Page): Promise<number | null> => page.evaluate(() => performance.timeOrigin).catch(() => null); // empty: a page that does not answer is no longer the document it was

/**
 * Operate the close control of what opened with Enter, then Space, and see whether it closes and where focus goes.
 * Only a control whose whole name says it closes, the first one found; when the keyboard cannot reach it, nothing is
 * pressed. Before each key focus must stand on that control. When anything other than closing happens (a request to
 * the site, another dialog, new content, focus elsewhere, another document, another name), the probe stops and says
 * why: when in doubt, nothing more is pressed.
 */
async function closeWithOwnControl(page: Page, ref: number, triggerRef: number, isOpen: () => Promise<boolean | null>): Promise<DialogState["closeControl"]> {
  const found = await closeControlOf(page, ref);
  if (!found) return null;
  const { candidate, name } = found;
  const row: NonNullable<DialogState["closeControl"]> = { control: `${candidate.tag} "${name.slice(0, 40)}"`, keyboard: candidate.keyboard, closes: null, focusReturnsToTrigger: null };
  if (!candidate.keyboard) return row;
  // empty: the reason below says it
  if (!(await call<boolean>(page, "focusRef", candidate.ref).catch(() => false))) {
    row.reasonNl = "niet vastgesteld: de focus kwam niet op de sluitknop, en er is niets ingedrukt";
    return row;
  }
  const sent: string[] = [];
  const onRequest = (request: Request): void => {
    if (!["GET", "HEAD", "OPTIONS"].includes(request.method())) sent.push(`${request.method()} ${request.url().split("?")[0]}`);
  };
  page.on("request", onRequest);
  // Closing never needs a write: while the keys are pressed, nothing the page sends leaves the browser.
  return withWritesHeld(page.context(), async (held) => {
    try {
      const loaded = await documentOf(page);
      const address = page.url().split("#")[0];
      const dialogsBefore = (await call<unknown[]>(page, "visibleDialogs")).length;
      await call<number>(page, "markShown");
      for (const key of ["Enter", "Space"] as const) {
        // empty: the reason below says it
        if (!(await call<boolean>(page, "focusIs", candidate.ref).catch(() => false))) {
          row.reasonNl = `niet vastgesteld: de focus stond niet meer op de sluitknop, en ${key === "Enter" ? "Enter" : "de spatiebalk"} is niet ingedrukt`;
          return row;
        }
        await page.keyboard.press(key);
        await page.waitForTimeout(SETTLE_MS);
        if (sent.length > 0 || held() > 0) {
          row.reasonNl = `niet vastgesteld: na de toets wilde de pagina iets naar de site sturen (${sent[0] ?? "een bericht over een open verbinding"}); dat is tegengehouden, en er is niets meer ingedrukt`;
          return row;
        }
        if ((await documentOf(page)) !== loaded || page.url().split("#")[0] !== address) {
          row.reasonNl = "niet vastgesteld: de sluitknop ging naar een ander adres";
          return row;
        }
        const open = await isOpen().catch(() => null); // empty: the reason below says it
        if (open === null) {
          row.reasonNl = "niet vastgesteld: na de toets was niet na te gaan of het nog open was";
          return row;
        }
        if (!open) {
          row.closes = true;
          row.focusReturnsToTrigger = await orNotMeasured(FOCUS_AFTER_CLOSING_NL, call<boolean>(page, "focusIs", triggerRef));
          return row;
        }
        if (key === "Space") break;
        // Enter left it open. Space only when nothing else changed: a confirmation that opened could be confirmed by it.
        const cdp = await page.context().newCDPSession(page);
        const nameNow = squashName((await axInfo(cdp, candidate.ref).finally(() => cdp.detach()))?.name);
        const dialogsNow = (await call<unknown[]>(page, "visibleDialogs")).length;
        const shown = await call<number>(page, "shownSince");
        // empty: the reason below says it
        if (dialogsNow !== dialogsBefore || shown > 0 || nameNow !== name || !(await call<boolean>(page, "focusIs", candidate.ref).catch(() => false))) {
          row.reasonNl = "niet vastgesteld: Enter op de sluitknop opende iets, liet iets verschijnen of zette de focus elders, en de spatiebalk is niet ingedrukt";
          return row;
        }
      }
    } finally {
      page.off("request", onRequest);
    }
    row.closes = false;
    return row;
  });
}

/** Contrast, target size and a short Tab walk in a dialog that no state of the site model covers: no other probe looks there. */
async function measureUnknownDialog(page: Page, ref: number, startAt: string[] | null, outDir: string, slug: string): Promise<UnknownDialogMeasurements> {
  const inside = (chains: string[][]): Promise<boolean[]> => call<boolean[]>(page, "pathsWithin", ref, chains);
  type Target = Described & { width: number; height: number; inlineInText: boolean; covered?: true };
  const targets: UnknownDialogMeasurements["targets"] = await (async () => {
    const all = await call<Target[]>(page, "targetSizes");
    const within = await inside(all.map((target) => target.path));
    const own = all.filter((_target, index) => within[index]);
    const small = own
      .filter((target) => !target.covered && !target.inlineInText && (target.width < MINIMUM_TARGET || target.height < MINIMUM_TARGET))
      .slice(0, UNKNOWN_DIALOG_ROWS)
      .map((target) => {
        const close = tooClose(target, all);
        return { control: controlLabel(target), width: target.width, height: target.height, inlineInText: target.inlineInText, tooCloseTo: close ? `${close.tag} "${close.text}" op ${close.distance} pixels` : null };
      });
    return { measured: own.length, small };
  })().catch((error: Error) => ({ error: error.message.split("\n")[0]! }));

  const focus: UnknownDialogMeasurements["focus"] = await (async () => {
    const dir = join("states", `${slug}-focus`);
    const walk = (await tabWalk(page, { focusDir: join(outDir, dir), focusPath: dir, maxStops: UNKNOWN_DIALOG_TAB_STOPS, ...(startAt ? { from: startAt } : {}) })) as { outcome: string; stops: (Described & Record<string, unknown>)[] };
    const within = await inside(walk.stops.map((stop) => stop.path));
    const value = <T>(entry: unknown): T | null => (entry === undefined ? null : (entry as T));
    return {
      outcome: walk.outcome,
      stops: walk.stops.map((stop, index) => ({
        control: controlLabel(stop),
        inDialog: within[index] ?? false,
        focusVisible: value<boolean>(stop.focusVisible),
        outline: value<string>(stop.outline),
        styleChanges: value<boolean>(stop.styleChanges),
        focusPixelShare: value<number>(stop.focusPixelShare),
        indicatorRatio: value<number>(stop.indicatorRatio),
        focusScreenshot: value<string>(stop.focusScreenshot),
        focusNotMeasured: value<string>(stop.focusNotMeasured),
      })),
    };
  })().catch((error: Error) => ({ error: error.message.split("\n")[0]! }));

  // Last: the contrast probe presses Tab once to measure text that only shows with focus.
  const contrast: UnknownDialogMeasurements["contrast"] = await (async () => {
    const measured = await pageContrast(page, { moveSliders: false });
    const within = await inside(measured.measurements.map((row) => row.where.split(" >>> ")));
    const own = measured.measurements.filter((_row, index) => within[index]);
    return { measured: own.length, rows: contrastRows(own) };
  })().catch((error: Error) => ({ error: error.message.split("\n")[0]! }));
  return { contrast, targets, focus };
}

async function nameOfRef(page: Page, ref: number): Promise<string | null> {
  if (ref < 0) return null;
  const cdp = await page.context().newCDPSession(page);
  try {
    return (await axInfo(cdp, ref))?.name?.replace(/\s+/g, " ").trim() ?? null;
  } finally {
    await cdp.detach();
  }
}

/** Whether the trigger is still the same control with the same name after it was pressed; null when it is. */
async function changeOfTrigger(page: Page, path: string[], nameBefore: string | null): Promise<Exclude<DialogState["triggerChange"], NotMeasured | undefined> | null> {
  const now = await call<{ same: boolean; ref: number } | null>(page, "triggerNow", path);
  if (!now) return { nameBefore, nameAfter: null, element: "weg" };
  const nameAfter = await nameOfRef(page, now.ref);
  if (now.same) return nameAfter === nameBefore ? null : { nameBefore, nameAfter, element: "zelfde" };
  return { nameBefore, nameAfter, element: "ander op dezelfde plek" };
}

/**
 * Activate a trigger on a freshly loaded page and record what it opens: a dialog with its name, focus handling,
 * closing and engine results, or an expander, tab or other content with the state of the trigger before and after,
 * what became visible and where focus goes from the trigger.
 */
export async function probeTrigger(browserPage: Page, trigger: Described, options: TriggerProbeOptions): Promise<{ dialog: DialogState; forms: FormErrorState[]; settings: NonNullable<States["settings"]> }> {
  const { label: pageLabel, url, outDir, viewport } = options;
  const label = (trigger.text || String(trigger.ariaLabel ?? "") || trigger.tag).slice(0, 60);
  const dialog: DialogState = {
    page: pageLabel,
    viewport,
    trigger: label,
    triggerWhere: where(trigger),
    ...(typeof trigger.question === "string" ? { question: trigger.question } : {}),
    ...(options.state !== undefined ? { state: options.state } : {}),
    opened: false,
    activatedBy: null,
    kind: null,
    dialogName: null,
    focusMovedInto: null,
    focusAfterOpen: null,
    tabStopsInside: null,
    focusStaysInside: null,
    escapeCloses: null,
    focusReturnsToTrigger: null,
    controlsInside: [],
    engineFailures: [],
    screenshot: null,
  };
  const forms: FormErrorState[] = [];
  const settings: NonNullable<States["settings"]> = [];
  const startUrl = browserPage.url();
  const dialogsBefore = (await call<unknown[]>(browserPage, "visibleDialogs")).length;
  const partsHeld = (parts: ModelPart[]): Promise<Set<string> | NotMeasured> => orNotMeasured("welke toestand van het sitemodel dit is", heldParts(browserPage, parts));
  const heldBefore = options.modelParts ? await partsHeld(options.modelParts) : null;
  const triggerAttributes = (): Promise<TriggerAttributes | null | NotMeasured> => orNotMeasured("welke toestand de knop aan hulpsoftware geeft", call<TriggerAttributes | null>(browserPage, "triggerState", trigger.path));
  const stateBefore = await triggerAttributes();
  const nameBefore = await nameOfRef(browserPage, await call<number>(browserPage, "rememberTrigger", trigger.path));
  // A button that says it copies is the one cheap place to see whether it does: what it writes is recorded in the page.
  const copies = COPIES_BY_NAME.test(`${trigger.text} ${String(trigger.ariaLabel ?? "")} ${String(trigger.title ?? "")}`);
  const clipboardBefore = copies ? await clipboardMark(browserPage) : null;
  // What is visible now: what is visible after the activation and not before, the trigger revealed. What shows by
  // itself while the page is left alone (a carousel, a late banner) joins the baseline.
  await call<number>(browserPage, "markShown");
  await browserPage.waitForTimeout(IDLE_BASELINE_MS);
  await call<number>(browserPage, "markShown", true);
  const held = options.holdAll ? await holdNavigation(browserPage) : null;
  if (held) await holdWritesUntilClosed(browserPage);
  const activation = await activate(browserPage, trigger.path, { ...(trigger.question !== undefined ? { answer: true } : {}), blocked: () => options.socketMessagesBlocked() + (held?.count() ?? 0), ...(options.socketMessagesSent !== undefined ? { socketsSent: options.socketMessagesSent } : {}), ...(options.textWatch !== undefined ? { textWatch: options.textWatch } : {}) });
  if (clipboardBefore && activation.found) {
    // Enter, Space and a click may each have copied: every write counts, and none at all is the signal.
    const writes = await clipboardSince(browserPage, clipboardBefore);
    dialog.clipboard = { written: writes.some((write) => write.ok === true), refusedByBrowser: writes.some(refusedByBrowser), writes: writes.slice(0, 6), nl: writes.length === 0 ? NOTHING_WRITTEN_NL : [...new Set(writes.map(clipboardLine))].join("; ") };
  }
  dialog.activatedBy = activation.by;
  if (activation.requestBlocked) dialog.requestBlocked = true;
  if (activation.stoppedBy) dialog.stoppedBy = activation.stoppedBy;
  const went = held?.went() ?? null;
  if (went !== null) {
    dialog.wentTo = went;
    dialog.stoppedBy = went;
    if (activation.by === null) dialog.kind = "navigatie";
  }
  if (!activation.found || activation.by === null) return { dialog, forms, settings };
  dialog.stateChanged = activation.stateChanged;
  if (activation.appeared) dialog.appeared = activation.appeared;
  if (browserPage.url() !== startUrl) {
    dialog.kind = "navigatie";
    return { dialog, forms, settings };
  }
  dialog.triggerState = { before: stateBefore, after: await triggerAttributes() };
  // The trigger as it is now, looked up again by its place: focus goes back to it and its name is read from it.
  const found = await orNotMeasured("welke rol en naam de knop na het bedienen heeft", call<number>(browserPage, "refFor", trigger.path));
  const triggerRef = measuredOr(found, -1);
  if (isNotMeasured(found)) {
    dialog.triggerRole = found;
    dialog.triggerName = found;
  } else if (triggerRef >= 0) {
    const cdp = await browserPage.context().newCDPSession(browserPage);
    const info = await axInfo(cdp, triggerRef);
    await cdp.detach();
    dialog.triggerRole = info?.role ?? null;
    dialog.triggerName = info?.name ?? null;
  } else {
    dialog.triggerRole = null;
    dialog.triggerName = null;
  }
  const triggerChange = await orNotMeasured("of de knop na het bedienen dezelfde knop is, met dezelfde naam", changeOfTrigger(browserPage, trigger.path, nameBefore));
  if (triggerChange) dialog.triggerChange = triggerChange;
  if (heldBefore && options.modelParts) {
    const heldAfter = await partsHeld(options.modelParts);
    dialog.modelState = isNotMeasured(heldBefore) ? heldBefore : isNotMeasured(heldAfter) ? heldAfter : (options.modelParts.find((part) => heldAfter.has(part.id) && !heldBefore.has(part.id))?.id ?? null);
  }
  const dialogsAfter = await call<(Described & { modal: boolean })[]>(browserPage, "visibleDialogs");
  dialog.opened = true;
  // The same answer to another question, or in a state, has a picture of its own.
  const asked = `${options.state ? `-${options.state}` : ""}${trigger.question ? `-${slugForUrl(`https://x/${String(trigger.question).slice(0, 40)}`)}` : ""}`;
  const slug = `${slugForUrl(url)}-${slugForUrl(`https://x/${label}`)}${asked}${viewport === DESKTOP ? "" : `-${viewport}`}`;
  if (dialogsAfter.length <= dialogsBefore) {
    // Only text appeared: an expander when activating again hid it and once more showed it, otherwise a message or other content.
    const closes = activation.stateChanged ? true : measuredOr(activation.appeared, null)?.closesAgain;
    dialog.kind = trigger.roleAttr === "tab" ? "tabblad" : closes === true ? "uitklapper" : closes === false ? "tekst verschenen" : "tekst verschenen, niet opnieuw bediend";
    dialog.screenshot = await revealedScreenshot(browserPage, outDir, join("states", `${slug}.png`));
    if (dialog.question !== undefined && !measuredOr(dialog.modelState ?? null, null)) dialog.shown = await orNotMeasured("wat dit antwoord liet zien", shownByAnswer(browserPage, trigger, measuredOr(activation.appeared, null)));
    const broken = measuredOr(dialog.shown, null)?.contrast;
    if (broken && "error" in broken) {
      // The contrast probe changes the page for a moment; when it broke off, what the engines would say about the page is no longer certain.
      dialog.engineFailures = notMeasuredBecause(`wat de engines vinden, is niet gemeten: de contrastmeting ervoor mislukte (${broken.error})`);
      return { dialog, forms, settings };
    }
    // A message or a change of content has no region to look into; what shows and hides again does.
    if (dialog.kind === "uitklapper" || dialog.kind === "tabblad") await probeRevealed(browserPage, trigger, triggerRef, dialog, options);
    return { dialog, forms, settings };
  }

  const opened = dialogsAfter.at(-1)!;
  dialog.kind = opened.modal ? "modale dialoog" : "dialoog of zijpaneel";
  const cdp = await browserPage.context().newCDPSession(browserPage);
  dialog.dialogName = (await axInfo(cdp, opened.ref))?.name ?? null;
  await cdp.detach();
  dialog.screenshot = join("states", `${slug}.png`);
  await pictureFile(browserPage, join(outDir, dialog.screenshot));
  dialog.controlsInside = await namesWithin(browserPage, opened.ref);

  const focus = await call<Described | null>(browserPage, "focusState");
  dialog.focusAfterOpen = focus ? `${focus.tag} "${focus.text.slice(0, 40)}"` : null;
  // describe() registered more elements; the dialog keeps the reference it was given.
  dialog.focusMovedInto = await call<boolean>(browserPage, "contains", opened.ref);

  // The engines look at the whole page: only what they found inside the dialog is the dialog's.
  Object.assign(dialog, await enginesWithin(browserPage, opened.ref));

  const walked = await walkInside(browserPage, opened.ref, dialog.focusMovedInto ? focus : null);
  if (walked.leftTo !== undefined) dialog.focusLeftTo = walked.leftTo;
  dialog.tabStopsInside = walked.stops.length;
  dialog.stopsInside = walked.stops.map((entry) => entry.slice(0, entry.lastIndexOf('" ') + 1));
  dialog.focusStaysInside = !walked.left;
  // Focus stayed behind: how many Tab stops from the trigger before it gets into the dialog (#824).
  if (!dialog.focusMovedInto) {
    const toOpened = await focusToOpened(browserPage, triggerRef, { ref: opened.ref, focusables: dialog.controlsInside.length });
    if (toOpened) dialog.focusToOpened = toOpened;
  }

  // Where no state of the site model looks, this probe is the only one that sees the dialog: contrast, target size and focus.
  if (options.modelParts && dialog.modelState === null) {
    dialog.unknownDialog = await measureUnknownDialog(browserPage, opened.ref, dialog.focusMovedInto && focus ? focus.path : null, outDir, slug);
    // The walk took focus off the page; Escape is pressed where a visitor would, in the dialog.
    if (dialog.focusMovedInto && focus) await call<boolean>(browserPage, "focusRef", focus.ref).catch(() => false);
  }

  // A form in the dialog is tried after focus was measured: submitting it can replace the page (a search form does).
  forms.push(...(await probeForms(browserPage, { label: pageLabel, url, outDir, openedVia: label, socketMessagesBlocked: options.socketMessagesBlocked, claim: options.claimForm, ...(options.onFormDone !== undefined ? { onDone: options.onFormDone } : {}), ...(options.onFormSend !== undefined ? { onSend: options.onFormSend } : {}) })));
  // The submission replaced the page or closed the dialog: there is nothing left to change or to close with Escape.
  const still = await call<unknown[]>(browserPage, "visibleDialogs").catch(() => []); // empty: a page that does not answer is being replaced; closing then stays null, not tried
  if (still.length < dialogsAfter.length) return { dialog, forms, settings };
  settings.push(...(await probeSettings(browserPage, { label: pageLabel, openedVia: label, seen: options.seenSettings, ...(options.settingsFull ? { full: options.settingsFull } : {}) })));
  const isOpen = async (): Promise<boolean | null> => (await call<unknown[]>(browserPage, "visibleDialogs")).length >= dialogsAfter.length;
  await closeAndReturn(browserPage, opened.ref, triggerRef, dialog, isOpen);
  return { dialog, forms, settings };
}

/** Escape first; when that leaves it open, the close control of what opened. Records how it closed and whether focus came back. */
async function closeAndReturn(page: Page, ref: number, triggerRef: number, dialog: DialogState, isOpen: () => Promise<boolean | null>): Promise<void> {
  // Escape goes where a visitor has focus: inside what opened.
  // From here to the end of this page nothing is written: closing never needs to, and a timer the page starts on
  // Escape or on its close button may only fire after the last key. The page is closed after this step.
  await holdWritesUntilClosed(page);
  // empty: focus is then put inside again, which does no harm
  if (!(await call<boolean>(page, "contains", ref).catch(() => false))) await call<boolean>(page, "focusFirstWithin", ref).catch(() => false);
  // Escape never needs a write either.
  await withWritesHeld(page.context(), async () => {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(SETTLE_MS);
  });
  const open = await orNotMeasured("of Escape sluit wat openging", isOpen());
  if (isNotMeasured(open)) {
    dialog.escapeCloses = open;
    dialog.closedBy = open;
    return;
  }
  // Gone from the document: whether Escape closed it, or the page replaced it, cannot be told.
  if (open === null) return;
  dialog.escapeCloses = !open;
  if (dialog.escapeCloses) {
    dialog.focusReturnsToTrigger = await orNotMeasured(FOCUS_AFTER_CLOSING_NL, call<boolean>(page, "focusIs", triggerRef));
    dialog.closedBy = "Escape";
    return;
  }
  dialog.closeControl = await orNotMeasured("of wat openging een eigen sluitknop heeft en wat die doet", closeWithOwnControl(page, ref, triggerRef, isOpen));
  if (isNotMeasured(dialog.closeControl)) {
    dialog.closedBy = dialog.closeControl;
    return;
  }
  dialog.closedBy = dialog.closeControl?.closes ? "sluitknop" : null;
  if (dialog.closeControl?.closes) dialog.focusReturnsToTrigger = dialog.closeControl.focusReturnsToTrigger;
}

/**
 * What an expander, a tab or another trigger without a dialog made visible: the region (`aria-controls`, or else the
 * largest part that became visible), its controls, headings and images, the engine results inside it, and where focus
 * goes from the trigger. A region that took focus on opening is treated as a panel: Tab inside it, Escape and its close control.
 */
async function probeRevealed(page: Page, trigger: Described, triggerRef: number, dialog: DialogState, options: TriggerProbeOptions): Promise<void> {
  type Region = Described & { focusables: number };
  const seen = await orNotMeasured(
    "welk deel van de pagina zichtbaar werd",
    (async () => ({
      named: await call<(Region & { wasShown: boolean; containsTrigger: boolean }) | null>(page, "controlledRegion", trigger.path),
      roots: await call<Region[]>(page, "revealedRoots", 5, trigger.path),
    }))(),
  );
  if (isNotMeasured(seen)) {
    dialog.revealed = seen;
    dialog.engineFailures = seen;
    return;
  }
  const { named, roots } = seen;
  // What aria-controls names counts when it opened now, or when the trigger said it changed; never the part around the trigger.
  const controlled = named && !named.containsTrigger && (!named.wasShown || dialog.stateChanged === true) ? named : null;
  const region = controlled ?? roots[0] ?? null;
  if (!region) {
    dialog.revealed = null;
    return;
  }
  const read = await orNotMeasured("wat er in het zichtbaar geworden deel staat", call<(Omit<RevealedRegion, "foundBy" | "where" | "parts" | "controls" | "images"> & { images: (Omit<RevealedRegion["images"][number], "accessibleName" | "role" | "ignored"> & { ref: number; ariaLabel: string | null })[] }) | null>(page, "regionContent", region.ref));
  // Null: what became visible was gone from the page again before it was read.
  const content = read ?? notMeasuredBecause("wat er in het zichtbaar geworden deel staat, is niet gemeten: dat deel stond niet meer in de pagina");
  if (isNotMeasured(content)) {
    dialog.revealed = content;
    dialog.engineFailures = content;
    return;
  }
  const cdp = await page.context().newCDPSession(page);
  const images: RevealedRegion["images"] = [];
  for (const image of content.images) {
    const info = await axInfo(cdp, image.ref);
    images.push({ tag: image.tag, src: image.src, alt: image.alt, accessibleName: info?.name || null, role: info?.role ?? null, ignored: info?.ignored ?? null, size: image.size, inControl: image.inControl });
  }
  await cdp.detach();
  const revealed: RevealedRegion = {
    foundBy: controlled ? "aria-controls" : "nieuw zichtbaar",
    where: where(region),
    parts: roots.length,
    controls: (await namesWithin(page, region.ref)).slice(0, MAX_CONTROLS_NAMED),
    headings: content.headings,
    boldOnly: content.boldOnly,
    lists: content.lists,
    tables: content.tables,
    images,
  };
  dialog.revealed = revealed;
  const budget = options.revealedEngines;
  if (budget?.spent()) revealed.enginesNotRunNl = "de regel-engines zijn in deze run al op het maximum aantal geopende onderdelen gedraaid";
  else if (budget?.fullOn(options.label, REVEALED_ENGINES_PER_PAGE)) revealed.enginesNotRunNl = `de regel-engines zijn op deze pagina al op ${REVEALED_ENGINES_PER_PAGE} geopende onderdelen gedraaid`;
  else {
    budget?.take(options.label);
    Object.assign(dialog, await enginesWithin(page, region.ref));
  }

  const toOpened = await focusToOpened(page, triggerRef, region);
  if (!toOpened) return;
  dialog.focusToOpened = toOpened;
  dialog.focusMovedInto = toOpened.movedOnOpen;
  if (!toOpened.movedOnOpen) return;
  // It took focus as a dialog does: can the keyboard get out again, and does Escape or its close control close it?
  const focus = await call<Described | null>(page, "focusState");
  const start = focus?.ref;
  dialog.focusAfterOpen = focus ? controlLabel(focus) : null;
  const walked = await walkInside(page, region.ref, focus);
  if (walked.leftTo !== undefined) dialog.focusLeftTo = walked.leftTo.replace("op de pagina achter het venster", "op de pagina buiten wat openging");
  dialog.tabStopsInside = walked.stops.length;
  dialog.stopsInside = walked.stops.map((entry) => entry.slice(0, entry.lastIndexOf('" ') + 1));
  dialog.focusStaysInside = !walked.left;
  // Escape is pressed where a visitor would, inside what opened.
  if (start !== undefined) await call<boolean>(page, "focusRef", start).catch(() => false);
  const isOpen = (): Promise<boolean | null> => call<boolean | null>(page, "regionShown", region.ref);
  await closeAndReturn(page, region.ref, triggerRef, dialog, isOpen);
}
