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
import { measuredBy, type Measured, type MethodFailure, type MethodResult } from "./methods.ts";
import { compareSpeech, embeddedCues, followsSpeech, hasLine, MAX_MEDIA_SECONDS, notSpoken, parseWebVtt, pictureOf, probeMedia, saidAt, soundOf, soundWithoutSpeech, stills, stillTimes, transcribe, words, type Flashes, type MediaStreams, type Sound, type SpeechComparison, type Still, type Timed, type Transcript } from "./methods/listen.ts";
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
/** A link near the element that may lead to its words as text or to a described version. */
export const ALTERNATIVE_LINK = /transcri|uitgeschr|tekst|ondertitel|beschrijving|audiodescri|caption|description/i;
const FLASH_NOTE = "benadering van de drempel van 2.3.1 (aandeel van het beeld, niet van het gezichtsveld; rood niet apart), geen gecertificeerde analyse";

export interface PageTrack {
  kind: string;
  language: string;
  label: string;
  src: string | null;
  /** Cues the page made itself, for a track that has no file. */
  cues: Timed[] | null;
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
    ([chain, maxChars]) => {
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
      const fromFile = [...player.querySelectorAll("track")];
      const tracks = fromFile.map((track) => ({ kind: track.kind, language: track.srclang, label: track.label, src: absolute(track.getAttribute("src")), cues: null as { from: number; to: number; text: string }[] | null }));
      for (const track of player.textTracks) {
        if (fromFile.some((entry) => entry.track === track)) continue;
        tracks.push({ kind: track.kind, language: track.language, label: track.label, src: null, cues: [...(track.cues ?? [])].map((cue) => ({ from: cue.startTime, to: cue.endTime, text: (cue as VTTCue).text ?? "" })) });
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
      const links = around
        .flatMap((part) => [...(part.matches("a[href]") ? [part] : []), ...part.querySelectorAll("a[href]")])
        .slice(0, 10)
        .map((link) => ({ text: (link.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 80), href: (link as HTMLAnchorElement).href }));
      return {
        tag: player.localName,
        src: absolute(player.currentSrc || player.getAttribute("src") || player.querySelector("source")?.getAttribute("src") || null),
        sources: [...player.querySelectorAll("source")].map((source) => ({ src: absolute(source.getAttribute("src")), type: source.getAttribute("type") })),
        tracks,
        lang: player.closest("[lang]")?.getAttribute("lang") ?? "",
        section: { text: texts.join(" ").replace(/\s+/g, " ").trim().slice(0, maxChars as number), links },
      };
    },
    [path, MAX_SECTION_CHARS] as const,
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
  /** The directory for still pictures, absolute. */
  framesDir: string;
  /** The transcript as WebVTT, absolute. */
  transcriptPath: string;
  /** A path as the result names it: relative to the run. */
  relative: (path: string) => string;
}

/** The text tracks the page names: each file as the server sends it. */
export function readTracks(facts: ElementFacts, fetch: FetchFile, places: ListenPlaces, browsers: BrowserVersions): Promise<Ran<TrackRead[]>> {
  return runMethod("text-tracks", browsers, () =>
    Promise.all(
      facts.tracks.slice(0, MAX_TRACKS).map(async (track, index): Promise<TrackRead> => {
        if (track.src === null) return { ...track, source: "script" };
        const to = places.trackFile(index + 1);
        const fetched = await fetch(track.src, to, { resourceType: "texttrack", maxBytes: MAX_TRACK_BYTES, timeoutMs: TRACK_DOWNLOAD_MS });
        if (!fetched.ok) return { ...track, source: "track", cues: null, reason: fetched.reason };
        return { ...track, source: "track", cues: parseWebVtt(await readFile(to, "utf8")), file: places.relative(to) };
      }),
    ),
  );
}

export interface FileRecord {
  url: string;
  bytes: number;
  sha256: string;
  contentType: string | null;
  truncated: "size" | "time" | null;
}

/** The media file itself, fetched to `file`: what it is, or why it was not read. */
export async function fetchMediaFile(facts: ElementFacts, fetch: FetchFile, file: string, options: { timeoutMs?: number } = {}): Promise<{ notRead: string | null; streams: MediaStreams | null; fileRecord: FileRecord | null }> {
  const blob = facts.src?.startsWith("blob:") || facts.src?.startsWith("mediastream:");
  const fetched: Fetched =
    facts.src === null
      ? { ok: false, reason: "het element noemt geen bron (src of source)" }
      : blob
        ? { ok: false, reason: "het adres is een blob-adres: de speler voedt het element zelf (streaming), er is geen bestand om op te halen" }
        : await fetch(facts.src, file, { resourceType: "media", maxBytes: MAX_MEDIA_BYTES, timeoutMs: options.timeoutMs ?? MEDIA_DOWNLOAD_MS });
  let notRead: string | null = fetched.ok ? null : fetched.reason;
  let streams: MediaStreams | null = null;
  if (fetched.ok) {
    if (/mpegurl|dash\+xml/i.test(fetched.contentType ?? "") || /\.(m3u8|mpd)(\?|$)/i.test(fetched.url)) notRead = "het adres is een afspeellijst voor streaming (HLS of DASH), geen bestand";
    else {
      streams = await probeMedia(file).catch((error: Error) => {
        // Without ffmpeg the methods below say so themselves, each with how to install it.
        if (!(error instanceof Unavailable)) notRead = "het opgehaalde bestand is niet te lezen als audio of video";
        return null;
      });
    }
  }
  const fileRecord = fetched.ok ? { url: fetched.url, bytes: fetched.bytes, sha256: await sha256File(file), contentType: fetched.contentType, truncated: fetched.truncated } : null;
  return { notRead, streams, fileRecord };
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
      const duration = Math.min(MAX_MEDIA_SECONDS, read.durationSeconds ?? sound?.seconds ?? picture?.flashes.secondsMeasured ?? 0);
      const taken = picture ? await stills(file, places.framesDir, stillTimes(duration, picture.sceneChanges, MAX_STILLS, sound?.silences ?? [])) : null;
      return { streams: read, sound, embedded, sceneChanges: picture?.sceneChanges ?? [], flashes: picture?.flashes ?? null, stills: (taken?.stills ?? []).map(({ path, ...still }) => ({ ...still, image: places.relative(path) })), stillsNote: taken?.textNote ?? null };
    },
    limitMs,
  );
}

