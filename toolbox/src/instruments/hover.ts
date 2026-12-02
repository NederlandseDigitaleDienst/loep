import { join } from "node:path";
import type { Page } from "playwright";
import { call } from "../browser/call.ts";
import type { States } from "../lib/rundata.ts";
import type { Described } from "./activate.ts";
import { COLOURED_ON_HOVER, elementContrast } from "./contrast.ts";

export interface HoverProbeOptions {
  /** Label of the page in dossiers and reports. */
  label: string;
  /** Directory that the screenshot paths in the result are relative to. */
  outDir: string;
  /** Relative path of the screenshot for content that appeared on hover or on focus. */
  screenshot: (trigger: "hover" | "focus") => string;
  /** When given: the contrast of the text of a link or button while it is pointed at and while it has focus is added here (WCAG 1.4.3). */
  contrast?: NonNullable<States["hoverContrast"]>;
  /** When given: the boundary, icon and drawing of the control while it is pointed at are added here (WCAG 1.4.11). */
  nonText?: NonNullable<States["hoverNonText"]>;
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Pixels per pointer step where the pointer crosses a gap between the control and the content. */
const STEP_PX = 4;
/** At most this many steps over the control and over the content: a long way there is not walked pixel by pixel. */
const MAX_STEPS = 40;
/** How far inside a box the pointer goes, so it is on the box and not on its edge. */
const INSET_PX = 2;
/** Below this opacity, text counts as gone: a fade-out leaves the text in the page. */
const SEEN_OPACITY = 0.1;
/** When the content is read after the pointer arrived: soon, and again after a hide delay of a second has passed. */
const READS_AFTER_MS = [300, 1500];

const clamp = (value: number, low: number, high: number): number => Math.min(Math.max(value, low), Math.max(low, high));
const centre = (box: Box): { x: number; y: number } => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
/** The point of a box, a little inside its edge, that is nearest to a point. */
const nearestIn = (box: Box, point: { x: number; y: number }): { x: number; y: number } => ({
  x: clamp(point.x, box.x + Math.min(INSET_PX, box.width / 2), box.x + box.width - Math.min(INSET_PX, box.width / 2)),
  y: clamp(point.y, box.y + Math.min(INSET_PX, box.height / 2), box.y + box.height - Math.min(INSET_PX, box.height / 2)),
});

/**
 * The way a user moves the pointer from a control to the content it showed: from the middle of
 * the control to the edge of the control nearest the content, straight across to the nearest
 * point of the content, and on to its middle. The pointer stays on the control or the content
 * wherever the two touch; only a gap between them is crossed, in steps of a few pixels. Over the
 * control and the content the steps grow with the distance, at most MAX_STEPS each (WCAG 1.4.13).
 */
export function pointerPath(control: Box, content: Box, step = STEP_PX): { x: number; y: number }[] {
  const start = centre(control);
  const end = centre(content);
  const entry = nearestIn(content, start);
  const exit = nearestIn(control, entry);
  const corners = [start, exit, entry, end];
  const points: { x: number; y: number }[] = [start];
  for (let index = 1; index < corners.length; index++) {
    const from = corners[index - 1]!;
    const to = corners[index]!;
    const distance = Math.hypot(to.x - from.x, to.y - from.y);
    const size = index === 2 ? step : Math.max(step, distance / MAX_STEPS);
    const count = Math.max(1, Math.ceil(distance / size));
    for (let part = 1; part <= count; part++) points.push({ x: from.x + ((to.x - from.x) * part) / count, y: from.y + ((to.y - from.y) * part) / count });
  }
  return points.map((point) => ({ x: Math.round(point.x * 10) / 10, y: Math.round(point.y * 10) / 10 }));
}

type ChunkBox = Box & { chunk: string; opacity: number; inside: boolean };

/** The chunks that are drawn now: in the page, with a box, and not faded out. */
async function drawnChunks(page: Page, chunks: string[], path: string[]): Promise<{ drawn: Set<string>; boxes: ChunkBox[] }> {
  const boxes = (await call<ChunkBox[]>(page, "chunkBoxes", chunks, path)).filter((box) => box.opacity >= SEEN_OPACITY);
  return { drawn: new Set(boxes.map((box) => box.chunk)), boxes };
}

/**
 * Show the content again by pointing at the control, then move the pointer onto it and read whether
 * it is still there, twice. Judged is only text that comes with pointing (gone with the pointer away,
 * back when it returns) and lies outside the control's own box: a changed label of the control, a
 * clock or a carousel elsewhere says nothing about the content. `null` with a reason when it could not be done.
 */
async function staysUnderPointer(page: Page, path: string[], appeared: string[]): Promise<{ stays: boolean | null; reasonNl?: string }> {
  await page.mouse.move(0, 0);
  await page.waitForTimeout(250);
  let away = (await drawnChunks(page, appeared, path)).drawn;
  // Content that hides with a delay is still there; wait for the delay before telling it from text that is always there.
  if (away.size > 0) {
    await page.waitForTimeout(READS_AFTER_MS.at(-1)! - 250);
    away = (await drawnChunks(page, appeared, path)).drawn;
  }
  const element = (await page.evaluateHandle((chain) => (window as unknown as { __loep: { resolve: (chain: string[]) => HTMLElement | null } }).__loep.resolve(chain), path)).asElement();
  if (!element) return { stays: null, reasonNl: "het element was niet meer te vinden" };
  await element.hover({ timeout: 1500 }).catch(() => undefined);
  await page.waitForTimeout(700);
  const shown = await drawnChunks(page, appeared, path);
  const comes = appeared.filter((chunk) => shown.drawn.has(chunk) && !away.has(chunk));
  if (comes.length === 0) return { stays: null, reasonNl: "de content verscheen niet opnieuw bij nog eens aanwijzen" };
  const judged = comes.filter((chunk) => shown.boxes.some((box) => box.chunk === chunk && !box.inside));
  if (judged.length === 0) return { stays: null, reasonNl: "alleen tekst in het element zelf veranderde" };
  // The first box of the element, where the pointer is: a link over two lines has its middle beside it.
  const control = await element.evaluate((node) => {
    const rect = node.getClientRects()[0];
    return rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null;
  });
  if (!control || control.width === 0 || control.height === 0) return { stays: null, reasonNl: "de plek van het element is niet bekend" };
  const from = centre(control);
  const distance = (box: Box): number => Math.hypot(centre(box).x - from.x, centre(box).y - from.y);
  const content = shown.boxes.filter((box) => !box.inside && judged.includes(box.chunk)).reduce((best, box) => (distance(box) < distance(best) ? box : best));
  const viewport = page.viewportSize();
  const route = pointerPath(control, content);
  if (viewport && route.some((point) => point.x < 0 || point.y < 0 || point.x >= viewport.width || point.y >= viewport.height)) return { stays: null, reasonNl: "de content staat buiten het venster" };
  for (const point of route) await page.mouse.move(point.x, point.y);
  let waited = 0;
  for (const after of READS_AFTER_MS) {
    await page.waitForTimeout(after - waited);
    waited = after;
    const { drawn } = await drawnChunks(page, judged, path);
    if (!judged.every((chunk) => drawn.has(chunk))) return { stays: false };
  }
  return { stays: true };
}

/** Point at one control and give it focus, and record content that appears and whether Escape dismisses it (WCAG 1.4.13). */
export async function probeHoverTarget(page: Page, target: Described, options: HoverProbeOptions): Promise<States["hover"]> {
  const hover: States["hover"] = [];
  for (const trigger of ["hover", "focus"] as const) {
    await page.mouse.move(0, 0);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    const before = new Set(await call<string[]>(page, "textChunks"));
    const dialogsBefore = (await call<unknown[]>(page, "visibleDialogs")).length;
    const element = await page.evaluateHandle((chain) => (window as unknown as { __loep: { resolve: (chain: string[]) => HTMLElement | null } }).__loep.resolve(chain), target.path);
    const handle = element.asElement();
    if (!handle) break;
    if (trigger === "hover") await handle.hover({ timeout: 1500 }).catch(() => undefined);
    else await handle.focus().catch(() => undefined);
    await page.waitForTimeout(700);
    const appeared = (await call<string[]>(page, "textChunks")).filter((chunk) => !before.has(chunk));
    const dialogsAfter = (await call<unknown[]>(page, "visibleDialogs")).length;
    const text = options.contrast !== undefined && COLOURED_ON_HOVER(target);
    // Focus indicators are measured by the Tab walk; what changes under the pointer only shows here.
    const nonText = options.nonText !== undefined && trigger === "hover";
    if (text || nonText) {
      // Measured on the window as it is, with the pointer or focus still on the control, and after the new content was read: measuring may scroll.
      const measured = await elementContrast(page, target.path).catch(() => null);
      const control = `${target.tag} "${target.text.slice(0, 40)}" [${target.region ?? "-"}]`;
      const where = target.path.join(" >>> ");
      if (text && measured && measured.text.length > 0) options.contrast!.push({ page: options.label, control, where, trigger, texts: measured.text.map((entry) => ({ text: entry.text.slice(0, 60), foreground: entry.foreground, background: entry.background, ratio: entry.ratio, required: entry.required, outcome: entry.outcome, reason: entry.reason })) });
      // A link without a boundary of its own is recognised by its text: a change of its text colour belongs to 1.4.3.
      const boundary = measured?.control && measured.control.outcome !== "tekstlink" ? measured.control : null;
      if (nonText && measured && (boundary || measured.graphic || measured.shapes.length > 0)) options.nonText!.push({ page: options.label, control, where, boundary, graphic: measured.graphic, shapes: measured.shapes });
    }
    if (appeared.length === 0 && dialogsAfter === dialogsBefore) continue;
    const shot = options.screenshot(trigger);
    await page.screenshot({ path: join(options.outDir, shot), animations: "disabled" });
    await page.keyboard.press("Escape");
    await page.waitForTimeout(250);
    const afterEscape = new Set(await call<string[]>(page, "textChunks"));
    // Content that shows on focus only need not stay under the pointer; a dialog without new text has nothing to point at.
    const pointer =
      trigger !== "hover"
        ? null
        : appeared.length === 0
          ? { stays: null, reasonNl: "er verscheen geen tekst, alleen een dialoog" }
          : await staysUnderPointer(page, target.path, appeared).catch(() => ({ stays: null, reasonNl: "de muis kon niet naar de content bewegen" }));
    hover.push({
      page: options.label,
      control: `${target.tag} "${target.text.slice(0, 40)}" [${target.region ?? "-"}]`,
      newContent: appeared.join(" | ").slice(0, 300),
      trigger,
      dismissedByEscape: appeared.length > 0 ? appeared.every((chunk) => !afterEscape.has(chunk)) : null,
      staysWhenPointerMovesOntoIt: pointer?.stays ?? null,
      ...(pointer?.reasonNl ? { staysUnknownNl: pointer.reasonNl } : {}),
      screenshot: shot,
    });
  }
  return hover;
}
