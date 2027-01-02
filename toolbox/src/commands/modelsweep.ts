import { existsSync } from "node:fs";
import { timelineSpan } from "../lib/timeline.ts";
import { readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Browser, BrowserContext, Page } from "playwright";
import { call, readableFrame } from "../browser/call.ts";
import { pictureFile, regionScreenshot, wholePageScreenshot } from "../browser/screenshot.ts";
import { frameAsPage } from "../browser/frame.ts";
import { firstLineOf, type WriteGuard } from "../browser/session.ts";
import { collectFacts } from "../instruments/facts.ts";
import { passwordFieldsIn, pasteProbe } from "../instruments/paste.ts";
import { timeLimits, timeLimitsAfterSubmit } from "../instruments/timelimits.ts";
import { pageContrast } from "../instruments/contrast.ts";
import { chosenOption, hasOpenChoices, type ChosenOption } from "../instruments/chosen-option.ts";
import { focusBack, focusCoveredInState, tabWalk } from "../instruments/keyboard.ts";
import { languagesOf } from "../instruments/languages.ts";
import { colourOnly } from "../instruments/colouronly.ts";
import { picturesWithText, recountRecognised, type PictureCache, type PictureReport } from "../instruments/pictures.ts";
import { behindLayer, visualOrder } from "../instruments/order.ts";
import { atViewport, overflowAtSize, spacingEffect, spacingFromLoad, TEXT_SPACING_NOTE, ZOOM200_MIN_WIDTH, type ContentInventory } from "../instruments/overflow.ts";
import { textScaling, textSizes, type TextSize } from "../instruments/textsize.ts";
import { StepStop, withinTime } from "../instruments/limit.ts";
import { PAGE_LIMITS_MS, tryPages, withPages } from "../browser/open.ts";
import { canonicalJson, readJson, sha256, sha256File, writeFileAtomic, writeJson } from "../lib/canonical.ts";
import { RUN_FILES, STATE_FILES, writeEvidence, type StateFile } from "../lib/evidence-files.ts";
import { RESIZE_IN_FULLSCREEN_NL } from "../browser/fullscreen.ts";
import { inOrder } from "../lib/atonce.ts";
import { enginesToRetry, runEngines, type EngineRun } from "../lib/engines.ts";
import { findNotMeasured, isNotMeasured, orNotMeasured, type NotMeasured } from "../lib/not-measured.ts";
import type { RecipeSteps } from "../lib/operables.ts";
import { frameStanding, loadSiteModel, pageTypeOf, REVIEW_STATE_CHECK, SITE_MODEL_FILE, type Component, type Postcondition, type SiteModel } from "../lib/sitemodel.ts";
import { blockersKey, CONTENT_VERSION, engineRetryReason, firstDifference, measuredPages, missedNl, missedResources, pageContentPath, readStamp, siteWidePart, standsUnder, STATE_CONTENT, STATE_STAMP, stateKey, type ContentNow, type Fresh, type Missed, type StateStamp } from "../lib/sweepstamp.ts";
import { writeOriginsOf, writesForRun } from "../lib/writes.ts";
import { spokenByItself, type SpokenByItself } from "../instruments/methods/speech.ts";
import type { LastStepSpeech, Recipe } from "../session/daemon.ts";
import { blockerParts, callUpBlocker, adoptPage, frameAt, holds, installReplay, loadRecipes, onceMoreAfterTimeout, overlays, replayEnv, replayFromClean, replaySteps, type Overlay } from "../session/recipe.ts";
import { throwIfSiteUnavailable } from "../session/blockade.ts";
import { watchRedirectsOn, type Guard } from "../session/safety.ts";
import { openSurface, type Env, type Surface } from "../session/surface.ts";
import { EFFECT_STORE, IMAGE_WAIT_MS, type Box } from "../session/effect.ts";

/**
 * Why a captured state has to be measured again for its sizes (320 pixels, 200%): a measurement that
 * failed in a way a new sweep can change, or one an older sweep did not take. A failure that comes
 * back every time (a page on full screen) is not tried again. Null when nothing is owed.
 */
export function resizeOwedNl(state: Pick<CapturedState, "files" | "viewport" | "measurementsFailed">): string | null {
  const failed = state.measurementsFailed ?? [];
  const retry = failed.find((entry) => entry.again);
  if (retry) return `de meting ${retry.variant} mislukte de vorige keer: ${retry.reasonNl}`;
  const owed = (variant: string): boolean => !state.files[variant] && !failed.some((entry) => entry.variant === variant);
  if (owed("reflow")) return "de vorige opname heeft geen meting op 320 pixels";
  if ((state.viewport?.width ?? 0) >= ZOOM200_MIN_WIDTH && owed("zoom200")) return "de vorige opname heeft geen meting op 200%";
  return null;
}

/**
 * Why the picture of a captured state has to be taken again: the state was gone by the time of
 * the picture, what changed was not in it, or an older sweep did not note where it was. Null when the picture stands.
 */
export function pictureOwedNl(state: Pick<CapturedState, "picture">): string | null {
  if (!state.picture) return "de vorige opname legde niet vast waar de verandering op de pagina staat";
  // Taken again on its own with this recipe already: a picture that misses the state the same way is not taken over and over.
  if (state.picture.retaken) return null;
  if (state.picture.heldAfterPicture === false) return "bij de vorige opname was de toestand weg toen het beeld werd gemaakt";
  if (state.picture.inPicture === false) return "bij de vorige opname stond wat veranderde niet in beeld";
  if (state.picture.controlInPicture === false && state.picture.controlFits === true) return "bij de vorige opname stond het element van de laatste stap niet in beeld, terwijl het met wat veranderde in één beeld past";
  return null;
}

/** How long the content of a page or a state may keep changing after it opened, and how often it is read meanwhile. */
export const STEADY = { intervalMs: 500, limitMs: 5000 };

/** The pages of the sample as they were last measured: the hash of the content of each by address, and the contents, read when asked for. */
interface PagesNow {
  sha256: Map<string, string>;
  contents: () => Promise<string[]>;
}

/** A measurement of a state that threw, and whether a new sweep can change that. */
export interface MeasurementFailed {
  variant: string;
  reasonNl: string;
  again: boolean;
}

/** One time a blocker was still on a page of the sweep and had to be closed there. */
export interface Dismissal {
  url: string;
  /** Which part of the sweep loaded the page, e.g. "collect:light". */
  where: string;
  blocker: string;
  dismissed: boolean;
  reasonNl: string | null;
}

export type StateKind = "blocker" | "component" | "process";

/** A state of the site model as the sweep captured it: a blocker still in place, a component opened, a process carried out. */
export interface CapturedState {
  /** Name of the state in dossiers, e.g. "component-hoofdmenu". */
  id: string;
  kind: StateKind;
  modelId: string;
  /** Name of the saved state behind it: what `open --state` takes. Null for a blocker in place, which is the page with `--with-blockers`. */
  recipe?: string | null;
  /** The arguments of `loep open` that bring a session into this state. */
  openWith?: string | null;
  /** Requests that were refused while the state was reached and measured: a write request, or a host outside the run. What needs them did not work. */
  refused?: { kind: string; method: string; address: string; count: number }[];
  /** For a blocker: the page type it was captured on. For a component: the page types it occurs on. */
  pageTypes: string[];
  url: string | null;
  viewport: { width: number; height: number } | null;
  /** Whether the state was reached: the recipe ran and its postcondition held, or the blocker was there. */
  reached: boolean;
  reasonNl: string | null;
  /** Whether the postcondition still held after measuring; measuring presses Tab once and scrolls. */
  stillReachedAfterMeasuring: boolean | null;
  dir: string | null;
  files: Record<string, string>;
  engineSummary: Record<string, number> | null;
  /** Counts of text in front; `behindOverlay` is text that lay behind something else and is left out of the other counts. */
  contrast: { measured: number; failed: number; cantTell: number; behindOverlay?: number } | null;
  largestOverlayShare: number | null;
  /** The same counts on the dark colour scheme, for which the state was opened again. Null for a blocker, which has dark states of its own, and when it did not open. Absent in older runs. */
  contrastDark?: { measured: number; failed: number; cantTell: number; behindOverlay?: number } | null;
  /** What was not measured because the state did not open again: with the wider text spacing in force, or on the dark scheme. */
  variantsNotReached?: { variant: string; reasonNl: string | null }[];
  /**
   * A measurement of the first opening that threw, keyed as its file (`reflow`, `zoom200`, `order`...). `again` says
   * whether a new sweep can change it: a page on full screen cannot be resized, however often it is tried. Absent when none failed.
   */
  measurementsFailed?: MeasurementFailed[];
  /**
   * For a state inside an embedded window that counts: the address of the window, and whether the measurements are those
   * of the window (as the sweep measures a window of the sample) or of the page around it, with the reason. Absent for a
   * state on the page itself and in older runs, where the page around the window was measured.
   */
  frame?: { address: string; measuredInFrame: boolean; reasonNl: string | null };
  /** What a simulated screen reader said by itself during the step that opened the state. Absent for a blocker in place, when that step replaced the page, and in older runs. */
  spokenByItself?: SpokenByItself | NotMeasured;
  /** Text that became visible outside a live region during that step, and where focus went. Absent in the same cases. */
  textOnOpening?: NonNullable<LastStepSpeech["text"]>;
  /** The status regions that read much at once during that step: no fault, a reason for a recommendation (4.1.3). Absent when none did, and in older runs. */
  muchReadOnOpening?: NonNullable<LastStepSpeech["muchRead"]>;
  /**
   * For a component: its recipe played on one page of every page type it stands on, in a portrait window. The state
   * itself is measured once, on the page the recipe was recorded on; this says whether the component opens on the
   * other page types too and what it shows there. Absent for a blocker and a process, and in older runs.
   */
  perPageType?: StateInstance[];
  /** Why the first opening stopped when a step of the recipe timed out and the sweep tried once more on a freshly loaded page. Absent when the first attempt decided it. */
  firstTimeoutNl?: string;
  /**
   * Stylesheets and scripts of the site itself that did not arrive while the state was opened and measured, also not when it was
   * opened once more: what was captured is not what a visitor gets. The next sweep captures the state again. Absent when all
   * arrived, and in older runs.
   */
  notLoaded?: Missed[];
  /**
   * Where the picture of the state was taken: the box of what the recipe changed, whether the picture shows it,
   * and whether the postcondition still held right after it. Absent for a state that was not reached, and in older runs.
   */
  picture?: StatePicture;
}

/** The picture of a state: where it was framed, and whether the state still held right after it. */
export interface StatePicture extends Framing {
  /** Null for a state without postcondition, such as a blocker in place. */
  heldAfterPicture: boolean | null;
  /** The part of the page that was cut out for the sheet of the gate, in page coordinates, when what changed is taller than the window. */
  regionClip?: Box;
  /**
   * Whether the postcondition still held after the picture of the whole page. That picture makes the window as tall as the page,
   * and a menu that closes on resize is gone in it while the picture of the window shows it. Null for a state without postcondition; absent in older runs.
   */
  heldAfterWholePage?: boolean | null;
  /** The picture was taken again on its own, with the recipe of the stamp: one that still misses the state is not taken again until the recipe changes. */
  retaken?: true;
}

/** Room above and below what changed in the cut-out for the sheet, and its greatest height as a multiple of its width: what a tile of the sheet shows. */
const REGION_MARGIN = 16;
const REGION_MAX_RATIO = 2.2;

/** The stylesheets and scripts of the site that did not arrive on a surface, each address once. */
const missedOn = (surface: Surface): Missed[] => missedResources(surface.guard.notLoaded ?? []);

/**
 * The pictures of states that the review of the last gate rejected (`review-state`), by state and hash of the picture. A gap the
 * site model accepts is not among the gaps of the gate, and a gate.json from before the hash was kept gives nothing.
 */
export async function rejectedPictures(runDir: string): Promise<Map<string, Set<string>>> {
  const found = new Map<string, Set<string>>();
  const gate = await readStamp<{ gaps?: { check?: unknown; state?: unknown; measured?: { screenshotSha256?: unknown } }[] }>(join(runDir, "gate.json"));
  for (const gap of gate?.gaps ?? []) {
    const hash = gap.measured?.screenshotSha256;
    if (gap.check !== REVIEW_STATE_CHECK || typeof gap.state !== "string" || typeof hash !== "string") continue;
    if (!found.has(gap.state)) found.set(gap.state, new Set());
    found.get(gap.state)!.add(hash);
  }
  return found;
}

