import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { ReferenceAudit, ReferenceFinding } from "../src/lib/compare.ts";
import type { ReportFinding } from "../src/lib/evaluation.ts";
import type { KeyCheck } from "../src/lib/keycheck.ts";
import { keyCheckDeviates, keyCheckFor, keyCheckLinesNl, unfoundedOf } from "../src/lib/keycheck.ts";
import { renderHtml } from "../src/lib/report-html.ts";
import { renderMarkdown } from "../src/lib/report-markdown.ts";
import { exampleEvaluation } from "./fixtures/example-evaluation.ts";
import { tempDir } from "./temp-dir.ts";

/*
 * A run on loep's own test sites knows what the site holds: the key in toolbox/fixtures says where the
 * defects are. The evaluation of such a run is laid next to that key while it is made, so a judgement
 * that drifts from it shows up in the report instead of after someone read four decisions (#781). A
 * real site has no key, and nothing here touches its evaluation.
 */

const check = (overrides: Partial<KeyCheck> = {}): KeyCheck => ({
  site: "Voorbeeld",
  wcagVersion: "2.2",
  criteria: 3,
  bothFailed: ["1.1.1"],
  missed: [{ id: "1.4.3", ours: "passed" }],
  onlyOurs: [],
  neitherFailed: {},
  recall: 0.5,
  falsePassRate: 0.5,
  undecidedRate: 0,
  referenceNl: "toolbox/fixtures/reference-lindewaard.json",
  ...overrides,
});

