/**
 * The sweep listens to every audio and video file it found, once per file: on the pages of the
 * sample and in the states of the site model. It does what `media <ref> --listen` does in a
 * session, with the same code and the same rules for fetching (`guardedDownload` with the scope
 * of the run, as a session without `--strict` has it). What it found goes to `media/listened.json`,
 * which the dossiers of 1.2.1, 1.2.2, 1.2.3, 1.2.5 and 1.4.2 read (extractor `listening`).
 */
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { decodeMedia, fetchMediaFile, FFMPEG_LIMIT_MS, hearMedia, isStream, languageOf, MAX_MEDIA_BYTES, MEDIA_DOWNLOAD_MS, MIN_SPEECH_WORDS, readTracks, SPEECH_MARGIN, weighListening, WHISPER_LIMIT_MS, workFile, type ElementFacts, type FetchFile, type Listening, type ListenPlaces, type RecordingRecord } from "../instruments/listen-media.ts";
import type { MediaElement, MediaReport } from "../instruments/media.ts";
import { agreementLine } from "../instruments/methods.ts";
import { MAX_MEDIA_SECONDS, notSpoken, words } from "../instruments/methods/listen.ts";
import { idOf, type Ran } from "../instruments/methods/registry.ts";
import { MOMENT_SECONDS, MOMENTS, WHOLE_SECONDS } from "../instruments/record-media.ts";
import { canonicalJson, pageLabels, readJson, sha256 } from "../lib/canonical.ts";
import { evidencePath, MEDIA_FILES, RUN_FILES, writeEvidence } from "../lib/evidence-files.ts";
import { LISTEN_LIMITS } from "../lib/listen-limits.ts";
import { refuseUnderSeal } from "../lib/seal.ts";
import { LONGEST_FAILURE_PAUSE_SECONDS, runBlockade } from "../session/blockade.ts";
import { guardedDownload, scopeForRun, type Guard } from "../session/safety.ts";
import type { SiteStates } from "./modelsweep.ts";
import type { Sample } from "./sample.ts";
import { StreamRecorder } from "./stream-recorder.ts";

/** Raise when what a row holds or how it is measured changes: a row of another version is listened to again. */
export const LISTEN_VERSION = 4;
export const LISTENED_FILE = RUN_FILES.mediaListened.file;

export { LISTEN_LIMITS };

/** Where one file was seen: a page of the sample or a state of the site model. */
export interface MediaPlace {
  page: string | null;
  state: string | null;
  url: string | null;
  /** The window, when it is not the default one (a state captured narrow). */
  viewport: string | null;
  where: string;
  frame: string | null;
  /** The pages an embedded window that is in the sample itself was found on: there it is opened again. */
  embeddedOn?: string[];
  /** The embedded window a state was measured in: `where` is a place in that window. */
  measuredIn?: string;
  autoplay: boolean;
  loop: boolean;
  muted: boolean;
  controls: boolean;
}

