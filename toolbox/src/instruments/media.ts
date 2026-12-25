import { charsetOf, decodeText } from "../lib/documents.ts";
import { elementFactsIn, FETCHED_SUBTITLES, type ElementFacts, type PageTrack } from "./listen-media.ts";
import { withinTime } from "./limit.ts";
import { parseWebVtt } from "./methods/listen.ts";
import type { Frame, Page, Response } from "playwright";
import { isNotMeasured, measuredOr, orNotMeasured, type NotMeasured } from "../lib/not-measured.ts";

export interface MediaControl {
  tag: string;
  text: string;
  path: string[];
  /** Why this control is a candidate: its name, an aria-controls that points at the element, or its place in the same block. */
  relation: "naam" | "aria-controls" | "zelfde blok";
  /** What using it did to the element, when it was tried: "pauzeert", "dempt", "zet het volume lager", "start", "geen effect". Null: not tried. */
  effect: string | null;
}

export interface MediaElement {
  /** Address of the frame the element is in; null for the page itself. */
  frame: string | null;
  tag: "audio" | "video";
  path: string[];
  src: string | null;
  /** Whether the element is drawn. An audio element without `controls` never is. */
  visible: boolean;
  attributes: { autoplay: boolean; loop: boolean; controls: boolean; muted: boolean; preload: string | null };
  /** Not paused and not ended at the first reading, after the page had loaded. */
  playingAfterLoad: boolean;
  /** The playing time moved on between the two readings: it really plays in this browser. */
  timeAdvances: boolean | NotMeasured;
  playingAfterSeconds: boolean | NotMeasured;
  secondsBetweenReadings: number;
  currentTime: [number, number];
  muted: boolean;
  volume: number;
  /** Null when the browser does not know (not loaded, or a live stream). */
  durationSeconds: number | null;
  loop: boolean;
  /** Whether the file has sound: true, false, or null when the browser gave no way to tell. Whether that sound is silence is not measured. */
  audioTrack: boolean | null;
  textTracks: { kind: string; language: string; label: string }[];
  /** The browser's own controls are shown: the attribute is set and the element is drawn. */
  ownControls: boolean;
  /** Visible controls on the page that may pause, stop or mute it. */
  pageControls: MediaControl[];
  /**
   * Whether a visitor can pause, stop or mute it: true with own controls or a page control
   * that was seen to work, false when the candidates were tried and none worked or there are
   * none, null when candidates exist that were not tried.
   */
  canBePausedOrMuted: boolean | null;
  error: string | null;
  /** What a video shows and loads for subtitles once it plays; only where the page is thrown away afterwards, for a video that names no subtitles when it loads. */
  whilePlaying?: WhilePlaying;
  /** Where its file and tracks are and the text around it, as listening needs them (`listenFacts`); absent when not read. */
  listen?: ElementFacts;
}

/**
 * Subtitles a player offers only once the video plays (#976): it shows its button then, and
 * fetches the file after that button is used.
 */
export interface WhilePlaying {
  /** The playing time moved on: what is not found was not there. */
  played: boolean;
  /** Controls for subtitles that show while it plays, each with whether it was there before and whether it was used. */
  captionControls: { text: string; path: string[]; shownBefore: boolean; used: boolean }[];
  /** Subtitles the element has or the player fetched by then, with their cues when they could be read. */
  tracks: PageTrack[];
  /** What the element says about its file by then: a player may set it only when it starts. */
  src: string | null;
  /** Why it was not tried, or stopped. */
  reasonNl?: string;
}

export interface MediaReport {
  note: string;
  elements: MediaElement[];
  /** Frames whose media could not be read, by address. */
  framesNotInspected: { address: string; reason: string }[];
}

