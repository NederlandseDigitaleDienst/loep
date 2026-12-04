import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { ManifestStep } from "./manifest.ts";
import { agentPhaseTimings } from "./timing.ts";
import { pageLabels } from "./canonical.ts";
import { attr, el, loadAssets, type Element } from "./report-html.ts";
import { TIMELINE_LOG, type TimelineEntry } from "./timeline.ts";

/*
 * The timeline of a run as one HTML page in the NLDD design system (#933): the steps of the run,
 * per command that recorded its time (check-site, collect, contrast, states) the pages and states
 * side by side as they ran, and per state the steps of its recipe. It reads what the run holds and
 * writes nothing but the page; the page stays in the run and goes into no report or run sheet.
 */

/** The page in the run. A derivative of the run, made again on every call: it stands outside the seal. */
export const TIMELINE_PAGE = "tijdlijn.html";

const ZONE = "Europe/Amsterdam";
const clock = new Intl.DateTimeFormat("nl-NL", { timeZone: ZONE, hour: "2-digit", minute: "2-digit", second: "2-digit" });
const day = new Intl.DateTimeFormat("nl-NL", { timeZone: ZONE, day: "numeric", month: "long" });

export const timeNl = (ms: number): string => clock.format(new Date(ms));
const dayNl = (ms: number): string => day.format(new Date(ms));