/** One file as the dossiers read it: only facts, no judgement. */
export interface ListenedFile {
  /** The address of the file; for a stream, which has none, that of the page or window its player stands in. */
  src: string;
  tag: string;
  seenOn: MediaPlace[];
  /** "listened": fetched and read (also when a tool was missing, see `noAnswer`); "notRead": the file could not be fetched or read; "notExamined": a limit of the sweep or an older measurement left it out. */
  status: "listened" | "notRead" | "notExamined";
  reasonNl?: string;
  key: string;
  /** For a stream: that it was recorded while it played, and which part of it. */
  streamNl?: string;
  /** Set when the recording holds only some moments of the stream. `wordsKnown`: whether subtitles give the words outside them, null when the stream has no sound track. */
  sampled?: { wordsKnown: boolean | null };
  /** What of the stream should have been recorded and was not: the row is no full measurement, and the next sweep tries again. */
  missedNl?: string[];
  /** For a stream: pictures of the player on the page while it played, with what it draws over the picture. */
  playerPictures?: { atSeconds: number; image: string }[];
  durationSeconds?: number | null;
  picture?: boolean | null;
  soundTrack?: boolean | null;
  /** What whisper heard, in the language of the element or page as in `media --listen` (else in the one it chose). `detected` is the language it hears by itself; `languageDiffers` says when that is not the language of the element or page. */
  speech?: { words: number; language: string; detected: string | null; start: string } | null;
  /** The language the page gives the element (two letters), or null. */
  elementLanguage?: string | null;
  languageDiffers?: boolean;
  speechPresent?: boolean | null;
  sound?: { soundSeconds: number; silentSeconds: number; withoutSpeechSeconds: number | null; loudestDb: number | null } | null;
  tracks?: { kind: string; language: string; label: string; cues: number | null; reason?: string }[];
  captionTracks?: number;
  descriptionTracks?: number;
  subtitlesInFile?: number;
  captions?: { track: string; coverage: number | null; heard: number | null; offsetSeconds: number | null } | null;
  pageText?: { coverage: number | null; words: number } | null;
  linksNearby?: { text: string; href: string }[];
  /** Still pictures whose text has words that are said nowhere: what only the picture tells. `alsoNotInPageText` are the words of those that the text around the element does not have either. */
  shownNotSpoken?: { atSeconds: number; image: string; text: string; words: string[]; alsoNotInPageText: string[] }[];
  /** Words in the pictures that stay while the rest of the picture changes (a logo, a watermark, a fixed bar): left out of `shownNotSpoken`. */
  overlayWords?: string[];
  /** Most stills show the words that are said at that moment: subtitles may be burned into the picture. */
  burnedInLikely?: boolean;
  flashesPerSecond?: number | null;
  cut?: string[];
  disagree?: string[];
  methods?: string;
  noAnswer?: string[];
  transcript?: string | null;
  /** The whole result, as `media --listen` gives it. */
  result?: string;
}

export interface Listened {
  version: number;
  method: string;
  limits: typeof LISTEN_LIMITS & { maxSeconds: number; maxBytes: number; downloadMs: number };
  files: ListenedFile[];
}

const METHOD_NL = `Elk audio- en videobestand dat op een pagina van de steekproef of in een toestand uit het sitemodel staat, is één keer opgehaald en beluisterd, met dezelfde code als loep media --listen: whisper schrijft uit wat er gezegd wordt, ffmpeg leest de sporen, de stiltes en stilstaande beelden, en tekstherkenning leest de tekst in die beelden. Gelijke adressen zijn één bestand; seenOn zegt waar het staat. Ophalen gaat onder de regels van een sessie: binnen de scope van de run, een bestand van een andere host alleen als media. Een speler die geen bestand noemt maar een stream afspeelt, is opnieuw geopend waar hij stond, gestart en opgenomen terwijl hij speelde: tot ${WHOLE_SECONDS} seconden helemaal, van een langere stream ${MOMENTS} momenten van ${MOMENT_SECONDS} seconden, verspreid van begin tot eind (streamNl noemt ze). Van elk bestand is hooguit de eerste ${MAX_MEDIA_SECONDS / 60} minuten of ${MAX_MEDIA_BYTES / 1024 / 1024} MB gemeten; spraakherkenning maakt fouten, een verschil onder ${Math.round(SPEECH_MARGIN * 100)}% is geen bevinding.`;

const short = (text: string, length: number): string => (text.length > length ? `${text.slice(0, length - 1)}…` : text);
const round = (value: number | null | undefined): number | null => (typeof value === "number" ? Math.round(value * 100) / 100 : null);

interface MediaOfRun {
  src: string;
  facts: ElementFacts | null;
  tag: string;
  /** Whether it plays a stream: there is no file to fetch, so the player is recorded. */
  stream: boolean;
  /** Set for a player that is hidden and has nothing to play: there is nothing to record until something on the page shows it. */
  waiting: boolean;
  seenOn: MediaPlace[];
}

/** An empty hidden player waits for a visitor: a dialog that gets its film when it opens, a sound that a button plays. */
export const isWaiting = (element: { src: string | null; visible: boolean }): boolean => element.src === null && !element.visible;

/**
 * Every audio and video element of the run, in the order of the sample and then of the states. A file is known by its address.
 * A stream has none that lasts, so it is known by where its player stands and by what the page says about it: the same
 * player on the page and in a state of that page is one stream, and two dialogs that each show their own film are two.
 */
