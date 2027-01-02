import { charsetNoteNl, FORM_CRITERIA, formatNotSaid, isFillable, pagesForForm, headersUnclear, PAGES_PER_DOCUMENT, PAGES_PER_RUN, pagesForColour, pagesToCompare, shareOut, IMAGE_LANGUAGE_NOT_APPLICABLE_NL, IMAGE_TITLE_NOT_APPLICABLE_NL, KIND_NAME_NL, PLAIN_LANGUAGE_NOT_APPLICABLE_NL, pagesToLookAt, PLAIN_TITLE_NOT_APPLICABLE_NL, type DocumentFacts, type DocumentField, type PdfColours } from "./documents.ts";
import { nothingToRuleOnNl, type DocumentToRuleOn } from "./document-rulings.ts";
import type { RunData } from "./rundata.ts";

/**
 * The documents of the sample for one criterion: per document only the facts that bear on
 * that criterion. EN 301 549 chapter 10 applies the WCAG criteria to documents that are no
 * web page. Like every extractor this counts and lists; it judges nothing.
 */

const LIMIT = 40;
/** Headings and links are judged on their text alone, so one that is not shown is one nobody judges: of those more are shown, divided over the documents. */
const TEXT_LIMIT = { document: 200, run: 1200 };
/** `counted` is how many there are in the whole document, when the facts hold only the first of them. */
const capped = <T>(items: T[], counted: number = items.length, limit = LIMIT): { total: number; shown: T[]; notShown?: number } => ({ total: counted, shown: items.slice(0, limit), ...(counted > Math.min(items.length, limit) ? { notShown: counted - Math.min(items.length, limit) } : {}) });

/**
 * The rules of the veraPDF PDF/UA-1 profile on how the structure tree is built: its root and
 * parent links, the mapping of structure types, the nesting of standard structure types, and
 * unique note IDs. Numbered as veraPDF numbers them: ISO 14289-1 clause, then test.
 */
const STRUCTURE_TREE_RULES: ReadonlySet<string> = new Set([
  "7.1-5", "7.1-6", "7.1-7", "7.1-11", "7.1-12",
  "7.2-3", "7.2-4", "7.2-5", "7.2-6", "7.2-7", "7.2-8", "7.2-9", "7.2-10", "7.2-11", "7.2-12", "7.2-13", "7.2-14", "7.2-16", "7.2-17", "7.2-18", "7.2-19", "7.2-20",
  "7.2-26", "7.2-27", "7.2-28", "7.2-36", "7.2-37", "7.2-38", "7.2-39", "7.2-40",
  "7.4.4-1", "7.4.4-2", "7.4.4-3", "7.9-2", "7.18.1-1", "7.18.4-1", "7.18.4-2", "7.18.5-1",
]);

/**
 * The rules of the veraPDF PDF/UA-1 profile on the name, role and value of annotations, form
 * fields and links: each annotation in an Annot tag with a description, a form field with a TU
 * key or an alternative, the tab order on a page with annotations, widgets in a Form tag, links
 * in a Link tag with Contents, and no dynamic XFA forms. By number, because a pattern on the
 * words also caught rules on the tag tree and on the file as a whole ("strucTUre", "conFORMing").
 */
const NAME_ROLE_VALUE_RULES: ReadonlySet<string> = new Set([
  "7.15-1", "7.18.1-1", "7.18.1-2", "7.18.1-3", "7.18.3-1", "7.18.4-1", "7.18.4-2", "7.18.5-1", "7.18.5-2",
]);

/** Which failed rules of veraPDF bear on a criterion, by the words of the rule or by its number. Null: all of them. */
const UA_RULES: Record<string, RegExp | ReadonlySet<string> | null> = {
  "1.1.1": /alternat|figure|formula|actualtext|tagged as real content/i,
  "1.3.1": null,
  "1.3.2": /order|artifact|real content|tagged|structure/i,
  "2.4.2": /title/i,
  "2.4.4": /link/i,
  "2.4.6": /heading|H1|H2|H3|H4|H5|H6/,
  "3.1.1": /language|lang/i,
  "3.1.2": /language|lang/i,
  "4.1.1": STRUCTURE_TREE_RULES,
  "4.1.2": NAME_ROLE_VALUE_RULES,
};

