import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { render } from "../src/commands/render.ts";
import { writeEvaluation } from "../src/commands/sign.ts";
import { checkSeal, seal } from "../src/commands/verify.ts";
import { canonicalJson, sha256 } from "../src/lib/canonical.ts";
import { writeManifest } from "../src/lib/manifest.ts";
import { Images, ObservationLog } from "../src/session/observations.ts";
import { exampleEvaluation } from "./fixtures/example-evaluation.ts";

/** A run with a step in its manifest and one piece of evidence, as a measured run has when evaluate runs. */
function run(): string {
  const dir = mkdtempSync(join(tmpdir(), "seal-again-"));
  mkdirSync(join(dir, "pages", "start"), { recursive: true });
  writeFileSync(join(dir, "pages", "start", "facts.json"), canonicalJson({ title: "Start" }));
  return dir;
}

const sealedFiles = (dir: string): string[] => Object.keys((JSON.parse(readFileSync(join(dir, "evidence-index.json"), "utf8")) as { files: Record<string, string> }).files);
const toolboxCli = join(import.meta.dirname, "..", "src", "cli.ts");
function runCli(...args: string[]): { status: number | null; stderr: string } {
  const result = spawnSync(process.execPath, [toolboxCli, ...args], { encoding: "utf8" });
  return { status: result.status, stderr: String(result.stderr ?? "") };
}

test("a report made again after the seal leaves the seal whole, because the report is a derivative outside it", async () => {
  const dir = run();
  await writeManifest(dir, { command: "evaluate" });
  await writeEvaluation(join(dir, "evaluation.json"), exampleEvaluation());
  const first = await render(dir);
  assert.equal(first.markdown, join(dir, "report", "rapport.md"));
  await seal(dir);
  assert.deepEqual((await checkSeal(dir))!.problems, []);
  assert.ok(!sealedFiles(dir).includes("report/rapport.md"), "the concept report is not sealed");

  // Making the report again touches nothing that was sealed.
  const again = await render(dir);
  assert.equal(again.markdown, first.markdown);
  const check = (await checkSeal(dir))!;
  assert.deepEqual(check.problems, []);
  assert.ok(check.outside.includes("report/rapport.md"), "the report is named as outside the seal");
});

test("a writer that lands under the seal is refused in a sealed run", async () => {
  const dir = run();
  await writeManifest(dir, { command: "evaluate" });
  await seal(dir);

  // A step in the manifest, and a session that writes an observation or a picture, would change the evidence.
  await assert.rejects(writeManifest(dir, { command: "documents" }), /deze run is verzegeld, en manifest\.json valt onder het zegel/);
  const log = new ObservationLog(dir, "regie-chat2");
  await assert.rejects(log.write({ nr: 1 } as never), /deze run is verzegeld, en observations\/regie-chat2\/0001\.json valt onder het zegel/);
  const images = new Images(dir, "observations/regie-chat2/0002");
  assert.throws(() => images.image(), /deze run is verzegeld/);

  // Nothing of those attempts is in the run.
  assert.deepEqual((await checkSeal(dir))!.problems, []);
});

test("a run touched after its seal is not sealed again in silence", async () => {
  const dir = run();
  await writeManifest(dir, { command: "evaluate" });
  const first = await seal(dir);
  writeFileSync(join(dir, "pages", "start", "later.json"), "{}\n");

  // Without a note it refuses, and says what changed. A note of only spaces is no note.
  await assert.rejects(seal(dir), /na het zegel veranderd: niet in het zegel: pages\/start\/later\.json/);
  await assert.rejects(seal(dir, { again: "   " }), /na het zegel veranderd/);
  // With a note it seals again, and what was touched and when stays in the seal.
  const again = await seal(dir, { again: "een pagina werd later nog gemeten" });
  assert.equal(again.resealed?.note, "een pagina werd later nog gemeten");
  assert.deepEqual(again.resealed?.changes, ["niet in het zegel: pages/start/later.json"]);
  assert.equal(again.resealed?.from, first.sha256);
  assert.deepEqual((await checkSeal(dir))!.problems, []);
  assert.deepEqual((await checkSeal(dir))!.resealed.map((entry) => entry.note), ["een pagina werd later nog gemeten"]);

  // A run that still matches its seal takes no note: there was nothing to approve.
  await assert.rejects(seal(dir, { again: "niets veranderd" }), /klopt nog met haar zegel/);
});

