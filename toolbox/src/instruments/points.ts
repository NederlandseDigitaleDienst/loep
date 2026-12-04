import { writeFile } from "node:fs/promises";
import type { CDPSession, Frame, Page } from "playwright";
import { PNG } from "pngjs";
import { tabPoint } from "../browser/frame.ts";
import { ownWorld } from "../browser/world.ts";
import { contrastRatio, floorRatio, luminance, type Rgb } from "../lib/contrast.ts";
import { drawMarks } from "../session/marks.ts";

/**
 * The contrast between two points that a person or an agent chose, such as the two sides of the
 * edge of the thumb of a slider. Which boundary shows what is their call; the colours and the ratio
 * are read here, from what the browser draws now, and cannot be filled in.
 *
 * The browser draws the part around the points again at a larger scale (Chromium, `scale` of
 * `Page.captureScreenshot`). The page keeps its state, pointer and focus included, and is not told:
 * no resize, no other resolution for its media queries. A line one pixel wide is then several pixels
 * wide in the picture, so its own colour can be read, not the colour that smoothing at the normal
 * scale mixes from it and what is next to it.
 *
 * The two points must be the two sides of one boundary: on the line between them there is one
 * change of colour, no wider than a CSS pixel. A side that changes gradually, such as a gradient,
 * is read at its least contrasting colour (WCAG Understanding 1.4.11, "choose the least contrasting
 * area to test").
 */

/** How many pixels of the picture make one CSS pixel. */
export const POINT_SCALE = 8;
/** The side of the square that is read at each point, in pixels of the picture: a little more than half a CSS pixel. */
export const POINT_AREA = 5;
/** The two points are the two sides of one boundary: at most this far apart, in CSS pixels, across and down. */
export const MAX_POINT_DISTANCE = 48;
/** The margin of the picture that `crop <ref>` makes when none is given, in CSS pixels. */
export const CROP_MARGIN = 16;
/**
 * Two neighbouring pixels that differ by more than this, summed over red, green and blue, are a
 * step: an edge. Less is a gradual change, as in a gradient, and too small a step to see.
 */
export const STEP = 24;
/** Room around the points in the picture that is kept, in CSS pixels. */
const PICTURE_MARGIN = 12;
/** The time between the two pictures that show whether what is read stands still. */
const STILL_MS = 150;

export interface PointReading {
  /** The point as given: CSS pixels in the picture that `crop <ref>` makes of the element. */
  at: [number, number];
  /** The colour there; for a gradient the colour in its middle. Null when it could not be read. */
  colour: string | null;
  /** The lightest and the darkest colour of a gradient at the point; absent where the point has one colour. */
  gradient?: [string, string];
  /** What the browser has at the point: the element, something in it, or what it stands on. */
  on: string;
}

export type PointsAnswer =
  /** `foreground` and `background`: the least contrasting pair, of the colours at the points and of those that meet at the boundary between them. */
  | { points: [PointReading, PointReading]; ratio: number; foreground: string; background: string; gradient: boolean }
  | { points: PointReading[]; ratio: null; refused: string };

/** The two points of `--between x1,y1,x2,y2`. */
export function pointsOf(value: string | boolean | undefined): [[number, number], [number, number]] {
  const parts = typeof value === "string" ? value.split(/[, ]+/).filter((part) => part !== "").map(Number) : [];
  if (parts.length !== 4 || parts.some((part) => !Number.isFinite(part) || part < 0)) throw new Error("--between verwacht x1,y1,x2,y2: twee punten in het beeld dat crop <ref> van het element maakt, in pixels vanaf de linkerbovenhoek, ook met decimalen");
  const [x1, y1, x2, y2] = parts as [number, number, number, number];
  if (Math.abs(x1 - x2) > MAX_POINT_DISTANCE || Math.abs(y1 - y2) > MAX_POINT_DISTANCE) throw new Error(`--between: de punten zijn de twee kanten van één grens en liggen hooguit ${MAX_POINT_DISTANCE} pixels uit elkaar`);
  if (x1 === x2 && y1 === y2) throw new Error("--between: de twee punten zijn dezelfde plek");
  return [
    [x1, y1],
    [x2, y2],
  ];
}

