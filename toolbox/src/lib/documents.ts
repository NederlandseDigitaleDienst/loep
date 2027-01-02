import { existsSync } from "node:fs";
import { join } from "node:path";
import { readJsonSync } from "./canonical.ts";
import { isInScope, originsNl, scopePrefix, siteOrigins, type OriginSource } from "./origins.ts";
import type { RecordedVia } from "./recorded.ts";
import { decodeWindows1252, textDecoder } from "./text-decoder.ts";

/**
 * Documents a site publishes next to its pages: PDF, word processor, presentation and
 * spreadsheet files, and plain text (Markdown, txt, csv) offered as a file. EN 301 549
 * chapter 10 applies the WCAG criteria to them. This file holds what every step of the chain
 * shares: the kinds, how a link is recognised as one, and the shape of what is found, chosen
 * and measured.
 */

/**
 * "text" is plain text: Markdown, txt, csv, and agenda items and business cards (ics, vcf). "image" is a picture file a page links to
 * with a text of its own, such as an organisation chart: for the visitor a document, not a picture shown enlarged. "other" is a file a link offers for download
 * (the `download` attribute) whose kind is none of these: counted as a document, not read.
 */
export const DOCUMENT_KINDS = ["pdf", "docx", "odt", "rtf", "pptx", "odp", "xlsx", "ods", "text", "epub", "doc", "xls", "ppt", "image", "other"] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];

/** The kinds the toolbox opens and measures. The others are recorded as not read. */
export const READ_KINDS: readonly DocumentKind[] = ["pdf", "docx", "odt", "pptx", "odp", "xlsx", "ods", "text", "image"];

/** Why a kind is not read, in Dutch: it goes into the facts and the report. */
export const NOT_READ_REASON_NL: Partial<Record<DocumentKind, string>> = {
  doc: "het oude binaire formaat van Word wordt niet ingelezen; daar is een kantoorpakket voor nodig",
  xls: "het oude binaire formaat van Excel wordt niet ingelezen; daar is een kantoorpakket voor nodig",
  ppt: "het oude binaire formaat van PowerPoint wordt niet ingelezen; daar is een kantoorpakket voor nodig",
  rtf: "rtf wordt niet ingelezen; het formaat kent geen koppen, tekstalternatieven of tabelkoppen die betrouwbaar uit het bestand te lezen zijn",
  epub: "epub wordt niet ingelezen; een epub is een pakket webpagina's dat een eigen onderzoek vraagt",
  other: "het bestand wordt als download aangeboden en is van een soort die de toolbox niet kent; het wordt niet ingelezen",
};

export const KIND_NAME_NL: Record<DocumentKind, string> = {
  pdf: "pdf",
  docx: "Word (docx)",
  odt: "OpenDocument-tekst (odt)",
  rtf: "rtf",
  pptx: "PowerPoint (pptx)",
  odp: "OpenDocument-presentatie (odp)",
  xlsx: "Excel (xlsx)",
  ods: "OpenDocument-rekenblad (ods)",
  text: "platte tekst (md, txt, csv, ics)",
  epub: "epub",
  doc: "Word (doc)",
  xls: "Excel (xls)",
  ppt: "PowerPoint (ppt)",
  image: "afbeelding (png, jpg)",
  other: "ander bestand",
};

/** Extensions that name a kind other than themselves. */
// An agenda item (ics) and a business card (vcf) are plain text too, and servers often send them as application/octet-stream.
const BY_EXTENSION: Record<string, DocumentKind> = { md: "text", markdown: "text", txt: "text", csv: "text", ics: "text", ical: "text", ifb: "text", vcs: "text", vcf: "text" };

const BY_CONTENT_TYPE: Record<string, DocumentKind> = {
  "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.oasis.opendocument.text": "odt",
  "application/rtf": "rtf",
  "text/rtf": "rtf",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "application/vnd.oasis.opendocument.presentation": "odp",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.oasis.opendocument.spreadsheet": "ods",
  "application/epub+zip": "epub",
  "application/msword": "doc",
  "application/vnd.ms-excel": "xls",
  "application/vnd.ms-powerpoint": "ppt",
  "text/plain": "text",
  "text/markdown": "text",
  "text/x-markdown": "text",
  "text/csv": "text",
  "text/calendar": "text",
  "text/vcard": "text",
  "text/x-vcard": "text",
};

/** The kind of document an address points at, by its extension; null when it is none. */
export function documentKind(url: string): DocumentKind | null {
  let path: string;
  try {
    path = new URL(url).pathname;
  } catch {
    return null;
  }
  const extension = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase() ?? "";
  if (extension in BY_EXTENSION) return BY_EXTENSION[extension]!;
  return extension !== "text" && extension !== "other" && (DOCUMENT_KINDS as readonly string[]).includes(extension) ? (extension as DocumentKind) : null;
}

/** Picture files a link can lead to that are read as a document: the formats the toolbox can decode for text recognition. */
const IMAGE_FILE = /\.(png|jpe?g)$/i;

/**
 * Whether an address points at a picture file that is read as a document when a page links to it
 * with a text of its own. A link that holds only a picture shows that picture enlarged, and that
 * is no document; that decision is the inventory's, by the link.
 */
export function isImageFile(url: string): boolean {
  try {
    return IMAGE_FILE.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

/** How much of a file is looked at to tell its kind by what is in it. `kindOfContent` wants one byte more, to know that there is more. */
export const SNIFF_BYTES = 65_536;

/** The character set a `Content-Type` header names, lower case; null when it names none. */
export function charsetOf(contentType: string | null): string | null {
  const match = /;\s*charset\s*=\s*"?([^";\s]+)"?/i.exec(contentType ?? "");
  return match ? match[1]!.toLowerCase() : null;
}

/**
 * Plain text bytes as text: in the character set the server names, else UTF-16 when a byte order
 * mark says so, else UTF-8 when the bytes are valid UTF-8, else windows-1252 (a superset of
 * Latin-1). `partial` is for the start of a longer file, which may end in the middle of a character.
 */
export function decodeText(bytes: Buffer, charset: string | null, partial = false): { text: string; validUtf8: boolean; decodedAs: string } {
  let validUtf8 = true;
  let utf8 = "";
  try {
    utf8 = textDecoder("utf-8", { fatal: true }).decode(bytes, { stream: partial });
  } catch {
    validUtf8 = false;
  }
  const bom = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : null;
  for (const label of [charset, bom]) {
    if (!label) continue;
    try {
      return { text: textDecoder(label).decode(bytes, { stream: partial }), validUtf8, decodedAs: label };
    } catch {
      // A name the decoder does not know: decoded as below.
    }
  }
  if (validUtf8) return { text: utf8, validUtf8, decodedAs: "utf-8" };
  return { text: decodeWindows1252(bytes), validUtf8, decodedAs: "windows-1252" };
}

/** The names of the entries of a zip archive whose local headers lie in `start`. */
function zipEntryNames(start: Buffer): string[] {
  const names: string[] = [];
  for (let at = start.indexOf("PK\x03\x04", 0, "latin1"); at >= 0 && at + 30 <= start.length; at = start.indexOf("PK\x03\x04", at + 4, "latin1")) {
    names.push(start.toString("latin1", at + 30, Math.min(start.length, at + 30 + start.readUInt16LE(at + 26))));
  }
  return names;
}

/**
 * The kind of a file by what is in it, for a file the inventory could not place by its extension or
 * by what the server said: the signature of a known format, or else plain text. Text is what decodes
 * (see `decodeText`, with the character set the server named) to characters without a null and with
 * hardly any control characters, so text in windows-1252, Latin-1 or UTF-16 counts too. Null for a
 * file that is neither, such as a picture, a program or a zip archive that is no office file.
 */
