import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { BeyondLimit, type DocumentFacts, type DocumentHeading, type DocumentImage, type DocumentLink, type DocumentTable, MissingProgram, type PdfFacts, type UntaggedPage } from "../../lib/documents.ts";
import { pdfinfoField as field, pdfUa } from "../../lib/typst.ts";
import { notSpoken } from "../methods/listen.ts";
import { ocr } from "../methods/ocr.ts";
import { type BoundedResult, type Bounds, stoppedNl } from "./bounds.ts";
import { readableTagCopy } from "./marked-content.ts";
import { compareHeadings, drawnLines } from "./visual-headings.ts";
import { measureColours } from "./colours.ts";
import { measureUnreadable } from "./unreadable-text.ts";
import { contentKey, type ContentTag, type ContentTags, measureContent } from "./page-content.ts";
import { type Dict, isDict, type Json, type PdfObjects, QpdfJson } from "./qpdf-json.ts";
import { isNotMeasured, measuredOr } from "../../lib/not-measured.ts";

/**
 * What can be read from a PDF without opening it in a viewer. The structure comes from
 * qpdf (every object as JSON), the text of each tag from poppler (`pdfinfo -struct-text`),
 * the text of each page in the order of the content from `pdftotext -raw`, and PDF/UA-1
 * from veraPDF. A program that is missing leaves its part unmeasured, and says so. Every program
 * runs within the bounds of `bounds.ts`: a part that is too large to read is left out, and said.
 */

const TOOL_MS = 180_000;
const VERAPDF_MS = 180_000;
/** Poppler draws the page again for every tag on it: a budget of a thousand pages takes minutes. Never more than half of the time that is left, so that the text and the pictures of the pages come too. */
const TAG_TEXT_MS = 600_000;
/** Without a limit of its own Java takes a quarter of the memory of the machine, needed or not. */
const VERAPDF_ENV = { JAVA_TOOL_OPTIONS: "-Xmx2g" };
/** Tags that are taken into memory. A thousand pages with a table on each have about 300,000. */
export const MAX_TAGS = 600_000;
/** Pages without text that are rendered and given to text recognition. */
/**
 * The first line of what a program printed, for a message that reaches the report. Such a line
 * often starts with the full path of the file, and that names the machine and the person that
 * ran the evaluation: only the name of the file is kept.
 */
export function toolMessage(output: string): string {
  const line = output.trim().split("\n")[0] ?? "";
  return line.replace(/(?:\/[^\s/:]+)+\/([^\s/:]+)/g, "$1").slice(0, 160);
}

export const MAX_SCAN_PAGES = 8;
/** How many words of a page that are in no text layer are named. */
const MAX_WORDS_NAMED = 12;
/** A page with fewer characters than this has no text layer to speak of. */
const NO_TEXT_BELOW = 20;
/** On a page with some text of its own, such as a page number, the picture has to fill at least this share of the page to be a scan of it: a logo above a title is not. */
const SCAN_COVERS = 0.5;

/** The share of the page that the pictures on it fill together, from `pdfimages -list`, which also sees a picture inside a form; 0 without pictures, null when it could not be read. */
async function pictureShare(pdf: string, page: number, bounds: Bounds): Promise<number | null> {
  const [listed, info] = await Promise.all([
    bounds.run("pdfimages", ["-list", "-f", String(page), "-l", String(page), pdf], TOOL_MS),
    bounds.run("pdfinfo", ["-f", String(page), "-l", String(page), pdf], TOOL_MS),
  ]);
  const size = /size:\s+([\d.]+) x ([\d.]+) pts/.exec(info.output);
  if (!listed.ok || !size) return null;
  let filled = 0;
  for (const line of listed.output.split("\n")) {
    // page, num, type, width, height, color, comp, bpc, enc, interp, object, ID, x-ppi, y-ppi; an inline picture has "[inline]" for object and ID.
    const cells = line.trim().replace("[inline]", "inline 0").split(/\s+/);
    if (cells[2] !== "image" && cells[2] !== "stencil") continue;
    const [width, height, acrossPpi, downPpi] = [cells[3], cells[4], cells[12], cells[13]].map(Number) as [number, number, number, number];
    filled += ((width / acrossPpi) * (height / downPpi) * 72 * 72) / (Number(size[1]) * Number(size[2])) || 0;
  }
  return Math.min(1, filled);
}

/** Without a picture on the page, this many recognised words have to be missing from its text layer: recognition misreads a word of an ordinary title now and then. */
const DRAWN_WORDS = 4;

/**
 * Whether a page is a picture of text only: most of what recognition reads on it is not in the
 * text layer. A title page or a divider with few words in its text layer is no scan, neither with
 * a logo on it, and neither is an empty page (#982). Text drawn as lines or as a pattern is one
 * without any picture in the file. Null when a picture fills the page and recognition read at
 * most one word, as in a scan that lies on its side: then nobody knows.
 */
export function isScan(page: { textLayer: string; recognised: { hasText: boolean; text: string }; pictureShare: number }): boolean | null {
  if (page.recognised.hasText && page.textLayer.trim() === "") return true;
  const covered = page.pictureShare >= SCAN_COVERS;
  const read = notSpoken(page.recognised.text, []).length;
  const missing = notSpoken(page.recognised.text, [{ from: 0, to: 0, text: page.textLayer }]).length;
  // One word is no reading either: a stray stroke is read as a digit.
  if (covered && page.recognised.text.trim() !== "" && (read === 0 || (read === 1 && missing === 1))) return null;
  if (!page.recognised.hasText) return false;
  return missing * 2 > read && (covered || (page.pictureShare === 0 && missing >= DRAWN_WORDS));
}
/** The first pages that are rendered as a picture for whoever judges the document. */
export const PREVIEW_PAGES = 3;
const PREVIEW_DPI = 80;
const MAX_ITEMS = 400;
/** How much of the text without a tag on one page is kept: enough to see what it is. */
const MAX_UNTAGGED_TEXT = 300;

