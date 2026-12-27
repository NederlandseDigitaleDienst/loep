import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { sha256 } from "../lib/canonical.ts";
import { beginArchive, closeArchive, freeBytes, fsyncDir, isPacked, linked, openPack, PACK_ARCHIVE, PACK_PARTS, PACK_RECORD, PACK_RECORD_NEXT, PART, PICTURE, readPackRecord, recordOfArchive, removeStaleTemporaries, sha256OfFile, sizeNl, temporaryArchive, unstore, writeAll, type PackEntry, type PackIndex, type PackMethod, type PackReader, type PackRecord } from "../lib/pack.ts";
import { PicturePool } from "../lib/picture-pool.ts";
import { SEAL_INDEX } from "../lib/seal.ts";

/*
 * `audit pack --compact`: archives that exist, smaller, with nothing less in them. Two things take the room:
 * screenshots, which `picture-codec.ts` keeps in about half of it, and files that more runs of a site hold,
 * which become one file on the disk with a name in every run (`gepakt.delen/`).
 *
 * Every file still comes back byte for byte, so the seal stays as it is and `audit verify` checks it as before.
 * The old archive goes only when the new one stands on the disk, every picture in it was turned back into a
 * file with the hash of the seal, and the bytes on the disk were read back. An interruption before that leaves
 * the old archive; one between the two renames leaves both records, and every reader takes the one that fits.
 */

/** Smaller than this a file of its own takes about as much room as it saves: a disk gives out blocks of 4 KB. */
const SHARE_FROM = 8 * 1024;
/** Room that stays free, for whatever else runs on the machine. */
const SPARE_BYTES = 512 * 1024 * 1024;
/** How many pictures a dry run really makes smaller, to say what the rest will do. */
const SAMPLE = 96;

export interface CompactOptions {
  dryRun?: boolean | undefined;
  atOnce?: number | undefined;
  freeRoom?: (path: string) => number | null;
  say?: (line: string) => void;
  /** For the test of an interruption: called just before each step that changes what a reader sees. */
  step?: (name: "before-archive" | "before-record") => void;
}

export interface Compacted {
  runs: number;
  /** What the archives and their parts took before and after; a part in more runs counts once. */
  before: number;
  after: number;
  /** Archives with nothing left to win. */
  already: number;
  changed: string[];
  passed: { run: string; whyNl: string }[];
  failed: { run: string; whyNl: string }[];
  /** Of a dry run: what is the same in more runs, what the pictures are now, and what a sample of them became. */
  estimate: { shared: number; pictures: number; sampled: number; ratio: number; spread: number; minutes: number } | null;
}

/** The packed runs under a folder. A folder with a seal or an archive is a run, and nothing below it is one. */
export function packedRunsUnder(root: string): string[] {
  if (!existsSync(root) || !statSync(root).isDirectory()) throw new Error(`${root} bestaat niet of is geen map`);
  const runs: string[] = [];
  const walk = (dir: string, depth: number): void => {
    if (isPacked(dir)) return void runs.push(dir);
    if (depth >= 6 || existsSync(join(dir, SEAL_INDEX)) || existsSync(join(dir, "manifest.json"))) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      // empty: a folder that may not be read holds no run that could be made smaller
      return;
    }
    for (const entry of entries) if (entry.isDirectory() && !entry.name.startsWith(".") && entry.name !== "node_modules") walk(join(dir, entry.name), depth + 1);
  };
  walk(resolve(root), 0);
  return runs;
}

const isPicture = (name: string): boolean => /\.png$/i.test(name);

/** The files of an archive, one name for each content. */
function contents(index: PackIndex): Map<string, { name: string; entry: PackEntry }> {
  const found = new Map<string, { name: string; entry: PackEntry }>();
  for (const [name, entry] of Object.entries(index.files)) {
    const known = found.get(entry[0]);
    // The same bytes can have a name that says picture and one that does not.
    if (known === undefined || (isPicture(name) && !isPicture(known.name))) found.set(entry[0], { name, entry });
  }
  return found;
}

function withPack<T>(run: string, use: (pack: PackReader) => T): T {
  const pack = openPack(run);
  if (pack === null) throw new Error(`${PACK_ARCHIVE} is er niet meer`);
  try {
    return use(pack);
  } finally {
    pack.close();
  }
}

