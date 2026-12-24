/**
 * Where the dossier holds what decides a hard case, for a check without a language model (scripts/lastig-check.ts). Per
 * case two tests on the dossier the judge of that criterion gets: `right` is the fact that lets the good place on
 * Vennewaard pass, `seen` the fact that shows the defect on Hollerwoude. A judge without the first has to measure it, or
 * calls the place wrong; without the second the defect goes by.
 *
 * What a test does not find today stands in `gap`, with the reason. The check fails on a fact that is missing without
 * such a line, and on a line whose fact has arrived: then the line goes, and the fact is held from then on.
 * Nothing in this file is served, and whoever judges a run never reads it.
 */

type Facts = Record<string, any>;

export interface Look {
  /** The dossier of a criterion, as `buildDossier` makes it. */
  dossier(criterion: string): Facts;
  /** The label of the page at this path (P01); "?" when it is not in the sample, so no test finds anything there. */
  page(path: string): string;
}

/** Which of the two facts is missing. */
export type GapSide = "right" | "seen" | "both";

export interface HardEvidence {
  case: string;
  /** The part of the dossier, in the words of the report. */
  whereNl: string;
  right(look: Look): boolean;
  /** Absent when the case has no wrong counterpart. */
  seen?(look: Look): boolean;
  gap?: { side: GapSide; reasonNl: string };
}

/** A statement the sweep must not make about one of the sites, because a browser shows otherwise. */
export interface FalseFact {
  id: string;
  site: "clean" | "defect";
  claimNl: string;
  stated(look: Look): boolean;
  /** Set when the sweep makes it today. */
  gapNl?: string;
}

const rows = (value: unknown): Facts[] => (Array.isArray(value) ? (value as Facts[]) : []);
const has = (value: unknown, part: string | RegExp): boolean => (typeof part === "string" ? JSON.stringify(value ?? null).includes(part) : part.test(JSON.stringify(value ?? null)));
const words = (text: unknown): string[] => String(text ?? "").toLowerCase().match(/\p{L}{3,}|\d+/gu) ?? [];
/** Whether every word longer than two letters of `part` is in `whole`. */
const within = (part: unknown, whole: unknown): boolean => words(part).every((word) => words(whole).includes(word));

const picture = (look: Look, src: RegExp): { row?: Facts; read?: Facts } => {
  const { images } = look.dossier("1.1.1").evidence;
  const at = (entry: Facts): boolean => src.test(entry.src ?? "") && (entry.pages !== undefined || !/^(blocker|component)-/.test(entry.seenOn ?? ""));
  return { row: rows(images.rows).find(at), read: [...rows(images.textInPictures.withText), ...rows(images.textInPictures.withoutText)].find(at) };
};
const document = (look: Look, criterion: string, linkText: string): Facts | undefined => rows(look.dossier(criterion).evidence.documents?.documents).find((entry) => has(entry.linkTexts, linkText));
const keyboard = (look: Look, criterion: string): Facts => look.dossier(criterion).evidence.keyboard;
const opened = (look: Look, criterion: string, trigger: string): Facts | undefined => rows(look.dossier(criterion).evidence.dialogs.dialogs).find((entry) => entry.trigger === trigger);
const film = (look: Look): Facts | undefined => rows(look.dossier("1.2.2").evidence.motion.media.perPage).flatMap((page) => rows(page.elements)).find((element) => element.whilePlaying)?.whilePlaying;
const engine = (look: Look, criterion: string, rule: string, outcome: string, path: string): boolean => rows(look.dossier(criterion).evidence.engine.results).some((entry) => entry.rule === rule && entry.outcome === outcome && has(entry.pages, look.page(path)));
/** The two sides of a focus indicator: the pixels that change with focus, or a stop where nothing changes. */
const focusCase = (id: string, stop: (row: Facts) => boolean, whereNl: string): HardEvidence => ({
  case: id,
  whereNl,
  right: (look) => rows(keyboard(look, "2.4.7").focusIndicatorSamples).some((row) => stop(row) && row.pixelShare > 0),
  seen: (look) => rows(keyboard(look, "2.4.7").noVisibleFocusChange).some(stop),
});
const SAMPLES_NL = "keyboard.focusIndicatorSamples tegenover keyboard.noVisibleFocusChange";
const HIGHLIGHT = /Het fietspad langs|De speelweide is|Het water bij/;

