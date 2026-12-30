import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser } from "playwright";
import { startFixture, type FixtureServer } from "../fixtures/serve.ts";
import { INPAGE_PATH, launchBrowser, loadSampled } from "../src/browser/session.ts";
import { listenedRow, listenToRunMedia, mediaOfRun, overlayWords, type Listened, type ListenedFile } from "../src/commands/listen-media.ts";
import { burnedInOf, likelyBurnedIn, weighListening } from "../src/instruments/listen-media.ts";
import { collectFacts } from "../src/instruments/facts.ts";
import { binary, methodById } from "../src/instruments/methods/registry.ts";
import { listening } from "../src/lib/listening-evidence.ts";
import { followsSpeech, saidAt, type Timed } from "../src/instruments/methods/listen.ts";
import type { RunData } from "../src/lib/rundata.ts";
import { tempDir } from "./temp-dir.ts";

let fixture: FixtureServer;
let browser: Browser;
let root: string;

before(async () => {
  root = tempDir("loep-listen-sweep-");
  fixture = await startFixture({ ports: { defect: 0, clean: 0, thirdParty: 0 }, logFile: join(root, "server.log") });
  browser = await launchBrowser();
});

after(async () => {
  await browser.close();
  await fixture.close();
  rmSync(root, { recursive: true, force: true });
});

// The video page twice: the same file on two pages is listened to once.
const PAGES = ["/", "/raadsvergadering.html", "/nieuws/nieuwe-fietsenstalling.html", "/raadsvergadering.html?nogmaals"];
const CRITERIA = ["1.2.1", "1.2.2", "1.2.3", "1.2.5", "1.4.2"];

/** A run of one variant with the facts of the pages, as `collect` writes them. */
async function runOf(variant: "defect" | "clean"): Promise<string> {
  const origin = fixture.origins[variant];
  const run = join(root, variant);
  const items = PAGES.map((path, index) => ({ url: `${origin}${path}`, slug: `p${index + 1}` }));
  mkdirSync(run, { recursive: true });
  writeFileSync(join(run, "inventory.json"), JSON.stringify({ origin, baseUrl: `${origin}/`, pages: items.map((item) => ({ url: item.url })), notFoundProbe: `${origin}/bestaat-niet` }));
  writeFileSync(join(run, "sample.json"), JSON.stringify({ method: "fixed-list", seed: "", populationSize: items.length, note: "", items }));
  for (const item of items) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await context.addInitScript({ path: INPAGE_PATH });
    try {
      const { page } = await loadSampled(await context.newPage(), item);
      mkdirSync(join(run, "pages", item.slug), { recursive: true });
      writeFileSync(join(run, "pages", item.slug, "facts.json"), JSON.stringify(await collectFacts(page)));
    } finally {
      await context.close();
    }
  }
  return run;
}

type Row = Record<string, unknown> & { file: string; signalsNl?: string[]; status: string; tracksNotReadNl?: string[] };
const rowsOf = (listened: Listened, criterion: string): Row[] => (listening({ listened } as unknown as RunData, criterion).files as Row[]) ?? [];
const fileOf = (rows: Row[], name: string): Row | undefined => rows.find((row) => row.file.endsWith(`/media/${name}`));

