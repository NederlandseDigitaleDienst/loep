/**
 * `dev repairs`: repairs for every defect of a finished evaluation, tried out as `dev try` tries one, and one overview
 * for the owner of the site or its supplier. The evaluation is only read.
 *
 * It goes in steps, and each start goes on where the last one stopped: an agent sees whether each defect is there on
 * the page as it is, another writes one change per cause, every change is measured and judged as a trial of its own,
 * what was not good gets one more try, and all good ones are measured and judged together.
 */
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Choice } from "../harness/backend.ts";
import { toolboxCli } from "../harness/paths.ts";
import { acquireLock, releaseLock } from "../harness/state.ts";
import { readJson, sha256File, writeFileAtomic, writeJson } from "../lib/canonical.ts";
import { NO_CHANGE } from "../lib/change.ts";
import type { Evaluation } from "../lib/evaluation.ts";
import type { Judgement } from "../lib/judgement.ts";
import { siteOriginOfRun } from "../lib/login.ts";
import { RECEIVED_DIR, receivedIn } from "../lib/received.ts";
import { batches, casesOf, changeOf, confirmationProblems, confirmTask, isGood, mergeSame, overviewMarkdown, pagesFor, repairProblems, repairTask, together, whyNotNl, type Confirmation, type Earlier, type Repair, type RepairAnswer, type RepairCase, type Together, type TriedRepair } from "../lib/repairs.ts";
import type { TrialComparison } from "../lib/trial.ts";
import { isLocalHost } from "../lib/writes.ts";
import { answerOf, askAgent, closeDesk, isAnswered, isBusy, keepDesk, openDesk, removeDesk, TASK_FILE, type AskOptions, type Desk } from "./desk.ts";
import { judgeTrial, observationsOn } from "./judge-change.ts";
import { COMPARISON_FILE, FINDING_FILE, finishTrial, JUDGEMENT_FILE, measureVersion, pagesToTry, trialRun, WITH, WITHOUT, WITHOUT_AGAIN } from "./try.ts";

export const OVERVIEW_FILE = "overzicht.md";
const PLAN_FILE = "bundel.json";
const LOCK_FILE = "bundel.lock";
const TASKS_DIR = "taken";
const REPAIRS_DIR = "oplossingen";
const ALL_DIR = "samen";
/** The run on a desk with the site as it is. */
const SITE = "site";
/** A defect gets a second repair when the first is not good, and no third: whoever tries until an agent is content has no test. */
const ROUNDS = 2;
/** How often loep starts an agent for one task before it goes on without its answer. */
const STARTS = 2;
/** Trials that are measured at once on a site on this machine. Any other site gets them one by one, in the pace of the run. */
const LOCAL_LANES = 3;

interface Plan {
  source: string;
  evaluationSha256: string;
  cases: RepairCase[];
}

/** A repair in the round it was written, under a name no other repair has. */
interface NamedRepair extends Repair {
  dir: string;
  urls: string[];
}

export interface RepairsOptions extends AskOptions {
  /** The finished evaluation. */
  source: string;
  out: string;
  /** The agent loep starts, or null: then the tasks wait for agents that somebody else starts. */
  choice: Choice | null;
  atOnce?: number | undefined;
}

export type RepairsResult = { state: "klaar"; overview: string } | { state: "wacht"; whatNl: string; tasks: string[]; problems: string[] };

/** Thrown to stop until agents that somebody else starts have answered. */
class Waiting extends Error {
  whatNl: string;
  tasks: string[];
  problems: string[];
  constructor(whatNl: string, tasks: string[], problems: string[]) {
    super(whatNl);
    this.whatNl = whatNl;
    this.tasks = tasks;
    this.problems = problems;
  }
}

interface Ask<T> {
  key: string;
  open: () => Promise<Desk>;
  /** What is wrong with the answer; empty when it holds. */
  problems: (answer: unknown, desk: Desk) => string[];
  /** What to go on with when no agent gave an answer that holds. */
  without: (whyNl: string) => T;
}

async function lanes<T>(count: number, items: readonly T[], work: (item: T) => Promise<void>): Promise<void> {
  const left = [...items];
  await Promise.all(Array.from({ length: count }, async () => {
    for (let item = left.shift(); item !== undefined; item = left.shift()) await work(item);
  }));
}

