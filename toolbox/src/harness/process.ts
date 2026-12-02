import { execFileSync } from "node:child_process";

/*
 * Processes that start other processes. A person can start an agent with a script (`command`), and a script
 * that does not `exec` stays in between: a signal to the process loep started then never reaches the agent.
 */

/**
 * Signal the whole group a process leads, or only that process when it leads none, as a regie of an older
 * loep does. False when there is nothing left to signal, which is no reason to fail a stop.
 */
export function signalGroup(pid: number, signal: NodeJS.Signals): boolean {
  for (const target of [-pid, pid]) {
    try {
      process.kill(target, signal);
      return true;
    } catch {
      // No such group or process, or it belongs to somebody else.
    }
  }
  return false;
}

/**
 * Whether anything still runs in the group with this number, also after the process that led it is gone. A
 * process that ended and was not cleaned up, as in a container without an init, keeps its group but does
 * nothing any more. Without a usable `ps` the group counts as running: a run too few is better than two.
 */
export function groupRuns(pid: number): boolean {
  try {
    process.kill(-pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EPERM") return false;
  }
  try {
    const rows = execFileSync("ps", ["-A", "-o", "pgid=", "-o", "stat="], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).split("\n").map((line) => line.trim().split(/\s+/));
    if (!rows.some(([group]) => Number(group) > 0)) return true;
    return rows.some(([group, stat]) => Number(group) === pid && !(stat ?? "").startsWith("Z"));
  } catch {
    return true;
  }
}

/** Whether a process ended and only waits to be cleaned up, as can last in a container without an init. */
export function isZombie(pid: number): boolean {
  try {
    return execFileSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim().startsWith("Z");
  } catch {
    return false;
  }
}

/**
 * A process and everything under it that is in its group. Without a usable `ps` that is only the process.
 */
export function familyOf(pid: number): number[] {
  const children = new Map<number, number[]>();
  const groups = new Map<number, number>();
  try {
    for (const line of execFileSync("ps", ["-A", "-o", "pid=", "-o", "ppid=", "-o", "pgid="], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).split("\n")) {
      const [child, parent, group] = line.trim().split(/\s+/).map(Number);
      if (child === undefined || parent === undefined || group === undefined || !(child > 0)) continue;
      children.set(parent, [...(children.get(parent) ?? []), child]);
      groups.set(child, group);
    }
  } catch {
    return [pid];
  }
  const all = [pid];
  for (const one of all) all.push(...(children.get(one) ?? []).filter((child) => groups.get(child) === groups.get(pid)));
  return all;
}

/**
 * Signal a process and everything under it, for agents that stay in the group of the waves. They have to:
 * whoever runs `audit waves` stops it by its group, and an agent in a group of its own would be left behind.
 * Returns what it signalled.
 */
export function signalTree(pid: number, signal: NodeJS.Signals): number[] {
  const children = new Map<number, number[]>();
  try {
    for (const line of execFileSync("ps", ["-A", "-o", "pid=", "-o", "ppid="], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).split("\n")) {
      const [child, parent] = line.trim().split(/\s+/).map(Number);
      if (child !== undefined && parent !== undefined && child > 0) children.set(parent, [...(children.get(parent) ?? []), child]);
    }
  } catch {
    // Without a list only the process itself can be reached.
  }
  const all = [pid];
  for (const one of all) all.push(...(children.get(one) ?? []));
  for (const one of all) {
    try {
      process.kill(one, signal);
    } catch {
      // Gone already.
    }
  }
  return all;
}

/**
 * Let signals in that arrived while loep was busy without a pause. Node only calls their listeners when the
 * event loop turns, and after work like `verify` there are only promises, which run before that. Two turns,
 * because the first can begin after the point in the loop where signals are read.
 */
export async function letSignalsIn(): Promise<void> {
  for (let turn = 0; turn < 2; turn += 1) await new Promise((done) => setImmediate(done));
}
