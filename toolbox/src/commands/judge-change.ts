/**
 * The second half of `dev try`: an agent that did not write the change uses the site with and without it, and says
 * whether the problem is gone for a visitor. The measurements cannot say that (validatie/herstelproef).
 *
 * The two versions lie in a folder of their own outside the trial while the agent works. An agent that loep starts
 * cannot read the trial, the run it is about, or the files that say which version has the change: the fence hides
 * them. For an agent that somebody else starts there is only its task, which tells it not to look.
 */
import { randomInt } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Choice } from "../harness/backend.ts";
import { toolboxCli } from "../harness/paths.ts";
import { acquireLock, releaseLock } from "../harness/state.ts";
import { readJson, writeJson } from "../lib/canonical.ts";
import { answerProblems, barePage, judgementOf, judgeTask, VERSIONS, type JudgeAnswer, type Judgement, type Made, type TrialDefect, type Version } from "../lib/judgement.ts";
import { CHANGE_FILE, CHANGE_LOG, editsSeen, NO_CHANGE, parseChange, type Change } from "../lib/change.ts";
import type { TrialComparison } from "../lib/trial.ts";
import { answerOf, askAgent, closeDesk, isAnswered, isBusy, keepDesk, leaveDesk, NoAnswer, openDesk, removeDesk, takeDesk, TASK_FILE, type AskOptions, type Desk } from "./desk.ts";
import { COMPARISON_FILE, DEFECTS_FILE, FINDING_FILE, JUDGEMENT_FILE, sourceOfTrial, trialRun, WITH, writeProposal } from "./try.ts";

/** Where the two versions wait for an agent, and which of them has the change. */
export interface PreparedJudge extends Desk {
  changed: Version;
  urls: string[];
  defects: TrialDefect[];
}

/** Two versions of the pages and the task for one agent. The order is left to chance, so no agent can learn it. */
export async function prepareJudge(options: { source: string; change: Change; urls: readonly string[]; findingNl: string; neverOpen?: readonly string[] | undefined; changed?: Version; defects?: TrialDefect[] }): Promise<PreparedJudge> {
  const defects = options.defects ?? [];
  const changed = options.changed ?? VERSIONS[randomInt(VERSIONS.length)]!;
  const desk = await openDesk("loep-vergelijking-", VERSIONS, async (dir) => {
    for (const version of VERSIONS) {
      await trialRun(options.source, join(dir, version), options.urls, version === changed ? { ...options.change, titleNl: NO_CHANGE.titleNl } : null, { blind: true });
      // The same files in both, so their names tell nothing and the fence can hide what is in them.
      if (version !== changed) await writeJson(join(dir, version, CHANGE_FILE), NO_CHANGE);
      writeFileSync(join(dir, version, CHANGE_LOG), "");
    }
    return judgeTask({ dir, cli: toolboxCli, findingNl: options.findingNl, urls: options.urls, neverOpen: options.neverOpen, defects });
  });
  return { ...desk, changed, urls: [...options.urls], defects };
}

/** An answer of the server that says nothing about the page: it is down, refuses this visitor or asks for less. */
const noPage = (status: unknown): boolean => typeof status === "number" && (status >= 500 || [401, 403, 429].includes(status));

/** The observations of every session on a version that worked, on the site of the trial. After a page that did not come, nothing counts until another one is opened. */
export function observationsOn(versionDir: string, urls: readonly string[]): Map<string, { onPage: boolean; page: string }> {
  const root = join(versionDir, "observations");
  const found = new Map<string, { onPage: boolean; page: string }>();
  if (!existsSync(root)) return found;
  const pages = new Set(urls.map(barePage));
  const origins = new Set(urls.map((url) => new URL(url).origin));
  for (const session of readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory())) {
    let failedAt: string | null = null;
    for (const name of readdirSync(join(root, session.name)).filter((file) => /^\d+\.json$/.test(file)).sort()) {
      const seen = JSON.parse(readFileSync(join(root, session.name, name), "utf8")) as { id?: string; command?: string; error?: unknown; page?: { url?: string } | null; result?: { status?: unknown } | null };
      const url = seen.page?.url;
      if (url === undefined) continue;
      if (noPage(seen.result?.status)) failedAt = url;
      else if (seen.command === "open" || url !== failedAt) failedAt = null;
      if (failedAt === null && seen.id && !seen.error && URL.canParse(url) && origins.has(new URL(url).origin)) found.set(seen.id, { onPage: pages.has(barePage(url)), page: barePage(url) });
    }
  }
  return found;
}

