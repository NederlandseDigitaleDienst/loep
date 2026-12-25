import { randomUUID } from "node:crypto";
import { renameSync, statSync, type Stats } from "node:fs";
import { link, readdir, readFile, rm, stat, unlink, writeFile } from "node:fs/promises";
import { extname, join, relative, sep } from "node:path";
import { sha256 } from "./canonical.ts";
import { PAGE_STAMP } from "./sweepstamp.ts";

/*
 * What the sweep leaves on the disk, made as small as it goes without losing a pixel (#541). A run is
 * mostly pictures, and most pictures are there more than once: the dark scheme of a page that has none,
 * and the menu with focus on every page. Two things happen to a file after it is measured:
 *
 * - A PNG is packed again, tighter than the browser packs it. The pixels are the same.
 * - A file with the same bytes as another becomes a second name of it (a hard link). Both paths open
 *   as before, for an agent and for `verify`, and the bytes take room once.
 *
 * Two names of one file ask one thing of whoever writes: a file here is replaced (`writeFileAtomic`),
 * never written over, or the other name would change with it. `test/evidence-room.test.ts` holds the
 * pictures of the sweep to that.
 *
 * Saving room is no measurement. Whatever goes wrong here leaves the file as it was, and the sweep goes on.
 */

/** Only what the sweep writes and no agent may write: a shared file would let a write in a work folder change the evidence. */
const DIRS = ["pages", "site-states", "states"];
const EXTENSIONS = [".png", ".json", ".txt", ".html", ".yaml"];

/** A stamp says when it was written by its time on the disk, and a shared file has one time for all its names. */
const isStamp = (name: string): boolean => name === PAGE_STAMP || name.endsWith("stamp.json");

/** Whether a file of the run (its path in the run) may be a second name of another one. */
export const mayShare = (name: string): boolean => DIRS.includes(name.split(sep)[0]!) && EXTENSIONS.includes(extname(name)) && !isStamp(name);

/** The cut out pictures of a page (`pictures/<hash>.png`) are named after their bytes: they are linked, not packed again. */
const namedAfterItsBytes = (path: string): boolean => path.split(sep).at(-2) === "pictures";
const TEMPORARY = ".ruimte.tmp";

/** What an attempt at saving room did, in bytes of the files themselves. */
export interface RoomReport {
  files: number;
  /** Files that became a second name of another one, and what they took. */
  shared: number;
  sharedBytes: number;
  /** Pictures that were packed again, and what that saved. */
  repacked: number;
  repackedBytes: number;
  /** Files that stayed as they were because something failed, with the first reason. */
  failed: number;
  failedNl?: string;
}

type Pack = (png: Uint8Array) => Promise<Uint8Array>;

/** 0 (none) and 4 (Paeth) win on flat pages and on photographs; trying the others costs time and gains nothing. */
const FILTERS = [0, 4];

let packer: Promise<Pack> | null = null;
/** Loaded when the first picture comes: a machine without the program for its platform still links equal files. */
function loadPacker(): Promise<Pack> {
  packer ??= import("@napi-rs/image").then(({ losslessCompressPng }) => (png) => losslessCompressPng(png, { filter: FILTERS, strip: true }));
  return packer;
}

/**
 * Whether a PNG was packed at the highest level: the two bits in the header of its compressed data that say so.
 * The browser writes its pictures at a lower one, so a second pass over a run leaves alone what the first one did.
 */
export function packedTight(png: Uint8Array): boolean {
  const at = Buffer.from(png.buffer, png.byteOffset, Math.min(png.length, 4096)).indexOf("IDAT");
  return at < 0 || png[at + 5] === undefined || png[at + 5]! >> 6 === 3;
}

type Seen = Pick<Stats, "dev" | "ino" | "size" | "mtimeMs">;
const sameFile = (a: Seen, b: Seen): boolean => a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs;
const gone = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === "ENOENT";

async function filesUnder(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true }).catch((error: unknown) => {
    if (gone(error)) return [];
    throw error;
  });
  return entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)).sort();
}

/** Saves room in one run while the sweep goes on: one file at a time, so the measurement keeps the machine. */
export class EvidenceRoom {
  readonly report: RoomReport = { files: 0, shared: 0, sharedBytes: 0, repacked: 0, repackedBytes: 0, failed: 0 };
  private readonly runDir: string;
  private readonly pack: Pack;
  private queue: Promise<void> = Promise.resolve();
  /** The files that are done, by size, one name of each: what a next file is laid next to. The hash is read when a file of that size comes. */
  private readonly bySize = new Map<number, Map<string, { seen: Seen; hash: string | null }>>();
  /** What a picture became, by the hash of the bytes the browser wrote: the same picture is packed once. */
  private readonly became = new Map<string, { path: string; hash: string }>();
  private known: Promise<void> | null = null;

  constructor(runDir: string, pack?: Pack) {
    this.runDir = runDir;
    this.pack = pack ?? (async (png) => (await loadPacker())(png));
  }

  /** Put the files in this folder of the run in line. Call it when nothing writes there any more; it does not wait. */
  later(dir: string): void {
    if (!DIRS.includes(relative(this.runDir, dir).split(sep)[0]!)) throw new Error(`${dir} is no folder of the sweep`);
    this.queue = this.queue.then(() => this.folder(dir)).catch((error: unknown) => this.fail(error));
  }

  /** Wait until everything in line is done. */
  async done(): Promise<RoomReport> {
    await this.queue;
    return this.report;
  }

  private fail(error: unknown): void {
    this.report.failed += 1;
    this.report.failedNl ??= ((error as Error).message ?? String(error)).split("\n")[0]!;
  }

