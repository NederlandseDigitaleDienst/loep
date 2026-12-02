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

/** Pixels per pointer step on the way from the control to the content that appeared. */
const STEP_PX = 4;
/** How far inside a box the pointer goes, so it is on the box and not on its edge. */
const INSET_PX = 2;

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
 * wherever the two touch; only a gap between them is crossed. Returned as small steps (WCAG 1.4.13).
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
    const count = Math.max(1, Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / step));
    for (let part = 1; part <= count; part++) points.push({ x: from.x + ((to.x - from.x) * part) / count, y: from.y + ((to.y - from.y) * part) / count });
  }
  return points.map((point) => ({ x: Math.round(point.x * 10) / 10, y: Math.round(point.y * 10) / 10 }));
}

/**
 * Show the content again by pointing at the control, then move the pointer onto it in small steps
 * and read whether it is still there. `null` with a reason when that could not be done.
 */
async function staysUnderPointer(page: Page, path: string[], appeared: string[]): Promise<{ stays: boolean | null; reasonNl?: string }> {
  await page.mouse.move(0, 0);
  await page.waitForTimeout(250);
  const element = (await page.evaluateHandle((chain) => (window as unknown as { __loep: { resolve: (chain: string[]) => HTMLElement | null } }).__loep.resolve(chain), path)).asElement();
  if (!element) return { stays: null, reasonNl: "het element was niet meer te vinden" };
  await element.hover({ timeout: 1500 }).catch(() => undefined);
  await page.waitForTimeout(700);
  const shown = new Set(await call<string[]>(page, "textChunks"));
  if (!appeared.every((chunk) => shown.has(chunk))) return { stays: null, reasonNl: "de content verscheen niet opnieuw bij nog eens aanwijzen" };
  const control = await element.boundingBox();
  const boxes = await call<(Box & { chunk: string })[]>(page, "chunkBoxes", appeared);
  if (!control || boxes.length === 0) return { stays: null, reasonNl: "de plek van het element of van de content is niet bekend" };
  const from = centre(control);
  const content = boxes.reduce((best, box) => (Math.hypot(centre(box).x - from.x, centre(box).y - from.y) < Math.hypot(centre(best).x - from.x, centre(best).y - from.y) ? box : best));
  const viewport = page.viewportSize();
  const route = pointerPath(control, content);
  if (viewport && route.some((point) => point.x < 0 || point.y < 0 || point.x >= viewport.width || point.y >= viewport.height)) return { stays: null, reasonNl: "de content staat buiten het venster" };
  for (const point of route) await page.mouse.move(point.x, point.y);
  await page.waitForTimeout(300);
  const after = new Set(await call<string[]>(page, "textChunks"));
  return { stays: appeared.every((chunk) => after.has(chunk)) };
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
    const pointer = trigger === "hover" && appeared.length > 0 ? await staysUnderPointer(page, target.path, appeared).catch(() => ({ stays: null, reasonNl: "de muis kon niet naar de content bewegen" })) : null;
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
