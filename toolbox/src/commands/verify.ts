import { existsSync } from "node:fs";
import { open, readdir, readFile, rm } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { readJson, sha256, sha256File, writeJson } from "../lib/canonical.ts";
import { ADJUSTMENTS_DIR } from "../lib/adjustment.ts";
import { checkDecisions } from "../lib/decisions.ts";
import { evaluationHash, type Evaluation, type Signature } from "../lib/evaluation.ts";
import { recordedNl, type RecordedVia } from "../lib/recorded.ts";
import { reportHashes } from "../lib/report-files.ts";
import { DAEMON_POINTER, notHashed, outsideSeal, RECHECKS_DIR, SEAL_INDEX, sealedRunNl, SIGNED_DIR } from "../lib/seal.ts";
import { registerSessionSecrets } from "../lib/login.ts";
import { hashesOfPack } from "../lib/picture-pool.ts";
import { isPacked, openPack, packedBytes, readPackRecord, recordOfArchive, sizeNl, PACK_ARCHIVE, writeSummary } from "../lib/pack.ts";
import { leakRefusalNl, scanRun } from "../lib/secrets.ts";
import { originOfRun } from "../session/provenance.ts";

export interface EvidenceIndex {
  files: Record<string, string>;
}

/** Who approved a change after the seal, as far as it was recorded when the seal was made again. */
export interface ResealApproval {
  /** The name the approver gave; null when none was given. */
  name: string | null;
  role: string | null;
  /** How the approval came about; null when it was not recorded. Someone reading the seal knows no more than this. */
  via: RecordedVia | null;
}

/** A new seal over a run that no longer matched the seal before it, with what a person said about the change. */
export interface Resealed {
  at: string;
  /** What a person said was touched, and why, in their own words. */
  note: string;
  /** The hash of the seal this one replaced. */
  from: string;
  /** What differed from that seal: the same lines `checkSeal` reports. */
  changes: string[];
  /** Who approved it. Absent in a seal made before this was kept. */
  by?: ResealApproval;
  /** The evidence map of the seal this one replaced, so a reader can still see what each file was. Absent in a seal made before this was kept. */
  sealed?: Record<string, string>;
}

/** What `evidence-index.json` holds: every file with its hash, and the seals that replaced one that no longer matched. */
export interface EvidenceIndexWithHistory extends EvidenceIndex {
  /** Oldest first. A seal made over an unchanged run keeps what was there. */
  resealed?: Resealed[];
}

/**
 * The entries of a seal that still count as evidence. A path that a later version of loep moved
 * outside the seal, such as the concept report, stays in a seal made before that move, but it is
 * no longer evidence: making the report again is not a change of what was evaluated.
 */
function sealedEvidence(files: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(files).filter(([name]) => !outsideSeal(name)));
}

/** Every file the earlier seal named that is gone or changed, and every file made since. */
export function evidenceProblems(sealed: Record<string, string>, current: Record<string, string>): string[] {
  const problems: string[] = [];
  for (const [name, hash] of Object.entries(sealed)) {
    if (!(name in current)) problems.push(`ontbreekt: ${name}`);
    else if (current[name] !== hash) problems.push(`gewijzigd: ${name}`);
  }
  for (const name of Object.keys(current)) if (!(name in sealed)) problems.push(`niet in het zegel: ${name}`);
  return problems;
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
  /** Set when this seal replaced one that no longer matched the evidence: what changed, and the note that allowed it. */
  resealed?: Resealed;
}

export interface SealOptions {
  /**
   * Re-seal a run that changed after its seal, on purpose: what was touched and why, in the words
   * of whoever says so. Without it a changed run is refused, so a new seal never approves a
   * change in silence.
   */
  again?: string;
  /** Who says so: the name and role they gave, and how the approval came about. Kept with the seal. */
  approvedBy?: { name?: string | undefined; role?: string | undefined; via?: RecordedVia | undefined };
}

