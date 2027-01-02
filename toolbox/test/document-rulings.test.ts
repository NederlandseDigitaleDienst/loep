import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { checkInstrumentVerdict, instrumentTasks, loadInstrumentIndex, skip } from "../src/commands/instrument-tasks.ts";
import { documents as documentsExtractor } from "../src/lib/document-evidence.ts";
import { documentRulingProblems, documentRulingsNl, nothingToRuleOnNl, type DocumentRuling, type RulingContext } from "../src/lib/document-rulings.ts";
import { emptyFacts, type DocumentFacts, type DocumentKind } from "../src/lib/documents.ts";
import type { RunData } from "../src/lib/rundata.ts";
import { documentPageProblems, type Verdict } from "../src/lib/verdict.ts";
import { UsageError } from "../src/session/commands.ts";
import { documentOutcome } from "../src/session/document-command.ts";
import { Images } from "../src/session/observations.ts";
import { coveredPage, coveredRun } from "./fixtures/covered-run.ts";
import { readDossierInFull } from "./fixtures/dossier-reads.ts";
import { ruleFor } from "./rule-for.ts";
import { tempDir } from "./temp-dir.ts";

const dir = tempDir("loep-document-rulings-");
after(() => rmSync(dir, { recursive: true, force: true }));

const evidence = { documents: { ruleOnEach: [{ document: "D01" }, { document: "D02" }, { document: "D03", nothingNl: "geen links" }], documents: [{ document: "D01", pagesToCompare: { shown: [{ page: 1 }, { page: 2 }] } }] } };
type Look = { command: string; args: string[]; options?: object; error: string | null };
const look = (labels: string[], error: string | null = null, options: object = {}): Look => ({ command: "document", args: labels, options, error });
const records = new Map<string, Look>([
  ["b-131-0001", look(["D01", "D02"])],
  ["b-131-0002", look(["D02"], "mislukt")],
  ["v-131-0001", look(["D01"])],
  ["b-131-0003", look(["D10"])],
]);
const D01: DocumentRuling = { document: "D01", ruling: "finding", reasonNl: "De kop op pagina 2 is een alinea.", finding: "F1", evidence: ["b-131-0001"] };
const D02: DocumentRuling = { document: "D02", ruling: "noIssue", reasonNl: "Drie koppen, alle drie getagd.", evidence: ["b-131-0001"] };
const D03: DocumentRuling = { document: "D03", ruling: "noIssue", reasonNl: "Geen links volgens het bestand." };
const failed = (documentRulings: unknown, more: object = {}): Verdict => ({ criterion: "1.3.1", outcome: "failed", findings: [{ key: "F1", locations: [{ page: "D01", where: "pagina 2" }] }], documentRulings, ...more }) as unknown as Verdict;
const problems = (verdict: Verdict, context: Partial<RulingContext> = {}): string => documentRulingProblems(verdict, evidence, records, { session: "b-131", ...context }).join("\n");

test("a verdict rules on every document, also when it failed on something else already", () => {
  assert.equal(problems(failed([D01, D02, D03])), "");
  assert.match(problems(failed([D01])), /no ruling on D02, D03\./);
  for (const outcome of ["failed", "passed", "cantTell", "inapplicable"]) assert.match(problems(failed(undefined, { outcome })), /no ruling on D01, D02, D03\./, outcome);
  assert.match(problems(failed([D01, D02, D03, D02])), /"D02" has two rulings/);
  assert.match(problems(failed([D01, D02, D03, { ...D02, document: "D09" }])), /not a document of this dossier/);
  assert.match(problems(failed([D01, D02, { ...D03, ruling: "otherCriterion" }])), /ruling must be one of finding, noIssue, open/);
  assert.match(problems(failed("D01")), /must be a list/);
  // A dossier from before this rule asks nothing, so a verdict that was accepted then still counts.
  assert.deepEqual(documentRulingProblems(failed(undefined), { documents: { documents: [{ document: "D01" }] } }, records, { session: "b-131" }), []);
  assert.match(documentRulingProblems(failed([D01]), {}, records, { session: "b-131" }).join(), /no documents that were read/);
});

