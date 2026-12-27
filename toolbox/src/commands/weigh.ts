import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { canonicalJson, readJson, sha256, sha256File, writeFileAtomic, writeJson } from "../lib/canonical.ts";
import { withWithdrawn } from "../lib/adjustment.ts";
import type { Evaluation } from "../lib/evaluation.ts";
import { GROUPS } from "../lib/groups.ts";
import { stepStart, writeManifest } from "../lib/manifest.ts";
import { readTemplate } from "../lib/templates.ts";
import { applyWeighing, clearWeighing, type StaleReason, TASK_WORDS_MAX, TASKS_MAX, TASKS_MIN, TEXT_WORDS_MAX, validateWeighing, weighingInput, WORDS_MAX, WORDS_MIN, type WeighingProposal } from "../lib/weighing.ts";
import { makeWorkDir } from "../lib/workdir.ts";
import { readEvaluation, signatureIsCurrent, writeEvaluation } from "./sign.ts";
import { cliCall } from "../lib/commands.ts";

const TASK = join("tasks", "weeg", "taak.md");
const INPUT = join("tasks", "weeg", "invoer.json");
const PROPOSAL = join("verdicts", "weging.json");
const STAMP = join("verdicts", "weging.stamp.json");
/**
 * Where the agent may write the weighing in parts (#895). Forty-five findings with their sentences do not fit
 * in one answer of every model: the turn ends on its length and the file never comes. check-weigh puts the
 * parts together into PROPOSAL, in the order of their names.
 */
const PARTS = join("verdicts", "weging");
/** What check-weigh last saw of the parts and last put together from them; see PartsRecord. */
const PARTS_STAMP = join("verdicts", "weging.delen.json");

/**
 * The provenance of a PROPOSAL put together from parts. `proposalSha256` is the PROPOSAL the last merge wrote:
 * one with another hash the agent wrote itself. `partsSha256` is the parts as check-weigh last saw them: parts
 * that did not change since are left over and never replace a whole answer, parts that did are newer work.
 * `parts` says where each entry of the PROPOSAL came from, so a fault is named in the part that holds it.
 */
interface PartsRecord {
  proposalSha256?: string;
  partsSha256: string;
  parts: { name: string; tasks: number; findings: number; together: number }[];
}

/** The parts in the order check-weigh puts them together, with their text and one hash over names and text. */
async function readParts(runDir: string): Promise<{ names: string[]; texts: string[]; sha256: string }> {
  const dir = join(runDir, PARTS);
  const names = existsSync(dir) ? (await readdir(dir)).filter((name) => name.endsWith(".json")).sort((a, b) => a.localeCompare(b, "en", { numeric: true })) : [];
  const texts = await Promise.all(names.map((name) => readFile(join(dir, name), "utf8")));
  return { names, texts, sha256: sha256(canonicalJson(names.map((name, index) => [name, texts[index]]))) };
}

async function readPartsRecord(runDir: string): Promise<PartsRecord | undefined> {
  return existsSync(join(runDir, PARTS_STAMP)) ? await readJson<PartsRecord>(join(runDir, PARTS_STAMP)) : undefined;
}

/**
 * Remove the parts of a weighing that no longer counts, when they are exactly the parts that check-weigh last
 * saw. Their content is in PROPOSAL, which stays. Without this, a weighing again after "merge" with fewer
 * findings, and so fewer parts, would put the last parts of the earlier attempt behind the new ones. Parts that
 * changed since are work of a new attempt and stay.
 */
async function clearStaleParts(runDir: string): Promise<void> {
  const record = await readPartsRecord(runDir);
  if (!record) return;
  const parts = await readParts(runDir);
  if (parts.names.length > 0 && parts.sha256 !== record.partsSha256) return;
  for (const name of parts.names) await rm(join(runDir, PARTS, name));
  await rm(join(runDir, PARTS_STAMP));
}
/** The work folder of the agent that weighs the findings. */
const WEIGH_WORK = "weeg";

/** Proof of what a weighing was validated against; one that no longer matches is not applied. */
interface WeighStamp {
  inputSha256: string;
  promptSha256: string;
  proposalSha256: string;
  stampedAt: string;
}

export interface WeighResult {
  findings: number;
  /** "stale": there is a weighing, but it is not applied; `reason` says why. */
  weighing: "not-run" | "stale" | "applied";
  reason?: StaleReason;
  raised: number;
  lowered: number;
  same: number;
  noEffect: number;
  unsure: number;
  task: string;
}

