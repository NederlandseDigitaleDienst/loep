import { join } from "node:path";
import type { Page, Request, WebSocket } from "playwright";
import { axInfo, call, handleFor } from "../browser/call.ts";
import { pictureFile } from "../browser/screenshot.ts";
import { isNotMeasured, orNotMeasured, type NotMeasured } from "../lib/not-measured.ts";
import type { Appeared, AppearedText } from "../lib/rundata.ts";
import { isMeaningfulWrite, isRefusedWrite } from "../lib/meaningful-write.ts";
import { muchRead, type StatusMessage } from "../lib/statusmessages.ts";
import { compareChange, onlyDigitsChanged, pattern, patternsOf, readChangeState, volatileText, type Change, type ChangeState } from "./change.ts";

export interface Described {
  ref: number;
  tag: string;
  text: string;
  path: string[];
  region: string | null;
  box: { x: number; y: number; width: number; height: number };
  [key: string]: unknown;
}

export const where = (element: { path: string[] }): string => element.path.join(" >>> ");
export const SETTLE_MS = 450;

export type ActivatedBy = "Enter" | "Space" | "click";

export interface Activation {
  found: boolean;
  by: ActivatedBy | null;
  /** A dialog, the aria-expanded or aria-selected of the trigger, the details around it, or the address changed. */
  stateChanged: boolean;
  /** What the activation did to the text of the page; null when no text appeared near the trigger or in a status region. */
  appeared: Appeared | null | NotMeasured;
  /** The run refused a request or message while the trigger was activated. */
  requestBlocked: boolean;
  /** The request or message after which no other way of pressing was tried, when nothing showed before it. */
  stoppedBy?: string;
}

/**
 * What on a page changes by itself (a clock, a carousel), and whether the page was watched for it:
 * text as patterns without digits, and the status regions whose text changed while nothing was
 * pressed. One per page: the triggers of a page share it.
 */
export interface TextWatch {
  patterns: Set<string>;
  /** Selector chains of status regions that changed by themselves: what appears in them is not counted. */
  regions: Set<string>;
  watched: boolean;
}

export const newTextWatch = (): TextWatch => ({ patterns: new Set<string>(), regions: new Set<string>(), watched: false });

export interface ActivateOptions {
  /** The trigger is an answer to a question: what it shows stays when it is pressed again, also away from it, and is its own all the same. */
  answer?: boolean;
  textWatch?: TextWatch;
  /** How many requests and messages the run refused so far, to see whether the activation caused one. */
  blocked?: () => number;
  /** How many socket messages of pages went to a server so far, also on sockets that opened before the activation. */
  socketsSent?: () => number;
}

const MAX_TEXTS = 5;
const MAX_TEXT_LENGTH = 120;
/**
 * How long a page is watched without doing anything, once per page, to tell what changes by itself
 * (a clock, a carousel that announces each slide) from what a trigger did.
 */
const IDLE_MS = 2000;
const IDLE_STEP_MS = 500;
/** After a reaction, the page is read again until its text holds still, for at most this long: "Laden..." comes before the results. */
const STABLE_MS = 1500;
const POLL_MS = 300;
/** How long new text is watched to see whether it goes away by itself. */
const TRANSIENT_MS = 1000;

interface WriteWatch {
  /** Requests to the site itself and socket messages, sent or refused, since the watch began. */
  count(): number;
  /** The run refused a request or a message since the watch began. */
  refused(): boolean;
  /** The first such request or message: method and address without the query. */
  first(): string | null;
  stop(): void;
}

const addressOf = (url: string): string => {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return url.split("?")[0]!;
  }
};

/**
 * Watch the requests and socket messages that could change something on the site: a write to the
 * site itself or to an address where the run may send (see `isMeaningfulWrite`), sent or refused.
 * A counter of visits that posts to another party is none. A refused request fails in the browser;
 * a refused or sent socket message is counted by the session, also on a socket that was already open.
 */
