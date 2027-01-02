import type { BrowserContext, ElementHandle, Page } from "playwright";
import { bansOfRun, type BanRules } from "../lib/bans.ts";

/*
 * Keeps a press off what may not be pressed, in the page itself. A session, a recipe that `check-site` or the sweep
 * replays, and a probe that tries every button all end in a mouse or key event, so this is the one place they share.
 */

interface PageRules {
  neverPress: string[];
  chatNl: string | null;
}

/** Runs in every frame before its scripts, so its listeners come first. */
function install({ neverPress, chatNl }: PageRules): void {
  const CONTROL = "a,button,summary,input,select,textarea,[role=button],[role=link],[role=menuitem],[role=tab],[role=switch],[onclick]";
  const FIELD = "input:not([type=button],[type=submit],[type=image],[type=reset],[type=checkbox],[type=radio]),textarea,select,[contenteditable]:not([contenteditable=false])";
  // A chatbot is no person: `chatbot` is another word, and the names below say it.
  const CHAT = /(?:^|[^\p{L}])(?:live|web|video)?[ -]?chat(?:ten|t|venster|gesprek|knop|box|window|widget|functie|service)?(?:$|[^\p{L}])/iu;
  const BOT = /chat ?bot|(?:digitale|virtuele|slimme) assistent|virtual assistant|(?:^|[^\p{L}])bot(?:$|[^\p{L}])/iu;
  const CLOSES = /^(?:sluit|close|minimaliseer|minimi[sz]e|verberg|nee)(?:$|[^\p{L}])|(?:sluiten|verbergen|minimaliseren)$/iu;
  const CHAT_IN_CODE = /(?:^|[^a-z])(?:live|web|video)?chat(?:$|[^a-z]|(?:widget|button|btn|knop|venster|window|box|launcher|toggle|icon|trigger|container|app)(?:$|[^a-z]))/i;
  const LEVELS = 4;
  const squash = (text: string | null | undefined): string => (text ?? "").replace(/\s+/g, " ").trim();
  const above = (element: Element): Element | null => element.parentElement ?? (element.getRootNode() instanceof ShadowRoot ? (element.getRootNode() as ShadowRoot).host : null);
  const textOf = (node: Node): string => {
    if (node instanceof Text) return node.data;
    if (node instanceof HTMLStyleElement || node instanceof HTMLScriptElement) return "";
    if (node instanceof HTMLImageElement) return ` ${node.alt} `;
    const inside = node instanceof Element && node.shadowRoot ? [...node.shadowRoot.childNodes] : [];
    const slotted = node instanceof HTMLSlotElement ? node.assignedNodes() : [];
    return [...inside, ...slotted, ...node.childNodes].map(textOf).join(" ");
  };
  const nameOf = (element: Element): string => {
    const root = element.getRootNode() as Document | ShadowRoot;
    const labelled = (element.getAttribute("aria-labelledby") ?? "").split(/\s+/).map((id) => (id ? (root.getElementById?.(id)?.textContent ?? "") : ""));
    const value = element instanceof HTMLInputElement && !element.matches(FIELD) ? element.value : "";
    return squash([element.getAttribute("aria-label"), ...labelled, element.getAttribute("title"), value, element.matches(FIELD) ? "" : textOf(element)].filter(Boolean).join(" "));
  };
  const codeOf = (element: Element): string => [element.localName, element.id, element.getAttribute("class"), element.getAttribute("data-testid")].filter(Boolean).join(" ").replace(/([a-z])([A-Z])/g, "$1 $2");
  const saysChat = (element: Element, name: string): boolean => {
    if (name.length > 120 || !CHAT.test(name) || BOT.test(name) || CLOSES.test(name)) return false;
    // A question in a list of questions ("Hoe werkt de chat?") opens its answer.
    return !(name.endsWith("?") && name.split(" ").length > 3 && (element.localName === "summary" || element.hasAttribute("aria-expanded")));
  };
  const inChatWindow = window !== window.top && CHAT_IN_CODE.test(`${location.hostname}${location.pathname}`.replace(/([a-z])([A-Z])/g, "$1 $2"));

  const why = (target: Element): string | null => {
    const path: Element[] = [];
    for (let at: Element | null = target; at && at !== document.body && at !== document.documentElement; at = above(at)) path.push(at);
    const at = path.findIndex((element) => element.matches(CONTROL));
    // A chat button built of a div has no role to be known by: then what lies just around the press counts.
    // Not further than the block it stands in: the text of the whole page says nothing about the press.
    const block = path.findIndex((element, index) => index > 0 && element.matches("main,nav,header,footer,section,article,form"));
    const pressed = at === -1 ? path.slice(0, block === -1 ? LEVELS : Math.min(block, LEVELS)) : path.slice(0, at + 1);
    const names = pressed.map((element) => ({ element, name: nameOf(element) })).filter(({ name }) => name !== "" && (at !== -1 || name.length <= 100));
    for (const word of neverPress) {
      const found = names.find(({ name }) => name.toLowerCase().includes(squash(word).toLowerCase()));
      if (found) return `"${found.name.slice(0, 60)}" staat bij wat de opdrachtgever niet wil laten aanklikken`;
    }
    if (chatNl === null || pressed.length === 0) return null;
    const control = at === -1 ? (names[0]?.element ?? pressed[0]!) : path[at]!;
    const name = nameOf(control);
    const chatWhy = `"${(name || codeOf(control)).slice(0, 60)}" opent een chat, en ${chatNl}`;
    if (names.some(({ element, name: own }) => saysChat(element, own))) return chatWhy;
    if (CLOSES.test(name) || BOT.test(name)) return null;
    if (inChatWindow || pressed.some((element) => CHAT_IN_CODE.test(codeOf(element)))) return chatWhy;
    // An ordinary link in a part about the chat only goes to a page.
    if (control instanceof HTMLAnchorElement && /^https?:$/.test(control.protocol) && control.href.split("#")[0] !== location.href.split("#")[0]) return null;
    const around = path.slice(pressed.length, pressed.length + LEVELS);
    const end = around.findIndex((element) => element.matches("main,nav,header,footer") || element.querySelector("main,nav,h1") !== null);
    return (end === -1 ? around : around.slice(0, end)).some((element) => CHAT_IN_CODE.test(codeOf(element))) ? chatWhy : null;
  };

  const keyPresses = (element: Element, key: string): boolean => key === "Enter" || (key === " " && !element.matches(FIELD));
  const stop = (event: Event): void => {
    const target = event.composedPath()[0];
    if (!(target instanceof Element)) return;
    const key = event instanceof KeyboardEvent ? event.key : null;
    if (key !== null && !keyPresses(target, key)) return;
    if (why(target) === null) return;
    event.stopImmediatePropagation();
    // The focus still goes where a press puts it; only what the press does is held back.
    if (event.type === "click" || event.type === "dblclick" || event.type === "auxclick" || key !== null) event.preventDefault();
  };
  for (const type of ["pointerdown", "pointerup", "mousedown", "mouseup", "touchstart", "touchend", "click", "dblclick", "auxclick", "keydown", "keypress", "keyup"]) window.addEventListener(type, stop, { capture: true });
  Object.defineProperty(window, "__loepBans", { value: { why, keyPresses }, configurable: true });
}