interface Reading {
  tag: "audio" | "video";
  path: string[];
  src: string | null;
  visible: boolean;
  attributes: MediaElement["attributes"];
  paused: boolean;
  ended: boolean;
  currentTime: number;
  muted: boolean;
  volume: number;
  duration: number | null;
  loop: boolean;
  audioTrack: boolean | null;
  textTracks: MediaElement["textTracks"];
  controls: Omit<MediaControl, "effect">[];
  error: string | null;
}

const WAIT_MS = 3000;
const MAX_CONTROLS_TRIED = 6;
const NOTE = "Elk audio- en video-element, ook in ingesloten vensters: gelezen na het laden en nog eens na drie seconden. Of het in deze browser speelt hangt ook van de browser af; de kenmerken in de code (autoplay, loop, controls, muted) en van het bestand (duur, geluidsspoor) niet. Of het geluidsspoor stil is, is niet gemeten.";

/** Read every audio and video element of one frame. Runs in the page; only reads. */
function readFrame(frame: Frame, only: string[] | null): Promise<Reading[]> {
  return frame.evaluate((wanted) => {
    type Library = {
      deepQueryAll: (selector: string) => HTMLElement[];
      isVisible: (element: Element) => boolean;
      hoverTargets: () => { ref: number; tag: string; text: string; ariaLabel: string | null; path: string[] }[];
      describe: (element: Element) => { path: string[] };
      registry: HTMLElement[];
    };
    const library = (window as unknown as { __loep: Library }).__loep;
    const NAMES = /pauz|pause|stop|demp|mute|geluid|sound|volume|afspelen|speel|play|audio|muziek|music/i;
    const media = library.deepQueryAll("audio,video") as HTMLMediaElement[];
    const controls = media.length > 0 ? library.hoverTargets().map((described) => ({ described, element: library.registry[described.ref]! })) : [];
    // The block an element sits in: a few levels up, as far as a player and its buttons are usually apart.
    const block = (element: Element): Element => {
      let current: Element = element;
      // A whole region of the page is not a block: everything on the page would be "near".
      for (let level = 0; level < 3 && current.parentElement && !current.parentElement.matches("body,main,[role=main],header,footer"); level++) current = current.parentElement;
      return current;
    };
    return media
      .map((element) => {
        const path = library.describe(element).path;
        const around = block(element);
        const extra = element as HTMLMediaElement & { webkitAudioDecodedByteCount?: number; mozHasAudio?: boolean; audioTracks?: { length: number } };
        // An audio element that has loaded is sound. For a video the browser has to say so.
        const audioTrack =
          element.localName === "audio"
            ? element.readyState >= 1 ? true : null
            : extra.audioTracks !== undefined ? extra.audioTracks.length > 0
            : typeof extra.mozHasAudio === "boolean" ? extra.mozHasAudio
            : typeof extra.webkitAudioDecodedByteCount === "number" && element.readyState >= 2 && element.currentTime > 0 ? extra.webkitAudioDecodedByteCount > 0
            : null;
        return {
          tag: element.localName as "audio" | "video",
          path,
          src: element.currentSrc || element.getAttribute("src") || element.querySelector("source")?.getAttribute("src") || null,
          visible: library.isVisible(element),
          attributes: { autoplay: element.hasAttribute("autoplay"), loop: element.hasAttribute("loop"), controls: element.hasAttribute("controls"), muted: element.hasAttribute("muted"), preload: element.getAttribute("preload") },
          paused: element.paused,
          ended: element.ended,
          currentTime: Math.round(element.currentTime * 100) / 100,
          muted: element.muted,
          volume: element.volume,
          duration: Number.isFinite(element.duration) ? Math.round(element.duration * 100) / 100 : null,
          loop: element.loop,
          audioTrack,
          textTracks: [...element.textTracks].map((track) => ({ kind: track.kind, language: track.language, label: track.label })),
          controls: controls
            // A link goes somewhere, a region that holds the element is not a control of it: neither stops a sound.
            .filter(({ described, element: control }) => control !== element && !element.contains(control) && !control.contains(element) && described.tag !== "a" && !(control.getAttribute("tabindex") === "-1" && !control.matches("button,input,select,[role=button],[role=switch],[role=checkbox]")))
            .map(({ described, element: control }) => {
              const pointsAt = element.id !== "" && (control.getAttribute("aria-controls") ?? "").split(/\s+/).includes(element.id);
              const named = NAMES.test(`${described.text.slice(0, 60)} ${described.ariaLabel ?? ""} ${control.getAttribute("title") ?? ""}`);
              const relation = pointsAt ? "aria-controls" : named ? "naam" : around.contains(control) ? "zelfde blok" : null;
              return relation ? { tag: described.tag, text: (described.text || described.ariaLabel || "").slice(0, 60), path: described.path, relation: relation as "naam" | "aria-controls" | "zelfde blok" } : null;
            })
            .filter((control) => control !== null),
          error: element.error ? `fout ${element.error.code}${element.error.message ? `: ${element.error.message.slice(0, 80)}` : ""}` : null,
        };
      })
      .filter((reading) => wanted === null || reading.path.join(" >>> ") === wanted.join(" >>> "));
  }, only);
}

