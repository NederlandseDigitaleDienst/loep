/**
 * `dev try`: measure the pages of a run with a change in what the site sends, and hold them against the same pages
 * without it. The run itself is only read. Every measurement is a run of its own in `--out`, marked as a part of a trial
 * (src/lib/change.ts), and can never become an evaluation.
 */
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { spawn, type ChildProcess } from "node:child_process";
import { isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readJson, sha256File, writeFileAtomic, writeJson } from "../lib/canonical.ts";
import { BANS_FILE } from "../lib/bans.ts";
import { CHANGE_FILE, parseChange, TRIAL_FILE, type Change } from "../lib/change.ts";
import { ignoreSecrets, LOGIN_SESSION_FILE, loginForRun, RUN_SECRETS_FILE, siteOriginOfRun } from "../lib/login.ts";
import { RECEIVED_DIR } from "../lib/received.ts";
import { EXTRA_FIXED_READS_FILE, readsForRun } from "../lib/reads.ts";
import { runNavigationDelayMs, SLOWED_FILE } from "../lib/pace.ts";
import { BLOCKADES_FILE } from "../session/blockade.ts";
import { isLocalHost } from "../lib/writes.ts";
import { SITE_CHECK_FILE, SITE_MODEL_FILE, type SiteCheck } from "../lib/sitemodel.ts";
import { compareTrial, trialMarkdown, type TrialComparison } from "../lib/trial.ts";
import type { Judgement } from "../lib/judgement.ts";
import { stepStart, writeManifest } from "../lib/manifest.ts";

const CLI = fileURLToPath(new URL("../cli.ts", import.meta.url));
export const WITHOUT = "zonder";
export const WITH = "met";
/** The third measurement: the pages without the change once more, after it. */
export const WITHOUT_AGAIN = "zonder-nogmaals";
/** In `--out`: what was compared, the finding the change is for, and what the agent said that used the page. */
export const COMPARISON_FILE = "uitkomst.json";
export const FINDING_FILE = "bevinding.md";
/** For a trial for more than one defect: which, each with its pages. An agent answers for each of them. */
export const DEFECTS_FILE = "gebreken.json";
export const JUDGEMENT_FILE = "beoordeling.json";
export const PROPOSAL_FILE = "voorstel.md";
/** With the pace a 429 left behind and what the site refused: a trial asks no more of a site than the run may. */
const COPIED_FILES = ["inventory.json", BANS_FILE, EXTRA_FIXED_READS_FILE, SLOWED_FILE, BLOCKADES_FILE];
const LINKED_FILES = [LOGIN_SESSION_FILE, RUN_SECRETS_FILE];
type Sample = { items: { url: string }[] } & Record<string, unknown>;

/**
 * A site model with only these pages, and the parts on the page types that are left. A page type whose example is not
 * among them is shown by one of its pages that is.
 */
export function modelForPages<T extends Record<string, unknown>>(model: T, urls: readonly string[]): T {
  const types = (model.pageTypes as { id: string; representative: string; pages: string[] }[])
    .map((type) => ({ ...type, pages: type.pages.filter((page) => urls.includes(page)) }))
    .filter((type) => type.pages.length > 0)
    .map((type) => (type.pages.includes(type.representative) ? type : { ...type, representative: type.pages[0]! }));
  const ids = new Set(types.map((type) => type.id));
  const kept: Record<string, unknown> = { ...model, pageTypes: types };
  for (const key of ["components", "content"]) {
    if (!Array.isArray(model[key])) continue;
    kept[key] = (model[key] as { pageTypes: string[] | string }[])
      .filter((entry) => !Array.isArray(entry.pageTypes) || entry.pageTypes.some((id) => ids.has(id)))
      .map((entry) => (Array.isArray(entry.pageTypes) ? { ...entry, pageTypes: entry.pageTypes.filter((id) => ids.has(id)) } : entry));
  }
  return kept as T;
}

/** The site model of the source for some of its pages. A part of a model that was checked was checked too; a model that was not, is not here either. */
async function copyModel(source: string, dir: string, urls: readonly string[]): Promise<void> {
  const path = join(source, SITE_MODEL_FILE);
  if (!existsSync(path)) throw new Error(`${source} heeft geen sitemodel; een proef meet pagina's van een onderzoek opnieuw, na check-site`);
  await writeJson(join(dir, SITE_MODEL_FILE), modelForPages(await readJson<Record<string, unknown>>(path), urls));
  const checkPath = join(source, SITE_CHECK_FILE);
  if (!existsSync(checkPath)) return;
  const check = await readJson<SiteCheck>(checkPath);
  if (check.ok && check.siteSha256 === (await sha256File(path))) await writeJson(join(dir, SITE_CHECK_FILE), { ...check, siteSha256: await sha256File(join(dir, SITE_MODEL_FILE)) });
}