test("the sweep listens to every media file once, and the dossiers of 1.2.1, 1.2.2, 1.2.3, 1.2.5 and 1.4.2 get what it heard (#841)", async (context) => {
  if (!(await binary("ffmpeg")).available) return context.skip("geen ffmpeg op deze machine");
  if (!(await binary("whisper")).available) return context.skip("geen whisper.cpp of geen model op deze machine");
  const defect = await runOf("defect");
  const clean = await runOf("clean");

  // A limit of the sweep leaves a file out with the reason, and fetches nothing.
  const capped = await listenToRunMedia(defect, { limits: { maxFiles: 0 } });
  assert.ok(capped.files.length > 0 && capped.files.every((row) => row.status === "notExamined" && /hooguit 0 verschillende bestanden/.test(row.reasonNl ?? "")), JSON.stringify(capped.files));
  assert.match(String(rowsOf(capped, "1.2.2")[0]?.reasonNl), /hooguit 0/);

  const lindewaard = await listenToRunMedia(defect);
  const berkenveen = await listenToRunMedia(clean);
  // One row per file: the video on two pages is one file, seen on both.
  assert.deepEqual(lindewaard.files.map((row) => row.src.split("/").at(-1)), ["melodie.ogg", "raadsvergadering.webm", "speler.html?film=raad", "gesprek.ogg", "speler.html?film=stalling"]);
  assert.deepEqual(lindewaard.files[1]!.seenOn.map((seen) => seen.page), ["P2", "P4"]);
  // A player with a stream has no file: it is recorded, once for the two pages it stands on (#505).
  assert.deepEqual(lindewaard.files[2]!.seenOn.map((seen) => seen.page), ["P2", "P4"]);
  const stream = (rows: Row[], film: string): Row | undefined => rows.find((row) => row.file.endsWith(`film=${film}`));
  assert.ok(stream(rowsOf(lindewaard, "1.2.2"), "stalling")?.signalsNl!.some((signal) => /het element heeft geen ondertitels/.test(signal)));
  for (const criterion of ["1.2.3", "1.2.5"]) assert.ok(stream(rowsOf(lindewaard, criterion), "stalling")?.signalsNl!.some((signal) => signal.startsWith("kandidaat: ")), criterion);
  assert.ok(lindewaard.files.every((row) => row.status === "listened" && existsSync(join(defect, row.result!))), JSON.stringify(lindewaard.files.map((row) => row.status)));

  // Lindewaard: each key defect has a row with a signal in its own dossier.
  const gesprek = fileOf(rowsOf(lindewaard, "1.2.1"), "gesprek.ogg");
  assert.ok(gesprek && gesprek.signalsNl!.length === 1 && /^spraak \(\d+ woorden\) waarvan \d+% in de tekst rond het element staat/.test(gesprek.signalsNl![0]!), JSON.stringify(gesprek));
  const ondertitels = fileOf(rowsOf(lindewaard, "1.2.2"), "raadsvergadering.webm");
  assert.ok(ondertitels && ondertitels.signalsNl!.some((signal) => /het element heeft geen ondertitels\. Dat tekstherkenning/.test(signal)), JSON.stringify(ondertitels));
  for (const criterion of ["1.2.3", "1.2.5"]) {
    const video = fileOf(rowsOf(lindewaard, criterion), "raadsvergadering.webm");
    assert.ok(video && video.signalsNl!.some((signal) => /^kandidaat: op .* tekst in beeld .* aangenomen.*\. Open het beeld \(media\/.*\.png\)/.test(signal)), `${criterion}: ${JSON.stringify(video)}`);
  }
  const melodie = fileOf(rowsOf(lindewaard, "1.4.2"), "melodie.ogg");
  assert.ok(melodie && /^start vanzelf .* en herhaalt \(loop\)$/.test(melodie.signalsNl![0]!), JSON.stringify(melodie));
  // A criterion gets only its own files: the sound fragment is no video, the video no sound fragment.
  assert.equal(fileOf(rowsOf(lindewaard, "1.2.2"), "gesprek.ogg"), undefined);
  assert.equal(fileOf(rowsOf(lindewaard, "1.2.1"), "raadsvergadering.webm"), undefined);

  // Berkenveen: the same files, done well, give no signal at all.
  for (const criterion of CRITERIA) for (const row of rowsOf(berkenveen, criterion)) assert.deepEqual(row.signalsNl, [], `${criterion}: ${JSON.stringify(row)}`);
  assert.ok(rowsOf(berkenveen, "1.2.2").length === 3 && rowsOf(berkenveen, "1.2.1").length === 1);

  // What whisper hears by itself is the Dutch of the page.
  assert.equal(lindewaard.files[1]!.speech?.detected, "nl");
  assert.ok(lindewaard.files.every((row) => row.languageDiffers === false), JSON.stringify(lindewaard.files.map((row) => [row.speech?.language, row.elementLanguage])));

  // A second sweep keeps what it heard: nothing is fetched or listened to again.
  const started = Date.now();
  const again = await listenToRunMedia(defect);
  assert.deepEqual(again.files.map((row) => row.key), lindewaard.files.map((row) => row.key));
  assert.ok(Date.now() - started < 3000, `${Date.now() - started} ms`);
  // A row where a tool gave no answer is tried again, a row listened to in full is not.
  const stored = JSON.parse(readFileSync(join(defect, "media", "listened.json"), "utf8")) as Listened;
  stored.files[0] = { ...stored.files[0]!, noAnswer: ["whisper: geen antwoord binnen de tijd"], durationSeconds: -1 };
  // A cut by time and a track that could not be read are tried again too.
  stored.files[1] = { ...stored.files[1]!, cut: ["het ophalen is na 30 seconden gestopt: alleen het begin van het bestand (1 MB)"], durationSeconds: -1 };
  stored.files[2] = { ...stored.files[2]!, tracks: [{ kind: "captions", language: "nl", label: "", cues: null, reason: "de server antwoordt met 429" }], durationSeconds: -1 };
  writeFileSync(join(defect, "media", "listened.json"), JSON.stringify(stored));
  const retried = await listenToRunMedia(defect);
  assert.equal(retried.files[0]!.durationSeconds, lindewaard.files[0]!.durationSeconds, "the failed row was listened to again");
  assert.equal(retried.files[0]!.noAnswer, undefined);
  assert.deepEqual(retried.files.map((row) => row.durationSeconds), lindewaard.files.map((row) => row.durationSeconds), "every row with a failure was listened to again");
  assert.deepEqual(fixture.writes(), []);
});

