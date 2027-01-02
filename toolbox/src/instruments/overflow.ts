import type { BrowserContext, Page } from "playwright";
import { call } from "../browser/call.ts";
import { refuseResizeInFullscreen } from "../browser/fullscreen.ts";
import { pictureFile, wholePageScreenshot } from "../browser/screenshot.ts";
import { waitForStableLayout } from "../browser/settle.ts";
import { collectClickables, type Described } from "./facts.ts";

export interface ViewportProbe {
  // Each is a probe of its own in lib/evidence-files.ts.
  name: "reflow" | "zoom200" | "portrait";
  viewport: { width: number; height: number };
  deviceScaleFactor: number;
  note: string;
}

export const VIEWPORT_PROBES: ViewportProbe[] = [
  { name: "reflow", viewport: { width: 320, height: 256 }, deviceScaleFactor: 1, note: "WCAG 1.4.10: 320 by 256 CSS pixels, equal to 1280 by 1024 at 400% zoom" },
  { name: "zoom200", viewport: { width: 640, height: 400 }, deviceScaleFactor: 2, note: "WCAG 1.4.4: the 1280 by 800 window at 200% browser zoom" },
  { name: "portrait", viewport: { width: 800, height: 1280 }, deviceScaleFactor: 1, note: "WCAG 1.3.4: portrait orientation" },
];

/** What a visitor has on the page as it is drawn: headings, images and blocks of text by their own words, and what is drawn a quarter turn. */
export interface ContentInventory {
  viewport: { width: number; height: number };
  headings: string[];
  images: string[];
  textBlocks: string[];
  rotatedQuarterTurn: (Described & { angle: number })[];
  /** Rules in the stylesheets that only hold in one orientation. */
  orientationRules: number;
}

/** A fixed or sticky layer, as named in a row. */
export interface FixedLayer {
  tag: string;
  text: string;
  path: string[];
  position: string;
}

/**
 * A line of text that something fixed or sticky lies over: where the page stood (`scrollY`, what a
 * screenshot of the whole page shows), or further down (`coveredAt`).
 * - `readable`: at `clearsAt` the whole line stands in the window with nothing fixed over it;
 * - `lost`: at none of the `placesTried` positions where it stands whole in the window is it clear;
 *   with `scrollLocked` html or body keeps the user from scrolling, so where the page stands is all;
 * - `notMeasured`: `reasonNl` says why the positions could not be tried.
 */
export interface UnderFixedLine {
  tag: string;
  text: string;
  path: string[];
  region: string | null;
  layer: FixedLayer;
  scrollY: number;
  coveredAt: number;
  outcome: "readable" | "lost" | "notMeasured";
  clearsAt?: number;
  placesTried?: number;
  scrollLocked?: boolean;
  reasonNl?: string;
}

/** What `textUnderFixedLayers` of the in-page library measured at one size. */
export interface TextUnderFixedLayers {
  scrollY: number;
  scrollLocked: boolean;
  lines: UnderFixedLine[];
  /** Lines under a layer past the limit, not followed through the scroll positions. */
  linesNotFollowed: number;
  /** Text nodes past the limit, not looked at. */
  textNodesNotExamined: number;
  /** Layers left out, such as a dialog that a state opened, with the reason. */
  excludedLayers: (FixedLayer & { reasonNl: string })[];
}

/**
 * Lines of text that something fixed or sticky lies over, and whether scrolling shows each. The page
 * is scrolled and put back: call this only where the answer is read (`loep reflow`, `loep zoom`, the
 * sweep of the pages at 320 pixels and at 200%).
 */
export function textUnderFixedLayers(page: Page): Promise<TextUnderFixedLayers> {
  return call<TextUnderFixedLayers>(page, "textUnderFixedLayers");
}

