/**
 * Listening to and looking at one audio or video file: what `media <ref> --listen` does in a
 * session and what the sweep does once per file it found. The rules of fetching (scope, size,
 * time, other hosts) are those of `guardedDownload`, which both callers hand in as `fetch`;
 * nothing here fetches on its own.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Frame, Page } from "playwright";
import { sha256File, writeFileAtomic } from "../lib/canonical.ts";
import { charsetOf, decodeText } from "../lib/documents.ts";
import { measuredBy, type Measured, type MethodFailure, type MethodResult } from "./methods.ts";
import { isServiceSubtitles, parseSubtitles } from "./fetched-subtitles.ts";
import { compareSpeech, embeddedCues, followsSpeech, hasLine, MAX_MEDIA_SECONDS, notSpoken, pictureOf, probeMedia, saidAt, soundOf, soundWithoutSpeech, stills, stillTimes, transcribe, words, type Flashes, type MediaStreams, type Sound, type SpeechComparison, type Still, type Timed, type Transcript } from "./methods/listen.ts";
import { filmTime, inOneMoment, perMoment, type Moment, type Recorded, type Recording } from "./record-media.ts";
import { idOf, knownError, runMethod, sortRan, Unavailable, type BrowserVersions, type Ran } from "./methods/registry.ts";

/** A file larger than this is fetched up to here: only its beginning is listened to. */
export const MAX_MEDIA_BYTES = 200 * 1024 * 1024;
const MAX_TRACK_BYTES = 2 * 1024 * 1024;
/** How long the file may take to arrive; what came by then is kept. */
export const MEDIA_DOWNLOAD_MS = 30_000;
const TRACK_DOWNLOAD_MS = 8000;
const MAX_TRACKS = 6;
const MAX_STILLS = 8;
const MAX_SECTION_CHARS = 8000;
/** How long ffmpeg and whisper may take on one file. */
export const FFMPEG_LIMIT_MS = 5 * 60_000;
export const WHISPER_LIMIT_MS = 10 * 60_000;
/**
 * Recognition gets words wrong. When at least this share of the spoken words is in the
 * subtitles, speech and subtitles are taken to agree; a difference below it is not a finding.
 */
export const SPEECH_MARGIN = 0.85;
/** Subtitles that come this much earlier or later than the speech are out of step. */
export const OFFSET_MARGIN_SECONDS = 2;
/** Fewer words than this are not speech somebody would need subtitles for: recognition makes that much out of noise. */
export const MIN_SPEECH_WORDS = 3;
/** Of fewer words than this it cannot be said that subtitles lack them: recognition makes that many out of music. */
const FEW_WORDS = 10;
/** A link near the element that may lead to its words as text or to a described version. */
export const ALTERNATIVE_LINK = /transcri|uitgeschr|tekst|ondertitel|beschrijving|audiodescri|caption|description/i;
/** The kind given to a subtitle file (srt, vtt) that is offered as a link: its words are known, but no player shows them. */
export const LINKED_SUBTITLES = "linked";
/** The kind of a WebVTT or srt file that the player fetched by itself: subtitles only when its words are those that are spoken. */
export const FETCHED_SUBTITLES = "fetched";
/** The kind of text that the player drew over the picture where subtitles go, read from the page while it was recorded. */
export const DRAWN_SUBTITLES = "drawn";
const FLASH_NOTE = "benadering van de drempel van 2.3.1 (aandeel van het beeld, niet van het gezichtsveld; rood niet apart), geen gecertificeerde analyse";

export interface PageTrack {
  /** The kind of the track, or LINKED_SUBTITLES for a subtitle file behind a link next to the element. */
  kind: string;
  language: string;
  label: string;
  src: string | null;
  /** Cues the page made itself, for a track that has no file. */
  cues: Timed[] | null;
  /** Speech recognition of the service made these subtitles. */
  automatic?: boolean;
}

/** What the page says about one audio or video element: where its file is, its tracks, its language and the text around it. */
export interface ElementFacts {
  tag: string;
  src: string | null;
  sources: { src: string | null; type: string | null }[];
  tracks: PageTrack[];
  lang: string;
  section: { text: string; links: { text: string; href: string }[] };
}