/** A duration as a reader takes it in: 850 ms, 4,2 s, 3 min 12 s, 1 u 05 min. */
export function durationNl(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 10_000) return `${(ms / 1000).toFixed(1).replace(".", ",")} s`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ${String(seconds % 60).padStart(2, "0")} s`;
  return `${Math.floor(minutes / 60)} u ${String(minutes % 60).padStart(2, "0")} min`;
}

// ---------------------------------------------------------------- reading the run

/** One command of the timeline, as one process recorded it. */
export interface TimelineSession {
  session: string;
  command: string;
  start: number;
  end: number;
  /** Null when the process stopped before its command ended: what it did until then is there. */
  outcome: TimelineEntry["outcome"] | null;
  entries: TimelineEntry[];
}

/** The lines of `tijdlijn.jsonl` per command; a line that cannot be read is left out. */
export function readTimeline(runDir: string): TimelineSession[] {
  const path = join(runDir, TIMELINE_LOG);
  if (!existsSync(path)) return [];
  const bySession = new Map<string, TimelineEntry[]>();
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line) as TimelineEntry;
      if (typeof entry.session !== "string" || typeof entry.start !== "number" || typeof entry.ms !== "number") continue;
      bySession.set(entry.session, [...(bySession.get(entry.session) ?? []), entry]);
    } catch {
      // A line half written when the process stopped.
    }
  }
  return [...bySession.entries()]
    .map(([session, entries]): TimelineSession => {
      const top = entries.find((entry) => entry.kind === "command");
      const start = top?.start ?? Math.min(...entries.map((entry) => entry.start));
      const end = top ? top.start + top.ms : Math.max(...entries.map((entry) => entry.start + entry.ms));
      return { session, command: entries[0]!.command, start, end, outcome: top?.outcome ?? null, entries: entries.filter((entry) => entry.kind !== "command") };
    })
    .sort((a, b) => a.start - b.start);
}

const readJsonOr = <T>(path: string, fallback: T): T => {
  try {
    return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as T) : fallback;
  } catch {
    return fallback;
  }
};

interface SampleItem {
  url: string;
  slug: string;
  title: string;
  reason: string;
}
interface SiteModelLite {
  pageTypes?: { id: string; pages?: string[] }[];
  blockers?: { id: string; recipe?: string | null; pageType?: string }[];
  components?: { id: string; recipe?: string | null; pageTypes?: string[] | string }[];
  processes?: { id: string; recipe?: string | null }[];
}
interface RecipeLite {
  name?: string;
  savedBy?: string;
  savedAt?: string;
  steps?: unknown[];
  start?: { url?: string } | null;
}

interface RunFacts {
  name: string;
  steps: ManifestStep[];
  sessions: TimelineSession[];
  sample: SampleItem[];
  model: SiteModelLite | null;
  recipes: Record<string, RecipeLite>;
  checked: Map<string, { ok: boolean; reasonNl: string | null }>;
  explorer: { start: number; end: number | null; commands: number } | null;
  agents: ReturnType<typeof agentPhaseTimings>;
  /** Whether a file of the run exists, relative to it: a picture is shown only when the run already has it. */
  has: (relative: string) => boolean;
}

function readRun(runDir: string): RunFacts {
  const manifest = readJsonOr<{ steps?: ManifestStep[] }>(join(runDir, "manifest.json"), {});
  const recipesDir = join(runDir, "recipes");
  const recipes: Record<string, RecipeLite> = {};
  if (existsSync(recipesDir)) {
    for (const file of readdirSync(recipesDir).sort().filter((name) => name.endsWith(".json"))) recipes[file.slice(0, -5)] = readJsonOr<RecipeLite>(join(recipesDir, file), {});
  }
  const check = readJsonOr<{ replays?: { recipe?: string; ok?: boolean; reasonNl?: string | null }[] }>(join(runDir, "site-check.json"), {});
  const session = readJsonOr<{ startedAt?: string; stoppedAt?: string; commands?: number } | null>(join(runDir, "observations", "verken", "session.json"), null);
  const explorerStart = Date.parse(session?.startedAt ?? "");
  const explorerEnd = Date.parse(session?.stoppedAt ?? "");
  return {
    name: basename(runDir),
    steps: (manifest.steps ?? []).filter((step) => typeof step.command === "string"),
    sessions: readTimeline(runDir),
    sample: readJsonOr<{ items?: SampleItem[] }>(join(runDir, "sample.json"), {}).items ?? [],
    model: readJsonOr<SiteModelLite | null>(join(runDir, "site.json"), null),
    recipes,
    checked: new Map((check.replays ?? []).filter((replay) => typeof replay.recipe === "string").map((replay) => [replay.recipe!, { ok: replay.ok === true, reasonNl: replay.reasonNl ?? null }])),
    explorer: Number.isFinite(explorerStart) ? { start: explorerStart, end: Number.isFinite(explorerEnd) ? explorerEnd : null, commands: session?.commands ?? 0 } : null,
    agents: agentPhaseTimings(runDir),
    has: (relative) => existsSync(join(runDir, relative)),
  };
}


// ---------------------------------------------------------------- building blocks

const title = (text: string, level: number, size: number, extra: Element["attrs"] = {}): string => el({ tag: "nldd-title", attrs: { size: `display-${size}`, "heading-level": level, text, ...extra } });
const text = (html: string, attrs: Element["attrs"] = {}): string => el({ tag: "nldd-text", attrs, children: `<p>${html}</p>` });
const spacer = (size: number): string => el({ tag: "nldd-spacer", attrs: { size } });
const stack = (children: string, attrs: Element["attrs"] = {}): string => el({ tag: "nldd-container", attrs, children });
const tag = (label: string, color: string): string => el({ tag: "nldd-tag", attrs: { color, size: "sm", text: label } });
const section = (id: string, children: string): string => el({ tag: "nldd-simple-section", attrs: { id }, children });

interface Column {
  label: string;
  track: string;
  numeric?: boolean;
}
type Cell = string | { html: string } | { text: string; supporting?: string };

function table(label: string, columns: Column[], rows: Cell[][]): string {
  const cell = (value: Cell, column: Column, index: number): string => {
    const common = { "row-header": index === 0 ? true : undefined, "horizontal-alignment": column.numeric ? "right" : undefined, "vertical-alignment": "top" };
    if (typeof value === "string") return el({ tag: "nldd-text-cell", attrs: { ...common, text: value } });
    if ("html" in value) return el({ tag: "nldd-text-cell", attrs: common, children: `<p>${value.html}</p>` });
    return el({ tag: "nldd-text-cell", attrs: { ...common, text: value.text, "supporting-text": value.supporting } });
  };
  const head = el({ tag: "nldd-table-row", attrs: { slot: "header" }, children: columns.map((column) => el({ tag: "nldd-text-cell", attrs: { text: column.label, "horizontal-alignment": column.numeric ? "right" : undefined } })).join("") });
  return el({
    tag: "nldd-table",
    attrs: { "accessible-label": label, columns: columns.map((column) => column.track).join(" ") },
    children: head + rows.map((row) => el({ tag: "nldd-table-row", children: row.map((value, index) => cell(value, columns[index]!, index)).join("") })).join(""),
  });
}

const link = (href: string, label: string): string => el({ tag: "nldd-link", attrs: { href, text: label } });

type Tone = "ok" | "failed" | "limit";
const TONE_NL: Record<Tone, string> = { ok: "klaar", failed: "mislukt", limit: "tijdgrens" };
// The colours of the bars: the legend shows the same.
const TONE_COLOR: Record<Tone, string> = { ok: "accent", failed: "warning", limit: "critical" };

const toneOf = (entry: Pick<TimelineEntry, "outcome" | "limitMs" | "timedOut">): Tone => (entry.limitMs !== undefined || entry.timedOut ? "limit" : entry.outcome === "failed" ? "failed" : "ok");

/** What an entry came to, in words: the table says it, the colour of the bar repeats it. */
function outcomeNl(entry: TimelineEntry): string {
  if (entry.limitMs !== undefined) return entry.kind === "step" ? `liep nog toen de tijdgrens van ${durationNl(entry.limitMs)} afging` : `tijdgrens van ${durationNl(entry.limitMs)} bereikt`;
  if (entry.timedOut) return `geen antwoord op tijd${entry.reason ? `: ${entry.reason}` : ""}`;
  if (entry.outcome === "skipped") return `overgeslagen${entry.reason ? `: ${entry.reason}` : ""}`;
  if (entry.outcome === "failed") return `mislukt${entry.reason ? `: ${entry.reason}` : ""}`;
  return "klaar";
}

const waitNl = (entry: Pick<TimelineEntry, "paceMs" | "blockadeMs">): string => {
  const parts = [entry.paceMs > 0 ? `${durationNl(entry.paceMs)} tempo` : "", entry.blockadeMs > 0 ? `${durationNl(entry.blockadeMs)} blokkade` : ""].filter(Boolean);
  return parts.length > 0 ? parts.join(", ") : "geen";
};

// ---------------------------------------------------------------- the chart

interface Bar {
  start: number;
  ms: number;
  label: string;
  tone: Tone;
  /** Where a click on the bar leads: the detail of what it stands for. */
  target?: string;
}

/** Bars side by side: each in the first lane that is free when it starts, so the lanes show how much ran at once. */
export function lanesOf<T extends { start: number; ms: number }>(items: T[]): T[][] {
  const lanes: { end: number; items: T[] }[] = [];
  for (const item of [...items].sort((a, b) => a.start - b.start || b.ms - a.ms)) {
    const free = lanes.find((lane) => lane.end <= item.start);
    if (free) {
      free.items.push(item);
      free.end = item.start + item.ms;
    } else lanes.push({ end: item.start + item.ms, items: [item] });
  }
  return lanes.map((lane) => lane.items);
}

/** Ticks on the time axis at a round step: about eight over the whole width. */
function ticks(from: number, to: number): { at: number; label: string }[] {
  const span = Math.max(1, to - from);
  const steps = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200].map((seconds) => seconds * 1000);
  const step = steps.find((each) => span / each <= 8) ?? 3 * 3600_000;
  const list: { at: number; label: string }[] = [];
  for (let at = Math.ceil(from / step) * step; at <= to; at += step) list.push({ at, label: timeNl(at) });
  return list;
}

const percent = (value: number): string => `${Math.max(0, Math.min(100, value)).toFixed(3)}%`;

/**
 * A chart of bars in lanes, with buttons to zoom. The chart is a picture with a text alternative: the table under it says
 * per row what a bar shows, and leads to the details. A click on a bar does the same as the link in the table.
 */
function chart(id: string, labelNl: string, lanes: Bar[][], from: number, to: number, withLabels: boolean): string {
  const span = Math.max(1, to - from);
  const bar = (item: Bar): string => {
    const tone = item.tone === "ok" ? "" : ` tl-${item.tone}`;
    const where = `left:${percent(((item.start - from) / span) * 100)};width:${percent((item.ms / span) * 100)}`;
    const hint = `${item.label}: ${durationNl(item.ms)}${item.tone === "ok" ? "" : `, ${TONE_NL[item.tone]}`}`;
    return `<div class="tl-bar${tone}" style="${where}" title="${attr(hint)}"${item.target ? ` data-target="${attr(item.target)}"` : ""}>${withLabels ? `<span>${attr(item.label)}</span>` : ""}</div>`;
  };
  const axis = ticks(from, to)
    .map((tick) => `<div class="tl-tick" style="left:${percent(((tick.at - from) / span) * 100)}">${attr(tick.label)}</div>`)
    .join("");
  const zoom = stack(
    [
      el({ tag: "nldd-button", attrs: { text: "Inzoomen", size: "sm", "start-icon": "plus", "data-zoom": "in", "data-chart": id } }),
      el({ tag: "nldd-button", attrs: { text: "Uitzoomen", size: "sm", "start-icon": "minus", "data-zoom": "out", "data-chart": id } }),
      `<span class="tl-zoom-state" role="status" id="${id}-zoom">Hele tijdlijn</span>`,
    ].join(""),
    { layout: "wrap", gap: 8, "vertical-alignment": "center" },
  );
  // The chart on one line, after the one comment that tells nldd lint why it has a look of its own.
  return [
    `\n<!-- nldd-lint-disable-next-line html-no-container, class-no-own, style-no-own -- ${WHY} -->\n`,
    zoom,
    spacer(8),
    `<div class="tl-scroll" id="${id}" tabindex="0" role="img" aria-label="${attr(labelNl)}"><div class="tl-chart">`,
    `<div class="tl-axis">${axis}</div>`,
    ...lanes.map((lane) => `<div class="tl-lane">${lane.map(bar).join("")}</div>`),
    "</div></div>\n",
  ].join("");
}

// ---------------------------------------------------------------- the parts of the page

function overview(facts: RunFacts): string {
  const rows: { start: number; ms: number; label: string; detail: string; tone: Tone; target?: string }[] = [];
  for (const step of facts.steps) {
    const end = Date.parse(step.at);
    const start = Date.parse(String(step.startedAt ?? step.at));
    if (!Number.isFinite(end) || !Number.isFinite(start)) continue;
    const session = facts.sessions.find((each) => each.command === step.command && Math.abs(each.start - start) < 120_000);
    rows.push({ start, ms: Math.max(0, end - start), label: step.command, detail: stepDetailNl(step), tone: "ok", ...(session ? { target: `c-${session.session}` } : {}) });
  }
  if (facts.explorer) rows.push({ start: facts.explorer.start, ms: (facts.explorer.end ?? facts.explorer.start) - facts.explorer.start, label: "verkenner", detail: `sessie met ${facts.explorer.commands} commando's`, tone: "ok", target: "verkenning" });
  for (const phase of facts.agents) rows.push({ start: Date.parse(phase.startedAt), ms: phase.seconds * 1000, label: `agents: ${PHASE_NL[phase.phase] ?? phase.phase}`, detail: `${phase.agents} sessies, mediaan ${durationNl(phase.medianSeconds * 1000)}`, tone: "ok" });
  rows.sort((a, b) => a.start - b.start);
  if (rows.length === 0) return section("stappen", [title("Stappen", 2, 3), spacer(12), text("De run heeft nog geen stappen met een begin en een eind.")].join(""));
  const from = Math.min(...rows.map((row) => row.start));
  const to = Math.max(...rows.map((row) => row.start + row.ms));
  return section(
    "stappen",
    [
      title("Stappen", 2, 3),
      spacer(12),
      text(`Van ${attr(dayNl(from))} ${attr(timeNl(from))} tot ${attr(dayNl(to))} ${attr(timeNl(to))}. Elke stap staat op een eigen regel.`),
      spacer(16),
      chart("tl-stappen", `Tijdlijn van ${rows.length} stappen van de run. De tabel hieronder zegt per stap hetzelfde.`, rows.map((row) => [{ start: row.start, ms: row.ms, label: row.label, tone: row.tone, ...(row.target ? { target: row.target } : {}) }]), from, to, true),
      spacer(16),
      table(
        "Stappen van de run",
        [
          { label: "Stap", track: "minmax(9rem, 1fr)" },
          { label: "Begin", track: "minmax(6rem, auto)" },
          { label: "Duur", track: "minmax(6rem, auto)", numeric: true },
          { label: "Wat", track: "minmax(12rem, 2fr)" },
        ],
        rows.map((row) => [row.target ? { html: link(`#${row.target}`, row.label) } : row.label, `${dayNl(row.start)} ${timeNl(row.start)}`, durationNl(row.ms), row.detail || "-"]),
      ),
    ].join(""),
  );
}

