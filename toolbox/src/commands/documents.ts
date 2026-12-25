import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sweepAtOnce, withSpacing } from "../lib/atonce.ts";
import { Bounds, type Limits, freeMb, KEEP_FREE_MB, startOf } from "../instruments/documents/bounds.ts";
import { measurePdf, PREVIEW_PAGES, renderPage } from "../instruments/documents/pdf.ts";
import { canonicalJson, readJson, sha256, sha256File, writeFileAtomic, writeJson } from "../lib/canonical.ts";
import { DOCUMENT_STAMP, DOCUMENTS_STAMP_VERSION, readStamp, standsUnder, type Fresh } from "../lib/sweepstamp.ts";
import { DOCUMENT_FILES, RUN_FILES, writeEvidence } from "../lib/evidence-files.ts";
import { BeyondLimit, BINARY_REASON_NL, charsetOf, documentDir, documentKind, emptyFacts, kindOfContent, MissingProgram, NOT_READ_REASON_NL, originalPath, READ_KINDS, SNIFF_BYTES, type DocumentFacts, type SampleDocument } from "../lib/documents.ts";
import { stepStart, writeManifest } from "../lib/manifest.ts";
import { refuseUnderSeal } from "../lib/seal.ts";
import { runBlockade, throwIfSiteUnavailable } from "../session/blockade.ts";
import { shieldOf } from "../browser/boundary.ts";
import { guardedDownload, scopeForRun, type Guard, type Scope } from "../session/safety.ts";
import { listenToRunMedia } from "./listen-media.ts";
import type { Sample } from "./sample.ts";

const MB = 1024 * 1024;
/** A document larger than this is not fetched; the reason is recorded. The file goes to disk and is read from there in parts, so its size says little about the memory it takes: this holds back a file nobody meant as a document. */
export const MAX_DOCUMENT_BYTES = 1024 * MB;
/** In a run with secrets a file is searched for them in memory before it is written. */
export const MAX_DOCUMENT_BYTES_WITH_SECRETS = 250 * MB;
/** The time a download gets: five minutes, and for a larger file a second per MB. */
const downloadMs = (bytes: number | null): number => Math.max(300_000, Math.ceil((bytes ?? 0) / MB) * 1000);

/** How large a document may be here and now, and what sets that limit. */
function roomFor(runDir: string, url: string): { bytes: number; limit: "size" | "space"; reasonNl: string } {
  const secrets = shieldOf(runDir, url) !== null;
  const most = secrets ? MAX_DOCUMENT_BYTES_WITH_SECRETS : MAX_DOCUMENT_BYTES;
  const free = Math.floor(Math.max(0, freeMb(runDir) - KEEP_FREE_MB)) * MB;
  if (free < most) return { bytes: free, limit: "space", reasonNl: `er is op deze computer te weinig schijfruimte voor: loep houdt ${KEEP_FREE_MB / 1024} GB vrij, en daarboven is er ${free / MB} MB` };
  return { bytes: most, limit: "size", reasonNl: `het bestand is groter dan de ${most / MB} MB die loep inleest${secrets ? " in een run met geheimen" : ""}` };
}
/** Pause between two downloads from the same site. */
const POLITE_MS = 500;

