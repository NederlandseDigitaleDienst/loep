import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { sha256 } from "../src/lib/canonical.ts";
import { chunkRead, chunksOf, compactLines, dossierReads, MAX_CHUNK, maxAnswer, readProgress, readsOfSession, requiredParts, resolvePart, unreadPartsProblems, type DossierRead } from "../src/lib/dossier-view.ts";
import { AUDIT_COMMANDS, DEV_COMMANDS, HARNESS_COMMANDS, SESSION_SHORT_FORMS, STANDALONE_COMMANDS } from "../src/lib/commands.ts";
import { COVERAGE_NOTE_NL, dossierAnswer, recordDossierRead } from "../src/session/dossier-command.ts";
import { tempDir } from "./temp-dir.ts";

const dir = tempDir("loep-dossier-view-");
after(() => rmSync(dir, { recursive: true, force: true }));

// Long enough for two chunks of the dossier: 400 rows of about 120 characters.
const rows = Array.from({ length: 400 }, (_, position) => ({ accessibleName: `Knop ${position} in het hoofdmenu, met een naam zo lang als op een echte site`, pages: position % 2 ? "P01,P02" : "alle 2", flags: position % 7 ? [] : ["geen naam"], box: { x: position, y: 2 * position }, note: null }));
const dossier = {
  criterion: { id: "1.1.1", titleNl: "Niet-tekstuele content", level: "A" },
  site: { baseUrl: "https://example.nl/", pagesInSample: 2 },
  legend: { P01: { files: "pages/home", states: [{ state: "default", open: "P01" }] }, ...Object.fromEntries(Array.from({ length: 40 }, (_, position) => [`P${String(position + 2).padStart(2, "0")}`, { files: `pages/pagina-${position}`, states: [] }])) },
  siteStates: { method: "Een verkenner heeft vooraf vastgelegd wat over de pagina ligt.", components: [{ id: "menu", descriptionNl: "Hoofdmenu", appliesToPages: "alle 2" }] },
  evidence: {
    controls: { pagesExamined: 2, note: "Elke knop op elke pagina.", rows },
    "keyboard.walk": { examined: true },
    engine: { results: [{ rule: "image-alt", "1.1.1": "failed" }] },
  },
};

test("the compact form keeps every value: a table names its columns once and each row is a JSON list", () => {
  const lines = compactLines(rows).map((line) => line.text);
  assert.match(lines[0]!, /^400 rijen, kolommen \["accessibleName","pages","flags","box","note"\]$/);
  const back = lines.slice(1).map((line) => JSON.parse(line) as unknown[]);
  assert.deepEqual(back.map(([name, pages, flags, box, note]) => ({ accessibleName: name, pages, flags, box, note })), rows, "nothing is lost");
  const text = compactLines(dossier.evidence.controls).map((line) => line.text).join("\n");
  assert.match(text, /^note: Elke knop op elke pagina\.$/m, "an explanation stays, as plain text");
  assert.match(text, /^rows: 400 rijen/m);
  assert.ok(text.length < JSON.stringify(dossier.evidence.controls, null, 2).length * 0.7, "much smaller than the JSON as it is written");
  // A string that could be read as something else keeps its quotes.
  assert.deepEqual(compactLines({ a: "12", b: "true", c: "", d: "gewoon" }).map((line) => line.text), ['a: "12"', 'b: "true"', 'c: ""', "d: gewoon"]);
});

