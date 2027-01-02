/*
 * What the agents of a run used, per role: agents, turns, tokens and time. Counted from what loep itself kept, never
 * from what an agent says about itself:
 *
 * - `agent-logs/` in the run: one log per agent loep started, with everything the program wrote (harness/agent-log.ts).
 * - `regie-verbruik.jsonl`: a line per turn of the regie, which loep adds when the turn ends. Her own stream is in the
 *   state of loep and not in the run, and she can end after the seal, so the file stands outside it.
 *
 * Only names of roles and models and numbers come out: the logs hold what pages said, and none of that is copied.
 */
import { appendFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** The folder in a run that holds the log of every agent loep started for it. */
export const AGENT_LOGS_DIR = "agent-logs";
/** What the turns of the regie used. Outside the seal: the last turn ends after it. */
export const REGIE_USAGE_FILE = "regie-verbruik.jsonl";

/** The roles on a sheet. `lead` is the regie, `stand` asks where the run is, `other` is a task this list does not know. */
export const USAGE_ROLES = ["lead", "explorer", "gate", "stand", "walk", "judge", "verifier", "finisher", "weigher", "merger", "summary", "compare", "other"] as const;
export type UsageRole = (typeof USAGE_ROLES)[number];

export interface TokenCount {
  /** Input that came from no cache and went to none. */
  input: number;
  cacheWrite: number;
  cacheRead: number;
  /** What the model wrote, its thinking included. */
  output: number;
}

/** What one start of an agent used, per model. */
export interface StartUsage {
  turns: number;
  /** Per model as the program named it; null where the stream names none (OpenCode), which is then the model it was started on. */
  models: { model: string | null; tokens: TokenCount }[];
}

/** One agent, or one turn of the regie. */
export interface AgentUse {
  role: UsageRole;
  /** The model loep started it on. */
  model: string;
  startedAt: string;
  /** Null for an agent that was stopped before its log was closed. */
  seconds: number | null;
  turns: number;
  models: StartUsage["models"];
  /** A start of this agent ended without saying what it used: its numbers are a lower bound. */
  incomplete: boolean;
}

const amount = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : 0);
const total = (tokens: TokenCount): number => tokens.input + tokens.cacheWrite + tokens.cacheRead + tokens.output;
export const noTokens = (): TokenCount => ({ input: 0, cacheWrite: 0, cacheRead: 0, output: 0 });
export function addTokens(into: TokenCount, more: TokenCount): void {
  for (const kind of ["input", "cacheWrite", "cacheRead", "output"] as const) into[kind] += more[kind];
}

interface StreamLine {
  type?: unknown;
  num_turns?: unknown;
  usage?: Record<string, unknown>;
  modelUsage?: Record<string, Record<string, unknown>>;
  part?: { tokens?: { input?: unknown; output?: unknown; reasoning?: unknown; cache?: { read?: unknown; write?: unknown } } };
}

/**
 * What one start of an agent used, out of its stream, or null when the stream does not say: a program that was stopped
 * or broke off gives no total.
 *
 * Claude Code ends with a `result`, whose `modelUsage` is the running total per model with the subagents included. Work
 * that goes on after the last turn can add a further `result`, so the last one with numbers counts, and its turns add up
 * (https://code.claude.com/docs/en/agent-sdk/cost-tracking, read on 2 January 2027). OpenCode closes every request with
 * a `step_finish` that has the tokens of that request, the thinking apart from the output. A subagent that an agent of
 * OpenCode starts is not in the stream, and so not counted.
 */
export function usageOfStream(stream: string): StartUsage | null {
  let turns = 0;
  let seen = false;
  let claude: StartUsage["models"] | null = null;
  const steps = noTokens();
  for (const line of stream.split("\n")) {
    if (!line.startsWith("{") || !(line.includes('"result"') || line.includes('"step_finish"'))) continue;
    let event: StreamLine | null;
    try {
      event = JSON.parse(line) as StreamLine | null;
    } catch {
      continue; // A line that was cut off says nothing.
    }
    if (event?.type === "result") {
      turns += amount(event.num_turns);
      const perModel = Object.entries(event.modelUsage ?? {})
        .map(([model, use]) => ({ model, tokens: { input: amount(use?.["inputTokens"]), cacheWrite: amount(use?.["cacheCreationInputTokens"]), cacheRead: amount(use?.["cacheReadInputTokens"]), output: amount(use?.["outputTokens"]) } }))
        .filter(({ tokens }) => total(tokens) > 0);
      const plain = { input: amount(event.usage?.["input_tokens"]), cacheWrite: amount(event.usage?.["cache_creation_input_tokens"]), cacheRead: amount(event.usage?.["cache_read_input_tokens"]), output: amount(event.usage?.["output_tokens"]) };
      if (perModel.length > 0) claude = perModel;
      else if (claude === null && total(plain) > 0) claude = [{ model: null, tokens: plain }];
    } else if (event?.type === "step_finish" && event.part?.tokens !== undefined) {
      const { input, output, reasoning, cache } = event.part.tokens;
      seen = true;
      turns += 1;
      addTokens(steps, { input: amount(input), cacheWrite: amount(cache?.write), cacheRead: amount(cache?.read), output: amount(output) + amount(reasoning) });
    }
  }
  if (claude !== null) return { turns, models: claude };
  return seen ? { turns, models: [{ model: null, tokens: steps }] } : null;
}