/** One component opened on one page type, in a portrait window. */
export interface StateInstance {
  pageType: string;
  url: string;
  viewport: { width: number; height: number };
  reached: boolean;
  reasonNl: string | null;
  /** The links and controls that were not there before the recipe ran, by their text, in the order of the code. */
  opened: string[];
  screenshot: string | null;
  /** Elements that carry content and are drawn a quarter turn in this window. */
  rotatedQuarterTurn: number;
  /** Why the first attempt on this page stopped, when a step timed out and the recipe was played once more on a freshly loaded page. */
  firstTimeoutNl?: string;
  /** Stylesheets and scripts of the site that did not arrive on this page, also not when it was opened once more. The next sweep opens it again. Absent when all arrived. */
  notLoaded?: Missed[];
}

/** The portrait window a component that was recorded in the default window is opened in on each page type. */
export const PORTRAIT = { width: 800, height: 1280 };

/**
 * The portrait window for a component: as wide as the model says it needs to exist at least. A component
 * that only stands from 997 pixels up can never open in a window of 800, so the window grows with it and
 * stays taller than wide.
 */
export function portraitFor(viewport: { minWidth?: number; maxWidth?: number } | null): { width: number; height: number } {
  const minWidth = viewport?.minWidth;
  if (minWidth === undefined || minWidth <= PORTRAIT.width) return PORTRAIT;
  return { width: minWidth, height: Math.max(PORTRAIT.height, Math.round(minWidth * 1.6)) };
}
/** A recipe recorded in a window narrower than this is one of the narrow layout: such a window is portrait already. */
const NARROW_LAYOUT_BELOW = 768;

/**
 * The window a component is opened in on each of its page types: the portrait window, as wide as
 * the model says the component needs, or the window its recipe was recorded in when that is one
 * of the narrow layout, stretched to a portrait.
 */
export function windowOnPageTypes(recordedIn: { width: number; height: number }, viewport: Component["viewport"]): { width: number; height: number } {
  if (recordedIn.width < NARROW_LAYOUT_BELOW) return { width: recordedIn.width, height: Math.max(recordedIn.height, Math.round(recordedIn.width * 1.6)) };
  return portraitFor(viewport);
}

export interface ComponentOnPage {
  surface: Surface | null;
  reached: boolean;
  reasonNl: string | null;
  /** The links and controls that were not there before the recipe ran, by their text, in the order of the code. */
  opened: string[];
  /** Why the first attempt stopped, when a step timed out and the recipe was played once more on a freshly loaded page. */
  firstTimeoutNl?: string;
}

/**
 * A component's recipe played on another page, in a window of another size, within a time limit.
 * The sweep opens a component on a page of every page type this way, and `check-site` tries the
 * same before the sweep; the two must not drift apart. The caller closes the context of the surface.
 */
export async function openComponentOn(env: Env, recipe: Recipe & { start: NonNullable<Recipe["start"]> }, post: Postcondition | null, url: string, size: { width: number; height: number }, limitMs = PAGE_LIMITS_MS.component): Promise<ComponentOnPage> {
  // The work goes on past the limit: every context it opens, also one that only comes after the limit, is closed then.
  const stop = new StepStop();
  const limited = await withinTime(limitMs, async (): Promise<ComponentOnPage> => {
    const result = await onceMoreAfterTimeout(async () => {
      if (stop.stopped) return { surface: null, ok: false, reasonNl: null, opened: [] as string[] };
      let opened: Surface;
      try {
        ({ surface: opened } = await openSurface(env, { ...recipe.start, url, ...size }, (context) => stop.watch(context)));
      } catch (error) {
        return { surface: null, ok: false, reasonNl: `de pagina laadt niet: ${(error as Error).message.split("\n")[0]}`, opened: [] as string[] };
      }
      const replayed = await replaySteps(env, opened, recipe.steps, post);
      if (replayed.ok && !replayed.effect) process.stderr.write(`sitemodel: ${recipe.name ?? "recept"} op ${opened.page.url()}: niet vastgelegd wat het opende, want ${replayed.effectUnknownNl ?? "de pagina antwoordde niet"}\n`);
      return { surface: opened, ok: replayed.ok, reasonNl: replayed.reasonNl, ...(replayed.timedOut ? { timedOut: true } : {}), opened: replayed.ok ? (replayed.effect?.controls ?? []) : [] };
    });
    return { surface: result.surface, reached: result.ok, reasonNl: result.reasonNl, opened: result.opened, ...(result.firstTimeoutNl !== undefined ? { firstTimeoutNl: result.firstTimeoutNl } : {}) };
  }, stop);
  if (limited.ok) return limited.value;
  await stop.stop();
  return { surface: null, reached: false, reasonNl: limited.reason, opened: [] };
}

/** How a state is opened again: on the dark scheme, or with the wider text spacing in force from the first document on. */
export interface StateVariant {
  scheme?: "light" | "dark";
  spaced?: boolean;
  /** Opened again for a walk with the keys: as the first opening, without the reader listening. */
  keys?: boolean;
  /** Opened again to send the form the recipe filled in: as the first opening, without the reader listening. */
  submit?: boolean;
}

/** Steps that fill in a field. A recipe that ends with one leaves its form filled in and not sent. */
const FIELD_COMMANDS = ["type", "select", "paste", "check", "uncheck", "fill"];

/** The selector chains of the fields a recipe fills in, when it ends with filling one in; empty when it sends or opens something last. */
export function filledFields(recipe: Pick<Recipe, "steps"> | undefined): string[][] {
  const steps = recipe?.steps ?? [];
  if (steps.length === 0 || !FIELD_COMMANDS.includes(steps.at(-1)!.command)) return [];
  return steps.filter((step) => FIELD_COMMANDS.includes(step.command) && step.target !== null).map((step) => step.target!);
}

export interface Opened {
  surface: Surface | null;
  reached: boolean;
  reasonNl: string | null;
  post: Postcondition | null;
  /** What was said by itself during the last step of the recipe, on the first opening of a state. */
  spoken?: SpokenByItself | NotMeasured;
  text?: NonNullable<LastStepSpeech["text"]>;
  muchRead?: NonNullable<LastStepSpeech["muchRead"]>;
  /** Why the first attempt stopped, when a step timed out and the recipe was played once more. */
  firstTimeoutNl?: string;
}

/** One state of the model and the way to open it. The caller closes the context of the surface it gets. */
export interface StateOpener {
  base: Pick<CapturedState, "id" | "kind" | "modelId" | "pageTypes" | "recipe" | "openWith">;
  /** False for the other window sizes and schemes of a blocker: a probe that needs each state once takes the primary ones. */
  primary: boolean;
  /** True when the state has a colour scheme of its own, as each variant of a blocker has. */
  ownScheme: boolean;
  startUrl: string | null;
  /** Hash of what a measurement of this state depends on: its recipe and its postcondition. A measurement with the same key is still valid. */
  key: string;
  /** The address of the embedded window the state is in, when the model says the window counts: the state is then measured inside it. */
  frame?: string;
  /** Null when the explorer could not open it; `notOpenedNl` then says why. */
  open: ((how?: StateVariant) => Promise<Opened>) | null;
  /** For a component: play its recipe on another page, in a window of another size. `opened` names the controls that the recipe brought. */
  openOn?: (url: string, size: { width: number; height: number }) => Promise<ComponentOnPage>;
  /** The window the recipe was recorded in. */
  recordedIn?: { width: number; height: number };
  notOpenedNl?: string;
}

const spaced = (context: BrowserContext): void => void spacingFromLoad(context);

interface FocusPlace {
  tag: string;
  text: string;
  region: string | null;
}

/** Where focus is on a page, in a few words; null when no element has it. */
async function focusPlace(page: Page): Promise<FocusPlace | null> {
  const now = await call<{ tag: string; text: string; region: string | null } | null>(page, "focusState");
  return now ? { tag: now.tag, text: now.text.slice(0, 80), region: now.region } : null;
}

export interface SiteStates {
  siteSha256: string;
  /** What was put into every browser context of the sweep so the blockers do not come up: the cookies and stored values their recipes left behind. */
  seeded: { blockers: string[]; cookies: number; storedValues: number };
  /** Blockers that came up anyway and were closed on the page itself. */
  dismissals: Dismissal[];
  /** Per blocker, closed on a fresh page: where focus was then and where the next Tab went (null: on nothing, or out of the document). Absent in older runs; a blocker whose recipe went to another page has no row. */
  closings?: { blocker: string; page: string; focus: FocusPlace | null; nextTabStop: FocusPlace | null | NotMeasured }[];
  /** Write requests pages of the sweep tried to send by themselves and that were refused, as every request other than GET is. Content that loads that way is missing from the evidence. */
  refusedWrites?: { url: string; method: string; address: string; count: number }[];
  states: CapturedState[];
}

export const SITE_STATES_FILE = RUN_FILES.siteStates.file;
const STATE_TAB_STOPS = 60;
/** The narrow window the pages are measured in. */
const NARROW = { width: 360, height: 740 };
/** Why a Tab walk in a state did not start where the opening left focus. */
const START_AT_TOP_NL = "het element dat na het openen de focus had, nam de focus voor de Tab-loop niet meer terug; de loop begon bovenaan het document";
const START_ELSEWHERE_NL = "het element dat na het openen de focus had, nam de focus voor de Tab-loop niet meer terug, en de pagina zette de focus ergens anders; de loop begon daar";
export const BLOCKER_VARIANTS = [
  { suffix: "", width: 1280, height: 800, scheme: "light" },
  { suffix: "-dark", width: 1280, height: 800, scheme: "dark" },
  { suffix: "-narrow", width: 360, height: 740, scheme: "light" },
  { suffix: "-narrow-dark", width: 360, height: 740, scheme: "dark" },
] as const;

/** For each place: what is painted over the middle of the element there, or null when the element itself is on top. */
export async function textBehindSomething(page: Page, places: string[]): Promise<(string | null)[]> {
  return page
    .evaluate((list) => {
      const loep = (window as unknown as { __loep: { resolve: (chain: string[]) => HTMLElement | null; describe: (element: Element) => { path: string[] } } }).__loep;
      const original = [window.scrollX, window.scrollY] as const;
      const related = (first: Node, second: Node): boolean => first === second || first.contains(second) || second.contains(first);
      const found = list.map((place) => {
        const element = loep.resolve(place.split(" >>> "));
        if (!element) return null;
        let rect = element.getBoundingClientRect();
        if (rect.top < 0 || rect.bottom > innerHeight) {
          element.scrollIntoView({ block: "center", behavior: "instant" });
          rect = element.getBoundingClientRect();
        }
        const top = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
        if (!top || related(top, element) || top.shadowRoot) return null;
        // Only something that sits over the page counts: a sibling that overlaps in the normal flow is layout, not a layer.
        const layerOf = (start: Element): Element | null => {
          for (let node: Element | null = start; node; node = node.parentElement) {
            const position: string = getComputedStyle(node).position;
            if (position === "fixed" || position === "sticky" || node.localName === "dialog" || node.matches(":modal")) return node;
          }
          return null;
        };
        const layer = layerOf(top);
        if (!layer) return null;
        // Something else in the same dialog, such as a badge over a button in it, is part of where the element is.
        // A fixed or sticky layer that holds both is not: a page fixed in place for a scroll lock, or a dropdown over a sticky header.
        const own = layerOf(element);
        if (own === layer && (layer.localName === "dialog" || layer.matches(":modal"))) return null;
        return loep.describe(top).path.join(" >>> ");
      });
      window.scrollTo(original[0], original[1]);
      return found;
    }, places)
    .catch(() => places.map(() => null)); // empty: read as in front, so nothing is left out: a judge then gets text to look at that a visitor may not see
}

/** Where the picture of a state was taken: the box of what changed, and whether the picture shows it. */
export interface Framing {
  /** What changed, in page coordinates; null when nothing to bring into view was found. */
  region: Box | null;
  pageHeight: number;
  window: { width: number; height: number };
  /** Whether what changed stands in the window the picture shows. Null when that is not known, such as for a state inside an embedded window. */
  inPicture: boolean | null;
  /** What changed is taller than the window: the picture shows its top. */
  tall: boolean;
  /** Whether the control the recipe operated stands in the picture too. Null when the recipe had none on the page. */
  controlInPicture: boolean | null;
  /**
   * Whether that control and what changed fit in one window together. When they do, a picture without the control missed it;
   * when they do not, the picture shows what changed. Null when the recipe had no control on the page, and in older runs.
   */
  controlFits?: boolean | null;
  /** Where that control stands, in page coordinates, when it is visible. Absent in older runs. */
  controlRegion?: Box | null;
  /** Whether what the recipe changed was recorded on the page. When it was not, the picture is framed on what the postcondition names. Absent in older runs. */
  changeKnown?: boolean;
}

/**
 * Bring what a state changed into the window before its picture: a menu that opens further down
 * the page is not in the window by itself. That is the box `replayFromClean` recorded on the page
 * (`effectAfter`), whatever kind of postcondition the recipe has. Without one, as for a state inside
 * an embedded window, what the postcondition is about: a control that opened something is shown with
 * what it opened. Both are kept clear of what is fixed or sticky at the top of the window, such as the bar at the top of a site.
 */
