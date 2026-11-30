import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { render } from "../src/commands/render.ts";
import { readEvaluation, sign, signatureIsCurrent, writeEvaluation } from "../src/commands/sign.ts";
import { statement } from "../src/commands/statement.ts";
import { checkSeal, openSeal, seal, SIGNATURE_FILE, verify } from "../src/commands/verify.ts";
import { canonicalJson } from "../src/lib/canonical.ts";
import type { Signature } from "../src/lib/evaluation.ts";
import { writeManifest } from "../src/lib/manifest.ts";
import { parsePurpose, purposeForRun, recordPurpose } from "../src/lib/purpose.ts";
import { exampleEvaluation } from "./fixtures/example-evaluation.ts";
import { typesSeal } from "./fixtures/terminal.ts";

const SIGNER = { name: "Een ondertekenaar", role: "Directeur", organisation: "Gemeente Voorbeeld", checkedNl: null, terminal: typesSeal() };

test("a report to improve is not signed, and the purpose can change at the end of a run (#318)", async () => {
  const run = mkdtempSync(join(tmpdir(), "seal-doel-"));
  await writeManifest(run, { command: "inventory" });
  assert.equal(purposeForRun(run), "verbeteren", "without a choice a run is one to improve");
  await writeEvaluation(join(run, "evaluation.json"), exampleEvaluation());
  await seal(run);
  await assert.rejects(sign({ run, ...SIGNER }), /dit onderzoek is voor verbeteren; .*purpose --run .* verantwoorden.*evaluate, render en seal opnieuw/);
  // The manifest is evidence: changing the purpose after the seal opens the seal first, on purpose.
  await openSeal(run);
  await recordPurpose(run, "verantwoorden");
  assert.equal(purposeForRun(run), "verantwoorden");
  await writeManifest(run, { command: "evaluate" });
  assert.equal(purposeForRun(run), "verantwoorden", "a later step keeps it");
  assert.throws(() => parsePurpose("netjes"), /het doel is verbeteren of verantwoorden/);
});