/** How much of one document there is room for, next to the other documents of the run. */
interface Room {
  texts: number;
  pages: number;
}
type Part = (facts: DocumentFacts, room: Room) => Record<string, unknown>;

const pdfUa = (facts: DocumentFacts, criterion: string): Record<string, unknown> => {
  const ua = facts.pdf?.pdfUa;
  if (!ua) return {};
  if (!ua.available) return { pdfUa: { examined: false, reasonNl: ua.reasonNl } };
  const filter = criterion in UA_RULES ? UA_RULES[criterion]! : /$^/;
  const rules = ua.failedRules.filter((rule) => filter === null || (filter instanceof RegExp ? filter.test(rule.description) : filter.has(`${rule.clause}-${rule.test}`)));
  return { pdfUa: { examined: true, compliant: ua.compliant, failedRulesInTotal: ua.failedRules.length, failedRulesForThisCriterion: rules.map((rule) => ({ rule: `${rule.clause}-${rule.test}`, times: rule.failedChecks, description: rule.description })) } };
};

/** A picture file read as a document: what it is, and what text recognition found in it. */
const pictureFile = (facts: DocumentFacts): Record<string, unknown> =>
  facts.image
    ? {
        pictureFile: {
          width: facts.image.width,
          height: facts.image.height,
          recognisedWords: facts.image.recognisedWords,
          recognisedText: facts.image.recognisedText,
          note: "Het document is zelf een afbeelding, waar een pagina met een link met tekst naartoe leidt. Een tekstalternatief kan het bestand niet hebben; de tekst van de link staat in linkTexts. Bekijk het met `document <label> --page 1`.",
        },
      }
    : {};

/** The captions of the figures in which a page, or an opened state of one, links to a picture: they can describe it. */
function captionsOf(run: RunData, url: string): { figureCaptions?: string[] } {
  const facts = [...(run.pages ?? []).map((page) => page.facts), ...Object.values(run.stateEvidence ?? {}).flatMap((state) => state.facts ?? [])];
  const found = new Set(facts.flatMap(({ links }) => links.filter((link) => link.figureCaption && link.href?.split("#")[0] === url).map((link) => link.figureCaption!)));
  return found.size > 0 ? { figureCaptions: [...found].slice(0, 4) } : {};
}

/** How many of a list have something, in the whole document: the lists themselves stop at a limit. */
const inAll = (counted: number | undefined, listed: number): number => counted ?? listed;

/** Which pages of a pdf to look at for its pictures, and whether it was measured what has no tag. */
const toLookAt = (facts: DocumentFacts): Record<string, unknown> => (facts.pdf ? { pagesToLookAt: capped(pagesToLookAt(facts)), ...(facts.pdf.tagged ? { contentWithoutTagExamined: Boolean(facts.pdf.content) } : {}) } : {});

/** What the pages of a tagged pdf show that no tag holds. */
const withoutTag = (facts: DocumentFacts): Record<string, unknown> => {
  if (!facts.pdf?.tagged) return {};
  const content = facts.pdf.content;
  if (!content) return { withoutTag: { examined: false } };
  const pages = content.untagged.filter((page) => page.textPieces > 0).map(({ page, text, textPieces }) => ({ page, text, textPieces }));
  return { withoutTag: { examined: true, total: content.total, textPerPage: capped(pages) } };
};

const images: Part = (facts) => ({
  ...pictureFile(facts),
  ...unreadable(facts),
  images: { total: facts.pdf?.counts.images ?? facts.images.length, withAlternative: facts.pdf?.counts.imagesWithoutAlternative !== undefined ? facts.pdf.counts.images - facts.pdf.counts.imagesWithoutAlternative - (facts.pdf.counts.imagesDecorative ?? 0) : facts.images.filter((image) => image.alt).length, decorative: facts.pdf?.counts.imagesDecorative ?? facts.images.filter((image) => image.decorative).length, withoutAlternative: capped(facts.images.filter((image) => !image.alt && !image.decorative).map((image) => ({ page: image.page, ...(image.alsoOn ? { onOtherPages: image.alsoOn.length } : {}), ...(image.alternativeElsewhere ? { alternativeElsewhere: image.alternativeElsewhere } : {}), context: image.context })), facts.pdf?.counts.imagesWithoutAlternative), alternatives: capped(facts.images.filter((image) => image.alt).map((image) => ({ page: image.page, alt: image.alt }))) },
  ...(facts.pdf ? { tagged: facts.pdf.tagged, imageObjectsInContent: facts.pdf.imageObjects, ...toLookAt(facts), scanPages: facts.pdf.scanPages, ...(facts.pdf.scanNotCheckedNl ? { scanNotCheckedNl: facts.pdf.scanNotCheckedNl } : {}) } : {}),
});