test("a run whose facts are older than listening, or that has no listening, says so in the dossier", async () => {
  const run = tempDir("loep-listen-old-");
  try {
    const url = "https://voorbeeld.example/video.html";
    writeFileSync(join(run, "inventory.json"), JSON.stringify({ origin: "https://voorbeeld.example", baseUrl: "https://voorbeeld.example/", pages: [{ url }] }));
    writeFileSync(join(run, "sample.json"), JSON.stringify({ items: [{ url, slug: "video" }] }));
    mkdirSync(join(run, "pages", "video"), { recursive: true });
    const element = { frame: null, tag: "video", path: ["main > video"], src: "/film.mp4", attributes: { autoplay: false, loop: false, controls: true, muted: false, preload: null }, loop: false, muted: false };
    writeFileSync(join(run, "pages", "video", "facts.json"), JSON.stringify({ media: { note: "", elements: [element], framesNotInspected: [] } }));
    const listened = await listenToRunMedia(run);
    const row: ListenedFile = listened.files[0]!;
    assert.equal(row.src, "https://voorbeeld.example/film.mp4");
    assert.equal(row.status, "notExamined");
    assert.match(row.reasonNl!, /Draai collect opnieuw, of meet het element met loep media <ref> --listen$/);
    assert.deepEqual(rowsOf(listened, "1.2.2").map((entry) => entry.status), ["notExamined"]);
    assert.equal(rowsOf(listened, "1.4.2").length, 0, "no autoplay, no row for 1.4.2");
    assert.deepEqual(listening({} as RunData, "1.2.2"), { examined: false, note: "In deze run zijn audio en video niet beluisterd: de run is van voor dit deel van de veegronde. `loep media <ref> --listen` meet één element." });
  } finally {
    rmSync(run, { recursive: true, force: true });
  }
});

test("words that stay while the picture changes are an overlay, a slide shown the whole time is not; pictures that follow the speech are burned-in subtitles", () => {
  // The same slide in every still: code cannot tell it from an overlay, so nothing is left out.
  assert.deepEqual([...overlayWords(["Agenda Begroting 14 voor", "Agenda Begroting 14 voor", "Agenda Begroting 14 voor"])], []);
  // Two slides of three stills each are two pictures: their words stay.
  assert.deepEqual([...overlayWords(["Agenda Opening Begroting", "Agenda Opening Begroting", "Agenda Opening Begroting", "Stemming 14 voor 5 tegen", "Stemming 14 voor 5 tegen", "Stemming 14 voor 5 tegen"])], []);
  // A logo on four different slides, and one the logo was off for once.
  assert.deepEqual([...overlayWords(["Logo Agenda", "Logo Agenda", "Logo Opening", "Logo Stemming", "Begroting"])], ["logo"]);
  // A logo in every still while the rest changes.
  assert.deepEqual([...overlayWords(["Gemeentelogo Welkom", "Gemeentelogo Agenda", "Gemeentelogo Stemming", null])].sort(), ["gemeentelogo"]);
  // Two of three stills is more than half.
  assert.deepEqual([...overlayWords(["NOS Stemming", "NOS Agenda", "Begroting"])], ["nos"]);
  const still = (atSeconds: number, text: string, lowerText = "") => ({ atSeconds, image: `${atSeconds}.png`, text, lowerText });
  const seenIn = (stills: ReturnType<typeof still>[], speech: Timed[]) => burnedInOf(stills.map((entry) => ({ ...entry, said: saidAt(speech, entry.atSeconds), followsSpeech: followsSpeech(entry, speech) })));
  const speech = [{ from: 0, to: 4, text: "Welkom bij de raadsvergadering" }, { from: 6, to: 16, text: "De raad stemt in met de begroting voor volgend jaar en daarna spreken wij over het nieuwe zwembad" }, { from: 19, to: 22, text: "Goedemiddag allemaal" }];
  // Subtitles anywhere in the picture, read from the whole of it.
  assert.equal(likelyBurnedIn(seenIn([still(2, "Welkom bij de raadsvergadering"), still(20, "Goedemiddag allemaal"), still(10, "Agenda")], speech)), true);
  // A small line that only the reading of the lowest quarter finds, and that is a part of a longer piece of speech (#966).
  const small = seenIn([still(2, "02.15.07", "Welkom bij de raadsvergadering"), still(8, "", "De raad stemt in met de begroting"), still(14, "", "daarna spreken wij over het nieuwe zwembad"), still(20, "", "")], speech);
  assert.deepEqual([small?.duringSpeech, small?.withLine, small?.followSpeech], [4, 3, 3]);
  assert.equal(likelyBurnedIn(small), true);
  // A name in a title bar is a line, and says nothing of what is said.
  const names = seenIn([still(2, "", "Wethouder van financiën"), still(8, "", "Wethouder van financiën")], speech);
  assert.deepEqual([names?.withLine, names?.followSpeech, likelyBurnedIn(names)], [2, 0, false]);
  // A slide that is read out keeps its line: that is no subtitle.
  assert.equal(likelyBurnedIn(seenIn([still(7, "", "De raad stemt in met de begroting"), still(12, "", "De raad stemt in met de begroting")], speech)), false);
  // The same with a letter that recognition reads differently, and with a single picture.
  assert.equal(likelyBurnedIn(seenIn([still(7, "", "De raad stemt in met de begroting"), still(12, "", "De raad stemt in met de begrotlng")], speech)), false);
  assert.equal(likelyBurnedIn(seenIn([still(7, "", "De raad stemt in met de begroting")], speech)), false);
  assert.equal(seenIn([still(40, "Einde")], speech), null, "nothing is said there");
});