export function kindOfContent(bytes: Buffer, charset: string | null = null): DocumentKind | null {
  const start = bytes.subarray(0, SNIFF_BYTES);
  const latin = start.toString("latin1");
  if (latin.startsWith("%PDF-")) return "pdf";
  if (latin.startsWith("{\\rtf")) return "rtf";
  if (latin.startsWith("PK\x03\x04")) {
    // OpenDocument names its kind in the first entry; Office Open XML has a part list and a folder per kind.
    const kind = /mimetypeapplication\/vnd\.oasis\.opendocument\.(text|presentation|spreadsheet)/.exec(latin)?.[1];
    if (kind) return ({ text: "odt", presentation: "odp", spreadsheet: "ods" } as const)[kind as "text" | "presentation" | "spreadsheet"];
    if (latin.includes("mimetypeapplication/epub+zip")) return "epub";
    const names = zipEntryNames(start);
    if (!names.includes("[Content_Types].xml")) return null;
    for (const [folder, office] of [["word/", "docx"], ["ppt/", "pptx"], ["xl/", "xlsx"]] as const) if (names.some((name) => name.startsWith(folder))) return office;
    return null;
  }
  const { text } = decodeText(start, charset, bytes.length > SNIFF_BYTES);
  if (text.includes("\0")) return null;
  // Tab, line feed, form feed and carriage return belong in text; other C0 and C1 controls are rare in it and common in binary data.
  const controls = text.match(/[\x01-\x08\x0b\x0e-\x1f\x7f-\x9f]/g)?.length ?? 0;
  return controls * 100 <= text.length ? "text" : null;
}

/** Why a file that is neither a known format nor text is not read. */
export const BINARY_REASON_NL = "het bestand bevat geen tekst en is van een soort die de toolbox niet kent, zoals een afbeelding, een programma of een zip-archief; het wordt niet ingelezen";

/** The kind of document a server says it sends; null when it is none. */
export function kindOfContentType(contentType: string | null): DocumentKind | null {
  return BY_CONTENT_TYPE[(contentType ?? "").split(";")[0]!.trim().toLowerCase()] ?? null;
}

/** Whether a navigation error is Playwright's "Download is starting": the browser saves the address as a file, so it is no page that failed to load. */
export const startedDownload = (message: string): boolean => /\bDownload is starting\b/.test(message);

/** One document on the origin of the run, as the inventory found it. */
export interface InventoryDocument {
  url: string;
  kind: DocumentKind;
  slug: string;
  /** The pages that link to it, each with the text of the link and, for a link with a `download` attribute, the file name it offers ("" when it names none). Empty for a document that is only in the sitemap. */
  linkedFrom: { page: string; text: string; download?: string }[];
  /** What the server said to one HEAD request; null when it was not asked or did not answer. */
  bytes: number | null;
  /** `Last-Modified` as an ISO date. Office files from before 23 September 2018 are exempt (`exemptByDate`). */
  lastModified: string | null;
  contentType: string | null;
  status: number | null;
  /** Why size and date are missing, when they are. */
  notAsked?: string;
}

export interface DocumentTotals {
  /** Documents on the origin of the run. */
  onSite: number;
  byKind: Partial<Record<DocumentKind, number>>;
  /** Links to documents on another origin: counted, never fetched. */
  elsewhere: number;
  elsewhereByKind: Partial<Record<DocumentKind, number>>;
}

/**
 * Why size and date are missing for a document whose address redirects to a host outside the
 * site. An inventory from before such documents were counted as elsewhere still lists them
 * among the documents of the site with this reason; it is how they are recognised there.
 */
export const REDIRECTS_ELSEWHERE_NL = "het adres verwijst door naar een ander domein";

/** Whether a document of an inventory lies on the site: on one of its origins, under the path of the site on the first, and not redirecting to a host outside it. */
export function isSiteDocument(document: InventoryDocument, origins: readonly string[], prefix = `${origins[0]}/`): boolean {
  return isInScope(document.url, origins, prefix) && document.notAsked !== REDIRECTS_ELSEWHERE_NL;
}

/**
 * The documents of the site and the count of those elsewhere. A new inventory already counts a
 * document that redirects to another host as elsewhere; an older one listed it on the site, and
 * here it moves to the count elsewhere, so an old run gives the same sample a new one would.
 */
export function siteDocuments(inventory: OriginSource & { documents?: InventoryDocument[] | undefined; documentTotals?: DocumentTotals | undefined }): { onSite: InventoryDocument[]; elsewhere: number } {
  const origins = siteOrigins(inventory);
  const all = inventory.documents ?? [];
  const prefix = inventory.baseUrl === undefined ? `${origins[0]}/` : scopePrefix(inventory.baseUrl);
  const onSite = all.filter((document) => isSiteDocument(document, origins, prefix));
  return { onSite, elsewhere: (inventory.documentTotals?.elsewhere ?? 0) + all.length - onSite.length };
}

export type SampleDocumentReason = "all" | "structured" | "random";

/** One document of the sample. Its label ("D03") is what a finding points at. */
export interface SampleDocument {
  label: string;
  url: string;
  kind: DocumentKind;
  slug: string;
  /** Why this document is in the sample, in Dutch: it is printed in the report. */
  reason: string;
  linkedFrom: InventoryDocument["linkedFrom"];
  bytes: number | null;
  lastModified: string | null;
}

/** Labels of documents: "D01", "D02", ... next to the "P01" of pages. */
export function documentLabels(count: number): string[] {
  const width = Math.max(2, String(count).length);
  return Array.from({ length: count }, (_item, index) => `D${String(index + 1).padStart(width, "0")}`);
}

export const isDocumentLabel = (label: string): boolean => /^D\d{2,}$/.test(label);

/** "3 pdf, 1 Word (docx)" */
export function kindsNl(byKind: Partial<Record<DocumentKind, number>>): string {
  return DOCUMENT_KINDS.filter((kind) => (byKind[kind] ?? 0) > 0)
    .map((kind) => `${byKind[kind]} ${KIND_NAME_NL[kind]}`)
    .join(", ");
}

export const countByKind = (items: { kind: DocumentKind }[]): Partial<Record<DocumentKind, number>> => {
  const counts: Partial<Record<DocumentKind, number>> = {};
  for (const item of items) counts[item.kind] = (counts[item.kind] ?? 0) + 1;
  return counts;
};

// ------------------------------------------------------------------ what is measured

export interface DocumentHeading {
  level: number;
  text: string;
  /** Page of a PDF or slide of a presentation, counted from 1; null when the file does not say. */
  page: number | null;
}

export interface DocumentImage {
  page: number | null;
  /** The text alternative; null when there is none. */
  alt: string | null;
  /** The other pages of a PDF that show the same picture, such as a logo on every page. Absent when there are none. */
  alsoOn?: number[];
  /** Marked as decoration by the author (an artifact in PDF, "decorative" in an office file). */
  decorative?: boolean;
  /** Of a picture in a PDF without an alternative here: another page where the very same picture has one. That does not say it is decoration here. */
  alternativeElsewhere?: { page: number; alt: string };
  /** What the file calls it, or the text around it, to find it back. */
  context: string;
}

export interface DocumentTable {
  page: number | null;
  rows: number | null;
  /** Header cells (TH in PDF) or a row marked as header. */
  headerCells: number;
  hasHeader: boolean;
  /** Of a table with header cells in a PDF: rows of only header cells, rows with header cells next to other cells, header cells without a direction (Scope), and cells that name their header cells (Headers). */
  headerRows?: number;
  rowsThatMixHeaders?: number;
  headersWithoutScope?: number;
  cellsNamingHeaders?: number;
  /** The text of the first row, to find the table back. */
  firstRow: string[];
}

