import type { CDPSession, Page } from "playwright";
import type { Series } from "../lib/rundata.ts";
import { axInfo, call, type AxInfo } from "../browser/call.ts";
import { mediaReport } from "./media.ts";
import { orNotMeasured, type NotMeasured } from "../lib/not-measured.ts";

export interface Described {
  ref: number;
  [key: string]: unknown;
}

export interface FrameListeners {
  /** Address of the frame. */
  address: string;
  /** Title of the iframe element, as a person would name the frame. */
  title: string | null | NotMeasured;
  /** How deep the frame is nested: 1 is a frame of the page itself. */
  depth: number;
  listeners: Record<string, Record<string, number>>;
}

export interface FrameNotInspected {
  address: string;
  title: string | null | NotMeasured;
  reasonNl: string;
}

/**
 * Event listeners per frame. The count of the page itself says nothing about what an
 * embedded window listens for, so each frame is read on the spot, also one of another
 * party: nothing is opened or operated for it. A frame that cannot be read is named.
 */
export async function frameListeners(page: Page): Promise<{ frames: FrameListeners[]; notInspected: FrameNotInspected[] }> {
  const frames: FrameListeners[] = [];
  const notInspected: FrameNotInspected[] = [];
  for (const frame of page.frames()) {
    if (frame === page.mainFrame() || frame.isDetached()) continue;
    const address = frame.url();
    const title = await orNotMeasured(
      "welke titel het venster heeft",
      frame.frameElement().then((element) => element.evaluate((node) => (node as Element).getAttribute("title") || (node as Element).getAttribute("aria-label") || (node as Element).getAttribute("name"))),
    );
    let depth = 0;
    for (let current = frame.parentFrame(); current; current = current.parentFrame()) depth++;
    try {
      const listeners = await frame.evaluate(() => (window as unknown as { __loep?: { ownListeners: () => Record<string, Record<string, number>> } }).__loep?.ownListeners() ?? null);
      if (listeners) frames.push({ address, title, depth, listeners });
      else notInspected.push({ address, title, reasonNl: "in dit venster is het telscript niet geladen (het venster was er al voor de meting begon, of staat geen scripts toe)" });
    } catch (error) {
      notInspected.push({ address, title, reasonNl: `het venster was niet uit te lezen: ${((error as Error).message ?? String(error)).split("\n")[0]!.slice(0, 120)}` });
    }
  }
  return { frames, notInspected };
}

/**
 * The groups around each radio button, with the role and name the browser gives them: a legend, aria-labelledby,
 * aria-label or title, whatever the browser takes. An element the browser gives another role is no group. One group stands around several radio buttons and is asked once.
 */
async function nameChoiceGroups(cdp: CDPSession, controls: Described[]): Promise<void> {
  const asked = new Map<number, AxInfo | null>();
  for (const control of controls) {
    const choice = control.choice as { set: number; groups: { ref: number; path: string[] }[] } | undefined;
    if (!choice) continue;
    const groups = [];
    for (const { ref, path } of choice.groups) {
      if (!asked.has(ref)) asked.set(ref, await axInfo(cdp, ref));
      const ax = asked.get(ref);
      if (!ax || ax.ignored) groups.push({ path, role: null, name: null, unknown: true });
      else if (ax.role === "group" || ax.role === "radiogroup") groups.push({ path, role: ax.role, name: ax.name, unknown: false });
    }
    control.choice = { set: choice.set, groups };
  }
}

/** What assistive technology gets for every part of a carousel or sliding row: its wrappers, its buttons, its cards and what can be operated in them. */
async function nameSeriesParts(cdp: CDPSession, series: Series[]): Promise<void> {
  for (const one of series) {
    const parts = [...one.wrappers, ...one.previous, ...one.next, ...one.dots, ...one.others, ...one.cards, ...one.cards.flatMap((card) => card.inside)];
    for (const part of parts) part.ax = await axInfo(cdp, part.ref);
  }
}

/** Everything the in-page library can read from the page as it is now, with what assistive technology gets for each element. */
export async function collectFacts(page: Page): Promise<Record<string, unknown>> {
  const facts = await call<Record<string, unknown>>(page, "collectFacts");
  const cdp = await page.context().newCDPSession(page);
  for (const group of ["headings", "landmarks", "images", "links", "controls", "clickables", "iframes", "tables"]) {
    for (const item of facts[group] as Described[]) {
      (item as Record<string, unknown>).ax = await axInfo(cdp, item.ref);
    }
  }
  await nameChoiceGroups(cdp, facts.controls as Described[]);
  await nameSeriesParts(cdp, facts.series as Series[]);
  await cdp.detach();
  const inFrames = await frameListeners(page);
  facts.frameListeners = inFrames.frames;
  facts.framesNotInspected = inFrames.notInspected;
  // Audio and video as they are in this state of the page; read only, nothing is pressed. With what the sweep needs to listen to each file once.
  facts.media = await mediaReport(page, { listenFacts: true });
  return facts;
}

/**
 * The links and controls of the page as it is now, with the name assistive technology gets
 * for each: what the comparison of visible text and name needs at another window size.
 */
export async function collectNamed(page: Page): Promise<{ links: Described[]; controls: Described[] }> {
  const facts = await call<{ links: Described[]; controls: Described[] }>(page, "collectFacts");
  const cdp = await page.context().newCDPSession(page);
  for (const item of [...facts.links, ...facts.controls]) item.ax = await axInfo(cdp, item.ref);
  await cdp.detach();
  // The groups of radio buttons are the same at every width: `collectFacts` recorded them.
  for (const control of facts.controls) delete control.choice;
  return { links: facts.links, controls: facts.controls };
}

/** Clickable elements that are not a control, as they are at the current window size, with what assistive technology gets for them. */
export async function collectClickables(page: Page): Promise<Described[]> {
  const clickables = await call<Described[]>(page, "clickables");
  const cdp = await page.context().newCDPSession(page);
  for (const item of clickables) item.ax = await axInfo(cdp, item.ref);
  await cdp.detach();
  return clickables;
}