export async function mediaOfRun(runDir: string): Promise<MediaOfRun[]> {
  const files = new Map<string, MediaOfRun>();
  const add = (report: MediaReport | undefined, at: Pick<MediaPlace, "page" | "state" | "url" | "viewport" | "embeddedOn" | "measuredIn">): void => {
    for (const element of report?.elements ?? []) {
      const source = sourceOf(element, at.url);
      const stream = isStream({ src: source });
      const waiting = isWaiting({ src: source, visible: element.visible });
      const src = stream ? (element.frame ?? at.url) : source;
      if (src === null) continue;
      const where = element.path.join(" >>> ");
      const facts = element.listen ? { ...element.listen, src: null, seconds: Math.round(element.durationSeconds ?? 0) } : null;
      // The same empty player on every page of a site is one row.
      const id = waiting ? `${new URL(src).origin} ${where}` : stream ? `${src} ${where} ${facts ? canonicalJson(facts) : `${at.page} ${at.state}`}` : src;
      const place: MediaPlace = { ...at, where, frame: element.frame, autoplay: element.attributes.autoplay, loop: element.loop, muted: element.muted, controls: element.attributes.controls };
      const known = files.get(id);
      if (known) {
        known.seenOn.push(place);
        known.facts ??= element.listen ?? null;
      } else files.set(id, { src, facts: element.listen ?? null, tag: element.tag, stream, waiting, seenOn: [place] });
    }
  };
  const sample = await readJson<Sample>(join(runDir, "sample.json"));
  const items = sample.items ?? [];
  const labels = pageLabels(items.length);
  for (const [index, item] of items.entries()) {
    const path = join(runDir, "pages", item.slug, "facts.json");
    if (!existsSync(path)) continue;
    add((await readJson<{ media?: MediaReport }>(path)).media, { page: labels[index]!, state: null, url: item.url, viewport: null, ...(item.embeddedOn ? { embeddedOn: item.embeddedOn } : {}) });
  }
  const statesPath = join(runDir, "site-states.json");
  const states = existsSync(statesPath) ? await readJson<SiteStates>(statesPath) : null;
  for (const state of states?.states ?? []) {
    const factsFile = state.files?.facts;
    if (!state.reached || !factsFile || !existsSync(join(runDir, factsFile))) continue;
    const viewport = state.viewport && state.viewport.width < 1000 ? `${state.viewport.width} breed` : null;
    add((await readJson<{ media?: MediaReport }>(join(runDir, factsFile))).media, { page: null, state: state.id, url: state.url, viewport, ...(state.frame?.measuredInFrame ? { measuredIn: state.frame.address } : {}) });
  }
  return [...files.values()];
}

/** The address of the file of an element, made absolute against the page; null when it names none. */
function sourceOf(element: MediaElement, pageUrl: string | null): string | null {
  const raw = element.listen?.src ?? element.src;
  if (!raw) return null;
  try {
    return new URL(raw, element.frame ?? pageUrl ?? undefined).href;
  } catch {
    return null;
  }
}

