import { readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { PNG } from "pngjs";
import type { PdfColours, PdfColouredText, PdfColourLink, PdfPageColours, PdfTextContrast } from "../../lib/documents.ts";
import { backgroundBehind, colourShares, contrastRatio, floorRatio, type Region, type Rgb } from "../../lib/contrast.ts";
import { notMeasuredBecause, type NotMeasured } from "../../lib/not-measured.ts";
import { measure, type TextRun } from "../contrast.ts";
import { type Bounds, stoppedNl } from "./bounds.ts";
import { plain } from "./visual-headings.ts";

/**
 * The colours of a PDF as they are drawn. `pdftohtml -xml` says where each piece of text stands, how large it is and
 * which colour the file gives it; `pdftoppm` draws the page, and the background is read from that picture. So the
 * contrast is that of what a reader sees, with the same rules as for the text of a web page.
 */

/** Pixels per point in the picture of a page: 144 to the inch. Letters of eight points still have pixels of their own colour. */
const SCALE = 2;
/** pdftohtml gives whole numbers and enlarges three times at most. */
const TEXT_ZOOM = 3;
/** WCAG counts text size in CSS pixels, 96 to the inch. */
const PIXELS_PER_POINT = 96 / 72;
/** Pages drawn in one go: the pictures of all pages of a long document would fill the disk. */
const PAGES_DRAWN = 10;
/** A drawing for a plotter can be metres wide: a page with more pixels than this, about A1, is not drawn. */
const MAX_PIXELS = 20_000_000;
/** How many times larger text is drawn when its colour has to be read from the letters, and how often. */
const CLOSER = 4;
const MAX_CLOSER = 60;
const MAX_ROWS = 60;
const MAX_EXAMPLES = 3;
/** A drawn colour has to cover this many pixels, about six by six points, to be a part of a picture. */
const PART_PIXELS = 140;
const MAX_COLOURS = 8;
/** From this difference between the strongest and the weakest channel a colour is not a shade of grey. */
const COLOURED = 50;
/** Hues closer than this look alike. */
const OTHER_HUE = 40;
/** Colours closer than this, over the three channels together, are the same to a reader. */
const SAME_COLOUR = 40;

/** One piece of text in one font and colour. Places and sizes are in points. */
export interface TextPiece {
  text: string;
  left: number;
  top: number;
  width: number;
  height: number;
  size: number;
  bold: boolean;
  colour: Rgb;
  link: boolean;
}

const hex = (colour: Rgb): string => `#${colour.map((value) => value.toString(16).padStart(2, "0")).join("")}`;
const apart = (a: Rgb, b: Rgb): number => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
const coloured = (colour: Rgb): boolean => Math.max(...colour) - Math.min(...colour) >= COLOURED;
const ratioOf = (a: Rgb, b: Rgb): number => floorRatio(contrastRatio(a, b));

const rgb = (key: number): Rgb => [(key >> 16) & 255, (key >> 8) & 255, key & 255];

/** The degree of a colour on the colour circle. */
function hueOf([red, green, blue]: Rgb): number {
  const most = Math.max(red, green, blue);
  const range = most - Math.min(red, green, blue) || 1;
  const sector = most === red ? (green - blue) / range : most === green ? 2 + (blue - red) / range : 4 + (red - green) / range;
  return (sector * 60 + 360) % 360;
}

/** The pieces of text per page of `pdftohtml -xml -zoom 3`. */
export function textPieces(xml: string): Map<number, TextPiece[]> {
  const pages = new Map<number, TextPiece[]>();
  const fonts = new Map<string, { size: number; colour: Rgb }>();
  const value = (attributes: string, name: string): string => new RegExp(`\\b${name}="([^"]*)"`).exec(attributes)?.[1] ?? "";
  let here: TextPiece[] = [];
  let before = { href: "", colour: "" };
  for (const [, tag, attributes, content] of xml.matchAll(/<(page|fontspec|text)\b([^>]*)>(?:(?<=<text\b[^>]*>)(.*?)<\/text>)?/gs)) {
    if (tag === "page") pages.set(Number(value(attributes!, "number")), (here = []));
    else if (tag === "fontspec") {
      const colour = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(value(attributes!, "color"));
      fonts.set(value(attributes!, "id"), { size: Number(value(attributes!, "size")) / TEXT_ZOOM, colour: colour ? (colour.slice(1).map((part) => Number.parseInt(part, 16)) as Rgb) : [0, 0, 0] });
    } else {
      const font = fonts.get(value(attributes!, "font"));
      const text = plain(content ?? "").replace(/\s+/g, " ");
      const href = /<a href="([^"]*)"/.exec(content ?? "")?.[1] ?? "";
      const now = { href, colour: font ? hex(font.colour) : "" };
      // poppler counts the text right after a link as part of it when the two touch.
      const after = href !== "" && href === before.href && now.colour !== before.colour && /^\s/.test(plain(content ?? ""));
      if (!after) before = now;
      // Dots, dashes and bullets alone say nothing anybody reads.
      if (!font || !/[\p{L}\p{N}]/u.test(text)) continue;
      const [left, top, width, height] = ["left", "top", "width", "height"].map((name) => Number(value(attributes!, name)) / TEXT_ZOOM) as [number, number, number, number];
      here.push({ text, left, top, width, height, size: font.size, bold: plain((content ?? "").replace(/<b>.*?<\/b>/gs, "")).trim() === "", colour: font.colour, link: href !== "" && !after });
    }
  }
  return pages;
}

