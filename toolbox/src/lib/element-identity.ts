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
  /** What names it without text of its own, from the DOM: aria-labelledby, title, the alt or label of an icon inside it. */
  domLabel?: string | null;
  region?: string | null;
  /** The name attribute of a form field. */
  name?: string | null;
  autocomplete?: string | null;
}

/** Characters of the opening tag that count: enough for the class and the attributes that say what it is. */
const OPENING_TAG_PREFIX = 120;
/** Characters of a text that count. */
const TEXT_LENGTH = 80;

/** A number in a text or an id changes between loads (a count, a date, `ember412`, `:r3:`, `ui-id-5`): every run of digits counts as 0. */
const digitsAsZero = (text: string): string => text.replace(/\d+/g, "0");

/** The path with the digits in its ids set to 0; the sibling counts stay, they are the place. */
export function elementPath(element: { path: string[] }): string {
  return element.path.map((chain) => chain.split(" > ").map((part) => (part.startsWith("#") ? digitsAsZero(part) : part)).join(" > ")).join(" >>> ");
}

const normalised = (text: string | null | undefined): string => digitsAsZero((text ?? "").replace(/\s+/g, " ").trim().toLowerCase()).slice(0, TEXT_LENGTH);

/** Attributes that say how an element is now, not what it is, and the ones a framework numbers itself. */
const STATE_ATTRIBUTES = /\s(style|aria-expanded|aria-pressed|aria-selected|aria-checked|aria-hidden|aria-current|aria-busy|open|hidden|inert|data-reactid|data-state|data-headlessui-state|data-focus-visible-added|tabindex)(="[^"]*")?(?=[\s>/])/g;
/** Class names that say how an element is now: `is-open`, `has-focus`, `menu-active`, `show`, `in`, `menu--open-left`, `ng-touched`. `btn--show-more` is a name. */
const STATE_WORDS = "open|opened|closed|active|expanded|collapsed|show|shown|visible|selected|current|focus|focused";
const STATE_CLASS = new RegExp(`^(is-|has-)|(^|-)(${STATE_WORDS})$|^in$|^[a-z0-9-]+--(${STATE_WORDS})(-(left|right|up|down))?$|^ng-(touched|untouched|dirty|pristine|valid|invalid)$`);
const ID_ATTRIBUTES = /\b(id|for|aria-controls|aria-labelledby|aria-describedby|aria-owns|aria-activedescendant)="([^"]*)"/g;

/** Whether an id looks made by a framework (`:r3:`, `ember412`, `a1b2c3d4e5`): such a value is blanked. Any digit counts. */
const generated = (value: string): boolean => /:|\d|[0-9a-f]{8,}/i.test(value);
/**
 * Whether a field name looks made by a framework. Stricter than for an id: a person writes digits
 * in a name too (`adres[0][straat]`, `huisnummer2`), so only the patterns of a framework count.
 */
const generatedName = (value: string): boolean => /:|[0-9a-f]{8,}|^(ember|ui-id|mat-input)-?\d+$/i.test(value);
/** A field name as what it says, or empty when it was generated. */
const fieldName = (element: IdentifiableElement): string => (element.name && !generatedName(element.name) ? element.name.toLowerCase() : "");

/**
 * A link target with what changes between loads set to 0: the value of a cache buster or session in
 * the query (`?_=`, `jsessionid`) and runs of 8 digits or more (a timestamp). A fragment a framework
 * made is blanked. The digits of the path stay: `/nieuws/12` is another page than `/nieuws/13`.
 */
export function hrefShape(href: string): string {
  // A fragment a framework made (`#ember412`, `#:r3:`, `#collapse-3f2a1b9c`) is blanked; `#post-17` stays.
  const hash = href.indexOf("#");
  const fragment = hash < 0 ? "" : href.slice(hash + 1);
  const base = hash < 0 ? href : href.slice(0, hash);
  return `${base
    .replace(/;jsessionid=[^?#]*/gi, ";jsessionid=0")
    .replace(/([?&](?:_|jsessionid|sid|phpsessid|cb|ts|timestamp)=)[^&#]*/gi, "$10")
    .replace(/\d{8,}/g, "0")}${hash < 0 ? "" : `#${generatedName(fragment) ? "" : fragment}`}`;
}

/**
 * The opening tag as what the element is: without the attributes that say how it is now (`style`,
 * `aria-expanded`, `hidden`, a class like `is-open`), with generated ids blanked and every number 0.
 */