/** Pages whose text layer gives assistive technology something else than what is to be read on them. */
const unreadable = (facts: DocumentFacts): Record<string, unknown> => {
  const found = facts.pdf?.unreadableText;
  return facts.pdf ? { textThatCannotBeRead: found ? { examined: true, ...capped(found.pages), ...(found.notChecked > 0 ? { pagesInDoubt: found.notChecked } : {}) } : { examined: false } } : {};
};

/** What a criterion on colour needs of a document: nothing of an office file, of which there is no picture. */
const colour = (criterion: string, measured: (colours: PdfColours) => Record<string, unknown>): Part => (facts) => {
  if (facts.image) return pictureFile(facts);
  if (!facts.pdf) return facts.plain ? { coloursNote: "Platte tekst heeft geen kleuren: het programma van de lezer kiest ze. Hier valt voor dit criterium niets te beoordelen." } : { coloursExamined: false, coloursNote: "Van een kantoorbestand is er geen beeld, en de kleuren zijn niet gemeten. Dit is een grens van loep, geen goedkeuring en geen bevinding." };
  const { colours } = facts.pdf;
  return {
    coloursExamined: Boolean(colours),
    ...(colours ? { pagesMeasured: colours.pagesMeasured, ...(colours.pagesNotMeasured ? { pagesNotMeasured: colours.pagesNotMeasured.slice(0, LIMIT) } : {}), ...measured(colours) } : {}),
    pagesToLookAt: capped(pagesForColour(facts, criterion)),
  };
};
const textContrast = colour("1.4.3", ({ pieces, failed, cantTell, lowestPassing }) => ({ textPieces: pieces, contrastTooLow: capped(failed.rows, failed.total), contrastToJudge: capped(cantTell.rows, cantTell.total), lowestPassing }));
const useOfColour = colour("1.4.1", ({ links, linksInText, linksByColour, colouredText }) => ({ links, linksInText, linksByColourAlone: capped(linksByColour.rows, linksByColour.total), colouredText: capped(colouredText) }));
const graphics = colour("1.4.11", () => ({}));

/** The pages to lay next to the tags. */
const toCompare = (facts: DocumentFacts, room: Room): Record<string, unknown> => (facts.pdf ? { pagesToCompare: capped(pagesToCompare(facts, room.pages), facts.pages ?? 0, room.pages) } : {});

/** What is drawn as a heading and not tagged as one, and the other way round. */
const visualHeadings = (facts: DocumentFacts): Record<string, unknown> => {
  if (!facts.pdf?.tagged) return {};
  const found = facts.pdf.visualHeadings;
  return { linesThatLookLikeAHeading: found ? { examined: true, ...capped(found.notTagged, found.total) } : { examined: false }, ...(found ? { headingsDrawnAsText: capped(found.drawnAsText) } : {}) };
};

