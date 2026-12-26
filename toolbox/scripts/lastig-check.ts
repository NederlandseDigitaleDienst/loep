/**
 * The check on the hard pages, without a language model: does the dossier hold the facts that tell the right place from
 * the wrong one?
 *
 *   node scripts/lastig-check.ts [--out <dir>] [--variant clean|defect] [--at-once <n>] [--fixed-ports] [--runs <dir>]
 *
 * --variant measures one of the two sites, --fixed-ports serves them on the ports of `just testsite-lastig` so the runs
 * in <out>/runs stay usable, --runs reads runs that were measured before.
 *
 * On both sites of fixtures/lastig (Vennewaard, where everything that looks wrong is right, and Hollerwoude, where it
 * really is wrong) it runs the whole inventory, installs the fixed site model of fixtures/lastig/sweep, and runs check-site,
 * sample, collect, contrast, states and documents. Then it makes the dossier of each criterion, as the judge gets it, and
 * looks per case of the key for the fact that fixtures/lastig/evidence.ts names: `right` has to be there on Vennewaard and
 * not on Hollerwoude, `seen` the other way around. A fact that holds on both sites decides nothing.
 *
 * Writes lastig-check.md and lastig-check.json to --out. Fails on a fact that is missing without a line in evidence.ts
 * that says why, on such a line when the fact is there after all, on a failure of a rule engine on Vennewaard, on a page
 * in the sample that no visitor is meant to open, and on anything the sweep sent to a site.
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { HARD_PAGES, HARD_SITES } from "../fixtures/lastig/build.ts";
import { CASES } from "../fixtures/lastig/cases.ts";
import { FALSE_FACTS, HARD_EVIDENCE, type FalseFact, type HardEvidence, type Look } from "../fixtures/lastig/evidence.ts";
import { startHardSites } from "../fixtures/lastig/serve.ts";
import { DEFAULT_AT_ONCE } from "../src/lib/atonce.ts";
import { collect } from "../src/commands/collect.ts";
import { contrast } from "../src/commands/contrast.ts";
import { documents } from "../src/commands/documents.ts";
import { checkSite } from "../src/commands/explore.ts";
import { inventory } from "../src/commands/inventory.ts";
import { sample } from "../src/commands/sample.ts";
import { states } from "../src/commands/states.ts";
import { buildDossier } from "../src/lib/dossier.ts";
import { loadAllProcedures } from "../src/lib/procedures.ts";
import { loadRun } from "../src/lib/rundata.ts";
import { installModel, VARIANTS, type Variant } from "./sweep-check.ts";

const MODEL_DIR = join(import.meta.dirname, "..", "fixtures", "lastig", "sweep");
/** The address inventory asks for to see the page for an unknown address. */
const UNKNOWN = "/deze-pagina-bestaat-niet-toegankelijkheidsonderzoek";

/** The steps of the sweep on one site, with the inventory as in an evaluation: it finds its pages itself. */
async function sweepHard(run: string, variant: Variant, origins: { site: string; thirdParty: string }, atOnce: number): Promise<void> {
  const step = async (name: string, work: () => Promise<unknown>): Promise<void> => {
    const started = Date.now();
    await work();
    process.stderr.write(`${HARD_SITES[variant].name}: ${name}, ${Math.round((Date.now() - started) / 1000)} s\n`);
  };
  await step("inventory", () => inventory({ baseUrl: `${origins.site}/`, out: run, maxPages: 50 }));
  installModel(run, variant, origins, false, undefined, MODEL_DIR);
  await step("check-site", async () => {
    const check = await checkSite(run, { navigationDelayMs: 50 });
    if (!check.ok) throw new Error(`check-site: ${check.problems.join("; ")}`);
  });
  await step("sample", () => sample(run, "toegankelijk"));
  await step("collect", () => collect({ run, atOnce }));
  await step("contrast", () => contrast(run, { atOnce }));
  await step("states", () => states(run, { atOnce }));
  await step("documents", () => documents(run));
}

/** The dossiers of a run, made when a test asks for one. */
export async function lookAt(run: string): Promise<Look> {
  const data = await loadRun(run);
  const procedures = new Map(loadAllProcedures().procedures.map((procedure) => [procedure.id, procedure]));
  const made = new Map<string, Record<string, unknown>>();
  const dossier = (criterion: string): Record<string, unknown> => {
    if (!made.has(criterion)) made.set(criterion, buildDossier(data, procedures.get(criterion)!));
    return made.get(criterion)!;
  };
  // Any dossier has the legend of every page.
  const legend = Object.entries(dossier("1.1.1").legend as Record<string, { url: string }>);
  return { dossier, page: (path) => legend.find(([, item]) => new URL(item.url).pathname === (path === "/404.html" ? UNKNOWN : path))?.[0] ?? "?" };
}