const stamp = (value: number): string => `${String(Math.floor(value / 3600)).padStart(2, "0")}:${String(Math.floor(value / 60) % 60).padStart(2, "0")}:${(value % 60).toFixed(3).padStart(6, "0")}`;

/** whisper on the fetched file: what is said, with times, also written out as WebVTT. */
export function hearMedia(file: string, work: string, language: string | null, places: ListenPlaces, browsers: BrowserVersions, limitMs = WHISPER_LIMIT_MS): Promise<Ran<Transcript>> {
  return runMethod(
    "whisper",
    browsers,
    async (): Promise<Transcript> => {
      const heard = await transcribe(file, work, language);
      await writeFileAtomic(places.transcriptPath, `WEBVTT\n\n${heard.segments.map((segment) => `${stamp(segment.from)} --> ${stamp(segment.to)}\n${segment.text}\n`).join("\n")}`);
      return heard;
    },
    limitMs,
  );
}

const seconds = (value: number): string => `${Math.round(value * 10) / 10}s`;
const percent = (share: number | null): string => (share === null ? "?" : `${Math.round(share * 100)}%`);
const size = (bytes: number): string => (bytes >= 1024 * 1024 ? `${Math.round((bytes / 1024 / 1024) * 10) / 10} MB` : `${Math.max(1, Math.round(bytes / 1024))} kB`);
export const trackName = (track: { kind: string; language: string | null }): string => `${track.kind} ${track.language || "?"}`;