export interface DocumentLink {
  page: number | null;
  text: string;
  /** Where it leads; null when the file does not say. */
  href: string | null;
}

export interface DocumentField {
  page: number | null;
  type: string;
  /** The name assistive technology reads (TU in PDF, of a button else its caption); null when there is none. */
  name: string | null;
  /** The internal name of the field. */
  id: string;
  // What follows is absent in a measurement from before forms were read, and `label` is what shows that.
  kind?: "text" | "checkbox" | "radio" | "button" | "combo" | "list" | "signature";
  /** The text a visitor sees with the field, by its place on the page; null when there is none, or when it was not measured. */
  label?: string | null;
  labelAt?: "left" | "above" | "right" | "below";
  labelNotMeasured?: true;
  /** All text close to the field, when that is more than the label. */
  around?: string;
  /** Not on the page until a script shows it. */
  hidden?: true;
  required?: true;
  /** Required, and neither the text with the field nor its name says so. */
  requiredNotSaid?: true;
  readOnly?: true;
  /** Of a radio button or a checkbox: its value in the file. */
  option?: string;
  checked?: boolean;
  value?: string;
  maxLength?: number;
  /** The tag that holds the field; null in a tagged file when none does. Absent in a file without tags. */
  tag?: string | null;
  /** The name is what a program fills in by itself, such as "Text12". */
  nameSaysNothing?: true;
  /** A button or a field for one letter with the size and place of a checkbox. */
  looksLikeCheckbox?: true;
  check?: FieldCheck;
  /** A button that sends the form. */
  sends?: true;
  /** A script that only an event of the mouse starts. */
  onlyOnMouse?: string[];
  mouseScript?: string;
  doesNothing?: true;
}

/** What a script of a field does with what was filled in, as far as its text tells. */
export interface FieldCheck {
  /** What the functions built into the program ask, such as "datum als dd-mm-yyyy". */
  asks?: string[];
  /** A script of the document itself refuses a value. */
  refuses?: boolean;
  /** How a visitor gets to know: a message of the document, something that is shown or filled in, only a colour, nothing, or what the program says by itself. */
  tells?: "message" | "showsSomething" | "colourOnly" | "nothing" | "program";
  messages?: string[];
  script?: string;
}

/** How Tab goes through the fields of one page. */
export interface PdfTabOrder {
  page: number;
  /** What the file says the order follows; "file": nothing, and then programs take the order of the fields in the file. */
  setBy: "tags" | "rows" | "columns" | "file";
  /** In the order of Tab, each with its number in the order of reading. */
  stops: string[];
  stopsNotShown?: number;
  /** Where Tab goes back up or to the left. */
  back: string[];
}

export interface PdfForms {
  /** An XFA form next to the fields, or instead of them ("dynamic"): most programs cannot show that one. */
  xfa: "static" | "dynamic" | null;
  /** How many buttons send the form. */
  sends: number;
  /** Lines anywhere in the document on what has to be filled in. */
  aboutRequired: { page: number; text: string }[];
  tabOrder: PdfTabOrder[];
  /** Radio buttons that are one choice, with the text over them. */
  groups: { page: number; id: string; question: string | null; questionNotMeasured?: true; options: string[] }[];
}

/** A paragraph that looks like a heading (short, all bold) but has no heading style. */
export interface FakeHeading {
  text: string;
  page: number | null;
}

/** What a page of a tagged PDF shows that no tag holds and that is not marked as decoration: assistive technology passes over it. */
export interface UntaggedPage {
  page: number;
  /** How often text is painted. */
  textPieces: number;
  /** The text itself, cut off at a limit; null when it could not be read. */
  text: string | null;
  pictures: number;
  /** Drawn shapes, without lines. */
  shapes: number;
}

/** A page with a drawing of shapes that no figure holds: a chart or a map is often drawn that way. Of a drawing that returns on page after page only the first. */
export interface PdfDrawing {
  page: number;
  shapes: number;
  marking: "decoration" | "none";
}

/** Text with one combination of colours, and the contrast between them. */
export interface PdfTextContrast {
  foreground: string;
  background: string | null;
  /** Null when there is no single one: the background is a photo, or the text was not seen. */
  ratio: number | null;
  required: number;
  reasonNl?: string;
  pieces: number;
  pages: number[];
  /** On an uneven background with the ratio against its worst and its best part. */
  examples: { page: number; text: string; worstRatio?: number; bestRatio?: number }[];
}

/** A link in running text that differs from the text next to it in colour alone. */
export interface PdfColourLink {
  page: number;
  text: string;
  beside: string;
  link: string;
  around: string;
  ratio: number;
}

/** Text in the size and weight of the running text and in another colour, that is no link. */
export interface PdfColouredText {
  colour: string;
  body: string;
  ratio: number;
  pieces: number;
  pages: number[];
  examples: { page: number; text: string }[];
}

/** The colours of what is drawn on a page outside its text, without what every page has. */
export interface PdfPageColours {
  page: number;
  /** The colour most of the page has. */
  paper: string;
  /** How many clearly different colours there are, without grey. */
  hues: number;
  /** The largest first, each with its contrast with `paper`. */
  colours: { colour: string; ratio: number }[];
}

export interface PdfColours {
  pagesMeasured: number;
  /** Absent when every page was. */
  pagesNotMeasured?: number[];
  pieces: number;
  links: number;
  linksInText: number;
  failed: { total: number; rows: PdfTextContrast[] };
  cantTell: { total: number; rows: PdfTextContrast[] };
  lowestPassing: PdfTextContrast[];
  linksByColour: { total: number; rows: PdfColourLink[] };
  colouredText: PdfColouredText[];
  pages: PdfPageColours[];
}

/** A page whose text layer says something else than what is to be read on it: assistive technology gets signs without meaning. */
export interface UnreadablePage {
  page: number;
  /** What the text layer says. */
  textLayer: string;
  /** What text recognition read in the picture of the page; null when it was not available. */
  onPage: string | null;
}

