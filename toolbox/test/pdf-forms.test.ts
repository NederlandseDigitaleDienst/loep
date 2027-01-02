import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { FORM_DEFECTS, FORM_RIGHT, FORM_SITES, type FormSite } from "../fixtures/pdf-forms/key.ts";
import { applicationForm } from "../fixtures/pdf-forms/make.ts";
import { startFormSites } from "../fixtures/pdf-forms/serve.ts";
import { measureDocument } from "../src/commands/documents.ts";
import { type Box, checkOf, functionsOf, readingOrder, segmentsOf, textWith } from "../src/instruments/documents/forms.ts";
import { documents as documentsExtractor } from "../src/lib/document-evidence.ts";
import { documentDir, emptyFacts, FORM_CRITERIA, formatNotSaid, originalPath, type DocumentFacts, type DocumentField, type SampleDocument } from "../src/lib/documents.ts";
import { fixtureAt } from "../src/lib/fixtures.ts";
import type { RunData } from "../src/lib/rundata.ts";
import { pdfFormCandidates } from "../src/lib/sweep-candidates.ts";
import { documentPagesToSee } from "../src/lib/verdict.ts";
import { documentOutcome } from "../src/session/document-command.ts";
import { Images } from "../src/session/observations.ts";
import { tempDir } from "./temp-dir.ts";

const scratch = tempDir("loep-pdf-forms-");
after(() => rmSync(scratch, { recursive: true, force: true }));

