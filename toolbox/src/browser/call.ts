import type { CDPSession, ElementHandle, Page } from "playwright";
import { hasOwnWorld, ownWorld, protocolOf } from "./world.ts";

/**
 * Whether a library of the toolbox stands on the window as the toolbox leaves it: fixed and frozen (#143).
 * Evaluated in the page, so it names nothing from outside itself.
 */
export const fixedOnWindow = (name: string): boolean => {
  const own = Object.getOwnPropertyDescriptor(window, name);
  return own !== undefined && "value" in own && !own.writable && !own.configurable && typeof own.value === "object" && own.value !== null && Object.isFrozen(own.value);
};

/** Whether a frame has the in-page library as the toolbox installed it, and a body to measure. */
export const readableFrame = (): boolean => {
  const own = Object.getOwnPropertyDescriptor(window, "__loep");
  return own !== undefined && "value" in own && !own.writable && !own.configurable && Object.isFrozen(own.value) && document.body !== null;
};

/** What only the library in the page itself knows or does: what the page registered, its timers and clipboard, and the wider text spacing it is given. */
const IN_PAGE = new Set(["freezeListeners", "listenerCounts", "ownListeners", "timerReport", "clipboardWrites", "fullscreenState", "applyTextSpacing", "removeTextSpacing"]);

/**
 * Call a function of the in-page library. Nothing from the toolbox itself exists inside the page.
 * It reads in loep's own world, with built-in functions a script of the page cannot replace (#155);
 * what only the page knows, it asks the library in the page. Where that library is not the one the
 * toolbox fixed to the window, the call is refused (#143).
 */
export function call<T>(page: Page, name: string, ...args: unknown[]): Promise<T> {
  if (!IN_PAGE.has(name) && hasOwnWorld(page)) {
    return ownWorld(page).evaluate(
      ([fn, parameters]) => {
        const library = (window as unknown as { __loep: Record<string, (...values: unknown[]) => unknown> & { watched: () => boolean } }).__loep;
        if (!library.watched()) throw new Error("window.__loep is niet de bibliotheek die loep in de pagina zette; wat ermee zou worden gemeten, kan niet worden vastgesteld");
        return library[fn as string]!(...(parameters as unknown[]));
      },
      [name, args] as const,
    ) as Promise<T>;
  }
  return page.evaluate(
    ([fn, parameters]) => {
      const own = Object.getOwnPropertyDescriptor(window, "__loep");
      if (own === undefined || !("value" in own) || own.writable || own.configurable || !Object.isFrozen(own.value)) throw new Error("window.__loep is niet de bibliotheek die loep in de pagina zette; wat ermee zou worden gemeten, kan niet worden vastgesteld");
      return (own.value as Record<string, (...values: unknown[]) => unknown>)[fn as string]!(...(parameters as unknown[]));
    },
    [name, args],
  ) as Promise<T>;
}

/** Handle to an element that the in-page library registered under a reference number. */
export async function handleFor(page: Page, ref: number): Promise<ElementHandle<HTMLElement> | null> {
  const handle = await page.evaluateHandle((index) => (window as unknown as { __loep: { registry: Element[] } }).__loep.registry[index] ?? null, ref);
  return handle.asElement() as ElementHandle<HTMLElement> | null;
}

/** The thumb of a slider as the browser draws it. */
export interface Thumb {
  /** Its box, from the top left corner of the box of the slider. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** The colours of the border, outline and shadows in its style, red, green, blue and opacity; they can be too thin or too faint to read from the pixels. */
  lines: [number, number, number, number][];
  /** How far outside its box a shadow or outline can reach, at most. */
  reach: number;
  /** Its style draws something whose colours cannot be read from it, such as an image. */
  unread: boolean;
}

const THUMB_GROUP = "loep-thumb";

/** What the style of the thumb draws, or null when that is nothing. Run in loep's own world with the thumb as `this`, so it names nothing from outside itself. */
const thumbStyle = `function () {
  if (!this.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return null;
  const style = getComputedStyle(this);
  const sides = ["borderTop", "borderRight", "borderBottom", "borderLeft", "outline"].filter((side) => parseFloat(style[side + "Width"]) > 0 && style[side + "Style"] !== "none");
  const effects = [style.boxShadow, style.filter].filter((value) => value !== "none").join(" ");
  const text = sides.map((side) => style[side + "Color"]).join(" ") + " " + effects;
  const lines = [...text.matchAll(/rgba?\\(([^)]*)\\)/g)].map((match) => match[1].split(",").map(Number)).map(([r, g, b, a = 1]) => [r, g, b, a]).filter((line) => line[3] > 0);
  const image = style.backgroundImage !== "none" || style.borderImageSource !== "none" || style.maskImage !== "none" || style.clipPath !== "none";
  // Another notation than rgb(), or an effect other than a shadow, such as a blur or an inverted colour.
  const other = /(^|[^a-z])(color|lab|lch|oklab|oklch|color-mix)\\(/.test(text) || style.filter.replace(/drop-shadow\\((?:[^()]|\\([^()]*\\))*\\)/g, "").replace("none", "").trim() !== "";
  if (style.appearance === "none" && !image && lines.length === 0 && !other && /^rgba\\(.*, 0\\)$/.test(style.backgroundColor)) return null;
  const lengths = [...effects.matchAll(/(-?[\\d.]+)px/g)].reduce((sum, match) => sum + Math.abs(Number(match[1])), 0);
  const outline = sides.includes("outline") ? parseFloat(style.outlineWidth) + Math.max(0, parseFloat(style.outlineOffset)) : 0;
  return { lines, reach: Math.ceil(lengths + outline), unread: image || other };
}`;

