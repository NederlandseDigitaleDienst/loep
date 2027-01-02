/**
 * What a change did, from two measurements of the same pages: without it and with it. No language model and no
 * verdict: it says whether the change was there, what a rule or a measurement fails now that it did not before, and
 * what a visitor or assistive technology no longer gets. A defect also leaves the measurements when someone hides the
 * element that has it, so a loss always asks for a look, also when the finding itself is gone.
 */
import { markdownLine, type JudgedOutcome, type Judgement } from "./judgement.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { editsNotMade, type Change } from "./change.ts";
import { enginesWithoutResult } from "./engines.ts";
import { CRITERIA } from "./wcag.ts";

type Entry = Record<string, any>;
const list = (value: unknown): Entry[] => (Array.isArray(value) ? (value as Entry[]) : []);
const readJsonOrNull = (path: string): any => {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
};

/** How a line begins that says loep could tell less about contrast than before. */
export const UNTOLD_CONTRAST_NL = "contrast dat te bepalen was";
/** In a line about a rule that no level A or AA criterion rests on. */
export const NO_REQUIREMENT_NL = "geen eis van niveau A of AA";

export interface TrialLine {
  /** The page or state it is about. */
  where: string;
  textNl: string;
}

export const TRIAL_OUTCOMES = ["niet toegepast", "niet gemeten", "nieuw gebrek", "iets verdwenen", "geen schade gezien"] as const;
export type TrialOutcome = (typeof TRIAL_OUTCOMES)[number];

export interface TrialComparison {
  outcome: TrialOutcome;
  notMade: string[];
  notMeasured: TrialLine[];
  /** A rule or measurement that fails more often with the change. */
  worse: TrialLine[];
  /** What was there for a visitor or for assistive technology, and is not with the change. */
  lost: TrialLine[];
  /** A rule or measurement that fails less often with the change. */
  better: TrialLine[];
  /** States of these pages that no measurement opened, such as the second step of a form: what the change does there, is unknown. */
  unseen: TrialLine[];
  /** As many as before, but not the same ones: another element fails a rule, or a part has another name. Says nothing by itself. */
  changed: TrialLine[];
}

/** A failure that was counted, by what makes it the same failure on both sides. An element moves when something is put before it, so its place is not part of that. */
type Failures = Map<string, { count: number; textNl: string; places: string[]; reasons: string[]; asked: boolean }>;

function add(failures: Failures, key: string, textNl: string, count = 1, places: string[] = [], reasons: string[] = [], asked = true): void {
  const known = failures.get(key);
  if (known) {
    known.count += count;
    known.places.push(...places);
    known.reasons.push(...reasons);
  } else failures.set(key, { count, textNl, places, reasons, asked });
}

/** One picture of the site that was measured: a page, or a state that was opened on one. */
interface View {
  engines: [file: string, nameNl: string][];
  probes: string;
  /** Contrast as it was counted, per window. */
  contrast: { nameNl: string; failed: number; cantTell: number; reasons: string[]; covered: string[] }[];
}

/** Which text failed on contrast, without its place, and which lies behind the window that is open in a state: that is not counted there. */
function contrastReasons(measurements: unknown): { reasons: string[]; covered: string[] } {
  const failed = list(measurements).filter((entry) => entry.outcome === "failed");
  const named = (entries: Entry[]): string[] => entries.map((entry) => `${entry.text} ${entry.foreground} op ${entry.background}`);
  return { reasons: named(failed.filter((entry) => !entry.behindOverlay)), covered: named(failed.filter((entry) => entry.behindOverlay)) };
}
const contrastNl = (nameNl: string): string => `contrast${nameNl ? ` (${nameNl})` : ""}`;

const pageView = (run: string, slug: string, url: string): View => ({
  engines: [["light", "licht"], ["dark", "donker"]].map(([scheme, nameNl]) => [join(run, "pages", slug, `engines-${scheme}.json`), nameNl!]),
  probes: join(run, "pages", slug, "probes"),
  contrast: list(readJsonOrNull(join(run, "contrast.json"))).filter((entry) => entry.url === url).map((entry) => {
    const count = (outcome: string): number => list(entry.measurements).filter((measurement) => measurement.outcome === outcome).length;
    return { nameNl: `${entry.width ?? ""} ${entry.scheme ?? ""}`.trim(), failed: count("failed"), cantTell: count("cantTell"), ...contrastReasons(entry.measurements) };
  }),
});

