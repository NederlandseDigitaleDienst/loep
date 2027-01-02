import type { SweepCandidate } from "./sweep-candidates.ts";
import type { RunData } from "./rundata.ts";
import type { Candidate } from "./verdict.ts";
import { pageOfState } from "./extractors.ts";

/**
 * Rows of a dossier that measured what a criterion forbids: under a fixed threshold, or a function that a press
 * or a key set off. A judge can read past such a row, and until now nothing held a pass against it; only what an
 * engine failed (`engineRules`) and what text spacing cut off (`pass_explains`) needed an answer. Each list with
 * rows is one candidate, with every place in `places`, so setting it aside takes a look of one's own.
 *
 * Only what is a defect unless an exception of the norm applies belongs here. A row that needs looking at before
 * it says anything ("aard": "kandidaat") does not: that would make a candidate of nearly every list on every site.
 */
interface MeasuredList {
  criterion: string;
  /** Runs through objects and lists, as in `ROW_NATURE_PATHS`. */
  path: string;
  noteNl: string;
  /** Which rows of the list count, seen next to the others; without it, all. */
  only?: (row: Row, rows: Row[]) => boolean;
  /** Leaves out an embedded window, which the sweep opened as a page of its own. */
  notEmbedded?: true;
}

type Row = Record<string, unknown>;

/** Up to this wide at 320, a page loses something only when text or a control falls outside, which rule R1 of 1.4.10 leaves to the judge. */
const SIDEWAYS_AT_320 = 329;

/** Parts of a table, which 1.4.10 lets scroll in two directions. */
const TABLE_PARTS = new Set(["table", "caption", "thead", "tbody", "tfoot", "tr", "th", "td"]);

/** Whether a page scrolls sideways at 320 pixels by more than a few pixels, for something else than a table. */
const scrollsPastATable = (row: Row): boolean =>
  Number(row.scrollWidth) > SIDEWAYS_AT_320 && !(Array.isArray(row.pastEdge) && row.pastEdge.length > 0 && row.pastEdge.every((part) => isRow(part) && TABLE_PARTS.has(String(part.tag))));

/**
 * Whether pressing set off the function of this control. Not so: what letting go elsewhere undid, a slider or list of
 * the browser that moves on pressing by itself (#867), a change that three controls or more had alike, such as news that moves
 * on ("Ja" and "Nee" may give the same answer, so two say nothing), and in an opened state a press that only made something go away.
 */
function actsOnDown(row: Row, rows: Row[]): boolean {
  if (row.undoneByReleasingElsewhere === true || (typeof row.kind === "string" && /^(input|select|textarea)\b/.test(row.kind))) return false;
  if (new Set(rows.filter((other) => other.changeOnDown === row.changeOnDown).map((other) => other.control)).size > 2) return false;
  const down = isRow(row.details) && isRow(row.details.onDown) ? row.details.onDown : null;
  const onlyClosed = down !== null && Array.isArray(down.appeared) && down.appeared.length === 0 && !down.dialogs && !down.navigated && !down.url;
  return !(typeof row.state === "string" && onlyClosed);
}

const TOO_LITTLE_CONTRAST_NL = "loep mat tekst met minder contrast dan de eis. Ga per rij na of een uitzondering geldt; kijk ook of de tekst op die plek echt te zien is.";
const TOO_CLOSE_NL = "loep mat bedieningselementen kleiner dan 24 bij 24 pixels, te dicht bij een ander doel. Ga per rij na of een uitzondering geldt.";
const TEXT_LOST_NL = "Bij alleen de tekst twee keer zo groot valt hier tekst weg of groeit ze niet mee. Ga na of de lezer iets mist.";
const KEY_NL = "Een losse toets deed hier bij herhaling iets op de pagina. Ga na of de sneltoets uit te zetten of te wijzigen is, of alleen met focus werkt.";