/** The row of one file that was listened to: what the dossiers need, short. */
export function listenedRow(base: Pick<ListenedFile, "src" | "tag" | "seenOn" | "key">, facts: ElementFacts, listening: Listening, files: { transcript: string | null; result: string; recording?: RecordingRecord | undefined }): ListenedFile {
  const { heard, decoded, known, pageTracks, best, onPage, otherSound, pictures, cut, sampledNl, wordsKnown, nearby, measured, differences, result } = listening;
  const notRead = typeof result.notRead === "string" ? result.notRead : null;
  if (notRead) return { ...base, status: "notRead", reasonNl: notRead, result: files.result };
  const sectionAsSpeech = [...(heard?.segments ?? []), { from: 0, to: 0, text: facts.section.text }];
  const overlay = overlayWords(pictures.map((still) => still.text));
  const shown = pictures
    .filter((still) => still.text && (still.notSpoken ?? []).length > 0)
    // A picture with the same text as the one before it says nothing new.
    .filter((still, index, all) => index === 0 || still.text !== all[index - 1]!.text)
    .map((still) => {
      const own = still.notSpoken!.filter((word) => !overlay.has(word));
      return { atSeconds: still.atSeconds, image: still.image, text: short(still.text!, 120), words: own.slice(0, 12), alsoNotInPageText: notSpoken(own.join(" "), sectionAsSpeech).slice(0, 12) };
    })
    .filter((still) => still.words.length > 0);
  const elementLanguage = languageOf(facts);
  // Too few words to speak of a language: whisper names one for music as well.
  const languageDiffers = heard !== null && heard.words >= MIN_SPEECH_WORDS && elementLanguage !== null && !!heard.detected && heard.detected.slice(0, 2).toLowerCase() !== elementLanguage.slice(0, 2);
  return {
    ...base,
    status: "listened",
    ...(sampledNl ? { streamNl: sampledNl } : {}),
    ...(wordsKnown === undefined ? {} : { sampled: { wordsKnown } }),
    ...(files.recording && files.recording.missedNl.length > 0 ? { missedNl: files.recording.missedNl } : {}),
    ...(files.recording && files.recording.onPage.length > 0 ? { playerPictures: files.recording.onPage } : {}),
    durationSeconds: round(known?.durationSeconds),
    picture: known ? known.video.length > 0 : null,
    soundTrack: known ? known.audio.length > 0 : null,
    speech: heard ? { words: heard.words, language: heard.language, detected: heard.detected ?? null, start: short(heard.text, 160) } : null,
    elementLanguage,
    languageDiffers,
    speechPresent: heard ? heard.words >= MIN_SPEECH_WORDS : known && known.audio.length === 0 ? false : null,
    sound: decoded?.sound ? { soundSeconds: decoded.sound.soundSeconds, silentSeconds: decoded.sound.silentSeconds, withoutSpeechSeconds: otherSound ? round(otherSound.reduce((sum, part) => sum + part.to - part.from, 0)) : null, loudestDb: decoded.sound.maxVolumeDb } : null,
    tracks: pageTracks.map((track) => ({ kind: track.kind, language: track.language, label: track.label, cues: track.cues === null ? null : track.cues.length, ...(track.reason ? { reason: track.reason } : {}) })),
    captionTracks: pageTracks.filter((track) => track.kind === "captions" || track.kind === "subtitles").length,
    descriptionTracks: pageTracks.filter((track) => track.kind === "descriptions").length,
    subtitlesInFile: known?.subtitles.length ?? 0,
    captions: best ? { track: best.track, coverage: best.coverage, heard: best.heard, offsetSeconds: best.offsetSeconds?.median ?? null } : null,
    pageText: onPage ? { coverage: onPage.coverage, words: onPage.otherWords } : null,
    ...(nearby.length > 0 ? { linksNearby: nearby.slice(0, 3) } : {}),
    shownNotSpoken: shown,
    ...(overlay.size > 0 ? { overlayWords: [...overlay].slice(0, 12) } : {}),
    burnedInLikely: burnedIn(pictures),
    flashesPerSecond: decoded?.flashes?.quarterOfPicture.perSecond ?? null,
    ...(cut.length > 0 ? { cut } : {}),
    ...(differences.length > 0 ? { disagree: differences } : {}),
    methods: agreementLine(measured),
    ...(measured.failed.length > 0 ? { noAnswer: measured.failed.map((failure) => `${idOf(failure)}: ${failure.kind === "unavailable" ? "niet beschikbaar, " : ""}${short(failure.reason, 140)}`) } : {}),
    transcript: heard ? files.transcript : null,
    result: files.result,
  };
}

/** At least this share of what is said at a still must be in its picture for the still to show what is said. */
const BURNED_IN_SHARE = 0.6;

/**
 * Words that stay in the pictures while the rest changes: a logo, a watermark, a fixed bar. Stills
 * in a row with the same text are one picture (a slide shown for a while). Only with at least three
 * different pictures can code tell an overlay from a slide; then a word in every picture, or in all
 * but one, is left out.
 */
export function overlayWords(texts: (string | null)[]): Set<string> {
  const pictures = texts.filter((text): text is string => !!text).filter((text, index, all) => index === 0 || text !== all[index - 1]);
  if (pictures.length < 3) return new Set();
  const count = new Map<string, number>();
  for (const text of pictures) for (const word of new Set(words(text))) count.set(word, (count.get(word) ?? 0) + 1);
  return new Set([...count].filter(([, n]) => n >= pictures.length - 1).map(([word]) => word));
}