const stateView = (run: string, state: Entry): View => ({
  engines: [[join(run, String(state.dir), "engines.json"), "in deze toestand"]],
  probes: join(run, String(state.dir)),
  contrast: ([["", state.contrast, "contrast.json"], ["dark", state.contrastDark, "contrast-dark.json"]] as const).flatMap(([nameNl, counted, file]) => (counted ? [{ nameNl, failed: counted.failed ?? 0, cantTell: counted.cantTell ?? 0, ...contrastReasons(readJsonOrNull(join(run, String(state.dir), file))?.measurements) }] : [])),
});

/** Content past the edge: to scroll to, or cut off by a page that holds still. A repair that only hides the overflow solves nothing. */
const pastTheEdge = (probe: Entry): boolean => probe.horizontalScroll === true || Array.isArray(probe.cutOffPastEdge);

const PROBES: [file: string, textNl: string, fails: (probe: Entry) => boolean][] = [
  ["tabwalk", "de Tab-toets komt niet meer weg (standaardvenster)", (probe) => probe.outcome === "trapped"],
  ["tabwalk-narrow", "de Tab-toets komt niet meer weg (smal venster)", (probe) => probe.outcome === "trapped"],
  ["reflow", "inhoud voorbij de rand van het venster op 320 pixels breed", pastTheEdge],
  ["zoom200", "inhoud voorbij de rand van het venster bij 200% vergroten", pastTheEdge],
];

/**
 * What fails, per measurement that gave a result. A measurement that is not in the answer was not made, or its engine
 * broke off: that is no measurement without failures.
 */
function failuresOf(view: View): Map<string, Failures> {
  const measured = new Map<string, Failures>();
  for (const [file, nameNl] of view.engines) {
    const run = readJsonOrNull(file);
    if (!run) continue;
    const broken = new Set(enginesWithoutResult(run).map((entry) => entry.engine));
    for (const engine of ENGINES) if (!broken.has(engine)) measured.set(`${engine}, ${nameNl}`, new Map());
    for (const result of list(run.results)) {
      const failures = measured.get(`${result.engine}, ${nameNl}`);
      if (!failures || result.outcome !== "failed") continue;
      const criteria = (result.criteria ?? []).join(", ");
      add(failures, result.rule, `${result.engine}, regel ${result.rule}${criteria ? ` (${criteria})` : ""}, ${nameNl}`, result.nodeCount ?? list(result.nodes).length, list(result.nodes).map((node) => String(node.target)), list(result.nodes).map(reasonOf), (result.criteria ?? []).some((id: string) => ASKED.has(id)));
    }
  }
  for (const { nameNl, failed, reasons } of view.contrast) {
    const failures: Failures = new Map();
    if (failed > 0) add(failures, "contrast", `te weinig contrast${nameNl ? ` (${nameNl})` : ""}`, failed, [], [...reasons]);
    measured.set(contrastNl(nameNl), failures);
  }
  for (const [file, textNl, fails] of PROBES) {
    const probe = readJsonOrNull(join(view.probes, `${file}.json`));
    if (!probe) continue;
    const failures: Failures = new Map();
    if (fails(probe)) add(failures, file, textNl);
    measured.set(file, failures);
  }
  return measured;
}

/** The criteria an evaluation is about, level A and AA. A rule for something else, such as the larger targets of AAA or an advice, is no defect here. */
const ASKED = new Set(CRITERIA.map((criterion) => criterion.id));
const ENGINES = ["axe-core", "alfa"];
/** What `collect` measures on every page. A page without one of these is not measured, also when it was missing on both sides. */
const ON_EVERY_PAGE = [...ENGINES.flatMap((engine) => [`${engine}, licht`, `${engine}, donker`]), ...PROBES.map(([file]) => file)];
const CONTRAST_ON_EVERY_PAGE = ["light", "dark", "320 light", "320 dark"].map((nameNl) => `contrast (${nameNl})`);

const OPERABLE = new Set(["button", "checkbox", "combobox", "link", "listbox", "menuitem", "menuitemcheckbox", "menuitemradio", "option", "radio", "searchbox", "slider", "spinbutton", "switch", "tab", "textbox"]);
const KINDS_NL: Record<string, string> = { operable: "bedieningselementen", image: "afbeeldingen", heading: "koppen", landmark: "gebieden", iframe: "ingesloten vensters", table: "tabellen" };

/**
 * The parts of each kind, by name: those that reach assistive technology, or those a visitor sees. Both count, because
 * a part can go for one and stay for the other, and an image without a name is there for a visitor all the same.
 */