/** The pages that are too large to draw, from the same answer. */
const tooLarge = (xml: string): Set<number> => new Set([...xml.matchAll(/<page number="(\d+)"[^>]*\bheight="(\d+)" width="(\d+)"/g)].filter(([, , height, width]) => (Number(height) * Number(width) * SCALE ** 2) / TEXT_ZOOM ** 2 > MAX_PIXELS).map(([, page]) => Number(page)));

/** A picture as pdftoppm writes it: the size, and three bytes a pixel. */
export function pictureOf(ppm: Buffer): PNG {
  const head = /^P6\s+(\d+)\s+(\d+)\s+255\s/.exec(ppm.subarray(0, 64).toString("latin1"));
  if (!head) throw new Error("pdftoppm gaf geen beeld dat te lezen is");
  const picture = new PNG({ width: Number(head[1]), height: Number(head[2]) });
  for (let from = head[0].length, to = 0; to < picture.data.length; from += 3, to += 4) {
    picture.data[to] = ppm[from]!;
    picture.data[to + 1] = ppm[from + 1]!;
    picture.data[to + 2] = ppm[from + 2]!;
    picture.data[to + 3] = 255;
  }
  return picture;
}

const boxOf = (piece: TextPiece): Region => {
  const [x, y] = [Math.floor(piece.left * SCALE), Math.floor(piece.top * SCALE)];
  return { x, y, width: Math.ceil((piece.left + piece.width) * SCALE) - x, height: Math.ceil((piece.top + piece.height) * SCALE) - y };
};

interface Measured {
  foreground: string;
  background: string | null;
  ratio: number | null;
  required: number;
  outcome: "passed" | "failed" | "cantTell";
  reasonNl: string | null;
  range: { worstRatio: number; bestRatio: number } | null;
}

const NOT_SEEN_NL = "de tekst is op deze plek niet te zien: ze heeft de kleur van de achtergrond, of er ligt iets overheen";

/** The colour of letters and of what is behind them. The edge of a letter is a mix of the two, so the colour that differs most is that of the letter. */
function lettersIn(picture: PNG, box: Region, least: number): { letters: Rgb; behind: Rgb } | null {
  const shares = colourShares(picture, box);
  const behind = shares[0];
  if (!behind || behind.share < 0.3) return null;
  const letters = shares.slice(1).filter((entry) => entry.share * box.width * box.height >= least && apart(entry.colour, behind.colour) > SAME_COLOUR / 2);
  const read = letters.sort((a, b) => contrastRatio(b.colour, behind.colour) - contrastRatio(a.colour, behind.colour))[0];
  return read ? { letters: read.colour, behind: behind.colour } : null;
}