/** Whether most stills show the words said at that moment: subtitles burned into the picture. */
export function burnedIn(pictures: { text: string | null; said: string | null }[]): boolean {
  const compared = pictures.filter((still) => still.text && still.said);
  if (compared.length === 0) return false;
  const showing = compared.filter((still) => {
    const said = [...new Set(words(still.said!).filter((word) => word.length >= 3))];
    return said.length > 0 && 1 - notSpoken(still.said!, [{ from: 0, to: 0, text: still.text! }]).length / said.length >= BURNED_IN_SHARE;
  });
  return showing.length > compared.length / 2;
}

/** A cut that came from time, not from the file: fetching or a tool ran out of it, so another sweep may get further. */
const TIME_CUT = /seconden gestopt|kreeg niet meer dan/;

const WAITING_NL = "de speler is verborgen en heeft nog niets om af te spelen: iets op de pagina geeft hem pas een video of geluid. Zoek die knop, open hem in een sessie en meet het element dan met loep media <ref> --listen";
const NO_FACTS_NL = "van dit element zijn het adres van de ondertitels en de tekst eromheen niet vastgelegd: een meting van een eerdere versie van loep, of het element was niet uit te lezen. Draai collect opnieuw, of meet het element met loep media <ref> --listen";

/**
 * Listen to every file of the run once. A row from an earlier sweep with the same key is kept
 * unless `fresh`. Returns the rows as written.
 */
