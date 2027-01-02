/**
 * `summarize` and `check-summary`: the summary for the leadership at the top of the report. One
 * agent reads the report as text and writes a few paragraphs; a check holds them to the report;
 * only a summary that passed, for exactly this report and this task, is put into the evaluation.
 * The pattern is the one of the weighing (`weigh`, `check-weigh`).
 */
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename } from "node:fs/promises";
import { join, resolve } from "node:path";
import { canonicalJson, readJson, sha256, sha256File, writeFileAtomic, writeJson } from "../lib/canonical.ts";
import type { Evaluation } from "../lib/evaluation.ts";
import { clearSummary, cutSummary, readingSentences, SUMMARY_PARAGRAPHS_MAX, SUMMARY_PARAGRAPHS_MIN, SUMMARY_PARTS, SUMMARY_WORDS_MAX, summaryStatusOf, validateReading, validateSummary, type SummaryProposal, type SummaryReading, type SummaryStaleReason } from "../lib/executive-summary.ts";
import { stepStart, writeManifest } from "../lib/manifest.ts";
import { cleanModel } from "../lib/models.ts";
import { cliCall } from "../lib/commands.ts";
import { deriveReport, outcomeSentence, summarySourceText } from "../lib/report-markdown.ts";
import { readTemplate } from "../lib/templates.ts";
import { makeWorkDir } from "../lib/workdir.ts";
import { readEvaluation, signatureIsCurrent, writeEvaluation } from "./sign.ts";

const TASK = join("tasks", "samenvatting", "taak.md");
const SOURCE = join("tasks", "samenvatting", "rapport.md");
const PROPOSAL = join("verdicts", "samenvatting.json");
const STAMP = join("verdicts", "samenvatting.stamp.json");
const READ_TASK = join("tasks", "samenvatting", "lees.md");
const READING = join("verdicts", "samenvatting-lezing.json");
/** The parts the second reader gets, and its answers to them; see standingReading. */
const READ_PARTS = join("tasks", "samenvatting", "lezing");
const READ_ANSWERS = join("verdicts", "samenvatting-lezing");
/** How many sentences the second reader judges at a time. */
export const READING_PART_MAX = 3;
const WORK = "samenvatting";
const READ_WORK = "samenvatting-lezer";

/** Proof of what a summary was checked against; one that no longer matches is not in the report. */
interface SummaryStamp {
  sourceSha256: string;
  promptSha256: string;
  proposalSha256: string;
  stampedAt: string;
}

export interface SummarizeResult {
  /** "stale": there is a summary, but it is not in the report; `reason` says why. */
  summary: "not-run" | "stale" | "applied";
  reason?: SummaryStaleReason;
  /** The task of the writer. */
  task: string;
  /** The task of the second reader, once a summary passed the check. */
  readTask?: string;
  /** How many sentences the second reader did not find in the report. */
  refuted?: number;
  /** With "unread": how many sentences loep took out just now, so that one sentence does not cost the whole summary. */
  cut?: number;
  /** With "refuted": this was not the first text with such a sentence, and without it no summary is left. */
  hopeless?: boolean;
  /** With "unread": what is wrong with the reading that is there; absent when nothing is wrong with what is there. */
  readingProblems?: number;
  /** With "unread": how many parts of the reading are there, out of how many. */
  readingParts?: { done: number; of: number };
}

const STALE_NL: Record<SummaryStaleReason, string> = {
  unchecked: "Er staat een samenvatting die check-summary niet heeft goedgekeurd, of die daarna is gewijzigd.",
  report: "De samenvatting is geschreven voor een rapport dat sindsdien is veranderd.",
  task: "De samenvatting is geschreven met een andere versie van de opdracht.",
  unread: "De samenvatting doorstond check-summary. Nu legt een tweede lezer haar naast het rapport; een geldig oordeel over deze tekst is er nog niet.",
  refuted: "De tweede lezer vond in de samenvatting iets wat het rapport niet draagt.",
};

