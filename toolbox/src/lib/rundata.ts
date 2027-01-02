import type { PartsNotLoaded } from "../instruments/notloaded.ts";
import type { FrameListeners, FrameNotInspected } from "../instruments/facts.ts";
import type { ScreenshotClip } from "../browser/screenshot.ts";
import type { MediaReport } from "../instruments/media.ts";
import type { ContentInventory, SpacingControls, TextUnderFixedLayers } from "../instruments/overflow.ts";
import type { CoverWalk } from "../instruments/keyboard.ts";
import type { LanguagesFound } from "../instruments/languages.ts";
import type { ColourOnlyReport } from "../instruments/colouronly.ts";
import type { OrderReport } from "../instruments/order.ts";
import type { PictureReport } from "../instruments/pictures.ts";
import type { BetweenWidths } from "../instruments/widths.ts";
import type { TextScaling } from "../instruments/textsize.ts";
import type { Target } from "../instruments/target.ts";
import type { SpokenByItself } from "../instruments/methods/speech.ts";
import type { Change } from "../instruments/change.ts";
import type { AfterSubmit, TimeLimitProbe, WatchState } from "./timelimits.ts";
import type { PasteProbe } from "../instruments/paste.ts";
import type { ClipboardWrite } from "../browser/clipboard.ts";
import type { Placement } from "../browser/session.ts";
import type { Missed } from "./sweepstamp.ts";
import { loginForRun, type LoginMark } from "./login.ts";
import { readsForRun, type ReadRequest } from "./reads.ts";
import { sendRefusalsForRun, type SendRefusal, type SentWrite } from "./sendrefusals.ts";
import { writesForRun, writesSentForRun, type WritePermission } from "./writes.ts";
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { framesNotRead, mergeWidths, type OperableGroup, type RecipeSteps } from "./operables.ts";
import type { Inventory } from "../commands/inventory.ts";
import type { Sample, SampleItem } from "../commands/sample.ts";
import { pageLabels, readJson } from "./canonical.ts";
import { evidencePath, PAGE_FILES, PAGE_PROBES, PAGE_PROBES_LOADED, RUN_FILES, STATE_FILES_LOADED, type PageProbe } from "./evidence-files.ts";
import { loadDocuments, type DocumentData } from "./documents.ts";
import type { PageContrast } from "../commands/contrast.ts";
import type { ControlContrast, GraphicContrast, ShapeContrast } from "../instruments/contrast.ts";

/** What was measured in one captured state of the site model. */
/** One element a skip link can point at, and whether it can take focus at all. */
export type SkipLinkElement = { tag: string; id: string | null; path: string[]; rendered: boolean; tabindex: string | null };
/** Where a skip link points: the element its href names (or that the id is missing), and the element after it in the code. */
export interface SkipLinkAim {
  href: string | null;
  target: SkipLinkElement | { missing: string } | null;
  following: SkipLinkElement | null;
}

export interface StateEvidence {
  /** Audio and video as they were in this state. Absent in older runs. */
  media?: MediaReport;
  engines: EngineRun;
  contrast: Pick<PageContrast, "measurements" | "controls" | "graphics">;
  /** The same on the dark scheme, for which the state was opened again. Absent for a blocker and in older runs. */
  contrastDark?: Pick<PageContrast, "measurements" | "controls" | "graphics">;
  /** Size of every control in this state. Absent in older runs. */
  targets?: PageData["targets"];
  /** The wider text spacing, in force before the state was opened. Absent in older runs, where it was applied afterwards. */
  textSpacing?: Partial<PageData["textspacing"]> & { appliedBeforeOpening?: boolean; reachedWithSpacing?: boolean; reasonNl?: string | null; stateStillReachedAfterwards?: boolean | null };
  /** Only the text larger (the default font size doubled) in the window of this state, against the state at the default size (1.4.4). Absent in older runs. */
  textScaling?: (TextScaling & { viewport?: { width: number; height: number }; stateStillReachedAfterwards?: boolean | null }) | { viewport?: { width: number; height: number }; failedNl: string };
  /**
   * Everything the in-page library recorded in this state, as on a page: headings, structure, landmarks,
   * links, controls, clickables, images, tables, language parts, frames, listeners and the timers counted
   * from the load of the page until the state was open (what a step of the recipe started is among them).
   * Absent in older runs and for a state without facts.
   */
  facts?: Facts;
  /** Every timer with what it did, the meta refreshes, cookies and stored values in this state (2.2.1). Absent in older runs. */
  timeLimits?: TimeLimitProbe;
  /** For a state whose recipe fills in a form and does not send it: the form sent, and the timers that started then (2.2.1). Absent otherwise and in older runs. */
  timeLimitsAfterSubmit?: AfterSubmit;
  /** The test value pasted into every password field and field for a one-time code in this state (3.3.8). Absent in older runs. */
  paste?: PasteProbe;
  /** The order of the code against the order on screen in this state. */
  order?: OrderReport;
  /** Every picture in this state with what text recognition read in it. Absent in older runs. */
  pictures?: PictureReport;
  /** The language of the text alternatives, names and visible text in this state. Absent in older runs. */
  languages?: LanguagesFound;
  /** Repeated items and icons in this state that differ only in colour (1.4.1). Absent in older runs. */
  colourOnly?: ColourOnlyReport;
  /**
   * The Tab walk forward from where focus was after opening. `completedBy` and whether the state held before and after
   * the walk are absent in older runs.
   */
  tabwalk?: StateTabWalk & Pick<PageData["tabwalk"], "stopCount" | "stops" | "initialFocus" | "focusThrownAwayBy" | "wayOut">;
  /** Whether the state still held after the measurement at half the window size, which ran just before the Tab walk. For older runs, whose walk does not say so itself. */
  heldAfterZoom200?: boolean | null;
  /** Walks back with Shift+Tab and along with the arrow keys, with what lay over each stop. Absent in older runs. */
  /** The choice the arrow keys go to in a list that is open in this state, and the contrast of its text, per colour scheme (1.4.3). Absent without an open list and in older runs. */
  chosenOption?: { measured: ChosenOption[] };
  focusCovered?: { walks: CoverWalk[]; stateStillReachedAfterwards?: boolean | null };
  /** What the facts counted in this state (forms, video, password fields...), for applicability. Absent in older runs. */
  counts?: Facts["counts"];
  /** The embedded windows in this state, to name what an iframe in `counts` is. Absent in older runs. */
  iframes?: Facts["iframes"];
  /** The state at 320 by 256 pixels, as the pages are (1.4.10). Absent in older runs. */
  reflow?: OverflowProbe & { stateStillReachedAfterwards?: boolean | null; /** Whether the state still held at the small size itself; absent in older runs. */ stateStillReachedAtSize?: boolean | null };
  /** The state in a window of half the width and height, as at 200% zoom (1.4.4). Absent in older runs. */
  zoom200?: OverflowProbe & { stateStillReachedAfterwards?: boolean | null; /** Whether the state still held at the small size itself; absent in older runs. */ stateStillReachedAtSize?: boolean | null };
  /** Fixed and sticky elements in this state, with what of the page lies under them. */
  overlays?: Overlay[];
}
import type { ChosenOption } from "../instruments/chosen-option.ts";
import type { MuchRead } from "./statusmessages.ts";
import type { SiteStates } from "../commands/modelsweep.ts";
import type { Listened } from "../commands/listen-media.ts";
import type { Overlay } from "../session/recipe.ts";
import { readBlockades, type BlockadeEntry } from "../session/blockade.ts";
import type { StateTabWalk } from "./element-identity.ts";
import type { EngineRun } from "./engines.ts";
import type { NotMeasured } from "./not-measured.ts";
import { readSiteModel, siteModelRefusal, type SiteModel } from "./sitemodel.ts";

