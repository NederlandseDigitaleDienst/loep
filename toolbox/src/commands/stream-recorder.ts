/**
 * Streams in the sweep: a player without a file is opened again where the sweep saw it, on the page or in the state,
 * and recorded while it plays (`recordMedia`). The browser starts with the first stream and closes with the last.
 */
import type { Browser, BrowserContext, Page } from "playwright";
import { frameAsPage } from "../browser/frame.ts";
import { INPAGE_PATH, launchBrowser, loadSampled, newContext } from "../browser/session.ts";
import type { RecordFile } from "../instruments/listen-media.ts";
import { recordMedia } from "../instruments/record-media.ts";
import { loadSiteModel } from "../lib/sitemodel.ts";
import type { MediaPlace } from "./listen-media.ts";
import { ModelSweep } from "./modelsweep.ts";

/** Where a player stands, as the sweep noted it. `embeddedOn` is there for an embedded window that is in the sample itself. */
export type StreamPlace = Pick<MediaPlace, "state" | "url" | "frame" | "where"> & { embeddedOn?: string[] };

export class StreamRecorder {
  private readonly runDir: string;
  private browser: Browser | null = null;
  private sweep: ModelSweep | null = null;

  constructor(runDir: string) {
    this.runDir = runDir;
  }

  /** Records the player at `place`. A page or state that does not open again gives the reason. */
  at(place: StreamPlace): RecordFile {
    return async (to, pictureAt) => {
      const opened = await this.open(place).catch((error: Error) => ({ ok: false as const, reason: `de plek van de speler ging niet opnieuw open (${error.message.split("\n")[0]})` }));
      if (!opened.ok) return opened;
      try {
        return await recordMedia(opened.page, place.where.split(" >>> "), to, pictureAt);
      } finally {
        await opened.context.close().catch(() => undefined);
      }
    };
  }

  async close(): Promise<void> {
    await this.browser?.close().catch(() => undefined);
  }

  private async open(place: StreamPlace): Promise<{ ok: true; page: Page; context: BrowserContext } | { ok: false; reason: string }> {
    if (!this.browser) {
      this.browser = await launchBrowser();
      if (await loadSiteModel(this.runDir)) this.sweep = await ModelSweep.load(this.runDir, this.browser);
    }
    const { page, context, reason } = place.state === null ? await this.openPage(this.browser, place) : await this.openState(place.state);
    if (!page || !context) return { ok: false, reason: reason ?? "de plek van de speler ging niet opnieuw open" };
    if (place.frame === null) return { ok: true, page, context };
    const frame = page.frames().find((entry) => entry.url() === place.frame);
    if (frame) return { ok: true, page: await frameAsPage(frame.page(), frame), context };
    await context.close().catch(() => undefined);
    return { ok: false, reason: `het ingesloten venster ${place.frame} stond er bij het opnemen niet` };
  }

  private async openPage(browser: Browser, place: StreamPlace): Promise<{ page?: Page; context?: BrowserContext; reason?: string }> {
    // A player may hold its picture still for a visitor who asked for less motion.
    const context = await newContext(browser, { reducedMotion: "no-preference" }, this.sweep?.guard);
    try {
      await context.addInitScript({ path: INPAGE_PATH });
      await this.sweep?.install(context);
      const tab = await context.newPage();
      await this.sweep?.watchRedirects(tab);
      const { page } = await loadSampled(tab, { url: place.url!, ...(place.embeddedOn ? { embeddedOn: place.embeddedOn } : {}) }, async (loaded) => this.sweep?.dismiss(context, loaded, "documents:stream"));
      return { page, context };
    } catch (error) {
      await context.close().catch(() => undefined);
      throw error;
    }
  }

  private async openState(id: string): Promise<{ page?: Page; context?: BrowserContext; reason?: string }> {
    const opened = await this.sweep?.openers().find((opener) => opener.base.id === id)?.open?.();
    if (opened?.reached && opened.surface) return { page: opened.surface.page, context: opened.surface.context };
    await opened?.surface?.context.close().catch(() => undefined);
    return { reason: `de toestand ${id} ging niet opnieuw open${opened?.reasonNl ? `: ${opened.reasonNl}` : ""}` };
  }
}
