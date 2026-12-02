import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { canonicalJson, observeJsonReads } from "./canonical.ts";
import { buildDossier } from "./dossier.ts";
import { NOT_IN_DOSSIER, type NotInDossier } from "./evidence-ignored.ts";
import { loadAllProcedures } from "./procedures.ts";
import { loadRun, type RunData } from "./rundata.ts";

/**
 * The run-time half of the check that no collected evidence falls away unseen (the compile-time
 * half is lib/evidence-files.ts). On a real run it lists every field the sweep wrote, follows
 * which of them the dossiers of all procedures read, and names what no dossier reads and the list
 * in lib/evidence-ignored.ts does not account for.
 *
 * A field is named by its file and its keys: `site-states/*\/tabwalk.json:stops[].focusPixelShare`.
 * The directory of a page, state or document becomes `*`, a position in a list `[]`, and a key
 * that is data rather than a name (a tag name, an address) `*`. Paths stop at PATH_DEPTH keys: a
 * read below that counts for the field at that depth.
 */
export const PATH_DEPTH = 4;

/** Files of the run itself that hold evidence. */
const RUN_FILES = ["states.json", "contrast.json", "site-states.json"];

/**
 * The name of an evidence file as the check uses it, from its path in the run; null for what is
 * not evidence: bookkeeping such as the stamps of the sweep, the inventory, the gate, the verdicts.
 */
export function evidenceFile(path: string): string | null {
  const plain = path.split(sep).join("/");
  if (!plain.endsWith(".json") || plain.endsWith(".stamp.json")) return null;
  if (RUN_FILES.includes(plain)) return plain;
  const match = /^(pages|site-states|documents)\/[^/]+\/((?:probes\/)?[^/]+\.json)$/.exec(plain);
  return match ? `${match[1]}/*/${match[2]}` : null;
}

/** A key that names a field keeps its name; a key that is itself data (a tag name such as H1, an address, a label such as P1) becomes `*`. */
export function keyName(key: string): string {
  return /^[a-z][A-Za-z0-9_-]*$/.test(key) ? key : "*";
}

const childPath = (path: string, key: string): string => (path.endsWith(":") ? `${path}${keyName(key)}` : `${path}.${keyName(key)}`);

/** Every field path in a value read from `file`, down to PATH_DEPTH keys. */
export function fieldPaths(file: string, value: unknown, into = new Set<string>()): Set<string> {
  const walk = (node: unknown, path: string, depth: number): void => {
    if (Array.isArray(node)) {
      for (const entry of node) walk(entry, `${path}[]`, depth);
      return;
    }
    if (node === null || typeof node !== "object" || depth >= PATH_DEPTH) return;
    for (const [key, child] of Object.entries(node)) {
      const next = childPath(path, key);
      into.add(next);
      walk(child, next, depth + 1);
    }
  };
  into.add(file);
  walk(value, `${file}:`, 0);
  return into;
}

