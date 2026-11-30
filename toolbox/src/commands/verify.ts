import { existsSync } from "node:fs";
import { open, readdir, readFile, rm } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { readJson, sha256, sha256File, writeJson } from "../lib/canonical.ts";
import { checkDecisions } from "../lib/decisions.ts";
import { evaluationHash, type Evaluation, type Signature } from "../lib/evaluation.ts";
import { recordedNl } from "../lib/recorded.ts";
import { DAEMON_POINTER, notHashed, outsideSeal, RECHECKS_DIR, SEAL_INDEX, SIGNED_DIR } from "../lib/seal.ts";
import { registerSessionSecrets } from "../lib/login.ts";
import { isPacked, openPack, readPackRecord, sizeNl, PACK_ARCHIVE, writeSummary } from "../lib/pack.ts";
import { leakRefusalNl, scanRun } from "../lib/secrets.ts";

export interface EvidenceIndex {
  files: Record<string, string>;
}

async function walk(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = await Promise.all(
    entries.map((entry) => (entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)])),
  );
  return files.flat();
}

const INDEX = SEAL_INDEX;
export { RECHECKS_DIR, SIGNED_DIR };
export const SIGNATURE_FILE = `${SIGNED_DIR}/signature.json`;

/**
 * The `.DS_Store` that Finder writes into a folder of a run when someone opens it. A file counts
 * as such only when both its name and its first bytes say so; any other `.DS_Store` is sealed like
 * any other file.
 */
const DS_STORE = { name: ".DS_Store", header: Buffer.from([0x00, 0x00, 0x00, 0x01, ...Buffer.from("Bud1")]) };

async function isOsMetadata(name: string, path: string): Promise<boolean> {
  if (name.slice(name.lastIndexOf("/") + 1) !== DS_STORE.name) return false;
  const handle = await open(path, "r");
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(DS_STORE.header.length), 0, DS_STORE.header.length, 0);
    return bytesRead === DS_STORE.header.length && buffer.equals(DS_STORE.header);
  } finally {
    await handle.close();
  }
}

/**
 * Hash every file of the run that is evidence. Finder's `.DS_Store` is left out and
 * listed under `osMetadata`, except a file that `sealed` names: that one is checked as before.
 */
export async function hashRun(runDir: string, sealed: Record<string, string> = {}): Promise<EvidenceIndex & { outside: string[]; osMetadata: string[] }> {
  const files: Record<string, string> = {};
  const outside: string[] = [];
  const osMetadata: string[] = [];
  for (const path of (await walk(runDir)).sort()) {
    const name = relative(runDir, path).split(sep).join("/");
    // The session of a login is a secret and no evidence: it is in no seal and in no list.
    if (notHashed(name)) continue;
    // The pointer to a session process that still ran when the run was sealed goes away when the process stops; a seal that named it keeps checking it.
    if (name === DAEMON_POINTER && !(name in sealed)) continue;
    if (!(name in sealed) && (await isOsMetadata(name, path))) osMetadata.push(name);
    else if (outsideSeal(name)) outside.push(name);
    else files[name] = sha256(await readFile(path));
  }
  return { files, outside, osMetadata };
}

/** The hash of the seal as it stands in the run: what a signature refers to. Null when the run is not sealed. */
export async function sealHash(runDir: string): Promise<string | null> {
  return existsSync(join(runDir, INDEX)) ? sha256File(join(runDir, INDEX)) : null;
}

/** The signature of a run, or null when nobody signed. */
export async function readSignature(runDir: string): Promise<Signature | null> {
  const path = join(runDir, SIGNATURE_FILE);
  return existsSync(path) ? readJson<Signature>(path) : null;
}

export interface Sealed {
  sha256: string;
  files: number;
  /** A signature for the seal that this one replaced: it no longer says anything and was removed. */
  signatureVoided: boolean;
}

/**
 * Seal the run: record the hash of every file that was produced. A signature belongs to one
 * seal. When the new seal differs from the one that was signed, the signature and the report
 * made with it are removed: somebody has to read and sign again.
 */
export async function seal(runDir: string): Promise<Sealed> {
  if (isPacked(runDir)) throw new Error(`deze run is ingepakt; pak hem eerst uit met: loep audit uitpak --run ${runDir}. Daarna kan het zegel opnieuw`);
  registerSessionSecrets(runDir);
  const leak = leakRefusalNl(scanRun(runDir));
  if (leak) throw new Error(leak);
  const { files } = await hashRun(runDir);
  const hash = await writeJson(join(runDir, INDEX), { files });
  // A small summary beside the seal, so a run can be compared with another months later without
  // reading it whole, and so a packed run keeps one when its evidence is in the archive.
  await writeSummary(runDir);
  const signatureVoided = await voidSignature(runDir, hash);
  return { sha256: hash, files: Object.keys(files).length, signatureVoided };
}

