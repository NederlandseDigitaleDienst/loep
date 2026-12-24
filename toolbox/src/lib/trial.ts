/**
 * What a change did, from two measurements of the same pages: without it and with it. No language model and no
 * verdict: it says whether the change was there, what a rule or a measurement fails now that it did not before, and
 * what a visitor or assistive technology no longer gets. A defect also leaves the measurements when someone hides the
 * element that has it, so a loss always asks for a look, also when the finding itself is gone.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { editsNotMade, type Change } from "./change.ts";

type Entry = Record<string, any>;
const list = (value: unknown): Entry[] => (Array.isArray(value) ? (value as Entry[]) : []);
const readJsonOrNull = (path: string): any => {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
};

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
}

/** A failure that was counted, by what makes it the same failure on both sides. An element moves when something is put before it, so its place is not part of that. */
type Failures = Map<string, { count: number; textNl: string }>;

function add(failures: Failures, key: string, textNl: string, count = 1): void {
  const known = failures.get(key);
  if (known) known.count += count;
  else failures.set(key, { count, textNl });
}

/** What fails on a page, per measurement that was made there: a measurement that is not there says nothing about what it would have found. */
function failuresOf(run: string, slug: string, url: string): Map<string, Failures> {
  const dir = join(run, "pages", slug);
  const measured = new Map<string, Failures>();
  const measurement = (nameNl: string): Failures => {
    const known = measured.get(nameNl) ?? new Map();
    measured.set(nameNl, known);
    return known;
  };
  for (const [scheme, nameNl] of [["light", "licht"], ["dark", "donker"]] as const) {
    const engines = readJsonOrNull(join(dir, `engines-${scheme}.json`));
    if (!engines) continue;
    const failures = measurement(`regels, ${nameNl}`);
    for (const result of list(engines.results)) {
      if (result.outcome !== "failed") continue;
      const criteria = (result.criteria ?? []).join(", ");
      add(failures, `${result.engine}:${result.rule}`, `${result.engine}, regel ${result.rule}${criteria ? ` (${criteria})` : ""}, ${nameNl}`, result.nodeCount ?? list(result.nodes).length);
    }
  }
  for (const page of list(readJsonOrNull(join(run, "contrast.json"))).filter((entry) => entry.url === url)) {
    const window = `${page.viewport?.width ?? page.width ?? ""} ${page.scheme ?? ""}`.trim();
    const failures = measurement(`contrast (${window})`);
    const failed = list(page.measurements).filter((entry) => entry.outcome === "failed").length;
    if (failed > 0) add(failures, "contrast", `te weinig contrast (${window})`, failed);
  }
  for (const [file, textNl, fails] of PROBES) {
    const probe = readJsonOrNull(join(dir, "probes", `${file}.json`));
    if (!probe) continue;
    const failures = measurement(file);
    if (fails(probe)) add(failures, file, textNl);
  }
  return measured;
}

const PROBES: [file: string, textNl: string, fails: (probe: Entry) => boolean][] = [
  ["tabwalk", "de Tab-toets komt niet meer weg (standaardvenster)", (probe) => probe.outcome === "trapped"],
  ["tabwalk-narrow", "de Tab-toets komt niet meer weg (smal venster)", (probe) => probe.outcome === "trapped"],
  ["reflow", "horizontaal schuiven op 320 pixels breed", (probe) => probe.horizontalScroll === true],
  ["zoom200", "horizontaal schuiven bij 200% vergroten", (probe) => probe.horizontalScroll === true],
];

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

function lossesOf(before: string, after: string, slug: string, facts: { before: Entry; after: Entry }): string[] {
  const losses: string[] = [];
  for (const [by, whomNl] of [["assistive", "voor hulpsoftware"], ["visitor", "die een bezoeker ziet"]] as const) {
    const [old, now] = [partsOf(facts.before, by), partsOf(facts.after, by)];
    for (const [kind, names] of old) {
      const left = now.get(kind) ?? [];
      if (left.length >= names.length) continue;
      const gone = missingNames(names, left).filter(Boolean);
      losses.push(`${KINDS_NL[kind]} ${whomNl}: van ${names.length} naar ${left.length}${gone.length > 0 ? `, weg of hernoemd: ${shown(gone)}` : ""}`);
    }
  }
  const media = (entry: Entry): number => list(entry.media?.elements).length;
  if (media(facts.after) < media(facts.before)) losses.push(`video en geluid: van ${media(facts.before)} naar ${media(facts.after)}`);
  const text = (run: string): string => {
    const path = join(run, "pages", slug, "text.txt");
    return existsSync(path) ? readFileSync(path, "utf8") : "";
  };
  const lines = lostText(text(before), text(after));
  if (lines.length > 0) losses.push(`tekst die niet meer te zien is: ${shown(lines)}`);
  const stops = (run: string): number | null => {
    const walk = readJsonOrNull(join(run, "pages", slug, "probes", "tabwalk.json"));
    return Array.isArray(walk?.stops) ? walk.stops.length : null;
  };
  const [was, is] = [stops(before), stops(after)];
  if (was !== null && is !== null && is < was) losses.push(`plekken die de Tab-toets bereikt: van ${was} naar ${is}`);
  return losses;
}