/** What an archive takes with its parts, where a part that `seen` already holds is not counted again. */
function roomOf(run: string, seen: Set<string>): number {
  let bytes = statSync(join(run, PACK_ARCHIVE)).size;
  const parts = join(run, PACK_PARTS);
  for (const name of existsSync(parts) ? readdirSync(parts) : []) {
    const { dev, ino, size } = statSync(join(parts, name));
    if (seen.has(`${dev}:${ino}`)) continue;
    seen.add(`${dev}:${ino}`);
    bytes += size;
  }
  return bytes;
}

/** What is known of all runs together while they are done one after another. */
interface Shared {
  /** In how many runs a content stands. */
  runsOf: Map<string, number>;
  /** Where a part of that content stands already. */
  partAt: Map<string, string>;
  /** Parts whose bytes were turned back into the file with that hash, in this process. */
  tried: Set<string>;
}

const toShare = (shared: Shared, entry: PackEntry): boolean => entry[3] >= SHARE_FROM && (shared.runsOf.get(entry[0]) ?? 0) > 1;

/** Whether this archive can still get smaller. */
function hasWork(index: PackIndex, shared: Shared): boolean {
  for (const { name, entry } of contents(index).values()) {
    if (entry[4] !== PART && toShare(shared, entry)) return true;
    if (index.picturesTried !== true && isPicture(name) && entry[4] !== PICTURE && entry[4] !== PART) return true;
  }
  return false;
}

/** Finish or forget what an interruption left between the two renames, and remove half-written files. */
function settle(run: string): void {
  removeStaleTemporaries(run);
  const next = join(run, PACK_RECORD_NEXT);
  if (!existsSync(next)) return;
  const record = recordOfArchive(run, sha256OfFile(join(run, PACK_ARCHIVE)));
  // Neither record fits an archive that broke: leave everything for whoever looks into it.
  if (record === null) throw new Error("het archief past bij geen van beide lijsten; kijk met: loep audit verify --run <run>");
  if (record.archiveSha256 === readPackRecord(run)?.archiveSha256) rmSync(next);
  else renameSync(next, join(run, PACK_RECORD));
  fsyncDir(run);
}

/** Remove parts of this run that its archive does not name: left by an interruption. Other runs keep their own names for them. */
function sweepParts(run: string): void {
  const parts = join(run, PACK_PARTS);
  if (!existsSync(parts)) return;
  const named = withPack(run, ({ index }) => new Set(Object.values(index.files).filter((entry) => entry[4] === PART).map((entry) => entry[0])));
  for (const name of readdirSync(parts)) if (!named.has(name)) rmSync(join(parts, name));
  if (named.size === 0) rmSync(parts, { recursive: true });
}

