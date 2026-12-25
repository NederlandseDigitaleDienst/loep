import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dataHomeFor, finalTextOf, gateFor, notReadyNl, PROBE_AGENT, probeArgs, probeEnvOf, programOf, secretValues, toolsUsed, type Choice } from "./backend.ts";
import { numberOf, pictureOf } from "./picture.ts";
import { stateDir } from "./paths.ts";
import { groupRuns, letSignalsIn, signalGroup } from "./process.ts";
import { redact } from "./redact.ts";
import { fence, PAST_FENCE_NL, type Fence } from "./fence/fence.ts";
import { isFenceNote } from "./fence/relay.ts";
import { removeDataHome } from "./opencode-data.ts";
import { putAgent, startedClosed } from "./started.ts";

/*
 * Whether the agent and the model of a choice answer, asked with one short question before a run starts.
 * It goes the way a run goes: the same program, the same model and the same environment, with only the
 * tool that opens a file. So it finds a missing key, a closed tunnel and a model that does not exist alike,
 * whatever the provider is. Without it, a run on a model that never answers waits for hours (#787).
 *
 * The answer is a number that is only in a picture. A run looks at screenshots, and an agent that does not
 * get to see them still gives answers: it reads the text in them with a program, and says nothing (#799).
 */

/** Longer than a model that is busy needs, and a lot shorter than a run. */
export const PROBE_MS = 120_000;

/** opencode calls a model it does not know an unexpected server error, which points nowhere. */
const HINT_NL = " (staat het model in de lijst van opencode models, en werkt de sleutel?)";

/** The question loep asks; a test recognizes it by how it begins. */
const questionNl = (path: string): string =>
  `Open met Read dit bestand: ${path}\nHet is een afbeelding met een getal van vijf cijfers. Antwoord met alleen dat getal. Zie je de afbeelding niet, antwoord dan alleen: GEEN BEELD`;

const BLIND_NL = "het model antwoordt, maar leest het getal in een afbeelding niet. loep heeft een model nodig dat schermafbeeldingen ziet";

/** Not for a choice that already has it. */
const IMAGES_HINT_NL = " (kan dit model dat wel, dan mist OpenCode misschien de instelling images: true; loep setup probeert die)";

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
  return stderr.trim().split("\n").findLast((line) => !isFenceNote(line)) ?? "";
}

export interface ProbeOptions {
  timeoutMs?: number | undefined;
  /** Stops the question. Without it, a signal to loep stops the question and then loep itself, as usual. */
  signal?: AbortSignal | undefined;
  /**
   * The run the question is for. The agent is then put down where a stop of the regie and the next waves on
   * that run find it, as their own agents are: loep can be gone with a `kill -9` while it still runs (#807).
   */
  run?: string | undefined;
}

/** What came of the question. */
export interface Answer {
  /** Why a run cannot start on this choice, in one line, or null when it can. */
  problemNl: string | null;
  /** The model answered, but not with what is in the picture. */
  blind: boolean;
  /** The agent started and no answer came: the model can be busy or down, and answer later. */
  noAnswer?: boolean;
}

/**
 * What opencode writes when it goes on with another agent. The whole warning and not only the name: a start
 * script that shows what it runs, as with `set -x`, writes the name as well.
 */
const FELL_BACK = new RegExp(`agent "${PROBE_AGENT}".*Falling back to default agent`);

/** What the agent of opencode may use. It writes `invalid` when the model asks for a tool that is not there. */
const ALLOWED = ["read", "invalid"];

/** Why the choice does not work, in one line, or null when it does. */
export const probeProblemNl = async (choice: Choice, options: ProbeOptions = {}): Promise<string | null> => (await askModel(choice, options)).problemNl;

/**
 * Ask the model of a choice what number is in a picture. A model that sees can misread one digit, so a wrong
 * number gets one new picture. An answer without a number does not.
 */
export async function askModel(choice: Choice, options: ProbeOptions = {}): Promise<Answer> {
  try {
    await gateFor(choice);
  } catch (error) {
    return { problemNl: error instanceof Error ? error.message : String(error), blind: false };
  }
  const first = await askOnce(choice, options);
  const { misread: _, ...answer } = first.misread === true ? await askOnce(choice, options) : first;
  return answer;
}

/** The agent with the question, in a process group of its own. */
const startAgent = (choice: Choice, picture: string, cwd: string, env: NodeJS.ProcessEnv) => spawn(programOf(choice), probeArgs(choice, questionNl(picture)), { cwd, env, stdio: ["ignore", "pipe", "pipe"], detached: true });

/**
 * Ask it once.
 *
 * The agent gets a process group of its own, and the whole group goes when the question ends, however it
 * ends. A start script often leaves the agent running as its child, and that one would keep a place at the
 * model taken. A group of its own gets no Ctrl-C from the terminal, so loep has to pass the stop on.
 */
