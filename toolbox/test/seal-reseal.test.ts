import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { render } from "../src/commands/render.ts";
import { sign, writeEvaluation } from "../src/commands/sign.ts";
import { checkSeal, seal } from "../src/commands/verify.ts";
import { canonicalJson, sha256 } from "../src/lib/canonical.ts";
import { writeManifest } from "../src/lib/manifest.ts";
import { Images, ObservationLog } from "../src/session/observations.ts";
import { ObservationSigner } from "../src/session/provenance.ts";
import { exampleEvaluation } from "./fixtures/example-evaluation.ts";
import { typesSeal } from "./fixtures/terminal.ts";
import { tempDir } from "./temp-dir.ts";

/** A run with a step in its manifest and one piece of evidence, as a measured run has when evaluate runs. */
function run(): string {
  const dir = tempDir("seal-again-");
  mkdirSync(join(dir, "pages", "start"), { recursive: true });
  writeFileSync(join(dir, "pages", "start", "facts.json"), canonicalJson({ title: "Start" }));
  return dir;
}

const sealedFiles = (dir: string): string[] => Object.keys((JSON.parse(readFileSync(join(dir, "evidence-index.json"), "utf8")) as { files: Record<string, string> }).files);
const toolboxCli = join(import.meta.dirname, "..", "src", "cli.ts");
function runCli(...args: string[]): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [toolboxCli, ...args], { encoding: "utf8" });
  return { status: result.status, stdout: String(result.stdout ?? ""), stderr: String(result.stderr ?? "") };
}

const SIGNER = { name: "Een ondertekenaar", role: "Directeur", organisation: "Gemeente Voorbeeld", checkedNl: null, terminal: typesSeal() };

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
  const signer = ObservationSigner.open(dir, null);
  await seal(dir);

  // A step in the manifest, and a session that writes an observation or a picture, would change the evidence.
  await assert.rejects(writeManifest(dir, { command: "documents" }), /deze run is verzegeld, en manifest\.json valt onder het zegel/);
  const log = new ObservationLog(dir, "regie-chat2", signer);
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

  // An answer takes the run out of its seal. documents measures the site again and has no part in
  // finishing the run, so it stays refused; evaluate is the step that finishes it and may go on.
  mkdirSync(join(dir, "antwoorden"), { recursive: true });
  writeFileSync(join(dir, "antwoorden", "1.4.3.json"), "{}\n");
  const still = runCli("documents", "--run", dir);
  assert.match(still.stderr, /geweigerd: deze run is verzegeld, en documents valt onder het zegel/);
  const evaluate = runCli("evaluate", "--run", dir);
  assert.doesNotMatch(evaluate.stderr, /valt onder het zegel/, "the step that finishes a changed run may go on");
  const summarize = runCli("summarize", "--run", dir);
  assert.doesNotMatch(summarize.stderr, /valt onder het zegel/, "the summary that the answer made stale may be written again");

  // A note belongs to a new seal, not to opening the seal: saying both is refused, not ignored.
  const both = runCli("seal", "--run", dir, "--open", "--again", "nog een aantekening");
  assert.match(both.stderr, /Kies een van beide/);
});

test("a signature names the report it is about: a report changed or gone after the render is not signed", async () => {
  const dir = run();
  await writeManifest(dir, { command: "evaluate" });
  await writeEvaluation(join(dir, "evaluation.json"), { ...exampleEvaluation(), purpose: "verantwoorden" });
  await render(dir);
  await seal(dir);

  // The report stands outside the seal, so the seal still holds; what is checked is what render made.
  // The PDF when Typst made one, otherwise the markdown: that is the report the person read.
  const report = existsSync(join(dir, "report", "rapport.pdf")) ? "report/rapport.pdf" : "report/rapport.md";
  writeFileSync(join(dir, report), "# een nagemaakt rapport\n");
  await assert.rejects(sign({ run: dir, ...SIGNER }), (error: Error) => error.message.includes(`gewijzigd: ${report}`));
  rmSync(join(dir, report));
  await assert.rejects(sign({ run: dir, ...SIGNER }), (error: Error) => error.message.includes(`ontbreekt: ${report}`));
  rmSync(join(dir, "report"), { recursive: true });
  await assert.rejects(sign({ run: dir, ...SIGNER }), /er is geen rapport om voor te tekenen/);

  // Made again from the evaluation, the report is the one that is signed, and its hashes go in the signature.
  await render(dir);
  const signature = await sign({ run: dir, ...SIGNER });
  assert.ok(signature.report?.["report/rapport.md"], "the signature names the report the person read");
  assert.deepEqual((await checkSeal(dir))!.problems, []);

  // A report changed after signing is seen by verify, though the seal itself is whole.
  writeFileSync(join(dir, "report", "rapport.md"), "# daarna veranderd\n");
  assert.deepEqual((await checkSeal(dir))!.problems, ["signed/signature.json: het getekende rapport is gewijzigd: report/rapport.md"]);
});

