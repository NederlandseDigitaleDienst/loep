import { existsSync, readdirSync } from "node:fs";
import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { canonicalJson, readJson, sha256, sha256File, writeFileAtomic, writeJson } from "../lib/canonical.ts";
import { withWithdrawn } from "../lib/adjustment.ts";
import type { Evaluation } from "../lib/evaluation.ts";
import { GROUPS } from "../lib/groups.ts";
import { stepStart, writeManifest } from "../lib/manifest.ts";
import { readTemplate } from "../lib/templates.ts";
import { coreTasksInput, coreTasksOf, ON_THE_WAY, PART_WORDS_MAX, PARTS_OF_STEP_MAX, resolveSteps, STEPS_MAX, TASK_WORDS_MAX, TASKS_MAX, TASKS_MIN, validateCoreTasks, type CoreTasks } from "../lib/core-tasks.ts";
import { readSiteModel } from "../lib/sitemodel.ts";
import { CASE_QUESTIONS, FIRST_QUESTION, FIXED_CASES } from "../lib/weighing-cases.ts";
import { applyWeighing, clearWeighing, onTheWaySoFar, partInput, PART_MAX, PARTS_PER_AGENT, type StaleReason, TEXT_WORDS_MAX, validateWeighing, weighingInput, weighingParts, WORDS_MAX, WORDS_MIN, type WeighingProposal } from "../lib/weighing.ts";
import { makeWorkDir } from "../lib/workdir.ts";
import { readEvaluation, signatureIsCurrent, writeEvaluation } from "./sign.ts";
import { cliCall } from "../lib/commands.ts";
import { AGENT_LOGS_DIR, logStamp } from "../harness/agent-log.ts";

const TASK_DIR = join("tasks", "weeg");
const TASK = join(TASK_DIR, "taak.md");
/** Which findings are in which part, and for which findings and which task text; see Division. */
const DIVISION = join(TASK_DIR, "verdeling.json");
/** The answer of the agent, one file per part; check-weigh puts them together into PROPOSAL. */
const PARTS = join("verdicts", "weging");
const PROPOSAL = join("verdicts", "weging.json");
const STAMP = join("verdicts", "weging.stamp.json");
/**
 * The core tasks of the site, as check-weigh recorded them. They stand outside the parts, because they outlive them:
 * other findings or another task text start the parts again, and the tasks a visitor comes for stay the same.
 */
const CORE_TASKS = join("verdicts", "kerntaken.json");
const CORE_NAME = "kerntaken.json";
/** What the agent gets to make them from, and where it writes them. */
const CORE_INPUT = join(TASK_DIR, CORE_NAME);
const CORE_ANSWER = join(PARTS, CORE_NAME);
/** What versions up to 0.50.0 wrote beside these. */
const OLDER = [join(TASK_DIR, "invoer.json"), join("verdicts", "weging.delen.json")];

/**
 * The agent gets the findings in parts of at most PART_MAX, and the next part only once the answer to the ones
 * before it passes. A model that has all findings in front of it thinks about all of them in one turn: with 56 to
 * 117 findings vlam-code-vast spent the 32,000 tokens of its answer on thinking nine times in a row and wrote
 * nothing, although the task told it to write its answer in parts. What is not there yet it cannot think about,
 * and an agent that stops halfway leaves its parts for the next one. After PARTS_PER_AGENT parts it has to stop,
 * because its conversation grows with every part. Asking was not enough: an agent went on for twelve parts. So the
 * next part is not there until a new agent has started.
 */
interface Division {
  inputSha256: string;
  /** Of the task without the paths of this run, as in the stamp. */
  promptSha256: string;
  /** Of the core tasks the parts were given with; absent as long as there are none. */
  coreTasksSha256?: string;
  /** Since when this task stands, so the agents that tried it can be counted. */
  since: string;
  /** Where the last agent had to stop: after how many parts, and how many agents had started by then. */
  handedOver?: { after: number; agents: number };
  /** Per part the ids of its findings. */
  parts: string[][];
}