const PHASE_NL: Record<string, string> = { walks: "rondgangen", judges: "beoordelaars", verifiers: "controleurs", finishers: "afmaakronde" };

/** The few numbers of a manifest step that say what it covered. */
function stepDetailNl(step: ManifestStep): string {
  const value = step as unknown as Record<string, unknown>;
  const parts: string[] = [];
  const count = (key: string, nl: string): void => {
    if (typeof value[key] === "number") parts.push(`${value[key]} ${nl}`);
  };
  count("pages", "pagina's");
  count("items", "pagina's in de steekproef");
  count("siteStates", "toestanden");
  count("replays", "recepten afgespeeld");
  count("atOnce", "tegelijk");
  count("criteria", "criteria");
  if (typeof value.problems === "number" && value.problems > 0) parts.push(`${value.problems} problemen`);
  return parts.join(", ");
}

/** The spans that are drawn as bars: those without a span inside them, so a state inside "collect toestanden" gets a bar of its own. */
function finestSpans(session: TimelineSession): TimelineEntry[] {
  const spans = session.entries.filter((entry) => entry.kind === "span");
  const parents = new Set(spans.map((entry) => entry.parent));
  return spans.filter((entry) => !parents.has(entry.id));
}

function childrenOf(session: TimelineSession): Map<number | null, TimelineEntry[]> {
  const map = new Map<number | null, TimelineEntry[]>();
  for (const entry of session.entries) map.set(entry.parent, [...(map.get(entry.parent) ?? []), entry]);
  for (const list of map.values()) list.sort((a, b) => a.start - b.start || a.id - b.id);
  return map;
}

