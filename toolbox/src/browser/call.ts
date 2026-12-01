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

const THUMB_GROUP = "loep-thumb";

/** Whether the browser or a style sheet paints the thumb. Run in loep's own world with the thumb as `this`, so it names nothing from outside itself. */
const thumbIsDrawn = `function () {
  if (!this.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false;
  const style = getComputedStyle(this);
  if (style.appearance !== "none" || style.backgroundImage !== "none" || style.boxShadow !== "none") return true;
  const line = ["borderTop", "borderRight", "borderBottom", "borderLeft", "outline"].some((part) => parseFloat(style[part + "Width"]) > 0 && style[part + "Style"] !== "none" && !/^rgba\\(.*, 0\\)$/.test(style[part + "Color"]));
  return line || !/^rgba\\(.*, 0\\)$/.test(style.backgroundColor);
}`;

type ProtocolNode = Awaited<ReturnType<typeof nodeOf>>;

const nodeOf = async (cdp: CDPSession, objectId: string) => (await cdp.send("DOM.describeNode", { objectId, depth: -1, pierce: true })).node;

/**
 * Where the browser draws the thumb of an `<input type="range">`: its box, from the top left corner
 * of the box of the input. The thumb is in the part of the input that only the browser sees, so a
 * script cannot find it, and its place follows from neither the value nor the style alone. Null
 * when it cannot be read.
 */
export async function nativeThumb(page: Page, path: string[], box: { width: number; height: number }): Promise<{ x: number; y: number; width: number; height: number } | null> {
  const protocol = await protocolOf(page);
  if (!protocol) return null;
  const { session: cdp, contextId } = protocol;
  const { result } = await cdp.send("Runtime.evaluate", { expression: `window.__loep.resolve(${JSON.stringify(path)})`, contextId });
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
    const bounds = (quad: number[]): { x: number; y: number; width: number; height: number } => {
      const [xs, ys] = [0, 1].map((axis) => quad.filter((_value, index) => index % 2 === axis)) as [number[], number[]];
      return { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
    };
    // A thumb the page made transparent, often to draw its own behind it: the colours at its place are not its colours.
    const { object } = await cdp.send("DOM.resolveNode", { backendNodeId: thumb.backendNodeId, objectGroup: THUMB_GROUP, executionContextId: contextId });
    const drawn = await cdp.send("Runtime.callFunctionOn", { objectId: object.objectId!, functionDeclaration: thumbIsDrawn, returnByValue: true });
    if (drawn.result.value !== true) return null;
    const inner = bounds((await cdp.send("DOM.getBoxModel", { backendNodeId: thumb.backendNodeId })).model.border);
    const outer = bounds((await cdp.send("DOM.getBoxModel", { objectId: result.objectId })).model.border);
    if (inner.width <= 0 || inner.height <= 0 || outer.width <= 0 || outer.height <= 0) return null;
    // Both are in pixels of the window of the session, which for an embedded frame that is scaled are not the pixels of the frame.
    const scale = { x: box.width / outer.width, y: box.height / outer.height };
    return { x: (inner.x - outer.x) * scale.x, y: (inner.y - outer.y) * scale.y, width: inner.width * scale.x, height: inner.height * scale.y };
  } catch {
    return null;
  } finally {
    await cdp.send("Runtime.releaseObjectGroup", { objectGroup: THUMB_GROUP }).catch(() => undefined);
    await cdp.send("Runtime.releaseObject", { objectId: result.objectId }).catch(() => undefined);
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
