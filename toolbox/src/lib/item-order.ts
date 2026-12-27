/*
 * The order of items that come back on several pages (WCAG 3.2.3, 3.2.6): whether two lists put what
 * they share in the same order, and which items changed place. Lists may gain and lose items; only
 * the order of what they share counts.
 */

/** An ordered list of items, and where it stands. */
export interface OrderVariant {
  items: string[];
  pages: string[];
}

/** Two lists are the same navigation when they share more than this part of the shorter one. */
const SHARED_PART = 0.5;

/** Whether the items two lists share stand in the same order in both. */
export function sameRelativeOrder(first: string[], second: string[]): boolean {
  const shared = new Set(first.filter((item) => second.includes(item)));
  const only = (list: string[]): string => JSON.stringify([...new Set(list.filter((item) => shared.has(item)))]);
  return only(first) === only(second);
}

/** The items that stand once in a list: one that stands there twice has no single place to compare. */
const once = (list: string[]): string[] => list.filter((item) => item !== "" && list.indexOf(item) === list.lastIndexOf(item));

/**
 * The items that changed place between two lists: what is left when the longest part that keeps its
 * order is taken out, so of eight items of which one moved, that one. Of two items that changed
 * places neither can be called the one that moved: both are given.
 */
export function movedItems(first: string[], second: string[]): string[] {
  const there = once(second);
  const shared = once(first).filter((item) => there.includes(item));
  const at = shared.map((item) => there.indexOf(item));
  // Longest increasing subsequence; the lists are the items of one region, so the simple form will do.
  const length = at.map(() => 1);
  const before = at.map(() => -1);
  for (let i = 0; i < at.length; i++) {
    for (let j = 0; j < i; j++) if (at[j]! < at[i]! && length[j]! + 1 > length[i]!) [length[i], before[i]] = [length[j]! + 1, j];
  }
  const longest = Math.max(0, ...length);
  if (longest === shared.length) return [];
  if (shared.length === 2) return shared;
  const kept = new Set<number>();
  for (let i = length.indexOf(longest); i !== -1; i = before[i]!) kept.add(i);
  return shared.filter((_, index) => !kept.has(index));
}

/** Whether two lists are one navigation with items more or less, and not two lists that share a name or two. */
export function sameNavigation(first: string[], second: string[]): boolean {
  const [a, b] = [new Set(first), new Set(second)];
  const shared = [...a].filter((item) => b.has(item)).length;
  return shared >= 2 && shared > Math.min(a.size, b.size) * SHARED_PART;
}

export interface OrderChange {
  moved: string[];
  /** The pages with the usual order, and those with another. */
  usual: OrderVariant;
  other: OrderVariant;
}

/**
 * The first pair of variants whose shared items stand in another order, with every item that moved in
 * any pair, and on each side the pages that differ from the other in the same way. The variant on the most pages is the usual
 * one. Null when every pair keeps its order.
 */
export function orderChange(variants: OrderVariant[], comparable: (first: string[], second: string[]) => boolean = sameNavigation): OrderChange | null {
  const sorted = [...variants].sort((a, b) => b.pages.length - a.pages.length);
  let change: OrderChange | null = null;
  for (const [index, usual] of sorted.entries()) {
    for (const other of sorted.slice(index + 1)) {
      if (!comparable(usual.items, other.items)) continue;
      const moved = movedItems(usual.items, other.items);
      if (moved.length === 0) continue;
      if (!change) change = { moved, usual: { ...usual }, other: { ...other } };
      else {
        change.moved = [...new Set([...change.moved, ...moved])];
        if (usual.items === change.usual.items) change.other.pages = [...new Set([...change.other.pages, ...other.pages])];
        else if (other.items === change.other.items) change.usual.pages = [...new Set([...change.usual.pages, ...usual.pages])];
      }
    }
  }
  return change;
}