interface Quick {
  paused: boolean;
  muted: boolean;
  volume: number;
}

/** The state of the element now; null when it is gone or does not answer, which each caller says. */
const quick = (frame: Frame, path: string[]): Promise<Quick | null> =>
  frame
    .evaluate((chain) => {
      const element = (window as unknown as { __loep: { resolve: (chain: string[]) => HTMLMediaElement | null } }).__loep.resolve(chain);
      return element ? { paused: element.paused, muted: element.muted, volume: element.volume } : null;
    }, path)
    .catch(() => null); // empty: the effect of a control then reads "niet meer te lezen"

/**
 * Which of these controls send a form or stand in a form next to the media element: using those would
 * send something to the site. A form around the element itself, as some systems put around the whole page, does not count.
 */
const controlsOfForm = (frame: Frame, media: string[], controls: string[][]): Promise<boolean[]> =>
  frame
    .evaluate(
      ([chain, paths]) => {
        const library = (window as unknown as { __loep: { resolve: (chain: string[]) => HTMLElement | null } }).__loep;
        const element = library.resolve(chain as string[]);
        return (paths as string[][]).map((path) => {
          const control = library.resolve(path);
          if (!control) return false;
          const button = control.closest("button");
          if ((button?.form && button.type !== "button") || control.matches("input[type=submit],input[type=image],input[type=reset]")) return true;
          const form = control.closest("form");
          return form !== null && !form.contains(element);
        });
      },
      [media, controls] as const,
    )
    .catch(() => controls.map(() => true));

/**
 * Use each candidate control once and see what it does to the element. This changes the page,
 * so it is only done where the page is thrown away afterwards.
 */
