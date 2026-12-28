import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { inflateSync } from "node:zlib";
import { FONT, MARGIN, SCALE, STEP } from "../../src/harness/picture.ts";

/*
 * The eyes of a fake agent: it reads the number out of the pixels of the picture that its question names,
 * and prints it. A fake that skips this does not see, as a model without images.
 *
 *   node see.ts <the arguments of the agent>
 */

/** This file as an agent behind the fence can start it: the folder with the tests is closed to it, and in node_modules Node takes no types. */
function forTheFence(): string {
  const root = join(import.meta.dirname, "..", "..");
  const dir = join(root, "node_modules", ".loep-test");
  const path = join(dir, "see.mjs");
  const text = stripTypeScriptTypes(readFileSync(import.meta.filename, "utf8")).replace("../../src/harness/picture.ts", pathToFileURL(join(root, "src", "harness", "picture.ts")).href);
  mkdirSync(dir, { recursive: true });
  // In one go: test files run beside each other, and an agent of another one can be reading it.
  writeFileSync(`${path}.${String(process.pid)}`, text);
  renameSync(`${path}.${String(process.pid)}`, path);
  return path;
}

/** For a script of a fake agent: what it sees, in the place of an answer. */
export const SEE = process.argv[1] === import.meta.filename ? "" : `$('${process.execPath}' '${forTheFence()}' "$@")`;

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
