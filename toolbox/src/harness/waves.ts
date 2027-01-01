import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { bansNl, bansOfRun } from "../lib/bans.ts";
import { AGENTS_LOG, recordJudgedOn } from "../lib/judged-on.ts";
import { OWNER_ENV, ownerOfAgent, releaseSessionsOf } from "../session/client.ts";
import { agentArgs, choiceNl, dataHomeFor, finalTextOf, gateFor, isClaude, notReadyNl, programOf, regieEnvOf, sameChoice, secretValues, streamErrorsOf, toChoice, toolsUsed, type Choice, type RawChoice } from "./backend.ts";
import { ownFailureAnswerNl, ownFailureOf } from "./agent-errors.ts";
import { AGENT_LOGS_DIR, agentLogIn, openAgentLog, type AgentLog } from "./agent-log.ts";
import { fence, fenceNl, type Fence } from "./fence/fence.ts";
import { isFenceNote } from "./fence/relay.ts";
import { removeDataHome } from "./opencode-data.ts";
import { askModel, type Answer, type ProbeOptions } from "./probe.ts";
import { signalTree } from "./process.ts";
import { putAgent, startedNl, takeRun } from "./started.ts";
import { redact } from "./redact.ts";
import { homeDir, stateDir, statePath, toolboxCli, workflowFile } from "./paths.ts";
import { readStateOrThrow } from "./state.ts";

/*
 * The waves of an audit, started by loep and not by the agent: the workflow in
 * `onderzoek.workflow.js`, next to this file, is the source of truth for the rounds, the attempts and
 * the pauses, and this file gives it the four things its runtime needs (`args`, `agent`, `parallel`,
 * `log`) on top of the agent and the model of the run.
 *
 * The workflow used to run in the Workflow tool, which only Claude Code has. With these four, the same
 * script runs on every agent of `backend.ts`, so the choice of the agent no longer decides
 * whether a site can be audited at all.
 */

export interface WavesOptions {
  run: string;
  /** Agents at the same time; the workflow keeps its own default of three when this is absent. */
  atOnce?: number | null;
  /** The agent and the model of every task, as `choiceOfRun` gives them. */
  choice: Choice;
  /** A model per role (`walks=sonnet`), only on Claude Code; the workflow checks the roles and the names. */
  models?: Record<string, string> | null;
  /** What came of the question to a model; left out, the model is asked. */
  probe?: ((choice: Choice, options?: ProbeOptions) => Promise<Answer>) | undefined;
  /** Sites that no agent of this run may open. */
  neverOpen?: string[] | null;
  /** A person said to go on with what is left of the budget for sending. */
  sendingAccepted?: boolean | null;
  /** Every line of progress, for the terminal and for the log of the run. */
  log?: ((line: string) => void) | undefined;
}

interface AgentOptions {
  label?: string;
  phase?: string;
  model?: string | null;
  schema?: unknown;
  effort?: string;
  /** Everything the agent wrote, once its output closed: for the log of the agent in the run (agent-log.ts). */
  transcript?: (stdout: string, stderr: string, code: number | null) => void;
  /** Hears why an agent that failed by itself has no result; the answer then only says so. */
  ownFailure?: (reasonNl: string) => void;
  /** The folder the sessions of the agent run in, when that is not the run: a recheck has one of its own. */
  sessionsIn?: string;
  /** The folder of a comparison of two rounds, for an agent that makes one. */
  compares?: string;
  /** Folders in the run that are runs of their own, on which this agent holds its sessions. */
  versions?: string[] | undefined;
  /** What this agent may not read, besides what the fence hides from every agent. */
  hide?: string[] | undefined;
}

/**
 * The folder an agent works in: the work folder of the site, next to the run, as the regie has it. A run
 * outside the home of loep gets one in the state of loep too, because loep makes this folder a repository
 * and must not do that in a folder of somebody else.
 */