test("a subtitle track that could not be read is said as such, not as missing subtitles (#859)", async () => {
  const transcript = { language: "nl", languageFrom: "detected", segments: [{ from: 0, to: 3, text: "Welkom bij de vergadering van de raad" }], sounds: [], words: 7, text: "Welkom bij de vergadering van de raad" };
  const streams = { container: "webm", durationSeconds: 3, audio: [{ codec: "opus", channels: 1, language: null }], video: [{ codec: "vp9", width: 640, height: 360, framesPerSecond: 25 }], subtitles: [] };
  const ran = (id: string, result: unknown) => ({ ok: true as const, value: { method: methodById(id).method, implementation: methodById(id).implementation, version: "test", result } });
  const decoded = { streams, sound: null, embedded: [], sceneChanges: [], flashes: null, stills: [], stillsNote: null };
  const facts = { tag: "video", src: "https://voorbeeld.example/raad.webm", sources: [], tracks: [], lang: "nl", section: { text: "", links: [] } };
  const unreadTrack = { kind: "captions", language: "nl", label: "Nederlands", src: "https://elders.example/raad.vtt", cues: null, source: "track" as const, reason: "elders.example ligt buiten de scope van de run" };
  const weigh = (tracks: unknown[]) => weighListening({ facts, tracks: ran("text-tracks", tracks) as never, answers: [ran("whisper", transcript), ran("ffmpeg", decoded)], pending: [], notRead: null, streams, fileRecord: null });
  assert.deepEqual(weigh([unreadTrack]).differences, ["ondertitelspoor niet gelezen: captions nl, elders.example ligt buiten de scope van de run"]);
  assert.deepEqual(weigh([]).differences, ["whisper hoort spraak (7 woorden); het element heeft geen ondertitels"]);
});

test("text that a player draws over the picture is no missing subtitle, and what recognition made or misheard is said as such (#505)", () => {
  const ran = (id: string, result: unknown) => ({ ok: true as const, value: { method: methodById(id).method, implementation: methodById(id).implementation, version: "test", result } });
  const streams = { container: "webm", durationSeconds: 9, audio: [{ codec: "opus", channels: 1, language: null }], video: [{ codec: "vp8", width: 640, height: 360, framesPerSecond: 25 }], subtitles: [] };
  const decoded = { streams, sound: null, embedded: [], sceneChanges: [], flashes: null, stills: [], stillsNote: null };
  const facts = { tag: "video", src: "blob:https://speler.example/1", sources: [], tracks: [], lang: "nl", section: { text: "", links: [] } };
  const weigh = (said: string, track: Record<string, unknown>, cue: string): string[] => {
    const transcript = { language: "nl", languageFrom: "page", segments: [{ from: 0, to: 8, text: said }], sounds: [], words: said.split(" ").length, text: said };
    return weighListening({ facts, tracks: ran("text-tracks", [{ language: "nl", label: "", src: null, source: "script", cues: [{ from: 0, to: 8, text: cue }], ...track }]) as never, answers: [ran("whisper", transcript), ran("ffmpeg", decoded)], pending: [], notRead: null, streams, fileRecord: null }).differences;
  };
  const said = "Welkom bij de vergadering van de raad van deze gemeente vandaag";
  assert.deepEqual(weigh(said, { kind: "drawn" }, said), []);
  // Recognition made words out of music, or the text is no subtitle: neither says that there are none.
  assert.match(weigh("TV GELDERLAND 2021", { kind: "drawn" }, "Eerst gaan we kort in op de raad").join(), /^mogelijk ondertitels in de speler: hij zet tekst over het beeld \("Eerst gaan we kort in op de raad"\)/);
  assert.match(weigh("TV GELDERLAND 2021", { kind: "captions" }, "Eerst gaan we kort in op de raad")[0]!, /^whisper hoorde maar 3 woorden, en 0% daarvan staat in de ondertitels \(captions nl\)/);
  assert.match(weigh(said, { kind: "captions", automatic: true }, said).join(), /^de ondertitels \(captions nl\) zijn automatisch gemaakt/);
});