/** Read `ElementFacts` of the element at `path` in a page or frame. Runs in the page; only reads. Null when the element is gone. */
export function elementFactsIn(where: Page | Frame, path: string[]): Promise<ElementFacts | null> {
  return where.evaluate(
    ([chain, maxChars, linked]) => {
      const element = (window as unknown as { __loep: { resolve: (chain: string[]) => HTMLElement | null } }).__loep.resolve(chain as string[]);
      if (!element) return null;
      const absolute = (value: string | null): string | null => {
        if (!value) return null;
        try {
          return new URL(value, document.baseURI).href;
        } catch {
          return null;
        }
      };
      const empty = { src: null, sources: [], tracks: [], lang: "", section: { text: "", links: [] } };
      if (element.localName !== "audio" && element.localName !== "video") return { tag: element.localName, ...empty };
      const player = element as HTMLMediaElement;
      const cuesOf = (track: TextTrack): { from: number; to: number; text: string }[] | null => (track.cues && track.cues.length > 0 ? [...track.cues].map((cue) => ({ from: cue.startTime, to: cue.endTime, text: (cue as VTTCue).text ?? "" })) : null);
      const fromFile = [...player.querySelectorAll("track")];
      const tracks = fromFile.map((track) => ({ kind: track.kind, language: track.srclang, label: track.label, src: absolute(track.getAttribute("src")), cues: track.getAttribute("src") ? null : cuesOf(track.track) }));
      for (const track of player.textTracks) {
        if (fromFile.some((entry) => entry.track === track)) continue;
        tracks.push({ kind: track.kind, language: track.language, label: track.label, src: null, cues: cuesOf(track) ?? [] });
      }
      // The text around the element: from the heading it stands under to the next heading of that level.
      const level = (node: Element): number | null => (/^h[1-6]$/.test(node.localName) ? Number(node.localName[1]) : node.getAttribute("role") === "heading" ? Number(node.getAttribute("aria-level") ?? 2) : null);
      const around: Element[] = [];
      let node: Element = player;
      for (let climb = 0; climb < 5 && node.parentElement; climb++) {
        const siblings = [...node.parentElement.children];
        const at = siblings.indexOf(node);
        let heading: number | null = null;
        for (let index = at - 1; index >= 0 && heading === null; index--) {
          around.unshift(siblings[index]!);
          heading = level(siblings[index]!);
        }
        for (let index = at + 1; index < siblings.length; index++) {
          const next = level(siblings[index]!);
          if (heading !== null && next !== null && next <= heading) break;
          around.push(siblings[index]!);
        }
        if (heading !== null || node.parentElement.matches("body,main,[role=main],article,section")) break;
        node = node.parentElement;
      }
      const texts: string[] = [];
      for (const part of around) {
        if (part.matches("script,style,template,audio,video")) continue;
        const walker = document.createTreeWalker(part, NodeFilter.SHOW_TEXT);
        for (let text = walker.nextNode(); text; text = walker.nextNode()) if (!text.parentElement?.closest("script,style,template")) texts.push(text.nodeValue ?? "");
      }
      const anchors = around.flatMap((part) => [...(part.matches("a[href]") ? [part] : []), ...part.querySelectorAll("a[href]")]) as HTMLAnchorElement[];
      // A subtitle file offered as a link next to the player holds the words of the whole film.
      // Where more players stand under one heading, a link belongs to the last one before it, or else to the first.
      const players = [...(player.getRootNode() as Document | ShadowRoot).querySelectorAll("audio,video")];
      const ofPlayer = (link: Element): boolean => (players.findLast((other) => (other.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0) ?? players[0]) === player;
      for (const link of anchors) if (ofPlayer(link) && /\.(srt|vtt)$/i.test(link.pathname) && !tracks.some((track) => track.src === link.href)) tracks.push({ kind: linked as string, language: link.hreflang, label: (link.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 80), src: link.href, cues: null });
      const links = anchors
        .slice(0, 10)
        .map((link) => ({ text: (link.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 80), href: absolute(link.getAttribute("href")) ?? "" }));
      return {
        tag: player.localName,
        src: absolute(player.currentSrc || player.getAttribute("src") || player.querySelector("source")?.getAttribute("src") || null),
        sources: [...player.querySelectorAll("source")].map((source) => ({ src: absolute(source.getAttribute("src")), type: source.getAttribute("type") })),
        tracks,
        lang: player.closest("[lang]")?.getAttribute("lang") ?? "",
        section: { text: texts.join(" ").replace(/\s+/g, " ").trim().slice(0, maxChars as number), links },
      };
    },
    [path, MAX_SECTION_CHARS, LINKED_SUBTITLES] as const,
  );
}

/** What a fetch under the rules of the caller gives back: the shape of `guardedDownload`. */
export type Fetched = { ok: true; url: string; bytes: number; contentType: string | null; truncated: "size" | "time" | null } | { ok: false; reason: string };
/** Fetch one file to `to` under the rules of the caller (scope, other hosts, pauses of the site). */
export type FetchFile = (url: string, to: string, options: { resourceType: "media" | "texttrack"; maxBytes: number; timeoutMs: number }) => Promise<Fetched>;

export interface TrackRead extends PageTrack {
  source: "track" | "script";
  /** Why the cues could not be read. */
  reason?: string;
  /** The file as it was fetched, next to the observation. */
  file?: string;
}

export interface Decoded {
  streams: MediaStreams;
  sound: Sound | null;
  embedded: { codec: string; language: string | null; cues: Timed[] | null }[];
  sceneChanges: number[];
  flashes: Flashes | null;
  stills: (Omit<Still, "path"> & { image: string })[];
  stillsNote: string | null;
}

/** Where the files of one listening go: tracks and stills next to the observation or in the run, the copy of the media file in `work`. */
export interface ListenPlaces {
  /** An absolute path for the n-th track file (1-based). */
  trackFile: (index: number) => string;
  /** An absolute path for the n-th picture of the player on the page (1-based), taken while it was recorded. */
  playerPicture: (index: number) => string;
  /** The directory for still pictures, absolute. */
  framesDir: string;
  /** The transcript as WebVTT, absolute. */
  transcriptPath: string;
  /** A path as the result names it: relative to the run. */
  relative: (path: string) => string;
}

/** Why a track without a file was not read: fetching again changes nothing. */
export const NO_TRACK_FILE_NL = "het track-element noemt geen bestand (src) en de browser had er geen regels van";

/** Why a track that a script made was not read. */
export const NO_CUES_NL = "de speler gaf voor dit spoor geen regels";

/** The text tracks the page names: each file as the server sends it. */
export function readTracks(facts: ElementFacts, fetch: FetchFile, places: ListenPlaces, browsers: BrowserVersions): Promise<Ran<TrackRead[]>> {
  return runMethod("text-tracks", browsers, () =>
    Promise.all(
      facts.tracks.slice(0, MAX_TRACKS).map(async (track, index): Promise<TrackRead> => {
        // Cues that are already there came from the player itself.
        if (track.src === null || track.cues !== null) {
          if ((track.cues ?? []).length > 0) return { ...track, source: "script" };
          return { ...track, source: "script", cues: null, reason: track.cues === null ? NO_TRACK_FILE_NL : NO_CUES_NL };
        }
        const to = places.trackFile(index + 1);
        const fetched = await fetch(track.src, to, { resourceType: "texttrack", maxBytes: MAX_TRACK_BYTES, timeoutMs: TRACK_DOWNLOAD_MS });
        if (!fetched.ok) return { ...track, source: "track", cues: null, reason: fetched.reason };
        const text = decodeText(await readFile(to), charsetOf(fetched.contentType)).text;
        // Outside its player a video service may answer with nothing: that says nothing about the subtitles.
        if (isServiceSubtitles(track.src) && (parseSubtitles(text) ?? []).length === 0) return { ...track, source: "track", cues: null, reason: "de videodienst gaf de regels alleen aan zijn eigen speler" };
        return { ...track, source: "track", cues: parseSubtitles(text) ?? [], file: places.relative(to) };
      }),
    ),
  );
}

/** A recording as a result keeps it: which stretches of the film were measured, and pictures of the player on the page. */
export interface RecordingRecord extends Omit<Recording, "onPage"> {
  onPage: { atSeconds: number; image: string }[];
}

export interface FileRecord {
  /** For a recording: the address the element played from. */
  url: string;
  bytes: number;
  sha256: string;
  contentType: string | null;
  truncated: "size" | "time" | null;
  /** Set when there was no file to fetch and the player was recorded while it played. */
  recording?: RecordingRecord;
}

/** Whether the element plays from something that is no file: a player that feeds it itself, or that gives it a source only when somebody presses play. */
export const isStream = (facts: Pick<ElementFacts, "src">): boolean => facts.src === null || /^(blob|mediastream):/.test(facts.src);

/** Record the element while it plays (`recordMedia` in the page where it stands), to the file named. */
export type RecordFile = (to: string, pictureAt: (index: number) => string) => Promise<Recorded>;

/**
 * The sound and picture of the element, in `file`: the file it names, or a recording of what it plays when it plays a stream.
 * `facts` are those of the element while it played when it was recorded: a player often adds its text tracks only then.
 */
export async function fetchMediaFile(facts: ElementFacts, fetch: FetchFile, record: RecordFile, file: string, places: ListenPlaces, options: { timeoutMs?: number } = {}): Promise<{ facts: ElementFacts; notRead: string | null; streams: MediaStreams | null; fileRecord: FileRecord | null }> {
  const stream = isStream(facts);
  const fetched: Fetched | null = stream ? null : await fetch(facts.src!, file, { resourceType: "media", maxBytes: MAX_MEDIA_BYTES, timeoutMs: options.timeoutMs ?? MEDIA_DOWNLOAD_MS });
  if (fetched && !fetched.ok) return { facts, notRead: fetched.reason, streams: null, fileRecord: null };
  const playlist = fetched !== null && (/mpegurl|dash\+xml/i.test(fetched.contentType ?? "") || /\.(m3u8|mpd)(\?|$)/i.test(fetched.url));
  let known = facts;
  let fileRecord: Omit<FileRecord, "sha256">;
  if (fetched && !playlist) fileRecord = { url: fetched.url, bytes: fetched.bytes, contentType: fetched.contentType, truncated: fetched.truncated };
  else {
    const recorded = await record(file, places.playerPicture);
    if (!recorded.ok) return { facts, notRead: `dit is een stream, geen bestand, en opnemen tijdens het afspelen lukte niet: ${recorded.reason}`, streams: null, fileRecord: null };
    const { onPage, ...recording } = recorded.recording;
    known = recorded.facts;
    fileRecord = { url: known.src ?? "", bytes: recorded.bytes, contentType: recorded.contentType, truncated: null, recording: { ...recording, onPage: onPage.map((picture) => ({ atSeconds: picture.atSeconds, image: places.relative(picture.path) })) } };
  }
  let notRead: string | null = null;
  const streams = await probeMedia(file).catch((error: Error) => {
    // Without ffmpeg the methods below say so themselves, each with how to install it.
    if (!(error instanceof Unavailable)) notRead = "het opgehaalde bestand is niet te lezen als audio of video";
    return null; // empty: `notRead`, or the methods below, say that the file was not read
  });
  return { facts: known, notRead, streams, fileRecord: { ...fileRecord, sha256: await sha256File(file) } };
}

/** What was heard in a recording, with the times of the film instead of those of the file. */
const heardInFilm = (moments: Moment[], heard: Transcript): Transcript => ({ ...heard, segments: heard.segments.map((segment) => inOneMoment(moments, segment)), sounds: heard.sounds.map((sound) => inOneMoment(moments, sound)) });

/** What was seen in a recording, with the times and the length of the film. */
function decodedInFilm(recording: RecordingRecord, decoded: Decoded): Decoded {
  const { moments } = recording;
  const at = (time: number): number => filmTime(moments, time);
  const flash = (part: Flashes["anyPart"]): Flashes["anyPart"] => ({ ...part, atSeconds: part.atSeconds === null ? null : at(part.atSeconds) });
  return {
    ...decoded,
    streams: { ...decoded.streams, durationSeconds: recording.filmSeconds },
    sound: decoded.sound && { ...decoded.sound, silences: decoded.sound.silences.flatMap((silence) => perMoment(moments, silence)) },
    sceneChanges: decoded.sceneChanges.map(at),
    stills: decoded.stills.map((still) => ({ ...still, atSeconds: at(still.atSeconds) })),
    flashes: decoded.flashes && { ...decoded.flashes, quarterOfPicture: flash(decoded.flashes.quarterOfPicture), anyPart: flash(decoded.flashes.anyPart) },
  };
}

/** Speech next to subtitles. Of a film that was recorded in part, the subtitles count only where it was heard: a line that ran on past the recording is no line that nobody said. */
export function compareCaptions(speech: Timed[], cues: Timed[], recording: RecordingRecord | undefined): SpeechComparison {
  if (!recording || recording.whole) return compareSpeech(speech, cues);
  const during = (cue: Timed): boolean => recording.moments.some((moment) => cue.to > moment.from && cue.from < moment.to);
  const within = (cue: Timed): boolean => recording.moments.some((moment) => cue.from >= moment.from && cue.to <= moment.to);
  const said = compareSpeech(speech, cues.filter(during));
  const shown = compareSpeech(speech, cues.filter(within));
  return { ...said, otherWords: shown.otherWords, heard: shown.heard, unheard: shown.unheard, wordErrors: null };
}

/** The language the page gives the element, as whisper takes it; null lets whisper choose. */
export const languageOf = (facts: Pick<ElementFacts, "lang">): string | null => /^[a-z]{2,3}(?=-|$)/i.exec(facts.lang)?.[0]?.toLowerCase() ?? null;

/** ffmpeg on the fetched file: its streams, sound and silence, embedded subtitles, scene changes, flashes and still pictures. */
export function decodeMedia(file: string, work: string, places: ListenPlaces, browsers: BrowserVersions, limitMs = FFMPEG_LIMIT_MS): Promise<Ran<Decoded>> {
  return runMethod(
    "ffmpeg",
    browsers,
    async (): Promise<Decoded> => {
      const read = await probeMedia(file);
      const [sound, picture, embedded] = await Promise.all([
        read.audio.length > 0 ? soundOf(file, read.durationSeconds) : null,
        read.video.length > 0 ? pictureOf(file, work) : null,
        Promise.all(read.subtitles.slice(0, 3).map(async (track, index) => ({ ...track, cues: await embeddedCues(file, index) }))),
      ]);
      // As far as the file really goes: one that was cut off names a longer duration, and has no picture there.
      const duration = Math.min(MAX_MEDIA_SECONDS, Math.max(sound?.seconds ?? 0, picture?.flashes.secondsMeasured ?? 0) || (read.durationSeconds ?? 0));
      const taken = picture ? await stills(file, places.framesDir, stillTimes(duration, picture.sceneChanges, MAX_STILLS, sound?.silences ?? [])) : null;
      return { streams: read, sound, embedded, sceneChanges: picture?.sceneChanges ?? [], flashes: picture?.flashes ?? null, stills: (taken?.stills ?? []).map(({ path, ...still }) => ({ ...still, image: places.relative(path) })), stillsNote: taken?.textNote ?? null };
    },
    limitMs,
  );
}

/** Subtitles that reach this far into a film give the words of all of it: a film ends with music or a logo. */
const WORDS_KNOWN_SHARE = 0.9;

/**
 * How a stream was measured, for whoever judges: whole, or which moments. `wordsKnown` says whether subtitles
 * give the words outside those moments; null when nothing is said there, as in a stream without a sound track.
 */
export function sampledInNl(recording: RecordingRecord, wordsKnown: boolean | null): string {
  const clock = (value: number): string => `${Math.floor(value / 60)}:${String(Math.floor(value % 60)).padStart(2, "0")}`;
  const stretches = recording.moments.map((moment) => `${clock(moment.from)}-${clock(moment.to)}`).join(", ");
  const measured = Math.round(recording.moments.reduce((sum, moment) => sum + moment.to - moment.from, 0));
  const how = recording.whole
    ? "de hele stream is opgenomen terwijl hij speelde"
    : `steekproef: van ${clock(recording.filmSeconds)} is ${measured} seconden opgenomen terwijl de stream speelde, op ${stretches}`;
  return [how, ...(recording.missedNl.length > 0 ? [`niet opgenomen: ${recording.missedNl.join("; ")}`] : []), ...recording.notesNl, ...(recording.whole || wordsKnown === null ? [] : [wordsKnown ? "de woorden buiten die momenten zijn bekend uit de ondertitels" : "wat daarbuiten wordt gezegd of getoond, is niet bekend en telt niet als ontbrekend"])].join("; ");
}

const stamp = (value: number): string => `${String(Math.floor(value / 3600)).padStart(2, "0")}:${String(Math.floor(value / 60) % 60).padStart(2, "0")}:${(value % 60).toFixed(3).padStart(6, "0")}`;

/** whisper on the fetched file: what is said, with times, also written out as WebVTT. With the `moments` of a recording the written times are those of the film. */
export function hearMedia(file: string, work: string, language: string | null, places: ListenPlaces, browsers: BrowserVersions, moments: Moment[] | undefined, limitMs = WHISPER_LIMIT_MS): Promise<Ran<Transcript>> {
  return runMethod(
    "whisper",
    browsers,
    async (): Promise<Transcript> => {
      const heard = await transcribe(file, work, language);
      await writeFileAtomic(places.transcriptPath, `WEBVTT\n\n${(moments ? heardInFilm(moments, heard) : heard).segments.map((segment) => `${stamp(segment.from)} --> ${stamp(segment.to)}\n${segment.text}\n`).join("\n")}`);
      return heard;
    },
    limitMs,
  );
}

const seconds = (value: number): string => `${Math.round(value * 10) / 10}s`;
const percent = (share: number | null): string => (share === null ? "?" : `${Math.round(share * 100)}%`);
const size = (bytes: number): string => (bytes >= 1024 * 1024 ? `${Math.round((bytes / 1024 / 1024) * 10) / 10} MB` : `${Math.max(1, Math.round(bytes / 1024))} kB`);
export const trackName = (track: { kind: string; language: string | null }): string => `${track.kind === LINKED_SUBTITLES ? "ondertitelbestand achter een link" : track.kind === FETCHED_SUBTITLES ? "ondertitelbestand dat de speler ophaalde" : track.kind === DRAWN_SUBTITLES ? "tekst die de speler over het beeld zet" : track.kind} ${track.language || "?"}`;
/** "1:44" */
export const minutes = (value: number): string => `${Math.floor(value / 60)}:${String(Math.floor(value % 60)).padStart(2, "0")}`;

export interface StillRead extends Omit<Still, "path"> {
  image: string;
  said: string | null;
  notSpoken: string[] | null;
  /** Whether the picture shows the words said at that moment, as burned-in subtitles do; null when nothing is said there or the picture was not read. */
  followsSpeech: boolean | null;
}

/** A file of which only the beginning was listened to: what is said later may still name what a picture shows. */
export interface PartlyHeard {
  heardUntilSeconds: number;
  /** As the file says; null when it does not. */
  durationSeconds: number | null;
  /** Whether subtitles give the words of the rest of the file. */
  wordsKnown: boolean;
}
export const partialNl = (partial: PartlyHeard): string => `gedeeltelijk beluisterd, tot ${minutes(partial.heardUntilSeconds)}${partial.durationSeconds !== null ? ` van ${minutes(partial.durationSeconds)}` : ""}${partial.wordsKnown ? "; de woorden daarna zijn bekend uit de ondertitels" : "; wat daarna wordt gezegd of getoond, is niet bekend en telt niet als ontbrekend"}`;
/** Tracks whose words are those that are spoken; a track with descriptions or chapters is not. */
const WORDS_OF_SPEECH = new Set(["captions", "subtitles", LINKED_SUBTITLES]);

export interface BurnedIn {
  /** Pictures taken while somebody speaks, of which the text was read. */
  duringSpeech: number;
  /** Of those, the ones with a line of at least two words in the lowest quarter. */
  withLine: number;
  /** Of those, the ones that show the words said at that moment. */
  followSpeech: number;
  /** Per picture taken during speech the line in it, or else all text in it, next to what is said. */
  lines: { atSeconds: number; image: string; line: string; said: string; follows: boolean }[];
}

/** What the pictures say about subtitles burned into them (#966). */
export function burnedInOf(pictures: Pick<StillRead, "atSeconds" | "image" | "text" | "lowerText" | "said" | "followsSpeech">[]): BurnedIn | null {
  const spoken = pictures.filter((still) => still.followsSpeech !== null);
  if (spoken.length === 0) return null;
  return {
    duringSpeech: spoken.length,
    withLine: spoken.filter(hasLine).length,
    followSpeech: spoken.filter((still) => still.followsSpeech).length,
    lines: spoken.map((still) => ({ atSeconds: still.atSeconds, image: still.image, line: (still.lowerText || still.text || "").slice(0, 120), said: (still.said ?? "").slice(0, 120), follows: still.followsSpeech! })),
  };
}

/** Whether subtitles are likely burned in: most pictures taken during speech show what is said, with more than one line. One line is what a slide that is read out has too. */
export function likelyBurnedIn(seen: BurnedIn | null): boolean {
  if (!seen) return false;
  const [first, ...rest] = seen.lines.filter((line) => line.follows);
  return seen.followSpeech * 2 > seen.duringSpeech && rest.some((line) => !sameLine(line.line, first!.line));
}

/** Whether two readings are of the same line: recognition reads a letter differently now and then. */
function sameLine(a: string, b: string): boolean {
  const pairs = (text: string): string[] => {
    const plain = words(text).join(" ");
    return [...plain].slice(1).map((letter, index) => plain[index] + letter);
  };
  const [left, right] = [pairs(a), pairs(b)];
  const total = left.length + right.length;
  if (total === 0) return a === b;
  let shared = 0;
  for (const pair of left) {
    const at = right.indexOf(pair);
    if (at >= 0) (shared += 1), right.splice(at, 1);
  }
  return (2 * shared) / total >= 0.75;
}

/** The same as one line for a reader. */
export const burnedInNl = (seen: BurnedIn): string => `tekstregel onderin gezien op ${seen.withLine} van de ${seen.duringSpeech} beelden waarop gesproken wordt; ${seen.followSpeech} van de ${seen.duringSpeech} beelden ${seen.followSpeech === 1 ? "toont" : "tonen"} wat er dan gezegd wordt`;

/** Everything one listening found, and the facts set next to each other. No judgement is made here. */
export interface Listening {
  measured: Measured;
  differences: string[];
  /** The speech, without the pieces whisper placed where the track is silent. */
  heard: Transcript | null;
  decoded: Decoded | null;
  known: MediaStreams | null;
  pageTracks: TrackRead[];
  comparisons: ({ track: string } & SpeechComparison)[];
  best: ({ track: string } & SpeechComparison) | null;
  onPage: SpeechComparison | null;
  otherSound: { from: number; to: number }[] | null;
  inSilence: Timed[];
  unreliable: string | null;
  pictures: StillRead[];
  burnedIn: BurnedIn | null;
  partial: PartlyHeard | null;
  /** What was left out by a limit or by time. A recording of moments is no cut: `sampledNl` says which moments it holds. */
  cut: string[];
  sampledNl: string | null;
  /** For a recording of moments: whether subtitles give the words outside them, null without a sound track. Undefined for a file or a whole stream. */
  wordsKnown?: boolean | null;
  nearby: { text: string; href: string }[];
  /** The result as an observation or the run keeps it. */
  result: Record<string, unknown>;
}

/**
 * Set what was heard next to the subtitles and the text around the element. `answers` are the
 * answers of ffmpeg and whisper that came; `pending` the ones still running.
 */
export function weighListening(input: { facts: ElementFacts; tracks: Ran<TrackRead[]>; answers: Ran<unknown>[]; pending: string[]; notRead: string | null; streams: MediaStreams | null; fileRecord: FileRecord | null }): Listening {
  const { facts, tracks, notRead, streams, fileRecord } = input;
  const pageTracks = tracks.ok ? tracks.value.result : [];
  const ran = sortRan<unknown>(input.answers);
  const recognised = (ran.methods.find((method) => idOf(method) === "whisper")?.result as Transcript | undefined) ?? null;
  const read = (ran.methods.find((method) => idOf(method) === "ffmpeg")?.result as Decoded | undefined) ?? null;
  const recording = fileRecord?.recording;
  const inFilm = <T extends Timed>(segments: T[]): T[] => (recording ? segments.map((segment) => inOneMoment(recording.moments, segment)) : segments);
  // Words that whisper places where the track is silent were not said: they are kept apart and not compared.
  const silent = (segment: Timed): boolean => (read?.sound?.silences ?? []).reduce((sum, silence) => sum + Math.max(0, Math.min(silence.to, segment.to) - Math.max(silence.from, segment.from)), 0) >= 0.8 * (segment.to - segment.from) && segment.to > segment.from;
  const [quiet, loud] = [(recognised?.segments ?? []).filter(silent), (recognised?.segments ?? []).filter((segment) => !silent(segment))];
  // Sound and silence are told apart in the file, where one moment of a recording follows the other. From here on every time is one of the film.
  const otherSound = read?.sound && recognised ? soundWithoutSpeech(read.sound, loud).flatMap((part) => (recording ? perMoment(recording.moments, part) : [part])) : null;
  const inSilence = inFilm(quiet);
  const said = inFilm(loud);
  const decoded = read && recording ? decodedInFilm(recording, read) : read;
  const heard = recognised ? { ...recognised, segments: said, words: said.reduce((sum, segment) => sum + words(segment.text).length, 0), text: said.map((segment) => segment.text).join(" ") } : null;
  const unreliable = inSilence.length > 0 ? knownError("whisper", "speech-in-silence")! : null;
  const methods: MethodResult[] = [
    ...ran.methods.filter((method) => idOf(method) === "whisper").map((method) => ({ ...method, ...(recording ? { result: heardInFilm(recording.moments, recognised!) } : {}), ...(unreliable ? { knownUnreliable: unreliable } : {}) })),
    ...(tracks.ok ? [tracks.value] : []),
    ...ran.methods.filter((method) => idOf(method) === "ffmpeg").map((method) => (recording ? { ...method, result: decoded } : method)),
  ];
  const failed: MethodFailure[] = [...ran.failed, ...(tracks.ok ? [] : [tracks.failure])];
  const known = decoded?.streams ?? (streams && recording ? { ...streams, durationSeconds: recording.filmSeconds } : streams);

  // A file that was cut off, or that is longer than is listened to: nothing is known of the sound after this moment (#979).
  // A recording of moments is not cut off: which part was heard, its moments say.
  const partly = !recording && ((fileRecord?.truncated ?? null) !== null || (known?.durationSeconds ?? 0) > MAX_MEDIA_SECONDS);
  // When ffmpeg gave no answer, the last words that were heard say how far it came at least.
  const reached = decoded?.sound?.seconds ?? decoded?.flashes?.secondsMeasured ?? heard?.segments.at(-1)?.to ?? null;
  const heardUntil = partly && reached !== null ? reached : null;
  const heardPart = (cues: Timed[]): Timed[] => (heardUntil === null ? cues : cues.filter((cue) => cue.from < heardUntil));

  // A file the player fetched may hold chapters, or belong to another video: it is subtitles when most of what is said is in it.
  const followsSpoken = (track: TrackRead): boolean => (track.kind === FETCHED_SUBTITLES || track.kind === DRAWN_SUBTITLES) && track.cues !== null && heard !== null && (compareSpeech(heard.segments, heardPart(track.cues)).coverage ?? 0) >= 0.5;
  // Subtitles: the tracks of the page and those inside the file, each next to the speech.
  const subtitles = [
    ...pageTracks.filter((track) => (track.kind === "captions" || track.kind === "subtitles" || followsSpoken(track)) && track.cues !== null).map((track) => ({ track: trackName(track), cues: heardPart(track.cues!) })),
    ...(decoded?.embedded ?? []).filter((track) => track.cues !== null).map((track) => ({ track: `in het bestand ${track.language ?? "?"}`, cues: heardPart(track.cues!) })),
  ];
  const speaks = heard !== null && heard.words >= MIN_SPEECH_WORDS;
  const comparisons: ({ track: string } & SpeechComparison)[] = heard ? subtitles.map((entry) => ({ track: entry.track, ...compareCaptions(heard.segments, entry.cues, recording) })) : [];
  const best = [...comparisons].sort((a, b) => (b.coverage ?? 0) - (a.coverage ?? 0))[0] ?? null;
  const onPage = heard && speaks && facts.section.text !== "" ? compareSpeech(heard.segments, facts.section.text) : null;
  const differences: string[] = [];
  // Whether the file holds subtitles of its own is known once it has been read.
  if (speaks && subtitles.length === 0 && (decoded !== null || failed.some((failure) => idOf(failure) === "ffmpeg"))) {
    // Sound without picture needs its words as text, not as subtitles: there the text around the element is the other source.
    const soundOnly = known ? known.video.length === 0 : facts.tag === "audio";
    // A track the page names but that could not be read is no proof that there are no subtitles.
    const unread = pageTracks.filter((track) => (track.kind === "captions" || track.kind === "subtitles") && track.cues === null);
    // Nor is text that the player shows there while recognition heard something else: it may have heard wrong.
    const drawn = pageTracks.find((track) => track.kind === DRAWN_SUBTITLES);
    if (!soundOnly && drawn) differences.push(`mogelijk ondertitels in de speler: hij zet tekst over het beeld ("${(drawn.cues ?? []).map((cue) => cue.text).join(" / ").slice(0, 120)}"), maar die volgt de woorden die whisper hoorde niet. Bekijk de afbeeldingen van de speler en luister na`);
    else if (!soundOnly && unread.length > 0) differences.push(...unread.map((track) => `ondertitelspoor niet gelezen: ${trackName(track)}, ${track.reason ?? "geen reden bekend"}`));
    else if (!soundOnly) differences.push(`whisper hoort spraak (${heard.words} woorden); het element heeft geen ondertitels`);
    else if ((onPage?.coverage ?? 0) < SPEECH_MARGIN) differences.push(`whisper hoort spraak (${heard.words} woorden); het element heeft geen ondertitels en ${onPage ? percent(onPage.coverage) : "niets"} ervan staat in de tekst rond het element`);
  }
  if (speaks && best) {
    if ((best.coverage ?? 1) < SPEECH_MARGIN) differences.push(heard.words < FEW_WORDS ? `whisper hoorde maar ${heard.words} woorden, en ${percent(best.coverage)} daarvan staat in de ondertitels (${best.track}): op muziek verzint whisper soms woorden. Luister na` : `${percent(best.coverage)} van de gesproken woorden staat in de ondertitels (${best.track})`);
    if (best.offsetSeconds && Math.abs(best.offsetSeconds.median) > OFFSET_MARGIN_SECONDS) differences.push(`de ondertitels (${best.track}) komen ${seconds(Math.abs(best.offsetSeconds.median))} ${best.offsetSeconds.median > 0 ? "later" : "eerder"} dan de spraak`);
  }
  if (heard && best && best.otherWords >= MIN_SPEECH_WORDS && (best.heard ?? 1) < SPEECH_MARGIN) differences.push(`${percent(best.heard)} van de woorden in de ondertitels (${best.track}) is gehoord`);
  // Recognition makes mistakes, also that of the video service: nobody is known to have read these through.
  const madeBySelf = pageTracks.filter((track) => track.automatic && (track.cues ?? []).length > 0);
  if (speaks && madeBySelf.length > 0 && subtitles.length === madeBySelf.length) differences.push(`de ondertitels (${madeBySelf.map(trackName).join(", ")}) zijn automatisch gemaakt door de videodienst: lees ze na op fouten en leestekens`);
  const measured = measuredBy(methods, differences, { failed, pending: input.pending, noOpinion: decoded ? ["ffmpeg: leest het bestand, niet wat er gezegd wordt"] : [] });

  // What is said outside the part that was heard (after it, or between the moments of a recording), as subtitles in the spoken language give it. A sound between brackets is not said.
  const spokenLanguage = heard ? (heard.detected ?? heard.language).slice(0, 2).toLowerCase() : null;
  const inSpokenLanguage = (language: string | null): boolean => !language || spokenLanguage === null || language.slice(0, 2).toLowerCase() === spokenLanguage;
  const unheard = (cue: Timed): boolean => (recording ? !recording.whole && !recording.moments.some((moment) => cue.from >= moment.from && cue.to <= moment.to) : heardUntil !== null && cue.to > heardUntil);
  // Of a recording of moments only subtitles count that give the speech of those moments and run to the end of the film (#505).
  const sampled = recording !== undefined && !recording.whole;
  const givesFilm = (cues: Timed[]): boolean => sampled && speaks && Math.max(0, ...cues.map((cue) => cue.to)) >= WORDS_KNOWN_SHARE * recording.filmSeconds && (compareCaptions(heard.segments, cues, recording).coverage ?? 0) >= SPEECH_MARGIN;
  const spokenTracks = [...pageTracks.filter((track) => WORDS_OF_SPEECH.has(track.kind) || followsSpoken(track)), ...(decoded?.embedded ?? [])]
    .filter((track) => inSpokenLanguage(track.language) && (!sampled || givesFilm(track.cues ?? [])));
  const written = spokenTracks
    .flatMap((track) => track.cues ?? [])
    .filter(unheard)
    .map((cue) => ({ ...cue, text: cue.text.replace(/\[[^\]]*\]|\([^)]*\)/g, " ") }))
    .filter((cue) => words(cue.text).length > 0);
  const partial: PartlyHeard | null = heardUntil === null ? null : { heardUntilSeconds: heardUntil, durationSeconds: known?.durationSeconds ?? null, wordsKnown: known?.durationSeconds != null && written.length > 0 && Math.max(...written.map((cue) => cue.to)) >= WORDS_KNOWN_SHARE * known.durationSeconds };
  const wordsKnown = !sampled ? undefined : known?.audio.length === 0 ? null : spokenTracks.length > 0;
  const pictures: StillRead[] = (decoded?.stills ?? []).map((still) => ({ ...still, said: heard ? saidAt(heard.segments, still.atSeconds) : null, notSpoken: heard && still.text ? notSpoken(still.text, [...heard.segments, ...written]) : null, followsSpeech: heard ? followsSpeech(still, heard.segments) : null }));
  const burnedIn = burnedInOf(pictures);
  const cut = [
    ...(fileRecord?.truncated === "size" ? [`alleen de eerste ${size(MAX_MEDIA_BYTES)} van het bestand opgehaald`] : fileRecord?.truncated === "time" ? [`het ophalen is na ${MEDIA_DOWNLOAD_MS / 1000} seconden gestopt: alleen het begin van het bestand (${size(fileRecord.bytes)})`] : []),
    ...(!recording && (known?.durationSeconds ?? 0) > MAX_MEDIA_SECONDS ? [`alleen de eerste ${MAX_MEDIA_SECONDS / 60} minuten van ${Math.round(known!.durationSeconds! / 60)} beluisterd en bekeken`] : []),
    ...(partial ? [partialNl(partial)] : []),
  ];
  const sampledNl = recording ? sampledInNl(recording, wordsKnown ?? null) : null;
  const result = {
    ...measured,
    element: { tag: facts.tag, src: facts.src, sources: facts.sources, lang: facts.lang },
    file: fileRecord,
    notRead,
    ...(sampledNl ? { sampledNl } : {}),
    streams: known,
    tracks: pageTracks,
    comparisons,
    section: { ...facts.section, comparison: onPage },
    soundWithoutSpeech: otherSound,
    speechInSilence: inSilence,
    stills: pictures,
    burnedIn,
    partial,
    flashes: decoded?.flashes ? { ...decoded.flashes, note: FLASH_NOTE } : null,
    limits: { maxSeconds: MAX_MEDIA_SECONDS, maxBytes: MAX_MEDIA_BYTES, cut },
    margins: { speech: SPEECH_MARGIN, offsetSeconds: OFFSET_MARGIN_SECONDS },
  };
  const nearby = facts.section.links.filter((link) => ALTERNATIVE_LINK.test(link.text));
  return { measured, differences, heard, decoded, known, pageTracks, comparisons, best, onPage, otherSound, inSilence, unreliable, pictures, burnedIn, partial, cut, sampledNl, ...(wordsKnown === undefined ? {} : { wordsKnown }), nearby, result };
}

/** A temporary directory for the copy of one file, and where its files go. */
export const workFile = (work: string): string => join(work, "media");
