import type { PageData, StateEvidence } from "./rundata.ts";

/**
 * Every file the sweep writes for a page or for a state of the site model, with where it goes
 * afterwards. The writers in commands/collect.ts and commands/modelsweep.ts take their file names
 * from these tables, so a new measurement does not compile until it has an entry here, and an
 * entry says where the file is loaded or why it is not. The run-time half of the check, which
 * follows every field of a real run into the dossiers, is lib/evidence-use.ts.
 */
export type FileUse<Key extends string> =
  /** Loaded whole into the run data under this name. */
  | { loadedAs: Key }
  /** Loaded by lib/rundata.ts in a way of its own, described here. */
  | { loadedBy: string }
  /** Not JSON, or only referred to by path: who opens it. */
  | { pathOnly: string }
  /** Not loaded at all: why, and the issue that changes that when there is one. */
  | { notLoaded: string; issue?: number };

/** The files of a page directory itself (`pages/<slug>/`). */
export const PAGE_FILES = {
  "facts.json": { loadedAs: "facts" },
  "engines-light.json": { loadedBy: "engines.light" },
  "engines-dark.json": { loadedBy: "engines.dark" },
  "aria.yaml": { pathOnly: "the screenshots extractor names it for the judge" },
  "text.txt": { pathOnly: "the language extractor names it as the full text of the page" },
} as const satisfies Record<string, FileUse<keyof PageData>>;

export type PageFile = keyof typeof PAGE_FILES;

/** The file of a page directory itself, relative to that directory: the name, checked against the table. */
export const pageFile = (name: PageFile): string => name;

/** The probes of a page (`pages/<slug>/probes/<name>.json`), by name. */
export const PAGE_PROBES = {
  tabwalk: { loadedAs: "tabwalk" },
  "tabwalk-dark": { loadedAs: "tabwalkDark" },
  "tabwalk-narrow": { loadedAs: "tabwalkNarrow" },
  reflow: { loadedAs: "reflow" },
  zoom200: { loadedAs: "zoom200" },
  portrait: { loadedAs: "portrait" },
  textspacing: { loadedAs: "textspacing" },
  targetsize: { loadedAs: "targets" },
  skiplink: { loadedAs: "skiplink" },
  motion: { loadedAs: "motion" },
  scrollregions: { loadedAs: "scrollRegions" },
  placement: { loadedAs: "placement" },
  "named-narrow": { loadedAs: "narrow" },
  content: { loadedAs: "content" },
  media: { loadedAs: "media" },
  overlays: { loadedAs: "overlays" },
  "overlays-narrow": { notLoaded: "fixed layers in the narrow window: written, read by nothing", issue: 828 },
  smallest: { loadedAs: "smallest" },
  order: { loadedAs: "order" },
  "order-320": { loadedAs: "order320" },
  spacedtext: { loadedAs: "spacedText" },
  languages: { loadedAs: "languages" },
  timelimits: { loadedAs: "timeLimits" },
  pictures: { loadedAs: "pictures" },
  widths: { loadedAs: "widths" },
  hosts: { loadedBy: "requestedHosts, the hosts list only" },
  operables: { loadedBy: "operables, merged with operables-narrow" },
  "operables-narrow": { loadedBy: "operables, merged with operables" },
} as const satisfies Record<string, FileUse<keyof PageData>>;

export type PageProbe = keyof typeof PAGE_PROBES;

/** The file a probe of a page is written to, relative to the page directory. */
export const probeFile = (name: PageProbe): string => `probes/${name}.json`;

/**
 * The files of a state of the site model (`site-states/<id>/`), by the key under which the state
 * lists them in site-states.json. Entries with `loadedAs` are loaded by the loop in lib/rundata.ts.
 */
export const STATE_FILES = {
  screenshot: { file: "screenshot.png", use: { pathOnly: "screenshots of the states for the judge and the gate sheets" } },
  screenshotFullPage: { file: "screenshot-full.png", use: { pathOnly: "the whole page in the state, for the judge" } },
  screenshotDark: { file: "screenshot-dark.png", use: { pathOnly: "the state on the dark scheme, for the judge" } },
  overlays: { file: "overlays.json", use: { notLoaded: "summarised while measuring as largestOverlayShare in site-states.json, which the gate reads" } },
  engines: { file: "engines.json", use: { loadedBy: "engines, required for a state to count as measured" } },
  facts: { file: "facts.json", use: { loadedBy: "a hand-picked part: media, links, controls, timers, images, backgroundImages" } },
  accessibilityTree: { file: "aria.yaml", use: { pathOnly: "the accessibility tree of the state, for the judge" } },
  targets: { file: "targets.json", use: { loadedAs: "targets" } },
  contrast: { file: "contrast.json", use: { loadedBy: "contrast, required for a state to count as measured" } },
  order: { file: "order.json", use: { loadedAs: "order" } },
  text: { file: "text.txt", use: { pathOnly: "the text of the state, for the language of 3.1.2" } },
  languages: { file: "languages.json", use: { loadedAs: "languages" } },
  pictures: { file: "pictures.json", use: { loadedAs: "pictures" } },
  reflow: { file: "reflow.json", use: { notLoaded: "reflow at 320 by 256 per state: written, read by nothing", issue: 828 } },
  reflowScreenshot: { file: "reflow.png", use: { pathOnly: "goes with reflow.json" } },
  zoom200: { file: "zoom200.json", use: { notLoaded: "zoom 200% per state: written, read by nothing", issue: 828 } },
  zoom200Screenshot: { file: "zoom200.png", use: { pathOnly: "goes with zoom200.json" } },
  tabwalk: { file: "tabwalk.json", use: { loadedAs: "tabwalk" } },
  timeLimits: { file: "timelimits.json", use: { loadedAs: "timeLimits" } },
  textSpacing: { file: "textspacing.json", use: { loadedAs: "textSpacing" } },
  textSpacingScreenshot: { file: "textspacing.png", use: { pathOnly: "goes with textspacing.json" } },
  focusCovered: { file: "focus-covered.json", use: { loadedAs: "focusCovered" } },
  timeLimitsAfterSubmit: { file: "timelimits-after-submit.json", use: { loadedAs: "timeLimitsAfterSubmit" } },
  contrastDark: { file: "contrast-dark.json", use: { loadedAs: "contrastDark" } },
} as const satisfies Record<string, { file: string; use: FileUse<keyof StateEvidence> }>;

export type StateFile = keyof typeof STATE_FILES;

/** The files of a state that lib/rundata.ts loads whole, as [key in site-states.json, key in StateEvidence]. */
export const STATE_FILES_LOADED: [StateFile, keyof StateEvidence][] = Object.entries(STATE_FILES).flatMap(([key, entry]) => ("loadedAs" in entry.use ? [[key as StateFile, entry.use.loadedAs]] : []));