/**
 * Remove the signature and the report made with it, unless they belong to the seal with this
 * hash. True when they were removed: somebody has to read and sign again.
 */
async function voidSignature(runDir: string, keptSeal: string | null): Promise<boolean> {
  const signature = await readSignature(runDir).catch(() => null);
  const voided = existsSync(join(runDir, SIGNED_DIR)) && (keptSeal === null || signature?.sealSha256 !== keptSeal);
  if (voided) await rm(join(runDir, SIGNED_DIR), { recursive: true, force: true });
  return voided;
}

export interface Opened {
  /** The hash of the seal that was removed. */
  sha256: string;
  /** There was a signature for it: it no longer says anything and was removed with the signed report. */
  signatureVoided: boolean;
}

/**
 * Open the seal of a run on purpose, to measure in the run itself again (a new finishing round
 * with `tasks --again`): the file index goes, and a signature goes with it, as with a new seal
 * that differs from the signed one. Only this command does that; nothing opens a seal by itself.
 * Afterwards the run has to be sealed again, and read and signed again.
 */
export async function openSeal(runDir: string): Promise<Opened> {
  if (isPacked(runDir)) throw new Error(`deze run is ingepakt; pak hem eerst uit met: loep audit uitpak --run ${runDir}. Daarna kan het zegel open en opnieuw`);
  const hash = await sealHash(runDir);
  if (hash === null) throw new Error("deze run is niet verzegeld: er is geen zegel om te openen");
  const signatureVoided = await voidSignature(runDir, null);
  await rm(join(runDir, INDEX), { force: true });
  return { sha256: hash, signatureVoided };
}

export interface SealCheck {
  /** Files the seal names. */
  files: number;
  /** Files made after the seal that it does not cover. */
  outside: string[];
  /** The `.DS_Store` files Finder wrote into the run: no evidence and outside the seal. */
  osMetadata: string[];
  /** Everything that was changed, added or removed since the run was sealed, and a signature that does not belong to this seal. */
  problems: string[];
  signature: Signature | null;
}

/** Recompute every hash of a sealed run. Null when the run has no seal. */
export async function checkSeal(runDir: string): Promise<SealCheck | null> {
  if (!existsSync(join(runDir, INDEX))) return null;
  const sealed = await readJson<EvidenceIndex>(join(runDir, INDEX));
  const current = await hashRun(runDir, sealed.files);
  const problems: string[] = [];
  // A packed run keeps its evidence in one archive. Every file in it is read back and hashed
  // here, so a packed run is checked as a run that was never packed: per file, against the seal.
  const record = readPackRecord(runDir);
  if (record !== null) {
    const archivePath = join(runDir, PACK_ARCHIVE);
    if (!existsSync(archivePath)) problems.push(`${PACK_ARCHIVE}: ontbreekt, terwijl ${SEAL_INDEX} verwijst naar een ingepakte run`);
    else {
      if ((await sha256File(archivePath)) !== record.archiveSha256) problems.push(`${PACK_ARCHIVE}: het archief is veranderd sinds het inpakken`);
      if ((await sha256File(join(runDir, INDEX))) !== record.sealSha256) problems.push(`${PACK_ARCHIVE}: hoort bij een ander zegel`);
      const reader = openPack(runDir);
      if (reader === null) problems.push(`${PACK_ARCHIVE}: het archief is niet te openen`);
      else {
        try {
          for (const name of reader.names()) current.files[name] = sha256(reader.read(name));
        } catch (error) {
          problems.push(`${PACK_ARCHIVE}: ${(error as Error).message}`);
        } finally {
          reader.close();
        }
      }
    }
  }
  for (const [name, hash] of Object.entries(sealed.files)) {
    if (!(name in current.files)) problems.push(`ontbreekt: ${name}`);
    else if (current.files[name] !== hash) problems.push(`gewijzigd: ${name}`);
  }
  for (const name of Object.keys(current.files)) {
    if (!(name in sealed.files)) problems.push(`niet in het zegel: ${name}`);
  }
  let signature: Signature | null = null;
  try {
    signature = await readSignature(runDir);
  } catch {
    problems.push(`onleesbaar: ${SIGNATURE_FILE}`);
  }
  if (signature) {
    // The signature names the seal it was given for, and the evaluation in it.
    if (signature.sealSha256 !== (await sealHash(runDir))) problems.push(`${SIGNATURE_FILE}: de handtekening hoort bij een ander zegel`);
    // An evaluation that is gone or can no longer be read is not the one that was signed either.
    const signedEvaluation = await readJson<Evaluation>(join(runDir, "evaluation.json")).then(evaluationHash, () => null);
    if (signature.evaluationSha256 !== signedEvaluation) problems.push(`${SIGNATURE_FILE}: de handtekening hoort bij een andere evaluatie`);
  }
  return { files: Object.keys(sealed.files).length, outside: current.outside, osMetadata: current.osMetadata, problems, signature };
}

