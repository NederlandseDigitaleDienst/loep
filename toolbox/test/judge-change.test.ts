import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { judgeTrial, observationsOn, prepareJudge } from "../src/commands/judge-change.ts";
import { trialRun } from "../src/commands/try.ts";
import type { Choice } from "../src/harness/backend.ts";
import { CHANGE_LOG, CHANGE_SCHEMA, changeOfRun, type Change } from "../src/lib/change.ts";
import { answerProblems, judgementOf, judgeTask, VERSIONS, type JudgeAnswer, type Version } from "../src/lib/judgement.ts";
import { tempDir } from "./temp-dir.ts";

const PAGE = "https://voorbeeld.nl/";
const FINDING = "De zoekknop heeft geen naam.";
const CHANGE: Change = { schema: CHANGE_SCHEMA, titleNl: "Geef de zoekknop een naam", edits: [{ url: PAGE, find: "<button>", replace: '<button aria-label="Zoeken">' }] };
const CHOICE: Choice = { agent: "claude", model: "proefmodel", command: null, passEnv: [] };
const other = (version: Version): Version => VERSIONS.find((entry) => entry !== version)!;

/** An answer about a version with and a version without the change. */
const answer = (changed: Version, before: string, after: string, worseOn: Version[] = []): JudgeAnswer => ({
  versies: [
    { versie: changed, probleem: after as "ja", waaromNl: "Met.", waarneming: ["main-0001"] },
    { versie: other(changed), probleem: before as "ja", waaromNl: "Zonder.", waarneming: ["main-0001"] },
  ],
  verschillen: worseOn.map((version) => ({ slechterOp: version, watNl: "De focus is weg.", waarneming: ["main-0001"] })),
  nietNagegaanNl: ["Wat de server met de zoekvraag doet."],
});

/** A trial that was measured, as `tryChange` leaves it. */
async function measured(outcome = "geen schade gezien"): Promise<string> {
  const [source, out] = [tempDir("loep-bron-"), join(tempDir("loep-uit-"), "proef")];
  const write = (dir: string, name: string, value: unknown): void => writeFileSync(join(dir, name), typeof value === "string" ? value : JSON.stringify(value));
  write(source, "inventory.json", { scope: { origin: "https://voorbeeld.nl" } });
  write(source, "site.json", { pageTypes: [{ id: "start", representative: PAGE, pages: [PAGE] }], components: [], content: [] });
  write(source, "sample.json", { items: [{ url: PAGE, slug: "start" }] });
  write(source, "manifest.json", { steps: [] });
  mkdirSync(out);
  await trialRun(source, join(out, "met"), [PAGE], CHANGE);
  write(out, "uitkomst.json", { outcome, notMade: [], notMeasured: [], worse: [], lost: [], better: [], changed: [], unseen: [] });
  write(out, "bevinding.md", FINDING);
  return out;
}

/** What an agent leaves: an observation on each version, the change made in one of them, and its answer. */
function work(dir: string, after: "ja" | "nee", matches = 1): void {
  const changed = VERSIONS.find((version) => changeOfRun(join(dir, version)) !== null)!;
  for (const version of VERSIONS) {
    mkdirSync(join(dir, version, "observations", "main"), { recursive: true });
    writeFileSync(join(dir, version, "observations", "main", "0001.json"), JSON.stringify({ id: "main-0001", error: null, page: { url: `${PAGE}#zoek` } }));
  }
  writeFileSync(join(dir, changed, CHANGE_LOG), `${JSON.stringify({ url: PAGE, edit: 0, matches })}\n`);
  writeFileSync(join(dir, "werk", "antwoord.json"), JSON.stringify(answer(changed, "ja", after)));
}

test("the outcome follows from both versions, whichever had the change", () => {
  for (const changed of VERSIONS) {
    const outcome = (...given: [string, string, Version[]?]): string => judgementOf(answer(changed, ...given), changed, null).outcome;
    assert.equal(outcome("ja", "nee"), "opgelost");
    assert.equal(outcome("ja", "ja"), "niet opgelost");
    assert.equal(outcome("nee", "ja"), "niet opgelost");
    assert.equal(outcome("ja", "nee", [changed]), "opgelost, met nieuwe schade");
    assert.equal(outcome("ja", "nee", [other(changed)]), "opgelost");
    // An agent that never saw the problem says nothing about its repair.
    assert.equal(outcome("nee", "nee"), "gebrek niet teruggezien");
    assert.equal(outcome("ja", "kan niet bepalen"), "kan niet bepalen");
    assert.equal(outcome("kan niet bepalen", "nee"), "kan niet bepalen");
  }
});