export function workDirFor(run: string): string {
  const inside = relative(homeDir(), dirname(run));
  const elsewhere = inside === "" || inside.startsWith("..") || isAbsolute(inside);
  if (!elsewhere) return join(stateDir(), inside);
  return join(stateDir(), ".elders", `${basename(dirname(run))}-${createHash("sha256").update(resolve(dirname(run))).digest("hex").slice(0, 8)}`);
}

const realPath = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

/**
 * The agent and the model for the waves of a run. A run of the harness keeps its own in the state, and
 * flags that say something else are refused: they would mix two models without anybody deciding to. A run
 * that the harness does not know has nothing written down, so there both flags are needed.
 */
export function choiceOfRun(run: string, given: Partial<RawChoice>, command = "waves"): Choice {
  const kept = keptChoice(run);
  if (kept !== null) {
    if (given.passEnv !== undefined) throw new Error("deze run is van het harnas en neemt pass-env uit de backlog; laat --pass-env weg");
    const asked: RawChoice = { ...kept, ...given };
    if (!sameChoice(kept, asked)) throw new Error(`deze run draait op ${choiceNl(kept)}, niet op ${choiceNl(asked)}; laat --agent, --model, --command en --images weg`);
    return kept;
  }
  if (given.agent === undefined || given.model === undefined) {
    throw new Error(`${command} heeft --agent en --model nodig: deze run is niet door het harnas gestart, en loep kiest zelf geen agent of model`);
  }
  return toChoice({ agent: given.agent, model: given.model, command: given.command ?? null, passEnv: given.passEnv ?? [], ...(given.images === undefined ? {} : { images: given.images }) });
}

/** What the harness started this run on, or null when it did not start it. */
export function keptChoice(run: string): Choice | null {
  // An unreadable state may well hold this run, so nothing else can stand in for what it says.
  const state = readStateOrThrow(statePath());
  const wanted = realPath(run);
  let kept: Choice | null = null;
  for (const site of Object.values(state.sites)) {
    if (site.run !== null && realPath(site.run) === wanted) {
      if (site.choice == null) throw new Error("het harnas startte deze run, maar loep weet niet waarop; begin een nieuwe run met --new");
      kept = site.choice;
    }
    for (const [earlier, choice] of Object.entries(site.earlierChoices ?? {})) {
      if (realPath(earlier) !== wanted) continue;
      if (choice === null) throw new Error("het harnas startte deze run, maar loep weet niet waarop; begin een nieuwe run met --new");
      kept ??= choice;
    }
  }
  return kept;
}

/** The instruction that turns an answer into the object the workflow asked for. */
function schemaPrompt(prompt: string, schema: unknown): string {
  return `${prompt}\n\nAntwoord met alleen één JSON-object dat aan deze vorm voldoet, zonder uitleg en zonder codeblok:\n${JSON.stringify(schema)}`;
}

/** The JSON in an answer: bare, or in a code block, or with a sentence around it. */
export function jsonIn(answer: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(answer);
  const candidates = [fenced?.[1], answer, answer.slice(answer.indexOf("{"), answer.lastIndexOf("}") + 1)];
  for (const candidate of candidates) {
    if (candidate === undefined || candidate.trim() === "") continue;
    try {
      return JSON.parse(candidate.trim());
    } catch {
      // The next form of the same answer.
    }
  }
  return null;
}

/**
 * The agents that are running, so a person who stops the waves stops them too: without that they keep
 * measuring the site, hold their sessions and write into the run after the person believes it stopped.
 */
const live = new Map<ChildProcess, ReturnType<typeof putAgent> | null>();

/** Somebody stopped the waves: nothing starts any more, and the process ends when its agents are gone. */
let stopping = false;

/** How long after the start of an agent loep puts down what its start script started, also a slow script. */
const FAMILY_MS = [2_000, 15_000];

/** A start script can pass a Ctrl-C on to the waves, so a second one this soon is the same one. */
const SAME_SIGNAL_MS = 1_000;

/**
 * Agents that a signal ended a moment ago. A Ctrl-C or a closed terminal reaches the whole group, and
 * the waves can hear the agent close before they hear the signal themselves. What its start script left
 * behind, such as a tunnel, then has to stop with the waves all the same (#901).
 */
