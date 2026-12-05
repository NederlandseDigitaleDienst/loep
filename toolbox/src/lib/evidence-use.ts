import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { canonicalJson, observeJsonReads } from "./canonical.ts";
import { buildDossier } from "./dossier.ts";
import { bookkeeping } from "./evidence-files.ts";
import { loadIgnored, type NotInDossier } from "./evidence-ignored.ts";
import { loadAllProcedures } from "./procedures.ts";
import { loadRun, type RunData } from "./rundata.ts";

/**
 * The run-time half of the check that no collected evidence falls away unseen (the compile-time
 * half is lib/evidence-files.ts). On a real run it lists every field the sweep wrote, follows each
 * into the dossiers of all procedures and into the gate, and names every field that does not
 * arrive and that the list in lib/evidence-ignored.json does not account for.
 *
 * A field is named by its file and its keys: `site-states/*\/tabwalk.json:stops[].focusPixelShare`.
 * The directory of a page, state or document becomes `*`, a position in a list `[]`, and a key
 * that is data rather than a name (a tag name, an address) `*`. Paths stop at PATH_DEPTH keys: what
 * lies below counts for the field at that depth.
 *
 * Arriving is more than being read. A field whose values are distinctive (a string of six
 * characters or more, a number with decimals) arrives only when one of its values is in a dossier
 * or in the outcome of the gate; read but not there, it is `derived`, and has to be on the list
 * with a reason like any field nobody reads. Rows of a list are also counted per value of
 * DISCRIMINATORS: when every row measured at 320 wide stays away while rows of the default window
 * arrive, that is named as `<list>{width=320}`.
 */
export const PATH_DEPTH = 4;

/** Fields of a row or of what holds it that split the rows into groups that should arrive alike. */
export const DISCRIMINATORS = ["width", "scheme", "viewport", "colorScheme"];

/** The name of an evidence file as the check uses it, from its path in the run; null for a file that is not evidence (see BOOKKEEPING). */
export function evidenceFile(path: string): string | null {
  const plain = path.split(sep).join("/");
  if (!plain.endsWith(".json") || bookkeeping(plain)) return null;
  const match = /^(pages|site-states|documents|media)\/[^/]+\/(.+)$/.exec(plain);
  return match ? `${match[1]}/*/${match[2]}` : plain;
}

/** A key that names a field keeps its name; a key that is itself data (a tag name such as H1, an address, a label such as P1) becomes `*`. */
export function keyName(key: string): string {
  return /^[a-z][A-Za-z0-9_-]*$/.test(key) ? key : "*";
}

const childPath = (path: string, key: string): string => (path.endsWith(":") ? `${path}${keyName(key)}` : `${path}.${keyName(key)}`);

/** The field that holds `path`: a list's own field for its rows, the file for a top-level key. */
export function parentOf(path: string): string | null {
  if (!path.includes(":")) return null;
  const inner = path.replace(/(\[\])+$/, "");
  const cut = Math.max(inner.lastIndexOf("."), inner.lastIndexOf(":"));
  const parent = inner.slice(0, cut).replace(/(\[\])+$/, "");
  return parent.endsWith(":") ? parent.slice(0, -1) : parent;
}

/** A value that can be recognised in a dossier: a string of six characters or more, or a number with decimals. */
export function distinctive(value: unknown): value is string | number {
  if (typeof value === "string") return value.trim().length >= 6;
  return typeof value === "number" && !Number.isInteger(value) && String(value).length >= 4;
}

const SAMPLES = 6;
const addSample = (list: (string | number)[], value: string | number): void => {
  if (list.includes(value)) return;
  list.push(value);
  // The longest strings say the most; numbers stay as they come.
  list.sort((a, b) => String(b).length - String(a).length);
  if (list.length > SAMPLES) list.pop();
};

/** What the sweep wrote, as fields with sample values and as rows of lists. */
export interface Written {
  fields: Map<string, { values: (string | number)[] }>;
  children: Map<string, string[]>;
  rows: { list: string; group: string; row: object; values: (string | number)[] }[];
}

export function emptyWritten(): Written {
  return { fields: new Map(), children: new Map(), rows: [] };
}

