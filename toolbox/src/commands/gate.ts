import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { PNG } from "pngjs";
import { bansOfRun, NOT_ALLOWED, notAllowed } from "../lib/bans.ts";
import { readJson, sha256, sha256File, writeFileAtomic, writeJson } from "../lib/canonical.ts";
import { imagesNotSeen, imagesNotSeenIn, imagesNotSeenNl, IMAGES_NOT_SEEN_PROBLEM_NL } from "../lib/images-not-seen.ts";
import { startedDownload } from "../lib/documents.ts";
import { enginesToRetry, enginesWithoutResult, type EngineRun } from "../lib/engines.ts";
import { partNotLoadedNl, expectedFocusable, reachedByKeyboard, representativePages } from "../lib/extractors.ts";
import { isNotMeasured } from "../lib/not-measured.ts";
import { type Manifest, type ManifestStep, stepStart, writeManifest } from "../lib/manifest.ts";
import { fill, readTemplate } from "../lib/templates.ts";
import { exploreRoundBudget, exploreTime as exploreTimeOf, exploreTotalMinutes, sweepMinutes, type Outage } from "../lib/explore-budget.ts";
import { makeWorkDir } from "../lib/workdir.ts";
import { notFoundProbes, siteHosts, siteLabel } from "../lib/origins.ts";
import { OPERABLE_KIND_NL, uncoveredOperables, type CountedGroup, type CountedPage } from "../lib/operables.ts";
import { cliCall } from "../lib/commands.ts";
import { loadRun, type PageData, type RunData } from "../lib/rundata.ts";
import { requestVerdict } from "../lib/sendrefusals.ts";
import { acceptedGapFor, frameAddress, frameEntry, frameStanding, pageTypeOf, REVIEW_STATE_CHECK, searchTermForRun, type AcceptedGapDecider, type Component, type SiteModel } from "../lib/sitemodel.ts";
import { isLasting, newestPerOrigin, refusedRunNl, siteOutages } from "../session/blockade.ts";
import { drawMarks } from "../session/marks.ts";
import { coversContent, type Overlay } from "../session/recipe.ts";
import type { CapturedState, StatePicture } from "./modelsweep.ts";
import { regionPlaceNl } from "../session/effect.ts";
import { missedNl } from "../lib/sweepstamp.ts";
import { fixedByReason, mostOfSample, PERSON_ONLY_NL, REFUSED_FOR_RUN, sweepCoverageGaps, sweepRunGaps, unmeasuredPagesOf } from "../lib/sweep-coverage.ts";

/**
 * The evidence gate: is what the sweep collected good enough to judge a site on? First
 * fixed checks on the numbers, then an agent that looks at one sheet of pictures per page
 * type and answers a fixed list of questions. A run that does not pass goes back to the
 * explorer with the gaps, or, when a new sweep can close them, to the sweep; it does not go
 * on to the judging.
 */

/** A page counts for the Tab check when it has at least this many links and controls. */
export const MIN_FOCUSABLE_FOR_SHARE = 5;
/** Below this share of links and controls reached with the keyboard, the walk did not get to the page. */
export const MIN_TAB_REACH = 0.5;
/** Below this share of components and processes of the site model that opened, the model does not describe the site. */
export const MIN_COMPONENTS_OPENED = 0.8;
/** A fixed or sticky element that takes more than this share of the window covers the page, when it lies over text or controls of the page. */
export const MAX_OVERLAY_SHARE = 0.15;
/** ...and when that is so on more than this share of the pages, it is not one page's design but something over the site. */
export const OVERLAY_PAGE_SHARE = 0.5;
/** How often an insufficient run may go back to the explorer. */
export const MAX_RETURNS_TO_EXPLORER = 2;
/** How often the sweep may run again after one round of the explorer before what it still could not measure goes to the explorer. */
export const MAX_RESWEEPS = 2;
/** How many sheets one reviewing agent gets. Every page type has a sheet; a site with more page types than this gets more than one task, each with answers of its own. */
export const SHEETS_PER_TASK = 8;
/** A walk whose stops all lie in one block, on a page with at least twice as many visible links and controls, never got out of that block. */
export const CONTAINED_WALK_FACTOR = 2;

export interface Gap {
  /** Name of the check that found it. */
  check: string;
  /** Label of the page in the sample, when the gap is on one page. */
  page: string | null;
  url: string | null;
  /** "default" for the page as the sweep measured it, or the id of a state of the site model. */
  state: string;
  /** Id of the component of the site model, for a gap about one component. */
  component?: string;
  /** What is missing, in Dutch: this is what the explorer reads. */
  missingNl: string;
  measured?: Record<string, unknown>;
  /** Who can close it: "sweep" when running the sweep again can (a measurement failed, timed out or is missing), "explorer" otherwise. Absent in a gate.json from before this was asked. */
  fixedBy?: "sweep" | "explorer";
  /** For a gap of the sweep that the explorer cannot close either: what it says as a limitation when no new sweep is left, instead of going to the explorer. Absent otherwise. */
  limitationNl?: string;
  /** Only a person can accept it: more than half of the sample was not measured. */
  personOnly?: true;
}

export interface Check {
  name: string;
  ok: boolean;
  noteNl: string;
}

export interface Tile {
  nr: number;
  /** "default", "narrow", "taborder", or the id of a captured state. */
  state: string;
  file: string;
  descriptionNl: string;
  /** Hosts outside the run that were refused in this state and not on a plain page load: what comes from there is not in the picture. */
  refusedHosts?: string[];
}

export interface Sheet {
  pageType: string;
  page: string;
  url: string;
  file: string;
  sha256: string;
  tiles: Tile[];
  componentsNl: string[];
  /** Components the site model has on every page (`"pageTypes": "all"`), named apart so a reviewer does not take them for missing. Absent when there are none. */
  everywhereNl?: string[];
  /** The processes of the site model that belong to this page type, or whose recipe operates a control counted on it. Absent in older runs. */
  processesNl?: string[];
  /** The controls the code counted on this page and found operated or named by the model, with by what. Absent when nothing was counted. */
  controlsNl?: string[];
  /** Players and self-moving content the site model names for this page type. */
  contentNl?: string[];
  /** The embedded windows on this page that the site model classifies under `frames`, of whatever class. */
  framesNl?: string[];
  /** The single-character keys the page reacted to in the sweep, with what changed. Absent in older runs. */
  keysNl?: string[];
  /** Set when the sweep counted no Tab stop and nothing to operate on the page: the answer about the Tab order is then no gap. */
  nothingToOperate?: true;
  /** How many Tab stops the walk counted on the page, whether tile 3 ends before the bottom of the page, and whether the walk stopped before the end of the Tab order. Absent in older runs. */
  tabStops?: { count: number; cut: boolean; endedEarly?: true };
}

export interface Gate {
  sufficient: boolean;
  /**
   * deterministic: the fixed checks found gaps the review does not wait for, because a new sweep has to close them first or no
   * return to the explorer is left. review-pending: the pictures have not been judged yet; gaps of the fixed checks that only the
   * explorer can close may be open, so that a return hands him every gap at once. complete: both were done.
   */
  stage: "deterministic" | "review-pending" | "complete";
  /** What comes next: on to the tasks, the review of the pictures, the sweep again, back to the explorer, or no evaluation. Absent in a gate.json from before this was asked. */
  next?: "proceed" | "review" | "sweep" | "explore" | "stop";
  /** How many gaps were left after every return to the explorer and became limitations instead of stopping the run (#318). Absent when none. */
  degraded?: number;
  /** How many times the explorer has been given a task for this run, and how often the run may still go back. */
  exploreRound: number;
  returnsLeft: number;
  /**
   * The minutes of every round of the exploration together, from `explore` to the verdict of the gate, what the rounds used up to
   * this verdict, what a sweep of this run takes, and whether that sweep no longer fits for another round. Absent in a run from before the total (#730).
   * Of what was used, `explorerMinutes` went to the explorer itself. An outage of the site (`outageMinutes`) and the rest that was no exploring or
   * measuring (`otherMinutes`), such as a step that failed and ran again, do not count (#903).
   */
  exploreTime?: { totalMinutes: number; usedMinutes: number; explorerMinutes: number; outageMinutes: number; otherMinutes: number; sweepMinutes: number; spent: boolean };
  /** How many times collect ran again since the last task for the explorer, and how often a gap the sweep can close may still send the run back to the sweep. */
  resweeps?: number;
  resweepsLeft?: number;
  hasSiteModel: boolean;
  thresholds: Record<string, number>;
  checks: Check[];
  gaps: Gap[];
  /** Gaps the explorer confirmed as a property of the site; they do not make the evidence insufficient. */
  accepted: (Gap & { reasonNl: string; observation: string; decidedBy: AcceptedGapDecider })[];
  warnings: Gap[];
  /** What cannot be examined at all with the limits an evaluation keeps to, such as content that only loads with a write request. It does not send the run back; it has to reach the report. */
  limitations: Gap[];
  /** What the reviewing agent saw and wanted to pass on, without it counting for or against the evidence. */
  remarks: { pageType: string; remarkNl: string }[];
  review: {
    /** The first task and where its answers go; the only one for a site with at most SHEETS_PER_TASK page types. */
    task: string;
    answers: string;
    /** Every task of the review, each for an agent of its own. */
    tasks: { task: string; answers: string; pageTypes: string[] }[];
    answered: boolean;
    /** An agent of the review could not see the sheets, and what a person does next. Absent when none said so (#800). */
    imagesNotSeen?: string;
    sheets: Sheet[];
    /** Page types nobody can look at: there is no picture of any of their pages. Each is a gap of the check "sheets". */
    withoutSheet: string[];
    /** Where the remarks of the review are kept for the walk-through and the judges. */
    candidates: string;
  };
}

const THRESHOLDS = { MIN_FOCUSABLE_FOR_SHARE, MIN_TAB_REACH, MIN_COMPONENTS_OPENED, MAX_OVERLAY_SHARE, OVERLAY_PAGE_SHARE, MAX_RETURNS_TO_EXPLORER, MAX_RESWEEPS };
const percent = (share: number): string => `${Math.round(share * 100)}%`;
const where = (element: { path: string[] }): string => element.path.join(" >>> ");

export { fixedByReason } from "../lib/sweep-coverage.ts";