export interface PdfFacts {
  tagged: boolean;
  /** Whether the viewer shows the title in its title bar (ViewerPreferences/DisplayDocTitle). */
  displayDocTitle: boolean;
  pdfVersion: string | null;
  producer: string | null;
  /** veraPDF PDF/UA-1 per failed rule; `available` false when veraPDF is not installed or gave no result. */
  pdfUa: { available: boolean; compliant: boolean | null; reasonNl: string | null; failedRules: { clause: string; test: number; description: string; failedChecks: number }[] };
  bookmarks: { count: number; titles: string[] };
  /** Counts of structure elements by their standard type. */
  tags: Record<string, number>;
  /** Whether the text of each tag could be read; without it headings and links have no text. */
  tagTextRead: boolean;
  encryption: { encrypted: boolean; /** False when the file forbids assistive technology to read the text. */ accessibilityAllowed: boolean };
  /** Per page: how many characters of text it has, and whether it is a picture of text only. */
  pageText: { page: number; characters: number; /** Words that text recognition found in the picture of the page; null when not tried. */ recognisedWords: number | null; /** The first words of those that the text layer of the page does not have; null when not tried, absent in an older measurement. */ notInTextLayer?: string[] | null; scanOnly: boolean | null; /** How the order of the tags compares with the order in the content: "gelijk", "andere volgorde", "andere inhoud", or null when it cannot be told. */ order: string | null }[];
  scanPages: number[];
  /** Why text recognition was not tried on pages without text, when it was not. */
  scanNotCheckedNl: string | null;
  /** Elements with a language of their own. */
  languageParts: { lang: string; text: string; page: number | null }[];
  lists: number;
  /** How the text is drawn next to how it is tagged: lines that look like a heading and have another tag, and headings drawn as running text. Null when that was not measured, absent without tags and in an older measurement. */
  visualHeadings?: { total: number; notTagged: { page: number; alsoOn?: number[]; text: string; timesBodySize: number; bold: boolean; tag: string }[]; drawnAsText: { page: number; text: string }[] } | null;
  /** Pictures in the content of the pages, tagged or not; one that returns on more pages counts once. */
  imageObjects: number;
  /** What the pages paint outside the tags; null when that was not measured, absent in an older measurement. In a file without tags `untagged` is empty: there nothing is tagged. */
  content?: { /** Counts of the whole document: `untagged` and `drawings` stop at a limit. */ total: { pages: number; textPieces: number; pictures: number; shapes: number; drawings: number }; untagged: UntaggedPage[]; drawings: PdfDrawing[] } | null;
  /** The contrast of the text and the use of colour; null when that was not measured, absent in an older measurement. */
  colours?: PdfColours | null;
  /** Text that no program can read because the file does not say which letters it stands for; null when that was not measured, absent in an older measurement. `notChecked` counts pages whose font and words give reason for doubt and that were not laid next to text recognition. */
  unreadableText?: { pages: UnreadablePage[]; notChecked: number } | null;
  /** The form in the file; null when it has none, absent in an older measurement. */
  forms?: PdfForms | null;
  /** Link annotations on the pages, tagged or not. */
  linkAnnotations: number;
  /** Link tags without text inside a link tag with the same href; they are counted as part of the outer link and not listed in `links`. */
  nestedLinks: number;
  /** How many there are of each, before the lists were cut off at their limit. */
  counts: { headings: number; images: number; tables: number; links: number; fields: number; /** Of all of them; absent in an older measurement. */ imagesWithoutAlternative?: number; imagesDecorative?: number; tablesWithoutHeader?: number; fieldsWithoutName?: number };
  /** False when the objects of the file were not read, so that an empty list or a missing language says nothing. Absent when they were. */
  structureRead?: false;
}

export interface PlainTextFacts {
  /** By the type the server names, or else by the extension. */
  format: "markdown" | "csv" | "plain";
  /** The `Content-Type` header of the download; null when the server sent none. */
  contentType: string | null;
  /** The character set that header names; null when it names none. A browser that shows the file then guesses, and can show "Ã©" for "é". */
  charset: string | null;
  /** Whether the bytes are valid UTF-8. */
  validUtf8: boolean;
  /** Whether there is any byte beyond ASCII: only then does a missing character set change what a reader sees. */
  nonAscii: boolean;
  /** How the text was decoded for the facts: the named character set, UTF-8 when the bytes are valid UTF-8, or windows-1252. */
  decodedAs: string;
  lines: number;
}

/** What the character set of a plain text file means for a reader, in Dutch; null when nothing is amiss. */
export function charsetNoteNl(plain: PlainTextFacts): string | null {
  if (plain.charset && /^utf-?8$/.test(plain.charset) && !plain.validUtf8) return `De server noemt de tekenset ${plain.charset}, maar de bytes zijn geen geldige UTF-8: letters met accenten komen verkeerd over.`;
  if (plain.charset || !plain.nonAscii) return null;
  return `De server noemt geen tekenset (Content-Type: ${plain.contentType ?? "geen"}) en het bestand bevat tekens buiten ASCII. Een browser die het bestand opent, moet de tekenset raden en kan letters met accenten verkeerd tonen ("Ã©" voor "é"). De bytes zijn ${plain.validUtf8 ? "geldige" : "geen geldige"} UTF-8${plain.validUtf8 ? ": een teksteditor die UTF-8 aanneemt, toont ze goed" : ""}.`;
}

/**
 * Plain text has no property for a title or a language. WCAG2ICT replaces 2.4.2 for documents
 * by one that applies only to formats with a title property; for 3.1.1 it makes no such
 * exception for documents, but the format offers no way to meet it. Both are given to the
 * judge as not applicable to the file, not as a gap, with the reason in the facts.
 */
export const PLAIN_TITLE_NOT_APPLICABLE_NL = "Platte tekst heeft geen titeleigenschap. WCAG2ICT vervangt 2.4.2 voor documenten door '2.4.2 Non-web Document Titled', dat alleen geldt voor formaten met een titeleigenschap die in de gangbare programma's te bewerken is. Voor dit bestand is 2.4.2 daarom niet van toepassing; de bestandsnaam en de eerste kop zijn een waarneming.";
export const PLAIN_LANGUAGE_NOT_APPLICABLE_NL = "Platte tekst kan geen taal opgeven: het formaat heeft daar geen eigenschap of opmaak voor. WCAG2ICT maakt daarvoor bij documenten geen uitzondering; bij software merkt het op dat techniek waarin hulpsoftware de taal niet kan bepalen, het criterium niet kan halen. De toolbox telt 3.1.1 en 3.1.2 voor dit bestand als niet van toepassing, niet als fout en niet als open punt. Een andere onderzoeker kan dat anders wegen.";
export const IMAGE_TITLE_NOT_APPLICABLE_NL = "Een png- of jpg-bestand heeft geen titeleigenschap die de gangbare programma's tonen of laten bewerken. WCAG2ICT vervangt 2.4.2 voor documenten door '2.4.2 Non-web Document Titled', dat alleen geldt voor formaten met zo'n titeleigenschap. Voor dit bestand is 2.4.2 daarom niet van toepassing; de bestandsnaam en de tekst van de link zijn een waarneming.";
export const IMAGE_LANGUAGE_NOT_APPLICABLE_NL = "Een png- of jpg-bestand kan geen taal opgeven waar hulpsoftware op let. De toolbox telt 3.1.1 en 3.1.2 voor dit bestand als niet van toepassing, niet als fout en niet als open punt, zoals bij platte tekst. Een andere onderzoeker kan dat anders wegen.";

export interface OfficeFacts {
  /** Paragraphs that are short and wholly bold but have no heading style. */
  fakeHeadings: FakeHeading[];
  lists: { real: number; /** Paragraphs that start with a dash, a bullet or a number but are no list. */ typed: number };
  /** Presentations: one entry per slide. */
  slides?: { slide: number; title: string | null; /** The texts of the slide in the order assistive technology reads them. */ readingOrder: string[] }[];
  /** Spreadsheets: one entry per sheet. */
  sheets?: { name: string; firstRow: string[]; /** Whether a table with a header row is defined over the data. */ headerRowDefined: boolean }[];
  languageParts: { lang: string; text: string }[];
}

/** A picture file read as a document: its size, and the text recognition found in it. */
export interface ImageFacts {
  format: "png" | "jpeg";
  width: number;
  height: number;
  /** Words recognised with confidence; null when text recognition was not available. */
  recognisedWords: number | null;
  /** The recognised text, cut off at 400 characters; null when text recognition was not available. */
  recognisedText: string | null;
}

/** Thrown when a file is beyond what loep reads: a limit of loep, no fault in the file. The message goes into the facts and follows "want" in the report. */
export class BeyondLimit extends Error {}

/** Thrown when no program that can read the file is on this machine: no fault in the file either. */
export class MissingProgram extends Error {}

/**
 * Why a document was not read, when that lies with loep or the machine it runs on: the file is too large, it did not
 * arrive in time, the disk has no room for it, or a program that reads it is not installed.
 */
