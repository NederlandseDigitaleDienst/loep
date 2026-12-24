/**
 * Recording what a player plays. A video service feeds its player piece by piece (Media Source
 * Extensions, HLS, DASH): the element then has a `blob:` address and there is no file to fetch.
 * What it plays is recorded in the window of the player itself, with `captureStream()` and
 * `MediaRecorder`, and written to a file that goes the way of any other file (`listen-media.ts`).
 *
 * A recording takes as long as what it records. A short film is recorded whole, of a long one a
 * number of moments spread over it: which ones is kept, because the times in the file are not
 * those of the film (`filmTime`).
 */
import { open, writeFile } from "node:fs/promises";
import type { Page } from "playwright";
import { elementFactsIn, type ElementFacts } from "./listen-media.ts";
import { withinTime } from "./limit.ts";

/** A film up to this length is recorded whole. */
export const WHOLE_SECONDS = 45;
/** Of a longer film, this many moments of this length. */
export const MOMENTS = 5;
export const MOMENT_SECONDS = 9;
/** How long a player gets to start, and to go on after a jump. */
const START_MS = 12_000;
const SEEK_MS = 8000;
/** After this no next moment is begun; with the last one still running a recording stays within the limit. */
const LAST_BEGIN_MS = 60_000;
/** The longest a recording may take in all. */
export const RECORDING_LIMIT_MS = 100_000;
/** The recording is carried out of the page in parts of this size. */
const SLICE_BYTES = 3 * 1024 * 1024;
const VIDEO_BITS_PER_SECOND = 2_500_000;
const round = (value: number): number => Math.round(value * 100) / 100;

/** A stretch that was recorded: where it stands in the film and where in the file, in seconds. */
export interface Moment {
  from: number;
  to: number;
  inFile: number;
}

export interface Recording {
  /** The length of the film; null for a live broadcast. */
  filmSeconds: number | null;
  /** Whether the whole film was recorded. */
  whole: boolean;
  moments: Moment[];
  /** Pictures of the player as it stood on the page meanwhile: with what the player draws over the picture, such as subtitles. */
  onPage: { atSeconds: number; path: string }[];
  /** Moments that were asked for and did not come, with the reason. */
  missedNl: string[];
}

export type Recorded = { ok: true; recording: Recording; facts: ElementFacts; bytes: number; contentType: string } | { ok: false; reason: string };

/** The moments to record of a film: all of it when it is short, else evenly spread from the first second to just before the end. */
export function momentsOf(filmSeconds: number | null): { from: number | null; seconds: number }[] {
  // A live broadcast has no beginning to go to: what is on now.
  if (filmSeconds === null) return [{ from: null, seconds: WHOLE_SECONDS }];
  if (filmSeconds <= WHOLE_SECONDS) return [{ from: 0, seconds: filmSeconds }];
  // A stream that reaches its end stops the recorder: the last moment ends a second before it.
  const last = filmSeconds - MOMENT_SECONDS - 1;
  return Array.from({ length: MOMENTS }, (_, index) => ({ from: Math.round((last * index) / (MOMENTS - 1)), seconds: MOMENT_SECONDS }));
}

/** The time in the film of a time in the recording. */
export function filmTime(moments: Moment[], inFile: number): number {
  const moment = [...moments].reverse().find((entry) => inFile >= entry.inFile) ?? moments[0];
  if (!moment) return inFile;
  return round(Math.min(moment.to, Math.max(moment.from, moment.from + inFile - moment.inFile)));
}

/** The parts of the film a stretch of the file covers: one for each moment it runs through. */
export function perMoment(moments: Moment[], span: { from: number; to: number }): { from: number; to: number }[] {
  return moments
    .map((moment) => ({ from: Math.max(span.from, moment.inFile), to: Math.min(span.to, moment.inFile + moment.to - moment.from), moment }))
    .filter((part) => part.to > part.from)
    .map(({ from, to, moment }) => ({ from: round(moment.from + from - moment.inFile), to: round(moment.from + to - moment.inFile) }));
}

/** A piece of speech in the time of the film. One that runs from one moment into the next stands in the moment that holds most of it: nobody said it across the gap. */
export function inOneMoment<T extends { from: number; to: number }>(moments: Moment[], piece: T): T {
  const longest = perMoment(moments, piece).sort((a, b) => b.to - b.from - (a.to - a.from))[0];
  return { ...piece, ...(longest ?? { from: filmTime(moments, piece.from), to: filmTime(moments, piece.to) }) };
}

