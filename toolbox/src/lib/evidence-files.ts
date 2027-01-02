import { join } from "node:path";
import { writeJson } from "./canonical.ts";
import type { PageData, StateEvidence } from "./rundata.ts";

/**
 * Every file the sweep writes as evidence, with where it goes afterwards. The writers take their
 * file names from these tables and write through `writeEvidence`, so a new measurement does not
 * compile until it has an entry here, and an entry says where the file is loaded or why it is not.
 * The run-time half of the check, which follows every field of a real run into the dossiers, is
 * lib/evidence-use.ts; every JSON file of a run that is not evidence is on BOOKKEEPING below.
 */
export type FileUse<Key extends string> =
  /** Loaded whole into the run data under this name. `required`: loading fails without it; `orNull`: null without it. */
  | { loadedAs: Key; required?: true; orNull?: true }
  /** Loaded by lib/rundata.ts in a way of its own, described here. */
  | { loadedBy: string }
  /** Not JSON, or only referred to by path: who opens it. */
  | { pathOnly: string }
  /** Not loaded at all: why, and the issue that changes that when there is one. */
  | { notLoaded: string; issue?: number };

export interface EvidenceEntry<Key extends string> {
  file: string;
  use: FileUse<Key>;
}

/** The files of a page directory itself (`pages/<slug>/`). */
export const PAGE_FILES = {
  facts: { file: "facts.json", use: { loadedBy: "facts; a page whose facts hold collectError is left out and named in collectFailed" } },
  enginesLight: { file: "engines-light.json", use: { loadedBy: "engines.light" } },
  enginesDark: { file: "engines-dark.json", use: { loadedBy: "engines.dark" } },
  accessibilityTree: { file: "aria.yaml", use: { pathOnly: "the screenshots extractor names it for the judge" } },
  text: { file: "text.txt", use: { pathOnly: "the language extractor names it as the full text of the page" } },
} as const satisfies Record<string, EvidenceEntry<keyof PageData>>;

/** The probes of a page (`pages/<slug>/probes/<name>.json`). The loop in lib/rundata.ts loads every entry with `loadedAs`. */
export const PAGE_PROBES = {
  tabwalk: { file: "probes/tabwalk.json", use: { loadedAs: "tabwalk", required: true } },
  "tabwalk-dark": { file: "probes/tabwalk-dark.json", use: { loadedAs: "tabwalkDark", orNull: true } },
  "tabwalk-narrow": { file: "probes/tabwalk-narrow.json", use: { loadedAs: "tabwalkNarrow" } },
  reflow: { file: "probes/reflow.json", use: { loadedAs: "reflow", required: true } },
  zoom200: { file: "probes/zoom200.json", use: { loadedAs: "zoom200", required: true } },
  portrait: { file: "probes/portrait.json", use: { loadedAs: "portrait", required: true } },
  textspacing: { file: "probes/textspacing.json", use: { loadedAs: "textspacing", required: true } },
  targetsize: { file: "probes/targetsize.json", use: { loadedAs: "targets", required: true } },
  skiplink: { file: "probes/skiplink.json", use: { loadedAs: "skiplink", required: true } },
  motion: { file: "probes/motion.json", use: { loadedAs: "motion", required: true } },
  scrollregions: { file: "probes/scrollregions.json", use: { loadedAs: "scrollRegions", required: true } },
  placement: { file: "probes/placement.json", use: { loadedAs: "placement" } },
  "named-narrow": { file: "probes/named-narrow.json", use: { loadedAs: "narrow" } },
  content: { file: "probes/content.json", use: { loadedAs: "content" } },
  media: { file: "probes/media.json", use: { loadedAs: "media" } },
  overlays: { file: "probes/overlays.json", use: { loadedAs: "overlays" } },
  "overlays-narrow": { file: "probes/overlays-narrow.json", use: { loadedAs: "overlaysNarrow" } },
  smallest: { file: "probes/smallest.json", use: { loadedAs: "smallest" } },
  order: { file: "probes/order.json", use: { loadedAs: "order" } },
  "order-320": { file: "probes/order-320.json", use: { loadedAs: "order320" } },
  spacedtext: { file: "probes/spacedtext.json", use: { loadedAs: "spacedText" } },
  languages: { file: "probes/languages.json", use: { loadedAs: "languages" } },
  timelimits: { file: "probes/timelimits.json", use: { loadedAs: "timeLimits" } },
  textscaling: { file: "probes/textscaling.json", use: { loadedAs: "textScaling" } },
  colouronly: { file: "probes/colouronly.json", use: { loadedAs: "colourOnly" } },
  paste: { file: "probes/paste.json", use: { loadedAs: "paste" } },
  pictures: { file: "probes/pictures.json", use: { loadedAs: "pictures" } },
  widths: { file: "probes/widths.json", use: { loadedAs: "widths" } },
  notloaded: { file: "probes/notloaded.json", use: { loadedAs: "partsNotLoaded" } },
  hosts: { file: "probes/hosts.json", use: { loadedBy: "requestedHosts, the hosts list only" } },
  operables: { file: "probes/operables.json", use: { loadedBy: "operables, merged with operables-narrow" } },
  "operables-narrow": { file: "probes/operables-narrow.json", use: { loadedBy: "operables, merged with operables" } },
} as const satisfies Record<string, EvidenceEntry<keyof PageData>>;