test("a pdf that typst did not make in this render is not signed", async () => {
  const dir = run();
  await writeManifest(dir, { command: "evaluate" });
  await writeEvaluation(join(dir, "evaluation.json"), { ...exampleEvaluation(), purpose: "verantwoorden" });
  await render(dir);
  // An earlier PDF stays on disk when Typst is unavailable; render must not record it as its own.
  writeFileSync(join(dir, "report", "rapport.pdf"), "%PDF-1.4 van een eerdere render\n");
  const again = spawnSync(process.execPath, [toolboxCli, "render", "--run", dir], { encoding: "utf8", env: { ...process.env, PATH: "" } });
  assert.match(String(again.stdout), /Typst is niet geïnstalleerd/, "de test draait de tak zonder PDF");
  const manifest = JSON.parse(readFileSync(join(dir, "report", "render.json"), "utf8")) as { files: Record<string, string> };
  assert.ok(!("report/rapport.pdf" in manifest.files), "het pdf dat niet gemaakt is, staat niet in het spoor van render");
  assert.ok(existsSync(join(dir, "report", "rapport.pdf")), "het oude pdf ligt er nog");
  await seal(dir);
  await assert.rejects(sign({ run: dir, ...SIGNER }), /in report\/ staat een bestand dat render niet voor deze evaluatie maakte \(report\/rapport\.pdf(; report\/rapport-kort\.pdf)?\)/);
});

test("een run van een versie die het spoor van render vastlegt, heeft dat spoor nodig om te tekenen", async () => {
  const dir = run();
  await writeManifest(dir, { command: "evaluate" });
  await writeEvaluation(join(dir, "evaluation.json"), { ...exampleEvaluation(), purpose: "verantwoorden" });
  await render(dir);
  // The run names the first version whose render records the report.
  const path = join(dir, "manifest.json");
  const manifest = JSON.parse(readFileSync(path, "utf8")) as { toolbox: { version: string } };
  manifest.toolbox.version = "0.41.0";
  writeFileSync(path, canonicalJson(manifest));
  await seal(dir);
  rmSync(join(dir, "report", "render.json"));
  await assert.rejects(sign({ run: dir, ...SIGNER }), /heeft geen report\/render\.json, terwijl deze run met loep 0\.41\.0 is gemaakt/);
});