function writeSynced(path: string, bytes: Buffer[]): void {
  const fd = openSync(path, "w", 0o600);
  try {
    for (const part of bytes) writeAll(fd, part);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** A content with how it is kept from now on. Without a method another run has it as a part already. */
type Made = { entry: PackEntry; method: PackMethod; bytes: Buffer } | { entry: PackEntry; method: null };

/** Every content of an archive in order, with its smaller form made ahead on the other cores. */
async function* smaller(pack: PackReader, shared: Shared, pool: PicturePool): AsyncGenerator<Made> {
  const waiting: Promise<Made>[] = [];
  /** A part an earlier run of this command made: linked to only when it still gives the right file. */
  const partHolds = async (path: string, sha: string): Promise<boolean> => {
    try {
      const part = readFileSync(path);
      const [method, bytes] = [part[0] as PackMethod, part.subarray(1)];
      return (method === PICTURE ? await pool.hash(bytes) : sha256(unstore(method, bytes))) === sha;
    } catch {
      // empty: a part that is gone or broken is no part; this run then makes its own
      return false;
    }
  };
  const make = async (name: string, entry: PackEntry): Promise<Made> => {
    const kept = pack.kept(name);
    if (kept.method === PICTURE) {
      if ((await pool.hash(kept.bytes)) !== entry[0]) throw new Error(`${name} in ${PACK_ARCHIVE} klopt niet meer met zijn hash`);
      return { entry, ...kept };
    }
    const file = unstore(kept.method, kept.bytes);
    if (sha256(file) !== entry[0]) throw new Error(`${name} in ${PACK_ARCHIVE} klopt niet meer met zijn hash`);
    if (pack.index.picturesTried !== true && isPicture(name)) {
      const { bytes } = await pool.encode(file, entry[0]);
      if (bytes !== null && bytes.length < kept.bytes.length) return { entry, method: PICTURE, bytes };
    }
    return { entry, ...kept };
  };
  try {
    for (const { name, entry } of contents(pack.index).values()) {
      // A part that another run already has needs no bytes: only a name.
      const part = toShare(shared, entry) ? shared.partAt.get(entry[0]) : undefined;
      const linkOrMake = async (path: string): Promise<Made> => {
        if (!shared.tried.has(entry[0]) && !(await partHolds(path, entry[0]))) return make(name, entry);
        shared.tried.add(entry[0]);
        return { entry, method: null };
      };
      const next = part === undefined ? make(name, entry) : linkOrMake(part);
      // An error is thrown where the content is asked for; until then it is not an unhandled one.
      next.catch(() => undefined);
      waiting.push(next);
      // Ahead far enough that one long picture does not leave the other cores idle.
      if (waiting.length > pool.atOnce * 8) yield await waiting.shift()!;
    }
    while (waiting.length > 0) yield await waiting.shift()!;
  } finally {
    await Promise.allSettled(waiting);
  }
}

async function compactRun(run: string, shared: Shared, pool: PicturePool, step: NonNullable<CompactOptions["step"]>): Promise<void> {
  const archivePath = join(run, PACK_ARCHIVE);
  const parts = join(run, PACK_PARTS);
  const record = readPackRecord(run);
  if (record === null) throw new Error(`${PACK_RECORD} is niet te lezen`);
  const was = statSync(archivePath);
  if (sha256OfFile(archivePath) !== record.archiveSha256) throw new Error("het archief is veranderd sinds het inpakken; kijk met: loep audit verify --run <run>");
  const temporary = temporaryArchive(archivePath);
  const pack = openPack(run)!;
  const written: { offset: number; stored: number; sha: string }[] = [];
  const entries = new Map<string, PackEntry>();
  const newParts = new Map<string, string>();
  try {
    const fd = openSync(temporary, "wx", 0o600);
    let offset: number;
    try {
      offset = beginArchive(fd);
      for await (const made of smaller(pack, shared, pool)) {
        const [sha, , , raw] = made.entry;
        if (toShare(shared, made.entry)) {
          mkdirSync(parts, { recursive: true });
          const own = join(parts, sha);
          const other = shared.partAt.get(sha);
          const fits = other !== undefined && shared.tried.has(sha) && existsSync(other);
          // A disk of its own, or a file system without links: the run then gets the bytes itself.
          if (!(fits && (other === own || linked(other, `${own}.${String(process.pid)}.tmp`, own)))) {
            const bytes = made.method === null ? readFileSync(other!) : Buffer.concat([Buffer.from([made.method]), made.bytes]);
            const half = `${own}.${String(process.pid)}.tmp`;
            writeSynced(half, [bytes]);
            if (sha256(readFileSync(half)) !== sha256(bytes)) throw new Error("wat op de schijf staat is niet wat er is geschreven");
            renameSync(half, own);
          }
          newParts.set(sha, own);
          entries.set(sha, [sha, 0, statSync(own).size, raw, PART]);
        } else {
          const { method, bytes } = made as { method: PackMethod; bytes: Buffer };
          writeAll(fd, bytes);
          entries.set(sha, [sha, offset, bytes.length, raw, method]);
          written.push({ offset, stored: bytes.length, sha: sha256(bytes) });
          offset += bytes.length;
        }
      }
      const files = Object.fromEntries(Object.entries(pack.index.files).map(([name, [sha]]) => [name, entries.get(sha)!]));
      closeArchive(fd, offset, { version: 2, files, picturesTried: true });
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    // What each picture turns back into was tried before it was written; this is what the disk made of it.
    const back = openSync(temporary, "r");
    try {
      for (const { offset: at, stored, sha } of written) {
        const bytes = Buffer.alloc(stored);
        let done = 0;
        for (let read = 1; done < stored && read > 0; done += read) read = readSync(back, bytes, done, stored - done, at + done);
        if (sha256(bytes) !== sha) throw new Error("wat op de schijf staat is niet wat er is geschreven");
      }
    } finally {
      closeSync(back);
    }
    if (existsSync(parts)) fsyncDir(parts);
    const now = statSync(archivePath, { throwIfNoEntry: false });
    if (now === undefined || now.ino !== was.ino || now.mtimeMs !== was.mtimeMs || now.size !== was.size) throw new Error("het onderzoek is intussen uitgepakt of veranderd");

    const next: PackRecord = { ...record, archiveSha256: sha256OfFile(temporary), archiveBytes: statSync(temporary).size, partBytes: [...newParts.values()].reduce((sum, path) => sum + statSync(path).size, 0), compactedAt: new Date().toISOString() };
    writeSynced(join(run, PACK_RECORD_NEXT), [Buffer.from(`${JSON.stringify(next, null, 2)}\n`)]);
    fsyncDir(run);
    step("before-archive");
    renameSync(temporary, archivePath);
    fsyncDir(run);
    step("before-record");
    renameSync(join(run, PACK_RECORD_NEXT), join(run, PACK_RECORD));
    fsyncDir(run);
  } catch (error) {
    rmSync(temporary, { force: true });
    try {
      sweepParts(run);
    } catch {
      // empty: the error that stopped this run is the one to tell; the next time removes what is left
    }
    throw error;
  } finally {
    pack.close();
  }
  for (const [sha, path] of newParts) {
    shared.partAt.set(sha, path);
    shared.tried.add(sha);
  }
  sweepParts(run);
}

/**
 * What a dry run says: which files more runs hold is counted, and what the pictures become is measured on a
 * sample. Larger pictures have more chance to be in it, so the mean of the ratios is that of all bytes.
 */
async function estimate(runs: string[], shared: Shared, pool: PicturePool): Promise<NonNullable<Compacted["estimate"]>> {
  const seen = new Set<string>();
  const pictures: { run: string; name: string; stored: number }[] = [];
  let double = 0;
  for (const run of runs) {
    withPack(run, ({ index }) => {
      for (const { name, entry } of contents(index).values()) {
        if (entry[4] === PART) {
          seen.add(entry[0]);
          continue;
        }
        if (toShare(shared, entry)) {
          if (seen.has(entry[0]) || shared.partAt.has(entry[0])) {
            double += entry[2];
            continue;
          }
          seen.add(entry[0]);
        }
        if (index.picturesTried !== true && isPicture(name) && entry[4] !== PICTURE) pictures.push({ run, name, stored: entry[2] });
      }
    });
  }
  const total = pictures.reduce((sum, { stored }) => sum + stored, 0);
  const chosen: typeof pictures = [];
  let passed = 0;
  for (const picture of pictures) {
    passed += picture.stored;
    // Evenly over the bytes: the same picture once at most, however large it is.
    if (passed > ((chosen.length + 0.5) * total) / SAMPLE) chosen.push(picture);
  }
  const results = await Promise.all(
    chosen.map(async ({ run, name, stored }) => {
      const file = withPack(run, (pack) => pack.read(name));
      const { bytes, ms } = await pool.encode(file, sha256(file));
      return { ratio: Math.min(1, (bytes?.length ?? stored) / stored), msPerByte: ms / stored };
    }),
  );
  const mean = (values: number[]): number => (values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length);
  const ratio = results.length === 0 ? 1 : mean(results.map((result) => result.ratio));
  const spread = results.length < 2 ? 0 : 2 * Math.sqrt(mean(results.map((result) => (result.ratio - ratio) ** 2)) / (results.length - 1));
  return { shared: double, pictures: total, sampled: results.length, ratio, spread, minutes: (mean(results.map((result) => result.msPerByte)) * total) / pool.atOnce / 60_000 };
}

export async function compactPacks(root: string, options: CompactOptions = {}): Promise<Compacted> {
  const freeRoom = options.freeRoom ?? freeBytes;
  const say = options.say ?? (() => undefined);
  const result: Compacted = { runs: 0, before: 0, after: 0, already: 0, changed: [], passed: [], failed: [], estimate: null };
  const shared: Shared = { runsOf: new Map(), partAt: new Map(), tried: new Set() };
  const fail = (run: string, error: unknown): void => void result.failed.push({ run, whyNl: (error as Error).message });

  const runs: { run: string; size: number }[] = [];
  const counted = new Set<string>();
  for (const run of packedRunsUnder(root)) {
    try {
      if (options.dryRun !== true) settle(run);
      const index = withPack(run, (pack) => pack.index);
      for (const [sha, { entry }] of contents(index)) {
        shared.runsOf.set(sha, (shared.runsOf.get(sha) ?? 0) + 1);
        if (entry[4] === PART) shared.partAt.set(sha, join(run, PACK_PARTS, sha));
      }
      const size = roomOf(run, counted);
      result.before += size;
      runs.push({ run, size });
    } catch (error) {
      fail(run, error);
    }
  }
  result.runs = runs.length;
  result.after = result.before;
  // The smallest first: each makes room for the next, which stands beside its old archive for a while.
  runs.sort((a, b) => a.size - b.size);

  const pool = new PicturePool(options.atOnce);
  try {
    if (options.dryRun === true) {
      result.estimate = await estimate(runs.map(({ run }) => run), shared, pool);
      return result;
    }
    for (const [index, { run, size }] of runs.entries()) {
      try {
        if (!withPack(run, (pack) => hasWork(pack.index, shared))) {
          result.already += 1;
          continue;
        }
        const free = freeRoom(run);
        if (free !== null && free < size + SPARE_BYTES) {
          result.passed.push({ run, whyNl: `heeft tijdelijk tot ${sizeNl(size)} extra nodig, en er is ${sizeNl(free)} vrij` });
          continue;
        }
        await compactRun(run, shared, pool, options.step ?? (() => undefined));
        result.changed.push(run);
        say(`${String(index + 1)} van ${String(runs.length)}: ${run}, archief van ${sizeNl(size)}`);
      } catch (error) {
        fail(run, error);
      }
    }
  } finally {
    await pool.close();
  }
  const after = new Set<string>();
  result.after = runs.reduce((sum, { run }) => sum + (isPacked(run) ? roomOf(run, after) : 0), 0);
  return result;
}

/** What happened or what would, for a person. */
export function compactedNl(result: Compacted, root: string): string {
  if (result.runs === 0 && result.failed.length === 0) return `geen ingepakte onderzoeken onder ${root}\n`;
  const lines: string[] = [];
  const percent = (part: number): string => `${String(Math.round(part * 100))}%`;
  if (result.estimate !== null) {
    const { shared, pictures, sampled, ratio, spread, minutes } = result.estimate;
    const won = (factor: number): number => shared + pictures * (1 - Math.min(1, factor));
    lines.push(`droge proef over ${String(result.runs)} ingepakte onderzoeken, samen ${sizeNl(result.before)}; er is niets veranderd`);
    lines.push(`naar schatting komt ${sizeNl(won(ratio))} vrij (${sizeNl(won(ratio + spread))} tot ${sizeNl(won(ratio - spread))}), en blijft ${sizeNl(result.before - won(ratio))} over`);
    lines.push(`- ${sizeNl(shared)} is dezelfde inhoud in meer dan één onderzoek; dat is geteld`);
    if (sampled > 0) {
      lines.push(`- ${sizeNl(pictures)} aan andere beelden wordt ${percent(1 - ratio)} kleiner; dat is gemeten aan ${String(sampled)} beelden`);
      lines.push(`- het duurt ongeveer ${minutes < 90 ? minutes < 1.5 ? "een minuut" : `${String(Math.round(minutes))} minuten` : `${(minutes / 60).toFixed(1).replace(".", ",")} uur`}; onderbreken mag, een tweede keer gaat verder waar het bleef`);
    }
  } else {
    lines.push(`${String(result.changed.length)} van ${String(result.runs)} archieven kleiner gemaakt: samen van ${sizeNl(result.before)} naar ${sizeNl(result.after)}. Elk bestand komt byte voor byte terug, en het zegel is niet veranderd`);
    if (result.already > 0) lines.push(`al zo klein als het kan: ${String(result.already)}`);
  }
  for (const { run, whyNl } of result.passed) lines.push(`overgeslagen: ${run} ${whyNl}`);
  for (const { run, whyNl } of result.failed) lines.push(`mislukt, het archief bleef zoals het was: ${run}: ${whyNl}`);
  return `${lines.join("\n")}\n`;
}