function partsOf(facts: Entry, by: "assistive" | "visitor"): Map<string, string[]> {
  const parts = new Map<string, string[]>();
  const put = (kind: string, entry: Entry): void => {
    if (by === "assistive" ? entry.ariaHidden || !entry.ax || entry.ax.ignored : !entry.visible || !(entry.box?.width > 0 && entry.box?.height > 0)) return;
    parts.set(kind, [...(parts.get(kind) ?? []), String(entry.ax?.name || entry.text || "")]);
  };
  const operable = (entry: Entry): boolean => OPERABLE.has(entry.ax?.role) || (by === "visitor" && ["a", "button", "input", "select", "textarea"].includes(entry.tag));
  // A link is in both lists when it is also a control: once is enough, by its place.
  const operables = new Map([...list(facts.controls), ...list(facts.links)].filter(operable).map((entry) => [JSON.stringify(entry.path), entry]));
  for (const entry of operables.values()) put("operable", entry);
  for (const entry of list(facts.images)) put("image", entry);
  for (const entry of list(facts.iframes)) put("iframe", entry);
  for (const entry of list(facts.tables)) put("table", entry);
  if (by === "visitor") return parts;
  for (const entry of list(facts.headings)) put("heading", entry);
  for (const entry of list(facts.landmarks)) put("landmark", entry);
  return parts;
}

/** The names that are in the first list and not in the second, each as often as it is missing. */
function missingNames(before: string[], after: string[]): string[] {
  const left = [...after];
  return before.filter((name) => {
    const at = left.indexOf(name);
    if (at < 0) return true;
    left.splice(at, 1);
    return false;
  });
}

const words = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * Lines of text a visitor saw and no longer sees. A repair often rewords a line, so a line only counts as gone when
 * less than half of its words stand in the lines that are new.
 */
export function lostText(before: string, after: string): string[] {
  const lines = (text: string): string[] => text.split("\n").map((line) => line.trim()).filter((line) => words(line).length > 0);
  const now = lines(after);
  const fresh = missingNames(now, lines(before)).map(words);
  return missingNames(lines(before), now).filter((line) => {
    const own = words(line);
    return !fresh.some((other) => own.filter((word) => other.includes(word)).length * 2 >= own.length);
  });
}

const shown = (entries: string[]): string => `${entries.slice(0, 3).map((entry) => `"${entry.length > 60 ? `${entry.slice(0, 57)}...` : entry}"`).join(", ")}${entries.length > 3 ? ` en nog ${entries.length - 3}` : ""}`;

/** What is missing against every one of the earlier lists. What one of them did not have either comes and goes by itself. */
const missingFromAll = (befores: string[][], after: string[], missing = missingNames): string[] => {
  const [first = [], ...others] = befores.map((before) => missing(before, after));
  return first.filter((entry) => others.every((other) => other.includes(entry)));
};

interface Seen {
  facts: Entry;
  /** Whether a dialog is open, by its role. */
  dialog: boolean;
  text: string;
  /** Lines that came and went before the change too, on a page that changes by itself, and that a visitor still sees at another moment. */
  otherText: Set<string>;
  /** Places Tab reached; null when that was not measured. */
  stops: number | null;
}

/** The text of a file; empty when there is none. A page without text has no file, and what was on it before is then lost. */
const textOf = (path: string): string => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
};

const seenIn = (dir: string, probes: string, otherText = new Set<string>()): Seen => {
  const walk = readJsonOrNull(join(probes, "tabwalk.json"));
  const text = textOf(join(dir, "text.txt"));
  return { facts: readJsonOrNull(join(dir, "facts.json")) ?? {}, dialog: /^\s*- (?:alert)?dialog\b/m.test(textOf(join(dir, "aria.yaml"))), text, otherText, stops: Array.isArray(walk?.stops) ? walk.stops.length : null };
};

