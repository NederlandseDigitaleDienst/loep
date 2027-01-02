import { pageOfState } from "./extractors.ts";
import type { RunData, Series, SeriesPart } from "./rundata.ts";

/**
 * Carousels and sliding rows with all their parts, as one row per build (WCAG 4.1.2). A judge that looked at such a row
 * picked out one part, often the dots, and left the others: here they stand together, with what each part tells
 * assistive technology, and every row is a candidate of its own (`seriesCandidates`).
 */
export interface SeriesRow {
  foundBy: string;
  page: string;
  where: string;
  places: string[];
  wrappers: string[];
  previous: string[];
  next: string[];
  dots: string[];
  others: string[];
  cards: string[];
  cardCount: number;
  /** What the code could already tell, in words: a hint to look at, no verdict. */
  lookAt: string[];
  evidence: string[];
}

const SHOWN_CARDS = 6;
const SHOWN_DOTS = 6;
/** One of these on a dot says which part is in view. */
const CHOSEN = ["selected", "pressed", "checked"] as const;

const roleOf = (part: SeriesPart): string => (part.ax && !part.ax.ignored ? (part.ax.role ?? "geen rol") : "geen rol");
const nameOf = (part: SeriesPart): string => (part.ax && !part.ax.ignored ? (part.ax.name ?? "").trim() : "");
const hidden = (part: SeriesPart): boolean => !part.ax || part.ax.ignored;
const states = (part: SeriesPart): string[] => [
  ...["selected", "pressed", "checked", "expanded", "disabled"].flatMap((state) => (part.ax?.properties?.[state] === undefined ? [] : [`${state}=${String(part.ax.properties[state])}`])),
  ...(part.current ? [`aria-current=${part.current}`] : []),
];
/** One part as a line: `button "Volgende" [disabled=true]`, and for a wrapper what the code asks for next to what the browser makes of it. */
function line(part: SeriesPart): string {
  const own = part.roleAttr ? ` role="${part.roleAttr}"` : "";
  const described = part.roledescription ? ` aria-roledescription="${part.roledescription}"` : "";
  const now = states(part);
  return `<${part.tag}${own}${described}> ${roleOf(part)} ${nameOf(part) ? `"${nameOf(part).slice(0, 60)}"` : "zonder naam"}${now.length > 0 ? ` [${now.join(", ")}]` : ""}`;
}

/** The dots tell which part is in view: one of them carries a state the others do not. */
const dotsTell = (dots: SeriesPart[]): boolean => new Set(dots.map((dot) => `${CHOSEN.map((state) => String(dot.ax?.properties?.[state] ?? "")).join("|")}|${dot.current ?? ""}`)).size > 1;

const isRegion = (part: SeriesPart): boolean => (part.roleAttr ?? "").trim().toLowerCase().split(/\s+/)[0] === "region";

function lookAt(series: Series): string[] {
  const found: string[] = [];
  const shown = (part: SeriesPart): boolean => !hidden(part);
  if (series.wrappers.some((part) => isRegion(part) && nameOf(part) === "")) found.push('een omhulsel met role="region" zonder naam: de browser geeft die rol dan niet door');
  const buttons = [...series.previous, ...series.next].filter((part) => shown(part) && nameOf(part) === "");
  if (buttons.length > 0) found.push(`${buttons.length} knop(pen) voor vorige of volgende zonder naam`);
  const dots = series.dots.filter((part) => shown(part) && nameOf(part) === "");
  if (dots.length > 0) found.push(`${dots.length} van de ${series.dots.length} stippen zonder naam`);
  const buttonDots = series.dots.filter(shown);
  if (buttonDots.length > 1 && !dotsTell(buttonDots)) found.push("geen stip meldt welk deel in beeld is");
  const inside = series.cards.flatMap((card) => card.inside).filter((part) => shown(part) && nameOf(part) === "");
  if (inside.length > 0) found.push(`${inside.length} bedieningselement(en) in de kaarten zonder naam`);
  return found;
}

/** What makes two series one build: what each part is and whether it has a name, not which name; the words on the cards differ per page. */
function buildOf(series: Series): string {
  const part = (one: SeriesPart): string => `${one.tag}|${one.roleAttr ?? ""}|${roleOf(one)}|${nameOf(one) !== ""}|${one.roledescription ?? ""}`;
  const kinds = (parts: SeriesPart[]): string[] => [...new Set(parts.map(part))].sort();
  return JSON.stringify([series.wrappers.map(part), kinds(series.previous), kinds(series.next), kinds(series.dots), kinds(series.others), kinds(series.cards), kinds(series.cards.flatMap((card) => card.inside)), lookAt(series).map((text) => text.replace(/\d+/g, "#"))]);
}

/** Whether every page of the run was looked at for series: an older sweep was not. */
export const seriesExamined = (run: RunData): boolean => run.pages.every((page) => page.facts.series !== undefined);

/** Every build of a carousel or sliding row on the pages, and in the opened states what the pages did not have. */
export function seriesRows(run: RunData): SeriesRow[] {
  const rows = new Map<string, SeriesRow>();
  const add = (series: Series, page: string, label: string, evidence: string[]): void => {
    const key = buildOf(series);
    const place = `${label}: ${series.path.join(" >>> ")}`;
    const known = rows.get(key);
    if (known) {
      if (!known.places.includes(place)) known.places.push(place);
      return;
    }
    rows.set(key, {
      foundBy: series.foundBy,
      page,
      where: series.path.join(" >>> "),
      places: [place],
      wrappers: series.wrappers.map(line),
      previous: series.previous.map(line),
      next: series.next.map(line),
      dots: [...series.dots.slice(0, SHOWN_DOTS).map(line), ...(series.dotCount > SHOWN_DOTS ? [`en nog ${series.dotCount - SHOWN_DOTS}`] : [])],
      others: series.others.map(line),
      cards: [...series.cards.slice(0, SHOWN_CARDS).map((card) => `${card.inView ? "in beeld" : "buiten beeld"}: ${line(card)}, erin: ${card.inside.length === 0 ? "niets te bedienen" : card.inside.map(line).join("; ")}`), ...(series.cardCount > SHOWN_CARDS ? [`en nog ${series.cardCount - SHOWN_CARDS}`] : [])],
      cardCount: series.cardCount,
      lookAt: lookAt(series),
      evidence,
    });
  };
  for (const page of run.pages) for (const series of page.facts?.series ?? []) add(series, page.label, page.label, []);
  for (const state of run.siteStates?.states ?? []) {
    const label = state.reached ? pageOfState(run, state)?.label : undefined;
    if (!label) continue;
    for (const series of run.stateEvidence?.[state.id]?.facts?.series ?? []) add(series, label, `${label} in toestand ${state.id}`, state.files["screenshot"] ? [state.files["screenshot"]] : []);
  }
  return [...rows.values()];
}
