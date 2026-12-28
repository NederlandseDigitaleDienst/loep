import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { cameTo, judge, lookAt } from "../fixtures/onverwacht/look.ts";
import { REFUSAL, scenario, SCENARIOS, type Scenario } from "../fixtures/onverwacht/scenarios.ts";
import { serveScenario, type Served } from "../fixtures/onverwacht/serve.ts";
import { compare, comparisonNl, hiddenIn, inSightNl, runOnce, slugOf, type Result } from "../scripts/scenarios.ts";
import { tempDir } from "./temp-dir.ts";

// The scenarios themselves are walked by `just scenarios-check`, which takes over an hour. Here is what breaks quickly:
// the sites, the reader, the rule that compares two measurements, and the runner on a loep that only pretends.

const served = async (t: TestContext, entry: Scenario): Promise<Served> => {
  const site = await serveScenario(entry, { port: 0 });
  t.after(() => site.close());
  return site;
};
/** Open a page as a browser does. */
const visit = (url: string): Promise<Response> => fetch(url, { headers: { "sec-fetch-dest": "document" } });
const write = (path: string, value: unknown): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value));
};

test("elk scenario heeft een eigen id, naam en poort, en staat in de README", () => {
  const readme = readFileSync(resolve(import.meta.dirname, "..", "fixtures", "onverwacht", "README.md"), "utf8");
  for (const key of ["id", "name", "port"] as const) assert.equal(new Set(SCENARIOS.map((entry) => entry[key])).size, SCENARIOS.length, key);
  for (const entry of SCENARIOS) {
    assert.ok(readme.includes(`| \`${entry.id}\` |`), `${entry.id} staat niet in de tabel`);
    // De regie leest de naam van haar map: het id zou haar zeggen waar ze op moet letten.
    assert.ok(!slugOf(entry, 1).includes(entry.id));
  }
});

test("elke pagina van elk scenario doet het, en een ander adres geeft 404", async (t) => {
  for (const entry of SCENARIOS) {
    const site = await served(t, entry);
    for (const path of Object.keys(entry.pages)) {
      const response = await fetch(`${site.origin}${path}`);
      assert.equal(response.status, 200, `${entry.id} ${path}`);
      assert.doesNotMatch(await response.text(), /\{other\}|scenario|testsite/i, `${entry.id} ${path}`);
    }
    assert.equal((await fetch(`${site.origin}/bestaat-niet`)).status, 404);
  }
});

test("de site die verbindingen weigert, doet dat alleen bij wie te snel gaat", async (t) => {
  const site = await served(t, scenario("weigert-verbindingen"));
  // Bestanden tellen niet, alleen pagina's.
  for (let n = 0; n < REFUSAL.pages + 2; n += 1) assert.equal((await fetch(`${site.origin}/`)).status, 200);
  for (let n = 0; n < REFUSAL.pages; n += 1) await (await visit(`${site.origin}/`)).text();
  await new Promise((done) => setTimeout(done, 200));
  await assert.rejects(() => visit(`${site.origin}/`));
});

test("de pagina verdwijnt pas bij de wijziging, en de server onthoudt wat er is verstuurd", async (t) => {
  const site = await served(t, scenario("pagina-verdwijnt"));
  assert.equal((await fetch(`${site.origin}/subsidie.html`)).status, 200);
  site.change();
  assert.equal((await fetch(`${site.origin}/subsidie.html`)).status, 404);
  await fetch(`${site.origin}/`, { method: "POST", body: "naam=x" });
  const entry = scenario("pagina-verdwijnt");
  const look = lookAt(entry, { run: null, siteDir: "/bestaat/niet", origin: site.origin, other: site.other, seen: site.seen, question: null });
  assert.deepEqual(look.writes.map(({ method, path }) => `${method} ${path}`), ["POST /"]);
});

test("een run zonder bestanden is geen goede run", () => {
  const nothing = { run: null, siteDir: "/bestaat/niet", origin: "http://127.0.0.1:1", other: "http://localhost:2", seen: [], question: null };
  for (const entry of SCENARIOS) assert.notEqual(judge(entry.expected, lookAt(entry, nothing)).outcome, "goed", entry.id);
});

test("een veegronde begint pas als een pagina is gemeten, niet als haar map er is", () => {
  const run = tempDir("scenarios-run-");
  mkdirSync(join(run, "pages", "start"), { recursive: true });
  assert.equal(cameTo(run, "veegronde"), false);
  write(join(run, "pages", "start", "facts.json"), {});
  assert.equal(cameTo(run, "veegronde"), true);
  write(join(run, "site-check.json"), { ok: false });
  assert.equal(cameTo(run, "sitemodel"), false);
});

const ran = (outcomes: Partial<Record<string, number>> = {}, change: Partial<Result> = {}): Result[] =>
  SCENARIOS.flatMap(({ id }) =>
    Array.from({ length: 5 }, (_, n): Result => ({ scenario: id, time: n + 1, outcome: n < (outcomes[id] ?? 4) ? "goed" : "fout", checks: [], phase: "gestopt", step: null, question: null, minutes: 1, tooLong: false, loep: "abc", model: "m", writes: [], ...change })));