test("a picture in a sample of a stream is no ground to fail when nobody knows what is said outside the recorded moments (#505)", () => {
  const ran = (id: string, result: unknown) => ({ ok: true as const, value: { method: methodById(id).method, implementation: methodById(id).implementation, version: "test", result } });
  const said = "Welkom bij de vergadering van de raad";
  const transcript = { language: "nl", languageFrom: "detected", segments: [{ from: 0, to: 4, text: said }], sounds: [], words: 7, text: said };
  const video = [{ codec: "vp8", width: 640, height: 360, framesPerSecond: 25 }];
  const facts = { tag: "video", src: "blob:https://speler.example/1", sources: [], tracks: [], lang: "nl", section: { text: "", links: [] } };
  const weigh = (cues: { from: number; to: number; text: string }[] | null, { whole = false, audio = true } = {}) => {
    const streams = { container: "webm", durationSeconds: 18, audio: audio ? [{ codec: "opus", channels: 1, language: null }] : [], video, subtitles: [] };
    const moments = whole ? [{ from: 0, to: 18, inFile: 0 }] : [{ from: 0, to: 9, inFile: 0 }, { from: 591, to: 600, inFile: 9 }];
    const recording = { filmSeconds: whole ? 18 : 600, whole, moments, onPage: [], missedNl: [], notesNl: [] };
    const decoded = { streams, sound: null, embedded: [], sceneChanges: [], flashes: null, stills: [{ atSeconds: 2, image: "media/01/frames/01.png", text: "Stemming veertien voor vijf tegen" }], stillsNote: null };
    const tracks = cues ? [{ kind: "captions", language: "nl", label: "Nederlands", src: null, cues, source: "track" }] : [];
    const listening_ = weighListening({ facts, tracks: ran("text-tracks", tracks) as never, answers: [...(audio ? [ran("whisper", transcript)] : []), ran("ffmpeg", decoded)], pending: [], notRead: null, streams, fileRecord: { url: facts.src, bytes: 1, sha256: "", contentType: "video/webm", truncated: null, recording } });
    const row = listenedRow({ src: "https://speler.example/", tag: "video", key: "k", seenOn: [] }, facts, listening_, { transcript: null, result: "media/01/listen.json", recording });
    const of = (criterion: string) => rowsOf({ version: 1, method: "", limits: {} as Listened["limits"], files: [row] }, criterion)[0]!;
    return { row, signals: (criterion: string): string[] => of(criterion).signalsNl! };
  };
  const spoken = { from: 0, to: 4, text: said };
  const unknown = weigh(null);
  assert.match(unknown.row.streamNl!, /^steekproef: .*wat daarbuiten wordt gezegd of getoond, is niet bekend en telt niet als ontbrekend$/);
  for (const criterion of ["1.2.3", "1.2.5"]) assert.match(unknown.signals(criterion).join(), /in de momenten die zijn opgenomen; wat daarbuiten wordt gezegd is niet bekend, dus dit is geen grond om af te keuren/, criterion);

  // Subtitles to the end give the words in between: here they name what the picture shows, there they do not.
  const named = weigh([spoken, { from: 300, to: 304, text: "De stemming: veertien voor, vijf tegen" }, { from: 590, to: 598, text: "Tot ziens" }]);
  assert.match(named.row.streamNl!, /de woorden buiten die momenten zijn bekend uit de ondertitels$/);
  assert.deepEqual(named.signals("1.2.5"), []);
  const silentOnIt = weigh([spoken, { from: 590, to: 598, text: "Tot ziens" }]);
  assert.match(silentOnIt.signals("1.2.5").join(), /^kandidaat: op 2s staat tekst in beeld die niet wordt uitgesproken: /);
  // Subtitles of which the words are not the speech (another language), and subtitles that stop halfway, say nothing about the rest.
  for (const cues of [[{ from: 0, to: 4, text: "Good afternoon everybody and thanks" }, { from: 590, to: 598, text: "Goodbye" }], [spoken, { from: 300, to: 304, text: "De agenda" }]]) assert.match(weigh(cues).signals("1.2.5").join(), /geen grond om af te keuren/);

  // A whole stream leaves nothing unheard, and neither does one without a sound track.
  assert.doesNotMatch(weigh(null, { whole: true }).signals("1.2.5").join(), /geen grond/);
  const mute = weigh(null, { audio: false });
  assert.doesNotMatch(mute.row.streamNl!, /niet bekend/);
  assert.deepEqual(mute.row.sampled, { wordsKnown: null });
});

