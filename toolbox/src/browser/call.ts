import type { CDPSession, ElementHandle, Page } from "playwright";
import { hasOwnWorld, ownWorld } from "./world.ts";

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

export interface AxInfo {
  role: string | null;
  name: string | null;
  description: string | null;
  ignored: boolean;
  properties: Record<string, unknown>;
}

const fullAxTree = (cdp: CDPSession) => cdp.send("Accessibility.getFullAXTree");
type AxNode = Awaited<ReturnType<typeof fullAxTree>>["nodes"][number];

const axInfoOf = (node: AxNode): AxInfo => ({
  role: (node.role?.value as string | undefined) ?? null,
  name: (node.name?.value as string | undefined) ?? null,
  description: (node.description?.value as string | undefined) ?? null,
  ignored: node.ignored,
  properties: Object.fromEntries((node.properties ?? []).map((property) => [property.name, property.value.value])),
});

/** Index one accessibility tree by backend DOM node ID. Missing or ambiguous nodes can use axInfo. */
export async function fullAxInfo(cdp: CDPSession, refs: number[]): Promise<Map<number, AxInfo>> {
  const found = new Map<number, AxInfo>();
  const group = "loep-ax-batch";
  try {
    const { nodes } = await fullAxTree(cdp);
    const byId = new Map<number, AxInfo | null>();
    for (const node of nodes) {
      const id = node.backendDOMNodeId;
      if (id !== undefined) byId.set(id, byId.has(id) ? null : axInfoOf(node));
    }
    const { result } = await cdp.send("Runtime.evaluate", { expression: `${JSON.stringify(refs)}.map(index=>window.__loep.registry[index])`, objectGroup: group });
    if (!result.objectId) return found;
    const properties = await cdp.send("Runtime.getProperties", { objectId: result.objectId, ownProperties: true });
    const objects = properties.result.filter(({ name, value }) => /^\d+$/.test(name) && value?.objectId !== undefined);
    for (let begin = 0; begin < objects.length; begin += 32) {
      await Promise.all(objects.slice(begin, begin + 32).map(async ({ name, value }) => {
        const element = await cdp.send("DOM.describeNode", { objectId: value!.objectId! }).catch(() => null);
        const ax = element && byId.get(element.node.backendNodeId);
        if (ax) found.set(refs[Number(name)]!, ax);
      }));
    }
    return found;
  } catch {
    return found;
  } finally {
    await cdp.send("Runtime.releaseObjectGroup", { objectGroup: group }).catch(() => undefined);
  }
}

/** What assistive technology gets for an element, straight from the browser's accessibility tree. */
export async function axInfo(cdp: CDPSession, ref: number): Promise<AxInfo | null> {
  const { result } = await cdp.send("Runtime.evaluate", { expression: `window.__loep.registry[${ref}]` });
  if (!result.objectId) return null;
  try {
    const { nodes } = await cdp.send("Accessibility.getPartialAXTree", { objectId: result.objectId, fetchRelatives: false });
    return nodes[0] ? axInfoOf(nodes[0]) : null;
  } catch {
    return null;
  } finally {
    await cdp.send("Runtime.releaseObject", { objectId: result.objectId }).catch(() => undefined);
  }
}
