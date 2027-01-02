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
import type { Page, Route } from "playwright";
import { withWritesHeld } from "../browser/session.ts";
import { SubtitleWatch } from "./fetched-subtitles.ts";
import { DRAWN_SUBTITLES, elementFactsIn, type ElementFacts } from "./listen-media.ts";
import { withinTime } from "./limit.ts";

/** A film up to this length is recorded whole. */
export const WHOLE_SECONDS = 45;
/** Of a longer film, this many moments of this length. */
export const MOMENTS = 5;
export const MOMENT_SECONDS = 9;
/** What is recorded of a film: whole up to a length, and moments of a longer one. */
export const SAMPLING = { wholeSeconds: WHOLE_SECONDS, moments: MOMENTS, momentSeconds: MOMENT_SECONDS };
/** How long a player gets to start, and to go on after a jump. */
const START_MS = 12_000;
/** How long a press on play may take to give the player its film: it first asks its service for it. */
const PRESS_MS = 6000;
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
  /** The length of the film. */
  filmSeconds: number;
  /** Whether the whole film was recorded. */
  whole: boolean;
  moments: Moment[];
  /** Pictures of the player as it stood on the page meanwhile: with what the player draws over the picture, such as subtitles. */
  onPage: { atSeconds: number; path: string }[];
  /** What was asked for and did not come, with the reason. As long as this names something the film was not measured the way it should be. */
  missedNl: string[];
  /** What else went wrong and leaves the measurement whole, such as a picture of the player that did not come. */
  notesNl: string[];
}

export type Recorded = { ok: true; recording: Recording; facts: ElementFacts; bytes: number; contentType: string } | { ok: false; reason: string };

/** The moments to record of a film: all of it when it is short, else evenly spread from the first second to just before the end. */
export function momentsOf(filmSeconds: number, sampling = SAMPLING): { from: number; seconds: number }[] {
  if (filmSeconds <= sampling.wholeSeconds) return [{ from: 0, seconds: filmSeconds }];
  // A stream that reaches its end stops the recorder: the last moment ends a second before it.
  const last = filmSeconds - sampling.momentSeconds - 1;
  return Array.from({ length: sampling.moments }, (_, index) => ({ from: Math.round((last * index) / (sampling.moments - 1)), seconds: sampling.momentSeconds }));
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
  before: { muted: boolean; paused: boolean; loop: boolean; playbackRate: number; currentTime: number; hiddenTracks: TextTrack[] };
  /** What the player plays. A player that goes on with something else (an advertisement and then the film) changes one of these. */
  source: { address: string; object: MediaProvider | null; duration: number };
  recorder: MediaRecorder;
  parts: Blob[];
  recorded: number;
  /** Text the player drew over the picture where subtitles go, with the times in the film. */
  drawn: { from: number; to: number; text: string }[];
  /** Set by `finish`: a moment still running then stops. */
  over: boolean;
  file?: Blob;
}

/** The whole name of a button that plays this film. "Speel de quiz" and "Start aanvraag" start something else, and a bare "Start" says too little. */
const FILM = "(?:(?:de|deze|het|dit|the|this) )?(?:video|film|filmpje|movie|audio|podcast|fragment|geluidsfragment)";
export const PLAY_NAME = new RegExp(`^\\W*(?:${FILM} (?:afspelen|starten|beluisteren|play)|(?:afspelen|play)(?: ${FILM})?|(?:speel|start|beluister|luister naar) ${FILM}(?: af)?|speel af)\\W*(?:\\(\\w\\)\\W*)?$`, "i");