const hex = (colour: Rgb): string => `#${colour.map((value) => value.toString(16).padStart(2, "0")).join("")}`;
const pixel = (image: PNG, x: number, y: number): Rgb => {
  const offset = (y * image.width + x) * 4;
  return [image.data[offset]!, image.data[offset + 1]!, image.data[offset + 2]!];
};
const step = (a: Rgb, b: Rgb): number => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
const same = (a: Rgb, b: Rgb): boolean => step(a, b) === 0;

/**
 * What a square of pixels around a point shows: one colour, the colours of a gradual change, or an
 * edge (a step between two neighbouring pixels in it). Null when it does not lie wholly in the picture.
 */
export function areaAt(image: PNG, x: number, y: number, side = POINT_AREA): { colours: Rgb[]; edge: boolean } | null {
  const half = Math.floor(side / 2);
  if (x - half < 0 || y - half < 0 || x + half >= image.width || y + half >= image.height) return null;
  const colours: Rgb[] = [];
  let edge = false;
  for (let row = y - half; row <= y + half; row++) {
    for (let column = x - half; column <= x + half; column++) {
      const here = pixel(image, column, row);
      if (column > x - half && step(here, pixel(image, column - 1, row)) > STEP) edge = true;
      if (row > y - half && step(here, pixel(image, column, row - 1)) > STEP) edge = true;
      if (!colours.some((known) => same(known, here))) colours.push(here);
    }
  }
  return { colours, edge };
}

/** The pixels on the straight line between two points of the picture, in order. */
function lineBetween(image: PNG, from: [number, number], to: [number, number]): Rgb[] {
  const steps = Math.max(Math.abs(to[0] - from[0]), Math.abs(to[1] - from[1]));
  return Array.from({ length: steps + 1 }, (_value, index) => pixel(image, Math.round(from[0] + ((to[0] - from[0]) * index) / steps), Math.round(from[1] + ((to[1] - from[1]) * index) / steps)));
}

/**
 * The two colours that meet at the boundary between the points, when the line between them crosses
 * one. Every step on the line must lie within one stretch of at most `transition` pixels. Inside
 * that stretch, a run of one colour of at least `run` pixels is a line of its own, such as a border
 * of one CSS pixel; shorter runs are the smoothing of the edge. Such a line "is considered to be
 * subsumed into the color closest in brightness" (WCAG Understanding 1.4.11, "Adjacent colors"):
 * it joins the side whose luminance is closest, and the boundary lies where the two sides meet.
 * Without any step, every colour on the line must be one of the colours at the two points: else the
 * line runs gradually past colours that the points do not have, and there is no boundary between
 * them. Also gives the colours on each side of the boundary, from the point up to it. Null when the
 * points are of one colour; a reason to refuse.
 */
export function boundaryPair(line: Rgb[], transition: number, run: number, atPoints: Rgb[]): { pair: [Rgb, Rgb]; near: Rgb[]; far: Rgb[] } | null | string {
  const steps = line.slice(1).flatMap((colour, index) => (step(colour, line[index]!) > STEP ? [index] : []));
  if (steps.length === 0) {
    if (line.every((colour) => atPoints.some((known) => same(known, colour)))) return null;
    return "tussen de twee punten ligt geen grens: de kleur verloopt geleidelijk naar kleuren die bij geen van beide punten liggen. Leg de punten aan weerszijden van de grens die je ziet, dicht bij elkaar";
  }
  const [first, last] = [steps[0]!, steps.at(-1)!];
  if (last - first + 1 > transition) return "tussen de twee punten ligt nog iets anders: de lijn ertussen gaat over meer dan één grens, of over een overgang breder dan een pixel. Leg de punten aan weerszijden van één grens, dicht bij elkaar";
  // The colours in order: the side of the first point, each line of its own, the side of the second point.
  const lines = steps.slice(1).flatMap((end, index) => (end - steps[index]! >= run ? [line[Math.round((steps[index]! + 1 + end) / 2)]!] : []));
  const [near, far] = [line[first]!, line[last + 1]!];
  // Each line joins the side closest in luminance; the boundary is between the last colour of the one side and the first of the other.
  const toNear = lines.filter((colour) => Math.abs(luminance(colour) - luminance(near)) <= Math.abs(luminance(colour) - luminance(far)));
  const toFar = lines.slice(toNear.length);
  return { pair: [toNear.at(-1) ?? near, toFar[0] ?? far], near: line.slice(0, first + 1), far: line.slice(last + 1) };
}