const plain = (text: string): string => ` ${text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;

/**
 * Where the sweep opened a component that the explorer could not open, because it is only on
 * screen between the widths every page is measured at: the controls the widths probe found
 * there and opened, on a page of a type the component stands on, whose visible name the model
 * uses for the component. When more controls carry that name, the ones whose region the model
 * names as well are taken. Empty when there is no such opening.
 */
export function openedBetweenWidths(run: RunData, component: Pick<Component, "id" | "descriptionNl" | "pageTypes">): { page: string; width: number; control: string; showed: string[] }[] {
  const model = run.siteModel;
  if (!model) return [];
  const said = plain(`${component.id.replace(/-/g, " ")} ${component.descriptionNl}`);
  const urls = new Set(model.pageTypes.filter((type) => component.pageTypes.includes(type.id)).flatMap((type) => type.pages));
  const found: { page: string; width: number; control: string; showed: string[]; regionNamed: boolean }[] = [];
  for (const page of run.pages.filter((entry) => urls.has(entry.item.url) && entry.widths)) {
    for (const at of page.widths!.measuredAt) {
      for (const opened of at.opened) {
        const showed = [...opened.controls, ...opened.text];
        if (opened.failedNl || showed.length === 0) continue;
        const [, name = "", region = ""] = /^\S+ "(.*)" \[(.*)\]$/.exec(opened.control) ?? [];
        if (plain(name).trim() === "" || !said.includes(plain(name))) continue;
        const regionName = region.includes(":") ? region.slice(region.indexOf(":") + 1) : "";
        found.push({ page: page.label, width: at.width, control: opened.control, showed, regionNamed: regionName !== "" && said.includes(plain(regionName)) });
      }
    }
  }
  const named = found.filter((entry) => entry.regionNamed);
  return (named.length > 0 ? named : found).map(({ regionNamed: _regionNamed, ...entry }) => entry);
}

/** The check that the site model is the one check-site passed. The model cannot accept a gap of it: that would be the model approving itself. */
const SITE_MODEL_CHECKED = "site-model-checked";

/** The fixed checks. Pure: the same run data always gives the same gaps. */
export function gateChecks(run: RunData): { checks: Check[]; gaps: Gap[]; warnings: Gap[]; limitations: Gap[] } {
  const checks: Check[] = [];
  const gaps: Gap[] = [];
  const warnings: Gap[] = [];
  const limitations: Gap[] = [];
  const model = run.siteModel ?? null;
  const on = (page: PageData): Pick<Gap, "page" | "url"> => ({ page: page.label, url: page.item.url });
  const add = (name: string, found: Gap[], okNote: string): void => {
    gaps.push(...found);
    checks.push({ name, ok: found.length === 0, noteNl: found.length === 0 ? okNote : `${found.length} ${found.length === 1 ? "gat" : "gaten"}` });
  };

  // 0. The model itself. The sweep refuses one that check-site rejected or did not see as it is now, so the measurements are of an
  // earlier model, and every check below that reads the model goes by something nobody replayed.
  if (model) add(SITE_MODEL_CHECKED, run.siteModelRefusal ? [{ check: SITE_MODEL_CHECKED, page: null, url: null, state: "default", missingNl: `Het sitemodel geldt niet: ${run.siteModelRefusal}. De metingen horen bij een eerdere versie van het model. Herstel het tot check-site slaagt en draai daarna de veegronde opnieuw.`, fixedBy: "explorer" }] : [], "check-site keurde het sitemodel goed zoals het er nu ligt");

  // 1. Pages that did not load: what was recorded for them is an error page.
  const probes = notFoundProbes(run.inventory);
  const notFound = (page: PageData): boolean => probes.includes(page.item.url) || /404/.test(page.item.reason);
  // What the page answered when it was measured says what was recorded; an older run only knows what the inventory got.
  const statusOf = (page: PageData): number | null => page.facts.status ?? page.item.status;
  const isError = (status: number | null): boolean => status === null || status >= 400;
  const loadFailed = run.pages.filter((page) => !notFound(page) && isError(statusOf(page)));
  // An embedded window that the model names as a component nobody can operate (no recipe, with the reason) does not load for
  // the tools either: that is the same limitation as frame-not-operated below, not a gap the explorer can close.
  const unoperable = (page: PageData): Component | null => {
    if (!model || page.item.kind !== "embedded") return null;
    let address: string;
    try {
      address = frameAddress(page.item.url);
    } catch {
      return null;
    }
    return model.components.find((component) => component.recipe === null && component.frame !== undefined && frameAddress(component.frame) === address) ?? null;
  };
  const failed = loadFailed.filter((page) => !unoperable(page));
  for (const page of loadFailed.filter((entry) => unoperable(entry))) {
    limitations.push({ check: "frame-not-loaded", ...on(page), state: "default", missingNl: `Dit ingesloten venster gaf bij het laden ${statusOf(page) === null ? "geen antwoord" : `status ${statusOf(page)}`}. Het sitemodel noemt het als onderdeel "${unoperable(page)!.id}" dat niet te bedienen is; wat in het venster staat, is niet gemeten.`, measured: { status: statusOf(page) } });
  }
  // Neither of these can be closed by a new sweep or by the explorer: they are said in the report as what was not measured.
  for (const entry of run.collectFailed ?? []) {
    if (entry.item.kind === "embedded") limitations.push({ check: "frame-not-loaded", page: entry.label, url: entry.item.url, state: "default", missingNl: `Dit ingesloten venster is niet los gemeten (${entry.error}). Het staat wel op de pagina waarop het voorkomt, en die is gemeten.` });
  }
  // The stages of the sweep and the pages collect could not measure are the sweep's too, and `tasks` refuses on the same gaps (#765).
  const sweepRun = sweepRunGaps(run);
  for (const entry of run.inventory.skipped.filter((skipped) => skipped.reason.startsWith("failed to load") && !startedDownload(skipped.reason))) {
    limitations.push({ check: "page-not-loaded", page: null, url: entry.url, state: "default", missingNl: `Deze pagina laadde niet tijdens de inventaris en is niet onderzocht (${entry.reason}).` });
  }
  // A page that loaded during the inventory and not any more: it can be away for a moment, so a new sweep looks first. After that
  // it is a limitation, unless most of the sample is gone, together with the pages that could not be measured: then there is nothing to judge.
  const wentAway = failed.filter((page) => !isError(page.item.status));
  const mostGone = mostOfSample(run, failed.length + unmeasuredPagesOf(run).length);
  add(
    "pages-loaded",
    [
      ...failed.filter((page) => !wentAway.includes(page)).map((page) => ({ check: "pages-loaded", ...on(page), state: "default", missingNl: `De pagina gaf bij het laden ${statusOf(page) === null ? "geen antwoord" : `status ${statusOf(page)}`}. Wat is vastgelegd, is een foutpagina.`, measured: { status: statusOf(page) } })),
      ...wentAway.map((page) => ({
        check: "pages-loaded",
        ...on(page),
        state: "default",
        missingNl: `De pagina gaf bij het meten status ${statusOf(page)}, terwijl ze tijdens de inventaris nog laadde (status ${page.item.status}). Wat is vastgelegd, is een foutpagina.`,
        measured: { status: statusOf(page), inventoryStatus: page.item.status },
        fixedBy: "sweep" as const,
        ...(mostGone ? {} : { limitationNl: `De pagina laadde tijdens de inventaris nog (status ${page.item.status}), maar gaf bij het meten steeds status ${statusOf(page)}. Wat is vastgelegd, is een foutpagina; de pagina zelf is niet onderzocht. Een oordeel over deze pagina zegt niets over de pagina die er stond.` }),
      })),
      ...sweepRun.pagesLoaded,
    ].map((gap) => (mostGone ? { ...gap, personOnly: true as const } : gap)),
    `${run.pages.length} pagina's geladen`,
  );
  // An origin that refused the evaluation for the rest of the run, or a firewall that still refuses it: what had to be measured after that is missing.
  add(
    "site-answered",
    // Only the newest entry of an origin counts: a later refusal, or a question loep asked after it, supersedes an older one (#585).
    (run.blockades ?? []).filter((entry) => !entry.back && newestPerOrigin(run.blockades ?? []).has(entry) && (isLasting(entry) || entry.reason === "refused")).map((entry) => ({ check: "site-answered", page: null, url: entry.url, state: "default", missingNl: refusedRunNl(entry), measured: { origin: entry.origin, reason: entry.reason, at: entry.at } })),
    "geen origin heeft verzoeken van het onderzoek geweigerd",
  );
  // Left under skipped by an inventory from before such downloads were counted as documents, or on an origin outside the run.
  for (const entry of run.inventory.skipped.filter((candidate) => candidate.reason.startsWith("failed to load") && startedDownload(candidate.reason))) {
    warnings.push({ check: "download-not-a-page", page: null, url: entry.url, state: "default", missingNl: "Dit adres is geen pagina: de browser bood het aan als download. De inventaris telde het niet als document, dus het staat niet bij de documenten en is niet onderzocht." });
  }

  // 2. Frames that are counted as pages.
  const embedded = run.pages.filter((page) => page.item.kind === "embedded");
  const frameGaps: Gap[] = [];
  if (model) {
    for (const page of embedded) {
      const entry = frameEntry(model, page.item.url);
      if (!entry) frameGaps.push({ check: "frames-as-pages", ...on(page), state: "default", missingNl: "Dit ingesloten venster is in het sitemodel niet ingedeeld en telt nu als pagina. Deel het in onder frames." });
      else if (!frameStanding(entry).counts) frameGaps.push({ check: "frames-as-pages", ...on(page), state: "default", missingNl: `Dit venster telt volgens het sitemodel niet mee (${frameStanding(entry).labelNl}) en hoort geen pagina te zijn. Maak de steekproef opnieuw nadat het sitemodel is gecontroleerd.` });
    }
  }
  add("frames-as-pages", frameGaps, `${embedded.length} ingesloten ${embedded.length === 1 ? "venster telt" : "vensters tellen"} als pagina${model ? ", alle ingedeeld als venster dat meetelt" : ""}`);

  // 3. How much of each page the Tab walk reached.
  const reachGaps: Gap[] = [];
  let lowest = 1;
  for (const page of run.pages) {
    const expected = expectedFocusable(page);
    if (expected.length < MIN_FOCUSABLE_FOR_SHARE) continue;
    const reached = reachedByKeyboard(page);
    const share = expected.filter((element) => reached.has(where(element))).length / expected.length;
    lowest = Math.min(lowest, share);
    if (share < MIN_TAB_REACH) {
      const stops = page.tabwalk.stops;
      const inside = stops.length > 0 ? ` De ${stops.length} stops begonnen bij ${where(stops[0]!).slice(0, 80)}.` : "";
      reachGaps.push({ check: "tab-reach", ...on(page), state: "default", missingNl: `De Tab-proef bereikte ${percent(share)} van de ${expected.length} links en bedieningselementen (${stops.length} stops, uitkomst ${page.tabwalk.outcome}).${inside} Zoek uit wat de focus vasthoudt of wat over de pagina ligt.`, measured: { share: Math.round(share * 100) / 100, expected: expected.length, stops: stops.length, outcome: page.tabwalk.outcome } });
    }
  }
  add("tab-reach", reachGaps, `laagste aandeel bereikt op een pagina: ${percent(lowest)}`);

  // 3b. A walk that went round inside one block, such as a banner that holds focus, says "completed" and saw nothing of the page.
  const containedGaps: Gap[] = [];
  for (const page of run.pages) {
    const stops = page.tabwalk.stops;
    const visible = [...page.facts.links, ...page.facts.controls].filter((element) => element.visible).length;
    if (stops.length < 1 || visible < MIN_FOCUSABLE_FOR_SHARE || visible < CONTAINED_WALK_FACTOR * stops.length) continue;
    const block = commonBlock(stops.map((stop) => where(stop)));
    if (block) containedGaps.push({ check: "tab-contained", ...on(page), state: "default", missingNl: `Alle ${stops.length} Tab-stops liggen in één blok (${block.slice(0, 100)}), terwijl de pagina ${visible} zichtbare links en bedieningselementen heeft. De Tab-proef is dat blok niet uit gekomen (uitkomst ${page.tabwalk.outcome}); de pagina zelf is met het toetsenbord niet onderzocht. Is dit een blokkade, neem haar dan op in het sitemodel.`, measured: { stops: stops.length, visible } });
  }
  add("tab-contained", containedGaps, "geen Tab-proef bleef binnen één blok");

  // 3c. What the sweep owes for every page and every state of the site model: the gaps of the gate's `coverage`
  // check, from the same definition `tasks` refuses on (#765).
  const swept = sweepCoverageGaps(run);
  const coverageGaps: Gap[] = [...swept.coverage];
  // These warnings used to be interleaved with the Tab warning below. Nothing reads their order: gate.json only counts
  // them, and the review skips a state by its check. They come as one block because `tasks` shares this definition.
  warnings.push(...swept.warnings);
  limitations.push(...swept.limitations);
  // The Tab walk in the narrow window, next to what there is to reach there. A warning: the walk in the default window decides whether the evidence is enough.
  for (const page of run.pages) {
    if (!page.tabwalkNarrow || !page.narrow) continue;
    const expected = expectedFocusable({ facts: page.narrow } as unknown as PageData);
    if (expected.length < MIN_FOCUSABLE_FOR_SHARE) continue;
    const stops = new Set(page.tabwalkNarrow.stops.map((stop) => where(stop)));
    const share = expected.filter((element) => stops.has(where(element))).length / expected.length;
    if (share < MIN_TAB_REACH) warnings.push({ check: "tab-reach-narrow", ...on(page), state: "default", missingNl: `In het smalle venster bereikte de Tab-proef ${percent(share)} van de ${expected.length} links en bedieningselementen (${stops.size} stops, uitkomst ${page.tabwalkNarrow.outcome}).` });
  }
  add("coverage", coverageGaps, "elke pagina en elke toestand heeft de metingen die de veegronde moet leveren");

  // 4. Walks that ended in a trap, or in a loop only another key than Tab gets out of.
  const trapped = run.pages.filter((page) => page.tabwalk.outcome === "trapped" || page.tabwalk.outcome === "tab-loop");
  add(
    "tab-trapped",
    trapped.map((page) => ({ check: "tab-trapped", ...on(page), state: "default", missingNl: `De Tab-proef kwam drie keer op dezelfde plek uit en stopte: ${where(page.tabwalk.stops.at(-1)!).slice(0, 120)}. Wat daarna in de Tab-volgorde komt, is niet onderzocht. ${page.tabwalk.wayOut ? `Met ${page.tabwalk.wayOut.key} komt de focus er wel uit, dus het is geen toetsenbordval; ga na of Tab de rest van de pagina bereikt.` : "Ga na of dit een echte toetsenbordval is."}`, measured: { stops: page.tabwalk.stopCount } })),
    "geen enkele Tab-proef liep vast",
  );
  for (const page of run.pages.filter((entry) => entry.tabwalk.outcome === "limit-reached" || entry.tabwalk.outcome === "navigated-on-focus" || entry.tabwalk.outcome === "focus-lost")) {
    warnings.push({ check: "tab-walk-ended-early", ...on(page), state: "default", missingNl: `De Tab-proef eindigde met "${page.tabwalk.outcome}" na ${page.tabwalk.stopCount} stops.` });
  }
  for (const page of run.pages.filter((entry) => (entry.tabwalk.focusThrownAwayBy ?? []).length > 0)) {
    const thrower = page.tabwalk.focusThrownAwayBy![0]!;
    warnings.push({ check: "focus-thrown-away", ...on(page), state: "default", missingNl: `Het element ${thrower.tag} "${thrower.text.slice(0, 40)}" gooit de focus weg zodra het die krijgt. De Tab-proef is daarachter verder gegaan; een gebruiker met een toetsenbord komt daar niet. Dat is een bevinding voor de beoordeling, geen gat in het bewijs.` });
  }

  // A page taller than a picture may be: what stands below the limit is in no screenshot, and its contrast is not measured.
  for (const page of run.pages.filter((entry) => entry.facts.screenshotClippedAt)) {
    const { pageHeight, limit } = page.facts.screenshotClippedAt!;
    limitations.push({ check: "screenshot-clipped", ...on(page), state: "default", missingNl: `De pagina is ${pageHeight} pixels hoog. De schermafbeeldingen stoppen bij ${limit} pixels; wat daaronder staat, is op geen schermafbeelding te zien. Het contrast daar is wel gemeten, in afbeeldingen verder op de pagina.`, measured: { pageHeight, limit } });
  }

  // A rule engine that gave no answer on a page or in a state: what it would have found there cannot be established, and its silence must not read as clean (#143).
  // An engine that ran out of time and was not tried again yet is a measurement that failed: a new sweep measures it once more
  // (enginesToRetry), and only when it runs out of time again is it a limitation. Any other failure of an engine is one straight away.
  const withoutResult = (runs: [string, EngineRun | undefined][]): { again: string; stays: string } => {
    const retry = enginesToRetry(runs.map(([, engines]) => engines));
    const told = runs.flatMap(([where, engines]) => enginesWithoutResult(engines).map((entry) => ({ again: retry.some((other) => other.engine === entry.engine && other.error === entry.error), text: `${entry.engine}${where ? ` ${where}` : ""}: ${entry.error.slice(0, 200)}` })));
    const listed = (again: boolean): string => told.filter((entry) => entry.again === again).map((entry) => entry.text).join("; ");
    return { again: listed(true), stays: listed(false) };
  };
  const engineGaps: Gap[] = [];
  const limitationNl = (where: "pagina" | "toestand", told: string): string => `Een regelset gaf ${where === "pagina" ? "op deze pagina" : "in deze toestand"} geen uitslag (${told}). Wat die regelset hier zou vinden, kan niet worden vastgesteld; dat er geen bevinding van in het bewijs staat, betekent niet dat de ${where} zonder fouten is.`;
  const retryNl = (where: "pagina" | "toestand", told: string): string => `Een regelset gaf ${where === "pagina" ? "op deze pagina" : "in deze toestand"} geen uitslag binnen de tijd (${told}). Dat ligt meestal aan een drukke machine. Draai collect opnieuw: dat meet dit nog één keer. Geeft de regelset dan weer geen uitslag, dan wordt het een beperking.`;
  type EngineCheck = { place: Pick<Gap, "page" | "url" | "state">; where: "pagina" | "toestand"; runs: [string, EngineRun | undefined][] };
  const engineChecks: EngineCheck[] = [
    ...run.pages.map((page): EngineCheck => ({ place: { ...on(page), state: "default" }, where: "pagina", runs: [["in licht", page.engines?.light], ["in donker", page.engines?.dark]] })),
    ...(run.siteStates?.states ?? []).map((state): EngineCheck => ({ place: { page: null, url: state.url, state: state.id }, where: "toestand", runs: [["", run.stateEvidence?.[state.id]?.engines]] })),
  ];
  for (const { place, where, runs } of engineChecks) {
    const told = withoutResult(runs);
    if (told.again) engineGaps.push({ check: "engine-without-result", ...place, missingNl: retryNl(where, told.again), fixedBy: "sweep", limitationNl: limitationNl(where, told.again) });
    if (told.stays) limitations.push({ check: "engine-without-result", ...place, missingNl: limitationNl(where, told.stays) });
  }
  add("engine-without-result", engineGaps, "geen regelset wacht na een tijdgrens nog op een nieuwe meting");

  // A state captured while a stylesheet or script of the site itself did not arrive: the picture and the measurements are not
  // those of the state a visitor gets. A new sweep captures it again; the explorer has nothing to change in the model.
  const notLoadedGaps: Gap[] = (run.siteStates?.states ?? [])
    .filter((state) => state.reached && (state.notLoaded ?? []).length > 0)
    .map((state) => ({
      check: "state-resource-not-loaded",
      page: null,
      url: state.url,
      state: state.id,
      missingNl: `Bij het vastleggen van deze toestand ${missedNl(state.notLoaded!)}. Het beeld en de metingen zijn daardoor niet die van de toestand zoals een bezoeker haar krijgt. Draai collect opnieuw: dat legt deze toestand nog een keer vast.`,
      fixedBy: "sweep" as const,
      // For the reader of the report. Whether a visitor gets the file is not known: a file that keeps missing can be the site itself.
      limitationNl: `Bij het vastleggen van deze toestand ${missedNl(state.notLoaded!, true)}. Het beeld en de metingen van deze toestand zijn gemaakt zonder ${state.notLoaded!.length === 1 ? "dat bestand" : "die bestanden"}. Of een bezoeker ${state.notLoaded!.length === 1 ? "het" : "ze"} wel krijgt, is niet vastgesteld.`,
    }));
  add("state-resource-not-loaded", notLoadedGaps, "elke toestand is vastgelegd met de stylesheets en scripts van de site zelf");

  // A state whose picture missed it: what it changed was not in the window, or it was gone by the time of the picture. The sweep
  // frames the picture on what the recipe changed and opens the state once more when it was gone, so a new sweep takes the picture
  // again. The recipe did open the state: the explorer has nothing to change, and no reviewer gets a picture that does not show it.
  // A picture that was already taken again does not come a third time: the sweep reuses it, so it is a limitation at once.
  const missedStates = (run.siteStates?.states ?? []).filter((state) => state.reached && missedInPicture(state) !== null);
  const pictureLimitationNl = (state: CapturedState): string => `${missedInPicture(state)!} Dat gebeurde ook bij een nieuwe opname. Er is van deze toestand geen beeld dat haar toont; de metingen zijn wel gedaan.`;
  const pictureGaps: Gap[] = missedStates
    .filter((state) => !state.picture?.retaken)
    .map((state) => ({
      check: STATE_NOT_IN_PICTURE,
      page: null,
      url: state.url,
      state: state.id,
      missingNl: `${missedInPicture(state)!} Het beeld toont de toestand dus niet, en gaat niet naar de beoordeling. Draai collect opnieuw: dat maakt het beeld nog een keer.`,
      fixedBy: "sweep" as const,
      limitationNl: pictureLimitationNl(state),
    }));
  for (const state of missedStates.filter((state) => state.picture?.retaken)) limitations.push({ check: STATE_NOT_IN_PICTURE, page: null, url: state.url, state: state.id, missingNl: pictureLimitationNl(state) });
  add(STATE_NOT_IN_PICTURE, pictureGaps, "elke toestand staat in haar eigen beeld");

  // A page measured while a stylesheet or script of the site itself did not arrive: what was measured is not the page a visitor gets.
  // A new sweep measures it once more; missed again there, it is a limitation: a file that keeps missing can be the site itself.
  const pageNotLoadedGaps: Gap[] = [];
  for (const page of run.pages) {
    const missed = page.facts.notLoaded ?? [];
    if (missed.length === 0) continue;
    const limitationNl = `Bij het meten van deze pagina ${missedNl(missed, true)}. Metingen van deze pagina zijn gedaan zonder ${missed.length === 1 ? "dat bestand" : "die bestanden"}. Of een bezoeker ${missed.length === 1 ? "het" : "ze"} wel krijgt, is niet vastgesteld.`;
    const place = { check: "page-resource-not-loaded", ...on(page), state: "default" };
    if (page.facts.notLoadedAgain) limitations.push({ ...place, missingNl: limitationNl });
    else
      pageNotLoadedGaps.push({
        ...place,
        missingNl: `Bij het meten van deze pagina ${missedNl(missed)}. Metingen van deze pagina zijn daardoor gedaan zonder ${missed.length === 1 ? "dat bestand" : "die bestanden"}, en niet op de pagina zoals een bezoeker haar krijgt. Draai collect opnieuw: dat meet deze pagina nog een keer. Komt het bestand dan weer niet binnen, dan wordt het een beperking.`,
        fixedBy: "sweep",
        limitationNl,
      });
  }
  add("page-resource-not-loaded", pageNotLoadedGaps, "elke pagina is gemeten met de stylesheets en scripts van de site zelf");

  // A part of another party that shows an error only because its request did not get through in this run: not measured, and no content of the site (#973).
  for (const page of run.pages) {
    const found = page.partsNotLoaded;
    if (!found) continue;
    const place = { check: "outside-part-not-loaded", ...on(page), state: "default" };
    if (isNotMeasured(found)) limitations.push({ ...place, missingNl: `Verzoeken van een andere partij kwamen er in deze run niet door, en ${found.reasonNl}.` });
    else for (const part of found.parts.filter((entry) => entry.texts.length > 0)) limitations.push({ ...place, missingNl: `Niet geladen: het onderdeel van ${part.party} op deze pagina. ${partNotLoadedNl(part)} Wat het onderdeel een bezoeker toont, is niet onderzocht.` });
  }

  // 5. The sweep itself must be complete, from the same definition `tasks` refuses on (#765).
  add("sweep-complete", sweepRun.sweepComplete, "collect, contrast en states hebben gedraaid");
  for (const skipped of run.states?.skipped ?? []) {
    const page = run.pages.find((entry) => entry.label === skipped.page);
    warnings.push({ check: "step-skipped", page: skipped.page, url: page?.item.url ?? null, state: "default", missingNl: `Een stap van de interactieproef is niet afgemaakt: ${skipped.step}.` });
  }

  // A write request to an origin the run may send to is held back only by a refusal that is not
  // about permission: the budget, the boundary or the site. A plain refusal is from before that
  // right, and a model from that round names no reason a component cannot be examined (#724).
  const holdsBack = (request: { method?: unknown; address?: unknown }): boolean => {
    if (typeof request.method !== "string" || typeof request.address !== "string") return true;
    if (["GET", "HEAD"].includes(request.method.toUpperCase())) return true;
    return requestVerdict(run.writes, run.sendRefusals ?? [], run.writesSent ?? [], request.method, request.address).holds;
  };

  // What loep was not allowed to open is no gap for the explorer: the report says that it was not examined.
  const closedChats = bansOfRun(run.dir).chatNl;
  const keptShut = (component: { type: string; recipe: string | null; notOpenedNl?: string }): boolean => component.recipe === null && (notAllowed(component.notOpenedNl) || (component.type === "chat" && closedChats !== null));

  // 6. Components: did what the model describes open?
  const componentGaps: Gap[] = [];
  let componentNote = "";
  if (model && run.siteStates) {
    const urlOf = (pageTypes: string[]): string | null => model.pageTypes.find((type) => pageTypes.includes(type.id))?.representative ?? null;
    const label = (url: string | null): string | null => run.pages.find((page) => page.item.url === url)?.label ?? null;
    // A component that needs a request an evaluation does not send cannot be opened by anyone: it is a limitation, not a failure of the model.
    // Nor can the tools operate what stands inside an embedded window: named in the model, it is a limitation too.
    const notExaminable = new Set(model.components.filter((component) => component.recipe === null && ((component.blockedRequests ?? []).some(holdsBack) || component.frame !== undefined || keptShut(component))).map((component) => component.id));
    // A state that the run was refused for the rest of it is not a gap of its own: the site-answered gap covers it.
    const openable = run.siteStates.states.filter((state) => state.kind !== "blocker" && !(state.kind === "component" && notExaminable.has(state.modelId)) && !REFUSED_FOR_RUN.test(state.reasonNl ?? ""));
    // A component that only stands between the measured widths and that the sweep opened there has been looked at: that opening is the evidence.
    const seenBetween = new Map<string, ReturnType<typeof openedBetweenWidths>>();
    for (const state of openable.filter((entry) => !entry.reached && entry.kind === "component")) {
      const component = model.components.find((entry) => entry.id === state.modelId);
      const opened = component ? openedBetweenWidths(run, component) : [];
      if (opened.length > 0) seenBetween.set(state.id, opened);
    }
    const unreached = openable.filter((state) => !state.reached && !seenBetween.has(state.id));
    const share = openable.length === 0 ? 1 : 1 - unreached.length / openable.length;
    const entries = unreached.map((state) => ({ check: "components-opened", page: label(state.url ?? urlOf(state.pageTypes)), url: state.url ?? urlOf(state.pageTypes), state: state.id, missingNl: `Het ${state.kind === "process" ? "proces" : "onderdeel"} "${state.modelId}" is niet geopend: ${(state.reasonNl ?? "onbekende reden").replace(/[.\s]+$/, "")}.`, fixedBy: fixedByReason(state.reasonNl) }));
    if (share < MIN_COMPONENTS_OPENED) componentGaps.push(...entries);
    else warnings.push(...entries);
    componentNote = `${openable.length - unreached.length} van ${openable.length} onderdelen en processen geopend`;
    const betweenNl = [...seenBetween].map(([id, opened]) => {
      const widths = [...new Set(opened.map((entry) => entry.width))].sort((a, b) => a - b);
      const pages = [...new Set(opened.map((entry) => entry.page))];
      return `"${openable.find((state) => state.id === id)!.modelId}" op ${widths.join(" en ")} pixels breed (${pages.slice(0, 3).join(", ")}${pages.length > 3 ? ` en ${pages.length - 3} meer` : ""}: ${opened[0]!.control}, toonde ${opened[0]!.showed.slice(0, 3).join(", ")})`;
    });
    if (betweenNl.length > 0) componentNote += `; alleen op een tussenbreedte bestaand en daar door de veegronde geopend: ${betweenNl.join("; ")}`;
    for (const dismissal of run.siteStates.dismissals.filter((entry) => !entry.dismissed && !REFUSED_FOR_RUN.test(entry.reasonNl ?? ""))) {
      componentGaps.push({ check: "blocker-closed", page: label(dismissal.url), url: dismissal.url, state: "default", missingNl: `De blokkade "${dismissal.blocker}" stond op de pagina en is niet gesloten (${dismissal.where}): ${dismissal.reasonNl ?? "onbekende reden"}.`, fixedBy: fixedByReason(dismissal.reasonNl) });
    }
    for (const blocker of model.blockers) {
      const captured = run.siteStates.states.filter((state) => state.kind === "blocker" && state.modelId === blocker.id);
      // Refused for the rest of the run: the site-answered gap covers it, not the blocker.
      const notRefusedForRun = captured.filter((state) => !REFUSED_FOR_RUN.test(state.reasonNl ?? ""));
      if (captured.length > 0 && captured.every((state) => !state.reached) && notRefusedForRun.length > 0) componentGaps.push({ check: "blocker-captured", page: null, url: null, state: notRefusedForRun[0]!.id, missingNl: `De blokkade "${blocker.id}" is op geen enkel paginatype met de blokkade erop vastgelegd, dus ze is zelf niet te beoordelen: ${notRefusedForRun[0]!.reasonNl ?? ""}`, fixedBy: fixedByReason(notRefusedForRun[0]!.reasonNl) });
    }
  }
  add("components-opened", componentGaps, componentNote || "niets te openen");

  // 6a. A blocker that came up during the interaction probe and stayed: the probes on that page ran with it in the way.
  const probeBlockerGaps: Gap[] = [];
  const seenProbeBlockers = new Set<string>();
  for (const entry of (run.states?.blockers?.notClosed ?? []).filter((item) => !REFUSED_FOR_RUN.test(item.reasonNl ?? ""))) {
    if (seenProbeBlockers.has(`${entry.url}|${entry.blocker}`)) continue;
    seenProbeBlockers.add(`${entry.url}|${entry.blocker}`);
    const page = run.pages.find((candidate) => candidate.item.url === entry.url);
    const reason = (entry.reasonNl ?? "onbekende reden").replace(/[.\s]+$/, "");
    // A blocker that comes up at random, such as a survey, may stay away in a new probe (`states` does not take over a probe a blocker stood in the way of);
    // one that keeps coming is a property of the site the explorer cannot change.
    probeBlockerGaps.push({
      check: "blocker-closed-during-probes",
      page: page?.label ?? null,
      url: entry.url,
      state: "default",
      missingNl: `De blokkade "${entry.blocker}" kwam tijdens de interactieproef op deze pagina op en is niet gesloten: ${reason}. Wat de proeven hier zagen of niet zagen, is gemeten met de blokkade ervoor. Draai states opnieuw; komt de blokkade dan weer, dan wordt het een beperking.`,
      fixedBy: "sweep",
      limitationNl: `De blokkade "${entry.blocker}" kwam tijdens de interactieproef op deze pagina op en ging ook bij een nieuwe meting niet dicht (${reason}). De proeven op deze pagina zijn met de blokkade ervoor gedaan; wat ze daar zagen of niet zagen, zegt niets over de pagina zelf en staat in het dossier als niet onderzochte stap.`,
    });
  }
  add("blocker-closed-during-probes", probeBlockerGaps, "geen blokkade bleef tijdens de interactieproef open staan");

  // 6b. What cannot be examined without a request an evaluation does not send.
  if (model) {
    for (const component of model.components) {
      for (const request of component.blockedRequests ?? []) {
        const where = { page: null, url: model.pageTypes.find((type) => component.pageTypes.includes(type.id))?.representative ?? null, state: component.recipe ?? `component-${component.id}` };
        // A GET is refused only when it goes to a host outside the run: that is a read, and a choice of what the run covers, not a write.
        if (["GET", "HEAD"].includes(String(request.method).toUpperCase())) limitations.push({ check: "needs-host-outside-run", ...where, missingNl: `Niet onderzoekbaar zonder een adres buiten de run: het onderdeel "${component.id}" heeft ${request.method} ${request.address} nodig, en dat adres hoort niet bij de afbakening (inventory --also-origin).` });
        else {
          const verdict = requestVerdict(run.writes, run.sendRefusals ?? [], run.writesSent ?? [], request.method, request.address);
          // A write to an origin the run may send to is not held back by a refusal from before that right, nor by a request the run sent itself (#724).
          if (!verdict.holds) continue;
          // With the right and no send or refusal in this run, the model's claim is unshown: not a refusal of the run (#709).
          if (verdict.basis === "unshown") limitations.push({ check: "unverified-write-request", ...where, missingNl: `Niet vastgesteld of dit verzoek aankomt: het onderdeel "${component.id}" heeft ${request.method} ${request.address} nodig, en ${verdict.whyNl}.` });
          else limitations.push({ check: "needs-write-request", ...where, missingNl: `Niet onderzoekbaar zonder schrijfverzoek: het onderdeel "${component.id}" heeft ${request.method} ${request.address} nodig, en dat verzoek wordt tegengehouden: ${verdict.whyNl}.` });
        }
      }
    }
  }
  if (model) {
    for (const component of model.components.filter(keptShut)) {
      const whyNl = notAllowed(component.notOpenedNl) ? component.notOpenedNl!.trim().slice(NOT_ALLOWED.length + 1).trim() : closedChats!;
      limitations.push({ check: "not-allowed-to-open", page: null, url: model.pageTypes.find((type) => component.pageTypes.includes(type.id))?.representative ?? null, state: `component-${component.id}`, missingNl: `Niet onderzocht: "${component.descriptionNl.replace(/[.\s]+$/, "")}" is niet geopend, want dat was niet toegestaan (${whyNl.replace(/[.\s]+$/, "")}). Wat daarna verschijnt, staat niet in dit onderzoek.` });
    }
    for (const component of model.components.filter((entry) => entry.recipe === null && entry.frame !== undefined && !keptShut(entry))) {
      limitations.push({ check: "frame-not-operated", page: null, url: model.pageTypes.find((type) => component.pageTypes.includes(type.id))?.representative ?? null, state: `component-${component.id}`, missingNl: `Het ingesloten venster ${component.frame} (onderdeel "${component.id}") is niet bediend: ${component.notOpenedNl ?? "geen reden vastgelegd"}. Het staat in de pagina en de bezoeker moet het gebruiken; het is onderzocht zoals het op de pagina staat, niet in een geopende toestand.` });
    }
  }
  // An embedded window that could not be measured where it stands was opened on its own: what it shows there may not be what a visitor gets.
  for (const page of run.pages.filter((entry) => entry.placement?.apartNl)) {
    limitations.push({ check: "frame-measured-apart", ...on(page), state: "default", missingNl: `Dit ingesloten venster is niet gemeten op de pagina waar het staat, maar los geopend: ${page.placement!.apartNl}. Toont het los een foutscherm, dan is de inhoud van het venster niet gemeten.` });
  }
  // Only what the site itself is asked for counts: a measuring beacon of a third party that is refused takes no content away.
  const ownHosts = new Set(run.pages.filter((page) => page.item.kind !== "embedded").map((page) => new URL(page.item.url).host));
  // Every origin of the site counts, also one without a page in the sample.
  try {
    for (const host of siteHosts(run.inventory)) ownHosts.add(host);
  } catch {
    // An inventory without a usable address: only the hosts of the pages count.
  }
  const own = (address: string): boolean => ownHosts.has(address.split("/")[0]!);
  const outside = hostsRefusedInStates(run);
  for (const state of (run.siteStates?.states ?? []).filter((entry) => entry.kind !== "blocker")) {
    const writes = (state.refused ?? []).filter((entry) => entry.kind === "method" && own(entry.address));
    const hosts = outside.get(state.id) ?? [];
    if (writes.length > 0) limitations.push({ check: "needs-write-request", page: null, url: state.url, state: state.id, missingNl: `Niet onderzoekbaar zonder schrijfverzoek: in deze toestand zijn tegengehouden ${writes.map((entry) => `${entry.method} ${entry.address}`).slice(0, 3).join(", ")}. Wat daarmee laadt, staat niet in het bewijs.` });
    if (hosts.length > 0) limitations.push({ check: "needs-host-outside-run", page: null, url: state.url, state: state.id, missingNl: `In deze toestand zijn verzoeken naar adressen buiten de run tegengehouden die bij het gewone laden van de pagina niet voorkomen (${hosts.slice(0, 4).join(", ")}). Een onderdeel dat daarvan afhangt, werkte niet.` });
  }
  const writesByPage = new Map<string, string[]>();
  for (const entry of (run.siteStates?.refusedWrites ?? []).filter((candidate) => own(candidate.address))) writesByPage.set(entry.url, [...(writesByPage.get(entry.url) ?? []), `${entry.method} ${entry.address}`]);
  for (const [url, requests] of writesByPage) {
    const page = run.pages.find((candidate) => candidate.item.url === url);
    limitations.push({ check: "needs-write-request", page: page?.label ?? null, url, state: "default", missingNl: `Niet onderzoekbaar zonder schrijfverzoek: de pagina vroeg zelf om ${[...new Set(requests)].slice(0, 3).join(", ")}. Dat is tegengehouden; inhoud die zo laadt ontbreekt, en een laadscherm kan zijn blijven staan. De schermafbeeldingen tonen dan niet de pagina zoals een bezoeker haar krijgt. Niemand verstuurde hier iets: blijft een criterium daardoor open, dan is dat een proef die niet werkte, niet "versturen niet toegestaan".` });
  }
  // Movement the sweep measured on a page type for which the model names no moving content.
  if (model) {
    for (const type of model.pageTypes) {
      const moving = run.pages.filter((page) => type.pages.includes(page.item.url) && page.motion && page.motion.intervals.length + page.motion.longOrInfinite.length + page.motion.autoplayMedia + page.motion.gifImages > 0);
      const named = (model.content ?? []).some((content) => content.pageTypes.includes(type.id));
      if (moving.length > 0 && !named) warnings.push({ check: "moving-content-not-in-model", ...on(moving[0]!), state: "default", missingNl: `Op dit paginatype is beweging of een timer gemeten (${moving[0]!.motion.intervals.length} timers, ${moving[0]!.motion.longOrInfinite.length} lange animaties, ${moving[0]!.motion.autoplayMedia} media die vanzelf starten), maar het sitemodel noemt hier geen inhoud die vanzelf beweegt of afspeelt.` });
    }
  }

  // 6c. What there is to operate on each page type, next to what the model says about it. The same count `check-site` makes before the sweep, here on the pages as they were measured.
  if (model) {
    const counted = countedPages(run, model);
    if (counted.length === 0) checks.push({ name: "model-covers-controls", ok: true, noteNl: "niet geteld: deze veegronde legde niet vast wat er op een pagina te bedienen is" });
    else {
      const compared = uncoveredOperables(model, run.recipes ?? {}, counted);
      add(
        "model-covers-controls",
        compared.uncovered.map((entry) => ({ check: "model-covers-controls", page: run.pages.find((page) => page.item.url === entry.url)?.label ?? null, url: entry.url, state: "default", missingNl: entry.problemNl, measured: { kind: entry.group.kind, place: entry.group.path, controls: entry.group.members.length } })),
        `${compared.counted} formulieren en groepen bedieningsonderdelen geteld op ${counted.length} paginatypen; het sitemodel dekt ze alle`,
      );
    }
  }

  // 7. Something that lies over the page on most screenshots.
  const measured = run.pages.filter((page) => page.overlays !== undefined && page.overlays !== null);
  if (measured.length === 0) checks.push({ name: "overlay", ok: true, noteNl: "niet gemeten: deze run legde niet vast wat op zijn plaats blijft staan (dat gebeurt alleen met een sitemodel)" });
  else {
    // Large is not enough: a column that stays in place next to the content covers nothing. It has to lie over text or controls of the page.
    const large = (page: PageData): Overlay[] => page.overlays!.filter((overlay) => overlay.share > MAX_OVERLAY_SHARE);
    const covering = (page: PageData): Overlay | undefined => large(page).find(coversContent);
    const covered = measured.filter((page) => covering(page) !== undefined);
    const beside = measured.filter((page) => covering(page) === undefined && large(page).length > 0).length;
    const overlayGaps: Gap[] = [];
    if (covered.length / measured.length > OVERLAY_PAGE_SHARE) {
      const worst = covering(covered[0]!)!;
      const under = [worst.covers?.top, worst.covers?.scrolled].find((entry) => entry && entry.text + entry.controls > 0);
      const underNl = under ? ` Eronder ${under === worst.covers?.top ? "liggen bij het laden" : "liggen na scrollen"} ${under.text} van de ${under.ofText} regels tekst en ${under.controls} van de ${under.ofControls} bedieningselementen in het venster${under.example ? `, bijvoorbeeld "${under.example.slice(0, 40)}"` : ""}.` : "";
      overlayGaps.push({ check: "overlay", ...on(covered[0]!), state: "default", missingNl: `Op ${covered.length} van de ${measured.length} pagina's ligt een vast element dat meer dan ${percent(MAX_OVERLAY_SHARE)} van het venster inneemt over de inhoud, bijvoorbeeld ${worst.tag} "${worst.text.slice(0, 40)}" (${percent(worst.share)}, ${where(worst).slice(0, 80)}).${underNl} Dat is een blokkade die niet in het sitemodel staat.`, measured: { pages: covered.length, of: measured.length, share: worst.share } });
    }
    add("overlay", overlayGaps, `op ${covered.length} van ${measured.length} pagina's ligt een vast element dat meer dan ${percent(MAX_OVERLAY_SHARE)} van het venster inneemt over de inhoud${beside > 0 ? `; op ${beside} ${beside === 1 ? "pagina staat" : "pagina's staat"} zo'n element naast de inhoud en bedekt het niets` : ""}`);
  }
  // Documents: a tagged pdf whose tag text was not read has headings, links and tables without text. A warning: the file itself was measured.
  for (const document of run.documents ?? []) {
    if (document.facts?.pdf?.tagged && !document.facts.pdf.tagTextRead) warnings.push({ check: "document-tag-text-not-read", page: document.label, url: document.item.url, state: "default", missingNl: "De tekst per tag van dit document is niet gelezen, dus de koppen, links en tabellen zijn zonder hun tekst beoordeeld. De uitkomst van documents zegt welk programma niet paste. Herstel dat en draai documents opnieuw." });
  }
  return { checks, gaps, warnings, limitations };
}

