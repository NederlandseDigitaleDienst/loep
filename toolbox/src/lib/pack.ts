import { createHash, randomUUID } from "node:crypto";
import { closeSync, existsSync, fsyncSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statfsSync, statSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { sha256, writeJson } from "./canonical.ts";
import { mayShare } from "./evidence-room.ts";
import { decodePicture } from "./picture-codec.ts";

/*
 * A finished run in one file. A run of hours leaves hundreds of megabytes behind: screenshots,
 * pages, observations and verdicts. Most of that compresses well, and much of it is the same
 * screenshot written twice under two names. `pack` puts every sealed file that a later reader does
 * not need in one archive, keyed by its own sha256, so a file that appears twice is stored once,
 * and removes those files from the folder. What a later reader needs to know what the run found
 * stays where it was: the evaluation, the verdicts, the dossiers and the measurement results, the
 * report, the summary.
 * The screenshots, the copies of pages and the raw observations go in the archive.
 *
 * The archive is read without unpacking the whole thing: a header names where the index stands,
 * and every file has an offset of its own. `unpackRun` puts the run back byte for byte.
 *
 * `audit pack --compact` makes archives that exist smaller (`commands/pack-compact.ts`): a screenshot in a
 * form that takes about half the room, and a file that more runs hold as a part beside the archive, in
 * `gepakt.delen/`. That part is one file on the disk with a name in every run that needs it (a hard link), so
 * a run is whole by itself: whoever copies one takes its parts along, and whoever deletes one leaves those of
 * the others where they are.
 *
 * The archive, gepakt.json and the summary are not part of the seal: they are made after it and
 * would otherwise turn a sealed run into a changed one. `verify` reads the archive and checks every
 * file in it against the seal, so an answer stays the same with and without packing.
 */

export const PACK_RECORD = "gepakt.json";
export const PACK_ARCHIVE = "gepakt.loep";
/** The record of an archive that is about to take the place of the old one: there only while the two change places. */
export const PACK_RECORD_NEXT = "gepakt.nieuw.json";
/** The files that more packed runs hold, each under its own sha256: one file on the disk with a name in every run. */
export const PACK_PARTS = "gepakt.delen";
/** Everything a pack puts beside the evidence: made after the seal, so never hashed for it. */
export const madeByPack = (name: string): boolean => name === PACK_RECORD || name === PACK_RECORD_NEXT || name === PACK_ARCHIVE || name.startsWith(`${PACK_PARTS}/`);
/** The small summary of a run that stays readable: site, date, version and the outcome per criterion, also after packing. */
export const SUMMARY_FILE = "samenvatting.json";
/** The steps that work on what stayed readable in a packed run, or that manage the pack itself. */
export const PACK_FRONT_COMMANDS = ["handout", "sign", "decide", "statement", "verify", "seal", "compare", "contribute", "pack", "unpack"] as const;

const MAGIC = "LOEPPAK1";
const HEADER_BYTES = 24;
/** Version 2 can hold pictures and parts. An older loep refuses it by its number, instead of misreading it. */
const INDEX_VERSION = 2;

/** How the bytes of a file are kept. The numbers stand in archives: one that is given out never gets another meaning. */
export const STORED = 0;
export const GZIP = 1;
/** A PNG as `picture-codec.ts` writes it; it comes back byte for byte. */
export const PICTURE = 2;
/** Not in the archive but in `gepakt.delen/<sha256>`, which starts with one byte for how its own bytes are kept. */
export const PART = 3;
export type PackMethod = typeof STORED | typeof GZIP | typeof PICTURE | typeof PART;

/** One file in the archive: its hash, where its bytes stand, how many, how many before packing, and how they are kept. */
export type PackEntry = [sha: string, offset: number, stored: number, raw: number, method: PackMethod];

export interface PackIndex {
  version: number;
  files: Record<string, PackEntry>;
  /** Every PNG was tried in its smaller form: one that is still a PNG does not get smaller. */
  picturesTried?: true;
}

export interface PackRecord {
  schema: "loep/gepakt/1";
  archive: string;
  archiveSha256: string;
  archiveBytes: number;
  /** The hash of the seal the packed files belong to. */
  sealSha256: string;
  files: number;
  blobs: number;
  rawBytes: number;
  packedAt: string;
  /** When the archive was made smaller, after it was packed. */
  compactedAt?: string;
  /** What the parts of this run take; other runs may use the same room. */
  partBytes?: number;
}

/** A number of bytes as a person reads it: "640 MB", "1,1 GB". */
export function sizeNl(bytes: number): string {
  const mb = bytes / 1024 / 1024;
  return mb >= 1000 ? `${(mb / 1024).toFixed(1).replace(".", ",")} GB` : `${Math.round(mb)} MB`;
}

/** Pictures, recordings and downloaded files: evidence, but never the thing a report is made from. */
const BINARY = /\.(?:png|jpe?g|webp|gif|bmp|ico|avif|tiff?|mp4|webm|mov|m4v|pdf|docx?|xlsx?|pptx?|odt|ods|odp|zip|epub)$/i;

/**
 * What stays readable in a packed run. Everything a later reader needs to know what the run found
 * stays: the evaluation, the verdicts, the dossiers and measurement results, the tasks of a
 * recheck, the report and the summary. What goes in the archive is what a report does not read:
 * the screenshots, the copies of pages, and the raw observations of the sessions. They are kept,
 * only not unpacked, and every step that needs them unpacks the run first.
 */
export function staysReadable(name: string): boolean {
  // The report is handed out and published, and a signature refers to it: it stays whole.
  if (name.startsWith("report/")) return true;
  // The mail of a run is read by whoever leads it, attachments included.
  if (name.startsWith("mailbox/")) return true;
  // The raw observations of the sessions go in whole: pictures, page frames and the JSON beside them.
  if (name.startsWith("observations/")) return false;
  // A copy of a page is no measurement; the facts, engines and probes beside it are JSON and stay.
  if (name.startsWith("pages/") && !name.endsWith(".json")) return false;
  if (name.startsWith("site-states/") && !name.endsWith(".json")) return false;
  if (name.startsWith("documents/") && !name.endsWith(".json")) return false;
  // Pictures and other binaries: the screenshots, the sheets of the gate, the files of a document.
  if (BINARY.test(name)) return false;
  return true;
}

/** The outcome per criterion, as an evaluation names it. */
interface SummaryCriterion {
  id: string;
  outcome?: string;
}

/**
 * Write the summary a run keeps beside its seal: which site, which day, which loep, and the
 * outcome per criterion. It is small enough to read from many runs at once, which is how two runs
 * of a site months apart are compared without unpacking either. It is written at the seal and
 * again at the pack, so every run has one. A run without an evaluation has nothing to summarize
 * and gets no file.
 */
export async function writeSummary(run: string): Promise<void> {
  const evaluationPath = join(run, "evaluation.json");
  if (!existsSync(evaluationPath)) return;
  const evaluation = JSON.parse(readFileSync(evaluationPath, "utf8")) as { site?: unknown; evaluatedAt?: string; criteria?: SummaryCriterion[]; purpose?: string; defects?: unknown[] };
  const manifestPath = join(run, "manifest.json");
  const manifest = existsSync(manifestPath) ? (JSON.parse(readFileSync(manifestPath, "utf8")) as { toolbox?: { version?: string } }) : null;
  const evaluatedAt = evaluation.evaluatedAt ?? "";
  const summary = {
    schema: "loep/samenvatting/1",
    site: evaluation.site ?? null,
    evaluatedAt,
    date: evaluatedAt.slice(0, 10),
    toolbox: manifest?.toolbox?.version ?? null,
    ...(evaluation.purpose ? { purpose: evaluation.purpose } : {}),
    defects: evaluation.defects?.length ?? 0,
    criteria: (evaluation.criteria ?? []).map((criterion) => ({ id: criterion.id, outcome: criterion.outcome ?? null })),
  };
  await writeJson(join(run, SUMMARY_FILE), summary);
}

export function isPacked(run: string): boolean {
  return existsSync(join(run, PACK_RECORD)) && existsSync(join(run, PACK_ARCHIVE));
}

/** What a packed run takes: its archive, and the parts beside it that other runs may use too. */
export const packedBytes = (record: PackRecord): number => record.archiveBytes + (record.partBytes ?? 0);

/** The record of a packed run, or null when the run is not packed. */
export function readPackRecord(run: string): PackRecord | null {
  return recordAt(join(run, PACK_RECORD));
}

/**
 * The record that belongs to the archive as it stands now. An interruption between the two renames of a
 * compaction leaves the new archive with the record of the old one, and the new record beside it.
 */
export function recordOfArchive(run: string, archiveSha256: string): PackRecord | null {
  return [PACK_RECORD, PACK_RECORD_NEXT].map((name) => recordAt(join(run, name))).find((record) => record?.archiveSha256 === archiveSha256) ?? null;
}

function recordAt(path: string): PackRecord | null {
  if (!existsSync(path)) return null;
  try {
    const record = JSON.parse(readFileSync(path, "utf8")) as Partial<PackRecord>;
    if (record.schema !== "loep/gepakt/1" || typeof record.archive !== "string" || typeof record.archiveSha256 !== "string") return null;
    return record as PackRecord;
  } catch {
    return null;
  }
}

export function sha256OfFile(path: string): string {
  const hash = createHash("sha256");
  const fd = openSync(path, "r");
  const buffer = Buffer.alloc(1 << 20);
  try {
    for (;;) {
      const read = readSync(fd, buffer, 0, buffer.length, null);
      if (read <= 0) break;
      hash.update(buffer.subarray(0, read));
    }
  } finally {
    closeSync(fd);
  }
  return hash.digest("hex");
}

/** Write the whole buffer: a single write may be short on a full disk or a signal, and the entries after it would point at the wrong bytes. */
export function writeAll(fd: number, buffer: Buffer, position: number | null = null): void {
  let done = 0;
  while (done < buffer.length) {
    done += writeSync(fd, buffer, done, buffer.length - done, position === null ? null : position + done);
  }
}

/** Read the whole buffer: a single read may be short on a network share. Returns how many bytes were read. */
function readAll(fd: number, buffer: Buffer, position: number): number {
  let done = 0;
  while (done < buffer.length) {
    const read = readSync(fd, buffer, done, buffer.length - done, position + done);
    if (read <= 0) break;
    done += read;
  }
  return done;
}

/** Leave room for the header, which can only be written when the index has its place. */
export function beginArchive(fd: number): number {
  writeAll(fd, Buffer.alloc(HEADER_BYTES));
  return HEADER_BYTES;
}

/** Write the index at `offset`, and the header that says where it stands. */
export function closeArchive(fd: number, offset: number, content: PackIndex): void {
  const index = gzipSync(Buffer.from(JSON.stringify(content)), { level: 6 });
  writeAll(fd, index);
  const header = Buffer.alloc(HEADER_BYTES);
  header.write(MAGIC, 0, "binary");
  header.writeBigUInt64LE(BigInt(offset), 8);
  header.writeBigUInt64LE(BigInt(index.length), 16);
  writeAll(fd, header, 0);
}

/** The bytes of a file as they were, from how they are kept. The caller checks the hash. */
export function unstore(method: PackMethod, bytes: Buffer): Buffer {
  if (method === GZIP) return gunzipSync(bytes);
  if (method === PICTURE) return decodePicture(bytes);
  if (method === STORED) return bytes;
  throw new Error(`${PACK_ARCHIVE} bewaart een bestand op een manier die deze loep niet kent (${String(method)})`);
}

/**
 * The temporary name of an archive: unique per process, so two packs of the same run cannot rename
 * each other's half archive into place. It still ends in `.tmp`, which the seal leaves out.
 */
export function temporaryArchive(archivePath: string): string {
  return `${archivePath}.${String(process.pid)}-${randomUUID().slice(0, 8)}.tmp`;
}

/** Remove temporary archives that a process which no longer runs left behind, and only those. */
export function removeStaleTemporaries(runDir: string): void {
  const prefix = `${PACK_ARCHIVE}.`;
  for (const name of readdirSync(runDir)) {
    if (!name.startsWith(prefix) || !name.endsWith(".tmp")) continue;
    const pid = Number(name.slice(prefix.length).split("-")[0]);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    try {
      process.kill(pid, 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") rmSync(join(runDir, name), { force: true });
    }
  }
}

/**
 * Pack a sealed run: one archive with every sealed file that a later reader does not need, then
 * remove those files. The caller checks the seal first; this function refuses a run that is not
 * sealed, but does not recompute the hashes itself.
 */
export async function packRun(run: string, now: Date = new Date()): Promise<PackRecord> {
  const runDir = resolve(run);
  if (isPacked(runDir)) throw new Error(`deze run is al ingepakt: ${join(runDir, PACK_ARCHIVE)}`);
  // A record without an archive is the one state where the files that were in it are gone: say that
  // here, instead of failing later on a stat of a file that is not there.
  if (existsSync(join(runDir, PACK_RECORD))) throw new Error(`${PACK_RECORD} zegt dat deze run ingepakt is, maar ${PACK_ARCHIVE} staat er niet meer; wat erin zat is niet terug te halen. Wat buiten het archief stond, staat er nog`);
  const sealPath = join(runDir, "evidence-index.json");
  if (!existsSync(sealPath)) throw new Error("deze run is niet verzegeld; pak alleen een run in die klaar is");
  const sealed = JSON.parse(readFileSync(sealPath, "utf8")) as { files: Record<string, string> };
  const files = sealed.files ?? {};
  const names = Object.keys(files).sort().filter((name) => !staysReadable(name));
  if (names.length === 0) throw new Error("deze run heeft geen bestanden om in te pakken");
  const archivePath = join(runDir, PACK_ARCHIVE);
  removeStaleTemporaries(runDir);
  // Parts without a record are left from an unpacking that stopped at its last step.
  rmSync(join(runDir, PACK_PARTS), { recursive: true, force: true });
  const temporary = temporaryArchive(archivePath);
  const entries: Record<string, PackEntry> = {};
  const blobs = new Map<string, PackEntry>();
  let offset = HEADER_BYTES;
  let rawBytes = 0;
  const counted = new Set<string>();
  try {
    const fd = openSync(temporary, "wx", 0o600);
    try {
      beginArchive(fd);
      for (const name of names) {
        const hash = files[name]!;
        // What the file takes now: the report of the pack says what it saved. A file with two names takes its room once.
        const now = statSync(join(runDir, name));
        if (!counted.has(`${now.dev}:${now.ino}`)) rawBytes += now.size;
        counted.add(`${now.dev}:${now.ino}`);
        const known = blobs.get(hash);
        // The same bytes under two names are one blob, whether the sweep made them one file or not.
        if (known) {
          entries[name] = known;
          continue;
        }
        const data = readFileSync(join(runDir, name));
        const gzip = gzipSync(data, { level: 6 });
        const compressed = gzip.length < data.length;
        const stored = compressed ? gzip : data;
        const entry: PackEntry = [hash, offset, stored.length, data.length, compressed ? 1 : 0];
        writeAll(fd, stored);
        offset += stored.length;
        blobs.set(hash, entry);
        entries[name] = entry;
      }
      closeArchive(fd, offset, { version: 1, files: entries });
      // The archive becomes the only copy of what is in it: put it on the disk before anything else happens.
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temporary, archivePath);
    // The originals go only after the archive has read itself back: from then on it is the only
    // copy, and a short write or a slip in the index would otherwise be found too late.
    const reader = openPack(runDir);
    if (reader === null) throw new Error(`${PACK_ARCHIVE} staat er niet na het schrijven`);
    try {
      if (reader.names().join("\n") !== names.join("\n")) throw new Error(`${PACK_ARCHIVE} noemt niet dezelfde bestanden als het zegel`);
      for (const name of names) reader.read(name);
    } finally {
      reader.close();
    }
    // The archive is on the disk under its own name before the files that are in it go.
    fsyncDir(runDir);
  } catch (error) {
    // A disk that fills up halfway leaves a half archive: it is no run, and its room is needed for a second try.
    rmSync(temporary, { force: true });
    throw error;
  }
  // The summary is made before the files go: it reads the evaluation and the manifest, which may be
  // packed themselves in a later pass. It stays readable after packing, for comparing runs over time.
  await writeSummary(runDir);
  const archiveBytes = statSync(archivePath).size;
  const record: PackRecord = {
    schema: "loep/gepakt/1",
    archive: PACK_ARCHIVE,
    archiveSha256: sha256OfFile(archivePath),
    archiveBytes,
    sealSha256: sha256OfFile(sealPath),
    files: names.length,
    blobs: blobs.size,
    rawBytes,
    packedAt: now.toISOString(),
  };
  // The record first, so a run that is interrupted halfway still looks packed: unpacking restores
  // what was removed, and both orderings end in the same run. A disk that fills up before this
  // point leaves every original file where it was; the half archive is no run.
  await writeJson(join(runDir, PACK_RECORD), record);
  for (const name of names) {
    try {
      unlinkSync(join(runDir, name));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  pruneEmptyDirs(runDir);
  return record;
}

/** Free bytes on the volume of a path, or null when the system does not say. */
export function freeBytes(path: string): number | null {
  try {
    const stats = statfsSync(path);
    return Number(stats.bavail) * Number(stats.bsize);
  } catch {
    return null;
  }
}

/** Make `path` a second name of `first`; false when this file system does not do that, and the caller writes the bytes. */
export function linked(first: string, temporary: string, path: string): boolean {
  try {
    rmSync(temporary, { force: true });
    linkSync(first, temporary);
    renameSync(temporary, path);
    // A second try finds `path` as a name of the same file already; the rename then leaves the temporary name.
    rmSync(temporary, { force: true });
    return true;
  } catch {
    rmSync(temporary, { force: true });
    return false;
  }
}

/** Put the names in a folder on the disk, so a power loss cannot keep an unlink while losing what was written beside it. */
export function fsyncDir(path: string): void {
  try {
    const fd = openSync(path, "r");
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch {
    // A file system that will not sync a folder still gets the files themselves synced.
  }
}

/** Remove the folders a packed run left empty, but never the run itself. */
function pruneEmptyDirs(dir: string): boolean {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const path = join(dir, entry.name);
    if (pruneEmptyDirs(path)) rmSync(path, { recursive: true, force: true });
  }
  return readdirSync(dir).length === 0;
}

export interface PackReader {
  index: PackIndex;
  names(): string[];
  /** A file as it was, checked against its hash. */
  read(name: string): Buffer;
  /** The bytes as they are kept, and how. */
  kept(name: string): { method: PackMethod; bytes: Buffer };
  close(): void;
}

/** Open the archive of a packed run without unpacking it: the index and one file at a time. */
export function openPack(run: string): PackReader | null {
  const archivePath = join(run, PACK_ARCHIVE);
  if (!existsSync(archivePath)) return null;
  const fd = openSync(archivePath, "r");
  try {
    const header = Buffer.alloc(HEADER_BYTES);
    if (readAll(fd, header, 0) !== HEADER_BYTES || header.toString("binary", 0, 8) !== MAGIC) throw new Error(`${PACK_ARCHIVE} is geen archief van loep`);
    const indexOffset = Number(header.readBigUInt64LE(8));
    const indexLength = Number(header.readBigUInt64LE(16));
    const packed = Buffer.alloc(indexLength);
    if (readAll(fd, packed, indexOffset) !== indexLength) throw new Error(`${PACK_ARCHIVE}: de index staat er niet helemaal`);
    const index = JSON.parse(gunzipSync(packed).toString("utf8")) as PackIndex;
    if (index.version !== 1 && index.version !== INDEX_VERSION) throw new Error(`${PACK_ARCHIVE}: versie ${String(index.version)} wordt niet gelezen`);
    const keptBytes = (name: string): { method: PackMethod; bytes: Buffer } => {
      const entry = index.files[name];
      if (entry === undefined) throw new Error(`${name} staat niet in ${PACK_ARCHIVE}`);
      const [sha, offset, stored, , method] = entry;
      if (method === PART) {
        const path = join(run, PACK_PARTS, sha);
        if (!existsSync(path)) throw new Error(`${name} hoort in ${PACK_PARTS}/${sha}, en dat bestand is er niet; kopieer een ingepakt onderzoek altijd met die map erbij`);
        const part = readFileSync(path);
        return { method: part[0] as PackMethod, bytes: part.subarray(1) };
      }
      const bytes = Buffer.alloc(stored);
      if (readAll(fd, bytes, offset) !== stored) throw new Error(`${name} staat niet helemaal in ${PACK_ARCHIVE}`);
      return { method, bytes };
    };
    return {
      index,
      kept: keptBytes,
      names: () => Object.keys(index.files).sort(),
      read: (name: string) => {
        const entry = index.files[name];
        if (entry === undefined) throw new Error(`${name} staat niet in ${PACK_ARCHIVE}`);
        const [, , , raw] = entry;
        const kept = keptBytes(name);
        const data = unstore(kept.method, kept.bytes);
        if (data.length !== raw || sha256(data) !== entry[0]) throw new Error(`${name} in ${PACK_ARCHIVE} klopt niet meer met zijn hash`);
        return data;
      },
      close: () => closeSync(fd),
    };
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

/**
 * Put a packed run back, byte for byte, and remove the archive. Every file is checked against its
 * hash. A disk that is too full stops this before a byte is written, and a write that fails on the
 * way leaves the archive where it is: the run stays packed and a second try picks up the same
 * archive. The archive goes only after every file is written and checked.
 */
export function unpackRun(run: string, freeRoom: (path: string) => number | null = freeBytes): { files: number; bytes: number } {
  const runDir = resolve(run);
  const reader = openPack(runDir);
  if (reader === null) {
    if (existsSync(join(runDir, PACK_RECORD))) throw new Error(`${PACK_RECORD} zegt dat deze run ingepakt is, maar ${PACK_ARCHIVE} staat er niet meer; wat erin zat is niet terug te halen`);
    throw new Error("deze run is niet ingepakt; er is geen archief om uit te pakken");
  }
  // What the archive takes when unpacked. The archive's own bytes are already spent, and every file
  // is written as .tmp and renamed, so this much has to be free on top of what is there now. A disk
  // that fills up halfway through is worse than a refusal: the unpacked files would be there while
  // the archive, the only complete copy, is gone. A second try rewrites the files that are there
  // already, so its peak can be a largest-file higher; that ends in a write error, never in loss.
  // What may share its bytes on the disk does so again (see evidence-room.ts): those bytes count once.
  const shared = new Map<string, string>();
  let needed = 0;
  for (const name of reader.names()) {
    const [sha, , , raw] = reader.index.files[name]!;
    if (mayShare(name) && shared.has(sha)) continue;
    if (mayShare(name)) shared.set(sha, name);
    needed += raw;
  }
  const free = freeRoom(runDir);
  if (free !== null && free < needed) {
    reader.close();
    throw new Error(`niet genoeg schijfruimte om uit te pakken: ${sizeNl(needed)} nodig, ${sizeNl(free)} vrij. Het archief blijft staan; maak ruimte en probeer opnieuw met: loep audit unpack --run ${runDir}`);
  }
  let files = 0;
  let bytes = 0;
  try {
    for (const name of reader.names()) {
      const path = join(runDir, name);
      mkdirSync(dirname(path), { recursive: true });
      const temporary = `${path}.tmp`;
      const [sha, , , raw] = reader.index.files[name]!;
      const first = mayShare(name) ? shared.get(sha)! : name;
      // The first name was written, checked and put on the disk earlier in this loop.
      if (first !== name && linked(join(runDir, first), temporary, path)) {
        files += 1;
        bytes += raw;
        continue;
      }
      const data = reader.read(name);
      try {
        // Each file goes to the disk before the archive, the only other copy, is allowed to go.
        const out = openSync(temporary, "w");
        try {
          writeAll(out, data);
          fsyncSync(out);
        } finally {
          closeSync(out);
        }
        renameSync(temporary, path);
      } catch (error) {
        // A half-written file takes room that the next try needs: remove it before letting the error out.
        rmSync(temporary, { force: true });
        throw error;
      }
      files += 1;
      bytes += data.length;
    }
  } finally {
    reader.close();
  }
  fsyncDir(runDir);
  // The record goes before the archive: a crash between the two then leaves a run that is complete
  // and an archive that no reader looks at, instead of a record that claims what is already back.
  rmSync(join(runDir, PACK_RECORD), { force: true });
  rmSync(join(runDir, PACK_ARCHIVE), { force: true });
  rmSync(join(runDir, PACK_RECORD_NEXT), { force: true });
  // Other runs keep their own names for these parts.
  rmSync(join(runDir, PACK_PARTS), { recursive: true, force: true });
  fsyncDir(runDir);
  return { files, bytes };
}
