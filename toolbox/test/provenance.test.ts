import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { appendFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { canonicalJson, sha256 } from "../src/lib/canonical.ts";
import { ObservationLog, readAllObservations, readObservation, type Observation } from "../src/session/observations.ts";
import { KEYS_FILE, LOG_FILE, ObservationOrigin, ObservationSigner } from "../src/session/provenance.ts";
import { tempDir } from "./temp-dir.ts";

// An observation is a file in the run, and an agent can write files there. What counts is what the session process signed (#178).

const observation = (session: string, nr: number, result: unknown = "gemeten"): Observation =>
  ({ id: `${session}-${String(nr).padStart(4, "0")}`, nr, session, command: "look", args: [], options: {}, result, error: null, blocked: [], images: [] }) as unknown as Observation;

const fileOf = (run: string, session: string, nr: number): string => join(run, "observations", session, `${String(nr).padStart(4, "0")}.json`);
const byHand = (run: string, session: string, nr: number): void => {
  mkdirSync(join(run, "observations", session), { recursive: true });
  writeFileSync(fileOf(run, session, nr), canonicalJson(observation(session, nr, "verzonnen")));
};

/** A run in which a session process wrote two observations, and the folder outside it with its keys. */
async function measured(): Promise<{ run: string; keys: string; log: ObservationLog }> {
  const run = tempDir("origin-run-");
  const keys = join(tempDir("origin-keys-"), "sleutels");
  const log = new ObservationLog(run, "b-111", ObservationSigner.open(run, keys));
  await log.init();
  for (let count = 0; count < 2; count++) await log.write(observation("b-111", log.reserve()));
  return { run, keys, log };
}

const standingOf = (run: string, keys: string, nr: number, session = "b-111") => new ObservationOrigin(run, keys).check(session, String(nr).padStart(4, "0"), sha256(readFileSync(fileOf(run, session, nr), "utf8")));
const reasonOf = (...args: Parameters<typeof standingOf>): string => {
  const standing = standingOf(...args);
  assert.equal(standing.standing, "refused");
  return (standing as { reasonNl: string }).reasonNl;
};

test("what the session process wrote counts, and there is nothing to say about it", async () => {
  const { run, keys } = await measured();
  const origin = new ObservationOrigin(run, keys);
  for (const nr of ["0001", "0002"]) assert.equal(origin.check("b-111", nr, sha256(readFileSync(join(run, "observations", "b-111", `${nr}.json`), "utf8"))).standing, "signed");
  assert.deepEqual(origin.notesNl(), []);
});

test("an observation written by hand is refused, in a session that measured and in one that never ran", async () => {
  const { run, keys } = await measured();
  byHand(run, "b-111", 3);
  byHand(run, "b-999", 1);
  assert.match(reasonOf(run, keys, 3), /niet in het logboek/);
  assert.match(reasonOf(run, keys, 1, "b-999"), /niet in het logboek/);
  await assert.rejects(readObservation(run, "b-111-0003", new ObservationOrigin(run, keys)), /telt niet.*Alleen het sessieproces/);
  assert.deepEqual((await readAllObservations(run)).map((entry) => entry.id), ["b-111-0001", "b-111-0002"]);
});

test("an observation changed after it was written is refused", async () => {
  const { run, keys } = await measured();
  writeFileSync(fileOf(run, "b-111", 1), canonicalJson(observation("b-111", 1, "anders")));
  assert.match(reasonOf(run, keys, 1), /veranderd nadat het sessieproces het schreef/);
  assert.equal(standingOf(run, keys, 2).standing, "signed");
});

test("a line in the log without the key of the session process is refused", async () => {
  const { run, keys } = await measured();
  byHand(run, "b-111", 3);
  const path = join(run, "observations", "b-111", LOG_FILE);
  const last = readFileSync(path, "utf8").trim().split("\n").at(-1)!;
  // The line of another observation, with the hash of the forged file in it.
  appendFileSync(path, `${JSON.stringify({ ...JSON.parse(last), nr: 3, sha256: sha256(readFileSync(fileOf(run, "b-111", 3), "utf8")), previous: sha256(last) })}\n`);
  assert.match(reasonOf(run, keys, 3), /handtekening in het logboek klopt niet/);
});

test("a key an agent made itself and added to the run is refused where the run was measured, and said elsewhere", async () => {
  const { run, keys } = await measured();
  const forger = new ObservationLog(run, "b-111", ObservationSigner.open(run, null));
  await forger.init();
  await forger.write(observation("b-111", 3, "verzonnen"));
  assert.match(reasonOf(run, keys, 3), /geen sessieproces op deze computer/);
  assert.equal(standingOf(run, keys, 1).standing, "signed");
  // Another computer knows none of the keys: the observations count, and the reader hears that nobody can tell.
  const elsewhere = new ObservationOrigin(run, tempDir("origin-other-"));
  assert.equal(elsewhere.check("b-111", "0001", sha256(readFileSync(fileOf(run, "b-111", 1), "utf8"))).standing, "signed");
  assert.match(elsewhere.notesNl().join(" "), /deze computer kent de sleutels niet/);
});

test("taking the keys and the logs away, or putting other ones in their place, does not make a run one from before", async () => {
  const { run, keys } = await measured();
  const copy = join(tempDir("origin-copy-"), "keys.json");
  renameSync(join(run, "observations", KEYS_FILE), copy);
  assert.match(reasonOf(run, keys, 1), /sleutels\.json ontbreekt/);
  assert.throws(() => ObservationSigner.open(run, keys), /sleutels\.json ontbreekt/);
  rmSync(join(run, "observations", "b-111", LOG_FILE));
  assert.match(reasonOf(run, keys, 1), /logboeken ontbreken/);
  // A whole new set, made outside a session process.
  ObservationSigner.open(run, null);
  assert.match(reasonOf(run, keys, 1), /andere reeks sleutels/);
});

test("the list of observations from before cannot be made longer", async () => {
  const { run, keys } = await measured();
  byHand(run, "b-999", 1);
  const path = join(run, "observations", KEYS_FILE);
  const content = JSON.parse(readFileSync(path, "utf8")) as { before: Record<string, string> };
  content.before["b-999-0001"] = sha256(readFileSync(fileOf(run, "b-999", 1), "utf8"));
  writeFileSync(path, canonicalJson(content));
  assert.match(reasonOf(run, keys, 1, "b-999"), /sleutels\.json is veranderd/);
  assert.equal(standingOf(run, keys, 1).standing, "signed", "what was signed does not hang on that list");
});

test("a run from before observations were signed stays readable, and says what cannot be checked", async () => {
  const run = tempDir("origin-old-");
  const keys = tempDir("origin-keys-");
  byHand(run, "b-111", 1);
  const old = new ObservationOrigin(run, keys);
  assert.equal(old.check("b-111", "0001", sha256(readFileSync(fileOf(run, "b-111", 1), "utf8"))).standing, "before");
  assert.match(old.notesNl().join(" "), /^Van 1 waarneming is niet na te gaan/);
  // It goes on with this version: what was there is pinned, what comes after it is signed.
  const log = new ObservationLog(run, "b-111", ObservationSigner.open(run, keys));
  await log.init();
  await log.write(observation("b-111", log.reserve()));
  assert.equal(standingOf(run, keys, 1).standing, "before");
  assert.equal(standingOf(run, keys, 2).standing, "signed");
  writeFileSync(fileOf(run, "b-111", 1), canonicalJson(observation("b-111", 1, "anders")));
  assert.match(reasonOf(run, keys, 1), /veranderd nadat/);
});

test("a second session process goes on in the same log with a key of its own", async () => {
  const { run, keys } = await measured();
  const log = new ObservationLog(run, "b-111", ObservationSigner.open(run, keys));
  await log.init();
  await log.write(observation("b-111", log.reserve()));
  const origin = new ObservationOrigin(run, keys);
  for (const nr of [1, 2, 3]) assert.equal(origin.check("b-111", `000${nr}`, sha256(readFileSync(fileOf(run, "b-111", nr), "utf8"))).standing, "signed");
  assert.deepEqual(origin.notesNl(), []);
});

test("half a line of a process that was killed does not take the next observation with it", async () => {
  const { run, keys, log } = await measured();
  appendFileSync(join(run, "observations", "b-111", LOG_FILE), '{"nr":3,"sha');
  await log.write(observation("b-111", log.reserve()));
  assert.equal(standingOf(run, keys, 3).standing, "signed");
  assert.match(new ObservationOrigin(run, keys).notesNl().join(" "), /regel weggehaald of veranderd/);
});

test("a run measured on another computer first goes on here, and the report says so", async () => {
  const { run } = await measured();
  const keys = join(tempDir("origin-here-"), "sleutels");
  const log = new ObservationLog(run, "b-112", ObservationSigner.open(run, keys));
  await log.init();
  await log.write(observation("b-112", log.reserve()));
  const origin = new ObservationOrigin(run, keys);
  assert.equal(origin.check("b-111", "0001", sha256(readFileSync(fileOf(run, "b-111", 1), "utf8"))).standing, "signed");
  assert.equal(origin.check("b-112", "0001", sha256(readFileSync(fileOf(run, "b-112", 1), "utf8"))).standing, "signed");
  assert.match(origin.notesNl().join(" "), /op een andere computer ondertekend/);
});

test("a line or a file that was taken away is said", async () => {
  const { run, keys } = await measured();
  rmSync(fileOf(run, "b-111", 2));
  assert.match(new ObservationOrigin(run, keys).notesNl().join(" "), /bestand is weg: b-111-0002/);
  const path = join(run, "observations", "b-111", LOG_FILE);
  writeFileSync(path, `${readFileSync(path, "utf8").trim().split("\n")[1]}\n`);
  assert.match(new ObservationOrigin(run, keys).notesNl().join(" "), /regel weggehaald of veranderd/);
});

test("a copy of a run and a new run in the same place keep to their own keys", async () => {
  const { run, keys } = await measured();
  const copy = join(tempDir("origin-variant-"), "run");
  cpSync(run, copy, { recursive: true });
  assert.equal(standingOf(copy, keys, 1).standing, "signed");
  rmSync(join(run, "observations"), { recursive: true });
  const log = new ObservationLog(run, "b-111", ObservationSigner.open(run, keys));
  await log.init();
  await log.write(observation("b-111", log.reserve()));
  assert.equal(standingOf(run, keys, 1).standing, "signed");
  assert.equal(standingOf(copy, keys, 1).standing, "signed");
});

test("the private key is in no file, and a folder that cannot be written only stops a run this computer knows", async () => {
  const { run, keys } = await measured();
  const outside = join(keys, readdirSync(keys)[0]!);
  // A private key as text: PEM, a field of its own, a JWK or the DER of an ed25519 key. The word alone is also in a path on macOS, /private/var.
  const der = generateKeyPairSync("ed25519").privateKey.export({ format: "der", type: "pkcs8" });
  const secret = new RegExp(`PRIVATE KEY|"private|"d":|${der.subarray(0, -32).toString("base64").slice(0, 20)}|${der.subarray(0, -32).toString("hex")}`, "i");
  assert.match(JSON.stringify({ key: der.toString("base64") }), secret);
  for (const path of [outside, join(run, "observations", KEYS_FILE), join(run, "observations", "b-111", LOG_FILE)]) assert.doesNotMatch(readFileSync(path, "utf8"), secret);
  // A folder in the place of the half-written file: the write fails, for root too.
  mkdirSync(`${outside}.tmp`);
  assert.throws(() => ObservationSigner.open(run, keys), /er start geen sessie/);
  const other = tempDir("origin-other-run-");
  ObservationSigner.open(other, join(outside, "geen-map"));
  assert.equal(existsSync(join(other, "observations", KEYS_FILE)), true);
});