/** The answer of the agent in the prepared folder, held against its observations; an error says what is wrong with it. */
export async function readJudgement(prepared: PreparedJudge, by: Judgement["by"]): Promise<Judgement> {
  const answer = answerOf(prepared) as JudgeAnswer;
  const made = Object.fromEntries(VERSIONS.map((version) => [version, observationsOn(join(prepared.dir, version), prepared.urls)])) as unknown as Record<Version, Made>;
  const problems = answerProblems(answer, made, prepared.defects);
  if (problems.length > 0) throw new Error(`het antwoord van de agent klopt niet: ${problems.join("; ")}`);
  // The site can have changed since it was measured, and then both versions were the site as it is.
  const changedDir = join(prepared.dir, prepared.changed);
  const seen = editsSeen(changedDir, parseChange(readFileSync(join(changedDir, CHANGE_FILE), "utf8"), CHANGE_FILE));
  if (seen.missed > 0 || seen.made === 0) throw new Error("de wijziging paste niet meer op wat de site stuurt toen de agent keek, dus het oordeel gaat er niet over");
  const judgement = judgementOf(answer, prepared.changed, by, prepared.defects);
  if (seen.notAsked > 0) judgement.uncheckedNl.push(`${seen.notAsked} van de ${seen.made + seen.notAsked} aanpassingen; de agent opende geen pagina die ze gebruikt.`);
  return judgement;
}

/** The files of the two versions that say which has the change. */
const TELLING = VERSIONS.flatMap((version) => [CHANGE_FILE, CHANGE_LOG].map((name) => join(version, name)));

/** Start an agent of its own on the task, and wait for its answer. */
async function runJudge(prepared: PreparedJudge, choice: Choice, options: AskOptions): Promise<Judgement> {
  await askAgent(prepared, choice, { ...options, hide: [...TELLING.map((path) => join(prepared.dir, path)), ...(options.hide ?? [])] });
  return readJudgement(prepared, { agent: choice.agent, model: choice.model });
}

/** In the folder of the trial, while an agent is at work: where its two versions are. The task does not name this place. */
const PREPARED_FILE = "beoordelaar.json";
/** Beside an attempt that gave no judgement: why not. */
const NO_JUDGEMENT_FILE = "geen-oordeel.json";
const LOCK_FILE = "beoordelaar.lock";

export interface JudgeTrialOptions extends AskOptions {
  /** The folder of the trial, as `dev try --out` made it. */
  out: string;
  /** The agent loep starts, or null: then the task waits for one that somebody else starts, such as a subagent. */
  choice: Choice | null;
}

export type JudgeTrialResult = { state: "beoordeeld"; judgement: Judgement } | { state: "wacht"; task: string; busy: boolean } | { state: "overgeslagen"; reasonNl: string };

/** The attempts before this one, with why each gave no judgement; null for one that did. */
export function attemptsOf(out: string): (string | null)[] {
  return readdirSync(out)
    .filter((name) => /^beoordeling-\d+$/.test(name))
    .map((name) => join(out, name, NO_JUDGEMENT_FILE))
    .map((path) => (existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as { reasonNl: string }).reasonNl : null));
}

/**
 * Have a trial judged. Called again it goes on where it was: it reads the answer an agent left in the meantime. A trial
 * is judged once, because whoever may ask again until the answer pleases has no judge. An attempt without a judgement
 * that holds may be followed by another, and the proposal then says so.
 */
export async function judgeTrial(options: JudgeTrialOptions): Promise<JudgeTrialResult> {
  const lock = join(options.out, LOCK_FILE);
  if (!existsSync(join(options.out, COMPARISON_FILE)) || !existsSync(join(options.out, FINDING_FILE))) throw new Error(`${options.out} is geen afgeronde proef; die maak je met loep dev try --run <run> --change <bestand> --finding <bestand> --out <map>`);
  if (!acquireLock(lock, null).ok) throw new Error(`${options.out} wordt al beoordeeld door een andere loep`);
  try {
    return await judgeLocked(options);
  } finally {
    releaseLock(lock);
  }
}

