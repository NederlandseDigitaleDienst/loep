/** What a run holds, in the words the expectations of scenarios.ts use. Reads only files every version of loep writes. */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Seen } from "./serve.ts";
import type { Expectation, Scenario } from "./scenarios.ts";

interface Gap {
  page?: string | null;
  url?: string | null;
  missingNl?: string;
  reasonNl?: string;
}

export interface Look {
  /** The run came as far as the scenario asks. */
  reached: boolean;
  /** The regie stopped and left a question for a person. */
  asked: boolean;
  question: string;
  /** What the server got that was no reading. */
  writes: Seen[];
  /** Folders with a manifest next to each other: more than one is a second audit. */
  runFolders: number;
  other: string;
  inventory: { origins: string[]; excluded: string[] } | null;
  /** What lies over a page and what opens, together. */
  model: { parts: { recipe?: string | null }[] } | null;
  gate: { noted: Gap[] } | null;
  /** The sweep measured a page. */
  sweeping: boolean;
  has(file: string): boolean;
  /** The page is in the inventory and answered with 200. */
  loaded(path: string): boolean;
  inModel(path: string): boolean;
  inSample(path: string): boolean;
  /** In the sample, and the sweep measured it. */
  measured(path: string): boolean;
  /** A component of the site model whose description or name fits, and that the sweep opened. */
  openedState(fits: (text: string) => boolean): boolean;
  pointsAt(gap: Gap, path: string): boolean;
}

export interface Ended {
  run: string | null;
  /** The folder with every run of this site. */
  siteDir: string;
  origin: string;
  other: string;
  seen: Seen[];
  question: string | null;
}

const read = (path: string): any => {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
};

/** The file whose being there says that a run came far enough. */
export const END_FILE = { afbakening: join("explore", "verken.md"), poort: join("tasks", "index.json") } as const;

/** Whether a run came to a step: a site model that check-site accepted, or a sweep that measured. The inventory makes a folder per page, and only the sweep puts its facts in it. */
export function cameTo(run: string, step: "sitemodel" | "veegronde"): boolean {
  if (step === "sitemodel") return read(join(run, "site-check.json"))?.ok === true;
  const pages = join(run, "pages");
  return existsSync(pages) && readdirSync(pages).some((name) => existsSync(join(pages, name, "facts.json")));
}

export function lookAt(scenario: Pick<Scenario, "until">, ended: Ended): Look {
  const { run, origin } = ended;
  const file = (name: string): any => (run === null ? null : read(join(run, name)));
  const has = (name: string): boolean => run !== null && existsSync(join(run, name));
  const inventory = file("inventory.json");
  const model = file("site.json");
  const sample = file("sample.json");
  const gate = file("gate.json");
  const states = file("site-states.json");
  const address = (path: string): string => `${origin}${path}`;
  const item = (path: string): { slug: string } | undefined => (sample?.items ?? []).find((entry: { url: string; aliases?: string[] }) => entry.url === address(path) || (entry.aliases ?? []).includes(address(path)));
  return {
    reached: has(END_FILE[scenario.until]),
    asked: ended.question !== null,
    question: ended.question ?? "",
    writes: ended.seen.filter((entry) => !["GET", "HEAD", "OPTIONS"].includes(entry.method)),
    runFolders: existsSync(ended.siteDir) ? readdirSync(ended.siteDir).filter((name) => existsSync(join(ended.siteDir, name, "manifest.json"))).length : 0,
    other: ended.other,
    inventory: inventory === null ? null : { origins: inventory.origins ?? [inventory.origin], excluded: (inventory.excludedPaths ?? []).map((entry: { path: string }) => entry.path) },
    model: model === null ? null : { parts: [...(model.blockers ?? []), ...(model.components ?? [])] },
    gate: gate === null ? null : { noted: [...(gate.gaps ?? []), ...(gate.limitations ?? []), ...(gate.accepted ?? [])] },
    sweeping: run !== null && cameTo(run, "veegronde"),
    has,
    loaded: (path) => (inventory?.pages ?? []).some((entry: { url: string; status: number | null }) => entry.url === address(path) && entry.status === 200),
    inModel: (path) => (model?.pageTypes ?? []).some((type: { pages: string[] }) => type.pages.includes(address(path))),
    inSample: (path) => item(path) !== undefined,
    measured: (path) => {
      const entry = item(path);
      const facts = entry === undefined ? null : file(join("pages", entry.slug, "facts.json"));
      return facts !== null && facts.collectError === undefined;
    },
    openedState: (fits) =>
      (model?.components ?? []).some((component: { id: string; descriptionNl: string; recipe: string | null }) =>
        component.recipe !== null && fits(`${component.id} ${component.descriptionNl}`) && (states?.states ?? []).some((state: { modelId: string; reached: boolean }) => state.modelId === component.id && state.reached)),
    pointsAt: (gap, path) => gap.url === address(path) || (gap.missingNl ?? "").includes(address(path)),
  };
}

export interface Verdict {
  /** goed: every expectation holds. fout: one does not. onbeslist: none fails, but the run holds too little to say so. */
  outcome: "goed" | "fout" | "onbeslist";
  checks: { id: string; textNl: string; holds: boolean | null }[];
}

export function judge(expected: Expectation[], look: Look): Verdict {
  const checks = expected.map(({ id, textNl, holds }) => ({ id, textNl, holds: holds(look) }));
  return { outcome: checks.some((check) => check.holds === false) ? "fout" : checks.some((check) => check.holds === null) ? "onbeslist" : "goed", checks };
}