/** The evidence files under a run directory, as [name for the check, path]. */
export function evidenceFilesIn(runDir: string): [string, string][] {
  const found: [string, string][] = [];
  const add = (path: string): void => {
    const name = evidenceFile(relative(runDir, path));
    if (name) found.push([name, path]);
  };
  for (const file of RUN_FILES) if (existsSync(join(runDir, file))) add(join(runDir, file));
  for (const top of ["pages", "site-states", "documents"]) {
    if (!existsSync(join(runDir, top))) continue;
    for (const entry of readdirSync(join(runDir, top), { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      for (const dir of [join(runDir, top, entry.name), join(runDir, top, entry.name, "probes")]) {
        if (existsSync(dir)) for (const file of readdirSync(dir).sort()) add(join(dir, file));
      }
    }
  }
  return found.sort(([a, pathA], [b, pathB]) => a.localeCompare(b) || pathA.localeCompare(pathB));
}

/** Every field the sweep wrote in a run. */
export function writtenPaths(runDir: string): Set<string> {
  const paths = new Set<string>();
  for (const [name, path] of evidenceFilesIn(runDir)) fieldPaths(name, JSON.parse(readFileSync(path, "utf8")), paths);
  return paths;
}

/**
 * Wraps what is read from evidence files so that every field a reader gets is noted under its
 * path. Noting is off while `reads` is null: the picking and spreading of lib/rundata.ts while
 * it loads a run is not use.
 */
export class ReadRecorder {
  reads: Set<string> | null = null;
  private readonly proxies = new WeakMap<object, object>();

  wrap(value: unknown, path: string, depth = 0): unknown {
    if (value === null || typeof value !== "object") return value;
    const known = this.proxies.get(value);
    if (known) return known;
    // The field that holds this value: a list of strings that rundata took out of its file is used when anything of it is read.
    const held = path.replace(/(\[\])+$/, "").replace(/:$/, "");
    const note = (key: string): string | null => {
      if (depth >= PATH_DEPTH) return null;
      const next = childPath(path, key);
      this.reads?.add(next);
      return next;
    };
    const proxy = new Proxy(value, {
      get: (target, key, receiver) => {
        this.reads?.add(held);
        const child: unknown = Reflect.get(target, key, receiver);
        if (typeof key === "symbol" || !Object.hasOwn(target, key)) return child;
        // A property that can never change has to come back as itself.
        const descriptor = Reflect.getOwnPropertyDescriptor(target, key);
        if (descriptor && !descriptor.configurable && !descriptor.writable) return child;
        if (Array.isArray(target)) return /^\d+$/.test(key) ? this.wrap(child, `${path}[]`, depth) : child;
        const next = note(key);
        return next === null ? child : this.wrap(child, next, depth + 1);
      },
      has: (target, key) => {
        this.reads?.add(held);
        if (typeof key === "string" && !Array.isArray(target) && Object.hasOwn(target, key)) note(key);
        return Reflect.has(target, key);
      },
    });
    this.proxies.set(value, proxy);
    return proxy;
  }
}

/** What reads the run: the dossiers, and apart from them the gate. */
export interface Readers {
  dossiers: (run: RunData) => void | Promise<void>;
  gate: (run: RunData) => void | Promise<void>;
}

/** The dossier of every procedure, as the instrument tasks build them. */
export function allDossiers(run: RunData): void {
  const { procedures } = loadAllProcedures();
  // Written out as the instrument tasks write it: what an extractor hands over whole is read here.
  for (const procedure of procedures) canonicalJson(buildDossier(run, procedure));
}

/** The fixed checks of the gate. */
export async function gateReads(run: RunData): Promise<void> {
  const { gateChecks } = await import("../commands/gate.ts");
  gateChecks(run);
}

/** The run loaded with every evidence field tagged, the readers run on it, and the fields each read. */
export async function readPaths(runDir: string, readers: Readers = { dossiers: allDossiers, gate: gateReads }): Promise<{ dossiers: Set<string>; gate: Set<string> }> {
  const recorder = new ReadRecorder();
  observeJsonReads((path, value) => {
    const name = evidenceFile(relative(runDir, path));
    return name ? recorder.wrap(value, `${name}:`) : value;
  });
  try {
    const run = await loadRun(runDir);
    const dossiers = new Set<string>();
    recorder.reads = dossiers;
    await readers.dossiers(run);
    const gate = new Set<string>();
    recorder.reads = gate;
    await readers.gate(run);
    return { dossiers, gate };
  } finally {
    recorder.reads = null;
    observeJsonReads(null);
  }
}

/** Whether `path` is the field `entry` names or lies inside it. */
export function within(path: string, entry: string): boolean {
  return path === entry || [":", ".", "["].some((next) => path.startsWith(`${entry}${next}`));
}

export interface EvidenceUse {
  /** How many fields the sweep wrote. */
  written: number;
  /** Written, read by no dossier, and not on the list: the check fails on these. `gate`: the gate reads it. Only the outermost of nested fields. */
  unread: { path: string; gate: boolean }[];
  /** On the list, and a dossier reads everything in it now: the entry can go. */
  read: { path: string; entry: NotInDossier }[];
  /** On the list, and not written in this run: the run cannot say whether the entry is still needed. */
  notWritten: string[];
}

/** Compares what the sweep wrote with what the dossiers read and with the list. */
export function compareUse(written: Set<string>, reads: { dossiers: Set<string>; gate: Set<string> }, list: Record<string, NotInDossier> = NOT_IN_DOSSIER): EvidenceUse {
  const readSomewhere = (path: string, reads: Set<string>): boolean => reads.has(path) || (!path.includes(":") && [...reads].some((read) => read.startsWith(`${path}:`)));
  const entries = Object.keys(list);
  const unread = [...written].filter((path) => !readSomewhere(path, reads.dossiers));
  const open = unread.filter((path) => !entries.some((entry) => within(path, entry)));
  const outermost = open.filter((path) => !open.some((other) => other !== path && within(path, other)));
  return {
    written: written.size,
    unread: outermost.sort().map((path) => ({ path, gate: readSomewhere(path, reads.gate) })),
    // An entry that no longer covers anything unread has done its work.
    read: entries.filter((entry) => [...written].some((path) => within(path, entry)) && !unread.some((path) => within(path, entry))).map((path) => ({ path, entry: list[path]! })),
    notWritten: entries.filter((entry) => ![...written].some((path) => within(path, entry))),
  };
}

/** The whole check on one run. */
export async function evidenceUse(runDir: string, readers?: Readers, list?: Record<string, NotInDossier>): Promise<EvidenceUse> {
  return compareUse(writtenPaths(runDir), await readPaths(runDir, readers), list);
}

/** The outcome in Dutch, for the report of the sweep check: what fails it first. */
export function evidenceUseNl(use: EvidenceUse): string[] {
  const lines = use.unread.map((entry) => `${entry.path}: geschreven, maar geen dossier leest het${entry.gate ? " (alleen de poort)" : ""}; lever het aan een dossier of zet het met een reden in toolbox/src/lib/evidence-ignored.ts`);
  lines.push(...use.read.map(({ path, entry }) => `${path}: staat op de lijst${entry.issue ? ` (#${entry.issue})` : ""}, maar een dossier leest het nu helemaal; haal de regel weg`));
  return lines;
}
