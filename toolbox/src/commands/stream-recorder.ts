/**
 * Streams in the sweep: a player without a file is opened again where the sweep saw it, on the page or in the state,
 * and recorded while it plays (`recordMedia`). The browser starts with the first stream and closes with the last.
 */
import type { Browser, BrowserContext, Page } from "playwright";
import { frameAsPage } from "../browser/frame.ts";
import { INPAGE_PATH, launchBrowser, loadSampled, newContext } from "../browser/session.ts";
import { withinTime } from "../instruments/limit.ts";
import type { RecordFile } from "../instruments/listen-media.ts";
import { recordMedia } from "../instruments/record-media.ts";
import { LoginExpired } from "../lib/login.ts";
import { loadSiteModel } from "../lib/sitemodel.ts";
import { SiteUnavailable } from "../session/blockade.ts";
import { frameAt } from "../session/recipe.ts";
import type { MediaPlace } from "./listen-media.ts";
import { ModelSweep, STATE_TIMEOUT_MS } from "./modelsweep.ts";

/** Where a player stands, as the sweep noted it. `embeddedOn` is there for an embedded window that is in the sample itself. */
export type StreamPlace = Pick<MediaPlace, "state" | "url" | "frame" | "where" | "embeddedOn" | "measuredIn">;
type Tab = { page: Page; context: BrowserContext };

export class StreamRecorder {
  private readonly runDir: string;
  /** Started once, also when it failed: without the site model the next stream would open with its blockers up. */
  private starting: Promise<{ browser: Browser; sweep: ModelSweep | null }> | null = null;
  private browser: Browser | null = null;

  constructor(runDir: string) {
    this.runDir = runDir;
  }

  /** Records the player at `place`. A page or state that does not open again gives the reason. */
  at(place: StreamPlace): RecordFile {
    return async (to, pictureAt) => {
      const found: Tab[] = [];
      // These two stop the whole command: the next stream would fail the same way.
      let stop: LoginExpired | SiteUnavailable | null = null;
      try {
        const opened = await withinTime(STATE_TIMEOUT_MS, () =>
          this.open(place, (tab) => void found.push(tab)).catch((error: Error) => {
            if (error instanceof LoginExpired || error instanceof SiteUnavailable) stop = error;
            throw error;
          }),
        );
        if (stop) throw stop as LoginExpired | SiteUnavailable;
        if (!opened.ok) return { ok: false, reason: `de plek van de speler ging niet opnieuw open (${opened.reason})` };
        return await recordMedia(opened.value, place.where.split(" >>> "), to, pictureAt);
      } finally {
        for (const tab of found) await withinTime(5000, () => tab.context.close());
      }
    };
  }

  async close(): Promise<void> {
    await this.browser?.close().catch(() => undefined);
  }

  private start(): Promise<{ browser: Browser; sweep: ModelSweep | null }> {
    this.starting ??= (async () => {
      const browser = (this.browser = await launchBrowser());
      return { browser, sweep: (await loadSiteModel(this.runDir)) ? await ModelSweep.load(this.runDir, browser) : null };
    })();
    return this.starting;
  }

  /** The window `place.where` is a place in. `opened` gets every tab as soon as it is there, so it is closed also when what follows fails. */
  private async open(place: StreamPlace, opened: (tab: Tab) => void): Promise<Page> {
    const { browser, sweep } = await this.start();
    const tab = place.state === null ? await this.openPage(browser, sweep, place, opened) : await this.openState(sweep, place.state, opened);
    // A state inside an embedded window was measured in that window, and a player there may stand in a window of its own.
    const address = place.frame ?? place.measuredIn;
    if (!address) return tab;
    const frame = tab.frames().find((entry) => entry.url() === address) ?? frameAt(tab, address);
    if (!frame) throw new Error(`het ingesloten venster ${address} stond er bij het opnemen niet`);
    return frameAsPage(frame.page(), frame);
  }

  private async openPage(browser: Browser, sweep: ModelSweep | null, place: StreamPlace, opened: (tab: Tab) => void): Promise<Page> {
    // A player may hold its picture still for a visitor who asked for less motion.
    const context = await newContext(browser, { reducedMotion: "no-preference" }, sweep?.guard);
    const tab = await context.newPage();
    opened({ page: tab, context });
    await context.addInitScript({ path: INPAGE_PATH });
    await sweep?.install(context);
    await sweep?.watchRedirects(tab);
    return (await loadSampled(tab, { url: place.url!, ...(place.embeddedOn ? { embeddedOn: place.embeddedOn } : {}) }, async (loaded) => sweep?.dismiss(context, loaded, "documents:stream"))).page;
  }

  private async openState(sweep: ModelSweep | null, id: string, opened: (tab: Tab) => void): Promise<Page> {
    const state = await sweep?.openers().find((opener) => opener.base.id === id)?.open?.();
    if (state?.surface) opened(state.surface);
    if (!state?.reached || !state.surface) throw new Error(`de toestand ${id} is niet bereikt${state?.reasonNl ? `: ${state.reasonNl}` : ""}`);
    return state.surface.page;
  }
}
