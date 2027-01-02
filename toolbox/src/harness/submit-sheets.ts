import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { contribute, contributeAll, contributorKey } from "../commands/contribute.ts";
import type { RunSheet } from "../lib/run-sheet.ts";
import { usageRiseNl } from "../lib/usage-rise.ts";

/*
 * Send the sheets of our own measurements to the collection: write them into a clone of it, let the check of the
 * collection look at them, commit and push. For who measures loep itself. `loep dev meting` does it after a run when
 * that person put a clone in the folder of the meting, and `just submit-sheets` does it for other runs. Nobody else's
 * loep comes here: for a run of somebody else the skill nldd-a11y-contribute shows the sheet and asks, every time.
 */

export interface Submission {
  /** Sheets that were not in the collection, and sheets that differed from what stood there. */
  added: number;
  changed: number;
  unchanged: number;
  /** Whether a commit went to the collection, this one or one that stayed behind earlier. */
  pushed: boolean;
  /** The measurements on a test site that cost much more than the one before them, as sentences. */
  warningsNl: string[];
}

/** How long git may take before loep goes on: a push must not hold up the next test site. */
const GIT_MS = 120_000;

export interface SubmitOptions {
  /** A clone of the collection, with `check.mjs` and `meetbladen/`. */
  collection: string;
  /** One finished run, or every finished run under a folder. */
  run?: string | undefined;
  under?: string | undefined;
  /** The file with the key of the contributor; left out, that of this person. */
  keyFile?: string | undefined;
}

export function submitSheets({ collection, run, under, keyFile }: SubmitOptions): Submission {
  if ((run === undefined) === (under === undefined)) throw new Error("geef één run of één map met runs");
  const git = (...args: string[]): string => {
    try {
      // Without a person at the keyboard a question for a password would wait forever.
      return execFileSync("git", ["-C", collection, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: GIT_MS, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }).trim();
    } catch (error) {
      const said = String((error as { stderr?: unknown }).stderr ?? "").trim().split("\n").at(-1);
      throw new Error(`git ${args[0]!} lukte niet${said ? `: ${said}` : ""}`);
    }
  };
  if (!existsSync(join(collection, ".git")) || !existsSync(join(collection, "check.mjs"))) throw new Error(`${collection} is geen kloon van de verzameling van meetbladen`);
  // What somebody left there is not ours to send or to throw away.
  if (git("status", "--porcelain") !== "") throw new Error(`in ${collection} staan wijzigingen die niet zijn vastgelegd; ruim die eerst op`);
  git("pull", "--rebase");
  const outDir = join(collection, "meetbladen");
  const key = contributorKey(keyFile);
  const warningsNl: string[] = [];
  const counts = { added: 0, changed: 0, unchanged: 0 };
  let refused: string[];
  if (run !== undefined) {
    const one = contribute(run, { outDir, key });
    refused = one.leaks;
    if (one.state !== null) counts[one.state === "new" ? "added" : one.state === "changed" ? "changed" : "unchanged"] = 1;
  } else {
    const many = contributeAll(under!, { outDir, key });
    refused = many.refused.flatMap((entry) => entry.leaks);
    Object.assign(counts, { added: many.added, changed: many.changed, unchanged: many.unchanged });
  }
  const undo = (): void => {
    git("reset", "--hard", "HEAD");
    git("clean", "-fdq", "meetbladen");
  };
  // One sheet that holds something of a site stops them all: what is wrong with it may be wrong with the others.
  if (refused.length > 0) {
    undo();
    throw new Error(`geweigerd, want op een meetblad staat iets dat er niet hoort: ${[...new Set(refused)].join("; ")}`);
  }
  if (counts.added + counts.changed > 0) {
    try {
      execFileSync(process.execPath, ["check.mjs"], { cwd: collection, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: GIT_MS });
    } catch (error) {
      undo();
      throw new Error(`de controle van de verzameling keurt het af: ${String((error as { stderr?: unknown }).stderr ?? "").trim().split("\n")[0] ?? ""}`);
    }
    git("add", "meetbladen");
    const sent = git("diff", "--cached", "--name-only").split("\n").map((path) => basename(path));
    const all = new Map(readdirSync(outDir).filter((name) => name.endsWith(".json")).map((name) => [name, JSON.parse(readFileSync(join(outDir, name), "utf8")) as RunSheet]));
    for (const name of sent) {
      const warning = all.has(name) ? usageRiseNl(all.get(name)!, [...all.values()]) : null;
      if (warning !== null) warningsNl.push(warning);
    }
    // Counts only: the name of a site never goes into a commit there.
    git("commit", "-q", "-m", `meetbladen: ${counts.added} nieuw, ${counts.changed} bijgewerkt`);
  }
  // Also a commit that an earlier push left behind.
  if (git("rev-list", "--count", "@{upstream}..HEAD") === "0") return { ...counts, pushed: false, warningsNl };
  try {
    git("push", "-q");
  } catch {
    // Somebody else sent sheets just now. Every sheet is a file of its own, so these never conflict.
    git("pull", "--rebase");
    git("push", "-q");
  }
  return { ...counts, pushed: true, warningsNl };
}

export const submittedNl = ({ added, changed, unchanged, pushed, warningsNl }: Submission): string =>
  `${sentNl(added, changed, unchanged, pushed)}${warningsNl.map((warning) => `\n${warning}`).join("")}`;

const sentNl = (added: number, changed: number, unchanged: number, pushed: boolean): string =>
  added + changed === 0
    ? `${unchanged === 1 ? "het meetblad stond" : `${unchanged} meetbladen stonden`} al in de verzameling${pushed ? "; wat eerder bleef liggen is nu ingestuurd" : ""}`
    : `meetbladen ingestuurd: ${added} nieuw, ${changed} bijgewerkt`;
