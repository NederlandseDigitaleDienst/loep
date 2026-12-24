import type { Page } from "playwright";
import { call } from "../browser/call.ts";

/** WCAG 2.5.8: a target is at least 24 by 24 CSS pixels, or has that much room around it. */
export const MINIMUM_TARGET = 24;

type Box = { x: number; y: number; width: number; height: number };

/** The fixed or sticky box a target stands in (`layer`, its selector chain), and its position. */
export interface Pinned {
  layer: string[];
  position: string;
}

/**
 * A small target looked at again at one scroll position where it stands whole in the window, in
 * coordinates of the page: whether it is painted on top there at its centre and four points around
 * it, its own box when it moves with a fixed or sticky layer, and the boxes of the targets in such a
 * layer near it (`index` into the list of targets). A target in a layer that is not in `near` is
 * not near at that position.
 */
export interface ScrollPlace {
  scrollY: number;
  onTop: boolean;
  box?: Box;
  near: { index: number; box: Box }[];
}

export interface Target {
  tag: string;
  text: string;
  path: string[];
  box: Box;
  width: number;
  height: number;
  inlineInText: boolean;
  /** Only for a target in something fixed or sticky; absent in older measurements. */
  pinned?: Pinned;
  /** Targets in another layer that this one lies inside in the DOM, by index into the list. Absent when there are none. */
  inside?: number[];
  /** Something else lies over the whole target wherever it was looked at: nobody can point at it in this state, so it is no target there. */
  covered?: true;
  /** Only for a small target on a page with a target in a fixed or sticky layer, measured with `followScroll`: the scroll position of the measurement and the places looked at. */
  scroll?: { scrollY: number; places: ScrollPlace[] };
}

/** A neighbour within the circle of 24 pixels. */
export interface TooCloseTo {
  tag: string;
  text: string;
  where: string;
  distance: number;
}

/**
 * A neighbour within the circle at the scroll position of the measurement (`fromScrollY`), while at
 * a position `scrolledBy` pixels further (negative: back up) the target stands whole in the window,
 * nothing is painted over it and its circle touches no other target.
 */
export interface ClearsWhenScrolled {
  tag: string;
  text: string;
  where: string;
  position: string;
  fromScrollY: number;
  scrolledBy: number;
}

export interface TargetMeasurement {
  width: number;
  height: number;
  /** A link in a sentence is excepted from the minimum size. */
  inlineInText: boolean;
  /** Something else lies over the whole target: it cannot be pointed at in this state. */
  covered?: true;
  largeEnough: boolean;
  /**
   * Only for a target below the minimum: the nearest target that a circle of 24 pixels around
   * its centre touches, or whose own circle it touches. Null when there is room enough.
   */
  tooCloseTo: TooCloseTo | null;
  /** Only for a target below the minimum that has room enough after scrolling: what was too close at this position. */
  clearsWhenScrolled?: ClearsWhenScrolled;
  /** Distance in CSS pixels from this target's box to the nearest other target's box. */
  nearest: { tag: string; text: string; where: string; gap: number } | null;
}

const where = (target: { path: string[] }): string => target.path.join(" >>> ");

const contains = (outer: Box, inner: Box): boolean => outer.x <= inner.x && outer.y <= inner.y && outer.x + outer.width >= inner.x + inner.width && outer.y + outer.height >= inner.y + inner.height;
/** The layer a target scrolls with: the page itself, or the fixed or sticky box it stands in. */
const layerOf = (target: Target): string => (target.pinned ? target.pinned.layer.join(" >>> ") : "");
/** Whether one target lies inside the other in the DOM, as the measurement recorded across layers. */
const insideOf = (inner: Target, outer: Target, all: Target[]): boolean => inner.inside?.includes(all.indexOf(outer)) ?? false;
/**
 * A focusable region around a control, or a control inside this one, is not a neighbour to keep
 * distance from. Within one layer the boxes say so. Across layers only the DOM does: a fixed chat
 * button inside a focusable wrapper around the whole page is inside it, a fixed button that lies over
 * a link at one scroll position is not.
 */