/** Start the player and make the recorder ready. Runs in the page. Nothing is heard: the sound is recorded all the same. */
function prepare(page: Page, path: string[]): Promise<{ ok: true; filmSeconds: number } | { ok: false; reason: string }> {
  return page.evaluate(
    async ([chain, startMs, pressMs, bits, playName]) => {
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
      const before: InPage["before"] = { muted: player.muted, paused: player.paused, loop: player.loop, playbackRate: player.playbackRate, currentTime: player.currentTime, hiddenTracks: [] };
      let encrypted = false;
      const giveUp = (reason: string): { ok: false; reason: string } => {
        if (before.paused) player.pause();
        player.loop = before.loop;
        player.muted = before.muted;
        player.playbackRate = before.playbackRate;
        if (player.currentTime !== before.currentTime && Number.isFinite(player.duration)) player.currentTime = before.currentTime;
        return { ok: false, reason };
      };
      player.addEventListener("encrypted", () => (encrypted = true), { once: true });
      player.muted = true;
      const fed = (): boolean => player.srcObject !== null || player.currentSrc !== "" || player.hasAttribute("src");
      // A player often gives its element a source only once somebody presses play. Asking an element without a source to
      // play would make a click on it pause again, so it is clicked: on the picture, and then on the buttons to play near it.
      if (!fed()) {
        // A shadow root is a step of its own on the way up: a button that stands straight in it is seen from there only.
        const above = (node: Node): Element | ShadowRoot | null => (node instanceof ShadowRoot ? node.host : node.parentNode instanceof Element || node.parentNode instanceof ShadowRoot ? node.parentNode : null);
        const inside = (element: Element, selector: string): boolean => {
          for (let around: Element | ShadowRoot | null = element; around; around = above(around)) if (around instanceof Element && around.matches(selector)) return true;
          return false;
        };
        const isPlay = new RegExp(playName as string, "i");
        // A click in a link goes somewhere, and one in a form may send it: neither is a way to start a film.
        const pressable = (button: HTMLElement): boolean => {
          const box = button.getBoundingClientRect();
          return !inside(button, "a[href],area,form,summary,[role=link],[inert]") && box.width > 0 && box.height > 0 && getComputedStyle(button).visibility === "visible" && !button.matches(":disabled,[aria-disabled=true]") && !(button as HTMLButtonElement).form;
        };
        const nameOf = (button: HTMLElement): string => (button.getAttribute("aria-label") || button.textContent?.trim() || button.title || "").replace(/\s+/g, " ").trim();
        const buttons: HTMLElement[] = [];
        for (let around = above(player); around && buttons.length === 0; around = above(around)) {
          // Where another player stands as well, a button may be of that one.
          if ([...around.querySelectorAll("video,audio")].some((other) => other !== player)) break;
          buttons.push(...[...around.querySelectorAll<HTMLElement>("button,[role=button]")].filter((button) => isPlay.test(nameOf(button)) && pressable(button)));
          if (around instanceof Element && around.matches("main,[role=main],article,section,form,body")) break;
        }
        const address = location.href;
        for (const target of [...(pressable(player) ? [player as HTMLElement] : []), ...buttons.slice(0, 2)]) {
          // The press before this one may have made it a button to pause.
          if (target !== player && !(isPlay.test(nameOf(target)) && pressable(target))) continue;
          target.click();
          if (await until(() => fed() || location.href !== address, pressMs as number)) break;
        }
        if (location.href !== address) return giveUp("de druk op afspelen bracht de pagina op een ander adres");
        if (!fed()) return giveUp("de speler gaf het element geen beeld of geluid, ook niet na een druk op afspelen");
      }
      // Loading may have set the sound again.
      player.muted = true;
      player.loop = false;
      player.playbackRate = 1;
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
      if (!(await until(() => Number.isFinite(player.duration), 2000))) return giveUp("de stream noemt geen lengte, zoals een live-uitzending: een opname van nu zegt niets over het geheel");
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
      const state: InPage = { player, before, source: { address: player.currentSrc, object: player.srcObject, duration: player.duration }, recorder, parts: [], drawn: [], recorded: 0, over: false };
      recorder.addEventListener("dataavailable", (event) => void state.parts.push(event.data));
      shared.__loepRecording = state;
      return { ok: true as const, filmSeconds: player.duration };
    },
    [path, START_MS, PRESS_MS, VIDEO_BITS_PER_SECOND, PLAY_NAME.source] as const,
  );
}