export async function frameState(page: Page, post: Postcondition | null): Promise<Framing> {
  const viewport = page.viewportSize() ?? DEFAULT_VIEWPORT;
  const unknown: Framing = { region: null, pageHeight: 0, window: viewport, inPicture: null, tall: false, controlInPicture: null, changeKnown: false };
  // What stands in an embedded frame is brought into view from inside that frame; the tab scrolls along.
  const inFrame = post?.frame !== undefined;
  const where = inFrame ? frameAt(page, post!.frame!) : page;
  const framed = await where
    ?.evaluate(
      ([key, selector, kind, useStore, margin, ratio]) => {
        const loep = (window as unknown as { __loep: { deepQueryAll: (selector: string) => HTMLElement[]; isVisible: (element: Element) => boolean } }).__loep;
        const store = useStore ? (window as unknown as Record<symbol, { region?: Element[]; post?: Element[]; measured?: boolean; control?: Element | null } | undefined>)[Symbol.for(key)] : undefined;
        const changeKnown = store?.measured === true;
        const recorded = (store?.region ?? []).filter((element) => element.isConnected && loep.isVisible(element)) as HTMLElement[];
        let elements: HTMLElement[] = recorded;
        let opened: HTMLElement | undefined;
        if (elements.length === 0 && selector) {
          const visible = loep.deepQueryAll(selector).filter((element) => loep.isVisible(element));
          opened = kind === "expanded" ? visible.find((element) => element.getAttribute("aria-expanded") === "true" || (element.localName === "details" && (element as HTMLDetailsElement).open)) : undefined;
          const first = opened ?? visible[0];
          if (first) elements = [first];
        }
        if (elements.length === 0) return { nothing: true as const, changeKnown };
        // The control the last step operated goes into the picture with what changed whenever both fit in one window below
        // a bar fixed or sticky at the top, also when the page moved after the change was recorded; when they do not fit, it stays out,
        // whatever the recording of the change put in. This is the one place that decides.
        const control = store?.control && store.control.isConnected && loep.isVisible(store.control) ? (store.control as HTMLElement) : null;
        const changedOnly = elements.filter((element) => element !== control);
        const span = (rects: DOMRect[]): number => Math.max(...rects.map((rect) => rect.bottom)) - Math.min(...rects.map((rect) => rect.top));
        const bar = (): number => {
          let height = 0;
          for (const x of [1, innerWidth / 2, innerWidth - 2]) {
            for (const hit of document.elementsFromPoint(x, 0)) {
              const position = getComputedStyle(hit).position;
              const rect = hit.getBoundingClientRect();
              if ((position === "fixed" || position === "sticky") && !changedOnly.some((element) => hit.contains(element)) && rect.bottom < innerHeight / 2) height = Math.max(height, rect.bottom);
            }
          }
          return height;
        };
        const controlFits = control ? changedOnly.length === 0 || span([...changedOnly, control].map((element) => element.getBoundingClientRect())) <= innerHeight - bar() : null;
        if (control && controlFits && !elements.includes(control)) elements = [...elements, control];
        // A field the recipe filled is what the postcondition is about: it stays, whatever else does not fit.
        if (control && controlFits === false && !(store?.post ?? []).includes(control)) elements = changedOnly;
        const area = (element: Element): number => {
          const rect = element.getBoundingClientRect();
          return rect.width * rect.height;
        };
        // The element that is scrolled to: the largest. Its scroll margins take in the rest.
        const shown = [...elements].sort((first, second) => area(second) - area(first))[0]!;
        const rects = elements.map((element) => element.getBoundingClientRect());
        const own = shown.getBoundingClientRect();
        let [top, bottom] = [Math.min(...rects.map((rect) => rect.top)), Math.max(...rects.map((rect) => rect.bottom))];
        if (opened) {
          // What it opened: the elements it controls, or else what follows it in the nearest element around it, such as the list under a category in a sidebar.
          const root = opened.getRootNode() as Document | ShadowRoot;
          const controlled = (opened.getAttribute("aria-controls") ?? "").split(/\s+/).flatMap((id) => {
            const element = id ? root.getElementById(id) : null;
            return element && loep.isVisible(element) ? [element.getBoundingClientRect()] : [];
          });
          for (const rect of controlled) [top, bottom] = [Math.min(top, rect.top), Math.max(bottom, rect.bottom)];
          for (let around = controlled.length === 0 ? opened.parentElement : null; around && around !== document.body; around = around.parentElement) {
            const next = [...around.children].find((child) => loep.isVisible(child) && child.getBoundingClientRect().top >= own.bottom - 1);
            if (!next) continue;
            bottom = Math.max(bottom, next.getBoundingClientRect().bottom);
            break;
          }
        }
        let covered = 0;
        // What already stands in the window, also under a bar at the top, is shown as it is. So is what begins in the window and runs
        // on below it, such as a tall menu under the button at the top that opened it: scrolling would take that button out of the picture.
        const topInWindow = top >= 0 && top < innerHeight;
        if (top < 0 || (bottom > innerHeight && !(topInWindow && bottom - top > innerHeight))) {
          for (const x of [own.left + 1, (own.left + own.right) / 2, own.right - 1].filter((at) => at >= 0 && at < innerWidth)) {
            for (const hit of document.elementsFromPoint(x, 0)) {
              const position = getComputedStyle(hit).position;
              const rect = hit.getBoundingClientRect();
              if ((position === "fixed" || position === "sticky") && !hit.contains(shown) && rect.bottom < innerHeight / 2) covered = Math.max(covered, rect.bottom);
            }
          }
          // Scroll margins make the browser bring the whole part into view, also inside a sidebar that scrolls by itself, below the bar.
          // What begins in the window is moved no further than needed, so what stands above it stays in view.
          const was = [shown.style.scrollMarginTop, shown.style.scrollMarginBottom] as const;
          shown.style.scrollMarginTop = `${own.top - top + covered}px`;
          shown.style.scrollMarginBottom = `${bottom - own.bottom}px`;
          shown.scrollIntoView({ block: topInWindow ? "nearest" : bottom - top > innerHeight - covered ? "start" : "center", behavior: "instant" });
          [shown.style.scrollMarginTop, shown.style.scrollMarginBottom] = was;
        }
        const inWindow = (rect: { left: number; top: number; right: number; bottom: number; width: number; height: number }): boolean => rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < innerHeight && rect.right > 0 && rect.left < innerWidth;
        // What changed and is taller than the window is cut out for the sheet. The control that stands in the window with its top,
        // such as the button above a tall menu it opened, is cut out with it, as far as a tile can show.
        const startsTall = (() => {
          const rects = elements.map((element) => element.getBoundingClientRect());
          return Math.max(...rects.map((rect) => rect.bottom)) - Math.min(...rects.map((rect) => rect.top)) > innerHeight - covered;
        })();
        if (control && startsTall && !elements.includes(control) && inWindow(control.getBoundingClientRect()) && span([...elements, control].map((element) => element.getBoundingClientRect())) <= innerWidth * ratio) elements = [...elements, control];
        const now = elements.map((element) => element.getBoundingClientRect());
        const box = { left: Math.min(...now.map((rect) => rect.left)), top: Math.min(...now.map((rect) => rect.top)), right: Math.max(...now.map((rect) => rect.right)), bottom: Math.max(...now.map((rect) => rect.bottom)) };
        // In the picture: one of the elements the postcondition is about, or else one of the elements of the change, each on its own.
        // The box around them all can reach into the window while none of them does, such as a page drawn again with a menu below its footer.
        // What changed and is taller than the window is pictured whole, as the cut-out for the sheet, as tall as a tile can show.
        const tall = box.bottom - box.top > innerHeight - covered;
        const tileTop = box.top - margin;
        const tileBottom = Math.min(box.bottom + margin, tileTop + innerWidth * ratio);
        const inTile = (rect: DOMRect): boolean => (tall ? rect.width > 0 && rect.height > 0 && rect.bottom > tileTop && rect.top < tileBottom && rect.right > 0 && rect.left < innerWidth : inWindow(rect));
        const postShown = (store?.post ?? []).filter((element) => element.isConnected && loep.isVisible(element));
        const controlRect = control?.getBoundingClientRect();
        return {
          region: { x: Math.round(box.left + scrollX), y: Math.round(box.top + scrollY), width: Math.round(box.right - box.left), height: Math.round(box.bottom - box.top) },
          pageHeight: Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0),
          inPicture: (postShown.length > 0 ? postShown : elements.filter((element) => element !== control)).some((element) => inTile(element.getBoundingClientRect())) || (postShown.length === 0 && elements.every((element) => element === control) && elements.some((element) => inWindow(element.getBoundingClientRect()))),
          tall,
          // Judged as what changed is: on the cut-out for the sheet when what changed is taller than the window.
          controlInPicture: controlRect ? inTile(controlRect) : null,
          controlFits,
          controlRegion: controlRect ? { x: Math.round(controlRect.left + scrollX), y: Math.round(controlRect.top + scrollY), width: Math.round(controlRect.width), height: Math.round(controlRect.height) } : null,
          changeKnown,
        };
      },
      [EFFECT_STORE, post?.selector ?? null, post?.kind ?? null, !inFrame, REGION_MARGIN, REGION_MAX_RATIO] as const,
    )
    .catch(() => null); // empty: what the picture shows is then noted as not known
  if (!framed || "nothing" in framed) return { ...unknown, changeKnown: framed?.changeKnown ?? false };
  // A state inside an embedded window is pictured in that window: whether the picture shows it is not known from here.
  return { ...framed, window: viewport, ...(inFrame ? { inPicture: null } : {}) };
}

/**
 * Wait, for a bounded time, until the pictures in the window that belong to what changed have
 * arrived: a layer that opened with a picture shows a spinner until then.
 */
export async function waitForPictures(page: Page): Promise<void> {
  const until = Date.now() + IMAGE_WAIT_MS;
  for (;;) {
    const pending = await page
      .evaluate((key) => {
        const store = (window as unknown as Record<symbol, { region?: Element[] } | undefined>)[Symbol.for(key)];
        // What of an image the picture shows: its box in the window, cut by every element around it that clips what overflows it,
        // such as a strip of photos that scrolls sideways. An image of which nothing is left is not waited for: a lazy one does not even load.
        const shown = (image: Element): boolean => {
          const rect = image.getBoundingClientRect();
          let [left, top, right, bottom] = [Math.max(rect.left, 0), Math.max(rect.top, 0), Math.min(rect.right, innerWidth), Math.min(rect.bottom, innerHeight)];
          for (let up = image.parentElement; up && left < right && top < bottom; up = up.parentElement) {
            const style = getComputedStyle(up);
            if (style.position === "fixed") break;
            const clipsX = style.overflowX !== "visible";
            const clipsY = style.overflowY !== "visible";
            if (!clipsX && !clipsY) continue;
            const around = up.getBoundingClientRect();
            if (clipsX) [left, right] = [Math.max(left, around.left), Math.min(right, around.right)];
            if (clipsY) [top, bottom] = [Math.max(top, around.top), Math.min(bottom, around.bottom)];
          }
          return left < right && top < bottom;
        };
        let waiting = 0;
        for (const element of store?.region ?? []) {
          if (!element.isConnected) continue;
          for (const image of [element, ...element.querySelectorAll("img")].filter((entry): entry is HTMLImageElement => entry instanceof HTMLImageElement)) {
            if (!image.complete && shown(image)) waiting++;
          }
        }
        return waiting;
      }, EFFECT_STORE)
      .catch(() => 0); // empty: no waiting for the pictures of a page that does not answer; the picture that follows says so itself
    if (pending === 0 || Date.now() >= until) return;
    await page.waitForTimeout(200);
  }
}

const DEFAULT_VIEWPORT = { width: 1280, height: 800 };

interface Storage {
  cookies: Awaited<ReturnType<BrowserContext["storageState"]>>["cookies"];
  origins: { origin: string; localStorage: { name: string; value: string }[] }[];
}

/**
 * The sweep as the site model steers it. It closes what covers a page before anything is
 * measured, and captures the states the model describes.
 */
/**
 * The page type of a process: the one it ends on, or else the one its recipe first goes to, or
 * else the one it starts on. A recipe that starts by closing the cookie banner starts on the
 * home page, and the process does not belong there. An address with a query, such as
 * `zoeken.html?q=gemeente`, belongs to the page type of the same page without it.
 */
export function processPageType(model: Pick<SiteModel, "pageTypes">, recipe: RecipeSteps | undefined, endUrl: string | null): string | null {
  const start = recipe?.start?.url;
  const typeOf = (url: string | null | undefined): string | null => {
    if (!url) return null;
    try {
      return pageTypeOf(model, new URL(url, start).href);
    } catch {
      return pageTypeOf(model, url);
    }
  };
  const firstGoto = recipe?.steps.find((step) => step.command === "goto" && step.args[0])?.args[0];
  return typeOf(endUrl) ?? typeOf(firstGoto) ?? typeOf(start);
}

