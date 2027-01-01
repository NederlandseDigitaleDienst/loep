import { existsSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { PdfDrawing, UntaggedPage } from "../../lib/documents.ts";
import { notMeasuredBecause, type NotMeasured } from "../../lib/not-measured.ts";
import { type Bounds, startOf, stoppedNl } from "./bounds.ts";
import { copyWithStreams, MAX_STREAM_BYTES, mcidOf, operatorsOf, qpdfFailedNl, removeUnpacked, unpackStreams, without } from "./marked-content.ts";
import { type Dict, isDict, type Json, type PdfObjects } from "./qpdf-json.ts";

/**
 * What the pages of a PDF paint, and whether a tag holds it. The tags only say what the maker tagged: a picture
 * that is painted without a tag is in none of them, and a screen reader passes over it without a word. So the
 * content streams are followed, with the forms they use, and of every picture, text and drawn shape it is noted
 * whether it is in a tag, marked as decoration (an artifact), or neither.
 */

/** The tag that holds a piece of content. */
export interface ContentTag {
  type: string;
  /** Whether the tag, or one above it, is a figure or has an alternative: then a picture in it is accounted for there. */
  described: boolean;
  /** The alternative of the tag, or of the nearest one above it. */
  alt: string | null;
}
/** By `contentKey` for marked content, and by reference for an object a tag holds as a whole. */
export type ContentTags = Map<string, ContentTag>;
/** Marked content by where its MCID counts: the number of a page, or the reference of a form. */
export const contentKey = (on: number | string | null, mcid: number): string => `${on ?? "?"}/${mcid}`;

/** "tagged": in a tag that is no figure and has no alternative. "described": in a figure, or a tag with an alternative. */
export type Marking = "described" | "tagged" | "decoration" | "none";

/** One picture of the file. The same picture on more pages, such as a logo, is one, per way it is marked. */
export interface PaintedPicture {
  marking: Marking;
  /** The type of the tag around it; null without one. */
  tag: string | null;
  /** The pages it is painted on, in order. */
  pages: number[];
  /** Its size on the first of them in points, 72 to an inch. */
  width: number;
  height: number;
  /** For a picture that no figure holds here: where the very same picture does have an alternative. A copy of it under another number in the file is not known to be the same. */
  alternativeElsewhere?: { page: number; alt: string };
}

export interface PageContent {
  pictures: PaintedPicture[];
  untagged: UntaggedPage[];
  drawings: PdfDrawing[];
}

/** Forms can use forms: no real file goes this deep. */
const MAX_FORMS_DEEP = 12;
/** Content that is followed in one document. A form counts each time it is used. */
const MAX_FOLLOWED_BYTES = 256 * 1024 * 1024;
/** A shape thinner than this, in points, is a line: a border or a rule. */
const LINE_POINTS = 3;
/** With fewer shapes a page has a coloured block or a bullet, and no drawing. */
const DRAWING_SHAPES = 5;

type Matrix = [number, number, number, number, number, number];
const multiply = (a: Matrix, b: Matrix): Matrix => [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3], a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5]];
const asMatrix = (values: readonly unknown[]): Matrix | null => (values.length === 6 && values.every((value) => typeof value === "number" && Number.isFinite(value)) ? (values as Matrix) : null);

/** The smallest upright rectangle around points. */
class Box {
  left = Infinity;
  bottom = Infinity;
  right = -Infinity;
  top = -Infinity;
  add(x: number, y: number, by: Matrix): void {
    const across = x * by[0] + y * by[2] + by[4];
    const up = x * by[1] + y * by[3] + by[5];
    this.left = Math.min(this.left, across);
    this.right = Math.max(this.right, across);
    this.bottom = Math.min(this.bottom, up);
    this.top = Math.max(this.top, up);
  }
  join(other: Box): void {
    this.left = Math.min(this.left, other.left);
    this.right = Math.max(this.right, other.right);
    this.bottom = Math.min(this.bottom, other.bottom);
    this.top = Math.max(this.top, other.top);
  }
  get width(): number {
    return Math.max(0, this.right - this.left);
  }
  get height(): number {
    return Math.max(0, this.top - this.bottom);
  }
}

const SHOWS_TEXT = new Set(["Tj", "TJ", "'", '"']);
const PAINTS_SHAPE = new Set(["f", "F", "f*", "B", "B*", "b", "b*", "S", "s"]);
const ADDS_POINTS = new Set(["m", "l", "c", "v", "y"]);