/** The answers to these tasks. Each is kept once it holds, so it is asked once. */
async function askAll<T>(whatNl: string, asks: readonly Ask<T>[], options: RepairsOptions): Promise<T[]> {
  const dir = join(options.out, TASKS_DIR);
  mkdirSync(dir, { recursive: true });
  const [waiting, problems]: [string[], string[]] = [[], []];
  const answers: T[] = [];
  for (const ask of asks) {
    const [donePath, openPath] = [join(dir, `${ask.key}.json`), join(dir, `${ask.key}.open.json`)];
    if (existsSync(donePath)) {
      answers.push(await readJson<T>(donePath));
      continue;
    }
    let failure: string | null = null;
    for (let start = 1; start <= STARTS && !existsSync(donePath); start++) {
      let desk = existsSync(openPath) ? await readJson<Desk>(openPath) : null;
      if (desk === null || !existsSync(desk.dir)) {
        desk = await ask.open();
        await writeJson(openPath, desk);
      }
      const current = desk;
      const onExit = (): void => {
        closeDesk(current);
        if (isAnswered(current)) return;
        removeDesk(current);
        rmSync(openPath, { force: true });
      };
      if (options.choice === null) {
        if (!isAnswered(desk) || (await isBusy(desk))) waiting.push(join(desk.dir, TASK_FILE));
        else {
          // Whoever wrote it may put its form right; what it saw or made is still its own.
          const wrong = ((): string[] => { try { return ask.problems(answerOf(current), current); } catch (error) { return [(error as Error).message]; } })();
          if (wrong.length > 0) problems.push(...wrong.map((problem) => `${join(current.dir, TASK_FILE)}: ${problem}`));
        }
        if (waiting.at(-1) === join(desk.dir, TASK_FILE) || problems.some((problem) => problem.startsWith(join(current.dir, TASK_FILE)))) break;
      } else {
        process.on("exit", onExit);
        try {
          if (!isAnswered(desk)) await askAgent(desk, options.choice, { ...options, hide: [resolve(options.out), resolve(options.source)] });
          const wrong = ask.problems(answerOf(desk), desk);
          if (wrong.length > 0) throw new Error(`het antwoord klopt niet: ${wrong.join("; ")}`);
        } catch (error) {
          failure = (error as Error).message;
          options.say?.(`${ask.key}: ${failure}`);
          await keepDesk(desk, join(dir, `${ask.key}-mislukt-${start}`), options.say);
          rmSync(openPath, { force: true });
          continue;
        } finally {
          process.off("exit", onExit);
        }
      }
      const answer = answerOf(desk);
      await keepDesk(desk, join(dir, ask.key), options.say);
      await writeJson(donePath, answer);
      rmSync(openPath, { force: true });
    }
    if (existsSync(donePath)) answers.push(await readJson<T>(donePath));
    else if (failure !== null) {
      await writeJson(donePath, ask.without(failure));
      answers.push(await readJson<T>(donePath));
    }
  }
  if (waiting.length > 0 || problems.length > 0) throw new Waiting(whatNl, waiting, problems);
  return answers;
}

/** A measurement that was finished once; one that was broken off is made again. */
async function measureOnce(dir: string, measure: () => Promise<void>): Promise<void> {
  const done = `${dir}.klaar`;
  if (existsSync(done)) return;
  rmSync(dir, { recursive: true, force: true });
  await measure();
  await writeFileAtomic(done, "");
}

/** The site as it is, for an agent to look at, on a desk of its own. */
const siteOnDesk = (source: string, dir: string, cases: readonly RepairCase[]): Promise<void> => trialRun(source, join(dir, SITE), [...new Set(cases.flatMap((entry) => entry.urls))], null, { blind: true });

/** Judge the trials in these folders, each by an agent of its own. */
async function judgeAll(whatNl: string, dirs: readonly string[], options: RepairsOptions): Promise<void> {
  const [waiting, problems]: [string[], string[]] = [[], []];
  for (const dir of dirs) {
    for (let start = 1; start <= STARTS && !existsSync(join(dir, JUDGEMENT_FILE)); start++) {
      try {
        const judged = await judgeTrial({ ...options, out: dir });
        if (judged.state === "wacht") waiting.push(judged.task);
        if (judged.state !== "beoordeeld") break;
      } catch (error) {
        options.say?.((error as Error).message);
        if (options.choice !== null) continue;
        problems.push((error as Error).message);
        break;
      }
    }
  }
  if (waiting.length > 0 || problems.length > 0) throw new Waiting(whatNl, waiting, problems);
}

const judgementIn = async (dir: string): Promise<Judgement | null> => (existsSync(join(dir, JUDGEMENT_FILE)) ? readJson<Judgement>(join(dir, JUDGEMENT_FILE)) : null);

const findingOf = (repair: Repair, cases: readonly RepairCase[]): string => cases.filter((entry) => repair.voor.includes(entry.id)).map((entry) => entry.findingNl).join("\n\n");

