import { createHash, createPublicKey, generateKeyPairSync, randomUUID, sign, verify, type KeyObject } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { canonicalJson, sha256 } from "../lib/canonical.ts";

/*
 * Where an observation comes from (#178). An observation is a file in the run, and every agent can write
 * files there. So the session process signs each one it writes, with a key that exists only in its memory:
 *
 * - `observations/sleutels.json`: the public key of every session process of the run, and the observations
 *   that were there before the first one started, each with its hash;
 * - `observations/<session>/logboek.jsonl`: one signed line per observation, with the hash of its file and
 *   of the line before it;
 * - `<keysDir>/<run>.json`, outside the run: which keys a session process on this computer made. An agent
 *   that makes a key of its own and adds it to the run is not in there.
 *
 * What this does not stop is in SECURITY.md: an agent that may write outside the run can also write there.
 */

export const KEYS_FILE = "sleutels.json";
export const LOG_FILE = "logboek.jsonl";
const SCHEMA = "loep/herkomst/1";

/** The folder outside every run with the public keys that session processes on this computer made. */
export const keysDir = (env: NodeJS.ProcessEnv = process.env): string => join(env["XDG_STATE_HOME"] || join(env["HOME"] || homedir(), ".local", "state"), "loep", "sleutels");

interface RunKey {
  id: string;
  /** SPKI, DER in base64. */
  publicKey: string;
  since: string;
}

interface RunKeys {
  schema: typeof SCHEMA;
  run: string;
  /** Hash of every observation that was there before observations were signed, by its id. */
  before: Record<string, string>;
  /** Signature of the first key over `run` and `before`. */
  signature: string;
  keys: RunKey[];
}

/** What this computer keeps of the keys of one run. */
interface KnownKeys {
  run: string;
  /** Where the run was when its first key was made here. Null once another run took the place. */
  path: string | null;
  keys: string[];
  /** Keys the run already had when it was first measured on this computer: nobody here saw who made them. */
  elsewhere: string[];
}

interface LogLine {
  nr: number;
  sha256: string;
  /** Hash of the line before this one; empty for the first. */
  previous: string;
  key: string;
  signature: string;
}

const root = (runDir: string): string => join(runDir, "observations");
const keysPath = (runDir: string): string => join(root(runDir), KEYS_FILE);
const logPath = (runDir: string, session: string): string => join(root(runDir), session, LOG_FILE);
const keyId = (publicKey: string): string => createHash("sha256").update(Buffer.from(publicKey, "base64")).digest("hex");
const headerText = (keys: Pick<RunKeys, "run" | "before">): Buffer => Buffer.from(canonicalJson({ run: keys.run, before: keys.before }));
const lineText = (run: string, session: string, line: Pick<LogLine, "nr" | "sha256" | "previous">): Buffer => Buffer.from([run, session, line.nr, line.sha256, line.previous].join("\n"));
const publicKeyOf = (key: RunKey): KeyObject => createPublicKey({ key: Buffer.from(key.publicKey, "base64"), format: "der", type: "spki" });

const isDirectory = (path: string): boolean => statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;
const sessionsOf = (runDir: string): string[] => (existsSync(root(runDir)) ? readdirSync(root(runDir)).filter((name) => isDirectory(join(root(runDir), name))).sort() : []);
const numbersOf = (runDir: string, session: string): string[] => readdirSync(join(root(runDir), session)).flatMap((name) => /^(\d+)\.json$/.exec(name)?.[1] ?? []).sort();
const linesOf = (path: string): string[] => (existsSync(path) ? readFileSync(path, "utf8").split("\n").filter((line) => line !== "") : []);

function writeWhole(path: string, value: unknown): void {
  writeFileSync(`${path}.tmp`, canonicalJson(value));
  renameSync(`${path}.tmp`, path);
}

const KEYS_GONE_NL = `observations/${KEYS_FILE} ontbreekt, terwijl sessies van deze run een logboek hebben: zonder de sleutels is van geen waarneming na te gaan wie haar schreef`;

function readKeys(runDir: string): RunKeys | null {
  const path = keysPath(runDir);
  if (!existsSync(path)) return null;
  const keys = JSON.parse(readFileSync(path, "utf8")) as RunKeys;
  if (keys.schema !== SCHEMA || typeof keys.run !== "string" || !/^[0-9a-f-]{36}$/.test(keys.run) || !Array.isArray(keys.keys) || typeof keys.before !== "object" || keys.before === null) throw new Error("geen sleutels van loep");
  return keys;
}