/** The role of an agent, out of the name of its log: the label of the waves ("judges 1.1.1"), or the path of its task in the run. */
export function roleOfLog(file: string): UsageRole {
  const name = file.replace(/^\d{8}T\d{6}Z-/, "").replace(/\.log$/, "");
  const starts: [RegExp, UsageRole][] = [
    [/^(?:walks|rondgang)-/, "walk"],
    [/^judges-|^tasks-.+-beoordeel(?:-\d+)?$/, "judge"],
    [/^verifiers-|^tasks-.+-verifieer(?:-\d+)?$/, "verifier"],
    [/^finishers-|^tasks-.+-afmaak(?:-\d+)?$/, "finisher"],
    [/^(?:stand|pogingen|controle)-/, "stand"],
    [/^explore-/, "explorer"],
    [/^gate-/, "gate"],
    [/^tasks-weeg-/, "weigher"],
    [/^tasks-samenvoeg-/, "merger"],
    [/^tasks-samenvatting-/, "summary"],
    [/^compare-/, "compare"],
  ];
  return starts.find(([pattern]) => pattern.test(name))?.[1] ?? "other";
}

/**
 * One agent out of its log, or null when the file is not a log of an agent. Only the output of the program is read for
 * numbers: the task above it and the answer below it can hold any text.
 */
