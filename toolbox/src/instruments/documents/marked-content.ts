import { existsSync } from "node:fs";
import { readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { notMeasuredBecause, type NotMeasured } from "../../lib/not-measured.ts";
import { type BoundedResult, type Bounds, startOf, stoppedNl } from "./bounds.ts";
import { type Dict, isDict, QpdfJson } from "./qpdf-json.ts";

/**
 * Poppler reads the text of a tag by its marked-content id (MCID), and ends that text at the
 * first EMC inside it, also the EMC of a marked-content sequence nested in it without an MCID
 * of its own. A generator that wraps a ligature in `/Span <</ActualText (fi)>> BDC ... EMC`
 * inside the text of a link so cuts the text of the link off at the ligature, while a
 * screen reader reads the whole word (#325). For reading the text of the tags, such nested
 * sequences are left out of a copy of the file: what they contain stays.
 */

const WHITE = new Set([0x00, 0x09, 0x0a, 0x0c, 0x0d, 0x20]);
const DELIMITERS = new Set([...("()<>[]{}/%" as string)].map((char) => char.charCodeAt(0)));

/** One operator of a content stream with its operands. */
export interface Operator {
  word: string;
  /** As they are written; a dictionary is one, and of an array each part and bracket. */
  operands: string[];
  /** Where the first operand starts, or the operator when it has none. */
  from: number;
  /** Where the operator itself starts. */
  start: number;
  /** Where the operator ends; for an inline image (BI) after its EI. */
  to: number;
}

/** The operators of a content stream in order. `content` is read as latin1, byte for byte. */
export function* operatorsOf(content: string): Generator<Operator> {
  let operandsFrom = -1;
  let operands: string[] = [];
  let at = 0;
  const length = content.length;
  const code = (index: number): number => content.charCodeAt(index);
  while (at < length) {
    const char = code(at);
    if (WHITE.has(char)) {
      at++;
      continue;
    }
    const start = at;
    if (char === 0x25 /* % */) {
      while (at < length && code(at) !== 0x0a && code(at) !== 0x0d) at++;
      continue;
    }
    if (char === 0x28 /* ( */) {
      let depth = 0;
      for (; at < length; at++) {
        const inner = code(at);
        if (inner === 0x5c /* \ */) at++;
        else if (inner === 0x28) depth++;
        else if (inner === 0x29 && --depth === 0) break;
      }
      at++;
    } else if (char === 0x3c /* < */ && code(at + 1) === 0x3c) {
      // A dictionary is one operand, with what is nested in it.
      let depth = 0;
      for (; at < length; at++) {
        if (code(at) === 0x28) {
          let strings = 0;
          for (; at < length; at++) {
            const inner = code(at);
            if (inner === 0x5c) at++;
            else if (inner === 0x28) strings++;
            else if (inner === 0x29 && --strings === 0) break;
          }
        } else if (code(at) === 0x3c && code(at + 1) === 0x3c) {
          depth++;
          at++;
        } else if (code(at) === 0x3e && code(at + 1) === 0x3e) {
          at++;
          if (--depth === 0) break;
        }
      }
      at++;
    } else if (char === 0x3c) {
      while (at < length && code(at) !== 0x3e) at++;
      at++;
    } else if (char === 0x2f /* / */) {
      at++;
      while (at < length && !WHITE.has(code(at)) && !DELIMITERS.has(code(at))) at++;
    } else if (DELIMITERS.has(char)) {
      at++;
    } else {
      while (at < length && !WHITE.has(code(at)) && !DELIMITERS.has(code(at))) at++;
      const word = content.slice(start, at);
      if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(word) && word !== "true" && word !== "false" && word !== "null") {
        if (word === "BI") {
          // An inline image: its bytes run to EI between white space and are no operators.
          const end = /\sEI(?=\s|$)/g;
          end.lastIndex = content.indexOf("ID", at) + 2;
          const found = end.exec(content);
          at = found ? found.index + found[0].length : length;
        }
        yield { word, operands, from: operandsFrom >= 0 ? operandsFrom : start, start, to: at };
        operands = [];
        operandsFrom = -1;
        continue;
      }
    }
    if (operandsFrom < 0) operandsFrom = start;
    operands.push(content.slice(start, at));
  }
}

/** The MCID in the properties of marked content, written as a dictionary; null when there is none. */
export function mcidOf(properties: string): number | null {
  const mcid = properties.startsWith("<<") ? /\/MCID\s+(\d+)/.exec(properties) : null;
  return mcid ? Number(mcid[1]) : null;
}

/** The content without the parts in `cuts`, which are in order. */
export function without(content: string, cuts: readonly [number, number][]): string {
  let out = "";
  let from = 0;
  for (const [cutFrom, cutTo] of cuts) {
    out += content.slice(from, cutFrom);
    from = cutTo;
  }
  return out + content.slice(from);
}

interface Open {
  mcid: number | null;
  /** Whether this sequence is left out: it has no MCID and stands inside one that has. */
  dropped: boolean;
}

/** The nesting of marked content, carried from one content stream of a page to the next. */
export type MarkedStack = Open[];

/**
 * The content stream with every marked-content sequence that has no MCID and stands inside one
 * that has, taken out: its BDC or BMC with the operands, and its EMC. Text and drawing stay
 * as they were. `content` is read as latin1, byte for byte.
 */
export function flattenNestedMarkedContent(content: string, stack: MarkedStack = []): { content: string; removed: number } {
  const cuts: [number, number][] = [];
  let removed = 0;
  for (const { word, operands, from, start, to } of operatorsOf(content)) {
    if (word === "BDC" || word === "BMC") {
      const mcid = word === "BDC" ? mcidOf(operands.at(-1) ?? "") : null;
      const dropped = mcid === null && stack.some((open) => open.mcid !== null && !open.dropped);
      stack.push({ mcid, dropped });
      if (dropped) {
        cuts.push([from, to]);
        removed++;
      }
    } else if (word === "EMC" && stack.pop()?.dropped) cuts.push([start, to]);
  }
  return { content: cuts.length === 0 ? content : without(content, cuts), removed };
}

