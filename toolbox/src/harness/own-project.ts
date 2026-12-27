import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { realPathOf, within } from "./fence/policy.ts";
import { homeDir, repoRoot, stateDir } from "./paths.ts";

/*
 * An agent takes the nearest git repository at or above the folder it works in for its project. OpenCode then
 * lists every folder in it, and Claude Code puts its git status in the question to the model. A person whose
 * home folder is a repository, also an empty one, so had the agents walk everything they own. A repository of
 * its own in the work folder ends that search there, with the fence and without it.
 */

/** What git needs to see a repository, and no more. Written by loep, so it takes no git on the machine. */
const FILES: Record<string, string> = {
  HEAD: "ref: refs/heads/main\n",
  config: "[core]\n\trepositoryformatversion = 0\n\tfilemode = true\n\tbare = false\n",
};

/** Make `dir` a project of its own, and return the folder that makes it one. An agent may not write in that. */
export function ownProject(dir: string): string {
  const git = join(dir, ".git");
  const there = lstatSync(git, { throwIfNoEntry: false });
  // Outside the state of loep a repository belongs to somebody, and it already ends the search.
  if (there !== undefined && !within(realPathOf(dir), realPathOf(stateDir()))) return git;
  // A file or a link here names a repository elsewhere, which is what this is to prevent.
  if (there !== undefined && !there.isDirectory()) rmSync(git);
  for (const name of ["objects", "refs", "info"]) mkdirSync(join(git, name), { recursive: true, mode: 0o700 });
  for (const [name, text] of Object.entries(FILES)) {
    const path = join(git, name);
    // Only on a difference: another agent in this folder can be reading it.
    if (!existsSync(path) || readFileSync(path, "utf8") !== text) writeFileSync(path, text, { mode: 0o600 });
  }
  return git;
}

/**
 * What keeps the git of an agent, wherever it runs it, out of a repository above the runs: its work folder is a
 * project of its own, but the folder of the run is not, because loep seals what is in there. Git does not look
 * in a folder of this list on its way up. The checkout of loep is no secret, and its own commands may need it.
 */
export function gitCeilings(env: NodeJS.ProcessEnv, run: string | null): NodeJS.ProcessEnv {
  const ceilings = new Set((env["GIT_CEILING_DIRECTORIES"] ?? "").split(delimiter).filter((path) => path !== ""));
  for (const start of [homeDir(), ...(run === null ? [] : [dirname(run)])]) {
    for (let at = realPathOf(start); ; at = dirname(at)) {
      if (at !== realPathOf(repoRoot)) ceilings.add(at);
      if (at === dirname(at)) break;
    }
  }
  return { GIT_CEILING_DIRECTORIES: [...ceilings].join(delimiter) };
}

/** The folder above `dir` that is a git repository, or null. A repository of `dir` itself is the choice of whoever made it. */
export function repositoryAbove(dir: string): string | null {
  const start = resolve(dir);
  if (existsSync(join(start, ".git"))) return null;
  for (let at = dirname(start); ; at = dirname(at)) {
    if (existsSync(join(at, ".git"))) return at;
    if (at === dirname(at)) return null;
  }
}