/** The place in this list is the number of the candidate, so a new entry goes at the end: verdicts keep their stamps. */
const MEASURED_LISTS: MeasuredList[] = [
  { criterion: "1.4.3", path: "contrast.failed", noteNl: TOO_LITTLE_CONTRAST_NL },
  { criterion: "1.4.3", path: "contrast.states.failedLight", noteNl: TOO_LITTLE_CONTRAST_NL },
  { criterion: "1.4.3", path: "contrast.states.failedDark", noteNl: TOO_LITTLE_CONTRAST_NL },
  { criterion: "1.4.3", path: "contrast.hoverAndFocus.failed", noteNl: `Bij aanwijzen of focus: ${TOO_LITTLE_CONTRAST_NL}` },
  { criterion: "2.5.8", path: "targetSize.smallerThanMinimum", noteNl: TOO_CLOSE_NL },
  { criterion: "2.5.8", path: "targetSize.at320.smallerThanMinimum", noteNl: `Op 320 pixels breed: ${TOO_CLOSE_NL}` },
  { criterion: "2.5.8", path: "targetSize.states.smallerThanMinimum", noteNl: TOO_CLOSE_NL },
  // Without a ratio there is no indicator, which is 2.4.7; an embedded window is measured against whatever it shows at that moment.
  { criterion: "1.4.11", path: "uiContrast.focusIndicators.below3to1", noteNl: "De focusaanduiding haalt hier geen 3:1. Ga per rij na of de site haar zelf vormgaf, of de browser.", only: (row) => typeof row.ratio === "number" && row.tag !== "iframe" },
  { criterion: "1.4.10", path: "reflow.pagesWithHorizontalScroll", noteNl: "Deze pagina schuift op 320 pixels breed opzij, en niet alleen door een tabel. Ga na of een uitzondering geldt.", only: scrollsPastATable },
  // What zooming the whole page does show is no loss: the norm asks for one way that works.
  { criterion: "1.4.4", path: "zoom.textScaling.newlyClippedText", noteNl: TEXT_LOST_NL, only: (row) => row.textLost !== false && row.alsoClippedAt200PercentZoom !== false },
  { criterion: "1.4.4", path: "zoom.textScaling.textGone", noteNl: TEXT_LOST_NL, only: (row) => row.alsoNotVisibleAt200PercentZoom !== false },
  { criterion: "1.4.4", path: "zoom.textScaling.byNeither", noteNl: TEXT_LOST_NL },
  { criterion: "2.5.2", path: "pointer.downEventProbe.actedOnDown", noteNl: "Dit onderdeel deed al iets bij het indrukken van de muis, en loslaten ernaast draaide het niet terug. Ga na of dat hier niet anders kan.", only: actsOnDown },
  // In an embedded window the key was pressed with the focus inside it, which the norm allows.
  { criterion: "2.1.4", path: "singleKeys.reactions", noteNl: KEY_NL, notEmbedded: true },
  { criterion: "2.1.4", path: "singleKeys.states.reactions", noteNl: KEY_NL },
  { criterion: "1.4.10", path: "reflow.pagesCuttingOff", noteNl: "Deze pagina is op 320 pixels breder dan het venster, schuift niet opzij en kapt af wat voorbij de rand staat. Ga na of een bezoeker het op een andere manier in beeld krijgt, zoals met knoppen.", only: (row) => Number(row.scrollWidth) > SIDEWAYS_AT_320 },
  { criterion: "1.4.3", path: "contrast.chosenOption.failed", noteNl: `Met pijl omlaag aangewezen in een open lijst: ${TOO_LITTLE_CONTRAST_NL}` },
  { criterion: "1.4.3", path: "revealedContent.answers.failed", noteNl: `Na een antwoord op een vraag: ${TOO_LITTLE_CONTRAST_NL}` },
  { criterion: "3.1.2", path: "language.shortNames.rows", noteNl: "Deze link of knop is in een andere taal dan de taal die er in de code voor geldt. Meet haar met `loep lang` en ga per rij na of een uitzondering geldt, zoals een eigennaam." },
  { criterion: "1.3.2", path: "readingOrder.behindLayers.rows", noteNl: "Een laag bedekt hier het hele venster, en hulpsoftware leest de onzichtbare pagina voor vóór of midden in die laag. Open de toestand, doe `loep order` en lees `behindLayer`.", only: (row) => row.breaksSequence === true },
];