/** Per state of the site model, the hosts outside the run that were refused while it was open and that a plain page load does not ask for. */
export function hostsRefusedInStates(run: Pick<RunData, "siteStates"> & Partial<Pick<RunData, "siteModel" | "pages">>): Map<string, string[]> {
  const states = run.siteStates?.states ?? [];
  const hostOf = (address: string): string => address.split("/")[0]!;
  // Hosts outside the run that are refused with a blocker on the page say nothing about a component: those are left out for its state.
  const refusedWithBlocker = new Set(states.filter((state) => state.kind === "blocker").flatMap((state) => (state.refused ?? []).filter((entry) => entry.kind === "scope").map((entry) => hostOf(entry.address))));
  // Nor do the hosts collect saw a plain load of the same page ask for; without that page, those of the pages of the state's page types.
  const withoutHash = (url: string): string => url.split("#")[0]!;
  const askedOnPlainLoad = (state: CapturedState): Set<string> => {
    const pages = run.pages ?? [];
    const same = state.url ? pages.filter((page) => withoutHash(page.item.url) === withoutHash(state.url!)) : [];
    const typed = new Set((run.siteModel?.pageTypes ?? []).filter((type) => state.pageTypes.includes(type.id)).flatMap((type) => [type.representative, ...type.pages]));
    const chosen = same.length > 0 ? same : pages.filter((page) => typed.has(page.item.url));
    return new Set(chosen.flatMap((page) => page.requestedHosts ?? []));
  };
  const found = new Map<string, string[]>();
  for (const state of states.filter((entry) => entry.kind !== "blocker")) {
    const plain = askedOnPlainLoad(state);
    const hosts = [...new Set((state.refused ?? []).filter((entry) => entry.kind === "scope").map((entry) => hostOf(entry.address)))].filter((host) => !refusedWithBlocker.has(host) && !plain.has(host));
    if (hosts.length > 0) found.set(state.id, hosts);
  }
  return found;
}