export type DocumentLimit = "size" | "time" | "space" | "tools";

/** Everything measured in one document. Nothing here judges anything. */
export interface DocumentFacts {
  label: string;
  url: string;
  kind: DocumentKind;
  /** "read": measured. "notRead": the kind is not read. "failed": it could not be fetched or opened. */
  status: "read" | "notRead" | "failed";
  /** With "notRead" and "failed": why. */
  reasonNl: string | null;
  /** With "failed": the limit of loep the document ran into, when that is why it was not read. Absent otherwise. */
  limit?: DocumentLimit;
  bytes: number | null;
  sha256: string | null;
  measuredAt: string;
  title: string | null;
  language: string | null;
  /** Pages of a PDF or text document, slides of a presentation, sheets of a spreadsheet; null when unknown. */
  pages: number | null;
  headings: DocumentHeading[];
  images: DocumentImage[];
  tables: DocumentTable[];
  links: DocumentLink[];
  fields: DocumentField[];
  pdf?: PdfFacts;
  office?: OfficeFacts;
  plain?: PlainTextFacts;
  image?: ImageFacts;
  /** Files next to facts.json, relative to the run: the text and the pictures of the first pages. */
  files: { text: string | null; tagTree: string | null; pageImages: string[] };
  /** Programs that were missing, and what was therefore not measured. */
  notMeasuredNl: string[];
  /** With "read": which parts of the document were not read, and why, a sentence each. A verdict on the document says nothing about them. Absent when everything was read that loep reads. */
  partialNl?: string[];
  /** With "read": time or disk space ran out, so the next `documents` reads the file again. Absent otherwise. */
  readAgain?: true;
}

/** A page of a PDF that has to be looked at to judge its pictures, with how many of each kind are on it. */
export interface PageToLookAt {
  page: number;
  withoutAlternative?: number;
  /** Without an alternative here, while the very same picture has one on another page. */
  alternativeElsewhere?: number;
  /** Shapes drawn without a tag, or marked as decoration. */
  drawnShapes?: number;
  /** On a page with such a drawing: the text that no tag holds, such as the labels of a chart. */
  textWithoutTag?: string;
  scan?: true;
  markedDecorative?: number;
  withAlternative?: number;
}

/**
 * The pages of a PDF on which there is something to look at: every picture on one page where it is shown, every
 * drawing no figure holds and every scan. First the pages with a picture nobody gets to hear of, then those with
 * pictures that have an alternative elsewhere or are called decoration, then those with only alternatives to compare with the picture.
 */
export function pagesToLookAt(facts: DocumentFacts): PageToLookAt[] {
  const pages = new Map<number, PageToLookAt>();
  const on = (page: number): PageToLookAt => {
    const known = pages.get(page) ?? { page };
    pages.set(page, known);
    return known;
  };
  for (const image of facts.images) {
    if (image.page === null) continue;
    const kind = image.alt ? "withAlternative" : image.decorative ? "markedDecorative" : image.alternativeElsewhere ? "alternativeElsewhere" : "withoutAlternative";
    const entry = on(image.page);
    entry[kind] = (entry[kind] ?? 0) + 1;
  }
  for (const drawing of facts.pdf?.content?.drawings ?? []) {
    const entry = on(drawing.page);
    entry.drawnShapes = (entry.drawnShapes ?? 0) + drawing.shapes;
    const text = facts.pdf!.content!.untagged.find((page) => page.page === drawing.page)?.text;
    if (text) entry.textWithoutTag = text;
  }
  for (const page of facts.pdf?.scanPages ?? []) on(page).scan = true;
  const rank = (entry: PageToLookAt): number => (entry.withoutAlternative || entry.scan ? 0 : entry.alternativeElsewhere || entry.drawnShapes || entry.markedDecorative ? 1 : 2);
  return [...pages.values()].sort((a, b) => rank(a) - rank(b) || a.page - b.page);
}

/** A page of a PDF to look at for the use of colour, with what the measurement saw there. */
export interface PageForColour extends PageToLookAt {
  /** Text below the required contrast, and text of which the contrast has no single value (1.4.3). */
  tooLowContrast?: number;
  contrastToJudge?: number;
  /** Links in running text that only their colour tells apart (1.4.1). */
  linksByColour?: number;
  /** Coloured text among text of the same size and weight (1.4.1). */
  colouredText?: true;
  /** How many clearly different colours are drawn on the page outside the text (1.4.1). */
  hues?: number;
  fields?: number;
  /** The colours drawn outside the text with their contrast with the page, whose own colour is `paper` (1.4.11). */
  paper?: string;
  colours?: { colour: string; ratio: number }[];
}

/**
 * The pages of a PDF to look at for a criterion on colour: those with a measured sign first, then those with a picture
 * or a scan, because a program does not know what a colour in a picture means.
 */
export function pagesForColour(facts: DocumentFacts, criterion: string): PageForColour[] {
  const pages = new Map<number, PageForColour>(pagesToLookAt(facts).map((entry) => [entry.page, { ...entry }]));
  const colours = facts.pdf?.colours;
  const signs = new Set<number>();
  const on = (page: number, sign = true): PageForColour => {
    const known = pages.get(page) ?? { page };
    pages.set(page, known);
    if (sign) signs.add(page);
    return known;
  };
  if (criterion === "1.4.3") {
    for (const [key, rows] of [["tooLowContrast", colours?.failed.rows], ["contrastToJudge", colours?.cantTell.rows]] as const) {
      for (const row of rows ?? []) {
        // Of a combination of colours that returns on every page a few pages say enough.
        for (const page of row.pages.slice(0, 3)) on(page)[key] = (on(page)[key] ?? 0) + 1;
      }
    }
  } else if (criterion === "1.4.1") {
    for (const link of colours?.linksByColour.rows ?? []) on(link.page).linksByColour = (on(link.page).linksByColour ?? 0) + 1;
    for (const row of colours?.colouredText ?? []) for (const page of row.pages.slice(0, 3)) on(page).colouredText = true;
    const withTable = new Set(facts.tables.map((table) => table.page));
    for (const { page, hues } of colours?.pages ?? []) if (hues >= 2 || (hues === 1 && withTable.has(page))) on(page).hues = hues;
  } else {
    for (const { page, paper, colours: drawn } of colours?.pages ?? []) {
      const pale = drawn.some(({ ratio }) => ratio < 3);
      if (pale || pages.has(page)) Object.assign(on(page, pale), { paper, colours: drawn });
    }
    for (const field of facts.fields) if (field.page !== null) on(field.page).fields = (on(field.page).fields ?? 0) + 1;
  }
  return [...pages.values()].sort((a, b) => Number(signs.has(b.page)) - Number(signs.has(a.page)) || a.page - b.page);
}

/** The criteria for which the form in a pdf is judged. */
export const FORM_CRITERIA = ["2.1.1", "2.4.3", "3.3.1", "3.3.2", "4.1.2"];
/** Whether a document that was read has no form for sure: of an office file nobody knows. */
export const hasNoForm = (facts: DocumentFacts): boolean => !facts.office && !(facts.pdf && (facts.pdf.structureRead === false || facts.pdf.forms !== null));

/** Whether a field is there for a visitor to fill in or press. */
export const isFillable = (field: DocumentField): boolean => !field.hidden && !field.readOnly;