type ProtocolNode = Awaited<ReturnType<typeof nodeOf>>;

const nodeOf = async (cdp: CDPSession, objectId: string) => (await cdp.send("DOM.describeNode", { objectId, depth: -1, pierce: true })).node;

/** The box of a quad; null when it does not stand straight, such as for a slider that is turned a little: its box is then not its shape. */
function straight(quad: number[]): { x: number; y: number; width: number; height: number } | null {
  const xs = quad.filter((_value, index) => index % 2 === 0);
  const ys = quad.filter((_value, index) => index % 2 === 1);
  const [x, y, right, bottom] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  const onEdge = (value: number, edges: number[]): boolean => edges.some((edge) => Math.abs(value - edge) < 0.5);
  if (!xs.every((value) => onEdge(value, [x, right])) || !ys.every((value) => onEdge(value, [y, bottom])) || right <= x || bottom <= y) return null;
  return { x, y, width: right - x, height: bottom - y };
}

/**
 * Where the browser draws the thumb of an `<input type="range">`, and what its style draws. The
 * thumb is in the part of the input that only the browser sees, so a script cannot find it, and
 * its place follows from neither the value nor the style alone. Null when it cannot be read or
 * is not drawn.
 */
export async function nativeThumb(page: Page, path: string[], box: { width: number; height: number }): Promise<Thumb | null> {
  const protocol = await protocolOf(page);
  if (!protocol) return null;
  const { session: cdp, contextId } = protocol;
  const { result } = await cdp.send("Runtime.evaluate", { expression: `window.__loep.resolve(${JSON.stringify(path)})`, contextId, objectGroup: THUMB_GROUP });
  if (!result.objectId) return null;
  try {
    const find = (node: ProtocolNode): ProtocolNode | null => {
      const attributes = node.attributes ?? [];
      if (attributes.some((name, index) => index % 2 === 0 && name === "id" && attributes[index + 1] === "thumb")) return node;
      for (const child of node.children ?? []) {
        const found = find(child);
        if (found) return found;
      }
      return null;
    };
    const root = (await nodeOf(cdp, result.objectId)).shadowRoots?.find((entry) => entry.shadowRootType === "user-agent");
    const thumb = root && find(root);
    if (!thumb) return null;
    const { object } = await cdp.send("DOM.resolveNode", { backendNodeId: thumb.backendNodeId, objectGroup: THUMB_GROUP, executionContextId: contextId });
    const style = (await cdp.send("Runtime.callFunctionOn", { objectId: object.objectId!, functionDeclaration: thumbStyle, returnByValue: true })).result.value as Pick<Thumb, "lines" | "reach" | "unread"> | null | undefined;
    if (!style) return null;
    const inner = straight((await cdp.send("DOM.getBoxModel", { backendNodeId: thumb.backendNodeId })).model.border);
    const outer = straight((await cdp.send("DOM.getBoxModel", { objectId: result.objectId })).model.border);
    if (!inner || !outer) return null;
    // Both are in pixels of the window of the session, which for an embedded frame that is scaled are not the pixels of the frame.
    const scale = { x: box.width / outer.width, y: box.height / outer.height };
    return { ...style, x: (inner.x - outer.x) * scale.x, y: (inner.y - outer.y) * scale.y, width: inner.width * scale.x, height: inner.height * scale.y };
  } catch {
    return null;
  } finally {
    await cdp.send("Runtime.releaseObjectGroup", { objectGroup: THUMB_GROUP }).catch(() => undefined);
  }
}

export interface AxInfo {
  role: string | null;
  name: string | null;
  description: string | null;
  ignored: boolean;
  properties: Record<string, unknown>;
}

/** What assistive technology gets for an element, straight from the browser's accessibility tree. */
export async function axInfo(cdp: CDPSession, ref: number): Promise<AxInfo | null> {
  const { result } = await cdp.send("Runtime.evaluate", { expression: `window.__loep.registry[${ref}]` });
  if (!result.objectId) return null;
  try {
    const { nodes } = await cdp.send("Accessibility.getPartialAXTree", { objectId: result.objectId, fetchRelatives: false });
    const node = nodes[0];
    if (!node) return null;
    return {
      role: (node.role?.value as string | undefined) ?? null,
      name: (node.name?.value as string | undefined) ?? null,
      description: (node.description?.value as string | undefined) ?? null,
      ignored: node.ignored,
      properties: Object.fromEntries((node.properties ?? []).map((property) => [property.name, property.value.value])),
    };
  } catch {
    return null;
  } finally {
    await cdp.send("Runtime.releaseObject", { objectId: result.objectId }).catch(() => undefined);
  }
}