async function tryControls(frame: Frame, element: Reading): Promise<MediaControl[]> {
  const tried: MediaControl[] = [];
  // A browser may hold back sound that starts by itself until the visitor has done something. A pause
  // button can only be seen to work on something that plays, so the element is started here first.
  if (element.controls.length > 0 && element.paused) {
    await frame.page().mouse.click(1, 1).catch(() => undefined);
    // play() answers when the file has come: one that never comes must not hold up the rest.
    const start = frame.evaluate((chain) => (window as unknown as { __loep: { resolve: (chain: string[]) => HTMLMediaElement | null } }).__loep.resolve(chain)?.play().catch(() => undefined), element.path).catch(() => undefined);
    await Promise.race([start, frame.page().waitForTimeout(1000)]);
    await frame.page().waitForTimeout(300);
  }
  const ofForm = await controlsOfForm(frame, element.path, element.controls.map((control) => control.path));
  const address = addressOf(frame);
  for (const [index, control] of element.controls.entries()) {
    if (tried.length >= MAX_CONTROLS_TRIED || ofForm[index] || addressOf(frame) !== address) {
      tried.push({ ...control, effect: null });
      continue;
    }
    const before = await quick(frame, element.path);
    const handle = (await frame.evaluateHandle((chain) => (window as unknown as { __loep: { resolve: (chain: string[]) => HTMLElement | null } }).__loep.resolve(chain), control.path)).asElement();
    const clicked = handle ? await handle.click({ timeout: 1500 }).then(() => true, () => false) : false;
    await frame.page().waitForTimeout(400);
    const after = await quick(frame, element.path);
    let effect = "geen effect";
    if (!clicked) effect = "niet aan te klikken";
    else if (!before || !after) effect = "het element is daarna niet meer te lezen";
    else if (!before.paused && after.paused) effect = "pauzeert";
    else if ((!before.muted && after.muted) || (before.volume > 0 && after.volume === 0)) effect = "dempt";
    else if (after.volume < before.volume) effect = "zet het volume lager";
    else if (before.paused && !after.paused) effect = "start";
    tried.push({ ...control, effect });
  }
  return tried;
}

const CAPTION_CONTROL = /ondertitel|caption|subtitle|untertitel|sous-titre|^\s*cc\s*$/i;
/** The name of a button that starts a video; "Start aanvraag" or "Speel de quiz" starts something else. */
const START_CONTROL = /^\s*(?:(?:de\s+)?(?:video|film|filmpje|movie)\s+(?:afspelen|starten|play)\b|(?:afspelen|play)\b|(?:speel|start)(?:en)?(?:\s*$|\s+(?:af\b|(?:de\s+|the\s+)?(?:video|film|filmpje|movie|playback|afspelen)\b)))/i;
/** In a menu that a button for subtitles opens: the choice that turns them on. A short word only counts as the whole name. */
const CAPTION_CHOICE = /nederlands|dutch|engels|english|^\s*(nl|en|aan|on)\s*$/i;
const TURNS_OFF = /\b(uit|off|geen|none|disable|verberg|hide)\b/i;
const SUBTITLE_FILE = /\.(srt|vtt)$/i;
const SUBTITLE_TYPE = /text\/vtt|subrip/i;
/** How long all videos of a page together may take: the rest of the measurement of media has to fit as well. */
const PLAYING_BUDGET_MS = 25_000;
/** How long a video that ran out of time gets to end its last step and to be put back as it was. */
const PLAYING_CLEANUP_MS = 5_000;
/** What playing the videos adds to the time the media of a page may take. */
export const PLAYING_LIMIT_MS = PLAYING_BUDGET_MS + PLAYING_CLEANUP_MS;
/** How long a file that the player fetched gets to arrive in full. */
const BODY_LIMIT_MS = 2000;
const START_LIMIT_MS = 4000;

interface ShownControl {
  text: string;
  path: string[];
}

/** How many levels up the block of a player goes at most. */
const PLAYER_LEVELS = 5;

/**
 * The controls that show now in the block of a player, with their names: what stands around the video, up to where
 * another video or the page itself begins. A button of a form is no
 * control of the player.
 */