function watchWrites(page: Page, options: ActivateOptions): WriteWatch {
  let writes = 0;
  let refusals = 0;
  let first: string | null = null;
  const blockedAtStart = options.blocked?.() ?? 0;
  const sentAtStart = options.socketsSent?.() ?? 0;
  const meaningful = (request: Request): boolean => isMeaningfulWrite(page.url(), request);
  const onRequest = (request: Request): void => {
    if (!meaningful(request)) return;
    writes++;
    first ??= `${request.method()} ${addressOf(request.url())}`;
  };
  // The guard refuses a write by aborting it, as the form probe counts it.
  // Refused is wider than meaningful: a write to another domain of the same owner that the guard aborted still counts, a counter of visits does not.
  const onFailed = (request: Request): void => {
    if (!isRefusedWrite(request)) return;
    refusals++;
    first ??= `${request.method()} ${addressOf(request.url())}`;
  };
  // Without the counter of the session, at least the sockets that open now are seen.
  const onSocket = (socket: WebSocket): void =>
    void socket.on("framesent", () => {
      if (options.socketsSent) return;
      writes++;
      first ??= `SEND ${addressOf(socket.url())}`;
    });
  page.on("request", onRequest);
  page.on("requestfailed", onFailed);
  page.on("websocket", onSocket);
  const socketMessages = (): number => (options.socketsSent?.() ?? 0) - sentAtStart;
  const blocked = (): number => (options.blocked?.() ?? 0) - blockedAtStart;
  return {
    count: () => writes + refusals + socketMessages() + blocked(),
    refused: () => refusals > 0 || blocked() > 0,
    first: () => first ?? (socketMessages() > 0 ? "SEND (een bericht over een socket)" : blocked() > 0 ? "(een tegengehouden verzending)" : null),
    stop: () => {
      page.off("request", onRequest);
      page.off("requestfailed", onFailed);
      page.off("websocket", onSocket);
    },
  };
}

/** The subject of the sentence that says the text after a press was not read. */
const APPEARED_NL = "welke tekst na het bedienen verscheen";

const textChanged = (change: Change): boolean => !change.navigated && (change.appeared.length > 0 || change.disappeared.length > 0 || change.live.length > 0);

/** Read the page again until its text holds still, starting from a reading that differed from the one before the action. */
async function untilStable(page: Page, first: ChangeState, volatile: Set<string>): Promise<ChangeState> {
  let last = first;
  // Still means two readings in a row without a change: a request that takes most of a second shows no change in between.
  let quiet = 0;
  for (let waited = 0; waited < STABLE_MS && quiet < 2; waited += POLL_MS) {
    await page.waitForTimeout(POLL_MS);
    const next = await readChangeState(page);
    quiet = textChanged(compareChange(last, next, volatile)) ? 0 : quiet + 1;
    last = next;
  }
  return last;
}

/** Read the page after an action: once after settling, and until it holds still when it changed. */
async function readAfter(page: Page, before: ChangeState, volatile: Set<string>): Promise<ChangeState> {
  const first = await readChangeState(page);
  return textChanged(compareChange(before, first, volatile)) ? await untilStable(page, first, volatile) : first;
}

/** Watch the page for two seconds with nothing pressed, and note the text and the status regions that change by themselves. */
async function watchIdle(page: Page, watch: TextWatch): Promise<void> {
  let previous = await readChangeState(page);
  for (let waited = 0; waited < IDLE_MS; waited += IDLE_STEP_MS) {
    await page.waitForTimeout(IDLE_STEP_MS);
    const next = await readChangeState(page);
    for (const entry of volatileText(previous, next)) watch.patterns.add(entry);
    const idle = compareChange(previous, next);
    if (idle.appeared.length > 0) {
      const places = await call<TextPlace[]>(page, "textPlaces", [...new Set(idle.appeared)].slice(0, 60), null);
      for (const place of places) if (place.statusRegion) watch.regions.add(place.statusRegion.where);
    }
    previous = next;
  }
  watch.watched = true;
}

/**
 * Find the element on a fresh page and activate it the way a keyboard user would: Enter, then
 * Space, then a mouse click, until something changes. A change is a dialog, a state of the
 * trigger, the address, or text that appears near the trigger or in a status region. Text that
 * changes while nothing is pressed does not count, nor text that appears after Space scrolled the
 * page, nor what hovering alone shows before the click.
 *
 * When only text appeared and nothing was sent or refused, the trigger is activated once more to
 * see whether it hides the text again, and a third time to show it again.
 */
