import { createHash, randomBytes } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmdirSync, rmSync, statSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { writeAtomic } from "./atomic.ts";
import { homeDir, stateDir } from "./paths.ts";

/*
 * The data folder of OpenCode in a run. OpenCode keeps every session in `$XDG_DATA_HOME/opencode/opencode.db`,
 * with every screenshot an agent was shown, next to its snapshots, the output of its tools and its logs. In
 * the data folder of the person, one run of a test site added about 200 MB a minute to that database, which
 * reached 47 GB and nearly filled the disk halfway through the run. It also mixed the sessions of loep with
 * the own history of the person.
 *
 * So every OpenCode process that loep starts (the regie, an agent of the waves, the question before a run)
 * gets a data folder of its own, under the folder of its run in the state of loep, and the one that started
 * it removes the folder when the process is gone. Nothing in there is evidence: loep never takes up an
 * OpenCode session again (a resume starts a new regie with `pending`), and what an agent said is in the
 * transcript of the regie and in the agent logs of the run (agent-log.ts). That bounds the space to the
 * processes that run. A folder whose process died with its starter (a `kill -9`) is swept at the next start of
 * the site, and one of this loep that it no longer uses at the next sweep of this loep.
 *
 * The cache and the state of OpenCode stay those of the person: the cache holds ripgrep and the list of
 * models, which would otherwise be fetched for every agent, and the state holds no session.
 *
 * The login of `opencode auth login` is in `auth.json` in the data folder. Every folder of loep gets a
 * symbolic link to the file of the person. OpenCode writes through the link (checked with OpenCode 1.18), so
 * a token it refreshes during a run lands with the person and stays valid for both. A copy would split them,
 * and with a refresh token that is used once, the login of the person would stop working. Should OpenCode
 * ever write the file anew instead (a temporary file renamed over the link), the folder holds the newest login;
 * before the folder goes, loep puts that back with the person when it is newer than theirs.
 */

/** Where the data folders of OpenCode are, one folder per run. */
export const dataRoot = (): string => join(stateDir(), "opencode", "data");

/** The data folder of the person, for a nested loep whose own variable points at a folder of loep. */
export const USER_DATA_HOME_ENV = "LOEP_USER_XDG_DATA_HOME";

/** The folder for questions that belong to no run, such as the one of `loep setup`. */
const WITHOUT_RUN = "zonder-run";

/** A data folder of one process: the pid of the loep process that started it, and a random part. */
const PROCESS_FOLDER = /^(\d+)-[0-9a-f]{8}$/;

/** The real path, also of a folder that is not there yet, such as a run before its start: through its nearest folder that is. */
const realOrResolved = (path: string): string => {
  const rest: string[] = [];
  for (let at = resolve(path); ; at = dirname(at)) {
    try {
      return join(realpathSync(at), ...rest.reverse());
    } catch {
      if (dirname(at) === at) return resolve(path);
      rest.push(basename(at));
    }
  }
};

const isInside = (path: string, folder: string): boolean => {
  const inside = relative(folder, path);
  return inside !== "" && !inside.startsWith("..") && !isAbsolute(inside);
};

/**
 * The folder for the OpenCode data of a run: the path of the run under the home of loep, as `<site>/<date>`, so
 * a person sees which run it is. A run elsewhere gets a hash of its path.
 */
export function runDataDir(run: string | null): string {
  if (run === null) return join(dataRoot(), WITHOUT_RUN);
  const path = realOrResolved(run);
  const home = realOrResolved(homeDir());
  if (isInside(path, home)) return join(dataRoot(), relative(home, path));
  return join(dataRoot(), "elders", `${basename(path)}-${createHash("sha256").update(path).digest("hex").slice(0, 12)}`);
}

/** The folder of all runs of the site of a run, which a start of that site sweeps. */
export const siteDataDir = (run: string): string => dirname(runDataDir(run));

/**
 * The value of `XDG_DATA_HOME` of the person, or "" for none. Under an agent of loep the variable is that of
 * the person again, through the plugin of loep; should it still point at a folder of loep, the variable of
 * loep says what it was.
 */
export function userDataHome(source: NodeJS.ProcessEnv): string {
  const xdg = source["XDG_DATA_HOME"] ?? "";
  if (xdg === "") return "";
  const path = realOrResolved(xdg);
  const root = realOrResolved(dataRoot());
  return path === root || isInside(path, root) ? (source[USER_DATA_HOME_ENV] ?? "") : xdg;
}

/** The login file of OpenCode of the person, as OpenCode finds it. */
export function userAuthFile(source: NodeJS.ProcessEnv = process.env): string {
  const xdg = userDataHome(source);
  return join(xdg !== "" ? xdg : join(source["HOME"] || homedir(), ".local", "share"), "opencode", "auth.json");
}

/**
 * The data folders this loep opened and has not removed, by their name, with the login file of the person each
 * one links to. The name holds the pid of this process and a random part, so it is unique on its own, whatever
 * path leads to it. A folder of this process that is not in here is one it gave up on, and a sweep takes it.
 */
const opened = new Map<string, string | null>();

/**
 * A new data folder for one OpenCode process of a run, with the login of the person linked in. The caller
 * removes it with `removeDataHome` once the process is gone.
 */