const layerNl = (layer: FixedLayer): string => `${layer.position === "sticky" ? "Het meeschuivende (sticky) element" : "Het vaste element"} ${layer.tag}${layer.text ? ` "${layer.text.slice(0, 40)}"` : ""}`;
const placeNl = (scrollY: number): string => (scrollY === 0 ? "bovenaan de pagina" : `bij ${scrollY} pixels gescrold`);

/** In plain sentences, what was measured for one line: where the layer lies over it, and what scrolling showed. */
export function underFixedLineNl(line: UnderFixedLine): string {
  const words = `${line.tag} "${line.text.slice(0, 60).trimEnd()}"`;
  const over = `${layerNl(line.layer)} ligt ${placeNl(line.coveredAt)} over een regel van ${words}.`;
  if (line.outcome === "readable") {
    const by = line.clearsAt! - line.scrollY;
    return `${over} Na ${Math.abs(by)} pixels ${by > 0 ? "naar beneden" : "naar boven"} scrollen staat de hele regel in beeld en ligt er niets vasts overheen.`;
  }
  if (line.outcome === "notMeasured") return `${over} Of scrollen de regel laat zien, is niet gemeten: ${line.reasonNl}.`;
  if (line.scrollLocked) return `${over} De pagina laat zich niet scrollen: html of body heeft overflow hidden. Waar de pagina staat, ligt het element over de regel.`;
  return `${over} Op geen van de ${line.placesTried} scrollposities waarop de hele regel in beeld staat, is de regel vrij.`;
}

/** An element as `overlappingText` names it. */
export interface TextPlace {
  tag: string;
  text: string;
  path: string[];
}

/** What `overlappingText` of the in-page library measured at one size. */
export interface OverlappingText {
  /** Two texts painted in the same place, with the pixels they share across and down. */
  over: { first: TextPlace; second: TextPlace; across: number; down: number }[];
  /** Text that runs out of its own box by `sticksOut` pixels and lies there under something else. */
  behind: (TextPlace & { by: TextPlace; sticksOut: number })[];
  /** Found past the limit, and places past the limit that were not looked at. */
  notNamed: number;
  notExamined: number;
  textNodesNotExamined: number;
}

/**
 * Text over text, and text that runs under its neighbour. The page is scrolled and put back: call this
 * only where the answer is read (`loep reflow`, `loep zoom`, `loep spacing`). The sweep does not measure it.
 */
export function overlappingText(page: Page): Promise<OverlappingText> {
  return call<OverlappingText>(page, "overlappingText");
}

export const overlapFound = (measured: OverlappingText): boolean => measured.over.length + measured.behind.length > 0;

/** The same without the wider spacing that is in force now, which comes back afterwards. */
export async function overlappingWithoutSpacing(page: Page): Promise<OverlappingText> {
  await call(page, "removeTextSpacing");
  await waitForStableLayout(page);
  try {
    return await overlappingText(page);
  } finally {
    await call(page, "applyTextSpacing");
    await waitForStableLayout(page);
  }
}

const said = (place: TextPlace): string => `${place.tag} "${place.text.slice(0, 40).trimEnd()}"`;
const placeKey = (place: TextPlace): string => place.path.join(" >>> ");

/**
 * In plain sentences what lies over each other, with what was there `before` marked: at the window the
 * agent had, or without the wider spacing. What is there as well is not caused by the measurement.
 * `before` is null when it was not measured, because there is nothing to compare.
 */
export function overlappingTextNl(now: OverlappingText, before: OverlappingText | null, beforeNl: string): string[] {
  const known = new Set([...(before?.over ?? []).map((pair) => `${placeKey(pair.first)}|${placeKey(pair.second)}`), ...(before?.behind ?? []).map((line) => placeKey(line))]);
  const also = (key: string): string => (known.has(key) ? ` (${beforeNl} ook)` : "");
  return [
    ...now.over.map((pair) => `${said(pair.first)} en ${said(pair.second)} staan over elkaar, ${pair.across} bij ${pair.down} pixels${also(`${placeKey(pair.first)}|${placeKey(pair.second)}`)}`),
    ...now.behind.map((line) => `${said(line)} loopt ${line.sticksOut} pixels uit zijn vak en ligt daar onder ${said(line.by)}${also(placeKey(line))}`),
  ];
}

