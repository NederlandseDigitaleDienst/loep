import { existsSync } from "node:fs";
import { mkdir, readdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { agentsSince } from "../harness/agent-log.ts";
import { withdrawnFindings, withWithdrawn } from "../lib/adjustment.ts";
import { canonicalJson, readJson, sha256, sha256File, writeFileAtomic, writeJson } from "../lib/canonical.ts";
import { cliCall } from "../lib/commands.ts";
import { carryDefectIds, defectsThatCount, MERGE_RULES_VERSION, mergeFindings } from "../lib/defects.ts";
import type { Evaluation } from "../lib/evaluation.ts";
import { stepStart, writeManifest } from "../lib/manifest.ts";
import { joinPairs, LEFT_WORDS_MAX, LEFT_WORDS_MIN, NOTHING, pairParts, pairsInput, pairsToAsk, QUOTE_WORDS_MIN, validatePairAnswers, type Pair, type PairAnswer } from "../lib/same-defect.ts";
import { readTemplate } from "../lib/templates.ts";
import { clearWeighing, PARTS_PER_AGENT } from "../lib/weighing.ts";
import { makeWorkDir } from "../lib/workdir.ts";
import { readEvaluation, signatureIsCurrent, writeEvaluation } from "./sign.ts";
import { summaryInto, summaryLineNl } from "./summarize.ts";
import { weighInto, type WeighResult } from "./weigh.ts";

const TASK_DIR = join("tasks", "samenvoeg");
const TASK = join(TASK_DIR, "taak.md");
/** Which pairs are in which part, and for which findings and which task text; see Division. */
const DIVISION = join(TASK_DIR, "verdeling.json");
/** The answers of the agent, one file per part; check-merge puts them together into PROPOSAL. */
const PARTS = join("verdicts", "samenvoeg");
const PROPOSAL = join("verdicts", "samenvoeg.json");
const STAMP = join("verdicts", "samenvoeg.stamp.json");
/** What versions up to 0.52.1 wrote beside these. */
const OLDER = join(TASK_DIR, "invoer.json");
/** The work folder of the agent that answers, and the name of its task. */
const MERGE_WORK = "samenvoeg";

/** The pairs are handed out in parts, and the next one after the answer to the one before, for the reasons in weigh.ts. */
interface Division {
  inputSha256: string;
  /** Of the template: the task itself holds the paths of this run. */
  promptSha256: string;
  /** Since when this task stands, so the agents that tried it can be counted. */
  since: string;
  /** Where the last agent had to stop: after how many parts, and how many agents had started by then. */
  handedOver?: { after: number; agents: number };
  /** Per part the ids of its pairs. */
  parts: string[][];
}

/** Proof of what the answers were validated against; answers that no longer match are not applied. */
interface MergeStamp {
  inputSha256: string;
  promptSha256: string;
  proposalSha256: string;
  stampedAt: string;
}

export interface MergeResult {
  findings: number;
  criteria: number;
  /** Defects after the fixed rules alone. */
  byRules: number;
  /** Defects in the evaluation: after the second step when its answers count. */
  defects: number;
  proposal: "not-run" | "not-needed" | "applied";
  /** Pairs of findings the second step asks about. */
  pairs: number;
  /** Agents that began on the second step without finishing it, and how many of its parts are done. */
  attempts: number;
  partsDone: number;
  parts: number;
  task: string;
  /** What became of the weighing after the defects were grouped again; only from the command, not from `evaluate`. */
  weighed?: WeighResult;
}

const partName = (index: number): string => `deel-${String(index + 1).padStart(2, "0")}.json`;
const inputPath = (index: number): string => join(TASK_DIR, partName(index));
const answerPath = (index: number): string => join(PARTS, partName(index));

function template(): string {
  return readTemplate("samenvoeg");
}

/** What a command says about the second step, in one line. */
export function mergeLineNl(result: MergeResult): string {
  const pairs = result.pairs === 1 ? "één paar bevindingen dat hetzelfde gebrek kan zijn" : `${result.pairs} paren bevindingen die hetzelfde gebrek kunnen zijn`;
  if (result.proposal === "not-needed") return "samenvoegen: er zijn geen bevindingen waarover een agent nog iets moet zeggen";
  if (result.proposal === "applied") return `samenvoegen: ${pairs}, nagekeken door een agent; van ${result.byRules} naar ${result.defects} gebreken`;
  const where = `de opdracht staat in ${result.task}`;
  return result.attempts === 0 ? `samenvoegen nog niet gedaan: er ${result.pairs === 1 ? "is" : "zijn"} ${pairs}; ${where}` : `samenvoegen niet af: ${result.partsDone} van de ${result.parts} delen klaar na ${result.attempts === 1 ? "één agent" : `${result.attempts} agents`}. Start een nieuwe agent, die gaat verder waar de vorige ophield; ${where}`;
}

const readDivision = async (runDir: string): Promise<Division | undefined> => (existsSync(join(runDir, DIVISION)) ? await readJson<Division>(join(runDir, DIVISION)) : undefined);

/** How many parts the agent has been given so far. */
function givenParts(runDir: string, division: Division): number {
  let given = 0;
  while (given < division.parts.length && existsSync(join(runDir, inputPath(given)))) given++;
  return given;
}

/** As in weigh.ts: after PARTS_PER_AGENT parts the next one is there once a new agent has started. */
async function waitsForNewAgent(runDir: string, division: Division, answered: number): Promise<boolean> {
  if (answered === 0 || answered % PARTS_PER_AGENT !== 0) return false;
  const agents = agentsSince(runDir, MERGE_WORK, division.since);
  if (division.handedOver?.after === answered) return agents > 0 && agents <= division.handedOver.agents;
  division.handedOver = { after: answered, agents };
  await writeJson(join(runDir, DIVISION), division);
  return true;
}

const givePart = (runDir: string, evaluation: Evaluation, part: Pair[], index: number): Promise<string> => writeJson(join(runDir, inputPath(index)), pairsInput(evaluation, part));

const hashes = (evaluation: Evaluation, pairs: Pair[]): { inputSha256: string; promptSha256: string } => ({ inputSha256: sha256(canonicalJson(pairsInput(evaluation, pairs))), promptSha256: sha256(template()) });

async function answersAreCurrent(runDir: string, division: Division): Promise<boolean> {
  if (!existsSync(join(runDir, STAMP)) || !existsSync(join(runDir, PROPOSAL))) return false;
  const stamp = await readJson<MergeStamp>(join(runDir, STAMP));
  return stamp.inputSha256 === division.inputSha256 && stamp.promptSha256 === division.promptSha256 && stamp.proposalSha256 === (await sha256File(join(runDir, PROPOSAL)));
}

async function clearParts(runDir: string): Promise<void> {
  for (const [dir, ours] of [[TASK_DIR, /^deel-\d+\.json$/], [PARTS, /\.json$/]] as const) {
    const path = join(runDir, dir);
    if (existsSync(path)) for (const name of await readdir(path)) if (ours.test(name)) await rm(join(path, name));
  }
  for (const path of [OLDER, DIVISION, TASK]) await rm(join(runDir, path), { force: true });
}

/** Write the fixed prompt of the second step and its first part. The same pairs and prompt leave the parts that are there as they are. */
async function writeTask(runDir: string, evaluation: Evaluation, pairs: Pair[]): Promise<Division> {
  const absoluteRun = resolve(runDir);
  const cli = resolve(new URL("../cli.ts", import.meta.url).pathname);
  const parts = pairParts(pairs);
  const expected = hashes(evaluation, pairs);
  const earlier = await readDivision(runDir);
  const same = earlier !== undefined && earlier.inputSha256 === expected.inputSha256 && earlier.promptSha256 === expected.promptSha256;
  const division: Division = same ? earlier : { ...expected, since: new Date().toISOString(), parts: parts.map((part) => part.map((pair) => pair.id)) };
  if (!same) {
    await clearParts(runDir);
    await writeJson(join(runDir, DIVISION), division);
  }
  const values: Record<string, string> = {
    site: evaluation.site.name,
    input: join(absoluteRun, TASK_DIR),
    parts: join(absoluteRun, PARTS),
    partCount: String(parts.length),
    partsPerAgent: String(PARTS_PER_AGENT),
    pairs: String(pairs.length),
    nothing: NOTHING,
    leftMin: String(LEFT_WORDS_MIN),
    leftMax: String(LEFT_WORDS_MAX),
    quoteMin: String(QUOTE_WORDS_MIN),
    check: cliCall(cli, "check-merge", "--run", absoluteRun),
    workDir: await makeWorkDir(runDir, MERGE_WORK),
    workName: MERGE_WORK,
  };
  const text = template().replace(/\{\{(\w+)\}\}/g, (_match, key: string) => {
    if (!(key in values)) throw new Error(`template placeholder {{${key}}} has no value`);
    return values[key]!;
  });
  await writeFileAtomic(join(runDir, TASK), text);
  if (!existsSync(join(runDir, inputPath(0)))) await givePart(runDir, evaluation, parts[0]!, 0);
  // The agent writes its answers here; the directory has to exist before it does.
  await mkdir(join(runDir, PARTS), { recursive: true });
  return division;
}

/**
 * Group the findings of an evaluation into defects. The fixed rules always run, and say which pairs of findings they
 * could not decide. The answers of the second step count only when they are complete and were validated against exactly
 * these findings and this prompt; without them the result of the rules stands and the evaluation says so.
 */
export async function mergeInto(runDir: string, evaluation: Evaluation, previous?: Evaluation): Promise<MergeResult> {
  const earlierDefects = previous?.merge?.allDefects ?? previous?.defects;
  // Grouping reads the severities the judges gave; an evaluation that was weighed holds those of its defects.
  clearWeighing(evaluation);
  // The step was done, or will be, for every finding the agents gave: with the withdrawn ones in it the answers still hold, and
  // withdrawing a finding needs no agent to group the others again (#339).
  const whole = withWithdrawn(evaluation);
  const byRules = mergeFindings(whole);
  const pairs = pairsToAsk(whole, byRules);
  let defects = byRules;
  let proposal: NonNullable<Evaluation["merge"]>["proposal"] = { status: "not-needed" };
  let tried = { attempts: 0, partsDone: 0, parts: 0 };
  // No pairs: no task, so nobody starts an agent for an empty list.
  if (pairs.length === 0) await clearParts(runDir);
  else {
    const division = await writeTask(runDir, whole, pairs);
    proposal = { status: "not-run", pairs: pairs.length };
    const given = givenParts(runDir, division);
    tried = { attempts: agentsSince(runDir, MERGE_WORK, division.since), partsDone: division.handedOver?.after === given ? given : Math.max(0, given - 1), parts: division.parts.length };
    if (await answersAreCurrent(runDir, division)) {
      const applied = joinPairs(whole, byRules, pairs, (await readJson<{ pairs: PairAnswer[] }>(join(runDir, PROPOSAL))).pairs);
      defects = applied.defects;
      proposal = { status: "applied", templateSha256: sha256(template()), proposalSha256: await sha256File(join(runDir, PROPOSAL)), pairs: pairs.length, joined: applied.joined, mainOverridden: applied.mainOverridden };
      tried.partsDone = tried.parts;
    }
  }
  evaluation.merge = { rulesVersion: MERGE_RULES_VERSION, proposal };
  if (earlierDefects) carryDefectIds(defects, earlierDefects);
  if (withdrawnFindings(evaluation).length > 0) evaluation.merge.allDefects = defects;
  evaluation.defects = defectsThatCount(evaluation, defects);
  const findings = evaluation.criteria.flatMap((criterion) => criterion.findings);
  return { findings: findings.length, criteria: new Set(findings.map((finding) => finding.criterion)).size, byRules: byRules.length, defects: evaluation.defects.length, proposal: proposal.status, pairs: pairs.length, ...tried, task: join(runDir, TASK) };
}

/** Run the step on an evaluation that exists already, for instance after the answers were validated. */
export async function merge(runDir: string, previousPath?: string): Promise<MergeResult> {
  const startedAt = stepStart();
  const path = join(runDir, "evaluation.json");
  const evaluation = await readEvaluation(path);
  // Defects are part of what is signed; changing them would quietly turn the report back into a concept.
  if (signatureIsCurrent(evaluation)) throw new Error("the evaluation is signed; grouping its findings again would change what was signed");
  const result = await mergeInto(runDir, evaluation, previousPath ? await readJson<Evaluation>(previousPath) : evaluation);
  // A weighing was made for the defects as they were: it counts again only when they are the same.
  const weighed = await weighInto(runDir, evaluation);
  // And the summary for the report as it was: it counts again only when the report is the same.
  const summarized = await summaryInto(runDir, evaluation);
  if (summarized.summary === "stale") process.stderr.write(`${summaryLineNl(summarized)}\n`);
  await writeEvaluation(path, evaluation);
  await writeManifest(runDir, { command: "merge", startedAt, findings: result.findings, defects: result.defects, proposal: result.proposal, weighing: weighed.weighing });
  return { ...result, weighed };
}

export interface MergeCheck {
  problems: string[];
  /** The part to answer next, when everything so far passes and the step is not complete. */
  next: { input: string; output: string; number: number; of: number; /** The agent that got here stops; `input` is not there until a new one has started. */ handOver: boolean } | null;
}

/** Validate the answers given so far. When they pass, give the next part; after the last one put them together into PROPOSAL and stamp it. */
export async function checkMerge(runDir: string): Promise<MergeCheck> {
  const evaluation = await readJson<Evaluation>(join(runDir, "evaluation.json"));
  clearWeighing(evaluation);
  const whole = withWithdrawn(evaluation);
  const pairs = pairsToAsk(whole, mergeFindings(whole));
  const division = await readDivision(runDir);
  const expected = hashes(whole, pairs);
  if (pairs.length === 0) return { problems: [], next: null };
  if (division === undefined || division.inputSha256 !== expected.inputSha256 || division.promptSha256 !== expected.promptSha256) return { problems: [`${TASK} does not match the evaluation; run "merge" first`], next: null };
  // Whatever stood before was about answers that may have changed since.
  await rm(join(runDir, STAMP), { force: true });
  const parts = pairParts(pairs);
  const given = givenParts(runDir, division);
  // The last part given is still to be answered: that is no fault, and a new agent starts there.
  const open = given > 0 && !existsSync(join(runDir, answerPath(given - 1)));
  const answered = open ? given - 1 : given;
  const problems: string[] = [];
  const answers: PairAnswer[] = [];
  const names = parts.slice(0, given).map((_part, index) => partName(index));
  for (const name of existsSync(join(runDir, PARTS)) ? await readdir(join(runDir, PARTS)) : []) if (name.endsWith(".json") && !names.includes(name)) problems.push(`${join(PARTS, name)} answers no part that was given; the parts so far are ${names.join(", ")}`);
  for (const [index, part] of parts.slice(0, answered).entries()) {
    const path = answerPath(index);
    let answer: { pairs?: PairAnswer[] } | null;
    try {
      answer = await readJson<{ pairs?: PairAnswer[] } | null>(join(runDir, path));
    } catch (error) {
      problems.push(`cannot read ${path}: ${(error as Error).message}`);
      continue;
    }
    const wrong = validatePairAnswers(answer?.pairs, part, whole);
    problems.push(...wrong.map((problem) => `${path} ${problem}`));
    if (wrong.length === 0) answers.push(...answer!.pairs!);
  }
  if (problems.length > 0) return { problems, next: null };
  if (answered < parts.length) {
    const handOver = !open && (await waitsForNewAgent(runDir, division, answered));
    if (!handOver) await givePart(runDir, whole, parts[answered]!, answered);
    return { problems: [], next: { input: resolve(runDir, inputPath(answered)), output: resolve(runDir, answerPath(answered)), number: answered + 1, of: parts.length, handOver } };
  }
  await writeJson(join(runDir, PROPOSAL), { pairs: answers });
  const stamp: MergeStamp = { ...expected, proposalSha256: await sha256File(join(runDir, PROPOSAL)), stampedAt: new Date().toISOString() };
  await writeJson(join(runDir, STAMP), stamp);
  return { problems: [], next: null };
}
