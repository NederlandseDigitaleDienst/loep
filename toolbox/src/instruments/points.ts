import type { Frame, Page } from "playwright";
import { writeFile } from "node:fs/promises";
import { PNG } from "pngjs";
import { tabPoint } from "../browser/frame.ts";
import { contrastRatio, floorRatio, type Rgb } from "../lib/contrast.ts";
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
 */

/** How many pixels of the picture make one CSS pixel. */
export const POINT_SCALE = 8;
/** The side of the square that is read at each point, in pixels of the picture: a little more than half a CSS pixel. */
export const POINT_AREA = 5;
/** The two points are the two sides of one boundary: at most this far apart, in CSS pixels, across and down. */
export const MAX_POINT_DISTANCE = 48;
/** Room around the points in the picture that is kept, in CSS pixels. */
const PICTURE_MARGIN = 12;
/** The time between the two pictures that show whether what is read stands still. */
const STILL_MS = 150;

export interface PointReading {
  /** The point as given: CSS pixels in the picture that `crop <ref>` makes of the element. */
  at: [number, number];
  /** The colour of every pixel of the square around the point; null when they are not all the same. */
  colour: string | null;
  /** What the browser has at the point: the element, something in it, or what it stands on. */
  on: string;
}

export type PointsAnswer =
  | { points: [PointReading, PointReading]; ratio: number; foreground: string; background: string }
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

/** The colour of a square of pixels when every pixel has it; null when one differs. */
export function oneColour(image: PNG, x: number, y: number, side = POINT_AREA): Rgb | null {
  const half = Math.floor(side / 2);
  let found: Rgb | null = null;
  for (let row = y - half; row <= y + half; row++) {
    for (let column = x - half; column <= x + half; column++) {
      if (row < 0 || column < 0 || row >= image.height || column >= image.width) return null;
      const offset = (row * image.width + column) * 4;
      const colour: Rgb = [image.data[offset]!, image.data[offset + 1]!, image.data[offset + 2]!];
      if (!found) found = colour;
      else if (colour.some((value, index) => value !== found![index])) return null;
    }
  }
  return found;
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
 * Where the points lie, and what is there. The picture that `crop <ref>` makes starts a margin
 * of 16 CSS pixels before the element, not before the edge of the page. A point must lie in the
 * window, because what is outside it is not drawn as it is now.
 */
async function place(page: Page, path: string[], points: [number, number][]): Promise<Placed[] | string> {
  return page.evaluate(
    ([chain, given]) => {
      const library = (window as unknown as { __loep: { resolve: (chain: string[]) => Element | null } }).__loep;
      const element = library.resolve(chain);
      if (!element) return "het element is van de pagina verdwenen";
      const rect = element.getBoundingClientRect();
      if (rect.bottom > innerHeight || rect.top < 0 || rect.right > innerWidth || rect.left < 0) return "het element staat niet helemaal in het venster: scroll er eerst naartoe (scroll <ref>), want meten mag de toestand niet veranderen";
      const left = Math.max(0, Math.floor(rect.x - 16));
      const top = Math.max(0, Math.floor(rect.y - 16));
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
      for (const [x, y] of given as [number, number][]) {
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
    [path, points] as const,
  );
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
async function enlarged(tab: Page, clip: { x: number; y: number; width: number; height: number }): Promise<PNG> {
  const cdp = await tab.context().newCDPSession(tab);
  try {
    const [left, top] = await tab.evaluate(() => [window.scrollX, window.scrollY] as [number, number]);
    const { data } = await cdp.send("Page.captureScreenshot", { format: "png", clip: { ...clip, x: clip.x + left, y: clip.y + top, scale: POINT_SCALE } });
    return PNG.sync.read(Buffer.from(data, "base64"));
  } finally {
    await cdp.detach().catch(() => undefined);
  }
}

/**
 * The contrast between two points of an element, as it is drawn now. `tab` is the page in the tab;
 * `page` the document of the element, which is the same page or an embedded frame seen as a page.
 * Refuses, with the reason, when a point lies outside the window or on another element, when the
 * square around a point is not one colour, or when it changes while it is read.
 */
export async function pointsContrast(tab: Page, page: Page, path: string[], given: [[number, number], [number, number]], picture: string): Promise<PointsAnswer> {
  const placed = await place(page, path, given);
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
  const viewport = tab.viewportSize() ?? { width: 1280, height: 800 };
  const xs = inTab.map(([x]) => x);
  const ys = inTab.map(([, y]) => y);
  const clip = { x: Math.max(0, Math.floor(Math.min(...xs) - PICTURE_MARGIN)), y: Math.max(0, Math.floor(Math.min(...ys) - PICTURE_MARGIN)) };
  const size = { width: Math.min(viewport.width, Math.ceil(Math.max(...xs) + PICTURE_MARGIN)) - clip.x, height: Math.min(viewport.height, Math.ceil(Math.max(...ys) + PICTURE_MARGIN)) - clip.y };
  const area = { ...clip, ...size };
  const first = await enlarged(tab, area);
  await new Promise((resolve) => setTimeout(resolve, STILL_MS));
  const second = await enlarged(tab, area);
  // Pixels per CSS pixel of the tab, from the picture itself: a device scale above 1 makes it more.
  const scale = first.width / area.width;
  const readings: PointReading[] = [];
  const marks = [];
  let refused: string | null = null;
  for (const [index, point] of placed.entries()) {
    const x = Math.round((inTab[index]![0] - area.x) * scale);
    const y = Math.round((inTab[index]![1] - area.y) * scale);
    const now = oneColour(first, x, y);
    const later = oneColour(second, x, y);
    const still = now !== null && later !== null && now.every((value, channel) => value === later[channel]);
    readings.push({ at: given[index]!, colour: now && still ? hex(now) : null, on: point.on });
    const label = String(index + 1);
    marks.push({ label, box: { x: x - Math.ceil(POINT_AREA / 2) - 2, y: y - Math.ceil(POINT_AREA / 2) - 2, width: POINT_AREA + 6, height: POINT_AREA + 6 }, colour: [230, 0, 126] as [number, number, number], frame: 2 });
    if (refused) continue;
    if (!point.belongs) refused = `punt ${label} ligt op een ander element (${point.on || "niets"}), niet op het element of wat eromheen ligt`;
    else if (!now) refused = `rond punt ${label} is het vlak geen één kleur (een rand die vervloeit, een verloop of een afbeelding): kies een plek midden in een vlak, en bij een dunne lijn midden op de lijn`;
    else if (!still) refused = `de kleur bij punt ${label} verandert terwijl ze wordt gelezen`;
  }
  const marked = PNG.sync.read(PNG.sync.write(first));
  drawMarks(marked, marks);
  await writeFile(picture, PNG.sync.write(marked));
  if (refused) return { points: readings, ratio: null, refused };
  const [one, two] = readings as [PointReading, PointReading];
  const rgb = (value: string): Rgb => [1, 3, 5].map((start) => parseInt(value.slice(start, start + 2), 16)) as Rgb;
  return { points: [one, two], ratio: floorRatio(contrastRatio(rgb(one.colour!), rgb(two.colour!))), foreground: one.colour!, background: two.colour! };
}