export function useOfLog(file: string, text: string): AgentUse | null {
  const head = /^# (\d{4}-\d{2}-\d{2}T[\d:.]+Z) agent op (?:opencode|claude) met ([^\s,]+)/.exec(text);
  if (head === null) return null;
  const end = [...text.matchAll(/^# (?:klaar in|geen antwoord na) (\d+)s/gm)].at(-1);
  const use: AgentUse = { role: roleOfLog(file), model: head[2]!, startedAt: head[1]!, seconds: end ? Number(end[1]) : null, turns: 0, models: [], incomplete: end === undefined };
  for (const start of text.split(/^# start \d+: afsluitcode .*\n# uitvoer\n/m).slice(1)) {
    const found = usageOfStream(start.split(/^# fouten$/m)[0]!);
    if (found === null) {
      use.incomplete = true;
      continue;
    }
    use.turns += found.turns;
    use.models.push(...found.models);
  }
  return use;
}

/** One line of the file of the regie, field by field: whatever else stands in it goes no further. */
function regieUseOf(line: string): AgentUse | null {
  const { model, startedAt, seconds, turns, models, incomplete } = JSON.parse(line) as Record<string, unknown>;
  if (typeof model !== "string" || typeof startedAt !== "string") return null;
  const perModel = (Array.isArray(models) ? models : []) as { model?: unknown; tokens?: Partial<Record<keyof TokenCount, unknown>> }[];
  return {
    role: "lead",
    model,
    startedAt,
    seconds: amount(seconds),
    turns: amount(turns),
    models: perModel.map((entry) => ({ model: typeof entry.model === "string" ? entry.model : null, tokens: { input: amount(entry.tokens?.input), cacheWrite: amount(entry.tokens?.cacheWrite), cacheRead: amount(entry.tokens?.cacheRead), output: amount(entry.tokens?.output) } })),
    incomplete: incomplete === true,
  };
}

/** Add what one turn of the regie used to the run. It never throws: the count must not cost the run. */
export function recordRegieUse(run: string, turn: { model: string; startedAt: string; seconds: number; stream: string }): void {
  const found = usageOfStream(turn.stream);
  const use: AgentUse = { role: "lead", model: turn.model, startedAt: turn.startedAt, seconds: turn.seconds, turns: found?.turns ?? 0, models: found?.models ?? [], incomplete: found === null };
  try {
    if (existsSync(run)) appendFileSync(join(run, REGIE_USAGE_FILE), `${JSON.stringify(use)}\n`);
  } catch {
    // A full disk: the sheet then has no line of this turn.
  }
}

/**
 * Every agent of a run as loep kept it, empty for a run from before it did. In a copy that `variant` made, the agents
 * from before the copy belong to the run it came from: they do not count again.
 */
export function agentUses(run: string): AgentUse[] {
  const uses: AgentUse[] = [];
  const logs = join(run, AGENT_LOGS_DIR);
  for (const file of existsSync(logs) ? readdirSync(logs).filter((name) => name.endsWith(".log")).sort() : []) {
    const use = useOfLog(file, readFileSync(join(logs, file), "utf8"));
    if (use !== null) uses.push(use);
  }
  const regie = join(run, REGIE_USAGE_FILE);
  for (const line of existsSync(regie) ? readFileSync(regie, "utf8").split("\n") : []) {
    try {
      const use = line.trim() === "" ? null : regieUseOf(line);
      if (use !== null) uses.push(use);
    } catch {
      // empty: a line that was cut off is a turn without numbers, and the other turns still count
    }
  }
  const variant = join(run, "variant.json");
  let since = "";
  try {
    if (existsSync(variant)) since = (JSON.parse(readFileSync(variant, "utf8")) as { madeAt?: string }).madeAt ?? "";
  } catch {
    // empty: without the moment of the copy every agent counts
  }
  return uses.filter((use) => use.startedAt >= since);
}

/** A row of a sheet: one role on one model. */
export interface RoleUsage {
  role: UsageRole;
  model: string;
  /** Agents whose main model this was; for the regie, her turns of conversation. 0 for a model that only helped. */
  agents: number;
  /** Of those, the agents that did not say what they used, or not all of it. */
  incomplete: number;
  turns: number;
  /** The cache is null for a model that never reported one in this run: VLAM does not, and all its input then stands under `input`. */
  tokens: Omit<TokenCount, "cacheWrite" | "cacheRead"> & { cacheWrite: number | null; cacheRead: number | null };
  /** The time of every agent added up, and the time in which at least one of them ran. */
  seconds: { added: number; elapsed: number };
}

/** The time covered by spans that may overlap, in seconds. */
function covered(spans: [number, number][]): number {
  let sum = 0;
  let until = -Infinity;
  for (const [from, to] of [...spans].sort((a, b) => a[0] - b[0])) {
    if (to > until) sum += to - Math.max(from, until);
    until = Math.max(until, to);
  }
  return Math.round(sum / 1000);
}

/** The agents of a run added up per role and model. `nameOf` turns the name of a model into the word the sheet may hold. */
export function usagePerRole(uses: readonly AgentUse[], nameOf: (model: string) => string): RoleUsage[] {
  type Row = Omit<RoleUsage, "tokens"> & { tokens: TokenCount; spans: [number, number][] };
  const rows = new Map<string, Row>();
  for (const use of uses) {
    const row = (model: string): Row => {
      const key = `${use.role}\n${model}`;
      if (!rows.has(key)) rows.set(key, { role: use.role, model, agents: 0, incomplete: 0, turns: 0, tokens: noTokens(), seconds: { added: 0, elapsed: 0 }, spans: [] });
      return rows.get(key)!;
    };
    const main = use.models.reduce<StartUsage["models"][number] | null>((most, entry) => (most === null || total(entry.tokens) > total(most.tokens) ? entry : most), null);
    const own = row(nameOf(main?.model ?? use.model));
    own.agents += 1;
    if (use.incomplete) own.incomplete += 1;
    own.turns += use.turns;
    const from = Date.parse(use.startedAt);
    if (use.seconds !== null && Number.isFinite(from)) {
      own.seconds.added += use.seconds;
      own.spans.push([from, from + use.seconds * 1000]);
    }
    for (const { model, tokens } of use.models) addTokens(row(nameOf(model ?? use.model)).tokens, tokens);
  }
  const cached = new Set([...rows.values()].filter(({ tokens }) => tokens.cacheWrite + tokens.cacheRead > 0).map(({ model }) => model));
  return [...rows.values()]
    .map(({ spans, ...row }) => ({ ...row, tokens: cached.has(row.model) ? row.tokens : { ...row.tokens, cacheWrite: null, cacheRead: null }, seconds: { added: row.seconds.added, elapsed: covered(spans) } }))
    .sort((a, b) => USAGE_ROLES.indexOf(a.role) - USAGE_ROLES.indexOf(b.role) || a.model.localeCompare(b.model));
}