/** What a command says about the weighing after it ran, in one line. */
export function weighingLineNl(result: WeighResult): string {
  if (result.weighing === "applied") return `weging toegepast: ${result.raised} bevindingen zwaarder dan de beoordelaars gaven, ${result.lowered} lichter, ${result.same} gelijk; ${result.noEffect} zonder gevolg voor een groep, ${result.unsure} waar de keuze afhangt van een feit dat de bevinding niet geeft`;
  if (result.weighing === "stale") return `${STALE_NL[result.reason ?? "findings"]} Ze is niet toegepast: de ernst is die van de beoordelaars. ${result.reason === "unchecked" ? "Draai check-weigh" : `Weeg opnieuw; de opdracht staat in ${result.task}`}`;
  return `weging niet uitgevoerd: de ernst is die van de beoordelaars; de opdracht staat in ${result.task}`;
}

/** Why a weighing that is there is not applied, as a command says it. */
const STALE_NL: Record<StaleReason, string> = {
  unchecked: "Er staat een weging die check-weigh niet heeft goedgekeurd, of die daarna is gewijzigd.",
  findings: "De weging is gemaakt voor andere bevindingen dan deze.",
  task: "De weging is gemaakt met een andere versie van de opdracht.",
};

function template(): string {
  return readTemplate("weeg");
}

