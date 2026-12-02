import type { BrowserContext } from "playwright";

/**
 * A context that holds back everything a page says over a socket, whatever its origin: also a write origin of a
 * test environment, where a frame would otherwise go through the budget for sending. A probe that acts on a field
 * the page may check by itself (the paste of 3.3.8) holds the context while it acts, so that no check reaches the site.
 */
const holding = new WeakMap<BrowserContext, { frames: number; connections: number; holders: number }>();

/** Start holding back every socket frame of `context`; the returned count grows with each frame held. Each hold needs its own release. */
export function holdSockets(context: BrowserContext): { frames: number; connections: number } {
  const count = holding.get(context) ?? { frames: 0, connections: 0, holders: 0 };
  count.holders++;
  holding.set(context, count);
  return count;
}

/** Release one hold on `context`: the frames pass again only when no hold is left, so two probes cannot end each other's hold. */
export function releaseSockets(context: BrowserContext): void {
  const count = holding.get(context);
  if (!count) return;
  count.holders--;
  if (count.holders <= 0) holding.delete(context);
}

/** Whether `context` is held now, without counting anything. */
export function isHeld(context: BrowserContext): boolean {
  return holding.has(context);
}

/** Whether a socket the page opens in `context` is refused now, before it connects: even its handshake can carry a code in its address. A refused socket is counted. */
export function holdsConnection(context: BrowserContext): boolean {
  const count = holding.get(context);
  if (!count) return false;
  count.connections++;
  return true;
}

/** Whether a frame the page sends over a socket of `context` is held back now; a held frame is counted. */
export function holdsFrame(context: BrowserContext): boolean {
  const count = holding.get(context);
  if (!count) return false;
  count.frames++;
  return true;
}