test("a ruling and the findings say the same of a document", () => {
  assert.match(problems(failed([{ ...D01, finding: "F2" }, D02, D03])), /names the key of a finding in this verdict that has a place in this document/);
  assert.match(problems(failed([D01, { ...D02, ruling: "finding", finding: "F1" }, D03])), /\(D02\): "finding" names the key/);
  assert.match(problems(failed([{ ...D01, ruling: "noIssue" }, D02, D03])), /"F1" has a place in this document, so the ruling is "finding"/);
});

test("an open document stands in missingNl by its own label, and never next to a pass", () => {
  const open = { ...D02, ruling: "open" };
  assert.match(problems(failed([D01, open, D03])), /"open" needs a point in missingNl that names D02/);
  assert.match(problems(failed([D01, open, D03], { missingNl: ["mens nodig: of D020 klopt, is niet te zien."] })), /names D02/);
  assert.equal(problems(failed([D01, open, D03], { missingNl: ["mens nodig: of de tabel in D02 klopt, is niet te zien."] })), "");
  assert.match(problems(failed([open], { outcome: "passed", findings: [], missingNl: ["mens nodig: of de tabel in D02 klopt, is niet te zien."] })), /cannot leave a document open/);
  // A look that failed shows why it is open, and nothing else. A session that ran out of budget did not get to it.
  const failing = { ...open, evidence: ["b-131-0002"] };
  assert.equal(problems(failed([D01, failing, D03], { missingNl: ["proef werkte niet: D02 is niet te openen."] })), "");
  assert.match(problems(failed([D01, { ...D02, evidence: ["b-131-0002"] }, D03])), /evidence needs an observation of "document D02"/);
  assert.match(problems(failed([D01, { ...open, evidence: [] }, D03], { missingNl: ["mens nodig: D02 is niet bekeken."] })), /evidence needs an observation/);
  assert.equal(problems(failed([D01, { ...open, evidence: [] }, D03], { missingNl: ["budget op: D02 is niet bekeken."] })), "");
});

test("a ruling rests on a look at that document in the own session", () => {
  for (const refs of [undefined, [], ["documents"], ["b-131-0003"], ["b-131-0099"]]) assert.match(problems(failed([D01, { ...D02, evidence: refs }, D03])), /\(D02\): evidence needs an observation of "document D02" from session "b-131"/);
  // The verifier looks for itself.
  assert.match(problems(failed([D01, D02, D03]), { session: "v-131" }), /\(D01\).*\n.*\(D02\)/);
  assert.equal(problems(failed([{ ...D01, evidence: ["v-131-0001"] }, D02, D03]), { session: "v-131" }).split("\n").length, 1);
});

test("the finishing round takes over what was settled on a document, with the look behind it, and leaves out what it was told to", () => {
  const before = failed([D01, D02, D03]);
  const finish = { session: "a-131", before };
  const settled = failed([D02, D03, D01]);
  assert.equal(problems(settled, finish), "");
  // Another ruling than before, or a look the verdict before did not give, is its own work.
  assert.match(problems(failed([{ ...D01, ruling: "noIssue" }, D02, D03], { findings: [] }), finish), /\(D01\): evidence needs/);
  assert.match(problems(failed([{ ...D01, evidence: ["v-131-0001"] }, D02, D03]), finish), /\(D01\): evidence needs/);
  const open = { ...D02, ruling: "open" } as DocumentRuling;
  assert.match(problems(failed([D01, open, D03], { missingNl: ["mens nodig: of D02 klopt."] }), { session: "a-131", before: failed([D01, open, D03]) }), /\(D02\): evidence needs/);
  const rest = { ...finish, exempt: new Map([["D01", "2004-05-13"]]), openPoints: ["veegronde mist: of de rest van de site voldoet, is niet nagegaan."] };
  assert.equal(problems(failed([D02, D03], { outcome: "passed", findings: [] }), rest), "");
  assert.match(problems(failed([D02, D03], { outcome: "passed", findings: [] }), { ...rest, openPoints: ["mens nodig: iets anders."] }), /no ruling on D01/);
});