/** Adds every field path in a value read from `file` to `into`, down to PATH_DEPTH keys. */
export function addFields(file: string, value: unknown, into: Written = emptyWritten()): Written {
  const field = (path: string): { values: (string | number)[] } => {
    let known = into.fields.get(path);
    if (!known) {
      known = { values: [] };
      into.fields.set(path, known);
      const parent = parentOf(path);
      if (parent !== null) into.children.set(parent, [...(into.children.get(parent) ?? []), path]);
    }
    return known;
  };
  const subtree = (node: unknown, values: (string | number)[]): void => {
    if (distinctive(node)) addSample(values, node);
    else if (node !== null && typeof node === "object") for (const child of Object.values(node)) subtree(child, values);
  };
  const groupOf = (node: object, context: string[]): string[] => {
    const own = DISCRIMINATORS.filter((key) => key in node).map((key) => `${key}=${JSON.stringify((node as Record<string, unknown>)[key])}`);
    return [...context.filter((entry) => !own.some((mine) => mine.split("=")[0] === entry.split("=")[0])), ...own];
  };
  const walk = (node: unknown, path: string, depth: number, context: string[]): void => {
    if (Array.isArray(node)) {
      for (const entry of node) {
        if (entry !== null && typeof entry === "object" && !Array.isArray(entry)) {
          const group = groupOf(entry, context);
          const values: (string | number)[] = [];
          subtree(entry, values);
          // A row is grouped by what holds it (the window of a contrast measurement for its controls), not by its own fields: a target has a width of its own.
          into.rows.push({ list: path.endsWith(":") ? `${path}[]` : path, group: [...context].sort().join(","), row: entry, values });
          walk(entry, `${path}[]`, depth, group);
        } else walk(entry, `${path}[]`, depth, context);
      }
      return;
    }
    if (node === null || typeof node !== "object") {
      if (distinctive(node)) addSample(field(path.replace(/(\[\])+$/, "").replace(/:$/, "")).values, node);
      return;
    }
    if (depth >= PATH_DEPTH) {
      subtree(node, field(path.replace(/(\[\])+$/, "")).values);
      return;
    }
    const own = groupOf(node, context);
    for (const [key, child] of Object.entries(node)) {
      const next = childPath(path, key);
      field(next);
      walk(child, next, depth + 1, own);
    }
  };
  field(file);
  walk(value, `${file}:`, 0, []);
  return into;
}

/** The evidence files under a run directory, as [name for the check, path]. Directories that hold only bookkeeping are not entered. */
export function evidenceFilesIn(runDir: string): [string, string][] {
  const found: [string, string][] = [];
  const visit = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(dir, entry.name);
      const inRun = relative(runDir, path).split(sep).join("/");
      if (entry.isDirectory()) {
        if (!bookkeeping(`${inRun}/x.json`)) visit(path);
      } else if (entry.isFile()) {
        const name = evidenceFile(inRun);
        if (name) found.push([name, path]);
      }
    }
  };
  visit(runDir);
  return found;
}

/** What a reader did with the fields: touched while building, read while written out, and the values it gave. */
export interface Reading {
  touched: Set<string>;
  serialized: Set<string>;
  /** The rows (as parsed) that were read while building, and that were written out whole or in part. */
  touchedRows: WeakSet<object>;
  rows: WeakSet<object>;
  strings: Set<string>;
  text: string;
  numbers: Set<number>;
}

const emptyReading = (): Reading => ({ touched: new Set(), serialized: new Set(), touchedRows: new WeakSet(), rows: new WeakSet(), strings: new Set(), text: "", numbers: new Set() });

/** Takes the values of an outcome as written out, so that a value of the run can be recognised in it. */
export function addOutput(reading: Reading, text: string): void {
  const strings = new Set<string>();
  const visit = (node: unknown): void => {
    if (typeof node === "string") strings.add(node);
    else if (typeof node === "number") reading.numbers.add(node);
    else if (node !== null && typeof node === "object") for (const child of Object.values(node)) visit(child);
  };
  visit(JSON.parse(text));
  for (const value of strings) reading.strings.add(value);
  reading.text = [...reading.strings].join("\n");
}