/**
 * The block all places lie in, when that is something smaller than the page: the selector
 * they share up to and including an id, or a shared ancestor well below the body. Null
 * when the places are spread over the page.
 */
export function commonBlock(places: string[]): string | null {
  if (places.length === 0) return null;
  const split = places.map((place) => place.split(" >>> ")[0]!.split(" > "));
  const shared: string[] = [];
  for (let index = 0; split.every((parts) => parts.length > index + (places.length > 1 ? 0 : 1) && parts[index] === split[0]![index]); index++) shared.push(split[0]![index]!);
  if (shared.length === 0) return null;
  // Paths start at the nearest id, so a shared id is a shared block; without one the block has to be more than html and body.
  const rooted = shared[0]!.startsWith("#");
  const depth = shared.filter((part) => !["html", "body"].includes(part.replace(/:nth-of-type\(\d+\)/, ""))).length;
  return rooted || depth >= 2 ? shared.join(" > ") : null;
}

const TILE_WIDTH = 480;
const TILE_MAX_HEIGHT = 1100;
const TILE_GAP = 16;
const COLUMNS = 3;
const TILE_COLOUR: [number, number, number] = [196, 0, 143];

/** Shrink a picture to the tile width by averaging, after cutting off what would not fit in the tile anyway. */
export function tile(source: PNG): PNG {
  const scale = Math.max(1, source.width / TILE_WIDTH);
  const width = Math.max(1, Math.round(source.width / scale));
  const height = Math.max(1, Math.min(TILE_MAX_HEIGHT, Math.round(source.height / scale)));
  const out = new PNG({ width, height });
  for (let y = 0; y < height; y++) {
    const top = Math.floor(y * scale);
    const bottom = Math.min(source.height, Math.max(top + 1, Math.floor((y + 1) * scale)));
    for (let x = 0; x < width; x++) {
      const left = Math.floor(x * scale);
      const right = Math.min(source.width, Math.max(left + 1, Math.floor((x + 1) * scale)));
      const sum = [0, 0, 0];
      for (let sy = top; sy < bottom; sy++) {
        for (let sx = left; sx < right; sx++) {
          const offset = (sy * source.width + sx) * 4;
          sum[0]! += source.data[offset]!;
          sum[1]! += source.data[offset + 1]!;
          sum[2]! += source.data[offset + 2]!;
        }
      }
      const count = (bottom - top) * (right - left);
      out.data.set([Math.round(sum[0]! / count), Math.round(sum[1]! / count), Math.round(sum[2]! / count), 255], (y * width + x) * 4);
    }
  }
  return out;
}