export class ModelSweep {
  readonly model: SiteModel;
  /** Sockets are silenced from the moment a recipe step runs on a page: a click may not send anything. */
  readonly guard: WriteGuard;
  /** What the boundary of the run refused to a page of the sweep, also when a redirect of its load or of a step led out of it (#739). */
  readonly boundary: Guard = { blocked: [], outsideScopeLoaded: {} };
  readonly dismissals: Dismissal[] = [];
  private readonly env: Env;
  private readonly runDir: string;
  private readonly recipes: Record<string, Recipe>;
  private readonly storage: Storage;
  private readonly seededBlockers: string[];
  private readonly refusedWrites = new Map<string, NonNullable<SiteStates["refusedWrites"]>[number]>();
  /** Ids of the states an earlier sweep captured and this one kept, because their recipes did not change. */
  readonly reusedStates: string[] = [];
  /** Where focus was after each blocker was closed on a fresh page, before the sweep began. */
  private readonly closings: NonNullable<SiteStates["closings"]> = [];
  /** What text recognition read per picture in this sweep: the same picture on another page or in a state is read once. */
  readonly pictureCache: PictureCache;

  private constructor(runDir: string, env: Env, model: SiteModel, recipes: Record<string, Recipe>, guard: WriteGuard, shared?: { storage: Storage; seededBlockers: string[]; pictureCache: PictureCache }) {
    this.runDir = runDir;
    this.env = env;
    this.model = model;
    this.recipes = recipes;
    this.guard = guard;
    this.storage = shared?.storage ?? { cookies: [], origins: [] };
    this.seededBlockers = shared?.seededBlockers ?? [];
    this.pictureCache = shared?.pictureCache ?? new Map();
  }

  /**
   * The same sweep for one page, pass or group of probes that runs next to others: the same model,
   * recipes, seeded cookies and pictures read, but a guard of its own, so that one page that silences
   * its sockets does not let another speak, and notes of its own. `absorb` takes the notes over, in
   * the order the pages have, so that they read as they do with one page after the other.
   */
  fork(): ModelSweep {
    return new ModelSweep(this.runDir, this.env, this.model, this.recipes, { active: false, blocked: 0 }, { storage: this.storage, seededBlockers: this.seededBlockers, pictureCache: this.pictureCache });
  }

  /** Take over what a fork noted: the blockers it closed, the write requests it refused and the socket messages it held back. */
  absorb(fork: ModelSweep): void {
    this.restore(fork.since({ dismissals: 0, refused: new Map() }));
    this.guard.blocked += fork.guard.blocked;
  }

  /** Throws when the run has no site model, or has one that was not checked. */
  static async load(runDir: string, browser: Browser, guard: WriteGuard = { active: false, blocked: 0 }): Promise<ModelSweep> {
    const model = await loadSiteModel(runDir);
    if (!model) throw new Error(`${runDir} heeft geen sitemodel (${SITE_MODEL_FILE}): verken de site eerst met explore en check-site`);
    const sweep = new ModelSweep(runDir, await replayEnv(browser, runDir), model, await loadRecipes(runDir), guard);
    await sweep.seed();
    return sweep;
  }

  /**
   * Close every blocker once on a clean page and keep the cookies and stored values that
   * leaves behind. A browser context that starts with those is a visitor who made the
   * choice before: the blocker does not come up and the page is measured undisturbed.
   */
  private async seed(): Promise<void> {
    for (const blocker of this.model.blockers) {
      const closed = await tryPages(PAGE_LIMITS_MS.state, async () => {
        const replay = await replayFromClean(this.env, this.recipes[blocker.recipe]!, blocker.postcondition, {}, undefined, undefined, { triggerSteps: blocker.triggerSteps });
        if (!replay.ok || !replay.surface) return { reasonNl: replay.reasonNl, state: null };
        const state = await replay.surface.context.storageState();
        // After the cookies were read: a Tab can set something off.
        const closing = await this.placeAfterClosing(blocker, replay.surface.page);
        return { reasonNl: null, state, closing };
      });
      if (!closed.ok && closed.error) throw closed.error;
      const state = closed.ok ? closed.value.state : null;
      if (state === null) {
        process.stderr.write(`sitemodel: blokkade ${blocker.id} sluit niet meer: ${closed.ok ? closed.value.reasonNl : closed.reason}\n`);
        continue;
      }
      for (const cookie of state.cookies) if (!this.storage.cookies.some((known) => known.name === cookie.name && known.domain === cookie.domain && known.path === cookie.path)) this.storage.cookies.push(cookie);
      for (const origin of state.origins) {
        const known = this.storage.origins.find((entry) => entry.origin === origin.origin);
        if (!known) this.storage.origins.push({ origin: origin.origin, localStorage: [...origin.localStorage] });
        else for (const item of origin.localStorage) if (!known.localStorage.some((other) => other.name === item.name)) known.localStorage.push(item);
      }
      this.seededBlockers.push(blocker.id);
      if (closed.ok && closed.value.closing) this.closings.push(closed.value.closing);
    }
  }

  /** Where a keyboard user is once a blocker is closed. Undefined when its recipe went on to another page. */
  private async placeAfterClosing(blocker: SiteModel["blockers"][number], page: Page): Promise<NonNullable<SiteStates["closings"]>[number] | undefined> {
    const start = this.recipes[blocker.recipe]!.start?.url;
    if (start === undefined || page.url().split("#")[0] !== start.split("#")[0]) return undefined;
    const focus = await focusPlace(page);
    const where = page.url();
    await page.keyboard.press("Tab");
    // A page can leave when something gets focus.
    return { blocker: blocker.id, page: where, focus, nextTabStop: await orNotMeasured("na het sluiten van de melding is niet te lezen waar de volgende Tab terechtkwam", focusPlace(page)) };
  }

  /** Hash of the part of the model every page in its default state depends on: the blockers and their recipes. */
  get blockersKey(): string {
    return blockersKey(this.model.blockers, this.recipes);
  }

  /** Where the notes about pages stand now: which blockers were closed on a page and which write requests were refused. */
  mark(): { dismissals: number; refused: Map<string, number> } {
    return { dismissals: this.dismissals.length, refused: new Map([...this.refusedWrites].map(([key, entry]) => [key, entry.count])) };
  }

  /** What was noted since a mark: what one page added. */
  since(mark: ReturnType<ModelSweep["mark"]>): { dismissals: Dismissal[]; refusedWrites: NonNullable<SiteStates["refusedWrites"]> } {
    // Sorted as in site-states.json: two requests a page sends at the same time may be refused in either order.
    const refusedWrites = [...this.refusedWrites]
      .filter(([key, entry]) => entry.count > (mark.refused.get(key) ?? 0))
      .map(([key, entry]) => ({ ...entry, count: entry.count - (mark.refused.get(key) ?? 0) }))
      .sort((a, b) => a.url.localeCompare(b.url) || a.address.localeCompare(b.address) || a.method.localeCompare(b.method));
    return { dismissals: this.dismissals.slice(mark.dismissals), refusedWrites };
  }

  /** Forget what was noted since a mark: a page that was only loaded to see whether it changed is not a page of the sweep. */
  rewind(mark: ReturnType<ModelSweep["mark"]>): void {
    this.dismissals.length = mark.dismissals;
    for (const [key, entry] of [...this.refusedWrites]) {
      if (!mark.refused.has(key)) this.refusedWrites.delete(key);
      else entry.count = mark.refused.get(key)!;
    }
  }

  /** Take over what an earlier sweep noted for a page whose measurements are kept. */
  restore(noted: { dismissals: Dismissal[]; refusedWrites: NonNullable<SiteStates["refusedWrites"]> }): void {
    this.dismissals.push(...noted.dismissals);
    for (const entry of noted.refusedWrites) {
      const key = `${entry.url} ${entry.method} ${entry.address}`;
      const known = this.refusedWrites.get(key) ?? { ...entry, count: 0 };
      known.count += entry.count;
      this.refusedWrites.set(key, known);
    }
  }

  /** Prepare a browser context of the sweep, before its first page is created. */
  /** The cookies closing the notices left behind, which every context of the sweep starts with. */
  get seededCookies(): { name: string; domain: string; path: string }[] {
    return this.storage.cookies.map(({ name, domain, path }) => ({ name, domain, path }));
  }

  /** Watch a page from its first navigation, so a redirect out of the scope is refused (#739). */
  watchRedirects(page: Page): Promise<void> {
    return watchRedirectsOn(page, this.env.scope, this.boundary);
  }

  async install(context: BrowserContext): Promise<void> {
    this.guard.active = false;
    await installReplay(context);
    // The sweep refuses every request that is not a GET. Note which pages wanted one: what they load that way is not there.
    context.on("requestfailed", (request) => {
      if (request.method() === "GET" || request.method() === "HEAD") return;
      try {
        const url = request.frame().page().url();
        const target = new URL(request.url());
        const key = `${url} ${request.method()} ${target.host}${target.pathname}`;
        const known = this.refusedWrites.get(key) ?? { url, method: request.method(), address: `${target.host}${target.pathname}`, count: 0 };
        known.count++;
        this.refusedWrites.set(key, known);
      } catch {
        // The page is gone already; nothing to attribute the request to.
      }
    });
    if (this.storage.cookies.length > 0) await context.addCookies(this.storage.cookies);
    if (this.storage.origins.length > 0) {
      await context.addInitScript((origins) => {
        const own = origins.find((entry) => entry.origin === location.origin);
        if (!own) return;
        try {
          for (const item of own.localStorage) if (localStorage.getItem(item.name) === null) localStorage.setItem(item.name, item.value);
        } catch {
          // Storage is not available in this frame; the blocker is then closed on the page itself.
        }
      }, this.storage.origins);
    }
  }

  /**
   * After a page of the sweep has loaded: close whatever blocker is still there, on the
   * page itself. Leaves the page scrolled to the top with focus on nothing, as a fresh page is.
   */
  async dismiss(context: BrowserContext, page: Page, where: string, scheme: "light" | "dark" = "light"): Promise<void> {
    let surface: Surface | null = null;
    for (const blocker of this.model.blockers) {
      if ((await holds(page, blocker.postcondition)).holds) continue;
      this.guard.active = true;
      // A click of the recipe can send the page on to a part the run leaves out; that step passes no route, so it is watched
      // as a session watches it, and once for the page. A page that the caller watched from its first navigation is already covered (#739).
      if (!surface) {
        surface = adoptPage(context, page, scheme);
        await this.watchRedirects(page);
      }
      // A recipe that went on to another page did so after the blocker was closed; only the steps before that belong here.
      const own = blockerParts(this.recipes[blocker.recipe]!.steps, blocker.triggerSteps).closing;
      const refused = this.boundary.blocked.length;
      const replay = await replaySteps(this.env, surface, own, blocker.postcondition);
      // A step that ends outside the scope leaves the blocker closed on a page that is not the page: say so, or the record blames the site (#739, review).
      const redirect = this.boundary.blocked.slice(refused).find((entry) => entry.redirect);
      const reasonNl = redirect && !replay.ok ? `${replay.reasonNl} (de afbakening hield de doorverwijzing naar ${redirect.url.split(" ")[0]} tegen)` : replay.reasonNl;
      this.dismissals.push({ url: page.url(), where, blocker: blocker.id, dismissed: replay.ok, reasonNl });
      if (!replay.ok) process.stderr.write(`sitemodel: blokkade ${blocker.id} niet gesloten op ${page.url()} (${where}): ${reasonNl}\n`);
    }
    if (!surface) return;
    await page
      .evaluate(() => {
        // A browser continues the Tab order from where focus last was, also after a blur: put it on the body for a moment.
        const previous = document.body.getAttribute("tabindex");
        document.body.setAttribute("tabindex", "-1");
        document.body.focus({ preventScroll: true });
        if (previous === null) document.body.removeAttribute("tabindex");
        else document.body.setAttribute("tabindex", previous);
        window.scrollTo(0, 0);
      })
      .catch(() => undefined);
    await page.mouse.move(0, 0).catch(() => undefined);
  }

  /** The fixed and sticky elements of a page as the sweep measures it, for the evidence gate. */
  overlays(page: Page): Promise<Overlay[]> {
    return overlays(page);
  }

  /** Where a measurement of a state is written; the file is noted in the state's list of files. */
  private fileIn(id: string, files: Record<string, string>): (key: StateFile) => string {
    const dir = join("site-states", id);
    return (key) => {
      const name = STATE_FILES[key].file;
      files[key] = join(dir, name);
      return join(this.runDir, dir, name);
    };
  }

  /** Writes a measurement of a state as evidence, and notes it in the state's list of files. */
  private writeIn(id: string, files: Record<string, string>): (key: StateFile, value: unknown) => Promise<string> {
    const file = this.fileIn(id, files);
    return (key, value) => {
      file(key);
      return writeEvidence(join(this.runDir, "site-states", id), STATE_FILES, key, value);
    };
  }