/** "deel-01": the name of a part, for its input in TASK_DIR and its answer in PARTS. */
const partName = (index: number): string => `deel-${String(index + 1).padStart(2, "0")}.json`;
const inputPath = (index: number): string => join(TASK_DIR, partName(index));
const answerPath = (index: number): string => join(PARTS, partName(index));

const readDivision = async (runDir: string): Promise<Division | undefined> => (existsSync(join(runDir, DIVISION)) ? await readJson<Division>(join(runDir, DIVISION)) : undefined);

/** How many parts the agent has been given so far. */
function givenParts(runDir: string, division: Division): number {
  let given = 0;
  while (given < division.parts.length && existsSync(join(runDir, inputPath(given)))) given++;
  return given;
}

/**
 * Whether the part after `answered` waits for a new agent. The first time that is asked at such a point, it is
 * written down with the number of agents so far; the part is there once that number has grown. Without a log of
 * any agent nobody can see a new one start, and then the stop is only asked for, once.
 */
async function waitsForNewAgent(runDir: string, division: Division, answered: number): Promise<boolean> {
  if (answered === 0 || answered % PARTS_PER_AGENT !== 0) return false;
  const agents = agentsSince(runDir, division.since);
  if (division.handedOver?.after === answered) return agents > 0 && agents <= division.handedOver.agents;
  division.handedOver = { after: answered, agents };
  await writeJson(join(runDir, DIVISION), division);
  return true;
}

/** The last part also gets what the parts before it leave on the way to each task: `before` is their weighing. */
function givePart(runDir: string, evaluation: Evaluation, core: CoreTasks, index: number, before?: WeighingProposal): Promise<string> {
  const last = index === weighingParts(evaluation).length - 1;
  return writeJson(join(runDir, inputPath(index)), { ...partInput(evaluation, core, index), ...(before && last ? { soFar: onTheWaySoFar(evaluation, before) } : {}) });
}

/** The recorded core tasks, when they are there and fit the pages of this run. Otherwise they are made again. */
async function recordedCoreTasks(runDir: string, evaluation: Evaluation): Promise<CoreTasks | undefined> {
  if (!existsSync(join(runDir, CORE_TASKS))) return undefined;
  const recorded = await readJson<unknown>(join(runDir, CORE_TASKS)).catch(() => undefined);
  return validateCoreTasks(recorded, evaluation).length === 0 ? coreTasksOf(recorded as CoreTasks) : undefined;
}
const coreTasksSha256 = (core: CoreTasks | undefined): string | undefined => (core === undefined ? undefined : sha256(canonicalJson(core)));

/** The work folder of the agent that weighs the findings. */
const WEIGH_WORK = "weeg";

/** Proof of what a weighing was validated against; one that no longer matches is not applied. */
interface WeighStamp {
  inputSha256: string;
  promptSha256: string;
  coreTasksSha256: string;
  proposalSha256: string;
  stampedAt: string;
}

export interface WeighResult {
  findings: number;
  /** "stale": there is a weighing, but it is not applied; `reason` says why. */
  weighing: "not-run" | "stale" | "applied";
  reason?: StaleReason;
  /** Agents that began on this task without a weighing that counts, and how many of the parts they finished. */
  attempts: number;
  partsDone: number;
  parts: number;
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
  if (result.attempts > 0) return `LET OP: weging mislukt: ${result.attempts === 1 ? "één agent begon" : `${result.attempts} agents begonnen`} eraan en ${result.partsDone} van de ${result.parts} delen is klaar. De ernst is die van de beoordelaars. Start opnieuw een agent met ${result.task}; hij gaat verder waar de vorige ophield`;
  return `weging niet uitgevoerd: de ernst is die van de beoordelaars; de opdracht staat in ${result.task}`;
}