/** What a player calls the part in which it draws its subtitles. */
const DRAWN_IN = ["caption", "subtitle", "ondertitel", "text-track"].flatMap((name) => [`[class*="${name}" i]`, `[id*="${name}" i]`]).join(",");
/** How often the text over the picture is read. */
const DRAWN_EVERY_MS = 250;

/**
 * Record one moment. Runs in the page. While the player waits for more of the stream the recorder waits too, so a stretch may
 * come in parts. `ended` says that nothing can be recorded after this: the player went on with something else, or the browser
 * stopped the recording by itself, as it does when the picture or sound comes from another source.
 */
function record(page: Page, moment: { from: number; seconds: number }): Promise<{ parts: Moment[]; reason: string | null; ended: boolean }> {
  return page.evaluate(
    async ([wanted, seekMs, drawnIn, drawnEveryMs]) => {
      const { from, seconds } = wanted as { from: number; seconds: number };
      const state = (window as unknown as { __loepRecording: InPage }).__loepRecording;
      const { player, recorder, source } = state;
      const clock = (value: number): string => `${Math.floor(value / 60)}:${String(Math.floor(value % 60)).padStart(2, "0")}`;
      const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 40));
      const resume = async (): Promise<void> => {
        if (player.paused && !player.ended) await Promise.race([player.play().catch(() => undefined), new Promise((resolve) => setTimeout(resolve, 1000))]);
      };
      // The length of a stream shifts a little while it loads; another film differs more.
      // Just after it got another source it has no length, while `currentSrc` may still name the one before.
      const same = (): boolean => player.isConnected && player.currentSrc === source.address && player.srcObject === source.object && Math.abs(player.duration - source.duration) <= Math.max(1, source.duration * 0.05);
      const elseNl = "de speler ging verder met iets anders, bijvoorbeeld van reclame naar de video of andersom: wat daarna kwam is niet gemeten";
      if (!same()) return { parts: [], reason: elseNl, ended: true };
      player.currentTime = from;
      const arrived = performance.now() + (seekMs as number);
      while (player.seeking || player.readyState < 3 || Math.abs(player.currentTime - from) > 5) {
        if (!same()) return { parts: [], reason: elseNl, ended: true };
        if (state.over || performance.now() > arrived) return { parts: [], reason: `op ${clock(from)} kwam er binnen ${Math.round((seekMs as number) / 1000)} seconden geen beeld of geluid`, ended: false };
        await resume();
        await tick();
      }
      const parts: { from: number; to: number; inFile: number }[] = [];
      let opened: { at: number; from: number } | null = null;
      let last = { at: performance.now(), time: player.currentTime };
      let skipped = 0;
      const recordedBefore = state.recorded;
      // The film and the clock go equally fast. A player that jumps by itself, or plays faster, leaves out what it passes.
      const advance = (): void => {
        if (!opened) return;
        const now = { at: performance.now(), time: player.currentTime };
        const ahead = now.time - opened.from - (now.at - opened.at) / 1000;
        if (Math.abs(ahead) > 0.5) {
          if (last.time > opened.from) parts.push({ from: opened.from, to: last.time, inFile: state.recorded });
          state.recorded += (now.at - opened.at) / 1000;
          skipped += Math.max(0, ahead);
          opened = { at: now.at, from: now.time };
        }
        last = now;
      };
      const close = (): void => {
        if (!opened) return;
        // During a jump the time is already that of where it goes, which was not recorded.
        if (same() && !player.seeking && (recorder.state === "recording" || player.ended)) advance();
        if (recorder.state === "recording") recorder.pause();
        if (last.time > opened.from) parts.push({ from: opened.from, to: last.time, inFile: state.recorded });
        state.recorded += Math.max(0, last.at - opened.at) / 1000;
        opened = null;
      };
      // A player that draws its subtitles itself gives the element no text track: they are read from the page as a visitor sees them.
      const drawnText = (): string => {
        const picture = player.getBoundingClientRect();
        const found: HTMLElement[] = [];
        for (let around: Node | null = player.parentNode; around && found.length === 0; around = around instanceof ShadowRoot ? around.host : around.parentNode) {
          if (!(around instanceof Element || around instanceof ShadowRoot)) break;
          // Where another player stands as well, the text may be of that one.
          if ([...around.querySelectorAll("video,audio")].some((other) => other !== player)) break;
          for (const part of around.querySelectorAll<HTMLElement>(drawnIn as string)) {
            // Not a button or menu for subtitles, and not the player as a whole.
            if (found.some((outer) => outer.contains(part)) || part.contains(player) || part.closest("button,[role=button],[role^=menu],[role=dialog],select") || part.querySelector("button,[role=button],[role^=menu],input,select")) continue;
            const box = part.getBoundingClientRect();
            const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
            if (box.width === 0 || box.height === 0 || x < picture.left || x > picture.right || y < picture.top || y > picture.bottom || !part.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
            if (part.innerText.trim() !== "") found.push(part);
          }
        }
        return found.map((part) => part.innerText).join(" ").replace(/\s+/g, " ").trim();
      };
      let looked = -Infinity;
      let line: InPage["drawn"][number] | null = null;
      const look = (): void => {
        if (performance.now() - looked < (drawnEveryMs as number)) return;
        looked = performance.now();
        const text = drawnText();
        const at = player.currentTime;
        if (line && at >= line.from) line.to = Math.max(line.to, at);
        if (text === (line?.text ?? "")) return;
        line = text === "" ? null : { from: at, to: at, text };
        if (line) state.drawn.push(line);
      };
      const start = player.currentTime;
      const latest = performance.now() + seconds * 1000 + (seekMs as number);
      let ended = false;
      while (!state.over && !player.ended && player.currentTime < start + seconds && performance.now() < latest) {
        if (!same() || (opened && recorder.state !== "recording")) {
          ended = true;
          // At the end of a film the recorder may stop a moment before the player says that it is at its end.
          if (same() && source.duration - player.currentTime <= 1) {
            advance();
            close();
            for (const until = performance.now() + 3000; same() && !player.ended && performance.now() < until; ) await tick();
          }
          break;
        }
        if (player.playbackRate !== 1) player.playbackRate = 1;
        const plays = !player.paused && !player.seeking && player.readyState >= 3;
        if (plays && !opened) {
          // Once stopped it cannot go on: starting it again would write a second file after the first.
          if (recorder.state === "inactive" && state.recorded > 0) {
            ended = true;
            break;
          }
          if (recorder.state === "inactive") recorder.start(1000);
          else recorder.resume();
          opened = { at: performance.now(), from: player.currentTime };
          // It stood still and went on further along.
          if (state.recorded > recordedBefore && opened.from - last.time > 0.5) skipped += opened.from - last.time;
        } else if (!plays && opened) close();
        advance();
        if (opened) look();
        if (player.paused) await resume();
        await tick();
      }
      const atEnd = player.ended && same();
      close();
      // It stood still, or was on its way, when it was last seen, and is at its end now: it jumped there.
      if (atEnd && !ended && player.currentTime - last.time > 0.5) {
        skipped += player.currentTime - last.time;
        last = { at: performance.now(), time: player.currentTime };
      }
      // What ended may have been an advertisement: then the player goes on by itself.
      if (atEnd) for (const until = performance.now() + 3000; same() && player.ended && performance.now() < until; ) await tick();
      if (!same()) return { parts, reason: elseNl, ended: true };
      if (ended && !(atEnd && source.duration - last.time <= 1)) return { parts, reason: `op ${clock(last.time)} brak de browser het opnemen af`, ended };
      if (parts.length === 0) return { parts, reason: `op ${clock(start)} stond de speler stil`, ended };
      const missing = Math.min(start + seconds, source.duration) - last.time;
      const reasons = [
        // A jump to somewhere in a long film may land a little further on; a film that is recorded from its beginning misses that beginning.
        ...(from === 0 && start > 1 ? [`de eerste ${Math.round(start)} seconden: de speler begon verderop`] : []),
        ...(skipped > 0 ? [`${Math.max(1, Math.round(skipped))} seconden vanaf ${clock(start)}: de speler sprong vooruit of speelde versneld`] : []),
        ...(missing > 1 ? [`${Math.round(missing)} seconden vanaf ${clock(last.time)}: de speler bleef steken`] : []),
      ];
      return { parts, reason: reasons.join("; ") || null, ended };
    },
    [moment, SEEK_MS, DRAWN_IN, DRAWN_EVERY_MS] as const,
  );
}

