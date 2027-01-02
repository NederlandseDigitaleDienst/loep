/**
 * `contribute`: make the sheet of a finished run (a meetblad, written as `<id>.json`): what the run says about loep,
 * without what it says about the site. Rule ids, criteria, outcomes and counts. It reads the run
 * and writes nothing in it, so a sealed run stays sealed, and it works on a run of any version.
 *
 * It sends nothing. Where a sheet goes is for whoever runs it to decide: the skill
 * nldd-a11y-contribute asks, and pushes with that person's own access.
 */
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { agentUses } from "../lib/agent-usage.ts";
import { builtInOf } from "../lib/built-in.ts";
import { isPacked, openPack } from "../lib/pack.ts";
import { engineName } from "../lib/quick.ts";
import { loadRechecks } from "./recheck.ts";
import { buildSheet, sheetLeaks, TRIAL_NAME, type RunSheet, type SheetSource } from "../lib/run-sheet.ts";

const readJson = <T>(path: string): T => JSON.parse(readFileSync(path, "utf8")) as T;

/** Where the key stands that turns the address of a site into its key on a sheet. It never leaves this machine. */
export function defaultKeyFile(): string {
  // An empty XDG_CONFIG_HOME, or one that is not a full path, counts as not set: the key must not land in whatever folder the command runs from.
  const config = process.env.XDG_CONFIG_HOME && isAbsolute(process.env.XDG_CONFIG_HOME) ? process.env.XDG_CONFIG_HOME : join(homedir(), ".config");
  return join(config, "loep", "bijdrage.sleutel");
}

/**
 * The key of this contributor. With it the same site gets the same key on every sheet from this
 * machine, and nobody else can try addresses against a sheet. Made on first use, and only when
 * `create` is set: a look at what a sheet holds writes nothing, and gets a key for that one look.
 */
export function contributorKey(file = defaultKeyFile(), create = true): string {
  if (existsSync(file)) {
    const key = readFileSync(file, "utf8").trim();
    // An empty or short key makes the key of a site guessable: refused, not used.
    if (key.length < 32) throw new Error(`${file} bevat geen sleutel van 32 tekens of meer. Verwijder het bestand; loep maakt dan een nieuwe. Meetbladen die je eerder instuurde, houden hun oude sleutel.`);
    return key;
  }
  const key = randomBytes(32).toString("hex");
  if (!create) return key;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${key}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
  return key;
}

/**
 * What the sessions of a run wrote under `observations/`, as `<session>/<name>`: from the folder, or from the
 * archive when the run is packed. A sheet of a packed run is the same sheet, and the run stays packed.
 * `read` gives null for a file that does not parse: one cut off while it was written.
 */
function* sessionFiles(runDir: string, name: RegExp): Generator<{ read: unknown }> {
  const parsed = (text: () => string): unknown => {
    try {
      return JSON.parse(text());
    } catch {
      // empty: a file that was cut off is no reason to stop, the sheet counts what is there
      return null;
    }
  };
  if (isPacked(runDir)) {
    const pack = openPack(runDir)!;
    try {
      for (const path of pack.names()) {
        const [top, , file, ...deeper] = path.split("/");
        if (top === "observations" && file !== undefined && deeper.length === 0 && name.test(file)) {
          // An archive that broke is an error of its own, and not an observation that was cut off.
          const bytes = pack.read(path);
          yield { read: parsed(() => bytes.toString("utf8")) };
        }
      }
    } finally {
      pack.close();
    }
    return;
  }
  const sessions = join(runDir, "observations");
  if (!existsSync(sessions)) return;
  for (const session of readdirSync(sessions, { withFileTypes: true }).filter((entry) => entry.isDirectory())) {
    for (const file of readdirSync(join(sessions, session.name)).filter((entry) => name.test(entry))) yield { read: parsed(() => readFileSync(join(sessions, session.name, file), "utf8")) };
  }
}

interface RulesObservation {
  command?: string;
  page?: { url?: string };
  result?: {
    grouped?: { elements?: { criterion: string; where?: string; verdicts?: Record<string, string>; rules?: Record<string, string[]> }[] };
    methods?: { implementation?: string; result?: { findings?: { rule?: string; where?: string; outcome?: string }[] } }[];
  };
}