/** What a command says about the summary after it ran, in one line. */
export function summaryLineNl(result: SummarizeResult): string {
  if (result.summary === "applied") return "samenvatting voor de leiding toegepast: het rapport opent ermee";
  if (result.summary === "not-run") return `samenvatting voor de leiding niet geschreven: het rapport opent met de zin van loep; de opdracht staat in ${result.task}`;
  const reason = result.reason ?? "report";
  const cutNl = result.cut ? `Ook in de herstelde tekst stond iets wat het rapport niet draagt. loep heeft ${result.cut === 1 ? "die zin" : `die ${result.cut} zinnen`} eruit gehaald. ` : "";
  const next =
    reason === "unchecked" ? "Draai check-summary"
    : reason === "unread" && result.readingProblems ? `Het oordeel dat er ligt heeft ${result.readingProblems === 1 ? "1 probleem" : `${result.readingProblems} problemen`}; check-reading noemt ze. Laat de tweede lezer het herstellen met ${result.readTask}, en draai daarna summarize opnieuw`
    : reason === "unread" && result.readingParts && result.readingParts.done > 0 ? `Van de ${result.readingParts.of} delen van dat oordeel ${result.readingParts.done === 1 ? "is er 1" : `zijn er ${result.readingParts.done}`} klaar. Start een nieuwe agent, niet de schrijver, met ${result.readTask}: die gaat verder waar de vorige ophield. Draai daarna summarize opnieuw`
    : reason === "unread" ? `De opdracht voor die lezer is nu geschreven. Start een nieuwe agent, niet de schrijver, met ${result.readTask}. Die draait zelf check-reading. Draai daarna summarize opnieuw`
    : reason === "refuted" && result.hopeless ? `Ook in de herstelde tekst stond iets wat het rapport niet draagt, en zonder ${result.refuted === 1 ? "die zin" : `die ${result.refuted} zinnen`} blijft er geen samenvatting over die check-summary doorstaat. Laat haar weg: het rapport opent dan met de zin van loep`
    : reason === "refuted" ? `Het gaat om ${result.refuted === 1 ? "1 zin" : `${result.refuted} zinnen`}; wat de lezer vond staat in ${READING}. Laat de schrijver haar herstellen met ${result.task}, en draai daarna check-summary en summarize voor een nieuwe leesopdracht`
    : `Laat haar opnieuw schrijven; de opdracht staat in ${result.task}`;
  return `${cutNl}${STALE_NL[reason]} Ze staat niet in het rapport. ${next}`;
}