/** The pages of a pdf to look at for a criterion on its form: for 3.3.1 those with a field that is checked, for 2.4.3 those with more than one field, else every page with one. */
export function pagesForForm(facts: DocumentFacts, criterion: string): { page: number; fields: number }[] {
  const pages = new Map<number, number>();
  const counts = criterion === "3.3.1" ? facts.fields.filter((field) => field.check || field.sends) : facts.fields;
  for (const field of counts) if (field.page !== null && !field.hidden) pages.set(field.page, (pages.get(field.page) ?? 0) + 1);
  return [...pages].filter(([page]) => criterion !== "2.4.3" || (facts.pdf?.forms?.tabOrder.some((order) => order.page === page) ?? true)).map(([page, fields]) => ({ page, fields })).sort((a, b) => a.page - b.page);
}

/** Whether what a check asks for can be read next to the field: a pattern, an example or a limit. */
export function saysFormat(asks: readonly string[], texts: readonly (string | null | undefined)[]): boolean {
  const text = texts.filter(Boolean).join(" ");
  if (/\b(?:bijv|bijvoorbeeld|voorbeeld|zoals|formaat|notatie)\b/i.test(text)) return true;
  return asks.every((asked) => {
    if (asked.startsWith("datum")) return /\b[dj]{1,2}[-/. ]+m{1,4}[-/. ]+[jy]{2,4}|[jy]{4}[-/. ]+m{1,2}[-/. ]+d{1,2}|\b\d{1,2}[-/. ]+\d{1,2}[-/. ]+\d{2,4}/i.test(text);
    if (asked.startsWith("tijd")) return /\bu{1,2}[:.]m{2}|\bh{1,2}[:.]m{2}|\d{1,2}[:.]\d{2}/i.test(text);
    if (asked.startsWith("vorm")) return /\d/.test(text);
    if (/^(?:vanaf|tot)/.test(asked)) return (asked.match(/\d+/g) ?? []).every((number) => text.replace(/(?<=\d)[. ](?=\d{3}\b)/g, "").includes(number));
    return asked === "getal" ? true : /\d/.test(text);
  });
}

/** What a visitor should know before filling in and cannot read at the field: the form a value has to have. */
export const formatNotSaid = (field: DocumentField): boolean => isFillable(field) && !field.labelNotMeasured && (field.check?.asks?.length ?? 0) > 0 && !saysFormat(field.check!.asks!, [field.label, field.around, field.name]);

/** A page of a PDF to lay next to its tags, with what the measurement saw there that asks for a closer look. */
export interface PageToCompare {
  page: number;
  /** Lines that look like a heading and have another tag. */
  looksLikeHeading?: number;
  /** Headings of the tags that are drawn as running text. */
  headingDrawnAsText?: number;
  /** Tables without header cells, or whose header cells do not say whether they belong to a row or a column while both occur. */
  tablesToCheck?: number;
  /** How the order of the tags compares with that of the content, when they differ. */
  order?: string;
  textWithoutTag?: true;
  fieldsWithoutName?: number;
}

/** How many pages of one document an agent has to see, and how many of all documents of a run together for one criterion. */
export const PAGES_PER_DOCUMENT = 40;
export const PAGES_PER_RUN = 160;
/** How many pages `document <label> --page a-b` shows at once. */
export const PAGES_AT_ONCE = 4;

/** The pages `--page` asks for: "7", or "5-8". Empty when it is neither. */
export function pagesOfOption(value: unknown): number[] {
  const match = /^(\d{1,6})(?:-(\d{1,6}))?$/.exec(String(value));
  const from = Number(match?.[1]);
  const to = Number(match?.[2] ?? match?.[1]);
  return match && from >= 1 && to >= from ? Array.from({ length: Math.min(to - from + 1, 1000) }, (_page, index) => from + index) : [];
}

/** Divide `most` over what each asks: who asks little gets all of it, and the others get as much as each other. */
export function shareOut(asked: readonly number[], most: number): number[] {
  const given = asked.map(() => 0);
  for (let left = most; left > 0; ) {
    const open = asked.flatMap((want, index) => (given[index]! < want ? [index] : []));
    if (open.length === 0) break;
    for (const index of open) {
      if (left === 0) break;
      given[index]!++;
      left--;
    }
  }
  return given;
}

/** Whether the header cells of a table leave open what they belong to: rows and columns both have them, and nothing says which is which. */
export const headersUnclear = (table: DocumentTable): boolean => (table.headersWithoutScope ?? 0) > 0 && (table.cellsNamingHeaders ?? 0) === 0 && ((table.headerRows ?? 0) > 1 || (table.rowsThatMixHeaders ?? 0) > 0);

/**
 * The pages of a PDF to lay next to the tags: all of them, or `most`. First those where the measurement saw something
 * that asks for a look, then the rest spread over the whole document. Counts alone say nothing about a page, and the
 * first page says nothing about the last.
 */
export function pagesToCompare(facts: DocumentFacts, most: number): PageToCompare[] {
  const { pdf } = facts;
  const count = facts.pages ?? 0;
  if (!pdf || count === 0) return [];
  const pages = new Map<number, PageToCompare>();
  const on = (page: number | null): PageToCompare | null => {
    if (page === null) return null;
    const known = pages.get(page) ?? { page };
    pages.set(page, known);
    return known;
  };
  const add = (page: number | null, key: "looksLikeHeading" | "headingDrawnAsText" | "tablesToCheck" | "fieldsWithoutName"): void => {
    const entry = on(page);
    if (entry) entry[key] = (entry[key] ?? 0) + 1;
  };
  for (const line of pdf.visualHeadings?.notTagged ?? []) for (const page of [line.page, ...(line.alsoOn ?? [])]) add(page, "looksLikeHeading");
  for (const heading of pdf.visualHeadings?.drawnAsText ?? []) add(heading.page, "headingDrawnAsText");
  for (const table of facts.tables) if (!table.hasHeader || headersUnclear(table)) add(table.page, "tablesToCheck");
  for (const field of facts.fields) if (!field.name && !field.hidden) add(field.page, "fieldsWithoutName");
  for (const page of pdf.pageText) if (page.order === "andere volgorde" || page.order === "verschilt") on(page.page)!.order = page.order;
  // The same words on page after page are its running head and foot.
  const words = (text: string | null): string => (text ?? "").replace(/\d+/g, "#").trim();
  const often = new Map<string, number>();
  for (const page of pdf.content?.untagged ?? []) often.set(words(page.text), (often.get(words(page.text)) ?? 0) + 1);
  for (const page of pdf.content?.untagged ?? []) if (page.textPieces > 0 && often.get(words(page.text))! < 3) on(page.page)!.textWithoutTag = true;

  // The order is compared on words, and a hyphen can make it differ: that comes after what was measured more precisely.
  const all = Array.from({ length: count }, (_page, index) => pages.get(index + 1) ?? { page: index + 1 });
  const onlyOrder = (entry: PageToCompare): boolean => Object.keys(entry).length === 2 && entry.order !== undefined;
  const plain = (entry: PageToCompare): boolean => Object.keys(entry).length === 1;
  const chosen: PageToCompare[] = [];
  for (const group of [all.filter((entry) => !plain(entry) && !onlyOrder(entry)), all.filter(onlyOrder), all.filter(plain)]) {
    const room = Math.min(group.length, most - chosen.length);
    chosen.push(...Array.from({ length: room }, (_page, index) => group[Math.floor((index * group.length) / room)]!));
  }
  return chosen;
}

export const emptyFacts = (label: string, url: string, kind: DocumentKind, status: DocumentFacts["status"], reasonNl: string | null): DocumentFacts => ({
  label,
  url,
  kind,
  status,
  reasonNl,
  bytes: null,
  sha256: null,
  measuredAt: new Date().toISOString(),
  title: null,
  language: null,
  pages: null,
  headings: [],
  images: [],
  tables: [],
  links: [],
  fields: [],
  files: { text: null, tagTree: null, pageImages: [] },
  notMeasuredNl: [],
});