/**
 * The elements of every `rules` observation of every session of a run, each with the page it was
 * measured on. Under an element stand the rules that failed it and the rules that only doubted
 * it; a sheet counts the first. What each rule said of each element is in the findings of the
 * engines, and from those the rules that failed are taken.
 */
export function sessionElements(runDir: string): SheetSource["sessionElements"] {
  const elements: SheetSource["sessionElements"] = [];
  for (const { read } of sessionFiles(runDir, /^\d+\.json$/)) {
    if (read === null) continue;
    const observation = read as RulesObservation;
    if (observation.command !== "rules" && observation.command !== "engines") continue;
    const failed = new Set<string>();
    const methods = observation.result?.methods;
    for (const method of methods ?? []) {
      const engine = engineName(method.implementation ?? "");
      for (const finding of method.result?.findings ?? []) if (finding.outcome === "failed") failed.add(`${engine}\n${finding.rule}\n${finding.where ?? ""}`);
    }
    for (const element of observation.result?.grouped?.elements ?? []) {
      // Without the findings of the engines, as in a run of an old version, the rules under the element stand as they are.
      const rules = methods ? Object.fromEntries(Object.entries(element.rules ?? {}).map(([engine, names]) => [engine, names.filter((rule) => failed.has(`${engine}\n${rule}\n${element.where ?? ""}`))])) : element.rules;
      elements.push({ criterion: element.criterion, ...(observation.page?.url ? { page: observation.page.url } : {}), ...(element.where !== undefined ? { where: element.where } : {}), ...(element.verdicts ? { verdicts: element.verdicts } : {}), ...(rules ? { rules } : {}) });
    }
  }
  return elements;
}

const jsonOr = <T>(path: string, fallback: T): T => {
  if (!existsSync(path)) return fallback;
  try {
    return readJson<T>(path);
  } catch {
    return fallback;
  }
};

/** An evaluation played again with `quick --from` counts places nobody judged again: that is no quick measurement, and it has no sheet. */
const quickSummaryOf = (runDir: string): string | null => {
  const file = join(runDir, "quick", "summary.json");
  return existsSync(file) && jsonOr<{ kind?: string }>(file, {}).kind !== "quick-from" ? file : null;
};

/** Whether a folder holds something a sheet can be made of: a finished evaluation, or a quick measurement. */
export const hasSheet = (runDir: string): boolean => existsSync(join(runDir, "evaluation.json")) || quickSummaryOf(runDir) !== null;

