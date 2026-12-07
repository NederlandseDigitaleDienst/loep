import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { measurePdf, PREVIEW_PAGES, renderPage } from "../instruments/documents/pdf.ts";
import { readJson, sha256File, writeFileAtomic, writeJson } from "../lib/canonical.ts";
import { DOCUMENT_FILES, RUN_FILES, writeEvidence } from "../lib/evidence-files.ts";
import { BINARY_REASON_NL, charsetOf, documentDir, documentKind, emptyFacts, kindOfContent, NOT_READ_REASON_NL, originalPath, READ_KINDS, type DocumentFacts, type SampleDocument } from "../lib/documents.ts";
import { stepStart, writeManifest } from "../lib/manifest.ts";
import { refuseUnderSeal } from "../lib/seal.ts";
import { LONGEST_FAILURE_PAUSE_SECONDS, runBlockade } from "../session/blockade.ts";
import { guardedDownload, scopeForRun, type Guard, type Scope } from "../session/safety.ts";
import { listenToRunMedia } from "./listen-media.ts";
import type { Sample } from "./sample.ts";

/** A document larger than this is not fetched; the reason is recorded. A report of a government with many photos and maps can be 150 MB, and the file is streamed to disk. */
export const MAX_DOCUMENT_BYTES = 250 * 1024 * 1024;
const MEBIBYTE = 1024 * 1024;
const DOWNLOAD_MS = 300_000;
/** Pause between two downloads from the same site. */
const POLITE_MS = 500;

/** Measure one file that is already on disk. `dir` is where its facts live, relative to the run. `contentType` is what the server said when it was fetched. */
export async function measureDocument(runDir: string, document: SampleDocument, file: string, bytes: number, contentType: string | null = null): Promise<DocumentFacts> {
  const dir = documentDir(document);
  const facts = emptyFacts(document.label, document.url, document.kind, "read", null);
  facts.bytes = bytes;
  facts.sha256 = await sha256File(file);
  const scratch = await mkdtemp(join(tmpdir(), "loep-document-"));
  try {
    if (document.kind === "pdf") {
      const measured = await measurePdf(file, scratch);
      Object.assign(facts, measured.facts);
      await writeFileAtomic(join(runDir, dir, "text.txt"), measured.text);
      facts.files.text = join(dir, "text.txt");
      if (measured.tagTree) {
        await writeFileAtomic(join(runDir, dir, "tags.txt"), measured.tagTree);
        facts.files.tagTree = join(dir, "tags.txt");
      }
      for (let page = 1; page <= Math.min(PREVIEW_PAGES, facts.pages ?? 0); page++) {
        const picture = await renderPage(file, page, join(runDir, dir, `page-${page}.png`));
        if (picture) facts.files.pageImages.push(join(dir, `page-${page}.png`));
      }
      if (facts.files.pageImages.length === 0 && (facts.pages ?? 0) > 0) facts.notMeasuredNl.push("pdftoppm (poppler) is niet geïnstalleerd of kon de pagina's niet tekenen: er is geen beeld van de eerste pagina's.");
    } else if (document.kind === "text") {
      const { measureText } = await import("../instruments/documents/text.ts");
      const measured = await measureText(file, document.url, contentType);
      Object.assign(facts, measured.facts);
      await writeFileAtomic(join(runDir, dir, "text.txt"), measured.text);
      facts.files.text = join(dir, "text.txt");
    } else if (document.kind === "image") {
      const { measureImage } = await import("../instruments/documents/image.ts");
      const measured = await measureImage(file, join(runDir, dir, "page-1.png"), scratch);
      Object.assign(facts, measured.facts);
      facts.files.pageImages.push(join(dir, "page-1.png"));
      await writeFileAtomic(join(runDir, dir, "text.txt"), measured.text);
      facts.files.text = join(dir, "text.txt");
    } else {
      const { measureOffice } = await import("../instruments/documents/office.ts");
      const measured = await measureOffice(file, document.kind);
      Object.assign(facts, measured.facts);
      await writeFileAtomic(join(runDir, dir, "text.txt"), measured.text);
      facts.files.text = join(dir, "text.txt");
    }
  } catch (error) {
    facts.status = "failed";
    facts.reasonNl = ((error as Error).message ?? String(error)).split("\n")[0]!.slice(0, 300);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
  return facts;
}

export function documentByteLimit(raw: string | undefined): number {
  if (raw === undefined) return MAX_DOCUMENT_BYTES;
  const maxBytes = Number(raw) * MEBIBYTE;
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(maxBytes + 1) || maxBytes < MEBIBYTE) throw new Error("--document-max-mb moet een positief geheel aantal MiB zijn.");
  return maxBytes;
}

