import { join } from "node:path";
import type { Page } from "playwright";
import { axInfo, call, handleFor } from "../browser/call.ts";
import type { Appeared } from "../lib/rundata.ts";
import { compareChange, onlyDigitsChanged, patternsOf, readChangeState, volatileText, type Change } from "./change.ts";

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
  /** What the activation did to the text of the page; null when nothing appeared or went. */
  appeared: Appeared | null;
}

const MAX_TEXTS = 5;
const MAX_TEXT_LENGTH = 120;
/** How long the page is watched without doing anything, to tell text that changes by itself (a clock, a carousel) from what a key did. */
const IDLE_MS = 400;

/**
 * Find the element on a fresh page and activate it the way a keyboard user would: Enter, then
 * Space, then a mouse click, until something changes. A change is a dialog, a state of the
 * trigger, the address, or text that appears or goes (in a status region or elsewhere). Text
 * that also changes while nothing is pressed does not count.
 */
export async function activate(page: Page, path: string[]): Promise<Activation> {
  const present = await page.evaluate((chain) => {
    const library = (window as unknown as { __loep: { resolve: (chain: string[]) => HTMLElement | null; registry: Element[] } }).__loep;
    const element = library.resolve(chain);
    if (!element) return false;
    library.registry.length = 0;
    library.registry.push(element);
    element.focus();
    return true;
  }, path);
  if (!present) return { found: false, by: null, stateChanged: false, appeared: null };
  const snapshot = (): Promise<string> =>
    page.evaluate(() => {
      const library = (window as unknown as { __loep: { visibleDialogs: () => unknown[]; registry: Element[] } }).__loep;
      const trigger = library.registry[0];
      const details = trigger?.closest("details");
      return JSON.stringify([library.visibleDialogs().length, trigger?.getAttribute("aria-expanded"), trigger?.getAttribute("aria-selected"), details?.open ?? null, location.href]);
    });
  const startUrl = page.url();
  const idleStart = await readChangeState(page);
  await page.waitForTimeout(IDLE_MS);
  let before = await readChangeState(page);
  const volatile = volatileText(idleStart, before);
  await call<number>(page, "markStatusRegions");
  const signalBefore = await snapshot();
  const perform = async (by: ActivatedBy): Promise<void> => {
    if (by === "click") {
      const handle = await handleFor(page, 0);
      await handle?.click({ timeout: 2000 }).catch(() => undefined);
    } else await page.keyboard.press(by);
    await page.waitForTimeout(SETTLE_MS);
  };
  for (const by of ["Enter", "Space", "click"] as const) {
    await perform(by);
    if ((await snapshot()) !== signalBefore) {
      // Text is compared only while the document stayed: a new address can be a page that is still loading.
      const after = page.url() === startUrl ? await readChangeState(page).catch(() => null) : null;
      const change = after ? compareChange(before, after, volatile) : null;
      const appeared = change && textChanged(change) ? await appearedOf(page, change, after!.focus, null) : null;
      return { found: true, by, stateChanged: true, appeared };
    }
    const after = await readChangeState(page);
    const change = compareChange(before, after, volatile);
    if (change.navigated || !textChanged(change)) {
      before = after;
      continue;
    }
    // A clock or a countdown that ticked meanwhile: set it aside and go on.
    if (onlyDigitsChanged(change)) {
      for (const entry of patternsOf(change)) volatile.add(entry);
      before = after;
      continue;
    }
    // Text that goes on changing while nothing is pressed was not this trigger.
    await page.waitForTimeout(IDLE_MS);
    const rest = await readChangeState(page);
    if (textChanged(compareChange(after, rest, volatile))) {
      for (const entry of [...volatileText(after, rest), ...volatileText(before, after)]) volatile.add(entry);
      before = rest;
      continue;
    }
    let closesAgain: boolean | null = null;
    // A key goes to whatever has focus: only press it again while that is still the trigger.
    if (change.appeared.length > 0 && (by === "click" || (await triggerHasFocus(page)))) {
      await perform(by);
      const shown = new Set((await readChangeState(page)).chunks);
      closesAgain = change.appeared.every((text) => !shown.has(text));
      // Open it again, for whatever is measured or pictured next.
      if (closesAgain) await perform(by);
    }
    return { found: true, by, stateChanged: false, appeared: await appearedOf(page, change, after.focus, closesAgain) };
  }
  return { found: true, by: null, stateChanged: false, appeared: null };
}

function triggerHasFocus(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const library = (window as unknown as { __loep: { registry: Element[]; deepActiveElement: () => Element | null } }).__loep;
    return library.registry[0] !== undefined && library.deepActiveElement() === library.registry[0];
  });
}

const textChanged = (change: Change): boolean => !change.navigated && (change.appeared.length > 0 || change.disappeared.length > 0 || change.live.length > 0);

/** The new text with its place and whether a status region tells it, from a change that `activate` saw. */
async function appearedOf(page: Page, change: Change, focusAfter: string | null, closesAgain: boolean | null): Promise<Appeared> {
  // Text that only changed inside a status region (the same words elsewhere on the page) is new there too.
  const texts = [...new Set([...change.appeared, ...change.live])];
  const places = await call<{ text: string; where: string | null; region: string | null; statusRegion: { where: string; role: string | null; ariaLive: string | null } | null }[]>(page, "textPlaces", texts.slice(0, MAX_TEXTS)).catch(() => []);
  const regions = await call<{ messages: { where: string; before: string }[] }>(page, "statusMessages").then((report) => report.messages, () => []);
  return {
    texts: places.map((place) => {
      const status = place.statusRegion;
      const off = status?.ariaLive === "off";
      const regionBefore = status ? regions.find((message) => message.where === status.where)?.before : undefined;
      return {
        text: place.text.slice(0, MAX_TEXT_LENGTH),
        where: place.where,
        region: place.region,
        statusRegion: status ? [status.role ? `role=${status.role}` : null, status.ariaLive !== null ? `aria-live=${status.ariaLive}` : null].filter(Boolean).join(" ") : null,
        announced: status !== null && !off,
        ...(regionBefore !== undefined ? { regionBefore } : {}),
      };
    }),
    moreTexts: Math.max(0, texts.length - MAX_TEXTS),
    disappeared: change.disappeared.length,
    focusAfter,
    closesAgain,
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