/** A content stream larger than this is not taken into memory: such a stream is a drawing, not text. */
export const MAX_STREAM_BYTES = 64 * 1024 * 1024;
const LOST_NL = "Koppen, links en tabellen kunnen er met minder tekst staan dan het document heeft";
const noCopy = (whyNl: string): NotMeasured => notMeasuredBecause(`of poppler tekst van tags verliest bij geneste gemarkeerde inhoud, is niet gemeten: ${whyNl}. ${LOST_NL}`);

/** Let qpdf write these content streams to files in the scratch directory, one each, with the JSON that says which file is whose. */
export async function unpackStreams(pdf: string, streams: readonly string[], name: string, bounds: Bounds, timeoutMs: number): Promise<{ ran: BoundedResult; objects: QpdfJson | null }> {
  const listed = join(bounds.scratch, `${name}.json`);
  const asked = join(bounds.scratch, `${name}-arguments`);
  await writeFile(asked, ["--json=2", "--json-key=qpdf", "--json-stream-data=file", `--json-stream-prefix=${join(bounds.scratch, name)}`, "--decode-level=generalized", ...streams.map((stream) => `--json-object=${stream.replace(/^(\d+) (\d+) R$/, "$1,$2")}`)].join("\n"));
  const ran = await bounds.run("qpdf", [`@${asked}`, pdf, listed], timeoutMs);
  return { ran, objects: ran.stopped === null && existsSync(listed) ? await QpdfJson.open(listed, false) : null };
}

/** Let qpdf write a copy of the PDF with these streams changed. */
export async function copyWithStreams(pdf: string, header: Dict, changed: Dict, name: string, copy: string, bounds: Bounds, timeoutMs: number): Promise<{ ran: BoundedResult; made: boolean }> {
  const change = join(bounds.scratch, `${name}-change.json`);
  await writeFile(change, JSON.stringify({ version: 2, parameters: { decodelevel: "generalized" }, qpdf: [header, changed] }));
  // qpdf ends with 3 on a warning, and still writes the file.
  const ran = await bounds.run("qpdf", [pdf, `--update-from-json=${change}`, copy], timeoutMs);
  return { ran, made: ran.stopped === null && existsSync(copy) };
}

/** Remove what `unpackStreams` and `copyWithStreams` wrote under this name. */
export async function removeUnpacked(name: string, bounds: Bounds): Promise<void> {
  for (const file of await readdir(bounds.scratch)) if (file.startsWith(name)) await rm(join(bounds.scratch, file), { force: true });
}

/** Why qpdf gave no answer, for after a colon. */
export const qpdfFailedNl = (ran: BoundedResult): string => (ran.stopped ? `qpdf is gestopt, omdat ${stoppedNl(ran.stopped)}` : "qpdf schreef geen kopie van het bestand");

/**
 * A copy of the PDF in which the text of every tag can be read whole, or null when nothing in it needs that or
 * qpdf is not there. A copy that could not be made leaves the text of the tags in doubt, which is said. qpdf
 * writes only the content streams of the pages to files, one each, and puts the changed ones back: pictures are
 * never unpacked, so a document of hundreds of megabytes takes no more memory than its largest content stream.
 */
export async function readableTagCopy(pdf: string, pages: readonly { contents: string[] }[], bounds: Bounds, timeoutMs: number): Promise<{ path: string; removed: number } | null | NotMeasured> {
  const copy = join(bounds.scratch, "marked.pdf");
  // A stream two pages share is one object, read with the nesting of the first page that has it.
  const streams = [...new Set(pages.flatMap((page) => page.contents))];
  if (streams.length === 0) return null;
  try {
    const { ran, objects } = await unpackStreams(pdf, streams, "content", bounds, timeoutMs);
    if (!ran.found) return null;
    if (!objects) return noCopy(qpdfFailedNl(ran));
    const changed: Dict = {};
    let removed = 0;
    let tooLarge = 0;
    try {
      const done = new Set<string>();
      for (const page of pages) {
        const stack: MarkedStack = [];
        for (const reference of page.contents) {
          if (done.has(reference)) continue;
          done.add(reference);
          const stream = objects.get(reference)?.stream;
          const from = isDict(stream) && typeof stream.datafile === "string" ? stream.datafile : null;
          if (!isDict(stream) || from === null) continue;
          const { bytes, cut } = await startOf(from, MAX_STREAM_BYTES);
          if (cut) {
            tooLarge++;
            continue;
          }
          const flattened = flattenNestedMarkedContent(bytes.toString("latin1"), stack);
          if (flattened.removed === 0 && flattened.content.length === bytes.length) continue;
          await writeFile(from, flattened.content, "latin1");
          removed += flattened.removed;
          changed[`obj:${reference}`] = { stream };
        }
      }
      if (tooLarge > 0) return noCopy(`${tooLarge === 1 ? "de inhoud van een pagina is" : `de inhoud van ${tooLarge} pagina's is`} groter dan ${MAX_STREAM_BYTES / 1024 / 1024} MB`);
      if (Object.keys(changed).length === 0) return null;
    } finally {
      objects.close();
    }
    const put = await copyWithStreams(pdf, objects.header, changed, "content", copy, bounds, timeoutMs);
    if (!put.made) return noCopy(qpdfFailedNl(put.ran));
    return { path: copy, removed };
  } finally {
    await removeUnpacked("content", bounds);
  }
}