const ending = new Set<ReturnType<typeof putAgent>>();

/** How long a stop still reaches what an agent that a signal ended left behind. */
const ENDING_MS = 2_000;

/** For lines that nobody reads any more. One function, so more waves in one process do not add up. */
const unread = (): void => {};

/** How long stopped waves wait for their agents; those that take longer are put down, as the waves themselves are. */
const STOP_MS = 60_000;

/**
 * Pacing of an agent that stopped on a busy database. Eight opencode processes that started at once all wrote
 * into the same SQLite database of opencode, and one of them could stop with "database is locked" before it did
 * anything (#900). Each process has a database of its own now (opencode-data.ts), and opencode keeps no other
 * SQLite file in a folder they share: the cache and the state hold files and lock folders. So agents start at
 * once, as many as the workflow asks for. An agent that still stops on its own busy database before it did
 * anything starts again after a pause, without that counting as anything. Tests set shorter times.
 */
export const pacing = { busyPauseMs: 5_000, busyRestarts: 3 };

/** What a busy or locked SQLite database says, in the words of SQLite and of the drivers above it. */
const DATABASE_BUSY = /database is locked|database table is locked|database is busy|SQLITE_BUSY|SQLITE_LOCKED/i;

/**
 * Whether an opencode agent stopped on its own busy database before it did anything. Only its errors are read:
 * stderr and the error events of its stream, not the output of its tools, where a page or a log can say the same
 * words. And only an agent that used no tool: one that walked the site may have sent a form or opened a session,
 * and starting it again would do that twice. Such an agent fails as before, and the workflow decides.
 */
export function stoppedOnBusyDatabase(choice: Choice, stdout: string, stderr: string): boolean {
  if (isClaude(choice.agent)) return false;
  if (toolsUsed(stdout).length > 0) return false;
  return DATABASE_BUSY.test(`${stderr}\n${streamErrorsOf(stdout)}`);
}

/** How one start of an agent ended: its answer, or null, with the exit code and the last line of its errors. */
interface Ended {
  answer: string | null;
  code: number | null;
  last: string;
  busy: boolean;
  /** Why the agent stopped through a fault of its own, such as a context that ran full, or null (#915). */
  own: string | null;
}

/**
 * One agent: one question, one answer, nothing kept. An agent that exited with a non-zero code, or whose
 * stream holds an error of the model, has no answer: the promise rejects, and the workflow counts it as
 * no attempt instead of a failed one, so its task comes back in the next round. An agent that stopped on
 * a busy database starts again first, a few times, and the workflow never hears of it (#900). An agent that
 * stopped through a fault of its own, such as a context that ran full, gets an answer that says so, and the
 * workflow counts it as an attempt without a result (#915).
 */
export async function runAgent(choice: Choice, prompt: string, options: AgentOptions, cwd: string, run: string, log: (line: string) => void = unread): Promise<string> {
  const program = programOf(choice);
  // Here and nowhere else: every agent starts through this function, whoever wrote its task.
  const bans = bansNl(bansOfRun(run));
  const asked = bans === "" ? prompt : `${bans}\n\n${prompt}`;
  for (let restarts = 0; ; restarts++) {
    // Never settled: the process ends as soon as the agents that run are gone.
    if (stopping) return new Promise(() => {});
    // The request gate may have stopped after an hour without work, or never started on this machine.
    await gateFor(choice);
    // startAgent puts the process in `live` before it returns.
    const owner = ownerOfAgent(randomUUID());
    let ended: Ended;
    try {
      ended = await startAgent(choice, asked, options, cwd, run, owner);
    } finally {
      // An agent that is gone cannot stop its session, and the next agent needs the place (#972).
      const left = await releaseSessionsOf(options.sessionsIn ?? run, owner);
      if (left.length > 0) log(`${options.label ?? "agent"}: sessie ${left.join(", ")} stond nog open en is gestopt`);
    }
    // A context that ran full or a limit of turns is the agent, not the model: an attempt without a result (#915).
    if (ended.own !== null) {
      options.ownFailure?.(ended.own);
      return ownFailureAnswerNl(ended.own);
    }
    if (ended.answer !== null && ended.code === 0) return ended.answer;
    if (ended.busy && restarts < pacing.busyRestarts && !stopping) {
      log(`${options.label ?? "agent"}: ${program} vond zijn database bezet, opnieuw over ${Math.round(pacing.busyPauseMs / 1000)}s (${restarts + 1} van ${pacing.busyRestarts}); dit telt niet als poging`);
      await new Promise((resolve) => setTimeout(resolve, pacing.busyPauseMs));
      continue;
    }
    const why = ended.last === "" ? "" : `: ${ended.last}`;
    throw new Error(`${program} gaf geen antwoord (code ${String(ended.code)})${why}`);
  }
}