/** The CLI as the task names it: `node`, then the path of any installation up to its `src/cli.ts`. */
const CLI_IN_TASK = /node [^\n`]*?[\\/]src[\\/]cli\.ts/g;

/** The hash of the task as the agent got it, without the paths of this run and of the installation: a run that was moved has the same task. */
async function taskSha256(runDir: string): Promise<string> {
  const text = await readFile(join(runDir, TASK), "utf8");
  return sha256(text.split(resolve(runDir)).join("<run>").replace(CLI_IN_TASK, "node <cli>"));
}

/** The defects by which a group is stopped at a core task, as the report names them. */
const stoppingDefects = (evaluation: Evaluation): string[] => (deriveReport(evaluation).weighing?.stopped ?? []).flatMap((task) => task.causes.flatMap((cause) => cause.defects.map((defect) => defect.id)));

async function standing(runDir: string, sourceSha256: string): Promise<"none" | "current" | SummaryStaleReason> {
  if (!existsSync(join(runDir, PROPOSAL))) return "none";
  if (!existsSync(join(runDir, STAMP))) return "unchecked";
  // empty: a stamp that cannot be read is no stamp: the summary is optional, and no command may stop on it.
  const stamp = await readJson<SummaryStamp>(join(runDir, STAMP)).catch(() => null);
  if (!stamp || stamp.proposalSha256 !== (await sha256File(join(runDir, PROPOSAL)))) return "unchecked";
  if (stamp.sourceSha256 !== sourceSha256) return "report";
  return stamp.promptSha256 === (await taskSha256(runDir)) ? "current" : "task";
}

/** Write the report as the writer reads it, and the task. Nothing here decides anything. */
async function writeTask(runDir: string, evaluation: Evaluation): Promise<string> {
  const absoluteRun = resolve(runDir);
  const cli = resolve(new URL("../cli.ts", import.meta.url).pathname);
  const source = summarySourceText(evaluation);
  const sourceSha256 = sha256(source);
  await mkdir(join(runDir, "tasks", "samenvatting"), { recursive: true });
  await writeFileAtomic(join(runDir, SOURCE), source);
  const values: Record<string, string> = {
    site: evaluation.site.name,
    source: join(absoluteRun, SOURCE),
    reportSha256: sourceSha256,
    taskSha256: sha256(readTemplate("samenvat")),
    output: join(absoluteRun, PROPOSAL),
    check: cliCall(cli, "check-summary", "--run", absoluteRun),
    reading: join(absoluteRun, READING),
    wordsMax: String(SUMMARY_WORDS_MAX),
    paragraphsMin: String(SUMMARY_PARAGRAPHS_MIN),
    paragraphsMax: String(SUMMARY_PARAGRAPHS_MAX),
    parts: Object.entries(SUMMARY_PARTS).map(([id, meaning]) => `- \`${id}\`: ${meaning}`).join("\n"),
    workDir: await makeWorkDir(runDir, WORK),
  };
  const text = readTemplate("samenvat").replace(/\{\{(\w+)\}\}/g, (_match, key: string) => {
    if (!(key in values)) throw new Error(`template placeholder {{${key}}} has no value`);
    return values[key]!;
  });
  await writeFileAtomic(join(runDir, TASK), text);
  await mkdir(join(runDir, "verdicts"), { recursive: true });
  return sourceSha256;
}

/** Write the task of the second reader, for a summary that passed the check. The sentences are not in it: they come in parts. */
async function writeReadTask(runDir: string, evaluation: Evaluation, proposal: SummaryProposal): Promise<void> {
  const absoluteRun = resolve(runDir);
  const cli = resolve(new URL("../cli.ts", import.meta.url).pathname);
  // A verdict on an earlier text is not left where the next reader writes: it goes to the work folder of the writer, who needed it to repair.
  // empty: a reading that is still being written stays where it is
  const earlier = existsSync(join(runDir, READING)) ? await readJson<SummaryReading | null>(join(runDir, READING)).catch(() => null) : undefined;
  // Only a reading that names another text is moved; one a reader is still working on, or that another command moved just now, is left alone.
  if (typeof earlier?.proposalSha256 === "string" && earlier.proposalSha256 !== (await sha256File(join(runDir, PROPOSAL)))) await rename(join(runDir, READING), join(await makeWorkDir(runDir, WORK), `lezing-${new Date().toISOString().replace(/[:.]/g, "-")}.json`)).catch(() => undefined);
  const values: Record<string, string> = {
    site: evaluation.site.name,
    source: join(absoluteRun, SOURCE),
    sentenceCount: String(readingSentences(proposal).length),
    partMax: String(READING_PART_MAX),
    check: cliCall(cli, "check-reading", "--run", absoluteRun),
    // A work folder of its own for every text that is read: a reader must not find the verdict of an earlier reader there.
    workDir: await makeWorkDir(runDir, `${READ_WORK}-${(await sha256File(join(runDir, PROPOSAL))).slice(0, 8)}`),
  };
  const text = readTemplate("samenvat-lees").replace(/\{\{(\w+)\}\}/g, (_match, key: string) => {
    if (!(key in values)) throw new Error(`template placeholder {{${key}}} has no value`);
    return values[key]!;
  });
  await writeFileAtomic(join(runDir, READ_TASK), text);
}

