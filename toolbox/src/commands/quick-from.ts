/**
 * `quick --from <run>`: the observations a finished evaluation rests on, measured again without a
 * language model. The evaluation says where to measure and what came out; `session replay` plays the
 * steps again on a fresh page and gives the same command once more (`lib/replay-rounds.ts`). What the
 * two say is compared in `lib/replay-gate.ts`.
 *
 * The run of the evaluation is only read. The replays happen in folders of their own, small runs with
 * copies of what a session needs and without permission to send, so a seal and a signature hold.
 */
import { existsSync, readdirSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { canonicalJson, readJson, writeFileAtomic, writeJson } from "../lib/canonical.ts";
import type { Evaluation } from "../lib/evaluation.ts";
import { stepStart, writeManifest } from "../lib/manifest.ts";
import { scopeHost } from "../lib/origins.ts";
import { loginForRun } from "../lib/login.ts";
import { isPacked } from "../lib/pack.ts";
import { QUICK_MARK_FILE, pagePath } from "../lib/quick.ts";
import { closingSteps, compareFacts, confirmed, factsOf, GATE_NOTICE_NL, GATE_SCHEMA, gateCounts, gateMarkdown, GONE_NL, isOwnPlace, markKnown, measuredAtPlace, measuredOf, placeOf, planGate, samePath, stopsPipeline, type FoundElement, type GateEntry, type GateItem, type GateMeasured, type GateSummary, type Place } from "../lib/replay-gate.ts";
import { ReplayRounds } from "../lib/replay-rounds.ts";
import { SEAL_INDEX } from "../lib/seal.ts";
import { originMover } from "../lib/side-run.ts";
import { readAllObservations, type Observation, type Step } from "../session/observations.ts";
import { sealCovers } from "./verify.ts";

/** Sessions side by side: one fewer than a site gets at most, as with the agents of an evaluation. The pace between two navigations is shared by all of them. */
export const GATE_SESSIONS = 3;
/** The most elements one `find` lists. */
const FIND_MAX = 60;
/** Elements a selector does not list among those of the page. There is one of each, so its path is enough. */
const ONE_OF_A_KIND = new Set(["html", "head", "body", "title"]);
const RETRY_DELAY_MS = 2_000;
/** Where an element is now, or why the state it is in was not reached. */
type Located = Place | { reasonNl: string };

export interface QuickFromOptions {
  /** The run of the finished evaluation. */
  from: string;
  /** A new folder for what the gate measures. */
  run: string;
  /** Another address of the same site, such as the preview of a release. Its origin takes the place of the one that was evaluated. */
  url?: string | undefined;
  /** Only the observations under these criteria. */
  only?: readonly string[] | undefined;
  /** The summary.json of an earlier gate: what differed then in the same way is known. */
  baseline?: string | undefined;
  strict?: boolean | undefined;
  atOnce?: number | undefined;
  say?: (line: string) => void;
}

export const gateFiles = (run: string): { summary: string; markdown: string } => ({ summary: join(run, "quick", "summary.json"), markdown: join(run, "quick", "onderzoek.md") });

/** The steps that close each blocker of the site model, up to where its recipe goes on to another page. */
async function blockerClosers(runDir: string): Promise<Step[][]> {
  const path = join(runDir, "site.json");
  if (!existsSync(path)) return [];
  const model = await readJson<{ blockers?: { recipe?: string }[] }>(path);
  const closers: Step[][] = [];
  for (const { recipe } of model.blockers ?? []) {
    const file = join(runDir, "recipes", `${recipe}.json`);
    if (!recipe || !existsSync(file)) continue;
    const { steps } = await readJson<{ steps: Step[] }>(file);
    const away = steps.findIndex((step) => step.command === "goto");
    closers.push(away === -1 ? steps : steps.slice(0, away));
  }
  return closers.filter((steps) => steps.length > 0);
}

/** The pages a replay opens by address: where its state starts, and where its steps go on to. */
const pagesOf = (observation: Observation): string[] => [observation.state.start!.url, ...observation.state.steps.filter((step) => step.command === "goto" && step.args[0]).map((step) => step.args[0]!)];

export async function quickFrom(options: QuickFromOptions): Promise<GateSummary> {
  const startedAt = stepStart();
  const say = options.say ?? ((line: string) => void process.stderr.write(`quick: ${line}\n`));
  const { run } = options;
  const from = resolve(options.from);

  if (isPacked(from)) throw new Error(`${from} is ingepakt; pak het onderzoek eerst uit met: loep audit unpack --run ${from}`);
  if (existsSync(join(from, QUICK_MARK_FILE))) throw new Error(`${from} is zelf een snelle meting. Vergelijk daarmee met --baseline ${join(from, "quick", "summary.json")}`);
  if (!existsSync(join(from, "evaluation.json"))) throw new Error(`${from} heeft geen evaluatie; --from vraagt de map van een afgerond onderzoek`);
  if (existsSync(run) && readdirSync(run).length > 0) throw new Error(`${run} is niet leeg; geef met --out een nieuwe map op`);
  const evaluation = await readJson<Evaluation>(join(from, "evaluation.json"));
  const inventory = await readJson<{ baseUrl: string }>(join(from, "inventory.json"));
  const baseline = options.baseline ? await readJson<GateSummary>(options.baseline) : null;
  if (baseline && (baseline.kind !== "quick-from" || !Array.isArray(baseline.entries))) throw new Error(`${options.baseline} is geen summary.json van een eerder afgespeeld onderzoek (quick --from)`);
  const sealed = !existsSync(join(from, SEAL_INDEX)) ? "none" : (await sealCovers(from)) ? "whole" : "broken";

  const observations = await readAllObservations(from);
  const plan = planGate(evaluation, observations, options.only);
  for (const id of options.only ?? []) if (!plan.criteria.some((criterion) => criterion.id === id)) throw new Error(`het onderzoek heeft criterium ${id} niet goedgekeurd of afgekeurd, dus er is niets om te bewaken`);
  if (plan.items.length === 0) throw new Error("geen enkele waarneming onder deze criteria is af te spelen en te vergelijken; draai quick zonder --from");

  const origin = new URL(inventory.baseUrl).origin;
  const site = options.url ? new URL(options.url).origin : origin;
  const move = originMover(origin, site);
  if (loginForRun(from) && site !== origin) throw new Error("dit onderzoek is gedaan met een inlog, en die geldt alleen voor het adres van het onderzoek; laat het adres weg");
  await mkdir(run, { recursive: true });
  await writeJson(join(run, QUICK_MARK_FILE), { kind: "quick-from", startedAt });
  const closers = await blockerClosers(from);
  const rounds = new ReplayRounds({ from, run, move: site === origin ? undefined : move, closing: (steps) => closingSteps(steps, closers), atOnce: options.atOnce ?? GATE_SESSIONS, say });

  /**
   * The pages that are not there any more, with the reason. A replay does not say what the server
   * answered, and on an error page nothing sticks out and nothing scrolls: so a page is asked for first.
   */
  const missingPages = async (items: readonly GateItem[]): Promise<Map<string, string>> => {
    const urls = [...new Set(items.flatMap((item) => pagesOf(item.observation)))];
    const reasons = await rounds.share(urls, async (command, url): Promise<string | null> => {
      const then = observations.find((entry) => entry.command === "open" && !entry.error && entry.state.start?.url === url && entry.state.steps.length === 0)?.result as { status?: number | null; url?: string } | undefined;
      const open = (): Promise<Record<string, unknown>> => command("open", [move(url)], { "with-blockers": true });
      let opened = await open();
      if (typeof opened.error === "string" || (typeof opened.status === "number" && opened.status >= 500)) {
        await new Promise((done) => setTimeout(done, RETRY_DELAY_MS));
        opened = await open();
      }
      if (typeof opened.error === "string") return `de pagina opent niet: ${opened.error}`;
      if (typeof opened.status === "number" && opened.status >= 400 && opened.status !== then?.status) return `de site antwoordt met HTTP ${opened.status}`;
      if (typeof opened.url === "string" && typeof then?.url === "string" && pagePath(opened.url) !== pagePath(then.url)) return `de pagina verwijst nu door naar ${opened.url}`;
      return null;
    });
    return new Map(urls.flatMap((url, index) => (reasons[index] ? [[url, reasons[index]] as const] : [])));
  };

  /** Where the elements of these measurements are now, or why their state is not reached. One look per state for all that are where they were. */
  const locate = async (items: readonly GateItem[]): Promise<Map<GateItem, Located>> => {
    const places = new Map<GateItem, Located>();
    type Look = { items: GateItem[]; query: string };
    const look = async (looks: readonly Look[]): Promise<({ total: number; items: FoundElement[] } | { reasonNl: string })[]> =>
      (await rounds.play(looks.map((wanted) => ({ ...wanted.items[0]!.observation, command: "find", args: [wanted.query], options: { max: String(FIND_MAX) }, target: null })))).map((played) => ("reasonNl" in played ? played : (played.result as { total: number; items: FoundElement[] })));
    const grouped = (of: readonly GateItem[], key: (item: GateItem) => string): GateItem[][] => {
      const groups = new Map<string, GateItem[]>();
      for (const item of of) groups.set(key(item), [...(groups.get(key(item)) ?? []), item]);
      return [...groups.values()];
    };
    const targetOf = (item: GateItem): FoundElement => item.observation.target!;
    const stateOf = (item: GateItem): string => canonicalJson(item.observation.state);

    // A selector matches in every shadow root and frame, so more can come back than was asked for: half of what fits leaves room for that.
    const size = FIND_MAX / 2;
    const byPath = grouped(items.filter((item) => item.observation.target && !ONE_OF_A_KIND.has(item.observation.target.tag)), stateOf)
      .flatMap((all) => Array.from({ length: Math.ceil(all.length / size) }, (_, index) => all.slice(index * size, (index + 1) * size)))
      .map((all): Look => ({ items: all, query: `css:${[...new Set(all.map((item) => targetOf(item).path.at(-1)!))].join(", ")}` }));
    const there = new Map<GateItem, FoundElement | null>();
    (await look(byPath)).forEach((found, index) => {
      for (const item of byPath[index]!.items) {
        if ("reasonNl" in found) places.set(item, found);
        else {
          const element = found.items.find((entry) => samePath(entry.path, targetOf(item).path)) ?? null;
          if (element && isOwnPlace(targetOf(item), element)) places.set(item, { at: "own", path: element.path });
          else there.set(item, element);
        }
      }
    });
    const byTag = grouped([...there.keys()], (item) => `${targetOf(item).tag}\n${stateOf(item)}`).map((all): Look => ({ items: all, query: `tag:${targetOf(all[0]!).tag}` }));
    const byWords: Look[] = [];
    const settle = (item: GateItem, found: { items: FoundElement[] } | { reasonNl: string }): unknown => places.set(item, "reasonNl" in found ? found : placeOf(targetOf(item), there.get(item)!, found.items));
    (await look(byTag)).forEach((found, index) => {
      for (const item of byTag[index]!.items) {
        // More of this tag than one look lists: then by the words.
        if (!("reasonNl" in found) && found.total > found.items.length && targetOf(item).text) byWords.push({ items: [item], query: targetOf(item).text });
        else settle(item, found);
      }
    });
    (await look(byWords)).forEach((found, index) => settle(byWords[index]!.items[0]!, found));
    return places;
  };

  const measure = async (items: readonly GateItem[]): Promise<Map<GateItem, GateMeasured>> => {
    const measured = new Map<GateItem, GateMeasured>();
    const lost = (item: GateItem, reasonNl: string): unknown => measured.set(item, { status: "unmeasurable", changes: [], reasonNl });
    const missing = await missingPages(items);
    const reachable = items.filter((item) => {
      const reason = pagesOf(item.observation).map((url) => missing.get(url)).find((found) => found !== undefined);
      if (reason !== undefined) lost(item, reason);
      return reason === undefined;
    });
    const places = await locate(reachable);
    const found = reachable.filter((item) => {
      const place = places.get(item);
      if (place && "reasonNl" in place) lost(item, place.reasonNl);
      else if (place?.at === "gone") lost(item, GONE_NL);
      return !measured.has(item);
    });
    const placeFor = (item: GateItem): Exclude<Place, { at: "gone" }> | null => (places.get(item) as Exclude<Place, { at: "gone" }> | undefined) ?? null;
    const played = await rounds.play(found.map((item) => ({ ...item.observation, target: item.observation.target && { ...item.observation.target, path: placeFor(item)?.path ?? item.observation.target.path } })));
    found.forEach((item, index) => {
      const again = played[index]!;
      if ("reasonNl" in again) return void lost(item, again.reasonNl);
      const { command, result } = item.observation;
      const ids = item.criteria.map((criterion) => criterion.id);
      const outcome = measuredOf(compareFacts(factsOf(command, result, ids)!, factsOf(command, again.result, ids) ?? []) ?? []);
      const place = placeFor(item);
      measured.set(item, place ? measuredAtPlace(outcome, place) : outcome);
    });
    return measured;
  };

  say(`${plan.items.length} metingen uit het onderzoek, op ${site}`);
  const results = new Map<GateItem, GateMeasured & { unstable?: true }>(await measure(plan.items));
  // Before a pipeline stops on it: everything that did not come out the same once more. Chance does not come twice.
  const doubted = plan.items.filter((item) => results.get(item)!.status !== "same");
  if (doubted.length > 0) {
    say(`${doubted.length} nog een keer, om te bevestigen`);
    for (const [item, again] of await measure(doubted)) results.set(item, confirmed(results.get(item)!, again));
  }

  const strict = options.strict ?? false;
  const entries = plan.items.map((item): GateEntry => {
    const { observation, criteria, same } = item;
    const { target } = observation;
    const measured = results.get(item)!;
    const start = observation.state.start!;
    return {
      ...measured,
      observation: observation.id,
      also: same,
      command: observation.command,
      criteria,
      path: pagePath(observation.page?.url ?? start.url),
      width: start.width,
      scheme: start.scheme,
      element: target ? `${target.role ?? target.tag}${target.text ? ` "${target.text.replace(/\s+/g, " ").trim().slice(0, 60)}"` : ""}${target.heading ? ` onder "${target.heading.slice(0, 60)}"` : ""}` : null,
      steps: observation.state.steps.length,
      stops: !measured.unstable && stopsPipeline(measured, criteria, strict),
    };
  });
  if (baseline) markKnown(entries, baseline);
  const counts = gateCounts(entries);
  const summary: GateSummary = {
    schema: GATE_SCHEMA,
    kind: "quick-from",
    noticeNl: GATE_NOTICE_NL,
    evaluation: { site: scopeHost(new URL(inventory.baseUrl)), evaluatedAt: evaluation.evaluatedAt, toolboxVersion: evaluation.toolchain.toolbox.version, sealed },
    site: `${site}/`,
    startedAt,
    finishedAt: new Date().toISOString(),
    strict,
    ok: counts.stops === 0,
    counts,
    entries,
    skipped: plan.skipped,
    criteria: plan.criteria,
  };
  const files = gateFiles(run);
  await mkdir(join(run, "quick"), { recursive: true });
  await writeJson(files.summary, summary);
  await writeFileAtomic(files.markdown, gateMarkdown(summary));
  await writeManifest(run, { command: "quick", startedAt, from: evaluation.evaluatedAt, measured: counts.measured });
  return summary;
}