/** What of a run a sheet is built from. Null when the run has neither an evaluation nor a quick measurement: an unfinished run has nothing to contribute yet. */
export function sheetSource(runDir: string): SheetSource | null {
  const evaluationFile = join(runDir, "evaluation.json");
  const quickFile = quickSummaryOf(runDir);
  const mainFile = existsSync(evaluationFile) ? evaluationFile : quickFile;
  if (mainFile === null) return null;
  const evaluated = mainFile === evaluationFile;
  const evaluationText = readFileSync(mainFile, "utf8");
  const sweepPages: SheetSource["sweepPages"] = [];
  const pages = join(runDir, "pages");
  for (const page of existsSync(pages) ? readdirSync(pages, { withFileTypes: true }).filter((entry) => entry.isDirectory()) : []) {
    for (const scheme of ["light", "dark"]) {
      const results = jsonOr<{ results?: SheetSource["sweepPages"][number]["results"] }>(join(pages, page.name, `engines-${scheme}.json`), {}).results;
      if (results) sweepPages.push({ page: page.name, results });
    }
  }
  const manifest = jsonOr<{ steps?: SheetSource["steps"]; toolbox?: { version?: string }; seed?: string }>(join(runDir, "manifest.json"), {});
  const inventoryFile = join(runDir, "inventory.json");
  // The seed is made once, at the inventory. A run from before it had one is told by its inventory.
  const runMark = manifest.seed ?? (existsSync(inventoryFile) ? createHash("sha256").update(readFileSync(inventoryFile)).digest("hex") : undefined);
  const decisionsDir = join(runDir, "besluiten");
  // One file per defect, next to an index: the kind of decision is all the sheet takes.
  const decisions = existsSync(decisionsDir)
    ? readdirSync(decisionsDir)
        .filter((name) => name.endsWith(".json") && name !== "index.json")
        .map((name) => jsonOr<{ decision?: string }>(join(decisionsDir, name), {}).decision)
        .filter((decision): decision is string => typeof decision === "string")
    : undefined;
  const inventory = jsonOr<{ baseUrl?: string }>(inventoryFile, {});
  // The findings that were measured again and whose outcome holds: not the rechecks that were only ordered.
  let rechecks: number | undefined;
  try {
    rechecks = existsSync(join(runDir, "rechecks")) ? loadRechecks(runDir).checked.length : undefined;
  } catch {
    rechecks = undefined;
  }
  const quick = quickFile !== null ? { summary: jsonOr<NonNullable<SheetSource["quick"]>["summary"]>(quickFile, {} as never), comparison: jsonOr<NonNullable<SheetSource["quick"]>["comparison"]>(join(runDir, "quick", "verschil.json"), null) } : undefined;
  return {
    evaluationText,
    evaluation: evaluated ? (JSON.parse(evaluationText) as SheetSource["evaluation"]) : { criteria: [] },
    sessionElements: evaluated ? sessionElements(runDir) : [],
    sweepPages,
    steps: manifest.steps ?? [],
    agentUses: agentUses(runDir),
    builtIn: evaluated ? builtInOf(runDir, evaluationText, inventory.baseUrl, manifest.steps?.[0]?.at) : null,
    runMark,
    baseUrl: inventory.baseUrl,
    // The signature stands in a file of its own; `sign` never writes it into the evaluation.
    signed: existsSync(join(runDir, "signed", "signature.json")),
    toolboxVersion: manifest.toolbox?.version,
    collectPages: existsSync(join(runDir, "collect.json")) ? (jsonOr<{ pages?: SheetSource["collectPages"] }>(join(runDir, "collect.json"), {}).pages ?? []) : undefined,
    gate: existsSync(join(runDir, "gate.json")) ? jsonOr<NonNullable<SheetSource["gate"]>>(join(runDir, "gate.json"), {}) : undefined,
    decisions,
    rechecks,
    statementStatus: jsonOr<{ status?: string }>(join(runDir, "verklaring", "verklaring.json"), {}).status,
    quick,
  };
}

export interface Contribution {
  sheet: RunSheet;
  /** Words of the site found in the sheet. Not empty: the sheet is not written. */
  leaks: string[];
  /** Where the sheet was written, when asked. */
  file: string | null;
  /** What writing changed in that folder: a sheet that was not there, one that differed, or one that stood there as it is. Null when nothing was written. */
  state: SheetState | null;
  /** When the run was evaluated: of a run that stands in two folders, the sheet of the later one counts. */
  evaluatedAt: string;
  /** What tells a copy that was judged again from the run it came from. Never written. */
  evidence?: Evidence;
}

/** Of a run: what tells its evidence (the seed of its manifest), its steps by command and moment, the folder each session of an agent ran in, and whether `variant` made it as a copy. */
export interface Evidence {
  /** The folder the run stands in, as the file system resolves it. */
  dir: string;
  mark: string | null;
  steps: string[];
  sessions: { startedAt: string; runDir: string }[];
  variant: boolean;
}

/** A folder as the file system resolves it, so a link to a folder and the folder are one. A folder that is gone stays as written. */
function realDir(dir: string): string {
  try {
    return realpathSync(dir);
  } catch {
    return resolve(dir);
  }
}

/** The folder each session of an agent ran in, as the session wrote it down when it started. */
function sessionDirs(runDir: string): Evidence["sessions"] {
  return [...sessionFiles(runDir, /^session\.json$/)].flatMap(({ read }) => {
    const session = (read ?? {}) as { startedAt?: unknown; scope?: { runDir?: unknown } };
    return typeof session.startedAt === "string" && typeof session.scope?.runDir === "string" ? [{ startedAt: session.startedAt, runDir: realDir(session.scope.runDir) }] : [];
  });
}