  /** Contrast of the page as it is now, with the counts of text in front. */
  private async contrastOf(page: Page): Promise<{ contrast: Awaited<ReturnType<typeof pageContrast>>; counts: NonNullable<CapturedState["contrast"]> }> {
    // A slider is not moved in a state: focus on it can close what was opened. The sweep of the pages moves it.
    const contrast = await pageContrast(page, { moveSliders: false });
    // Text that something else is painted over, such as the page behind an open dialog and its dimming layer, was not measured as a visitor sees it.
    const behind = await textBehindSomething(page, contrast.measurements.map((entry) => entry.where));
    contrast.measurements.forEach((entry, index) => {
      if (behind[index]) (entry as typeof entry & { behindOverlay?: string }).behindOverlay = behind[index]!;
    });
    // The same for boundaries and drawings: a control of the page under the dimming layer of a dialog is not what a visitor uses there.
    const parts = [...contrast.controls, ...contrast.graphics];
    const partsBehind = await textBehindSomething(page, parts.map((entry) => entry.where));
    parts.forEach((entry, index) => {
      if (partsBehind[index]) (entry as typeof entry & { behindOverlay?: string }).behindOverlay = partsBehind[index]!;
    });
    const inFront = contrast.measurements.filter((entry) => !(entry as { behindOverlay?: string }).behindOverlay);
    const count = (outcome: string): number => inFront.filter((entry) => entry.outcome === outcome).length;
    return { contrast, counts: { measured: inFront.length, failed: count("failed"), cantTell: count("cantTell"), behindOverlay: contrast.measurements.length - inFront.length } };
  }

  /**
   * What a state is measured on: the page, or for a state inside an embedded window that counts
   * the window as a page, the way the sweep measures a window of the sample. When the window is
   * not there or cannot be read, the page around it is measured and the reason is kept.
   */
  private async viewOf(page: Page, address: string | undefined): Promise<{ view: Page; frame?: NonNullable<CapturedState["frame"]> }> {
    if (!address) return { view: page };
    const frame = frameAt(page, address);
    const readable = frame ? await frame.evaluate(readableFrame).catch(() => false) : false; // empty: the reason below says it
    if (frame && readable) {
      const view = await frameAsPage(page, frame).catch(() => null); // empty: the reason below says it
      if (view) return { view, frame: { address, measuredInFrame: true, reasonNl: null } };
    }
    return { view: page, frame: { address, measuredInFrame: false, reasonNl: frame ? "het venster was niet te lezen; gemeten is de pagina eromheen" : "het venster stond bij het meten niet op de pagina; gemeten is de pagina eromheen" } };
  }

  /** `outer` is the tab: the postcondition is checked from there. `page` is what is measured: the tab, or an embedded window as a page. */
  /**
   * The picture of a state: framed on what the recipe changed, after the pictures in it arrived, and the
   * postcondition checked again right after it. What changed and is taller than the window is cut from
   * the picture of the whole page for the sheet of the gate.
   */
  private async picture(outer: Page, page: Page, id: string, post: Postcondition | null, files: Record<string, string>): Promise<StatePicture> {
    const file = this.fileIn(id, files);
    await frameState(outer, post);
    await waitForPictures(outer);
    // Pictures that arrived can push what changed down: framed once more, and whether the picture shows it is measured now.
    const framing = await frameState(outer, post);
    if (post && !post.frame && !framing.changeKnown) process.stderr.write(`sitemodel: ${id}: niet vastgelegd wat het recept veranderde; het beeld staat op wat de postconditie noemt\n`);
    await pictureFile(page, file("screenshot"));
    // Right after the picture of the window, before anything resizes it: whether the state is in what the gate sees.
    const stillHolds = async (): Promise<boolean | null> => (post ? (await holds(outer, post)).holds : null);
    const held = await stillHolds();
    delete files.screenshotRegion;
    let regionClip: Box | undefined;
    if (held !== false && framing.tall && framing.region && framing.inPicture !== null && page === outer) {
      // As wide as the window, as tall as what changed, and never taller than a tile of the sheet can show.
      const { region, window } = framing;
      const top = Math.max(0, region.y - REGION_MARGIN);
      const clip = { x: 0, y: top, width: window.width, height: Math.min(region.y + region.height + REGION_MARGIN - top, Math.round(window.width * REGION_MAX_RATIO)) };
      const clipped = await regionScreenshot(page, clip, { path: file("screenshotRegion") }).then(
        () => true,
        () => false,
      );
      // The cut-out can resize the window as well: a state that is gone after it is not trusted to be in it, and the gate gets the picture of the window.
      if (clipped && (await stillHolds()) !== false) regionClip = clip;
      else delete files.screenshotRegion;
    }
    await wholePageScreenshot(page, { path: file("screenshotFullPage") });
    const heldAfterWholePage = await stillHolds();
    // Gone during the picture of the whole page: that picture shows the page without the state, and goes to no judge.
    if (heldAfterWholePage === false) delete files.screenshotFullPage;
    return { ...framing, heldAfterPicture: held, ...(regionClip ? { regionClip } : {}), heldAfterWholePage };
  }

  private async measure(outer: Page, page: Page, id: string, post: Postcondition | null, files: Record<string, string>, retriedAfterTimeout = false): Promise<Pick<CapturedState, "dir" | "files" | "engineSummary" | "contrast" | "largestOverlayShare" | "stillReachedAfterMeasuring" | "measurementsFailed"> & { clippedBefore: { path: string[] }[] }> {
    const dir = join("site-states", id);
    const absolute = join(this.runDir, dir);
    const file = this.fileIn(id, files);
    const write = this.writeIn(id, files);
    // Where the opening left focus: the Tab walk starts there. What is measured before the walk moves focus, the
    // contrast of text that shows only with focus presses Tab, so the place is read now and given back to the walk (#929).
    const openedFocus = await call<{ path: string[] } | null>(page, "focusState");
    const engines = await runEngines(page);
    await write("engines", retriedAfterTimeout ? { ...engines, retriedAfterTimeout: true } : engines);
    const stateFacts = await collectFacts(page);
    await write("facts", stateFacts);
    // Whether the page is still read behind a menu over the whole window (1.3.2): before anything moves focus or the window.
    const behind = await orNotMeasured("wat achter een laag over het hele venster ligt", behindLayer(page, openedFocus?.path ?? null));
    await writeFileAtomic(file("accessibilityTree"), `${await page.locator("body").ariaSnapshot()}\n`);
    // What is cut off in this state as it is: the wider text spacing is compared with this, on the state opened again.
    const clippedBefore = (await call<{ clipped: { path: string[] }[] }>(page, "overflowReport")).clipped;
    const { contrast, counts } = await this.contrastOf(page);
    await write("contrast", contrast);
    const stillReached = post ? (await holds(outer, post)).holds : null;
    // These two scroll the window and put it back. The page then gets one scroll event, which can close a menu, a popover or a
    // cookie notice: they come after the engines, the facts, the contrast and the check that the state still holds.
    const covering = await overlays(page);
    await write("overlays", covering);
    await write("targets", await call(page, "targetSizes", { followScroll: true }));
    // The measurements that resize the window come after the ones that count most: they can close what was opened, and say so.
    const stillThere = async (): Promise<boolean | null> => (post ? (await holds(outer, post)).holds : null);
    const failed: MeasurementFailed[] = [];
    const extra = async (key: StateFile, work: () => Promise<Record<string, unknown>>): Promise<void> => {
      try {
        await write(key, { ...(await work()), stateStillReachedAfterwards: await stillThere() });
      } catch (error) {
        delete files[key];
        const reasonNl = (error as Error).message.split("\n")[0]!;
        // A page on full screen refuses every resize: another sweep meets the same.
        failed.push({ variant: key, reasonNl, again: !reasonNl.startsWith(RESIZE_IN_FULLSCREEN_NL.split(".")[0]!) });
        process.stderr.write(`sitemodel: ${id} ${key} niet gemeten: ${reasonNl}\n`);
      }
    };
    // The tab is what is resized, also for a state measured inside an embedded window: its size is the window of the user.
    const size = outer.viewportSize() ?? DEFAULT_VIEWPORT;
    // Whether the state is still open at the small size itself, before the window is put back (#828).
    const atSize = (measured: { report: Record<string, unknown>; visibleControls: string[] }, viewport: { width: number; height: number }, held: boolean | null): Record<string, unknown> => ({ viewport, ...measured.report, visibleControls: measured.visibleControls, stateStillReachedAtSize: held });
    await extra("order", async () => ({ ...(await visualOrder(page)), behind }));
    // The text of the opened state, and the language of that text and of every text alternative and name in it (3.1.2).
    await writeFileAtomic(file("text"), `${await call<string>(page, "bodyText")}\n`);
    await extra("languages", async () => ({ ...(await languagesOf(page, { blocks: "state" })) }));
    // Repeated items and icons in the opened state that differ only in colour, such as the results of a search (1.4.1).
    await extra("colourOnly", async () => ({ ...(await colourOnly(page)) }));
    // Every picture in the state, cut out and read with text recognition (1.1.1, 1.4.5): a picture a page had is not read again.
    await extra("pictures", async () => ({ ...(await picturesWithText(page, join(absolute, "pictures"), join(dir, "pictures"), this.pictureCache)) }));
    await extra("reflow", async () => {
      let held: boolean | null = null;
      const viewport = { width: 320, height: 256 };
      const measured = await overflowAtSize(page, viewport, file("reflowScreenshot"), async () => void (held = await stillThere()));
      return atSize(measured, viewport, held);
    });
    // The drawn size of the text as the state is, and at 200% zoom: what only the text larger is laid next to.
    const sizesBefore = await orNotMeasured("de tekstgrootte in de toestand", textSizes(page));
    let sizesAtZoom: TextSize[] = [];
    // A window narrower than twice 320 pixels at 200% is narrower than the reflow width: that is the measurement above, for 1.4.10.
    if (size.width >= ZOOM200_MIN_WIDTH)
      await extra("zoom200", async () => {
        let held: boolean | null = null;
        const half = { width: Math.round(size.width / 2), height: Math.round(size.height / 2) };
        const measured = await overflowAtSize(page, half, file("zoom200Screenshot"), async () => {
          sizesAtZoom = await textSizes(page);
          held = await stillThere();
        });
        return atSize(measured, half, held);
      });
    // A panel next to the page in this window can cover all of it on a phone: what lies behind it is read there too (1.3.2).
    if (files.order && size.width > NARROW.width) {
      const narrow = atViewport(page, NARROW, async () => {
        const stateStillReached = await stillThere();
        return { stateStillReached, behind: stateStillReached === false ? null : await behindLayer(page, openedFocus?.path ?? null) };
      });
      const before = JSON.parse(await readFile(file("order"), "utf8")) as Record<string, unknown>;
      await write("order", { ...before, behindNarrow: await orNotMeasured("wat er op een smal scherm achter een laag over het hele venster ligt", narrow) });
    }
    // Only the text larger, in the window of the state (1.4.4): no new load, the font size is put back afterwards.
    // A failure is written down too: the state was tried, and the gate does not send the sweep back for it.
    const scaled = await (async () => {
      if (isNotMeasured(sizesBefore)) throw new Error(sizesBefore.reasonNl);
      return textScaling(page, sizesBefore, sizesAtZoom, file("textScalingScreenshot"));
    })().then(
      (scaling) => ({ ok: true as const, scaling }),
      (error: Error) => ({ ok: false as const, reasonNl: `alleen de tekst vergroten lukte niet: ${error.message.split("\n")[0]}` }),
    );
    if (scaled.ok) {
      // Whether the state still holds is asked apart: a check that throws does not undo a measurement that worked.
      const stillReached = await stillThere().catch(() => null); // empty: null says it is not known
      await write("textScaling", { viewport: size, ...scaled.scaling, stateStillReachedAfterwards: stillReached });
    } else {
      delete files.textScalingScreenshot;
      await write("textScaling", { viewport: size, failedNl: scaled.reasonNl });
    }
    // The Tab walk comes last: it moves focus, which can close what was opened. It starts where the opening left focus, so inside an opened dialog it stays there.
    // Whether the state held before and after the walk: what resized the window before it can have closed it, and so can the walk itself.
    // Focus back where the opening left it; with none, or when that element takes focus no more, the walk starts at the top.
    const back = await focusBack(page, openedFocus?.path ?? null);
    const start = back === "element" ? {} : { ...(back === "top" ? { startedAtTop: true } : {}), ...(openedFocus ? { startNl: back === "top" ? START_AT_TOP_NL : START_ELSEWHERE_NL } : {}) };
    // Asked after focus went back: moving focus can close what was opened.
    const heldBefore = await stillThere();
    // Whether it held after is asked right after the last Tab, before the walk takes focus away to compare.
    const walked = await tabWalk(page, { continueAfterFocusLoss: true, ...(back === "top" ? { fromTop: true } : {}), focusDir: join(absolute, "focus"), focusPath: join(dir, "focus"), maxStops: STATE_TAB_STOPS, stillOpen: stillThere });
    await write("tabwalk", { ...walked, ...start, stateStillReachedBefore: heldBefore });
    // What can be a time limit in this state (2.2.1). Waiting timers are set off, which changes the page: after everything else but the paste.
    await extra("timeLimits", async () => ({ ...(await timeLimits(page, this.seededCookies)) }));
    // Pasting into every password field and field for a one-time code in this state (3.3.8). The probe closes the context of this
    // opening before it lets anything leave again, so it comes after every other measurement of it; whether the state still holds is read before.
    // Nothing else measures on this opening: what comes after (`reopened`) opens the state anew.
    try {
      const reached = await stillThere();
      const probe = await pasteProbe(page, this.guard, { passwordFieldsInFacts: passwordFieldsIn((stateFacts.controls as { tag?: string; type?: string | null }[] | undefined) ?? []) });
      await write("paste", { ...probe, stateStillReachedAfterwards: reached });
    } catch (error) {
      delete files["paste"];
      process.stderr.write(`sitemodel: ${id} paste niet gemeten: ${(error as Error).message.split("\n")[0]}\n`);
    }
    return { dir, files, engineSummary: engines.summary, contrast: counts, largestOverlayShare: covering[0]?.share ?? 0, stillReachedAfterMeasuring: stillReached, clippedBefore, ...(failed.length > 0 ? { measurementsFailed: failed } : {}) };
  }

