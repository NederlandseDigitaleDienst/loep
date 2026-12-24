import type { Page } from "playwright";
import { call } from "../browser/call.ts";
import { controlKey, type Control } from "../instruments/overflow.ts";
import type { Postcondition } from "../lib/sitemodel.ts";
import type { Step } from "./observations.ts";
import { blockerSteps } from "./daemon.ts";

/**
 * What a recipe changed on its page, recorded once, before and after its own steps. check-site
 * refuses a component recipe that changes nothing but the control it operates, that ends on another
 * page, or whose postcondition is about something else than what changed. The sweep frames the picture
 * of a state on the box of the change, whatever kind of postcondition the recipe has.
 */

/** A box in page coordinates, in CSS pixels. */
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** An element that appeared or disappeared, as the outermost of what changed with it. */
export interface Changed {
  path: string[];
  tag: string;
  text: string;
  box: Box;
}

export interface Flip {
  path: string[];
  tag: string;
  /** aria-expanded, aria-pressed, aria-selected, aria-checked, open, or paused for a media element. */
  attribute: string;
  from: string | null;
  to: string | null;
  /** Whether it is the operated control itself, or part of it. */
  control: boolean;
}

export interface Effect {
  /** The outermost elements that became visible, without the operated control, what lies in it, and a clear button or counter of a field. At most `MAX_LISTED`. */
  appeared: Changed[];
  appearedCount: number;
  /** Links, buttons and fields that became visible anywhere on the page, also in a shadow root, by their text: what the recipe opened. */
  controls: string[];
  disappeared: Changed[];
  disappearedCount: number;
  flipped: Flip[];
  /** Elements other than the operated control whose class, style or aria-label changed, and elements whose text changed. */
  restyled: number;
  textChanged: number;
  /** The operated field's own decoration that appeared: a clear button, a counter, an icon. It is no effect. */
  companions: number;
  /** The control the last step operated, and what changed on it. Null when the last step had no element. */
  control: { path: string[]; tag: string; text: string; changed: string[] } | null;
  url: { before: string; after: string; pathChanged: boolean };
  /** The document was replaced during the steps: everything on the page is new. */
  pageReplaced: boolean;
  /** The box of the change in page coordinates, and the height of the page. Null when nothing visible changed. */
  region: Box | null;
  pageHeight: number;
  /** Whether an element that satisfies the postcondition is part of what changed. Null when that cannot be said. */
  postInChange: boolean | null;
  /** What satisfied the postcondition, for a message. */
  postMatched: string | null;
}

/** How many elements are walked at most, and how many changed elements are listed. */
const MAX_ELEMENTS = 20_000;
const MAX_LISTED = 20;
/** How long the page gets to show that a class or text keeps changing by itself, such as a carousel that moves. */
const SETTLE_MS = 400;
/** How long a picture waits for the images in the change to arrive. */
export const IMAGE_WAIT_MS = 4000;

/** Where the page keeps what was noted before the steps, and the elements of the change after them. */
export const EFFECT_STORE = "loep.effect";

/** The first step that belongs to the recipe itself: after the steps that close a blocker and after the last `goto`. */
export function ownStepsFrom(steps: Step[]): number {
  const closing = blockerSteps.get(steps) ?? 0;
  let lastGoto = -1;
  steps.forEach((step, index) => {
    if (step.command === "goto") lastGoto = index;
  });
  return Math.max(closing, lastGoto + 1);
}

/** The element the recipe operated last: the target of its last step with one, or the element that had focus for a key. */
export function operatedChain(steps: Step[]): string[] | null {
  for (let index = steps.length - 1; index >= 0; index--) {
    const step = steps[index]!;
    if (step.command === "goto") return null;
    const chain = step.target ?? step.focus ?? null;
    if (chain && chain.length > 0) return chain;
  }
  return null;
}

/** What `effectBefore` noted outside the page: the address, and the controls that were visible, by the key the sweep uses for them. */
export interface Noted {
  url: string;
  controls: Set<string>;
}

/** The visible controls of the page, by key, as the sweep has always counted them: also in a shadow root, every interactive element. */
const visibleControls = (page: Page): Promise<Control[]> => call<Control[]>(page, "hoverTargets", { kinds: false });