/** What writing a sheet changed in the folder it went to. Sending is a commit of that folder, so this is what the commit will hold. */
export type SheetState = "new" | "changed" | "same";

function writeSheet(outDir: string, sheet: RunSheet): { file: string; state: SheetState } {
  const file = join(outDir, `${sheet.id}.json`);
  const text = `${JSON.stringify(sheet, null, 2)}\n`;
  const state: SheetState = !existsSync(file) ? "new" : readFileSync(file, "utf8") === text ? "same" : "changed";
  if (state !== "same") writeFileSync(file, text);
  return { file, state };
}

/** Refused before anything is read: the name of a trial lands on a sheet, so it has to be a word of loep. */
export function checkTrialName(name: string | undefined): void {
  if (name !== undefined && !TRIAL_NAME.test(name)) throw new Error(`--trial "${name}" is geen naam voor een proef: één woord van kleine letters, cijfers en streepjes, hoogstens 40 tekens, zoals procedures-877. De naam komt op het meetblad; noem er de site niet in.`);
}

/** Make the sheet of a run and, with `outDir`, write it there under its id. A sheet with a word of the site in it is refused. */
export function contribute(runDir: string, options: { outDir?: string | undefined; key: string; trial?: string | undefined }): Contribution {
  checkTrialName(options.trial);
  const source = sheetSource(runDir);
  if (!source) throw new Error(`${runDir} heeft geen evaluation.json en geen quick/summary.json: alleen een afgerond onderzoek of een snelle meting heeft een meetblad`);
  if (options.trial !== undefined) source.trial = options.trial;
  const sheet = buildSheet(source, options.key);
  const site = (source.evaluation as { site?: { baseUrl?: string; address?: string; origins?: string[]; name?: string; organisation?: string } }).site ?? {};
  const leaks = sheetLeaks(sheet, { baseUrl: site.baseUrl ?? source.quick?.summary.site, address: site.address, origins: site.origins, names: [site.name, site.organisation] });
  const evaluatedAt = source.evaluation.evaluatedAt ?? "";
  const evidence: Evidence = { dir: realDir(runDir), mark: source.runMark ?? null, steps: source.steps.map((step) => `${step.command ?? ""}@${step.at ?? ""}`), sessions: sessionDirs(runDir), variant: existsSync(join(runDir, "variant.json")) };
  if (leaks.length > 0 || !options.outDir) return { sheet, leaks, file: null, state: null, evaluatedAt, evidence };
  mkdirSync(options.outDir, { recursive: true });
  return { sheet, leaks, ...writeSheet(options.outDir, sheet), evaluatedAt, evidence };
}

/**
 * Which run judged again the evidence of which other run, among runs read together (#925). It takes three things that
 * are each certain, and guesses nothing:
 *
 * - The two hold the same evidence: the same seed, which is made once, at the first inventory of a run.
 * - One went on from the other: its steps are the steps of the other, each at the same moment, with more after them.
 * - The longer one is the copy, not the folder the run went on in while the shorter was kept as a backup: `variant`
 *   made it (variant.json), or its sessions before that point ran in the folder of the shorter one (and maybe in the
 *   folder of a sweep it was given) and its sessions after it in another folder. A run that was moved while it went on, with a backup of it kept elsewhere, is so no
 *   copy: its first sessions ran where it stood then, not where the backup stands.
 *
 * Returns per id of the later sheet the id of the sheet whose evidence it judged again, the nearest when there are more.
 */