/** Rows kept above and below a row with a Tab stop, and the height of the band that stands for what was left out. */
const STOP_CONTEXT = 120;
const COLLAPSED_BAND = 24;

/**
 * The picture of the Tab order with the stretches without a stop folded into a grey band, so a
 * long page with a part without links or buttons still shows every stop in its tile (#507). A
 * stop is a row with the colour of its frame; a picture without one stays as it is.
 */
export function collapseWithoutStops(source: PNG, colour: readonly [number, number, number] = TILE_COLOUR, context = STOP_CONTEXT): PNG {
  const marked = new Array<boolean>(source.height).fill(false);
  for (let y = 0; y < source.height; y++) {
    for (let x = 0; x < source.width; x++) {
      const offset = (y * source.width + x) * 4;
      if (source.data[offset] === colour[0] && source.data[offset + 1] === colour[1] && source.data[offset + 2] === colour[2]) {
        marked[y] = true;
        break;
      }
    }
  }
  if (!marked.includes(true)) return source;
  const keep = marked.map((_, y) => marked.slice(Math.max(0, y - context), y + context + 1).includes(true));
  // Each run of rows to leave out becomes one band; a run shorter than the band is kept as it is.
  const parts: ({ from: number; to: number } | "band")[] = [];
  for (let y = 0; y < source.height; ) {
    let end = y;
    while (end < source.height && keep[end] === keep[y]) end++;
    if (keep[y] || end - y <= COLLAPSED_BAND) parts.push({ from: y, to: end });
    else parts.push("band");
    y = end;
  }
  if (!parts.includes("band")) return source;
  const height = parts.reduce((sum, part) => sum + (part === "band" ? COLLAPSED_BAND : part.to - part.from), 0);
  const out = new PNG({ width: source.width, height });
  let y = 0;
  for (const part of parts) {
    if (part === "band") {
      for (let row = 0; row < COLLAPSED_BAND; row++) for (let x = 0; x < source.width; x++) out.data.set(row % 6 < 3 ? [200, 200, 200, 255] : [235, 235, 235, 255], ((y + row) * source.width + x) * 4);
      y += COLLAPSED_BAND;
    } else {
      PNG.bitblt(source, out, 0, part.from, source.width, part.to - part.from, 0, y);
      y += part.to - part.from;
    }
  }
  return out;
}

/** Less and less of the page around each stop, for a page whose stops do not fit in the tile with the usual context. */
const STOP_CONTEXTS = [STOP_CONTEXT, 60, 30, 10, 0];

/**
 * The picture for the tile with the Tab order: folded with the most context that still lets the
 * tile take all of it, so the last stops of a long page with many stops, those in its footer,
 * are in view (#653). `cut` says the tile ends before the bottom even with the least context.
 */
export function tabOrderPicture(source: PNG): { picture: PNG; cut: boolean } {
  const fits = (picture: PNG): boolean => Math.round(picture.height / Math.max(1, picture.width / TILE_WIDTH)) <= TILE_MAX_HEIGHT;
  let picture = source;
  for (const context of STOP_CONTEXTS) {
    picture = collapseWithoutStops(source, TILE_COLOUR, context);
    if (fits(picture)) return { picture, cut: false };
  }
  return { picture, cut: true };
}

/** Put numbered tiles next to each other on one white sheet. */
export function contactSheet(tiles: PNG[]): PNG {
  const rows: PNG[][] = [];
  for (let index = 0; index < tiles.length; index += COLUMNS) rows.push(tiles.slice(index, index + COLUMNS));
  const width = TILE_GAP + COLUMNS * (TILE_WIDTH + TILE_GAP);
  const height = TILE_GAP + rows.reduce((sum, row) => sum + Math.max(...row.map((entry) => entry.height)) + TILE_GAP, 0);
  const sheet = new PNG({ width, height });
  sheet.data.fill(255);
  const marks: Parameters<typeof drawMarks>[1] = [];
  let y = TILE_GAP;
  let nr = 1;
  for (const row of rows) {
    let x = TILE_GAP;
    for (const entry of row) {
      PNG.bitblt(entry, sheet, 0, 0, entry.width, entry.height, x, y);
      marks.push({ label: String(nr++), box: { x: x - 2, y: y - 2, width: entry.width + 4, height: entry.height + 4 }, colour: TILE_COLOUR, frame: 2 });
      x += TILE_WIDTH + TILE_GAP;
    }
    y += Math.max(...row.map((entry) => entry.height)) + TILE_GAP;
  }
  drawMarks(sheet, marks);
  return sheet;
}

/** What there is to operate on the page of each page type the sheet shows, as the sweep counted it. */
function countedPages(run: RunData, model: SiteModel): CountedPage[] {
  const counted: CountedPage[] = [];
  for (const type of model.pageTypes) {
    const page = run.pages.find((entry) => entry.item.url === type.representative) ?? run.pages.find((entry) => type.pages.includes(entry.item.url));
    if (page?.operables) counted.push({ pageType: type.id, url: page.item.url, groups: page.operables });
  }
  return counted;
}

/** What operates the controls counted on one page type: per component or process the names of what it operates, and whether that is only outside the main content. */
export interface SheetCoverage {
  operatedBy: Map<string, { kind: "component" | "process"; names: string[]; siteWide: boolean }>;
  controlsNl: string[];
}

/**
 * Per page type, which components and processes operate a control the code counted there, with
 * the names of those controls, and the controls found covered: the same comparison as the check
 * `model-covers-controls`, so the sheet says what the code knows and the two cannot disagree. A
 * block outside the main content counts on each page type it was counted on.
 */
export function coverageOnSheets(run: RunData, model: SiteModel): Map<string, SheetCoverage> {
  const { groups } = uncoveredOperables(model, run.recipes ?? {}, countedPages(run, model));
  const perType = new Map<string, SheetCoverage>();
  const on = (group: CountedGroup): string[] => (group.pageType === null ? group.pageTypes : [group.pageType]);
  for (const counted of groups.filter((entry) => entry.coveredBy.length > 0)) {
    for (const type of on(counted)) {
      const sheet: SheetCoverage = perType.get(type) ?? { operatedBy: new Map(), controlsNl: [] };
      perType.set(type, sheet);
      const by = counted.coveredBy.map((entry) => (entry.kind === "accepted" ? "acceptedGaps" : entry.id));
      sheet.controlsNl.push(`${OPERABLE_KIND_NL[counted.group.kind]} ${counted.group.text ? `"${counted.group.text}"` : "zonder zichtbare naam"}${counted.pageType === null ? " (buiten de inhoud)" : ""}, gedekt door ${by.join(", ")}`);
      for (const entry of counted.coveredBy) {
        if (entry.kind !== "component" && entry.kind !== "process") continue;
        const known = sheet.operatedBy.get(entry.id);
        const names = [...new Set([...(known?.names ?? []), ...entry.namesNl])];
        sheet.operatedBy.set(entry.id, { kind: entry.kind, names, siteWide: (known?.siteWide ?? true) && counted.pageType === null });
      }
    }
  }
  return perType;
}

/** The names of the controls a recipe operates on a page, for a line of a sheet. */
const operatesNl = (names: string[]): string => {
  const named = names.filter(Boolean);
  if (named.length === 0) return "bedient hier een bedieningselement zonder zichtbare naam";
  const shown = named.slice(0, 6).map((name) => `"${name}"`);
  return `bedient hier ${shown.join(", ")}${named.length > shown.length ? ` en ${named.length - shown.length} meer` : ""}`;
};

/** The check of the gate for a picture that missed its state. */
export const STATE_NOT_IN_PICTURE = "state-not-in-picture";

/** Why the picture of a state does not show it, in Dutch; null when it does or when that is not known. */
export function missedInPicture(state: Pick<CapturedState, "picture">): string | null {
  if (state.picture?.heldAfterPicture === false) return "De toestand was weg op het moment dat het beeld werd gemaakt, ook nadat ze nog een keer was geopend.";
  if (state.picture?.inPicture === false) return "Wat het recept veranderde, stond niet in het venster toen het beeld werd gemaakt.";
  return null;
}

/** Where the control of the last step stands when it is out of the picture: the picture shows what the recipe changed. */
function controlOutNl(picture: StatePicture): string {
  const control = picture.controlRegion;
  const region = picture.region!;
  if (!control) return "Het element van de laatste stap van het recept staat niet in beeld.";
  const above = region.y - (control.y + control.height);
  const below = control.y - (region.y + region.height);
  // Beside what changed, or partly in it: no distance up or down the page to name.
  const where = above > 0 ? `: het staat ${above} pixels hoger op de pagina` : below > 0 ? `: het staat ${below} pixels lager op de pagina` : "";
  return `Het element van de laatste stap van het recept staat niet in beeld${where}${picture.controlFits === false ? ` en past niet samen met wat het recept veranderde in één beeld. Het beeld toont wat het recept veranderde` : ""}.`;
}

/**
 * What the tile of a state says about where its picture was taken: only the place, so the reviewer judges what it shows.
 * Said when what changed lies below the first window of the page, when the control of the last step is out of the picture,
 * and when the tile is taller than the window, with how much of the change it holds.
 */
export function pictureNoteNl(picture: StatePicture | undefined): string {
  if (!picture?.region) return "";
  const place = regionPlaceNl(picture.region, picture.pageHeight, picture.window.height);
  const clip = picture.regionClip;
  const cut = clip ? Math.max(0, picture.region.y + picture.region.height - (clip.y + clip.height)) : 0;
  const notes = [
    ...(place ? [`Het beeld is gemaakt ${place}, ${picture.region.y} pixels van boven.`] : []),
    ...(picture.controlInPicture === false ? [controlOutNl(picture)] : []),
    ...(clip && cut === 0 ? ["Het vak is hoger dan het venster en loopt door tot onder wat het recept veranderde."] : []),
    ...(clip && cut > 0 ? [`Het vak is hoger dan het venster, maar afgesneden: de onderste ${cut} pixels van wat het recept veranderde, staan er niet in.`] : []),
  ];
  return notes.length > 0 ? ` ${notes.join(" ")}` : "";
}

