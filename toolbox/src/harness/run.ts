import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { REGIE_USAGE_FILE } from "../lib/agent-usage.ts";
import { AGENT_LOGS_DIR } from "./agent-log.ts";
import { isFenceNote } from "./fence/relay.ts";
import { signalGroup } from "./process.ts";
import { programOf, backendOfLine, keepInTranscript, stepOf, transcriptText, type Choice } from "./backend.ts";
import { cliArgs, toolboxCli } from "./paths.ts";
import type { Question } from "./state.ts";

/*
 * The runner: start the regie, follow its stream, and say where it stopped. The regie runs for hours
 * and is silent for long stretches (a sweep, a phase with a hundred and fifty agents), so the runner
 * never kills it and never guesses from silence: it reports the last step it saw, and the outcome comes
 * from what is on disk (vraag.md, the seal) and from `pending` at the next start.
 */

export interface RegieResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  /** The last step the stream showed, for `status`. */
  step: string | null;
  /** A person stopped loep (Ctrl-C, a kill, a closed terminal): no next turn, no next site. */
  interrupted: boolean;
}

interface ContentBlock {
  type?: string;
  name?: string;
  input?: Record<string, unknown>;
}

export interface StartOptions {
  /** Which agent runs the regie: its stream is read in the words of that backend. */
  choice: Choice;
  args: string[];
  env: NodeJS.ProcessEnv;
  cwd: string;
  /** Every line of the stream, as it came in: the transcript of a run is the only way back into what happened. */
  transcript: string;
  onStep: (step: string) => void;
  /** The pid of the regie as soon as it runs: a loep that is killed leaves the regie behind. */
  onStart?: ((pid: number) => void) | undefined;
  /** A person stopped loep: called before the regie hears it, and again at every further signal. It must not throw. */
  onStop?: (() => void) | undefined;
}

export function startRegie(options: StartOptions): Promise<RegieResult> {
  return new Promise((resolve, reject) => {
    const command = programOf(options.choice);
    const child = spawn(command, options.args, { cwd: options.cwd, env: options.env, stdio: ["ignore", "pipe", "pipe"], detached: true });
    // A group of its own, so a stop also reaches an agent behind a start script, and the state can tell that
    // one still runs. It gets no Ctrl-C from the terminal, so `forward` passes every signal on.
    let step: string | null = null;
    let pending = "";
    let interrupted = false;
    // A handler on a signal means node no longer stops by itself, so the runner has to say that the
    // regie stopped because a person wanted it to; without that it reads as a half-done turn and the
    // next turn starts. Every signal counts, also a second Ctrl-C.
    const forward = (): void => {
      interrupted = true;
      // Not after the stream closes: a command that holds the output of the regie keeps it open (#797, review).
      options.onStop?.();
      // Without a pid there is nothing to stop, and pid 0 would hit the whole process group.
      if (child.pid !== undefined) signalGroup(child.pid, "SIGTERM");
    };
    const signals: NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];
    for (const signal of signals) process.on(signal, forward);
    const finish = (): void => {
      for (const signal of signals) process.off(signal, forward);
    };
    child.on("error", (error) => {
      finish();
      reject(new Error(`${command} start niet: ${error.message}`));
    });
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      pending += chunk;
      let index = pending.indexOf("\n");
      while (index >= 0) {
        const line = pending.slice(0, index);
        pending = pending.slice(index + 1);
        if (line.trim() !== "" && keepInTranscript(options.choice.agent, line)) {
          appendFileSync(options.transcript, `${line}\n`, { mode: 0o600 });
          const found = stepOf(options.choice.agent, line);
          // opencode says "started" at every step; a second one must not erase the step before it.
          if (found !== null && !(found === "gestart" && step !== null)) {
            step = found;
            options.onStep(found);
          }
        }
        index = pending.indexOf("\n");
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      for (const line of chunk.split("\n")) if (line.trim() !== "") appendFileSync(options.transcript, `# ${line}\n`, { mode: 0o600 });
    });
    child.on("close", (code, signal) => {
      finish();
      if (pending.trim() !== "") appendFileSync(options.transcript, `${pending}\n`, { mode: 0o600 });
      resolve({ code, signal, step, interrupted });
    });
    // Only now, with every handler in place: a state that cannot be written must not take the handlers
    // down with it. That would leave a regie nobody reads and nobody can stop, which is the orphan this
    // pid is meant to make visible.
    if (child.pid !== undefined) {
      try {
        options.onStart?.(child.pid);
      } catch (error) {
        try {
          appendFileSync(options.transcript, `# de pid van de regie niet bewaard: ${error instanceof Error ? error.message : String(error)}\n`, { mode: 0o600 });
        } catch {
          // There is nothing left to write the note to; the run goes on without it.
        }
      }
    }
  });
}

