/**
 * Telling the same element apart across separate loads of a page and the states opened on it, and
 * telling whether a Tab walk in a state says anything about that state.
 *
 * A path from the in-page library counts siblings (`div:nth-of-type(3)`), so a window that a state
 * adds to the page shifts the paths of everything after it. A path is therefore no identity across
 * loads: what an element is comes from its tag, its name or text, its link target and its opening
 * tag. The path only breaks a tie, and the path of the parent without the sibling counts stands in
 * for the text of an element that has none.
 */

/** What the helpers need of an element as the in-page library records it. */
export interface IdentifiableElement {
  tag: string;
  path: string[];
  text: string;
  /** The opening tag, for clickables. */
  html?: string;
  href?: string | null;
  ax?: { name?: string | null } | null;
}

/** Characters of the opening tag that count: enough for the class and the attributes that say what it is. */
const OPENING_TAG_PREFIX = 120;
/** Characters of the name or text that count. */
const NAME_LENGTH = 80;

export const elementPath = (element: { path: string[] }): string => element.path.join(" >>> ");

const normalised = (text: string | null | undefined): string => (text ?? "").replace(/\s+/g, " ").trim().toLowerCase().slice(0, NAME_LENGTH);

/** The accessible name, or the visible text when the name is empty, normalised. Empty when the element has neither. */
export function nameOrText(element: IdentifiableElement): string {
  return normalised(element.ax?.name) || normalised(element.text);
}

/** The path of the parent without the sibling counts: what stays the same when an element is added beside it. */
export function parentShape(element: { path: string[] }): string {
  const full = elementPath(element);
  const cut = Math.max(full.lastIndexOf(" > "), full.lastIndexOf(" >>> "));
  return (cut < 0 ? "" : full.slice(0, cut)).replace(/:nth-of-type\(\d+\)/g, "");
}

/**
 * The key of an element across loads: tag, name or text, link target and the start of the opening
 * tag. An element without name and text (a close button with only a cross) adds the shape of its
 * parent, so the cross of a cookie banner is not taken for the cross of a dialog.
 */
export function contentKey(element: IdentifiableElement): string {
  const name = nameOrText(element);
  const parts = [element.tag, name, element.href ?? "", (element.html ?? "").slice(0, OPENING_TAG_PREFIX)];
  return (name ? parts : [...parts, parentShape(element)]).join("|");
}

/** The key with the path as tie-breaker, for elements that share a content key on one load. */
export const contentKeyAt = (element: IdentifiableElement): string => `${contentKey(element)}|${elementPath(element)}`;

/**
 * The keys under which an element counts as one that was there already: its content key, and for
 * an element with a name or text also its place with that name (a class or attribute can change
 * when a state opens). An element without name or text has no place key: at a shifted path, an
 * empty element would match another empty one.
 */
export function identityKeys(element: IdentifiableElement): string[] {
  const name = nameOrText(element);
  return name ? [`content:${contentKey(element)}`, `place:${elementPath(element)}|${element.tag}|${name}`] : [`content:${contentKey(element)}`];
}

/** What a page had when it loaded, for comparing the elements of a state opened on it. */
export interface OnLoadIndex {
  keys: Set<string>;
  paths: Set<string>;
}

export function indexOnLoad(elements: Iterable<IdentifiableElement>): OnLoadIndex {
  const index: OnLoadIndex = { keys: new Set(), paths: new Set() };
  for (const element of elements) {
    for (const key of identityKeys(element)) index.keys.add(key);
    index.paths.add(elementPath(element));
  }
  return index;
}

/** Several pages as one: for a state opened on a page outside the sample. */
export function mergeOnLoad(indexes: Iterable<OnLoadIndex>): OnLoadIndex {
  const merged: OnLoadIndex = { keys: new Set(), paths: new Set() };
  for (const index of indexes) {
    for (const key of index.keys) merged.keys.add(key);
    for (const path of index.paths) merged.paths.add(path);
  }
  return merged;
}

