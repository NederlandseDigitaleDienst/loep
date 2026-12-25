/**
 * The second half of `dev try`: an agent that did not write the change uses the site with and without it, and says
 * whether the problem is gone for a visitor. The measurements cannot say that (validatie/herstelproef).
 *
 * The two versions lie in a folder of their own outside the trial while the agent works. An agent that loep starts
 * cannot read the trial, the run it is about, or the files that say which version has the change: the fence hides
 * them. For an agent that somebody else starts there is only its task, which tells it not to look.
 */
import { randomInt } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { runOneAgent } from "../harness/agent.ts";
import type { Choice } from "../harness/backend.ts";
import { toolboxCli } from "../harness/paths.ts";
import { acquireLock, releaseLock } from "../harness/state.ts";
import { readJson, writeFileAtomic, writeJson } from "../lib/canonical.ts";
import { answerProblems, judgementOf, judgeTask, VERSIONS, type JudgeAnswer, type Judgement, type Made, type Version } from "../lib/judgement.ts";
import { CHANGE_FILE, CHANGE_LOG, editsSeen, NO_CHANGE, parseChange, type Change } from "../lib/change.ts";
import { draftOf, WORK_DIR } from "../lib/workdir.ts";
import type { TrialComparison } from "../lib/trial.ts";
import { sessionProcessRunning, stopAllSessions } from "../session/client.ts";
import { COMPARISON_FILE, dropLinks, FINDING_FILE, JUDGEMENT_FILE, sourceOfTrial, trialRun, WITH, writeProposal } from "./try.ts";

export const TASK_FILE = "opdracht.md";
export const ANSWER_FILE = "antwoord.json";

/** Where the two versions wait for an agent, and which of them has the change. */
export interface PreparedJudge {
  dir: string;
  changed: Version;
  urls: string[];
}

/** Two versions of the pages and the task for one agent. The order is left to chance, so no agent can learn it. */
export async function prepareJudge(options: { source: string; change: Change; urls: readonly string[]; findingNl: string; neverOpen?: readonly string[] | undefined; changed?: Version }): Promise<PreparedJudge> {
  // One folder deeper: the folder around a run is where its agent works, and that is not the temporary folder with everything of others.
  const around = mkdtempSync(join(tmpdir(), "loep-vergelijking-"));
  const dir = join(around, "zaak");
  const changed = options.changed ?? VERSIONS[randomInt(VERSIONS.length)]!;
  try {
    for (const version of VERSIONS) {
      await trialRun(options.source, join(dir, version), options.urls, version === changed ? { ...options.change, titleNl: NO_CHANGE.titleNl } : null, true);
      // The same files in both, so their names tell nothing and the fence can hide what is in them.
      if (version !== changed) await writeJson(join(dir, version, CHANGE_FILE), NO_CHANGE);
      writeFileSync(join(dir, version, CHANGE_LOG), "");
    }
    mkdirSync(join(dir, WORK_DIR));
    await writeFileAtomic(join(dir, TASK_FILE), judgeTask({ dir, cli: toolboxCli, findingNl: options.findingNl, urls: options.urls, neverOpen: options.neverOpen }));
  } catch (error) {
    // Nothing names this folder yet, and it links to the session of a person.
    rmSync(around, { recursive: true, force: true });
    throw error;
  }
  return { dir, changed, urls: [...options.urls] };
}

/** An answer of the server that says nothing about the page: it is down, refuses this visitor or asks for less. */
const noPage = (status: unknown): boolean => typeof status === "number" && (status >= 500 || [401, 403, 429].includes(status));