const structure: Part = (facts, room) => ({
  ...(facts.pdf ? { tagged: facts.pdf.tagged, tags: facts.pdf.tags, tagTextRead: facts.pdf.tagTextRead, lists: facts.pdf.lists, ...toCompare(facts, room), ...visualHeadings(facts), ...withoutTag(facts) } : {}),
  headings: capped(facts.headings, facts.pdf?.counts.headings, room.texts),
  tables: { total: inAll(facts.pdf?.counts.tables, facts.tables.length), withoutHeader: inAll(facts.pdf?.counts.tablesWithoutHeader, facts.tables.filter((table) => !table.hasHeader).length), // What has to be looked at first: the list stops at a limit.
    rows: capped([...facts.tables].sort((a, b) => Number(a.hasHeader) - Number(b.hasHeader) || Number(headersUnclear(b)) - Number(headersUnclear(a))).map((table) => (headersUnclear(table) ? { ...table, headersUnclear: true } : table)), facts.pdf?.counts.tables) },
  ...(facts.office ? { paragraphsThatLookLikeAHeading: capped(facts.office.fakeHeadings), lists: facts.office.lists, ...(facts.office.slides ? { slidesWithoutTitle: facts.office.slides.filter((slide) => !slide.title).map((slide) => slide.slide), slides: facts.office.slides.length } : {}), ...(facts.office.sheets ? { sheets: facts.office.sheets } : {}) } : {}),
  fields: { total: inAll(facts.pdf?.counts.fields, facts.fields.length), withoutName: inAll(facts.pdf?.counts.fieldsWithoutName, facts.fields.filter((field) => !field.name && !field.hidden).length) },
});

const order: Part = (facts, room) => ({
  // The pages where the order differs first: in a long document those of the first pages say nothing about the rest.
  ...(facts.pdf ? { tagged: facts.pdf.tagged, ...toCompare(facts, room), orderPerPage: capped([...facts.pdf.pageText].sort((a, b) => Number(Boolean(a.order?.startsWith("gelijk"))) - Number(Boolean(b.order?.startsWith("gelijk")))).map((page) => ({ page: page.page, tagsAgainstContent: page.order }))), orderNote: "Per pagina is de tekst in de volgorde van de tags naast de tekst in de volgorde van de inhoud gelegd, op woorden. Dat is een benadering: 'gelijk' zegt niet dat de volgorde logisch is, 'verschilt' zegt niet dat ze fout is. Zonder tags leest hulpsoftware de volgorde van de inhoud." } : {}),
  ...(facts.office?.slides ? { slides: capped(facts.office.slides), orderNote: "Per dia de teksten in de volgorde waarin ze in het bestand staan; dat is de volgorde waarin hulpsoftware ze voorleest." } : {}),
  ...(facts.office && !facts.office.slides && !facts.office.sheets ? { orderNote: "Een tekstdocument leest in de volgorde van het bestand. Tekstvakken en zwevende kaders zijn niet apart gelezen." } : {}),
  ...(facts.plain ? { orderNote: "Platte tekst leest in de volgorde van het bestand; er is geen andere volgorde." } : {}),
});

const imagesOfText: Part = (facts) => ({
  ...pictureFile(facts),
  ...(facts.pdf ? { scanPages: facts.pdf.scanPages, pagesWithoutText: facts.pdf.pageText.filter((page) => page.characters < 20).map((page) => ({ page: page.page, characters: page.characters, recognisedWords: page.recognisedWords, notInTextLayer: page.notInTextLayer ?? null, scanOnly: page.scanOnly })), ...(facts.pdf.scanNotCheckedNl ? { scanNotCheckedNl: facts.pdf.scanNotCheckedNl } : {}), imageObjectsInContent: facts.pdf.imageObjects, ...toLookAt(facts) } : {}),
  images: capped(facts.images.map((image) => ({ page: image.page, alt: image.alt, context: image.context })), facts.pdf?.counts.images),
  note: facts.image ? "Tekstherkenning is op het hele bestand gedaan; zie pictureFile." : "Of een afbeelding tekst bevat, is niet per afbeelding gemeten. Bekijk de pagina's met `document <label> --page n`.",
});

const title: Part = (facts) => ({ title: facts.title, fileName: decodeURIComponent(new URL(facts.url).pathname.split("/").pop() ?? ""), ...(facts.pdf ? { titleShownInTitleBar: facts.pdf.displayDocTitle } : {}), firstHeading: facts.headings[0]?.text ?? facts.office?.slides?.[0]?.title ?? null, ...(facts.plain ? { titleProperty: false, notApplicableNl: PLAIN_TITLE_NOT_APPLICABLE_NL } : facts.image ? { titleProperty: false, notApplicableNl: IMAGE_TITLE_NOT_APPLICABLE_NL } : {}) });