/** One sheet per page type: the page as measured, on a narrow screen, with its Tab stops, and every state of the site model that belongs to it. */
export async function buildSheets(run: RunData, runDir: string, outDir: string): Promise<Sheet[]> {
  const model = run.siteModel ?? null;
  const refusedHosts = hostsRefusedInStates(run);
  const types: { id: string; page: PageData }[] = [];
  if (model) {
    for (const type of model.pageTypes) {
      const page = run.pages.find((entry) => entry.item.url === type.representative) ?? run.pages.find((entry) => type.pages.includes(entry.item.url));
      if (page) types.push({ id: type.id, page });
    }
  } else for (const [index, page] of representativePages(run, Number.MAX_SAFE_INTEGER).filter((entry) => entry.item.kind !== "embedded").entries()) types.push({ id: `sjabloon-${index + 1}`, page });

  const coverage = model ? coverageOnSheets(run, model) : new Map<string, SheetCoverage>();
  const sheets: Sheet[] = [];
  for (const type of types) {
    const operatedBy: SheetCoverage["operatedBy"] = coverage.get(type.id)?.operatedBy ?? new Map();
    const listed = new Set<string>();
    const operatesHere = (id: string): string => {
      listed.add(id);
      const names = operatedBy.get(id)?.names ?? [];
      return names.length > 0 ? `; ${operatesNl(names)}` : "";
    };
    const candidates: Omit<Tile, "nr">[] = [
      { state: "default", file: `${type.page.dir}/screenshot-light.png`, descriptionNl: "de pagina zoals ze is gemeten, breed scherm (bovenste deel)" },
      { state: "narrow", file: `${type.page.dir}/probes/reflow.png`, descriptionNl: "dezelfde pagina op een smal scherm van 320 pixels (bovenste deel)" },
      { state: "taborder", file: `${type.page.dir}/probes/tabwalk.png`, descriptionNl: "de pagina met de Tab-stops genummerd in de volgorde van de Tab-toets; een stop met een gestippeld kader en \"alleen bij focus\" is er zonder focus niet, en dat is geen fout van dit beeld; een grijs gestreepte band staat voor een stuk van de pagina zonder Tab-stop dat is weggelaten" },
    ];
    const components: string[] = [];
    const everywhere: string[] = [];
    const processes: string[] = [];
    for (const state of run.siteStates?.states ?? []) {
      if (!state.pageTypes.includes(type.id)) continue;
      const siteWide = state.kind === "component" && model?.components.find((component) => component.id === state.modelId)?.siteWide === true;
      // A state is one picture, taken on one page. It is shown on the sheet of that page's type; on the other sheets it is named.
      const capturedType = (model && state.url !== null ? pageTypeOf(model, state.url) : null) ?? state.pageTypes[0];
      if (state.reached && capturedType !== type.id) {
        const label = run.pages.find((page) => page.item.url === state.url)?.label ?? state.url;
        if (siteWide) everywhere.push(`${state.modelId} (het vak staat op het blad van paginatype ${capturedType}${operatesHere(state.modelId)})`);
        else if (state.kind === "component") components.push(`${state.modelId} (gemeten op ${label}, geldt ook voor dit paginatype; het vak staat op het blad van paginatype ${capturedType}${operatesHere(state.modelId)})`);
        continue;
      }
      const entry = state.kind === "blocker" ? model?.blockers.find((blocker) => blocker.id === state.modelId) : state.kind === "component" ? model?.components.find((component) => component.id === state.modelId) : model?.processes.find((process) => process.id === state.modelId);
      const kind = state.kind === "blocker" ? "blokkade" : state.kind === "component" ? "onderdeel" : "proces";
      if (state.kind !== "blocker") (siteWide ? everywhere : state.kind === "component" ? components : processes).push(`${state.modelId}: ${entry?.descriptionNl ?? ""}${state.reached ? "" : " (niet geopend)"}${operatesHere(state.modelId)}`);
      // A picture that missed its state is a gap of the sweep, not something to look at.
      const shot = state.files.screenshotRegion ?? state.files.screenshot;
      if (state.reached && shot && missedInPicture(state) === null) candidates.push({ state: state.id, file: shot, descriptionNl: `${kind} "${state.modelId}"${state.viewport ? ` op ${state.viewport.width} pixels breed` : ""}: ${entry?.descriptionNl ?? ""}${pictureNoteNl(state.picture)}`, ...(refusedHosts.has(state.id) ? { refusedHosts: refusedHosts.get(state.id) } : {}) });
    }
    // What operates a control counted here but was captured on another page type, or not at all: named here too, with what it operates.
    for (const [id, { kind, names, siteWide }] of operatedBy) {
      if (listed.has(id)) continue;
      const state = (run.siteStates?.states ?? []).find((candidate) => candidate.kind === kind && candidate.modelId === id && candidate.reached);
      const capturedType = state ? ((state.url !== null ? pageTypeOf(model!, state.url) : null) ?? state.pageTypes[0]) : null;
      const where = capturedType === null ? "geen vak, het is niet vastgelegd" : capturedType === type.id ? "het vak staat op dit blad" : `het vak staat op het blad van paginatype ${capturedType}`;
      const line = `${id} (${kind === "process" ? "proces, " : ""}${operatesNl(names)}; ${where})`;
      (siteWide ? everywhere : kind === "process" ? processes : components).push(line);
    }
    const present = candidates.filter((candidate) => existsSync(join(runDir, candidate.file)));
    if (present.length === 0) continue;
    const tiles = present.map((candidate, index) => ({ nr: index + 1, ...candidate }));
    const file = join("gate", `sheet-${type.id}.png`);
    let tabStops: Sheet["tabStops"];
    const bytes = PNG.sync.write(contactSheet(tiles.map((entry) => {
      const source = PNG.sync.read(readFileSync(join(runDir, entry.file)));
      if (entry.state !== "taborder") return tile(source);
      const { picture, cut } = tabOrderPicture(source);
      // The picture of a page taller than a screenshot may be ends at that limit too, and a walk that stopped early left the rest of the page without numbers.
      const walk = type.page.tabwalk;
      if (walk && walk.stopCount > 0) tabStops = { count: walk.stopCount, cut: cut || type.page.facts?.screenshotClippedAt !== undefined, ...(ENDED_EARLY.has(walk.outcome) ? { endedEarly: true as const } : {}) };
      return tile(picture);
    })));
    await writeFileAtomic(join(outDir, file), bytes);
    sheets.push({ pageType: type.id, page: type.page.label, url: type.page.item.url, file, sha256: sha256(bytes), tiles, componentsNl: components, ...(everywhere.length > 0 ? { everywhereNl: everywhere } : {}), ...(processes.length > 0 ? { processesNl: processes } : {}), ...((coverage.get(type.id)?.controlsNl.length ?? 0) > 0 ? { controlsNl: coverage.get(type.id)!.controlsNl } : {}), contentNl: (model?.content ?? []).filter((content) => content.pageTypes.includes(type.id)).map((content) => `${content.id} (${content.kind}): ${content.descriptionNl}`), framesNl: framesOn(type.page, model), keysNl: keysOn(type.page, run), ...(nothingToOperate(type.page) ? { nothingToOperate: true as const } : {}), ...(tabStops ? { tabStops } : {}) });
  }
  return sheets;
}

/** Whether the sweep found nothing on a page to Tab to: no Tab stop, no visible link or control, no form or group of controls. */
export function nothingToOperate(page: Pick<PageData, "tabwalk" | "facts" | "operables">): boolean {
  // Without a Tab walk (data built by hand) nothing was counted, so the question counts.
  return page.tabwalk?.stopCount === 0 && !(page.facts?.links ?? []).some((link) => link.visible) && !(page.facts?.controls ?? []).some((control) => control.visible) && (page.operables ?? []).length === 0;
}

/** The questions that count for a sheet: on a page without anything to operate, an empty Tab order is what the picture should show. */
const countsFor = (sheet: Pick<Sheet, "nothingToOperate">, question: { id: string }): boolean => !(question.id === "taborder" && sheet.nothingToOperate);

/** Outcomes of a Tab walk that stopped before the end of the Tab order: what comes after its last stop was not examined. */
const ENDED_EARLY = new Set(["trapped", "tab-loop", "limit-reached", "navigated-on-focus", "focus-lost"]);

/** What tile 3 does not show by itself: how many stops there are, so that "not in view" is not taken for "not reachable". */
function tabStopsText(stops: NonNullable<Sheet["tabStops"]>): string {
  const counted = stops.count === 1 ? "De Tab-proef telde op deze pagina 1 Tab-stop." : `De Tab-proef telde op deze pagina ${stops.count} Tab-stops, genummerd van 1 tot en met ${stops.count}.`;
  if (stops.cut) return `${counted} Vak 3 houdt op vóór het eind van de pagina. Een stop met een hoger nummer dan het laatste in beeld is met Tab bereikt en staat onder de rand van het vak.`;
  if (stops.endedEarly) return `${counted} Vak 3 toont de pagina tot onderaan. De Tab-proef stopte vóór het eind van de Tab-volgorde: wat na stop ${stops.count} komt, heeft geen nummer en is niet met Tab onderzocht.`;
  return `${counted} Vak 3 toont de pagina tot onderaan. In een stuk zonder nummer, ook achter een grijs gestreepte band, staat geen Tab-stop.`;
}

/** What the reviewing agent reads beside one sheet: the picture, its tiles and the lists of what is known. */
export function sheetText(sheet: Sheet, absoluteOut: string): string {
  return [
    `### Paginatype \`${sheet.pageType}\` (${sheet.page}, ${sheet.url})`,
    "",
    `Blad: \`${join(absoluteOut, sheet.file)}\``,
    "",
    `Kenmerk van dit blad (\`reviewedAs\`): \`${reviewedAs(sheet)}\``,
    "",
    ...sheet.tiles.flatMap((entry) => [
      `- Vak ${entry.nr}: ${entry.descriptionNl}`,
      ...((entry.refusedHosts ?? []).length > 0 ? [`  - In deze toestand zijn verzoeken naar adressen buiten de run tegengehouden (${entry.refusedHosts!.join(", ")}). Wat daarvandaan komt, zoals een speler of een kaart, ontbreekt in dit vak; op die plek kan een leeg of zwart vlak staan. Beoordeel of te zien is wat er openging, los van die inhoud.`] : []),
    ]),
    ...(sheet.tabStops ? ["", tabStopsText(sheet.tabStops)] : []),
    ...(sheet.nothingToOperate ? ["", "De veegronde vond op deze pagina geen Tab-stop en niets om te bedienen. Een vak 3 zonder genummerde stops klopt dan: antwoord bij `taborder` `ja`."] : []),
    "",
    sheet.componentsNl.length > 0 ? `Onderdelen van dit paginatype volgens het sitemodel: ${sheet.componentsNl.join("; ")}.` : (sheet.everywhereNl ?? []).length > 0 ? "Het sitemodel noemt voor dit paginatype geen eigen onderdelen." : "Het sitemodel noemt voor dit paginatype geen onderdelen.",
    ...((sheet.everywhereNl ?? []).length > 0 ? ["", `Op elke pagina, ook deze, volgens het sitemodel: ${sheet.everywhereNl!.join("; ")}. Die horen bij de lijst met onderdelen.`] : []),
    "",
    (sheet.processesNl ?? []).length > 0 ? `Processen van dit paginatype volgens het sitemodel (formulieren en stappen die het sitemodel al kent): ${sheet.processesNl!.join("; ")}.` : "Het sitemodel noemt voor dit paginatype geen processen.",
    ...((sheet.controlsNl ?? []).length > 0 ? ["", `Geteld door de code op deze pagina en gedekt door het sitemodel, dus bekend: ${sheet.controlsNl!.join("; ")}.`] : []),
    "",
    (sheet.contentNl ?? []).length > 0 ? `Inhoud zonder handeling (spelers, blokken die vanzelf bewegen) volgens het sitemodel: ${sheet.contentNl!.join("; ")}.` : "Het sitemodel noemt voor dit paginatype geen spelers of inhoud die vanzelf beweegt.",
    "",
    (sheet.framesNl ?? []).length > 0 ? `Ingesloten vensters op deze pagina volgens het sitemodel: ${sheet.framesNl!.join("; ")}.` : "Het sitemodel noemt op deze pagina geen ingesloten vensters.",
    "",
    (sheet.keysNl ?? []).length > 0 ? `Toetsen van één teken waarop deze pagina reageerde in de veegronde: ${sheet.keysNl!.join("; ")}.` : "De veegronde vond op deze pagina geen toets van één teken waarop de pagina reageert.",
  ].join("\n");
}

/** What the single-key probe of the sweep recorded on a page: a shortcut it measured is known, not missing. */
export function keysOn(page: Pick<PageData, "label">, run: Pick<RunData, "states">): string[] {
  const reactions = (run.states?.singleKeys.reactions ?? []).filter((reaction) => reaction.page === page.label);
  return reactions.map((reaction) => `"${reaction.key}": ${reaction.change.length > 160 ? `${reaction.change.slice(0, 157)}...` : reaction.change}`);
}

/** The frames of the site model that stand on a page, by the address of each iframe element. */
export function framesOn(page: PageData, model: RunData["siteModel"]): string[] {
  const addresses = new Set<string>();
  for (const iframe of page.facts.iframes ?? []) {
    try {
      const parsed = new URL(String(iframe.src ?? ""), page.item.url);
      addresses.add(`${parsed.origin}${parsed.pathname}`);
    } catch {
      // An iframe without an address that can be read is no frame of the model.
    }
  }
  return (model?.frames ?? []).filter((frame) => addresses.has(frame.address)).map((frame) => `${frame.descriptionNl} (${frameStanding(frame).labelNl}, ${frameStanding(frame).counts ? "telt mee" : "telt niet mee"}, ${frame.address})`);
}

export const ANSWERS = ["ja", "nee", "onduidelijk"] as const;
type Answer = (typeof ANSWERS)[number];

/** The fixed questions about the first three tiles of a sheet, and which answer means the evidence falls short. */
export const QUESTIONS: { id: string; bad: Answer; tileState: string; questionNl: string }[] = [
  { id: "content", bad: "nee", tileState: "default", questionNl: "Vak 1: zie je de inhoud van de pagina (koppen, tekst, navigatie), en dus geen foutmelding, lege pagina, inlogscherm of laadscherm?" },
  { id: "covered", bad: "ja", tileState: "default", questionNl: "Vak 1: ligt er een melding, venster of balk over de inhoud die de pagina bedekt of tegenhoudt, zoals een cookiemelding? Een vaste knop die een stukje inhoud raakt, telt hier niet: noem die in remarkNl." },
  { id: "narrow", bad: "nee", tileState: "narrow", questionNl: "Vak 2: zie je op het smalle scherm de inhoud van de pagina, zonder dat een melding of venster haar bedekt of tegenhoudt? Een vaste knop die een stukje inhoud raakt, telt hier niet: noem die in remarkNl." },
  { id: "taborder", bad: "nee", tileState: "taborder", questionNl: "Vak 3: staan de genummerde Tab-stops verspreid over de pagina (kop, inhoud en voet), en dus niet alleen in één hoek of één blok?" },
  { id: "missing", bad: "ja", tileState: "default", questionNl: "Vak 1 en 2: zie je een onderdeel dat pas na een handeling iets laat zien (menuknop, uitklapper, tabbladen, carrousel met knoppen, zoekknop, chatknop), of een speler of blok dat vanzelf beweegt, dat niet in de lijst met onderdelen, niet in de lijst met processen, niet in de lijst met inhoud zonder handeling en ook niet in de lijst met ingesloten vensters van dit paginatype staat? Een formulier dat in de lijst met processen staat (een zoekformulier, een contactformulier), of een ingesloten venster dat in die lijst staat (een vak 'Ik ben geen robot', een speler van een andere partij), telt hier niet: het sitemodel kent het. Wat in de regel 'Geteld door de code' staat, of wat een onderdeel of proces volgens 'bedient hier' bedient, telt ook niet." },
];
const STATE_QUESTION_NL = "Elk vak vanaf 4: is te zien wat de omschrijving van het vak zegt? Bij een onderdeel of proces: het is open of uitgevoerd. Bij een blokkade: de blokkade staat in beeld. Staat bij het vak dat verzoeken naar adressen buiten de run zijn tegengehouden, dan telt wat er openging, niet de inhoud van die adressen.";

interface GivenAnswer {
  answer?: unknown;
  noteNl?: unknown;
}

export interface Answers {
  sheets: { pageType: string; reviewedAs?: unknown; answers: Record<string, GivenAnswer>; stateTiles: (GivenAnswer & { tile?: unknown })[]; remarkNl?: unknown }[];
}