export async function activate(page: Page, path: string[], options: ActivateOptions = {}): Promise<Activation> {
  const present = await page.evaluate((chain) => {
    const library = (window as unknown as { __loep: { resolve: (chain: string[]) => HTMLElement | null; registry: Element[] } }).__loep;
    const element = library.resolve(chain);
    if (!element) return false;
    library.registry.length = 0;
    library.registry.push(element);
    element.focus();
    return true;
  }, path);
  if (!present) return { found: false, by: null, stateChanged: false, appeared: null, requestBlocked: false };
  const snapshot = (): Promise<string> =>
    page.evaluate(() => {
      const library = (window as unknown as { __loep: { visibleDialogs: () => unknown[]; registry: Element[] } }).__loep;
      const trigger = library.registry[0];
      const details = trigger?.closest("details");
      return JSON.stringify([library.visibleDialogs().length, trigger?.getAttribute("aria-expanded"), trigger?.getAttribute("aria-selected"), details?.open ?? null, location.href]);
    });
  const watch = options.textWatch ?? newTextWatch();
  if (!watch.watched) await watchIdle(page, watch);
  const volatile = watch.patterns;
  const startUrl = page.url();
  let labelAtStart: string | null = null;
  const writes = watchWrites(page, options);
  /** The label of the trigger read at once after the last press, before the page settles: a handler that removes the trigger has run by then, a timer seldom. */
  let labelAtPress: string | null = null;
  const press = async (by: ActivatedBy): Promise<void> => {
    if (by === "click") await (await handleFor(page, 0))?.click({ timeout: 2000 }).catch(() => undefined);
    else await page.keyboard.press(by);
    labelAtPress = await triggerLabel(page);
    await page.waitForTimeout(SETTLE_MS);
  };
  const result = (by: ActivatedBy, stateChanged: boolean, appeared: Appeared | null | NotMeasured): Activation => ({ found: true, by, stateChanged, appeared, requestBlocked: writes.refused() });
  // Not pressed again because something was sent or refused: say what.
  const stopped = (appeared: Appeared): Appeared => {
    const first = writes.first();
    return first ? { ...appeared, stoppedBy: first } : appeared;
  };
  /** Set per press: whether the trigger went away right after it, on a page where nothing turned by itself (see `revealedRegions`). */
  let revealOptions = { triggerGoneAtPress: false };
  const describe = (change: Change, focus: string | null): Promise<Appeared> => appearedOf(page, path, change, focus, watch, revealOptions);
  /**
   * Text that is new only because a hidden part became visible away from the trigger (`via: "revealed"`) counts only when
   * pressing again hid it and once more showed it: a part that a timer unhides looks the same. Without that toggle it goes
   * to `elsewhere`; null when nothing near the trigger or in a status region is left.
   */
  const unconfirmed = (appeared: Appeared): Appeared | null => {
    const kept = appeared.texts.filter((text) => text.via !== "revealed");
    if (kept.length === appeared.texts.length) return appeared;
    if (kept.length === 0) return null;
    // Revealed text is listed after the rest: what did not fit was revealed text too.
    return { ...appeared, texts: kept, moreTexts: 0, elsewhere: appeared.elsewhere + appeared.texts.length - kept.length + appeared.moreTexts };
  };
  /** Remember what is visible right before a press: what showed while the page was watched or the pointer moved is no reveal. */
  /** Whether the trigger was in view before anything was pressed: what a button on the back of a card does is not seen by whoever looks at the front. */
  let triggerSeen: boolean | null = null;
  const markBeforePress = async (): Promise<void> => {
    await call<number>(page, "markShown", true);
    const inView = await call<boolean>(page, "markDrawn", path);
    triggerSeen ??= inView;
  };
  const hasRevealed = (appeared: Appeared): boolean => appeared.texts.some((text) => text.via === "revealed");
  const redrawn = (): Promise<boolean> => adoptRedrawn(page, path, labelAtStart);
  const mayPress = async (by: ActivatedBy): Promise<boolean> => writes.count() === 0 && ((by === "click" && (await triggerConnected(page))) || (await triggerHasFocus(page)) || (await redrawn()));
  /**
   * The text of the page stayed the same, and something came into view all the same: a card that turned over, an answer
   * that had no height, a layer that was transparent, a picture. It is the trigger's when it stands near it, or when
   * pressing again hides it and once more shows it. Null when nothing came into view or only something far away.
   */
  const drawnReaction = async (by: ActivatedBy, focusAfter: string | null): Promise<Activation | null> => {
    const key = (place: DrawnPlace): string => `${place.where}|${place.text}`;
    const read = (): Promise<DrawnPlace[]> => call<DrawnPlace[]>(page, "drawnSince", path);
    const stable = async (): Promise<DrawnPlace[]> => {
      let last = await read();
      for (let waited = 0; waited < STABLE_MS; waited += POLL_MS) {
        await page.waitForTimeout(POLL_MS);
        const next = await read();
        const still = next.map(key).join("\n") === last.map(key).join("\n");
        last = next;
        if (still) break;
      }
      return last;
    };
    if (triggerSeen === false || (await read()).length === 0) return null;
    const shown = await stable();
    const appeared = (places: DrawnPlace[], closesAgain: boolean | null): Appeared => ({ ...drawnTexts(places), elsewhere: shown.length - places.length, disappeared: 0, focusAfter, transient: false, closesAgain });
    const near = shown.filter((place) => place.near);
    const once = (closesAgain: boolean | null): Activation | null => (near.length === 0 ? null : result(by, false, closesAgain === null && writes.count() > 0 ? stopped(appeared(near, null)) : appeared(near, closesAgain)));
    if (shown.length === 0) return null;
    if (!(await mayPress(by))) return once(null);
    await press(by);
    const second = new Set((await stable()).map(key));
    const gone = shown.filter((place) => !second.has(key(place)));
    if (gone.length === 0) return once(false);
    if (!(await mayPress(by))) return once(null);
    await press(by);
    const third = new Set((await stable()).map(key));
    const back = gone.filter((place) => third.has(key(place)));
    if (back.length === 0 || (await call<boolean>(page, "isSeriesControl", path))) return once(false);
    return result(by, false, appeared(back, true));
  };
  try {
    labelAtStart = await triggerLabel(page);
    let before = await readChangeState(page);
    await call<number>(page, "markStatusRegions");
    let signalBefore = await snapshot();
    for (const by of ["Enter", "Space", "click"] as const) {
      // A press that sent or tried to send something, without anything to see: no other way of pressing after it.
      if (by !== "Enter" && writes.count() > 0) {
        const first = writes.first();
        return { found: true, by: null, stateChanged: false, appeared: null, requestBlocked: writes.refused(), ...(first ? { stoppedBy: first } : {}) };
      }
      // Space goes to whatever has focus: put it back on the trigger. An element that takes no focus (a div with a role, without
      // tabindex) gets no Space; the click is still tried.
      if (by === "Space" && !(await triggerHasFocus(page))) {
        await page.evaluate(() => (window as unknown as { __loep: { registry: HTMLElement[] } }).__loep.registry[0]?.focus()).catch(() => undefined);
        if (!(await triggerHasFocus(page))) continue;
      }
      revealOptions = { triggerGoneAtPress: false };
      if (by === "click") {
        // A click moves the pointer onto the trigger first: what hovering shows (a tooltip, a menu) is no reaction to the click.
        await (await handleFor(page, 0))?.hover({ timeout: 2000 }).catch(() => undefined);
        await page.waitForTimeout(SETTLE_MS);
        before = await readChangeState(page);
        await call<number>(page, "markStatusRegions");
        signalBefore = await snapshot();
      }
      await markBeforePress();
      const labelBefore = await triggerLabel(page);
      await press(by);
      // empty: a page that does not answer right after a press is being replaced, which is a change too
      if ((await snapshot().catch(() => null)) !== signalBefore) {
        // Text is compared only while the document stayed: a new address can be a page that is still loading.
        if (page.url() !== startUrl) return result(by, true, null);
        const appeared = await orNotMeasured(
          APPEARED_NL,
          (async () => {
            const after = await readAfter(page, before, volatile);
            return describe(compareChange(before, after, volatile), after.focus);
          })(),
        );
        return result(by, true, isNotMeasured(appeared) || appeared.texts.length > 0 ? appeared : null);
      }
      const first = await readChangeState(page);
      const firstChange = compareChange(before, first, volatile);
      // Right after the press: whether the trigger went or changed, and where focus went. A banner that takes focus later does not count.
      const labelAtFirst = await triggerLabel(page);
      revealOptions = { triggerGoneAtPress: labelBefore !== null && labelAtPress === null && labelAtFirst === null };
      const focusIntoRevealed = await call<boolean>(page, "focusInRevealed", path, revealOptions);
      // Space scrolls a page: a button that shows on scrolling (back to the top) is no reaction to it.
      if (!textChanged(firstChange) || (by === "Space" && firstChange.scrolled !== null)) {
        const drawn = by === "Space" && firstChange.scrolled !== null ? null : await drawnReaction(by, first.focus);
        if (drawn) return drawn;
        before = await readChangeState(page);
        continue;
      }
      // A clock or a countdown that ticked meanwhile: set it aside and go on.
      if (onlyDigitsChanged(firstChange)) {
        for (const entry of patternsOf(firstChange)) volatile.add(entry);
        before = first;
        continue;
      }
      // Read where the text stands right away: a short message can be gone a moment later.
      const early = await orNotMeasured(APPEARED_NL, describe(firstChange, first.focus));
      if (isNotMeasured(early)) return result(by, false, early);
      // Then wait until the page holds still: "Laden..." comes before the results, and those count.
      const after = await untilStable(page, first, volatile);
      // An animated accordion sets aria-expanded when its animation ends.
      const stateLater = (await snapshot().catch(() => null)) !== signalBefore; // empty: as above, a page being replaced
      const change = compareChange(before, after, volatile);
      const appeared = textChanged(change) ? await orNotMeasured(APPEARED_NL, describe(change, after.focus)) : null;
      if (isNotMeasured(appeared)) return result(by, stateLater, appeared);
      if (stateLater) return result(by, true, appeared && appeared.texts.length > 0 ? appeared : null);
      // Not toggled: revealed text alone does not count. The same holds for each return below that did not toggle.
      // Nothing near the trigger or in a status region now, but there was a moment ago: a short message that went by itself.
      const went = early.texts.length > 0 ? unconfirmed(early) : null;
      const nearNow = appeared ? appeared.texts.filter((text) => text.via !== "revealed").length : 0;
      if (went && nearNow === 0) return result(by, false, { ...went, transient: true, closesAgain: false });
      if (!appeared || appeared.texts.length === 0) {
        before = after;
        continue;
      }
      // A reveal that a timer cannot fake: focus went into the part that became visible, or the trigger went away or changed its label.
      const oneWay = !hasRevealed(appeared) ? null : focusIntoRevealed ? ("focus erin" as const) : labelAtFirst !== labelBefore ? ("knop veranderde" as const) : options.answer ? ("antwoord op een vraag" as const) : null;
      /**
       * Ends the reaction without a toggle. Revealed text stays when the reveal was one way (`oneWay`). Otherwise it is set aside;
       * when nothing else is left, the next way of pressing is tried, unless something was sent or refused or focus left the
       * trigger: then the revealed text is returned as not checked, and the trigger is not pressed again.
       */
      const endWith = async (shown: Appeared, make: (kept: Appeared) => Appeared): Promise<Activation | null> => {
        if (oneWay && hasRevealed(shown)) return result(by, false, make({ ...shown, revealedCheck: oneWay }));
        const kept = unconfirmed(shown);
        if (kept) return result(by, false, make(kept));
        const unchecked: Appeared = { ...shown, closesAgain: null, revealedCheck: "niet opnieuw bediend" };
        if (writes.count() > 0) return result(by, false, stopped(unchecked));
        // Space and a click after Enter go to whatever has focus now: not pressed when that is no longer the trigger.
        if (by !== "click" && !(await triggerHasFocus(page))) return result(by, false, unchecked);
        before = await readChangeState(page);
        return null;
      };
      if (writes.count() > 0) {
        const ended = await endWith(appeared, stopped);
        if (ended) return ended;
        continue;
      }
      // The text of a status region is its pieces joined; each listed text is shortened from the front.
      const shownIn = (chunks: string[], text: AppearedText): boolean => chunks.join(" ").includes(text.text);
      // What the toggle is judged on: the text near the trigger or in a status region, or else the revealed text.
      const near = appeared.texts.filter((text) => text.via !== "revealed");
      let core = near.length > 0 ? near : appeared.texts;
      const stillShown = (chunks: string[]): boolean => core.every((text) => shownIn(chunks, text));
      await page.waitForTimeout(TRANSIENT_MS);
      if (!stillShown((await readChangeState(page)).chunks)) {
        const ended = await endWith(appeared, (kept) => ({ ...kept, transient: true, closesAgain: false }));
        if (ended) return ended;
        continue;
      }
      // A key goes to whatever has focus: only press it again while that is still the trigger, and never once something was sent or refused.
      if (writes.count() > 0) {
        const ended = await endWith(appeared, stopped);
        if (ended) return ended;
        continue;
      }
      if (!(await mayPress(by))) {
        const ended = await endWith(appeared, (kept) => kept);
        if (ended) return ended;
        continue;
      }
      await press(by);
      const second = await readAfter(page, after, volatile);
      if (writes.count() > 0) {
        const ended = await endWith(appeared, stopped);
        if (ended) return ended;
        continue;
      }
      // Revealed text that the second press left standing is not the trigger's (a part a timer unhid): it goes to elsewhere.
      const hidden = appeared.texts.filter((text) => text.via === "revealed" && !shownIn(second.chunks, text));
      const dropped = appeared.texts.length - near.length - hidden.length;
      let shown: Appeared = dropped === 0 ? appeared : { ...appeared, texts: [...near, ...hidden], moreTexts: 0, elsewhere: appeared.elsewhere + dropped + appeared.moreTexts };
      if (shown.texts.length === 0) {
        const ended = await endWith(appeared, (kept) => ({ ...kept, closesAgain: false }));
        if (ended) return ended;
        continue;
      }
      if (near.length === 0) core = hidden;
      // A real toggle brings the text near the trigger back to how it was; a switcher (next slide, next tip) shows something else there.
      // Text further away (a banner that came late, a part a timer unhid) is left out, as it was when the reaction was seen.
      const newAfterSecond = (await describe(compareChange(before, second, volatile), second.focus)).texts.filter((text) => text.via !== "revealed");
      const backAgain = !stillShown(second.chunks) && newAfterSecond.length === 0;
      if (!backAgain) {
        const ended = await endWith(shown, (kept) => ({ ...kept, closesAgain: false }));
        if (ended) return ended;
        continue;
      }
      if (!(await mayPress(by))) {
        const ended = await endWith(shown, (kept) => (writes.count() > 0 ? stopped(kept) : kept));
        if (ended) return ended;
        continue;
      }
      await press(by);
      const third = await readAfter(page, second, volatile);
      // A series of two parts comes back to the first one on the second press: that is going on, not closing.
      const closesAgain = stillShown(third.chunks) && !(await call<boolean>(page, "isSeriesControl", path));
      // Revealed text that did not come back on the third press was not the trigger's either (a carousel that turned meanwhile).
      if (!closesAgain) {
        const ended = await endWith(shown, (kept) => ({ ...kept, closesAgain: false }));
        if (ended) return ended;
        continue;
      }
      // Next to text near the trigger, revealed text counts only when it came back with it.
      const back = near.length > 0 ? hidden.filter((text) => shownIn(third.chunks, text)) : hidden;
      if (back.length < hidden.length) shown = { ...shown, texts: [...near, ...back], elsewhere: shown.elsewhere + hidden.length - back.length };
      shown = { ...shown, closesAgain, ...(back.length > 0 ? { revealedCheck: "wisselt" as const } : {}) };
      // Next to a changed label or a line of text, a part that stood in the page without being seen can have opened as well.
      const drawn = (await call<DrawnPlace[]>(page, "drawnSince", path)).filter((place) => place.near && !shown.texts.some((text) => text.text === place.text.slice(0, MAX_TEXT_LENGTH)));
      const room = drawnTexts(drawn).texts.slice(0, MAX_TEXTS - shown.texts.length);
      if (drawn.length > 0) shown = { ...shown, texts: [...shown.texts, ...room], moreTexts: shown.moreTexts + drawn.length - room.length };
      return result(by, false, shown);
    }
    return { found: true, by: null, stateChanged: false, appeared: null, requestBlocked: writes.refused() };
  } finally {
    writes.stop();
  }
}