/** The question the regie left for a person, with the command it wants run; null when it left none. */
export function readQuestion(dir: string): Question | null {
  const path = join(dir, "vraag.md");
  if (!existsSync(path)) return null;
  const text = readFileSync(path, "utf8").trim();
  if (text === "") return null;
  const command = /```[a-z]*\n([\s\S]*?)```/.exec(text)?.[1]?.trim() ?? null;
  const textNl = text.replace(/```[a-z]*\n[\s\S]*?```/g, "").replace(/^#.*$/gm, "").trim();
  return { textNl, command };
}

/**
 * A run whose evidence is sealed and still matches its seal. The index alone is not enough: after an
 * answer of a person the run has to go through evaluate, render and seal again, and a regie that stops
 * halfway leaves the old index behind. `verify` recomputes every hash, which costs seconds on a run of
 * hours, and says whether the seal still covers what is there.
 */
export function isSealed(run: string): boolean {
  if (!existsSync(join(run, "evidence-index.json"))) return false;
  return spawnSync("node", cliArgs(toolboxCli, "verify", "--run", run), { stdio: "ignore" }).status === 0;
}

/**
 * What the run holds now: every file it wrote, by path and size, and the manifest without its step
 * log. A regie that ends her turn without a question or a seal is asked to go on, but not when the
 * run is the same as before: that is a regie that is stuck, and a second turn would only cost the
 * same minutes again. The modification time is no measure, because every touch counts as growth and
 * a regie that keeps rewriting the same file then looks busy until her turns are gone. The step log
 * is no measure either: a command that runs again is a step without a result. The rest of the
 * manifest does count, because a command like `audit purpose` writes there and nowhere else (#741).
 */
export function runSnapshot(run: string): string {
  if (!existsSync(run)) return "leeg";
  return `inhoud ${written(run)}`;
}

/**
 * What the run wrote: a new answer, observation or screenshot counts, a file that is written again
 * with the same length does not. The manifest counts without its step log: a step that came by is no
 * growth, a purpose that changed is (#741). The logs of the agents do not count either: every agent
 * writes one, also an agent that came back with nothing, and so does every turn of the regie.
 */
function written(run: string): string {
  const entries: string[] = [];
  const walk = (dir: string, prefix: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      const name = `${prefix}${entry.name}`;
      if (entry.isDirectory()) {
        if (name !== AGENT_LOGS_DIR) walk(path, `${name}/`);
      } else if (name === REGIE_USAGE_FILE) continue;
      else if (name === "manifest.json") entries.push(`${name}\u0000${manifestWithoutSteps(path)}`);
      else entries.push(`${name}\u0000${String(statSync(path).size)}`);
    }
  };
  walk(run, "");
  entries.sort();
  return createHash("sha256").update(entries.join("\n")).digest("hex").slice(0, 16);
}

/**
 * The manifest without the steps: a step says that a command ran, not what came of it, so a command
 * that runs in a circle would count as growth there. A file that cannot be read counts as unchanged
 * rather than as growth.
 */
function manifestWithoutSteps(path: string): string {
  try {
    const manifest = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    delete manifest["steps"];
    return JSON.stringify(manifest);
  } catch {
    return "onleesbaar";
  }
}

/** Shown as the last resort of `status`: the last lines of the transcript, without the JSON around them. */
export function lastWords(transcript: string, lines: number = 8): string[] {
  return readTranscript(transcript).slice(-lines);
}

/** What the transcript holds from this place on: one turn of the regie. */
export const transcriptSince = (transcript: string, from: number): string => (existsSync(transcript) ? readFileSync(transcript).subarray(from).toString("utf8") : "");

/**
 * The last thing an agent said on its error stream, from this place in the transcript on, or null. A regie that
 * stopped before its first step left nothing else to say why, such as a locked database (#962).
 */
export function lastErrorLine(transcript: string, from: number): string | null {
  const line = transcriptSince(transcript, from).split("\n").findLast((entry) => entry.startsWith("# ") && entry.slice(2).trim() !== "" && !isFenceNote(entry));
  return line === undefined ? null : line.slice(2).trim().slice(0, 160);
}

/**
 * The whole transcript as lines a person can read. The agent that wrote a line is read from the line itself, so
 * `loep log` and `loep status` work on a run of any backend, also one whose state was written before the choice.
 */
export function readTranscript(transcript: string): string[] {
  if (!existsSync(transcript)) return [];
  return readFileSync(transcript, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => (line.startsWith("# ") ? line.slice(2) : transcriptText(backendOfLine(line), line)))
    // A line that says nothing is no line: the step_finish of opencode (#748).
    .filter((line) => line !== "");
}