function askOnce(choice: Choice, { timeoutMs = PROBE_MS, signal, run }: ProbeOptions): Promise<Answer & { misread?: boolean }> {
  const notReady = notReadyNl(choice);
  if (notReady !== null) return Promise.resolve({ problemNl: notReady, blind: false });
  if (signal?.aborted === true) return Promise.resolve({ problemNl: "onderbroken", blind: false });
  const number = numberOf(5);
  let cwd: string | null = null;
  let dataHome: string | null = null;
  let fenced: Fence | null = null;
  const cleanUp = (): void => {
    try {
      if (cwd !== null) rmSync(cwd, { recursive: true, force: true });
    } catch {
      // What is left is a picture of a number; the answer is what counts.
    }
    if (dataHome !== null) removeDataHome(dataHome);
    dataHome = null;
    fenced?.close();
  };
  let picture: string;
  let env: NodeJS.ProcessEnv;
  try {
    mkdirSync(stateDir(), { recursive: true, mode: 0o700 });
    // A folder of its own, as the agent sees it: two questions can be asked at the same time. The real path,
    // because an agent compares the path it opens with the folder it works in.
    cwd = realpathSync(mkdtempSync(join(stateDir(), "proef-")));
    picture = join(cwd, "beeld.png");
    writeFileSync(picture, pictureOf(number));
    dataHome = dataHomeFor(choice, run ?? null);
    // Behind the same fence as the agents of a run, so what does not work there shows before anything starts.
    fenced = fence(probeEnvOf(choice, process.env, dataHome), { agent: choice.agent, model: choice.model, role: "probe", run: null, cwd });
    env = fenced.env;
  } catch (error) {
    // A full disk, say. It is a reason not to start, as every other one, and not an error of loep.
    cleanUp();
    const code = (error as NodeJS.ErrnoException).code;
    // Without a code it is loep that refuses, such as a key written in the provider of the person: that says why itself.
    if (code === undefined && error instanceof Error) return Promise.resolve({ problemNl: error.message, blind: false });
    return Promise.resolve({ problemNl: `de controle is niet klaar te zetten in ${stateDir()} (${code ?? "onbekende fout"})`, blind: false });
  }
  const folder = cwd;
  return new Promise((resolve) => {
    // Listening starts before the agent does: a signal that comes while it starts would end loep at once, and leave the
    // picture and the agent behind. A listener runs only after this block, so what it uses is there by then.
    const onSignal = (name: NodeJS.Signals): void => stopAll(name);
    const listen = (on: boolean): void => {
      for (const each of SIGNALS) on ? process.on(each, onSignal) : process.off(each, onSignal);
    };
    if (signal === undefined) listen(true);
    let child: ReturnType<typeof startAgent>;
    try {
      child = startAgent(choice, picture, folder, env);
    } catch (error) {
      listen(false);
      throw error;
    }
    let placed: ReturnType<typeof putAgent> | null = null;
    let stdout = "";
    let stderr = "";
    let ended: string | null = null;
    let late = false;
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
    let stopped = false;
    const stop = (): void => {
      stopped = true;
      end("onderbroken");
    };
    // The signal ends loep before the question can end, so the picture goes here.
    const stopAll = (name: NodeJS.Signals): void => {
      stop();
      cleanUp();
      listen(false);
      process.kill(process.pid, name);
    };
    signal?.addEventListener("abort", stop, { once: true });
    if (run !== undefined && child.pid !== undefined) {
      try {
        placed = putAgent(child.pid, run);
      } catch (error) {
        // An agent a stop cannot find must not run, as in the waves.
        end(`de agent van de controle is niet vast te leggen: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    const timer = setTimeout(() => {
      late = ended === null;
      end(`geen antwoord binnen ${Math.round(timeoutMs / 1000)} seconden`);
    }, timeoutMs);
    let finishing = false;
    const finish = async (problemNl: string | null, more: { blind?: boolean; misread?: boolean; noAnswer?: boolean } = {}): Promise<void> => {
      if (finishing) return;
      finishing = true;
      clearTimeout(timer);
      // With something left in the group this asks ps, which can take a while. A stop that comes in meanwhile
      // waits for the event loop, so the listeners stay until it is in; otherwise it is lost and the waves
      // start an agent after a Ctrl-C (#807).
      killGroup();
      await letSignalsIn();
      clearTimeout(closing);
      listen(false);
      signal?.removeEventListener("abort", stop);
      placed?.leave();
      cleanUp();
      // A stop of the regie also stops this agent, and the agent can go first: that is no answer of the model.
      if (stopped || (problemNl !== "onderbroken" && startedClosed())) return resolve({ problemNl: "onderbroken", blind: false });
      resolve({ problemNl, blind: false, ...more });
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
      if (ended !== null) return finish(ended, { noAnswer: late });
      // opencode goes on with another agent when it does not know this one, and only says so. That one may
      // have tools that get the number out of the file without seeing it.
      const other = choice.agent === "opencode" && (FELL_BACK.test(stderr) || toolsUsed(stdout).some((tool) => !ALLOWED.includes(tool)));
      if (other) return finish("de controle draaide niet met alleen Read. Kijk of je startscript de configuratie van loep vervangt (OPENCODE_CONFIG of XDG_CONFIG_HOME), of iets in ~/.opencode de agent van de controle uitzet");
      const answer = code === 0 ? finalTextOf(choice.agent, stdout) : null;
      if (answer !== null) {
        if (fenced?.entered() === false) return finish(PAST_FENCE_NL);
        // One number, perhaps more than once, and the right one: "12 345" counts, and a number inside a longer one or between guesses
        // does not. A shorter one, as in "5 cijfers: 12345", says nothing.
        const numbers = (answer.match(/\d(?:[ .,]?\d)*/g) ?? []).map((found) => found.replace(/\D/g, "")).filter((found) => found.length >= number.length);
        const seen = new Set(numbers).size === 1 && numbers[0] === number;
        return seen ? finish(null) : finish(`${BLIND_NL}${choice.agent === "opencode" && choice.images !== true ? IMAGES_HINT_NL : ""}`, { blind: true, misread: /\d/.test(answer) });
      }
      // Redacted before it is cut, or half a key would no longer look like one. The sentence around it has a full stop of its own.
      const reason = redact(reasonOf(stdout, stderr), secretValues(choice)).slice(0, 300).replace(/[.\s]+$/, "");
      finish(`geen antwoord${reason === "" ? "" : `: ${reason}`}${choice.agent === "opencode" ? HINT_NL : ""}`, { noAnswer: true });
    });
  });
}