export async function listenToRunMedia(runDir: string, options: { fresh?: boolean; limits?: Partial<typeof LISTEN_LIMITS>; say?: (line: string) => void } = {}): Promise<Listened> {
  const limits = { ...LISTEN_LIMITS, ...options.limits };
  const found = await mediaOfRun(runDir);
  const path = join(runDir, LISTENED_FILE);
  const before = !options.fresh && existsSync(path) ? await readJson<Listened>(path).catch(() => null) : null;
  // Only a row that was listened to in full is kept: a file that could not be fetched, a tool that gave no answer, or one that ran out of time is tried again.
  const kept = new Map((before?.version === LISTEN_VERSION ? before.files : []).filter((row) => row.status === "listened" && !row.noAnswer && !row.missedNl && !(row.cut ?? []).some((line) => TIME_CUT.test(line)) && !(row.tracks ?? []).some((track) => track.reason)).map((row) => [row.key, row]));
  const started = Date.now();
  let bytes = 0;
  const rows: ListenedFile[] = [];
  const scope = found.length > 0 ? await scopeForRun(runDir, {}) : null;
  const guard: Guard = { blocked: [], outsideScopeLoaded: {} };
  const streams = new StreamRecorder(runDir);
  try {
    for (const [index, entry] of found.entries()) {
      const key = sha256(canonicalJson({ version: LISTEN_VERSION, src: entry.src, facts: entry.stream && entry.facts ? { ...entry.facts, src: null, where: entry.seenOn[0]!.where, state: entry.seenOn[0]!.state } : entry.facts }));
      const base = { src: entry.src, tag: entry.tag, seenOn: entry.seenOn, key };
      const old = kept.get(key);
      if (old) {
        rows.push({ ...old, seenOn: entry.seenOn });
        continue;
      }
      const left = limits.runMs - (Date.now() - started);
      const reasonNl = entry.waiting
        ? WAITING_NL
        : !entry.facts
        ? NO_FACTS_NL
        : index >= limits.maxFiles
          ? `de veegronde beluistert hooguit ${limits.maxFiles} verschillende bestanden; dit is nummer ${index + 1}`
          : left < limits.leastMs
            ? `de tijd voor beluisteren in deze veegronde (${Math.round(limits.runMs / 60_000)} minuten) was op`
            : bytes >= limits.runBytes
              ? `de veegronde haalt hooguit ${Math.round(limits.runBytes / 1024 / 1024)} MB aan audio en video op, en dat was bereikt`
              : null;
      if (reasonNl !== null || !entry.facts) {
        rows.push({ ...base, status: "notExamined", reasonNl: reasonNl ?? NO_FACTS_NL });
        continue;
      }
      const dir = join(runDir, "media", `${String(index + 1).padStart(2, "0")}-${sha256(entry.src).slice(0, 8)}`);
      refuseUnderSeal(dir);
      await rm(dir, { recursive: true, force: true });
      await mkdir(dir, { recursive: true });
      const places: ListenPlaces = { trackFile: (n) => join(dir, `track-${n}.vtt`), playerPicture: (n) => join(dir, `speler-${n}.png`), framesDir: join(dir, "frames"), transcriptPath: join(dir, "transcript.vtt"), relative: (file) => relative(runDir, file) };
      const blockade = runBlockade()?.blockade;
      const referer = entry.seenOn[0]?.url ?? null;
      const fetch: FetchFile = async (url, to, limit) => {
        await blockade?.pause(url, LONGEST_FAILURE_PAUSE_SECONDS);
        return guardedDownload(scope!, guard, url, to, { ...limit, ...(referer ? { headers: async () => ({ referer }) } : {}), blockade });
      };
      const work = await mkdtemp(join(tmpdir(), "loep-listen-"));
      const fileStart = Date.now();
      try {
        const fileLimit = Math.min(limits.fileMs, left);
        const file = workFile(work);
        const fetched = await fetchMediaFile(entry.facts, fetch, streams.at(entry.seenOn[0]!), file, places, { timeoutMs: Math.min(MEDIA_DOWNLOAD_MS, fileLimit) });
        const { facts } = fetched;
        const tracks = await readTracks(facts, fetch, places, {});
        bytes += fetched.fileRecord?.bytes ?? 0;
        const answers: Ran<unknown>[] = [];
        if (fetched.notRead === null) {
          const rest = Math.max(10_000, fileLimit - (Date.now() - fileStart));
          const hearing = fetched.streams === null || fetched.streams.audio.length > 0;
          answers.push(...(await Promise.all([decodeMedia(file, work, places, {}, Math.min(FFMPEG_LIMIT_MS, rest)), ...(hearing ? [hearMedia(file, work, languageOf(facts), places, {}, fetched.fileRecord?.recording?.moments, Math.min(WHISPER_LIMIT_MS, rest))] : [])])));
        }
        const listening = weighListening({ facts, tracks, answers, pending: [], notRead: fetched.notRead, streams: fetched.streams, fileRecord: fetched.fileRecord });
        const resultFile = evidencePath(dir, MEDIA_FILES, "listen");
        await writeEvidence(dir, MEDIA_FILES, "listen", listening.result);
        const row = listenedRow(base, facts, listening, { transcript: existsSync(places.transcriptPath) ? relative(runDir, places.transcriptPath) : null, result: relative(runDir, resultFile), recording: fetched.fileRecord?.recording });
        // A file that was cut off by the time of this sweep says so, as a cut.
        const timedOut = listening.measured.failed.filter((failure) => failure.kind === "timeout").map((failure) => `${idOf(failure)} kreeg niet meer dan ${Math.round(Math.min(limits.fileMs, left) / 60_000)} minuten voor dit bestand`);
        rows.push(timedOut.length > 0 ? { ...row, cut: [...(row.cut ?? []), ...timedOut] } : row);
        options.say?.(`media ${entry.src} ${row.status}${row.reasonNl ? ` (${row.reasonNl})` : ""}`);
      } finally {
        await rm(work, { recursive: true, force: true });
      }
    }
  } finally {
    await streams.close();
  }
  const listened: Listened = { version: LISTEN_VERSION, method: METHOD_NL, limits: { ...limits, maxSeconds: MAX_MEDIA_SECONDS, maxBytes: MAX_MEDIA_BYTES, downloadMs: MEDIA_DOWNLOAD_MS }, files: rows };
  if (found.length > 0 || existsSync(path)) {
    refuseUnderSeal(join(runDir, "media"));
    await writeEvidence(runDir, RUN_FILES, "mediaListened", listened);
    if (guard.blocked.length > 0) await writeEvidence(runDir, RUN_FILES, "mediaBlocked", guard.blocked);
  }
  return listened;
}