export function evidenceReused(runs: readonly { id: string; evidence: Evidence }[]): Map<string, string> {
  const reused = new Map<string, string>();
  const goesOnFrom = (longer: string[], shorter: string[]): boolean => shorter.length > 0 && longer.length > shorter.length && shorter.every((step, nr) => longer[nr] === step);
  const copiedAfter = (later: Evidence, earlier: Evidence): boolean => {
    if (later.variant) return true;
    const cut = earlier.steps.at(-1)!.slice(earlier.steps.at(-1)!.indexOf("@") + 1);
    const before = new Set(later.sessions.filter((session) => session.startedAt <= cut).map((session) => session.runDir));
    const after = later.sessions.filter((session) => session.startedAt > cut).map((session) => session.runDir);
    return before.has(earlier.dir) && after.length > 0 && after.every((dir) => !before.has(dir));
  };
  for (const later of runs) {
    if (later.evidence.mark === null) continue;
    let nearest: { id: string; steps: number } | null = null;
    for (const earlier of runs) {
      if (earlier.id === later.id || earlier.evidence.mark !== later.evidence.mark || !goesOnFrom(later.evidence.steps, earlier.evidence.steps) || !copiedAfter(later.evidence, earlier.evidence)) continue;
      if (nearest === null || earlier.evidence.steps.length > nearest.steps) nearest = { id: earlier.id, steps: earlier.evidence.steps.length };
    }
    if (nearest !== null) reused.set(later.id, nearest.id);
  }
  return reused;
}

/** The sheet with the run it reused the evidence of: a trial, whatever it was measured on. */
export const withEvidenceOf = (sheet: RunSheet, of: string): RunSheet => ({ ...sheet, runKind: "trial", evidenceOf: of });

/**
 * Folders under `root` that hold a finished evaluation or a quick measurement: every run someone
 * kept there, however deep. A copy of the evaluation in the report or the signed folder of a run
 * is not a run. A folder that may not be read is passed by and counted.
 */
export function runsUnder(root: string): { runs: string[]; unreadable: number } {
  // A folder that is not there is a mistyped path, not a folder without runs.
  if (!existsSync(root) || !statSync(root).isDirectory()) throw new Error(`${root} bestaat niet of is geen map`);
  const runs: string[] = [];
  let unreadable = 0;
  const walk = (dir: string, depth: number): void => {
    if (hasSheet(dir)) {
      runs.push(dir);
      return;
    }
    if (depth >= 6) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      unreadable += 1;
      return;
    }
    for (const entry of entries) if (entry.isDirectory() && !entry.name.startsWith(".") && entry.name !== "node_modules") walk(join(dir, entry.name), depth + 1);
  };
  walk(root, 0);
  return { runs: runs.sort(), unreadable };
}

export interface ManyContributions {
  runs: number;
  /** Sheets, one per run: the same run in two folders gives one sheet, of the folder that was evaluated last. */
  sheets: RunSheet[];
  written: number;
  /** Of the sheets written: how many were not in the folder yet, how many differed from what stood there, and how many stood there as they are. */
  added: number;
  changed: number;
  unchanged: number;
  /** Runs whose sheet held something of their site: not written. Named by the id of the sheet, not by the folder. */
  refused: { id: string; leaks: string[] }[];
  /** Runs and folders that could not be read. */
  failed: number;
  /** Folders that hold a run another folder holds too. */
  duplicates: number;
}

/**
 * The sheets of every finished run under a folder: how someone contributes the runs made before
 * there was a collection. A run that cannot be read is counted and passed by; a folder that cannot
 * be written in stops the command, because nothing would be contributed and that should be said.
 */
export function contributeAll(root: string, options: { outDir?: string | undefined; key: string; trial?: string | undefined }): ManyContributions {
  checkTrialName(options.trial);
  const found = runsUnder(root);
  const result: ManyContributions = { runs: found.runs.length, sheets: [], written: 0, added: 0, changed: 0, unchanged: 0, refused: [], failed: found.unreadable, duplicates: 0 };
  const newest = new Map<string, { sheet: RunSheet; at: string; evidence: Evidence | undefined }>();
  for (const run of found.runs) {
    let one: Contribution;
    try {
      one = contribute(run, { key: options.key, trial: options.trial });
    } catch {
      result.failed += 1;
      continue;
    }
    if (one.leaks.length > 0) result.refused.push({ id: one.sheet.id, leaks: one.leaks });
    else {
      if (newest.has(one.sheet.id)) result.duplicates += 1;
      if (!newest.has(one.sheet.id) || newest.get(one.sheet.id)!.at < one.evaluatedAt) newest.set(one.sheet.id, { sheet: one.sheet, at: one.evaluatedAt, evidence: one.evidence });
    }
  }
  const reused = evidenceReused([...newest.values()].flatMap((entry) => (entry.evidence ? [{ id: entry.sheet.id, evidence: entry.evidence }] : [])));
  result.sheets = [...newest.values()].map((entry) => (reused.has(entry.sheet.id) ? withEvidenceOf(entry.sheet, reused.get(entry.sheet.id)!) : entry.sheet));
  if (options.outDir) {
    mkdirSync(options.outDir, { recursive: true });
    for (const sheet of result.sheets) {
      const { state } = writeSheet(options.outDir, sheet);
      result.written += 1;
      result[state === "new" ? "added" : state === "changed" ? "changed" : "unchanged"] += 1;
    }
  }
  return result;
}

