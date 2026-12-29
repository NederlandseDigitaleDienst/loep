/**
 * The folder one agent of a trial works in, outside everything it may not know about: runs of its own on the pages it
 * has to look at, its task, and `werk/` for its answer. When it is done the folder goes to the trial.
 */
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { runOneAgent } from "../harness/agent.ts";
import type { Choice } from "../harness/backend.ts";
import { writeFileAtomic } from "../lib/canonical.ts";
import { draftOf, WORK_DIR } from "../lib/workdir.ts";
import { sessionProcessRunning, stopAllSessions } from "../session/client.ts";
import { dropLinks, leaveLinks, watchLinks } from "./try.ts";

export const TASK_FILE = "opdracht.md";
export const ANSWER_FILE = "antwoord.json";

export interface Desk {
  dir: string;
  /** The runs in it on which the agent holds its sessions, by the name of their folder. */
  runs: string[];
}

export interface AskOptions {
  neverOpen?: string[] | undefined;
  say?: ((line: string) => void) | undefined;
  run?: typeof runOneAgent | undefined;
  /** What an agent may not read, besides what goes with its task. */
  hide?: string[] | undefined;
}

export async function openDesk(prefix: string, runs: readonly string[], fill: (dir: string) => Promise<string>): Promise<Desk> {
  // One folder deeper: the folder around a run is where its agent works, and that is not the temporary folder with everything of others.
  const around = mkdtempSync(join(tmpdir(), prefix));
  const dir = join(around, "zaak");
  try {
    mkdirSync(join(dir, WORK_DIR), { recursive: true });
    await writeFileAtomic(join(dir, TASK_FILE), await fill(dir));
  } catch (error) {
    // Nothing names this folder yet, and it links to the session of a person.
    runs.forEach((name) => dropLinks(join(dir, name)));
    rmSync(around, { recursive: true, force: true });
    throw error;
  }
  return { dir, runs: [...runs] };
}

/** This process works with a desk an earlier one made, so it takes the links out when it is stopped. */
export const takeDesk = (desk: Desk): void => desk.runs.forEach((name) => watchLinks(join(desk.dir, name)));

/** Written down where it is, so it can wait for an agent that somebody else starts. */
export const leaveDesk = (desk: Desk): void => desk.runs.forEach((name) => leaveLinks(join(desk.dir, name)));

/** An agent that gave no answer at all: it could not start, or it broke off. That says nothing about what it was asked. */
export class NoAnswer extends Error {}

export const isAnswered = (desk: Desk): boolean => existsSync(draftOf(desk.dir, ANSWER_FILE));

/** Whether a session of an agent still runs here; its answer may then not be whole yet. */
export const isBusy = async (desk: Desk): Promise<boolean> => (await Promise.all(desk.runs.map((name) => sessionProcessRunning(join(desk.dir, name))))).includes(true);

/** The answer as it lies there. */
export function answerOf(desk: Desk): unknown {
  const path = draftOf(desk.dir, ANSWER_FILE);
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`${path} is geen geldige JSON: ${(error as Error).message}. Laat de agent die het schreef dat herstellen, zonder iets aan zijn oordeel te veranderen`);
  }
}

/** Start an agent of its own on the task and wait until it wrote its answer. */
export async function askAgent(desk: Desk, choice: Choice, options: AskOptions): Promise<void> {
  // A model that is at its limit or a harness that is not signed in does not come back with an error, it throws.
  const { answer, error, logFile } = await (options.run ?? runOneAgent)({ run: desk.dir, task: join(desk.dir, TASK_FILE), choice, neverOpen: options.neverOpen ?? [], log: options.say, versions: desk.runs.map((name) => join(desk.dir, name)), hide: options.hide ?? [] }).catch((error: Error) => { throw new NoAnswer(`de agent kon niet starten: ${error.message}`); });
  // An agent that wrote its answer and then stopped with an error did answer: its word is not thrown away for another try.
  if (!isAnswered(desk)) throw new NoAnswer(`${error !== null ? `de agent gaf geen antwoord: ${error}` : `de agent schreef geen antwoord en zei: ${(answer ?? "").slice(0, 300)}`}. Het logboek staat in ${logFile}`);
}

/** Take the session of a person out of it. */
export const closeDesk = (desk: Desk): void => desk.runs.forEach((name) => dropLinks(join(desk.dir, name)));

/** Take away the folder an agent worked in. */
export const removeDesk = (desk: Desk): void => rmSync(dirname(desk.dir), { recursive: true, force: true });

/** Stop what still runs in it and keep it with the trial, without the session of a person. */
export async function keepDesk(desk: Desk, to: string, say: (line: string) => void = () => undefined): Promise<void> {
  closeDesk(desk);
  for (const name of desk.runs) await stopAllSessions(join(desk.dir, name)).catch((error: Error) => say(`een sessie op ${basename(name)} stopte niet: ${error.message}`));
  // Under its own name only once it is whole: half an attempt would look like one that gave a judgement.
  const part = `${to}.deel`;
  for (const path of [part, to]) rmSync(path, { recursive: true, force: true });
  cpSync(desk.dir, part, { recursive: true });
  chmodSync(part, 0o700);
  renameSync(part, to);
  removeDesk(desk);
}
