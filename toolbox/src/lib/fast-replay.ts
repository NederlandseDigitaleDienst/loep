import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { launchBrowser } from "../browser/session.ts";
import { COMMANDS } from "../session/commands.ts";
import { execute, type Recipe } from "../session/daemon.ts";
import { Images, readObservation, type Observation } from "../session/observations.ts";
import { replayEnv, replayFromClean } from "../session/recipe.ts";
import { leftScope, resolveStep, syncRefs } from "../session/surface.ts";
import type { Sample } from "../commands/sample.ts";
import { inOrder } from "./atonce.ts";
import { canonicalJson, pageLabels, readJson, sha256, writeJson } from "./canonical.ts";
import { loadDocuments, type DocumentFacts } from "./documents.ts";
import type { Evaluation, ReportFinding } from "./evaluation.ts";
import type { DocumentExcerpt } from "./fast-dossier.ts";
import type { RunData } from "./rundata.ts";
import type { Finding } from "./verdict.ts";

const INSTRUMENTS = ["focus", "target", "contrast", "name", "ax", "html", "lang", "order", "spacing", "zoom", "reflow", "speak", "taborder", "tabwalk", "distinct", "style", "look", "parse", "motion"];
const PRIORITY = new Map(INSTRUMENTS.map((command, rank) => [command, rank]));
const ACTIONS = new Set(["hover", "tab", "key", "click", "type", "paste", "scroll", "goto", "back", "select", "focus", "reflow", "spacing", "zoom", "swipe"]);
const OBSERVATION_ID = /^[a-zA-Z0-9_-]+-\d{4,}$/;
const limitModelText = (text: string, limit: number) => text.replace(/\s+/g, " ").trim().slice(0, limit);
const comparableAddress = (url: string): string => {
  const address = new URL(url);
  address.pathname = address.pathname.replace(/\/$/, "") || "/";
  return address.href;
};

const FOCUSED_INSTRUMENTS: Record<string, string[]> = {
  "1.1.1": ["ax", "html", "crop"],
  "1.3.1": ["html", "look", "crop"],
  "1.3.3": ["look", "html", "crop"],
  "1.4.1": ["distinct", "style", "crop"],
  "1.4.3": ["contrast", "style", "crop"],
  "1.4.4": ["zoom", "style", "crop"],
  "1.4.10": ["reflow", "crop", "look"],
  "1.4.11": ["focus", "contrast", "crop"],
  "1.4.12": ["spacing", "crop", "html"],
  "2.4.2": ["look", "html"],
  "2.4.3": ["tabwalk", "focus", "ax", "crop"],
  "2.4.4": ["html", "ax", "look"],
  "2.4.6": ["look", "html"],
  "2.5.8": ["target", "crop", "html"],
  "3.1.2": ["lang", "html"],
  "4.1.2": ["ax", "html", "focus"],
};

function sampleLabelOf(sample: Sample): (url: string) => string | undefined {
  const labels = pageLabels(sample.items.length);
  const exact = new Map(sample.items.map(({ url }, index) => [url, labels[index]!]));
  const withoutSlash = new Map<string, string | null>();
  for (const [index, { url, aliases }] of sample.items.entries()) {
    const label = labels[index]!;
    for (const address of [url, ...(aliases ?? [])]) {
      if (!exact.has(address)) exact.set(address, label);
      const key = comparableAddress(address);
      const seen = withoutSlash.get(key);
      withoutSlash.set(key, seen === undefined || seen === label ? label : null);
    }
  }
  return (url) => exact.get(url) ?? withoutSlash.get(comparableAddress(url)) ?? undefined;
}

function measuredPage(trial: Observation, labelOf: (url: string) => string | undefined, includeStates: boolean): string | undefined {
  const start = trial.state.start;
  const end = trial.page;
  if (!start || !end) return undefined;
  const startLabel = labelOf(start.url);
  if (!startLabel) return undefined;
  const output = labelOf(end.url);
  if (output || !includeStates || !trial.state.steps.length) return output;
  const a = new URL(comparableAddress(start.url));
  const b = new URL(comparableAddress(end.url));
  return a.origin === b.origin && a.pathname === b.pathname ? startLabel : undefined;
}