/** One start of the program of an agent, until its output closes. */
function startAgent(choice: Choice, prompt: string, options: AgentOptions, cwd: string, run: string, owner: string): Promise<Ended> {
  const program = programOf(choice);
  return new Promise((resolve, reject) => {
    // The model of the run, unless a person gave this role another one with --models. Only the command line
    // gets that one: a start command can pick its key by the model, and that stays the model of the run.
    const own = typeof options.model === "string" ? { ...choice, model: options.model } : choice;
    // A data folder of its own for opencode, which goes once the agent is gone (opencode-data.ts).
    let dataHome: string | null;
    let fenced: Fence;
    try {
      dataHome = dataHomeFor(choice, run);
    } catch (error) {
      return reject(new Error(`${program} start niet: ${error instanceof Error ? error.message : String(error)}`));
    }
    try {
      const env = { ...regieEnvOf(choice, process.env, dataHome), [OWNER_ENV]: owner };
      fenced = fence(env, { agent: choice.agent, model: own.model, role: "agent", run, cwd, recheck: options.sessionsIn, compares: options.compares, versions: options.versions, hide: options.hide });
    } catch (error) {
      if (dataHome !== null) removeDataHome(dataHome);
      return reject(error instanceof Error ? error : new Error(String(error)));
    }
    const child = spawn(program, agentArgs(own, prompt, run), {
      cwd,
      env: fenced.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let unplaced: Error | null = null;
    live.set(child, null);
    try {
      if (child.pid !== undefined) live.set(child, putAgent(child.pid, run));
    } catch (error) {
      // An agent a stop cannot find must not run. The waves hear it once it is gone, so they do not end before it.
      unplaced = new Error(`de agent is niet vast te leggen en is gestopt: ${error instanceof Error ? error.message : String(error)}`);
      if (child.pid !== undefined) signalTree(child.pid, "SIGTERM");
    }
    // Before anybody can stop it: a Ctrl-C also reaches the start script, and when that is gone, nothing
    // leads to the agent under it any more (#790, review).
    const family = FAMILY_MS.map((ms) =>
      setTimeout(() => {
        try {
          live.get(child)?.putAll();
        } catch {
          // The agent itself is down; a stop tries this again.
        }
      }, ms).unref(),
    );
    let out = "";
    let err = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      out += chunk;
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      err += chunk;
    });
    const gone = (): void => {
      family.forEach((timer) => clearTimeout(timer));
      if (dataHome !== null) removeDataHome(dataHome);
      dataHome = null;
      fenced.close();
      // Not after a stop: that also ends a filter in a start script, which closes the output while the agent
      // still stops. What is in there then holds up the next waves until it is gone.
      const put = live.get(child);
      live.delete(child);
      if (stopping || put === null || put === undefined) return;
      // An agent that exited by itself is done. One that a signal ended may be the first sign of a stop: the
      // start script heard it before the waves did. That is also one that exits with 128 plus the signal, as a
      // shell does and an agent that handles the signal. The timer keeps the waves that long, so the stop still comes.
      if (child.signalCode === null && (child.exitCode ?? 0) <= 128) return put.leave();
      ending.add(put);
      setTimeout(() => {
        if (!ending.delete(put) || stopping) return;
        put.leave();
      }, ENDING_MS);
    };
    child.on("error", (error) => {
      gone();
      reject(new Error(`${program} start niet: ${error.message}`));
    });
    child.on("close", (code) => {
      gone();
      options.transcript?.(out, err, code);
      if (unplaced !== null) return reject(unplaced);
      const answer = finalTextOf(choice.agent, out);
      const last = redact(err.trim().split("\n").findLast((line) => !isFenceNote(line)) ?? "", secretValues(choice));
      resolve({ answer, code, last, busy: (answer === null || code !== 0) && stoppedOnBusyDatabase(choice, out, err), own: ownFailureOf(choice.agent, out, code) });
    });
  });
}

