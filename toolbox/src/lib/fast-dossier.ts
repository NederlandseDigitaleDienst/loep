import { textDecoder } from "./text-decoder.ts";
import { Role } from "@siteimprove/alfa-aria";
import { buildDossier } from "./dossier.ts";
import { RENDERING } from "../browser/session.ts";
import { NARROW } from "../commands/collect.ts";
import type { GraphicContrast } from "../instruments/contrast.ts";
import { FOCUS_MARGIN, type CoverWalk } from "../instruments/keyboard.ts";
import { verticalTargetPairs } from "../instruments/target.ts";
import { languageOfPieces, MIN_WORDS } from "../instruments/methods/lang.ts";
import { blend, contrastRatio } from "./contrast.ts";
import { navigationComparisons, navigationControlOrder, openedStateChanges, searchCoverage } from "./fast-coverage-evidence.ts";
import type { ReplayEvidence } from "./fast-replay.ts";
import { addressHeading, type navigationFontIcons, type PublicSurface, type visibleBlockerControls, type visibleBlockerImages, type zoomedControls } from "./fast-probes.ts";
import type { Procedure } from "./procedures.ts";
import type { Element as RecordedElement, RunData } from "./rundata.ts";
import type { VisualEvidence } from "./fast-vision.ts";
import type { loadContentProbes } from "./fast-content-probes.ts";
import type { openedPanelActivity } from "./fast-interaction-probes.ts";
import { sameNameSearchDestinations } from "./fast-link-destinations.ts";
import { pairDisabledControlColors } from "./fast-state-colors.ts";
import type { pdfLayouts, pdfViewerTitles } from "./fast-pdf-layout.ts";
import type { diagramContrast } from "./fast-diagram-contrast.ts";

interface Source {
  ref: string;
  data: unknown;
}

export interface DocumentExcerpt {
  document: string;
  text: string | null;
  tags: string | null;
  pageText?: { page: number; order: string | null; characters: number }[];
}

async function readExcerpt(path: string): Promise<string | null> {
  const file = await open(path).catch(() => null);
  if (!file) return null;
  try {
    const bytes = Buffer.alloc(6_000);
    const { bytesRead } = await file.read(bytes);
    const content = textDecoder().decode(bytes.subarray(0, bytesRead)).trim();
    return content ? content + (bytesRead === bytes.length ? " […]" : "") : null;
  } finally {
    await file.close();
  }
}

export async function documentExcerpts(run: RunData): Promise<DocumentExcerpt[]> {
  return Promise.all((run.documents ?? []).filter(({ facts }) => facts?.status === "read").map(async ({ label, dir, facts }) => {
    const [text, tags] = await Promise.all([
      facts?.files.text ? readExcerpt(join(run.dir, dir, "text.txt")) : null,
      facts?.files.tagTree ? readExcerpt(join(run.dir, dir, "tags.txt")) : null,
    ]);
    return { document: label, text, tags, ...(facts?.pdf ? { pageText: facts.pdf.pageText.slice(0, 25).map(({ page, order, characters }) => ({ page, order, characters })) } : {}) };
  }));
}

export async function pageTextEvidence(run: RunData) {
  const stepTerms = /\b(?:(?:step|stap|étape|schritt)\s+\d+|(?:volgende|vorige) stap|(?:volgende|vorige) deel|next step|previous step|controleer (?:uw|je|de) (?:aanvraag|gegevens|antwoorden)|review (?:your|the) (?:application|details|answers)|opslaan en verder|save and continue)\b/giu;
  const broadcastTerms = /\b(?:livestream\w*|live[- ]?(?:uitzending\w*|stream\w*|video|broadcast\w*|webcast\w*)?|uitzending\w*|webinar\w*|live volgen|direct meekijken|rechtstreeks (?:uitgezonden|uitzenden|meekijken))\b/giu;
  const pages = await Promise.all(run.pages.map(async ({ label, dir, facts }) => {
    const bytes = await readFile(join(run.dir, dir, "text.txt")).catch(() => null);
    const visibleText = bytes ? bytes.subarray(0, 4_000).toString("utf8").trim() : null;
    const complete = bytes !== null && bytes.length <= 4_000;
    const wholePage = bytes?.toString("utf8") ?? "";
    const mentions = (pattern: RegExp) => Array.from(wholePage.matchAll(pattern)).slice(0, 12).map((match) =>
      wholePage.slice(Math.max(0, match.index - 85), match.index + match[0].length + 100).trim().replace(/\s+/gu, " "));
    const mainText = facts.mainText.trim();
    const words = (value: string) => value.match(/\p{L}+/gu)?.length ?? 0;
    const useMain = words(mainText) >= MIN_WORDS || visibleText === null;
    const text = (useMain ? mainText : visibleText ?? "").slice(0, 1000);
    return { page: label, complete, visibleText, scannedCharacters: bytes ? wholePage.length : null, steps: mentions(stepTerms), broadcasts: mentions(broadcastTerms),
      languageSample: { page: label, source: useMain ? "hoofdinhoud" : "zichtbare paginatekst", text, words: words(text), declared: facts.lang } };
  }));
  const language = await languageOfPieces(pages.map(({ languageSample }) => languageSample));
  return {
    visibleText: pages.map(({ page, complete, visibleText }) => ({ page, complete, text: visibleText })),
    language: language.map(({ text, ...reading }) => ({ ...reading, example: text.slice(0, 250) })),
    journeys: { terms: stepTerms.source, readings: pages.map(({ page, scannedCharacters, steps }) => ({ page, scannedCharacters, mentions: steps })) },
    broadcasts: { terms: broadcastTerms.source, readings: pages.map(({ page, scannedCharacters, broadcasts }) => ({ page, searched: scannedCharacters !== null,
      complete: scannedCharacters !== null, scannedCharacters, mentions: broadcasts })) },
  };
}

function groupImageTextContrast(run: RunData) {
  const rows = new Map<string, { src: string | null; alternative: string | null; words: unknown[]; places: { page: string; where: string; crop: string; drawnCrop?: string; displayScale?: number; width: number; scheme: string }[] }>();
  for (const { label, dir, pictures } of run.pages) {
    for (const picture of pictures?.pictures ?? []) {
      if (picture.kind === "achtergrond" || !picture.crop || !picture.sha256 || !("smallTextContrast" in picture.ocr) || !picture.ocr.smallTextContrast?.length) continue;
      const { sha256, src, alt: alternative, where, crop, detailedCrop } = picture;
      const key = detailedCrop?.sha256 ?? sha256;
      const row = rows.get(key) ?? { src, alternative, words: picture.ocr.smallTextContrast, places: [] };
      row.places.push({ page: label, where, crop: join(dir, detailedCrop?.crop ?? crop), ...(detailedCrop ? { drawnCrop: join(dir, crop), displayScale: detailedCrop.displayScale } : {}),
        width: RENDERING.viewport.width, scheme: "light" });
      rows.set(key, row);
    }
  }
  return [...rows.values()];
}

const LOW_PRIORITY = new Set(["unflagged", "lowestPassing", "passedCombinations", "examplesPassing", "all", "stops"]);
const LOCATION_KEYS = ["pages", "page", "firstPage", "label", "url", "document", "state", "slug"];

function sampleAcrossPlaces(rows: unknown[], limit: number): unknown[] {
  if (rows.length <= limit) return rows;
  const places = new Map<string, unknown[]>();
  for (const row of rows) {
    const entry = row != null && typeof row === "object" ? row as Record<string, unknown> : {};
    const place = String(LOCATION_KEYS.map((key) => entry[key]).find((value) => typeof value === "string") ?? "");
    const group = places.get(place) ?? [];
    group.push(row);
    places.set(place, group);
  }
  const selected: unknown[] = [];
  for (let index = 0; selected.length < limit; index++) {
    for (const group of places.values()) {
      if (index >= group.length) continue;
      selected.push(group[index]);
      if (selected.length === limit) break;
    }
  }
  return selected;
}

function compact(value: unknown, limit: number, key = ""): unknown {
  if (typeof value === "string") {
    const maximum = /where|selector|href|url|path|source/i.test(key) ? 390 : 750;
    return value.length > maximum ? value.slice(0, maximum) + "…" : value;
  }
  if (Array.isArray(value)) {
    const cap = LOW_PRIORITY.has(key) ? Math.max(3, Math.floor(limit / 5)) : limit;
    if (key === "smallerThanMinimum") {
      const violated = value.filter((row) => typeof row?.spacing === "string" && row.spacing.startsWith("te dicht bij"));
      const others = value.filter((row) => !(typeof row?.spacing === "string" && row.spacing.startsWith("te dicht bij")));
      return [...sampleAcrossPlaces(violated, cap), ...sampleAcrossPlaces(others, Math.max(3, Math.floor(limit / 4)))].map((entry) => compact(entry, limit, key));
    }
    return sampleAcrossPlaces(value, cap).map((entry) => compact(entry, limit, key));
  }
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, compact(entry, limit, key)]));
}

const entriesOf = (value: unknown): Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

/** Keep measured problem groups intact when lists of passing examples consume the ordinary budget. */
function prioritySource(ref: string, value: unknown): unknown | undefined {
  const row = entriesOf(value);
  if (ref === "contrast" && Array.isArray(row.failed)) {
    const hover = entriesOf(row.hoverAndFocus);
    const compactColour = (examples: unknown, maximum: number) => sampleAcrossPlaces(Array.isArray(examples) ? examples : [], maximum).map((example) => {
      const item = entriesOf(example);
      return { ...item, examples: Array.isArray(item.examples) ? item.examples.slice(0, 3).map((entry) => compact(entry, 4)) : [] };
    });
    const states = Array.isArray(row.states) ? row.states.map((state) => {
      const data = entriesOf(state);
      return { ...data, failedLight: Array.isArray(data.failedLight) ? data.failedLight.slice(0, 6) : [], failedDark: Array.isArray(data.failedDark) ? data.failedDark.slice(0, 6) : [] };
    }) : [];
    return { method: row.method, totals: row.totals, pagesMeasured: row.pagesMeasured, textsExamined: row.textsExamined,
      failed: compactColour(row.failed, 75), cantTell: compactColour(row.cantTell, 9),
      states, hoverAndFocus: { controlsMeasured: hover.controlsMeasured, totals: hover.totals, failed: compactColour(hover.failed, 55), cantTell: compactColour(hover.cantTell, 7) },
    };
  }
  if (ref === "headings" && row.candidates) {
    const pages = Array.isArray(row.pages) ? row.pages.map((page) => ({ ...entriesOf(page), outline: (entriesOf(page).outline as unknown[] | undefined)?.slice(0, 12) })) : [];
    return { ...row, pages, candidates: compact(row.candidates, 36), contentBeforeHeading: compact(row.contentBeforeHeading, 20) };
  }
  if (ref === "links" && Array.isArray(row.flagged)) {
    return { ...row, flagged: compact(row.flagged, 45), unflagged: Array.isArray(row.unflagged) ? sampleAcrossPlaces(row.unflagged, 6) : [] };
  }
  return undefined;
}

