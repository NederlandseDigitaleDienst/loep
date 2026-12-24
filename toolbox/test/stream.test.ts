import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright";
import { startFixture, type FixtureServer } from "../fixtures/serve.ts";
import { INPAGE_PATH, launchBrowser, loadSampled } from "../src/browser/session.ts";
import { listenToRunMedia, type Listened } from "../src/commands/listen-media.ts";
import { collectFacts } from "../src/instruments/facts.ts";
import { compareCaptions } from "../src/instruments/listen-media.ts";
import { binary } from "../src/instruments/methods/registry.ts";
import { filmTime, inOneMoment, MOMENT_SECONDS, momentsOf, perMoment, recordMedia, WHOLE_SECONDS, type Moment } from "../src/instruments/record-media.ts";
import { listening } from "../src/lib/listening-evidence.ts";
import type { RunData } from "../src/lib/rundata.ts";
import { Daemon } from "../src/session/daemon.ts";
import { tempDir } from "./temp-dir.ts";

let fixture: FixtureServer;
let browser: Browser;
let root: string;

before(async () => {
  root = tempDir("loep-stream-");
  fixture = await startFixture({ ports: { defect: 0, clean: 0, thirdParty: 0 }, logFile: join(root, "server.log") });
  browser = await launchBrowser();
});

after(async () => {
  await browser.close();
  await fixture.close();
  rmSync(root, { recursive: true, force: true });
});

/** Two moments of a film of 100 seconds: 0 to 9 and 40 to 49, one after the other in the file. */
const TWO: Moment[] = [{ from: 0, to: 9, inFile: 0 }, { from: 40, to: 49, inFile: 9 }];

test("a short film is recorded whole, a long one in moments from the first second to just before the end", () => {
  assert.deepEqual(momentsOf(WHOLE_SECONDS), [{ from: 0, seconds: WHOLE_SECONDS }]);
  assert.deepEqual(momentsOf(null), [{ from: null, seconds: WHOLE_SECONDS }]);
  assert.deepEqual(momentsOf(3610).map((moment) => moment.from), [0, 900, 1800, 2700, 3600]);
  // Just past the limit the moments still do not run into each other or past the end.
  for (const seconds of [WHOLE_SECONDS + 1, 60, 7200]) {
    const moments = momentsOf(seconds);
    for (const [index, moment] of moments.entries()) assert.ok(moment.from! + MOMENT_SECONDS <= (moments[index + 1]?.from ?? seconds), `${seconds}: ${JSON.stringify(moments)}`);
  }
});

test("a time in the recording is given as the time in the film", () => {
  assert.equal(filmTime(TWO, 3), 3);
  assert.equal(filmTime(TWO, 12), 43);
  assert.equal(filmTime(TWO, 99), 49);
  assert.deepEqual(perMoment(TWO, { from: 7, to: 11 }), [{ from: 7, to: 9 }, { from: 40, to: 42 }]);
  assert.deepEqual(inOneMoment(TWO, { from: 8, to: 12, text: "a" }), { from: 40, to: 43, text: "a" });
});

test("the subtitles of a film recorded in moments are compared only where it was recorded", () => {
  const cue = (from: number, text: string): { from: number; to: number; text: string } => ({ from, to: from + 4, text });
  const cues = [cue(1, "De gemeente bouwt een stalling."), cue(20, "Hier hoorde de meting niets van."), cue(42, "Er is plaats voor zeshonderd fietsen.")];
  const heard = [cues[0]!, cues[2]!];
  const recording = { filmSeconds: 100, whole: false, moments: TWO, onPage: [], missedNl: [] };
  assert.equal(compareCaptions(heard, cues, recording).coverage, 1);
  assert.equal(compareCaptions(heard, cues, recording).heard, 1, "a line outside the moments does not count as one that nobody said");
  assert.ok(compareCaptions(heard, cues, undefined).heard! < 1);
});

/** A page with one player on it. */
async function playerPage(html: string): Promise<Page> {
  const context = await browser.newContext();
  await context.addInitScript({ path: INPAGE_PATH });
  const page = await context.newPage();
  await page.goto(`${fixture.origins.clean}/`);
  await page.setContent(html);
  return page;
}

test("a player that does not give its picture and sound says why", async () => {
  const to = join(root, "geen.webm");
  const reasonOf = async (html: string): Promise<string> => {
    const page = await playerPage(html);
    try {
      const recorded = await recordMedia(page, ["#film"], to, (index) => join(root, `geen-${index}.png`));
      assert.equal(recorded.ok, false);
      return recorded.ok ? "" : recorded.reason;
    } finally {
      await page.context().close();
    }
  };
  assert.match(await reasonOf("<main><video id='film'></video><button>Speel af</button></main>"), /gaf het element geen beeld of geluid, ook niet na een druk op afspelen/);
  assert.match(await reasonOf(`<video id="film" src="${fixture.origins.thirdParty}/film/raad.webm"></video>`), /ander adres dat dat niet toestaat \(CORS\)/);
  assert.match(await reasonOf(`<video id="film" src="/bestaat-niet.mp4"></video>`), /formaat wordt niet ondersteund of de bron is weg/);
  assert.equal(existsSync(to), false, "nothing was recorded");
});

