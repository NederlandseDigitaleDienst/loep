import type { Page } from "playwright";
import { PNG } from "pngjs";
import type { Region } from "../lib/contrast.ts";
import { DISTINCT_RATIO, ratiosOf, sideColours, VISIONS, type SideColours, type Vision, type VisionRatios } from "./distinct.ts";

/**
 * Repeated parts of a page that differ only in colour (WCAG 1.4.1): list items, result rows, cards
 * and the icons in them that are the same in everything a page can say besides colour.
 *
 * Siblings with the same tag and the same first class form a group: the items of a list, the rows
 * of a table, the cards of a grid. Two items of a group are compared on what can carry meaning
 * besides colour: the text, the name, the aria attributes and role, the state of the item (aria
 * states and classes such as `--active`), the images by their shape (the geometry of an SVG,
 * inline or loaded, also as a background or mask image of the element or of `::before` and
 * `::after`), a character drawn by CSS, and the size. A picture whose geometry cannot be read (a
 * raster image, an SVG of another origin) is compared by its silhouette in the screenshot. The
 * icon-like parts inside the items (img, svg, role=img, i, and small empty blocks such as a
 * coloured dot or a masked icon) are compared the same way with the part at the same place in the
 * other items. Where all of that is equal and the colours differ, the two are pictured as
 * everybody sees them and in the four kinds of colour vision deficiency Chromium can imitate, and
 * the ratio between their colours is read from the pixels, as `loep distinct` does. When the ink,
 * background and edge are alike (a two-colour icon whose outline both share), the colours are read
 * where the two pictures differ, pixel by pixel.
 *
 * Every such pair is reported, whatever the ratio: items of a list that differ only in colour
 * mostly carry a meaning the visitor has to decode (which bin, which status), and the Understanding
 * of WCAG 1.4.1 asks a second cue for that at any ratio. `below` says whether the pair is under 3 to
 * 1 as everybody sees them; at 3 to 1 or more the two also differ in lightness, which is enough only
 * to set one element apart from its peers (a chosen item). The other kinds of vision are information.
 *
 * What keeps false leads out: items that differ in text or name are not compared further; an icon
 * the page marks as decorative (alt="", aria-hidden, role=presentation) is left out when the text of
 * its items differs, because the text then carries what the icon shows; colours that alternate
 * strictly from item to item (zebra rows) are decoration; an icon in an item with another state
 * (current, expanded, selected, active) takes its colour from that state; and two parts that are
 * painted the same, or whose silhouettes differ, are not a difference in colour only.
 */

/** At most this many groups of a page or state are pictured (those in the main content first), and this many colours of one group compared. */
export const MAX_GROUPS = 8;
export const MAX_COLOURS = 8;
/** Two painted colours closer than this (sum of the channel differences) are the same colour. */
const SAME_COLOUR = 12;
/**
 * A pixel more than this share of the way from the background to the ink of its own icon belongs to the drawing. The ink is
 * the colour furthest from the background; low enough that the other colours of a two-colour icon (a yellow lid inside a black
 * outline) are drawn too, and the soft edge of a thin line falls the same way in any colour.
 */
const DRAWN = 0.2;
/**
 * Two silhouettes are the same shape when the pixels only one of them draws are under this share of the smaller one. Measured
 * relative to its own ink, the same drawing gives the same pixels in any colour, also along the soft edge of a thin line;
 * widening by a pixel would hide the difference between an "i" and a "!" in a 16 pixel icon.
 */
const SAME_SHAPE = 0.02;
/** Only an icon is compared by its silhouette: a larger picture, such as a photo, is a picture of its own. */
const SILHOUETTE_MAX = 64;
/** A silhouette that fills more than this share of its box is a full picture, not a drawing on a background: two of them are two pictures. */
const FULL_PICTURE = 0.8;

export interface ColourOnlyUnit {
  /** Selector chain of the element, as `loep` refers to elements. */
  where: string;
  /** The text of the item it stands in, to find it back. */
  text: string;
}

/** One member of a group as it is painted: the colour that sets it apart from the others. */
export interface ColourOnlyMember extends ColourOnlyUnit {
  colour: string;
}

/**
 * A group of repeated parts that differ only in colour: every colour measured, and the closest pair.
 * The ratio is information: a meaning carried by colour alone fails 1.4.1 at any ratio.
 */
export interface ColourOnlyGroup {
  selector: string;
  kind: "item" | "part";
  /** Which colour differs most in the closest pair: the ink (letters or drawing), the background, or the edge. */
  by: "ink" | "background" | "edge";
  /** Each colour of the group once, with a member that has it. */
  members: ColourOnlyMember[];
  /** The texts of the two members closest in colour as everybody sees them, and their ratio, rounded down. */
  closest: [string, string];
  ratio: number;
  /** The lowest ratio of any pair in any kind of vision. */
  lowest: { vision: Vision; ratio: number };
  /** Whether a pair is under 3 to 1 as everybody sees them. Information: a meaning carried by colour needs a second cue at any ratio. */
  below: boolean;
  /** How many pairs of the measured members differ only in colour. */
  pairs: number;
  /** How many parts of the group look the same except for colour, and how many colours they have; more than MAX_COLOURS are not all measured. */
  inGroup: number;
  coloursInGroup: number;
}