async function fetchAndMeasure(runDir: string, found: SampleDocument, scope: Scope, guard: Guard, maxBytes: number): Promise<DocumentFacts> {
  // A run from before a kind was known, such as an agenda item (ics) that the inventory called "other", is read as what its extension says.
  const document: SampleDocument = found.kind === "other" ? { ...found, kind: documentKind(found.url) ?? "other" } : found;
  const reason = NOT_READ_REASON_NL[document.kind];
  // A file of a kind nobody could place is fetched and looked at: by its content it may be a known format or plain text after all.
  if (!READ_KINDS.includes(document.kind) && document.kind !== "other") return emptyFacts(document.label, document.url, document.kind, "notRead", reason ?? "deze soort wordt niet ingelezen");
  if (document.bytes !== null && document.bytes > maxBytes) return { ...emptyFacts(document.label, document.url, document.kind, "failed", `het bestand is ${Math.ceil(document.bytes / MEBIBYTE)} MB; de grens is ${maxBytes / MEBIBYTE} MB`), limit: "size" };
  await mkdir(join(runDir, documentDir(document)), { recursive: true });
  const file = join(runDir, originalPath(document));
  // A pause is waited out first; an origin that refused the evaluation is not asked.
  const blockade = runBlockade()?.blockade;
  await blockade?.pause(document.url, LONGEST_FAILURE_PAUSE_SECONDS);
  const fetched = await guardedDownload(scope, guard, document.url, file, { resourceType: "document", maxBytes: maxBytes + 1, timeoutMs: DOWNLOAD_MS, blockade });
  if (!fetched.ok) return emptyFacts(document.label, document.url, document.kind, "failed", `niet op te halen: ${fetched.reason}`);
  if (fetched.truncated) {
    await rm(file, { force: true });
    return { ...emptyFacts(document.label, document.url, document.kind, "failed", fetched.truncated === "size" ? `het bestand is groter dan ${maxBytes / MEBIBYTE} MB` : "het bestand kwam niet binnen de tijd binnen"), limit: fetched.truncated };
  }
  if (document.kind !== "other") return measureDocument(runDir, document, file, fetched.bytes, fetched.contentType);
  const byContent = kindOfContent(await readFile(file), charsetOf(fetched.contentType));
  if (!byContent || !READ_KINDS.includes(byContent)) return { ...emptyFacts(document.label, document.url, document.kind, "notRead", byContent ? (NOT_READ_REASON_NL[byContent] ?? "deze soort wordt niet ingelezen") : BINARY_REASON_NL), bytes: fetched.bytes };
  return measureDocument(runDir, { ...document, kind: byContent }, file, fetched.bytes, fetched.contentType);
}

export interface DocumentsResult {
  documents: number;
  read: number;
  notRead: number;
  failed: number;
  /** The audio and video files of the run, each listened to once (`listenToRunMedia`); absent when the run has none. */
  media?: { files: number; listened: number; notRead: number; notExamined: number };
}

const DOCUMENT_TOOLS: { implementation: string; command: string; args: string[]; licence: string }[] = [
  { implementation: "poppler", command: "pdfinfo", args: ["-v"], licence: "GPL-2.0-or-later" },
  { implementation: "MuPDF", command: "mutool", args: ["-v"], licence: "AGPL-3.0-or-later" },
  { implementation: "qpdf", command: "qpdf", args: ["--version"], licence: "Apache-2.0" },
  { implementation: "veraPDF", command: "verapdf", args: ["--version"], licence: "GPL-3.0-or-later of MPL-2.0" },
  { implementation: "tesseract", command: "tesseract", args: ["--version"], licence: "Apache-2.0" },
];

/** The programs the document measurements call, each with the version on this machine; null when it is not installed. */
export async function documentTools(): Promise<{ implementation: string; version: string | null; licence: string }[]> {
  const { execFile } = await import("node:child_process");
  const versionOf = (command: string, args: string[]): Promise<string | null> =>
    new Promise((resolve) => execFile(command, args, { timeout: 15_000 }, (error, stdout, stderr) => resolve(error && !stdout && !stderr ? null : (/\d+\.\d+(?:\.\d+)*/.exec(`${stdout}\n${stderr}`)?.[0] ?? null))));
  return Promise.all(DOCUMENT_TOOLS.map(async (tool) => ({ implementation: tool.implementation, version: await versionOf(tool.command, tool.args), licence: tool.licence })));
}

/**
 * Fetch and measure every document of the sample, without a language model, and listen to every
 * audio and video file the sweep found. A run without either writes nothing but its line in the manifest.
 */
export async function documents(runDir: string, options: { fresh?: boolean | undefined; maxBytes?: number } = {}): Promise<DocumentsResult> {
  const startedAt = stepStart();
  const maxBytes = options.maxBytes ?? MAX_DOCUMENT_BYTES;
  const sample = await readJson<Sample>(join(runDir, "sample.json"));
  const chosen = sample.documents ?? [];
  const result: DocumentsResult = { documents: chosen.length, read: 0, notRead: 0, failed: 0 };
  if (chosen.length > 0) {
    const scope = await scopeForRun(runDir, { strict: true });
    const guard: Guard = { blocked: [], outsideScopeLoaded: {} };
    for (const [index, document] of chosen.entries()) {
      if (index > 0) await new Promise((resolve) => setTimeout(resolve, POLITE_MS));
      const facts = await fetchAndMeasure(runDir, document, scope, guard, maxBytes);
      await writeEvidence(join(runDir, documentDir(document)), DOCUMENT_FILES, "facts", facts);
      result[facts.status === "read" ? "read" : facts.status === "notRead" ? "notRead" : "failed"]++;
      process.stderr.write(`documents ${document.label} ${facts.status}${facts.reasonNl ? ` (${facts.reasonNl})` : ""} ${document.url}\n`);
    }
    if (guard.blocked.length > 0) await writeEvidence(runDir, RUN_FILES, "documentsBlocked", guard.blocked);
  }
  const listened = await listenToRunMedia(runDir, { fresh: options.fresh === true, say: (line) => process.stderr.write(`${line}\n`) });
  if (listened.files.length > 0) result.media = { files: listened.files.length, listened: listened.files.filter((row) => row.status === "listened").length, notRead: listened.files.filter((row) => row.status === "notRead").length, notExamined: listened.files.filter((row) => row.status === "notExamined").length };
  // Which programs measured, with their versions: a report must be able to say what ran.
  await writeManifest(runDir, { command: "documents", startedAt, ...result, ...(chosen.length > 0 ? { maxDocumentBytes: maxBytes, tools: await documentTools() } : {}) });
  return result;
}