const shownControls = async (frame: Frame, path: string[]): Promise<ShownControl[]> => {
  const shown = await frame
    .evaluate(
      ([chain, levels]) => {
        const library = (window as unknown as { __loep: { resolve: (chain: string[]) => HTMLElement | null; deepQueryAll: (selector: string) => HTMLElement[]; hoverTargets: (options: { kinds: boolean }) => { ref: number; text: string; ariaLabel: string | null; path: string[] }[]; registry: HTMLElement[] } }).__loep;
        const video = library.resolve(chain as string[]);
        if (!video) return [];
        const above = (node: Element): Element | null => node.parentElement ?? (node.getRootNode() as ShadowRoot).host ?? null;
        const inside = (node: Element, block: Element): boolean => {
          for (let current: Element | null = node; current; current = above(current)) if (current === block) return true;
          return false;
        };
        const others = library.deepQueryAll("video,audio").filter((media) => media !== video);
        let block: Element = video;
        for (let level = 0, next = above(block); level < (levels as number) && next && !next.matches("html,body,main,[role=main]") && !others.some((media) => inside(media, next!)); level++, next = above(next)) block = next;
        // A player alone in its window has the whole window.
        if (window !== window.top && others.length === 0) block = document.documentElement;
        return library
          .hoverTargets({ kinds: false })
          .map((control) => ({ control, element: library.registry[control.ref]! }))
          .filter(({ element }) => element !== video && element.localName !== "a" && inside(element, block))
          .map(({ control, element }) => ({ text: (control.ariaLabel || control.text || element.title || "").replace(/\s+/g, " ").trim().slice(0, 80), path: control.path }));
      },
      [path, PLAYER_LEVELS] as const,
    );
  const ofForm = await controlsOfForm(frame, path, shown.map((control) => control.path));
  return shown.filter((_, index) => !ofForm[index]);
};

async function press(frame: Frame, path: string[]): Promise<boolean> {
  const handle = (await frame.evaluateHandle((chain) => (window as unknown as { __loep: { resolve: (chain: string[]) => HTMLElement | null } }).__loep.resolve(chain), path)).asElement();
  return handle ? handle.click({ timeout: 1500 }).then(() => true, () => false) : false;
}

/** The address without the part after #: that changes without another page. */
const addressOf = (frame: Frame): string => frame.url().split("#")[0]!;
const MOVED_NL = "een knop bij de video opende een andere pagina, dus er is niet verder gekeken";

const timeOf = (frame: Frame, path: string[]): Promise<number | null> => frame.evaluate((chain) => (window as unknown as { __loep: { resolve: (chain: string[]) => HTMLMediaElement | null } }).__loep.resolve(chain)?.currentTime ?? null, path);

/**
 * Play a video and see what it then offers for subtitles: the controls that show, the tracks it
 * has, and the subtitle files the player fetches after its button is used. This changes the page,
 * so it is only done where the page is thrown away afterwards. `stop` ends it before its next step.
 */