function readKnown(path: string): KnownKeys | null {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as KnownKeys;
  } catch (error) {
    throw new Error(`${path} is niet te lezen (${(error as Error).message}): daarin staat welke sleutels bij een run horen`);
  }
}

/** Signs the observations of one session process. The private key is never written anywhere. */
export class ObservationSigner {
  private readonly runDir: string;
  private readonly run: string;
  private readonly key: string;
  private readonly privateKey: KeyObject;

  private constructor(runDir: string, run: string, key: string, privateKey: KeyObject) {
    this.runDir = runDir;
    this.run = run;
    this.key = key;
    this.privateKey = privateKey;
  }

  /**
   * A new key for this process, added to the run and, with `outside`, to the keys this computer knows. A
   * computer where that folder cannot be written goes on without it, and `evaluate` says so. When it knows
   * the run already it refuses: what this process would sign, would be refused later.
   */
  static open(runDir: string, outside: string | null): ObservationSigner {
    const pair = generateKeyPairSync("ed25519");
    const publicKey = pair.publicKey.export({ format: "der", type: "spki" }).toString("base64");
    const own: RunKey = { id: keyId(publicKey), publicKey, since: new Date().toISOString() };
    let keys: RunKeys | null;
    try {
      keys = readKeys(runDir);
    } catch (error) {
      throw new Error(`observations/${KEYS_FILE} is niet te lezen (${(error as Error).message}); er start geen sessie, want haar waarnemingen zouden niet tellen`);
    }
    const fresh = keys === null;
    if (keys === null) {
      const sessions = sessionsOf(runDir);
      if (sessions.some((session) => existsSync(logPath(runDir, session)))) throw new Error(KEYS_GONE_NL);
      const before = Object.fromEntries(sessions.flatMap((session) => numbersOf(runDir, session).map((nr) => [`${session}-${nr}`, sha256(readFileSync(join(root(runDir), session, `${nr}.json`), "utf8"))])));
      const run = randomUUID();
      keys = { schema: SCHEMA, run, before, signature: sign(null, headerText({ run, before }), pair.privateKey).toString("base64"), keys: [] };
    }
    if (outside !== null) keepOutside(outside, runDir, keys, own.id, fresh);
    mkdirSync(root(runDir), { recursive: true });
    writeWhole(keysPath(runDir), { ...keys, keys: [...keys.keys, own] });
    return new ObservationSigner(runDir, keys.run, own.id, pair.privateKey);
  }

  /** Add an observation that was just written to the log of its session. `sha` is the hash of its file. */
  add(session: string, nr: number, sha: string): void {
    const path = logPath(this.runDir, session);
    const text = existsSync(path) ? readFileSync(path, "utf8") : "";
    const last = text.split("\n").filter((entry) => entry !== "").at(-1);
    const line = { nr, sha256: sha, previous: last === undefined ? "" : sha256(last) };
    const signature = sign(null, lineText(this.run, session, line), this.privateKey).toString("base64");
    // A process that was killed can leave half a line: the next one starts on a line of its own.
    appendFileSync(path, `${text === "" || text.endsWith("\n") ? "" : "\n"}${JSON.stringify({ ...line, key: this.key, signature } satisfies LogLine)}\n`);
  }
}

function keepOutside(dir: string, runDir: string, keys: RunKeys, own: string, fresh: boolean): void {
  const path = join(dir, `${keys.run}.json`);
  const known = readKnown(path);
  const here = realpathSync(runDir);
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    // A new run in the place of one that was removed: the old one no longer says which keys belong here.
    if (fresh) for (const { path: other, known: earlier } of knownAt(dir, here)) writeWhole(other, { ...earlier, path: null });
    writeWhole(path, known ? { ...known, keys: [...known.keys, own] } : ({ run: keys.run, path: here, keys: [own], elsewhere: keys.keys.map((key) => key.id) } satisfies KnownKeys));
  } catch (error) {
    if (known !== null) throw new Error(`de sleutel van dit sessieproces is niet vast te leggen in ${dir} (${(error as Error).message}); er start geen sessie, want haar waarnemingen zouden niet tellen`);
    process.stderr.write(`loep: de sleutel van dit sessieproces is niet buiten de run vast te leggen in ${dir}: ${(error as Error).message}\n`);
  }
}

/** The runs this computer made a key for in this folder. */
function knownAt(dir: string, runDir: string): { path: string; known: KnownKeys }[] {
  return (existsSync(dir) ? readdirSync(dir) : []).filter((name) => name.endsWith(".json")).flatMap((name) => {
    const known = readKnown(join(dir, name));
    return known?.path === runDir ? [{ path: join(dir, name), known }] : [];
  });
}

