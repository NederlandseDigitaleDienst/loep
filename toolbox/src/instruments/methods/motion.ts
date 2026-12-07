import type { Page } from "playwright";
import { PNG } from "pngjs";
import { call } from "../../browser/call.ts";
import { ensureHelpers } from "./capsule.ts";

type TimedAnimation = { name: string; iterations: string; durationMs: number; target: { path: string[] } | null };

export interface ApiMotion {
  /** Whether the page itself reports something that moves: a running animation or media that plays by itself. */
  moves: boolean;
  runningAnimations: number;
  /** Videos that are playing now. */
  playingVideo: number;
  /** Audio and video with autoplay, playing or not: counted, not part of the verdict. */
  autoplayMedia: number;
  /** Things that can move without the animation API knowing: counted, not part of the verdict. */
  marqueeBlink: number;
  gifImages: number;
  longOrInfinite: TimedAnimation[];
  intervals: number;
}

interface MotionReport {
  runningAnimations: number;
  longOrInfinite: TimedAnimation[];
  gifImages: number;
  autoplayMedia: number;
  marqueeBlink: number;
  intervals: number;
}

/** What the page says about itself through the animation API. */
export async function apiMotion(page: Page): Promise<ApiMotion> {
  const report = await call<MotionReport>(page, "motionReport");
  // Sound that plays by itself is no movement; only a picture that plays is.
  const playingVideo = await page.evaluate(() => [...document.querySelectorAll("video")].filter((video) => !video.paused && !video.ended).length).catch(() => 0);
  return { moves: report.runningAnimations > 0 || playingVideo > 0, playingVideo, runningAnimations: report.runningAnimations, autoplayMedia: report.autoplayMedia, marqueeBlink: report.marqueeBlink, gifImages: report.gifImages, longOrInfinite: report.longOrInfinite.slice(0, 5), intervals: report.intervals };
}

export interface PixelMotion {
  moves: boolean;
  /** Pixels that differ between each picture and the next, stray ones left out. */
  changedPixels: number[];
  observedMs: number;
  /** What the pictures show: the whole page or what the current browser window shows. */
  area: "page" | "window";
  /** The part of the pictures in which anything changed, in coordinates of the document. */
  region: { x: number; y: number; width: number; height: number } | null;
  /** The element painted at the middle of that part. */
  element: { where: string; path: string[]; tag: string; text: string } | null;
  frames?: { atMs: number; scrollX: number; scrollY: number; pageHeight: number; footerTop: number | null; imageWidth: number; imageHeight: number }[];
}

/** A colour channel must differ more than this for a pixel to count as changed. */
const CHANNEL_TOLERANCE = 24;
/** Fewer changed pixels than this in one place is noise, such as a blinking caret or the edge of a picture that is drawn a little differently the next time. */
const MIN_CHANGED = 20;
/** Changed pixels in squares of this size that touch each other are one place. */
const CELL = 16;
const PICTURES = 6;
/** A page higher than this is watched through the window only: a picture of all of it takes too long to take six in a second. */
const MAX_PAGE_HEIGHT = 6000;

type Box = { left: number; top: number; right: number; bottom: number };

const around = (first: Box | null, second: Box): Box => (first ? { left: Math.min(first.left, second.left), top: Math.min(first.top, second.top), right: Math.max(first.right, second.right), bottom: Math.max(first.bottom, second.bottom) } : second);

/**
 * The places where two pictures differ: changed pixels that lie together, with their number and
 * the box around them. A few pixels far from the rest are a place of their own, so that they
 * can be left out and do not stretch the box of what moves to where nothing moves.
 */
