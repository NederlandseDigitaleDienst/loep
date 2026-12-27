import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildInput, mergeClassifications, type Classification, type CompareInput, type FindingsSummary } from "../src/commands/compare-findings.ts";
import type { ReferenceAudit } from "../src/commands/compare.ts";
import { answerProblems, formHtml, makePackage, type ExpertAnswers, type Rewrites } from "../src/lib/expert-package.ts";
import { exampleEvaluation } from "./fixtures/example-evaluation.ts";
import { tempDir } from "./temp-dir.ts";

const REFERENCE: ReferenceAudit = {
  wcagVersion: "2.2",
  sampleNote: "Acht pagina's.",
  outcomeNote: "Alleen afgekeurde criteria.",
  failed: ["1.1.1", "2.4.2", "2.4.7"],
  findings: [
    { id: "R1", criterion: "1.1.1", page: "/status", descriptionNl: "Bolletje voor de status heeft geen tekstalternatief", where: "lijst met diensten" },
    { id: "R2", criterion: "2.4.2", page: "/", descriptionNl: "Titel eindigt op <losse> tekens", where: "titel van de pagina" },
    { id: "R3", criterion: "2.4.7", page: "alle", descriptionNl: "Geen focusrand op de verzendknop", state: "met focus op de knop" },
    { id: "R4", criterion: "2.4.7", page: "/contact", descriptionNl: "Focusrand valt weg in het oude formulier", where: "formulier" },
  ],
};

/** A comparison in which loep found R1, missed R2 and R3, and R4 is gone. */
function comparison(reference = REFERENCE): { input: CompareInput; summary: FindingsSummary } {
  const evaluation = exampleEvaluation();
  const input = buildInput(tempDir("expert-package-"), evaluation, reference, "hash-van-de-evaluatie");
  // Places as a person describes them; loep's own selectors have a test of their own.
  for (const finding of input.ours) finding.locations = finding.locations.map((location) => ({ ...location, where: "in het midden van de pagina" }));
  const own = input.ours.find((finding) => finding.criterion === "1.1.1")!.id;
  const indeling: Classification = {
    schema: "loep/compare-findings/1",
    reference: [
      { id: "R1", class: "gevonden", ours: [own], evidence: [], reasonNl: "Zelfde bolletje." },
      { id: "R2", class: "gemist-bewijs-beoordeling", ours: [], evidence: [], reasonNl: "Staat in het dossier." },
      { id: "R3", class: "gemist-geen-bewijs", ours: [], evidence: [], reasonNl: "Niet gemeten." },
      { id: "R4", class: "niet-meer-aanwezig", ours: [], evidence: [], reasonNl: "Het formulier is weg." },
    ],
    ours: input.ours.filter((finding) => finding.id !== own).map((finding) => ({ id: finding.id, class: "terecht", evidence: [], reasonNl: "Klopt met de code." })),
  };
  return { input, summary: mergeClassifications(input, indeling, indeling, evaluation, {} as FindingsSummary["provenance"]) };
}

const make = (extra: { seed?: number; max?: number; rewrites?: Rewrites; label?: string } = {}): ReturnType<typeof makePackage> => makePackage({ label: "S1", seed: 7, ...comparison(), ...extra });

function filledIn(made: ReturnType<typeof makePackage>): ExpertAnswers {
  return { schema: "loep/expert-answers/1", package: made.key.packageSha256, judge: 1, finished: true, items: made.pack.items.map(({ nr }) => ({ nr, class: "terecht", reasonNl: "" })), guesses: [] };
}

