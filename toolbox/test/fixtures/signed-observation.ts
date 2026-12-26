import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sha256 } from "../../src/lib/canonical.ts";
import { ObservationSigner } from "../../src/session/provenance.ts";

/** Puts an observation in a run as a session process of its own would: a file without a line in the log does not count (#178). */
export function writeSignedObservation(run: string, session: string, nr: number, observation: Record<string, unknown>): void {
  const id = String(nr).padStart(4, "0");
  const text = JSON.stringify({ id: `${session}-${id}`, ...observation });
  const signer = ObservationSigner.open(run, null);
  mkdirSync(join(run, "observations", session), { recursive: true });
  writeFileSync(join(run, "observations", session, `${id}.json`), text);
  signer.add(session, nr, sha256(text));
}