/**
 * The workflow file as a function of its four globals. The script returns its history, which a module
 * cannot do, so it runs as the body of an async function; the meta block at the top is a `const` here.
 */
export function workflowFunction(): (...values: unknown[]) => Promise<Record<string, unknown>> {
  const source = readFileSync(workflowFile, "utf8").replace(/^export const meta/m, "const meta");
  const AsyncFunction = Object.getPrototypeOf(async (): Promise<void> => {}).constructor as new (...args: string[]) => (...values: unknown[]) => Promise<Record<string, unknown>>;
  return new AsyncFunction("args", "agent", "parallel", "log", source);
}

/** The workflow's `agent()`, with one retry when it asked for a shape and the answer was not that shape. */
function agentFactory(choice: Choice, cwd: string, run: string, log: (line: string) => void, onUnrecorded: (error: Error) => void): (prompt: string, options?: AgentOptions) => Promise<unknown> {
  return async (prompt: string, options: AgentOptions = {}) => {
    // Nothing is recorded or said about an agent that does not start, and the workflow waits for the end.
    if (stopping) return new Promise(() => {});
    const label = options.label ?? "agent";
    const asked = options.schema === undefined ? prompt : schemaPrompt(prompt, options.schema);
    const started = Date.now();
    // Not for the agent that asks where the run stands: it judges nothing.
    if (options.phase !== "Stand") {
      try {
        recordJudgedOn(run, { agent: choice.agent, model: typeof options.model === "string" ? options.model : choice.model, images: true });
      } catch (error) {
        // No agent starts unrecorded. The workflow takes this for a failure of the model, so the caller hears what it is.
        const problem = new Error(`${AGENTS_LOG} in de run is niet bij te werken, dus er start geen agent: ${error instanceof Error ? error.message : String(error)}`);
        onUnrecorded(problem);
        throw problem;
      }
    }
    // The log of the agent in the run, as `audit agent` keeps it: OpenCode keeps no session after its process.
    let agentLog: AgentLog;
    try {
      agentLog = openAgentLog(agentLogIn(run, label, new Date()), choice, `# ${label}\n# opdracht\n${asked}`, log);
    } catch (error) {
      const problem = new Error(`het logboek van de agent is niet te maken in ${AGENT_LOGS_DIR} van de run, dus er start geen agent: ${error instanceof Error ? error.message : String(error)}`);
      onUnrecorded(problem);
      throw problem;
    }
    const logged = { ...options, transcript: agentLog.transcript };
    log(`${label} begint`);
    let answer: string;
    try {
      answer = await runAgent(choice, asked, logged, cwd, run, log);
      if (options.schema !== undefined && jsonIn(answer) === null) {
        log(`${label}: geen JSON in het antwoord, één nieuwe poging`);
        answer = await runAgent(choice, `${asked}\n\nJe vorige antwoord was geen JSON-object. Antwoord nu met alleen het JSON-object.`, logged, cwd, run, log);
      }
    } catch (error) {
      agentLog.ended({ error: error instanceof Error ? error.message : String(error) });
      throw error;
    }
    agentLog.ended({ answer });
    if (options.schema !== undefined) {
      const parsed = jsonIn(answer);
      if (parsed === null) {
        log(`${label} klaar in ${Math.round((Date.now() - started) / 1000)}s zonder JSON`);
        return null;
      }
      log(`${label} klaar in ${Math.round((Date.now() - started) / 1000)}s`);
      return parsed;
    }
    log(`${label} klaar in ${Math.round((Date.now() - started) / 1000)}s`);
    return answer;
  };
}