/** Note on the page what is shown now, before the recipe's own steps. Null when the page does not answer: then what the recipe changed is not known. */
export async function effectBefore(page: Page): Promise<Noted | null> {
  const url = page.url();
  const noted = await page
    .evaluate(
      ([key, cap]) => {
        const loep = (window as unknown as { __loep: { deepElements: (root?: Node) => Iterable<HTMLElement>; isVisible: (element: Element) => boolean } }).__loep;
        const state = (element: Element): string => {
          const media = element instanceof HTMLMediaElement ? `|${element.paused}` : "";
          const open = element.localName === "details" || element.localName === "dialog" ? `|${element.hasAttribute("open")}` : "";
          return `${element.getAttribute("aria-expanded")}|${element.getAttribute("aria-pressed")}|${element.getAttribute("aria-selected")}|${element.getAttribute("aria-checked")}${open}${media}`;
        };
        const store = { shown: new WeakMap<Element, { x: number; y: number; width: number; height: number }>(), looks: new WeakMap<Element, string>(), states: new WeakMap<Element, string>(), texts: new WeakMap<Node, string>(), values: new WeakMap<Element, string>(), region: [] as Element[] };
        let count = 0;
        for (const element of loep.deepElements(document.body ?? document.documentElement)) {
          if (count++ > cap) break;
          if (loep.isVisible(element)) {
            const rect = element.getBoundingClientRect();
            store.shown.set(element, { x: Math.round(rect.x + scrollX), y: Math.round(rect.y + scrollY), width: Math.round(rect.width), height: Math.round(rect.height) });
          }
          store.looks.set(element, `${element.getAttribute("class") ?? ""}|${element.getAttribute("style") ?? ""}|${element.getAttribute("aria-label") ?? ""}`);
          store.states.set(element, state(element));
          // The value of a field, so a recipe that fills in a form can tell the fields it filled from those that held a value before.
          if (element instanceof HTMLInputElement || element instanceof HTMLSelectElement || element instanceof HTMLTextAreaElement) store.values.set(element, element.value);
          for (const node of element.childNodes) if (node.nodeType === Node.TEXT_NODE) store.texts.set(node, node.nodeValue ?? "");
        }
        Object.defineProperty(window, Symbol.for(key), { value: store, configurable: true, enumerable: false });
        return true;
      },
      [EFFECT_STORE, MAX_ELEMENTS] as const,
    )
    .catch(() => false); // empty: null below, which says that the page did not answer
  if (!noted) return null;
  const controls = await visibleControls(page).catch(() => null); // empty: as above
  return controls && { url, controls: new Set(controls.map(controlKey)) };
}

/** Origin and path of an address: a different anchor or query is the same page. */
const pageOf = (url: string): string => {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return url;
  }
};

/**
 * What changed since `effectBefore`, with the postcondition the recipe promised. Keeps the elements of
 * the change on the page, so the sweep can bring them into view (`frameState`). Null when the page does not answer.
 */
