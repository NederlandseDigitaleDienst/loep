import type { Page } from "playwright";
import { call } from "../browser/call.ts";

/** WCAG 2.5.8: a target is at least 24 by 24 CSS pixels, or has that much room around it. */
export const MINIMUM_TARGET = 24;

interface Target {
  tag: string;
  text: string;
  path: string[];
  box: { x: number; y: number; width: number; height: number };
  width: number;
  height: number;
  inlineInText: boolean;
}

/** Record close targets on successive lines, including nearby links whose circles may intersect. */
export function verticalTargetPairs(all: (Target & { region?: string | null })[]) {
  const rows = [...all].sort((a, b) => a.box.y - b.box.y);
  const pairs = [];
  for (const [index, top] of rows.entries()) {
    if (top.inlineInText) continue;
    for (let next = index + 1; next < rows.length; next++) {
      const bottom = rows[next]!;
      const gap = bottom.box.y - (top.box.y + top.box.height);
      if (gap >= MINIMUM_TARGET) break;
      if (bottom.inlineInText || top.region !== bottom.region || nested(top, bottom) || where(top) === where(bottom)) continue;
      if (gap < -2 || Math.min(top.box.x + top.box.width, bottom.box.x + bottom.box.width) - Math.max(top.box.x, bottom.box.x) < 16) continue;
      const topSmall = top.width < MINIMUM_TARGET || top.height < MINIMUM_TARGET;
      const bottomSmall = bottom.width < MINIMUM_TARGET || bottom.height < MINIMUM_TARGET;
      if (!topSmall && !bottomSmall) continue;
      const distance = Math.hypot(top.box.x + top.box.width / 2 - bottom.box.x - bottom.box.width / 2,
        top.box.y + top.box.height / 2 - bottom.box.y - bottom.box.height / 2);
      const touches = !!(topSmall && tooClose(top, [bottom]) || bottomSmall && tooClose(bottom, [top]));
      if (!touches) continue;
      const describe = ({ tag, text, width, height, path }: Target) => ({ tag, text: text.slice(0, 100), width, height, path });
      pairs.push({ top: describe(top), bottom: describe(bottom), centreDistance: Math.round(distance * 10) / 10, gap: Math.round(gap * 10) / 10, region: top.region ?? null });
    }
  }
  return pairs;
}

export interface TargetMeasurement {
  width: number;
  height: number;
  /** A link in a sentence is excepted from the minimum size. */
  inlineInText: boolean;
  largeEnough: boolean;
  /**
   * Only for a target below the minimum: the nearest target that a circle of 24 pixels around
   * its centre touches, or whose own circle it touches. Null when there is room enough.
   */
  tooCloseTo: { tag: string; text: string; where: string; distance: number; centreToBox: number; centreToCentre: number; width: number; height: number; inlineInText: boolean } | null;
  /** Distance in CSS pixels from this target's box to the nearest other target's box. */
  nearest: { tag: string; text: string; where: string; gap: number } | null;
}

const where = (target: { path: string[] }): string => target.path.join(" >>> ");

type Box = Target["box"];
const contains = (outer: Box, inner: Box): boolean => outer.x <= inner.x && outer.y <= inner.y && outer.x + outer.width >= inner.x + inner.width && outer.y + outer.height >= inner.y + inner.height;
/** A focusable region around a control, or a control inside this one, is not a neighbour to keep distance from. */
const nested = (first: Target, second: Target): boolean => contains(first.box, second.box) || contains(second.box, first.box);

