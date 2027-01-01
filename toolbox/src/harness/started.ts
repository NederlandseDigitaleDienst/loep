import { mkdirSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createHash, randomInt, randomUUID } from "node:crypto";
import { homedir, userInfo } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { familyOf, isZombie, signalTree } from "./process.ts";
import { homeDir, siteDir } from "./paths.ts";
import { alive, processStart, stillRuns } from "./state.ts";

/*
 * The commands a regie started (#797). An agent can give a command a process group of its own, or detach it
 * with `nohup`, and then neither the group of the regie nor its children lead to it. What a command does
 * keep is its environment. So every start of a site gets a folder of its own, the regie passes its path on,
 * and each command of the toolbox puts its process in there before it does anything.
 *
 * A stop closes the folder first and looks inside after that; a command puts itself in first and looks
 * whether the folder is closed after that. So one of the two always sees the other, also when a shell that
 * was left behind starts its next command after the stop. A command also looks before it puts itself in, so
 * one that comes after the stop is never in the folder at all (#923).
 */

/** The folder of this start, for every process under the regie. */
export const STARTED_ENV = "LOEP_STARTED";
const CLOSED = "gestopt";

/** Something that still runs. */
export interface Started {
  pid: number;
  name: string;
}

/** The same, with when it put itself down. */
export interface Running extends Started {
  since: number;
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
function put(dir: string, pid: number, name: string): { file: string; leave: () => void } {
  const file = `${String(pid)}_${String(Date.now())}_${name.replace(/[^a-z0-9-]/gi, "")}`;
  writeFileSync(join(dir, file), "", { mode: 0o600 });
  return { file, leave: () => rmSync(join(dir, file), { force: true }) };
}

/** The process a file stands for, when it still runs. */
function runningOf(file: string): Running | null {
  const [, pid, since, name] = /^(\d+)_(\d+)_(.*)$/.exec(file) ?? [];
  if (pid === undefined || since === undefined) return null;
  return stillRuns(Number(pid), new Date(Number(since)).toISOString()) && !isZombie(Number(pid)) ? { pid: Number(pid), name: name ?? "", since: Number(since) } : null;
}

function runningIn(dir: string): Running[] {
  const found = new Map<number, Running>();
  for (const file of namesIn(dir)) {
    const started = found.has(Number(file.split("_")[0])) ? null : runningOf(file);
    if (started !== null) found.set(started.pid, started);
  }
  return [...found.values()];
}

/** What the regie of this site started and still runs, whatever became of the regie. */
export const startedRuns = (slug: string): Started[] => foldersOf(slug).flatMap(runningIn);

/** The same as a phrase. */
export const startedNl = (started: Started[]): string => started.map(({ name, pid }) => `${name} (proces ${String(pid)})`).join(", ");

const close = (dir: string): void => writeFileSync(join(dir, CLOSED), "", { mode: 0o600 });

/** From here on no command of an earlier start begins any more. */
export const closeStarted = (slug: string): void => foldersOf(slug).forEach(close);

/**
 * The folder for a new start. The old ones go: a command that still knows one finds it gone, and stops. They
 * are renamed first, because emptying a folder can take away that it was closed before the rest.
 */
export function openStarted(slug: string): string {
  for (const dir of foldersOf(slug)) {
    const old = join(rootOf(slug), `oud-${randomUUID()}`);
    renameSync(dir, old);
    rmSync(old, { recursive: true, force: true });
  }
  const dir = join(rootOf(slug), randomUUID());
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

/**
 * Put down a process with everything under it in its group: an agent behind a start script outlives the
 * script. What left the group, as the watch on the session does, is meant to go on.
 */
function putFamily(dir: string, { pid, name }: Started, family: number[] = familyOf(pid), placed: ReturnType<typeof put>[] = []): void {
  for (const one of family) if (one !== pid) placed.push(put(dir, one, name));
}

/** Put down processes that did not do so themselves, for whoever looks after this one. */
export function putStarted(slug: string, started: Started[]): void {
  for (const dir of foldersOf(slug)) for (const { pid, name } of started) put(dir, pid, name);
}

/**
 * Let nothing new begin, and ask what runs to stop. Whoever calls this waits for `startedRuns` to become
 * empty. It never throws: on a full disk the folder cannot be closed, and what runs has to stop all the
 * same. Returns what went wrong.
 */
export function stopStarted(slug: string): string[] {
  const problems: string[] = [];
  const attempt = <T>(what: string, body: () => T): T | null => {
    try {
      return body();
    } catch (error) {
      problems.push(`${what}: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  };
  const folders = attempt("de mappen met commando's zijn niet te lezen", () => foldersOf(slug)) ?? [];
  for (const dir of folders) attempt("de map met commando's gaat niet dicht, dus er kan nog een commando beginnen", () => close(dir));
  for (const dir of folders) {
    for (const started of attempt("de map met commando's is niet te lezen", () => runningIn(dir)) ?? []) {
      // The number can belong to another process by now. Without its start nobody can tell, so it only keeps the site from starting.
      if (processStart(started.pid) === null) {
        // It may also have ended just now.
        if (alive(started.pid)) problems.push(`${startedNl([started])} krijgt geen stopsignaal: ps zegt niet wanneer dat proces begon, en het nummer kan van een ander proces zijn`);
        continue;
      }
      const family = familyOf(started.pid);
      attempt("wat onder een commando draait is niet vast te leggen", () => putFamily(dir, started, family));
      for (const pid of family) {
        try {
          process.kill(pid, "SIGTERM");
        } catch {
          // Gone already.
        }
      }
    }
  }
  return problems;
}

/** These outlive the command that starts them on purpose, and a stop leaves them alone. */
const inBackground = (command: string | undefined, sub: string | undefined): boolean =>
  command === "watch-session" || (command === "session" && sub === "serve") || (command === "voiceover" && sub === "start");

/** Whether the regie this process runs under is being stopped: its folder is closed, or gone with a new start. */
export function startedClosed(): boolean {
  const dir = process.env[STARTED_ENV];
  if (dir === undefined || dir === "") return false;
  try {
    return readdirSync(dir).includes(CLOSED);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT";
  }
}

/** A command of the toolbox puts itself down, when a regie started it. Throws when that regie was stopped. */
export function enterStarted(command: string | undefined, sub: string | undefined): void {
  const dir = process.env[STARTED_ENV];
  if (dir === undefined || dir === "" || inBackground(command, sub)) return;
  const slug = basename(dirname(dirname(dir)));
  const refusal = `de regie die ${command ?? "dit commando"} startte is gestopt, dus het begint niet meer. Verder gaat het met: loep resume ${slug}`;
  // A command that comes after the stop never shows up in the folder: in there, even for a moment before it
  // leaves again, it reads as running, and a stop would say it still runs (#923). The look after `put`
  // remains for a stop that closes in between.
  if (namesIn(dir).includes(CLOSED)) throw new Error(refusal);
  let own: ReturnType<typeof put>;
  try {
    own = put(dir, process.pid, command ?? "commando");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error(refusal);
    throw error;
  }
  const names = namesIn(dir);
  // Its own file is gone when a new start cleared the folder in between.
  if (names.includes(CLOSED) || !names.includes(own.file)) {
    own.leave();
    throw new Error(refusal);
  }
  process.on("exit", own.leave);
  // Playwright closes its browsers on this signal and lets the process go on, and then a sweep opens the next
  // one. The waves pass the signal on to their agents first, and end after that.
  if (command !== "waves") process.on("SIGTERM", () => process.exit(143));
}

/*
 * The same for the waves on one run (#790): they put themselves in a folder of that run, and look after that
 * whether anything else is in there. Two that start at the same moment can then both see the other, and never
 * neither of them. Their agents are in it as well, so a restart waits for agents that still stop.
 *
 * The folder is in the home of the person. Not in or beside the run, which can be in a repository of the
 * owner of a site, and not in LOEP_HOME, which can differ between two starts on the same run.
 */

/** The folder of the waves on a run, the same for every name of that run. */
export function wavesFolder(run: string): string {
  let real = run;
  try {
    // The native one also gives the case as it is on disk.
    real = realpathSync.native(run);
  } catch {
    // A run that is not there has no other name.
  }
  // An empty HOME would give a path in the folder somebody works in.
  const home = isAbsolute(homedir()) ? homedir() : userInfo().homedir;
  return join(home, ".loep", "waves", createHash("sha256").update(real).digest("hex").slice(0, 24));
}

/** The runs this process has waves on: its own number would not tell two of them apart. */
const held = new Set<string>();

/**
 * Take a file out of a folder, with those of processes that are gone. The folder stays: another start can be
 * putting its file in it, and on macOS that fails with EINVAL while the folder is being removed.
 */
function tidy(dir: string, leave: () => void): void {
  try {
    leave();
    // Each file by itself: a start that puts itself down right now must never lose its own.
    for (const file of namesIn(dir)) if (runningOf(file) === null) rmSync(join(dir, file), { force: true });
  } catch {
    // A file of a process that is gone holds nothing up.
  }
}

/**
 * What runs on this run: what its regie started, and waves that somebody started without one. Outside a regie the
 * first is found by the place of the run, in the folder of its site in the home of loep.
 */
export function runningOn(run: string): Running[] {
  const regie = process.env[STARTED_ENV];
  const own = regie ? runningIn(regie) : dirname(dirname(run)) === homeDir() ? foldersOf(basename(dirname(run))).flatMap(runningIn) : [];
  return [...new Map([...runningIn(wavesFolder(run)), ...own].map((one) => [one.pid, one])).values()];
}

/** How often two starts that met may try again, each after another wait. */
const TRIES = 8;

/**
 * Take a run for the waves, or say what already runs on it. The function that comes back gives it free, and
 * never throws: the outcome of the waves is worth more than a file that stays.
 */
export async function takeRun(run: string): Promise<{ running: Started[] } | { release: () => void }> {
  const dir = wavesFolder(run);
  if (held.has(dir)) return { running: [{ pid: process.pid, name: "waves" }] };
  held.add(dir);
  let running: Started[] = [];
  try {
    for (let attempt = 0; attempt < TRIES; attempt += 1) {
      if (attempt > 0) await new Promise((done) => setTimeout(done, randomInt(20, 250)));
      let own: ReturnType<typeof put>;
      try {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        own = put(dir, process.pid, "waves");
      } catch (error) {
        // A person took the folder away just now.
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        continue;
      }
      running = runningIn(dir).filter(({ pid }) => pid !== process.pid);
      if (running.length === 0 && namesIn(dir).includes(own.file)) {
        return {
          release: () => {
            held.delete(dir);
            tidy(dir, own.leave);
          },
        };
      }
      tidy(dir, own.leave);
    }
  } catch (error) {
    held.delete(dir);
    throw new Error(`de golven zijn niet vast te leggen in ${dir}: ${error instanceof Error ? error.message : String(error)}`);
  }
  held.delete(dir);
  return { running };
}

/**
 * Put down an agent of the waves: for a stop of the regie, when there is one, and for the next waves on this
 * run. Its own commands do the first themselves. `putAll` adds what runs under it. Neither folder
 * depends on the other, and `leave` never throws.
 *
 * `leave` takes out all of it, so it is for an agent whose output closed: that agent is done, also when its
 * start script went first. What still runs then is something the script left behind, such as a tunnel, and
 * that must not hold up the next waves. After a stop of the waves everything stays in. So a stop also asks
 * what was put down earlier to go (`stopPlaced`): when the start script went first, such a tunnel is no
 * longer under it, and a Ctrl-C does not reach one that a script started with `&`.
 */
export function putAgent(pid: number, run: string): { leave: () => void; putAll: () => void; stopPlaced: (signalled: Set<number>) => void } {
  const regie = process.env[STARTED_ENV];
  const waves = wavesFolder(run);
  const dirs = [...(regie === undefined || regie === "" ? [] : [regie]), ...(held.has(waves) ? [waves] : [])];
  const placed: ReturnType<typeof put>[] = [];
  const each = (body: (dir: string) => void): void => {
    const errors: unknown[] = [];
    for (const dir of dirs) {
      try {
        body(dir);
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length > 0) throw errors[0];
  };
  each((dir) => placed.push(put(dir, pid, "agent")));
  return {
    leave: () => {
      for (const { leave } of placed.splice(0)) {
        try {
          leave();
        } catch {
          // The process is gone, so its file holds nothing up.
        }
      }
    },
    putAll: () => {
      const family = familyOf(pid);
      each((dir) => putFamily(dir, { pid, name: "agent" }, family, placed));
    },
    stopPlaced: (signalled) => {
      // Not what the waves signalled themselves. It can still hear more than one: a Ctrl-C goes to the whole
      // group, and loep stop signals as well. The number comes first, because looking a process up takes a ps.
      for (const { file } of [...placed]) {
        if (signalled.has(Number(file.split("_")[0]))) continue;
        const started = runningOf(file);
        // The number can belong to another process by now, and without its start nobody can tell.
        if (started === null || processStart(started.pid) === null) continue;
        // What it started after it was put down has to hold up the next waves as well, until it is gone.
        try {
          const family = familyOf(started.pid);
          each((dir) => putFamily(dir, started, family, placed));
        } catch {
          // It has to stop, also when that cannot be written down.
        }
        for (const one of signalTree(started.pid, "SIGTERM")) signalled.add(one);
      }
    },
  };
}