/** Whether a value of the run is in what a reader gave: whole, as the start of a longer text, or rounded. */
export function delivered(reading: Reading, value: string | number): boolean {
  if (typeof value === "string") return reading.strings.has(value) || reading.text.includes(value.slice(0, 40));
  return [value, Number(value.toFixed(3)), Number(value.toFixed(2)), Number(value.toFixed(1))].some((candidate) => reading.numbers.has(candidate));
}

/**
 * Wraps what is read from evidence files so that every field a reader gets is noted under its
 * path. Nothing is noted while `into` is null: the picking and spreading of lib/rundata.ts while
 * it loads a run is not use.
 */
export class ReadRecorder {
  into: { paths: Set<string>; rows: WeakSet<object> } | null = null;
  private readonly proxies = new WeakMap<object, object>();

  wrap(value: unknown, path: string, depth = 0): unknown {
    if (value === null || typeof value !== "object") return value;
    const known = this.proxies.get(value);
    if (known) return known;
    // The field that holds this value: a list of strings that rundata took out of its file is used when anything of it is read.
    const held = path.replace(/(\[\])+$/, "").replace(/:$/, "");
    const note = (target: object, key: string): string | null => {
      this.into?.rows.add(target);
      if (depth >= PATH_DEPTH) return null;
      const next = childPath(path, key);
      this.into?.paths.add(next);
      return next;
    };
    const proxy = new Proxy(value, {
      get: (target, key, receiver) => {
        this.into?.paths.add(held);
        const child: unknown = Reflect.get(target, key, receiver);
        if (typeof key === "symbol" || !Object.hasOwn(target, key)) return child;
        // A property that can never change has to come back as itself.
        const descriptor = Reflect.getOwnPropertyDescriptor(target, key);
        if (descriptor && !descriptor.configurable && !descriptor.writable) return child;
        if (Array.isArray(target)) return /^\d+$/.test(key) ? this.wrap(child, `${path}[]`, depth) : child;
        const next = note(target, key);
        return next === null ? child : this.wrap(child, next, depth + 1);
      },
      has: (target, key) => {
        this.into?.paths.add(held);
        if (typeof key === "string" && !Array.isArray(target) && Object.hasOwn(target, key)) note(target, key);
        return Reflect.has(target, key);
      },
    });
    this.proxies.set(value, proxy);
    return proxy;
  }
}

/** What reads the run: the dossiers, and apart from them the gate. Each returns what it would write out. */
export interface Readers {
  dossiers: (run: RunData) => unknown[] | Promise<unknown[]>;
  gate: (run: RunData) => unknown | Promise<unknown>;
}

/** The dossier of every procedure, as the instrument tasks build them. */
export function allDossiers(run: RunData): unknown[] {
  return loadAllProcedures().procedures.map((procedure) => buildDossier(run, procedure));
}

/** The fixed checks of the gate. */
export async function gateReads(run: RunData): Promise<unknown> {
  const { gateChecks } = await import("../commands/gate.ts");
  return gateChecks(run);
}

/**
 * Loads the run with every evidence field tagged, lets the readers build what they build, then
 * writes it out as the instrument tasks write a dossier. Returns what was written and how each reader used it.
 */
export async function readRun(runDir: string, readers: Readers = { dossiers: allDossiers, gate: gateReads }): Promise<{ written: Written; dossiers: Reading; gate: Reading }> {
  const recorder = new ReadRecorder();
  const loaded = new Map<string, { name: string; value: unknown }>();
  observeJsonReads((path, value) => {
    const name = evidenceFile(relative(runDir, path));
    if (!name) return value;
    loaded.set(path, { name, value });
    return recorder.wrap(value, `${name}:`);
  });
  const dossiers = emptyReading();
  const gate = emptyReading();
  try {
    const run = await loadRun(runDir);
    recorder.into = { paths: dossiers.touched, rows: dossiers.touchedRows };
    const built = await readers.dossiers(run);
    recorder.into = { paths: dossiers.serialized, rows: dossiers.rows };
    addOutput(dossiers, `[${built.map((dossier) => canonicalJson(dossier)).join(",")}]`);
    recorder.into = { paths: gate.touched, rows: gate.touchedRows };
    const checked = await readers.gate(run);
    recorder.into = { paths: gate.serialized, rows: gate.rows };
    addOutput(gate, canonicalJson(checked ?? null));
  } finally {
    recorder.into = null;
    observeJsonReads(null);
  }
  // What the run holds, from the very values the readers had where they were loaded, and read here for the rest.
  const written = emptyWritten();
  for (const [name, path] of evidenceFilesIn(runDir)) addFields(name, loaded.get(path)?.value ?? JSON.parse(readFileSync(path, "utf8")), written);
  return { written, dossiers, gate };
}