interface Placed {
  /** The point in the window of the document of the element. */
  window: [number, number];
  /** What the document has there, as a selector chain; empty when nothing. */
  on: string;
  /** Whether that is the element, inside it, or around it. */
  belongs: boolean;
}

/**
 * Where the points lie, and what is there. Read in loep's own world, where a script of the page
 * cannot replace what is asked (#155). The picture that `crop <ref>` makes starts `margin` CSS
 * pixels before the element, or at the edge of the window. A point must lie in the window,
 * because what is outside it is not drawn as it is now.
 */
async function place(page: Page, path: string[], points: [number, number][], margin: number): Promise<Placed[] | string> {
  return ownWorld(page).evaluate(
    ([chain, given, room]: [string[], [number, number][], number]) => {
      const library = (window as unknown as { __loep: { resolve: (chain: string[]) => Element | null } }).__loep;
      const element = library.resolve(chain);
      if (!element) return "het element is van de pagina verdwenen";
      const rect = element.getBoundingClientRect();
      if (rect.bottom > innerHeight || rect.top < 0 || rect.right > innerWidth || rect.left < 0) return "het element staat niet helemaal in het venster: scroll er eerst naartoe (scroll <ref>), want meten mag de toestand niet veranderen";
      const left = Math.max(0, Math.floor(rect.x - room));
      const top = Math.max(0, Math.floor(rect.y - room));
      const contains = (outer: Node, inner: Node): boolean => {
        for (let node: Node | null = inner; node; node = (node as Element).assignedSlot ?? node.parentNode ?? ((node as ShadowRoot).host as Node | undefined) ?? null) if (node === outer) return true;
        return false;
      };
      const describe = (node: Element | null): string => {
        const parts: string[] = [];
        for (let current = node; current && parts.length < 4; current = current.parentElement) parts.unshift(current.id ? `#${current.id}` : current.localName);
        return parts.join(" > ");
      };
      const placed = [];
      for (const [x, y] of given) {
        const at: [number, number] = [left + x, top + y];
        if (at[0] < 0 || at[1] < 0 || at[0] >= innerWidth || at[1] >= innerHeight) return `het punt ${x},${y} valt buiten het venster`;
        // The deepest element there, also inside open shadow roots.
        let hit: Element | null = document.elementFromPoint(at[0], at[1]);
        while (hit?.shadowRoot) {
          const inner = hit.shadowRoot.elementFromPoint(at[0], at[1]);
          if (!inner || inner === hit) break;
          hit = inner;
        }
        placed.push({ window: at, on: describe(hit), belongs: hit !== null && (contains(element, hit) || contains(hit, element)) });
      }
      return placed;
    },
    [path, points, margin] as [string[], [number, number][], number],
  );
}

/**
 * Whether something that lets the pointer through lies over the point: an element with
 * `pointer-events: none` is drawn, but `elementFromPoint` does not see it. Chromium hits the point
 * twice, once looking through such elements and once not; another node means one lies over it.
 */
async function letThrough(cdp: CDPSession, x: number, y: number): Promise<string | null> {
  const hit = async (ignorePointerEventsNone: boolean): Promise<number | null> => (await cdp.send("DOM.getNodeForLocation", { x: Math.round(x), y: Math.round(y), ignorePointerEventsNone }).catch(() => null))?.backendNodeId ?? null;
  const [seen, drawn] = [await hit(false), await hit(true)];
  if (seen === null || drawn === null || seen === drawn) return null;
  // What is drawn there: the element that lets the pointer through.
  const { node } = await cdp.send("DOM.describeNode", { backendNodeId: drawn });
  const attributes = node.attributes ?? [];
  const id = attributes[attributes.indexOf("id") + 1];
  return `${node.localName || node.nodeName.toLowerCase()}${attributes.includes("id") && id ? `#${id}` : ""}`;
}

/**
 * Whether nothing of a page around an embedded frame lies over the point. Asked of every document
 * between the frame and the tab, in its own coordinates: a bar of the site over a player is drawn
 * in the page, not in the frame.
 */
