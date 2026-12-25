import { sayingItRuns, withinTime } from "../instruments/limit.ts";
import { recordTimeline } from "../lib/timeline.ts";
import { readFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Browser, BrowserContext, Page } from "playwright";
import { call } from "../browser/call.ts";
import { wholePageScreenshot, type ScreenshotClip } from "../browser/screenshot.ts";
import { confirmLogin, firstLineOf, INPAGE_PATH, launchBrowser, loadSampled, measureLoaded, newContext, PageContexts, RENDERING, retryOnce, withinPageTime, type ColorScheme, type ContextOptions } from "../browser/session.ts";
import { LoginExpired } from "../lib/login.ts";
import { SiteUnavailable } from "../session/blockade.ts";
import { readJson, sha256, writeFileAtomic, writeJson } from "../lib/canonical.ts";
import { evidencePath, PAGE_FILES, PAGE_PROBES, writeEvidence } from "../lib/evidence-files.ts";
import { enginesToRetry, runEngines, type EngineRun } from "../lib/engines.ts";
import { isNotMeasured } from "../lib/not-measured.ts";
import { stepStart, writeManifest } from "../lib/manifest.ts";
import { ProgressFile } from "../lib/progress.ts";
import { collectFacts, collectNamed } from "../instruments/facts.ts";
import { arrowReach, findWayOut, skipLinkProbe, tabWalk } from "../instruments/keyboard.ts";
import { mediaReport, PLAYING_LIMIT_MS } from "../instruments/media.ts";
import { pageOperables } from "../instruments/operables.ts";
import { controlsOnlyWithSpacing, overflowProbe, textSpacing, textUnderFixedLayers, visibleControlKeys, VIEWPORT_PROBES } from "../instruments/overflow.ts";
import { CONTENT_VERSION, missedNl, missedResources, missedToRetry, pageContentPath, pageKey, pageStampPath, readStamp, remeasureReason, standsUnder, SWEEP_STAMP_VERSION, type ContentNow, type Fresh, type PageStamp } from "../lib/sweepstamp.ts";
import { runScope, watchNotLoaded, type NotLoaded } from "../session/safety.ts";
import { languagesOf } from "../instruments/languages.ts";
import { partsNotLoadedOrReason, watchOutsideMisses, type OutsideMiss } from "../instruments/notloaded.ts";
import { textScaling, textSizes, type TextSize } from "../instruments/textsize.ts";
import { visualOrder } from "../instruments/order.ts";
import { picturesWithText, recountRecognised, type PictureReport } from "../instruments/pictures.ts";
import { Crowd, inOrder, sweepAtOnce, withSpacing } from "../lib/atonce.ts";
import { betweenWidths } from "../instruments/widths.ts";
import { timeLimits } from "../instruments/timelimits.ts";
import { mayHoldPasteField, passwordFieldsIn, PASTE_KIND, PASTE_NOTE, pasteProbe, type PasteProbe } from "../instruments/paste.ts";
import { colourOnlyOrReason } from "../instruments/colouronly.ts";
import { ModelSweep } from "./modelsweep.ts";
import { SESSION_WATCH_FILE, startSessionWatch } from "./watch-session.ts";
import type { Sample, SampleItem } from "./sample.ts";

/** The narrow window of the sweep: the width of a small phone. */
/** Trying the controls of a player can hang on a player whose requests are held back; the rest of the page must still be measured. */
const MEDIA_LIMIT_MS = 60_000 + PLAYING_LIMIT_MS;

export const NARROW = { width: 360, height: 740 };
/** The smallest width WCAG speaks of (1.4.10). Sizes, names and text spacing are measured here too: a menu, a header and a button differ most at this width. */
export const SMALLEST = { width: 320, height: 640 };

export interface CollectOptions {
  run: string;
  /** Substring filter on the URL, for working on one page. */
  only?: string | undefined;
  /** Measure everything again, also what an earlier sweep measured and is still valid. */
  fresh?: Fresh;
  /** Pages measured at the same time, at most what the session process of the run allows sessions. Default 1. */
  atOnce?: number | undefined;
}

/** What measuring a page noted besides its files: the hash of its content and the pictures it read. */
interface Noted {
  content?: ContentNow;
  pictures?: PictureReport;
}

/** One try at measuring one page, counted by Node: nine loads of the page, pictures read with text recognition, and the walks with Tab. */
const PAGE_LIMIT_MS = 30 * 60_000;
/** Loading a page only to see whether it changed, counted by Node. */
const CHECK_LIMIT_MS = 4 * 60_000;

/** How long the content of a page may keep changing after it loaded, and how often it is read meanwhile. */
const STEADY = { intervalMs: 500, limitMs: 5000 };

