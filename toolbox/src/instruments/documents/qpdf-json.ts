import { closeSync, openSync } from "node:fs";
import { open } from "node:fs/promises";
import { readAt } from "./bounds.ts";

/**
 * The JSON qpdf writes about a pdf, read from disk an object at a time. For a budget of two thousand pages it is
 * over a hundred megabytes, and as one value in memory ten times that; beyond half a gigabyte Node cannot even
 * hold the text. qpdf writes one key or value per line, indented by depth, so where each object starts can be
 * noted in one pass, and only an object somebody asks for is parsed.
 */

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Dict = { [key: string]: Json };
export const isDict = (value: Json | undefined): value is Dict => typeof value === "object" && value !== null && !Array.isArray(value);

/** Where the objects of a pdf are looked up: by "12 0 R", or "trailer". */
export interface PdfObjects {
  get(reference: string): Dict | undefined;
}

/** The parts of the file that are taken in as a whole: none grows with the number of tags. */
const WHOLE = new Set(["acroform", "encrypt", "outlines"]);
const CHUNK = 4 * 1024 * 1024;
const NEWLINE = 0x0a;
const SPACE = 0x20;
const QUOTE = 0x22;

export interface PdfPage {
  object: string;
  number: number;
  contents: string[];
  images: number;
}

export class QpdfJson implements PdfObjects {
  private readonly fd: number;
  private readonly objects: Map<string, [from: number, to: number]>;
  readonly pages: PdfPage[];
  readonly whole: Dict;
  /** The first entry of the part with objects, which qpdf asks back with changed objects. */
  readonly header: Dict;

  private constructor(fd: number, objects: Map<string, [number, number]>, pages: PdfPage[], whole: Dict, header: Dict) {
    this.fd = fd;
    this.objects = objects;
    this.pages = pages;
    this.whole = whole;
    this.header = header;
  }

  /** Null when the file is not the whole answer of qpdf. `complete` false is for an answer with only the objects that were asked for. */
  static async open(path: string, complete = true): Promise<QpdfJson | null> {
    const objects = new Map<string, [number, number]>();
    const pages: PdfPage[] = [];
    const whole: Dict = {};
    let header: Dict = {};
    const fd = openSync(path, "r");
    const parse = (from: number, to: number): Json => JSON.parse(readAt(fd, from, to - from).toString("utf8").replace(/,\s*$/, "")) as Json;
    let section = "";
    let sectionFrom = 0;
    let started: { key: string; from: number } | null = null;
    let entries = 0;
    let entryFrom = 0;
    let closed = false;
    /** One line, by its indentation: 2 is a key of the file, 4 a page, 6 an object. */
    const line = (indent: number, from: number, to: number, body: () => string): void => {
      if (indent === 0) closed = body().startsWith("}") || closed;
      else if (indent === 2) {
        const said = body();
        const key = /^"([^"]+)": (.*)$/s.exec(said);
        if (key) {
          section = key[1]!;
          sectionFrom = from + 2 + Buffer.byteLength(`"${section}": `);
          // A value that ends on its own line, such as `"outlines": [],`.
          if (WHOLE.has(section) && !/^[[{]$/.test(key[2]!)) whole[section] = parse(sectionFrom, to);
        } else if (WHOLE.has(section)) whole[section] = parse(sectionFrom, to);
      } else if (section === "pages" && indent === 4) {
        if (body().startsWith("{")) started = { key: "page", from };
        else if (started) {
          const page = parse(started.from, to) as Dict;
          pages.push({ object: String(page.object), number: Number(page.pageposfrom1), contents: Array.isArray(page.contents) ? page.contents.map(String) : [], images: Array.isArray(page.images) ? page.images.length : 0 });
          started = null;
        }
      } else if (section === "qpdf" && indent === 4) {
        // The part holds two entries: the header, and the objects.
        if (body().startsWith("{")) entryFrom = from;
        else if (++entries === 1) header = parse(entryFrom, to) as Dict;
      } else if (section === "qpdf" && entries === 1 && indent === 6) {
        const key = /^"(?:obj:)?([^"]+)": \{$/.exec(body());
        if (key) started = { key: key[1]!, from: from + 6 + Buffer.byteLength(body()) - 1 };
        else if (started) {
          objects.set(started.key, [started.from, to]);
          started = null;
        }
      }
    };
    const file = await open(path, "r");
    try {
      let rest = Buffer.alloc(0);
      let offset = 0;
      for (;;) {
        const chunk = Buffer.alloc(CHUNK);
        const { bytesRead } = await file.read(chunk, 0, CHUNK, null);
        if (bytesRead === 0) break;
        const bytes = rest.length > 0 ? Buffer.concat([rest, chunk.subarray(0, bytesRead)]) : chunk.subarray(0, bytesRead);
        let from = 0;
        for (let end = bytes.indexOf(NEWLINE); end >= 0; end = bytes.indexOf(NEWLINE, from)) {
          let indent = 0;
          while (bytes[from + indent] === SPACE) indent++;
          // Deeper lines are inside an object: nothing to note.
          if (indent <= 6) {
            const start = from;
            line(indent, offset + from, offset + end, () => bytes.toString("utf8", start + indent, end));
          }
          from = end + 1;
        }
        rest = Buffer.from(bytes.subarray(from));
        offset += from;
      }
      if (rest.length > 0 && rest[0] !== SPACE && rest[0] !== QUOTE) line(0, offset, offset + rest.length, () => rest.toString("utf8"));
    } catch (error) {
      closeSync(fd);
      throw error;
    } finally {
      await file.close();
    }
    if (!closed || (complete && !objects.has("trailer"))) {
      closeSync(fd);
      return null;
    }
    return new QpdfJson(fd, objects, pages, whole, header);
  }

  get(reference: string): Dict | undefined {
    const place = this.objects.get(reference);
    if (!place) return undefined;
    return JSON.parse(readAt(this.fd, place[0], place[1] - place[0]).toString("utf8").replace(/,\s*$/, "")) as Dict;
  }

  close(): void {
    closeSync(this.fd);
  }
}