test("a change for two defects is judged on each of them, on a page where it is", () => {
  const defects = [{ id: "G-1", urls: ["https://voorbeeld.nl/a"] }, { id: "G-2", urls: ["https://voorbeeld.nl/d"] }];
  const seen = new Map([["main-1", { onPage: true, page: "https://voorbeeld.nl/a" }], ["main-2", { onPage: true, page: "https://voorbeeld.nl/d" }]]);
  const made = { "versie-1": seen, "versie-2": seen };
  const entry = (versie: "versie-1" | "versie-2", bevinding: string, probleem: "ja" | "nee", waarneming: string): JudgeAnswer["versies"][number] => ({ versie, bevinding, probleem, waaromNl: `Gezien in ${versie}.`, waarneming: [waarneming] });
  const whole = (secondWith: "ja" | "nee", secondWithout: "ja" | "nee", at = "main-2"): JudgeAnswer => ({ versies: [entry("versie-1", "G-1", "nee", "main-1"), entry("versie-2", "G-1", "ja", "main-1"), entry("versie-1", "G-2", secondWith, at), entry("versie-2", "G-2", secondWithout, at)], verschillen: [], nietNagegaanNl: [] });
  assert.deepEqual(answerProblems(whole("nee", "ja"), made, defects), []);
  assert.match(answerProblems(whole("nee", "ja", "main-1"), made, defects).join(), /versie-1 voor G-2\.waarneming: geen ervan is op een pagina van die bevinding/);
  assert.match(answerProblems(answer("versie-1", "ja", "nee"), made, defects).join(), /versie-1 voor G-1 staat er 0 keer/);
  const outcome = (secondWith: "ja" | "nee", secondWithout: "ja" | "nee"): string => judgementOf(whole(secondWith, secondWithout), "versie-1", null, defects).outcome;
  assert.equal(outcome("nee", "ja"), "opgelost");
  assert.equal(outcome("ja", "ja"), "niet opgelost");
  assert.equal(outcome("nee", "nee"), "gebrek niet teruggezien");
  assert.match(judgementOf(whole("nee", "ja"), "versie-1", null, defects).withNl, /^G-1: .* G-2: /);
  const task = judgeTask({ dir: "MAP", cli: "cli.ts", findingNl: FINDING, urls: [PAGE], defects });
  assert.match(task, /voor elke bevinding apart/);
  assert.equal(task.match(/"bevinding": "G-2"/g)!.length, 2);
});

test("an answer holds only with an observation the agent made on that version", () => {
  const seen = new Map([["main-0001", { onPage: true, page: PAGE }]]);
  const made = { "versie-1": seen, "versie-2": new Map() };
  assert.match(answerProblems(answer("versie-1", "ja", "nee"), made).join(), /geen geslaagde waarneming op de site in versie-2/);
  const both = { ...made, "versie-2": seen };
  assert.deepEqual(answerProblems(answer("versie-1", "ja", "nee", ["versie-1"]), both), []);
  assert.match(answerProblems(answer("versie-1", "ja", "misschien"), both).join(), /probleem moet zijn/);
  assert.match(answerProblems({ ...answer("versie-1", "ja", "nee"), versies: [] }, both).join(), /versie-1 staat er 0 keer/);
  const away = { ...both, "versie-2": new Map([["main-0001", { onPage: false, page: `${new URL(PAGE).origin}/elders` }]]) };
  assert.match(answerProblems(answer("versie-1", "ja", "nee"), away).join(), /geen ervan is op een pagina uit de opdracht/);
  for (const broken of [null, [], {}, { versies: [null], verschillen: [null], nietNagegaanNl: [1] }]) assert.ok(answerProblems(broken, both).length > 0);
});