interface Lead {
  criterion: string;
  title: string;
  hypothesis: string;
  trials: Observation[];
  findingId?: string;
  finding?: Finding;
}

export interface FreshMeasurement {
  ref: string;
  page: string;
  url: string;
  width: number | null;
  scheme: string | null;
  command: string;
  unchanged?: boolean;
  state: string[];
  target: { path: string[]; heading: string | null; text: string | null } | null;
  document?: { title: string; language: string | null; titleElement: string | null };
  result?: unknown;
  images?: { path: string; sha256: string }[];
  error?: string;
}

function findingAt(finding: ReportFinding, locations: Finding["locations"]): Finding {
  const { titleNl, observedNl, impactNl, fixNl, severity, component } = finding;
  const owner = finding.owner === "content" || finding.owner === "design" || finding.owner === "leverancier" ? finding.owner : "techniek";
  return { titleNl, observedNl, impactNl, fixNl, severity, owner, component, locations, evidence: [], pagesAffected: "" };
}

/** The prior report supplies only candidate locations and test recipes. Every result sent to the judge is measured anew. */
async function candidateTrials(reference: string, sample: Sample, only?: ReadonlySet<string>): Promise<Lead[]> {
  const old = await readJson<Evaluation>(join(reference, "evaluation.json"));
  const labelOf = sampleLabelOf(sample);
  const oldUrls = new Map(old.sample.items.map(({ url }, index) => [pageLabels(old.sample.items.length)[index]!, url]));
  const records = new Map<string, Promise<Observation | null>>();
  const read = (id: string) => {
    if (!records.has(id)) records.set(id, readObservation(reference, id).catch(() => null));
    return records.get(id)!;
  };
  const leads: Lead[] = [];
  for (const criterion of old.criteria) {
    const preferred = only ? FOCUSED_INSTRUMENTS[criterion.id] ?? [] : [];
    const candidates: { title: string; hypothesis: string; evidence: string[]; limit: number; findingId?: string; finding?: Finding }[] = criterion.findings.filter(({ id }) => !only || only.has(id)).map((finding) => ({
      title: finding.titleNl, hypothesis: finding.observedNl, evidence: finding.evidence, limit: only ? 6 : 3, findingId: finding.id,
      finding: findingAt(finding, finding.locations.flatMap((location) => {
        const address = oldUrls.get(location.page);
        const label = address && labelOf(address);
        return label ? [{ ...location, page: label }] : [];
      })),
    }));
    if (!only && candidates.length === 0) {
      // Earlier passing or open outcomes still get new evidence. A coverage observation is a
      // candidate for a measurement, without the criterion's outcome or proof status.
      candidates.push(...criterion.observations.filter((entry) => entry.evidence.some((id) => OBSERVATION_ID.test(id))).slice(0, 5).map((entry) => ({
        title: entry.checkedNl, hypothesis: entry.observedNl, evidence: entry.evidence, limit: 1,
      })));
    }
    for (const candidate of candidates) {
      const readTrials = await Promise.all(candidate.evidence.filter((id) => OBSERVATION_ID.test(id)).map(read));
      const distinct = new Map<string, Observation>();
      for (const trial of readTrials) {
        if (!trial || trial.error || !measuredPage(trial, labelOf, !!only) || !(PRIORITY.has(trial.command) || preferred.includes(trial.command))) continue;
        if (trial.state.steps.length > 12 || trial.state.steps.some((step) => !ACTIONS.has(step.command))) continue;
        if (trial.command === "speak" && (trial.options.click || trial.options.type || trial.options.key)) continue;
        // A recorded ref only means something in its own session. The durable path is required for a new context.
        if (COMMANDS[trial.command]?.target === "first-argument" && !trial.target?.path?.length) continue;
        const work = workKey(trial);
        if (!distinct.has(work)) distinct.set(work, trial);
      }
      const rank = (command: string) => preferred.includes(command) ? preferred.indexOf(command) : preferred.length + (PRIORITY.get(command) ?? PRIORITY.size);
      const sorted = [...distinct.values()].sort((a, b) => (rank(a.command) - rank(b.command)) || a.state.steps.length - b.state.steps.length);
      const trials = only ? representatives(sorted, candidate.limit) : sorted.slice(0, candidate.limit);
      if (trials.length > 0) leads.push({
        criterion: criterion.id,
        title: limitModelText(candidate.title, 170),
        hypothesis: limitModelText(candidate.hypothesis, 500),
        trials,
        ...(candidate.findingId ? { findingId: candidate.findingId } : {}),
        ...(candidate.finding ? { finding: candidate.finding } : {}),
      });
    }
  }
  return leads;
}