export async function repairAll(options: RepairsOptions): Promise<RepairsResult> {
  mkdirSync(options.out, { recursive: true });
  const lock = join(options.out, LOCK_FILE);
  if (!acquireLock(lock, null).ok) throw new Error(`aan ${options.out} werkt al een andere loep`);
  try {
    return { state: "klaar", overview: await goOn(options) };
  } catch (error) {
    if (error instanceof Waiting) return { state: "wacht", whatNl: error.whatNl, tasks: error.tasks, problems: error.problems };
    throw error;
  } finally {
    releaseLock(lock);
  }
}

/** The defects, the same at every start: the evaluation they come from may not change underneath. */
async function planOf(options: RepairsOptions, evaluation: Evaluation): Promise<Plan> {
  const path = join(options.out, PLAN_FILE);
  const evaluationSha256 = await sha256File(join(options.source, "evaluation.json"));
  if (existsSync(path)) {
    const plan = await readJson<Plan>(path);
    if (plan.source !== resolve(options.source) || plan.evaluationSha256 !== evaluationSha256) throw new Error(`${options.out} hoort bij een ander onderzoek of bij een eerdere evaluatie; begin in een nieuwe map`);
    return plan;
  }
  const plan: Plan = { source: resolve(options.source), evaluationSha256, cases: casesOf(evaluation) };
  await writeJson(path, plan);
  return plan;
}

async function goOn(options: RepairsOptions): Promise<string> {
  const { source: run, out, say } = options;
  const evaluationPath = join(run, "evaluation.json");
  if (!existsSync(evaluationPath)) throw new Error(`${run} heeft geen evaluation.json; oplossingen horen bij een afgerond onderzoek`);
  const known = await pagesToTry(run, out);
  const evaluation = await readJson<Evaluation>(evaluationPath);
  const { cases } = await planOf(options, evaluation);
  const fit = cases.filter((entry) => entry.unfitNl === null);
  const measure = { atOnce: options.atOnce, ...(say ? { say } : {}) };
  const { neverOpen } = options;

  const groups = batches(fit);
  const confirmations = (await askAll<{ bevindingen: Confirmation[] }>("nagaan of elk gebrek er is", groups.map((group, at) => ({
    key: `nagaan-${at + 1}`,
    open: () => openDesk("loep-nagaan-", [SITE], async (dir) => {
      await siteOnDesk(run, dir, group);
      return confirmTask({ dir, run: SITE, cli: toolboxCli, cases: group, neverOpen });
    }),
    problems: (answer, desk) => confirmationProblems(answer, group, (entry) => observationsOn(join(desk.dir, SITE), entry.urls)),
    without: (whyNl) => ({ bevindingen: group.map(({ id }) => ({ id, klopt: "kan niet bepalen" as const, waaromNl: `Geen agent gaf een geldig antwoord: ${whyNl.slice(0, 200)}`, waarneming: [] })) }),
  })), options)).flatMap((answer) => answer.bevindingen);
  const confirmed = fit.filter((entry) => confirmations.some((answer) => answer.id === entry.id && answer.klopt === "ja"));

  // Every page of the sample: all good repairs together are held against this, and so is each repair on its own pages.
  const [before, after] = [join(out, WITHOUT), join(out, WITHOUT_AGAIN)];
  await measureOnce(before, () => measureVersion(run, before, known, null, { ...measure, record: true }));
  const received = join(before, RECEIVED_DIR);
  const texts = new Map(receivedIn(received).map(({ url, file }) => [url, readFileSync(join(received, file), "utf8")]));

  const last = new Map<string, TriedRepair & { dir: string }>();
  const attempts = new Map<string, number>();
  const none: RepairAnswer["geenOplossing"] = [];
  const origin = siteOriginOfRun(run);
  const atOnce = origin !== null && isLocalHost(new URL(origin).hostname) ? LOCAL_LANES : 1;
  for (let round = 1; round <= ROUNDS; round++) {
    const open = confirmed.filter((entry) => (round === 1 ? true : last.has(entry.id) && !isGood(last.get(entry.id)!)));
    if (open.length === 0) break;
    const earlier = new Map<string, Earlier>([...last].map(([id, tried]) => [id, { repair: tried.repair, whyNl: whyNotNl(tried) }]));
    const written = await askAll<RepairAnswer>(round === 1 ? "oplossingen schrijven" : "een tweede oplossing schrijven waar de eerste niet goed was", batches(open).map((group, at) => ({
      key: `oplossen-${round}-${at + 1}`,
      open: () => openDesk("loep-oplossen-", [SITE], async (dir) => {
        await siteOnDesk(run, dir, group);
        cpSync(received, join(dir, RECEIVED_DIR), { recursive: true });
        return repairTask({ dir, run: SITE, received: RECEIVED_DIR, cli: toolboxCli, cases: group, earlier, neverOpen });
      }),
      problems: (answer) => repairProblems(answer, group, texts),
      without: (whyNl) => ({ oplossingen: [], geenOplossing: [{ voor: group.map((entry) => entry.id), waaromNl: `Geen agent schreef een oplossing die past: ${whyNl.slice(0, 200)}` }] }),
    })), options);
    for (const entry of written.flatMap((answer) => answer.geenOplossing)) {
      // With an earlier repair that was not good there is something to say about it already.
      const fresh = entry.voor.filter((id) => !last.has(id));
      if (fresh.length > 0) none.push({ ...entry, voor: fresh });
    }
    const repairs: NamedRepair[] = mergeSame(written.flatMap((answer) => answer.oplossingen)).map((repair, at) => {
      const naam = `${round}-${String(at + 1).padStart(2, "0")}-${repair.naam}`;
      return { ...repair, naam, dir: join(out, REPAIRS_DIR, naam), urls: pagesFor(repair, cases, known) };
    });
    await lanes(atOnce, repairs, (repair) => {
      const dir = join(repair.dir, WITH);
      return measureOnce(dir, () => measureVersion(run, dir, repair.urls, changeOf(repair), measure));
    });
    // What differs between this one and the first, the site does by itself.
    await measureOnce(after, () => measureVersion(run, after, known, null, measure));
    for (const repair of repairs) if (!existsSync(join(repair.dir, COMPARISON_FILE))) await finishTrial(repair.dir, [before, after], changeOf(repair), findingOf(repair, cases));
    await judgeAll("beoordelen of het gebrek weg is", repairs.map((repair) => repair.dir), options);
    for (const { dir, urls, ...repair } of repairs) {
      const tried = { repair, urls, dir, comparison: await readJson<TrialComparison>(join(dir, COMPARISON_FILE)), judgement: await judgementIn(dir), inAll: null };
      for (const id of repair.voor) {
        last.set(id, tried);
        attempts.set(id, (attempts.get(id) ?? 0) + 1);
      }
    }
  }

  const tried = [...new Set(last.values())];
  const all = await tryTogether(tried.filter(isGood), { options, cases, known, texts, without: [before, after] });
  const overview = join(out, OVERVIEW_FILE);
  await writeFileAtomic(overview, overviewMarkdown({ site: { name: evaluation.site.name, baseUrl: evaluation.site.baseUrl }, evaluatedAt: evaluation.evaluatedAt, cases, confirmations, tried: tried.map((entry) => ({ ...entry, inAll: all?.judgements.get(entry.repair.naam) ?? null })), attempts, none, all }));
  return overview;
}