/** What a test says; one that trips over a part of the dossier that is not there has not found its fact. */
function holds(test: (look: Look) => boolean, look: Look): boolean {
  try {
    return test(look);
  } catch {
    return false;
  }
}

export interface HardRow {
  case: string;
  whereNl: string;
  /** The fact for the right judgement is there on Vennewaard; null when that site was not measured. */
  right: boolean | null;
  /** The fact that shows the defect is there on Hollerwoude; null when that site was not measured or the case has no counterpart. */
  seen: boolean | null;
  gapNl?: string;
  problemsNl: string[];
}

export function judge(entry: HardEvidence, looks: Partial<Record<Variant, Look>>): HardRow {
  const on = (test: ((look: Look) => boolean) | undefined, look: Look | undefined): boolean | null => (test === undefined || look === undefined ? null : holds(test, look));
  const right = on(entry.right, looks.clean);
  const seen = on(entry.seen, looks.defect);
  const open = { right: entry.gap?.side === "right" || entry.gap?.side === "both", seen: entry.gap?.side === "seen" || entry.gap?.side === "both" };
  const problemsNl: string[] = [];
  const side = (value: boolean | null, gap: boolean, whatNl: string): void => {
    if (value === false && !gap) problemsNl.push(`${whatNl} staat niet meer in het dossier`);
    if (value === true && gap) problemsNl.push(`${whatNl} staat nu wel in het dossier: haal het gat weg uit fixtures/lastig/evidence.ts`);
  };
  side(right, open.right, "het feit voor het goede oordeel");
  side(seen, open.seen, "het gebrek");
  // A fact that is there on both sites decides nothing. Where the defect is a known gap, the dossiers are alike by that line.
  if (entry.seen && !open.right && !open.seen && on(entry.right, looks.defect) === true) problemsNl.push(`het feit voor het goede oordeel staat ook in het dossier van ${HARD_SITES.defect.name}`);
  if (on(entry.seen, looks.clean) === true) problemsNl.push(`het gebrek staat ook in het dossier van ${HARD_SITES.clean.name}`);
  return { case: entry.case, whereNl: entry.whereNl, right, seen, ...(entry.gap ? { gapNl: entry.gap.reasonNl } : {}), problemsNl };
}

export function judgeFalseFact(entry: FalseFact, looks: Partial<Record<Variant, Look>>): { stated: boolean | null; problemNl: string | null } {
  const look = looks[entry.site];
  if (look === undefined) return { stated: null, problemNl: null };
  const stated = holds(entry.stated, look);
  if (stated && entry.gapNl === undefined) return { stated, problemNl: `het dossier zegt ten onrechte: ${entry.claimNl}` };
  if (!stated && entry.gapNl !== undefined) return { stated, problemNl: `het dossier zegt niet meer ten onrechte "${entry.claimNl}": haal gapNl weg uit fixtures/lastig/evidence.ts` };
  return { stated, problemNl: null };
}

/** The failures of the rule engines in the dossiers, on the pages and in the states. On Vennewaard there are none, or the page is not as good as the key says. */
function engineFailures(look: Look): string[] {
  const failures = new Set<string>();
  for (const { id } of loadAllProcedures().procedures) {
    const { evidence, siteStates } = look.dossier(id) as { evidence: Record<string, any>; siteStates?: Record<string, any> };
    const states = [...(siteStates?.components ?? []), ...(siteStates?.blockers ?? []).flatMap((blocker: Record<string, any>) => blocker.capturedWithTheBlockerInPlace ?? [])];
    for (const entry of [...(evidence.engine?.results ?? []), ...states.flatMap((state) => state.engineIssuesForThisCriterion ?? [])]) if (entry.outcome === "failed") failures.add(`${id}: ${entry.engine} ${entry.rule}`);
  }
  return [...failures];
}

/** Pages in the sample that are none for a visitor: the news feed, and the screen of the editors that only the sitemap names. */
export function strayPages(urls: string[], site: string): string[] {
  const known = new Set([...HARD_PAGES.map((page) => page.path), UNKNOWN]);
  return urls.filter((url) => new URL(url).origin === new URL(site).origin && !known.has(new URL(url).pathname));
}

const mark = (value: boolean | null): string => (value === null ? "-" : value ? "ja" : "nee");