export interface ColourOnlyPair {
  /** A readable selector of the group: the container, the item and for a part the path inside the item. */
  selector: string;
  /** Whether whole items are compared, or a part (an icon) at the same place in two items. */
  kind: "item" | "part";
  first: ColourOnlyUnit & { colour: string };
  second: ColourOnlyUnit & { colour: string };
  /** Which colour differs most: the ink (letters or drawing), the background, or the edge. */
  by: "ink" | "background" | "edge";
  /** The contrast ratio between the two colours as everybody sees them, rounded down. */
  ratio: number;
  /** The kind of vision in which the two are closest. */
  lowest: { vision: Vision; ratio: number };
  /** Whether the two are under 3 to 1 as everybody sees them. At 3 to 1 or more they also differ in lightness, which sets a chosen element apart from its peers but carries no meaning. */
  below: boolean;
  /** How many parts of the group look the same except for colour, and how many colours they have. */
  inGroup: number;
  coloursInGroup: number;
}

export interface ColourOnlyReport {
  /** Groups of repeated items (and parts in them) of at least two that were compared. */
  groupsCompared: number;
  /** Groups whose members were the same besides colour and whose colours were measured. */
  groupsMeasured: number;
  groups: ColourOnlyGroup[];
  /**
   * Groups left out. On purpose: decorative icons next to differing text, strictly alternating colours. Gaps in the
   * measurement: members not in view together or covered by something fixed or sticky (`notInView`), over the limit of groups
   * (`overLimit`), and groups of icon-sized pictures in different files whose shape could not be compared and that gave no
   * row (`unshaped`). Information only: groups of different pictures larger than an icon or filling their box, such as photos
   * and avatars, that gave no row (`photos`); a missing text alternative for them belongs to 1.1.1.
   */
  skipped: { decorative: number; alternating: number; notInView: number; overLimit: number; unshaped: number; photos: number };
  /** The groups counted in `unshaped` (a gap: look at them on the screenshot) and in `photos` (information: pictures larger than an icon or filling their box). */
  unshapedGroups?: string[];
  photoGroups?: string[];
  /** Why the page could not be read, when it could not. */
  failedNl?: string;
}

/** The measurement, or what stopped it: a page that cannot be read does not stop the rest of the sweep. */
export async function colourOnlyOrReason(page: Page): Promise<ColourOnlyReport> {
  try {
    return await colourOnly(page);
  } catch (error) {
    return { groupsCompared: 0, groupsMeasured: 0, groups: [], skipped: { decorative: 0, alternating: 0, notInView: 0, overLimit: 0, unshaped: 0, photos: 0 }, failedNl: (error as Error).message.split("\n")[0]! };
  }
}

interface Candidate {
  selector: string;
  kind: "item" | "part";
  inGroup: number;
  coloursInGroup: number;
  /** One unit per colour key, in the order of the page, with the item it stands in. `raster`: the addresses of its pictures whose geometry could not be read, compared by the shape they paint. */
  units: (ColourOnlyUnit & { path: string[]; itemPath: string[]; raster: string })[];
}

interface Found {
  groupsCompared: number;
  candidates: Candidate[];
  skipped: { decorative: number; alternating: number; overLimit: number };
}

/** Whether colours alternate strictly with the place in the group, as zebra stripes do: decoration, not meaning. */
export function alternates(keys: string[]): boolean {
  if (keys.length < 3 || new Set(keys).size !== 2) return false;
  return keys.every((key, index) => key === keys[index % 2]) && keys[0] !== keys[1];
}

const hexToRgb = (colour: string): [number, number, number] => [1, 3, 5].map((at) => parseInt(colour.slice(at, at + 2), 16)) as [number, number, number];
const apart = (first: string | null, second: string | null): number => {
  if (first === null || second === null) return 0;
  const [a, b] = [hexToRgb(first), hexToRgb(second)];
  return Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
};

/** Which pixels of a box are drawn: those more than half the way from the background to the ink of this icon. */
export function silhouetteOf(image: PNG, box: Region, colours: Pick<SideColours, "ink" | "background">): { width: number; height: number; drawn: Uint8Array } {
  const [r, g, b] = colours.background ? hexToRgb(colours.background) : [255, 255, 255];
  const reach = colours.ink && colours.background ? apart(colours.ink, colours.background) : 0;
  const width = Math.max(0, Math.min(box.width, image.width - box.x));
  const height = Math.max(0, Math.min(box.height, image.height - box.y));
  const drawn = new Uint8Array(width * height);
  if (reach === 0) return { width, height, drawn };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = ((box.y + y) * image.width + box.x + x) * 4;
      drawn[y * width + x] = Math.abs(image.data[at]! - r) + Math.abs(image.data[at + 1]! - g) + Math.abs(image.data[at + 2]! - b) > DRAWN * reach ? 1 : 0;
    }
  }
  return { width, height, drawn };
}