/** What the second reader answered so far: `next` is the part that has no answer yet, null when every part has one. */
interface StandingReading {
  reading: SummaryReading;
  problems: string[];
  refuted: { n: number; sentence: string; noteNl: string }[];
  next: ReadingPart | null;
}

export interface ReadingPart {
  input: string;
  output: string;
  number: number;
  of: number;
}

/**
 * The second reader gets the sentences in parts of at most READING_PART_MAX, and the next part only once the answer to
 * the ones before it passes the check, as the agents that weigh do (`weigh.ts`). With all sentences at once a reader
 * thought until its answer was full and wrote nothing, twice in a row, and the summary was lost. What is not there yet
 * it cannot think about, and an agent that stops halfway leaves its parts for the next one.
 *
 * The folder carries the hash of the summary, the report and the task: a reading is of exactly those, and another text
 * starts in a folder of its own. Once every part passes, the answers together are READING.
 */
async function standingReading(runDir: string, proposal: SummaryProposal, source: string): Promise<StandingReading> {
  const sentences = readingSentences(proposal);
  const parts = Array.from({ length: Math.ceil(sentences.length / READING_PART_MAX) }, (_part, index) => sentences.slice(index * READING_PART_MAX, (index + 1) * READING_PART_MAX));
  const ids = { reportSha256: sha256(source), proposalSha256: await sha256File(join(runDir, PROPOSAL)), taskSha256: sha256(readTemplate("samenvat-lees")) };
  const folder = sha256(canonicalJson(ids)).slice(0, 12);
  const pathsOf = (index: number): { input: string; output: string } => {
    const name = `deel-${String(index + 1).padStart(2, "0")}.json`;
    return { input: join(READ_PARTS, folder, name), output: join(READ_ANSWERS, folder, name) };
  };
  await mkdir(join(runDir, READ_ANSWERS, folder), { recursive: true });
  const reading: SummaryReading = { ...ids, sentences: [] };
  const problems: string[] = [];
  let refuted: StandingReading["refuted"] = [];
  for (const [index, part] of parts.entries()) {
    const { input, output } = pathsOf(index);
    const first = index * READING_PART_MAX;
    if (!existsSync(join(runDir, output))) {
      await mkdir(join(runDir, READ_PARTS, folder), { recursive: true });
      await writeJson(join(runDir, input), { before: sentences.slice(0, first), sentences: part.map((sentence, offset) => ({ n: first + offset + 1, sentence })) });
      return { reading, problems, refuted, next: { input: resolve(runDir, input), output: resolve(runDir, output), number: index + 1, of: parts.length } };
    }
    let answer: SummaryReading | null;
    try {
      answer = await readJson<SummaryReading | null>(join(runDir, output));
    } catch (error) {
      return { reading, problems: [`${output} is niet te lezen: ${(error as Error).message}`], refuted, next: null };
    }
    if (!Array.isArray(answer?.sentences)) return { reading, problems: [`${output} heeft geen lijst "sentences"`], refuted, next: null };
    for (const entry of answer.sentences) if (!(entry?.n > first && entry.n <= first + part.length)) problems.push(`${output}: zin ${String(entry?.n)} hoort niet bij dit deel; dat heeft de zinnen ${first + 1} tot en met ${first + part.length}`);
    if (typeof answer.model === "string") reading.model = answer.model;
    reading.sentences.push(...answer.sentences);
    // Together with the parts before it: one place in the report carries at most two sentences of the whole summary.
    const held = validateReading(reading, sentences.slice(0, first + part.length), source);
    refuted = held.refuted;
    problems.push(...held.problems);
    if (problems.length > 0) return { reading, problems, refuted, next: null };
  }
  const text = canonicalJson(reading);
  // What says the same already is left as it is: the file is under the seal of the run.
  if (!existsSync(join(runDir, READING)) || (await readFile(join(runDir, READING), "utf8")) !== text) await writeFileAtomic(join(runDir, READING), text);
  return { reading, problems, refuted, next: null };
}