test("the dossier of 1.2.2 turns missing subtitles into burned-in ones when the pictures follow the speech, keeps an unread track apart, and takes no word comparison as a signal in another language", () => {
  const seen = { page: "P01", state: null, url: "https://voorbeeld.example/", viewport: null, where: "main > video", frame: null, autoplay: false, loop: false, muted: false, controls: true, captionTracks: 0 };
  const file = (extra: Partial<ListenedFile>): ListenedFile => ({ src: "https://voorbeeld.example/raad.webm", tag: "video", seenOn: [seen], status: "listened", key: "k", picture: true, soundTrack: true, speechPresent: true, speech: { words: 20, language: "nl", detected: "nl", start: "Welkom" }, elementLanguage: "nl", languageDiffers: false, captionTracks: 0, descriptionTracks: 0, subtitlesInFile: 0, shownNotSpoken: [], ...extra });
  const signals = (row: ListenedFile, criterion = "1.2.2"): string[] => rowsOf({ version: 1, method: "", limits: {} as Listened["limits"], files: [row] }, criterion)[0]!.signalsNl!;
  // Nothing read in the pictures is no proof that they hold no subtitles (#966).
  assert.match(signals(file({ disagree: ["whisper hoort spraak (20 woorden); het element heeft geen ondertitels"] }))[0]!, /^whisper hoort spraak \(20 woorden\); het element heeft geen ondertitels\. Dat tekstherkenning geen ondertitelregel las, bewijst niet dat er geen is: open de beelden/);
  assert.match(signals(file({ captionControls: [{ text: "Zet ondertitels aan", onlyWhilePlaying: true }], disagree: ["whisper hoort spraak (20 woorden); het element heeft geen ondertitels"] }))[0]!, /^mogelijk ondertitels in de speler: tijdens het afspelen toont hij "Zet ondertitels aan"/);
  assert.match(signals(file({ captionControls: [{ text: "Zet ondertitels aan", onlyWhilePlaying: false }], disagree: ["whisper hoort spraak (20 woorden); het element heeft geen ondertitels"] }))[0]!, /^mogelijk ondertitels in de speler: hij toont "Zet ondertitels aan"/);
  // A logo or a name in the lowest quarter that nobody says is no sign of subtitles.
  const logo = { duringSpeech: 6, withLine: 6, followSpeech: 0, lines: [] };
  assert.match(signals(file({ burnedIn: logo, disagree: ["whisper hoort spraak (20 woorden); het element heeft geen ondertitels"] }))[0]!, /^whisper hoort spraak .* tekst die niet past bij wat er gezegd wordt/);
  // One file on two pages, with a track on one of them.
  assert.match(signals(file({ seenOn: [{ ...seen, captionTracks: 1 }, { ...seen, page: "P02" }] }))[0]!, /^kandidaat: niet op elke plek een ondertitelspoor; het ontbreekt op P02: main > video/);
  const partly = { duringSpeech: 6, withLine: 3, followSpeech: 2, lines: [] };
  assert.match(signals(file({ burnedIn: partly, disagree: ["whisper hoort spraak (20 woorden); het element heeft geen ondertitels"] }))[0]!, /^mogelijk ingebrande ondertitels op een deel van de beelden.*op 3 van de 6 beelden.*2 van de 6 beelden tonen wat er dan gezegd wordt/);
  assert.match(signals(file({ burnedInLikely: true, disagree: ["whisper hoort spraak (20 woorden); het element heeft geen ondertitels"] }))[0]!, /^mogelijk ingebrande ondertitels: .* Open de beelden/);
  // Only the beginning was heard: what is said later may name it, so the signal says that this is no ground (#979).
  const shown = [{ atSeconds: 9, image: "media/01/frames/01.png", text: "Subsidie vragen oktober", words: ["subsidie", "vragen", "oktober"], alsoNotInPageText: ["subsidie", "vragen", "oktober"] }];
  const partial = { heardUntilSeconds: 104, durationSeconds: 253, wordsKnown: false };
  for (const criterion of ["1.2.3", "1.2.5"]) {
    assert.match(signals(file({ shownNotSpoken: shown, partial }), criterion)[0]!, /in het deel dat is beluisterd \(tot 1:44\); .*geen grond om af te keuren/);
    assert.doesNotMatch(signals(file({ shownNotSpoken: shown, partial: { ...partial, wordsKnown: true } }), criterion)[0]!, /geen grond/);
  }
  const unread = file({ captionTracks: 1, disagree: ["ondertitelspoor niet gelezen: captions nl, de server antwoordt met 404"] });
  assert.deepEqual(signals(unread), []);
  assert.deepEqual(rowsOf({ version: 1, method: "", limits: {} as Listened["limits"], files: [unread] }, "1.2.2")[0]!.tracksNotReadNl, ["ondertitelspoor niet gelezen: captions nl, de server antwoordt met 404"]);
  // English speech on a Dutch page: the share of words in the subtitles says nothing, and neither do the words in a picture.
  const english = file({ languageDiffers: true, speech: { words: 20, language: "nl", detected: "en", start: "Welcome" }, captionTracks: 1, disagree: ["40% van de gesproken woorden staat in de ondertitels (captions nl)"], shownNotSpoken: [{ atSeconds: 1, image: "media/01/frames/01.png", text: "Agenda Opening Begroting", words: ["agenda", "opening", "begroting"], alsoNotInPageText: ["agenda", "opening", "begroting"] }] });
  assert.deepEqual(signals(english), []);
  assert.deepEqual(signals(english, "1.2.5"), []);
  assert.match(String(rowsOf({ version: 1, method: "", limits: {} as Listened["limits"], files: [english] }, "1.2.2")[0]!.languageNoteNl), /^whisper hoort uit zichzelf en, de pagina geeft het element nl/);
  // A sound fragment in another language without any text or link around it stays a candidate for 1.2.1; with text around it, it is no signal.
  const spoken = file({ tag: "audio", picture: false, languageDiffers: true, speech: { words: 20, language: "nl", detected: "en", start: "Welcome" }, pageText: null });
  assert.deepEqual(signals(spoken, "1.2.1"), ["kandidaat: spraak in een andere taal (en) dan de pagina (nl), en geen tekst of link naar een tekstversie ernaast. Lees transcript"]);
  assert.deepEqual(signals({ ...spoken, pageText: { coverage: 0.1, words: 80 } }, "1.2.1"), []);
  assert.deepEqual(signals({ ...spoken, languageDiffers: false, pageText: { coverage: 0.1, words: 80 } }, "1.2.1"), ["spraak (20 woorden) waarvan 10% in de tekst rond het element staat, en geen link naar een tekstversie ernaast"]);
  assert.match(signals({ ...english, languageDiffers: false }, "1.2.5")[0]!, /^kandidaat: op 1s staat tekst in beeld die niet wordt uitgesproken: agenda opening begroting\. Open het beeld/);
});

