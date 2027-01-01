/**
 * Runs the test files it is given, in the order it is given them. `node --test a b c` sorts its files
 * by name first, so a long file whose name comes late starts last, and runs on alone at the end while
 * the other workers have nothing left to do. Output and exit code are those of `node --test`.
 *
 *   node scripts/run-tests.ts <file>...
 */
import { resolve } from "node:path";
import { run } from "node:test";
import { spec } from "node:test/reporters";

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error("gebruik: node scripts/run-tests.ts <testbestand>...");
  process.exit(2);
}
// `concurrency: true` is what `node --test` does too: one file per processor, less one.
const events = run({ files: files.map((file) => resolve(file)), concurrency: true });
// Only the summary of the whole run has no file.
events.on("test:summary", (summary) => {
  if (summary.file === undefined && !summary.success) process.exitCode = 1;
});
events.compose(new spec()).pipe(process.stdout);
