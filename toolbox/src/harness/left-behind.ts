import { execFileSync } from "node:child_process";
import { readFileSync, readlinkSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { DAEMON_POINTER } from "../lib/seal.ts";
import { siteDir, statePath, toolboxCli } from "./paths.ts";
import { familyOf, isZombie } from "./process.ts";
import { putStarted, startedRuns, stopStarted, type Started } from "./started.ts";
import { readState, regieRuns, siteState, stillRuns } from "./state.ts";

/*
 * What a stop has to end besides the commands that put themselves down (started.ts): the session process of the
 * run with its browser, and what the regie or an agent set waiting in a shell, such as `sleep 600; loep audit
 * running`. Each is recognised by the run it belongs to, so nothing of another run is ever in here. The session
 * proof, the virtual Mac and the gate to the model are left alone: they go on after a stop on purpose.
 */

/** The process that holds the browser of this run, from the file it keeps in the run while it works. */
function sessionProcess(run: string): Started[] {
  let pointer: { pid?: unknown; startedAt?: unknown };
  try {
    pointer = JSON.parse(readFileSync(join(run, DAEMON_POINTER), "utf8")) as typeof pointer;
  } catch {
    // No session process, or one that is just taking its file away.
    return [];
  }
  const { pid, startedAt } = pointer;
  if (typeof pid !== "number" || typeof startedAt !== "string") return [];
  return stillRuns(pid, startedAt) && !isZombie(pid) ? [{ pid, name: "sessieproces" }] : [];
}

interface Row {
  pid: number;
  parent: number;
  group: number;
  args: string;
}

/** The processes of this person, without those that ended. Empty without a usable `ps`: then nobody can tell whose a process is. */
function processes(): Row[] {
  let text: string;
  try {
    text = execFileSync("ps", ["-A", "-ww", "-o", "pid=", "-o", "ppid=", "-o", "pgid=", "-o", "uid=", "-o", "stat=", "-o", "args="], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 1 << 26 });
  } catch {
    return [];
  }
  return text.split("\n").flatMap((line) => {
    const [, pid, parent, group, uid, stat, args] = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line) ?? [];
    return args === undefined || stat!.startsWith("Z") || Number(uid) !== process.getuid?.() ? [] : [{ pid: Number(pid), parent: Number(parent), group: Number(group), args }];
  });
}

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const COMMAND_OF_LOEP = new RegExp(`^\\S*node(?: --\\S+)* ${escaped(toolboxCli)}(?: |$)`);
/** A shell with its commands on the line, `sh -c "..."`: not a terminal somebody types in, and not a script. */
const SHELL_WITH_COMMANDS = /^\S*sh(?: -\S+)*? -[a-z]*c /;

/** The same folder as it is on disk: `ps` and the shell can say either. */
function namesOf(dir: string): string[] {
  try {
    return [...new Set([dir, realpathSync(dir)])];
  } catch {
    return [dir];
  }
}

/** The folder a process works in; null when the machine does not say. */
function workFolder(pid: number): string | null {
  try {
    if (process.platform === "linux") return readlinkSync(`/proc/${String(pid)}/cwd`);
    const lines = execFileSync("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).split("\n");
    return lines.find((line) => line.startsWith("n"))?.slice(1) ?? null;
  } catch {
    return null;
  }
}

/**
 * Shells that wait or work for this run outside the group of the regie. While she runs they are under her. A
 * shell whose parent is gone is only taken for hers when three things hold: it has its commands on the line, those
 * name this run or her work folder, and it works in one of the two. A person's own shell fails at least one.
 */
function looseShells(slug: string, run: string, regie: number | null): Started[] {
  const rows = processes();
  const children = new Map<number, Row[]>();
  for (const row of rows) children.set(row.parent, [...(children.get(row.parent) ?? []), row]);
  const found = new Set<number>();
  if (regie !== null) {
    const queue = [regie];
    for (const pid of queue) {
      for (const child of children.get(pid) ?? []) {
        // A command of loep put itself down, and knows what under it goes on.
        if (COMMAND_OF_LOEP.test(child.args)) continue;
        queue.push(child.pid);
        // Her own group gets the signal as a whole.
        if (child.group !== regie) found.add(child.pid);
      }
    }
  }
  const folders = [siteDir(slug), run].flatMap(namesOf);
  // Not the start of a longer name: `2026-12-31` is another run than `2026-12-31-2`.
  const named = new RegExp(`(?:${folders.map(escaped).join("|")})(?![\\w.-])`);
  const parents = new Map(rows.map(({ pid, parent }) => [pid, parent]));
  const above = new Set<number>();
  for (let pid: number | undefined = process.pid; pid !== undefined && pid > 1 && !above.has(pid); pid = parents.get(pid)) above.add(pid);
  for (const { pid, parent, args } of rows) {
    if (parent !== 1 || above.has(pid) || !SHELL_WITH_COMMANDS.test(args) || !named.test(args)) continue;
    const folder = workFolder(pid);
    if (folder !== null && folders.some((dir) => folder === dir || folder.startsWith(`${dir}/`))) for (const one of familyOf(pid)) found.add(one);
  }
  return [...found].map((pid) => ({ pid, name: "opdracht" }));
}

function leftBehind(slug: string): { session: Started[]; shells: Started[] } {
  const site = siteState(readState(statePath()), slug);
  if (site.run === null) return { session: [], shells: [] };
  return { session: sessionProcess(site.run), shells: looseShells(slug, site.run, regieRuns(site) ? site.regiePid : null) };
}

/** Everything of the run of this site that a stop has to end and that still runs. */
export function runsOfSite(slug: string): Started[] {
  const { session, shells } = leftBehind(slug);
  return [...new Map([...shells, ...startedRuns(slug), ...session].map((one) => [one.pid, one])).values()];
}

/** Ask all of that to stop, and let no new command begin. It never throws, as `stopStarted`; returns what went wrong. */
export function stopRunOfSite(slug: string): string[] {
  // Looked up first: once their parent hears the signal, nothing leads to these shells any more.
  const { session, shells } = leftBehind(slug);
  const problems: string[] = [];
  try {
    // What does not stop has to be found again by the next look, and keeps the site from starting. The session
    // process takes its file away before it ends, so from here on its number is the only thing that leads to it.
    putStarted(slug, [...shells, ...session]);
  } catch (error) {
    problems.push(`een wachtende opdracht of het sessieproces is niet vast te leggen: ${error instanceof Error ? error.message : String(error)}`);
  }
  problems.push(...stopStarted(slug));
  for (const { pid } of [...shells, ...session]) {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // Gone already.
    }
  }
  return problems;
}