/** `signed`: by a session process. `before`: from before observations were signed, so nobody can tell. */
type Standing = { standing: "signed" | "before" } | { standing: "refused"; reasonNl: string };

interface SessionLog {
  /** Hash of the file of an observation by its number, for every line with a signature that holds. */
  signed: Map<number, string>;
  /** Why a line does not count, by its number. */
  refused: Map<number, string>;
  /** Whether a line was taken out or changed. */
  broken: boolean;
}

/** Tells for each observation of a run whether the session process wrote it. Reads the log of a session once. */
export class ObservationOrigin {
  private readonly keys: RunKeys | null = null;
  /** Set when nothing in the run can be checked although it should be: no observation counts then. */
  private readonly unusableNl: string | null = null;
  private readonly known: KnownKeys | null = null;
  private readonly publicKeys = new Map<string, KeyObject>();
  private readonly headerHolds: boolean = false;
  private readonly logs = new Map<string, SessionLog>();
  private readonly counted = new Map<string, "signed" | "before">();
  private readonly refusals = new Map<string, string>();
  private readonly runDir: string;

  constructor(runDir: string, outside: string = keysDir()) {
    this.runDir = runDir;
    try {
      this.keys = readKeys(runDir);
    } catch (error) {
      this.unusableNl = `observations/${KEYS_FILE} is niet te lezen (${(error as Error).message})`;
      return;
    }
    if (this.keys === null) {
      if (sessionsOf(runDir).some((session) => this.logged(session))) this.unusableNl = KEYS_GONE_NL;
      else if (existsSync(runDir) && knownAt(outside, realpathSync(runDir)).length > 0) this.unusableNl = `observations/${KEYS_FILE} en de logboeken ontbreken, terwijl op deze computer een sessieproces voor deze run heeft gedraaid`;
      return;
    }
    this.known = readKnown(join(outside, `${this.keys.run}.json`));
    if (this.known === null && knownAt(outside, realpathSync(runDir)).length > 0) {
      this.unusableNl = `observations/${KEYS_FILE} is vervangen: op deze computer hoort bij deze run een andere reeks sleutels`;
      return;
    }
    for (const key of this.keys.keys) if (keyId(key.publicKey) === key.id) this.publicKeys.set(key.id, publicKeyOf(key));
    const first = this.keys.keys[0];
    const firstKey = first ? this.publicKeys.get(first.id) : undefined;
    this.headerHolds = firstKey !== undefined && this.trusted(first!.id) && verify(null, headerText(this.keys), firstKey, Buffer.from(this.keys.signature, "base64"));
  }

  /** Whether the session process kept a log of this session. */
  logged(session: string): boolean {
    return existsSync(logPath(this.runDir, session));
  }

  /** Whether a session measured before observations were signed: nothing of it can be checked, and nothing of it is held against it. */
  predates(session: string): boolean {
    if (this.keys === null) return this.unusableNl === null;
    return this.headerHolds && Object.keys(this.keys.before).some((id) => id.slice(0, id.lastIndexOf("-")) === session);
  }

  private trusted(key: string): boolean {
    return this.known === null || this.known.keys.includes(key) || this.known.elsewhere.includes(key);
  }

  private log(session: string): SessionLog {
    const cached = this.logs.get(session);
    if (cached) return cached;
    const log: SessionLog = { signed: new Map(), refused: new Map(), broken: false };
    let previous = "";
    for (const text of linesOf(logPath(this.runDir, session))) {
      let line: LogLine;
      try {
        line = JSON.parse(text) as LogLine;
      } catch {
        log.broken = true;
        continue;
      }
      if (line.previous !== previous) log.broken = true;
      previous = sha256(text);
      const key = this.publicKeys.get(line.key);
      if (!key) log.refused.set(line.nr, "de regel in het logboek noemt een sleutel die niet bij deze run hoort");
      else if (!this.trusted(line.key)) log.refused.set(line.nr, "de regel in het logboek is getekend met een sleutel die geen sessieproces op deze computer heeft gemaakt");
      else if (typeof line.signature !== "string" || !verify(null, lineText(this.keys!.run, session, line), key, Buffer.from(line.signature, "base64"))) log.refused.set(line.nr, "de handtekening in het logboek klopt niet");
      else log.signed.set(line.nr, line.sha256);
    }
    this.logs.set(session, log);
    return log;
  }

  /** Whether the file with this hash is an observation that counts. */
  check(session: string, nr: string, sha: string): Standing {
    const id = `${session}-${nr}`;
    const standing = this.standing(session, nr, sha);
    if (standing.standing === "refused") this.refusals.set(id, standing.reasonNl);
    else this.counted.set(id, standing.standing);
    return standing;
  }