/** The spacing rule of WCAG 2.5.8 for one small target among all targets on the page. */
export function tooClose(target: Target, all: Target[]): TargetMeasurement["tooCloseTo"] {
  const centre = { x: target.box.x + target.box.width / 2, y: target.box.y + target.box.height / 2 };
  const radius = MINIMUM_TARGET / 2;
  for (const other of all) {
    if (other === target || where(other) === where(target) || nested(other, target)) continue;
    const otherSmall = other.width < MINIMUM_TARGET || other.height < MINIMUM_TARGET;
    const nearestX = Math.max(other.box.x, Math.min(centre.x, other.box.x + other.box.width));
    const nearestY = Math.max(other.box.y, Math.min(centre.y, other.box.y + other.box.height));
    const toBox = Math.hypot(centre.x - nearestX, centre.y - nearestY);
    const toCentre = Math.hypot(centre.x - (other.box.x + other.box.width / 2), centre.y - (other.box.y + other.box.height / 2));
    if (toBox < radius || (otherSmall && toCentre < 2 * radius)) return {
      tag: other.tag, text: other.text.slice(0, 40), where: where(other), width: other.width, height: other.height, inlineInText: other.inlineInText,
      distance: Math.round(Math.min(toBox, toCentre) * 10) / 10, centreToBox: Math.round(toBox * 10) / 10, centreToCentre: Math.round(toCentre * 10) / 10,
    };
  }
  return null;
}

/** Read the numeric spacing evidence for each small non-inline target in the current state. */
export async function collidingTargets(page: Page, includePointerNavigation = false) {
  const all = await call<(Target & { region?: string; ax?: { name?: string } })[]>(page, "targetSizes", includePointerNavigation);
  return targetCollisions(all, all);
}

function isSmallTarget(own: Target) {
  return !own.inlineInText && (own.width < MINIMUM_TARGET || own.height < MINIMUM_TARGET);
}

function targetCollisions(targets: (Target & { region?: string; ax?: { name?: string } })[], all: Target[]) {
  return targets.flatMap((own) => {
    if (!isSmallTarget(own)) return [];
    const neighbour = tooClose(own, all);
    return neighbour ? [{ path: where(own), tag: own.tag, name: own.ax?.name || own.text.slice(0, 100), region: own.region ?? null, width: own.width, height: own.height, neighbour }] : [];
  });
}

export async function targetsInContainer(page: Page, selector: string) {
  const all = await call<(Target & { region?: string; ax?: { name?: string } })[]>(page, "targetSizes");
  const included = await page.evaluate(({ selector, paths }) => {
    const panel = document.querySelector(selector);
    const { resolve } = (window as unknown as { __loep: { resolve: (path: string[]) => Element | null } }).__loep;
    return panel ? paths.map((path) => panel.contains(resolve(path))) : [];
  }, { selector, paths: all.map(({ path }) => path) });
  const targets = all.filter((_, index) => included[index]);
  return { targetsMeasured: targets.length, smallNonInline: targets.filter(isSmallTarget).length, collisions: targetCollisions(targets, all).slice(0, 15) };
}

/** Size of one target and the room around it. Null when the element is not a visible, enabled control. */
export async function targetSize(page: Page, target: string[]): Promise<TargetMeasurement | null> {
  const all = await call<Target[]>(page, "targetSizes");
  const own = all.find((entry) => where(entry) === target.join(" >>> "));
  if (!own) return null;
  let nearest: TargetMeasurement["nearest"] = null;
  for (const other of all) {
    if (other === own || nested(other, own)) continue;
    const dx = Math.max(0, other.box.x - (own.box.x + own.box.width), own.box.x - (other.box.x + other.box.width));
    const dy = Math.max(0, other.box.y - (own.box.y + own.box.height), own.box.y - (other.box.y + other.box.height));
    const gap = Math.round(Math.hypot(dx, dy) * 10) / 10;
    if (!nearest || gap < nearest.gap) nearest = { tag: other.tag, text: other.text.slice(0, 40), where: where(other), gap };
  }
  const largeEnough = own.width >= MINIMUM_TARGET && own.height >= MINIMUM_TARGET;
  return { width: own.width, height: own.height, inlineInText: own.inlineInText, largeEnough, tooCloseTo: largeEnough ? null : tooClose(own, all), nearest };
}