type Silhouette = ReturnType<typeof silhouetteOf>;
const drawnCount = (shape: Silhouette): number => shape.drawn.reduce((sum, value) => sum + value, 0);
/** Whether a silhouette draws anything against its own background: a picture in one flat colour does not. */
export function hasDrawing(shape: Silhouette): boolean {
  return drawnCount(shape) > 0;
}

/** Whether a silhouette fills its box: a photo or a full picture, not an icon on a background. */
export function fillsBox(shape: Silhouette): boolean {
  return shape.width * shape.height > 0 && drawnCount(shape) / (shape.width * shape.height) > FULL_PICTURE;
}

/**
 * Whether two silhouettes have the same shape: the pixels only one of them draws are a small share of the smaller of
 * the two. A picture that draws nothing against its own background (one flat colour) has no shape to compare.
 */
export function sameSilhouette(first: Silhouette, second: Silhouette): boolean {
  const width = Math.min(first.width, second.width);
  const height = Math.min(first.height, second.height);
  let either = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) either += first.drawn[y * first.width + x]! ^ second.drawn[y * second.width + x]!;
  const smaller = Math.min(drawnCount(first), drawnCount(second));
  return smaller > 0 && either / smaller < SAME_SHAPE;
}

/** Two parts this many pixels apart in colour, at the same place in their boxes, count as a difference in the drawing. */
const DIFFERING_SHARE = 0.05;
/** A pixel this close to the line between background and ink is a blend of the two, the soft edge of the drawing. */
const BLEND = 24;
/** A pixel at least this far along that line counts as ink itself. */
const SOLID_INK = 0.85;

/**
 * Whether a pixel is solidly part of a drawing: drawn (DRAWN of the way from background to ink), and not a blend of ink
 * and background on the soft edge of a line. A second colour of the drawing (a yellow lid in a black outline) lies off
 * that line and counts.
 */
function solid(pixel: [number, number, number], colours: Pick<SideColours, "ink" | "background">): boolean {
  if (!colours.ink || !colours.background) return false;
  const ink = hexToRgb(colours.ink);
  const background = hexToRgb(colours.background);
  const reach = apart(colours.ink, colours.background);
  const distance = Math.abs(pixel[0] - background[0]) + Math.abs(pixel[1] - background[1]) + Math.abs(pixel[2] - background[2]);
  if (reach === 0 || distance <= DRAWN * reach) return false;
  const line = [0, 1, 2].map((channel) => ink[channel]! - background[channel]!);
  const along = [0, 1, 2].reduce((sum, channel) => sum + (pixel[channel]! - background[channel]!) * line[channel]!, 0) / line.reduce((sum, value) => sum + value * value, 0);
  if (along >= SOLID_INK) return true;
  const off = Math.hypot(...[0, 1, 2].map((channel) => pixel[channel]! - (background[channel]! + along * line[channel]!)));
  return off > BLEND;
}

/**
 * The colours in which two parts of the same shape differ: at the same place in their boxes, the pair of colours that
 * occurs most where both are solidly drawn and painted differently. What only one of them draws (a dot for something
 * unread) and the soft edges of lines do not count, and the second box may lie a pixel aside: of the nine positions the
 * one with the fewest differences counts. Null when they differ in fewer than DIFFERING_SHARE of their pixels.
 */
export function differingColours(image: PNG, first: Region, second: Region, firstColours: Pick<SideColours, "ink" | "background">, secondColours: Pick<SideColours, "ink" | "background">): [string, string] | null {
  const width = Math.min(first.width, second.width, image.width - first.x, image.width - second.x);
  const height = Math.min(first.height, second.height, image.height - first.y, image.height - second.y);
  if (width <= 0 || height <= 0) return null;
  const pixel = (x: number, y: number): [number, number, number] | null => {
    if (x < 0 || y < 0 || x >= image.width || y >= image.height) return null;
    const at = (y * image.width + x) * 4;
    return [image.data[at]!, image.data[at + 1]!, image.data[at + 2]!];
  };
  const hex = (colour: [number, number, number]): string => `#${colour.map((value) => value.toString(16).padStart(2, "0")).join("")}`;
  let best: { differing: number; counts: Map<string, number> } | null = null;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const counts = new Map<string, number>();
      let differing = 0;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const a = pixel(first.x + x, first.y + y);
          const b = pixel(second.x + x + dx, second.y + y + dy);
          if (!a || !b || !solid(a, firstColours) || !solid(b, secondColours)) continue;
          const [ha, hb] = [hex(a), hex(b)];
          if (apart(ha, hb) <= SAME_COLOUR) continue;
          differing++;
          counts.set(`${ha}${hb}`, (counts.get(`${ha}${hb}`) ?? 0) + 1);
        }
      }
      if (!best || differing < best.differing) best = { differing, counts };
    }
  }
  if (!best || best.differing < DIFFERING_SHARE * width * height) return null;
  const most = [...best.counts].reduce((top, entry) => (entry[1] > top[1] ? entry : top))[0];
  return [most.slice(0, 7), most.slice(7)];
}

/**
 * A pair of the same parts in different colours, as a row of the report, or null when the two are
 * painted the same. Whatever the ratio, the pair is reported; `below` says whether it is under 3 to 1 as everybody sees them.
 */