interface InPage {
  player: HTMLMediaElement & { captureStream(): MediaStream };
  before: { muted: boolean; paused: boolean; loop: boolean; currentTime: number; hiddenTracks: TextTrack[] };
  recorder: MediaRecorder;
  parts: Blob[];
  recorded: number;
  file?: Blob;
}

/** Start the player and make the recorder ready. Runs in the page. Nothing is heard: the sound is recorded all the same. */
function prepare(page: Page, path: string[]): Promise<{ ok: true; filmSeconds: number | null } | { ok: false; reason: string }> {
  return page.evaluate(
    async ([chain, startMs, bits]) => {
      type Library = { resolve: (chain: string[]) => HTMLElement | null };
      const shared = window as unknown as { __loep: Library; __loepRecording?: InPage };
      const player = shared.__loep.resolve(chain as string[]) as InPage["player"] | null;
      if (!player) return { ok: false as const, reason: "het element is van de pagina verdwenen" };
      if (typeof MediaRecorder === "undefined" || typeof player.captureStream !== "function") return { ok: false as const, reason: "deze browser kan niet opnemen wat een speler afspeelt" };
      const until = async (test: () => boolean, ms: number): Promise<boolean> => {
        for (const end = performance.now() + ms; !test(); ) {
          if (performance.now() > end) return false;
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        return true;
      };
      const before: InPage["before"] = { muted: player.muted, paused: player.paused, loop: player.loop, currentTime: player.currentTime, hiddenTracks: [] };
      let encrypted = false;
      const giveUp = (reason: string): { ok: false; reason: string } => {
        if (before.paused) player.pause();
        player.loop = before.loop;
        player.muted = before.muted;
        return { ok: false, reason };
      };
      player.addEventListener("encrypted", () => (encrypted = true));
      player.muted = true;
      const fed = (): boolean => player.srcObject !== null || player.currentSrc !== "" || player.hasAttribute("src");
      // A player often gives its element a source only once somebody presses play. Asking an element without a source to
      // play would make a click on it pause again, so it is clicked: on the picture, and then on the buttons to play near it.
      if (!fed()) {
        const buttons: HTMLElement[] = [];
        for (let around: Element | null = player.parentElement; around && buttons.length === 0; around = around.parentElement) {
          for (const button of around.querySelectorAll<HTMLElement>("button,[role=button]")) {
            if (/^\W*(speel|afspelen|video afspelen|play|start)\b/i.test(button.getAttribute("aria-label") ?? button.title ?? "") || /^\W*(speel|afspelen|video afspelen|play|start)\b/i.test(button.textContent ?? "")) buttons.push(button);
          }
          // Outside an embedded window the page holds other players: only what stands around this one is its own.
          if (window === window.top && around.matches("main,[role=main],article,section,body")) break;
        }
        for (const target of [player as HTMLElement, ...buttons.slice(0, 2)]) {
          target.click();
          if (await until(fed, 2500)) break;
        }
        if (!fed()) return giveUp("de speler gaf het element geen beeld of geluid, ook niet na een druk op afspelen");
      }
      // Loading may have set the sound again.
      player.muted = true;
      player.loop = false;
      let refused = "";
      const play = async (): Promise<void> => {
        if (player.paused && !player.ended) await Promise.race([player.play().catch((error: Error) => void (refused = error.name)), new Promise((resolve) => setTimeout(resolve, 1000))]);
      };
      const ready = await until(() => {
        void play();
        return player.error !== null || player.mediaKeys !== null || encrypted || (player.readyState >= 2 && (player.currentTime > 0 || player.ended));
      }, startMs as number);
      const protectedNl = "de stream is beveiligd tegen opnemen (DRM): de browser geeft beeld en geluid niet vrij";
      if (player.mediaKeys !== null || encrypted) return giveUp(protectedNl);
      if (player.error) return giveUp(`de browser kan deze stream niet afspelen: ${player.error.code === 4 ? "het formaat wordt niet ondersteund of de bron is weg" : player.error.code === 2 ? "het ophalen brak af" : "het beeld of geluid is niet te lezen"}`);
      if (!ready) return giveUp(`de speler begon niet binnen ${Math.round((startMs as number) / 1000)} seconden met afspelen${refused === "NotAllowedError" ? ": de browser of de pagina weigert het" : refused === "NotSupportedError" ? ": het formaat wordt niet ondersteund" : ""}`);
      let stream: MediaStream;
      try {
        stream = player.captureStream();
      } catch (error) {
        const name = (error as Error).name;
        return giveUp(name === "SecurityError" ? "de browser geeft het beeld en geluid niet vrij: de bron staat op een ander adres dat dat niet toestaat (CORS)" : name === "NotSupportedError" ? protectedNl : `de browser geeft het beeld en geluid niet vrij (${name})`);
      }
      await until(() => stream.getTracks().length > 0, 2000);
      if (stream.getTracks().length === 0) return giveUp("de stream heeft geen beeld- of geluidsspoor");
      const recorder = new MediaRecorder(stream, stream.getVideoTracks().length > 0 ? { mimeType: "video/webm;codecs=vp8,opus", videoBitsPerSecond: bits as number } : { mimeType: "audio/webm;codecs=opus" });
      // The lines of a text track are only loaded once the track is on; `hidden` loads them and shows nothing.
      for (const track of player.textTracks) {
        if (track.mode !== "disabled") continue;
        track.mode = "hidden";
        before.hiddenTracks.push(track);
      }
      const state: InPage = { player, before, recorder, parts: [], recorded: 0 };
      recorder.addEventListener("dataavailable", (event) => void state.parts.push(event.data));
      shared.__loepRecording = state;
      return { ok: true as const, filmSeconds: Number.isFinite(player.duration) ? player.duration : null };
    },
    [path, START_MS, VIDEO_BITS_PER_SECOND] as const,
  );
}

/** Record one moment. Runs in the page. While the player waits for more of the stream the recorder waits too, so a stretch may come in parts. */
function record(page: Page, moment: { from: number | null; seconds: number }): Promise<{ parts: Moment[]; reason: string | null }> {
  return page.evaluate(
    async ([wanted, seekMs]) => {
      const { from, seconds } = wanted as { from: number | null; seconds: number };
      const state = (window as unknown as { __loepRecording: InPage }).__loepRecording;
      const { player, recorder } = state;
      const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 40));
      const resume = async (): Promise<void> => {
        if (player.paused && !player.ended) await Promise.race([player.play().catch(() => undefined), new Promise((resolve) => setTimeout(resolve, 1000))]);
      };
      if (from !== null) player.currentTime = from;
      const arrived = performance.now() + (seekMs as number);
      while (player.seeking || player.readyState < 3 || (from !== null && Math.abs(player.currentTime - from) > 5)) {
        if (performance.now() > arrived) return { parts: [], reason: `op ${Math.round(from ?? player.currentTime)}s kwam er binnen ${Math.round((seekMs as number) / 1000)} seconden geen beeld of geluid` };
        await resume();
        await tick();
      }
      const parts: { from: number; to: number; inFile: number }[] = [];
      let opened: { at: number; from: number } | null = null;
      const close = (): void => {
        if (!opened) return;
        if (recorder.state === "recording") recorder.pause();
        parts.push({ from: opened.from, to: player.currentTime, inFile: state.recorded });
        state.recorded += (performance.now() - opened.at) / 1000;
        opened = null;
      };
      const start = player.currentTime;
      const latest = performance.now() + seconds * 1000 + (seekMs as number);
      while (!player.ended && player.currentTime < start + seconds && performance.now() < latest) {
        const plays = !player.paused && !player.seeking && player.readyState >= 3;
        if (plays && !opened) {
          if (recorder.state === "inactive") recorder.start(1000);
          else recorder.resume();
          opened = { at: performance.now(), from: player.currentTime };
        } else if (!plays && opened) close();
        if (player.paused) await resume();
        await tick();
      }
      close();
      return { parts, reason: parts.length === 0 ? `op ${Math.round(start)}s stond de speler stil` : null };
    },
    [moment, SEEK_MS] as const,
  );
}