export async function effectAfter(page: Page, steps: Step[], post: Postcondition | null, noted: Noted): Promise<Effect | null> {
  const chain = operatedChain(steps.slice(ownStepsFrom(steps)));
  const url = { before: noted.url, after: page.url(), pathChanged: pageOf(noted.url) !== pageOf(page.url()) };
  const measured = await page
    .evaluate(
      ([key, cap, listed, control, condition]) => {
        type Loep = { deepElements: (root?: Node) => Iterable<HTMLElement>; deepQueryAll: (selector: string) => HTMLElement[]; isVisible: (element: Element) => boolean; resolve: (chain: string[]) => HTMLElement | null; describe: (element: Element) => { path: string[]; text: string } };
        type Store = { shown: WeakMap<Element, { x: number; y: number; width: number; height: number }>; looks: WeakMap<Element, string>; states: WeakMap<Element, string>; texts: WeakMap<Node, string>; values?: WeakMap<Element, string>; region: Element[]; post?: Element[]; measured?: boolean; control?: Element | null; after?: { looks: Map<Element, string>; texts: Map<Element, string> } };
        const loep = (window as unknown as { __loep: Loep }).__loep;
        const plain = (text: string): string => text.replace(/\s+/g, " ").trim();
        const squash = (text: string): string => plain(text).toLowerCase();
        const pageBox = (element: Element): { x: number; y: number; width: number; height: number } => {
          const rect = element.getBoundingClientRect();
          return { x: Math.round(rect.x + scrollX), y: Math.round(rect.y + scrollY), width: Math.round(rect.width), height: Math.round(rect.height) };
        };
        const pageHeight = Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0);
        const store = (window as unknown as Record<symbol, Store | undefined>)[Symbol.for(key)];
        const operated = control ? loep.resolve(control) : null;
        const controlInfo = operated ? { path: loep.describe(operated).path, tag: operated.localName, text: (loep.describe(operated).text || operated.getAttribute("aria-label") || "").slice(0, 60), changed: [] as string[] } : null;
        if (!store) {
          return { appeared: [], appearedCount: 0, disappeared: [], disappearedCount: 0, flipped: [], restyled: 0, textChanged: 0, companions: 0, control: controlInfo, pageReplaced: true, region: null, pageHeight, postInChange: null, postMatched: null };
        }
        const parentOf = (node: Node): Node | null => (node as HTMLElement).assignedSlot ?? node.parentNode ?? (node as ShadowRoot).host ?? null;
        const within = (ancestor: Node, node: Node | null): boolean => {
          for (let current = node; current; current = parentOf(current)) if (current === ancestor) return true;
          return false;
        };
        const related = (first: Node, second: Node): boolean => within(first, second) || within(second, first);
        // What changes inside a button, link or field is the control's own, such as an icon that swaps. Inside anything else that was
        // operated, such as a gallery that was swiped or a mark with a tip that shows on hover, it is what the step did.
        const isControl = operated?.matches("a[href],button,input,select,textarea,summary,[contenteditable=''],[contenteditable=true],[role=button],[role=link],[role=menuitem],[role=tab],[role=switch],[role=checkbox],[role=radio],[role=option],[role=combobox],[role=searchbox],[role=textbox]") ?? false;
        const inControl = (element: Element): boolean => operated !== null && (element === operated || (isControl && within(operated, element)));
        const state = (element: Element): string => {
          const media = element instanceof HTMLMediaElement ? `|${element.paused}` : "";
          const open = element.localName === "details" || element.localName === "dialog" ? `|${element.hasAttribute("open")}` : "";
          return `${element.getAttribute("aria-expanded")}|${element.getAttribute("aria-pressed")}|${element.getAttribute("aria-selected")}|${element.getAttribute("aria-checked")}${open}${media}`;
        };
        const NAMES = ["aria-expanded", "aria-pressed", "aria-selected", "aria-checked", "open", "paused"];
        // A field the recipe typed in, and the element around it that holds nothing but that field: its own decoration appears in there.
        const FIELD = "input:not([type=hidden]),select,textarea,[contenteditable=''],[contenteditable=true],[role=combobox],[role=searchbox],[role=textbox]";
        const isField = operated?.matches(FIELD) ?? false;
        let wrapper: Element | null = null;
        if (operated && isField) {
          wrapper = operated;
          for (let level = 0, up = operated.parentElement; level < 3 && up && !up.matches("form,fieldset,section,article,main,body,dialog,[role=dialog],[role=search]"); level++, up = up.parentElement) {
            if ([...up.querySelectorAll(FIELD)].length > 1) break;
            wrapper = up;
          }
        }
        const fresh = new Set<Element>();
        const gone: Element[] = [];
        const flipped: { element: Element; attribute: string; from: string | null; to: string | null }[] = [];
        const restyled: Element[] = [];
        const retexted: Element[] = [];
        // Text that changed where nobody sees it, as a live region that says "Slide 2 van 9": not an effect, but tied to the change.
        const hiddenRetexted: Element[] = [];
        const looksNow = new Map<Element, string>();
        const textsNow = new Map<Element, string>();
        let count = 0;
        for (const element of loep.deepElements(document.body ?? document.documentElement)) {
          if (count++ > cap) break;
          const visible = loep.isVisible(element);
          const was = store.shown.has(element);
          if (visible && !was && !inControl(element)) fresh.add(element);
          if (!visible && was && !inControl(element)) gone.push(element);
          const before = store.states.get(element);
          const now = state(element);
          if (before !== undefined && before !== now) {
            const from = before.split("|");
            const to = now.split("|");
            const names = NAMES.filter((name) => name !== "open" || element.localName === "details" || element.localName === "dialog").filter((name) => name !== "paused" || element instanceof HTMLMediaElement);
            names.forEach((name, index) => {
              if (from[index] !== to[index]) flipped.push({ element, attribute: name, from: from[index] === "null" ? null : (from[index] ?? null), to: to[index] === "null" ? null : (to[index] ?? null) });
            });
          }
          const looks = `${element.getAttribute("class") ?? ""}|${element.getAttribute("style") ?? ""}|${element.getAttribute("aria-label") ?? ""}`;
          const looked = store.looks.get(element);
          if (looked !== undefined && looked !== looks) {
            if (inControl(element) || element === operated) {
              const [then, now] = [looked.split("|"), looks.split("|")];
              controlInfo?.changed.push(...(["class", "stijl", "naam"] as const).filter((_, index) => then[index] !== now[index]));
            }
            else if (visible || was) {
              restyled.push(element);
              looksNow.set(element, looks);
            }
          }
          let text = "";
          let changedText = false;
          for (const node of element.childNodes) {
            if (node.nodeType !== Node.TEXT_NODE) continue;
            const value = node.nodeValue ?? "";
            text += value;
            const old = store.texts.get(node);
            if ((old === undefined && value.trim() !== "" && store.states.has(element)) || (old !== undefined && old !== value)) changedText = true;
          }
          if (changedText && visible) {
            if (inControl(element)) controlInfo?.changed.push("tekst");
            else {
              retexted.push(element);
              textsNow.set(element, text);
            }
          } else if (changedText && !inControl(element)) hiddenRetexted.push(element);
        }
        if (operated && isField && "value" in operated && (operated as HTMLInputElement).value !== "") controlInfo?.changed.push("waarde");
        // The outermost of what appeared.
        const roots = [...fresh].filter((element) => {
          for (let parent = parentOf(element); parent; parent = parentOf(parent)) if (fresh.has(parent as Element)) return false;
          return true;
        });
        // The field's own decoration, in the element around it: a clear button, a counter such as "12/200" or "nog 188 tekens", or an icon without text.
        // A message, a suggestion or anything that links elsewhere is no decoration, also when it is short.
        const errors = new Set((operated?.getAttribute("aria-errormessage") ?? "").split(/\s+/).filter(Boolean));
        const companion = (element: Element): boolean => {
          if (!wrapper || !within(wrapper, element)) return false;
          // A link, a list of suggestions or an error message says something the field does not.
          if (element.matches("a[href]") || element.querySelector("a[href],[role=listbox],[role=option],ul,ol") !== null || element.closest("[role=listbox],[role=option],[role=alert],[role=tooltip]") !== null || errors.has(element.id)) return false;
          const text = squash((element as HTMLElement).innerText ?? element.textContent ?? "");
          if (/^\D{0,20}\d+(\s*(\/|van|of)\s*\d+)?\D{0,20}$/.test(text)) return true;
          const buttons = [...(element.matches("button,[role=button],input[type=button],input[type=reset]") ? [element] : element.querySelectorAll("button,[role=button],input[type=button],input[type=reset]"))];
          if (buttons.length === 1) return text === squash((buttons[0] as HTMLElement).innerText ?? "") && text.length <= 20;
          return buttons.length === 0 && text === "";
        };
        const companions = roots.filter(companion);
        const appeared = roots.filter((element) => !companions.includes(element));
        const goneRoots = gone.filter((element) => !gone.some((other) => other !== element && within(other, element)));
        const describeChanged = (element: Element, box = pageBox(element)): { path: string[]; tag: string; text: string; box: { x: number; y: number; width: number; height: number } } => ({ path: loep.describe(element).path, tag: element.localName, text: plain((element as HTMLElement).innerText ?? element.textContent ?? "").slice(0, 80), box });
        // What satisfies the postcondition, and whether it is part of what changed.
        let matched: Element[] = [];
        let postInChange: boolean | null = null;
        let postMatched: string | null = null;
        // The operated control counts when it changed itself, as a button whose label becomes "Verberg filters": that is tied to what it did.
        const controlChanged = operated !== null && ((controlInfo?.changed.length ?? 0) > 0 || flipped.some((entry) => inControl(entry.element)));
        const changed: Element[] = [...fresh, ...flipped.map((entry) => entry.element), ...restyled, ...retexted, ...companions, ...(controlChanged ? [operated!] : [])];
        if (condition && !condition.frame) {
          try {
            if (condition.kind === "text-visible" && condition.text) {
              // The innermost elements that hold the text, also in a shadow root, in an svg title or in a label. One that is part of the change
              // is looked for among all of them; only the visible ones are kept for a message and a picture.
              const wanted = squash(condition.text);
              const holds = (element: Element): boolean => squash(`${element.textContent ?? ""} ${element.getAttribute("aria-label") ?? ""}`).includes(wanted);
              const holders: Element[] = [];
              let looked = 0;
              for (const element of loep.deepElements(document.body ?? document.documentElement)) {
                if (looked++ > cap) break;
                if (element.closest("script,style,noscript,template") === null && holds(element) && ![...element.children].some(holds)) holders.push(element);
              }
              const tied = [...changed.filter((element) => element !== document.body && element !== document.documentElement), ...hiddenRetexted];
              const isTied = (element: Element): boolean => tied.some((other) => related(element, other));
              const holder = holders.find((element) => loep.isVisible(element) && isTied(element)) ?? holders.find(isTied);
              postInChange = holder !== undefined;
              matched = holder ? [holder] : holders.filter((element) => loep.isVisible(element)).slice(0, listed);
              postMatched = `de tekst "${condition.text}"`;
            } else if (["visible", "expanded", "dialog-open"].includes(condition.kind) && (condition.selector || condition.kind === "dialog-open")) {
              const candidates = condition.kind === "dialog-open" ? loep.deepQueryAll("dialog,[role=dialog],[role=alertdialog],[popover]").filter((element) => !condition.selector || element.matches(condition.selector)) : loep.deepQueryAll(condition.selector!);
              matched = candidates.filter((element) => loep.isVisible(element)).filter((element) => condition.kind !== "expanded" || element.getAttribute("aria-expanded") === "true" || (element.localName === "details" && (element as HTMLDetailsElement).open));
              if (matched.length > 0) {
                postInChange = matched.some((element) => changed.some((other) => related(element, other)));
                postMatched = loep.describe(matched[0]!).path.join(" >>> ");
              }
            } else if (condition.kind === "value" && condition.selector) {
              // The fields that hold the value: what a recipe that fills in a form changed.
              const filled = (element: Element): boolean => {
                const value = String((element as HTMLInputElement).value ?? "");
                return condition.text === undefined ? value !== "" : value === condition.text;
              };
              const holding = loep.deepQueryAll(condition.selector).filter((element) => loep.isVisible(element) && filled(element));
              // Of those, the ones the recipe filled: the field it operated and fields whose value changed during the steps. A field that held
              // a value before, a select with its default or a checkbox elsewhere on the page is no part of what it changed; all count only when none did.
              const filledNow = holding.filter((element) => element === operated || (store.values?.has(element) === true && store.values.get(element) !== String((element as HTMLInputElement).value ?? "")));
              matched = filledNow.length > 0 ? filledNow : holding;
              if (matched.length > 0) {
                postInChange = matched.some((element) => changed.some((other) => related(element, other)));
                postMatched = loep.describe(matched[0]!).path.join(" >>> ");
              }
            }
          } catch {
            postInChange = null;
          }
        }
        // What the picture has to show of the postcondition: what matched it, without the operated control and what holds it, such as the page.
        // A filled field is the exception: the field the recipe typed in is itself what the postcondition is about.
        const fill = condition?.kind === "value" && !condition.frame;
        const shownPost = fill ? matched : matched.filter((element) => element !== operated && !(operated && within(element, operated)) && element !== document.body && element !== document.documentElement);
        // A layer fixed over the whole window, such as a backdrop: it is in every picture, so it says nothing about where the change is.
        const layer = (element: Element): boolean => {
          if (getComputedStyle(element).position !== "fixed") return false;
          const rect = element.getBoundingClientRect();
          return rect.width >= innerWidth * 0.9 && rect.height >= innerHeight * 0.9;
        };
        // Much larger than what the postcondition is about: a root the page replaced as a whole when it drew itself again, with the control in it, or one that spans most of the page.
        const tooLarge = (element: Element): boolean => (operated !== null && within(element, operated)) || (pageHeight > innerHeight && element.getBoundingClientRect().height >= pageHeight * 0.75);
        // Within such a root, the outermost element around what matched that is not too large itself.
        const narrowed = (root: Element, inner: Element): Element => {
          let best = inner;
          for (let up = parentOf(inner); up && up !== root && up instanceof Element; up = parentOf(up)) if (!tooLarge(up)) best = up;
          return best;
        };
        // The region of the change: what appeared, narrowed to what the postcondition is about when it is about part of it.
        let region: Element[] = appeared;
        const aboutPost: Element[] = [];
        for (const root of appeared) {
          const inside = shownPost.filter((element) => within(root, element));
          if (inside.length > 0 && tooLarge(root)) aboutPost.push(...inside.map((element) => narrowed(root, element)));
          else if (matched.some((other) => related(root, other))) aboutPost.push(root);
        }
        if (aboutPost.length > 0) region = [...new Set(aboutPost)];
        const opened = flipped.filter((entry) => !inControl(entry.element) && entry.element !== operated && (entry.to === "true" || entry.attribute === "open")).map((entry) => entry.element);
        region = [...region, ...opened.filter((element) => loep.isVisible(element) && !region.some((other) => within(other, element)))];
        // A recipe that fills in a field changed that field: the region is the field with its form, as far as the form fits in the window,
        // and what appeared in it, such as a message under the field. What changed elsewhere meanwhile, such as a carousel that moved on
        // by itself, is no part of it: framed on that, the picture would miss the field.
        // The form is found across shadow roots. When it is taller than the window, the field is pictured with what appeared in that form.
        // A list a field points to with aria-controls, aria-owns or list, such as suggestions added at the end of the page, goes along too.
        if (fill && shownPost.length > 0) {
          const fits = (element: Element | null): element is Element => element !== null && loep.isVisible(element) && element.getBoundingClientRect().height <= innerHeight;
          const around = (field: Element, selector: string): Element | null => {
            for (let up = parentOf(field); up && up !== document.body; up = parentOf(up)) if (up instanceof Element && up.matches(selector)) return up;
            return null;
          };
          const scopes = shownPost.map((field) => {
            const form = around(field, "form,[role=form],[role=search]");
            const group = around(field, "fieldset,[role=group]");
            const nearest = field.parentElement ?? (parentOf(field) instanceof Element ? (parentOf(field) as Element) : null);
            return { holder: [form, group].find(fits) ?? field, scope: form ?? group ?? nearest ?? field, field };
          });
          const pointedTo = (field: Element): Element[] => {
            const root = field.getRootNode() as Document | ShadowRoot;
            return ["aria-controls", "aria-owns", "list", "aria-describedby", "aria-errormessage"]
              .flatMap((name) => (field.getAttribute(name) ?? "").split(/\s+/))
              .flatMap((id) => {
                const element = id ? root.getElementById(id) : null;
                return element ? [element] : [];
              });
          };
          const tied = (element: Element): boolean => scopes.some(({ scope, field }) => related(scope, element) || pointedTo(field).some((other) => related(other, element)));
          // The field comes first: what is tied to it goes along as far as it fits in one window with it.
          const holders = [...new Set(scopes.map((entry) => entry.holder))];
          const span = (elements: Element[]): number => {
            const rects = elements.map((element) => element.getBoundingClientRect());
            return Math.max(...rects.map((rect) => rect.bottom)) - Math.min(...rects.map((rect) => rect.top));
          };
          const along: Element[] = [];
          for (const element of region.filter(tied)) if (span([...holders, ...along, element]) <= innerHeight) along.push(element);
          region = [...new Set([...holders, ...along])];
        }
        if (region.some((element) => !layer(element))) region = region.filter((element) => !layer(element));
        if (region.length === 0) region = [...shownPost, ...(operated && loep.isVisible(operated) ? [operated] : [])];
        region = region.filter((element) => loep.isVisible(element)).slice(0, 50);
        // The control goes along when it stands close enough to fit in one window with what it opened.
        const union = (elements: Element[]): { x: number; y: number; width: number; height: number } | null => {
          if (elements.length === 0) return null;
          const boxes = elements.map((element) => pageBox(element));
          const left = Math.min(...boxes.map((entry) => entry.x));
          const top = Math.min(...boxes.map((entry) => entry.y));
          return { x: left, y: top, width: Math.max(...boxes.map((entry) => entry.x + entry.width)) - left, height: Math.max(...boxes.map((entry) => entry.y + entry.height)) - top };
        };
        if (operated && loep.isVisible(operated) && !region.includes(operated)) {
          const withControl = union([...region, operated]);
          if (withControl && withControl.height <= innerHeight) region = [...region, operated];
        }
        store.region = region;
        store.post = shownPost;
        store.control = operated;
        store.after = { looks: looksNow, texts: textsNow };
        store.measured = true;
        return {
          appeared: appeared.slice(0, listed).map((element) => describeChanged(element)),
          appearedCount: appeared.length,
          disappeared: goneRoots.slice(0, listed).map((element) => describeChanged(element, store.shown.get(element)!)),
          disappearedCount: goneRoots.length,
          flipped: flipped.slice(0, listed).map((entry) => ({ path: loep.describe(entry.element).path, tag: entry.element.localName, attribute: entry.attribute, from: entry.from, to: entry.to, control: entry.element === operated || inControl(entry.element) })),
          restyled: restyled.length,
          textChanged: retexted.length,
          companions: companions.length,
          control: controlInfo ? { ...controlInfo, changed: [...new Set(controlInfo.changed)] } : null,
          pageReplaced: false,
          region: union(region),
          pageHeight,
          postInChange,
          postMatched,
        };
      },
      [EFFECT_STORE, MAX_ELEMENTS, MAX_LISTED, chain, post] as const,
    )
    .catch(() => null); // empty: null says that the page did not answer
  if (!measured) return null;
  // The controls that became visible, by the same key and from the same list as before the steps.
  const visible = await visibleControls(page).catch(() => null); // empty: as above
  if (!visible) return null;
  const controls = visible.filter((entry) => !noted.controls.has(controlKey(entry))).map((entry) => (entry.text || entry.ariaLabel || entry.tag).slice(0, 60));
  const effect: Effect = { ...measured, controls, url };
  // Only where it can decide a refusal: a postcondition that promises something opens.
  if (!onlyRestyled(effect) || !post || ["gone", "not-covering", "url-contains"].includes(post.kind)) return effect;
  // A class or text that keeps changing by itself, such as a carousel that moves or a clock, is no effect of the recipe.
  await page.waitForTimeout(SETTLE_MS).catch(() => undefined);
  const restless = await page
    .evaluate((key) => {
      const store = (window as unknown as Record<symbol, { after?: { looks: Map<Element, string>; texts: Map<Element, string> } } | undefined>)[Symbol.for(key)];
      if (!store?.after) return { looks: 0, texts: 0 };
      let looks = 0;
      let texts = 0;
      for (const [element, value] of store.after.looks) if (`${element.getAttribute("class") ?? ""}|${element.getAttribute("style") ?? ""}|${element.getAttribute("aria-label") ?? ""}` !== value) looks++;
      for (const [element, value] of store.after.texts) if ([...element.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE).map((node) => node.nodeValue ?? "").join("") !== value) texts++;
      return { looks, texts };
    }, EFFECT_STORE)
    .catch(() => null); // empty: as above; without it a clock would count as an effect of the recipe
  if (!restless) return null;
  return { ...effect, restyled: effect.restyled - restless.looks, textChanged: effect.textChanged - restless.texts };
}