/**
 * The contrast of one piece of text. The colour the file gives is not the one on the page when text is half
 * transparent; then it is read from the letters. `closer` draws the piece larger, where a thin stroke has its own colour.
 */
async function measurePiece(piece: TextPiece, picture: PNG, closer: (box: Region) => Promise<PNG | null>): Promise<Measured> {
  if (piece.width < 1) return { foreground: hex(piece.colour), background: null, ratio: null, required: piece.size >= 18 || (piece.size >= 14 && piece.bold) ? 3 : 4.5, outcome: "cantTell", reasonNl: "de tekst staat op zijn kant, en daarvan is het contrast niet gemeten", range: null };
  const box = boxOf(piece);
  // pdftohtml rounds a colour down, which makes text on the border of a requirement pass.
  const colour = colourShares(picture, box).find((entry) => apart(entry.colour, piece.colour) <= 3)?.colour ?? piece.colour;
  const run: TextRun = { text: piece.text, tag: "", region: null, path: [], box, fontSizePx: piece.size * PIXELS_PER_POINT, bold: piece.bold, colour: [...colour, 1], opacity: 1, disabled: false, ariaHidden: false };
  const { foreground, background, ratio, required, outcome, range } = measure(run, picture);
  const found = { foreground, background, ratio, required, reasonNl: null, range: range ? { worstRatio: range.worstRatio, bestRatio: range.bestRatio } : null };
  if (outcome === "passed" || outcome === "failed") return { ...found, outcome };
  if (range) return { ...found, outcome: "cantTell", reasonNl: "de achtergrond is niet egaal" };
  const read = lettersIn(picture, box, 3);
  if (!read) return { ...found, outcome: "cantTell", reasonNl: NOT_SEEN_NL };
  const as = ({ letters, behind }: { letters: Rgb; behind: Rgb }) => ({ ...found, foreground: hex(letters), background: hex(behind), ratio: ratioOf(letters, behind) });
  const first = as(read);
  if (first.ratio >= required) return { ...first, outcome: "passed" };
  const larger = await closer(box);
  const again = larger ? lettersIn(larger, { x: 0, y: 0, width: larger.width, height: larger.height }, 30) : null;
  if (!again) return { ...first, outcome: "cantTell", reasonNl: `het bestand noemt de kleur ${hex(piece.colour)}, en zo is de tekst niet getekend (doorzichtig, of met dunne letters); de kleur is uit het beeld gelezen en kan in werkelijkheid sterker zijn` };
  const sure = as(again);
  return { ...sure, outcome: sure.ratio >= required ? "passed" : "failed" };
}

/** Whether a line runs under (or around) a piece of text over almost its whole width: then it is marked by more than its colour. */
function underlined(piece: TextPiece, picture: PNG): boolean {
  const box = boxOf(piece);
  const behind = backgroundBehind(picture, box, piece.colour);
  if (!behind) return false;
  const [left, right] = [Math.max(0, box.x + 2), Math.min(picture.width, box.x + box.width - 2)];
  for (let y = Math.max(0, box.y + Math.round(box.height * 0.6)); y < Math.min(picture.height, box.y + box.height + 2 * SCALE); y++) {
    let drawn = 0;
    for (let x = left; x < right; x++) {
      const at = (y * picture.width + x) * 4;
      if (apart([picture.data[at]!, picture.data[at + 1]!, picture.data[at + 2]!], behind.colour) > SAME_COLOUR) drawn++;
    }
    if (right > left && drawn / (right - left) >= 0.9) return true;
  }
  return false;
}

const middle = (piece: TextPiece): number => piece.top + piece.height / 2;
const sameLine = (a: TextPiece, b: TextPiece): boolean => Math.abs(middle(a) - middle(b)) <= Math.min(a.height, b.height) / 2;

