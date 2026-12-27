import { execFile, spawn } from "node:child_process";
import { closeSync, openSync, readSync, statfsSync } from "node:fs";
import { open, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { signalTree } from "../../harness/process.ts";
import type { CommandResult } from "../../lib/typst.ts";

/**
 * What reading one document may cost. A program that reads a pdf can ask for gigabytes of memory for one large
 * picture, or fill the disk with a copy. Every program that reads a document runs through `Bounds.run`, which
 * writes what it prints to a file and stops it when it takes too much memory, disk or time. The rest of the
 * document is still read, and the facts say which part was not.
 */

const MB = 1024 * 1024;
/** Memory of one program with everything it starts. */
export const MAX_PROGRAM_MB = 3 * 1024;
/** What the programs together may write in the scratch directory of one document. */
export const MAX_SCRATCH_MB = 6 * 1024;
/** What stays free on the disk, for the rest of the evaluation. */
export const KEEP_FREE_MB = 2 * 1024;
/** Time for one document, all programs together. */
export const MAX_DOCUMENT_MS = 20 * 60_000;
/** How much of what a program printed is taken into memory. */
const MAX_PRINTED = 64 * MB;
const LOOK_EVERY_MS = 400;

export type Stopped = "memory" | "space" | "time";

/** Why a program was stopped, as the end of a sentence after "omdat". */
const STOPPED_NL: Record<Stopped, string> = {
  memory: `dat meer dan de ${MAX_PROGRAM_MB / 1024} GB geheugen vraagt die loep per programma toelaat`,
  space: `daar op deze computer meer schijfruimte voor nodig is dan loep voor een document gebruikt`,
  time: `dat langer duurde dan loep ervoor uittrekt`,
};
export const stoppedNl = (stopped: Stopped): string => STOPPED_NL[stopped];

export interface BoundedResult extends CommandResult {
  /** What ran out when loep stopped the program; null when it ended by itself. What it printed until then is in `stdout`. */
  stopped: Stopped | null;
  /** Whether it printed more than was taken into memory. */
  cut: boolean;
}

/** Free space on the disk that holds this directory, in MB. */
export function freeMb(path: string): number {
  const stats = statfsSync(path);
  return (stats.bavail * stats.bsize) / MB;
}

const ps = promisify(execFile);

/** The memory of a process and everything under it, in MB. */
async function memoryMb(pid: number): Promise<number> {
  const { stdout } = await ps("ps", ["-A", "-o", "pid=", "-o", "ppid=", "-o", "rss="], { maxBuffer: 8 * MB });
  const children = new Map<number, number[]>();
  const memory = new Map<number, number>();
  for (const line of stdout.split("\n")) {
    const [process, parent, kilobytes] = line.trim().split(/\s+/).map(Number);
    if (process === undefined || parent === undefined || kilobytes === undefined) continue;
    memory.set(process, kilobytes);
    children.set(parent, [...(children.get(parent) ?? []), process]);
  }
  const family = [pid];
  for (const one of family) family.push(...(children.get(one) ?? []));
  return family.reduce((sum, one) => sum + (memory.get(one) ?? 0), 0) / 1024;
}

async function sizeMb(dir: string): Promise<number> {
  let bytes = 0;
  for (const name of await readdir(dir)) {
    try {
      bytes += (await stat(join(dir, name))).size;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return bytes / MB;
}

/** The start of a file as bytes, and whether there is more. */
export async function startOf(path: string, max: number): Promise<{ bytes: Buffer; cut: boolean; size: number }> {
  const file = await open(path, "r");
  try {
    const { size } = await file.stat();
    const bytes = Buffer.alloc(Math.min(size, max));
    let at = 0;
    while (at < bytes.length) {
      const { bytesRead } = await file.read(bytes, at, bytes.length - at, at);
      if (bytesRead === 0) break;
      at += bytesRead;
    }
    return { bytes: bytes.subarray(0, at), cut: size > max, size };
  } finally {
    await file.close();
  }
}

export interface Limits {
  programMb: number;
  scratchMb: number;
  documentMs: number;
  printedBytes: number;
}

/** The limits for one document, with the scratch directory its programs write in. */
export class Bounds {
  readonly scratch: string;
  readonly limits: Limits;
  private readonly until: number;
  private runs = 0;
  /** What ran out in this document, for whoever decides whether another attempt can read more. */
  readonly ranOut = new Set<Stopped>();

  constructor(scratch: string, limits: Partial<Limits> = {}) {
    this.scratch = scratch;
    this.limits = { programMb: MAX_PROGRAM_MB, scratchMb: MAX_SCRATCH_MB, documentMs: MAX_DOCUMENT_MS, printedBytes: MAX_PRINTED, ...limits };
    this.until = performance.now() + this.limits.documentMs;
  }

  /** What is left of the time for this document. */
  remainingMs(): number {
    return Math.max(0, this.until - performance.now());
  }

  /** Run a program without a shell. A missing program is an answer (`found` false), and so is one that was stopped. */
  async run(command: string, args: string[], timeoutMs: number, env: Record<string, string> = {}): Promise<BoundedResult> {
    const printed = join(this.scratch, `printed-${++this.runs}`);
    const said = `${printed}.err`;
    const out = openSync(printed, "w");
    const err = openSync(said, "w");
    let stopped: Stopped | null = null;
    try {
      const child = spawn(command, args, { stdio: ["ignore", out, err], env: { ...process.env, ...env } });
      const stop = (why: Stopped): void => {
        // A look that was still going when the program ended may not signal a process that has its number now.
        if (stopped !== null || child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
        stopped = why;
        signalTree(child.pid, "SIGKILL");
      };
      const timer = setTimeout(() => stop("time"), Math.min(timeoutMs, this.remainingMs()));
      let looking = false;
      let watchFailed: unknown = null;
      const watch = setInterval(() => {
        if (looking || child.pid === undefined) return;
        looking = true;
        void (async () => {
          if ((await sizeMb(this.scratch)) > this.limits.scratchMb || freeMb(this.scratch) < KEEP_FREE_MB) stop("space");
          else if ((await memoryMb(child.pid!)) > this.limits.programMb) stop("memory");
        })()
          .catch((error: unknown) => {
            // Without the watch nothing holds the program back: stop it and say why.
            watchFailed = error;
            signalTree(child.pid!, "SIGKILL");
          })
          .finally(() => (looking = false));
      }, LOOK_EVERY_MS);
      const ended = await new Promise<{ code: number | null; error: NodeJS.ErrnoException | null }>((resolve) => {
        child.once("error", (error) => resolve({ code: null, error }));
        child.once("close", (code) => resolve({ code, error: null }));
      });
      clearTimeout(timer);
      clearInterval(watch);
      if (watchFailed !== null) throw new Error(`het geheugen en de schijfruimte van ${command} waren niet te bewaken: ${String((watchFailed as Error).message ?? watchFailed).split("\n")[0]}`);
      if (ended.error?.code === "ENOENT") return { found: false, ok: false, stdout: "", output: "", stopped: null, cut: false };
      if (ended.error) throw ended.error;
      if (stopped !== null) this.ranOut.add(stopped);
      const start = await startOf(printed, this.limits.printedBytes);
      const stdout = start.bytes.toString("utf8");
      const messages = (await startOf(said, MB)).bytes.toString("utf8");
      // The messages first: a caller names the first line of `output`, and what was printed can be the whole document.
      return { found: true, ok: ended.code === 0 && stopped === null, stdout, output: `${messages}${stdout.slice(0, MB)}` || `${command} eindigde met code ${ended.code}`, stopped, cut: start.cut };
    } finally {
      closeSync(out);
      closeSync(err);
      await rm(printed, { force: true });
      await rm(said, { force: true });
    }
  }
}

/** Read bytes of an open file at a place; fewer when the file ends there. */
export function readAt(fd: number, from: number, length: number): Buffer {
  const bytes = Buffer.alloc(length);
  let at = 0;
  while (at < length) {
    const got = readSync(fd, bytes, at, length - at, from + at);
    if (got === 0) break;
    at += got;
  }
  return bytes.subarray(0, at);
}