  /**
   * The state opened again for what the first opening cannot show: with the wider text
   * spacing in force before the first step of the recipe, and on the dark colour scheme.
   */
  private async reopened(opener: StateOpener, open: (how: StateVariant) => Promise<Opened>, files: Record<string, string>, clippedBefore: { path: string[] }[]): Promise<Pick<CapturedState, "contrastDark" | "variantsNotReached">> {
    const file = this.fileIn(opener.base.id, files);
    const write = this.writeIn(opener.base.id, files);
    const notReached: NonNullable<CapturedState["variantsNotReached"]> = [];
    const wide = await open({ spaced: true });
    if (wide.reached && wide.surface) {
      await frameState(wide.surface.page, wide.post);
      const effect = await spacingEffect((await this.viewOf(wide.surface.page, opener.frame)).view, clippedBefore, file("textSpacingScreenshot"));
      await write("textSpacing", { ...effect, appliedBeforeOpening: true, reachedWithSpacing: true, stateStillReachedAfterwards: wide.post ? (await holds(wide.surface.page, wide.post)).holds : null });
    } else {
      // A state that does not open any more with the wider spacing is itself what the measurement found.
      notReached.push({ variant: "textSpacing", reasonNl: wide.reasonNl });
      await write("textSpacing", { note: TEXT_SPACING_NOTE, appliedBeforeOpening: true, reachedWithSpacing: false, reasonNl: wide.reasonNl });
    }
    await wide.surface?.context.close().catch(() => undefined);
    // Back with Shift+Tab and along with the arrow keys from where focus is after opening: does a fixed bar cover what has focus (2.4.11)?
    const keys = await open({ keys: true });
    let hasList = false;
    if (keys.reached && keys.surface) {
      const { view } = await this.viewOf(keys.surface.page, opener.frame);
      // Asked before the walk: Shift+Tab leaves the field, and the list under it closes.
      hasList = await hasOpenChoices(view).catch(() => false); // empty: read as no list; the walk below fails on the same page and says so
      // Whether the state held is asked right after the walk back with Shift+Tab, before focus is put elsewhere for the arrow keys.
      const post = keys.post;
      const outer = keys.surface.page;
      const walked = await focusCoveredInState(view, join(this.runDir, "site-states", opener.base.id, "focus-covered"), join("site-states", opener.base.id, "focus-covered"), async () => (post ? (await holds(outer, post)).holds : null));
      await write("focusCovered", { ...walked, stateStillReachedAfterwards: walked.stateStillReachedAfterwards ?? null });
    } else notReached.push({ variant: "focusCovered", reasonNl: keys.reasonNl });
    await keys.surface?.context.close().catch(() => undefined);
    // With a list of choices open: the choice the arrow keys go to, in both schemes (1.4.3). Each on an opening of its own, as the walk and the pictures close such a list.
    if (hasList) {
      const measured: ChosenOption[] = [];
      for (const scheme of opener.ownScheme ? (["light"] as const) : (["light", "dark"] as const)) {
        const listed = await open(scheme === "dark" ? { scheme } : { keys: true });
        if (listed.reached && listed.surface) {
          const { view } = await this.viewOf(listed.surface.page, opener.frame);
          const row = await chosenOption(view, scheme, file(scheme === "dark" ? "chosenOptionPictureDark" : "chosenOptionPicture")).catch((error: Error) => error);
          if (row instanceof Error || row === null) notReached.push({ variant: `chosenOption (${scheme === "dark" ? "donker" : "licht"})`, reasonNl: row === null ? "de lijst was bij het opnieuw openen dicht" : firstLineOf(row) });
          else measured.push(row);
        } else notReached.push({ variant: `chosenOption (${scheme === "dark" ? "donker" : "licht"})`, reasonNl: listed.reasonNl });
        await listed.surface?.context.close().catch(() => undefined);
      }
      for (const key of ["chosenOptionPicture", "chosenOptionPictureDark"] as const) if (files[key] && !existsSync(join(this.runDir, files[key]!))) delete files[key];
      if (measured.length > 0) await write("chosenOption", { measured });
    }
    // A form the recipe filled in and did not send: sent now, as a visitor does, and the timers that starts measured (2.2.1).
    const fields = filledFields(opener.base.recipe ? this.recipes[opener.base.recipe] : undefined);
    if (fields.length > 0) {
      const sent = await open({ submit: true });
      if (sent.reached && sent.surface) {
        const { view } = await this.viewOf(sent.surface.page, opener.frame);
        const permission = writesForRun(this.runDir);
        const mayWrite = (url: string): boolean => permission !== null && URL.canParse(url) && writeOriginsOf(permission).includes(new URL(url).origin);
        try {
          await write("timeLimitsAfterSubmit", { ...(await timeLimitsAfterSubmit(view, fields, mayWrite, this.seededCookies)) });
        } catch (error) {
          delete files["timeLimitsAfterSubmit"];
          notReached.push({ variant: "timeLimitsAfterSubmit", reasonNl: `versturen en meten mislukte: ${(error as Error).message.split("\n")[0]}` });
        }
      } else notReached.push({ variant: "timeLimitsAfterSubmit", reasonNl: sent.reasonNl });
      await sent.surface?.context.close().catch(() => undefined);
    }
    // A blocker has dark states of its own.
    if (opener.ownScheme) return { contrastDark: null, ...(notReached.length > 0 ? { variantsNotReached: notReached } : {}) };
    let contrastDark: CapturedState["contrastDark"] = null;
    const dark = await open({ scheme: "dark" });
    if (dark.reached && dark.surface) {
      await frameState(dark.surface.page, dark.post);
      await waitForPictures(dark.surface.page);
      const { view } = await this.viewOf(dark.surface.page, opener.frame);
      await pictureFile(view, file("screenshotDark"));
      const { contrast, counts } = await this.contrastOf(view);
      await write("contrastDark", contrast);
      contrastDark = counts;
    } else notReached.push({ variant: "contrastDark", reasonNl: dark.reasonNl });
    await dark.surface?.context.close().catch(() => undefined);
    return { contrastDark, ...(notReached.length > 0 ? { variantsNotReached: notReached } : {}) };
  }

  /**
   * The picture of an opened state. A state that is gone by the time of its picture, such as focus that left a skip link,
   * is opened once more through `reopen`; `drop` closes the surface that is not used. When the state does not open again,
   * the first opening stands with its picture, which says the state was gone, and `reopenFailed` says so.
   */
  private async pictureHeld(
    opener: StateOpener,
    files: Record<string, string>,
    first: Opened & { surface: Surface },
    reopen: () => Promise<Opened>,
    drop: (surface: Surface) => Promise<void>,
  ): Promise<{ opened: Opened & { surface: Surface }; view: Page; frame?: NonNullable<CapturedState["frame"]>; picture: StatePicture; reopenFailed?: true }> {
    const id = opener.base.id;
    const { view, frame } = await this.viewOf(first.surface.page, opener.frame);
    const picture = await this.picture(first.surface.page, view, id, first.post, files);
    const firstPictured = { opened: first, view, ...(frame ? { frame } : {}), picture };
    if (picture.heldAfterPicture !== false) return firstPictured;
    process.stderr.write(`sitemodel: ${id} nog een keer geopend: de toestand was weg toen het beeld werd gemaakt\n`);
    const again = await reopen();
    if (!again.reached || !again.surface) {
      if (again.surface) await drop(again.surface);
      process.stderr.write(`sitemodel: ${id} ging niet nog een keer open (${again.reasonNl ?? "geen reden"}); het beeld van de eerste opening blijft\n`);
      return { ...firstPictured, reopenFailed: true };
    }
    await drop(first.surface);
    const opened = { ...again, surface: again.surface };
    const seen = await this.viewOf(opened.surface.page, opener.frame);
    return { opened, view: seen.view, ...(seen.frame ? { frame: seen.frame } : {}), picture: await this.picture(opened.surface.page, seen.view, id, opened.post, files) };
  }

  /** Close a surface of a state and forget it. */
  private static drop(surfaces: Surface[]): (surface: Surface) => Promise<void> {
    return async (surface) => {
      const index = surfaces.indexOf(surface);
      if (index >= 0) surfaces.splice(index, 1);
      await surface.context.close().catch(() => undefined);
    };
  }

  /**
   * Only the picture of a state whose measurement stands, taken again: the state is opened, framed and pictured as
   * `capture` does, and the measurements of the earlier sweep are kept. Null when the state did not open: then it is captured whole.
   */
  private async retakePicture(opener: StateOpener & { open: NonNullable<StateOpener["open"]> }, state: CapturedState): Promise<CapturedState | null> {
    const surfaces: Surface[] = [];
    const open = async (): Promise<Opened> => {
      const opened = await opener.open({});
      if (opened.surface) surfaces.push(opened.surface);
      return opened;
    };
    const limited = await withinTime(PAGE_LIMITS_MS.state, async (): Promise<CapturedState | null> => {
      const opened = await open();
      if (!opened.reached || !opened.surface) return null;
      const files = { ...state.files };
      const { picture } = await this.pictureHeld(opener, files, { ...opened, surface: opened.surface }, open, ModelSweep.drop(surfaces));
      // Taken again with the recipe of the stamp: whatever it shows, the next sweep does not take it again for the same reason.
      return { ...state, files, picture: { ...picture, retaken: true } };
    });
    return limited.ok ? limited.value : null;
  }

  /** The text, structure and controls of the page a state stands on, or of the embedded window it is measured in, as they are now. */
  private async contentOfState(surface: Surface, frame: string | undefined): Promise<ContentNow> {
    const snapshot = await call<string>((await this.viewOf(surface.page, frame)).view, "visitorSnapshot");
    return { sha256: sha256(snapshot), snapshot };
  }

  /**
   * Why a state is captured again although its recipe is the same: what it shows when it is opened now differs from what the
   * stamp was made of. Null when it still shows that. The state is opened and not only its page loaded, because what a click
   * brings in is not on the page before it. What is still arriving gets as long as the content of a page gets.
   */
  private async contentChangedNl(opener: StateOpener & { open: NonNullable<StateOpener["open"]> }, stamp: StateStamp<CapturedState>, others: () => Promise<string[]>): Promise<string | null> {
    if (stamp.contentVersion !== CONTENT_VERSION || stamp.contentSha256 === undefined) return "de inhoud van de vorige opname is niet te vergelijken";
    const limited = await tryPages(PAGE_LIMITS_MS.state, async (): Promise<string | null> => {
      const opened = await opener.open({ keys: true });
      if (!opened.reached || !opened.surface) return `de toestand ging niet open om de inhoud te vergelijken${opened.reasonNl ? ` (${opened.reasonNl})` : ""}`;
      let now = await this.contentOfState(opened.surface, opener.frame);
      for (let waited = 0; now.sha256 !== stamp.contentSha256 && waited < STEADY.limitMs; waited += STEADY.intervalMs) {
        await opened.surface.page.waitForTimeout(STEADY.intervalMs);
        now = await this.contentOfState(opened.surface, opener.frame);
      }
      if (now.sha256 === stamp.contentSha256) return null;
      // empty: without the earlier text the reason says only that it differs
      const before = await readFile(join(this.runDir, "site-states", opener.base.id, STATE_CONTENT), "utf8").then((text) => text.replace(/\n$/, ""), () => null);
      if (before === null) return "inhoud anders";
      // A part that stands on every page and shows another text on every load, as for a page. The pages are measured already, so they
      // are laid next to what the state shows now: a text the owner changed on all of them reads the same there, and is a change.
      return siteWidePart(now.snapshot, before, await others()) === null ? `inhoud anders, ${firstDifference(before, now.snapshot)}` : null;
    });
    return limited.ok ? limited.value : `de inhoud was niet te vergelijken (${limited.reason})`;
  }

