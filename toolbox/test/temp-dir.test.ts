import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// Tests once left tens of thousands of folders in the temporary folder of the system (#792). Every test makes
// its folders with tempDir from temp-dir.ts, which removes them when the test file ends; these tests hold that.

const TEST = fileURLToPath(new URL(".", import.meta.url));
const HELPER = join(TEST, "temp-dir.ts");

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : sources(path);
    return entry.name.endsWith(".ts") && path !== HELPER ? [path] : [];
  });
}

test("a folder from tempDir is gone when the test file ends, also when it throws", () => {
  const script = `import { writeFileSync } from "node:fs";
import { tempDir } from ${JSON.stringify(HELPER)};
const dir = tempDir("temp-dir-test-");
writeFileSync(dir + "/a.txt", "a");
process.stdout.write(dir);
throw new Error("a failing test");`;
  let dir = "";
  try {
    execFileSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch (error) {
    dir = String((error as { stdout: string }).stdout);
  }
  assert.ok(dir.includes("temp-dir-test-"), "the script printed its folder");
  assert.equal(existsSync(dir), false);
});

test("no test makes a folder in the temporary folder of the system without tempDir", () => {
  // A folder of its own, or a file straight in the temporary folder through TMPDIR.
  const own = /\bmkdtemp(?:Sync)?\([^\n]*tmpdir\(\)|process\.env\.TMPDIR|process\.env\["TMPDIR"\]/;
  const offenders = sources(TEST).filter((path) => own.test(readFileSync(path, "utf8"))).map((path) => relative(TEST, path));
  assert.deepEqual(offenders, [], "use tempDir from test/temp-dir.ts: it removes the folder when the test file ends");
});
