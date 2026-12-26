import { copyFileSync, cpSync, existsSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { writeJson } from "./canonical.ts";
import { LOGIN_SESSION_FILE, loginForRun, RUN_SECRETS_FILE, type LoginMark } from "./login.ts";
import { runPace } from "./pace.ts";
import { EXTRA_FIXED_READS_FILE, readsForRun } from "./reads.ts";
import { SITE_CHECK_FILE, SITE_MODEL_FILE } from "./sitemodel.ts";
import { testEnvironmentsForRun } from "./writes.ts";

/*
 * A small run of its own next to a finished one: what a session needs to find the same site and its
 * states, and nothing that would let it write among the evidence. The run it comes from is only read,
 * so its seal and its signature hold.
 */

/** What a session needs of the run to find the site, its pages by label and its saved states, and the extra fixed read rules of a test server on this machine. */
const COPIED_FILES = ["inventory.json", "sample.json", SITE_MODEL_FILE, SITE_CHECK_FILE, EXTRA_FIXED_READS_FILE];

/** Replaces one origin by another in a text, and leaves an origin that only begins the same way (another port, a longer host) alone. */
export function originMover(from: string, to: string): (text: string) => string {
  const pattern = new RegExp(`${from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w.:-])`, "g");
  return (text) => (from === to ? text : text.replace(pattern, () => to));
}

/**
 * Fill `workspace` (an existing folder) with copies of what a session needs, and a manifest with the
 * pace, the login and the read requests of the run and without permission to send. With `move` the copies name
 * the site at another address, such as the preview of a release.
 */
export async function prepareSideRun(runDir: string, workspace: string, move?: (text: string) => string): Promise<{ login: LoginMark | null }> {
  const files = COPIED_FILES.filter((name) => existsSync(join(runDir, name)));
  if (existsSync(join(runDir, "recipes"))) cpSync(join(runDir, "recipes"), join(workspace, "recipes"), { recursive: true });
  for (const name of files) copyFileSync(join(runDir, name), join(workspace, name));
  if (move) {
    const recipes = existsSync(join(workspace, "recipes")) ? readdirSync(join(workspace, "recipes")).filter((name) => name.endsWith(".json")).map((name) => join("recipes", name)) : [];
    for (const name of [...files, ...recipes]) writeFileSync(join(workspace, name), move(readFileSync(join(workspace, name), "utf8")));
  }
  // The session of a person who logged in is used where it lies, never copied: it is a secret.
  // The secrets of the run hold here too: the same register, not a copy of it.
  for (const name of [LOGIN_SESSION_FILE, RUN_SECRETS_FILE]) if (existsSync(join(runDir, name))) symlinkSync(relative(workspace, resolve(runDir, name)), join(workspace, name));
  const login = loginForRun(runDir);
  const reads = readsForRun(runDir);
  // Its own manifest: the toolbox of today, the pace, the login and the read requests of the run, and no permission to send.
  // A site behind a login is only opened when a person declared it a test environment. That declaration was made for
  // this run and goes along, as the origins alone: without the name, and without permission to send (#988).
  const testEnvironments = login ? testEnvironmentsForRun(runDir) : [];
  await writeJson(join(workspace, "manifest.json"), { steps: [], ...runPace(runDir), ...(login ? { login } : {}), ...(testEnvironments.length > 0 ? { testEnvironments } : {}), ...(reads.length > 0 ? { reads } : {}) });
  return { login };
}
