import { execFile } from "node:child_process";
import { mkdirSync } from "node:fs";
import { finalTextOf, missingProgramsNl, probeArgs, programOf, regieEnvOf, type Choice } from "./backend.ts";
import { stateDir } from "./paths.ts";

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

/** The last thing an agent said about why it failed: its own error, or the last line it wrote. */
function reasonOf(stdout: string, stderr: string): string {
  for (const line of stdout.split("\n").reverse()) {
    try {
      const event = JSON.parse(line) as { type?: unknown; is_error?: unknown; result?: unknown; error?: { data?: { message?: unknown }; message?: unknown } };
      const said = event.type === "error" ? (event.error?.data?.message ?? event.error?.message) : event.is_error === true ? event.result : undefined;
      if (typeof said === "string" && said !== "") return said.slice(0, 300);
    } catch {
      // Not a line of the stream.
    }
  }
  return (stderr.trim().split("\n").at(-1) ?? "").slice(0, 300);
}

/** Why the choice does not answer, in one line, or null when it does. */
export function probeProblemNl(choice: Choice, timeoutMs: number = PROBE_MS): Promise<string | null> {
  const missing = missingProgramsNl(choice);
  if (missing !== null) return Promise.resolve(missing);
  const cwd = stateDir();
  mkdirSync(cwd, { recursive: true, mode: 0o700 });
  return new Promise((resolve) => {
    const child = execFile(
      programOf(choice),
      probeArgs(choice, QUESTION_NL),
      { cwd, env: regieEnvOf(choice), encoding: "utf8", timeout: timeoutMs, killSignal: "SIGKILL", maxBuffer: 2 ** 24 },
      (error, stdout, stderr) => {
        if (error === null && finalTextOf(choice.agent, stdout) !== null) return resolve(null);
        if (error?.killed === true) return resolve(`geen antwoord binnen ${Math.round(timeoutMs / 1000)} seconden`);
        // The sentence around it has a full stop of its own.
        const reason = reasonOf(stdout, stderr).replace(/[.\s]+$/, "");
        resolve(`geen antwoord${reason === "" ? "" : `: ${reason}`}${choice.agent === "opencode" ? HINT_NL : ""}`);
      },
    );
    // Both agents read a question from a pipe too, and would wait for one that never comes.
    child.stdin?.end();
  });
}