/** `page` is what the page itself shows with the change, when `after` is a state on it. */
function compareSeen(befores: Seen[], after: Seen, where: string, comparison: Omit<TrialComparison, "outcome">, page?: Seen): void {
  const lost = (textNl: string): void => void comparison.lost.push({ where, textNl });
  // Only a window that is new as a dialog: one that was a dialog already kept the rest out of reach before the change too.
  const opened = page !== undefined && after.dialog && !befores.some((before) => before.dialog);
  for (const [by, whomNl] of [["assistive", "voor hulpsoftware"], ["visitor", "die een bezoeker ziet"]] as const) {
    const now = partsOf(after.facts, by);
    const old = befores.map((before) => partsOf(before.facts, by));
    const onPage = opened && by === "assistive" ? partsOf(page!.facts, by) : null;
    for (const [kind, nameNl] of Object.entries(KINDS_NL)) {
      const names = old.map((parts) => parts.get(kind) ?? []);
      const left = now.get(kind) ?? [];
      const was = Math.min(...names.map((entries) => entries.length));
      const gone = missingFromAll(names, left).filter(Boolean);
      const missing = was - left.length;
      // An icon that became a button with the same name is still there. The other way round it is a loss, and so is a heading that became a button.
      const moved = kind !== "image" ? [] : gone.filter((name) => now.get("operable")?.includes(name) && !old.some((parts) => parts.get("operable")?.includes(name)));
      const others = gone.filter((name) => !moved.includes(name));
      // A window that keeps a visitor inside takes what is behind it from assistive technology until it closes. That holds for what the page itself still has, by name and in number.
      const behind = onPage?.get(kind) ?? [];
      const isBehind = missing > 0 && missingNames(gone, behind).length === 0 && behind.filter((name) => name === "").length >= missing - gone.length;
      if (missing > 0 && moved.length === missing && others.length === 0) comparison.changed.push({ where, textNl: `${nameNl} ${whomNl}, nu een bedieningselement: ${shown(moved)}` });
      else if (isBehind) comparison.changed.push({ where, textNl: `${nameNl} ${whomNl}, achter het geopende venster: van ${was} naar ${left.length}` });
      else if (left.length < was) lost(`${nameNl} ${whomNl}: van ${was} naar ${left.length}${gone.length > 0 ? `, weg of hernoemd: ${shown(gone)}` : ""}`);
      else if (gone.length > 0) comparison.changed.push({ where, textNl: `${nameNl} ${whomNl} met een andere naam; de oude: ${shown(gone)}` });
    }
  }
  const media = (seen: Seen): number => list(seen.facts.media?.elements).length;
  const played = Math.min(...befores.map(media));
  if (media(after) < played) lost(`video en geluid: van ${played} naar ${media(after)}`);
  const lines = missingFromAll(befores.map((before) => before.text.split("\n")), [], (before) => lostText(before.join("\n"), after.text));
  // A block that changes its message shows this line at another moment. That is no loss, and it is named.
  // A line that stands there twice, once in that block, is not in what the timer changed. It goes with the lines next to it, as long as the page still shows it.
  const inBlock = (line: string): boolean => linesOf(after.text).includes(line) && befores.every((before) => linesOf(before.text).some((other, at, all) => other === line && [all[at - 1], all[at + 1]].some((next) => next !== undefined && lines.includes(next) && after.otherText.has(next))));
  const later = lines.filter((line) => after.otherText.has(line) || inBlock(line));
  if (later.length > 0) comparison.changed.push({ where, textNl: `tekst die op een ander moment te zien is: ${shown(later)}` });
  const gone = lines.filter((line) => !later.includes(line));
  if (gone.length > 0) lost(`tekst die niet meer te zien is: ${shown(gone)}`);
  const stops = befores.map((before) => before.stops).filter((count) => count !== null);
  if (after.stops !== null && stops.length > 0 && after.stops < Math.min(...stops)) (opened ? (textNl: string) => void comparison.changed.push({ where, textNl: `${textNl}, in het geopende venster` }) : lost)(`plekken die de Tab-toets bereikt: van ${Math.min(...stops)} naar ${after.stops}`);
}

const windowOf = (state: Entry): string => /--width (\d+)/.exec(String(state.openWith))?.[1] ?? "";
const linesOf = (text: string): string[] => text.split("\n").map((line) => line.trim()).filter(Boolean);

/** The lines a page showed in each measurement, by the state and its window, and what its timers put there and took away. */
function linesOver(run: string, url: string): { moments: Map<string, { width: string; lines: string[] }>; timed: string[] } {
  const slug = sampleOf(run).find((item) => item.url === url)?.slug;
  if (slug === undefined) return { moments: new Map(), timed: [] };
  const states = list(readJsonOrNull(join(run, "site-states.json"))?.states).filter((state) => state.reached && state.url === url);
  const read = (dir: string): string[] => linesOf(textOf(join(run, dir, "text.txt")));
  const timers = list(readJsonOrNull(join(run, "pages", slug, "probes", "timelimits.json"))?.timers);
  return {
    moments: new Map([["", { width: "", lines: read(join("pages", slug)) }], ...states.map((state) => [String(state.id), { width: windowOf(state), lines: read(String(state.dir)) }] as const)]),
    timed: timers.flatMap((timer) => [timer.shownText, timer.removedText].flatMap((lines) => (Array.isArray(lines) ? lines.map(String) : []))),
  };
}

/** `collect` cuts a text a timer showed at this length. */
const TIMED_TEXT = 120;

/**
 * Lines that a timer already put on the page or took away without the change, or that differed between two
 * measurements of the same state, and that a visitor still sees at another moment in this window. A line that only
 * differs from one window or state to the next is not among them: that is how the page is, not something that passes.
 */
