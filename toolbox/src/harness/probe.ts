import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { finalTextOf, notReadyNl, probeArgs, programOf, regieEnvOf, secretValues, type Choice } from "./backend.ts";
import { stateDir } from "./paths.ts";
import { groupRuns, signalGroup } from "./process.ts";
import { redact } from "./redact.ts";

/*
 * Whether the agent and the model of a choice answer, asked with one short question before a run starts.
 * It goes the way a run goes: the same program, the same model and the same environment. So it finds a
 * missing key, a closed tunnel and a model that does not exist alike, whatever the provider is. Without
 * it, a run on a model that never answers waits for hours (#787).
 */

/** Longer than a model that is busy needs, and a lot shorter than a run. */
export const PROBE_MS = 120_000;

/** opencode calls a model it does not know an unexpected server error, which points nowhere. */
const HINT_NL = " (staat het model in de lijst van opencode models, en werkt de sleutel?)";

const QUESTION_NL = "Antwoord alleen met het woord klaar.";

/** An answer to this question is a line; an agent that writes more than this is not answering it. */
const MAX_OUTPUT = 2 ** 22;

/** How long the output may stay open once the script is gone or was stopped; a filter may still pass on the answer. */
const CLOSE_MS = 2_000;

const SIGNALS: NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];

/** The last thing an agent said about why it failed: its own error, or the last line it wrote. */
function reasonOf(stdout: string, stderr: string): string {
  for (const line of stdout.split("\n").reverse()) {
    try {
      const event = JSON.parse(line) as { type?: unknown; is_error?: unknown; result?: unknown; error?: { data?: { message?: unknown }; message?: unknown } };
      const said = event.type === "error" ? (event.error?.data?.message ?? event.error?.message) : event.is_error === true ? event.result : undefined;
      if (typeof said === "string" && said !== "") return said;
    } catch {
      // Not a line of the stream.
    }
  }
  return stderr.trim().split("\n").at(-1) ?? "";
}

export interface ProbeOptions {
  timeoutMs?: number | undefined;
  /** Stops the question. Without it, a signal to loep stops the question and then loep itself, as usual. */
  signal?: AbortSignal | undefined;
}

/**
 * Why the choice does not answer, in one line, or null when it does.
 *
 * The agent gets a process group of its own, and the whole group goes when the question ends, however it
 * ends. A start script often leaves the agent running as its child, and that one would keep a place at the
 * model taken. A group of its own gets no Ctrl-C from the terminal, so loep has to pass the stop on.
 */
export function probeProblemNl(choice: Choice, { timeoutMs = PROBE_MS, signal }: ProbeOptions = {}): Promise<string | null> {
  const notReady = notReadyNl(choice);
  if (notReady !== null) return Promise.resolve(notReady);
  if (signal?.aborted === true) return Promise.resolve("onderbroken");
  const cwd = stateDir();
  mkdirSync(cwd, { recursive: true, mode: 0o700 });
  return new Promise((resolve) => {
    const child = spawn(programOf(choice), probeArgs(choice, QUESTION_NL), { cwd, env: regieEnvOf(choice), stdio: ["ignore", "pipe", "pipe"], detached: true });
    let stdout = "";
    let stderr = "";
    let ended: string | null = null;
    // Only the group: once its leader is gone, that number alone could be another process.
    const killGroup = (): void => {
      if (child.pid !== undefined && groupRuns(child.pid)) signalGroup(child.pid, "SIGKILL");
    };
    // A process that left the group outlives the kill and can hold the output open for good. Closing it here
    // is what makes the limit a limit.
    let closing: NodeJS.Timeout | undefined;
    const closeSoon = (): void => {
      closing ??= setTimeout(() => {
        killGroup();
        child.stdout.destroy();
        child.stderr.destroy();
      }, CLOSE_MS);
    };
    const end = (whyNl: string): void => {
      ended ??= whyNl;
      killGroup();
      closeSoon();
    };
    const stop = (): void => end("onderbroken");
    const stopAll = (name: NodeJS.Signals): void => {
      stop();
      for (const each of SIGNALS) process.off(each, stopAll);
      process.kill(process.pid, name);
    };
    if (signal === undefined) for (const each of SIGNALS) process.on(each, stopAll);
    else signal.addEventListener("abort", stop, { once: true });
    const timer = setTimeout(() => end(`geen antwoord binnen ${Math.round(timeoutMs / 1000)} seconden`), timeoutMs);
    const finish = (problem: string | null): void => {
      killGroup();
      clearTimeout(timer);
      clearTimeout(closing);
      for (const each of SIGNALS) process.off(each, stopAll);
      signal?.removeEventListener("abort", stop);
      resolve(problem);
    };
    const keep = (text: string): void => {
      if (stdout.length + stderr.length + text.length > MAX_OUTPUT) end("de agent schrijft veel meer dan een antwoord");
    };
    child.stdout.setEncoding("utf8").on("data", (text: string) => {
      keep(text);
      if (ended === null) stdout += text;
    });
    child.stderr.setEncoding("utf8").on("data", (text: string) => {
      keep(text);
      if (ended === null) stderr += text;
    });
    child.on("error", (error: NodeJS.ErrnoException) => finish(`${programOf(choice)} start niet (${error.code ?? "onbekende fout"})`));
    // At the exit and not at the close: a child that the script left behind can hold the output open.
    child.on("exit", closeSoon);
    child.on("close", (code) => {
      if (ended !== null) return finish(ended);
      if (code === 0 && finalTextOf(choice.agent, stdout) !== null) return finish(null);
      // Redacted before it is cut, or half a key would no longer look like one. The sentence around it has a full stop of its own.
      const reason = redact(reasonOf(stdout, stderr), secretValues(choice)).slice(0, 300).replace(/[.\s]+$/, "");
      finish(`geen antwoord${reason === "" ? "" : `: ${reason}`}${choice.agent === "opencode" ? HINT_NL : ""}`);
    });
  });
}