test("a press on play goes to the player itself, not to another button of the page", async () => {
  const page = await playerPage(`<main><button onclick="window.other=true">Speel het lied</button><section><video id="film"></video><button onclick="window.own=true">Speel</button></section></main>`);
  try {
    await recordMedia(page, ["#film"], join(root, "knop.webm"), () => join(root, "knop.png"));
    assert.deepEqual(await page.evaluate(() => [(window as unknown as { own?: boolean }).own, (window as unknown as { other?: boolean }).other]), [true, undefined]);
  } finally {
    await page.context().close();
  }
});

test("media --listen records a stream in an embedded player and measures it as a file", async (context) => {
  if (!(await binary("ffmpeg")).available) return context.skip("geen ffmpeg op deze machine");
  process.env.LOEP_WHISPER = join(root, "geen-whisper");
  const run = join(root, "sessie");
  mkdirSync(run);
  const hosts = Object.values(fixture.origins).map((origin) => new URL(origin).host);
  const daemon = await Daemon.create(run, { hosts, baseUrl: `${fixture.origins.clean}/`, strict: false }, { navigationDelayMs: 0, secondBrowsers: false });
  const loep = async (command: string, args: string[] = [], options: Record<string, string | boolean> = {}): Promise<Record<string, unknown>> => {
    const response = await daemon.handle({ op: "command", session: "main", command, args, options });
    assert.equal(response.ok, true, `${command}: ${JSON.stringify(response.print)}`);
    return response.print as Record<string, unknown>;
  };
  try {
    assert.equal((await daemon.handle({ op: "start", session: "main" })).ok, true);
    for (const [origin, tracks] of [[fixture.origins.defect, /^geen track bij het element$/], [fixture.origins.clean, /cues/]] as const) {
      await loep("open", [`${origin}/nieuws/nieuwe-fietsenstalling.html`]);
      const found = (await loep("find", ["css:video"])).found as string[];
      assert.equal(found.length, 1, JSON.stringify(found));
      const print = await loep("media", [found[0]!.split(" ")[0]!], { listen: true, wait: true });
      assert.equal(print.notRead, undefined, JSON.stringify(print));
      assert.match(String(print.media), /^video \d+(\.\d+)?s; beeld vp8 .*geluid opus/);
      assert.equal(print.stream, "de hele stream is opgenomen terwijl hij speelde");
      assert.equal((print.player as string[]).length, 1);
      assert.match(String(print.tracks), tracks, origin);
      const [session, nr] = [String(print.id).replace(/-\d+$/, ""), String(print.id).match(/\d+$/)![0]];
      const record = JSON.parse(readFileSync(join(run, "observations", session, `${nr}.json`), "utf8"));
      assert.equal(record.result.file.recording.whole, true);
      assert.ok(record.result.file.bytes > 10_000);
      assert.ok(record.result.stills.length > 1, "the picture was looked at");
      assert.ok(record.images.some((image: { path: string }) => image.path.endsWith("-speler-1.png")));
    }
  } finally {
    delete process.env.LOEP_WHISPER;
    await daemon.close();
  }
});

test("the sweep opens a player with a stream again and records it, and the dossier says so", async (context) => {
  if (!(await binary("ffmpeg")).available) return context.skip("geen ffmpeg op deze machine");
  process.env.LOEP_WHISPER = join(root, "geen-whisper");
  const origin = fixture.origins.clean;
  const run = join(root, "veeg");
  const items = ["/nieuws/nieuwe-fietsenstalling.html"].map((path, index) => ({ url: `${origin}${path}`, slug: `p${index + 1}` }));
  mkdirSync(run);
  writeFileSync(join(run, "inventory.json"), JSON.stringify({ origin, baseUrl: `${origin}/`, pages: items.map((item) => ({ url: item.url })), notFoundProbe: `${origin}/bestaat-niet` }));
  writeFileSync(join(run, "sample.json"), JSON.stringify({ method: "fixed-list", seed: "", populationSize: items.length, note: "", items }));
  const tab = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await tab.addInitScript({ path: INPAGE_PATH });
  const { page } = await loadSampled(await tab.newPage(), items[0]!);
  mkdirSync(join(run, "pages", "p1"), { recursive: true });
  writeFileSync(join(run, "pages", "p1", "facts.json"), JSON.stringify(await collectFacts(page)));
  await tab.close();
  try {
    const listened: Listened = await listenToRunMedia(run);
    const stream = listened.files.filter((row) => row.src.startsWith(fixture.origins.thirdParty));
    assert.equal(stream.length, 1, JSON.stringify(listened.files));
    assert.equal(stream[0]!.status, "listened", JSON.stringify(stream[0]));
    assert.equal(stream[0]!.streamNl, "de hele stream is opgenomen terwijl hij speelde");
    assert.equal(stream[0]!.playerPictures?.length, 1);
    assert.ok(existsSync(join(run, stream[0]!.playerPictures![0]!.image)));
    const row = (listening({ listened } as unknown as RunData, "1.2.5").files as { file: string; streamNl?: string }[]).find((file) => file.file.startsWith(fixture.origins.thirdParty));
    assert.match(row?.streamNl ?? "", /hele stream/);
  } finally {
    delete process.env.LOEP_WHISPER;
  }
});
