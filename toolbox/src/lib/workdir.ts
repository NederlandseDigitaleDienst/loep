import { lstatSync, readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { writeFileAtomic } from "./canonical.ts";

/** Where the agents of a run keep their own files: one folder per session. */
export const WORK_DIR = "werk";

/**
 * Make the folder of one session for its helper files and scripts, and return its absolute path.
 * Agents work side by side in one run. Two of them once wrote a helper script under the same
 * name in a shared folder, each with its own session in it; the second overwrote the first, and
 * one agent then measured under the other's session. Every task names this folder, so nothing
 * of one session lies where another agent writes. What is in it is sealed with the rest of the run.
 */
export async function makeWorkDir(runDir: string, session: string): Promise<string> {
  const dir = join(resolve(runDir), WORK_DIR, session);
  await mkdir(dir, { recursive: true });
  return dir;
}

/** Where an agent writes a file that loep keeps in the folder itself. */
export const draftOf = (dir: string, name: string): string => join(resolve(dir), WORK_DIR, name);

const modified = (path: string): number | null => {
  const found = lstatSync(path, { throwIfNoEntry: false });
  if (found === undefined) return null;
  // A link would let whoever wrote it have loep copy any file of the person into the run.
  if (!found.isFile()) throw new Error(`${path} is geen gewoon bestand`);
  return found.mtimeMs;
};

/**
 * Take over what an agent wrote for `name`, before loep checks it. An agent cannot write in the run folder
 * itself: the inventory and the manifest are there, and they say what a session may open and send (#177). The
 * newest of the two counts, so a person can still correct the file in its own place.
 */
export async function takeDraft(dir: string, name: string): Promise<void> {
  const draft = draftOf(dir, name);
  const written = modified(draft);
  if (written === null) return;
  const own = join(resolve(dir), name);
  const kept = modified(own);
  if (kept !== null && kept >= written) return;
  const text = readFileSync(draft, "utf8");
  if (kept !== null && readFileSync(own, "utf8") === text) return;
  await writeFileAtomic(own, text);
}