/** Hold two runs with the same sample against each other: `before` without the change, `after` with it. */
export function compareTrial(before: string, after: string, change: Change): TrialComparison {
  const comparison: Omit<TrialComparison, "outcome"> = { notMade: editsNotMade(after, change), notMeasured: [], worse: [], lost: [], better: [] };
  for (const { slug, url } of list(readJsonOrNull(join(after, "sample.json"))?.items) as { slug: string; url: string }[]) {
    const facts = { before: readJsonOrNull(join(before, "pages", slug, "facts.json")), after: readJsonOrNull(join(after, "pages", slug, "facts.json")) } as { before: Entry | null; after: Entry | null };
    const failed = [facts.before ? facts.before.collectError : "geen meting zonder de wijziging", facts.after ? facts.after.collectError : "geen meting met de wijziging"].filter(Boolean);
    if (failed.length > 0) {
      comparison.notMeasured.push({ where: url, textNl: failed.join("; ") });
      continue;
    }
    const [without, withChange] = [failuresOf(before, slug, url), failuresOf(after, slug, url)];
    for (const [nameNl, old] of without) {
      const now = withChange.get(nameNl);
      if (!now) {
        // Contrast is a step of its own, that a trial can leave out.
        if (!nameNl.startsWith("contrast") || existsSync(join(after, "contrast.json"))) comparison.notMeasured.push({ where: url, textNl: `${nameNl} is met de wijziging niet gemeten` });
        continue;
      }
      for (const key of new Set([...old.keys(), ...now.keys()])) {
        const [was, is] = [old.get(key)?.count ?? 0, now.get(key)?.count ?? 0];
        if (was !== is) (is > was ? comparison.worse : comparison.better).push({ where: url, textNl: `${(now.get(key) ?? old.get(key))!.textNl}: van ${was} naar ${is}` });
      }
    }
    comparison.lost.push(...lossesOf(before, after, slug, { before: facts.before!, after: facts.after! }).map((textNl) => ({ where: url, textNl })));
  }
  const reached = (run: string): Map<string, Entry> => new Map(list(readJsonOrNull(join(run, "site-states.json"))?.states).map((state) => [String(state.id), state]));
  const now = reached(after);
  for (const [id, state] of reached(before)) if (state.reached && now.get(id)?.reached === false) comparison.lost.push({ where: id, textNl: `deze toestand gaat niet meer open: ${now.get(id)!.reasonNl ?? "zonder reden"}` });
  const outcome: TrialOutcome = comparison.notMade.length > 0 ? "niet toegepast" : comparison.notMeasured.length > 0 ? "niet gemeten" : comparison.worse.length > 0 ? "nieuw gebrek" : comparison.lost.length > 0 ? "iets verdwenen" : "geen schade gezien";
  return { outcome, ...comparison };
}

const MEANING_NL: Record<TrialOutcome, string> = {
  "niet toegepast": "De wijziging paste niet op wat de site stuurt, dus deze proef zegt niets.",
  "niet gemeten": "Niet elke pagina is gemeten, dus deze proef zegt niets over het geheel.",
  "nieuw gebrek": "Met de wijziging keurt een meting iets af wat zonder de wijziging goed ging.",
  "iets verdwenen": "Met de wijziging verdwijnt iets voor bezoekers of voor hulpsoftware. Dat kan de bedoeling zijn; iemand moet ernaar kijken.",
  "geen schade gezien": "De metingen vinden geen nieuw gebrek en niets wat verdween.",
};

const code = (text: string): string => {
  const fence = "`".repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((match) => match[0].length + 1)));
  return `${fence}\n${text}\n${fence}`;
};

/** The trial as text for the owner of the site or its supplier: the change itself, and what was measured with it. */
export function trialMarkdown(change: Change, comparison: TrialComparison): string {
  const part = (titleNl: string, lines: string[]): string[] => (lines.length === 0 ? [] : [`## ${titleNl}`, "", ...lines.map((line) => `- ${line}`), ""]);
  const at = (lines: TrialLine[]): string[] => lines.map((line) => `${line.where}: ${line.textNl}`);
  return `${[
    `# Voorstel: ${change.titleNl}`,
    "",
    "loep heeft deze wijziging uitgeprobeerd in zijn eigen browser. De site zelf is niet veranderd.",
    "",
    `**Uitkomst: ${comparison.outcome}.** ${MEANING_NL[comparison.outcome]}`,
    "",
    "Of het gebrek zelf weg is, zegt deze vergelijking niet. Dat vraagt een nameting van de bevinding, en na het doorvoeren een nieuwe meting op de site.",
    "",
    ...part("Niet toegepast", comparison.notMade),
    ...part("Niet gemeten", at(comparison.notMeasured)),
    ...part("Slechter met de wijziging", at(comparison.worse)),
    ...part("Verdwenen met de wijziging", at(comparison.lost)),
    ...part("Beter met de wijziging", at(comparison.better)),
    "## De wijziging",
    "",
    ...change.edits.flatMap((edit) => [`In ${edit.url}`, "", "Nu:", "", code(edit.find), "", "Wordt:", "", code(edit.replace === "" ? "(niets)" : edit.replace), ""]),
  ].join("\n")}`;
}