/** At most this many places are written out; the dossier lists them all. */
const PLACES = 12;

const isRow = (value: unknown): value is Row => value !== null && typeof value === "object" && !Array.isArray(value);

/** The rows at the end of a path, each with the state it was measured in, when a list on the way was one of states. */
function rowsAt(value: unknown, keys: string[], state: string | null): { row: Row; state: string | null }[] {
  if (Array.isArray(value)) return value.flatMap((item) => rowsAt(item, keys, state));
  if (!isRow(value)) return [];
  const own = typeof value.state === "string" ? value.state : state;
  const [key, ...rest] = keys;
  return key === undefined ? [{ row: value, state: own }] : rowsAt(value[key], rest, own);
}

/** The words a row has for the element it is about: its name, or else its text, or else where it stands. */
function nameOf(row: Row): string {
  const example = Array.isArray(row.examples) && isRow(row.examples[0]) ? row.examples[0] : {};
  const words = [row.control, row.name, row.accessibleName, row.text, row.key, example.text, row.where, example.where].find((text) => typeof text === "string" && text.trim() !== "");
  if (typeof words === "string") return words.replace(/\s+/g, " ").trim().slice(0, 80);
  return typeof row.tag === "string" ? `${row.tag} zonder naam` : "de pagina";
}

/** The first page of the legend that a row names. */
function pageIn(row: Row, labels: Set<string>): string | null {
  const examples = Array.isArray(row.examples) ? row.examples.filter(isRow).map((example) => example.page) : [];
  const texts = [row.firstPage, row.page, ...examples, row.pages, row.on, row.seenIn, row.seenAt].flat().filter((text): text is string => typeof text === "string");
  for (const text of texts) for (const label of text.match(/\b[PDE]\d{2,}\b/g) ?? []) if (labels.has(label)) return label;
  // "alle" pages: the first is as good as any.
  return typeof row.pages === "string" && row.pages !== "" ? ([...labels][0] ?? null) : null;
}

/** The candidates for one criterion from the evidence of its own dossier, `S-R01` and on. */
export function dossierCandidates(run: RunData, criterion: string, evidence: Row): Candidate[] {
  const labels = new Set(run.pages.map((page) => page.label));
  const embedded = new Set(run.pages.filter((page) => page.item.kind === "embedded").map((page) => page.label));
  return MEASURED_LISTS.flatMap((list, index) => {
    if (list.criterion !== criterion) return [];
    const listed = rowsAt(evidence, list.path.split("."), null);
    const rows = listed.map(({ row }) => row);
    const found = listed
      .filter(({ row }) => list.only?.(row, rows) ?? true)
      .flatMap(({ row, state }) => {
        const opened = state === null ? undefined : run.siteStates?.states.find((entry) => entry.id === state);
        const page = pageIn(row, labels) ?? (opened ? (pageOfState(run, opened)?.label ?? null) : null);
        return page && !(list.notEmbedded && embedded.has(page)) ? [{ page, place: `${state ?? page}: ${nameOf(row)}` }] : [];
      });
    const [first] = found;
    if (!first) return [];
    const places = [...new Set(found.map(({ place }) => place))];
    const shot = run.pages.find((page) => page.label === first.page);
    const candidate: SweepCandidate = {
      criterion,
      page: first.page,
      where: first.place,
      ...(places.length > 1 ? { places: [...places.slice(0, PLACES), ...(places.length > PLACES ? [`en ${places.length - PLACES} andere, zie ${list.path}`] : [])] } : {}),
      evidence: shot ? [`${shot.dir}/screenshot-light.png`] : [],
      noteNl: list.noteNl,
      support: "gemeten",
    };
    return [{ id: `S-R${String(index + 1).padStart(2, "0")}`, ...candidate }];
  });
}