export function openingTagShape(html: string | null | undefined): string {
  return digitsAsZero(
    (html ?? "")
      .replace(STATE_ATTRIBUTES, "")
      .replace(/\sclass="([^"]*)"/, (_whole, classes: string) => {
        const kept = classes.split(/\s+/).filter((name) => name && !STATE_CLASS.test(name));
        return kept.length > 0 ? ` class="${kept.join(" ")}"` : "";
      })
      .replace(ID_ATTRIBUTES, (whole, name: string, value: string) => (generated(value) ? `${name}=""` : whole)),
  ).slice(0, OPENING_TAG_PREFIX);
}

/**
 * What an element says in the DOM: its text, label, aria-label, or what names it otherwise
 * (aria-labelledby, title, the alt of an image or the label of an icon inside it), normalised.
 * Empty when it has none. Never from the accessibility tree, which is empty behind a modal.
 */
export function domName(element: IdentifiableElement): string {
  return normalised(element.text) || normalised(element.labelText) || normalised(element.ariaLabel) || normalised(element.domLabel);
}

/** @deprecated The accessibility tree no longer counts: use `domName`. */
export const nameOrText = domName;

/** The path of the parent without the sibling counts: what stays the same when an element is added beside it. */
export function parentShape(element: { path: string[] }): string {
  const full = elementPath(element);
  const cut = Math.max(full.lastIndexOf(" > "), full.lastIndexOf(" >>> "));
  return (cut < 0 ? "" : full.slice(0, cut)).replace(/:nth-of-type\(\d+\)/g, "");
}

/**
 * The key of an element across loads, from the DOM only: tag, type, field name and autocomplete,
 * text, label, aria-label, link target, region and the shape of the opening tag. An element that says nothing (a close button
 * with only a cross) adds the shape of its parent. Identical elements share the key: they are
 * counted, not merged (`newInState`, `withoutPageStops`).
 */
export function contentKey(element: IdentifiableElement): string {
  const parts = [element.tag, element.type ?? "", fieldName(element), (element.autocomplete ?? "").toLowerCase(), normalised(element.text), normalised(element.labelText), normalised(element.ariaLabel), normalised(element.domLabel), element.href ? hrefShape(element.href) : "", element.region ?? "", openingTagShape(element.html)];
  return (domName(element) ? parts : [...parts, parentShape(element)]).join("|");
}

/** The key with the path as tie-breaker, for elements that share a content key on one load. */
export const contentKeyAt = (element: IdentifiableElement): string => `${contentKey(element)}|${elementPath(element)}`;

/**
 * The key of an element at its place: the same element when its class or another attribute changed
 * as the state opened. With what it says, or for an element that says nothing with the shape of its
 * opening tag, so that at a shifted path an empty element does not match another empty one. The
 * field name is left out of the key: `newInState` refuses a match when both have a name and the
 * names differ (a next step of a form that puts "factuurstraat" where "straat" was).
 */
export function placeKey(element: IdentifiableElement): string {
  return `${elementPath(element)}|${element.tag}|${domName(element) || openingTagShape(element.html)}`;
}

/** What a page had when it loaded, counted per key, for comparing the elements of a state opened on it. */
export interface OnLoadIndex {
  content: Map<string, number>;
  /** Per place key the field names of the page's elements there, "" for one without. */
  place: Map<string, string[]>;
  paths: Set<string>;
}

const count = (map: Map<string, number>, key: string): void => {
  map.set(key, (map.get(key) ?? 0) + 1);
};

export function indexOnLoad(elements: Iterable<IdentifiableElement>): OnLoadIndex {
  const index: OnLoadIndex = { content: new Map(), place: new Map(), paths: new Set() };
  for (const element of elements) {
    count(index.content, contentKey(element));
    index.place.set(placeKey(element), [...(index.place.get(placeKey(element)) ?? []), fieldName(element)]);
    index.paths.add(elementPath(element));
  }
  return index;
}