/**
 * The text, structure and controls of the page as a visitor meets them, once two readings half a second
 * apart agree: a block that loads from another address is then filled, or stays empty. What tells a later
 * sweep whether the page changed.
 */
export async function contentOf(page: Page): Promise<ContentNow> {
  let snapshot = await call<string>(page, "visitorSnapshot");
  for (let waited = 0; waited < STEADY.limitMs; waited += STEADY.intervalMs) {
    await page.waitForTimeout(STEADY.intervalMs);
    const again = await call<string>(page, "visitorSnapshot");
    if (again === snapshot) break;
    snapshot = again;
  }
  return { sha256: sha256(snapshot), snapshot };
}

/** Load a page the way the sweep measures it first, with the blockers closed, only to see whether it is still the page that was measured. */
async function contentNow(browser: Browser, entry: SampleItem, sweep: ModelSweep): Promise<ContentNow | null> {
  const mark = sweep.mark();
  const context = await newContext(browser, { colorScheme: "light" }, sweep.guard);
  try {
    await context.addInitScript({ path: INPAGE_PATH });
    await sweep.install(context);
    return await withinPageTime(
      CHECK_LIMIT_MS,
      async () => {
        const tab = await context.newPage();
        await sweep.watchRedirects(tab);
        const { page } = await loadSampled(tab, entry, (loaded) => sweep.dismiss(context, loaded, "collect:check", "light"));
        return await contentOf(page);
      },
      () => context.close(),
    );
  } catch {
    return null;
  } finally {
    await context.close().catch(() => undefined);
    // This load is no measurement: what it noted is not part of the sweep.
    sweep.rewind(mark);
  }
}

/**
 * Write in the facts of a page that collect failed on it, also on the second try, and forget the
 * stamp of an earlier sweep: the next collect measures the page again. The gate names the page as a gap.
 */
async function noteFailed(runDir: string, entry: SampleItem, error: string): Promise<void> {
  const path = evidencePath(join(runDir, "pages", entry.slug), PAGE_FILES, "facts");
  const facts = existsSync(path) ? await readJson<Record<string, unknown>>(path).catch(() => ({})) : {};
  await writeEvidence(join(runDir, "pages", entry.slug), PAGE_FILES, "facts", { ...facts, url: entry.url, collectError: error });
  await rm(pageStampPath(runDir, entry.slug), { force: true });
}

/**
 * `sweep` closes what covers the page before anything is measured. Every browser context is opened through `contexts`, which closes them all when the time is up.
 * `retriedAfterTimeout` marks the runs of the rule engines as the one retry after an engine ran out of time on this page before.
 * `retriedAfterMiss` marks this measurement as the one retry after an earlier one missed a stylesheet or script of the site.
 */
