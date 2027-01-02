import type { TagNode } from "./pdf.ts";

/**
 * What looks like a heading on the pages of a tagged PDF, laid next to the tags. The list of headings only says what
 * the maker tagged: a heading that was tagged as a paragraph is missing from it without a trace. `pdftohtml -xml`
 * gives every piece of text with its place, its size and whether it is bold.
 */

/** One line of text as it is drawn. */
export interface DrawnLine {
  page: number;
  top: number;
  left: number;
  right: number;
  size: number;
  bold: boolean;
  text: string;
}

/** A line that is drawn as a heading and has another tag. */
export interface VisualHeading {
  page: number;
  /** The other pages with the same text in the same tag. */
  alsoOn?: number[];
  text: string;
  /** How many times the size of the running text. */
  timesBodySize: number;
  bold: boolean;
  /** The tag it does have. */
  tag: string;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
export const plain = (html: string): string => html.replace(/<[^>]*>/g, "").replace(/&(#\d+|#x[0-9a-f]+|\w+);/gi, (whole, name: string) => {
  if (!name.startsWith("#")) return ENTITIES[name] ?? whole;
  const code = /^#x/i.test(name) ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
});
const attribute = (attributes: string, key: string): number => Number(new RegExp(`\\b${key}="(-?[\\d.]+)"`).exec(attributes)?.[1] ?? Number.NaN);
/** Nothing but the letters and digits: poppler spaces and hyphenates the text of a tag and that of a page differently. */
const squeeze = (text: string): string => text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** The lines of `pdftohtml -xml`. Pieces that touch on one height are one line; columns and cells stay apart. */
export function drawnLines(xml: string): DrawnLine[] {
  const lines: DrawnLine[] = [];
  const sizes = new Map<string, number>();
  let page = 0;
  let here: DrawnLine[] = [];
  const close = (): void => {
    here.sort((a, b) => a.top - b.top || a.left - b.left);
    lines.push(...here);
    here = [];
  };
  for (const [, tag, attributes, content] of xml.matchAll(/<(page|fontspec|text)\b([^>]*)>(?:(?<=<text\b[^>]*>)(.*?)<\/text>)?/gs)) {
    if (tag === "page") {
      close();
      page = attribute(attributes!, "number");
    } else if (tag === "fontspec") sizes.set(/\bid="(\w+)"/.exec(attributes!)?.[1] ?? "", attribute(attributes!, "size"));
    else {
      const text = plain(content ?? "");
      if (!text.trim()) continue;
      const [top, left, width] = [attribute(attributes!, "top"), attribute(attributes!, "left"), attribute(attributes!, "width")];
      const size = sizes.get(/\bfont="(\w+)"/.exec(attributes!)?.[1] ?? "") ?? 0;
      // Bold when everything in it is.
      const bold = plain((content ?? "").replace(/<b>.*?<\/b>/gs, "")).trim() === "";
      const before = here.findLast((line) => Math.abs(line.top - top) <= size / 2 && left >= line.right - size && left - line.right <= size);
      if (before) {
        before.text += `${left - before.right > size / 6 ? " " : ""}${text}`;
        before.right = Math.max(before.right, left + width);
        before.bold &&= bold;
        before.size = Math.max(before.size, size);
      } else here.push({ page, top, left, right: left + width, size, bold, text });
    }
  }
  close();
  return lines.map((line) => ({ ...line, text: line.text.replace(/\s+/g, " ").trim() }));
}

/** Tags inside a paragraph: what counts is the tag around them. */
const INLINE = new Set(["Span", "Link", "Em", "Strong", "Quote", "Reference", "Annot", "Sub"]);
/** What may be large or bold without being a heading: cells, captions, list items, a table of contents, quotes. */
const NO_HEADING_IN = new Set(["Table", "Caption", "L", "TOC", "TOCI", "Figure", "Formula", "Form", "BlockQuote", "Note", "FENote", "Code", "Index", "Aside"]);

interface TaggedText {
  tag: string;
  heading: boolean;
  skip: boolean;
  text: string;
}

/** The text of every block of the tags, per page. */
function taggedTexts(roots: readonly TagNode[]): Map<number, TaggedText[]> {
  const pages = new Map<number, TaggedText[]>();
  const visit = (node: TagNode, block: TagNode, heading: boolean, skip: boolean, open: Map<string, TaggedText>): void => {
    const inline = INLINE.has(node.type);
    const own = inline ? block : node;
    const isHeading = heading || /^(H[1-9]?\d*|Title)$/.test(node.type);
    const skipped = skip || NO_HEADING_IN.has(node.type);
    const entries = inline ? open : new Map<string, TaggedText>();
    for (const child of node.children) {
      if (typeof child !== "string") visit(child, own, isHeading, skipped, entries);
      else if (node.page !== null) {
        const key = `${node.page}`;
        let entry = entries.get(key);
        if (!entry) {
          entry = { tag: own.type, heading: isHeading, skip: skipped, text: "" };
          entries.set(key, entry);
          pages.set(node.page, [...(pages.get(node.page) ?? []), entry]);
        }
        entry.heading ||= isHeading;
        entry.text += squeeze(child);
      }
    }
  };
  for (const root of roots) visit(root, root, false, false, new Map());
  return pages;
}

const LARGER = 1.15;
const MAX_HEADING = 120;
/** A line in the same place on this many pages is the running head or foot. */
const RUNNING_PAGES = 3;

/** The size most of the text has. */
export function bodySize(lines: readonly DrawnLine[]): number {
  const letters = new Map<number, number>();
  for (const line of lines) letters.set(line.size, (letters.get(line.size) ?? 0) + line.text.length);
  return [...letters].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
}

/**
 * Lines drawn larger than the running text, or bold as a whole, that stand on their own above text and have a tag that
 * is no heading. And the other way round: the headings of the tags that are drawn exactly as the running text. Both
 * are places to look; whether a line is a heading is for whoever judges.
 */
export function compareHeadings(lines: readonly DrawnLine[], roots: readonly TagNode[]): { notTagged: VisualHeading[]; drawnAsText: { page: number; text: string }[] } {
  const body = bodySize(lines);
  if (body === 0) return { notTagged: [], drawnAsText: [] };
  const tagged = taggedTexts(roots);
  const placeOf = (line: DrawnLine): string => `${Math.round(line.top / 8)} ${line.text.toLowerCase().replace(/\d+/g, "#")}`;
  const places = new Map<string, Set<number>>();
  for (const line of lines) places.set(placeOf(line), (places.get(placeOf(line)) ?? new Set()).add(line.page));
  const running = (line: DrawnLine): boolean => places.get(placeOf(line))!.size >= RUNNING_PAGES;
  const stands = (line: DrawnLine): boolean => line.size >= body * LARGER || (line.bold && line.size >= body * 0.95);
  // In a file where most of the text is bold, bold says nothing.
  const letters = (some: readonly DrawnLine[]): number => some.reduce((sum, line) => sum + line.text.length, 0);
  const boldSaysNothing = letters(lines.filter((line) => line.bold)) * 2 > letters(lines);

  const notTagged: VisualHeading[] = [];
  const seen = new Set<DrawnLine>();
  const pages = new Map<number, DrawnLine[]>();
  for (const line of lines) if (!running(line)) pages.set(line.page, [...(pages.get(line.page) ?? []), line]);
  for (const [page, on] of pages) {
    const texts = tagged.get(page) ?? [];
    for (const [index, line] of on.entries()) {
      if (seen.has(line) || !stands(line) || (boldSaysNothing && line.size < body * LARGER)) continue;
      // A heading over more lines is one.
      let last = line;
      const parts = [line];
      for (const next of on.slice(index + 1)) {
        if (next.size !== line.size || next.bold !== line.bold || Math.abs(next.left - line.left) > line.size * 2 || next.top - last.top > line.size * 1.9 || next.top <= last.top) continue;
        parts.push(next);
        last = next;
      }
      parts.forEach((part) => seen.add(part));
      const text = parts.map((part) => part.text).join(" ");
      if (text.length > MAX_HEADING || (text.match(/\p{L}/gu)?.length ?? 0) < 3 || /[.,;]$/.test(text) || /\.{4}|(?:\. ){4}/.test(text)) continue;
      // Cells of a row, or the labels of a picture, stand next to each other.
      if (on.some((other) => !parts.includes(other) && stands(other) && Math.abs(other.top - line.top) <= line.size / 2)) continue;
      // A heading stands above something.
      if (!on.some((other) => other.top > last.top && !stands(other))) continue;
      const wanted = squeeze(text);
      const holding = texts.filter((entry) => entry.text !== "" && (entry.text.includes(wanted) || (entry.text.length >= 3 && wanted.includes(entry.text))));
      if (holding.length === 0 || holding.some((entry) => entry.heading || entry.skip)) continue;
      const same = notTagged.find((entry) => entry.text === text && entry.tag === holding[0]!.tag);
      if (same) {
        if (same.page !== page && !same.alsoOn?.includes(page)) same.alsoOn = [...(same.alsoOn ?? []), page];
      } else notTagged.push({ page, text, timesBodySize: Math.round((line.size / body) * 100) / 100, bold: line.bold, tag: holding[0]!.tag });
    }
  }

  const drawnAsText: { page: number; text: string }[] = [];
  for (const [page, texts] of tagged) {
    for (const entry of texts.filter(({ heading, text }) => heading && text.length >= 3)) {
      const drawn = (pages.get(page) ?? []).filter((line) => squeeze(line.text).length >= 3 && entry.text.includes(squeeze(line.text)));
      // Only when the whole heading was found again: a part of another line says nothing.
      if (drawn.length > 0 && drawn.every((line) => !line.bold && line.size <= body) && letters(drawn.map((line) => ({ ...line, text: squeeze(line.text) }))) >= entry.text.length) drawnAsText.push({ page, text: drawn.map((line) => line.text).join(" ").slice(0, 160) });
    }
  }
  return { notTagged, drawnAsText };
}
