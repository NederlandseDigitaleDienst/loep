import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import type { Frame, Page } from "playwright";
import { frameAsPage } from "../browser/frame.ts";
import { elementContrast } from "../instruments/contrast.ts";
import { compareSpeech, embeddedCues, parseWebVtt, probeMedia, soundOf, stills, stillTimes, transcribe, videoFrameTiming } from "../instruments/methods/listen.ts";
import { apiMotion, pixelMotion } from "../instruments/methods/motion.ts";
import { binary } from "../instruments/methods/registry.ts";
import { runBlockade } from "../session/blockade.ts";
import { excludedPageNl, guardedDownload, outsideSitePath, urlInScope, type Scope } from "../session/safety.ts";
import { inOrder } from "./atonce.ts";
import { sha256 } from "./canonical.ts";
import { openedContentAtZoom } from "./fast-resize-probes.ts";

const MAX_FILES = 6;
const MAX_BYTES = 16 * 1024 * 1024;
const MAX_DURATION = 90;

async function playerKeysOutsideFrame(frame: Frame) {
  const parent = frame.parentFrame();
  if (!parent) return [];
  const content = parent.locator("main a[href]:visible,main button[type=button]:visible,[role=main] a[href]:visible").first();
  const control = await content.count() ? content : parent.locator("header a[href]:visible").first();
  if (!await control.count()) return [];
  const playerState = () => frame.evaluate(() => [...document.querySelectorAll<HTMLElement>("button,[role=button]")].slice(0, 12).map((button) => ({
    id: button.id || null, name: button.getAttribute("aria-label") || button.innerText.trim(), pressed: button.getAttribute("aria-pressed"),
  })));
  const url = frame.url();
  const parentUrl = parent.url();
  const rows = [];
  for (const key of ["k", "m"]) {
    await control.focus({ timeout: 850 });
    const focus = await control.evaluate((element) => element === document.activeElement ? {
      tag: element.localName, id: element.id || null, href: element.getAttribute("href"),
      text: (element.getAttribute("aria-label") || (element as HTMLElement).innerText || element.querySelector("img")?.getAttribute("alt") || "").trim().slice(0, 120),
    } : null);
    if (!focus || parent.url() !== parentUrl || frame.url() !== url) break;
    const before = await playerState();
    await frame.page().keyboard.press(key);
    await frame.page().waitForTimeout(140);
    const after = parent.url() === parentUrl && frame.url() === url ? await playerState() : null;
    rows.push({ key, focus, parentUrl, before, after, changed: after === null || JSON.stringify(before) !== JSON.stringify(after) });
    if (!after) break;
  }
  return rows;
}

/** Record range controls during playback and compare a pointer click with keyboard adjustment. */
async function playbackAdjustments(frame: Frame) {
  const native = frame.locator("input[type=range]:visible:enabled");
  const count = await native.count();
  const custom = await frame.locator("[role=slider]:not(input[type=range]):visible").evaluateAll((sliders) => sliders.slice(0, 8).map((slider) => ({
    id: slider.id || null, name: slider.getAttribute("aria-label"), current: slider.getAttribute("aria-valuenow"),
  })));
  const rows = [];
  for (let index = 0; index < Math.min(count, 4); index++) {
    const slider = native.nth(index);
    const read = () => slider.evaluate((element: HTMLInputElement) => ({ id: element.id || null, value: element.valueAsNumber,
      min: Number(element.min || 0), max: Number(element.max || 100), step: element.step, appearance: getComputedStyle(element).appearance,
      width: element.clientWidth, height: element.clientHeight, valueText: element.getAttribute("aria-valuetext") }), undefined, { timeout: 500 });
    const before = await read();
    if (before.width < 18 || before.height < 6 || before.value == null || before.max <= before.min) continue;
    const label = (await slider.ariaSnapshot({ timeout: 500 }).catch(() => "")).slice(0, 210);
    const fraction = (before.value - before.min) / (before.max - before.min) >= 0.5 ? 0.25 : 0.75;
    await slider.click({ position: { x: before.width * fraction, y: before.height / 2 }, timeout: 750 });
    const afterPointer = await read();
    await slider.press(afterPointer.value < before.max ? "ArrowRight" : "ArrowLeft", { timeout: 650 });
    const afterKey = await read();
    const accessibilityAfterKey = (await slider.ariaSnapshot({ timeout: 500 }).catch(() => "")).slice(0, 210);
    rows.push({ label, before, afterPointer, afterKey, accessibilityAfterKey, changedByOneClick: before.value !== afterPointer.value, changedByArrow: afterPointer.value !== afterKey.value });
  }
  return { nativeCount: count, custom, rows };
}