/** The CLI as the task names it: `node`, then the path of any installation up to its `src/cli.ts`. */
const CLI_IN_TASK = /node [^\n`]*?[\\/]src[\\/]cli\.ts/g;

/**
 * The hash of the task as the agent got it, without the paths of this run and of the installation.
 * A run that was moved or copied, and a task written by a toolbox installed somewhere else (another
 * version, or the plugin in another folder), have the same task. Every CLI path counts, not only
 * the one of the installation that hashes: check-weigh hashes the task on disk, which an earlier
 * installation may have written.
 */
async function taskSha256(runDir: string): Promise<string> {
  const text = await readFile(join(runDir, TASK), "utf8");
  return sha256(text.split(resolve(runDir)).join("<run>").replace(CLI_IN_TASK, "node <cli>"));
}

async function currentStamp(runDir: string, inputSha256: string): Promise<Omit<WeighStamp, "stampedAt"> | null> {
  if (!existsSync(join(runDir, PROPOSAL)) || !existsSync(join(runDir, TASK))) return null;
  return { inputSha256, promptSha256: await taskSha256(runDir), proposalSha256: await sha256File(join(runDir, PROPOSAL)) };
}

/** Whether the weighing in the run counts, and when it does not, why: the three causes ask for something else. */
async function standing(runDir: string, inputSha256: string): Promise<"none" | "current" | StaleReason> {
  if (!existsSync(join(runDir, PROPOSAL))) return "none";
  if (!existsSync(join(runDir, STAMP))) return "unchecked";
  const stamp = await readJson<WeighStamp>(join(runDir, STAMP));
  if (stamp.proposalSha256 !== (await sha256File(join(runDir, PROPOSAL)))) return "unchecked";
  if (stamp.inputSha256 !== inputSha256) return "findings";
  return stamp.promptSha256 === (await taskSha256(runDir)) ? "current" : "task";
}

/** Write the input and the fixed prompt of the step. Nothing here decides anything. */
async function writeTask(runDir: string, evaluation: Evaluation): Promise<string> {
  const absoluteRun = resolve(runDir);
  const cli = resolve(new URL("../cli.ts", import.meta.url).pathname);
  const inputSha256 = await writeJson(join(runDir, INPUT), weighingInput(evaluation));
  const values: Record<string, string> = {
    site: evaluation.site.name,
    input: join(absoluteRun, INPUT),
    output: join(absoluteRun, PROPOSAL),
    parts: join(absoluteRun, PARTS),
    check: cliCall(cli, "check-weigh", "--run", absoluteRun),
    findings: String(evaluation.criteria.reduce((total, criterion) => total + criterion.findings.length, 0)),
    groups: GROUPS.map((group) => `- **${group.id}**: ${group.labelNl}. ${group.howNl}`).join("\n"),
    tasksMin: String(TASKS_MIN),
    tasksMax: String(TASKS_MAX),
    taskWords: String(TASK_WORDS_MAX),
    wordsMin: String(WORDS_MIN),
    wordsMax: String(WORDS_MAX),
    textMax: String(TEXT_WORDS_MAX),
    workDir: await makeWorkDir(runDir, WEIGH_WORK),
    workName: WEIGH_WORK,
  };
  const text = template().replace(/\{\{(\w+)\}\}/g, (_match, key: string) => {
    if (!(key in values)) throw new Error(`template placeholder {{${key}}} has no value`);
    return values[key]!;
  });
  await writeFileAtomic(join(runDir, TASK), text);
  // The agent writes its answer here; the directory has to exist before it does.
  await mkdir(join(runDir, PARTS), { recursive: true });
  return inputSha256;
}

/**
 * Weigh the findings of an evaluation. The task is always written. A weighing counts only when
 * it was validated against exactly these findings and this prompt; without one every finding
 * keeps the severity its judge gave, and the evaluation says so.
 */
export async function weighInto(runDir: string, evaluation: Evaluation): Promise<WeighResult> {
  clearWeighing(evaluation);
  const findings = evaluation.criteria.reduce((total, criterion) => total + criterion.findings.length, 0);
  const none = { findings, weighing: "not-run" as const, raised: 0, lowered: 0, same: 0, noEffect: 0, unsure: 0, task: join(runDir, TASK) };
  // Nothing to weigh: no task, so nobody starts an agent for an empty list.
  if (findings === 0) return none;
  // Weighed with every finding the agents gave: a finding a person withdrew leaves the weighing of the others as it was (#339).
  const inputSha256 = await writeTask(runDir, withWithdrawn(evaluation));
  const state = await standing(runDir, inputSha256);
  if (state === "findings" || state === "task") await clearStaleParts(runDir);
  if (state === "none") return none;
  if (state !== "current") {
    // A weighing that does not count is not applied, and the evaluation says that it is there and why.
    evaluation.weighing = { status: "stale", reason: state };
    return { ...none, weighing: "stale", reason: state };
  }
  const proposal = await readJson<WeighingProposal>(join(runDir, PROPOSAL));
  const counts = applyWeighing(evaluation, proposal);
  // Findings that stop a group together no longer do once one of them is withdrawn: nobody weighed the others without it.
  const counting = new Set(evaluation.criteria.flatMap((criterion) => criterion.findings).map((finding) => finding.id));
  evaluation.weighing = { status: "applied", templateSha256: sha256(template()), proposalSha256: await sha256File(join(runDir, PROPOSAL)), tasks: proposal.tasks.map((task) => ({ id: task.id, nameNl: task.nameNl.trim() })), together: (proposal.together ?? []).filter((entry) => entry.findings.every((id) => counting.has(id))).map((entry) => ({ task: entry.task, group: entry.group, findings: [...entry.findings], stopsNl: entry.stopsNl.trim() })), ...counts };
  return { ...none, weighing: "applied", ...counts };
}

/** Run the step on an evaluation that exists already, after the weighing was validated. */
export async function weigh(runDir: string): Promise<WeighResult> {
  const startedAt = stepStart();
  const path = join(runDir, "evaluation.json");
  const evaluation = await readEvaluation(path);
  // The severities are part of what is signed; changing them would quietly turn the report back into a concept.
  if (signatureIsCurrent(evaluation)) throw new Error("the evaluation is signed; weighing its findings again would change what was signed");
  // The step reads the findings under their defect; an evaluation from before the grouping gets its defects from "evaluate".
  if (!evaluation.defects) throw new Error('the evaluation has no defects yet; run "evaluate" on this run first');
  const result = await weighInto(runDir, evaluation);
  // A weighing changes the report; the summary for the leadership counts again only when the report is the same.
  const { summaryInto, summaryLineNl } = await import("./summarize.ts");
  const summarized = await summaryInto(runDir, evaluation);
  if (summarized.summary === "stale") process.stderr.write(`${summaryLineNl(summarized)}\n`);
  await writeEvaluation(path, evaluation);
  await writeManifest(runDir, { command: "weigh", startedAt, findings: result.findings, weighing: result.weighing });
  return result;
}

/** The keys a part may hold: the same lists as the whole weighing, each one optional. */
const PART_KEYS = ["tasks", "findings", "together"] as const;

/**
 * Put the parts of a weighing together into PROPOSAL. PROPOSAL is written when it is missing, when it is the
 * result of the last merge (the agent changed a part and checks again), or when the parts changed since
 * check-weigh last saw them: then they are newer than a PROPOSAL from an earlier attempt or version. A PROPOSAL
 * the agent wrote or changed by hand is not overwritten by parts that did not change since, so parts left over
 * from an earlier attempt never replace a whole answer. No timestamps of files decide. Returns the problems with
 * the parts.
 */
async function mergeParts(runDir: string): Promise<string[]> {
  const parts = await readParts(runDir);
  if (parts.names.length === 0) return [];
  const record = await readPartsRecord(runDir);
  if (existsSync(join(runDir, PROPOSAL)) && record?.proposalSha256 !== (await sha256File(join(runDir, PROPOSAL))) && record?.partsSha256 === parts.sha256) return [];
  const problems: string[] = [];
  const whole: Record<(typeof PART_KEYS)[number], unknown[]> = { tasks: [], findings: [], together: [] };
  const origin: PartsRecord["parts"] = [];
  const partOf = new Map<string, string>();
  for (const [index, name] of parts.names.entries()) {
    const path = join(PARTS, name);
    let part: unknown;
    try {
      part = JSON.parse(parts.texts[index]!);
    } catch (error) {
      problems.push(`cannot read ${path}: ${(error as Error).message}`);
      continue;
    }
    if (part === null || typeof part !== "object" || Array.isArray(part)) {
      problems.push(`${path} is not a JSON object with "tasks", "findings" or "together"`);
      continue;
    }
    const counts = { name, tasks: 0, findings: 0, together: 0 };
    for (const [key, value] of Object.entries(part)) {
      if (!(PART_KEYS as readonly string[]).includes(key)) problems.push(`${path} has "${key}"; a part holds only "tasks", "findings" and "together"`);
      else if (!Array.isArray(value)) problems.push(`${path}: "${key}" is not a list`);
      else {
        whole[key as (typeof PART_KEYS)[number]].push(...value);
        counts[key as (typeof PART_KEYS)[number]] = value.length;
      }
    }
    // A finding in two parts: say which two, which "findings[37]" of the whole would not.
    for (const entry of Array.isArray((part as { findings?: unknown }).findings) ? (part as { findings: unknown[] }).findings : []) {
      const id = entry !== null && typeof entry === "object" ? (entry as { finding?: unknown }).finding : undefined;
      if (typeof id !== "string") continue;
      const first = partOf.get(id);
      if (first !== undefined && first !== path) problems.push(`${path}: "${id}" is also in ${first}; a finding is weighed once, in one part`);
      else partOf.set(id, path);
    }
    origin.push(counts);
  }
  if (problems.length > 0) {
    // Seen, not merged: parts that stay like this do not replace a whole answer the agent writes next.
    await writeJson(join(runDir, PARTS_STAMP), { ...(record?.proposalSha256 ? { proposalSha256: record.proposalSha256 } : {}), partsSha256: parts.sha256, parts: [] } satisfies PartsRecord);
    return problems;
  }
  const proposalSha256 = await writeJson(join(runDir, PROPOSAL), { tasks: whole.tasks, findings: whole.findings, ...(whole.together.length > 0 ? { together: whole.together } : {}) });
  await writeJson(join(runDir, PARTS_STAMP), { proposalSha256, partsSha256: parts.sha256, parts: origin } satisfies PartsRecord);
  return [];
}

/** Name the part a problem of a merged PROPOSAL stands in: "findings[37]" becomes "verdicts/weging/deel-04.json findings[7]". */
function inParts(problems: string[], record: PartsRecord): string[] {
  return problems.map((problem) =>
    problem.replace(/^(tasks|findings|together)\[(\d+)\]/, (match, key: (typeof PART_KEYS)[number], at: string) => {
      let index = Number(at);
      for (const part of record.parts) {
        if (index < part[key]) return `${join(PARTS, part.name)} ${key}[${index}]`;
        index -= part[key];
      }
      return match;
    }),
  );
}

/** Validate the weighing against the findings as they are now; one that passes is stamped. */
export async function checkWeigh(runDir: string): Promise<string[]> {
  const evaluation = withWithdrawn(await readJson<Evaluation>(join(runDir, "evaluation.json")));
  // The input never holds a severity, so an evaluation that was weighed before gives the same input.
  const input = weighingInput(evaluation);
  if (!existsSync(join(runDir, INPUT)) || canonicalJson(await readJson(join(runDir, INPUT))) !== canonicalJson(input)) return [`${INPUT} does not match the evaluation; run "weigh" first`];
  const partProblems = await mergeParts(runDir);
  if (partProblems.length > 0) return partProblems;
  let proposal: unknown;
  try {
    proposal = await readJson<unknown>(join(runDir, PROPOSAL));
  } catch (error) {
    return [`cannot read ${PROPOSAL}: ${(error as Error).message}`];
  }
  const problems = validateWeighing(proposal, evaluation);
  const record = await readPartsRecord(runDir);
  if (problems.length > 0 && record?.proposalSha256 === (await sha256File(join(runDir, PROPOSAL)))) return inParts(problems, record);
  if (problems.length === 0) await writeJson(join(runDir, STAMP), { ...(await currentStamp(runDir, sha256(canonicalJson(input)))), stampedAt: new Date().toISOString() });
  return problems;
}