/**
 * The running text that a link stands in: text that touches it on its line, or the line above or below when a sentence
 * runs on. Null for a link that stands on its own, such as one in a list of links or a table of contents.
 */
export function textAround(link: TextPiece, pieces: readonly TextPiece[]): TextPiece | null {
  const words = pieces.filter((piece) => !piece.link && (piece.text.match(/\p{L}/gu)?.length ?? 0) >= 2);
  const alike = words.filter((piece) => Math.abs(piece.size - link.size) <= 1);
  const beside = alike.find((piece) => sameLine(piece, link) && Math.max(piece.left - (link.left + link.width), link.left - (piece.left + piece.width)) <= link.size);
  if (beside) return beside;
  const near = (piece: TextPiece, other: TextPiece): boolean => middle(other) - middle(piece) > piece.height / 2 && middle(other) - middle(piece) <= link.size * 1.9 && piece.left < other.left + other.width && other.left < piece.left + piece.width;
  const above = alike.find((piece) => near(piece, link) && !/[.:;!?]\s*$/.test(piece.text));
  return above ?? alike.find((piece) => near(link, piece) && /^\s*\p{Ll}/u.test(piece.text) && !/[.:;!?]\s*$/.test(link.text)) ?? null;
}

/** The colours that parts of pictures, tables and shapes have on a page: what is drawn outside the text, in spots of three pixels or more. */
function drawnColours(picture: PNG, pieces: readonly TextPiece[]): { page: Rgb; parts: Map<number, number> } {
  const { width, height, data } = picture;
  const keys = new Uint32Array(width * height);
  for (let at = 0; at < keys.length; at++) keys[at] = (data[at * 4]! << 16) | (data[at * 4 + 1]! << 8) | data[at * 4 + 2]!;
  const covered = new Uint8Array(width * height);
  for (const piece of pieces) {
    const box = boxOf(piece);
    for (let y = Math.max(0, box.y); y < Math.min(height, box.y + box.height); y++) covered.fill(1, y * width + Math.max(0, box.x), y * width + Math.max(0, Math.min(width, box.x + box.width)));
  }
  const all = new Map<number, number>();
  const parts = new Map<number, number>();
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = y * width + x;
      const key = keys[at]!;
      all.set(key, (all.get(key) ?? 0) + 1);
      if (covered[at] === 1) continue;
      if ((x + 2 < width && keys[at + 1] === key && keys[at + 2] === key) || (y + 2 < height && keys[at + width] === key && keys[at + 2 * width] === key)) parts.set(key, (parts.get(key) ?? 0) + 1);
    }
  }
  const paper = [...all].reduce((most, entry) => (entry[1] > most[1] ? entry : most), [0xffffff, 0] as [number, number])[0];
  parts.delete(paper);
  for (const [key, count] of parts) if (count < PART_PIXELS) parts.delete(key);
  return { page: rgb(paper), parts };
}
/** Rows with the same colours are one row, with the pages and a few examples. */
class Rows {
  private readonly rows = new Map<string, PdfTextContrast>();
  add(page: number, text: string, measured: Measured): void {
    const { foreground, background, ratio, required, reasonNl, range } = measured;
    const key = [foreground, background, required, reasonNl].join();
    const row = this.rows.get(key) ?? { foreground, background, ratio, required, ...(reasonNl ? { reasonNl } : {}), pieces: 0, pages: [], examples: [] };
    this.rows.set(key, row);
    row.pieces++;
    // The examples come from as many pages as there are.
    if (row.examples.length < MAX_EXAMPLES && (row.pages.at(-1) !== page || row.examples.length === 0)) row.examples.push({ page, text: text.trim().slice(0, 100), ...(range ?? {}) });
    if (row.pages.at(-1) !== page) row.pages.push(page);
  }
  /** The worst first. */
  get list(): PdfTextContrast[] {
    return [...this.rows.values()].sort((a, b) => (a.ratio ?? 99) - (b.ratio ?? 99) || b.pieces - a.pieces);
  }
}