async function playForCaptions(frame: Frame, path: string[], stop: { now: boolean; late: boolean }): Promise<WhilePlaying> {
  const page = frame.page();
  const address = addressOf(frame);
  const goOn = (): void => {
    if (stop.now) throw new Error("gestopt");
    if (addressOf(frame) !== address) throw new Error(MOVED_NL);
  };
  const fetched = new Map<string, { afterButton: boolean; cues: Promise<PageTrack["cues"]> }>();
  let buttonUsed = false;
  const onResponse = (response: Response): void => {
    let pathname = "";
    try {
      // A player in another window fetches its own files.
      if (response.frame() !== frame) return;
      pathname = new URL(response.url()).pathname;
    } catch {
      return;
    }
    const type = response.headers()["content-type"] ?? null;
    if (!response.ok() || (!SUBTITLE_FILE.test(pathname) && !SUBTITLE_TYPE.test(type ?? ""))) return;
    const cues = response.body().then((body) => parseWebVtt(decodeText(body, charsetOf(type)).text), () => null); // empty: a track without cues says that they were not read
    fetched.set(response.url(), { afterButton: fetched.get(response.url())?.afterButton || buttonUsed, cues: Promise.race([cues, page.waitForTimeout(BODY_LIMIT_MS).then(() => null, () => null)]) }); // empty: as above, the file did not arrive in time
  };
  // Files that a track of the page names: those of another video are not of this one, and those of this one are read from the element.
  const named = new Set(await frame.evaluate(() => (window as unknown as { __loep: { deepQueryAll: (selector: string) => HTMLElement[] } }).__loep.deepQueryAll("track[src]").map((track) => (track as HTMLTrackElement).src)));
  /** The fetched files that may be subtitles of this video. */
  const subtitleFiles = async (): Promise<{ url: string; afterButton: boolean; cues: PageTrack["cues"] }[]> => {
    const files = await Promise.all([...fetched].map(async ([url, file]) => ({ url, afterButton: file.afterButton, cues: await file.cues })));
    // Thumbnails of the time line come as WebVTT too: a file whose cues are addresses of pictures is no subtitle.
    return files.filter((file) => !named.has(file.url) && !(file.cues?.length && file.cues.every((cue) => /\.(jpe?g|png|webp)(#|\?|$)/i.test(cue.text))));
  };
  page.on("response", onResponse);
  let was: Quick | null = null;
  try {
    const captionsOf = async (): Promise<ShownControl[]> => (await shownControls(frame, path)).filter((control) => CAPTION_CONTROL.test(control.text));
    const key = (control: ShownControl): string => control.path.join(" >>> ");
    const before = new Set((await captionsOf()).map(key));
    const from = (await timeOf(frame, path)) ?? 0;
    was = await quick(frame, path);
    const start = (): Promise<unknown> =>
      frame.evaluate((chain) => {
        const video = (window as unknown as { __loep: { resolve: (chain: string[]) => HTMLMediaElement | null } }).__loep.resolve(chain);
        // Without sound the browser lets it start, and the rest of the film is still ahead.
        if (video) video.muted = true;
        if (video?.ended) video.currentTime = 0;
        return video?.play().catch(() => undefined);
      }, path).catch(() => undefined);
    const advances = async (limitMs: number): Promise<boolean> => {
      for (const until = Date.now() + limitMs; Date.now() < until; ) {
        const now = await timeOf(frame, path);
        if (now !== null && now !== from) return true;
        await page.waitForTimeout(100);
      }
      return false;
    };
    // play() waits for the file; a player that sets its file only on its own button is started with that button.
    await Promise.race([start(), page.waitForTimeout(1000)]);
    let played = await advances(1500);
    if (!played) {
      // play() on a video without a file yet makes it "not paused" while nothing runs: the button of the player would then stop it.
      if (was?.paused !== false) {
        await frame.evaluate((chain) => (window as unknown as { __loep: { resolve: (chain: string[]) => HTMLMediaElement | null } }).__loep.resolve(chain)?.pause(), path);
        await page.waitForTimeout(100);
      }
      const button = (await shownControls(frame, path)).find((control) => START_CONTROL.test(control.text));
      goOn();
      if (button && (await press(frame, button.path))) played = await advances(START_LIMIT_MS);
    }
    goOn();
    // Many players show their bar only while the pointer is over the picture.
    const picture = (await frame.evaluateHandle((chain) => (window as unknown as { __loep: { resolve: (chain: string[]) => HTMLElement | null } }).__loep.resolve(chain), path)).asElement();
    await picture?.hover({ timeout: 1000, force: true }).catch(() => undefined);
    await page.waitForTimeout(500);
    const controls = (await captionsOf()).map((control) => ({ ...control, shownBefore: before.has(key(control)), used: false }));
    const known = async (): Promise<PageTrack[]> => ((await elementFactsIn(frame, path))?.tracks ?? []).filter((track) => (track.kind === "captions" || track.kind === "subtitles") && (track.src !== null || (track.cues ?? []).length > 0));
    let tracks = await known();
    const button = controls.find((control) => !TURNS_OFF.test(control.text));
    if (tracks.length === 0 && button) {
      const seen = new Set((await shownControls(frame, path)).map(key));
      goOn();
      buttonUsed = true;
      button.used = await press(frame, button.path);
      await page.waitForTimeout(800);
      goOn();
      tracks = await known();
      if (button.used && tracks.length === 0 && !(await subtitleFiles()).some((file) => file.afterButton)) {
        // The button opened a menu: take the first language in it.
        const choice = (await shownControls(frame, path)).find((control) => !seen.has(key(control)) && CAPTION_CHOICE.test(control.text) && !TURNS_OFF.test(control.text));
        goOn();
        if (choice && (await press(frame, choice.path))) await page.waitForTimeout(800);
        goOn();
        tracks = await known();
      }
    }
    for (const { url, afterButton, cues } of await subtitleFiles()) {
      if (tracks.some((track) => track.src === url)) continue;
      // Only what came after the button for subtitles was used is known to be subtitles; the rest may be chapters or of another video.
      tracks.push({ kind: afterButton ? "captions" : FETCHED_SUBTITLES, language: "", label: afterButton ? button!.text : "", src: url, cues });
    }
    const src = (await elementFactsIn(frame, path))?.src ?? null;
    return { played, captionControls: controls, tracks, src, ...(played ? {} : { reasonNl: "de video ging in de testbrowser niet spelen" }) };
  } catch (error) {
    // What a page that went away could not answer is not "no controls": the caller notes why it stopped (#180).
    throw addressOf(frame) === address ? error : new Error(MOVED_NL);
  } finally {
    // As it was, for the next video on the page and for the controls that are tried after this.
    // Too late, the controls are already being tried: a pause from here would be taken for theirs.
    if (!stop.late) await frame
      .evaluate(
        ([chain, before]) => {
          const video = (window as unknown as { __loep: { resolve: (chain: string[]) => HTMLMediaElement | null } }).__loep.resolve(chain as string[]);
          if (!video) return;
          if ((before as Quick | null)?.paused !== false) video.pause();
          video.muted = (before as Quick | null)?.muted ?? video.muted;
        },
        [path, was] as const,
      )
      .catch(() => undefined);
    page.off("response", onResponse);
  }
}

/** Every visible video without subtitles of its own, played in turn. */
async function playAll(frames: { frame: Frame; readings: Reading[] }[], budgetMs = PLAYING_BUDGET_MS): Promise<Map<Reading, WhilePlaying>> {
  const seen = new Map<Reading, WhilePlaying>();
  const started = Date.now();
  for (const { frame, readings } of frames) {
    for (const reading of readings) {
      if (reading.tag !== "video" || !reading.visible || reading.textTracks.some((track) => track.kind === "captions" || track.kind === "subtitles")) continue;
      const left = budgetMs - (Date.now() - started);
      const stop = { now: false, late: false };
      let work: Promise<WhilePlaying> | null = null;
      const played = left > 0 ? await withinTime(left, () => (work = playForCaptions(frame, reading.path, stop))) : { ok: false as const, reason: "de tijd voor het afspelen van de video's op deze pagina was op" };
      if (work && !played.ok) {
        stop.now = true;
        await withinTime(PLAYING_CLEANUP_MS, () => work!);
        stop.late = true;
      }
      seen.set(reading, played.ok ? played.value : { played: false, captionControls: [], tracks: [], src: null, reasonNl: played.reason });
    }
  }
  return seen;
}

const STOPS = new Set(["pauzeert", "dempt", "zet het volume lager"]);

/** How long one frame may take to answer. A frame that never does, such as a player whose requests are held back, is left out of the report. */
const FRAME_LIMIT_MS = 15_000;

async function readFrameWithin(frame: Frame, target: string[] | null): Promise<Reading[]> {
  const read = await withinTime(FRAME_LIMIT_MS, () => readFrame(frame, target));
  if (!read.ok) throw new Error(read.reason);
  return read.value;
}

/** What listening to the element needs, or nothing when it could not be read in time. */
async function listenFactsOf(frame: Frame, path: string[]): Promise<{ listen?: ElementFacts }> {
  const read = await withinTime(FRAME_LIMIT_MS, () => elementFactsIn(frame, path));
  return read.ok && read.value ? { listen: read.value } : {};
}

/**
 * Every audio and video element on the page as it is now, in every frame that can be read:
 * what the code says, what the file is, whether it plays, and what a visitor can stop it
 * with (WCAG 1.2.x, 1.4.2, 2.2.2). With `tryControls` the candidate controls are used, which
 * changes the page. With `target` only that element is reported.
 */
export async function mediaReport(page: Page, options: { target?: string[]; tryControls?: boolean; waitMs?: number; listenFacts?: boolean; playingMs?: number } = {}): Promise<MediaReport> {
  const waitMs = options.waitMs ?? WAIT_MS;
  const framesNotInspected: MediaReport["framesNotInspected"] = [];
  const first: { frame: Frame; readings: Reading[] }[] = [];
  for (const frame of page.frames()) {
    // A target is a place in the page itself.
    if (options.target && frame !== page.mainFrame()) continue;
    try {
      first.push({ frame, readings: await readFrameWithin(frame, options.target ?? null) });
    } catch (error) {
      if (frame !== page.mainFrame() && frame.url() !== "about:blank") framesNotInspected.push({ address: frame.url(), reason: ((error as Error).message ?? String(error)).split("\n")[0]!.slice(0, 160) });
    }
  }
  if (first.every((entry) => entry.readings.length === 0)) return { note: NOTE, elements: [], framesNotInspected };
  await page.waitForTimeout(waitMs);
  const second = new Map<Frame, Reading[] | NotMeasured>();
  for (const { frame } of first) second.set(frame, await orNotMeasured("of het na het wachten nog speelt", readFrameWithin(frame, options.target ?? null)));
  // Before the other controls are tried: one of those may be the button for subtitles, and its file is only seen while it is fetched.
  const addresses = new Map(first.map(({ frame }) => [frame, addressOf(frame)]));
  const playing = options.tryControls ? await playAll(first, options.playingMs) : new Map<Reading, WhilePlaying>();
  const elements: MediaElement[] = [];
  for (const { frame, readings } of first) {
    const read = second.get(frame)!;
    const again = measuredOr(read, [] as Reading[]);
    for (const reading of readings) {
      const later = again.find((entry) => entry.path.join(" >>> ") === reading.path.join(" >>> ")) ?? reading;
      const ownControls = reading.attributes.controls && reading.visible;
      const pageControls = options.tryControls && addressOf(frame) === addresses.get(frame) ? await tryControls(frame, later) : later.controls.map((control) => ({ ...control, effect: null }));
      const works = pageControls.some((control) => control.effect !== null && STOPS.has(control.effect));
      const untried = pageControls.some((control) => control.effect === null);
      elements.push({
        frame: frame === page.mainFrame() ? null : frame.url(),
        tag: reading.tag,
        path: reading.path,
        src: later.src ?? reading.src,
        visible: reading.visible,
        attributes: reading.attributes,
        playingAfterLoad: !reading.paused && !reading.ended,
        timeAdvances: isNotMeasured(read) ? read : later.currentTime > reading.currentTime || (later.loop && later.currentTime !== reading.currentTime && !later.paused),
        playingAfterSeconds: isNotMeasured(read) ? read : !later.paused && !later.ended,
        secondsBetweenReadings: waitMs / 1000,
        currentTime: [reading.currentTime, later.currentTime],
        muted: later.muted,
        volume: later.volume,
        durationSeconds: later.duration ?? reading.duration,
        loop: later.loop,
        audioTrack: later.audioTrack ?? reading.audioTrack,
        textTracks: later.textTracks,
        ownControls,
        pageControls,
        canBePausedOrMuted: ownControls || works ? true : untried ? null : false,
        error: later.error,
        ...(playing.has(reading) ? { whilePlaying: playing.get(reading)! } : {}),
        ...(options.listenFacts ? await listenFactsOf(frame, reading.path) : {}),
      });
    }
  }
  return { note: NOTE, elements, framesNotInspected };
}