const detailId = (session: TimelineSession, entry: TimelineEntry): string => `d-${session.session}-${entry.id}`;

function commandSection(session: TimelineSession, facts: RunFacts): string {
  const spans = finestSpans(session);
  const children = childrenOf(session);
  const replaysOf = (entry: TimelineEntry): TimelineEntry[] => (children.get(entry.id) ?? []).filter((child) => child.kind === "replay");
  const detailed = spans.filter((entry) => replaysOf(entry).length > 0 || entry.limitMs !== undefined);
  // Replays straight under the command, such as check-site before it had a span per recipe.
  const loose = (children.get(null) ?? []).concat(...[...children.entries()].filter(([parent]) => parent !== null && !session.entries.some((entry) => entry.id === parent)).map(([, list]) => list)).filter((entry) => entry.kind === "replay");
  const id = `c-${session.session}`;
  const lanes = lanesOf(spans).map((lane) => lane.map((entry): Bar => ({ start: entry.start, ms: entry.ms, label: entry.what, tone: toneOf(entry), ...(detailed.includes(entry) ? { target: detailId(session, entry) } : {}) })));
  const limits = spans.filter((entry) => entry.limitMs !== undefined).length;
  const waited = spans.reduce((sum, entry) => sum + entry.paceMs + entry.blockadeMs, 0);
  const heading = `${session.command} om ${timeNl(session.start)}`;
  const summary = [
    `${dayNl(session.start)}, ${durationNl(session.end - session.start)}${session.outcome === null ? ", afgebroken" : session.outcome === "failed" ? ", mislukt" : ""}.`,
    spans.length > 0 ? `${spans.length} ${spans.length === 1 ? "onderdeel" : "onderdelen"} in ${lanes.length} ${lanes.length === 1 ? "baan" : "banen"} naast elkaar.` : "",
    limits > 0 ? `${limits} ${limits === 1 ? "liep" : "liepen"} tegen een tijdgrens.` : "",
    waited > 0 ? `Opgeteld over de banen ${durationNl(waited)} wachten op het tempo of een blokkade.` : "",
  ]
    .filter(Boolean)
    .join(" ");
  const parts = [title(heading, 2, 3), spacer(12), text(attr(summary))];
  if (spans.length > 0) {
    parts.push(
      spacer(16),
      chart(`${id}-tl`, `Tijdlijn van ${session.command}: ${spans.length} onderdelen in ${lanes.length} banen. De tabel hieronder zegt per onderdeel hetzelfde.`, lanes, session.start, Math.max(session.end, ...spans.map((entry) => entry.start + entry.ms)), false),
      spacer(16),
      table(
        `Onderdelen van ${session.command}`,
        [
          { label: "Onderdeel", track: "minmax(14rem, 3fr)" },
          { label: "Begin", track: "minmax(5rem, auto)" },
          { label: "Duur", track: "minmax(5rem, auto)", numeric: true },
          { label: "Wachten", track: "minmax(7rem, auto)" },
          { label: "Uitkomst", track: "minmax(8rem, 1fr)" },
        ],
        [...spans].sort((a, b) => a.start - b.start).map((entry) => [detailed.includes(entry) ? { html: link(`#${detailId(session, entry)}`, entry.what) } : entry.what, timeNl(entry.start), durationNl(entry.ms), waitNl(entry), outcomeNl(entry)]),
      ),
    );
  }
  for (const entry of [...detailed].sort((a, b) => b.ms - a.ms)) parts.push(spacer(32), spanDetail(session, entry, replaysOf(entry), children, facts));
  if (loose.length > 0) parts.push(spacer(32), title("Recepten", 3, 4), ...loose.flatMap((replay) => [spacer(16), replayDetail(session, replay, children.get(replay.id) ?? [])]));
  return section(id, parts.join(""));
}

