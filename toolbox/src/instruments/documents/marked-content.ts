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
  let operandsFrom = -1;
  let operands: string[] = [];
  let removed = 0;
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
        } else if (word === "BDC" || word === "BMC") {
          const properties = word === "BDC" ? (operands[1] ?? "") : "";
          const mcid = /\/MCID\s+(\d+)/.exec(properties.startsWith("<<") ? properties : "");
          const inside = stack.some((open) => open.mcid !== null && !open.dropped);
          const dropped = mcid === null && inside;
          stack.push({ mcid: mcid ? Number(mcid[1]) : null, dropped });
          if (dropped) {
            cuts.push([operandsFrom >= 0 ? operandsFrom : start, at]);
            removed++;
          }
        } else if (word === "EMC") {
          if (stack.pop()?.dropped) cuts.push([start, at]);
        }
        operands = [];
        operandsFrom = -1;
        continue;
      }
    }
    if (operandsFrom < 0) operandsFrom = start;
    operands.push(content.slice(start, at));
  }
  if (cuts.length === 0) return { content, removed: 0 };
  let out = "";
  let from = 0;
  for (const [cutFrom, cutTo] of cuts) {
    out += content.slice(from, cutFrom);
    from = cutTo;
  }
  return { content: out + content.slice(from), removed };
}

/** A content stream larger than this is not taken into memory: such a stream is a drawing, not text. */
const MAX_STREAM_BYTES = 64 * 1024 * 1024;
const LOST_NL = "Koppen, links en tabellen kunnen er met minder tekst staan dan het document heeft";
const noCopy = (whyNl: string): NotMeasured => notMeasuredBecause(`of poppler tekst van tags verliest bij geneste gemarkeerde inhoud, is niet gemeten: ${whyNl}. ${LOST_NL}`);

/**
 * A copy of the PDF in which the text of every tag can be read whole, or null when nothing in it needs that or
 * qpdf is not there. A copy that could not be made leaves the text of the tags in doubt, which is said. qpdf
 * writes only the content streams of the pages to files, one each, and puts the changed ones back: pictures are
 * never unpacked, so a document of hundreds of megabytes takes no more memory than its largest content stream.
 */
export async function readableTagCopy(pdf: string, pages: readonly { contents: string[] }[], bounds: Bounds, timeoutMs: number): Promise<{ path: string; removed: number } | null | NotMeasured> {
  const prefix = join(bounds.scratch, "content");
  const listed = join(bounds.scratch, "content.json");
  const change = join(bounds.scratch, "content-change.json");
  const asked = join(bounds.scratch, "content-arguments");
  const copy = join(bounds.scratch, "marked.pdf");
  // A stream two pages share is one object, read with the nesting of the first page that has it.
  const streams = [...new Set(pages.flatMap((page) => page.contents))];
  const why = (ran: BoundedResult): string => (ran.stopped ? `qpdf is gestopt, omdat ${stoppedNl(ran.stopped)}` : "qpdf schreef geen kopie van het bestand");
  if (streams.length === 0) return null;
  try {
    await writeFile(asked, ["--json=2", "--json-key=qpdf", "--json-stream-data=file", `--json-stream-prefix=${prefix}`, "--decode-level=generalized", ...streams.map((stream) => `--json-object=${stream.replace(/^(\d+) (\d+) R$/, "$1,$2")}`)].join("\n"));
    const made = await bounds.run("qpdf", [`@${asked}`, pdf, listed], timeoutMs);
    if (!made.found) return null;
    const objects = made.stopped === null && existsSync(listed) ? await QpdfJson.open(listed, false) : null;
    if (!objects) return noCopy(why(made));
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
      await writeFile(change, JSON.stringify({ version: 2, parameters: { decodelevel: "generalized" }, qpdf: [objects.header, changed] }));
    } finally {
      objects.close();
    }
    // qpdf ends with 3 on a warning, and still writes the file.
    const put = await bounds.run("qpdf", [pdf, `--update-from-json=${change}`, copy], timeoutMs);
    if (put.stopped !== null || !existsSync(copy)) return noCopy(why(put));
    return { path: copy, removed };
  } finally {
    for (const name of await readdir(bounds.scratch)) if (name.startsWith("content")) await rm(join(bounds.scratch, name), { force: true });
  }
}