export type Arrival = "delivered" | "derived" | "unread";

/** Whether a field arrives with a reader, is only used to work something out, or is not read at all. */
export function arrival(written: Written, reading: Reading): (path: string) => Arrival {
  const memo = new Map<string, Arrival>();
  const of = (path: string): Arrival => {
    const known = memo.get(path);
    if (known) return known;
    const children = written.children.get(path) ?? [];
    const values = written.fields.get(path)?.values ?? [];
    const read = reading.touched.has(path) || reading.serialized.has(path);
    let result: Arrival;
    if (children.length > 0) {
      const below = children.map(of);
      result = below.includes("delivered") ? "delivered" : read || below.includes("derived") ? "derived" : "unread";
    } else if (values.length > 0) result = read && values.some((value) => delivered(reading, value)) ? "delivered" : read ? "derived" : "unread";
    else result = read ? "delivered" : "unread";
    memo.set(path, result);
    return result;
  };
  return of;
}

export interface Missing {
  path: string;
  /** unread: no reader reads it; derived: read to work something out, but its values are not in a dossier; rows: a group of rows that never arrives. */
  kind: Arrival | "rows";
  /** The gate reads it, or gives its values. */
  gate: boolean;
}

/** The outermost fields that do not arrive in a dossier, and groups of rows that never do while others of the same list do. */
export function missing(written: Written, dossiers: Reading, gate: Reading): Missing[] {
  const inDossier = arrival(written, dossiers);
  const inGate = arrival(written, gate);
  const found: Missing[] = [];
  const visit = (path: string): void => {
    const state = inDossier(path);
    if (state !== "delivered") {
      found.push({ path, kind: state, gate: inGate(path) !== "unread" });
      return;
    }
    for (const child of written.children.get(path) ?? []) visit(child);
  };
  for (const path of written.fields.keys()) if (!path.includes(":")) visit(path);
  // Rows per group: a list whose rows arrive for one window or scheme and never for another.
  const lists = new Map<string, Map<string, { known: number; arrived: number }>>();
  for (const { list, group, row, values } of written.rows) {
    // Read while building and its values in a dossier, or written out: a value that another row of the same list also has does not count on its own.
    const rowArrived = dossiers.rows.has(row) || (dossiers.touchedRows.has(row) && values.some((value) => delivered(dossiers, value)));
    if (!rowArrived && values.length === 0) continue;
    const groups = lists.get(list) ?? new Map<string, { known: number; arrived: number }>();
    const counts = groups.get(group) ?? { known: 0, arrived: 0 };
    counts.known++;
    if (rowArrived) counts.arrived++;
    groups.set(group, counts);
    lists.set(list, groups);
  }
  for (const [list, groups] of lists) {
    if (groups.size < 2 || ![...groups.values()].some((counts) => counts.arrived > 0)) continue;
    for (const [group, counts] of groups) if (counts.arrived === 0 && group !== "") found.push({ path: `${list}{${group}}`, kind: "rows", gate: false });
  }
  return found.sort((a, b) => a.path.localeCompare(b.path));
}

/** The paths an entry of the list stands for: itself, or each of its children. */
export function entryPaths(key: string, entry: NotInDossier): string[] {
  return entry.children ? entry.children.map((child) => (child.startsWith("[") || child.startsWith("{") ? `${key}${child}` : key.endsWith(":") ? `${key}${child}` : `${key}.${child}`)) : [key];
}

export interface EvidenceUse {
  /** How many fields the sweep wrote. */
  written: number;
  /** Not arriving and not on the list: the check fails on these. */
  unread: Missing[];
  /** Paths on the list that arrive now: the line can go. */
  read: { path: string; entry: NotInDossier }[];
  /** Paths on the list that this run did not write: it cannot say whether they are still needed. */
  notWritten: string[];
  /** Everything that does not arrive, listed or not: for --write-list. */
  all: Missing[];
}