/** Use ordinary arrow keys to compare the exposed and visible values of a native range. */
export async function nativeRangeValues(page: Page) {
  const ranges = page.locator("input[type=range]:visible:enabled");
  const results = [];
  const count = Math.min(await ranges.count(), 6);
  for (let index = 0; index < count; index++) {
    const slider = ranges.nth(index);
    const read = async () => ({ ...await slider.evaluate((element: HTMLInputElement) => {
      const { describe } = (window as unknown as { __loep: { describe: (element: Element) => { path: string[] } } }).__loep;
      const container = element.closest("fieldset,form,[role=group],section") ?? element.parentElement;
      const outputs = [...(container?.querySelectorAll<HTMLLabelElement | HTMLOutputElement>("label,output") ?? [])].filter((reader) =>
        (reader.localName === "label" ? (reader as HTMLLabelElement).control === element : (reader as HTMLOutputElement).htmlFor.contains(element.id)) &&
        reader.checkVisibility({ opacityProperty: true, visibilityProperty: true })).map(({ innerText }) => innerText.trim().slice(0, 120));
      return { path: describe(element).path, value: element.valueAsNumber, min: Number(element.min || 0), max: Number(element.max || 100),
        valueText: element.getAttribute("aria-valuetext"), visibleText: outputs };
    }, undefined, { timeout: 500 }), accessibility: (await slider.ariaSnapshot({ timeout: 500 }).catch(() => "")).slice(0, 250) });
    const url = page.url();
    const timeOrigin = await page.evaluate(() => performance.timeOrigin);
    const windowsBefore = page.context().pages().length;
    const before = await read();
    if (before.value === null || before.min >= before.max) continue;
    const key = before.value < before.max ? "ArrowRight" : "ArrowLeft";
    await slider.press(key, { timeout: 650 });
    const sameDocument = await page.evaluate((started) => performance.timeOrigin === started, timeOrigin).catch(() => false);
    const addressAfter = page.url();
    const windowsAfter = page.context().pages().length;
    if (!sameDocument || addressAfter !== url) {
      results.push({ key, before, after: null, sameDocument, addressAfter, windowsBefore, windowsAfter, focusRemains: null });
      break;
    }
    const after = await read();
    const focusRemains = await slider.evaluate((element) => element === document.activeElement);
    if (after.value !== before.value) await slider.press(key === "ArrowRight" ? "ArrowLeft" : "ArrowRight", { timeout: 650 }).catch(() => undefined);
    results.push({ key, before, after, sameDocument, addressAfter, windowsBefore, windowsAfter, focusRemains });
  }
  return results;
}