const installed = (program: string): boolean => {
  try {
    execFileSync("which", [program], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};
const NEEDS_PDF_TOOLS = ["qpdf", "pdfinfo", "pdftotext", "pdftoppm"].every(installed) ? false : "qpdf or poppler is not installed";

const itemOf = (kind: SampleDocument["kind"]): SampleDocument => ({ label: "D01", url: `https://site.example/aanvraag.${kind}`, kind, slug: "aanvraag", reason: "test", linkedFrom: [], bytes: null, lastModified: null });
const runOf = (dir: string, item: SampleDocument, facts: DocumentFacts): RunData => ({ dir, sample: { documents: [item] }, pages: [], documents: [{ label: "D01", item, dir: documentDir(item), facts }] }) as unknown as RunData;
const partOf = (run: RunData, criterion: string): { documents: Record<string, any>[]; withoutForm?: string[] } => documentsExtractor(run, criterion) as { documents: Record<string, any>[] };
const evidenceOf = (run: RunData, criterion: string): Record<string, any> => partOf(run, criterion).documents[0]!;

async function formOf(site: FormSite): Promise<{ run: RunData; dir: string; facts: DocumentFacts }> {
  const item = itemOf("pdf");
  const dir = join(scratch, site);
  mkdirSync(join(dir, documentDir(item)), { recursive: true });
  mkdirSync(join(dir, "observations"), { recursive: true });
  const file = join(scratch, `${site}.pdf`);
  const bytes = applicationForm(site);
  writeFileSync(file, bytes);
  const facts = await measureDocument(dir, item, file, bytes.length);
  assert.deepEqual([facts.status, facts.pages, facts.pdf?.tagged, facts.partialNl], ["read", 12, true, undefined]);
  writeFileSync(join(dir, documentDir(item), "facts.json"), JSON.stringify(facts));
  copyFileSync(file, join(dir, originalPath(item)));
  writeFileSync(join(dir, "sample.json"), JSON.stringify({ documents: [item] }));
  return { run: runOf(dir, item, facts), dir, facts };
}

test("the dossier leads to every defect in the form of a pdf", { skip: NEEDS_PDF_TOOLS }, async () => {
  const { run, dir } = await formOf("kraaienbroek");
  for (const defect of FORM_DEFECTS) {
    const toSee = documentPagesToSee({ documents: documentsExtractor(run, defect.criterion) }).get("D01") ?? [];
    assert.ok(toSee.includes(defect.page), `${defect.id}: ${toSee.join(", ")}`);
  }
  const at = (criterion: string): string[] => pdfFormCandidates(run).filter((entry) => entry.criterion === criterion).flatMap((entry) => [...entry.where.matchAll(/pagina (\d+)/g)].map((match) => match[1]!)).sort((a, b) => Number(a) - Number(b));
  // The choice without a question (page 4) and the alert that says nothing (page 11) take somebody who reads.
  assert.deepEqual(Object.fromEntries(FORM_CRITERIA.map((criterion) => [criterion, at(criterion)])), { "2.1.1": ["10"], "2.4.3": ["7"], "3.3.1": ["5", "6"], "3.3.2": ["2", "3", "10"], "4.1.2": ["2", "5", "9"] });
  assert.deepEqual(evidenceOf(run, "3.3.2").choices.shown, [{ page: 4, question: "Voor een kraam met eten gelden regels over afval en brandgevaar.", options: ["Ja", "Nee"] }]);
  assert.deepEqual(evidenceOf(run, "3.3.2").textAboutRequired.map((line: { page: number }) => line.page), [1]);
  const iban = evidenceOf(run, "3.3.1").fieldsWithCheck.shown.find((row: { page: number }) => row.page === 11);
  assert.deepEqual([iban.refuses, iban.tells, iban.messages], [true, "message", ["Fout."]]);
  assert.match(evidenceOf(run, "2.1.1").onlyOnMouse.shown[0].mouseScript, /80 decibel/);
  assert.equal(evidenceOf(run, "4.1.2").fields.withName.shown.find((row: { page: number; label: string }) => row.page === 8 && row.label === "E-mailadres reserve").tag, null);
  // The same facts when a judge opens the page, and in the overview.
  const look = async (options: Record<string, string>): Promise<Record<string, any>> => (await documentOutcome(dir, ["D01"], options, new Images(dir, `observations/t-${Object.values(options).join("")}`))).print as Record<string, any>;
  assert.match(JSON.stringify(await look({ page: "7" })), /van \\"Plaats\\" terug naar \\"Huisnummer\\"/);
  assert.match((await look({ page: "2-3" })).pages[0].fields.join(), /E-mailadres.*verplicht, staat er niet bij/);
  assert.match((await look({})).fields.join(), /telefoon: naam \(geen\)/);
});

test("nothing in the right form is a candidate", { skip: NEEDS_PDF_TOOLS }, async () => {
  const { run, facts } = await formOf("vossenbroek");
  assert.deepEqual(pdfFormCandidates(run), []);
  assert.equal(facts.pdf!.counts.fieldsWithoutName, 0);
  assert.deepEqual(facts.pdf!.forms!.tabOrder.flatMap((order) => order.back), []);
  assert.ok(FORM_RIGHT.length > 0);
});

test("the sites serve their form, and are no test site of a measurement", async () => {
  const sites = await startFormSites({ vossenbroek: 0, kraaienbroek: 0 });
  try {
    for (const site of Object.keys(FORM_SITES) as FormSite[]) {
      assert.match(await (await fetch(`${sites.origins[site]}/`)).text(), /aanvraag-evenement\.pdf/);
      assert.deepEqual(Buffer.from(await (await fetch(`${sites.origins[site]}/aanvraag-evenement.pdf`)).arrayBuffer()), applicationForm(site));
      assert.equal((await fetch(`${sites.origins[site]}/key.ts`)).status, 404);
      assert.equal(fixtureAt(`http://127.0.0.1:${FORM_SITES[site].port}/`), null);
    }
  } finally {
    await sites.close();
  }
});

test("a document without a form is named apart, and of an office file the dossier says it was not read", () => {
  const pdf = (forms: unknown): DocumentFacts => ({ ...emptyFacts("D01", "https://site.example/a.pdf", "pdf", "read", null), pages: 3, pdf: { tagged: true, pageText: [], scanPages: [], counts: { fields: 0, fieldsWithoutName: 0 }, ...(forms === undefined ? {} : { forms }) } }) as unknown as DocumentFacts;
  const office = { ...emptyFacts("D01", "https://site.example/a.docx", "docx", "read", null), office: {} } as unknown as DocumentFacts;
  for (const criterion of ["2.1.1", "2.4.3", "3.3.1", "3.3.2"]) {
    const none = partOf(runOf(scratch, itemOf("pdf"), pdf(null)), criterion);
    assert.deepEqual([none.withoutForm, none.documents], [["D01"], []], criterion);
    assert.equal(evidenceOf(runOf(scratch, itemOf("pdf"), pdf(undefined)), criterion).formExamined, false);
    const read = evidenceOf(runOf(scratch, itemOf("docx"), office), criterion);
    assert.deepEqual([read.formExamined, typeof read.formNote], [false, "string"]);
  }
});

const box = (left: number, top: number, width = 100, height = 20): Box => ({ left, top, right: left + width, bottom: top + height });
const words = (...list: [string, number, number][]): string => `<page width="600" height="800">\n${list.map(([text, left, top]) => `<word xMin="${left}" yMin="${top}" xMax="${left + text.length * 5}" yMax="${top + 12}">${text}</word>`).join("\n")}</page>`;

test("the label of a field stands left of it, above it, or right of a choice", () => {
  const fields = [box(150, 100), box(350, 100), box(50, 200), box(50, 300, 12, 12)];
  const segments = segmentsOf(words(["Uw", 50, 104], ["naam", 65, 104], ["Plaats", 300, 104], ["ingevuld", 160, 104], ["Straat", 50, 184], ["Ja", 70, 300]), new Map([[1, fields]])).get(1)!;
  assert.deepEqual(segments.map((entry) => entry.text), ["Uw naam", "Plaats", "Straat", "Ja"]);
  const labels = fields.map((field, index) => textWith(field, index === 3, segments, fields));
  const under = [box(50, 100)];
  assert.deepEqual(textWith(under[0]!, false, segmentsOf(words(["plaats", 50, 122]), new Map([[1, under]])).get(1)!, under), { label: "plaats", at: "below", around: "plaats" });
  assert.deepEqual(labels.map(({ label, at }) => [label, at]), [["Uw naam", "left"], ["Plaats", "left"], ["Straat", "above"], ["Ja", "right"]]);
});

test("what a script does with a wrong value is read from its text", () => {
  assert.equal(checkOf("event.value = event.value.toUpperCase();"), null);
  assert.equal(checkOf('if (event.value < 1) { event.rc = false; } // app.alert("Nee")')!.tells, "nothing");
  assert.equal(checkOf("event.target.textColor = color.red;")!.tells, "colourOnly");
  assert.deepEqual(checkOf("AFNumber_Keystroke(2, 2, 0, 0, '', true);"), { asks: ["getal"], tells: "program" });
  const alert = checkOf("if (!ok) { app.alert({ cMsg: 'Vul een postcode in, zoals 1234 AB.' }); event.rc = false; }")!;
  assert.deepEqual([alert.tells, alert.messages], ["message", ["Vul een postcode in, zoals 1234 AB."]]);
  assert.deepEqual([...functionsOf("function een() { if (a) { b(); } }\nfunction twee(x) { return x; }").keys()], ["een", "twee"]);
});

test("a format counts as said when the text or an example shows it", () => {
  const date = (label: string, more: Partial<DocumentField> = {}): DocumentField => ({ page: 1, type: "Tx", kind: "text", id: "datum", name: "Datum", label, check: { asks: ["datum als dd-mm-yyyy"], tells: "program" }, ...more }) as DocumentField;
  assert.ok(formatNotSaid(date("Datum")));
  assert.ok(!formatNotSaid(date("Datum (dd-mm-jjjj)")));
  assert.ok(!formatNotSaid(date("Datum", { around: "Datum Bijvoorbeeld 31-12-2026" })));
});

test("fields on one row are read from left to right, before the row under it", () => {
  const places = [{ box: box(300, 100) }, { box: box(50, 140) }, { box: box(50, 103) }];
  assert.deepEqual(readingOrder(places).map((entry) => places.indexOf(entry)), [2, 0, 1]);
});
