import type { Page } from "playwright";
import { call } from "../browser/call.ts";
import { wholePageScreenshot } from "../browser/screenshot.ts";
import { controlKey, type Control } from "./overflow.ts";

/** The default font size of Chromium, and twice that: what a user sets to read text at 200% without zooming the page. */
export const DEFAULT_FONT_PX = 16;
export const RAISED_FONT_PX = 32;
const DEFAULT_FIXED_PX = 13;
const RAISED_FIXED_PX = 26;
/** Rounding of the drawn size: text that is drawn at 1.95 times its size or more counts as twice as large. */
const DOUBLED = 1.95;
const SETTLE_MS = 250;

export const TEXT_SCALING_NOTE = `WCAG 1.4.4 vraagt één manier om tekst tot 200% te vergroten die de browser biedt (Understanding 1.4.4, F94): zoom van de hele pagina, of alleen de tekst. Zoom is gemeten als het venster gehalveerd; alleen de tekst als de standaardlettergrootte van Chromium van ${DEFAULT_FONT_PX} naar ${RAISED_FONT_PX} pixels, op de gewone breedte`;

export interface TextSize {
  tag: string;
  text: string;
  path: string[];
  /** The landmark the text stands in (main, header, navigation and so on); absent in older measurements. */
  region?: string | null;
  drawn: number;
}

export interface TextGrowth {
  tag: string;
  text: string;
  path: string[];
  region?: string | null;
  /** The size at which the text is drawn in the default window, in CSS pixels. */
  drawn: number;
  /** How many times larger it is drawn with zoom of the whole page to 200%; null when it is not there at that size. */
  byZoom: number | null;
  /** How many times larger it is drawn with the default font size doubled; null when it is not there then. */
  byTextOnly: number | null;
}

export interface TextScaling {
  note: string;
  blocks: number;
  /** Pieces of text whose size at 200% zoom was known: 0 with text on the page means zoom was not laid next to it. Absent in older measurements. */
  comparedWithZoom?: number;
  doubledByZoom: number;
  doubledByTextOnly: number;
  /** Text that zoom does not bring to 200% and the larger default font size does. */
  onlyByTextOnly: TextGrowth[];
  /** Text that neither way brings to 200%. */
  byNeither: TextGrowth[];
  /**
   * What the larger default font size does to the page in the default window, against the same page
   * at the default size: the text it cuts off, the text that is no longer shown, and which controls it takes away.
   */
  textOnly: { newlyClipped: ClippedText[]; textGone: { tag: string; text: string; path: string[]; region?: string | null }[]; controlsGone: string[]; horizontalScroll: boolean; cutOffPastEdge?: { tag: string; text: string; path: string[] }[] };
}

/** Text in an element that cuts off its overflow, as `overflowReport` describes it. */
export interface ClippedText {
  tag: string;
  text: string;
  path: string[];
  region?: string | null;
  textOverflow?: string;
  /** Whether lines of text themselves fall outside the element, and how many. Absent when the page did not say. */
  textCut?: { lost: boolean; linesCut: number; linesHidden: number; pixels: number };
}

const key = (path: string[]): string => path.join(" >>> ");
const ratio = (after: number | undefined, before: number): number | null => (after === undefined || before <= 0 ? null : Math.round((after / before) * 100) / 100);

/** The drawn size of each block of text, now. */
export const textSizes = (page: Page): Promise<TextSize[]> => call<TextSize[]>(page, "textSizes");

/**
 * Doubles the default font size of the page, measures, and puts it back. A site that sizes its
 * text in rem or em, or calculates with them, grows its text; text in pixels or sized to the
 * window does not. The page is measured in the window it has.
 */
export async function withRaisedFontSize<T>(page: Page, measure: () => Promise<T>): Promise<T> {
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("Page.setFontSizes", { fontSizes: { standard: RAISED_FONT_PX, fixed: RAISED_FIXED_PX } });
    await page.waitForTimeout(SETTLE_MS);
    return await measure();
  } finally {
    await cdp.send("Page.setFontSizes", { fontSizes: { standard: DEFAULT_FONT_PX, fixed: DEFAULT_FIXED_PX } }).catch(() => undefined);
    await page.waitForTimeout(SETTLE_MS);
    await cdp.detach().catch(() => undefined);
  }
}