/**
 * Put the summary into an evaluation, when one stands that was checked against exactly this
 * report and this task. The task is always written, so whoever leads the run can start the writer.
 * Without a summary that counts the evaluation has none, and the report opens as loep writes it.
 */
export async function summaryInto(runDir: string, evaluation: Evaluation): Promise<SummarizeResult> {
  clearSummary(evaluation);
  const none = { summary: "not-run" as const, task: join(runDir, TASK) };
  const sourceSha256 = await writeTask(runDir, evaluation);
  const state = await standing(runDir, sourceSha256);
  if (state === "none") return none;
  if (state !== "current") {
    evaluation.executiveSummary = { status: "stale", reason: state };
    return { ...none, summary: "stale", reason: state };
  }
  // empty: a proposal that cannot be read counts as not checked
  const proposal = await readJson<SummaryProposal | null>(join(runDir, PROPOSAL)).catch(() => null);
  if (!proposal) {
    evaluation.executiveSummary = { status: "stale", reason: "unchecked" };
    return { ...none, summary: "stale", reason: "unchecked" };
  }
  // The stamp says a check passed once; the check of this version of loep is the one that counts, and it is cheap.
  if (proposal.reportSha256 !== sourceSha256) {
    evaluation.executiveSummary = { status: "stale", reason: "report" };
    return { ...none, summary: "stale", reason: "report" };
  }
  // Written under another version of the task: checking it again does not make it a text of this task.
  if (proposal.taskSha256 !== sha256(readTemplate("samenvat"))) {
    evaluation.executiveSummary = { status: "stale", reason: "task" };
    return { ...none, summary: "stale", reason: "task" };
  }
  if (validateSummary(proposal, evaluation, summarySourceText(evaluation), stoppingDefects(evaluation), ownGroups(evaluation)).length > 0) {
    evaluation.executiveSummary = { status: "stale", reason: "unchecked" };
    return { ...none, summary: "stale", reason: "unchecked" };
  }
  // A second reader holds every sentence to the report; the check above cannot see what a sentence means.
  await writeReadTask(runDir, evaluation, proposal);
  const readTask = join(runDir, READ_TASK);
  const read = await standingReading(runDir, proposal, summarySourceText(evaluation));
  if (read.next !== null || read.problems.length > 0) {
    evaluation.executiveSummary = { status: "stale", reason: "unread" };
    return { ...none, summary: "stale", reason: "unread", readTask, ...(read.problems.length > 0 ? { readingProblems: read.problems.length } : {}), ...(read.next ? { readingParts: { done: read.next.number - 1, of: read.next.of } } : {}) };
  }
  if (read.refuted.length > 0) {
    evaluation.executiveSummary = { status: "stale", reason: "refuted" };
    return { ...none, summary: "stale", reason: "refuted", readTask, refuted: read.refuted.length };
  }
  const model = cleanModel(proposal.model);
  const readerModel = cleanModel(read.reading.model);
  evaluation.executiveSummary = {
    status: "applied",
    paragraphs: proposal.paragraphs.map((paragraph) => paragraph.textNl.trim()),
    sources: proposal.paragraphs.map((paragraph) => paragraph.sources.filter((source): source is string => typeof source === "string")),
    ...(model ? { model } : {}),
    ...(readerModel ? { readerModel } : {}),
    templateSha256: sha256(readTemplate("samenvat")),
    proposalSha256: await sha256File(join(runDir, PROPOSAL)),
    readingSha256: await sha256File(join(runDir, READING)),
    ...(Array.isArray(proposal.cut) && proposal.cut.length > 0 ? { cut: proposal.cut.length } : {}),
  };
  return { ...none, summary: "applied" };
}

/** So many texts with a sentence the report does not carry, and loep takes such sentences out instead of asking for another text. */
const REFUTED_BEFORE_CUT = 2;