test("een run zonder sleutel heeft geen toets, en een testsite heeft de hare (#781)", async () => {
  const home = tempDir("keycheck-");
  try {
    const real = join(home, "voorbeeld.nl", "2026-11-30");
    const fixture = join(home, "lindewaard", "2026-11-30");
    mkdirSync(real, { recursive: true });
    mkdirSync(fixture, { recursive: true });
    const evaluation = exampleEvaluation();
    // Een echte site heeft geen sleutel: de uitkomst van die run hangt niet van een fixture af.
    assert.equal(await keyCheckFor(real, evaluation), null);
    // Een echte site die toevallig de slug van een testsite kreeg, is de testsite niet: het adres telt ook.
    evaluation.site.baseUrl = "https://www.voorbeeld.nl/";
    assert.equal(await keyCheckFor(fixture, evaluation), null);
    // De testsite wel, en de toets noemt de sleutel die gebruikt is.
    evaluation.site.baseUrl = "http://127.0.0.1:4710/";
    const found = await keyCheckFor(fixture, evaluation);
    assert.ok(found !== null);
    assert.equal(found.referenceNl, join("toolbox", "fixtures", "reference-lindewaard.json"));
    const reference = JSON.parse(readFileSync("fixtures/reference-lindewaard.json", "utf8")) as { failed: string[] };
    assert.equal(found.criteria > 0, true);
    assert.ok(found.missed.length > 0, "de voorbeeldevaluatie keurt lang niet elk gebrek van de testsite af");
    assert.ok(reference.failed.length > found.bothFailed.length);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("de toets zegt per criterium waar de sleutel en de run verschillen (#781)", () => {
  const evaluation = exampleEvaluation();
  const lines = keyCheckLinesNl(check({ onlyOurs: ["2.4.7"] }), evaluation);
  assert.match(lines[0]!, /bij 2 criteria een gebrek, en deze run keurt er 1 van af \(50%\)/);
  // Wat de sleutel noemt en de run niet afkeurt, met de uitkomst van de run in gewone woorden.
  assert.ok(lines.some((line) => line.startsWith("1.4.3 ") && line.includes("zegt dat het criterium voldoet")), lines.join("\n"));
  // Wat de run afkeurt en de sleutel niet kent, met wat dat kan zijn.
  assert.ok(lines.some((line) => line.includes("een criterium af dat de sleutel niet noemt") && line.includes("2.4.7")), lines.join("\n"));
  assert.equal(keyCheckDeviates(check({ onlyOurs: ["2.4.7"] })), true);
  // Een run die alles van de sleutel afkeurt en niets daarbuiten wijkt niet af.
  const clean = keyCheckLinesNl(check({ missed: [], recall: 1, falsePassRate: 0 }), evaluation);
  assert.equal(keyCheckDeviates(check({ missed: [], recall: 1, falsePassRate: 0 })), false);
  assert.match(clean[0]!, /bij één criterium een gebrek, en deze run keurt er 1 van af \(100%\)\. Geen criterium wordt afgekeurd dat de sleutel niet noemt\./);
});

test("elke bevinding op een plek die de sleutel niet noemt telt als onterecht, ook onder een criterium dat elders terecht faalt", () => {
  const evaluation = exampleEvaluation();
  const all = evaluation.criteria.flatMap((criterion) => criterion.findings);
  const [first] = all as [ReportFinding];
  const page = evaluation.sample.items[Number(first.locations[0]!.page.slice(1)) - 1]!;
  const path = new URL(page.url).pathname;
  const key = (...findings: Partial<ReferenceFinding>[]): ReferenceAudit => ({
    kind: "answer-key", wcagVersion: "2.2", sampleNote: "", outcomeNote: "", failed: [first.criterion],
    findings: findings.map((finding, index) => ({ id: `g${index}`, criterion: first.criterion, page: path, descriptionNl: "", ...finding })),
  });
  evaluation.site.baseUrl = new URL(page.url).origin;
  const outside = (reference: ReferenceAudit): boolean => unfoundedOf(evaluation, reference).outside.some((finding) => finding.id === first.id);

  // Een site zonder gebreken: elke bevinding is onterecht.
  assert.equal(unfoundedOf(evaluation, key()).outside.length, all.length);
  assert.equal(unfoundedOf(evaluation, key()).findings, all.length);
  // Hetzelfde criterium op dezelfde pagina, met een andere pagina ernaast, of overal.
  assert.equal(outside(key({})), false);
  assert.equal(outside(key({ page: `/elders.html, ${path}` })), false);
  assert.equal(outside(key({ page: "alle" })), false);
  // Een gebrek dat dit criterium ook raakt.
  assert.equal(outside(key({ criterion: "9.9.9", alsoCriteria: [first.criterion] })), false);
  // Het criterium faalt terecht, maar op een andere pagina: per criterium valt dat niet op.
  assert.equal(outside(key({ page: "/elders.html" })), true);
  assert.equal(outside(key({ criterion: "9.9.9" })), true);
  // Een ingesloten venster ligt op de pagina waar het in staat.
  const { url } = page;
  Object.assign(page, { url: "http://localhost:4722/speler.html", embeddedOn: [url] });
  assert.equal(outside(key({})), false);

  const lines = keyCheckLinesNl(check({ unfounded: unfoundedOf(evaluation, key()) }), evaluation).join("\n");
  assert.match(lines, new RegExp(`geen gebrek noemt: ${all.length} van de ${all.length} \\(100%\\)`));
  assert.ok(lines.includes(first.titleNl), "welke het zijn staat erbij");
  assert.match(keyCheckLinesNl(check({ unfounded: { findings: 4, outside: [] } }), evaluation).join("\n"), /0 van de 4 \(0%\)/);
});

test("de toets staat in het rapport, met de sleutel erbij (#781)", () => {
  const evaluation = exampleEvaluation();
  evaluation.keyCheck = check();
  const markdown = renderMarkdown(evaluation);
  assert.match(markdown, /## Toets aan de sleutel van de testsite/);
  assert.match(markdown, /de sleutel noemt hier een gebrek, en deze run zegt dat het criterium voldoet/);
  assert.match(markdown, /toolbox\/fixtures\/reference-lindewaard\.json/);
  const html = renderHtml(evaluation);
  assert.match(html, /id="sleutel"/);
  assert.match(html, /Toets aan de sleutel van de testsite/);
  // Een rapport van een echte site heeft het hoofdstuk niet.
  assert.doesNotMatch(renderMarkdown(exampleEvaluation()), /Toets aan de sleutel/);
});
