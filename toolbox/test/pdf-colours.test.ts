import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { COLOUR_DEFECTS, COLOUR_RIGHT, COLOUR_SITES, type ColourSite } from "../fixtures/pdf-colour/key.ts";
import { greenPlan } from "../fixtures/pdf-colour/make.ts";
import { startColourSites } from "../fixtures/pdf-colour/serve.ts";
import { measureDocument } from "../src/commands/documents.ts";
import { textAround, textPieces, type TextPiece } from "../src/instruments/documents/colours.ts";
import { doubtfulFont, hasSignsWithoutMeaning, saysSomethingElse, strangeWords } from "../src/instruments/documents/unreadable-text.ts";
import { documents as documentsExtractor } from "../src/lib/document-evidence.ts";
import { documentDir, emptyFacts, originalPath, type DocumentFacts, type SampleDocument } from "../src/lib/documents.ts";
import { fixtureAt } from "../src/lib/fixtures.ts";
import type { RunData } from "../src/lib/rundata.ts";
import { pdfColourCandidates } from "../src/lib/sweep-candidates.ts";
import { documentPagesToSee } from "../src/lib/verdict.ts";
import { documentOutcome } from "../src/session/document-command.ts";
import { Images } from "../src/session/observations.ts";
import { tempDir } from "./temp-dir.ts";

const scratch = tempDir("loep-pdf-colours-");
after(() => rmSync(scratch, { recursive: true, force: true }));

