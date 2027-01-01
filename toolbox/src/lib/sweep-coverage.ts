import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gaveNoAnswer } from "./no-answer.ts";
import { pageCoverage, stateCoverage } from "./extractors.ts";
import { findNotMeasured } from "./not-measured.ts";
import { acceptedGapFor, NOT_OPENED_ON_PAGE_TYPE, notOpenedAdviceNl } from "./sitemodel.ts";
import type { PageData, RunData } from "./rundata.ts";

/**
 * What the sweep still owes before anyone may judge on it, in the same words as the gate's
 * `coverage` check: for every page and for every state of the site model the measurements that
 * the sweep has to deliver. A sweep that runs again after a judgment changes the candidates and
 * the dossier, so every verdict still resting on the earlier evidence stops counting (#765).
 */

/** A gap of the sweep, with the fields the gate's `Gap` has. Kept here so that the gate and `tasks` share one definition. */
export interface SweepCoverageGap {
  check: string;
  page: string | null;
  url: string | null;
  state: string;
  component?: string;
  missingNl: string;
  measured?: Record<string, unknown>;
  fixedBy?: "sweep" | "explorer";
  limitationNl?: string;
  /** Only a person can accept it: the explorer calls a gap a property of the site, and more than half of the sample without measurements is no evaluation of it. */
  personOnly?: true;
}

/** The pages of the sample that collect could not measure. An embedded window counts apart: it is also measured on the page it stands in. */
export const unmeasuredPagesOf = (run: Pick<RunData, "collectFailed">): NonNullable<RunData["collectFailed"]> => (run.collectFailed ?? []).filter((entry) => entry.item.kind !== "embedded");

/** Whether `missing` pages are more than half of the sample: the measured pages and the ones collect could not measure. */
export const mostOfSample = (run: Pick<RunData, "pages" | "collectFailed">, missing: number): boolean => missing * 2 > run.pages.length + unmeasuredPagesOf(run).length;

/** Said with a gap that only a person can accept, so that the explorer does not spend a round on accepting it. */
export const PERSON_ONLY_NL = "Meer dan de helft van de steekproef is niet gemeten. Dat kan de verkenner niet aanvaarden: een regel in acceptedGaps telt hier alleen als een persoon dat besloot. Schrijf nooit zelf dat een persoon het besloot.";

/** The file key of a state for a key of its coverage, where the two differ: a failed measurement is recorded under its file. */
const FILE_OF_COVERAGE: Record<string, string> = { reflow320: "reflow", orderCompared: "order", textAndLanguage: "languages", imageTextRecognised: "pictures", targetSize: "targets" };

/** What a reason says when the browser or the machine failed the measurement, not the site model: a crash, a time limit, a page that gave no answer. */
const MEASUREMENT_FAILED = /geen antwoord binnen \d+ seconden|crash|Timeout \d+ ?ms exceeded|has been closed/i;

/**
 * What a reason says when the site model failed: a step of a recipe that did not work (runSteps and replayRecipe write
 * "stap <n> (<command>) " before the error of the browser, so a click that times out under an overlay looks like a time limit),
 * or a state the explorer could not open. These go to the explorer whatever error follows.
 */
