import type { Page } from "playwright";
import { runEngines } from "../lib/engines.ts";
import type { States } from "../lib/rundata.ts";
import { contextState } from "./activate.ts";
import { changeNl, compareChange, hasChange, onlyDigitsChanged, pattern, patternsOf, readChangeState, volatileText, type Change, type ChangeAspect, type ChangeState } from "./change.ts";

export const KEYS = [..."abcdefghijklmnopqrstuvwxyz0123456789", "/", "?", ".", ",", "-", "="];

export interface KeyReaction {
  key: string;
  /** What the key did, in one line. */
  change: string;
  index: number;
  details: Change;
}

/** A change that fell together with a key and did not come back when the key was pressed again: no reaction to it. */
export interface UnattributedChange {
  key: string;
  change: string;
  reasonNl: string;
}

/** The page in its starting state once more, for pressing a key again. */
export interface FreshPage {
  page: Page;
  close: () => Promise<void>;
}

export interface KeyRound {
  /** The first key that did something, also when it was pressed again; null when none did. */
  reaction: KeyReaction | null;
  unattributed: UnattributedChange[];
  /** Where to go on, on a fresh page: the index of the next key. Null when every key was pressed. */
  next: number | null;
}

const AFTER_KEY_MS = 80;
const IDLE_MS = 400;
/** A reaction can come later than the reading after the key, for example once a chat window was fetched: it is then seen at one of the keys after it. */
const LATE_MS = 700;
const POLL_MS = 40;
/** How far the time between a key and a late reaction may differ from one press to the next. */
const LATE_SPREAD_MS = 100;
/** How many keys back the cause of a late reaction is looked for, and how many keys before a key are pressed again with it, for a shortcut of two keys. */
const KEYS_BACK = 5;
/**
 * How long nothing is pressed before the key is pressed again, one wait per time. A page that changes every so many seconds
 * would have to change right after the key each time; the waits differ, so a change that comes at a fixed moment after loading does not.
 */
const WAITS_MS = [130, 420, 270] as const;
/** The same for a late reaction: a longer time in which a change by chance would count, so one time more. */
const LATE_WAITS_MS = [130, 420, 270, 610] as const;

/** How long a page in its starting state is watched with nothing pressed, and how often it is read meanwhile. */
const WATCH_MS = 6000;
const WATCH_STEP_MS = 300;

const NOT_REPEATED_NL = "de verandering kwam niet terug toen de toets opnieuw werd ingedrukt";
const NOT_REOPENED_NL = "niet te herhalen: de pagina of toestand ging niet nog een keer open";

/** Read the page; a page that is being replaced is read again once the new document answers. */
async function readSteady(page: Page): Promise<ChangeState> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await readChangeState(page);
    } catch (error) {
      if (attempt >= 4 || !/Execution context was destroyed|Cannot find context|is not defined|Cannot read properties of undefined/.test(String(error))) throw error;
      await page.waitForTimeout(150);
    }
  }
}

const placeOf = (state: string): string => state.split(": ")[0]!;
const textOf = (change: Change): Set<string> => new Set(patternsOf(change));

/** What is left of a change without the text, states and other aspects that `own` changed too. */
function without(change: Change, own: Change): Change {
  const texts = textOf(own);
  const places = new Set(own.states.map(placeOf));
  const other = (chunk: string): boolean => !texts.has(pattern(chunk));
  return {
    ...change,
    navigated: change.navigated && !own.navigated,
    url: own.url === null ? change.url : null,
    dialogs: own.dialogs === null ? change.dialogs : null,
    appeared: change.appeared.filter(other),
    disappeared: change.disappeared.filter(other),
    live: change.live.filter(other),
    states: change.states.filter((state) => !places.has(placeOf(state))),
    scrolled: own.scrolled === null ? change.scrolled : null,
    focus: own.focus === null ? change.focus : null,
    fullscreen: own.fullscreen ? null : (change.fullscreen ?? null),
  };
}