  /** `retriedAfterTimeout` marks the run of the rule engines as the one retry after an engine ran out of time in this state before. */
  private async capture(opener: StateOpener & { open: NonNullable<StateOpener["open"]> }, retriedAfterTimeout = false, noted: { content?: ContentNow } = {}): Promise<CapturedState> {
    const { base } = opener;
    const empty = { url: null, viewport: null, stillReachedAfterMeasuring: null, dir: null, files: {}, engineSummary: null, contrast: null, largestOverlayShare: null };
    const surfaces: Surface[] = [];
    const open = async (how: StateVariant = {}): Promise<Opened> => {
      const opened = await opener.open(how);
      if (opened.surface) surfaces.push(opened.surface);
      return opened;
    };
    let clippedBefore: { path: string[] }[] = [];
    const limited = await withinTime(PAGE_LIMITS_MS.state, async (): Promise<CapturedState> => {
      let opened = await open();
      // A stylesheet or script of the site itself that failed on the way: the state is opened once more, before anything is measured.
      if (opened.surface && missedOn(opened.surface).length > 0) {
        process.stderr.write(`sitemodel: ${base.id} nog een keer geopend: ${missedNl(missedOn(opened.surface))}\n`);
        await opened.surface.context.close().catch(() => undefined);
        surfaces.length = 0;
        opened = await open();
      }
      const where = { url: opened.surface?.page.url() ?? null, viewport: opened.surface?.page.viewportSize() ?? null, ...(opened.firstTimeoutNl !== undefined ? { firstTimeoutNl: opened.firstTimeoutNl } : {}) };
      if (!opened.reached || !opened.surface) return { ...base, ...empty, ...where, reached: false, reasonNl: opened.reasonNl };
      // What a later sweep lays its own opening next to. Read once and without waiting, so that nothing is measured later for it.
      const content = await this.contentOfState(opened.surface, opener.frame).catch(() => null); // empty: without it the next sweep captures the state again
      if (content) noted.content = content;
      const files: Record<string, string> = {};
      const pictured = await this.pictureHeld(opener, files, { ...opened, surface: opened.surface }, open, ModelSweep.drop(surfaces));
      let { opened: measuredOn, view, frame } = pictured;
      const { picture } = pictured;
      // Only an open state is measured. Taking the picture can close it, by scrolling or by resizing the window: then it is
      // opened once more for the measurements, and the picture stays. When it does not open again, the explorer gets it back.
      if (measuredOn.post && !(await holds(measuredOn.surface.page, measuredOn.post)).holds) {
        const fresh = pictured.reopenFailed ? null : await open();
        if (!fresh?.reached || !fresh.surface) {
          const reasonNl = `de toestand was na het maken van het beeld weg en ging niet nog een keer open${fresh?.reasonNl ? ` (${fresh.reasonNl})` : ""}`;
          return { ...base, ...empty, ...where, reached: false, reasonNl };
        }
        process.stderr.write(`sitemodel: ${base.id} nog een keer geopend voor de metingen: het beeld sloot de toestand\n`);
        await ModelSweep.drop(surfaces)(measuredOn.surface);
        measuredOn = { ...fresh, surface: fresh.surface };
        ({ view, frame } = await this.viewOf(measuredOn.surface.page, opener.frame));
      }
      opened = measuredOn;
      const { clippedBefore: clipped, ...measured } = await this.measure(measuredOn.surface.page, view, base.id, opened.post, files, retriedAfterTimeout);
      clippedBefore = clipped;
      return { ...base, ...where, reached: true, reasonNl: null, ...measured, picture, ...(frame ? { frame } : {}), ...(opened.spoken ? { spokenByItself: opened.spoken } : {}), ...(opened.text ? { textOnOpening: opened.text } : {}), ...(opened.muchRead ? { muchReadOnOpening: opened.muchRead } : {}) };
    });
    const refusals = new Map<string, NonNullable<CapturedState["refused"]>[number]>();
    for (const entry of surfaces[0]?.guard.blocked ?? []) {
      let address = entry.url;
      try {
        const parsed = new URL(entry.url.split(" ")[0]!);
        address = `${parsed.host}${parsed.pathname}`;
      } catch {
        // Kept as it was recorded.
      }
      const key = `${entry.kind} ${entry.method} ${address}`;
      refusals.set(key, { kind: entry.kind, method: entry.method, address, count: (refusals.get(key)?.count ?? 0) + 1 });
    }
    const state: CapturedState = { ...(limited.ok ? limited.value : { ...base, ...empty, reached: false, reasonNl: limited.reason }), refused: [...refusals.values()].sort((a, b) => b.count - a.count).slice(0, 20) };
    const missed = surfaces[0] ? missedOn(surfaces[0]) : [];
    if (missed.length > 0) state.notLoaded = missed;
    if (state.reached) {
      // A limit of its own: what the first opening measured stands, whatever happens here.
      const again = await withinTime(PAGE_LIMITS_MS.state, () => this.reopened(opener, open, state.files, clippedBefore));
      Object.assign(state, again.ok ? again.value : { contrastDark: null, variantsNotReached: ["textSpacing", "focusCovered", "contrastDark", ...(filledFields(opener.base.recipe ? this.recipes[opener.base.recipe] : undefined).length > 0 ? ["timeLimitsAfterSubmit"] : [])].filter((variant) => !state.files[variant] && !(variant === "contrastDark" && opener.ownScheme)).map((variant) => ({ variant, reasonNl: again.reason })) });
    }
    process.stderr.write(`sitemodel: ${state.id} ${state.reached ? "vastgelegd" : `niet bereikt: ${state.reasonNl}`}${state.firstTimeoutNl !== undefined ? ` (tweede poging; de eerste stopte op een time-out: ${state.firstTimeoutNl})` : ""}\n`);
    return state;
  }

  /**
   * Every state of the model with the way to open it: each blocker as it stands on the page
   * its recipe was recorded on, wide and narrow, light and dark, and each component and
   * process as its recipe opens it. The sweep and the probes open a state through this, and no other way.
   */
  openers(): StateOpener[] {
    const list: StateOpener[] = [];
    for (const blocker of this.model.blockers) {
      const url = this.recipes[blocker.recipe]!.start?.url ?? this.model.baseUrl;
      for (const variant of BLOCKER_VARIANTS) {
        const options = `${variant.width === DEFAULT_VIEWPORT.width ? "" : ` --width ${variant.width}`}${variant.scheme === "light" ? "" : ` --scheme ${variant.scheme}`}`;
        list.push({
          base: { id: `blocker-${blocker.id}${variant.suffix}`, kind: "blocker", modelId: blocker.id, pageTypes: this.model.pageTypes.map((type) => type.id), recipe: null, openWith: `${url} --with-blockers${options}` },
          primary: variant.suffix === "",
          ownScheme: true,
          startUrl: url,
          key: stateKey({ id: `blocker-${blocker.id}${variant.suffix}`, kind: "blocker", startUrl: url }, blocker.postcondition, this.recipes[blocker.recipe], blocker.triggerSteps),
          open: async (how = {}) => {
            // A clean context: nothing seeded, so the blocker comes up as it does for a first visit.
            let surface: Surface;
            try {
              ({ surface } = await openSurface(this.env, { url, width: variant.width, height: variant.height, scheme: variant.scheme }, how.spaced ? spaced : undefined));
            } catch (error) {
              // An origin the run is not asking now: the state is not reached, and the reason says why.
              return { surface: null, reached: false, reasonNl: (error as Error).message.split("\n")[0]!, post: null };
            }
            // A notice that waits for the visitor is called up as its recipe does it.
            if (blocker.triggerSteps !== undefined && (await holds(surface.page, blocker.postcondition)).holds) {
              const missing = await callUpBlocker(this.env, surface, blockerParts(this.recipes[blocker.recipe]!.steps, blocker.triggerSteps).trigger, blocker.postcondition);
              if (missing !== null) return { surface, reached: false, reasonNl: `de blokkade is op deze pagina niet op te roepen: ${missing}`, post: null };
            }
            const gone = await holds(surface.page, blocker.postcondition);
            return { surface, reached: !gone.holds, reasonNl: gone.holds ? `de blokkade staat niet op deze pagina (${gone.detail})` : null, post: null };
          },
        });
      }
    }
    for (const [kind, entries] of [["component", this.model.components], ["process", this.model.processes]] as const) {
      for (const entry of entries) {
        // The state carries the name of its recipe: the one name a judge can also give to `open --state`.
        const base = { id: entry.recipe ?? `${kind}-${entry.id}`, kind, modelId: entry.id, pageTypes: "pageTypes" in entry ? entry.pageTypes : [], recipe: entry.recipe, openWith: entry.recipe === null ? null : `--state ${entry.recipe}` };
        if (entry.recipe === null) {
          list.push({ base, primary: true, ownScheme: false, startUrl: null, key: "", open: null, notOpenedNl: (entry as { notOpenedNl?: string }).notOpenedNl ?? "" });
          continue;
        }
        const recipe = this.recipes[entry.recipe]!;
        // A state inside an embedded window that counts is measured in that window, not on the page around it.
        const address = (entry as { frame?: string }).frame ?? entry.postcondition?.frame;
        const inFrame = address !== undefined && this.model.frames.some((frame) => frame.address === address && frameStanding(frame).counts);
        list.push({
          base,
          primary: true,
          ownScheme: false,
          ...(inFrame ? { frame: address } : {}),
          startUrl: recipe.start?.url ?? null,
          ...(kind === "component" && recipe.start
            ? {
                recordedIn: { width: recipe.start.width, height: recipe.start.height },
                openOn: (url: string, size: { width: number; height: number }) => openComponentOn(this.env, { ...recipe, start: recipe.start! }, entry.postcondition, url, size),
              }
            : {}),
          key: stateKey({ id: base.id, kind, startUrl: recipe.start?.url ?? null }, entry.postcondition, recipe),
          open: async (how = {}) => {
            // The reader listens once, on the opening that is measured; the other openings repeat it for another scheme or spacing.
            const speech: LastStepSpeech | undefined = how.scheme || how.spaced || how.keys || how.submit ? undefined : { heard: [] };
            const replay = await onceMoreAfterTimeout(() => {
              // What the reader heard on an attempt that stopped does not belong to the opening that counts.
              if (speech) {
                speech.heard.length = 0;
                delete speech.notHeard;
                delete speech.text;
                delete speech.muchRead;
              }
              return replayFromClean(this.env, recipe, entry.postcondition, how.scheme ? { scheme: how.scheme } : {}, how.spaced ? spaced : undefined, speech);
            });
            return { surface: replay.surface, reached: replay.ok, reasonNl: replay.reasonNl, post: entry.postcondition, ...(speech?.notHeard ? { spoken: speech.notHeard } : speech && speech.heard.length > 0 ? { spoken: spokenByItself(speech.heard) } : {}), ...(speech?.text ? { text: speech.text } : {}), ...(speech?.muchRead ? { muchRead: speech.muchRead } : {}), ...(replay.firstTimeoutNl !== undefined ? { firstTimeoutNl: replay.firstTimeoutNl } : {}) };
          },
        });
      }
    }
    return list;
  }