/** Measure one file that is already on disk. `dir` is where its facts live, relative to the run. `contentType` is what the server said when it was fetched. */
export async function measureDocument(runDir: string, document: SampleDocument, file: string, bytes: number, contentType: string | null = null, limits: Partial<Limits> = {}): Promise<DocumentFacts> {
  const dir = documentDir(document);
  const facts = emptyFacts(document.label, document.url, document.kind, "read", null);
  facts.bytes = bytes;
  facts.sha256 = await sha256File(file);
  const scratch = await mkdtemp(join(tmpdir(), "loep-document-"));
  try {
    if (document.kind === "pdf") {
      const bounds = new Bounds(scratch, limits);
      const measured = await measurePdf(file, bounds);
      Object.assign(facts, measured.facts);
      await writeFileAtomic(join(runDir, dir, "text.txt"), measured.text);
      facts.files.text = join(dir, "text.txt");
      if (measured.tagTree) {
        await writeFileAtomic(join(runDir, dir, "tags.txt"), measured.tagTree);
        facts.files.tagTree = join(dir, "tags.txt");
      }
      for (let page = 1; page <= Math.min(PREVIEW_PAGES, facts.pages ?? 0); page++) {
        const picture = await renderPage(file, page, join(runDir, dir, `page-${page}.png`), bounds);
        if (picture) facts.files.pageImages.push(join(dir, `page-${page}.png`));
      }
      // Another attempt can read more where time or space ran out: these facts are not kept for the next sweep.
      if (bounds.ranOut.has("time") || bounds.ranOut.has("space")) facts.readAgain = true;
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
    if (error instanceof BeyondLimit) facts.limit = "size";
    else if (error instanceof MissingProgram) facts.limit = "tools";
    facts.reasonNl = ((error as Error).message ?? String(error)).split("\n")[0]!.slice(0, 300);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
  return facts;
}

/** What a document was measured from: the address, the file as it arrived and what the server said identifies it, and the programs that read it. */
export interface DocumentStamp {
  key: string;
  url: string;
  sha256: string | null;
  etag: string | null;
  lastModified: string | null;
}

/** What a measurement of a document depends on apart from the file itself: the document in the sample, the version of the reading and the programs. */
export const documentKey = (document: SampleDocument, tools: unknown): string => sha256(canonicalJson({ version: DOCUMENTS_STAMP_VERSION, url: document.url, kind: document.kind, label: document.label, slug: document.slug, tools }));

/** An earlier measurement of a document that a new one may keep: its stamp and facts, when the file was read or was of a kind that is not read. */
async function earlierMeasurement(runDir: string, document: SampleDocument, key: string): Promise<{ stamp: DocumentStamp; facts: DocumentFacts } | null> {
  const dir = join(runDir, documentDir(document));
  const stamp = await readStamp<DocumentStamp>(join(dir, DOCUMENT_STAMP));
  if (!stamp || stamp.key !== key) return null;
  const facts = await readStamp<DocumentFacts>(join(dir, DOCUMENT_FILES.facts.file));
  if (!facts || (facts.status !== "read" && facts.status !== "notRead")) return null;
  // The original has to be there, and every file the facts point at.
  const fetchedAs: SampleDocument = document.kind === "other" ? { ...document, kind: documentKind(document.url) ?? "other" } : document;
  const files = [originalPath(fetchedAs), facts.files.text, facts.files.tagTree, ...facts.files.pageImages].filter((path): path is string => path !== null);
  if (!files.every((path) => existsSync(join(runDir, path)))) return null;
  return { stamp, facts };
}

async function fetchAndMeasure(runDir: string, found: SampleDocument, scope: Scope, guard: Guard, earlier: { stamp: DocumentStamp; facts: DocumentFacts } | null = null): Promise<{ facts: DocumentFacts; stamp: Omit<DocumentStamp, "key"> | null; kept: boolean }> {
  // The guard at the start of the command saw an unsealed run; the seal may have appeared since.
  refuseUnderSeal(join(runDir, documentDir(found)));
  // A run from before a kind was known, such as an agenda item (ics) that the inventory called "other", is read as what its extension says.
  const document: SampleDocument = found.kind === "other" ? { ...found, kind: documentKind(found.url) ?? "other" } : found;
  const reason = NOT_READ_REASON_NL[document.kind];
  // A file of a kind nobody could place is fetched and looked at: by its content it may be a known format or plain text after all.
  const unfetched = (facts: DocumentFacts) => ({ facts, stamp: null, kept: false });
  if (!READ_KINDS.includes(document.kind) && document.kind !== "other") return unfetched(emptyFacts(document.label, document.url, document.kind, "notRead", reason ?? "deze soort wordt niet ingelezen"));
  await mkdir(join(runDir, documentDir(document)), { recursive: true });
  const room = roomFor(runDir, document.url);
  if (document.bytes !== null && document.bytes > room.bytes) return unfetched({ ...emptyFacts(document.label, document.url, document.kind, "failed", room.limit === "size" ? room.reasonNl.replace("is groter", `is met ${Math.ceil(document.bytes / MB)} MB groter`) : room.reasonNl), limit: room.limit });
  const file = join(runDir, originalPath(document));
  // A pause is waited out first; an origin that refused the evaluation is not asked.
  const blockade = runBlockade()?.blockade;
  await blockade?.pauseInSweep(document.url);
  // A document measured before is asked for on condition: a server that knows it did not change sends nothing.
  const validators = earlier && (earlier.stamp.etag || earlier.stamp.lastModified) ? { etag: earlier.stamp.etag, lastModified: earlier.stamp.lastModified } : undefined;
  const fetched = await guardedDownload(scope, guard, document.url, file, { resourceType: "document", maxBytes: room.bytes + 1, timeoutMs: downloadMs(document.bytes), blockade, ...(validators ? { ifUnchanged: validators } : {}) });
  if (!fetched.ok && fetched.notModified && earlier && fetched.notModified.url === earlier.stamp.url) return { facts: earlier.facts, stamp: earlier.stamp, kept: true };
  // A 304 for another address than before says nothing about the file: ask again without condition.
  if (!fetched.ok && fetched.notModified) return fetchAndMeasure(runDir, found, scope, guard, null);
  // The site went down: the command waits for it, and this document is not written down as one that is gone (#978).
  if (!fetched.ok) throwIfSiteUnavailable();
  if (!fetched.ok) return unfetched(emptyFacts(document.label, document.url, document.kind, "failed", `niet op te halen: ${fetched.reason}`));
  if (fetched.truncated) {
    await rm(file, { force: true });
    return unfetched({ ...emptyFacts(document.label, document.url, document.kind, "failed", fetched.truncated === "size" ? room.reasonNl : `het ophalen duurde langer dan de ${Math.ceil(downloadMs(document.bytes) / 60_000)} minuten die loep wacht`), limit: fetched.truncated === "size" ? room.limit : "time" });
  }
  const stamp = { url: fetched.url, sha256: await sha256File(file), etag: fetched.etag ?? null, lastModified: fetched.lastModified ?? null };
  // The same file at the same address as before: what was read from it stands.
  if (earlier && earlier.stamp.url === stamp.url && earlier.stamp.sha256 === stamp.sha256) return { facts: earlier.facts, stamp, kept: true };
  if (document.kind !== "other") return { facts: await measureDocument(runDir, document, file, fetched.bytes, fetched.contentType), stamp, kept: false };
  const byContent = kindOfContent((await startOf(file, SNIFF_BYTES + 1)).bytes, charsetOf(fetched.contentType));
  if (!byContent || !READ_KINDS.includes(byContent)) return { facts: { ...emptyFacts(document.label, document.url, document.kind, "notRead", byContent ? (NOT_READ_REASON_NL[byContent] ?? "deze soort wordt niet ingelezen") : BINARY_REASON_NL), bytes: fetched.bytes }, stamp, kept: false };
  return { facts: await measureDocument(runDir, { ...document, kind: byContent }, file, fetched.bytes, fetched.contentType), stamp, kept: false };
}

export interface DocumentsResult {
  documents: number;
  read: number;
  notRead: number;
  failed: number;
  /** How many of `failed` ran into a limit of loep, on size, time or disk, or miss a program that reads them. Absent when none did. */
  limited?: number;
  /** How many of `read` were read for a part. Absent when none was. */
  partial?: number;
  /** How many documents were not measured again: the same file as before at the same address, or a 304 from the server. Absent when none was. */
  kept?: number;
  /** The audio and video files of the run, each listened to once (`listenToRunMedia`); absent when the run has none. */
  media?: { files: number; listened: number; notRead: number; notExamined: number };
}

const DOCUMENT_TOOLS: { implementation: string; command: string; args: string[]; licence: string }[] = [
  { implementation: "poppler", command: "pdfinfo", args: ["-v"], licence: "GPL-2.0-or-later" },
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
export async function documents(runDir: string, options: { fresh?: Fresh } = {}): Promise<DocumentsResult> {
  const startedAt = stepStart();
  const sample = await readJson<Sample>(join(runDir, "sample.json"));
  const chosen = sample.documents ?? [];
  const result: DocumentsResult = { documents: chosen.length, read: 0, notRead: 0, failed: 0 };
  const tools = chosen.length > 0 ? await documentTools() : [];
  if (chosen.length > 0) {
    const scope = await scopeForRun(runDir, { strict: true });
    const guard: Guard = { blocked: [], outsideScopeLoaded: {} };
    for (const [index, document] of chosen.entries()) {
      if (index > 0) await new Promise((resolve) => setTimeout(resolve, POLITE_MS));
      const key = documentKey(document, tools);
      const earlier = !standsUnder(join(runDir, documentDir(document), DOCUMENT_STAMP), options.fresh) ? null : await earlierMeasurement(runDir, document, key);
      const { facts, stamp, kept } = await fetchAndMeasure(runDir, document, scope, guard, earlier);
      const dir = join(runDir, documentDir(document));
      await writeEvidence(dir, DOCUMENT_FILES, "facts", facts);
      // Only a file that was read, or of a kind that is not read, is worth keeping: a failure is tried again.
      if (stamp && !facts.readAgain && (facts.status === "read" || facts.status === "notRead")) await writeJson(join(dir, DOCUMENT_STAMP), { key, ...stamp } satisfies DocumentStamp);
      else await rm(join(dir, DOCUMENT_STAMP), { force: true });
      if (kept) result.kept = (result.kept ?? 0) + 1;
      result[facts.status === "read" ? "read" : facts.status === "notRead" ? "notRead" : "failed"]++;
      if (facts.limit) result.limited = (result.limited ?? 0) + 1;
      if (facts.partialNl) result.partial = (result.partial ?? 0) + 1;
      process.stderr.write(`documents ${document.label} ${facts.status}${facts.partialNl ? ` voor een deel (${facts.partialNl.join(" ")})` : ""}${facts.reasonNl ? ` (${facts.reasonNl})` : ""}${kept ? " (niet veranderd, overgenomen)" : ""} ${document.url}\n`);
    }
    if (guard.blocked.length > 0) await writeEvidence(runDir, RUN_FILES, "documentsBlocked", guard.blocked);
  }
  const listened = await withSpacing(sweepAtOnce(runDir), () => listenToRunMedia(runDir, { fresh: options.fresh, say: (line) => process.stderr.write(`${line}\n`) }));
  if (listened.files.length > 0) result.media = { files: listened.files.length, listened: listened.files.filter((row) => row.status === "listened").length, notRead: listened.files.filter((row) => row.status === "notRead").length, notExamined: listened.files.filter((row) => row.status === "notExamined").length };
  // Which programs measured, with their versions: a report must be able to say what ran.
  await writeManifest(runDir, { command: "documents", startedAt, ...result, ...(chosen.length > 0 ? { tools } : {}) });
  return result;
}