/** What came into view without the text of the page changing, as `Appeared` lists it. Assistive technology had it all along, so nothing was told. */
function drawnTexts(places: DrawnPlace[]): Pick<Appeared, "texts" | "moreTexts"> {
  const texts = places.map((place) => ({ text: place.text.slice(0, MAX_TEXT_LENGTH), where: place.where, region: place.region, statusRegion: null, announced: false, via: "drawn" as const, hiddenBefore: place.was }));
  return { texts: texts.slice(0, MAX_TEXTS), moreTexts: Math.max(0, texts.length - MAX_TEXTS) };
}

function triggerConnected(page: Page): Promise<boolean> {
  return page.evaluate(() => (window as unknown as { __loep: { registry: Element[] } }).__loep.registry[0]?.isConnected === true);
}

/**
 * When the page drew the trigger again (the old element left the document), go on with the button that stands in its
 * place: only one whose name undoes what the trigger did, or is the name it had before. It gets focus. False otherwise.
 */
async function adoptRedrawn(page: Page, path: string[], labelAtStart: string | null): Promise<boolean> {
  if (await triggerConnected(page)) return false;
  const take = (adopt: boolean): Promise<string[] | null> =>
    page.evaluate(
      ([chain, really]) => {
        const library = (window as unknown as { __loep: { registry: Element[]; resolve: (chain: string[]) => HTMLElement | null } }).__loep;
        const element = library.resolve(chain as string[]);
        if (!element || !element.matches("button,[role=button],summary") || element.getBoundingClientRect().width === 0) return null;
        if (really) {
          library.registry.length = 0;
          library.registry.push(element);
          element.focus();
        }
        return [element.textContent ?? "", element.getAttribute("aria-label") ?? "", element.getAttribute("title") ?? ""].map((part) => part.replace(/\s+/g, " ").trim());
      },
      [path, adopt] as const,
    );
  const names = await take(false);

  if (!names) return false;
  const same = labelAtStart !== null && names.join("|").replace(/\d+/g, "#") === labelAtStart;
  const name = names.find((part) => part !== "");
  if (!same && (name === undefined || !UNDOES_NAME.test(names[1] || name))) return false;
  await take(true);
  return await triggerHasFocus(page);
}

