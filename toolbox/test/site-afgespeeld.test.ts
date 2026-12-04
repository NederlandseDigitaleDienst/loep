import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// The replay on the site says its text twice: the voice, from stem/draaiboek.json, and the same text
// written out under "Wat de stem zegt" in index.html. site-proef.py --stamp writes the second from the
// first; a new voice set without that step would leave the page saying something else.
const DIR = fileURLToPath(new URL("../../site/afgespeeld/", import.meta.url));

function unescape(text: string): string {
  return text.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

test("the text under Wat de stem zegt is what the voice says, line for line", { skip: !existsSync(join(DIR, "stem/draaiboek.json")) }, () => {
  const book = JSON.parse(readFileSync(join(DIR, "stem/draaiboek.json"), "utf8")) as { lines: { spoken?: string }[] };
  const spoken = book.lines.map((line) => line.spoken).filter((line): line is string => !!line);
  const page = readFileSync(join(DIR, "index.html"), "utf8");
  const part = page.split("<!-- transcript:start -->")[1]?.split("<!-- transcript:end -->")[0];
  assert.ok(part !== undefined, "index.html has the transcript markers");
  const written = [...part.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((match) => unescape(match[1]!));
  assert.deepEqual(written, spoken, "run: uv run .github/scripts/site-proef.py --stamp site");
});
