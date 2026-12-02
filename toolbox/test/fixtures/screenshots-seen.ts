import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PNG } from "pngjs";
import { CODE_LENGTH, cellSize } from "../../src/lib/view-code.ts";
import { DIGITS } from "../../src/session/marks.ts";
import { viewAnswer } from "../../src/session/view-command.ts";

/** What a judge sees in the band of a copy from `view`: the digits, read back from the pixels as an eye would, cell by cell. */
export function readCode(copy: Buffer, originalHeight: number): string {
  const png = PNG.sync.read(copy);
  const cell = cellSize(png.width, originalHeight);
  const dark = (x: number, y: number): boolean => png.data[(y * png.width + x) * 4]! < 128;
  let code = "";
  for (let index = 0; index < CODE_LENGTH; index++) {
    const bits = Array.from({ length: 7 }, (_, row) => Array.from({ length: 5 }, (_, column) => (dark((2 + index * 6 + column) * cell + (cell >> 1), (2 + row) * cell + (cell >> 1)) ? "1" : "0")).join(""));
    const digit = Object.entries(DIGITS).find(([, rows]) => rows.join() === bits.join());
    assert.ok(digit, `digit ${index + 1} is one of the font`);
    code += digit[0];
  }
  return code;
}

/** The copies `view` hands out, each with the screenshot it is a copy of. */
export function copiesIn(text: string): { copy: string; image: string }[] {
  return [...text.matchAll(/^ {2}(\/\S+\.png) \(kopie van (\S+)\)$/gm)].map((match) => ({ copy: match[1]!, image: match[2]! }));
}

/** As a judge does before it hands in: open every screenshot the procedure asks for with `view`, and pass back the codes. */
export function openScreenshots(runDir: string, session: string, criterion: string): void {
  const copies = copiesIn(viewAnswer(runDir, session, [], criterion).text);
  if (copies.length === 0) return;
  viewAnswer(runDir, session, copies.map((entry) => readCode(readFileSync(entry.copy), PNG.sync.read(readFileSync(join(runDir, entry.image))).height)), criterion);
}