/** Use complementary readings before filling the remaining places with more examples. */
function representatives(trials: Observation[], limit: number): Observation[] {
  const groups = new Map<string, Observation[]>();
  for (const trial of trials) {
    const key = JSON.stringify([trial.command, trial.page?.url, trial.page?.scheme, trial.page?.viewport.width]);
    const group = groups.get(key) ?? [];
    group.push(trial);
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    // Keep distinct interaction states and targets, including before and after the same gesture.
    const kinds = new Map(group.map((item) => [JSON.stringify([item.state.steps, item.target?.path]), item]));
    group.splice(0, group.length, ...kinds.values());
  }
  const selected: Observation[] = [];
  for (let index = 0; index < limit && selected.length < limit; index++) {
    for (const group of groups.values()) {
      const trial = group[index];
      if (trial) selected.push(trial);
      if (selected.length >= limit) break;
    }
  }
  return selected;
}

const workKey = (trial: Observation): string => sha256(JSON.stringify([trial.state.id, trial.command, trial.target?.path, trial.target ? trial.args.slice(1) : trial.args, trial.options])).slice(0, 18);

function publicResult(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return value.length > 1_500 ? value.slice(0, 1_500) + "…" : value;
  if (depth > 12 || typeof value !== "object" || value === null) return value;
  if (Array.isArray(value)) return value.slice(0, 22).map((entry) => publicResult(entry, depth + 1));
  return Object.fromEntries(Object.entries(value).filter(([key]) => !["htmlSource", "screenshot", "urlOfRawBody", "images"].includes(key)).map(([key, entry]) => [key, publicResult(entry, depth + 1)]));
}

const VOLATILE = new Set(["ms", "version", "ref", "refId", "screenshot", "images", "filename", "screenshotBefore", "screenshotAfter"]);

function comparable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(comparable);
  if (value === null || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  if (Array.isArray(record.methods)) {
    // The direct command replays the primary instrument. Optional second browsers, elapsed time
    // and the toolbox version do not affect whether the primary reading changed.
    return record.methods.filter((method) => method?.implementation === "loep" || method?.implementation === "chromium")
      .map(({ method, implementation, result }) => ({ method, implementation, result: comparable(result) }));
  }
  return Object.fromEntries(Object.entries(record).filter(([key]) => !VOLATILE.has(key)).map(([key, entry]) => [key, comparable(entry)]));
}

function sameReading(previous: unknown, current: unknown): boolean {
  const a = comparable(publicResult(previous));
  const b = comparable(current);
  const empty = (value: unknown) => value == null || typeof value === "object" && Object.keys(value).length === 0;
  if (empty(a) || empty(b)) return false;
  return canonicalJson(a) === canonicalJson(b);
}

export interface ReplayCase {
  candidate: string;
  hypothesis: string;
  measured: FreshMeasurement[];
  findingId?: string;
  finding?: Finding;
  reviewId?: string;
  extendFinding?: string;
  recordObservation?: boolean;
}

export interface ReplayEvidence {
  previousDate: string;
  trials: number;
  measured: number;
  selected?: string[];
  criteria: Record<string, ReplayCase[]>;
}