/** Whether only a class, a style or a text changed: what a page that moves by itself also does. */
const onlyRestyled = (effect: Effect): boolean => effect.appearedCount === 0 && !effect.flipped.some(flipCounts) && !effect.url.pathChanged && !effect.pageReplaced && effect.restyled + effect.textChanged > 0;

/** A flip that opens, selects, presses or plays: more than closing. */
export const flipCounts = (flip: Flip): boolean => (flip.attribute === "aria-expanded" || flip.attribute === "open" ? flip.to === "true" : true);

/** A flip that closes something. */
const flipCloses = (flip: Flip): boolean => (flip.attribute === "aria-expanded" || flip.attribute === "open") && flip.to !== "true";

/** The page types a component stands on and the page type of an address, for the rule about leaving the page. */
export interface EffectContext {
  /** The page type of the address the recipe ended on, or null when it is of none. */
  endType: string | null;
  pageTypes: string[];
  siteWide: boolean;
}

const named = (changed: { tag: string; text: string; path: string[] }): string => (changed.text ? `${changed.tag} "${changed.text.slice(0, 40)}"` : changed.path.join(" >>> ").slice(-80));

/**
 * Why a component's recipe does not show what it claims, as check-site tells the explorer. Null when it does.
 * The recipe ended on another page than its own; nothing changed but the control it operated, or it ended closed;
 * or what satisfies the postcondition is not part of what changed. With `recipeOnly`, only what is wrong
 * with the steps themselves: whether the postcondition is in the change is not asked.
 */