/** Use the existing criterion-specific extractors. Keep scope and counts, and limit very long lists per source. */
export function fastDossier(run: RunData, procedure: Procedure, publicSurface?: PublicSurface, browserProbes: unknown[] = [], replay: ReplayEvidence | null = null, excerpts: DocumentExcerpt[] = [], visual: VisualEvidence | null = null, extended = false, focusEvidence?: unknown, extra?: {
  browser: Awaited<ReturnType<typeof loadContentProbes>>;
  pdf: Awaited<ReturnType<typeof pdfLayouts>>;
  diagrams?: Awaited<ReturnType<typeof diagramContrast>>;
  pageText?: Awaited<ReturnType<typeof pageTextEvidence>>;
  pdfTitles?: Awaited<ReturnType<typeof pdfViewerTitles>>;
  readRules?: readonly { method: string; origin: string; path: string; reasonNl: string }[];
}): {
  context: unknown;
  sources: Source[];
  scope: { label: string; url: string; title: string }[];
  trimmed: boolean;
} {
  const { evidence, siteStates, legend, ...context } = buildDossier(run, procedure);
  const interactionPages = (extra?.browser ?? []).flatMap((entry) => "interactions" in entry && entry.interactions && !("error" in entry.interactions) ? [{ page: entry.page, url: entry.url, ...entry.interactions }] : []);
  const documentSample = run.sample.documents ?? [];
  const includeDocuments = procedure.evidence.includes("documents") || procedure.id === "1.4.3";
  const documentLabels = new Set(documentSample.map(({ label }) => label));
  const applicableLegend = includeDocuments ? legend : Object.fromEntries(Object.entries(entriesOf(legend)).filter(([label]) => !documentLabels.has(label)));
  const allSources = [
    ...Object.entries(evidence as Record<string, unknown>).map(([ref, data]) => ({ ref, data })),
    ...(siteStates ? [{ ref: "siteStates", data: siteStates }] : []),
  ];
  const scope = [
    ...run.pages.map(({ label, item }) => ({ label, url: item.url, title: item.title })),
    ...(includeDocuments ? documentSample.map(({ label, url }) => ({ label, url, title: "" })) : []),
  ];
  let trimmed = false;
  const sources = allSources.map(({ ref, data }) => {
    const prioritised = prioritySource(ref, data);
    if (prioritised !== undefined) {
      trimmed = true;
      return { ref, data: prioritised };
    }
    const budget = ref === "siteStates" ? 38_000 : 140_000 / Math.max(2, allSources.length);
    if (JSON.stringify(data).length <= budget) return { ref, data };
    trimmed = true;
    let limit = 72;
    let result = compact(data, limit);
    while (JSON.stringify(result).length > budget && limit > 3) {
      limit = Math.max(3, Math.floor(limit * 0.65));
      result = compact(data, limit);
    }
    return { ref, data: result };
  });
  if (procedure.id === "3.1.1" && extra?.pageText?.language.length) {
    sources.push({ ref: "pageLanguageReadings", data: extra.pageText.language });
  }
  if (procedure.id === "1.3.2") {
    const readings = (extra?.browser ?? []).flatMap((entry) => "contentOrder" in entry && entry.contentOrder ? [{ page: entry.page, ...entry.contentOrder }] : []);
    if (readings.length) sources.push({ ref: "visibleSectionReadingOrder", data: sampleAcrossPlaces(readings, 35) });
  }
  if ((procedure.id === "1.3.3" || procedure.id === "3.1.2") && extra?.pageText?.visibleText.length) {
    const measured = extra.pageText.visibleText;
    const characters = measured.reduce((total, { text }) => total + (text?.length ?? 0), 0);
    if (characters <= 32_000) sources.push({ ref: "visiblePageText", data: measured });
  }
  if (publicSurface && /^(1\.2\.|1\.3\.5$|1\.4\.2$|2\.1\.[24]$|2\.2\.2$|2\.3\.1$|2\.5\.[1247]$|3\.3\.2$)/.test(procedure.id)) {
    sources.push({ ref: "mediaMarkup", data: { inventoryPages: publicSurface.inventoryPages, inspectedMarkup: publicSurface.inspectedMarkup,
      staticSvgInstances: publicSurface.media.filter(({ stillSvg }) => stillSvg).reduce((count, row) => count + row.count, 0),
      otherMediaInstances: publicSurface.media.filter(({ stillSvg }) => !stillSvg).reduce((count, row) => count + row.count, 0), elements: publicSurface.media } });
  }
  if (/^1\.2\./.test(procedure.id) || procedure.id === "1.4.2") {
    const readings = (extra?.browser ?? []).flatMap((entry) => "media" in entry && entry.media?.length
      ? [{ page: entry.page, elements: entry.media }] : []);
    if (readings.length) sources.push({ ref: "decodedMedia", data: compact(readings, 28) });
    if (["1.2.3", "1.2.5"].includes(procedure.id)) {
      const visibleAndSpoken = readings.flatMap(({ page, elements }) => elements.flatMap(({ src, title, reading }) => {
        if (!("images" in reading) || !reading.images?.length) return [];
        const captions = new Map<string, { at: number; file: string; confidence: number | null }[]>();
        for (const { text, atSeconds, file, textConfidence } of reading.images) {
          if (!text?.trim()) continue;
          const previous = captions.get(text) ?? [];
          previous.push({ at: atSeconds, file, confidence: textConfidence ?? null });
          captions.set(text, previous);
        }
        return captions.size ? [{ page, src, title, visualTexts: [...captions].map(([text, frames]) => ({ text, frames })),
          speech: reading.speech?.map(({ from, to, text }) => ({ from, to, text })) ?? null }] : [];
      }));
      if (visibleAndSpoken.length) sources.push({ ref: "videoTextAndSpeech", data: sampleAcrossPlaces(visibleAndSpoken, 12) });
    }
  }
  if (/^1\.2\./.test(procedure.id) || ["1.4.2", "2.2.2", "2.3.1"].includes(procedure.id)) {
  }
  if (/^1\.2\./.test(procedure.id) || ["1.4.2", "2.3.1"].includes(procedure.id)) {
    const players = (extra?.browser ?? []).flatMap((entry) => "customPlayers" in entry && entry.customPlayers?.length
      ? [{ page: entry.page, players: entry.customPlayers }] : []);
    if (players.length) sources.push({ ref: "observedCustomPlayback", data: sampleAcrossPlaces(players, 16) });
  }
  if (procedure.id === "1.2.4" && extra?.pageText?.broadcasts.readings.length) sources.push({ ref: "broadcastAnnouncementText", data: extra.pageText.broadcasts });
  if (["2.1.4", "2.2.2"].includes(procedure.id)) {
    const readings = (extra?.browser ?? []).flatMap((entry) => "customPlayers" in entry ? (entry.customPlayers ?? []).flatMap<unknown>((player) => {
      if (procedure.id === "2.1.4" && "outsideKeys" in player && player.outsideKeys?.length) return [{ page: entry.page, url: player.url, keys: player.outsideKeys, source: player.source }];
      if (procedure.id === "2.2.2" && "beforeActivation" in player && player.beforeActivation) return [{ page: entry.page, url: player.url,
        beforeActivation: player.beforeActivation, initial: player.before, mediaAfterUsingControl: "after" in player ? player.after : null }];
      return [];
    }) : []);
    if (readings.length) sources.push({ ref: "embeddedPlayerStateChecks", data: readings });
  }
  if (procedure.id === "3.3.7") {
    if (extra?.pageText?.journeys.readings.length) sources.push({ ref: "processIndicatorsAcrossSample", data: extra.pageText.journeys });
    const forms = (extra?.browser ?? []).flatMap((entry) => "formLayout" in entry && entry.formLayout ? [{ page: entry.page, forms: entry.formLayout.map(({ id, action, method, controls, actions }) => ({
      id, action, method, actions, fields: controls.map(({ type, labels, name }) => ({ type, labels, name })),
    })) }] : []);
    if (forms.length) sources.push({ ref: "initialFormActionsAcrossSample", data: sampleAcrossPlaces(forms, 32) });
  }
  if (procedure.id === "2.3.1") {
    const readings = (extra?.browser ?? []).flatMap((entry) => "media" in entry && entry.media ? entry.media.flatMap(({ id, title, src, frame, playbackRate, reading }) =>
      "frameTiming" in reading && reading.frameTiming ? [{ page: entry.page, id, title, src, frame, playbackRate,
        durationSeconds: reading.streams.durationSeconds, ...reading.frameTiming }] : []) : []);
    if (readings.length) sources.push({ ref: "decodedVideoFrameTiming", data: readings });
  }
  if (["1.3.5", "2.1.2", "2.1.4", "2.5.1", "2.5.7", "3.3.4", "3.3.7", "3.3.8"].includes(procedure.id)) {
    const destinations = browserProbes.flatMap((entry) => {
      const { page, authentication } = entriesOf(entry);
      return authentication ? [{ page, authentication }] : [];
    });
    if (destinations.length) sources.push({ ref: "authenticationDestinations", data: destinations });
  }
  if (publicSurface && ["1.3.5", "3.3.2"].includes(procedure.id)) {
    sources.push({ ref: "publicFields", data: { inventoryPages: publicSurface.inventoryPages, inspectedMarkup: publicSurface.inspectedMarkup, fields: publicSurface.fields } });
  }
  if (procedure.id === "1.3.5") {
    const readings = (run.siteStates?.states ?? []).map(({ id, url, reached }) => {
      const observed = reached ? run.stateEvidence?.[id]?.controls : undefined;
      const fields = observed?.filter(({ visible, tag, roleAttr, type }) => visible &&
        (/^(?:input|select|textarea)$/.test(tag) || /^(?:textbox|searchbox|combobox)$/.test(roleAttr ?? "")) && !/^(?:hidden|submit|reset|button|image)$/i.test(type ?? ""));
      return { state: id, url, fieldsMeasured: fields?.length ?? null, fields: fields?.slice(0, 25).map(({ path, tag, type, ax, labelText, autocomplete, placeholder }) => ({
        path, tag, type, name: ax?.name || labelText || placeholder || null, autocomplete,
      })) };
    });
    if (readings.some(({ fieldsMeasured }) => fieldsMeasured !== null)) sources.push({ ref: "inputFieldsInOpenedStates", data: compact(readings, 35) });
    const groups = new Map<string, { page: string; pages: string[]; filter: unknown }>();
    for (const { page, filterNames, narrowFilterNames } of interactionPages) {
      for (const { width, label, panel, fieldPurposes, openedFromHidden } of [...(filterNames ?? []), ...(narrowFilterNames ?? [])]) {
        if (!fieldPurposes) continue;
        const filter = { width, label, panel, openedFromHidden, ...fieldPurposes };
        const key = JSON.stringify(filter);
        const group = groups.get(key) ?? { page, pages: [], filter };
        if (!group.pages.includes(page)) group.pages.push(page);
        groups.set(key, group);
      }
    }
    if (groups.size) sources.push({ ref: "inputPurposeInFilterStates", data: [...groups.values()].slice(0, 34) });
  }
  if (["2.5.1", "2.5.7"].includes(procedure.id)) {
    const readings = (extra?.browser ?? []).flatMap((entry) => {
      if (!("gestures" in entry) || !entry.gestures || "error" in entry.gestures) return [];
      const observed = procedure.id === "2.5.1" ? entry.gestures.swipe : entry.gestures.drag;
      return observed ? [{ page: entry.page, observed }] : [];
    });
    if (readings.length) sources.push({ ref: "gestureTrials", data: compact(readings, 16) });
    if (procedure.id === "2.5.7") {
      const coverage = [
        ...run.pages.map(({ label, facts, item }) => ({ page: label, url: item.url, candidates: facts.collectError ? null : facts.gestureCandidates ?? null })),
        ...(run.siteStates?.states ?? []).map(({ id, url, reached }) => ({ state: id, url, candidates: reached ? run.stateEvidence?.[id]?.gestureCandidates ?? null : null })),
      ];
      if (coverage.some(({ candidates }) => candidates)) sources.push({ ref: "dragComponentCoverage", data: {
        measured: coverage.flatMap(({ candidates, ...where }) => candidates ? [{ ...where, counts: Object.fromEntries(Object.entries(candidates).map(([kind, { total }]) => [kind, total])) }] : []),
        candidates: sampleAcrossPlaces(coverage.flatMap(({ candidates, ...where }) => Object.entries(candidates ?? {}).flatMap(([kind, reading]) => reading.total > 0 ? [{ ...where, kind, ...reading }] : [])), 30),
        notMeasured: coverage.flatMap(({ candidates, ...where }) => candidates === null ? [where] : []),
      } });
      const compared = (extra?.browser ?? []).flatMap((entry) => {
        const drag = "gestures" in entry && entry.gestures && "drag" in entry.gestures ? entry.gestures.drag : null;
        if (!drag) return [];
        const changedComparedWithBefore = (state: typeof drag.before) =>
          state.text !== drag.before.text || JSON.stringify(state.results) !== JSON.stringify(drag.before.results);
        return [{ page: entry.page, handle: drag.handle, track: drag.track, area: drag.area, trackWasClicked: drag.trackClick,
          changedAfterTrackClick: drag.trackClick ? changedComparedWithBefore(drag.afterClick) : null, changedAfterDrag: changedComparedWithBefore(drag.after),
          before: { text: drag.before.text, results: drag.before.results }, afterDrag: { text: drag.after.text, results: drag.after.results },
          alternativesInArea: drag.before.alternatives, canReceiveTabFocus: drag.focusable, focusTrial: drag.focusTrial }];
      });
      if (compared.length) sources.push({ ref: "dragResponseComparison", data: compact(compared, 15) });
    }
  }
  if (["1.3.2", "1.3.3", "1.3.4", "1.3.5", "2.1.1", "2.4.6", "2.5.3", "3.1.2", "3.3.2", "3.3.4", "3.3.7", "4.1.2"].includes(procedure.id)) {
    const rows = (extra?.browser ?? []).flatMap((entry) => "formJourneys" in entry && entry.formJourneys?.length
      ? [{ page: entry.page, forms: entry.formJourneys, ...(procedure.id === "1.3.4" ? { portrait: entry.portraitJourneys } : {}) }] : []);
    if (rows.length) sources.push({ ref: "formJourneys", data: compact(rows, 20) });
  }
  if (procedure.id === "1.4.5") {
    const data = (extra?.browser ?? []).flatMap((entry) => "formJourneys" in entry ? (entry.formJourneys ?? []).flatMap(({ form, steps }) =>
      steps.flatMap(({ label, after }) => after.images ? [{ page: entry.page, form, action: label, headings: after.heading,
        images: after.images, pictureCount: after.pictureCount, backgrounds: after.backgrounds, backgroundsMeasured: after.backgroundsMeasured }] : [])) : []);
    if (data.length) sources.push({ ref: "imagesInFormSteps", data: sampleAcrossPlaces(data, 20) });
  }
  if (procedure.id === "1.4.1") {
    const rows = (extra?.browser ?? []).flatMap((entry) => "stateColors" in entry && entry.stateColors?.length
      ? [{ page: entry.page, rows: entry.stateColors }] : []);
    const localPairs = rows.map(({ page, rows }) => ({ page, rows: rows.filter(({ unselected }) => unselected) })).filter(({ rows }) => rows.length);
    if (localPairs.length) sources.push({ ref: "stateColors", data: compact(localPairs, 20) });
    const repeatedPairs = pairDisabledControlColors(rows);
    if (repeatedPairs.length) sources.push({ ref: "availabilityColorsAcrossPages", data: sampleAcrossPlaces(repeatedPairs, 16) });
    const inline = (extra?.browser ?? []).flatMap((entry) => "inlineLinkColours" in entry && entry.inlineLinkColours?.length
      ? [{ page: entry.page, rows: entry.inlineLinkColours.map(({ otherRestExamples, ...reading }) => ({ ...reading,
        ...(otherRestExamples?.length ? { otherRestExamples: otherRestExamples.slice(0, 5) } : {}) })) }] : []);
    if (inline.length) sources.push({ ref: "inlineLinkHoverColours", data: inline });
    const rest = (extra?.browser ?? []).flatMap((entry) => "inlineLinkRestContrast" in entry && entry.inlineLinkRestContrast?.length
      ? [{ page: entry.page, rows: entry.inlineLinkRestContrast }] : []);
    if (rest.length) sources.push({ ref: "inlineLinkRestContrast", data: {
      comparedStylesNl: "Tekstdecoratie, lettertype, gewicht, vorm, grootte, rand, contour, schaduw, achtergrond en CSS-inhoud vóór of na de link.",
      pages: rest.map(({ page }) => page), readings: compact(rest, 30),
    } });
    const coverage = (extra?.browser ?? []).flatMap((entry) => "inlineLinkCoverage" in entry && entry.inlineLinkCoverage?.length ? [{ page: entry.page, schemes: entry.inlineLinkCoverage }] : []);
    if (coverage.length) sources.push({ ref: "inlineLinkStyleCoverage", data: coverage });
    const panels = interactionPages.flatMap(({ page, trials }) => trials.flatMap((trial) => "error" in trial || !trial.panelColourStyles ? [] :
      [{ page, width: trial.width, action: trial.action.label, panel: trial.after.panel?.id, links: trial.panelColourStyles, choices: trial.after.visibleChoices, selected: trial.after.trigger?.selected, expanded: trial.after.trigger?.expanded }]));
    if (panels.length) sources.push({ ref: "openedPanelColourStyles", data: sampleAcrossPlaces(panels, 50) });
  }
  if (["2.2.1", "2.2.2"].includes(procedure.id)) {
    const rows = (extra?.browser ?? []).flatMap((entry) => "countdown" in entry && entry.countdown ? [{ page: entry.page, trial: entry.countdown }] : []);
    if (rows.length) sources.push({ ref: "countdownTrials", data: compact(rows, 16) });
    const searches = interactionPages.flatMap(({ page, searches }) => searches.flatMap(({ term, outputTiming, resultReplaced, sameDocument }) => outputTiming
      ? [{ page, term, resultReplaced, sameDocument, ...outputTiming }] : []));
    if (searches.length) sources.push({ ref: "inPlaceSearchTiming", data: searches });
  }
  if (["1.1.1", "1.3.3", "1.3.4", "1.4.1", "1.4.5", "3.1.2"].includes(procedure.id)) {
    const data = (extra?.browser ?? []).flatMap((entry) => {
      if (!("localSearch" in entry) || !entry.localSearch?.some(({ trials }) => trials.length)) return [];
      const describe = (reading: NonNullable<(typeof entry.localSearch)[number]["trials"][number]["after"]>) => ({
        ...reading, items: reading.items.map(({ text, images }) => ({ text, images: images.map(({ paintPattern: _pattern, ...image }) => image) })),
      });
      const summarize = (rows: typeof entry.localSearch) => rows?.map(({ viewport, before, responses, trials }) => ({ viewport, before: describe(before), responses,
        trials: trials.map(({ search, after, iconLuminance, screenshot }) => ({ search, after: describe(after), iconLuminance, screenshot })),
      }));
      return [{ page: entry.page, rows: summarize(entry.localSearch), ...(procedure.id === "1.3.4" ? { portrait: summarize(entry.localSearchPortrait ?? []) } : {}) }];
    });
    if (data.length) sources.push({ ref: "localSearchResults", data: compact(data, 20) });
    if (procedure.id === "1.4.1") {
      const iconPairs = (extra?.browser ?? []).flatMap((entry) => "localSearch" in entry ? (entry.localSearch ?? []).flatMap(({ before, viewport, trials }) =>
        trials.flatMap(({ search, iconLuminance, screenshot, searchResponses }) => {
          const pairs = iconLuminance.filter(({ samePaintPattern }) => samePaintPattern).map((pair) => ({
            ...pair, rgbDistance: pair.item.fill.reduce((sum, channel, index) => sum + Math.abs(channel - pair.other.fill[index]!), 0),
          })).sort((a, b) => a.rgbDistance - b.rgbDistance);
          if (!pairs.length) return [];
          const responses = (searchResponses ?? []).map((response) => {
            const rule = extra?.readRules?.find(({ method, origin, path }) => method === response.method && origin + path === response.path);
            return { ...response, readRule: rule?.reasonNl ?? null };
          });
          return [{ page: entry.page, field: before.label, viewport, search, pairs, responses, screenshot }];
        })) : []);
      if (iconPairs.length) sources.push({ ref: "searchResultIconColours", data: compact(iconPairs, 18) });
    }
  }
  if (["1.3.2", "2.1.1", "2.1.2", "2.5.3", "3.2.1", "3.2.2", "4.1.2", "4.1.3"].includes(procedure.id)) {
    const searches = (extra?.browser ?? []).flatMap((entry) => "localSearch" in entry ? (entry.localSearch ?? []).flatMap(({ viewport, before, trials }) =>
      trials.map(({ search, after, accessibility, keyboard }) => ({ page: entry.page, viewport, search, field: before.label, resultControls: after.resultControls,
        ...(procedure.id === "4.1.3" ? { before: before.statusRegions, after: after.statusRegions } : {}),
        ...(["1.3.2", "2.5.3", "4.1.2", "4.1.3"].includes(procedure.id) ? { accessibility } : {}),
        ...(["2.1.1", "2.1.2", "3.2.1", "3.2.2", "4.1.3"].includes(procedure.id) ? { keyboard } : {}),
      }))) : []);
    if (searches.length) sources.push({ ref: "inPlaceSearchBehavior", data: sampleAcrossPlaces(searches, 18) });
  }
  if (procedure.id === "4.1.3") {
    const counts = (extra?.browser ?? []).flatMap((entry) => "filterStatus" in entry ? (entry.filterStatus ?? []).map((reading) => ({ page: entry.page, reading })) : []);
    if (counts.length) sources.push({ ref: "inPlaceFilterStatus", data: compact(counts, 28) });
  }
  if (["2.1.2", "3.2.1", "3.2.2"].includes(procedure.id)) {
    const readings = (extra?.browser ?? []).flatMap((entry) => "filterStatus" in entry ? (entry.filterStatus ?? []).flatMap((reading) => "trials" in reading
      ? reading.trials.flatMap(({ term, before, after, afterTab, windowsOpened, requests }) => afterTab ? [{
        page: entry.page, selector: reading.selector, label: reading.label, term, focusAfterTyping: after.focused, afterTab, windowsOpened, requests,
        sameDocumentDuringTyping: before.document === after.document, sameDocumentAfterTab: before.document === afterTab.document,
        sameAddressAfterTab: before.url === afterTab.url,
      }] : []) : []) : []);
    if (readings.length) sources.push({ ref: "inPlaceFilterKeyboard", data: sampleAcrossPlaces(readings, 25) });
  }
  if (["2.1.1", "2.1.2", "3.2.1"].includes(procedure.id)) {
    const forms = (extra?.browser ?? []).flatMap((entry) => "formJourneys" in entry ? (entry.formJourneys ?? []).flatMap(({ form, steps }) =>
      steps.flatMap(({ label, after, focus }) => focus ? [{ page: entry.page, form, step: label, headings: after.heading, focus }] : [])) : []);
    if (forms.length) sources.push({ ref: "formStepFocusRoutes", data: sampleAcrossPlaces(forms, 20) });
  }
  if (procedure.id === "1.1.1") {
    const iconReadings = (images: RunData["pages"][number]["facts"]["images"]) => images.flatMap(({ tag, alt, visible, src, context, contextText, contextTag, ax, box, path, inInteractive, interactiveText }) => {
      if (tag !== "img" || alt !== null || !visible || !src || !contextText?.trim() || box.width > 64 || box.height > 64) return [];
      return [{ path, src, alternative: alt, name: ax?.name ?? null, ignored: ax?.ignored ?? null, role: ax?.role ?? null,
        width: box.width, height: box.height, context, contextText, contextTag, inInteractive, interactiveText }];
    });
    const icons = [
      ...run.pages.flatMap(({ label: page, facts }) => iconReadings(facts.images).map((reading) => ({ page, ...reading }))),
      ...(run.siteStates?.states ?? []).flatMap(({ id: state, url, reached }) => {
        const page = run.pages.find(({ item }) => item.url === url)?.label;
        const images = reached ? run.stateEvidence?.[state]?.images : undefined;
        return page && images ? iconReadings(images).map((reading) => ({ page, state, ...reading })) : [];
      }),
    ];
    if (icons.length) sources.push({ ref: "unlabelledSmallImagesInContext", data: sampleAcrossPlaces(icons, 32) });
    const raster = interactionPages.flatMap(({ page, structure }) => {
      const collected = run.pages.find(({ label }) => label === page);
      return (structure.rasterCaptionPairs ?? []).flatMap((entry) => {
        const picture = collected?.pictures?.pictures.find(({ src, crop, sha256 }) => src === entry.src && crop && sha256);
        const image = collected?.facts.images.find(({ src, alt }) => src === entry.src && alt?.trim().replace(/\s+/g, " ") === entry.alt);
        return image && picture?.crop && picture.sha256 && collected ? [{
          page, ...entry, path: image.path, context: image.context, name: image.ax?.name ?? null,
          picture: { path: join(collected.dir, picture.crop), sha256: picture.sha256 }, ocr: picture.ocr,
        }] : [];
      });
    });
    const distinctRasters = [...new Map(raster.map((reading) => [reading.picture.sha256, reading])).values()];
    if (distinctRasters.length) sources.push({ ref: "rasterCaptionPairs", data: distinctRasters.slice(0, 12) });
    const stateImages = (run.siteStates?.states ?? []).flatMap(({ id, url, reached }) => {
      const state = reached ? run.stateEvidence?.[id] : undefined;
      const page = run.pages.find(({ item }) => item.url === url)?.label;
      if (!state?.pictures || !page) return [];
      const pictures = new Map(state.pictures.pictures.map((item) => [item.where, item]));
      return (state.images ?? []).flatMap(({ visible, path, alt, ax, inInteractive, context, src }) => {
        if (!visible || alt?.trim() || ax?.name) return [];
        const picture = pictures.get(path.join(" >>> "));
        if (!picture?.crop || !picture.sha256 || !("words" in picture.ocr) || picture.ocr.words < 2) return [];
        return [{ page, state: id, path, src, context, alt, name: ax?.name ?? null, ignored: ax?.ignored ?? null, inInteractive,
          recognised: picture.ocr.text.slice(0, 450), picture: { path: picture.crop, sha256: picture.sha256 } }];
      });
    });
    if (stateImages.length) sources.push({ ref: "openedImageAlternatives", data: sampleAcrossPlaces(stateImages, 18) });
    type BlockerReading = Awaited<ReturnType<typeof visibleBlockerImages>>[number];
    const repeated = new Map<string, BlockerReading & { pages: string[] }>();
    for (const { page, blockerImages } of browserProbes as { page: string; blockerImages?: BlockerReading[] }[]) {
      for (const reading of blockerImages ?? []) {
        if (!reading.stoodOpen || !reading.images.length) continue;
        const key = JSON.stringify(reading);
        const group = repeated.get(key) ?? { ...reading, pages: [] };
        if (!group.pages.includes(page)) group.pages.push(page);
        repeated.set(key, group);
      }
    }
    if (repeated.size) sources.push({ ref: "blockerImageOccurrences", data: [...repeated.values()].slice(0, 20) });
    const groups = new Map<string, { page: string; pages: string[]; element: unknown }>();
    for (const { label, facts } of run.pages) {
      for (const { text, href, visible, path, ax, region } of facts.links) {
        if (!visible || !text || !ax?.name || /\p{Co}/u.test(text) || !/\p{Co}/u.test(ax.name)) continue;
        const key = JSON.stringify([text, ax.name, region]);
        const group = groups.get(key);
        if (group) {
          if (!group.pages.includes(label)) group.pages.push(label);
        }
        else groups.set(key, { page: label, pages: [label], element: { text, href, path, region, browserName: ax.name } });
      }
    }
    if (groups.size) sources.push({ ref: "decorativeLinkGlyphs", data: compact([...groups.values()], 24) });
    const windowLinks = (extra?.browser ?? []).flatMap((entry) => "newWindow" in entry ? (entry.newWindow ?? []).flatMap(({ scheme, links }) => links.length ? [{ page: entry.page, scheme, links }] : []) : []);
    const tabLinks = interactionPages.flatMap(({ page, trials }) => trials.flatMap((trial) => "panelLinks" in trial && trial.panelLinks?.length
      ? [{ page, panel: trial.after.panel?.id, action: trial.action.label, links: trial.panelLinks }] : []));
    if (windowLinks.length || tabLinks.length) sources.push({ ref: "newWindowLinkIcons", data: { tabLinks: compact(tabLinks, 16), initial: compact(windowLinks, 35) } });
  }
  if (procedure.id === "1.4.10") {
    type Reading = Awaited<ReturnType<typeof visibleBlockerControls>>;
    const groups = new Map<string, { page: string; pages: string[]; blocker: string; width: number | undefined; narrowed: unknown; ordinary: unknown }>();
    for (const { page, blockerControls } of browserProbes as { page: string; blockerControls?: { wide: Reading; narrow: Reading } }[]) {
      for (const { blocker, width, open, controls } of blockerControls?.narrow ?? []) {
        if (!open) continue;
        const wide = blockerControls?.wide.find(({ blocker: id, open }) => id === blocker && open);
        const narrowed = controls.filter(({ name, width, visibleWidth }) => name && visibleWidth < width);
        if (!wide || !narrowed.length) continue;
        const ordinary = wide.controls.filter(({ tag, name }) => narrowed.some((control) => tag === control.tag && name === control.name));
        const key = JSON.stringify([blocker, width, narrowed, ordinary]);
        const group = groups.get(key) ?? { page, pages: [], blocker, width, narrowed, ordinary };
        if (!group.pages.includes(page)) group.pages.push(page);
        groups.set(key, group);
      }
    }
    if (groups.size) sources.push({ ref: "blockerControlClipping", data: compact([...groups.values()], 18) });
  }
  if (["2.1.1", "2.1.2", "2.4.3", "2.5.2", "2.5.8", "3.2.1"].includes(procedure.id)) {
    const groups = new Map<string, { page: string; pages: string[]; menu: unknown }>();
    for (const { page, nestedNavigation } of interactionPages) {
      for (const { route, pointerTargets, inlinePointerHandlers, accessibility, outsidePress, layoutWithMenu: _layout, ...context } of nestedNavigation ?? []) {
        const menu = procedure.id === "2.5.8" ? { ...context, pointerTargets }
          : procedure.id === "2.5.2" ? { ...context, inlinePointerHandlers, outsidePress }
            : { ...context, accessibility, route: route.map((stop) => stop && ({ tag: stop.tag, text: stop.text, href: stop.href, inViewport: stop.inViewport, covered: stop.covered })) };
        const key = JSON.stringify(menu);
        const group = groups.get(key) ?? { page, pages: [], menu };
        if (!group.pages.includes(page)) group.pages.push(page);
        groups.set(key, group);
      }
    }
    if (groups.size) sources.push({ ref: "nestedNavigationMenus", data: [...groups.values()] });
  }
  if (procedure.id === "2.5.2") {
    const readings = interactionPages.flatMap(({ page, trials }) => trials.flatMap((trial) => "error" in trial || !trial.outsidePress ? []
      : [{ page, width: trial.width, panel: trial.action.label, ...trial.outsidePress }]));
    if (readings.length) sources.push({ ref: "outsidePressOnOpenMenus", data: compact(readings, 20) });
  }
  if (procedure.id === "2.5.8") {
    const copied = browserProbes.flatMap((entry) => {
      const { page, copiedTargets } = entriesOf(entry);
      return copiedTargets ? [{ page, ...entriesOf(copiedTargets) }] : [];
    });
    if (copied.length) sources.push({ ref: "targetSpacingAfterCopy", data: sampleAcrossPlaces(copied, 18) });
    const searchTargets = interactionPages.flatMap(({ page, searches }) => searches.flatMap(({ term, after, outputTargets }) => outputTargets?.length
      ? [{ page, term, result: after.result, viewports: outputTargets, pagination: after.pagination }] : []));
    if (searchTargets.length) sources.push({ ref: "searchResultPointerTargets", data: compact(searchTargets, 26) });
    const pagination = interactionPages.flatMap(({ page, pagination: initial, searches, resetSearches }) => [
      ...(initial?.trials.some(({ focusedTarget }) => focusedTarget) ? [{ page, state: "begintoestand", width: initial.width, trials: initial.trials }] : []),
      ...[...searches, ...(resetSearches ?? [])].flatMap(({ term, after, paginationTrials }) => paginationTrials.some(({ focusedTarget }) => focusedTarget) ? [{
        page, state: "zoekuitvoer", term, width: after.width,
        trials: paginationTrials.map(({ href, focusedTarget }) => ({
          before: after.pagination.find((link) => URL.parse(link.href ?? "", after.url)?.href === href), focusedTarget,
        })),
      }] : []),
    ]);
    if (pagination.length) sources.push({ ref: "paginationPointerStates", data: sampleAcrossPlaces(pagination, 26) });
    const filterTargets = interactionPages.flatMap(({ page, filterNames, narrowFilterNames }) =>
      [...(filterNames ?? []), ...(narrowFilterNames ?? [])].flatMap(({ label, panel, width, pointerTargets }) =>
        pointerTargets ? [{ page, label, panel, width, ...pointerTargets }] : []));
    const expandedTargets = interactionPages.flatMap(({ page, filterNames, narrowFilterNames }) =>
      [...(filterNames ?? []), ...(narrowFilterNames ?? [])].flatMap(({ label, panel, width, expandedChoices }) =>
        expandedChoices?.pointerTargets ? [{ page, label, panel, width, openedWith: expandedChoices.openedWith, ...expandedChoices.pointerTargets }] : []));
    if (filterTargets.length || expandedTargets.length) sources.push({ ref: "openedFilterPointerTargets", data: {
      initialChoices: compact(filterTargets, 40), expandedChoices: compact(expandedTargets, 40),
    } });
    const shifts = new Map<string, { page: string; pages: string[]; geometry: unknown }>();
    for (const { page, shiftedTargets } of interactionPages) {
      for (const { id, tag, width, start, end, collisions } of shiftedTargets ?? []) {
        if (!collisions.length) continue;
        const geometry = { id, tag, width, start, end, collisions };
        const key = JSON.stringify(geometry);
        const previous = shifts.get(key);
        if (previous) { if (!previous.pages.includes(page)) previous.pages.push(page); }
        else shifts.set(key, { page, pages: [page], geometry });
      }
    }
    if (shifts.size) sources.push({ ref: "shiftedNavigationTargetPairs", data: compact([...shifts.values()], 22) });
    const vertical = run.pages.flatMap(({ label, targets }) => verticalTargetPairs(targets).map((pair) => ({ page: label, ...pair })));
    const paragraph = vertical.filter(({ top, bottom }) => / > p(?::nth-of-type\(\d+\))? > a\b/.test(top.path.at(-1) ?? "") &&
      top.path.at(-1)?.replace(/ > a[^>]*$/, "") === bottom.path.at(-1)?.replace(/ > a[^>]*$/, ""));
    const side = vertical.filter(({ region }) => region === "aside" || region === "complementary");
    if (paragraph.length || side.length) sources.push({ ref: "verticalTargetPairs", data: { separateLinksInParagraph: compact(paragraph, 72), sidebar: compact(side, 38) } });
  }
  if (procedure.id === "1.4.5") {
    const slides = (extra?.browser ?? []).flatMap((entry) => "gestures" in entry && entry.gestures && "galleryPictures" in entry.gestures && entry.gestures.galleryPictures.length
      ? [{ page: entry.page, steps: entry.gestures.galleryPictures }] : []);
    if (slides.length) sources.push({ ref: "imagesAfterGalleryNavigation", data: slides });
    const coverage = (report: (typeof run.pages)[number]["pictures"]) => {
      if (!report) return null;
      const unread = new Map<string, number>();
      let withText = 0;
      let withoutText = 0;
      for (const { ocr, imageState } of report.pictures) {
        if ("notReadNl" in ocr) {
          const reason = imageState ?? ocr.notReadNl;
          unread.set(reason, (unread.get(reason) ?? 0) + 1);
        } else if (ocr.hasText) withText++;
        else withoutText++;
      }
      return { found: report.pictures.length, withText, withoutText, unread: [...unread].map(([reason, count]) => ({ reason, count })) };
    };
    sources.push({ ref: "imageTextSweep", data: {
      methodNl: "De inventaris (afbeeldingen, SVG, canvas, objecten en CSS-achtergronden) loopt door de gerenderde documentboom. De uitsneden worden per element gemaakt. De afkapgrens van een volledige paginaopname begrenst deze inventaris en uitsneden niet.",
      initial: run.pages.map(({ label: page, pictures }) => ({ page, reading: coverage(pictures) })),
      opened: (run.siteStates?.states ?? []).filter(({ reached }) => reached).map(({ id: state, url }) =>
        ({ state, page: run.pages.find(({ item }) => item.url === url)?.label ?? null, reading: coverage(run.stateEvidence?.[state]?.pictures) })),
    } });
    const clipped = run.pages.flatMap(({ label, facts, pictures }) => {
      const clip = facts.screenshotClippedAt;
      if (!clip || !pictures) return [];
      const candidates = pictures.pictures.filter(({ box }) => box.y + box.height > clip.limit);
      return [{ page: label, screenshotHeight: clip.limit, documentHeight: clip.pageHeight, picturesFound: pictures.pictures.length,
        belowScreenshot: candidates.length, withElementCrop: candidates.filter(({ crop }) => crop).length,
        withoutCrop: candidates.flatMap(({ where, box, crop, ocr }) => crop ? [] : [{ where, y: box.y, reason: "notReadNl" in ocr ? ocr.notReadNl : null }]),
        greatestMeasuredY: Math.round(Math.max(0, ...candidates.map(({ box }) => box.y))),
      }];
    });
    if (clipped.length) sources.push({ ref: "pictureInventoryBeyondScreenshot", data: clipped });
    const filterGraphics = interactionPages.flatMap(({ page, filterNames }) => (filterNames ?? []).flatMap(({ scheme, width, label, panel, graphics }) =>
      graphics ? [{ page, scheme, width, label, panel, ...graphics }] : []));
    if (filterGraphics.length) sources.push({ ref: "openedFilterGraphics", data: compact(filterGraphics, 55) });
  }
  if (procedure.id === "3.3.8") {
    const rows = (extra?.browser ?? []).flatMap((entry) => "pasteTrials" in entry && entry.pasteTrials?.length
      ? [{ page: entry.page, fields: entry.pasteTrials.map((trial) => {
        const form = "formLayout" in entry ? entry.formLayout?.find(({ controls }) => controls.some(({ id }) => id === trial.id)) : null;
        if (!form) return trial;
        return { ...trial, form: { id: form.id, heading: form.preceding, fields: form.controls.map(({ id, type, labels }) => ({ id, type, labels })) } };
      }) }] : []);
    if (rows.length) sources.push({ ref: "authenticationPaste", data: compact(rows, 12) });
    const credentialChanges = rows.flatMap(({ page, fields }) => fields.flatMap((field) => {
      if (!field.trusted || !field.prevented || !("form" in field) || !field.form.id) return [];
      const { id, form } = field;
      const replacement = fields.find((other) => other.id !== id && other.autocomplete === "new-password" &&
        "form" in other && other.form.id === form.id);
      return replacement ? [{ page, credential: field, replacement }] : [];
    }));
    if (credentialChanges.length) sources.push({ ref: "credentialChangePaste", data: credentialChanges });
  }
  if (["3.3.4", "3.3.8"].includes(procedure.id)) {
    const destinations = (run.documents ?? []).flatMap(({ item, facts }) => {
      if (facts?.status !== "failed" || !facts.reasonNl?.startsWith("niet op te halen: de server antwoordt met ")) return [];
      const links = item.linkedFrom.flatMap(({ page, text }) => run.pages.flatMap(({ label, item: sampled }) => sampled.url === page ? [{ page: label, text }] : []));
      return links.length ? [{ url: item.url, links, response: facts.reasonNl }] : [];
    });
    if (destinations.length) sources.push({ ref: "linkedDestinationResponses", data: destinations });
  }
  if (procedure.id === "1.4.1") {
    const data = (extra?.browser ?? []).flatMap((entry) => "formLayout" in entry ? (entry.formLayout ?? []).flatMap(({ controls, id, preceding }) => {
      const labels = controls.filter(({ labelPaint }) => labelPaint?.length).map(({ id, required, labelPaint, nearby }) => ({ field: id, required, labels: labelPaint, nearby }));
      const distinctColors = new Set(labels.flatMap(({ labels }) => labels.map(({ color }) => color)));
      return distinctColors.size > 1 ? [{ page: entry.page, form: id, preceding, labels }] : [];
    }) : []);
    if (data.length) sources.push({ ref: "formLabelColors", data: compact(data, 16) });
  }
  if (procedure.id === "2.1.1") {
    const groups = new Map<string, { page: string; pages: string[]; evidence: unknown }>();
    const standardScroll = [];
    const scrollCoverage = [];
    for (const entry of extra?.browser ?? []) {
      if (!("pointerLinks" in entry)) continue;
      for (const trial of entry.pointerLinks ?? []) {
        const { text, pointer, destination, before, scroll, start, activatedByKey } = trial;
        const keyScroll = trial.standardScrollKey?.scroll;
        const pointerTab = pointer?.subsequentTab;
        const keyboardTab = trial.standardScrollKey?.subsequentTab;
        const keyRemainedInStartingRegion = Boolean(keyboardTab?.focus?.region && keyboardTab.nextFocus?.region === keyboardTab.focus.region);
        const differentContinuation = Boolean(pointerTab?.nextFocus && keyboardTab?.nextFocus &&
          JSON.stringify(pointerTab.nextFocus.path) !== JSON.stringify(keyboardTab.nextFocus.path) &&
          (keyboardTab.scrollAfterTab > 2 || keyRemainedInStartingRegion && pointerTab.nextFocus.region !== keyboardTab.nextFocus.region));
        if (scroll) {
          const nextTab = (reading: NonNullable<typeof pointer>["subsequentTab"]) => reading ? {
            region: reading.nextFocus?.region, text: reading.nextFocus?.text, scroll: reading.scrollAfterTab,
          } : null;
          scrollCoverage.push({ page: entry.page, text, markup: trial.sampleMarkup, viewport: trial.viewport, focusReached: trial.focusReached, activatedByKey, scrollBefore: before,
            pointerScroll: pointer?.scroll, pointerNextTab: nextTab(pointerTab), key: trial.standardScrollKey?.key, keyScroll,
            keyNextTab: nextTab(keyboardTab), differentContinuation, keyRemainedInStartingRegion });
        }
        if (activatedByKey.length || !pointer || !(destination && pointer.address === destination.address || scroll && pointer.address === start && before > 0 && pointer.scroll !== null && pointer.scroll < 2)) continue;
        if (scroll && keyScroll != null && keyScroll < 2 && !differentContinuation) {
          standardScroll.push({ page: entry.page, evidence: trial });
          continue;
        }
        const key = JSON.stringify([text, destination?.address, scroll]);
        const group = groups.get(key);
        if (!group) groups.set(key, { page: entry.page, pages: [entry.page], evidence: trial });
        else if (!group.pages.includes(entry.page)) group.pages.push(entry.page);
      }
    }
    if (groups.size) sources.push({ ref: "pointerNavigation", data: compact([...groups.values()], 18) });
    if (standardScroll.length) sources.push({ ref: "keyboardScrollAlternatives", data: compact(standardScroll, 12) });
    if (scrollCoverage.length) sources.push({ ref: "scrollToTopKeyboardCoverage", data: compact(scrollCoverage, 40) });
  }
  if (publicSurface && ["1.1.1", "1.3.3", "1.3.5", "2.4.1", "2.4.2", "2.4.6", "3.3.2", "3.3.8", "4.1.1"].includes(procedure.id)) {
    const { structures } = publicSurface;
    const rows = structures.map(({ page, language, titles, forms, skipLinks, figures, browserTitle }) => ({
      page,
      ...(procedure.id === "1.1.1" || procedure.id === "1.3.3" ? { figures } : {}),
      ...(procedure.id === "2.4.1" ? { skipLinks } : {}),
      ...(["1.3.5", "3.3.2", "3.3.8"].includes(procedure.id) ? { forms } : {}),
      language,
      titles,
      ...(procedure.id === "2.4.2" ? { browserTitle } : {}),
    }));
    sources.push({ ref: "publicMarkup", data: compact(rows, 24) });
  }
  if (procedure.id === "2.4.1") {
    const groups = new Map<string, { firstNavLink: string; readings: unknown[] }>();
    for (const { label: page, facts, tabwalk } of run.pages) {
      const first = tabwalk.stops[0];
      if (first?.region !== "nav" || !first.text || facts.landmarks.some(({ tag, roleAttr, ax }) => tag === "main" || roleAttr === "main" || ax?.role === "main")) continue;
      const skipLinks = publicSurface?.structures.find(({ page: label }) => label === page)?.skipLinks;
      if (!skipLinks || skipLinks.length) continue;
      const key = JSON.stringify([first.tag, first.text, first.path]);
      const group = groups.get(key) ?? { firstNavLink: first.text, readings: [] };
      group.readings.push({ page, hasMainLandmark: false, identifiedSkipLinks: skipLinks.length,
        headings: facts.headings.filter(({ visible }) => visible).slice(0, 6).map(({ tag, text, region }) => ({ tag, text, region })),
        totalStops: tabwalk.stopCount, stops: tabwalk.stops.slice(0, 5).map(({ tag, text, region, path }) => ({ tag, text, region, path })) });
      groups.set(key, group);
    }
    const repeated = [...groups.values()].filter(({ readings }) => readings.length > 1);
    if (repeated.length) sources.push({ ref: "repeatedNavigationWithoutBypass", data: compact(repeated, 24) });
    const entries = new Map(interactionPages.flatMap(({ page, structure }) => structure?.contentEntry ? [[page, structure.contentEntry] as const] : []));
    const beginning = run.pages.flatMap(({ label: page, tabwalk }) => {
      const content = entries.get(page);
      const skipLinks = publicSurface?.structures.find(({ page: label }) => label === page)?.skipLinks;
      if (!content || !skipLinks) return [];
      return [{ page, ...content, skipLinks, firstStops: tabwalk.stops.slice(0, 5).map(({ tag, text, region, href }) => ({ tag, text, region, href })) }];
    });
    if (beginning.length) sources.push({ ref: "repeatedContentBeforeMainHeading", data: beginning });
  }
  if (procedure.id === "1.3.1" && publicSurface) {
    const data = publicSurface.structures.filter(({ emptyTableHeaders }) => emptyTableHeaders.length).map(({ page, emptyTableHeaders }) => ({ page, emptyTableHeaders }));
    if (data.length) sources.push({ ref: "emptyTableHeaders", data });
  }
  if (procedure.id === "1.3.1") {
    const groups = new Map<string, { pages: string[]; heading: unknown; mainHeading: unknown }>();
    const withoutHeadings = [];
    for (const { label, facts } of run.pages) {
      const headings = facts.headings.filter(({ visible }) => visible);
      const record = ({ tag, path, text, ax, region, box, fontSizePx }: RecordedElement) =>
        ({ tag, path, text, role: ax?.role, level: ax?.properties.level, region, box, fontSizePx });
      const mainHeading = headings.find(({ region }) => region === "main");
      for (const heading of headings.filter(({ region, level }) => (region === "header" || region === "nav") && level === 1)) {
        const key = JSON.stringify([heading.text, heading.path]);
        const group = groups.get(key);
        if (group) group.pages.push(label);
        else groups.set(key, { pages: [label], heading: record(heading), mainHeading: mainHeading ? { page: label, ...record(mainHeading) } : null });
        if (group && mainHeading && (!group.mainHeading || mainHeading.level === 1)) group.mainHeading = { page: label, ...record(mainHeading) };
      }
      if (headings.length > 0) continue;
      const title = facts.title.toLowerCase();
      const titleLinks = facts.links.filter(({ region, visible, text }) =>
        visible && (region === "nav" || region === "header") && text.length > 6 && title.includes(text.toLowerCase()));
      if (titleLinks.length) {
        const formFields = facts.controls.filter(({ visible, inForm }) => visible && inForm).slice(0, 6)
          .map(({ labelText, title, tag, path, ax }) => ({ label: ax?.name ?? labelText ?? title, tag, path }));
        const neighbours = facts.links.filter(({ region, visible }) => visible && (region === "nav" || region === "header"))
          .filter((link) => !titleLinks.includes(link)).slice(0, 5).map(record);
        withoutHeadings.push({ page: label, title: facts.title, headings: 0, titleLinks: titleLinks.slice(0, 4).map(record), formFields, neighbours });
      }
    }
    if (groups.size || withoutHeadings.length) sources.push({ ref: "pageHeadingStructure", data: compact({ bannerHeadings: [...groups.values()], withoutHeadings }, 16) });
  }
  if (procedure.id === "2.5.3" && publicSurface) {
    const data = run.pages.flatMap(({ label, facts }) => {
      const markup = publicSurface.structures.find(({ page }) => page === label)?.urlLinkMarkup ?? [];
      const candidates = facts.links.flatMap(({ visible, text, coveredText, ax, href, path }) => {
        if (!visible || !href || !ax?.name || !/^https?:\/\//i.test(text)) return [];
        const displayed = coveredText || text;
        const source = markup.find((row) => URL.canParse(row.href, facts.url) && new URL(row.href, facts.url).href === href);
        if (!source || ax.name.includes(displayed)) return [];
        const softBreaks = source.markup.match(/<wbr\b[^>]*>/gi)?.length ?? 0;
        const normalized = softBreaks ? { name: ax.name.replace(/\s+/gu, ""), displayed: displayed.replace(/\s+/gu, "") } : null;
        return [{ page: label, path: path.at(-1), displayed, name: ax.name, ...source, softBreaks,
          ...(normalized ? { normalized, sameAddressAfterRemovingSoftBreakSpaces: normalized.name === normalized.displayed && URL.canParse(normalized.displayed) && new URL(normalized.displayed).href === href } : {}) }];
      });
      return candidates.slice(0, 20);
    });
    if (data.length) sources.push({ ref: "visibleUrlAndName", data: compact(data, 32) });
  }
  if (procedure.id === "2.4.4") {
    const addresses = interactionPages.flatMap(({ page, literalAddresses }) => (literalAddresses ?? []).map((reading) => ({ page, ...reading })));
    if (addresses.length) sources.push({ ref: "literalLinkDestinations", data: sampleAcrossPlaces(addresses, 30) });
  }
  if (procedure.id === "2.5.3") {
    type Icon = Awaited<ReturnType<typeof navigationFontIcons>>[number];
    const groups = new Map<string, { icon: Icon; name: string | null; placements: { page: string; width: number }[] }>();
    for (const entry of browserProbes) {
      const { page, fontIcons } = entriesOf(entry);
      const sample = run.pages.find(({ label }) => label === page);
      if (!sample) continue;
      const { wide, narrow } = entriesOf(fontIcons);
      const measured = [[1280, wide, sample.facts.links], [320, narrow, sample.smallest?.links ?? []]] as const;
      for (const [width, readings, links] of measured) {
        if (!Array.isArray(readings)) continue;
        for (const icon of readings as Icon[]) {
          const link = links.find(({ path, href }) => href === icon.href && path.join(" >>> ") === icon.path.join(" >>> "));
          const name = link?.ax?.name ?? null;
          const key = JSON.stringify([icon.href, icon.ariaLabel, icon.icons, name]);
          const current = groups.get(key) ?? { icon, name, placements: [] };
          current.placements.push({ page: sample.label, width });
          groups.set(key, current);
        }
      }
    }
    if (groups.size) sources.push({ ref: "drawnNavigationLabels", data: compact([...groups.values()].sort((a, b) => b.placements.length - a.placements.length), 24) });
  }
  if (["2.5.7", "2.1.1"].includes(procedure.id)) {
    const playback = (extra?.browser ?? []).flatMap((entry) => "customPlayers" in entry ? (entry.customPlayers ?? []).flatMap((player) =>
      "adjustments" in player && player.adjustments ? [{ page: entry.page, url: player.url, playerState: player.control, ...player.adjustments }] : []) : []);
    if (playback.length) sources.push({ ref: "playbackAdjustmentAlternatives", data: playback });
  }
  if (["2.1.1", "3.2.2", "4.1.2"].includes(procedure.id)) {
    const ranges = (extra?.browser ?? []).flatMap((entry) => "rangeValues" in entry ? (entry.rangeValues ?? []).map((reading) => ({ page: entry.page, ...reading })) : []);
    if (ranges.length) sources.push({ ref: "keyboardRangeValues", data: sampleAcrossPlaces(ranges, 18) });
  }
  if (procedure.id === "4.1.2") {
    const players = (extra?.browser ?? []).flatMap((entry) => "customPlayers" in entry ? (entry.customPlayers ?? []).flatMap((player) =>
      "activeControls" in player ? [{ page: entry.page, url: player.url, playback: player.control, activeControls: player.activeControls,
        adjustments: player.adjustments, buttonStates: player.buttonStates }] : []) : []);
    if (players.length) sources.push({ ref: "playerControlStates", data: sampleAcrossPlaces(players, 16) });
  }
  if (["1.3.1", "1.3.2", "2.5.3"].includes(procedure.id)) {
    const groups = new Map<string, { page: string; places: { page: string; width: number | undefined }[]; action: string; panel: string | null; reading: unknown }>();
    for (const { page, trials } of interactionPages) for (const trial of trials) {
      if ("error" in trial || !trial.openedAccessibility) continue;
      const { action, width, after, openedAccessibility } = trial;
      const labels = after.rows.filter(({ tag, role }) => /^(a|button|input|label|select|summary|textarea|h[1-6])$/.test(tag) || !!role)
        .map(({ tag, id, text, label, labelText, placeholder, href }) => ({ tag, id, text, label, labelText, placeholder, href }));
      const reading = { labels, content: after.area.slice(0, 700), ...openedAccessibility };
      const panel = after.panel?.id ?? null;
      const key = JSON.stringify([action.label, panel, reading]);
      const group = groups.get(key) ?? { page, places: [], action: action.label, panel, reading };
      if (!group.places.some((place) => place.page === page && place.width === width)) group.places.push({ page, width });
      groups.set(key, group);
    }
    if (groups.size) sources.push({ ref: "openedPanelAccessibility", data: sampleAcrossPlaces([...groups.values()], 23) });
  }
  if (procedure.id === "2.4.2") {
    const responses = new Map(run.inventory.pages.map(({ url, contentType, status }) => [url, { contentType, status }]));
    const data = run.pages.map(({ label, item, facts }) => ({
      page: label, title: facts.title, suggestedInventoryTitle: item.title, ...responses.get(item.url),
      headings: facts.headings.filter(({ visible }) => visible).slice(0, 3).map(({ text, level }) => ({ text, level })),
      controls: facts.controls.filter(({ visible }) => visible).slice(0, 5).map(({ text, labelText, ax }) => ({ text, name: ax?.name ?? labelText })),
    }));
    sources.push({ ref: "browserTitles", data });
    const addresses = run.pages.flatMap(({ label, facts }) => {
      if (!addressHeading(facts.title) && !/https?:\/\/\S+/i.test(facts.title)) return [];
      const mainRegions = facts.landmarks.filter(({ visible, tag, roleAttr, ax }) => visible && (tag === "main" || roleAttr === "main" || ax?.role === "main"));
      return [{ page: label, title: facts.title, mainLandmarks: mainRegions.map(({ path }) => path),
        mainText: facts.mainText.trim().slice(0, 580), mainTextCharacters: facts.mainText.trim().length,
        contentHeadings: facts.headings.filter(({ visible, region }) => visible && region === "main").slice(0, 6).map(({ text, level }) => ({ text, level })) }];
    });
    if (addresses.length) sources.push({ ref: "addressPageTitleContents", data: sampleAcrossPlaces(addresses, 24) });
    const empty = data.filter(({ title, status }) => !title.trim() && typeof status === "number" && status >= 200 && status < 300);
    if (empty.length) sources.push({ ref: "emptyBrowserTitles", data: empty });
    const formatted = (extra?.browser ?? []).flatMap((entry) => "formattingTitle" in entry && entry.formattingTitle
      ? [{ page: entry.page, ...entry.formattingTitle }] : []);
    if (formatted.length) sources.push({ ref: "structuredDataFormattingTitles", data: formatted });
    const viewerTitles = new Map((extra?.pdfTitles ?? []).map(({ document, ...viewer }) => [document, viewer]));
    const pdfTitles = (run.documents ?? []).flatMap(({ label, item, facts }) => facts?.status === "read" && facts.pdf ? [{
      document: label, title: facts.title, fileName: decodeURIComponent(new URL(item.url).pathname.split("/").at(-1) ?? ""),
      displayDocTitle: facts.pdf.displayDocTitle, tagged: facts.pdf.tagged, firstHeading: facts.headings[0]?.text ?? null,
      viewer: viewerTitles.get(label) ?? null,
    }] : []);
    if (pdfTitles.length) sources.push({ ref: "pdfTitlePresentation", data: pdfTitles });
  }
  if (procedure.id === "1.3.1") {
    const measurements = new Map(interactionPages.map(({ page, structure }) => [page, structure.mainLandmarks]));
    const readings = run.pages.flatMap(({ label, facts }) => {
      const main = facts.landmarks.flatMap(({ visible, path, tag, roleAttr, inMain, ax, text }) =>
        visible && (tag === "main" || roleAttr === "main" || ax?.role === "main")
          ? [{ path, tag, roleAttr, inMain, exposedRole: ax?.ignored ? null : ax?.role ?? null, name: ax?.name ?? null, text: text.slice(0, 130) }] : []);
      return main.some(({ inMain, exposedRole }) => inMain && exposedRole === "main")
        ? [{ page: label, main, contents: measurements.get(label) ?? null }] : [];
    });
    if (readings.length) sources.push({ ref: "nestedMainLandmarks", data: sampleAcrossPlaces(readings, 35) });
  }
  if (procedure.id === "2.4.3") {
    const readings = interactionPages.flatMap(({ page, trials }) => trials.flatMap((trial) => {
      if ("error" in trial || trial.action.type !== "copy" || !trial.clipboard?.occurred || trial.activation !== "keyboard") return [];
      const { action, width, after, tabs } = trial;
      return [{ page, width, activatedWith: "Enter", activated: { text: action.label, path: action.path },
        after: { tag: after.focus?.tag, text: after.focus?.text, id: after.focus?.id, notices: after.notices },
        subsequentTabs: tabs.map((stop) => stop && ({ tag: stop.tag, text: stop.text, id: stop.id, href: stop.href })) }];
    }));
    if (readings.length) sources.push({ ref: "copyActivationFocusRoute", data: sampleAcrossPlaces(readings, 24) });
  }
  if (procedure.id === "2.4.5") {
    const searchRoutes = (extra?.browser ?? []).flatMap((entry) => {
      if (!("searchOrder" in entry) || !entry.searchOrder?.length) return [];
      const [initial, ...followed] = entry.searchOrder;
      return followed.map(({ address, rows }) => ({ page: entry.page, initial: initial!.address, address,
        lists: rows.filter(({ tag, entries, links }) => ["ul", "ol", "section"].includes(tag) && entries > 0 && links.length > 0)
          .map(({ text, entries, links }) => ({ text, entries, links })),
        visibleText: rows.map(({ text }) => text).filter(Boolean).slice(0, 10) }));
    });
    if (searchRoutes.length) sources.push({ ref: "linkedSearchResults", data: sampleAcrossPlaces(searchRoutes, 18) });
    const navigatedSearchForms = (run.states?.formErrors ?? []).flatMap(({ page, action, fields, submitControl, attempts }) => {
      const isSearch = fields.some(({ type }) => type === "search") || /\b(?:zoeken|search|zoekwoord)\b/i.test(submitControl ?? "");
      if (!isSearch) return [];
      const outcomes = attempts.filter(({ navigated, requestBlocked, urlAfterSubmit }) => navigated && !requestBlocked && urlAfterSubmit)
        .map(({ input, urlAfterSubmit, newVisibleMessages }) => ({ input, url: urlAfterSubmit, newVisibleMessages: newVisibleMessages.slice(0, 5) }));
      return outcomes.length ? [{ page, action, submitControl, outcomes }] : [];
    });
    if (navigatedSearchForms.length) sources.push({ ref: "searchFormDestinations", data: sampleAcrossPlaces(navigatedSearchForms, 20) });
    const normalize = (address: string) => {
      const url = new URL(address);
      url.hash = "";
      return url.href;
    };
    const maps = new Map<string, { heading: string | null; hasMain: boolean; visibleLinks: number; linkedFrom: { page: string; name: string }[]; links: { text: string; url: string }[] }>();
    for (const entry of extra?.browser ?? []) {
      for (const map of "sitemaps" in entry ? entry.sitemaps ?? [] : []) {
        if (!("links" in map) || map.redirectedTo || !map.visibleLinks) continue;
        const row = maps.get(map.url) ?? { heading: map.heading, hasMain: map.hasMain, visibleLinks: map.visibleLinks, linkedFrom: [], links: map.links };
        row.linkedFrom.push({ page: entry.page, name: map.name });
        maps.set(map.url, row);
      }
    }
    const destinations = new Map<string, { page: string; text: string; region: string | null }[]>();
    const statuses = new Map(run.inventory.pages.map(({ url, status }) => [url, status]));
    for (const { label, facts } of run.pages) {
      for (const { href, visible, text, region } of facts.links) {
        if (!visible || !href || !URL.canParse(href) || !/^https?:\/\//i.test(href)) continue;
        const address = normalize(href);
        if (address === normalize(facts.url)) continue;
        const rows = destinations.get(address) ?? [];
        if (!rows.some((row) => row.page === label && row.region === region)) rows.push({ page: label, text: text.slice(0, 140), region });
        destinations.set(address, rows);
      }
    }
    const readings = run.pages.map(({ label, item, facts }) => {
      const address = normalize(item.url);
      const links = destinations.get(address) ?? [];
      const groups = new Map<string | null, typeof links>();
      for (const link of links) {
        const known = groups.get(link.region) ?? [];
        known.push(link);
        groups.set(link.region, known);
      }
      return { page: label, status: statuses.get(item.url) ?? null, embedded: !!item.embeddedOn, title: facts.title,
        linkRegions: [...groups.entries()].map(([region, rows]) => ({ region, fromPages: rows.map(({ page }) => page), examples: rows.slice(0, 3) })),
        sitemapLinks: [...maps].flatMap(([sitemap, { links }]) => links.filter(({ url }) => normalize(url) === address).slice(0, 1).map(({ text }) => ({ sitemap, text }))) };
    });
    if (readings.length) sources.push({ ref: "sampleNavigationRoutes", data: { readings,
      sitemaps: [...maps].map(([url, { heading, hasMain, linkedFrom, visibleLinks }]) => ({ url, heading, hasMain, linkedFrom, visibleLinks })) } });
  }
  if (procedure.id === "1.1.1" && visual?.items.length) {
    const imageReadings = new Map(visual.items.filter(({ page }) => documentLabels.has(page)).map((item) => [item.page, item]));
    const data = documentSample.flatMap(({ label, url, kind, linkedFrom }) => {
      const reading = imageReadings.get(label);
      return kind === "image" && reading && linkedFrom.length ? [{
        document: label, url, links: linkedFrom, image: reading.contentNl, labels: reading.texts, relationships: reading.relationsNl, screenshot: reading.file,
      }] : [];
    });
    if (data.length) sources.push({ ref: "documentImageLinkContexts", data: compact(data, 20) });
    const pictures = new Map(run.pages.flatMap(({ label, dir, pictures, facts }) => (pictures?.pictures ?? []).flatMap((picture) => {
      if (!picture.crop || picture.imageState === "fallback") return [];
      return [[join(dir, picture.crop), { label, picture, image: facts.images.find(({ path }) => path.join(" >>> ") === picture.where) }]] as const;
    })));
    const labelsOf = (values: string[]) => new Set(values.map((value) => value.trim().toLowerCase()).filter(Boolean));
    const diagrams = visual.items.flatMap(({ page, address, file, texts, relationsNl }) => {
      const current = pictures.get(file);
      if (!current || !relationsNl.length || !texts.length) return [];
      const labels = labelsOf(texts);
      const relatedDocuments = documentSample.flatMap(({ label, linkedFrom }) => {
        const document = imageReadings.get(label);
        if (!document || !document.relationsNl.length || !linkedFrom.some((link) => link.page === address)) return [];
        const sharedLabels = [...labelsOf(document.texts)].filter((value) => labels.has(value));
        return sharedLabels.length >= 2 ? [{ label, sharedLabels, relationsNl: document.relationsNl, file: document.file }] : [];
      });
      return [{ page, asset: current.picture.src, path: current.picture.where, alternative: current.picture.alt, browserName: current.image?.ax?.name,
        ignored: current.image?.ax?.ignored, nearby: current.image?.context, file, texts, relationsNl, relatedDocuments }];
    }).sort((a, b) => b.relatedDocuments.length - a.relatedDocuments.length);
    if (diagrams.length) sources.push({ ref: "illustratedRelationships", data: sampleAcrossPlaces(diagrams, 28) });
  }
  if (["1.3.3", "2.4.2", "3.1.1", "3.1.2", "3.3.1", "3.3.3", "3.3.4", "3.3.7", "4.1.3"].includes(procedure.id)) {
    const navigatedOnly = ["2.4.2", "3.1.1"].includes(procedure.id);
    const data = (run.states?.formErrors ?? []).flatMap(({ page, form, action, openedVia, fields, submitControl, preceding, attempts }) => {
      const observed = attempts.filter(({ requestBlocked, submitted, navigated, fieldTrial, failed, selectedChoices }) => !requestBlocked && !failed &&
        (["1.3.3", "3.1.2"].includes(procedure.id) ? submitted && !!selectedChoices?.length : navigated || !navigatedOnly && (submitted || fieldTrial)));
      return observed.length ? [{ page, form, action, openedVia, fields, submitControl, preceding, observed: observed.map(({
        input, fieldTrial, partialDateInputs, selectedChoices, submitted, navigated, urlAfterSubmit, titleAfterSubmit, documentAfterSubmit, invalidFields, newVisibleMessages, liveRegionMessages, spokenByItself, screenshot, outcome, focusAfterSubmit, sent, fieldAppearanceChanges,
      }) => ({ input, fieldTrial, partialDateInputs, selectedChoices, submitted, navigated, urlAfterSubmit, titleAfterSubmit, documentAfterSubmit, invalidFields, newVisibleMessages, liveRegionMessages, spokenByItself, screenshot, outcome, focusAfterSubmit, sent, fieldAppearanceChanges })) }] : [];
    });
    if (data.length) sources.push({ ref: "formResponses", data: compact(data, 12) });
  }
  if (["1.3.5", "2.1.1"].includes(procedure.id)) {
    const rows = (run.states?.formErrors ?? []).flatMap(({ page, form, action, openedVia, submitControl, attempts }) => {
      const observed = attempts.flatMap(({ input, requestBlocked, failed, submitted, navigated, urlAfterSubmit, documentAfterSubmit, resultFields, resultKeyboard, newVisibleMessages }) => {
        if (requestBlocked || failed || !submitted || !(procedure.id === "1.3.5" ? resultFields : resultKeyboard)) return [];
        return [{ input, navigated, urlAfterSubmit, documentAfterSubmit, newVisibleMessages: newVisibleMessages.slice(0, 3),
          ...(procedure.id === "1.3.5" ? { resultFields } : { resultKeyboard }) }];
      });
      return observed.length ? [{ page, form, action, openedVia, submitControl, observed }] : [];
    });
    if (rows.length) sources.push({ ref: "formSubmissionFollowUp", data: sampleAcrossPlaces(rows, 22) });
  }
  if (procedure.id === "4.1.3") {
    const replies = new Map<string, { firstPage: string; pages: string[]; panel: string; readings: unknown[] }>();
    for (const entry of extra?.browser ?? []) {
      if (!("chatReplies" in entry)) continue;
      for (const reading of entry.chatReplies ?? []) {
        const group = replies.get(reading.panel) ?? { firstPage: entry.page, pages: [], panel: reading.panel, readings: [] };
        if (!group.pages.includes(entry.page)) group.pages.push(entry.page);
        group.readings.push({ page: entry.page, ...reading });
        replies.set(reading.panel, group);
      }
    }
    if (replies.size) sources.push({ ref: "chatReplyAnnouncements", data: [...replies.values()] });
    const readings = (run.states?.downEvents ?? []).flatMap(({ page, control, viewport, state, details }) => {
      if (!details?.onDown.appeared.length || details.onDown.navigated) return [];
      const { appeared, live, focus } = details.onDown;
      return [{ page, control, viewport: viewport ?? "standaard", state, text: appeared, live, focus, release: details.afterRelease?.live ?? null }];
    });
    if (readings.length) sources.push({ ref: "pointerStatusMessages", data: compact(readings, 35) });
    const panels = interactionPages.flatMap(({ page, trials }) => trials.flatMap((trial) => {
      if ("error" in trial || !trial.after.panel?.shown || !trial.after.panel.id || !trial.openedAccessibility || trial.openedAccessibility.truncated) return [];
      return [{ page, panel: `#${trial.after.panel.id}`, trigger: trial.action.label, width: trial.width, tree: trial.openedAccessibility.tree }];
    }));
    const repeated = (run.states?.formErrors ?? []).flatMap(({ page, form, openedVia, attempts }) => {
      if (!openedVia) return [];
      const observed = attempts.filter(({ submitted, requestBlocked, navigated, failed, newVisibleMessages }) => submitted && !requestBlocked && !navigated && !failed && newVisibleMessages.length);
      if (!observed.length) return [];
      const original = panels.find((entry) => entry.page === page && entry.trigger === openedVia && form.startsWith(`${entry.panel} > `));
      if (!original) return [];
      const samePanel = panels.filter(({ panel, trigger, tree }) => panel === original.panel && trigger === openedVia && tree === original.tree);
      if (!samePanel.some((entry) => entry.page !== page)) return [];
      return [{ page, pages: [...new Set(samePanel.map(({ page }) => page))], form, panel: original.panel, openedVia, treeBeforeSubmission: original.tree,
        openedInSameTree: [...new Map(samePanel.map(({ page, width }) => [`${page}/${width}`, { page, width }])).values()],
        afterSubmission: observed.map(({ input, newVisibleMessages, liveRegionMessages, focusAfterSubmit }) => ({ input, newVisibleMessages, liveRegionMessages, focusAfterSubmit })) }];
    });
    if (repeated.length) sources.push({ ref: "repeatedFormStatusSemantics", data: repeated });
  }
  if (procedure.id === "2.4.2") {
    const titles = new Map(run.pages.map(({ label, facts }) => [label, { browserTitle: facts.title, text: facts.mainText.trim().slice(0, 480),
      headings: facts.headings.filter(({ visible }) => visible).slice(0, 5).map(({ text }) => text) }]));
    const authentication = browserProbes.flatMap((entry) => {
      const { page, authentication } = entriesOf(entry);
      const { label, externalOnly } = entriesOf(authentication);
      const title = typeof page === "string" ? titles.get(page) : undefined;
      return typeof label === "string" && title ? [{ page, ...title, button: label, externalOnly }] : [];
    });
    if (authentication.length) sources.push({ ref: "authenticationPageTitles", data: compact(authentication, 10) });
  }
  if (procedure.id === "3.3.4") {
    const data = (run.states?.formErrors ?? []).flatMap(({ page, form, action, fields, submitControl, preceding, attempts }) => {
      if (fields.length || !submitControl || !preceding?.length) return [];
      return attempts.filter(({ sent }) => sent?.some(({ method }) => method === "POST")).map(({
        sent, navigated, urlAfterSubmit, newVisibleMessages, outcome,
      }) => ({ page, form, action, submitControl, preceding, sent, navigated, urlAfterSubmit, newVisibleMessages, outcome }));
    });
    if (data.length) sources.push({ ref: "directFormSubmissions", data: compact(data, 18) });
  }
  if (["1.3.5", "2.1.1", "3.3.4"].includes(procedure.id)) {
    const terminal = (extra?.browser ?? []).flatMap((entry) => "portraitJourneys" in entry && entry.portraitJourneys && "finalSubmission" in entry.portraitJourneys && entry.portraitJourneys.finalSubmission
      ? [{ page: entry.page, viewport: entry.portraitJourneys.viewport, ...(procedure.id === "3.3.4" ? { earlier: entry.formJourneys } : {}), terminal: entry.portraitJourneys.finalSubmission }] : []);
    if (terminal.length) sources.push({ ref: "terminalFormSubmissions", data: compact(terminal, 18) });
  }
  if (["3.3.1", "3.3.3"].includes(procedure.id)) {
    const data = (run.states?.formErrors ?? []).flatMap(({ page, form, action, submitControl, attempts }) => attempts.flatMap(({
      input, fieldTrial, requestBlocked, failed, submitted, navigated, urlAfterSubmit, titleAfterSubmit, documentAfterSubmit, invalidFields, newVisibleMessages, fieldAppearanceChanges,
    }) => fieldTrial?.accepted && !requestBlocked && !failed ? [{
      page, form, action, submitControl, input, fieldTrial, submitted, navigated, urlAfterSubmit, titleAfterSubmit, documentAfterSubmit,
      invalidFields, newVisibleMessages: newVisibleMessages.slice(0, 5), messagesMeasured: newVisibleMessages.length, fieldAppearanceChanges,
    }] : []));
    if (data.length) sources.push({ ref: "isolatedRetrievalFields", data: compact(data, 20) });
  }
  if (["1.4.1", "3.2.2", "3.3.1", "3.3.3", "4.1.3"].includes(procedure.id)) {
    const readings = (extra?.browser ?? []).flatMap((entry) => "preSubmission" in entry && entry.preSubmission &&
      (!Array.isArray(entry.preSubmission) || entry.preSubmission.length) ? [{ page: entry.page, fields: entry.preSubmission }] : []);
    if (readings.length) sources.push({ ref: "preSubmissionFieldReadings", data: sampleAcrossPlaces(readings, 26) });
  }
  if (procedure.id === "3.2.2") {
    const data = (extra?.browser ?? []).flatMap((entry) => "formJourneys" in entry ? (entry.formJourneys ?? []).flatMap(({ form, steps }) =>
      steps.flatMap(({ label, after, subsequentInput }) => subsequentInput?.length ? [{ page: entry.page, form, afterAction: label, headings: after.heading, fields: subsequentInput }] : [])) : []);
    if (data.length) sources.push({ ref: "fieldChangesInFormSteps", data: sampleAcrossPlaces(data, 20) });
  }
  if (["2.1.1", "2.1.2", "2.4.3", "2.4.11", "3.2.1"].includes(procedure.id)) {
    const stop = ({ index, path, text, region, inViewport, coveredBy, focusNotMeasured, focusScreenshot }: RunData["pages"][number]["tabwalk"]["stops"][number]) => ({ index, path, text, region, inViewport, coveredBy, focusNotMeasured, focusScreenshot });
    const pages = run.pages.flatMap(({ label, facts, tabwalk, tabwalkNarrow }) => {
      const onFocus = tabwalk.focusThrownAwayBy ?? [];
      const positiveTabIndex = facts.controls.filter(({ tabindex }) => Number(tabindex) > 0).map(({ path, tabindex, text, labelText }) => ({ path, tabindex, text, labelText }));
      if (!onFocus.length && !positiveTabIndex.length && ![tabwalk.outcome, tabwalkNarrow?.outcome].includes("navigated-on-focus") && ![tabwalk.outcome, tabwalkNarrow?.outcome].includes("trapped")) return [];
      const sample = (walk: typeof tabwalkNarrow) => walk ? { outcome: walk.outcome, initial: walk.stops.slice(0, 7).map(stop), last: walk.stops.slice(-3).map(stop) } : null;
      return [{ page: label, lostFocusOn: onFocus, positiveTabIndex, wide: sample(tabwalk), narrow: sample(tabwalkNarrow) }];
    });
    const states = (run.siteStates?.states ?? []).flatMap((state) => {
      const walk = run.stateEvidence?.[state.id]?.tabwalk;
      const panel = run.stateEvidence?.[state.id]?.openedPanel;
      const page = run.pages.find(({ item }) => item.url === state.url)?.label;
      if (!state.reached || !walk || !page) return [];
      const footer = walk.stops.findIndex(({ region }) => region?.startsWith("footer"));
      const transitions = walk.stops.filter(({ region }, index, all) => index === 0 || region !== all[index - 1]?.region).slice(0, 14);
      return [{ page, state: state.id, viewport: state.viewport, outcome: walk.outcome, panel: panel?.selector ?? null, transitions: transitions.map(stop),
        afterFirstFooter: footer < 0 ? [] : walk.stops.slice(footer, footer + 12).map(stop), covered: walk.stops.filter(({ coveredBy }) => coveredBy).slice(0, 6).map(stop) }];
    });
    if (pages.length || states.length) sources.push({ ref: "keyboardJourneys", data: compact({ pages, states }, 21) });
  }
  if (procedure.id === "2.1.2") {
    const readings = run.pages.flatMap(({ label, tabwalk, tabwalkNarrow, tabwalkDark }) => ([
      { walk: tabwalk, viewport: "standaard licht" }, { walk: tabwalkNarrow, viewport: "smal" }, { walk: tabwalkDark, viewport: "standaard donker" },
    ]).flatMap(({ walk, viewport }) => {
      if (!walk) return [];
      const readStop = ({ index, path, text, tag }: typeof walk.stops[number]) => ({ index, path, text, tag });
      return walk.stops.flatMap((stop, index) => {
        if (!["audio", "video"].includes(stop.tag)) return [];
        const path = stop.path.join(" >>> ");
        const next = walk.stops.slice(index + 1).find((candidate) => candidate.path.join(" >>> ") !== path);
        const previous = walk.stops[index - 1];
        return [{ page: label, viewport, outcome: walk.outcome, entered: readStop(stop),
          previous: previous ? readStop(previous) : null, next: next ? readStop(next) : null }];
      });
    }));
    if (readings.length) sources.push({ ref: "nativeMediaTabTraversal", data: sampleAcrossPlaces(readings, 25) });
  }
  if (procedure.id === "2.1.1") {
    const anchors = (extra?.browser ?? []).flatMap((entry) => "plainAnchors" in entry && entry.plainAnchors?.length ? [{ page: entry.page, anchors: entry.plainAnchors }] : []);
    if (anchors.length) sources.push({ ref: "plainAnchorPointerChecks", data: sampleAcrossPlaces(anchors, 25) });
  }
  if (procedure.id === "2.4.11") {
    type Walk = RunData["pages"][number]["tabwalk"];
    const summarise = (page: string, viewport: unknown, scheme: string | null, walk: Pick<Walk, "stops" | "outcome" | "initialFocus" | "contextChanges">, state?: string, dir?: string) => {
      const covered = walk.stops.flatMap(({ path, text, ariaLabel, ax, href, coveredBy, coveragePoints, focusPaint, inViewport, clipVerified, focusScreenshot }) => coveredBy ? [{
        path, text, name: ax?.name || ariaLabel, href, coveredBy, coveragePoints, focusPaint, inViewport, clipVerified,
        screenshot: focusScreenshot && dir ? join(dir, focusScreenshot) : focusScreenshot,
      }] : []);
      const first = walk.initialFocus;
      const initialFocus = first && { path: first.path, text: first.text, inViewport: first.inViewport, coveredBy: first.coveredBy, coveragePoints: first.coveragePoints };
      return { page, viewport, scheme, state, outcome: walk.outcome, reached: walk.stops.length, initialFocus, tabPresses: walk.contextChanges?.presses,
        outsideViewport: walk.stops.filter(({ inViewport }) => !inViewport).length, coveredCount: covered.length,
        covered: covered.toSorted((a, b) => (a.coveragePoints?.targetHits ?? 0) - (b.coveragePoints?.targetHits ?? 0)).slice(0, 9) };
    };
    const pages = run.pages.flatMap(({ label, dir, tabwalk, tabwalkDark, tabwalkNarrow }) => [
      summarise(label, RENDERING.viewport, "light", tabwalk, undefined, dir),
      ...(tabwalkDark ? [summarise(label, RENDERING.viewport, "dark", tabwalkDark, undefined, dir)] : []),
      ...(tabwalkNarrow ? [summarise(label, NARROW, "light", tabwalkNarrow, undefined, dir)] : []),
    ]);
    const states = (run.siteStates?.states ?? []).flatMap((state) => {
      const walk = run.stateEvidence?.[state.id]?.tabwalk;
      const page = run.pages.find(({ item }) => item.url === state.url)?.label;
      return state.reached && page && walk ? [summarise(page, state.viewport, null, walk, state.id)] : [];
    });
    if (pages.length) sources.push({ ref: "forwardFocusGeometry", data: { pages, states } });
  }
  if (["2.1.1", "2.1.2", "3.2.1"].includes(procedure.id)) {
    const searchRoutes = interactionPages.flatMap(({ page, searches }) => searches.flatMap(({ term, after, searchFieldStops, outputKeyboard }) => outputKeyboard
      ? [{ page, term, result: after.result, searchFieldStops, controlCount: outputKeyboard.controlCount, reverseLeft: outputKeyboard.reverseLeft,
        steps: outputKeyboard.steps.map((stop) => stop ? { id: stop.id, tag: stop.tag, text: stop.text, href: stop.href, inside: stop.inside,
          sameAddress: stop.url === after.url, sameDocument: stop.document === after.document } : null) }] : []));
    if (searchRoutes.length) sources.push({ ref: "searchOutputKeyboard", data: searchRoutes });
    const followedResults = (extra?.browser ?? []).flatMap((entry) => "searchOrder" in entry ? (entry.searchOrder ?? []).flatMap(({ address, keyboard }) => keyboard ? [{ page: entry.page, address, ...keyboard }] : []) : []);
    if (followedResults.length) sources.push({ ref: "followedSearchResultsKeyboard", data: followedResults });
    const data = interactionPages.flatMap(({ page, filterNames, narrowFilterNames }) => {
      const routes = [...(filterNames ?? []), ...(narrowFilterNames ?? [])].flatMap(({ label, panel, width, keyboardRoute }) => {
        if (!keyboardRoute) return [];
        const { forward, backward, firstInsideAt, changedUrl, windowsBefore, windowsAfter } = keyboardRoute;
        const leftForward = firstInsideAt >= 0 && forward.at(-1)?.inside === false;
        const leftBackward = backward.at(-1)?.inside === false;
        return [{ label, panel, width, changedUrl, windowsBefore, windowsAfter, entered: firstInsideAt >= 0, leftForward, leftBackward,
          reached: forward.filter((state) => state?.inside).map((state) => state!.id || state!.label || state!.tag),
          next: forward.at(-1), previous: backward.at(-1) }];
      });
      return routes.length ? [{ page, routes }] : [];
    });
    if (data.length) sources.push({ ref: "openedFilterKeyboard", data: compact(data, 24) });
  }
  if (["2.1.1", "2.1.2", "2.4.3"].includes(procedure.id)) {
    const readings = browserProbes.flatMap((entry) => {
      const { page, blockerKeyboardExits } = entriesOf(entry);
      return Array.isArray(blockerKeyboardExits) ? blockerKeyboardExits.map((reading) => ({ page, ...entriesOf(reading) })) : [];
    });
    if (readings.length) sources.push({ ref: "blockerKeyboardExits", data: readings });
  }
  if (["2.1.1", "4.1.2"].includes(procedure.id)) {
    const readings = browserProbes.flatMap((entry) => {
      const { page, expandedNarrow, expandedAt320 } = entriesOf(entry);
      return [expandedNarrow, expandedAt320].flatMap((expanded) => Array.isArray(expanded) ? expanded.flatMap((row) => {
        const { id, label, width, before, accessibility, activations } = entriesOf(row);
        return Array.isArray(activations) && activations.length ? [{ page, panel: id, label, width, before, accessibility, activations }] : [];
      }) : []);
    });
    if (readings.length) sources.push({ ref: "navigationActivationWithoutInitialPanel", data: sampleAcrossPlaces(readings, 26) });
  }
  if (["1.3.2", "2.1.1", "2.1.2", "2.1.4", "3.2.1"].includes(procedure.id)) {
    const readings = interactionPages.flatMap(({ page, filterNames, narrowFilterNames }) =>
      [...(filterNames ?? []), ...(narrowFilterNames ?? [])].flatMap<Record<string, unknown>>(({ label, panel, width, expandedChoices: expanded, singleKeys }) => {
        const keyTrial = singleKeys ?? expanded?.keys;
        if (procedure.id === "2.1.4") return keyTrial ? [{ page, label, panel, width, expandedWith: expanded?.openedWith, ...keyTrial }] : [];
        if (!expanded) return [];
        const location = { page, label, panel, width, openedWith: expanded.openedWith, countBefore: expanded.countBefore, countAfter: expanded.countAfter };
        if (procedure.id === "3.2.1") return [{ ...location, reachedExtraChoices: expanded.reached.length, leftPanel: expanded.leftPanel, changedUrl: expanded.changedUrl, windowsBefore: expanded.windowsBefore, windowsAfter: expanded.windowsAfter }];
        if (procedure.id === "2.1.1" || procedure.id === "2.1.2") return [{ ...location, reached: expanded.reached.length, examples: expanded.reached.slice(0, 8), unvisited: expanded.unvisited.length,
          unvisitedExamples: expanded.unvisited.slice(0, 8), leftPanel: expanded.leftPanel, changedUrl: expanded.changedUrl }];
        return [{ ...location, choices: expanded.choices.slice(0, 8).map(({ index, label }) => ({ index, label })), measuredAccessibleNames: expanded.measuredAccessibleNames,
          visualOrder: expanded.visualOrder.slice(0, 8), sameVisualAndDomOrder: expanded.sameVisualAndDomOrder,
          sameAccessibleAndDomOrder: expanded.sameAccessibleAndDomOrder,
          accessibility: expanded.accessibility.slice(0, expanded.sameVisualAndDomOrder && expanded.sameAccessibleAndDomOrder ? 250 : 1_300) }];
      }));
    if (readings.length) sources.push({ ref: "expandedFilterChoices", data: sampleAcrossPlaces(readings, 40) });
  }
  if (["2.4.3", "4.1.2"].includes(procedure.id)) {
    const readings = interactionPages.flatMap(({ page, filterNames, narrowFilterNames }) =>
      [...(filterNames ?? []), ...(narrowFilterNames ?? [])].flatMap(({ label, panel, width, expandedChoices }) => {
        const disclosure = expandedChoices?.disclosure;
        if (!disclosure) return [];
        const focus = (steps: typeof disclosure.nextAfterExpansion) => steps.map((step) => step && ({ id: step.id, text: step.text, inViewport: step.inViewport }));
        const { initially, shortListTab, expanded, nextAfterExpansion, collapsed } = disclosure;
        return [{ page, panel, label, width, before: expandedChoices.countBefore, afterEnter: expandedChoices.countAfter, initially, shortListTab, expanded,
          nextAfterExpansion: focus(nextAfterExpansion), collapsed: collapsed ? { ...collapsed, next: focus(collapsed.next) } : null }];
      }));
    if (readings.length) sources.push({ ref: "filterExpansionKeyboardAndSemantics", data: sampleAcrossPlaces(readings, 20) });
  }
  if (["2.1.1", "4.1.2"].includes(procedure.id)) {
    const cards = (extra?.browser ?? []).flatMap((entry) => "dialogCards" in entry && entry.dialogCards ? [{ page: entry.page, reading: entry.dialogCards }] : []);
    if (cards.length) sources.push({ ref: "dialogCardActivation", data: compact(cards, 20) });
  }
  if (procedure.id === "2.4.11") {
    const routes = (extra?.browser ?? []).flatMap((entry) => "dialogCards" in entry && entry.dialogCards && "trials" in entry.dialogCards
      ? entry.dialogCards.trials.flatMap(({ operation, panel }) => panel?.focusRoute ? [{ page: entry.page, operation, title: panel.title, selector: panel.selector, ...panel.focusRoute }] : []) : []);
    if (routes.length) sources.push({ ref: "dialogFocusRoutes", data: sampleAcrossPlaces(routes, 22) });
  }
  if (procedure.id === "3.1.2") {
    const dialogs = (extra?.browser ?? []).flatMap((entry) => "dialogCards" in entry && entry.dialogCards && "trials" in entry.dialogCards
      ? entry.dialogCards.trials.flatMap(({ panel }) => panel && "language" in panel ? [{
        page: entry.page, selector: panel.selector, title: panel.title, text: panel.text, language: panel.language, languageChanges: panel.languageChanges,
      }] : []) : []);
    if (dialogs.length) sources.push({ ref: "openedDialogLanguages", data: sampleAcrossPlaces(dialogs, 24) });
  }
  if (procedure.id === "2.1.1") {
    const reset = interactionPages.flatMap(({ page, queryReset }) => queryReset ? [{ page, ...queryReset }] : []);
    if (reset.length) sources.push({ ref: "queryResetKeyboardRoute", data: compact(reset, 25) });
  }
  if (["2.1.1", "2.1.2"].includes(procedure.id)) {
    const search = interactionPages.flatMap(({ page, searches }) => searches.flatMap(({ term, after, resultReplaced, searchFieldStops }) => searchFieldStops?.length
      ? [{ page, term, width: after.width, result: after.result, resultReplaced, stops: searchFieldStops }] : []));
    if (search.length) sources.push({ ref: "keyboardExitAfterSearch", data: compact(search, 26) });
    const filters = interactionPages.flatMap(({ page, filterNames, narrowFilterNames }) => [...(filterNames ?? []), ...(narrowFilterNames ?? [])].flatMap(({ label, panel, width, placeholder, filtered }) =>
      filtered?.exits?.length ? [{ page, panel, label, width, placeholder, term: filtered.term,
        visibleOptionsBefore: filtered.before.visible.length, visibleOptionsAfter: filtered.after.visible.length, route: filtered.exits }] : []));
    if (filters.length) sources.push({ ref: "keyboardExitAfterFiltering", data: sampleAcrossPlaces(filters, 32) });
  }
  if (["2.1.4", "2.2.2", "2.3.1", "2.5.1", "2.5.2", "2.5.7"].includes(procedure.id)) {
    const checkMotion = ["2.2.2", "2.3.1"].includes(procedure.id);
    const state = ({ atMs, runningAnimations, media, examined, controls, controlsWithPressListeners, inlineHandlers, draggable, keyboardAttributes }: Awaited<ReturnType<typeof openedPanelActivity>>) => checkMotion
      ? { atMs, runningAnimations, media } : procedure.id === "2.1.4" ? { examined, controls, keyboardAttributes } : { examined, controls, controlsWithPressListeners, inlineHandlers, draggable };
    const activity = interactionPages.flatMap(({ page, filterNames, narrowFilterNames }) => [...(filterNames ?? []), ...(narrowFilterNames ?? [])].flatMap(({ label, panel, width, activity }) => {
      if (!activity) return [];
      const { atOpen, afterInteraction } = activity;
      return [{ page, label, panel, width, atOpen: state(atOpen), afterInteraction: afterInteraction ? state(afterInteraction) : null }];
    }));
    if (activity.length) sources.push({ ref: "openedFilterActivity", data: sampleAcrossPlaces(activity, 32) });
    const panels = interactionPages.flatMap(({ page, trials }) => trials.flatMap((trial) => "error" in trial || !trial.panelActivity ? [] : [{
      page, label: trial.action.label, path: trial.action.path, width: trial.width, reading: state(trial.panelActivity),
    }]));
    if (panels.length) sources.push({ ref: "openedPanelActivity", data: sampleAcrossPlaces(panels, 32) });
  }
  if (procedure.id === "1.4.13") {
    const hover = interactionPages.flatMap(({ page, filterNames, narrowFilterNames }) => [...(filterNames ?? []), ...(narrowFilterNames ?? [])].flatMap(({ label, panel, width, hover }) =>
      hover ? [{ page, label, panel, width, ...hover }] : []));
    if (hover.length) sources.push({ ref: "openedFilterHover", data: compact(hover, 34) });
    const panels = interactionPages.flatMap(({ page, openedHover }) => (openedHover ?? []).map((reading) => ({ page, ...reading })));
    if (panels.length) sources.push({ ref: "openedPanelHover", data: sampleAcrossPlaces(panels, 25) });
  }
  if (["2.1.1", "2.1.2", "2.4.3", "4.1.2"].includes(procedure.id)) {
    const readings = interactionPages.flatMap(({ page, trials }) => trials.flatMap((trial) =>
      "error" in trial || !trial.panelExit ? [] : [{ page, width: trial.width, opener: trial.action.label, ...trial.panelExit }]));
    const groups = new Map<string, { page: string; pages: string[]; width: number | null; reading: unknown }>();
    for (const { page, width, before, after, ...result } of readings) {
      const reading = { ...result, sameAddress: before === after };
      const key = JSON.stringify([width, reading]);
      const group = groups.get(key) ?? { page, pages: [], width: width ?? null, reading };
      if (!group.pages.includes(page)) group.pages.push(page);
      groups.set(key, group);
    }
    if (readings.length) sources.push({ ref: "panelCloseOperation", data: { readings: readings.length, groups: [...groups.values()] } });
  }
  if (["3.2.3", "3.2.4"].includes(procedure.id)) {
    type Variant = { pages: string[]; complete: boolean; controls: { tag: string; label: string }[] };
    const groups = new Map<string, { filter: string; width: number; variants: Map<string, Variant> }>();
    for (const { page, filterNames, narrowFilterNames } of interactionPages) {
      for (const { label, width, keyboardRoute } of [...(filterNames ?? []), ...(narrowFilterNames ?? [])]) {
        if (!width || !keyboardRoute || keyboardRoute.firstInsideAt < 0 || keyboardRoute.changedUrl) continue;
        const filter = label.replace(/\s*\([\d.,]+\)$/, "");
        const key = JSON.stringify([filter, width]);
        const controls = keyboardRoute.forward.flatMap((step) => step?.inside ? [{ tag: step.tag, label: step.label }] : []);
        const last = keyboardRoute.forward.at(-1);
        const complete = last?.inside === false && last.panelVisible;
        const group = groups.get(key) ?? { filter, width, variants: new Map<string, Variant>() };
        const fingerprint = JSON.stringify([complete, controls]);
        const variant = group.variants.get(fingerprint) ?? { pages: [], complete, controls };
        if (!variant.pages.includes(page)) variant.pages.push(page);
        group.variants.set(fingerprint, variant);
        groups.set(key, group);
      }
    }
    const comparisons = [...groups.values()].flatMap(({ filter, width, variants }) => {
      const measurements = [...variants.values()];
      return new Set(measurements.flatMap(({ pages }) => pages)).size >= 2 ? [{ filter, width, measurements }] : [];
    });
    if (comparisons.length) sources.push({ ref: "openedFilterNavigationComparisons", data: compact(comparisons, 22) });
  }
  if (procedure.id === "3.2.2") {
    const data = interactionPages.flatMap(({ page, openedUrl, trials, filterNames }) => trials.flatMap((trial) => {
      if ("error" in trial || trial.action.type !== "choice" || trial.before.document === trial.after.document) return [];
      const { action, width, activation, before, after, afterUrl } = trial;
      const group = filterNames?.find(({ panel, scheme }) => scheme === "light" && action.scope === `[id=${JSON.stringify(panel)}]`);
      return [{ page, openedUrl, afterUrl, width, activation, action, trigger: before.trigger, textInOpenGroup: before.area,
        group: group?.label, groupSearchField: group?.placeholder, groupSearchName: group?.accessibility, focusAfter: after.focus }];
    }));
    if (data.length) sources.push({ ref: "inputChangesDocument", data });
  }
  if (procedure.id === "3.3.2") {
    const readings = interactionPages.flatMap(({ page, filterNames, narrowFilterNames }) =>
      [...(filterNames ?? []), ...(narrowFilterNames ?? [])].flatMap(({ label, panel, width, path, filtered }) => {
        const before = filtered?.cuesBefore;
        const after = filtered?.cuesAfter;
        if (!before?.placeholder || before.value || !after?.value) return [];
        return [{ page, panel, label, width, field: path, before, after }];
      }));
    if (readings.length) sources.push({ ref: "filledFilterSearchInstructions", data: sampleAcrossPlaces(readings, 35) });
  }
  if (procedure.id === "2.1.2") {
    const data = run.pages.flatMap(({ label, item, tabwalk }) => tabwalk.reverseTab ? [{
      page: label, pageType: run.siteModel?.pageTypes.find(({ pages }) => pages.includes(item.url))?.descriptionNl, route: tabwalk.reverseTab,
    }] : []);
    if (data.length) sources.push({ ref: "reverseKeyboardRoutes", data: compact(data, Math.max(12, run.pages.length)) });
    const resultRoutes = (run.states?.formErrors ?? []).flatMap(({ page, form, attempts }) => attempts.flatMap(({ input, urlAfterSubmit, resultKeyboard }) =>
      resultKeyboard ? [{ page, form, input, urlAfterSubmit, resultKeyboard }] : []));
    if (resultRoutes.length) sources.push({ ref: "resultKeyboardRoutes", data: compact(resultRoutes, 12) });
  }
  if (procedure.id === "1.3.4") {
    const data = (run.siteStates?.states ?? []).flatMap((state) => state.kind === "process" ? (state.perPageType ?? []).map((reading) => ({
      state: state.id, ...reading,
    })) : []);
    if (data.length) sources.push({ ref: "portraitProcessStates", data });
    const controls = browserProbes.flatMap((entry) => {
      const { page, blockerControls } = entriesOf(entry);
      const { narrow } = entriesOf(blockerControls);
      return Array.isArray(narrow) && narrow.length ? [{ page, blockers: narrow }] : [];
    });
    if (controls.length) sources.push({ ref: "portraitBlockerContents", data: sampleAcrossPlaces(controls, 25) });
    const tabs = interactionPages.flatMap(({ page, trials }) => trials.flatMap((trial) => "error" in trial || trial.width !== 320 || trial.action.type !== "tab" || !trial.after.panel?.shown ? [] : [{
      page, width: trial.width, action: trial.action.label, content: trial.after.area, panel: trial.after.panel,
    }]));
    if (tabs.length) sources.push({ ref: "portraitTabPanels", data: sampleAcrossPlaces(tabs, 22) });
    if (visual?.orientation?.length) sources.push({ ref: "orientationImageReadings", data: visual.orientation });
  }
  if (procedure.id === "2.5.3") {
    const playback = (extra?.browser ?? []).flatMap((entry) => "customPlayers" in entry ? (entry.customPlayers ?? []).flatMap((player) =>
      "activeControls" in player && player.activeControls ? [{ page: entry.page, url: player.url, afterActivation: player.activeControls, playLabel: player.control }] : []) : []);
    if (playback.length) sources.push({ ref: "playerControlNamesAfterActivation", data: playback });
    const groups = new Map<string, { page: string; readings: { page: string; width: number | undefined; scheme: string }[]; field: unknown }>();
    for (const { page, filterNames, narrowFilterNames } of interactionPages) {
      for (const { scheme, width, label, panel, path, placeholder, labels, explicitName, accessibility, searchVisible } of [...(filterNames ?? []), ...(narrowFilterNames ?? [])]) {
        if (!searchVisible || !accessibility || !labels?.length && !placeholder) continue;
        const field = { label, panel, path, placeholder, labels, explicitName, accessibility };
        const key = JSON.stringify(field);
        const group = groups.get(key) ?? { page, field, readings: [] };
        group.readings.push({ page, width, scheme });
        groups.set(key, group);
      }
    }
    if (groups.size) sources.push({ ref: "openedFilterFieldNames", data: sampleAcrossPlaces([...groups.values()], 30) });
  }
  if (["1.4.11", "2.4.7"].includes(procedure.id)) {
    const readings = run.pages.flatMap(({ label: page, dir, tabwalk, tabwalkDark, tabwalkNarrow }) =>
      [{ width: 1280, scheme: "light", walk: tabwalk }, { width: 1280, scheme: "dark", walk: tabwalkDark }, { width: 360, scheme: "light", walk: tabwalkNarrow }]
        .flatMap(({ width, scheme, walk }) => (walk?.stops ?? []).flatMap((stop) => stop.focusDrawnBy ? [{
          page, width, scheme, path: stop.path, drawnBy: stop.focusDrawnBy, stop: stop.index + 1, clipVerified: stop.clipVerified,
          outline: stop.outline, unfocusedOutline: stop.unfocusedOutline, pixelShare: stop.focusPixelShare, indicatorRatio: stop.indicatorRatio,
          screenshot: stop.focusScreenshot ? join(dir, stop.focusScreenshot) : null,
        }] : [])));
    if (readings.length) sources.push({ ref: "drawnControlFocus", data: sampleAcrossPlaces(readings, 25) });
  }
  if (procedure.id === "1.4.12") {
    const reopened = (run.siteStates?.states ?? []).flatMap(({ id, url, reached, viewport, files }) => {
      const reading = reached ? run.stateEvidence?.[id]?.textSpacing : undefined;
      if (!reading) return [];
      const page = run.pages.find(({ item }) => item.url === url)?.label;
      return [{ page, state: id, viewport, appliedBeforeOpening: reading.appliedBeforeOpening, reachedWithSpacing: reading.reachedWithSpacing,
        stateStillReachedAfterwards: reading.stateStillReachedAfterwards, horizontalScroll: reading.horizontalScrollAfter,
        resistantText: reading.textWithoutSpacingCount, clippedBefore: reading.clippedBefore, newClipping: reading.newlyClipped?.length,
        examples: reading.newlyClipped?.slice(0, 6), reason: reading.reasonNl, image: files.textSpacingScreenshot }];
    });
    if (reopened.length) sources.push({ ref: "openedStateTextSpacing", data: sampleAcrossPlaces(reopened, 25) });
    const data = interactionPages.flatMap(({ page, textSpacing }) => (textSpacing ?? []).flatMap(({ spaced: _layout, placeholderClipping: _placeholders, ...reading }) =>
      reading.clippedText.length || reading.movedText.length ? [{ page, ...reading }] : []));
    if (data.length) sources.push({ ref: "measuredTextSpacingChanges", data: compact(data, 25) });
    const coverage = interactionPages.flatMap(({ page, textSpacing }) => (textSpacing ?? []).map(({ state, width, applied, spaced, checkedClipping, horizontalReach, clippedText, movedText }) => ({
      page, state, width, applied, checkedClipping, scrollWidth: spaced?.scrollWidth ?? null, testedEdges: horizontalReach?.length ?? 0,
      clippedTexts: clippedText.length, movedOutOfReach: movedText.length,
    })));
    const edges = interactionPages.flatMap(({ page, textSpacing }) => (textSpacing ?? []).flatMap(({ state, width, horizontalReach }) =>
      horizontalReach?.length ? [{ page, state, width, edges: horizontalReach }] : []));
    if (coverage.length) sources.push({ ref: "textSpacingCoverage", data: coverage });
    if (edges.length) sources.push({ ref: "textSpacingScrollReach", data: sampleAcrossPlaces(edges, 24) });
    const placeholders = new Map<string, { before: unknown; after: unknown; places: Map<string, { pages: string[]; state: string; width: number | undefined; fieldStates?: unknown }> }>();
    for (const { page, textSpacing } of interactionPages) {
      for (const { state, width, placeholderClipping } of textSpacing ?? []) {
        for (const { before, after, fieldStates } of placeholderClipping ?? []) {
          const key = JSON.stringify([before, after]);
          const group = placeholders.get(key) ?? { before, after, places: new Map() };
          const stateKey = JSON.stringify([state, width, fieldStates]);
          const place = group.places.get(stateKey) ?? { pages: [], state, width, ...(fieldStates ? { fieldStates } : {}) };
          if (!place.pages.includes(page)) place.pages.push(page);
          group.places.set(stateKey, place);
          placeholders.set(key, group);
        }
      }
    }
    if (placeholders.size) sources.push({ ref: "placeholderSpacingClipping", data: [...placeholders.values()].slice(0, 24).map(({ before, after, places }) => ({
      before, after, states: [...places.values()].sort((a, b) => Number(a.state === "begintoestand") - Number(b.state === "begintoestand")),
    })) });
  }
  if (procedure.id === "1.4.10") {
    const active = interactionPages.flatMap(({ page, trials }) => trials.flatMap((trial) => "error" in trial || !trial.layout || !trial.after.panel?.shown ? [] : [{
      page, state: trial.action.label, panel: trial.after.panel.id, width: trial.width, before: trial.layout.before.scrollWidth, after: trial.layout.after.scrollWidth,
      text: trial.after.area.slice(0, 360), contentAtEdges: trial.layout.after.offscreen.slice(0, 6),
    }]));
    if (active.length) sources.push({ ref: "narrowOpenedStateLayouts", data: sampleAcrossPlaces(active, 25) });
    const properties = interactionPages.flatMap(({ page, trials }) => trials.flatMap((trial) => {
      const layout = "layout" in trial ? trial.layout?.openedTab : null;
      const values = layout?.offscreen.filter(({ term }) => term).slice(0, 12);
      return layout && values?.length ? [{ page, tab: trial.action.label, width: layout.width, scrollWidth: layout.scrollWidth, scrollX: layout.scrollX, values }] : [];
    }));
    if (properties.length) sources.push({ ref: "openedTabReflowValues", data: sampleAcrossPlaces(properties, 18) });
    const openMenus = interactionPages.flatMap(({ page, narrow, nestedNavigation }) => (nestedNavigation ?? []).flatMap(({ label, openedFrom, layoutWithMenu }) => {
      if (!layoutWithMenu || layoutWithMenu.scrollWidth > layoutWithMenu.width + 2) return [];
      const outside = layoutWithMenu.offscreen.filter(({ textLeft, scrollers }) => textLeft < -2 && !scrollers.length).slice(0, 8);
      return outside.length ? [{ page, width: layoutWithMenu.width, scrollWidth: layoutWithMenu.scrollWidth, menu: label, openedFrom, outside,
        alsoOutsideBeforeOpening: outside.filter((row) => narrow.offscreen.some((initial) => JSON.stringify(initial.path) === JSON.stringify(row.path) && initial.text === row.text)).map(({ text }) => text) }] : [];
    }));
    if (openMenus.length) sources.push({ ref: "textBeyondOpenedNavigation", data: sampleAcrossPlaces(openMenus, 18) });
    const scrollCover = interactionPages.flatMap(({ page, shiftedTargets }) => (shiftedTargets ?? []).flatMap(({ width, start, end, activation, beforeCover, afterCover }) =>
      beforeCover?.length || afterCover?.length ? [{ page, width, start, end, activation, beforeCover, afterCover }] : []));
    if (scrollCover.length) sources.push({ ref: "navigationCoverAfterScrolling", data: sampleAcrossPlaces(scrollCover, 22) });
    const replayed = (run.siteStates?.states ?? []).flatMap(({ id, url, reached, files }) => {
      const reading = reached ? run.stateEvidence?.[id]?.reflow : undefined;
      if (!reading) return [];
      const page = run.pages.find(({ item }) => item.url === url)?.label;
      return [{ page, state: id, width: reading.viewport?.width, stateReachedAtReflow: reading.stateReachedAtReflow,
        scrollWidth: reading.scrollWidth, horizontalScroll: reading.horizontalScroll,
        clipped: reading.clipped.length, clippingExamples: reading.clipped.slice(0, 6), overflowExamples: reading.offenders.slice(0, 6), image: files.reflowScreenshot }];
    });
    if (replayed.length) sources.push({ ref: "openedStateReflow", data: sampleAcrossPlaces(replayed, 25) });
  }
  if (procedure.id === "3.2.3") {
    const searchOrder = interactionPages.flatMap(({ page, searchEntryPoints }) => {
      if (!searchEntryPoints) return [];
      return [[1280, searchEntryPoints.wide], [320, searchEntryPoints.narrow]].flatMap(([width, entries]) => {
        if (!Array.isArray(entries)) return [];
        const fields = entries.filter(({ shown, area }) => shown && area);
        return fields.length > 1 ? [{ page, width, controls: fields }] : [];
      });
    });
    if (searchOrder.length) sources.push({ ref: "searchControlOrderByWidth", data: sampleAcrossPlaces(searchOrder, 30) });
  }
  if (procedure.id === "2.4.3") {
    const data = (extra?.browser ?? []).flatMap((entry) => "naturalFocus" in entry && entry.naturalFocus ? [{ page: entry.page, steps: entry.naturalFocus }] : []);
    if (data.length) sources.push({ ref: "focusAfterLoad", data: compact(data, 12) });
    const initialFocusSequences = data.flatMap(({ page, steps }) => {
      const controls = run.pages.find(({ label }) => label === page)?.facts.controls ?? [];
      const declared = controls.flatMap(({ path, tabindex, visible, ax, labelText, box }) => tabindex && Number(tabindex) > 0 && visible ?
        [{ path, tabindex: Number(tabindex), label: ax?.name || labelText, position: box ? { left: box.x, top: box.y } : null }] : []);
      if (!declared.length) return [];
      const actual = steps.after.map(({ focus }) => {
        const attribute = focus && declared.find(({ path }) => JSON.stringify(path) === JSON.stringify(focus.path));
        return focus ? { ...focus, tabindex: attribute?.tabindex ?? null, label: attribute?.label ?? focus.text } : null;
      });
      const actualPositive = actual.filter((stop) => stop?.tabindex != null);
      const recordedPaths = new Set(actualPositive.map((stop) => stop!.path.join(" >>> ")));
      const compared = declared.filter(({ path }) => recordedPaths.has(path.join(" >>> ")));
      const sameOrder = compared.length >= 2 && compared.map(({ path }) => path.join(" >>> ")).every((path, index) => path === actualPositive[index]?.path.join(" >>> "));
      return [{ page, start: steps.initial, declaredInDomOrder: declared, actualTabStops: actual,
        comparison: compared.length >= 2 ? { domLabels: compared.map(({ label }) => label), actualLabels: actualPositive.map((stop) => stop!.label), sameOrder } : null }];
    });
    if (initialFocusSequences.length) sources.push({ ref: "positiveTabindexFocusSequences", data: initialFocusSequences });
    const pagination = interactionPages.flatMap(({ page, pagination, searches }) => [
      ...(pagination ? [{ page, state: "begintoestand", ...pagination }] : []),
      ...searches.flatMap(({ term, after, paginationTrials }) => paginationTrials.length ? [{
        page, state: "na zoeken", term, address: after.url, result: after.result, links: after.pagination, trials: paginationTrials,
      }] : []),
    ]);
    if (pagination.length) sources.push({ ref: "searchPaginationKeyboard", data: compact(pagination, 22) });
  }
  if (procedure.id === "3.2.6") {
    type HelpPosition = NonNullable<(typeof interactionPages)[number]["helpOrder"]>[number]["help"][number];
    const coverage = interactionPages.flatMap(({ page, helpOrder }) => (helpOrder ?? []).map(({ width, visibleControls, candidates }) => ({ page, width, visibleControls, candidates })));
    const groups = new Map<string, { width: number; label: string; href: string | null; positions: Map<string, Omit<HelpPosition, "label" | "href"> & { pages: string[] }> }>();
    for (const { page, helpOrder } of interactionPages) {
      for (const { width, help } of helpOrder ?? []) {
        for (const { label, href, ...position } of help) {
          const key = JSON.stringify([width, label.toLowerCase(), href]);
          const group = groups.get(key) ?? { width, label, href, positions: new Map() };
          const variant = JSON.stringify(position);
          const entry = group.positions.get(variant) ?? { ...position, pages: [] };
          if (!entry.pages.includes(page)) entry.pages.push(page);
          group.positions.set(variant, entry);
          groups.set(key, group);
        }
      }
    }
    const repeated = [...groups.values()].flatMap(({ positions, ...control }) => {
      const placements = [...positions.values()];
      return new Set(placements.flatMap(({ pages }) => pages)).size > 1 ? [{ ...control, placements }] : [];
    }).sort((a, b) => b.placements.length - a.placements.length);
    if (coverage.length) sources.push({ ref: "repeatedHelpPlacement", data: { coverage, repeated: compact(repeated, 26) } });
    const placements = interactionPages.flatMap(({ page, openedUrl, helpOrder, nestedNavigation, trials }) => [
      ...(helpOrder ?? []).map(({ width, helpLinks }) => ({ page, width, menu: null, links: helpLinks ?? [] })),
      ...trials.flatMap((trial) => "error" in trial || !trial.openedNavigationHelp?.length ? [] :
        [{ page, width: trial.width, menu: trial.action.label, links: trial.openedNavigationHelp }]),
      ...(nestedNavigation ?? []).map(({ width, label, links }) => ({ page, width, menu: label, links: links.flatMap(({ href, text }) =>
        href && /[?&](?:help|support|manual|handleiding|docs?)=/i.test(href) && URL.canParse(href, openedUrl)
          ? [{ href: new URL(href, openedUrl).href, label: text, region: "navigation", group: label }] : []) })),
    ]).filter(({ links }) => links.length > 1);
    const paired = placements.flatMap((first, index) => placements.slice(index + 1).flatMap((second) => {
      if (first.page === second.page || first.width !== second.width || first.menu === second.menu) return [];
      const common = new Set(first.links.filter(({ href }) => second.links.some((other) => other.href === href)).map(({ href }) => href));
      if (common.size < 2) return [];
      const select = ({ links, ...state }: typeof first) => ({ ...state, links: links.filter(({ href }) => common.has(href)) });
      return [{ first: select(first), second: select(second) }];
    }));
    if (paired.length) sources.push({ ref: "helpLinksInOpenedNavigation", data: sampleAcrossPlaces(paired, 18) });
  }
  if (procedure.id === "1.3.5") {
    const data = interactionPages.flatMap(({ page, searches }) => searches.flatMap(({ term, after, resultReplaced }) => after.fields ? [{
      page, term, result: after.result, url: after.url, resultReplaced, fields: after.fields,
    }] : []));
    if (data.length) sources.push({ ref: "inputPurposeInSearchStates", data: compact(data, 22) });
  }
  if (procedure.id === "2.4.6") {
    const addresses = (publicSurface?.structures ?? []).flatMap(({ page, content }) =>
      (content.addressHeadings ?? []).map((heading) => ({ page, ...heading })));
    const searchAddresses = interactionPages.flatMap(({ page, searches }) => searches.flatMap(({ term, after }) => after.articles.flatMap(({ title, text, destination }) =>
      title && addressHeading(title) ? [{ page, term, title, text: text.slice(0, 480), destination }] : [])));
    if (addresses.length || searchAddresses.length) sources.push({ ref: "addressHeadingContents", data: { initial: compact(addresses, 24), results: compact(searchAddresses, 22) } });
    const genericResults = interactionPages.flatMap(({ page, searches, resetSearches }) => [...searches, ...(resetSearches ?? [])]
      .flatMap(({ term, after }) => (after.genericCardHeadings ?? []).map((heading) => ({ page, term, ...heading }))));
    if (genericResults.length) sources.push({ ref: "genericSearchResultHeadings", data: sampleAcrossPlaces(genericResults, 20) });
    const readings = interactionPages.flatMap(({ page, searches, resetSearches, trials }) => {
      const compared = [...searches.map((reading) => ({ ...reading, afterReset: false })), ...(resetSearches ?? []).map((reading) => ({ ...reading, afterReset: true }))];
      const results = compared.flatMap(({ term, after, afterReset }) => {
        const byHeading = new Map<string, { destination: string; context: string }[]>();
        for (const { title, destination, text } of after.articles) {
          if (!title || !destination) continue;
          const entries = byHeading.get(title) ?? [];
          if (!entries.some((entry) => entry.destination === destination)) entries.push({ destination, context: text.slice(0, 360) });
          byHeading.set(title, entries);
        }
        return [...byHeading].flatMap(([heading, occurrences]) => occurrences.length > 1 ? [{ term, afterReset, result: after.result, heading, occurrences }] : []);
      });
      const panels = trials.flatMap((trial) => {
        if ("error" in trial || trial.action.type !== "tab") return [];
        const { after, action } = trial;
        const preceding = after.headingContext?.preceding;
        if (!after.panel?.shown || !preceding?.text) return [];
        const identical = after.headingContext?.inside.filter(({ text }) => text === preceding.text) ?? [];
        return identical.length ? [{
          trigger: action.label, panel: after.panel.id, outside: { text: preceding.text, level: preceding.level,
            pageContext: run.pages.find(({ label }) => label === page)?.facts.mainText.slice(0, 550) },
          inside: identical.map(({ text, level }) => ({ text, level })),
          sections: after.headingContext?.inside.filter(({ text }) => text !== preceding.text).map(({ text, level }) => ({ text, level })),
          panelContent: after.area.slice(0, 650),
        }] : [];
      });
      return results.length || panels.length ? [{ page, results, panels }] : [];
    });
    const results = readings.flatMap(({ page, results }) => results.length ? [{ page, results }] : []);
    const panels = readings.flatMap(({ page, panels }) => panels.length ? [{
      page, panels: [...new Map(panels.map((panel) => [JSON.stringify(panel), panel])).values()],
    }] : []);
    if (results.length) sources.push({ ref: "repeatedOpenStateHeadings", data: compact(results, 16) });
    if (panels.length) sources.push({ ref: "repeatedOpenPanelHeadings", data: compact(panels, 16) });
  }
  if (procedure.id === "2.4.4") {
    const metadata = interactionPages.flatMap(({ page, metadataLinks, trials }) => [
      ...(metadataLinks?.length ? [{ page, panel: null, readings: metadataLinks }] : []),
      ...trials.flatMap((trial) => "error" in trial || !trial.metadataLinks?.length ? []
        : [{ page, panel: trial.after.panel?.id ?? null, readings: trial.metadataLinks }]),
    ]);
    if (metadata.length) sources.push({ ref: "metadataLinkPurposeReadings", data: compact(metadata, 25) });
    const details = interactionPages.flatMap(({ page, trials, searches, resetSearches }) => {
      const panels = trials.flatMap((trial) => {
        if ("error" in trial || trial.action.type !== "tab" || !trial.after.panel?.shown) return [];
        const links = trial.after.rows.filter(({ tag, href, shown }) => tag === "a" && href && shown)
          .slice(0, 12).map(({ text, href, label, labelledby, describedby }) => ({ text, href, label, labelledby, describedby }));
        return links.length ? [{ tab: trial.action.label, panel: trial.after.panel.id, links, content: trial.after.area.slice(0, 480) }] : [];
      });
      const states = [...searches.map((reading) => ({ ...reading, afterReset: false })), ...(resetSearches ?? []).map((reading) => ({ ...reading, afterReset: true }))];
      const repeated = states.flatMap(({ term, after, afterReset }) => {
        const seen = new Map<string, typeof after.links>();
        for (const reading of after.links) {
          if (!reading.name || !reading.context) continue;
          const matches = seen.get(reading.name) ?? [];
          if (!matches.some((link) => link.href === reading.href)) matches.push(reading);
          seen.set(reading.name, matches);
        }
        return [...seen].flatMap(([name, links]) => links.length > 1 ? [{ term, name, afterReset, href: after.url, links }] : []);
      });
      return panels.length || repeated.length ? [{ page, panels, repeated }] : [];
    });
    if (details.length) sources.push({ ref: "openedLinkPurposeContexts", data: compact(details, 25) });
  }
  if (procedure.id === "2.1.4" && run.states?.singleKeys.reactions.length) {
    const preferences = /sneltoets|keyboard|shortcuts?|voorkeur|instelling|preferences|settings/i;
    const inspect = ({ visible, text, ariaLabel, ax, title, path, region }: RecordedElement) => {
      const name = [text, ariaLabel, ax?.name, title].filter(Boolean).join(" ").trim().slice(0, 170);
      return visible && preferences.test(name) ? [{ path, region, name }] : [];
    };
    const pages = run.pages.map(({ label, facts, narrow }) => {
      const controls = [...facts.controls, ...facts.links, ...(narrow?.controls ?? []), ...(narrow?.links ?? [])];
      return { page: label, inspected: controls.filter(({ visible }) => visible).length, candidates: controls.flatMap(inspect) };
    });
    const states = (run.siteStates?.states ?? []).flatMap(({ id, reached, url }) => {
      const evidence = run.stateEvidence?.[id];
      if (!reached || !evidence?.controls || !evidence.links) return [];
      const controls = [...evidence.controls, ...evidence.links];
      return [{ state: id, page: run.pages.find(({ item }) => item.url === url)?.label ?? null,
        inspected: controls.filter(({ visible }) => visible).length, candidates: controls.flatMap(inspect) }];
    });
    sources.push({ ref: "shortcutPreferences", data: compact({ pages, states }, 28) });
  }
  if (["1.3.1", "2.4.6", "3.3.2", "4.1.2"].includes(procedure.id)) {
    const forms = (extra?.browser ?? []).flatMap((entry) => "formLayout" in entry && entry.formLayout?.length ? [{ page: entry.page, forms: entry.formLayout }] : []);
    if (forms.length) sources.push({ ref: "measuredFormStructure", data: compact(forms, 14) });
    if (procedure.id === "4.1.2") {
      const loaded = (extra?.browser ?? []).flatMap((entry) => {
        if (!("fixedReadResponses" in entry) || !entry.fixedReadResponses?.length || !entry.formLayout?.length) return [];
        const groups = entry.formLayout.flatMap(({ id, preceding, controls }) => {
          const options = controls.filter(({ type, name, labels, labelledby }) => type === "radio" && !name && !labels.length && !labelledby);
          return options.length ? [{ form: id, heading: preceding?.text, options: options.map(({ nearby, nearbyMarkup, group }) => ({ text: nearby, markup: nearbyMarkup, legend: group?.legend })) }] : [];
        });
        return groups.length ? [{ page: entry.page, responses: entry.fixedReadResponses, groups }] : [];
      });
      if (loaded.length) sources.push({ ref: "loadedFormControlNames", data: compact(loaded, 20) });
    }
    if (procedure.id === "1.3.1") {
      const unnamedGroups = forms.flatMap(({ page, forms }) => forms.flatMap(({ id: form, controls }) => {
        const groups = new Map<number, typeof controls>();
        for (const control of controls) {
          const group = control.group;
          if (!group || group.legend || group.label || group.labelledby) continue;
          const members = groups.get(group.index) ?? [];
          members.push(control);
          groups.set(group.index, members);
        }
        return [...groups.values()].flatMap((members) => {
          const options = members.filter(({ type }) => type === "checkbox" || type === "radio");
          if (options.length < 2) return [];
          return [{ page, form, group: members[0]!.group,
            members: members.map(({ id, type, labels }) => ({ id, type, labels })), visualGroupText: options[0]!.nearby,
            visualGroupMarkup: options[0]!.nearbyMarkup }];
        });
      }));
      if (unnamedGroups.length) sources.push({ ref: "unnamedControlGroups", data: sampleAcrossPlaces(unnamedGroups, 24) });
      const units = forms.flatMap(({ page, forms }) => forms.flatMap(({ id: form, controls }) => controls.flatMap(({ id, type, labels, nearby, nearbyMarkup, describedby, labelledby, name }) =>
        /\b(?:milliseconds?|milliseconden?|kilograms?|kilogrammen?|seconds?|seconden?|minutes?|minuten?|centimeters?|euro)\b/i.test(nearby)
          ? [{ page, form, id, type, labels, nearby, nearbyMarkup, describedby, labelledby, name }] : [])));
      if (units.length) sources.push({ ref: "measuredFormUnitRelationships", data: compact(units, 24) });
    }
  }
  if (procedure.id === "1.4.11") {
    if (extra?.diagrams?.length) sources.push({ ref: "diagramThemeContrast", data: extra.diagrams });
    const labels = new Map(run.pages.map(({ label, item }) => [item.slug, label]));
    const icons = new Map<string, { firstPage: string; pages: string[]; scheme: string; width: number; graphic: unknown }>();
    const identity = ({ inControl, where }: GraphicContrast) => JSON.stringify([inControl, where]);
    const lowContrast = new Set((run.contrast ?? []).flatMap(({ graphics }) => (graphics ?? []).flatMap((graphic) =>
      graphic.controlHasText === false && graphic.inControl && graphic.outcome === "kandidaat" ? [identity(graphic)] : [])));
    for (const { slug, scheme, graphics, width = RENDERING.viewport.width } of run.contrast ?? []) {
      const page = labels.get(slug);
      if (!page) continue;
      for (const graphic of graphics ?? []) {
        if (graphic.controlHasText !== false || !lowContrast.has(identity(graphic)) || graphic.ratio === null) continue;
        const key = JSON.stringify([scheme, width, identity(graphic), graphic.foreground, graphic.background, graphic.ratio]);
        const group = icons.get(key);
        if (group && !group.pages.includes(page)) group.pages.push(page);
        else if (!group) icons.set(key, { firstPage: page, pages: [page], scheme, width, graphic });
      }
    }
    if (icons.size) {
      const dedicated = [...icons.values()].sort((a, b) => b.pages.length - a.pages.length).slice(0, 24);
      sources.push({ ref: "iconOnlyControlContrast", data: compact(dedicated, 24) });
      const rowKey = (scheme: unknown, where: unknown, foreground: unknown, background: unknown) => JSON.stringify([scheme, where, foreground, background]);
      const displayed = new Set(dedicated.filter(({ width }) => width === RENDERING.viewport.width).map(({ scheme, graphic }) => {
        const { where, foreground, background } = entriesOf(graphic);
        return rowKey(scheme, where, foreground, background);
      }));
      const general = sources.find(({ ref }) => ref === "uiContrast");
      const data = entriesOf(general?.data);
      const graphics = entriesOf(data.graphics);
      if (general && Array.isArray(graphics.candidates)) general.data = { ...data, graphics: { ...graphics,
        candidates: graphics.candidates.filter((entry) => {
          const { scheme, where, foreground, background, controlHasText } = entriesOf(entry);
          return controlHasText !== false || !displayed.has(rowKey(scheme, where, foreground, background));
        }) } };
    }
    const iconHover = browserProbes.flatMap((entry) => {
      const { page, iconHover } = entriesOf(entry);
      const { readings, width, scheme } = entriesOf(iconHover);
      return Array.isArray(readings) && readings.length ? [{ page, width, scheme, readings }] : [];
    });
    if (iconHover.length) sources.push({ ref: "iconOnlyControlHoverContrast", data: iconHover });
    const native = (extra?.browser ?? []).flatMap((entry) => "nativeControls" in entry && entry.nativeControls?.length
      ? [{ page: entry.page, controls: entry.nativeControls }] : []);
    if (native.length) sources.push({ ref: "nativeControlAppearance", data: compact(native, 22) });
    const forms = (extra?.browser ?? []).flatMap((entry) => "formContrast" in entry && entry.formContrast?.length ? [{ page: entry.page, rows: entry.formContrast }] : []);
    type BoundaryGroup = {
      firstPage: string; scheme: string; state: string; region?: string; appearance: string; edge: number[]; outside: number[]; inside: number[];
      borderRatio: number; fillRatio: number; locations: { page: string; fields: string[] }[];
    };
    const boundaryGroups = new Map<string, BoundaryGroup>();
    for (const { page, rows } of forms) for (const { scheme, state, examples } of rows) {
      for (const { tag, type, id, label, name, region, appearance, edge, outside, inside, borderRatio, fillRatio } of examples) {
        const key = JSON.stringify([scheme, state ?? "rest", region, appearance, edge, outside, inside]);
        const group: BoundaryGroup = boundaryGroups.get(key) ?? { firstPage: page, scheme, state: state ?? "rest", region, appearance, edge, outside, inside,
          borderRatio: Math.round(borderRatio * 100) / 100, fillRatio: Math.round(fillRatio * 100) / 100, locations: [] };
        let location = group.locations.find((row) => row.page === page);
        if (!location) {
          location = { page, fields: [] };
          group.locations.push(location);
        }
        location.fields.push([id ? `#${id}` : type ?? tag, label || name].filter(Boolean).join(" · "));
        boundaryGroups.set(key, group);
      }
    }
    if (boundaryGroups.size) sources.push({ ref: "measuredFormBoundaries", data: sampleAcrossPlaces([...boundaryGroups.values()].map((group) => ({
      ...group, pages: group.locations.map(({ page }) => page),
    })), 30) });
    const searchBoundaries = forms.flatMap(({ page, rows }) => rows.flatMap(({ scheme, state, examples }) => examples.flatMap((field) =>
      field.type === "search" && ["nav", "header", "aside"].includes(field.region ?? "") ? [{ page, scheme, state: state ?? "rest", field }] : [])));
    if (searchBoundaries.length) sources.push({ ref: "searchFieldBoundaries", data: sampleAcrossPlaces(searchBoundaries, 32) });
    const focused = new Map<string, { page: string; pages: string[]; readings: unknown }>();
    const indicators = new Map<string, { page: string; pages: string[]; readings: unknown }>();
    for (const { label, dir, facts, tabwalk, tabwalkDark, tabwalkNarrow } of run.pages) {
      const controlNames = new Map((facts?.controls ?? []).flatMap(({ path, ax, ariaLabel, text }) => {
        const name = ax?.name || ariaLabel || text;
        return name ? [[path.join(" >>> "), name] as const] : [];
      }));
      for (const [walk, scheme, width] of [[tabwalk, "light", RENDERING.viewport.width], [tabwalkDark, "dark", RENDERING.viewport.width], [tabwalkNarrow, "light", NARROW.width]] as const) {
        for (const stop of walk?.stops ?? []) {
          if (!stop.focusVisible || !stop.clipVerified || stop.coveredBy) continue;
          const border = stop.borderAtFocus;
          const { path, tag, text, outline, boxShadow, focusScreenshot, indicatorRatio, unfocusedBorder, indicatorColour, indicatorOver } = stop;
          const screenshot = focusScreenshot ? `${dir}/${focusScreenshot}` : null;
          if (stop.styleChanges === true && indicatorRatio != null && indicatorRatio < 3 && indicatorColour && indicatorOver) {
            const name = stop.ax?.name || stop.ariaLabel || controlNames.get(path.join(" >>> ")) || text;
            const key = JSON.stringify([scheme, width, tag, name || path, stop.region, outline, boxShadow, indicatorColour, indicatorOver]);
            const group = indicators.get(key);
            if (group) {
              if (!group.pages.includes(label)) group.pages.push(label);
            } else {
              indicators.set(key, { page: label, pages: [label], readings: { scheme, width, tag, name, path, outline, boxShadow, unfocusedOutline: stop.unfocusedOutline,
                unfocusedBoxShadow: stop.unfocusedBoxShadow, screenshot, indicatorColour, indicatorOver, indicatorRatio } });
            }
          }
          if (!border || !unfocusedBorder || border.css === unfocusedBorder) continue;
          const { outside, fill: [r, g, b, alpha], edge: [er, eg, eb, ea] } = border;
          const inside = blend([r, g, b], alpha, outside);
          const rim = blend([er, eg, eb], ea, inside);
          const borderRatio = contrastRatio(rim, outside);
          const fillRatio = contrastRatio(inside, outside);
          if (borderRatio >= 3 || fillRatio >= 3) continue;
          const key = JSON.stringify([scheme, width, tag, text, stop.region, border.css, inside, outside]);
          const group = focused.get(key);
          if (group) {
            if (!group.pages.includes(label)) group.pages.push(label);
            continue;
          }
          focused.set(key, { page: label, pages: [label], readings: { scheme, width, tag, text, path, outside, inside, rim, borderRatio, fillRatio, outline, boxShadow, screenshot, indicatorRatio, unfocusedBorder, focusedBorder: border.css, appearance: border.appearance } });
        }
      }
    }
    if (focused.size) sources.push({ ref: "keyboardFocusBorders", data: compact([...focused.values()], 30) });
    if (indicators.size) sources.push({ ref: "keyboardFocusIndicators", data: compact([...indicators.values()].sort((a, b) => b.pages.length - a.pages.length), 24) });
    const menuFocus = browserProbes.flatMap((entry) => {
      const { page, menuFocus } = entriesOf(entry);
      return Array.isArray(menuFocus) ? menuFocus.map((reading) => ({ page, ...entriesOf(reading) })) : [];
    });
    if (menuFocus.length) sources.push({ ref: "narrowNavigationFocusContrast", data: sampleAcrossPlaces(menuFocus, 30) });
  }
  if (procedure.id === "1.4.3") {
    const pictures = groupImageTextContrast(run);
    if (pictures.length) sources.push({ ref: "imageTextContrast", data: pictures });
    const addresses = new Map(run.pages.map(({ label, item }) => [item.url, label]));
    const contrasts = new Map<string, { page: string; readings: { scheme: string; width: number; ratio: number | null }[];
      text: string; where: string; foreground: string; required: number; outcome: string; range: unknown }>();
    for (const { url, width, scheme, measurements } of run.contrast ?? []) {
      const page = addresses.get(url);
      if (!page) continue;
      for (const { where, text, ratio, required, outcome, range, foreground } of measurements) {
        if (!range && !text.startsWith("(zichtbaar bij focus)")) continue;
        const key = JSON.stringify([page, where, text, foreground, required, outcome, range]);
        const entry = contrasts.get(key) ?? { page, text, where, foreground, required, outcome, range, readings: [] };
        entry.readings.push({ scheme, width: width ?? RENDERING.viewport.width, ratio });
        contrasts.set(key, entry);
      }
    }
    if (contrasts.size) sources.push({ ref: "paintedBackgroundAndFocusContrast", data: sampleAcrossPlaces([...contrasts.values()], 28) });
    const playerLabels = (extra?.browser ?? []).flatMap((entry) => "customPlayers" in entry ? (entry.customPlayers ?? []).flatMap((player) =>
      "narrowTextContrast" in player && player.narrowTextContrast?.length ? [{ page: entry.page, url: player.url, playback: player.control, readings: player.narrowTextContrast }] : []) : []);
    if (playerLabels.length) sources.push({ ref: "playbackTextContrast", data: playerLabels });
    const readings = (run.siteStates?.states ?? []).flatMap(({ id, url, kind, modelId, viewport, reached, files }) => {
      const state = reached ? run.stateEvidence?.[id] : undefined;
      if (!state) return [];
      const page = run.pages.find(({ item }) => item.url === url)?.label;
      if (!page) return [];
      const blocker = kind === "blocker" ? run.siteModel?.blockers.find(({ id }) => id === modelId)?.postcondition.selector : null;
      const target = state.openedPanel?.selector ?? blocker;
      const comparable = new Set((run.contrast ?? []).filter(({ url: address }) => address === url).flatMap(({ measurements }) =>
        measurements.map(({ where, text }) => JSON.stringify([where, text]))));
      const styles = [{ scheme: id.endsWith("-dark") ? "dark" : "light", found: state.contrast }, { scheme: "dark", found: state.contrastDark }];
      return styles.flatMap(({ scheme, found }) => {
        if (!found) return [];
        const inFront = found.measurements.filter((entry) => !(entry as { behindOverlay?: string }).behindOverlay);
        const current = inFront.filter(({ where, text }) => {
          const inside = target && (where === target || where.startsWith(`${target} >`));
          return inside || (!(kind === "blocker" && blocker) && !comparable.has(JSON.stringify([where, text])));
        });
        const rows = current.map(({ where, text, ratio, required, outcome, reason, foreground, background }) => ({ where, text, ratio, required, outcome, reason, foreground, background }));
        if (!rows.length) return [];
        return [{ page, state: id, width: viewport?.width, scheme, panel: target, hiddenBehindOverlay: found.measurements.length - inFront.length, currentRows: rows.length,
          failed: rows.filter(({ outcome }) => outcome === "failed").slice(0, 7), unmeasured: rows.filter(({ outcome }) => outcome === "cantTell").slice(0, 8),
          lowestPassing: rows.filter(({ outcome }) => outcome === "passed").sort((a, b) => (a.ratio ?? 0) - (b.ratio ?? 0)).slice(0, 5),
          image: scheme === "dark" ? files.screenshotDark ?? files.screenshot : files.screenshot }];
      });
    });
    if (readings.length) sources.push({ ref: "openedStateTextContrast", data: sampleAcrossPlaces(readings, 35) });
  }
  if (procedure.id === "1.3.2") {
    const orders = interactionPages.flatMap(({ page, searches, resetSearches }) => [...searches, ...(resetSearches ?? [])].flatMap(({ term, after }) =>
      after.order?.length ? [{ page, term, width: after.width, result: after.result, domOrder: after.order,
        orderByTop: [...after.order].sort((a, b) => a.top - b.top || a.left - b.left).map(({ kind }) => kind) }] : []));
    if (orders.length) sources.push({ ref: "searchInterfaceReadingOrder", data: compact(orders, 27) });
    const cards = interactionPages.flatMap(({ page, searches }) => searches.flatMap(({ term, before, after, initialCardOrder, initialCardCoverage, resultCardOrder, resultCardCoverage }) => [
      ...(initialCardOrder?.length ? [{ page, width: before.width, result: before.result, term: null, coverage: initialCardCoverage, cards: initialCardOrder }] : []),
      ...(resultCardOrder?.length ? [{ page, width: after.width, result: after.result, term, coverage: resultCardCoverage, cards: resultCardOrder }] : []),
    ]));
    if (cards.length) sources.push({ ref: "resultCardReadingOrder", data: compact(cards, 12) });
    const afterReset = interactionPages.flatMap(({ page, resetSearches }) => (resetSearches ?? []).flatMap(({ term, after, resultCardOrder, resultCardCoverage }) => resultCardOrder?.length
      ? [{ page, term, width: after.width, result: after.result, coverage: resultCardCoverage, cards: resultCardOrder }] : []));
    if (afterReset.length) sources.push({ ref: "resetSearchResultCardOrder", data: compact(afterReset, 12) });
    const tableOrder = (extra?.browser ?? []).flatMap((entry) => "tableOrder" in entry && entry.tableOrder?.length
      ? [{ page: entry.page, tables: entry.tableOrder }] : []);
    const tabTables = interactionPages.flatMap(({ page, trials }) => trials.flatMap((trial) => "openedTableOrder" in trial && trial.openedTableOrder?.length
      ? [{ page, panel: trial.after.panel?.id, action: trial.action.label, tables: trial.openedTableOrder }] : []));
    const outputs = (run.states?.formErrors ?? []).flatMap(({ page, form, attempts }) => attempts.flatMap(({ resultTableOrder, requestBlocked, urlAfterSubmit }) =>
      !requestBlocked && resultTableOrder ? [{ page, form, url: urlAfterSubmit, tables: resultTableOrder }] : []));
    if (tableOrder.length || tabTables.length || outputs.length) sources.push({ ref: "webTableReadingOrder", data: compact({ initial: tableOrder, tabs: tabTables, outputs }, 18) });
    const rows = (extra?.browser ?? []).flatMap((entry) => "search" in entry && entry.search && "readingOrder" in entry.search && entry.search.readingOrder
      ? [{ page: entry.page, order: entry.search.readingOrder }] : []);
    if (rows.length) sources.push({ ref: "openedSearchReadingOrder", data: compact(rows, 28) });
    const related = (extra?.browser ?? []).flatMap((entry) => "searchOrder" in entry && entry.searchOrder?.some((view) => view.hasExplicitOrder ?? view.rows.some(({ order }) => order !== "0"))
      ? [{ page: entry.page, views: entry.searchOrder.map(({ address, display, rows, visualOrder, viewport }, index) => {
        const shown = rows.filter(({ text, entries, tag, image }) => !!text || entries > 0 || tag === "form" || image);
        const reordered = shown.flatMap((later) => {
          const position = visualOrder.indexOf(later.sourceOrder);
          if (position < 0 || later.order === "0") return [];
          const earlier = shown.filter((row) => row.sourceOrder < later.sourceOrder && visualOrder.indexOf(row.sourceOrder) > position);
          return earlier.length ? [{ text: later.ariaLabel || later.heading || later.text, selector: later.id ? `#${later.id}` : later.classes, cssOrder: later.order,
            sourceOrder: later.sourceOrder, links: later.links.map(({ name }) => name), top: later.top,
            appearsBefore: earlier.map(({ sourceOrder, tag, text, classes, entries, top }) => ({ sourceOrder, tag, text: text.slice(0, 120), classes, entries, top })) }] : [];
        });
        const emptyLists = rows.filter(({ tag, entries, height }) => ["ul", "ol"].includes(tag) && height === 0 && entries === 0)
          .map(({ sourceOrder, order, id, classes }) => ({ sourceOrder, order, id, classes, items: 0, height: 0 }));
        return { address, state: index === 0 ? "begintoestand" : "geopende resultaatlink", display, viewport, visualOrder, reordered, emptyLists,
          rows: shown.map(({ sourceOrder, order, top, left, text, tag, role, ariaLabel, links, image }) =>
            ({ sourceOrder, order, top, left, text, tag, role, ariaLabel, links: links.slice(0, 6), image })) };
      }) }] : []);
    if (related.length) sources.push({ ref: "searchResultSequence", data: compact(related, 15) });
  }
  const browserKey = { "1.1.1": "search", "1.3.4": "rotation", "1.4.10": "responsiveness", "2.4.11": "search", "4.1.2": "search" }[procedure.id] as "search" | "rotation" | "responsiveness" | undefined;
  if (browserKey && extra?.browser.length) {
    const data = extra.browser.map((entry) => {
      const reading = "error" in entry ? { error: entry.error } : entry[browserKey];
      if (reading && "halfWidth" in reading) {
        const { halfWidth: _halfWidth, ...forReflow } = reading;
        return { page: entry.page, reading: forReflow };
      }
      return { page: entry.page, reading };
    });
    if (browserKey !== "search" || data.some(({ reading }) => reading && "closeFound" in reading && reading.closeFound)) {
      sources.push({ ref: { search: "searchCloseAction", rotation: "pageOrientation", responsiveness: "responsiveContent" }[browserKey], data: compact(data, 45) });
    }
    if (browserKey === "rotation") {
      const differences = data.flatMap(({ page, reading }) => reading && "sameWidth" in reading && (reading.sameWidth.hiddenInPortrait.length || reading.sameWidth.portraitMessages.length)
        ? [{ page, ...reading.sameWidth }] : []);
      if (differences.length) sources.push({ ref: "orientationContentChanges", data: compact(differences, 24) });
    }
  }
  if (procedure.id === "1.4.4") {
    const panes = interactionPages.flatMap(({ page, openedZoom }) => (openedZoom ?? []).map(({ label, panel, reading }) => ({ page, state: label, panel, reading })));
    const blockers = browserProbes.flatMap((entry) => {
      const { page, blockerResize } = entriesOf(entry);
      return Array.isArray(blockerResize) ? blockerResize.map((reading) => ({ page, ...entriesOf(reading) })) : [];
    });
    const players = (extra?.browser ?? []).flatMap((entry) => "customPlayers" in entry ? (entry.customPlayers ?? []).flatMap((player) =>
      "zoom" in player && player.zoom ? [{ page: entry.page, playerUrl: player.url, playbackControl: player.control, reading: player.zoom }] : []) : []);
    if (blockers.length || players.length) sources.push({ ref: "openDialogsAndPlayersAtTextZoom", data: [...blockers, ...players] });
    const transitions = (extra?.browser ?? []).flatMap((entry) => {
      if (!("formJourneys" in entry)) return [];
      return [...(entry.formJourneys ?? []).flatMap(({ form, steps }) => steps.flatMap(({ label, zoom }) => zoom ? [{ page: entry.page, state: label, panel: form, reading: zoom }] : [])),
        ...(entry.localSearch ?? []).flatMap(({ before, trials }) => trials.flatMap(({ search, zoom }) => zoom ? [{ page: entry.page, state: `Zoeken op ‘${search}’`, panel: before.area, reading: zoom }] : []))];
    });
    if (panes.length || transitions.length) sources.push({ ref: "openedContentResizeTrials", data: sampleAcrossPlaces([...transitions, ...panes], 26) });
    const states = (run.siteStates?.states ?? []).flatMap(({ id, url, reached, viewport, files }) => {
      const reading = reached ? run.stateEvidence?.[id]?.zoom200 : undefined;
      if (!reading) return [];
      const page = run.pages.find(({ item }) => item.url === url)?.label;
      const existing = new Set((reading.previouslyClipped ?? []).map((path) => path.join(" >>> ")));
      const examples = reading.clipped.filter(({ path }) => !existing.has(path.join(" >>> "))).map(({ path, text, textOverflow }) => ({ path, text, textOverflow }));
      return [{ page, state: id, scheme: reading.scheme, before: viewport, at200: reading.viewport,
        stateReachedBeforeZoom: reading.stateReachedBeforeZoom, stateReachedAtZoom: reading.stateReachedAtZoom,
        stateStillReachedAfterwards: reading.stateStillReachedAfterwards, controlsBefore: reading.visibleControlsBefore,
        controlsAt200: reading.visibleControls?.length, missingControls: reading.missingControls?.slice(0, 18),
        horizontalScroll: reading.horizontalScroll, clipped: reading.clipped.length, ...(reading.previouslyClipped ? { newClipping: examples.length } : {}),
        clippingExamples: examples.slice(0, 6), images: { before: files.screenshot, after: files.zoom200Screenshot } }];
    });
    if (states.length) sources.push({ ref: "openedStateTextZoom", data: sampleAcrossPlaces(states, 25) });
    const data = (extra?.browser ?? []).flatMap((entry) => "responsiveness" in entry && entry.responsiveness && "halfWidth" in entry.responsiveness
      && entry.responsiveness.halfWidth ? [{ page: entry.page, ...entry.responsiveness.halfWidth }] : []);
    if (data.length) sources.push({ ref: "navigationAtTextZoom", data });
  }
  if (["2.4.3", "2.4.7", "3.2.6"].includes(procedure.id)) {
    const readings = (extra?.browser ?? []).flatMap((entry) => {
      if (!("responsiveness" in entry) || !entry.responsiveness || !("tested" in entry.responsiveness)) return [];
      const { tested, narrowWidth } = entry.responsiveness;
      return tested.flatMap((trial) => {
        if (!("keyboard" in trial) || !trial.keyboard || !trial.keyboard.focusedToggle) return [];
        const { panel, reached, focusMeasurements, ...route } = trial.keyboard;
        return [{ page: entry.page, width: narrowWidth, panel: { id: panel.id, followsMain: panel.followsMain, followsFooter: panel.followsFooter, links: panel.links.length, toggleTabIndex: panel.toggleTabIndex },
          ...route, ...(procedure.id === "2.4.7" ? { links: reached, focusMeasurements } : procedure.id === "3.2.6"
            ? { links: reached.map(({ count, text, href }) => ({ count, text, href })) } : { reached: reached.length, firstLink: reached[0]?.text ?? null }) }];
      });
    });
    if (readings.length) sources.push({ ref: "openedNavigationKeyboardRoutes", data: sampleAcrossPlaces(readings, 35) });
  }
  if (procedure.id === "2.4.3") {
    const readings = interactionPages.flatMap(({ page, trials }) => trials.flatMap((trial) => {
      if ("error" in trial || !trial.tabPanelFocus || trial.activation !== "keyboard") return [];
      const { action, width, before, after, tabPanelFocus, tabs } = trial;
      const steps = tabs.map((stop) => stop && ({ tag: stop.tag, id: stop.id, text: stop.text, inside: stop.inside,
        href: stop.href, sameDocument: stop.document === after.document }));
      const focus = (control: typeof after.focus) => control && ({ id: control.id, tag: control.tag, role: control.role, text: control.label || control.text });
      return [{ page, width, action: action.label, focusBeforePreparation: focus(before.focus), focusAfterEnter: focus(after.focus), ...tabPanelFocus, steps }];
    }));
    if (readings.length) sources.push({ ref: "openedTabKeyboardRoutes", data: sampleAcrossPlaces(readings, 30) });
  }
  if (["3.2.4", "4.1.2"].includes(procedure.id)) {
    type ExpandedValue = { expanded: string | null };
    const groups = new Map<string, { page: string; pages: string[]; width: number; reading: { label: string; classes: string | null; control: { before: ExpandedValue; after: ExpandedValue } }; revealedLinksPerPage: Record<string, number> }>();
    for (const entry of extra?.browser ?? []) {
      if (!("responsiveness" in entry) || !entry.responsiveness || !("tested" in entry.responsiveness)) continue;
      for (const viewport of [entry.responsiveness, entry.responsiveness.halfWidth]) {
        for (const trial of viewport?.tested ?? []) {
          if (!("control" in trial) || !trial.control || !trial.recovered?.length || !viewport) continue;
          const reading = { label: trial.label, classes: trial.classes, control: trial.control };
          const key = JSON.stringify([viewport.narrowWidth, reading]);
          const group = groups.get(key) ?? { page: entry.page, pages: [], width: viewport.narrowWidth, reading, revealedLinksPerPage: {} };
          if (!group.pages.includes(entry.page)) group.pages.push(entry.page);
          group.revealedLinksPerPage[entry.page] = trial.recovered.length;
          groups.set(key, group);
        }
      }
    }
    if (groups.size) {
      const measured = [...groups.values()];
      sources.push({ ref: "openedNavigationControlSemantics", data: measured });
      if (procedure.id === "4.1.2") {
        const expanded = measured.flatMap(({ reading: { label, classes, control }, ...place }) =>
          control.before.expanded === control.after.expanded ? [{ ...place, label, classes, before: control.before.expanded, after: control.after.expanded }] : []);
        if (expanded.length) sources.push({ ref: "openedNavigationExpandedState", data: expanded });
      }
    }
  }
  if (procedure.id === "1.4.13" && extra?.browser.length) {
    const data = extra.browser.flatMap((entry) => "codeHover" in entry && Array.isArray(entry.codeHover) && entry.codeHover.length ? [{ page: entry.page, width: 320, trials: entry.codeHover }] : []);
    if (data.length) sources.push({ ref: "narrowCopyTooltips", data: compact(data, 25) });
    const inline = extra.browser.flatMap((entry) => "inlineHover" in entry && Array.isArray(entry.inlineHover) && entry.inlineHover.length ? [{ page: entry.page, width: 1280, trials: entry.inlineHover }] : []);
    if (inline.length) sources.push({ ref: "inlineHover", data: compact(inline, 20) });
    const focus = browserProbes.flatMap((entry) => {
      const { page, footerFocus, footerFocusWide, darkCopyFocus } = entriesOf(entry);
      return [...(Array.isArray(footerFocus) && footerFocus.length ? [{ page, width: 360, scheme: "light", surface: "voet", trials: footerFocus }] : []),
        ...(Array.isArray(footerFocusWide) && footerFocusWide.length ? [{ page, width: 1280, scheme: "light", surface: "voet", trials: footerFocusWide }] : []),
        ...(Array.isArray(darkCopyFocus) && darkCopyFocus.length ? [{ page, width: 360, scheme: "dark", surface: "code", trials: darkCopyFocus }] : [])];
    });
    if (focus.length) sources.push({ ref: "tooltipKeyboardFocus", data: sampleAcrossPlaces(focus, 18) });
    const hoveredFooter = browserProbes.flatMap((entry) => {
      const { page, footerHover } = entriesOf(entry);
      return Array.isArray(footerHover) && footerHover.length ? [{ page, width: 360, scheme: "light", trials: footerHover }] : [];
    });
    if (hoveredFooter.length) sources.push({ ref: "footerTooltipHover", data: sampleAcrossPlaces(hoveredFooter, 18) });
    const searchFooter = extra.browser.flatMap((entry) => "searchNarrow" in entry && entry.searchNarrow && "footerWhileOpen" in entry.searchNarrow && entry.searchNarrow.footerWhileOpen?.length
      ? [{ page: entry.page, width: entry.searchNarrow.viewport?.width, field: entry.searchNarrow.fieldRegion, trials: entry.searchNarrow.footerWhileOpen }] : []);
    if (searchFooter.length) sources.push({ ref: "tooltipsWhileSearchOpen", data: sampleAcrossPlaces(searchFooter, 18) });
  }
  if (["2.5.1", "2.5.4", "2.5.7"].includes(procedure.id) && extra?.browser.length) {
    const data = extra.browser.map((entry) => {
      if ("error" in entry) return { page: entry.page, error: entry.error };
      const search = entry.search;
      return { page: entry.page, defaultPage: entry.features, ...(search && "features" in search ? { searchResults: search.features } : {}) };
    });
    sources.push({ ref: "gestureInterface", data: procedure.id === "2.5.4" ? {
      searchedAttributes: ["ondevicemotion", "ondeviceorientation", "ondeviceorientationabsolute"],
      noteNl: "Een lege motionHandlers-lijst betekent dat de zoekopdracht in deze toestand is uitgevoerd en geen van de genoemde attributen aantrof.",
      pages: data.map(({ page, ...reading }) => {
        if ("error" in reading) return { page, error: reading.error };
        const search = reading.searchResults;
        const start = reading.defaultPage;
        return { page, defaultPage: start && "motionHandlers" in start ? start.motionHandlers : null,
          searchResults: search && "motionHandlers" in search ? search.motionHandlers : null };
      }),
    } : compact(data, 25) });
  }
  if (["3.2.4", "2.5.3"].includes(procedure.id) && extra?.browser.length) {
    const data = extra.browser.map((entry) => ({ page: entry.page, reading: "copy" in entry ? entry.copy : { error: entry.error } }));
    if (procedure.id === "3.2.4" || data.some(({ reading }) => reading && "visible" in reading && reading.visible > 0)) {
      sources.push({ ref: "copyControlNames", data: compact(data, 25) });
    }
  }
  if (procedure.id === "2.5.3") {
    const groups = new Map<string, { page: string; pages: string[]; control: unknown; graphic: unknown; picture: { path: string; sha256: string } }>();
    for (const { label, facts, dir, pictures } of run.pages) {
      const controls = [...facts.controls, ...facts.links].filter(({ visible, ax }) => visible && ax?.name)
        .map((control) => ({ control, selector: control.path.join(" >>> ") })).sort((a, b) => b.selector.length - a.selector.length);
      for (const picture of pictures?.pictures ?? []) {
        if (!picture.crop || !picture.sha256 || !("words" in picture.ocr)) continue;
        const enclosing = controls.find(({ selector }) => picture.where.startsWith(`${selector} >`));
        if (!enclosing) continue;
        const { text, ax, tag, path } = enclosing.control;
        const key = JSON.stringify([picture.sha256, text, ax?.name, ax?.role]);
        const group = groups.get(key);
        if (group) {
          if (!group.pages.includes(label)) group.pages.push(label);
          continue;
        }
        groups.set(key, { page: label, pages: [label], control: { tag, text, name: ax?.name, role: ax?.role, path },
          graphic: { tag: picture.tag, where: picture.where, alternative: picture.alt, textInMarkup: picture.ownText,
            width: picture.box.width, height: picture.box.height, recognised: picture.ocr.text, words: picture.ocr.words },
          picture: { path: join(dir, picture.crop), sha256: picture.sha256 } });
      }
    }
    if (groups.size) sources.push({ ref: "linkedGraphicLabels", data: sampleAcrossPlaces([...groups.values()], 32) });
  }
  if (procedure.id === "3.2.4") {
    const graphics = (extra?.browser ?? []).flatMap((entry) => {
      if (!("repeatedGraphics" in entry) || !entry.repeatedGraphics) return [];
      const { facts } = run.pages.find(({ label }) => label === entry.page) ?? {};
      const names = new Map([...(facts?.controls ?? []), ...(facts?.links ?? []), ...(facts?.images ?? [])].map(({ path, ax }) => [JSON.stringify(path), ax?.name ?? null]));
      return [{ page: entry.page, width: entry.repeatedGraphics.width, areas: entry.repeatedGraphics.areas.map(({ examples, generated, ...area }) => ({
        ...area, examples: examples.map((row) => ({ ...row, browserName: names.get(JSON.stringify(row.control?.path ?? row.path)) ?? null })),
        generated: generated.map((row) => ({ ...row, browserName: names.get(JSON.stringify(row.path)) ?? null })),
      })) }];
    });
    if (graphics.length) sources.push({ ref: "recurringNavigationGraphics", data: compact(graphics, 24) });
    const groups = new Map<string, { pages: string[]; term: string; entries: number; accessibility: string }>();
    for (const { page, ...entry } of extra?.browser ?? []) {
      if (!("search" in entry) || !entry.search || !("resultsAccessibility" in entry.search) || !entry.search.resultsAccessibility) continue;
      const { term, before, resultsAccessibility } = entry.search;
      const key = JSON.stringify([term, before.entries, resultsAccessibility]);
      const existing = groups.get(key);
      if (existing) existing.pages.push(page);
      else groups.set(key, { pages: [page], term, entries: before.entries, accessibility: resultsAccessibility });
    }
    if (groups.size) sources.push({ ref: "searchResultControlNames", data: [...groups.values()] });
  }
  if (procedure.id === "1.3.1") {
    const groups = new Map<string, { pages: string[]; term: string; results: unknown[]; accessibility: string }>();
    for (const { page, ...entry } of extra?.browser ?? []) {
      if (!("search" in entry) || !entry.search || !("readingOrder" in entry.search) || !entry.search.readingOrder) continue;
      const { term, readingOrder, resultsAccessibility } = entry.search;
      const results = readingOrder.resultRows;
      if (!results || results.length < 2) continue;
      const key = JSON.stringify([term, resultsAccessibility, results.map(({ top: _top, left: _left, ...row }) => row)]);
      const existing = groups.get(key);
      if (existing) existing.pages.push(page);
      else groups.set(key, { pages: [page], term, results, accessibility: resultsAccessibility });
    }
    if (groups.size) sources.push({ ref: "openedSearchResultStructure", data: [...groups.values()].slice(0, 10) });
  }
  if (procedure.id === "1.3.4") {
    const data = interactionPages.flatMap(({ page, narrowFilterNames }) => (narrowFilterNames ?? []).flatMap(({ viewport, label, panel, screenshot, accessibility }) =>
      screenshot && viewport && viewport.height > viewport.width ? [{ page, viewport, label, panel, screenshot, accessibility }] : []));
    if (data.length) sources.push({ ref: "portraitFilterStates", data });
  }
  if (procedure.id === "1.4.10") {
    const tableScroll = interactionPages.flatMap(({ page, rootTableReflow }) => rootTableReflow ? [{ page, ...rootTableReflow }] : []);
    if (tableScroll.length) sources.push({ ref: "tableScrollMovesPageText", data: compact(tableScroll, 12) });
    const searchReflow = interactionPages.flatMap(({ page, searches }) => searches.flatMap(({ term, outputReflow }) => outputReflow
      ? [{ page, term, ...outputReflow }] : []));
    if (searchReflow.length) sources.push({ ref: "searchResultReflow", data: compact(searchReflow, 24) });
    const comparisons = interactionPages.flatMap(({ page, reflowText }) => reflowText && (reflowText.inward.length || reflowText.summaries.length) ? [{ page, ...reflowText }] : []);
    if (comparisons.length) sources.push({ ref: "narrowAndWideText", data: compact(comparisons, 28) });
    const cards = comparisons.flatMap(({ page, narrowWidth, wideWidth, summaries }) => summaries.flatMap(({ cardAt320, path, text, narrow, wide, detailReading }) => cardAt320
      ? [{ page, narrowWidth, wideWidth, path, text, narrow, wide, card: cardAt320, detailReading }] : []));
    if (cards.length) sources.push({ ref: "clippedReflowResultCards", data: compact(cards, 22) });
    const headingEdges = interactionPages.flatMap(({ page, reflowText }) => reflowText?.right?.length
      ? [{ page, width: reflowText.narrowWidth, basisWidth: reflowText.wideWidth, headings: reflowText.right }] : []);
    if (headingEdges.length) sources.push({ ref: "headingReflowEdges", data: compact(headingEdges, 22) });
    const searchAvailability = interactionPages.flatMap(({ page, searchEntryPoints, trials, shiftedTargets }) => {
      if (!searchEntryPoints || searchEntryPoints.narrow.some(({ shown }) => shown)) return [];
      const afterOpen = trials.flatMap((trial) => "error" in trial || trial.width !== 320 || !trial.after.panel?.shown ? [] : [{
        toggle: trial.action.label, panel: trial.after.panel.id,
        fields: trial.after.rows.filter(({ inputType, role, shown }) => (inputType === "search" || role === "searchbox") && shown),
      }]);
      const afterScroll = (shiftedTargets ?? []).flatMap(({ id, width, activation, start, end, searchAfter }) =>
        searchAfter ? [{ id, width, activation, start, end, fields: searchAfter }] : []);
      return [{ page, wideWidth: 1280, narrowWidth: 320, ...searchEntryPoints, afterOpen, afterScroll }];
    });
    if (searchAvailability.length) sources.push({ ref: "responsiveSearchAvailability", data: compact(searchAvailability, 25) });
    const data = interactionPages.flatMap(({ page, narrow, filterNames, narrowFilterNames }) => {
      const left = narrow.offscreen.filter(({ textLeft, left, scrollers }) => (textLeft ?? left) < -2 && !scrollers?.length && narrow.scrollWidth <= narrow.width + 2);
      const fieldReading = ({ label, panel, width, path, placeholder, labels, explicitName, accessibility, fit, screenshot, initialDisclosure, openedFromHidden, expandedChoices }: NonNullable<typeof filterNames>[number]) =>
        ({ label, panel, width, path, placeholder, labels, explicitName, accessibility, fit, screenshot,
          stateBeforeExpandingChoices: { openedFromHidden, initialDisclosure, visibleChoices: expandedChoices?.countBefore ?? null, afterExpanding: expandedChoices?.countAfter ?? null } });
      const fields = (narrowFilterNames ?? []).flatMap((narrow) => {
        const wide = filterNames?.find((other) => other.scheme === narrow.scheme && other.panel === narrow.panel && other.path === narrow.path && other.placeholder === narrow.placeholder);
        return wide?.fit && narrow.fit && wide.fit.needed <= wide.fit.available && narrow.fit.available + 2 < narrow.fit.needed
          ? [{ wide: fieldReading(wide), narrow: fieldReading(narrow) }] : [];
      });
      return left.length || fields.length ? [{ page, width: narrow.width, scrollWidth: narrow.scrollWidth, left, fields }] : [];
    });
    if (data.length) sources.push({ ref: "reflowTextAndLabels", data: compact(data, 20) });
  }
  if (procedure.id === "1.3.1") {
    const rowLabels = (extra?.browser ?? []).flatMap((entry) => "tableOrder" in entry ? (entry.tableOrder ?? []).flatMap(({ id, classes, heading, rows, role, twoColumnLabels }) =>
      twoColumnLabels ? [{ page: entry.page, id, classes, heading, rows, role, ...twoColumnLabels }] : []) : []);
    if (rowLabels.length) sources.push({ ref: "twoColumnTableLabels", data: sampleAcrossPlaces(rowLabels, 22) });
    const continuedRows = rowLabels.flatMap(({ page, id, heading, rows, role, columns, continuations }) =>
      continuations.length ? [{ page, id, heading, rows, role, columns, continuedRows: continuations }] : []);
    if (continuedRows.length) sources.push({ ref: "tableRowsWithBlankLabels", data: sampleAcrossPlaces(continuedRows, 22) });
    const activeNavigation = browserProbes.flatMap((entry) => {
      const { page, expandedNarrow, expandedAt320 } = entriesOf(entry);
      if (!Array.isArray(expandedNarrow)) return [];
      return [...expandedNarrow, ...(Array.isArray(expandedAt320) ? expandedAt320 : [])].flatMap((reading) => {
        const { reached, changedUrl, label, width, navigation } = entriesOf(reading);
        if (!reached || changedUrl || !Array.isArray(navigation)) return [];
        return navigation.flatMap((item) => {
          const { region, order } = entriesOf(item);
          if (!Array.isArray(order)) return [];
          return order.flatMap((link) => {
            const { currentAddress, ariaCurrent, fontWeight, id, href, text } = entriesOf(link);
            return currentAddress && Number(fontWeight) >= 600 && (!ariaCurrent || ariaCurrent === "false")
              ? [{ page, width, menu: label, region, text, id, href, fontWeight, ariaCurrent }] : [];
          });
        });
      });
    });
    if (activeNavigation.length) sources.push({ ref: "currentLinksInOpenedNavigation", data: sampleAcrossPlaces(activeNavigation, 24) });
    const groups = new Map<string, { page: string; pages: string[]; term: string; title: string | undefined; text: string; tag: string; listElements: number; numbers: number[]; dashedItems: number }>();
    for (const { page, searches } of interactionPages) {
      for (const { term, after } of searches) {
        for (const { title, descriptions } of after.articles) {
          for (const { tag, text, lists } of descriptions ?? []) {
            if (lists) continue;
            const numbers = [...text.matchAll(/(?:^|\s)(\d{1,2})[.)]\s+(?=\p{L})/gu)].map((match) => Number(match[1]));
            const dashedItems = [...text.matchAll(/(?:^|\s)[‐–-]\s+(?=\p{L})/gu)].length;
            if (dashedItems < 2 && !numbers.some((number, index) => numbers[index + 1] === number + 1)) continue;
            const key = JSON.stringify([term, title, tag, text]);
            const group = groups.get(key);
            if (group) {
              if (!group.pages.includes(page)) group.pages.push(page);
              continue;
            }
            groups.set(key, { page, pages: [page], term, title, tag, text, listElements: lists, numbers, dashedItems });
          }
        }
      }
    }
    if (groups.size) sources.push({ ref: "textListsInSearchResults", data: compact([...groups.values()], 20) });
  }
  if (["1.1.1", "4.1.2"].includes(procedure.id)) {
    const scrollRoles = interactionPages.flatMap(({ page, shiftedTargets }) => (shiftedTargets ?? []).flatMap(({ beforeControls, afterControls, width, start, end, activation }) =>
      beforeControls?.length || afterControls?.length ? [{ page, width, start, end, activation, beforeControls, afterControls }] : []));
    if (scrollRoles.length) sources.push({ ref: "scrollNavigationControlRoles", data: sampleAcrossPlaces(scrollRoles, 24) });
    const narrowSearch = (extra?.browser ?? []).flatMap((entry) => {
      if (!("searchNarrow" in entry) || !entry.searchNarrow?.closeFound || !("before" in entry.searchNarrow)) return [];
      const { viewport, before, snapshot, hiddenAfterClick, clearedAfterClick, sameAddress, fieldAccessibility, fieldRegion } = entry.searchNarrow;
      return [{ page: entry.page, viewport, before, snapshot, hiddenAfterClick, clearedAfterClick, sameAddress, fieldAccessibility, fieldRegion,
        openedFrom: "openedFrom" in entry.searchNarrow ? entry.searchNarrow.openedFrom : null }];
    });
    if (narrowSearch.length) sources.push({ ref: "narrowSearchCloseAction", data: sampleAcrossPlaces(narrowSearch, 24) });
  }
  if (procedure.id === "4.1.2") {
    const searchDescriptions = (extra?.browser ?? []).flatMap((entry) => "search" in entry ? [entry.search, entry.searchNarrow].flatMap((search) => {
      if (!search || !("describedResults" in search) || !search.describedResults?.length) return [];
      return [{ page: entry.page, width: search.viewport?.width, term: search.term, fieldAccessibility: search.fieldAccessibility,
        descriptionInAccessibilityTree: search.fieldDescription, panels: search.describedResults }];
    }) : []);
    if (searchDescriptions.length) sources.push({ ref: "describedSearchResultPanels", data: compact(searchDescriptions, 26) });
    const choices = (run.siteStates?.states ?? []).flatMap(({ id, url, reached, viewport }) => {
      const state = reached ? run.stateEvidence?.[id] : undefined;
      const page = run.pages.find(({ item }) => item.url === url)?.label;
      if (!page || !state?.openedPanel || !state.controls?.length) return [];
      const toggles = state.openedPanel.buttons.map(entriesOf).flatMap(({ html, text }) => {
        if (typeof html !== "string" || typeof text !== "string" || !text.trim()) return [];
        const pressed = /\baria-pressed=["'](true|false)["']/i.exec(html)?.[1];
        return pressed ? [{ name: text.trim(), pressed: pressed === "true", markup: html.slice(0, 360) }] : [];
      });
      const selected = toggles.filter(({ pressed }) => pressed);
      if (selected.length !== 1) return [];
      return state.controls.flatMap(({ path, visible, ax }) => {
        const stated = /\(([^()]+)\)\s*$/.exec(ax?.name ?? "")?.[1]?.trim().toLowerCase();
        if (!visible || !stated || !toggles.some(({ name, pressed }) => !pressed && name.toLowerCase() === stated)) return [];
        return [{ page, state: id, width: viewport?.width, path, browserName: ax?.name, role: ax?.role, expanded: ax?.properties.expanded,
          selected: selected[0], options: toggles }];
      });
    });
    if (choices.length) sources.push({ ref: "selectedChoiceToggleName", data: compact(choices, 18) });
    const pointerActions = (extra?.browser ?? []).flatMap((entry) => "pointerLinks" in entry ? (entry.pointerLinks ?? []).filter(({ accessibility, pointer, focusReached }) =>
      !!accessibility && !!pointer && !focusReached && !/\b(?:link|button)\s+"/.test(accessibility)).map((reading) => ({ page: entry.page, reading })) : []);
    if (pointerActions.length) sources.push({ ref: "pointerActionSemantics", data: compact(pointerActions, 16) });
    const invalidRoles = new Map<string, { page: string; pages: string[]; element: unknown }>();
    for (const { label, facts } of run.pages) {
      for (const element of [...facts.images, ...facts.landmarks, ...facts.headings, ...facts.links, ...facts.controls, ...(facts.clickables ?? [])]) {
        if (!element.visible || !element.roleAttr?.trim()) continue;
        const tokens = element.roleAttr.trim().toLowerCase().split(/\s+/);
        if (tokens.some((role) => !Object.hasOwn(Object.prototype, role) && Role.isName(role) && !Role.of(role).isAbstract())) continue;
        const { tag, path, text, region, roleAttr, ax, alt, src } = element;
        const key = JSON.stringify([tag, region, roleAttr, alt, text, path.at(-1)?.replace(/:nth-of-type\(\d+\)/g, "")]);
        const group = invalidRoles.get(key);
        if (group) {
          if (!group.pages.includes(label)) group.pages.push(label);
          continue;
        }
        invalidRoles.set(key, { page: label, pages: [label], element: { tag, path, text, region, declaredRole: roleAttr, name: ax?.name, browserRole: ax?.role, alt, src } });
      }
    }
    if (invalidRoles.size) sources.push({ ref: "invalidDeclaredRoles", data: compact([...invalidRoles.values()], 30) });
    const anchors = (extra?.browser ?? []).flatMap((entry) => "actionAnchors" in entry ? (entry.actionAnchors ?? []).map((action) => ({ page: entry.page, ...action })) : []);
    if (anchors.length) sources.push({ ref: "actionAnchorRoles", data: compact(anchors, 30) });
    const disabled = anchors.filter(({ disabledStyle, visualGroup, siblings }) => disabledStyle && visualGroup && siblings.length);
    if (disabled.length) sources.push({ ref: "disabledNavigationRoles", data: compact(disabled, 30) });
    const disclosures = new Map<string, { page: string; pages: string[]; evidence: unknown }>();
    const series = new Map<string, { page: string; scope: string; controls: Map<string, {
      name: string; selector: string; panel: string | null; browser: string; closed?: { closedAfterSecondEnter: boolean; openSnapshot: string; closedSnapshot: string; expandedWhenClosed: string | null };
    }> }>();
    const statefulControls = [];
    const tabControls = [];
    for (const { page, trials, initialPanels, initialTabControls } of interactionPages) {
      if (initialTabControls?.some(({ role, focusReached }) => role !== "tab" || focusReached === false)) {
        const activations = trials.flatMap((trial) => {
          if ("error" in trial || trial.action.type !== "tab") return [];
          const { action, width, activation, before, after, role } = trial;
          return [{ path: action.path, width, activation, browser: role, before: before.trigger?.selected, after: after.trigger?.selected, panel: after.panel?.id, panelShown: after.panel?.shown }];
        });
        tabControls.push({ page, controls: initialTabControls, activations });
      }
      for (const { panel, trigger, panelAccessibility } of initialPanels ?? []) {
        if (panel?.shown && panel.role === "tabpanel" && !panel.labelledby && !panel.label && panelAccessibility) {
          statefulControls.push({ page, state: "begintoestand", trigger, panel, panelAccessibility });
        }
      }
      for (const trial of trials) {
        if ("error" in trial) continue;
        const { action, before, after, activation, role, panelAccessibility, filtered, disclosure } = trial;
        if (action.type === "tab" && after.panel?.shown && after.panel.role === "tabpanel" && !after.panel.labelledby && !after.panel.label && panelAccessibility) {
          statefulControls.push({ page, action, role, panel: after.panel, panelAccessibility, selectedBefore: before.trigger?.selected, selectedAfter: after.trigger?.selected });
        }
        if (action.type !== "toggle") continue;
        if (before.trigger && after.trigger && before.visibleChoices !== after.visibleChoices && !before.trigger.expanded && !after.trigger.expanded) {
          statefulControls.push({ page, action, role, before: before.visibleChoices, after: after.visibleChoices, expanded: after.trigger.expanded });
        }
        if (filtered && filtered.before.visible.length > filtered.after.visible.length && /- (?:checkbox|radio)\b/.test(filtered.after.accessibility)) statefulControls.push({ page, action, filtered });
        if (!before.panel || before.panel.shown || !after.panel?.shown || before.trigger?.tag !== "button" || !after.trigger ||
          before.trigger.expanded !== null || after.trigger.expanded !== null) continue;
        const family = JSON.stringify([page, action.scope, action.path.replace(/:nth-of-type\(\d+\)/g, ""), after.panel.id?.replace(/\d+/g, "#")]);
        const repeated = series.get(family) ?? { page, scope: action.scope, controls: new Map() };
        const previous = repeated.controls.get(action.path);
        if (!previous?.closed || disclosure) repeated.controls.set(action.path, { name: action.label, selector: action.path, panel: after.panel.id, browser: role, closed: disclosure });
        series.set(family, repeated);
        const key = JSON.stringify([action.label, action.path, after.panel.id, role]);
        const group = disclosures.get(key);
        if (group) {
          if (!group.pages.includes(page)) group.pages.push(page);
          continue;
        }
        disclosures.set(key, { page, pages: [page], evidence: { action, activation, role, panel: after.panel.id, before: before.trigger, after: after.trigger, initiallyVisible: before.panel.shown, visibleAfterActivation: after.panel.shown, disclosure } });
      }
    }
    if (disclosures.size) sources.push({ ref: "disclosureStates", data: compact([...disclosures.values()], 24) });
    const repeated = [...series.values()].filter(({ controls }) => controls.size > 1).map(({ page, scope, controls }) => ({
      page, scope, controls: [...controls.values()], initiallyShown: false, shownAfterActivation: true, expandedBefore: null, expandedAfter: null,
    }));
    if (repeated.length) sources.push({ ref: "repeatedDisclosureStates", data: compact(repeated, 16) });
    if (statefulControls.length) sources.push({ ref: "statefulControlSemantics", data: compact(statefulControls, 26) });
    if (tabControls.length) sources.push({ ref: "tabControlRolesAndFocus", data: compact(tabControls, 26) });
  }
  if (procedure.id === "1.3.1") {
    const groups = new Map<string, { page: string; pages: string[]; evidence: unknown }>();
    const columns = interactionPages.flatMap(({ page, structure }) => (structure.columnHeadings ?? []).map((reading) => ({ page, ...reading })));
    if (columns.length) sources.push({ ref: "columnHeadingStructure", data: compact(columns, 22) });
    const openedTitles = new Map<string, { page: string; pages: string[]; term: string; entries: number; title: unknown; firstResult: string | null }>();
    for (const entry of extra?.browser ?? []) {
      if (!("search" in entry) || !entry.search || !("title" in entry.search) || !entry.search.title) continue;
      const { term, title, readingOrder } = entry.search;
      const entries = readingOrder?.entries ?? 0;
      if (!entries) continue;
      const key = JSON.stringify([term, title, entries, readingOrder?.firstLink]);
      const group = openedTitles.get(key);
      if (group) group.pages.push(entry.page);
      else openedTitles.set(key, { page: entry.page, pages: [entry.page], term, entries, title, firstResult: readingOrder?.firstLink ?? null });
    }
    if (openedTitles.size) sources.push({ ref: "openedSearchHeadingRoles", data: [...openedTitles.values()] });
    const metadata = interactionPages.flatMap(({ page, initialPanels, trials }) => {
      const observed = [...(initialPanels ?? []), ...trials.flatMap((trial) => "error" in trial ? [] : [trial.after])];
      const fields = new Map<string, unknown>();
      for (const { panel, pairs } of observed) {
        if (!panel?.shown) continue;
        for (const { heading, label, value, links, parent, parentRole, definitionMarkup, labelMarkup, valueMarkup } of pairs ?? []) {
          if (definitionMarkup || !links.length) continue;
          const key = JSON.stringify([panel.id, label.text, links.map(({ href }) => href)]);
          if (fields.has(key)) continue;
          fields.set(key, { page, panel: panel.id, heading: heading?.text, label: label.text, value: value.text, parent, parentRole, definitionMarkup,
            labelMarkup, valueMarkup, links: links.map(({ text, href, role, label, labelledby, describedby }) => ({ text, href, role, label, labelledby, describedby })) });
        }
      }
      return [...fields.values()];
    });
    if (metadata.length) sources.push({ ref: "metadataLabelRelationships", data: compact(metadata, 25) });
    const boldLeads = run.pages.flatMap(({ label, facts }) => {
      const byText = new Map<string, { page: string; text: string; count: number; examples: unknown[] }>();
      for (const { context, region, text, path } of facts.structure?.boldLeads ?? []) {
        if (!context || context.role === "heading" || region !== "main" || !context.next.text) continue;
        const nextIsList = /^(?:ul|ol|dl)$/.test(context.next.tag);
        const shaded = context.container && !["transparent", "rgba(0, 0, 0, 0)"].includes(context.container.background);
        const leadsParagraph = context.next.tag === "p" && context.next.text.length >= Math.max(50, text.length * 2);
        if (!nextIsList && !shaded && !leadsParagraph) continue;
        const key = JSON.stringify([text, context.next.tag, context.container?.classes]);
        const group = byText.get(key) ?? { page: label, text, count: 0, examples: [] };
        group.count++;
        if (group.examples.length < 6) group.examples.push({ path, ...context });
        byText.set(key, group);
      }
      return [...byText.values()];
    });
    if (boldLeads.length) sources.push({ ref: "boldSectionLeads", data: sampleAcrossPlaces(boldLeads, 28) });
    const collections = interactionPages.flatMap(({ page, structure }) => (structure.cardCollections ?? []).map((collection) => ({ page, ...collection })));
    if (collections.length) sources.push({ ref: "cardCollectionStructure", data: compact(collections, 24) });
    const cardHeadings = collections.flatMap(({ page, count, container, precedingHeading, separatorBeforeCards, examples }) => {
      if (!precedingHeading?.level || !separatorBeforeCards) return [];
      const headings = examples.flatMap(({ headingMarkup }) => headingMarkup?.level && Number(headingMarkup.level) > Number(precedingHeading.level) ? [headingMarkup] : []);
      return headings.length >= 2 ? [{ page, count, container, precedingHeading, separatorBeforeCards, headings }] : [];
    });
    if (cardHeadings.length) sources.push({ ref: "separatedCardHeadings", data: sampleAcrossPlaces(cardHeadings, 24) });
    const workspaceTitles = interactionPages.flatMap(({ page, structure }) => (structure.workspaceTitles ?? []).flatMap((candidate) => {
      if (!candidate.formLabels.length) return [];
      const link = run.pages.find(({ label }) => label === page)?.facts.links.find(({ text, visible }) => visible && text.trim() === candidate.text);
      return [{ page, ...candidate, role: link?.ax?.role, name: link?.ax?.name, path: link?.path }];
    }));
    if (workspaceTitles.length) sources.push({ ref: "workspaceTitles", data: compact(workspaceTitles, 24) });
    const titleImages = interactionPages.flatMap(({ page, titleLayoutPicture }) => titleLayoutPicture ? [{ page, ...titleLayoutPicture }] : []);
    if (titleImages.length) sources.push({ ref: "pageTitleLayoutImages", data: titleImages.toSorted((a, b) => Number(b.workspace) - Number(a.workspace)) });
    const add = (page: string, key: unknown, evidence: unknown) => {
      const signature = JSON.stringify(key);
      const group = groups.get(signature);
      if (!group) groups.set(signature, { page, pages: [page], evidence });
      else if (!group.pages.includes(page)) group.pages.push(page);
    };
    const footerSections = new Map<string, { pages: string[]; heading: NonNullable<typeof interactionPages[number]["structure"]["footerLabels"]>[number] }>();
    for (const { page, structure, trials } of interactionPages) {
      const footer = structure.footerLabels ?? [];
      if (footer.some(({ tag, role }) => !/^h[1-6]$/.test(tag) && role !== "heading")) {
        add(page, ["footer", footer.map(({ tag, text, role }) => [tag, text, role])], { footer });
      }
      for (const heading of footer) {
        const key = JSON.stringify([heading.tag, heading.role, heading.text, heading.className, heading.following, heading.followingLinks]);
        const group = footerSections.get(key) ?? { pages: [], heading };
        group.pages.push(page);
        footerSections.set(key, group);
      }
      for (const trial of trials) {
        if ("error" in trial || !trial.after.panel?.shown || !trial.after.visualLeads?.length) continue;
        const { panel, visualLeads } = trial.after;
        add(page, ["panel", panel.id, trial.action.label, visualLeads.map(({ label }) => label.text)], {
          panel: panel.id, action: trial.action.label, activation: trial.activation, examples: visualLeads,
        });
      }
    }
    if (groups.size) sources.push({ ref: "visualHeadingContext", data: compact([...groups.values()], 20) });
    if (footerSections.size) sources.push({ ref: "footerHeadingSemantics", data: [...footerSections.values()] });
  }
  if (procedure.id === "3.2.4") {
    const groups = new Map<string, { page: string; label: string; accessibleLabel: string | null; region: string | null; form: string | null }[]>();
    const panels = new Map<string, { page: string; width: number | undefined; names: string[] }[]>();
    for (const { page, structure, trials } of interactionPages) {
      for (const { action, method, field, label, accessibleLabel, form, region } of structure.searchControls ?? []) {
        const key = JSON.stringify({ action, method, field });
        const rows = groups.get(key) ?? [];
        rows.push({ page, label, accessibleLabel, region, form });
        groups.set(key, rows);
      }
      for (const trial of trials) {
        if ("error" in trial || !trial.after.panel?.id || !trial.after.panel.shown || !trial.openedAccessibility || trial.openedAccessibility.truncated) continue;
        const names = trial.openedAccessibility.tree.split("\n").map((line) => line.trim())
          .filter((line) => /^- (?:button|textbox|searchbox|link|checkbox|radio|combobox|slider)\b/.test(line)).slice(0, 14);
        if (!names.length) continue;
        const key = JSON.stringify([trial.action.label, trial.after.panel.id]);
        const places = panels.get(key) ?? [];
        if (!places.some((place) => place.page === page && place.width === trial.width)) places.push({ page, width: trial.width, names });
        panels.set(key, places);
      }
    }
    const data = [...groups].flatMap(([key, rows]) => {
      if (new Set(rows.map(({ label, accessibleLabel }) => JSON.stringify([label, accessibleLabel]))).size < 2) return [];
      const byName = new Map<string, (typeof rows)[number] & { pages: string[] }>();
      for (const row of rows) {
        const name = JSON.stringify([row.label, row.accessibleLabel, row.region]);
        const example = byName.get(name);
        if (!example) byName.set(name, { ...row, pages: [row.page] });
        else if (!example.pages.includes(row.page)) example.pages.push(row.page);
      }
      return [{ search: JSON.parse(key), examples: [...byName.values()].slice(0, 10) }];
    });
    if (data.length) sources.push({ ref: "searchControlIdentification", data: compact(data, 12) });
    const repeated = [...panels].flatMap(([key, places]) => {
      if (new Set(places.map(({ page }) => page)).size < 2) return [];
      const byName = new Map<string, typeof places>();
      for (const place of places) {
        const key = JSON.stringify(place.names);
        const rows = byName.get(key) ?? [];
        rows.push(place);
        byName.set(key, rows);
      }
      const [action, panel] = JSON.parse(key);
      return [{ action, panel, controls: [...byName.values()].map((examples) => ({ browserNames: examples[0]!.names,
        places: examples.map(({ page, width }) => ({ page, width })) })) }];
    });
    if (repeated.length) sources.push({ ref: "namesOfOpenedRecurringControls", data: compact(repeated, 16) });
  }
  if (procedure.id === "2.4.7") {
    const offscreen = interactionPages.flatMap(({ page, trials }) => trials.flatMap((trial) =>
      "error" in trial || !trial.focusMovedOffscreen ? [] : [{ page, action: trial.action, width: trial.width, ...trial.focusMovedOffscreen }]));
    if (offscreen.length) sources.push({ ref: "focusedToggleOffscreen", data: compact(offscreen, 18) });
    type Walk = RunData["pages"][number]["tabwalk"];
    const groups = new Map<string, { page: string; pages: string[]; state: string | null; width: number | null; region: string | null; inspected: number; examples: unknown[] }>();
    const read = (page: string, walk: Walk | null | undefined, width: number | null, state: string | null = null) => {
      if (!walk) return;
      const byRegion = new Map<string | null, Walk["stops"]>();
      for (const stop of walk.stops) {
        if (!stop.visible || !stop.inViewport || stop.coveredBy || !stop.clipVerified || stop.focusNotMeasured || !stop.focusVisible) continue;
        const rows = byRegion.get(stop.region ?? null) ?? [];
        rows.push(stop);
        byRegion.set(stop.region ?? null, rows);
      }
      for (const [region, rows] of byRegion) {
        const unchanged = rows.filter(({ styleChanges, focusPixelShare }) => styleChanges === false && focusPixelShare === 0);
        if (!unchanged.length) continue;
        const key = JSON.stringify([width, Boolean(state), region, unchanged.map(({ tag, text, outline, boxShadow, path }) => [tag, text, outline, boxShadow, region ? null : path])]);
        const group = groups.get(key);
        if (group) {
          if (!group.pages.includes(page)) group.pages.push(page);
          continue;
        }
        groups.set(key, { page, pages: [page], width, state, region, inspected: rows.length, examples: unchanged.slice(0, 7).map(({
          path, text, tag, focusPixelShare, styleChanges, outline, unfocusedOutline, boxShadow, unfocusedBoxShadow, focusScreenshot, viewportBox,
        }) => ({ path, text, tag, focusPixelShare, styleChanges, outline, unfocusedOutline, boxShadow, unfocusedBoxShadow, focusScreenshot, viewportBox })) });
      }
    };
    for (const { label, tabwalk, tabwalkNarrow } of run.pages) {
      read(label, tabwalk, RENDERING.viewport.width);
      read(label, tabwalkNarrow, NARROW.width);
    }
    for (const { id, url, reached, viewport } of run.siteStates?.states ?? []) {
      const sample = run.pages.find(({ item }) => item.url === url);
      if (sample && reached) read(sample.label, run.stateEvidence?.[id]?.tabwalk, viewport?.width ?? null, id);
    }
    if (groups.size) sources.push({ ref: "unchangedFocusIndicator", data: {
      clipMarginPx: FOCUS_MARGIN, readings: compact([...groups.values()].sort((a, b) => b.examples.length - a.examples.length), 24),
    } });
  }
  if (procedure.id === "3.2.1") {
    const groups = new Map<string, { page: string; pages: string[]; element: NonNullable<RunData["pages"][number]["tabwalk"]["focusThrownAwayBy"]>[number]; before: string | null; after: string | null; viewport: string }>();
    const contexts = [];
    const scrollBack = [];
    for (const { label, tabwalk, tabwalkNarrow } of run.pages) {
      for (const [walk, viewport] of [[tabwalk, "wide"], [tabwalkNarrow, "narrow"]] as const) {
        if (walk?.contextChanges) contexts.push({ page: label, viewport, outcome: walk.outcome, ...walk.contextChanges });
        if (walk) for (const [index, to] of walk.stops.entries()) {
          const from = walk.stops[index - 1];
          if (!from?.scroll || !to.scroll || from.scroll[1] - to.scroll[1] <= 32) continue;
          const stop = ({ path, text, tag, region, inViewport, clipVerified, coveredBy, scroll }: typeof to) => ({ path, text, tag, region, inViewport, clipVerified, coveredBy, scroll });
          scrollBack.push({ page: label, viewport, previous: stop(from), next: stop(to), contextChanges: walk.contextChanges });
        }
        if (!walk?.focusThrownAwayBy?.length) continue;
        for (const element of walk.focusThrownAwayBy) {
        const key = JSON.stringify([element.where, element.text, viewport, element.directInlineBlur]);
          const group = groups.get(key);
          if (group) group.pages.push(label);
          else groups.set(key, { page: label, pages: [label], element, before: walk.stops[element.afterStop - 1]?.text ?? null,
            after: walk.stops[element.afterStop]?.text ?? null, viewport });
        }
      }
    }
    for (const { id, url, reached, viewport } of run.siteStates?.states ?? []) {
      const walk = run.stateEvidence?.[id]?.tabwalk;
      const page = run.pages.find(({ item }) => item.url === url)?.label;
      if (reached && page && walk?.contextChanges) contexts.push({ page, state: id, viewport, outcome: walk.outcome, ...walk.contextChanges });
    }
    if (contexts.length) sources.push({ ref: "contextDuringTab", data: { readings: contexts,
      noteNl: "De browser hield tijdens de echte Tab-stappen geopende vensters en navigaties van het hoofdvenster bij. Een lege lijst betekent dat deze tijdens de gemeten route niet zijn waargenomen." } });
    if (scrollBack.length) sources.push({ ref: "backwardScrollOnTab", data: compact(scrollBack, 24) });
    if (groups.size) sources.push({ ref: "immediateFocusLoss", data: {
      noteNl: "De wandeling verloor focus na Tab. Bij herhaling kon het genoemde element de focus niet vasthouden. Bij directInlineBlur is in onfocus een directe aanroep van this.blur() gelezen. De eerstvolgende vastgelegde stop is door het instrument bereikt.",
      readings: compact([...groups.values()], 20),
    } });
  }
  if (interactionPages.length) {
    const groups = new Map<string, { pages: string[]; page: string; data: unknown; kind: string }>();
    const add = (page: string, key: unknown, data: unknown) => {
      const signature = JSON.stringify(key);
      const existing = groups.get(signature);
      if (!existing) groups.set(signature, { page, pages: [page], data, kind: Array.isArray(key) && typeof key[1] === "string" && ["tab", "toggle", "copy", "choice", "help", "search"].includes(key[1]) ? key[1] : "initial" });
      else if (!existing.pages.includes(page)) existing.pages.push(page);
    };
    const criterion = procedure.id;
    for (const { page, url, openedUrl, trials, searches, exits, structure, narrow, spaced, filterNames, shiftedTargets, initialPanels } of interactionPages) {
      if (criterion === "1.3.1") {
        const headings = structure.headings.filter(({ tag, insideHeader }) => tag === "h1" || insideHeader);
        const nav = structure.navigation.filter(({ links }) => links.length > 1).map(({ tag, id, links }) => ({ tag, id, links: links.slice(0, 8) }));
        const landmarks = structure.mainLandmarks ?? [];
        add(page, ["structure", new URL(url).pathname, headings.map(({ text }) => text), nav.map(({ links }) => links.map(({ text }) => text)), structure.articles.length > 0, landmarks.map(({ id, nested, search }) => [id, nested, search])],
          { headings, nav, landmarks, cards: structure.articles.slice(0, 4), fields: structure.inputs.slice(0, 8) });
        for (const panel of initialPanels ?? []) {
          if (!panel.panel?.shown || !panel.pairs.length && !panel.visualLeads.length) continue;
          add(page, ["default panel", "tab", panel.panel.id, panel.pairs.map(({ label, value }) => [label.text, value.text])], {
            initial: true, trigger: panel.trigger, panel: panel.panel, headingContext: panel.headingContext, pairs: panel.pairs, visualLeads: panel.visualLeads,
          });
        }
      } else if (criterion === "1.4.10") {
        for (const row of narrow.offscreen) add(page, [row.tag, row.text, Math.sign(row.left), narrow.scrollWidth > narrow.width], { ...row, width: narrow.width, scrollWidth: narrow.scrollWidth });
      } else if (criterion === "1.4.12") {
        const before = new Map(narrow.offscreen.map((row) => [row.tag + "|" + row.text, row]));
        for (const row of spaced.offscreen) {
          const previous = before.get(row.tag + "|" + row.text);
          if (!previous || row.left < previous.left - 3 || row.right > previous.right + 3) add(page, [row.tag, row.text, Math.sign(row.left)], { before: previous ?? null, after: row, width: narrow.width, scrollWidthBefore: narrow.scrollWidth, scrollWidthAfter: spaced.scrollWidth });
        }
      } else if (["2.5.3", "3.3.2"].includes(criterion)) {
        for (const field of structure.inputs) add(page, ["field", field.id, field.markup], field);
        if (criterion === "3.3.2") {
          for (const { scheme, width, label, panel, path, placeholder, labels, explicitName, accessibility, fieldPurposes } of filterNames ?? []) {
            add(page, ["filter", scheme, panel, placeholder, explicitName], { scheme, width, label, panel, path, placeholder, labels, explicitName, accessibility, fieldPurposes });
          }
        }
      } else if (criterion === "2.1.2") {
        for (const exit of exits ?? []) add(page, ["textEntry", exit.markup.id, exit.receivedInput, exit.tab?.id, exit.shiftTab?.id], exit);
      } else if (criterion === "2.5.2" && structure.pointerDown) {
        add(page, ["pointerDown", structure.pointerDown], structure.pointerDown);
      } else if (criterion === "2.5.8") {
        for (const shift of shiftedTargets ?? []) add(page, ["navScroll", shift.width, shift.id, shift.collisions], { scroll: shift });
      }
      for (const { term, before, after, sameDocument, paginationTrials } of searches ?? []) {
        const key = ["search", "search", new URL(url).pathname, after.result, sameDocument];
        if (criterion === "4.1.3") add(page, key, { term, before: before.result, after: after.result, focusBefore: before.focused, focusAfter: after.focused, sameDocument, live: after.live, announcedBefore: before.announcements, announcedAfter: after.announcements });
        if (criterion === "2.4.3") add(page, key, { term, result: after.result, pagination: after.pagination, paginationTrials });
        if (criterion === "2.4.4") {
          const names = new Map<string, Set<string>>();
          for (const { name, href } of after.links) {
            if (!names.has(name)) names.set(name, new Set());
            names.get(name)!.add(href);
          }
          const duplicates = after.links.filter(({ name }) => (names.get(name)?.size ?? 0) > 1).slice(0, 12);
          if (duplicates.length) add(page, key, { term, result: after.result, duplicates });
        }
        if (criterion === "1.3.1" && after.articles.length) add(page, key, { term, result: after.result, articles: after.articles });
      }
      for (const trial of trials) {
        if ("error" in trial) continue;
        const { action, width, before, after, activation, role, afterUrl, help, href, clipboard, tabs, fields, filtered, layout, newTargetCollisions, panelExit } = trial;
        const key = [new URL(url).pathname, action.type, action.label, before.rootId, after.rootId, width];
        const startingUrl = openedUrl ?? url;
        const changed = before.trigger?.expanded !== after.trigger?.expanded || before.trigger?.checked !== after.trigger?.checked || before.panel?.shown !== after.panel?.shown || before.counts.choices !== after.counts.choices || before.visibleChoices !== after.visibleChoices || before.rootId !== after.rootId || startingUrl !== afterUrl;
        if (criterion === "2.1.1" && (changed || clipboard?.occurred)) {
          add(page, key, { action, width, activation, panel: after.panel, destination: afterUrl, clipboard, choicesBefore: before.visibleChoices, choicesAfter: after.visibleChoices,
            focusedChoices: tabs.flatMap((stop) => stop?.type === "checkbox" || stop?.type === "radio" ? [{ id: stop.id, text: stop.text }] : []) });
        }
        if (criterion === "2.1.2" && panelExit) add(page, ["panel exit", action.label, width, panelExit.panel, panelExit.tabStayed, panelExit.shiftTabStayed, panelExit.escapeStayed], { action, width, ...panelExit });
        if (criterion === "3.2.1" && tabs.some((stop) => stop?.url)) {
          add(page, key, { action, afterActivation: afterUrl, steps: tabs.map((stop) => ({
            target: stop?.id || stop?.text || stop?.tag, destination: stop?.url, sameDocumentAsAfterActivation: stop?.document === after.document,
          })) });
        }
        if (criterion === "3.2.3" && width === 320 && action.type === "toggle" && /navigation|navigatie|menu/i.test(action.label)) {
          add(page, [...key, before.counts.links, after.counts.links], { action, before: before.counts.links, after: after.counts.links, panel: after.panel,
            links: after.rows.filter(({ href }) => href !== null).map(({ text, href }) => ({ text, href })) });
        }
        if (criterion === "1.3.3" && help?.instructions.length) {
          const opened = new URL(afterUrl);
          const started = new URL(startingUrl);
          if (opened.origin === started.origin && opened.pathname === started.pathname) {
            add(page, key, { action, startingUrl, targetUrl: afterUrl, componentState: "same-path-help", ...help });
          }
        }
        if (criterion === "2.4.4" && help) add(page, key, { action, labelledLink: role, href, start: startingUrl, end: afterUrl, sameDocument: before.document === after.document, title: after.title, links: help.headingLinks });
        if (criterion === "2.4.2" && startingUrl !== afterUrl) add(page, key, { action, start: startingUrl, end: afterUrl, before: before.title, after: after.title, headings: after.rows.filter(({ tag }) => /^h[1-3]$/.test(tag)).slice(0, 6) });
        if (criterion === "2.5.8" && newTargetCollisions?.length && startingUrl === afterUrl) {
          add(page, ["target", action.type, action.label, width, newTargetCollisions], { action, width, collisions: newTargetCollisions });
        }
        if (criterion === "1.4.10" && layout) {
          const previous = new Map(layout.before.offscreen.map((row) => [row.tag + "|" + row.text, row]));
          const clipped = layout.after.offscreen.filter((row) => {
            const prior = previous.get(row.tag + "|" + row.text);
            return !prior || row.left < prior.left - 3 || row.right > prior.right + 3;
          }).slice(0, 12);
          if (clipped.length) add(page, key, { action, width, clipped, beforeScrollWidth: layout.before.scrollWidth, afterScrollWidth: layout.after.scrollWidth });
        }
        if (criterion === "1.3.1" && (action.type === "tab" || changed && action.type === "toggle")) add(page, key, { action, beforeCounts: before.counts, afterCounts: after.counts, panel: after.panel,
          headingContext: after.headingContext, rows: after.rows.slice(0, 14), pairs: after.pairs, visualLeads: after.visualLeads, text: after.area.slice(0, 600) });
        if (criterion === "1.3.2" && (action.type === "tab" || changed && action.type === "toggle")) {
          add(page, key, { action, panel: after.panel, displayedText: after.area.slice(0, 900), pairs: after.pairs, visibleRows: after.rows.slice(0, 14).map(({ tag, text, label, labelText }) => ({ tag, text, label, labelText })) });
        }
        if (criterion === "2.4.6" && (action.type === "tab" || changed && action.type === "toggle")) {
          add(page, key, { action, headings: after.rows.filter(({ tag, role }) => /^h[1-4]$/.test(tag) || role === "heading").slice(0, 12), labels: after.rows.filter(({ tag, checked }) => tag === "label" || checked !== null).slice(0, 14) });
        }
        if (["2.4.3", "2.4.7", "2.4.11"].includes(criterion) && (changed || action.type === "copy" || /^(meer|minder|more|less)/i.test(action.label))) {
          add(page, key, { action, width, before: before.focus, after: after.focus, beforeChoices: before.visibleChoices, afterChoices: after.visibleChoices, skippedChoices: after.skippedChoices, tabs, clipboard });
        }
        if (criterion === "4.1.2" && (action.type === "copy" || action.type === "tab" || action.type === "choice" || changed && action.type === "toggle")) {
          add(page, key, { action, width, activation, role, triggerBefore: before.trigger, triggerAfter: after.trigger, panel: after.panel, beforeChoices: before.visibleChoices, afterChoices: after.visibleChoices, filtered, clipboard, notices: after.notices });
        }
        if (criterion === "3.2.2" && action.type === "choice") add(page, key, { action, before: before.trigger, after: after.trigger, origin: startingUrl, destination: afterUrl, sameDocument: before.document === after.document, focus: after.focus });
        if (criterion === "3.2.2" && action.type === "tab" && after.panel?.shown && after.trigger?.selected !== before.trigger?.selected) {
          add(page, key, { action, width, activation, before: before.trigger?.selected, after: after.trigger?.selected, panel: after.panel.id,
            sameAddress: startingUrl === afterUrl, sameDocument: before.document === after.document, focusAfter: after.focus });
        }
        if (["3.3.2", "2.5.3"].includes(criterion) && fields?.examined) add(page, key, { action, fields: fields.rows });
        if (criterion === "4.1.3" && after.notices.length) add(page, key, { action, before: before.notices, after: after.notices, focus: after.focus, changedUrl: startingUrl !== afterUrl });
        if (criterion === "3.1.2" && (action.type === "tab" && after.area || action.type === "choice" && changed && startingUrl === afterUrl)) {
          add(page, key, { action, width, lang: after.lang, panel: after.panel, text: after.area.slice(0, 1_000), elements: after.rows.slice(0, 10),
            ...(action.type === "choice" ? { before: before.trigger, after: after.trigger, noticesBefore: before.notices, noticesAfter: after.notices } : {}) });
        }
      }
    }
    if (groups.size) {
      const variants = new Map<string, { pages: string[]; page: string; data: unknown }[]>();
      for (const { kind, ...row } of groups.values()) {
        const bucket = variants.get(kind) ?? [];
        bucket.push(row);
        variants.set(kind, bucket);
      }
      const examples = Object.fromEntries([...variants].map(([kind, rows]) => [kind, compact(rows, kind === "initial" && criterion === "1.3.1" ? 10 : 18)]));
      sources.push({ ref: "measuredInteractions", data: { examples, distinctExamples: groups.size } });
    }
  }
  if (extra?.pdf.length && ["1.3.1", "1.3.2", "1.4.3", "2.4.4"].includes(procedure.id)) {
    const data = extra.pdf.map(({ document, sha256, tagTreeRead, tags, pages }) => ({ document, sha256, tagTreeRead, tags, pages: pages.map(({ page, total, screenshot, rows, links, contentStreamOrder }) => ({
      page, total, screenshot,
      ...(procedure.id === "1.4.3" ? { lowContrast: rows.filter(({ pixelBackground }) => pixelBackground && pixelBackground.ratio < 4.5).slice(0, 28) }
        : procedure.id === "2.4.4" ? { links: links.slice(0, 45) }
          : { contentStreamOrder, positionedText: rows.map(({ text, top, left, hrefs, fontSizePt, fontFamily }) => ({ text, top: Math.round(top), left: Math.round(left),
            ...(procedure.id === "1.3.1" ? { fontSizePt, fontFamily } : {}), ...(hrefs.length ? { link: true } : {}) })).slice(0, 85) }),
    })) }));
    sources.push({ ref: "positionedPdfText", data });
    if (["1.3.1", "1.3.2"].includes(procedure.id)) {
      const readingOrder = procedure.id === "1.3.2";
      const diagrams = extra.pdf.flatMap(({ document, pages, tags, tagTreeRead }) => pages.flatMap(({ page, screenshot, connections, regions = [] }) => {
        if (!connections.length && (readingOrder || !regions.length)) return [];
        return [{ document, page, screenshot, tagTreeRead, tags,
          connections: readingOrder ? connections : connections.map(({ labels, style, commonTag }) => ({ labels, style, commonTag })),
          ...(readingOrder ? {} : { regions }) }];
      }));
      if (diagrams.length) sources.push({ ref: procedure.id === "1.3.1" ? "pdfDiagramStructure" : "pdfDiagramReadingOrder", data: diagrams });
      if (readingOrder) {
        const linkedOrder = extra.pdf.flatMap(({ document, pages }) => pages.flatMap(({ page, screenshot, connections }) => {
          const separated = connections.filter(({ labels, between }) => between > 0 && labels.some(({ hrefs }) => hrefs.length));
          return separated.length ? [{ document, page, screenshot, connections: separated }] : [];
        }));
        if (linkedOrder.length) sources.push({ ref: "pdfLinkedReadingOrder", data: linkedOrder });
      }
    }
  }
  if (publicSurface && ["1.3.3", "2.4.6"].includes(procedure.id)) {
    const pages = new Map(run.pages.map((page) => [page.label, page]));
    const locations = publicSurface.structures.flatMap(({ page, content }) => {
      const current = pages.get(page);
      const pictures = new Map(current?.pictures?.pictures.flatMap((picture) => picture.src ? [[picture.src, picture]] as const : []) ?? []);
      const data = procedure.id === "1.3.3" ? content.instructions.map(({ figures, ...instruction }) => ({
        ...instruction, figures: figures.map((figure) => {
          const resolved = current ? URL.parse(figure.src, current.item.url)?.href : undefined;
          const picture = resolved ? pictures.get(resolved) : undefined;
          return { ...figure, ...(picture ? { resolved, imageState: picture.imageState, measuredAlternative: picture.alt,
            recognisedText: "text" in picture.ocr ? picture.ocr.text : null } : {}) };
        }),
      })) : [...content.generic.map((row) => [row]), ...content.repeated];
      return data.length ? [{ page, candidates: data }] : [];
    });
    sources.push({ ref: "contentExamples", data: procedure.id === "1.3.3"
      ? { examples: compact(locations, 35), howReadNl: "Vergelijk aanwijzingen voor het interpreteren van een afbeelding met de labels en relaties die de afbeelding en alternatieve tekst leveren." }
      : compact(locations, 35) });
    if (procedure.id === "2.4.6") {
      const sections = publicSurface.structures.flatMap(({ page, content }) => content.sectionSeries.length ? [{ page, series: content.sectionSeries }] : []);
      if (sections.length) sources.push({ ref: "repeatedHeadingSeries", data: compact(sections, 14) });
      const numbered = publicSurface.structures.flatMap(({ page, content }) => content.generic.map((heading) => ({ page, ...heading })));
      if (numbered.length) sources.push({ ref: "numberedHeadingContents", data: sampleAcrossPlaces(numbered, 25) });
    }
  }
  if (procedure.id === "3.1.2" && publicSurface) {
    const responseStatus = new Map(run.inventory.pages.map(({ url, status }) => [url, status]));
    const markup = new Map(publicSurface.structures.map((entry) => [entry.page, entry]));
    const titles = run.pages.flatMap(({ label: page, item, facts }) => {
      const source = markup.get(page);
      if (!facts.title.trim() || !source?.browserTitleLanguage) return [];
      const { own, inherited } = source.browserTitleLanguage;
      const detection = publicSurface.languageCandidates.find(({ tag, pages, text }) => tag === "title" && pages.includes(page) && text === facts.title);
      return [{ page, status: responseStatus.get(item.url) ?? null, title: facts.title, selector: "html > head > title",
        declaredOnTitle: own, effectiveLanguage: own ?? inherited, declaredOnDocument: facts.lang,
        ...(detection ? { detection: { verdict: detection.verdict, methods: detection.detected } } : {}),
        headings: facts.headings.filter(({ visible }) => visible).slice(0, 3).map(({ text }) => text) }];
    });
    if (titles.length) sources.push({ ref: "browserDocumentTitleLanguage", data: titles });
  }
  if (procedure.id === "3.1.2" && publicSurface?.languageCandidates.length) {
    const references = publicSurface.languageCandidates.filter(({ tag }) => tag === "source-link");
    if (references.length) sources.push({ ref: "referenceLanguageReadings", data: references });
    const dates = publicSurface.languageCandidates.filter(({ tag }) => tag === "date-phrase" || tag === "time");
    if (dates.length) sources.push({ ref: "dateLanguageCandidates", data: compact(dates, 18) });
    sources.push({ ref: "languagePassages", data: {
      candidates: publicSurface.languageCandidates.filter(({ tag }) => tag !== "source-link" && tag !== "title"),
      noteNl: "Kandidaten uit de vastgelegde HTML, met de taal van het dichtstbijzijnde lang-attribuut. Controleer zichtbaarheid, de taal van het fragment en uitzonderingen voor onder meer eigennamen en vaktermen. Taalherkenning is een aanwijzing.",
    } });
  }
  if (procedure.id === "3.1.2") {
    const groups = new Map<string, { page: string; pages: string[]; width: unknown; control: unknown; accessibility: unknown }>();
    for (const entry of browserProbes) {
      const { page, dropdownLanguage, expandedNarrow, expandedAt320 } = entriesOf(entry);
      if (typeof page !== "string") continue;
      for (const row of [dropdownLanguage, expandedNarrow, expandedAt320].flatMap((readings) => Array.isArray(readings) ? readings : [])) {
        const { width, open, language, accessibility, changedUrl, reached } = entriesOf(row);
        const control = open ?? (reached && !changedUrl ? language : null);
        const { name, effective } = entriesOf(control);
        if (!name || !effective || !accessibility) continue;
        const key = JSON.stringify([width, control, accessibility]);
        const prior = groups.get(key);
        if (prior) {
          if (!prior.pages.includes(page)) prior.pages.push(page);
        } else groups.set(key, { page, pages: [page], width, control, accessibility });
      }
    }
    if (groups.size) sources.push({ ref: "openedNavigationLanguage", data: [...groups.values()] });
  }
  if (procedure.id === "3.1.2") {
    const tables = interactionPages.flatMap(({ page, trials }) => trials.flatMap((trial) => {
      if ("error" in trial || !trial.openedTableOrder?.length) return [];
      const { action, after, openedTableOrder } = trial;
      return openedTableOrder.flatMap(({ id, classes, heading, examples }) => {
        const rows = examples.map(({ row, cells }) => ({ row, cells: cells.flatMap(({ tag, text, language }) => language && text ? [{ tag, text, ...language }] : []) }));
        return rows.some(({ cells }) => cells.length) ? [{ page, panel: after.panel?.id ?? null, trigger: action.label, heading, table: id ?? classes, rows }] : [];
      });
    }));
    if (tables.length) sources.push({ ref: "openedTableLanguages", data: compact(tables, 18) });
  }
  if (procedure.id === "3.1.2") {
    type Copy = { context?: { label?: string; lang?: string; comments?: unknown[] }; hover?: unknown[]; after?: unknown[]; tooltipDuringFocus?: unknown };
    const measured = browserProbes.flatMap((entry) => {
      const { page, copyWide, copyDark, copy, copyVariants, copyDarkVariants } = entriesOf(entry);
      const variants: [string, Copy][] = [["licht", copyWide as Copy], ["donker", copyDark as Copy], ["smal", copy as Copy],
        ...(Array.isArray(copyVariants) ? copyVariants.map((reading): [string, Copy] => ["licht", reading]) : []),
        ...(Array.isArray(copyDarkVariants) ? copyDarkVariants.map((reading): [string, Copy] => ["donker", reading]) : [])];
      const readings = variants.flatMap(([state, reading]) => reading?.context?.lang ? [{ state, context: reading.context, hover: reading.hover, focused: reading.tooltipDuringFocus, after: reading.after }] : []);
      return readings.length ? [{ page, readings }] : [];
    });
    if (measured.length) sources.push({ ref: "copyFeedbackLanguage", data: compact(measured, 25) });
  }
  if (browserProbes.length > 0 && ["1.4.11", "1.4.13", "2.4.7", "4.1.2", "4.1.3"].includes(procedure.id)) {
    const rows = browserProbes as { page: string; url: string; width: number; hover: unknown; copy: unknown; copyWide?: unknown; copyDark?: unknown; copyVariants?: unknown[]; copyDarkVariants?: unknown[] }[];
    const variants = ["1.4.11", "1.4.13", "2.4.7"].includes(procedure.id);
    sources.push({ ref: "sharedBrowserProbes", data: compact(rows.map(({ page, url, width, hover, copy, copyWide, copyDark, copyVariants, copyDarkVariants }) => ({ page, url, width, hover, copy, copyWide, copyDark, ...(variants && copyVariants?.length ? { copyVariants } : {}), ...(variants && copyDarkVariants?.length ? { copyDarkVariants } : {}) })), 24) });
  }
  if (browserProbes.length > 0 && ["1.1.1", "1.3.1", "1.4.1"].includes(procedure.id)) {
    const rows = extra?.browser.length ? extra.browser.filter((entry) => "markers" in entry) : browserProbes as { page: string; url: string; markers?: unknown }[];
    const data = rows.flatMap(({ page, url, markers }) => {
      const { navigation, generated, legend } = entriesOf(markers);
      const links = run.pages.find(({ label }) => label === page)?.facts.links ?? [];
      const withNames = Array.isArray(generated) ? generated.map((row) => {
        const { href, text } = entriesOf(row);
        const address = typeof href === "string" && URL.canParse(href, url) ? new URL(href, url).href : null;
        const match = address && links.find((link) => link.href === address && link.text.trim() === text);
        return { ...entriesOf(row), axName: match ? match.ax?.name : null };
      }) : [];
      return [{ page, url, markers: { navigation, generated: withNames, legend } }];
    });
    sources.push({ ref: "linkMarkers", data: compact(data, 45) });
  }
  if (["1.3.5", "3.2.2", "3.2.3", "3.2.4", "3.3.2"].includes(procedure.id)) {
    const navigation = procedure.id === "3.2.3" || procedure.id === "3.2.4";
    if (navigation) sources.push({ ref: "navigationComparisons", data: navigationComparisons(browserProbes) });
    else {
      const trials = searchCoverage(browserProbes);
      if (trials.length) sources.push({ ref: "searchTrialsByPage", data: trials });
    }
    if (procedure.id === "3.2.3") {
      const order = navigationControlOrder(browserProbes);
      if (order.length) sources.push({ ref: "navigationControlOrder", data: order });
    }
    const selected = browserProbes.flatMap((probe) => {
      const row = entriesOf(probe);
      if (!row.layoutWide && !row.fieldsWide) return [];
      return [{ page: row.page, ...(navigation ? { wide: row.layoutWide, narrow: row.layoutNarrow } : { wide: row.fieldsWide, narrow: row.fieldsNarrow }) }];
    });
    // Keep every distinct order or behavior signature, and include all labels sharing it.
    const instances = new Map<string, { pages: unknown[]; wide: unknown; narrow: unknown }>();
    const signature = (key: string, value: unknown): unknown => ["row", "column", "url", "afterUrl"].includes(key) ? undefined : value;
    for (const { page, wide, narrow } of selected) {
      const comparable = { wide, narrow };
      const key = JSON.stringify(comparable, signature);
      const recorded = instances.get(key);
      if (recorded) recorded.pages.push(page);
      else instances.set(key, { pages: [page], ...comparable });
    }
    if (instances.size && !navigation) sources.push({ ref: "searchFieldReadings", data: { pagesMeasured: selected.length, distinct: compact([...instances.values()], 8) } });
    const expanded = browserProbes.flatMap((probe) => {
      const { page, expandedNarrow } = entriesOf(probe);
      if (!Array.isArray(expandedNarrow)) return [];
      const panels = expandedNarrow.map((item) => {
        const { id, label, title, accessibility, navigation: order, fields, changedUrl, panelPresent, reached, error } = entriesOf(item);
        return { id, label, title, accessibility, changedUrl, panelPresent, reached, error, ...(navigation ? { regions: Array.isArray(order) ? order.map(({ region, total }) => ({ region, total })) : null } : { fields }) };
      });
      return panels.length ? [{ page, panels }] : [];
    });
    if (expanded.length && navigation) sources.push({ ref: "expandedNavigation", data: compact(expanded, 26) });
  }
  if (["1.1.1", "1.3.1", "1.3.3", "2.4.4", "2.4.5", "3.1.2", "3.2.4", "3.3.1", "3.3.3", "4.1.2", "4.1.3"].includes(procedure.id)) {
    const changes = openedStateChanges(run);
    if (changes.length) sources.push({ ref: "openedStateChanges", data: compact(changes, 18) });
  }
  if (["1.3.3", "3.1.2"].includes(procedure.id)) {
    const readings = (run.states?.formErrors ?? []).flatMap(({ page, action, form, attempts }) => {
      const observed = attempts.filter(({ requestBlocked, failed, newVisibleMessages }) => !requestBlocked && !failed && newVisibleMessages.length)
        .map(({ input, newVisibleMessages, documentAfterSubmit, urlAfterSubmit }) => ({ input, text: newVisibleMessages.slice(0, 7), language: documentAfterSubmit?.language, urlAfterSubmit }));
      return observed.length ? [{ page, action, form, observed }] : [];
    });
    if (readings.length) sources.push({ ref: "observedFormResponseText", data: sampleAcrossPlaces(readings, 25) });
  }
  if (["1.3.3", "1.4.5", "2.5.3", "3.1.2"].includes(procedure.id)) {
    const groups = new Map<string, { page: string; places: { page: string; width: number | undefined }[]; content: unknown }>();
    for (const { page, trials } of interactionPages) {
      for (const trial of trials) {
        if ("error" in trial || !trial.after.panel?.shown || trial.before.panel?.shown || trial.action.type === "choice") continue;
        const { action, width, after } = trial;
        const { panel, area, panelImages, rows } = after;
        const content = { action: action.label, panel: { id: panel?.id, role: panel?.role, language: panel?.lang },
          ...(procedure.id === "1.4.5" ? { images: panelImages } : { text: area, highlighted: rows.slice(0, 10).map(({ tag, text, lang, label, labelText }) => ({ tag, text, lang, label, labelText })) }) };
        const key = JSON.stringify(content);
        const prior = groups.get(key);
        if (!prior) groups.set(key, { page, places: [{ page, width }], content });
        else if (!prior.places.some((place) => place.page === page && place.width === width)) prior.places.push({ page, width });
      }
    }
    if (groups.size) sources.push({ ref: "openedInteractionContent", data: sampleAcrossPlaces([...groups.values()], 35) });
  }
  if (["1.3.1", "1.3.3", "1.4.10", "2.1.1", "2.1.2", "2.4.6", "2.4.7", "2.5.2", "2.5.3", "3.1.2", "3.2.1", "4.1.2"].includes(procedure.id)) {
    const data = browserProbes.flatMap((entry) => {
      const { page, blockerPreferences } = entriesOf(entry);
      if (!Array.isArray(blockerPreferences)) return [];
      return [{ page, readings: blockerPreferences.map((item) => {
        const { initial, after, keyboardRoute, pointer, exit, expansion, choiceChanges, language, ...reading } = entriesOf(item);
        return { ...reading, ...(procedure.id === "1.4.10" ? { initial, after } : {}), ...(procedure.id === "3.1.2" ? { language } : {}),
          ...(procedure.id === "2.5.2" ? { pointer } : {}),
          ...(["2.1.1", "2.1.2", "2.4.7", "3.2.1"].includes(procedure.id) ? { keyboardRoute, exit } : {}),
          ...(procedure.id === "4.1.2" ? { expansion, choiceChanges } : {}) };
      }) }];
    });
    if (data.length) sources.push({ ref: "openedBlockerPreferences", data });
  }
  if (procedure.id === "4.1.2") {
    const missingPanels = browserProbes.flatMap((probe) => {
      const { page, expandedNarrow } = entriesOf(probe);
      if (!Array.isArray(expandedNarrow)) return [];
      return expandedNarrow.flatMap((item) => {
        const { id, label, before, accessibility, html, panelPresent, reached, changedUrl } = entriesOf(item);
        return panelPresent === false && reached === false && changedUrl === false ? [{ page, width: 360, id, label, before, accessibility, html }] : [];
      });
    });
    if (missingPanels.length) sources.push({ ref: "navigationTargetsMissing", data: compact(missingPanels, 22) });
    const readings = run.pages.flatMap(({ label, scrollRegions, tabwalk, tabwalkNarrow }) => {
      const stops = new Map([...(tabwalk?.stops ?? []), ...(tabwalkNarrow?.stops ?? [])].map((stop) => [JSON.stringify(stop.path), stop]));
      return scrollRegions.filter(({ visible, selfFocusable }) => visible && selfFocusable).slice(0, 5).map((region) => {
        const { path, text, tag, roleAttr, ariaLabel, scrollsX, scrollsY } = region;
        const stop = stops.get(JSON.stringify(path));
        return { page: label, path, text: text.slice(0, 100), tag, roleAttr, ariaLabel, scrollsX, scrollsY, tabStop: stop?.index ?? null, ax: stop?.ax ?? region.ax ?? null };
      });
    });
    if (readings.length) sources.push({ ref: "focusableScrollingRegions", data: { readings: compact(readings, 35), noteNl: "Controleer de functie bij focus en de rol en naam in de toegankelijkheidsboom. Een ontbrekende boommeting bewijst geen ontbrekende rol of naam." } });
  }
  if (procedure.id === "2.4.4") {
    const searchTargets = run.pages.flatMap(({ label, facts }) => sameNameSearchDestinations(facts.links).map((links) => ({ page: label, ...links })));
    if (searchTargets.length) sources.push({ ref: "sameNameSearchDestinations", data: sampleAcrossPlaces(searchTargets, 24) });
    const path = (url: string): string => url.replace(/#.*$/, "");
    const broken = new Map((run.documents ?? []).filter(({ facts }) => facts?.status === "failed").map(({ label, item, facts }) => [path(item.url), { document: label, reason: facts?.reasonNl }]));
    const readings = run.pages.flatMap(({ label, facts }) => facts.links.flatMap(({ href, visible, text, path: where, ax, sentence }) => {
      const failed = href && broken.get(path(href));
      return visible && failed ? [{ page: label, href, where: where.at(-1), text, name: ax?.name, sentence, ...failed }] : [];
    }));
    if (readings.length) sources.push({ ref: "unreadableLinkDestinations", data: compact(readings, 35) });
    const destinations = (extra?.browser ?? []).flatMap((entry) => "destinations" in entry && entry.destinations?.length
      ? [{ page: entry.page, rows: entry.destinations }] : []);
    if (destinations.length) sources.push({ ref: "observedLinkDestinations", data: compact(destinations, 35) });
    const failedPairs = destinations.flatMap(({ page, rows }) => {
      const captions = new Map<string, typeof rows>();
      for (const row of rows) {
        const group = captions.get(row.caption) ?? [];
        group.push(row);
        captions.set(row.caption, group);
      }
      return [...captions.values()].flatMap((links) => links.length > 1 && links.some(({ status }) => status >= 400) ? [{ page, links }] : []);
    });
    if (failedPairs.length) sources.push({ ref: "sameNameWithFailedDestination", data: sampleAcrossPlaces(failedPairs, 20) });
    const files = destinations.flatMap(({ page, rows }) => rows.filter(({ eligibleFile }) => eligibleFile).map((row) => ({ label: page, ...row })));
    const fileKey = ({ caption, context, url }: (typeof files)[number]) => JSON.stringify([caption, context, new URL(url).pathname.split("/").at(-1)]);
    const correct = new Map(files.filter(({ status, type }) => status >= 200 && status < 300 && !/text\/html/i.test(type)).map((file) => [fileKey(file), file]));
    const differing = files.flatMap((actual) => {
      const alternative = correct.get(fileKey(actual));
      return actual.status === 404 && alternative && actual.url !== alternative.url
        ? [{ pages: [...new Set([actual.label, alternative.label])], actual, alternative }] : [];
    });
    if (differing.length) sources.push({ ref: "linkedFileResponseComparison", data: compact(differing, 24) });
    const contexts = (extra?.browser ?? []).flatMap((entry) => "linkContexts" in entry && entry.linkContexts
      ? [{ page: entry.page, ...entry.linkContexts }] : []);
    const repeatedNames = contexts.flatMap(({ page, repeatedNames }) => (repeatedNames ?? []).map((row) => ({ page, ...row })));
    if (repeatedNames.length) sources.push({ ref: "repeatedLinkNamesAcrossRegions", data: sampleAcrossPlaces(repeatedNames, 36) });
    const table = contexts.flatMap(({ page, table }) => table.map((link) => ({ page, ...link })));
    const sameName = contexts.flatMap(({ page, differentDestinations }) => differentDestinations.map((link) => ({ page, ...link })));
    const different = sameName.filter(({ textBlock, description, labelledBy }) => !textBlock && !description.length && !labelledBy.length);
    if (table.length || different.length) sources.push({ ref: "linkPurposeContexts", data: { table, differentDestinations: different.slice(0, 100), total: sameName.length } });
  }
  if (browserProbes.length > 0 && procedure.id === "1.4.4") {
    type Reading = Awaited<ReturnType<typeof zoomedControls>>[number];
    type NarrowReading = { width: number; zoomWidth: number; base: unknown; zoom: unknown; largerFont: unknown };
    const rows = browserProbes as { page: string; resized?: unknown[]; baseText?: unknown[]; textOnly?: unknown[]; mobileText?: NarrowReading; mobileText360?: NarrowReading }[];
    sources.push({ ref: "zoomedControlText", data: compact(rows.filter(({ resized, mobileText }) => [resized, mobileText?.zoom].some((value) => Array.isArray(value) && value.length > 0)).map(({ page, resized, baseText, textOnly, mobileText }) => ({ page, resized, baseText, textOnly, mobileText })), 35) });
    const narrow = rows.flatMap(({ page, mobileText, mobileText360 }) => [mobileText360, mobileText].flatMap((mobileText) => {
      if (!mobileText || !Array.isArray(mobileText.zoom)) return [];
      const read = (items: unknown, target: Reading): Reading | undefined => Array.isArray(items)
        ? (items as Reading[]).find(({ text, html }) => text === target.text && html === target.html) : undefined;
      const effects = (reading?: Reading) => reading ? { font: reading.font, clippedBy: reading.clipping, beyond: reading.beyond.map((box) => ({
        left: Math.round(Math.max(0, reading.box.left - box.left)), right: Math.round(Math.max(0, box.right - reading.box.right)),
        above: Math.round(Math.max(0, reading.box.top - box.top)), below: Math.round(Math.max(0, box.bottom - reading.box.bottom)),
      })) } : null;
      return (mobileText.zoom as Reading[]).flatMap((zoom) => {
        const base = read(mobileText.base, zoom);
        if (base?.clipping || base?.beyond.length) return [];
        const largerFont = read(mobileText.largerFont, zoom);
        const strong = (largerFont?.clipping && !/nav/i.test(largerFont.clipping.className)) || zoom.beyond.length;
        if (!strong) return [];
        return [{ page, width: mobileText.width, zoomWidth: mobileText.zoomWidth, text: zoom.text, markup: zoom.html,
          disabled: zoom.disabled, color: zoom.color, background: zoom.background, enclosingBackground: zoom.enclosingBackground,
          base: effects(base), at200: effects(zoom), largerFont: effects(largerFont) }];
      });
    }));
    if (narrow.length) sources.push({ ref: "narrowZoomComparisons", data: compact(narrow, 26) });
  }
  if (procedure.id === "1.4.4") {
    const data = (extra?.browser ?? []).flatMap((entry) => "zoomedText" in entry && entry.zoomedText ? [{ page: entry.page, reading: entry.zoomedText }] : []);
    if (data.length) sources.push({ ref: "newTextClippingAtZoom", data: compact(data, 24) });
    const changed = (extra?.browser ?? []).flatMap((entry) => {
      if (!("interactions" in entry) || !entry.interactions || "error" in entry.interactions) return [];
      const { choiceResize, searches } = entry.interactions;
      return [...(choiceResize ?? []).map(({ action, url, reading }) => ({ page: entry.page, state: action.label, url, reading })),
        ...searches.flatMap(({ term, after, zoomedText }) => zoomedText ? [{ page: entry.page, state: term, url: after.url, reading: zoomedText }] : [])];
    });
    if (changed.length) sources.push({ ref: "textZoomInResults", data: compact(changed, 24) });
    const cards = [...data.map((entry) => ({ ...entry, state: "begintoestand" })), ...changed].flatMap(({ page, state, reading }) =>
      (reading?.candidates ?? []).flatMap(({ path, tag, text, clippingAtDefault, textCut, clippingWithStandardFontDoubled, cardAtZoom, cardWithLargerFont, detailReading }) => {
        const alreadyHidden = clippingAtDefault?.hiddenCharacters ?? 0;
        return tag === "p" && path.some((selector) => /\barticle\b/.test(selector)) && (textCut?.hiddenCharacters ?? 0) > alreadyHidden
          && (clippingWithStandardFontDoubled?.hiddenCharacters ?? 0) > alreadyHidden
          ? [{ page, state, path, text, alreadyHidden, hiddenAfterZoom: textCut?.hiddenCharacters, hiddenAfterLargerText: clippingWithStandardFontDoubled?.hiddenCharacters, cardAtZoom, cardWithLargerFont, detailReading }] : [];
      }));
    if (cards.length) sources.push({ ref: "resultCardTextClipping", data: compact(cards, 26) });
  }
  if (["2.2.2", "2.3.1"].includes(procedure.id)) {
    const measured = browserProbes.flatMap((entry) => {
      const { page, motionReading } = entriesOf(entry);
      return motionReading ? [{ page, motionReading }] : [];
    });
    if (measured.length) sources.push({ ref: "motionReadings", data: measured });
    const states = (run.siteStates?.states ?? []).flatMap(({ id, url, reached, viewport }) => {
      const page = run.pages.find(({ item }) => item.url === url)?.label;
      const motion = run.stateEvidence?.[id]?.motion;
      return reached && page && motion ? [{ page, state: id, viewport, ...motion }] : [];
    });
    if (states.length) sources.push({ ref: "openedStateMotion", data: states });
  }
  if (["3.1.1", "4.1.1"].includes(procedure.id)) {
    const responses = new Map(run.inventory.pages.map((item) => [item.url, item]));
    const pages = run.pages.map(({ label, item, facts }) => {
      const response = responses.get(item.url);
      return { page: label, status: response?.status ?? null, contentType: response?.contentType ?? null, renderedElements: facts.counts.elements ?? null };
    });
    if (pages.some(({ contentType }) => contentType)) sources.push({ ref: "serverContentTypes", data: pages });
    if (procedure.id === "3.1.1") {
      const plain = run.pages.flatMap(({ label: page, item, facts }) => {
        const response = responses.get(item.url);
        return response?.contentType?.startsWith("text/plain") && facts.mainText.trim()
          ? [{ page, status: response.status, mediaType: response.contentType, contentLanguage: response.contentLanguage,
            documentLanguage: facts.lang, text: facts.mainText.trim().slice(0, 360) }] : [];
      });
      if (plain.length) sources.push({ ref: "plainTextPageLanguages", data: plain });
    }
    if (procedure.id === "4.1.1") {
      const formats = pages.map(({ page, status, contentType, renderedElements }) => {
        const type = contentType?.split(";")[0]?.trim().toLowerCase() ?? "";
        const htmlOrXml = /^(?:text\/html|(?:application|text)\/xml|[\w.+-]+\/[\w.+-]+\+xml)$/.test(type);
        const data = /^(?:text\/(?:plain|csv|turtle)|application\/(?:json|ld\+json|sparql-results\+json|n-triples|n-quads|trig))$/.test(type);
        return { page, type, status, category: status !== null && typeof renderedElements === "number" && renderedElements > 0
          ? htmlOrXml ? "markup" : data ? "data" : null : null };
      });
      const missingPages = run.sample.items.length - pages.length;
      const markdown = (run.documents ?? []).filter(({ facts }) => facts?.plain?.format === "markdown").map(({ label }) => label);
      const unavailableDocuments = (run.documents ?? []).filter(({ facts }) => facts?.status !== "read").map(({ label }) => label);
      sources.push({ ref: "parsingFormats", data: { formats, missingPages, markdown, unavailableDocuments } });
    }
    const formDocuments = (run.states?.formErrors ?? []).flatMap(({ page, form, attempts }) => attempts.flatMap((attempt) => {
      const { input, urlAfterSubmit, documentAfterSubmit, newVisibleMessages } = attempt;
      return attempt.navigated && !attempt.requestBlocked && documentAfterSubmit && documentAfterSubmit.status !== null
        ? [{ page, form, input, urlAfterSubmit, ...documentAfterSubmit, text: newVisibleMessages.slice(0, 3) }] : [];
    }));
    if (procedure.id === "3.1.1" && formDocuments.length) sources.push({ ref: "formDocumentLanguages", data: compact(formDocuments, 28) });
  }
  if (["2.4.3", "2.4.11"].includes(procedure.id) && focusEvidence) {
    const { header, ...readings } = focusEvidence as {
      header?: { page: string; width: number; positions: unknown; error?: string; forward?: CoverWalk; backward?: CoverWalk | null }[];
      backward?: { page: string; width: number; focusFrom: unknown; walk?: CoverWalk }[];
      escaped?: unknown;
      blockerFocus?: { page: string; width: number; blocker: string; coverage: Awaited<ReturnType<typeof import("./fast-focus-evidence.ts").tabUnderOverlay>>; screenshot?: string }[];
    };
    if (procedure.id === "2.4.3") sources.push({ ref: "focusObscurationReadings", data: readings });
    if (procedure.id === "2.4.11") {
      const summarize = (walk: CoverWalk | null | undefined) => walk ? {
        key: walk.key, from: walk.from, outcome: walk.outcome, reached: walk.stops.length,
        headerStops: walk.stops.filter(({ insideHeader, region }) => insideHeader ?? /^(nav|header|banner)/.test(region ?? "")).length,
        last: walk.stops.at(-1)?.where ?? null, lastRegion: walk.stops.at(-1)?.region ?? null,
        covered: walk.stops.filter(({ coveredBy, inViewport }) => coveredBy || !inViewport),
      } : null;
      sources.push({ ref: "focusObscurationReadings", data: { ...readings, backward: readings.backward?.map(({ walk, ...entry }) => ({ ...entry, walk: summarize(walk) })) } });
      const covered = (readings.blockerFocus ?? []).flatMap(({ page, width, blocker, coverage, screenshot }) => coverage.target ? [{
        page, width, blocker, tabStops: coverage.tabStops, target: coverage.target.text, path: coverage.target.path, points: coverage.target.coveredPoints,
        margin: coverage.target.margin, screenshot,
      }] : []);
      if (covered.length) sources.push({ ref: "focusBehindOpenBlockers", data: compact(covered, 40) });
      const order = (run.siteStates?.states ?? []).flatMap(({ id, kind, modelId, url, reached, viewport }) => {
        if (kind !== "blocker" || !reached) return [];
        const page = run.pages.find(({ item }) => item.url === url)?.label;
        const selector = run.siteModel?.blockers?.find(({ id }) => id === modelId)?.postcondition.selector;
        const walk = run.stateEvidence?.[id]?.tabwalk;
        if (!page || !selector || !walk) return [];
        const inBlocker = (stop: typeof walk.stops[number]) => stop.path.some((part) => part === selector || part.startsWith(`${selector} > `));
        const first = walk.stops.findIndex(inBlocker);
        if (first < 1) return [];
        return [{ page, blocker: modelId, selector, viewport, state: id, before: first,
          lastOutsideBeforeBlocker: walk.stops[first - 1]?.text, firstInside: walk.stops[first]?.index,
          blockerStops: walk.stops.slice(first).filter(inBlocker).map(({ index, text }) => ({ index, text })),
          endsWithBlocker: walk.stops.slice(first).every(inBlocker), outcome: walk.outcome }];
      });
      if (order.length) sources.push({ ref: "openBlockerTabOrder", data: compact(order, 25) });
      if (header?.length) sources.push({ ref: "headerFocusTransitions", data: header.map(({ forward, backward, ...entry }) => ({ ...entry, forward: summarize(forward), backward: summarize(backward) })) });
      const repeated = Array.isArray(readings.escaped) ? readings.escaped.flatMap((entry) => {
        const { page, state, selector, recordedFocusStops } = entriesOf(entry);
        return recordedFocusStops ? [{ page, state, selector, recordedFocusStops }] : [];
      }) : [];
      if (repeated.length) sources.push({ ref: "repeatedCoveredFocus", data: compact(repeated, 16) });
      const fullyCovered = (readings.backward ?? []).flatMap(({ page, width, focusFrom, walk }) => (walk?.stops ?? []).flatMap(({ coverage, index, where, screenshot, text }) =>
        coverage?.opaque && coverage.boundsContained && coverage.points === coverage.overlaid ? [{ page, width, focusFrom, shiftTabs: index + 1, where, screenshot, text, coverage }] : []));
      if (fullyCovered.length) sources.push({ ref: "fullyCoveredOnReverseTab", data: compact(fullyCovered, 24) });
      const painted = (readings.backward ?? []).flatMap(({ page, width, walk }) => (walk?.stops ?? []).flatMap(({ focusPaint, index, where, coveredBy, screenshot, text }) =>
        focusPaint ? [{ page, width, shiftTabs: index + 1, where, coveredBy, screenshot, text, ...focusPaint }] : []));
      if (painted.length) sources.push({ ref: "paintedFocusUnderPointerLayers", data: compact(painted, 26) });
    }
  }
  const remeasured = replay?.criteria[procedure.id]?.filter(({ finding }) => finding);
  if (remeasured?.length) {
    const data = compact(remeasured, 36) as typeof remeasured;
    const documentRows = new Map(remeasured.flatMap(({ measured }) => measured.filter(({ command }) => command === "document").map((row) => [row.ref, row])));
    sources.push({ ref: "hermeting", data: data.map((entry) => ({ ...entry, measured: entry.measured.map((row) => documentRows.get(row.ref) ?? row) })) });
  }
  if (excerpts.length && includeDocuments) sources.push({ ref: "documentText", data: excerpts });
  if (visual?.items.length && ["1.1.1", "1.3.1", "1.3.2", "1.3.3", "1.4.1", "1.4.5"].includes(procedure.id)) sources.push({ ref: "visualReadings", data: compact(visual.items, extended ? 52 : 25) });
  if (extended && procedure.id === "1.1.1") {
    const images = run.pages.flatMap(({ label, facts }) => {
      const candidates = facts.images.filter(({ tag, alt, visible, region, box }) => tag === "img" && !alt?.trim() && visible && region?.startsWith("main") && box.width * box.height >= 8_000);
      return candidates.length ? [{ page: label, count: candidates.length, examples: candidates.slice(0, 25).map(({ path, src, ax, box }) => ({ path: path.at(-1), src, name: ax?.name ?? null, ignored: ax?.ignored ?? null, box })) }] : [];
    });
    if (images.length) sources.push({ ref: "unnamedMainImages", data: images });
  }
  return {
    context: { ...context, legend: applicableLegend, fullInventoryCounts: run.inventory.totals, failedPages: run.collectFailed ?? [],
      ...(run.inventory.noFormSubmissions ? { formSubmissionScopeNl: "Verzenden van formulieren, inclusief GET-formulieren, valt buiten de afbakening. Vooraf zichtbare bediening en vastgelegde tussenstappen vallen binnen de afbakening." } : {}) },
    sources, scope, trimmed,
  };
}
import { open, readFile } from "node:fs/promises";
import { join } from "node:path";
