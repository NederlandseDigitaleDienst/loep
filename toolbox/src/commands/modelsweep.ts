import { existsSync } from "node:fs";
import { timelineSpan } from "../lib/timeline.ts";
import { mkdir, readdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Browser, BrowserContext, Page } from "playwright";
import { call, readableFrame } from "../browser/call.ts";
import { wholePageScreenshot } from "../browser/screenshot.ts";
import { frameAsPage } from "../browser/frame.ts";
import type { WriteGuard } from "../browser/session.ts";
import { collectFacts } from "../instruments/facts.ts";
import { passwordFieldsIn, pasteProbe } from "../instruments/paste.ts";
import { timeLimits, timeLimitsAfterSubmit } from "../instruments/timelimits.ts";
import { pageContrast } from "../instruments/contrast.ts";
import { focusBack, focusCoveredInState, tabWalk } from "../instruments/keyboard.ts";
import { languagesOf } from "../instruments/languages.ts";
import { colourOnly } from "../instruments/colouronly.ts";
import { picturesWithText, recountRecognised, type PictureCache, type PictureReport } from "../instruments/pictures.ts";
import { visualOrder } from "../instruments/order.ts";
import { controlKey, overflowAtSize, spacingEffect, spacingFromLoad, TEXT_SPACING_NOTE, ZOOM200_MIN_WIDTH, type ContentInventory, type Control } from "../instruments/overflow.ts";
import { textScaling, textSizes, type TextSize } from "../instruments/textsize.ts";
import { withinTime } from "../instruments/limit.ts";
import { canonicalJson, readJson, sha256, sha256File, writeFileAtomic, writeJson } from "../lib/canonical.ts";
import { RUN_FILES, STATE_FILES, writeEvidence, type StateFile } from "../lib/evidence-files.ts";
import { RESIZE_IN_FULLSCREEN_NL } from "../browser/fullscreen.ts";
import { inOrder } from "../lib/atonce.ts";
import { enginesToRetry, runEngines, type EngineRun } from "../lib/engines.ts";
import type { RecipeSteps } from "../lib/operables.ts";
import { frameStanding, loadSiteModel, pageTypeOf, REVIEW_STATE_CHECK, SITE_MODEL_FILE, type Component, type Postcondition, type SiteModel } from "../lib/sitemodel.ts";
import { blockersKey, engineRetryReason, missedNl, missedResources, readStamp, STATE_STAMP, stateKey, type Missed } from "../lib/sweepstamp.ts";
import { writeOriginsOf, writesForRun } from "../lib/writes.ts";
import { spokenByItself, type SpokenByItself } from "../instruments/methods/speech.ts";
import type { LastStepSpeech, Recipe } from "../session/daemon.ts";
import { adoptPage, frameAt, holds, installReplay, loadRecipes, onceMoreAfterTimeout, overlays, replayEnv, replayFromClean, replaySteps, type Overlay } from "../session/recipe.ts";
import { watchRedirectsOn, type Guard } from "../session/safety.ts";
import { openSurface, type Env, type Surface } from "../session/surface.ts";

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
  spokenByItself?: SpokenByItself;
  /**
   * For a component: its recipe played on one page of every page type it stands on, in a portrait window. The state
   * itself is measured once, on the page the recipe was recorded on. For a public search: its recipe also played
   * on its own starting page in portrait. Absent for a blocker and in older runs.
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
}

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

export const CHECKED_COMPONENTS = "site-check-components.json";

export interface CheckedComponents {
  siteSha256: string;
  checkedAt: string;
  rows: Record<string, { recipeSha256: string; instances: StateInstance[] }>;
}

/** Record the content of a component in exactly the window in which it was already opened. */
export async function componentInstance(run: string, shot: string, base: Pick<StateInstance, "pageType" | "url" | "viewport">, opened: ComponentOnPage): Promise<StateInstance> {
  const retried = opened.firstTimeoutNl !== undefined ? { firstTimeoutNl: opened.firstTimeoutNl } : {};
  if (!opened.reached || !opened.surface) return { ...base, reached: false, reasonNl: opened.reasonNl, opened: [], screenshot: null, rotatedQuarterTurn: 0, ...retried };
  await mkdir(dirname(join(run, shot)), { recursive: true });
  await opened.surface.page.screenshot({ path: join(run, shot), animations: "disabled" });
  const content = await call<ContentInventory>(opened.surface.page, "contentInventory");
  const missed = missedOn(opened.surface);
  return { ...base, reached: true, reasonNl: null, opened: opened.opened, screenshot: shot, rotatedQuarterTurn: content.rotatedQuarterTurn.length, ...retried, ...(missed.length > 0 ? { notLoaded: missed } : {}) };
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
const INSTANCE_TIMEOUT_MS = 60_000;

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
export async function openComponentOn(env: Env, recipe: Recipe & { start: NonNullable<Recipe["start"]> }, post: Postcondition | null, url: string, size: { width: number; height: number }, limitMs = INSTANCE_TIMEOUT_MS): Promise<ComponentOnPage> {
  // The work goes on past the limit: every context it opens, also one that only comes after the limit, is closed then.
  const contexts = new Set<BrowserContext>();
  let abandoned = false;
  const keep = (context: BrowserContext): void => {
    contexts.add(context);
    if (abandoned) void context.close().catch(() => undefined);
  };
  const limited = await withinTime(limitMs, async (): Promise<ComponentOnPage> => {
    const result = await onceMoreAfterTimeout(async () => {
      if (abandoned) return { surface: null, ok: false, reasonNl: null, opened: [] as string[] };
      let opened: Surface;
      try {
        ({ surface: opened } = await openSurface(env, { ...recipe.start, url, ...size }, keep));
      } catch (error) {
        return { surface: null, ok: false, reasonNl: `de pagina laadt niet: ${(error as Error).message.split("\n")[0]}`, opened: [] as string[] };
      }
      const before = new Set((await call<Control[]>(opened.page, "hoverTargets").catch(() => [])).map(controlKey));
      const replayed = await replaySteps(env, opened, recipe.steps, post);
      const after = replayed.ok ? await call<Control[]>(opened.page, "hoverTargets").catch(() => []) : [];
      return { surface: opened, ok: replayed.ok, reasonNl: replayed.reasonNl, ...(replayed.timedOut ? { timedOut: true } : {}), opened: after.filter((control) => !before.has(controlKey(control))).map((control) => (control.text || control.ariaLabel || control.tag).slice(0, 60)) };
    });
    return { surface: result.surface, reached: result.ok, reasonNl: result.reasonNl, opened: result.opened, ...(result.firstTimeoutNl !== undefined ? { firstTimeoutNl: result.firstTimeoutNl } : {}) };
  });
  if (limited.ok) return limited.value;
  abandoned = true;
  await Promise.all([...contexts].map((context) => context.close().catch(() => undefined)));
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
  spoken?: SpokenByItself;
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

export interface SiteStates {
  siteSha256: string;
  /** What was put into every browser context of the sweep so the blockers do not come up: the cookies and stored values their recipes left behind. */
  seeded: { blockers: string[]; cookies: number; storedValues: number };
  /** Blockers that came up anyway and were closed on the page itself. */
  dismissals: Dismissal[];
  /** Write requests pages of the sweep tried to send by themselves and that were refused, as every request other than GET is. Content that loads that way is missing from the evidence. */
  refusedWrites?: { url: string; method: string; address: string; count: number }[];
  states: CapturedState[];
}

export const SITE_STATES_FILE = RUN_FILES.siteStates.file;
const STATE_TIMEOUT_MS = 180_000;
const STATE_TAB_STOPS = 60;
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
    .catch(() => places.map(() => null));
}

/**
 * Show what the postcondition is about: a menu that opens further down the page is not in the window
 * by itself. A control that opened something is shown with what it opened, and both are kept clear of
 * what is fixed or sticky at the top of the window, such as the bar at the top of a site.
 */
export async function showPostcondition(page: Page, post: Postcondition | null): Promise<void> {
  if (!post?.selector) return;
  // What stands in an embedded frame is brought into view from inside that frame; the tab scrolls along.
  const where = post.frame ? frameAt(page, post.frame) : page;
  await where
    ?.evaluate(
      ([selector, kind]) => {
        const loep = (window as unknown as { __loep: { deepQueryAll: (selector: string) => HTMLElement[]; isVisible: (element: Element) => boolean } }).__loep;
        const visible = loep.deepQueryAll(selector).filter((element) => loep.isVisible(element));
        const opened = kind === "expanded" ? visible.find((element) => element.getAttribute("aria-expanded") === "true" || (element.localName === "details" && (element as HTMLDetailsElement).open)) : undefined;
        const shown = opened ?? visible[0];
        if (!shown) return;
        const own = shown.getBoundingClientRect();
        let [top, bottom] = [own.top, own.bottom];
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
        // What already stands in the window, also under a bar at the top, is shown as it is.
        if (top >= 0 && bottom <= innerHeight) return;
        let covered = 0;
        for (const x of [own.left + 1, (own.left + own.right) / 2, own.right - 1].filter((at) => at >= 0 && at < innerWidth)) {
          for (const hit of document.elementsFromPoint(x, 0)) {
            const position = getComputedStyle(hit).position;
            const rect = hit.getBoundingClientRect();
            if ((position === "fixed" || position === "sticky") && !hit.contains(shown) && rect.bottom < innerHeight / 2) covered = Math.max(covered, rect.bottom);
          }
        }
        // Scroll margins make the browser bring the whole part into view, also inside a sidebar that scrolls by itself, below the bar.
        const was = [shown.style.scrollMarginTop, shown.style.scrollMarginBottom] as const;
        shown.style.scrollMarginTop = `${own.top - top + covered}px`;
        shown.style.scrollMarginBottom = `${bottom - own.bottom}px`;
        shown.scrollIntoView({ block: bottom - top > innerHeight - covered ? "start" : "center", behavior: "instant" });
        [shown.style.scrollMarginTop, shown.style.scrollMarginBottom] = was;
      },
      [post.selector, post.kind] as const,
    )
    .catch(() => undefined);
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
      const replay = await replayFromClean(this.env, this.recipes[blocker.recipe]!, blocker.postcondition);
      try {
        if (!replay.ok || !replay.surface) {
          process.stderr.write(`sitemodel: blokkade ${blocker.id} sluit niet meer: ${replay.reasonNl}\n`);
          continue;
        }
        const state = await replay.surface.context.storageState();
        for (const cookie of state.cookies) if (!this.storage.cookies.some((known) => known.name === cookie.name && known.domain === cookie.domain && known.path === cookie.path)) this.storage.cookies.push(cookie);
        for (const origin of state.origins) {
          const known = this.storage.origins.find((entry) => entry.origin === origin.origin);
          if (!known) this.storage.origins.push({ origin: origin.origin, localStorage: [...origin.localStorage] });
          else for (const item of origin.localStorage) if (!known.localStorage.some((other) => other.name === item.name)) known.localStorage.push(item);
        }
        this.seededBlockers.push(blocker.id);
      } finally {
        await replay.surface?.context.close().catch(() => undefined);
      }
    }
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
    await this.installBlockerStorage(context);
  }

  /** Start a content measurement with the same verified choices as the main sweep. */
  async installBlockerStorage(context: BrowserContext): Promise<void> {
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
      const steps = this.recipes[blocker.recipe]!.steps;
      const own = steps.slice(0, steps.findIndex((step) => step.command === "goto") === -1 ? steps.length : steps.findIndex((step) => step.command === "goto"));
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
    const readable = frame ? await frame.evaluate(readableFrame).catch(() => false) : false;
    if (frame && readable) {
      const view = await frameAsPage(page, frame).catch(() => null);
      if (view) return { view, frame: { address, measuredInFrame: true, reasonNl: null } };
    }
    return { view: page, frame: { address, measuredInFrame: false, reasonNl: frame ? "het venster was niet te lezen; gemeten is de pagina eromheen" : "het venster stond bij het meten niet op de pagina; gemeten is de pagina eromheen" } };
  }

  /** `outer` is the tab: the postcondition is checked from there. `page` is what is measured: the tab, or an embedded window as a page. */
  private async measure(outer: Page, page: Page, id: string, post: Postcondition | null, files: Record<string, string>, retriedAfterTimeout: boolean, sampleFocusImages: boolean): Promise<Pick<CapturedState, "dir" | "files" | "engineSummary" | "contrast" | "largestOverlayShare" | "stillReachedAfterMeasuring" | "measurementsFailed"> & { clippedBefore: { path: string[] }[] }> {
    const dir = join("site-states", id);
    const absolute = join(this.runDir, dir);
    const file = this.fileIn(id, files);
    const write = this.writeIn(id, files);
    // Where the opening left focus: the Tab walk starts there. What is measured before the walk moves focus, the
    // contrast of text that shows only with focus presses Tab, so the place is read now and given back to the walk (#929).
    const openedFocus = await call<{ path: string[] } | null>(page, "focusState");
    await showPostcondition(outer, post);
    await page.screenshot({ path: file("screenshot"), animations: "disabled" });
    // Read the opened content before a full-page screenshot or engine can disturb it.
    const stateFacts = await collectFacts(page);
    await write("facts", stateFacts);
    await writeFileAtomic(file("accessibilityTree"), `${await page.locator("body").ariaSnapshot()}\n`);
    if (sampleFocusImages && post?.kind === "visible" && post.selector) {
      const panel = outer.locator(post.selector).first();
      const observed = await panel.evaluate((element) => ({
        html: element.outerHTML.slice(0, 3_000), text: (element as HTMLElement).innerText?.trim().slice(0, 2_500),
        role: element.getAttribute("role"), live: element.closest("[aria-live],[role=status],[role=alert]")?.outerHTML.slice(0, 400) ?? null,
        liveDescendants: [...element.querySelectorAll("[aria-live],[role=status],[role=alert]")].slice(0, 8).map((region) => region.outerHTML.slice(0, 420)),
        lists: element.querySelectorAll("ul,ol,[role=list]").length,
        headings: [...element.querySelectorAll("h1,h2,h3,h4,h5,h6,[role=heading]")].map((heading) => (heading as HTMLElement).innerText?.trim()).slice(0, 18),
        buttons: [...element.querySelectorAll("button,[role=button],a:not([href])")].map((button) => ({ text: (button as HTMLElement).innerText?.trim(), html: button.outerHTML.slice(0, 360) })).slice(0, 12),
        links: [...element.querySelectorAll("a[href]")].map((link) => ({ text: (link as HTMLElement).innerText?.trim(), href: link.getAttribute("href") })).slice(0, 25),
      }), undefined, { timeout: 1_000 }).catch(() => null);
      if (observed) await write("openedPanel", { selector: post.selector, ...observed });
    }
    await wholePageScreenshot(page, { path: file("screenshotFullPage") });
    const covering = await overlays(page);
    await write("overlays", covering);
    const engines = await runEngines(page);
    await write("engines", retriedAfterTimeout ? { ...engines, retriedAfterTimeout: true } : engines);
    const targets = await call<{ tag: string; text: string }[]>(page, "targetSizes");
    await write("targets", targets);
    // What is cut off in this state as it is: the wider text spacing is compared with this, on the state opened again.
    const clippedBefore = (await call<{ clipped: { path: string[] }[] }>(page, "overflowReport")).clipped;
    const { contrast, counts } = await this.contrastOf(page);
    await write("contrast", contrast);
    const stillReached = post ? (await holds(outer, post)).holds : null;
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
    await extra("order", async () => ({ ...(await visualOrder(page)) }));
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
    const sizesBefore = await textSizes(page).catch(() => []);
    let sizesAtZoom: TextSize[] = [];
    // A window narrower than twice 320 pixels at 200% is narrower than the reflow width: that is the measurement above, for 1.4.10.
    if (size.width >= ZOOM200_MIN_WIDTH)
      await extra("zoom200", async () => {
        let held: boolean | null = null;
        const half = { width: Math.round(size.width / 2), height: Math.round(size.height / 2) };
        const stateReachedBeforeZoom = sampleFocusImages ? await stillThere() : null;
        const scheme = sampleFocusImages ? await page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light") : null;
        const measured = await overflowAtSize(page, half, file("zoom200Screenshot"), async () => {
          sizesAtZoom = await textSizes(page);
          held = await stillThere();
        });
        if (!sampleFocusImages) return atSize(measured, half, held);
        const atZoom = new Set(measured.visibleControls);
        const missingControls = [...new Set(targets.map(({ tag, text }) => `${tag}:${text}`).filter((control) => !atZoom.has(control)))];
        return { ...atSize(measured, half, held), scheme, visibleControlsBefore: targets.length, missingControls, previouslyClipped: clippedBefore.map(({ path }) => path), stateReachedBeforeZoom, stateReachedAtZoom: held };
      });
    // Only the text larger, in the window of the state (1.4.4): no new load, the font size is put back afterwards.
    // A failure is written down too: the state was tried, and the gate does not send the sweep back for it.
    const scaled = await textScaling(page, sizesBefore, sizesAtZoom, file("textScalingScreenshot")).then(
      (scaling) => ({ ok: true as const, scaling }),
      (error: Error) => ({ ok: false as const, reasonNl: `alleen de tekst vergroten lukte niet: ${error.message.split("\n")[0]}` }),
    );
    if (scaled.ok) {
      // Whether the state still holds is asked apart: a check that throws does not undo a measurement that worked.
      const stillReached = await stillThere().catch(() => null);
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
    const walked = await tabWalk(page, { continueAfterFocusLoss: true, focusDir: join(absolute, "focus"), focusPath: join(dir, "focus"), maxStops: STATE_TAB_STOPS, sampleFocusImages, measureCoveredPaint: sampleFocusImages, reportContextChanges: sampleFocusImages, stillOpen: stillThere });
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
      await showPostcondition(wide.surface.page, wide.post);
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
    if (keys.reached && keys.surface) {
      const { view } = await this.viewOf(keys.surface.page, opener.frame);
      // Whether the state held is asked right after the walk back with Shift+Tab, before focus is put elsewhere for the arrow keys.
      const post = keys.post;
      const outer = keys.surface.page;
      const walked = await focusCoveredInState(view, join(this.runDir, "site-states", opener.base.id, "focus-covered"), join("site-states", opener.base.id, "focus-covered"), async () => (post ? (await holds(outer, post)).holds : null));
      await write("focusCovered", { ...walked, stateStillReachedAfterwards: walked.stateStillReachedAfterwards ?? null });
    } else notReached.push({ variant: "focusCovered", reasonNl: keys.reasonNl });
    await keys.surface?.context.close().catch(() => undefined);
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
      await showPostcondition(dark.surface.page, dark.post);
      const { view } = await this.viewOf(dark.surface.page, opener.frame);
      await view.screenshot({ path: file("screenshotDark"), animations: "disabled" });
      const { contrast, counts } = await this.contrastOf(view);
      await write("contrastDark", contrast);
      contrastDark = counts;
    } else notReached.push({ variant: "contrastDark", reasonNl: dark.reasonNl });
    await dark.surface?.context.close().catch(() => undefined);
    return { contrastDark, ...(notReached.length > 0 ? { variantsNotReached: notReached } : {}) };
  }

  /** `retriedAfterTimeout` marks the run of the rule engines as the one retry after an engine ran out of time in this state before. */
  private async capture(opener: StateOpener & { open: NonNullable<StateOpener["open"]> }, retriedAfterTimeout: boolean, sampleFocusImages: boolean): Promise<CapturedState> {
    const { base } = opener;
    const empty = { url: null, viewport: null, stillReachedAfterMeasuring: null, dir: null, files: {}, engineSummary: null, contrast: null, largestOverlayShare: null };
    const surfaces: Surface[] = [];
    const open = async (how: StateVariant = {}): Promise<Opened> => {
      const opened = await opener.open(how);
      if (opened.surface) surfaces.push(opened.surface);
      return opened;
    };
    let clippedBefore: { path: string[] }[] = [];
    const limited = await withinTime(STATE_TIMEOUT_MS, async (): Promise<CapturedState> => {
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
      const { view, frame } = await this.viewOf(opened.surface.page, opener.frame);
      const { clippedBefore: clipped, ...measured } = await this.measure(opened.surface.page, view, base.id, opened.post, {}, retriedAfterTimeout, sampleFocusImages);
      clippedBefore = clipped;
      return { ...base, ...where, reached: true, reasonNl: null, ...measured, ...(frame ? { frame } : {}), ...(opened.spoken ? { spokenByItself: opened.spoken } : {}) };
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
      const again = await withinTime(STATE_TIMEOUT_MS, () => this.reopened(opener, open, state.files, clippedBefore));
      Object.assign(state, again.ok ? again.value : { contrastDark: null, variantsNotReached: ["textSpacing", "focusCovered", "contrastDark", ...(filledFields(opener.base.recipe ? this.recipes[opener.base.recipe] : undefined).length > 0 ? ["timeLimitsAfterSubmit"] : [])].filter((variant) => !state.files[variant] && !(variant === "contrastDark" && opener.ownScheme)).map((variant) => ({ variant, reasonNl: again.reason })) });
    }
    for (const surface of surfaces) await surface.context.close().catch(() => undefined);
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
          key: stateKey({ id: `blocker-${blocker.id}${variant.suffix}`, kind: "blocker", startUrl: url }, blocker.postcondition, this.recipes[blocker.recipe]),
          open: async (how = {}) => {
            // A clean context: nothing seeded, so the blocker comes up as it does for a first visit.
            let surface: Surface;
            try {
              ({ surface } = await openSurface(this.env, { url, width: variant.width, height: variant.height, scheme: variant.scheme }, how.spaced ? spaced : undefined));
            } catch (error) {
              // An origin the run is not asking now: the state is not reached, and the reason says why.
              return { surface: null, reached: false, reasonNl: (error as Error).message.split("\n")[0]!, post: null };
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
        const searchProcess = kind === "process" && !this.env.scope.writes && recipe.steps.some(({ command, args }) => command === "type" && ["search", "search-none"].includes(args[0] ?? ""));
        if (searchProcess && recipe.start) {
          const type = processPageType(this.model, recipe, recipe.start.url);
          if (type) base.pageTypes = [type];
        }
        // A state inside an embedded window that counts is measured in that window, not on the page around it.
        const address = (entry as { frame?: string }).frame ?? entry.postcondition?.frame;
        const inFrame = address !== undefined && this.model.frames.some((frame) => frame.address === address && frameStanding(frame).counts);
        list.push({
          base,
          primary: true,
          ownScheme: false,
          ...(inFrame ? { frame: address } : {}),
          startUrl: recipe.start?.url ?? null,
          ...((kind === "component" || searchProcess) && recipe.start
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
              if (speech) speech.heard.length = 0;
              return replayFromClean(this.env, recipe, entry.postcondition, how.scheme ? { scheme: how.scheme } : {}, how.spaced ? spaced : undefined, speech);
            });
            return { surface: replay.surface, reached: replay.ok, reasonNl: replay.reasonNl, post: entry.postcondition, ...(speech && speech.heard.length > 0 ? { spoken: spokenByItself(speech.heard) } : {}), ...(replay.firstTimeoutNl !== undefined ? { firstTimeoutNl: replay.firstTimeoutNl } : {}) };
          },
        });
      }
    }
    return list;
  }

  /**
   * A component on one page of every page type it stands on, in a portrait window: does it open
   * there and what does it show. What an earlier sweep found for a page type is kept.
   */
  private async instances(opener: StateOpener, state: CapturedState, checked: readonly StateInstance[]): Promise<StateInstance[]> {
    const rows: StateInstance[] = [];
    const openOn = opener.openOn;
    if (!openOn || !opener.recordedIn) return rows;
    const size = windowOnPageTypes(opener.recordedIn, this.model.components.find((component) => component.id === opener.base.modelId)?.viewport ?? null);
    for (const typeId of state.pageTypes) {
      const type = this.model.pageTypes.find((entry) => entry.id === typeId);
      if (!type) continue;
      const url = state.kind === "process" ? opener.startUrl ?? type.representative : type.representative;
      // A row opened while a stylesheet or script of the site did not arrive is opened again.
      const known = [...(state.perPageType ?? []), ...checked].find((entry) =>
        entry.pageType === typeId && entry.url === url && entry.reached && (entry.notLoaded ?? []).length === 0 &&
        entry.viewport.width === size.width && entry.viewport.height === size.height && entry.screenshot !== null && existsSync(join(this.runDir, entry.screenshot))
      );
      if (known) {
        rows.push(known);
        continue;
      }
      const base = { pageType: typeId, url, viewport: size };
      const shot = join("site-states", state.id, "types", `${typeId.replace(/[^a-z0-9-]/gi, "_")}.png`);
      let surface: Surface | null = null;
      const limited = await withinTime(INSTANCE_TIMEOUT_MS, async (): Promise<StateInstance> => {
        let opened = await openOn(url, size);
        surface = opened.surface;
        // A stylesheet or script of the site itself that failed on the way: the page is opened once more, before it is pictured.
        if (opened.surface && missedOn(opened.surface).length > 0) {
          process.stderr.write(`sitemodel: ${state.id} op ${typeId} nog een keer geopend: ${missedNl(missedOn(opened.surface))}\n`);
          await opened.surface.context.close().catch(() => undefined);
          opened = await openOn(url, size);
          surface = opened.surface;
        }
        if (opened.firstTimeoutNl !== undefined) process.stderr.write(`sitemodel: ${state.id} op ${typeId}: tweede poging na een time-out (${opened.firstTimeoutNl})\n`);
        return componentInstance(this.runDir, shot, base, opened);
      });
      await (surface as Surface | null)?.context.close().catch(() => undefined);
      rows.push(limited.ok ? limited.value : { ...base, reached: false, reasonNl: limited.reason, opened: [], screenshot: null, rotatedQuarterTurn: 0 });
    }
    process.stderr.write(`sitemodel: ${state.id} op ${rows.filter((row) => row.reached).length} van ${rows.length} paginatypen geopend in een staand venster\n`);
    return rows;
  }

  /**
   * Capture every state of the model once. A state an earlier sweep captured with the same
   * recipe and postcondition is kept as it is; with `fresh` every state is captured again.
   * With `atOnce` more than one state is captured at the same time; what is written is the same.
   * `seenPictures` holds the pictures the pages of this sweep read: a state counts a picture as read only when no page did.
   */
  async captureStates(options: { fresh?: boolean; atOnce?: number; seenPictures?: Set<string>; deferPictureDeduplication?: boolean; sampleFocusImages?: boolean | undefined } = {}): Promise<CapturedState[]> {
    const openers = this.openers();
    const root = join(this.runDir, "site-states");
    // What an earlier sweep captured under names the model no longer has must not linger next to the new states.
    if (options.fresh) await rm(root, { recursive: true, force: true });
    else for (const name of existsSync(root) ? await readdir(root) : []) if (!openers.some((opener) => opener.base.id === name)) await rm(join(root, name), { recursive: true, force: true });
    const rejected = await rejectedPictures(this.runDir);
    const cache = options.fresh ? null : await readStamp<CheckedComponents>(join(this.runDir, CHECKED_COMPONENTS));
    const checked = cache
      && Date.now() - Date.parse(cache.checkedAt) < 30 * 60_000
      && cache.siteSha256 === await sha256File(join(this.runDir, SITE_MODEL_FILE)) ? cache.rows : {};
    const captured = await inOrder(openers.length, options.atOnce ?? 1, (index) => {
      const opener = openers[index]!;
      const cached = checked[opener.base.modelId];
      const recipe = opener.base.recipe ? this.recipes[opener.base.recipe] : undefined;
      const instances = cached && recipe && cached.recipeSha256 === sha256(canonicalJson(recipe)) ? cached.instances : [];
      return timelineSpan(`toestand ${opener.base.id}`, () => this.captureOne(opener, root, rejected, instances, options.sampleFocusImages === true));

    }, (_, entry) => void (entry.reused && this.reusedStates.push(entry.state.id)));
    const states = captured.map((entry) => entry.state);
    if (!options.deferPictureDeduplication) await this.recountStatePictures(states, options.seenPictures ?? new Set<string>());
    return states;
  }

  /** A picture counts on its first page or state, in sample order, regardless of which finished first. */
  async recountStatePictures(states: CapturedState[], seen: Set<string>): Promise<void> {
    const reused = new Set(this.reusedStates);
    for (const state of states) {
      const path = state.files.pictures;
      if (reused.has(state.id) || !path || !existsSync(join(this.runDir, path))) continue;
      const report = await readJson<PictureReport & Record<string, unknown>>(join(this.runDir, path));
      if (recountRecognised([report], seen).length > 0) await writeJson(join(this.runDir, path), report);
    }
  }

  /** One state: kept from an earlier sweep, or captured now. */
  private async captureOne(opener: StateOpener, root: string, rejected: Map<string, Set<string>>, checked: readonly StateInstance[], sampleFocusImages: boolean): Promise<{ state: CapturedState; reused: boolean }> {
    if (!opener.open) {
      return { state: { ...opener.base, refused: [], url: null, viewport: null, reached: false, reasonNl: `de verkenner kon het niet openen: ${opener.notOpenedNl ?? ""}`, stillReachedAfterMeasuring: null, dir: null, files: {}, engineSummary: null, contrast: null, largestOverlayShare: null }, reused: false };
    }
    const stampPath = join(root, opener.base.id, STATE_STAMP);
    const key = sampleFocusImages ? sha256(`${opener.key}:sample-focus`) : opener.key;
    const stamp = await readStamp<{ key: string; state: CapturedState }>(stampPath);
    let state: CapturedState;
    // A rule engine that ran out of time in this state before gets one more try; the measurement taken now is that try, whatever else made it.
    const engines = stamp?.state.files.engines;
    const timedOut = engines ? enginesToRetry([await readStamp<EngineRun>(join(this.runDir, engines))]) : [];
    // A state captured while a stylesheet or script of the site did not arrive is captured again, also with the same recipe.
    const missed = stamp?.state.notLoaded ?? [];
    // A state whose picture the review of the gate rejected is captured again, also when the explorer left its recipe as it was.
    const shot = stamp?.state.files.screenshot;
    const refused = shot !== undefined && rejected.has(opener.base.id) && existsSync(join(this.runDir, shot)) && rejected.get(opener.base.id)!.has(await sha256File(join(this.runDir, shot)));
    // A measurement at another size that failed in a way a new sweep can change, or that an older sweep never took, is taken again.
    const resize = stamp !== null ? resizeOwedNl(stamp.state) : null;
    const reused = stamp !== null && stamp.key === key && stamp.state.reached && timedOut.length === 0 && missed.length === 0 && !refused && resize === null;
    if (reused) {
      // The measurement stands; what the model says about the state (the page types it belongs to) is taken from the model as it is now.
      state = { ...stamp.state, ...opener.base };
      process.stderr.write(`sitemodel: ${state.id} al vastgelegd met dit recept, niet opnieuw gemeten\n`);
    } else {
      const retry = engineRetryReason(timedOut);
      if (retry) process.stderr.write(`sitemodel: ${opener.base.id} opnieuw gemeten: ${retry}\n`);
      if (refused && stamp?.key === key) process.stderr.write(`sitemodel: ${opener.base.id} opnieuw gemeten: de poort keurde het beeld van de vorige opname af\n`);
      if (missed.length > 0 && stamp?.key === key) process.stderr.write(`sitemodel: ${opener.base.id} opnieuw gemeten: bij de vorige opname ${missedNl(missed)}\n`);
      if (resize !== null && stamp?.key === key) process.stderr.write(`sitemodel: ${opener.base.id} opnieuw gemeten: ${resize}\n`);
      await rm(join(root, opener.base.id), { recursive: true, force: true });
      state = await this.capture({ ...opener, open: opener.open }, timedOut.length > 0, sampleFocusImages);
      // A state that did not open is tried again by the next sweep.
      if (state.reached) await writeJson(stampPath, { key, state });
    }
    // Components and public search results are also opened in a portrait window.
    if (state.reached && opener.openOn) {
      const before = JSON.stringify(state.perPageType ?? null);
      state.perPageType = await this.instances(opener, state, checked);
      if (JSON.stringify(state.perPageType) !== before) await writeJson(stampPath, { key, state });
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
      refusedWrites: [...this.refusedWrites.values()].sort((a, b) => a.url.localeCompare(b.url) || a.address.localeCompare(b.address)),
      states,
    };
    await writeEvidence(this.runDir, RUN_FILES, "siteStates", result);
    return result;
  }
}
