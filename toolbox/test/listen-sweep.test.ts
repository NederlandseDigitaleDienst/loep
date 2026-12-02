import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser } from "playwright";
import { startFixture, type FixtureServer } from "../fixtures/serve.ts";
import { INPAGE_PATH, launchBrowser, loadSampled } from "../src/browser/session.ts";
import { listenToRunMedia, type Listened, type ListenedFile } from "../src/commands/listen-media.ts";
import { collectFacts } from "../src/instruments/facts.ts";
import { binary } from "../src/instruments/methods/registry.ts";
import { listening } from "../src/lib/listening-evidence.ts";
import type { RunData } from "../src/lib/rundata.ts";

let fixture: FixtureServer;
let browser: Browser;
let root: string;

before(async () => {
  root = mkdtempSync(join(tmpdir(), "loep-listen-sweep-"));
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

type Row = Record<string, unknown> & { file: string; signalsNl?: string[]; status: string };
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
  assert.deepEqual(lindewaard.files.map((row) => row.src.split("/").at(-1)), ["melodie.ogg", "raadsvergadering.webm", "gesprek.ogg"]);
  assert.deepEqual(lindewaard.files[1]!.seenOn.map((seen) => seen.page), ["P2", "P4"]);
  assert.ok(lindewaard.files.every((row) => row.status === "listened" && existsSync(join(defect, row.result!))), JSON.stringify(lindewaard.files.map((row) => row.status)));

  // Lindewaard: each key defect has a row with a signal in its own dossier.
  const gesprek = fileOf(rowsOf(lindewaard, "1.2.1"), "gesprek.ogg");
  assert.ok(gesprek && gesprek.signalsNl!.length === 1 && /^spraak \(\d+ woorden\) waarvan \d+% in de tekst rond het element staat/.test(gesprek.signalsNl![0]!), JSON.stringify(gesprek));
  const ondertitels = fileOf(rowsOf(lindewaard, "1.2.2"), "raadsvergadering.webm");
  assert.ok(ondertitels && ondertitels.signalsNl!.some((signal) => /het element heeft geen ondertitels$/.test(signal)), JSON.stringify(ondertitels));
  for (const criterion of ["1.2.3", "1.2.5"]) {
    const video = fileOf(rowsOf(lindewaard, criterion), "raadsvergadering.webm");
    assert.ok(video && video.signalsNl!.some((signal) => /tekst in beeld .* aangenomen/.test(signal)), `${criterion}: ${JSON.stringify(video)}`);
  }
  const melodie = fileOf(rowsOf(lindewaard, "1.4.2"), "melodie.ogg");
  assert.ok(melodie && /^start vanzelf .* en herhaalt \(loop\)$/.test(melodie.signalsNl![0]!), JSON.stringify(melodie));
  // A criterion gets only its own files: the sound fragment is no video, the video no sound fragment.
  assert.equal(fileOf(rowsOf(lindewaard, "1.2.2"), "gesprek.ogg"), undefined);
  assert.equal(fileOf(rowsOf(lindewaard, "1.2.1"), "raadsvergadering.webm"), undefined);

  // Berkenveen: the same files, done well, give no signal at all.
  for (const criterion of CRITERIA) for (const row of rowsOf(berkenveen, criterion)) assert.deepEqual(row.signalsNl, [], `${criterion}: ${JSON.stringify(row)}`);
  assert.ok(rowsOf(berkenveen, "1.2.2").length === 1 && rowsOf(berkenveen, "1.2.1").length === 1);

  // A second sweep keeps what it heard: nothing is fetched or listened to again.
  const started = Date.now();
  const again = await listenToRunMedia(defect);
  assert.deepEqual(again.files.map((row) => row.key), lindewaard.files.map((row) => row.key));
  assert.ok(Date.now() - started < 3000, `${Date.now() - started} ms`);
  assert.deepEqual(fixture.writes(), []);
});

test("a run whose facts are older than listening, or that has no listening, says so in the dossier", async () => {
  const run = mkdtempSync(join(tmpdir(), "loep-listen-old-"));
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