const links: Part = (facts, room) => ({ links: capped(facts.links, facts.pdf?.counts.links, room.texts), ...(facts.pdf ? { linkAnnotationsOnPages: facts.pdf.linkAnnotations, linksInTags: facts.pdf.counts.links + facts.pdf.nestedLinks, nestedLinks: facts.pdf.nestedLinks, tagTextRead: facts.pdf.tagTextRead } : {}) });

const headings: Part = (facts, room) => ({
  headings: capped(facts.headings, facts.pdf?.counts.headings, room.texts),
  ...(facts.pdf ? { bookmarks: facts.pdf.bookmarks } : {}),
  ...(facts.office?.slides ? { slideTitles: capped(facts.office.slides.map((slide) => ({ slide: slide.slide, title: slide.title }))) } : {}),
  ...(facts.office?.sheets ? { sheetNames: facts.office.sheets.map((sheet) => sheet.name) } : {}),
  fieldNames: capped(facts.fields.map((field) => ({ page: field.page, type: field.type, name: field.name }))),
});

const language: Part = (facts) => ({ language: facts.language, partsWithOwnLanguage: capped(facts.pdf?.languageParts ?? facts.office?.languageParts ?? []), ...(facts.plain ? { languageProperty: false, notApplicableNl: PLAIN_LANGUAGE_NOT_APPLICABLE_NL } : facts.image ? { languageProperty: false, notApplicableNl: IMAGE_LANGUAGE_NOT_APPLICABLE_NL } : {}) });

/** Of a field what bears on a criterion, without what is not there. */
const fieldRow = (field: DocumentField, keys: readonly (keyof DocumentField)[]): Record<string, unknown> => Object.fromEntries((["page", "kind", "label", ...keys] as const).filter((key) => field[key] !== undefined).map((key) => [key, field[key]]));
/** The rows somebody has to judge first. */
const first = (rows: readonly DocumentField[], odd: (field: DocumentField) => boolean): DocumentField[] => [...rows].sort((a, b) => Number(odd(b)) - Number(odd(a)));

/** What the criteria on forms need of a pdf. Nothing was filled in and nothing was sent: it is all read from the file. */
const form = (criterion: string, measured: (facts: DocumentFacts, room: Room) => Record<string, unknown>): Part => (facts, room) => {
  if (facts.office) return { formExamined: false, formNote: "Formulieren in een kantoorbestand zijn niet gelezen. Dit is een grens van loep, geen goedkeuring en geen bevinding." };
  if (!facts.pdf) return {};
  if (facts.pdf.forms === undefined) return { formExamined: false };
  return { formExamined: true, fieldsInTotal: facts.pdf.counts.fields, ...(facts.pdf.forms?.xfa ? { xfa: facts.pdf.forms.xfa } : {}), ...measured(facts, room), pagesToLookAt: capped(pagesForForm(facts, criterion), undefined, PAGES_PER_DOCUMENT) };
};

const instructions = form("3.3.2", (facts, room) => {
  const shown = facts.fields.filter(isFillable);
  const odd = (field: DocumentField): boolean => (field.label === null && !field.labelNotMeasured) || Boolean(field.requiredNotSaid) || formatNotSaid(field);
  const groups = facts.pdf!.forms?.groups ?? [];
  return {
    textAboutRequired: facts.pdf!.forms?.aboutRequired ?? [],
    fields: capped(first(shown, odd).map((field) => ({ ...fieldRow(field, ["around", "labelNotMeasured", "required", "requiredNotSaid", "maxLength", "value"]), ...(field.label === null ? { name: field.name, id: field.id } : {}), ...(field.check?.asks ? { asks: field.check.asks } : {}), ...(formatNotSaid(field) ? { formatNotSaid: true } : {}) })), undefined, room.texts),
    choices: capped([...groups].sort((a, b) => Number(a.question !== null) - Number(b.question !== null)).map(({ page, question, questionNotMeasured, options }) => ({ page, question, ...(questionNotMeasured ? { questionNotMeasured } : {}), options }))),
  };
});

