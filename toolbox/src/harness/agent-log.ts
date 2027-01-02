import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { maskText } from "../lib/secrets.ts";
import { choiceNl, secretValues, type Choice } from "./backend.ts";
import { fenceNl } from "./fence/fence.ts";
import { redact } from "./redact.ts";

/*
 * The log of one agent in a run: what it was asked, everything it wrote on every start, and how it ended. Every
 * agent that loep starts outside Claude Code keeps one, the agents of `audit waves` as well as the one of `audit
 * agent`: OpenCode keeps no session after its process is gone (opencode-data.ts), so this is the record of what
 * the agent said.
 */

/** The folder in a run that holds the log of every agent loep started for it. */
export const AGENT_LOGS_DIR = "agent-logs";

/** The time in the name of a log, to the second: 20261209T141530Z. */
export const logStamp = (at: Date): string => at.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");

/** The log in the folder of the run for these logs, with a name a file system takes. */
export const agentLogIn = (run: string, name: string, at: Date): string => join(run, AGENT_LOGS_DIR, `${logStamp(at)}-${name.replace(/[^A-Za-z0-9._-]+/g, "-")}.log`);

/** The agents that `audit agent` started on a task of the run ("weeg" for tasks/weeg/taak.md) since a moment, by their logs. A subagent of Claude Code leaves none. */
export function agentsSince(run: string, task: string, since: string): number {
  const dir = join(run, AGENT_LOGS_DIR);
  if (!existsSync(dir)) return 0;
  const from = logStamp(new Date(since));
  const ofTask = new RegExp(`^\\d{8}T\\d{6}Z-tasks-${task}-taak(?:-\\d+)?\\.log$`);
  return readdirSync(dir).filter((name) => ofTask.test(name) && name.slice(0, from.length) >= from).length;
}

export interface AgentLog {
  /** The file, which no other agent writes into. */
  file: string;
  /** Everything one start of the agent wrote, for `transcript` of `runAgent`. */
  transcript: (stdout: string, stderr: string, code: number | null) => void;
  /** The end: the final text of the agent, or why there is none. */
  ended: (outcome: { answer: string } | { error: string }) => void;
}

/**
 * Open the log of one agent at `wanted`, or beside it with a number when another agent of the same second has
 * that name. Throws when the folder cannot be made: no agent starts without its log. A write that fails later is
 * said once through `say` and never throws, because it comes from the end of a process, where an error would
 * end loep with the agents that still run.
 */
export function openAgentLog(wanted: string, choice: Choice, heading: string, say: (line: string) => void): AgentLog {
  mkdirSync(dirname(wanted), { recursive: true });
  let file = wanted;
  for (let n = 2; ; n++) {
    try {
      closeSync(openSync(file, "wx", 0o600));
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      file = wanted.replace(/\.log$/, `-${n}.log`);
    }
  }
  const secrets = secretValues(choice);
  let failed = false;
  // The keys of the agent, and the secrets of the run as every file of a run is written: the log lies under the seal.
  const write = (text: string): void => {
    try {
      const clean = maskText(file, redact(text, secrets));
      appendFileSync(file, clean.endsWith("\n") ? clean : `${clean}\n`);
    } catch (error) {
      if (failed) return;
      failed = true;
      try {
        say(`het logboek ${file} is niet bij te werken: ${error instanceof Error ? error.message : String(error)}`);
      } catch {
        // Nothing left to say it with.
      }
    }
  };
  let starts = 0;
  const transcript = (stdout: string, stderr: string, code: number | null): void => {
    starts += 1;
    write(`# start ${starts}: afsluitcode ${String(code)}\n# uitvoer\n${stdout}\n# fouten\n${stderr}`);
  };
  const opened = Date.now();
  const ended = (outcome: { answer: string } | { error: string }): void => {
    const seconds = Math.round((Date.now() - opened) / 1000);
    write("answer" in outcome ? `# klaar in ${seconds}s\n# eindtekst\n${outcome.answer}` : `# geen antwoord na ${seconds}s: ${outcome.error}`);
  };
  write(`# ${new Date().toISOString()} agent op ${choiceNl(choice)}\n# ${fenceNl()}\n${heading}`);
  return { file, transcript, ended };
}
