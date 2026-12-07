import { createRequire } from "node:module";
import type { Page } from "playwright";
import { ownWorld } from "../browser/world.ts";
import { axeSource } from "../instruments/methods/capsule.ts";
import { auditInWorker } from "../instruments/methods/alfa-audit.ts";
import { alfaPageOf } from "../instruments/methods/rules.ts";
import { compareCriterionIds, criterionIdFromAxeTag } from "./wcag.ts";

const require = createRequire(import.meta.url);
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const MAX_NODES_PER_RULE = 100;
/**
 * axe-core loaded and run in one go in loep's own world (#155): no script of the page sees it, takes hold of it
 * or changes the built-in functions it uses. That world keeps axe afterwards.
 */
const axeRun = (): string => `(async function () {
  ${axeSource()}
  ;
  return await axe.run(document, { runOnly: { type: "tag", values: ${JSON.stringify(AXE_TAGS)} }, resultTypes: ["violations", "incomplete", "passes", "inapplicable"] });
}).call(window)`;

export type EngineOutcome = "failed" | "cantTell" | "passed" | "inapplicable";

export interface EngineNode {
  /** Selector chain (axe) or XPath (Alfa) that locates the element. */
  target: string;
  /**
   * Alfa only, and only when it differs from `target`: the path with every shadow root and frame it crosses
   * (`#shadow`, `#document`), which the page can follow back. Alfa's own XPath leaves those out.
   */
  deep?: string;
  html?: string;
  message?: string;
}

export interface EngineResult {
  engine: "axe-core" | "alfa";
  rule: string;
  ruleUrl: string;
  outcome: EngineOutcome;
  criteria: string[];
  description: string;
  impact?: string | null;
  nodeCount: number;
  nodes: EngineNode[];
}

export interface EngineRun {
  status: Record<"axe-core" | "alfa", { ok: boolean; error?: string; version: string }>;
  summary: Record<string, number>;
  results: EngineResult[];
  /** Set when this run is the one retry after an engine ran out of time in the measurement before: a time limit now is not tried again. Absent otherwise. */
  retriedAfterTimeout?: true;
}

interface AxeNode {
  target: unknown[];
  html: string;
  failureSummary?: string;
  any: { message: string }[];
  all: { message: string }[];
  none: { message: string }[];
}

interface AxeRule {
  id: string;
  impact: string | null;
  tags: string[];
  help: string;
  helpUrl: string;
  nodes: AxeNode[];
}

interface AxeResults {
  testEngine: { version: string };
  violations: AxeRule[];
  incomplete: AxeRule[];
  passes: AxeRule[];
  inapplicable: AxeRule[];
}

function axeTarget(target: unknown[]): string {
  // A nested array is a path through shadow roots; axe gives one selector per level.
  return target.map((part) => (Array.isArray(part) ? part.join(" >>> ") : String(part))).join(" | ");
}

/**
 * Every element a failed or open result named, also past the `MAX_NODES_PER_RULE` a result keeps: the limit is one of
 * storage, not of what the engine found. Only for results of this process; a result read back from a file has none.
 */
const everyNode = new WeakMap<EngineResult, EngineNode[]>();

/** Every element the result named: all of them when the run is of this process, else the ones the result kept. */
export const allNodesOf = (result: EngineResult): EngineNode[] => everyNode.get(result) ?? result.nodes;