/** The text, name and title of the trigger as it is now, with digits masked; null when it left the page or is not shown. */
function triggerLabel(page: Page): Promise<string | null> {
  return page
    .evaluate(() => {
      const trigger = (window as unknown as { __loep: { registry: Element[] } }).__loep.registry[0];
      if (!trigger || !trigger.isConnected) return null;
      const rect = trigger.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0 || !trigger.checkVisibility({ visibilityProperty: true })) return null;
      // Digits are masked: a counter or a time in the label changes by itself.
      return [trigger.textContent ?? "", trigger.getAttribute("aria-label") ?? "", trigger.getAttribute("title") ?? ""].map((part) => part.replace(/\s+/g, " ").trim().replace(/\d+/g, "#")).join("|");
    })
    .catch(() => null); // empty: a page that does not answer has no trigger left to press
}

function triggerHasFocus(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const library = (window as unknown as { __loep: { registry: Element[]; deepActiveElement: () => Element | null } }).__loep;
    return library.registry[0] !== undefined && library.deepActiveElement() === library.registry[0];
  });
}

interface TextPlace {
  text: string;
  where: string | null;
  region: string | null;
  near: boolean;
  /** In a part of the page that was hidden with this text and became visible since the last `markShown` (see `revealedRegions`). */
  revealed?: boolean;
  /** The element that holds it was not in the page at the last `markShown`: the page added it rather than showing what it held. */
  added?: boolean;
  statusRegion: { where: string; role: string | null; ariaLive: string | null } | null;
}

