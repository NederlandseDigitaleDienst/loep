import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { checkSeal, seal } from "../src/commands/verify.ts";
import { writeEvaluation } from "../src/commands/sign.ts";
import { writeManifest } from "../src/lib/manifest.ts";
import { exampleEvaluation } from "./fixtures/example-evaluation.ts";
import { AGENTS_LOG, readJudgedOn, recordJudgedOn } from "../src/lib/judged-on.ts";

/*
 * What the walks and verdicts of a run were made with (#794). The report rests on it, so what is not known
 * may never read as known.
 */

const VLAM = { agent: "opencode", model: "vlam/een-model" };
const OPUS = { agent: "claude", model: "opus" };

/** A run folder that is removed after the test. */
function runFolder(context: TestContext): string {
  const run = mkdtempSync(join(tmpdir(), "judged-on-"));
  context.after(() => rmSync(run, { recursive: true, force: true }));
  return run;
}

test("each combination is there once, so starting the same waves again changes nothing", (context) => {
  const run = runFolder(context);
  assert.equal(readJudgedOn(run), null);
  recordJudgedOn(run, VLAM);
  const before = readFileSync(join(run, AGENTS_LOG), "utf8");
  recordJudgedOn(run, VLAM);
  assert.equal(readFileSync(join(run, AGENTS_LOG), "utf8"), before);
  recordJudgedOn(run, OPUS);
  assert.deepEqual(readJudgedOn(run), [VLAM, OPUS]);
  // Two waves at the same moment can both add the same line.
  writeFileSync(join(run, AGENTS_LOG), before + before);
  assert.deepEqual(readJudgedOn(run), [VLAM]);
});

test("walks or verdicts from before this was kept make the whole unknown", (context) => {
  for (const name of ["rondgang", "verdicts"]) {
    const run = runFolder(context);
    mkdirSync(join(run, name, "final"), { recursive: true });
    recordJudgedOn(run, VLAM);
    assert.deepEqual(readJudgedOn(run), [VLAM], "an empty folder is no work");

    const older = runFolder(context);
    mkdirSync(join(older, name, "final"), { recursive: true });
    writeFileSync(join(older, name, "final", "1.1.1.json"), "{}");
    recordJudgedOn(older, VLAM);
    assert.equal(readJudgedOn(older), null, name);
    recordJudgedOn(older, OPUS);
    assert.equal(readJudgedOn(older), null, name);
  }
});

test("work that was made after the first line is known", (context) => {
  const run = runFolder(context);
  recordJudgedOn(run, VLAM);
  mkdirSync(join(run, "verdicts"));
  writeFileSync(join(run, "verdicts", "1.1.1.json"), "{}");
  recordJudgedOn(run, OPUS);
  assert.deepEqual(readJudgedOn(run), [VLAM, OPUS]);
});

test("a line loep did not write makes the whole unknown, also after more lines", (context) => {
  for (const line of ["{kapot", "{}", "[]", "null", '{"agent":"claude"}', '{"agent":"claude","model":""}', '{"agent":null,"model":"opus"}']) {
    const run = runFolder(context);
    writeFileSync(join(run, AGENTS_LOG), `${JSON.stringify(VLAM)}\n${line}\n`);
    assert.equal(readJudgedOn(run), null, line);
    recordJudgedOn(run, OPUS);
    assert.equal(readJudgedOn(run), null, line);
  }
});

test("a run that is not there gets no file", () => {
  recordJudgedOn("/bestaat/niet", VLAM);
  assert.equal(readJudgedOn("/bestaat/niet"), null);
});

test("the file lies under the seal", async (context) => {
  const run = runFolder(context);
  recordJudgedOn(run, OPUS);
  await writeEvaluation(join(run, "evaluation.json"), exampleEvaluation());
  await writeManifest(run, { command: "evaluate" });
  await seal(run);
  const before = JSON.stringify(await checkSeal(run));
  assert.doesNotMatch(before, /agents\.jsonl/);
  writeFileSync(join(run, AGENTS_LOG), `${JSON.stringify(VLAM)}\n`);
  assert.match(JSON.stringify(await checkSeal(run)), /agents\.jsonl/);
});