test("a re-seal keeps the previous evidence map, who approved it, and what each file was", async () => {
  const dir = run();
  await writeManifest(dir, { command: "evaluate" });
  const first = await seal(dir);
  const facts = join(dir, "pages", "start", "facts.json");
  const factsHash = (JSON.parse(readFileSync(join(dir, "evidence-index.json"), "utf8")) as { files: Record<string, string> }).files["pages/start/facts.json"]!;

  // A file that changed: the new seal keeps the old map, so the hash it had is still readable.
  writeFileSync(facts, canonicalJson({ title: "Start", measuredAgain: true }));
  await assert.rejects(seal(dir), /gewijzigd: pages\/start\/facts\.json/);
  const changed = await seal(dir, { again: "een pagina werd opnieuw gemeten", approvedBy: { name: "Een onderzochter", role: "Auditor", via: "terminal" } });
  assert.deepEqual(changed.resealed?.changes, ["gewijzigd: pages/start/facts.json"]);
  assert.equal(changed.resealed?.from, first.sha256);
  assert.equal(changed.resealed?.by?.name, "Een onderzochter");
  assert.equal(changed.resealed?.by?.role, "Auditor");
  assert.equal(changed.resealed?.by?.via, "terminal");
  assert.equal(changed.resealed?.sealed?.["pages/start/facts.json"], factsHash, "de vorige bewijsmap blijft bewaard");

  // A file that disappeared, approved through the command line, which names the approver in verify.
  const secondHash = (JSON.parse(readFileSync(join(dir, "evidence-index.json"), "utf8")) as { files: Record<string, string> }).files["pages/start/facts.json"]!;
  rmSync(facts);
  const gone = runCli("seal", "--run", dir, "--again", "een bestand werd buiten loep om verwijderd", "--name", "Een onderzochter", "--role", "Auditor", "--recorded-via", "gesprek");
  assert.equal(gone.status, 0, gone.stderr);
  assert.match(gone.stdout, /goedgekeurd door Een onderzochter, Auditor, vastgelegd in een gesprek/);

  const history = (JSON.parse(readFileSync(join(dir, "evidence-index.json"), "utf8")) as { resealed?: { note: string; changes: string[]; by?: { name: string | null; role: string | null; via: string | null }; sealed?: Record<string, string> }[] }).resealed;
  assert.deepEqual(history?.map((entry) => entry.changes), [["gewijzigd: pages/start/facts.json"], ["ontbreekt: pages/start/facts.json"]], "beide wijzigingen blijven in het zegel staan");
  assert.equal(history?.[1]?.sealed?.["pages/start/facts.json"], secondHash, "ook de map van het tweede zegel blijft bewaard");
  const verified = runCli("verify", "--run", dir);
  assert.equal(verified.status, 0, verified.stderr);
  assert.match(verified.stdout, /goedgekeurd door Een onderzochter, Auditor, bevestigd in een terminal/);
  assert.match(verified.stdout, /goedgekeurd door Een onderzochter, Auditor, vastgelegd in een gesprek/);

  // Who approved it cannot be guessed later: a re-seal without a name says so in the seal and in verify.
  writeFileSync(join(dir, "pages", "start", "later.json"), "{}\n");
  const unnamed = await seal(dir, { again: "een bestand kwam erbij zonder dat iemand het goedkeurde" });
  assert.deepEqual(unnamed.resealed?.by, { name: null, role: null, via: null });
  assert.match(runCli("verify", "--run", dir).stdout, /wie het goedkeurde is niet vastgelegd/);

  // A name without a note is no approval: there is no change to approve.
  await assert.rejects(seal(dir, { approvedBy: { name: "Een onderzochter" } }), /er is geen wijziging om goed te keuren/);
  assert.match(runCli("seal", "--run", dir, "--name", "Een onderzochter").stderr, /horen bij --again/);
});

test("every check command is refused on a sealed run, because each writes a fresh stamp under the seal", async () => {
  const dir = run();
  await writeManifest(dir, { command: "evaluate" });
  await seal(dir);
  for (const command of ["check-gate", "check-walk", "check-verdict", "check-merge", "check-weigh", "check-summary"]) {
    const refused = runCli(command, "--run", dir);
    assert.notEqual(refused.status, 0, command);
    assert.match(refused.stderr, new RegExp(`geweigerd: deze run is verzegeld, en ${command} valt onder het zegel`), command);
  }
  assert.deepEqual((await checkSeal(dir))!.problems, [], "nothing of the attempts is in the run");
});

test("compare --findings is refused on a sealed run, because its steps write in compare/", async () => {
  const dir = run();
  await writeManifest(dir, { command: "evaluate" });
  await seal(dir);
  const reference = join(dir, "referentie.json");
  for (const step of ["tasks", "check"]) {
    const refused = runCli("compare", "--findings", step, "--run", dir, "--reference", reference, ...(step === "check" ? ["--round", "a"] : []));
    assert.notEqual(refused.status, 0, step);
    assert.match(refused.stderr, /geweigerd: deze run is verzegeld, en compare valt onder het zegel/, step);
  }
  assert.deepEqual((await checkSeal(dir))!.problems, [], "nothing of the attempts is in the run");
});
