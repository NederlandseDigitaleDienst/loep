/**
 * Plays observations of a finished run again, a round at a time. Every round has a folder and a
 * browser of its own. The copies of the observations stand in that folder before its session process
 * starts, so everything that is written while it runs was written by that process, and a session never
 * reads an observation that appeared next to it. What to play and what the outcome means is not
 * decided here.
 */
import { join, resolve } from "node:path";
import { mkdir } from "node:fs/promises";
import { writeJson } from "./canonical.ts";
import { setRunLogin } from "./login.ts";
import { useRunFixedReads } from "./reads.ts";
import { prepareSideRun } from "./side-run.ts";
import { STEP_NOT_FOUND_NL } from "./sitemodel.ts";
import { Daemon } from "../session/daemon.ts";
import { readObservation, type Observation, type Step } from "../session/observations.ts";
import { scopeForRun } from "../session/safety.ts";

/** Under the folder of the gate: one folder per round, named by its number. */
export const ROUNDS_DIR = "rondes";
/** A replay gets four times this. One that takes longer is stuck, and a pipeline does not wait the time an agent gets for it. */
const COMMAND_TIMEOUT_MS = 45_000;
const SESSION = "poort";
/** Where the copies stand that a replay reads. No session of a round has this name. */
const COPIES = "onderzoek";

type Print = Record<string, unknown>;
/** Steps that only measured an element, and put back what they changed. One of these whose element is gone does not stand in the way of what was measured after it. */
const MEASURED_AN_ELEMENT = new Set(["focus", "forced"]);
/** Gives a command to one session. */
export type Command = (command: string, args: string[], flags?: Record<string, boolean>) => Promise<Print>;
/** What playing an observation again gave: the result of its command, or why it did not come to that. */
export type Played = { result: unknown } | { reasonNl: string };

export interface ReplayRoundsOptions {
  /** The run the observations come from. It is only read. */
  from: string;
  /** Where the folders of the rounds are made. */
  run: string;
  /** Puts another address of the same site in the place of the one that was evaluated. */
  move?: ((text: string) => string) | undefined;
  /** How many steps at the start of these close a notice that may be gone. */
  closing: (steps: readonly Step[]) => number;
  atOnce: number;
  say: (line: string) => void;
}

export class ReplayRounds {
  private readonly options: ReplayRoundsOptions;
  private round = 0;

  constructor(options: ReplayRoundsOptions) {
    this.options = options;
  }

  /** Do this work in the sessions of one round, each taking the next when it is done. The answers come in the order of the work. */
  async share<T, R>(work: readonly T[], each: (command: Command, item: T, folder: string) => Promise<R>, prepare?: (folder: string) => Promise<void>): Promise<R[]> {
    if (work.length === 0) return [];
    const { from, run, move, say } = this.options;
    const folder = resolve(run, ROUNDS_DIR, String(++this.round));
    await mkdir(folder, { recursive: true });
    await prepareSideRun(from, folder, move);
    await prepare?.(folder);
    // One process for all sessions, and this one: starting a process per replay costs as much as the replay. The limits of a
    // session (nothing sent, the scope, the pace) are those of the session process, and so are the login and the fixed read rules it starts with.
    setRunLogin(folder);
    useRunFixedReads(folder);
    const sessions = Array.from({ length: Math.min(this.options.atOnce, work.length) }, (_, index) => `${SESSION}-${index + 1}`);
    // Work that was cut off by a time limit may still fail later; that must not take the other sessions down.
    const cutOff = (reason: unknown): void => say(`een afgebroken meting gaf nog een fout: ${String(reason).split("\n")[0]}`);
    process.on("unhandledRejection", cutOff);
    const answers = new Array<R>(work.length);
    let daemon: Daemon | null = null;
    try {
      const started = await Daemon.create(folder, await scopeForRun(folder, {}), { maxSessions: sessions.length, commandTimeoutMs: COMMAND_TIMEOUT_MS, secondBrowsers: false });
      daemon = started;
      for (const name of sessions) {
        const answer = await started.handle({ op: "start", session: name, limits: { maxCommands: work.length * 3 + 100, maxMinutes: work.length * 2 + 30 } });
        if (!answer.ok) throw new Error(`de browsersessie startte niet: ${String(answer.print.error)}`);
      }
      let next = 0;
      await Promise.all(sessions.map(async (session) => {
        const command: Command = async (name, args, flags = {}) => (await started.handle({ op: "command", session, command: name, args, options: flags })).print;
        while (next < work.length) {
          const index = next++;
          answers[index] = await each(command, work[index]!, folder);
        }
      }));
    } finally {
      await daemon?.close();
      process.off("unhandledRejection", cutOff);
      setRunLogin(null);
    }
    return answers;
  }

