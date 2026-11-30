import { pageCoverage, stateCoverage } from "./extractors.ts";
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
}

/** What a reason says when the browser or the machine failed the measurement, not the site model: a crash, a time limit, a page that gave no answer. */
const MEASUREMENT_FAILED = /geen antwoord binnen \d+ seconden|crash|Timeout \d+ ?ms exceeded|has been closed/i;

/**
 * What a reason says when the site model failed: a step of a recipe that did not work (runSteps and replayRecipe write
 * "stap <n> (<command>) " before the error of the browser, so a click that times out under an overlay looks like a time limit),
 * or a state the explorer could not open. These go to the explorer whatever error follows.
 */
const MODEL_FAILED = /^\s*(?:stap \d+ \(|de verkenner kon\b)/i;

/** "sweep" when a new sweep can close a gap with this reason. */
export function fixedByReason(reasonNl: string | null | undefined): "sweep" | "explorer" {
  return reasonNl && !MODEL_FAILED.test(reasonNl) && MEASUREMENT_FAILED.test(reasonNl) ? "sweep" : "explorer";
}

type CapturedState = NonNullable<RunData["siteStates"]>["states"][number];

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
    const owed = Object.entries(stateCoverage(state as CapturedState, run)).filter(([name, there]) => !there && name !== "singleKeys" && !triedInVain(name)).map(([name]) => name);
    const missing = [...["screenshot", "engines", "facts", "tabwalk"].filter((name) => !state.files[name]), ...owed.filter((name) => name !== "visibleTextAndNames")];
    if (missing.length > 0) coverage.push({ check: "coverage", page: null, url: state.url, state: state.id, missingNl: `In deze toestand ontbreken metingen: ${missing.join(", ")}. Draai collect opnieuw.`, measured: { missing }, fixedBy: "sweep" });
    // A component that did not open on one of its page types: the recipe or the postcondition does not hold there, or the component is not on
    // that page type. Either way the model is wrong for that page type, so it goes back to the explorer, who can also accept it as how the site is.
    for (const row of (state.perPageType ?? []).filter((entry) => !entry.reached)) coverage.push({ check: NOT_OPENED_ON_PAGE_TYPE, page: run.pages.find((page) => page.item.url === row.url)?.label ?? null, url: row.url, state: state.id, component: state.modelId, missingNl: `Het onderdeel ging op het paginatype "${row.pageType}" niet open in een staand venster: ${row.reasonNl ?? "geen reden vastgelegd"}. Voor dat paginatype is het geopende onderdeel niet vastgelegd. ${notOpenedAdviceNl(row.reasonNl)}`, fixedBy: fixedByReason(row.reasonNl) });
    for (const entry of state.variantsNotReached ?? []) warnings.push({ check: "state-not-reopened", page: null, url: state.url, state: state.id, missingNl: `De toestand ging geen tweede keer open voor ${entry.variant}: ${entry.reasonNl ?? "geen reden vastgelegd"}. Die meting ontbreekt voor deze toestand.` });
  }

  // A document of the sample without facts was never fetched: the judges would see only its link.
  const unmeasured = (run.documents ?? []).filter((document) => document.facts === null);
  if (unmeasured.length > 0) coverage.push({ check: "coverage", page: null, url: null, state: "default", missingNl: `Van ${unmeasured.length === 1 ? "1 document" : `${unmeasured.length} documenten`} in de steekproef is niets gemeten (${unmeasured.map((document) => document.label).join(", ")}), dus de beoordelaars zouden alleen de link zien. Draai documents.`, measured: { missing: unmeasured.map((document) => document.label) }, fixedBy: "sweep" });
  // A document that ran into a limit of loep is not read, which is no property of the site: a verdict "voldoet" on a criterion for documents does not hold for it (#612).
  for (const document of (run.documents ?? []).filter((entry) => entry.facts?.status === "failed" && entry.facts.limit !== undefined)) {
    const facts = document.facts!;
    const notHeldNl = `Een uitkomst "voldoet" bij een criterium dat ook voor documenten geldt, geldt niet voor dit document.`;
    const place = { check: "document-limit", page: document.label, url: document.item.url, state: "default", measured: { limit: facts.limit, reasonNl: facts.reasonNl } };
    if (facts.limit === "time") coverage.push({ ...place, missingNl: `Het document kwam niet binnen de tijd binnen en is niet ingelezen. Draai documents opnieuw: dat haalt het nog een keer op.`, fixedBy: "sweep", limitationNl: `Het document kwam ook bij een nieuwe poging niet binnen de tijd binnen en is niet ingelezen. ${notHeldNl}` });
    else limitations.push({ ...place, missingNl: `Het document is te groot voor loep en is niet ingelezen (${facts.reasonNl}). ${notHeldNl}` });
  }

  // The single keys in the states of the model belong to the interaction probe.
  if (model && run.siteStates && run.states) {
    const inStates = run.states.singleKeys?.states;
    if (inStates === undefined) coverage.push({ check: "coverage", page: null, url: null, state: "default", missingNl: "De toetsenproef is niet gedaan in de toestanden van het sitemodel. Draai states opnieuw.", fixedBy: "sweep" });
    for (const row of inStates ?? []) {
      const state = run.siteStates.states.find((entry) => entry.id === row.state);
      if (!row.examined && state?.reached) warnings.push({ check: "keys-not-pressed-in-state", page: null, url: state.url, state: row.state, missingNl: `In deze toestand zijn geen losse toetsen ingedrukt: ${row.reasonNl ?? "geen reden vastgelegd"}.` });
    }
  }
  // The pointer probes in the narrow window and in the states of the model belong to the interaction probe too.
  if (model && run.siteStates && run.states) {
    const hoverCoverage = run.states.hoverCoverage;
    const pressCoverage = run.states.downEventCoverage;
    if (hoverCoverage?.kinds === undefined) coverage.push({ check: "coverage", page: null, url: null, state: "default", missingNl: "De proef met aanwijzen en focus is niet per soort bedieningselement gedaan, zodat niet vaststaat dat elke soort is onderzocht. Draai states opnieuw.", fixedBy: "sweep" });
    if (hoverCoverage?.narrowPages === undefined || pressCoverage?.narrowPages === undefined) coverage.push({ check: "coverage", page: null, url: null, state: "default", missingNl: "De proeven met aanwijzen en met indrukken zijn niet gedaan in het smalle venster. Draai states opnieuw.", fixedBy: "sweep" });
    if (hoverCoverage?.states === undefined || pressCoverage?.states === undefined) coverage.push({ check: "coverage", page: null, url: null, state: "default", missingNl: "De proeven met aanwijzen en met indrukken zijn niet gedaan in de toestanden van het sitemodel. Draai states opnieuw.", fixedBy: "sweep" });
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

  return { coverage, warnings, limitations };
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
  const open = sweepCoverageGaps(run).coverage.filter((gap) => gap.limitationNl === undefined && acceptedGapFor(run.siteModel, gap) === undefined);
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
  return `de veegronde van deze ronde is nog niet af: ${parts.join("; ")}. Draai sweep opnieuw en daarna tasks`;
}