export function reportMarkdown(rows: HardRow[], falseFacts: { entry: FalseFact; stated: boolean | null }[], problems: string[]): string {
  const share = (side: "right" | "seen"): string => {
    const measured = rows.filter((row) => row[side] !== null);
    return measured.length === 0 ? "niet gemeten" : `${measured.filter((row) => row[side]).length} van de ${measured.length}`;
  };
  return [
    "# Staan de feiten in het dossier?",
    "",
    `- Het goede geval is te herkennen aan een feit in het dossier: ${share("right")}.`,
    `- Het echte gebrek is te herkennen aan een feit in het dossier: ${share("seen")}.`,
    `- Onware feiten die de veegronde nu noteert: ${falseFacts.filter(({ stated }) => stated).length}.`,
    "",
    "| Geval | Waar in het dossier | Goed te herkennen | Fout te herkennen |",
    "|---|---|---|---|",
    ...rows.map((row) => `| ${row.case} | ${row.whereNl} | ${mark(row.right)} | ${mark(row.seen)} |`),
    "",
    "## Wat ontbreekt",
    "",
    ...rows.filter((row) => row.gapNl).map((row) => `- ${row.case}: ${row.gapNl}`),
    "",
    "## Wat er ten onrechte staat",
    "",
    ...falseFacts.filter(({ stated }) => stated).map(({ entry }) => `- ${entry.id}: ${entry.claimNl} ${entry.gapNl ?? ""}`.trimEnd()),
    "",
    "## Problemen",
    "",
    ...(problems.length > 0 ? problems.map((problem) => `- ${problem}`) : ["Geen."]),
    "",
  ].join("\n");
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { out: { type: "string" }, runs: { type: "string" }, variant: { type: "string" }, "at-once": { type: "string", default: String(DEFAULT_AT_ONCE) }, "fixed-ports": { type: "boolean", default: false } } });
  const out = resolve(values.out ?? join(tmpdir(), `loep-lastig-check-${process.pid}`));
  const atOnce = Number(values["at-once"]);
  if (!Number.isInteger(atOnce) || atOnce < 1) throw new Error("--at-once is een geheel aantal pagina's, 1 of meer");
  if (values.variant !== undefined && !VARIANTS.includes(values.variant as Variant)) throw new Error(`--variant is ${VARIANTS.join(" of ")}`);
  const variants = values.variant ? [values.variant as Variant] : VARIANTS;
  const runs = values.runs ? resolve(values.runs) : join(out, "runs");
  mkdirSync(out, { recursive: true });
  const problems: string[] = [];
  if (!values.runs) {
    const sites = await startHardSites({ ...(values["fixed-ports"] ? {} : { ports: { clean: 0, defect: 0, thirdParty: 0 } }), logFile: join(out, "server.log") });
    try {
      for (const variant of variants) {
        const run = join(runs, variant);
        rmSync(run, { recursive: true, force: true });
        mkdirSync(run, { recursive: true });
        await sweepHard(run, variant, { site: sites.origins[variant], thirdParty: sites.origins.thirdParty }, atOnce);
      }
      problems.push(...sites.writes().map((entry) => `de veegronde verstuurde iets: ${entry.method} ${entry.path} naar ${HARD_SITES[entry.site].name}`));
    } finally {
      await sites.close();
    }
  }
  const looks: Partial<Record<Variant, Look>> = {};
  for (const variant of variants) {
    looks[variant] = await lookAt(join(runs, variant));
    const { items } = (await loadRun(join(runs, variant))).sample;
    problems.push(...strayPages(items.map((item) => item.url), items[0]!.url).map((url) => `${HARD_SITES[variant].name}: ${url} hoort niet in de steekproef`));
  }
  if (looks.clean) problems.push(...engineFailures(looks.clean).map((failure) => `${HARD_SITES.clean.name}: een regelset keurt iets af (${failure})`));
  const order = new Map(CASES.map((entry, index) => [entry.id, index]));
  const rows = HARD_EVIDENCE.map((entry) => judge(entry, looks)).sort((a, b) => order.get(a.case)! - order.get(b.case)!);
  problems.push(...rows.flatMap((row) => row.problemsNl.map((problem) => `${row.case}: ${problem}`)));
  const falseFacts = FALSE_FACTS.map((entry) => ({ entry, ...judgeFalseFact(entry, looks) }));
  problems.push(...falseFacts.flatMap(({ entry, problemNl }) => (problemNl === null ? [] : [`${entry.id}: ${problemNl}`])));

  const report = reportMarkdown(rows, falseFacts, problems);
  writeFileSync(join(out, "lastig-check.md"), report);
  writeFileSync(join(out, "lastig-check.json"), `${JSON.stringify({ rows, falseFacts: falseFacts.map(({ entry, stated }) => ({ id: entry.id, stated })), problems }, null, 2)}\n`);
  process.stdout.write(`${report}\nrapport: ${join(out, "lastig-check.md")}\n`);
  if (problems.length > 0) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
