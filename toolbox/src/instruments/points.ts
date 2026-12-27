import { writeFile } from "node:fs/promises";
import type { CDPSession, Frame, Page } from "playwright";
import { PNG } from "pngjs";
import { tabPoint } from "../browser/frame.ts";
import { ownWorld } from "../browser/world.ts";
import { contrastRatio, floorRatio, luminance, type Rgb } from "../lib/contrast.ts";
import { drawMarks } from "../session/marks.ts";
import { changed, PAINTED, thumbPartOf, thumbPictures } from "./thumb.ts";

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
  | { points: [PointReading, PointReading]; ratio: number; foreground: string; background: string; gradient: boolean; softEdge?: true }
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

/** The refusal of a line without a step whose colours are not those of the points: there is no boundary between them, or a soft one. */
export const NO_BOUNDARY = "tussen de twee punten ligt geen grens: de kleur verloopt geleidelijk naar kleuren die bij geen van beide punten liggen. Leg de punten aan weerszijden van de grens die je ziet, dicht bij elkaar";

/** The refusal of a line with steps further apart than a CSS pixel: more than one boundary, or one wider than a pixel. */
export const WIDE = "tussen de twee punten ligt nog iets anders: de lijn ertussen gaat over meer dan één grens, of over een overgang breder dan een pixel. Leg de punten aan weerszijden van één grens, dicht bij elkaar";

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
    return NO_BOUNDARY;
  }
  const [first, last] = [steps[0]!, steps.at(-1)!];
  if (last - first + 1 > transition) return WIDE;
  // The colours in order: the side of the first point, each line of its own, the side of the second point.
  const lines = steps.slice(1).flatMap((end, index) => (end - steps[index]! >= run ? [line[Math.round((steps[index]! + 1 + end) / 2)]!] : []));
  const [near, far] = [line[first]!, line[last + 1]!];
  // Each line joins the side closest in luminance, in the order the lines lie on the line between the points. A boundary is where
  // a colour of the one side meets one of the other; lines that do not keep to their sides give more than one, and the least contrasting counts.
  const sides = [near, ...lines, far].map((colour, index, all) => ({ colour, far: index === all.length - 1 || (index > 0 && Math.abs(luminance(colour) - luminance(far)) < Math.abs(luminance(colour) - luminance(near))) }));
  const meetings = sides.slice(1).flatMap((side, index) => (side.far !== sides[index]!.far ? [[sides[index]!.colour, side.colour] as [Rgb, Rgb]] : []));
  const pair = meetings.sort((a, b) => contrastRatio(...a) - contrastRatio(...b))[0]!;
  return { pair, near: line.slice(0, first + 1), far: line.slice(last + 1) };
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
  const hit = (ignorePointerEventsNone: boolean): Promise<number | null> =>
    cdp.send("DOM.getNodeForLocation", { x: Math.round(x), y: Math.round(y), ignorePointerEventsNone }).then(
      ({ backendNodeId }) => backendNodeId ?? null,
      (error: Error) => {
        if (!/No node found/i.test(error.message)) throw error;
        return null; // empty: the browser answered that nothing is there
      },
    );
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
 * Whether the colours on a line change one way only: each of red, green and blue only rises or only
 * falls, give or take `CHANGE`. One soft edge does; a ring or a border between a thumb and what is
 * outside it does not, and is a hard edge of its own, measured as such.
 */
export function oneWay(colours: Rgb[]): boolean {
  return [0, 1, 2].every((channel) => colours.slice(1).every((colour, index) => colour[channel]! >= colours[index]![channel]! - CHANGE) || colours.slice(1).every((colour, index) => colour[channel]! <= colours[index]![channel]! + CHANGE));
}

/**
 * Whether a run of one colour of at least `run` pixels lies between the first and the last step on
 * a line: a ring or a border of its own between two boundaries, not one soft edge that fades.
 */
export function plateau(line: Rgb[], run: number): boolean {
  const steps = line.slice(1).flatMap((colour, index) => (step(colour, line[index]!) > STEP ? [index] : []));
  if (steps.length < 2) return false;
  let start = steps[0]! + 1;
  for (let index = start + 1; index <= steps.at(-1)!; index++) {
    if (step(line[index]!, line[start]!) > CHANGE) start = index;
    else if (index - start + 1 >= run) return true;
  }
  return false;
}

/** How far outside the thumb a change of colour may still be its soft edge, in CSS pixels. */
const SOFT_MARGIN = 1;
/** Neighbouring pixels that differ by more than this, summed over red, green and blue, are a change of colour, however gradual. */
const CHANGE = 2;

/**
 * Two points across the edge of a thumb that has no hard edge, such as one that fades into the page
 * (#819). In the pixels that looks like a thumb that is not there on a track that changes colour
 * further on, so it is only measured with the box of the thumb: the browser's own thumb of a range
 * input, or the part of a slider the page draws that moves with its value. The thumb is drawn once
 * without itself: what changes is where it draws. One point must lie in it and the other outside
 * it, and every change of colour on the line between them must lie within it, give or take a CSS
 * pixel: a change that starts outside the thumb belongs to something else. Then the colour at the
 * centre of the thumb ("take the central color of that area", WCAG Understanding 1.4.11) is set
 * against the colour outside it. Null when the element is no slider; a reason when it is refused.
 */
