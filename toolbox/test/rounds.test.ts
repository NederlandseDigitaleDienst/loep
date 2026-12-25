import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { publish, writeSiteIndex } from "../src/commands/publish.ts";
import { canonicalJson } from "../src/lib/canonical.ts";
import type { CriterionOutcome, Evaluation } from "../src/lib/evaluation.ts";
import { compareWithPrevious, type Publication, type PublicationV1, type Round } from "../src/lib/rounds.ts";
import { siteIndex, withRoundBar } from "../src/lib/rounds-html.ts";
import { exampleEvaluation } from "./fixtures/example-evaluation.ts";
import { tempDir } from "./temp-dir.ts";

const SITE = { site: { name: "Gemeente <Voorbeeld>", baseUrl: "https://example.nl/" } };

const round = (date: string, outcomes: Record<string, CriterionOutcome>, extra: Partial<Publication> = {}): Round & { publication: Publication } => ({
  dir: date,
  publication: {
    schema: "loep/publication/2",
    site: SITE.site.name,
    baseUrl: SITE.site.baseUrl,
    evaluatedAt: `${date}T10:00:00.000Z`,
    evaluationSha256: date.replaceAll("-", "").padEnd(64, "0"),
    sealSha256: null,
    signed: false,
    signedAt: null,
    signedBy: null,
    status: { "2.1": "C", "2.2": "C" },
    files: ["index.html"],
    madeWithNl: "loep 0.47.1",
    scope: { origins: ["https://example.nl"], excludedNl: ["Pdf-bestanden"] },
    sample: { populationSize: 40, pages: ["https://example.nl/", "https://example.nl/contact"] },
    defects: 3,
    criteria: Object.entries(outcomes).map(([id, outcome]) => ({ id, titleNl: `Titel ${id}`, level: id === "1.4.3" ? "AA" : "A", versions: id === "4.1.1" ? ["2.1"] : ["2.1", "2.2"], outcome })),
    followsUpSha256: null,
    ...extra,
  },
});
const old = (date: string): Round => {
  const { schema: _schema, madeWithNl: _made, scope: _scope, sample: _sample, defects: _defects, criteria: _criteria, followsUpSha256: _follows, ...base } = round(date, {}).publication;
  return { dir: date, publication: { schema: "loep/publication/1", ...base } satisfies PublicationV1 };
};

test("rounds are compared per criterion, and an open outcome is neither solved nor new", () => {
  const then = round("2026-01-01", { "1.1.1": "failed", "1.3.1": "passed", "1.4.1": "failed", "1.4.3": "cantTell", "2.1.1": "failed", "2.4.1": "cantTell", "2.4.2": "passed", "3.1.1": "inapplicable", "3.1.2": "untested" });
  const now = round("2026-06-01", { "1.1.1": "passed", "1.3.1": "failed", "1.4.1": "failed", "1.4.3": "failed", "2.1.1": "cantTell", "2.4.1": "cantTell", "2.4.2": "inapplicable", "3.1.1": "passed", "3.1.2": "passed" });
  const comparison = compareWithPrevious(now, [now, then])!;
  assert.deepEqual(Object.fromEntries(comparison.changes.map((group) => [group.change, group.criteria.map((criterion) => criterion.id)])), {
    fresh: ["1.3.1"],
    remained: ["1.4.1"],
    solved: ["1.1.1"],
    judged: ["1.4.3", "3.1.2"],
    reopened: ["2.1.1"],
    stillOpen: ["2.4.1"],
  });
  assert.equal(comparison.unchanged, 2);
  assert.deepEqual(comparison.reasonsNl, [], "both were done the same way");
  assert.equal(compareWithPrevious(then, [now, then]), null, "the first round has nothing before it");
});

test("a round is compared with the one it follows up, else with the one before it", () => {
  const first = round("2026-01-01", { "1.1.1": "failed" });
  const other = round("2026-03-01", { "1.1.1": "passed" });
  const follows = round("2026-06-01", { "1.1.1": "passed" }, { followsUpSha256: first.publication.evaluationSha256 });
  assert.equal(compareWithPrevious(follows, [follows, other, first])!.previous.dir, "2026-01-01");
  assert.equal(compareWithPrevious(other, [follows, other, first])!.previous.dir, "2026-01-01");
  const elsewhere = round("2026-06-01", { "1.1.1": "passed" }, { followsUpSha256: "f".repeat(64) });
  assert.equal(compareWithPrevious(elsewhere, [elsewhere, other, first])!.previous.dir, "2026-03-01", "the one it follows up is not published here");
});