/** Compares what arrives with the list. */
export function compareUse(written: Written, dossiers: Reading, gate: Reading, list: Record<string, NotInDossier> = loadIgnored()): EvidenceUse {
  const all = missing(written, dossiers, gate);
  const listed = new Map<string, NotInDossier>();
  for (const [key, entry] of Object.entries(list)) for (const path of entryPaths(key, entry)) listed.set(path, entry);
  const missingPaths = new Set(all.map((entry) => entry.path));
  const inDossier = arrival(written, dossiers);
  const rowGroups = new Set(written.rows.map((row) => `${row.list}{${row.group}}`));
  const isWritten = (path: string): boolean => (path.endsWith("}") ? rowGroups.has(path) : written.fields.has(path));
  // A listed path that is not missing itself may lie inside one that is: then it is still covered.
  const inside = (path: string): boolean => {
    for (let parent = parentOf(path); parent !== null; parent = parentOf(parent)) if (missingPaths.has(parent)) return true;
    return false;
  };
  return {
    written: written.fields.size,
    unread: all.filter((entry) => !listed.has(entry.path)),
    read: [...listed].filter(([path]) => isWritten(path) && !missingPaths.has(path) && !inside(path) && (path.endsWith("}") || inDossier(path) === "delivered")).map(([path, entry]) => ({ path, entry })),
    notWritten: [...listed.keys()].filter((path) => !isWritten(path)),
    all,
  };
}

/** The whole check on one run. */
export async function evidenceUse(runDir: string, readers?: Readers, list?: Record<string, NotInDossier>): Promise<EvidenceUse> {
  const { written, dossiers, gate } = await readRun(runDir, readers);
  return compareUse(written, dossiers, gate, list);
}

const KIND_NL: Record<Missing["kind"], string> = {
  unread: "geschreven, maar niets leest het",
  derived: "gelezen om iets uit af te leiden, maar de waarden staan in geen dossier",
  rows: "deze rijen bereiken geen dossier, andere rijen van dezelfde lijst wel",
  delivered: "",
};

/** The outcome in Dutch, for the report of the sweep check. */
export function evidenceUseNl(use: Pick<EvidenceUse, "unread" | "read">): string[] {
  const lines = use.unread.map((entry) => `${entry.path}: ${KIND_NL[entry.kind]}${entry.gate ? " (de poort leest het wel)" : ""}; lever het aan een dossier of zet het met een reden in toolbox/src/lib/evidence-ignored.json`);
  lines.push(...use.read.map(({ path, entry }) => `${path}: staat op de lijst${entry.issue ? ` (#${entry.issue})` : ""}, maar bereikt nu een dossier; haal de regel weg als dat op elke variant zo is`));
  return lines;
}

/**
 * The outcome of a run that measured only part of the pages (--only-disruptions): a field that is
 * only written when it has something to say comes and goes there from run to run, so such a run
 * names what does not arrive and never fails on it, and it does not count for readEverywhere.
 */
export type RunUse<T extends keyof EvidenceUse> = Pick<EvidenceUse, T> & { partial?: boolean };

/** Whether the outcomes fail: a full run with a field that arrives nowhere and is not on the list. A partial run only reports. */
export function unreadFails(uses: RunUse<"unread">[]): boolean {
  return uses.some((use) => !use.partial && use.unread.length > 0);
}

/**
 * Entries that arrive on every full run that wrote them: with two full runs or more, the line has to go. Partial runs do not count, either way.
 * A SOMETIMES entry never has to go: it arrives exactly when the testsite gives it something to say, and that the two variants
 * both did on one run says nothing about a real site, while the next run of the same variant may not.
 */
export function readEverywhere(all: RunUse<"read" | "notWritten">[]): string[] {
  const uses = all.filter((use) => !use.partial);
  if (uses.length < 2) return [];
  const paths = new Set(uses.flatMap((use) => use.read.filter((entry) => entry.entry.why !== "SOMETIMES").map((entry) => entry.path)));
  return [...paths].filter((path) => uses.every((use) => use.read.some((entry) => entry.path === path) || use.notWritten.includes(path))).sort();
}

/** Whether a directory looks like a run: for the command line of --write-list. */
export const isRun = (dir: string): boolean => existsSync(join(dir, "sample.json"));