/** The state a span is about, when its name says so: `toestand component-menu` of collect. */
const stateOf = (what: string): string | null => /^toestand (\S+)$/.exec(what)?.[1] ?? null;

function spanDetail(session: TimelineSession, entry: TimelineEntry, replays: TimelineEntry[], children: Map<number | null, TimelineEntry[]>, facts: RunFacts): string {
  const lines = [`Begon om ${timeNl(entry.start)} en duurde ${durationNl(entry.ms)}.`, entry.paceMs + entry.blockadeMs > 0 ? `Wachten: ${waitNl(entry)}.` : "", `${replays.length} keer een recept afgespeeld.`].filter(Boolean).join(" ");
  const parts = [title(entry.what, 3, 4, { id: detailId(session, entry) }), spacer(8)];
  if (entry.limitMs !== undefined) parts.push(stack(tag(`Tijdgrens van ${durationNl(entry.limitMs)} bereikt`, "critical"), { layout: "wrap", gap: 8 }), spacer(8));
  parts.push(text(attr(lines)));
  if (entry.limitMs !== undefined && replays.length > 0) parts.push(spacer(4), text("Wat voor de tijdgrens klaar was, staat hieronder. De stap die toen nog liep, staat in het rood."));
  const pictures = picturesOf(entry, replays, facts);
  if (pictures) parts.push(spacer(16), pictures);
  for (const replay of replays) parts.push(spacer(16), replayDetail(session, replay, children.get(replay.id) ?? []));
  return parts.join("");
}

