import { join } from "node:path";
import type { Frame, Page } from "playwright";
import { PNG } from "pngjs";
import { call } from "../browser/call.ts";
import { wholePageScreenshot } from "../browser/screenshot.ts";
import { RENDERING } from "../browser/session.ts";
import { writeFileAtomic } from "../lib/canonical.ts";
import { focusIndicator } from "../lib/contrast.ts";
import { ensureHelpers } from "./methods/capsule.ts";
import { changedBetween } from "./methods/motion.ts";
import { predictedOrder } from "./methods/taborder.ts";

export const MAX_TAB_STOPS = 250;
export const FOCUS_MARGIN = 8;

export interface Clip {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Painted {
  visible: boolean;
  viewportBox: Clip;
}

export const sameBox = (first: Clip, second: Clip): boolean => (["x", "y", "width", "height"] as const).every((side) => Math.abs(first[side] - second[side]) <= 1);

export const NOT_PAINTED = "het element met de focus is zelf niet zichtbaar (verborgen of doorzichtig); de uitsnede toont wat er op die plek staat";
export const MOVED = "het element stond tijdens de opname niet op de plek van de uitsnede (de pagina verschoof); de uitsnede is niet te vergelijken";

/** The part of the window around an element in which its focus indicator is drawn. */
export function focusClip(box: Clip, viewport: { width: number; height: number } = RENDERING.viewport): Clip | null {
  const x = Math.max(0, box.x - FOCUS_MARGIN);
  const y = Math.max(0, box.y - FOCUS_MARGIN);
  const right = Math.min(viewport.width, box.x + box.width + FOCUS_MARGIN);
  const bottom = Math.min(viewport.height, box.y + box.height + FOCUS_MARGIN);
  return right - x >= 1 && bottom - y >= 1 ? { x, y, width: right - x, height: bottom - y } : null;
}

export interface TabWalkOptions {
  /** Directory the focus clips are written to. */
  focusDir: string;
  /** How that directory is named in the result. */
  focusPath: string;
  maxStops?: number;
  /** Still walk every stop, with representative images for repeated focus styles on long pages. */
  sampleFocusImages?: boolean | undefined;
  reportContextChanges?: boolean;
  /** Walk the full requested route and only photograph these focus targets. */
  imageTargets?: readonly string[][];
  /** Check painted visibility when every hit-test point is intercepted. */
  measureCoveredPaint?: boolean;
  /** Selector chain of the element to start after; without it the walk goes on from where focus is. */
  from?: string[];
  /**
   * Start at the top of the document, also when the page put focus somewhere itself on load,
   * such as in a search field: otherwise everything before that element is never reached.
   * A walk in an opened state leaves this off, so inside an opened dialog it stays there.
   */
  fromTop?: boolean;
  /**
   * What to do when the walk ends with focus on nothing while the DOM predicts more stops:
   * find the element that threw focus away, name it and walk on behind it. The sweep asks
   * for this; `loep taborder` makes that comparison itself.
   */
  continueAfterFocusLoss?: boolean;
  /**
   * Asked right after the last key press, before focus is taken away and the page scrolled for the
   * pictures without focus: whether what was opened is still open. A menu that closes when focus
   * leaves it would look closed afterwards. Its answer is `stateStillReachedAfterwards`.
   */
  stillOpen?: () => Promise<boolean | null>;
  /**
   * Where to write the numbered picture of the order. It is taken here, as soon as the walk
   * is done, so it shows the page in the state the stops were counted in: a probe after the
   * walk can press keys that change the page, such as an arrow key that turns a slide.
   */
  orderPicture?: string;
}

const MAX_FRAME_DEPTH = 5;

/** Where focus is inside an embedded frame, as far down as frames are nested. */
export interface FrameStop {
  tag: string;
  text: string;
  path: string[];
  frameUrl: string;
}

/**
 * While focus is inside a frame, the document around it keeps reporting the frame element
 * as the active element. Ask the frame itself where focus is, so a walk can tell the
 * second control of a player from a keyboard trap. Null when the focused element is not a frame.
 */
async function focusInsideFrame(page: Page): Promise<{ key: string; stop: FrameStop } | null> {
  let frame = page.mainFrame();
  const keys: string[] = [];
  let stop: FrameStop | null = null;
  for (let depth = 0; depth < MAX_FRAME_DEPTH; depth++) {
    const handle = await frame.evaluateHandle(() => (window as unknown as { __loep?: { deepActiveElement: () => Element | null } }).__loep?.deepActiveElement() ?? document.activeElement);
    const child = (await handle.asElement()?.contentFrame().catch(() => null)) ?? null;
    await handle.dispose().catch(() => undefined);
    if (!child) break;
    const inner = await child
      .evaluate(() => {
        const state = (window as unknown as { __loep?: { focusState: () => { tag: string; text: string; path: string[] } | null } }).__loep?.focusState() ?? null;
        return state ? { tag: state.tag, text: state.text, path: state.path } : null;
      })
      .catch(() => null);
    frame = child;
    stop = { tag: inner?.tag ?? "body", text: (inner?.text ?? "").slice(0, 80), path: inner?.path ?? [], frameUrl: child.url() };
    keys.push(inner ? inner.path.join(" >>> ") : "(body)");
    if (!inner || (inner.tag !== "iframe" && inner.tag !== "frame")) break;
  }
  return stop ? { key: keys.join(" >>> (frame) "), stop } : null;
}

/** Controls a browser draws inside one element, each a Tab stop of its own while the page only sees the element. */
const MEDIA_INTERNAL_STOPS = 12;
const DATE_INTERNAL_STOPS = 6;

/**
 * How many more Tab presses may stay on the focused element before that counts as a trap.
 * A media element with controls and a date field hold several stops the page cannot see into.
 */
function internalStops(page: Page): Promise<number> {
  return page.evaluate(
    ([media, date]) => {
      const element = (window as unknown as { __loep: { deepActiveElement: () => Element | null } }).__loep.deepActiveElement();
      if (!element) return 0;
      if ((element.localName === "video" || element.localName === "audio") && (element as HTMLMediaElement).controls) return media!;
      if (element.localName === "input" && ["date", "time", "datetime-local", "month", "week"].includes((element as HTMLInputElement).type)) return date!;
      return 0;
    },
    [MEDIA_INTERNAL_STOPS, DATE_INTERNAL_STOPS],
  );
}

const MAX_FOCUS_LOSSES = 10;
const MAX_KEEP_CHECKS = 15;

type FocusLoss = { where: string; tag: string; text: string; directInlineBlur?: boolean };

/**
 * When a walk ends with focus on nothing: is there an element next in the order the DOM
 * predicts that does not keep focus when it gets it? That element throws focus away, and a
 * keyboard user never gets past it. Returns it with the next element that does keep focus.
 * Null when focus simply left the page. The prediction and the test are those of `loep taborder`.
 */
async function focusThrownAway(page: Page, stops: { path: string[] }[]): Promise<{ thrower: FocusLoss; next: string | null } | null> {
  try {
    const predicted = (await predictedOrder(page)).stops;
    const visited = new Set(stops.map((stop) => stop.path.join(" >>> ")));
    const lastAt = Math.max(-1, ...predicted.map((stop, index) => (visited.has(stop.where) ? index : -1)));
    const remaining = predicted.slice(lastAt + 1).filter((stop) => !visited.has(stop.where));
    if (remaining.length === 0) return null;
    await ensureHelpers(page);
    const keeps = (place: string): Promise<boolean | null> => page.evaluate((where) => (window as unknown as { __loepm: { keepsFocus: (place: string) => boolean | null } }).__loepm.keepsFocus(where), place);
    const first = remaining[0]!;
    if ((await keeps(first.where)) !== false) return null;
    const directInlineBlur = await page.evaluate((where) => {
      const helpers = (window as unknown as { __loepm: { resolveWhere: (selector: string) => HTMLElement | null } }).__loepm;
      const handler = helpers.resolveWhere(where)?.getAttribute("onfocus");
      return handler != null && /^\s*this\.blur\(\)\s*;?\s*$/.test(handler);
    }, first.where).catch(() => false);
    const thrower = { ...first, ...(directInlineBlur ? { directInlineBlur } : {}) };
    for (const candidate of remaining.slice(1, 1 + MAX_KEEP_CHECKS)) if ((await keeps(candidate.where)) === true) return { thrower, next: candidate.where };
    return { thrower, next: null };
  } catch {
    return null;
  }
}

const NO_SMOOTH_SCROLLING = "loep-no-smooth-scrolling";

/**
 * Run a walk with smooth scrolling switched off, and give the page its own setting back afterwards.
 * With scroll-behavior:smooth the page is still on its way to the focused element when the walk
 * reads where it is and takes its picture; the clip then shows another part of the page and the
 * focus indicator is not measured. Nested walks leave the switch to the outermost one.
 */
export async function withoutSmoothScrolling<T>(page: Page, walk: () => Promise<T>): Promise<T> {
  const added = await page
    .evaluate((id) => {
      if (document.getElementById(id)) return false;
      const style = document.createElement("style");
      style.id = id;
      style.textContent = "html, html * { scroll-behavior: auto !important; }";
      (document.head ?? document.documentElement).append(style);
      return true;
    }, NO_SMOOTH_SCROLLING)
    .catch(() => false);
  try {
    return await walk();
  } finally {
    // The walk can have left the page; then there is nothing to give back.
    if (added) await page.evaluate((id) => document.getElementById(id)?.remove(), NO_SMOOTH_SCROLLING).catch(() => undefined);
  }
}

/**
 * Put focus back on the element at `path`, as a walk that has to start where an opening left focus needs it
 * after other measurements moved focus (#929). Without a path, or when the element no longer takes focus,
 * focus goes to nothing at the top of the document, so the next Tab starts at the first stop. Says where
 * focus is now: on the element, at the top, or elsewhere, when the page moved it on (a focus trap that
 * pulls focus into a dialog): then the walk did not start at the top either.
 */
export function focusBack(page: Page, path: string[] | null): Promise<"element" | "top" | "elsewhere"> {
  return page.evaluate((chain) => {
    const library = (window as unknown as { __loep: { resolve: (chain: string[]) => HTMLElement | null; deepActiveElement: () => Element | null } }).__loep;
    const element = chain ? library.resolve(chain) : null;
    element?.focus({ preventScroll: true });
    if (element && library.deepActiveElement() === element) return "element" as const;
    // A browser continues from where focus last was, also after a blur, so focus is put on the body for a moment.
    const previous = document.body.getAttribute("tabindex");
    document.body.setAttribute("tabindex", "-1");
    document.body.focus({ preventScroll: true });
    if (previous === null) document.body.removeAttribute("tabindex");
    else document.body.setAttribute("tabindex", previous);
    const active = library.deepActiveElement();
    return active === null || active === document.body || active === document.documentElement ? ("top" as const) : ("elsewhere" as const);
  }, path);
}

export interface TabContextChanges {
  presses: number;
  popupAtPress: number[];
  navigationAtPress: number[];
}

/** Walk the page with Tab and record where focus goes, what it looks like and whether anything hides it. */
export async function tabWalk(page: Page, options: TabWalkOptions): Promise<Record<string, unknown>> {
  const contextChanges: TabContextChanges = { presses: 0, popupAtPress: [], navigationAtPress: [] };
  const watch = { press: 0 };
  const popup = (): void => {
    if (watch.press) contextChanges.popupAtPress.push(watch.press);
  };
  const navigated = (frame: Frame): void => {
    if (watch.press && frame === page.mainFrame()) contextChanges.navigationAtPress.push(watch.press);
  };
  page.on("popup", popup).on("framenavigated", navigated);
  try {
    const reading = await withoutSmoothScrolling(page, () => walkWithTab(page, options, watch, contextChanges));
    return options.reportContextChanges === false ? reading : { ...reading, contextChanges };
  } finally {
    page.off("popup", popup).off("framenavigated", navigated);
  }
}

/** Record each real key press, including presses that fail to move the focus. */
export async function focusKeySequence(page: Page, key: "Tab" | "Shift+Tab", count: number) {
  const focus = async () => {
    const state = await call<{ path: string[]; tag: string; text: string; region: string | null } | null>(page, "focusState");
    return state && { path: state.path, tag: state.tag, text: state.text, region: state.region };
  };
  const address = page.url();
  const initial = await focus();
  const after = [];
  for (let index = 0; index < count; index++) {
    await page.keyboard.press(key);
    const url = page.url();
    after.push({ focus: url === address ? await focus() : null, url });
    if (url !== address) break;
  }
  return { key, address, initial, after };
}

/** Try the reverse order from a reached control far enough into the forward walk. */
export async function reverseTabSample(page: Page, stops: readonly { path: string[]; tag: string }[]) {
  const before = page.url();
  const from = stops.slice(Math.floor(stops.length / 2)).find(({ tag }) => !["iframe", "frame", "video", "audio"].includes(tag));
  if (!from) return null;
  const reached = await page.evaluate((path) => {
    const library = (window as unknown as { __loep: { resolve: (path: string[]) => HTMLElement | null; deepActiveElement: () => Element | null } }).__loep;
    const control = library.resolve(path);
    control?.focus();
    return control !== null && library.deepActiveElement() === control;
  }, from.path);
  return reached && page.url() === before ? focusKeySequence(page, "Shift+Tab", 5) : null;
}

async function walkWithTab(page: Page, options: TabWalkOptions, watch: { press: number }, changes: TabContextChanges): Promise<Record<string, unknown>> {
  const { focusDir, focusPath, maxStops = MAX_TAB_STOPS } = options;
  const viewport = page.viewportSize() ?? RENDERING.viewport;
  // A page can put focus somewhere itself on load; that element is reachable although Tab never lands on it first.
  const initialFocus = await call<Record<string, unknown> | null>(page, "focusState");
  if (options.from) {
    await page.evaluate((chain) => (window as unknown as { __loep: { resolve: (chain: string[]) => HTMLElement | null } }).__loep.resolve(chain)?.focus(), options.from);
  } else {
    await page.evaluate((fromTop) => {
      window.scrollTo({ left: 0, top: 0, behavior: "instant" });
      if (!fromTop) return;
      // A browser continues from where focus last was, also after a blur, so focus is put on the body for a moment.
      const previous = document.body.getAttribute("tabindex");
      document.body.setAttribute("tabindex", "-1");
      document.body.focus({ preventScroll: true });
      if (previous === null) document.body.removeAttribute("tabindex");
      else document.body.setAttribute("tabindex", previous);
    }, options.fromTop === true);
  }
  // Where the walk starts, as a place for a focus loss before the first stop: without it the next element
  // is looked for from the top, and an element right after the start that throws focus away reads as leaving the document.
  const startPath = (await call<{ path: string[] } | null>(page, "focusState"))?.path ?? null;
  const startUrl = page.url();
  const imageTargets = options.imageTargets ? new Set(options.imageTargets.map((path) => path.join(" >>> "))) : null;
  const stops: Record<string, unknown>[] = [];
  const focused: (Buffer | null)[] = [];
  const capture = async (state: Record<string, unknown>): Promise<Buffer | null> => {
    const clip = state.inViewport ? focusClip(state.viewportBox as Clip, viewport) : null;
    if (!clip) return null;
    const shot = await page.screenshot({ clip, animations: "disabled" });
    // A clip says something about focus only when the element was painted there while the picture was taken.
    const painted = await call<Painted | null>(page, "paintedBox", state.ref);
    state.clipVerified = painted !== null && painted.visible && sameBox(painted.viewportBox, state.viewportBox as Clip);
    if (!state.clipVerified) state.focusNotMeasured = painted?.visible === false ? NOT_PAINTED : MOVED;
    if (options.measureCoveredPaint && state.clipVerified && state.coveredBy && (state.coveragePoints as CoverStop["coveragePoints"])?.targetHits === 0) {
      state.focusPaint = await focusPaint(page, state.path as string[], state.viewportBox as Clip, clip, shot).catch(() => undefined);
    }
    return shot;
  };
  const seen = new Map<string, number>();
  const focusSamples = new Map<string, number>();
  let copiedStyle = 0;
  let firstKey: string | null = null;
  const thrownAway: (FocusLoss & { afterStop: number })[] = [];
  let outcome = "limit-reached";
  // How a complete walk ended: focus came back to the first stop, or it left the document. A walk
  // that did not start at the top and left the document has only seen the part after its start.
  let completedBy: "back-at-first-stop" | "left-document" | null = null;
  for (let index = 0; index < maxStops; index++) {
    watch.press = ++changes.presses;
    await page.keyboard.press("Tab");
    let state = await call<(Record<string, unknown> & { path: string[] }) | null>(page, "focusState");
    let afterFocusLoss = false;
    if (state === null) {
      // Nothing has focus. Either it left the document for the browser, and the walk is complete,
      // or the next element threw focus away when it got it: then there is more page behind it.
      const lost = options.continueAfterFocusLoss && thrownAway.length < MAX_FOCUS_LOSSES ? await focusThrownAway(page, [...(startPath ? [{ path: startPath }] : []), ...(stops as { path: string[] }[])]) : null;
      if (!lost) {
        outcome = thrownAway.length > 0 ? "focus-lost-continued" : "completed";
        completedBy = "left-document";
        break;
      }
      thrownAway.push({ ...lost.thrower, afterStop: stops.length });
      // A keyboard user is stuck here; the walk goes on from the next element that keeps focus, to see the rest.
      state = lost.next ? await page.evaluate((place) => (window as unknown as { __loepm: { resolveWhere: (place: string) => HTMLElement | null } }).__loepm.resolveWhere(place)?.focus(), lost.next).then(() => call<(Record<string, unknown> & { path: string[] }) | null>(page, "focusState")) : null;
      if (state === null) {
        outcome = "focus-lost";
        break;
      }
      afterFocusLoss = true;
    }
    // Focus alone must not move the user somewhere else (WCAG 3.2.1).
    if (page.url() !== startUrl) {
      outcome = "navigated-on-focus";
      stops.push({ ...state, index, navigatedTo: page.url() });
      focused.push(null);
      break;
    }
    const own = state.path.join(" >>> ");
    // Focus inside a frame: the place is the frame plus the element inside it, so the next control in the same frame is a new place.
    const inFrame = state.tag === "iframe" || state.tag === "frame" ? await focusInsideFrame(page) : null;
    const key = inFrame ? `${own} >>> (frame) ${inFrame.key}` : own;
    const last = stops.at(-1);
    if (!inFrame && last && (last.path as string[]).join(" >>> ") === own) {
      // Still on the same element: the browser's own controls inside a player or a date field, up to what such an element can hold.
      const inside = ((last.internalStops as number | undefined) ?? 0) + 1;
      if (inside <= (await internalStops(page))) {
        last.internalStops = inside;
        continue;
      }
    }
    const visits = (seen.get(key) ?? 0) + 1;
    seen.set(key, visits);
    firstKey ??= key;
    if (visits === 2 && stops.length > 0 && key === firstKey) {
      outcome = "completed";
      completedBy = "back-at-first-stop";
      break;
    }
    if (visits >= 3) {
      outcome = "trapped";
      stops.push({ ...state, index });
      focused.push(null);
      break;
    }
    const previous = stops.at(-1);
    if (inFrame && previous && (previous.path as string[]).join(" >>> ") === own && Array.isArray(previous.frameStops)) {
      // Still in the same frame: one Tab stop of the page, with the places inside it listed.
      (previous.frameStops as FrameStop[]).push(inFrame.stop);
      continue;
    }
    const stop: Record<string, unknown> = { ...state, index, ...(inFrame ? { frameStops: [inFrame.stop] } : {}), ...(afterFocusLoss ? { reachedAfterFocusLoss: true } : {}) };
    stops.push(stop);
    // Tabbing and coverage still run at every position. A nearby repeated style only saves
    // the two screenshots. An unusual box, hidden target or changed style gets its own image.
    const grouping = options.sampleFocusImages && stop.inViewport && !stop.coveredBy && stop.viewportBox
      ? JSON.stringify([(stop.path as string[]).map((part) => part.replace(/:nth-(?:child|of-type)\(\d+\)/g, "")), stop.tag, stop.roleAttr, stop.outline, stop.boxShadow, stop.onlyWithFocus])
      : null;
    const previousSample = grouping === null ? undefined : focusSamples.get(grouping);
    if (imageTargets && !imageTargets.has(own)) {
      focused.push(null);
    } else if (index >= 35 && previousSample !== undefined) {
      stop.focusSampleOf = previousSample;
      copiedStyle++;
      focused.push(null);
    } else {
      const image = await capture(stop);
      if (grouping !== null && image && stop.clipVerified) focusSamples.set(grouping, index + 1);
      focused.push(image);
    }
  }
  watch.press = 0;

  const heldAfterWalk = options.stillOpen ? await options.stillOpen() : undefined;
  // The same properties without focus, to tell whether focus changes anything visible.
  const unfocused = (await page.evaluate((refs) => {
    const library = (window as unknown as { __loep: { registry: Element[]; deepActiveElement: () => HTMLElement | null; focusSurface: (element: Element) => Element } }).__loep;
    library.deepActiveElement()?.blur();
    const registry = library.registry;
    return refs.map((ref) => {
      const element = registry[ref];
      if (!element) return null;
      const style = getComputedStyle(library.focusSurface(element));
      return { outline: `${style.outlineStyle} ${style.outlineWidth} ${style.outlineColor}`, boxShadow: style.boxShadow,
        border: `${style.borderTopStyle} ${style.borderTopWidth} ${style.borderTopColor}` };
    });
  }, stops.map((stop) => stop.ref as number))) as ({ outline: string; boxShadow: string; border: string } | null)[];
  for (const [index, stop] of stops.entries()) {
    const rest = unfocused[index];
    stop.unfocusedOutline = rest?.outline ?? null;
    stop.unfocusedBoxShadow = rest?.boxShadow ?? null;
    if (stop.borderAtFocus && rest?.border) stop.unfocusedBorder = rest.border;
    stop.styleChanges = rest ? rest.outline !== stop.outline || rest.boxShadow !== stop.boxShadow : null;
    // The measurement that counts: does the region look different with focus than without?
    const withFocus = focused[index] ?? null;
    stop.focusPixelShare = null;
    if (withFocus) {
      const [x, y] = stop.scroll as [number, number];
      await page.evaluate(([left, top]) => window.scrollTo({ left: left!, top: top!, behavior: "instant" }), [x, y]);
      const without = await page.screenshot({ clip: focusClip(stop.viewportBox as Clip, viewport)!, animations: "disabled" });
      const painted = await call<Painted | null>(page, "paintedBox", stop.ref);
      if (stop.clipVerified && !(painted !== null && sameBox(painted.viewportBox, stop.viewportBox as Clip))) {
        stop.clipVerified = false;
        stop.focusNotMeasured = MOVED;
      }
      // No number without a verified clip: "nothing changed" would then describe some other part of the page.
      const measured = stop.clipVerified ? focusIndicator(PNG.sync.read(withFocus), PNG.sync.read(without)) : null;
      stop.focusPixelShare = measured?.changedShare ?? null;
      stop.indicatorColour = measured?.indicator ? `#${measured.indicator.map((value) => value.toString(16).padStart(2, "0")).join("")}` : null;
      stop.indicatorOver = measured?.replaced ? `#${measured.replaced.map((value) => value.toString(16).padStart(2, "0")).join("")}` : null;
      stop.indicatorRatio = measured?.ratio ?? null;
      const name = `${String(index + 1).padStart(3, "0")}.png`;
      await writeFileAtomic(join(focusDir, name), withFocus);
      stop.focusScreenshot = `${focusPath}/${name}`;
    }
  }
  if (options.orderPicture) await tabOrderScreenshot(page, stops, options.orderPicture);
  return { outcome, ...(completedBy ? { completedBy } : {}), ...(copiedStyle > 0 ? { focusImagesSampled: copiedStyle } : {}), stopCount: stops.length, initialFocus, stops, ...(thrownAway.length > 0 ? { focusThrownAwayBy: thrownAway } : {}), ...(heldAfterWalk !== undefined ? { stateStillReachedAfterwards: heldAfterWalk } : {}) };
}

const MAX_ARROW_STEPS = 40;
const ARROW_SKIP = new Set(["textarea", "select"]);
/** Inputs on which the arrow keys move focus: a native radio group is one Tab stop, its other buttons are reached with the arrows. */
const ARROW_INPUTS = new Set(["radio"]);

/** A stop the arrow keys move away from. Text fields and select lists use the arrows themselves; a stop from an older walk has no input type and is skipped as before. */
export function triesArrows(stop: { tag: string; inputType?: string | null }): boolean {
  if (stop.tag === "input") return ARROW_INPUTS.has(stop.inputType ?? "");
  return !ARROW_SKIP.has(stop.tag);
}

/**
 * Lists, menus and tab sets are one Tab stop; their items are reached with the arrow
 * keys. From every Tab stop, press the arrow keys and record where focus goes, so an
 * element that Tab skips is only reported as unreachable when the arrows skip it too.
 */
export async function arrowReach(page: Page, stops: { path: string[]; tag: string; inputType?: string | null }[]): Promise<Record<string, unknown>[]> {
  const reach: Record<string, unknown>[] = [];
  const seen = new Set(stops.map((stop) => stop.path.join(" >>> ")));
  for (const stop of stops) {
    if (!triesArrows(stop)) continue;
    for (const key of ["ArrowDown", "ArrowRight"] as const) {
      const focused = await page.evaluate((chain) => {
        const element = (window as unknown as { __loep: { resolve: (chain: string[]) => HTMLElement | null } }).__loep.resolve(chain);
        element?.focus();
        return element !== null;
      }, stop.path);
      if (!focused) break;
      const reached: { tag: string; text: string; where: string; region: string | null }[] = [];
      let previous = stop.path.join(" >>> ");
      for (let step = 0; step < MAX_ARROW_STEPS; step++) {
        await page.keyboard.press(key);
        const state = await call<{ path: string[]; tag: string; text: string; region: string | null } | null>(page, "focusState");
        const here = state?.path.join(" >>> ");
        if (!state || !here || here === previous || seen.has(here)) break;
        seen.add(here);
        reached.push({ tag: state.tag, text: state.text.slice(0, 60), where: here, region: state.region });
        previous = here;
      }
      if (reached.length > 0) {
        reach.push({ from: stop.path.join(" >>> "), key, reached });
        break;
      }
    }
  }
  return reach;
}

/** A tab stop as the numbered picture needs it: where it was measured, at which scroll position, and the element itself. */
interface DrawnStop {
  box: Clip;
  scroll?: [number, number];
  ref?: number;
}

/**
 * Number every tab stop on a screenshot, so the order can be judged at a glance.
 *
 * The full-page picture shows the page as it lies at scroll position 0. Each box was measured
 * during the walk, with the page scrolled to wherever focus was. For most elements that makes
 * no difference, but a sticky or fixed element moves with the scroll position: measured halfway
 * down, its box lies halfway down, while the picture shows it at the top. So every box is moved
 * by as much as its element moves between the scroll position it was measured at and the top.
 * An element that moved for another reason, such as a skip link that only shows with focus,
 * keeps the box it had with focus. Nothing has focus on this picture, so such an element is not on
 * it: its frame is dashed and says so, and the stop gets `onlyWithFocus`. Its own picture with focus
 * is in `focusScreenshot`.
 */
export async function tabOrderScreenshot(page: Page, stops: Record<string, unknown>[], path: string): Promise<void> {
  const hidden = await page.evaluate((drawn) => {
    // Instant: a page with scroll-behavior:smooth would otherwise still be on its way up when the picture is taken.
    const scrollTo = (left: number, top: number): void => window.scrollTo({ left, top, behavior: "instant" });
    const registry = (window as unknown as { __loep?: { registry: Element[] } }).__loep?.registry ?? [];
    const at = (element: Element, left: number, top: number): { x: number; y: number } => {
      scrollTo(left, top);
      const rect = element.getBoundingClientRect();
      return { x: rect.x + window.scrollX, y: rect.y + window.scrollY };
    };
    const boxes = drawn.map(({ box, scroll, ref }) => {
      const element = ref === undefined ? undefined : registry[ref];
      if (!element?.isConnected || !scroll) return box;
      const then = at(element, scroll[0], scroll[1]);
      const top = at(element, 0, 0);
      return { ...box, x: box.x + Math.round(top.x - then.x), y: box.y + Math.round(top.y - then.y) };
    });
    scrollTo(0, 0);
    /** Whether an element without focus is painted nowhere on the page: too small, outside the page, or see-through. */
    const unpainted = (element: Element | undefined): boolean => {
      if (!element?.isConnected) return false;
      const rect = element.getBoundingClientRect();
      if (rect.width <= 1 || rect.height <= 1 || rect.right + window.scrollX <= 0 || rect.bottom + window.scrollY <= 0) return true;
      if (getComputedStyle(element).visibility === "hidden") return true;
      for (let node: Element | null = element; node; node = node.parentElement) if (getComputedStyle(node).opacity === "0") return true;
      return false;
    };
    const unseen = drawn.map(({ ref }) => unpainted(ref === undefined ? undefined : registry[ref]));
    const layer = document.createElement("div");
    layer.style.cssText = "position:absolute;left:0;top:0;width:0;height:0;z-index:2147483647;pointer-events:none";
    layer.setAttribute("data-loep-tab-order", "");
    document.body.append(layer);
    // A positioned body with a margin moves the layer away from the top left corner of the page.
    const origin = layer.getBoundingClientRect();
    boxes.forEach((box, index) => {
      const frame = document.createElement("div");
      frame.style.cssText = `position:absolute;left:${box.x - origin.x}px;top:${box.y - origin.y}px;width:${box.width}px;height:${box.height}px;outline:2px ${unseen[index] ? "dashed" : "solid"} #c4008f;`;
      const label = document.createElement("span");
      label.textContent = unseen[index] ? `${index + 1} alleen bij focus` : String(index + 1);
      label.style.cssText = "position:absolute;left:-2px;top:-2px;background:#c4008f;color:#fff;font:bold 12px/1.3 sans-serif;padding:0 4px;white-space:nowrap;";
      frame.append(label);
      layer.append(frame);
    });
    return unseen;
  }, stops.map((stop) => ({ box: stop.box, scroll: stop.scroll, ref: stop.ref }) as DrawnStop));
  for (const [index, stop] of stops.entries()) if (hidden[index]) stop.onlyWithFocus = true;
  try {
    await wholePageScreenshot(page, { path });
  } finally {
    // The numbers are no part of the page: what is measured after the picture must not find them.
    await page.evaluate(() => document.querySelector("[data-loep-tab-order]")?.remove()).catch(() => undefined);
  }
}

const SKIP_LINK = /sla over|direct naar|naar (de )?(hoofd)?inhoud|skip|ga naar/i;

/** Activate a skip link reached at the beginning of the Tab route and record its effect (WCAG 2.4.1). */
export async function skipLinkProbe(page: Page): Promise<Record<string, unknown>> {
  await page.evaluate(() => window.scrollTo({ left: 0, top: 0, behavior: "instant" }));
  await page.keyboard.press("Tab");
  const readFocus = () => call<(Record<string, unknown> & { text: string }) | null>(page, "focusState");
  const first = await readFocus();
  const address = page.url();
  let skip = first;
  let tabs = 1;
  while (skip && !SKIP_LINK.test(skip.text) && tabs < 12 && await page.evaluate(() => (document.activeElement as HTMLElement | null)?.tabIndex ?? 0) > 0) {
    await page.keyboard.press("Tab");
    if (page.url() !== address) return { firstTabStop: first, isSkipLink: false };
    skip = await readFocus();
    tabs++;
  }
  if (!skip || !SKIP_LINK.test(skip.text)) return { firstTabStop: first, isSkipLink: false };
  const before = await page.evaluate(() => ({ scrollY: window.scrollY, hash: location.hash }));
  // Read where the link points while it still has focus: after Enter the focus is somewhere else, or nowhere.
  const aim = await call<Record<string, unknown> | null>(page, "skipLinkTarget");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(300);
  const afterActivation = await call<Record<string, unknown> | null>(page, "focusState");
  const after = await page.evaluate(() => ({ scrollY: window.scrollY, hash: location.hash }));
  await page.keyboard.press("Tab");
  const nextStop = await call<Record<string, unknown> | null>(page, "focusState");
  return { firstTabStop: first, skipTabStop: skip, tabsToSkipLink: tabs, isSkipLink: true, before, after, aim, focusAfterActivation: afterActivation, nextTabStop: nextStop };
}

/** One place focus went to in a walk with one key, and what lay over its middle. */
export interface CoverStop {
  index: number;
  tag: string;
  text: string;
  where: string;
  region: string | null;
  insideHeader?: boolean;
  roleAttr: string | null;
  inViewport: boolean;
  /** The element painted over the middle of the focused one; null when the middle is free. */
  coveredBy: string | null;
  /** A picture of the focused element with its margin, only when something lay over it. */
  screenshot?: string;
  coverage?: { points: number; overlaid: number; opaque: boolean; position: string; background: string; where: string[]; boundsContained?: boolean };
  coveragePoints?: { examined: number; targetHits: number };
  /** Paint attributable to the still-focused component, when hit tests alone found none. */
  focusPaint?: { changedWhenHidden: number; changedWhenRestored: number; componentPixelsChanged: number; sameFocus: boolean };
}

export interface CoverWalk {
  key: "Tab" | "Shift+Tab" | "ArrowDown" | "ArrowUp";
  /** Where focus was when the walk began. */
  from: string | null;
  /** "completed": focus came back to where it was or left the document; "stuck": the key did not move it; "limit-reached". */
  outcome: "completed" | "boundary" | "navigated" | "stuck" | "limit-reached";
  /**
   * How the walk ended: focus left the document, came back to where it began, came to a stop it had
   * visited already, or did not move. Only "left-document" from where a forward walk began says the
   * two together went through all of it. Absent in older runs and when the walk reached its limit.
   */
  completedBy?: "left-document" | "back-at-start" | "revisited" | "stuck";
  stops: CoverStop[];
}

/** Roles of items that are reached with the arrow keys inside one Tab stop. */
const ARROW_ITEM = new Set(["menuitem", "menuitemradio", "menuitemcheckbox", "option", "tab", "treeitem", "radio", "gridcell", "row"]);
const COVER_STOPS = 60;
const ARROW_STOPS = 30;
const ARROW_STARTS = 3;

type FocusNow = { path: string[]; tag: string; text: string; region: string | null; roleAttr: string | null; inViewport: boolean; viewportBox: Clip; coveredBy: string[] | null; coveragePoints?: CoverStop["coveragePoints"]; insideHeader?: boolean };

/** Count the points of the control and its focus margin behind the same docked element. */
export async function coveredFocusRegion(page: Page, coveredBy: string[]) {
  return page.evaluate((path) => {
    const library = (window as unknown as { __loep: { resolve: (path: string[]) => Element | null; deepActiveElement: () => Element | null; describe: (element: Element) => { path: string[] } } }).__loep;
    const focus = library.deepActiveElement();
    let panel = library.resolve(path);
    if (!focus || !panel) return null;
    while (panel && !["sticky", "fixed"].includes(getComputedStyle(panel).position)) panel = panel.parentElement;
    if (!panel || panel.contains(focus)) return null;
    const style = getComputedStyle(panel);
    const focusStyle = getComputedStyle(focus);
    const ring = Math.max(2, (Number.parseFloat(focusStyle.outlineWidth) || 0) + (Number.parseFloat(focusStyle.outlineOffset) || 0));
    const rect = focus.getBoundingClientRect();
    const left = rect.left - ring;
    const right = rect.right + ring;
    const top = rect.top - ring;
    const bottom = rect.bottom + ring;
    if (left < 0 || top < 0 || right >= innerWidth || bottom >= innerHeight || rect.width < 1 || rect.height < 1) return null;
    const points = [left, (left + right) / 2, right].flatMap((x) => [top, (top + bottom) / 2, bottom].map((y) => panel!.contains(document.elementFromPoint(x, y))));
    let opaque = /^rgb\(/.test(style.backgroundColor) && style.backgroundImage === "none";
    for (let ancestor: Element | null = panel; ancestor; ancestor = ancestor.parentElement) {
      const layer = getComputedStyle(ancestor);
      if (layer.opacity !== "1" || layer.mixBlendMode !== "normal" || layer.filter !== "none") opaque = false;
    }
    const cover = panel.getBoundingClientRect();
    const boundsContained = left >= cover.left && right <= cover.right && top >= cover.top && bottom <= cover.bottom;
    return { points: points.length, overlaid: points.filter(Boolean).length, opaque, position: style.position, background: style.backgroundColor,
      where: library.describe(panel).path, boundsContained };
  }, coveredBy);
}

/** A transparent foreground layer can take the pointer while the control underneath remains visible. */
async function focusPaint(page: Page, path: string[], box: Clip, clip: Clip, original: Buffer): Promise<CoverStop["focusPaint"]> {
  const active = await page.evaluateHandle((path) => {
    const library = (window as unknown as { __loep: { resolve: (path: string[]) => HTMLElement | null; deepActiveElement: () => Element | null } }).__loep;
    const target = library.resolve(path);
    return target instanceof HTMLElement && library.deepActiveElement() === target ? target : null;
  }, path);
  const target = active.asElement();
  try {
    if (!target) return undefined;
    const style = await target.evaluate((element) => {
      const current = element.getAttribute("style");
      element.style.setProperty("opacity", "0", "important");
      return current;
    });
    const options = { clip, animations: "disabled", caret: "hide" } as const;
    const hidden = await page.screenshot(options).finally(() => target.evaluate((element, value) => {
      if (value === null) element.removeAttribute("style");
      else element.setAttribute("style", value);
    }, style));
    const restored = await page.screenshot(options);
    const sameFocus = await target.evaluate((element) => {
      const { deepActiveElement } = (window as unknown as { __loep: { deepActiveElement: () => Element | null } }).__loep;
      return deepActiveElement() === element;
    });
    const before = PNG.sync.read(original);
    const after = PNG.sync.read(hidden);
    const x = Math.max(0, box.x - clip.x);
    const y = Math.max(0, box.y - clip.y);
    const width = Math.min(before.width, box.x + box.width - clip.x) - x;
    const height = Math.min(before.height, box.y + box.height - clip.y) - y;
    const component = (image: PNG) => {
      const crop = new PNG({ width, height });
      PNG.bitblt(image, crop, x, y, width, height, 0, 0);
      return crop;
    };
    const componentPixelsChanged = width > 0 && height > 0 ? changedBetween(component(before), component(after)).changed : 0;
    return { changedWhenHidden: changedBetween(before, after).changed, componentPixelsChanged,
      changedWhenRestored: changedBetween(before, PNG.sync.read(restored)).changed, sameFocus };
  } finally {
    await active.dispose().catch(() => undefined);
  }
}

/**
 * Walk with one key from where focus is now and note at each stop what lies over the middle
 * of the focused element (WCAG 2.4.11). Covered stops get a picture. Focus is not put anywhere first.
 */
interface CoverWalkOptions {
  max: number;
  dir: string;
  relative: string;
  prefix: string;
  until?: (stops: readonly CoverStop[]) => boolean;
}

export function coverWalk(page: Page, key: CoverWalk["key"], options: CoverWalkOptions): Promise<CoverWalk> {
  return withoutSmoothScrolling(page, () => walkWithKey(page, key, options));
}

async function walkWithKey(page: Page, key: CoverWalk["key"], options: CoverWalkOptions): Promise<CoverWalk> {
  const viewport = page.viewportSize() ?? RENDERING.viewport;
  const start = await call<FocusNow | null>(page, "focusState");
  const address = page.url();
  const stops: CoverStop[] = [];
  const visited = new Set<string>();
  let previous = start?.path.join(" >>> ") ?? null;
  let outcome: CoverWalk["outcome"] = "limit-reached";
  let completedBy: CoverWalk["completedBy"];
  for (let index = 0; index < options.max; index++) {
    await page.keyboard.press(key);
    if (page.url() !== address) {
      outcome = "navigated";
      break;
    }
    const state = await call<FocusNow | null>(page, "focusState");
    if (!state) {
      outcome = "completed";
      completedBy = "left-document";
      break;
    }
    const where = state.path.join(" >>> ");
    if (where === previous) {
      outcome = key === "Shift+Tab" ? "completed" : "stuck";
      completedBy = "stuck";
      break;
    }
    if (visited.has(where) || where === start?.path.join(" >>> ")) {
      outcome = "completed";
      completedBy = where === start?.path.join(" >>> ") ? "back-at-start" : "revisited";
      break;
    }
    visited.add(where);
    previous = where;
    const stop: CoverStop = { index, tag: state.tag, text: String(state.text ?? "").slice(0, 60), where, region: state.region, insideHeader: state.insideHeader, roleAttr: state.roleAttr ?? null, inViewport: state.inViewport, coveredBy: state.coveredBy ? state.coveredBy.join(" >>> ") : null };
    if (state.coveredBy) {
      if (state.coveragePoints) stop.coveragePoints = state.coveragePoints;
      const coverage = await coveredFocusRegion(page, state.coveredBy).catch(() => null);
      if (coverage) stop.coverage = coverage;
      const clip = state.inViewport ? focusClip(state.viewportBox, viewport) : null;
      if (clip) {
        const name = `${options.prefix}-${String(index + 1).padStart(3, "0")}.png`;
        const screenshot = await page.screenshot({ clip, animations: "disabled", caret: "hide" });
        await writeFileAtomic(join(options.dir, name), screenshot);
        stop.screenshot = `${options.relative}/${name}`;
        if (state.coveragePoints?.targetHits === 0 && !coverage?.opaque) {
          const painted = await focusPaint(page, state.path, state.viewportBox, clip, screenshot).catch(() => undefined);
          if (painted) stop.focusPaint = painted;
        }
      }
    }
    stops.push(stop);
    if (options.until?.(stops)) {
      outcome = "boundary";
      break;
    }
  }
  return { key, from: start?.path.join(" >>> ") ?? null, outcome, ...(completedBy ? { completedBy } : {}), stops };
}

/**
 * In an opened state: walk back with Shift+Tab from where focus is after opening, and with the
 * arrow keys down and up from there and from the first items of a menu, list or tab set that the
 * walk met. At each stop: what lies over the middle of the focused element (WCAG 2.4.11).
 *
 * `stillOpen` is asked right after the walk back with Shift+Tab, before focus is put anywhere
 * else: whether the state was still open after it, as `stateStillReachedAfterwards`.
 */
export async function focusCoveredInState(page: Page, dir: string, relative: string, stillOpen?: () => Promise<boolean | null>): Promise<{ walks: CoverWalk[]; stateStillReachedAfterwards?: boolean | null }> {
  const start = await call<FocusNow | null>(page, "focusState");
  const refocus = (path: string[] | null): Promise<boolean> =>
    path === null
      ? page.evaluate(() => ((document.activeElement as HTMLElement | null)?.blur(), true))
      : page.evaluate((chain) => {
          const element = (window as unknown as { __loep: { resolve: (chain: string[]) => HTMLElement | null } }).__loep.resolve(chain);
          element?.focus();
          return element !== null;
        }, path);
  const walks: CoverWalk[] = [await coverWalk(page, "Shift+Tab", { max: COVER_STOPS, dir, relative, prefix: "terug" })];
  const heldAfterBack = stillOpen ? await stillOpen() : undefined;
  const starts: (string[] | null)[] = [start?.path ?? null];
  for (const stop of walks[0]!.stops) if (stop.roleAttr && ARROW_ITEM.has(stop.roleAttr) && starts.length <= ARROW_STARTS) starts.push(stop.where.split(" >>> "));
  for (const [number, from] of starts.entries()) {
    for (const key of ["ArrowDown", "ArrowUp"] as const) {
      if (!(await refocus(from))) continue;
      const walk = await coverWalk(page, key, { max: ARROW_STOPS, dir, relative, prefix: `${key === "ArrowDown" ? "omlaag" : "omhoog"}-${number + 1}` });
      if (walk.stops.length > 0) walks.push(walk);
    }
  }
  return { walks, ...(heldAfterBack !== undefined ? { stateStillReachedAfterwards: heldAfterBack } : {}) };
}