/** The folders this process put a link in to the session of a person, until it takes it out or leaves the folder to an agent. */
const linked = new Set<string>();
const removeLinks = (dir: string): void => LINKED_FILES.forEach((name) => rmSync(join(dir, name), { force: true }));
/** The measurement that runs in a process of its own. */
const measuring = new Set<ChildProcess>();
const onEnd = (): void => {
  // Left alone it would go on in a folder the next start fills again.
  for (const child of measuring) child.kill("SIGTERM");
  linked.forEach(removeLinks);
};
const STOPS = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 } as const;
const onStop = (signal: NodeJS.Signals): void => {
  onEnd();
  // Whoever else listens, such as the harness that lets its agent stop first, ends this process itself.
  if (process.listenerCount(signal) === 1) process.exit(STOPS[signal as keyof typeof STOPS]);
};

/** Take the links in this folder out when this process is stopped before it does so itself. */
export function watchLinks(dir: string): void {
  if (linked.size === 0) {
    process.on("exit", onEnd);
    for (const signal of Object.keys(STOPS)) process.on(signal, onStop);
  }
  linked.add(dir);
}

/** From here on the links in this folder are not this process's to take out: an agent somebody else starts needs them after it ends. */
export function leaveLinks(dir: string): void {
  if (!linked.delete(dir) || linked.size > 0) return;
  process.off("exit", onEnd);
  for (const signal of Object.keys(STOPS)) process.off(signal, onStop);
}

/** The folder is made to hand something over or to keep, and copying it would follow these links to the session of a person. */
export function dropLinks(dir: string): void {
  removeLinks(dir);
  leaveLinks(dir);
}

/**
 * A run of its own on some pages of another: the same inventory, site model, login and reads, and no permission to send.
 * With `blind` its own files do not name the run it came from or say whether it has a change. With `record` the text
 * the site sends while it is measured is kept beside it, for whoever has to write a repair.
 */
export async function trialRun(source: string, dir: string, urls: readonly string[], change: Change | null, { blind = false, record = false }: { blind?: boolean; record?: boolean } = {}): Promise<void> {
  const startedAt = stepStart();
  mkdirSync(dir, { recursive: true });
  for (const name of COPIED_FILES) if (existsSync(join(source, name))) copyFileSync(join(source, name), join(dir, name));
  await copyModel(source, dir, urls);
  if (existsSync(join(source, "recipes"))) cpSync(join(source, "recipes"), join(dir, "recipes"), { recursive: true });
  // The session of a person and the register of secrets are used where they lie, never copied.
  ignoreSecrets(dir, LINKED_FILES);
  watchLinks(dir);
  for (const name of LINKED_FILES) if (existsSync(join(source, name))) symlinkSync(resolve(source, name), join(dir, name));
  const sample = await readJson<Sample>(join(source, "sample.json"));
  await writeJson(join(dir, "sample.json"), { ...sample, items: sample.items.filter((item) => urls.includes(item.url)) });
  const login = loginForRun(source);
  const reads = readsForRun(source);
  const navigationDelayMs = runNavigationDelayMs(source);
  await writeJson(join(dir, "manifest.json"), { steps: [], ...(login ? { login } : {}), ...(reads.length > 0 ? { reads } : {}), ...(navigationDelayMs === null ? {} : { navigationDelayMs }) });
  const about = blind ? {} : { source: resolve(source), changed: change !== null };
  await writeJson(join(dir, TRIAL_FILE), about);
  if (change) await writeJson(join(dir, CHANGE_FILE), change);
  if (record) mkdirSync(join(dir, RECEIVED_DIR));
  await writeManifest(dir, { command: "try", startedAt, ...about });
}

export type TrialStep = "collect" | "contrast" | "states";
/** What the comparison reads. What `states` records is not compared, so it is left out. */
const TRIAL_STEPS: TrialStep[] = ["collect", "contrast"];

/** Measure a trial run with the steps a person would give, each a process of its own: the safety of the sweep holds as it does there. */
export async function measureTrial(dir: string, options: { atOnce?: number | undefined; steps?: readonly TrialStep[]; say?: (line: string) => void }): Promise<void> {
  for (const step of options.steps ?? TRIAL_STEPS) {
    options.say?.(`${step} in ${dir}`);
    const { code, stderr } = await new Promise<{ code: number; stderr: string }>((done) => {
      const child = spawn(process.execPath, [CLI, "audit", step, "--run", dir, ...(options.atOnce ? ["--at-once", String(options.atOnce)] : [])], { stdio: ["ignore", "ignore", "pipe"] });
      measuring.add(child);
      let text = "";
      child.stderr.on("data", (chunk: Buffer) => (text += chunk.toString("utf8")));
      child.on("error", (error) => done({ code: 1, stderr: error.message }));
      child.on("close", (exit) => {
        measuring.delete(child);
        done({ code: exit ?? 1, stderr: text });
      });
    });
    if (code !== 0) throw new Error(`${step} is mislukt in ${dir}: ${/^loep: .*/m.exec(stderr)?.[0].slice(6) ?? stderr.trim().split("\n").at(-1)}`);
  }
}

