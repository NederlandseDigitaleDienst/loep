import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { sha256File, writeFileAtomic, writeJson } from "../lib/canonical.ts";
import { evaluationHash } from "../lib/evaluation.ts";
import { writeCutouts } from "../lib/cutout.ts";
import { loadDecisions } from "../lib/decisions.ts";
import { readerNotesNl } from "../lib/gender.ts";
import { pageShots } from "../lib/page-shots.ts";
import { renderHtml } from "../lib/report-html.ts";
import { deriveReport, renderMarkdown, REPORT_TEXT } from "../lib/report-markdown.ts";
import { makePdf, type PdfResult } from "../lib/typst.ts";
import { loadRechecks } from "./recheck.ts";
import { readEvaluation, signatureIsCurrent } from "./sign.ts";
import { REPORT_FILES, REPORT_MANIFEST, type ReportManifest } from "../lib/report-files.ts";
import { REPORT_DIR } from "../lib/seal.ts";
import { SIGNED_DIR } from "./verify.ts";

export interface RenderResult {
  markdown: string;
  /** The same report as one HTML file that holds everything it needs, the cutouts included. */
  html: string;
  /** The full report. */
  pdf: string | null;
  /** The same report without appendix A, which is most of its pages; null when no PDF could be made. */
  shortPdf: string | null;
  /** Problems found while making or checking the PDFs; empty when every check passed. */
  pdfChecks: string[];
  /** What the reader should know but does not stop the report, such as text of the site set as code points. */
  pdfWarnings: string[];
  /** Cutouts that were left out: their picture changed, or the pieces of the report reached their limit. The report is still whole. */
  cutoutNotes: string[];
  /** Sentences that call a person in general "hij", "hem" or "zijn": a remark for whoever reads the report next, no refusal (#735). */
  readerNotes: string[];
}

/** The directory, next to the report, with a piece of a screenshot for each finding that has one. */
export const CUTOUT_DIR = "uitsneden";

/**
 * The full and the short report as PDF; without the full one the short one is not tried. The derived
 * values go to Typst in a file: Linux takes no argument over 128 kB, and those of a report with a hundred
 * findings are larger.
 */