/** A small picture of the page the recipe starts on and of the state it opened, only when the run already has them. */
function picturesOf(entry: TimelineEntry, replays: TimelineEntry[], facts: RunFacts): string {
  const state = stateOf(entry.what);
  const recipe = replays.find((replay) => replay.recipe)?.recipe;
  const startUrl = recipe ? facts.recipes[recipe]?.start?.url : undefined;
  const page = startUrl ? facts.sample.find((item) => item.url === startUrl) : undefined;
  const before = page ? `pages/${page.slug}/screenshot-light.png` : null;
  const after = state ? `site-states/${state}/screenshot.png` : null;
  const shown: string[] = [];
  if (before && facts.has(before)) shown.push(el({ tag: "nldd-image", attrs: { src: before, alt: `De beginpagina van het recept, ${page!.title || page!.url}, zoals collect hem vastlegde.`, width: "240", loading: "lazy", caption: "Voor" } }));
  if (after && facts.has(after)) shown.push(el({ tag: "nldd-image", attrs: { src: after, alt: `De toestand ${state} nadat het recept hem opende.`, width: "240", loading: "lazy", caption: "Na" } }));
  return shown.length > 0 ? stack(shown.join(""), { layout: "wrap", gap: 16 }) : "";
}

function replayDetail(session: TimelineSession, replay: TimelineEntry, steps: TimelineEntry[]): string {
  const name = replay.recipe ?? replay.what.replace(/^recept /, "");
  const head = `Recept ${name} om ${timeNl(replay.start)}: ${durationNl(replay.ms)}, ${outcomeNl(replay)}`;
  const longest = steps.reduce<TimelineEntry | null>((most, step) => (most === null || step.ms > most.ms ? step : most), null);
  const parts = [title(head, 4, 5)];
  if (steps.length > 0) {
    parts.push(
      spacer(8),
      chart(`r-${session.session}-${replay.id}`, `Tijdlijn van de ${steps.length} stappen van recept ${name}. De tabel hieronder zegt per stap hetzelfde.`, [steps.map((step): Bar => ({ start: step.start, ms: step.ms, label: stepLabel(step), tone: toneOf(step) }))], replay.start, replay.start + replay.ms, true),
      spacer(8),
      table(
        `Stappen van recept ${name} om ${timeNl(replay.start)}`,
        [
          { label: "Stap", track: "minmax(9rem, 1fr)" },
          { label: "Doel", track: "minmax(10rem, 2fr)" },
          { label: "Duur", track: "minmax(5rem, auto)", numeric: true },
          { label: "Wachten", track: "minmax(7rem, auto)" },
          { label: "Uitkomst", track: "minmax(10rem, 2fr)" },
        ],
        steps.map((step) => [{ text: stepLabel(step), supporting: step === longest && steps.length > 1 ? "duurde het langst" : undefined }, step.target ?? "-", durationNl(step.ms), waitNl(step), outcomeNl(step)]),
      ),
    );
  }
  return parts.join("");
}

const stepLabel = (step: TimelineEntry): string => (step.index !== undefined ? `${step.index}. ${step.action ?? ""}` : step.action ?? step.what);

function sampleSection(facts: RunFacts): string {
  const parts = [title("Steekproef", 2, 3)];
  if (facts.sample.length === 0) return section("steekproef", [...parts, spacer(12), text("De run heeft nog geen steekproef.")].join(""));
  const labels = pageLabels(facts.sample.length);
  const typeOf = (url: string): string => facts.model?.pageTypes?.find((type) => type.pages?.includes(url))?.id ?? "-";
  parts.push(
    spacer(12),
    text(`${facts.sample.length} pagina's, met de reden waarom elk erin kwam.`),
    spacer(16),
    table(
      "Pagina's van de steekproef",
      [
        { label: "Pagina", track: "minmax(4rem, auto)" },
        { label: "Titel en adres", track: "minmax(14rem, 3fr)" },
        { label: "Paginatype", track: "minmax(8rem, 1fr)" },
        { label: "Waarom", track: "minmax(10rem, 2fr)" },
      ],
      facts.sample.map((item, index) => [labels[index] ?? "", { text: item.title || item.url, supporting: item.url }, typeOf(item.url), item.reason || "-"]),
    ),
  );
  return section("steekproef", parts.join(""));
}