export async function measurePriorLeads(run: string, reference: string, sample: Sample, atOnce: number, only?: ReadonlySet<string>): Promise<ReplayEvidence> {
  const previous = await readJson<Evaluation>(join(reference, "evaluation.json"));
  const current = await readJson<{ baseUrl: string }>(join(run, "inventory.json"));
  if (new URL(previous.site.baseUrl).origin !== new URL(current.baseUrl).origin) throw new Error("De eerdere metingen horen bij een andere site.");
  const leads = await candidateTrials(reference, sample, only);
  const labelOf = sampleLabelOf(sample);
  const refFor = (trial: Observation) => only ? `gericht-${workKey(trial)}` : workKey(trial);
  // Read probes share one context for a state. Probes that can change it get their own context.
  const groups = new Map<string, Map<string, Observation>>();
  for (const { trials } of leads) {
    for (const trial of trials) {
      const ref = refFor(trial);
      const key = COMMANDS[trial.command]!.changes === false ? trial.state.id : `${trial.state.id}:${ref}`;
      const group = groups.get(key) ?? new Map();
      group.set(ref, trial);
      groups.set(key, group);
    }
  }
  const output = new Map<string, FreshMeasurement>();
  const tasks = [...groups.values()];
  const directory = "gedeeld-bewijs/hermeting";
  await mkdir(join(run, directory), { recursive: true, mode: 0o700 });
  const browser = await launchBrowser();
  const deadline = Date.now() + 380_000;
  try {
    const env = await replayEnv(browser, run);
    await inOrder(tasks.length, atOnce, async (index) => {
      if (Date.now() >= deadline) return;
      const trials = [...tasks[index]!.entries()];
      const example = trials[0]![1];
      const recipe: Recipe = { ...example.state, name: `hermeting-${index}`, url: example.page?.url ?? null, domSha256: null, savedBy: "hermeting", savedAt: example.time };
      const opened = await replayFromClean(env, recipe, null);
      const surface = opened.surface;
      try {
        for (const [ref, trial] of trials) {
          const details = {
            ref,
            page: measuredPage(trial, labelOf, !!only)!,
            url: trial.page!.url,
            width: trial.page!.viewport.width,
            scheme: trial.page!.scheme,
            command: trial.command,
            state: trial.state.steps.map(({ command }) => command),
            target: trial.target ? { path: trial.target.path, heading: trial.target.heading ?? null, text: trial.target.text || trial.target.around || null } : null,
          };
          if (!opened.ok || !surface) {
            output.set(ref, { ...details, error: opened.reasonNl ?? "De toestand kon niet worden geopend." });
            continue;
          }
          try {
            const actual = new URL(surface.page.url());
            const expected = new URL(trial.page!.url);
            const expectedLabel = labelOf(expected.href);
            if (expectedLabel ? labelOf(actual.href) !== expectedLabel : comparableAddress(actual.href) !== comparableAddress(expected.href)) {
              throw new Error("De verse toestand eindigt op een ander adres.");
            }
            await syncRefs(surface);
            const target = trial.target?.path.length ? await resolveStep(surface, { target: trial.target.path }) : null;
            if (trial.target && !target) throw new Error("Het eerdere doel is in de verse toestand niet gevonden.");
            const spec = COMMANDS[trial.command]!;
            const args = trial.target && ["first-argument", "optional-first-argument"].includes(spec.target) ? trial.args.slice(1) : trial.args;
            const options = { ...trial.options };
            if (spec.target === "option-from") delete options.from;
            // Keep measurements bounded. Very long quiet-period and keyboard probes belong in the sweep.
            if (options.seconds) options.seconds = String(Math.min(Number(options.seconds), 6));
            const images = new Images(run, `${directory}/${ref}`);
            const measured = await execute({ env, surface, images, target }, trial.command, args, options);
            await leftScope(env, surface);
            const result = publicResult(measured.result);
            const document = only ? await surface.page.evaluate(() => ({
              title: window.document.title, language: window.document.documentElement.getAttribute("lang"),
              titleElement: window.document.querySelector("title")?.textContent ?? null,
            })).catch(() => undefined) : undefined;
            const row: FreshMeasurement = { ...details, result, ...(document ? { document } : {}), unchanged: sameReading(trial.result, result), images: await images.hashed() };
            output.set(ref, row);
            await writeJson(join(run, directory, `${ref}.json`), row);
          } catch (error) {
            output.set(ref, { ...details, error: String(error instanceof Error ? error.message : error).split("\n")[0]!.slice(0, 320) });
          }
        }
      } finally {
        await surface?.context.close().catch(() => undefined);
      }
    });
  } finally {
    await browser.close();
  }
  const criteria: ReplayEvidence["criteria"] = {};
  for (const lead of leads) {
    const measured = lead.trials.flatMap((trial) => {
      const result = output.get(refFor(trial));
      return result && !result.error ? [result] : [];
    });
    if (!measured.length) continue;
    const measuredPages = new Set(measured.map(({ page }) => page));
    const finding = lead.finding ? { ...lead.finding, locations: lead.finding.locations.filter(({ page }) => measuredPages.has(page)) } : undefined;
    (criteria[lead.criterion] ??= []).push({ candidate: lead.title, hypothesis: lead.hypothesis, measured, ...(lead.findingId ? { findingId: lead.findingId } : {}), ...(finding?.locations.length ? { finding } : {}) });
  }
  const evidence = {
    previousDate: previous.evaluatedAt,
    trials: [...groups.values()].reduce((total, group) => total + group.size, 0),
    measured: [...output.values()].filter(({ error }) => !error).length,
    criteria,
    ...(only ? { selected: [...only].sort() } : {}),
  };
  await writeJson(join(run, only ? "gerichte-hermeting.json" : "hermeting.json"), evidence);
  return evidence;
}