const installed = (program: string): boolean => {
  try {
    execFileSync("which", [program], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};
const NEEDS_PDF_TOOLS = ["qpdf", "pdfinfo", "pdftotext", "pdftoppm", "pdftohtml", "pdffonts"].every(installed) ? false : "qpdf or poppler is not installed";

const itemOf = (kind: SampleDocument["kind"]): SampleDocument => ({ label: "D01", url: `https://site.example/groenplan.${kind}`, kind, slug: "groenplan", reason: "test", linkedFrom: [], bytes: null, lastModified: null });
const runOf = (dir: string, item: SampleDocument, facts: DocumentFacts): RunData => ({ dir, sample: { documents: [item] }, pages: [], documents: [{ label: "D01", item, dir: documentDir(item), facts }] }) as unknown as RunData;
const evidenceOf = (run: RunData, criterion: string): Record<string, any> => (documentsExtractor(run, criterion) as { documents: Record<string, any>[] }).documents[0]!;

async function planOf(site: ColourSite): Promise<{ run: RunData; dir: string; facts: DocumentFacts }> {
  const item = itemOf("pdf");
  const dir = join(scratch, site);
  mkdirSync(join(dir, documentDir(item)), { recursive: true });
  mkdirSync(join(dir, "observations"), { recursive: true });
  const file = join(scratch, `${site}.pdf`);
  const bytes = greenPlan(site);
  writeFileSync(file, bytes);
  const facts = await measureDocument(dir, item, file, bytes.length);
  assert.deepEqual([facts.status, facts.pages, facts.pdf?.tagged, facts.pdf?.tagTextRead, facts.partialNl], ["read", 14, true, true, undefined]);
  writeFileSync(join(dir, documentDir(item), "facts.json"), JSON.stringify(facts));
  copyFileSync(file, join(dir, originalPath(item)));
  writeFileSync(join(dir, "sample.json"), JSON.stringify({ documents: [item] }));
  return { run: runOf(dir, item, facts), dir, facts };
}

test("the dossier leads to every defect in the colours of a pdf", { skip: NEEDS_PDF_TOOLS }, async () => {
  const { run, dir, facts } = await planOf("merelbroek");
  for (const defect of COLOUR_DEFECTS.filter((entry) => entry.criterion !== "1.1.1")) {
    const toSee = documentPagesToSee({ documents: documentsExtractor(run, defect.criterion) }).get("D01") ?? [];
    assert.ok(toSee.includes(defect.page), `${defect.id}: ${toSee.join(", ")}`);
  }
  const contrast = evidenceOf(run, "1.4.3");
  assert.deepEqual(contrast.contrastTooLow.shown.map((row: { pages: number[]; ratio: number; required: number }) => [row.pages[0], row.ratio, row.required]), [[1, 2.1, 3], [5, 2.4, 4.5], [6, 2.8, 4.5], [3, 3, 4.5]]);
  assert.deepEqual(contrast.contrastToJudge.shown.map((row: { pages: number[]; examples: { worstRatio: number; bestRatio: number }[] }) => [row.pages[0], row.examples[0]!.worstRatio < 3, row.examples[0]!.bestRatio > 4.5]), [[13, true, true]]);
  const use = evidenceOf(run, "1.4.1");
  assert.deepEqual(use.linksByColourAlone.shown.map((link: { page: number; text: string; ratio: number }) => [link.page, link.text, link.ratio]), [[4, "subsidie voor uw tuin aanvragen", 1.8]]);
  assert.deepEqual(use.colouredText.shown.map((row: { pages: number[] }) => row.pages[0]), [7, 2]);
  const line = evidenceOf(run, "1.4.11").pagesToLookAt.shown.find((entry: { page: number }) => entry.page === 9);
  assert.deepEqual(line.colours, [{ colour: "#dddddd", ratio: 1.3 }, { colour: "#bfe0cb", ratio: 1.4 }]);
  assert.deepEqual(pdfColourCandidates(run).filter((candidate) => candidate.criterion !== "1.1.1").map((candidate) => [candidate.criterion, candidate.where.split(" in D01")[0]]), [
    ["1.4.3", "tekst met te weinig contrast"],
    ["1.4.1", "links in lopende tekst die alleen in kleur verschillen"],
  ]);
  // The same facts when a judge opens the page, and in the overview.
  const look = async (options: Record<string, string>): Promise<Record<string, any>> => (await documentOutcome(dir, ["D01"], options, new Images(dir, `observations/t-${Object.values(options).join("")}`))).print as Record<string, any>;
  const five = await look({ page: "5" });
  assert.ok(existsSync(join(dir, five.image)));
  assert.match(five.colours.contrastTooLow.join(), /#ffffff op #6fb39f, 2\.4:1, nodig 4\.5:1/);
  assert.match((await look({ page: "9" })).colours.drawn.join(), /#bfe0cb: 1\.4:1 met de pagina/);
  assert.match((await look({})).contrastTooLow.join(), /pagina 3: "We plantten/);
  assert.equal(facts.pdf!.colours!.pagesMeasured, 14);
});

test("text that says other letters than it shows is found with text recognition", { skip: NEEDS_PDF_TOOLS || (installed("tesseract") ? false : "tesseract is not installed") }, async () => {
  const wrong = await planOf("merelbroek");
  assert.deepEqual(evidenceOf(wrong.run, "1.1.1").textThatCannotBeRead.shown.map((page: { page: number }) => page.page), [14]);
  assert.match(wrong.facts.pdf!.unreadableText!.pages[0]!.onPage!, /bezwaar maken/);
  assert.ok(pdfColourCandidates(wrong.run).some((candidate) => candidate.criterion === "1.1.1" && /pagina 14/.test(candidate.where)));
  const right = await planOf("lijsterbroek");
  assert.deepEqual(right.facts.pdf!.unreadableText, { pages: [], notChecked: 0 });
});

test("in the right plan only the logo has a low contrast", { skip: NEEDS_PDF_TOOLS }, async () => {
  const { run } = await planOf("lijsterbroek");
  assert.deepEqual(evidenceOf(run, "1.4.3").contrastTooLow.shown.map((row: { examples: { text: string }[] }) => row.examples[0]!.text), ["Lijsterbroek"]);
  assert.equal(evidenceOf(run, "1.4.3").contrastToJudge.total, 0);
  assert.equal(evidenceOf(run, "1.4.1").linksByColourAlone.total, 0);
  assert.deepEqual(pdfColourCandidates(run).map((candidate) => candidate.criterion), ["1.4.3"]);
  assert.ok(COLOUR_RIGHT.length > 0);
});

test("the sites serve their plan, and are no test site of a measurement", async () => {
  const sites = await startColourSites({ lijsterbroek: 0, merelbroek: 0 });
  try {
    for (const site of Object.keys(COLOUR_SITES) as ColourSite[]) {
      assert.match(await (await fetch(`${sites.origins[site]}/`)).text(), /groenplan-2026\.pdf/);
      assert.deepEqual(Buffer.from(await (await fetch(`${sites.origins[site]}/groenplan-2026.pdf`)).arrayBuffer()), greenPlan(site));
      assert.equal((await fetch(`${sites.origins[site]}/key.ts`)).status, 404);
      assert.equal(fixtureAt(`http://127.0.0.1:${COLOUR_SITES[site].port}/`), null);
    }
  } finally {
    await sites.close();
  }
});

test("of an office file and of a pdf that was not measured the dossier says so", () => {
  const office = runOf(scratch, itemOf("docx"), emptyFacts("D01", "https://site.example/a.docx", "docx", "read", null));
  assert.deepEqual([evidenceOf(office, "1.4.3").coloursExamined, evidenceOf(office, "1.4.3").pagesToLookAt], [false, undefined]);
  const pdf = { ...emptyFacts("D01", "https://site.example/a.pdf", "pdf", "read", null), pages: 3, pdf: { tagged: false, pageText: [], scanPages: [2], colours: null } } as unknown as DocumentFacts;
  for (const criterion of ["1.4.1", "1.4.3", "1.4.11"]) {
    const evidence = evidenceOf(runOf(scratch, itemOf("pdf"), pdf), criterion);
    assert.deepEqual([evidence.coloursExamined, evidence.pagesToLookAt.shown], [false, [{ page: 2, scan: true }]]);
  }
});

const piece = (text: string, left: number, top: number, more: Partial<TextPiece> = {}): TextPiece => ({ text, left, top, width: text.length * 5, height: 12, size: 11, bold: false, colour: [0, 0, 0], link: false, ...more });

test("a link stands in running text, or on its own", () => {
  const link = piece("vraag subsidie aan", 100, 100, { link: true });
  assert.ok(textAround(link, [piece("U kunt nu", 50, 100), link]));
  assert.ok(textAround(link, [piece("Wie tegels uit de tuin haalt, kan", 50, 84), link]));
  assert.equal(textAround(link, [piece("Meer lezen:", 50, 84), link]), null);
  assert.equal(textAround(link, [piece("regels voor kappen", 100, 84, { link: true }), link]), null);
  assert.equal(textAround(link, [piece("Andere kolom", 300, 100), link]), null);
  const [read] = textPieces('<page number="2" position="absolute" top="0" left="0" height="2526" width="1785">\n<fontspec id="4" size="33" family="X" color="#0a4f6c"/>\n<text top="300" left="150" width="90" height="36" font="4"><a href="x"><b>Meer</b></a></text>\n<text top="400" left="150" width="9" height="36" font="4">•</text>').get(2)!;
  // poppler takes text that touches a link as part of it.
  const [link2, rest] = textPieces('<page number="1" height="9" width="9">\n<fontspec id="1" size="33" color="#0066cc"/>\n<fontspec id="2" size="33" color="#000000"/>\n<text top="0" left="0" width="90" height="36" font="1"><a href="x">een link</a></text>\n<text top="0" left="90" width="60" height="36" font="2"><a href="x"> en meer</a></text>').get(1)!;
  assert.deepEqual([link2!.link, rest!.link], [true, false]);
  assert.deepEqual(read, { text: "Meer", left: 50, top: 100, width: 30, height: 12, size: 11, bold: true, colour: [10, 79, 108], link: true });
});

test("a font without letters and words of no language give reason for doubt", () => {
  const listed = (type: string, encoding: string, uni: string): string => `name                                 type              encoding         emb sub uni object ID\n------------------------------------ ----------------- ---------------- --- --- --- ---------\nABCDEF+Arial                         ${type.padEnd(17)} ${encoding.padEnd(16)} yes yes ${uni.padEnd(3)}      9  0\n`;
  assert.ok(doubtfulFont(listed("CID TrueType", "Identity-H", "no")));
  assert.ok(doubtfulFont(listed("Type 3", "Custom", "no")));
  assert.ok(!doubtfulFont(listed("CID TrueType", "Identity-H", "yes")));
  assert.ok(!doubtfulFont(listed("Type 1", "WinAnsi", "no")));
  assert.ok(hasSignsWithoutMeaning("\uE012\uE013\uE014 \uE015\uE016\uE017"));
  assert.ok(!hasSignsWithoutMeaning("\uF0B7 Bomen \uF0B7 Bermen"));
  assert.equal(strangeWords("Zie www.voorbeeld.nl/a_b=c of mail naar a_b@voorbeeld.nl. Één bomenrij, zo'n 30 meter."), 0);
  const gibberish = "Ebo!lvou!v!cf{xbbs!nblfo/ Ebu!epfu!v";
  const seen = "Dan kunt u bezwaar maken. Dat doet u binnen zes weken na het besluit";
  assert.ok(saysSomethingElse(gibberish, seen));
  // Words in a picture are missing from the text layer too.
  assert.ok(!saysSomethingElse("De kaart van de wijk", seen));
});