function exploreSection(facts: RunFacts): string {
  const parts = [title("Verkenning", 2, 3)];
  const intro = facts.explorer
    ? `De verkenner begon om ${timeNl(facts.explorer.start)} op ${dayNl(facts.explorer.start)}${facts.explorer.end !== null ? ` en was na ${durationNl(facts.explorer.end - facts.explorer.start)} klaar` : ""}, met ${facts.explorer.commands} commando's.`
    : "Er is geen sessie van de verkenner in de run.";
  parts.push(spacer(12), text(attr(intro)));
  const roles = new Map<string, { kind: string; pageTypes: string }>();
  for (const blocker of facts.model?.blockers ?? []) if (blocker.recipe) roles.set(blocker.recipe, { kind: "blokkade", pageTypes: blocker.pageType ?? "alle" });
  for (const component of facts.model?.components ?? []) if (component.recipe) roles.set(component.recipe, { kind: "onderdeel", pageTypes: Array.isArray(component.pageTypes) ? component.pageTypes.join(", ") : (component.pageTypes ?? "-") });
  for (const process of facts.model?.processes ?? []) if (process.recipe) roles.set(process.recipe, { kind: "proces", pageTypes: "-" });
  const names = Object.keys(facts.recipes).sort((a, b) => (facts.recipes[a]!.savedAt ?? "").localeCompare(facts.recipes[b]!.savedAt ?? "") || a.localeCompare(b));
  if (names.length === 0) return section("verkenning", [...parts, spacer(8), text("De verkenner legde geen recepten vast.")].join(""));
  parts.push(
    spacer(16),
    table(
      "Recepten van de verkenner",
      [
        { label: "Recept", track: "minmax(12rem, 2fr)" },
        { label: "Soort", track: "minmax(6rem, auto)" },
        { label: "Paginatypen", track: "minmax(8rem, 1fr)" },
        { label: "Stappen", track: "minmax(5rem, auto)", numeric: true },
        { label: "Vastgelegd", track: "minmax(6rem, auto)" },
        { label: "check-site", track: "minmax(10rem, 2fr)" },
      ],
      names.map((name) => {
        const recipe = facts.recipes[name]!;
        const role = roles.get(name);
        const saved = Date.parse(recipe.savedAt ?? "");
        const checked = facts.checked.get(name);
        return [
          { text: name, supporting: recipe.savedBy ? `door ${recipe.savedBy}` : undefined },
          role?.kind ?? "niet in het sitemodel",
          role?.pageTypes ?? "-",
          String(recipe.steps?.length ?? 0),
          Number.isFinite(saved) ? timeNl(saved) : "-",
          checked ? (checked.ok ? "speelt af" : `speelt niet af: ${checked.reasonNl ?? ""}`) : "-",
        ];
      }),
    ),
  );
  return section("verkenning", parts.join(""));
}

// ---------------------------------------------------------------- the page

export interface TimelineOptions {
  /** False links to the stylesheets and components of the installed package instead of embedding them: for `nldd lint --pure`. */
  embed?: boolean;
}

export function renderTimeline(runDir: string, options: TimelineOptions = {}): string {
  const facts = readRun(runDir);
  const embed = options.embed ?? true;
  const { css, script, dist } = loadAssets();
  const sheet = "global-open-font.css";
  const legend = stack([tag("Klaar", TONE_COLOR.ok), tag("Mislukt (gestippeld)", TONE_COLOR.failed), tag("Tijdgrens (gestreept)", TONE_COLOR.limit)].join(""), { layout: "wrap", gap: 8, list: true });
  const recorded = facts.sessions.length > 0;
  const head = section(
    "inhoud",
    [
      title("Tijdlijn van de run", 1, 2),
      spacer(12),
      text(`Run ${attr(facts.name)}. Een balk of een link in een tabel leidt naar waar de tijd heen ging. Met Inzoomen wordt een tijdlijn breder; schuif hem dan opzij.`),
      spacer(12),
      legend,
      ...(recorded ? [] : [spacer(12), text(`${NO_TIMES_NL} Die legt loep vast bij de volgende check-site of veegronde.`)]),
    ].join(""),
  );
  const body = [head, overview(facts), ...facts.sessions.map((session) => commandSection(session, facts)), sampleSection(facts), exploreSection(facts)].join("\n");
  return [
    "<!doctype html>",
    '<html lang="nl">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>Tijdlijn van de run ${attr(facts.name)}</title>`,
    embed ? `<style>${css(sheet)}</style>` : `<link rel="stylesheet" href="${attr(pathToFileURL(join(dist, "css", sheet)).href)}">`,
    `<style>${OWN_CSS}</style>`,
    "</head>",
    "<body>",
    "<nldd-shell>",
    "<nldd-page>",
    el({ tag: "nldd-spacer", attrs: { slot: "header", size: 24, "sm-size": "12" } }),
    el({ tag: "nldd-skip-link", attrs: { slot: "header", text: "Direct naar de inhoud", href: "#inhoud" }, children: el({ tag: "nldd-top-navigation-bar", attrs: { "no-logo": true, "website-title": "loep" } }) }),
    body,
    "</nldd-page>",
    "</nldd-shell>",
    embed ? `<script>${script}</script>` : `<script src="${attr(pathToFileURL(join(dist, "nldd.min.js")).href)}"></script>`,
    `<script>${OWN_SCRIPT}</script>`,
    "</body>",
    "</html>",
    "",
  ].join("\n");
}

/** What the page and the command say about a run without times of its own. */
export const NO_TIMES_NL = "Deze run heeft nog geen tijden per pagina en per stap van een recept.";