/** Stop recording and put the player back as it was. Runs in the page. Gives the size of the file, which stays in the page until `takeFile` has it. */
function finish(page: Page): Promise<{ bytes: number; contentType: string }> {
  return page.evaluate(async () => {
    const state = (window as unknown as { __loepRecording: InPage }).__loepRecording;
    const { player, recorder, before } = state;
    if (recorder.state !== "inactive") {
      const stopped = new Promise((resolve) => recorder.addEventListener("stop", resolve, { once: true }));
      recorder.stop();
      await stopped;
    }
    for (const track of before.hiddenTracks) track.mode = "disabled";
    player.loop = before.loop;
    player.muted = before.muted;
    if (before.paused) player.pause();
    if (Number.isFinite(player.duration)) player.currentTime = before.currentTime;
    state.file = new Blob(state.parts, { type: recorder.mimeType });
    return { bytes: state.file.size, contentType: recorder.mimeType.split(";")[0]! };
  });
}

async function takeFile(page: Page, bytes: number, to: string): Promise<void> {
  const file = await open(to, "w");
  try {
    for (let at = 0; at < bytes; at += SLICE_BYTES) {
      const slice = await page.evaluate(
        ([from, until]) =>
          new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve((reader.result as string).split(",")[1] ?? "");
            reader.onerror = () => reject(reader.error);
            reader.readAsDataURL((window as unknown as { __loepRecording: InPage }).__loepRecording.file!.slice(from, until));
          }),
        [at, Math.min(bytes, at + SLICE_BYTES)] as const,
      );
      await file.write(Buffer.from(slice, "base64"));
    }
  } finally {
    await file.close();
  }
}