export type PageProbe = keyof typeof PAGE_PROBES;

/**
 * The files of a state of the site model (`site-states/<id>/`), by the key under which the state
 * lists them in site-states.json. Entries with `loadedAs` are loaded by the loop in lib/rundata.ts.
 */
export const STATE_FILES = {
  screenshot: { file: "screenshot.png", use: { pathOnly: "screenshots of the states for the judge and the gate sheets" } },
  screenshotFullPage: { file: "screenshot-full.png", use: { pathOnly: "the whole page in the state, for the judge" } },
  screenshotDark: { file: "screenshot-dark.png", use: { pathOnly: "the state on the dark scheme, for the judge" } },
  screenshotRegion: { file: "screenshot-region.png", use: { pathOnly: "what the recipe changed when it is taller than the window, for the gate sheets" } },
  overlays: { file: "overlays.json", use: { loadedAs: "overlays" } },
  engines: { file: "engines.json", use: { loadedBy: "engines, required for a state to count as measured" } },
  facts: { file: "facts.json", use: { loadedBy: "facts, whole; media, counts and iframes also apart" } },
  accessibilityTree: { file: "aria.yaml", use: { pathOnly: "the accessibility tree of the state, for the judge" } },
  targets: { file: "targets.json", use: { loadedAs: "targets" } },
  contrast: { file: "contrast.json", use: { loadedBy: "contrast, required for a state to count as measured" } },
  order: { file: "order.json", use: { loadedAs: "order" } },
  text: { file: "text.txt", use: { pathOnly: "the text of the state, for the language of 3.1.2" } },
  languages: { file: "languages.json", use: { loadedAs: "languages" } },
  pictures: { file: "pictures.json", use: { loadedAs: "pictures" } },
  reflow: { file: "reflow.json", use: { loadedAs: "reflow" } },
  reflowScreenshot: { file: "reflow.png", use: { pathOnly: "goes with reflow.json" } },
  zoom200: { file: "zoom200.json", use: { loadedAs: "zoom200" } },
  zoom200Screenshot: { file: "zoom200.png", use: { pathOnly: "goes with zoom200.json" } },
  tabwalk: { file: "tabwalk.json", use: { loadedAs: "tabwalk" } },
  timeLimits: { file: "timelimits.json", use: { loadedAs: "timeLimits" } },
  textSpacing: { file: "textspacing.json", use: { loadedAs: "textSpacing" } },
  textSpacingScreenshot: { file: "textspacing.png", use: { pathOnly: "goes with textspacing.json" } },
  textScaling: { file: "textscaling.json", use: { loadedAs: "textScaling" } },
  textScalingScreenshot: { file: "textscaling.png", use: { pathOnly: "goes with textscaling.json" } },
  colourOnly: { file: "colouronly.json", use: { loadedAs: "colourOnly" } },
  paste: { file: "paste.json", use: { loadedAs: "paste" } },
  focusCovered: { file: "focus-covered.json", use: { loadedAs: "focusCovered" } },
  chosenOption: { file: "chosen-option.json", use: { loadedAs: "chosenOption" } },
  chosenOptionPicture: { file: "chosen-option.png", use: { pathOnly: "goes with chosen-option.json" } },
  chosenOptionPictureDark: { file: "chosen-option-dark.png", use: { pathOnly: "goes with chosen-option.json" } },
  timeLimitsAfterSubmit: { file: "timelimits-after-submit.json", use: { loadedAs: "timeLimitsAfterSubmit" } },
  contrastDark: { file: "contrast-dark.json", use: { loadedAs: "contrastDark" } },
} as const satisfies Record<string, EvidenceEntry<keyof StateEvidence>>;