export interface TryOptions {
  run: string;
  change: string;
  /** A file with the finding the change is for, as the evaluation has it: what is wrong, where, and for whom. */
  finding: string;
  out: string;
  /** Addresses of the sample to measure; every page of the sample when left out. */
  pages?: readonly string[] | undefined;
  atOnce?: number | undefined;
  say?: (line: string) => void;
}

export async function tryChange(options: TryOptions): Promise<{ comparison: TrialComparison; proposal: string }> {
  const change = parseChange(readFileSync(options.change, "utf8"), options.change);
  const known = await pagesToTry(options.run, options.out);
  if (existsSync(options.out)) throw new Error(`${options.out} bestaat al; elke proef krijgt een eigen map`);
  const findingNl = existsSync(options.finding) ? readFileSync(options.finding, "utf8").trim() : "";
  if (findingNl === "") throw new Error(`${options.finding} is er niet of is leeg; zet er de bevinding in waar de oplossing voor is: wat er mis is, waar, en wie er last van heeft`);
  const urls = options.pages?.length ? options.pages : known;
  const strange = urls.filter((url) => !known.includes(url));
  if (strange.length > 0) throw new Error(`niet in de steekproef van ${options.run}: ${strange.join(", ")}`);
  const [without, withChange, again] = [WITHOUT, WITH, WITHOUT_AGAIN].map((name) => join(options.out, name)) as [string, string, string];
  // The site of now, not the evidence of then. Before and after the change: what differs between those two, the site does by itself.
  for (const [dir, own] of [[without, null], [withChange, change], [again, null]] as const) await measureVersion(options.run, dir, urls, own, options);
  const comparison = await finishTrial(options.out, [without, again], change, findingNl);
  return { comparison, proposal: await writeProposal(options.out) };
}

/** The pages of a run that a change can be tried on, or an error that says why it cannot be tried there. */
export async function pagesToTry(run: string, out: string): Promise<string[]> {
  const samplePath = join(run, "sample.json");
  if (!existsSync(samplePath)) throw new Error(`${run} heeft geen steekproef; een proef meet pagina's van een onderzoek opnieuw`);
  if (existsSync(join(run, CHANGE_FILE))) throw new Error(`${run} is zelf een proef; geef het onderzoek op waar de proef over gaat`);
  const inside = relative(resolve(run), resolve(out));
  if (!/^\.\.(?:[\\/]|$)/.test(inside) && !isAbsolute(inside)) throw new Error(`${out} ligt in het onderzoek zelf; een proef komt ernaast, want het onderzoek blijft zoals het is`);
  const origin = siteOriginOfRun(run);
  if (loginForRun(run) && !(origin && isLocalHost(new URL(origin).hostname))) throw new Error("een oplossing uitproberen achter een inlog kan nu alleen op een lokaal adres: een proef krijgt de verklaring van de testomgeving niet mee, want daarmee zou hij ook mogen versturen");
  return (await readJson<Sample>(samplePath)).items.map((item) => item.url);
}

/** One measurement of a trial: a run of its own with or without the change, which keeps no link to the session of a person. */
export async function measureVersion(source: string, dir: string, urls: readonly string[], change: Change | null, options: { atOnce?: number | undefined; say?: (line: string) => void; record?: boolean }): Promise<void> {
  try {
    await trialRun(source, dir, urls, change, { record: options.record ?? false });
    await measureTrial(dir, options);
  } finally {
    dropLinks(dir);
  }
}

/** Hold the measurement with the change in the folder of a trial against those without it, and keep what came out with the finding. */
export async function finishTrial(out: string, without: readonly string[], change: Change, findingNl: string): Promise<TrialComparison> {
  const comparison = compareTrial(without, join(out, WITH), change);
  await writeFileAtomic(join(out, FINDING_FILE), `${findingNl}\n`);
  await writeJson(join(out, COMPARISON_FILE), comparison);
  return comparison;
}

/** The run a trial is about. */
export async function sourceOfTrial(out: string): Promise<string> {
  const path = join(out, WITH, TRIAL_FILE);
  if (!existsSync(path)) throw new Error(`${out} is geen proef; die maak je met loep dev try --run <run> --change <bestand> --finding <bestand> --out <map>`);
  return (await readJson<{ source: string }>(path)).source;
}

/** Write the proposal from what lies in the folder of the trial: again after the agent that used the page gave its answer. */
export async function writeProposal(out: string): Promise<string> {
  const path = join(out, WITH, CHANGE_FILE);
  const judgement = join(out, JUDGEMENT_FILE);
  const proposal = join(out, PROPOSAL_FILE);
  await writeFileAtomic(
    proposal,
    trialMarkdown(parseChange(readFileSync(path, "utf8"), path), await readJson<TrialComparison>(join(out, COMPARISON_FILE)), readFileSync(join(out, FINDING_FILE), "utf8"), existsSync(judgement) ? await readJson<Judgement>(judgement) : null),
  );
  return proposal;
}