export const loadReplayEvidence = async (run: string): Promise<ReplayEvidence | null> => existsSync(join(run, "hermeting.json")) ? readJson(join(run, "hermeting.json")) : null;
export const loadFocusedReplay = async (run: string): Promise<ReplayEvidence | null> => existsSync(join(run, "gerichte-hermeting.json")) ? readJson(join(run, "gerichte-hermeting.json")) : null;

/** Preserve an exact passage that would otherwise fall outside the abbreviated document dossier. */
function passages(text: string, terms: string[]): string[] {
  const lines = text.split("\n");
  const found = new Set<number>();
  for (const term of terms.map((value) => value.trim().toLocaleLowerCase()).filter((value) => value.length >= 3 && value.length < 110)) {
    for (let index = 0; index < lines.length && found.size < 12; index++) {
      if (lines[index]!.toLocaleLowerCase().includes(term)) found.add(index);
    }
  }
  return [...found].slice(0, 8).map((index) => lines.slice(Math.max(0, index - 6), index + 7).join("\n"));
}

/** Recheck document hypotheses against today's extracted evidence, with the byte identity as a separate measurement. */
export async function recheckDocuments(run: RunData, reference: string, replay: ReplayEvidence | null, excerpts: DocumentExcerpt[]): Promise<number> {
  if (!replay || !replay.selected && !run.documents?.some(({ facts }) => facts?.status === "read")) return 0;
  const old = await readJson<Evaluation>(join(reference, "evaluation.json"));
  const before = new Map(loadDocuments(reference, old.sample.documents).map((entry) => [entry.label, entry]));
  const after = new Map((run.documents ?? []).map((entry) => [entry.item.url, entry]));
  const text = new Map(excerpts.map((entry) => [entry.document, entry]));
  const records: Record<string, FreshMeasurement> = {};
  const only = replay.selected ? new Set(replay.selected) : null;
  const documentSources = new Map<string, Promise<string>>();
  const readSource = (file: string | null) => {
    if (!file) return Promise.resolve("");
    if (!documentSources.has(file)) documentSources.set(file, readFile(join(run.dir, file), "utf8").catch(() => ""));
    return documentSources.get(file)!;
  };
  for (const criterion of old.criteria) {
    for (const finding of criterion.findings) {
      if (only && !only.has(finding.id)) continue;
      const retained = finding.locations.flatMap((location) => {
        const previous = before.get(location.page);
        if (!previous || previous.facts?.status !== "read") return [];
        const fresh = after.get(previous.item.url);
        const facts = fresh?.facts;
        if (!fresh || facts?.status !== "read" || !facts.sha256 || !only && facts.sha256 !== previous.facts.sha256) return [];
        const ref = only ? `gericht-document-${fresh.label}-${sha256(finding.id).slice(0, 10)}` : `document-${fresh.label}`;
        const excerpt = text.get(fresh.label);
        const measured = records[ref] ??= {
          ref, page: fresh.label, url: fresh.item.url, width: null, scheme: null, command: "document", state: [], target: null, unchanged: facts.sha256 === previous.facts.sha256,
          result: { sha256: facts.sha256, kind: facts.kind, title: facts.title, language: facts.language, pages: facts.pages,
            images: facts.images.slice(0, 10), tables: facts.tables.slice(0, 6), links: facts.links.slice(0, 110), headings: facts.headings.slice(0, 30),
            text: excerpt?.text ?? null, tags: excerpt?.tags ?? null,
            files: facts.files, notMeasuredNl: facts.notMeasuredNl,
          },
        };
        return [{ location: { ...location, page: fresh.label }, measured }];
      });
      if (!retained.length) continue;
      const locations = retained.map(({ location }) => location);
      const measured = [...new Set(retained.map((entry) => entry.measured))];
      if (only) {
        const terms = [...locations.flatMap(({ text, heading }) => [text ?? "", heading ?? ""]), ...[...finding.observedNl.matchAll(/[‘“«]([^’”»]+)[’”»]/g)].map((match) => match[1]!)];
        await Promise.all(measured.map(async (row) => {
          const files = (row.result as { files: DocumentFacts["files"] }).files;
          const [text, tags] = await Promise.all([readSource(files.text), readSource(files.tagTree)]);
          row.result = { ...(row.result as object), textPassages: passages(text, terms), tagPassages: passages(tags, terms) };
          row.images = (await Promise.all(files.pageImages.slice(0, 2).map(async (path) => {
            const bytes = await readFile(join(run.dir, path)).catch(() => null);
            return bytes ? { path, sha256: sha256(bytes) } : null;
          }))).filter((entry) => entry !== null);
        }));
      }
      const entries = replay.criteria[criterion.id] ??= [];
      const duplicate = entries.find((entry) => only ? !entry.reviewId && entry.findingId === finding.id : entry.candidate === finding.titleNl);
      if (duplicate?.finding) {
        const existingLocations = new Set(duplicate.finding.locations.map((location) => canonicalJson(location)));
        const existingMeasurements = new Set(duplicate.measured.map(({ ref }) => ref));
        duplicate.finding.locations.push(...locations.filter((location) => !existingLocations.has(canonicalJson(location))));
        duplicate.measured.push(...measured.filter(({ ref }) => !existingMeasurements.has(ref)));
        continue;
      }
      entries.push({ candidate: finding.titleNl, hypothesis: finding.observedNl, measured, ...(only ? { findingId: finding.id } : {}), finding: findingAt(finding, locations) });
    }
  }
  if (only) {
    const recorded = new Set(Object.values(replay.criteria).flatMap((cases) => cases.map(({ findingId }) => findingId)));
    for (const criterion of old.criteria) for (const finding of criterion.findings) {
      if (only.has(finding.id) && !recorded.has(finding.id)) (replay.criteria[criterion.id] ??= []).push({ candidate: finding.titleNl, hypothesis: finding.observedNl, measured: [], findingId: finding.id });
    }
  }
  for (const row of Object.values(records)) await writeJson(join(run.dir, "gedeeld-bewijs", "hermeting", `${row.ref}.json`), row);
  return Object.keys(records).length;
}