/** When only the text larger could not be measured: how the text grows with 200% zoom alone, and which text does not reach 200% with it. */
export interface ZoomOnly {
  failedNl: string;
  blocks: number;
  comparedWithZoom: number;
  doubledByZoom: number;
  notDoubledByZoom: TextGrowth[];
}

/** The text at 200% zoom against the default window, without the larger font size: what a pass rests on where only the text larger cannot be measured. */
export function zoomOnly(before: TextSize[], atZoom: TextSize[], failedNl: string): ZoomOnly {
  const zoomed = new Map(atZoom.map((size) => [key(size.path), size.drawn * 2]));
  const growth: TextGrowth[] = before.map((size) => ({ tag: size.tag, text: size.text, path: size.path, region: size.region ?? null, drawn: size.drawn, byZoom: ratio(zoomed.get(key(size.path)), size.drawn), byTextOnly: null }));
  const compared = growth.filter((entry) => entry.byZoom !== null);
  return { failedNl, blocks: growth.length, comparedWithZoom: compared.length, doubledByZoom: compared.filter((entry) => entry.byZoom! >= DOUBLED).length, notDoubledByZoom: compared.filter((entry) => entry.byZoom! < DOUBLED) };
}

/**
 * Lays the sizes of the text in the default window next to those at 200% zoom and those with the
 * larger default font size. `atZoom` are the sizes in the halved window, in CSS pixels: on screen
 * each is drawn twice as large.
 */
export async function textScaling(page: Page, before: TextSize[], atZoom: TextSize[], screenshotPath: string): Promise<TextScaling> {
  const clippedBefore = new Set((await call<{ clipped: { path: string[] }[] }>(page, "overflowReport")).clipped.map((item) => key(item.path)));
  const controlsBefore = (await call<Control[]>(page, "hoverTargets")).map(controlKey);
  const raised = await withRaisedFontSize(page, async () => {
    const sizes = await textSizes(page);
    const report = await call<{ clipped: ClippedText[]; horizontalScroll: boolean; cutOffPastEdge?: { tag: string; text: string; path: string[] }[] }>(page, "overflowReport");
    const controls = new Set((await call<Control[]>(page, "hoverTargets")).map(controlKey));
    await wholePageScreenshot(page, { path: screenshotPath });
    return { sizes, report, controls };
  });
  const zoomed = new Map(atZoom.map((size) => [key(size.path), size.drawn * 2]));
  const larger = new Map(raised.sizes.map((size) => [key(size.path), size.drawn]));
  const growth: TextGrowth[] = before.map((size) => ({ tag: size.tag, text: size.text, path: size.path, region: size.region ?? null, drawn: size.drawn, byZoom: ratio(zoomed.get(key(size.path)), size.drawn), byTextOnly: ratio(larger.get(key(size.path)), size.drawn) }));
  const doubled = (value: number | null): boolean => value !== null && value >= DOUBLED;
  return {
    note: TEXT_SCALING_NOTE,
    blocks: growth.length,
    comparedWithZoom: growth.filter((entry) => entry.byZoom !== null).length,
    doubledByZoom: growth.filter((entry) => doubled(entry.byZoom)).length,
    doubledByTextOnly: growth.filter((entry) => doubled(entry.byTextOnly)).length,
    onlyByTextOnly: growth.filter((entry) => entry.byZoom !== null && !doubled(entry.byZoom) && doubled(entry.byTextOnly)),
    byNeither: growth.filter((entry) => entry.byZoom !== null && !doubled(entry.byZoom) && !doubled(entry.byTextOnly)),
    textOnly: {
      newlyClipped: raised.report.clipped
        .filter((item) => !clippedBefore.has(key(item.path)))
        .map((item) => ({ tag: item.tag, text: item.text, path: item.path, region: item.region ?? null, ...(item.textOverflow !== undefined ? { textOverflow: item.textOverflow } : {}), ...(item.textCut ? { textCut: item.textCut } : {}) })),
      // A block of text that was shown at the default size and is not with the larger one: hidden, or taken out by the page.
      textGone: growth.filter((entry) => entry.byTextOnly === null).map((entry) => ({ tag: entry.tag, text: entry.text, path: entry.path, region: entry.region ?? null })),
      controlsGone: [...new Set(controlsBefore.filter((control) => !raised.controls.has(control)))],
      horizontalScroll: raised.report.horizontalScroll,
      ...(raised.report.cutOffPastEdge ? { cutOffPastEdge: raised.report.cutOffPastEdge } : {}),
    },
  };
}