/** Whether this only paints spaces: a maker leaves those between tags, and they say nothing. */
const onlySpaces = (operands: readonly string[]): boolean => operands.every((operand) => (operand.startsWith("(") ? /^\((?:\s|\\[nrt])*\)$/.test(operand) : !operand.startsWith("<") || /^<\s*>$/.test(operand)));

interface Mark {
  marking: Marking | null;
  tag: string | null;
  alt: string | null;
}

const NO_MARK: Mark = { marking: null, tag: null, alt: null };
const markOf = (tag: ContentTag): Mark => ({ marking: tag.described ? "described" : "tagged", tag: tag.type, alt: tag.alt });

/** The shapes one page draws, per marking. */
interface Drawn {
  shapes: number;
  box: Box;
}

/**
 * Follow the content of every page. `tags` is null for a file without tags: then nothing in
 * it is tagged, and what has no tag is not listed a second time. Not measured when a part could not be read: a
 * count that misses a page would say "none" where nobody looked.
 */
export async function measureContent(pdf: string, pages: readonly { object: string; number: number; contents: string[] }[], objects: PdfObjects, tags: ContentTags | null, bounds: Bounds, timeoutMs: number): Promise<PageContent | NotMeasured> {
  const failed = (whyNl: string): NotMeasured => notMeasuredBecause(`welke afbeeldingen, tekst en tekeningen op de pagina's geen tag hebben, is niet gemeten: ${whyNl}`);
  const seen = new Map<string, Dict | null>();
  /** An object of the file, or the dictionary of a stream. */
  const look = (reference: string): Dict | null => {
    let found = seen.get(reference);
    if (found === undefined) {
      const entry = objects.get(reference);
      const value = isDict(entry?.stream) ? entry.stream.dict : entry?.value;
      found = isDict(value) ? value : null;
      seen.set(reference, found);
    }
    return found;
  };
  const isRef = (value: Json | undefined): value is string => typeof value === "string" && /^\d+ \d+ R$/.test(value);
  const dict = (value: Json | undefined): Dict | null => (isRef(value) ? look(value) : isDict(value) ? value : null);
  /** The resources of a page, which it can have from a node above it in the tree of pages. */
  const resourcesOf = (reference: string): Dict | null => {
    let node = look(reference);
    for (let up = 0; node && up < 50; up++) {
      const own = dict(node["/Resources"]);
      if (own) return own;
      node = dict(node["/Parent"]);
    }
    return null;
  };
  const subtypeOf = (reference: string): Json | undefined => look(reference)?.["/Subtype"];

  const streams = new Set(pages.flatMap((page) => page.contents));
  const formsIn = [...new Set(pages.map((page) => resourcesOf(page.object)))];
  for (const resources of formsIn) {
    for (const reference of Object.values(dict(resources?.["/XObject"]) ?? {})) {
      if (!isRef(reference) || streams.has(reference) || subtypeOf(reference) !== "/Form") continue;
      streams.add(reference);
      formsIn.push(dict(look(reference)?.["/Resources"]));
    }
  }
  if (streams.size === 0) return { pictures: [], untagged: [], drawings: [] };

  const pictures = new Map<string, PaintedPicture & { key: string }>();
  /** Per picture the first place where it has an alternative. */
  const spoken = new Map<string, { page: number; alt: string }>();
  const untagged = new Map<number, UntaggedPage>();
  const drawnOn: { page: number; marking: "decoration" | "none"; drawn: Drawn }[] = [];
  /** Per stream how often it is used, and by place how often the text there was in a tag or decoration. A form can be used inside a tag and outside: what is outside once, is no text to leave out. */
  const heard = new Map<string, { used: number; text: Map<string, { cut: [number, number]; times: number }> }>();
  const textCopy = join(bounds.scratch, "untagged.pdf");
  try {
    const { ran, objects: unpacked } = await unpackStreams(pdf, [...streams], "painted", bounds, timeoutMs);
    if (!unpacked) return failed(ran.found ? qpdfFailedNl(ran) : "qpdf is niet geïnstalleerd");
    try {
      const fileOf = (reference: string): string | null => {
        const stream = unpacked.get(reference)?.stream;
        return isDict(stream) && typeof stream.datafile === "string" && existsSync(stream.datafile) ? stream.datafile : null;
      };
      let followed = 0;

      for (const page of pages) {
        const here: UntaggedPage = { page: page.number, textPieces: 0, text: null, pictures: 0, shapes: 0 };
        const drawn = new Map<"decoration" | "none", Drawn>();

        const picture = (key: string, by: Matrix, mark: Mark): void => {
          const marking = mark.marking ?? "none";
          const known = pictures.get(`${key} ${marking}`);
          if (marking === "none") here.pictures++;
          if (mark.alt && !spoken.has(key)) spoken.set(key, { page: page.number, alt: mark.alt });
          if (known) {
            if (known.pages.at(-1) !== page.number) known.pages.push(page.number);
            return;
          }
          const box = new Box();
          for (const [x, y] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) box.add(x, y, by);
          pictures.set(`${key} ${marking}`, { key, marking, tag: mark.tag, pages: [page.number], width: Math.round(box.width), height: Math.round(box.height) });
        };

        /** A form, or the streams of a page as one: a maker may end a stream between an operator and its operands. Returns why it could not be followed. */
        const follow = async (references: readonly string[], resources: Dict | null, marks: Mark[], state: { by: Matrix; saved: Matrix[] }, mcidsOn: string | null, deep: number): Promise<string | null> => {
          const parts: { from: number; to: number; text: Map<string, { cut: [number, number]; times: number }> }[] = [];
          let content = "";
          for (const reference of references) {
            const from = fileOf(reference);
            if (from === null) return "de inhoud van een pagina is niet uit te pakken";
            const { bytes, cut, size } = await startOf(from, MAX_STREAM_BYTES);
            if (cut || content.length + size > MAX_STREAM_BYTES) return `de inhoud van een pagina is groter dan ${MAX_STREAM_BYTES / 1024 / 1024} MB`;
            followed += size;
            const known = heard.get(reference) ?? { used: 0, text: new Map() };
            known.used++;
            heard.set(reference, known);
            parts.push({ from: content.length, to: content.length + bytes.length, text: known.text });
            content += `${bytes.toString("latin1")}\n`;
          }
          if (followed > MAX_FOLLOWED_BYTES) return `er is meer inhoud dan de ${MAX_FOLLOWED_BYTES / 1024 / 1024} MB die loep doorloopt`;
          if (bounds.remainingMs() === 0) return `loep stopte, omdat ${stoppedNl("time")}`;
          const xobjects = dict(resources?.["/XObject"]);
          const properties = dict(resources?.["/Properties"]);
          let path = new Box();
          const now = (): Mark => marks.findLast((mark) => mark.marking !== null) ?? NO_MARK;
          for (const { word, operands, from: at, to } of operatorsOf(content)) {
            if (word === "q") state.saved.push(state.by);
            else if (word === "Q") state.by = state.saved.pop() ?? state.by;
            else if (word === "cm") {
              const matrix = asMatrix(operands.map(Number));
              if (matrix) state.by = multiply(matrix, state.by);
            } else if (word === "BMC" || word === "BDC") {
              if (operands[0] === "/Artifact") marks.push({ marking: "decoration", tag: null, alt: null });
              else {
                const given = operands[1] ?? "";
                const named = given.startsWith("/") ? dict(properties?.[given])?.["/MCID"] : mcidOf(given);
                // Some makers number the content of a form with that of the page.
                const tag = typeof named === "number" ? ((mcidsOn === null ? undefined : tags?.get(contentKey(mcidsOn, named))) ?? tags?.get(contentKey(page.number, named)) ?? tags?.get(contentKey(null, named))) : undefined;
                marks.push(tag ? markOf(tag) : NO_MARK);
              }
            } else if (word === "EMC") marks.pop();
            else if (SHOWS_TEXT.has(word)) {
              if (now().marking === null) here.textPieces += onlySpaces(operands) ? 0 : 1;
              else {
                for (const part of parts) {
                  if (part.to <= at || part.from >= to) continue;
                  const cut: [number, number] = [Math.max(at, part.from) - part.from, Math.min(to, part.to) - part.from];
                  const known = part.text.get(cut.join()) ?? { cut, times: 0 };
                  known.times++;
                  part.text.set(cut.join(), known);
                }
              }
            } else if (ADDS_POINTS.has(word)) for (let index = 0; index + 1 < operands.length; index += 2) path.add(Number(operands[index]), Number(operands[index + 1]), state.by);
            else if (word === "re") {
              const [x, y, width, height] = operands.map(Number) as [number, number, number, number];
              path.add(x, y, state.by);
              path.add(x + width, y, state.by);
              path.add(x, y + height, state.by);
              path.add(x + width, y + height, state.by);
            } else if (word === "n") path = new Box();
            else if (PAINTS_SHAPE.has(word)) {
              const marking = now().marking ?? "none";
              if ((marking === "none" || marking === "decoration") && path.width >= LINE_POINTS && path.height >= LINE_POINTS) {
                const all = drawn.get(marking) ?? { shapes: 0, box: new Box() };
                all.shapes++;
                all.box.join(path);
                drawn.set(marking, all);
              }
              path = new Box();
            } else if (word === "BI") picture(`inline ${references[0]} ${at}`, state.by, now());
            else if (word === "Do") {
              const used = xobjects?.[operands[0] ?? ""];
              if (!isRef(used)) continue;
              const held = tags?.get(used);
              const around: Mark = held ? markOf(held) : now();
              const subtype = subtypeOf(used);
              if (subtype === "/Image") picture(used, state.by, around);
              else if (subtype === "/Form" && deep < MAX_FORMS_DEEP) {
                const form = look(used)!;
                const matrix = Array.isArray(form["/Matrix"]) ? asMatrix(form["/Matrix"]) : null;
                const why = await follow([used], dict(form["/Resources"]) ?? resources, [around], { by: matrix ? multiply(matrix, state.by) : state.by, saved: [] }, used, deep + 1);
                if (why) return why;
              }
            }
          }
          return null;
        };

        const marks: Mark[] = [];
        const state = { by: [1, 0, 0, 1, 0, 0] as Matrix, saved: [] };
        const why = await follow(page.contents, resourcesOf(page.object), marks, state, null, 0);
        if (why) return failed(why);
        for (const [marking, all] of drawn) drawnOn.push({ page: page.number, marking, drawn: all });
        here.shapes = drawn.get("none")?.shapes ?? 0;
        if (here.textPieces + here.pictures + here.shapes > 0) untagged.set(page.number, here);
      }

      if (tags !== null && [...untagged.values()].some((page) => page.textPieces > 0)) {
        const texts = await untaggedText(pdf, unpacked.header, [...heard].map(([reference, { used, text }]) => ({ reference, cuts: [...text.values()].filter(({ times }) => times === used).map(({ cut }) => cut).sort((a, b) => a[0] - b[0]), stream: unpacked.get(reference)!.stream as Dict, file: fileOf(reference)! })), textCopy, bounds, timeoutMs);
        if (texts) {
          for (const page of untagged.values()) {
            page.text = texts[page.page - 1] ?? "";
            // Spaces in a font with a code of its own per letter: nothing anybody misses.
            if (page.text === "") page.textPieces = 0;
            if (page.textPieces + page.pictures + page.shapes === 0) untagged.delete(page.page);
          }
        }
      }
    } finally {
      unpacked.close();
    }
  } finally {
    await removeUnpacked("painted", bounds);
    await rm(textCopy, { force: true });
  }

  // The same number of shapes in the same place is the same drawing, such as a logo above every page.
  const before = new Set<string>();
  const drawings = drawnOn
    .filter(({ drawn }) => drawn.shapes >= DRAWING_SHAPES)
    .filter(({ marking, drawn: { shapes, box } }) => {
      const same = [marking, shapes, ...[box.left, box.bottom, box.right, box.top].map(Math.round)].join(" ");
      return !before.has(same) && before.add(same);
    })
    .map(({ page, marking, drawn }) => ({ page, shapes: drawn.shapes, marking }));
  const painted = [...pictures.values()].map(({ key, ...picture }): PaintedPicture => {
    const elsewhere = picture.marking === "described" ? undefined : spoken.get(key);
    return elsewhere ? { ...picture, alternativeElsewhere: elsewhere } : picture;
  });
  return { pictures: painted, untagged: tags === null ? [] : [...untagged.values()], drawings };
}

/** The text per page that no tag holds, read from a copy with all other text taken out; null when that copy could not be made or read. */
async function untaggedText(pdf: string, header: Dict, streams: { reference: string; cuts: [number, number][]; stream: Dict; file: string }[], copy: string, bounds: Bounds, timeoutMs: number): Promise<string[] | null> {
  const changed: Dict = {};
  for (const { reference, cuts, stream, file } of streams) {
    if (cuts.length === 0) continue;
    const content = (await startOf(file, MAX_STREAM_BYTES)).bytes.toString("latin1");
    await writeFile(file, without(content, cuts), "latin1");
    changed[`obj:${reference}`] = { stream };
  }
  const put = await copyWithStreams(pdf, header, changed, "painted", copy, bounds, timeoutMs);
  if (!put.made) return null;
  const read = await bounds.run("pdftotext", ["-raw", copy, "-"], timeoutMs);
  return read.ok && !read.cut ? read.stdout.split("\f").map((text) => text.replace(/\s+/g, " ").trim()) : null;
}