const MODEL_FAILED = /^\s*(?:stap \d+ \(|de verkenner kon\b)/i;

/** "sweep" when a new sweep can close a gap with this reason. */
/** A state that was not reached because the run is not asking that origin now: a pause after a 429 or failed navigations, or the rest of the run. */
const REFUSED_BY_BLOCKADE = /is niet opgevraagd/;
/** The origin was given up for the rest of the run: the run-level site-answered gap covers what it cost, not each state. */
export const REFUSED_FOR_RUN = /de rest van de run niets meer/;

export function fixedByReason(reasonNl: string | null | undefined): "sweep" | "explorer" {
  // A pause is the site asking for quiet, not the model: a later sweep can measure the state.
  if (reasonNl && REFUSED_BY_BLOCKADE.test(reasonNl)) return "sweep";
  return reasonNl && !MODEL_FAILED.test(reasonNl) && MEASUREMENT_FAILED.test(reasonNl) ? "sweep" : "explorer";
}

type CapturedState = NonNullable<RunData["siteStates"]>["states"][number];

/** The check of a value in the evidence that says it was not measured (#180). */
export const NOT_MEASURED_CHECK = "not-measured";
/** The check of a document that loep did not read, or read for a part, by a limit of its own or of the machine. */
const DOCUMENT_LIMIT_CHECK = "document-limit";
/** The reasons one gap names; the count says how many there were. */
const REASONS_NAMED = 4;

/**
 * Every value that an instrument marked as not measured, as one gap per page and per state: a new sweep measures it again,
 * and what still fails after that is a limitation, so that nobody reads it as "nothing found" (#180). The marks stand in
 * what the interaction probe found, in the colours of links and buttons under the pointer and with focus, in audio and
 * video, in pasting, in the embedded windows that were counted, and in what a state said or kept from sending its form; a measurement of a page that fails as a
 * whole has no file or says `failedNl`, and is a gap of `coverage`.
 */
function notMeasuredGaps(run: RunData): SweepCoverageGap[] {
  const places = new Map<string, { page: string | null; url: string | null; state: string; marks: { field: string; reasonNl: string }[] }>();
  const add = (label: string | null, stateId: string | undefined, marks: { field: string; reasonNl: string }[]): void => {
    if (marks.length === 0) return;
    const state = stateId === undefined ? undefined : run.siteStates?.states.find((entry) => entry.id === stateId);
    const key = stateId ?? `page ${label}`;
    const place = places.get(key) ?? { page: stateId === undefined ? label : null, url: state?.url ?? run.pages.find((page) => page.label === label)?.item.url ?? null, state: stateId ?? "default", marks: [] };
    place.marks.push(...marks);
    places.set(key, place);
  };
  for (const [part, rows] of Object.entries(run.states ?? {})) {
    if (!Array.isArray(rows)) continue;
    for (const row of rows as { page?: string; state?: string }[]) add(row.page ?? null, row.state, findNotMeasured(row, [part]));
  }
  for (const entry of run.contrast ?? []) add(run.pages.find((page) => page.item.slug === entry.slug)?.label ?? entry.slug, undefined, findNotMeasured(entry.hoverFocus, ["contrast", "hoverFocus"]));
  for (const page of run.pages) add(page.label, undefined, findNotMeasured({ media: page.media, mediaAtLoad: page.facts.media, paste: page.paste, operables: page.operablesNotRead }));
  for (const [id, evidence] of Object.entries(run.stateEvidence ?? {})) add(null, id, findNotMeasured({ timeLimitsAfterSubmit: evidence?.timeLimitsAfterSubmit, media: evidence?.media, paste: evidence?.paste }));
  for (const state of run.siteStates?.states ?? []) add(null, state.id, findNotMeasured(state.spokenByItself, ["spokenByItself"]));
  return [...places.values()].map(({ marks, ...place }) => {
    const reasons = [...new Set(marks.map((mark) => mark.reasonNl))];
    const named = `${reasons.slice(0, REASONS_NAMED).join("; ")}${reasons.length > REASONS_NAMED ? `; en ${reasons.length - REASONS_NAMED} andere redenen` : ""}`;
    const where = place.page === null ? "In deze toestand" : "Op deze pagina";
    return {
      check: NOT_MEASURED_CHECK,
      ...place,
      measured: { missing: [...new Set(marks.map((mark) => mark.field))].sort(), times: marks.length },
      missingNl: `${where} mislukte een deel van de metingen (${marks.length} keer): ${named}. Draai de veegronde opnieuw.`,
      fixedBy: "sweep" as const,
      limitationNl: `${where} mislukte een deel van de metingen, ook bij een nieuwe poging: ${named}. Wat daar te vinden was, is niet vastgesteld.`,
    };
  });
}

/** Everything the coverage check of the gate collects: the gaps, the warnings, and what becomes a limitation of the run. */
export function sweepCoverageGaps(run: RunData): { coverage: SweepCoverageGap[]; warnings: SweepCoverageGap[]; limitations: SweepCoverageGap[] } {
  const model = run.siteModel ?? null;
  const coverage: SweepCoverageGap[] = [];
  const warnings: SweepCoverageGap[] = [];
  const limitations: SweepCoverageGap[] = [];
  const on = (page: PageData): Pick<SweepCoverageGap, "page" | "url"> => ({ page: page.label, url: page.item.url });

  // What the sweep owes for every page.
  for (const page of run.pages) {
    const measured = Object.entries(pageCoverage(page, run));
    const missing = measured
      .filter(([name, there]) => !there && (model !== null || name !== "tabWalkWithFocusNarrow") && name !== "blockersClosed" && name !== "interactionProbe" && !name.startsWith("contrast"))
      .map(([name]) => name);
    if (missing.length > 0) coverage.push({ check: "coverage", ...on(page), state: "default", missingNl: `Voor deze pagina ontbreken metingen van de veegronde: ${missing.join(", ")}. Draai collect opnieuw.`, measured: { missing }, fixedBy: "sweep" });
    const withoutContrast = measured.filter(([name, there]) => !there && name.startsWith("contrast")).map(([name]) => name);
    if (run.contrast && withoutContrast.length > 0) coverage.push({ check: "coverage", ...on(page), state: "default", missingNl: `Voor deze pagina ontbreekt de contrastmeting in licht of donker, in het standaardvenster of op 320 pixels breed (${withoutContrast.join(", ")}). Draai contrast opnieuw.`, measured: { missing: withoutContrast }, fixedBy: "sweep" });
  }

  // What the sweep owes for every captured state of the site model.
  for (const state of run.siteStates?.states ?? []) {
    if (!state.reached) continue;
    // A state that did not open a second time, with the wider spacing or on the dark scheme, was tried: that is told, and running the sweep again does not change it.
    const triedInVain = (name: string): boolean => (state.variantsNotReached ?? []).some((entry) => name.startsWith(entry.variant));
    // A measurement that threw in the first opening: one on full screen throws however often it is tried, another may not.
    const failedAs = (name: string) => (state.measurementsFailed ?? []).find((entry) => entry.variant === (FILE_OF_COVERAGE[name] ?? name));
    const absent = Object.entries(stateCoverage(state as CapturedState, run)).filter(([name, there]) => !there && name !== "singleKeys" && !triedInVain(name)).map(([name]) => name);
    const owed = absent.filter((name) => failedAs(name) === undefined);
    for (const name of absent.filter((name) => failedAs(name) !== undefined)) {
      const failed = failedAs(name)!;
      const place = { check: "coverage", page: null, url: state.url, state: state.id, measured: { missing: [name], failed: failed.variant } };
      const limitationNl = `In deze toestand kon ${name} niet worden gemeten: ${failed.reasonNl}. Wat die meting zou laten zien, is voor deze toestand niet vastgesteld.`;
      if (failed.again) coverage.push({ ...place, missingNl: `In deze toestand mislukte de meting ${name}: ${failed.reasonNl}. Draai collect opnieuw.`, fixedBy: "sweep", limitationNl });
      else limitations.push({ ...place, missingNl: limitationNl });
    }
    const missing = [...["screenshot", "engines", "facts", "tabwalk"].filter((name) => !state.files[name]), ...owed.filter((name) => name !== "visibleTextAndNames")];
    if (missing.length > 0) coverage.push({ check: "coverage", page: null, url: state.url, state: state.id, missingNl: `In deze toestand ontbreken metingen: ${missing.join(", ")}. Draai collect opnieuw.`, measured: { missing }, fixedBy: "sweep" });
    // A component that did not open on one of its page types: the recipe or the postcondition does not hold there, or the component is not on
    // that page type. Either way the model is wrong for that page type, so it goes back to the explorer, who can also accept it as how the site is.
    // A row the run was refused for the rest of it is no problem of the model: the site-answered gap covers that origin.
    for (const row of (state.perPageType ?? []).filter((entry) => !entry.reached && !REFUSED_FOR_RUN.test(entry.reasonNl ?? ""))) coverage.push({ check: NOT_OPENED_ON_PAGE_TYPE, page: run.pages.find((page) => page.item.url === row.url)?.label ?? null, url: row.url, state: state.id, component: state.modelId, missingNl: `Het onderdeel ging op het paginatype "${row.pageType}" niet open in een staand venster: ${row.reasonNl ?? "geen reden vastgelegd"}. Voor dat paginatype is het geopende onderdeel niet vastgelegd. ${notOpenedAdviceNl(row.reasonNl)}`, fixedBy: fixedByReason(row.reasonNl) });
    for (const entry of state.variantsNotReached ?? []) warnings.push({ check: "state-not-reopened", page: null, url: state.url, state: state.id, missingNl: `De toestand ging geen tweede keer open voor ${entry.variant}: ${entry.reasonNl ?? "geen reden vastgelegd"}. Die meting ontbreekt voor deze toestand.` });
  }

  // A document of the sample without facts was never fetched: the judges would see only its link.
  const unmeasured = (run.documents ?? []).filter((document) => document.facts === null);
  if (unmeasured.length > 0) coverage.push({ check: "coverage", page: null, url: null, state: "default", missingNl: `Van ${unmeasured.length === 1 ? "1 document" : `${unmeasured.length} documenten`} in de steekproef is niets gemeten (${unmeasured.map((document) => document.label).join(", ")}), dus de beoordelaars zouden alleen de link zien. Draai documents.`, measured: { missing: unmeasured.map((document) => document.label) }, fixedBy: "sweep" });
  // A document that ran into a limit of loep is not read, which is no property of the site: a verdict "voldoet" on a criterion for documents does not hold for it (#612).
  for (const document of (run.documents ?? []).filter((entry) => entry.facts?.status === "failed" && entry.facts.limit !== undefined)) {
    const facts = document.facts!;
    const notHeldNl = `Een uitkomst "voldoet" bij een criterium dat ook voor documenten geldt, geldt niet voor dit document.`;
    const place = { check: DOCUMENT_LIMIT_CHECK, page: document.label, url: document.item.url, state: "default", measured: { limit: facts.limit, reasonNl: facts.reasonNl } };
    if (facts.limit === "time") coverage.push({ ...place, missingNl: `Het document kwam niet binnen de tijd binnen en is niet ingelezen. Draai documents opnieuw: dat haalt het nog een keer op.`, fixedBy: "sweep", limitationNl: `Het document kwam ook bij een nieuwe poging niet binnen de tijd binnen en is niet ingelezen. ${notHeldNl}` });
    else if (facts.limit === "space") coverage.push({ ...place, missingNl: `Het document is niet opgehaald (${facts.reasonNl}). Maak ruimte vrij en draai documents opnieuw.`, fixedBy: "sweep", limitationNl: `Het document is niet opgehaald (${facts.reasonNl}). ${notHeldNl}` });
    else if (facts.limit === "tools") coverage.push({ ...place, missingNl: `Het document is wel opgehaald en niet ingelezen: ${facts.reasonNl}. Installeer dat (just tools) en draai documents opnieuw.`, fixedBy: "sweep", limitationNl: `Het document is wel opgehaald en niet ingelezen: ${facts.reasonNl}. ${notHeldNl}` });
    else limitations.push({ ...place, missingNl: `Het document is te groot voor loep en is niet ingelezen (${facts.reasonNl}). ${notHeldNl}` });
  }

  // A document that was read for a part: what was read is judged, and a verdict does not reach the rest.
  for (const document of run.documents ?? []) {
    const partialNl = document.facts?.status === "read" ? document.facts.partialNl : undefined;
    if (partialNl) limitations.push({ check: DOCUMENT_LIMIT_CHECK, page: document.label, url: document.item.url, state: "default", measured: { limit: "part", reasonNl: partialNl.join(" ") }, missingNl: `Het document is voor een deel ingelezen. ${partialNl.join(" ")} Een uitkomst "voldoet" bij een criterium dat ook voor documenten geldt, geldt niet voor wat niet is gelezen.` });
  }

  // The single keys in the states of the model belong to the interaction probe.
  if (model && run.siteStates && run.states) {
    const inStates = run.states.singleKeys?.states;
    if (inStates === undefined) coverage.push({ check: "coverage", page: null, url: null, state: "default", measured: { probe: "singleKeys" }, missingNl: "De toetsenproef is niet gedaan in de toestanden van het sitemodel. Draai states opnieuw.", fixedBy: "sweep" });
    for (const row of inStates ?? []) {
      const state = run.siteStates.states.find((entry) => entry.id === row.state);
      if (!row.examined && state?.reached) warnings.push({ check: "keys-not-pressed-in-state", page: null, url: state.url, state: row.state, missingNl: `In deze toestand zijn geen losse toetsen ingedrukt: ${row.reasonNl ?? "geen reden vastgelegd"}.` });
    }
  }
  // The pointer probes in the narrow window and in the states of the model belong to the interaction probe too.
  if (model && run.siteStates && run.states) {
    const hoverCoverage = run.states.hoverCoverage;
    const pressCoverage = run.states.downEventCoverage;
    if (hoverCoverage?.kinds === undefined) coverage.push({ check: "coverage", page: null, url: null, state: "default", measured: { probe: "pointerKinds" }, missingNl: "De proef met aanwijzen en focus is niet per soort bedieningselement gedaan, zodat niet vaststaat dat elke soort is onderzocht. Draai states opnieuw.", fixedBy: "sweep" });
    if (hoverCoverage?.narrowPages === undefined || pressCoverage?.narrowPages === undefined) coverage.push({ check: "coverage", page: null, url: null, state: "default", measured: { probe: "pointerNarrow" }, missingNl: "De proeven met aanwijzen en met indrukken zijn niet gedaan in het smalle venster. Draai states opnieuw.", fixedBy: "sweep" });
    if (hoverCoverage?.states === undefined || pressCoverage?.states === undefined) coverage.push({ check: "coverage", page: null, url: null, state: "default", measured: { probe: "pointerStates" }, missingNl: "De proeven met aanwijzen en met indrukken zijn niet gedaan in de toestanden van het sitemodel. Draai states opnieuw.", fixedBy: "sweep" });
    for (const [probeNl, rows] of [["aangewezen", hoverCoverage?.states ?? []], ["ingedrukt", pressCoverage?.states ?? []]] as const) {
      for (const row of rows) {
        const state = run.siteStates.states.find((entry) => entry.id === row.state);
        if (!row.examined && state?.reached) warnings.push({ check: "pointer-not-probed-in-state", page: null, url: state.url, state: row.state, missingNl: `In deze toestand is niet elk bedieningselement ${probeNl}: ${row.reasonNl ?? "geen reden vastgelegd"}.` });
      }
    }
  }
  const pressLeftOut = run.states?.downEventCoverage?.notExamined ?? 0;
  if (pressLeftOut > 0) warnings.push({ check: "press-probe-limit", page: null, url: null, state: "default", missingNl: `De indrukproef heeft ${pressLeftOut} soorten bedieningselementen niet onderzocht (grens van ${run.states!.downEventCoverage!.limit}); het dossier noemt voorbeelden.` });
  const hoverLeftOut = run.states?.hoverCoverage?.notExamined ?? 0;
  if (hoverLeftOut > 0) warnings.push({ check: "hover-probe-limit", page: null, url: null, state: "default", missingNl: `De proef met aanwijzen en focus heeft ${hoverLeftOut} ${run.states!.hoverCoverage!.kinds === undefined ? "bedieningselementen" : "soorten bedieningselementen"} niet onderzocht (grens van ${run.states!.hoverCoverage!.limit}); het dossier noemt voorbeelden.` });

  coverage.push(...notMeasuredGaps(run));
  return { coverage, warnings, limitations };
}

/**
 * The other gaps the sweep owns: a stage that never ran (`sweep-complete`), and a page that collect could not
 * measure and that is therefore not in the run at all (`pages-loaded`). The gate checks both; `tasks` refuses on
 * them for the same reason as on the coverage gaps (#765).
 */
export function sweepRunGaps(run: RunData): { sweepComplete: SweepCoverageGap[]; pagesLoaded: SweepCoverageGap[] } {
  const sweepComplete: SweepCoverageGap[] = [];
  if (!run.states) sweepComplete.push({ check: "sweep-complete", page: null, url: null, state: "default", measured: { stage: "states" }, missingNl: "De interactieproef (states) heeft niet gedraaid.", fixedBy: "sweep" });
  if (!run.contrast) sweepComplete.push({ check: "sweep-complete", page: null, url: null, state: "default", measured: { stage: "contrast" }, missingNl: "De contrastmeting (contrast) heeft niet gedraaid.", fixedBy: "sweep" });
  if (run.siteModel && !run.siteStates) sweepComplete.push({ check: "sweep-complete", page: null, url: null, state: "default", measured: { stage: "siteStates" }, missingNl: "Er is een sitemodel, maar de toestanden daaruit zijn niet vastgelegd; draai collect opnieuw.", fixedBy: "sweep" });
  const unmeasured = unmeasuredPagesOf(run);
  const most = mostOfSample(run, unmeasured.length);
  const pagesLoaded = unmeasured.map((entry) => ({
    check: "pages-loaded",
    page: entry.label,
    url: entry.item.url,
    state: "default",
    missingNl: `De veegronde kon deze pagina ook bij een tweede poging niet meten (${entry.error.slice(0, 160)}). Er is geen bewijs van deze pagina; ${gaveNoAnswer(entry.error) ? "de site gaf geen antwoord, dus wacht eerst een kwartier en draai collect dan" : "draai collect"} opnieuw voor deze pagina.`,
    measured: { collectError: entry.error },
    fixedBy: "sweep" as const,
    ...(most ? { personOnly: true as const } : {}),
  }));
  return { sweepComplete, pagesLoaded };
}

type KeyedGap = { check: string; url?: string | null; state?: string; component?: string; measured?: Record<string, unknown> };

/** The page or stage a gap is about, without the measurement: all a limitation of the previous release recorded. */
const shapeKey = (gap: KeyedGap): string => JSON.stringify([gap.check, gap.url ?? null, gap.state ?? null, gap.component ?? null]);

/** Which measurement a gap is about, so that a limitation for one measurement does not exempt another on the same page. */
const measurementKey = (gap: KeyedGap): string => {
  const measured = gap.measured ?? {};
  return JSON.stringify([measured.missing ?? null, measured.collectError ?? null, measured.stage ?? null, measured.probe ?? null]);
};

const gapKey = (gap: KeyedGap): string => JSON.stringify([shapeKey(gap), measurementKey(gap)]);

/** What the gate kept in gate.json as a limitation: the gaps it stopped asking the sweep to close. */
function gateLimitations(run: RunData): KeyedGap[] {
  if (!run.dir) return [];
  try {
    const gate = JSON.parse(readFileSync(join(run.dir, "gate.json"), "utf8")) as { limitations?: unknown };
    if (!Array.isArray(gate.limitations)) return [];
    return gate.limitations.filter((entry): entry is KeyedGap => {
      if (typeof entry !== "object" || entry === null) return false;
      const gap = entry as { check?: unknown; url?: unknown; measured?: unknown };
      return typeof gap.check === "string" && (gap.url === undefined || gap.url === null || typeof gap.url === "string") && (gap.measured === undefined || (typeof gap.measured === "object" && gap.measured !== null && !Array.isArray(gap.measured)));
    });
  } catch {
    return [];
  }
}

const listNl = (items: string[]): string => {
  const shown = items.slice(0, 4);
  return items.length <= 4 ? shown.join(", ") : `${shown.join(", ")} en ${items.length - 4} andere`;
};

/**
 * Why `tasks` may not write judgment tasks yet, or null when the sweep of this round is complete.
 * The gaps that the explorer confirmed as a property of the site and those the gate turns into a
 * limitation do not hold the judgments back: the gate lets the run go on with them too.
 */
export function sweepIncompleteNl(run: RunData): string | null {
  // The gate may have given up on a gap and put it in gate.json as a limitation: the run goes on with it, and so does `tasks`.
  // A gap it gave up on stays missing from the run, so without this every approved run would refuse a judgment (#765).
  // A limitation from the previous release has no measurement, because the gaps then had none. It matches on the page
  // and stage it names, as it did before; a limitation from this version carries its measurement and stays precise (#765).
  const limits = gateLimitations(run);
  const precise = new Set(limits.filter((entry) => entry.measured !== undefined).map(gapKey));
  const coarse = new Set(limits.filter((entry) => entry.measured === undefined).map(shapeKey));
  const runGaps = sweepRunGaps(run);
  const open = [...sweepCoverageGaps(run).coverage, ...runGaps.sweepComplete, ...runGaps.pagesLoaded].filter(
    (gap) =>
      gap.limitationNl === undefined &&
      !precise.has(gapKey(gap)) &&
      !coarse.has(shapeKey(gap)) &&
      // The gate matches an accepted gap on the address of the page, not on its label in the sample (#765).
      acceptedGapFor(run.siteModel, { check: gap.check, page: gap.url, component: gap.component, state: gap.state, personOnly: gap.personOnly }) === undefined,
  );
  if (open.length === 0) return null;
  const parts: string[] = [];
  const pages = [...new Set(open.filter((gap) => gap.check === "coverage" && gap.page !== null).map((gap) => gap.page!))];
  if (pages.length > 0) parts.push(`op ${pages.length === 1 ? "1 pagina ontbreken" : `${pages.length} pagina's ontbreken`} metingen (${listNl(pages)})`);
  const states = [...new Set(open.filter((gap) => gap.check === "coverage" && gap.page === null && gap.url !== null).map((gap) => gap.state))];
  if (states.length > 0) parts.push(`in ${states.length === 1 ? "1 toestand ontbreken" : `${states.length} toestanden ontbreken`} metingen (${listNl(states)})`);
  const documents = open.filter((gap) => gap.check === "coverage" && gap.page === null && gap.url === null && Array.isArray(gap.measured?.missing));
  if (documents.length > 0) {
    const count = documents.reduce((sum, gap) => sum + (gap.measured!.missing as unknown[]).length, 0);
    parts.push(`${count} ${count === 1 ? "document is" : "documenten zijn"} niet ingelezen`);
  }
  const components = open.filter((gap) => gap.check === NOT_OPENED_ON_PAGE_TYPE);
  if (components.length > 0) parts.push(`${components.length === 1 ? "1 onderdeel ging" : `${components.length} onderdelen gingen`} op een paginatype niet open`);
  const probes = open.filter((gap) => gap.check === "coverage" && gap.page === null && gap.url === null && !Array.isArray(gap.measured?.missing));
  if (probes.length > 0) parts.push(`${probes.length === 1 ? "1 proef ontbreekt" : `${probes.length} proeven ontbreken`} van de veegronde`);
  const stages = open.filter((gap) => gap.check === "sweep-complete").map((gap) => gap.missingNl.replace(/\.$/, "").replace(/^./, (letter) => letter.toLowerCase()));
  if (stages.length > 0) parts.push(stages.join("; "));
  const unmeasuredPages = open.filter((gap) => gap.check === "pages-loaded");
  if (unmeasuredPages.length > 0) parts.push(`${unmeasuredPages.length === 1 ? "1 pagina is" : `${unmeasuredPages.length} pagina's zijn`} niet gemeten (${listNl(unmeasuredPages.map((gap) => gap.page ?? gap.url ?? ""))})`);
  return `de veegronde van deze ronde is nog niet af: ${parts.join("; ")}. ${unmeasuredPages.some((gap) => gaveNoAnswer(String(gap.measured?.collectError ?? ""))) ? "De site gaf geen antwoord: wacht eerst een kwartier. " : ""}Draai sweep opnieuw en daarna tasks`;
}