test("a document cleared under a failure asks for its pages as a pass does", () => {
  const pages = (verdict: Verdict, leftOut?: Map<string, string>): string => documentPageProblems(verdict, evidence, new Map([...records, ["b-131-0004", look(["D01"], null, { page: "1" })]]), "b-131", leftOut).join();
  assert.match(pages(failed([{ ...D01, ruling: "noIssue" }])), /documentRulings "noIssue" on D01: .*did not open 1 of the 2 pages .*\(2\).*the ruling on D01 is "open"/);
  assert.equal(pages(failed([D01, D02])), "");
  assert.match(pages(failed([D01], { outcome: "passed" })), /outcome "passed"/);
  assert.equal(pages(failed([], { outcome: "passed" }), new Map([["D01", "2004-05-13"]])), "");
});

const factsOf = (kind: DocumentKind, more: object = {}): DocumentFacts => ({ ...emptyFacts("D01", `https://site.test/a.${kind}`, kind, "read", null), ...more }) as DocumentFacts;
const pdf = (more: object = {}, counts: object = {}): DocumentFacts =>
  factsOf("pdf", { pages: 2, pdf: { tagged: true, structureRead: true, displayDocTitle: true, tags: {}, lists: {}, pdfUa: { available: false, reasonNl: "geen veraPDF" }, languageParts: [], encryption: { encrypted: false, accessibilityAllowed: true }, pageText: [], scanPages: [], bookmarks: { count: 0 }, imageObjects: 0, nestedLinks: 0, linkAnnotations: 0, content: { total: { pages: 0, textPieces: 0, pictures: 0, shapes: 0, drawings: 0 }, untagged: [], drawings: [] }, unreadableText: { pages: [], notChecked: 0 }, forms: null, counts: { headings: 0, images: 0, tables: 0, links: 0, fields: 0, ...counts }, ...more } });

test("a look is left out only where the file itself shows there is nothing", () => {
  const asked = (facts: DocumentFacts): string[] => ["1.1.1", "1.3.1", "1.3.2", "1.4.5", "2.4.2", "2.4.4", "2.4.6", "3.1.1", "3.1.2", "4.1.1", "4.1.2"].filter((criterion) => nothingToRuleOnNl(facts, criterion) === null);
  assert.deepEqual(asked(pdf()), ["1.3.1", "1.3.2", "2.4.2", "3.1.1", "3.1.2"]);
  assert.deepEqual(asked(pdf({ imageObjects: 1 }, { links: 1 })), ["1.1.1", "1.3.1", "1.3.2", "1.4.5", "2.4.2", "2.4.4", "3.1.1", "3.1.2", "4.1.2"]);
  assert.deepEqual(asked(pdf({ unreadableText: { pages: [{ page: 2, textLayer: "##" }], notChecked: 0 } })).filter((criterion) => criterion === "1.1.1" || criterion === "1.4.5"), ["1.1.1"], "text without known letters is looked at, also without a picture");
  assert.ok(asked(pdf({ unreadableText: null })).includes("1.1.1"));
  assert.ok(asked(pdf({ linkAnnotations: 1 })).includes("2.4.4"), "a link without a tag is a link");
  // What was not measured is no zero.
  assert.ok(asked(pdf({ content: null })).includes("1.1.1"));
  for (const facts of [pdf({ structureRead: false }), { ...pdf(), partialNl: ["Alleen het begin is gelezen."] }, factsOf("docx", { office: {} })]) assert.equal(asked(facts).length, 10);
  assert.deepEqual(asked(factsOf("text", { plain: { format: "csv" } })), ["1.1.1", "1.3.1", "1.3.2", "1.4.5", "2.4.4", "2.4.6", "4.1.2"]);
  assert.ok(asked(factsOf("text", { plain: { format: "markdown" } })).includes("4.1.1"));
});