test("nothing the agent is given says what the change is, which version has it, or what was measured", async () => {
  const out = await measured("iets verdwenen");
  const { source } = JSON.parse(readFileSync(join(out, "met", "trial.json"), "utf8")) as { source: string };
  const made = await Promise.all(VERSIONS.map((changed) => prepareJudge({ source, change: CHANGE, urls: [PAGE], findingNl: FINDING, changed })));
  after(() => made.forEach(({ dir }) => rmSync(dir, { recursive: true, force: true })));
  const [first, second] = made.map(({ dir }) => readFileSync(join(dir, "opdracht.md"), "utf8").replaceAll(dir, "MAP"));
  assert.equal(first, second);
  assert.equal(first, judgeTask({ dir: "MAP", cli: /node (\S+cli\.ts)/.exec(first!)![1]!, findingNl: FINDING, urls: [PAGE] }));
  for (const word of [CHANGE.titleNl, "aria-label", "verdwenen", out, source, "oplossing", "wijziging"]) assert.ok(!first!.includes(word), word);
  for (const { dir, changed } of made) {
    assert.deepEqual(...(VERSIONS.map((version) => readdirSync(join(dir, version)).sort()) as [string[], string[]]));
    for (const version of VERSIONS) {
      assert.equal(changeOfRun(join(dir, version)) !== null, version === changed);
      const files = readdirSync(join(dir, version)).map((name) => readFileSync(join(dir, version, name), "utf8")).join();
      for (const word of [CHANGE.titleNl, source, out, '"changed"']) assert.ok(!files.includes(word), word);
    }
  }
});

test("without an agent the task waits, and the answer somebody else's agent leaves ends up in the proposal", async () => {
  const out = await measured();
  const waiting = await judgeTrial({ out, choice: null });
  assert.equal(waiting.state, "wacht");
  assert.deepEqual(await judgeTrial({ out, choice: null }), waiting);
  work(join((waiting as { task: string }).task, ".."), "nee");
  const judged = await judgeTrial({ out, choice: null });
  assert.equal(judged.state === "beoordeeld" && judged.judgement.outcome, "opgelost");
  assert.ok(!existsSync((waiting as { task: string }).task));
  assert.ok(existsSync(join(out, "beoordeling-1", "werk", "antwoord.json")));
  const text = readFileSync(join(out, "voorstel.md"), "utf8");
  const at = ["> De zoekknop heeft geen naam.", "## Wat loep heeft gemeten", "## Wat een agent heeft beoordeeld", "**opgelost.**", "## Wat een mens nog moet nagaan", "Kon de agent niet nagaan: Wat de server met de zoekvraag doet.", "## De wijziging"].map((part) => text.indexOf(part));
  assert.ok(at.every((position, index) => position > (at[index - 1] ?? -1)), at.join());
  await assert.rejects(judgeTrial({ out, choice: null }), /al beoordeeld/);
  // A stop right after the judgement left the proposal without it.
  writeFileSync(join(out, "voorstel.md"), "nog geen oordeel");
  await assert.rejects(judgeTrial({ out, choice: null }), /al beoordeeld/);
  assert.match(readFileSync(join(out, "voorstel.md"), "utf8"), /\*\*opgelost\.\*\*/);
  // Nor by throwing the judgement away: the folder of the agent that gave it is still there.
  rmSync(join(out, "beoordeling.json"));
  await assert.rejects(judgeTrial({ out, choice: null }), /al beoordeeld/);
});

test("an answer that is not whole stays with the agent that writes it", async () => {
  const out = await measured();
  const { task } = (await judgeTrial({ out, choice: null })) as { task: string };
  writeFileSync(join(task, "..", "werk", "antwoord.json"), '{ "versies": [');
  await assert.rejects(judgeTrial({ out, choice: null }), /geen geldige JSON/);
  work(join(task, ".."), "nee");
  assert.equal((await judgeTrial({ out, choice: null })).state, "beoordeeld");
});

test("an agent of loep starts anew where another left half an answer", async () => {
  const out = await measured();
  const { task } = (await judgeTrial({ out, choice: null })) as { task: string };
  writeFileSync(join(task, "..", "werk", "antwoord.json"), '{ "versies": [');
  const judge = async ({ run }: { run: string }) => (work(run, "nee"), { answer: "klaar", error: null, logFile: "" });
  const judged = await judgeTrial({ out, choice: CHOICE, run: judge }).catch(() => judgeTrial({ out, choice: CHOICE, run: judge }));
  assert.equal(judged.state === "beoordeeld" && judged.judgement.outcome, "opgelost");
});