/** Several pages as one, for a state opened on a page outside the sample: per key the most any of them had. */
export function mergeOnLoad(indexes: Iterable<OnLoadIndex>): OnLoadIndex {
  const merged: OnLoadIndex = { content: new Map(), place: new Map(), paths: new Set() };
  for (const index of indexes) {
    for (const [key, n] of index.content) merged.content.set(key, Math.max(merged.content.get(key) ?? 0, n));
    for (const [key, names] of index.place) if (names.length > (merged.place.get(key)?.length ?? 0)) merged.place.set(key, names);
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
 * have count as the new ones first. An element whose content the page did not have at all is
 * then matched by place and text, for an element whose class changed as the state opened; a
 * surplus of content the page had is new by definition, also at a place the page had (five
 * "Lees meer" in `#post-12` on the page, a sixth in the state). The order of the state is kept.
 */
export function newInState<T extends IdentifiableElement>(elements: T[], page: OnLoadIndex): T[] {
  const content = new Map(page.content);
  const place = new Map([...page.place].map(([key, names]) => [key, [...names]]));
  const takePlace = (element: IdentifiableElement): boolean => {
    const names = place.get(placeKey(element));
    const own = fieldName(element);
    const at = names?.findIndex((name) => !name || !own || name === own) ?? -1;
    if (at < 0) return false;
    names!.splice(at, 1);
    return true;
  };
  const take = (map: Map<string, number>, key: string): boolean => {
    const left = map.get(key) ?? 0;
    if (left <= 0) return false;
    map.set(key, left - 1);
    return true;
  };
  // Elements at a known place claim the page's copies first, so the surplus falls on the new places.
  const order = [...elements.keys()].sort((a, b) => Number(atNewPlace(elements[a]!, page)) - Number(atNewPlace(elements[b]!, page)) || a - b);
  const known = new Set<number>();
  for (const i of order) {
    // A content match also uses up the page's element at that place, so that no other element claims it by place.
    if (take(content, contentKey(elements[i]!))) {
      known.add(i);
      takePlace(elements[i]!);
    }
  }
  for (const i of order) if (!known.has(i) && !page.content.has(contentKey(elements[i]!)) && takePlace(elements[i]!)) known.add(i);
  return elements.filter((_, i) => !known.has(i));
}

/**
 * Whether one element of a state was not on its own page when that page loaded, looked at alone:
 * it does not count, so of identical elements it says "not new" for each. For the elements of a
 * state together, use `newInState`.
 */
export const isNewInState = (element: IdentifiableElement, page: OnLoadIndex): boolean => newInState([element], page).length === 1;

/** The Tab walk forward in a state, as `tabwalk.json` of the state records it. */
export interface StateTabWalk {
  outcome: string;
  /** Where focus was when the walk began; null on the document itself. */
  initialFocus?: { path: string[] } | null;
  /** Absent in older runs. */
  completedBy?: "back-at-first-stop" | "left-document";
  /** The walk began at the top of the document: the opening left focus nowhere, or on an element that took it no more (#929). */
  startedAtTop?: boolean;
  /** Whether the state still held just before and just after the walk; null without a postcondition, absent in older runs. */
  stateStillReachedBefore?: boolean | null;
  stateStillReachedAfterwards?: boolean | null;
}

/** The walks back with Shift+Tab and the arrow keys in a state, from a second opening (`focus-covered.json`). */
export interface StateBackWalks {
  walks: { key: string; from?: string | null; outcome: string; completedBy?: string }[];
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
 * not at the top, so one that left the document saw only what came after its start. It saw all of
 * the state when it came back to its first stop, when it started at the top (`startedAtTop`) and
 * left the document, or when the walk back with Shift+Tab began at the
 * same place and also left the document: a walk back that ended on a stop it had seen, or did not
 * move, says nothing about what lies before. A walk after which the state was gone, or that started
 * when it was gone already, may have walked the page. `heldBeforeFallback` is for older runs whose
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
  // From the top of the document out of it at the end: every stop of the state lay on the way.
  if (forward.startedAtTop === true && forward.completedBy === "left-document") return result(true, null);
  if (forward.completedBy === undefined) return result(false, "de Tab-loop zegt niet hoe hij rond ging (oudere run)");
  const shiftTab = back?.walks.find((walk) => walk.key === "Shift+Tab");
  // Both sides as `elementPath`, so a generated id in the second opening does not make them differ.
  const start = forward.initialFocus ? elementPath(forward.initialFocus) : null;
  const from = shiftTab?.from ? elementPath({ path: shiftTab.from.split(" >>> ") }) : null;
  if (backValid && shiftTab?.completedBy === "left-document" && from === start) return result(true, null);
  return result(false, "de Tab-loop verliet het document vanaf het midden en de loop terug met Shift+Tab verliet het document niet vanaf dezelfde plek");
}

/**
 * The stops of a walk in a state without those that are stops of the default walk of the same
 * page, counted as in `newInState`: what is left is what the state added, where a walk that wandered out of the state into the
 * page has stops of the page as it always is.
 */
export function withoutPageStops<T extends IdentifiableElement>(stateStops: T[], pageStops: Iterable<IdentifiableElement>): T[] {
  return newInState(stateStops, indexOnLoad(pageStops));
}
