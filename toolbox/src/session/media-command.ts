import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { burnedInNl, decodeMedia, elementFactsIn, fetchMediaFile, hearMedia, languageOf, readTracks, trackName, weighListening, workFile, type FetchFile, type ListenPlaces } from "../instruments/listen-media.ts";
import { mediaReport, type MediaElement } from "../instruments/media.ts";
import type { Timed } from "../instruments/methods/listen.ts";
import type { Ran } from "../instruments/methods/registry.ts";
import { recordMedia } from "../instruments/record-media.ts";
import { UsageError, type Context, type Handler, type Options, type Outcome } from "./commands.ts";
import { browsersOf, methodLines, short, withBackground, type Slow } from "./opinions.ts";
import { guardedDownload } from "./safety.ts";
import { isNotMeasured } from "../lib/not-measured.ts";

const line = (element: MediaElement): string => {
  const facts = [
    element.attributes.autoplay ? "autoplay" : null,
    element.loop ? "loop" : null,
    element.attributes.controls ? "controls" : "geen controls",
    element.muted ? "gedempt" : `volume ${element.volume}`,
    element.durationSeconds === null ? "duur onbekend" : `${element.durationSeconds}s`,
    element.audioTrack === null ? "geluidsspoor onbekend" : element.audioTrack ? "geluidsspoor" : "geen geluidsspoor",
    element.playingAfterLoad ? (isNotMeasured(element.timeAdvances) ? `speelt volgens de browser; ${element.timeAdvances.reasonNl}` : element.timeAdvances ? "speelt" : "speelt volgens de browser, tijd loopt niet") : "speelt niet",
    element.textTracks.length > 0 ? `sporen: ${element.textTracks.map((track) => `${track.kind} ${track.language || "?"}`).join(", ")}` : "geen tekstsporen",
    element.ownControls ? "eigen bediening zichtbaar" : element.pageControls.length > 0 ? `mogelijke knoppen: ${element.pageControls.map((control) => `${control.tag} "${control.text}" (${control.relation})`).join(", ")}` : "geen knop gevonden die het stopt of dempt",
  ].filter(Boolean);
  return `${element.tag} ${element.path.join(" >>> ")}${element.frame ? ` in venster ${element.frame}` : ""}: ${facts.join("; ")}`;
};

/**
 * Audio and video in the current state: every element, or the one given. Only reads: nothing
 * is started or stopped, so the knobs that may stop a sound are named, not tried. An agent
 * that wants to know tries one with `click` and asks again.
 */
export const media: Handler = async (context, _args, options) => {
  if (options.listen === true) return listen(context, options);
  const report = await mediaReport(context.surface.page, context.target ? { target: context.target.path } : {});
  if (context.target && report.elements.length === 0) throw new Error("dit element is geen audio of video");
  return {
    result: report,
    print: {
      elements: report.elements.length,
      media: report.elements.map(line),
      ...(report.framesNotInspected.length > 0 ? { framesNotInspected: report.framesNotInspected.map((frame) => frame.address) } : {}),
      note: report.elements.length > 0 ? "gelezen na het laden en na drie seconden; of het hier speelt hangt ook van de browser af, de code en het bestand niet" : "geen audio of video in deze toestand",
    },
  };
};

// ---------------------------------------------------------------------------------- listen

export { OFFSET_MARGIN_SECONDS, SPEECH_MARGIN } from "../instruments/listen-media.ts";

/** How long the command waits for listening and looking before it returns with what there is. */
const LISTEN_GRACE_MS = 20_000;
/** What the word error rate in an answer is and is not: said with every answer that shows one. */
const WER_NOTE = "WER is de gangbare woordfoutmaat: (vervangen + weggelaten + ingevoegd) gedeeld door het aantal gesproken woorden, met de herkende spraak als referentie. De spraakherkenning maakt zelf fouten: het getal is een bovengrens voor het verschil tussen spraak en ondertitels, geen oordeel";

const seconds = (value: number): string => `${Math.round(value * 10) / 10}s`;
const percent = (share: number | null): string => (share === null ? "?" : `${Math.round(share * 100)}%`);
const some = <T>(items: T[], line: (item: T) => string, max = 3): string[] => [...items.slice(0, max).map(line), ...(items.length > max ? [`(+${items.length - max})`] : [])];
const piece = (timed: Timed): string => `${seconds(timed.from)}-${seconds(timed.to)} "${short(timed.text, 70)}"`;

/**
 * Listen to and look at one audio or video element: fetch its file under the rules of the
 * session, or record what its player plays when that is a stream, read its tracks, write out what is said, put that next to the subtitles and the
 * text around the element, and for a video take still pictures and count flashes. Facts for
 * whoever judges; the judgement is not made here. The sweep does the same once per file (`listenToRunMedia`).
 */