/** Why a run that changed after its seal is not sealed again without a note, and the two ways on. */
export const resealRefusalNl = (run: string, changes: readonly string[]): string => {
  const shown = changes.slice(0, 5).join("; ");
  const more = changes.length > 5 ? `; en nog ${changes.length - 5}` : "";
  return `deze run is na het zegel veranderd: ${shown}${more}. Een nieuw zegel hierover zou die wijziging stil goedkeuren. Wil je het bewijs na het eerste zegel toch opnieuw vastleggen, zeg dan wat er is aangeraakt en waarom: seal --run ${run} --again "<wat er is aangeraakt en waarom>". Dat komt in evidence-index.json te staan, en verify noemt het. Wil je de wijziging ongedaan maken of in de run zelf opnieuw meten, open het zegel dan eerst met: seal --run ${run} --open`;
};

/**
 * Seal the run: record the hash of every file that was produced. A signature belongs to one
 * seal. When the new seal differs from the one that was signed, the signature and the report
 * made with it are removed: somebody has to read and sign again. A run that changed after its
 * seal is only sealed again with `--again <note>`: the seal then keeps what differed, and when,
 * so nobody can approve a change in silence.
 */
export async function seal(runDir: string, options: SealOptions = {}): Promise<Sealed> {
  if (isPacked(runDir)) throw new Error(`deze run is ingepakt; pak hem eerst uit met: loep audit unpack --run ${runDir}. Daarna kan het zegel opnieuw`);
  registerSessionSecrets(runDir);
  const leak = leakRefusalNl(scanRun(runDir));
  if (leak) throw new Error(leak);
  const path = join(runDir, INDEX);
  const previous = existsSync(path) ? await readJson<EvidenceIndexWithHistory>(path) : null;
  const { files } = await hashRun(runDir);
  const changes = previous ? evidenceProblems(sealedEvidence(previous.files), files) : [];
  const note = (options.again ?? "").trim();
  // An approval belongs to a change. Without a note there is no change to approve, so a name alone
  // would be recorded as if it approved something.
  if (note === "" && Object.keys(options.approvedBy ?? {}).length > 0) throw new Error("er is geen wijziging om goed te keuren: een naam of functie hoort bij seal --again \"<wat er is aangeraakt en waarom>\". Verzegel zonder goedkeuring");
  if (changes.length > 0 && note === "") throw new Error(resealRefusalNl(runDir, changes));
  if (changes.length === 0 && note !== "") throw new Error(previous ? "deze run klopt nog met haar zegel: --again hoort bij een run die na het zegel is veranderd. Verzegel zonder --again" : "deze run is nog niet verzegeld: --again hoort bij een run die na het eerste zegel is veranderd. Verzegel zonder --again");
  // Who approved the change is kept with it. What was not given stays visibly empty, so a reader knows
  // it was not recorded rather than guessing a name.
  const by: ResealApproval = { name: options.approvedBy?.name?.trim() || null, role: options.approvedBy?.role?.trim() || null, via: options.approvedBy?.via ?? null };
  const resealed: Resealed | undefined = previous && changes.length > 0 ? { at: new Date().toISOString(), note, from: await sealHash(runDir) ?? "", changes, by, sealed: previous.files } : undefined;
  const history = [...(previous?.resealed ?? []), ...(resealed ? [resealed] : [])];
  const index: EvidenceIndexWithHistory = { files, ...(history.length > 0 ? { resealed: history } : {}) };
  const hash = await writeJson(path, index);
  // A small summary beside the seal, so a run can be compared with another months later without
  // reading it whole, and so a packed run keeps one when its evidence is in the archive.
  await writeSummary(runDir);
  const signatureVoided = await voidSignature(runDir, hash);
  return { sha256: hash, files: Object.keys(files).length, signatureVoided, ...(resealed ? { resealed } : {}) };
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
  if (isPacked(runDir)) throw new Error(`deze run is ingepakt; pak hem eerst uit met: loep audit unpack --run ${runDir}. Daarna kan het zegel open en opnieuw`);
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
  /** Seals that replaced one over a run that had changed, oldest first: when, what a person said, and what differed. */
  resealed: Resealed[];
  signature: Signature | null;
}

/**
 * Whether the seal of the run still covers everything in it. False when there is no seal, and
 * false when something was written, changed or removed after it: such a run is no longer sealed,
 * and what is done to finish it has to be sealed again with a note (see `seal`).
 */
export async function sealCovers(runDir: string): Promise<boolean> {
  const path = join(runDir, INDEX);
  if (!existsSync(path)) return false;
  const sealed = await readJson<EvidenceIndexWithHistory>(path);
  const current = await hashRun(runDir, sealed.files);
  return evidenceProblems(sealedEvidence(sealed.files), current.files).length === 0;
}