let listening = false;
let stopWrite: (line: string) => void = () => undefined;

/**
 * A person stops the waves, or one agent, with a signal: the agents that run stop with it, and the process ends
 * once they are gone, or after a minute. A second Ctrl-C does not wait.
 */
export function listenForStop(write: (line: string) => void): void {
  stopWrite = write;
  // Once for the process: of two listeners one would send the signal on, and the other would swallow it.
  if (listening) return;
  listening = true;
  const signals: NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];
  let stoppedAt = 0;
  const forward = (signal: NodeJS.Signals): void => {
    // loep stop sends its signal more than once, so only a second Ctrl-C means: do not wait.
    if (stopping && (signal !== "SIGINT" || Date.now() - stoppedAt < SAME_SIGNAL_MS)) return;
    const end = (): void => {
      for (const each of signals) process.off(each, forward);
      process.kill(process.pid, signal);
    };
    if (stopping) return end();
    stopping = true;
    stoppedAt = Date.now();
    const signalled = new Set<number>();
    for (const [child, put] of live) {
      // Before the signal: a start script can be gone while its agent still stops.
      try {
        put?.putAll();
      } catch {
        // The agent has to stop, also when that cannot be written down.
      }
      for (const one of child.pid === undefined ? [] : signalTree(child.pid, "SIGTERM")) signalled.add(one);
    }
    // Only now: looking these up takes time, and every agent has to hear the stop first.
    for (const put of [...live.values(), ...ending]) put?.stopPlaced(signalled);
    if (live.size > 0) {
      try {
        stopWrite(`gestopt; loep wacht hooguit een minuut tot ${live.size === 1 ? "de agent" : `de ${String(live.size)} agents`} klaar ${live.size === 1 ? "is" : "zijn"}${signal === "SIGINT" ? ". Na een seconde kun je met nog een Ctrl-C het wachten overslaan" : ""}`);
      } catch {
        // A log that fails must not hold up the stop.
      }
    }
    // Until their output closes, and not until they exit: an agent holds the output of a start script that is
    // gone. As long as the waves are there, no others begin on this run.
    const until = Date.now() + STOP_MS;
    const wait = (): void => {
      if (live.size === 0 || Date.now() >= until) end();
      else setTimeout(wait, 50);
    };
    wait();
  };
  for (const signal of signals) process.on(signal, forward);
}

/**
 * The workflow of the audit, run by loep. The file is a script for the Workflow tool: it has `args`,
 * `agent`, `parallel` and `log` in scope and returns its history. Wrapping it in a function with those
 * four as parameters runs it anywhere, without a copy of the rounds in a second language.
 */
export async function runWaves(options: WavesOptions): Promise<Record<string, unknown>> {
  // Without a run there is nothing two could work on, and the workflow itself says what is wrong.
  if (!existsSync(options.run)) return workWaves(options);
  // Two pools would take the same tasks and write the same files. Nothing is asked or started before this.
  const taken = await takeRun(options.run);
  if ("running" in taken) {
    throw new Error(
      taken.running.length === 0
        ? "op deze run starten op hetzelfde moment nog golven. Er is niets gestart. Draai dit commando over een minuut opnieuw; het begint alleen als er dan niets meer loopt"
        : `op deze run loopt nog ${startedNl(taken.running)}, van golven die al begonnen. Er is niets gestart. Draai dit commando over een paar minuten opnieuw; het begint pas als er niets meer loopt${taken.running.some(({ name }) => name === "waves") ? "" : ". Blijft hetzelfde proces staan, kijk dan wat het is. Het kan iets zijn dat een startscript liet draaien, zoals een tunnel. Stop het alleen als je dat zeker weet"}`,
    );
  }
  try {
    return await workWaves(options);
  } finally {
    taken.release();
  }
}