export function changedPlaces(first: PNG, second: PNG): { changed: number; box: Box }[] {
  const width = Math.min(first.width, second.width);
  const height = Math.min(first.height, second.height);
  const columns = Math.ceil(width / CELL);
  const cells = new Map<number, { changed: number; box: Box }>();
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const a = (y * first.width + x) * 4;
      const b = (y * second.width + x) * 4;
      if (Math.abs(first.data[a]! - second.data[b]!) <= CHANNEL_TOLERANCE && Math.abs(first.data[a + 1]! - second.data[b + 1]!) <= CHANNEL_TOLERANCE && Math.abs(first.data[a + 2]! - second.data[b + 2]!) <= CHANNEL_TOLERANCE) continue;
      const key = Math.floor(y / CELL) * columns + Math.floor(x / CELL);
      const cell = cells.get(key);
      if (!cell) cells.set(key, { changed: 1, box: { left: x, top: y, right: x, bottom: y } });
      else {
        cell.changed++;
        // Rows come from top to bottom, so only the sides and the bottom can still move.
        cell.box.left = Math.min(cell.box.left, x);
        cell.box.right = Math.max(cell.box.right, x);
        cell.box.bottom = y;
      }
    }
  }
  const places: { changed: number; box: Box }[] = [];
  for (const start of [...cells.keys()]) {
    if (!cells.has(start)) continue;
    const place = { changed: 0, box: cells.get(start)!.box };
    const open = [start];
    while (open.length > 0) {
      const key = open.pop()!;
      const cell = cells.get(key);
      if (!cell) continue;
      cells.delete(key);
      place.changed += cell.changed;
      place.box = around(place.box, cell.box);
      const column = key % columns;
      for (const down of [-columns, 0, columns]) for (const across of [-1, 0, 1]) if (column + across >= 0 && column + across < columns) open.push(key + down + across);
    }
    places.push(place);
  }
  return places;
}

/** Count the pixels that differ between two pictures of the same size and note the box around them. */
export function changedBetween(first: PNG, second: PNG): { changed: number; box: Box | null } {
  const places = changedPlaces(first, second);
  return { changed: places.reduce((sum, place) => sum + place.changed, 0), box: places.reduce<Box | null>((box, place) => around(box, place.box), null) };
}

/**
 * Take pictures of the window over a few seconds and see whether anything changes between
 * them. This finds movement however it is made: a marquee, a script, a video, an animated image.
 */
export async function pixelMotion(page: Page, seconds: number, picturesToTake = PICTURES, { viewportOnly = false } = {}): Promise<PixelMotion> {
  await ensureHelpers(page);
  const pause = Math.max(50, Math.round((seconds * 1000) / (picturesToTake - 1)) - 40);
  const page_ = await page.evaluate(() => ({ height: Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0), scroll: [window.scrollX, window.scrollY] as [number, number] }));
  const fullPage = !viewportOnly && page_.height <= MAX_PAGE_HEIGHT;
  const started = Date.now();
  const pictures: Buffer[] = [];
  const frames: NonNullable<PixelMotion["frames"]> = [];
  for (let index = 0; index < picturesToTake; index++) {
    // A three-picture series avoids landing on the same phase of a periodic change each time.
    const offset = picturesToTake === 3 ? (index === 1 ? 137 : -137) : 0;
    if (index > 0) await page.waitForTimeout(Math.max(50, pause + offset));
    const position = await page.evaluate(() => {
      const footer = document.querySelector("footer,[role=contentinfo]");
      return { scrollX, scrollY, pageHeight: document.scrollingElement?.scrollHeight ?? 0,
        footerTop: footer?.checkVisibility() ? Math.round(footer.getBoundingClientRect().top + scrollY) : null };
    });
    const atMs = Date.now() - started;
    const picture = await page.screenshot({ type: "png", animations: "allow", caret: "hide", fullPage });
    pictures.push(picture);
    frames.push({ atMs, ...position, imageWidth: picture.readUInt32BE(16), imageHeight: picture.readUInt32BE(20) });
  }
  const observedMs = Date.now() - started;
  const changedPixels: number[] = [];
  let union: Box | null = null;
  let decoded: PNG | null = null;
  for (let index = 1; index < pictures.length; index++) {
    const previous = pictures[index - 1]!;
    const current = pictures[index]!;
    if (previous.equals(current)) {
      changedPixels.push(0);
      continue;
    }
    const next = PNG.sync.read(current);
    const places = changedPlaces(decoded ?? PNG.sync.read(previous), next).filter((place) => place.changed >= MIN_CHANGED);
    decoded = next;
    changedPixels.push(places.reduce((sum, place) => sum + place.changed, 0));
    for (const place of places) union = around(union, place.box);
  }
  // A picture of the window starts at the scroll position; a picture of the page at its top.
  const [offsetX, offsetY] = fullPage ? [0, 0] : page_.scroll;
  const region = union ? { x: union.left + offsetX, y: union.top + offsetY, width: union.right - union.left + 1, height: union.bottom - union.top + 1 } : null;
  const element = region
    ? await page.evaluate(([x, y]) => (window as unknown as { __loepm: { elementAtDocument: (x: number, y: number) => PixelMotion["element"] } }).__loepm.elementAtDocument(x!, y!), [region.x + region.width / 2, region.y + region.height / 2])
    : null;
  return { moves: region !== null, changedPixels, observedMs, area: fullPage ? "page" : "window", region, element, ...(region ? { frames } : {}) };
}