function comesAndGoes(runs: readonly string[], after: string, url: string, width: string): Set<string> {
  const before = runs.map((run) => linesOver(run, url));
  const now = linesOver(after, url);
  const isTimed = (line: string, timed: string[]): boolean => timed.some((text) => text === line || (text.length >= TIMED_TEXT - 3 && line.startsWith(text.replace(/(?:…|\.\.\.)$/, ""))));
  const passing = (line: string): boolean =>
    before.some(({ timed }) => isTimed(line, timed)) ||
    [...(before[0]?.moments ?? [])].some(([id, { lines }]) => before.some(({ moments }) => moments.has(id) && moments.get(id)!.lines.includes(line) !== lines.includes(line)));
  const still = [...now.moments.values()].filter((moment) => moment.width === width).flatMap((moment) => moment.lines);
  const shownNow = new Set([...still, ...before.flatMap(({ moments }) => [...moments.values()].flatMap(({ lines }) => lines.filter((line) => isTimed(line, now.timed))))]);
  return new Set([...shownNow].filter(passing));
}

/** Which element fails a rule and why. A place can be a path of positions, where another element can come to stand; the reason tells them apart, as far as the engine gives one. */
const reasonOf = (node: Entry): string => `${node.target} ${node.message ?? ""}`;
const failingPlaces = (view: View): Set<string> => new Set([...failuresOf(view).values()].flatMap((failures) => [...failures].flatMap(([key, failure]) => failure.reasons.map((reason) => `${key} ${reason}`))));

/** Whether what is new in a state against one measurement without the change stood on the page itself, or, for contrast, lay behind the window there. */
function wasThere(failure: { count: number; reasons: string[] }, before: string[], key: string, known: Set<string>, covered: string[]): boolean {
  const fresh = missingNames(failure.reasons, before);
  if (failure.reasons.length !== failure.count) return false;
  return key === "contrast" ? missingNames(fresh, covered).length === 0 : fresh.every((reason) => known.has(`${key} ${reason}`));
}

/** What fails now against each of the measurements without the change; a count that one of them had too is no change. */
function compareFailures(befores: View[], after: View, where: string, expected: string[], comparison: Omit<TrialComparison, "outcome">, known = new Set<string>()): void {
  const old = befores.map(failuresOf);
  const now = failuresOf(after);
  for (const nameNl of new Set([...expected, ...old.flatMap((measured) => [...measured.keys()]), ...now.keys()])) {
    const [was, is] = [old.map((measured) => measured.get(nameNl)), now.get(nameNl)];
    if (!is || was.some((failures) => !failures)) {
      comparison.notMeasured.push({ where, textNl: `${nameNl}: geen uitkomst ${is ? "zonder" : "met"} de wijziging` });
      continue;
    }
    for (const key of new Set([...was.flatMap((failures) => [...failures!.keys()]), ...is.keys()])) {
      const counts = was.map((failures) => failures!.get(key)?.count ?? 0);
      const failure = is.get(key) ?? was.find((failures) => failures!.has(key))!.get(key)!;
      const count = is.get(key)?.count ?? 0;
      if (!failure.asked) {
        if (count > Math.max(...counts) || count < Math.min(...counts)) comparison.changed.push({ where, textNl: `${failure.textNl}, ${NO_REQUIREMENT_NL}: van ${counts[0]} naar ${count}` });
      } else if (count > Math.max(...counts) && was.every((failures, position) => wasThere(is.get(key)!, failures!.get(key)?.reasons ?? [], key, known, befores[position]!.contrast.find((entry) => contrastNl(entry.nameNl) === nameNl)?.covered ?? []))) {
        comparison.changed.push({ where, textNl: `${failure.textNl}: van ${Math.max(...counts)} naar ${count}, en die stonden zonder de wijziging al op de pagina` });
      } else if (count > Math.max(...counts)) comparison.worse.push({ where, textNl: `${failure.textNl}: van ${Math.max(...counts)} naar ${count}` });
      else if (count < Math.min(...counts)) comparison.better.push({ where, textNl: `${failure.textNl}: van ${Math.min(...counts)} naar ${count}` });
      else if (count > 0) {
        const fresh = missingFromAll([failure.places], was.flatMap((failures) => failures!.get(key)?.places ?? []));
        if (fresh.length > 0) comparison.changed.push({ where, textNl: `${failure.textNl}: even vaak, op een andere plek: ${shown(fresh)}` });
      }
    }
  }
  // Text whose contrast can no longer be measured leaves the failures without a better contrast.
  for (const { nameNl, cantTell } of after.contrast) {
    const counts = befores.map((before) => before.contrast.find((entry) => entry.nameNl === nameNl)?.cantTell).filter((count) => count !== undefined);
    if (counts.length > 0 && cantTell > Math.max(...counts)) comparison.lost.push({ where, textNl: `${UNTOLD_CONTRAST_NL}${nameNl ? ` (${nameNl})` : ""}: niet te bepalen van ${Math.max(...counts)} naar ${cantTell}` });
  }
}