async function playbackButtonStates(frame: Frame) {
  const rows = [];
  const controls = [
    { action: "geluid", names: /^(?:geluid (?:uit|aan)|(?:un)?mute)(?: \(.+\))?$/i },
    { action: "ondertitels", names: /^(?:ondertitels?|captions|subtitles)(?: (?:aan|uit|on|off))?$/i },
    { action: "volledig scherm", names: /^(?:volledig scherm|full[ -]?screen)(?: (?:sluiten|verlaten|exit))?$/i },
  ];
  const url = frame.url();
  for (const { action, names } of controls) {
    const locator = frame.getByRole("button", { name: names });
    if (await locator.count() !== 1 || !await locator.isVisible()) continue;
    const button = await locator.elementHandle({ timeout: 500 });
    const page = frame.page();
    const canEnterFullscreen = action === "volledig scherm";
    const session = canEnterFullscreen && page.context().browser()?.browserType().name() === "chromium"
      ? await page.context().newCDPSession(page).catch(() => null) : null;
    const window = await session?.send("Browser.getWindowForTarget").catch(() => null);
    try {
      if (!await button.evaluate((element) => !element.closest("form,a[href]"))) continue;
      const state = () => button.evaluate((element) => ({
        text: (element as HTMLElement).innerText.trim().slice(0, 120), label: element.getAttribute("aria-label"), pressed: element.getAttribute("aria-pressed"),
        expanded: element.getAttribute("aria-expanded"), fullscreen: document.fullscreenElement !== null, visible: element.checkVisibility(),
      }));
      const before = await state();
      const accessibilityBefore = (await locator.ariaSnapshot({ timeout: 500 }).catch(() => "")).slice(0, 220);
      await button.press("Enter", { timeout: 650 });
      if (frame.url() !== url) break;
      if (canEnterFullscreen) {
        const entered = await frame.waitForFunction(() => document.fullscreenElement !== null, undefined, { timeout: 550 }).catch(() => null);
        await entered?.dispose();
      }
      const after = await state();
      const accessibilityAfter = (await frame.locator("body").ariaSnapshot({ timeout: 550 }).catch(() => "")).slice(0, 1_600);
      if (!canEnterFullscreen && (before.label !== after.label || before.pressed !== after.pressed) && after.expanded !== "true") {
        await button.press("Enter", { timeout: 650 }).catch(() => undefined);
      }
      rows.push({ action, key: "Enter", before, after, accessibilityBefore, accessibilityAfter });
    } finally {
      if (canEnterFullscreen && window?.bounds.windowState !== "fullscreen") {
        await page.evaluate(async () => { if (document.fullscreenElement) await document.exitFullscreen(); }).catch(() => undefined);
        const bounds = window && await session?.send("Browser.getWindowBounds", { windowId: window.windowId }).catch(() => null);
        if (window && bounds?.bounds.windowState === "fullscreen") {
          await session?.send("Browser.setWindowBounds", { windowId: window.windowId, bounds: { windowState: "normal" } }).catch(() => undefined);
        }
      }
      await session?.detach().catch(() => undefined);
      await button.dispose();
    }
  }
  return rows;
}

/** Use the painted labels of the active controls when they wrap or lie low in a narrow player. */
async function narrowPlaybackContrast(page: Page, frame: Frame) {
  const normal = page.viewportSize();
  if (!normal) return [];
  const preference = await page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  const rows = [];
  await page.setViewportSize({ width: 320, height: 740 });
  try {
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.evaluate(() => new Promise<void>((ready) => requestAnimationFrame(() => requestAnimationFrame(() => ready()))));
      const view = frame.parentFrame() ? await frameAsPage(page, frame) : page;
      const controls = await frame.locator("button:visible,a[href]:visible,time:visible,output:visible,span[id]:visible").evaluateAll((elements) => {
        const { describe } = (window as unknown as { __loep: { describe: (element: Element) => { path: string[] } } }).__loep;
        return elements.flatMap((element) => {
          const text = (element as HTMLElement).innerText?.trim().slice(0, 130);
          return text && (element.matches("a,button") || /^\d{1,2}:\d{2}(?::\d{2})?$/.test(text)) ? [{ path: describe(element).path, text }] : [];
        }).slice(0, 12);
      });
      const readings = [];
      for (const { path, text } of controls) {
        const reading = await elementContrast(view, path, { textOnly: true }).catch(() => null);
        readings.push({ path, text, contrast: reading?.text ?? [] });
      }
      rows.push({ scheme, viewport: page.viewportSize(), innerWidth: await frame.evaluate(() => innerWidth), readings });
    }
  } finally {
    await page.emulateMedia({ colorScheme: preference });
    await page.setViewportSize(normal);
  }
  return rows;
}

