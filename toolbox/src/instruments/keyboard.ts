import { join } from "node:path";
import type { Page } from "playwright";
import { call } from "../browser/call.ts";
import { wholePageScreenshot } from "../browser/screenshot.ts";
import { RENDERING } from "../browser/session.ts";
import { writeFileAtomic } from "../lib/canonical.ts";
import { compareWithoutFocus, focusClip, focusPicture, type Clip, type FocusPicture } from "./focuspicture.ts";
import { startAtTop } from "./focusstart.ts";
import { ensureHelpers } from "./methods/capsule.ts";
import { predictedOrder } from "./methods/taborder.ts";

export const MAX_TAB_STOPS = 250;
export interface TabWalkOptions {
  /** The caller measures more on the same page first, and then calls `findWayOut` itself. */
  wayOutLater?: boolean;
  /** Directory the focus clips are written to. */
  focusDir: string;
  /** How that directory is named in the result. */
  focusPath: string;
  maxStops?: number;
  /** Selector chain of the element to start after; without it the walk goes on from where focus is. */
  from?: string[];
  /** With `from`: the element itself is the first stop of the walk, measured as the others are. */
  startIsStop?: boolean;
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

/**
 * When a walk ends with focus on nothing: is there an element next in the order the DOM
 * predicts that does not keep focus when it gets it? That element throws focus away, and a
 * keyboard user never gets past it. Returns it with the next element that does keep focus.
 * Null when focus simply left the page. The prediction and the test are those of `loep taborder`.
 */
async function focusThrownAway(page: Page, stops: { path: string[] }[]): Promise<{ thrower: { where: string; tag: string; text: string }; next: string | null } | null> {
  try {
    const predicted = (await predictedOrder(page)).stops;
    const visited = new Set(stops.map((stop) => stop.path.join(" >>> ")));
    const lastAt = Math.max(-1, ...predicted.map((stop, index) => (visited.has(stop.where) ? index : -1)));
    const remaining = predicted.slice(lastAt + 1).filter((stop) => !visited.has(stop.where));
    if (remaining.length === 0) return null;
    await ensureHelpers(page);
    const keeps = (place: string): Promise<boolean | null> => page.evaluate((where) => (window as unknown as { __loepm: { keepsFocus: (place: string) => boolean | null } }).__loepm.keepsFocus(where), place);
    if ((await keeps(remaining[0]!.where)) !== false) return null;
    for (const candidate of remaining.slice(1, 1 + MAX_KEEP_CHECKS)) if ((await keeps(candidate.where)) === true) return { thrower: remaining[0]!, next: candidate.where };
    return { thrower: remaining[0]!, next: null };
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

/** Keys tried on an element Tab does not get past, in this order: Escape last, as it can close what is open. */
const WAYS_OUT = ["Shift+Tab", "ArrowRight", "ArrowDown", "Escape"] as const;

/** A key that moves focus out of a loop Tab stays in, and where focus went: null when it left the document. */
export interface WayOut {
  key: (typeof WAYS_OUT)[number];
  to: string | null;
}

/** A page can put focus back a moment after a key: only where it is after this wait counts. */
const FOCUS_RETURNS_MS = 350;

/**
 * Tab came back to the same element time after time. That is a keyboard trap only when no other
 * standard key gets focus away from there (WCAG 2.1.2): Shift+Tab, or an arrow key or Escape with
 * a Tab after it. Null when none of them does. `loop` holds the places Tab went round in. Focus is
 * out when it stays out: not put back by the page, and not back in the loop when the user goes on.
 */
async function wayOut(page: Page, loop: Set<string>, at: string[]): Promise<WayOut | null> {
  const place = async (): Promise<string | null> => (await call<{ path: string[] } | null>(page, "focusState"))?.path.join(" >>> ") ?? null;
  const address = page.url();
  for (const key of WAYS_OUT) {
    if ((await focusBack(page, at)) !== "element") return null;
    // Where the page puts focus of its own accord is part of the loop, also when Tab was never seen there.
    await page.waitForTimeout(FOCUS_RETURNS_MS);
    const settled = await place();
    if (settled !== null) loop.add(settled);
    const onward = key === "Shift+Tab" ? key : "Tab";
    // Back through every place of the loop at most; another key is pressed once, and Tab after it.
    const presses = key === "Shift+Tab" ? Array<string>(loop.size).fill(key) : [key, "Tab"];
    for (const press of presses) {
      await page.keyboard.press(press);
      let now = await place();
      if (now !== null && loop.has(now)) continue;
      await page.waitForTimeout(FOCUS_RETURNS_MS);
      if (page.url() !== address) return null;
      now = await place();
      if (now !== null && loop.has(now)) continue;
      const to = now;
      // Escape can put focus before the part, from where Tab goes into it again: that is out. Any other step goes on in its own direction.
      const passed = new Set(loop);
      for (let step = 0; press === onward && now !== null && !passed.has(now) && step <= loop.size; step++) {
        passed.add(now);
        await page.keyboard.press(onward);
        await page.waitForTimeout(FOCUS_RETURNS_MS);
        now = await place();
      }
      if (now !== null && passed.has(now) && press === onward) break;
      return { key, to };
    }
  }
  return null;
}

/**
 * Tell a loop with a way out from a trap: the walk that ended as "trapped" becomes "tab-loop" when another
 * key than Tab gets out, with that key. The keys tried can close what is open, so this comes after every
 * other measurement of the same page. Inside a frame, keys say nothing about the page around it.
 */
export async function findWayOut(page: Page, walk: Record<string, unknown>): Promise<void> {
  const stops = walk.stops as { path: string[]; tag: string }[];
  const last = stops.at(-1);
  if (walk.outcome !== "trapped" || !last || last.tag === "iframe" || last.tag === "frame") return;
  const places = stops.slice(0, -1).map((stop) => stop.path.join(" >>> "));
  const exit = await wayOut(page, new Set(places.slice(Math.max(0, places.lastIndexOf(last.path.join(" >>> "))))), last.path);
  if (exit) Object.assign(walk, { outcome: "tab-loop", wayOut: exit });
}

/** Walk the page with Tab and record where focus goes, what it looks like and whether anything hides it. */
export function tabWalk(page: Page, options: TabWalkOptions): Promise<Record<string, unknown>> {
  return withoutSmoothScrolling(page, async () => {
    const walk = await walkWithTab(page, options);
    if (!options.wayOutLater) await findWayOut(page, walk);
    return walk;
  });
}

async function walkWithTab(page: Page, options: TabWalkOptions): Promise<Record<string, unknown>> {
  const { focusDir, focusPath, maxStops = MAX_TAB_STOPS } = options;
  // A page can put focus somewhere itself on load; that element is reachable although Tab never lands on it first.
  const initialFocus = await call<Record<string, unknown> | null>(page, "focusState");
  let started: (() => Promise<void>) | null = null;
  if (options.from) {
    await page.evaluate((chain) => (window as unknown as { __loep: { resolve: (chain: string[]) => HTMLElement | null } }).__loep.resolve(chain)?.focus(), options.from);
  } else if (options.fromTop) started = await startAtTop(page);
  else await page.evaluate(() => window.scrollTo({ left: 0, top: 0, behavior: "instant" }));
  // Where the walk starts, as a place for a focus loss before the first stop: without it the next element
  // is looked for from the top, and an element right after the start that throws focus away reads as leaving the document.
  const startPath = started ? null : ((await call<{ path: string[] } | null>(page, "focusState"))?.path ?? null);
  const startUrl = page.url();
  const stops: Record<string, unknown>[] = [];
  const focused: (FocusPicture | null)[] = [];
  const seen = new Map<string, number>();
  let firstKey: string | null = null;
  const thrownAway: { where: string; tag: string; text: string; afterStop: number }[] = [];
  let outcome = "limit-reached";
  // How a complete walk ended: focus came back to the first stop, or it left the document. A walk
  // that did not start at the top and left the document has only seen the part after its start.
  let completedBy: "back-at-first-stop" | "left-document" | null = null;
  // The element the walk starts on is its first stop when it took the focus. A key makes the browser draw the focus as it
  // does for a keyboard user; Shift alone moves nothing. Going back to come onto it with Tab would leave a menu it opened, and close that.
  const onStart = options.startIsStop === true && startPath !== null && startPath.join(" >>> ") === options.from?.join(" >>> ");
  for (let index = 0; index < maxStops; index++) {
    await page.keyboard.press(index === 0 && onStart ? "Shift" : "Tab");
    if (index === 0) await started?.();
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
    focused.push(stop.inViewport ? await focusPicture(page, stop.ref as number) : null);
  }

  const heldAfterWalk = options.stillOpen ? await options.stillOpen() : undefined;
  await page.evaluate(() => (window as unknown as { __loep: { deepActiveElement: () => HTMLElement | null } }).__loep.deepActiveElement()?.blur());
  for (const [index, stop] of stops.entries()) {
    // The measurement that counts: does the place look different with focus than without?
    const withFocus = focused[index] ?? null;
    stop.focusPixelShare = null;
    if (withFocus) {
      const [x, y] = stop.scroll as [number, number];
      await page.evaluate(([left, top]) => window.scrollTo({ left: left!, top: top!, behavior: "instant" }), [x, y]);
      const { focused: picture, unfocused: _without, ...measured } = await compareWithoutFocus(page, withFocus);
      Object.assign(stop, measured);
      // What shows the focus for an element that is not painted itself makes the stop visible: the user sees where the focus is.
      if (measured.indicatorOn) stop.visible = true;
      const name = `${String(index + 1).padStart(3, "0")}.png`;
      await writeFileAtomic(join(focusDir, name), picture);
      stop.focusScreenshot = `${focusPath}/${name}`;
    }
  }
  // The same properties without focus, to tell whether focus changes anything visible: read last, when no transition back runs any more.
  const unfocused = (await page.evaluate((refs) => {
    const registry = (window as unknown as { __loep: { registry: Element[] } }).__loep.registry;
    return refs.map((ref) => {
      const element = registry[ref];
      if (!element) return null;
      const style = getComputedStyle(element);
      return { outline: `${style.outlineStyle} ${style.outlineWidth} ${style.outlineColor}`, boxShadow: style.boxShadow };
    });
  }, stops.map((stop) => stop.ref as number))) as ({ outline: string; boxShadow: string } | null)[];
  for (const [index, stop] of stops.entries()) {
    const rest = unfocused[index];
    stop.unfocusedOutline = rest?.outline ?? null;
    stop.unfocusedBoxShadow = rest?.boxShadow ?? null;
    stop.styleChanges = rest ? rest.outline !== stop.outline || rest.boxShadow !== stop.boxShadow : null;
  }
  if (options.orderPicture) await tabOrderScreenshot(page, stops, options.orderPicture);
  return { outcome, ...(completedBy ? { completedBy } : {}), stopCount: stops.length, initialFocus, stops, ...(thrownAway.length > 0 ? { focusThrownAwayBy: thrownAway } : {}), ...(heldAfterWalk !== undefined ? { stateStillReachedAfterwards: heldAfterWalk } : {}) };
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

/** Activate the first tab stop if it is a skip link and record where that takes the user (WCAG 2.4.1). */
export async function skipLinkProbe(page: Page): Promise<Record<string, unknown>> {
  await page.evaluate(() => window.scrollTo({ left: 0, top: 0, behavior: "instant" }));
  await page.keyboard.press("Tab");
  const first = await call<(Record<string, unknown> & { text: string }) | null>(page, "focusState");
  const anchors = first ? await call<{ text: string; aim: Record<string, unknown> | null }[]>(page, "leadingAnchors") : [];
  if (!first || !SKIP_LINK.test(first.text)) return { firstTabStop: first, isSkipLink: false, leadingAnchors: anchors };
  const before = await page.evaluate(() => ({ scrollY: window.scrollY, hash: location.hash }));
  // Read where the link points while it still has focus: after Enter the focus is somewhere else, or nowhere.
  const aim = await call<Record<string, unknown> | null>(page, "skipLinkTarget");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(300);
  const afterActivation = await call<Record<string, unknown> | null>(page, "focusState");
  const after = await page.evaluate(() => ({ scrollY: window.scrollY, hash: location.hash }));
  await page.keyboard.press("Tab");
  const nextStop = await call<Record<string, unknown> | null>(page, "focusState");
  return { firstTabStop: first, isSkipLink: true, before, after, aim, leadingAnchors: anchors, focusAfterActivation: afterActivation, nextTabStop: nextStop };
}

/** One place focus went to in a walk with one key, and what lay over its middle. */
export interface CoverStop {
  index: number;
  tag: string;
  text: string;
  where: string;
  region: string | null;
  roleAttr: string | null;
  inViewport: boolean;
  /** The element painted over the middle of the focused one; null when the middle is free. */
  coveredBy: string | null;
  /** A picture of the focused element with its margin, only when something lay over it. */
  screenshot?: string;
}

export interface CoverWalk {
  key: "Shift+Tab" | "ArrowDown" | "ArrowUp";
  /** Where focus was when the walk began. */
  from: string | null;
  /** "completed": focus came back to where it was or left the document; "stuck": the key did not move it; "limit-reached". */
  outcome: "completed" | "stuck" | "limit-reached";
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

/** After the walk with Tab over a whole page: back with Shift+Tab from its last stop. Null when the walk had no such end. */
export async function walkBack(page: Page, walk: Record<string, unknown>, dir: string, relative: string): Promise<CoverWalk | null> {
  const last = (walk.stops as { path: string[] }[]).at(-1);
  if (!last || (walk.outcome !== "completed" && walk.outcome !== "focus-lost-continued")) return null;
  if ((await focusBack(page, last.path)) !== "element") return null;
  return coverWalk(page, "Shift+Tab", { max: MAX_TAB_STOPS, dir, relative, prefix: "terug" });
}

type FocusNow = { path: string[]; tag: string; text: string; region: string | null; roleAttr: string | null; inViewport: boolean; viewportBox: Clip; coveredBy: string[] | null };

/**
 * Walk with one key from where focus is now and note at each stop what lies over the middle
 * of the focused element (WCAG 2.4.11). Covered stops get a picture. Focus is not put anywhere first.
 */
export function coverWalk(page: Page, key: CoverWalk["key"], options: { max: number; dir: string; relative: string; prefix: string }): Promise<CoverWalk> {
  return withoutSmoothScrolling(page, () => walkWithKey(page, key, options));
}

async function walkWithKey(page: Page, key: CoverWalk["key"], options: { max: number; dir: string; relative: string; prefix: string }): Promise<CoverWalk> {
  const viewport = page.viewportSize() ?? RENDERING.viewport;
  const start = await call<FocusNow | null>(page, "focusState");
  const stops: CoverStop[] = [];
  const visited = new Set<string>();
  let previous = start?.path.join(" >>> ") ?? null;
  let outcome: CoverWalk["outcome"] = "limit-reached";
  let completedBy: CoverWalk["completedBy"];
  for (let index = 0; index < options.max; index++) {
    await page.keyboard.press(key);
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
    const stop: CoverStop = { index, tag: state.tag, text: String(state.text ?? "").slice(0, 60), where, region: state.region, roleAttr: state.roleAttr ?? null, inViewport: state.inViewport, coveredBy: state.coveredBy ? state.coveredBy.join(" >>> ") : null };
    if (stop.coveredBy) {
      const clip = state.inViewport ? focusClip(state.viewportBox, viewport) : null;
      if (clip) {
        const name = `${options.prefix}-${String(index + 1).padStart(3, "0")}.png`;
        await writeFileAtomic(join(options.dir, name), await page.screenshot({ clip, animations: "disabled" }));
        stop.screenshot = `${options.relative}/${name}`;
      }
    }
    stops.push(stop);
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
