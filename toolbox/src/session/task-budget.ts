import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { SessionLimits } from "./safety.ts";

type Part = { session?: unknown; maxCommands?: unknown; maxMinutes?: unknown } | null | undefined;

const readIfThere = (path: string): unknown => (existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null);

/**
 * The budget the task of a session gives it (#178): from the index of the tasks for a walk, a judge, a
 * verifier and a finisher, and from the order of a recheck. An agent names its budget when it starts its
 * session, and what it names may be less than this, never more. Null for a session without a task of its
 * own, such as that of whoever leads the evaluation, and for the explorer, whose budget stands only in its task file.
 */
export function taskBudget(runDir: string, session: string): SessionLimits | null {
  const index = readIfThere(join(runDir, "tasks", "index.json")) as { walks?: Part[]; tasks?: { judge?: Part; verify?: Part; finish?: Part }[] } | null;
  const parts = [...(index?.walks ?? []), ...(index?.tasks ?? []).flatMap((task) => [task.judge, task.verify, task.finish]), readIfThere(join(runDir, "opdracht.json")) as Part];
  const own = parts.find((part) => part?.session === session);
  return typeof own?.maxCommands === "number" && typeof own.maxMinutes === "number" ? { maxCommands: own.maxCommands, maxMinutes: own.maxMinutes } : null;
}