test("of a file that was cut off, only subtitles after that moment and in the spoken language give the words of the rest (#979)", () => {
  const said = "Welkom bij de vergadering van de raad";
  const transcript = { language: "nl", languageFrom: "detected", detected: "nl", segments: [{ from: 0, to: 95, text: said }], sounds: [], words: 7, text: said };
  const streams = { container: "webm", durationSeconds: 100, audio: [{ codec: "opus", channels: 1, language: null }], video: [{ codec: "vp9", width: 640, height: 360, framesPerSecond: 25 }], subtitles: [] };
  const ran = (id: string, result: unknown) => ({ ok: true as const, value: { method: methodById(id).method, implementation: methodById(id).implementation, version: "test", result } });
  const picture = { atSeconds: 5, image: "01.png", text: "Subsidie vragen oktober", textNote: null, lowerText: null };
  const sound = { seconds: 95, soundSeconds: 95, silentSeconds: 0, maxVolumeDb: -3, meanVolumeDb: -20, silences: [] };
  const decoded = { streams, sound, embedded: [], sceneChanges: [], flashes: null, stills: [picture], stillsNote: null };
  const facts = { tag: "video", src: "https://voorbeeld.example/raad.webm", sources: [], tracks: [], lang: "nl", section: { text: "", links: [] } };
  const record = { url: facts.src, bytes: 1, sha256: "0", contentType: "video/webm", truncated: "size" as const };
  const captions = (language: string, cues: Timed[], kind = "captions") => ({ kind, language, label: "", src: "https://voorbeeld.example/raad.vtt", cues, source: "track" });
  const weigh = (tracks: unknown[], cut = true, answers = [ran("whisper", transcript), ran("ffmpeg", decoded)]) => weighListening({ facts, tracks: ran("text-tracks", tracks) as never, answers, pending: [], notRead: null, streams, fileRecord: { ...record, truncated: cut ? record.truncated : null } });
  const rest: Timed[] = [{ from: 0, to: 6, text: said }, { from: 96, to: 99, text: "Subsidie vragen oktober" }];
  assert.equal(weigh([]).partial?.wordsKnown, false, "hearing nearly all of it says nothing of what comes after");
  assert.deepEqual([weigh([captions("nl", rest)]).partial?.wordsKnown, weigh([captions("nl", rest)]).pictures[0]!.notSpoken], [true, []]);
  assert.deepEqual([weigh([captions("en", rest)]).partial?.wordsKnown, weigh([captions("en", rest)]).pictures[0]!.notSpoken], [false, ["subsidie", "vragen", "oktober"]]);
  assert.equal(weigh([captions("nl", [rest[0]!, { from: 96, to: 99, text: "[Subsidie vragen oktober]" }])]).partial?.wordsKnown, false);
  // In a file that was heard in full, what is said is known: a subtitle does not make words spoken.
  assert.deepEqual(weigh([captions("nl", rest)], false).pictures[0]!.notSpoken, ["subsidie", "vragen", "oktober"]);
  // Without an answer of ffmpeg the last words say how far it came.
  assert.equal(weigh([], true, [ran("whisper", transcript)]).partial?.heardUntilSeconds, 95);
  // A file the player fetched by itself is subtitles when it follows the speech, and chapters otherwise.
  assert.deepEqual(weigh([captions("", transcript.segments, "fetched")], false).differences, []);
  assert.deepEqual(weigh([captions("", [{ from: 0, to: 9, text: "Hoofdstuk 1" }], "fetched")], false).differences, ["whisper hoort spraak (7 woorden); het element heeft geen ondertitels"]);
});

