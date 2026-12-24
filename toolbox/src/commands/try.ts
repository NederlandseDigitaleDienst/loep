/**
 * `dev try`: measure the pages of a run with a change in what the site sends, and hold them against the same pages
 * without it. The run itself is only read. Both measurements are runs of their own in `--out`; the one with the change
 * is a trial (src/lib/change.ts) and can never become an evaluation.
 */
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { spawn } from "node:child_process";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readJson, sha256File, writeFileAtomic, writeJson } from "../lib/canonical.ts";
import { CHANGE_FILE, parseChange, type Change } from "../lib/change.ts";
import { LOGIN_SESSION_FILE, loginForRun, RUN_SECRETS_FILE } from "../lib/login.ts";
import { EXTRA_FIXED_READS_FILE, readsForRun } from "../lib/reads.ts";
import { SITE_CHECK_FILE, SITE_MODEL_FILE, type SiteCheck } from "../lib/sitemodel.ts";
import { compareTrial, trialMarkdown, type TrialComparison } from "../lib/trial.ts";
import { stepStart, writeManifest } from "../lib/manifest.ts";

const CLI = fileURLToPath(new URL("../cli.ts", import.meta.url));
export const WITHOUT = "zonder";
export const WITH = "met";
const COPIED_FILES = ["inventory.json", EXTRA_FIXED_READS_FILE];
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

/** A run of its own on some pages of another: the same inventory, site model, login and reads, and no permission to send. */
export async function trialRun(source: string, dir: string, urls: readonly string[], change: Change | null): Promise<void> {
  const startedAt = stepStart();
  mkdirSync(dir, { recursive: true });
  for (const name of COPIED_FILES) if (existsSync(join(source, name))) copyFileSync(join(source, name), join(dir, name));
  await copyModel(source, dir, urls);
  if (existsSync(join(source, "recipes"))) cpSync(join(source, "recipes"), join(dir, "recipes"), { recursive: true });
  // The session of a person and the register of secrets are used where they lie, never copied.
  for (const name of [LOGIN_SESSION_FILE, RUN_SECRETS_FILE]) if (existsSync(join(source, name))) symlinkSync(resolve(source, name), join(dir, name));
  const sample = await readJson<Sample>(join(source, "sample.json"));
  await writeJson(join(dir, "sample.json"), { ...sample, items: sample.items.filter((item) => urls.includes(item.url)) });
  const login = loginForRun(source);
  const reads = readsForRun(source);
  await writeJson(join(dir, "manifest.json"), { steps: [], ...(login ? { login } : {}), ...(reads.length > 0 ? { reads } : {}) });
  if (change) await writeJson(join(dir, CHANGE_FILE), change);
  await writeManifest(dir, { command: "try", startedAt, source: resolve(source), changed: change !== null });
}

export type TrialStep = "collect" | "contrast" | "states";
const TRIAL_STEPS: TrialStep[] = ["collect", "contrast", "states"];

/** Measure a trial run with the steps a person would give, each a process of its own: the safety of the sweep holds as it does there. */
export async function measureTrial(dir: string, options: { atOnce?: number | undefined; steps?: readonly TrialStep[]; say?: (line: string) => void }): Promise<void> {
  for (const step of options.steps ?? TRIAL_STEPS) {
    options.say?.(`${step} in ${dir}`);
    const { code, stderr } = await new Promise<{ code: number; stderr: string }>((done) => {
      const child = spawn(process.execPath, [CLI, "audit", step, "--run", dir, ...(options.atOnce ? ["--at-once", String(options.atOnce)] : [])], { stdio: ["ignore", "ignore", "pipe"] });
      let text = "";
      child.stderr.on("data", (chunk: Buffer) => (text += chunk.toString("utf8")));
      child.on("error", (error) => done({ code: 1, stderr: error.message }));
      child.on("close", (exit) => done({ code: exit ?? 1, stderr: text }));
    });
    if (code !== 0) throw new Error(`${step} is mislukt in ${dir}: ${stderr.trim().split("\n").at(-1) ?? "zonder melding"}`);
  }
}

export interface TryOptions {
  run: string;
  change: string;
  out: string;
  /** Addresses of the sample to measure; every page of the sample when left out. */
  pages?: readonly string[] | undefined;
  atOnce?: number | undefined;
  say?: (line: string) => void;
}

export async function tryChange(options: TryOptions): Promise<{ comparison: TrialComparison; proposal: string }> {
  const change = parseChange(readFileSync(options.change, "utf8"), options.change);
  const samplePath = join(options.run, "sample.json");
  if (!existsSync(samplePath)) throw new Error(`${options.run} heeft geen steekproef; een proef meet pagina's van een onderzoek opnieuw`);
  if (existsSync(join(options.run, CHANGE_FILE))) throw new Error(`${options.run} is zelf een proef; geef het onderzoek op waar de proef over gaat`);
  if (existsSync(options.out)) throw new Error(`${options.out} bestaat al; elke proef krijgt een eigen map`);
  const known = (await readJson<Sample>(samplePath)).items.map((item) => item.url);
  const urls = options.pages?.length ? options.pages : known;
  const strange = urls.filter((url) => !known.includes(url));
  if (strange.length > 0) throw new Error(`niet in de steekproef van ${options.run}: ${strange.join(", ")}`);
  const [without, withChange] = [join(options.out, WITHOUT), join(options.out, WITH)];
  // The site of now, not the evidence of then: between the two the site may have changed by itself.
  for (const [dir, own] of [[without, null], [withChange, change]] as const) {
    await trialRun(options.run, dir, urls, own);
    await measureTrial(dir, options);
  }
  const comparison = compareTrial(without, withChange, change);
  await writeJson(join(options.out, "uitkomst.json"), comparison);
  const proposal = join(options.out, "voorstel.md");
  await writeFileAtomic(proposal, trialMarkdown(change, comparison));
  return { comparison, proposal };
}