/** How many texts of this report a second reader found such a sentence in: the verdict that stands, and the earlier ones that were put aside. */
async function refutedTexts(runDir: string, sourceSha256: string): Promise<number> {
  const aside = await makeWorkDir(runDir, WORK);
  const paths = [join(runDir, READING), ...(await readdir(aside)).filter((name) => /^lezing-.*\.json$/.test(name)).map((name) => join(aside, name))];
  // empty: a file that cannot be read is no verdict
  const readings = await Promise.all(paths.map((path) => readJson<SummaryReading | null>(path).catch(() => null)));
  return new Set(readings.filter((reading) => reading?.reportSha256 === sourceSha256 && Array.isArray(reading.sentences) && reading.sentences.some((entry) => entry?.verdict === "niet-gedragen")).map((reading) => reading!.proposalSha256)).size;
}

/** What loep itself says about who is stopped at a core task; empty when nobody is. */
const ownGroups = (evaluation: Evaluation): string => deriveReport(evaluation).weighing?.stoppedGroupsNl ?? "";

/** What loep itself says about the outcome, for a summary that lost the sentence that said it. */
function ownOutcome(evaluation: Evaluation): string {
  const status = summaryStatusOf(evaluation, "2.2");
  const tally = evaluation.summary["2.2"];
  const whyNl = status !== "C" ? "" : tally.cantTell + tally.untested === 1 ? ", omdat er nog een criterium open staat" : ", omdat er nog criteria open staan";
  return [outcomeSentence(evaluation, false), ...(status === "geen" ? [] : [`Voor WCAG 2.2 is het status ${status}${whyNl}.`])].join(" ");
}

/** Put the summary without its refuted sentences in place of the one that stands, checked; the earlier text goes to the work folder of the writer. Returns how many sentences went, 0 when nothing is left that passes. */
async function cutRefuted(runDir: string, evaluation: Evaluation): Promise<number> {
  const source = summarySourceText(evaluation);
  const proposal = await readJson<SummaryProposal>(join(runDir, PROPOSAL));
  const read = await standingReading(runDir, proposal, source);
  if (read.next !== null || read.problems.length > 0 || read.refuted.length === 0) return 0;
  const cut = cutSummary(proposal, read.refuted, evaluation, source, stoppingDefects(evaluation), { outcome: ownOutcome(evaluation), stopped: deriveReport(evaluation).weighing?.headlineNl ?? "", groups: ownGroups(evaluation) });
  if (!cut) return 0;
  await rename(join(runDir, PROPOSAL), join(await makeWorkDir(runDir, WORK), `samenvatting-${new Date().toISOString().replace(/[:.]/g, "-")}.json`));
  await writeJson(join(runDir, PROPOSAL), cut);
  const problems = await checkSummary(runDir);
  if (problems.length > 0) throw new Error(`de ingekorte samenvatting doorstaat check-summary niet: ${problems.join("; ")}`);
  return read.refuted.length;
}

/** Run the step on an evaluation that exists already: write the task, and apply a summary that was checked. */
export async function summarize(runDir: string): Promise<SummarizeResult> {
  const startedAt = stepStart();
  const path = join(runDir, "evaluation.json");
  const evaluation = await readEvaluation(path);
  // The summary is part of the report that was signed; writing another would quietly turn it back into a concept.
  if (signatureIsCurrent(evaluation)) throw new Error("het rapport is afgetekend; een andere samenvatting zou veranderen wat is getekend");
  let result = await summaryInto(runDir, evaluation);
  // The writer gets one chance to repair. After that loep takes the sentence out itself, and a new reader reads what is left.
  if (result.reason === "refuted" && (await refutedTexts(runDir, sha256(summarySourceText(evaluation)))) >= REFUTED_BEFORE_CUT) {
    const cut = await cutRefuted(runDir, evaluation);
    result = cut ? { ...(await summaryInto(runDir, evaluation)), cut } : { ...result, hopeless: true };
  }
  await writeEvaluation(path, evaluation);
  await writeManifest(runDir, { command: "summarize", startedAt, summary: result.summary });
  return result;
}