/** Styles and scripts that did not arrive with the change, and did without it: the page was then another page. */
function compareLoaded(befores: Entry[], after: Entry, where: string, comparison: Omit<TrialComparison, "outcome">): void {
  const missed = (entry: Entry): string[] => list(entry.notLoaded).map((file) => String(file.url));
  const own = missed(after).filter((url) => !befores.every((before) => missed(before).includes(url)));
  if (own.length > 0) comparison.notMeasured.push({ where, textNl: `niet geladen met de wijziging: ${shown(own)}` });
  const others = befores.flatMap(missed).filter((url) => !missed(after).includes(url));
  if (others.length > 0) comparison.notMeasured.push({ where, textNl: `niet geladen zonder de wijziging: ${shown([...new Set(others)])}` });
}

type SampleItem = { slug: string; url: string };
const sampleOf = (run: string): SampleItem[] => list(readJsonOrNull(join(run, "sample.json"))?.items) as SampleItem[];

/**
 * Hold runs with the same pages against each other: `without` the change, one or more times, and `after` with it.
 * More than one run without it shows what differs by itself, such as a block that changes its message: only what
 * differs from all of them is called a change.
 */
export function compareTrial(without: string | readonly string[], after: string, change: Change): TrialComparison {
  const runs = typeof without === "string" ? [without] : without;
  const comparison: Omit<TrialComparison, "outcome"> = { notMade: editsNotMade(after, change), notMeasured: [], worse: [], lost: [], better: [], changed: [], unseen: [] };
  const items = sampleOf(after);
  if (items.length === 0) comparison.notMeasured.push({ where: after, textNl: "geen steekproef" });
  const contrast = [...runs, after].some((run) => readJsonOrNull(join(run, "contrast.json")) !== null) && readJsonOrNull(join(after, "contrast.json")) !== null;
  for (const { slug, url } of items) {
    const facts = (run: string): Entry | null => readJsonOrNull(join(run, "pages", slug, "facts.json"));
    const [old, now] = [runs.map(facts), facts(after)];
    const failed = [...old.map((entry) => (entry ? entry.collectError : "geen meting zonder de wijziging")), now ? now.collectError : "geen meting met de wijziging"].filter(Boolean);
    if (failed.length > 0) {
      comparison.notMeasured.push({ where: url, textNl: failed.join("; ") });
      continue;
    }
    compareLoaded(old as Entry[], now!, url, comparison);
    // Contrast is a step of its own; a trial that left it out for every page says nothing about it.
    const view = (run: string): View => ({ ...pageView(run, slug, url), ...(contrast ? {} : { contrast: [] }) });
    compareFailures(runs.map(view), view(after), url, [...ON_EVERY_PAGE, ...(contrast ? CONTRAST_ON_EVERY_PAGE : [])], comparison);
    const dir = (run: string): string => join(run, "pages", slug);
    compareSeen(runs.map((run) => seenIn(dir(run), join(dir(run), "probes"))), seenIn(dir(after), join(dir(after), "probes"), comesAndGoes(runs, after, url, "")), url, comparison);
  }
  compareStates(runs, after, comparison);
  const outcome: TrialOutcome = comparison.notMade.length > 0 ? "niet toegepast" : comparison.notMeasured.length > 0 ? "niet gemeten" : comparison.worse.length > 0 ? "nieuw gebrek" : comparison.lost.length > 0 ? "iets verdwenen" : "geen schade gezien";
  return { outcome, ...comparison };
}