  private standing(session: string, nr: string, sha: string): Standing {
    const refused = (reasonNl: string): Standing => ({ standing: "refused", reasonNl });
    if (this.unusableNl !== null) return refused(this.unusableNl);
    if (this.keys === null) return { standing: "before" };
    const id = `${session}-${nr}`;
    if (Object.hasOwn(this.keys.before, id)) {
      if (!this.headerHolds) return refused(`observations/${KEYS_FILE} is veranderd nadat het sessieproces het schreef`);
      return this.keys.before[id] === sha ? { standing: "before" } : refused("het bestand is veranderd nadat het sessieproces het vastlegde");
    }
    const log = this.log(session);
    const signed = log.signed.get(Number(nr));
    if (signed === sha) return { standing: "signed" };
    if (signed !== undefined) return refused("het bestand is veranderd nadat het sessieproces het schreef");
    return refused(log.refused.get(Number(nr)) ?? "ze staat niet in het logboek van het sessieproces");
  }

  /** The observations checked so far that do not count, with the reason. */
  get refused(): ReadonlyMap<string, string> {
    return this.refusals;
  }

  /** What a reader has to know about the origin of the observations that were checked. Empty when all of it could be checked. */
  notesNl(): string[] {
    const notes: string[] = [];
    const before = [...this.counted.values()].filter((standing) => standing === "before").length;
    if (before > 0) notes.push(`Van ${before === 1 ? "1 waarneming" : `${before} waarnemingen`} is niet na te gaan of het sessieproces van loep ${before === 1 ? "haar" : "ze"} schreef: ${before === 1 ? "ze is" : "ze zijn"} van voor loep waarnemingen ondertekende.`);
    if (this.refusals.size > 0) notes.push(`${this.refusals.size === 1 ? "1 waarneming telt" : `${this.refusals.size} waarnemingen tellen`} niet mee, omdat het sessieproces van loep ${this.refusals.size === 1 ? "haar" : "ze"} niet zo schreef: ${[...this.refusals.keys()].slice(0, 10).join(", ")}${this.refusals.size > 10 ? ` en nog ${this.refusals.size - 10}` : ""}.`);
    if (this.keys === null || this.unusableNl !== null) return notes;
    if ([...this.counted.values()].includes("signed")) {
      if (this.known === null) notes.push("De waarnemingen zijn ondertekend, maar deze computer kent de sleutels niet. Dat de handtekening klopt, zegt dan alleen dat waarneming en logboek bij elkaar horen.");
      else if (this.known.elsewhere.length > 0) notes.push("Een deel van de waarnemingen is op een andere computer ondertekend. Of een sessieproces van loep die sleutels maakte, is hier niet na te gaan.");
    }
    const sessions = sessionsOf(this.runDir).filter((session) => this.logged(session));
    const broken = sessions.filter((session) => this.log(session).broken);
    if (broken.length > 0) notes.push(`Uit het logboek van ${broken.length === 1 ? "sessie" : "de sessies"} ${broken.join(", ")} is een regel weggehaald of veranderd.`);
    const gone = sessions.flatMap((session) => {
      const there = new Set(numbersOf(this.runDir, session).map(Number));
      return [...this.log(session).signed.keys()].filter((nr) => !there.has(nr)).map((nr) => `${session}-${String(nr).padStart(4, "0")}`);
    });
    if (gone.length > 0) notes.push(`${gone.length === 1 ? "1 waarneming staat" : `${gone.length} waarnemingen staan`} in het logboek, maar het bestand is weg: ${gone.slice(0, 10).join(", ")}${gone.length > 10 ? ` en nog ${gone.length - 10}` : ""}.`);
    return notes;
  }
}

/** The origin of every observation of a run, for a reader who only wants what there is to say about it. */
export function originOfRun(runDir: string, outside: string = keysDir()): ObservationOrigin {
  const origin = new ObservationOrigin(runDir, outside);
  for (const session of sessionsOf(runDir)) for (const nr of numbersOf(runDir, session)) origin.check(session, nr, sha256(readFileSync(join(root(runDir), session, `${nr}.json`), "utf8")));
  return origin;
}

/** What an agent is told about an observation that does not count. */
export const refusedObservationNl = (id: string, reasonNl: string): string => `waarneming ${id} telt niet: ${reasonNl}. Alleen het sessieproces legt waarnemingen vast; doe de meting met session <commando> en haal het nummer aan dat het antwoord geeft`;