export interface StillRead extends Omit<Still, "path"> {
  image: string;
  said: string | null;
  notSpoken: string[] | null;
  /** Whether the picture shows the words said at that moment, as burned-in subtitles do; null when nothing is said there or the picture was not read. */
  followsSpeech: boolean | null;
}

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

/** Whether subtitles are likely burned in: most pictures taken during speech show what is said, and not all with the same line, as a slide that is read out does. */
export function likelyBurnedIn(seen: BurnedIn | null): boolean {
  if (!seen) return false;
  const following = seen.lines.filter((line) => line.follows);
  return seen.followSpeech * 2 > seen.duringSpeech && (following.length === 1 || new Set(following.map((line) => line.line)).size > 1);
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
  cut: string[];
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
  const decoded = (ran.methods.find((method) => idOf(method) === "ffmpeg")?.result as Decoded | undefined) ?? null;
  // Words that whisper places where the track is silent were not said: they are kept apart and not compared.
  const silent = (segment: Timed): boolean => (decoded?.sound?.silences ?? []).reduce((sum, silence) => sum + Math.max(0, Math.min(silence.to, segment.to) - Math.max(silence.from, segment.from)), 0) >= 0.8 * (segment.to - segment.from) && segment.to > segment.from;
  const inSilence = recognised ? recognised.segments.filter(silent) : [];
  const said = recognised ? recognised.segments.filter((segment) => !inSilence.includes(segment)) : [];
  const heard = recognised ? { ...recognised, segments: said, words: said.reduce((sum, segment) => sum + words(segment.text).length, 0), text: said.map((segment) => segment.text).join(" ") } : null;
  const unreliable = inSilence.length > 0 ? knownError("whisper", "speech-in-silence")! : null;
  const methods: MethodResult[] = [...ran.methods.filter((method) => idOf(method) === "whisper").map((method) => (unreliable ? { ...method, knownUnreliable: unreliable } : method)), ...(tracks.ok ? [tracks.value] : []), ...ran.methods.filter((method) => idOf(method) === "ffmpeg")];
  const failed: MethodFailure[] = [...ran.failed, ...(tracks.ok ? [] : [tracks.failure])];
  const known = decoded?.streams ?? streams;

  // Subtitles: the tracks of the page and those inside the file, each next to the speech.
  const subtitles = [
    ...pageTracks.filter((track) => (track.kind === "captions" || track.kind === "subtitles") && track.cues !== null).map((track) => ({ track: trackName(track), cues: track.cues! })),
    ...(decoded?.embedded ?? []).filter((track) => track.cues !== null).map((track) => ({ track: `in het bestand ${track.language ?? "?"}`, cues: track.cues! })),
  ];
  const speaks = heard !== null && heard.words >= MIN_SPEECH_WORDS;
  const comparisons: ({ track: string } & SpeechComparison)[] = heard ? subtitles.map((entry) => ({ track: entry.track, ...compareSpeech(heard.segments, entry.cues) })) : [];
  const best = [...comparisons].sort((a, b) => (b.coverage ?? 0) - (a.coverage ?? 0))[0] ?? null;
  const onPage = heard && speaks && facts.section.text !== "" ? compareSpeech(heard.segments, facts.section.text) : null;
  const differences: string[] = [];
  // Whether the file holds subtitles of its own is known once it has been read.
  if (speaks && subtitles.length === 0 && (decoded !== null || failed.some((failure) => idOf(failure) === "ffmpeg"))) {
    // Sound without picture needs its words as text, not as subtitles: there the text around the element is the other source.
    const soundOnly = known ? known.video.length === 0 : facts.tag === "audio";
    // A track the page names but that could not be read is no proof that there are no subtitles.
    const unread = pageTracks.filter((track) => (track.kind === "captions" || track.kind === "subtitles") && track.cues === null);
    if (!soundOnly && unread.length > 0) differences.push(...unread.map((track) => `ondertitelspoor niet gelezen: ${trackName(track)}, ${track.reason ?? "geen reden bekend"}`));
    else if (!soundOnly) differences.push(`whisper hoort spraak (${heard.words} woorden); het element heeft geen ondertitels`);
    else if ((onPage?.coverage ?? 0) < SPEECH_MARGIN) differences.push(`whisper hoort spraak (${heard.words} woorden); het element heeft geen ondertitels en ${onPage ? percent(onPage.coverage) : "niets"} ervan staat in de tekst rond het element`);
  }
  if (speaks && best) {
    if ((best.coverage ?? 1) < SPEECH_MARGIN) differences.push(`${percent(best.coverage)} van de gesproken woorden staat in de ondertitels (${best.track})`);
    if (best.offsetSeconds && Math.abs(best.offsetSeconds.median) > OFFSET_MARGIN_SECONDS) differences.push(`de ondertitels (${best.track}) komen ${seconds(Math.abs(best.offsetSeconds.median))} ${best.offsetSeconds.median > 0 ? "later" : "eerder"} dan de spraak`);
  }
  if (heard && best && best.otherWords >= MIN_SPEECH_WORDS && (best.heard ?? 1) < SPEECH_MARGIN) differences.push(`${percent(best.heard)} van de woorden in de ondertitels (${best.track}) is gehoord`);
  const measured = measuredBy(methods, differences, { failed, pending: input.pending, noOpinion: decoded ? ["ffmpeg: leest het bestand, niet wat er gezegd wordt"] : [] });

  const otherSound = decoded?.sound && heard ? soundWithoutSpeech(decoded.sound, heard.segments) : null;
  const pictures: StillRead[] = (decoded?.stills ?? []).map((still) => ({ ...still, said: heard ? saidAt(heard.segments, still.atSeconds) : null, notSpoken: heard && still.text ? notSpoken(still.text, heard.segments) : null, followsSpeech: heard ? followsSpeech(still, heard.segments) : null }));
  const burnedIn = burnedInOf(pictures);
  const cut = [
    ...(fileRecord?.truncated === "size" ? [`alleen de eerste ${size(MAX_MEDIA_BYTES)} van het bestand opgehaald`] : fileRecord?.truncated === "time" ? [`het ophalen is na ${MEDIA_DOWNLOAD_MS / 1000} seconden gestopt: alleen het begin van het bestand (${size(fileRecord.bytes)})`] : []),
    ...((known?.durationSeconds ?? 0) > MAX_MEDIA_SECONDS ? [`alleen de eerste ${MAX_MEDIA_SECONDS / 60} minuten van ${Math.round(known!.durationSeconds! / 60)} beluisterd en bekeken`] : []),
  ];
  const result = {
    ...measured,
    element: { tag: facts.tag, src: facts.src, sources: facts.sources, lang: facts.lang },
    file: fileRecord,
    notRead,
    streams: known,
    tracks: pageTracks,
    comparisons,
    section: { ...facts.section, comparison: onPage },
    soundWithoutSpeech: otherSound,
    speechInSilence: inSilence,
    stills: pictures,
    burnedIn,
    flashes: decoded?.flashes ? { ...decoded.flashes, note: FLASH_NOTE } : null,
    limits: { maxSeconds: MAX_MEDIA_SECONDS, maxBytes: MAX_MEDIA_BYTES, cut },
    margins: { speech: SPEECH_MARGIN, offsetSeconds: OFFSET_MARGIN_SECONDS },
  };
  const nearby = facts.section.links.filter((link) => ALTERNATIVE_LINK.test(link.text));
  return { measured, differences, heard, decoded, known, pageTracks, comparisons, best, onPage, otherSound, inSilence, unreliable, pictures, burnedIn, cut, nearby, result };
}

/** A temporary directory for the copy of one file, and where its files go. */
export const workFile = (work: string): string => join(work, "media");