test("colour and forms ask a look at a pdf that can have them, and at an office file nobody measured", () => {
  const colour = ["1.4.1", "1.4.3", "1.4.11"];
  const forms = ["2.1.1", "2.4.3", "3.3.1", "3.3.2"];
  const asked = (facts: DocumentFacts): string[] => [...colour, ...forms].filter((criterion) => nothingToRuleOnNl(facts, criterion) === null);
  assert.deepEqual(asked(pdf()), colour);
  assert.deepEqual(asked(pdf({ forms: {} })), [...colour, ...forms]);
  assert.deepEqual(asked(pdf({ forms: undefined })), [...colour, ...forms], "a form that was not looked for is no document without one");
  assert.deepEqual(asked(factsOf("docx", { office: {} })), [...colour, ...forms]);
  assert.deepEqual(asked(factsOf("text", { plain: { format: "csv" } })), []);
  // The pages of a form in the old format of Adobe are built on opening, so a count of zero fields says nothing.
  for (const criterion of ["2.4.6", "4.1.2"]) {
    assert.ok(nothingToRuleOnNl(pdf(), criterion));
    assert.equal(nothingToRuleOnNl(pdf({ forms: { xfa: "dynamic" } }), criterion), null);
  }
});

test("the dossier asks a ruling on every document that was read, and the task names them", () => {
  const data = (label: string, facts: DocumentFacts) => ({ label, item: { label, url: facts.url, kind: facts.kind, slug: label, reason: "", linkedFrom: [], bytes: null, lastModified: null }, dir: "", facts });
  const unread = { ...factsOf("zip" as DocumentKind), status: "notRead" } as DocumentFacts;
  const run = { sample: {}, pages: [], documents: [data("D01", pdf()), data("D02", pdf({}, { links: 3 })), data("D03", unread)] } as unknown as RunData;
  const given = { documents: documentsExtractor(run, "2.4.4") };
  assert.deepEqual((given.documents as { ruleOnEach: unknown }).ruleOnEach, [{ document: "D01", nothingNl: "geen links" }, { document: "D02" }]);
  const text = documentRulingsNl(given, "b-244", "judge");
  assert.match(text, /Dit onderzoek heeft er 2: D01, D02\./);
  assert.match(text, /Kijk zelf in D02 en/);
  assert.match(text, /In D01 staat volgens het bestand niets/);
  assert.match(documentRulingsNl(given, "v-244", "final"), /ook als de uitkomst al `failed` is/);
  assert.match(documentRulingsNl(given, "a-244", "finish"), /mag je overnemen/);
  assert.equal(documentRulingsNl({ contrast: {} }, "b-143", "judge"), "");
});

test("one command reads a few documents, and its observation counts for each", async () => {
  const run = join(dir, "lezen");
  const items = ["D01", "D02"].map((label) => ({ label, url: `https://site.test/${label}.csv`, kind: "text", slug: label, reason: "", linkedFrom: [], bytes: null, lastModified: null }));
  for (const item of items) {
    mkdirSync(join(run, "documents", item.slug), { recursive: true });
    writeFileSync(join(run, "documents", item.slug, "facts.json"), JSON.stringify({ ...factsOf("text", { plain: { format: "csv", contentType: "text/csv", charset: "utf-8", validUtf8: true, lines: 2 } }), label: item.label, url: item.url }));
  }
  writeFileSync(join(run, "sample.json"), JSON.stringify({ documents: items }));
  const read = (labels: string[], options: Record<string, string> = {}) => documentOutcome(run, labels, options, new Images(run, "observations/main/0001"));
  const { result, print } = await read(["D01", "D02"]);
  assert.deepEqual((print.documents as { document: string }[]).map((entry) => entry.document), ["D01", "D02"]);
  assert.equal((result as { documents: unknown[] }).documents.length, 2);
  await assert.rejects(read(["D01", "D02"], { page: "1" }), UsageError);
  await assert.rejects(read(["D01", "D02", "D01", "D02", "D01"]), /hooguit 4 documenten/);
  await assert.rejects(read(["D01", "D09"]), /verwacht het label/);
});