export function colourPair(candidate: Pick<Candidate, "selector" | "kind" | "inGroup" | "coloursInGroup">, first: ColourOnlyUnit, second: ColourOnlyUnit, visions: VisionRatios[]): ColourOnlyPair | null {
  const normal = visions.find((entry) => entry.vision === "normal");
  if (!normal) return null;
  const parts = ["ink", "background", "edge"] as const;
  // Painted the same as everybody sees them: there is no difference in colour to speak of.
  const differing = parts.filter((part) => apart(normal.first[part], normal.second[part]) > SAME_COLOUR);
  if (differing.length === 0) return null;
  const measured = visions.filter((entry): entry is VisionRatios & { ratio: number } => entry.ratio !== null);
  if (measured.length === 0 || normal.ratio === null) return null;
  const lowest = measured.reduce((low, entry) => (entry.ratio < low.ratio ? entry : low));
  // The part that differs most names the two colours: the ratio of the pair is the largest of the three.
  const by = differing.reduce((best, part) => ((normal[part] ?? 0) > (normal[best] ?? 0) ? part : best));
  return {
    selector: candidate.selector,
    kind: candidate.kind,
    first: { ...first, colour: normal.first[by]! },
    second: { ...second, colour: normal.second[by]! },
    by,
    ratio: normal.ratio,
    lowest: { vision: lowest.vision, ratio: lowest.ratio },
    below: normal.ratio < DISTINCT_RATIO,
    inGroup: candidate.inGroup,
    coloursInGroup: candidate.coloursInGroup,
  };
}