export const HARD_EVIDENCE: HardEvidence[] = [
  // 1.1.1
  {
    case: "1.1.1-actiebeeld", whereNl: "images: de herkende tekst in het beeld naast de kop die erbij staat (context)",
    right: (look) => { const { row, read } = picture(look, /actie/); return read !== undefined && within("Opruimdag zaterdag 9 mei", read.recognisedText) && within("Opruimdag zaterdag 9 mei", row?.context); },
    seen: (look) => { const { row, read } = picture(look, /actie/); return read !== undefined && within("Opruimdag zaterdag 9 mei", read.recognisedText) && !within("Opruimdag", row?.context); },
  },
  {
    case: "1.1.1-gebiedskaart", whereNl: "images.rows: de naam van de tekening",
    right: (look) => rows(look.dossier("1.1.1").evidence.images.rows).some((row) => row.tag === "svg" && /lijst onder de kaart/.test(row.accessibleName ?? "")),
    seen: (look) => rows(look.dossier("1.1.1").evidence.images.rows).some((row) => row.tag === "svg" && row.pages === look.page("/kaart.html") && row.hiddenFromAssistiveTech === true),
  },
  {
    case: "1.1.1-ontwerptekening", whereNl: "documents: de tekst bij de link naar de tekening",
    right: (look) => has(document(look, "1.1.1", "Ontwerptekening"), "vierkant plateau"),
    seen: (look) => has(document(look, "1.1.1", "Ontwerptekening"), "versie 2"),
  },
  {
    case: "1.1.1-jaarverslag", whereNl: "documents: afbeeldingen in de pdf en scanPages",
    right: (look) => { const pdf = document(look, "1.1.1", "Jaarverslag"); return pdf?.images.total === 0 && rows(pdf.scanPages).length === 0; },
    seen: (look) => rows(document(look, "1.1.1", "Jaarverslag")?.scanPages).length === 2,
  },
  {
    case: "1.1.1-spandoek", whereNl: "images: de tekst in de foto naast het alt",
    right: (look) => { const { row, read } = picture(look, /lopers/); return read?.crop !== undefined && /spandoek/.test(row?.alt ?? "") && within(read.recognisedText, row?.alt); },
    seen: (look) => { const { row, read } = picture(look, /bord/); return within("zwemmen verboden blauwalg", read?.recognisedText) && !within(read?.recognisedText, row?.alt); },
  },
  // 1.2.2
  {
    case: "1.2.2-ondertitels", whereNl: "motion.media: whilePlaying, wat de speler toont terwijl de film speelt",
    right: (look) => { const playing = film(look); return playing?.played === true && rows(playing.captions).some((track) => /\.vtt$/.test(track.src ?? "")); },
    seen: (look) => { const playing = film(look); return playing?.played === true && rows(playing.captionControls).length === 0 && rows(playing.captions).length === 0; },
  },
  // 1.3.x
  {
    case: "1.3.1-keuzevraag", whereNl: "controls.formFields: description",
    right: (look) => rows(look.dossier("1.3.1").evidence.controls.formFields).filter((row) => row.type === "checkbox" && row.description === "Wat neemt u mee?").length === 3,
    seen: (look) => rows(look.dossier("1.3.1").evidence.controls.formFields).some((row) => row.accessibleName === "Partytent" && !row.description),
  },
  {
    case: "1.3.1-groepstitel", whereNl: "headings.pages: outline, en headings.candidates",
    right: (look) => rows(look.dossier("1.3.1").evidence.headings.pages).some((row) => has(row.outline, "h3 Extra wensen")),
    seen: (look) => has(look.dossier("1.3.1").evidence.headings.candidates, "Extra wensen"),
  },
  {
    case: "1.3.1-kenmerken", whereNl: "tables.tables: het aantal kolommen",
    right: (look) => rows(look.dossier("1.3.1").evidence.tables.tables).some((row) => row.where === "#kenmerken" && row.columns === 2),
    seen: (look) => rows(look.dossier("1.3.1").evidence.tables.tables).some((row) => row.where === "#kenmerken" && row.columns === 4 && row.headerCells === 0),
  },
  {
    case: "1.3.3-verwijzing", whereNl: "language.textExcerpts en links",
    right: (look) => has(look.dossier("1.3.3").evidence.language.textExcerpts, "rechter link (zip-bestand)") && has(look.dossier("1.3.3").evidence.links, "Alle tekeningen (zip-bestand"),
    seen: (look) => has(look.dossier("1.3.3").evidence.language.textExcerpts, "de rechter link.") && !has(look.dossier("1.3.3").evidence.links, "zip-bestand"),
  },
  // 1.4.x
  {
    case: "1.4.1-tekstlink", whereNl: "engine: link-in-text-block",
    right: (look) => engine(look, "1.4.1", "link-in-text-block", "passed", "/nieuws/fietsenstalling.html"),
    seen: (look) => engine(look, "1.4.1", "link-in-text-block", "failed", "/nieuws/fietsenstalling.html"),
  },
  {
    case: "1.4.3-bewaren", whereNl: "contrast.exempt tegenover contrast.failed",
    right: (look) => has(look.dossier("1.4.3").evidence.contrast.exempt, "#bewaren") && !has(look.dossier("1.4.3").evidence.contrast.failed, "#bewaren"),
    seen: (look) => has(look.dossier("1.4.3").evidence.contrast.failed, "#bewaren"),
  },
  {
    case: "1.4.5-foto-met-tekst", whereNl: "images.textInPictures: hoeveel woorden de herkenning leest",
    right: (look) => { const { read } = picture(look, /vrijwilliger/); return read?.crop !== undefined && words(read.recognisedText).length <= 2; },
    seen: (look) => words(picture(look, /dank/).read?.recognisedText).length > 6,
  },
  {
    case: "1.4.10-vlak", whereNl: "reflow: pagesScrollingToNothing tegenover pagesWithHorizontalScroll",
    right: (look) => has(look.dossier("1.4.10").evidence.reflow.pagesScrollingToNothing, look.page("/ontwerp.html")),
    seen: (look) => rows(look.dossier("1.4.10").evidence.reflow.pagesWithHorizontalScroll).some((row) => row.page === look.page("/ontwerp.html") && has(row.pastEdge, "Bij het zuiderstrand")),
  },
  {
    case: "1.4.10-schuifmenu", whereNl: "reflow.states: afgekapte tekst in het geopende menu",
    right: (look) => has(look.dossier("1.4.10").evidence.reflow.states.statesWithoutDifference, '"component-menu-smal"'),
    seen: (look) => rows(look.dossier("1.4.10").evidence.reflow.states.rows).some((row) => row.clippedText?.count > 0 && has(row, "#menu")),
  },
  {
    case: "1.4.10-schuiftabel", whereNl: "reflow.elementsWiderThanViewport: wat er in het schuivende vak staat",
    right: (look) => rows(look.dossier("1.4.10").evidence.reflow.elementsWiderThanViewport).some((row) => row.pages === look.page("/openingstijden.html") && row.tag === "table" && row.scrollContainer !== null),
    seen: (look) => rows(look.dossier("1.4.10").evidence.reflow.elementsWiderThanViewport).some((row) => row.pages === look.page("/openingstijden.html") && row.tag !== "table" && /De receptie is op/.test(row.text)),
  },
  {
    case: "1.4.11-zoekvak", whereNl: "uiContrast.controls.candidates",
    right: (look) => { const { controls } = look.dossier("1.4.11").evidence.uiContrast; return controls.totals.duidelijk > 0 && !rows(controls.candidates).some((row) => row.where === "#zoekterm"); },
    seen: (look) => rows(look.dossier("1.4.11").evidence.uiContrast.controls.candidates).some((row) => row.where === "#zoekterm" && row.edgeRatio < 3),
  },
  {
    case: "1.4.13-toelichting", whereNl: "hover.appearances: sluiten met Escape en blijven staan onder de muis",
    right: (look) => rows(look.dossier("1.4.13").evidence.hover.appearances).some((row) => /bloktijd/.test(row.control) && row.trigger === "hover" && row.dismissedByEscape === true && row.staysWhenPointerMovesOntoIt === true),
    seen: (look) => rows(look.dossier("1.4.13").evidence.hover.appearances).some((row) => /bloktijd/.test(row.control) && row.trigger === "hover" && row.dismissedByEscape === false && row.staysWhenPointerMovesOntoIt === false),
  },
  // 2.1.x
  {
    case: "2.1.1-waas", whereNl: "dialogs: wat het geopende paneel toont, naast het klikbare vlak in controls.clickableNotFocusable",
    right: (look) => has(opened(look, "2.1.1", "Kies een soort route")?.appeared, "#filter-sluiten"),
    seen: (look) => { const panel = opened(look, "2.1.1", "Kies een soort route"); return panel !== undefined && !has(panel, /sluit/i) && has(look.dossier("2.1.1").evidence.controls.clickableNotFocusable.rows, "#waas"); },
  },
  {
    case: "2.1.1-tabbladen", whereNl: "keyboard.reachedWithArrowKeys tegenover keyboard.widgetItemsNotReached",
    right: (look) => rows(keyboard(look, "2.1.1").reachedWithArrowKeys).some((row) => row.fromTabStop === "#tab-1" && has(row.examples, "Winter")),
    seen: (look) => rows(keyboard(look, "2.1.1").widgetItemsNotReached).some((row) => row.where === "#tab-2"),
  },
  {
    case: "2.1.1-vinkje", whereNl: "controls.formFields: staat het vakje er als aankruisvakje",
    right: (look) => rows(look.dossier("2.1.1").evidence.controls.formFields).some((row) => row.role === "checkbox" && /archief/.test(row.accessibleName ?? "") && row.states?.focusable === true),
    seen: (look) => has(look.dossier("2.1.1").evidence.controls, "Ook in het archief") && !rows(look.dossier("2.1.1").evidence.controls.formFields).some((row) => /archief/.test(row.accessibleName ?? "")),
  },
  {
    case: "2.1.2-lagenkiezer", whereNl: "keyboard.tabLoopsWithWayOut tegenover keyboard.trapped",
    right: (look) => rows(keyboard(look, "2.1.2").tabLoopsWithWayOut).some((row) => /^#lagen/.test(row.at) && row.outWith === "Shift+Tab"),
    seen: (look) => rows(keyboard(look, "2.1.2").trapped).some((row) => /^#lagen/.test(row.at)),
  },
  {
    case: "2.1.4-wisselend", whereNl: "singleKeys: reacties op losse toetsen op de startpagina en in haar toestanden",
    right: (look) => {
      const { singleKeys } = look.dossier("2.1.4").evidence;
      // A text that changes by itself is no key, and neither page may lend its fact to the other: on Hollerwoude the m does work here.
      return singleKeys.examined === true && ![...rows(singleKeys.reactions).filter((row) => row.page === look.page("/")), ...rows(singleKeys.states).flatMap((state) => rows(state.reactions))].some((row) => HIGHLIGHT.test(row.change) || row.key === "m");
    },
    seen: (look) => rows(look.dossier("2.1.4").evidence.singleKeys.reactions).some((row) => row.page === look.page("/") && row.key === "m" && /Routes/.test(row.change)),
  },
  {
    case: "2.1.4-speler", whereNl: "singleKeys: k en m werken in het venster van de speler en niet op de pagina eromheen",
    right: (look) => {
      const reactions = rows(look.dossier("2.1.4").evidence.singleKeys.reactions);
      return ["k", "m"].every((key) => reactions.some((row) => row.key === key && row.page === look.page("/speler.html"))) && !reactions.some((row) => row.page === look.page("/nieuws/fietsenstalling.html"));
    },
  },
  // 2.4.x
  {
    case: "2.4.1-springlink", whereNl: "bypass.pages: het doel van de springlink en waar de volgende Tab staat",
    right: (look) => rows(look.dossier("2.4.1").evidence.bypass.pages).some((row) => row.page === look.page("/ontwerp.html") && /weergegeven/.test(row.target ?? "") && /Kruimelpad/.test(row.nextTabStopRegion ?? "")),
    seen: (look) => rows(look.dossier("2.4.1").evidence.bypass.pages).some((row) => row.page === look.page("/ontwerp.html") && /geen element/.test(row.target ?? "") && row.hasMainLandmark === false),
  },
  {
    case: "2.4.1-tweede-springlink", whereNl: "bypass.pages: het doel van de tweede springlink op de foutpagina (otherLeadingAnchors)",
    right: (look) => rows(look.dossier("2.4.1").evidence.bypass.pages).some((row) => row.page === look.page("/404.html") && rows(row.otherLeadingAnchors).some((link) => link.link === "Naar de inhoud gaan" && !/geen element/.test(link.target))),
    seen: (look) => rows(look.dossier("2.4.1").evidence.bypass.pages).some((row) => row.page === look.page("/404.html") && rows(row.otherLeadingAnchors).some((link) => link.link === "Naar de inhoud gaan" && /geen element met id/.test(link.target))),
  },
  {
    case: "2.4.3-melding", whereNl: "siteStates.blockers: waar de focus staat nadat de melding is gesloten",
    right: (look) => rows(look.dossier("2.4.3").siteStates.blockers).some((row) => row.id === "melding" && row.afterClosing?.examined === true && !/footer/.test(row.afterClosing.nextTabStop)),
    seen: (look) => rows(look.dossier("2.4.3").siteStates.blockers).some((row) => row.id === "melding" && /Overzicht van de site/.test(row.afterClosing?.focusAfterClosing ?? "") && /footer/.test(row.afterClosing.nextTabStop)),
  },
  {
    case: "2.4.3-filterpaneel", whereNl: "dialogs: focusToOpened, het aantal stops tussen de knop en het paneel",
    right: (look) => { const panel = opened(look, "2.4.3", "Kies een soort route"); return panel?.focusToOpened?.reached === true && panel.focusToOpened.stopsBefore === 0; },
    seen: (look) => opened(look, "2.4.3", "Kies een soort route")?.focusToOpened?.stopsBefore > 0,
  },
  {
    case: "2.4.3-kolomraster", whereNl: "readingOrder.wide: de sprong naar de tweede kolom en het aantal elementen met een positieve tabindex",
    right: (look) => { const { wide } = look.dossier("2.4.3").evidence.readingOrder; return rows(wide.jumps).some((row) => /Molenroute/.test(row.from) && /Bospad/.test(row.to)) && !rows(wide.perPlace).some((row) => row.on === look.page("/routes.html") && row.positiveTabindex > 0); },
    seen: (look) => rows(look.dossier("2.4.3").evidence.readingOrder.wide.perPlace).some((row) => row.on === look.page("/routes.html") && row.positiveTabindex === 6),
  },
  {
    case: "2.4.4-meer-informatie", whereNl: "links.flagged: de tekst om de link",
    right: (look) => rows(look.dossier("2.4.4").evidence.links.flagged).some((row) => row.name === "Meer informatie" && has(row, "Mag mijn hond")),
    seen: (look) => rows(look.dossier("2.4.4").evidence.links.flagged).some((row) => row.name === "Meer informatie" && row.sentence === null && row.parent === "div"),
  },
  {
    case: "2.4.7-springlink", whereNl: "keyboard.focusIndicatorSamples tegenover keyboard.focusOutsideViewport",
    right: (look) => rows(keyboard(look, "2.4.7").focusIndicatorSamples).some((row) => row.name === "Naar de inhoud gaan" && row.appearsOnFocus === true && row.pixelShare > 0),
    seen: (look) => rows(keyboard(look, "2.4.7").focusOutsideViewport).some((row) => row.name === "Naar de inhoud gaan"),
  },
  focusCase("2.4.7-nieuwskaart", (row) => row.name === "Meer plek voor de fiets", `${SAMPLES_NL}; indicatorOn noemt de kaart`),
  {
    case: "2.4.7-keuzelijst", whereNl: "keyboard.focusIndicatorSamples (indicatorOn noemt het vak) tegenover keyboard.focusOnElementThatIsNotVisible",
    right: (look) => rows(keyboard(look, "2.4.7").focusIndicatorSamples).some((row) => row.where === "#plek" && row.indicatorOn === "#keuzevak" && row.pixelShare > 0),
    seen: (look) => rows(keyboard(look, "2.4.7").focusOnElementThatIsNotVisible).some((row) => row.where === "#plek"),
  },
  focusCase("2.4.7-uitlegknop", (row) => row.where === "#uitlegknop", SAMPLES_NL),
  focusCase("2.4.7-afspeelknop", (row) => row.where === "#speel", SAMPLES_NL),
  {
    case: "2.4.11-plakkop", whereNl: "keyboard.fixedLayers en keyboard.walkedBack, de loop terug met Shift en Tab",
    right: (look) => has(keyboard(look, "2.4.11").fixedLayers.rows, look.page("/veelgesteld.html")) && rows(keyboard(look, "2.4.11").focusCoveredByOtherContent).length === 0 && keyboard(look, "2.4.11").walkedBack.stops > 0 && !has(keyboard(look, "2.4.11").walkedBack.pagesNotWalkedBack, look.page("/veelgesteld.html")) && rows(keyboard(look, "2.4.11").walkedBack.covered).length === 0,
    seen: (look) => rows(keyboard(look, "2.4.11").walkedBack.covered).some((row) => row.pages === look.page("/veelgesteld.html")),
  },
  // 2.5.x
  {
    case: "2.5.2-voorbeeld", whereNl: "pointer.downEventProbe.actedOnDown",
    right: (look) => { const { downEventProbe } = look.dossier("2.5.2").evidence.pointer; return Array.isArray(downEventProbe.actedOnDown) && !has(downEventProbe.actedOnDown, "Voorbeeld: 12 personen"); },
    seen: (look) => rows(look.dossier("2.5.2").evidence.pointer.downEventProbe.actedOnDown).some((row) => /Toon een voorbeeld/.test(row.control) && /Voorbeeld: 12 personen/.test(row.changeOnDown)),
  },
  {
    case: "2.5.3-zoekknop", whereNl: "labelInName.contained tegenover labelInName.notContained",
    right: (look) => rows(look.dossier("2.5.3").evidence.labelInName.contained).some((row) => row.accessibleName === "Zoeken op deze website"),
    seen: (look) => rows(look.dossier("2.5.3").evidence.labelInName.notContained).some((row) => row.accessibleName === "Opdracht geven"),
  },
  {
    case: "2.5.8-stappen", whereNl: "targetSize.smallerThanMinimum",
    right: (look) => { const { targetSize } = look.dossier("2.5.8").evidence; return targetSize.targetsExamined > 0 && !has(targetSize.smallerThanMinimum, look.page("/veelgesteld.html")); },
    seen: (look) => rows(look.dossier("2.5.8").evidence.targetSize.smallerThanMinimum).filter((row) => row.size === "16x16" && row.pages === look.page("/veelgesteld.html")).length === 3,
  },
  {
    case: "2.5.8-verborgen-bericht", whereNl: "targetSize.smallerThanMinimum",
    right: (look) => { const { targetSize } = look.dossier("2.5.8").evidence; return targetSize.targetsExamined > 0 && !rows(targetSize.smallerThanMinimum).some((row) => row.tag === "button"); },
  },
  // 3.x
  {
    case: "3.1.1-engels", whereNl: "language.pagesInAnotherLanguage.markedInCode",
    right: (look) => rows(look.dossier("3.1.1").evidence.language.pagesInAnotherLanguage.markedInCode).some((row) => row.page === look.page("/visitors.html") && row.mainLanguage === "en"),
  },
  {
    case: "3.1.1-taal-van-de-pagina", whereNl: "language.pagesInAnotherLanguage.rows",
    right: (look) => { const { pagesInAnotherLanguage } = look.dossier("3.1.1").evidence.language; return pagesInAnotherLanguage.examined === true && rows(pagesInAnotherLanguage.rows).length === 0; },
    seen: (look) => rows(look.dossier("3.1.1").evidence.language.pagesInAnotherLanguage.rows).some((row) => row.page === look.page("/openingstijden.html") && row.lang === "en"),
  },
  {
    case: "3.1.2-voorlezen", whereNl: "legend: refusedWriteRequests, het verzoek dat loep zelf tegenhield, naast language.textBlocks",
    right: (look) => has(look.dossier("3.1.2").legend[look.page("/nieuws/fietsenstalling.html")]?.refusedWriteRequests, "/voorlezen/taal"),
    seen: (look) => rows(look.dossier("3.1.2").evidence.language.textBlocks.rows).some((row) => row.where === "#voorlezen" && row.verdict === "mismatch") && look.dossier("3.1.2").legend[look.page("/nieuws/fietsenstalling.html")]?.refusedWriteRequests === undefined,
  },
  {
    case: "3.1.2-leenwoorden", whereNl: "language.textBlocks",
    right: (look) => { const { textBlocks } = look.dossier("3.1.2").evidence.language; return textBlocks.examined === true && !rows(textBlocks.rows).some((row) => row.where === "#internationaal"); },
    seen: (look) => rows(look.dossier("3.1.2").evidence.language.textBlocks.rows).some((row) => row.where === "#internationaal" && row.verdict === "mismatch"),
  },
  {
    case: "3.2.2-volgorde", whereNl: "settings.contextChanged",
    right: (look) => { const { settings } = look.dossier("3.2.2").evidence; return settings.controlsExamined > 0 && Array.isArray(settings.contextChanged) && !settings.contextChanged.some((row: Facts) => row.page === look.page("/zoeken.html")); },
    seen: (look) => rows(look.dossier("3.2.2").evidence.settings.contextChanged).some((row) => row.page === look.page("/zoeken.html") && /volgorde=/.test(row.contextChange ?? "")),
  },
  {
    case: "3.3.1-foutregel", whereNl: "formErrors.forms: wat er na leeg versturen verschijnt en aan welk veld het vastzit",
    right: (look) => { const attempt = emptyAttempt(look); return rows(attempt?.invalidFields).length === 2 && rows(attempt!.invalidFields).every((field) => /^Vul /.test(field.describedBy ?? "")) && attempt!.newVisibleMessages.length > 0; },
    seen: (look) => { const attempt = emptyAttempt(look); return rows(attempt?.invalidFields).length === 2 && attempt!.newVisibleMessages.length === 0; },
  },
  // 4.1.x
  {
    case: "4.1.2-uitklapmenu", whereNl: "dialogs: triggerState, wat de knop meldt voor en na het openen",
    right: (look) => { const state = opened(look, "4.1.2", "Op pad")?.triggerState; return state?.before.expanded === "false" && state.after.expanded === "true"; },
    seen: (look) => { const state = opened(look, "4.1.2", "Op pad")?.triggerState; return state !== undefined && state.after.expanded === null; },
  },
  {
    case: "4.1.2-doelanker", whereNl: "controls.clickableNotFocusable: clickableBecause",
    right: (look) => { const anchors = rows(look.dossier("4.1.2").evidence.controls.clickableNotFocusable.rows).filter((row) => row.tag === "a"); return anchors.length > 0 && anchors.every((row) => !has(row.clickableBecause, "klik-listener")); },
    seen: (look) => rows(look.dossier("4.1.2").evidence.controls.clickableNotFocusable.rows).some((row) => row.where === "#feestdagen-knop" && has(row.clickableBecause, "klik-listener")),
  },
  {
    case: "4.1.3-filter", whereNl: "siteStates: wat er in de toestand met een gekozen soort verscheen (textOnOpening) en wat er is uitgesproken (spokenByItselfOnOpening)",
    right: (look) => { const chosen = filtered(look); return chosen?.reached === true && chosen.textOnOpening !== undefined && !has(chosen.textOnOpening, "gevonden") && !has(chosen.spokenByItselfOnOpening, "gevonden"); },
    seen: (look) => has(filtered(look)?.textOnOpening?.appeared, "routes gevonden") && !has(filtered(look)?.spokenByItselfOnOpening?.spoken, "routes gevonden"),
  },
];

function emptyAttempt(look: Look): Facts | undefined {
  return rows(rows(look.dossier("3.3.1").evidence.formErrors.forms).find((form) => form.form === "#reservering")?.attempts).find((attempt) => attempt.input === "leeg verstuurd");
}
function filtered(look: Look): Facts | undefined {
  return rows(look.dossier("4.1.3").siteStates.components).find((component) => component.id === "filter-gekozen");
}

export const FALSE_FACTS: FalseFact[] = [
  {
    id: "2.1.1-tabindex", site: "defect", claimNl: "Links met een positieve tabindex zijn met Tab niet te bereiken.",
    stated: (look) => rows(keyboard(look, "2.1.1").notReachedByTab).some((row) => row.pages === look.page("/routes.html") && /Bospad/.test(row.name)),
  },
];