export type StateFile = keyof typeof STATE_FILES;

/** The evidence files of the run as a whole, and of a document (`documents/<slug>/`). */
export const RUN_FILES = {
  states: { file: "states.json", use: { loadedBy: "states" } },
  contrast: { file: "contrast.json", use: { loadedBy: "contrast" } },
  siteStates: { file: "site-states.json", use: { loadedBy: "siteStates, and the files of each state through STATE_FILES" } },
  documentsBlocked: { file: "documents/blocked.json", use: { notLoaded: "requests the documents step held back; the manifest of the step counts them" } },
  mediaListened: { file: "media/listened.json", use: { loadedBy: "listened" } },
  mediaBlocked: { file: "media/blocked.json", use: { notLoaded: "requests listening to audio and video held back; the rows of media/listened.json say per file what was not read" } },
} as const satisfies Record<string, EvidenceEntry<string>>;

/** The files of one audio or video file the sweep listened to (`media/<number>-<hash>/`). */
export const MEDIA_FILES = {
  listen: { file: "listen.json", use: { pathOnly: "its row in media/listened.json names it as the result" } },
} as const satisfies Record<string, EvidenceEntry<string>>;

export const DOCUMENT_FILES = {
  facts: { file: "facts.json", use: { loadedBy: "documents[].facts" } },
} as const satisfies Record<string, EvidenceEntry<string>>;

/** The files of a state that lib/rundata.ts loads whole, as [key in site-states.json, key in StateEvidence]. */
export const STATE_FILES_LOADED: [StateFile, keyof StateEvidence][] = Object.entries(STATE_FILES).flatMap(([key, entry]) => ("loadedAs" in entry.use ? [[key as StateFile, entry.use.loadedAs]] : []));

/** The probes of a page that lib/rundata.ts loads whole. */
export const PAGE_PROBES_LOADED: { probe: PageProbe; as: keyof PageData; required: boolean; orNull: boolean }[] = Object.entries(PAGE_PROBES).flatMap(([probe, entry]) =>
  "loadedAs" in entry.use ? [{ probe: probe as PageProbe, as: entry.use.loadedAs, required: "required" in entry.use, orNull: "orNull" in entry.use }] : [],
);

/** The one way to write an evidence file: `dir` is the directory the table is relative to (the run, a page, a state or a document). */
export function writeEvidence<Table extends Record<string, EvidenceEntry<string>>>(dir: string, table: Table, key: keyof Table & string, value: unknown): Promise<string> {
  return writeJson(join(dir, table[key]!.file), value);
}

/** The path of an evidence file in its directory, for reading and for files that are not JSON. */
export function evidencePath<Table extends Record<string, EvidenceEntry<string>>>(dir: string, table: Table, key: keyof Table & string): string {
  return join(dir, table[key]!.file);
}

/**
 * Every JSON file of a run that is not evidence, as a pattern on its path in the run, with why.
 * A JSON file that matches none of these is evidence: lib/evidence-use.ts follows its fields.
 */
export const BOOKKEEPING: [RegExp, string][] = [
  [/(^|\/)[^/]+\.stamp\.json$/, "stamps that say whether a step may reuse what it measured before"],
  [/^(inventory|inventory-progress|sample|manifest|site|site-check|collect|evaluation|samenvatting|evidence-index|fixed-reads-extra|secrets|login-session|idle-session|session-watch|session-daemon|blockades|gate|quick|variant)\.json$/, "the run itself: what was found and chosen, the steps, the login, the scope, the gate and the outcome"],
  [/^recipes\/[^/]+\.json$/, "the recipes of the explorer; the gate reads which elements their steps operate"],
  [/^(tasks|verdicts|gate|report|werk|explore|rondgang|observations|session-watch|besluiten|quick)\//, "what the agents, the gate and the report make from the evidence"],
];

/** Why a file of a run is not evidence; null when it is. */
export function bookkeeping(path: string): string | null {
  return BOOKKEEPING.find(([pattern]) => pattern.test(path))?.[1] ?? null;
}
