import type { RawChoice } from "./backend.ts";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { addSite, fillNoLogin, NO_LOGIN, readBacklog } from "./backlog.ts";
import { readJson } from "../lib/canonical.ts";
import type { Evaluation } from "../lib/evaluation.ts";
import { fixturesOf, type Fixture } from "../lib/fixtures.ts";
import { keyCheckDeviates, keyCheckLinesNl } from "../lib/keycheck.ts";
import { homeDir } from "./paths.ts";

/*
 * The measurement before a release: loep on its own test sites, one with built-in defects and one that
 * should stay clean. Those are runs like any other, so they go through the regie and her procedure, and a
 * person reads the reports that come out. What loep adds is a backlog of their own: a real owner's site
 * and a test site in one file would end up in one `loep run`, and the fixtures would turn up in the
 * overview of the sites under audit.
 *
 * The hard pages are a second pair, for `--set lastig`: everything on them that looks wrong meets the norm, or
 * really does not. They answer how many findings are unfounded, and are not part of the measurement before a release.
 *
 * The testsite has to be running. loep checks that before an agent starts: a regie of hours against a
 * server nobody started fails on its first page and reads like a broken site.
 */

/** What `--set` takes, with the test sites it stands for and the recipe that serves them. */
export const METING_SETS: Record<string, { fixtures: Fixture[]; recipe: string }> = {
  gebreken: { fixtures: fixturesOf("defects"), recipe: "testsite" },
  lastig: { fixtures: fixturesOf("hard"), recipe: "testsite-lastig" },
};

/** The set a meting runs: the one that was named, else that of the site in `--only`, else the one before a release. */
export function metingSet(set: string | undefined, only: string | undefined): { fixtures: Fixture[]; recipe: string } {
  const holds = Object.values(METING_SETS).find(({ fixtures }) => fixtures.some((fixture) => fixture.slug === only));
  if (set === undefined) return holds ?? METING_SETS["gebreken"]!;
  const chosen = Object.hasOwn(METING_SETS, set) ? METING_SETS[set] : undefined;
  if (chosen === undefined) throw new Error(`--set moet ${Object.keys(METING_SETS).join(" of ")} zijn`);
  if (holds !== undefined && holds !== chosen) throw new Error(`${only} hoort niet bij --set ${set}`);
  return chosen;
}

/** Where a meting keeps its backlog, runs and state: never next to the sites of real owners. */
export function metingHome(): string {
  return join(homeDir(), "meting");
}

/**
 * The clone of the collection of sheets a meting sends its own sheets to, or null. Whoever runs measurements for loep
 * puts it there once, by hand: that is the yes. Without it loep sends nothing, as for everybody else.
 */
export function metingCollection(): string | null {
  const dir = join(metingHome(), "meetbladen");
  return existsSync(join(dir, ".git")) ? dir : null;
}

/** Whether the testsite answers, so that no agent starts against a server nobody started. */
export async function answering(url: string, timeoutMs = 5000): Promise<boolean> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), redirect: "manual" });
    return response.status < 500;
  } catch {
    return false;
  }
}

/** The fixtures that do not answer, in the order of the list. */
export async function silent(fixtures: Fixture[]): Promise<Fixture[]> {
  const silence: Fixture[] = [];
  for (const fixture of fixtures) if (!(await answering(fixture.url))) silence.push(fixture);
  return silence;
}

/**
 * Put the fixtures in the backlog of a meting; one that is already there keeps its settings. Only where nothing
 * is said about the login it is filled in: a testwebsite has a page with a password field, and the regie stops to ask about it.
 */
export function prepareBacklog(path: string, choose: () => RawChoice | null, fixtures: Fixture[] = fixturesOf("defects")): { added: Fixture[]; filled: Fixture[] } {
  const known = new Set(readBacklog(path).sites.map((site) => site.slug));
  const added: Fixture[] = [];
  const filled: Fixture[] = [];
  for (const fixture of fixtures) {
    if (known.has(fixture.slug)) {
      if (fillNoLogin(path, fixture.slug)) filled.push(fixture);
      continue;
    }
    // Only now: whoever has these testwebsites already needs no settings.
    const choice = choose();
    if (choice === null) throw new Error("loep weet nog niet met welke agent en welk model de meting draait; draai eerst loep setup");
    addSite(path, {
      choice,
      url: fixture.url,
      slug: fixture.slug,
      name: fixture.name,
      organisation: "Testsite",
      purpose: "verbeteren",
      sending: { allow: false, max: null, to: [] },
      alsoOrigins: [],
      neverOpen: [],
      login: NO_LOGIN,
      atOnce: 2,
      mailbox: null,
      vendorTags: [],
      note: fixture.noteNl,
    });
    added.push(fixture);
  }
  return { added, filled };
}

/**
 * How a fixture's judgement stands against the key of its site, once its run got as far as an
 * evaluation: the sentences the report has, and whether the two differ. Null when the run has no
 * evaluation yet, so a stopped or waiting run says nothing here (#781).
 */
export async function keyVerdictNl(runDir: string): Promise<{ deviates: boolean; linesNl: string[] } | null> {
  const file = join(runDir, "evaluation.json");
  if (!existsSync(file)) return null;
  const evaluation = await readJson<Evaluation>(file);
  if (!evaluation.keyCheck) return null;
  return { deviates: keyCheckDeviates(evaluation.keyCheck), linesNl: keyCheckLinesNl(evaluation.keyCheck, evaluation) };
}