/** Check the form of the agent's answers against the sheets they are about. Problems are in Dutch: the agent reads them. */
export function validateAnswers(value: unknown, sheets: Sheet[]): string[] {
  // An agent that could not see the sheets has no answers that count, whatever their form (#800).
  if (imagesNotSeen(value) !== null) return [IMAGES_NOT_SEEN_PROBLEM_NL];
  const problems: string[] = [];
  const given = (value as Answers | null)?.sheets;
  if (!Array.isArray(given)) return ["het antwoord heeft geen lijst sheets"];
  // `bad` "none": no answer is a problem, so none needs a note.
  const checkAnswer = (entry: GivenAnswer | undefined, whereNl: string, bad: Answer | null | "none"): void => {
    if (!entry || !ANSWERS.includes(entry.answer as Answer)) return void problems.push(`${whereNl}: answer moet ja, nee of onduidelijk zijn`);
    if (bad === "none") return;
    const needsNote = entry.answer === "onduidelijk" || (bad === null ? entry.answer === "nee" : entry.answer === bad);
    if (needsNote && (typeof entry.noteNl !== "string" || entry.noteNl.trim().length < 10)) problems.push(`${whereNl}: bij dit antwoord hoort in noteNl wat je zag en waar (minstens een korte zin)`);
  };
  for (const sheet of sheets) {
    const entry = given.find((candidate) => candidate?.pageType === sheet.pageType);
    if (!entry) {
      problems.push(`er is geen antwoord voor paginatype "${sheet.pageType}"`);
      continue;
    }
    // An answer counts only for the sheet it was given for; one from an earlier round says nothing about this one.
    if (entry.reviewedAs !== reviewedAs(sheet)) {
      problems.push(typeof entry.reviewedAs === "string" ? `${sheet.pageType}: het blad is veranderd sinds dit antwoord (reviewedAs ${entry.reviewedAs}, het blad heeft nu ${reviewedAs(sheet)}); bekijk het blad opnieuw en beantwoord alle vragen opnieuw` : `${sheet.pageType}: reviewedAs ontbreekt; neem het kenmerk van het blad over uit de opdracht, nadat je het blad hebt bekeken`);
      continue;
    }
    for (const question of QUESTIONS) checkAnswer(entry.answers?.[question.id], `${sheet.pageType}.${question.id}`, countsFor(sheet, question) ? question.bad : "none");
    for (const key of Object.keys(entry.answers ?? {})) if (!QUESTIONS.some((question) => question.id === key)) problems.push(`${sheet.pageType}: onbekende vraag "${key}"`);
    const stateTiles = sheet.tiles.filter((candidate) => candidate.nr > 3);
    for (const stateTile of stateTiles) checkAnswer((entry.stateTiles ?? []).find((candidate) => candidate?.tile === stateTile.nr), `${sheet.pageType}, vak ${stateTile.nr}`, null);
    for (const candidate of entry.stateTiles ?? []) if (!stateTiles.some((stateTile) => stateTile.nr === candidate?.tile)) problems.push(`${sheet.pageType}: vak ${String(candidate?.tile)} is geen vak van een toestand op dit blad`);
  }
  for (const entry of given) if (!sheets.some((sheet) => sheet.pageType === entry?.pageType)) problems.push(`"${String(entry?.pageType)}" is geen paginatype met een blad`);
  return problems;
}

/** Turn answers into gaps: an answer that says the evidence falls short is a gap, an unclear one a warning. */
export function reviewGaps(answers: Answers, sheets: Sheet[]): { gaps: Gap[]; warnings: Gap[] } {
  const gaps: Gap[] = [];
  const warnings: Gap[] = [];
  for (const sheet of sheets) {
    const entry = answers.sheets.find((candidate) => candidate.pageType === sheet.pageType)!;
    const note = (answer: GivenAnswer, state: string, check: string, bad: boolean): void => {
      if (answer.answer !== "onduidelijk" && !bad) return;
      (bad ? gaps : warnings).push({ check, page: sheet.page, url: sheet.url, state, missingNl: String(answer.noteNl ?? "") });
    };
    for (const question of QUESTIONS.filter((candidate) => countsFor(sheet, candidate))) {
      const answer = entry.answers[question.id]!;
      note(answer, question.tileState === "default" ? "default" : question.tileState, `review-${question.id}`, answer.answer === question.bad);
    }
    for (const stateTile of sheet.tiles.filter((candidate) => candidate.nr > 3)) {
      const answer = entry.stateTiles.find((candidate) => candidate.tile === stateTile.nr)!;
      // A state is one picture that returns on the sheet of every page type it belongs to: one gap, not one per sheet.
      if ([...gaps, ...warnings].some((gap) => gap.check === "review-state" && gap.state === stateTile.state)) continue;
      note(answer, stateTile.state, "review-state", answer.answer === "nee");
    }
  }
  return { gaps, warnings };
}

/**
 * Give each gap of the review about the picture of a state the hash of that picture. The next sweep captures that state again
 * (`rejectedPictures`), also when the explorer replayed its recipe without changing it: otherwise the same picture comes back and
 * is rejected again.
 */
export async function markRejectedPictures(gaps: Gap[], run: Pick<RunData, "siteStates">, runDir: string): Promise<void> {
  for (const gap of gaps) {
    const shot = gap.check === REVIEW_STATE_CHECK ? run.siteStates?.states.find((state) => state.id === gap.state)?.files.screenshot : undefined;
    if (shot && existsSync(join(runDir, shot))) gap.measured = { ...gap.measured, screenshotSha256: await sha256File(join(runDir, shot)) };
  }
}

const STAMP_FILE = join("gate", "answers.stamp.json");

export interface ReviewPart {
  /** The task for one agent, and where that agent writes its answers; both relative to the run. */
  task: string;
  answers: string;
  sheets: Sheet[];
}

/** The sheets divided over tasks. The first keeps the names a review with one task always had. */
export function reviewParts(sheets: Sheet[]): ReviewPart[] {
  const parts: ReviewPart[] = [];
  for (let index = 0; index < Math.max(1, sheets.length); index += SHEETS_PER_TASK) {
    const suffix = index === 0 ? "" : `-${index / SHEETS_PER_TASK + 1}`;
    parts.push({ task: join("gate", `poort${suffix}.md`), answers: join("gate", `answers${suffix}.json`), sheets: sheets.slice(index, index + SHEETS_PER_TASK) });
  }
  return parts;
}

/** One hash over the answers of every part: that of the file itself when there is one part. */
async function answersDigest(runDir: string, parts: ReviewPart[]): Promise<string> {
  const hashes: string[] = [];
  for (const part of parts) hashes.push(await sha256File(join(runDir, part.answers)));
  return hashes.length === 1 ? hashes[0]! : sha256(hashes.join("\n"));
}

/** A page type without a sheet was not looked at by anyone: that is a gap, whatever the reason. */
export function sheetGaps(run: RunData, sheets: Sheet[]): Gap[] {
  const gaps: Gap[] = [];
  for (const type of run.siteModel?.pageTypes ?? []) {
    if (sheets.some((sheet) => sheet.pageType === type.id)) continue;
    const page = run.pages.find((entry) => entry.item.url === type.representative) ?? run.pages.find((entry) => type.pages.includes(entry.item.url));
    const unmeasured = page ? undefined : (run.collectFailed ?? []).find((entry) => entry.item.url === type.representative) ?? (run.collectFailed ?? []).find((entry) => type.pages.includes(entry.item.url));
    gaps.push({
      check: "sheets",
      page: page?.label ?? unmeasured?.label ?? null,
      url: page?.item.url ?? unmeasured?.item.url ?? type.representative,
      state: "default",
      missingNl: page
        ? `Voor paginatype "${type.id}" is geen overzichtsblad gemaakt: van ${page.label} ontbreken de schermafbeeldingen van de veegronde. Draai collect opnieuw.`
        : unmeasured
          ? `Voor paginatype "${type.id}" is geen overzichtsblad gemaakt: ${unmeasured.label} zit wel in de steekproef, maar de veegronde kon die pagina niet meten (zie het gat bij het laden van de pagina). Draai collect opnieuw.`
          : `Voor paginatype "${type.id}" is geen overzichtsblad gemaakt: geen enkele pagina van dit type zit in de steekproef, dus er is niets van gemeten. Draai sample opnieuw na check-site, en daarna de veegronde.`,
      fixedBy: page || unmeasured ? "sweep" : "explorer",
    });
  }
  return gaps;
}

/** The arguments with which the agent of one task checks its own answers: the other tasks may still be running, so it does not wait for them. */
export function partCheckArgs(parts: ReviewPart[], part: ReviewPart, outDir: string): string[] {
  return ["--run", outDir, ...(parts.length > 1 ? ["--part", String(parts.indexOf(part) + 1)] : [])];
}

/**
 * Validate the agents' answers. When those of every task hold, record which sheets they were given for.
 * With `only` (the number of a task, from 1) just that task is checked and nothing is recorded: the gate
 * takes answers only after a check of all of them together.
 */
export async function checkGate(runDir: string, only?: number): Promise<string[]> {
  const gatePath = join(runDir, "gate.json");
  if (!existsSync(gatePath)) return [`er is geen gate.json; draai eerst: gate --run ${runDir}`];
  const { review } = await readJson<Gate>(gatePath);
  const parts = reviewParts(review.sheets);
  if (only !== undefined && !parts[only - 1]) return [`er is geen opdracht ${only} van de poort: --part gaat van 1 tot en met ${parts.length}`];
  const problems: string[] = [];
  for (const part of only === undefined ? parts : [parts[only - 1]!]) {
    try {
      const partProblems = validateAnswers(await readJson<unknown>(join(runDir, part.answers)), part.sheets);
      problems.push(...(parts.length === 1 ? partProblems : partProblems.map((problem) => `${part.answers}: ${problem}`)));
    } catch (error) {
      problems.push(`${part.answers} is niet te lezen: ${(error as Error).message.split("\n")[0]}`);
    }
  }
  if (problems.length === 0 && only === undefined) await writeJson(join(runDir, STAMP_FILE), { answersSha256: await answersDigest(runDir, parts), sheets: Object.fromEntries(review.sheets.map((sheet) => [sheet.pageType, reviewedAs(sheet)])), stampedAt: new Date().toISOString() });
  return problems;
}

/** What a reviewer was shown of a sheet: the picture, the lists beside it and the hosts refused in its states. A change in any of them asks for a new review. */
export function reviewedAs(sheet: Sheet): string {
  const refused = sheet.tiles.filter((entry) => (entry.refusedHosts ?? []).length > 0).map((entry) => [entry.state, entry.refusedHosts]);
  // The list of processes and the refused hosts count only where there are any, so a review of a sheet without them stays valid.
  return sha256(JSON.stringify([sheet.sha256, sheet.componentsNl, sheet.contentNl ?? [], sheet.framesNl ?? [], sheet.keysNl ?? [], ...(sheet.processesNl?.length ? [sheet.processesNl] : []), ...(sheet.everywhereNl?.length ? [{ everywhere: sheet.everywhereNl }] : []), ...(refused.length > 0 ? [{ refused }] : []), ...(sheet.controlsNl?.length ? [{ controls: sheet.controlsNl }] : [])]));
}

/**
 * Answers of an earlier round no longer belong to the sheets: move them to gate/vorige/, so
 * neither an agent nor check-gate builds on them. A file that cannot be read is left alone:
 * an agent may be writing it.
 */
async function setAsideStaleAnswers(outDir: string, parts: ReviewPart[]): Promise<void> {
  const stale: string[] = [];
  for (const part of parts) {
    const path = join(outDir, part.answers);
    if (!existsSync(path)) continue;
    let given: unknown;
    try {
      const answers = await readJson<Answers>(path);
      // An agent that could not see the sheets: the answer stays where the gate finds it, until a person takes it away (#800).
      if (imagesNotSeen(answers) !== null) continue;
      given = answers.sheets;
    } catch {
      continue;
    }
    if (!Array.isArray(given)) continue;
    if (given.some((entry: Answers["sheets"][number] | null) => { const sheet = part.sheets.find((candidate) => candidate.pageType === entry?.pageType); return !sheet || entry?.reviewedAs !== reviewedAs(sheet); })) stale.push(part.answers);
  }
  // Answers of a task that no longer exists, when the site had more page types.
  for (let nr = parts.length + 1; existsSync(join(outDir, "gate", `answers-${nr}.json`)); nr++) stale.push(join("gate", `answers-${nr}.json`));
  if (stale.length === 0) return;
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  await mkdir(join(outDir, "gate", "vorige"), { recursive: true });
  for (const file of stale) await rename(join(outDir, file), join(outDir, "gate", "vorige", `${basename(file, ".json")}-${stamp}.json`));
}

async function currentAnswers(runDir: string, sheets: Sheet[]): Promise<Answers | null> {
  const parts = reviewParts(sheets);
  if (!existsSync(join(runDir, STAMP_FILE)) || parts.some((part) => !existsSync(join(runDir, part.answers)))) return null;
  const stamp = await readJson<{ answersSha256: string; sheets: Record<string, string> }>(join(runDir, STAMP_FILE));
  if (stamp.answersSha256 !== (await answersDigest(runDir, parts))) return null;
  // Answers count only for the pictures and the lists they were given for.
  if (sheets.length !== Object.keys(stamp.sheets).length || sheets.some((sheet) => stamp.sheets[sheet.pageType] !== reviewedAs(sheet))) return null;
  const all: Answers = { sheets: [] };
  for (const part of parts) all.sheets.push(...(await readJson<Answers>(join(runDir, part.answers))).sheets);
  return all;
}

/**
 * Where the run goes from the gate. Pure: the gaps of the fixed checks and of the review, whether the review is answered for
 * the current sheets, the steps of the manifest and which gaps the site model accepts. Every gap it returns says who can close it.
 */