/** The groups on the page whose members are the same in everything but colour. Runs in the page. */
async function findCandidates(page: Page, limits: { groups: number; colours: number }): Promise<Found> {
  return page.evaluate(async ({ maxGroups, maxColours }) => {
    const library = (window as unknown as { __loep: { describe: (element: Element) => { path: string[] }; isVisible: (element: Element) => boolean; deepQueryAll: (selector: string) => HTMLElement[] } }).__loep;
    const ID_REFERENCES = new Set(["aria-controls", "aria-labelledby", "aria-describedby", "aria-owns", "aria-activedescendant", "aria-details", "aria-errormessage", "aria-flowto"]);
    const STATE_ATTRIBUTES = ["aria-current", "aria-expanded", "aria-selected", "aria-pressed", "aria-checked", "aria-disabled", "aria-invalid", "open", "disabled", "checked"];
    const STATE_CLASS = /active|current|selected|open|expanded|checked|disabled|^is-|^has-/i;
    const GEOMETRY = ["d", "x", "y", "x1", "y1", "x2", "y2", "cx", "cy", "r", "rx", "ry", "width", "height", "points", "transform", "viewBox", "href", "xlink:href", "font-size", "text-anchor"];
    const ICON = "img,svg,[role=img],i";
    const clean = (text: string | null | undefined): string => (text ?? "").replace(/\s+/g, " ").trim();
    const textOf = (element: Element): string => clean((element as HTMLElement).innerText ?? element.textContent);
    const firstClass = (element: Element): string => (element.classList[0] ? `.${element.classList[0]}` : "");
    const step = (element: Element): string => `${element.localName}${firstClass(element)}`;
    const readable = (element: Element): string => {
      const id = element.id && /^[a-z][\w-]*$/i.test(element.id) ? `#${element.id}` : "";
      return `${element.localName}${id || [...element.classList].slice(0, 2).map((name) => `.${name}`).join("")}`;
    };
    // The shape of an SVG without its colours: its elements and their geometry.
    const geometry = (root: Element): string =>
      [root, ...root.querySelectorAll("*")]
        .filter((node) => !["title", "desc", "style", "defs", "metadata", "lineargradient", "radialgradient", "stop"].includes(node.localName.toLowerCase()))
        .map((node) => `${node.localName}(${GEOMETRY.map((name) => node.getAttribute(name)).filter((value) => value !== null).join(",")})${node.children.length === 0 ? clean(node.textContent) : ""}`)
        .join(";");
    // A picture whose geometry cannot be read is "raster": its shape is compared later, from the screenshot.
    const shapes = new Map<string, Promise<string>>();
    const shapeOfAddress = (address: string): Promise<string> => {
      if (!shapes.has(address)) {
        const svg = /\.svg(\?|#|$)/i.test(address) || address.startsWith("data:image/svg+xml");
        shapes.set(
          address,
          !svg
            ? Promise.resolve(`raster:${address}`)
            : fetch(address, { signal: AbortSignal.timeout(3000) })
                .then((response) => (response.ok ? response.text() : Promise.reject(new Error(String(response.status)))))
                .then((source) => {
                  const parsed = new DOMParser().parseFromString(source, "image/svg+xml").documentElement;
                  return parsed && parsed.localName === "svg" ? `svg:${geometry(parsed)}` : `raster:${address}`;
                })
                // Unreadable, of another origin or too slow: compared by its silhouette.
                .catch(() => `raster:${address}`),
        );
      }
      return shapes.get(address)!;
    };
    // The addresses of the pictures a style paints: background and mask, also the prefixed mask.
    const urlsOf = (style: CSSStyleDeclaration): string[] =>
      [style.backgroundImage, style.maskImage, style.getPropertyValue("-webkit-mask-image")].flatMap((value) => [...(value ?? "").matchAll(/url\(["']?([^"')]+)["']?\)/g)].map((match) => new URL(match[1]!, document.baseURI).href));
    const nameOf = (element: Element): string => {
      const labelledBy = (element.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean).map((id) => textOf(document.getElementById(id) ?? document.createElement("i"))).join(" ");
      return clean(element.getAttribute("aria-label") || labelledBy || element.getAttribute("alt") || element.getAttribute("title") || element.querySelector(":scope > title")?.textContent || "");
    };
    const decorative = (element: Element): boolean => element.getAttribute("alt") === "" || element.closest('[aria-hidden="true"]') !== null || ["presentation", "none"].includes(element.getAttribute("role") ?? "");
    // What ::before and ::after draw: a character in a font, or an empty box with a background or mask.
    const glyph = (element: Element): string =>
      ["::before", "::after"]
        .map((pseudo) => {
          const style = getComputedStyle(element, pseudo);
          if (["none", "normal"].includes(style.content)) return "";
          const empty = ['""', "''"].includes(style.content);
          const painted = urlsOf(style).length > 0 || style.backgroundColor !== "rgba(0, 0, 0, 0)";
          if (empty && !painted) return "";
          return `${empty ? "" : style.content}/${empty ? "" : style.fontFamily}/${Math.round(Number.parseFloat(style.width) || 0)}x${Math.round(Number.parseFloat(style.height) || 0)}`;
        })
        .join("|");
    const colours = (element: Element): string => {
      const style = getComputedStyle(element);
      const pseudos = ["::before", "::after"].map((pseudo) => getComputedStyle(element, pseudo)).flatMap((own) => [own.color, own.backgroundColor]);
      return [style.color, style.backgroundColor, style.borderTopColor, style.borderLeftColor, style.fill, style.stroke, style.outlineColor, ...pseudos].join(",");
    };
    // The state of an item and of what lies between it and a part: an icon takes its colour from the state of its item.
    const stateOf = (element: Element, item: Element): string[] => {
      const found: string[] = [];
      for (let node: Element | null = element; node; node = node.parentElement) {
        for (const name of STATE_ATTRIBUTES) if (node.hasAttribute(name)) found.push(`${name}=${node.getAttribute(name)}`);
        for (const name of node.classList) if (STATE_CLASS.test(name)) found.push(`.${name}`);
        if (node === item) break;
      }
      return found.sort();
    };
    const units = new Map<Element, string>();
    // What the page can say besides colour, for an element and what is inside it. Notes whether a picture in it is compared by silhouette.
    const signature = async (element: Element, item: Element): Promise<string> => {
      const style = getComputedStyle(element);
      const inside = [element, ...element.querySelectorAll("*")].slice(0, 40);
      const aria = inside.flatMap((node) => [...node.attributes].filter((attribute) => (attribute.name.startsWith("aria-") && !ID_REFERENCES.has(attribute.name)) || attribute.name === "role").map((attribute) => `${attribute.name}=${attribute.value}`)).sort();
      const pictures = (
        await Promise.all(
          inside.map(async (node) => {
            const own: Promise<string>[] = [];
            if (node.localName === "img") own.push(shapeOfAddress((node as HTMLImageElement).currentSrc || (node as HTMLImageElement).src));
            if (node.localName === "svg" && !node.parentElement?.closest("svg")) own.push(Promise.resolve(`inline:${geometry(node)}`));
            for (const style of [getComputedStyle(node), getComputedStyle(node, "::before"), getComputedStyle(node, "::after")]) for (const address of urlsOf(style)) own.push(shapeOfAddress(address));
            return Promise.all(own);
          }),
        )
      ).flat();
      // Which pictures are compared by their silhouette: the same file is the same shape; another file only when it paints the same.
      units.set(element, pictures.filter((shape) => shape.startsWith("raster:")).join(" "));
      const rect = element.getBoundingClientRect();
      return JSON.stringify([
        textOf(element),
        nameOf(element),
        aria,
        stateOf(element, item),
        pictures.map((shape) => (shape.startsWith("raster:") ? "raster" : shape)),
        inside.map(glyph).filter((value) => value.replace(/\|/g, "")).join(";"),
        [style.textDecorationLine, Number(style.fontWeight) >= 600, style.fontStyle, style.fontSize, style.borderTopStyle, style.borderTopWidth, style.borderRadius, style.boxShadow === "none" ? "" : "shadow"],
        `${Math.round(rect.width)}x${Math.round(rect.height)}`,
      ]);
    };
    // The key of what is painted: the computed colours of the element and of what is inside it, and the pictures it shows.
    const colourKey = (element: Element): string =>
      [element, ...element.querySelectorAll("*")]
        .slice(0, 40)
        .map((node) => `${colours(node)}|${node.localName === "img" ? (node as HTMLImageElement).currentSrc : ""}|${urlsOf(getComputedStyle(node)).join(" ")}|${["::before", "::after"].map((pseudo) => urlsOf(getComputedStyle(node, pseudo)).join(" ")).join("|")}`)
        .join(";");
    // An icon-like part: a picture, a drawing, an icon font, or a small empty block such as a coloured dot or a masked icon.
    const iconLike = (element: Element): boolean => {
      if (!library.isVisible(element)) return false;
      if (element.matches(ICON)) return true;
      const rect = element.getBoundingClientRect();
      if (element.children.length > 0 || textOf(element) !== "" || rect.width > 64 || rect.height > 64) return false;
      const style = getComputedStyle(element);
      return glyph(element) !== "|" || style.backgroundColor !== "rgba(0, 0, 0, 0)" || urlsOf(style).length > 0;
    };
    const relative = (part: Element, item: Element): string => {
      const steps: string[] = [];
      for (let node: Element | null = part; node && node !== item; node = node.parentElement) steps.unshift(step(node));
      return steps.join(" > ");
    };
    const depthOf = (element: Element): number => {
      let depth = 0;
      for (let node = element.parentElement; node; node = node.parentElement) depth++;
      return depth;
    };

    const groups: { container: Element; items: Element[] }[] = [];
    for (const container of library.deepQueryAll("*")) {
      if (container.children.length < 2 || ["head", "script", "style", "svg", "select", "datalist", "template"].includes(container.localName) || container.closest("svg")) continue;
      const byKey = new Map<string, Element[]>();
      for (const child of container.children) {
        if (["script", "style", "template", "br"].includes(child.localName) || !library.isVisible(child)) continue;
        const key = step(child);
        byKey.set(key, [...(byKey.get(key) ?? []), child]);
      }
      for (const items of byKey.values()) if (items.length >= 2) groups.push({ container, items: items.slice(0, 60) });
    }

    type Found = { order: number; depth: number; inMain: boolean; elements: Element[]; candidate: Candidate };
    type Candidate = { selector: string; kind: "item" | "part"; inGroup: number; coloursInGroup: number; units: { path: string[]; itemPath: string[]; where: string; text: string; raster: string }[] };
    const found: Found[] = [];
    const skipped = { decorative: 0, alternating: 0, overLimit: 0 };
    let groupsCompared = 0;
    // The same test as `alternates` outside the page, which the page cannot import.
    const alternatesInPage = (keys: string[]): boolean => keys.length >= 3 && new Set(keys).size === 2 && keys.every((key, index) => key === keys[index % 2]);
    const consider = async (container: Element, selector: string, kind: "item" | "part", members: { element: Element; item: Element }[]): Promise<void> => {
      if (members.length < 2) return;
      groupsCompared++;
      // First what is cheap to read: most items differ in text or name, and are not looked at further.
      const rough = new Map<string, { element: Element; item: Element }[]>();
      for (const unit of members) {
        const rect = unit.element.getBoundingClientRect();
        const key = `${textOf(unit.element)}|${nameOf(unit.element)}|${Math.round(rect.width)}x${Math.round(rect.height)}`;
        rough.set(key, [...(rough.get(key) ?? []), unit]);
      }
      const buckets = new Map<string, { element: Element; item: Element }[]>();
      for (const same of rough.values()) {
        if (same.length < 2) continue;
        const signatures = await Promise.all(same.map((unit) => signature(unit.element, unit.item)));
        same.forEach((unit, index) => buckets.set(signatures[index]!, [...(buckets.get(signatures[index]!) ?? []), unit]));
      }
      for (const bucket of buckets.values()) {
        if (bucket.length < 2) continue;
        const keys = bucket.map((unit) => colourKey(unit.element));
        const distinct = [...new Set(keys)];
        if (distinct.length < 2) continue;
        if (alternatesInPage(keys)) {
          skipped.alternating++;
          continue;
        }
        // A part the page marks as decorative, in items whose text differs: the text carries what the part shows.
        if (kind === "part" && bucket.every((unit) => decorative(unit.element)) && new Set(bucket.map((unit) => textOf(unit.item))).size > 1) {
          skipped.decorative++;
          continue;
        }
        const representatives = distinct.slice(0, maxColours).map((key) => bucket[keys.indexOf(key)]!);
        found.push({
          order: found.length,
          depth: depthOf(container),
          inMain: container.closest("main,[role=main]") !== null,
          elements: representatives.map((unit) => unit.element),
          candidate: { selector, kind, inGroup: bucket.length, coloursInGroup: distinct.length, units: representatives.map((unit) => ({ path: library.describe(unit.element).path, itemPath: library.describe(unit.item).path, where: library.describe(unit.element).path.join(" >>> "), text: textOf(unit.item).slice(0, 80), raster: units.get(unit.element) ?? "" })) },
        });
      }
    };

    for (const { container, items } of groups) {
      const base = `${readable(container)} > ${step(items[0]!)}`;
      await consider(container, base, "item", items.map((item) => ({ element: item, item })));
      // Parts at the same place in the items: the icons of a result list, the dots of a status column.
      const parts = new Map<string, { element: Element; item: Element }[]>();
      for (const item of items) {
        // A large block is a section of the page, not an item of a list: its icons are compared in the smaller groups inside it.
        const inside = item.querySelectorAll("*");
        if (inside.length > 200) continue;
        const own = [...inside].filter((node) => iconLike(node) && !node.parentElement?.closest("svg")).slice(0, 6);
        for (const part of own) {
          const key = relative(part, item);
          if (!parts.get(key)?.some((entry) => entry.item === item)) parts.set(key, [...(parts.get(key) ?? []), { element: part, item }]);
        }
      }
      for (const [key, members] of parts) await consider(container, `${base} > ${key}`, "part", members);
    }
    // The deepest group that holds an element measures it: the same icons seen from a group further out are not measured twice.
    const measured = new Set<Element>();
    const kept = [...found]
      .sort((a, b) => b.depth - a.depth || a.order - b.order)
      .filter((entry) => {
        if (entry.elements.every((element) => measured.has(element))) return false;
        for (const element of entry.elements) measured.add(element);
        return true;
      })
      // The main content first, in the order of the page: a header or menu does not use up the limit.
      .sort((a, b) => Number(b.inMain) - Number(a.inMain) || a.order - b.order);
    skipped.overLimit = Math.max(0, kept.length - maxGroups);
    return { groupsCompared, candidates: kept.slice(0, maxGroups).map((entry) => entry.candidate), skipped };
  }, { maxGroups: limits.groups, maxColours: limits.colours });
}

/**
 * Repeated items and icons of the page as it is now that differ only in colour, with the ratio
 * between their colours in each kind of vision. The page is scrolled to each group and back.
 */
export async function colourOnly(page: Page): Promise<ColourOnlyReport> {
  const found = await findCandidates(page, { groups: MAX_GROUPS, colours: MAX_COLOURS });
  const report: ColourOnlyReport = { groupsCompared: found.groupsCompared, groupsMeasured: 0, groups: [], skipped: { ...found.skipped, notInView: 0, unshaped: 0, photos: 0 } };
  if (found.candidates.length === 0) return report;
  const scroll = await page.evaluate(() => [window.scrollX, window.scrollY] as [number, number]);
  const emulation = await page
    .context()
    .newCDPSession(page)
    .catch(() => null);
  try {
    for (const candidate of found.candidates) {
      // The group is brought to the middle of the window. A member outside it, or under something that is not part of its
      // own item, is left out: a sticky header covers, a link stretched over the card it stands in does not.
      const boxes = await page.evaluate(async (members) => {
        const library = (window as unknown as { __loep: { resolve: (chain: string[]) => HTMLElement | null } }).__loep;
        const elements = members.map((member) => ({ element: library.resolve(member.path), item: library.resolve(member.itemPath) }));
        const present = elements.flatMap((entry) => (entry.element ? [entry.element] : []));
        if (present.length === 0) return elements.map(() => null);
        const rects = present.map((element) => element.getBoundingClientRect());
        const top = Math.min(...rects.map((rect) => rect.top)) + window.scrollY;
        const bottom = Math.max(...rects.map((rect) => rect.bottom)) + window.scrollY;
        window.scrollTo({ left: window.scrollX, top: bottom - top < innerHeight ? (top + bottom) / 2 - innerHeight / 2 : top - innerHeight / 4, behavior: "instant" });
        // A picture that is loaded but not yet decoded is painted empty: wait for it, two seconds at most.
        const pictures = present.flatMap((element) => [...(element.localName === "img" ? [element] : []), ...element.querySelectorAll("img")] as HTMLImageElement[]);
        await Promise.race([Promise.all(pictures.map((picture) => picture.decode().catch(() => undefined))), new Promise((resolve) => setTimeout(resolve, 2000))]);
        return elements.map(({ element, item }) => {
          if (!element) return null;
          const rect = element.getBoundingClientRect();
          const box = { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) };
          if (box.width <= 0 || box.height <= 0 || box.x < 0 || box.y < 0 || box.x + box.width > innerWidth || box.y + box.height > innerHeight) return null;
          const root = element.getRootNode() as Document | ShadowRoot;
          const stack = root.elementsFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
          // An icon with pointer-events: none is not hit itself: the element around it is.
          const at = stack.findIndex((hit) => hit === element || element.contains(hit) || hit.contains(element));
          if (at === -1) return null;
          return stack.slice(0, at).every((hit) => item?.contains(hit) || hit.contains(element)) ? box : null;
        });
      }, candidate.units.map((unit) => ({ path: unit.path, itemPath: unit.itemPath })));
      const shown = candidate.units.flatMap((unit, index) => (boxes[index] ? [{ unit: { where: unit.where, text: unit.text }, raster: unit.raster, box: boxes[index]! }] : []));
      if (shown.length < 2) {
        report.skipped.notInView++;
        continue;
      }
      report.groupsMeasured++;
      // Only the part of the window the group stands in is pictured.
      const size = page.viewportSize() ?? { width: 1280, height: 800 };
      const left = Math.max(0, Math.min(...shown.map((entry) => entry.box.x)) - 2);
      const top = Math.max(0, Math.min(...shown.map((entry) => entry.box.y)) - 2);
      const clip = { x: left, y: top, width: Math.min(size.width, Math.max(...shown.map((entry) => entry.box.x + entry.box.width)) + 2) - left, height: Math.min(size.height, Math.max(...shown.map((entry) => entry.box.y + entry.box.height)) + 2) - top };
      const inClip = shown.map((entry) => ({ ...entry.box, x: entry.box.x - left, y: entry.box.y - top }));
      const painted: { vision: Vision; sides: SideColours[]; image: PNG }[] = [];
      for (const vision of emulation ? VISIONS : (["normal"] as const)) {
        if (emulation) await emulation.send("Emulation.setEmulatedVisionDeficiency", { type: vision === "normal" ? "none" : vision });
        const image = PNG.sync.read(await page.screenshot({ animations: "disabled", scale: "css", clip }));
        painted.push({ vision, image, sides: inClip.map((box) => sideColours(image, box, box)) });
      }
      // A picture whose geometry could not be read is the same shape when it is the same file, or an icon that paints the same silhouette.
      const normal = painted[0]!;
      const silhouettes = shown.map((entry, index) => (entry.raster ? silhouetteOf(normal.image, inClip[index]!, normal.sides[index]!) : null));
      const sameShape = (first: number, second: number): "same" | "different" | "unshaped" | "photo" => {
        if (shown[first]!.raster === shown[second]!.raster) return "same";
        const [a, b] = [silhouettes[first]!, silhouettes[second]!];
        const box = shown[first]!.box;
        if (box.width > SILHOUETTE_MAX || box.height > SILHOUETTE_MAX) return "photo";
        // Two flat swatches of one size: the colour is all they show.
        if (!hasDrawing(a) && !hasDrawing(b)) return "same";
        if (fillsBox(a) && fillsBox(b)) return "photo";
        if (!hasDrawing(a) || !hasDrawing(b)) return "unshaped";
        return sameSilhouette(a, b) ? "same" : "different";
      };
      const seen = { unshaped: false, photo: false };
      const pairs: { first: number; second: number; pair: ColourOnlyPair }[] = [];
      for (let first = 0; first < shown.length; first++) {
        for (let second = first + 1; second < shown.length; second++) {
          const shape = sameShape(first, second);
          if (shape === "unshaped") seen.unshaped = true;
          if (shape === "photo") seen.photo = true;
          if (shape !== "same") continue;
          const visions = painted.map((entry) => ratiosOf(entry.vision, entry.sides[first]!, entry.sides[second]!));
          // The ink is the colour furthest from the background. In a two-colour icon that is often the outline both share,
          // and the colour that differs is the other one: read it where the two pictures differ, pixel by pixel.
          const inner = (): VisionRatios[] | null => {
            const found = painted.map((entry) => differingColours(entry.image, inClip[first]!, inClip[second]!, entry.sides[first]!, entry.sides[second]!));
            if (found[0] === null) return null;
            // In a kind of vision where the two are painted alike, they are one colour: a ratio of 1.
            return painted.map((entry, index) => {
              const [a, b] = found[index] ?? [entry.sides[first]!.ink, entry.sides[first]!.ink];
              return ratiosOf(entry.vision, { ...entry.sides[first]!, ink: a }, { ...entry.sides[second]!, ink: b });
            });
          };
          const pair = colourPair(candidate, shown[first]!.unit, shown[second]!.unit, visions) ?? (() => {
            const other = inner();
            return other ? colourPair(candidate, shown[first]!.unit, shown[second]!.unit, other) : null;
          })();
          if (pair) pairs.push({ first, second, pair });
        }
      }
      // A group that gave no row and had pictures whose shape could not be compared: a gap for icons, information for photos.
      if (pairs.length === 0) {
        if (seen.unshaped) {
          report.skipped.unshaped++;
          (report.unshapedGroups ??= []).push(candidate.selector);
        } else if (seen.photo) {
          report.skipped.photos++;
          (report.photoGroups ??= []).push(candidate.selector);
        }
        continue;
      }
      const closest = pairs.reduce((best, entry) => (entry.pair.ratio < best.pair.ratio ? entry : best));
      const lowest = pairs.reduce((best, entry) => (entry.pair.lowest.ratio < best.pair.lowest.ratio ? entry : best)).pair.lowest;
      const by = closest.pair.by;
      const involved = [...new Set(pairs.flatMap((entry) => [entry.first, entry.second]))].sort((a, b) => a - b);
      report.groups.push({
        selector: candidate.selector,
        kind: candidate.kind,
        by,
        members: involved.map((index) => ({ ...shown[index]!.unit, colour: normal.sides[index]![by] ?? "" })),
        closest: [closest.pair.first.text, closest.pair.second.text],
        ratio: closest.pair.ratio,
        lowest,
        below: pairs.some((entry) => entry.pair.below),
        pairs: pairs.length,
        inGroup: candidate.inGroup,
        coloursInGroup: candidate.coloursInGroup,
      });
    }
  } finally {
    if (emulation) {
      await emulation.send("Emulation.setEmulatedVisionDeficiency", { type: "none" }).catch(() => undefined);
      await emulation.detach().catch(() => undefined);
    }
    await page.evaluate(([x, y]) => window.scrollTo({ left: x!, top: y!, behavior: "instant" }), scroll).catch(() => undefined);
  }
  return report;
}