/** Where everything about one document of the sample lives, relative to the run. */
export const documentDir = (document: { slug: string }): string => join("documents", document.slug);
/** Where the fetched file itself is kept, relative to the run. */
export const originalPath = (document: { slug: string; kind: DocumentKind }): string => join(documentDir(document), `original.${document.kind}`);

/** One document of the sample with what was measured in it; `facts` is null until `documents` has run. */
export interface DocumentData {
  label: string;
  item: SampleDocument;
  dir: string;
  facts: DocumentFacts | null;
}

/** The documents of a sample with their facts, in sample order. */
export function loadDocuments(runDir: string, chosen: SampleDocument[] | undefined): DocumentData[] {
  return (chosen ?? []).map((item) => {
    const path = join(runDir, documentDir(item), "facts.json");
    return { label: item.label, item, dir: documentDir(item), facts: existsSync(path) ? readJsonSync<DocumentFacts>(path) : null };
  });
}

// ------------------------------------------------------------------ in the evaluation

/** The documents as the report shows them: what was found, what was examined and what was not. */
export interface EvaluationDocuments {
  onSite: number;
  byKind: Partial<Record<DocumentKind, number>>;
  /** Links to documents on other origins: counted, not examined. */
  elsewhere: number;
  notChosen: number;
  notChosenByKind: Partial<Record<DocumentKind, number>>;
  /** The criteria whose procedure takes the documents into account. */
  criteria: string[];
  items: { label: string; url: string; kind: DocumentKind; title: string | null; pages: number | null; status: DocumentFacts["status"] | "notMeasured"; reasonNl: string | null; reason: string; lastModified: string | null; /** The limit of loep that kept the document from being read; absent otherwise. */ limit?: DocumentLimit; /** The parts of a document that were not read; absent when all of it was. */ partialNl?: string[]; /** A tagged pdf whose tag text could not be read; absent otherwise. */ tagTextNotRead?: true; /** Under the exemption for old office files: a finding on this document alone does not count (#964). Absent otherwise, and in an evaluation from before this was decided. */ exempt?: true; /** An old document a person said is needed for a running process: it counts like any other. Absent otherwise. */ needed?: NeededDocument }[];
}

/** The date before which an office file falls under the exemption of the law, when it is not needed for a running process. */
export const EXEMPTION_DATE = "2018-09-23";
export const EXEMPTION_DATE_NL = "23 september 2018";

/** The exemption is for office file formats, pdf among them: not for a picture or plain text, which a browser shows itself. */
const OFFICE_KINDS: readonly DocumentKind[] = ["pdf", "docx", "odt", "rtf", "pptx", "odp", "xlsx", "ods", "doc", "xls", "ppt"];

/** A date before there were documents on the web is a placeholder of the server, such as 1 January 1970: no date. */
const FIRST_PLAUSIBLE_DATE = "1995-01-01";

/** Whether the server dates this document before the date of the exemption. Without a date it is never exempt: then nobody knows. */
export const exemptByDate = (document: { kind: DocumentKind; lastModified: string | null }): boolean =>
  document.lastModified !== null && document.lastModified.slice(0, 10) >= FIRST_PLAUSIBLE_DATE && document.lastModified.slice(0, 10) < EXEMPTION_DATE && OFFICE_KINDS.includes(document.kind);

/** That an old document is needed for a running process, as a person recorded it with `audit answer --document`. The name stays in the run. */
export interface NeededDocument {
  /** What the person said it is needed for. */
  didNl: string;
  role: string;
  answeredAt: string;
  recordedVia?: RecordedVia;
}

/** The criteria for which a document has to be seen: its contrast and its use of colour. */
const COLOUR_CRITERIA = ["1.4.1", "1.4.3", "1.4.11"];

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;
const listNl = (items: string[]): string => (items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} en ${items.at(-1)}`);

/** What the exemption makes of one document: exempt, or needed after all, or neither because it is not old. */
function exemptionOf(item: SampleDocument, needed: ReadonlyMap<string, NeededDocument>): { exempt?: true; needed?: NeededDocument } {
  if (!exemptByDate(item)) return {};
  const said = needed.get(item.url);
  return said ? { needed: said } : { exempt: true };
}

/** Said of a document that ran into a limit of loep or misses a program, with the reason that was recorded. */
export const notReadByLimitNl = (item: { limit?: DocumentLimit; reasonNl: string | null }): string => `niet ingelezen ${item.limit === "tools" ? "doordat op de computer van het onderzoek een programma ontbreekt" : "door een grens van loep"}${item.reasonNl ? `, want ${item.reasonNl}` : ""}`;

export function evaluationDocuments(documents: DocumentData[], population: { onSite: number; byKind: Partial<Record<DocumentKind, number>>; elsewhere: number; notChosen: number; notChosenByKind: Partial<Record<DocumentKind, number>> }, criteria: string[], needed: ReadonlyMap<string, NeededDocument> = new Map()): EvaluationDocuments {
  return {
    onSite: population.onSite,
    byKind: population.byKind,
    elsewhere: population.elsewhere,
    notChosen: population.notChosen,
    notChosenByKind: population.notChosenByKind,
    criteria,
    items: documents.map((document) => ({ label: document.label, url: document.item.url, kind: document.item.kind, title: document.facts?.title ?? null, pages: document.facts?.pages ?? null, status: document.facts?.status ?? "notMeasured", reasonNl: document.facts ? document.facts.reasonNl : "het document is niet gemeten: het commando documents is niet gedraaid", reason: document.item.reason, lastModified: document.item.lastModified, ...(document.facts?.limit ? { limit: document.facts.limit } : {}), ...(document.facts?.partialNl ? { partialNl: document.facts.partialNl } : {}), ...(document.facts?.pdf?.tagged && !document.facts.pdf.tagTextRead ? { tagTextNotRead: true as const } : {}), ...exemptionOf(document.item, needed) })),
  };
}

/** How many addresses an inventory found and did not visit because its limit on pages was reached, as `pageLimitReason` of the inventory records it. */
export const omittedByPageLimit = (skipped: readonly { reason: string }[]): number => skipped.filter((entry) => /^page limit of \d+ reached$/.test(entry.reason)).length;

/**
 * Said with "no documents found" when the inventory stopped at its limit on pages: the documents of a
 * site often sit on the pages left out, such as an archive, and then "none found" is no finding (#479).
 */
const NO_DOCUMENTS_UNDER_LIMIT_NL = (omitted: number): string =>
  `De inventaris stopte bij de grens op het aantal pagina's en heeft ${plural(omitted, "gevonden pagina", "gevonden pagina's")} niet bezocht. Daar kunnen documenten staan. De criteria die ook voor documenten gelden, zijn dus alleen op webpagina's beoordeeld: een uitkomst "voldoet" zegt niets over documenten op de site.`;

/**
 * What holds for documents in this evaluation, as sentences for the scope and the limitations.
 * `omittedByLimit` is the number of pages the inventory found and did not visit because of its limit.
 */
