import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { PNG } from "pngjs";
import { STRUCTURE_DEFECTS, STRUCTURE_RIGHT, STRUCTURE_SITES, type StructureSite } from "../fixtures/pdf-structure/key.ts";
import { housingPlan } from "../fixtures/pdf-structure/make.ts";
import { startStructureSites } from "../fixtures/pdf-structure/serve.ts";
import { measureDocument } from "../src/commands/documents.ts";
import { compareOrder } from "../src/instruments/documents/pdf.ts";
import { compareHeadings, drawnLines } from "../src/instruments/documents/visual-headings.ts";
import { documents as documentsExtractor } from "../src/lib/document-evidence.ts";
import { documentDir, emptyFacts, originalPath, pagesOfOption, pagesToCompare, PAGES_PER_RUN, shareOut, type DocumentFacts, type SampleDocument } from "../src/lib/documents.ts";
import { fixtureAt } from "../src/lib/fixtures.ts";
import type { RunData } from "../src/lib/rundata.ts";
import { pdfStructureCandidates } from "../src/lib/sweep-candidates.ts";
import { documentPageProblems, documentPagesToSee, type Verdict } from "../src/lib/verdict.ts";
import { documentOutcome } from "../src/session/document-command.ts";
import { Images } from "../src/session/observations.ts";
import { tempDir } from "./temp-dir.ts";

const scratch = tempDir("loep-pdf-structure-");
after(() => rmSync(scratch, { recursive: true, force: true }));