/** Why a weighing that is there is not applied, as a command says it. */
const STALE_NL: Record<StaleReason, string> = {
  unchecked: "Er staat een weging die check-weigh niet heeft goedgekeurd, of die daarna is gewijzigd.",
  findings: "De weging is gemaakt voor andere bevindingen dan deze.",
  task: "De weging is gemaakt met een andere versie van de opdracht.",
  "core-tasks": "De weging is gemaakt met andere kerntaken dan er nu vastliggen.",
};

function template(): string {
  return readTemplate("weeg");
}

/** The CLI as the task names it: `node`, then the path of any installation up to its `src/cli.ts`. */
const CLI_IN_TASK = /node [^\n`]*?[\\/]src[\\/]cli\.ts/g;

/**
 * The hash of the task as the agent got it, with the questions and fixed cases it gets beside it, and without the paths of this run and of the installation.
 * A run that was moved or copied, and a task written by a toolbox installed somewhere else (another
 * version, or the plugin in another folder), have the same task. Every CLI path counts, not only
 * the one of the installation that hashes: check-weigh hashes the task on disk, which an earlier
 * installation may have written.
 */
async function taskSha256(runDir: string): Promise<string> {
  return hashOfTask(runDir, await readFile(join(runDir, TASK), "utf8"));
}

function hashOfTask(runDir: string, text: string): string {
  return sha256(`${text.split(resolve(runDir)).join("<run>").replace(CLI_IN_TASK, "node <cli>")}\n${canonicalJson({ FIRST_QUESTION, CASE_QUESTIONS, FIXED_CASES })}`);
}

/** Whether the weighing in the run counts, and when it does not, why: the causes ask for something else. */
async function standing(runDir: string, inputSha256: string, core: CoreTasks | undefined): Promise<"none" | "current" | StaleReason> {
  if (!existsSync(join(runDir, PROPOSAL))) return "none";
  if (!existsSync(join(runDir, STAMP))) return "unchecked";
  const stamp = await readJson<WeighStamp>(join(runDir, STAMP));
  if (stamp.proposalSha256 !== (await sha256File(join(runDir, PROPOSAL)))) return "unchecked";
  if (stamp.inputSha256 !== inputSha256) return "findings";
  if (stamp.promptSha256 !== (await taskSha256(runDir))) return "task";
  return stamp.coreTasksSha256 === coreTasksSha256(core) ? "current" : "core-tasks";
}

/**
 * Write the fixed prompt of the step and what the agent starts with: the core tasks to make, or the first part when
 * they are recorded. Nothing here decides anything. The same findings, core tasks and task text leave the parts that
 * are there as they are; anything else starts again, and the parts of the earlier attempt go: a weighing that was
 * complete is still in PROPOSAL.
 */
async function writeTask(runDir: string, evaluation: Evaluation, core: CoreTasks | undefined): Promise<Division> {
  const absoluteRun = resolve(runDir);
  const cli = resolve(new URL("../cli.ts", import.meta.url).pathname);
  const parts = weighingParts(evaluation);
  const values: Record<string, string> = {
    site: evaluation.site.name,
    input: join(absoluteRun, TASK_DIR),
    parts: join(absoluteRun, PARTS),
    partCount: String(parts.length),
    partMax: String(PART_MAX),
    partsPerAgent: String(PARTS_PER_AGENT),
    check: cliCall(cli, "check-weigh", "--run", absoluteRun),
    findings: String(evaluation.criteria.reduce((total, criterion) => total + criterion.findings.length, 0)),
    groups: GROUPS.map((group) => `- **${group.id}**: ${group.labelNl}. ${group.howNl}`).join("\n"),
    tasksMin: String(TASKS_MIN),
    tasksMax: String(TASKS_MAX),
    taskWords: String(TASK_WORDS_MAX),
    stepsMax: String(STEPS_MAX),
    partsOfStepMax: String(PARTS_OF_STEP_MAX),
    partWords: String(PART_WORDS_MAX),
    onTheWay: ON_THE_WAY,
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
  const inputSha256 = sha256(canonicalJson(weighingInput(evaluation)));
  const promptSha256 = hashOfTask(runDir, text);
  const earlier = await readDivision(runDir);
  const coreSha256 = coreTasksSha256(core);
  const same = earlier !== undefined && earlier.inputSha256 === inputSha256 && earlier.promptSha256 === promptSha256 && earlier.coreTasksSha256 === coreSha256;
  const division: Division = same ? earlier : { inputSha256, promptSha256, ...(coreSha256 ? { coreTasksSha256: coreSha256 } : {}), since: new Date().toISOString(), parts: parts.map((part) => part.findings) };
  if (!same) {
    await clearParts(runDir);
    await writeJson(join(runDir, DIVISION), division);
  }
  if (core === undefined) await writeJson(join(runDir, CORE_INPUT), coreTasksInput(evaluation, await readSiteModel(runDir)));
  else if (!existsSync(join(runDir, inputPath(0)))) await givePart(runDir, evaluation, core, 0);
  // The agent writes its answer here; the directory has to exist before it does.
  await mkdir(join(runDir, PARTS), { recursive: true });
  return division;
}

async function clearParts(runDir: string): Promise<void> {
  for (const [dir, ours] of [[TASK_DIR, /^(?:deel-\d+|kerntaken)\.json$/], [PARTS, /\.json$/]] as const) {
    const path = join(runDir, dir);
    if (existsSync(path)) for (const name of await readdir(path)) if (ours.test(name)) await rm(join(path, name));
  }
  for (const path of OLDER) await rm(join(runDir, path), { force: true });
}

/**
 * Weigh the findings of an evaluation. The task is always written. A weighing counts only when
 * it was validated against exactly these findings and this prompt; without one every finding
 * keeps the severity its judge gave, and the evaluation says so.
 */
export async function weighInto(runDir: string, evaluation: Evaluation): Promise<WeighResult> {
  clearWeighing(evaluation);
  const findings = evaluation.criteria.reduce((total, criterion) => total + criterion.findings.length, 0);
  const none = { findings, weighing: "not-run" as const, attempts: 0, partsDone: 0, parts: 0, raised: 0, lowered: 0, same: 0, noEffect: 0, unsure: 0, task: join(runDir, TASK) };
  // Nothing to weigh: no task, so nobody starts an agent for an empty list.
  if (findings === 0) return none;
  // Weighed with every finding the agents gave: a finding a person withdrew leaves the weighing of the others as it was (#339).
  const whole = withWithdrawn(evaluation);
  const core = await recordedCoreTasks(runDir, whole);
  const division = await writeTask(runDir, whole, core);
  const state = await standing(runDir, division.inputSha256, core);
  // The last part given is the one that did not pass yet, unless the next one waits for a new agent.
  const given = givenParts(runDir, division);
  const tried = { attempts: agentsSince(runDir, division.since), partsDone: division.handedOver?.after === given ? given : Math.max(0, given - 1), parts: division.parts.length };
  const answered = division.parts.every((_ids, index) => existsSync(join(runDir, answerPath(index))));
  // A weighing of before this task does not hide that an agent tried this one and did not finish it.
  if (state === "none" || (state !== "current" && !answered && (state === "unchecked" || tried.attempts > 0))) {
    if (tried.attempts > 0) evaluation.weighing = { status: "not-run", ...tried };
    return { ...none, ...tried };
  }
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

/** The agents that `audit agent` started on this task since it stands, by their logs. A subagent of Claude Code leaves none. */
function agentsSince(runDir: string, since: string): number {
  const dir = join(runDir, AGENT_LOGS_DIR);
  if (!existsSync(dir)) return 0;
  const from = logStamp(new Date(since));
  return readdirSync(dir).filter((name) => /^\d{8}T\d{6}Z-tasks-weeg-taak(?:-\d+)?\.log$/.test(name) && name.slice(0, from.length) >= from).length;
}

/** The keys an answer may hold: the lists of the weighing. */
const PART_KEYS = ["findings", "together"] as const;
type PartKey = (typeof PART_KEYS)[number];

/** Read the answers to the parts given so far. Names of files and lists that cannot be right are problems. */
async function readAnswers(runDir: string, division: Division, given: number): Promise<{ problems: string[]; whole: Record<PartKey, unknown[]>; origin: ({ path: string } & Record<PartKey, number>)[] }> {
  const problems: string[] = [];
  const whole: Record<PartKey, unknown[]> = { findings: [], together: [] };
  const origin: ({ path: string } & Record<PartKey, number>)[] = [];
  const dir = join(runDir, PARTS);
  const expected = new Set(division.parts.slice(0, given).map((_ids, index) => partName(index)));
  // The answer with the core tasks stays where the agent wrote it; what counts is the record check-weigh made of it.
  expected.add(CORE_NAME);
  for (const name of existsSync(dir) ? await readdir(dir) : []) if (name.endsWith(".json") && !expected.has(name)) problems.push(`${join(PARTS, name)} answers no part that was given; the parts so far are ${[...expected].join(", ")}`);
  for (const [index, ids] of division.parts.slice(0, given).entries()) {
    const path = answerPath(index);
    if (!existsSync(join(runDir, path))) {
      problems.push(`${path} is not there; weigh the findings of ${inputPath(index)} and write them there`);
      continue;
    }
    let part: unknown;
    try {
      part = await readJson<unknown>(join(runDir, path));
    } catch (error) {
      problems.push(`cannot read ${path}: ${(error as Error).message}`);
      continue;
    }
    if (part === null || typeof part !== "object" || Array.isArray(part)) {
      problems.push(`${path} is not a JSON object with "findings"`);
      continue;
    }
    const counts = { path, findings: 0, together: 0 };
    for (const [key, value] of Object.entries(part)) {
      if (!(PART_KEYS as readonly string[]).includes(key)) problems.push(key === "tasks" ? `${path}: the core tasks are recorded in ${CORE_TASKS} and stay as they are; leave "tasks" out` : `${path} has "${key}"; an answer holds only "findings" and "together"`);
      else if (!Array.isArray(value)) problems.push(`${path}: "${key}" is not a list`);
      else {
        whole[key as PartKey].push(...(value as unknown[]));
        counts[key as PartKey] = value.length;
        if (key === "together" && index < division.parts.length - 1 && value.length > 0) problems.push(`${path}: together belongs in the last part, ${answerPath(division.parts.length - 1)}, when every finding was weighed`);
        if (key === "findings") for (const entry of value as unknown[]) {
          const id = entry !== null && typeof entry === "object" ? (entry as { finding?: unknown }).finding : undefined;
          if (typeof id === "string" && !ids.includes(id)) problems.push(`${path}: "${id}" is not a finding of ${inputPath(index)}`);
        }
      }
    }
    origin.push(counts);
  }
  return { problems, whole, origin };
}

/** Name the part a problem stands in: "findings[37]" becomes "verdicts/weging/deel-04.json findings[7]". */
function inParts(problems: string[], origin: ({ path: string } & Record<PartKey, number>)[]): string[] {
  return problems.map((problem) =>
    problem.replace(/^(findings|together)\[(\d+)\]/, (match, key: PartKey, at: string) => {
      let index = Number(at);
      for (const part of origin) {
        if (index < part[key]) return `${part.path} ${key}[${index}]`;
        index -= part[key];
      }
      return match;
    }),
  );
}

export interface WeighCheck {
  problems: string[];
  /** What to do next, when everything so far passes and the weighing is not complete: a part to weigh, or with number 0 the core tasks to record. */
  next: { input: string; output: string; number: number; of: number; /** The agent that got here stops; `input` is not there until a new one has started. */ handOver: boolean } | null;
}

/** Record the core tasks the agent wrote, or say what is wrong with them or that they are still to be made. */
async function recordCoreTasks(runDir: string, evaluation: Evaluation, division: Division): Promise<CoreTasks | WeighCheck> {
  if (!existsSync(join(runDir, CORE_ANSWER))) return { problems: [], next: { input: resolve(runDir, CORE_INPUT), output: resolve(runDir, CORE_ANSWER), number: 0, of: division.parts.length, handOver: false } };
  let answer: unknown;
  try {
    answer = await readJson<unknown>(join(runDir, CORE_ANSWER));
  } catch (error) {
    return { problems: [`cannot read ${CORE_ANSWER}: ${(error as Error).message}`], next: null };
  }
  const problems = validateCoreTasks(answer, evaluation);
  if (problems.length > 0) return { problems: problems.map((problem) => `${CORE_ANSWER} ${problem}`), next: null };
  const core = coreTasksOf(answer as CoreTasks);
  await writeJson(join(runDir, CORE_TASKS), core);
  division.coreTasksSha256 = coreTasksSha256(core)!;
  await writeJson(join(runDir, DIVISION), division);
  return core;
}

/**
 * Validate the core tasks and the answers to the parts given so far. When they pass, give the next part; after the last one put
 * the answers together into PROPOSAL and stamp it.
 */
export async function checkWeigh(runDir: string): Promise<WeighCheck> {
  const evaluation = withWithdrawn(await readJson<Evaluation>(join(runDir, "evaluation.json")));
  // The input never holds a severity, so an evaluation that was weighed before gives the same input.
  const inputSha256 = sha256(canonicalJson(weighingInput(evaluation)));
  const division = await readDivision(runDir);
  if (division === undefined || division.inputSha256 !== inputSha256) return { problems: [`${TASK} does not match the evaluation; run "weigh" first`], next: null };
  // Whatever stood before was about answers that may have changed since.
  await rm(join(runDir, STAMP), { force: true });
  if (canonicalJson(division.parts) !== canonicalJson(weighingParts(evaluation).map((part) => part.findings))) return { problems: [`${DIVISION} was made by another version of loep; run "weigh" first`], next: null };
  let core = await recordedCoreTasks(runDir, evaluation);
  if (division.coreTasksSha256 !== coreTasksSha256(core)) return { problems: [`${CORE_TASKS} is not the one the parts were given with; run "weigh" to start the parts again`], next: null };
  if (core === undefined) {
    const recorded = await recordCoreTasks(runDir, evaluation, division);
    if ("problems" in recorded) return recorded;
    core = recorded;
  }
  const given = givenParts(runDir, division);
  // The last part given is still to be weighed: that is no fault, and a new agent starts there.
  const open = given > 0 && !existsSync(join(runDir, answerPath(given - 1)));
  const answered = open ? given - 1 : given;
  const { problems, whole, origin } = await readAnswers(runDir, division, answered);
  if (problems.length > 0) return { problems, next: null };
  const resolved = resolveSteps(whole.findings, evaluation, core);
  const proposal = { tasks: core.tasks, findings: resolved.findings, ...(whole.together.length > 0 ? { together: whole.together } : {}) };
  const wrong = answered === 0 ? [] : [...resolved.problems, ...validateWeighing(proposal, evaluation, new Set(division.parts.slice(0, answered).flat()))];
  if (wrong.length > 0) return { problems: inParts(wrong, origin), next: null };
  if (answered < division.parts.length) {
    const handOver = !open && (await waitsForNewAgent(runDir, division, answered));
    // Also when it was given before: an answer to an earlier part may have changed since.
    if (!handOver) await givePart(runDir, evaluation, core, answered, proposal as WeighingProposal);
    const next = { input: resolve(runDir, inputPath(answered)), output: resolve(runDir, answerPath(answered)), number: answered + 1, of: division.parts.length };
    return { problems: [], next: { ...next, handOver } };
  }
  await writeJson(join(runDir, PROPOSAL), proposal);
  const stamp: WeighStamp = { inputSha256, promptSha256: await taskSha256(runDir), coreTasksSha256: coreTasksSha256(core)!, proposalSha256: await sha256File(join(runDir, PROPOSAL)), stampedAt: new Date().toISOString() };
  await writeJson(join(runDir, STAMP), stamp);
  return { problems: [], next: null };
}
