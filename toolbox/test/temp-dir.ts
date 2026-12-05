import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * The folders this test file made with `tempDir`, removed when its process ends (#792). Every test file runs in its
 * own process, so a folder lives as long as the tests in that file and no longer, also when a test fails or forgets
 * its own `rmSync`. Leftover folders from tests once filled the temporary folder with tens of thousands of entries.
 */
const made: string[] = [];

process.on("exit", () => {
  for (const dir of made) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // A folder a test left closed, or one a process it started still writes in. A throw here would fail the
      // whole file after its tests passed; a folder that stays behind is the lesser harm.
    }
  }
});

/** A new empty folder in the temporary folder of the system, removed when the test file ends. */
export function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
}