/** Whether a status region tells its new text by itself; null where screen readers differ (a region that was hidden or not there, not an alert). */
export function announcedBy(role: string | null, ariaLive: string | null, before: string | null): boolean | null {
  if (ariaLive === "off") return false;
  if (role === "alert") return true;
  if (before === "verborgen" || before === "niet in de pagina") return null;
  return true;
}

/** What a visitor sees since the last `markDrawn` that stood in the page out of view (see `drawnSince`). */
interface DrawnPlace {
  text: string;
  where: string;
  region: string | null;
  near: boolean;
  was: NonNullable<AppearedText["hiddenBefore"]>;
}

/**
 * A control drawn again in the place of the trigger is pressed as the trigger only when its name says it undoes what the
 * trigger did, or is the name the trigger had. Any other name ("Ja, verwijderen") is another action.
 */
const UNDOES_NAME = /^(sluit(en)?|verberg(en)?|inklappen|dichtklappen|terugdraaien|close|hide|collapse|×|✕|✖)\b|\b(sluiten|verbergen|inklappen|minder)$|^[×✕✖]$/i;

const regionName = (role: string | null, ariaLive: string | null): string => [role ? `role=${role}` : null, ariaLive !== null ? `aria-live=${ariaLive}` : null].filter(Boolean).join(" ");