/** All good repairs in one change, measured on every page, and each judged again with the others there too. Null when there are not two. */
async function tryTogether(good: readonly (TriedRepair & { dir: string })[], { options, cases, known, texts, without }: { options: RepairsOptions; cases: readonly RepairCase[]; known: readonly string[]; texts: ReadonlyMap<string, string>; without: string[] }): Promise<{ comparison: TrialComparison; names: string[]; leftOut: Together["leftOut"]; pages: number; judgements: Map<string, Judgement | null> } | null> {
  if (good.length < 2) return null;
  const { change, names, leftOut } = together(good.map((entry) => entry.repair), texts);
  const dir = join(options.out, ALL_DIR);
  await measureOnce(join(dir, WITH), () => measureVersion(options.source, join(dir, WITH), known, change, { atOnce: options.atOnce, ...(options.say ? { say: options.say } : {}) }));
  if (!existsSync(join(dir, COMPARISON_FILE))) await finishTrial(dir, without, change, `${names.length} oplossingen samen.`);
  const included = good.filter((entry) => names.includes(entry.repair.naam));
  // The same trial, seen from one defect: its pages, and the change with every repair in it.
  for (const { repair, urls } of included) {
    const own = join(dir, repair.naam);
    if (existsSync(join(own, FINDING_FILE))) continue;
    rmSync(own, { recursive: true, force: true });
    await trialRun(options.source, join(own, WITH), urls, { ...change, titleNl: NO_CHANGE.titleNl });
    copyFileSync(join(dir, COMPARISON_FILE), join(own, COMPARISON_FILE));
    await writeFileAtomic(join(own, FINDING_FILE), `${findingOf(repair, cases)}\n`);
  }
  await judgeAll("beoordelen of het gebrek ook weg is met alle oplossingen samen", included.map((entry) => join(dir, entry.repair.naam)), options);
  const judgements = new Map<string, Judgement | null>();
  for (const { repair } of included) judgements.set(repair.naam, await judgementIn(join(dir, repair.naam)));
  return { comparison: await readJson<TrialComparison>(join(dir, COMPARISON_FILE)), names, leftOut, pages: known.length, judgements };
}