/** The observations of every session on a version that worked, on the site of the trial. After a page that did not come, nothing counts until another one is opened. */
export function observationsOn(versionDir: string, urls: readonly string[]): Map<string, { onPage: boolean }> {
  const root = join(versionDir, "observations");
  const found = new Map<string, { onPage: boolean }>();
  if (!existsSync(root)) return found;
  // A form or a script can add a question to the address; it is still the same page.
  const bare = (url: string): string => url.split(/[?#]/)[0]!;
  const pages = new Set(urls.map(bare));
  const origins = new Set(urls.map((url) => new URL(url).origin));
  for (const session of readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory())) {
    let failedAt: string | null = null;
    for (const name of readdirSync(join(root, session.name)).filter((file) => /^\d+\.json$/.test(file)).sort()) {
      const seen = JSON.parse(readFileSync(join(root, session.name, name), "utf8")) as { id?: string; command?: string; error?: unknown; page?: { url?: string } | null; result?: { status?: unknown } | null };
      const url = seen.page?.url;
      if (url === undefined) continue;
      if (noPage(seen.result?.status)) failedAt = url;
      else if (seen.command === "open" || url !== failedAt) failedAt = null;
      if (failedAt === null && seen.id && !seen.error && URL.canParse(url) && origins.has(new URL(url).origin)) found.set(seen.id, { onPage: pages.has(bare(url)) });
    }
  }
  return found;
}

/** The answer of the agent in the prepared folder, held against its observations; an error says what is wrong with it. */
export async function readJudgement(prepared: PreparedJudge, by: Judgement["by"]): Promise<Judgement> {
  const answer = await readJson<JudgeAnswer>(draftOf(prepared.dir, ANSWER_FILE));
  const made = Object.fromEntries(VERSIONS.map((version) => [version, observationsOn(join(prepared.dir, version), prepared.urls)])) as unknown as Record<Version, Made>;
  const problems = answerProblems(answer, made);
  if (problems.length > 0) throw new Error(`het antwoord van de agent klopt niet: ${problems.join("; ")}`);
  // The site can have changed since it was measured, and then both versions were the site as it is.
  const changedDir = join(prepared.dir, prepared.changed);
  const seen = editsSeen(changedDir, parseChange(readFileSync(join(changedDir, CHANGE_FILE), "utf8"), CHANGE_FILE));
  if (seen.missed > 0 || seen.made === 0) throw new Error("de wijziging paste niet meer op wat de site stuurt toen de agent keek, dus het oordeel gaat er niet over");
  const judgement = judgementOf(answer, prepared.changed, by);
  if (seen.notAsked > 0) judgement.uncheckedNl.push(`${seen.notAsked} van de ${seen.made + seen.notAsked} aanpassingen; de agent opende geen pagina die ze gebruikt.`);
  return judgement;
}

/** The files of the two versions that say which has the change. */
const TELLING = VERSIONS.flatMap((version) => [CHANGE_FILE, CHANGE_LOG].map((name) => join(version, name)));

/** Take away the folder an agent worked in. */
const removePrepared = (prepared: PreparedJudge): void => rmSync(dirname(prepared.dir), { recursive: true, force: true });

const isAnswered = (prepared: PreparedJudge): boolean => existsSync(draftOf(prepared.dir, ANSWER_FILE));

/** Start an agent of its own on the task, and wait for its answer. */
async function runJudge(prepared: PreparedJudge, choice: Choice, options: Pick<JudgeTrialOptions, "neverOpen" | "say" | "run"> & { hide: string[] }): Promise<Judgement> {
  const { answer, error, logFile } = await (options.run ?? runOneAgent)({ run: prepared.dir, task: join(prepared.dir, TASK_FILE), choice, neverOpen: options.neverOpen ?? [], log: options.say, versions: VERSIONS.map((version) => join(prepared.dir, version)), hide: [...TELLING.map((path) => join(prepared.dir, path)), ...options.hide] });
  // An agent that wrote its answer and then stopped with an error did judge: its word is not thrown away for another try.
  if (!isAnswered(prepared)) throw new Error(`${error !== null ? `de agent gaf geen antwoord: ${error}` : `de agent schreef geen antwoord en zei: ${(answer ?? "").slice(0, 300)}`}. Het logboek staat in ${logFile}`);
  return readJudgement(prepared, { agent: choice.agent, model: choice.model });
}

/** Stop what still runs on the two versions and keep them with the trial, without the session of a person. */
async function keepJudge(prepared: PreparedJudge, to: string, say: (line: string) => void): Promise<void> {
  for (const version of VERSIONS) dropLinks(join(prepared.dir, version));
  for (const version of VERSIONS) await stopAllSessions(join(prepared.dir, version)).catch((error: Error) => say(`een sessie op ${version} stopte niet: ${error.message}`));
  await writeJson(join(prepared.dir, "volgorde.json"), { changed: prepared.changed });
  cpSync(prepared.dir, to, { recursive: true });
  chmodSync(to, 0o700);
  removePrepared(prepared);
}

/** In the folder of the trial, while an agent is at work: where its two versions are. The task does not name this place. */
const PREPARED_FILE = "beoordelaar.json";
/** Beside an attempt that gave no judgement: why not. */
const NO_JUDGEMENT_FILE = "geen-oordeel.json";
const LOCK_FILE = "beoordelaar.lock";

export interface JudgeTrialOptions {
  /** The folder of the trial, as `dev try --out` made it. */
  out: string;
  /** The agent loep starts, or null: then the task waits for one that somebody else starts, such as a subagent. */
  choice: Choice | null;
  neverOpen?: string[] | undefined;
  say?: ((line: string) => void) | undefined;
  run?: typeof runOneAgent | undefined;
}

export type JudgeTrialResult = { state: "beoordeeld"; judgement: Judgement } | { state: "wacht"; task: string; busy: boolean } | { state: "overgeslagen"; reasonNl: string };

/** The attempts before this one, with why each gave no judgement; null for one that did. */
function attemptsOf(out: string): (string | null)[] {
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
  if (existsSync(join(out, JUDGEMENT_FILE)) || earlier.includes(null)) throw new Error(`${out} is al beoordeeld; een proef krijgt één oordeel. Probeer een andere oplossing in een nieuwe proef`);
  const { outcome } = await readJson<TrialComparison>(join(out, COMPARISON_FILE));
  if (outcome === "niet toegepast" || outcome === "niet gemeten") return { state: "overgeslagen", reasonNl: `de uitkomst van de meting is "${outcome}", dus er is niets te beoordelen` };
  const preparedPath = join(out, PREPARED_FILE);
  let prepared = existsSync(preparedPath) ? await readJson<PreparedJudge>(preparedPath) : null;
  if (prepared === null || !existsSync(prepared.dir)) {
    const trial = join(out, WITH);
    const source = await sourceOfTrial(out);
    const { items } = await readJson<{ items: { url: string }[] }>(join(trial, "sample.json"));
    prepared = await prepareJudge({ source, change: parseChange(readFileSync(join(trial, CHANGE_FILE), "utf8"), CHANGE_FILE), urls: items.map((item) => item.url), findingNl: readFileSync(join(out, FINDING_FILE), "utf8"), neverOpen: options.neverOpen });
    await writeJson(preparedPath, prepared);
  }
  const { dir } = prepared;
  // An agent somebody else started works in these folders as long as one of its sessions runs; its answer may not be whole yet.
  const busy = (await Promise.all(VERSIONS.map((version) => sessionProcessRunning(join(dir, version))))).includes(true);
  if (busy || (!isAnswered(prepared) && choice === null)) return { state: "wacht", task: join(dir, TASK_FILE), busy };
  if (isAnswered(prepared)) {
    try {
      JSON.parse(readFileSync(draftOf(dir, ANSWER_FILE), "utf8"));
    } catch (error) {
      throw new Error(`${draftOf(dir, ANSWER_FILE)} is geen geldige JSON: ${(error as Error).message}. Laat de agent die het schreef dat herstellen, zonder iets aan zijn oordeel te veranderen`);
    }
  }
  // A stop while the agent works ends this process without the lines below: then nothing may stay that links to the session of a person.
  const current = prepared;
  const onExit = (): void => {
    for (const version of VERSIONS) dropLinks(join(dir, version));
    if (isAnswered(current)) return;
    removePrepared(current);
    rmSync(preparedPath, { force: true });
  };
  process.on("exit", onExit);
  const kept = join(out, `beoordeling-${earlier.length + 1}`);
  let judgement: Judgement | null = null;
  let failure: Error | null = null;
  try {
    judgement = isAnswered(prepared) ? await readJudgement(prepared, null) : await runJudge(prepared, choice!, { ...options, hide: [resolve(out), await sourceOfTrial(out)] });
  } catch (error) {
    failure = new Error((error as Error).message.replaceAll(dir, kept));
    await writeJson(join(dir, NO_JUDGEMENT_FILE), { reasonNl: (error as Error).message.replaceAll(dir, "").slice(0, 500) });
  } finally {
    process.off("exit", onExit);
  }
  await keepJudge(prepared, kept, options.say ?? (() => undefined));
  rmSync(preparedPath, { force: true });
  if (judgement === null) throw failure!;
  judgement.earlierNl = earlier.map(String);
  await writeJson(join(out, JUDGEMENT_FILE), judgement);
  await writeProposal(out);
  return { state: "beoordeeld", judgement };
}