/**
 * The new text near the trigger and in status regions, from a change that `activate` saw. A
 * status region is taken as the page reports it (`statusMessages`), with how it was before;
 * other text only when it stands near the trigger.
 */
async function appearedOf(page: Page, path: string[], change: Change, focusAfter: string | null, watch: TextWatch, revealOptions: { triggerGoneAtPress: boolean }): Promise<Appeared> {
  const messages = (await call<{ messages: StatusMessage[] }>(page, "statusMessages")).messages
    // A status region that changed by itself while nothing was pressed says nothing about the trigger.
    .filter((message) => !watch.patterns.has(pattern(message.text)) && !watch.regions.has(message.where));
  const chunks = [...new Set(change.appeared)].slice(0, 60);
  const places = await call<TextPlace[]>(page, "textPlaces", chunks, path, revealOptions);
  const inRegion = (message: StatusMessage): TextPlace | undefined => places.find((place) => place.statusRegion?.where === message.where);
  const all: AppearedText[] = [
    ...messages.map((message) => ({
      text: message.text.slice(0, MAX_TEXT_LENGTH),
      where: message.where,
      region: inRegion(message)?.region ?? null,
      statusRegion: regionName(message.role, message.ariaLive),
      announced: announcedBy(message.role, message.ariaLive, message.before),
      regionBefore: message.before,
    })),
    ...places
      .filter((place): place is TextPlace & { where: string } => place.where !== null && place.statusRegion === null && place.near)
      .map((place) => ({ text: place.text.slice(0, MAX_TEXT_LENGTH), where: place.where, region: place.region, statusRegion: null, announced: false, ...(place.added === true ? { added: true as const } : {}) })),
    // Text away from the trigger in a part that became visible: `activate` keeps it only when pressing again hides it.
    ...places
      .filter((place): place is TextPlace & { where: string } => place.where !== null && place.statusRegion === null && !place.near && place.revealed === true)
      .map((place) => ({ text: place.text.slice(0, MAX_TEXT_LENGTH), where: place.where, region: place.region, statusRegion: null, announced: false, ...(place.added === true ? { added: true as const } : {}), via: "revealed" as const })),
  ];
  const much = muchRead(messages);
  return {
    ...(much.length > 0 ? { muchRead: much } : {}),
    texts: all.slice(0, MAX_TEXTS),
    moreTexts: Math.max(0, all.length - MAX_TEXTS),
    elsewhere: places.filter((place) => place.where !== null && place.statusRegion === null && !place.near && place.revealed !== true).length,
    disappeared: change.disappeared.length,
    focusAfter,
    transient: false,
    closesAgain: null,
  };
}