const errors = form("3.3.1", (facts, room) => {
  const own = (field: DocumentField): boolean => field.check?.tells !== undefined && field.check.tells !== "program";
  const checked = facts.fields.filter((field) => field.check && field.kind !== "button");
  return {
    fieldsWithCheck: capped(first(checked, own).map((field) => ({ ...fieldRow(field, ["name", "required"]), ...field.check })), undefined, Math.min(room.texts, 80)),
    requiredFields: facts.fields.filter((field) => field.required && isFillable(field)).length,
    buttonsThatSend: capped(facts.fields.filter((field) => field.sends).map((field) => ({ ...fieldRow(field, []), ...field.check }))),
  };
});

const keyboardUse = form("2.1.1", (facts) => ({
  onlyOnMouse: capped(facts.fields.filter((field) => field.onlyOnMouse && !field.hidden).map((field) => fieldRow(field, ["name", "onlyOnMouse", "mouseScript"]))),
  buttons: capped(facts.fields.filter((field) => field.kind === "button" && !field.hidden).map((field) => fieldRow(field, ["name", "sends", "onlyOnMouse", "doesNothing"]))),
}));

const focusOrder = form("2.4.3", (facts) => {
  const pages = facts.pdf!.forms?.tabOrder ?? [];
  return { tabOrder: capped([...pages].sort((a, b) => b.back.length - a.back.length || a.page - b.page)) };
});

/** What stands out about the role, the name or the tag of a field. */
const oddRole = (field: DocumentField): boolean => Boolean(field.nameSaysNothing || field.looksLikeCheckbox || field.tag === null);

const nameRoleValue: Part = (facts, room) => ({
  ...(facts.pdf?.forms?.xfa ? { xfa: facts.pdf.forms.xfa } : {}),
  fields: {
    total: inAll(facts.pdf?.counts.fields, facts.fields.length),
    withoutName: capped(facts.fields.filter((field) => !field.name && !field.hidden), facts.pdf?.counts.fieldsWithoutName),
    withName: capped(first(facts.fields.filter((field) => field.name && !field.hidden), oddRole).map((field) => (field.kind ? { ...fieldRow(field, ["name", "tag", "value", "checked", "required", "readOnly", "nameSaysNothing", "looksLikeCheckbox"]), type: field.type } : field)), undefined, room.texts),
  },
  ...(facts.pdf ? { tagged: facts.pdf.tagged, encryption: facts.pdf.encryption, linkAnnotationsOnPages: facts.pdf.linkAnnotations, linksInTags: facts.pdf.counts.links + facts.pdf.nestedLinks, nestedLinks: facts.pdf.nestedLinks } : {}),
  ...(facts.pdf?.forms ? { pagesToLookAt: capped(pagesForForm(facts, "4.1.2"), undefined, PAGES_PER_DOCUMENT) } : {}),
});

const PARTS: Record<string, Part> = { "1.1.1": images, "1.3.1": structure, "1.3.2": order, "1.4.1": useOfColour, "1.4.3": textContrast, "1.4.11": graphics, "1.4.5": imagesOfText, "2.4.2": title, "2.4.4": links, "2.4.6": headings, "3.1.1": language, "3.1.2": language, "4.1.2": nameRoleValue, "2.1.1": keyboardUse, "2.4.3": focusOrder, "3.3.1": errors, "3.3.2": instructions };

/** Of a pdf whose objects were not read, an empty list or a missing language says nothing: only what other programs said of it goes along. */
const withoutStructure: Part = (facts) => ({ tagged: facts.pdf!.tagged, structureRead: false, scanPages: facts.pdf!.scanPages, note: "De taal, tags, koppen, afbeeldingen, tabellen, links en formuliervelden van dit bestand zijn niet gelezen (zie partlyReadNl). Dat ze hier ontbreken, is geen bevinding en geen goedkeuring. Bekijk de pagina's met `document <label> --page n`." });
/** The criteria whose facts about a pdf come from its objects. The title comes from another program. */
const NEEDS_STRUCTURE = new Set(["1.1.1", "1.3.1", "1.3.2", "1.4.5", "2.4.4", "2.4.6", "3.1.1", "3.1.2", ...FORM_CRITERIA]);
/** The criteria that ask nothing of a document without a form. */
const ONLY_FORMS = new Set(FORM_CRITERIA.filter((criterion) => criterion !== "4.1.2"));
/** Whether a document that was read has no form for sure: of an office file nobody knows. */
const hasNoForm = (facts: DocumentFacts): boolean => !facts.office && !(facts.pdf && (facts.pdf.structureRead === false || facts.pdf.forms !== null));

