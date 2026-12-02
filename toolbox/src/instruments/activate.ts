import { join } from "node:path";
import type { Page, Request, WebSocket } from "playwright";
import { axInfo, call, handleFor } from "../browser/call.ts";
import type { Appeared, AppearedText } from "../lib/rundata.ts";
import { isMeaningfulWrite, isRefusedWrite } from "../lib/meaningful-write.ts";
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
  appeared: Appeared | null;
  /** The run refused a request or message while the trigger was activated. */
  requestBlocked: boolean;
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
    first: () => first ?? (socketMessages() > 0 ? "SEND (een bericht over een socket)" : blocked() > 0 ? "SEND (een tegengehouden bericht over een socket)" : null),
    stop: () => {
      page.off("request", onRequest);
      page.off("requestfailed", onFailed);
      page.off("websocket", onSocket);
    },
  };
}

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
      const places = await call<TextPlace[]>(page, "textPlaces", [...new Set(idle.appeared)].slice(0, 60), null).catch(() => [] as TextPlace[]);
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
  const writes = watchWrites(page, options);
  const press = async (by: ActivatedBy): Promise<void> => {
    if (by === "click") await (await handleFor(page, 0))?.click({ timeout: 2000 }).catch(() => undefined);
    else await page.keyboard.press(by);
    await page.waitForTimeout(SETTLE_MS);
  };
  const result = (by: ActivatedBy, stateChanged: boolean, appeared: Appeared | null): Activation => ({ found: true, by, stateChanged, appeared, requestBlocked: writes.refused() });
  // Not pressed again because something was sent or refused: say what.
  const stopped = (appeared: Appeared): Appeared => {
    const first = writes.first();
    return first ? { ...appeared, stoppedBy: first } : appeared;
  };
  const describe = (change: Change, focus: string | null): Promise<Appeared> => appearedOf(page, path, change, focus, watch);
  try {
    let before = await readChangeState(page);
    await call<number>(page, "markStatusRegions");
    let signalBefore = await snapshot();
    for (const by of ["Enter", "Space", "click"] as const) {
      if (by === "click") {
        // A click moves the pointer onto the trigger first: what hovering shows (a tooltip, a menu) is no reaction to the click.
        await (await handleFor(page, 0))?.hover({ timeout: 2000 }).catch(() => undefined);
        await page.waitForTimeout(SETTLE_MS);
        before = await readChangeState(page);
        await call<number>(page, "markStatusRegions");
        signalBefore = await snapshot();
      }
      await press(by);
      if ((await snapshot().catch(() => null)) !== signalBefore) {
        // Text is compared only while the document stayed: a new address can be a page that is still loading.
        const after = page.url() === startUrl ? await readAfter(page, before, volatile).catch(() => null) : null;
        const appeared = after ? await describe(compareChange(before, after, volatile), after.focus) : null;
        return result(by, true, appeared && appeared.texts.length > 0 ? appeared : null);
      }
      const first = await readChangeState(page);
      const firstChange = compareChange(before, first, volatile);
      // Space scrolls a page: a button that shows on scrolling (back to the top) is no reaction to it.
      if (!textChanged(firstChange) || (by === "Space" && firstChange.scrolled !== null)) {
        before = first;
        continue;
      }
      // A clock or a countdown that ticked meanwhile: set it aside and go on.
      if (onlyDigitsChanged(firstChange)) {
        for (const entry of patternsOf(firstChange)) volatile.add(entry);
        before = first;
        continue;
      }
      // Read where the text stands right away: a short message can be gone a moment later.
      const early = await describe(firstChange, first.focus);
      // Then wait until the page holds still: "Laden..." comes before the results, and those count.
      const after = await untilStable(page, first, volatile);
      // An animated accordion sets aria-expanded when its animation ends.
      const stateLater = (await snapshot().catch(() => null)) !== signalBefore;
      const change = compareChange(before, after, volatile);
      const appeared = textChanged(change) ? await describe(change, after.focus) : null;
      if (stateLater) return result(by, true, appeared && appeared.texts.length > 0 ? appeared : null);
      if (!appeared || appeared.texts.length === 0) {
        // Nothing near the trigger or in a status region now, but there was a moment ago: a short message that went by itself.
        if (early.texts.length > 0) return result(by, false, { ...early, transient: true, closesAgain: false });
        before = after;
        continue;
      }
      if (writes.count() > 0) return result(by, false, stopped(appeared));
      // The text of a status region is its pieces joined; each listed text is shortened from the front.
      const stillShown = (chunks: string[]): boolean => {
        const shown = chunks.join(" ");
        return appeared.texts.every((text) => shown.includes(text.text));
      };
      await page.waitForTimeout(TRANSIENT_MS);
      if (!stillShown((await readChangeState(page)).chunks)) return result(by, false, { ...appeared, transient: true, closesAgain: false });
      // A key goes to whatever has focus: only press it again while that is still the trigger, and never once something was sent or refused.
      if (writes.count() > 0) return result(by, false, stopped(appeared));
      const mayPress = async (): Promise<boolean> => writes.count() === 0 && (by === "click" || (await triggerHasFocus(page)));
      if (!(await mayPress())) return result(by, false, appeared);
      await press(by);
      const second = await readAfter(page, after, volatile);
      if (writes.count() > 0) return result(by, false, stopped(appeared));
      // A real toggle brings the text near the trigger back to how it was; a switcher (next slide, next tip) shows something else there.
      // Text further away (a banner that came late) is left out, as it was when the reaction was seen.
      const backAgain = !stillShown(second.chunks) && (await describe(compareChange(before, second, volatile), second.focus)).texts.length === 0;
      if (!backAgain) return result(by, false, { ...appeared, closesAgain: false });
      if (!(await mayPress())) return result(by, false, writes.count() > 0 ? stopped(appeared) : appeared);
      await press(by);
      const third = await readAfter(page, second, volatile);
      return result(by, false, { ...appeared, closesAgain: stillShown(third.chunks) });
    }
    return { found: true, by: null, stateChanged: false, appeared: null, requestBlocked: writes.refused() };
  } finally {
    writes.stop();
  }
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
  statusRegion: { where: string; role: string | null; ariaLive: string | null } | null;
}

