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
import type { Evaluation } from "../lib/evaluation.ts";
import type { Judgement, TrialDefect } from "../lib/judgement.ts";
import { siteOriginOfRun } from "../lib/login.ts";
import { RECEIVED_DIR, receivedIn } from "../lib/received.ts";
import { batches, casesOf, changeOf, confirmationProblems, confirmTask, isGood, mergeSame, overviewMarkdown, pagesFor, repairProblems, repairTask, together, whyNotNl, type Confirmation, type Earlier, type Overview, type Repair, type RepairAnswer, type RepairCase, type Together, type TriedRepair } from "../lib/repairs.ts";
import type { TrialComparison } from "../lib/trial.ts";
import { isLocalHost } from "../lib/writes.ts";
import { answerOf, askAgent, closeDesk, isAnswered, isBusy, keepDesk, leaveDesk, NoAnswer, openDesk, removeDesk, takeDesk, TASK_FILE, type AskOptions, type Desk } from "./desk.ts";
import { attemptsOf, judgeTrial, observationsOn } from "./judge-change.ts";
import { COMPARISON_FILE, DEFECTS_FILE, dropLinks, FINDING_FILE, finishTrial, JUDGEMENT_FILE, measureVersion, pagesToTry, trialRun, WITH, WITHOUT, WITHOUT_AGAIN } from "./try.ts";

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
  /** What to go on with when the agents answered and no answer holds. */
  without: (whyNl: string) => T;
}

/** What no agent may read: the bundle holds every change and every judgement, and the evaluation what was found. */
const hiddenOf = (options: RepairsOptions): string[] => [resolve(options.out), resolve(options.source)];

async function lanes<T>(count: number, items: readonly T[], work: (item: T) => Promise<void>): Promise<void> {
  const left = [...items];
  const ends = await Promise.allSettled(Array.from({ length: count }, async () => {
    for (let item = left.shift(); item !== undefined; item = left.shift()) {
      try {
        await work(item);
      } catch (error) {
        // Nothing new is taken up, and the others finish what they have: whoever starts again finds nobody at work here.
        left.length = 0;
        throw error;
      }
    }
  }));
  const failed = ends.find((end) => end.status === "rejected");
  if (failed) throw failed.reason;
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
        if (options.choice === null) leaveDesk(desk);
      } else if (options.choice !== null) takeDesk(desk);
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
          if (!isAnswered(desk)) await askAgent(desk, options.choice, { ...options, hide: hiddenOf(options) });
          const wrong = ask.problems(answerOf(desk), desk);
          if (wrong.length > 0) throw new Error(`het antwoord klopt niet: ${wrong.join("; ")}`);
        } catch (error) {
          failure = (error as Error).message;
          options.say?.(`${ask.key}: ${failure}`);
          const kept = join(dir, `${ask.key}-mislukt-${start}`);
          await keepDesk(desk, kept, options.say);
          rmSync(openPath, { force: true });
          // Without an answer nothing is known: the next start asks again.
          if (error instanceof NoAnswer && start === STARTS) throw new Error(`${ask.key}: ${failure.replaceAll(desk.dir, kept)}. Draai hetzelfde commando opnieuw als de agent weer werkt; wat klaar is, blijft staan`);
          continue;
        } finally {
          process.off("exit", onExit);
        }
      }
      closeDesk(desk);
      await writeJson(donePath, answerOf(desk));
      await keepDesk(desk, join(dir, ask.key), options.say);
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

/** In the folder of a trial for which no agent gave a judgement that holds: that it was asked often enough. */
const NO_JUDGE_FILE = "zonder-oordeel.json";

/** Judge the trials in these folders, each by an agent of its own. */
async function judgeAll(whatNl: string, dirs: readonly string[], options: RepairsOptions): Promise<void> {
  const [waiting, problems]: [string[], string[]] = [[], []];
  for (const dir of dirs) {
    for (let start = 1; start <= STARTS && ![JUDGEMENT_FILE, NO_JUDGE_FILE].some((name) => existsSync(join(dir, name))); start++) {
      const asked = attemptsOf(dir).length;
      try {
        const judged = await judgeTrial({ ...options, out: dir, hide: hiddenOf(options) });
        if (judged.state === "wacht") waiting.push(judged.task);
        if (judged.state !== "beoordeeld") break;
      } catch (error) {
        options.say?.((error as Error).message);
        if (error instanceof NoAnswer && start === STARTS) throw new Error(`${(error as Error).message}. Draai hetzelfde commando opnieuw als de agent weer werkt; wat klaar is, blijft staan`);
        if (options.choice !== null) {
          // Only an agent that was asked and gave no judgement counts; a lock or a full disk says nothing about the repair.
          if (attemptsOf(dir).length === asked) throw error;
          if (start === STARTS) await writeJson(join(dir, NO_JUDGE_FILE), { reasonNl: (error as Error).message });
          continue;
        }
        problems.push((error as Error).message);
        break;
      }
    }
  }
  if (waiting.length > 0 || problems.length > 0) throw new Waiting(whatNl, waiting, problems);
}