/** Record timestamped compositor frames and browser animation events around a recurring change. */
export async function renderChangeTiming(page: Page, pixels: PixelMotion, durationMs = 8_400) {
  const viewport = page.viewportSize();
  if (!viewport || !pixels.region) return null;
  const start = await page.evaluate(() => [scrollX, scrollY] as const);
  const session = await page.context().newCDPSession(page);
  const frames: { picture: string; seconds: number }[] = [];
  let omitted = 0;
  const screenFrame = ({ data, metadata, sessionId }: { data: string; metadata: { timestamp?: number }; sessionId: number }) => {
    void session.send("Page.screencastFrameAck", { sessionId }).catch(() => undefined);
    if (metadata.timestamp === undefined || frames.length >= 100) { omitted++; return; }
    frames.push({ picture: data, seconds: metadata.timestamp });
  };
  try {
    const scrollTop = await page.evaluate(({ x, y, viewport }) => {
      scrollTo({ left: Math.max(0, x - Math.round(viewport.width / 4)), top: Math.max(0, y - Math.round(viewport.height / 4)), behavior: "instant" });
      return scrollY;
    }, { ...pixels.region, viewport });
    session.on("Page.screencastFrame", screenFrame);
    await session.send("Page.startScreencast", { format: "png", everyNthFrame: 1, maxWidth: viewport.width, maxHeight: viewport.height });
    const animation = await page.evaluate((durationMs) => new Promise<{
      durationMs: number; frames: number; longestFrameGapMs: number; transitions: number; animatedFrames: number;
    }>((resolve) => {
      const start = performance.now();
      let previous = start;
      let frames = 0;
      let longestFrameGapMs = 0;
      let transitions = 0;
      let animatedFrames = 0;
      const started = () => { transitions++; };
      document.addEventListener("animationstart", started, true);
      document.addEventListener("transitionrun", started, true);
      let frame = requestAnimationFrame(function tick() {
        const now = performance.now();
        frames++;
        longestFrameGapMs = Math.max(longestFrameGapMs, now - previous);
        previous = now;
        if (document.getAnimations().some(({ playState }) => playState === "running")) animatedFrames++;
        frame = requestAnimationFrame(tick);
      });
      setTimeout(() => {
        cancelAnimationFrame(frame);
        document.removeEventListener("animationstart", started, true);
        document.removeEventListener("transitionrun", started, true);
        resolve({ durationMs: Math.round(performance.now() - start), frames, longestFrameGapMs: Math.round(longestFrameGapMs), transitions, animatedFrames });
      }, durationMs);
    }), durationMs);
    await session.send("Page.stopScreencast");
    const changes: { atMs: number; pixelsChanged: number }[] = [];
    let previous: PNG | null = null;
    let previousPicture: string | null = null;
    const first = frames[0]?.seconds ?? 0;
    for (const { picture, seconds } of frames) {
      if (picture === previousPicture) continue;
      const decoded = PNG.sync.read(Buffer.from(picture, "base64"));
      if (previous) {
        const pixelsChanged = changedPlaces(previous, decoded).reduce((total, { changed }) => changed >= MIN_CHANGED ? total + changed : total, 0);
        if (pixelsChanged) changes.push({ atMs: Math.round((seconds - first) * 1_000), pixelsChanged });
      }
      previousPicture = picture;
      previous = decoded;
    }
    let maximumChangesInOneSecond = 0;
    for (let first = 0, last = 0; last < changes.length; last++) {
      while (changes[last]!.atMs - changes[first]!.atMs > 1_000) first++;
      maximumChangesInOneSecond = Math.max(maximumChangesInOneSecond, last - first + 1);
    }
    return { viewport, scrollTop, region: pixels.region, element: pixels.element, receivedFrames: frames.length, omittedFrames: omitted,
      changes, maximumChangesInOneSecond, animation };
  } finally {
    session.off("Page.screencastFrame", screenFrame);
    await session.detach().catch(() => undefined);
    await page.evaluate(([left, top]) => scrollTo({ left, top, behavior: "instant" }), start).catch(() => undefined);
  }
}