test("a seal that still names the concept report keeps holding when the report is made again", async () => {
  const dir = run();
  await writeManifest(dir, { command: "evaluate" });
  await writeEvaluation(join(dir, "evaluation.json"), exampleEvaluation());
  await render(dir);
  await seal(dir);

  // An index from before the report stood outside the seal: it names the report and its hash.
  const index = JSON.parse(readFileSync(join(dir, "evidence-index.json"), "utf8")) as { files: Record<string, string> };
  index.files["report/rapport.md"] = sha256(readFileSync(join(dir, "report", "rapport.md")));
  writeFileSync(join(dir, "evidence-index.json"), canonicalJson(index));
  writeFileSync(join(dir, "report", "rapport.md"), "# een nieuw concept\n");

  const check = (await checkSeal(dir))!;
  assert.deepEqual(check.problems, [], "a report made again is not a change of the evidence");
  assert.ok(check.outside.includes("report/rapport.md"), "the report is named as outside the seal");
});

test("a run that an answer took out of its seal can be finished, and still needs a note", async () => {
  const dir = run();
  await writeManifest(dir, { command: "evaluate" });
  await seal(dir);

  // The answer of a person lands after the seal: the run no longer matches it, so it is not sealed anymore.
  mkdirSync(join(dir, "antwoorden"), { recursive: true });
  writeFileSync(join(dir, "antwoorden", "1.4.3.json"), "{}\n");
  // The step that finishes the run after the answer may go on: it is not sealed while it differs.
  await writeManifest(dir, { command: "evaluate" });

  // The seal that follows names the answer and the step; without that note it refuses.
  await assert.rejects(seal(dir), /na het zegel veranderd: .*niet in het zegel: antwoorden\/1\.4\.3\.json/);
  await seal(dir, { again: "een persoon beantwoordde een open punt op criterium 1.4.3" });
  assert.deepEqual((await checkSeal(dir))!.problems, []);
});

test("a measuring step is refused by the command itself, also after an answer took the run out of its seal", async () => {
  const dir = run();
  await writeManifest(dir, { command: "evaluate" });
  await seal(dir);

  const refused = runCli("documents", "--run", dir);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /geweigerd: deze run is verzegeld, en documents valt onder het zegel/);
  // A check writes its stamp under the seal too.
  const check = runCli("check-merge", "--run", dir);
  assert.match(check.stderr, /geweigerd: deze run is verzegeld, en check-merge valt onder het zegel/);

  // An answer takes the run out of its seal. documents measures the site again and has no part in
  // finishing the run, so it stays refused; evaluate is the step that finishes it and may go on.
  mkdirSync(join(dir, "antwoorden"), { recursive: true });
  writeFileSync(join(dir, "antwoorden", "1.4.3.json"), "{}\n");
  const still = runCli("documents", "--run", dir);
  assert.match(still.stderr, /geweigerd: deze run is verzegeld, en documents valt onder het zegel/);
  const stillCheck = runCli("check-merge", "--run", dir);
  assert.match(stillCheck.stderr, /geweigerd: deze run is verzegeld, en check-merge valt onder het zegel/);
  const evaluate = runCli("evaluate", "--run", dir);
  assert.doesNotMatch(evaluate.stderr, /valt onder het zegel/, "the step that finishes a changed run may go on");
  const summarize = runCli("summarize", "--run", dir);
  assert.doesNotMatch(summarize.stderr, /valt onder het zegel/, "the summary that the answer made stale may be written again");

  // A note belongs to a new seal, not to opening the seal: saying both is refused, not ignored.
  const both = runCli("seal", "--run", dir, "--open", "--again", "nog een aantekening");
  assert.match(both.stderr, /Kies een van beide/);
});