  /**
   * A component on one page of every page type it stands on, in a portrait window: does it open
   * there and what does it show. What an earlier sweep found for a page type is kept while its page is the same.
   */
  private async instances(opener: StateOpener, state: CapturedState, samePage: (pageType: string) => boolean): Promise<StateInstance[]> {
    const rows: StateInstance[] = [];
    const openOn = opener.openOn;
    if (!openOn || !opener.recordedIn) return rows;
    const size = windowOnPageTypes(opener.recordedIn, this.model.components.find((component) => component.id === opener.base.modelId)?.viewport ?? null);
    for (const typeId of state.pageTypes) {
      const type = this.model.pageTypes.find((entry) => entry.id === typeId);
      if (!type) continue;
      // A row opened while a stylesheet or script of the site did not arrive is opened again.
      const known = !samePage(typeId) ? undefined : state.perPageType?.find((entry) => entry.pageType === typeId && entry.url === type.representative && entry.reached && (entry.notLoaded ?? []).length === 0);
      if (known) {
        rows.push(known);
        continue;
      }
      const base = { pageType: typeId, url: type.representative, viewport: size };
      const shot = join("site-states", state.id, "types", `${typeId.replace(/[^a-z0-9-]/gi, "_")}.png`);
      const limited = await tryPages(PAGE_LIMITS_MS.component, async (): Promise<StateInstance> => {
        let opened = await openOn(type.representative, size);
        // A stylesheet or script of the site itself that failed on the way: the page is opened once more, before it is pictured.
        if (opened.surface && missedOn(opened.surface).length > 0) {
          process.stderr.write(`sitemodel: ${state.id} op ${typeId} nog een keer geopend: ${missedNl(missedOn(opened.surface))}\n`);
          opened = await openOn(type.representative, size);
        }
        const retried = opened.firstTimeoutNl !== undefined ? { firstTimeoutNl: opened.firstTimeoutNl } : {};
        if (retried.firstTimeoutNl !== undefined) process.stderr.write(`sitemodel: ${state.id} op ${typeId}: tweede poging na een time-out (${retried.firstTimeoutNl})\n`);
        if (!opened.reached || !opened.surface) return { ...base, reached: false, reasonNl: opened.reasonNl, opened: [], screenshot: null, rotatedQuarterTurn: 0, ...retried };
        // Framed on what the recipe changed on this page, as the picture of the state itself.
        const post = this.model.components.find((component) => component.id === state.modelId)?.postcondition ?? null;
        await frameState(opened.surface.page, post);
        await waitForPictures(opened.surface.page);
        await pictureFile(opened.surface.page, join(this.runDir, shot));
        const content = await call<ContentInventory>(opened.surface.page, "contentInventory");
        const missed = missedOn(opened.surface);
        return { ...base, reached: true, reasonNl: null, opened: opened.opened, screenshot: shot, rotatedQuarterTurn: content.rotatedQuarterTurn.length, ...retried, ...(missed.length > 0 ? { notLoaded: missed } : {}) };
      });
      rows.push(limited.ok ? limited.value : { ...base, reached: false, reasonNl: limited.reason, opened: [], screenshot: null, rotatedQuarterTurn: 0 });
    }
    process.stderr.write(`sitemodel: ${state.id} op ${rows.filter((row) => row.reached).length} van ${rows.length} paginatypen geopend in een staand venster\n`);
    return rows;
  }

  /**
   * Capture every state of the model once. A state an earlier sweep captured with the same
   * recipe and postcondition, and that still shows the same when it is opened, is kept as it is; with `fresh` every state is captured again.
   * With `atOnce` more than one state is captured at the same time; what is written is the same.
   * `seenPictures` holds the pictures the pages of this sweep read: a state counts a picture as read only when no page did.
   */
  async captureStates(options: { fresh?: Fresh; atOnce?: number; seenPictures?: Set<string> } = {}): Promise<CapturedState[]> {
    const openers = this.openers();
    const root = join(this.runDir, "site-states");
    // What an earlier sweep captured under names the model no longer has must not linger next to the new states.
    if (options.fresh === true) await rm(root, { recursive: true, force: true });
    else for (const name of existsSync(root) ? await readdir(root) : []) if (!openers.some((opener) => opener.base.id === name)) await rm(join(root, name), { recursive: true, force: true });
    const rejected = await rejectedPictures(this.runDir);
    const pages = await this.pagesNow();
    const captured = await inOrder(openers.length, options.atOnce ?? 1, (index) => timelineSpan(`toestand ${openers[index]!.base.id}`, () => this.captureOne(openers[index]!, root, pages, rejected, options.fresh)), (_, entry) => void (entry.reused && this.reusedStates.push(entry.state.id)));
    // A picture that two states read at the same time counts where it would have with one state after the other.
    const seen = options.seenPictures ?? new Set<string>();
    for (const { state, reused } of captured) {
      const path = state.files.pictures;
      if (reused || !path || !existsSync(join(this.runDir, path))) continue;
      const report = await readJson<PictureReport & Record<string, unknown>>(join(this.runDir, path));
      if (recountRecognised([report], seen).length > 0) await writeJson(join(this.runDir, path), report);
    }
    return captured.map((entry) => entry.state);
  }

  /** The pages of the sample as `collect` just left them: the hash of the content per address, and the contents themselves, read once when asked for. */
  private async pagesNow(): Promise<PagesNow> {
    const items = (await readStamp<{ items: { url: string; slug: string; kind: string }[] }>(join(this.runDir, "sample.json")))?.items ?? [];
    const stamps = await measuredPages(this.runDir, items);
    let read: Promise<string[]> | undefined;
    return {
      sha256: new Map(items.flatMap((item) => (item.kind !== "embedded" && stamps[item.slug] ? [[item.url, stamps[item.slug]!.contentSha256] as const] : []))),
      contents: () =>
        (read ??= Promise.all(
          items.filter((item) => item.kind !== "embedded").map((item) => readFile(pageContentPath(this.runDir, item.slug), "utf8").then((text) => text.replace(/\n$/, ""), () => null)), // empty: a page that was not measured is left out of the comparison
        ).then((texts) => texts.filter((text) => text !== null))),
    };
  }

  /** One state: kept from an earlier sweep, or captured now. */
  private async captureOne(opener: StateOpener, root: string, pages: PagesNow, rejected: Map<string, Set<string>> = new Map(), fresh?: Fresh): Promise<{ state: CapturedState; reused: boolean }> {
    if (!opener.open) {
      return { state: { ...opener.base, refused: [], url: null, viewport: null, reached: false, reasonNl: `de verkenner kon het niet openen: ${opener.notOpenedNl ?? ""}`, stillReachedAfterMeasuring: null, dir: null, files: {}, engineSummary: null, contrast: null, largestOverlayShare: null }, reused: false };
    }
    const stampPath = join(root, opener.base.id, STATE_STAMP);
    const stamp = standsUnder(stampPath, fresh) ? await readStamp<StateStamp<CapturedState>>(stampPath) : null;
    let state: CapturedState;
    // A rule engine that ran out of time in this state before gets one more try; the measurement taken now is that try, whatever else made it.
    const engines = stamp?.state.files.engines;
    const timedOut = engines ? enginesToRetry([await readStamp<EngineRun>(join(this.runDir, engines))]) : [];
    // A state captured while a stylesheet or script of the site did not arrive is captured again, also with the same recipe.
    const missed = stamp?.state.notLoaded ?? [];
    // A state in which reading what sending showed did not work is captured again: the mark says nobody saw it (#180).
    const afterSubmit = stamp?.state.files.timeLimitsAfterSubmit;
    const { facts: factsFile, paste: pasteFile } = stamp?.state.files ?? {};
    const unread = [
      ...(afterSubmit ? findNotMeasured(await readStamp<object>(join(this.runDir, afterSubmit))) : []),
      ...(pasteFile ? findNotMeasured(await readStamp<object>(join(this.runDir, pasteFile))) : []),
      ...(factsFile ? findNotMeasured((await readStamp<{ media?: object }>(join(this.runDir, factsFile)))?.media) : []),
      ...findNotMeasured(stamp?.state.spokenByItself),
      ...findNotMeasured(stamp?.state.textOnOpening),
    ];
    // A state whose picture the review of the gate rejected is captured again, also when the explorer left its recipe as it was.
    const shot = stamp?.state.files.screenshot;
    const refused = shot !== undefined && rejected.has(opener.base.id) && existsSync(join(this.runDir, shot)) && rejected.get(opener.base.id)!.has(await sha256File(join(this.runDir, shot)));
    // A measurement at another size that failed in a way a new sweep can change, or that an older sweep never took, is taken again.
    const resize = stamp !== null ? resizeOwedNl(stamp.state) : null;
    // A picture that missed the state, or one from before the sweep noted where the change is, is taken again.
    const picture = stamp !== null ? pictureOwedNl(stamp.state) : null;
    const sameWay = stamp !== null && stamp.key === opener.key && stamp.state.reached && timedOut.length === 0 && missed.length === 0 && unread.length === 0 && !refused && resize === null;
    // The same way to open it says nothing about what it shows: the site can have changed since. Opening it costs time, so only when all else stands.
    const changed = sameWay ? await this.contentChangedNl({ ...opener, open: opener.open }, stamp, pages.contents) : null;
    const measurementStands = sameWay && changed === null;
    // A picture that missed the state, or one from before the sweep noted where the change is, is taken again on its own: the measurements stand.
    const repictured = measurementStands && picture !== null ? await withPages(null, () => this.retakePicture({ ...opener, open: opener.open! }, stamp.state)) : null;
    if (repictured) process.stderr.write(`sitemodel: ${opener.base.id} alleen het beeld opnieuw gemaakt: ${picture}\n`);
    const reused = measurementStands && (picture === null || repictured !== null);
    // The page of each page type as it was when the component was opened on it.
    const typePages = Object.fromEntries(this.model.pageTypes.flatMap((type) => (opener.base.pageTypes.includes(type.id) && pages.sha256.has(type.representative) ? [[type.id, pages.sha256.get(type.representative)!]] : [])));
    let written: StateStamp<CapturedState>;
    if (reused) {
      // The measurement stands; what the model says about the state (the page types it belongs to) is taken from the model as it is now.
      state = { ...(repictured ?? stamp.state), ...opener.base };
      written = { ...stamp, state };
      if (repictured) await writeJson(stampPath, written);
      else process.stderr.write(`sitemodel: ${state.id} al vastgelegd met dit recept en deze inhoud, niet opnieuw gemeten\n`);
    } else {
      const retry = engineRetryReason(timedOut);
      if (retry) process.stderr.write(`sitemodel: ${opener.base.id} opnieuw gemeten: ${retry}\n`);
      if (refused && stamp?.key === opener.key) process.stderr.write(`sitemodel: ${opener.base.id} opnieuw gemeten: de poort keurde het beeld van de vorige opname af\n`);
      if (missed.length > 0 && stamp?.key === opener.key) process.stderr.write(`sitemodel: ${opener.base.id} opnieuw gemeten: bij de vorige opname ${missedNl(missed)}\n`);
      if (unread.length > 0 && stamp?.key === opener.key) process.stderr.write(`sitemodel: ${opener.base.id} opnieuw gemeten: ${unread[0]!.reasonNl}\n`);
      if (resize !== null && stamp?.key === opener.key) process.stderr.write(`sitemodel: ${opener.base.id} opnieuw gemeten: ${resize}\n`);
      if (picture !== null && stamp?.key === opener.key) process.stderr.write(`sitemodel: ${opener.base.id} opnieuw gemeten: ${picture}\n`);
      if (changed !== null) process.stderr.write(`sitemodel: ${opener.base.id} opnieuw gemeten: ${changed}\n`);
      // While the site is down nothing is thrown away: the sweep waits, and comes back to this state (#978).
      throwIfSiteUnavailable();
      await rm(join(root, opener.base.id), { recursive: true, force: true });
      const noted: { content?: ContentNow } = {};
      state = await withPages(null, () => this.capture({ ...opener, open: opener.open! }, timedOut.length > 0, noted));
      if (!state.reached) throwIfSiteUnavailable();
      // A state that did not open is tried again by the next sweep.
      written = { key: opener.key, state, ...(noted.content ? { contentVersion: CONTENT_VERSION, contentSha256: noted.content.sha256 } : {}), typePages };
      if (state.reached) {
        if (noted.content) await writeFileAtomic(join(root, opener.base.id, STATE_CONTENT), `${noted.content.snapshot}\n`);
        await writeJson(stampPath, written);
      }
    }
    // A component on each page type it stands on; the measurement of the state itself stands as it is.
    if (state.reached && state.kind === "component") {
      const before = JSON.stringify(state.perPageType ?? null);
      state.perPageType = await this.instances(opener, state, (type) => written.typePages?.[type] === typePages[type]);
      if (state.perPageType.some((row) => !row.reached)) throwIfSiteUnavailable();
      if (JSON.stringify(state.perPageType) !== before || canonicalJson(written.typePages ?? {}) !== canonicalJson(typePages)) await writeJson(stampPath, { ...written, state, typePages });
    }
    if (state.pageTypes.length === 0) {
      const type = processPageType(this.model, opener.base.recipe ? this.recipes[opener.base.recipe] : undefined, state.url);
      if (type) state.pageTypes = [type];
    }
    return { state, reused };
  }

  async write(states: CapturedState[]): Promise<SiteStates> {
    const result: SiteStates = {
      siteSha256: await sha256File(join(this.runDir, SITE_MODEL_FILE)),
      seeded: { blockers: this.seededBlockers, cookies: this.storage.cookies.length, storedValues: this.storage.origins.reduce((sum, origin) => sum + origin.localStorage.length, 0) },
      dismissals: this.dismissals,
      closings: this.closings,
      refusedWrites: [...this.refusedWrites.values()].sort((a, b) => a.url.localeCompare(b.url) || a.address.localeCompare(b.address)),
      states,
    };
    await writeEvidence(this.runDir, RUN_FILES, "siteStates", result);
    return result;
  }
}
