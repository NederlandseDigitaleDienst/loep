import type { Page } from "playwright";
import { PNG } from "pngjs";
import { call } from "../browser/call.ts";
import { RENDERING } from "../browser/session.ts";
import { cropped, focusIndicator } from "../lib/contrast.ts";

/**
 * One way to measure whether focus shows, for the Tab walk of the sweep and for `loep focus`: a picture
 * with focus next to one of the same place without. The place is the element, and what belongs to that
 * element alone: a pictogram that sticks out of a button of 0 by 0, the control around the invisible field
 * of a list, the card around its only link, the square of a checkbox that CSS draws left of its label. What
 * changes there says that this element has focus.
 */

export const FOCUS_MARGIN = 8;

export interface Clip {
  x: number;
  y: number;
  width: number;
  height: number;
}

const sameBox = (first: Clip, second: Clip): boolean => (["x", "y", "width", "height"] as const).every((side) => Math.abs(first[side] - second[side]) <= 1);

export const NOT_PAINTED = "het element met de focus is zelf niet zichtbaar (verborgen of doorzichtig), en eromheen verandert niets dat alleen bij dit element hoort; de uitsnede toont wat er op die plek staat";
export const MOVED = "het element stond tijdens de opname niet op de plek van de uitsnede (de pagina verschoof); de uitsnede is niet te vergelijken";
const APPEARS_WITH_OTHERS = "het element is alleen met focus te zien, en andere onderdelen die focus kunnen krijgen verschijnen tegelijk: dat het verschijnt, zegt niet welk onderdeel de focus heeft; kijk op de uitsnede of er een markering op dit element staat";
const GONE = "het element is van de pagina verdwenen";

/** The part of the window around an element in which its focus indicator is drawn. */
export function focusClip(box: Clip, viewport: { width: number; height: number } = RENDERING.viewport): Clip | null {
  const x = Math.max(0, box.x - FOCUS_MARGIN);
  const y = Math.max(0, box.y - FOCUS_MARGIN);
  const right = Math.min(viewport.width, box.x + box.width + FOCUS_MARGIN);
  const bottom = Math.min(viewport.height, box.y + box.height + FOCUS_MARGIN);
  return right - x >= 1 && bottom - y >= 1 ? { x, y, width: right - x, height: bottom - y } : null;
}

const touches = (box: Clip, viewport: { width: number; height: number }): boolean => box.x + box.width > 0 && box.y + box.height > 0 && box.x < viewport.width && box.y < viewport.height;

const around = (boxes: Clip[]): Clip => {
  const x = Math.min(...boxes.map((box) => box.x));
  const y = Math.min(...boxes.map((box) => box.y));
  return { x, y, width: Math.max(...boxes.map((box) => box.x + box.width)) - x, height: Math.max(...boxes.map((box) => box.y + box.height)) - y };
};

interface Look {
  box: Clip;
  /** Not painted at all, or clipped to nothing. */
  hidden: boolean;
  invalid: boolean;
}

/** The picture of an element with focus, to lay next to the same place without. */
export interface FocusPicture {
  ref: number;
  look: Look;
  /** The box of the element with what CSS draws of it outside that box: the square left of the label of a checkbox. */
  shown: Clip;
  clip: Clip;
  picture: Buffer;
  /** The element stood still while the picture was taken. */
  steady: boolean;
}

export interface FocusComparison {
  /** The two pictures show the same place, so they can be compared. */
  clipVerified: boolean;
  focusNotMeasured?: string;
  /** Share of the pixels that look different with focus. */
  focusPixelShare: number | null;
  indicatorColour: string | null;
  indicatorOver: string | null;
  indicatorRatio: number | null;
  /** The element around or beside the focused one that shows the focus, with `::before` or `::after` when CSS draws it there; absent when the element itself does. */
  indicatorOn?: string;
  /** The element is only painted when it has focus, such as a skip link: the share is what appeared. */
  appearsOnFocus?: true;
  /** The place compared, with focus and without. */
  focused: Buffer;
  unfocused: Buffer;
}

const hex = (colour: number[]): string => `#${colour.map((value) => value.toString(16).padStart(2, "0")).join("")}`;