test("check-verdict refuses a skipped document in the round of the judge and of the verifier", async () => {
  const home = "https://site.test/";
  const id = "1.3.1";
  const run = coveredRun([coveredPage("P1", home)], {
    dir: join(dir, "run"),
    inventory: { baseUrl: home } as unknown as RunData["inventory"],
    writes: null,
    siteModel: { version: 1, baseUrl: home, pageTypes: [{ id: "start", descriptionNl: "De startpagina.", representative: home, pages: [home] }], blockers: [], components: [], processes: [], frames: [], notesNl: [] },
  });
  const write = (path: string, value: unknown): void => {
    mkdirSync(join(run.dir, path, ".."), { recursive: true });
    writeFileSync(join(run.dir, path), JSON.stringify(value));
  };
  write("sample.json", { items: [{ url: home }] });
  const options = { run, only: [id], buildDossier: () => ({ legend: { P1: {}, D01: {}, D02: {} }, evidence: { headings: {}, documents: { ruleOnEach: [{ document: "D01" }, { document: "D02" }] } } }) };
  let made = 0;
  const observe = (session: string, command: string, args: string[]): string => {
    const nr = String(++made).padStart(4, "0");
    write(join("observations", session, `${nr}.json`), { id: `${session}-${nr}`, command, args, error: null, state: { id: "s1", start: { url: home }, steps: [] }, target: null, page: { url: home }, result: {} });
    return `${session}-${nr}`;
  };
  await instrumentTasks(run.dir, options);
  await skip(run.dir, { pageType: "start" }, "Voor deze test is geen rondgang nodig.");
  await instrumentTasks(run.dir, options);
  const verdict = (session: string, labels: string[]): Verdict => {
    const seen = observe(session, "document", labels);
    return {
      criterion: id,
      outcome: "failed",
      rule: ruleFor(id, "failed"),
      summaryNl: "In een document is een kop geen kop.",
      observations: [{ checkedNl: "De documenten", howNl: "Gelezen uit het bestand", observedNl: "Een kop zonder koptag", evidence: [seen], ruling: "finding", finding: "F1" }],
      findings: [{ key: "F1", titleNl: "Kop zonder koptag", observedNl: "De titel van pagina 1 is een gewone alinea.", impactNl: "Wie een schermlezer gebruikt, vindt de kop niet.", fixNl: "Geef de titel een koptag.", severity: "midden", owner: "content", component: null, locations: [{ page: "D01", where: "pagina 1", wholePage: true }], pagesAffected: "gemeten op D01", evidence: [seen] }],
      documentRulings: labels.map((document): DocumentRuling => (document === "D01" ? { document, ruling: "finding", finding: "F1", reasonNl: "De titel is een alinea.", evidence: [seen] } : { document, ruling: "noIssue", reasonNl: "Twee koppen, allebei getagd.", evidence: [seen] })),
    };
  };
  const task = (await loadInstrumentIndex(run.dir)).tasks[0]!;
  assert.match(readFileSync(join(run.dir, task.judge.prompt), "utf8"), /^- `candidates`.*\n- `documentRulings`: één regel per ingelezen document.*D01, D02\.$/m);
  readDossierInFull(run.dir, "b-131", id);
  write(join("verdicts", id, "oordeel.json"), verdict("b-131", ["D01"]));
  const refused = await checkInstrumentVerdict(run.dir, id, "judge");
  assert.deepEqual(refused.map((problem) => problem.slice(0, 34)), ["documentRulings: no ruling on D02."]);
  write(join("verdicts", id, "oordeel.json"), verdict("b-131", ["D01", "D02"]));
  assert.deepEqual(await checkInstrumentVerdict(run.dir, id, "judge"), []);

  assert.equal((await instrumentTasks(run.dir, options)).verifiers, 1);
  const final = (labels: string[]): Verdict => {
    const own = verdict("v-131", labels);
    return { ...own, verification: { judgeOutcome: "failed", findings: [{ key: "F1", reproduced: true, evidence: own.findings[0]!.evidence }] } };
  };
  write(join("verdicts", id, "final.json"), final(["D01"]));
  assert.match((await checkInstrumentVerdict(run.dir, id, "final")).join("\n"), /^documentRulings: no ruling on D02\./);
  write(join("verdicts", id, "final.json"), final(["D01", "D02"]));
  assert.deepEqual(await checkInstrumentVerdict(run.dir, id, "final"), []);
});
