import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { FONT, MARGIN, SCALE, STEP } from "../../src/harness/picture.ts";

/*
 * The eyes of a fake agent: it reads the number out of the pixels of the picture that its question names,
 * and prints it. A fake that skips this does not see, as a model without images.
 *
 *   node see.ts <the arguments of the agent>
 */

/** For a script of a fake agent: what it sees, in the place of an answer. */
export const SEE = `$('${process.execPath}' '${import.meta.filename}' "$@")`;

export function numberIn(png: Buffer): string {
  const width = png.readUInt32BE(16);
  const data: Buffer[] = [];
  for (let at = 8; at < png.length; at += 12 + png.readUInt32BE(at)) {
    if (png.toString("latin1", at + 4, at + 8) === "IDAT") data.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)));
  }
  const pixels = inflateSync(Buffer.concat(data));
  const black = (column: number, row: number): boolean => pixels[(row * SCALE + 1) * (width + 1) + 1 + column * SCALE + 1] === 0;
  let number = "";
  for (let left = MARGIN; (left + 5) * SCALE <= width; left += STEP) {
    const drawn = Array.from({ length: 7 }, (_, row) => Array.from({ length: 5 }, (__, column) => (black(left + column, MARGIN + row) ? "1" : "0")).join(""));
    number += Object.keys(FONT).find((digit) => FONT[digit]!.join() === drawn.join()) ?? "?";
  }
  return number;
}

if (process.argv[1] === import.meta.filename) {
  const path = /(\/\S+\.png)/.exec(process.argv.slice(2).join(" "))?.[1];
  process.stdout.write(path === undefined ? "geen beeld" : numberIn(readFileSync(path)));
}