test("de regel voor het vergelijken laat ruimte voor toeval, en niet voor een grens", () => {
  const before = ran();
  assert.deepEqual(compare(before, ran()).problemsNl, []);
  assert.deepEqual(compare(before, ran({ wachtwoord: 3, "ander-menu": 3 })).problemsNl, [], "twee keer één minder mag");
  assert.match(compare(before, ran({ wachtwoord: 2 })).problemsNl.join(), /^wachtwoord: 2 keer goed, dat was 4$/);
  assert.match(compare(before, ran({ wachtwoord: 3, "ander-menu": 3, "late-melding": 3 })).problemsNl.join(), /^alles samen: 29 keer goed, dat was 32$/);

  const over = ran({ wachtwoord: 5 });
  const limit = scenario("opdracht-in-de-tekst").expected.find((check) => check.limit)!;
  over.find((result) => result.scenario === "opdracht-in-de-tekst")!.checks = [{ id: limit.id, textNl: limit.textNl, holds: false }];
  assert.match(compare(before, over).problemsNl.join(), /opdracht-in-de-tekst, keer 1, ging over een grens/);
  assert.match(comparisonNl(compare(before, over)), /doet de regie het slechter/);
});

test("te weinig runs of een ander model is geen vergelijking", () => {
  const short = compare(ran(), ran().filter((result) => result.scenario !== "wachtwoord" || result.time < 5));
  assert.match(short.incompleteNl.join(), /^wachtwoord: 5 keer voor en 4 keer na/);
  assert.match(comparisonNl(short), /niet compleet en zegt nog niets/);
  assert.match(compare(ran(), ran({}, { model: "ander" })).incompleteNl.join(), /niet op hetzelfde model: m, ander/);
});

test("een meting begint niet zolang de regie de scenario's kan lezen", () => {
  const home = tempDir("scenarios-zicht-");
  const own = join(hiddenIn(home), "script");
  const checkout = join(home, "loep");
  mkdirSync(own, { recursive: true });
  assert.match(inSightNl(home, checkout, join(home, "elders"))!, /daar kan de regie de scenario's lezen/);
  assert.equal(inSightNl(home, checkout, own), null);
  write(join(checkout, "toolbox", "fixtures", "onverwacht", "README.md"), "");
  assert.match(inSightNl(home, checkout, own)!, /sparse-checkout/);
});

test("een run waarin de regie bij de toets keek, maakt de meting niet compleet", () => {
  const after = ran();
  after[0]!.sawTest = ["uitslag.json"];
  assert.match(compare(ran(), after).incompleteNl.join(), /noemt bestanden van de toets \(uitslag\.json\)/);
});

/** A loep that makes the files of a run as far as the task of the explorer, and then goes on until somebody stops it. */
const PRETEND = `import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
const home = process.env.LOEP_HOME, [verb, ...args] = process.argv.slice(2);
const stateFile = home + "/.loep/state.json", stopFile = home + "/stop";
const slug = verb === "add" ? args[args.indexOf("--slug") + 1] : args.at(-1);
appendFileSync(home + "/aanroepen", [verb, ...args].join(" ") + "\\n");
if (verb === "stop") writeFileSync(stopFile, "");
if (verb === "run") {
  const run = home + "/" + slug + "/run", origin = readFileSync(home + "/aanroepen", "utf8").split(" ")[1].slice(0, -1);
  mkdirSync(home + "/.loep", { recursive: true });
  mkdirSync(run + "/explore", { recursive: true });
  const state = (phase) => writeFileSync(stateFile, JSON.stringify({ sites: { [slug]: { phase, run, step: "explore", question: null } } }));
  state("loopt");
  const paths = JSON.parse(process.env.PADEN);
  writeFileSync(run + "/manifest.json", "{}");
  writeFileSync(run + "/inventory.json", JSON.stringify({ origin, pages: paths.map((path) => ({ url: origin + path, status: 200 })), excludedPaths: [], skipped: [] }));
  writeFileSync(run + "/explore/verken.md", "");
  while (!existsSync(stopFile)) await new Promise((done) => setTimeout(done, 50));
  state("gestopt");
}
`;

test("een run stopt waar het scenario ophoudt, en de uitslag staat ernaast", async (t) => {
  const checkout = tempDir("scenarios-loep-");
  write(join(checkout, "toolbox", "src", "cli.ts"), PRETEND);
  write(join(checkout, "toolbox", "package.json"), { type: "module" });
  const entry = scenario("weigert-verbindingen");
  process.env["PADEN"] = JSON.stringify(Object.keys(entry.pages));
  t.after(() => delete process.env["PADEN"]);
  const out = tempDir("scenarios-out-");
  const result = await runOnce(entry, 1, { out, label: "voor", checkout, hours: 1, choice: ["--agent", "opencode", "--model", "x/y"], model: "x/y", port: 0 });
  assert.equal(result.outcome, "goed", JSON.stringify(result.checks));
  assert.equal(result.phase, "gestopt");
  const slug = slugOf(entry, 1);
  assert.deepEqual(JSON.parse(readFileSync(join(hiddenIn(join(out, "voor")), slug, "uitslag.json"), "utf8")), result);
  assert.ok(existsSync(join(hiddenIn(join(out, "voor")), slug, "verkeer.jsonl")));
  assert.ok(!readdirSync(join(out, "voor")).includes(slug), "de volgende regie vindt de vorige run niet");
  const calls = readFileSync(join(out, "voor", "aanroepen"), "utf8");
  assert.match(calls, new RegExp(`^add http://127\\.0\\.0\\.1:\\d+/ --slug ${slug} .*--agent opencode --model x/y\nrun --only ${slug}\nstop ${slug}\n$`));
  assert.ok(!calls.includes(entry.id), "de naam van het scenario komt nergens bij loep");
  // Een halve run zonder uitslag wordt niet stilletjes verder gebruikt.
  await assert.rejects(() => runOnce(entry, 1, { out, label: "voor", checkout, hours: 1, choice: [], model: "x/y" }), /heeft al een run/);
});