/**
 * What an expander or a tab reveals is on screen only while it is open, and is in no other
 * screenshot. Scroll the trigger to the top of the window, so the revealed content below it is in the picture.
 */
export async function revealedScreenshot(page: Page, outDir: string, file: string): Promise<string> {
  await page.evaluate(() => {
    const trigger = (window as unknown as { __loep: { registry: Element[] } }).__loep.registry[0];
    if (trigger) window.scrollBy({ top: trigger.getBoundingClientRect().top - 120, behavior: "instant" });
  });
  await page.waitForTimeout(SETTLE_MS);
  await pictureFile(page, join(outDir, file));
  return file;
}

export async function namesWithin(page: Page, containerRef: number): Promise<{ role: string | null; name: string | null }[]> {
  const elements = await call<Described[]>(page, "interactiveWithin", containerRef);
  const cdp = await page.context().newCDPSession(page);
  const names: { role: string | null; name: string | null }[] = [];
  for (const element of elements.slice(0, 60)) {
    const info = await axInfo(cdp, element.ref);
    names.push({ role: info?.role ?? element.tag, name: info?.name ?? null });
  }
  await cdp.detach();
  return names;
}

/** Where the user is: the address and how many dialogs are open. A change here is a change of context. */
export function contextState(page: Page): Promise<string> {
  return page.evaluate(() => {
    const library = (window as unknown as { __loep: { visibleDialogs: () => unknown[] } }).__loep;
    return `adres ${location.href}, ${library.visibleDialogs().length} vensters open`;
  });
}
