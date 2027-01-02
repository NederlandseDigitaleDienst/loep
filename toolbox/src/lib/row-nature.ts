/*
 * The nature of a row in the dossier (#871). Some rows are a fact: code established it against a
 * fixed threshold, such as a target under 24 pixels or a contrast under 4.5 to 1. Others are a
 * candidate: code found a pattern that needs looking at, such as a group that only differs in
 * colour or a block of text that may be in another language. A weaker judge fails on a candidate
 * row alone; with the nature in every row it can see which is which, and `check-verdict` holds a
 * finding to an observation of the judge's own session at its place either way.
 */

export const ROW_NATURES = ["meting", "kandidaat"] as const;
export type RowNature = (typeof ROW_NATURES)[number];

/** The nature of one row, or null when the row in this list says nothing on its own (context). */
type NatureOf = RowNature | ((row: Record<string, unknown>) => RowNature | null);

function pointerRow(row: Record<string, unknown>): RowNature | null {
  if (row.undoneByReleasingElsewhere === true) return null;
  return typeof row.kind === "string" && /^(input|select|textarea)\b/.test(row.kind) ? "kandidaat" : "meting";
}

/**
 * The lists of the dossier whose rows can point at a defect, with the nature of their rows. A path
 * runs through objects and lists, as in `pass_explains`: "readingOrder.wide.jumps" also reaches
 * `readingOrder.states[].jumps` only when written as "readingOrder.states.jumps". A path that a
 * dossier does not have is skipped. Lists not named here are context: counts, coverage, pages,
 * screenshots; their rows carry no `aard`, and on their own carry no finding either.
 */
export const ROW_NATURE_PATHS: Record<string, NatureOf> = {
  // Measured against a fixed threshold.
  "contrast.failed": "meting",
  "contrast.hoverAndFocus.failed": "meting",
  "contrast.chosenOption.failed": "meting",
  "revealedContent.answers.failed": "meting",
  "targetSize.smallerThanMinimum": "meting",
  "targetSize.at320.smallerThanMinimum": "meting",
  "targetSize.states.smallerThanMinimum": "meting",
  "uiContrast.focusIndicators.below3to1": "meting",
  // What letting go off the element undid is no defect; a slider of the browser moves on pressing by itself, which is for looking (#867).
  "pointer.downEventProbe.actedOnDown": pointerRow,
  "pointer.downEventProbe.actedAfterReleaseElsewhere": pointerRow,
  "reflow.pagesWithHorizontalScroll": "meting",
  "reflow.elementsWiderThanViewport": "meting",
  "zoom.pagesWithHorizontalScroll": "meting",
  "zoom.elementsWiderThanViewport": "meting",
  "labelInName.notContained": "meting",
  "labelInName.noName": "meting",
  "controls.flagged": "meting",
  // Fields stand in this list whatever was found about them; only a flag points at something.
  "controls.inStates.rows": (row) => (Array.isArray(row.flags) && row.flags.length > 0 ? "meting" : null),
  "singleKeys.reactions": "meting",
  // A rule engine that failed a rule measured it; what it could not decide is for looking.
  "engine.results": (row) => (row.outcome === "failed" ? "meting" : row.outcome === "cantTell" ? "kandidaat" : null),
  "engine.inDialogs.rows": (row) => (row.outcome === "failed" ? "meting" : row.outcome === "cantTell" ? "kandidaat" : null),
  // A confirmation step that a submit with valid input showed is measured; one read from the markup is not.
  "formErrors.confirmation.rows": (row) => (row.seenBy === "proef" ? "meting" : "kandidaat"),
  "formErrors.confirmation.undecided": "kandidaat",
  "formErrors.afterFilledSubmit.states.messages": (row) => (typeof row.candidateNl === "string" ? "kandidaat" : null),

  // Candidates: a pattern code found, that needs looking at.
  "reflow.pagesCuttingOff": "kandidaat",
  "colourOnly.groups": "kandidaat",
  "contrast.cantTell": "kandidaat",
  "contrast.hoverAndFocus.cantTell": "kandidaat",
  "contrast.chosenOption.cantTell": "kandidaat",
  "revealedContent.answers.cantTell": "kandidaat",
  "regionReads.regions": "kandidaat",
  "uiContrast.controls.candidates": "kandidaat",
  "uiContrast.graphics.candidates": "kandidaat",
  "uiContrast.pointedAt.candidates": "kandidaat",
  "uiContrast.pointedAt.cantTell": "kandidaat",
  "keyboard.widgetItemsNotReached": "kandidaat",
  "keyboard.walkedBack.covered": "kandidaat",
  "readingOrder.wide.jumps": "kandidaat",
  "readingOrder.wide.cssOrder": "kandidaat",
  "readingOrder.wide.reversed": "kandidaat",
  "readingOrder.wide.positioned": "kandidaat",
  "readingOrder.at320.jumps": "kandidaat",
  "readingOrder.at320.cssOrder": "kandidaat",
  "readingOrder.at320.reversed": "kandidaat",
  "readingOrder.at320.positioned": "kandidaat",
  "readingOrder.states.jumps": "kandidaat",
  "readingOrder.states.cssOrder": "kandidaat",
  "readingOrder.states.reversed": "kandidaat",
  "readingOrder.states.positioned": "kandidaat",
  "readingOrder.behindLayers.rows": (row) => (row.breaksSequence === true ? "kandidaat" : null),
  "readingOrder.spacedText.candidates": "kandidaat",
  "headings.contentBeforeHeading.rows": "kandidaat",
  "headings.candidates.headingsWithoutContent": "kandidaat",
  "headings.candidates.boldLeads": "kandidaat",
  "headings.candidates.dashLines": "kandidaat",
  "headings.candidates.cardTitlesAtSectionLevel": "kandidaat",
  "headings.inStates.candidates.beforeHeading": "kandidaat",
  "headings.inStates.candidates.cardTitlesAtSectionLevel": "kandidaat",
  "headings.inStates.candidates.headingsWithoutContent": "kandidaat",
  "headings.inStates.candidates.boldLeads": "kandidaat",
  "headings.inStates.candidates.dashLines": "kandidaat",
  "language.shortNames.rows": "kandidaat",
  "language.textBlocks.rows": "kandidaat",
  "language.pagesInAnotherLanguage.rows": "kandidaat",
  "language.textAlternativesAndNames.rows": "kandidaat",
  "images.textInPictures.withText": "kandidaat",
  "reflow.clippedText": "kandidaat",
  "reflow.controlsNotVisibleAtThisSize": "kandidaat",
  "zoom.clippedText": "kandidaat",
  "zoom.controlsNotVisibleAtThisSize": "kandidaat",
  "reflow.states.rows.elementsWiderThanViewport.examples": "kandidaat",
  "reflow.states.rows.clippedText.examples": "kandidaat",
  "reflow.states.rows.controlsNotVisibleAtThisSize.examples": "kandidaat",
  "zoom.states.rows.elementsWiderThanViewport.examples": "kandidaat",
  "zoom.states.rows.clippedText.examples": "kandidaat",
  "zoom.states.rows.controlsNotVisibleAtThisSize.examples": "kandidaat",
  "orientation.clippedText": "kandidaat",
  "labelInName.noVisibleText": "kandidaat",
  "links.flagged": "kandidaat",
  "links.inStates.flagged": "kandidaat",
  "controls.clickableNotFocusable.rows": "kandidaat",
  "titles.duplicateTitles": "kandidaat",
  "keyShortcuts.keyListeners": "kandidaat",
  "settings.stateNotReported": "kandidaat",
  "timing.limits.timers": "kandidaat",
};