/** Stop recording and put the player back as it was. Runs in the page. Gives the size of the file, which stays in the page until `takeFile` has it. */
function finish(page: Page): Promise<{ bytes: number; contentType: string }> {
  return page.evaluate(async () => {
    const state = (window as unknown as { __loepRecording: InPage }).__loepRecording;
    const { player, recorder, before, source } = state;
    state.over = true;
    if (recorder.state !== "inactive") {
      const stopped = new Promise((resolve) => recorder.addEventListener("stop", resolve, { once: true }));
      recorder.stop();
      await Promise.race([stopped, new Promise((resolve) => setTimeout(resolve, 2000))]);
    }
    for (const track of before.hiddenTracks) track.mode = "disabled";
    player.loop = before.loop;
    player.muted = before.muted;
    player.playbackRate = before.playbackRate;
    if (before.paused) player.pause();
    if (player.currentSrc === source.address && Number.isFinite(player.duration)) player.currentTime = before.currentTime;
    // What played by itself goes on: recorded to its end it would stand still, and a check of 2.2.2 after this would find nothing moving.
    if (!before.paused) void player.play().catch(() => undefined);
    state.file = new Blob(state.parts, { type: recorder.mimeType });
    return { bytes: state.file.size, contentType: recorder.mimeType.split(";")[0]! };
  });
}