export interface OverflowResult {
  report: Record<string, unknown>;
  visibleControls: string[];
  clickables: Described[];
  /** The content at this size, to lay next to the content in the default window. */
  content: ContentInventory;
}

/** What runs past the edge of the window or is cut off at its current size, with a picture of the whole page. */
export async function overflowProbe(page: Page, screenshotPath: string): Promise<OverflowResult> {
  const report = await call<Record<string, unknown>>(page, "overflowReport");
  const visibleControls = (await call<{ text: string; tag: string }[]>(page, "targetSizes")).map((target) => `${target.tag}:${target.text}`).sort();
  const { clippedAt } = await wholePageScreenshot(page, { path: screenshotPath });
  if (clippedAt) report.screenshotClippedAt = clippedAt;
  // Some clickable elements only exist at this size, such as a menu button on a narrow screen.
  const clickables = await collectClickables(page);
  return { report, visibleControls, clickables, content: await call<ContentInventory>(page, "contentInventory") };
}

/**
 * The same measurement on a page that is already open, by resizing its window and putting
 * it back. A page that only arranges itself while loading is measured better on a fresh page at that size.
 */
export async function overflowAtSize(page: Page, viewport: { width: number; height: number }, screenshotPath: string, alsoAtSize?: () => Promise<void>): Promise<OverflowResult> {
  return atViewport(page, viewport, async () => {
    const result = await overflowProbe(page, screenshotPath);
    await alsoAtSize?.();
    return result;
  });
}

/** Do something with the window of an open page at another size, and put it back. */
export async function atViewport<T>(page: Page, viewport: { width: number; height: number }, work: () => Promise<T>): Promise<T> {
  await refuseResizeInFullscreen(page);
  const original = page.viewportSize();
  await page.setViewportSize(viewport);
  await page.waitForTimeout(SETTLE_AFTER_RESIZE_MS);
  try {
    return await work();
  } finally {
    if (original) {
      await page.setViewportSize(original);
      await page.waitForTimeout(SETTLE_AFTER_RESIZE_MS);
    }
  }
}

/**
 * Only the geometry at a size, with a picture: what runs past the edge and what is cut off.
 * It asks nothing that only Chromium can answer, so it also runs in a second browser.
 */
export async function overflowGeometryAtSize(page: Page, viewport: { width: number; height: number }, screenshotPath: string): Promise<Record<string, unknown>> {
  await refuseResizeInFullscreen(page);
  const original = page.viewportSize();
  await page.setViewportSize(viewport);
  await page.waitForTimeout(SETTLE_AFTER_RESIZE_MS);
  try {
    const report = await call<Record<string, unknown>>(page, "overflowReport");
    const { clippedAt } = await wholePageScreenshot(page, { path: screenshotPath });
    if (clippedAt) report.screenshotClippedAt = clippedAt;
    return report;
  } finally {
    if (original) {
      await page.setViewportSize(original);
      await page.waitForTimeout(SETTLE_AFTER_RESIZE_MS);
    }
  }
}

const SETTLE_AFTER_RESIZE_MS = 250;
/** A window at 200% zoom is half as wide: below this width that is narrower than 320 pixels, which is the reflow of 1.4.10, not 1.4.4. */
export const ZOOM200_MIN_WIDTH = 640;
export const TEXT_SPACING_NOTE = "WCAG 1.4.12: line height 1.5, paragraph spacing 2em, letter spacing 0.12em, word spacing 0.16em, forced in the document and in every shadow root, also in shadow roots that appear later";