export function effectRefusalNl(effect: Effect, post: Postcondition, context: EffectContext, options: { recipeOnly?: boolean } = {}): string | null {
  if (post.kind === "url-contains" || post.frame !== undefined) return null;
  // An address the page set itself, such as a route of a single-page app, on a path that is of no page type: the page stayed where it was.
  const leftPage = effect.url.pathChanged && (context.endType ? !context.pageTypes.includes(context.endType) : !context.siteWide && effect.pageReplaced);
  if (leftPage) {
    return `het recept eindigt op ${effect.url.after}, niet op de pagina waar de eigen stappen begonnen (${effect.url.before}). ${context.endType ? `Die pagina is van paginatype "${context.endType}", en daar staat het onderdeel volgens het model niet.` : "Die pagina hoort bij geen paginatype."} Een onderdeel blijft op zijn pagina. Leg een recept dat naar een andere pagina gaat vast als proces`;
  }
  if (post.kind === "gone" || post.kind === "not-covering") return null;
  // Something that went away counts too, as a list a filter narrows; but not when something closed with it: then the recipe ended closed.
  const closing = effect.flipped.filter(flipCloses);
  const changedSomething = effect.pageReplaced || effect.url.pathChanged || effect.appearedCount > 0 || effect.flipped.some(flipCounts) || effect.restyled > 0 || effect.textChanged > 0 || (effect.disappearedCount > 0 && closing.length === 0);
  if (!changedSomething) {
    const closed = [...closing.map((flip) => (flip.attribute === "open" ? `${named({ ...flip, text: "" })} ging dicht` : `${flip.attribute} van ${named({ ...flip, text: "" })} werd "${flip.to ?? ""}"`)), ...effect.disappeared.map((entry) => `${named(entry)} verdween`)];
    if (closing.length > 0) return `na het recept is niets nieuws zichtbaar geworden, wel ging iets dicht of weg: ${closed.slice(0, 3).join("; ")}. Het recept eindigt dus dicht. Is dicht de bedoelde toestand, gebruik dan de postconditie "gone". Anders hoort de laatste stap er niet bij`;
    const control = effect.control ? `${effect.control.tag}${effect.control.text ? ` "${effect.control.text}"` : ""}` : "het element van de laatste stap";
    const detail = effect.control && effect.control.changed.length > 0 ? ` (${effect.control.changed.join(", ")})` : "";
    const companions = effect.companions > 0 ? " Wat bij het veld verscheen, zoals een knop om het te wissen of een teller, telt niet als resultaat." : "";
    // Typing that changes nothing but the field: there is nothing to wait for, the filled field is the result.
    if (effect.control?.changed.includes("waarde")) return `na het recept is niets nieuws zichtbaar geworden en is niets opengegaan. Alleen ${control} kreeg een waarde.${companions} Een ingevuld veld is een proces; leg het vast als proces met postconditie value`;
    return `na het recept is niets nieuws zichtbaar geworden en is niets opengegaan. Alleen ${control} veranderde${detail}.${companions} Een recept van een onderdeel moet eindigen in de toestand die het onderdeel toont. Wacht op wat verschijnt, of leg het vast als proces`;
  }
  if (!options.recipeOnly && effect.postInChange === false && effect.postMatched) {
    const what = effect.appeared[0] ? named(effect.appeared[0]) : effect.flipped[0] ? named({ ...effect.flipped[0], text: "" }) : "iets anders";
    return `wat aan de postconditie voldoet (${effect.postMatched}), hoort niet bij wat het recept veranderde (${what}). Kies een postconditie over wat het onderdeel opent`;
  }
  return null;
}

/** Where the change sits on the page, in a few words for the tile of a state. Null when it is in the first window of the page. */
export function regionPlaceNl(region: Box | null, pageHeight: number, windowHeight: number): string | null {
  if (!region || region.y < windowHeight || pageHeight <= 0) return null;
  const middle = (region.y + region.height / 2) / pageHeight;
  return middle < 1 / 3 ? "bovenaan de pagina" : middle < 2 / 3 ? "halverwege de pagina" : "onderaan de pagina";
}
