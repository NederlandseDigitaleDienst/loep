import type { MediaElement, MediaReport } from "../instruments/media.ts";
import type { ContentInventory } from "../instruments/overflow.ts";
import type { ControlContrast, GraphicContrast } from "../instruments/contrast.ts";
import type { PartNotLoaded } from "../instruments/notloaded.ts";
import type { PasteField } from "../instruments/paste.ts";
import type { ColourOnlyGroup, ColourOnlyReport } from "../instruments/colouronly.ts";
import { SURE_WORDS } from "../instruments/methods/lang.ts";
import { TEXT_SCALING_NOTE, type TextGrowth, type TextScaling } from "../instruments/textsize.ts";
import { contrastRatio, floorRatio, type Rgb } from "./contrast.ts";
import { requestVerdict } from "./sendrefusals.ts";
import { writesAsDeclared } from "./writes.ts";
import { acceptedGapFor, frameStanding, NOT_OPENED_ON_PAGE_TYPE } from "./sitemodel.ts";
import { enginesWithoutResult, type EngineOutcome } from "./engines.ts";
import { REGULAR_PATH, type ChoiceGroup, type Clickable, type DialogState, type Element, type Facts, type FormErrorState, type PageData, type RunData, type SkipLinkAim, type StructureCandidates, type TabStop, type States } from "./rundata.ts";
import type { SiteStates } from "../commands/modelsweep.ts";
import { isNotMeasured, measuredOr, type NotMeasured } from "./not-measured.ts";
import { documents } from "./document-evidence.ts";
import { listening } from "./listening-evidence.ts";
import { judgeTimer, TIMER_RULE_NL, timerNl, watchNl, type TimeLimitProbe } from "./timelimits.ts";
import { canonicalJson } from "./canonical.ts";
import { MUCH_TEXT, muchRead, whyCandidateNl } from "./statusmessages.ts";
import { atNewPlace, contentKey, contentKeyAt, domName, elementPath, indexOnLoad, mergeOnLoad, newInState, stateWalkValidity, withoutPageStops, type IdentifiableElement, type OnLoadIndex } from "./element-identity.ts";
import type { LanguagesFound } from "../instruments/languages.ts";
import { breaksSequence, type BehindLayer } from "../instruments/order.ts";
import { underFixedLineNl, ZOOM200_MIN_WIDTH, type UnderFixedLine } from "../instruments/overflow.ts";
import { clearsWhenScrolledNl, MINIMUM_TARGET, spacing } from "../instruments/target.ts";
import { coversContent, type Overlay } from "../session/recipe.ts";
import { sameRelativeOrder, type OrderVariant } from "./item-order.ts";
import { seriesExamined, seriesRows } from "./series.ts";
import { knownPlayer } from "./known-players.ts";
import { darkScreenshot, DARK_SAME_AS_LIGHT_NL } from "./dark-screenshot.ts";

/**
 * Extractors turn the raw evidence of a run into compact, deduplicated tables for
 * one question each. They measure and count; they never judge. Every table says
 * how many things were examined, so a "passed" can state its coverage.
 */
export type Extractor = (run: RunData, criterion: string) => unknown;

const EXAMPLES = 4;

interface Group<T> {
  example: T;
  count: number;
  pages: string[];
}

/** Collapse identical items across pages: site chrome is reported once, with the pages it is on. */
function group<T>(run: RunData, select: (page: PageData) => T[], key: (item: T) => string): Group<T>[] {
  const groups = new Map<string, Group<T>>();
  for (const page of run.pages) {
    for (const item of select(page)) {
      const id = key(item);
      const existing = groups.get(id);
      if (existing) {
        existing.count++;
        if (!existing.pages.includes(page.label)) existing.pages.push(page.label);
      } else {
        groups.set(id, { example: item, count: 1, pages: [page.label] });
      }
    }
  }
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, value]) => value);
}

function pagesText(pages: string[], total: number): string {
  if (pages.length === total && total > 3) return `alle ${total}`;
  return pages.length > 8 ? `${pages.slice(0, 8).join(",")} +${pages.length - 8}` : pages.join(",");
}

const where = (element: { path: string[] }): string => element.path.join(" >>> ");
const norm = (text: string | null | undefined): string => (text ?? "").replace(/\s+/g, " ").trim().toLowerCase();
const axName = (element: Element): string => element.ax?.name ?? "";

/**
 * An embedded frame that answered with an error status was not loaded: what was recorded for
 * it is an error page, not the frame's content. Null for a page of the site and for a frame that loaded.
 */
export function frameNotLoaded(page: PageData, run: RunData): string | null {
  if (page.item.kind !== "embedded" || (page.item.status !== null && page.item.status < 400)) return null;
  const own = new Set(run.pages.filter((other) => other.item.kind !== "embedded").map((other) => new URL(other.item.url).hostname));
  const host = new URL(page.item.url).hostname;
  const whose = own.has(host) ? "van de site zelf" : `van een andere aanbieder (${host})`;
  return `Dit ingesloten venster ${whose} gaf bij het laden ${page.item.status === null ? "geen antwoord" : `foutstatus ${page.item.status}`} en is niet geladen. Wat onder dit label is vastgelegd, is een foutpagina en niet de inhoud van het venster. Het venster is daarom niet onderzocht. Noem dat als beperking. Laat dit label buiten beschouwing bij criteria die over de eigen pagina's van de site gaan (zoals taal, titel, koppen en structuur): het is daar geen reden voor 'kan niet bepalen'. Gaat een criterium over de inhoud van het venster zelf (zoals video en geluid), dan blijft die inhoud een open punt.`;
}

const WHY_MISSED_NL = { held: "door loep tegengehouden", lost: "de verbinding brak af of gaf geen antwoord", busy: "de server was te druk om te antwoorden" } as const;

/** Why a part of another party did not load and what it shows because of that, in words. */
export const partNotLoadedNl = (part: PartNotLoaded): string =>
  `${part.requests.slice(0, 3).map((request) => `${request.method} ${request.address} is mislukt (${WHY_MISSED_NL[request.why]})`).join("; ")}${part.requests.length > 3 ? ` (+${part.requests.length - 3})` : ""}. Pas daarna verscheen: ${part.texts.slice(0, 5).map(({ text }) => `"${text.slice(0, 80)}"`).join(", ")}${part.texts.length > 5 ? ` (+${part.texts.length - 5})` : ""}.`;

/** The parts of other parties on a page that did not load and show something because of that. */
const brokenParts = (page: PageData): PartNotLoaded[] => (page.partsNotLoaded && !isNotMeasured(page.partsNotLoaded) ? page.partsNotLoaded.parts.filter((part) => part.texts.length > 0) : []);

const PART_NOT_LOADED_NOTE = "Onderdelen van een andere partij die in deze run niet laadden. De genoemde teksten staan er alleen omdat een verzoek van dat onderdeel hier mislukte: ze ontbraken zolang het verzoek liep en verschenen in twee metingen pas nadat het mislukte. Een bezoeker bij wie het verzoek lukt, ziet ze niet. Keur niets af op deze teksten of op de plek waar ze staan; noem het onderdeel als niet geladen. Wat een onderdeel verder toont, beoordeel je gewoon.";

function partsOnPage(page: PageData): Record<string, unknown> {
  const parts = brokenParts(page);
  const undecided = page.partsNotLoaded && !isNotMeasured(page.partsNotLoaded) ? page.partsNotLoaded.undecided : [];
  return {
    ...(parts.length > 0 ? { partsNotLoaded: { note: PART_NOT_LOADED_NOTE, rows: parts.map((part) => ({ party: part.party, reasonNl: partNotLoadedNl(part), texts: part.texts })) } } : {}),
    ...(undecided.length > 0 ? { partsUndecided: { note: "Van deze andere partijen mislukte in deze run een verzoek, en niet is vastgesteld of er daardoor iets anders op de pagina staat.", rows: undecided } } : {}),
  };
}

/** The party whose part that did not load stands at a place on a page. */
function partyNotLoadedAt(run: RunData, label: string, place: string): string | undefined {
  const page = run.pages.find((entry) => entry.label === label);
  return page ? brokenParts(page).find((part) => part.texts.some((text) => text.where === place))?.party : undefined;
}

/** Whose part that did not load a row is about: on every page where the row occurs, the element holds or is what appeared because a request failed. */
function inPartNotLoaded(run: RunData, labels: string[], place: string): { notLoaded: string } | null {
  const parties = labels.map((label) => partyNotLoadedAt(run, label, place));
  return parties.length > 0 && parties.every((party) => party !== undefined) ? { notLoaded: `onderdeel van ${parties[0]} dat in deze run niet laadde: zie partsNotLoaded in de legenda` } : null;
}

/**
 * The states of a page in a run with a site model: the names of the states of the model that belong
 * to its page type, whose details stand once in `siteStates` and not again for every page (#852),
 * and which measurements of the page are missing. Nothing in a run without a model.
 */
function statesOfPage(page: PageData, run: RunData): Record<string, unknown> {
  const model = run.siteModel;
  const captured = run.siteStates;
  if (!model || !captured) return {};
  const type = model.pageTypes.find((entry) => entry.pages.includes(page.item.url));
  const missing = notMeasured(pageCoverage(page, run));
  return {
    pageType: type?.id ?? null,
    states: captured.states.filter((state) => state.reached && type !== undefined && state.pageTypes.includes(type.id)).map((state) => state.id),
    ...(missing ? { coverage: missing } : {}),
    ...(refusedWrites(page, run).length > 0 ? { refusedWriteRequests: { note: "Deze pagina vroeg zelf om schrijfverzoeken. Die zijn tegengehouden. Inhoud die zo laadt, ontbreekt in het bewijs; een laadscherm kan zijn blijven staan.", requests: refusedWrites(page, run) } } : {}),
  };
}

/** Of a coverage record, only the measurements that are missing; null when everything is there. In a dossier a row of thirty times "true" says nothing (#852). */
export function notMeasured(coverage: Record<string, boolean>): Record<string, false> | null {
  const missing = Object.entries(coverage).filter(([, there]) => !there);
  return missing.length > 0 ? (Object.fromEntries(missing.map(([name]) => [name, false])) as Record<string, false>) : null;
}

/** Where a state inside an embedded window was measured, in words. */
const frameNl = (frame: NonNullable<Captured["frame"]>): string => (frame.measuredInFrame ? `gemeten in het ingesloten venster ${frame.address}, op de pagina waar het staat` : `${frame.address}: ${frame.reasonNl}`);

/** The arguments of `loep open` that bring a session into a captured state: the one name a state has everywhere. */
function openCommand(state: NonNullable<RunData["siteStates"]>["states"][number], run: RunData): string | null {
  if (state.kind === "blocker") {
    // As the sweep opened it, with the label of the page where the run has one.
    const label = run.pages.find((page) => page.item.url === state.url)?.label;
    const recorded = state.openWith ?? `${state.url} --with-blockers`;
    return label && state.url ? recorded.replace(state.url, label) : recorded;
  }
  return state.recipe ? `--state ${state.recipe}` : null;
}

const refusedWrites = (page: PageData, run: RunData): { method: string; address: string; count: number }[] => (run.siteStates?.refusedWrites ?? []).filter((entry) => entry.url === page.item.url).map(({ method, address, count }) => ({ method, address, count }));

/**
 * The requests of a component that still keep it from being examined, with why: a read to an
 * address outside the run, a write to an origin the run may not send to, or a write the budget,
 * the boundary or the site held back. A write to an origin the run may send to whose refusal
 * names only the method is from before that right, and is left out (#724).
 */
const heldBackRequests = (component: { blockedRequests?: { method: string; address: string }[] }, run: RunData): { method: string; address: string; whyNl: string }[] =>
  (component.blockedRequests ?? []).flatMap((request) => {
    if (typeof request?.method !== "string" || typeof request?.address !== "string") return [{ method: String(request?.method ?? ""), address: String(request?.address ?? ""), whyNl: "het verzoek staat niet in de vorm { method, address }" }];
    if (["GET", "HEAD"].includes(request.method.toUpperCase())) return [{ method: request.method, address: request.address, whyNl: "een leesverzoek aan een adres buiten de afbakening van de run" }];
    // As at inventory, like the rest of the dossier: an origin added to the declaration later is no reason to measure again.
    const verdict = requestVerdict(run.writes ? writesAsDeclared(run.writes) : run.writes, run.sendRefusals ?? [], run.writesSent ?? [], request.method, request.address);
    return verdict.holds ? [{ method: request.method, address: request.address, whyNl: verdict.whyNl }] : [];
  });

/**
 * Which measurements of the sweep there are for a page. A judge builds on what is here and
 * says "veegronde mist" for what is not; the gate reports every false as a gap.
 */
export function pageCoverage(page: PageData, run: RunData): Record<string, boolean> {
  const contrastIn = (scheme: string, width: number | null = null): boolean => (run.contrast ?? []).some((entry) => entry.slug === page.item.slug && entry.scheme === scheme && (entry.width ?? null) === width);
  const walked = (walk: { outcome: string } | null | undefined): boolean => walk !== null && walk !== undefined;
  const hoverFocusIn = (scheme: string): boolean => (run.contrast ?? []).some((entry) => entry.slug === page.item.slug && entry.scheme === scheme && entry.width === undefined && entry.hoverFocus !== undefined);
  return {
    tabWalkWithFocusLight: walked(page.tabwalk),
    tabWalkWithFocusDark: walked(page.tabwalkDark),
    tabWalkWithFocusNarrow: walked(page.tabwalkNarrow),
    contrastLight: contrastIn("light"),
    contrastDark: contrastIn("dark"),
    contrastLight320: contrastIn("light", SMALLEST_WIDTH),
    contrastDark320: contrastIn("dark", SMALLEST_WIDTH),
    targetSize320: page.smallest?.targets !== undefined,
    textSpacing320: page.smallest?.textspacing !== undefined,
    visibleTextAndNames320: page.smallest?.links !== undefined && page.smallest?.controls !== undefined,
    reflow320: page.reflow !== undefined,
    zoom200: page.zoom200 !== undefined,
    portrait: page.portrait !== undefined,
    contentComparedAt320: page.content !== undefined && page.reflow?.content !== undefined,
    contentComparedAt200Percent: page.content !== undefined && page.zoom200?.content !== undefined,
    // A page on which the measurement failed says why, and the dossier lists it under notMeasured: measuring again would not change it.
    textOnlyLarger: page.textScaling !== undefined,
    contentComparedInPortrait: page.content !== undefined && page.portrait?.content !== undefined,
    controlsInNarrowWindow: page.narrow !== undefined,
    textSpacing: page.textspacing !== undefined,
    controlsWithTextSpacing: page.textspacing?.controls !== undefined && page.smallest?.textspacing?.controls !== undefined,
    enginesLight: page.engines?.light !== undefined,
    enginesDark: page.engines?.dark !== undefined,
    orderComparedWide: page.order !== undefined,
    orderCompared320: page.order320 !== undefined,
    spacedTextSearched: page.spacedText !== undefined,
    textAlternativesLanguage: page.languages !== undefined,
    imageTextRecognised: page.pictures !== undefined && page.pictures.unavailableNl === undefined,
    // An embedded window measured in its place cannot be laid out at another width on its own.
    controlsBetweenWidthsSearched: page.widths !== undefined && (page.widths.failedNl === undefined || page.item.kind === "embedded"),
    contrastHoverFocusLight: hoverFocusIn("light"),
    contrastHoverFocusDark: hoverFocusIn("dark"),
    interactionProbe: run.states !== null && run.states !== undefined,
    blockersClosed: !(run.siteStates?.dismissals ?? []).some((entry) => entry.url === page.item.url && !entry.dismissed),
  };
}

/** The width of the second window every page is measured in. */
export const SMALLEST_WIDTH = 320;

type Captured = NonNullable<RunData["siteStates"]>["states"][number];

/**
 * Which measurements there are for a captured state of the model, as `pageCoverage` says it
 * for a page. `singleKeys` is there once the interaction probe has run, for the states it presses keys in.
 */
export function stateCoverage(state: Captured, run: RunData): Record<string, boolean> {
  const evidence = run.stateEvidence?.[state.id];
  const keys = run.states?.singleKeys?.states?.find((row) => row.state === state.id);
  return {
    contrast: Boolean(state.files.contrast),
    // Each variant of a blocker has a scheme of its own.
    ...(state.kind === "blocker" ? {} : { contrastDark: Boolean(state.files.contrastDark) }),
    targetSize: Boolean(state.files.targets),
    // An older run forced the spacing after the state was open; that says less and does not count.
    textSpacingBeforeOpening: evidence ? evidence.textSpacing?.appliedBeforeOpening === true : Boolean(state.files.textSpacing),
    visibleTextAndNames: Boolean(state.files.facts),
    orderCompared: Boolean(state.files.order),
    textAndLanguage: Boolean(state.files.text && state.files.languages),
    imageTextRecognised: evidence ? evidence.pictures !== undefined && evidence.pictures.unavailableNl === undefined : Boolean(state.files.pictures),
    focusCoveredBackwardAndArrows: Boolean(state.files.focusCovered),
    reflow320: Boolean(state.files.reflow),
    // A narrow state at 200% is narrower than 320 pixels: that is the measurement above.
    zoom200: Boolean(state.files.zoom200) || (state.viewport != null && state.viewport.width < ZOOM200_MIN_WIDTH),
    textOnlyLarger: Boolean(state.files.textScaling),
    // A component is opened on every page type it stands on.
    ...(state.kind === "component" ? { openedPerPageType: state.perPageType !== undefined } : {}),
    ...(keys ? { singleKeys: keys.examined } : {}),
  };
}

const reachedStates = (run: RunData): Captured[] => (run.siteStates?.states ?? []).filter((state) => state.reached);

/** A fact that one or more opened states showed and the page each was opened on did not: once per content, with where it was seen. */
interface SeenInStates<T> {
  item: T;
  /** The state the example comes from. */
  state: string;
  states: string[];
  capturedOn: string[];
  seenAt: string[];
  count: number;
}

/** The label of the page a state was opened on, or its address when that page is not in the sample. */
const capturedOnOf = (state: Captured, run: RunData): string => run.pages.find((page) => page.item.url === state.url)?.label ?? state.url ?? "";
const viewportOf = (state: Captured): string => (state.viewport ? `${state.viewport.width}x${state.viewport.height}` : "1280x800");

/** The narrowest window a state can be opened in that still counts as the default page: below this, the narrow window of the page is compared too. */
const NARROW_STATE_WIDTH = 400;

/** The reached states with the facts the in-page library recorded in them. */
const statesWithFacts = (run: RunData): Captured[] => reachedStates(run).filter((state) => run.stateEvidence?.[state.id]?.facts !== undefined);

/** Why there is nothing to say about the states: no site model, or no facts recorded in them. Null when there is. */
function statesNotExaminedNl(run: RunData): string | null {
  if (!run.siteModel) return "Deze run heeft geen sitemodel; er zijn geen geopende toestanden.";
  return statesWithFacts(run).length === 0 ? "In deze run zijn in de toestanden van het sitemodel geen feiten van de pagina vastgelegd (een oudere run)." : null;
}

/** An element as the state sections compare it: only what the DOM says counts (`element-identity`). */
type StateElement = IdentifiableElement;

/** How a state section takes elements out of the facts. */
interface ElementSection<T> {
  /** What counts, on a page and in a state: mostly what is on screen. */
  pick: (facts: Facts) => T[];
  /** The same without the on-screen filter, to say that a new element was there hidden on the page. */
  all?: (facts: Facts) => T[];
  /** The element, when an item wraps it. */
  element?: (item: T) => StateElement;
}

/** An element a state showed and its page did not, with whether the page had it hidden. */
interface NewInState<T> {
  item: T;
  key: string;
  hiddenOnPage: boolean;
}

/**
 * Per state, the elements that the page it was opened on did not show: every page when that page is not in
 * the sample, and also the narrow window of the page for a state opened in a narrow window. Elements are
 * counted per key, without their path: opening a state can shift the paths of everything after it, and a
 * dialog with two equal close buttons where the page had one adds one. An element that the tree hides in the
 * state (the page behind a dialog) is compared by its DOM content, so it is the page's own and not new.
 */
function newElementsPerState<T>(run: RunData, section: ElementSection<T>): Map<string, NewInState<T>[]> {
  // A field's name and autocomplete are part of its identity (`element-identity`): the billing address of a second step is not the home address of the first.
  const elementOf = (item: T): StateElement => (section.element ? section.element(item) : (item as unknown as StateElement));
  const visible = (facts: Facts): StateElement[] => section.pick(facts).map(elementOf);
  const everything = (facts: Facts): StateElement[] => (section.all ?? section.pick)(facts).map(elementOf);
  const narrowFacts = (page: PageData): Facts | null => (page.narrow ? ({ ...page.facts, links: page.narrow.links, controls: page.narrow.controls } as Facts) : null);
  const perPage = new Map(
    run.pages.map((page) => {
      const narrow = narrowFacts(page);
      const wide = indexOnLoad(visible(page.facts));
      return [page.item.url, { wide, narrow: narrow ? mergeOnLoad([wide, indexOnLoad(visible(narrow))]) : wide, hidden: indexOnLoad(everything(page.facts)) }];
    }),
  );
  const entries = [...perPage.values()];
  const anyPage = { wide: mergeOnLoad(entries.map((entry) => entry.wide)), narrow: mergeOnLoad(entries.map((entry) => entry.narrow)), hidden: mergeOnLoad(entries.map((entry) => entry.hidden)) };
  const result = new Map<string, NewInState<T>[]>();
  for (const state of statesWithFacts(run)) {
    const page = (state.url ? perPage.get(state.url) : undefined) ?? anyPage;
    const known = state.viewport && state.viewport.width <= NARROW_STATE_WIDTH ? page.narrow : page.wide;
    const items = section.pick(run.stateEvidence![state.id]!.facts!);
    const elements = items.map(elementOf);
    // Only the surplus over the page is new; the page with its hidden elements says which of those it had hidden.
    const fresh = new Set(newInState(elements, known));
    // Against everything the page had, hidden or not: an element that is new there too was not hidden on the page.
    const newAgainstAll = new Set(newInState(elements, page.hidden));
    result.set(
      state.id,
      items.flatMap((item, index) => (fresh.has(elements[index]!) ? [{ item, key: contentKey(elements[index]!), hiddenOnPage: !newAgainstAll.has(elements[index]!) }] : [])),
    );
  }
  return result;
}

/** A state variant (dark, narrow) after its base state, so that the five states a row names are different ones. */
const variantLast = (a: string, b: string): number => Number(/-(dark|narrow)/.test(a)) - Number(/-(dark|narrow)/.test(b));

/** Rows of new elements grouped over the states by their key, with where they were seen. */
function groupOverStates<T>(run: RunData, perState: Map<string, NewInState<T>[]>): (SeenInStates<T> & { hiddenOnPage: boolean })[] {
  const found = new Map<string, SeenInStates<T> & { hiddenOnPage: boolean }>();
  for (const state of statesWithFacts(run)) {
    const capturedOn = capturedOnOf(state, run);
    const seenAt = viewportOf(state);
    for (const fresh of perState.get(state.id) ?? []) {
      const row = found.get(fresh.key) ?? { item: fresh.item, state: state.id, states: [], capturedOn: [], seenAt: [], count: 0, hiddenOnPage: fresh.hiddenOnPage };
      found.set(fresh.key, row);
      row.count++;
      row.hiddenOnPage ||= fresh.hiddenOnPage;
      if (!row.states.includes(state.id)) row.states.push(state.id);
      if (!row.capturedOn.includes(capturedOn)) row.capturedOn.push(capturedOn);
      if (!row.seenAt.includes(seenAt)) row.seenAt.push(seenAt);
    }
  }
  return [...found.values()].map((row) => ({ ...row, states: [...row.states].sort(variantLast) }));
}

/** The elements that the opened states showed and their pages did not, once per content, with where they were seen. */
const newInStates = <T>(run: RunData, section: ElementSection<T>) => groupOverStates(run, newElementsPerState(run, section));

/**
 * The same for facts that are no element, such as the set of landmarks, a listener or a frame address:
 * a value that the page of the state did not have.
 */
function newValuesInStates<T>(run: RunData, pick: (facts: Facts) => T[], key: (item: T) => string): SeenInStates<T>[] {
  const perPage = new Map(run.pages.map((page) => [page.item.url, new Set(pick(page.facts).map(key))]));
  const anyPage = new Set([...perPage.values()].flatMap((keys) => [...keys]));
  const perState = new Map<string, NewInState<T>[]>();
  for (const state of statesWithFacts(run)) {
    const known = (state.url ? perPage.get(state.url) : undefined) ?? anyPage;
    perState.set(
      state.id,
      pick(run.stateEvidence![state.id]!.facts!)
        .filter((item) => !known.has(key(item)))
        .map((item) => ({ item, key: key(item), hiddenOnPage: false })),
    );
  }
  return groupOverStates(run, perState).map(({ hiddenOnPage: _hidden, ...row }) => row);
}

/** States and pages a row names at most; the rest is a count, so that a header in thirty states stays one short row. */
const PLACES_PER_ROW = 5;
/** Links without a flag that only a state showed, at most: each one line. */
const MAX_UNFLAGGED_IN_STATES = 200;

/** Where a row from the states was seen, as every state section says it. */
const seenWhere = <T>(row: SeenInStates<T> & { hiddenOnPage?: boolean }): { states: string[]; statesMore?: number; capturedOn: string[]; capturedOnMore?: number; seenAt: string[]; hiddenOnPage?: true } => ({
  states: row.states.slice(0, PLACES_PER_ROW),
  ...(row.states.length > PLACES_PER_ROW ? { statesMore: row.states.length - PLACES_PER_ROW } : {}),
  capturedOn: row.capturedOn.slice(0, PLACES_PER_ROW),
  ...(row.capturedOn.length > PLACES_PER_ROW ? { capturedOnMore: row.capturedOn.length - PLACES_PER_ROW } : {}),
  seenAt: row.seenAt,
  ...(row.hiddenOnPage ? { hiddenOnPage: true as const } : {}),
});
/** The states of a row on one line, as far as a row names them. */
const statesLine = (seen: { states: string[]; statesMore?: number }): string => `${seen.states.join(", ")}${seen.statesMore ? ` +${seen.statesMore}` : ""}`;

/**
 * How every state section (`inStates` and the like) compares a state with its page. It stands once at the top of
 * a dossier (`inStatesMethod`); each section points there.
 */
export const STATES_COMPARED_NL =
  "Elke toestand uit het sitemodel (elke blokkade, elk geopend onderdeel en elk doorlopen proces) is vergeleken met de pagina waarop hij is geopend, of met alle pagina's als die pagina niet in de steekproef zit; een toestand in een smal venster ook met het smalle venster van die pagina. Vergeleken is op wat de code van een element zegt: soort, type, tekst, label, aria-label, bestemming, gebied en het begin van de openingstag, bij een veld ook de attributen name en autocomplete. Niet op de plek in de code, want het openen van een toestand kan die plek verschuiven, en niet op de toegankelijkheidsboom, want een open dialoog verbergt daar de rest van de pagina. Gelijke elementen zijn geteld: wat een toestand vaker heeft dan de pagina, is nieuw. Een deel `inStates` toont alleen wat de pagina zelf niet zo toonde, één keer per inhoud: `states` noemt de toestanden waarin het te zien was (eerst de basistoestanden, dan de donkere en smalle varianten), `capturedOn` de pagina waarop ze zijn geopend en `seenAt` de vensterafmeting. Van `states` en `capturedOn` staan er hooguit vijf; `statesMore` en `capturedOnMore` tellen de rest. `hiddenOnPage` staat er als de pagina het element wel had maar niet zichtbaar, zoals een volgende dia van een carrousel of een latere stap van een formulier.";

/** What each state section says first: the comparison is described once, at the top of the dossier. */
const STATES_SEE_NL = "Vergeleken met de pagina zoals `inStatesMethod` bovenaan het dossier beschrijft.";

type ProbedWindow = NonNullable<NonNullable<RunData["states"]>["embedded"]>[number];

/** Where the sweep measured an embedded window, for whoever reads what stands under its label. */
export const measuredWhereNl = (placement: NonNullable<PageData["placement"]>, probes?: ProbedWindow): string =>
  placement.inPlaceOn
    ? `gemeten op de pagina waar het venster staat (${placement.inPlaceOn}): wat hulpsoftware krijgt, contrast, aanwijsgebied, de Tab-proef, vergroten, tekstafstand en media. Een schermafbeelding toont wat het venster toont; tekst die daarbuiten valt, is zonder beeld gemeten. ${probedWhereNl(probes)}`
    : `niet gemeten op de pagina waar het venster staat, maar los geopend: ${placement.apartNl}. Toont het venster los een foutscherm, dan is dat niet de inhoud van het venster`;

/** Where the probes with forms, buttons, keys and the pointer reached an embedded window. Without a record they opened it on its own, as they did before. */
const probedWhereNl = (probes: ProbedWindow | undefined): string => {
  const names = "De proeven met formulieren, knoppen, losse toetsen, aanwijzen en indrukken";
  if (!probes) return `${names} openden het venster los`;
  const failed = probes.failedNl.length > 0 ? `. Niet gelukt binnen het venster en daar niet onderzocht: ${probes.failedNl.join("; ")}` : "";
  return probes.inPlaceOn ? `${names} zijn ook daar gedaan, binnen het venster${failed}` : `${names} openden het venster los: ${probes.apartNl}${failed}`;
};

export const legend: Extractor = (run) =>
  Object.fromEntries([
    ...run.pages.map((page) => {
      const notLoaded = frameNotLoaded(page, run);
      return [page.label, { url: page.item.url, title: page.facts.title, status: page.item.status, ...(page.item.kind === "embedded" ? { embedded: page.item.reason } : {}), ...(page.placement ? { measured: measuredWhereNl(page.placement, run.states?.embedded?.find((entry) => entry.page === page.label)) } : {}), ...(notLoaded ? { notLoaded } : {}), ...partsOnPage(page), files: page.dir, ...statesOfPage(page, run) }];
    }),
    // Documents of the sample stand next to the pages, under their own labels.
    ...(run.documents ?? []).map((document) => [document.label, { url: document.item.url, title: document.facts?.title ?? null, document: document.item.kind, measured: document.facts?.status ?? "notMeasured", ...(document.facts?.reasonNl ? { reasonNl: document.facts.reasonNl } : {}), files: document.dir }]),
  ]);

const STATE_ISSUES = 15;

/**
 * What the site model added to the evidence: which blockers were closed before measuring,
 * each blocker as it stands on a page, each component and process as its recipe opens it,
 * with what the rule engines and the contrast measurement found there for this criterion.
 */
/** The criteria whose dossier says what a simulated screen reader said by itself when a state opened. */
const SPOKEN_CRITERIA = new Set(["4.1.3", "3.3.1"]);
/** The criteria whose dossier gives the counts of the text contrast in each state. */
const CONTRAST_CRITERIA = new Set(["1.4.3", "1.4.11"]);

/**
 * One finding of an engine at one element: the same in a state and on its page when engine, rule, outcome,
 * element and its HTML agree. A selector chain or XPath alone can point at another element after the page
 * shifted (#852). When #834 lands, the content key of src/lib/element-identity.ts can take this place.
 */
const issueKey = (result: { engine: string; rule: string; outcome: string }, node: { target: string; html?: string }): string => `${result.engine}|${result.rule}|${result.outcome}|${node.target}|${node.html ?? ""}`;

type IssueResult = { outcome: string; criteria: string[]; nodeCount: number; nodes: { target: string; html?: string; message?: string }[] };
/** Whether every element of a result is listed: an engine keeps only the first few of a long list. */
const uncapped = (result: IssueResult): boolean => result.nodeCount <= result.nodes.length;
const isIssue = (result: IssueResult, criterion: string): boolean => (result.outcome === "failed" || result.outcome === "cantTell") && result.criteria.includes(criterion);

/** What the engines failed or could not tell for a criterion on a page in its default state, in both colour schemes, element by element. Only from results that list every element. */
function pageIssueKeys(page: PageData | undefined, criterion: string): Set<string> {
  const keys = new Set<string>();
  for (const scheme of ["light", "dark"] as const) {
    for (const result of page?.engines?.[scheme]?.results ?? []) {
      if (!isIssue(result, criterion) || !uncapped(result)) continue;
      for (const node of result.nodes) keys.add(issueKey(result, node));
    }
  }
  return keys;
}

/**
 * The engine findings of a state for a criterion as the dossier gives them. With `onThePage`, the keys of what the
 * engines found on the page the state was captured on, a result whose every element is among them is left out and
 * counted; one with some elements among them names only the others. Without it, or for a result whose list of
 * elements is cut short, everything stays.
 */
export function stateEngineIssues<T extends IssueResult & { engine: string; rule: string; description: string; nodes: { target: string; html?: string; message?: string }[] }>(results: T[], criterion: string, onThePage: Set<string> | null): { rows: { engine: string; rule: string; outcome: string; nodes: number; message: string; target: string | null; nodesAlsoOnThePage?: number }[]; alsoOnThePage: number } {
  let alsoOnThePage = 0;
  const rows = results.filter((result) => isIssue(result, criterion)).flatMap((result) => {
    const elsewhere = onThePage && uncapped(result) ? result.nodes.filter((node) => !onThePage.has(issueKey(result, node))) : result.nodes;
    const shared = result.nodes.length - elsewhere.length;
    if (result.nodes.length > 0 && elsewhere.length === 0) {
      alsoOnThePage++;
      return [];
    }
    const first = elsewhere[0];
    return [{ engine: result.engine, rule: result.rule, outcome: result.outcome, nodes: result.nodeCount - shared, message: first?.message ?? result.description, target: first?.target ?? null, ...(shared > 0 ? { nodesAlsoOnThePage: shared } : {}) }];
  });
  return { rows, alsoOnThePage };
}

/**
 * The name each kind of file of a captured state has in its folder, where every state that has it
 * gives it the same name. A state then names only its folder (#852): thirty states with the
 * same twenty file names each were a third of `siteStates`.
 */
export function stateFileNames(states: Captured[]): Record<string, string> {
  const names = new Map<string, Set<string>>();
  for (const state of states) {
    for (const [kind, path] of Object.entries(state.files)) {
      const name = state.dir && path.startsWith(`${state.dir}/`) ? path.slice(state.dir.length + 1) : null;
      names.set(kind, (names.get(kind) ?? new Set()).add(name ?? `\u0000${path}`));
    }
  }
  return Object.fromEntries([...names].filter(([, found]) => found.size === 1 && ![...found][0]!.startsWith("\u0000")).map(([kind, found]) => [kind, [...found][0]!]));
}

/** The files of a state: its folder, the kinds of `filesInEachState` it does not have, and any file by another name. */
function stateFiles(state: Captured, names: Record<string, string>): Record<string, unknown> {
  const missing = Object.keys(names).filter((kind) => !(kind in state.files));
  const other = Object.entries(state.files).filter(([kind]) => !(kind in names));
  return {
    files: state.dir,
    ...(state.dir && missing.length > 0 ? { filesNotThere: missing } : {}),
    ...(other.length > 0 ? { otherFiles: Object.fromEntries(other) } : {}),
  };
}

export const siteStates: Extractor = (run, criterion) => siteStatesOf(run, criterion, { pageEnginesInDossier: false });

/** Where a keyboard user is after a notice is closed. */
const closingRow = ({ focus, nextTabStop, page }: NonNullable<SiteStates["closings"]>[number]): Record<string, unknown> => {
  const placed = (place: typeof focus): string => (place ? `${place.tag} "${place.text}" [${place.region ?? "-"}]` : "geen element: de focus staat op de pagina zelf");
  return { examined: true, method: "De melding is op een verse pagina gesloten volgens het recept. Vastgelegd is waar de focus toen stond en waar de volgende Tab terechtkwam.", page, focusAfterClosing: placed(focus), nextTabStop: isNotMeasured(nextTabStop) ? nextTabStop : nextTabStop ? placed(nextTabStop) : "geen: de focus verliet het document" };
};

/**
 * `siteStates` for one dossier. `pageEnginesInDossier` says whether the dossier also has `engine`, what the
 * engines found on every page: only then is a finding of a state that is also on its page left out here.
 */
export function siteStatesOf(run: RunData, criterion: string, options: { pageEnginesInDossier: boolean }): unknown {
  const model = run.siteModel;
  const captured = run.siteStates;
  if (!model || !captured) return { examined: false, note: "Deze run heeft geen sitemodel. De pagina's zijn gemeten zoals ze laadden: een cookiemelding is niet gesloten en onderdelen zijn niet volgens een recept geopend." };
  const labelOf = (url: string | null): string | null => run.pages.find((page) => page.item.url === url)?.label ?? null;
  const labelsOf = (typeIds: string[]): string => {
    const labels = model.pageTypes.filter((type) => typeIds.includes(type.id)).flatMap((type) => type.pages.map(labelOf).filter((label): label is string => label !== null));
    return pagesText(labels, run.pages.length);
  };
  const evidence = (id: string, url: string | null): Record<string, unknown> => {
    const found = run.stateEvidence?.[id];
    if (!found) return {};
    // What the engines also found at the same element on the page the state was captured on is the page, not the state: when the dossier has the engines of the pages, it stands once, with the page.
    const issues = stateEngineIssues(found.engines.results, criterion, options.pageEnginesInDossier ? pageIssueKeys(run.pages.find((page) => page.item.url === url), criterion) : null);
    // Text behind a layer, such as the page under an open dialog, is not what a visitor reads there: left out.
    const inFront = found.contrast.measurements.filter((entry) => !(entry as { behindOverlay?: string }).behindOverlay);
    const textFailures = inFront.filter((entry) => entry.outcome === "failed");
    const nonTextFailures = [...found.contrast.controls, ...found.contrast.graphics].filter((entry) => entry.outcome !== "duidelijk");
    return {
      engineIssuesForThisCriterion: issues.rows.slice(0, STATE_ISSUES),
      ...(issues.alsoOnThePage > 0 ? { engineIssuesAlsoOnThePage: issues.alsoOnThePage } : {}),
      ...(criterion === "1.4.3" ? { textBehindALayerLeftOut: found.contrast.measurements.length - inFront.length, textContrastFailures: textFailures.slice(0, STATE_ISSUES).map((entry) => ({ text: entry.text, foreground: entry.foreground, background: entry.background, ratio: entry.ratio, required: entry.required, where: entry.where })), textContrastFailureCount: textFailures.length } : {}),
      ...(criterion === "1.4.11" ? { nonTextContrastCandidates: nonTextFailures.length } : {}),
    };
  };
  const fileNames = stateFileNames(captured.states);
  const stateRow = (state: (typeof captured.states)[number]): Record<string, unknown> => {
    const missing = state.reached ? notMeasured(stateCoverage(state, run)) : null;
    return {
      state: state.id,
      open: openCommand(state, run),
      reached: state.reached,
      ...(state.reached ? {} : { notReachedNl: state.reasonNl }),
      capturedOn: labelOf(state.url) ?? state.url,
      ...(state.frame ? { frame: frameNl(state.frame) } : {}),
      viewport: state.viewport ? `${state.viewport.width}x${state.viewport.height}` : null,
      appliesToPages: labelsOf(state.pageTypes),
      ...stateFiles(state, fileNames),
      stillInThisStateAfterMeasuring: state.stillReachedAfterMeasuring,
      // The text contrast of a state counts only for the criteria about contrast; elsewhere it would only make the dossier longer (#852).
      ...(CONTRAST_CRITERIA.has(criterion) ? { contrast: state.contrast, ...(state.kind === "blocker" ? {} : { contrastDark: state.contrastDark ?? null }) } : {}),
      ...((state.variantsNotReached ?? []).length > 0 ? { notMeasuredBecauseTheStateDidNotOpenAgain: state.variantsNotReached } : {}),
      ...(missing ? { coverage: missing } : {}),
      largestFixedElementShareOfWindow: state.largestOverlayShare,
      // What is said by itself when the state opens matters for a status message and for an error; elsewhere it would only make the dossier longer.
      ...(state.spokenByItself && SPOKEN_CRITERIA.has(criterion) ? { spokenByItselfOnOpening: state.spokenByItself } : {}),
      ...(state.textOnOpening && criterion === "4.1.3" ? { textOnOpening: { note: "Zichtbare tekst die bij de stap naar deze toestand verscheen buiten een statusgebied, en waar de focus heen ging. Een kandidaat: tekst die op de pagina vanzelf wisselt, kan ertussen staan.", ...state.textOnOpening } } : {}),
      ...((state.refused ?? []).length > 0 ? { refusedRequests: { note: "Verzoeken die zijn tegengehouden terwijl deze toestand werd bereikt en gemeten: een schrijfverzoek, of een adres buiten de run. Wat daarvan afhangt, werkte niet en is niet onderzocht.", requests: state.refused } } : {}),
      ...evidence(state.id, state.url),
    };
  };
  const statesFor = (kind: string, id: string) => captured.states.filter((state) => state.kind === kind && state.modelId === id).map(stateRow);
  // What the gate let through as how the site is, by the same rule: a component the sweep could not open on one of its page types.
  const notOpenedAccepted = reachedStates(run)
    .filter((state) => state.kind === "component")
    .flatMap((state) =>
      (state.perPageType ?? [])
        .filter((row) => !row.reached)
        .flatMap((row) => {
          const accepted = acceptedGapFor(model, { check: NOT_OPENED_ON_PAGE_TYPE, page: row.url, component: state.modelId });
          return accepted ? [{ component: state.modelId, pageType: row.pageType, triedOn: labelOf(row.url) ?? row.url, pagesOfThisType: labelsOf([row.pageType]), notOpenedNl: row.reasonNl, acceptedNl: accepted.reasonNl, decidedBy: accepted.decidedBy }] : [];
        }),
    );
  return {
    examined: true,
    method:
      "Een verkenner heeft vooraf vastgelegd wat over de pagina ligt en welke onderdelen pas na een handeling iets tonen, elk met een recept dat is nagespeeld en gecontroleerd. Alle metingen per pagina zijn gedaan met de blokkades gesloten (toestand 'default'). Daarnaast is elke blokkade per paginatype één keer vastgelegd terwijl ze er staat, en is elk onderdeel en proces één keer geopend volgens het recept. In elke toestand zijn een schermafbeelding, de feiten (met van elke link en elk bedieningselement de zichtbare tekst en de naam), de toegankelijkheidsboom, beide regelengines, het contrast, de afmeting van elk bedieningselement en een Tab-proef met focusmeting vastgelegd, in de map die `files` van de toestand noemt. `filesInEachState` zegt hoe elk bestand in die map heet (de schermafbeelding van `screenshot` is `screenshot.png` in de map); `filesNotThere` noemt wat een toestand niet heeft. Voor de ruimere tekstafstand en voor het contrast in het donkere schema is elke toestand opnieuw geopend: de tekstafstand staat dan al aan voordat de eerste stap van het recept wordt gezet. Een blokkade heeft eigen donkere toestanden. `coverage` noemt per toestand alleen de metingen die ontbreken; staat er geen `coverage`, dan is alles gemeten. Zo staat het ook per pagina in de legenda (`legend`), waar `states` de namen geeft van de toestanden die bij het paginatype van die pagina horen; hun gegevens staan hier. Wat de regelengines in een toestand voor dit criterium vonden, staat in `engineIssuesForThisCriterion`. Heeft dit dossier `engine`, dan staat hier niet wat ze op hetzelfde element (zelfde plek en dezelfde HTML) ook op de pagina in de begintoestand vonden: `engineIssuesAlsoOnThePage` telt die uitkomsten, en `nodesAlsoOnThePage` bij een rij de elementen die ook op de pagina staan; `target` is dan het eerste element dat er niet staat. Alle uitkomsten van de engines in een toestand staan in `engines.json` in haar map. De Tab-proef begint waar de focus na het openen staat. Tekst die achter een geopend venster of een andere laag ligt, is uit de contrasttellingen gelaten. Elke toestand heeft één naam; `open` geeft wat je achter `loep open` zet om er in een sessie te komen. Een toestand is vastgelegd op één pagina en geldt voor de paginatypen die erbij staan.",
    filesInEachState: fileNames,
    pageTypes: model.pageTypes.map((type) => ({ id: type.id, descriptionNl: type.descriptionNl, representative: labelOf(type.representative) ?? type.representative, pages: pagesText(type.pages.map(labelOf).filter((label): label is string => label !== null), run.pages.length) })),
    blockers: model.blockers.map((blocker) => ({
      id: blocker.id,
      kind: blocker.kind,
      descriptionNl: blocker.descriptionNl,
      ...(blocker.triggerSteps !== undefined ? { comesUp: "pas nadat de bezoeker iets deed, zoals een eerste klik of toets; `open` met --with-blockers roept haar op" } : {}),
      closedBeforeMeasuring: captured.seeded.blockers.includes(blocker.id) ? "ja: elke meting begon met de keuze al gemaakt, zodat de blokkade niet verscheen" : "nee: het recept sloot de blokkade niet meer bij het begin van de meting",
      cameUpAnywayAndClosedOnThePage: captured.dismissals.filter((entry) => entry.blocker === blocker.id && entry.dismissed).length,
      notClosed: captured.dismissals.filter((entry) => entry.blocker === blocker.id && !entry.dismissed).map((entry) => ({ page: labelOf(entry.url) ?? entry.url, during: entry.where, reasonNl: entry.reasonNl })),
      ...(criterion === "2.4.3" ? { afterClosing: captured.closings?.find((entry) => entry.blocker === blocker.id) ? closingRow(captured.closings.find((entry) => entry.blocker === blocker.id)!) : { examined: false } } : {}),
      capturedWithTheBlockerInPlace: statesFor("blocker", blocker.id),
    })),
    components: model.components.map((component) => {
      const held = heldBackRequests(component, run);
      return { id: component.id, type: component.type, descriptionNl: component.descriptionNl, onlyAtViewport: component.viewport, ...(held.length > 0 ? { notExaminableWithoutTheseRequests: held } : {}), ...statesFor("component", component.id)[0] };
    }),
    contentWithoutAction: model.content ?? [],
    notExaminableWithoutWriteRequest: [
      ...model.components.flatMap((component) => {
        const held = heldBackRequests(component, run).filter((request) => !["GET", "HEAD"].includes(request.method.toUpperCase()));
        return held.length > 0 ? [{ component: component.id, requests: held }] : [];
      }),
      ...run.pages.filter((page) => refusedWrites(page, run).length > 0).map((page) => ({ page: page.label, requests: refusedWrites(page, run) })),
    ],
    ...(notOpenedAccepted.length > 0
      ? {
          componentsNotOpenedOnPageType: {
            note: "Onderdelen die op een paginatype niet opengingen, terwijl ze er volgens het sitemodel wel staan. De verkenner of een persoon (`decidedBy`) heeft dat aanvaard als eigenschap van de site, en de bewijspoort telt het daarom niet als gat. Op dat paginatype is het onderdeel niet geopend en niet gemeten: wat het daar toont en hoe het daar werkt, staat niet in dit dossier. Of de metingen van het onderdeel onder `components` ook voor dat paginatype gelden, is niet vastgesteld. Hangt dit criterium af van dat onderdeel, dan rust een goedkeuring of \"niet van toepassing\" nooit op metingen van het onderdeel op een ander paginatype. Open het zelf op de pagina die erbij staat (`triedOn`) of op een andere pagina van dat paginatype, en meet het daar. Lukt openen na een echte poging niet, dan is dat een open punt `proef werkte niet:`, met het onderdeel, het paginatype en wat je probeerde. Zie je waarom het niet opengaat en valt dat onder dit criterium, dan is het een bevinding.",
            rows: notOpenedAccepted,
          },
        }
      : {}),
    processes: model.processes.map((process) => ({ id: process.id, descriptionNl: process.descriptionNl, ...statesFor("process", process.id)[0] })),
    frames: model.frames.map((frame) => ({ address: frame.address, class: frame.class, kindNl: frameStanding(frame).labelNl, counts: frameStanding(frame).counts, ...(frameStanding(frame).owner ? { ownerOfFindings: frameStanding(frame).owner } : {}), descriptionNl: frame.descriptionNl, ...(frame.reasonNl ? { reasonNl: frame.reasonNl } : {}), evaluatedAsPage: run.pages.filter((page) => page.item.kind === "embedded" && page.item.url.startsWith(frame.address)).map((page) => page.label) })),
    framesLeftOutOfTheSample: run.sample.excludedFrames ?? [],
    notOpenedOrNotExaminedNl: model.notesNl,
  };
}

/** Everything the two rule engines concluded for this criterion, in both colour schemes. */
export const engine: Extractor = (run, criterion) => {
  const rows = new Map<string, { engine: string; rule: string; ruleUrl: string; outcome: EngineOutcome; description: string; nodes: number; pages: Set<string>; schemes: Set<string>; examples: { page: string; target: string; message?: string; html?: string }[] }>();
  for (const page of run.pages) {
    for (const scheme of ["light", "dark"] as const) {
      for (const result of page.engines[scheme].results) {
        if (!result.criteria.includes(criterion)) continue;
        const key = `${result.engine}:${result.rule}:${result.outcome}`;
        const row = rows.get(key) ?? { engine: result.engine, rule: result.rule, ruleUrl: result.ruleUrl, outcome: result.outcome, description: result.description, nodes: 0, pages: new Set(), schemes: new Set(), examples: [] };
        rows.set(key, row);
        // Light and dark see the same elements; count each node once per page.
        if (!row.pages.has(page.label)) row.nodes += result.nodeCount;
        row.pages.add(page.label);
        row.schemes.add(scheme);
        if ((result.outcome === "failed" || result.outcome === "cantTell") && row.examples.length < EXAMPLES * 2) {
          for (const node of result.nodes) {
            if (row.examples.length >= EXAMPLES * 2) break;
            if (row.examples.some((example) => example.target === node.target && example.message === node.message)) continue;
            row.examples.push({ page: `${page.label}/${scheme}`, target: node.target, ...(node.message ? { message: node.message } : {}), ...(node.html ? { html: node.html } : {}) });
          }
        }
      }
    }
  }
  const order: EngineOutcome[] = ["failed", "cantTell", "passed", "inapplicable"];
  const results = [...rows.values()]
    .sort((a, b) => order.indexOf(a.outcome) - order.indexOf(b.outcome) || a.engine.localeCompare(b.engine) || a.rule.localeCompare(b.rule))
    .map((row) => ({ ...row, pages: pagesText([...row.pages], run.pages.length), schemes: [...row.schemes].join("+") }));
  // An engine that gave no answer on a page found nothing there because it did not run: that is not passing (#143).
  const withoutResult = run.pages.flatMap((page) => (["light", "dark"] as const).flatMap((scheme) => enginesWithoutResult(page.engines?.[scheme]).map((entry) => ({ page: `${page.label}/${scheme}`, engine: entry.engine, error: entry.error.slice(0, 200) }))));
  const inDialogs = engineInDialogs(run, criterion);
  return {
    note: "Geen bevinding van een engine is geen bewijs dat aan het criterium is voldaan. 'cantTell' betekent dat de engine het niet kon vaststellen.",
    rulesForThisCriterion: results.length,
    results,
    ...(withoutResult.length > 0 ? { enginesWithoutResult: withoutResult, enginesWithoutResultNl: "Op deze pagina's gaf een regelset geen uitslag. Wat die regelset daar zou vinden, kan niet worden vastgesteld; zijn zwijgen is geen voldoende." } : {}),
    ...(inDialogs ? { inDialogs } : {}),
  };
};

const ENGINE_DIALOG_ROWS = 40;
/** The window size the interaction probe activates triggers at first (`DESKTOP` in instruments/dialog.ts). */
const DESKTOP_VIEWPORT = "1280x800";

/** Criteria for which `revealedContent` already lists what the engines found in an expander outside the site model. */
const REVEALED_ENGINES = new Set(["1.1.1", "1.3.1"]);

/** Something a button opened of which a part was not read, with where and why: for a table that otherwise lists only what was found. */
const openedNotRead = (dialog: DialogState, mark: NotMeasured): Record<string, unknown> => ({ page: dialog.page, viewport: dialog.viewport, trigger: dialog.trigger, screenshot: dialog.screenshot, reasonNl: mark.reasonNl });

/**
 * What the engines found for this criterion inside what the interaction probe opened (a dialog, side panel or
 * expander). The same finding in the same place, opened by another button, is one row. An expander outside the site
 * model is left out where `revealedContent` lists its findings already. In a run from before the probe kept which
 * elements were inside (`targets` absent on a dialog), the engines counted the whole page with the dialog open: such a
 * rule counts only when the dialog added elements to the count of the page in the wide window, light scheme.
 * Null when nothing opened had anything for this criterion.
 */
function engineInDialogs(run: RunData, criterion: string): Record<string, unknown> | null {
  if (!run.states) return null;
  const onPage = new Map<string, number>();
  for (const page of run.pages) for (const result of page.engines?.light?.results ?? []) onPage.set(`${page.label}|${result.engine}:${result.rule}:${result.outcome}`, result.nodeCount);
  const rows = new Map<string, Record<string, unknown> & { alsoOpenedBy: string[] }>();
  const notRead: Record<string, unknown>[] = [];
  for (const dialog of run.states.dialogs) {
    const revealed = measuredOr(dialog.revealed, null);
    // Where `revealedContent` lists the findings, it says too what could not be read.
    if (dialog.revealed && !dialog.modelState && REVEALED_ENGINES.has(criterion)) continue;
    if (isNotMeasured(dialog.engineFailures)) {
      notRead.push(openedNotRead(dialog, dialog.engineFailures));
      continue;
    }
    if (dialog.enginesNotRun) notRead.push(openedNotRead(dialog, dialog.enginesNotRun));
    for (const failure of dialog.engineFailures ?? []) {
      if (!failure.criteria.includes(criterion)) continue;
      const older = failure.targets === undefined && !revealed;
      const without = older ? (onPage.get(`${dialog.page}|${failure.engine}:${failure.rule}:${failure.outcome}`) ?? 0) : 0;
      if (older && failure.nodes <= without) continue;
      const window = dialog.dialogName ?? revealed?.where ?? "(zonder naam)";
      const key = canonicalJson([failure.engine, failure.rule, failure.outcome, window, dialog.viewport, failure.targets ?? failure.nodes, failure.notLocated ?? 0]);
      const opener = `${dialog.page}: ${dialog.trigger}`;
      const known = rows.get(key);
      if (known) {
        if (known.alsoOpenedBy.length < EXAMPLES) known.alsoOpenedBy.push(opener);
        continue;
      }
      rows.set(key, {
        engine: failure.engine,
        rule: failure.rule,
        outcome: failure.outcome,
        message: failure.message,
        window,
        kind: dialog.kind,
        page: dialog.page,
        trigger: dialog.trigger,
        triggerWhere: dialog.triggerWhere,
        ...(dialog.viewport !== DESKTOP_VIEWPORT ? { viewport: `smal (${dialog.viewport})` } : {}),
        nodes: failure.nodes,
        ...(failure.targets ? { targets: failure.targets } : {}),
        ...(older ? { nodesOnPageWithoutWindow: without } : {}),
        ...(failure.notLocated ? { notLocated: failure.notLocated } : {}),
        screenshot: dialog.screenshot,
        alsoOpenedBy: [],
      });
    }
  }
  if (rows.size === 0 && notRead.length === 0) return null;
  const all = [...rows.values()].map(({ alsoOpenedBy, ...row }) => (alsoOpenedBy.length > 0 ? { ...row, alsoOpenedBy } : row));
  return {
    note: "Fouten en twijfels van de engines binnen wat de interactieproef opende: een dialoog, zijpaneel of uitklapper (`kind`, `window`). `nodes` telt de elementen daarbinnen, `targets` noemt er tot drie. `notLocated` telt elementen van dezelfde regel die niet in de pagina terug te vinden waren: ze kunnen binnen staan, zoek ze zelf op. Een rij met `rule` \"binnen-niet-vast-te-stellen\" zegt dat voor dat geopende deel niet is vast te stellen wat binnen staat. Het geopende deel staat op de schermafbeelding (`screenshot`); de knop die het opende staat in `trigger`, andere knoppen die hetzelfde opende met dezelfde melding in `alsoOpenedBy`. Wat alleen op een smal scherm opent, heeft `viewport`. Staat er `nodesOnPageWithoutWindow`, dan is de run ouder: de engines telden toen de hele pagina met het venster open, en de rij staat er omdat dat meer elementen gaf dan dezelfde pagina zonder venster in het brede venster, licht schema. `notMeasured` noemt wat openging en waarin de engines niet konden kijken, met de reden: daar is niet vastgesteld dat er niets mis is.",
    rows: all.slice(0, ENGINE_DIALOG_ROWS),
    ...(all.length > ENGINE_DIALOG_ROWS ? { rowsLeftOut: all.length - ENGINE_DIALOG_ROWS } : {}),
    ...(notRead.length > 0 ? { notMeasured: notRead } : {}),
  };
}

/** Site-wide counts of content types, on every page: the proof under a "not applicable". */
/** What a total of the inventory counts: said with every total, so a number is never read as a number of different things. */
export const COUNT_UNIT_NL =
  "Elk getal is het aantal keren dat zo'n element is aangetroffen, opgeteld over de pagina's. Een onderdeel dat op elke pagina staat (een zoekformulier in de kop) telt op elke pagina opnieuw mee. Het is dus geen aantal verschillende onderdelen. Schrijf een telling altijd met die eenheid op: \"64 keer een formulier aangetroffen op 30 pagina's\", niet \"64 formulieren\"; hoeveel verschillende het er zijn, zeg je alleen als je ze zelf hebt onderscheiden.";

export const inventoryCounts: Extractor = (run) => {
  const perPage: Record<string, Record<string, number>> = {};
  for (const page of run.pages) {
    const present = Object.fromEntries(Object.entries(page.facts.counts).filter(([, value]) => typeof value === "number" && value > 0)) as Record<string, number>;
    perPage[page.label] = present;
  }
  const iframes = group(run, (page) => page.facts.iframes, (frame) => `${frame.src}`).map((entry) => ({ src: entry.example.src, title: entry.example.title, axName: axName(entry.example), pages: pagesText(entry.pages, run.pages.length) }));
  return { pagesExamined: run.pages.length, unitNl: COUNT_UNIT_NL, totals: run.inventory.totals, iframes, customElements: [...new Set(run.pages.flatMap((page) => page.facts.counts.customElements as string[]))].sort() };
};

export const titles: Extractor = (run) => {
  const rows = run.pages.map((page) => ({ page: page.label, path: new URL(page.item.url).pathname, title: page.facts.title, h1: page.facts.headings.find((heading) => heading.level === 1 && heading.visible)?.text ?? null }));
  const seen = new Map<string, string[]>();
  for (const row of rows) seen.set(row.title, [...(seen.get(row.title) ?? []), row.page]);
  return {
    pagesExamined: rows.length,
    emptyTitles: rows.filter((row) => !row.title.trim()).map((row) => row.page),
    duplicateTitles: [...seen.entries()].filter(([, pages]) => pages.length > 1).map(([title, pages]) => ({ title, pages })),
    rows,
  };
};

export const language: Extractor = (run, criterion) => ({
  pagesExamined: run.pages.length,
  pageLanguages: group(run, (page) => [page.facts.lang ?? "(geen lang-attribuut)"], (lang) => lang).map((entry) => ({ lang: entry.example, pages: pagesText(entry.pages, run.pages.length) })),
  elementsWithOwnLanguage: group(run, (page) => page.facts.langParts, (part) => `${part.langValue}|${part.text.slice(0, 60)}`).map((entry) => ({ lang: entry.example.langValue, text: entry.example.text.slice(0, 120), pages: pagesText(entry.pages, run.pages.length) })),
  ...(criterion === "3.1.2" ? { shortNames: shortNamesLanguage(run), textBlocks: pageBlocksLanguage(run) } : {}),
  ...(criterion === "3.1.1" || criterion === "3.1.2" ? { pagesInAnotherLanguage: pagesInAnotherLanguage(run) } : {}),
  textExcerpts: run.pages.map((page) => ({ page: page.label, text: page.facts.mainText.slice(0, 1200), fullTextFile: `${page.dir}/text.txt` })),
  note: "De uittreksels zijn de eerste 1200 tekens van de hoofdinhoud. De volledige zichtbare tekst van elke pagina staat in het genoemde bestand; lees die als het criterium over alle tekst gaat.",
  textAlternativesAndNames: alternativesLanguage(run),
  states: statesLanguage(run),
  elementsWithOwnLanguageInStates: langPartsInStates(run, criterion),
});

type LanguagePiece = NonNullable<PageData["languages"]>["textAlternatives"][number];
const pieceRow = (piece: LanguagePiece) => ({ kind: piece.kind, text: piece.text, words: piece.words, declaredLang: piece.declared, detected: piece.detected, verdict: piece.verdict, ...(piece.reason ? { reason: piece.reason } : {}) });
/** Pieces where the language may be wrong come first: a mismatch, then what has no lang at all. */
const VERDICT_ORDER = ["mismatch", "undeclared", "cantTell", "match"];

/**
 * Links and buttons of a few words that are the name of a language or start an instruction in another language than the
 * lang that holds for them, or than the main language of a page without lang (WCAG 3.1.2). One row per text, over the pages and the states.
 */
function shortNamesLanguage(run: RunData): Record<string, unknown> {
  const pages = run.pages.filter((page) => page.languages?.shortNames);
  const states = reachedStates(run).filter((state) => run.stateEvidence?.[state.id]?.languages?.shortNames);
  if (pages.length + states.length === 0) return { examined: false, note: "Korte namen van links en knoppen zijn in deze run niet op hun taal nagegaan (de run is ouder dan de meting)." };
  type Found = NonNullable<LanguagesFound["shortNames"]>["found"][number];
  const rows = new Map<string, { item: Found; expected: string; pages: string[]; states: string[] }>();
  let marked = 0;
  const take = (found: Found[], main: string | null, add: (row: { pages: string[]; states: string[] }) => void): void => {
    for (const item of found) {
      const expected = primaryLang(item.declared) ?? main;
      // Without a lang and without a main language nothing says what the text would be read as: that is 3.1.1.
      if (expected === null) continue;
      if (item.languages.every((language) => language === expected)) {
        marked++;
        continue;
      }
      const key = [norm(item.text), expected, item.region].join("|");
      const row = rows.get(key) ?? { item, expected, pages: [], states: [] };
      rows.set(key, row);
      add(row);
    }
  };
  const addTo = (list: string[], label: string): void => void (list.includes(label) || list.push(label));
  for (const page of pages) take(page.languages!.shortNames!.found, mainLanguageOf(page.languages!.textBlocks ?? [])?.language ?? null, (row) => addTo(row.pages, page.label));
  for (const state of states) {
    const main = mainLanguageOf(run.pages.find((page) => page.item.url === state.url)?.languages?.textBlocks ?? [])?.language ?? null;
    take(run.stateEvidence![state.id]!.languages!.shortNames!.found, main, (row) => addTo(row.states, state.id));
  }
  return {
    examined: true,
    method:
      "Van elke zichtbare link en knop op de pagina's en in de toestanden is de korte tekst (tot zes woorden) gelegd naast een vaste lijst: hoe een taal zichzelf noemt (English, Deutsch, Türkçe) en het begin van een aansporing in het Engels, Duits of Frans (Read more, Skip to). Een rij staat hier als voor die woorden in de code een andere taal geldt (`declaredLang`, van het element met de tekst zelf). `hreflang` is de taal van de bestemming en zegt niets over de linktekst. Een rij is een kandidaat. Niet herkend betekent niet dat een naam in de taal van de pagina is: andere talen, andere woorden en afkortingen als EN staan er niet in.",
    pagesExamined: pages.length,
    statesExamined: states.length,
    alreadyMarked: marked,
    rows: [...rows.values()].map(({ item, expected, pages: on, states: seenIn }) => ({
      text: item.text,
      language: item.languages.filter((language) => language !== expected).join(", "),
      because: item.because,
      kind: item.kind,
      declaredLang: item.declared,
      ...(item.hreflang ? { hreflang: item.hreflang } : {}),
      tag: item.tag,
      region: item.region,
      ...(on.length > 0 ? { pages: pagesText(on, pages.length) } : {}),
      ...(seenIn.length > 0 ? { states: seenIn.slice(0, 5), ...(seenIn.length > 5 ? { statesMore: seenIn.length - 5 } : {}) } : {}),
      // For a name that only a state shows: the page to open it on.
      ...(on.length === 0 ? { page: run.pages.find((page) => page.item.url === run.siteStates?.states.find((state) => state.id === seenIn[0])?.url)?.label ?? null } : {}),
      where: where(item),
    })),
  };
}

/** The language of text alternatives and names on the pages (WCAG 3.1.2), one row per text. */
function alternativesLanguage(run: RunData): Record<string, unknown> {
  const measured = run.pages.filter((page) => page.languages);
  if (measured.length === 0) return { examined: false, note: "De tekstalternatieven en namen zijn in deze run niet als eigen onderdeel vastgelegd." };
  const rows = group({ ...run, pages: measured }, (page) => page.languages!.textAlternatives, (piece) => `${piece.kind}|${piece.text}|${piece.declared}`)
    .map((entry) => ({ ...pieceRow(entry.example), pages: pagesText(entry.pages, measured.length), where: entry.example.path.join(" >>> ") }))
    .sort((a, b) => VERDICT_ORDER.indexOf(a.verdict as string) - VERDICT_ORDER.indexOf(b.verdict as string));
  return {
    examined: true,
    method: `Op elke pagina zijn de woorden vastgelegd die hulpsoftware voorleest en die een ziende gebruiker niet als tekst ziet: de alt-tekst van een afbeelding, aria-label, title, aria-description, de titel van een tekening (svg), de waarde van een invoerknop en de voorbeeldtekst van een veld. Bij elk staat de taal die er in de code voor geldt (\`declaredLang\`: een eigen lang-attribuut of dat van het dichtstbijzijnde element eromheen) en wat twee taalherkenners erin vinden (\`detected\`). \`verdict\` volgt de regels van \`loep lang\`: 'mismatch' als beide herkenners zeker zijn van dezelfde andere taal, 'cantTell' als het stuk korter is dan ${measured[0]!.languages!.minWords} woorden of de herkenners het oneens of onzeker zijn; lees die zelf. Verborgen elementen tellen niet mee. Rijen die op een andere taal wijzen, staan bovenaan.`,
    pagesExamined: measured.length,
    piecesExamined: rows.length,
    totals: Object.fromEntries(VERDICT_ORDER.map((verdict) => [verdict, rows.filter((row) => row.verdict === verdict).length])),
    rows,
  };
}

const primaryLang = (code: string | null | undefined): string | null => (code ? code.toLowerCase().split(/[-_]/)[0]! || null : null);
/** The blocks of a page are cut at this many rows in the dossier; every row is in a file next to it. */
const BLOCK_ROWS = 60;
/** Where every row of `language.textBlocks` goes when there are more than the dossier shows, relative to the run. */
export const BLOCK_ROWS_FILE = "tasks/3.1.2/taalblokken.json";

/**
 * A file that belongs with a part of the dossier, too large to hold in it: its path relative to
 * the run and its content. Under a symbol, so the dossier itself never holds the content; whoever
 * writes the dossier writes these files next to it.
 */
export const SIDE_FILE = Symbol("sideFile");
export interface SideFile {
  path: string;
  content: unknown;
}

/** Every side file in a dossier, wherever a part put it. */
export function sideFilesOf(value: unknown): SideFile[] {
  if (value === null || typeof value !== "object") return [];
  const own = (value as { [SIDE_FILE]?: SideFile })[SIDE_FILE];
  return [...(own ? [own] : []), ...Object.values(value).flatMap(sideFilesOf)];
}
/** From this share of the measured words on, the text of a page is in that language as a whole. */
export const WHOLE_PAGE_SHARE = 0.8;

/**
 * The languages the detectors are sure of for a piece. eld knows no Frisian and reads it as Dutch;
 * when cld3 is sure of Frisian, eld's Dutch is that same Frisian text and does not count as Dutch.
 */
export function sureLanguages(piece: LanguagePiece): string[] {
  const found = Object.entries(piece.detected).filter((entry): entry is [string, string] => entry[1] !== null);
  const frisian = found.some(([id, language]) => id === "cld3" && language === "fy");
  return [...new Set(found.map(([id, language]) => (frisian && id === "eld" && language === "nl" ? "fy" : language)))];
}

/** The one language the detectors agree on, when every one of them is sure (eld's Dutch for cld3's Frisian counts as agreement). */
function agreed(piece: LanguagePiece): string | null {
  const sure = sureLanguages(piece);
  const all = Object.values(piece.detected);
  return all.length > 0 && all.every((language) => language !== null) && sure.length === 1 ? sure[0]! : null;
}

/** The main language of a page, its share of the words, and the share that is in it while no lang in the code says so. */
interface MainLanguage {
  language: string;
  share: number;
  unmarkedShare: number;
}

/**
 * The language most of the words of a page are in, from the blocks the detectors agree on, with the
 * share of those words it has. Null when no block is long enough for them.
 */
export function mainLanguageOf(blocks: LanguagePiece[]): MainLanguage | null {
  const words = new Map<string, number>();
  const unmarked = new Map<string, number>();
  for (const block of blocks) {
    const language = agreed(block);
    if (!language) continue;
    words.set(language, (words.get(language) ?? 0) + block.words);
    if (primaryLang(block.declared) !== language) unmarked.set(language, (unmarked.get(language) ?? 0) + block.words);
  }
  const total = [...words.values()].reduce((sum, count) => sum + count, 0);
  const [language, count] = [...words.entries()].sort((a, b) => b[1] - a[1])[0] ?? [];
  return language ? { language, share: count! / total, unmarkedShare: (unmarked.get(language) ?? 0) / total } : null;
}

/**
 * The language the text of a page is in as a whole, when it is not the one its lang names: a matter for
 * 3.1.1. Null otherwise. Text inside an element with the right lang of its own, such as `<main lang="en">`,
 * already tells assistive technology its language (#979): when that holds for at least half of the words,
 * what is left outside it is for 3.1.2.
 */
export function wholePageInOtherLanguage(main: MainLanguage | null, pageLang: string | null): string | null {
  return main && pageLang && main.share >= WHOLE_PAGE_SHARE && main.unmarkedShare > main.share / 2 && main.language !== primaryLang(pageLang) ? main.language : null;
}

/**
 * How strongly a block of text on a page points at another language than the one expected for it
 * (WCAG 3.1.2): 2 when every detector is sure of the same other language, 1 when at least one is
 * sure of another language and none of the expected one, 0 when the block says nothing. The
 * expected language is the lang that holds in the code, or without any lang the main language of
 * the page, so that a page without lang (a 3.1.1 matter) does not turn every block into a row. On a
 * page whose text is wholly in another language than its lang (`wholeOther`), the blocks in that
 * language are 3.1.1 too. A single sure detector is enough only from SURE_WORDS words on.
 *
 * eld takes Frisian for Dutch. Where Frisian is expected, its Dutch is that known error and does
 * not count. Where eld says Dutch and cld3 Frisian, the block may be either: it counts as Frisian,
 * but as one sure answer, not as agreement.
 */
export function blockStrength(block: LanguagePiece, main: string | null, pageLang: string | null, wholeOther: string | null): number {
  const expected = primaryLang(block.declared) ?? main;
  if (expected === null) return 0;
  const { eld, cld3 } = block.detected;
  const mixed = eld === "nl" && cld3 === "fy";
  const counted = Object.entries(block.detected).filter(([id, language]) => language !== null && !(id === "eld" && language === "nl" && (expected === "fy" || mixed))).map(([, language]) => language!);
  const sure = [...new Set(counted)];
  if (sure.length === 0 || sure.includes(expected)) return 0;
  if (wholeOther && sure.every((language) => language === wholeOther) && primaryLang(block.declared) === primaryLang(pageLang)) return 0;
  const all = Object.values(block.detected);
  if (!mixed && counted.length === all.length && sure.length === 1) return 2;
  return block.words >= SURE_WORDS ? 1 : 0;
}

/** The pages whose text is wholly in another language than their lang (3.1.1), from the blocks the detectors read. */
function pagesInAnotherLanguage(run: RunData): Record<string, unknown> {
  const measured = run.pages.filter((page) => page.languages?.textBlocks);
  if (measured.length === 0) return { examined: false, note: "De tekstblokken van de pagina's zijn in deze run niet op hun taal gemeten (de run is ouder dan de meting)." };
  const rows = measured.flatMap((page) => {
    const main = mainLanguageOf(page.languages!.textBlocks!);
    const other = wholePageInOtherLanguage(main, page.facts.lang ?? null);
    return other ? [{ page: page.label, lang: page.facts.lang, mainLanguage: other, share: Math.round(main!.share * 100) / 100, blocksFile: `${page.dir}/probes/languages.json` }] : [];
  });
  const markedInCode = measured.flatMap((page) => {
    const main = mainLanguageOf(page.languages!.textBlocks!);
    const lang = page.facts.lang ?? null;
    if (!main || !lang || main.share < WHOLE_PAGE_SHARE || main.language === primaryLang(lang) || wholePageInOtherLanguage(main, lang)) return [];
    return [{ page: page.label, lang, mainLanguage: main.language, share: Math.round(main.share * 100) / 100, markedShare: Math.round((1 - main.unmarkedShare / main.share) * 100) / 100, blocksFile: `${page.dir}/probes/languages.json` }];
  });
  return {
    examined: true,
    method: `Op elke pagina zijn de zichtbare tekstblokken van ${measured[0]!.languages!.minWords} woorden of meer door twee taalherkenners gelezen. Een pagina staat hier als minstens ${WHOLE_PAGE_SHARE * 100}% van de woorden waarover de herkenners het eens zijn, in een andere taal is dan haar lang-attribuut noemt (\`share\`) en het grootste deel van die woorden niet in een element staat dat die taal opgeeft. Een pagina waar dat wel zo is, staat onder \`markedInCode\`, met het deel van die woorden waarvoor het geldt (\`markedShare\`). Elk blok met wat de herkenners vonden, staat in \`blocksFile\`.`,
    pagesExamined: measured.length,
    rows,
    markedInCode,
  };
}

/** The blocks of visible text on the pages in which the detectors find another language than the one that holds there (WCAG 3.1.2). */
function pageBlocksLanguage(run: RunData): Record<string, unknown> {
  const measured = run.pages.filter((page) => page.languages?.textBlocks);
  if (measured.length === 0) return { examined: false, note: "De tekstblokken van de pagina's zijn in deze run niet op hun taal gemeten (de run is ouder dan de meting). Lees de volledige tekst zoals in stap 2." };
  const mains = new Map(measured.map((page) => [page.label, mainLanguageOf(page.languages!.textBlocks!)]));
  const keyOf = (block: LanguagePiece): string => `${block.text}|${block.declared}`;
  const strengths = new Map<string, number>();
  const flagged = (page: PageData) =>
    page.languages!.textBlocks!.filter((block) => {
      const main = mains.get(page.label) ?? null;
      const found = blockStrength(block, main?.language ?? null, page.facts.lang ?? null, wholePageInOtherLanguage(main, page.facts.lang ?? null));
      if (found > 0) strengths.set(keyOf(block), Math.max(found, strengths.get(keyOf(block)) ?? 0));
      return found > 0;
    });
  const rows = group({ ...run, pages: measured }, flagged, keyOf)
    .map((entry) => ({ strength: strengths.get(keyOf(entry.example))!, words: entry.example.words, row: { ...pieceRow(entry.example), pointsAt: sureLanguages(entry.example), tag: entry.example.tag, region: entry.example.region, where: entry.example.path.join(" >>> "), pages: pagesText(entry.pages, measured.length), ...inPartNotLoaded(run, entry.pages, entry.example.path.join(" >>> ")) } }))
    .sort((a, b) => b.strength - a.strength || b.words - a.words)
    .map((entry) => entry.row);
  const cut = measured.filter((page) => page.languages!.maxBlocks !== undefined && page.languages!.textBlocks!.length >= page.languages!.maxBlocks).map((page) => page.label);
  const mainText = (label: string): string | null => {
    const main = mains.get(label);
    return main ? `${main.language} (${Math.round(main.share * 100)}%)` : null;
  };
  const many = rows.length > BLOCK_ROWS;
  return {
    ...(many ? { [SIDE_FILE]: { path: BLOCK_ROWS_FILE, content: { criterion: "3.1.2", noteNl: "Elke rij van language.textBlocks, in dezelfde volgorde als in het dossier: de sterkste eerst.", rowCount: rows.length, rows } } satisfies SideFile } : {}),
    examined: true,
    method: `Op elke pagina, in de begintoestand en op de standaardbreedte, is elk zichtbaar tekstblok van ${measured[0]!.languages!.minWords} woorden of meer door twee taalherkenners gelezen, met de taal die er in de code voor geldt (\`declaredLang\`). Hier staan alleen de blokken waarin een herkenner zeker een andere taal vindt (\`pointsAt\`) en geen van beide zeker de verwachte taal: de lang in de code, of zonder lang de hoofdtaal van de pagina (\`mainLanguage\`, met het aandeel van de woorden). De sterkste rijen staan eerst: waar beide herkenners het eens zijn, daarna waar één van beide zeker is (alleen bij ${SURE_WORDS} woorden of meer), elk naar lengte. Fries dat de ene herkenner als Nederlands leest en de andere zeker als Fries, telt als Fries. Blokken in de verwachte taal, en kortere blokken, staan hier niet: die lees je in het tekstbestand. Hetzelfde blok op meer pagina's is één rij.`,
    pagesExamined: measured.length,
    mainLanguage: Object.fromEntries(measured.map((page) => [page.label, mainText(page.label)])),
    ...(cut.length > 0 ? { notAllBlocks: { pages: cut, note: `Op deze pagina's zijn de eerste ${measured[0]!.languages!.maxBlocks} tekstblokken gemeten; lees de rest in het tekstbestand.` } } : {}),
    rowCount: rows.length,
    rows: rows.slice(0, BLOCK_ROWS),
    ...(many ? { rowsNote: `De eerste ${BLOCK_ROWS} van ${rows.length} rijen, de sterkste eerst. Alle ${rows.length} rijen staan in dezelfde volgorde in \`allRowsFile\`; lees daar de rest.`, allRowsFile: BLOCK_ROWS_FILE } : {}),
  };
}

/** The text of every opened state of the site model and its language: what a menu, a dialog or a banner shows (WCAG 3.1.2). */
function statesLanguage(run: RunData): Record<string, unknown> {
  if (!run.siteModel) return { examined: false, note: "Deze run heeft geen sitemodel; er zijn geen geopende toestanden." };
  const states = reachedStates(run).filter((state) => run.stateEvidence?.[state.id]?.languages);
  if (states.length === 0) return { examined: false, note: "De tekst van de toestanden uit het sitemodel is in deze run niet als eigen onderdeel vastgelegd." };
  // What the pages already show is read there: per state only what is new.
  const onPages = new Set(run.pages.flatMap((page) => [...(page.languages?.textAlternatives ?? []).map((piece) => piece.text), ...(page.languages?.textBlocks ?? []).map((piece) => piece.text), ...page.facts.mainText.split(/\n+/).map((line) => line.trim())]));
  const pageText = run.pages.map((page) => page.facts.mainText).join("\n");
  const seen = new Set<string>();
  return {
    examined: true,
    method: "Elke toestand uit het sitemodel (de cookiemelding, elk geopend menu, venster en paneel, elk doorlopen proces) is geopend en gelezen: de volledige zichtbare tekst staat in `textFile`. Per toestand staan de tekstblokken en de tekstalternatieven en namen die nergens anders voorkwamen (niet op een pagina en niet in een eerdere toestand), met de taal die er in de code voor geldt en wat de twee taalherkenners erin vinden, zoals onder `textAlternativesAndNames`. Wat ook op de pagina's staat, is daar al gelezen.",
    statesExamined: states.length,
    rows: states.map((state) => {
      const found = run.stateEvidence![state.id]!.languages!;
      const fresh = [...(found.textBlocks ?? []), ...found.textAlternatives].filter((piece) => {
        const key = `${piece.kind === "tekst" ? "tekst" : "naam"}|${piece.text}`;
        if (seen.has(key) || onPages.has(piece.text) || (piece.kind === "tekst" && pageText.includes(piece.text))) return false;
        seen.add(key);
        return true;
      });
      return { state: state.id, textFile: state.files.text ?? null, newPieces: fresh.length, pieces: fresh.sort((a, b) => VERDICT_ORDER.indexOf(a.verdict) - VERDICT_ORDER.indexOf(b.verdict)).slice(0, 80).map(pieceRow) };
    }),
  };
}

const BOLD_KIND_NL: Record<StructureCandidates["boldLeads"][number]["kind"], string> = {
  "whole-paragraph": "hele alinea is vet",
  "lead-and-break": "vette tekst, dan een regeleinde, dan gewone tekst",
  "styled-block": "los blok, vetter of groter dan de tekst eronder",
};

export const headings: Extractor = (run, criterion) => {
  const pages = run.pages.map((page) => {
    const visible = page.facts.headings.filter((heading) => heading.visible && !heading.ax?.ignored);
    const levels = visible.map((heading) => heading.level ?? 0);
    const skipped: string[] = [];
    levels.forEach((level, index) => {
      const previous = levels[index - 1];
      if (previous !== undefined && level > previous + 1) skipped.push(`h${previous} -> h${level} bij "${visible[index]!.text.slice(0, 50)}"`);
    });
    return {
      page: page.label,
      h1Count: levels.filter((level) => level === 1).length,
      emptyHeadings: visible.filter((heading) => !norm(axName(heading) || heading.text)).length,
      skippedLevels: skipped,
      outline: visible.map((heading) => `${"  ".repeat(Math.max(0, (heading.level ?? 1) - 1))}h${heading.level} ${heading.text.slice(0, 70)}`),
    };
  });
  const structured = run.pages.every((page) => page.facts.structure !== undefined);
  const missing = { examined: false, note: "Deze kandidaten zijn in deze run niet verzameld (de run is ouder dan de meting). Zonder dit onderdeel is niet vastgesteld dat het patroon ontbreekt." };
  const total = run.pages.length;
  const shown = (heading: { level: number | null; text: string }): string => `h${heading.level} ${heading.text.slice(0, 70)}`;
  const candidates = <T extends { path: string[]; text: string }>(pick: (page: PageData) => T[], show: (item: T) => Record<string, unknown>) =>
    group(run, pick, (item) => `${where(item)}|${item.text}`).map((entry) => ({ ...show(entry.example), pages: pagesText(entry.pages, total), where: where(entry.example) }));
  return {
    pagesExamined: pages.length,
    headingsExamined: pages.reduce((sum, page) => sum + page.outline.length, 0),
    pages,
    contentBeforeHeading: structured
      ? {
          examined: true,
          method: "Per zichtbare kop is het blok bepaald waar hij de titel van is: het grootste omringende element waarin geen andere kop staat. Vastgelegd is welke zichtbare tekst binnen dat blok in de code vóór de kop staat, als dat samen niet meer dan 160 tekens is. Een schermlezer die van kop naar kop springt, slaat die tekst over.",
          rows: candidates((page) => page.facts.structure!.beforeHeading, (item) => ({ heading: shown(item), before: item.before, block: item.block.join(" >>> "), region: item.region })),
        }
      : { ...missing, rows: [] },
    candidates: structured
      ? {
          examined: true,
          note: "Kandidaten uit de code van elke pagina, geen bevindingen: een script ziet niet of een vette regel een tussenkop is. Beoordeel elke rij.",
          // One row per section: twenty cards under one heading are one observation.
          cardTitlesAtSectionLevel: group(
            run,
            (page) => {
              const sections = new Map<string, { level: number | null; sectionHeading: string; titles: string[]; path: string[] }>();
              for (const item of page.facts.structure!.cardTitlesAtSectionLevel) {
                const section = sections.get(`${item.level}|${item.sectionHeading}`) ?? { level: item.level, sectionHeading: item.sectionHeading, titles: [], path: item.path };
                sections.set(`${item.level}|${item.sectionHeading}`, section);
                section.titles.push(item.text);
              }
              return [...sections.values()];
            },
            (section) => `${section.level}|${section.sectionHeading}|${section.titles.join("|")}`,
          ).map((entry) => ({ sectionHeading: `h${entry.example.level} ${entry.example.sectionHeading.slice(0, 70)}`, cardTitlesAtThatLevel: entry.example.titles.length, examples: entry.example.titles.slice(0, 4).map((title) => `h${entry.example.level} ${title.slice(0, 60)}`), pages: pagesText(entry.pages, total), firstCardWhere: where(entry.example) })),
          headingsWithoutContent: candidates((page) => page.facts.structure!.headingsWithoutContent, (item) => ({ heading: shown(item), nextHeading: item.nextHeading, linksOrButtonsAfter: item.controlsAfter, textBeforeInSameBlock: item.before, region: item.region })),
          boldLeads: candidates((page) => page.facts.structure!.boldLeads, (item) => ({ tag: item.tag, boldText: item.text, kind: BOLD_KIND_NL[item.kind], followedBy: item.followedBy, region: item.region })),
          dashLines: candidates((page) => page.facts.structure!.dashLines, (item) => ({ tag: item.tag, firstLine: item.text, linesStartingWithDash: item.lineCount, lines: item.lines, region: item.region })),
        }
      : missing,
    inStates: headingsInStates(run, criterion),
  };
};

export const landmarks: Extractor = (run, criterion) => {
  const signature = (page: PageData): string => landmarkSignature(page.facts);
  return {
    pagesExamined: run.pages.length,
    variants: group(run, (page) => [signature(page)], (value) => value).map((entry) => ({ landmarks: entry.example.split(" | "), pages: pagesText(entry.pages, run.pages.length) })),
    pagesWithoutMain: run.pages.filter((page) => !page.facts.landmarks.some((landmark) => landmark.ax?.role === "main")).map((page) => page.label),
    inStates: landmarksInStates(run, criterion),
  };
};

type ImageFact = Facts["images"][number];
const imageKey = (image: ImageFact): string => [image.tag, image.ax?.ignored, image.ax?.role, axName(image), image.alt, image.src?.split("/").pop(), image.inInteractive, image.interactiveText, `${image.box.width}x${image.box.height}`].join("|");

/** One image as a reviewer reads it: what assistive technology gets, and which of the situations of 1.1.1 it is in. */
function imageRow(image: ImageFact): Record<string, unknown> {
  const ignored = image.ax?.ignored ?? image.ariaHidden;
  return {
    tag: image.tag,
    size: `${image.box.width}x${image.box.height}`,
    src: image.src?.split("/").pop() ?? null,
    alt: image.alt,
    accessibleName: axName(image) || null,
    hiddenFromAssistiveTech: ignored,
    insideControl: image.inInteractive ? `${image.inInteractive}: "${image.interactiveText}"` : null,
    context: image.context,
    // The three situations a reviewer has to tell apart.
    situation: ignored ? (image.inInteractive && image.interactiveText ? "verborgen, in bedieningselement met eigen tekst" : image.inInteractive ? "verborgen, in bedieningselement ZONDER tekst" : "verborgen, losstaand") : axName(image) ? "heeft toegankelijke naam" : "zichtbaar voor hulpsoftware ZONDER naam",
  };
}

/**
 * The images of every opened state of the site model that are not among the images of the pages:
 * what a menu, a dialog or a panel shows when it is open. Each with the states it was seen in.
 */
function imagesInStates(run: RunData, onPages: Set<string>): Record<string, unknown> {
  if (!run.siteModel) return { examined: false, note: "Deze run heeft geen sitemodel; er zijn geen geopende toestanden." };
  const states = reachedStates(run).filter((state) => run.stateEvidence?.[state.id]?.facts?.images !== undefined);
  if (states.length === 0) return { examined: false, note: "De afbeeldingen in de toestanden van het sitemodel zijn in deze run niet vastgelegd." };
  const rows = new Map<string, { image: ImageFact; states: string[]; count: number }>();
  const background = new Map<string, { item: Element; states: string[] }>();
  for (const state of states) {
    const evidence = run.stateEvidence![state.id]!;
    for (const image of (evidence.facts?.images ?? []).filter((entry) => entry.visible)) {
      if (onPages.has(imageKey(image))) continue;
      const row = rows.get(imageKey(image)) ?? { image, states: [], count: 0 };
      rows.set(imageKey(image), row);
      row.count++;
      if (!row.states.includes(state.id)) row.states.push(state.id);
    }
    for (const item of evidence.facts?.backgroundImages ?? []) {
      const key = `${item.backgroundImage}`;
      const row = background.get(key) ?? { item, states: [] };
      background.set(key, row);
      if (!row.states.includes(state.id)) row.states.push(state.id);
    }
  }
  return {
    examined: true,
    method: "In elke toestand uit het sitemodel (elke blokkade, elk geopend onderdeel en elk proces) zijn dezelfde feiten over afbeeldingen vastgelegd als op de pagina's: img, svg, role=img, canvas, object en embed, met wat hulpsoftware ervoor krijgt. Hieronder staan alleen de afbeeldingen die op geen pagina in de begintoestand voorkwamen; `states` zegt waar ze te zien waren. De schermafbeelding en de bestanden van een toestand staan bij die toestand in `siteStates`.",
    statesExamined: states.map((state) => state.id),
    imagesOnlyInStates: [...rows.values()].map((row) => ({ ...imageRow(row.image), occurrences: row.count, states: row.states, where: where(row.image), box: row.image.box })),
    cssBackgroundImages: [...background.values()].map((row) => ({ image: String(row.item.backgroundImage).slice(0, 120), text: row.item.text.slice(0, 60), states: row.states })),
  };
}

type Picture = NonNullable<PageData["pictures"]>["pictures"][number];
const SMALLEST_PICTURE = 16;

/**
 * What text recognition read in each picture of the pages and of the states, one row per picture
 * as it was drawn: the same logo on thirty pages is one row with the pages it is on.
 */
export function textInPictures(run: RunData): Record<string, unknown> {
  const sources: { label: string; report: NonNullable<PageData["pictures"]>; dir: string }[] = [
    ...run.pages.filter((page) => page.pictures).map((page) => ({ label: page.label, report: page.pictures!, dir: page.dir })),
    ...reachedStates(run)
      .filter((state) => run.stateEvidence?.[state.id]?.pictures)
      .map((state) => ({ label: state.id, report: run.stateEvidence![state.id]!.pictures!, dir: "" })),
  ];
  if (sources.length === 0) return { examined: false, note: "De afbeeldingen zijn in deze run niet met tekstherkenning gelezen." };
  const unavailable = sources.find((source) => source.report.unavailableNl)?.report.unavailableNl;
  const rows = new Map<string, { picture: Picture; crop: string | null; seen: Set<string> }>();
  const notRead: { picture: Picture; on: string }[] = [];
  for (const source of sources) {
    for (const picture of source.report.pictures) {
      if (!picture.sha256) {
        if (picture.box.width >= SMALLEST_PICTURE && picture.box.height >= SMALLEST_PICTURE) notRead.push({ picture, on: source.label });
        continue;
      }
      const row = rows.get(picture.sha256) ?? { picture, crop: picture.crop ? (source.dir ? `${source.dir}/${picture.crop}` : picture.crop) : null, seen: new Set<string>() };
      rows.set(picture.sha256, row);
      row.seen.add(source.label);
    }
  }
  const show = (row: { picture: Picture; crop: string | null; seen: Set<string> }): Record<string, unknown> => {
    const read = row.picture.ocr;
    return {
      kind: row.picture.kind,
      src: row.picture.src?.split("/").pop()?.slice(0, 120) ?? null,
      alt: row.picture.alt,
      size: `${row.picture.box.width}x${row.picture.box.height}`,
      ...("notReadNl" in read ? { notReadNl: read.notReadNl } : { hasText: read.hasText, recognisedText: read.text, words: read.words, confidence: read.confidence, ...(read.sparseWords ? { wordsOnlyAsScatteredText: read.sparseWords } : {}) }),
      ...(row.picture.ownText ? { ownTextOfTheElement: row.picture.ownText.slice(0, 120) } : {}),
      crop: row.crop,
      seenOn: [...row.seen].slice(0, 8).join(",") + (row.seen.size > 8 ? ` +${row.seen.size - 8}` : ""),
      where: row.picture.where,
    };
  };
  const all = [...rows.values()];
  const withText = all.filter((row) => !("notReadNl" in row.picture.ocr) && row.picture.ocr.hasText);
  return {
    examined: unavailable === undefined,
    ...(unavailable ? { note: unavailable } : {}),
    method: `Op elke pagina en in elke toestand uit het sitemodel is elke afbeelding van minstens ${SMALLEST_PICTURE} bij ${SMALLEST_PICTURE} pixels uitgesneden zoals ze getekend is: img, svg, role=img, canvas, object, embed en elk element met een achtergrondafbeelding. Elke uitsnede is gelezen met tekstherkenning (Tesseract), twee keer: als regels onder elkaar en als verspreide tekst, zoals \`loep ocr\` doet. Dezelfde afbeelding (dezelfde pixels) is één keer gelezen; \`seenOn\` noemt de pagina's en toestanden waar ze stond. \`hasText\` is waar bij minstens twee woorden die met vertrouwen zijn herkend. Bij een achtergrondafbeelding leest de herkenning ook de echte tekst van het element mee; die staat onder \`ownTextOfTheElement\`. Herkende tekst is een aanwijzing: of het een afbeelding van tekst is, beslist wie de uitsnede (\`crop\`) bekijkt. Onwaar is geen bewijs dat er geen tekst staat, zeker niet bij een lage \`confidence\` (0 tot 100) of een paar \`words\`: kijk dan ook naar de uitsnede.`,
    picturesRead: all.length,
    picturesWithText: withText.length,
    withText: withText.map(show),
    withoutText: all.filter((row) => !withText.includes(row)).map(show),
    notRead: notRead.slice(0, 20).map(({ picture, on }) => ({ kind: picture.kind, src: picture.src?.split("/").pop()?.slice(0, 120) ?? null, on, reasonNl: "notReadNl" in picture.ocr ? picture.ocr.notReadNl : null })),
    notReadCount: notRead.length,
  };
}

/** Every piece of non-text content and what assistive technology gets for it. */
export const images: Extractor = (run) => {
  const visible = (page: PageData) => page.facts.images.filter((image) => image.visible);
  const grouped = group(run, visible, imageKey);
  const rows = grouped.map((entry) => ({ ...imageRow(entry.example), occurrences: entry.count, pages: pagesText(entry.pages, run.pages.length), where: where(entry.example), firstPage: entry.pages[0], box: entry.example.box }));
  return {
    pagesExamined: run.pages.length,
    imagesExamined: run.pages.reduce((sum, page) => sum + visible(page).length, 0),
    uniqueImages: rows.length,
    cssBackgroundImages: group(run, (page) => page.facts.backgroundImages, (item) => `${item.backgroundImage}`).map((entry) => ({ image: String(entry.example.backgroundImage).slice(0, 120), text: entry.example.text.slice(0, 60), pages: pagesText(entry.pages, run.pages.length) })),
    rows,
    inStates: imagesInStates(run, new Set(grouped.map((entry) => imageKey(entry.example)))),
    textInPictures: textInPictures(run),
  };
};

/** Names of picture formats; "svg" and the like say how a picture was saved, never where a link goes. */
const PICTURE_FORMAT = /(^|[^\p{L}\p{N}])(png|jpe?g|gif|svg|webp|avif|bmp|tiff?|ico)(?=$|[^\p{L}\p{N}])/iu;
/** Document formats, in groups that are the same to a reader. */
const DOCUMENT_FORMATS: [RegExp, RegExp][] = [
  [/(^|[^\p{L}\p{N}])pdf(?=$|[^\p{L}\p{N}])/iu, /\.pdf$/i],
  [/(^|[^\p{L}\p{N}])(docx?|odt|rtf)(?=$|[^\p{L}\p{N}])/iu, /\.(docx?|odt|rtf)$/i],
  [/(^|[^\p{L}\p{N}])(xlsx?|ods|csv)(?=$|[^\p{L}\p{N}])/iu, /\.(xlsx?|ods|csv)$/i],
  [/(^|[^\p{L}\p{N}])(pptx?|odp)(?=$|[^\p{L}\p{N}])/iu, /\.(pptx?|odp)$/i],
];
const PICTURE_ADDRESS = /\.(png|jpe?g|gif|svg|webp|avif|bmp|tiff?|ico)$/i;
/** An address that names any kind of file, a web page included: only then does it say that the format in the name is wrong. */
const FILE_ADDRESS = /\.(pdf|docx?|odt|rtf|xlsx?|ods|csv|pptx?|odp|zip|html?|aspx?|php|png|jpe?g|gif|svg|webp)$/i;
/** What is left of a file or of the code: a camera or export number, a size in pixels, a class name, a value that was never filled in. */
const LEFTOVER = /\b(img|dsc|dscn|image|icon|thumb|screenshot)[-_ ]?\d{2,}\b|\b\d{3,4}x\d{3,4}(px)?\b|(^|\s)[a-z0-9]+_[a-z0-9_]+(?=$|\s)|\b(thumbnail|undefined|placeholder|btn|cta)\b|\[object \w+\]|\{\{/i;

export const TECHNICAL_NAME = "technische rest in de naam";

/** Whether the name of a link holds a format that its destination does not have, or a leftover of a file name or of the code (WCAG 2.4.4). An address as link text is not meant. */
export function technicalName(name: string, href: string | null): boolean {
  if (/:\/\/|www\.|@/i.test(name)) return false;
  const address = (href ?? "").replace(/[?#].*$/, "");
  if (PICTURE_FORMAT.test(name) && !PICTURE_ADDRESS.test(address)) return true;
  if (FILE_ADDRESS.test(address) && DOCUMENT_FORMATS.some(([inName]) => inName.test(name)) && !DOCUMENT_FORMATS.some(([inName, inAddress]) => inName.test(name) && inAddress.test(address))) return true;
  return LEFTOVER.test(name);
}

const GENERIC_LINK = /^(lees meer|meer|klik hier|hier|verder|meer informatie|link|bekijk|download|details|more|read more|click here)$/i;

export const ARIA_LABEL_REPLACES = "aria-label vervangt de zichtbare tekst door iets anders";

/** An aria-label that says something else than the text a sighted user reads in the clickable area. */
export function ariaLabelReplacesText(name: string, ariaLabel: string | null, visibleText: string): boolean {
  const [heard, labelled, seen] = [norm(name), norm(ariaLabel), norm(visibleText)];
  if (!labelled || !seen || heard !== labelled) return false;
  return !heard.includes(seen.slice(0, 60)) && !seen.includes(heard);
}

/**
 * The links or controls of a page with, after them, those that were on screen only in the narrow window
 * or at 320 wide: a menu button, or the links of a mobile menu. Those carry `seenAt`. Each window is a load
 * of its own, where a banner or a generated id can shift paths, so an element counts as the same by its content key.
 */
function withNarrowOnly<T extends IdentifiableElement>(standard: T[], narrower: [string, T[] | undefined][]): (T & { seenAt?: string[] })[] {
  const content = contentKey;
  const wide = new Set(standard.map(content));
  const only = new Map<string, T & { seenAt: string[] }>();
  for (const [seenAt, items] of narrower) {
    for (const item of items ?? []) {
      if (wide.has(content(item))) continue;
      const known = only.get(content(item));
      if (known) {
        if (!known.seenAt.includes(seenAt)) known.seenAt.push(seenAt);
      } else only.set(content(item), { ...item, seenAt: [seenAt] });
    }
  }
  return [...standard, ...only.values()];
}

export const links: Extractor = (run, criterion) => {
  const shown = (link: PageData["facts"]["links"][number]): boolean => link.visible && !link.ax?.ignored;
  const visible = (page: PageData) => withNarrowOnly(page.facts.links.filter(shown), [[NARROW_SEEN, page.narrow?.links.filter(shown)], [`${SMALLEST_WIDTH} breed`, page.smallest?.links.filter(shown)]]);
  const grouped = group(run, visible, (link) => `${linkKey(link)}|${link.seenAt?.join(",") ?? ""}`);
  const byName = new Map<string, Set<string>>();
  for (const entry of grouped) byName.set(norm(axName(entry.example)), new Set([...(byName.get(norm(axName(entry.example))) ?? []), entry.example.href ?? ""]));
  // Older runs recorded the text of the parent element as `sentence`, whatever that parent was.
  const scoped = run.pages.every((page) => page.facts.links.every((link) => link.sentenceFrom !== undefined));
  const inStates = newInStates(run, { pick: (facts) => facts.links.filter((link) => link.visible && !link.ax?.ignored), all: (facts) => facts.links });
  for (const row of inStates) byName.set(norm(axName(row.item)), new Set([...(byName.get(norm(axName(row.item))) ?? []), row.item.href ?? ""]));
  const rows = grouped.map((entry) => {
    const { flags, detail } = linkFlags(entry.example, byName, scoped, criterion);
    return { ...detail, flags, ...(entry.example.seenAt ? { seenAt: entry.example.seenAt } : {}), occurrences: entry.count, pages: pagesText(entry.pages, run.pages.length), where: flags.length ? where(entry.example) : undefined };
  });
  const stateRows = inStates.map((row) => ({ row, ...linkFlags(row.item, byName, scoped, criterion) }));
  const notExamined = statesNotExaminedNl(run);
  return {
    sentenceScope: scoped
      ? "`sentence` is de tekst van het dichtstbijzijnde element p, li, td, th, dd of figcaption om de link (zie `sentenceFrom`), en is leeg als de link niet in zo'n element staat of als dat element niets anders bevat dan de link zelf. `parentItem` is de tekst van het lijstitem waar de lijst met de link in staat: ook die context krijgt een lezer van hulpsoftware bij de link. `parent` is dan het soort ouderelement."
      : "Oudere run: `sentence` is de tekst van het ouderelement van de link, wat dat ook is (een hele kaart of kolom kan). Het telt niet als zin, alinea, lijstregel of tabelcel.",
    sentenceIsSentence: scoped,
    pagesExamined: run.pages.length,
    linksExamined: run.pages.reduce((sum, page) => sum + visible(page).length, 0),
    onlyInNarrowWindows: "Een link die alleen in het venster van 360 pixels breed of op 320 pixels breed zichtbaar was, zoals in een mobiel menu, staat er ook in, met `seenAt`. Een rij zonder `seenAt` is gezien in het standaardvenster.",
    uniqueLinks: rows.length,
    flagged: rows.filter((row) => row.flags.length > 0),
    unflagged: rows.filter((row) => row.flags.length === 0).map((row) => `${row.name} -> ${row.href}${row.seenAt ? ` (alleen ${row.seenAt.join(", ")})` : ""}`),
    inStates: !readsStates("links", criterion) ? undefined : notExamined
      ? { examined: false, note: notExamined }
      : {
          examined: true,
          method: `${STATES_SEE_NL} Van de links die alleen in een toestand te zien waren, staan de links met een kenmerk in \`flagged\`, met dezelfde kenmerken als op de pagina's; de rest staat als 'naam -> bestemming [toestanden]' in \`unflagged\`. Voor 'zelfde naam, verschillende bestemming' tellen de pagina's en de toestanden samen.`,
          statesExamined: statesWithFacts(run).length,
          linksOnlyInStates: stateRows.length,
          flagged: stateRows.filter((entry) => entry.flags.length > 0).map(({ row, flags, detail }) => ({ ...detail, flags, occurrences: row.count, ...seenWhere(row), where: where(row.item) })),
          unflagged: stateRows.filter((entry) => entry.flags.length === 0).slice(0, MAX_UNFLAGGED_IN_STATES).map(({ row, detail }) => `${detail.name} -> ${detail.href} [${statesLine(seenWhere(row))}]`),
          ...(stateRows.filter((entry) => entry.flags.length === 0).length > MAX_UNFLAGGED_IN_STATES ? { unflaggedLeftOut: stateRows.filter((entry) => entry.flags.length === 0).length - MAX_UNFLAGGED_IN_STATES } : {}),
        },
  };
};

type LinkFact = Facts["links"][number];
const linkKey = (link: LinkFact): string => `${norm(axName(link))}|${link.href}`;

/** What a reviewer of a link needs, and the flags of 2.4.4 and 4.1.2 on it. `byName` holds the destinations of each name. */
function linkFlags(link: LinkFact, byName: Map<string, Set<string>>, scoped: boolean, criterion: string | undefined): { flags: string[]; detail: { name: string; href: string | null; region: string | null; context: string } & Record<string, unknown> } {
  const name = axName(link);
  // What a sighted user reads in the clickable area: the link's own text, or the card it is stretched over.
  const visibleText = link.text || link.coveredText || "";
  const flags = [
    !norm(name) ? "geen toegankelijke naam" : null,
    GENERIC_LINK.test(name.trim()) ? "algemene linktekst" : null,
    (byName.get(norm(name))?.size ?? 0) > 1 ? "zelfde naam, verschillende bestemming" : null,
    ariaLabelReplacesText(name, link.ariaLabel, visibleText) ? ARIA_LABEL_REPLACES : null,
    // Only whoever judges the purpose of a link has a step for it.
    criterion === "2.4.4" && technicalName(name, link.href) ? TECHNICAL_NAME : null,
    link.target === "_blank" ? "opent nieuw venster" : null,
  ].filter((flag): flag is string => flag !== null);
  // A sentence that only repeats the link says nothing more than the link does.
  const sentence = link.sentence && norm(link.sentence) !== norm(link.text) && norm(link.sentence) !== norm(name) ? link.sentence : null;
  const extra = flags.length
    ? {
        sentence,
        ...(link.parentItem ? { parentItem: link.parentItem } : {}),
        sentenceFrom: scoped ? (link.sentenceFrom ?? null) : "ouderelement (niet beperkt tot zin of lijstregel)",
        parent: link.parentTag ?? undefined,
        contextFrom: link.contextFrom === "block" ? "kop van hetzelfde blok; de link staat in de code vóór die kop" : link.contextFrom === "preceding" ? "voorafgaande kop" : undefined,
        visibleText: visibleText.slice(0, 120) || null,
      }
    : {};
  return { flags, detail: { name, href: link.href, region: link.region, context: link.context, ...extra } };
}

const PERSONAL = /(naam|name|e-?mail|telefoon|phone|tel\b|adres|address|postcode|woonplaats|geboorte|birth|straat|huisnummer|voornaam|achternaam|organisatie|bedrijf)/i;

/** Buttons, form fields and other controls: role, name, label and state as assistive technology gets them. */
export const HIDDEN_INPUT = "invoer verborgen, label zichtbaar";

const hexColour = (colour: number[]): string => `#${colour.slice(0, 3).map((value) => value.toString(16).padStart(2, "0")).join("")}`;

const SIGNALS_NL: Record<string, string> = { "click-listener": "klik-listener", onclick: "onclick-attribuut", "cursor: pointer": "cursor: pointer", "a-without-href": "a zonder href" };

const VIEWPORT_PROBES = [
  ["reflow", "320x256"],
  ["zoom200", "640x400"],
  ["portrait", "800x1280"],
] as const;

/** Paths of everything that got keyboard focus on a page: by itself on load, with Tab, or with the arrow keys. */
export function reachedByKeyboard(page: PageData): Set<string> {
  return new Set([...(page.tabwalk.initialFocus ? [where(page.tabwalk.initialFocus)] : []), ...page.tabwalk.stops.map((stop) => where(stop)), ...(page.tabwalk.arrowReach ?? []).flatMap((entry) => entry.reached.map((item) => item.where))]);
}

/** Elements that respond to a click without being a control, at the standard width and at the narrower ones. */
function clickableNotFocusable(run: RunData): Record<string, unknown> {
  if (!run.pages.every((page) => page.facts.clickables !== undefined)) {
    return { examined: false, note: "Klikbare elementen die geen standaardelement zijn (een div met een klik-handler, een a zonder href), zijn in deze run niet verzameld. Dat de lijst leeg is, zegt dus niets.", rows: [] };
  }
  const perPage = (page: PageData) => {
    const reached = reachedByKeyboard(page);
    const seen = new Map<string, Clickable & { seenAt: string[]; tabStop: boolean }>();
    const add = (items: Clickable[] | undefined, viewport: string): void => {
      for (const item of items ?? []) {
        const existing = seen.get(where(item));
        if (existing) existing.seenAt.push(viewport);
        else seen.set(where(item), { ...item, seenAt: [viewport], tabStop: reached.has(where(item)) });
      }
    };
    add(page.facts.clickables, "1280x800");
    for (const [probe, viewport] of VIEWPORT_PROBES) add(page[probe].clickables, viewport);
    return [...seen.values()];
  };
  const rows = group(run, perPage, (item) => [item.tag, item.text.slice(0, 40), item.html, item.region, item.seenAt.join(","), item.tabStop].join("|")).map((entry) => {
    const item = entry.example;
    return {
      tag: item.tag,
      html: item.html,
      visibleText: item.text.slice(0, 80) || null,
      role: item.ax?.role ?? null,
      accessibleName: axName(item) || null,
      hiddenFromAssistiveTech: item.ax?.ignored ?? null,
      tabindex: item.tabindex,
      focusable: item.ax?.properties.focusable === true || item.focusable,
      tabStop: item.tabStop,
      clickableBecause: item.signals.map((signal) => SIGNALS_NL[signal] ?? `attribuut ${signal}`),
      seenAt: item.seenAt,
      region: item.region,
      occurrences: entry.count,
      pages: pagesText(entry.pages, run.pages.length),
      where: where(item),
      firstPage: entry.pages[0],
      box: item.box,
    };
  });
  const inStates = clickablesInStates(run, new Map(run.pages.map((page) => [page.item.url, indexOnLoad(perPage(page))])));
  return {
    examined: true,
    method: "Op elke pagina is elk zichtbaar element verzameld dat op een klik reageert zonder een bedieningselement te zijn: het heeft een klik-listener, een onclick-attribuut, een attribuut als data-toggle of een handje als muisaanwijzer, of het is een a zonder href. Niet meegenomen zijn echte bedieningselementen (a met href, button, invoervelden, elementen met een bedieningsrol of tabindex), wat daarbinnen staat, en omhulsels om een echt bedieningselement. `role` en `accessibleName` komen uit de toegankelijkheidsboom. `tabStop` zegt of de Tab-proef of de pijltjestoetsen het element bereikten (gemeten op 1280 pixels breed). `seenAt` noemt de vensterafmetingen waarop het element zichtbaar was; op de smallere afmetingen is niet met Tab gelopen, daar zegt `focusable` of het element focus kan krijgen. Een handler die op een omringend element of op het document is gezet, is alleen via het attribuut of de muisaanwijzer herkend. Hetzelfde is verzameld in elke geopende toestand uit het sitemodel, zoals een chatvenster, een dialoog of een uitgeklapt menu. Een rij met `states` stond niet op de pagina's zoals ze laadden en verscheen pas in de genoemde toestanden; `capturedOn` noemt de pagina waarop de toestand werd geopend, `seenAt` het venster van de toestand en `screenshots` de schermafbeelding van dat venster en van de hele pagina in die toestand. Of een element al op de pagina stond, volgt uit de code van de pagina en niet uit de toegankelijkheidsboom, want een geopende dialoog verbergt de rest van de pagina daarin: tag, tekst, label, aria-label, linkdoel, gebied en de openingstag zonder gegenereerde id's. Gelijke elementen zijn geteld: had de pagina vier keer dezelfde link en de toestand vijf keer, dan is er één nieuw. Een element met tekst dat op dezelfde plek staat met dezelfde tekst, telt ook als al aanwezig; een element zonder tekst alleen met dezelfde openingstag onder hetzelfde omringende element. Bij zo'n rij is `tabStop` waar als een Tab-loop in de toestand het element bereikte; dat bewijst ook dat de toestand toen open was. Onwaar is het alleen als de lopen de hele toestand zagen (`sawAllOfState`): de loop vooruit kwam terug bij zijn eerste stop, of verliet het document terwijl de loop terug met Shift+Tab vanaf dezelfde plek het document ook verliet, en de toestand stond voor en direct na de loop nog open. Anders is `tabStop` null, bijvoorbeeld na 60 stops, als de loop vastliep of als de toestand voor of na de loop dicht was. `statesExamined` zegt per toestand hoe de lopen eindigden, met in `why` waarom ze niet de hele toestand zagen, hoeveel klikbare elementen nieuw waren (`newClickables`) en, boven de 30 per toestand, hoeveel er zijn weggelaten (`leftOut`, met de openingstags in `leftOutHtml`); wat op een plek staat waar de pagina niets had, gaat daarbij voor. Per pagina en per toestand verzamelt de browser hoogstens 150 klikbare elementen, in de volgorde van de code; `collectorLimitReached` zegt dat die grens is bereikt en dat er verderop meer kan staan.",
    elementsExamined: run.pages.reduce((sum, page) => sum + perPage(page).length, 0) + inStates.examined,
    uniqueElements: rows.length + inStates.rows.length,
    ...(inStates.states.length > 0 ? { statesExamined: inStates.states } : {}),
    rows: [...rows, ...inStates.rows],
  };
}

/** An element that had focus, by its place, tag and the start of its text (a walk keeps 60 characters of it). */
const focusKey = (path: string[], tag: string, text: string): string => [elementPath({ path }), tag, domName({ tag, path, text }).slice(0, 40)].join("|");

/** Rows per state at most: a state that rebuilds the page would otherwise fill the dossier with what was there already. */
const MAX_STATE_CLICKABLES = 30;
/** Clickables the browser script collects per page or state at most, in the order of the document (`MAX_CLICKABLES` in inpage.js). */
const COLLECTED_CLICKABLES = 150;

/**
 * The clickables of every opened state of the site model that are not among those of the pages:
 * what appears only after an interaction, such as the close button of a chat window. What the
 * page of the state already had when it loaded is a row of that page and is left out here
 * (`newInState`). Whether it is a Tab stop comes from the walks in that state: true when one
 * reached it, false only after a walk that saw all of the state, null otherwise.
 */
function clickablesInStates(run: RunData, onPages: Map<string, OnLoadIndex>): { examined: number; states: Record<string, unknown>[]; rows: Record<string, unknown>[] } {
  const onAnyPage = mergeOnLoad(onPages.values());
  const states = reachedStates(run).filter((state) => run.stateEvidence?.[state.id]?.facts?.clickables !== undefined);
  const found = new Map<string, { item: Clickable; tabStop: boolean | null; states: string[]; capturedOn: string[]; seenAt: string[]; screenshots: string[]; count: number }>();
  const examinedStates: Record<string, unknown>[] = [];
  let examined = 0;
  for (const state of states) {
    const evidence = run.stateEvidence![state.id]!;
    const walks = stateWalkValidity(evidence.tabwalk, evidence.focusCovered, evidence.heldAfterZoom200);
    const wentRound = walks.sawAll;
    // An element only the state has that got focus was reached, whether or not the state held all through the walk.
    // The walk back ran in a second opening, so a stop is matched by its place with the numbers in ids as 0, its tag and its text.
    const reached = new Set([...(evidence.tabwalk?.stops ?? []).map((stop) => focusKey(stop.path, stop.tag, stop.text)), ...(evidence.focusCovered?.walks ?? []).flatMap((walk) => walk.stops.map((stop) => focusKey(stop.where.split(" >>> "), stop.tag, stop.text)))]);
    const viewport = state.viewport ? `${state.viewport.width}x${state.viewport.height}` : "1280x800";
    const capturedOn = run.pages.find((page) => page.item.url === state.url)?.label ?? state.url;
    // A state opened on a page outside the sample is compared with every page.
    const onLoad = (state.url ? onPages.get(state.url) : undefined) ?? onAnyPage;
    const collected = evidence.facts?.clickables ?? [];
    const added = newInState(collected, onLoad);
    examined += collected.length;
    // Over the cap, what stands where the page had nothing goes first: a window added to the page, not a shifted sibling.
    const ranked = [...added.filter((item) => atNewPlace(item, onLoad)), ...added.filter((item) => !atNewPlace(item, onLoad))];
    const kept = ranked.slice(0, MAX_STATE_CLICKABLES);
    const left = ranked.slice(MAX_STATE_CLICKABLES);
    const pictures = [state.files.screenshot, state.files.screenshotFullPage].filter((file): file is string => typeof file === "string");
    for (const item of kept) {
      const tabStop = reached.has(focusKey(item.path, item.tag, item.text)) ? true : wentRound ? false : null;
      const key = [contentKey(item), tabStop].join("|");
      const row = found.get(key) ?? { item, tabStop, states: [], capturedOn: [], seenAt: [], screenshots: [], count: 0 };
      found.set(key, row);
      row.count++;
      if (!row.states.includes(state.id)) row.states.push(state.id);
      if (capturedOn && !row.capturedOn.includes(capturedOn)) row.capturedOn.push(capturedOn);
      if (!row.seenAt.includes(viewport)) row.seenAt.push(viewport);
      for (const picture of pictures) if (!row.screenshots.includes(picture)) row.screenshots.push(picture);
    }
    examinedStates.push({
      state: state.id,
      tabWalk: evidence.tabwalk ? (evidence.tabwalk.completedBy ? `${evidence.tabwalk.outcome} (${evidence.tabwalk.completedBy})` : evidence.tabwalk.outcome) : "niet gemeten",
      walksBack: evidence.focusCovered ? evidence.focusCovered.walks.map((walk) => `${walk.key}: ${walk.outcome}`) : "niet gemeten",
      sawAllOfState: wentRound,
      ...(walks.reasonNl ? { why: walks.reasonNl } : {}),
      newClickables: added.length,
      ...(left.length > 0 ? { leftOut: left.length, leftOutHtml: left.slice(0, 10).map((item) => item.html) } : {}),
      ...(collected.length >= COLLECTED_CLICKABLES ? { collectorLimitReached: true } : {}),
    });
  }
  const rows = [...found.values()].map(({ item, tabStop, states: seenIn, capturedOn, seenAt, screenshots, count }) => ({
    tag: item.tag,
    html: item.html,
    visibleText: item.text.slice(0, 80) || null,
    role: item.ax?.role ?? null,
    accessibleName: axName(item) || null,
    hiddenFromAssistiveTech: item.ax?.ignored ?? null,
    tabindex: item.tabindex,
    focusable: item.ax?.properties.focusable === true || item.focusable,
    tabStop,
    clickableBecause: item.signals.map((signal) => SIGNALS_NL[signal] ?? `attribuut ${signal}`),
    seenAt,
    region: item.region,
    occurrences: count,
    states: seenIn,
    capturedOn,
    screenshots,
    where: where(item),
    box: item.box,
  }));
  return { examined, states: examinedStates, rows };
}

/**
 * Controls that are on screen at none of the widths every page is measured at (1280, 360, 320)
 * and at a width between them, with the page measured at such a width and what each opened.
 */
export function betweenWidthsTable(run: RunData): Record<string, unknown> {
  const measured = run.pages.filter((page) => page.widths !== undefined);
  if (measured.length === 0) return { examined: false, note: "In deze run is niet gezocht naar bedieningselementen die alleen op een breedte tussen de gemeten breedtes verschijnen." };
  type Between = NonNullable<PageData["widths"]>;
  const rows = group({ ...run, pages: measured }, (page) => page.widths!.controls.map((control) => ({ ...control, page })), (control) => `${control.control}|${control.where}`).map((entry) => {
    const control = entry.example as Between["controls"][number] & { page: PageData };
    const at = control.page.widths!.measuredAt.find((width) => control.shownAt.includes(width.width));
    const opened = at?.opened.find((row) => row.where === control.where);
    return {
      control: control.control,
      role: control.role,
      accessibleName: control.name,
      onlyPictogram: control.iconOnly,
      shownAtWidths: control.shownAt,
      measuredAtWidth: at?.width ?? null,
      pageScreenshot: at ? `${control.page.dir}/${at.screenshot}` : null,
      controlScreenshot: control.screenshot ? `${control.page.dir}/${control.screenshot}` : null,
      ...(opened ? { opened: { controls: opened.controls, text: opened.text, addedToAccessibilityTree: opened.tree, screenshot: opened.screenshot ? `${control.page.dir}/${opened.screenshot}` : null, ...(opened.failedNl ? { failedNl: opened.failedNl } : {}) } } : { opened: "niet geopend: geen knop of uitklapper, of de grens van vier per breedte was bereikt" }),
      pages: pagesText(entry.pages, measured.length),
      where: control.where,
    };
  });
  return {
    examined: true,
    method: "Elke pagina is na het laden opnieuw opgemaakt op een reeks breedtes tussen 1280 en 320 pixels: elke 80 pixels, en aan beide kanten van elke breedte die de stijlregels van de pagina noemen (media- en containerquery's, ook in shadow roots). Per breedte zijn de bedieningselementen vastgelegd die in beeld waren. Hieronder staan de elementen die op geen van de gemeten breedtes (1280, 360 en 320) in beeld waren en op een breedte daartussen wel, zoals een knop 'Meer opties' die een kop alleen op een middelgrote breedte toont. Op de breedte die er de meeste toont, is de pagina vastgelegd (`pageScreenshot`), staat van elk element de rol en de naam voor hulpsoftware en een uitsnede, en is elke knop of uitklapper geopend: `opened` noemt de links en knoppen die verschenen, de nieuwe tekst en het deel van de toegankelijkheidsboom dat erbij kwam (`addedToAccessibilityTree`). Is de lijst leeg, dan toont geen breedte daartussen iets wat de gemeten breedtes niet tonen.",
    pagesExamined: measured.length,
    pagesNotLaidOut: measured.filter((page) => page.widths!.failedNl).map((page) => ({ page: page.label, reasonNl: page.widths!.failedNl })),
    widthsTried: [...new Set(measured.flatMap((page) => page.widths!.widthsTried))].sort((a, b) => b - a).length,
    controls: rows,
  };
}

type ControlFact = Facts["controls"][number];
/** An input that is not rendered, with a label that is, is a rebuilt control: on screen, but not operable. */
const rebuilt = (control: ControlFact): boolean => Boolean(control.hiddenBy) && control.labelVisible === true;
const shownControl = (control: ControlFact): boolean => control.visible || rebuilt(control);
const visibleControls = (facts: Facts): ControlFact[] => facts.controls.filter(shownControl);
const controlKey = (control: ControlFact): string => [control.tag, control.type, control.ax?.role, axName(control), control.text.slice(0, 60), control.region, control.autocomplete, rebuilt(control) ? control.labelText : ""].join("|");

/** Landmark and structure roles: an element with one of them is a region of the page, not a control. */
const REGION_ROLES = new Set(["main", "navigation", "banner", "contentinfo", "complementary", "region", "search", "form", "article", "section", "heading", "tabpanel", "log", "status", "list", "group"]);
/** Tags that are controls of their own. */
const INTERACTIVE_TAGS = new Set(["a", "button", "input", "select", "textarea", "summary", "details", "iframe", "video", "audio"]);

/** Roles of a control: an element with one of them needs a name, whatever its tabindex (a roving tabindex gives -1 to all items but one). */
const WIDGET_ROLES = /^(button|link|menuitem|menuitemcheckbox|menuitemradio|tab|option|checkbox|radio|switch|combobox|textbox|searchbox|slider|spinbutton|scrollbar|treeitem|gridcell|row)$/;

/** The id an element's path ends on, as the target of a link `#id`. */
const idOf = (element: { path: string[] }): string | null => /#([^\s>.:[]+)$/.exec(element.path.at(-1) ?? "")?.[1] ?? null;

/**
 * The ids that a link of the pages points at with `#id`, and the targets the skip link probe found: the places a
 * skip link moves focus to.
 */
function skipTargets(run: RunData): Set<string> {
  const ids = new Set<string>();
  for (const page of run.pages) {
    for (const link of page.facts.links) {
      const fragment = /#([^#]+)$/.exec(link.href ?? "")?.[1];
      if (fragment) ids.add(decodeURIComponent(fragment));
    }
    const target = page.skiplink?.aim?.target;
    if (target && "id" in target && target.id) ids.add(target.id);
  }
  return ids;
}

/**
 * An element that is only a place focus can be put by a skip link or a script: tabindex=-1, no role of a control,
 * and either a region role (`main` as the target of a skip link) or, without any role, an id a link points at.
 * It needs no name or role of a control. A nameless div with role=button and tabindex=-1, or an item of a toolbar
 * with a roving tabindex, is no such place and keeps its flags.
 */
const focusTargetOnly = (control: ControlFact, targets: Set<string>): boolean => {
  if (control.tabindex !== "-1" || WIDGET_ROLES.test(control.ax?.role ?? "") || INTERACTIVE_TAGS.has(control.tag)) return false;
  if (REGION_ROLES.has(control.ax?.role ?? "")) return true;
  const id = idOf(control);
  return id !== null && targets.has(id);
};

/**
 * Whether a field without `required` says in words that it must be filled in, and where: in its name or
 * its description. Only as a marking, "(verplicht)" or "verplicht" at the end, so not in a question
 * such as "Bent u verplicht verzekerd?" and not in "niet verplicht" (#960).
 */
export function requiredInWords(name: string, description: string | null | undefined): "naam" | "beschrijving" | null {
  const marked = (text: string): boolean => {
    const plain = norm(text);
    const word = "(?:verplicht(?: veld| in te vullen| invullen)?|vereist|required(?: field)?|mandatory)";
    // "Niet verplicht" and "geen verplicht veld" deny it; "velden met een * zijn verplicht" is about the form.
    const otherwise = /(?:^|[^a-z])(?:(?:niet|geen|zonder|not|non)[^a-z][^.;()]{0,30}|(?:velden|fields)[^a-z][^.;()]*)(?:verplicht|vereist|required|mandatory)/;
    return !otherwise.test(plain) && (new RegExp(`[([](?:[^)\\]]*[^a-z)\\]])?${word}(?![a-z])`).test(plain) || new RegExp(`(?:^|[^a-z])${word}[\\s.:*]*$`).test(plain));
  };
  return marked(name) ? "naam" : marked(description ?? "") ? "beschrijving" : null;
}

/** One control as a reviewer reads it, with the flags of 4.1.2, 1.3.5 and 2.5.3 on it. */
function controlRow(control: ControlFact, targets: Set<string>) {
  const name = axName(control);
  const visibleText = control.text || control.placeholder || "";
  const isField = ["input", "select", "textarea"].includes(control.tag) || ["textbox", "combobox", "listbox", "searchbox", "spinbutton"].includes(control.ax?.role ?? "");
  const personal = isField && PERSONAL.test(`${name} ${control.labelText ?? ""} ${control.name ?? ""} ${control.type ?? ""}`);
  const flags = [
    control.ax?.ignored ? "zichtbaar maar verborgen voor hulpsoftware" : null,
    !control.ax?.ignored && !focusTargetOnly(control, targets) && !norm(name) ? "geen toegankelijke naam" : null,
    !control.ax?.ignored && !focusTargetOnly(control, targets) && ["none", "generic", "presentation", null].includes(control.ax?.role ?? null) ? "geen rol" : null,
    norm(name) && norm(visibleText) && !norm(name).includes(norm(visibleText).slice(0, 40)) && control.tag !== "input" ? "zichtbare tekst zit niet in toegankelijke naam" : null,
    personal && !control.autocomplete ? "persoonsgegeven zonder autocomplete" : null,
    rebuilt(control) ? HIDDEN_INPUT : null,
  ].filter((flag): flag is string => flag !== null);
  const behind = (control.labelBackground ?? [255, 255, 255, 1]).slice(0, 3) as Rgb;
  const hiddenInput = rebuilt(control)
    ? {
        hiddenBy: control.hiddenBy,
        consequence: "Een invoerveld dat niet wordt weergegeven, kan geen focus krijgen en staat niet in de toegankelijkheidsboom. Het zichtbare vakje is opmaak van het label.",
        // The box a user sees, with the contrast of its border against what the label is painted on.
        drawnBox: (control.drawnBox ?? []).map((drawn) => ({
          pseudo: drawn.pseudo,
          size: `${drawn.width} x ${drawn.height}`,
          border: Number.parseFloat(drawn.borderWidth) > 0 && drawn.borderStyle !== "none" ? `${drawn.borderStyle} ${drawn.borderWidth} ${hexColour(drawn.borderColour)}` : "geen",
          fill: drawn.background[3] > 0 ? hexColour(drawn.background) : "doorzichtig",
          against: hexColour(behind),
          borderRatio: Number.parseFloat(drawn.borderWidth) > 0 && drawn.borderStyle !== "none" && drawn.borderColour[3] > 0 ? floorRatio(contrastRatio(drawn.borderColour.slice(0, 3) as Rgb, behind)) : null,
          fillRatio: drawn.background[3] > 0 ? floorRatio(contrastRatio(drawn.background.slice(0, 3) as Rgb, behind)) : null,
        })),
      }
    : undefined;
  const inWords = isField && !control.required && control.ax?.properties?.["required"] !== true ? requiredInWords(name, control.ax?.description) : null;
  return { hiddenInput, tag: control.tag, type: control.type, role: control.ax?.role ?? null, accessibleName: name || null, visibleText: visibleText.slice(0, 80) || null, label: control.labelText || null, description: control.ax?.description || null, required: control.required || undefined, ...(inWords ? { requiredInWords: inWords } : {}), autocomplete: control.autocomplete, states: control.ax?.properties, region: control.region, inForm: control.inForm || undefined, isField, flags };
}

/**
 * The controls that only an opened state showed: a field in a step of a process, the buttons of a cookie
 * banner, the close button of a dialog. Same flags as on the pages; every field and every flagged control
 * in full, the rest as one line each.
 */
function controlsInStates(run: RunData, criterion: string | undefined): Record<string, unknown> | undefined {
  if (!readsStates("controls", criterion)) return undefined;
  const notExamined = statesNotExaminedNl(run);
  if (notExamined) return { examined: false, note: notExamined };
  const targets = skipTargets(run);
  const rows = newInStates(run, { pick: visibleControls, all: (facts) => facts.controls }).map((row) => {
    const { states: axProperties, ...shown } = controlRow(row.item, targets);
    return { ...shown, axProperties, occurrences: row.count, ...seenWhere(row), where: where(row.item) };
  });
  const full = rows.filter((row) => row.isField || row.flags.length > 0);
  return {
    examined: true,
    method: `${STATES_SEE_NL} De kenmerken (\`flags\`) zijn dezelfde als op de pagina's; \`axProperties\` is wat bij een pagina \`states\` heet (uitgeklapt, aangevinkt, verplicht). Velden en elementen met een kenmerk staan in \`rows\`, de rest als één regel in \`others\`.`,
    statesExamined: statesWithFacts(run).length,
    controlsOnlyInStates: rows.length,
    rows: full,
    others: rows.filter((row) => !full.includes(row)).map((row) => `${row.role ?? row.tag} "${row.accessibleName ?? ""}" [${statesLine(row)}]`),
  };
}

export const controls: Extractor = (run, criterion) => {
  const visible = (page: PageData) => withNarrowOnly(visibleControls(page.facts), [[NARROW_SEEN, page.narrow?.controls.filter(shownControl)], [`${SMALLEST_WIDTH} breed`, page.smallest?.controls.filter(shownControl)]]);
  const targets = skipTargets(run);
  // A skip link target is another row than a control that looks the same: the one needs no name, the other does.
  const rows = group(run, visible, (control) => `${controlKey(control)}|${focusTargetOnly(control, targets)}|${control.seenAt?.join(",") ?? ""}`).map((entry) => ({ ...controlRow(entry.example, targets), ...(entry.example.seenAt ? { seenAt: entry.example.seenAt } : {}), occurrences: entry.count, pages: pagesText(entry.pages, run.pages.length), where: where(entry.example) }));
  return {
    pagesExamined: run.pages.length,
    controlsExamined: run.pages.reduce((sum, page) => sum + visible(page).length, 0),
    onlyInNarrowWindows: "Een bedieningselement dat alleen in het venster van 360 pixels breed of op 320 pixels breed zichtbaar was, zoals een menuknop, staat er ook in, met `seenAt`, en heeft dezelfde controles op naam en rol. Een rij zonder `seenAt` is gezien in het standaardvenster.",
    uniqueControls: rows.length,
    formFields: rows.filter((row) => row.isField),
    flagged: rows.filter((row) => row.flags.length > 0),
    hiddenInputsExamined: run.pages.every((page) => page.facts.controls.every((control) => !["input", "select", "textarea"].includes(control.tag) || control.hiddenBy !== undefined)),
    inStates: controlsInStates(run, criterion),
    clickableNotFocusable: clickableNotFocusable(run),
    onlyBetweenMeasuredWidths: betweenWidthsTable(run),
    rows: rows.map(({ where: _where, states: _states, hiddenInput: _hiddenInput, ...row }) => row),
  };
};

/** Links and controls that a keyboard user should be able to reach with Tab or the arrow keys. */
export function expectedFocusable(page: PageData): (PageData["facts"]["links"][number] | PageData["facts"]["controls"][number])[] {
  return [...page.facts.links, ...page.facts.controls].filter((element) => element.visible && !element.ax?.ignored && element.ax?.properties.focusable === true && !(element as { disabled?: boolean }).disabled && (element as { tabindex?: string | null }).tabindex !== "-1");
}

/** Roles of which one item is a Tab stop and the arrow keys reach the others. An option is left out: a list box can point at it without moving focus. */
const ARROW_ROLES = new Set(["tab", "menuitem", "menuitemradio", "menuitemcheckbox", "radio", "treeitem"]);

/** Items taken out of the Tab order (tabindex -1) that the arrow keys did not reach either: a tab nobody can choose with the keyboard, or a widget that uses another key. */
function widgetItemsNotReached(page: PageData): PageData["facts"]["controls"] {
  if (page.tabwalk.arrowReach === undefined) return [];
  const reached = reachedByKeyboard(page);
  return page.facts.controls.filter((element) => element.visible && !element.ax?.ignored && !element.disabled && element.tabindex === "-1" && ARROW_ROLES.has(element.ax?.role ?? element.roleAttr ?? "") && !reached.has(where(element)));
}

/** Share of pixels that must change before focus counts as visibly indicated. */
export const FOCUS_VISIBLE_THRESHOLD = 0.005;

type Stop = PageData["tabwalk"]["stops"][number];

/** Where the default window is named in a `seenAt`, next to "360 breed", "320 breed" and the id of a state. */
const STANDARD_SEEN = "standaard";
const NARROW_SEEN = "360 breed";

/** A Tab stop with where it was seen: the default window, the narrow window or an opened state, and its crop with focus. */
interface PlacedStop {
  stop: Stop;
  scheme: "light" | "dark";
  seenAt: string;
  page: string | null;
  screenshot: string | null;
}

/**
 * What a Tab stop is across loads and windows: the shared content key, which holds its region, without the link
 * target: whether focus shows does not depend on where a link goes. Two buttons with only an icon and no name share
 * their parent, so for an element without name or text the path tells them apart.
 */
export const stopKey = (stop: Stop): string => (domName(stop) ? contentKey({ ...stop, href: null }) : contentKeyAt(stop));

/**
 * Why the forward walk of a state does not stand for that state, or null when it does: the state held before
 * and after the walk (the shared rule of `stateWalkValidity`).
 */
export function stateWalkLeftOut(run: RunData, state: Captured): string | null {
  const evidence = run.stateEvidence?.[state.id];
  const validity = stateWalkValidity(evidence?.tabwalk, evidence?.focusCovered, evidence?.heldAfterZoom200);
  return validity.forwardValid ? null : (validity.reasonNl ?? "de Tab-loop telt niet voor deze toestand");
}

/** The stops of the forward walk of a state that the default walk of its page did not have; every page when it is outside the sample. */
function stateOwnStops(run: RunData, state: Captured): Stop[] {
  return withoutPageStops(run.stateEvidence?.[state.id]?.tabwalk?.stops ?? [], pageWalksOfState(run, state).flatMap((walk) => walk.stops));
}

/**
 * The walks of the page a state was opened on, in the same window: the narrow walk for a state opened
 * narrow, the default walk otherwise. Every page when the state was opened on a page outside the sample.
 */
function pageWalksOfState(run: RunData, state: Captured): PageData["tabwalk"][] {
  const own = pageOfState(run, state);
  const narrow = state.viewport !== null && state.viewport !== undefined && state.viewport.width <= NARROW_STATE_WIDTH;
  return (own ? [own] : run.pages).map((page) => (narrow && page.tabwalkNarrow ? { ...page.tabwalkNarrow, focusThrownAwayBy: page.tabwalkNarrow.focusThrownAwayBy ?? [] } : page.tabwalk));
}

/** How to open a state in a session, for a row seen there: a blocker with its page and --with-blockers, a component or process by its name. */
const openOfState = (run: RunData, id: string): string | null => {
  const state = reachedStates(run).find((entry) => entry.id === id);
  return state ? openCommand(state, run) : null;
};

/**
 * Every Tab stop the run measured: on the pages in light and dark, in the narrow window, and in each opened
 * state of the site model. From a state only the stops the default walk of its page did not have: a walk that
 * leaves a menu goes on through the page, and those stops are rows of the page already.
 */
function placedStops(run: RunData): PlacedStop[] {
  const placed: PlacedStop[] = [];
  const add = (stops: Stop[] | undefined, scheme: PlacedStop["scheme"], seenAt: string, page: string | null, dir: string | null): void => {
    // A crop of a page walk lies in the folder of the page; one of a state walk is named from the run folder.
    for (const stop of stops ?? []) placed.push({ stop, scheme, seenAt, page, screenshot: stop.focusScreenshot ? (dir ? `${dir}/${stop.focusScreenshot}` : stop.focusScreenshot) : null });
  };
  for (const page of run.pages) {
    add(page.tabwalk.stops, "light", STANDARD_SEEN, page.label, page.dir);
    add(page.tabwalkDark?.stops, "dark", STANDARD_SEEN, page.label, page.dir);
    add(page.tabwalkNarrow?.stops, "light", NARROW_SEEN, page.label, page.dir);
  }
  for (const state of reachedStates(run)) if (!stateWalkLeftOut(run, state)) add(stateOwnStops(run, state), "light", state.id, null, null);
  return placed;
}

/** Rows of a table of Tab stops: at most this many, the rest listed in short under `rowsLeftOut`. */
const STOP_ROWS = 40;
/** Rows listed in short under `rowsLeftOut`, per table; `count` has them all. */
const STOP_ROWS_LISTED = 100;
/** Buttons and fields: kept first when a table of Tab stops is cut short, since a site has far fewer of them than links. */
const CONTROL_TAGS = new Set(["button", "input", "select", "textarea", "summary"]);

/** Other places of one row, with their own crop: at most this many, the rest counted. */
const ELSEWHERE = 5;

interface PlacedGroup<T> {
  example: T;
  count: number;
  pages: string[];
  seenAt: string[];
  /** The first item at each place, in the order of `seenAt`. */
  firstAt: T[];
}

/** `group` for items that carry where they were seen: one row per key, with the pages and the places together. */
function groupPlaced<T extends { seenAt: string; page: string | null }>(items: T[], key: (item: T) => string): PlacedGroup<T>[] {
  const groups = new Map<string, PlacedGroup<T>>();
  for (const item of items) {
    const id = key(item);
    const found = groups.get(id) ?? { example: item, count: 0, pages: [], seenAt: [], firstAt: [] };
    groups.set(id, found);
    found.count++;
    if (item.page && !found.pages.includes(item.page)) found.pages.push(item.page);
    if (!found.seenAt.includes(item.seenAt)) {
      found.seenAt.push(item.seenAt);
      found.firstAt.push(item);
    }
  }
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, value]) => value);
}

/** The Tab walk in the narrow window, laid next to the links and controls that are there. */
function narrowWalk(run: RunData): Record<string, unknown> {
  const walked = run.pages.filter((page) => page.tabwalkNarrow);
  if (walked.length === 0) return { examined: false, note: "In deze run is niet met Tab gelopen in het smalle venster." };
  const compared = walked.filter((page) => page.narrow !== undefined);
  const unreached = (page: PageData) => {
    const stops = new Set(page.tabwalkNarrow!.stops.map((stop) => where(stop)));
    // The arrow keys were pressed in the default window only: what they reached there counts as reachable here.
    const byArrows = new Set((page.tabwalk.arrowReach ?? []).flatMap((entry) => entry.reached.map((item) => item.where)));
    return expectedFocusable({ facts: page.narrow } as unknown as PageData).filter((element) => !stops.has(where(element)) && !byArrows.has(where(element)));
  };
  return {
    examined: true,
    method: "Elke pagina is ook in een venster van 360 pixels breed van begin tot eind met de Tab-toets doorlopen, tot de focus het document verliet. De stops zijn gelegd naast de links en bedieningselementen die in dat venster zichtbaar zijn en volgens de toegankelijkheidsboom focus kunnen krijgen (`focusableElements`); `notReachedByTab` telt wat de loop niet bereikte. De pijltjestoetsen zijn alleen in het standaardvenster ingedrukt; wat daar met de pijltjes is bereikt, telt hier als bereikbaar. Wat achter een knop zit, zoals een menu, is hier dicht; geopend staat het bij de toestanden uit het sitemodel.",
    pagesWalked: walked.length,
    pagesCompared: compared.length,
    pages: walked.map((page) => ({ page: page.label, walk: page.tabwalkNarrow!.outcome, stops: page.tabwalkNarrow!.stopCount, ...(page.narrow ? { focusableElements: expectedFocusable({ facts: page.narrow } as unknown as PageData).length, notReachedByTab: unreached(page).length } : { compared: false }), orderScreenshot: `${page.dir}/probes/tabwalk-narrow.png` })),
    trapped: walked.filter((page) => page.tabwalkNarrow!.outcome === "trapped").map((page) => ({ page: page.label, at: where(page.tabwalkNarrow!.stops.at(-1)!) })),
    ...tabLoopsOf(walked.map((page) => ({ page: page.label, walk: page.tabwalkNarrow! }))),
    notReachedByTab: group({ ...run, pages: compared }, unreached, (element) => `${element.tag}|${axName(element)}|${element.region}`).map((entry) => ({ tag: entry.example.tag, role: entry.example.ax?.role, name: axName(entry.example), region: entry.example.region, occurrences: entry.count, pages: pagesText(entry.pages, compared.length), where: where(entry.example) })),
  };
}

/**
 * Focus in every opened state of the site model (a dialog, a side menu, a menu): forward with Tab,
 * back with Shift+Tab and along with the arrow keys, with what lay over the middle of each stop (WCAG 2.4.11).
 */
const OUTSIDE_DOCUMENT = "buiten het document";

function focusInStates(run: RunData, criterion: string | undefined): Record<string, unknown> {
  if (!run.siteModel) return { examined: false, note: "Deze run heeft geen sitemodel; er zijn geen geopende toestanden." };
  const states = reachedStates(run);
  const withWalks = states.filter((state) => run.stateEvidence?.[state.id]?.focusCovered !== undefined);
  const unreached = readsStates("keyboard", criterion) ? unreachedInStates(run) : null;
  const rows = states.map((state) => {
    const evidence = run.stateEvidence?.[state.id];
    const forward = evidence?.tabwalk;
    const walks = evidence?.focusCovered?.walks;
    const covered = [
      ...(forward?.stops ?? []).filter((stop) => stop.coveredBy).map((stop) => ({ key: "Tab", tag: stop.tag, text: stop.text.slice(0, 60), coveredBy: stop.coveredBy!.join(" >>> "), screenshot: stop.focusScreenshot ?? null, where: where(stop) })),
      ...(walks ?? []).flatMap((walk) => walk.stops.filter((stop) => stop.coveredBy).map((stop) => ({ key: walk.key, tag: stop.tag, text: stop.text, coveredBy: stop.coveredBy!, screenshot: stop.screenshot ?? null, where: stop.where }))),
    ];
    return {
      state: state.id,
      viewport: state.viewport ? `${state.viewport.width}x${state.viewport.height}` : null,
      forward: forward ? { outcome: forward.outcome, stops: forward.stopCount, ...(forward.outcome === "trapped" || forward.outcome === "tab-loop" ? { at: where(forward.stops.at(-1)!) } : {}), ...(forward.wayOut ? { outWith: forward.wayOut.key, to: forward.wayOut.to ?? OUTSIDE_DOCUMENT } : {}) } : "niet gemeten",
      backAndArrows: walks ? walks.map((walk) => ({ key: walk.key, from: walk.from, outcome: walk.outcome, stops: walk.stops.length })) : "niet gemeten",
      stillOpenAfterwards: evidence?.focusCovered?.stateStillReachedAfterwards ?? null,
      stopsWithSomethingOverTheMiddle: covered,
      ...unreached?.perState.get(state.id),
    };
  });
  return {
    examined: withWalks.length > 0,
    method: "Elke toestand uit het sitemodel is geopend zoals het recept dat doet. Vanaf de plek waar de focus daarna stond, is met Tab vooruit gelopen (`forward`, met uitsneden), en in een tweede opening met Shift+Tab terug en met de pijltjestoetsen omlaag en omhoog; met de pijltjes ook vanaf de eerste items van een menu, lijst of rij tabbladen die de terugloop tegenkwam (`backAndArrows`). Bij elke stop is gemeten welk element er op het middelpunt van het element met focus ligt, zoals op de pagina's. `stopsWithSomethingOverTheMiddle` noemt elke stop waar dat een ander element was, met de toets, het bedekkende element en een uitsnede. Een lege lijst betekent: bij geen enkele stop lag iets anders over het midden. Chromium schuift een element bij focus naar het midden van het venster.",
    statesExamined: withWalks.length,
    statesNotWalkedBackward: states.filter((state) => !withWalks.includes(state)).map((state) => ({ state: state.id, reasonNl: state.variantsNotReached?.find((entry) => entry.variant === "focusCovered")?.reasonNl ?? "in deze run niet gemeten" })),
    rows,
    notReachedByTab: unreached?.section,
  };
}

type Focusable = ReturnType<typeof expectedFocusable>[number];

/**
 * Links and controls that only an opened state showed and that can take focus according to the accessibility
 * tree, laid next to the walks in that state: forward with Tab from where focus was after opening, and back
 * with Shift+Tab and along with the arrow keys. Whether the walks saw all of the state is `stateWalkValidity`:
 * only then does an element they missed count as not reached; otherwise it is not examined, with the reason.
 */
function unreachedInStates(run: RunData): { perState: Map<string, Record<string, unknown>>; section: Record<string, unknown> } {
  const perState = new Map<string, Record<string, unknown>>();
  const notExamined = statesNotExaminedNl(run);
  if (notExamined) return { perState, section: { examined: false, note: notExamined } };
  const fresh = newElementsPerState(run, { pick: (facts: Facts): Focusable[] => expectedFocusable({ facts } as PageData) });
  const missedPerState = new Map<string, NewInState<Focusable>[]>();
  const open: { state: string; reasonNl: string; elements: number }[] = [];
  for (const state of statesWithFacts(run)) {
    const evidence = run.stateEvidence![state.id]!;
    const walks = stateWalkValidity(evidence.tabwalk, evidence.focusCovered, evidence.heldAfterZoom200);
    const forward = walks.forwardValid ? evidence.tabwalk : undefined;
    const back = walks.backValid ? (evidence.focusCovered?.walks ?? []) : [];
    // Where focus was after opening counts as reached, and so does an element that took focus and threw it away; only from a walk around which the state held.
    const reachedAt = [...(forward?.initialFocus ? [forward.initialFocus] : []), ...(forward?.stops ?? []), ...(forward?.focusThrownAwayBy ?? []), ...back.flatMap((walk) => walk.stops)].map((stop) => ({ where: "where" in stop ? stop.where : where(stop), tag: stop.tag, text: stop.text }));
    const reached = new Set([...reachedAt.map((stop) => stop.where), ...back.flatMap((walk) => (walk.from ? [walk.from] : []))]);
    // The walks back are made in a second opening, where the paths can differ: an element with text also counts as reached by its text.
    const reachedText = new Set(reachedAt.filter((stop) => norm(stop.text)).map((stop) => `${stop.tag}|${norm(stop.text).slice(0, 40)}`));
    const missed = (fresh.get(state.id) ?? []).filter(({ item }) => !reached.has(where(item)) && !(norm(item.text) && reachedText.has(`${item.tag}|${norm(item.text).slice(0, 40)}`)));
    // An element without text is found back only by its path. When the second opening started somewhere else, its paths need not be those of the first: such an element is not examined.
    const sameStart = back.length === 0 || back.every((walk) => walk.from === null || (forward?.initialFocus ? walk.from === where(forward.initialFocus) : false));
    const sure = missed.filter(({ item }) => norm(item.text) || sameStart);
    const unsure = missed.length - sure.length;
    const reasonNl = walks.sawAll ? (unsure > 0 ? "zonder tekst, en de tweede opening begon op een andere plek: op het pad niet terug te vinden" : null) : walks.reasonNl;
    perState.set(state.id, { focusableOnlyInState: fresh.get(state.id)?.length ?? 0, notReachedByTab: missed.length === 0 ? 0 : walks.sawAll && unsure === 0 ? sure.length : null, ...(walks.sawAll && unsure > 0 && sure.length > 0 ? { notReachedAtLeast: sure.length } : {}), ...(reasonNl && missed.length > 0 ? { notReachedNotExaminedNl: reasonNl } : {}) });
    if (!walks.sawAll) {
      if (missed.length > 0) open.push({ state: state.id, reasonNl: reasonNl!, elements: missed.length });
      continue;
    }
    if (unsure > 0) open.push({ state: state.id, reasonNl: reasonNl!, elements: unsure });
    missedPerState.set(state.id, sure);
  }
  const unreached = groupOverStates(run, missedPerState);
  return {
    perState,
    section: {
      examined: true,
      method: `${STATES_SEE_NL} Per toestand zijn de links en bedieningselementen genomen die alleen in die toestand te zien waren en volgens de toegankelijkheidsboom focus kunnen krijgen, zoals op de pagina's. Ze zijn gelegd naast de stops van de Tab-loop vooruit en van de lopen met Shift+Tab en de pijltjestoetsen. Alleen als de lopen samen de hele toestand zagen (de loop vooruit kwam terug bij zijn eerste stop, begon bovenaan en liep tot het einde, of ging rond samen met een loop terug met Shift+Tab, en de toestand bleef voor en na de loop open), telt een element dat ze niet bereikten als niet bereikt (\`rows\`). Anders is het niet onderzocht (\`notExamined\`, met de reden); dat zegt niet dat het bereikbaar is. Een element zonder eigen tekst is in de tweede opening alleen op zijn pad terug te vinden; begon die opening op een andere plek, dan is het ook niet onderzocht.`,
      rows: unreached.map((row) => ({ tag: row.item.tag, role: row.item.ax?.role ?? null, name: axName(row.item), text: row.item.text.slice(0, 60) || null, region: row.item.region, occurrences: row.count, ...seenWhere(row), where: where(row.item) })),
      notExamined: open,
    },
  };
}

/**
 * The other addresses of the pages of the sample that lead to an anchor, such as `/vragen` to
 * `/verklaring#vragen`, with what the inventory found where they land (WCAG 2.4.11). Only a target
 * that took focus can fail 2.4.11; a missing anchor or a target under a fixed header without focus
 * is no requirement of WCAG.
 */
function anchorRedirects(run: RunData): Record<string, unknown> {
  const inventoried = new Map((run.inventory.pages ?? []).map((page) => [page.url, page]));
  const rows = run.pages.flatMap((page) =>
    (page.item.aliases ?? []).flatMap((address) => {
      const landed = inventoried.get(address);
      return landed?.anchor ? [{ page: page.label, address, landsOn: landed.finalUrl, anchorFound: landed.anchor.found, focused: landed.anchor.focused, inViewport: landed.anchor.inViewport, coveredBy: landed.anchor.coveredBy }] : [];
    }),
  );
  // An inventory from before this measurement has the landing address without what was found there.
  const examined = (run.inventory.pages ?? []).every((page) => page.anchor !== undefined || page.finalUrl === undefined || !page.finalUrl.includes("#"));
  return {
    examined,
    method: "Elk adres dat de inventaris bezocht en waar de browser uitkwam op een anker, is geladen op 1280 bij 800, zonder blokkades weg te klikken. Vastgelegd is of het anker bestaat, of het doel daarna de focus heeft (Chromium geeft een doel focus als het focus kan krijgen: een link, een veld, een element met tabindex), en zo ja of het in beeld staat en wat er over het midden ligt.",
    rows,
  };
}

/** Where Tab stays in a loop that another standard key gets out of: no trap (2.1.2), and what Tab does not reach there counts for 2.1.1 and 2.4.3. Only there when a walk met one. */
const tabLoopsOf = (walks: { page: string; walk: PageData["tabwalk"] | NonNullable<PageData["tabwalkNarrow"]> }[]) => {
  const rows = walks.flatMap(({ page, walk }) => (walk.outcome === "tab-loop" && walk.wayOut ? [{ page, at: where(walk.stops.at(-1)!), outWith: walk.wayOut.key, to: walk.wayOut.to ?? OUTSIDE_DOCUMENT }] : []));
  return rows.length > 0 ? { tabLoopsWithWayOut: rows } : {};
};

/** The walk back with Shift+Tab over each page: going up, a link can come to lie under a header that stays in place, where going down it never does. */
function walkedBack(run: RunData): Record<string, unknown> {
  const walked = run.pages.filter((page) => page.tabwalk.back);
  return {
    examined: walked.length === run.pages.length,
    ...(walked.length < run.pages.length ? { pagesNotWalkedBack: run.pages.filter((page) => !page.tabwalk.back).map((page) => page.label) } : {}),
    method: "Elke pagina is na de Tab-loop in het standaardvenster ook terug doorlopen met Shift+Tab, vanaf de laatste stop. `covered` noemt de stops waar iets anders over het midden van het element lag. Of er nog een deel te zien was, zegt de schermafbeelding.",
    stops: walked.reduce((sum, page) => sum + page.tabwalk.back!.stops.length, 0),
    notCompleted: walked.filter((page) => page.tabwalk.back!.outcome !== "completed").map((page) => page.label),
    covered: group({ ...run, pages: walked }, (page) => page.tabwalk.back!.stops.filter((stop) => stop.coveredBy !== null).map((stop) => ({ ...stop, screenshot: stop.screenshot ? `${page.dir}/${stop.screenshot}` : null })), (stop) => `${stop.tag}|${stop.text}|${stop.region}|${stop.coveredBy}`).map((entry) => ({ tag: entry.example.tag, name: entry.example.text, region: entry.example.region, coveredBy: entry.example.coveredBy, screenshot: entry.example.screenshot, occurrences: entry.count, pages: pagesText(entry.pages, run.pages.length), where: entry.example.where })),
  };
}

export const keyboard: Extractor = (run, criterion) => {
  const perPage = run.pages.map((page) => {
    const reached = reachedByKeyboard(page);
    const expected = expectedFocusable(page);
    const unreached = expected.filter((element) => !reached.has(where(element)));
    let backwardJumps = 0;
    page.tabwalk.stops.forEach((stop, index) => {
      const previous = page.tabwalk.stops[index - 1];
      if (previous && stop.box.y + stop.box.height < previous.box.y - 150) backwardJumps++;
    });
    return { page, expected: expected.length, unreached, backwardJumps };
  });
  // The stops in light: the default window, the narrow window and the opened states, one row per element with where it was seen.
  const light = placedStops(run).filter((item) => item.scheme === "light");
  const onPages = light.filter((item) => item.page !== null);
  const describeStop = (entry: PlacedGroup<PlacedStop>) => {
    const stop = entry.example.stop;
    return {
      tag: stop.tag,
      name: axName(stop) || stop.text.slice(0, 60),
      region: stop.region,
      pixelShare: stop.focusPixelShare,
      outline: stop.outline,
      indicatorColour: stop.indicatorColour ?? null,
      indicatorOver: stop.indicatorOver ?? null,
      indicatorRatio: stop.indicatorRatio ?? null,
      ...(stop.indicatorOn ? { indicatorOn: stop.indicatorOn } : {}),
      ...(stop.appearsOnFocus ? { appearsOnFocus: true } : {}),
      screenshot: entry.example.screenshot,
      ...(entry.example.page === null ? { open: openOfState(run, entry.example.seenAt) } : {}),
      occurrences: entry.count,
      pages: pagesText(entry.pages, run.pages.length),
      firstPage: entry.pages[0] ?? null,
      seenAt: entry.seenAt,
      // The same element in the narrow window or in a state has a crop of its own there.
      ...(entry.firstAt.length > 1 ? { elsewhere: entry.firstAt.slice(1, 1 + ELSEWHERE).map((item) => ({ seenAt: item.seenAt, pixelShare: item.stop.focusPixelShare, screenshot: item.screenshot, ...(item.page === null ? { open: openOfState(run, item.seenAt) } : {}) })), ...(entry.firstAt.length - 1 > ELSEWHERE ? { elsewhereCount: entry.firstAt.length - 1 } : {}) } : {}),
      where: where(stop),
      ...inPartNotLoaded(run, entry.pages, where(stop)),
    };
  };
  const key = stopKey;
  // A stop in a part that did not load is a row of its own: the same kind of stop elsewhere is content of the site.
  const stopsWhere = (items: PlacedStop[], pick: (stop: Stop) => boolean, by: (stop: Stop) => string = key) => groupPlaced(items.filter((item) => pick(item.stop)), (item) => `${by(item.stop)}|${item.page === null ? "" : (partyNotLoadedAt(run, item.page, where(item.stop)) ?? "")}`);
  // A site whose focus never shows has a row for every element. The rows kept are the ones that say most: buttons and
  // fields before links, then what only a state has, then what occurs most. The rest is listed in short, to measure.
  const leftOut: Record<string, { count: number; rows: { tag: string; name: string; seenAt: string[]; firstPage: string | null }[] }> = {};
  const capped = <T extends { tag: string; name: string; seenAt: string[]; firstPage: string | null; occurrences: number }>(name: string, rows: T[]): T[] => {
    if (rows.length <= STOP_ROWS) return rows;
    const onlyInStates = (row: T): boolean => row.seenAt.every((seenAt) => seenAt !== STANDARD_SEEN && !seenAt.endsWith(" breed"));
    const rank = (row: T): number[] => [CONTROL_TAGS.has(row.tag) ? 0 : 1, onlyInStates(row) ? 0 : 1, -row.occurrences];
    const order = rows.map((row, index) => ({ row, index, rank: rank(row) })).sort((a, b) => a.rank.map((value, at) => value - b.rank[at]!).find((difference) => difference !== 0) ?? a.index - b.index);
    const kept = new Set(order.slice(0, STOP_ROWS).map((entry) => entry.index));
    const dropped = order.slice(STOP_ROWS).map((entry) => entry.row);
    leftOut[name] = { count: dropped.length, rows: dropped.slice(0, STOP_ROWS_LISTED).map((row) => ({ tag: row.tag, name: row.name, seenAt: row.seenAt, firstPage: row.firstPage })) };
    // The rows kept stay in the order of the table.
    return rows.filter((_, index) => kept.has(index));
  };
  const thrownAway = [
    ...run.pages.flatMap((page) => [...(page.tabwalk.focusThrownAwayBy ?? []).map((entry) => ({ entry, seenAt: STANDARD_SEEN, page: page.label })), ...(page.tabwalkNarrow?.focusThrownAwayBy ?? []).map((entry) => ({ entry, seenAt: NARROW_SEEN, page: page.label }))]),
    // In a state only when it was still open after the walk, and only what the page of the state does not do by itself.
    ...reachedStates(run).flatMap((state) => {
      if (stateWalkLeftOut(run, state)) return [];
      const onPage = new Set(pageWalksOfState(run, state).flatMap((walk) => (walk.focusThrownAwayBy ?? []).map((entry) => `${entry.tag}|${entry.text}`)));
      return (run.stateEvidence![state.id]!.tabwalk!.focusThrownAwayBy ?? []).filter((entry) => !onPage.has(`${entry.tag}|${entry.text}`)).map((entry) => ({ entry, seenAt: state.id, page: null }));
    }),
  ];
  const walkedStates = reachedStates(run).filter((state) => !stateWalkLeftOut(run, state));
  return {
    pagesExamined: run.pages.length,
    tabStopsExamined: run.pages.reduce((sum, page) => sum + page.tabwalk.stopCount, 0),
    tabStopsExaminedElsewhere: { narrowWindow: run.pages.reduce((sum, page) => sum + (page.tabwalkNarrow?.stopCount ?? 0), 0), states: walkedStates.reduce((sum, state) => sum + (run.stateEvidence?.[state.id]?.tabwalk?.stopCount ?? 0), 0) },
    ...(run.siteModel ? { stateWalksLeftOut: reachedStates(run).flatMap((state) => (stateWalkLeftOut(run, state) ? [{ state: state.id, reasonNl: stateWalkLeftOut(run, state) }] : [])) } : {}),
    method: "Elke pagina is met de Tab-toets doorlopen tot de focus het document verliet. Per stop is een schermafbeelding met en zonder focus vergeleken, van het element en van wat eromheen alleen bij dit element hoort: `indicatorOn` noemt het element dat de focus toont als dat niet de stop zelf is, `appearsOnFocus` zegt dat de stop alleen met focus te zien is. Vanaf elke Tab-stop zijn daarna de pijltjestoetsen ingedrukt; elementen die zo focus kregen tellen als bereikt. Dezelfde meting is gedaan in het venster van 360 pixels breed en in elke geopende toestand uit het sitemodel (vanaf waar de focus na het openen stond). Uit een toestand tellen alleen de stops die de Tab-loop van de eigen pagina niet had, en alleen als de toestand na de loop nog open was; `stateWalksLeftOut` noemt de toestanden waarvan de loop daarom niet meetelt. De tabellen met stops nemen die mee: `seenAt` zegt per rij waar het element zo voorkwam (`standaard`, `360 breed` of de naam van een toestand), `screenshot` is de uitsnede met focus van de eerste plek, en `elsewhere` geeft voor de andere plekken (hooguit vijf; `elsewhereCount` telt ze als het er meer zijn) hun eigen `pixelShare` en uitsnede. Een stop die een element met alleen een pictogram is, wordt herkend aan zijn naam, en zonder naam aan zijn plek. `focusIndicatorSamples` is alleen het standaardvenster. Een plek in een toestand heeft `open`: wat je achter `loep open` zet om er in een sessie te komen. Een toestand in een smal venster is vergeleken met de Tab-loop van de pagina in het smalle venster. De tabellen `noVisibleFocusChange`, `focusOutsideViewport` en `focusNotMeasured` hebben hooguit 40 rijen, met knoppen en velden eerst, dan wat alleen in een toestand voorkwam, dan wat het vaakst voorkwam; `rowsLeftOut` geeft het aantal dat er niet meer in paste en die rijen kort, met `firstPage`.",
    focusVisibleThreshold: FOCUS_VISIBLE_THRESHOLD,
    pages: perPage.map(({ page, expected, unreached, backwardJumps }) => ({ page: page.label, walk: page.tabwalk.outcome, stops: page.tabwalk.stopCount, focusableElements: expected, notReachedByTab: unreached.length, backwardJumps, orderScreenshot: `${page.dir}/probes/tabwalk.png` })),
    reachedWithArrowKeys: group(run, (page) => (page.tabwalk.arrowReach ?? []).map((entry) => ({ ...entry, count: entry.reached.length })), (entry) => `${entry.from}|${entry.key}|${entry.count}`).map((entry) => ({ fromTabStop: entry.example.from, key: entry.example.key, elementsReached: entry.example.count, examples: entry.example.reached.slice(0, 3).map((item) => `${item.tag} "${item.text}"`), pages: pagesText(entry.pages, run.pages.length) })),
    arrowKeysExamined: run.pages.every((page) => page.tabwalk.arrowReach !== undefined),
    ...(criterion === "2.1.1"
      ? { widgetItemsNotReached: group(run, widgetItemsNotReached, (element) => `${element.ax?.role}|${axName(element)}|${element.region}`).map((entry) => ({ role: entry.example.ax?.role ?? entry.example.roleAttr, name: axName(entry.example), region: entry.example.region, occurrences: entry.count, pages: pagesText(entry.pages, run.pages.length), where: where(entry.example) })) }
      : {}),
    trapped: perPage.filter(({ page }) => page.tabwalk.outcome === "trapped").map(({ page }) => ({ page: page.label, at: where(page.tabwalk.stops.at(-1)!) })),
    ...tabLoopsOf(run.pages.map((page) => ({ page: page.label, walk: page.tabwalk }))),
    notReachedByTab: group(run, (page) => perPage.find((entry) => entry.page === page)!.unreached, (element) => `${element.tag}|${axName(element)}|${element.region}`).map((entry) => ({ tag: entry.example.tag, role: entry.example.ax?.role, name: axName(entry.example), region: entry.example.region, occurrences: entry.count, pages: pagesText(entry.pages, run.pages.length), where: where(entry.example) })),
    // Only where the clip showed the element itself: an element that is not painted has nothing to compare.
    noVisibleFocusChange: capped("noVisibleFocusChange", stopsWhere(light, (stop) => stop.focusPixelShare !== null && stop.focusPixelShare < FOCUS_VISIBLE_THRESHOLD && stop.visible && stop.clipVerified !== false).map(describeStop)),
    focusOnElementThatIsNotVisible: stopsWhere(light, (stop) => !stop.visible && stop.inViewport).map(describeStop),
    // A stop in a state that was not measured says so: a menu that moves while it opens is a common reason there, not the page.
    focusNotMeasured: capped("focusNotMeasured", stopsWhere(light, (stop) => stop.visible && stop.clipVerified === false).map((entry) => ({ ...describeStop(entry), reason: entry.example.page === null ? `niet gemeten in toestand ${entry.example.seenAt}: ${entry.example.stop.focusNotMeasured ?? "de uitsnede lag niet op het element"}` : (entry.example.stop.focusNotMeasured ?? null) }))),
    clipVerificationExamined: run.pages.every((page) => page.tabwalk.stops.every((stop) => stop.focusPixelShare === null || stop.clipVerified !== undefined)),
    focusOutsideViewport: capped("focusOutsideViewport", stopsWhere(light, (stop) => !stop.inViewport).map(describeStop)),
    // On the pages, in both windows: what lay over a stop in a state is under `states`, with the walks back and along.
    focusCoveredByOtherContent: stopsWhere(onPages, (stop) => stop.coveredBy !== null).map((entry) => ({ ...describeStop(entry), coveredBy: entry.example.stop.coveredBy?.join(" >>> ") })),
    ...(criterion === "2.4.11" ? { walkedBack: walkedBack(run) } : {}),
    focusIndicatorSamples: stopsWhere(onPages.filter((item) => item.seenAt === STANDARD_SEEN), (stop) => stop.focusPixelShare !== null, (stop) => `${stop.tag}|${stop.region}|${stop.outline}`).slice(0, 24).map(describeStop),
    scrollRegionsWithoutKeyboardAccess: group(run, (page) => page.scrollRegions.filter((region) => !region.selfFocusable && !region.focusableInside), (region) => where(region)).map((entry) => ({ where: where(entry.example), text: entry.example.text.slice(0, 80), pages: pagesText(entry.pages, run.pages.length) })),
    // Only when a walk went through an embedded frame: the frame is one Tab stop of the page, these are the places inside it.
    ...(run.pages.some((page) => page.tabwalk.stops.some((stop) => stop.frameStops))
      ? { stopsInsideFrames: run.pages.flatMap((page) => page.tabwalk.stops.filter((stop) => stop.frameStops).map((stop) => ({ page: page.label, frame: where(stop), frameAddress: stop.frameStops![0]!.frameUrl.split("?")[0], stopsInside: stop.frameStops!.length, examples: stop.frameStops!.slice(0, 5).map((inner) => `${inner.tag} "${inner.text.slice(0, 40)}"`) }))) }
      : {}),
    // Only when it happened: an element that throws focus away when it gets it. A keyboard user is stuck there; the walk went on behind it to see the rest.
    ...(thrownAway.length > 0
      ? { focusThrownAwayBy: groupPlaced(thrownAway, (item) => `${item.entry.tag}|${item.entry.text}`).map((entry) => ({ tag: entry.example.entry.tag, text: entry.example.entry.text, where: entry.example.entry.where, pages: pagesText(entry.pages, run.pages.length), seenAt: entry.seenAt, note: "De stops daarna (reachedAfterFocusLoss) zijn bereikt doordat de proef de focus zelf verder zette; met de Tab-toets komt een gebruiker daar niet." })) }
      : {}),
    narrow: narrowWalk(run),
    states: focusInStates(run, criterion),
    ...(criterion === "2.4.11" ? { anchorRedirects: anchorRedirects(run), fixedLayers: fixedLayers(run, ["wide", "narrow"], true) } : {}),
    firstStops: run.pages.slice(0, 3).map((page) => ({ page: page.label, order: page.tabwalk.stops.slice(0, 40).map((stop) => `${stop.index + 1}. ${stop.ax?.role ?? stop.tag} "${(axName(stop) || stop.text).slice(0, 40)}" [${stop.region ?? "-"}]`) })),
    // After the tables above, which fill it: only when a table was cut short.
    ...(Object.keys(leftOut).length > 0 ? { rowsLeftOut: leftOut } : {}),
  };
};

/**
 * What holds an element that sticks out of the window, and whether a user can get to it
 * by scrolling that container. Nothing when the run did not record it.
 */
export function scrollContainer(container: PageData["reflow"]["offenders"][number]["overflowContainer"]): Record<string, unknown> {
  if (container === undefined) return {};
  if (container === null) return { scrollContainer: null, reachableByScrolling: "geen omringend element kapt af of schuift: de pagina zelf schuift opzij" };
  const scrolls = container.overflowX === "auto" || container.overflowX === "scroll";
  return {
    scrollContainer: { tag: container.tag, overflowX: container.overflowX, contentWidth: container.scrollWidth, visibleWidth: container.clientWidth, where: container.path.join(" >>> ") },
    reachableByScrolling: scrolls
      ? `ja: het omringende element schuift zelf opzij (overflow-x: ${container.overflowX}), de inhoud is ${container.scrollWidth} pixels breed in een vak van ${container.clientWidth}`
      : `nee: het omringende element kapt af (overflow-x: ${container.overflowX}); de inhoud is alleen te bereiken als de pagina er knoppen of een sleepbeweging voor biedt`,
  };
}

/** What is in `wide` and not in `sized`, counted: a heading that stands twice and is left once is lost once. */
function lostFrom(wide: string[], sized: string[], same: (item: string) => string = (item) => item): string[] {
  const left = new Map<string, number>();
  for (const item of sized) left.set(same(item), (left.get(same(item)) ?? 0) + 1);
  return wide.filter((item) => {
    const count = left.get(same(item)) ?? 0;
    if (count > 0) left.set(same(item), count - 1);
    return count === 0;
  });
}

/** Digits do not count when content is compared: a clock or a countdown reads differently on every load and is still the same text. */
const WITHOUT_DIGITS = (item: string): string => item.replace(/\d+/g, "#");

/** Headings, images and blocks of text of the default window that are not visible at another size, per page. */
function contentCompared(run: RunData, name: "reflow" | "zoom200" | "portrait"): Record<string, unknown> {
  const compared = run.pages.filter((page) => page.content && page[name].content);
  if (compared.length === 0) return { examined: false, note: "De inhoud bij deze afmeting is in deze run niet vergeleken met de inhoud in het standaardvenster." };
  const lost = (kind: "headings" | "images" | "textBlocks") => (page: PageData) => lostFrom(page.content![kind], page[name].content![kind], WITHOUT_DIGITS);
  const rows = (kind: "headings" | "images" | "textBlocks") => group({ ...run, pages: compared }, lost(kind), (item) => item).map((entry) => ({ [kind === "images" ? "image" : "text"]: entry.example, pages: pagesText(entry.pages, compared.length) }));
  const withLoss = compared.filter((page) => (["headings", "images", "textBlocks"] as const).some((kind) => lost(kind)(page).length > 0));
  return {
    examined: true,
    method: "Op elke pagina zijn de zichtbare koppen, afbeeldingen en tekstblokken (alinea's, lijstpunten, cellen, labels) in het standaardvenster van 1280 bij 800 vastgelegd met hun eigen woorden, en opnieuw bij deze afmeting op een vers geladen pagina. Hieronder staat wat in het standaardvenster zichtbaar was en bij deze afmeting niet. Een afbeelding staat er met haar tekstalternatief of bestandsnaam. Cijfers tellen bij het vergelijken niet mee, zodat een klok of een aftelling niet als verschil telt. Tekst die bij deze afmeting in een andere vorm terugkomt, zoals een tabel die een lijst wordt, en inhoud die bij elke lading wisselt, zoals een carrousel, staat hier als verdwenen: bekijk de schermafbeelding. Wat achter een knop is gezet, zoals een menu, is hier ook niet zichtbaar.",
    pagesCompared: compared.length,
    pagesWithoutDifference: compared.length - withLoss.length,
    pagesWithDifference: withLoss.map((page) => page.label),
    counted: { headings: compared.reduce((sum, page) => sum + page.content!.headings.length, 0), images: compared.reduce((sum, page) => sum + page.content!.images.length, 0), textBlocks: compared.reduce((sum, page) => sum + page.content!.textBlocks.length, 0) },
    headingsNotVisibleAtThisSize: rows("headings"),
    imagesNotVisibleAtThisSize: rows("images"),
    textBlocksNotVisibleAtThisSize: rows("textBlocks"),
  };
}

/** Content that is drawn a quarter turn, in the landscape window and in the portrait one, and stylesheets with rules for one orientation. */
function rotation(run: RunData): Record<string, unknown> {
  const measured = run.pages.filter((page) => page.content && page.portrait.content);
  if (measured.length === 0) return { examined: false, note: "Of inhoud een kwartslag gedraaid wordt getoond, is in deze run niet gemeten." };
  const turned = (select: (page: PageData) => ContentInventory) => group({ ...run, pages: measured }, (page) => select(page).rotatedQuarterTurn as unknown as (Element & { angle: number })[], (element) => where(element)).map((entry) => ({ tag: String(entry.example.tag), text: String(entry.example.text ?? "").slice(0, 60), angle: entry.example.angle, pages: pagesText(entry.pages, measured.length), where: where(entry.example) }));
  return {
    examined: true,
    method: "Op elke pagina is in het liggende standaardvenster (1280 bij 800) en in het staande venster (800 bij 1280) gezocht naar zichtbare elementen die met opmaak een kwartslag zijn gedraaid en minstens een tiende van het venster beslaan. Daarnaast zijn de stijlregels geteld die alleen in één stand gelden (`pagesWithOrientationRules`); zo'n regel is op zichzelf geen fout, maar is de plek waar een site een stand kan afdwingen.",
    pagesExamined: measured.length,
    rotatedInLandscape: turned((page) => page.content!),
    rotatedInPortrait: turned((page) => page.portrait.content!),
    pagesWithOrientationRules: measured.filter((page) => page.content!.orientationRules > 0 || page.portrait.content!.orientationRules > 0).map((page) => page.label),
  };
}

type Instance = NonNullable<Captured["perPageType"]>[number];

/** Each component of the model opened on one page of every page type it stands on, in a portrait window. */
function componentsPerPageType(run: RunData): Record<string, unknown> {
  const components = reachedStates(run).filter((state) => state.kind === "component");
  if (!run.siteModel || components.length === 0) return { examined: false, note: "Deze run heeft geen onderdelen uit een sitemodel om per paginatype te openen." };
  if (components.every((state) => state.perPageType === undefined)) return { examined: false, note: "In deze run zijn de onderdelen niet per paginatype geopend." };
  const labelOf = (url: string): string | null => run.pages.find((page) => page.item.url === url)?.label ?? null;
  return {
    examined: true,
    method: "Elk onderdeel uit het sitemodel is met zijn recept geopend op één pagina van elk paginatype waarop het staat, in een staand venster: een onderdeel van de smalle weergave in zijn eigen smalle venster, een ander onderdeel in een venster van 800 bij 1280. Per paginatype staat of het openging (`reached`), welke links en knoppen het opende in de volgorde van de code (`opened`), een schermafbeelding, en hoeveel inhoud een kwartslag gedraaid stond. Ging het op een paginatype niet open, dan staat de reden erbij; dat kan ook betekenen dat het recept van een andere pagina hier het element niet terugvond.",
    components: components.map((state) => {
      const rows: Instance[] = state.perPageType ?? [];
      return {
        state: state.id,
        viewport: rows[0] ? `${rows[0].viewport.width}x${rows[0].viewport.height}` : null,
        pageTypes: rows.length,
        openedOn: rows.filter((row) => row.reached).length,
        notOpenedOn: rows.filter((row) => !row.reached).map((row) => ({ pageType: row.pageType, page: labelOf(row.url), reasonNl: row.reasonNl })),
        rotatedQuarterTurnOn: rows.filter((row) => row.rotatedQuarterTurn > 0).map((row) => row.pageType),
        rows: rows.filter((row) => row.reached).map((row) => ({ pageType: row.pageType, page: labelOf(row.url), controlsOpened: row.opened.length, screenshot: row.screenshot })),
      };
    }),
  };
}

/** What each component shows when it is opened, compared between the page types it stands on (WCAG 3.2.3). */
function openedComponents(run: RunData): Record<string, unknown> {
  const components = reachedStates(run).filter((state) => state.kind === "component" && (state.perPageType ?? []).filter((row) => row.reached).length > 0);
  if (components.length === 0) return { examined: false, note: "In deze run zijn de onderdelen niet per paginatype geopend; de volgorde in een geopend menu is niet tussen paginatypen vergeleken." };
  return {
    examined: true,
    method: "Elk onderdeel uit het sitemodel, ook het hoofdmenu en het zijmenu van de smalle weergave, is geopend op één pagina van elk paginatype waarop het staat. De links en knoppen die het opende zijn in de volgorde van de code vastgelegd en tussen de paginatypen vergeleken. `sameOrderOnAllPageTypes` is waar als de onderdelen die op meer paginatypen voorkomen overal dezelfde onderlinge volgorde hebben; er mogen er dus bij komen of wegvallen. Is het onwaar, dan staan de varianten onder `variants` naast elkaar.",
    components: components.map((state) => {
      const rows = (state.perPageType ?? []).filter((row) => row.reached);
      const variants = new Map<string, string[]>();
      for (const row of rows) variants.set(row.opened.join(" | "), [...(variants.get(row.opened.join(" | ")) ?? []), row.pageType]);
      const lists = [...variants.keys()].map((signature) => (signature === "" ? [] : signature.split(" | ")));
      return {
        state: state.id,
        viewport: rows[0] ? `${rows[0].viewport.width}x${rows[0].viewport.height}` : null,
        pageTypesCompared: rows.length,
        pageTypesNotOpened: (state.perPageType ?? []).filter((row) => !row.reached).map((row) => row.pageType),
        identicalOnAllPageTypes: variants.size === 1,
        sameOrderOnAllPageTypes: lists.every((list) => sameRelativeOrder(lists[0]!, list)),
        variants: [...variants.entries()].map(([items, pageTypes]) => ({ items: items === "" ? [] : items.split(" | "), pageTypes })),
      };
    }),
  };
}

/** What stands past the edge of the window, as the dossier names it. */
const pastEdgeRows = (parts: Pick<Element, "tag" | "text" | "path">[]): Record<string, unknown>[] => parts.map((element) => ({ tag: element.tag, text: element.text.slice(0, 60), where: where(element) }));

/** Why a wider page does not scroll, and what the judge still has to find out. */
const CUT_OFF_NOTE = "Deze pagina's zijn breder dan het venster, maar schuiven niet opzij: html of body kapt af wat voorbij de rand staat (overflow-x hidden of clip). `cutOffPastEdge` noemt tot vijf onderdelen daar. Een bezoeker ziet ze alleen als de pagina ze zelf in beeld brengt, bijvoorbeeld met de knoppen van een carrousel. Zo niet, dan zijn ze op deze afmeting niet te bereiken.";

function overflow(name: "reflow" | "zoom200" | "portrait", method: string): Extractor {
  return (run) => {
    const lost = (page: PageData): string[] => {
      const present = new Set(page[name].visibleControls);
      const wide = page.targets.map((target) => `${target.tag}:${target.text}`);
      return [...new Set(wide.filter((control) => !present.has(control)))].sort();
    };
    return {
      pagesExamined: run.pages.length,
      method,
      pagesWithHorizontalScroll: run.pages.filter((page) => page[name].horizontalScroll).map((page) => ({ page: page.label, scrollWidth: page[name].scrollWidth, viewportWidth: page[name].viewportWidth, ...(page[name].pastEdge ? { pastEdge: pastEdgeRows(page[name].pastEdge!) } : {}) })),
      ...(run.pages.some((page) => page[name].cutOffPastEdge) ? { pagesCuttingOff: run.pages.filter((page) => page[name].cutOffPastEdge).map((page) => ({ page: page.label, scrollWidth: page[name].scrollWidth, viewportWidth: page[name].viewportWidth, cutOffPastEdge: pastEdgeRows(page[name].cutOffPastEdge!) })), cuttingOffNl: CUT_OFF_NOTE } : {}),
      ...(run.pages.some((page) => page[name].scrollsToNothing) ? { pagesScrollingToNothing: run.pages.filter((page) => page[name].scrollsToNothing).map((page) => ({ page: page.label, scrollWidth: page[name].scrollWidth, viewportWidth: page[name].viewportWidth })) } : {}),
      elementsWiderThanViewport: group(run, (page) => page[name].offenders, (element) => where(element)).map((entry) => ({ tag: entry.example.tag, text: entry.example.text.slice(0, 60), right: entry.example.right, ...scrollContainer(entry.example.overflowContainer), pages: pagesText(entry.pages, run.pages.length), where: where(entry.example) })),
      scrollContainersExamined: run.pages.every((page) => page[name].offenders.every((element) => element.overflowContainer !== undefined)),
      clippedText: group(run, (page) => page[name].clipped, (element) => where(element)).map((entry) => ({ tag: entry.example.tag, text: entry.example.text.slice(0, 80), textOverflow: entry.example.textOverflow, region: entry.example.region, pages: pagesText(entry.pages, run.pages.length), where: where(entry.example) })),
      controlsNotVisibleAtThisSize: group(run, lost, (control) => control).map((entry) => ({ control: entry.example, pages: pagesText(entry.pages, run.pages.length) })),
      ...(name === "portrait" ? {} : { textUnderFixedLayers: textUnderFixedLayers(run, name) }),
      note: "Bedieningselementen die bij deze afmeting niet zichtbaar zijn, kunnen in een uitklapmenu zitten. Dat is toegestaan als ze daar bereikbaar blijven; controleer dat op de schermafbeelding.",
      content: contentCompared(run, name),
      ...(name === "portrait" ? { rotation: rotation(run), componentsPerPageType: componentsPerPageType(run) } : {}),
      ...(name === "portrait" ? {} : { states: overflowInStates(run, name, lost) }),
      ...(name === "reflow" ? { fixedLayersNarrow: fixedLayers(run, ["narrow"], false) } : {}),
      ...(name === "zoom200" ? { textScaling: textOnlyLarger(run) } : {}),
      screenshots: representativePages(run).map((page) => ({ page: page.label, file: `${page.dir}/probes/${name}.png` })),
    };
  };
}

/**
 * Text that something fixed or sticky lies over at this size, by what scrolling showed. A picture of
 * the whole page draws a fixed element once, where it stood at the top of the page, over whatever
 * lies there. The rows say what the scroll positions showed; the judge still looks at the picture.
 */
function textUnderFixedLayers(run: RunData, name: "reflow" | "zoom200"): Record<string, unknown> {
  const measured = run.pages.filter((page) => page[name].underFixedLayers !== undefined);
  if (measured.length === 0) return { examined: false, note: "In deze run is niet gemeten welke tekst onder een vast of meeschuivend element ligt. Kijk op de schermafbeeldingen." };
  const among = { ...run, pages: measured };
  const rows = (outcome: UnderFixedLine["outcome"]) =>
    group(among, (page) => page[name].underFixedLayers!.lines.filter((line) => line.outcome === outcome), (line) => `${line.layer.path.join(" >>> ")}|${line.path.join(" >>> ")}`).map((entry) => ({
      textNl: underFixedLineNl(entry.example),
      region: entry.example.region,
      pages: pagesText(entry.pages, measured.length),
      where: entry.example.path.join(" >>> "),
    }));
  const notFollowed = measured.filter((page) => page[name].underFixedLayers!.linesNotFollowed > 0).map((page) => ({ page: page.label, lines: page[name].underFixedLayers!.linesNotFollowed }));
  const notExamined = measured.filter((page) => page[name].underFixedLayers!.textNodesNotExamined > 0).map((page) => ({ page: page.label, textNodes: page[name].underFixedLayers!.textNodesNotExamined }));
  const leftOut = group(among, (page) => page[name].underFixedLayers!.excludedLayers, (layer) => layer.path.join(" >>> ")).map((entry) => ({ layer: `${entry.example.tag} "${entry.example.text.slice(0, 40)}"`, reasonNl: entry.example.reasonNl, pages: pagesText(entry.pages, measured.length), where: entry.example.path.join(" >>> ") }));
  return {
    examined: true,
    pagesExamined: measured.length,
    method: `Op elke pagina is bij deze afmeting gemeten over welke regels tekst een element met \`position: fixed\` of \`sticky\` ligt. Eerst bovenaan de pagina, zoals de schermafbeelding van de hele pagina het toont. Daarna op tot 48 scrollposities van boven tot onder. Een regel waar bovenaan een element over ligt, of die op geen van die posities vrij was, is verder gevolgd: op tot 48 posities waarop de hele regel in het venster staat. Onder \`readableAfterScrolling\` staat een regel die op zo'n positie helemaal in beeld staat zonder iets vasts erover. Onder \`lostAtEveryScrollPosition\` staat een regel die op geen van die posities vrij is, of die op een pagina staat die zich niet laat scrollen. Onder \`notMeasured\` staat een regel waarvoor de posities niet zijn nagegaan, met de reden: een regel in een gebied dat zelf scrolt, of een regel hoger of breder dan het venster. Een dialoog telt niet als element over de pagina (\`layersLeftOut\`). Tekst in een vast element zelf is niet gevolgd. Per pagina zijn hooguit ${MAX_FOLLOWED_LINES} regels gevolgd; \`linesNotFollowed\` noemt de pagina's met meer.`,
    lostAtEveryScrollPosition: rows("lost"),
    readableAfterScrolling: rows("readable"),
    notMeasured: rows("notMeasured"),
    ...(notFollowed.length > 0 ? { linesNotFollowed: notFollowed } : {}),
    ...(notExamined.length > 0 ? { textNodesNotExamined: notExamined } : {}),
    ...(leftOut.length > 0 ? { layersLeftOut: leftOut } : {}),
  };
}
/** How many lines under fixed layers the in-page library follows per page (textUnderFixedLayers in browser/inpage.js). */
const MAX_FOLLOWED_LINES = 20;

/** At most this many elements per state and kind: a state that loses more says enough with these and the count. */
const STATE_ROWS = 12;

/** An address without its query, fragment and closing slash: the page a state was opened on, however the recipe wrote it. */
export function pageAddress(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
  } catch {
    return url.replace(/[?#].*$/, "").replace(/\/+$/, "");
  }
}

/** The page of the sample a state was opened on; undefined for a state opened on a page outside the sample. */
export const pageOfState = (run: RunData, state: { url: string | null }): PageData | undefined => run.pages.find((page) => pageAddress(page.item.url) === pageAddress(state.url));

/** Why a state has no measurement at this size. */
function notMeasuredNl(state: Captured, name: "reflow" | "zoom200"): string {
  if (name === "zoom200" && state.viewport && state.viewport.width < ZOOM200_MIN_WIDTH) return `het venster van deze toestand is ${state.viewport.width} pixels breed; op 200% is dat smaller dan 320 pixels, en dat is de meting op 320 pixels van 1.4.10 (reflow.states)`;
  return state.measurementsFailed?.find((entry) => entry.variant === name)?.reasonNl ?? state.variantsNotReached?.find((entry) => entry.variant === name)?.reasonNl ?? "in deze run niet gemeten";
}

/**
 * The measurement at 320 pixels or at 200% in every opened state of the site model. Only what the
 * page the state was opened on does not already show (`newInState`, by tag and name or text, not
 * by path: a banner that a state adds shifts the paths of what follows it), and a control that is
 * missing there at this size too is left out. What an earlier state already showed is counted, not
 * repeated. A state where nothing new is found is only named.
 */
function overflowInStates(run: RunData, name: "reflow" | "zoom200", lostOf: (page: PageData) => string[]): Record<string, unknown> {
  if (!run.siteModel || !run.siteStates) return { examined: false, note: "Deze run heeft geen sitemodel; er zijn geen geopende toestanden." };
  const rows: Record<string, unknown>[] = [];
  const withoutDifference: string[] = [];
  const notMeasured: { state: string; reasonNl: string }[] = [];
  const shown = { offenders: new Set<string>(), clipped: new Set<string>(), controls: new Set<string>() };
  // Examples an earlier state did not show yet, with the count of all of them.
  const capped = <T>(items: T[], seen: Set<string>, key: (item: T) => string, show: (item: T) => Record<string, unknown>): Record<string, unknown> => {
    const fresh = items.filter((item) => !seen.has(key(item)));
    for (const item of fresh.slice(0, STATE_ROWS)) seen.add(key(item));
    return { count: items.length, examples: fresh.slice(0, STATE_ROWS).map(show), ...(items.length > fresh.length ? { alsoInAnEarlierState: items.length - fresh.length } : {}) };
  };
  for (const state of reachedStates(run)) {
    const evidence = run.stateEvidence?.[state.id];
    const measured = name === "zoom200" && state.viewport && state.viewport.width < ZOOM200_MIN_WIDTH ? undefined : evidence?.[name];
    if (!measured) {
      notMeasured.push({ state: state.id, reasonNl: notMeasuredNl(state, name) });
      continue;
    }
    const page = pageOfState(run, state);
    const compared = page ? [page] : run.pages;
    // Over the whole list: of two identical elements in the state where the page had one, one is new.
    const offenders = newInState(measured.offenders, mergeOnLoad(compared.map((other) => indexOnLoad(other[name].offenders))));
    const clipped = newInState(measured.clipped, mergeOnLoad(compared.map((other) => indexOnLoad(other[name].clipped))));
    const lostOnPage = new Set(compared.flatMap(lostOf));
    const present = new Set(measured.visibleControls);
    // Compared with the controls of the state in its own window: what the opened part showed and is gone at this size.
    const lost = evidence!.targets ? [...new Set(evidence!.targets.map((target) => `${target.tag}:${target.text}`))].filter((control) => !present.has(control) && !lostOnPage.has(control)).sort() : null;
    const pageScrolls = page ? page[name].horizontalScroll : null;
    const cutsOff = measured.cutOffPastEdge !== undefined && page?.[name].cutOffPastEdge === undefined;
    const closedAtSize = measured.stateStillReachedAtSize === false;
    const closedAfterwards = measured.stateStillReachedAfterwards === false;
    if (!(measured.horizontalScroll && pageScrolls !== true) && !cutsOff && offenders.length === 0 && clipped.length === 0 && lost !== null && lost.length === 0 && !closedAtSize && !closedAfterwards) {
      withoutDifference.push(state.id);
      continue;
    }
    rows.push({
      state: state.id,
      comparedWith: page ? page.label : "alle pagina's: de toestand ging open op een pagina buiten de steekproef",
      viewport: measured.viewport ? `${measured.viewport.width}x${measured.viewport.height}` : null,
      horizontalScroll: measured.horizontalScroll,
      ...(measured.horizontalScroll ? { scrollWidth: measured.scrollWidth, pageAlsoScrolls: pageScrolls, ...(measured.pastEdge ? { pastEdge: pastEdgeRows(measured.pastEdge) } : {}) } : {}),
      ...(measured.cutOffPastEdge ? { scrollWidth: measured.scrollWidth, pageAlsoCutsOff: page ? page[name].cutOffPastEdge !== undefined : null, cutOffPastEdge: pastEdgeRows(measured.cutOffPastEdge) } : {}),
      ...(offenders.length > 0 ? { elementsWiderThanViewport: capped(offenders, shown.offenders, contentKey, (element) => ({ tag: element.tag, text: element.text.slice(0, 60), right: element.right, ...scrollContainer(element.overflowContainer), where: where(element) })) } : {}),
      ...(clipped.length > 0 ? { clippedText: capped(clipped, shown.clipped, contentKey, (element) => ({ tag: element.tag, text: element.text.slice(0, 80), textOverflow: element.textOverflow, region: element.region, where: where(element) })) } : {}),
      ...(lost === null ? { controlsCompared: false, controlsNotComparedNl: "van deze toestand zijn de bedieningselementen in haar eigen venster niet vastgelegd, dus niet vast te stellen welke op deze afmeting wegvallen" } : lost.length > 0 ? { controlsNotVisibleAtThisSize: capped(lost, shown.controls, (control) => control, (control) => ({ control })) } : {}),
      ...(closedAtSize
        ? { openAtSize: false, noteNl: "Op deze afmeting stond de toestand niet meer open: deze rij is de pagina zonder de toestand. Meet de toestand zelf op deze afmeting." }
        : closedAfterwards
          ? { openAtSize: measured.stateStillReachedAtSize ?? null, openAfterRestore: false, noteNl: "Na het terugzetten van het venster stond de toestand niet meer open. Op deze afmeting zelf wel (of dat is niet vastgelegd, in een oudere run): bekijk de schermafbeelding voordat je op deze rij bouwt." }
          : {}),
      screenshot: state.files[`${name}Screenshot`] ?? null,
    });
  }
  return {
    examined: rows.length + withoutDifference.length > 0,
    method: `Elke toestand uit het sitemodel die openging, is ${name === "reflow" ? "op 320 bij 256 pixels" : "in een venster van de helft van de breedte en de hoogte, zoals op 200% zoom"} gemeten zoals de pagina's. Een rij noemt alleen wat de pagina waarop de toestand openging (\`comparedWith\`) niet al toont, herkend aan het soort element en de tekst en niet aan de plek in de code: wat daar ook uitsteekt of is afgekapt, en bedieningselementen die daar op deze afmeting ook ontbreken, staan bij de pagina's en niet hier. Wat een eerdere toestand al als voorbeeld gaf, telt mee in \`count\` maar staat er niet nog eens (\`alsoInAnEarlierState\`). \`controlsNotVisibleAtThisSize\` vergelijkt met de bedieningselementen van de toestand in haar eigen venster. \`statesWithoutDifference\` noemt de toestanden waar niets nieuws is gevonden.`,
    rows,
    statesWithoutDifference: withoutDifference,
    ...(notMeasured.length > 0 ? { statesNotMeasured: notMeasured } : {}),
  };
}

/** The windows the fixed elements of a page were measured in. */
const LAYER_WINDOWS = { wide: { size: "1280x800", select: (page: PageData) => page.overlays }, narrow: { size: "360x740", select: (page: PageData) => page.overlaysNarrow } } as const;

/**
 * Fixed and sticky elements that lie over text or controls of the page, with the share of the window
 * they take and what lies under them at the top and further down. One row per element and window, with
 * the pages it is on. An element in an opened state is named only when the pages do not already have it.
 */
export function fixedLayers(run: RunData, windows: (keyof typeof LAYER_WINDOWS)[], withStates: boolean): Record<string, unknown> {
  const measured = windows.filter((window) => run.pages.some((page) => LAYER_WINDOWS[window].select(page)));
  if (measured.length === 0) return { examined: false, note: "Vaste en meeschuivende elementen zijn in deze run niet gemeten." };
  const show = (overlay: Overlay): Record<string, unknown> => ({
    tag: overlay.tag,
    text: overlay.text.replace(/\s+/g, " ").trim().slice(0, 60),
    position: overlay.position,
    shareOfWindow: overlay.share,
    ...(overlay.covers ? { coversAtTop: covered(overlay.covers.top), coversScrolled: overlay.covers.scrolled ? covered(overlay.covers.scrolled) : null } : { covers: "niet gemeten" }),
    where: where(overlay),
  });
  const covered = (count: NonNullable<Overlay["covers"]>["top"]): Record<string, unknown> => ({ textLines: `${count.text} van ${count.ofText}`, controls: `${count.controls} van ${count.ofControls}`, ...(count.example ? { example: count.example } : {}) });
  const onPages = new Set<string>();
  const rows = measured.flatMap((window) => {
    const { size, select } = LAYER_WINDOWS[window];
    const pagesMeasured = run.pages.filter((page) => select(page));
    return group({ ...run, pages: pagesMeasured }, (page) => (select(page) ?? []).filter(coversContent), (overlay) => where(overlay)).map((entry) => {
      onPages.add(where(entry.example));
      return { window: size, ...show(entry.example), pages: pagesText(entry.pages, pagesMeasured.length) };
    });
  });
  const overNothing = new Set(measured.flatMap((window) => run.pages.flatMap((page) => (LAYER_WINDOWS[window].select(page) ?? []).filter((overlay) => !coversContent(overlay)).map(where))));
  // A run from before layers said whether they are a dialog cannot tell the dialog a state opened from a layer over the page.
  const flagged = reachedStates(run).every((state) => (run.stateEvidence?.[state.id]?.overlays ?? []).every((overlay) => overlay.modal !== undefined));
  const inStates =
    withStates && flagged
      ? reachedStates(run).flatMap((state) => {
          const layers = run.stateEvidence?.[state.id]?.overlays ?? [];
          // A dialog the state opened, and the backdrop without text behind it, are the state itself and not a layer over the page.
          const hasDialog = layers.some((overlay) => overlay.modal === true);
          return layers.filter((overlay) => coversContent(overlay) && !onPages.has(where(overlay)) && overlay.modal !== true && !(hasDialog && overlay.text.trim() === "")).map((overlay) => ({ state: state.id, window: state.viewport ? `${state.viewport.width}x${state.viewport.height}` : null, ...show(overlay) }));
        })
      : [];
  return {
    examined: true,
    method: `Op elke pagina zijn de elementen met \`position: fixed\` of \`sticky\` gemeten (${measured.map((window) => LAYER_WINDOWS[window].size).join(" en ")}${withStates ? ", en in elke toestand uit het sitemodel" : ""}): welk deel van het venster ze innemen en hoeveel regels tekst en bedieningselementen van de pagina eronder liggen, met de pagina bovenaan en verder naar beneden gescrold. Een rij staat er alleen als het element over tekst of bedieningselementen ligt; \`layersOverNothing\` telt de vaste elementen naast de content.${withStates ? ` \`inStates\` noemt alleen wat de pagina's niet al hebben, zonder de dialoog die de toestand opende en de achtergrond daarachter, hoogstens ${STATE_ROWS} met het totaal in \`inStatesCount\`.` : ""}`,
    rows,
    ...(withStates && flagged ? { inStates: inStates.slice(0, STATE_ROWS), ...(inStates.length > STATE_ROWS ? { inStatesCount: inStates.length } : {}) } : {}),
    ...(withStates && !flagged ? { inStatesNotShownNl: "In deze run zeggen de vaste lagen in de toestanden niet of ze een dialoog zijn, dus is de dialoog die een toestand opende niet te scheiden van een laag over de pagina. Vaste lagen in toestanden staan daarom niet in deze tabel; de bedekte focus in toestanden staat in `keyboard.states`." } : {}),
    layersOverNothing: overNothing.size,
  };
}

/** Rows of one list of the dossier at most: a site that switches to its narrow layout with larger text can lose its whole menu on every page. */
const TEXT_SCALING_ROWS = 30;
/** More rows than this from one region become one row with examples: a menu that goes behind a button is one thing to look at. */
const REGION_ROWS = 3;

const capped = <T>(rows: T[], folded = 0): { rows: T[]; more: number } => ({ rows: rows.slice(0, TEXT_SCALING_ROWS), more: Math.max(0, rows.length - TEXT_SCALING_ROWS) + folded });

/** The main content first, then what has no landmark, then header, navigation, footer and the rest around it. */
const regionRank = (region: string | null | undefined): number => (region === null || region === undefined ? 1 : region.startsWith("main") ? 0 : 2);

/**
 * One answer over the pages a row stands on: true or false when every page says so, the pages
 * where it holds when only some do, null when it holds nowhere and some page could not tell.
 */
function acrossPages(pages: string[], total: number, holds: (label: string) => boolean | null): boolean | string | null {
  const answers = pages.map((label) => [label, holds(label)] as const);
  const yes = answers.filter(([, value]) => value === true).map(([label]) => label);
  if (yes.length === pages.length) return true;
  if (yes.length > 0) return pagesText(yes, total);
  return answers.every(([, value]) => value === false) ? false : null;
}

type RegionRow = { region: string | null; pages: string; alsoNotVisibleAt200PercentZoom: boolean | string | null };

/**
 * Rows sorted with the main content first. Around the main content (navigation, header, footer)
 * the rows of one region that agree on whether 200% zoom shows them become one row with the count
 * and the first examples, when there are more than a few: a menu that goes behind a button is one
 * thing to look at. A row that is not visible at 200% zoom either stays on its own: that can be a loss.
 * `folded` counts the rows that only stand in such a row as a number.
 */
function byRegion<T extends RegionRow>(rows: T[], label: (row: T) => string): { rows: (T | Record<string, unknown>)[]; folded: number } {
  const out: { rank: number; row: T | Record<string, unknown> }[] = [];
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    if (regionRank(row.region) !== 2 || row.alsoNotVisibleAt200PercentZoom === true) out.push({ rank: regionRank(row.region), row });
    else {
      const key = `${row.region}\u0000${JSON.stringify(row.alsoNotVisibleAt200PercentZoom)}`;
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
  }
  let folded = 0;
  for (const inGroup of groups.values()) {
    if (inGroup.length <= REGION_ROWS) {
      for (const row of inGroup) out.push({ rank: 2, row });
      continue;
    }
    folded += inGroup.length - REGION_ROWS;
    out.push({ rank: 2, row: { region: inGroup[0]!.region, rows: inGroup.length, examples: inGroup.slice(0, REGION_ROWS).map(label), pages: [...new Set(inGroup.map((row) => row.pages))].join(" | "), alsoNotVisibleAt200PercentZoom: inGroup[0]!.alsoNotVisibleAt200PercentZoom } });
  }
  return { rows: out.sort((a, b) => a.rank - b.rank).map((entry) => entry.row), folded };
}

/** A control as `controlKey` writes it: element, the first 40 characters of its text (which can hold a bar itself), region. */
const parseControl = (key: string): { tag: string; text: string; region: string | null } => {
  const first = key.indexOf("|");
  const last = key.lastIndexOf("|");
  if (first < 0 || first === last) return { tag: first < 0 ? key : key.slice(0, first), text: first < 0 ? "" : key.slice(first + 1), region: null };
  const region = key.slice(last + 1);
  return { tag: key.slice(0, first), text: key.slice(first + 1, last), region: region === "" || region === "null" ? null : region };
};

/**
 * Text at 200% the other way a browser offers (WCAG 1.4.4): the default font size doubled in the
 * default window, against the same page at the default size, and the size of each piece of text
 * laid next to its size at 200% zoom. Per page, and per reached state of the site model; a state
 * lists only what the pages do not already show.
 */
function textOnlyLarger(run: RunData): Record<string, unknown> {
  const scalingOf = (page: PageData): TextScaling | null => (page.textScaling && !("failedNl" in page.textScaling) ? page.textScaling : null);
  const measured = run.pages.filter((page) => scalingOf(page) !== null);
  const failed = run.pages.flatMap((page) => (page.textScaling && "failedNl" in page.textScaling ? [{ page: page.label, reasonNl: page.textScaling.failedNl }] : []));
  const states = reachedStates(run);
  const stateScaling = states.flatMap((state) => {
    const evidence = run.stateEvidence?.[state.id]?.textScaling;
    return evidence && !("failedNl" in evidence) ? [{ state, evidence }] : [];
  });
  // Tried and failed: the reason. Not tried at all (an older or stopped sweep) is a gap of the sweep, which the gate reports.
  const statesNotMeasured = states.flatMap((state) => {
    const evidence = run.stateEvidence?.[state.id]?.textScaling;
    return evidence && "failedNl" in evidence ? [{ state: state.id, reasonNl: evidence.failedNl }] : [];
  });
  const statesWithoutMeasurement = states.filter((state) => run.stateEvidence?.[state.id]?.textScaling === undefined).map((state) => state.id);
  if (measured.length === 0 && stateScaling.length === 0) {
    return {
      examined: false,
      note: "Alleen de tekst vergroten (de standaardlettergrootte verdubbeld) is in deze run niet door de veegronde gemeten. De poort meldt dat als gat van de veegronde; meet het zelf met `loep zoom` waar het budget reikt.",
      ...(failed.length > 0 ? { notMeasured: failed } : {}),
      ...(statesNotMeasured.length > 0 ? { statesNotMeasured } : {}),
      ...(statesWithoutMeasurement.length > 0 ? { statesWithoutMeasurement } : {}),
    };
  }
  const total = measured.length;
  const of = { ...run, pages: measured };
  const byLabel = new Map(measured.map((page) => [page.label, page]));
  // Without the sizes at 200% zoom the two ways are not laid next to each other: byNeither and onlyByTextOnly then say nothing there.
  const notCompared = (scaling: TextScaling): boolean => scaling.blocks > 0 && (scaling.comparedWithZoom ?? 0) === 0;
  const squash = (text: string): string => text.replace(/\s+/g, " ").trim();
  // Cut off at 200% zoom as well: true. Shown at 200% zoom and not cut off there: false. Not to be found among what zoom shows (another element, or no content measured): null, not "shown in full".
  const clippedAtZoom = (label: string, element: { path: string[]; text: string }): boolean | null => {
    const page = byLabel.get(label)!;
    if (page.zoom200.clipped.some((clipped) => where(clipped) === where(element))) return true;
    const content = page.zoom200.content;
    if (!content) return null;
    return content.headings.includes(squash(element.text)) || content.textBlocks.includes(squash(element.text)) ? false : null;
  };
  // Not shown at 200% zoom: not among the headings and text blocks of the zoom probe. Null in a run without that content.
  const textGoneAtZoom = (label: string, text: string): boolean | null => {
    const content = byLabel.get(label)!.zoom200.content;
    return content ? !content.headings.includes(squash(text)) && !content.textBlocks.includes(squash(text)) : null;
  };
  // Not visible at 200% zoom: what `controlsNotVisibleAtThisSize` lists for the page. Null when the control is not among the targets of the page.
  const controlGoneAtZoom = (label: string, key: string): boolean | null => {
    const page = byLabel.get(label)!;
    const control = parseControl(key);
    const wide = page.targets.filter((target) => target.tag === control.tag && target.text.slice(0, 40) === control.text);
    if (wide.length === 0) return null;
    // A control that stands more than once: gone at zoom when fewer copies are visible there than in the default window.
    const atZoom = page.zoom200.visibleControls.filter((visible) => wide.some((target) => visible === `${target.tag}:${target.text}`)).length;
    return atZoom < wide.length;
  };
  const lostFirst = (row: { textLost: boolean | null }): number => (row.textLost === true ? 0 : row.textLost === null ? 1 : 2);
  const clippedRows = group(of, (page) => scalingOf(page)!.textOnly.newlyClipped, (element) => where(element))
    .map((entry) => ({
      tag: entry.example.tag,
      text: entry.example.text.slice(0, 80),
      ...(entry.example.textOverflow !== undefined ? { textOverflow: entry.example.textOverflow } : {}),
      ...textCutOf(entry.example as unknown as Record<string, unknown>),
      region: entry.example.region ?? null,
      // Lost with both ways of enlarging: what R2 asks. Only with the larger font size: zoom may still be the way that works.
      alsoClippedAt200PercentZoom: acrossPages(entry.pages, total, (label) => clippedAtZoom(label, entry.example)),
      pages: pagesText(entry.pages, total),
      where: where(entry.example),
    }))
    // Lines of text that fall outside first, then the main content before what stands around it.
    .sort((a, b) => lostFirst(a) - lostFirst(b) || regionRank(a.region) - regionRank(b.region));
  const goneRows = group(of, (page) => scalingOf(page)!.textOnly.textGone, (element) => where(element)).map((entry) => ({
    tag: entry.example.tag,
    text: entry.example.text.slice(0, 80),
    region: entry.example.region ?? null,
    alsoNotVisibleAt200PercentZoom: acrossPages(entry.pages, total, (label) => textGoneAtZoom(label, entry.example.text)),
    pages: pagesText(entry.pages, total),
    where: where(entry.example),
  }));
  const controlRows = group(of, (page) => scalingOf(page)!.textOnly.controlsGone, (control) => control).map((entry) => ({
    control: entry.example,
    region: parseControl(entry.example).region,
    alsoNotVisibleAt200PercentZoom: acrossPages(entry.pages, total, (label) => controlGoneAtZoom(label, entry.example)),
    pages: pagesText(entry.pages, total),
  }));
  const growthRows = (select: (scaling: TextScaling) => TextGrowth[]) =>
    group(of, (page) => select(scalingOf(page)!), (entry) => where(entry)).map((entry) => ({ tag: entry.example.tag, text: entry.example.text.slice(0, 60), drawn: entry.example.drawn, byZoom: entry.example.byZoom, byTextOnly: entry.example.byTextOnly, pages: pagesText(entry.pages, total), where: where(entry.example) }));
  const clipped = capped(clippedRows);
  const goneByRegion = byRegion(goneRows, (row) => row.text);
  const controlsByRegion = byRegion(controlRows, (row) => row.control);
  const gone = capped(goneByRegion.rows, goneByRegion.folded);
  const controls = capped(controlsByRegion.rows, controlsByRegion.folded);
  const neither = capped(growthRows((scaling) => scaling.byNeither));
  const onlyText = capped(growthRows((scaling) => scaling.onlyByTextOnly));
  const pagesCutOff = measured.filter((page) => scalingOf(page)!.textOnly.cutOffPastEdge).map((page) => ({ page: page.label, cutOffPastEdge: pastEdgeRows(scalingOf(page)!.textOnly.cutOffPastEdge!) }));
  const pagesScroll = measured.filter((page) => scalingOf(page)!.textOnly.horizontalScroll).map((page) => page.label);
  // What a page already shows is not said again for a state.
  const onPages = new Set([...clippedRows, ...goneRows].map((row) => row.where));
  const controlsOnPages = new Set(controlRows.map((row) => row.control));
  const stateRows = stateScaling.map(({ state, evidence }) => {
    const newlyClipped = evidence.textOnly.newlyClipped.filter((element) => !onPages.has(where(element)));
    const textGone = evidence.textOnly.textGone.filter((element) => !onPages.has(where(element)));
    const controlsGone = evidence.textOnly.controlsGone.filter((control) => !controlsOnPages.has(control));
    // A state in a window narrower than 640 pixels has no 200% of its own by design (#853): there zoom is the reflow at 320 pixels.
    const width = evidence.viewport?.width ?? state.viewport?.width;
    const narrow = width !== undefined && width < ZOOM200_MIN_WIDTH;
    return {
      state: state.id,
      viewport: evidence.viewport ? `${evidence.viewport.width}x${evidence.viewport.height}` : null,
      comparedWithZoom: evidence.comparedWithZoom ?? 0,
      notComparedWithZoom: narrow ? false : notCompared(evidence),
      ...(narrow ? { zoomNotApplicableNl: `niet van toepassing op smal scherm: het venster is ${width} pixels breed, op 200% zoom is dat smaller dan 320 pixels, en dat is de meting op 320 pixels van 1.4.10 (\`reflow.states\`)` } : {}),
      newlyClippedText: newlyClipped.slice(0, TEXT_SCALING_ROWS).map((element) => ({ tag: element.tag, text: element.text.slice(0, 80), ...(element.textOverflow !== undefined ? { textOverflow: element.textOverflow } : {}), ...textCutOf(element as unknown as Record<string, unknown>), region: element.region ?? null, where: where(element) })),
      textGone: textGone.slice(0, TEXT_SCALING_ROWS).map((element) => ({ tag: element.tag, text: element.text.slice(0, 80), region: element.region ?? null, where: where(element) })),
      controlsGone: controlsGone.slice(0, TEXT_SCALING_ROWS),
      byNeither: evidence.byNeither.length,
      horizontalScroll: evidence.textOnly.horizontalScroll,
      ...(evidence.textOnly.cutOffPastEdge ? { cutOffPastEdge: pastEdgeRows(evidence.textOnly.cutOffPastEdge) } : {}),
      stillInThisStateAfterwards: evidence.stateStillReachedAfterwards ?? null,
      screenshot: state.files.textScalingScreenshot ?? null,
    };
  });
  // Sideways scrolling in a state says something only when the pages do not already scroll sideways.
  const saysSomething = (row: (typeof stateRows)[number]): boolean => row.newlyClippedText.length > 0 || row.textGone.length > 0 || row.controlsGone.length > 0 || row.byNeither > 0 || row.notComparedWithZoom || (row.horizontalScroll && pagesScroll.length === 0) || (row.cutOffPastEdge !== undefined && pagesCutOff.length === 0);
  return {
    examined: true,
    method: `${TEXT_SCALING_NOTE}. Op elke pagina is de pagina met de grotere lettergrootte gelegd naast dezelfde pagina op de gewone lettergrootte, in hetzelfde venster: \`newlyClippedText\` is tekst die pas met de grotere letters wordt afgekapt (regels die echt wegvallen eerst, de hoofdinhoud voor kop, navigatie en voet), \`textGone\` tekst die op de gewone grootte te zien was en met de grotere letters niet meer, \`controlsGone\` bedieningselementen die dan niet meer te zien zijn. Heeft een gebied rond de hoofdinhoud (navigatie, kop, voet) meer dan ${REGION_ROWS} rijen die het eens zijn over 200% zoom, dan staan ze als één rij met het aantal en de eerste voorbeelden; rijen die ook op 200% zoom niet te zien zijn, staan altijd los. De rijen die alleen in zo'n telling staan, tellen mee in \`textGoneNotListed\` en \`controlsGoneNotListed\`. \`alsoClippedAt200PercentZoom\` zegt of dezelfde tekst ook op 200% zoom is afgekapt (\`zoom.clippedText\`), \`alsoNotVisibleAt200PercentZoom\` of de tekst of het bedieningselement ook op 200% zoom niet te zien is (\`zoom.content\`, \`zoom.controlsNotVisibleAtThisSize\`). Waar: het gaat met beide manieren verloren. Onwaar: met zoom is het wel (volledig) te zien. Een lijst van pagina's: het geldt alleen op die pagina's. Null: niet na te gaan. \`byNeither\` is tekst die met geen van beide manieren twee keer zo groot wordt, \`onlyByTextOnly\` tekst die het alleen met de grotere lettergrootte haalt; \`notComparedWithZoom\` noemt pagina's met tekst waar de grootte op 200% zoom niet bekend was, zodat die twee lijsten daar niets zeggen. Tekst die over andere tekst heen valt, meet dit niet: bekijk daarvoor de schermafbeeldingen. In elke toestand uit het sitemodel is hetzelfde gemeten in het venster van die toestand (\`states\`); daar staat alleen wat de pagina's niet al tonen. Een toestand in een venster smaller dan ${ZOOM200_MIN_WIDTH} pixels heeft geen eigen meting op 200% zoom: op 200% is dat venster smaller dan 320 pixels, en dat is de meting op 320 pixels van 1.4.10 (\`reflow.states\`). Zo'n toestand heeft \`zoomNotApplicableNl\` en is geen plek die je zelf nameet; \`byNeither\` en \`onlyByTextOnly\` zeggen daar niets.`,
    pagesExamined: measured.length,
    ...(failed.length > 0 ? { notMeasured: failed } : {}),
    pieces: {
      measured: measured.reduce((sum, page) => sum + scalingOf(page)!.blocks, 0),
      comparedWithZoom: measured.reduce((sum, page) => sum + (scalingOf(page)!.comparedWithZoom ?? 0), 0),
      doubledByZoom: measured.reduce((sum, page) => sum + scalingOf(page)!.doubledByZoom, 0),
      doubledByTextOnly: measured.reduce((sum, page) => sum + scalingOf(page)!.doubledByTextOnly, 0),
    },
    notComparedWithZoom: measured.filter((page) => notCompared(scalingOf(page)!)).map((page) => page.label),
    newlyClippedText: clipped.rows,
    ...(clipped.more > 0 ? { newlyClippedTextNotListed: clipped.more } : {}),
    textGone: gone.rows,
    ...(gone.more > 0 ? { textGoneNotListed: gone.more } : {}),
    controlsGone: controls.rows,
    ...(controls.more > 0 ? { controlsGoneNotListed: controls.more } : {}),
    byNeither: neither.rows,
    ...(neither.more > 0 ? { byNeitherNotListed: neither.more } : {}),
    onlyByTextOnly: onlyText.rows,
    ...(onlyText.more > 0 ? { onlyByTextOnlyNotListed: onlyText.more } : {}),
    pagesWithHorizontalScroll: pagesScroll,
    ...(pagesCutOff.length > 0 ? { pagesCuttingOff: pagesCutOff } : {}),
    screenshots: representativePages(of).map((page) => ({ page: page.label, file: `${page.dir}/probes/textscaling.png` })),
    states: stateRows.filter(saysSomething),
    statesWithoutLoss: stateRows.filter((row) => !saysSomething(row)).map((row) => row.state),
    statesNotMeasured,
    statesWithoutMeasurement,
  };
}

/** One page per template: enough to look at, without sending thirty near-identical screenshots. */
export function representativePages(run: RunData, limit = 12): PageData[] {
  const seen = new Set<string>();
  const chosen: PageData[] = [];
  for (const page of run.pages) {
    if (seen.has(page.item.templateHash)) continue;
    seen.add(page.item.templateHash);
    chosen.push(page);
  }
  // Prefer the richest pages when there are more templates than we can show.
  return chosen.sort((a, b) => (b.facts.counts.elements as number) - (a.facts.counts.elements as number)).slice(0, limit).sort((a, b) => a.label.localeCompare(b.label));
}

export const reflow = overflow("reflow", "Venster van 320 bij 256 CSS-pixels, gelijk aan 1280 bij 1024 op 400% zoom.");
export const zoom = overflow("zoom200", "Venster van 640 bij 400 CSS-pixels met schaalfactor 2, gelijk aan 1280 bij 800 op 200% zoom.");
export const orientation = overflow("portrait", "Venster van 800 bij 1280 CSS-pixels (staand); de liggende weergave is de standaardrun.");

/** Controls that come and go with the wider text spacing, and what a button that came showed when it was opened with the spacing in force. */
function spacingControls(run: RunData): Record<string, unknown> {
  const windows = [
    ["1280 breed", (page: PageData) => page.textspacing.controls, ""],
    ["320 breed", (page: PageData) => page.smallest?.textspacing.controls, "smallest-"],
  ] as const;
  if (!run.pages.some((page) => windows.some(([, select]) => select(page) !== undefined))) return { examined: false, note: "Welke bedieningselementen met de ruimere tekstafstand verschijnen of verdwijnen, is in deze run niet gemeten." };
  return {
    examined: true,
    method: "Op elke pagina zijn de zichtbare bedieningselementen vóór en na het afdwingen van de ruimere tekstafstand naast elkaar gelegd, in het standaardvenster en op 320 pixels breed. `appeared` is wat er alleen mét de ruimere afstand is, zoals een knop die opneemt wat niet meer in de kop past; `disappeared` is wat er alleen zonder is. Elke knop of uitklapper die verscheen, is met de ruimere afstand nog aan geactiveerd: `opened` zegt welke links en knoppen hij toonde, welke tekst daarbinnen is afgekapt en waar de schermafbeelding staat. `foundBehind` bij een verdwenen element noemt de knop waarachter het is teruggevonden; staat daar niets, dan is het element met de ruimere afstand nergens teruggevonden.",
    windows: windows.map(([window, select, prefix]) => {
      const measured = run.pages.filter((page) => select(page) !== undefined);
      const of = { ...run, pages: measured };
      return {
        window,
        pagesExamined: measured.length,
        appeared: group(of, (page) => select(page)!.appeared, (entry) => `${entry.control}|${(entry.opened?.controls ?? []).join(",")}|${entry.opened?.failedNl ?? ""}`).map((entry) => ({ control: entry.example.control, ...(entry.example.opened ? { opened: { ...entry.example.opened, screenshot: entry.example.opened.screenshot ? `${measured.find((page) => page.label === entry.pages[0])!.dir}/${entry.example.opened.screenshot}` : null } } : { opened: "geen knop of uitklapper, niet geactiveerd" }), pages: pagesText(entry.pages, measured.length), where: entry.example.where })),
        disappeared: group(of, (page) => select(page)!.disappeared, (entry) => `${entry.control}|${entry.foundBehind}`).map((entry) => ({ control: entry.example.control, foundBehind: entry.example.foundBehind, pages: pagesText(entry.pages, measured.length) })),
        disappearedAndNotFound: group(of, (page) => select(page)!.disappeared.filter((entry) => entry.foundBehind === null), (entry) => entry.control).length,
        screenshotsOpened: `probes/${prefix}textspacing-opened-<n>.png in de map van de pagina`,
      };
    }),
  };
}

/**
 * Whether text disappears in an element that cuts off its overflow, measured on the lines of text
 * themselves: `textLost`, and how many lines stick out (`linesCut`), how many are out of sight
 * altogether (`linesHidden`) and by how many pixels at most. Padding or line height that runs past
 * the edge is no loss. Null in a run from before this was measured.
 */
const textCutOf = (element: { [key: string]: unknown }): { textLost: boolean | null; textOutside?: { linesCut: number; linesHidden: number; pixels: number } } => {
  const cut = element.textCut as { lost: boolean; linesCut: number; linesHidden: number; pixels: number } | undefined;
  return cut ? { textLost: cut.lost, textOutside: { linesCut: cut.linesCut, linesHidden: cut.linesHidden, pixels: cut.pixels } } : { textLost: null };
};

export const textSpacing: Extractor = (run) => {
  type Spacing = PageData["textspacing"];
  const clipped = (select: (page: PageData) => Spacing | undefined) => group(run, (page) => select(page)?.newlyClipped ?? [], (element) => where(element)).map((entry) => ({ tag: entry.example.tag, text: entry.example.text.slice(0, 80), textOverflow: entry.example.textOverflow, ...textCutOf(entry.example), region: entry.example.region, pages: pagesText(entry.pages, run.pages.length), where: where(entry.example) }));
  const resistant = (select: (page: PageData) => Spacing | undefined) => group(run, (page) => select(page)?.textWithoutSpacing ?? [], (element) => where(element)).map((entry) => ({ tag: entry.example.tag, text: entry.example.text.slice(0, 60), region: entry.example.region, pages: pagesText(entry.pages, run.pages.length), where: where(entry.example) }));
  const atSmallest = (page: PageData): Spacing | undefined => page.smallest?.textspacing;
  const measuredSmallest = run.pages.filter((page) => atSmallest(page) !== undefined);
  return {
    pagesExamined: run.pages.length,
    method: "Regelhoogte 1,5, alinea-afstand 2em, letterafstand 0,12em en woordafstand 0,16em, afgedwongen met een eigen stylesheet in het document en in elke shadow root, ook op content die een webcomponent in een slot toont. Het stylesheet blijft aan: een shadow root die later ontstaat (een menu dat zijn items bij elk openen opnieuw maakt) krijgt het meteen, ook als het onderdeel zijn eigen stylesheets toewijst. Daarna is gemeten welke tekst wordt afgekapt, en welke tekst de afstand ondanks alles niet kreeg. Gemeten in het standaardvenster en op 320 pixels breed (`at320`), en in elke toestand uit het sitemodel (`states`). In een toestand staat de ruimere afstand al aan vanaf het laden van de pagina, dus voordat het recept het menu, het venster of het paneel opent; vergeleken is met dezelfde toestand zonder die afstand.",
    shadowRootsStyled: run.pages.reduce((sum, page) => sum + page.textspacing.shadowRootsStyled, 0),
    newlyClippedText: clipped((page) => page.textspacing),
    textThatDidNotTakeTheSpacing: resistant((page) => page.textspacing),
    textThatDidNotTakeTheSpacingCount: run.pages.reduce((sum, page) => sum + (page.textspacing.textWithoutSpacingCount ?? 0), 0),
    pagesWithHorizontalScrollAfter: run.pages.filter((page) => page.textspacing.horizontalScrollAfter).map((page) => page.label),
    ...(run.pages.some((page) => page.textspacing.cutOffPastEdgeAfter) ? { pagesCuttingOffAfter: run.pages.filter((page) => page.textspacing.cutOffPastEdgeAfter).map((page) => ({ page: page.label, cutOffPastEdge: pastEdgeRows(page.textspacing.cutOffPastEdgeAfter!) })) } : {}),
    controlsOnlyWithSpacing: spacingControls(run),
    screenshots: representativePages(run).map((page) => ({ page: page.label, file: `${page.dir}/probes/textspacing.png` })),
    at320:
      measuredSmallest.length === 0
        ? { examined: false, note: "Op 320 pixels breed is de tekstafstand in deze run niet gemeten." }
        : {
            examined: true,
            pagesExamined: measuredSmallest.length,
            newlyClippedText: clipped(atSmallest),
            textThatDidNotTakeTheSpacing: resistant(atSmallest),
            textThatDidNotTakeTheSpacingCount: measuredSmallest.reduce((sum, page) => sum + (atSmallest(page)!.textWithoutSpacingCount ?? 0), 0),
            // At this width a page may scroll sideways before the spacing too: compare with reflow.
            pagesWithHorizontalScrollAfter: measuredSmallest.filter((page) => atSmallest(page)!.horizontalScrollAfter).map((page) => page.label),
            ...(measuredSmallest.some((page) => atSmallest(page)!.cutOffPastEdgeAfter) ? { pagesCuttingOffAfter: measuredSmallest.filter((page) => atSmallest(page)!.cutOffPastEdgeAfter).map((page) => ({ page: page.label, cutOffPastEdge: pastEdgeRows(atSmallest(page)!.cutOffPastEdgeAfter!) })) } : {}),
            screenshots: representativePages(run).filter((page) => page.smallest).map((page) => ({ page: page.label, file: `${page.dir}/probes/smallest-textspacing.png` })),
          },
    states: reachedStates(run).map((state) => {
      const measured = run.stateEvidence?.[state.id]?.textSpacing;
      if (!measured) return { state: state.id, examined: false };
      if (measured.reachedWithSpacing === false) return { state: state.id, examined: true, appliedBeforeOpening: true, openedWithSpacing: false, notOpenedNl: measured.reasonNl ?? null, note: "Met de ruimere tekstafstand aan liet het recept deze toestand niet meer openen. Ga na of het onderdeel met die afstand nog te openen is." };
      return {
        state: state.id,
        examined: true,
        appliedBeforeOpening: measured.appliedBeforeOpening === true,
        openedWithSpacing: measured.appliedBeforeOpening === true ? true : null,
        newlyClippedText: (measured.newlyClipped ?? []).map((element) => ({ tag: element.tag, text: element.text.slice(0, 80), textOverflow: element.textOverflow, ...textCutOf(element), region: element.region, where: where(element) })),
        textThatDidNotTakeTheSpacingCount: measured.textWithoutSpacingCount ?? 0,
        horizontalScrollAfter: measured.horizontalScrollAfter ?? null,
        ...(measured.cutOffPastEdgeAfter ? { cutOffPastEdgeAfter: pastEdgeRows(measured.cutOffPastEdgeAfter) } : {}),
        stillInThisStateAfterwards: measured.stateStillReachedAfterwards ?? null,
        screenshot: state.files.textSpacingScreenshot ?? null,
      };
    }),
  };
};

/** How many small targets with room enough the dossier shows as examples next to their count. */
const ENOUGH_ROOM_EXAMPLES = 5;
const AFTER_SCROLLING = "genoeg ruimte na scrollen.";

/** How many small targets that something lies over the dossier names. */
const COVERED_ROWS = 20;

export const targetSize: Extractor = (run) => {
  type Target = PageData["targets"][number];
  // The spacing exception: a circle of 24 pixels centred on a small target may not touch another target,
  // nor the circle of another small target, at any scroll position where the target is in view (instruments/target.ts).
  const small = (all: Target[]) =>
    all
      .filter((target) => !target.covered && !target.inlineInText && (target.width < MINIMUM_TARGET || target.height < MINIMUM_TARGET))
      .map((target) => {
        const room = spacing(target, all);
        const other = room.tooCloseTo ? all.find((entry) => where(entry) === room.tooCloseTo!.where) : undefined;
        return { ...target, tooCloseTo: room.tooCloseTo ? `${room.tooCloseTo.tag} "${((other ? axName(other) : "") || room.tooCloseTo.text).slice(0, 30)}"` : null, clearsWhenScrolled: room.clearsWhenScrolled ?? null };
      });
  const show = (target: ReturnType<typeof small>[number]) => ({
    tag: target.tag,
    name: axName(target) || target.text.slice(0, 60),
    size: `${target.width}x${target.height}`,
    spacing: target.tooCloseTo ? `te dicht bij ${target.tooCloseTo}` : target.clearsWhenScrolled ? `${AFTER_SCROLLING} ${clearsWhenScrolledNl(target.clearsWhenScrolled)}` : "genoeg ruimte: de cirkel van 24 pixels raakt geen ander doel",
    region: target.region,
    where: where(target),
    box: target.box,
  });
  const rows = (select: (page: PageData) => Target[]) =>
    group(run, (page) => small(select(page)), (target) => `${target.tag}|${target.text.slice(0, 40)}|${target.width}x${target.height}|${target.region}|${target.tooCloseTo !== null}|${target.clearsWhenScrolled !== null}`).map((entry) => ({ ...show(entry.example), occurrences: entry.count, pages: pagesText(entry.pages, run.pages.length), firstPage: entry.pages[0] }));
  // Only a row that is too close asks for a judgement; a small target with room enough is counted, with a few examples.
  // A row with room only after scrolling keeps its sentence: without it, the picture of the page shows the fixed element over the target.
  const split = <Row extends { spacing: string; box: unknown }>(all: Row[]) => {
    const roomy = all.filter((row) => !row.spacing.startsWith("te dicht bij"));
    const afterScrolling = roomy.filter((row) => row.spacing.startsWith(AFTER_SCROLLING));
    return {
      smallerThanMinimum: all.filter((row) => row.spacing.startsWith("te dicht bij")),
      enoughRoom: { rows: roomy.length, examples: roomy.slice(0, ENOUGH_ROOM_EXAMPLES).map(({ spacing: _spacing, box: _box, ...rest }) => rest) },
      ...(afterScrolling.length > 0 ? { enoughRoomAfterScrolling: afterScrolling.slice(0, ENOUGH_ROOM_EXAMPLES).map(({ box: _box, ...rest }) => rest) } : {}),
    };
  };
  // Only there when something was covered: how many of the targets lay behind something else and were not judged, and which of them are small.
  const covered = (places: { page: string | null; targets: Target[] }[]) => {
    const all = places.flatMap(({ page, targets }) => targets.filter((target) => target.covered).map((target) => ({ page, target })));
    if (all.length === 0) return {};
    const rows = new Map<string, Record<string, unknown>>();
    for (const { page, target } of all) {
      if (target.inlineInText || (target.width >= MINIMUM_TARGET && target.height >= MINIMUM_TARGET)) continue;
      const at = where(target);
      if (!rows.has(at)) rows.set(at, { tag: target.tag, text: target.text.slice(0, 60), size: `${target.width}x${target.height}`, where: at, ...(page ? { firstPage: page } : {}) });
    }
    return { targetsCovered: { count: all.length, smallKinds: rows.size, small: [...rows.values()].slice(0, COVERED_ROWS) } };
  };
  const measuredSmallest = run.pages.filter((page) => page.smallest?.targets !== undefined);
  return {
    pagesExamined: run.pages.length,
    targetsExamined: run.pages.reduce((sum, page) => sum + page.targets.length, 0),
    ...covered(run.pages.map((page) => ({ page: page.label, targets: page.targets }))),
    method: `Afmeting van elk zichtbaar bedieningselement. Links in lopende tekst vallen onder de uitzondering en zijn niet meegeteld: een link telt als lopende tekst als hij zelf zichtbare tekst heeft en er in zijn blok, op dezelfde regel tot een regeleinde of een ander blok, een zichtbaar woord van minstens twee letters staat tussen de link en het eerstvolgende andere bedieningselement aan die kant. Cijfers, de huidige pagina (aria-current), tekst met aria-hidden, tekst van een element met een tabindex en tekst buiten het blok tellen niet. Een link die alleen in een lijstitem of alinea staat, zoals een paginanummer, is wel gemeten. Voor elk doel kleiner dan ${MINIMUM_TARGET} bij ${MINIMUM_TARGET} CSS-pixels is de uitzondering voor tussenruimte nagerekend: een cirkel van ${MINIMUM_TARGET} pixels om het midden mag geen ander doel raken en ook niet de cirkel van een ander klein doel (zie spacing). In \`smallerThanMinimum\` staan alleen de doelen die te dicht bij een ander doel liggen; de kleine doelen met genoeg ruimte staan geteld in \`enoughRoom\`, met hooguit ${ENOUGH_ROOM_EXAMPLES} voorbeelden. Een doel waar iets anders helemaal overheen ligt, zoals een link van de pagina achter een geopend menu, is in die toestand niet te bedienen en niet beoordeeld; \`targetsCovered\` telt ze en noemt de kleine (\`small\`). Een vast of meeschuivend element (\`position: fixed\` of \`sticky\`) staat bij elke scrollpositie op een andere plek van de pagina. Staat er op een pagina een doel in zo'n element, dan is elk klein doel opnieuw bekeken op tot 48 scrollposities waarop het helemaal in beeld staat, en alleen waar niets anders over het doel ligt. Raakt de cirkel op zo'n positie geen ander doel, dan staat het doel in \`enoughRoomAfterScrolling\`, met wat bovenaan de pagina te dicht lag en na hoeveel pixels scrollen niet meer. Een doel dat op elke bekeken positie te dicht ligt, staat in \`smallerThanMinimum\` met de buur die overal te dicht ligt, uit dezelfde laag als dat kan. Laat de pagina zich niet scrollen (html of body met overflow hidden), dan telt alleen de gemeten positie. Gemeten in het standaardvenster, op 320 pixels breed (\`at320\`) en in elke toestand uit het sitemodel (\`states\`), elk met de bedieningselementen die daar zichtbaar zijn.`,
    ...split(rows((page) => page.targets)),
    at320: measuredSmallest.length === 0 ? { examined: false, note: "Op 320 pixels breed zijn de afmetingen in deze run niet gemeten." } : { examined: true, pagesExamined: measuredSmallest.length, targetsExamined: measuredSmallest.reduce((sum, page) => sum + page.smallest!.targets.length, 0), ...covered(measuredSmallest.map((page) => ({ page: page.label, targets: page.smallest!.targets }))), ...split(rows((page) => page.smallest?.targets ?? [])) },
    states: reachedStates(run).map((state) => {
      const targets = run.stateEvidence?.[state.id]?.targets;
      return targets ? { state: state.id, examined: true, viewport: state.viewport ? `${state.viewport.width}x${state.viewport.height}` : null, targetsExamined: targets.length, ...covered([{ page: null, targets }]), ...split(small(targets).map(show)) } : { state: state.id, examined: false };
    }),
  };
};

/** The regions whose content comes back on every page: navigation, header and footer. */
const REPEATED_REGION = /^(nav|navigation|header|banner|footer|contentinfo)/;
export const isRepeatedRegion = (region: string | null | undefined): boolean => REPEATED_REGION.test(region ?? "");

const itemName = (element: Element): string => axName(element) || element.text.slice(0, 40);

/** Per repeated region the orders of its links and controls, each with the pages it stands on. */
export function regionOrders(run: Pick<RunData, "pages">): Map<string, OrderVariant[]> {
  const regions = new Map<string, Map<string, OrderVariant>>();
  for (const page of run.pages) {
    const byRegion = new Map<string, string[]>();
    for (const element of [...page.facts.links, ...page.facts.controls]) {
      if (!element.visible || !element.region || !isRepeatedRegion(element.region)) continue;
      byRegion.set(element.region, [...(byRegion.get(element.region) ?? []), itemName(element)]);
    }
    for (const [region, items] of byRegion) {
      const variants = regions.get(region) ?? new Map<string, OrderVariant>();
      regions.set(region, variants);
      const signature = JSON.stringify(items);
      const known = variants.get(signature);
      if (known) known.pages.push(page.label);
      else variants.set(signature, { items, pages: [page.label] });
    }
  }
  return new Map([...regions].map(([region, variants]) => [region, [...variants.values()]]));
}

const HELP = /contact|hulp|help|vraag|chat|veelgestelde|faq|bel ons|telefoon|klantenservice|mailto:|tel:/i;

export interface HelpLink {
  name: string;
  href: string | null;
  region: string | null;
  underHeading: string | null;
  pages: string[];
}

/** The visible links and controls that point at contact, chat, help or frequent questions, one per name, address and region (WCAG 3.2.6). */
export const helpLinksOf = (run: RunData): HelpLink[] =>
  group(
    run,
    (page) => [...page.facts.links, ...page.facts.controls].filter((element) => element.visible && HELP.test(`${axName(element)} ${element.text} ${(element as { href?: string | null }).href ?? ""}`)),
    (element) => `${itemName(element)}|${(element as { href?: string | null }).href ?? ""}|${element.region}`,
  ).map((entry) => ({ name: axName(entry.example) || entry.example.text.slice(0, 60), href: (entry.example as { href?: string | null }).href ?? null, region: entry.example.region, underHeading: (entry.example as { context?: string }).context ?? null, pages: entry.pages }));

/** Navigation and other repeated blocks, compared across pages. */
export const consistency: Extractor = (run) => {
  const regions = regionOrders(run);
  return {
    pagesExamined: run.pages.length,
    helpMechanisms: { note: "Links en knoppen die naar contact, chat, hulp of veelgestelde vragen wijzen, met het paginagebied en de kop waaronder ze staan.", rows: helpLinksOf(run).map((row) => ({ ...row, pages: pagesText(row.pages, run.pages.length) })) },
    method: "Per pagina is de volgorde van links en knoppen in elk navigatie-, kop- en voetgebied vastgelegd en tussen pagina's vergeleken, in het standaardvenster in de begintoestand. `sameOrderOnAllPages` is waar als de items die pagina's delen overal dezelfde onderlinge volgorde hebben; er mogen er dus bij komen of wegvallen. Onder `opened` staat dezelfde vergelijking voor wat een onderdeel toont als het open is, per paginatype.",
    opened: openedComponents(run),
    regions: [...regions.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([region, variants]) => ({
      region,
      identicalOnAllPages: variants.length === 1 && variants[0]!.pages.length === run.pages.length,
      sameOrderOnAllPages: variants.every((one, index) => variants.slice(index + 1).every((other) => sameRelativeOrder(one.items, other.items))),
      variants: variants.map(({ items, pages }) => ({ items, pages: pagesText(pages, run.pages.length) })),
    })),
  };
};

export const forms: Extractor = (run, criterion) => {
  const fields = (page: PageData) => formFields(page.facts);
  const choices = choiceRows(run);
  const choice = (control: FieldFact) => (choices.has(control) ? { choice: choices.get(control) } : {});
  // Not where the group stands: the same choice on more pages is one row.
  const choiceKey = (control: FieldFact) => JSON.stringify(choices.get(control) ?? null, (key, value) => (key === "where" ? undefined : value));
  return {
    pagesExamined: run.pages.length,
    formsInInventory: run.inventory.totals.forms ?? 0,
    note: "Velden in gesloten dialogen en zijpanelen zijn hier meegeteld als ze in de DOM staan, ook als ze niet zichtbaar zijn. Bij een keuzerondje staat `choice`: hoeveel keuzerondjes samen één keuze zijn (`options`) en de dichtstbijzijnde groep eromheen (`group`) met de rol en naam die hulpsoftware krijgt. Is `group` leeg, dan staat er geen `fieldset`, `group` of `radiogroup` om de hele keuze. Staat er `choices`, dan staan er zoveel keuzes in dezelfde groep en hoort de naam bij het geheel. Met `unknown` gaf de toegankelijkheidsboom de groep niet, zoals in een dichte dialoog, en is de naam onbekend.",
    fields: group(run, fields, (control) => [control.tag, control.type, axName(control), control.labelText, control.region, choiceKey(control)].join("|")).map((entry) => ({ tag: entry.example.tag, type: entry.example.type, role: entry.example.ax?.role, accessibleName: axName(entry.example) || null, label: entry.example.labelText || null, placeholder: entry.example.placeholder, required: entry.example.required, autocomplete: entry.example.autocomplete, visible: entry.example.visible, region: entry.example.region, ...choice(entry.example), pages: pagesText(entry.pages, run.pages.length), where: where(entry.example) })),
    inStates: fieldsInStates(run, criterion, choice),
  };
};

/** One field the sweep pasted into, as a row of the dossier. */
const pasteRow = (field: PasteField): Record<string, unknown> => ({
  field: field.where,
  kind: field.kind,
  type: field.type,
  accessibleName: field.name,
  autocomplete: field.autocomplete,
  onpaste: field.onpaste,
  ...(field.pasted ? { pasted: field.pasted } : {}),
  arrived: field.arrived,
  prevented: field.prevented ? `${field.prevented}-handler` : null,
  ...(field.reasonNl ? { reasonNl: field.reasonNl } : {}),
  ...(field.notTriedNl ? { notTriedNl: field.notTriedNl } : {}),
  ...(field.eventOnField === false ? { eventOnField: false } : {}),
  ...(field.restored === false || isNotMeasured(field.restored) ? { restored: field.restored } : {}),
  ...(field.notRead ? { notMeasured: field.notRead.reasonNl } : {}),
});

/**
 * Whether pasting works in every password field and field for a one-time code: on every page of the sample, behind the
 * login too, and in every opened state of the site model (3.3.8). A field on more pages with the same outcome is one row;
 * a field in more states too. A field of a state that the page it was opened on already has, with the same outcome, is
 * left out: the login form in the header is not repeated for every menu that was opened.
 */
export const paste: Extractor = (run) => {
  const measured = run.pages.filter((page) => page.paste);
  const states = reachedStates(run).filter((state) => run.stateEvidence?.[state.id]?.paste);
  if (measured.length === 0 && states.length === 0) return { examined: false, note: "In deze run is niet in wachtwoord- en codevelden geplakt: de veegronde is gedaan met een versie van loep van voor deze meting." };
  const key = (field: PasteField): string => canonicalJson(pasteRow(field));
  const fields = group(run, (page) => page.paste?.fields ?? [], key).map((entry) => ({ ...pasteRow(entry.example), pages: pagesText(entry.pages, run.pages.length) }));
  const inStates = new Map<string, { row: Record<string, unknown>; states: string[] }>();
  for (const state of states) {
    const onPage = run.pages.find((page) => page.item.url === state.url);
    const known = new Set((onPage?.paste?.fields ?? []).map(key));
    for (const field of run.stateEvidence![state.id]!.paste!.fields) {
      const id = key(field);
      if (known.has(id)) continue;
      const entry = inStates.get(id) ?? { row: pasteRow(field), states: [] };
      if (!entry.states.includes(state.id)) entry.states.push(state.id);
      inStates.set(id, entry);
    }
  }
  const probes = [...measured.map((page) => page.paste!), ...states.map((state) => run.stateEvidence![state.id]!.paste!)];
  const all = probes.flatMap((probe) => probe.fields);
  const heldBack = probes.reduce((sum, probe) => ({ requests: sum.requests + (probe.heldBack?.requests ?? 0), socketMessages: sum.socketMessages + (probe.heldBack?.socketMessages ?? 0), socketsRefused: sum.socketsRefused + (probe.heldBack?.socketsRefused ?? 0) }), { requests: 0, socketMessages: 0, socketsRefused: 0 });
  const notFound = [
    ...measured.filter((page) => page.paste!.notFoundNl).map((page) => ({ page: page.label, noteNl: page.paste!.notFoundNl! })),
    ...states.filter((state) => run.stateEvidence![state.id]!.paste!.notFoundNl).map((state) => ({ state: state.id, noteNl: run.stateEvidence![state.id]!.paste!.notFoundNl! })),
  ];
  return {
    examined: true,
    method:
      "Per wachtwoordveld is de vaste testwaarde `text` op het klembord gezet en met Ctrl+V (Cmd+V) geplakt, zoals een gebruiker plakt; per veld voor een eenmalige code (`autocomplete=\"one-time-code\"`, of een naam als verificatiecode, sms-code of eenmalige code, maar geen veld van een betaalkaart; een code van een kaartlezer van de bank telt wel) de cijfers van `number`, ingekort tot wat het veld toelaat. Daarna is het veld teruggelezen. Op elke pagina van de steekproef, ook achter de inlog, en in elke geopende toestand uit het sitemodel. `arrived` zegt of de waarde aankwam (ook als het veld alleen het begin of de cijfers hield en de focus hield), `prevented` welke handler van de pagina het plakken tegenhield, `onpaste` wat er in de code van het veld staat. Er is geen toets behalve plakken ingedrukt en niets aangeklikt. Vanaf het begin van het plakken tot de pagina gesloten was, hield loep elk verzoek van de pagina en van een venster dat ze opende tegen, ook naar een testomgeving, elk bericht over een socket en elke nieuwe socket (`heldBack`); een navigatie kreeg een leeg antwoord. De pagina is daarna gestopt zonder dat ze verlaten werd, zodat ook wat ze bij het verlaten verstuurt niet wegging. Daarna kreeg het veld zijn oude waarde terug, zonder gebeurtenis; `restored: false` betekent dat het die na even wachten niet meer had. De pagina is daarna gesloten, zodat ook een controle die de pagina uitstelde niets verstuurde. Een veld dat verborgen, uitgeschakeld, alleen-lezen of al vol was of geen focus kreeg, is niet geprobeerd (`notTriedNl`).",
    pagesExamined: measured.length,
    ...(measured.length < run.pages.length ? { pagesNotExamined: run.pages.filter((page) => !page.paste).map((page) => page.label) } : {}),
    statesExamined: states.length,
    fieldsTried: all.filter((field) => field.arrived !== null).length,
    pasteRefused: all.filter((field) => field.arrived === false).length,
    heldBack,
    ...(notFound.length > 0 ? { fieldsNotFound: notFound } : {}),
    fields,
    states: [...inStates.values()].map((entry) => ({ ...entry.row, states: entry.states })),
  };
};

export const tables: Extractor = (run, criterion) => ({
  pagesExamined: run.pages.length,
  tablesExamined: run.pages.reduce((sum, page) => sum + page.facts.tables.length, 0),
  tables: group(run, (page) => page.facts.tables, (table) => where(table)).map((entry) => ({ caption: entry.example.caption, headerCells: entry.example.headerCells, rows: entry.example.rows, ...(entry.example.columns !== undefined ? { columns: entry.example.columns } : {}), pages: pagesText(entry.pages, run.pages.length), where: where(entry.example) })),
  lists: run.inventory.totals.lists ?? 0,
  inStates: tablesInStates(run, criterion),
});

/** Files a reviewer can open to look at the page itself, one page per template. */
export const screenshots: Extractor = (run) => {
  const perType = pagePerType(run);
  const chosen = perType ? perType.map(({ page }) => page) : representativePages(run);
  return {
    note: perType
      ? "Volledige pagina op 1280 pixels breed, licht en donker, en op 360 pixels breed. Eén pagina per paginatype uit het sitemodel, elk paginatype zonder grens; `pageType` zegt welk. Van elke andere pagina staan dezelfde bestanden in haar map (`files` in de legenda)."
      : "Volledige pagina op 1280 pixels breed, licht en donker. Eén pagina per sjabloon, hooguit twaalf; van elke andere pagina staan dezelfde bestanden in haar map (`files` in de legenda).",
    ...(chosen.some((page) => darkScreenshot(run, page).darkSameAsLight) ? { darkNote: DARK_SAME_AS_LIGHT_NL } : {}),
    ...(run.pages.some((page) => page.facts.screenshotClippedAt) ? { clippedNote: "Een pagina met `screenshotClippedAt` is hoger dan een schermafbeelding mag zijn: haar afbeeldingen stoppen bij `limit` pixels, de pagina is `pageHeight` pixels hoog. Wat daaronder staat, zie je op geen afbeelding." } : {}),
    pages: (perType ?? chosen.map((page) => ({ page, type: null }))).map(({ page, type }) => ({ page: page.label, ...(type ? { pageType: type } : {}), url: page.item.url, light: `${page.dir}/screenshot-light.png`, ...darkScreenshot(run, page), ...(type ? { narrow: `${page.dir}/screenshot-narrow.png` } : {}), accessibilityTree: `${page.dir}/aria.yaml`, ...(page.facts.screenshotClippedAt ? { screenshotClippedAt: page.facts.screenshotClippedAt } : {}) })),
  };
};

/** One page of each page type of the site model, the representative where it is in the sample. Null in a run without a model. */
export function pagePerType(run: RunData): { page: PageData; type: string }[] | null {
  if (!run.siteModel || run.siteModel.pageTypes.length === 0) return null;
  const chosen: { page: PageData; type: string }[] = [];
  for (const type of run.siteModel.pageTypes) {
    const page = run.pages.find((entry) => entry.item.url === type.representative) ?? run.pages.find((entry) => type.pages.includes(entry.item.url));
    if (page && !chosen.some((entry) => entry.page === page)) chosen.push({ page, type: type.id });
  }
  return chosen;
}

export const viewport: Extractor = (run) => ({
  pagesExamined: run.pages.length,
  viewportMeta: group(run, (page) => [page.facts.viewportMeta ?? "(geen)"], (value) => value).map((entry) => ({ content: entry.example, pages: pagesText(entry.pages, run.pages.length) })),
});

const REPEATED_BLOCK = new Set(["banner", "navigation", "contentinfo"]);
const inside = (inner: { x: number; y: number; width: number; height: number }, outer: { x: number; y: number; width: number; height: number }): boolean =>
  inner.x >= outer.x - 1 && inner.y >= outer.y - 1 && inner.x + inner.width <= outer.x + outer.width + 1 && inner.y + inner.height <= outer.y + outer.height + 1;

/**
 * Whether headings and the main landmark really let a user skip the repeated blocks: the main
 * landmark must not hold those blocks itself, and no headings of the menu may come before the first h1.
 */
export function headingsAsBypass(page: PageData, run: RunData): Record<string, unknown> {
  const main = page.facts.landmarks.find((landmark) => landmark.ax?.role === "main") ?? null;
  // A header or footer inside main loses its landmark role in the tree, so the element name counts too.
  const repeated = page.facts.landmarks.filter((landmark) => landmark !== main && (REPEATED_BLOCK.has(landmark.ax?.role ?? "") || ["header", "footer", "nav"].includes(landmark.tag)));
  const within = main ? repeated.filter((landmark) => landmark.inMain ?? inside(landmark.box, main.box)) : [];
  const outline = page.facts.headings.filter((heading) => heading.visible && !heading.ax?.ignored);
  const firstH1 = outline.findIndex((heading) => heading.level === 1);
  const before = firstH1 < 0 ? outline : outline.slice(0, firstH1);
  // A heading that comes before the h1 on other pages too belongs to a repeated block, such as the menu.
  const elsewhere = new Set(
    run.pages
      .filter((other) => other !== page && other.item.kind !== "embedded")
      .flatMap((other) => {
        const visible = other.facts.headings.filter((heading) => heading.visible && !heading.ax?.ignored);
        const index = visible.findIndex((heading) => heading.level === 1);
        return (index < 0 ? visible : visible.slice(0, index)).map((heading) => norm(heading.text));
      }),
  );
  const repeatedBefore = before.filter((heading) => elsewhere.has(norm(heading.text)));
  return {
    mainContainsRepeatedBlocks: main ? within.length > 0 : null,
    repeatedBlocksInsideMain: within.map((landmark) => `${landmark.tag}${axName(landmark) ? ` "${axName(landmark)}"` : ""}`),
    headingsBeforeFirstH1: firstH1 < 0 ? null : before.length,
    repeatedHeadingsBeforeFirstH1: firstH1 < 0 ? null : repeatedBefore.length,
    examplesOfHeadingsBeforeFirstH1: before.slice(0, 4).map((heading) => `h${heading.level} ${heading.text.slice(0, 40)}`),
  };
}

const LANDMARK_BEFORE_CONTENT = new Set(["banner", "navigation"]);
const regionIs = (stop: { region: string | null }, ...names: string[]): boolean => names.includes((stop.region ?? "").split(":")[0]!);
/** What a stop is on every page of the site. The address is resolved and without its query: a menu can write it relative or add the page it is on. */
function sameBlockKey(stop: TabStop, page: PageData): string {
  const href = stop.href !== null && URL.canParse(stop.href, page.item.url) ? new URL(stop.href, page.item.url) : null;
  if (href) href.search = "";
  return [stop.tag, norm(axName(stop) || stop.text), href?.href ?? stop.href ?? ""].join("|");
}

/** The Tab stops of a page without the links at the start that jump within the page: a skip link is no block to skip. */
function stopsAfterSkipLinks(page: PageData): TabStop[] {
  const own = page.item.url.split("#")[0]!;
  // An address such as #/contact is a page of an application with its routes in the hash, not a jump.
  const jumpsWithin = (stop: TabStop): boolean => (/^#./.test(stop.href ?? "") || (stop.href ?? "").startsWith(`${own}#`)) && !/#!?\//.test(stop.href ?? "");
  const first = page.tabwalk.stops.findIndex((stop, index) => !(jumpsWithin(stop) || (index === 0 && page.skiplink?.isSkipLink)));
  return first < 0 ? [] : page.tabwalk.stops.slice(first);
}

/**
 * What comes before the content of a page and on other pages too: only such a block needs a way to
 * skip it (2.4.1). Counted are the repeated stops up to the last stop outside the footer that no other
 * page has. A first own stop is no safe start of the content: a language switch in the header has an
 * address per page, and a positive tabindex puts a field before the menu. So a repeated link inside
 * the content counts too: a page is only cleared when nothing repeated was found.
 */
export function repeatedBeforeContent(page: PageData, run: RunData): Record<string, unknown> {
  const others = run.pages.filter((other) => other !== page && other.item.kind !== "embedded");
  if (page.item.kind === "embedded" || others.length === 0) return { examined: false, reasonNl: page.item.kind === "embedded" ? "een ingesloten venster" : "geen andere pagina om mee te vergelijken" };
  const elsewhere = new Set(others.flatMap((other) => stopsAfterSkipLinks(other).map((stop) => sameBlockKey(stop, other))));
  const stops = stopsAfterSkipLinks(page);
  const isRepeated = (stop: TabStop): boolean => elsewhere.has(sameBlockKey(stop, page));
  const inFooter = (stop: TabStop): boolean => regionIs(stop, "footer", "contentinfo");
  const lastOwn = stops.findLastIndex((stop) => !isRepeated(stop) && !inFooter(stop));
  const repeated = stops.slice(0, lastOwn < 0 ? stops.length : lastOwn).filter((stop) => isRepeated(stop) && !inFooter(stop));
  if (lastOwn < 0 && repeated.length === 0 && page.tabwalk.outcome !== "completed") return { examined: false, reasonNl: "de loop met Tab is niet afgemaakt en kwam niet bij de inhoud" };
  const landmarksOf = (of: PageData): string[] => of.facts.landmarks.filter((landmark) => LANDMARK_BEFORE_CONTENT.has(landmark.ax?.role ?? "")).map((landmark) => `${landmark.ax!.role}${axName(landmark) ? ` "${axName(landmark)}"` : ""}`);
  const landmarksElsewhere = new Set(others.flatMap(landmarksOf));
  return {
    examined: true,
    tabStops: repeated.length,
    examples: repeated.slice(0, 5).map((stop) => `${stop.tag} "${(axName(stop) || stop.text).slice(0, 40)}"`),
    landmarks: [...new Set(landmarksOf(page).filter((landmark) => landmarksElsewhere.has(landmark)))],
  };
}

/** Where a skip link points, in one line: the element and whether it is rendered, so whether it can take focus. */
function skipElement(element: SkipLinkAim["target"], href: string | null): string | null {
  if (element === null) return href === null ? null : `href "${href}" noemt geen plek op deze pagina`;
  if ("missing" in element) return `geen element met id "${element.missing}"`;
  return `${element.tag}${element.id ? `#${element.id}` : ""}, ${element.rendered ? "weergegeven" : "niet weergegeven: kan geen focus krijgen"}${element.tabindex !== null ? `, tabindex ${element.tabindex}` : ""}`;
}

/** Does the skip link exist, and does activating it move focus past the repeated blocks? */
export const bypass: Extractor = (run) => ({
  pagesExamined: run.pages.length,
  method: "Eerste Tab-stop bepaald, het doel van de skiplink gelezen (het element dat de href noemt en het element dat in de code op de skiplink volgt, elk met of het wordt weergegeven), met Enter geactiveerd, daarna opnieuw op Tab gedrukt en vastgelegd waar de focus landt. otherLeadingAnchors: de andere links naar een plek op de pagina waarmee de pagina begint, met het element dat de href noemt; die zijn niet geactiveerd. repeatedBeforeContent: welke Tab-stops vóór de laatste eigen link of knop van de pagina ook op een andere pagina van de steekproef staan (zelfde element, naam en adres zonder zoekdeel), en welke oriëntatiepunten banner en navigation de pagina met een andere deelt.",
  pages: run.pages.map((page) => {
    const probe = page.skiplink;
    // The first Tab stop has its own fields once it was activated.
    const others = (probe.leadingAnchors ?? []).slice(probe.isSkipLink ? 1 : 0);
    return {
      page: page.label,
      firstTabStop: probe.firstTabStop ? `${probe.firstTabStop.tag} "${probe.firstTabStop.text.slice(0, 40)}"` : null,
      isSkipLink: probe.isSkipLink,
      scrolledBy: probe.after && probe.before ? probe.after.scrollY - probe.before.scrollY : null,
      hashAfter: probe.after?.hash ?? null,
      ...(probe.aim ? { target: skipElement(probe.aim.target, probe.aim.href), followingElement: skipElement(probe.aim.following, null) } : {}),
      ...(others.length > 0 ? { otherLeadingAnchors: others.map((link) => ({ link: link.text, target: link.aim ? skipElement(link.aim.target, link.aim.href) : null })) } : {}),
      focusAfterActivation: probe.focusAfterActivation ? `${probe.focusAfterActivation.tag} [${probe.focusAfterActivation.region ?? "-"}]` : null,
      nextTabStopRegion: probe.nextTabStop?.region ?? null,
      nextTabStop: probe.nextTabStop ? `${probe.nextTabStop.tag} "${probe.nextTabStop.text.slice(0, 40)}"` : null,
      hasMainLandmark: page.facts.landmarks.some((landmark) => landmark.ax?.role === "main"),
      h1Count: page.facts.headings.filter((heading) => heading.level === 1 && heading.visible).length,
      ...headingsAsBypass(page, run),
      repeatedBeforeContent: repeatedBeforeContent(page, run),
    };
  }),
});

export const motion: Extractor = (run) => ({
  pagesExamined: run.pages.length,
  method: "Elke pagina is geladen met bewegingsvoorkeur 'geen voorkeur', 1,5 seconde gewacht, daarna zijn lopende animaties, bewegende afbeeldingen, automatisch afspelende media en timers geteld.",
  pagesWithMotion: run.pages.filter((page) => page.motion.runningAnimations + page.motion.gifImages + page.motion.autoplayMedia + page.motion.marqueeBlink > 0).map((page) => ({ page: page.label, ...page.motion, longOrInfinite: page.motion.longOrInfinite.map((animation) => ({ name: animation.name, iterations: animation.iterations, durationMs: animation.durationMs, where: animation.target ? where(animation.target) : null })) })),
  totals: {
    runningAnimations: run.pages.reduce((sum, page) => sum + page.motion.runningAnimations, 0),
    gifImages: run.pages.reduce((sum, page) => sum + page.motion.gifImages, 0),
    autoplayMedia: run.pages.reduce((sum, page) => sum + page.motion.autoplayMedia, 0),
    marqueeBlink: run.pages.reduce((sum, page) => sum + page.motion.marqueeBlink, 0),
  },
  media: mediaTable(run),
});

/** One audio or video element as a judge needs it: what the code says, what the file is, whether it played, and what stops it. */
function mediaRow(element: MediaElement): Record<string, unknown> {
  return {
    element: `${element.tag}${element.frame ? ` in venster ${element.frame}` : ""}`,
    where: where(element),
    src: element.src,
    visible: element.visible,
    autoplay: element.attributes.autoplay,
    loop: element.loop,
    controlsAttribute: element.attributes.controls,
    muted: element.muted,
    volume: element.volume,
    durationSeconds: element.durationSeconds,
    audioTrack: element.audioTrack,
    playingAfterLoad: element.playingAfterLoad,
    playingAfterSeconds: element.playingAfterSeconds,
    timeAdvances: element.timeAdvances,
    secondsBetweenReadings: element.secondsBetweenReadings,
    textTracks: element.textTracks,
    ownControlsShown: element.ownControls,
    pageControls: element.pageControls.map((control) => ({ control: `${control.tag} "${control.text}"`, why: control.relation, effect: control.effect ?? "niet geprobeerd", where: where(control) })),
    canBePausedOrMuted: element.canBePausedOrMuted,
    ...(element.whilePlaying ? { whilePlaying: { played: element.whilePlaying.played, captionControls: element.whilePlaying.captionControls.map((control) => ({ control: control.text, shownBefore: control.shownBefore, used: control.used, where: where(control) })), captions: element.whilePlaying.tracks.map((track) => ({ kind: track.kind, language: track.language, src: track.src, cues: track.cues?.length ?? null })), src: element.whilePlaying.src, ...(element.whilePlaying.reasonNl ? { reasonNl: element.whilePlaying.reasonNl } : {}) } } : {}),
    ...(element.error ? { error: element.error } : {}),
  };
}

function mediaTable(run: RunData): Record<string, unknown> {
  const of = (page: PageData): MediaReport | undefined => page.media ?? page.facts.media;
  if (!run.pages.some((page) => of(page) !== undefined)) return { examined: false, note: "In deze run zijn audio en video niet per element gemeten." };
  const states = Object.entries(run.stateEvidence ?? {}).filter(([, evidence]) => (evidence.media?.elements.length ?? 0) > 0);
  return {
    examined: true,
    method: "Elk audio- en video-element op elke pagina, ook in ingesloten vensters: gelezen na het laden en nog eens na drie seconden. Vastgelegd: wat de code zegt (autoplay, loop, controls, muted), wat het bestand is (duur, geluidsspoor, ondertitel- en andere tekstsporen) en of het in de testbrowser speelde. Knoppen op de pagina die het geluid kunnen stoppen (op naam, via aria-controls, of in hetzelfde blok) zijn op een aparte pagina aangeklikt; effect zegt wat dat met het element deed. Een browser kan vanzelf afspelen tegenhouden: een oordeel over vanzelf starten steunt op de code en het bestand, niet alleen op playingAfterLoad. Of een geluidsspoor stil is, is niet gemeten.",
    elementsFound: run.pages.reduce((sum, page) => sum + (of(page)?.elements.length ?? 0), 0),
    perPage: run.pages.filter((page) => (of(page)?.elements.length ?? 0) > 0).map((page) => ({ page: page.label, controlsTried: page.media !== undefined, elements: of(page)!.elements.map(mediaRow) })),
    perState: states.map(([state, evidence]) => ({ state, controlsTried: false, elements: evidence.media!.elements.map(mediaRow) })),
    framesNotInspected: run.pages.flatMap((page) => (of(page)?.framesNotInspected ?? []).map((frame) => ({ page: page.label, ...frame }))),
  };
}

/** Timers in each state of the model: what the steps of its recipe started on top of what the page starts when it loads. */
function timersAfterAction(run: RunData): Record<string, unknown> {
  const states = reachedStates(run).filter((state) => run.stateEvidence?.[state.id]?.facts?.timers !== undefined);
  if (states.length === 0) return { examined: false, note: "Timers die pas na een handeling starten, zijn in deze run niet geteld: er zijn geen toestanden uit een sitemodel vastgelegd, of de run is van voor deze telling." };
  const more = (inState: number[], atLoad: number[]): number[] => lostFrom(inState.map(String), atLoad.map(String)).map(Number);
  const rows = states.map((state) => {
    const timers = run.stateEvidence![state.id]!.facts!.timers;
    const page = run.pages.find((entry) => entry.item.url === state.url) ?? run.pages.find((entry) => entry.item.url === run.recipes?.[state.recipe ?? ""]?.start?.url);
    const atLoad = page?.facts.timers ?? { intervals: [], longTimeouts: [] };
    return { state: state.id, kind: state.kind, comparedWithPage: page?.label ?? null, intervalsStartedAfterAction: more(timers.intervals, atLoad.intervals), longTimeoutsStartedAfterAction: more(timers.longTimeouts, atLoad.longTimeouts) };
  });
  return {
    examined: true,
    method: "In elke toestand uit het sitemodel (elk onderdeel zoals het recept het opent, elk proces zoals het recept het doorloopt, ook na een nagebootste inlog of het invullen van een formulier) zijn de aanroepen van setInterval en van setTimeout met 20 seconden of meer geteld vanaf het laden van de pagina tot na de laatste stap van het recept. Daarvan is afgetrokken wat dezelfde pagina bij het laden al start (`comparedWithPage`; staat daar niets, dan is er geen pagina om mee te vergelijken en staat alles er). Wat overblijft is door een handeling gestart. Een timer onder de 20 seconden die zichzelf niet herhaalt, is niet geteld. De timers die pas na het versturen van een ingevuld formulier starten, staan in `limits.afterSubmit`.",
    statesExamined: rows.length,
    statesWithTimersAfterAction: rows.filter((row) => row.intervalsStartedAfterAction.length + row.longTimeoutsStartedAfterAction.length > 0),
    statesWithoutTimersAfterAction: rows.filter((row) => row.intervalsStartedAfterAction.length + row.longTimeoutsStartedAfterAction.length === 0).map((row) => row.state),
  };
}

/**
 * Everything that can be a time limit, per page and per state, with a conclusion: what was found, or
 * that nothing was and what that rests on. The rule for a timer is `TIMER_RULE_NL`.
 */
function timeLimitsFound(run: RunData): Record<string, unknown> {
  const places: { where: string; probe: TimeLimitProbe }[] = [
    ...run.pages.filter((page) => page.timeLimits).map((page) => ({ where: page.label, probe: page.timeLimits! })),
    ...reachedStates(run).filter((state) => run.stateEvidence?.[state.id]?.timeLimits).map((state) => ({ where: state.id, probe: run.stateEvidence![state.id]!.timeLimits! })),
  ];
  const statesMeasured = places.length - run.pages.filter((page) => page.timeLimits).length;
  // After sending a form only what sending started is new: the timers of the page itself are already counted with the state.
  const sent = reachedStates(run).flatMap((state) => {
    const after = run.stateEvidence?.[state.id]?.timeLimitsAfterSubmit;
    return after?.submitted && after.probe ? [{ where: `${state.id} na versturen`, probe: { ...after.probe, timers: after.startedAfterSubmit } }] : [];
  });
  places.push(...sent);
  const pagesMeasured = run.pages.filter((page) => page.timeLimits).length;
  if (pagesMeasured === 0) return { examined: false, note: "In deze run zijn de timers niet gevolgd en niet nagebootst, en zijn cookies en opslag niet vastgelegd: de run is van voor deze meting." };
  // Timers that look alike on more pages are one row, with every page or state they ran on.
  const rows = new Map<string, Record<string, unknown> & { where: string[]; limit: string }>();
  for (const { where, probe } of places) {
    for (const timer of probe.timers) {
      const judged = judgeTimer(timer);
      const key = canonicalJson([timer.kind, timer.delayMs, judged.effectsNl, judged.limit, timer.forced, timer.fired > 0, timer.cleared]);
      const row: Record<string, unknown> & { where: string[]; limit: string } = rows.get(key) ?? { where: [], ...timerNl(timer) };
      if (!row.where.includes(where)) row.where.push(where);
      rows.set(key, row);
    }
  }
  const timers = [...rows.values()];
  const metaRefresh = places.flatMap(({ where, probe }) =>
    probe.metaRefresh.map((entry) => ({ where, content: entry.content, seconds: entry.seconds, url: entry.url, limit: entry.seconds !== null && entry.seconds > 0 && entry.seconds <= 72_000 ? "tijdslimiet: ververst of stuurt door na een wachttijd" : "geen tijdslimiet: doorsturen zonder wachttijd of na meer dan 20 uur" })),
  );
  const setByNl = { login: "de inlog van de run", notice: "het sluiten van een melding vóór het meten", page: "de pagina zelf" } as const;
  const cookies = new Map<string, { name: string; domain: string; expires: string; firstParty: boolean; sessionLike: boolean; setBy: string }>();
  for (const { probe } of places) for (const cookie of probe.cookies) cookies.set(`${cookie.domain} ${cookie.name}`, { name: cookie.name, domain: cookie.domain, expires: cookie.expires ?? "einde van de browsersessie", firstParty: cookie.firstParty, sessionLike: cookie.sessionLike, setBy: setByNl[cookie.setBy] });
  const ownCookies = [...cookies.values()].filter((cookie) => cookie.firstParty);
  const storage = places
    .map(({ where, probe }) => ({ where, sessionStorage: probe.storage.now.sessionStorage ?? [], localStorage: probe.storage.now.localStorage ?? [], writesByPage: probe.storage.writes }))
    .filter((entry) => entry.sessionStorage.length + entry.localStorage.length + entry.writesByPage > 0);
  const sessionCookies = ownCookies.filter((cookie) => cookie.sessionLike && cookie.setBy !== setByNl.login);
  const storedSession = storage.filter((entry) => [...entry.sessionStorage, ...entry.localStorage].some((name) => /token|session|sessie|auth|jwt|login/i.test(name)));
  const serverSession = [
    ...(run.login ? ["de run is ingelogd: de server houdt een sessie bij"] : []),
    ...sessionCookies.map((cookie) => `de site zet het cookie ${cookie.name}, dat een sessie kan dragen`),
    ...storedSession.map((entry) => `${entry.where} bewaart in de browser iets wat op een sessie lijkt (${[...entry.sessionStorage, ...entry.localStorage].join(", ")})`),
  ];
  const limitTimers = timers.filter((row) => row.limit !== "geen tijdslimiet");
  const limitRefresh = metaRefresh.filter((row) => row.limit.startsWith("tijdslimiet"));
  const found = limitTimers.length + limitRefresh.length + serverSession.length > 0;
  const shortTimeouts = places.reduce((sum, place) => sum + place.probe.shortTimeouts, 0);
  return {
    examined: true,
    complete: pagesMeasured === run.pages.length,
    method: `Op elke pagina en in elke toestand uit het sitemodel is elke timer van een seconde of langer gevolgd vanaf het laden: wanneer hij afging en wat er daarna veranderde. Timers die aan het eind van de meting nog niet waren afgegaan, heeft loep zelf laten afgaan, de kortste eerst, met lege tekstvelden eerst ingevuld zodat leegmaken te zien is; een navigatie daarbij is tegengehouden en vastgelegd. Ook vastgelegd: elke meta refresh met zijn wachttijd, de cookies van de browser zonder hun waarde, met vervaltijd en herkomst, en wat de pagina in sessionStorage en localStorage bewaart. ${TIMER_RULE_NL} Een formulier dat een recept invulde zonder het te versturen, is daarna verstuurd zoals een bezoeker dat doet, en de timers die dat startte zijn op dezelfde manier gevolgd (\`afterSubmit\`); in \`where\` staat zo'n meting als "<toestand> na versturen". Verstuurd is alleen wat op de pagina blijft of met GET vraagt; een formulier dat met POST naar een andere pagina gaat alleen op een testomgeving waar de run mag versturen. Elk ander verzoek dat iets kan wijzigen, is tegengehouden en geteld, behalve een verzoek met GET, zoals een gewone link. Niet gezien: een sessie die de server bijhoudt zonder cookie (in het adres of in een verborgen veld), en wat de server pas doet als een tegengehouden verzoek hem wel had bereikt.`,
    pagesExamined: pagesMeasured,
    statesExamined: statesMeasured,
    afterSubmit: afterSubmitRows(run),
    found,
    conclusionNl: found
      ? `Mogelijke tijdslimieten: ${[limitRefresh.length > 0 ? `${limitRefresh.length} meta refresh met wachttijd` : null, limitTimers.length > 0 ? `${limitTimers.length} ${limitTimers.length === 1 ? "timer" : "timers"} die iets afbreekt, wegneemt of na lange tijd toont, of waarvan niet bekend is wat hij doet` : null, serverSession.length > 0 ? "een sessie die de server kan laten verlopen" : null].filter(Boolean).join(", ")}.`
      : "Geen tijdslimiet gevonden.",
    basisNl: found
      ? []
      : [
          `${pagesMeasured} van de ${run.pages.length} pagina's en ${statesMeasured} toestanden gemeten${sent.length > 0 ? `, en ${sent.length} ${sent.length === 1 ? "formulier" : "formulieren"} na het versturen` : ""}.`,
          `${timers.length === 0 ? "Geen timer van een seconde of langer." : `${timers.length} ${timers.length === 1 ? "soort timer" : "soorten timers"}, geen daarvan een tijdslimiet volgens de regel.`} Kortere eenmalige timers: ${shortTimeouts}; die laten de gebruiker geen tijd om iets te doen.`,
          metaRefresh.length === 0 ? "Geen meta refresh." : "Elke meta refresh stuurt door zonder wachttijd of wacht meer dan 20 uur.",
          ownCookies.length === 0 ? "De site zet geen eigen cookies." : `De eigen cookies (${ownCookies.map((cookie) => cookie.name).join(", ")}) dragen geen sessie.`,
          storage.length === 0 ? "De pagina's bewaren niets in sessionStorage of localStorage." : "Wat de pagina's in de browser bewaren, lijkt niet op een sessie.",
          "Er is niet ingelogd.",
        ],
    metaRefresh,
    timers,
    cookies: { ownSite: ownCookies, otherSites: cookies.size - ownCookies.length },
    storage,
    serverSession,
  };
}

/** How many attempts with a field that only changed look the dossier lists; `count` says how many there are. */
const LOOK_ROWS = 25;

/** Every attempt with a field that only changed look when its form was submitted, with where: the page, the state and the attempt. At most 25, with the count of all. */
function fieldsOnlyChangedLook(forms: FormErrorState[]): { count: number; rows: Record<string, unknown>[]; notMeasured?: Record<string, unknown>[] } {
  const at = (form: FormErrorState, input: string): Record<string, unknown> => ({ page: form.page, ...(form.state ? { state: form.state } : {}), form: form.form, input });
  const rows = forms.flatMap((form) =>
    form.attempts
      .filter((attempt) => measuredOr(attempt.styleChangedOnly ?? [], []).length > 0)
      .map((attempt) => ({ ...at(form, attempt.input), fields: attempt.styleChangedOnly, screenshot: attempt.screenshot })),
  );
  const notRead = forms.flatMap((form) => form.attempts.flatMap((attempt) => (isNotMeasured(attempt.styleChangedOnly) ? [{ ...at(form, attempt.input), reasonNl: attempt.styleChangedOnly.reasonNl }] : [])));
  return { count: rows.length, rows: rows.slice(0, LOOK_ROWS), ...(notRead.length > 0 ? { notMeasured: notRead } : {}) };
}

/**
 * What a probe did in the states of the site model, with only the rows that say something: the states
 * it could not reach and those where it found something. A component or process of the model without a
 * row was not examined either. Absent rows (an older run) say it was not done.
 */
function inStatesSummary<R extends { state: string; examined: boolean }>(run: RunData, rows: R[] | undefined, found: (row: R) => boolean): Record<string, unknown> {
  if (rows === undefined) return { examined: false, note: "Niet gedaan in de toestanden van het sitemodel: de run is van voor deze meting, of heeft geen sitemodel." };
  const withRow = new Set(rows.map((row) => row.state));
  // A blocker has a state per size and scheme, of which only the first is probed: those are not listed as missing.
  const withoutRow = (run.siteStates?.states ?? []).filter((state) => state.kind !== "blocker" && !withRow.has(state.id)).map((state) => ({ state: state.id, examined: false, reasonNl: "geen rij van de proef voor deze toestand" }));
  return { examined: true, states: rows.length + withoutRow.length, reached: rows.filter((row) => row.examined).length, notReached: [...rows.filter((row) => !row.examined), ...withoutRow], withFindings: rows.filter((row) => row.examined && found(row)) };
}

/** Per state whose recipe fills in a form: whether it was sent, what that did, and the timers sending started. */
function afterSubmitRows(run: RunData): Record<string, unknown>[] {
  return reachedStates(run).flatMap((state): Record<string, unknown>[] => {
    const after = run.stateEvidence?.[state.id]?.timeLimitsAfterSubmit;
    if (!after) return [];
    if (!after.submitted) return [{ state: state.id, form: after.form, method: after.method, sent: false, notSentNl: after.notSubmittedNl }];
    return [
      {
        state: state.id,
        form: after.form,
        submitControl: after.submitControl,
        method: after.method,
        sent: true,
        navigated: after.navigated ? `naar ${after.urlAfter}` : "nee, op dezelfde pagina gebleven",
        writes: after.writesRefused > 0 ? `${after.writesRefused} verzoek(en) die iets kunnen wijzigen tegengehouden: wat daarna komt, heeft de server niet gezien` : after.writesSent > 0 ? `${after.writesSent} verzoek(en) verstuurd naar de testomgeving` : "geen verzoek dat iets kan wijzigen",
        timersStarted: after.startedAfterSubmit.map((timer) => {
          const { kind, delayMs, whatHappenedNl, limit, whyNl } = timerNl(timer);
          return { kind, delayMs, whatHappenedNl, limit, whyNl };
        }),
      },
    ];
  });
}

/** The watch on the session, in a run with a login. */
function sessionWatchFound(run: RunData): Record<string, unknown> {
  const watch = run.sessionWatch ?? null;
  const final = watch !== null && (watch.status === "expired" || watch.status === "stopped");
  return {
    ...watchNl(watch),
    ...(final ? { checks: watch.checks.length, longestQuietAliveMinutes: watch.longestQuietAliveMinutes, expired: watch.expired, warning: watch.warning, ...(watch.looksFailed ? { looksFailed: watch.looksFailed } : {}), screenshotBeforeExpiry: watch.beforeExpiry } : {}),
    ...(watch?.mainSessionExpiredAt ? { mainSessionExpiredAt: watch.mainSessionExpiredAt, mainSessionNl: "Ook de sessie van de meting zelf verliep tijdens de proef: een stap die toen mislukte, mislukte daardoor." } : {}),
  };
}

export const timing: Extractor = (run) => ({
  pagesExamined: run.pages.length,
  limits: timeLimitsFound(run),
  ...(run.login ? { session: sessionWatchFound(run) } : {}),
  method: "Alle aanroepen van setInterval en van setTimeout met 20 seconden of meer zijn geteld vanaf het laden van de pagina, plus meta refresh en inlogvelden.",
  intervals: group(run, (page) => page.facts.timers.intervals.map(String), (delay) => delay).map((entry) => ({ delayMs: Number(entry.example), pages: pagesText(entry.pages, run.pages.length) })),
  longTimeouts: group(run, (page) => page.facts.timers.longTimeouts.map(String), (delay) => delay).map((entry) => ({ delayMs: Number(entry.example), pages: pagesText(entry.pages, run.pages.length) })),
  metaRefresh: run.inventory.totals.metaRefresh ?? 0,
  passwordFields: run.inventory.totals.passwordFields ?? 0,
  afterAction: timersAfterAction(run),
});

const GESTURE_EVENTS = ["touchstart", "touchmove", "touchend", "pointerdown", "pointermove", "pointerup", "mousedown", "mouseup", "dragstart", "drag", "dragover", "drop", "wheel", "devicemotion", "deviceorientation", "gesturestart"];
const KEY_EVENTS = ["keydown", "keyup", "keypress"];

/**
 * The test browser registers listeners of its own on window and document; those are measured
 * on an empty page and left out. Without that measurement, known browser listeners on window are skipped.
 */
function browserOwn(run: RunData): (event: string, target: string, count: number) => boolean {
  const own = run.states?.browserListeners;
  return (event, target, count) => (own ? (own[event]?.[target] ?? 0) >= count : target === "window" && ["mousedown", "mouseup", "pointerdown", "pointerup", "keydown", "keyup", "keypress", "mousemove", "touchstart", "touchend"].includes(event));
}

const MOTION_EVENTS = ["devicemotion", "deviceorientation"];

/**
 * The same listeners inside the frames of each page, counted on the spot. A criterion about
 * gestures or motion can only be "not applicable" when every frame was counted too; a frame
 * that could not be read is named, so it is known what stays open.
 */
function frameListenerTable(run: RunData): Record<string, unknown> {
  const fromBrowser = browserOwn(run);
  const counted = run.pages.some((page) => page.facts.frameListeners !== undefined);
  if (!counted) return { examined: false, note: "In deze run zijn de luisteraars in ingesloten vensters niet geteld." };
  const events = (frame: NonNullable<PageData["facts"]["frameListeners"]>[number], names: string[]): string[] =>
    names.flatMap((event) => Object.entries(frame.listeners[event] ?? {}).filter(([target, count]) => !fromBrowser(event, target, count)).map(([target]) => `${event} op ${target}`));
  const frames = run.pages.flatMap((page) => (page.facts.frameListeners ?? []).map((frame) => ({ page: page.label, frame })));
  const notInspected = run.pages.flatMap((page) => (page.facts.framesNotInspected ?? []).map((frame) => ({ page: page.label, address: frame.address, title: frame.title, reason: frame.reasonNl })));
  return {
    examined: true,
    method: "Op elke pagina zijn de luisteraars ook geteld in elk ingesloten venster dat erop staat, ook in vensters van een andere partij. Er is alleen meegelezen: geen venster is los geopend of bediend. Een venster dat niet uit te lezen was, staat met zijn adres onder notInspected.",
    framesCounted: frames.length,
    framesWithMotionListeners: frames.map(({ page, frame }) => ({ page, address: frame.address, title: frame.title, listeners: events(frame, MOTION_EVENTS) })).filter((entry) => entry.listeners.length > 0),
    framesWithGestureListeners: frames.map(({ page, frame }) => ({ page, address: frame.address, title: frame.title, listeners: events(frame, GESTURE_EVENTS.filter((event) => !MOTION_EVENTS.includes(event))) })).filter((entry) => entry.listeners.length > 0),
    framesWithoutListeners: group(run, (page) => (page.facts.frameListeners ?? []).filter((frame) => events(frame, GESTURE_EVENTS).length === 0).map((frame) => frame.address), (address) => address).map((entry) => ({ address: entry.example, pages: pagesText(entry.pages, run.pages.length) })),
    notInspected,
    everyFrameCounted: notInspected.length === 0,
  };
}

function listenerTable(run: RunData, events: string[]): { event: string; target: string; pages: string }[] {
  const fromBrowser = browserOwn(run);
  const rows = group(
    run,
    (page) => events.flatMap((event) => Object.entries(page.facts.listeners[event] ?? {}).filter(([target, count]) => !fromBrowser(event, target, count)).map(([target]) => `${event}|${target}`)),
    (value) => value,
  );
  return rows.map((entry) => ({ event: entry.example.split("|")[0]!, target: entry.example.split("|")[1]!, pages: pagesText(entry.pages, run.pages.length) }));
}

/** The presses of which it is not known what they did, or what releasing elsewhere did: no reaction and no action. */
function notMeasuredPresses(presses: NonNullable<NonNullable<RunData["states"]>["downEvents"]>): { notMeasured?: Record<string, unknown>[] } {
  const rows = presses.flatMap((entry) => {
    const mark = isNotMeasured(entry.changeOnDown) ? entry.changeOnDown : entry.changeAfterReleaseElsewhere;
    return isNotMeasured(mark) ? [{ page: entry.page, ...(entry.state ? { state: entry.state } : {}), ...(entry.viewport ? { viewport: entry.viewport } : {}), control: entry.control, reasonNl: mark.reasonNl }] : [];
  });
  return rows.length > 0 ? { notMeasured: rows } : {};
}

/** Which pointer, drag and motion events the page listens for: where gesture criteria can apply at all. */
export const pointer: Extractor = (run, criterion) => ({
  pagesExamined: run.pages.length,
  method: "Elke registratie van een event listener is geteld vanaf het laden van de pagina, per soort event en per soort element.",
  gestureListeners: listenerTable(run, GESTURE_EVENTS),
  browserListenersSubtracted: run.states?.browserListeners !== undefined,
  moveListeners: listenerTable(run, ["touchmove", "pointermove", "mousemove", "drag", "dragstart", "dragover", "gesturestart", "gesturechange"]),
  motionListeners: listenerTable(run, MOTION_EVENTS),
  frames: frameListenerTable(run),
  inStates: pointerInStates(run, criterion),
  draggableElements: run.inventory.totals.draggable ?? 0,
  downEventProbe: run.states?.downEvents
    ? {
        examined: true,
        method: "Op elk soort bedieningselement dat een listener voor het indrukken van de aanwijzer kan bereiken, is de muis ingedrukt, weggeschoven en elders losgelaten. Een element telt mee als het zelf, een element eromheen of zijn label luistert (`via: own`); welke elementen luisteren, is per element bijgehouden vanaf het laden van de pagina, dus één link met een listener maakt niet elke link een kandidaat. Luistert alleen het document of het venster, dan telt elk bedieningselement mee (`via: delegated`). De proef is gedaan op elke pagina in het standaardvenster, op één pagina per paginatype in een venster van 360 pixels breed (`coverage.narrowPages`) en in elke toestand uit het sitemodel (`coverage.states`), daar telkens voor de soorten die nieuw waren; `state` en `viewport` bij een uitkomst zeggen waar. Eén proef per soort. Elementen zijn één soort als ze er gelijk uitzien en zich vooraf gezien gelijk gedragen: dezelfde rol, of ze een toestand hebben, hetzelfde paginagebied en onderdeel, dezelfde grootte binnen een marge, hetzelfde uiterlijk in rust en bij aanwijzen en focus, en dezelfde code van de listeners voor het indrukken op het element, eromheen en op zijn label. Tekst, klassen en attributen tellen niet mee: zeventig aankruisvakjes van één lijst zijn één soort, wat het bijschrift ook is, en zo ook de links van één lijst met dezelfde code. `effectOnDown` zegt wat voor effect het indrukken had; `toestand` is een aangevinkte, ingedrukte of uitgeklapte toestand die wisselde. `coverage` zegt hoeveel soorten er zijn gevonden, hoeveel zijn onderzocht en welke niet. Na het indrukken (voor het loslaten) en na het loslaten elders is vergeleken wat er veranderde: tekst die verscheen of verdween, statusmeldingen, toestanden (aangevinkt, uitgeklapt, ingedrukt, waarde), dialogen, scrollpositie en adres. De eigen stijl en focus van het element tellen niet als reactie. undoneByReleasingElsewhere zegt of wat bij het indrukken gebeurde na het loslaten elders weer weg was.",
        targetsExamined: run.states.examined.downEventTargets ?? 0,
        coverage: run.states.downEventCoverage ?? { note: "Oudere run: de proef stopte na 40 soorten zonder te melden wat was overgeslagen, en sloeg pagina's over waar alleen het document luistert." },
        actedOnDown: run.states.downEvents.filter((entry) => entry.changeOnDown !== null && !isNotMeasured(entry.changeOnDown)),
        actedAfterReleaseElsewhere: run.states.downEvents.filter((entry) => entry.changeAfterReleaseElsewhere !== null && !isNotMeasured(entry.changeAfterReleaseElsewhere)),
        noReaction: run.states.downEvents.filter((entry) => entry.changeOnDown === null && entry.changeAfterReleaseElsewhere === null).length,
        ...notMeasuredPresses(run.states.downEvents),
        ...blockedStepsField(run, ["pointer"]),
      }
    : { examined: false },
});

export const keyShortcuts: Extractor = (run, criterion) => ({
  embeddedPlayers: {
    method: "Van elk ingesloten venster is het adres vergeleken met een lijst van bekende videospelers (Vimeo, YouTube). Die spelers hebben sneltoetsen van één teken die werken zodra de focus ergens in de speler staat, en niet daarbuiten, tenzij de site ze met een parameter in het adres uitzet. Dit is afgelezen van het adres; de speler hoeft er niet voor te laden. Andere spelers en vensters zijn niet herkend.",
    framesExamined: run.pages.reduce((sum, page) => sum + page.facts.iframes.length, 0),
    rows: group(run, (page) => page.facts.iframes.filter((frame) => knownPlayer(frame.src) !== null), (frame) => `${frame.src}`).map((entry) => ({ src: entry.example.src, ...knownPlayer(entry.example.src)!, pages: pagesText(entry.pages, run.pages.length) })),
    unrecognisedFrames: group(run, (page) => page.facts.iframes.filter((frame) => knownPlayer(frame.src) === null), (frame) => `${frame.src}`).map((entry) => ({ src: entry.example.src, title: entry.example.title, pages: pagesText(entry.pages, run.pages.length) })),
    inStates: framesInStates(run, criterion),
  },
  pagesExamined: run.pages.length,
  method: "Toetsenbord-listeners en accesskey-attributen geteld. Een listener op document of window kan een sneltoets zijn; welke toets, is hieruit niet af te leiden.",
  keyListeners: listenerTable(run, KEY_EVENTS),
  accesskeys: run.inventory.totals.accesskeys ?? 0,
  keyListenersInStates: keyListenersInStates(run, criterion),
});

const NOT_EXAMINED = { examined: false, note: "Het gedrag na interactie is in deze run niet onderzocht. Zonder dit onderdeel kan een criterium dat ervan afhangt geen 'passed' krijgen." };

/** Dialogs, side sheets and expanders: what happens to focus when they open and close. */
export const dialogs: Extractor = (run) =>
  run.states
    ? { examined: true, method: "Elke unieke knop die geen formulier verstuurt is één keer geactiveerd, en elk antwoord op een vraag (`question`, zoals Ja en Nee) per vraag, ook als het in een formulier zonder velden staat of in een toestand uit het sitemodel (`state`). Bij een antwoord dat iets kan versturen gaat niets weg: `wentTo` is het adres waar de pagina heen wilde, en wat daarna komt is niet gezien. `shown` noemt de velden en knoppen die een antwoord liet verschijnen; daarin is niets ingevuld. Geactiveerd is eerst met Enter, dan met de spatiebalk, en pas daarna met een muisklik (zie activatedBy). Een reactie is een dialoog, een andere aria-expanded of aria-selected op de knop, een details dat opengaat, een ander adres, of tekst die verschijnt bij de knop (in wat aria-controls noemt, ernaast of in hetzelfde blok; een blok met een landmark of met meer dan een derde van de tekst van de pagina telt niet als blok) of in een statusgebied. Tekst en statusgebieden die veranderen terwijl er niets wordt ingedrukt (een klok, een carrousel die elke dia meldt; eenmaal per pagina twee seconden bekeken), tekst die verschijnt nadat de spatiebalk de pagina scrolde, en wat de muis bij aanwijzen al toont voor de klik, tellen niet. Tekst verder weg op de pagina telt niet mee (elsewhere). Na een reactie is de pagina gelezen tot de tekst twee keer achter elkaar gelijk bleef, hooguit anderhalve seconde, zodat resultaten na \"Laden...\" meetellen. stateChanged is onwaar als alleen tekst veranderde; een aria-expanded die pas na een animatie wisselt, telt als toestand. In appeared staat de tekst die verscheen (hooguit vijf stukken), met where en region; bij een statusgebied de rol en aria-live (statusRegion), hoe het gebied ervoor was (regionBefore) en of het de tekst uit zichzelf voorleest (announced; leeg als het gebied verborgen was of er niet stond en geen alert is). added is waar als het element met de tekst vlak voor het bedienen nog niet in de pagina stond: de pagina voegde het toe, zoals een chat een bericht toevoegt, en liet niet alleen iets zien dat er al stond; in oudere runs ontbreekt het. focusAfter zegt waar de focus daarna staat, transient dat de tekst binnen een seconde vanzelf wegging. Verscheen alleen tekst en is er niets verstuurd of tegengehouden, dan is de knop nog twee keer op dezelfde manier bediend: closesAgain is waar als de pagina na de tweede keer weer was als ervoor en de tekst na de derde keer terug was. Alleen een verzoek aan de site zelf (hetzelfde domein) of aan een adres waar de run mag versturen telt als versturen, en elk bericht over een socket; een telling van bezoeken bij een andere partij niet. Bleef de tekst van de pagina gelijk, dan is gekeken of er iets in beeld kwam dat er al stond maar niet te zien was: de achterkant van een kaart, een antwoord zonder hoogte, een doorzichtige laag, een afbeelding. Dat heeft via \"drawn\" en hiddenBefore zegt hoe het uit beeld was. Een knop die naar het volgende of vorige deel van een reeks gaat, is geen uitklapper, ook niet als een reeks van twee delen bij de tweede keer weer het eerste toont. triggerChange staat er alleen als de naam van de knop veranderde of als op zijn plek een ander element staat, met de naam voor en na. Ging er zo iets weg of werd het tegengehouden, dan is de knop niet nog een keer bediend en noemt stoppedBy het eerste verzoek. requestBlocked zegt dat de run tijdens het bedienen een verzoek of bericht tegenhield; de tekst kan dan de reactie op het tegenhouden zijn. kind is dan \"uitklapper\" (closesAgain waar), \"tekst verschenen\" (closesAgain onwaar) of \"tekst verschenen, niet opnieuw bediend\". In runs van vóór deze toevoeging ontbreken stateChanged, appeared en requestBlocked, en telde alleen tekst niet als reactie. Dat is gedaan op een breed scherm en, voor knoppen die alleen op een smal scherm bestaan, op 360 pixels breed (zie viewport). Opende er een dialoog, zijpaneel of uitklapper, dan is vastgelegd waar de focus heen ging, of Tab binnen bleef, of Escape sluit en of de focus terugkeert. Van elke geopende dialoog, uitklapper en elk geopend tabblad is een schermafbeelding gemaakt (screenshot); bij een uitklapper of tabblad staat de knop bovenaan en de geopende inhoud eronder. In runs van vóór deze toevoeging is screenshot bij uitklappers leeg. Bij een knop met kopiëren in naam of titel staat in clipboard wat de pagina tijdens het activeren naar het klembord schreef en of de browser het aannam; het klembord zelf is niet gelezen. `triggerState` geeft van de knop `aria-expanded` (bij een summary of de details open zijn), `aria-selected` en `aria-pressed` vóór en na het bedienen; null is niet gezet. Bij een uitklapper of tabblad zegt `revealed` welk deel zichtbaar werd: het element dat `aria-controls` noemt, of anders het grootste deel dat zichtbaar werd (`where`), met de bedieningselementen erin en hun rol en naam (`controls`). Bij een uitklapper staan in `engineFailures` alleen de fouten en open vragen van de regel-engines op elementen in dat deel. `focusToOpened` zegt of de focus bij openen naar binnen ging (`movedOnOpen`) en anders na hoeveel Tab-stops vanaf de knop hij daar aankwam (`stopsBefore`, de eerste stops ertussen in `between`); `reached` onwaar wil zeggen: niet binnen `stopsWalked` keer Tab. Neemt wat openging de focus, dan is daarbinnen ook getabd en Escape geprobeerd, zoals bij een dialoog. Sluit Escape een dialoog of paneel niet, dan is de eigen sluitknop (een naam met sluit, close of ×) met Enter en daarna met de spatiebalk bediend: `closedBy` is \"Escape\", \"sluitknop\" of null, en `closeControl` noemt die knop, of het toetsenbord hem bereikt (`keyboard`), of hij sloot (`closes`) en of de focus naar de knop terugging. Een sluitknop die het toetsenbord niet bereikt, is niet aangeklikt. `modelState` is de toestand uit het sitemodel die de knop opende, null als het geen enkele is. Staat er in plaats van een waarde `notMeasured`, dan is dat veld niet gemeten en zegt `reasonNl` waarom: dat is geen uitkomst \"niets gevonden\" of \"nee\". Kijk daar zelf voordat je er iets op baseert. In oudere runs ontbreken deze velden.", triggersExamined: run.states.examined.triggers, stepsNotExamined: notExaminedSteps(run, ["forms"]), dialogs: run.states.dialogs.map(dialogRow) }
    : NOT_EXAMINED;

/** Carousels and sliding rows, each build once with all its parts. */
export const series: Extractor = (run) =>
  seriesExamined(run)
    ? {
        examined: true,
        method: "Op elke pagina en in elke toestand is gezocht naar carrousels en schuifreeksen: aan wat de code ze noemt (`aria-roledescription`, een klasse zoals `carousel`), aan een paar knoppen voor vorige en volgende bij een rij gelijke delen, of aan een rij die opzij schuift en vastklikt. Elke bouw staat er één keer, met `places` voor waar ze staat. Per deel staat het element met zijn eigen `role`, en daarna de rol en naam die de browser aan hulpsoftware geeft. `wrappers` is wat om de reeks staat, `others` zijn knoppen die geen vorige, volgende of stip zijn (zoals pauze). Een pagineerbalk met links, een kalender en een schuifregelaar tellen niet. Een reeks die zo niet te herkennen is, staat er niet in. `lookAt` zijn aanwijzingen, geen oordelen.",
        rows: seriesRows(run).map(({ evidence: _evidence, page: _page, ...row }) => row),
      }
    : { examined: false, note: "In deze run is niet naar carrousels en schuifreeksen gezocht." };

/** A dialog row without what belongs to other criteria: the structure and images of what opened, and the measurements in an unknown dialog, are under `revealedContent`. */
function dialogRow(dialog: DialogState): Record<string, unknown> {
  const { revealed, unknownDialog: _measured, shown, appeared, ...others } = dialog;
  const rest = {
    ...others,
    // The contrast of what an answer showed is under `revealedContent`, and what a region reads at once under `regionReads`.
    ...(shown === undefined ? {} : { shown: isNotMeasured(shown) ? shown : { fields: shown.fields, buttons: shown.buttons } }),
    ...(appeared === undefined ? {} : { appeared: isNotMeasured(appeared) ? appeared : (({ muchRead: _much, ...kept }) => kept)(appeared) }),
  };
  if (!revealed || isNotMeasured(revealed)) return revealed === undefined ? rest : { ...rest, revealed };
  const { headings: _headings, boldOnly: _boldOnly, lists: _lists, tables: _tables, images: _images, ...kept } = revealed;
  return { ...rest, revealed: kept };
}

const REVEALED_METHOD: Record<string, string> = {
  "1.3.1": "Elke knop buiten een formulier is één keer bediend (zie `dialogs` bij 4.1.2). Liet hij een deel van de pagina verschijnen dat geen dialoog is, zoals het antwoord bij een vraag of een menu, dan staan hier de koppen in dat deel (`headings`, met niveau), alinea's waarvan alle tekst vet is (`boldOnly`: ze zien eruit als een tussenkop en zijn er geen voor hulpsoftware), het aantal lijsten en tabellen, en wat de regel-engines voor dit criterium op elementen in dat deel vonden (`engineFailures`). Alleen delen met iets daarvan staan erin. Wat een toestand uit het sitemodel opende, staat bij `siteStates` en hier niet; `inModel` telt die.",
  "1.1.1": "Elke knop buiten een formulier is één keer bediend (zie `dialogs` bij 4.1.2). Liet hij een deel van de pagina verschijnen dat geen dialoog is, zoals het antwoord bij een vraag, dan staan hier de afbeeldingen in dat deel met `alt`, de toegankelijke naam uit de toegankelijkheidsboom (`accessibleName`), of hulpsoftware ze overslaat (`ignored`) en of ze in een link of knop staan (`inControl`), en wat de regel-engines voor dit criterium op elementen in dat deel vonden. Een afbeelding die met dezelfde bron en alt al zichtbaar op een pagina staat, staat bij `images` en hier niet. Wat een toestand uit het sitemodel opende, staat bij `siteStates`; `inModel` telt die.",
  "1.4.3": "Opende een knop een dialoog die met geen enkele toestand uit het sitemodel overeenkomt, dan is het contrast van de tekst in die dialoog gemeten zoals op een pagina, in licht. Hier staat per dialoog hoeveel tekst erin is gemeten (`measured`) en elke tekst die de eis niet haalt of niet te bepalen was (`rows`). Dialogen die het sitemodel wel kent, staan onder `contrast.states`. Is de knop een van de antwoorden op een vraag, zoals Ja en Nee, dan is elk antwoord bediend op een verse pagina, ook in een toestand uit het sitemodel, zonder iets te versturen. Onder `answers` staat de tekst die daarna verscheen en de eis niet haalt (`failed`) of niet te bepalen was (`cantTell`), met de vraag (`question`) en het antwoord (`answer`).",
  "2.5.8": "Opende een knop een dialoog die met geen enkele toestand uit het sitemodel overeenkomt, dan is van elk doel in die dialoog de afmeting gemeten zoals op een pagina. Hier staat per dialoog hoeveel doelen erin zijn gemeten (`measured`) en elk doel kleiner dan 24 bij 24 pixels dat niet in lopende tekst staat (`small`), met het dichtstbijzijnde doel binnen de cirkel van 24 pixels (`tooCloseTo`, null: ruimte genoeg). Dialogen die het sitemodel wel kent, staan onder `targetSize.states`.",
  "2.4.7": "Opende een knop een dialoog die met geen enkele toestand uit het sitemodel overeenkomt, dan is vanaf de plek van de focus na het openen een korte Tab-wandeling gemaakt zoals op een pagina. Per stop: of het element in de dialoog staat (`inDialog`), of de browser `:focus-visible` gaf (`focusVisible`), de outline, of de stijl verandert met focus (`styleChanges`), het deel van de uitsnede dat met focus anders is (`focusPixelShare`), het contrast van de aanduiding (`indicatorRatio`) en de uitsnede met focus (`focusScreenshot`). `focusNotMeasured` zegt waarom een stop geen meting heeft.",
};

/**
 * What a trigger opened that no other probe looks at, per criterion: the structure and images of what an expander
 * revealed (1.3.1, 1.1.1), and contrast, target size and focus in a dialog that no state of the site model covers.
 */
export const revealedContent: Extractor = (run, criterion) => {
  if (!run.states) return NOT_EXAMINED;
  const method = `${REVEALED_METHOD[criterion] ?? ""} Rijen die op meer pagina's of breedtes hetzelfde zeggen, staan één keer, met de plekken in \`seenOn\`; na ${REVEALED_ROWS} rijen telt \`moreRows\` de rest. Wat openging en niet te lezen was, staat onder \`notMeasured\` met de reden; daar is niet vastgesteld dat er niets in zit.`;
  if (!REVEALED_METHOD[criterion]) return { examined: false, note: `Voor ${criterion} levert dit onderdeel niets.` };
  const opened = run.states.dialogs.filter((dialog) => dialog.opened);
  if (!opened.some((dialog) => dialog.triggerState !== undefined)) return { examined: false, note: "In deze run is niet vastgelegd wat een bediende knop liet verschijnen; dat kwam in een latere versie van loep." };
  const at = (dialog: DialogState): Record<string, unknown> => ({ page: dialog.page, viewport: dialog.viewport, trigger: dialog.trigger, kind: dialog.kind, screenshot: dialog.screenshot });
  const failures = (dialog: DialogState) => {
    const found = dialog.engineFailures;
    return isNotMeasured(found) ? found : found.filter((failure) => failure.criteria.includes(criterion));
  };
  const nothing = (found: ReturnType<typeof failures>): boolean => !isNotMeasured(found) && found.length === 0;
  if (criterion === "1.3.1" || criterion === "1.1.1") {
    const revealed = opened.flatMap((dialog) => {
      const region = measuredOr(dialog.revealed, null);
      return region ? [{ dialog, region }] : [];
    });
    const notRead = opened.flatMap((dialog) => (isNotMeasured(dialog.revealed) ? [openedNotRead(dialog, dialog.revealed)] : dialog.enginesNotRun ? [openedNotRead(dialog, dialog.enginesNotRun)] : []));
    const inModel = revealed.filter(({ dialog }) => measuredOr(dialog.modelState, null)).length;
    // The file name of what the browser showed (currentSrc on both sides); an image without a source is never taken for another.
    const fileOf = (src: string | null | undefined): string => (src ?? "").split("/").pop()!.split("?")[0]!;
    const shownOnPages = new Set(run.pages.flatMap((page) => page.facts.images.filter((image) => image.visible && fileOf(image.src) !== "").map((image) => `${fileOf(image.src)}|${image.alt}`)));
    const rows = revealed
      .filter(({ dialog }) => !measuredOr(dialog.modelState, null))
      .flatMap(({ dialog, region }): Record<string, unknown>[] => {
        const found = failures(dialog);
        if (criterion === "1.3.1") {
          if (region.headings.length === 0 && region.boldOnly.length === 0 && nothing(found)) return [];
          return [{ ...at(dialog), where: region.where, headings: region.headings, boldOnly: region.boldOnly, lists: region.lists, tables: region.tables, engineFailures: found }];
        }
        const images = region.images.filter((image) => !image.src || !shownOnPages.has(`${image.src}|${image.alt}`));
        if (images.length === 0 && nothing(found)) return [];
        return [{ ...at(dialog), where: region.where, images, engineFailures: found }];
      });
    return { examined: true, method, revealedParts: revealed.length, inModel, ...groupedRows(rows), ...(notRead.length > 0 ? { notMeasured: notRead } : {}) };
  }
  const unknown = opened.filter((dialog) => dialog.unknownDialog);
  const part = criterion === "1.4.3" ? "contrast" : criterion === "2.5.8" ? "targets" : "focus";
  const rows = unknown.map((dialog) => ({ ...at(dialog), dialogName: dialog.dialogName, ...dialog.unknownDialog![part] }));
  return { examined: true, method, dialogsOutsideModel: unknown.length, ...groupedRows(rows), ...(criterion === "1.4.3" ? { answers: answersShown(opened) } : {}) };
};

/** The text that the answers to a question brought on screen, as far as it does not reach its contrast or could not be told (1.4.3). */
function answersShown(opened: DialogState[]): Record<string, unknown> {
  const answers = opened.filter((dialog) => dialog.shown !== undefined);
  if (answers.length === 0) return { examined: false, note: "Geen antwoord op een vraag liet buiten een dialoog of een toestand uit het sitemodel iets zien, of de run is van voor deze meting." };
  const at = (dialog: DialogState) => ({ page: dialog.page, viewport: dialog.viewport, ...(dialog.state ? { state: dialog.state } : {}), question: dialog.question, answer: dialog.trigger, screenshot: dialog.screenshot });
  const read = answers.flatMap((dialog) => {
    const contrast = measuredOr(dialog.shown, null)?.contrast;
    return contrast && !("error" in contrast) ? [{ dialog, contrast }] : [];
  });
  const notMeasured = answers.flatMap((dialog) => {
    if (isNotMeasured(dialog.shown)) return [{ ...at(dialog), reasonNl: dialog.shown.reasonNl }];
    const contrast = dialog.shown!.contrast;
    return "error" in contrast ? [{ ...at(dialog), reasonNl: contrast.error }] : [];
  });
  const of = (outcome: string) => groupedRows(read.flatMap(({ dialog, contrast }) => contrast.rows.filter((row) => row.outcome === outcome).map(({ outcome: _outcome, ...row }) => ({ ...at(dialog), ...row })))).rows;
  return { examined: true, answers: answers.length, textsMeasured: read.reduce((sum, { contrast }) => sum + contrast.measured, 0), failed: of("failed"), cantTell: of("cantTell"), ...(notMeasured.length > 0 ? { notMeasured } : {}) };
}

/**
 * The status regions that hand much to a screen reader at once (4.1.3), wherever the sweep saw one change: after a button,
 * after a form was sent, and when a state opened. The norm has no limit for it, so this is never a fault by itself.
 */
export const regionReads: Extractor = (run) => {
  const label = (url: string | null): string | null => run.pages.find((page) => page.item.url === url)?.label ?? null;
  const rows = [
    ...(run.states?.dialogs ?? []).flatMap((dialog) => (measuredOr(dialog.appeared, null)?.muchRead ?? []).map((entry) => ({ page: dialog.page, ...(dialog.state ? { state: dialog.state } : {}), after: `de knop "${dialog.trigger}"`, ...entry }))),
    ...(run.states?.formErrors ?? []).flatMap((form) => form.attempts.flatMap((attempt) => (attempt.muchRead ?? []).map((entry) => ({ page: form.page, ...(form.state ? { state: form.state } : {}), after: `versturen van het formulier ${form.form} (${attempt.input})`, ...entry })))),
    ...(run.siteStates?.states ?? []).flatMap((state) => {
      const messages = measuredOr(run.stateEvidence?.[state.id]?.timeLimitsAfterSubmit?.messages, null)?.messages ?? [];
      return [
        ...(state.muchReadOnOpening ?? []).map((entry) => ({ page: label(state.url), state: state.id, after: "de stap die de toestand opende", ...entry })),
        ...muchRead(messages).map((entry) => ({ page: label(state.url), state: state.id, after: "versturen van het ingevulde formulier", ...entry })),
      ];
    }),
  ];
  // The same region after another button or on another page is one region: the one that reads most stands for it.
  const byRegion = new Map<string, (typeof rows)[number] & { seenAfter: string[] }>();
  for (const row of rows) {
    const known = byRegion.get(row.where);
    const seen = `${row.state ?? row.page ?? "?"}: ${row.after}`;
    if (!known) byRegion.set(row.where, { ...row, seenAfter: [seen] });
    else {
      if (!known.seenAfter.includes(seen)) known.seenAfter.push(seen);
      if (row.read.characters > known.read.characters) Object.assign(known, row);
    }
  }
  const regions = [...byRegion.values()].map(({ after: _after, seenAfter, ...row }) => ({ ...row, seenAfter: seenAfter.slice(0, 6), ...(seenAfter.length > 6 ? { moreSeenAfter: seenAfter.length - 6 } : {}) }));
  return {
    examined: run.states !== null && run.states !== undefined,
    method: `Na elke bediende knop, elke poging van de formulierproef, het versturen van een ingevuld formulier en de stap die een toestand opent, is per statusgebied dat veranderde geteld wat het in één keer voorleest: tekens, invoervelden, keuzes uit een lijst, knoppen, links en koppen. Leest het gebied zich als geheel voor (\`whole\`: \`aria-atomic\`, of rol \`status\` of \`alert\`), dan telt alles wat erin staat, anders alleen wat erbij kwam. Hier staat een gebied met meer dan ${MUCH_TEXT} tekens, een invoerveld, een keuze uit een lijst of meer dan twee knoppen. De norm stelt geen grens: dit is nooit een bevinding op zich, alleen aanleiding voor aanbeveling A1. Een log (rol \`log\`) telt niet mee.`,
    regions: regions.slice(0, REVEALED_ROWS),
    ...(regions.length > REVEALED_ROWS ? { moreRegions: regions.length - REVEALED_ROWS } : {}),
  };
};

const REVEALED_ROWS = 25;

/**
 * Rows that say the same apart from where they were seen are one row, with every page and window size in `seenOn`;
 * the screenshot of the first stays. At most `REVEALED_ROWS`; `moreRows` counts the rest.
 */
function groupedRows(rows: Record<string, unknown>[]): { rows: Record<string, unknown>[]; moreRows?: number } {
  const groups = new Map<string, Record<string, unknown> & { seenOn: string[] }>();
  for (const row of rows) {
    const { page, viewport, screenshot, focusScreenshot: _shot, ...rest } = row;
    // Focus pictures differ per page by their name only.
    const key = canonicalJson({ ...rest, stops: Array.isArray(rest.stops) ? (rest.stops as Record<string, unknown>[]).map(({ focusScreenshot: _focus, ...stop }) => stop) : rest.stops });
    const at = `${String(page)} (${String(viewport)})`;
    const group = groups.get(key);
    if (group) group.seenOn.push(at);
    else groups.set(key, { ...row, page, viewport, screenshot, seenOn: [at] });
  }
  const grouped = [...groups.values()];
  return { rows: grouped.slice(0, REVEALED_ROWS), ...(grouped.length > REVEALED_ROWS ? { moreRows: grouped.length - REVEALED_ROWS } : {}) };
}

const PROBES_OF_GROUP_NL: Record<string, string> = {
  forms: "knoppen, vensters, formulieren en instellingen",
  keys: "losse toetsen",
  keysInStates: "losse toetsen in de toestanden van het sitemodel",
  pointer: "aanwijzen en indrukken",
  arrows: "pijltjestoetsen",
};

/**
 * The probes on a page that ran under a blocker that came up again and could not be closed, such as a
 * cookie banner: what they saw there, or did not see, is no measurement of the page. Only the
 * blockers of the given groups of probes; in an older run the group was not kept and every one counts.
 */
function blockedSteps(run: RunData, groups: string[]): { page: string; step: string }[] {
  const seen = new Set<string>();
  const rows: { page: string; step: string }[] = [];
  for (const entry of run.states?.blockers?.notClosed ?? []) {
    // A group the probes do not name, or none, says nothing about which probes it stood in the way of: then every one counts.
    const named = entry.where?.startsWith("states:") ? entry.where.slice("states:".length) : null;
    const group = named !== null && named in PROBES_OF_GROUP_NL ? named : null;
    if (group !== null && !groups.includes(group)) continue;
    const page = run.pages.find((candidate) => candidate.item.url === entry.url)?.label ?? entry.url;
    const key = `${page}|${entry.blocker}|${group}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const probes = group !== null ? `de proef ${PROBES_OF_GROUP_NL[group]}` : "de interactieproeven";
    rows.push({ page, step: `${probes}: de blokkade "${entry.blocker}" kwam tijdens de proef op en ging niet meer dicht (${(entry.reasonNl ?? "onbekende reden").replace(/[.\s]+$/, "")}). Wat de proef op deze pagina zag of niet zag, is gemeten met de blokkade ervoor en zegt niets over de pagina zelf.` });
  }
  return rows;
}

/** The steps of the probe that did not finish, and those that ran under a blocker that stayed. */
const notExaminedSteps = (run: RunData, groups: string[]): { page: string; step: string }[] => [...(run.states?.skipped ?? []), ...blockedSteps(run, groups)];

/** Only when a blocker stood in the way: `stepsNotExamined` for a table that had none before. */
function blockedStepsField(run: RunData, groups: string[]): { stepsNotExamined?: { page: string; step: string }[] } {
  const rows = blockedSteps(run, groups);
  return rows.length > 0 ? { stepsNotExamined: rows } : {};
}

/**
 * The attempt a visitor makes, per form: what the form asks for filled in, the rest left empty.
 * A form without a field marked as required has no such attempt; its empty submission is that path.
 */
function regularPath(forms: FormErrorState[]): { note: string; silentForms: number; forms: Record<string, unknown>[] } {
  const rows = forms.map((form) => {
    const attempt = form.attempts.find((entry) => entry.input === REGULAR_PATH) ?? (form.fields.some((field) => field.required) ? undefined : form.attempts.find((entry) => entry.input === "leeg verstuurd"));
    const outcome = attempt?.outcome;
    return {
      page: form.page,
      form: form.form,
      openedVia: form.openedVia,
      attempt: attempt?.input ?? null,
      ...(outcome ? { request: outcome.request, requests: outcome.requests, message: outcome.message, pageChanged: outcome.pageChanged, nothing: outcome.nothing, outcome: outcome.nl } : { nothing: null, outcome: attempt?.failed ?? "niet vastgelegd: de poging ontbreekt of de run is van voor deze proef" }),
    };
  });
  return {
    note: "Per formulier de poging van een bezoeker: de verplichte velden gevuld met de vaste testwaarden, de optionele leeg, en dan versturen. Heeft een formulier geen veld dat als verplicht is gemarkeerd, dan is dat de poging 'leeg verstuurd'. `nothing: true` betekent dat er geen verzoek wegging, geen melding kwam en de pagina niet veranderde: de bezoeker kan niet zien of het formulier is verstuurd. Een tegengehouden verzoek (`request: tegengehouden`) bewijst dat het formulier verstuurt; wat de server antwoordt is dan niet gezien.",
    silentForms: rows.filter((row) => row.nothing === true).length,
    forms: rows,
  };
}

/** What a form does when it is submitted empty, with invalid input and the way a visitor fills it in; without permission the request itself is blocked. */
export const formErrors: Extractor = (run) =>
  run.states
    ? { examined: true, method: "Elk formulier is leeg en met ongeldige invoer verstuurd, en daarna zoals een bezoeker het doet: de verplichte velden gevuld met de vaste testwaarden en de optionele leeg (zie `regularPath`). Het verzoek naar de server is tegengehouden, behalve op een testomgeving waar versturen mag. Vastgelegd is welke velden als ongeldig zijn gemarkeerd, welke tekst erbij kwam, wat er in live-regio's werd gemeld, waar de focus heen ging en of het versturen een uitkomst had (`outcome`). Na leeg en ongeldig versturen staat in `styleChangedOnly` welke velden alleen van uiterlijk veranderden ten opzichte van vóór de eerste poging (rand, omlijning, schaduw, achtergrond, tekstkleur, hoogte of kleur van het label), gelezen zonder focus en met de muis weg, zonder aria-invalid, zonder ongeldige toestand van de browser en zonder nieuwe tekst bij het veld; `fieldsOnlyChangedLook` zet de eerste 25 op een rij, `count` zegt hoeveel er zijn. Een formulier dat alleen in een toestand van het sitemodel staat (een latere stap, een geopend paneel) is daar op dezelfde manier getest en heeft `state`; een formulier dat al op een pagina is getest, is niet nog eens verstuurd (`inStates`).", formsExamined: run.states.examined.forms, stepsNotExamined: notExaminedSteps(run, ["forms"]), regularPath: regularPath(run.states.formErrors), afterFilledSubmit: afterFilledSubmit(run), fieldsOnlyChangedLook: fieldsOnlyChangedLook(run.states.formErrors), inStates: inStatesSummary(run, run.states.formsInStates, (row) => row.forms > 0), forms: run.states.formErrors, confirmation: run.states.confirmationProbe ? confirmationRows(run.states.formErrors) : { examined: false, note: "De run is van voor deze meting: van geen formulier is vastgelegd of er een stap voor het versturen is." } }
    : NOT_EXAMINED;

/** How much a result says, to keep the strongest of one form seen on several pages: a step seen by an attempt, a step in the markup, no step seen by an attempt, no step by the markup, and nothing. */
export const confirmationWeight = (form: Pick<FormErrorState, "confirmationStep" | "confirmation">): number =>
  form.confirmationStep === undefined || form.confirmationStep === "cannotTell" ? 0 : form.confirmationStep === "none" ? (form.confirmation?.seenBy === "proef" ? 2 : 1) : form.confirmation?.seenBy === "proef" ? 4 : 3;

/**
 * Per form that points at a transaction (WCAG 3.3.4), whether a step to check or confirm comes before it
 * sends. `rows` are the forms without such a step, `undecided` those where it could not be told without
 * sending, `withStep` those with one. The same form on several pages is one entry with its pages.
 */
/** A form without fields, never submitted, whose markup shows no step: a candidate for the judge, with the rows without a step. */
const unsentCandidate = (form: FormErrorState): boolean => form.fields.length === 0 && form.confirmationStep === "cannotTell" && form.confirmation?.seenBy === "opmaak";

export function confirmationRows(forms: FormErrorState[]): Record<string, unknown> {
  const judged = forms.filter((form) => form.confirmationStep !== undefined && (form.markupNotRead !== undefined || (form.confirmation?.transactionWords.length ?? 0) > 0));
  // One form on several pages is one entry, with what the strongest of its results says.
  const grouped = new Map<string, { form: FormErrorState; pages: string[] }>();
  for (const form of judged) {
    const key = `${form.form}|${form.submitControl}|${form.openedVia}`;
    const entry = grouped.get(key);
    if (!entry) grouped.set(key, { form, pages: [form.page] });
    else {
      if (!entry.pages.includes(form.page)) entry.pages.push(form.page);
      if (confirmationWeight(form) > confirmationWeight(entry.form)) entry.form = form;
    }
  }
  const row = ({ form, pages }: { form: FormErrorState; pages: string[] }): Record<string, unknown> => ({
    pages,
    form: form.form,
    ...(form.openedVia ? { openedVia: form.openedVia } : {}),
    submitControl: form.submitControl,
    transactionWords: form.confirmation!.transactionWords,
    confirmationStep: form.confirmationStep,
    seenBy: form.confirmation!.seenBy,
    firstSubmitWrote: form.confirmation!.firstSubmitWrote,
    writeHeldBack: form.confirmation!.writeHeldBack,
    ...(form.fields.length === 0 ? { submitted: false } : {}),
    nl: form.confirmation!.nl,
    ...(form.markupNotRead ? { markupNotRead: true } : {}),
  });
  const entries = [...grouped.values()];
  return {
    examined: true,
    method: "Van elk formulier is gelezen of de gekozen verzendknop (ook een verborgen knop van een latere stap), de naam of een kop van het formulier op een transactie wijst: intrekken, betalen, bestellen, definitief, annuleren, verwijderen, of aanvragen, indienen en verzenden met een gevolg in de tekst ervoor (leges, kosten, niet terug te draaien). Per formulier staat in `confirmationStep` welke stap er voor het versturen is: `none`, `nativeConfirm` (een venster van de browser, geannuleerd), `dialog`, `reviewPage` (de invoer getoond met een knop om te wijzigen), `checkbox` (een selectievakje om te bevestigen) of `cannotTell`. `seenBy` zegt of een poging met volledige geldige invoer het liet zien (`proef`) of de opmaak (`opmaak`); `firstSubmitWrote` of de eerste poging met volledige geldige invoer het formulier meteen verstuurde, en `writeHeldBack` of de bewaking dat tegenhield (dan is het antwoord van de server niet gezien). Een formulier zonder velden (een knop om in te trekken of te annuleren) wordt nooit verstuurd: alleen de opmaak is gelezen, en zonder stap in de opmaak staat het als kandidaat in `rows` met `submitted: false`.",
    transactionForms: entries.length,
    rows: entries.filter((entry) => entry.form.confirmationStep === "none" || unsentCandidate(entry.form)).map(row),
    undecided: entries.filter((entry) => entry.form.confirmationStep === "cannotTell" && !unsentCandidate(entry.form)).map(row),
    withStep: entries.filter((entry) => !["none", "cannotTell"].includes(entry.form.confirmationStep!)).map(row),
  };
}

/** Per state whose recipe fills in a form: the messages that appeared when the sweep sent it, with their region and the focus (4.1.3). */
function afterFilledSubmit(run: RunData): Record<string, unknown> {
  const states = reachedStates(run).filter((state) => run.stateEvidence?.[state.id]?.timeLimitsAfterSubmit);
  if (states.length === 0) return { examined: false, note: "Geen toestand uit het sitemodel vult een formulier in zonder het te versturen, of de run is van voor deze meting." };
  const labelOf = (url: string | null): string | null => run.pages.find((page) => page.item.url === url)?.label ?? null;
  return {
    examined: true,
    method:
      "Een toestand waarvan het recept een formulier invult zonder het te versturen, is opnieuw geopend en het formulier is verstuurd zoals een bezoeker dat doet (dezelfde verzending als voor de timers van 2.2.1). Vlak voor het versturen is elk gebied met `aria-live` of rol `status`, `alert` of `log` vastgelegd, ook een verborgen gebied; anderhalve seconde na het versturen staat per gebied met nieuwe tekst wat er staat, de rol en `aria-live`, en hoe het gebied ervoor was (`before`): `verborgen` (met `hiddenBefore`: hidden, display:none, visibility:hidden of aria-hidden, op het gebied of een omringend element), `leeg` (leeg in de pagina, het patroon dat schermlezers voorlezen), `andere tekst`, `niet in de pagina` (kwam samen met de melding), of `nieuw document` (het versturen laadde een andere pagina). `textBefore` is wat een verborgen gebied al in de code had. `focusInside` zegt of de focus op het gebied staat. Tekst die buiten zo'n gebied verscheen, staat in `textOutsideRegions`. Een melding met `candidateNl` is een kandidaat voor dit criterium (nummer `S-K..`): de rol alleen bewijst niet dat ze wordt voorgelezen.",
    states: states.map((state) => {
      const after = run.stateEvidence![state.id]!.timeLimitsAfterSubmit!;
      if (!after.submitted) return { state: state.id, page: labelOf(state.url), form: after.form, sent: false, notSentNl: after.notSubmittedNl };
      if (!after.messages) return { state: state.id, page: labelOf(state.url), form: after.form, sent: true, messagesRecorded: false, note: "Bij dit versturen zijn de meldingen niet vastgelegd: de run is van voor deze meting." };
      if (isNotMeasured(after.messages)) return { state: state.id, page: labelOf(state.url), form: after.form, sent: true, messages: after.messages };
      return {
        state: state.id,
        page: labelOf(state.url),
        form: after.form,
        submitControl: after.submitControl,
        sent: true,
        navigated: after.navigated ? `naar ${after.urlAfter}` : "nee, op dezelfde pagina gebleven",
        writes: after.writesRefused > 0 ? `${after.writesRefused} verzoek(en) die iets kunnen wijzigen tegengehouden: dit is wat de pagina toont als het verzoek mislukt` : after.writesSent > 0 ? `${after.writesSent} verzoek(en) verstuurd naar de testomgeving` : "geen verzoek dat iets kan wijzigen",
        messages: after.messages.messages.map((message) => {
          const why = whyCandidateNl(message);
          return { ...message, ...(why ? { candidateNl: why } : {}) };
        }),
        textOutsideRegions: after.messages.textOutsideRegions,
        focusAfter: after.messages.focusAfter,
      };
    }),
  };
}

/** Reactions to single printable keys pressed with focus on the page body. */
/** Per page and reason: how often the page changed at a key that did not cause it, with the first few. */
function unattributedRows(changes: NonNullable<States["singleKeys"]["unattributed"]>): { page: string; reasonNl: string; count: number; examples: { key: string; change: string }[] }[] {
  const rows = new Map<string, { page: string; reasonNl: string; count: number; examples: { key: string; change: string }[] }>();
  for (const { page, reasonNl, key, change } of changes) {
    const row = rows.get(`${page}|${reasonNl}`) ?? { page, reasonNl, count: 0, examples: [] };
    rows.set(`${page}|${reasonNl}`, row);
    row.count++;
    if (row.examples.length < 3 && !row.examples.some((example) => example.change === change)) row.examples.push({ key, change });
  }
  return [...rows.values()];
}

export const singleKeys: Extractor = (run) => (run.states ? { examined: true, method: "Op elke pagina zijn, met de focus op de pagina zelf, alle letters, cijfers en gangbare leestekens één voor één ingedrukt. Elke reactie is vastgelegd: tekst die verschijnt of verdwijnt, een statusmelding, een toestand die wisselt (uitgeklapt, ingedrukt, aangevinkt, waarde), een dialoog, focus, scrollpositie of adres. Een reactie telt pas als ze terugkomt: de toets is vanaf een verse pagina nog drie keer ingedrukt, elk na een andere tijd wachten, en wat in die wachttijd ook veranderde telt niet. Een klok, een blok dat vanzelf doorschuift of een melding die na een tijd verschijnt, staat daarom niet bij de reacties. Wat samenviel met een toets en niet terugkwam, staat in `notFromAKey`. Na elke reactie is verder gegaan op een verse pagina. In een run met een sitemodel zijn dezelfde toetsen ook ingedrukt in elke toestand uit dat model (`states`): elk onderdeel en proces zoals het recept het opent, en elke blokkade één keer. De focus blijft waar ze na het openen staat; staat ze in een invoerveld, dan is ze er eerst uit gehaald, omdat een letter daar invoer is en geen sneltoets. Na een reactie is de toestand opnieuw geopend voor de overige toetsen.", pagesExamined: run.states.singleKeys.pagesExamined, keysPressed: run.states.singleKeys.keysPressed, reactions: run.states.singleKeys.reactions.map(({ details: _details, ...reaction }) => reaction), ...(run.states.singleKeys.unattributed?.length ? { notFromAKey: unattributedRows(run.states.singleKeys.unattributed) } : {}), states: run.siteModel ? (run.states.singleKeys.states?.map(({ unattributed, ...state }) => ({ ...state, ...(unattributed?.length ? { notFromAKey: unattributedRows(unattributed.map((entry) => ({ page: state.state, ...entry }))).map(({ page: _state, ...row }) => row) } : {}) })) ?? { examined: false, note: "In de toestanden van het sitemodel zijn in deze run geen toetsen ingedrukt." }) : { examined: false, note: "Deze run heeft geen sitemodel; er zijn geen toestanden om toetsen in te drukken." }, ...blockedStepsField(run, ["keys", "keysInStates"]) } : NOT_EXAMINED);

const HOVER_METHOD_ALL = "Elk uniek bedieningselement op alle pagina's is met de muis aangewezen en met het toetsenbord gefocust. Verscheen er nieuwe content, dan is vastgelegd of Escape die sluit en of die blijft staan als de muis erop komt.";
const HOVER_METHOD_KINDS =
  "De bedieningselementen van alle pagina's zijn ingedeeld in soorten naar uiterlijk en gedrag (WCAG-EM 2.0, §4.1): dezelfde rol, in hetzelfde paginagebied en hetzelfde onderdeel, met dezelfde grootte binnen een marge, dezelfde kleuren, letter en rand in rust, dezelfde stijlregels bij aanwijzen, focus en indrukken, en dezelfde code van de listeners voor aanwijzen en focus. Klassen, id's en attributen tellen niet mee. Elementen van één soort delen dus de stijlregels en de code die bij aanwijzen of focus iets laten verschijnen. Van elke soort zijn er hooguit `perKind` met de muis aangewezen en met het toetsenbord gefocust; `sameKindNotPointedAt` telt de elementen die niet zelf zijn aangewezen omdat andere van hun soort dat wel zijn, en dat is geen gat in de meting. `kindsNotExamined` hoort 0 te zijn: alleen dan is elke soort onderzocht. Een knop met alleen een pictogram en elk element met een title, een beschrijving of een uitklapper (aria-describedby, aria-haspopup) is een soort op zich en dus altijd zelf aangewezen; `iconOnlyAndDescribed` noemt ze allemaal met wat er verscheen, ook als dat niets was. Ook aangewezen zijn onderdelen zonder bediening die meer content aankondigen: een afkorting, een term of een pictogram met een title of een beschrijving (`nonControlsPointedAt`; in de lijst met `nonControl`). Een title waarbij niets in de pagina verscheen, is de tooltip die de browser zelf tekent. De proef is herhaald op één pagina per paginatype in een venster van 360 pixels breed (`narrowPages`) en in elke toestand uit het sitemodel (`states`), telkens voor de elementen die daar nieuw waren. Verscheen er nieuwe content, dan staat ze onder `appearances`, met of Escape haar sluit en, bij aanwijzen, of ze blijft staan als de muis van het element naar de content beweegt (`staysWhenPointerMovesOntoIt`; de muis blijft op het element of de content waar die twee elkaar raken en steekt alleen een tussenruimte over, gelezen na 300 milliseconden en na anderhalve seconde voor de tekst waar de muis naartoe ging, met vervaagde content als verdwenen, alleen voor tekst die met het aanwijzen komt en gaat en niet van het element zelf is; verdween de content ook met de muis op het element, dan is het `null`; bij `null` zegt `staysUnknownNl` waarom, als dat bekend is); `state` en `viewport` zeggen waar.";

/** Content that appears on hover or focus, such as tooltips. */
export const hover: Extractor = (run) => {
  if (!run.states) return NOT_EXAMINED;
  return { ...hoverTable(run.states), ...blockedStepsField(run, ["pointer"]) };
};

function hoverTable(states: NonNullable<RunData["states"]>): Record<string, unknown> {
  const coverage = states.hoverCoverage;
  if (!coverage) return { examined: true, method: HOVER_METHOD_ALL, targetsExamined: states.examined.hoverTargets, appearances: states.hover };
  if (coverage.kinds === undefined) return { examined: true, method: HOVER_METHOD_ALL, targetsExamined: states.examined.hoverTargets, targetsFound: coverage.found, targetsNotExamined: coverage.notExamined, notExaminedExamples: coverage.notExaminedExamples, limit: coverage.limit, appearances: states.hover };
  return {
    examined: true,
    method: HOVER_METHOD_KINDS,
    controlsFound: coverage.found,
    kinds: coverage.kinds,
    perKind: coverage.perKind,
    targetsExamined: coverage.examined,
    kindsNotExamined: coverage.notExamined,
    sameKindNotPointedAt: coverage.sameKindNotExamined ?? 0,
    nonControlsPointedAt: coverage.nonControlsExamined ?? 0,
    ...(coverage.notExamined > 0 ? { notExaminedExamples: coverage.notExaminedExamples, limit: coverage.limit } : {}),
    iconOnlyAndDescribed: (coverage.iconOnly ?? []).map((entry) => ({ ...entry, contentAppeared: entry.contentAppeared.length > 0 ? entry.contentAppeared : "niets, bij aanwijzen noch bij focus" })),
    narrowPages: coverage.narrowPages ?? { examined: false, note: "In deze run is de proef niet herhaald in het smalle venster." },
    states: coverage.states ?? { examined: false, note: "In deze run is de proef niet gedaan in de toestanden van het sitemodel." },
    appearances: states.hover,
  };
}

const UNEVEN_BACKGROUND = {
  failed: "de achtergrond is niet egaal (foto of verloop); ook tegen de gunstigste achtergrondkleur onder de tekst haalt deze tekstkleur de eis niet (ratio is hier het beste geval)",
  passed: "de achtergrond is niet egaal (foto of verloop); ook tegen de ongunstigste achtergrondkleur onder de tekst haalt deze tekstkleur de eis (ratio is hier het slechtste geval)",
  cantTell: "de achtergrond is niet egaal (foto of verloop); het contrast ligt tussen het slechtste en het beste geval (worstRatio en bestRatio), en de eis wordt niet in beide gehaald, of een deel van de achtergrond heeft de kleur van de tekst",
};

type PageContrastRow = NonNullable<RunData["contrast"]>[number]["measurements"][number];

/** Text of links and buttons while pointed at and while focused, per combination of colours (WCAG 1.4.3). */
function hoverAndFocus(run: RunData): Record<string, unknown> {
  const label = new Map(run.pages.map((page) => [page.item.slug, page.label]));
  // Every link and button of the pages, in both schemes, measured by the contrast sweep; the hover probe adds the narrow window and the states.
  const swept = (run.contrast ?? []).filter((entry) => entry.width === undefined && entry.hoverFocus !== undefined);
  const fromSweep = swept.flatMap((entry) => entry.hoverFocus!.rows.map((row) => ({ ...row, page: label.get(entry.slug) ?? entry.slug, scheme: entry.scheme as string, state: undefined as string | undefined, viewport: undefined as string | undefined })));
  const fromProbe = (run.states?.hoverContrast ?? []).filter((entry) => swept.length === 0 || entry.state !== undefined || entry.viewport !== undefined).map((entry) => ({ ...entry, scheme: "light" }));
  const notRead: Record<string, unknown>[] = [];
  const measured = [...fromSweep, ...fromProbe];
  if (swept.length === 0 && !run.states?.hoverContrast) return { examined: false, note: "De tekst van links en knoppen bij aanwijzen en bij focus is in deze run niet gemeten." };
  const combos = new Map<string, { scheme: string; trigger: string; foreground: string; background: string | null; ratio: number | null; required: number; outcome: string; reason: string | null; texts: number; examples: { page: string; control: string; text: string; where: string }[] }>();
  for (const entry of measured) {
    if (isNotMeasured(entry.texts)) {
      notRead.push({ on: entry.state ?? entry.page, ...(entry.viewport ? { viewport: entry.viewport } : {}), control: entry.control, trigger: entry.trigger, where: entry.where, reasonNl: entry.texts.reasonNl });
      continue;
    }
    for (const text of entry.texts) {
      const key = [entry.scheme, entry.trigger, text.outcome, text.foreground, text.background, text.required, text.reason?.replace(/\d+%/, "")].join("|");
      const combo = combos.get(key) ?? { scheme: entry.scheme, trigger: entry.trigger, foreground: text.foreground, background: text.background, ratio: text.ratio, required: text.required, outcome: text.outcome, reason: text.reason, texts: 0, examples: [] };
      combos.set(key, combo);
      combo.texts++;
      if (combo.examples.length < (text.outcome === "passed" ? 1 : EXAMPLES)) combo.examples.push({ page: entry.state ?? entry.page, control: entry.control, text: text.text, where: entry.where });
    }
  }
  const of = (outcome: string) => [...combos.values()].filter((row) => row.outcome === outcome).sort((a, b) => (a.ratio ?? 0) - (b.ratio ?? 0) || a.scheme.localeCompare(b.scheme) || a.trigger.localeCompare(b.trigger));
  const total = (outcome: string): number => of(outcome).reduce((sum, row) => sum + row.texts, 0);
  const coverage = run.states?.hoverCoverage;
  const perScheme = (scheme: string) => {
    const reports = swept.filter((entry) => entry.scheme === scheme).map((entry) => entry.hoverFocus!);
    return { pages: reports.length, linksAndButtonsMeasured: reports.reduce((sum, report) => sum + report.measured, 0), withoutTextOfTheirOwn: reports.reduce((sum, report) => sum + report.withoutText, 0) };
  };
  const probe = coverage?.kinds !== undefined ? { measuredInNarrowWindow: (coverage.narrowPages ?? []).length > 0, measuredInStates: (coverage.states ?? []).filter((state) => state.examined).map((state) => state.state) } : {};
  return {
    examined: true,
    method:
      swept.length > 0
        ? "Op elke pagina is elke link en knop met de muis aangewezen en, los daarvan, met het toetsenbord gefocust, in het lichte en in het donkere kleurenschema, in het standaardvenster. Een link of knop die op meer pagina's op dezelfde plek staat (in de kop, de voet of het menu), is op de eerste pagina gemeten; elke andere is op haar eigen pagina gemeten. Terwijl de aanwijzer of de focus erop stond, is van de tekst erin de kleur gelezen en de achtergrond afgelezen van een schermafbeelding van het venster, zoals bij de meting in rust. `linksAndButtons` telt per schema hoeveel er zijn gemeten en hoeveel geen eigen tekst hebben (een knop met alleen een pictogram: daar valt geen tekst te meten). Daarnaast zijn de links en knoppen die alleen in het smalle venster van 360 pixels of in een toestand uit het sitemodel staan, gemeten bij de proef met aanwijzen, in het lichte schema; die rijen hebben `scheme` licht en noemen de toestand."
        : coverage?.kinds === undefined
          ? "Elke unieke link en knop van de site is één keer met de muis aangewezen en één keer met het toetsenbord gefocust. Terwijl de aanwijzer of de focus erop stond, is van de tekst erin de kleur gelezen en de achtergrond afgelezen van een schermafbeelding van het venster, zoals bij de meting in rust. Een link of knop die op meer pagina's staat, is op de eerste pagina gemeten. Alleen in het lichte kleurenschema en in het standaardvenster."
          : "De links en knoppen van de site zijn ingedeeld in soorten naar uiterlijk en gedrag: dezelfde rol, in hetzelfde paginagebied en hetzelfde onderdeel, met dezelfde grootte binnen een marge, dezelfde kleuren in rust en dezelfde stijlregels bij aanwijzen en focus. Van elke soort zijn er hooguit `perKind` met de muis aangewezen en met het toetsenbord gefocust (`kinds`, `kindsNotExamined`; dat laatste hoort 0 te zijn). Terwijl de aanwijzer of de focus erop stond, is van de tekst erin de kleur gelezen en de achtergrond afgelezen van een schermafbeelding van het venster, zoals bij de meting in rust. Gemeten in het standaardvenster, op één pagina per paginatype in een venster van 360 pixels breed en in elke toestand uit het sitemodel. Alleen in het lichte kleurenschema.",
    schemes: swept.length > 0 ? ["light", "dark"].filter((scheme) => swept.some((entry) => entry.scheme === scheme)) : ["light"],
    ...(notRead.length > 0 ? { notMeasured: notRead } : {}),
    ...(swept.length > 0 ? { linksAndButtons: { light: perScheme("light"), dark: perScheme("dark") } } : {}),
    controlsMeasured: new Set(measured.filter((entry) => !isNotMeasured(entry.texts)).map((entry) => `${entry.scheme}|${entry.state ?? ""}|${entry.viewport ?? ""}|${entry.where}`)).size,
    ...(swept.length === 0 && coverage?.kinds === undefined
      ? coverage
        ? { controlsNotExamined: coverage.notExamined, limit: coverage.limit, notExaminedExamples: coverage.notExaminedExamples }
        : {}
      : coverage?.kinds !== undefined
        ? { kinds: coverage.kinds, perKind: coverage.perKind, kindsNotExamined: coverage.notExamined, ...(coverage.notExamined > 0 ? { limit: coverage.limit, notExaminedExamples: coverage.notExaminedExamples } : {}), ...probe }
        : {}),
    totals: { passed: total("passed"), failed: total("failed"), cantTell: total("cantTell"), exempt: total("exempt") },
    failed: of("failed"),
    cantTell: of("cantTell"),
    lowestPassing: of("passed").slice(0, 8),
  };
}


/** Measured contrast of all visible text, per combination of text colour and painted background. */
export const contrast: Extractor = (run) => {
  if (!run.contrast) return { examined: false, note: "Het contrast is in deze run niet gemeten." };
  const label = new Map(run.pages.map((page) => [page.item.slug, page.label]));
  const combos = new Map<string, { scheme: string; windows: Set<string>; foreground: string; background: string | null; ratio: number | null; required: number; outcome: string; reason: string | null; unevenBackground?: boolean; worstRatio?: number; bestRatio?: number; texts: number; pages: Set<string>; examples: { page: string; text: string; where: string; fontSizePx: number; bold: boolean; worstRatio?: number; bestRatio?: number; lightestBackground?: string; darkestBackground?: string; reason?: string | null }[] }>();
  for (const page of run.contrast) {
    for (const entry of page.measurements) {
      // Text on a photo has a background and ratios of its own: such texts form one row per text colour, with their range.
      const uneven = entry.range !== undefined;
      const reason = uneven ? UNEVEN_BACKGROUND[entry.outcome as "passed" | "failed" | "cantTell"] : entry.reason;
      const key = [page.scheme, entry.outcome, entry.foreground, uneven ? "uneven" : entry.background, entry.required, reason?.replace(/\d+%/, "")].join("|");
      const combo = combos.get(key) ?? { scheme: page.scheme, windows: new Set<string>(), foreground: entry.foreground, background: uneven ? null : entry.background, ratio: entry.ratio, required: entry.required, outcome: entry.outcome, reason, ...(uneven ? { unevenBackground: true } : {}), texts: 0, pages: new Set(), examples: [] };
      // The row shows the text that came closest to the other outcome: the best failure, the narrowest pass.
      if (uneven && entry.ratio !== null && combo.ratio !== null) combo.ratio = entry.outcome === "failed" ? Math.max(combo.ratio, entry.ratio) : Math.min(combo.ratio, entry.ratio);
      combos.set(key, combo);
      combo.texts++;
      // The same colours in the default window and at 320 wide are one row; `windows` says where they were seen.
      combo.windows.add(page.width === undefined ? "standaard" : `${page.width} breed`);
      combo.pages.add(label.get(page.slug) ?? page.slug);
      if (entry.range) {
        // Across the texts of one row: the lowest worst case and the highest best case.
        combo.worstRatio = Math.min(combo.worstRatio ?? Infinity, entry.range.worstRatio);
        combo.bestRatio = Math.max(combo.bestRatio ?? 0, entry.range.bestRatio);
      }
      // Text on a photo differs from place to place, so such a row shows more of its texts.
      if (combo.examples.length < (entry.outcome === "passed" ? 1 : uneven ? EXAMPLES * 3 : EXAMPLES) && !combo.examples.some((example) => example.text === entry.text)) {
        combo.examples.push({ page: label.get(page.slug) ?? page.slug, text: entry.text, where: entry.where, fontSizePx: entry.fontSizePx, bold: entry.bold, ...(entry.range ? { worstRatio: entry.range.worstRatio, bestRatio: entry.range.bestRatio, lightestBackground: entry.range.lightest, darkestBackground: entry.range.darkest, reason: entry.reason } : {}) });
      }
    }
  }
  const cantTellPages = new Set([...combos.values()].filter((combo) => combo.outcome === "cantTell").flatMap((combo) => [...combo.pages]));
  const forCantTell = run.pages.filter((page) => cantTellPages.has(page.label)).slice(0, 12).map((page) => ({ page: page.label, light: `${page.dir}/screenshot-light.png`, ...darkScreenshot(run, page) }));
  const rows = [...combos.values()].map((combo) => ({ ...combo, windows: [...combo.windows].sort().reverse(), pages: pagesText([...combo.pages].sort(), run.pages.length) }));
  const measuredIn = (scheme: string, width: number | null): number => run.contrast!.filter((page) => page.scheme === scheme && (page.width ?? null) === width).length;
  const failuresIn = (measured: { measurements: PageContrastRow[] } | undefined) =>
    (measured?.measurements ?? [])
      .filter((entry) => entry.outcome === "failed" && !(entry as { behindOverlay?: string }).behindOverlay)
      .slice(0, STATE_ISSUES)
      .map((entry) => ({ text: entry.text, foreground: entry.foreground, background: entry.background, ratio: entry.ratio, required: entry.required, where: entry.where }));
  const of = (outcome: string) => rows.filter((row) => row.outcome === outcome).sort((a, b) => (a.ratio ?? a.worstRatio ?? 0) - (b.ratio ?? b.worstRatio ?? 0) || a.scheme.localeCompare(b.scheme) || a.foreground.localeCompare(b.foreground));
  const total = (outcome: string): number => of(outcome).reduce((sum, row) => sum + row.texts, 0);
  return {
    examined: true,
    method: "Van elk zichtbaar stuk tekst is de tekstkleur uit de browser gelezen en de achtergrond afgelezen van de schermafbeelding: de meest voorkomende kleur binnen het vak van de tekst, de pixels van de letters zelf niet meegeteld. Daaruit is de contrastverhouding berekend, naar beneden afgerond op één decimaal. Grote tekst (24 pixels, of 18,66 pixels vet) moet 3:1 halen, andere tekst 4,5:1. Is de tekstkleur niet terug te vinden, dan is er niet gemeten. Is de achtergrond niet egaal (een foto of verloop), dan is er geen ene verhouding maar een slechtste en een beste geval: het contrast tegen de lichtste en tegen de donkerste achtergrondkleur onder de tekst die een wezenlijk deel van het vak beslaat (`worstRatio`, `bestRatio`). Haalt ook het beste geval de eis niet, dan is de uitkomst 'failed'; haalt ook het slechtste geval de eis, dan 'passed'; anders 'cantTell' met beide verhoudingen in `reason`. Gemeten in licht en donker kleurenschema, in de begintoestand van elke pagina, in het standaardvenster en op 320 pixels breed (`windows` per rij, `pagesMeasured`). Kleuren die op beide breedtes voorkomen, staan in één rij. Per toestand uit het sitemodel staat onder `states` wat daar in licht en in donker is gemeten; voor donker is de toestand opnieuw geopend. Onder `hoverAndFocus` staat de tekst van links en knoppen terwijl ze worden aangewezen en terwijl ze focus hebben, onder `chosenOption` de keuze die met pijl omlaag is aangewezen in een open lijst.",
    pagesMeasured: { standardWindow: { light: measuredIn("light", null), dark: measuredIn("dark", null) }, width320: { light: measuredIn("light", SMALLEST_WIDTH), dark: measuredIn("dark", SMALLEST_WIDTH) } },
    states: reachedStates(run).map((state) => ({
      state: state.id,
      viewport: state.viewport ? `${state.viewport.width}x${state.viewport.height}` : null,
      light: state.contrast,
      failedLight: failuresIn(run.stateEvidence?.[state.id]?.contrast),
      ...(state.kind === "blocker"
        ? { dark: "een blokkade heeft eigen donkere toestanden (-dark)" }
        : { dark: state.contrastDark ?? null, failedDark: failuresIn(run.stateEvidence?.[state.id]?.contrastDark), ...(state.contrastDark ? {} : { darkNotMeasuredNl: state.variantsNotReached?.find((entry) => entry.variant.includes("contrastDark"))?.reasonNl ?? "in deze run niet gemeten" }) }),
    })),
    hoverAndFocus: hoverAndFocus(run),
    chosenOption: chosenOptions(run),
    unevenBackgroundsMeasured: run.contrast.some((page) => page.measurements.some((entry) => entry.range !== undefined)),
    pagesExamined: run.pages.length,
    textsExamined: rows.reduce((sum, row) => sum + row.texts, 0),
    totals: { passed: total("passed"), failed: total("failed"), cantTell: total("cantTell"), exempt: total("exempt") },
    failed: of("failed"),
    cantTell: of("cantTell"),
    exempt: of("exempt"),
    lowestPassing: of("passed").slice(0, 8),
    passedCombinations: of("passed").length,
    // The pages the rows under cantTell are about, not one page per page type: those are the pictures a judge needs for them.
    screenshotsForCantTell: forCantTell,
    ...(forCantTell.some((entry) => entry.darkSameAsLight) ? { darkNote: DARK_SAME_AS_LIGHT_NL } : {}),
  };
};

/** The text of the choice the arrow keys go to, in every state with a list of choices open (1.4.3). */
function chosenOptions(run: RunData): Record<string, unknown> {
  const rows = reachedStates(run).flatMap((state) => (run.stateEvidence?.[state.id]?.chosenOption?.measured ?? []).map((row) => ({ state: state.id, row })));
  const notReached = reachedStates(run).flatMap((state) => (state.variantsNotReached ?? []).filter((entry) => entry.variant.startsWith("chosenOption")).map((entry) => ({ state: state.id, scheme: entry.variant.includes("donker") ? "dark" : "light", reasonNl: entry.reasonNl })));
  const notMeasured = [...rows.flatMap(({ state, row }) => (row.reasonNl ? [{ state, scheme: row.scheme, field: row.field, list: row.list, choices: row.choices, presses: row.presses, reasonNl: row.reasonNl }] : [])), ...notReached];
  if (rows.length === 0 && notReached.length === 0) return { examined: false, note: "Geen toestand uit het sitemodel heeft een open lijst met keuzes, of de run is van voor deze meting." };
  const texts = (outcome: string) =>
    rows.flatMap(({ state, row }) =>
      row.texts
        .filter((text) => text.outcome === outcome)
        .map(({ outcome: _outcome, ...text }) => ({ state, scheme: row.scheme, field: row.field, ...text, option: row.chosen ? `${row.chosen.position} van ${row.choices}: ${row.chosen.text}` : null, shownBy: row.shownBy, where: row.chosen?.where ?? row.list })),
    );
  return {
    examined: true,
    method: "In elke toestand met een open lijst met keuzes, zoals de suggesties onder een zoekveld, is op pijl omlaag gedrukt en is het contrast van de aangewezen keuze gemeten, in licht en in donker. Die keuze krijgt vaak een andere kleur, en de focus blijft meestal in het veld: bij aanwijzen en focus (`hoverAndFocus`) is ze dus niet gemeten. `shownBy` zegt hoe de pagina laat zien welke keuze het is.",
    lists: new Set(rows.map(({ state, row }) => `${state}|${row.list}`)).size,
    failed: texts("failed"),
    cantTell: texts("cantTell"),
    passed: texts("passed").length,
    ...(notMeasured.length > 0 ? { notMeasured } : {}),
  };
}

const MAX_FORCED_ROWS = 12;

/**
 * What disappeared from the pages when the browser forced its own colours: boundaries of controls and small drawings.
 * Forced colours are no requirement of WCAG, so these rows are leads for somebody to look at, never findings.
 */
function forcedColours(run: RunData, label: Map<string, string>): Record<string, unknown> {
  const probed = (run.contrast ?? []).flatMap((page) => (page.forced && !("error" in page.forced) ? [{ page: label.get(page.slug) ?? page.slug, forced: page.forced }] : []));
  if (probed.length === 0) return { examined: false, note: "De pagina's zijn in deze run niet met geforceerde kleuren bekeken." };
  const rows = <T extends { tag: string; where: string }>(pick: (forced: (typeof probed)[number]["forced"]) => T[], show: (item: T) => Record<string, unknown>) => {
    const groups = new Map<string, { item: T; pages: Set<string>; count: number }>();
    for (const { page, forced } of probed) {
      for (const item of pick(forced)) {
        const group = groups.get(`${item.tag}|${item.where}`) ?? { item, pages: new Set<string>(), count: 0 };
        groups.set(`${item.tag}|${item.where}`, group);
        group.pages.add(page);
        group.count++;
      }
    }
    const all = [...groups.values()].map((group) => ({ ...show(group.item), occurrences: group.count, pages: pagesText([...group.pages].sort(), run.pages.length), firstPage: [...group.pages].sort()[0] }));
    return { count: all.length, rows: all.slice(0, MAX_FORCED_ROWS) };
  };
  return {
    examined: true,
    status: "Geforceerde kleuren zijn geen eis van WCAG. Wat in die stand verdwijnt, is gemaakt met box-shadow, een achtergrond of een masker, en is een aanwijzing voor 1.4.11, 2.4.7 en 1.4.1 en een open punt: geen bevinding op zich.",
    method: "Elke pagina is in het lichte schema en het standaardvenster opnieuw bekeken met geforceerde kleuren, nagebootst door Chromium. Van elk bedieningselement is de grens voor en na vergeleken (3:1 tegen de omgeving, afgelezen op en net buiten de rand), en van elke kleine tekening of ze nog een tweede kleur heeft. De focusaanduiding is in deze stand niet in de veegronde gemeten: dat doet `loep forced`.",
    pagesExamined: probed.length,
    controlsExamined: probed.reduce((sum, { forced }) => sum + forced.controls, 0),
    drawingsExamined: probed.reduce((sum, { forced }) => sum + forced.drawings, 0),
    boundaryDisappears: rows((forced) => forced.boundaryDisappears, (item) => ({ tag: item.tag, text: item.text, where: item.where, ratioBefore: item.before, ratioForced: item.after, box: item.box })),
    drawingsDisappear: rows((forced) => forced.drawingsDisappear, (item) => ({ tag: item.tag, where: item.where, inControl: item.inControl, controlHasText: item.controlHasText, ratioBefore: item.before, box: item.box })),
  };
}

/**
 * Boundaries, icons and drawings of controls while they are pointed at (WCAG 1.4.11): what does not reach 3:1
 * is a candidate, one row per control, part and colours.
 */
function pointedAtNonText(run: RunData): Record<string, unknown> {
  const rows = run.states?.hoverNonText;
  if (!rows) return { examined: false, note: "Het contrast van rand, vlak en pictogram bij aanwijzen is in deze run niet gemeten." };
  type Candidate = { control: string; part: string; foreground: string | null; background: string | null; ratio: number | null; outcome: string; reason?: string | null; on: string; where: string };
  const candidates = new Map<string, Candidate & { occurrences: number }>();
  const add = (row: (typeof rows)[number], candidate: Omit<Candidate, "control" | "on" | "where">): void => {
    if (candidate.outcome === "duidelijk") return;
    // A slider that is not measured is its own row on every page and in every state: whoever measures it, measures it there.
    const own = candidate.reason && row.boundary?.reason ? [row.state ?? "", row.viewport ?? "", row.page] : [];
    const key = [row.where, candidate.part, candidate.foreground, candidate.background, candidate.outcome, ...own].join("|");
    const known = candidates.get(key);
    if (known) known.occurrences++;
    else {
      const on = row.state ?? (row.viewport ? `${row.page} (smal)` : row.page);
      // A slider of its own row says on which page it is, also in a state: that is where it is measured.
      candidates.set(key, { control: row.control, ...candidate, on: own.length > 0 && row.state ? `${row.state} op ${row.page}` : on, where: row.where, occurrences: 1 });
    }
  };
  const notRead = rows.flatMap((row) => (row.failed ? [{ on: row.state ?? row.page, ...(row.viewport ? { viewport: row.viewport } : {}), control: row.control, where: row.where, reasonNl: row.failed.reasonNl }] : []));
  for (const row of rows) {
    // The boundary stands out when its edge or its fill does: the better of the two is the one shown.
    const edgeWins = (row.boundary?.edgeRatio ?? 0) >= (row.boundary?.fillRatio ?? 0);
    if (row.boundary) add(row, { part: row.boundary.reason ? "schuifregelaar" : row.boundary.thumb ? "knop van de schuif" : edgeWins ? "rand" : "vlak van de knop", foreground: edgeWins ? row.boundary.edge : row.boundary.fill, background: row.boundary.outside, ratio: edgeWins ? row.boundary.edgeRatio : row.boundary.fillRatio, outcome: row.boundary.outcome, ...(row.boundary.reason ? { reason: row.boundary.reason } : {}) });
    if (row.graphic) add(row, { part: "pictogram", foreground: row.graphic.foreground, background: row.graphic.background, ratio: row.graphic.ratio, outcome: row.graphic.outcome });
    for (const shape of row.shapes) add(row, { part: `${shape.part} van de tekening`, foreground: shape.foreground, background: shape.background, ratio: shape.ratio, outcome: shape.outcome, reason: shape.reason });
  }
  const listed = [...candidates.values()].sort((a, b) => (a.ratio ?? 0) - (b.ratio ?? 0) || a.where.localeCompare(b.where));
  return {
    examined: true,
    method: "Bij de proef met aanwijzen is van elk aangewezen bedieningselement, terwijl de muis erboven stond, de rand en het vlak vergeleken met de omgeving, en het pictogram en de lijnen en vlakken van de tekening erin met wat eronder ligt. Wat 3:1 niet haalt, staat hier als kandidaat. Een link zonder eigen rand of vlak valt hierbuiten: verandert bij aanwijzen alleen de kleur van de tekst, dan hoort dat bij 1.4.3. Alleen in het lichte kleurenschema; de rust- en focustoestand staan elders in dit dossier.",
    ...(notRead.length > 0 ? { notMeasured: notRead } : {}),
    controlsMeasured: new Set(rows.filter((row) => !row.failed).map((row) => `${row.state ?? ""}|${row.viewport ?? ""}|${row.where}`)).size,
    candidates: listed.filter((row) => row.outcome === "kandidaat"),
    cantTell: listed.filter((row) => row.outcome === "cantTell"),
  };
}

/** Contrast of control boundaries, small graphics and focus indicators (WCAG 1.4.11). */
export const uiContrast: Extractor = (run) => {
  if (!run.contrast) return { examined: false, note: "Het contrast van bedieningselementen en pictogrammen is in deze run niet gemeten." };
  const label = new Map(run.pages.map((page) => [page.item.slug, page.label]));
  // What was measured: every page in the default window and at 320 wide, and every opened state, each in light and dark.
  type Measured = { scheme: string; seenAt: string; page: string | null; own: string; controls: ControlContrast[]; graphics: GraphicContrast[] };
  const onPages: Measured[] = run.contrast.map((page) => ({ scheme: page.scheme, seenAt: page.width === undefined ? STANDARD_SEEN : `${page.width} breed`, page: label.get(page.slug) ?? page.slug, own: page.slug, controls: page.controls ?? [], graphics: page.graphics ?? [] }));
  // In a state, left out: what lay behind a dialog or another layer (marked when measured), and what the page of the
  // state already had in the same window, by kind, text, region and colours, counted: a page with four such buttons
  // leaves out four in the state, a fifth is new. A place is no identity: a window added to the page shifts paths.
  type Part = { tag: string; text?: string; region: string | null; inControl?: string | null; edge?: string | null; fill?: string | null; outside?: string | null; foreground?: string | null; background?: string | null; box?: { width: number; height: number } };
  const look = (scheme: string, item: Part): string => [scheme, item.tag, (item.text ?? "").slice(0, 30), item.region, item.inControl ?? "", item.edge, item.fill, item.outside, item.foreground, item.background, item.foreground !== undefined && item.box ? `${item.box.width}x${item.box.height}` : ""].join("|");
  const slugOf = new Map(run.pages.map((page) => [page.item.url, page.item.slug]));
  // How often each look is on the page of the state; for a state opened outside the sample, the most any page has it.
  const looksOn = (slug: string | undefined, width: number | undefined): Map<string, number> => {
    const most = new Map<string, number>();
    for (const page of run.contrast!.filter((entry) => entry.width === width && (slug === undefined || entry.slug === slug))) {
      const counts = new Map<string, number>();
      for (const item of [...(page.controls ?? []), ...(page.graphics ?? [])]) counts.set(look(page.scheme, item), (counts.get(look(page.scheme, item)) ?? 0) + 1);
      for (const [key, count] of counts) most.set(key, Math.max(most.get(key) ?? 0, count));
    }
    return most;
  };
  const inStates: Measured[] = reachedStates(run).flatMap((state) => {
    const evidence = run.stateEvidence?.[state.id];
    // A state opened in a narrow window is compared with the page at 320 wide, when that was measured.
    const narrow = state.viewport !== null && state.viewport !== undefined && state.viewport.width <= NARROW_STATE_WIDTH && run.contrast!.some((entry) => entry.width === SMALLEST_WIDTH);
    const onPage = looksOn(state.url ? slugOf.get(state.url) : undefined, narrow ? SMALLEST_WIDTH : undefined);
    const placesOnPage = new Set(run.contrast!.filter((entry) => entry.width === (narrow ? SMALLEST_WIDTH : undefined) && (!state.url || !slugOf.get(state.url) || entry.slug === slugOf.get(state.url))).flatMap((entry) => [...(entry.controls ?? []), ...(entry.graphics ?? [])].map((item) => item.where)));
    const measured = [
      { scheme: "light", contrast: evidence?.contrast },
      { scheme: "dark", contrast: evidence?.contrastDark },
    ];
    return measured.flatMap(({ scheme, contrast }) => {
      if (!contrast) return [];
      const left = new Map(onPage);
      // Of the state items that look like the page's, those at a place the page has go first: what is left is at a new place.
      const own = <T extends Part & { where: string }>(items: T[] | undefined): T[] => {
        const inFront = (items ?? []).filter((item) => !(item as { behindOverlay?: string }).behindOverlay);
        const matched = new Set<T>();
        for (const pass of [true, false])
          for (const item of inFront.filter((entry) => placesOnPage.has(entry.where) === pass)) {
            const remaining = left.get(look(scheme, item)) ?? 0;
            if (remaining === 0) continue;
            left.set(look(scheme, item), remaining - 1);
            matched.add(item);
          }
        return inFront.filter((item) => !matched.has(item));
      };
      return [{ scheme, seenAt: state.id, page: null, own: state.id, controls: own(contrast.controls), graphics: own(contrast.graphics) }];
    });
  });
  // The first state a row was seen in, with the command to open it: a blocker has no recipe of its own.
  const openFirstState = (windows: string[]): Record<string, string | null> => {
    const state = windows.find((seenAt) => seenAt !== STANDARD_SEEN && !seenAt.endsWith(" breed"));
    return state ? { open: openOfState(run, state) } : {};
  };
  const collect = <T extends { outcome: string }>(pick: (entry: Measured) => T[], key: (item: T) => string, show: (item: T) => Record<string, unknown>) => {
    const items = [...onPages, ...inStates].flatMap((entry) =>
      pick(entry).map((item) => {
        // A slider that is not measured is its own row, on every page and in every state.
        const own = item as { reason?: string; where?: string };
        return { item, scheme: entry.scheme, seenAt: entry.seenAt, page: entry.page, id: `${entry.scheme}|${key(item)}${own.reason ? `|${entry.own}|${own.where}` : ""}` };
      }),
    );
    // How often in the default window: the totals of older runs counted only that.
    const standard = new Map<string, number>();
    for (const entry of items) if (entry.seenAt === STANDARD_SEEN) standard.set(entry.id, (standard.get(entry.id) ?? 0) + 1);
    return groupPlaced(items, (entry) => entry.id).map((group) => ({ ...show(group.example.item), outcome: group.example.item.outcome, scheme: group.example.scheme, windows: group.seenAt, ...openFirstState(group.seenAt), occurrences: group.count, standardOccurrences: standard.get(group.example.id) ?? 0, pages: pagesText([...group.pages].sort(), run.pages.length), firstPage: [...group.pages].sort()[0] ?? null }));
  };
  const controls = collect((entry) => entry.controls, (control) => [control.tag, control.text.slice(0, 30), control.region, control.outside, control.edge, control.fill].join("|"), (control) => ({ tag: control.tag, text: control.text, region: control.region, outside: control.outside, edge: control.edge, fill: control.fill, edgeRatio: control.edgeRatio, fillRatio: control.fillRatio, ...(control.reason ? { reason: control.reason } : {}), ...(control.enclosedBy ? { enclosedBy: control.enclosedBy } : {}), ...(control.thumb ? { thumb: control.thumb } : {}), box: control.box, where: control.where }));
  const graphics = collect((entry) => entry.graphics, (graphic) => [graphic.tag, graphic.inControl, graphic.region, graphic.background, graphic.foreground, `${graphic.box.width}x${graphic.box.height}`].join("|"), (graphic) => ({ tag: graphic.tag, size: `${graphic.box.width}x${graphic.box.height}`, region: graphic.region, inControl: graphic.inControl, controlHasText: graphic.controlHasText, background: graphic.background, foreground: graphic.foreground, ratio: graphic.ratio, box: graphic.box, where: graphic.where }));
  // Focus indicators in light and dark on the pages, and in light in the narrow window and in each opened state.
  const stops = groupPlaced(
    placedStops(run).filter((item) => item.stop.indicatorRatio !== undefined && item.stop.indicatorRatio !== null),
    (item) => `${item.scheme}|${item.stop.tag}|${item.stop.region}|${item.stop.indicatorColour}|${item.stop.indicatorOver}`,
  ).map((entry) => {
    const stop = entry.example.stop;
    return { scheme: entry.example.scheme, tag: stop.tag, name: axName(stop) || stop.text.slice(0, 50), region: stop.region, indicatorColour: stop.indicatorColour, drawnOver: stop.indicatorOver, ratio: stop.indicatorRatio, pixelShare: stop.focusPixelShare, ...(stop.indicatorOn ? { indicatorOn: stop.indicatorOn } : {}), occurrences: entry.count, pages: pagesText(entry.pages, run.pages.length), seenAt: entry.seenAt, screenshot: entry.example.screenshot, ...(entry.example.page === null ? { open: openOfState(run, entry.example.seenAt) } : {}), ...(entry.firstAt.length > 1 ? { elsewhere: entry.firstAt.slice(1, 1 + ELSEWHERE).map((item) => ({ seenAt: item.seenAt, screenshot: item.screenshot, ...(item.page === null ? { open: openOfState(run, item.seenAt) } : {}) })), ...(entry.firstAt.length - 1 > ELSEWHERE ? { elsewhereCount: entry.firstAt.length - 1 } : {}) } : {}) };
  });
  const tally = (rows: { outcome: string; occurrences: number; standardOccurrences: number }[], count: "occurrences" | "standardOccurrences") => Object.fromEntries(["duidelijk", "kandidaat", "tekstlink", "cantTell"].map((outcome) => [outcome, rows.filter((row) => row.outcome === outcome).reduce((sum, row) => sum + row[count], 0)]));
  const shown = <T extends { standardOccurrences: number }>(rows: T[]) => rows.map(({ standardOccurrences: _standard, ...row }) => row);
  return {
    examined: true,
    method: "Van elk zichtbaar bedieningselement is op de schermafbeelding de kleur van de rand, van de vulling en van de omgeving afgelezen. Haalt de rand of de vulling 3:1 tegen de omgeving, dan is de begrenzing 'duidelijk'; anders is het een 'kandidaat' die bekeken moet worden. Heeft een invoerveld zelf geen duidelijke rand, dan is ook het vak gemeten dat er direct omheen staat en alleen bij dit veld hoort; `enclosedBy` noemt dat vak als het de begrenzing toont. Een link zonder eigen rand of vlak telt als 'tekstlink': die herken je aan de tekst. Een schuifregelaar van de browser is niet gemeten (`reason`): meet zijn knop zelf met `contrast <ref> --between`. Van een schuifregelaar die de pagina zelf tekent, is de knop gemeten en niet het vak: loep verschuift de waarde een stap met een pijltjestoets en terug, en het onderdeel dat meeschuift is de knop (`thumb`). De knop is getekend met en zonder dat onderdeel; de pixels die verschillen zijn de knop, wat er net buiten ligt zijn de kleuren die hij raakt (`thumb.adjacent`). `outside` is daarvan de kleur waartegen de knop het minst afsteekt. Blijkt niet welk onderdeel de knop is, of tekent het niets, dan is de uitkomst `cantTell` met de reden in `reason`, en zijn de kleuren die van het vak. Een begrenzing is niet verplicht: het criterium vraagt 3:1 alleen voor wat nodig is om het element te herkennen. Van kleine afbeeldingen en pictogrammen is de kleur die het meest afsteekt vergeleken met de achtergrond. Van de focusaanduiding is de kleur van wat er bij focus bij kwam vergeleken met wat eronder zat. Alle verhoudingen zijn naar beneden afgerond. Gemeten in licht en donker, in het standaardvenster, op 320 pixels breed en in elke geopende toestand uit het sitemodel; `windows` zegt per rij waar dezelfde kleuren voorkwamen (`standaard`, `320 breed` of de naam van een toestand). In een toestand staat niet wat achter een venster of andere laag lag, en niet wat de pagina van de toestand in hetzelfde venster al had, geteld naar soort, tekst, gebied en kleuren. `totals` telt het standaardvenster, zoals voorheen; `totalsAllWindows` telt alle vensters en toestanden samen. Een rij die in een toestand is gezien, heeft `open` voor de eerste toestand: wat je achter `loep open` zet om er te komen. De focusaanduiding is ook gemeten in het venster van 360 pixels breed en in elke toestand, alleen in licht (`seenAt` per rij, `elsewhere` met de uitsnede van de andere plekken).",
    pagesExamined: run.pages.length,
    statesMeasured: { light: inStates.filter((entry) => entry.scheme === "light").length, dark: inStates.filter((entry) => entry.scheme === "dark").length },
    controls: { totals: tally(controls, "standardOccurrences"), totalsAllWindows: tally(controls, "occurrences"), candidates: shown(controls.filter((row) => row.outcome === "kandidaat" || row.outcome === "cantTell")), clearExamples: shown(controls.filter((row) => row.outcome === "duidelijk").slice(0, 6)) },
    graphics: { totals: tally(graphics, "standardOccurrences"), totalsAllWindows: tally(graphics, "occurrences"), candidates: shown(graphics.filter((row) => row.outcome !== "duidelijk")), clearExamples: shown(graphics.filter((row) => row.outcome === "duidelijk").slice(0, 6)) },
    pointedAt: pointedAtNonText(run),
    focusIndicators: { examined: stops.length > 0, darkSchemeExamined: run.pages.every((page) => page.tabwalkDark !== null), below3to1: stops.filter((stop) => (stop.ratio ?? 0) < 3), lowestPassing: stops.filter((stop) => (stop.ratio ?? 0) >= 3).sort((a, b) => (a.ratio ?? 0) - (b.ratio ?? 0)).slice(0, 8), combinations: stops.length },
    forcedColours: forcedColours(run, label),
  };
};

/** Does focus alone ever change the context: by Tab, or by arrow keys inside a list or menu (WCAG 3.2.1). */
export const focusChanges: Extractor = (run) => ({
  pagesExamined: run.pages.length,
  tabWalk: {
    method: "Na elke Tab-stop is gecontroleerd of het adres van de pagina gelijk bleef. De wandeling stopt met 'navigated-on-focus' als dat niet zo is. Zo is gelopen in het standaardvenster, in het venster van 360 pixels breed en in elke geopende toestand uit het sitemodel; `seenAt` zegt per rij in welke (`standaard`, `360 breed` of de naam van een toestand). Een element dat de focus weghaalt zodra het die krijgt, staat in `keyboard.focusThrownAwayBy`.",
    stopsExamined: run.pages.reduce((sum, page) => sum + page.tabwalk.stopCount, 0),
    stopsExaminedElsewhere: { narrowWindow: run.pages.reduce((sum, page) => sum + (page.tabwalkNarrow?.stopCount ?? 0), 0), states: reachedStates(run).reduce((sum, state) => sum + (run.stateEvidence?.[state.id]?.tabwalk?.stopCount ?? 0), 0) },
    pagesWhereFocusNavigated: [
      ...run.pages.flatMap((page) =>
        [
          { walk: page.tabwalk, seenAt: STANDARD_SEEN },
          { walk: page.tabwalkNarrow, seenAt: NARROW_SEEN },
        ].flatMap(({ walk, seenAt }) => (walk?.outcome === "navigated-on-focus" && walk.stops.length > 0 ? [{ page: page.label, seenAt, at: where(walk.stops.at(-1)!) }] : [])),
      ),
      // A walk that navigated left the state, so the state is not asked to be open still. A stop the default walk of the same page had is a row of that page.
      ...reachedStates(run).flatMap((state) => {
        const walk = run.stateEvidence?.[state.id]?.tabwalk;
        if (walk?.outcome !== "navigated-on-focus" || walk.stops.length === 0) return [];
        const page = pageOfState(run, state);
        const last = walk.stops.at(-1)!;
        if (withoutPageStops([last], pageWalksOfState(run, state).flatMap((own) => own.stops)).length === 0) return [];
        return [{ page: page?.label ?? state.url, seenAt: state.id, open: openCommand(state, run), at: where(last) }];
      }),
    ],
  },
  arrowKeys: run.states?.arrowFocus
    ? {
        examined: true,
        method: "Elke reeks elementen die met de pijltjestoetsen focus krijgt, is opnieuw doorlopen. Na elke toetsaanslag is gecontroleerd of het adres en het aantal open vensters gelijk bleven.",
        listsExamined: run.states.arrowFocus.length,
        elementsFocused: run.states.arrowFocus.reduce((sum, entry) => sum + entry.steps, 0),
        contextChanges: run.states.arrowFocus.filter((entry) => entry.contextChange !== null && !isNotMeasured(entry.contextChange)),
        // Walks of which it could not be told whether the context changed, with why.
        notMeasured: run.states.arrowFocus.flatMap(({ contextChange, ...entry }) => (isNotMeasured(contextChange) ? [{ ...entry, reasonNl: contextChange.reasonNl }] : [])),
        // Lists and menus that only exist in a state of the site model, such as an opened menu; a row with `state` was walked there.
        inStates: inStatesSummary(run, run.states.arrowFocusInStates, (row) => row.walks > 0),
        ...blockedStepsField(run, ["arrows"]),
      }
    : { examined: false, note: "Niet gemeten of focus via de pijltjestoetsen de context verandert." },
});

/** Checkboxes, switches, radio buttons and select lists after their value was changed. */
export const settings: Extractor = (run) =>
  run.states?.settings
    ? {
        examined: true,
        method: "Elk soort selectievakje, schakelaar, keuzerondje en keuzelijst is één keer gewijzigd: met de spatiebalk, of door een andere optie te kiezen. Vastgelegd is wat de toegankelijkheidsboom vóór en na meldt, en of het adres of het aantal open vensters veranderde. Dat is gedaan op de pagina zelf, in elke dialoog die de proef kon openen (openedVia), ook in een dialoog die alleen op een smal scherm opent (viewport: smal), en in elke toestand van het sitemodel voor wat daar nieuw was (state).",
        controlsExamined: run.states.settings.length,
        inStates: inStatesSummary(run, run.states.formsInStates, (row) => row.settings > 0),
        stateNotReported: run.states.settings.filter((entry) => !entry.stateChanged),
        contextChanged: run.states.settings.filter((entry) => entry.contextChange !== null),
        examples: run.states.settings.filter((entry) => entry.stateChanged && entry.contextChange === null).slice(0, 12),
        ...blockedStepsField(run, ["forms"]),
      }
    : { examined: false, note: "Niet gemeten wat er gebeurt als de waarde van een selectievakje, schakelaar of keuzelijst verandert." };

type Named = { tag: string; path: string[]; text: string; visible: boolean; region: string | null; ax?: { name: string | null; role: string | null; ignored: boolean } | null; coveredText?: string | null; labelText?: string | null; type?: string | null };

/**
 * The visible text of every link and control next to its accessible name (WCAG 2.5.3), in
 * the default window, at 320 wide and in each state of the model. Nothing is judged: the
 * rows say whether the one is found in the other as written.
 */
export const labelInName: Extractor = (run) => {
  const field = (element: Named): boolean => ["select", "textarea"].includes(element.tag) || (element.tag === "input" && !["submit", "button", "reset", "image"].includes(element.type ?? ""));
  // What a sighted user reads as the label: the element's own text, the card a link is stretched over, or the label of a field.
  const shown = (element: Named): string => (field(element) ? (element.labelText ?? "") : element.text || element.coveredText || "").replace(/\s+/g, " ").trim();
  const relation = (element: Named): string => {
    const [text, name] = [norm(shown(element)), norm(axName(element as never))];
    if (!name) return "noName";
    if (!text) return "noVisibleText";
    return text === name ? "equal" : name.includes(text) ? "contained" : "notContained";
  };
  const rows = new Map<string, { kind: string; tag: string; role: string | null; visibleText: string; accessibleName: string; relation: string; region: string | null; views: Set<string>; pages: Set<string>; occurrences: number; where: string }>();
  const examined: { view: string; page: string | null; elements: number }[] = [];
  const take = (view: string, page: string | null, links: Named[] | undefined, controls: Named[] | undefined): void => {
    const elements = [...(links ?? []).map((link) => ({ kind: "link", element: link })), ...(controls ?? []).map((control) => ({ kind: "control", element: control }))].filter(({ element }) => element.visible && !element.ax?.ignored);
    examined.push({ view, page, elements: elements.length });
    for (const { kind, element } of elements) {
      const key = [kind, element.tag, norm(axName(element as never)), norm(shown(element)), element.region].join("|");
      const row = rows.get(key) ?? { kind, tag: element.tag, role: element.ax?.role ?? null, visibleText: shown(element).slice(0, 120), accessibleName: axName(element as never).slice(0, 160), relation: relation(element), region: element.region, views: new Set<string>(), pages: new Set<string>(), occurrences: 0, where: where(element) };
      rows.set(key, row);
      row.views.add(view);
      if (page) row.pages.add(page);
      row.occurrences++;
    }
  };
  const labelOf = (url: string | null): string | null => run.pages.find((page) => page.item.url === url)?.label ?? null;
  for (const page of run.pages) take("standaard", page.label, page.facts.links, page.facts.controls);
  for (const page of run.pages) if (page.smallest) take("320 breed", page.label, page.smallest.links, page.smallest.controls);
  for (const state of reachedStates(run)) {
    const evidence = run.stateEvidence?.[state.id];
    if (evidence?.facts) take(state.id, labelOf(state.url), evidence.facts.links, evidence.facts.controls);
  }
  const listed = [...rows.values()].map((row) => ({ ...row, views: [...row.views], pages: pagesText([...row.pages].sort(), run.pages.length) }));
  const of = (kind: string) => listed.filter((row) => row.relation === kind).sort((a, b) => a.accessibleName.localeCompare(b.accessibleName));
  const count = (view: string): { pages: number; elements: number } => ({ pages: examined.filter((entry) => entry.view === view).length, elements: examined.filter((entry) => entry.view === view).reduce((sum, entry) => sum + entry.elements, 0) });
  return {
    method: "Van elke zichtbare link en elk zichtbaar bedieningselement is de zichtbare tekst naast de toegankelijke naam gezet: de eigen tekst van het element, bij een link die over een kaart is gespannen de tekst van die kaart, bij een invoerveld de tekst van het label. Vergeleken is zonder hoofdletters en met witruimte samengevoegd: `equal` (gelijk), `contained` (de zichtbare tekst staat letterlijk in de naam), `notContained` (staat er niet letterlijk in), `noVisibleText` (geen tekst gevonden: een pictogram of afbeelding, kijk zelf) en `noName`. Tekst in een afbeelding is niet gelezen. Gedaan in het standaardvenster, op 320 pixels breed en in elke toestand uit het sitemodel; `views` zegt per rij waar het element zo voorkwam. Een verschil in leestekens of een afgebroken woord geeft `notContained`: beoordeel die rijen zelf.",
    examined: { standardWindow: count("standaard"), width320: run.pages.some((page) => page.smallest) ? count("320 breed") : { examined: false, note: "Op 320 pixels breed is in deze run niet vergeleken." }, states: examined.filter((entry) => entry.view !== "standaard" && entry.view !== "320 breed").map((entry) => ({ state: entry.view, capturedOn: entry.page, elements: entry.elements })) },
    uniqueElements: listed.length,
    totals: Object.fromEntries(["equal", "contained", "notContained", "noVisibleText", "noName"].map((kind) => [kind, of(kind).length])),
    notContained: of("notContained"),
    noVisibleText: of("noVisibleText").map(({ visibleText: _text, relation: _relation, ...row }) => row),
    noName: of("noName").map(({ accessibleName: _name, relation: _relation, ...row }) => row),
    contained: of("contained").map(({ kind, tag, visibleText, accessibleName, views, pages }) => ({ kind, tag, visibleText, accessibleName, views, pages })),
    // Visible text and name are the same: the text once, with where it was seen when that is not everywhere.
    equal: of("equal").map((row) => (row.views.length === 1 && row.views[0] !== "standaard" ? `${row.visibleText} [${row.kind}, alleen ${row.views[0]}]` : `${row.visibleText} [${row.kind}]`)),
  };
};

type Order = NonNullable<PageData["order"]>;
const ORDER_ROWS = 30;

/** The places where the code and the screen disagree on one order measurement, grouped over the pages or states it was made on. */
function orderTable(sources: { label: string; order: Order }[], total: number): Record<string, unknown> {
  const of = { pages: sources.map((source) => ({ label: source.label })) } as unknown as RunData;
  const pick = <T>(select: (order: Order) => T[]) => (page: PageData) => select(sources.find((source) => source.label === page.label)!.order);
  const moved = (select: (order: Order) => (Order["cssOrder"][number] | Order["reversed"][number] | Order["positioned"][number])[], detail: (item: never) => Record<string, unknown>) =>
    group(of, pick(select), (item) => `${item.path.join(" >>> ")}|${item.text}`).slice(0, ORDER_ROWS).map((entry) => ({ tag: entry.example.tag, text: entry.example.text, region: entry.example.region, ...detail(entry.example as never), on: pagesText(entry.pages, total), where: entry.example.path.join(" >>> ") }));
  const jumps = group(of, (page) => {
    const order = sources.find((source) => source.label === page.label)!.order;
    return order.jumps.map((jump) => ({ jump, from: order.sequence[jump.from - 1], to: order.sequence[jump.to - 1] }));
  }, (row) => `${row.from?.path.join(" >>> ")}|${row.to?.path.join(" >>> ")}|${row.jump.direction}`)
    .slice(0, ORDER_ROWS)
    .map((entry) => ({ direction: entry.example.jump.direction, from: entry.example.from ? `${entry.example.from.kind} ${entry.example.from.tag} "${entry.example.from.text}"` : null, to: entry.example.to ? `${entry.example.to.kind} ${entry.example.to.tag} "${entry.example.to.text}"` : null, on: pagesText(entry.pages, total), where: entry.example.to?.path.join(" >>> ") ?? null }));
  return {
    measured: sources.length,
    perPlace: sources.map((source) => ({ on: source.label, controlsAndHeadings: source.order.sequence.length, jumps: source.order.jumps.length, cssOrder: source.order.cssOrder.length, reversed: source.order.reversed.length, positioned: source.order.positioned.length, positiveTabindex: source.order.positiveTabindex.length })),
    jumps,
    cssOrder: moved((order) => order.cssOrder, (item: Order["cssOrder"][number]) => ({ order: item.order })),
    reversed: moved((order) => order.reversed, (item: Order["reversed"][number]) => ({ flexDirection: item.flexDirection, flexWrap: item.flexWrap })),
    positioned: moved((order) => order.positioned, (item: Order["positioned"][number]) => ({ position: item.position })),
  };
}

/** What of the page is still read behind a layer over (nearly) the whole window, in every state of the site model (WCAG 1.3.2). */
function behindLayers(run: RunData): Record<string, unknown> {
  const states = reachedStates(run).flatMap((state) => {
    const order = run.stateEvidence?.[state.id]?.order;
    return order?.behind === undefined ? [] : [{ state, order }];
  });
  if (states.length === 0) return { examined: false, note: "In deze run is niet gemeten wat er achter een laag over het hele venster ligt (de run is ouder dan de meting, of er is geen sitemodel)." };
  const rows: Record<string, unknown>[] = [];
  const closedOff: string[] = [];
  const notMeasured: Record<string, unknown>[] = [];
  let layers = 0;
  for (const { state, order } of states) {
    const take = (found: BehindLayer | null | NotMeasured): void => {
      if (found === null) return;
      if (isNotMeasured(found)) return void notMeasured.push({ state: state.id, reasonNl: found.reasonNl });
      layers++;
      const viewport = `${found.viewport.width}x${found.viewport.height}`;
      if (found.behind.exposed.text + found.behind.exposed.controls === 0) return void closedOff.push(`${state.id} (${viewport})`);
      rows.push({
        state: state.id,
        page: run.pages.find((page) => page.item.url === state.url)?.label ?? null,
        viewport,
        layer: `${found.layer.tag} "${found.layer.ariaLabel ?? found.layer.text.slice(0, 60)}"`,
        coversShareOfWindow: found.share,
        solidShareOfWindow: found.solidShare,
        ariaModal: found.ariaModal,
        focusInLayer: found.focusInLayer,
        button: found.button ? `${found.button.tag} "${found.button.text}"` : null,
        stillReadBehind: found.behind.exposed,
        closedOffBehind: found.behind.closedOff,
        readBetweenButtonAndLayer: found.betweenButtonAndLayer,
        readInTheMiddleOfLayer: found.amongLayer,
        breaksSequence: breaksSequence(found),
        examples: found.examples.map((item) => `${item.text}${item.region ? ` [${item.region}]` : ""}`),
        where: where(found.layer),
      });
    };
    take(order.behind!);
    const narrow = order.behindNarrow;
    if (narrow === undefined) continue;
    if (isNotMeasured(narrow)) take(narrow);
    else if (narrow.stateStillReached === false) notMeasured.push({ state: state.id, reasonNl: "de toestand sloot toen het venster 360 pixels breed werd; op die breedte is dit niet gemeten" });
    else take(narrow.behind);
  }
  return {
    examined: true,
    method:
      "In elke toestand uit het sitemodel, in het venster van de toestand en op 360 pixels breed, is gekeken of iets minstens 80% van het venster bedekt, zoals een menu op een telefoon. Zo ja, dan is geteld wat van de pagina daarachter ligt en niet te zien is: `stillReadBehind` leest hulpsoftware nog voor (stukken tekst en bedieningselementen), `closedOffBehind` is afgesloten met `inert`, `aria-hidden` of een modale dialoog van de browser. `solidShareOfWindow` is het deel waar de pagina niet doorheen schijnt. `readBetweenButtonAndLayer` telt de tekst die hulpsoftware leest tussen de knop die de laag opende en de laag; `null` als die knop niet vaststaat. `readInTheMiddleOfLayer` telt wat midden in de laag wordt gelezen. `breaksSequence` is waar als een van die twee boven nul is, de laag niets laat doorschijnen, geen `aria-modal` heeft en de focus bij het openen niet de laag in ging (dat laatste telt niet voor tekst midden in de laag).",
    statesExamined: states.length,
    layersOverTheWindow: layers,
    rows,
    ...(closedOff.length > 0 ? { pageClosedOffIn: closedOff } : {}),
    ...(notMeasured.length > 0 ? { notMeasured } : {}),
  };
}

/**
 * The order of the code against the order on screen (WCAG 1.3.2), on every page in the default
 * window and at 320 pixels wide and in every state of the site model, and text laid out with
 * spaces or hard line breaks. Candidates for a reviewer, not findings.
 */
export const readingOrder: Extractor = (run) => {
  const wide = run.pages.filter((page) => page.order).map((page) => ({ label: page.label, order: page.order! }));
  const narrow = run.pages.filter((page) => page.order320).map((page) => ({ label: page.label, order: page.order320! }));
  const states = reachedStates(run).filter((state) => run.stateEvidence?.[state.id]?.order).map((state) => ({ label: state.id, order: run.stateEvidence![state.id]!.order! }));
  const spaced = run.pages.filter((page) => page.spacedText);
  return {
    method: "Op elke pagina is de volgorde van de code naast de plek op het scherm gelegd, in het standaardvenster van 1280 pixels en op 320 pixels breed, en in elke toestand uit het sitemodel, zoals `loep order` dat doet. `jumps` is een plek waar het volgende bedieningselement of de volgende kop in de code op het scherm hoger of links van de vorige staat; `cssOrder`, `reversed` en `positioned` zijn elementen die CSS van hun plek in de code haalt (de eigenschap order, een omgedraaide flex-richting, absolute of vaste plaatsing). Elke rij is een kandidaat: een sprong bij kolommen of een vastgezette knop hoort er vaak bij. `on` zegt op welke pagina's of in welke toestanden de rij voorkwam; `perPlace` geeft de tellingen per pagina of toestand. Onder `spacedText` staat tekst die met spaties of harde regeleinden is opgemaakt in plaats van met opmaak: een woord met losse letters, en regels met kolommen van meer spaties, tabs of harde spaties, of tussen regeleinden. Tekst in code (`inCode`) is daar meestal bedoeld.",
    wide: wide.length > 0 ? { examined: true, ...orderTable(wide, run.pages.length) } : { examined: false, note: "De volgorde is in deze run niet per pagina gemeten." },
    at320: narrow.length > 0 ? { examined: true, ...orderTable(narrow, run.pages.length) } : { examined: false, note: "De volgorde is in deze run niet op 320 pixels breed gemeten." },
    states: states.length > 0 ? { examined: true, ...orderTable(states, states.length) } : { examined: false, note: run.siteModel ? "De volgorde is in deze run niet in de toestanden van het sitemodel gemeten." : "Deze run heeft geen sitemodel." },
    behindLayers: behindLayers(run),
    spacedText:
      spaced.length > 0
        ? {
            examined: true,
            pagesSearched: spaced.length,
            candidates: group({ ...run, pages: spaced }, (page) => page.spacedText!.candidates, (item) => `${item.path.join(" >>> ")}|${item.lines.join("|")}`).map((entry) => ({ kind: entry.example.kind, tag: entry.example.tag, inCode: entry.example.inCode, lines: entry.example.lines, region: entry.example.region, pages: pagesText(entry.pages, spaced.length), where: entry.example.path.join(" >>> ") })),
          }
        : { examined: false, note: "In deze run is niet gezocht naar tekst die met spaties of harde regeleinden is uitgelijnd." },
  };
};

/**
 * The criteria whose procedure reads each state section. Another criterion does not get the section: it pays
 * for the tokens without a step that reads them.
 */
const STATE_SECTION_READERS: Record<string, Set<string>> = {
  controls: new Set(["1.1.1", "1.3.1", "1.3.5", "1.4.1", "2.1.4", "2.4.6", "2.5.7", "3.3.2", "4.1.2"]),
  links: new Set(["1.4.1", "2.1.4", "2.4.4", "4.1.2"]),
  forms: new Set(["1.3.1", "1.3.5", "2.4.6", "3.3.2"]),
  headings: new Set(["1.3.1", "2.4.6"]),
  landmarks: new Set(["1.3.1"]),
  tables: new Set(["1.3.1"]),
  language: new Set(["3.1.2"]),
  keyShortcuts: new Set(["2.1.4"]),
  pointer: new Set(["2.5.1", "2.5.2", "2.5.4", "2.5.7"]),
  keyboard: new Set(["2.1.1"]),
};

/** Whether the dossier of a criterion gets the state section of an extractor. Without a criterion (a direct call), it does. */
const readsStates = (section: string, criterion: string | undefined): boolean => criterion === undefined || STATE_SECTION_READERS[section]!.has(criterion);
/** Whether the dossier of a criterion has a state section among these extractors: then it says once how states are compared. */
export const readsAnyStateSection = (criterion: string, evidence: string[]): boolean => evidence.some((name) => STATE_SECTION_READERS[name]?.has(criterion) ?? false);

/** A state section: the rows, or why there are none to give; undefined for a criterion whose procedure does not read it. */
function inStatesSection(run: RunData, criterion: string | undefined, section: string, rows: () => Record<string, unknown>): Record<string, unknown> | undefined {
  if (!readsStates(section, criterion)) return undefined;
  const notExamined = statesNotExaminedNl(run);
  return notExamined ? { examined: false, note: notExamined } : { examined: true, statesExamined: statesWithFacts(run).length, ...rows() };
}

/** Rows of one structure candidate in the states, at most. */
const MAX_STRUCTURE_ROWS = 30;

type HeadingFact = Facts["headings"][number];
const visibleHeadings = (facts: Facts): HeadingFact[] => facts.headings.filter((heading) => heading.visible && !heading.ax?.ignored);
const headingShown = (heading: { level: number | null; text: string }): string => `h${heading.level ?? "?"} ${heading.text.slice(0, 70)}`;

type StructureItem = { tag: string; text: string; region: string | null; path: string[] } & Record<string, unknown>;
/** Each kind of structure candidate as the page section shows it, so that the rows read the same. */
const STRUCTURE_ROWS: Record<string, (item: StructureItem) => Record<string, unknown>> = {
  beforeHeading: (item) => ({ heading: headingShown(item as never), before: item.before, block: (item.block as string[]).join(" >>> "), region: item.region }),
  headingsWithoutContent: (item) => ({ heading: headingShown(item as never), nextHeading: item.nextHeading, linksOrButtonsAfter: item.controlsAfter, textBeforeInSameBlock: item.before, region: item.region }),
  cardTitlesAtSectionLevel: (item) => ({ sectionHeading: `h${item.level ?? "?"} ${String(item.sectionHeading).slice(0, 70)}`, cardTitle: headingShown(item as never), region: item.region }),
  boldLeads: (item) => ({ tag: item.tag, boldText: item.text, kind: BOLD_KIND_NL[item.kind as keyof typeof BOLD_KIND_NL], followedBy: item.followedBy, region: item.region }),
  dashLines: (item) => ({ tag: item.tag, firstLine: item.text, linesStartingWithDash: item.lineCount, lines: item.lines, region: item.region }),
};

/**
 * Headings and structure candidates that only an opened state showed: the heading of a dialog, a step of a
 * process, bold lines in an opened disclosure. Each heading with the one before it in that state, so a
 * skipped level can be seen without the whole outline.
 */
function headingsInStates(run: RunData, criterion: string | undefined): Record<string, unknown> | undefined {
  return inStatesSection(run, criterion, "headings", () => {
    const withPrevious = (facts: Facts) => visibleHeadings(facts).map((heading, index, all) => ({ heading, previous: all[index - 1] ?? null }));
    const headingRows = newInStates(run, { pick: withPrevious, all: (facts) => facts.headings.map((heading) => ({ heading, previous: null })), element: (entry) => entry.heading }).map((row) => {
      const { heading, previous } = row.item;
      const skipped = previous !== null && heading.level !== null && previous.level !== null && heading.level > previous.level + 1;
      return { heading: headingShown(heading), previousHeadingInState: previous ? headingShown(previous) : null, ...(skipped ? { skippedLevel: `h${previous.level} -> h${heading.level}` } : {}), ...(!norm(axName(heading) || heading.text) ? { emptyHeading: true } : {}), region: heading.region, occurrences: row.count, ...seenWhere(row), where: where(heading) };
    });
    const candidates = Object.fromEntries(
      Object.entries(STRUCTURE_ROWS).flatMap(([kind, show]) => {
        const rows = newInStates(run, { pick: (facts: Facts) => (facts.structure?.[kind as keyof StructureCandidates] ?? []) as StructureItem[] }).map((row) => ({ ...show(row.item), occurrences: row.count, ...seenWhere(row), where: where(row.item) }));
        return [[kind, rows.slice(0, MAX_STRUCTURE_ROWS)], ...(rows.length > MAX_STRUCTURE_ROWS ? [[`${kind}LeftOut`, rows.length - MAX_STRUCTURE_ROWS]] : [])];
      }),
    );
    return {
      method: `${STATES_SEE_NL} \`previousHeadingInState\` is de zichtbare kop die er in die toestand vóór stond; \`skippedLevel\` staat er als daartussen een niveau ontbreekt. Onder \`candidates\` staan dezelfde soorten kandidaten als bij de pagina's (\`contentBeforeHeading\` en \`candidates\` daar), met dezelfde velden, alleen die de pagina niet had, hooguit ${MAX_STRUCTURE_ROWS} per soort.`,
      headings: headingRows,
      candidates: { ...candidates, structureRecorded: statesWithFacts(run).every((state) => run.stateEvidence![state.id]!.facts!.structure !== undefined) },
    };
  });
}

/** The landmarks that assistive technology gets: those the tree hides behind an open dialog do not count. */
const landmarksShown = (facts: Facts): string => landmarkSignature({ ...facts, landmarks: facts.landmarks.filter((landmark) => !landmark.ax?.ignored) });
export const landmarkSignature = (facts: Facts): string => facts.landmarks.map((landmark) => `${landmark.ax?.role ?? landmark.tag}${axName(landmark) ? ` "${axName(landmark)}"` : ""}`).join(" | ");

/** The sets of landmarks of the opened states that differ from the page each was opened on. */
function landmarksInStates(run: RunData, criterion: string | undefined): Record<string, unknown> | undefined {
  return inStatesSection(run, criterion, "landmarks", () => {
    const rows = newValuesInStates(run, (facts) => [landmarksShown(facts)], (signature) => signature);
    const narrow = new Set(statesWithFacts(run).filter((state) => state.viewport && state.viewport.width <= NARROW_STATE_WIDTH).map((state) => state.id));
    return {
      method: `Vergeleken is de hele reeks oriëntatiepunten die hulpsoftware in de toestand krijgt met die van de pagina in het standaardvenster; wat de boom achter een open dialoog verbergt, telt niet mee. Alleen een andere reeks staat in \`variants\`. Een toestand in een smal venster (\`narrowWindow\`) is vergeleken met het brede venster, want van het smalle venster van een pagina zijn geen oriëntatiepunten vastgelegd: een navigatie die daar achter een menuknop zit, ontbreekt dus ook zonder fout. Een toestand waarin hulpsoftware geen enkel oriëntatiepunt kreeg, zoals een modale dialoog of een ingesloten venster, staat alleen in \`statesWithoutLandmarks\`: dat is te verwachten en geen bevinding. ${STATES_SEE_NL}`,
      variants: rows.filter((row) => row.item !== "").map((row) => ({ landmarks: row.item.split(" | "), ...(row.states.every((id) => narrow.has(id)) ? { narrowWindow: true } : {}), ...seenWhere(row) })),
      statesWithoutLandmarks: rows.filter((row) => row.item === "").flatMap((row) => row.states),
    };
  });
}

/** Tables that only an opened state showed, such as the table in an opened tooltip or step. */
function tablesInStates(run: RunData, criterion: string | undefined): Record<string, unknown> | undefined {
  return inStatesSection(run, criterion, "tables", () => ({
    method: STATES_SEE_NL,
    tables: newInStates(run, { pick: (facts) => facts.tables.filter((table) => table.visible), all: (facts) => facts.tables }).map((row) => ({ caption: row.item.caption, headerCells: row.item.headerCells, rows: row.item.rows, ...(row.item.columns !== undefined ? { columns: row.item.columns } : {}), text: row.item.text.slice(0, 80), ...seenWhere(row), where: where(row.item) })),
  }));
}

/** Parts with a language of their own that only an opened state showed. */
function langPartsInStates(run: RunData, criterion: string | undefined): Record<string, unknown> | undefined {
  return inStatesSection(run, criterion, "language", () => ({
    method: `${STATES_SEE_NL} Een deel met een eigen taal is hetzelfde als lang-attribuut en het begin van de tekst gelijk zijn.`,
    elementsWithOwnLanguage: newValuesInStates(run, (facts) => facts.langParts, (part) => `${part.langValue}|${norm(part.text).slice(0, 60)}`).map((row) => ({ lang: row.item.langValue, text: row.item.text.slice(0, 120), ...seenWhere(row), where: where(row.item) })),
  }));
}

/** The address of a frame without its query: the same player with another session parameter is the same frame. */
const frameAddress = (src: string | null): string => {
  try {
    const url = new URL(src ?? "", "https://example.invalid/");
    return `${url.origin}${url.pathname}`;
  } catch {
    return src ?? "";
  }
};

/** Frames that only an opened state showed, such as a video player in a dialog, with what their address says. */
function framesInStates(run: RunData, criterion: string | undefined): Record<string, unknown> | undefined {
  return inStatesSection(run, criterion, "keyShortcuts", () => {
    const rows = newValuesInStates(run, (facts) => facts.iframes, (frame) => frameAddress(frame.src));
    return {
      method: `${STATES_SEE_NL} Een venster is hetzelfde als herkomst en pad van het adres gelijk zijn. Het volledige adres is vergeleken met dezelfde lijst van spelers als bij de pagina's.`,
      rows: rows.filter((row) => knownPlayer(row.item.src) !== null).map((row) => ({ src: row.item.src, ...knownPlayer(row.item.src)!, ...seenWhere(row) })),
      unrecognisedFrames: rows.filter((row) => knownPlayer(row.item.src) === null).map((row) => ({ src: row.item.src, title: row.item.title, ...seenWhere(row) })),
    };
  });
}

/** Pairs of event and kind of element that a state listens for and its page did not: what opening it registered. */
function listenersInStates(run: RunData, events: string[]): Record<string, unknown>[] {
  const fromBrowser = browserOwn(run);
  const pick = (facts: Facts): string[] => events.flatMap((event) => Object.entries(facts.listeners[event] ?? {}).filter(([target, count]) => !fromBrowser(event, target, count)).map(([target]) => `${event}|${target}`));
  return newValuesInStates(run, pick, (pair) => pair).map((row) => ({ event: row.item.split("|")[0]!, target: row.item.split("|")[1]!, ...seenWhere(row) }));
}

const LISTENERS_IN_STATES_NL = "Ook in elke toestand uit het sitemodel zijn de listeners geteld, vanaf het laden van de pagina tot de toestand open was. Hieronder staat per soort event en soort element alleen wat de pagina waarop de toestand is geopend niet had: wat het openen erbij registreerde. `states`, `capturedOn` en `seenAt` zeggen waar.";

/** Key listeners that opening a state added. */
const keyListenersInStates = (run: RunData, criterion: string | undefined): Record<string, unknown> | undefined => inStatesSection(run, criterion, "keyShortcuts", () => ({ method: LISTENERS_IN_STATES_NL, rows: listenersInStates(run, KEY_EVENTS) }));

/** Pointer, motion and frame listeners that opening a state added. */
function pointerInStates(run: RunData, criterion: string | undefined): Record<string, unknown> | undefined {
  return inStatesSection(run, criterion, "pointer", () => {
    const fromBrowser = browserOwn(run);
    const frameEvents = (frame: NonNullable<Facts["frameListeners"]>[number]): string[] =>
      GESTURE_EVENTS.flatMap((event) => Object.entries(frame.listeners[event] ?? {}).filter(([target, count]) => !fromBrowser(event, target, count)).map(([target]) => `${event} op ${target}`));
    const frames = newValuesInStates(run, (facts) => (facts.frameListeners ?? []).filter((frame) => frameEvents(frame).length > 0), (frame) => `${frameAddress(frame.address)}|${frameEvents(frame).join(",")}`);
    return {
      method: LISTENERS_IN_STATES_NL,
      gestureListeners: listenersInStates(run, GESTURE_EVENTS),
      moveListeners: listenersInStates(run, ["touchmove", "pointermove", "mousemove", "drag", "dragstart", "dragover", "gesturestart", "gesturechange"]),
      motionListeners: listenersInStates(run, MOTION_EVENTS),
      framesWithGestureOrMotionListeners: frames.map((row) => ({ address: row.item.address, title: row.item.title, listeners: frameEvents(row.item), ...seenWhere(row) })),
    };
  });
}

type FieldFact = Facts["controls"][number];
const formFields = (facts: Facts): FieldFact[] => facts.controls.filter((control) => control.inForm || ["input", "select", "textarea"].includes(control.tag));

/** Radio buttons that belong together, and the nearest group around all of them. */
export interface RadioSet {
  options: FieldFact[];
  group: ChoiceGroup | null;
  /** How many choices stand in that group, also those not on screen: a group around more than one mostly names a part of the form, not the question. */
  choicesInGroup: number;
  /** Whether that group names this choice; null when the accessibility tree did not say. */
  named: boolean | null;
  /** The names of all groups around the options, nearest first: one further out can still name the question. */
  names: string[];
}

/** The sets of radio buttons on a page or in a state, in the order of the page. Empty in a run from before the groups were recorded. */
export function radioSets(facts: Facts, counts: (control: FieldFact) => boolean = () => true): RadioSet[] {
  const sets = new Map<number, FieldFact[]>();
  for (const control of facts.controls) if (control.choice && counts(control)) sets.set(control.choice.set, [...(sets.get(control.choice.set) ?? []), control]);
  const holds = (option: FieldFact, group: ChoiceGroup): boolean => option.choice!.groups.some((other) => where(other) === where(group));
  return [...sets.values()].map((options) => {
    // A group around one option names that option, not the question.
    const shared = options[0]!.choice!.groups.filter((candidate) => options.every((option) => holds(option, candidate)));
    const group = shared[0] ?? null;
    const choicesInGroup = group ? new Set(facts.controls.filter((control) => control.choice && holds(control, group)).map((control) => control.choice!.set)).size : 0;
    const names = shared.map((around) => (around.name ?? "").replace(/\s+/g, " ").trim()).filter(Boolean);
    return { options, group, choicesInGroup, names, named: choicesInGroup !== 1 ? false : group!.unknown ? null : norm(group!.name) !== "" };
  });
}

/** Per radio button how many options its set has and the group around them, as a row of the dossier. */
function choiceRows(run: RunData): Map<FieldFact, Record<string, unknown>> {
  const rows = new Map<FieldFact, Record<string, unknown>>();
  for (const facts of [...run.pages.map((page) => page.facts), ...statesWithFacts(run).map((state) => run.stateEvidence![state.id]!.facts!)]) {
    for (const { options, group, choicesInGroup } of radioSets(facts)) {
      const row = { options: options.length, group: group ? { role: group.role, name: group.name || null, ...(group.unknown ? { unknown: true } : {}), ...(choicesInGroup > 1 ? { choices: choicesInGroup } : {}), where: where(group) } : null };
      for (const option of options) rows.set(option, row);
    }
  }
  return rows;
}

/** Form fields that are on screen in an opened state and not on its page: a step of a process, a dialog with a form. */
function fieldsInStates(run: RunData, criterion: string | undefined, choice: (control: FieldFact) => Record<string, unknown>): Record<string, unknown> | undefined {
  return inStatesSection(run, criterion, "forms", () => ({
    method: `${STATES_SEE_NL} Alleen zichtbare velden tellen hier, ook aan de kant van de pagina: een veld dat op de pagina verborgen in de code stond en in de toestand te zien is, staat hieronder met \`hiddenOnPage\`.`,
    fields: newInStates(run, { pick: (facts) => formFields(facts).filter((control) => control.visible), all: formFields }).map((row) => ({ tag: row.item.tag, type: row.item.type, role: row.item.ax?.role, accessibleName: axName(row.item) || null, label: row.item.labelText || null, placeholder: row.item.placeholder, required: row.item.required, autocomplete: row.item.autocomplete, region: row.item.region, ...choice(row.item), ...seenWhere(row), where: where(row.item) })),
  }));
}

/** Groups listed in the dossier at most, colours and places named per group; the rest is counted. */
const MAX_COLOUR_ONLY_ROWS = 40;
const MAX_SEEN_IN = 5;
const MAX_ROW_COLOURS = 8;

/** A colour read from pixels, rounded so that the edge of a drawing on another page does not count as another colour. */
const roundedColour = (colour: string): string => [1, 3, 5].map((at) => Math.round(parseInt(colour.slice(at, at + 2), 16) / 16)).join(",");

type ColourOnlyRow = {
  selector: string;
  kind: string;
  by: string;
  members: { colour: string; text: string; where: string; place: string }[];
  closest: { texts: [string, string]; place: string };
  ratio: number;
  lowest: ColourOnlyGroup["lowest"] | null;
  below: boolean;
  coloursMore?: number;
  screenshot: string | null;
  seenIn: string[];
  seenInMore?: number;
};

/**
 * Repeated items and icons that differ only in colour (1.4.1), on every page as it loaded and in every
 * reached state: one row per group, with its colours, the closest pair and where it was seen.
 */
export const colourOnly: Extractor = (run) => {
  const places: { where: string; screenshot: string | null; report: ColourOnlyReport }[] = [
    ...run.pages.filter((page) => page.colourOnly).map((page) => ({ where: page.label, screenshot: `${page.dir}/screenshot-light.png`, report: page.colourOnly! })),
    ...reachedStates(run).filter((state) => run.stateEvidence?.[state.id]?.colourOnly).map((state) => ({ where: state.id, screenshot: state.files.screenshotFullPage ?? state.files.screenshot ?? null, report: run.stateEvidence![state.id]!.colourOnly! })),
  ];
  const pagesMeasured = run.pages.filter((page) => page.colourOnly).length;
  if (places.length === 0) return { examined: false, note: "In deze run zijn herhaalde onderdelen niet met elkaar vergeleken op kleur: de run is van voor deze meting." };
  const rows = new Map<string, ColourOnlyRow>();
  for (const { where: place, screenshot, report } of places) {
    for (const group of report.groups ?? []) {
      // The colour that differs (text, background or edge) is part of what the row is: the same list can differ in its icons on one page and in its background on another.
      const key = `${group.selector}|${group.by}`;
      const known = rows.get(key);
      if (!known) {
        rows.set(key, {
          selector: group.selector,
          kind: group.kind === "part" ? "onderdeel in elk item" : "heel item",
          by: group.by === "ink" ? "tekst of tekening" : group.by === "background" ? "achtergrond" : "rand",
          members: group.members.slice(0, MAX_ROW_COLOURS).map(({ colour, text, where }) => ({ colour, text, where, place })),
          closest: { texts: group.closest, place },
          ratio: group.ratio,
          lowest: group.lowest.vision === "normal" ? null : group.lowest,
          below: group.below,
          ...(group.members.length > MAX_ROW_COLOURS ? { coloursMore: group.members.length - MAX_ROW_COLOURS } : {}),
          screenshot,
          seenIn: [place],
        });
        continue;
      }
      // The same group on another page or in another state: its new colours, a closer pair, and the place.
      for (const member of group.members) {
        if (known.members.some((other) => roundedColour(other.colour) === roundedColour(member.colour))) continue;
        if (known.members.length < MAX_ROW_COLOURS) known.members.push({ colour: member.colour, text: member.text, where: member.where, place });
        else known.coloursMore = (known.coloursMore ?? 0) + 1;
      }
      if (group.ratio < known.ratio) Object.assign(known, { ratio: group.ratio, closest: { texts: group.closest, place } });
      if (group.lowest.vision !== "normal" && (known.lowest === null || group.lowest.ratio < known.lowest.ratio)) known.lowest = group.lowest;
      known.below ||= group.below;
      if (known.seenIn.includes(place)) continue;
      if (known.seenIn.length < MAX_SEEN_IN) known.seenIn.push(place);
      else known.seenInMore = (known.seenInMore ?? 0) + 1;
    }
  }
  const all = [...rows.values()].sort((a, b) => Number(b.below) - Number(a.below) || a.ratio - b.ratio);
  // The groups whose shape could not be compared, with where they are: at most a few places each.
  const listed = (pick: (report: ColourOnlyReport) => string[] | undefined): { selector: string; seenIn: string[] }[] => {
    const found = new Map<string, string[]>();
    for (const { where: place, report } of places) for (const selector of pick(report) ?? []) found.set(selector, [...new Set([...(found.get(selector) ?? []), place])]);
    return [...found].slice(0, MAX_COLOUR_ONLY_ROWS).map(([selector, seenIn]) => ({ selector, seenIn: seenIn.slice(0, MAX_SEEN_IN) }));
  };
  const unshapedGroups = listed((report) => report.unshapedGroups);
  const photoGroups = listed((report) => report.photoGroups);
  const failed = places.filter((place) => place.report.failedNl).map((place) => ({ where: place.where, reasonNl: place.report.failedNl }));
  const sum = (pick: (report: ColourOnlyReport) => number): number => places.reduce((total, place) => total + pick(place.report), 0);
  return {
    examined: true,
    method:
      "Broers met dezelfde tag en dezelfde eerste klasse vormen een groep: de items van een lijst, de rijen van een tabel, de kaarten van een rooster. Twee items, en de pictogrammen op dezelfde plek in twee items, zijn vergeleken op tekst, naam, aria-attributen en rol, de toestand van het item (aria-current, aria-expanded, aria-selected, een klasse als active), de vorm van een afbeelding (de geometrie van een SVG, ook als achtergrond of masker van het element of van ::before en ::after; een rasterafbeelding of een SVG van een andere origin: hetzelfde bestand is dezelfde vorm, een ander bestand alleen als het een pictogram tot 64 pixels is met hetzelfde silhouet in de schermafbeelding), een teken uit CSS en de maat. Waar dat allemaal gelijk is en de kleur verschilt, is de contrastverhouding tussen de kleuren uit de pixels gelezen, gewoon en bij nagebootste protanopie, deuteranopie, tritanopie en achromatopsie, zoals `loep distinct` doet. Elke groep is een rij, met haar kleuren in `members`, het paar dat het dichtst bij elkaar ligt in `closest` en `ratio`, en de laagste verhouding in een soort zien in `lowest`; ook bij 3:1 of meer. Bewust weggelaten: items die in tekst of naam verschillen, een pictogram dat de pagina als decoratief markeert (alt=\"\", aria-hidden) naast tekst die per item verschilt, en kleuren die strikt om en om wisselen (zebrastrepen). Niet gemeten, en dus een gat: groepen die niet samen in beeld kwamen of onder iets vasts of plakkends lagen (`skipped.notInView`), groepen boven de grens van 8 per pagina of toestand, waarbij groepen in main voorgaan (`skipped.overLimit`), groepen pictogrammen in verschillende bestanden waarvan de vorm niet te vergelijken was en die geen rij gaven (`skipped.unshaped`, met de groepen in `unshapedGroups`), en rijen boven de grens van het dossier (`moreGroups`). Alleen ter informatie: groepen verschillende afbeeldingen groter dan een pictogram of die hun vlak vullen, zoals foto's en avatars, die geen rij gaven (`skipped.photos`, `photoGroups`). Twee effen vlakken van dezelfde maat tot 64 pixels zijn wel vergeleken: hun kleur is alles wat ze tonen. Gemeten in het lichte kleurenschema op 1280 breed, op elke pagina na het laden en in elke bereikte toestand uit siteStates. Een groep bekijk je op `screenshot`, of op de plek (`place`) van een kleur in `members` of van `closest`: open die pagina (`loep open <place>`) of die toestand (zoals `open` bij die toestand in `siteStates` zegt) en maak een uitsnede met `loep crop 'css:<where>'`.",
    pagesMeasured,
    statesMeasured: places.length - pagesMeasured,
    groupsCompared: sum((report) => report.groupsCompared),
    groupsMeasured: sum((report) => report.groupsMeasured),
    skipped: { decorative: sum((report) => report.skipped.decorative), alternating: sum((report) => report.skipped.alternating), notInView: sum((report) => report.skipped.notInView), overLimit: sum((report) => report.skipped.overLimit), unshaped: sum((report) => report.skipped.unshaped ?? 0), photos: sum((report) => report.skipped.photos ?? 0) },
    ...(unshapedGroups.length > 0 ? { unshapedGroups } : {}),
    ...(photoGroups.length > 0 ? { photoGroups } : {}),
    ...(failed.length > 0 ? { failed } : {}),
    groupsBelow: all.filter((row) => row.below).length,
    groups: all.slice(0, MAX_COLOUR_ONLY_ROWS),
    ...(all.length > MAX_COLOUR_ONLY_ROWS ? { moreGroups: all.length - MAX_COLOUR_ONLY_ROWS } : {}),
  };
};

export const EXTRACTORS: Record<string, Extractor> = {
  colourOnly,
  readingOrder,
  documents,
  labelInName,
  siteStates,
  settings,
  focusChanges,
  uiContrast,
  contrast,
  dialogs,
  series,
  revealedContent,
  regionReads,
  formErrors,
  singleKeys,
  hover,
  bypass,
  motion,
  listening,
  timing,
  pointer,
  keyShortcuts,
  legend,
  engine,
  inventoryCounts,
  titles,
  language,
  headings,
  landmarks,
  images,
  links,
  controls,
  keyboard,
  reflow,
  zoom,
  orientation,
  textSpacing,
  targetSize,
  consistency,
  forms,
  paste,
  tables,
  screenshots,
  viewport,
};
