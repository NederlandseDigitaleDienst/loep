import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { DEFAULT_PURPOSE } from "../lib/purpose.ts";
import { dirname, join } from "node:path";
import { readJson, writeJson } from "../lib/canonical.ts";
import { evaluationHash, type Evaluation, type Signature } from "../lib/evaluation.ts";
import { confirmByTyping, processTerminal, type Terminal } from "../lib/recorded.ts";
import { REPORT_DIR } from "../lib/seal.ts";
import { reportHashes, REPORT_MANIFEST, REPORT_MANIFEST_SINCE, versionAtLeast, type ReportManifest } from "../lib/report-files.ts";
import { checkSeal, readSignature, sealHash, SIGNATURE_FILE, SIGNED_DIR } from "./verify.ts";

/**
 * The concept report the signer is about to stand for, checked against what `render` made from
 * this evaluation. A report that is gone, that came from another evaluation, or that changed
 * after it was made is refused: nobody signs a report that is not the one the run produced.
 * Without the record of a render (a run from a version that did not keep it) the signature still
 * names what is there now, and says that its origin is not recorded.
 */
async function checkedReport(runDir: string, evaluation: Evaluation): Promise<Record<string, string>> {
  const present = await reportHashes(runDir);
  if (Object.keys(present).length === 0) throw new Error(`er is geen rapport om voor te tekenen: ${join(runDir, REPORT_DIR, "rapport.pdf")} staat er niet. Draai eerst render, en lees het rapport`);
  const record = join(runDir, REPORT_MANIFEST);
  if (!existsSync(record)) {
    // A run made by a version whose render records the report can only be here without that record
    // when it was removed or when no render ran: either way there is nothing that ties the report to
    // the evaluation, so it is not signed.
    // empty: a manifest that cannot be read names no version, as in a run from before it was kept
    const ran = await readJson<{ toolbox?: { version?: string } }>(join(runDir, "manifest.json")).catch(() => null);
    const version = ran?.toolbox?.version;
    if (version !== undefined && versionAtLeast(version, REPORT_MANIFEST_SINCE)) {
      throw new Error(`het rapport in report/ heeft geen ${REPORT_MANIFEST}, terwijl deze run met loep ${version} is gemaakt: het spoor van render ontbreekt of is weggehaald. Draai render opnieuw, lees het rapport en teken dan`);
    }
    process.stderr.write("het rapport in report/ heeft geen spoor van render: de handtekening legt vast wat er nu staat, maar niet dat het uit deze evaluatie komt. Draai render opnieuw om dat wel vast te leggen\n");
    return present;
  }
  const manifest = await readJson<ReportManifest>(record);
  if (manifest.evaluationSha256 !== evaluationHash(evaluation)) throw new Error("het rapport in report/ is gemaakt uit een andere evaluatie dan deze: draai render opnieuw, lees het rapport en teken dan");
  // A file that render did not write for this evaluation is not part of the report, even when it
  // looks like one: an earlier PDF survives when Typst is unavailable, and signing it would point
  // the person at bytes from another render.
  const strays = Object.keys(present).filter((name) => !(name in manifest.files));
  if (strays.length > 0) throw new Error(`in report/ staat een bestand dat render niet voor deze evaluatie maakte (${strays.join("; ")}): verwijder het, of draai render opnieuw, lees het rapport en teken dan`);
  const problems: string[] = [];
  for (const [name, hash] of Object.entries(manifest.files)) {
    if (!(name in present)) problems.push(`ontbreekt: ${name}`);
    else if (present[name] !== hash) problems.push(`gewijzigd: ${name}`);
  }
  if (problems.length > 0) throw new Error(`het conceptrapport is niet meer wat render maakte (${problems.join("; ")}): draai render opnieuw, lees het rapport en teken dan`);
  return present;
}

export interface SignOptions {
  run: string;
  name: string;
  role: string;
  organisation: string;
  /** What the signer checked personally, in their own words; printed in the report. */
  checkedNl: string | null;
  /** Where the signer confirms by typing the start of the seal; a test plays the signer here. An agent never signs. */
  terminal?: Terminal | undefined;
}

/** How many characters of the seal the signer types back. */
export const SEAL_CONFIRM_LENGTH = 8;

/** What a signature means. Printed in the report so nobody reads more into it than it says. */
export const SIGNING_STATEMENT =
  "Ik heb dit rapport gelezen en sta in voor de inhoud. Het onderzoek is automatisch uitgevoerd: scripts hebben het bewijs verzameld en een taalmodel heeft elk criterium beoordeeld. Ik heb de uitkomsten niet zelf opnieuw getoetst, tenzij hieronder anders staat.";