const installed = (program: string): boolean => {
  try {
    execFileSync("which", [program], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};
const NEEDS_PDF_TOOLS = ["qpdf", "pdfinfo", "pdftotext", "pdftoppm", "pdftohtml"].every(installed) ? false : "qpdf or poppler is not installed";

async function planOf(site: StructureSite): Promise<{ run: RunData; dir: string; evidence: (criterion: string) => Record<string, any> }> {
  const item: SampleDocument = { label: "D01", url: "https://site.example/woonplan-2026.pdf", kind: "pdf", slug: "woonplan", reason: "test", linkedFrom: [], bytes: null, lastModified: null };
  const dir = join(scratch, site);
  mkdirSync(join(dir, documentDir(item)), { recursive: true });
  const file = join(scratch, `${site}.pdf`);
  const bytes = housingPlan(site);
  writeFileSync(file, bytes);
  const facts = await measureDocument(dir, item, file, bytes.length);
  assert.deepEqual([facts.status, facts.pages, facts.pdf?.tagged, facts.pdf?.tagTextRead, facts.partialNl], ["read", 30, true, true, undefined]);
  writeFileSync(join(dir, documentDir(item), "facts.json"), JSON.stringify(facts));
  copyFileSync(file, join(dir, originalPath(item)));
  writeFileSync(join(dir, "sample.json"), JSON.stringify({ documents: [item] }));
  const run = { dir, sample: { documents: [item] }, pages: [], documents: [{ label: "D01", item, dir: documentDir(item), facts }] } as unknown as RunData;
  return { run, dir, evidence: (criterion) => (documentsExtractor(run, criterion) as { documents: Record<string, any>[] }).documents[0]! };
}

test("the dossier leads to every defect in the structure of a long pdf", { skip: NEEDS_PDF_TOOLS }, async () => {
  const { run, dir, evidence } = await planOf("wilgenbroek");
  for (const criterion of ["1.3.1", "1.3.2"]) {
    const { total, shown, notShown } = evidence(criterion).pagesToCompare as { total: number; shown: { page: number }[]; notShown?: number };
    assert.deepEqual([total, shown.length, notShown], [30, 30, undefined]);
    for (const defect of STRUCTURE_DEFECTS.filter((entry) => entry.criterion === criterion)) assert.ok(shown.some((entry) => entry.page === defect.page), defect.id);
  }
  const structure = evidence("1.3.1");
  assert.deepEqual(structure.pagesToCompare.shown.slice(0, 5), [
    { page: 9, looksLikeHeading: 1 },
    { page: 12, headingDrawnAsText: 1 },
    { page: 14, tablesToCheck: 1 },
    { page: 17, looksLikeHeading: 1 },
    { page: 23, tablesToCheck: 1 },
  ]);
  assert.deepEqual(structure.linesThatLookLikeAHeading.shown.map((line: { page: number; text: string; tag: string }) => [line.page, line.text, line.tag]), [[9, "Bouwen aan de rand", "P"], [17, "Wie krijgt voorrang", "P"]]);
  assert.deepEqual(pdfStructureCandidates(run).map((candidate) => [candidate.page, candidate.where.split(" in D01")[0]]), [
    ["D01", "regels die eruitzien als kop en een andere tag hebben"],
    ["D01", "koppen in de tags die eruitzien als lopende tekst"],
    ["D01", "tabellen zonder kopcellen"],
    ["D01", "tabellen met kopcellen zonder richting"],
  ]);

  // Four pages in one look: one picture, and the tags of each page.
  const look = (page: string) => documentOutcome(dir, ["D01"], { page }, new Images(dir, `observations/t-${page}`));
  mkdirSync(join(dir, "observations"), { recursive: true });
  const four = (await look("9-12")).print as { image: string; pages: { page: number; looksLikeHeading?: unknown[]; tags: string[] }[] };
  assert.deepEqual(four.pages.map((entry) => [entry.page, entry.looksLikeHeading?.length ?? 0]), [[9, 1], [10, 0], [11, 0], [12, 0]]);
  assert.match(four.pages[0]!.tags.join("\n"), /^ *P .*"Bouwen aan de rand"$/m);
  const sheet = PNG.sync.read(readFileSync(join(dir, four.image)));
  assert.ok(sheet.width > 1190 && sheet.height > 1680, `${sheet.width} x ${sheet.height}`);
  await assert.rejects(look("1-5"), /hooguit 4 pagina's tegelijk/);
  await assert.rejects(look("29-31"), /heeft 30 pagina's/);
  for (const wrong of ["5-3", "x", "0"]) await assert.rejects(look(wrong), /--page moet een nummer zijn/);
});

test("in the right plan nothing looks wrong", { skip: NEEDS_PDF_TOOLS }, async () => {
  const { run, evidence } = await planOf("elzenbroek");
  assert.deepEqual(pdfStructureCandidates(run), []);
  const { pagesToCompare, linesThatLookLikeAHeading } = evidence("1.3.1");
  assert.deepEqual([linesThatLookLikeAHeading, pagesToCompare.shown.filter((entry: object) => Object.keys(entry).length > 1)], [{ examined: true, total: 0, shown: [] }, []]);
  assert.ok(STRUCTURE_RIGHT.length > 0);
});

test("the sites serve their plan, and are no test site of a measurement", async () => {
  const sites = await startStructureSites({ elzenbroek: 0, wilgenbroek: 0 });
  try {
    for (const site of Object.keys(STRUCTURE_SITES) as StructureSite[]) {
      assert.match(await (await fetch(`${sites.origins[site]}/`)).text(), /woonplan-2026\.pdf/);
      assert.deepEqual(Buffer.from(await (await fetch(`${sites.origins[site]}/woonplan-2026.pdf`)).arrayBuffer()), housingPlan(site));
      assert.equal((await fetch(`${sites.origins[site]}/key.ts`)).status, 404);
      assert.equal(fixtureAt(`http://127.0.0.1:${STRUCTURE_SITES[site].port}/`), null);
    }
  } finally {
    await sites.close();
  }
});

const longPdf = (pages: number): DocumentFacts => ({ ...emptyFacts("D01", "https://site.example/a.pdf", "pdf", "read", null), pages, pdf: { tagged: true, pageText: [], visualHeadings: null } as unknown as DocumentFacts["pdf"] as NonNullable<DocumentFacts["pdf"]> });

test("of a very long pdf the pages with a sign of trouble come first and the rest is spread", () => {
  const facts = longPdf(300);
  facts.tables = [{ page: 250, rows: 4, headerCells: 0, hasHeader: false, firstRow: ["a"] }];
  const pages = pagesToCompare(facts, 40);
  assert.equal(pages.length, 40);
  assert.deepEqual(pages[0], { page: 250, tablesToCheck: 1 });
  assert.equal(new Set(pages.map((entry) => entry.page)).size, 40);
  assert.ok(Math.max(...pages.slice(1).map((entry) => entry.page)) > 280);
  // More signs than room: they are spread too, and not the first forty.
  facts.tables = Array.from({ length: 100 }, (_table, index) => ({ page: index * 3 + 1, rows: 4, headerCells: 0, hasHeader: false, firstRow: ["a"] }));
  assert.ok(Math.max(...pagesToCompare(facts, 40).map((entry) => entry.page)) > 280);
  assert.deepEqual(shareOut([3, 40, 40], 50), [3, 24, 23]);
  assert.deepEqual(shareOut([3, 4], 50), [3, 4]);
  assert.deepEqual([pagesOfOption("7"), pagesOfOption("5-8"), pagesOfOption("8-5"), pagesOfOption("0"), pagesOfOption(true)], [[7], [5, 6, 7, 8], [], [], []]);
});

test("a pass on a document asks for its pages, whatever the counts say", () => {
  const evidence = { documents: { documents: [{ document: "D01", pagesToCompare: { shown: [1, 2, 3, 4, 5, 6].map((page) => ({ page })) } }, { document: "D02" }] } };
  const verdict = (outcome: string, criterion = "1.3.1") => ({ criterion, outcome }) as unknown as Verdict;
  const look = (id: string, page?: string, error: string | null = null): [string, { command: string; args: string[]; options: object; error: string | null }] => [id, { command: "document", args: ["D01"], options: page === undefined ? {} : { page }, error }];
  const problems = (looks: ReturnType<typeof look>[], given = verdict("passed")) => documentPageProblems(given, evidence, new Map(looks), "b-131");
  assert.match(problems([look("b-131-0001"), look("b-131-0002", "1")]).join(), /Of D01 you did not open 5 of the 6 pages .*\(2, 3, 4, 5, 6\)/);
  assert.deepEqual(problems([look("b-131-0001", "1-4"), look("b-131-0002", "5"), look("b-131-0003", "6")]), []);
  // An earlier round of this criterion counts, the session of another criterion and a look that failed do not.
  assert.deepEqual(problems([look("b-131-2-0001", "1-4"), look("v-131-0001", "5-6")]), []);
  assert.match(problems([look("b-132-0001", "1-4"), look("b-131-0001", "5-6", "mislukt")]).join(), /6 of the 6 pages/);
  assert.match(problems([], verdict("inapplicable")).join(), /6 of the 6/);
  for (const outcome of ["failed", "cantTell"]) assert.deepEqual(problems([], verdict(outcome)), []);
  // Twenty long documents: no more pages than one agent can look at.
  const many = { documents: { documents: Array.from({ length: 20 }, (_document, index) => ({ document: `D${index + 1}`, pagesToLookAt: { shown: Array.from({ length: 40 }, (_page, page) => ({ page: page + 1 })) } })) } };
  assert.equal([...documentPagesToSee(many).values()].flat().length, PAGES_PER_RUN);
});

test("lines that look like a heading are laid next to the tags", () => {
  const body = (top: number, text: string): string => `<text top="${top}" left="90" width="400" height="15" font="1">${text}</text>`;
  const bold = (top: number, text: string, left = 90): string => `<text top="${top}" left="${left}" width="150" height="15" font="1"><b>${text}</b></text>`;
  const filler = "Dit is een gewone alinea met genoeg woorden om de lopende tekst te zijn van deze pagina.";
  const page = (number: number, content: string): string => `<page number="${number}" position="absolute" top="0" left="0" height="1263" width="892">\n<fontspec id="1" size="15" family="X" color="#000"/>\n<fontspec id="2" size="22" family="X" color="#000"/>\n${content}\n${body(1100 - number * 40, filler)}\n${bold(1200, `Plan ${number}`)}\n</page>`;
  const xml = [
    page(1, `<text top="50" left="90" width="200" height="22" font="2">Een kop over</text>\n<text top="80" left="90" width="200" height="22" font="2">twee regels &amp; meer</text>\n${bold(200, "Let op")}${body(240, filler)}`),
    page(2, `${bold(50, "Naam")}${bold(50, "Bedrag", 400)}\n${bold(200, "Let op")}\n${bold(300, "Dit is een vette zin.")}`),
    page(3, `<text top="50" left="90" width="60" height="15" font="1"><b>Belangrijk:</b></text><text top="50" left="153" width="300" height="15" font="1">de rest van de zin</text>\n${bold(200, "Echte kop")}`),
  ].join("\n");
  const lines = drawnLines(xml);
  assert.deepEqual(lines.find((line) => line.page === 3)?.text, "Belangrijk: de rest van de zin");
  const node = (type: string, on: number, ...children: (string | object)[]) => ({ type, page: on, alt: null, actualText: null, lang: null, scope: null, href: null, children }) as any;
  const roots = [node("Document", 1, node("P", 1, node("Span", 1, "Een kop over"), "twee regels & meer"), node("P", 1, "Let op"), node("H2", 1, filler), node("P", 2, "Naam"), node("P", 2, "Bedrag"), node("P", 2, "Let op"), node("P", 2, "Dit is een vette zin."), node("P", 3, "Belangrijk: de rest van de zin"), node("H2", 3, "Echte kop"))];
  const { notTagged, drawnAsText } = compareHeadings(lines, roots);
  assert.deepEqual(notTagged.map(({ page: on, alsoOn, text, tag }) => [on, alsoOn ?? [], text, tag]), [[1, [], "Een kop over twee regels & meer", "P"], [1, [2], "Let op", "P"]]);
  assert.equal(drawnAsText[0]?.page, 1);
  assert.deepEqual(compareHeadings([], roots), { notTagged: [], drawnAsText: [] });
});

test("a line that runs into the next in the text of a tag is no other order", () => {
  assert.equal(compareOrder("Het land is van de gemeente.De eerste huizen", "Woonplan 7 Het land is van de gemeente. De eerste huizen"), "gelijk; de inhoud heeft tekst die niet in de tags zit");
  assert.equal(compareOrder("links een rechts een links twee", "links een links twee rechts een"), "andere volgorde");
});