async function workWaves(options: WavesOptions): Promise<Record<string, unknown>> {
  // stderr, because the answer of the command is the history on stdout: a person reading along sees the
  // same lines, and whoever pipes the answer gets JSON and nothing else.
  // Whoever reads this can go first, as with `| head`. Node hides the first failed line only, and an error on
  // the next one would end the waves, also while they wait for their agents after a stop.
  process.stderr.off("error", unread).on("error", unread);
  // Nothing once somebody stopped the waves: the workflow then takes its stopped agents for an outage.
  const write = options.log ?? ((line: string): void => console.error(line));
  const log = (line: string): void => {
    if (!stopping) write(line);
  };
  const { choice } = options;
  if (!isClaude(choice.agent) && Object.keys(options.models ?? {}).length > 0) {
    throw new Error(`--models werkt alleen bij claude; op ${choice.agent} draait elke rol op het model van de run (${choice.model})`);
  }
  const roleModels = [...new Set(Object.values(options.models ?? {}))];
  if (roleModels.length > 0 && choice.command !== null && basename(choice.command) === "vlam-claude") {
    throw new Error("--models werkt niet met vlam-claude: dat script zet elke rol op het model van de run");
  }
  const missing = notReadyNl(choice);
  if (missing !== null) throw new Error(`de golven starten niet: ${missing}. loep kiest geen andere agent`);
  // Also for a run of the harness, which asked at its start: that can have been another version of loep, which
  // asked something else. What is recorded below says that every model here read a picture.
  let down: string | null = null;
  for (const model of new Set([choice.model, ...roleModels])) {
    const { problemNl, noAnswer } = await (options.probe ?? askModel)({ ...choice, model }, { run: options.run });
    if (problemNl === null) continue;
    const whyNl = `${choiceNl({ ...choice, model })} werkt niet: ${problemNl}`;
    // The model of the run can be busy or down. The workflow has a pause for that, and whoever runs the waves
    // knows it and tries again later. A model somebody just named for a role may as well be a typo.
    if (noAnswer !== true || roleModels.includes(model)) throw new Error(`de golven starten niet: ${whyNl}`);
    down = whyNl;
    break;
  }
  log(`golven op ${choiceNl(choice)}; ${fenceNl()}`);
  const cwd = workDirFor(options.run);
  // A run of the harness always has its work folder; one started by hand may not.
  mkdirSync(cwd, { recursive: true, mode: 0o700 });
  // A person stops the waves with a signal: the agents it started stop with it. Without this they are
  // reparented and keep measuring the site after the person believes the run stopped.
  listenForStop(write);
  const workflow = workflowFunction();
  const args = {
    cli: toolboxCli,
    run: options.run,
    ...(options.atOnce === null || options.atOnce === undefined ? {} : { atOnce: options.atOnce }),
    ...(options.models === null || options.models === undefined || Object.keys(options.models).length === 0 ? {} : { models: options.models }),
    ...(options.neverOpen === null || options.neverOpen === undefined || options.neverOpen.length === 0 ? {} : { neverOpen: options.neverOpen }),
    ...(options.sendingAccepted === true ? { sendingAccepted: true } : {}),
  };
  let unrecorded: Error | null = null;
  let history: Record<string, unknown>;
  try {
    history = await workflow(
      args,
      // With this error as its first answer, the workflow pauses as it does for any outage, and no agent starts.
      down === null ? agentFactory(choice, cwd, options.run, log, (error) => (unrecorded ??= error)) : () => Promise.reject(new Error(down)),
      (thunks: Array<() => Promise<unknown>>) => Promise.all(thunks.map((thunk) => thunk())),
      log,
    );
  } finally {
    // The last agents ended because somebody stopped the waves: that is no outcome and no error, and the
    // signal ends the process.
    if (stopping) await new Promise(() => {});
  }
  if (unrecorded !== null) throw unrecorded;
  return history;
}