/** The states of the site model that `collect` opens: a menu, a window, the notice about cookies. */
function compareStates(runs: readonly string[], after: string, comparison: Omit<TrialComparison, "outcome">): void {
  const statesOf = (run: string): Map<string, Entry> => new Map(list(readJsonOrNull(join(run, "site-states.json"))?.states).map((state) => [String(state.id), state]));
  const old = runs.map(statesOf);
  const now = statesOf(after);
  if (old.some((states) => states.size > 0) && readJsonOrNull(join(after, "site-states.json")) === null) comparison.notMeasured.push({ where: after, textNl: "de toestanden van het sitemodel zijn met de wijziging niet vastgelegd" });
  for (const [id, state] of now) if (!state.reached && !old.some((states) => states.get(id)?.reached)) comparison.unseen.push({ where: id, textNl: String(state.reasonNl ?? "zonder reden") });
  const pages = new Set(sampleOf(after).map((item) => item.url));
  const samePages = runs.every((run) => sampleOf(run).every((item) => pages.has(item.url)));
  for (const id of new Set(old.flatMap((states) => [...states.keys()]))) {
    const states = old.map((entry) => entry.get(id));
    const state = now.get(id);
    if (!state || states.some((entry) => !entry)) {
      // A run with more pages also has the states of those pages.
      if (samePages) comparison.notMeasured.push({ where: id, textNl: "deze toestand is niet in elke meting vastgelegd" });
      continue;
    }
    const known = states as Entry[];
    const unseen = (textNl: string): void => void comparison.unseen.push({ where: id, textNl });
    if (!known.some((entry) => entry.reached)) continue;
    if (!known.every((entry) => entry.reached)) {
      unseen("zonder de wijziging ging deze toestand niet elke keer open");
      continue;
    }
    if (!state.reached) {
      comparison.lost.push({ where: id, textNl: `deze toestand gaat niet meer open: ${state.reasonNl ?? "zonder reden"}` });
      continue;
    }
    if (known.some((entry) => entry.openWith !== state.openWith)) {
      unseen("deze toestand is met en zonder de wijziging anders geopend");
      continue;
    }
    // The notice about cookies opens on the front page, also when that page is not in the trial.
    if (!pages.has(String(state.url))) {
      unseen(`deze toestand ging open, op een pagina buiten de proef (${state.url}); wat erin staat is niet vergeleken`);
      continue;
    }
    compareLoaded(known, state, id, comparison);
    const slug = sampleOf(after).find((item) => item.url === state.url)?.slug;
    // What already failed on the page in every measurement without the change, and a window that lay over it kept out of sight in this state.
    const onRun = slug === undefined ? [] : runs.map((run) => failingPlaces({ ...pageView(run, slug, String(state.url)), engines: [[join(run, "pages", slug, `engines-${/--scheme dark/.test(String(state.openWith)) ? "dark" : "light"}.json`), ""]] }));
    const already = new Set([...(onRun[0] ?? [])].filter((place) => onRun.every((places) => places.has(place))));
    const onPage = slug === undefined ? undefined : seenIn(join(after, "pages", slug), join(after, "pages", slug, "probes"));
    compareFailures(runs.map((run, position) => stateView(run, known[position]!)), stateView(after, state), id, [], comparison, already);
    compareSeen(runs.map((run, position) => seenIn(join(run, String(known[position]!.dir)), join(run, String(known[position]!.dir)))), seenIn(join(after, String(state.dir)), join(after, String(state.dir)), comesAndGoes(runs, after, String(state.url), windowOf(state))), id, comparison, onPage);
  }
}

const MEANING_NL: Record<TrialOutcome, string> = {
  "niet toegepast": "De wijziging paste niet op wat de site stuurt, dus deze proef zegt niets.",
  "niet gemeten": "Niet elke pagina is gemeten, dus deze proef zegt niets over het geheel.",
  "nieuw gebrek": "Met de wijziging keurt een meting iets af wat zonder de wijziging goed ging.",
  "iets verdwenen": "Met de wijziging verdwijnt iets voor bezoekers of voor hulpsoftware. Dat kan de bedoeling zijn; iemand moet ernaar kijken.",
  "geen schade gezien": "De metingen vinden geen nieuw gebrek en niets wat verdween.",
};

export const code = (text: string): string => {
  const fence = "`".repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((match) => match[0].length + 1)));
  return `${fence}\n${text}\n${fence}`;
};

const JUDGED_NL: Record<JudgedOutcome, string> = {
  opgelost: "De agent zag het gebrek zonder de wijziging wel en met de wijziging niet meer, en zag niets nieuws dat stuk was.",
  "niet opgelost": "De agent zag het gebrek met de wijziging nog steeds, helemaal of voor een deel.",
  "opgelost, met nieuwe schade": "De agent zag het gebrek niet meer, maar met de wijziging werkt iets anders slechter.",
  "gebrek niet teruggezien": "De agent zag het gebrek ook zonder de wijziging niet. Zoek eerst uit of de bevinding klopt; over de wijziging zegt dit niets.",
  "kan niet bepalen": "De agent kon niet nagaan of het gebrek weg is.",
};