const judgementIn = async (dir: string): Promise<Judgement | null> => (existsSync(join(dir, JUDGEMENT_FILE)) ? readJson<Judgement>(join(dir, JUDGEMENT_FILE)) : null);

/** What an agent judges the repair on. Of more than one defect each is under its own id, because it answers for each. */
const findingOf = (repair: Repair, cases: readonly RepairCase[]): string => {
  const own = cases.filter((entry) => repair.voor.includes(entry.id));
  return own.map((entry) => (own.length > 1 ? `Bevinding ${entry.id}:\n\n${entry.findingNl}` : entry.findingNl)).join("\n\n");
};

/** Keep which defects a trial is for, so its agent answers for each of them on a page where it is. */
const writeDefects = (dir: string, repair: Repair, urls: readonly string[], cases: readonly RepairCase[]): Promise<string> =>
  writeJson(join(dir, DEFECTS_FILE), cases.filter((entry) => repair.voor.includes(entry.id)).map((entry): TrialDefect => ({ id: entry.id, urls: entry.pages.filter((url) => urls.includes(url)) })));

export async function repairAll(options: RepairsOptions): Promise<RepairsResult> {
  if (!existsSync(join(options.source, "evaluation.json"))) throw new Error(`${options.source} heeft geen evaluation.json; oplossingen horen bij een afgerond onderzoek`);
  const known = await pagesToTry(options.source, options.out);
  mkdirSync(options.out, { recursive: true });
  const lock = join(options.out, LOCK_FILE);
  if (!acquireLock(lock, null).ok) throw new Error(`aan ${options.out} werkt al een andere loep`);
  try {
    return { state: "klaar", overview: await goOn(options, known) };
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

/** Written once and then read: what a step decided may not come out differently at the next start. */
async function once<T>(path: string, make: () => T | Promise<T>): Promise<T> {
  if (!existsSync(path)) await writeJson(path, await make());
  return readJson<T>(path);
}

async function goOn(options: RepairsOptions, known: readonly string[]): Promise<string> {
  const { source: run, out, say } = options;
  const evaluation = await readJson<Evaluation>(join(run, "evaluation.json"));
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
  const before = join(out, WITHOUT);
  await measureOnce(before, () => measureVersion(run, before, known, null, { ...measure, record: true }));
  const received = join(before, RECEIVED_DIR);
  const texts = new Map(receivedIn(received).map(({ url, file }) => [url, readFileSync(join(received, file), "utf8")]));

  const last = new Map<string, Tried>();
  const attempts = new Map<string, number>();
  const none: Overview["none"] = [];
  const origin = siteOriginOfRun(run);
  const atOnce = origin !== null && isLocalHost(new URL(origin).hostname) ? LOCAL_LANES : 1;
  const plan = (round: number): string => join(out, `ronde-${round}.json`);
  for (let round = 1; round <= ROUNDS; round++) {
    const { groups: ids } = await once<{ groups: string[][] }>(plan(round), () => ({ groups: batches(round === 1 ? confirmed : confirmed.filter((entry) => last.has(entry.id) && !isGood(last.get(entry.id)!))).map((group) => group.map((entry) => entry.id)) }));
    if (ids.length === 0) break;
    const earlier = new Map<string, Earlier>([...last].map(([id, tried]) => [id, { repair: tried.repair, whyNl: whyNotNl(tried) }]));
    const written = await askAll<RepairAnswer & { noAgent?: boolean }>(round === 1 ? "oplossingen schrijven" : "een tweede oplossing schrijven waar de eerste niet goed was", ids.map((group, at) => {
      const own = group.map((id) => cases.find((entry) => entry.id === id)!);
      return {
        key: `oplossen-${round}-${at + 1}`,
        open: () => openDesk("loep-oplossen-", [SITE], async (dir) => {
          await siteOnDesk(run, dir, own);
          cpSync(received, join(dir, RECEIVED_DIR), { recursive: true });
          return repairTask({ dir, run: SITE, received: RECEIVED_DIR, cli: toolboxCli, cases: own, earlier, neverOpen });
        }),
        problems: (answer) => repairProblems(answer, own, texts, earlier),
        without: (whyNl) => ({ oplossingen: [], geenOplossing: [{ voor: group, waaromNl: `Geen agent schreef een oplossing die past: ${whyNl.slice(0, 200)}` }], noAgent: true }),
      };
    }), options);
    none.push(...written.flatMap((answer) => answer.geenOplossing.map((entry) => ({ ...entry, noAgent: answer.noAgent === true }))));
    const repairs: NamedRepair[] = mergeSame(written.flatMap((answer) => answer.oplossingen)).map((repair, at) => {
      const naam = `${round}-${String(at + 1).padStart(2, "0")}-${repair.naam}`;
      return { ...repair, naam, dir: join(out, REPAIRS_DIR, naam), urls: pagesFor(repair, cases, known, texts) };
    });
    await lanes(atOnce, repairs, (repair) => {
      const dir = join(repair.dir, WITH);
      return measureOnce(dir, () => measureVersion(run, dir, repair.urls, changeOf(repair), measure));
    });
    const uncompared = repairs.filter((repair) => !existsSync(join(repair.dir, COMPARISON_FILE)));
    if (uncompared.length > 0) {
      // Before and after them: what differs between those two, the site does by itself.
      const after = join(out, `${WITHOUT}-na-ronde-${round}`);
      await measureOnce(after, () => measureVersion(run, after, known.filter((url) => repairs.some((repair) => repair.urls.includes(url))), null, measure));
      for (const repair of uncompared) {
        await writeDefects(repair.dir, repair, repair.urls, cases);
        await finishTrial(repair.dir, [before, after], changeOf(repair), findingOf(repair, cases));
      }
    }
    await judgeAll("beoordelen of het gebrek weg is", repairs.map((repair) => repair.dir), options);
    for (const { dir, urls, ...repair } of repairs) {
      const tried: Tried = { repair, lastFor: [], urls, dir, comparison: await readJson<TrialComparison>(join(dir, COMPARISON_FILE)), judgement: await judgementIn(dir), inAll: null };
      for (const id of repair.voor) {
        last.set(id, tried);
        attempts.set(id, (attempts.get(id) ?? 0) + 1);
      }
    }
  }

  const tried = [...new Set(last.values())];
  for (const entry of tried) entry.lastFor = entry.repair.voor.filter((id) => last.get(id) === entry);
  const all = await tryTogether(tried.filter(isGood), { options, cases, known, texts, before });
  const overview = join(out, OVERVIEW_FILE);
  await writeFileAtomic(overview, overviewMarkdown({ site: { name: evaluation.site.name, baseUrl: evaluation.site.baseUrl }, evaluatedAt: evaluation.evaluatedAt, cases, confirmations, tried: tried.map((entry) => ({ ...entry, inAll: all?.judgements.get(entry.repair.naam) ?? null })), attempts, none, all }));
  return overview;
}

type Tried = TriedRepair & { dir: string };

/** All good repairs in one change, measured on every page, and each judged again with the others there too. Null when there is none. */
async function tryTogether(good: readonly Tried[], { options, cases, known, texts, before }: { options: RepairsOptions; cases: readonly RepairCase[]; known: readonly string[]; texts: ReadonlyMap<string, string>; before: string }): Promise<(NonNullable<Overview["all"]> & { judgements: Map<string, Judgement | null> }) | null> {
  if (good.length === 0) return null;
  const dir = join(options.out, ALL_DIR);
  mkdirSync(dir, { recursive: true });
  const { change, names, leftOut } = await once<Together>(join(dir, PLAN_FILE), () => together(good.map((entry) => entry.repair), texts));
  const measure = (name: string, own: typeof change | null): Promise<void> => measureOnce(join(dir, name), () => measureVersion(options.source, join(dir, name), known, own, { atOnce: options.atOnce, ...(options.say ? { say: options.say } : {}) }));
  if (!existsSync(join(dir, COMPARISON_FILE))) {
    await measure(WITH, change);
    await measure(WITHOUT_AGAIN, null);
    await finishTrial(dir, [before, join(dir, WITHOUT_AGAIN)], change, `${names.length} oplossingen samen.`);
  }
  const judgements = new Map<string, Judgement | null>();
  const included = good.filter((entry) => names.includes(entry.repair.naam));
  // One repair with no other beside it was judged already.
  if (included.length > 1) {
    // The same trial, seen from one repair: its pages, and the change with every repair in it.
    for (const { repair, urls } of included) {
      const own = join(dir, repair.naam);
      if (existsSync(join(own, FINDING_FILE))) continue;
      rmSync(own, { recursive: true, force: true });
      try {
        await trialRun(options.source, join(own, WITH), urls, change);
      } finally {
        dropLinks(join(own, WITH));
      }
      copyFileSync(join(dir, COMPARISON_FILE), join(own, COMPARISON_FILE));
      await writeDefects(own, repair, urls, cases);
      await writeFileAtomic(join(own, FINDING_FILE), `${findingOf(repair, cases)}\n`);
    }
    await judgeAll("beoordelen of het gebrek ook weg is met alle oplossingen samen", included.map((entry) => join(dir, entry.repair.naam)), options);
    for (const { repair } of included) judgements.set(repair.naam, await judgementIn(join(dir, repair.naam)));
  }
  return { comparison: await readJson<TrialComparison>(join(dir, COMPARISON_FILE)), names, leftOut, pages: known.length, judgements };
}