/** What of `change` is in `other` too: the same text coming or going, a state at the same place, the same address, dialog, focus or scroll. */
function shared(change: Change, other: Change): Change {
  const texts = textOf(other);
  const places = new Set(other.states.map(placeOf));
  const same = (chunk: string): boolean => texts.has(pattern(chunk));
  return {
    navigated: change.navigated && other.navigated,
    url: change.url === other.url ? change.url : null,
    dialogs: change.dialogs === other.dialogs ? change.dialogs : null,
    appeared: change.appeared.filter(same),
    disappeared: change.disappeared.filter(same),
    live: change.live.filter(same),
    states: change.states.filter((state) => places.has(placeOf(state))),
    scrolled: change.scrolled === other.scrolled ? change.scrolled : null,
    focus: change.focus === other.focus ? change.focus : null,
    style: {},
    fullscreen: change.fullscreen === other.fullscreen ? (change.fullscreen ?? null) : null,
  };
}

const KINDS: ChangeAspect[] = ["url", "dialogs", "text", "scroll", "focus", "fullscreen"];

/** A different change of the same kind, such as the next slide of a carousel, while nothing of that kind changed just before the key. */
const sameKind = (change: Change, seen: Change, idle: Change): boolean => KINDS.some((kind) => hasChange(change, [kind]) && hasChange(seen, [kind]) && !hasChange(idle, [kind]));

interface Press {
  /** What came back of the change right after the key, or null. */
  direct: Change | null;
  /** How long after the key the change came back when it was not there right away, or null. */
  lateMs: number | null;
  /** The change came before the key was pressed, after one of the keys before it. */
  early: boolean;
}

/** Wait with nothing pressed, press the key, and look whether the change that was `seen` comes back. What also changes during the wait does not count. */
async function pressAgain(page: Page, before: string[], key: string, waitMs: number, seen: Change, volatile: Set<string>): Promise<Press> {
  const start = await readSteady(page);
  for (const earlier of before) {
    await page.keyboard.press(earlier);
    await page.waitForTimeout(AFTER_KEY_MS);
  }
  const quiet = before.length > 0 ? await readSteady(page) : start;
  await page.waitForTimeout(waitMs);
  const rest = await readSteady(page);
  const idle = compareChange(quiet, rest, volatile);
  const early = hasChange(shared(seen, compareChange(start, rest, volatile)));
  await page.keyboard.press(key);
  const pressedAt = performance.now();
  await page.waitForTimeout(AFTER_KEY_MS);
  for (let first = true; ; first = false) {
    const change = without(compareChange(rest, await readSteady(page), volatile), idle);
    const back = hasChange(shared(seen, change));
    if (first && (back || sameKind(change, seen, idle))) return { direct: change, lateMs: null, early };
    const ms = performance.now() - pressedAt;
    if (back) return { direct: null, lateMs: ms, early };
    if (ms > LATE_MS) return { direct: null, lateMs: null, early };
    await page.waitForTimeout(POLL_MS);
  }
}

/** Presses a key again on pages in their starting state. A page on which nothing happened serves for the next press too. */
class Again {
  private held: FreshPage | null = null;
  /** What the page does with nothing pressed, watched once; also what turned out to be the work of no key. */
  private byItself: Change[] | null = null;
  private readonly open: () => Promise<FreshPage | null>;

  constructor(open: () => Promise<FreshPage | null>) {
    this.open = open;
  }

  /** Whether the page makes this change, or a part of it, by itself too. */
  async changesByItself(seen: Change, volatile: Set<string>): Promise<boolean> {
    if (this.byItself === null) {
      await this.drop();
      const page = await this.page();
      if (!page) return false;
      this.byItself = [];
      let last = await readSteady(page);
      for (let waited = 0; waited < WATCH_MS; waited += WATCH_STEP_MS) {
        await page.waitForTimeout(WATCH_STEP_MS);
        const now = await readSteady(page);
        const change = compareChange(last, now, volatile);
        if (hasChange(change)) this.byItself.push(change);
        last = now;
      }
      await this.drop();
    }
    return this.byItself.some((own) => hasChange(shared(seen, own)));
  }

  noteOwn(change: Change): void {
    this.byItself?.push(change);
  }

  /** The page of the press before, or a new one after `drop`. */
  async page(): Promise<Page | null> {
    this.held ??= await this.open();
    return this.held?.page ?? null;
  }