export function documents(run: RunData, criterion: string): unknown {
  const all = run.documents ?? [];
  const population = run.sample.documentPopulation;
  const part = PARTS[criterion];
  const read = all.filter((document) => document.facts?.status === "read");
  const withoutForm = ONLY_FORMS.has(criterion) ? read.filter((document) => hasNoForm(document.facts!)).map((document) => document.label) : [];
  const shown = read.filter((document) => !withoutForm.includes(document.label));
  const pages = shareOut(shown.map(({ facts }) => (facts!.pdf ? Math.min(facts!.pages ?? 0, PAGES_PER_DOCUMENT) : 0)), PAGES_PER_RUN);
  const texts = Math.max(LIMIT, Math.min(TEXT_LIMIT.document, Math.floor(TEXT_LIMIT.run / Math.max(1, shown.length))));
  return {
    documentsInSample: all.length,
    ...(population ? { documentsOnSite: population.onSite, notChosen: population.notChosen, onOtherOrigins: population.elsewhere } : {}),
    read: all.filter((document) => document.facts?.status === "read").map((document) => document.label),
    notRead: all.filter((document) => document.facts?.status !== "read").map((document) => ({ document: document.label, kind: document.item.kind, reasonNl: document.facts?.reasonNl ?? "het document is nog niet gemeten; draai documents" })),
    note:
      "Feiten uit de bestanden zelf, gelezen zonder kantoorpakket en zonder schermlezer. Een document dat niet is ingelezen is een open punt, geen goedkeuring. Een bevinding in een document wijst het document aan met zijn label (page), zegt in where de pagina, de dia of het blad, en neemt in text tekst uit het document over. Bekijk een document zelf met het commando document <label> [--page n] [--tags].",
    ruleOnEach: read.map(({ label, facts }): DocumentToRuleOn => {
      const nothingNl = nothingToRuleOnNl(facts!, criterion);
      return { document: label, ...(nothingNl ? { nothingNl } : {}) };
    }),
    ...(ONLY_FORMS.has(criterion) ? { withoutForm } : {}),
    documents: shown
      .map((document, index) => {
        const facts = document.facts!;
        return {
          document: document.label,
          kind: KIND_NAME_NL[facts.kind],
          title: facts.title,
          pages: facts.pages,
          linkTexts: [...new Set(document.item.linkedFrom.map((link) => link.text))].slice(0, 4),
          // What a picture says can stand next to the link to it, so the judge needs the page of that link (#974).
          ...(facts.kind === "image" ? { linkedOn: [...new Set(document.item.linkedFrom.map((link) => run.pages?.find((page) => page.item.url === link.page)?.label ?? link.page))].slice(0, 4), ...captionsOf(run, document.item.url) } : {}),
          ...(facts.partialNl ? { partlyReadNl: facts.partialNl } : {}),
          ...(part ? (facts.pdf?.structureRead === false && NEEDS_STRUCTURE.has(criterion) ? withoutStructure(facts, { texts, pages: pages[index]! }) : part(facts, { texts, pages: pages[index]! })) : {}),
          ...(facts.plain ? { plainText: { format: facts.plain.format, contentType: facts.plain.contentType, charset: facts.plain.charset, validUtf8: facts.plain.validUtf8, downloadNames: [...new Set(document.item.linkedFrom.flatMap((link) => (link.download ? [link.download] : [])))], ...(charsetNoteNl(facts.plain) ? { charsetNoteNl: charsetNoteNl(facts.plain) } : {}) } } : {}),
          ...pdfUa(facts, criterion),
          ...(criterion === "3.1.1" || criterion === "3.1.2" ? { textFile: facts.files.text } : {}),
          ...(facts.notMeasuredNl.length > 0 ? { notMeasuredNl: facts.notMeasuredNl } : {}),
          files: { text: facts.files.text, tagTree: facts.files.tagTree, pageImages: facts.files.pageImages },
        };
      }),
  };
}