/** What kind of run a sheet is from, as a sentence (#925). */
export function runKindNl(sheet: RunSheet): string {
  const kind = sheet.runKind === "testsite" ? "een run op een testsite van loep" : sheet.runKind === "trial" ? `een proef${sheet.trialName ? ` (${sheet.trialName})` : ""}` : "een run op de site van een eigenaar";
  return `Soort run: ${kind}${sheet.evidenceOf ? `, met het bewijs dat in de run van meetblad ${sheet.evidenceOf} is verzameld` : ""}.`;
}

/** A count with its noun: "1 regel", "3 regels". */
const counted = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

/** Said after writing, where someone has just agreed to sending: what the folder now holds, and that the sending is still to come. */
const NOT_SENT = "loep verstuurt zelf niets: insturen is de commit en de push van die map.";

/** How many sheets of each kind of run, and how many judged the evidence of another run again. */
function kindsNl(sheets: readonly RunSheet[]): string {
  const of = (kind: RunSheet["runKind"]): number => sheets.filter((sheet) => sheet.runKind === kind).length;
  const reused = sheets.filter((sheet) => sheet.evidenceOf).length;
  return `Soort run: ${of("audit")} op de site van een eigenaar, ${of("testsite")} op een testsite van loep, ${counted(of("trial"), "proef", "proeven")}${reused > 0 ? ` (waarvan ${reused} met het bewijs van een ander meetblad)` : ""}.`;
}

export function manyContributionsNl(result: ManyContributions, outDir: string | undefined): string {
  const sites = new Set(result.sheets.map((sheet) => sheet.siteKey)).size;
  const versions = [...new Set(result.sheets.map((sheet) => sheet.toolbox.version ?? "onbekend"))].sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  return [
    `${result.runs} afgeronde onderzoeken en snelle metingen gevonden, ${result.sheets.length} meetbladen van ${sites} ${sites === 1 ? "site" : "sites"}${result.duplicates > 0 ? ` (${result.duplicates === 1 ? "1 run staat" : `${result.duplicates} runs staan`} ook in een andere map en ${result.duplicates === 1 ? "telt" : "tellen"} één keer)` : ""}.`,
    ...(result.sheets.length > 0 ? [`Versies van loep: ${versions.join(", ")}.`] : []),
    ...(result.sheets.length > 0 ? [kindsNl(result.sheets)] : []),
    "Op een meetblad: de uitkomst per criterium, het taalmodel per rol, wat beoordelaars over een regel zeiden, welke regels afkeurden en of de regelsets het eens waren, gebreken geteld naar ernst en eigenaar, wat mensen besloten (alleen aantallen), de duur per stap, en per rol het aantal agents, hun beurten, tokens en doorlooptijd.",
    "Niet erop: het adres en de naam van de site, pagina's, selectors, de tekst van een oordeel of bevinding, schermafbeeldingen, en wie tekende of besloot.",
    "Elke site staat erop als een sleutel die alleen op deze machine uit het adres te maken is.",
    ...(result.refused.length > 0 ? [`GEWEIGERD: ${result.refused.length} ${result.refused.length === 1 ? "meetblad bevat" : "meetbladen bevatten"} iets van de site en ${result.refused.length === 1 ? "is" : "zijn"} niet geschreven (${result.refused.map((entry) => entry.id).join(", ")}). Meld dit bij de makers van loep.`] : []),
    ...(result.failed > 0 ? [`${result.failed} ${result.failed === 1 ? "map was" : "mappen waren"} niet te lezen.`] : []),
    "Let op: is het rapport van een onderzoek openbaar, dan kan iemand met toegang tot de verzameling het meetblad eraan koppelen, door de uitkomsten per criterium naast elkaar te leggen.",
    outDir ? `In ${outDir}: ${result.added} nieuw, ${result.changed} bijgewerkt, ${result.unchanged} ${result.unchanged === 1 ? "stond" : "stonden"} er al ongewijzigd. ${NOT_SENT}` : "Niets geschreven. Met --out <map> komen de meetbladen in die map. Er wordt niets verstuurd.",
    "",
  ].join("\n");
}

