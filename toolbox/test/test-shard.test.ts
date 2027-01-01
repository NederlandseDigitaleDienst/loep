import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { globSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { light, parseHeavy, shard } from "../scripts/test-shard.ts";
import { tempDir } from "./temp-dir.ts";

const TOOLBOX = join(import.meta.dirname, "..");

test("the parts of the tests hold every test file exactly once, also one without a measured duration", () => {
  const files = globSync("test/**/*.test.ts", { cwd: TOOLBOX }).sort();
  const durations = JSON.parse(readFileSync(join(TOOLBOX, "test", "durations.json"), "utf8")) as Record<string, number>;
  for (const total of [1, 3, 4, 5]) {
    const parts = shard([...files, "test/new.test.ts"], durations, total);
    assert.equal(parts.length, total);
    assert.deepEqual(parts.flat().sort(), [...files, "test/new.test.ts"].sort());
  }
});

test("the parts are shared out on duration: the longest file first, each next one to the part with the least time", () => {
  const durations = { "a.test.ts": 9, "b.test.ts": 5, "c.test.ts": 3, "d.test.ts": 1 };
  assert.deepEqual(shard(Object.keys(durations).reverse(), durations, 2), [["a.test.ts"], ["b.test.ts", "c.test.ts", "d.test.ts"]]);
  // Within a part too: the order in which its files start.
  assert.deepEqual(shard(["a.test.ts", "b.test.ts", "c.test.ts"], { "a.test.ts": 1, "b.test.ts": 3, "c.test.ts": 9 }, 1), [["c.test.ts", "b.test.ts", "a.test.ts"]]);
  // Without durations every file counts the same, and the parts differ by at most one file.
  assert.deepEqual(shard(["x.test.ts", "y.test.ts", "z.test.ts"], {}, 2).map((part) => part.length).sort(), [1, 2]);
});

test("every test file is either on the heavy list or in the quick set, and the heavy list names only files that exist", () => {
  const files = globSync("test/**/*.test.ts", { cwd: TOOLBOX }).sort();
  const heavy = parseHeavy(readFileSync(join(TOOLBOX, "test", "heavy-tests.txt"), "utf8"));
  const missing = heavy.filter((file) => !files.includes(file));
  assert.deepEqual(missing, [], `test/heavy-tests.txt names files that do not exist: ${missing.join(", ")}`);
  assert.equal(new Set(heavy).size, heavy.length, "test/heavy-tests.txt names a file twice");
  const quick = light(files, heavy);
  assert.deepEqual([...quick, ...heavy].sort(), files);
  // The quick set is the default: a new file lands there, not on the heavy list.
  assert.ok(light([...files, "test/new.test.ts"], heavy).includes("test/new.test.ts"));
});

test("the heavy list reads one path per line and skips comments and empty lines", () => {
  assert.deepEqual(parseHeavy("# browser\ntest/a.test.ts\n\n  test/b.test.ts  # veraPDF\n"), ["test/a.test.ts", "test/b.test.ts"]);
  assert.deepEqual(light(["test/c.test.ts", "test/a.test.ts", "test/b.test.ts"], ["test/a.test.ts"]), ["test/b.test.ts", "test/c.test.ts"]);
});

test("the files of a part run in the order given, and one that fails, breaks or is missing fails the part", () => {
  const dir = tempDir("loep-run-tests-");
  const file = (name: string, text: string): string => {
    writeFileSync(join(dir, name), text);
    return join(dir, name);
  };
  // Without the variable of the test runner around this test, or the runner inside skips every file.
  const { NODE_TEST_CONTEXT: _, ...env } = process.env;
  const runFiles = (...files: string[]) => spawnSync(process.execPath, [join(TOOLBOX, "scripts", "run-tests.ts"), ...files], { encoding: "utf8", env });
  const a = file("a.test.mjs", 'import { test } from "node:test"; test("first by name", () => {});');
  const z = file("z.test.mjs", 'import { test } from "node:test"; test("last by name", () => {});');
  const good = runFiles(z, a);
  assert.equal(good.status, 0, good.stdout + good.stderr);
  assert.match(good.stdout, /last by name[^]*first by name[^]*pass 2/);
  const fails = runFiles(file("f.test.mjs", 'import { test } from "node:test"; test("fails", () => { throw new Error("no"); });'), a);
  assert.equal(fails.status, 1);
  assert.match(fails.stdout, /first by name[^]*failing tests/);
  assert.equal(runFiles(a, file("b.test.mjs", "throw new Error('broken');")).status, 1);
  assert.equal(runFiles(a, join(dir, "missing.test.mjs")).status, 1);
  assert.equal(runFiles().status, 2);
});