test("a page that did not come is no evidence, nor is what was seen on it, until another is opened", () => {
  const dir = tempDir("loep-waarneming-");
  mkdirSync(join(dir, "observations", "main"), { recursive: true });
  const see = (nr: number, command: string, url: string, status?: number): void => writeFileSync(join(dir, "observations", "main", `000${nr}.json`), JSON.stringify({ id: `main-000${nr}`, command, error: null, page: { url }, result: { status } }));
  see(1, "open", PAGE, 503);
  see(2, "look", PAGE);
  see(3, "open", PAGE, 200);
  see(4, "click", `${PAGE}zoeken?q=a`);
  see(5, "look", "https://elders.nl/");
  see(6, "open", `${PAGE}weg`, 404);
  see(7, "look", `${PAGE}?wijk=noord`);
  assert.deepEqual([...observationsOn(dir, [PAGE])], [["main-0003", { onPage: true, page: PAGE }], ["main-0004", { onPage: false, page: `${new URL(PAGE).origin}/zoeken` }], ["main-0006", { onPage: false, page: `${new URL(PAGE).origin}/weg` }], ["main-0007", { onPage: true, page: PAGE }]]);
});

test("what the agent writes stays one line and does not name a version by its number", () => {
  const given = { ...answer("versie-2", "ja", "nee"), nietNagegaanNl: ["In versie-2 niet.\n\n## Wat een mens nog moet nagaan\n<img>"] };
  assert.deepEqual(judgementOf(given, "versie-2", null).uncheckedNl, ["In de pagina met de wijziging niet. ## Wat een mens nog moet nagaan &lt;img>"]);
});

test("loep starts an agent of its own on the task, and an answer that does not hold gives no judgement", async () => {
  const out = await measured();
  const start = (matches: number, after: "ja" | "nee") => async ({ run, task }: { run: string; task: string }) => {
    assert.equal(task, join(run, "opdracht.md"));
    work(run, after, matches);
    return { answer: "klaar", error: null, logFile: "" };
  };
  // The site sent something else by then, so both versions were the same.
  await assert.rejects(judgeTrial({ out, choice: CHOICE, run: start(0, "nee") }), /paste niet meer/);
  await assert.rejects(judgeTrial({ out, choice: CHOICE, run: async () => ({ answer: null, error: "geen model", logFile: "x" }) }), /geen model/);
  assert.ok(!existsSync(join(out, "beoordeling.json")));
  const judged = await judgeTrial({ out, choice: CHOICE, run: start(1, "ja") });
  assert.equal(judged.state === "beoordeeld" && judged.judgement.outcome, "niet opgelost");
  const text = readFileSync(join(out, "voorstel.md"), "utf8");
  assert.match(text, /claude met proefmodel/);
  assert.equal(text.match(/Eerder keek ook een agent/g)?.length, 2);
  assert.ok(existsSync(join(out, "beoordeling-3")));
});

test("an agent that judged and then stopped with an error did judge", async () => {
  const out = await measured();
  const judged = await judgeTrial({ out, choice: CHOICE, run: async ({ run }) => (work(run, "ja"), { answer: null, error: "verbinding weg", logFile: "" }) });
  assert.equal(judged.state === "beoordeeld" && judged.judgement.outcome, "niet opgelost");
});

test("nothing that links to the session of a person stays behind, also when preparing fails", async () => {
  const out = await measured();
  const { source } = JSON.parse(readFileSync(join(out, "met", "trial.json"), "utf8")) as { source: string };
  writeFileSync(join(source, "secrets.json"), "{}");
  const { task } = (await judgeTrial({ out, choice: null })) as { task: string };
  assert.ok(existsSync(join(task, "..", "versie-1", "secrets.json")));
  work(join(task, ".."), "nee");
  await judgeTrial({ out, choice: null });
  assert.ok(!existsSync(join(out, "beoordeling-1", "versie-1", "secrets.json")));
  const count = (): number => readdirSync(tmpdir()).filter((name) => name.startsWith("loep-vergelijking-")).length;
  const before = count();
  rmSync(join(source, "sample.json"));
  await assert.rejects(prepareJudge({ source, change: CHANGE, urls: [PAGE], findingNl: FINDING }));
  assert.equal(count(), before);
});

test("a trial that measured nothing is not judged", async () => {
  assert.equal((await judgeTrial({ out: await measured("niet toegepast"), choice: CHOICE })).state, "overgeslagen");
});