test("another version, scope or sample is said with the reason, in the comparison and in the chart", () => {
  const then = round("2026-01-01", { "1.1.1": "failed" });
  const reasons = (extra: Partial<Publication>): string => {
    const now = round("2026-06-01", { "1.1.1": "passed" }, extra);
    const found = compareWithPrevious(now, [now, then])!.reasonsNl;
    const index = siteIndex(SITE, [now, then]);
    assert.equal(index.includes('class="break"'), found.length > 0);
    assert.equal(index.includes("Deze rondes zijn niet op dezelfde manier gemeten"), found.length > 0);
    return found.join("\n");
  };
  assert.equal(reasons({}), "");
  // The same page with and without a slash at the end is the same page.
  assert.equal(reasons({ sample: { populationSize: 40, pages: ["https://example.nl/contact/", "https://example.nl"] } }), "");
  assert.match(reasons({ madeWithNl: "loep 0.48.0" }), /^Een andere versie van loep: toen loep 0\.47\.1, nu loep 0\.48\.0\./);
  assert.match(reasons({ scope: { origins: ["https://example.nl", "https://mijn.example.nl"], excludedNl: ["Pdf-bestanden"] } }), /^Een andere afbakening: toen https:\/\/example\.nl, nu https:\/\/example\.nl, https:\/\/mijn\.example\.nl\.$/);
  assert.match(reasons({ scope: { origins: ["https://example.nl"], excludedNl: [] } }), /^Een andere afbakening: wat buiten het onderzoek viel/);
  assert.match(reasons({ sample: { populationSize: 40, pages: ["https://example.nl/", "https://example.nl/nieuws", "https://example.nl/zoeken"] } }), /^Een andere steekproef: toen 2 pagina's, nu 3, waarvan 1 beide keren is onderzocht\.$/);
});

test("the index shows the progress in a table and in a picture without a script, and escapes what a publication says", () => {
  const then = round("2026-01-01", { "1.1.1": "failed", "1.4.3": "failed", "4.1.1": "failed", "2.4.2": "cantTell" }, { defects: null });
  const now = round("2026-06-01", { "1.1.1": "passed", "1.4.3": "failed", "4.1.1": "passed", "2.4.2": "failed" }, { signed: true, signedAt: "2026-06-02T10:00:00.000Z", signedBy: "<b>Directeur</b>" });
  const index = siteIndex(SITE, [now, then]);
  assert.doesNotMatch(index, /<script|\son[a-z]+=|<b>|<Voorbeeld>/);
  assert.equal(index.match(/<svg role="img" aria-label="[^"]+"/g)?.length, 3);
  // The numbers of the picture and of the table are the same ones: 4.1.1 counts for WCAG 2.1 alone.
  const table = index.split('aria-label="Voortgang per ronde"')[1]!.split("</table>")[0]!;
  assert.match(table, /1 juni 2026<\/th><td class="count">1 A, 1 AA<br>0 open<br>status C<\/td><td class="count">1 A, 1 AA/);
  assert.match(table, /1 januari 2026<\/th><td class="count">1 A, 1 AA<br>1 open<br>status C<\/td><td class="count">2 A, 1 AA<br>1 open<br>status C<\/td><td>niet geteld</);
  assert.ok(index.includes('aria-label="Criteria van WCAG 2.1 die niet voldoen: 1 januari 2026 2 A, 1 AA; 1 juni 2026 1 A, 1 AA."'));
  assert.ok(index.includes('<a href="2026-06-01/#sc-1.1.1">1.1.1 Titel 1.1.1</a>'));
});

test("a round published with schema 1 is in the list and in no comparison", () => {
  const now = round("2026-06-01", { "1.1.1": "passed" });
  const index = siteIndex(SITE, [now, old("2026-01-01")]);
  assert.ok(index.includes('<a href="2026-01-01/">Rapport</a>'));
  assert.ok(index.includes("1 ronde is gepubliceerd met een oudere versie van loep"));
  assert.doesNotMatch(index, /<svg|id="verschil/);
  assert.equal(compareWithPrevious(now, [now, old("2026-01-01")]), null);
  assert.doesNotMatch(siteIndex(SITE, [now]), /<svg|id="voortgang"|oudere versie/, "one round has nothing to compare");
});

test("the bar goes around the report and never into it: the next publication replaces it", () => {
  const [first, second, third] = ["2026-01-01", "2026-03-01", "2026-06-01"].map((date) => round(date, { "1.1.1": "passed" })) as [Round, Round, Round];
  const report = "<!doctype html>\n<html><head></head><body class=\"x\">\n<h1>Het rapport</h1></body></html>";
  const once = withRoundBar(report, second.dir, [second, first], SITE);
  assert.ok(once.includes('href="../2026-01-01/" rel="prev"') && !once.includes('rel="next"') && once.includes('href="../#verschil-2026-03-01"'));
  assert.ok(once.includes("Ronde 2 van 2") && once.includes("Gemeente &lt;Voorbeeld&gt;"));
  const twice = withRoundBar(once, second.dir, [third, second, first], SITE);
  assert.ok(twice.includes('href="../2026-06-01/" rel="next"') && twice.includes("Ronde 2 van 3"));
  assert.equal(twice.match(/<nav class="loep-rondes"/g)?.length, 1);
  assert.equal(twice.replace(/<!-- loep:rondes,[\s\S]*<!-- \/loep:rondes -->/, ""), report, "what is around the bar is the report as it was");
  assert.equal(withRoundBar("<h1>Geen rapport</h1>", second.dir, [second, first], SITE), "<h1>Geen rapport</h1>");
});

test("publish writes schema 2 with what makes rounds comparable, and updates the bar of the earlier round", async () => {
  const out = tempDir("rounds-out-");
  const place = async (evaluatedAt: string, change: (evaluation: Evaluation) => void = () => undefined): Promise<{ round: string; index: string; publication: Publication }> => {
    const evaluation = exampleEvaluation();
    evaluation.evaluatedAt = evaluatedAt;
    change(evaluation);
    const run = tempDir("rounds-run-");
    writeFileSync(join(run, "evaluation.json"), canonicalJson(evaluation));
    return publish(run, out);
  };
  const first = await place("2026-10-10T10:00:00.000Z");
  const evaluation = exampleEvaluation();
  const kept = JSON.parse(readFileSync(join(first.round, "publicatie.json"), "utf8")) as Publication;
  assert.equal(kept.schema, "loep/publication/2");
  assert.deepEqual(kept.criteria[0], { id: evaluation.criteria[0]!.id, titleNl: evaluation.criteria[0]!.titleNl, level: evaluation.criteria[0]!.level, versions: evaluation.criteria[0]!.versions, outcome: evaluation.criteria[0]!.outcome });
  assert.equal(kept.criteria.length, evaluation.criteria.length);
  assert.deepEqual(kept.sample.pages, evaluation.sample.items.map((item) => item.url));
  const before = readFileSync(join(first.round, "index.html"), "utf8");
  assert.ok(!before.includes('rel="next"'));
  await place("2026-12-10T10:00:00.000Z");
  const after = readFileSync(join(first.round, "index.html"), "utf8");
  assert.ok(after.includes('href="../2026-12-10/" rel="next"'));
  const bare = (html: string): string => html.replace(/<!-- loep:rondes,[\s\S]*?<!-- \/loep:rondes -->/, "");
  assert.equal(bare(after), bare(before), "the report itself did not change");
  // A round whose report is not there keeps its place in the index.
  mkdirSync(join(dirname(first.index), "2025-01-01"));
  writeFileSync(join(dirname(first.index), "2025-01-01", "publicatie.json"), JSON.stringify(old("2025-01-01").publication));
  assert.ok(readFileSync(await writeSiteIndex(dirname(first.index), evaluation), "utf8").includes("1 januari 2025"));
});