test("the package holds every finding of loep and those of the expert that loep missed", () => {
  const { key, pack } = make();
  const { input } = comparison();
  assert.deepEqual(key.items.filter((item) => item.origin === "deskundige").map((item) => item.id).sort(), ["R2", "R3"]);
  assert.deepEqual(key.items.filter((item) => item.origin === "loep").map((item) => item.id).sort(), input.ours.map((finding) => finding.id).sort());
  assert.deepEqual(key.chosen, { loep: input.ours.length, deskundige: 2 });
  assert.equal(new Set(pack.items.map((item) => item.nr)).size, pack.items.length);
  for (const item of pack.items) assert.match(item.url, /^https?:\/\//);
});

test("the form does not say where a finding comes from", () => {
  const made = make();
  const html = formHtml(made.pack);
  for (const item of made.key.items) assert.ok(!html.includes(`"${item.id}"`) && !(item.origin === "loep" && html.includes(item.id)), item.id);
  assert.deepEqual(Object.keys(made.pack.items[0]!).sort(), ["claimNl", "criterion", "nr", "url", "whereNl"]);
  assert.ok(!html.includes(String(made.key.evaluationSha256)) && !html.includes("deskundige:") && !/\{\{\w+\}\}/.test(html));
  assert.ok(html.includes("Titel eindigt op &lt;losse&gt; tekens"));
});

test("the same seed gives the same order, another seed another, and a sample says what it was drawn from", () => {
  assert.deepEqual(make().pack, make().pack);
  assert.notDeepEqual(make().pack, make({ seed: 8 }).pack);
  const { key } = make({ max: 1 });
  assert.deepEqual(key.chosen, { loep: 1, deskundige: 1 });
  assert.deepEqual(key.population, make().key.population);
});

test("a text that gives its origin away is refused until someone writes another", () => {
  const made = comparison();
  const finding = made.input.ours[0]!;
  finding.titleNl = "Alfa en axe-core keuren het bolletje af";
  assert.throws(() => makePackage({ label: "S1", seed: 7, ...made }), new RegExp(`loep:${finding.id}: "Alfa"`));
  const { pack, key } = makePackage({ label: "S1", seed: 7, ...made, rewrites: { [`loep:${finding.id}`]: { claimNl: "Bolletje zonder tekst", whereNl: "lijst met diensten" } } });
  const { nr } = key.items.find((item) => item.id === finding.id)!;
  assert.equal(pack.items.find((item) => item.nr === nr)!.claimNl, "Bolletje zonder tekst");
  assert.deepEqual(key.items.filter((item) => item.rewritten).map((item) => item.id), [finding.id]);
  finding.titleNl = "Bolletje zonder tekst";
  for (const selector of ["main >>> ul.diensten", "de knop, `button.menu`", "div.kaart", "link met [aria-current=page]", "afbeelding in #content"]) {
    finding.locations[0]!.where = selector;
    assert.throws(() => makePackage({ label: "S1", seed: 7, ...made }), /verraden hun herkomst/, selector);
  }
  assert.throws(() => make({ rewrites: { "loep:bestaat-niet": { claimNl: "x", whereNl: "y" } } }), /niet in het pakket/);
  assert.throws(() => make({ label: "www.voorbeeld.nl" }), /niet de naam van de site/);
});

test("a form counts only when it is finished, complete and of this package", () => {
  const made = make();
  assert.deepEqual(answerProblems(filledIn(made), made.key), []);
  const problems = (change: (answers: ExpertAnswers) => void): string => {
    const answers = filledIn(made);
    change(answers);
    return answerProblems(answers, made.key).join("\n");
  };
  assert.match(problems((answers) => (answers.package = "ander")), /ander pakket/);
  assert.match(problems((answers) => (answers.finished = false)), /tussenstand/);
  assert.match(problems((answers) => (answers.judge = 3)), /beoordelaar 1 of 2/);
  assert.match(problems((answers) => void answers.items.pop()), /geen oordeel/);
  assert.match(problems((answers) => (answers.items[0]!.class = "onterecht")), /onterecht zonder toelichting/);
  assert.match(problems((answers) => void answers.guesses.push({ nr: "B99", origin: "mens" })), /B99: staat niet in het pakket/);
  assert.deepEqual(answerProblems([], made.key), ["het bestand is geen ingevuld formulier (schema loep/expert-answers/1)"]);
});

test("the script keeps the key out of the folder of the form, and never overwrites a form", () => {
  const dir = tempDir("expert-script-");
  const run = (form: string, key: string): string => {
    const result = spawnSync(process.execPath, [fileURLToPath(new URL("../scripts/expert-comparison.ts", import.meta.url)), "package", "--run", dir, "--label", "S1", "--form", join(dir, form), "--key", join(dir, key)], { encoding: "utf8" });
    assert.equal(result.status, 1);
    return result.stderr;
  };
  assert.match(run("formulier.html", "sleutel.json"), /hoort niet in de map van het formulier/);
  mkdirSync(join(dir, "pakket"));
  writeFileSync(join(dir, "pakket", "formulier.html"), "al verstuurd");
  assert.match(run("pakket/formulier.html", "sleutel.json"), /bestaat al/);
});

test("a page that is no address is refused by name, and can be given by hand", () => {
  const withPage = (page: string): ReturnType<typeof comparison> => comparison({ ...REFERENCE, findings: REFERENCE.findings!.map((finding) => (finding.id === "R2" ? { ...finding, page } : finding)) });
  for (const page of ["Alle", "Contactpagina", "https:// voorbeeld.nl/a", "/a en /b", ""]) assert.throws(() => makePackage({ label: "S1", seed: 7, ...withPage(page) }), /deskundige:R2: de pagina is geen adres/, page);
  const { pack } = makePackage({ label: "S1", seed: 7, ...withPage("Contactpagina"), rewrites: { "deskundige:R2": { claimNl: "Titel met tekens", whereNl: "titel", url: "https://voorbeeld.example/contact" } } });
  assert.equal(pack.items.find((item) => item.claimNl === "Titel met tekens")!.url, "https://voorbeeld.example/contact");
});

test("a finding under a criterion that the version of the other audit lacks stays out: it would show its origin", () => {
  const { input, summary } = comparison({ ...REFERENCE, wcagVersion: "2.1" });
  input.ours[0]!.criterion = "2.4.11";
  const { key, pack } = makePackage({ label: "S1", seed: 7, input, summary });
  assert.ok(!key.items.some((item) => item.id === input.ours[0]!.id));
  assert.ok(formHtml(pack).includes("getoetst aan WCAG 2.1"));
});