type InPage = { __loepBans?: { why: (element: Element) => string | null; keyPresses: (element: Element, key: string) => boolean } };

/** Give every page of this context the bans of its run. Called before the context has a page. */
export async function installBans(context: BrowserContext, runDir: string | undefined): Promise<void> {
  if (runDir === undefined) return;
  const rules: BanRules = bansOfRun(runDir);
  if (rules.chatNl === null && rules.neverPress.length === 0) return;
  await context.addInitScript(install, { neverPress: rules.neverPress, chatNl: rules.chatNl });
}

/** Why an element may not be pressed, or null. */
export const whyNotPress = (handle: ElementHandle<Element>): Promise<string | null> => handle.evaluate((element) => (window as unknown as InPage).__loepBans?.why(element) ?? null);

/** Why a key may not be pressed where the focus is now, or null. */
export const whyNotKey = (page: Page, key: string): Promise<string | null> =>
  page.evaluate((name) => {
    const bans = (window as unknown as InPage).__loepBans;
    let focus = document.activeElement;
    while (focus?.shadowRoot?.activeElement) focus = focus.shadowRoot.activeElement;
    return bans && focus && bans.keyPresses(focus, name) ? bans.why(focus) : null;
  }, key);

/** Per place of a control on the page: why it may not be pressed, or null. */
export const whyNotAt = (page: Page, paths: string[][]): Promise<(string | null)[]> =>
  page.evaluate((chains) => {
    const { __loep: library, __loepBans: bans } = window as unknown as InPage & { __loep: { resolve: (chain: string[]) => Element | null } };
    return chains.map((chain) => {
      const element = bans ? library.resolve(chain) : null;
      return element ? bans!.why(element) : null;
    });
  }, paths);