const nested = (first: Target, second: Target, boxOf: (target: Target) => Box | null, all: Target[]): boolean => {
  if (insideOf(first, second, all) || insideOf(second, first, all)) return true;
  if (layerOf(first) !== layerOf(second)) return false;
  const a = boxOf(first);
  const b = boxOf(second);
  return a !== null && b !== null && (contains(a, b) || contains(b, a));
};

type Near = { other: Target; distance: number };

/** Every neighbour within the circle of the target, with the boxes `boxOf` gives: those of one scroll position. A target without a box there is not near. */
function neighboursWithin(target: Target, all: Target[], boxOf: (target: Target) => Box | null): Near[] {
  const own = boxOf(target)!;
  const centre = { x: own.x + own.width / 2, y: own.y + own.height / 2 };
  const radius = MINIMUM_TARGET / 2;
  const found: Near[] = [];
  for (const other of all) {
    if (other === target || other.covered || where(other) === where(target) || nested(other, target, boxOf, all)) continue;
    const box = boxOf(other);
    if (!box) continue;
    const otherSmall = other.width < MINIMUM_TARGET || other.height < MINIMUM_TARGET;
    const nearestX = Math.max(box.x, Math.min(centre.x, box.x + box.width));
    const nearestY = Math.max(box.y, Math.min(centre.y, box.y + box.height));
    const toBox = Math.hypot(centre.x - nearestX, centre.y - nearestY);
    const toCentre = Math.hypot(centre.x - (box.x + box.width / 2), centre.y - (box.y + box.height / 2));
    if (toBox < radius || (otherSmall && toCentre < 2 * radius)) found.push({ other, distance: Math.round(Math.min(toBox, toCentre) * 10) / 10 });
  }
  return found;
}

/** Of several neighbours, the one to name: one in the target's own layer first, as a fixed button that passes over it moves on. */
const sameLayerFirst = (target: Target, found: Near[]): Near | null => found.find((near) => layerOf(near.other) === layerOf(target)) ?? found[0] ?? null;

/**
 * The spacing rule of WCAG 2.5.8 for one small target among all targets on the page.
 *
 * Something fixed or sticky stands elsewhere over the page at each scroll position. When the
 * measurement looked at the target again at the positions where it stands whole in the window
 * (`scroll`, see targetSizes in the in-page library), the rule is applied at each of them where
 * nothing is painted over the target. One such position where the circle touches no other target
 * is room: `clearsWhenScrolled` names what was too close where the measurement stood. Otherwise the
 * neighbour named is one that is too close at every such position, from the target's own layer
 * first. When something lies over the target at every such position, none is room, and what lies
 * near it there is named. Without such positions (an older measurement, a page that cannot scroll or
 * is locked) the measurement itself decides.
 */
export function spacing(target: Target, all: Target[]): { tooCloseTo: TooCloseTo | null; clearsWhenScrolled?: ClearsWhenScrolled } {
  const named = (found: Near): TooCloseTo => ({ tag: found.other.tag, text: found.other.text.slice(0, 40), where: where(found.other), distance: found.distance });
  const here = neighboursWithin(target, all, (entry) => entry.box);
  const scroll = target.scroll;
  const fromHere = (): { tooCloseTo: TooCloseTo | null } => {
    const found = sameLayerFirst(target, here);
    return { tooCloseTo: found ? named(found) : null };
  };
  if (!scroll || scroll.places.length === 0) return fromHere();
  // Where something lies over the target at every position, those positions still say what lies near it; none of them is room.
  const visible = scroll.places.some((place) => place.onTop) ? scroll.places.filter((place) => place.onTop) : scroll.places;
  // Nearest to the position of the measurement first: the first position with room is the one to name.
  const order = [...visible].sort((a, b) => Math.abs(a.scrollY - scroll.scrollY) - Math.abs(b.scrollY - scroll.scrollY));
  const atPlaces: Near[][] = [];
  for (const place of order) {
    const boxOf = (entry: Target): Box | null => {
      if (entry === target) return place.box ?? entry.box;
      if (!entry.pinned) return entry.box;
      return place.near.find((near) => all[near.index] === entry)?.box ?? null;
    };
    const near = neighboursWithin(target, all, boxOf);
    if (near.length > 0) {
      atPlaces.push(near);
      continue;
    }
    if (!place.onTop) continue;
    if (here.length === 0) return { tooCloseTo: null };
    // What was too close where the measurement stood and is not here: one in another layer first, as that is what moved.
    const moved = here.find((entry) => layerOf(entry.other) !== layerOf(target)) ?? here[0]!;
    return { tooCloseTo: null, clearsWhenScrolled: { tag: moved.other.tag, text: moved.other.text.slice(0, 40), where: where(moved.other), position: (moved.other.pinned ?? target.pinned)?.position ?? "fixed", fromScrollY: scroll.scrollY, scrolledBy: place.scrollY - scroll.scrollY } };
  }
  if (atPlaces.length === 0) return fromHere();
  // Too close at every position where the target stands whole in the window: the neighbour that is so everywhere.
  const everywhere = atPlaces[0]!.filter((near) => atPlaces.every((list) => list.some((entry) => entry.other === near.other)));
  const candidates = everywhere.length > 0 ? everywhere : atPlaces[0]!;
  const found = sameLayerFirst(target, candidates)!;
  const measuredHere = here.find((entry) => entry.other === found.other);
  return { tooCloseTo: named(measuredHere ?? found) };
}