/** Said once in the dossier, next to the evidence: what `aard` in a row means and what a finding needs. */
export const ROW_NATURE_NL =
  "Rijen in een lijst die een gebrek kan aanwijzen, hebben een veld `aard`. `meting`: code heeft het met een vaste drempel vastgesteld (een doel onder 24 pixels, een contrast onder de eis). `kandidaat`: code vond een patroon dat bekeken moet worden; een kandidaat is geen fout. Een afkeuring rust nooit alleen op een rij: elke bevinding noemt een eigen waarneming uit je sessie (look, crop, een meting, een toets) op de pagina of in de toestand van de bevinding, die het gebrek laat zien. Rijen zonder `aard` zijn context: tellingen, dekking, schermafbeeldingen.";

const isRow = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

const stampRow = (row: unknown, nature: NatureOf): unknown => {
  if (!isRow(row)) return row;
  const aard = typeof nature === "function" ? nature(row) : nature;
  return aard === null ? row : { ...row, aard };
};

/** A copy of `value` with every row of the lists at `keys` given its nature; what is not on the path stays the same object. */
function stampAt(value: unknown, keys: string[], nature: NatureOf): unknown {
  if (Array.isArray(value)) return value.map((item) => stampAt(item, keys, nature));
  if (!isRow(value) || keys.length === 0) return value;
  const [key, ...rest] = keys as [string, ...string[]];
  if (!(key in value)) return value;
  const next = value[key];
  // Only the rows of a list at the end of the path are stamped, never an object that is no list.
  if (rest.length === 0) return Array.isArray(next) ? { ...value, [key]: next.map((row) => stampRow(row, nature)) } : value;
  return { ...value, [key]: stampAt(next, rest, nature) };
}

/** The evidence of a dossier with `aard` in every row of the lists of `ROW_NATURE_PATHS`. */
export function withRowNature(evidence: Record<string, unknown>): Record<string, unknown> {
  let result: Record<string, unknown> = evidence;
  for (const [path, nature] of Object.entries(ROW_NATURE_PATHS)) {
    const keys = path.split(".");
    if (keys[0]! in result) result = stampAt(result, keys, nature) as Record<string, unknown>;
  }
  return result;
}

/** A label of the legend: a page, a document or an embedded window. */
const LABEL = /\b[PDE]\d{2,}\b/g;

/**
 * Per part of the evidence, the pages on which a row says code measured something: the labels in
 * the row's own fields that say where (`page`, `pages`, `firstPage`, `seenIn`, `on`, `seenAt`).
 * A part without such a row is left out.
 */
export function pagesWithMeasurements(evidence: Record<string, unknown>): Record<string, string[]> {
  const result: Record<string, string[]> = {};
  for (const [part, value] of Object.entries(evidence)) {
    const pages = new Set<string>();
    const walk = (node: unknown): void => {
      if (Array.isArray(node)) return node.forEach(walk);
      if (node === null || typeof node !== "object") return;
      const row = node as Record<string, unknown>;
      if (row.aard === "meting") {
        for (const field of ["page", "pages", "firstPage", "seenIn", "on", "seenAt"]) {
          for (const text of [row[field]].flat()) if (typeof text === "string") for (const label of text.match(LABEL) ?? []) pages.add(label);
        }
      }
      for (const child of Object.values(row)) if (child !== null && typeof child === "object") walk(child);
    };
    walk(value);
    if (pages.size > 0) result[part] = [...pages].sort();
  }
  return result;
}