export function openDataHome(run: string | null, source: NodeJS.ProcessEnv = process.env): string {
  const dir = join(runDataDir(run), `${process.pid}-${randomBytes(4).toString("hex")}`);
  mkdirSync(stateDir(), { recursive: true, mode: 0o700 });
  mkdirSync(join(dir, "opencode"), { recursive: true, mode: 0o700 });
  const auth = userAuthFile(source);
  opened.set(basename(dir), null);
  // Without a login file the key comes from a variable, as with `{env:VLAM_KEY}`; then there is nothing to link.
  if (existsSync(auth)) {
    symlinkSync(auth, join(dir, "opencode", "auth.json"));
    opened.set(basename(dir), auth);
  }
  return dir;
}

/** Where a line about the login goes when the caller names no place: the terminal, never the login itself. */
const toTerminal = (line: string): void => {
  try {
    process.stderr.write(`${line}\n`);
  } catch {
    // Nobody reads along.
  }
};

/**
 * Remove the data folder of a process, and the folders above it up to the root once they are empty. A login
 * that OpenCode wrote anew in the folder goes back to the person first (`keepNewerLogin`). It never throws.
 */
export function removeDataHome(dir: string, say: (line: string) => void = toTerminal): void {
  const name = basename(dir);
  const auth = opened.has(name) ? (opened.get(name) ?? null) : userAuthFile();
  opened.delete(name);
  removeFolder(dir, auth, say);
  removeEmptyUpTo(dirname(dir));
}

/** Remove one process folder, after its login is safe. Whether it is gone. */
function removeFolder(dir: string, auth: string | null, say: (line: string) => void): boolean {
  if (auth !== null) keepNewerLogin(join(dir, "opencode", "auth.json"), auth, say);
  try {
    // rm does not follow the link to the login: only the link goes.
    rmSync(dir, { recursive: true, force: true });
    return true;
  } catch {
    // What is left is swept at the next sweep.
    return false;
  }
}

/**
 * The login in a data folder of loep, when it is no longer the link to the file of the person: OpenCode then
 * wrote a file of its own over the link, perhaps with a token it refreshed and the person no longer has. When
 * that file is newer than the one of the person, it replaces theirs at once (a temporary file and a rename), and
 * loep says so without the content. Without a file of the person there is nothing to keep up to date. It never
 * throws: what fails here leaves the login of the person as it was.
 */
export function keepNewerLogin(inFolder: string, person: string, say: (line: string) => void): void {
  try {
    if (!lstatSync(inFolder).isFile()) return;
    const target = realpathSync(person);
    if (statSync(inFolder).mtimeMs <= statSync(target).mtimeMs) return;
    writeAtomic(target, readFileSync(inFolder, "utf8"), statSync(target).mode & 0o777);
    say(`loep zette de vernieuwde inlog van OpenCode terug in ${person}: OpenCode had die in een map van loep opnieuw geschreven in plaats van door de link heen`);
  } catch {
    // No file in the folder, no file of the person, or a disk that refuses: the login of the person stays.
  }
}

function removeEmptyUpTo(dir: string): void {
  const root = realOrResolved(dataRoot());
  for (let at = realOrResolved(dir); isInside(at, root); at = dirname(at)) {
    try {
      rmdirSync(at);
    } catch {
      return;
    }
  }
}

/** Whether a process lives. EPERM is a process of somebody else, which lives. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Whether a process folder is left over: of a loep that is gone, or of this loep and no longer open. */
const stale = (pid: number, name: string): boolean => (pid === process.pid ? !opened.has(name) : !alive(pid));

/**
 * Remove the data folders under a folder whose loep process is gone, and the folders that are empty after that.
 * A process folder of another loep that still runs stays: that loep removes it itself. One of this loep goes
 * when this loep no longer has it open, such as the folder of a regie that something of its group outlived.
 * Returns how many went.
 */
export function sweepDataHomes(under: string = dataRoot(), say: (line: string) => void = toTerminal): number {
  let removed = 0;
  const walk = (dir: string): void => {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      const path = join(dir, name);
      let folder = false;
      try {
        folder = lstatSync(path).isDirectory();
      } catch {
        continue;
      }
      if (!folder) continue;
      const owner = PROCESS_FOLDER.exec(name);
      if (owner === null) {
        walk(path);
        removeEmptyUpTo(path);
      } else if (stale(Number(owner[1]), name) && removeFolder(path, userAuthFile(), say)) {
        removed++;
      }
    }
  };
  walk(under);
  removeEmptyUpTo(under);
  return removed;
}

/** The bytes under a folder, without following links: the login of the person is not counted. 0 when it is not there. */
export function bytesUnder(dir: string): number {
  let total = 0;
  const walk = (path: string): void => {
    let stat;
    try {
      stat = lstatSync(path);
    } catch {
      return;
    }
    if (stat.isDirectory()) {
      let entries: string[] = [];
      try {
        entries = readdirSync(path);
      } catch {
        return;
      }
      for (const name of entries) walk(path + sep + name);
    } else if (stat.isFile()) total += stat.size;
  };
  walk(dir);
  return total;
}