/** Measure the colours on every page; not measured when a program is missing. A page that is too large, or that came after the time was up, is in `pagesNotMeasured`. */
export async function measureColours(pdf: string, pageCount: number, bounds: Bounds, timeoutMs: number): Promise<PdfColours | NotMeasured> {
  const failed = (whyNl: string): NotMeasured => notMeasuredBecause(`het contrast en het gebruik van kleur op de pagina's zijn niet gemeten: ${whyNl}`);
  const said = await bounds.run("pdftohtml", ["-xml", "-i", "-nodrm", "-zoom", String(TEXT_ZOOM), "-stdout", pdf], timeoutMs);
  if (!said.ok || said.cut) return failed(!said.found ? "pdftohtml (poppler) is niet geïnstalleerd" : said.stopped ? `pdftohtml is gestopt, omdat ${stoppedNl(said.stopped)}` : said.cut ? "er is meer tekst dan loep inleest" : "pdftohtml gaf een fout");
  const pieces = textPieces(said.stdout);
  const [tooLow, unsure, enough] = [new Rows(), new Rows(), new Rows()];
  const links: PdfColourLink[] = [];
  const other = new Map<string, PdfColouredText>();
  const drawn: { page: number; paper: Rgb; parts: Map<number, number> }[] = [];
  const counted = { pieces: 0, links: 0, linksInText: 0 };
  // What the text mostly looks like, over the whole document.
  const letters = new Map<string, { piece: TextPiece; count: number }>();
  for (const piece of [...pieces.values()].flat()) {
    const key = `${hex(piece.colour)} ${Math.round(piece.size)}`;
    const known = letters.get(key) ?? { piece, count: 0 };
    known.count += piece.text.length;
    letters.set(key, known);
  }
  const body = [...letters.values()].sort((a, b) => b.count - a.count)[0]?.piece ?? null;
  const started = performance.now();
  const most = Math.min(timeoutMs * 2, bounds.remainingMs() / 2);
  const large = tooLarge(said.stdout);
  const prefix = "kleur";
  let looks = 0;
  const closer = (page: number) => async (box: Region): Promise<PNG | null> => {
    if (looks++ >= MAX_CLOSER) return null;
    const to = join(bounds.scratch, `${prefix}-dichtbij`);
    // A long line says no more than its beginning.
    const part = { x: Math.max(0, box.x), y: Math.max(0, box.y), width: Math.min(box.width, 400), height: box.height };
    const ran = await bounds.run("pdftoppm", ["-r", String(72 * SCALE * CLOSER), "-f", String(page), "-l", String(page), "-singlefile", "-x", String(part.x * CLOSER), "-y", String(part.y * CLOSER), "-W", String(part.width * CLOSER), "-H", String(part.height * CLOSER), pdf, to], timeoutMs);
    return ran.ok ? pictureOf(await readFile(`${to}.ppm`)) : null;
  };
  try {
    for (let from = 1, to = 0; from <= pageCount && performance.now() - started < most; from = to + 1) {
      to = from;
      if (large.has(from)) continue;
      while (to < pageCount && to - from + 1 < PAGES_DRAWN && !large.has(to + 1)) to++;
      const ran = await bounds.run("pdftoppm", ["-r", String(72 * SCALE), "-f", String(from), "-l", String(to), pdf, join(bounds.scratch, prefix)], timeoutMs);
      if (!ran.found) return failed("pdftoppm (poppler) is niet geïnstalleerd");
      if (!ran.ok) break;
      const files = (await readdir(bounds.scratch)).filter((name) => /^kleur-\d+\.ppm$/.test(name)).sort();
      for (const name of files) {
        const page = Number(/-(\d+)\.ppm$/.exec(name)?.[1]);
        const picture = pictureOf(await readFile(join(bounds.scratch, name)));
        await rm(join(bounds.scratch, name));
        const on = pieces.get(page) ?? [];
        for (const piece of on) {
          counted.pieces++;
          const measured = await measurePiece(piece, picture, closer(page));
          (measured.outcome === "failed" ? tooLow : measured.outcome === "passed" ? enough : unsure).add(page, piece.text, measured);
          if (piece.link) {
            if (piece.width < 1 || !/\p{L}{2}/u.test(piece.text)) continue;
            counted.links++;
            const around = textAround(piece, on);
            if (!around) continue;
            counted.linksInText++;
            if (apart(around.colour, piece.colour) <= SAME_COLOUR || around.bold !== piece.bold || underlined(piece, picture)) continue;
            links.push({ page, text: piece.text.trim().slice(0, 100), beside: around.text.trim().slice(0, 100), link: hex(piece.colour), around: hex(around.colour), ratio: ratioOf(piece.colour, around.colour) });
          } else if (body && coloured(piece.colour) && apart(piece.colour, body.colour) > SAME_COLOUR && piece.size <= body.size * 1.1 && piece.bold === body.bold) {
            const key = hex(piece.colour);
            const row = other.get(key) ?? { colour: key, body: hex(body.colour), ratio: ratioOf(piece.colour, body.colour), pieces: 0, pages: [], examples: [] };
            other.set(key, row);
            row.pieces++;
            if (row.examples.length < MAX_EXAMPLES) row.examples.push({ page, text: piece.text.trim().slice(0, 100) });
            if (row.pages.at(-1) !== page) row.pages.push(page);
          }
        }
        const { page: paper, parts } = drawnColours(picture, on);
        drawn.push({ page, paper, parts });
      }
    }
  } finally {
    for (const name of await readdir(bounds.scratch)) if (name.startsWith(`${prefix}-`)) await rm(join(bounds.scratch, name), { force: true });
  }
  if (drawn.length === 0 && pageCount > 0) return failed("pdftoppm (poppler) kon de pagina's niet als beeld maken");

  // What every page has, such as a bar above it or a logo, is no picture of its own.
  const usual = new Map<number, number>();
  if (drawn.length >= 3) {
    for (const key of new Set(drawn.flatMap(({ parts }) => [...parts.keys()]))) usual.set(key, drawn.map(({ parts }) => parts.get(key) ?? 0).sort((a, b) => a - b)[Math.floor(drawn.length / 2)]!);
  }
  const pages = drawn.flatMap(({ page, paper, parts }): PdfPageColours[] => {
    const own = [...parts].map(([key, count]) => ({ colour: rgb(key), count: count - (usual.get(key) ?? 0) })).filter(({ count }) => count >= PART_PIXELS).sort((a, b) => b.count - a.count);
    if (own.length === 0) return [];
    const hues: number[] = [];
    for (const { colour } of own.filter((entry) => coloured(entry.colour))) {
      const hue = hueOf(colour);
      if (hues.every((known) => Math.min(Math.abs(known - hue), 360 - Math.abs(known - hue)) >= OTHER_HUE)) hues.push(hue);
    }
    return [{ page, paper: hex(paper), hues: hues.length, colours: own.slice(0, MAX_COLOURS).map(({ colour }) => ({ colour: hex(colour), ratio: ratioOf(colour, paper) })) }];
  });
  const list = (rows: Rows): { total: number; rows: PdfTextContrast[] } => ({ total: rows.list.length, rows: rows.list.slice(0, MAX_ROWS) });
  const seen = new Set(drawn.map(({ page }) => page));
  const missed = Array.from({ length: pageCount }, (_page, index) => index + 1).filter((page) => !seen.has(page));
  return {
    pagesMeasured: drawn.length,
    ...(missed.length > 0 ? { pagesNotMeasured: missed } : {}),
    ...counted,
    failed: list(tooLow),
    cantTell: list(unsure),
    lowestPassing: enough.list.slice(0, 3),
    linksByColour: { total: links.length, rows: links.slice(0, MAX_ROWS) },
    colouredText: [...other.values()].sort((a, b) => b.pieces - a.pieces).slice(0, MAX_ROWS),
    pages,
  };
}