test("one file on two pages keeps the tracks of both, and a window whose address differs per load is found again (#976)", async () => {
  const run = tempDir("loep-two-pages-");
  const frame = (load: string) => `https://speler.example/embed/1?sessie=${load}`;
  const element = (load: string, tracks: unknown[]) => ({ frame: frame(load), tag: "video", path: ["video"], src: "https://speler.example/1.mp4", attributes: { autoplay: false, controls: true }, loop: false, muted: false, textTracks: tracks, listen: { tag: "video", src: "https://speler.example/1.mp4", sources: [], tracks, lang: "nl", section: { text: "", links: [] } } });
  const track = { kind: "captions", language: "nl", label: "Nederlands", src: "https://speler.example/1.vtt", cues: null };
  const late = { kind: "captions", language: "", label: "CC", src: "https://speler.example/laat.vtt", cues: [{ from: 0, to: 1, text: "Welkom" }] };
  writeFileSync(join(run, "sample.json"), JSON.stringify({ items: ["een", "twee"].map((slug) => ({ slug, url: `https://voorbeeld.example/${slug}` })) }));
  for (const [slug, tracks] of [["een", []], ["twee", [track]]] as const) {
    mkdirSync(join(run, "pages", slug, "probes"), { recursive: true });
    writeFileSync(join(run, "pages", slug, "facts.json"), JSON.stringify({ media: { note: "", framesNotInspected: [], elements: [element("a", [...tracks])] } }));
  }
  writeFileSync(join(run, "pages", "een", "probes", "media.json"), JSON.stringify({ note: "", framesNotInspected: [], elements: [{ ...element("b", []), whilePlaying: { played: true, captionControls: [{ text: "CC", path: ["button"], shownBefore: true, used: true }], tracks: [late], src: null } }] }));
  const [found, ...others] = await mediaOfRun(run);
  assert.equal(others.length, 0);
  assert.deepEqual(found!.facts!.tracks.map((entry) => entry.src), [late.src, track.src]);
  assert.deepEqual(found!.captionControls, [{ text: "CC", onlyWhilePlaying: false }]);
  assert.deepEqual(found!.seenOn.map((seen) => seen.captionTracks), [0, 1]);
});