/** Observe whether an in-scope custom playback interface actually renders or fetches media. */
export async function inspectCustomPlayers(page: Page, scope: Scope, approvedFrames: ReadonlySet<string>) {
  const targets = page.frames().filter((frame) => {
    const url = URL.parse(frame.url());
    return url && urlInScope(scope, url.href) && !excludedPageNl(scope, url.href)
      && approvedFrames.has(url.origin + url.pathname);
  }).slice(0, 4);
  return (await inOrder(targets.length, 1, async (index) => {
    const frame = targets[index]!;
    const url = frame.url();
    const read = () => frame.evaluate(() => ({
      mediaElements: document.querySelectorAll("audio,video,object,embed,canvas").length,
      resourceCount: performance.getEntriesByType("resource").filter((entry) => {
        const resource = entry as PerformanceResourceTiming;
        return ["audio", "video", "track", "media"].includes(resource.initiatorType) || /\.(?:mp[34]|webm|m4[av]|ogg|opus|vtt|m3u8|mpd|m4s|aac|wav)(?:[?#]|$)/i.test(resource.name);
      }).length,
      mediaSession: navigator.mediaSession?.playbackState ?? null,
      times: [...document.querySelectorAll("time,output,span")].map((element) => element.textContent?.trim() ?? "")
        .filter((text) => /^\d{1,2}:\d{2}(?::\d{2})?$/.test(text)).slice(0, 10),
      description: [...document.querySelectorAll("h1,h2,h3,p")].slice(0, 6)
        .map((element) => element.textContent?.trim().replace(/\s+/g, " ").slice(0, 180)),
    }));
    try {
      const before = await read();
      if (before.mediaElements > 0) return null;
      const play = frame.getByRole("button", { name: /^(?:afspelen|speel (?:audio|video) af|play(?: audio| video)?)$/i });
      if (await play.count() !== 1 || !await play.isVisible()) return null;
      const handle = await play.elementHandle({ timeout: 800 });
      const buttonText = () => handle.evaluate((element) => (element.getAttribute("aria-label") || element.textContent || "").trim());
      const from = await buttonText();
      const approved = await handle.evaluate((element) => !element.closest("form,a[href]"));
      if (!approved) return null;
      const source = await frame.evaluate(() => {
        const scripts = [...document.scripts];
        const inline = scripts.filter(({ src }) => !src).map(({ textContent }) => textContent?.trim() ?? "").filter(Boolean);
        const external = scripts.filter(({ src }) => !!src).length;
        const characters = inline.reduce((total, text) => total + text.length, 0);
        const sensitive = /\b(?:password|(?:access|auth|refresh)[_-]?token|secret|credentials?|api[_-]?key|authorization|session[_-]?id)\b/i;
        return { externalScripts: external, inlineScripts: inline.length, inlineCharacters: characters,
          inlineSource: !external && characters <= 3_600 && !inline.some((text) => sensitive.test(text)) ? inline : null,
          nestedFrames: document.querySelectorAll("iframe,frame").length,
          images: document.querySelectorAll("img,svg,object,embed").length,
          paintedContent: [...document.querySelectorAll<HTMLElement>("h1,h2,h3,p,figure,canvas")].filter((element) =>
            element.getClientRects().length > 0 && element.checkVisibility({ opacityProperty: true, visibilityProperty: true })).slice(0, 8)
            .map((element) => ({ id: element.id || null, tag: element.localName, text: element.innerText.trim().slice(0, 150) })) };
      });
      let beforeActivation;
      if (frame.parentFrame()) {
        beforeActivation = await (async () => {
          const element = await frame.frameElement();
          const visible = await element.evaluate((embedded) => {
            if (!(embedded instanceof Element)) return false;
            embedded.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
            const box = embedded.getBoundingClientRect();
            return embedded === document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
          }).finally(() => element.dispose());
          if (!visible) return { error: "Het midden van het ingesloten venster kwam niet vrij in beeld." };
          const view = await frameAsPage(page, frame);
          const reduced = await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches);
          await page.emulateMedia({ reducedMotion: "no-preference" });
          try {
            const [motion, pixels] = await Promise.all([apiMotion(view).catch(() => null), pixelMotion(view, 5.2, 5).catch(() => null)]);
            return { motion, pixels, controls: await read() };
          } finally {
            await page.emulateMedia({ reducedMotion: reduced ? "reduce" : "no-preference" });
          }
        })().catch((error) => ({ error: String(error).split("\n")[0]!.slice(0, 180) }));
      }
      const outsideKeys = await playerKeysOutsideFrame(frame).catch(() => []);
      if (await play.count() !== 1) return { url, before, beforeActivation, source, outsideKeys, error: "De oorspronkelijke afspeelknop was na de toetsproef niet meer aanwezig." };
      await play.press("Enter", { timeout: 800 });
      if (frame.url() !== url) return { url, error: "Het venster veranderde van adres na activering." };
      const started = await buttonText();
      const current = await frame.waitForFunction((initial) => {
        const values = [...document.querySelectorAll("time,output,span")].map((element) => element.textContent?.trim() ?? "")
          .filter((text) => /^\d{1,2}:\d{2}(?::\d{2})?$/.test(text)).slice(0, 10);
        return JSON.stringify(values) !== JSON.stringify(initial);
      }, before.times, { timeout: 1_400 }).catch(() => null);
      await current?.dispose();
      if (frame.url() !== url) return { url, error: "Het venster veranderde van adres tijdens de afspeelproef." };
      const after = await read();
      const activeControls = (await frame.locator("body").ariaSnapshot({ timeout: 850 }).catch(() => "")).slice(0, 1_800);
      const zoom = started !== from ? await openedContentAtZoom(page, frame.locator("body"), {
        ...(frame.parentFrame() ? { frame: await frameAsPage(page, frame) } : {}), keyboard: true,
      }).catch(() => null) : null;
      const adjustments = started !== from ? await playbackAdjustments(frame).catch(() => null) : null;
      const narrowTextContrast = started !== from ? await narrowPlaybackContrast(page, frame).catch(() => []) : [];
      const buttonStates = started !== from ? await playbackButtonStates(frame).catch(() => []) : [];
      const pause = frame.getByRole("button", { name: /^(?:pauzeren|pause(?: audio| video)?)$/i });
      if (await pause.count() === 1) await pause.press("Enter", { timeout: 550 }).catch(() => undefined);
      return { url, control: { before: from, after: started }, before, beforeActivation, after, source, outsideKeys, activeControls, zoom, adjustments, narrowTextContrast, buttonStates };
    } catch (error) {
      return { url, error: String(error).split("\n")[0]!.slice(0, 180) };
    }
  })).filter((reading) => reading !== null);
}

export async function describeMedia(page: Page) {
  const frames = await Promise.all(page.frames().slice(0, 12).map((frame) => frame.evaluate(() => {
    const text = (value: string | null | undefined) => (value ?? "").trim().replace(/\s+/g, " ");
    return [...document.querySelectorAll<HTMLMediaElement>("audio,video")].slice(0, 12).map((media) => {
      const section = media.closest("section,article,figure") ?? media.parentElement;
      const source = media.currentSrc || media.getAttribute("src") || media.querySelector("source")?.src;
      return {
        frame: location.href, tag: media.localName, id: media.id || null, title: text(media.getAttribute("aria-label") || media.title), playbackRate: media.playbackRate,
        src: source && URL.canParse(source, document.baseURI) ? new URL(source, document.baseURI).href : null,
        language: (media.closest("[lang]")?.getAttribute("lang") ?? "").split("-")[0] || null,
        tracks: [...media.querySelectorAll("track")].slice(0, 4).map(({ kind, src, srclang, label }) => ({ kind, src, language: srclang, label })),
        nearbyText: text((section as HTMLElement | null)?.innerText).slice(0, 1_600),
        nearbyLinks: [...(section?.querySelectorAll<HTMLAnchorElement>("a[href]") ?? [])].slice(0, 12).map(({ innerText, href }) => ({ text: text(innerText), href })),
      };
    });
  }).catch(() => [])));
  return frames.flat();
}

/** Decode the sampled file itself once, even if several sampled pages embed it. */
export function mediaFileReader(run: string, scope: Scope) {
  type MediaSource = Pick<Awaited<ReturnType<typeof describeMedia>>[number], "src" | "tracks" | "language">;
  const files = new Map<string, ReturnType<typeof read>>();
  const resourceInScope = (url: URL) => urlInScope(scope, url.href) && !outsideSitePath(scope, url.href)
    && !excludedPageNl(scope, url.href) && !url.username && !url.password
    && !/(?:^|\/)(?:logout|afmelden|unsubscribe|delete|verwijder|auth|oauth)(?:\/|$)/i.test(url.pathname);
  async function read(media: MediaSource, key: string) {
    const dir = await mkdtemp(join(tmpdir(), "loep-fast-media-"));
    const guard = { blocked: [], outsideScopeLoaded: {} };
    const options = { timeoutMs: 6_000, blockade: runBlockade()?.blockade, resourceInScope };
    const file = join(dir, "media");
    try {
      const fetched = await guardedDownload(scope, guard, media.src!, file, { ...options, resourceType: "media", maxBytes: MAX_BYTES });
      if (!fetched.ok || fetched.truncated) return { error: fetched.ok ? "Mediabestand is niet volledig opgehaald." : fetched.reason };
      if (/mpegurl|dash\+xml/i.test(fetched.contentType ?? "") || /\.(m3u8|mpd)(?:[?#]|$)/i.test(fetched.url)) return { error: "De bron is een afspeellijst voor streaming." };
      const streams = await probeMedia(file);
      const captions = await Promise.all(media.tracks.filter(({ src }) => src).map(async (track, index) => {
        const path = join(dir, `track-${index}.vtt`);
        const response = await guardedDownload(scope, guard, track.src, path, { ...options, resourceType: "texttrack", maxBytes: 512 * 1024 });
        return { ...track, cues: response.ok && !response.truncated ? parseWebVtt(await readFile(path, "utf8")) : null };
      }));
      const embedded = await Promise.all(streams.subtitles.slice(0, 3).map(async (track, index) => ({ ...track, cues: await embeddedCues(file, index) })));
      const duration = streams.durationSeconds;
      if (duration === null || duration > MAX_DURATION) return { streams, captions, embedded, note: "Audio en beeld zijn in deze snelle meting begrensd tot bestanden van 90 seconden." };
      const speechTool = streams.audio.length ? await binary("whisper") : null;
      const [sound, speech, picture, frameTiming] = await Promise.all([
        streams.audio.length ? soundOf(file, duration).catch(() => null) : null,
        speechTool?.available ? transcribe(file, dir, media.language, 45_000).catch(() => null) : null,
        streams.video.length ? stills(file, join(run, "media-inspectie", sha256(key).slice(0, 16)), stillTimes(duration, [], 4)) : null,
        streams.video.length === 1 ? videoFrameTiming(file).catch(() => null) : null,
      ]);
      const said = speech?.segments.filter(({ from, to }) => to > from && (sound?.silences ?? []).reduce((total, span) => total + Math.max(0, Math.min(to, span.to) - Math.max(from, span.from)), 0) < (to - from) * 0.8);
      const subtitleComparisons = said ? [...captions.filter(({ kind }) => ["captions", "subtitles"].includes(kind)), ...embedded]
        .flatMap(({ cues, language }) => cues ? [{ language, ...compareSpeech(said, cues) }] : []) : [];
      return { streams, sound, speech: said ?? null, speechNote: speechTool && !said ? speechTool.hint ?? "Spraakherkenning is niet afgerond." : null, captions, embedded, subtitleComparisons, frameTiming,
        images: picture?.stills.map(({ path, ...still }) => ({ ...still, file: relative(run, path) })) ?? [], imageNote: picture?.textNote ?? null };
    } catch (error) {
      return { error: String(error).split("\n")[0]!.slice(0, 220) };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  return (media: MediaSource) => {
    if (!media.src || !URL.canParse(media.src) || !resourceInScope(new URL(media.src))) return { error: "Geen leesbaar bestand binnen de scope." };
    const key = JSON.stringify([media.src, media.tracks, media.language]);
    const prior = files.get(key);
    if (prior) return prior;
    if (files.size >= MAX_FILES) return { error: "Limiet voor het aantal gedecodeerde bestanden in de snelle meting bereikt." };
    const reading = read(media, key);
    files.set(key, reading);
    return reading;
  };
}