async function listen(context: Context, options: Options): Promise<Outcome> {
  const { surface, images, env } = context;
  if (!context.target) throw new UsageError("media --listen vraagt een ref van een audio- of video-element: media <ref> --listen");
  const started = Date.now();
  const found = await elementFactsIn(context.surface.page, context.target.path);
  if (!found) throw new Error("het element is van de pagina verdwenen");
  if (found.tag !== "audio" && found.tag !== "video") throw new Error(`dit element is geen audio of video${found.tag === "iframe" ? ": geef het nummer van de audio of video in het ingesloten venster (look en find tonen die)" : ""}`);
  const browsers = browsersOf(context);
  const place = context.target.path.join(" >>> ");
  const work = await mkdtemp(join(tmpdir(), "loep-media-"));
  const agent = await surface.page.evaluate(() => navigator.userAgent).catch(() => ""); // empty: the file is then asked for without the name of the browser
  const headers = async (url: string): Promise<Record<string, string>> => {
    const cookies = await surface.context.cookies(url);
    return { referer: surface.page.url(), ...(agent ? { "user-agent": agent } : {}), ...(cookies.length > 0 ? { cookie: cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join("; ") } : {}) };
  };
  const fetch: FetchFile = (url, to, limits) => guardedDownload(env.scope, surface.guard, url, to, { ...limits, headers, blockade: env.blockade });
  const places: ListenPlaces = { trackFile: (index) => images.file(`-track-${index}.vtt`), playerPicture: (index) => images.file(`-speler-${index}.png`), framesDir: images.dir("frames").absolute, transcriptPath: images.file("-transcript.vtt"), relative: (path) => images.relative(path) };

  const { target } = context;
  const file = workFile(work);
  // A stream has no file: the player is recorded while it plays, and its tracks are read as they were then.
  const { facts, notRead, streams, fileRecord } = await fetchMediaFile(found, fetch, (to, pictureAt) => recordMedia(surface.page, target.path, to, pictureAt), file, places);
  const tracks = await readTracks(facts, fetch, places, browsers);
  const language = languageOf(facts);

  // The temporary copy goes when nothing reads it any more.
  let readers = 0;
  const release = (): void => void (--readers <= 0 && rm(work, { recursive: true, force: true }).catch(() => undefined));
  const begun = new Set<string>();
  const reading = <T>(id: string, task: () => Promise<Ran<T>>): (() => Promise<Ran<T>>) => {
    readers++;
    return () => {
      begun.add(id);
      return task().finally(release);
    };
  };
  const slows: Slow[] = [];
  if (notRead === null && context.services?.jobs) {
    const detail = `${place}|${fileRecord?.sha256 ?? ""}|${language ?? "auto"}`;
    slows.push({ id: "ffmpeg", detail, graceMs: LISTEN_GRACE_MS, work: reading("ffmpeg", () => decodeMedia(file, work, places, browsers)) });
    if (streams === null || streams.audio.length > 0) slows.push({ id: "whisper", detail, graceMs: LISTEN_GRACE_MS, work: reading("whisper", () => hearMedia(file, work, language, places, browsers, fileRecord?.recording?.moments)) });
  }
  // A slow download has used up the time a command may take: what is still running then comes with `wait`.
  const late = Date.now() - started > 10_000;
  const outcome = await withBackground(context, "media", late ? { ...options, wait: false } : options, slows.map((slow) => (late ? { ...slow, graceMs: 3000 } : slow)), (answers, pending) => {
    const { measured, differences, heard, decoded, known, pageTracks, comparisons, best, onPage, otherSound, inSilence, unreliable, pictures, burnedIn, cut, sampledNl, nearby, result } = weighListening({ facts, tracks, answers, pending, notRead, streams, fileRecord });
    const flashes = decoded?.flashes;
    const print: Record<string, unknown> = {
      media: `${facts.tag}${known ? ` ${known.durationSeconds === null ? "duur onbekend" : seconds(known.durationSeconds)}; ${[...known.video.map((track) => `beeld ${track.codec} ${track.width}x${track.height}`), ...known.audio.map((track) => `geluid ${track.codec}${track.language ? ` ${track.language}` : ""}`), ...known.subtitles.map((track) => `ondertitels in het bestand${track.language ? ` ${track.language}` : ""}`)].join(", ") || "geen sporen"}` : ""}`,
      ...(notRead ? { notRead } : {}),
      ...(cut.length > 0 ? { cut } : {}),
      ...(sampledNl ? { stream: sampledNl } : {}),
      ...(fileRecord?.recording && fileRecord.recording.onPage.length > 0 ? { player: fileRecord.recording.onPage.map((picture) => `${seconds(picture.atSeconds)} ${picture.image}`) } : {}),
      tracks: pageTracks.length === 0 ? "geen track bij het element" : pageTracks.map((track) => `${trackName(track)}: ${track.cues === null ? `niet gelezen, ${track.reason}` : `${track.cues.length} cues`}`),
      ...(heard ? { speech: heard.words === 0 ? `geen spraak herkend${heard.sounds.length > 0 ? `; whisper noteert ${[...new Set(heard.sounds.map((sound) => sound.text))].slice(0, 3).join(" ")}` : ""}` : `${heard.words} woorden in ${heard.segments.length} stukken (${heard.language}${heard.languageFrom === "detected" ? ", door whisper gekozen" : ""}): "${short(heard.text, 100)}"` } : {}),
      ...(decoded?.sound ? { sound: `${seconds(decoded.sound.soundSeconds)} geluid, ${seconds(decoded.sound.silentSeconds)} stil${otherSound ? `, ${seconds(otherSound.reduce((sum, part) => sum + part.to - part.from, 0))} geluid zonder spraak` : ""}; luidst ${decoded.sound.maxVolumeDb} dB` } : decoded && decoded.streams.audio.length === 0 ? { sound: "geen geluidsspoor in het bestand" } : {}),
      ...(comparisons.length > 0 ? { captions: comparisons.map((entry) => `${entry.track}: ${percent(entry.coverage)} van ${entry.spokenWords} gesproken woorden in de ondertitels, ${percent(entry.heard)} van de ondertitels gehoord${entry.offsetSeconds ? `, verschuiving ${entry.offsetSeconds.median}s (tot ${entry.offsetSeconds.largest}s)` : ""}${entry.wordErrors ? `, WER ${percent(entry.wordErrors.rate)} (${entry.wordErrors.substituted} vervangen, ${entry.wordErrors.omitted} weggelaten, ${entry.wordErrors.inserted} ingevoegd)` : ""}`), werNote: WER_NOTE } : {}),
      ...(best && best.uncovered.length > 0 ? { speechWithoutCaption: some(best.uncovered, piece) } : {}),
      ...(best && best.unheard.length > 0 ? { captionNotHeard: some(best.unheard, piece) } : {}),
      ...(onPage ? { pageText: `${percent(onPage.coverage)} van de gesproken woorden staat in de tekst rond het element (${onPage.otherWords} woorden)${onPage.uncovered.length > 0 ? `; niet: ${some(onPage.uncovered, piece, 2).join(" ")}` : ""}` } : {}),
      ...(nearby.length > 0 ? { linksNearby: some(nearby, (link) => `${link.text} -> ${link.href.slice(0, 80)}`) } : {}),
      // A picture that shows the same text as the one before it is named, its text is not printed again.
      ...(pictures.length > 0 ? { stills: pictures.map((still, index) => `${seconds(still.atSeconds)} ${still.image}${!still.text ? "" : still.text === pictures[index - 1]?.text ? " zelfde tekst" : ` tekst "${short(still.text, 80)}"${still.notSpoken && still.notSpoken.length > 0 ? ` niet uitgesproken: ${still.notSpoken.slice(0, 8).join(" ")}` : ""}`}${still.said && still.said !== pictures[index - 1]?.said ? ` gezegd "${short(still.said, 60)}"` : ""}`) } : {}),
      ...(burnedIn ? { burnedIn: burnedInNl(burnedIn) } : {}),
      ...(decoded?.stillsNote ? { stillsNote: decoded.stillsNote } : {}),
      ...(flashes ? { flashes: `${flashes.quarterOfPicture.perSecond} per seconde over een kwart van het beeld${flashes.quarterOfPicture.atSeconds !== null ? ` (rond ${seconds(flashes.quarterOfPicture.atSeconds)})` : ""}, ${flashes.anyPart.perSecond} in een deel${flashes.anyPart.atSeconds !== null ? ` (rond ${seconds(flashes.anyPart.atSeconds)})` : ""}; benadering, geen gecertificeerde analyse` } : {}),
      ...(heard ? { transcript: images.relative(places.transcriptPath) } : {}),
      ...(inSilence.length > 0 ? { speechInSilence: some(inSilence, piece, 2) } : {}),
      ...methodLines(measured, unreliable ? [`whisper: ${unreliable}`] : []),
      ...(differences.length > 0 ? { disagree: differences } : {}),
    };
    return { result, print };
  });
  // A method whose answer was already there did not run: it does not hold the copy either.
  for (const slow of slows) if (!begun.has(slow.id)) release();
  if (slows.length === 0) await rm(work, { recursive: true, force: true }).catch(() => undefined);
  return outcome;
}