/** The facts of the element with the subtitles it has no track for: what the player fetched, or else what it drew. */
async function withOwnSubtitles(page: Page, facts: ElementFacts, watch: SubtitleWatch): Promise<ElementFacts> {
  const tracks = [...facts.tracks, ...(await watch.tracks("", new Set(facts.tracks.flatMap((track) => (track.src === null ? [] : [track.src])))))];
  // Of these the lines are known, or stand in a file of the page.
  if (tracks.some((track) => (track.kind === "captions" || track.kind === "subtitles") && ((track.cues ?? []).length > 0 || facts.tracks.includes(track) && track.src !== null))) return { ...facts, tracks };
  const drawn = await page.evaluate(() => (window as unknown as { __loepRecording: InPage }).__loepRecording.drawn);
  const cues = drawn.map((line) => ({ from: round(line.from), to: round(line.to), text: line.text }));
  return { ...facts, tracks: [...tracks, ...(cues.length > 0 ? [{ kind: DRAWN_SUBTITLES, language: "", label: "", src: null, cues }] : [])] };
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
 * sound, and is put back as it was. When the browser or the player refuses, the reason says so. Meanwhile the page sends
 * nothing and goes nowhere: a press on play is there to start a film.
 */
export async function recordMedia(page: Page, path: string[], to: string, pictureAt: (index: number) => string, sampling = SAMPLING): Promise<Recorded> {
  const context = page.context();
  const stay = (route: Route): Promise<void> => {
    const request = route.request();
    if (!request.isNavigationRequest()) return route.fallback();
    let within = false;
    try {
      within = request.frame().parentFrame() !== null && request.frame() !== page.mainFrame();
    } catch {
      // A window that is only just opening has no frame yet.
    }
    return within ? route.fallback() : route.fulfill({ status: 204, body: "" });
  };
  return withWritesHeld(context, async (_held, refused) => {
    await context.route("**/*", stay);
    const watch = new SubtitleWatch(context, page.mainFrame());
    try {
      const recorded = await recordHeld(page, path, to, pictureAt, sampling, watch);
      // What loep held back itself may be why the player stayed still: then the reason names it.
      return recorded.ok || refused().length === 0 ? recorded : { ok: false, reason: `${recorded.reason}; ondertussen hield loep tegen: ${refused().slice(0, 3).join(", ")}${refused().length > 3 ? ` en ${refused().length - 3} andere` : ""}` };
    } finally {
      watch.stop();
      await context.unroute("**/*", stay).catch(() => undefined);
    }
  }, { playerReads: true });
}

async function recordHeld(page: Page, path: string[], to: string, pictureAt: (index: number) => string, sampling: typeof SAMPLING, watch: SubtitleWatch): Promise<Recorded> {
  const recorded = await withinTime(RECORDING_LIMIT_MS, async (): Promise<Recorded> => {
    const started = Date.now();
    const ready = await prepare(page, path);
    if (!ready.ok) return ready;
    const recording: Recording = { filmSeconds: round(ready.filmSeconds), whole: false, moments: [], onPage: [], missedNl: [], notesNl: [] };
    const wanted = momentsOf(ready.filmSeconds, sampling);
    const missed = (from: number, reason: string): void => void (from < wanted.length && recording.missedNl.push(`${wanted.length - from} van de ${wanted.length} momenten: ${reason}`));
    for (const [index, moment] of wanted.entries()) {
      if (Date.now() - started > LAST_BEGIN_MS) {
        missed(index, "de speler was te traag");
        break;
      }
      let timer: NodeJS.Timeout | undefined;
      const picture = new Promise((resolve) => void (timer = setTimeout(resolve, (moment.seconds * 1000) / 2))).then(() => pictureOnPage(page, path, pictureAt(index + 1))).catch((error: Error) => error);
      const { parts, reason, ended } = await record(page, moment);
      recording.moments.push(...parts.map((part) => ({ from: round(part.from), to: round(part.to), inFile: round(part.inFile) })));
      if (reason) {
        clearTimeout(timer);
        recording.missedNl.push(reason);
      } else {
        const taken = await picture;
        if (taken instanceof Error) recording.notesNl.push(`geen afbeelding van de speler op ${Math.round(parts[0]!.from)}s: ${taken.message.split("\n")[0]}`);
        else if (taken) recording.onPage.push(taken);
      }
      if (ended) {
        missed(index + 1, "na het vorige moment was er niets meer op te nemen");
        break;
      }
    }
    recording.whole = wanted.length === 1 && recording.missedNl.length === 0 && recording.moments.reduce((sum, moment) => sum + moment.to - moment.from, 0) >= recording.filmSeconds - 1;
    if (wanted.length === 1 && !recording.whole && recording.missedNl.length === 0) recording.missedNl.push("een deel van de stream");
    // Read while the text tracks are still on: their lines are then there.
    const seen = await elementFactsIn(page, path);
    const facts = seen && (await withOwnSubtitles(page, seen, watch));
    const { bytes, contentType } = await finish(page);
    if (!facts) return { ok: false, reason: "het element verdween van de pagina tijdens het afspelen" };
    if (recording.moments.length === 0 || bytes === 0) return { ok: false, reason: recording.missedNl[0] ?? "de browser gaf geen beeld of geluid vrij" };
    await takeFile(page, bytes, to);
    return { ok: true, recording, facts, bytes, contentType };
  });
  // Out of time: the player may still be playing.
  if (!recorded.ok) await withinTime(3000, () => finish(page));
  await withinTime(3000, () => page.evaluate(() => delete (window as unknown as { __loepRecording?: unknown }).__loepRecording));
  return recorded.ok ? recorded.value : { ok: false, reason: `de speler was niet op te nemen: ${recorded.reason}` };
}
