import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { toolboxCli } from "../harness/paths.ts";
import { runningOn, type Running } from "../harness/started.ts";

/*
 * What still runs of an audit, for the regie. Behind the fence she sees no process but her own, so an empty `ps` or
 * `pgrep` there reads as "the agent is done" while it works on. This runs outside the fence and looks only at what
 * the commands and the agents of this run put down themselves (started.ts), never at other processes.
 */

/** The command line of a command of loep, without the program and the path of loep; null for anything else, such as an agent. */
function commandOf(pid: number): string | null {
  let line: string;
  try {
    line = execFileSync("ps", ["-ww", "-o", "args=", "-p", String(pid)], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    // It ended just now, or there is no usable ps: then its name says enough.
    return null;
  }
  const at = line.indexOf(`${toolboxCli} `);
  return at === -1 ? null : line.slice(at + toolboxCli.length + 1);
}

function lastedNl(since: number, now: number): string {
  const minutes = Math.floor((now - since) / 60_000);
  if (minutes < 1) return "minder dan een minuut";
  return minutes < 60 ? `${String(minutes)} min` : `${String(Math.floor(minutes / 60))} u ${String(minutes % 60)} min`;
}

export function runningLinesNl(run: string, now = Date.now(), found: Running[] = runningOn(resolve(run))): string[] {
  // The sessions are of the agents, and `session list` shows those.
  const others = found.filter(({ pid, name }) => pid !== process.pid && name !== "session" && name !== "running").sort((a, b) => a.since - b.since);
  const lines = others.flatMap(({ pid, name, since }) => {
    const command = commandOf(pid);
    // The program of an agent is in there as well, under the command that started it.
    return command === null && name === "agent" ? [] : [`loopt: ${command ?? name}, al ${lastedNl(since, now)}`];
  });
  if (lines.length > 0) return lines;
  if (others.length > 0) return ["loopt: een agent waarvan het commando al weg is. Wacht tot hij klaar is voordat je dezelfde opdracht opnieuw start"];
  return ["er loopt niets meer van deze run"];
}