export interface TextSpacingResult {
  note: string;
  shadowRootsStyled: number;
  textWithoutSpacing: unknown[];
  textWithoutSpacingCount: number;
  clippedBefore: number;
  newlyClipped: { path: string[] }[];
  horizontalScrollAfter: boolean;
  /** What stands past the edge of a page that holds its content still, with the wider spacing. */
  cutOffPastEdgeAfter?: { tag: string; text: string; path: string[] }[];
}

/**
 * Text spacing: measure clipping before and after forcing the WCAG values. The page keeps the
 * wider spacing unless `restore` is set, so by default it is meant for a page that is then thrown away.
 * `withSpacing` measures more while the spacing is in force.
 */
export async function textSpacing(page: Page, screenshotPath: string, restore = false, withSpacing?: () => Promise<void>): Promise<TextSpacingResult> {
  const before = await call<{ clipped: { path: string[] }[] }>(page, "overflowReport");
  const result = await spacingEffect(page, before.clipped, screenshotPath);
  await withSpacing?.();
  if (restore) {
    await call(page, "removeTextSpacing");
    await waitForStableLayout(page);
  }
  return result;
}

/**
 * Force the WCAG values on the page as it is now and say what is cut off that was not in
 * `clippedBefore`. For a state of the site model the values are in force before the state is
 * opened, and `clippedBefore` comes from the same state opened without them.
 */
export async function spacingEffect(page: Page, clippedBefore: { path: string[] }[], screenshotPath: string): Promise<TextSpacingResult> {
  const applied = await call<{ shadowRootsStyled: number; resistant: unknown[]; resistantCount: number }>(page, "applyTextSpacing");
  // Not a fixed pause: a menu that rearranges itself when its text gets wider was finished in one
  // measurement and not in the next (#586). The layout must have come to rest first.
  await waitForStableLayout(page);
  const after = await call<{ clipped: { path: string[] }[]; horizontalScroll: boolean; cutOffPastEdge?: { tag: string; text: string; path: string[] }[] }>(page, "overflowReport");
  const already = new Set(clippedBefore.map((item) => item.path.join(" >>> ")));
  await wholePageScreenshot(page, { path: screenshotPath });
  return {
    note: TEXT_SPACING_NOTE,
    shadowRootsStyled: applied.shadowRootsStyled,
    textWithoutSpacing: applied.resistant,
    textWithoutSpacingCount: applied.resistantCount,
    clippedBefore: clippedBefore.length,
    newlyClipped: after.clipped.filter((item) => !already.has(item.path.join(" >>> "))),
    horizontalScrollAfter: after.horizontalScroll,
    ...(after.cutOffPastEdge ? { cutOffPastEdgeAfter: after.cutOffPastEdge } : {}),
  };
}

export type Control = Described & { tag: string; text: string; ariaLabel: string | null; region: string | null; path: string[] };
export const controlKey = (control: Control): string => `${control.tag}|${control.text.slice(0, 40) || control.ariaLabel || ""}|${control.region}`;
const controlNl = (control: Control): string => `${control.tag} "${(control.text || control.ariaLabel || "").slice(0, 40)}" [${control.region ?? "-"}]`;

/** The controls that are visible now, by a key that is the same before and after a change of layout. */
export async function visibleControlKeys(page: Page): Promise<string[]> {
  return (await call<Control[]>(page, "hoverTargets")).map(controlKey);
}

/** How many controls that only exist with the wider spacing are opened on one page. */
const MAX_OPENED_WITH_SPACING = 4;

export interface SpacingControls {
  /** Controls that are there with the wider spacing and were not without it, such as a button that takes what no longer fits. */
  appeared: {
    control: string;
    where: string;
    /** For a button or expander: what it showed when it was activated with the spacing in force. Absent for a link or a field. */
    opened?: { controls: string[]; text: string[]; clipped: { text: string; where: string }[]; screenshot: string | null; failedNl?: string };
  }[];
  /** Controls that were there without the wider spacing and are gone with it, and whether one of the opened buttons shows them. */
  disappeared: { control: string; foundBehind: string | null }[];
}

