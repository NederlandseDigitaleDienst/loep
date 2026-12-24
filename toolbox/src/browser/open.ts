import { AsyncLocalStorage } from "node:async_hooks";
import type { Browser, BrowserContext, Page } from "playwright";
import { StepStop, withinTime, type Limited } from "../instruments/limit.ts";
import { confirmLoginOn, runLoginMark, throwIfLoginExpired } from "../lib/login.ts";
import { busyNl, INPAGE_PATH, newContext, PageBusy, type ContextOptions, type WriteGuard } from "./session.ts";

/**
 * The one way a command opens a page (#179). Work on a page runs in `withPages`, with a limit of the table below; in it,
 * `openContext` and `openTab` give the browser context and the tab. Whatever the work opened is closed when it ends, also
 * when it failed or its time is up, and after that it opens nothing more. `scripts/page-layer.ts` refuses a `newContext`
 * or `goto` outside this layer.
 */

/**
 * How long one try of each kind of work may take, in milliseconds, counted by Node: a script that keeps the browser busy
 * stops every timer in the page and every answer of it. The limits are far above what the work takes on a page that answers.
 */
export const PAGE_LIMITS_MS = {
  /** Reading one page for the inventory. */
  inventory: 4 * 60_000,
  /** Every measurement of `collect` on one page: nine loads, pictures read with text recognition, and the walks with Tab. */
  collect: 30 * 60_000,
  /** Loading a page only to see whether it changed. */
  unchanged: 4 * 60_000,
  /** One page in one pass of `contrast`: a page with many links takes minutes under the pointer and with focus. */
  contrast: 15 * 60_000,
  /** One step of `states` on a page or in a state: one button, the forms of a page, the keys in a state. */
  step: 3 * 60_000,
  /** The single keys in a state: every key that did something is pressed again, each time in the state as it opens. */
  stateKeys: 6 * 60_000,
  /** A probe of `states` that goes over everything in one state. */
  stateProbe: 10 * 60_000,
  /** A probe of `states` that goes over everything on one page: hundreds of controls under the pointer. */
  pageProbe: 30 * 60_000,
  /** Opening a state of the site model by its recipe, and measuring it. */
  state: 3 * 60_000,
  /** A component opened on one page of a page type. */
  component: 60_000,
  /** Counting what there is to operate on one page type, for `check-site`. */
  operables: 15 * 60_000,
  /** One page that says whether a login still holds. */
  login: 3 * 60_000,
  /** One look at a tab that is left alone. */
  look: 30_000,
  /** One visit that asks whether the site is back: the navigation, the parsing, the wait for a check against robots, and a little more. */
  visit: 60_000,
  /** Removing one registration at the site, with the waits for the budget for sending. */
  cleanup: 15 * 60_000,
  /** One test case of the calibration. */
  calibrate: 3 * 60_000,
};

/** What the work that runs now opened. Work within work has its own, which ends with the work around it. */
const working = new AsyncLocalStorage<StepStop>();

/** Whether the work that runs now is over because its time is up: it opens nothing more, and what it still does reaches no page. */
export const timeIsUp = (): boolean => working.getStore()?.stopped ?? false;

/** How long work whose pages were closed gets to end, before whoever asked for it goes on: every call to a closed page fails at once. */
const ENDING_MS = 10_000;

/**
 * Run work on pages for at most `limitMs`, and say why when it did not succeed. `also` was open before the work and stays
 * open after it, but is closed with the rest when the time is up.
 */
export async function tryPages<T>(limitMs: number | null, work: () => Promise<T>, also?: { close(): Promise<unknown> }): Promise<Limited<T>> {
  const around = working.getStore();
  const opened = new StepStop();
  const inside = { close: () => opened.stop() };
  around?.watch(inside);
  let running: Promise<T> | undefined;
  const run = (): Promise<T> => (running = working.run(opened, async () => work()));
  try {
    if (limitMs === null) return await run().then((value): Limited<T> => ({ ok: true, value }), (error: Error): Limited<T> => ({ ok: false, reason: firstLine(error), error }));
    const outcome = await withinTime(limitMs, run, opened);
    if (!outcome.ok && outcome.error === undefined) {
      await withinTime(ENDING_MS, async () => Promise.all([also?.close().catch(() => undefined), running?.catch(() => undefined)]));
    }
    return outcome;
  } finally {
    await opened.stop();
    around?.forget(inside);
  }
}