async function judgeLocked(options: JudgeTrialOptions): Promise<JudgeTrialResult> {
  const { out, choice } = options;
  const earlier = attemptsOf(out);
  // After a stop right after the judgement the proposal does not have it yet.
  if (existsSync(join(out, JUDGEMENT_FILE))) await writeProposal(out);
  if (existsSync(join(out, JUDGEMENT_FILE)) || earlier.includes(null)) throw new Error(`${out} is al beoordeeld; een proef krijgt één oordeel. Probeer een andere oplossing in een nieuwe proef`);
  const { outcome } = await readJson<TrialComparison>(join(out, COMPARISON_FILE));
  if (outcome === "niet toegepast" || outcome === "niet gemeten") return { state: "overgeslagen", reasonNl: `de uitkomst van de meting is "${outcome}", dus er is niets te beoordelen` };
  const preparedPath = join(out, PREPARED_FILE);
  let prepared = existsSync(preparedPath) ? await readJson<PreparedJudge>(preparedPath) : null;
  if (prepared === null || !existsSync(prepared.dir)) {
    const trial = join(out, WITH);
    const source = await sourceOfTrial(out);
    const { items } = await readJson<{ items: { url: string }[] }>(join(trial, "sample.json"));
    prepared = await prepareJudge({ source, change: parseChange(readFileSync(join(trial, CHANGE_FILE), "utf8"), CHANGE_FILE), urls: items.map((item) => item.url), findingNl: readFileSync(join(out, FINDING_FILE), "utf8"), neverOpen: options.neverOpen, defects: existsSync(join(out, DEFECTS_FILE)) ? await readJson<TrialDefect[]>(join(out, DEFECTS_FILE)) : [] });
    await writeJson(preparedPath, prepared);
    if (choice === null) leaveDesk(prepared);
  }
  const { dir } = prepared;
  // An agent somebody else started works in these folders as long as one of its sessions runs; its answer may not be whole yet.
  const busy = await isBusy(prepared);
  if (busy || (!isAnswered(prepared) && choice === null)) return { state: "wacht", task: join(dir, TASK_FILE), busy };
  if (choice !== null) takeDesk(prepared);
  // Whoever wrote it may still put its form right; an agent of loep is gone, and its answer goes with the attempts.
  else answerOf(prepared);
  // A stop while the agent works ends this process without the lines below: then nothing may stay that links to the session of a person.
  const current = prepared;
  const onExit = (): void => {
    closeDesk(current);
    if (isAnswered(current)) return;
    removeDesk(current);
    rmSync(preparedPath, { force: true });
  };
  process.on("exit", onExit);
  const kept = join(out, `beoordeling-${earlier.length + 1}`);
  let judgement: Judgement | null = null;
  let failure: Error | null = null;
  try {
    judgement = isAnswered(prepared) ? await readJudgement(prepared, null) : await runJudge(prepared, choice!, { ...options, hide: [...(options.hide ?? []), resolve(out), await sourceOfTrial(out)] });
  } catch (error) {
    failure = new (error instanceof NoAnswer ? NoAnswer : Error)((error as Error).message.replaceAll(dir, kept));
    await writeJson(join(dir, NO_JUDGEMENT_FILE), { reasonNl: (error as Error).message.replaceAll(dir, "").slice(0, 500) });
  } finally {
    process.off("exit", onExit);
  }
  closeDesk(prepared);
  // Before the folder is moved: a stop in between may not cost a judgement that was given.
  if (judgement !== null) {
    judgement.earlierNl = earlier.map(String);
    await writeJson(join(out, JUDGEMENT_FILE), judgement);
    await writeProposal(out);
  }
  await writeJson(join(dir, "volgorde.json"), { changed: prepared.changed });
  await keepDesk(prepared, kept, options.say);
  rmSync(preparedPath, { force: true });
  if (judgement === null) throw failure!;
  return { state: "beoordeeld", judgement };
}