/**
 * What the wider text spacing does to the controls of a page: which ones come and which ones
 * go. A header that no longer fits moves links behind a button that was not there before;
 * that button is activated here, with the spacing still in force, and what it shows is laid
 * next to what went. `before` is `visibleControlKeys` of the page without the spacing; the
 * page has the spacing now.
 */
export async function controlsOnlyWithSpacing(page: Page, before: string[], screenshot: (index: number) => { path: string; relative: string }): Promise<SpacingControls> {
  const was = new Set(before);
  const now = await call<Control[]>(page, "hoverTargets");
  const here = new Set(now.map(controlKey));
  const gone = [...new Set(before.filter((key) => !here.has(key)))];
  const triggers = new Set((await call<Control[]>(page, "triggers")).map((trigger) => trigger.path.join(" >>> ")));
  const appeared: SpacingControls["appeared"] = [];
  const behind = new Map<string, string>();
  let opened = 0;
  for (const control of now.filter((entry) => !was.has(controlKey(entry)))) {
    const where = control.path.join(" >>> ");
    const row: SpacingControls["appeared"][number] = { control: controlNl(control), where };
    appeared.push(row);
    if (!triggers.has(where) || opened >= MAX_OPENED_WITH_SPACING) continue;
    opened++;
    try {
      const textBefore = new Set(await call<string[]>(page, "textChunks"));
      const keysBefore = new Set((await call<Control[]>(page, "hoverTargets")).map(controlKey));
      const handle = (await page.evaluateHandle((chain) => (window as unknown as { __loep: { resolve: (chain: string[]) => HTMLElement | null } }).__loep.resolve(chain), control.path)).asElement();
      if (!handle) throw new Error("het element was er niet meer");
      await handle.click({ timeout: 3000 });
      await page.waitForTimeout(400);
      const shown = (await call<Control[]>(page, "hoverTargets")).filter((entry) => !keysBefore.has(controlKey(entry)));
      const text = (await call<string[]>(page, "textChunks")).filter((chunk) => !textBefore.has(chunk));
      const report = await call<{ clipped: Control[] }>(page, "overflowReport");
      const shownPaths = shown.map((entry) => entry.path.join(" >>> "));
      const shot = screenshot(opened);
      await pictureFile(page, shot.path);
      row.opened = { controls: shown.map(controlNl), text: text.slice(0, 20).map((chunk) => chunk.slice(0, 80)), clipped: report.clipped.filter((entry) => shownPaths.some((path) => entry.path.join(" >>> ").startsWith(path) || path.startsWith(entry.path.join(" >>> ")))).map((entry) => ({ text: entry.text.slice(0, 80), where: entry.path.join(" >>> ") })), screenshot: shot.relative };
      for (const entry of shown) if (!behind.has(controlKey(entry))) behind.set(controlKey(entry), row.control);
      await page.keyboard.press("Escape");
      await page.waitForTimeout(250);
    } catch (error) {
      row.opened = { controls: [], text: [], clipped: [], screenshot: null, failedNl: (error as Error).message.split("\n")[0]! };
    }
  }
  const nameOf = (key: string): string => {
    const [tag, text, region] = key.split("|");
    return `${tag} "${text}" [${region === "null" ? "-" : region}]`;
  };
  return { appeared, disappeared: gone.map((key) => ({ control: nameOf(key), foundBehind: behind.get(key) ?? null })) };
}

/**
 * Put the WCAG values in force in every document a browser context loads, from the moment
 * the document is there: before a recipe opens anything. A menu that is laid out while it
 * opens, or a hint that is placed once, is then measured as a user with wider spacing gets it.
 */
export async function spacingFromLoad(context: BrowserContext): Promise<void> {
  // The library is defined by a later init script; it is there once the document has loaded.
  await context.addInitScript(() => addEventListener("DOMContentLoaded", () => (window as unknown as { __loep?: { applyTextSpacing: () => unknown } }).__loep?.applyTextSpacing()));
}