/**
 * Refuse a write to `name` while the seal still covers the run. A step that started before the
 * run was sealed asks this just before it writes its evidence: the guard at its start saw an
 * unsealed run, and the seal may have appeared since. A run that already differs is not sealed,
 * and a step that finishes it after an answer may go on.
 */
export async function refuseWhileSealed(runDir: string, name: string): Promise<void> {
  if (await sealCovers(runDir)) throw new Error(sealedRunNl(runDir, name));
}

/** Recompute every hash of a sealed run. Null when the run has no seal. */
export async function checkSeal(runDir: string): Promise<SealCheck | null> {
  if (!existsSync(join(runDir, INDEX))) return null;
  const sealed = await readJson<EvidenceIndexWithHistory>(join(runDir, INDEX));
  const current = await hashRun(runDir, sealed.files);
  const problems: string[] = [];
  // A packed run keeps its evidence in one archive. Every file in it is read back and hashed
  // here, so a packed run is checked as a run that was never packed: per file, against the seal.
  const packed = readPackRecord(runDir);
  if (packed !== null) {
    const archivePath = join(runDir, PACK_ARCHIVE);
    if (!existsSync(archivePath)) problems.push(`${PACK_ARCHIVE}: ontbreekt, terwijl ${SEAL_INDEX} verwijst naar een ingepakte run`);
    else {
      const record = recordOfArchive(runDir, await sha256File(archivePath));
      if (record === null) problems.push(`${PACK_ARCHIVE}: het archief is veranderd sinds het inpakken`);
      if ((await sha256File(join(runDir, INDEX))) !== packed.sealSha256) problems.push(`${PACK_ARCHIVE}: hoort bij een ander zegel`);
      const reader = openPack(runDir);
      if (reader === null) problems.push(`${PACK_ARCHIVE}: het archief is niet te openen`);
      else {
        try {
          Object.assign(current.files, await hashesOfPack(reader));
        } catch (error) {
          problems.push(`${PACK_ARCHIVE}: ${(error as Error).message}`);
        } finally {
          reader.close();
        }
      }
    }
  }
  problems.push(...evidenceProblems(sealedEvidence(sealed.files), current.files));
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
    // The report stands outside the seal, so it is checked against the hashes the signature kept:
    // what the person read is checkable even though the renderer is no part of the measurement.
    if (signature.report) {
      const there = await reportHashes(runDir);
      for (const [name, hash] of Object.entries(signature.report)) {
        if (!(name in there)) problems.push(`${SIGNATURE_FILE}: het getekende rapport ontbreekt: ${name}`);
        else if (there[name] !== hash) problems.push(`${SIGNATURE_FILE}: het getekende rapport is gewijzigd: ${name}`);
      }
    }
  }
  return { files: Object.keys(sealedEvidence(sealed.files)).length, outside: current.outside, osMetadata: current.osMetadata, problems, resealed: sealed.resealed ?? [], signature };
}

/** How many statements of a person the run keeps in a folder, under `key` in each file, and how each came about. */
async function statementsRecorded(runDir: string, folder: string, key: "answers" | "adjustments"): Promise<{ count: number; viaConversation: number; viaTerminal: number }> {
  const dir = join(runDir, folder);
  const counts = { count: 0, viaConversation: 0, viaTerminal: 0 };
  if (!existsSync(dir)) return counts;
  for (const name of (await readdir(dir)).filter((entry) => entry.endsWith(".json"))) {
    const stored = (await readJson<Record<string, { recordedVia?: string }[] | undefined>>(join(dir, name)).catch((): Record<string, undefined> => ({})))[key] ?? [];
    counts.count += stored.length;
    counts.viaConversation += stored.filter((answer) => answer.recordedVia === "gesprek").length;
    counts.viaTerminal += stored.filter((answer) => answer.recordedVia === "terminal").length;
  }
  return counts;
}

/** "3 in een terminal bevestigd, 1 in een gesprek vastgelegd, 1 zonder vastgelegde wijze". */
const waysNl = (total: number, terminal: number, conversation: number): string =>
  [`${terminal} in een terminal bevestigd`, `${conversation} in een gesprek vastgelegd`, ...(total - terminal - conversation > 0 ? [`${total - terminal - conversation} zonder vastgelegde wijze`] : [])].join(", ");