export function route(fixedGaps: Gap[], reviewedGaps: Gap[], answered: boolean, steps: (Pick<ManifestStep, "command"> & { at?: string; totalMinutes?: unknown })[], isAccepted: (gap: Gap) => boolean, now?: string, outages: readonly Outage[] = []): Pick<Gate, "sufficient" | "stage" | "exploreRound" | "returnsLeft" | "gaps" | "limitations" | "exploreTime"> & Required<Pick<Gate, "next" | "resweeps" | "resweepsLeft">> & { all: Gap[] } {
  const exploreRound = steps.filter((step) => step.command === "explore").length;
  // The rounds of the exploration share one total of wall minutes, up to this verdict (`now`): once not even a sweep fits in what is left, no return is left either (#730).
  const totalMinutes = exploreTotalMinutes(steps);
  const spent = exploreTimeOf(steps, now, outages);
  const sweep = sweepMinutes(steps);
  const exploreTime =
    totalMinutes === null
      ? undefined
      : { totalMinutes, usedMinutes: spent.used, explorerMinutes: spent.explorer, outageMinutes: spent.outage, otherMinutes: spent.other, sweepMinutes: sweep, spent: exploreRoundBudget(totalMinutes, spent.used, sweep) === null };
  const returnsLeft = exploreTime?.spent ? 0 : Math.max(0, MAX_RETURNS_TO_EXPLORER - Math.max(0, exploreRound - 1));
  const resweeps = Math.max(0, steps.slice(steps.findLastIndex((step) => step.command === "explore") + 1).filter((step) => step.command === "collect").length - 1);
  const resweepsLeft = Math.max(0, MAX_RESWEEPS - resweeps);
  // A gap of the sweep that the explorer cannot close either is a limitation once no new sweep is left.
  const limitations = resweepsLeft > 0 ? [] : fixedGaps.filter((gap) => gap.fixedBy === "sweep" && gap.limitationNl !== undefined).map(({ limitationNl, fixedBy: _fixedBy, ...gap }) => ({ ...gap, missingNl: limitationNl! }));
  // A measurement that still fails after every new sweep is no longer the sweep's: the explorer chooses another page or accepts it.
  const owner = (gap: Gap): Gap =>
    gap.fixedBy !== "sweep"
      ? { ...gap, fixedBy: "explorer" }
      : resweepsLeft > 0
        ? gap
        : { ...gap, fixedBy: "explorer", missingNl: `${gap.missingNl} De veegronde is na de laatste verkenning ${resweeps} keer opnieuw gedraaid en mat dit nog steeds niet. ${gap.personOnly ? `Ligt dat aan de pagina, kies dan voor het paginatype een pagina die wel te meten is. ${PERSON_ONLY_NL}` : "Ligt dat aan de pagina, kies dan voor het paginatype een pagina die wel te meten is, of leg in acceptedGaps vast dat het aan de site ligt."}` };
  const fixed = fixedGaps.filter((gap) => resweepsLeft > 0 || gap.fixedBy !== "sweep" || gap.limitationNl === undefined).map(owner);
  const all = [...fixed, ...reviewedGaps.map(owner)];
  const gaps = all.filter((gap) => !isAccepted(gap));
  const forSweep = gaps.some((gap) => gap.fixedBy === "sweep");
  const fixedOpen = fixed.some((gap) => !isAccepted(gap));
  // The review waits only for what a new sweep changes, so that a return hands the explorer the gaps of the fixed checks and of the pictures at once.
  const stage: Gate["stage"] = answered ? "complete" : forSweep || (fixedOpen && returnsLeft === 0) ? "deterministic" : "review-pending";
  const sufficient = stage === "complete" && gaps.length === 0;
  const next = sufficient ? "proceed" : forSweep ? "sweep" : stage === "review-pending" ? "review" : returnsLeft > 0 ? "explore" : "stop";
  return { sufficient, stage, next, exploreRound, returnsLeft, ...(exploreTime ? { exploreTime } : {}), resweeps, resweepsLeft, gaps, limitations, all };
}

/**
 * Nothing is left to judge when the site refuses the run for good and not one page was measured, or
 * more than half of the sample did not load. A refusal never throws away a run that measured pages:
 * what stayed unmeasured becomes a limitation there, so the verdicts of the pages that did load keep
 * their value. Only pages of the sample count: a page the inventory skipped is not in it.
 */
function nothingToJudge(gaps: Gap[], pages: Pick<RunData["pages"][number], "item">[]): boolean {
  if (pages.length === 0) return gaps.some((gap) => gap.check === "site-answered");
  const unloaded = new Set(gaps.filter((gap) => gap.check === "pages-loaded" && gap.page !== null).map((gap) => gap.page));
  return unloaded.size * 2 > pages.length;
}

/**
 * Where the gate would stop after every return to the explorer, the run goes on with what there is:
 * each gap left becomes a limitation that the judges look at themselves (#318). It stops only where
 * nothing is left to judge. The pictures are always looked at first: a gap only the review finds,
 * such as an empty screenshot or a notice over the page, has to be among the limitations too.
 */
export function afterEveryReturn(next: NonNullable<Gate["next"]>, stage: Gate["stage"], gaps: Gap[], pages: Pick<RunData["pages"][number], "item">[], exploreTime?: Gate["exploreTime"]): { gaps: Gap[]; degradedLimitations: Gap[]; next: NonNullable<Gate["next"]>; afterRetries: boolean } {
  if (next === "stop" && stage !== "complete" && !nothingToJudge(gaps, pages)) return { gaps, degradedLimitations: [], next: "review", afterRetries: false };
  const afterRetries = next === "stop" && !nothingToJudge(gaps, pages);
  if (!afterRetries) return { gaps, degradedLimitations: [], next, afterRetries };
  const why = exploreTime?.spent ? `De ${exploreTime.totalMinutes} minuten voor het verkennen van de site waren op voordat dit opnieuw bekeken kon worden` : `Na ${MAX_RETURNS_TO_EXPLORER} keer terug naar de verkenner nog open`;
  const degradedLimitations = gaps.map((gap) => ({ ...gap, missingNl: `${why}: ${gap.missingNl} Wat hier niet in het bewijs staat, bekijkt de beoordelaar zelf in de sessie.` }));
  return { gaps: [], degradedLimitations, next: "proceed", afterRetries };
}

/**
 * A page collect could not measure is not how the site is, whoever let the run go on without it: it stands with the
 * limitations, which the judges read, and not with what was accepted.
 */
const notMeasuredAtAll = (gap: Gap): boolean => gap.check === "pages-loaded" && gap.measured?.collectError !== undefined;

const unmeasuredLimitationNl = (error: string): string => `De veegronde kon deze pagina niet meten (${error.slice(0, 160)}). Er is geen bewijs van deze pagina: wat hier niet in het bewijs staat, bekijkt de beoordelaar zelf in de sessie.`;

/**
 * Run the gate: the fixed checks, the sheets and the task for the agent, and, when the
 * agent's answers are there and checked, the verdict on the evidence as a whole. With
 * `outDir` everything the gate writes goes there and the run itself is only read: for
 * looking at a run that must stay as it is.
 */
export async function gate(runDir: string, outDir: string = runDir): Promise<Gate> {
  const startedAt = stepStart();
  const run = await loadRun(runDir);
  const absoluteRun = resolve(runDir);
  const absoluteOut = resolve(outDir);
  const cli = resolve(new URL("../cli.ts", import.meta.url).pathname);
  const fixed = gateChecks(run);
  const sheets = await buildSheets(run, runDir, outDir);

  // A page type nobody can look at is a gap of the fixed checks, like a measurement that is missing.
  const withoutSheet = sheetGaps(run, sheets);
  fixed.gaps.push(...withoutSheet);
  fixed.checks.push({ name: "sheets", ok: withoutSheet.length === 0, noteNl: withoutSheet.length === 0 ? `${sheets.length} ${sheets.length === 1 ? "paginatype heeft" : "paginatypen hebben elk"} een overzichtsblad` : `${withoutSheet.length} ${withoutSheet.length === 1 ? "gat" : "gaten"}` });

  const template = readTemplate("poort");
  // One task per SHEETS_PER_TASK sheets, so the task of one agent stays the same size however many page types a site has.
  const parts = reviewParts(sheets);
  for (const part of parts) {
    const example = {
      model: "<naam en versie van je model, of onbekend>",
      sheets: [
        {
          pageType: part.sheets[0]?.pageType ?? "start",
          reviewedAs: part.sheets[0] ? reviewedAs(part.sheets[0]) : "<kenmerk van het blad>",
          answers: Object.fromEntries(QUESTIONS.map((question) => [question.id, { answer: question.bad === "ja" ? "nee" : "ja", noteNl: "" }])),
          stateTiles: [{ tile: 4, answer: "ja", noteNl: "" }],
          remarkNl: "",
        },
      ],
    };
    await writeFileAtomic(
      join(outDir, part.task),
      fill(template, {
        site: siteLabel(run.inventory),
        searchTerm: searchTermForRun(runDir),
        run: absoluteRun,
        sheets: part.sheets.map((sheet) => sheetText(sheet, absoluteOut)).join("\n\n") || "Er zijn geen bladen: de run heeft geen schermafbeeldingen.",
        questions: [...QUESTIONS.map((question) => `- \`${question.id}\`: ${question.questionNl}`), `- \`stateTiles\`: ${STATE_QUESTION_NL}`].join("\n"),
        example: JSON.stringify(example, null, 2),
        output: join(absoluteOut, part.answers),
        check: cliCall(cli, "check-gate", ...partCheckArgs(parts, part, absoluteOut)),
        workDir: await makeWorkDir(outDir, basename(part.task, ".md")),
        workName: basename(part.task, ".md"),
      }),
    );
  }
  // Tasks of an earlier gate, when the site had more page types, must not be handed out again.
  for (let nr = parts.length + 1; existsSync(join(outDir, "gate", `poort-${nr}.md`)); nr++) await rm(join(outDir, "gate", `poort-${nr}.md`));

  await setAsideStaleAnswers(outDir, parts);
  // An agent that could not see the sheets wrote so: its answers do not count, and nobody should start the same model again (#800).
  const notSeen = parts.flatMap((part) => {
    const text = imagesNotSeenIn(join(outDir, part.answers));
    return text === null ? [] : [{ taskNl: `de poort (${part.task})`, path: join(absoluteOut, part.answers), text }];
  });
  const answers = notSeen.length > 0 ? null : await currentAnswers(outDir, sheets);
  const reviewed = answers ? reviewGaps(answers, sheets) : { gaps: [], warnings: [] };
  await markRejectedPictures(reviewed.gaps, run, runDir);
  const remarks = (answers?.sheets ?? []).flatMap((entry) => (typeof entry.remarkNl === "string" && entry.remarkNl.trim() ? [{ pageType: entry.pageType, remarkNl: entry.remarkNl.trim() }] : []));

  // A gap the explorer confirmed as a property of the site does not hold the run back.
  const acceptedBy = (gap: Gap) => gap.check === SITE_MODEL_CHECKED ? undefined : acceptedGapFor(run.siteModel, { check: gap.check, page: gap.url, component: gap.component, state: gap.state, kind: gap.measured?.kind, personOnly: gap.personOnly });
  const manifestPath = join(runDir, "manifest.json");
  const routed = route(fixed.gaps, reviewed.gaps, answers !== null, existsSync(manifestPath) ? (await readJson<Manifest>(manifestPath)).steps : [], (gap) => acceptedBy(gap) !== undefined, startedAt, siteOutages(runDir));
  const letThrough = routed.all.filter((gap) => acceptedBy(gap)).map((gap) => ({ ...gap, reasonNl: acceptedBy(gap)!.reasonNl, observation: acceptedBy(gap)!.observation, decidedBy: acceptedBy(gap)!.decidedBy }));
  const accepted = letThrough.filter((gap) => !notMeasuredAtAll(gap));
  const notMeasured = letThrough.filter(notMeasuredAtAll).map(({ fixedBy: _fixedBy, ...gap }) => ({ ...gap, missingNl: unmeasuredLimitationNl(String(gap.measured!.collectError)) }));
  // After every return to the explorer the run goes on with what there is: each gap left becomes a limitation that the judges look at
  // themselves (#318). It stops only where nothing is left to judge.
  const { gaps, degradedLimitations, next, afterRetries } = afterEveryReturn(routed.next, routed.stage, routed.gaps, [...run.pages, ...unmeasuredPagesOf(run)], routed.exploreTime);
  const stage = routed.stage;
  const result: Gate = {
    sufficient: routed.sufficient,
    stage,
    next,
    ...(afterRetries ? { degraded: degradedLimitations.length } : {}),
    exploreRound: routed.exploreRound,
    returnsLeft: routed.returnsLeft,
    ...(routed.exploreTime ? { exploreTime: routed.exploreTime } : {}),
    resweeps: routed.resweeps,
    resweepsLeft: routed.resweepsLeft,
    hasSiteModel: Boolean(run.siteModel),
    thresholds: THRESHOLDS,
    checks: fixed.checks,
    gaps,
    accepted,
    warnings: [...fixed.warnings, ...reviewed.warnings],
    limitations: [...fixed.limitations, ...routed.limitations, ...notMeasured, ...degradedLimitations],
    remarks,
    review: {
      task: join(absoluteOut, parts[0]!.task),
      answers: join(absoluteOut, parts[0]!.answers),
      tasks: parts.map((part) => ({ task: join(absoluteOut, part.task), answers: join(absoluteOut, part.answers), pageTypes: part.sheets.map((sheet) => sheet.pageType) })),
      answered: answers !== null,
      ...(notSeen.length > 0 ? { imagesNotSeen: imagesNotSeenNl(notSeen, "draai gate opnieuw") } : {}),
      sheets,
      withoutSheet: (run.siteModel?.pageTypes ?? []).map((type) => type.id).filter((id) => !sheets.some((sheet) => sheet.pageType === id)),
      candidates: join(absoluteOut, "gate", "candidates.json"),
    },
  };
  // What the review saw that looks like a defect of the site itself is no gap in the evidence. It is kept as a lead for the walk-through and the judges.
  await writeJson(join(outDir, "gate", "candidates.json"), remarks.map((remark) => {
    const sheet = sheets.find((entry) => entry.pageType === remark.pageType);
    return { pageType: remark.pageType, page: sheet?.page ?? null, url: sheet?.url ?? null, sheet: sheet?.file ?? null, seenNl: remark.remarkNl };
  }));
  await writeJson(join(outDir, "gate.json"), result);
  // gate.json is the latest round; every round is kept beside it, so why the gate fell earlier can still be read (#318).
  const rounds = readdirSync(join(outDir, "gate")).filter((name) => /^ronde-\d+\.json$/.test(name)).length;
  await writeJson(join(outDir, "gate", `ronde-${rounds + 1}.json`), result);
  if (absoluteOut === absoluteRun) await writeManifest(runDir, { command: "gate", startedAt, stage, next, sufficient: result.sufficient, gaps: gaps.length, warnings: result.warnings.length, templateSha256: sha256(template) });
  return result;
}