function fromAxe(results: AxeResults): EngineResult[] {
  const convert = (rules: AxeRule[], outcome: EngineOutcome): EngineResult[] =>
    rules.map((rule) => {
      const result: EngineResult = {
        engine: "axe-core" as const,
        rule: rule.id,
        ruleUrl: rule.helpUrl.split("?")[0]!,
        outcome,
        criteria: rule.tags.map(criterionIdFromAxeTag).filter((id): id is string => id !== undefined).sort(compareCriterionIds),
        description: rule.help,
        impact: rule.impact,
        nodeCount: rule.nodes.length,
        nodes: rule.nodes.slice(0, MAX_NODES_PER_RULE).map((node) => ({
          target: axeTarget(node.target),
          ...(outcome === "failed" || outcome === "cantTell"
            ? {
                // Comments carry no meaning and some libraries put a random marker in them on every load.
                html: node.html.replace(/<!--[\s\S]*?-->/g, "").slice(0, 400),
                message: [...node.any, ...node.all, ...node.none].map((check) => check.message).join(" ").slice(0, 600),
              }
            : {}),
        })),
      };
      if ((outcome === "failed" || outcome === "cantTell") && rule.nodes.length > result.nodes.length) everyNode.set(result, [...result.nodes, ...rule.nodes.slice(MAX_NODES_PER_RULE).map((node) => ({ target: axeTarget(node.target) }))]);
      return result;
    });
  return [
    ...convert(results.violations, "failed"),
    ...convert(results.incomplete, "cantTell"),
    ...convert(results.passes, "passed"),
    ...convert(results.inapplicable, "inapplicable"),
  ];
}

/** Longer than the audit of an ordinary page takes on a machine under load. */
const ALFA_LIMIT_MS = 90_000;

interface AlfaOutcome {
  toJSON(): unknown;
}

interface AlfaJson {
  outcome: EngineOutcome;
  rule: { uri: string; requirements: { type: string; chapter?: string; title?: string }[] };
  target?: { type?: string; name?: string } | null;
  expectations?: [string, { type: string; error?: { message?: string }; value?: { message?: string } }][];
}

function alfaDeep(outcome: AlfaOutcome): string | null {
  return (outcome as unknown as { deep?: string | null }).deep ?? null;
}

function alfaTarget(outcome: AlfaOutcome): string {
  const target = (outcome as unknown as { target?: { path?: () => string } }).target;
  try {
    return target?.path?.() ?? "document";
  } catch {
    return "document";
  }
}

function fromAlfa(outcomes: AlfaOutcome[]): EngineResult[] {
  const grouped = new Map<string, EngineResult>();
  for (const outcome of outcomes) {
    const json = outcome.toJSON() as unknown as AlfaJson;
    const rule = json.rule.uri.split("/").pop()!;
    const key = `${rule}:${json.outcome}`;
    let result = grouped.get(key);
    if (!result) {
      result = {
        engine: "alfa",
        rule,
        ruleUrl: json.rule.uri,
        outcome: json.outcome,
        criteria: json.rule.requirements
          .filter((requirement) => requirement.type === "criterion" && requirement.chapter)
          .map((requirement) => requirement.chapter!)
          .sort(compareCriterionIds),
        description: json.rule.requirements.map((requirement) => requirement.title).filter(Boolean).join("; "),
        nodeCount: 0,
        nodes: [],
      };
      grouped.set(key, result);
    }
    result.nodeCount++;
    if (json.outcome === "inapplicable") continue;
    const kept = result.nodes.length < MAX_NODES_PER_RULE;
    if (!kept && json.outcome !== "failed" && json.outcome !== "cantTell") continue;
    const messages = (json.expectations ?? [])
      .map(([, expectation]) => (expectation.type === "err" ? expectation.error?.message : undefined))
      .filter(Boolean);
    const target = alfaTarget(outcome);
    const deep = alfaDeep(outcome);
    const node: EngineNode = {
      target,
      ...(deep !== null && deep !== target ? { deep } : {}),
      ...(json.outcome === "failed" || json.outcome === "cantTell" ? { message: messages.join(" ").slice(0, 600) } : {}),
    };
    if (json.outcome === "failed" || json.outcome === "cantTell") {
      const every = everyNode.get(result) ?? [];
      every.push(node);
      everyNode.set(result, every);
    }
    if (kept) result.nodes.push(node);
  }
  return [...grouped.values()];
}

/**
 * The engines that gave no answer in a run, with their error. Their silence is no clean result: what they would
 * have found cannot be established, for instance because the engine broke off on the page or the library in the page did not answer (#143).
 */