/** Whether an element of a state was not on its own page when that page loaded. */
export function isNewInState(element: IdentifiableElement, page: OnLoadIndex): boolean {
  return !identityKeys(element).some((key) => page.keys.has(key));
}

/** Whether a new element stands at a path the page did not have: a window added to the page, not a sibling that shifted. */
export const atNewPlace = (element: { path: string[] }, page: OnLoadIndex): boolean => !page.paths.has(elementPath(element));

/** The Tab walk forward in a state, as `tabwalk.json` of the state records it. */
export interface StateTabWalk {
  outcome: string;
  /** Absent in older runs. */
  completedBy?: "back-at-first-stop" | "left-document";
  /** Whether the state still held just before and just after the walk; null without a postcondition, absent in older runs. */
  stateStillReachedBefore?: boolean | null;
  stateStillReachedAfterwards?: boolean | null;
}

/** The walks back with Shift+Tab and the arrow keys in a state, from a second opening (`focus-covered.json`). */
export interface StateBackWalks {
  walks: { key: string; outcome: string }[];
  stateStillReachedAfterwards?: boolean | null;
}

export interface StateWalkValidity {
  /** The stops of the walk forward are stops of the state: it held before and after the walk. */
  forwardValid: boolean;
  /** The same for the walks back. */
  backValid: boolean;
  /** Between them, the walks saw all of the state: an element they did not reach is no Tab stop there. */
  sawAll: boolean;
  /** Why not, in Dutch for the dossier; null when the walks saw all. */
  reasonNl: string | null;
}

const COMPLETED = new Set(["completed", "focus-lost-continued"]);

/**
 * What the Tab walks in a state are worth. The walk forward starts where focus was after opening,
 * not at the top, so one that left the document saw only what came after its start; it saw all of
 * the state when it came back to its first stop, or when a walk back with Shift+Tab also went
 * round. A walk after which the state was gone, or that started when it was gone already, walked
 * the page: its stops say nothing about the state. `heldBeforeFallback` is for older runs whose
 * walk does not say whether the state held: whether it held after the measurement just before.
 */
export function stateWalkValidity(forward: StateTabWalk | undefined, back: StateBackWalks | undefined, heldBeforeFallback?: boolean | null): StateWalkValidity {
  const heldBefore = forward?.stateStillReachedBefore !== undefined ? forward.stateStillReachedBefore : heldBeforeFallback;
  const forwardValid = forward !== undefined && heldBefore !== false && forward.stateStillReachedAfterwards !== false;
  const backValid = back !== undefined && back.stateStillReachedAfterwards !== false;
  const result = (sawAll: boolean, reasonNl: string | null): StateWalkValidity => ({ forwardValid, backValid, sawAll, reasonNl });
  if (!forward) return result(false, "in deze toestand is niet met Tab gelopen");
  if (!forwardValid) return result(false, "de toestand was voor of na de Tab-loop niet meer open");
  if (!COMPLETED.has(forward.outcome)) return result(false, `de Tab-loop eindigde met ${forward.outcome}`);
  if (forward.completedBy === "back-at-first-stop") return result(true, null);
  if (forward.completedBy === undefined) return result(false, "de Tab-loop zegt niet hoe hij rond ging (oudere run)");
  if (backValid && back!.walks.some((walk) => walk.key === "Shift+Tab" && COMPLETED.has(walk.outcome))) return result(true, null);
  return result(false, "de Tab-loop verliet het document vanaf het midden en de loop terug met Shift+Tab ging niet rond");
}

/**
 * The stops of a walk in a state without those that are stops of the default walk of the same
 * page: what is left is what the state added, where a walk that wandered out of the state into the
 * page has stops of the page as it always is.
 */
export function withoutPageStops<T extends IdentifiableElement>(stateStops: T[], pageStops: Iterable<IdentifiableElement>): T[] {
  const onPage = new Set<string>();
  for (const stop of pageStops) onPage.add(contentKey(stop));
  return stateStops.filter((stop) => !onPage.has(contentKey(stop)));
}
