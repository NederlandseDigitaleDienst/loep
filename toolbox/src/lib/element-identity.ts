/**
 * Telling the same element apart across separate loads of a page and the states opened on it, and
 * telling whether a Tab walk in a state says anything about that state.
 *
 * A path from the in-page library counts siblings (`div:nth-of-type(3)`), so a window that a state
 * adds to the page shifts the paths of everything after it. A path is therefore no identity across
 * loads. Neither is the accessibility tree: when a modal dialog opens, Chrome marks the rest of the
 * page as ignored, so the same element of the page then has role "none" and no name. What an
 * element is comes from the DOM alone: its tag, type, text, label, aria-label, link target, region
 * and its opening tag without generated ids. The path only breaks a tie, and the path of the parent
 * without the sibling counts stands in for the text of an element that has none.
 */

/** What the helpers need of an element as the in-page library records it. Only DOM properties count. */
export interface IdentifiableElement {
  tag: string;
  path: string[];
  text: string;
  /** The opening tag, for clickables. */
  html?: string;
  href?: string | null;
  type?: string | null;
  labelText?: string | null;
  ariaLabel?: string | null;
  region?: string | null;
}

/** Characters of the opening tag that count: enough for the class and the attributes that say what it is. */
const OPENING_TAG_PREFIX = 120;
/** Characters of a text that count. */
const TEXT_LENGTH = 80;

export const elementPath = (element: { path: string[] }): string => element.path.join(" >>> ");

const normalised = (text: string | null | undefined): string => (text ?? "").replace(/\s+/g, " ").trim().toLowerCase().slice(0, TEXT_LENGTH);

/** Attributes whose value a framework often generates anew on every load: `:r3:`, `ember412`, `a1b2c3d4`. */
const ID_ATTRIBUTES = /\b(id|for|aria-controls|aria-labelledby|aria-describedby|aria-owns|aria-activedescendant)="([^"]*)"/g;
const GENERATED = /\d{2,}|:|[0-9a-f]{6,}/i;

/** The opening tag with generated ids blanked, cut to the part that counts. */
export function openingTagShape(html: string | null | undefined): string {
  return (html ?? "").replace(ID_ATTRIBUTES, (whole, name: string, value: string) => (GENERATED.test(value) ? `${name}=""` : whole)).slice(0, OPENING_TAG_PREFIX);
}

/** What an element says in the DOM: its text, label or aria-label, normalised. Empty when it has none. */
export function domName(element: IdentifiableElement): string {
  return normalised(element.text) || normalised(element.labelText) || normalised(element.ariaLabel);
}

/** The path of the parent without the sibling counts: what stays the same when an element is added beside it. */
export function parentShape(element: { path: string[] }): string {
  const full = elementPath(element);
  const cut = Math.max(full.lastIndexOf(" > "), full.lastIndexOf(" >>> "));
  return (cut < 0 ? "" : full.slice(0, cut)).replace(/:nth-of-type\(\d+\)/g, "");
}

/**
 * The key of an element across loads, from the DOM only: tag, type, text, label, aria-label, link
 * target, region and the opening tag without generated ids. An element that says nothing (a close
 * button with only a cross) adds the shape of its parent, so the cross of a cookie banner is not
 * taken for the cross of a dialog. Identical elements share the key: count them (`newInState`).
 */
export function contentKey(element: IdentifiableElement): string {
  const parts = [element.tag, element.type ?? "", normalised(element.text), normalised(element.labelText), normalised(element.ariaLabel), element.href ?? "", element.region ?? "", openingTagShape(element.html)];
  return (domName(element) ? parts : [...parts, parentShape(element)]).join("|");
}

/** The key with the path as tie-breaker, for elements that share a content key on one load. */
export const contentKeyAt = (element: IdentifiableElement): string => `${contentKey(element)}|${elementPath(element)}`;

/**
 * The key of an element at its place with what it says: the same element when its class or another
 * attribute changed as the state opened. Null for an element that says nothing, since at a shifted
 * path an empty element would match another empty one.
 */
export function placeKey(element: IdentifiableElement): string | null {
  const name = domName(element);
  return name ? `${elementPath(element)}|${element.tag}|${name}` : null;
}

/** What a page had when it loaded, counted per key, for comparing the elements of a state opened on it. */
export interface OnLoadIndex {
  content: Map<string, number>;
  place: Map<string, number>;
  paths: Set<string>;
}

const count = (map: Map<string, number>, key: string | null): void => {
  if (key !== null) map.set(key, (map.get(key) ?? 0) + 1);
};

export function indexOnLoad(elements: Iterable<IdentifiableElement>): OnLoadIndex {
  const index: OnLoadIndex = { content: new Map(), place: new Map(), paths: new Set() };
  for (const element of elements) {
    count(index.content, contentKey(element));
    count(index.place, placeKey(element));
    index.paths.add(elementPath(element));
  }
  return index;
}

/** Several pages as one, for a state opened on a page outside the sample: per key the most any of them had. */
export function mergeOnLoad(indexes: Iterable<OnLoadIndex>): OnLoadIndex {
  const merged: OnLoadIndex = { content: new Map(), place: new Map(), paths: new Set() };
  for (const index of indexes) {
    for (const [key, n] of index.content) merged.content.set(key, Math.max(merged.content.get(key) ?? 0, n));
    for (const [key, n] of index.place) merged.place.set(key, Math.max(merged.place.get(key) ?? 0, n));
    for (const path of index.paths) merged.paths.add(path);
  }
  return merged;
}

/** Whether an element stands at a path the page did not have: a window added to the page, not a sibling that shifted. */
export const atNewPlace = (element: { path: string[] }, page: OnLoadIndex): boolean => !page.paths.has(elementPath(element));

/**
 * The elements of a state that its own page did not have when it loaded. Identical elements are
 * counted: of five "Lees meer" links in a state where the page had four, one is new, and which one
 * does not depend on paths that shifted. Among identical ones, those at a place the page did not
 * have count as the new ones first. What is left is matched by place and text, for an element whose
 * class changed as the state opened. The order of the state is kept.
 */
export function newInState<T extends IdentifiableElement>(elements: T[], page: OnLoadIndex): T[] {
  const content = new Map(page.content);
  const place = new Map(page.place);
  const take = (map: Map<string, number>, key: string | null): boolean => {
    const left = key === null ? 0 : (map.get(key) ?? 0);
    if (left <= 0) return false;
    map.set(key!, left - 1);
    return true;
  };
  // Elements at a known place claim the page's copies first, so the surplus falls on the new places.
  const order = [...elements.keys()].sort((a, b) => Number(atNewPlace(elements[a]!, page)) - Number(atNewPlace(elements[b]!, page)) || a - b);
  const known = new Set<number>();
  for (const i of order) if (take(content, contentKey(elements[i]!))) known.add(i);
  for (const i of order) if (!known.has(i) && take(place, placeKey(elements[i]!))) known.add(i);
  return elements.filter((_, i) => !known.has(i));
}

/** Whether one element of a state was not on its own page when that page loaded. */
export const isNewInState = (element: IdentifiableElement, page: OnLoadIndex): boolean => newInState([element], page).length === 1;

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