  /** Play these observations again: the steps of each on a fresh page, then its command. */
  async play(observations: readonly Observation[]): Promise<Played[]> {
    const { closing, move = (text: string) => text } = this.options;
    let copies = 0;
    // What a replay needs of an observation: how to get there, what to do and on which element. Not what came out.
    const copy = async (folder: string, observation: Observation, steps: readonly Step[]): Promise<string> => {
      const nr = ++copies;
      const number = String(nr).padStart(4, "0");
      const moved = JSON.parse(move(JSON.stringify({ ...observation, state: { ...observation.state, steps } }))) as Observation;
      const id = `${COPIES}-${number}`;
      await writeJson(join(folder, "observations", COPIES, `${number}.json`), { ...moved, id, nr, session: COPIES, result: null, images: [] });
      return id;
    };
    /** The steps that are not needed to get there when they fail: closing a notice that may be gone, and measuring another element. */
    type Without = { notice: boolean; measured: boolean };
    const name = (without: Without): string => `${without.notice}-${without.measured}`;
    const kept = (steps: readonly Step[], without: Without): Step[] => {
      const notice = closing(steps);
      return steps.filter((step, index) => !(without.notice && index < notice) && !(without.measured && MEASURED_AN_ELEMENT.has(step.command)));
    };
    const variantsOf = (steps: readonly Step[]): Without[] => {
      const measured = steps.some((step) => MEASURED_AN_ELEMENT.has(step.command)) ? [false, true] : [false];
      return (closing(steps) > 0 ? [false, true] : [false]).flatMap((notice) => measured.map((without) => ({ notice, measured: without })));
    };
    const work = observations.map((observation) => ({ steps: observation.state.steps, observation, ids: new Map<string, string>() }));
    const once = async (command: Command, folder: string, id: string): Promise<Played> => {
      const answer = await command("replay", [id]);
      if (typeof answer.error === "string") return { reasonNl: answer.error };
      const outcome = (await readObservation(folder, String(answer.id))).result as { reason?: string; result?: unknown };
      return typeof outcome.reason === "string" ? { reasonNl: outcome.reason } : { result: outcome.result };
    };
    return this.share(
      work,
      async (command, { steps, ids }, folder) => {
        const without: Without = { notice: false, measured: false };
        for (;;) {
          const played = await once(command, folder, ids.get(name(without))!);
          const stopped = "reasonNl" in played ? new RegExp(`^stap (\\d+) .*${STEP_NOT_FOUND_NL}`).exec(played.reasonNl) : null;
          const step = stopped && kept(steps, without)[Number(stopped[1]) - 1];
          if (!step) return played;
          if (!without.notice && steps.indexOf(step) < closing(steps)) without.notice = true;
          else if (!without.measured && MEASURED_AN_ELEMENT.has(step.command)) without.measured = true;
          else return played;
        }
      },
      async (folder) => {
        await mkdir(join(folder, "observations", COPIES), { recursive: true });
        for (const { observation, steps, ids } of work) for (const without of variantsOf(steps)) ids.set(name(without), await copy(folder, observation, kept(steps, without)));
      },
    );
  }
}