/** Who approved a re-seal, or plainly that nobody recorded it. Never blank: a reader has to know which of the two it is. */
export const approvedByNl = (by: ResealApproval | undefined): string => {
  const who = [by?.name ?? null, by?.role ?? null].filter((part): part is string => part !== null && part !== "").join(", ");
  const how = by?.via === "terminal" ? "bevestigd in een terminal" : by?.via === "gesprek" ? "vastgelegd in een gesprek" : null;
  if (who !== "" && how !== null) return `goedgekeurd door ${who}, ${how}`;
  if (who !== "") return `goedgekeurd door ${who}`;
  if (how !== null) return `de persoon is niet bij naam vastgelegd, wel ${how}`;
  return "wie het goedkeurde is niet vastgelegd";
};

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
  if (record !== null) process.stdout.write(`ingepakt: ${record.files} bestanden in ${record.archive}, ${sizeNl(packedBytes(record))} voor ${sizeNl(record.rawBytes)} aan bewijs\n`);
  const evaluation = await readJson<Evaluation>(join(runDir, "evaluation.json")).catch(() => null);
  const decisions = await checkDecisions(runDir, evaluation?.defects);
  const problems = [...check.problems, ...(decisions?.problems ?? [])];
  for (const problem of problems) process.stderr.write(`${problem}\n`);
  process.stdout.write(`${check.files} bestanden nagerekend, ${problems.length === 1 ? "1 afwijking" : `${problems.length} afwijkingen`}\n`);
  const via = check.signature ? recordedNl(check.signature, check.signature.signedAt) : null;
  process.stdout.write(check.signature ? `afgetekend op ${check.signature.signedAt.slice(0, 10)} voor zegel ${check.signature.sealSha256.slice(0, 12)}${via ? `, ${via}` : ""}\n` : "niet afgetekend\n");
  // A seal laid over a run that had changed keeps what a person said then: it stays visible that the evidence was touched after the first seal.
  for (const entry of check.resealed) process.stdout.write(`opnieuw verzegeld op ${entry.at.slice(0, 10)} na een wijziging, ${approvedByNl(entry.by)}: ${entry.note}; wat verschilde van zegel ${entry.from.slice(0, 12)}: ${entry.changes.slice(0, 3).join("; ")}${entry.changes.length > 3 ? `; en nog ${entry.changes.length - 3}` : ""}\n`);
  // The seal says that nothing changed since; the log of the session process says who wrote the observations (#178). A packed run has them in its archive.
  if (record !== null) process.stdout.write("herkomst van de waarnemingen: niet nagegaan, want ze zitten in het archief; pak de run daarvoor uit met unpack\n");
  else for (const note of originOfRun(runDir).notesNl()) process.stdout.write(`herkomst van de waarnemingen: ${note}\n`);
  for (const [whatNl, folder, key] of [["antwoorden van een persoon", "antwoorden", "answers"], ["bijstellingen door een persoon", ADJUSTMENTS_DIR, "adjustments"]] as const) {
    const recorded = await statementsRecorded(runDir, folder, key);
    if (recorded.count > 0) process.stdout.write(`${whatNl}: ${recorded.count} (${waysNl(recorded.count, recorded.viaTerminal, recorded.viaConversation)})\n`);
  }
  if (decisions) process.stdout.write(`besluiten over gebreken: ${decisions.decisions} (${waysNl(decisions.decisions, decisions.viaTerminal, decisions.viaConversation)}); buiten het zegel, als eigen laag ${decisions.sha256 ? decisions.sha256.slice(0, 12) : "zonder index"}\n`);
  if (check.outside.length > 0) process.stdout.write(`buiten het zegel, gemaakt na het verzegelen of afgeleid van wat erin staat (conceptrapport, handtekening, afgetekend rapport, besluiten, verklaring, nametingen): ${check.outside.length}\n`);
  if (check.osMetadata.length > 0) process.stdout.write(`buiten het zegel, metadata van het besturingssysteem: ${check.osMetadata.join(", ")}\n`);
  return problems.length === 0;
}