test("a long part comes in chunks that say where they go on, and no line is lost", () => {
  const chunks = chunksOf(dossier.evidence.controls, 2000);
  assert.ok(chunks.length > 5);
  for (const chunk of chunks) assert.ok(chunk.length <= 2000 + 1000, "a chunk stays within its size, apart from the line that says where it goes on");
  assert.match(chunks[1]!, /^\(vervolg van: rows: 400 rijen, kolommen /, "a later chunk repeats the columns of its table");
  const whole = compactLines(dossier.evidence.controls).map((line) => line.text);
  const joined = chunks.flatMap((chunk, position) => chunk.split("\n").slice(position > 0 ? 1 : 0));
  assert.deepEqual(joined, whole);
  const long = chunksOf({ text: "x".repeat(5000) }, 2000);
  assert.equal(long.length, 3);
  assert.match(long[1]!, /^\(vervolg van de laatste regel van het vorige deel\)\n/);
});

test("a part is named as the procedure writes it, and a page or a row by a dot", () => {
  assert.deepEqual(resolvePart(dossier, "controls"), ["evidence", "controls"]);
  assert.deepEqual(resolvePart(dossier, "keyboard.walk"), ["evidence", "keyboard.walk"], "a key with a dot in it");
  assert.deepEqual(resolvePart(dossier, "evidence.controls.rows.4"), ["evidence", "controls", "rows", "4"]);
  assert.deepEqual(resolvePart(dossier, "legend.P02"), ["legend", "P02"]);
  assert.deepEqual(resolvePart(dossier, "engine.results.0.1.1.1"), ["evidence", "engine", "results", "0", "1.1.1"]);
  assert.equal(resolvePart(dossier, "controls.rows.400"), null);
  assert.equal(resolvePart(dossier, "nergens"), null);
  assert.deepEqual(requiredParts(dossier), [["evidence", "controls"], ["evidence", "keyboard.walk"], ["evidence", "engine"], ["siteStates"]]);
});

test("an answer is as long as the shell of the agent hands back: 30.000 characters without BASH_MAX_OUTPUT_LENGTH, and every chunk fits in that", () => {
  // A judge that runs as a subagent of Claude Code without the variable: longer output would be cut in the middle while its chunks count as read.
  assert.ok(maxAnswer({}) + 1_000 <= 30_000, `${maxAnswer({})}`);
  assert.ok(MAX_CHUNK + 1_000 <= 30_000, "a chunk asked for by itself fits too");
  assert.ok(chunksOf(dossier.evidence.controls).every((chunk) => chunk.length <= MAX_CHUNK));
  // An agent that loep starts gets more, never more than it hands back.
  assert.ok(maxAnswer({ BASH_MAX_OUTPUT_LENGTH: "50000" }) > maxAnswer({}));
  assert.ok(maxAnswer({ BASH_MAX_OUTPUT_LENGTH: "50000" }) + 1_000 <= 50_000);
  assert.equal(maxAnswer({ BASH_MAX_OUTPUT_LENGTH: "niets" }), maxAnswer({}));
});

test("a part counts as read when every chunk of it, or every part inside it, was shown", () => {
  const path = ["evidence", "controls"];
  const of = chunksOf(dossier.evidence.controls).length;
  assert.ok(of > 1);
  assert.deepEqual(readProgress(dossier, path, []), { read: 0, of, complete: false });
  const all = Array.from({ length: of }, (_, position) => chunkRead(path, position + 1, of));
  assert.deepEqual(readProgress(dossier, path, all.slice(0, -1)), { read: of - 1, of, complete: false });
  assert.equal(readProgress(dossier, path, all).complete, true);
  const inside = ["pagesExamined", "note", "rows"].flatMap((key) => {
    const at = [...path, key];
    const count = chunksOf(dossier.evidence.controls[key as "rows"]).length;
    return Array.from({ length: count }, (_, position) => chunkRead(at, position + 1, count));
  });
  assert.equal(readProgress(dossier, path, inside).complete, true, "read part by part");
  assert.equal(readProgress(dossier, path, inside.filter((read) => read.path.at(-1) !== "note")).complete, false);
});

test("dossier reads the dossier of the session's own task, keeps what it showed, and check-verdict counts only this version", async (context) => {
  // A shell that hands back 40.000 characters: room for the overview and one chunk of the part that counts, not two.
  const shell = process.env["BASH_MAX_OUTPUT_LENGTH"];
  process.env["BASH_MAX_OUTPUT_LENGTH"] = "40000";
  context.after(() => (shell === undefined ? delete process.env["BASH_MAX_OUTPUT_LENGTH"] : (process.env["BASH_MAX_OUTPUT_LENGTH"] = shell)));
  mkdirSync(join(dir, "tasks", "1.1.1"), { recursive: true });
  const text = JSON.stringify(dossier);
  writeFileSync(join(dir, "tasks", "1.1.1", "dossier.json"), text);
  writeFileSync(join(dir, "tasks", "index.json"), JSON.stringify({ tasks: [{ criterion: "1.1.1", dossier: "tasks/1.1.1/dossier.json", judge: { session: "b-111" }, verify: { session: "v-111" }, finish: { session: "a-111" } }] }));
  const overview = await dossierAnswer(dir, "b-111", [], undefined);
  assert.equal(overview.print.criterion, "1.1.1");
  assert.match(overview.text, /Telt voor dit criterium[^\n]*\n {2}controls: [\d.]+ tekens in \d+ del(en|)?, gelezen 0 van \d+\. Bevat: pagesExamined, note, rows \(400\)/);
  assert.match(overview.text, /Zoek op waar je het nodig hebt[^\n]*\n {2}legend: /);
  assert.ok(overview.text.split("\n").slice(0, 3).includes(COVERAGE_NOTE_NL), "a dossier with states says at the top that coverage names only what is missing");
  assert.match(overview.text, /Klein, hier voluit:\n[^]*\ncriterion:\n {2}id: 1\.1\.1/, "small parts are shown in full");
  // keyboard.walk, engine and siteStates are small: the overview shows them, and that counts as read.
  // It goes on with whole chunks of what counts, as far as they fit: here the first chunk of controls.
  assert.deepEqual(overview.result.read.map((read) => `${read.path.join("/")} ${read.chunk}`).sort(), ["criterion 1", "evidence/controls 1", "evidence/engine 1", "evidence/keyboard.walk 1", "site 1", "siteStates 1"].sort());
  assert.match(overview.text, /\n## controls, deel 1 van 2\npagesExamined: 2\n/);
  assert.match(overview.text, /Nog niet gelezen van wat telt: controls deel 2\. Lees verder met: loep dossier next$/);
  assert.equal(overview.print.next, "loep dossier next");
  assert.ok(overview.text.length <= maxAnswer(), "an answer stays within what the shell of an agent hands back");
  recordDossierRead(dir, "b-111", overview.result);
  const unread = unreadPartsProblems(dossier, dossierReads(readsOfSession(dir, "b-111"), "tasks/1.1.1/dossier.json", sha256(text)), "b-111");
  assert.equal(unread.length, 1);
  assert.match(unread[0]!, /not read in full: controls \(1 of 2 chunks read\)\. Read them with: loep dossier controls/);

  // next gives what is left of what counts, and then says that everything is read.
  const next = await dossierAnswer(dir, "b-111", ["next"], undefined);
  assert.deepEqual(next.result.read, [chunkRead(["evidence", "controls"], 2, 2)]);
  assert.deepEqual(next.print.shown, ["controls deel 2 van 2"]);
  assert.match(next.text, /^## controls, deel 2 van 2\n\(vervolg van: rows: 400 rijen/);
  recordDossierRead(dir, "b-111", next.result);
  assert.deepEqual(unreadPartsProblems(dossier, dossierReads(readsOfSession(dir, "b-111"), "tasks/1.1.1/dossier.json", sha256(text)), "b-111"), []);
  const done = await dossierAnswer(dir, "b-111", ["next"], undefined);
  assert.deepEqual(done.result.read, []);
  assert.equal(done.print.read, "alles wat telt is gelezen");

  // A part can still be read on its own, chunk by chunk.
  const part = await dossierAnswer(dir, "a-111", ["controls"], undefined);
  assert.equal(part.print.part, "deel 1 van 2");
  assert.equal(part.print.next, "loep dossier controls 2");
  recordDossierRead(dir, "a-111", part.result);
  recordDossierRead(dir, "a-111", (await dossierAnswer(dir, "a-111", ["controls", "2"], undefined)).result);
  assert.match(unreadPartsProblems(dossier, dossierReads(readsOfSession(dir, "a-111"), "tasks/1.1.1/dossier.json", sha256(text)), "a-111").join(), /not read in full: keyboard\.walk/);
  assert.equal(dossierReads(readsOfSession(dir, "b-111"), "tasks/1.1.1/dossier.json", sha256(`${text} `)).length, 0, "a read of another version does not count");
  assert.equal(readsOfSession(dir, "x-111").length, 0, "what one session read is not another's");
  // A read of chunks of another size, or of before the size was noted, does not count, even with the same number of chunks.
  const entry = { dossier: "tasks/1.1.1/dossier.json", dossierSha256: sha256(text), criterion: "1.1.1" };
  const both = [chunkRead(["evidence", "controls"], 1, 2), chunkRead(["evidence", "controls"], 2, 2)];
  assert.equal(dossierReads([{ ...entry, read: both }], entry.dossier, entry.dossierSha256).length, 2);
  assert.deepEqual(dossierReads([{ ...entry, read: both.map((read) => ({ ...read, size: 40_000 })) }], entry.dossier, entry.dossierSha256), []);
  assert.deepEqual(dossierReads([{ ...entry, read: both.map(({ size: _size, ...read }) => read as DossierRead) }], entry.dossier, entry.dossierSha256), []);

  await assert.rejects(dossierAnswer(dir, "b-111", ["controls", "3"], undefined), /controls heeft 2 delen; geef een deel van 1 tot en met 2/);
  await assert.rejects(dossierAnswer(dir, "b-111", ["nergens"], undefined), /geen onderdeel "nergens"; kies uit: controls, keyboard\.walk, engine, criterion/);
  await assert.rejects(dossierAnswer(dir, "r-start", [], undefined), /hoort bij geen opdracht met een dossier; geef je eigen sessie mee met --session <naam uit je opdracht>, of het criterium met --criterion/);
  assert.equal((await dossierAnswer(dir, "r-start", [], "1.1.1")).print.criterion, "1.1.1", "another session names the criterion");
});

test("with a shell that hands back less than a chunk, dossier next still shows the next chunk and says what is left", async (context) => {
  const shell = process.env["BASH_MAX_OUTPUT_LENGTH"];
  process.env["BASH_MAX_OUTPUT_LENGTH"] = "25000";
  context.after(() => (shell === undefined ? delete process.env["BASH_MAX_OUTPUT_LENGTH"] : (process.env["BASH_MAX_OUTPUT_LENGTH"] = shell)));
  assert.ok(maxAnswer() > MAX_CHUNK, "room for one whole chunk with its line");
  mkdirSync(join(dir, "tasks", "1.1.1"), { recursive: true });
  writeFileSync(join(dir, "tasks", "1.1.1", "dossier.json"), JSON.stringify(dossier));
  writeFileSync(join(dir, "tasks", "index.json"), JSON.stringify({ tasks: [{ criterion: "1.1.1", dossier: "tasks/1.1.1/dossier.json", judge: { session: "b-111" }, verify: { session: "v-111" }, finish: { session: "a-111" } }, { criterion: "1.1.1", dossier: "tasks/1.1.1/dossier.json", judge: { session: "k-111" } }] }));
  const shown: string[] = [];
  for (let step = 0; step < 10; step++) {
    const next = await dossierAnswer(dir, "k-111", ["next"], undefined);
    recordDossierRead(dir, "k-111", next.result);
    if (next.result.read.length === 0) {
      assert.equal(next.text, "Alles wat voor dit criterium telt, is in deze sessie helemaal gelezen.");
      break;
    }
    shown.push(...next.result.read.map((read) => `${read.path.join("/")} ${read.chunk}`));
  }
  assert.ok(shown.includes("evidence/controls 1") && shown.includes("evidence/controls 2"), shown.join(", "));
  assert.deepEqual(unreadPartsProblems(dossier, dossierReads(readsOfSession(dir, "k-111"), "tasks/1.1.1/dossier.json", sha256(JSON.stringify(dossier))), "k-111"), []);
});

test("dossier next shows a chunk with a long line that says where it goes on, even when it is longer than an answer", async (context) => {
  const shell = process.env["BASH_MAX_OUTPUT_LENGTH"];
  process.env["BASH_MAX_OUTPUT_LENGTH"] = "25000";
  context.after(() => (shell === undefined ? delete process.env["BASH_MAX_OUTPUT_LENGTH"] : (process.env["BASH_MAX_OUTPUT_LENGTH"] = shell)));
  // A second chunk that starts with where it goes on (up to 1.000 characters) and then a line of almost a whole chunk.
  const big = { criterion: { id: "1.1.1" }, evidence: { big: { [`sleutel-${"k".repeat(940)}`]: { a: "a".repeat(20_000), b: "b".repeat(26_900) } } } };
  const [, second] = chunksOf(big.evidence.big);
  assert.ok(second!.length + 30 > maxAnswer(), `${second!.length} against ${maxAnswer()}`);
  mkdirSync(join(dir, "tasks", "1.1.2"), { recursive: true });
  writeFileSync(join(dir, "tasks", "1.1.2", "dossier.json"), JSON.stringify(big));
  const index = readFileSync(join(dir, "tasks", "index.json"), "utf8");
  context.after(() => writeFileSync(join(dir, "tasks", "index.json"), index));
  writeFileSync(join(dir, "tasks", "index.json"), JSON.stringify({ tasks: [...(JSON.parse(index) as { tasks: unknown[] }).tasks, { criterion: "1.1.2", dossier: "tasks/1.1.2/dossier.json", judge: { session: "g-112" } }] }));
  const shown: string[] = [];
  for (let step = 0; step < 5; step++) {
    const next = await dossierAnswer(dir, "g-112", ["next"], undefined);
    recordDossierRead(dir, "g-112", next.result);
    if (next.result.read.length === 0) break;
    shown.push(...next.result.read.map((read) => `${read.path.join("/")} ${read.chunk}`));
  }
  assert.deepEqual(shown, ["evidence/big 1", "evidence/big 2"]);
});

test("loep dossier prints a line of JSON with the text under it, without a running session", async () => {
  const cli = new URL("../src/cli.ts", import.meta.url).pathname;
  const output = execFileSync(process.execPath, [cli, "session", "dossier", "legend.P01", "--run", dir, "--session", "v-111"], { encoding: "utf8" });
  const [first, ...rest] = output.split("\n");
  assert.deepEqual(JSON.parse(first!), { dossier: "legend.P01", part: "deel 1 van 1", note: "een rij in een tabel is een JSON-lijst met de waarden in de volgorde van de kolommen", coverage: COVERAGE_NOTE_NL });
  assert.match(rest.join("\n"), /^files: pages\/home\nstates: 1 rij, kolommen \["state","open"\]\n {2}\["default","P01"\]/);
  const log = readFileSync(join(dir, "observations", "v-111", "dossier-reads.jsonl"), "utf8").trim().split("\n");
  assert.equal(log.length, 1);
  assert.deepEqual(JSON.parse(log[0]!).read, [chunkRead(["legend", "P01"], 1, 1)]);
});

test("loep dossier and loep audit dossier read the dossier as session dossier does: the task writes it short", () => {
  const cli = new URL("../src/cli.ts", import.meta.url).pathname;
  // The short forms are in the table of every name, and run into no command that stands on its own or is a step.
  assert.deepEqual(SESSION_SHORT_FORMS, { dossier: [["dossier"], ["audit", "dossier"]] });
  const taken = [...AUDIT_COMMANDS, ...DEV_COMMANDS, ...HARNESS_COMMANDS, ...STANDALONE_COMMANDS] as readonly string[];
  for (const words of Object.values(SESSION_SHORT_FORMS).flat()) assert.ok(!taken.includes(words.at(-1)!), words.join(" "));
  for (const words of SESSION_SHORT_FORMS["dossier"]!) {
    const output = execFileSync(process.execPath, [cli, ...words, "legend.P02", "--run", dir, "--session", "x-111", "--criterion", "1.1.1"], { encoding: "utf8" });
    assert.deepEqual(JSON.parse(output.split("\n")[0]!).dossier, "legend.P02", words.join(" "));
  }
});
