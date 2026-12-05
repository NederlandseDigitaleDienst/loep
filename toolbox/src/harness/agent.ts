import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { TASK_FILES } from "../commands/instrument-tasks.ts";
import { AGENTS_LOG, recordJudgedOn } from "../lib/judged-on.ts";
import { RECHECKS_DIR } from "../lib/seal.ts";
import { maskText } from "../lib/secrets.ts";
import { choiceNl, notReadyNl, secretValues, type Choice } from "./backend.ts";
import { askModel, type Answer, type ProbeOptions } from "./probe.ts";
import { redact } from "./redact.ts";
import { workflowFile } from "./paths.ts";
import { listenForStop, runAgent, workDirFor } from "./waves.ts";

/*
 * One agent for one task file, started the way the waves start theirs (#902): with the agent and the model of
 * the run, the same configuration, and the same words around the task. The workflow has agents only for the
 * walks and the verdicts; the image review of the gate, the explorer, the weighing and the summary each need
 * one agent too. In Claude Code a subagent does that. Elsewhere this command does, and keeps a log in the run.
 */

/** The folder in a run that holds the log of every agent this command started. */
export const AGENT_LOGS_DIR = "agent-logs";

/**
 * The prompt the workflow gives an agent for a task file: `work(task)` of the workflow file, with its line about
 * the sites no agent may open. Read out of the file, so the two can never say something else.
 */
export function workPrompt(task: string, neverOpen: string[] = []): string {
  const source = readFileSync(workflowFile, "utf8");
  const never = /^const NEVER_OPEN =[\s\S]*?\n\n/m.exec(source)?.[0];
  const work = /^function work\(task\) \{[\s\S]*?\n\}\n/m.exec(source)?.[0];
  if (never === undefined || work === undefined) throw new Error(`in ${workflowFile} staan NEVER_OPEN en work(task) niet meer, dus loep kan de opdracht voor de agent niet maken`);
  return (new Function("neverOpen", "task", `${never}${work}return work(task)`) as (neverOpen: string[], task: string) => string)(neverOpen, task);
}

export interface OneAgentOptions {
  run: string;
  /** The task file, as `explore`, `gate`, `evaluate` or `summarize` named it. */
  task: string;
  /** The agent and the model, as `choiceOfRun` gives them. */
  choice: Choice;
  /** Sites that this agent may not open. */
  neverOpen?: string[] | null;
  /** What came of the question to the model; left out, the model is asked. */
  probe?: ((choice: Choice, options?: ProbeOptions) => Promise<Answer>) | undefined;
  /** Lines of progress, for the terminal. */
  log?: ((line: string) => void) | undefined;
}

export interface OneAgentResult {
  /** The final text of the agent, or null when it gave none. */
  answer: string | null;
  /** Why there is no answer, or null. */
  error: string | null;
  /** The log of this agent in the run. */
  logFile: string;
}

const inside = (folder: string, path: string): boolean => {
  const rel = relative(folder, path);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
};

/** Whether the task belongs to a recheck: that folder lies outside the seal, and so does the log of its agent. */
export const isRecheckTask = (run: string, task: string): boolean => inside(join(resolve(run), RECHECKS_DIR), resolve(task));

/**
 * Whether the task is a walk or a verdict, as the waves give them: the agent and the model of those go into
 * `agents.jsonl`, and the report says from that whether the measurement of this version holds (#794).
 */
export function isJudgedTask(run: string, task: string): boolean {
  const rel = relative(resolve(run), resolve(task)).split("\\").join("/");
  return Object.values(TASK_FILES).some((file) => {
    const [before, after] = file("\u0000").split("\\").join("/").split("\u0000") as [string, string];
    return rel.startsWith(before) && rel.endsWith(after) && rel.length > before.length + after.length && !rel.slice(before.length, rel.length - after.length).includes("/");
  });
}

/** Where the log of this start goes: beside the task of a recheck, else in the folder of the run for these logs. */
function logFileFor(run: string, task: string, at: Date): string {
  const stamp = at.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  if (isRecheckTask(run, task)) return join(dirname(task), `agent-${stamp}.log`);
  const name = (inside(run, task) ? relative(run, task) : basename(task)).replace(/\.md$/, "").replace(/[^A-Za-z0-9._-]+/g, "-");
  return join(run, AGENT_LOGS_DIR, `${stamp}-${name}.log`);
}

/**
 * Start one agent for one task file, and wait for it. The model is asked first to read a number in a picture,
 * as before the waves, so an agent of the gate that cannot see its screenshots never starts. Whatever the agent
 * wrote goes into a log in the run, without the secrets of its environment.
 */
export async function runOneAgent(options: OneAgentOptions): Promise<OneAgentResult> {
  const run = resolve(options.run);
  const task = resolve(options.task);
  const say = options.log ?? ((line: string): void => console.error(line));
  if (!existsSync(run)) throw new Error(`de run ${run} bestaat niet`);
  if (!existsSync(task) || !statSync(task).isFile()) throw new Error(`het opdrachtbestand ${task} bestaat niet`);
  const { choice } = options;
  const missing = notReadyNl(choice);
  if (missing !== null) throw new Error(`de agent start niet: ${missing}. loep kiest geen andere agent`);
  const { problemNl } = await (options.probe ?? askModel)(choice, { run });
  if (problemNl !== null) throw new Error(`de agent start niet: ${choiceNl(choice)} werkt niet: ${problemNl}`);
  // As the waves do: no walk or verdict starts without its agent and model written down first.
  if (isJudgedTask(run, task)) {
    try {
      recordJudgedOn(run, { agent: choice.agent, model: choice.model, images: true });
    } catch (error) {
      throw new Error(`${AGENTS_LOG} in de run is niet bij te werken, dus er start geen agent: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const logFile = logFileFor(run, task, new Date());
  mkdirSync(dirname(logFile), { recursive: true });
  const secrets = secretValues(choice);
  // The keys of the agent, and the secrets of the run as every file of a run is written: the log lies under the seal.
  const write = (text: string): void => {
    const clean = maskText(logFile, redact(text, secrets));
    appendFileSync(logFile, clean.endsWith("\n") ? clean : `${clean}\n`);
  };
  write(`# ${new Date().toISOString()} agent op ${choiceNl(choice)}\n# opdracht: ${task}`);
  say(`agent op ${choiceNl(choice)} voor ${task}; logboek in ${logFile}`);
  const cwd = workDirFor(run);
  mkdirSync(cwd, { recursive: true, mode: 0o700 });
  listenForStop(say);
  const started = Date.now();
  let starts = 0;
  try {
    const answer = await runAgent(
      choice,
      workPrompt(task, options.neverOpen ?? []),
      {
        label: basename(task),
        transcript: (stdout, stderr, code) => {
          starts += 1;
          write(`# start ${starts}: afsluitcode ${String(code)}\n# uitvoer\n${stdout}\n# fouten\n${stderr}`);
        },
      },
      cwd,
      run,
    );
    write(`# klaar in ${Math.round((Date.now() - started) / 1000)}s\n# eindtekst\n${answer}`);
    return { answer, error: null, logFile };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    write(`# geen antwoord na ${Math.round((Date.now() - started) / 1000)}s: ${message}`);
    return { answer: null, error: message, logFile };
  }
}