/** How many answers of a person the run keeps, and how each came about. */
async function answersRecorded(runDir: string): Promise<{ answers: number; viaConversation: number; viaTerminal: number }> {
  const dir = join(runDir, "antwoorden");
  const counts = { answers: 0, viaConversation: 0, viaTerminal: 0 };
  if (!existsSync(dir)) return counts;
  for (const name of (await readdir(dir)).filter((entry) => entry.endsWith(".json"))) {
    const stored = (await readJson<{ answers?: { recordedVia?: string }[] }>(join(dir, name)).catch(() => ({ answers: [] }))).answers ?? [];
    counts.answers += stored.length;
    counts.viaConversation += stored.filter((answer) => answer.recordedVia === "gesprek").length;
    counts.viaTerminal += stored.filter((answer) => answer.recordedVia === "terminal").length;
  }
  return counts;
}

/** "3 in een terminal bevestigd, 1 in een gesprek vastgelegd, 1 zonder vastgelegde wijze". */
const waysNl = (total: number, terminal: number, conversation: number): string =>
  [`${terminal} in een terminal bevestigd`, `${conversation} in een gesprek vastgelegd`, ...(total - terminal - conversation > 0 ? [`${total - terminal - conversation} zonder vastgelegde wijze`] : [])].join(", ");

/**
 * Recompute every hash and report anything that was changed, added or removed since the run was
 * sealed. The decisions after signing are checked as their own layer: against their index, and
 * against the defects of the evaluation.
 */
export async function verify(runDir: string): Promise<boolean> {
  const check = await checkSeal(runDir);
  if (check === null) {
    process.stderr.write("deze run is niet verzegeld; verzegel met seal\n");
    return false;
  }
  const record = readPackRecord(runDir);
  if (record !== null) process.stdout.write(`ingepakt: ${record.files} bestanden in ${record.archive}, ${sizeNl(record.archiveBytes)} voor ${sizeNl(record.rawBytes)} aan bewijs\n`);
  const evaluation = await readJson<Evaluation>(join(runDir, "evaluation.json")).catch(() => null);
  const decisions = await checkDecisions(runDir, evaluation?.defects);
  const problems = [...check.problems, ...(decisions?.problems ?? [])];
  for (const problem of problems) process.stderr.write(`${problem}\n`);
  process.stdout.write(`${check.files} bestanden nagerekend, ${problems.length === 1 ? "1 afwijking" : `${problems.length} afwijkingen`}\n`);
  const via = check.signature ? recordedNl(check.signature, check.signature.signedAt) : null;
  process.stdout.write(check.signature ? `afgetekend op ${check.signature.signedAt.slice(0, 10)} voor zegel ${check.signature.sealSha256.slice(0, 12)}${via ? `, ${via}` : ""}\n` : "niet afgetekend\n");
  const answers = await answersRecorded(runDir);
  if (answers.answers > 0) process.stdout.write(`antwoorden van een persoon: ${answers.answers} (${waysNl(answers.answers, answers.viaTerminal, answers.viaConversation)})\n`);
  if (decisions) process.stdout.write(`besluiten over gebreken: ${decisions.decisions} (${waysNl(decisions.decisions, decisions.viaTerminal, decisions.viaConversation)}); buiten het zegel, als eigen laag ${decisions.sha256 ? decisions.sha256.slice(0, 12) : "zonder index"}\n`);
  if (check.outside.length > 0) process.stdout.write(`buiten het zegel, gemaakt na het verzegelen (handtekening, afgetekend rapport, besluiten, verklaring, nametingen): ${check.outside.length}\n`);
  if (check.osMetadata.length > 0) process.stdout.write(`buiten het zegel, metadata van het besturingssysteem: ${check.osMetadata.join(", ")}\n`);
  return problems.length === 0;
}
