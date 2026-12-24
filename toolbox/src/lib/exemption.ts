import { existsSync } from "node:fs";
import { join } from "node:path";
import { readJsonSync } from "./canonical.ts";
import { exemptByDate, EXEMPTION_DATE_NL, type NeededDocument, type SampleDocument } from "./documents.ts";
import type { Finding, Verdict } from "./verdict.ts";

/*
 * An office file from before 23 September 2018 is exempt, unless it is needed for a running
 * process (#964). Judges examine it like any other document, since only the owner knows whether it
 * is needed. What this file decides is what a finding on it does: it is kept and shown, and it does
 * not count. A verdict that fails on nothing else never looked for a pass, so it gives no outcome:
 * the finishing round judges the rest.
 */

/** Where the run keeps which old documents are needed for a running process, next to the other answers of a person. */
export const NEEDED_DOCUMENTS_FILE = join("antwoorden", "documenten.json");

export const DOCUMENT_CHOICES = ["needed", "exempt"] as const;
export type DocumentChoice = (typeof DOCUMENT_CHOICES)[number];

export interface StoredDocumentAnswer extends NeededDocument {
  label: string;
  /** What the answer belongs to: the label is only its place in the sample. */
  url: string;
  outcome: DocumentChoice;
  name: string;
  confirmationNl?: string;
  summaryNl?: string;
}

export function storedDocuments(runDir: string): StoredDocumentAnswer[] {
  const path = join(runDir, NEEDED_DOCUMENTS_FILE);
  return existsSync(path) ? (readJsonSync<{ answers?: StoredDocumentAnswer[] }>(path).answers ?? []) : [];
}

/** The old documents a person said are needed for a running process, by address and without the names: what an evaluation may carry. */
export function neededDocuments(runDir: string): Map<string, NeededDocument> {
  const needed = storedDocuments(runDir).filter((entry) => entry.outcome === "needed");
  return new Map(needed.map(({ url, didNl, role, answeredAt, recordedVia }) => [url, { didNl, role, answeredAt, ...(recordedVia ? { recordedVia } : {}) }]));
}

/** The documents under the exemption: their label with their date. */
export type ExemptDocuments = ReadonlyMap<string, string>;

/** The documents of the sample of a run that are under the exemption now. */
export function exemptDocumentsOf(runDir: string): ExemptDocuments {
  const path = join(runDir, "sample.json");
  const sample = existsSync(path) ? (readJsonSync<{ documents?: SampleDocument[] }>(path).documents ?? []) : [];
  const needed = neededDocuments(runDir);
  return new Map(sample.filter((document) => exemptByDate(document) && !needed.has(document.url)).map((document) => [document.label, document.lastModified!]));
}

/** Every label that `pagesAffected` names, a range ("D01 t/m D05") written out. */
function namedLabels(text: string): string[] {
  const ranges = [...text.matchAll(/\b([PD])(\d+)\s*(?:t\/m|tot en met|-|–)\s*\1(\d+)\b/g)].flatMap(([, kind, from, to]) =>
    Array.from({ length: Math.max(0, Number(to) - Number(from) + 1) }, (_item, index) => `${kind}${String(Number(from) + index).padStart(from!.length, "0")}`),
  );
  return [...ranges, ...(text.match(/\b[PD]\d+\b/g) ?? [])];
}

/** Words that say a finding holds beyond the places it lists: "alle 12 pdf-bestanden", "op elke pagina van de site". */
const BEYOND = /\bsite\b|\b(alle|elke?|iedere?|andere|overige)\b[^.;,]*\b(documenten|document|bestanden|bestand|pdf'?s?|pdf-\w+)\b/i;

type Placed = Pick<Finding, "locations" | "pagesAffected">;

/** Whether a finding lies on documents under the exemption and nowhere else. Anything else it names, in its places or in `pagesAffected`, makes it count. */
export function onlyOnExempt(finding: Placed, exempt: ExemptDocuments | undefined): boolean {
  if (!exempt || exempt.size === 0 || finding.locations.length === 0 || BEYOND.test(finding.pagesAffected)) return false;
  return [...finding.locations.map((location) => location.page), ...namedLabels(finding.pagesAffected)].every((label) => exempt.has(label));
}

/** Whether a verdict fails on nothing but documents under the exemption. */
export const failsOnlyOnExempt = (verdict: Verdict | null | undefined, exempt: ExemptDocuments | undefined): boolean =>
  verdict?.outcome === "failed" && verdict.findings.length > 0 && verdict.findings.every((finding) => onlyOnExempt(finding, exempt));

const REST_OPEN = "of de rest van de site voldoet, is niet nagegaan";

/** The open points of such a verdict: its own, and that nobody judged the rest. A verifier who confirms a failure does not look for a pass. */
export function pointsWithoutExempt(verdict: Verdict): string[] {
  const labels = [...new Set(verdict.findings.flatMap((finding) => finding.locations.map((location) => location.page)))].sort().join(", ");
  return [...(verdict.missingNl ?? []), `veegronde mist: het oordeel rust alleen op ${labels}, van voor ${EXEMPTION_DATE_NL}; dat valt onder de wettelijke uitzondering en telt niet mee, en ${REST_OPEN}. Beoordeel het criterium zonder ${labels}; wat daar mis is, staat al vast en is hier geen bevinding.`];
}

/** Whether a finishing round was asked to judge what is left without the exempt documents. */
export const asksForTheRest = (points: readonly string[]): boolean => points.some((point) => point.includes(REST_OPEN));