/** What a person reads before a sheet goes anywhere: what is on it, and what is not. */
export function contributionNl(result: Contribution): string {
  const { sheet } = result;
  const failed = sheet.criteria.filter((criterion) => criterion.outcome === "failed").length;
  const models = sheet.models.length > 0 ? `, model ${sheet.models.join(" en ")}` : "";
  return [
    sheet.quick && sheet.criteria.length === 0
      ? `Meetblad ${sheet.id} van een snelle meting: loep ${sheet.toolbox.version ?? "onbekend"}, ${sheet.month}, ${counted(sheet.quick.pages, "pagina", "pagina's")}.`
      : `Meetblad ${sheet.id}: loep ${sheet.toolbox.version ?? "onbekend"}, ${sheet.month}${models}, ${counted(sheet.size.pages, "pagina", "pagina's")}, ${sheet.criteria.length} criteria waarvan ${failed} afgekeurd.`,
    sheet.quick && sheet.criteria.length === 0
      ? `Erop: ${sheet.quick.rules.length} regels en proeven met het aantal plekken op een sterke en op een zwakke grond${sheet.quick.comparison ? ", en hoe de vergelijking met de basislijn afliep" : ""}.`
      : `Erop: de uitkomst per criterium, het taalmodel per rol, ${counted(sheet.rulings.length, "uitspraak", "uitspraken")} van een beoordelaar over een regel, ${counted(sheet.sessions.length, "regel die in een sessie afkeurde", "regels die in een sessie afkeurden")} en of de andere regelsets het daarmee eens waren, ${counted(sheet.sweep.length, "regel", "regels")} uit de veegronde, ${counted(sheet.defects.total, "gebrek", "gebreken")} geteld naar ernst en eigenaar, wat mensen besloten en lieten nameten (alleen aantallen), de duur per stap${sheet.usage ? `, en per rol het aantal agents, hun beurten, tokens en doorlooptijd (samen ${counted(sheet.usage.reduce((sum, row) => sum + row.agents, 0), "agent", "agents")})` : ""}.`,
    runKindNl(sheet),
    "Niet erop: het adres en de naam van de site, pagina's, selectors, de tekst van een oordeel of bevinding, schermafbeeldingen, en wie tekende of besloot.",
    "De site staat erop als een sleutel die alleen op deze machine uit het adres te maken is.",
    "Let op: is het rapport van dit onderzoek openbaar, dan kan iemand met toegang tot de verzameling het meetblad eraan koppelen, door de uitkomsten per criterium naast elkaar te leggen.",
    // What is named is the kind and the field, never the value: this line is what gets reported, in the open.
    ...(result.leaks.length > 0 ? [`GEWEIGERD: op het meetblad staat iets dat er niet hoort: ${result.leaks.join("; ")}. Het is niet geschreven. Meld dit bij de makers van loep; de melding noemt de site niet.`] : []),
    ...(result.file ? [`${result.state === "new" ? "Geschreven" : result.state === "changed" ? "Bijgewerkt" : "Stond er al ongewijzigd"}: ${result.file}. ${NOT_SENT}`] : result.leaks.length === 0 ? ["Niets geschreven. Met --out <map> komt het meetblad in die map. Er wordt niets verstuurd."] : []),
    "",
  ].join("\n");
}