/** Recheck a lone page-sized change without changing the viewport for a full-page screenshot. */
export async function recheckSinglePageMotion(page: Page, api: ApiMotion, pixels: PixelMotion) {
  if (api.moves || api.marqueeBlink || api.gifImages || !pixels.region || pixels.area !== "page" || pixels.changedPixels.filter((count) => count > 0).length !== 1) return null;
  const viewport = page.viewportSize();
  if (!viewport) return null;
  const before = await page.evaluate(() => [scrollX, scrollY] as const);
  const region = pixels.region;
  const initiallyInView = region.y < before[1] + viewport.height && region.y + region.height > before[1];
  const initialView = await pixelMotion(page, 3.2, 4, { viewportOnly: true });
  if (initiallyInView && region.y + region.height <= before[1] + viewport.height) return { initiallyInView, initialView, affectedView: null };
  try {
    await page.evaluate((top) => scrollTo({ top, behavior: "instant" }), Math.max(0, region.y - Math.round(viewport.height / 4)));
    const scrollTop = await page.evaluate(() => scrollY);
    const layout = () => page.evaluate(() => {
      const height = document.scrollingElement?.scrollHeight ?? document.documentElement.scrollHeight;
      const media = [...document.querySelectorAll<HTMLImageElement | HTMLIFrameElement>("img,iframe")].flatMap((element) => {
        const rect = element.getBoundingClientRect();
        if (rect.height === 0 || rect.top >= innerHeight + 240 || rect.bottom < -240) return [];
        const image = element instanceof HTMLImageElement;
        return [{ type: element.localName, src: element.getAttribute("src")?.slice(0, 180), loading: element.loading,
          loaded: image ? element.complete && element.naturalWidth > 0 : null, top: Math.round(rect.top + scrollY), height: Math.round(rect.height) }];
      }).slice(0, 20);
      return { height, media };
    });
    const layoutBefore = await layout();
    const affectedView = await pixelMotion(page, 3.2, 4, { viewportOnly: true });
    const layoutAfter = await layout();
    return { initiallyInView, initialView, affectedView, affectedScrollTop: scrollTop,
      ...(JSON.stringify(layoutBefore) !== JSON.stringify(layoutAfter) ? { layoutBefore, layoutAfter } : {}) };
  } finally {
    await page.evaluate(([left, top]) => scrollTo({ left, top, behavior: "instant" }), before).catch(() => undefined);
  }
}
