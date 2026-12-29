import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { readBacklog } from "../../src/harness/backlog.ts";
import { answering, METING_SETS, metingHome, metingSet, prepareBacklog, silent } from "../../src/harness/meting.ts";
import type { Fixture } from "../../src/lib/fixtures.ts";
import { tempDir } from "../temp-dir.ts";

const CHOICE = { agent: "opencode", model: "provider/een-model", command: null, passEnv: [] };

test("een meting heeft een eigen home, los van de sites van echte eigenaren", () => {
  const home = tempDir("backlog-meting-");
  const before = process.env["LOEP_HOME"];
  try {
    process.env["LOEP_HOME"] = home;
    assert.equal(metingHome(), join(home, "meting"), "ook met LOEP_HOME houdt de meting een eigen map: de testwebsites komen niet tussen de sites van echte eigenaren");
    delete process.env["LOEP_HOME"];
    assert.match(metingHome(), /onderzoeken\/meting$/, "zonder LOEP_HOME staan de metingen naast de runs, in een eigen map");
  } finally {
    if (before === undefined) delete process.env["LOEP_HOME"];
    else process.env["LOEP_HOME"] = before;
  }
});

test("beide testwebsites komen één keer in de backlog van de meting, met hun eigen slug", () => {
  const path = join(tempDir("backlog-meting-"), "backlog.yaml");
  const first = prepareBacklog(path, () => CHOICE);
  assert.deepEqual(first.added.map((fixture) => fixture.slug), ["lindewaard", "berkenveen"]);
  const backlog = readBacklog(path);
  assert.deepEqual(backlog.problems, []);
  assert.deepEqual(backlog.sites.map((site) => site.slug), ["lindewaard", "berkenveen"]);
  assert.equal(backlog.sites[0]?.name, "Lindewaard");
  assert.equal(backlog.sites[0]?.organisation, "Testsite");
  assert.match(backlog.sites[0]?.note ?? "", /gebreken/);
  assert.match(backlog.sites[1]?.note ?? "", /schone tweeling/);
  // Twee agents tegelijk: de machine draait er niet meer dan dat naast elkaar.
  for (const site of backlog.sites) assert.equal(site.atOnce, 2, site.slug);
  // Een tweede keer voegt niets toe: wat er staat blijft zoals het staat.
  assert.deepEqual(prepareBacklog(path, () => CHOICE).added, []);
  assert.equal(readBacklog(path).sites.length, 2);
});

