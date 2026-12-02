import type { Page } from "playwright";
import { PNG } from "pngjs";
import { DISTINCT_RATIO, ratiosOf, sideColours, VISIONS, type SideColours, type Vision, type VisionRatios } from "./distinct.ts";

/**
 * Repeated parts of a page that differ only in colour (WCAG 1.4.1): list items, result rows, cards
 * and the icons in them that are the same in everything a page can say besides colour.
 *
 * Siblings with the same tag and the same first class form a group: the items of a list, the rows
 * of a table, the cards of a grid. Two items of a group are compared on what can carry meaning
 * besides colour: the text, the name, the aria attributes and role, the images by their shape
 * (the geometry of an SVG, inline or loaded, or else the address of a picture), a background
 * image, a character drawn by CSS, and the size. The icon-like parts inside the items (img, svg,
 * role=img, i, and small empty blocks such as a coloured dot) are compared the same way with the
 * part at the same place in the other items. Where all of that is equal and the colours differ,
 * the two are pictured as everybody sees them and in the four kinds of colour vision deficiency
 * Chromium can imitate, and the ratio between their colours is read from the pixels, as `loep
 * distinct` does. A pair below 3 to 1 in at least one kind of vision is reported.
 *
 * What keeps false leads out: items that differ in text or name are not compared further; an icon
 * the page marks as decorative (alt="", aria-hidden, role=presentation) is left out when the text of
 * its items differs, because the text then carries what the icon shows; colours that alternate
 * strictly from item to item (zebra rows) are decoration; and two parts that are painted the same
 * are not a difference.
 */

/** At most this many groups of a page or state are pictured, and this many colours of one group compared. */
export const MAX_GROUPS = 8;
export const MAX_COLOURS = 8;
/** Pairs reported per group: the closest in colour as everybody sees them. */
export const MAX_PAIRS_PER_GROUP = 10;
/** Two painted colours closer than this (sum of the channel differences) are the same colour. */
const SAME_COLOUR = 12;

export interface ColourOnlyUnit {
  /** Selector chain of the element, as `loep` refers to elements. */
  where: string;
  /** The text of the item it stands in, to find it back. */
  text: string;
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
  /** How many parts of the group look the same except for colour, and how many colours they have. */
  inGroup: number;
  coloursInGroup: number;
  /** How many pairs of the group are under 3 to 1; at most MAX_PAIRS_PER_GROUP of them are listed. */
  pairsBelowInGroup?: number;
}

export interface ColourOnlyReport {
  /** Groups of repeated items (and parts in them) of at least two that were compared. */
  groupsCompared: number;
  /** Groups whose members were the same besides colour and whose colours were measured. */
  groupsMeasured: number;
  pairs: ColourOnlyPair[];
  /** Groups left out, with the reason: decorative icons next to differing text, strictly alternating colours, not in view together, over the limit. */
  skipped: { decorative: number; alternating: number; notInView: number; overLimit: number };
  /** Why the page could not be read, when it could not. */
  failedNl?: string;
}

/** The measurement, or what stopped it: a page that cannot be read does not stop the rest of the sweep. */
export async function colourOnlyOrReason(page: Page): Promise<ColourOnlyReport> {
  try {
    return await colourOnly(page);
  } catch (error) {
    return { groupsCompared: 0, groupsMeasured: 0, pairs: [], skipped: { decorative: 0, alternating: 0, notInView: 0, overLimit: 0 }, failedNl: (error as Error).message.split("\n")[0]! };
  }
}