const sumOf = (pages: readonly UntaggedPage[]): { textPieces: number; pictures: number; shapes: number } => pages.reduce((sum, page) => ({ textPieces: sum.textPieces + page.textPieces, pictures: sum.pictures + page.pictures, shapes: sum.shapes + page.shapes }), { textPieces: 0, pictures: 0, shapes: 0 });

/** The tags that stand for a picture: what is in one is counted by its tag. */
const PICTURE_TAGS = new Set(["Figure", "Formula"]);

const isRef = (value: Json | undefined): value is string => typeof value === "string" && /^\d+ \d+ R$/.test(value);
/** A PDF string in qpdf's JSON: "u:" and text, or "b:" and bytes in hex. */
const text = (value: Json | undefined): string | null => {
  if (typeof value !== "string") return null;
  if (value.startsWith("u:")) return value.slice(2);
  if (value.startsWith("b:")) return Buffer.from(value.slice(2), "hex").toString("latin1");
  return null;
};
const name = (value: Json | undefined): string | null => (typeof value === "string" && value.startsWith("/") ? value.slice(1) : null);

/** One tag of the document with what assistive technology gets of it. */
export interface TagNode {
  /** The standard type, after the role map of the file. */
  type: string;
  page: number | null;
  alt: string | null;
  actualText: string | null;
  lang: string | null;
  scope: string | null;
  /** Whether a cell names its header cells (Headers). */
  namesHeaders?: true;
  /** Where a link leads, from the annotation it holds. */
  href: string | null;
  /** Text and child tags in reading order. */
  children: (string | TagNode)[];
}

export const tagText = (node: TagNode | string): string => (typeof node === "string" ? node : node.children.map(tagText).join(""));
const clean = (value: string): string => value.replace(/\s+/g, " ").trim();

function* walk(node: TagNode): Generator<TagNode> {
  yield node;
  for (const child of node.children) if (typeof child !== "string") yield* walk(child);
}

/** The links of the tags. A Link without text of its own inside a Link with the same href is part of the outer link: it is counted in `nested` and not listed. `read` holds the tags whose text was read, when that is not all of them: a link outside it would seem to have no text. */
export function linksOf(roots: TagNode[], read: ReadonlySet<TagNode> | null = null): { links: DocumentLink[]; nested: number } {
  const links: DocumentLink[] = [];
  let nested = 0;
  const visit = (node: TagNode, outer: Set<string>): void => {
    let inner = outer;
    if (node.type === "Link" && (read === null || read.has(node))) {
      const linkText = clean(tagText(node)) || clean(node.alt ?? "");
      if (node.href !== null && outer.has(node.href) && !linkText) nested++;
      else links.push({ page: node.page, text: linkText, href: node.href });
      if (node.href !== null) inner = new Set([...outer, node.href]);
    }
    for (const child of node.children) if (typeof child !== "string") visit(child, inner);
  };
  for (const root of roots) visit(root, new Set());
  return { links, nested };
}

/**
 * The tree of `pdfinfo -struct-text`: a line per tag, indented two spaces per level, with
 * its text in quotes below it. Only the shape and the text are taken from it.
 */