  private async folder(dir: string): Promise<void> {
    await (this.known ??= this.lookAround(dir));
    for (const path of await filesUnder(dir)) {
      // Left behind by a sweep that was killed halfway a file.
      if (path.endsWith(TEMPORARY)) await rm(path, { force: true });
      else if (EXTENSIONS.includes(extname(path)) && !isStamp(path)) await this.file(path).catch((error: unknown) => (gone(error) ? undefined : this.fail(error)));
    }
  }

  /** What an earlier command left in the run is there to share with. The folder in line itself is not done yet. */
  private async lookAround(except: string): Promise<void> {
    const met = new Set<string>();
    for (const top of DIRS) {
      for (const path of await filesUnder(join(this.runDir, top))) {
        if (path.startsWith(except + sep) || !EXTENSIONS.includes(extname(path)) || isStamp(path)) continue;
        const now = await stat(path).catch(() => null); // empty: gone since the folder was read; there is nothing to share with
        if (!now || met.has(`${now.dev}:${now.ino}`)) continue;
        met.add(`${now.dev}:${now.ino}`);
        this.remember(path, now, null);
      }
    }
  }

  private remember(path: string, seen: Seen, hash: string | null): void {
    const paths = this.bySize.get(seen.size) ?? new Map<string, { seen: Seen; hash: string | null }>();
    this.bySize.set(seen.size, paths.set(path, { seen, hash }));
  }

  private async file(path: string): Promise<void> {
    const before = await stat(path);
    if (before.size === 0) return;
    const written = await readFile(path);
    this.report.files += 1;
    const writtenHash = sha256(written);
    let bytes: Uint8Array = written;
    let hash = writtenHash;
    if (extname(path) === ".png" && !namedAfterItsBytes(path) && !packedTight(written)) {
      const earlier = this.became.get(writtenHash);
      if (earlier && (await this.replace(path, before, (to) => link(earlier.path, to), earlier.hash))) return this.sharedOne(before.size);
      const tight = await this.pack(written).catch((error: unknown) => {
        this.fail(error);
        return written;
      });
      if (tight.length < written.length) {
        bytes = tight;
        hash = sha256(tight);
      }
      this.became.set(writtenHash, { path, hash });
    }
    const twin = await this.twinOf(path, before, bytes.length, hash);
    if (twin === "itself") return;
    if (twin === "shared") return this.sharedOne(before.size);
    if (bytes !== written) {
      if (!(await this.replace(path, before, (to) => writeFile(to, bytes, { flag: "wx" }), hash))) return;
      this.report.repacked += 1;
      this.report.repackedBytes += before.size - bytes.length;
    }
    this.remember(path, await stat(path), hash);
  }

  private sharedOne(size: number): void {
    this.report.shared += 1;
    this.report.sharedBytes += size;
  }

  /** Make `path` a second name of a file with these bytes, when there is one; "itself" when it already is. */
  private async twinOf(path: string, before: Seen, size: number, hash: string): Promise<"itself" | "shared" | null> {
    const candidates = this.bySize.get(size);
    for (const [other, known] of candidates ?? []) {
      // Only what stands before it in the row: two equal files that both have names already would else change places.
      if (other === path) break;
      const now = await stat(other).catch(() => null); // empty: gone, so no candidate any more
      if (!now || !sameFile(now, known.seen)) {
        // Written anew or thrown away since: it comes in line again when it is done.
        candidates!.delete(other);
        continue;
      }
      if (now.dev === before.dev && now.ino === before.ino) return "itself";
      known.hash ??= sha256(await readFile(other));
      if (known.hash === hash && (await this.replace(path, before, (to) => link(other, to), hash))) return "shared";
    }
    return null;
  }

  /**
   * Put something else under the name `path`, whole or not at all: made under a temporary name first, and renamed only
   * when `path` is still the file that was read. The new file is read back under the temporary name, where nobody
   * replaces it, and has to have this hash.
   */
  private async replace(path: string, before: Seen, make: (to: string) => Promise<void>, hash: string): Promise<boolean> {
    const temporary = `${path}.${randomUUID().slice(0, 8)}${TEMPORARY}`;
    try {
      await make(temporary);
      if (sha256(await readFile(temporary)) !== hash) return false;
      // Without a pause between the look and the rename: nothing of this process comes in between.
      if (!sameFile(statSync(path), before)) return false;
      renameSync(temporary, path);
      return true;
    } catch (error) {
      // A file system without links, a file with too many names, or an earlier file that is gone: the file stays as it is.
      if (["EPERM", "ENOTSUP", "EXDEV", "EMLINK", "ENOENT", "ENOSYS"].includes((error as NodeJS.ErrnoException).code ?? "")) return false;
      throw error;
    } finally {
      // After a rename it is gone; renaming one name of a file to another of the same file leaves it.
      await unlink(temporary).catch(() => undefined);
    }
  }
}

const mb = (bytes: number): string => `${(bytes / 1024 / 1024).toFixed(1).replace(".", ",")} MB`;

/** One line for the log of a step, or null when there was nothing to do. */
export function roomNl(report: RoomReport): string | null {
  if (report.shared + report.repacked + report.failed === 0) return null;
  const saved = `${mb(report.sharedBytes + report.repackedBytes)} minder op schijf (${report.shared} bestanden gelijk aan een ander, ${report.repacked} beelden zonder verlies kleiner)`;
  return report.failed > 0 ? `${saved}; ${report.failed} keer lukte dat niet: ${report.failedNl}` : saved;
}

/** Wait for what is in line at the end of a step, and say what it saved. */
export async function sayRoom(room: EvidenceRoom, step: string): Promise<void> {
  const line = roomNl(await room.done());
  if (line !== null) process.stderr.write(`${step}: ${line}\n`);
}