interface Candidate {
  selector: string;
  kind: "item" | "part";
  inGroup: number;
  coloursInGroup: number;
  /** One unit per colour key, in the order of the page. */
  units: (ColourOnlyUnit & { path: string[] })[];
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

/**
 * A pair of the same parts in different colours, as a row of the report, or null: when the two are
 * painted the same, or are 3 to 1 or more apart in every kind of vision.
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
  if (lowest.ratio >= DISTINCT_RATIO) return null;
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
    inGroup: candidate.inGroup,
    coloursInGroup: candidate.coloursInGroup,
  };
}

/** The groups on the page whose members are the same in everything but colour. Runs in the page. */
async function findCandidates(page: Page, limits: { groups: number; colours: number }): Promise<Found> {
  return page.evaluate(async ({ maxGroups, maxColours }) => {
    const library = (window as unknown as { __loep: { describe: (element: Element) => { path: string[] }; isVisible: (element: Element) => boolean; deepQueryAll: (selector: string) => HTMLElement[] } }).__loep;
    const ID_REFERENCES = new Set(["aria-controls", "aria-labelledby", "aria-describedby", "aria-owns", "aria-activedescendant", "aria-details", "aria-errormessage", "aria-flowto"]);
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
    const shapes = new Map<string, Promise<string>>();
    const shapeOfAddress = (address: string): Promise<string> => {
      if (!shapes.has(address)) {
        const svg = /\.svg(\?|#|$)/i.test(address) || address.startsWith("data:image/svg+xml");
        shapes.set(
          address,
          !svg
            ? Promise.resolve(`picture:${address}`)
            : fetch(address)
                .then((response) => (response.ok ? response.text() : Promise.reject(new Error(String(response.status)))))
                .then((source) => {
                  const parsed = new DOMParser().parseFromString(source, "image/svg+xml").documentElement;
                  return parsed && parsed.localName === "svg" ? `svg:${geometry(parsed)}` : `picture:${address}`;
                })
                // A picture that cannot be read counts by its address: two addresses are then two shapes.
                .catch(() => `picture:${address}`),
        );
      }
      return shapes.get(address)!;
    };
    const backgroundAddress = (style: CSSStyleDeclaration): string | null => /url\(["']?([^"')]+)["']?\)/.exec(style.backgroundImage)?.[1] ?? null;
    const nameOf = (element: Element): string => {
      const labelledBy = (element.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean).map((id) => textOf(document.getElementById(id) ?? document.createElement("i"))).join(" ");
      return clean(element.getAttribute("aria-label") || labelledBy || element.getAttribute("alt") || element.getAttribute("title") || element.querySelector(":scope > title")?.textContent || "");
    };
    const decorative = (element: Element): boolean => element.getAttribute("alt") === "" || element.closest('[aria-hidden="true"]') !== null || ["presentation", "none"].includes(element.getAttribute("role") ?? "");
    const glyph = (element: Element): string =>
      ["::before", "::after"]
        .map((pseudo) => {
          const style = getComputedStyle(element, pseudo);
          return ["none", "normal", '""', "''"].includes(style.content) ? "" : `${style.content}/${style.fontFamily}/${Math.round(Number.parseFloat(style.width) || 0)}x${Math.round(Number.parseFloat(style.height) || 0)}`;
        })
        .join("|");
    const colours = (element: Element): string => {
      const style = getComputedStyle(element);
      return [style.color, style.backgroundColor, style.borderTopColor, style.borderLeftColor, style.fill, style.stroke, style.outlineColor, getComputedStyle(element, "::before").color, getComputedStyle(element, "::before").backgroundColor].join(",");
    };
    // What the page can say besides colour, for an element and what is inside it.
    const signature = async (element: Element): Promise<string> => {
      const style = getComputedStyle(element);
      const inside = [element, ...element.querySelectorAll("*")].slice(0, 40);
      const aria = inside.flatMap((node) => [...node.attributes].filter((attribute) => (attribute.name.startsWith("aria-") && !ID_REFERENCES.has(attribute.name)) || attribute.name === "role").map((attribute) => `${attribute.name}=${attribute.value}`)).sort();
      const pictures = await Promise.all(
        inside.map(async (node) => {
          if (node.localName === "img") return shapeOfAddress((node as HTMLImageElement).currentSrc || (node as HTMLImageElement).src);
          if (node.localName === "svg" && !node.parentElement?.closest("svg")) return `inline:${geometry(node)}`;
          if (node.localName === "use") return "";
          const address = backgroundAddress(getComputedStyle(node));
          return address ? shapeOfAddress(new URL(address, document.baseURI).href) : "";
        }),
      );
      const rect = element.getBoundingClientRect();
      return JSON.stringify([
        textOf(element),
        nameOf(element),
        aria,
        pictures.filter(Boolean),
        inside.map(glyph).filter((value) => value.replace(/\|/g, "")).join(";"),
        [style.textDecorationLine, Number(style.fontWeight) >= 600, style.fontStyle, style.fontSize, style.borderTopStyle, style.borderTopWidth, style.borderRadius, style.boxShadow === "none" ? "" : "shadow"],
        `${Math.round(rect.width)}x${Math.round(rect.height)}`,
      ]);
    };
    // The key of what is painted: the computed colours of the element and of what is inside it, and the picture it shows.
    const colourKey = (element: Element): string =>
      [element, ...element.querySelectorAll("*")]
        .slice(0, 40)
        .map((node) => `${colours(node)}|${node.localName === "img" ? (node as HTMLImageElement).currentSrc : ""}|${getComputedStyle(node).backgroundImage}`)
        .join(";");
    // An icon-like part: a picture, a drawing, an icon font, or a small empty block such as a coloured dot.
    const iconLike = (element: Element): boolean => {
      if (!library.isVisible(element)) return false;
      if (element.matches(ICON)) return true;
      const rect = element.getBoundingClientRect();
      return element.children.length === 0 && textOf(element) === "" && rect.width <= 64 && rect.height <= 64 && (glyph(element) !== "|" || getComputedStyle(element).backgroundColor !== "rgba(0, 0, 0, 0)");
    };
    const relative = (part: Element, item: Element): string => {
      const steps: string[] = [];
      for (let node: Element | null = part; node && node !== item; node = node.parentElement) steps.unshift(step(node));
      return steps.join(" > ");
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

    const candidates: Found["candidates"] = [];
    const skipped = { decorative: 0, alternating: 0, overLimit: 0 };
    let groupsCompared = 0;
    const consider = async (selector: string, kind: "item" | "part", units: { element: Element; item: Element }[]): Promise<void> => {
      if (units.length < 2) return;
      groupsCompared++;
      // First what is cheap to read: most items differ in text or name, and are not looked at further.
      const rough = new Map<string, { element: Element; item: Element }[]>();
      for (const unit of units) {
        const rect = unit.element.getBoundingClientRect();
        const key = `${textOf(unit.element)}|${nameOf(unit.element)}|${Math.round(rect.width)}x${Math.round(rect.height)}`;
        rough.set(key, [...(rough.get(key) ?? []), unit]);
      }
      const buckets = new Map<string, { element: Element; item: Element }[]>();
      for (const same of rough.values()) {
        if (same.length < 2) continue;
        const signatures = await Promise.all(same.map((unit) => signature(unit.element)));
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
        if (candidates.length >= maxGroups) {
          skipped.overLimit++;
          continue;
        }
        const representatives = distinct.slice(0, maxColours).map((key) => bucket[keys.indexOf(key)]!);
        candidates.push({ selector, kind, inGroup: bucket.length, coloursInGroup: distinct.length, units: representatives.map((unit) => ({ path: library.describe(unit.element).path, where: library.describe(unit.element).path.join(" >>> "), text: textOf(unit.item).slice(0, 80) })) });
      }
    };
    // The same test as `alternates` outside the page, which the page cannot import.
    const alternatesInPage = (keys: string[]): boolean => keys.length >= 3 && new Set(keys).size === 2 && keys.every((key, index) => key === keys[index % 2]);

    for (const { container, items } of groups) {
      const base = `${readable(container)} > ${step(items[0]!)}`;
      await consider(base, "item", items.map((item) => ({ element: item, item })));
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
      for (const [key, units] of parts) await consider(`${base} > ${key}`, "part", units);
    }
    return { groupsCompared, candidates, skipped };
  }, { maxGroups: limits.groups, maxColours: limits.colours });
}

/**
 * Repeated items and icons of the page as it is now that differ only in colour, with the ratio
 * between their colours in each kind of vision. The page is scrolled to each group and back.
 */
export async function colourOnly(page: Page): Promise<ColourOnlyReport> {
  const found = await findCandidates(page, { groups: MAX_GROUPS, colours: MAX_COLOURS });
  const report: ColourOnlyReport = { groupsCompared: found.groupsCompared, groupsMeasured: 0, pairs: [], skipped: { ...found.skipped, notInView: 0 } };
  if (found.candidates.length === 0) return report;
  const scroll = await page.evaluate(() => [window.scrollX, window.scrollY] as [number, number]);
  const emulation = await page
    .context()
    .newCDPSession(page)
    .catch(() => null);
  try {
    for (const candidate of found.candidates) {
      // The group is brought into view from its first member; members that do not fit with it are left out.
      const boxes = await page.evaluate((paths) => {
        const library = (window as unknown as { __loep: { resolve: (chain: string[]) => HTMLElement | null } }).__loep;
        const elements = paths.map((path) => library.resolve(path));
        elements[0]?.scrollIntoView({ block: "start", inline: "nearest", behavior: "instant" });
        return elements.map((element) => {
          if (!element) return null;
          const rect = element.getBoundingClientRect();
          const box = { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) };
          return box.width > 0 && box.height > 0 && box.x >= 0 && box.y >= 0 && box.x + box.width <= innerWidth && box.y + box.height <= innerHeight ? box : null;
        });
      }, candidate.units.map((unit) => unit.path));
      const shown = candidate.units.flatMap((unit, index) => (boxes[index] ? [{ unit: { where: unit.where, text: unit.text }, box: boxes[index]! }] : []));
      if (shown.length < 2) {
        report.skipped.notInView++;
        continue;
      }
      report.groupsMeasured++;
      const painted: { vision: Vision; sides: SideColours[] }[] = [];
      for (const vision of emulation ? VISIONS : (["normal"] as const)) {
        if (emulation) await emulation.send("Emulation.setEmulatedVisionDeficiency", { type: vision === "normal" ? "none" : vision });
        const image = PNG.sync.read(await page.screenshot({ animations: "disabled", scale: "css" }));
        painted.push({ vision, sides: shown.map((entry) => sideColours(image, entry.box, entry.box)) });
      }
      const pairs: ColourOnlyPair[] = [];
      for (let first = 0; first < shown.length; first++) {
        for (let second = first + 1; second < shown.length; second++) {
          const visions = painted.map((entry) => ratiosOf(entry.vision, entry.sides[first]!, entry.sides[second]!));
          const pair = colourPair(candidate, shown[first]!.unit, shown[second]!.unit, visions);
          if (pair) pairs.push(pair);
        }
      }
      report.pairs.push(...pairs.sort((a, b) => a.ratio - b.ratio || a.lowest.ratio - b.lowest.ratio).slice(0, MAX_PAIRS_PER_GROUP).map((pair) => ({ ...pair, pairsBelowInGroup: pairs.length })));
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