export interface AxInfo {
  role: string | null;
  name: string | null;
  description: string | null;
  ignored: boolean;
  properties: Record<string, unknown>;
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** One element as recorded by the in-page library, plus what the accessibility tree says about it. */
export interface Element {
  tag: string;
  path: string[];
  box: Box;
  visible: boolean;
  text: string;
  region: string | null;
  roleAttr: string | null;
  ariaLabel: string | null;
  /** What names an element without text of its own in the DOM: aria-labelledby, title, the alt or label of an icon inside it. Absent when it has none, and in older runs. */
  domLabel?: string;
  ariaHidden: boolean;
  lang: string | null;
  ax?: AxInfo | null;
  [key: string]: unknown;
}

/** A visible element that responds to a click but is not a control (a div with a click handler, an anchor without href). */
export interface Clickable extends Element {
  /** Why it counts as clickable: "click-listener", "onclick", a data attribute, "cursor: pointer", "a-without-href". */
  signals: string[];
  html: string;
  tabindex: string | null;
  focusable: boolean;
}

/** A heading as the structure candidates refer to it. */
export interface HeadingRef {
  tag: string;
  path: string[];
  text: string;
  level: number | null;
  region: string | null;
}

/** Places where the markup may say something else than the page shows; candidates, not findings. */
export interface StructureCandidates {
  beforeHeading: (HeadingRef & { before: string[]; block: string[] })[];
  headingsWithoutContent: (HeadingRef & { nextHeading: string | null; controlsAfter: string[]; before: string[] })[];
  cardTitlesAtSectionLevel: (HeadingRef & { sectionHeading: string; card: string[] })[];
  boldLeads: { tag: string; path: string[]; region: string | null; text: string; kind: "lead-and-break" | "whole-paragraph" | "styled-block"; followedBy: string }[];
  dashLines: { tag: string; path: string[]; region: string | null; text: string; lines: string[]; lineCount: number }[];
}

/** How a hidden input's visible stand-in is drawn: a pseudo-element of its label. Colours are [r, g, b, alpha]. */
export interface DrawnBox {
  pseudo: string;
  width: string;
  height: string;
  borderStyle: string;
  borderWidth: string;
  borderColour: [number, number, number, number];
  background: [number, number, number, number];
}

/** A fieldset, group or radiogroup around a radio button, with what the browser gives assistive technology. `unknown`: the tree did not give it, as behind an open dialog or when it could not be read, so a missing name says nothing. */
export interface ChoiceGroup {
  path: string[];
  role: string | null;
  name: string | null;
  unknown: boolean;
}

/** One part of a carousel or sliding row: its wrapper, a button, a dot, a card or what can be operated in a card. */
export interface SeriesPart {
  ref: number;
  tag: string;
  path: string[];
  roleAttr: string | null;
  roledescription: string | null;
  /** The aria-current of a dot. */
  current?: string | null;
  ax?: AxInfo | null;
}

/** A carousel or sliding row with its parts, also those out of view (`seriesParts` in the in-page library). At most 15 dots and cards are listed; the counts say how many there are. */
export interface Series {
  path: string[];
  /** What told that this is a series: what the code calls it, a pair of buttons for previous and next, or a row that snaps. */
  foundBy: string;
  wrappers: SeriesPart[];
  previous: SeriesPart[];
  next: SeriesPart[];
  dots: SeriesPart[];
  dotCount: number;
  others: SeriesPart[];
  cards: (SeriesPart & { inView: boolean; inside: SeriesPart[] })[];
  cardCount: number;
}

export interface Facts {
  url: string;
  title: string;
  lang: string | null;
  viewportMeta: string | null;
  mainText: string;
  headings: (Element & { level: number | null })[];
  landmarks: (Element & { inMain?: boolean })[];
  images: (Element & { alt: string | null; src: string | null; svgTitle: string | null; inInteractive: string | null; interactiveText: string; context: string })[];
  backgroundImages: Element[];
  /**
   * `sentence` is the text of the enclosing sentence-level element named in `sentenceFrom`, or null when there is none.
   * Runs from before that restriction have no `sentenceFrom`; their `sentence` is the text of the parent, whatever it is.
   */
  links: (Element & { href: string | null; target: string | null; context: string; contextFrom?: "block" | "preceding" | null; sentence: string | null; sentenceFrom?: string | null; parentTag?: string | null; coveredText?: string | null; /** The text of the list item above the one the link stands in, and the caption of the figure around it. Null when there is none, absent in older runs. */ parentItem?: string | null; figureCaption?: string | null })[];
  controls: (Element & {
    type: string | null;
    autocomplete: string | null;
    required: boolean;
    placeholder: string | null;
    disabled: boolean;
    labelText: string | null;
    inForm: boolean;
    tabindex: string | null;
    /** How an input is kept from rendering ("display: none", "visibility: hidden"); null when it is rendered. Absent in older runs. */
    hiddenBy?: string | null;
    labelVisible?: boolean;
    drawnBox?: DrawnBox[];
    /** The colour the label is painted on, for the contrast of the drawn box. */
    labelBackground?: [number, number, number, number];
    /** For a radio button: the number of the set it belongs to on this page, and the group elements around it, nearest first. Absent for other controls and in older runs. */
    choice?: { set: number; groups: ChoiceGroup[] };
  })[];
  /** Absent in runs collected before these were recorded. */
  clickables?: Clickable[];
  /** Carousels and sliding rows with their parts. */
  series?: Series[];
  structure?: StructureCandidates;
  langParts: (Element & { langValue: string })[];
  iframes: (Element & { title: string | null; src: string | null })[];
  tables: (Element & { caption: string; headerCells: number; rows: number; /** The cells of the widest row. Absent in older runs. */ columns?: number })[];
  counts: Record<string, number | string[]>;
  listeners: Record<string, Record<string, number>>;
  /** The same count for every frame on the page, read on the spot. Absent in older runs. */
  frameListeners?: FrameListeners[];
  /** Frames whose listeners could not be counted, by address. Absent in older runs. */
  framesNotInspected?: FrameNotInspected[];
  /** Audio and video in this state of the page. Absent in older runs. */
  media?: MediaReport;
  timers: { intervals: number[]; longTimeouts: number[] };
  /** What the server answered when collect loaded the page for this measurement. Absent for a window measured on the page it stands on, and in older runs. */
  status?: number;
  /** Set when the page in the default window was taller than a picture may be: its screenshots stop at `limit` CSS pixels. Absent when the whole page is in them. */
  screenshotClippedAt?: ScreenshotClip;
  /** Set when collect failed on this page, also on its second try: the first line of the error. The other files of the page are then not from this sweep. */
  collectError?: string;
  /** Stylesheets and scripts of the site that did not arrive while collect measured this page, also not when it was loaded once more. The next collect measures it again. Absent when all arrived. */
  notLoaded?: Missed[];
  /** Set with `notLoaded` when this measurement was already the one more try after an earlier one missed a file of the site: the gate makes it a limitation. */
  notLoadedAgain?: true;
}

export interface TabStop extends Element {
  index: number;
  inViewport: boolean;
  focusPixelShare: number | null;
  indicatorColour?: string | null;
  indicatorOver?: string | null;
  indicatorRatio?: number | null;
  focusScreenshot?: string;
  coveredBy: string[] | null;
  outline: string;
  href: string | null;
  /** When the stop is an embedded frame: the places inside it that focus went to before it left the frame again. */
  frameStops?: { tag: string; text: string; path: string[]; frameUrl: string }[];
  /** False when the element was not painted at the place of the screenshot clip; then nothing was measured. Absent in older runs. */
  clipVerified?: boolean;
  focusNotMeasured?: string;
  /** The element around or beside the stop that shows its focus; absent when the stop itself does. */
  indicatorOn?: string;
  /** The stop is only painted when it has focus: `focusPixelShare` is what appeared. */
  appearsOnFocus?: true;
}

export interface OverflowProbe {
  horizontalScroll: boolean;
  scrollWidth: number;
  viewportWidth: number;
  /** What there is to read, see or operate past the right edge, at most five. Absent when the page does not scroll sideways, and in older runs. */
  pastEdge?: Pick<Element, "tag" | "text" | "path">[];
  /** The same for a page that holds its content still (`overflow-x` hidden or clip): a visitor cannot scroll there, so `horizontalScroll` is false. */
  cutOffPastEdge?: Pick<Element, "tag" | "text" | "path">[];
  /** The page is wider than the window, with nothing to read, see or operate past its edge: `horizontalScroll` is false. */
  scrollsToNothing?: true;
  /** `overflowContainer` is the nearest ancestor that clips or scrolls sideways; null when none does, absent in older runs. */
  offenders: (Element & { right: number; overflowContainer?: { tag: string; path: string[]; overflowX: string; scrollWidth: number; clientWidth: number } | null })[];
  clipped: (Element & { textOverflow: string })[];
  visibleControls: string[];
  /** Clickable elements that are not a control, as visible at this window size. Absent in older runs. */
  clickables?: Clickable[];
  viewport?: { width: number; height: number };
  /** Headings, images and blocks of text as visible at this size. Absent in older runs. */
  content?: ContentInventory;
  /** Lines of text that something fixed or sticky lies over, and whether scrolling shows them. Only at 320 pixels and at 200%; absent in older runs. */
  underFixedLayers?: TextUnderFixedLayers;
}

export interface PageData {
  /** Short label used in dossiers and reports, e.g. "P07". */
  label: string;
  item: SampleItem;
  dir: string;
  /** For an embedded window: whether the sweep measured it on the page it stands on, or on its own and why. Absent for a page, and in runs from before windows were measured in place. */
  placement?: Placement;
  facts: Facts;
  /** Audio and video on the page, with the candidate controls tried on a page that was then thrown away. Absent in older runs. */
  media?: MediaReport;
  engines: Record<"light" | "dark", EngineRun>;
  tabwalk: { outcome: string; stopCount: number; stops: TabStop[]; initialFocus?: TabStop | null; /** Elements that threw focus away when they got it; the walk went on behind them. */ focusThrownAwayBy?: { where: string; tag: string; text: string; afterStop: number }[]; /** With outcome "tab-loop": the key that gets focus out of the loop Tab stays in, and where it went (null: out of the document). */ wayOut?: { key: string; to: string | null }; /** The walk back with Shift+Tab from the last stop. Absent in older runs, and after a walk that stopped halfway. */ back?: CoverWalk; arrowReach?: { from: string; key: string; reached: { tag: string; text: string; where: string; region: string | null }[] }[] };
  /** The same walk on the dark colour scheme, for the focus indicator; absent in older runs. */
  tabwalkDark: { outcome: string; stopCount: number; stops: TabStop[] } | null;
  /** The same walk in a window of 360 pixels wide; only in a run with a site model. */
  tabwalkNarrow?: { outcome: string; stopCount: number; stops: TabStop[]; wayOut?: PageData["tabwalk"]["wayOut"]; focusThrownAwayBy?: PageData["tabwalk"]["focusThrownAwayBy"] } | null;
  reflow: OverflowProbe;
  zoom200: OverflowProbe;
  portrait: OverflowProbe;
  textspacing: { shadowRootsStyled: number; clippedBefore: number; newlyClipped: Element[]; horizontalScrollAfter: boolean; /** What stands past the edge of a page that holds its content still. */ cutOffPastEdgeAfter?: Pick<Element, "tag" | "text" | "path">[]; textWithoutSpacing?: Element[]; textWithoutSpacingCount?: number; /** Controls that came and went with the wider spacing, and what a button that came showed. Absent in older runs. */ controls?: SpacingControls };
  /** Only the text larger: the default font size doubled in the default window, against the page at the default size and next to 200% zoom (1.4.4). Absent in older runs. */
  textScaling?: TextScaling | { failedNl: string };
  /** Headings, images and blocks of text in the default window. Absent in older runs. */
  content?: ContentInventory;
  /** `pinned`, `inside` and `scroll` as in instruments/target.ts; absent in older runs. */
  targets: (Element & { width: number; height: number; inlineInText: boolean } & Pick<Target, "pinned" | "inside" | "scroll">)[];
  skiplink: { isSkipLink: boolean; firstTabStop: TabStop | null; before?: { scrollY: number; hash: string }; after?: { scrollY: number; hash: string }; focusAfterActivation?: TabStop | null; nextTabStop?: TabStop | null; /** Absent in a run from before this was kept. */ aim?: SkipLinkAim | null; /** The links to a place on the page with which the page starts, the first Tab stop included, and where each points. Absent in older runs. */ leadingAnchors?: { text: string; aim: SkipLinkAim | null }[] };
  motion: { runningAnimations: number; longOrInfinite: { name: string; iterations: string; durationMs: number; target: Element | null }[]; gifImages: number; autoplayMedia: number; marqueeBlink: number; intervals: number[]; longTimeouts: number[] };
  scrollRegions: (Element & { selfFocusable: boolean; focusableInside: boolean; scrollsX: boolean; scrollsY: boolean })[];
  /** Only in a run with a site model: what stays in place while the page scrolls, and how much of the window it covers. */
  overlays?: Overlay[] | null;
  /** The same in the narrow window of 360 by 740 pixels. Absent in older runs. */
  overlaysNarrow?: Overlay[] | null;
  /** The page at 320 pixels wide: target sizes, links and controls with their names, and the wider text spacing. Absent in older runs. */
  smallest?: { viewport: { width: number; height: number }; targets: PageData["targets"]; links: Facts["links"]; controls: Facts["controls"]; textspacing: PageData["textspacing"] };
  /** Links and controls as they are in the narrow window of 360 pixels wide, where the narrow Tab walk was done. Absent in older runs. */
  narrow?: { links: Facts["links"]; controls: Facts["controls"] };
  /** The forms and loose controls of the page, in the default window and what the narrow one adds. Absent in older runs. */
  operables?: OperableGroup[];
  /** Text of another party that stands on the page only because a request of that party did not get through in this run. Absent when every request did, and in older runs. */
  partsNotLoaded?: PartsNotLoaded | NotMeasured;
  /** The embedded windows in which could not be counted what there is to operate, each with why. */
  operablesNotRead?: NotMeasured[];
  /** Every host the page asked something of on a plain load in the default window, its own included. Absent in older runs. */
  requestedHosts?: string[];
  /** The order of the code against the order on screen, in the default window and at 320 pixels wide. Absent in older runs. */
  order?: OrderReport;
  order320?: OrderReport;
  /** Text laid out with spaces or hard line breaks instead of markup. Absent in older runs. */
  spacedText?: { candidates: { kind: string; tag: string; region: string | null; path: string[]; inCode: boolean; lines: string[] }[] };
  /** The language of the text alternatives and names of the page. Absent in older runs. */
  languages?: LanguagesFound;
  /** Every timer with what it did, the meta refreshes, cookies and stored values (2.2.1). Absent in older runs. */
  timeLimits?: TimeLimitProbe;
  /** Repeated items and icons that differ only in colour, on the page as it loaded (1.4.1). Absent in older runs. */
  colourOnly?: ColourOnlyReport;
  /** Every picture on the page with what text recognition read in it. Absent in older runs. */
  pictures?: PictureReport;
  /** The test value pasted into every password field and field for a one-time code (3.3.8). Absent in older runs. */
  paste?: PasteProbe;
  /** Controls that show at none of the measured widths, and the page at a width where they do. Absent in older runs. */
  widths?: BetweenWidths & { failedNl?: string };
}

/** A piece of text that an activation made appear near the trigger or in a status region, and where. */
export interface AppearedText {
  text: string;
  /** Selector chain of the element that holds the text, or of the status region it is in. */
  where: string;
  /** The landmark around it, as `describe` names it. */
  region: string | null;
  /** The status region around the text (`role=status`, `aria-live=polite`, `aria-live=off` and the like); null when there is none. */
  statusRegion: string | null;
  /**
   * Whether assistive technology is told by itself. True in a status region whose aria-live is not
   * off, false outside one or with aria-live off, null when the region was hidden or not in the page
   * before and is not an alert: screen readers differ in that case.
   */
  announced: boolean | null;
  /** How that status region was before the activation: `leeg`, `verborgen`, `andere tekst` or `niet in de pagina`. Absent outside a status region. */
  regionBefore?: string;
  /**
   * `revealed`: the text stands away from the trigger, in a part of the page that was hidden with this text in it and
   * became visible, and pressing the trigger again hid it and once more showed it. `drawn`: the text of the page stayed the
   * same and this came into view. Absent for new text near the trigger or in a status region.
   */
  via?: "revealed" | "drawn";
  /**
   * Only with `via: "drawn"`: the text or picture stood in the page all the time, for assistive technology as well, and a
   * visitor did not see it. `omgedraaid`: on the back of a part that turns over. `afgekapt`: cut off, such as an answer
   * without height. `doorzichtig`: fully transparent. `verborgen`: a picture that was not shown.
   */
  hiddenBefore?: "omgedraaid" | "afgekapt" | "doorzichtig" | "buiten beeld" | "verborgen";
  /**
   * True when the element that holds the text was not in the page right before the press: the page added it, as a chat adds
   * a message, rather than showing a part it already held (an answer, a menu). Absent otherwise, and in runs before this field.
   */
  added?: true;
}

/** What an activation changed in the text of the page, apart from a dialog, a state or the address. */
export interface Appeared {
  /**
   * New visible text near the trigger (in what its aria-controls names, its neighbours or the block
   * around it) or in a status region anywhere, at most a few pieces, each shortened.
   */
  texts: AppearedText[];
  /** The status regions that read much at once: no fault, a reason for a recommendation (4.1.3). Absent when none did, and in older runs. */
  muchRead?: MuchRead[];
  /** How many more such pieces appeared than are listed. */
  moreTexts: number;
  /** Pieces of new text elsewhere on the page, outside a status region: not counted as what the trigger did. */
  elsewhere: number;
  /** How many pieces of visible text went away. */
  disappeared: number;
  /** Where focus stands after the activation, as a selector chain; null when it is on the page itself. */
  focusAfter: string | null;
  /** The text went away again by itself within a second, without anything pressed: a short message. */
  transient: boolean;
  /**
   * Activating once more in the same way brought the page text back to how it was before, and a third
   * time brought the new text back: the trigger shows and hides something. False when it did not, or
   * when the text went away by itself. Null when not tried: the trigger also changed a state, a dialog or
   * the address, sent or tried to send something, or focus was no longer on it.
   */
  closesAgain: boolean | null;
  /** The request or socket message (method and address without the query) after which the trigger was not activated again. Absent when nothing stopped it. */
  stoppedBy?: string;
  /**
   * Only with text that has `via: "revealed"`: why it counts as the trigger's. `wisselt`: pressing again hid it and once more
   * showed it. `focus erin`: focus went into the part that became visible. `knop veranderde`: the trigger went away or changed
   * its text or name. `antwoord op een vraag`: the trigger is an answer to a question, which shows the same when it is pressed
   * again. `niet opnieuw bediend`: none of these, and the trigger was not pressed again because something was sent or
   * refused or focus left it; the text may also have come by itself.
   */
  revealedCheck?: "wisselt" | "focus erin" | "knop veranderde" | "antwoord op een vraag" | "niet opnieuw bediend";
}

/** What one rule of an engine found inside something that opened; see `DialogState.engineFailures`. */
export interface EngineFailure {
  engine: string;
  rule: string;
  outcome: string;
  criteria: string[];
  nodes: number;
  message: string;
  targets?: string[];
  notLocated?: number;
}

/**
 * One dialog, sheet or expander that the states probe opened by activating a trigger. A field with `NotMeasured` says that
 * reading it did not work, with why: unlike null, false or an empty list it is no answer about the site (#180).
 */
export interface DialogState {
  page: string;
  /** Window size at which the trigger was visible and activated. */
  viewport: string;
  trigger: string;
  triggerWhere: string;
  /**
   * Only for a button that is one of the answers to a question: the question, or an empty string for the buttons of a form
   * without a field or a question in words. Every answer is pressed, each on a fresh page. Absent for any other button and in older runs.
   */
  question?: string;
  /** The state of the site model the answer was pressed in. Absent for a button on a page. */
  state?: string;
  /** The page this answer wanted to go to or send its form to, without the query; held back, so what comes after it was not seen. */
  wentTo?: string;
  /** What an answer brought on screen outside a dialog: the fields and buttons in it, and the contrast of its text. Nothing is filled in or sent there. */
  shown?: ShownByAnswer | NotMeasured;
  opened: boolean;
  /** How the trigger responded: to Enter, to Space, only to a mouse click, or not at all. */
  activatedBy: "Enter" | "Space" | "click" | null;
  kind: string | null;
  dialogName: string | null;
  focusMovedInto: boolean | null;
  focusAfterOpen: string | null;
  /** Distinct controls inside that the keyboard reached, counting the one focus stood on after opening. */
  tabStopsInside: number | null;
  stopsInside?: string[];
  focusStaysInside: boolean | null;
  /** Where focus went when Tab left the dialog; absent when it stayed inside. */
  focusLeftTo?: string;
  escapeCloses: boolean | null | NotMeasured;
  focusReturnsToTrigger: boolean | null | NotMeasured;
  controlsInside: { role: string | null; name: string | null }[];
  /**
   * What the engines found inside what opened: `nodes` counts the elements inside it, `targets` names up to three.
   * `notLocated` counts elements of the rule that could not be found back in the page (kept: they may be inside).
   * One row of engine "loep" says that what opened could not be asked at all, for every criterion at once.
   * In a run from before `targets`, `nodes` of a dialog counted the whole page with the dialog open.
   */
  engineFailures: EngineFailure[] | NotMeasured;
  /** One of the engines gave no answer there: `engineFailures` is then what the other found. Absent when both did. */
  enginesNotRun?: NotMeasured;
  screenshot: string | null;
  /**
   * Only for a trigger whose name says it copies: what the page wrote to the clipboard while the
   * trigger was activated (with Enter, Space and a click, so the same write can be there more
   * than once). `written` false with `refusedByBrowser` false means the button wrote nothing. Absent in older runs.
   */
  clipboard?: { written: boolean; refusedByBrowser: boolean; writes: ClipboardWrite[]; nl: string };
  /**
   * Whether what the trigger did showed in a dialog, in its own aria-expanded or aria-selected, in
   * the details around it, or in the address. False when only text appeared or went. Absent in older runs.
   */
  stateChanged?: boolean;
  /** While the trigger was activated, the run refused a request or message that would have changed something. What appeared may be how the page reacts to that refusal. Absent when nothing was refused, and in older runs. */
  requestBlocked?: boolean;
  /** The request or socket message after which the trigger was not pressed in another way, when nothing showed before it. Absent otherwise. */
  stoppedBy?: string;
  /** The text that appeared or went on activating, with its place and whether a status region tells it. Absent when there was none, and in older runs. */
  appeared?: Appeared | NotMeasured;
  /**
   * The state the trigger shows assistive technology through its attributes, before and after it was activated:
   * `aria-expanded` (or the open state of the <details> around a summary), `aria-selected` and `aria-pressed`.
   * Null where the attribute is not set. Absent in older runs.
   */
  triggerState?: { before: TriggerAttributes | null | NotMeasured; after: TriggerAttributes | null | NotMeasured };
  /** Role and name of the trigger in the accessibility tree after it was activated, also for a trigger that only exists on a narrow screen. Absent in older runs. */
  triggerRole?: string | null | NotMeasured;
  triggerName?: string | null | NotMeasured;
  /**
   * Only when the name of the trigger changed, or another control stands where it stood. `zelfde`: one button that changed
   * its name, so there is no second button that closes. `ander op dezelfde plek`: the page drew another control there.
   * `weg`: no control is left there, and `nameAfter` is null. Absent when nothing changed, and in older runs.
   */
  triggerChange?: { nameBefore: string | null; nameAfter: string | null; element: "zelfde" | "ander op dezelfde plek" | "weg" } | NotMeasured;
  /** The state of the site model whose postcondition the activation made true; null when it matches none. Absent without a site model and in older runs. */
  modelState?: string | null | NotMeasured;
  /** What became visible when the trigger opened something that is no dialog. Absent for a dialog and in older runs. */
  revealed?: RevealedRegion | null | NotMeasured;
  /**
   * Where focus goes after opening (#824): whether it moved into what opened, and otherwise how many Tab stops from
   * the trigger come before it gets there. `reached` false means it did not within `stopsWalked` presses. Absent
   * when nothing that takes focus opened, and in older runs.
   */
  focusToOpened?: {
    movedOnOpen: boolean;
    /** Tab stops on the page between the trigger and the first one inside; leaving the page for the browser is no stop. */
    stopsBefore: number | null;
    reached: boolean;
    stopsWalked: number;
    between: string[];
    /** Only when Tab did not get there: whether Shift+Tab from the trigger did, and after how many stops. */
    backward?: { reached: boolean; stopsBefore: number | null };
    /** Why nothing was walked, such as focus that could not be put on the trigger. */
    reasonNl?: string;
  };
  /**
   * How the dialog or panel closed: with Escape, with its own close control operated with Enter or Space, or not
   * (null). `closeControl` is the control whose name says it closes, also when the keyboard cannot reach it.
   * Absent in older runs.
   */
  closedBy?: "Escape" | "sluitknop" | null | NotMeasured;
  closeControl?: {
    control: string;
    keyboard: boolean;
    closes: boolean | null;
    focusReturnsToTrigger: boolean | null | NotMeasured;
    /** Why `closes` is null for a control the keyboard reaches: the probe stopped rather than press a key it could not answer for. */
    reasonNl?: string;
  } | null | NotMeasured;
  /** Measured only in a dialog that matches no state of the site model, where no other probe looks (1.4.3, 2.5.8, 2.4.7). Absent otherwise. */
  unknownDialog?: UnknownDialogMeasurements;
}

export interface TriggerAttributes {
  expanded: string | null;
  selected: string | null;
  pressed: string | null;
}

export interface RevealedRegion {
  /** How the region was found: the element `aria-controls` names, or the outermost element that became visible. */
  foundBy: "aria-controls" | "nieuw zichtbaar";
  where: string;
  /** How many separate parts became visible; the region is the largest. */
  parts: number;
  controls: { role: string | null; name: string | null }[];
  headings: { level: number | null; text: string; tag: string }[];
  /** Paragraphs whose whole text is bold: they look like a heading and are none. */
  boldOnly: string[];
  lists: number;
  tables: number;
  images: { tag: string; src: string | null; alt: string | null; accessibleName: string | null; role: string | null; ignored: boolean | null; size: string; inControl: string | null }[];
  /** Set when the rule engines were not run on what opened, with why. */
  enginesNotRunNl?: string;
}

/** What an answer to a question brought on screen without opening a dialog. */
export interface ShownByAnswer {
  fields: string[];
  buttons: string[];
  /** Text below its contrast requirement, or that could not be decided (1.4.3). */
  contrast: UnknownDialogMeasurements["contrast"];
}

export interface UnknownDialogMeasurements {
  /** Text in the dialog below its contrast requirement, or that could not be decided. */
  contrast: { measured: number; rows: { text: string; ratio: number | null; required: number; foreground: string; background: string | null; outcome: string; reason: string | null }[] } | { error: string };
  /** Targets in the dialog smaller than 24 by 24 pixels, with the nearest target that is too close. */
  targets: { measured: number; small: { control: string; width: number; height: number; inlineInText: boolean; tooCloseTo: string | null }[] } | { error: string };
  /** A short Tab walk from where focus stood after opening, with what focus looks like at each stop. */
  focus: { outcome: string; stops: { control: string; inDialog: boolean; focusVisible: boolean | null; outline: string | null; styleChanges: boolean | null; focusPixelShare: number | null; indicatorRatio: number | null; focusScreenshot: string | null; focusNotMeasured: string | null }[] } | { error: string };
}

/** The attempt on a form that a visitor makes: only what the form asks for, the rest left empty. */
export const REGULAR_PATH = "verplichte velden gevuld, optionele leeg";

/**
 * Whether a form asks the user to check or confirm before it sends (WCAG 3.3.4): no step (`none`), a
 * window of the browser itself (`nativeConfirm`), a dialog of the page (`dialog`), a step or page that
 * shows the input with a way to change it (`reviewPage`), a checkbox with which the user confirms
 * (`checkbox`), or not to tell from what could be seen without sending (`cannotTell`).
 */
export type ConfirmationStep = "none" | "nativeConfirm" | "dialog" | "reviewPage" | "checkbox" | "cannotTell";

export interface FormErrorState {
  page: string;
  form: string;
  /** Where the form sends to: its method and the path of its action without the query. Null when it names no action; absent in an older run. */
  action?: string | null;
  openedVia: string | null;
  /** The state of the site model the form was found in, when it was on no page of the sample. Absent for a form on a page. */
  state?: string;
  /** Set for a form in a dialog that only opens in the narrow window. */
  viewport?: "smal";
  fields: { role: string | null; name: string | null; required: boolean; type: string | null; invalidBeforeInput: boolean }[];
  submitControl: string | null;
  /** Whether filling in a field and leaving it changed the address or opened a window. */
  changeOnInput?: string;
  /** The step before sending, from what the attempts showed and else from the markup of the form. Absent in older runs. */
  confirmationStep?: ConfirmationStep;
  confirmation?: {
    /** `proef` when an attempt showed it, `opmaak` when the markup of the form says it, null with `cannotTell`. */
    seenBy: "proef" | "opmaak" | null;
    /** Whether the first attempt that submitted already sent the form on (held back or sent): to its action, as a new page or by a script of the site; a count for another party and socket messages are left out. Null when no attempt submitted. */
    firstSubmitWrote: boolean | null;
    /** Whether the write that decided `none` was held back by the guard (true) or reached a test environment (false); null when no write decided it. */
    writeHeldBack: boolean | null;
    /** Words in the name of a submit control, a heading of the form or the text before it that point at a transaction with a legal or financial consequence, or one that cannot be undone. */
    transactionWords: string[];
    nl: string;
  };
  /** Set when the markup of the form could not be read for the step before sending: `confirmationStep` is then `cannotTell`, unless an attempt showed a step. */
  markupNotRead?: NotMeasured;
  /** Why the form got no (more) attempts: a form without fields is never submitted, and a form that was gone or changed at a later attempt is not looked for elsewhere. Absent when every attempt was made. */
  notAttemptedNl?: string;
  attempts: {
    input: string;
    submitted: boolean;
    /** Whether the input was complete and valid: the required fields filled in, nothing the probe had no value for, nothing marked invalid. Absent in older runs. */
    completeInput?: boolean;
    requestBlocked: boolean;
    /** Only on a test environment where the run may write: what the server answered to the submission. */
    sent?: { method: string; path: string; status: number }[];
    /** Whether the submission replaced the page, and if so with which one; the messages below are then read from that page. Absent in older runs. */
    navigated?: boolean;
    urlAfterSubmit?: string;
    titleAfterSubmit?: string;
    /** Set when the attempt could not be completed; nothing else in it was examined. */
    failed?: string;
    invalidFields: { name: string | null; describedBy: string | null; browserValidation: string | null }[];
    /**
     * Fields whose border, outline, shadow, background, text colour, height or label colour differ after
     * an empty or invalid submission from how they looked before the first attempt, read without focus
     * and with the pointer away, with no aria-invalid, no invalid state of the browser and no new text in
     * their group, label or description: an error shown by colour alone (WCAG 3.3.1, 1.4.1). Each change
     * as "property: before -> after". Empty when the fields were compared and none changed only in look;
     * absent in older runs, after valid values and when the submission replaced the page.
     */
    styleChangedOnly?: { name: string | null; changes: string[] }[] | NotMeasured;
    newVisibleMessages: string[];
    liveRegionMessages: string[];
    /** The status regions that read much at once after this attempt: no fault, a reason for a recommendation (4.1.3). Absent when none did, and in older runs. */
    muchRead?: MuchRead[];
    /**
     * What came between the click and sending: a window of the browser (dismissed, so nothing was sent by it), a dialog
     * of the page, a step that shows the input with a control to change it, or a request that can change something
     * (`write`). `control` is the control that was clicked. Absent in older runs and when nothing of this was seen.
     */
    confirmation?: {
      seen: "nativeConfirm" | "dialog" | "reviewPage" | "write";
      control: string;
      detail?: string;
      /** Whether the input of the attempt was complete and valid, and whether the clicked control submits the form to where the form goes (not formtarget or another window); a script of its own listening to it is noted. */
      complete?: boolean;
      submitControl?: boolean;
      listens?: boolean;
      /** With `write`: whether it went to another origin (a payment provider), whether the guard held it back, and whether the checkbox to confirm was checked. */
      elsewhere?: boolean;
      heldBack?: boolean;
      boxChecked?: boolean;
    };
    /** What a simulated screen reader said by itself after the submission. Absent in older runs and when the submission replaced the page. */
    spokenByItself?: SpokenByItself | NotMeasured;
    focusAfterSubmit: string | null;
    screenshot: string | null;
    /**
     * Whether the submission led to anything a visitor can notice. `request` is "tegengehouden" when
     * the guard held back what the form sent: the form did submit. `nothing` is the signal. Absent in older runs.
     */
    outcome?: {
      request: "verstuurd" | "tegengehouden" | "geen";
      /** Method and path of what the submission set in motion, to tell the form from a counter of visits. */
      requests: string[];
      message: boolean;
      pageChanged: boolean;
      nothing: boolean;
      /** Required fields the probe had no value for. */
      unfilled?: string[];
      nl: string;
    };
  }[];
}

export interface States {
  dialogs: DialogState[];
  formErrors: FormErrorState[];
  /** Set when the form probe recorded the step before sending (`confirmationStep`, WCAG 3.3.4); absent in older runs. */
  confirmationProbe?: number;
  singleKeys: {
    pagesExamined: number;
    keysPressed: string[];
    reactions: { page: string; key: string; change: string; details?: Change }[];
    /** Changes that fell together with a key and did not come back when it was pressed again: no reaction to the key. Absent in older runs, where such a change can be among the reactions. */
    unattributed?: { page: string; key: string; change: string; reasonNl: string }[];
    /** Only in a run with a site model: the same keys in each state of the model, opened by its recipe. Absent in older runs. */
    states?: { state: string; examined: boolean; reasonNl: string | null; /** Where focus was after opening; in a text field it was taken out first. */ focusAfterOpening: string | null; focusTakenOutOfTextField: boolean; keysPressed: number; reactions: { key: string; change: string }[]; unattributed?: { key: string; change: string; reasonNl: string }[]; /** Keys left when the probe stopped after many reactions. */ keysNotPressed?: string[] }[];
  };
  /** `state` is set for what was found in a state of the site model, `viewport` for what was found in the narrow window. */
  hover: { page: string; control: string; newContent: string; trigger: "hover" | "focus"; dismissedByEscape: boolean | null; staysWhenPointerMovesOntoIt: boolean | null; staysUnknownNl?: string; screenshot: string | null; state?: string; viewport?: "smal" }[];
  examined: { triggers: number; forms: number; hoverTargets: number; downEventTargets?: number };
  /**
   * What the hover probe pointed at and what it left out: nothing is cut off silently. Absent in older runs.
   * Since the probe goes by kinds of control (`kinds` is there), `found` counts the distinct controls of the pages,
   * `examined` the controls that were pointed at, `notExamined` the kinds of which none was, and `sameKindNotExamined`
   * the controls that were not pointed at because others of their kind were. In an older run `notExamined` counts controls.
   */
  hoverCoverage?: {
    limit: number;
    found: number;
    examined: number;
    notExamined: number;
    notExaminedExamples: { page: string; control: string }[];
    /** How many controls of one kind are pointed at. */
    perKind?: number;
    kinds?: number;
    sameKindNotExamined?: number;
    /** How many of the examined ones are no control: an abbreviation, a term or an icon with a title or a description. They are in `found` and `kinds` too. */
    nonControlsExamined?: number;
    /** Every control with only a pictogram, or with a title or a description, and every element that is no control but has one, and on which trigger content appeared: an empty list says nothing appeared. */
    iconOnly?: { page: string; control: string; state?: string; viewport?: "smal"; nonControl?: boolean; iconOnly: boolean; title: string | null; describedBy: string | null; contentAppeared: ("hover" | "focus")[] }[];
    /** The pages, one of each page type, where the probe was repeated in the narrow window. */
    narrowPages?: string[];
    /** Per state of the site model: the controls that were not on a page, and how many of them were pointed at. */
    states?: { state: string; viewport: string | null; examined: boolean; reasonNl: string | null; controls: number; kinds: number; pointedAt: number }[];
  };
  /** Contrast of the text of links and buttons while pointed at and while they have focus, one measurement per distinct control (WCAG 1.4.3). Light scheme only. */
  hoverContrast?: { page: string; control: string; where: string; trigger: "hover" | "focus"; state?: string; viewport?: "smal"; texts: { text: string; foreground: string; background: string | null; ratio: number | null; required: number; outcome: string; reason: string | null }[] | NotMeasured }[];
  /**
   * What is not text in a control while it is pointed at: its boundary against what is around it, its icon and the lines and
   * areas of its drawing (WCAG 1.4.11). A link without a boundary of its own has `boundary` null: a change of only its text
   * colour belongs to 1.4.3. Light scheme only; absent in older runs.
   */
  hoverNonText?: { page: string; control: string; where: string; state?: string; viewport?: "smal"; boundary: ControlContrast | null; graphic: GraphicContrast | null; shapes: ShapeContrast[]; /** Set when none of the three could be read. */ failed?: NotMeasured }[];
  /** What the press probe examined and what it left out. Absent in older runs, which stopped at 40 kinds without saying so. */
  downEventCoverage?: {
    limit: number;
    /** Kinds of control a down-event can reach a listener through, over all pages. */
    kindsFound: number;
    examined: number;
    /** Kinds that were on the page when it was listed and gone when the probe came to press. */
    goneBeforePress: { page: string; control: string }[];
    notExamined: number;
    notExaminedExamples: { page: string; control: string }[];
    pagesWithOwnListener: string[];
    /** Pages where only the document or window listens: there one control of each kind per region was pressed. */
    pagesWithOnlyDelegatedListener: string[];
    pagesWithoutListener: number;
    /** The pages, one of each page type, where the probe was repeated in the narrow window. Absent in older runs. */
    narrowPages?: string[];
    /** Per state of the site model: the kinds of control that were not on a page, and how many were pressed. Absent in older runs. */
    states?: { state: string; viewport: string | null; examined: boolean; reasonNl: string | null; kindsFound: number; pressed: number }[];
  };
  /** What happens when a checkbox, switch, radio button or select list is changed: does the state reach assistive technology, and does the context stay put. */
  settings?: { page: string; openedVia: string | null; /** The state of the site model the control was found in; absent for a control on a page. */ state?: string; control: string; kind: string; stateBefore: string; stateAfter: string; stateChanged: boolean; contextChange: string | null; /** Only with a contextChange: whether the text near the control names that change, or that no warning was found there (a candidate, not a decision). */ warningNl?: string; /** Set for a setting in a dialog that only opens in the narrow window. */ viewport?: "smal" }[];
  /**
   * Only in a run with a site model: per state, whether the form and settings probes reached it and how many forms and
   * settings were new there (not on a page of the sample). A form that was tried on a page is never tried again in a state.
   * Absent in older runs.
   */
  formsInStates?: { state: string; viewport: string | null; examined: boolean; reasonNl: string | null; forms: number; settings: number; /** Requests that could change something and were held back while settings were changed: only the form probe sends. */ writesHeldBack?: number }[];
  /** Only in a run with a site model: per state, whether the arrow-key probe reached it and how many lists, menus and tab sets it walked there. Absent in older runs. */
  arrowFocusInStates?: { state: string; viewport: string | null; examined: boolean; reasonNl: string | null; walks: number; /** Lists, menus and tab sets left unwalked past the limit of 5 per state. */ notWalked?: number }[];
  /** Probe steps that did not finish; what they would have examined is unexamined. */
  skipped?: { page: string; step: string }[];
  /**
   * Where the probes reached each embedded window of the sample: on the page it stands on (`inPlaceOn`), or opened on
   * its own with the reason (`apartNl`). `failedNl` names each probe that did not work inside the window. Absent in a
   * run from before the probes went into a window, where every window was opened on its own.
   */
  embedded?: { page: string; url: string; inPlaceOn: string | null; apartNl: string | null; failedNl: string[] }[];
  /** Whether moving focus with the arrow keys inside a list or menu changed the address or opened a window (WCAG 3.2.1). */
  arrowFocus?: { page: string; /** The state of the site model the walk was made in; absent for a walk on a page. */ state?: string; fromTabStop: string; key: string; steps: number; contextChange: string | null | NotMeasured }[];
  /** Only in a run with a site model: blockers that came up during the probe although they were closed before, and whether they were closed again. */
  blockers?: {
    closedOnPage: number;
    /** `where` names the group of probes that loaded the page, such as "states:forms"; absent in older runs, where it was not kept. */
    notClosed: { url: string; blocker: string; reasonNl: string | null; where?: string }[];
  };
  /** Listeners the test browser registers on an empty page; these are not the site's. */
  browserListeners?: Record<string, Record<string, number>>;
  /** What happens when the pointer goes down on a control and is released somewhere else (WCAG 2.5.2). */
  downEvents?: {
    page: string;
    control: string;
    /** The tag with its type or role; with `via` it says what one probe stands for. Absent in older runs. */
    kind?: string;
    via?: "own" | "delegated";
    /** The sorts of effect the press had: "adres", "venster", "toestand" (ticked, pressed, expanded), "tekst", "statusmelding", "scroll". */
    effectOnDown?: string[];
    listenerOn: string;
    /** What the control did while the pointer was held down, before release. Null: nothing but its own look and focus. */
    changeOnDown: string | null | NotMeasured;
    /** What happened after the pointer was moved away and released there. */
    changeAfterReleaseElsewhere: string | null | NotMeasured;
    /** Only when the press did something: whether that was gone again after releasing elsewhere. False means the user cannot back out. Absent in older runs. */
    undoneByReleasingElsewhere?: boolean;
    /** Set for a press in a state of the site model, and for one in the narrow window. */
    state?: string;
    viewport?: "smal";
    details?: { onDown: Change; afterRelease: Change | null };
  }[];
}

/** What there is to operate on a page at its two widths, apart from the embedded windows that could not be read. */
function operablesOf(wide: OperableGroup[], narrow: OperableGroup[]): Pick<PageData, "operables" | "operablesNotRead"> {
  const notRead = framesNotRead(wide, narrow);
  return { operables: mergeWidths(wide, narrow), ...(notRead.length > 0 ? { operablesNotRead: notRead } : {}) };
}

export interface RunData {
  /** Present once the states probe has run; without it, behaviour after interaction is unexamined. */
  states: States | null;
  /** Present once the contrast measurement has run. */
  contrast: PageContrast[] | null;
  dir: string;
  inventory: Inventory;
  sample: Sample;
  pages: PageData[];
  /**
   * Set when the run may send requests that change something, to one origin of a test
   * environment. Null: every such request was held back, so nothing that only appears after submitting was examined.
   */
  writes?: WritePermission | null;
  /**
   * Refusals of writes to an origin the run may send to, from the observations of the run: what
   * tells a request the budget, the boundary or the site held back from one that was held back
   * before the run had that right (#724). Absent in data built by hand, and when the run may not send.
   */
  sendRefusals?: SendRefusal[];
  /**
   * Writes the run sent, from its log of writes. A request in the site model that the log shows
   * went through is no reason a component cannot be examined, also when the observations of the
   * round that made the model are not in this run any more (#709, #724). Absent in data built by hand.
   */
  writesSent?: SentWrite[];
  /** The read requests `check-site` let through, such as a question to a search service. Empty or absent: none. */
  reads?: ReadRequest[];
  /** Set when a person logged in for this run: the role and the pages that tell logged in from logged out. Never the session. */
  login?: LoginMark | null;
  /** What the exploring agent recorded about the site; null in a run without it. Absent in data built by hand. */
  siteModel?: SiteModel | null;
  /** The states of the site model as the sweep captured them, and which blockers it had to close. */
  siteStates?: SiteStates | null;
  /** Engine results and contrast per captured state, by state id. */
  stateEvidence?: Record<string, StateEvidence>;
  /** The documents of the sample with what was measured in them. Empty when the site has none; absent in data built by hand. */
  documents?: DocumentData[];
  /** The watch on the session of a run with a login (`session-watch.json`); null when there is none. Absent in data built by hand. */
  sessionWatch?: WatchState | null;
  /** The saved states of the run by name, as far as the gate needs them: where each starts and which elements its steps operate. */
  recipes?: Record<string, RecipeSteps>;
  /** Why the site model does not hold as it is: check-site rejected it, or did not see it as it is now. Null when it holds or there is none. Absent in data built by hand. */
  siteModelRefusal?: string | null;
  /** Pages of the sample that collect failed on, twice, with the first line of the error. They are not in `pages`; the gate names them. Absent in data built by hand. */
  collectFailed?: { label: string; item: SampleItem; error: string }[];
  /** Origins that refused the evaluation (`blockades.json`): the sweep and the sessions asked them nothing after that. Absent in data built by hand. */
  blockades?: BlockadeEntry[];
  /** Every audio and video file the sweep listened to (`media/listened.json`); null in a run from before that. Absent in data built by hand. */
  listened?: Listened | null;
}

export async function loadRun(dir: string): Promise<RunData> {
  const inventory = await readJson<Inventory>(join(dir, "inventory.json"));
  const sample = await readJson<Sample>(join(dir, "sample.json"));
  const labels = pageLabels(sample.items.length);
  const pages: PageData[] = [];
  const collectFailed: NonNullable<RunData["collectFailed"]> = [];
  for (const [index, item] of sample.items.entries()) {
    const pageDir = join(dir, "pages", item.slug);
    // A page that collect could not measure is left out of the pages and named, so that what comes after the sweep goes on with the rest.
    const failed = existsSync(join(pageDir, "facts.json")) ? (await readJson<Partial<Facts>>(join(pageDir, "facts.json"))).collectError : undefined;
    if (failed) {
      collectFailed.push({ label: labels[index]!, item, error: failed });
      continue;
    }
    if (!existsSync(join(pageDir, "probes", "textspacing.json"))) {
      throw new Error(`no collected evidence for ${item.url}; run "collect" first`);
    }
    const probe = <T>(name: PageProbe): Promise<T> => readJson<T>(evidencePath(pageDir, PAGE_PROBES, name));
    const has = (name: PageProbe): boolean => existsSync(evidencePath(pageDir, PAGE_PROBES, name));
    // Every probe the table says is loaded whole, under its name in PageData.
    const probes: Record<string, unknown> = {};
    for (const { probe: name, as, required, orNull } of PAGE_PROBES_LOADED) {
      if (has(name)) probes[as] = await probe(name);
      else if (orNull) probes[as] = null;
      else if (required) throw new Error(`no ${PAGE_PROBES[name].file} for ${item.url}; run "collect" again`);
    }
    pages.push({
      label: labels[index]!,
      item,
      dir: join("pages", item.slug),
      facts: await readJson<Facts>(evidencePath(pageDir, PAGE_FILES, "facts")),
      engines: {
        light: await readJson<EngineRun>(evidencePath(pageDir, PAGE_FILES, "enginesLight")),
        dark: await readJson<EngineRun>(evidencePath(pageDir, PAGE_FILES, "enginesDark")),
      },
      ...(probes as Pick<PageData, "tabwalk" | "tabwalkDark" | "reflow" | "zoom200" | "portrait" | "textspacing" | "targets" | "skiplink" | "motion" | "scrollRegions">),
      ...(has("hosts") ? { requestedHosts: (await probe<{ hosts: string[] }>("hosts")).hosts } : {}),
      ...(has("operables") ? operablesOf(await probe<OperableGroup[]>("operables"), has("operables-narrow") ? await probe<OperableGroup[]>("operables-narrow") : []) : {}),
    });
  }
  const statesPath = join(dir, "states.json");
  const states = existsSync(statesPath) ? await readJson<States>(statesPath) : null;
  const contrastPath = join(dir, "contrast.json");
  const contrast = existsSync(contrastPath) ? await readJson<PageContrast[]>(contrastPath) : null;
  const siteStatesPath = join(dir, "site-states.json");
  const siteStates = existsSync(siteStatesPath) ? await readJson<SiteStates>(siteStatesPath) : null;
  const stateEvidence: Record<string, StateEvidence> = {};
  for (const state of siteStates?.states ?? []) {
    if (state.reached && state.files.engines && state.files.contrast) {
      const facts = state.files.facts ? await readJson<Facts>(join(dir, state.files.facts)) : undefined;
      const optional = async (key: string, name: string): Promise<Record<string, unknown>> => (state.files[name] && existsSync(join(dir, state.files[name])) ? { [key]: await readJson(join(dir, state.files[name])) } : {});
      stateEvidence[state.id] = {
        engines: await readJson(join(dir, state.files.engines)),
        contrast: await readJson(join(dir, state.files.contrast)),
        ...(facts?.media ? { media: facts.media } : {}),
        ...(facts ? { facts } : {}),
        ...Object.assign({}, ...(await Promise.all(STATE_FILES_LOADED.map(([file, key]) => optional(key, file))))),
        ...(state.files.zoom200 && existsSync(join(dir, state.files.zoom200)) ? { heldAfterZoom200: (await readJson<{ stateStillReachedAfterwards?: boolean | null }>(join(dir, state.files.zoom200))).stateStillReachedAfterwards ?? null } : {}),
        ...(facts?.counts ? { counts: facts.counts } : {}),
        ...(facts?.iframes ? { iframes: facts.iframes } : {}),
      };
    }
  }
  const recipes: Record<string, RecipeSteps> = {};
  if (existsSync(join(dir, "recipes"))) for (const file of (await readdir(join(dir, "recipes"))).filter((name) => name.endsWith(".json")).sort()) recipes[file.slice(0, -5)] = await readJson<RecipeSteps>(join(dir, "recipes", file));
  const watchPath = join(dir, "session-watch.json");
  const sessionWatch = existsSync(watchPath) ? await readJson<WatchState>(watchPath) : null;
  const writes = writesForRun(dir);
  const siteModel = await readSiteModel(dir);
  // Only a run that may send, with a model that names a blocked request, needs to know which of those
  // refusals came before its right: the observations are read for nothing otherwise.
  const namesBlocked = Array.isArray(siteModel?.components) && siteModel.components.some((component) => Array.isArray(component.blockedRequests) && component.blockedRequests.length > 0);
  const evidence = namesBlocked ? { sendRefusals: await sendRefusalsForRun(dir, writes), writesSent: writesSentForRun(dir) } : {};
  const listenedPath = evidencePath(dir, RUN_FILES, "mediaListened");
  const listened = existsSync(listenedPath) ? await readJson<Listened>(listenedPath) : null;
  return { states, contrast, dir, inventory, sample, pages, sessionWatch, writes, ...evidence, reads: readsForRun(dir), login: loginForRun(dir), siteModel, siteModelRefusal: (await siteModelRefusal(dir))?.whyNl ?? null, siteStates, stateEvidence, documents: loadDocuments(dir, sample.documents), recipes, collectFailed, blockades: readBlockades(dir), listened };
}