async function collectPage(browser: Browser, entry: SampleItem, runDir: string, sweep: ModelSweep, noted: Noted = {}, contexts = new PageContexts(), retriedAfterTimeout = false, retriedAfterMiss = false): Promise<Record<string, unknown>> {
  // Stylesheets and scripts of the site itself that did not arrive in any load of the page: what was measured then is not what a visitor gets.
  const missed: NotLoaded[] = [];
  // Requests of other parties that did not get through here while they may well for a visitor.
  const outsideMissed: OutsideMiss[] = [];
  const scope = runScope();
  const siteHosts = scope?.siteHosts ?? scope?.hosts ?? [new URL(entry.embeddedOn?.[0] ?? entry.url).host];
  const open = async (options: ContextOptions): Promise<BrowserContext> => {
    const context = contexts.add(await newContext(browser, options, sweep.guard));
    if (scope) watchNotLoaded(context, scope, (entry) => missed.push(entry));
    watchOutsideMisses(context, siteHosts, (miss) => outsideMissed.push(miss));
    await context.addInitScript({ path: INPAGE_PATH });
    await sweep.install(context);
    return context;
  };
  // A load of the page in a new tab of `context`; a retry after the page navigated by itself loads it again in the same context.
  // The tab of the try before is closed first: it would go on asking and sending next to the one that is measured.
  const sampledIn = (context: BrowserContext, where: string, scheme?: ColorScheme) => async () => {
    await Promise.all(context.pages().map((tab) => tab.close().catch(() => undefined)));
    const tab = await context.newPage();
    // Watched before the load: a page that redirects into an excluded path is not opened at all (#739).
    await sweep.watchRedirects(tab);
    return loadSampled(tab, entry, (loaded) => sweep.dismiss(context, loaded, where, scheme));
  };
  const dir = join(runDir, "pages", entry.slug);
  const summary: Record<string, unknown> = { url: entry.url, slug: entry.slug };
  let clippedAt: ScreenshotClip | null = null;

  for (const scheme of ["light", "dark"] as ColorScheme[]) {
    // The hosts a plain load asks something of: a host refused in a state of the model that the page asks anyway says nothing about that state.
    const requested = new Set<string>();
    const openScheme = async (): Promise<BrowserContext> => {
      const opened = await open({ colorScheme: scheme });
      if (scheme === "light") {
        opened.on("request", (request) => {
          try {
            const target = new URL(request.url());
            if (target.protocol === "http:" || target.protocol === "https:" || target.protocol === "ws:" || target.protocol === "wss:") requested.add(target.host);
          } catch {
            // Not an address with a host.
          }
        });
      }
      return opened;
    };
    let context = await openScheme();
    try {
      const load = async (): Promise<Awaited<ReturnType<typeof loadSampled>>> => {
        // What a try before asked for is not what the page that is measured asks for.
        requested.clear();
        let loaded = await sampledIn(context, `collect:${scheme}`, scheme)();
        // A stylesheet or script of the site itself that failed on the first load: the page is loaded once more, before anything is measured.
        if (scheme === "light" && missed.length > 0) {
          await context.close().catch(() => undefined);
          process.stderr.write(`collect: ${entry.url} nog een keer geladen: ${missedNl(missedResources(missed.splice(0)))}\n`);
          requested.clear();
          context = await openScheme();
          loaded = await sampledIn(context, `collect:${scheme}`, scheme)();
        }
        return loaded;
      };
      await measureLoaded(entry.url, load, async ({ page, placement }) => {
        if (scheme === "light") noted.content = await contentOf(page);
        // Where an embedded window was measured: on the page it stands on, or on its own and why.
        if (scheme === "light" && placement) {
          await writeEvidence(dir, PAGE_PROBES, "placement", placement);
          summary.placement = placement;
        }
        if (scheme === "light") await writeEvidence(dir, PAGE_PROBES, "overlays", await sweep.overlays(page));
        // A very tall page is pictured down to a limit; the facts say where the picture stops.
        const shot = await wholePageScreenshot(page, { path: join(dir, `screenshot-${scheme}.png`) });
        if (scheme === "light") clippedAt = shot.clippedAt;
        const engines = await runEngines(page);
        await writeEvidence(dir, PAGE_FILES, scheme === "light" ? "enginesLight" : "enginesDark", retriedAfterTimeout ? { ...engines, retriedAfterTimeout: true } : engines);
        summary[`engines-${scheme}`] = engines.summary;
        if (scheme === "light") {
          const facts = await collectFacts(page);
          if (clippedAt) {
            facts.screenshotClippedAt = clippedAt;
            summary.screenshotClippedAt = clippedAt;
          }
          await writeEvidence(dir, PAGE_FILES, "facts", facts);
          await writeFileAtomic(evidencePath(dir, PAGE_FILES, "accessibilityTree"), `${await page.locator("body").ariaSnapshot()}\n`);
          // A small target near something fixed or sticky is looked at again at other scroll positions (2.5.8).
          await writeEvidence(dir, PAGE_PROBES, "targetsize", await call(page, "targetSizes", { followScroll: true }));
          // What there is to operate, for the gate to lay next to the site model.
          await writeEvidence(dir, PAGE_PROBES, "operables", await pageOperables(page));
          await writeEvidence(dir, PAGE_PROBES, "scrollregions", await call(page, "scrollRegions"));
          await writeFileAtomic(evidencePath(dir, PAGE_FILES, "text"), `${await call<string>(page, "bodyText")}\n`);
          // Headings, images and blocks of text in the default window: what each other size is compared with.
          await writeEvidence(dir, PAGE_PROBES, "content", await call(page, "contentInventory"));
          // The order of the code against the order on screen, and text laid out with spaces or line breaks (1.3.2).
          await writeEvidence(dir, PAGE_PROBES, "order", await visualOrder(page));
          await writeEvidence(dir, PAGE_PROBES, "spacedtext", { candidates: await call(page, "spacedText") });
          // The language of text alternatives and names, which the text of the page does not hold, and of its longer blocks of text (3.1.2).
          await writeEvidence(dir, PAGE_PROBES, "languages", await languagesOf(page, { blocks: "page" }));
          // Repeated items and icons that differ only in colour, with the ratio between the colours (1.4.1). It scrolls and scrolls back.
          await writeEvidence(dir, PAGE_PROBES, "colouronly", await colourOnlyOrReason(page));
          // The walk draws its numbered picture itself, before any other key is pressed.
          const walk = await tabWalk(page, { wayOutLater: true, continueAfterFocusLoss: true, fromTop: true, focusDir: join(dir, "probes", "focus"), focusPath: "probes/focus", orderPicture: join(dir, "probes", "tabwalk.png") });
          summary.tabwalk = { outcome: walk.outcome, stops: walk.stopCount };
          // Every picture cut out and read with text recognition (1.4.5); this scrolls, so it comes after what is measured in place.
          const pictures = await picturesWithText(page, join(dir, "probes", "pictures"), "probes/pictures", sweep.pictureCache);
          await writeEvidence(dir, PAGE_PROBES, "pictures", pictures);
          noted.pictures = pictures;
          summary.pictures = { found: pictures.pictures.length, recognised: pictures.recognised };
          // Taken before the arrow keys and the timers change the page: what the page asked for as it loaded, was scrolled and walked.
          await writeEvidence(dir, PAGE_PROBES, "hosts", { hosts: [...requested].sort() });
          // The arrow keys can change the page itself: a slide deck turns to the next slide on every
          // stop. So they come after everything that shows the page as it loaded.
          walk.arrowReach = await arrowReach(page, walk.stops as { path: string[]; tag: string; inputType?: string | null }[]);
          await findWayOut(page, walk);
          summary.tabwalk = { outcome: walk.outcome, stops: walk.stopCount };
          await writeEvidence(dir, PAGE_PROBES, "tabwalk", walk);
          // What can be a time limit (2.2.1): every timer with what it did, waiting timers set off now. This changes the page, so it is last.
          const limits = await timeLimits(page, sweep.seededCookies);
          await writeEvidence(dir, PAGE_PROBES, "timelimits", limits);
          summary.timeLimits = { timers: limits.timers.length, forced: limits.timers.filter((timer) => timer.forced).length };
        } else {
          // The focus indicator is measured again on the dark scheme: its colours differ.
          await writeEvidence(dir, PAGE_PROBES, "tabwalk-dark", await tabWalk(page, { continueAfterFocusLoss: true, fromTop: true, focusDir: join(dir, "probes", "focus-dark"), focusPath: "probes/focus-dark" }));
        }
      });
    } finally {
      await context.close().catch(() => undefined);
    }
  }

  // The drawn size of the text at 200% zoom, for the comparison with only the text larger below.
  let zoomSizes: TextSize[] = [];
  for (const probe of VIEWPORT_PROBES) {
    const context = await open({ viewport: probe.viewport, deviceScaleFactor: probe.deviceScaleFactor });
    try {
      await measureLoaded(entry.url, sampledIn(context, `collect:${probe.name}`), async ({ page }) => {
        // Optional: a page that does not answer this keeps its zoom measurement, and only the text larger is then not laid next to zoom.
        if (probe.name === "zoom200") zoomSizes = await textSizes(page).catch(() => []); // empty: textScaling then counts 0 blocks compared with zoom
        const { report, visibleControls, clickables, content } = await overflowProbe(page, join(dir, "probes", `${probe.name}.png`));
        // Text under something fixed or sticky, followed through the scroll positions, for 1.4.10 and 1.4.4: after the picture, as it scrolls.
        const underFixedLayers = probe.name === "portrait" ? undefined : await textUnderFixedLayers(page);
        await writeEvidence(dir, PAGE_PROBES, probe.name, { ...probe, ...report, visibleControls, clickables, content, ...(underFixedLayers ? { underFixedLayers } : {}) });
        summary[probe.name] = { horizontalScroll: report.horizontalScroll, offenders: (report.offenders as unknown[]).length, clipped: (report.clipped as unknown[]).length };
      });
    } finally {
      await context.close().catch(() => undefined);
    }
  }

  // The page at 320 pixels wide: target sizes, names against visible text, and last the wider text spacing, which the page keeps.
  {
    const context = await open({ viewport: SMALLEST });
    try {
      await measureLoaded(entry.url, sampledIn(context, "collect:smallest"), async ({ page }) => {
        const targets = await call(page, "targetSizes", { followScroll: true });
        const named = await collectNamed(page);
        // The order of the code against the order on screen at this width, where blocks can change places (1.3.2).
        await writeEvidence(dir, PAGE_PROBES, "order-320", await visualOrder(page));
        const before = await visibleControlKeys(page);
        const spacing = await textSpacing(page, join(dir, "probes", "smallest-textspacing.png"));
        // A button that only exists with the wider spacing is opened while the spacing is in force.
        const controls = await controlsOnlyWithSpacing(page, before, (index) => ({ path: join(dir, "probes", `smallest-textspacing-opened-${index}.png`), relative: `probes/smallest-textspacing-opened-${index}.png` }));
        await writeEvidence(dir, PAGE_PROBES, "smallest", { viewport: SMALLEST, targets, ...named, textspacing: { ...spacing, controls } });
        summary.smallest = { targets: (targets as unknown[]).length, newlyClipped: spacing.newlyClipped.length };
      });
    } finally {
      await context.close().catch(() => undefined);
    }
  }

  // The page in a narrow window, where a menu sits behind a button and the order can differ.
  {
    const context = await open({ viewport: NARROW });
    try {
      await measureLoaded(entry.url, sampledIn(context, "collect:narrow"), async ({ page }) => {
        const narrowShot = await wholePageScreenshot(page, { path: join(dir, "screenshot-narrow.png") });
        await writeEvidence(dir, PAGE_PROBES, "overlays-narrow", await sweep.overlays(page));
        await writeEvidence(dir, PAGE_PROBES, "operables-narrow", await pageOperables(page));
        // What there is to reach with Tab in this window: the walk below is laid next to it.
        await writeEvidence(dir, PAGE_PROBES, "named-narrow", { ...(await collectNamed(page)), ...(narrowShot.clippedAt ? { screenshotClippedAt: narrowShot.clippedAt } : {}) });
        const walk = await tabWalk(page, { continueAfterFocusLoss: true, fromTop: true, focusDir: join(dir, "probes", "focus-narrow"), focusPath: "probes/focus-narrow", orderPicture: join(dir, "probes", "tabwalk-narrow.png") });
        await writeEvidence(dir, PAGE_PROBES, "tabwalk-narrow", walk);
        summary["tabwalk-narrow"] = { outcome: walk.outcome, stops: walk.stopCount };
      });
    } finally {
      await context.close().catch(() => undefined);
    }
  }

  // Controls that show at none of the widths above, and the page at a width where they do (1.1.1, 1.3.1).
  {
    const context = await open({});
    try {
      await measureLoaded(entry.url, sampledIn(context, "collect:widths"), async ({ page }) => {
        // A page that cannot be laid out again, such as an embedded window measured in its place, says why.
        const found = await betweenWidths(page, join(dir, "probes"), "probes").catch((error: Error) => ({ widthsTried: [], breakpoints: [], controls: [], measuredAt: [], failedNl: error.message.split("\n")[0]! }));
        await writeEvidence(dir, PAGE_PROBES, "widths", found);
        summary.widths = { tried: found.widthsTried.length, onlyBetween: found.controls.length, measuredAt: found.measuredAt.map((entry) => entry.width) };
      });
    } finally {
      await context.close().catch(() => undefined);
    }
  }

  // Skip link and moving content, each on a fresh page; motion is measured with animations allowed.
  for (const [name, reducedMotion] of [["skiplink", "reduce"], ["motion", "no-preference"]] as const) {
    const context = await open({ reducedMotion });
    try {
      await measureLoaded(entry.url, sampledIn(context, `collect:${name}`), async ({ page }) => {
        if (name === "skiplink") await writeEvidence(dir, PAGE_PROBES, "skiplink", await skipLinkProbe(page));
        else {
          await page.waitForTimeout(1500);
          await writeEvidence(dir, PAGE_PROBES, "motion", await call(page, "motionReport"));
          // This page is thrown away, so the controls that may stop a sound can be tried here.
          const media = await withinTime(MEDIA_LIMIT_MS, () => mediaReport(page, { tryControls: true }));
          await writeEvidence(dir, PAGE_PROBES, "media", media.ok ? media.value : { note: "Niet gemeten: de meting van audio en video kwam niet terug.", elements: [], framesNotInspected: [{ address: page.url(), reason: media.reason }] });
        }
      });
    } finally {
      await context.close().catch(() => undefined);
    }
  }

  // Pasting into every password field and field for a one-time code (3.3.8), on a page that is then thrown away.
  // A page whose facts show no such field is not loaded again for it; the file says so.
  {
    const facts = await readJson<{ controls?: Parameters<typeof mayHoldPasteField>[0] }>(join(dir, "facts.json")).catch(() => null);
    if (facts && !mayHoldPasteField(facts.controls ?? [])) {
      await writeEvidence(dir, PAGE_PROBES, "paste", { note: PASTE_NOTE, pasted: PASTE_KIND, fields: [], skippedNl: "De feiten van de pagina tonen geen wachtwoordveld en geen veld voor een eenmalige code." } satisfies PasteProbe);
    } else {
      // The probe closes the context it pasted in, so every attempt gets a context of its own. A paste that fails leaves
      // no file: the page is then one the dossier names as not examined, and the rest of the page stands.
      const opened: BrowserContext[] = [];
      try {
        const fresh = async (): Promise<Awaited<ReturnType<ReturnType<typeof sampledIn>>>> => {
          const context = await open({});
          opened.push(context);
          return sampledIn(context, "collect:paste")();
        };
        await measureLoaded(entry.url, fresh, async ({ page }) => {
          const probe = await pasteProbe(page, sweep.guard, { passwordFieldsInFacts: passwordFieldsIn(facts?.controls ?? []) });
          await writeEvidence(dir, PAGE_PROBES, "paste", probe);
          summary.paste = { fields: probe.fields.length, arrived: probe.fields.filter((field) => field.arrived === true).length, refused: probe.fields.filter((field) => field.arrived === false).length };
        });
      } catch (error) {
        // A session that ran out, a site that is down, or a browser that is gone, is no failure of the paste: it stops the page as everywhere else.
        if (error instanceof LoginExpired || error instanceof SiteUnavailable || !browser.isConnected()) throw error;
        const reason = (error as Error).message.split("\n")[0]!;
        summary.paste = { failedNl: reason };
        process.stderr.write(`${entry.url}: paste niet gemeten: ${reason}\n`);
      } finally {
        await Promise.all(opened.map((context) => context.close().catch(() => undefined)));
      }
    }
  }

  // Text at 200% the other way a browser offers (1.4.4): the default font size doubled in the default window,
  // against the same page at the default size, and laid next to the sizes at 200% zoom.
  {
    const context = await open({});
    try {
      await measureLoaded(entry.url, sampledIn(context, "collect:textscaling"), async ({ page }) => {
        // A page that does not let its font size be set (an embedded window measured in its place can refuse) keeps the rest of its measurements and says why.
        const scaling = await (async () => textScaling(page, await textSizes(page), zoomSizes, join(dir, "probes", "textscaling.png")))().catch((error: Error) => ({ failedNl: `alleen de tekst vergroten lukte niet: ${firstLineOf(error)}` }));
        await writeEvidence(dir, PAGE_PROBES, "textscaling", scaling);
        summary.textScaling = "failedNl" in scaling ? { failed: true } : { newlyClipped: scaling.textOnly.newlyClipped.length, textGone: scaling.textOnly.textGone.length, byNeither: scaling.byNeither.length };
      });
    } finally {
      await context.close().catch(() => undefined);
    }
  }

  // Text spacing: measure clipping before and after, on a page that is then thrown away.
  const context = await open({});
  try {
    await measureLoaded(entry.url, sampledIn(context, "collect:textspacing"), async ({ page }) => {
      const before = await visibleControlKeys(page);
      const spacing = await textSpacing(page, join(dir, "probes", "textspacing.png"));
      const controls = await controlsOnlyWithSpacing(page, before, (index) => ({ path: join(dir, "probes", `textspacing-opened-${index}.png`), relative: `probes/textspacing-opened-${index}.png` }));
      await writeEvidence(dir, PAGE_PROBES, "textspacing", { ...spacing, controls });
      summary.textspacing = { newlyClipped: spacing.newlyClipped.length };
    });
  } finally {
    await context.close().catch(() => undefined);
  }
  // What another party shows only because its request did not get through here is no content a visitor gets (#973).
  if (outsideMissed.length > 0) {
    const mark = sweep.mark();
    const parts = await partsNotLoadedOrReason([...outsideMissed], async () => {
      const fresh = await open({});
      const tab = await fresh.newPage();
      await sweep.watchRedirects(tab);
      const load = async (mayDismiss: Promise<void>): Promise<Page> => (await loadSampled(tab, entry, (loaded) => mayDismiss.then(() => sweep.dismiss(fresh, loaded, "collect:notloaded")))).page;
      return { context: fresh, tab, load };
    });
    // These loads are no measurement of the page itself: what they noted is not part of the sweep.
    sweep.rewind(mark);
    await writeEvidence(dir, PAGE_PROBES, "notloaded", parts);
    summary.partsNotLoaded = isNotMeasured(parts) ? { failedNl: parts.reasonNl } : parts.parts.filter((part) => part.texts.length > 0).map((part) => part.party);
  } else await rm(evidencePath(dir, PAGE_PROBES, "notloaded"), { force: true });
  // What did not arrive goes with the facts for the gate, and with the summary in the stamp: the next collect measures the page again.
  const notLoaded = missedResources(missed);
  if (notLoaded.length > 0) {
    process.stderr.write(`collect: ${entry.url}: bij het meten ${missedNl(notLoaded)}\n`);
    // Missed again on the one more try: the gate makes it a limitation, and the next collect keeps this measurement.
    const again = retriedAfterMiss ? { notLoadedAgain: true } : {};
    const facts = await readJson<Record<string, unknown>>(evidencePath(dir, PAGE_FILES, "facts"));
    await writeEvidence(dir, PAGE_FILES, "facts", { ...facts, notLoaded, ...again });
    Object.assign(summary, { notLoaded, ...again });
  }
  return summary;
}

