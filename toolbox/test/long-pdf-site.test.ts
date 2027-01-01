import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { PDF_DECORATION, PDF_DEFECTS, PDF_SITES, type PdfSite } from "../fixtures/pdf/key.ts";
import { reportOf, startPdfSites } from "../fixtures/pdf/serve.ts";
import { measureDocument } from "../src/commands/documents.ts";
import { documents as documentsExtractor } from "../src/lib/document-evidence.ts";
import { documentDir, type SampleDocument } from "../src/lib/documents.ts";
import { fixtureAt } from "../src/lib/fixtures.ts";
import type { RunData } from "../src/lib/rundata.ts";
import { tempDir } from "./temp-dir.ts";

const scratch = tempDir("loep-long-pdf-");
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

type Shown = { page: number; withoutAlternative?: number; alternativeElsewhere?: number; textWithoutTag?: string; withAlternative?: number; markedDecorative?: number; drawnShapes?: number };

/** What the judge of a criterion gets to see about the report of a site. */
async function evidenceOf(site: PdfSite): Promise<(criterion: string) => Record<string, any>> {
  const item: SampleDocument = { label: "D01", url: "https://site.example/jaarverslag-2025.pdf", kind: "pdf", slug: "jaarverslag", reason: "test", linkedFrom: [], bytes: null, lastModified: null };
  const run = join(scratch, site);
  mkdirSync(join(run, documentDir(item)), { recursive: true });
  const facts = await measureDocument(run, item, reportOf(site), statSync(reportOf(site)).size);
  assert.deepEqual([facts.status, facts.pages, facts.pdf?.tagged, facts.partialNl], ["read", 24, true, undefined]);
  const data = { dir: run, sample: { documents: [item] }, pages: [], documents: [{ label: "D01", item, dir: documentDir(item), facts }] } as unknown as RunData;
  return (criterion) => (documentsExtractor(data, criterion) as { documents: Record<string, any>[] }).documents[0]!;
}

test("the dossier leads to every defect of the long pdf", { skip: NEEDS_PDF_TOOLS }, async () => {
  const evidence = await evidenceOf("koperbeek");
  for (const criterion of ["1.1.1", "1.4.5"]) {
    const shown = new Map((evidence(criterion).pagesToLookAt.shown as Shown[]).map((entry) => [entry.page, entry]));
    for (const defect of PDF_DEFECTS.filter((entry) => entry.criterion === criterion)) {
      const entry = shown.get(defect.page);
      assert.ok(entry && (entry.withoutAlternative || entry.alternativeElsewhere || entry.markedDecorative || entry.drawnShapes), `${defect.id} on page ${defect.page}`);
    }
  }
  // The chart of loose shapes comes with its labels, and a picture that is heard elsewhere says where.
  const pictures = evidence("1.1.1");
  assert.match((pictures.pagesToLookAt.shown as Shown[]).find((entry) => entry.page === 11)?.textWithoutTag ?? "", /Dijken 42/);
  const repeated = (pictures.images.withoutAlternative.shown as { page: number; alternativeElsewhere?: { page: number; alt: string } }[]).filter((entry) => entry.alternativeElsewhere);
  assert.deepEqual(repeated.map(({ page, alternativeElsewhere }) => [page, alternativeElsewhere!.page, alternativeElsewhere!.alt]), [[2, 1, "Logo van Waterschap Koperbeek"], [14, 7, "Niet gelukt"]]);
  const texts = new Map((evidence("1.3.1").withoutTag.textPerPage.shown as { page: number; text: string }[]).map((entry) => [entry.page, entry.text]));
  assert.match(texts.get(9) ?? "", /nog niet betaald/);
  assert.match(texts.get(20) ?? "", /niet zwemmen/);
});

test("in the right report only what the key calls decoration has no tag", { skip: NEEDS_PDF_TOOLS }, async () => {
  const evidence = await evidenceOf("zilverbeek");
  const decorated = new Set(PDF_DECORATION.filter((entry) => entry.pages.length < 23).flatMap((entry) => entry.pages));
  // The logo returns on every page and counts once, on the first page without a tag around it.
  for (const entry of evidence("1.1.1").pagesToLookAt.shown as Shown[]) {
    if (entry.withoutAlternative || entry.alternativeElsewhere || entry.markedDecorative || entry.drawnShapes) assert.ok(entry.page === 2 || decorated.has(entry.page), `page ${entry.page}`);
  }
  for (const { page, text } of evidence("1.3.1").withoutTag.textPerPage.shown as { page: number; text: string }[]) assert.equal(text, `Jaarverslag 2025 ${page}`);
});

test("the sites serve their report, and are no test site of a measurement", async () => {
  const sites = await startPdfSites({ zilverbeek: 0, koperbeek: 0 });
  try {
    for (const site of Object.keys(PDF_SITES) as PdfSite[]) {
      const home = await (await fetch(`${sites.origins[site]}/`)).text();
      assert.match(home, new RegExp(`<title>Jaarverslag 2025 \\| ${PDF_SITES[site].name}</title>`));
      const pdf = await fetch(`${sites.origins[site]}/jaarverslag-2025.pdf`);
      assert.deepEqual([pdf.headers.get("content-type"), (await pdf.arrayBuffer()).byteLength], ["application/pdf", statSync(reportOf(site)).size]);
      assert.equal((await fetch(`${sites.origins[site]}/key.ts`)).status, 404);
      // Nothing of the existing measurements counts these sites.
      assert.equal(fixtureAt(`http://127.0.0.1:${PDF_SITES[site].port}/`), null);
    }
  } finally {
    await sites.close();
  }
});