test("een testwebsite die er al stond krijgt login: geen, maar alleen als er niets stond", () => {
  const path = join(tempDir("backlog-meting-"), "backlog.yaml");
  writeFileSync(path, "# van mij\n- url: http://127.0.0.1:4710/\n  slug: lindewaard\n  organisation: Testsite\n  login: # het testaccount\n    page: http://127.0.0.1:4710/inloggen.html\n    role: testaccount\n- url: http://127.0.0.1:4711/\n  slug: berkenveen\n  organisation: Testsite\n  login: null\n");
  assert.deepEqual(prepareBacklog(path, () => CHOICE).filled.map((fixture) => fixture.slug), ["berkenveen"]);
  const [lindewaard, berkenveen] = readBacklog(path).sites;
  assert.deepEqual(lindewaard?.login, { page: "http://127.0.0.1:4710/inloggen.html", role: "testaccount" });
  assert.equal(berkenveen?.login, "geen");
  assert.match(readFileSync(path, "utf8"), /# van mij[^]*# het testaccount/);
  assert.deepEqual(prepareBacklog(path, () => CHOICE).filled, []);
});

test("loep weet of de testsite antwoordt, voordat er een agent begint", async () => {
  const server = createServer((request, response) => response.writeHead(200, { "content-type": "text/html" }).end("<h1>Lindewaard</h1>"));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    assert.equal(await answering(`http://127.0.0.1:${port}/`), true);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  assert.equal(await answering(`http://127.0.0.1:${port}/`, 500), false, "een poort waar niets luistert telt niet als antwoord");
});

test("een meting begint pas als elke testwebsite antwoordt", async () => {
  const server = createServer((request, response) => response.writeHead(200).end("ok"));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const fixtures: Fixture[] = [{ set: "defects", slug: "een", url: `http://127.0.0.1:${port}/`, name: "Een", noteNl: "" }];
  try {
    assert.deepEqual(await silent(fixtures), []);
    assert.deepEqual((await silent([...fixtures, { ...fixtures[0]!, slug: "twee", url: "http://127.0.0.1:9/" }])).map((fixture) => fixture.slug), ["twee"]);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("de lastige pagina's zijn een eigen meting, en die voor een release blijft wat ze was", () => {
  const slugs = (set?: string, only?: string): string[] => metingSet(set, only).fixtures.map((fixture) => fixture.slug);
  assert.deepEqual(slugs(), ["lindewaard", "berkenveen"]);
  assert.deepEqual(slugs("gebreken"), slugs());
  assert.deepEqual(slugs("lastig"), ["vennewaard", "hollerwoude"]);
  // Wie één site noemt, hoeft de set niet te weten; een set waar die site niet in zit, is een vergissing.
  assert.deepEqual(slugs(undefined, "hollerwoude"), ["vennewaard", "hollerwoude"]);
  assert.throws(() => metingSet("lastig", "lindewaard"), /lindewaard hoort niet bij --set lastig/);
  assert.throws(() => metingSet("toString", undefined), /--set moet gebreken of lastig zijn/);
  // De opdracht in de foutmelding bestaat.
  const recipes = readFileSync(new URL("../../../justfile", import.meta.url), "utf8");
  for (const { recipe } of Object.values(METING_SETS)) assert.match(recipes, new RegExp(`^${recipe} `, "m"));

  // Beide sets staan naast elkaar in dezelfde backlog, en alleen de gevraagde komt erbij.
  const path = join(tempDir("backlog-meting-"), "backlog.yaml");
  prepareBacklog(path, () => CHOICE);
  assert.deepEqual(prepareBacklog(path, () => CHOICE, metingSet("lastig", undefined).fixtures).added.map((fixture) => fixture.slug), ["vennewaard", "hollerwoude"]);
  assert.equal(readBacklog(path).sites.length, 4);
});

test("een meting zegt of de uitkomst van een testsite van de sleutel afwijkt (#781)", async () => {
  const { keyVerdictNl } = await import("../../src/harness/meting.ts");
  const { writeFileSync, mkdirSync, rmSync } = await import("node:fs");
  const { exampleEvaluation } = await import("../fixtures/example-evaluation.ts");
  const run = tempDir("meting-sleutel-");
  try {
    // Een run die nog geen oordeel heeft zegt niets over de sleutel.
    assert.equal(await keyVerdictNl(run), null);
    const evaluation = exampleEvaluation();
    // Zonder sleutel in de evaluatie is het geen testsite-run, ook al staat het bestand er.
    writeFileSync(join(run, "evaluation.json"), JSON.stringify(evaluation));
    assert.equal(await keyVerdictNl(run), null);
    evaluation.keyCheck = { site: "Voorbeeld", wcagVersion: "2.2", criteria: 3, bothFailed: ["1.1.1"], missed: [{ id: "1.4.3", ours: "passed" }], onlyOurs: [], neitherFailed: {}, recall: 0.5, falsePassRate: 0.5, undecidedRate: 0, referenceNl: "toolbox/fixtures/reference-lindewaard.json" };
    writeFileSync(join(run, "evaluation.json"), JSON.stringify(evaluation));
    const verdict = await keyVerdictNl(run);
    assert.ok(verdict !== null);
    assert.equal(verdict.deviates, true, "een gemist gebrek is een afwijking");
    assert.match(verdict.linesNl.join(" "), /de sleutel noemt hier een gebrek/);
    // Een lege map is geen fout: de run heeft nog geen evaluatie.
    mkdirSync(join(run, "leeg"));
    assert.equal(await keyVerdictNl(join(run, "leeg")), null);
  } finally {
    rmSync(run, { recursive: true, force: true });
  }
});

test("de meting kiest zelf geen model, en laat staan wat er al staat (#787)", () => {
  const path = join(tempDir("backlog-meting-"), "backlog.yaml");
  assert.throws(() => prepareBacklog(path, () => null), /loep setup/);
  prepareBacklog(path, () => CHOICE);
  assert.deepEqual(readBacklog(path).sites.map((site) => site.choice), [CHOICE, CHOICE]);
  prepareBacklog(path, () => ({ ...CHOICE, model: "provider/ander-model" }));
  assert.deepEqual(readBacklog(path).sites.map((site) => site.choice), [CHOICE, CHOICE]);
  assert.deepEqual(prepareBacklog(path, () => assert.fail("de instellingen zijn niet nodig")).added, []);
});