/** What neither the measurements nor the agent settled, so a person has to. */
function forPersonNl(comparison: TrialComparison, judgement: Judgement | null): string[] {
  if (comparison.notMade.length > 0) return ["Pas de wijziging aan aan wat de site nu stuurt, en probeer haar opnieuw uit. Deze proef zegt nog niets."];
  const lines: string[] = [];
  if (judgement === null) lines.push("Gebruik de gewijzigde pagina en ga na of het gebrek weg is. Geen agent heeft dat beoordeeld.");
  if (judgement !== null && judgement.outcome !== "opgelost") lines.push("Voer deze oplossing nog niet door: lees eerst waarom de agent haar niet goed vond.");
  if (comparison.worse.length > 0) lines.push(`Ga na of het nieuwe gebrek er echt is; zo ja, pas de oplossing aan.${judgement?.outcome === "opgelost" ? " De meting vond het wel en de agent niet." : ""}`);
  if (comparison.lost.length > 0) lines.push("Bepaal of wat onder Verdwenen staat ook weg mag.");
  if (comparison.changed.length > 0) lines.push("Lees wat anders werd. loep telt het niet als schade, maar kan zich vergissen.");
  if (comparison.unseen.length > 0) lines.push("Open zelf wat onder Niet bekeken staat, en kijk of het daar ook goed gaat.");
  lines.push(...(judgement?.uncheckedNl ?? []).map((line) => `Kon de agent niet nagaan: ${line}`));
  lines.push(
    "Laat iemand die dagelijks hulpsoftware gebruikt het proberen. Een agent is geen bezoeker.",
    "Verstuur de formulieren op de pagina een keer. loep houdt versturen tegen, dus wat de server ermee doet is niet geprobeerd.",
    "Meet na het doorvoeren opnieuw op de site zelf.",
  );
  return lines;
}

/**
 * The trial as text for the owner of the site or its supplier. It keeps apart what was measured, what an agent said and
 * what is left for a person, because those are worth different things.
 */
export function trialMarkdown(change: Change, comparison: TrialComparison, findingNl: string, judgement: Judgement | null): string {
  const part = (titleNl: string, lines: string[]): string[] => (lines.length === 0 ? [] : [`### ${titleNl}`, "", ...lines.map((line) => `- ${line}`), ""]);
  const at = (lines: TrialLine[]): string[] => lines.map((line) => `${line.where}: ${line.textNl}`);
  const person = forPersonNl(comparison, judgement);
  return `${[
    `# Voorstel: ${markdownLine(change.titleNl)}`,
    "",
    "loep heeft deze wijziging uitgeprobeerd in zijn eigen browser. De site zelf is niet veranderd.",
    "",
    `- Gemeten: **${comparison.outcome}**`,
    `- Beoordeeld door een agent: **${judgement?.outcome ?? "nog niet"}**`,
    `- Nog na te gaan door een mens: **${person.length} punten**`,
    "",
    "## Het gebrek",
    "",
    ...findingNl.trim().split("\n").map((line) => `> ${line}`.trimEnd()),
    "",
    "## Wat loep heeft gemeten",
    "",
    `**${comparison.outcome}.** ${MEANING_NL[comparison.outcome]}`,
    "",
    "Dit komt uit metingen, zonder oordeel. Of het gebrek voor een bezoeker weg is, zeggen ze niet.",
    "",
    ...part("Niet toegepast", comparison.notMade),
    ...part("Niet gemeten", at(comparison.notMeasured)),
    ...part("Slechter met de wijziging", at(comparison.worse)),
    ...part("Verdwenen met de wijziging", at(comparison.lost)),
    ...part("Beter met de wijziging", at(comparison.better)),
    ...part("Anders met de wijziging", at(comparison.changed)),
    ...part("Niet bekeken, dus onbekend", at(comparison.unseen)),
    "## Wat een agent heeft beoordeeld",
    "",
    ...(judgement === null
      ? ["Nog niets.", ""]
      : [
          `**${judgement.outcome}.** ${JUDGED_NL[judgement.outcome]}`,
          "",
          `- Zonder de wijziging: ${judgement.withoutNl}`,
          `- Met de wijziging: ${judgement.withNl}`,
          ...judgement.worseNl.map((line) => `- Slechter met de wijziging: ${line}`),
          "",
          ...judgement.earlierNl.map((line) => `Eerder keek ook een agent, zonder geldig oordeel: ${line}\n`),
          `Een agent${judgement.by ? ` (${judgement.by.agent} met ${judgement.by.model})` : ", niet door loep gestart,"} gebruikte de pagina met en zonder de wijziging. In de opdracht stond niet welke van de twee de wijziging had, en ook niet wat loep had gemeten. Dit is het oordeel van een taalmodel, geen meting, en het kan fout zijn.`,
          "",
        ]),
    "## Wat een mens nog moet nagaan",
    "",
    ...person.map((line) => `- ${line}`),
    "",
    "## De wijziging",
    "",
    ...change.edits.flatMap((edit) => [`In ${edit.url}`, "", "Nu:", "", code(edit.find), "", "Wordt:", "", code(edit.replace === "" ? "(niets)" : edit.replace), ""]),
  ].join("\n")}`;
}