  async drop(): Promise<void> {
    const held = this.held;
    this.held = null;
    await held?.close();
  }
}

/** The key that made the change that was seen at `keys[at]`, with what of it came back; a reason when no key did. */
async function causeOf(keys: string[], at: number, seen: Change, volatile: Set<string>, again: Again): Promise<{ index: number; details: Change } | { reasonNl: string }> {
  const before = keys.slice(Math.max(0, at - KEYS_BACK), at);
  let details = seen;
  let late = false;
  let onChangedPage = false;
  for (let time = 0; time < WAITS_MS.length; ) {
    const page = await again.page();
    if (!page) return { reasonNl: NOT_REOPENED_NL };
    const press = await pressAgain(page, onChangedPage ? [] : before, keys[at]!, WAITS_MS[time]!, seen, volatile);
    if (press.direct) {
      const kept = shared(details, press.direct);
      if (hasChange(kept)) details = kept;
      time++;
      // Many keys do something every time (mute, the next slide): then the same page serves. One that opens something once needs a new one.
      onChangedPage = true;
      continue;
    }
    if (press.early || press.lateMs !== null || onChangedPage) await again.drop();
    if (onChangedPage) {
      onChangedPage = false;
      continue;
    }
    late = press.early || press.lateMs !== null;
    break;
  }
  if (onChangedPage) {
    await again.drop();
    return { index: at, details };
  }
  if (!late || (await again.changesByItself(seen, volatile))) return { reasonNl: NOT_REPEATED_NL };
  // The change came, only not right after this key: it belongs to a key that takes a while when it comes equally long after that key each time.
  for (let index = at; index >= Math.max(0, at - KEYS_BACK); index--) {
    let firstMs: number | null = null;
    let times = 0;
    for (const wait of LATE_WAITS_MS) {
      const page = await again.page();
      if (!page) return { reasonNl: NOT_REOPENED_NL };
      const press = await pressAgain(page, [], keys[index]!, wait, seen, volatile);
      const ms = press.direct ? AFTER_KEY_MS : press.lateMs;
      if (ms !== null || press.early) await again.drop();
      if (ms === null || press.early || Math.abs(ms - (firstMs ?? ms)) > LATE_SPREAD_MS) break;
      firstMs ??= ms;
      times++;
    }
    if (times === LATE_WAITS_MS.length) return { index, details: seen };
  }
  again.noteOwn(seen);
  return { reasonNl: NOT_REPEATED_NL };
}

/**
 * Press the keys one by one, with focus on the page itself, until the page reacts
 * (WCAG 2.1.4). A reaction is anything a user would notice: text that appears or goes, a
 * state that flips (a panel that expands, a player that pauses, a switch), a dialog, focus,
 * scrolling or another address. A change counts as a reaction only when it comes back each time
 * the key is pressed again and not while nothing is pressed: a carousel that turns, a clock or a
 * banner that shows after a while changes the page at some key too. What did not come back is in
 * `unattributed`. `open` gives the page in its starting state for that.
 * After a reaction the page is no longer in its starting state: the caller continues on a
 * fresh page with the keys from `next`.
 */