/** Hold the summary to the report as it is now; one that passes is stamped. */
export async function checkSummary(runDir: string): Promise<string[]> {
  const evaluation = await readEvaluation(join(runDir, "evaluation.json"));
  const source = summarySourceText(evaluation);
  if (!existsSync(join(runDir, SOURCE)) || (await readFile(join(runDir, SOURCE), "utf8")) !== source) return [`${SOURCE} is niet het rapport van deze evaluatie; draai eerst summarize`];
  let proposal: unknown;
  try {
    proposal = await readJson<unknown>(join(runDir, PROPOSAL));
  } catch (error) {
    return [`${PROPOSAL} is niet te lezen: ${(error as Error).message}`];
  }
  // A summary written from another report is not held to this one: the numbers may fit by chance, the rest was never read against it.
  if ((proposal as SummaryProposal | null)?.taskSha256 !== sha256(readTemplate("samenvat"))) return [`de samenvatting is geschreven met een andere versie van de opdracht dan die van nu. Draai eerst summarize: dat schrijft ${TASK} opnieuw. Lees die opdracht, schrijf de samenvatting ernaar en neem taskSha256 eruit over`];
  if ((proposal as SummaryProposal | null)?.reportSha256 !== sha256(source)) return [`de samenvatting is geschreven voor een ander rapport dan dat van nu. Lees ${SOURCE} opnieuw, schrijf de samenvatting opnieuw en neem reportSha256 over uit ${TASK}`];
  const problems = validateSummary(proposal, evaluation, source, stoppingDefects(evaluation), ownGroups(evaluation));
  if (problems.length > 0) return problems;
  const stamp = { sourceSha256: sha256(source), promptSha256: await taskSha256(runDir), proposalSha256: await sha256File(join(runDir, PROPOSAL)) };
  // A stamp that says the same already is left as it is: the file is under the seal of the run.
  if (existsSync(join(runDir, STAMP))) {
    const standingStamp = await readJson<SummaryStamp>(join(runDir, STAMP));
    if (standingStamp.sourceSha256 === stamp.sourceSha256 && standingStamp.promptSha256 === stamp.promptSha256 && standingStamp.proposalSha256 === stamp.proposalSha256) return [];
  }
  if (signatureIsCurrent(evaluation)) return ["het rapport is afgetekend; een nieuwe controle zou veranderen wat is getekend"];
  await writeJson(join(runDir, STAMP), { ...stamp, stampedAt: new Date().toISOString() } satisfies SummaryStamp);
  return [];
}

/**
 * Hold the reading of the second reader to the summary and the report. `problems` are faults in the
 * reading itself; `refuted` are the sentences the reader did not find in the report, which is a
 * valid outcome: the summary then stays out of the report until it is repaired. `next` is the part
 * the reader judges now; when there is none and nothing is wrong, the reading is complete and recorded.
 */
export async function checkReading(runDir: string): Promise<{ problems: string[]; refuted: { n: number; sentence: string; noteNl: string }[]; next: ReadingPart | null }> {
  const evaluation = await readEvaluation(join(runDir, "evaluation.json"));
  const source = summarySourceText(evaluation);
  if (!existsSync(join(runDir, PROPOSAL))) return { problems: [`${PROPOSAL} ontbreekt; er is geen samenvatting om te lezen`], refuted: [], next: null };
  // empty: the problem below says that it is no summary that can be read
  const proposal = await readJson<SummaryProposal | null>(join(runDir, PROPOSAL)).catch(() => null);
  if (!Array.isArray(proposal?.paragraphs) || proposal.paragraphs.some((paragraph) => typeof paragraph?.textNl !== "string")) return { problems: [`${PROPOSAL} is geen samenvatting die te lezen is; draai eerst check-summary`], refuted: [], next: null };
  const read = await standingReading(runDir, proposal, source);
  return { problems: read.problems, refuted: read.refuted, next: read.next };
}
