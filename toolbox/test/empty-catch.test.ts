import assert from "node:assert/strict";
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { emptyCatches, tooMany } from "../scripts/empty-catch.ts";
import { inSources } from "../scripts/source-files.ts";
import { tempDir } from "./temp-dir.ts";

/** The check in `just check` that refuses a failure turned into an empty outcome (#180). */

const SOURCE = `
declare function read<T>(): Promise<T>;
export async function places() {
  const list = await read<string[]>().catch(() => []); // R1
  const cast = await read<string[]>().catch(() => [] as string[]); // R2
  const flag = await read<boolean>().catch((): boolean => { return false; }); // R3
  const both = await read<{ a: null; b: number }>().catch(() => ({ a: null, b: 0 })); // R4
  const second = await read<string>().then((text) => text, () => ""); // R5
  const all = await Promise.all([1].map(() => read<number>().catch(() => 0))); // R6
  const said = await read<string[]>().catch(() => []); // empty: the caller asks again
  // empty: an element that is gone has no text
  const above = await read<string>().catch(() => "");
  await read<void>().catch(() => null);
  void read<void>().catch(() => false);
  const worked = await read<void>().then(() => true).catch(() => false);
  const reason = await read<string>().catch((error: Error) => error.message);
  const ignored = await read<string>().catch(() => undefined);
  return [list, cast, flag, both, second, all, said, above, worked, reason, ignored];
}
`;

test("the check finds every failure that becomes empty, and leaves what says why or is not used", () => {
  const dir = realpathSync(tempDir("loep-empty-catch-"));
  try {
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src", "places.ts"), SOURCE);
    writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({ compilerOptions: { target: "es2023", module: "nodenext", strict: true, noEmit: true, types: [] }, include: ["src"] }));
    const found = inSources(emptyCatches, join(dir, "src"), join(dir, "tsconfig.json"), dir);
    assert.deepEqual(found.map((entry) => /R\d/.exec(entry.text)?.[0] ?? entry.text), ["R1", "R2", "R3", "R4", "R5", "R6"]);
    assert.deepEqual(tooMany(found, { "src/places.ts": 6 }), []);
    const problems = tooMany(found, { "src/places.ts": 5 });
    assert.equal(problems[0], "src/places.ts: 6, at most 5");
    assert.match(problems[1]!, /src\/places\.ts:4 {2}const list/);
    assert.equal(tooMany(found, {}).length, 7, "a file without a count may have none");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