async function softEdge(page: Page, path: string[], points: [[number, number], [number, number]], refused: string): Promise<{ centre: Rgb; outside: Rgb } | string | null> {
  const part = await thumbPartOf(page, path);
  if (part === null) return null;
  if (typeof part === "string") return `${refused}. Een knop zonder harde rand meet loep alleen als vaststaat welk onderdeel de knop is, en dat is hier niet zo: ${part}`;
  const box = await ownWorld(page).evaluate((chain: string[]) => {
    const element = (window as unknown as { __loep: { resolve: (chain: string[]) => Element | null } }).__loep.resolve(chain);
    const rect = element?.getBoundingClientRect();
    return rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height, viewport: [innerWidth, innerHeight] as [number, number] } : null;
  }, part.path);
  if (!box) return refused;
  const xs = [...points.map(([x]) => x), box.x, box.x + box.width];
  const ys = [...points.map(([, y]) => y), box.y, box.y + box.height];
  const x = Math.max(0, Math.floor(Math.min(...xs) - PICTURE_MARGIN));
  const y = Math.max(0, Math.floor(Math.min(...ys) - PICTURE_MARGIN));
  const area = { x, y, width: Math.min(box.viewport[0], Math.ceil(Math.max(...xs) + PICTURE_MARGIN)) - x, height: Math.min(box.viewport[1], Math.ceil(Math.max(...ys) + PICTURE_MARGIN)) - y };
  const pictures = await thumbPictures(page, part, area);
  if (typeof pictures === "string") return pictures;
  const { shown, hidden, scale } = pictures;
  const painted = changed(shown, hidden, PAINTED);
  if (!painted.includes(1)) return `${refused}. De knop tekent hier niets: verborgen of niet verborgen, de schuif ziet er hetzelfde uit`;
  // Where the thumb draws anything at all, also the faint end of its edge.
  const drawn = changed(shown, hidden, CHANGE);
  let [left, top, right, bottom] = [shown.width, shown.height, -1, -1];
  for (let index = 0; index < drawn.length; index++) {
    if (!drawn[index]) continue;
    const [column, row] = [index % shown.width, Math.floor(index / shown.width)];
    [left, top, right, bottom] = [Math.min(left, column), Math.min(top, row), Math.max(right, column), Math.max(bottom, row)];
  }
  const room = Math.ceil(SOFT_MARGIN * scale);
  const inThumb = ([column, row]: [number, number], margin: number): boolean => column >= left - margin && column <= right + margin && row >= top - margin && row <= bottom + margin;
  const placed = points.map(([px, py]): [number, number] => [Math.round((px - area.x) * scale), Math.round((py - area.y) * scale)]);
  const inside = placed.findIndex((point) => inThumb(point, 0));
  const outside = placed.findIndex((point) => !inThumb(point, room));
  if (inside === -1 || outside === -1 || inside === outside) return `${refused}. Bij een knop zonder harde rand leg je het ene punt in de knop en het andere buiten de knop`;
  const [from, to] = [placed[inside]!, placed[outside]!];
  const length = Math.max(Math.abs(to[0] - from[0]), Math.abs(to[1] - from[1]));
  const along = Array.from({ length: length + 1 }, (_value, index): [number, number] => [Math.round(from[0] + ((to[0] - from[0]) * index) / length), Math.round(from[1] + ((to[1] - from[1]) * index) / length)]);
  const colours = along.map((point) => pixel(shown, ...point));
  if (!oneWay(colours)) return refused;
  // Outside the thumb every pixel up to the point has the colour of the point: also a change too slow to see between neighbours counts.
  const outsideColour = colours.at(-1)!;
  const outsideThumb = along.some((point, index) => !inThumb(point, room) && step(colours[index]!, outsideColour) > CHANGE);
  if (outsideThumb) return `${refused}. De kleur verandert ook buiten de knop, zoals op een baan die geleidelijk van kleur verandert: dat is geen rand van de knop`;
  const [middleX, middleY] = [Math.round((left + right) / 2), Math.round((top + bottom) / 2)];
  // The middle of a ring is not the thumb.
  if (!painted[middleY * shown.width + middleX]) return `${refused}. In het midden van de knop tekent hij niets, zoals bij een ring: meet de rand van de ring`;
  return { centre: pixel(shown, middleX, middleY), outside: outsideColour };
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
  const own = frame.parentFrame() ? await tab.context().newCDPSession(frame).catch(() => null) : null; // empty: a frame in the process of the page has no session of its own, and is asked through the tab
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
    // Without a hard step the points can still lie on the two sides of the soft edge of a thumb (#819); only in the tab itself.
    const line = lineBetween(first, centres[0]!, centres[1]!);
    const soft = (met === NO_BOUNDARY || (met === WIDE && !plateau(line, Math.ceil(scale / 2)))) && !frame.parentFrame() && oneWay(line) ? await softEdge(page, path, inTab as [[number, number], [number, number]], met) : null;
    if (typeof met === "string") refused = typeof soft === "string" ? soft : soft ? null : met;
    const marked = PNG.sync.read(PNG.sync.write(first));
    drawMarks(
      marked,
      centres.map(([x, y], index) => ({ label: String(index + 1), box: { x: x - Math.ceil(POINT_AREA / 2) - 2, y: y - Math.ceil(POINT_AREA / 2) - 2, width: POINT_AREA + 6, height: POINT_AREA + 6 }, colour: [230, 0, 126] as [number, number, number], frame: 2 })),
    );
    await writeFile(picture, PNG.sync.write(marked));
    if (refused) return { points: readings, ratio: null, refused };
    if (soft && typeof soft !== "string") return { points: [readings[0]!, readings[1]!], ratio: floorRatio(contrastRatio(soft.centre, soft.outside)), foreground: hex(soft.centre), background: hex(soft.outside), gradient: true, softEdge: true };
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
