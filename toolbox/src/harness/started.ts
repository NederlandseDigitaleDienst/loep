import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { familyOf } from "./process.ts";
import { siteDir } from "./paths.ts";
import { stillRuns } from "./state.ts";

/*
 * The commands a regie started (#797). An agent can give a command a process group of its own, or detach it
 * with `nohup`, and then neither the group of the regie nor its children lead to it. What a command does
 * keep is its environment. So every start of a site gets a folder of its own, the regie passes its path on,
 * and each command of the toolbox puts its process in there before it does anything.
 *
 * A stop closes the folder first and looks inside after that; a command puts itself in first and looks
 * whether the folder is closed after that. So one of the two always sees the other, also when a shell that
 * was left behind starts its next command after the stop.
 */

/** The folder of this start, for every process under the regie. */
export const STARTED_ENV = "LOEP_STARTED";
const CLOSED = "gestopt";

/** Something that still runs. */
export interface Started {
  pid: number;
  name: string;
}

const rootOf = (slug: string): string => join(siteDir(slug), "commands");

/** What a folder holds; nothing when it is not there. Any other problem is said: it must not read as "nothing runs". */
function namesIn(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

const foldersOf = (slug: string): string[] => namesIn(rootOf(slug)).map((name) => join(rootOf(slug), name));

/** Put a process in the folder; the name of the file says everything, so it is never half written. Returns how to take it out. */
function put(dir: string, pid: number, name: string): () => void {
  const path = join(dir, `${String(pid)}_${String(Date.now())}_${name.replace(/[^a-z0-9-]/gi, "")}`);
  writeFileSync(path, "", { mode: 0o600 });
  return () => rmSync(path, { force: true });
}

function runningIn(dir: string): Started[] {
  const found = new Map<number, Started>();
  for (const file of namesIn(dir)) {
    const [, pid, since, name] = /^(\d+)_(\d+)_(.*)$/.exec(file) ?? [];
    if (pid === undefined || since === undefined || found.has(Number(pid))) continue;
    if (stillRuns(Number(pid), new Date(Number(since)).toISOString())) found.set(Number(pid), { pid: Number(pid), name: name ?? "" });
  }
  return [...found.values()];
}

/** What the regie of this site started and still runs, whatever became of the regie. */
export const startedRuns = (slug: string): Started[] => foldersOf(slug).flatMap(runningIn);

/** The same as a phrase. */
export const startedNl = (started: Started[]): string => started.map(({ name, pid }) => `${name} (proces ${String(pid)})`).join(", ");

/** From here on no command of an earlier start begins any more. */
export function closeStarted(slug: string): void {
  for (const dir of foldersOf(slug)) writeFileSync(join(dir, CLOSED), "", { mode: 0o600 });
}

/** The folder for a new start. The old ones go: a command that still knows one finds it gone, and stops. */
export function openStarted(slug: string): string {
  for (const dir of foldersOf(slug)) rmSync(dir, { recursive: true, force: true });
  const dir = join(rootOf(slug), randomUUID());
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

/**
 * Put down a process with everything under it in its group: an agent behind a start script outlives the
 * script. What left the group, as the watch on the session does, is meant to go on.
 */
function putFamily(dir: string, { pid, name }: Started): number[] {
  const family = familyOf(pid);
  for (const one of family) if (one !== pid) put(dir, one, name);
  return family;
}

/** Let nothing new begin, and ask what runs to stop. Whoever calls this waits for `startedRuns` to become empty. */
export function stopStarted(slug: string): void {
  closeStarted(slug);
  for (const dir of foldersOf(slug)) {
    for (const started of runningIn(dir)) {
      for (const pid of putFamily(dir, started)) {
        try {
          process.kill(pid, "SIGTERM");
        } catch {
          // Gone already.
        }
      }
    }
  }
}

/** These outlive the command that starts them on purpose, and a stop leaves them alone. */
const inBackground = (command: string | undefined, sub: string | undefined): boolean =>
  command === "watch-session" || (command === "session" && sub === "serve") || (command === "voiceover" && sub === "start");

/** A command of the toolbox puts itself down, when a regie started it. Throws when that regie was stopped. */
export function enterStarted(command: string | undefined, sub: string | undefined): void {
  const dir = process.env[STARTED_ENV];
  if (dir === undefined || dir === "" || inBackground(command, sub)) return;
  const slug = basename(dirname(dirname(dir)));
  const refusal = `de regie die ${command ?? "dit commando"} startte is gestopt, dus het begint niet meer. Verder gaat het met: loep resume ${slug}`;
  let leave: () => void;
  try {
    leave = put(dir, process.pid, command ?? "commando");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error(refusal);
    throw error;
  }
  if (namesIn(dir).includes(CLOSED)) {
    leave();
    throw new Error(refusal);
  }
  process.on("exit", leave);
}

/** Put down an agent the waves started. Its own commands do that themselves. */
export function putAgent(pid: number): { leave: () => void; putAll: () => void } {
  const dir = process.env[STARTED_ENV];
  if (dir === undefined || dir === "") return { leave: () => {}, putAll: () => {} };
  return { leave: put(dir, pid, "agent"), putAll: () => void putFamily(dir, { pid, name: "agent" }) };
}