async function frameCovered(frame: Frame, point: [number, number]): Promise<string | null> {
  let current: Frame = frame;
  let at = point;
  while (current.parentFrame()) {
    const element = await current.frameElement();
    try {
      const outer = await element.evaluate((node, [x, y]) => {
        const box = (node as HTMLElement).getBoundingClientRect();
        const style = getComputedStyle(node as Element);
        const scale = (node as HTMLElement).offsetWidth > 0 ? box.width / (node as HTMLElement).offsetWidth : 1;
        const inset = (side: "Left" | "Top"): number => ((parseFloat(style[`border${side}Width`]) || 0) + (parseFloat(style[`padding${side}`]) || 0)) * scale;
        const there: [number, number] = [box.left + inset("Left") + x! * scale, box.top + inset("Top") + y! * scale];
        const hit = document.elementFromPoint(there[0], there[1]);
        return { there, covered: hit === node ? null : hit ? `${hit.localName}${hit.id ? `#${hit.id}` : ""}` : "niets" };
      }, at);
      if (outer.covered) return outer.covered;
      at = outer.there;
    } finally {
      await element.dispose().catch(() => undefined);
    }
    current = current.parentFrame()!;
  }
  return null;
}

/** A part of the tab drawn again at a larger scale, with the page as it is. */
async function enlarged(cdp: CDPSession, tab: Page, clip: { x: number; y: number; width: number; height: number }): Promise<PNG> {
  const [left, top] = await tab.evaluate(() => [window.scrollX, window.scrollY] as [number, number]);
  const { data } = await cdp.send("Page.captureScreenshot", { format: "png", clip: { ...clip, x: clip.x + left, y: clip.y + top, scale: POINT_SCALE } });
  return PNG.sync.read(Buffer.from(data, "base64"));
}

/**
 * The contrast between two points of an element, as it is drawn now. `tab` is the page in the tab;
 * `page` the document of the element, which is the same page or an embedded frame seen as a page.
 * Refuses, with the reason, when a point lies outside the window, on another element or under
 * something that lets the pointer through, when the square around a point has an edge in it or
 * changes while it is read, and when more than one boundary lies between the points.
 */
export async function pointsContrast(tab: Page, page: Page, path: string[], given: [[number, number], [number, number]], picture: string, margin = CROP_MARGIN): Promise<PointsAnswer> {
  const placed = await place(page, path, given, margin);
  if (typeof placed === "string") return { points: [], ratio: null, refused: placed };
  const frame = page.mainFrame();
  const inTab: [number, number][] = [];
  for (const point of placed) {
    if (frame.parentFrame()) {
      const covered = await frameCovered(frame, point.window);
      if (covered) return { points: [], ratio: null, refused: `over het ingesloten venster ligt op ${point.window.join(",")} iets van de pagina eromheen: ${covered}` };
    }
    inTab.push(await tabPoint(page, point.window[0], point.window[1]));
  }
  // Neither session turns Runtime on: closing one that did leaves a later frame without an answer (#808).
  const cdp = await tab.context().newCDPSession(tab);
  const own = frame.parentFrame() ? await tab.context().newCDPSession(frame).catch(() => null) : null;
  try {
    for (const [index, point] of placed.entries()) {
      // In the tab at its point, and in a frame with a process of its own also at the point in the frame.
      const over = (await letThrough(cdp, inTab[index]![0], inTab[index]![1])) ?? (own ? await letThrough(own, point.window[0], point.window[1]) : null);
      if (over) return { points: [], ratio: null, refused: `over punt ${index + 1} ligt ${over}, dat de muis doorlaat (pointer-events: none): wat daar te zien is, is niet het element` };
    }
    const viewport = tab.viewportSize() ?? { width: 1280, height: 800 };
    const xs = inTab.map(([x]) => x);
    const ys = inTab.map(([, y]) => y);
    const clip = { x: Math.max(0, Math.floor(Math.min(...xs) - PICTURE_MARGIN)), y: Math.max(0, Math.floor(Math.min(...ys) - PICTURE_MARGIN)) };
    const area = { ...clip, width: Math.min(viewport.width, Math.ceil(Math.max(...xs) + PICTURE_MARGIN)) - clip.x, height: Math.min(viewport.height, Math.ceil(Math.max(...ys) + PICTURE_MARGIN)) - clip.y };
    const first = await enlarged(cdp, tab, area);
    await new Promise((resolve) => setTimeout(resolve, STILL_MS));
    const second = await enlarged(cdp, tab, area);
    // Pixels per CSS pixel of the tab, from the picture itself: a device scale above 1 makes it more.
    const scale = first.width / area.width;
    const centres = inTab.map(([x, y]): [number, number] => [Math.round((x - area.x) * scale), Math.round((y - area.y) * scale)]);
    const readings: PointReading[] = [];
    const sides: Rgb[][] = [];
    let refused: string | null = null;
    for (const [index, point] of placed.entries()) {
      const [x, y] = centres[index]!;
      const now = areaAt(first, x, y);
      const later = areaAt(second, x, y);
      const label = index + 1;
      const still = now !== null && later !== null && now.colours.length === later.colours.length && now.colours.every((colour) => later.colours.some((other) => same(colour, other)));
      const lightest = now && [...now.colours].sort((a, b) => contrastRatio(b, [0, 0, 0]) - contrastRatio(a, [0, 0, 0]))[0]!;
      const darkest = now && [...now.colours].sort((a, b) => contrastRatio(a, [0, 0, 0]) - contrastRatio(b, [0, 0, 0]))[0]!;
      readings.push({ at: given[index]!, colour: now && !now.edge ? hex(pixel(first, x, y)) : null, ...(now && !now.edge && now.colours.length > 1 ? { gradient: [hex(lightest!), hex(darkest!)] as [string, string] } : {}), on: point.on });
      sides.push(now?.colours ?? []);
      if (refused) continue;
      if (!point.belongs) refused = `punt ${label} ligt op een ander element (${point.on || "niets"}), niet op het element of wat eromheen ligt`;
      else if (!now || now.edge) refused = `bij punt ${label} loopt een rand door het vlak (een rand die vervloeit, of een afbeelding): kies een plek midden in een vlak, en bij een dunne lijn midden op de lijn`;
      else if (!still) refused = `de kleur bij punt ${label} verandert terwijl ze wordt gelezen`;
    }
    // One CSS pixel of the tab, and one more for rounding; a run of half a CSS pixel is a colour of its own.
    const met = refused ? null : boundaryPair(lineBetween(first, centres[0]!, centres[1]!), Math.ceil(scale) + 1, Math.ceil(scale / 2), sides.flat());
    if (typeof met === "string") refused = met;
    const marked = PNG.sync.read(PNG.sync.write(first));
    drawMarks(
      marked,
      centres.map(([x, y], index) => ({ label: String(index + 1), box: { x: x - Math.ceil(POINT_AREA / 2) - 2, y: y - Math.ceil(POINT_AREA / 2) - 2, width: POINT_AREA + 6, height: POINT_AREA + 6 }, colour: [230, 0, 126] as [number, number, number], frame: 2 })),
    );
    await writeFile(picture, PNG.sync.write(marked));
    if (refused) return { points: readings, ratio: null, refused };
    // The adjacent colours are the two that meet at the boundary: what lies further from it, such as the fill behind a border, is not adjacent.
    // A side that changes, such as a gradient or the fading edge of a shadow, has no one colour at the boundary. Then the colours at the
    // points count too, where the judge put them in the middle of the area ("take the central color of that area"), and the least
    // contrasting pair is the answer ("choose the least contrasting area to test"; both WCAG Understanding 1.4.11).
    const varies = (colours: Rgb[]): boolean => colours.some((colour) => !same(colour, colours[0]!));
    const gradient = sides.some((colours) => colours.length > 1) || (met !== null && typeof met !== "string" && (varies(met.near) || varies(met.far)));
    const atBoth = sides[0]!.flatMap((one) => sides[1]!.map((two): [Rgb, Rgb] => [one, two]));
    const pairs: [Rgb, Rgb][] = met && typeof met !== "string" ? [met.pair, ...(gradient ? atBoth : [])] : atBoth;
    const [foreground, background] = pairs.sort((a, b) => contrastRatio(...a) - contrastRatio(...b))[0]!;
    return { points: [readings[0]!, readings[1]!], ratio: floorRatio(contrastRatio(foreground, background)), foreground: hex(foreground), background: hex(background), gradient };
  } finally {
    await cdp.detach().catch(() => undefined);
    await own?.detach().catch(() => undefined);
  }
}