test("evaluate, render, seal, verify, sign, verify: signing keeps the seal, and one changed byte is seen", async () => {
  const run = mkdtempSync(join(tmpdir(), "seal-"));
  const problems = async (): Promise<string[]> => (await checkSeal(run))!.problems;
  const flip = (name: string): (() => void) => {
    const original = readFileSync(join(run, name));
    const changed = Buffer.from(original);
    changed[changed.length - 2]! ^= 1;
    writeFileSync(join(run, name), changed);
    return () => writeFileSync(join(run, name), original);
  };

  // What `evaluate` leaves in a run: the evaluation without a signature and its step in the manifest.
  // The command itself needs a run that agents judged; the evidence here is one file.
  mkdirSync(join(run, "pages", "start"), { recursive: true });
  writeFileSync(join(run, "pages", "start", "facts.json"), canonicalJson({ title: "Start" }));
  // Only a report to account for is signed (#318).
  await writeEvaluation(join(run, "evaluation.json"), { ...exampleEvaluation(), purpose: "verantwoorden" });
  await writeManifest(run, { command: "evaluate" });
  assert.ok(!("signature" in JSON.parse(readFileSync(join(run, "evaluation.json"), "utf8"))), "the evaluation has no place for a signature");

  const concept = await render(run);
  assert.equal(concept.markdown, join(run, "report", "rapport.md"));
  assert.ok(readFileSync(concept.markdown, "utf8").includes("Concept, niet afgetekend"));

  // Nothing is signed that was not sealed.
  assert.equal(await verify(run), false, "a run without a seal does not verify");
  await assert.rejects(sign({ run, ...SIGNER }), /niet verzegeld/);

  const sealed = await seal(run);
  assert.equal(sealed.signatureVoided, false);
  assert.equal(await verify(run), true);
  const sealedFiles = Object.keys(JSON.parse(readFileSync(join(run, "evidence-index.json"), "utf8")).files);
  assert.ok(["evaluation.json", "manifest.json", "pages/start/facts.json"].every((name) => sealedFiles.includes(name)), sealedFiles.join(", "));
  assert.ok(!sealedFiles.includes("report/rapport.md"), "the concept report is derived from the evaluation and stands outside the seal");

  // The signature names the seal and stands outside it: the run verifies as before.
  const before = { evaluation: readFileSync(join(run, "evaluation.json")), manifest: readFileSync(join(run, "manifest.json")) };
  const signature = await sign({ run, ...SIGNER });
  assert.equal(signature.sealSha256, sealed.sha256, "what is signed is the seal");
  assert.ok(before.evaluation.equals(readFileSync(join(run, "evaluation.json"))) && before.manifest.equals(readFileSync(join(run, "manifest.json"))), "signing writes nothing that was sealed");
  assert.equal(await verify(run), true, "the seal holds after signing");
  assert.ok(signatureIsCurrent(await readEvaluation(join(run, "evaluation.json"))));

  // The report that names the signer and the statement are made after signing, next to the sealed concept.
  const signedReport = await render(run);
  assert.equal(signedReport.markdown, join(run, "signed", "rapport.md"));
  const signedText = readFileSync(signedReport.markdown, "utf8");
  assert.match(signedText, /^> \*\*Afgetekend\*\* door Directeur \(Gemeente Voorbeeld\)/m);
  assert.ok(!signedText.includes(SIGNER.name), "the name stays in signed/signature.json");
  assert.ok(signedText.includes(`verzegeld als \`${sealed.sha256.slice(0, 12)}\``), "the signed report names the seal");
  assert.ok(readFileSync(concept.markdown, "utf8").includes("Concept, niet afgetekend"), "the concept that was read stays as it was sealed");
  if (signedReport.pdf !== null) assert.deepEqual(signedReport.pdfChecks.filter((problem) => !problem.includes("is niet geïnstalleerd")), []);
  writeFileSync(join(run, "verklaring-invoer.json"), canonicalJson({ organisation: "Gemeente Voorbeeld" }));
  await statement(run, false);
  assert.deepEqual(await problems(), [], "the signed report and the statement leave the seal whole");
  assert.equal((await seal(run)).signatureVoided, false, "sealing an unchanged run again gives the same seal");
  assert.equal(await verify(run), true);

  // One byte of the evidence, of the evaluation or of the manifest: each is seen.
  for (const name of ["pages/start/facts.json", "evaluation.json", "manifest.json"]) {
    const restore = flip(name);
    // A changed evaluation is also no longer the evaluation the signature names.
    assert.deepEqual(await problems(), [`gewijzigd: ${name}`, ...(name === "evaluation.json" ? [`${SIGNATURE_FILE}: de handtekening hoort bij een andere evaluatie`] : [])]);
    assert.equal(await verify(run), false, name);
    restore();
  }
  // The concept report is a derivative outside the seal, so it changes nothing that was sealed; but the
  // signature names the report the person read, so a report that changed after signing is seen.
  const restoreReport = flip("report/rapport.md");
  assert.deepEqual(await problems(), [`${SIGNATURE_FILE}: het getekende rapport is gewijzigd: report/rapport.md`]);
  assert.equal(await verify(run), false, "the report the signature names is not the report that is there");
  restoreReport();
  assert.deepEqual(await problems(), []);
  writeFileSync(join(run, "pages", "start", "extra.json"), "{}\n");
  assert.deepEqual(await problems(), ["niet in het zegel: pages/start/extra.json"]);

  // A signature for another seal is seen too.
  const written = JSON.parse(readFileSync(join(run, SIGNATURE_FILE), "utf8")) as Signature;
  writeFileSync(join(run, SIGNATURE_FILE), canonicalJson({ ...written, sealSha256: "0".repeat(64) }));
  assert.deepEqual(await problems(), ["niet in het zegel: pages/start/extra.json", `${SIGNATURE_FILE}: de handtekening hoort bij een ander zegel`]);
  writeFileSync(join(run, SIGNATURE_FILE), canonicalJson(written));

  // Signing a run that changed after the seal is refused; sealing it again needs a note, which stays in the seal.
  await assert.rejects(sign({ run, ...SIGNER }), /na het verzegelen iets veranderd \(niet in het zegel: pages\/start\/extra\.json\)/);
  await assert.rejects(seal(run), /deze run is na het zegel veranderd: niet in het zegel: pages\/start\/extra\.json/);
  const again = await seal(run, { again: "test: een bestand kwam erbij na het eerste zegel" });
  assert.notEqual(again.sha256, sealed.sha256);
  assert.equal(again.signatureVoided, true);
  assert.equal(again.resealed?.note, "test: een bestand kwam erbij na het eerste zegel");
  assert.deepEqual(again.resealed?.changes, ["niet in het zegel: pages/start/extra.json"]);
  const history = (JSON.parse(readFileSync(join(run, "evidence-index.json"), "utf8")) as { resealed?: { note: string; changes: string[] }[] }).resealed;
  assert.deepEqual(history?.map((entry) => entry.note), ["test: een bestand kwam erbij na het eerste zegel"], "what changed stays in the seal");
  assert.ok(!existsSync(join(run, "signed")), "the signature and the report made with it are gone");
  assert.equal((await readEvaluation(join(run, "evaluation.json"))).signature, null);
  assert.equal((await render(run)).markdown, join(run, "report", "rapport.md"), "the report is a concept again");
  assert.equal((await sign({ run, ...SIGNER })).sealSha256, again.sha256);
  assert.equal(await verify(run), true);
});
