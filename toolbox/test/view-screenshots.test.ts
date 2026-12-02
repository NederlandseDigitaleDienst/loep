import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { PNG } from "pngjs";
import { checkInstrumentVerdict, instrumentTasks } from "../src/commands/instrument-tasks.ts";
import { parseProcedure } from "../src/lib/procedures.ts";
import type { RunData } from "../src/lib/rundata.ts";
import type { Verdict } from "../src/lib/verdict.ts";
import { cellSize, screenshotsToOpen, stampCode } from "../src/lib/view-code.ts";
import { viewAnswer } from "../src/session/view-command.ts";
import { coveredPage, coveredRun } from "./fixtures/covered-run.ts";
import { copiesIn, readCode } from "./fixtures/screenshots-seen.ts";

const dir = mkdtempSync(join(tmpdir(), "loep-view-"));
after(() => rmSync(dir, { recursive: true, force: true }));

/** A screenshot of one colour, as the sweep writes it. */
function screenshot(width: number, height: number, colour: [number, number, number]): Buffer {
  const png = new PNG({ width, height });
  for (let at = 0; at < width * height; at++) png.data.set([...colour, 255], at * 4);
  return PNG.sync.write(png);
}

test("the band with the code sits above the screenshot, and the screenshot itself is unchanged", () => {
  const original = screenshot(1280, 900, [10, 120, 200]);
  const stamped = stampCode(original, "4719");
  const before = PNG.sync.read(original);
  const after = PNG.sync.read(stamped);
  const band = after.height - before.height;
  assert.equal(after.width, before.width);
  assert.ok(band > 0);
  assert.deepEqual(after.data.subarray(band * after.width * 4), before.data, "every pixel of the screenshot is there, below the band");
  assert.equal(readCode(stamped, 900), "4719");
  // A tall full-page screenshot gets larger digits, so they stay legible when a harness scales the image down to fit.
  assert.ok(cellSize(1280, 12000) > cellSize(1280, 900));
  assert.ok(cellSize(360, 12000) * 27 <= 360, "the code never runs off a narrow screenshot");
});

test("screenshots_to_open names files in the dossier through its lists", () => {
  const evidence = { screenshots: { pages: [{ page: "P1", light: "a/light.png", dark: "a/dark.png" }, { page: "P2", light: "b/light.png" }] }, zoom: { screenshots: [{ page: "P1", file: "a/zoom.png" }] } };
  assert.deepEqual(screenshotsToOpen(evidence, ["screenshots.pages.light", "screenshots.pages.dark"]), ["a/light.png", "b/light.png", "a/dark.png"]);
  assert.deepEqual(screenshotsToOpen(evidence, ["zoom.screenshots.file"]), ["a/zoom.png"]);
  assert.throws(() => parseProcedure(readFileSync(new URL("../../procedures/1.4.1.md", import.meta.url), "utf8").replace('screenshots_to_open: ["screenshots.pages.light"', 'screenshots_to_open: ["zoom.screenshots.file"'), "1.4.1"), /screenshots_to_open: "zoom.screenshots.file" is not in a part this procedure has in evidence/);
});

test("1.4.1 asks for the light and the dark screenshot of every page in screenshots.pages", () => {
  const procedure = parseProcedure(readFileSync(new URL("../../procedures/1.4.1.md", import.meta.url), "utf8"), "1.4.1");
  assert.deepEqual(procedure.screenshotsToOpen, ["screenshots.pages.light", "screenshots.pages.dark"]);
});

const HOME = "https://site.test/";
const CONTACT = "https://site.test/contact/";
const run = coveredRun([coveredPage("P1", HOME), coveredPage("P2", CONTACT)], {
  dir,
  inventory: { baseUrl: HOME } as unknown as RunData["inventory"],
  writes: null,
  siteModel: {
    version: 1,
    baseUrl: HOME,
    pageTypes: [
      { id: "start", descriptionNl: "De startpagina.", representative: HOME, pages: [HOME] },
      { id: "contact", descriptionNl: "De contactpagina.", representative: CONTACT, pages: [CONTACT] },
    ],
    blockers: [],
    components: [],
    processes: [],
    frames: [],
    notesNl: [],
  },
});
const pages = [
  { page: "P1", pageType: "start", light: "pages/P1/screenshot-light.png", dark: "pages/P1/screenshot-dark.png" },
  // The sweep wrote no dark screenshot of this page: what is not in the run is not asked for.
  { page: "P2", pageType: "contact", light: "pages/P2/screenshot-light.png", dark: "pages/P2/screenshot-dark.png" },
];
const options = { run, only: ["1.4.1"], buildDossier: () => ({ legend: { P1: {}, P2: {} }, evidence: { screenshots: { pages } } }) };
const write = (path: string, value: unknown): void => {
  mkdirSync(join(dir, path, ".."), { recursive: true });
  writeFileSync(join(dir, path), typeof value === "string" || Buffer.isBuffer(value) ? value : JSON.stringify(value));
};
write("sample.json", { items: [{ url: HOME }, { url: CONTACT }] });
write("pages/P1/screenshot-light.png", screenshot(400, 300, [255, 255, 255]));
write("pages/P1/screenshot-dark.png", screenshot(400, 300, [20, 20, 20]));
write("pages/P2/screenshot-light.png", screenshot(400, 500, [250, 250, 250]));