export async function collect(options: CollectOptions): Promise<void> {
  return recordTimeline(options.run, "collect", () => collectRecorded(options));
}

async function collectRecorded(options: CollectOptions): Promise<void> {
  const startedAt = stepStart();
  const sample = await readJson<Sample>(join(options.run, "sample.json"));
  const pages = sample.items.filter((item) => !options.only || item.url.includes(options.only));
  const settings = sweepAtOnce(options.run, options.atOnce ?? 1);
  if (settings.noteNl) process.stderr.write(`collect: ${settings.noteNl}\n`);
  const browser = await launchBrowser();
  const summaries: Record<string, unknown>[] = [];
  try {
    // In a run with a login: stop before anything is measured when the session ran out.
    await confirmLogin(browser);
    // The watch on the session of a run with a login starts with the sweep and runs alone until evaluate (2.2.1).
    const watch = startSessionWatch(options.run);
    if (watch) process.stderr.write(watch.status === "running" ? `sessieproef loopt (proces ${watch.pid}); de stand staat in ${SESSION_WATCH_FILE}\n` : `sessieproef draait niet: ${watch.reasonNl ?? watch.status}\n`);
    const sweep = await ModelSweep.load(options.run, browser);
    const progress = new ProgressFile(options.run, "collect", ["pages", "siteStates"], settings.atOnce);
    progress.start("pages");
    if (settings.atOnce > 1) process.stderr.write(`collect: ${settings.atOnce} pagina's tegelijk, ${settings.navigationDelayMs} ms tussen twee navigaties naar dezelfde site\n`);
    let reused = 0;
    // The pictures read on the pages before: a picture counts as read on the first page that has it, as with one page after the other.
    const seenPictures = new Set<string>();
    const crowd = new Crowd();
    // The content of the other pages as an earlier sweep measured it, read once: what tells a part that stands on every page.
    let earlierContent: Promise<Map<string, string>> | null = null;
    const othersThan = async (entry: SampleItem): Promise<string[]> => {
      earlierContent ??= Promise.all(
        sample.items.filter((item) => item.kind !== "embedded").map(async (item) => [item.slug, await readFile(pageContentPath(options.run, item.slug), "utf8").then((text) => text.replace(/\n$/, ""), () => null)] as const),
      ).then((read) => new Map(read.filter((pair): pair is readonly [string, string] => pair[1] !== null)));
      return [...(await earlierContent)].filter(([slug]) => slug !== entry.slug).map(([, text]) => text);
    };
    type Measured = { summary: Record<string, unknown>; key: string; noted: Noted; reused: boolean; reason: string | null; started: number; scope: ModelSweep; failed?: string; part?: string };
    await withSpacing(settings, () =>
      inOrder(
        pages.length,
        settings.atOnce,
        async (index): Promise<Measured> => {
          const entry = pages[index]!;
          const started = Date.now();
          // Each page notes the blockers it closed and the writes it refused apart; they are taken over in the order of the pages.
          const scope = sweep.fork();
          // A page an earlier sweep measured under the same blockers, and that still has the same content, is not measured again.
          const key = pageKey(sweep.blockersKey, entry);
          const again = !standsUnder(pageStampPath(options.run, entry.slug), options.fresh);
          const stamp = again ? null : await readStamp<PageStamp>(pageStampPath(options.run, entry.slug));
          // A rule engine that ran out of time on this page before gets one more try; the measurement taken now is that try, whatever else made it.
          const timedOut = stamp ? enginesToRetry(await Promise.all((["enginesLight", "enginesDark"] as const).map((key) => readStamp<EngineRun>(evidencePath(join(options.run, "pages", entry.slug), PAGE_FILES, key))))) : [];
          let part: string | undefined;
          const reason = again
            ? "met --fresh wordt alles opnieuw gemeten"
            : await remeasureReason(
                stamp,
                key,
                sweep.blockersKey,
                () => crowd.together(() => contentNow(browser, entry, scope)),
                () => readFile(pageContentPath(options.run, entry.slug), "utf8").then((text) => text.replace(/\n$/, ""), () => null),
                timedOut,
                entry.kind === "embedded" ? undefined : { others: () => othersThan(entry), noted: (found) => (part = found) },
              );
          if (stamp && reason === null) {
            scope.restore(stamp as Parameters<ModelSweep["restore"]>[0]);
            return { summary: stamp.summary, key, noted: {}, reused: true, reason, started, scope, ...(part ? { part } : {}) };
          }
          const noted: Noted = {};
          // A page gets one retry, alone: a page that loaded too slowly once, or a crashed renderer, must not cost the whole run.
          // A page with many measurements takes more than a minute: say every half minute that it still runs.
          try {
            // A page that keeps the browser busy never answers: when the time is up, the contexts of the try are closed.
            const measureOnce = (): Promise<Record<string, unknown>> => {
              const contexts = new PageContexts();
              return withinPageTime(PAGE_LIMIT_MS, () => collectPage(browser, entry, options.run, scope, noted, contexts, timedOut.length > 0, missedToRetry(stamp).length > 0), () => contexts.closeAll());
            };
            const summary = await sayingItRuns(`collect ${index + 1}/${pages.length} ${entry.url}`, () => retryOnce(entry.url, measureOnce, crowd));
            return { summary, key, noted, reused: false, reason, started, scope };
          } catch (error) {
            // A session that ran out, a site that is down, or a browser that is gone, stops the sweep: every page after it would fail the same way.
            if (error instanceof LoginExpired || error instanceof SiteUnavailable || !browser.isConnected()) throw error;
            // One page that fails twice does not stop the sweep: its facts say why, and the gate names it as a gap.
            const failed = firstLineOf(error);
            await noteFailed(options.run, entry, failed);
            return { summary: { url: entry.url, slug: entry.slug, collectError: failed }, key, noted: {}, reused: false, reason, started, scope, failed };
          }
        },
        async (index, measured) => {
          const entry = pages[index]!;
          sweep.absorb(measured.scope);
          summaries.push(measured.summary);
          progress.tick("pages", "pages", index + 1, pages.length);
          if (measured.failed) {
            process.stderr.write(`collect ${index + 1}/${pages.length} ${entry.url} niet gemeten: ${measured.failed}\n`);
            return;
          }
          if (measured.reused) {
            reused++;
            const unchanged = measured.part ? `alleen anders in ${measured.part}, een onderdeel dat op elke pagina staat` : "niet veranderd";
            process.stderr.write(`collect ${index + 1}/${pages.length} ${entry.url} ${unchanged}, niet opnieuw gemeten (${Date.now() - measured.started}ms)\n`);
            return;
          }
          process.stderr.write(`collect ${index + 1}/${pages.length} ${entry.url} opnieuw gemeten: ${measured.reason}\n`);
          const pictures = measured.noted.pictures;
          if (pictures && recountRecognised([pictures], seenPictures).length > 0) {
            await writeEvidence(join(options.run, "pages", entry.slug), PAGE_PROBES, "pictures", pictures);
            measured.summary.pictures = { found: pictures.pictures.length, recognised: pictures.recognised };
          }
          const content = measured.noted.content;
          if (content) {
            await writeFileAtomic(pageContentPath(options.run, entry.slug), `${content.snapshot}\n`);
            await writeJson(pageStampPath(options.run, entry.slug), { key: measured.key, version: SWEEP_STAMP_VERSION, contentVersion: CONTENT_VERSION, blockers: sweep.blockersKey, contentSha256: content.sha256, summary: measured.summary, ...measured.scope.since({ dismissals: 0, refused: new Map() }) } satisfies PageStamp);
          }
          process.stderr.write(`collect ${index + 1}/${pages.length} ${entry.url} ${Date.now() - measured.started}ms\n`);
        },
      ),
    );
    progress.end("pages");
    if (!options.only) await writeJson(join(options.run, "collect.json"), { rendering: RENDERING, pages: summaries });
    if (!options.only) progress.start("siteStates");
    // Each blocker as it stands on a page, and each component and process as its recipe opens it.
    const captured = !options.only
      ? await sayingItRuns("collect toestanden uit het sitemodel", async () => {
          const states = await withSpacing(settings, () => sweep.captureStates({ fresh: options.fresh, atOnce: settings.atOnce, seenPictures }));
          // A state that did not open because the session ran out is not written down as one that cannot be reached.
          await confirmLogin(browser);
          return sweep.write(states);
        })
      : null;
    if (captured) progress.end("siteStates");
    const kept = reused + sweep.reusedStates.length > 0 ? { reusedPages: reused, reusedStates: sweep.reusedStates.length } : {};
    await writeManifest(options.run, { command: "collect", startedAt, pages: pages.length, only: options.only ?? null, ...(settings.atOnce > 1 ? { atOnce: settings.atOnce } : {}), laneSeconds: progress.finish(), ...(captured ? { siteStates: captured.states.length, siteStatesReached: captured.states.filter((state) => state.reached).length } : {}), ...kept }, browser.version());
  } finally {
    await browser.close();
  }
}