export function enginesWithoutResult(run: Pick<EngineRun, "status"> | undefined): { engine: string; error: string }[] {
  return Object.entries(run?.status ?? {})
    .filter(([, status]) => status?.ok === false)
    .map(([engine, status]) => ({ engine, error: status.error ?? "geen foutmelding vastgelegd" }));
}

/** What an engine says when its time ran out: Alfa's thread that was stopped, or a wait of the browser. */
const TIMED_OUT = /geen antwoord binnen \d+ ?(?:s|seconden)\b|Timeout \d+ ?ms exceeded/i;

/** Whether an engine gave no answer because its time ran out, which on a busy machine says more about the machine than about the page. */
export const engineTimedOut = (error: string): boolean => TIMED_OUT.test(error);

/**
 * The engines that ran out of time in the runs of one measurement (a page in light and dark, or a state), when that
 * measurement was not already the retry: measuring once more may give their answer. Empty after the retry, so that an
 * engine that keeps running out of time on a page is not measured again for ever. Any other failure is not retried:
 * an engine that breaks off on a page does so again.
 */
export function enginesToRetry(runs: (Pick<EngineRun, "status" | "retriedAfterTimeout"> | null | undefined)[]): { engine: string; error: string }[] {
  if (runs.some((run) => run?.retriedAfterTimeout)) return [];
  const found = runs.flatMap((run) => enginesWithoutResult(run ?? undefined).filter((entry) => engineTimedOut(entry.error)));
  return found.filter((entry, index) => found.findIndex((other) => other.engine === entry.engine && other.error === entry.error) === index);
}

const OUTCOME_ORDER: EngineOutcome[] = ["failed", "cantTell", "passed", "inapplicable"];

/** Freeze Alfa's input and finish axe's DOM work before allowing other probes to use the page. */
export async function startEngines(page: Page): Promise<{ finished: Promise<EngineRun> }> {
  const results: EngineResult[] = [];
  const status: EngineRun["status"] = {
    "axe-core": { ok: false, version: "unknown" },
    alfa: { ok: false, version: "unknown" },
  };

  // Alfa works in a worker on a snapshot. Read that snapshot before axe touches the live DOM,
  // then let the two engines finish independently.
  const snapshot = await alfaPageOf(page).catch((error: unknown) => ({ error }) as const);
  const alfa = (async () => {
      try {
        if ("error" in snapshot) throw snapshot.error;
        const audited = await auditInWorker(snapshot, ALFA_LIMIT_MS);
        const outcomes: AlfaOutcome[] = audited.map((entry) => ({ toJSON: () => entry.json, deep: entry.deep, target: entry.path === null ? undefined : { path: () => entry.path } }) as AlfaOutcome);
        results.push(...fromAlfa(outcomes));
        status.alfa = { ok: true, version: require("@siteimprove/alfa-rules/package.json").version as string };
      } catch (error) {
        status.alfa = { ok: false, version: "unknown", error: (error as Error).message.split("\n")[0]! };
      }
  })();
  try {
    const axe = await ownWorld(page).evaluate<AxeResults>(axeRun());
    results.push(...fromAxe(axe));
    status["axe-core"] = { ok: true, version: axe.testEngine.version };
  } catch (error) {
    status["axe-core"] = { ok: false, version: "unknown", error: (error as Error).message.split("\n")[0]! };
  }
  return { finished: alfa.then(() => finishEngines(results, status)) };
}

function finishEngines(results: EngineResult[], status: EngineRun["status"]): EngineRun {
  results.sort(
    (a, b) =>
      OUTCOME_ORDER.indexOf(a.outcome) - OUTCOME_ORDER.indexOf(b.outcome) ||
      a.engine.localeCompare(b.engine) ||
      a.rule.localeCompare(b.rule),
  );
  const summary: Record<string, number> = {};
  for (const result of results) {
    const key = `${result.engine}:${result.outcome}`;
    summary[key] = (summary[key] ?? 0) + 1;
  }
  return { status, summary, results };
}

/** Run both rule engines on the page as it is now and keep every outcome, including passes. */
export async function runEngines(page: Page): Promise<EngineRun> {
  return (await startEngines(page)).finished;
}