export async function firstKeyReaction(page: Page, keys: string[], open: () => Promise<FreshPage | null>): Promise<KeyRound> {
  let before = await readSteady(page);
  await page.waitForTimeout(IDLE_MS);
  const rest = await readSteady(page);
  const volatile = volatileText(before, rest);
  before = rest;
  const unattributed: UnattributedChange[] = [];
  const again = new Again(open);
  try {
    for (const [index, key] of keys.entries()) {
      await page.keyboard.press(key);
      await page.waitForTimeout(AFTER_KEY_MS);
      const after = await readSteady(page);
      const details = compareChange(before, after, volatile);
      if (!hasChange(details)) continue;
      // Only a number in the same text: a countdown that ticked while the key was pressed.
      if (!hasChange(details, ["url", "dialogs", "states", "scroll", "focus", "fullscreen"]) && onlyDigitsChanged(details)) {
        for (const entry of patternsOf(details)) volatile.add(entry);
        before = after;
        continue;
      }
      const cause = await causeOf(keys, index, details, volatile, again);
      if ("index" in cause) return { reaction: { key: keys[cause.index]!, index: cause.index, change: changeNl(cause.details)!, details: cause.details }, unattributed, next: cause.index + 1 < keys.length ? cause.index + 1 : null };
      unattributed.push({ key, change: changeNl(details)!, reasonNl: cause.reasonNl });
      // The page may have changed on while the key was pressed again elsewhere.
      const now = await readSteady(page);
      // Another page, a dialog or focus elsewhere: the keys after it would go to something else than the page as it opened.
      if (hasChange(compareChange(before, now, volatile), ["url", "dialogs", "focus", "fullscreen"]) || hasChange(details, ["url", "dialogs", "focus", "fullscreen"])) return { reaction: null, unattributed, next: index + 1 < keys.length ? index + 1 : null };
      before = now;
    }
    return { reaction: null, unattributed, next: null };
  } finally {
    await again.drop();
  }
}

/**
 * Take focus out of a field that takes text: a letter typed there is input, not a shortcut.
 * An opened dialog often puts focus in its first field. Says where focus was and whether it was taken away.
 */
export function leaveTextEntry(page: Page): Promise<{ focusWas: string | null; moved: boolean }> {
  return page.evaluate(() => {
    const loep = (window as unknown as { __loep: { deepActiveElement: () => HTMLElement | null; describe: (element: Element) => { tag: string; text: string; path: string[] } } }).__loep;
    const active = loep.deepActiveElement();
    if (!active || active === document.body || active === document.documentElement) return { focusWas: null, moved: false };
    const described = loep.describe(active);
    const typing = active.matches("input:not([type=button]):not([type=submit]):not([type=reset]):not([type=checkbox]):not([type=radio]):not([type=image]):not([type=file]):not([type=range]):not([type=color]),textarea,select,[contenteditable=''],[contenteditable=true],[role=textbox],[role=searchbox],[role=combobox],[role=listbox]");
    if (typing) active.blur();
    return { focusWas: `${described.tag} "${described.text.slice(0, 40)}" ${described.path.join(" >>> ")}`, moved: typing };
  });
}

type ArrowWalk = { from: string; key: string; reached: unknown[] };

/** Repeat one arrow-key walk from the keyboard probe and watch whether focus alone changes the context. Null when the starting element is gone. */
export async function probeArrowFocus(page: Page, walk: ArrowWalk, label: string): Promise<NonNullable<States["arrowFocus"]>[number] | null> {
  const focused = await page.evaluate((chain) => {
    const element = (window as unknown as { __loep: { resolve: (chain: string[]) => HTMLElement | null } }).__loep.resolve(chain);
    element?.focus();
    return element !== null;
  }, walk.from.split(" >>> "));
  if (!focused) return null;
  const before = await contextState(page);
  let change: string | null = null;
  for (let step = 0; step < walk.reached.length; step++) {
    await page.keyboard.press(walk.key);
    await page.waitForTimeout(120);
    const now = await contextState(page).catch(() => `adres ${page.url()}`);
    if (now !== before) {
      change = `na ${step + 1} keer ${walk.key}: ${now}`;
      break;
    }
  }
  return { page: label, fromTabStop: walk.from, key: walk.key, steps: walk.reached.length, contextChange: change };
}

/**
 * What the test browser itself registers on a page once it takes screenshots, runs the
 * engines and operates the mouse: measured on an empty page, so it can be told apart
 * from what a site registers. The page must be new; it is navigated to an empty document.
 */
export async function browserListeners(page: Page): Promise<Record<string, Record<string, number>>> {
  await page.goto("data:text/html,<title>leeg</title><button>knop</button>");
  await page.screenshot();
  await runEngines(page);
  await page.mouse.move(5, 5);
  await page.locator("button").hover();
  await page.locator("body").ariaSnapshot();
  return await page.evaluate(() => {
    const library = (window as unknown as { __loep: { collectFacts: () => unknown; listenerCounts: () => Record<string, Record<string, number>> } }).__loep;
    return library.listenerCounts();
  });
}