const failed = (look: string): Verdict => ({
  criterion: "1.4.1",
  outcome: "failed",
  rule: "R3",
  summaryNl: "Verplichte velden zijn alleen aan hun rode kleur te herkennen.",
  observations: [{ checkedNl: "Verplichte velden op de contactpagina", howNl: "Bekeken met look op P2", observedNl: "Twee labels zijn rood, zonder sterretje of tekst", evidence: [look, "pages/P1/screenshot-light.png"], ruling: "finding", finding: "F1" }],
  findings: [{ key: "F1", titleNl: "Verplicht veld alleen in kleur", observedNl: "Het label is rood en verder gelijk aan de andere.", impactNl: "Wie geen rood ziet, weet niet welke velden verplicht zijn.", fixNl: "Zet (verplicht) achter het label.", severity: "hoog", owner: "content", component: null, locations: [{ page: "P2", where: "#naam", heading: "Contact", wholePage: false }], pagesAffected: "gemeten op P2", evidence: [look] }],
});

test("a judge of 1.4.1 cannot hand in a verdict before passing back the code of every screenshot the procedure asks it to open", async () => {
  await instrumentTasks(dir, options);
  const prompt = readFileSync(join(dir, "tasks", "1.4.1", "beoordeel.md"), "utf8");
  assert.match(prompt, /de procedure vraagt je er 3 uit het dossier te openen\. Haal ze op met `loep view`/);
  assert.doesNotMatch(prompt, /\{\{\w+\}\}/);

  const look = "b-141-0001";
  write(join("observations", "b-141", "0001.json"), { id: look, command: "look", error: null, state: { id: "s1", start: { url: CONTACT }, steps: [] }, target: null, page: { url: CONTACT }, result: { heading: "Contact" } });
  write(join("verdicts", "1.4.1", "oordeel.json"), failed(look));
  // A failure found does not end the looking: the procedure asks for every screenshot, and citing a path is not having seen it.
  const before = (await checkInstrumentVerdict(dir, "1.4.1", "judge")).join();
  assert.match(before, /the procedure asks to open 3 screenshots, and session "b-141" has not passed back the code of 3 of them: pages\/P1\/screenshot-light\.png, pages\/P2\/screenshot-light\.png, pages\/P1\/screenshot-dark\.png\. Run loep view in session "b-141"/);

  const handed = viewAnswer(dir, "b-141", [], undefined);
  assert.deepEqual(handed.print, { criterion: "1.4.1", screenshots: 3, opened: 0 });
  const copies = copiesIn(handed.text);
  assert.deepEqual(copies.map((entry) => entry.image), ["pages/P1/screenshot-light.png", "pages/P2/screenshot-light.png", "pages/P1/screenshot-dark.png"]);
  const codes = copies.map((entry) => readCode(readFileSync(entry.copy), PNG.sync.read(readFileSync(join(dir, entry.image))).height));
  assert.doesNotMatch(readFileSync(join(dir, "observations", "b-141", "views.jsonl"), "utf8"), new RegExp(`"${codes[0]}"`), "the log keeps no code, only its hash");

  // A code read by another session does not count for this one.
  viewAnswer(dir, "v-141", codes, "1.4.1");
  assert.match((await checkInstrumentVerdict(dir, "1.4.1", "judge")).join(), /has not passed back the code of 3 of them/);

  // A guess is refused with a clear answer; the codes that were read count.
  const wrong = codes[0] === "0000" ? "1111" : "0000";
  const partly = viewAnswer(dir, "b-141", [wrong, codes[0]!, codes[2]!], undefined);
  assert.deepEqual(partly.print, { criterion: "1.4.1", screenshots: 3, opened: 2, wrongCodes: [wrong] });
  assert.match(partly.text, /Deze codes horen bij geen schermafbeelding die nog openstaat: \d{4}\./);
  assert.match((await checkInstrumentVerdict(dir, "1.4.1", "judge")).join(), /not passed back the code of 1 of them: pages\/P2\/screenshot-light\.png\./);

  // Asking again hands out the same copies: the codes already read stay good.
  const again = viewAnswer(dir, "b-141", [], undefined);
  assert.match(again.text, new RegExp(`${copies[1]!.copy.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\(kopie van pages/P2/screenshot-light\\.png\\)`));
  viewAnswer(dir, "b-141", [codes[1]!], undefined);
  assert.deepEqual(await checkInstrumentVerdict(dir, "1.4.1", "judge"), []);

  // A screenshot that changed since is a new one to open.
  write("pages/P1/screenshot-dark.png", screenshot(400, 300, [30, 30, 30]));
  assert.match((await checkInstrumentVerdict(dir, "1.4.1", "judge")).join(), /not passed back the code of 1 of them: pages\/P1\/screenshot-dark\.png\./);
});