const WHY = "het designsysteem heeft geen tijdlijn met banen";
const OWN_CSS = [
  `/* nldd-lint-disable-next-line stylesheet-no-own -- ${WHY} */`,
  ".tl-scroll { overflow-x: auto; border: var(--semantics-dividers-thickness) solid var(--semantics-dividers-color); border-radius: var(--semantics-surfaces-corner-radius); }",
  `/* nldd-lint-disable-next-line stylesheet-no-own -- ${WHY} */`,
  ".tl-scroll:focus-visible { outline: var(--semantics-focus-ring-outline); outline-offset: 2px; }",
  `/* nldd-lint-disable-next-line stylesheet-no-own -- ${WHY} */`,
  ".tl-chart { position: relative; width: calc(100% * var(--tl-zoom, 1)); min-width: 100%; padding-block: 4px; }",
  `/* nldd-lint-disable-next-line stylesheet-no-own -- ${WHY} */`,
  ".tl-axis { position: relative; height: 1.5rem; font-size: 0.75rem; }",
  `/* nldd-lint-disable-next-line stylesheet-no-own -- ${WHY} */`,
  ".tl-tick { position: absolute; top: 0; padding-inline-start: 2px; border-inline-start: 1px solid var(--semantics-dividers-color); white-space: nowrap; }",
  `/* nldd-lint-disable-next-line stylesheet-no-own -- ${WHY} */`,
  ".tl-lane { position: relative; height: 1.5rem; margin-block: 2px; }",
  `/* nldd-lint-disable-next-line stylesheet-no-own -- ${WHY} */`,
  ".tl-bar { position: absolute; top: 0; bottom: 0; min-width: 2px; box-sizing: border-box; overflow: hidden; border-radius: 2px; background: var(--semantics-categories-accent-tinted-background-color); border: 1px solid var(--semantics-categories-accent-tinted-highlight-border-color); color: var(--semantics-categories-accent-tinted-content-color); font-size: 0.75rem; line-height: 1.4rem; white-space: nowrap; text-overflow: ellipsis; padding-inline: 2px; }",
  `/* nldd-lint-disable-next-line stylesheet-no-own -- ${WHY} */`,
  ".tl-bar[data-target] { cursor: pointer; }",
  `/* nldd-lint-disable-next-line stylesheet-no-own -- ${WHY}; een mislukte stap is gestippeld, zodat de kleur niet het enige verschil is */`,
  ".tl-failed { background: var(--semantics-categories-warning-tinted-background-color); border: 2px dotted var(--semantics-categories-warning-tinted-content-color); color: var(--semantics-categories-warning-tinted-content-color); }",
  `/* nldd-lint-disable-next-line stylesheet-no-own -- ${WHY}; een tijdgrens is gestreept, zodat de kleur niet het enige verschil is */`,
  ".tl-limit { background: repeating-linear-gradient(135deg, var(--semantics-categories-critical-filled-background-color) 0 4px, var(--semantics-categories-critical-tinted-background-color) 4px 8px); border: 2px solid var(--semantics-categories-critical-filled-background-color); color: var(--semantics-categories-critical-tinted-content-color); }",
  `/* nldd-lint-disable-next-line stylesheet-no-own -- ${WHY}; de naam op een gestreepte balk staat op een eigen vlak, anders is hij niet te lezen */`,
  ".tl-limit > span { background: var(--semantics-categories-critical-tinted-background-color); padding-inline: 2px; }",
  `/* nldd-lint-disable-next-line stylesheet-no-own -- ${WHY} */`,
  ".tl-zoom-state { font-size: 0.875rem; }",
].join("\n");

/** Zoom per chart, and a click on a bar leads where the link in the table leads. */
const OWN_SCRIPT = `(() => {
  const levels = [1, 2, 4, 8, 16, 32, 64];
  for (const button of document.querySelectorAll("nldd-button[data-zoom]")) {
    button.addEventListener("click", () => {
      const box = document.getElementById(button.dataset.chart);
      const inner = box.querySelector(".tl-chart");
      const now = Number(inner.style.getPropertyValue("--tl-zoom") || 1);
      const index = levels.indexOf(now);
      const next = levels[Math.max(0, Math.min(levels.length - 1, index + (button.dataset.zoom === "in" ? 1 : -1)))];
      const middle = (box.scrollLeft + box.clientWidth / 2) / box.scrollWidth;
      inner.style.setProperty("--tl-zoom", String(next));
      box.scrollLeft = middle * box.scrollWidth - box.clientWidth / 2;
      document.getElementById(button.dataset.chart + "-zoom").textContent = next === 1 ? "Hele tijdlijn" : next + " keer zo breed";
    });
  }
  for (const bar of document.querySelectorAll(".tl-bar[data-target]")) {
    bar.addEventListener("click", () => {
      location.hash = bar.dataset.target;
    });
  }
})();`;
