import { parentPort } from "node:worker_threads";
import { sha256 } from "./canonical.ts";
import { decodePicture, encodePicture } from "./picture-codec.ts";

/** What a worker of `picture-pool.ts` is asked: make a PNG smaller, or say what a smaller one is the PNG of. */
export type PictureJob = { id: number; kind: "encode"; bytes: Uint8Array; sha: string } | { id: number; kind: "hash"; bytes: Uint8Array };
export type PictureAnswer = { id: number; ms: number } & ({ bytes: Uint8Array | null } | { sha: string } | { error: string });

parentPort!.on("message", (job: PictureJob) => {
  const began = performance.now();
  const answer = (rest: { bytes: Uint8Array | null } | { sha: string } | { error: string }): void => parentPort!.postMessage({ id: job.id, ms: performance.now() - began, ...rest } satisfies PictureAnswer);
  try {
    const bytes = Buffer.from(job.bytes.buffer, job.bytes.byteOffset, job.bytes.byteLength);
    if (job.kind === "hash") return answer({ sha: sha256(decodePicture(bytes)) });
    const encoded = encodePicture(bytes);
    // The same way back as a reader will take, up to the hash in the seal. Anything else stays a PNG.
    answer({ bytes: encoded !== null && sha256(decodePicture(encoded)) === job.sha ? encoded : null });
  } catch (error) {
    answer({ error: (error as Error).message });
  }
});
