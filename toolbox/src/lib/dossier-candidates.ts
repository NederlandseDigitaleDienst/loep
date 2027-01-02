import type { RunData } from "./rundata.ts";
import type { Candidate } from "./verdict.ts";
import { pageOfState } from "./extractors.ts";

/**
 * Rows of a dossier that point at a defect: measured against a fixed threshold, or a pattern that needs looking at.
 * A judge can read past such a row, and nothing held a verdict against it: nearly every defect missed on the test
 * sites stood in a list nobody had said anything about. So the rows of each list are candidates, at most
 * `ROWS_PER_CANDIDATE` in one, and every row gets a ruling (`rowProblems` in verdict.ts).
 *
 * Every list of `ROW_NATURE_PATHS` is here or in `RULED_ELSEWHERE`; a test holds to that.
 */
interface PointingList {
  criterion: string;
  /** Runs through objects and lists, as in `ROW_NATURE_PATHS`. */
  path: string;
  noteNl: string;
  /** Without it the rows were measured against a threshold; with it they only point at a place to look. */
  lead?: true;
  /** Which rows of the list count, seen next to the others; without it, all. */
  only?: (row: Row, rows: Row[]) => boolean;
  /** Leaves out what the list at this path names in the same words: the same row at another width. */
  besides?: string;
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

/** Whether an opened state scrolls sideways or cuts off at 320 pixels where the page it opened on does not. */
const statePastEdge = (row: Row): boolean =>
  (row.horizontalScroll === true && row.pageAlsoScrolls !== true && scrollsPastATable(row)) || (Array.isArray(row.cutOffPastEdge) && row.pageAlsoCutsOff !== true && Number(row.scrollWidth) > SIDEWAYS_AT_320);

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

const NO_AUTOCOMPLETE = "persoonsgegeven zonder autocomplete";
const TEXT_NOT_IN_NAME = "zichtbare tekst zit niet in toegankelijke naam";
const flagsOf = (row: Row): unknown[] => (Array.isArray(row.flags) ? row.flags : []);
/** Whether a row has a flag besides these, which say nothing for the criterion or are ruled on at another. */
const flaggedBeyond =
  (...others: string[]) =>
  (row: Row): boolean =>
    flagsOf(row).some((flag) => !others.includes(String(flag)));

/** Whether a detector read a text in another language than the code says; most names are too short for one to say anything. */
const readAsAnotherLanguage = (row: Row): boolean =>
  typeof row.declaredLang === "string" && Object.values(isRow(row.detected) ? row.detected : {}).some((language) => typeof language === "string" && language !== row.declaredLang!.toString().toLowerCase().split(/[-_]/)[0]);

const TOO_LITTLE_CONTRAST_NL = "loep mat tekst met minder contrast dan de eis. Ga per rij na of een uitzondering geldt; kijk ook of de tekst op die plek echt te zien is.";
const TOO_CLOSE_NL = "loep mat bedieningselementen kleiner dan 24 bij 24 pixels, te dicht bij een ander doel. Ga per rij na of een uitzondering geldt.";
const TEXT_LOST_NL = "Bij alleen de tekst twee keer zo groot valt hier tekst weg of groeit ze niet mee. Ga na of de lezer iets mist.";
const KEY_NL = "Een losse toets deed hier bij herhaling iets op de pagina. Ga na of de sneltoets uit te zetten of te wijzigen is, of alleen met focus werkt.";

/** The place in this list is the number of the candidate, so a new entry goes at the end: verdicts keep their stamps. */
export const POINTING_LISTS: PointingList[] = [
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
  { criterion: "3.1.2", path: "language.shortNames.rows", noteNl: "Deze link of knop is in een andere taal dan de taal die er in de code voor geldt. Meet haar met `loep lang` en ga per rij na of een uitzondering geldt, zoals een eigennaam.", lead: true },
  { criterion: "1.3.2", path: "readingOrder.behindLayers.rows", noteNl: "Een laag bedekt hier het hele venster, en hulpsoftware leest de onzichtbare pagina voor vóór of midden in die laag. Open de toestand, doe `loep order` en lees `behindLayer`.", lead: true, only: (row) => row.breaksSequence === true },
  // From here on also lists that only point at a place to look: each row gets a ruling just the same.
  { criterion: "2.5.2", path: "pointer.downEventProbe.actedAfterReleaseElsewhere", noteNl: "Dit onderdeel deed iets terwijl de muis ernaast werd losgelaten. Ga na of de functie zo toch uitgevoerd wordt en of ze terug te draaien is.", only: (row) => row.undoneByReleasingElsewhere !== true },
  { criterion: "1.4.10", path: "reflow.elementsWiderThanViewport", noteNl: "Dit element is breder dan een venster van 320 pixels. Ga na of de lezer er opzij voor moet schuiven of iets mist.", lead: true },
  { criterion: "1.4.10", path: "reflow.clippedText", noteNl: "Deze tekst is op 320 pixels breed afgekapt. Ga na of de lezer iets mist wat nergens anders te lezen is.", lead: true },
  { criterion: "1.4.10", path: "reflow.controlsNotVisibleAtThisSize", noteNl: "Dit bedieningselement is op 320 pixels breed niet te zien. Ga na of het op een andere manier te bereiken is, zoals in een menu.", lead: true },
  { criterion: "1.4.10", path: "reflow.states.rows.elementsWiderThanViewport.examples", noteNl: "In deze geopende toestand is dit element op 320 pixels breed breder dan het venster. Ga na of de lezer iets mist.", lead: true },
  { criterion: "1.4.10", path: "reflow.states.rows.clippedText.examples", noteNl: "In deze geopende toestand is deze tekst op 320 pixels breed afgekapt. Ga na of de lezer iets mist wat nergens anders te lezen is.", lead: true },
  { criterion: "1.4.10", path: "reflow.states.rows.controlsNotVisibleAtThisSize.examples", noteNl: "In deze geopende toestand is dit bedieningselement op 320 pixels breed niet te zien. Ga na of het op een andere manier te bereiken is.", lead: true },
  { criterion: "1.4.4", path: "zoom.elementsWiderThanViewport", noteNl: "Dit element is op 200% zoom breder dan het venster. Ga na of de lezer iets mist.", lead: true },
  { criterion: "1.4.4", path: "zoom.clippedText", noteNl: "Deze tekst is op 200% zoom afgekapt. Ga na of de lezer iets mist wat nergens anders te lezen is.", lead: true },
  { criterion: "1.4.4", path: "zoom.controlsNotVisibleAtThisSize", noteNl: "Dit bedieningselement is op 200% zoom niet te zien. Ga na of het op een andere manier te bereiken is.", lead: true },
  { criterion: "1.4.4", path: "zoom.states.rows.elementsWiderThanViewport.examples", noteNl: "In deze geopende toestand is dit element op 200% zoom breder dan het venster. Ga na of de lezer iets mist.", lead: true },
  { criterion: "1.4.4", path: "zoom.states.rows.clippedText.examples", noteNl: "In deze geopende toestand is deze tekst op 200% zoom afgekapt. Ga na of de lezer iets mist wat nergens anders te lezen is.", lead: true },
  { criterion: "1.4.4", path: "zoom.states.rows.controlsNotVisibleAtThisSize.examples", noteNl: "In deze geopende toestand is dit bedieningselement op 200% zoom niet te zien. Ga na of het op een andere manier te bereiken is.", lead: true },
  { criterion: "1.3.4", path: "orientation.clippedText", noteNl: "Deze tekst is in een gedraaid venster afgekapt. Ga na of de inhoud in die stand nog te gebruiken is.", lead: true },
  { criterion: "2.5.3", path: "labelInName.notContained", noteNl: "De zichtbare tekst staat niet zo in de toegankelijke naam. Ga per rij na of het label van het onderdeel in de naam ontbreekt." },
  { criterion: "2.5.3", path: "labelInName.noName", noteNl: "Dit onderdeel toont tekst en heeft geen toegankelijke naam. Ga na of dat zo is.", only: (row) => textOf(row.visibleText) !== "" && row.role !== "main" },
  { criterion: "4.1.2", path: "controls.flagged", noteNl: "Bij dit bedieningselement klopt iets niet aan naam, rol of waarde (`flags` in het dossier). Ga per rij na wat hulpsoftware krijgt.", only: flaggedBeyond(NO_AUTOCOMPLETE, TEXT_NOT_IN_NAME) },
  { criterion: "4.1.2", path: "controls.inStates.rows", noteNl: "Bij dit bedieningselement, dat pas in een geopende toestand te zien is, klopt iets niet aan naam, rol of waarde (`flags` in het dossier). Ga per rij na wat hulpsoftware krijgt.", only: flaggedBeyond(NO_AUTOCOMPLETE, TEXT_NOT_IN_NAME) },
  { criterion: "1.3.5", path: "controls.flagged", noteNl: "Dit veld lijkt een persoonsgegeven te vragen en heeft geen autocomplete. Ga na of het gegeven in de lijst van het criterium staat.", lead: true, only: (row) => flagsOf(row).includes(NO_AUTOCOMPLETE) },
  { criterion: "1.3.5", path: "controls.inStates.rows", noteNl: "Dit veld, dat pas in een geopende toestand te zien is, lijkt een persoonsgegeven te vragen en heeft geen autocomplete. Ga na of het gegeven in de lijst van het criterium staat.", lead: true, only: (row) => flagsOf(row).includes(NO_AUTOCOMPLETE) },
  { criterion: "2.5.3", path: "controls.inStates.rows", noteNl: "In een geopende toestand staat de zichtbare tekst niet zo in de toegankelijke naam. Ga per rij na of het label van het onderdeel in de naam ontbreekt.", only: (row) => flagsOf(row).includes(TEXT_NOT_IN_NAME) },
  { criterion: "4.1.2", path: "settings.stateNotReported", noteNl: "Na bedienen veranderde de toestand in de code niet mee. Ga na of de site een toestand toont die hulpsoftware niet krijgt.", lead: true },
  { criterion: "2.1.1", path: "controls.clickableNotFocusable.rows", noteNl: "Dit element reageert op klikken en is geen gewoon bedieningselement. Ga na of dezelfde functie met het toetsenbord te bereiken is.", lead: true, only: (row) => row.tabStop !== true },
  { criterion: "2.1.1", path: "keyboard.widgetItemsNotReached", noteNl: "De Tab-loop kwam hier niet. Ga na of het onderdeel met pijltoetsen of een andere toets te bereiken is.", lead: true },
  { criterion: "2.4.11", path: "keyboard.walkedBack.covered", noteNl: "Bij teruglopen lag er iets over dit onderdeel. Ga na of er nog een deel van te zien is als het de focus heeft.", lead: true },
  { criterion: "1.4.3", path: "contrast.cantTell", noteNl: "De achtergrond is niet egaal of niet te meten. Bekijk de tekst van dichtbij en meet het slechtste geval.", lead: true },
  { criterion: "1.4.3", path: "contrast.hoverAndFocus.cantTell", noteNl: "Bij aanwijzen of focus is het contrast niet vast te stellen. Bekijk de tekst van dichtbij en meet het slechtste geval.", lead: true },
  { criterion: "1.4.3", path: "contrast.chosenOption.cantTell", noteNl: "Van de met pijl omlaag aangewezen keuze is het contrast niet vast te stellen. Bekijk haar van dichtbij en meet het slechtste geval.", lead: true },
  { criterion: "1.4.3", path: "revealedContent.answers.cantTell", noteNl: "Na een antwoord op een vraag is het contrast van deze tekst niet vast te stellen. Bekijk haar van dichtbij en meet het slechtste geval.", lead: true },
  { criterion: "4.1.3", path: "regionReads.regions", noteNl: "Dit statusgebied leest veel in één keer voor. Ga na wat de melding zelf is en of een hoorder haar eruit haalt.", lead: true },
  { criterion: "1.4.11", path: "uiContrast.controls.candidates", noteNl: "De rand of vulling van dit onderdeel haalt geen 3:1. Ga na of ze nodig is om het onderdeel te herkennen.", lead: true },
  { criterion: "1.4.11", path: "uiContrast.graphics.candidates", noteNl: "Dit beeld haalt geen 3:1 met de omgeving. Ga na of het nodig is om de inhoud te begrijpen.", lead: true },
  { criterion: "1.4.11", path: "uiContrast.pointedAt.candidates", noteNl: "Bij aanwijzen haalt dit onderdeel geen 3:1. Ga na of dat nodig is om het te herkennen.", lead: true },
  { criterion: "1.4.11", path: "uiContrast.pointedAt.cantTell", noteNl: "Bij aanwijzen is het contrast niet vast te stellen. Bekijk het van dichtbij.", lead: true },
  { criterion: "1.3.1", path: "headings.candidates.headingsWithoutContent", noteNl: "Onder deze kop staat geen inhoud voor de volgende kop. Ga na of de tekst een kop is, en of het niveau klopt.", lead: true },
  { criterion: "1.3.1", path: "headings.candidates.boldLeads", noteNl: "Deze tekst is vet en staat boven of voor andere tekst. Ga per rij na of ze als kop werkt en niet als kop is gemarkeerd.", lead: true },
  { criterion: "1.3.1", path: "headings.candidates.dashLines", noteNl: "Deze regels beginnen met een streepje. Ga na of het een opsomming is die niet als lijst is gemarkeerd.", lead: true },
  { criterion: "1.3.1", path: "headings.candidates.cardTitlesAtSectionLevel", noteNl: "Deze kaarttitel heeft hetzelfde niveau als de kop van het blok erboven. Ga na of ze eronder valt.", lead: true },
  { criterion: "1.3.1", path: "headings.inStates.candidates.headingsWithoutContent", noteNl: "In deze geopende toestand staat onder de kop geen inhoud. Ga na of de tekst een kop is, en of het niveau klopt.", lead: true },
  { criterion: "1.3.1", path: "headings.inStates.candidates.boldLeads", noteNl: "In deze geopende toestand staat vette tekst boven of voor andere tekst. Ga per rij na of ze als kop werkt en niet als kop is gemarkeerd.", lead: true },
  { criterion: "1.3.1", path: "headings.inStates.candidates.dashLines", noteNl: "In deze geopende toestand beginnen regels met een streepje. Ga na of het een opsomming is die niet als lijst is gemarkeerd.", lead: true },
  { criterion: "1.3.1", path: "headings.inStates.candidates.cardTitlesAtSectionLevel", noteNl: "In deze geopende toestand heeft een kaarttitel hetzelfde niveau als de kop van het blok erboven. Ga na of ze eronder valt.", lead: true },
  { criterion: "1.3.2", path: "headings.contentBeforeHeading.rows", noteNl: "In de code staat inhoud van dit blok voor de kop. Ga na of de betekenis daardoor verandert.", lead: true },
  { criterion: "1.3.2", path: "headings.inStates.candidates.beforeHeading", noteNl: "In deze geopende toestand staat inhoud van dit blok in de code voor de kop. Ga na of de betekenis daardoor verandert.", lead: true },
  { criterion: "1.3.2", path: "readingOrder.wide.jumps", noteNl: "De volgorde van de code springt hier over het scherm. Ga na of de betekenis verandert als je de code volgt.", lead: true },
  { criterion: "1.3.2", path: "readingOrder.wide.cssOrder", noteNl: "De stijl geeft dit element een andere plek dan de code. Ga na of de betekenis verandert als je de code volgt.", lead: true },
  { criterion: "1.3.2", path: "readingOrder.wide.reversed", noteNl: "De stijl draait hier de volgorde van de code om. Ga na of de betekenis verandert als je de code volgt.", lead: true },
  { criterion: "1.3.2", path: "readingOrder.wide.positioned", noteNl: "Dit element staat los van zijn plek in de code. Ga na of de betekenis verandert als je de code volgt.", lead: true },
  { criterion: "1.3.2", path: "readingOrder.at320.jumps", noteNl: "Op 320 pixels breed: de volgorde van de code springt hier over het scherm. Ga na of de betekenis verandert als je de code volgt.", lead: true, besides: "readingOrder.wide.jumps" },
  { criterion: "1.3.2", path: "readingOrder.at320.cssOrder", noteNl: "Op 320 pixels breed: de stijl geeft dit element een andere plek dan de code. Ga na of de betekenis verandert als je de code volgt.", lead: true, besides: "readingOrder.wide.cssOrder" },
  { criterion: "1.3.2", path: "readingOrder.at320.reversed", noteNl: "Op 320 pixels breed: de stijl draait hier de volgorde van de code om. Ga na of de betekenis verandert als je de code volgt.", lead: true, besides: "readingOrder.wide.reversed" },
  { criterion: "1.3.2", path: "readingOrder.at320.positioned", noteNl: "Op 320 pixels breed: dit element staat los van zijn plek in de code. Ga na of de betekenis verandert als je de code volgt.", lead: true, besides: "readingOrder.wide.positioned" },
  { criterion: "1.3.2", path: "readingOrder.states.jumps", noteNl: "In een geopende toestand: de volgorde van de code springt hier over het scherm. Ga na of de betekenis verandert als je de code volgt.", lead: true },
  { criterion: "1.3.2", path: "readingOrder.states.cssOrder", noteNl: "In een geopende toestand: de stijl geeft dit element een andere plek dan de code. Ga na of de betekenis verandert als je de code volgt.", lead: true },
  { criterion: "1.3.2", path: "readingOrder.states.reversed", noteNl: "In een geopende toestand: de stijl draait hier de volgorde van de code om. Ga na of de betekenis verandert als je de code volgt.", lead: true },
  { criterion: "1.3.2", path: "readingOrder.states.positioned", noteNl: "In een geopende toestand: dit element staat los van zijn plek in de code. Ga na of de betekenis verandert als je de code volgt.", lead: true },
  { criterion: "1.3.2", path: "readingOrder.spacedText.candidates", noteNl: "Spaties of regels zetten deze tekst op haar plek. Ga na of ze in de volgorde van de code nog te begrijpen is.", lead: true },
  { criterion: "3.1.2", path: "language.textBlocks.rows", noteNl: "Deze tekst lijkt in een andere taal te staan dan de code zegt. Lees haar en ga na welke taal het is.", lead: true },
  { criterion: "3.1.2", path: "language.textAlternativesAndNames.rows", noteNl: "Dit tekstalternatief of deze naam lijkt in een andere taal te staan dan de code zegt. Ga na welke taal het is.", lead: true, only: readAsAnotherLanguage },
  { criterion: "3.1.1", path: "language.pagesInAnotherLanguage.rows", noteNl: "Deze pagina lijkt in een andere taal te staan dan de code zegt. Ga na welke taal de meeste tekst heeft.", lead: true },
  { criterion: "1.4.5", path: "images.textInPictures.withText", noteNl: "In dit beeld staat tekst. Ga na of die tekst nodig is en ook als gewone tekst op de pagina kan staan.", lead: true },
  { criterion: "2.4.4", path: "links.flagged", noteNl: "Van deze link zegt de tekst misschien niet waar hij heen gaat (`flags` in het dossier). Ga per rij na of de link met de tekst eromheen duidelijk is.", lead: true, only: flaggedBeyond("opent nieuw venster") },
  { criterion: "2.4.4", path: "links.inStates.flagged", noteNl: "Van deze link, die pas in een geopende toestand te zien is, zegt de tekst misschien niet waar hij heen gaat (`flags` in het dossier). Ga per rij na of de link met de tekst eromheen duidelijk is.", lead: true, only: flaggedBeyond("opent nieuw venster") },
  { criterion: "2.4.2", path: "titles.duplicateTitles", noteNl: "Meer pagina's hebben deze titel. Ga na of de titel zegt waar elk van die pagina's over gaat.", lead: true },
  { criterion: "2.2.1", path: "timing.limits.timers", noteNl: "Deze timer deed iets op de pagina. Ga na of hij de bezoeker een tijdslimiet oplegt.", lead: true, only: (row) => row.limit !== "geen tijdslimiet" },
  { criterion: "3.3.4", path: "formErrors.confirmation.rows", noteNl: "Bij dit formulier is geen stap gezien om te controleren, te bevestigen of terug te draaien. Ga na of het criterium voor dit formulier geldt.", lead: true },
  { criterion: "3.3.4", path: "formErrors.confirmation.undecided", noteNl: "Van dit formulier is niet vastgesteld of er een controlestap is. Ga dat na.", lead: true },
  { criterion: "1.4.10", path: "reflow.states.rows", noteNl: "Met deze toestand open schuift de pagina op 320 pixels breed opzij of kapt ze af wat voorbij de rand staat, en zonder die toestand niet. Ga na of een uitzondering geldt.", only: statePastEdge },
];

/** The pointing lists that are no candidate here, each with why not. */
export const RULED_ELSEWHERE: Record<string, string> = {
  "engine.results": "a verdict names every rule that failed (`engineRules`)",
  "engine.inDialogs.rows": "a verdict names every rule that failed (`engineRules`)",
  "colourOnly.groups": "S-C, from sweep-candidates.ts",
  "formErrors.afterFilledSubmit.states.messages": "S-K, from sweep-candidates.ts",
  "zoom.pagesWithHorizontalScroll": "scrolling sideways at 200% is no failure of 1.4.4; what falls outside is in elementsWiderThanViewport",
  "labelInName.noVisibleText": "without visible text there is nothing the name has to contain; a missing name is 4.1.2",
  "keyShortcuts.keyListeners": "the sweep pressed the keys: what one did is in singleKeys.reactions",
};

/** As many rows in one candidate as one look at a page can answer; a longer list becomes more candidates. */
const ROWS_PER_CANDIDATE = 8;
/**
 * At most this many candidates from one list, fewer when its rows only point at a place to look: fourteen such lists
 * go to 1.3.2 alone. What is left over is one row at the end, which gets a ruling too, and the dossier lists it.
 */
const CANDIDATES_PER_LIST = { measured: 4, lead: 2 } as const;

const isRow = (value: unknown): value is Row => value !== null && typeof value === "object" && !Array.isArray(value);

/** The rows at the end of a path, each with the state it was measured in, when a list on the way was one of states. */
function rowsAt(value: unknown, keys: string[], state: string | null): { row: Row; state: string | null }[] {
  if (Array.isArray(value)) return value.flatMap((item) => rowsAt(item, keys, state));
  if (!isRow(value)) return [];
  // A row that only opened states showed lists them; the first is the one to open.
  const own = typeof value.state === "string" ? value.state : Array.isArray(value.states) && typeof value.states[0] === "string" ? value.states[0] : state;
  const [key, ...rest] = keys;
  return key === undefined ? [{ row: value, state: own }] : rowsAt(value[key], rest, own);
}

const MAX_WORDS = 80;
const textOf = (value: unknown): string => (typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "");
/** The fields that name what a row is about, the most telling first. */
const NAMING = ["control", "name", "accessibleName", "boldText", "cardTitle", "heading", "submitControl", "firstLine", "title", "visibleText", "text", "key", "image", "layer", "where", "html"] as const;

/** The words a row has for the element it is about: its name, or else its text, or else where it stands. */
function nameOf(row: Row): string {
  const example = Array.isArray(row.examples) && isRow(row.examples[0]) ? row.examples[0] : {};
  // Two places in the order of the code, such as a jump: both, for the row is about the step between them.
  if (textOf(row.from) !== "" && textOf(row.to) !== "") return `${textOf(row.from).slice(0, MAX_WORDS / 2)} > ${textOf(row.to).slice(0, MAX_WORDS / 2)}`;
  const words = [...NAMING.map((field) => row[field]), Array.isArray(row.lines) ? row.lines.filter((line) => typeof line === "string").join(" / ") : "", example.text, example.where].map(textOf).find((text) => text !== "");
  if (words) return words.slice(0, MAX_WORDS);
  return typeof row.tag === "string" ? `${row.tag} zonder naam` : "de pagina";
}

/** The pages of the legend that a row names, and whether it is on more than those: a long list ends in "+8", and "alle" names none. */
function pagesIn(row: Row, labels: Set<string>): { pages: string[]; more: boolean } {
  const examples = Array.isArray(row.examples) ? row.examples.filter(isRow).map((example) => example.page) : [];
  const texts = [row.firstPage, row.page, ...examples, row.pages, row.on, row.seenIn, row.capturedOn, row.seenAt].flat().filter((text): text is string => typeof text === "string");
  const pages = [...new Set(texts.flatMap((text) => text.match(/\b[PDE]\d{2,}\b/g) ?? []).filter((label) => labels.has(label)))];
  return { pages, more: [row.pages, row.on].some((text) => typeof text === "string" && /\+\d|^alle\b/.test(text)) };
}

/** The candidates for one criterion from the evidence of its own dossier, `S-R01` and on. */
export function dossierCandidates(run: RunData, criterion: string, evidence: Row): Candidate[] {
  const labels = new Set(run.pages.map((page) => page.label));
  const embedded = new Set(run.pages.filter((page) => page.item.kind === "embedded").map((page) => page.label));
  return POINTING_LISTS.flatMap((list, index) => {
    if (list.criterion !== criterion) return [];
    const listed = rowsAt(evidence, list.path.split("."), null);
    const rows = listed.map(({ row }) => row);
    const named = new Set(list.besides ? rowsAt(evidence, list.besides.split("."), null).map(({ row }) => nameOf(row)) : []);
    const found = listed
      .filter(({ row }) => (list.only?.(row, rows) ?? true) && !named.has(nameOf(row)))
      .flatMap(({ row, state }) => {
        const opened = state === null ? undefined : run.siteStates?.states.find((entry) => entry.id === state);
        // A row that names no page is never left out: it is at the first, and its words say what it is about.
        const { pages, more } = pagesIn(row, labels);
        const page = pages[0] ?? (opened ? pageOfState(run, opened)?.label : undefined) ?? [...labels][0];
        return page && !(list.notEmbedded && embedded.has(page)) ? [{ page, pages: pages.length > 0 ? pages : [page], more, state, at: state ?? page, name: nameOf(row) }] : [];
      });
    // The same words on more pages are one row: a part of the template is looked at once.
    const merged = new Map<string, { page: string; at: string; name: string; pages: Set<string>; more: boolean; states: Set<string> }>();
    for (const { page, pages, more, state, at, name } of found) {
      const known = merged.get(name);
      if (known) {
        for (const label of pages) known.pages.add(label);
        known.more ||= more;
        if (state !== null) known.states.add(state);
      } else merged.set(name, { page, at, name, pages: new Set(pages), more, states: new Set(state === null ? [] : [state]) });
    }
    const all = [...merged.values()].map(({ page, at, name, pages, more, states }) => ({ page, where: `${at}: ${name}${pages.size > 1 || more ? " (ook op andere pagina's)" : ""}${states.size > 1 ? " (ook in andere toestanden)" : ""}`, pages: more ? [] : [...pages] }));
    // By page, so that one look answers as many rows of a candidate as it can.
    const order = [...labels];
    all.sort((a, b) => order.indexOf(a.page) - order.indexOf(b.page));
    const room = ROWS_PER_CANDIDATE * CANDIDATES_PER_LIST[list.lead ? "lead" : "measured"];
    const shown = all.length > room ? all.slice(0, room - 1) : all;
    const left = all.slice(shown.length);
    if (left.length > 0) shown.push({ page: left[0]!.page, where: `en ${left.length} andere, zie ${list.path}`, pages: left.some(({ pages }) => pages.length === 0) ? [] : [...new Set(left.flatMap(({ pages }) => pages))] });
    return Array.from({ length: Math.ceil(shown.length / ROWS_PER_CANDIDATE) }, (_, part): Candidate => {
      const rows = shown.slice(part * ROWS_PER_CANDIDATE, (part + 1) * ROWS_PER_CANDIDATE);
      const first = rows[0]!;
      const shot = run.pages.find((page) => page.label === first.page);
      return {
        // The first keeps the plain number, so a list that fits in one candidate has the number it always had.
        id: `S-R${String(index + 1).padStart(2, "0")}${part === 0 ? "" : String.fromCharCode(97 + part)}`,
        criterion,
        page: first.page,
        where: first.where,
        ...(rows.length > 1 ? { rows: rows.map(({ where, pages }, at) => ({ nr: at + 1, where, pages })) } : {}),
        evidence: shot ? [`${shot.dir}/screenshot-light.png`] : [],
        noteNl: list.noteNl,
        support: list.lead ? "afgeleid" : "gemeten",
      };
    });
  });
}