export function parseStructText(output: string): { type: string; children: (string | { type: string; children: unknown[] })[] }[] {
  type Node = { type: string; children: (string | Node)[] };
  const roots: Node[] = [];
  const stack: { indent: number; node: Node }[] = [];
  for (const line of output.split("\n")) {
    if (!line.trim() || /^Syntax (Error|Warning)/.test(line)) continue;
    const indent = line.length - line.trimStart().length;
    const body = line.trim();
    const quoted = /^"(.*)"$/s.exec(body);
    while (stack.length > 0 && stack.at(-1)!.indent >= indent) stack.pop();
    if (quoted) {
      stack.at(-1)?.node.children.push(quoted[1]!);
      continue;
    }
    // An attribute ("/Scope /Column") or the object of an annotation: not a tag.
    if (body.startsWith("/") || /^Object \d+ \d+$/.test(body)) continue;
    // Only the name is read. After it poppler prints a title, <id>, (block) or ["alt"], without escaping
    // quotes in the texts; the line comes from an untrusted PDF, so no pattern that could backtrack over it.
    const tag = /^([A-Za-z][\w-]*)(?::?$| ["<(\[])/.exec(body);
    if (!tag) continue;
    const node: Node = { type: tag[1]!, children: [] };
    if (stack.length > 0) stack.at(-1)!.node.children.push(node);
    else roots.push(node);
    stack.push({ indent, node });
  }
  return roots;
}

interface Structure {
  roots: TagNode[];
  /** Whether the text of the tags could be laid next to the structure. */
  textRead: boolean;
  /** The tags whose text was read whole, when the text or the tree was cut off; null when nothing was. */
  read: ReadonlySet<TagNode> | null;
  /** Whether there are more tags than were read. */
  treeCut: boolean;
  /** Which marked content and which objects the tags hold, by the keys of `contentKey`. */
  content: ContentTags;
}

/**
 * Build the tag tree from the objects of the file, and hang the text of poppler in it when both trees have the
 * same shape. `structTextCut` says that poppler was stopped before the end: then the text up to there is used.
 */
export function buildStructure(objects: PdfObjects, catalog: Dict, pageOf: Map<string, number>, structText: string | null, structTextCut = false, maxTags = MAX_TAGS): Structure {
  const get = (value: Json | undefined): Json | undefined => {
    if (!isRef(value)) return value;
    const entry = objects.get(value);
    return entry ? ((entry.value as Json | undefined) ?? (isDict(entry.stream) ? entry.stream.dict : undefined)) : undefined;
  };
  const root = get(catalog["/StructTreeRoot"]);
  if (!isDict(root)) return { roots: [], textRead: false, read: null, treeCut: false, content: new Map() };
  const roleMap = get(root["/RoleMap"]);
  const standard = (type: string): string => {
    let current = type;
    for (let hop = 0; hop < 8 && isDict(roleMap) && name(roleMap[`/${current}`]); hop++) current = name(roleMap[`/${current}`])!;
    return current;
  };
  const seen = new Set<string>();
  const attribute = (element: Dict, key: string): string | null => {
    const attributes = get(element["/A"]);
    for (const entry of Array.isArray(attributes) ? attributes : [attributes]) {
      const dict = get(entry);
      if (isDict(dict) && name(dict[key])) return name(dict[key]);
    }
    return null;
  };
  const has = (element: Dict, key: string): boolean => {
    const attributes = get(element["/A"]);
    return (Array.isArray(attributes) ? attributes : [attributes]).some((entry) => {
      const dict = get(entry);
      const value = isDict(dict) ? get(dict[key]) : undefined;
      return Array.isArray(value) && value.length > 0;
    });
  };
  let count = 0;
  let treeCut = false;
  const content: ContentTags = new Map();
  const build = (reference: Json | undefined, inheritedPage: number | null, depth: number, above: ContentTag | null = null): TagNode | null => {
    if (count >= maxTags) {
      treeCut = true;
      return null;
    }
    if (isRef(reference)) {
      if (seen.has(reference)) return null;
      seen.add(reference);
    }
    const element = get(reference);
    if (!isDict(element) || !name(element["/S"]) || depth > 200) return null;
    count++;
    const page = (isRef(element["/Pg"]) ? pageOf.get(element["/Pg"]) : undefined) ?? inheritedPage;
    const node: TagNode = { type: standard(name(element["/S"])!), page, alt: text(element["/Alt"]), actualText: text(element["/ActualText"]), lang: text(element["/Lang"]), scope: attribute(element, "/Scope"), ...(has(element, "/Headers") ? { namesHeaders: true as const } : {}), href: null, children: [] };
    const ownAlt = node.alt?.trim() || node.actualText?.trim() || null;
    const tag: ContentTag = { type: node.type, described: Boolean(above?.described) || PICTURE_TAGS.has(node.type) || ownAlt !== null, alt: ownAlt ?? above?.alt ?? null };
    const kids = get(element["/K"]);
    for (const kid of Array.isArray(kids) ? kids : kids === undefined ? [] : [kids]) {
      if (treeCut) break;
      const value = get(kid);
      if (typeof value === "number") content.set(contentKey(page, value), tag);
      if (!isDict(value)) continue;
      if (name(value["/Type"]) === "OBJR") {
        if (isRef(value["/Obj"])) content.set(value["/Obj"], tag);
        const action = get((get(value["/Obj"]) as Dict | undefined)?.["/A"]);
        if (isDict(action) && text(action["/URI"])) node.href = text(action["/URI"]);
        continue;
      }
      if (name(value["/Type"]) === "MCR") {
        const on = isRef(value["/Stm"]) ? value["/Stm"] : ((isRef(value["/Pg"]) ? pageOf.get(value["/Pg"]) : undefined) ?? page);
        if (typeof value["/MCID"] === "number") content.set(contentKey(on, value["/MCID"]), tag);
        continue;
      }
      const child = build(kid, page, depth + 1, tag);
      if (child) node.children.push(child);
    }
    return node;
  };
  const top = get(root["/K"]);
  const roots = (Array.isArray(top) ? top : top === undefined ? [] : [top]).map((kid) => build(kid, null, 0)).filter((node): node is TagNode => node !== null);
  // A tag that groups others (a table, a list) names no page itself: it is on the page where its first part is.
  const settle = (node: TagNode): number | null => {
    let firstPage: number | null = null;
    for (const kid of node.children) {
      if (typeof kid === "string") continue;
      const page = settle(kid);
      firstPage ??= page;
    }
    node.page ??= firstPage;
    return node.page;
  };
  roots.forEach(settle);

  // The text: both trees list the same tags (same types) in the same order, or the text is left out.
  const ours = roots.flatMap((node) => [...walk(node)]);
  type Parsed = { type: string; children: (string | Parsed)[] };
  const theirs: Parsed[] = [];
  const flatten = (node: Parsed): void => {
    theirs.push(node);
    for (const child of node.children) if (typeof child !== "string") flatten(child);
  };
  // A line that was cut off in the middle is no line.
  if (structText !== null) for (const node of parseStructText(structTextCut ? structText.slice(0, structText.lastIndexOf("\n") + 1) : structText) as Parsed[]) flatten(node);
  // Of a cut text the last tag may miss a part of its own: it does not count as read.
  const both = Math.min(ours.length, structTextCut ? theirs.length - 1 : theirs.length);
  const sameLength = ours.length === theirs.length;
  if (both <= 0 || (!sameLength && !(structTextCut && theirs.length < ours.length) && !(treeCut && theirs.length > ours.length))) return { roots, textRead: false, read: null, treeCut, content };
  for (let index = 0; index < both; index++) if (theirs[index]!.type !== ours[index]!.type) return { roots, textRead: false, read: null, treeCut, content };
  const byParsed = new Map<Parsed, TagNode>();
  for (let index = 0; index < both; index++) byParsed.set(theirs[index]!, ours[index]!);
  for (const [parsed, node] of byParsed) {
    const own = node.children;
    const laid = parsed.children.map((child) => (typeof child === "string" ? child : byParsed.get(child))).filter((child) => child !== undefined);
    const tags = laid.filter((child) => typeof child !== "string").length;
    node.children = [...laid, ...own.slice(tags)];
  }
  if (!treeCut && both === ours.length) return { roots, textRead: true, read: null, treeCut, content };
  // Read whole is a tag with everything under it before the cut. In a tree that was cut, the last branch may go on.
  const read = new Set<TagNode>();
  let at = 0;
  const visit = (node: TagNode, last: boolean): void => {
    at++;
    const kids = node.children.filter((child): child is TagNode => typeof child !== "string");
    kids.forEach((child, index) => visit(child, last && index === kids.length - 1));
    if (at <= both && !(treeCut && last)) read.add(node);
  };
  roots.forEach((node, index) => visit(node, index === roots.length - 1));
  return { roots, textRead: true, read, treeCut, content };
}

/** The tag tree as indented text, one line per tag, for an agent to read a part of. */
export function tagTreeText(roots: TagNode[]): string {
  const lines: string[] = [];
  const print = (node: TagNode, depth: number): void => {
    const own = clean(node.children.filter((child): child is string => typeof child === "string").join(" "));
    const facts = [node.page !== null ? `p${node.page}` : null, node.alt !== null ? `alt="${clean(node.alt)}"` : null, node.actualText !== null ? `actualtext="${clean(node.actualText)}"` : null, node.lang ? `lang=${node.lang}` : null, node.scope ? `scope=${node.scope}` : null, node.href ? `href=${node.href}` : null].filter(Boolean);
    lines.push(`${"  ".repeat(depth)}${node.type}${facts.length > 0 ? ` [${facts.join(" ")}]` : ""}${own ? ` "${own.slice(0, 300)}"` : ""}`);
    for (const child of node.children) if (typeof child !== "string") print(child, depth + 1);
  };
  for (const root of roots) print(root, 0);
  return `${lines.join("\n")}\n`;
}

const words = (value: string): string[] => value.toLowerCase().split(/\s+/).filter(Boolean);

/**
 * How the order of the tags compares with the order of the content of one page. An
 * approximation on words: it tells apart "the same", "the same words in another order" and "other words".
 */
export function compareOrder(byTags: string, byContent: string): string | null {
  const tags = words(byTags);
  const content = words(byContent);
  if (tags.length === 0 || content.length === 0) return null;
  const squeeze = (list: string[]): string => list.join("");
  if (squeeze(tags) === squeeze(content)) return "gelijk";
  let at = 0;
  for (const word of content) if (at < tags.length && word === tags[at]) at++;
  // Poppler puts the lines of a tag together without a space, so a word at the end of a line runs into the next.
  const run = squeeze(tags);
  let letters = 0;
  for (const word of content) if (run.startsWith(word, letters)) letters += word.length;
  if (at === tags.length || letters === run.length) return "gelijk; de inhoud heeft tekst die niet in de tags zit";
  if ([...tags].sort().join(" ") === [...content].sort().join(" ")) return "andere volgorde";
  return "verschilt";
}

export interface PdfMeasurement {
  facts: Pick<DocumentFacts, "title" | "language" | "pages" | "headings" | "images" | "tables" | "links" | "fields" | "notMeasuredNl" | "partialNl"> & { pdf: PdfFacts };
  /** Text per page in the order of the content, then the text in the order of the tags. */
  text: string;
  tagTree: string | null;
}

/** Render one page of a PDF as a PNG; null when poppler is missing, the page does not render or drawing it takes too much. */
export async function renderPage(pdf: string, page: number, to: string, bounds: Bounds, dpi = PREVIEW_DPI): Promise<string | null> {
  const prefix = to.replace(/\.png$/, "");
  const rendered = await bounds.run("pdftoppm", ["-png", "-r", String(dpi), "-f", String(page), "-l", String(page), "-singlefile", pdf, prefix], TOOL_MS);
  if (rendered.ok) return `${prefix}.png`;
  await rm(`${prefix}.png`, { force: true });
  return null;
}

const sentence = (text: string): string => `${text[0]!.toUpperCase()}${text.slice(1)}.`;

/** Measure one PDF. Throws only when the file cannot be opened at all; the message is Dutch and goes into the facts. */
export async function measurePdf(pdf: string, bounds: Bounds): Promise<PdfMeasurement> {
  const jsonPath = join(bounds.scratch, "objects.json");
  const info = await bounds.run("pdfinfo", [pdf], TOOL_MS);
  if (info.found && !info.ok && /Incorrect password/i.test(info.output)) throw new Error("het bestand vraagt een wachtwoord om te openen");
  const dumped = await bounds.run("qpdf", ["--json", "--json-stream-data=none", pdf, jsonPath], TOOL_MS);
  if (!dumped.found && !info.found) throw new MissingProgram("qpdf en poppler zijn niet geïnstalleerd");
  // qpdf exits with 3 on a warning and still writes its answer.
  const objects = dumped.stopped === null && existsSync(jsonPath) ? await QpdfJson.open(jsonPath) : null;
  try {
    return await measureObjects(pdf, bounds, info, dumped, objects);
  } finally {
    objects?.close();
    await rm(jsonPath, { force: true });
  }
}

async function measureObjects(pdf: string, bounds: Bounds, info: BoundedResult, dumped: BoundedResult, objects: QpdfJson | null): Promise<PdfMeasurement> {
  const notMeasured: string[] = [];
  /** The parts of the document itself that were not read: said wherever the document counts as read. */
  const partial: string[] = [];
  const leftOut = (text: string): void => {
    partial.push(text);
    notMeasured.push(text);
  };
  const STRUCTURE_NL = "de taal, tags, koppen, tekstalternatieven, tabellen, links, formuliervelden, bladwijzers en versleuteling zijn niet gelezen";
  if (!dumped.found) {
    if (!info.ok) throw info.stopped ? new BeyondLimit(`pdfinfo is gestopt, omdat ${stoppedNl(info.stopped)}`) : new Error(`het bestand is niet als pdf te lezen: ${toolMessage(info.output)}`);
    leftOut(sentence(`qpdf is niet geïnstalleerd: ${STRUCTURE_NL}`));
  } else if (!objects) {
    if (/password/i.test(dumped.output)) throw new Error("het bestand vraagt een wachtwoord om te openen");
    if (!info.ok) {
      const stopped = dumped.stopped ?? info.stopped;
      throw stopped ? new BeyondLimit(`het inlezen is gestopt, omdat ${stoppedNl(stopped)}`) : new Error(`het bestand is niet als pdf te lezen: ${toolMessage(dumped.output)}`);
    }
    leftOut(sentence(dumped.stopped ? `qpdf is gestopt, omdat ${stoppedNl(dumped.stopped)}: ${STRUCTURE_NL}` : `qpdf kon het bestand niet lezen (${toolMessage(dumped.output)}): ${STRUCTURE_NL}`));
  }

  const lookup: PdfObjects = objects ?? { get: () => undefined };
  const deref = (value: Json | undefined): Json | undefined => (isRef(value) ? (lookup.get(value)?.value as Json | undefined) : value);
  const said = lookup.get("trailer")?.value;
  const trailer = isDict(said) ? said : {};
  const catalog = (deref(trailer["/Root"]) as Dict | undefined) ?? {};
  const pages = objects?.pages ?? [];
  const pageOf = new Map<string, number>(pages.map((page) => [page.object, page.number]));
  const pageCount = pages.length || Number(field(info.output, "Pages")) || null;

  // The text of the tags is read from a copy in which poppler does not lose it at nested marked content (#325).
  const hasTags = catalog["/StructTreeRoot"] !== undefined;
  const copied = info.found && hasTags ? await readableTagCopy(pdf, pages, bounds, TOOL_MS) : null;
  if (isNotMeasured(copied)) leftOut(sentence(copied.reasonNl));
  const readable = measuredOr(copied, null);
  const structText = info.found && hasTags ? await bounds.run("pdfinfo", ["-struct-text", readable?.path ?? pdf], Math.min(TAG_TEXT_MS, bounds.remainingMs() / 2)) : null;
  if (readable) await rm(readable.path, { force: true });
  const structTextCut = structText !== null && (structText.stopped !== null || structText.cut);
  const structure = buildStructure(lookup, catalog, pageOf, structText && (structText.ok || structTextCut) ? structText.stdout : null, structTextCut);
  const all = structure.roots.flatMap((node) => [...walk(node)]);
  /** The tags whose text was read: all of them, or those before the cut. */
  const read = structure.read ? all.filter((node) => structure.read!.has(node)) : all;
  const markInfo = deref(catalog["/MarkInfo"]);
  const tagged = objects ? isDict(markInfo) && markInfo["/Marked"] === true && all.length > 0 : field(info.output, "Tagged") === "yes";
  const lastRead = read.reduce<number>((last, node) => Math.max(last, node.page ?? 0), 0);
  if (structure.treeCut) leftOut(`Het document heeft meer dan ${MAX_TAGS.toLocaleString("nl-NL")} tags. Gelezen zijn de eerste, tot in pagina ${lastRead || "onbekend"} van ${pageCount ?? "onbekend"}; de koppen, afbeeldingen, tabellen, links en lijsten daarna niet.`);
  else if (structure.read) leftOut(`De tekst bij de tags is gelezen tot in pagina ${lastRead || "onbekend"} van ${pageCount ?? "onbekend"}, omdat ${structText?.stopped ? stoppedNl(structText.stopped) : "er meer tekst is dan loep inleest"}. Van de koppen en links daarna is alleen het aantal bekend, en van de tabellen niet de tekst.`);
  if (!info.found) notMeasured.push(`pdfinfo (poppler) is niet geïnstalleerd: de titel uit de metadata${tagged ? " en de tekst per tag zijn" : " is"} niet gelezen.`);
  else if (tagged && objects && !structure.textRead) notMeasured.push(structText && !structText.ok ? `De tekst per tag is niet gelezen: ${structText.stopped ? `pdfinfo is gestopt, omdat ${stoppedNl(structText.stopped)}` : `pdfinfo gaf een fout (${toolMessage(structText.output)})`}. Koppen, links en tabellen staan er zonder hun tekst.` : "De tekst per tag is niet gelezen: de tagboom van poppler en die van qpdf hebben een andere vorm. Koppen, links en tabellen staan er zonder hun tekst.");

  const tags: Record<string, number> = {};
  for (const node of all) tags[node.type] = (tags[node.type] ?? 0) + 1;
  const infoDict = (deref(trailer["/Info"]) as Dict | undefined) ?? {};
  // A title of only spaces is no title, in pdfinfo and in the Info dictionary alike (#980).
  const title = field(info.output, "Title") || text(infoDict["/Title"])?.trim() || null;
  const language = text(catalog["/Lang"]);
  const viewer = deref(catalog["/ViewerPreferences"]);

  const headings: DocumentHeading[] = read.filter((node) => /^H[1-6]?$/.test(node.type)).map((node) => ({ level: node.type === "H" ? 0 : Number(node.type[1]), text: clean(tagText(node)), page: node.page }));
  const images: DocumentImage[] = all.filter((node) => node.type === "Figure" || node.type === "Formula").map((node) => ({ page: node.page, alt: node.alt ?? node.actualText, context: `${node.type}${clean(tagText(node)) ? `: ${clean(tagText(node)).slice(0, 80)}` : ""}` }));
  // What the pages paint, tagged or not. Of a tree that was cut nobody knows whether a tag further on holds it.
  const painted = objects && !structure.treeCut ? await measureContent(pdf, pages, lookup, tagged ? structure.content : null, bounds, TOOL_MS) : null;
  if (isNotMeasured(painted)) leftOut(sentence(painted.reasonNl));
  const content = measuredOr(painted, null);
  const UNTAGGED_FILE_NL = "afbeelding in de inhoud; het bestand heeft geen tags";
  const outside: DocumentImage[] = (content?.pictures ?? [])
    .filter((picture) => !tagged || picture.marking !== "described")
    .map((picture) => {
      const decorative = tagged && picture.marking === "decoration";
      const what = !tagged ? UNTAGGED_FILE_NL : decorative ? "afbeelding die als versiering is gemerkt" : picture.marking === "tagged" ? `afbeelding in een tag ${picture.tag}, zonder eigen tag en zonder alternatief` : "afbeelding zonder tag: hulpsoftware slaat haar over";
      return { page: picture.pages[0]!, alt: null, ...(picture.pages.length > 1 ? { alsoOn: picture.pages.slice(1) } : {}), ...(decorative ? { decorative } : {}), ...(picture.alternativeElsewhere ? { alternativeElsewhere: picture.alternativeElsewhere } : {}), context: `${what} (${picture.width} bij ${picture.height} punten)` };
    });
  // What nobody gets to hear of first: the list stops at a limit.
  images.unshift(...outside.filter((image) => !image.decorative));
  images.push(...outside.filter((image) => image.decorative));
  const imageObjects = content ? content.pictures.length : pages.reduce((sum, page) => sum + page.images, 0);
  if (!tagged && !content) for (const page of pages) for (let image = 0; image < page.images; image++) images.push({ page: page.number, alt: null, context: UNTAGGED_FILE_NL });
  const tables: DocumentTable[] = all.filter((node) => node.type === "Table").map((node) => {
    const inside = [...walk(node)];
    const rows = inside.filter((entry) => entry.type === "TR");
    const headers = inside.filter((entry) => entry.type === "TH");
    const cellsOf = (row: TagNode): TagNode[] => row.children.filter((cell): cell is TagNode => typeof cell !== "string");
    const headerRows = rows.filter((row) => cellsOf(row).length > 0 && cellsOf(row).every((cell) => cell.type === "TH")).length;
    const headersWithoutScope = headers.filter((cell) => !cell.scope).length;
    const headings = headers.length > 0 ? { headerRows, rowsThatMixHeaders: rows.filter((row) => cellsOf(row).some((cell) => cell.type === "TH")).length - headerRows, headersWithoutScope, cellsNamingHeaders: inside.filter((entry) => entry.namesHeaders).length } : {};
    return { page: node.page, rows: rows.length, headerCells: headers.length, hasHeader: headers.length > 0, ...headings, firstRow: (rows[0]?.children ?? []).filter((cell): cell is TagNode => typeof cell !== "string").map((cell) => clean(tagText(cell)).slice(0, 60)) };
  });
  const { links, nested: nestedLinks } = linksOf(structure.roots, structure.read);
  let linkAnnotations = 0;
  for (const page of pages) {
    const annotations = deref((deref(page.object) as Dict | undefined)?.["/Annots"]);
    for (const annotation of Array.isArray(annotations) ? annotations : []) if (name((deref(annotation) as Dict | undefined)?.["/Subtype"]) === "Link") linkAnnotations++;
  }
  const form = objects?.whole.acroform;
  const acroform = isDict(form) && Array.isArray(form.fields) ? (form.fields as Dict[]) : [];
  const fields = acroform
    .filter((entry) => name(entry.fieldtype) !== null && !Array.isArray(entry.kids))
    .map((entry) => ({ page: typeof entry.pageposfrom1 === "number" ? entry.pageposfrom1 : null, type: name(entry.fieldtype) ?? "?", name: text((deref(String(entry.object)) as Dict | undefined)?.["/TU"]) ?? text((deref(String(entry.parent)) as Dict | undefined)?.["/TU"]), id: String(entry.fullname ?? entry.partialname ?? "") }));
  const outlineTitles: string[] = [];
  const outline = (items: Json | undefined): void => {
    for (const item of Array.isArray(items) ? items : []) {
      if (!isDict(item)) continue;
      outlineTitles.push(String(item.title ?? ""));
      outline(item.kids);
    }
  };
  outline(objects?.whole.outlines);
  const encrypt = isDict(objects?.whole.encrypt) ? objects.whole.encrypt : null;
  const capabilities = encrypt && isDict(encrypt.capabilities) ? encrypt.capabilities : null;

  // Text per page in the order of the content, and whether a page is only a picture of text.
  const raw = await bounds.run("pdftotext", ["-raw", pdf, "-"], TOOL_MS);
  const rawCut = raw.stopped !== null || raw.cut;
  const contentPages = raw.ok || rawCut ? raw.stdout.split("\f") : [];
  // The last page of a cut text is not whole. Of a whole text the end of the last page is followed by nothing.
  contentPages.splice(rawCut ? contentPages.length - 1 : (pageCount ?? contentPages.length));
  const textMissing = !raw.found ? "pdftotext (poppler) is niet geïnstalleerd: de tekst per pagina is niet gelezen, dus ook niet of een pagina alleen een scan is" : rawCut ? `De tekst van de pagina's is ${contentPages.length === 0 ? "niet gelezen" : `gelezen tot en met pagina ${contentPages.length} van ${pageCount ?? "onbekend"}`}, omdat ${raw.stopped ? stoppedNl(raw.stopped) : "er meer tekst is dan loep inleest"}` : !raw.ok ? `De tekst per pagina is niet gelezen, dus ook niet of een pagina alleen een scan is: ${toolMessage(raw.output)}` : null;
  if (textMissing) leftOut(`${textMissing}.`);
  const tagPages = new Map<number, string[]>();
  /** Pages with a tag whose text was not read: the order of their tags cannot be compared. */
  const halfRead = new Set<number>();
  const collect = (node: TagNode): void => {
    if (structure.read && !structure.read.has(node) && node.page !== null && !node.children.some((child) => typeof child !== "string")) halfRead.add(node.page);
    for (const child of node.children) {
      if (typeof child !== "string") collect(child);
      else if (node.page !== null) {
        const texts = tagPages.get(node.page);
        if (texts) texts.push(child);
        else tagPages.set(node.page, [child]);
      }
    }
  };
  if (structure.textRead) structure.roots.forEach(collect);
  const comparable = (page: number): boolean => structure.textRead && !halfRead.has(page) && !(structure.treeCut && page >= lastRead);
  const pageText: PdfFacts["pageText"] = contentPages.map((content, index) => ({ page: index + 1, characters: content.replace(/\s+/g, "").length, recognisedWords: null, notInTextLayer: null, scanOnly: null, order: comparable(index + 1) ? compareOrder((tagPages.get(index + 1) ?? []).join(" "), content) : null }));
  let scanNotChecked: string | null = null;
  const empty = pageText.filter((page) => page.characters < NO_TEXT_BELOW);
  for (const page of empty.slice(0, MAX_SCAN_PAGES)) {
    if (scanNotChecked) break;
    const picture = await renderPage(pdf, page.page, join(bounds.scratch, `scan-${page.page}.png`), bounds, 150);
    if (!picture) {
      scanNotChecked = "pdftoppm (poppler) kon de pagina niet als beeld maken; of pagina's zonder tekst een scan zijn, is niet nagegaan";
      break;
    }
    try {
      const [recognised, share] = await Promise.all([ocr(picture), pictureShare(pdf, page.page, bounds)]);
      const textLayer = contentPages[page.page - 1]!;
      page.recognisedWords = recognised.words;
      page.notInTextLayer = notSpoken(recognised.text, [{ from: 0, to: 0, text: textLayer }]).slice(0, MAX_WORDS_NAMED);
      if (share === null) scanNotChecked = "pdfimages (poppler) gaf geen antwoord; of pagina's zonder tekst een scan zijn, is niet nagegaan";
      else page.scanOnly = isScan({ textLayer, recognised, pictureShare: share });
    } catch (error) {
      scanNotChecked = `tekstherkenning is niet beschikbaar (${((error as Error).message ?? String(error)).split("\n")[0]!.slice(0, 140)}); of pagina's zonder tekst een scan zijn, is niet nagegaan`;
    }
    await rm(picture, { force: true });
  }
  if (!scanNotChecked && empty.length > MAX_SCAN_PAGES) scanNotChecked = `${empty.length} pagina's hebben geen of bijna geen tekst; op de eerste ${MAX_SCAN_PAGES} is tekstherkenning gedaan, op de rest niet`;
  if (scanNotChecked) notMeasured.push(scanNotChecked);

  const ua = await pdfUa(pdf, async (command, args) => {
    const ran = await bounds.run(command, args, VERAPDF_MS, VERAPDF_ENV);
    return ran.stopped ? { ...ran, stdout: "", output: `gestopt, omdat ${stoppedNl(ran.stopped)}` } : ran;
  });
  if (!ua.available) notMeasured.push(ua.reasonNl!);

  // What is drawn as a heading, next to what is tagged as one. Only with the text of every tag: of a text that was not read, nobody knows its tag.
  let visual: PdfFacts["visualHeadings"] = null;
  if (tagged && structure.textRead && structure.read === null) {
    const drawn = await bounds.run("pdftohtml", ["-xml", "-i", "-hidden", "-nodrm", "-stdout", pdf], TOOL_MS);
    if (drawn.ok && !drawn.cut) {
      const { notTagged, drawnAsText } = compareHeadings(drawnLines(drawn.stdout), structure.roots);
      visual = { total: notTagged.length, notTagged: notTagged.slice(0, MAX_ITEMS), drawnAsText: drawnAsText.slice(0, MAX_ITEMS) };
    } else notMeasured.push(`Of er tekst is die eruitziet als kop en geen koptag heeft, is niet gemeten: ${!drawn.found ? "pdftohtml (poppler) is niet geïnstalleerd" : drawn.stopped ? `pdftohtml is gestopt, omdat ${stoppedNl(drawn.stopped)}` : drawn.cut ? "er is meer tekst dan loep inleest" : "pdftohtml gaf een fout"}.`);
  }

  const scans = pageText.filter((page) => page.scanOnly === true).map((page) => page.page);
  const painting = await measureColours(pdf, pageCount ?? 0, bounds, TOOL_MS);
  if (isNotMeasured(painting)) notMeasured.push(sentence(painting.reasonNl));
  const colours = measuredOr(painting, null);
  if (colours?.pagesNotMeasured) notMeasured.push(`Het contrast en het gebruik van kleur zijn op ${colours.pagesNotMeasured.length} van de ${pageCount} pagina's niet gemeten (${colours.pagesNotMeasured.slice(0, 20).join(", ")}${colours.pagesNotMeasured.length > 20 ? ", ..." : ""}): de pagina is te groot om te tekenen, of de tijd was op.`);
  const letters = contentPages.length > 0 ? await measureUnreadable(pdf, contentPages, scans, (page, to) => renderPage(pdf, page, to, bounds, 150), bounds, TOOL_MS) : null;
  if (isNotMeasured(letters)) notMeasured.push(sentence(letters.reasonNl));
  else if (letters && letters.notChecked > 0) notMeasured.push(`Op ${letters.notChecked} ${letters.notChecked === 1 ? "pagina staan" : "pagina's staan"} in de tekstlaag vreemde woorden, in een lettertype dat niet zegt welke letters het zijn. Of daar iets anders staat dan op de pagina te lezen is, is niet met tekstherkenning nagegaan.`);

  const textParts = contentPages.map((content, index) => `=== pagina ${index + 1}, volgorde van de inhoud ===\n${content.trim()}\n`);
  if (structure.textRead) for (const page of [...tagPages.keys()].sort((a, b) => a - b)) textParts.push(`=== pagina ${page}, volgorde van de tags ===\n${tagPages.get(page)!.map(clean).filter(Boolean).join("\n")}\n`);
  const alternatives = images.filter((image) => image.alt).map((image) => image.alt!);
  if (alternatives.length > 0) textParts.push(`=== tekstalternatieven ===\n${alternatives.join("\n")}\n`);

  const cap = <T>(items: T[]): T[] => items.slice(0, MAX_ITEMS);
  return {
    facts: {
      title,
      language,
      pages: pageCount,
      headings: cap(headings),
      images: cap(images),
      tables: cap(tables),
      links: cap(links),
      fields: cap(fields),
      notMeasuredNl: notMeasured,
      ...(partial.length > 0 ? { partialNl: partial } : {}),
      pdf: {
        tagged,
        ...(objects ? {} : { structureRead: false as const }),
        displayDocTitle: isDict(viewer) && viewer["/DisplayDocTitle"] === true,
        pdfVersion: field(info.output, "PDF version") || null,
        producer: field(info.output, "Producer") || field(info.output, "Creator") || null,
        pdfUa: ua,
        bookmarks: { count: outlineTitles.length, titles: outlineTitles.slice(0, 40) },
        tags,
        tagTextRead: structure.textRead,
        encryption: { encrypted: encrypt ? encrypt.encrypted === true : /^yes/.test(field(info.output, "Encrypted")), accessibilityAllowed: capabilities ? capabilities.accessibility !== false : true },
        pageText,
        scanPages: scans,
        scanNotCheckedNl: scanNotChecked,
        languageParts: cap(read.filter((node) => node.lang && node.lang !== language).map((node) => ({ lang: node.lang!, text: clean(tagText(node)).slice(0, 160), page: node.page }))),
        lists: tags.L ?? 0,
        ...(tagged ? { visualHeadings: visual } : {}),
        imageObjects,
        content: content && {
          total: { pages: content.untagged.length, ...sumOf(content.untagged), drawings: content.drawings.length },
          // The pages with the most text first: that is no page number, but something a reader misses.
          untagged: cap([...content.untagged].sort((a, b) => (b.text?.length ?? b.textPieces) - (a.text?.length ?? a.textPieces) || a.page - b.page)).map((page) => ({ ...page, text: page.text && page.text.length > MAX_UNTAGGED_TEXT ? `${page.text.slice(0, MAX_UNTAGGED_TEXT)}…` : page.text })),
          drawings: cap(content.drawings),
        },
        colours,
        unreadableText: measuredOr(letters, null),
        linkAnnotations,
        nestedLinks,
        counts: {
          headings: all.filter((node) => /^H[1-6]?$/.test(node.type)).length,
          images: images.length,
          tables: tables.length,
          links: structure.read ? (tags.Link ?? 0) - nestedLinks : links.length,
          fields: fields.length,
          imagesWithoutAlternative: images.filter((image) => !image.alt && !image.decorative).length,
          imagesDecorative: images.filter((image) => image.decorative).length,
          tablesWithoutHeader: tables.filter((table) => !table.hasHeader).length,
          fieldsWithoutName: fields.filter((entry) => !entry.name).length,
        },
      },
    },
    text: textParts.join("\n"),
    tagTree: structure.roots.length > 0 ? tagTreeText(structure.roots) : null,
  };
}