async function reportPdfs(dir: string, evaluation: string, derived: unknown, title: string, date: string): Promise<{ full: PdfResult; short: PdfResult | null }> {
  // The file only has to live as long as the compilations that read it.
  const scratch = await mkdtemp(join(tmpdir(), "loep-"));
  try {
    const inputs = { evaluation, derived: join(scratch, "derived.json") };
    await writeJson(inputs.derived, derived);
    // The evaluation's own date, so the same evaluation gives the same PDF.
    const request = { template: "rapport.typ", date };
    const full = await makePdf({ ...request, inputs, output: join(dir, "rapport.pdf"), title });
    if (full.pdf === null) return { full, short: null };
    return { full, short: await makePdf({ ...request, inputs: { ...inputs, part: "short" }, output: join(dir, "rapport-kort.pdf"), title: `${title}, ${REPORT_TEXT.shortVersion}` }) };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/**
 * Write the report for a run: Markdown and HTML always, and a PDF when Typst is available.
 * All come from evaluation.json and nothing else, so none is edited by hand; the pieces of
 * screenshots at the findings are cut from the pictures of the run that the evaluation names,
 * by path and sha256.
 * The PDF is made twice: in full, and without appendix A for a reader who wants the work
 * list and the results. Both carry the mark of the same evaluation.
 *
 * The concept goes to `report/` and is what the signer reads. It is a derivative of
 * `evaluation.json`, so it stands outside the seal, like the statement and the decisions:
 * making it again changes nothing that was evaluated, and `render` may run on a sealed run.
 * Once the run is signed, the report that names the signer goes to `signed/`, outside the seal
 * as well, so that making it changes nothing that was signed. That report also has the chapter
 * with what the organisation decided per defect (`decide`), so `render` can make it again after
 * every decision without touching the evaluation.
 */
export async function render(runDir: string): Promise<RenderResult> {
  const source = resolve(runDir, "evaluation.json");
  const evaluation = await readEvaluation(source);
  const signed = signatureIsCurrent(evaluation);
  const dir = join(runDir, signed ? SIGNED_DIR : REPORT_DIR);
  const decisions = signed ? { ...(await loadDecisions(runDir, evaluation.defects)), rechecks: loadRechecks(runDir) } : { decisions: [], sha256: null };
  const markdown = join(dir, "rapport.md");
  // The pieces are made anew every time, from the pictures the evaluation names.
  await rm(join(dir, CUTOUT_DIR), { recursive: true, force: true });
  const cutouts = await writeCutouts(runDir, evaluation, join(dir, CUTOUT_DIR));
  const pictures = Object.fromEntries(Object.entries(cutouts.files).map(([id, file]) => [id, { file: `${CUTOUT_DIR}/${file.file}`, altNl: file.altNl }]));
  const markdownText = renderMarkdown(evaluation, decisions, pictures);
  await writeFileAtomic(markdown, markdownText);
  // The text the reader gets, not the data behind it: what is not in the report cannot be read as "hij" there.
  const readerNotes = readerNotesNl(markdownText);
  // The HTML carries its cutouts inside, so it can be passed on as one file.
  const html = join(dir, "rapport.html");
  const embedded = Object.fromEntries(
    await Promise.all(Object.entries(cutouts.files).map(async ([id, file]) => [id, { file: `data:image/png;base64,${(await readFile(file.absolute)).toString("base64")}`, altNl: file.altNl, width: file.width, height: file.height }] as const)),
  );
  await writeFileAtomic(html, renderHtml(evaluation, decisions, embedded, { pageShots: pageShots(runDir, evaluation) }));

  const title = `${REPORT_TEXT.title} ${evaluation.site.name}`;
  const derived = { ...deriveReport(evaluation, decisions), cutouts: Object.fromEntries(Object.entries(cutouts.files).map(([id, file]) => [id, { path: file.absolute, width: file.width, altNl: file.altNl }])) };
  const { full, short } = await reportPdfs(dir, source, derived, title, evaluation.evaluatedAt);
  // The concept report records which evaluation it came from and the hash of each file this call wrote, so
  // `sign` can refuse a report that was changed or replaced after the render. What was not written here is
  // not recorded: when Typst is unavailable an earlier PDF stays on disk, and it is not what the person read
  // for this evaluation. `sign` sees it as a stray file and refuses rather than sign it.
  const recordReport = async (produced: readonly string[]): Promise<void> => {
    if (signed) return;
    const files = Object.fromEntries(await Promise.all(produced.map(async (name) => [name, await sha256File(join(runDir, name))] as const)));
    const manifest: ReportManifest = { evaluationSha256: evaluationHash(evaluation), renderedAt: new Date().toISOString(), files };
    await writeJson(join(runDir, REPORT_MANIFEST), manifest);
  };
  const markdownAndHtml = [REPORT_FILES[0], REPORT_FILES[1]];
  // Without Typst there is one message about that, not two.
  if (short === null) {
    await recordReport(markdownAndHtml);
    return { markdown, html, pdf: null, shortPdf: null, pdfChecks: full.pdfChecks, pdfWarnings: [], cutoutNotes: cutouts.problems, readerNotes };
  }
  await recordReport([...markdownAndHtml, REPORT_FILES[2], ...(short.pdf !== null ? [REPORT_FILES[3]] : [])]);
  return {
    markdown,
    html,
    pdf: full.pdf,
    shortPdf: short.pdf,
    pdfChecks: [...full.pdfChecks, ...short.pdfChecks.map((problem) => `Korte versie: ${problem}`)],
    // The short report quotes the same site; a text set as code points is named once.
    pdfWarnings: [...new Set([...full.pdfWarnings, ...short.pdfWarnings])],
    cutoutNotes: cutouts.problems,
    readerNotes,
  };
}

/**
 * The report as HTML made outside the run: a fragment for a page of a site that has its own bar and
 * footer and loads the design system itself, or the whole page for a publication. It reads the run
 * and writes nothing in it, so a sealed run stays as it was. The cutouts are made in a temporary
 * directory and go into the HTML.
 */
export async function renderOutside(runDir: string, frame: "embedded" | "standalone"): Promise<string> {
  const evaluation = await readEvaluation(resolve(runDir, "evaluation.json"));
  const signed = signatureIsCurrent(evaluation);
  const decisions = signed ? { ...(await loadDecisions(runDir, evaluation.defects)), rechecks: loadRechecks(runDir) } : { decisions: [], sha256: null };
  const scratch = await mkdtemp(join(tmpdir(), "loep-outside-"));
  try {
    const cutouts = await writeCutouts(runDir, evaluation, scratch);
    const pictures = Object.fromEntries(
      await Promise.all(Object.entries(cutouts.files).map(async ([id, file]) => [id, { file: `data:image/png;base64,${(await readFile(file.absolute)).toString("base64")}`, altNl: file.altNl, width: file.width, height: file.height }] as const)),
    );
    return renderHtml(evaluation, decisions, pictures, { pageShots: pageShots(runDir, evaluation), frame });
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/** The report as an HTML fragment (see `renderOutside`). */
export const renderEmbedded = (runDir: string): Promise<string> => renderOutside(runDir, "embedded");