export function documentScopeNl(documents: EvaluationDocuments | null, origins: string | readonly string[], elsewhere: number, omittedByLimit = 0): { includedNl: string[]; excludedNl: string[]; limitationsNl: string[] } {
  const origin = originsNl(typeof origins === "string" ? [origins] : origins);
  const readKinds = listNl(READ_KINDS.map((kind) => (kind === "text" ? "platte tekst" : kind === "image" ? "afbeeldingen (png, jpg)" : kind)));
  const otherOrigins = elsewhere > 0 ? `Documenten buiten de site waarnaar de site linkt (${elsewhere} geteld)` : "Documenten buiten de site waarnaar de site linkt";
  if (!documents) {
    return {
      includedNl: [],
      excludedNl: [otherOrigins],
      limitationsNl: [`Documenten: op de site zijn geen documenten gevonden (pdf, kantoorbestanden, platte tekst of epub). Gezocht is naar links op de pagina's en in de sitemap. Een document dat alleen via een script of na het versturen van een formulier te bereiken is, is niet gevonden.${omittedByLimit > 0 ? ` ${NO_DOCUMENTS_UNDER_LIMIT_NL(omittedByLimit)}` : ""}${elsewhere > 0 ? ` ${plural(elsewhere, "document staat", "documenten staan")} op een ander domein en ${elsewhere === 1 ? "is" : "zijn"} niet onderzocht.` : ""}`],
    };
  }
  const read = documents.items.filter((item) => item.status === "read");
  const notRead = documents.items.filter((item) => item.status === "notRead");
  // A document that ran into a limit of loep is told apart: the site did nothing wrong there.
  const limited = documents.items.filter((item) => item.limit !== undefined);
  const failed = documents.items.filter((item) => (item.status === "failed" || item.status === "notMeasured") && item.limit === undefined);
  const partial = documents.items.filter((item) => item.partialNl !== undefined);
  const tagText = documents.items.filter((item) => item.tagTextNotRead);
  const exempt = documents.items.filter((item) => item.exempt);
  const needed = documents.items.filter((item) => item.needed);
  const limitations = [
    `Documenten: op de site staan ${plural(documents.onSite, "document", "documenten")} (${kindsNl(documents.byKind)}). De toolbox leest de soorten ${readKinds} in. ${plural(read.length, "document is", "documenten zijn")} ingelezen en beoordeeld${read.length > 0 ? ` (${read.map((item) => item.label).join(", ")})` : ""}. Gelezen is wat in het bestand staat: tags, titel, taal, koppen, tekstalternatieven, tabellen, lijsten, links en formuliervelden, en bij een pdf de uitkomst van veraPDF (PDF/UA-1). Er is geen kantoorpakket en geen schermlezer gebruikt, en van een kantoorbestand is er geen beeld.`,
    `Documenten zijn beoordeeld op de criteria ${listNl(documents.criteria)}. Op de andere criteria zijn ze niet beoordeeld, bijvoorbeeld het vergroten van tekst en de weergave op een smal scherm.`,
    ...(["2.1.1", "2.4.3", "3.3.1", "3.3.2"].some((criterion) => documents.criteria.includes(criterion)) ? [`Formulieren zijn alleen in pdf's beoordeeld, niet in kantoorbestanden. De toolbox leest de velden, hun scripts en de Tab-volgorde uit het bestand. Er is niets ingevuld en niets verstuurd, dus een melding die het leesprogramma of de server geeft, is niet gezien.`] : []),
    ...(COLOUR_CRITERIA.some((criterion) => documents.criteria.includes(criterion)) && documents.items.some((item) => item.status === "read" && item.kind !== "pdf" && item.kind !== "image" && item.kind !== "text") ? [`Contrast en het gebruik van kleur (${listNl(COLOUR_CRITERIA.filter((criterion) => documents.criteria.includes(criterion)))}) zijn alleen in pdf's en afbeeldingen beoordeeld. Van een kantoorbestand is er geen beeld, dus daar zegt een uitkomst "voldoet" op deze criteria niets over.`] : []),
    ...(partial.length > 0 ? [`${partial.map((item) => `Document ${item.label} is voor een deel ingelezen. ${item.partialNl!.join(" ")}`).join(" ")} Een uitkomst "voldoet" geldt niet voor wat niet is gelezen.`] : []),
    ...(tagText.length > 0 ? [`Van ${plural(tagText.length, "pdf-document", "pdf-documenten")} kon de toolbox de tekst bij de tags niet lezen (${tagText.map((item) => item.label).join(", ")}). Van de tags is dan alleen bekend welke er zijn, niet welke tekst erbij hoort. De koppen, links en tabellen in ${tagText.length === 1 ? "dit document zijn" : "deze documenten zijn"} daardoor minder zeker beoordeeld. Dat geldt voor de criteria 1.3.1, 1.3.2, 2.4.2, 2.4.4, 2.4.6 en 3.1.2. Een document zonder bevinding is hier dus geen goedkeuring.`] : []),
    ...(notRead.length > 0 ? [`${plural(notRead.length, "document is", "documenten zijn")} van een soort die niet wordt ingelezen (${kindsNl(countByKind(notRead))}: ${notRead.map((item) => item.label).join(", ")}) en ${notRead.length === 1 ? "is" : "zijn"} niet onderzocht. Dat is een open punt, geen goedkeuring.`] : []),
    ...(limited.length > 0 ? [`${limited.map((item) => `Document ${item.label} is ${notReadByLimitNl(item)}.`).join(" ")} ${limited.length === 1 ? "Dit document is" : "Deze documenten zijn"} niet onderzocht. Een uitkomst "voldoet" geldt er niet voor.`] : []),
    ...(failed.length > 0 ? [`${plural(failed.length, "document was", "documenten waren")} niet op te halen of niet te openen en ${failed.length === 1 ? "is" : "zijn"} niet onderzocht: ${failed.map((item) => `${item.label} (${item.reasonNl ?? "reden onbekend"})`).join("; ")}.`] : []),
    ...(documents.notChosen > 0 ? [`${plural(documents.notChosen, "document is", "documenten zijn")} niet voor de steekproef gekozen (${kindsNl(documents.notChosenByKind)}) en ${documents.notChosen === 1 ? "is" : "zijn"} niet onderzocht.`] : []),
    ...(documents.elsewhere > 0 ? [`${plural(documents.elsewhere, "document staat", "documenten staan")} op een ander domein en ${documents.elsewhere === 1 ? "is" : "zijn"} niet onderzocht.`] : []),
    ...(exempt.length > 0 ? [`Van ${plural(exempt.length, "document", "documenten")} in de steekproef is de datum volgens de server van voor ${EXEMPTION_DATE_NL} (${exempt.map((item) => item.label).join(", ")}). De wet zondert kantoorbestanden van voor die datum uit, tenzij ze nodig zijn voor een lopend proces. ${exempt.length === 1 ? "Het document is" : "De documenten zijn"} wel onderzocht, maar een bevinding die alleen daarop staat, telt niet mee voor de uitkomst; ze staat apart bij het criterium. Is een document toch nodig voor een lopend proces, dan legt de eigenaar dat vast met audit answer --document, en telt het mee.`] : []),
    ...(needed.length > 0 ? [`${needed.map((item) => `Document ${item.label} is volgens de server van voor ${EXEMPTION_DATE_NL}, maar telt mee: een persoon (functie: ${item.needed!.role}) legde vast dat het nodig is voor een lopend proces. ${item.needed!.didNl.replace(/\.?$/, ".")}`).join(" ")}`] : []),
    "Gezocht is naar documenten via links op de pagina's en in de sitemap. Een document dat alleen via een script of na het versturen van een formulier te bereiken is, is niet gevonden.",
  ];
  return {
    includedNl: [`Documenten op ${origin} (pdf, kantoorbestanden en platte tekst): ${documents.items.length} van ${documents.onSite} in de steekproef, ${read.length} ingelezen`],
    excludedNl: [otherOrigins, ...(notRead.length > 0 ? [`Documenten van een soort die niet wordt ingelezen (${kindsNl(countByKind(notRead))})`] : [])],
    limitationsNl: limitations,
  };
}
