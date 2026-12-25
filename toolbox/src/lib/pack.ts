import { createHash, randomUUID } from "node:crypto";
import { closeSync, existsSync, fsyncSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statfsSync, statSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { sha256, writeJson } from "./canonical.ts";
import { mayShare } from "./evidence-room.ts";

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
 * The archive, gepakt.json and the summary are not part of the seal: they are made after it and
 * would otherwise turn a sealed run into a changed one. `verify` reads the archive and checks every
 * file in it against the seal, so an answer stays the same with and without packing.
 */

export const PACK_RECORD = "gepakt.json";
export const PACK_ARCHIVE = "gepakt.loep";
/** The small summary of a run that stays readable: site, date, version and the outcome per criterion, also after packing. */
export const SUMMARY_FILE = "samenvatting.json";
/** The steps that work on what stayed readable in a packed run, or that manage the pack itself. */
export const PACK_FRONT_COMMANDS = ["handout", "sign", "decide", "statement", "verify", "seal", "compare", "contribute", "pack", "unpack"] as const;

const MAGIC = "LOEPPAK1";
const HEADER_BYTES = 24;
const INDEX_VERSION = 1;

/** One file in the archive: its hash, where its bytes stand, how many, how many before packing, and whether they are compressed. */
export type PackEntry = [sha: string, offset: number, stored: number, raw: number, compressed: 0 | 1];

export interface PackIndex {
  version: number;
  files: Record<string, PackEntry>;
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

/** The record of a packed run, or null when the run is not packed. */
export function readPackRecord(run: string): PackRecord | null {
  const path = join(run, PACK_RECORD);
  if (!existsSync(path)) return null;
  try {
    const record = JSON.parse(readFileSync(path, "utf8")) as Partial<PackRecord>;
    if (record.schema !== "loep/gepakt/1" || typeof record.archive !== "string" || typeof record.archiveSha256 !== "string") return null;
    return record as PackRecord;
  } catch {
    return null;
  }
}

function sha256OfFile(path: string): string {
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
function writeAll(fd: number, buffer: Buffer, position: number | null = null): void {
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

/**
 * The temporary name of an archive: unique per process, so two packs of the same run cannot rename
 * each other's half archive into place. It still ends in `.tmp`, which the seal leaves out.
 */
function temporaryArchive(archivePath: string): string {
  return `${archivePath}.${String(process.pid)}-${randomUUID().slice(0, 8)}.tmp`;
}

/** Remove temporary archives that a process which no longer runs left behind, and only those. */
function removeStaleTemporaries(runDir: string): void {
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
  const temporary = temporaryArchive(archivePath);
  const entries: Record<string, PackEntry> = {};
  const blobs = new Map<string, PackEntry>();
  let offset = HEADER_BYTES;
  let rawBytes = 0;
  const counted = new Set<string>();
  try {
    const fd = openSync(temporary, "wx", 0o600);
    try {
      writeAll(fd, Buffer.alloc(HEADER_BYTES));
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
      const index = gzipSync(Buffer.from(JSON.stringify({ version: INDEX_VERSION, files: entries } satisfies PackIndex)), { level: 6 });
      const indexOffset = offset;
      writeAll(fd, index);
      const header = Buffer.alloc(HEADER_BYTES);
      header.write(MAGIC, 0, "binary");
      header.writeBigUInt64LE(BigInt(indexOffset), 8);
      header.writeBigUInt64LE(BigInt(index.length), 16);
      writeAll(fd, header, 0);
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
function linked(first: string, temporary: string, path: string): boolean {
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
function fsyncDir(path: string): void {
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
  read(name: string): Buffer;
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
    if (index.version !== INDEX_VERSION) throw new Error(`${PACK_ARCHIVE}: versie ${String(index.version)} wordt niet gelezen`);
    return {
      index,
      names: () => Object.keys(index.files).sort(),
      read: (name: string) => {
        const entry = index.files[name];
        if (entry === undefined) throw new Error(`${name} staat niet in ${PACK_ARCHIVE}`);
        const [, offset, stored, raw, compressed] = entry;
        const buffer = Buffer.alloc(stored);
        if (readAll(fd, buffer, offset) !== stored) throw new Error(`${name} staat niet helemaal in ${PACK_ARCHIVE}`);
        const data = compressed === 1 ? gunzipSync(buffer) : buffer;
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
  const shared = new Map<number, string>();
  let needed = 0;
  for (const name of reader.names()) {
    const [, offset, , raw] = reader.index.files[name]!;
    if (mayShare(name) && shared.has(offset)) continue;
    if (mayShare(name)) shared.set(offset, name);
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
      const [, offset, , raw] = reader.index.files[name]!;
      const first = mayShare(name) ? shared.get(offset)! : name;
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
  fsyncDir(runDir);
  return { files, bytes };
}
