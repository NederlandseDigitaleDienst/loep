import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";
import { sha256 } from "./canonical.ts";
import { PACK_ARCHIVE, PICTURE, unstore, type PackReader } from "./pack.ts";
import type { PictureAnswer, PictureJob } from "./picture-worker.ts";

/*
 * The pictures of an archive on more cores: making one smaller takes over a second per megabyte, and a run
 * has thousands. A worker that dies takes one picture with it, never the whole job.
 */

type Asked = PictureJob extends infer Job ? (Job extends PictureJob ? Omit<Job, "id"> : never) : never;

interface Waiting {
  asked: Asked;
  resolve: (answer: PictureAnswer) => void;
  reject: (error: Error) => void;
}

/** One core stays free for whatever else the person does, and more than eight pictures at once is a lot of memory. */
export const defaultAtOnce = (): number => Math.max(1, Math.min(8, availableParallelism() - 1));

export class PicturePool {
  readonly atOnce: number;
  private readonly idle: Worker[] = [];
  private readonly busy = new Map<Worker, Waiting>();
  private readonly queue: Waiting[] = [];
  private lastId = 0;

  constructor(atOnce: number = defaultAtOnce()) {
    this.atOnce = atOnce;
  }

  /** The smaller form of a PNG, tried all the way back to its hash; null when it stays a PNG. */
  async encode(png: Buffer, sha: string): Promise<{ bytes: Buffer | null; ms: number }> {
    const answer = await this.ask({ kind: "encode", bytes: png, sha });
    return { bytes: "bytes" in answer && answer.bytes !== null ? Buffer.from(answer.bytes) : null, ms: answer.ms };
  }

  /** The hash of the PNG that a smaller form stands for. */
  async hash(encoded: Buffer): Promise<string> {
    const answer = await this.ask({ kind: "hash", bytes: encoded });
    if ("sha" in answer) return answer.sha;
    throw new Error("error" in answer ? answer.error : "geen antwoord over een beeld");
  }

  async close(): Promise<void> {
    await Promise.all([...this.idle, ...this.busy.keys()].map((worker) => worker.terminate()));
  }

  private ask(asked: Asked): Promise<PictureAnswer> {
    return new Promise((resolve, reject) => {
      this.queue.push({ asked, resolve, reject });
      this.next();
    });
  }

  private next(): void {
    if (this.queue.length === 0) return;
    const worker = this.idle.pop() ?? (this.busy.size < this.atOnce ? this.start() : null);
    if (worker === null) return;
    const waiting = this.queue.shift()!;
    this.busy.set(worker, waiting);
    this.lastId += 1;
    worker.postMessage({ ...waiting.asked, id: this.lastId });
  }

  private start(): Worker {
    const worker = new Worker(new URL("./picture-worker.ts", import.meta.url));
    worker.on("message", (answer: PictureAnswer) => {
      const waiting = this.busy.get(worker);
      this.busy.delete(worker);
      this.idle.push(worker);
      waiting?.resolve(answer);
      this.next();
    });
    worker.on("error", (error) => {
      const waiting = this.busy.get(worker);
      this.busy.delete(worker);
      waiting?.reject(error instanceof Error ? error : new Error(String(error)));
      this.next();
    });
    return worker;
  }
}

/**
 * The hash of every file in an archive, read from what is kept. A content under more names is read once, and
 * the pictures go over the cores: a run holds hundreds of megabytes of them. A file that does not have the hash
 * the archive names is an error.
 */
export async function hashesOfPack(pack: PackReader): Promise<Record<string, string>> {
  const pool = new PicturePool();
  const checked = new Map<string, Promise<void>>();
  const waiting = new Set<Promise<void>>();
  const check = async (name: string, sha: string): Promise<void> => {
    const { method, bytes } = pack.kept(name);
    const found = method === PICTURE ? await pool.hash(bytes) : sha256(unstore(method, bytes));
    if (found !== sha) throw new Error(`${name} in ${PACK_ARCHIVE} klopt niet meer met zijn hash`);
  };
  try {
    for (const name of pack.names()) {
      const [sha] = pack.index.files[name]!;
      if (checked.has(sha)) continue;
      const job: Promise<void> = check(name, sha).finally(() => waiting.delete(job));
      // An error is thrown below, by whichever wait meets it first.
      job.catch(() => undefined);
      checked.set(sha, job);
      waiting.add(job);
      // Not everything in memory at once.
      if (waiting.size > pool.atOnce * 2) await Promise.race(waiting);
    }
    await Promise.all(checked.values());
  } finally {
    await Promise.allSettled(checked.values());
    await pool.close();
  }
  return Object.fromEntries(pack.names().map((name) => [name, pack.index.files[name]![0]]));
}