const firstLine = (error: Error): string => (error.message ?? String(error)).split("\n")[0]!;

/** Run work on pages as `tryPages` does, and throw what went wrong: its own error, or a `PageBusy` when the time is up. Without a limit, for work that goes from page to page: each page in it has its own. */
export async function withPages<T>(limitMs: number | null, work: () => Promise<T>, also?: { close(): Promise<unknown> }): Promise<T> {
  const outcome = await tryPages(limitMs, work, also);
  if (outcome.ok) return outcome.value;
  throw outcome.error ?? new PageBusy(busyNl(limitMs!, ""));
}

/** Give what was opened to the work that runs now, which closes it. */
function keep<T extends { close(): Promise<unknown> }>(target: T, owner: StepStop): T {
  owner.watch(target);
  if (owner.stopped) throw new PageBusy("de tijd voor deze pagina is op");
  return target;
}

function owner(): StepStop {
  const work = working.getStore();
  if (!work) throw new Error("a page is opened within withPages, which closes it");
  if (work.stopped) throw new PageBusy("de tijd voor deze pagina is op");
  return work;
}

/** What the sweep of a site model does with everything it opens (`ModelSweep`). */
export interface SweepOfPages {
  guard: WriteGuard;
  install(context: BrowserContext): Promise<void>;
  watchRedirects(tab: Page): Promise<void>;
}

export interface OpenOptions extends ContextOptions {
  guard?: WriteGuard | undefined;
  /** Seed the context and note in it what the sweep notes. */
  sweep?: SweepOfPages | null | undefined;
  /** Without the in-page library: for a page that is only looked at, as a visitor gets it. */
  bare?: boolean;
}

/** A browser context for the work that runs now, with the limits of the run (`newContext`) and the in-page library. */
export async function openContext(browser: Browser, options: OpenOptions = {}): Promise<BrowserContext> {
  const { sweep, guard = sweep?.guard, bare = false, ...rest } = options;
  const work = owner();
  const context = keep(await newContext(browser, rest, guard), work);
  if (!bare) await context.addInitScript({ path: INPAGE_PATH });
  await sweep?.install(context);
  return context;
}

/** A tab in a context for the work that runs now. The sweep watches it from before its first navigation: a page that redirects into an excluded path is not opened at all (#739). */
export async function openTab(context: BrowserContext, sweep?: SweepOfPages | null): Promise<Page> {
  const work = owner();
  const tab = keep(await context.newPage(), work);
  await sweep?.watchRedirects(tab);
  return tab;
}

/**
 * The context of a session or a state of the site model. A session keeps its page between two commands, so outside
 * `withPages` this context belongs to the caller: the session process, which limits every command and closes what it opened.
 */
export async function openSessionContext(browser: Browser, options: ContextOptions): Promise<BrowserContext> {
  const work = working.getStore() ? owner() : null;
  const context = await newContext(browser, options);
  return work ? keep(context, work) : context;
}

/**
 * The context in which loep checks whether the login of the run still holds: the session, the boundary and the read rules
 * of the test environment as in every context of the run, and nothing that could change something. The dry run of the login
 * (`check-login`) opens its pages in this same context, so what it finds is what this check meets.
 */
export const loginCheckContext = (browser: Browser, guard?: WriteGuard): Promise<BrowserContext> => openContext(browser, { writes: null, guard, bare: true });

/**
 * In a run with a login: open the page that only shows with a session and stop with a
 * `LoginExpired` when it is the login screen. A command of the sweep asks this before and
 * after its work, so that a session that ran out on pages anybody may see is noticed too.
 */
export async function confirmLogin(browser: Browser): Promise<void> {
  const mark = runLoginMark();
  if (!mark) return;
  throwIfLoginExpired();
  await withPages(PAGE_LIMITS_MS.login, async () => confirmLoginOn(await openTab(await loginCheckContext(browser)), mark));
}
