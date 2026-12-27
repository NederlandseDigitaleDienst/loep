import assert from "node:assert/strict";
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { openings, outsideTheLayer } from "../scripts/page-layer.ts";
import { inSources } from "../scripts/source-files.ts";
import { tempDir } from "./temp-dir.ts";

/** The check in `just check` that refuses a page opened outside the layer (#179). */

const SOURCE = `
interface Page { goto(url: string): Promise<void>; close(): Promise<void> }
interface Context { newPage(): Promise<Page> }
declare const browser: { newContext(): Promise<Context> };
declare function newContext(from: typeof browser): Promise<Context>;
export async function visit(url: string) {
  const own = await browser.newContext();
  const other = await newContext(browser);
  const page = await own.newPage();
  await page.goto(url);
  // page.goto(url) in a comment, and "page.goto(url)" in a text, open nothing
  return [other, "page.goto(url)", page.close()];
}
`;

test("the check finds every page opened outside the layer, and holds the list of exceptions to what is there", () => {
  const dir = realpathSync(tempDir("loep-page-layer-"));
  try {
    mkdirSync(join(dir, "src", "browser"), { recursive: true });
    writeFileSync(join(dir, "src", "visit.ts"), SOURCE);
    writeFileSync(join(dir, "src", "browser", "open.ts"), SOURCE);
    writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({ compilerOptions: { target: "es2023", module: "nodenext", strict: true, noEmit: true, types: [] }, include: ["src"] }));
    const found = inSources(openings, join(dir, "src"), join(dir, "tsconfig.json"), dir);
    assert.deepEqual(found.map(({ file, line, call }) => `${file}:${line} ${call}`), ["src/visit.ts:7 newContext", "src/visit.ts:8 newContext", "src/visit.ts:9 newPage", "src/visit.ts:10 goto"], "the layer itself may open pages");
    const allowed = (call: string, count: number) => ({ file: "src/visit.ts", call, count, reason: "test" });
    assert.deepEqual(outsideTheLayer(found, [allowed("newContext", 2), allowed("newPage", 1), allowed("goto", 1)]), []);
    const problems = outsideTheLayer(found, [allowed("newContext", 1), allowed("newPage", 1), allowed("goto", 2)]);
    assert.deepEqual(problems.filter((line) => !line.startsWith("  ")), ["src/visit.ts newContext: 2, and the list of exceptions has 1", "src/visit.ts goto: 1, and the list of exceptions has 2"]);
    assert.match(problems[1]!, /src\/visit\.ts:7 {2}const own/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