/** The player as it stands on the page now, with what lies over the picture. Null when it is not in view. */
async function pictureOnPage(page: Page, path: string[], to: string): Promise<{ atSeconds: number; path: string } | null> {
  const box = await page.evaluate((chain) => {
    const player = (window as unknown as { __loep: { resolve: (chain: string[]) => HTMLMediaElement | null } }).__loep.resolve(chain);
    const rect = player?.getBoundingClientRect();
    return player && rect && rect.width > 0 && rect.height > 0 ? { at: player.currentTime, x: rect.x + window.scrollX, y: rect.y + window.scrollY, width: rect.width, height: rect.height } : null;
  }, path);
  if (!box) return null;
  const { at, ...clip } = box;
  await writeFile(to, await page.screenshot({ clip, fullPage: true, timeout: 5000 }));
  return { atSeconds: Math.round(at * 10) / 10, path: to };
}

/**
 * Play the audio or video element at `path` and record it to `to`. `page` is the page, or an embedded frame as a page.
 * `pictureAt` names the file for a picture of the player. The player is started when it stands still, without
 * sound, and is put back as it was. When the browser or the player refuses, the reason says so.
 */
export async function recordMedia(page: Page, path: string[], to: string, pictureAt: (index: number) => string): Promise<Recorded> {
  const recorded = await withinTime(RECORDING_LIMIT_MS, async (): Promise<Recorded> => {
    const started = Date.now();
    const ready = await prepare(page, path);
    if (!ready.ok) return ready;
    const recording: Recording = { filmSeconds: ready.filmSeconds === null ? null : round(ready.filmSeconds), whole: false, moments: [], onPage: [], missedNl: [] };
    const wanted = momentsOf(ready.filmSeconds);
    for (const [index, moment] of wanted.entries()) {
      if (Date.now() - started > LAST_BEGIN_MS) {
        recording.missedNl.push(`${wanted.length - index} van de ${wanted.length} momenten niet opgenomen: de speler was te traag`);
        break;
      }
      const picture = new Promise((resolve) => setTimeout(resolve, (moment.seconds * 1000) / 2)).then(() => pictureOnPage(page, path, pictureAt(index + 1))).catch((error: Error) => error);
      const { parts, reason } = await record(page, moment);
      recording.moments.push(...parts.map((part) => ({ from: round(part.from), to: round(part.to), inFile: round(part.inFile) })));
      if (reason) recording.missedNl.push(reason);
      else {
        const taken = await picture;
        if (taken instanceof Error) recording.missedNl.push(`geen afbeelding van de speler op ${Math.round(parts[0]!.from)}s: ${taken.message.split("\n")[0]}`);
        else if (taken) recording.onPage.push(taken);
      }
    }
    recording.whole = wanted.length === 1 && wanted[0]!.from !== null && recording.moments.length > 0 && (recording.moments.at(-1)?.to ?? 0) >= (recording.filmSeconds ?? 0) - 1;
    // Read while the text tracks are still on: their lines are then there.
    const facts = await elementFactsIn(page, path);
    const { bytes, contentType } = await finish(page);
    if (!facts) return { ok: false, reason: "het element verdween van de pagina tijdens het afspelen" };
    if (recording.moments.length === 0 || bytes === 0) return { ok: false, reason: recording.missedNl[0] ?? "de browser gaf geen beeld of geluid vrij" };
    await takeFile(page, bytes, to);
    return { ok: true, recording, facts, bytes, contentType };
  });
  // Out of time: the player may still be playing.
  if (!recorded.ok) await withinTime(3000, () => finish(page));
  await page.evaluate(() => delete (window as unknown as { __loepRecording?: unknown }).__loepRecording).catch(() => undefined);
  return recorded.ok ? recorded.value : { ok: false, reason: `de speler was niet op te nemen: ${recorded.reason}` };
}
