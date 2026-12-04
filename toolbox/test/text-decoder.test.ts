import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { decodeWindows1252, textDecoder } from "../src/lib/text-decoder.ts";

const HIGH = "\u20ac\x81\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\x8d\u017d\x8f\x90\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\x9d\u017e\u0178";

test("windows-1252 is windows-1252 on every Node, also under the labels that mean it", () => {
  const bytes = Buffer.from(Array.from({ length: 256 }, (_, byte) => byte));
  const expected = Buffer.from(bytes).toString("latin1").replace(/[\x80-\x9f]/g, (c) => HIGH[c.charCodeAt(0) - 0x80]!);
  assert.equal(decodeWindows1252(bytes), expected);
  for (const label of ["windows-1252", "latin1", "ISO-8859-1", "us-ascii", "cp1252"]) {
    assert.equal(textDecoder(label).decode(bytes), expected, label);
    assert.equal(textDecoder(label).encoding, "windows-1252", label);
  }
  // A view into a larger buffer decodes only its own bytes.
  assert.equal(decodeWindows1252(Buffer.from([0x41, 0x80, 0x93, 0x42]).subarray(1, 3)), "€“");
  assert.equal(textDecoder("utf-8").decode(Buffer.from("Één €")), "Één €");
  assert.throws(() => textDecoder("geen-tekenset"), RangeError);
});

test("no code decodes bytes in a character set from elsewhere with the TextDecoder of Node itself", () => {
  const src = join(import.meta.dirname, "..", "src");
  const offenders = readdirSync(src, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".ts") && !file.endsWith("text-decoder.ts"))
    .flatMap((file) => [...readFileSync(join(src, file), "utf8").matchAll(/new TextDecoder\(([^)]*)\)/g)].filter(([, label]) => !/^"(utf-8|latin1)"/.test(label!)).map(([call]) => `${file}: ${call}`));
  assert.deepEqual(offenders, []);
});
