import type { BrowserContext } from "playwright";

/**
 * A context that holds back everything a page says over a socket, whatever its origin: also a write origin of a
 * test environment, where a frame would otherwise go through the budget for sending. A probe that acts on a field
 * the page may check by itself (the paste of 3.3.8) holds the context while it acts, so that no check reaches the site.
 */
const holding = new WeakMap<BrowserContext, { frames: number }>();

/** Start holding back every socket frame of `context`; the returned count grows with each frame held. */
export function holdSockets(context: BrowserContext): { frames: number } {
  const count = holding.get(context) ?? { frames: 0 };
  holding.set(context, count);
  return count;
}

/** Stop holding back the socket frames of `context`. */
export function releaseSockets(context: BrowserContext): void {
  holding.delete(context);
}

/** Whether a frame the page sends over a socket of `context` is held back now; a held frame is counted. */
export function holdsFrame(context: BrowserContext): boolean {
  const count = holding.get(context);
  if (!count) return false;
  count.frames++;
  return true;
}