interface StatusMessage {
  text: string;
  role: string | null;
  ariaLive: string | null;
  where: string;
  before: string;
}

/** Whether a status region tells its new text by itself; null where screen readers differ (a region that was hidden or not there, not an alert). */
export function announcedBy(role: string | null, ariaLive: string | null, before: string | null): boolean | null {
  if (ariaLive === "off") return false;
  if (role === "alert") return true;
  if (before === "verborgen" || before === "niet in de pagina") return null;
  return true;
}

const regionName = (role: string | null, ariaLive: string | null): string => [role ? `role=${role}` : null, ariaLive !== null ? `aria-live=${ariaLive}` : null].filter(Boolean).join(" ");

/**
 * The new text near the trigger and in status regions, from a change that `activate` saw. A
 * status region is taken as the page reports it (`statusMessages`), with how it was before;
 * other text only when it stands near the trigger.
 */
async function appearedOf(page: Page, path: string[], change: Change, focusAfter: string | null, watch: TextWatch): Promise<Appeared> {
  const messages = (await call<{ messages: StatusMessage[] }>(page, "statusMessages").then((report) => report.messages, () => [] as StatusMessage[]))
    // A status region that changed by itself while nothing was pressed says nothing about the trigger.
    .filter((message) => !watch.patterns.has(pattern(message.text)) && !watch.regions.has(message.where));
  const chunks = [...new Set(change.appeared)].slice(0, 60);
  const places = await call<TextPlace[]>(page, "textPlaces", chunks, path).catch(() => [] as TextPlace[]);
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
      .map((place) => ({ text: place.text.slice(0, MAX_TEXT_LENGTH), where: place.where, region: place.region, statusRegion: null, announced: false })),
  ];
  return {
    texts: all.slice(0, MAX_TEXTS),
    moreTexts: Math.max(0, all.length - MAX_TEXTS),
    elsewhere: places.filter((place) => place.where !== null && place.statusRegion === null && !place.near).length,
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
  await page.screenshot({ path: join(outDir, file), animations: "disabled" });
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