/** The spacing rule of WCAG 2.5.8: the neighbour that is too close at every reachable scroll position, or null. */
export const tooClose = (target: Target, all: Target[]): TooCloseTo | null => spacing(target, all).tooCloseTo;

/** In plain sentences, what was measured: a neighbour within the circle where the measurement stood, and the scroll position where the target has room. */
export function clearsWhenScrolledNl(clears: ClearsWhenScrolled): string {
  const what = clears.position === "sticky" ? "Het meeschuivende (sticky) element" : "Het vaste element";
  const where = clears.fromScrollY === 0 ? "bovenaan de pagina" : `bij ${clears.fromScrollY} pixels gescrold`;
  const scroll = `${Math.abs(clears.scrolledBy)} pixels ${clears.scrolledBy > 0 ? "naar beneden" : "naar boven"}`;
  return `${what} ${clears.tag} "${clears.text}" ligt ${where} binnen de cirkel van ${MINIMUM_TARGET} pixels om het doel. Na ${scroll} scrollen staat het doel helemaal in beeld, ligt er niets overheen en raakt de cirkel geen ander doel.`;
}

/** Size of one target and the room around it. Null when the element is not a visible, enabled control. */
export async function targetSize(page: Page, target: string[]): Promise<TargetMeasurement | null> {
  // The spacing rule is read here, so this is where the page may be scrolled to look at the target again.
  const all = await call<Target[]>(page, "targetSizes", { followScroll: true });
  const own = all.find((entry) => where(entry) === target.join(" >>> "));
  if (!own) return null;
  let nearest: TargetMeasurement["nearest"] = null;
  for (const other of all) {
    if (other === own || other.covered || nested(other, own, (entry) => entry.box, all)) continue;
    const dx = Math.max(0, other.box.x - (own.box.x + own.box.width), own.box.x - (other.box.x + other.box.width));
    const dy = Math.max(0, other.box.y - (own.box.y + own.box.height), own.box.y - (other.box.y + other.box.height));
    const gap = Math.round(Math.hypot(dx, dy) * 10) / 10;
    if (!nearest || gap < nearest.gap) nearest = { tag: other.tag, text: other.text.slice(0, 40), where: where(other), gap };
  }
  const largeEnough = own.width >= MINIMUM_TARGET && own.height >= MINIMUM_TARGET;
  const room = largeEnough || own.covered ? { tooCloseTo: null } : spacing(own, all);
  return { width: own.width, height: own.height, inlineInText: own.inlineInText, ...(own.covered ? { covered: true as const } : {}), largeEnough, tooCloseTo: room.tooCloseTo, ...(room.clearsWhenScrolled ? { clearsWhenScrolled: room.clearsWhenScrolled } : {}), nearest };
}