/**
 * The evaluation of a run with the signature that stands next to it. The signature is no part
 * of evaluation.json: that file is sealed, and what is signed is the seal.
 */
export async function readEvaluation(path: string): Promise<Evaluation> {
  return { ...(await readJson<Evaluation>(path)), signature: await readSignature(dirname(path)) };
}

/** Write evaluation.json: everything that was evaluated, without the signature. */
export async function writeEvaluation(path: string, evaluation: Evaluation): Promise<string> {
  const { signature: _signature, ...content } = evaluation;
  return writeJson(path, content);
}

/**
 * Record that a named person stands for this run. What is signed is what was sealed: the
 * signature names the hash of the seal and of the evaluation in it, and is refused when the
 * run has no seal or changed after it. It also names the concept report the person read, and is
 * refused when that report is missing or no longer what `render` made. The signature itself
 * stands outside the seal, so signing changes nothing that was sealed. Only a person signs: at
 * an interactive terminal, the signer sees the seal, name and role and types the start of the
 * seal back.
 */
export async function sign(options: SignOptions): Promise<Signature> {
  const evaluation = await readJson<Evaluation>(join(options.run, "evaluation.json"));
  const untested = evaluation.criteria.filter((criterion) => criterion.outcome === "untested");
  if (untested.length > 0) {
    throw new Error(`${untested.length} criteria have no verdict (${untested.map((criterion) => criterion.id).join(", ")}); an incomplete evaluation cannot be signed`);
  }
  // A report to improve is not signed: it backs no statement (#318). The purpose can change at the end, without a new run.
  if ((evaluation.purpose ?? DEFAULT_PURPOSE) !== "verantwoorden") {
    throw new Error(`dit onderzoek is voor ${evaluation.purpose ?? DEFAULT_PURPOSE}; een getekend rapport onderbouwt een toegankelijkheidsverklaring. Wil de organisatie het daarvoor gebruiken, kies dan het doel verantwoorden (purpose --run ${options.run} verantwoorden), draai evaluate, render en seal opnieuw (was de run al verzegeld, dan seal --again met een aantekening over het doel), lees het rapport, en teken dan`);
  }
  const check = await checkSeal(options.run);
  if (check === null) throw new Error("het onderzoek is niet verzegeld: draai eerst seal, zodat vastligt waarvoor wordt getekend");
  // A signature that is already there says nothing about whether the run still is what was sealed.
  const changed = check.problems.filter((problem) => !problem.startsWith(SIGNATURE_FILE));
  if (changed.length > 0) {
    throw new Error(`er is na het verzegelen iets veranderd (${changed.slice(0, 3).join("; ")}${changed.length > 3 ? `; en nog ${changed.length - 3}` : ""}): maak het rapport opnieuw, verzegel opnieuw en lees het rapport voor je tekent`);
  }
  const report = await checkedReport(options.run, evaluation);
  const seal = (await sealHash(options.run))!;
  const statementNl = options.checkedNl ? `${SIGNING_STATEMENT} Zelf gecontroleerd: ${options.checkedNl}` : SIGNING_STATEMENT;
  const shownNl = [
    `Tekenen voor het onderzoek in ${options.run}`,
    `Rapport: ${join(options.run, "report", "rapport.pdf")}`,
    `Zegel: ${seal}`,
    `Naam: ${options.name}`,
    `Functie: ${options.role}`,
    `Organisatie: ${options.organisation}`,
    `Verklaring: ${statementNl}`,
  ].join("\n");
  const recording = await confirmByTyping("sign", shownNl, seal.slice(0, SEAL_CONFIRM_LENGTH), `de eerste ${SEAL_CONFIRM_LENGTH} tekens van het zegel`, options.terminal ?? processTerminal());
  const signature: Signature = {
    name: options.name,
    role: options.role,
    organisation: options.organisation,
    // The moment of the confirmation.
    signedAt: new Date().toISOString(),
    statementNl,
    evaluationSha256: evaluationHash(evaluation),
    sealSha256: seal,
    report,
    ...recording,
  };
  // A report made for an earlier signature goes with that signature.
  await rm(join(options.run, SIGNED_DIR), { recursive: true, force: true });
  await writeJson(join(options.run, SIGNATURE_FILE), signature);
  return signature;
}

/** A signature is valid only for the exact evaluation it was given for. */
export function signatureIsCurrent(evaluation: Evaluation): boolean {
  return Boolean(evaluation.signature) && evaluation.signature!.evaluationSha256 === evaluationHash(evaluation);
}