/** Take the picture of the focused element with this number. Null when it does not stand in the window or is gone. */
export async function focusPicture(page: Page, ref: number): Promise<FocusPicture | null> {
  const viewport = page.viewportSize() ?? RENDERING.viewport;
  const look = await call<(Look & { around: Clip; shown: Clip }) | null>(page, "focusLook", ref);
  if (!look || !focusClip(look.box, viewport)) return null;
  const clip = focusClip(around([look.box, look.shown, look.around]), viewport)!;
  const picture = await page.screenshot({ clip, animations: "disabled" });
  const now = await call<Clip | null>(page, "windowBox", ref);
  return { ref, look, shown: look.shown, clip, picture, steady: now !== null && sameBox(now, look.box) };
}

/** A page can set the look of its focus in a script that runs just after the focus. */
const FOCUS_SETTLES_MS = 60;

/** The places around an element that look as they did when it had focus, once it gets focus again. It has none afterwards. */
async function looksWithFocusAgain(page: Page, ref: number): Promise<Set<string>> {
  type Library = { __loep: { registry: HTMLElement[] } };
  await page.evaluate((index) => (window as unknown as Library).__loep.registry[index]?.focus({ preventScroll: true }), ref);
  await page.waitForTimeout(FOCUS_SETTLES_MS);
  const same = await call<string[]>(page, "looksOfFocus", ref);
  await page.evaluate((index) => (window as unknown as Library).__loep.registry[index]?.blur(), ref);
  return new Set(same);
}

/** Picture the same place again, now that the element has no focus, with the page scrolled as it was, and compare the two. */
export async function compareWithoutFocus(page: Page, first: FocusPicture): Promise<FocusComparison> {
  const viewport = page.viewportSize() ?? RENDERING.viewport;
  const rest = await call<(Look & { alone: boolean; changed: { path: string[]; box: Clip }[] }) | null>(page, "focusLook", first.ref, true);
  const focusedImage = PNG.sync.read(first.picture);
  const restImage = PNG.sync.read(await page.screenshot({ clip: first.clip, animations: "disabled" }));
  const inPicture = (box: Clip): Clip => {
    const place = focusClip(box, viewport)!;
    return { ...place, x: place.x - first.clip.x, y: place.y - first.clip.y };
  };
  const picturesOf = (region: Clip): { one: PNG; two: PNG } => ({ one: cropped(focusedImage, region), two: cropped(restImage, region) });
  const place = inPicture(first.shown);
  const notMeasured = (reason: string): FocusComparison => {
    const { one, two } = picturesOf(place);
    return { clipVerified: false, focusNotMeasured: reason, focusPixelShare: null, indicatorColour: null, indicatorOver: null, indicatorRatio: null, focused: PNG.sync.write(one), unfocused: PNG.sync.write(two) };
  };
  const measured = (region: Clip, extra: Pick<FocusComparison, "indicatorOn" | "appearsOnFocus">): FocusComparison => {
    const { one, two } = picturesOf(region);
    const found = focusIndicator(one, two, { margin: FOCUS_MARGIN })!;
    // What appears as a whole has no indicator to set against what it replaced.
    const indicator = extra.appearsOnFocus ? null : found;
    return { clipVerified: true, focusPixelShare: found.changedShare, indicatorColour: indicator?.indicator ? hex(indicator.indicator) : null, indicatorOver: indicator?.replaced ? hex(indicator.replaced) : null, indicatorRatio: indicator?.ratio ?? null, ...extra, focused: PNG.sync.write(one), unfocused: PNG.sync.write(two) };
  };
  if (!rest) return notMeasured(GONE);
  if (!first.steady) return notMeasured(MOVED);

  // A field that is checked when it loses focus gets another border for that reason, not because focus left.
  const candidates = first.look.invalid === rest.invalid ? rest.changed.filter((part) => focusClip(part.box, viewport) !== null) : [];
  const withFocus = candidates.length > 0 ? await looksWithFocusAgain(page, first.ref) : new Set<string>();
  const carriers = candidates.filter((part) => withFocus.has(part.path.join(" >>> ")));
  const elsewhere = carriers.length > 0 ? measured(inPicture(around(carriers.map((part) => part.box))), { indicatorOn: carriers[0]!.path.join(" >>> ") }) : null;

  if (first.look.hidden) return elsewhere && elsewhere.focusPixelShare! > 0 ? elsewhere : notMeasured(NOT_PAINTED);
  if (rest.hidden || !touches(rest.box, viewport)) return rest.alone ? measured(place, { appearsOnFocus: true }) : notMeasured(APPEARS_WITH_OTHERS);
  if (!sameBox(first.look.box, rest.box)) return notMeasured(MOVED);
  const own = measured(place, {});
  return elsewhere && elsewhere.focusPixelShare! > own.focusPixelShare! ? elsewhere : own;
}
