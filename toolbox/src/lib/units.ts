import { AsyncLocalStorage } from "node:async_hooks";
import { findNotMeasured } from "./not-measured.ts";

/**
 * What a second run of a command keeps of the first, piece by piece. A command that goes over pages and
 * states one after the other often shares something between them: a button is tried on the first page that
 * has it, a form is sent once, a limit runs out. What one piece does then depends on the pieces before it.
 *
 * Each piece (a unit) is run with a recording of what it read from and wrote to that shared state. The next run
 * keeps the piece when what it depends on from outside (its key: the page or state as measured) is the same, and
 * every read of the shared state gives what it gave then; it then does the writes again, so the pieces after it
 * see the same state as in a run from scratch. Otherwise the piece is measured again. That is the same evidence
 * a run from scratch gives, for every piece of which what it depends on did not change.
 */

/** One read or write of a shared store: the store, the operation and its arguments, a read with what it gave. */
export type Op = [store: string, op: string, ...args: unknown[]];

/** What a replay of a unit needs to know that is not in its operations, such as the limit a store is held to now. */
export interface ReplayContext {
  /** Per store, the number of entries at which it counts as full for this unit, when that follows from the run and not from the unit. */
  cap?: Record<string, number>;
}

/** Shared state a unit can read and write, so that what it did can be checked and done again. */
export interface TracedStore {
  /** A copy of what it holds now, to go back to when a replay turns out not to hold. */
  snapshot(): unknown;
  restore(snapshot: unknown): void;
  /** Do a recorded operation again: a read says whether it gives what it gave then, a write is done and says true. */
  replay(op: string, args: unknown[], context: ReplayContext): boolean;
}

const recording = new AsyncLocalStorage<Op[]>();

/** Note an operation on a store, when a unit is being recorded. */
export function note(...op: Op): void {
  recording.getStore()?.push(op);
}

/** Run outside any recording: for work that is not part of the unit around it. */
export function unrecorded<T>(work: () => T): T {
  return recording.exit(work);
}

/** A set of strings shared between units: every lookup and change is noted. */
export class TracedSet extends Set<string> implements TracedStore {
  readonly storeName: string;

  constructor(storeName: string, values: Iterable<string> = []) {
    super();
    this.storeName = storeName;
    for (const value of values) super.add(value);
  }

  override has(value: string): boolean {
    const found = super.has(value);
    note(this.storeName, "has", value, found);
    return found;
  }

  override add(value: string): this {
    note(this.storeName, "add", value);
    return super.add(value);
  }

  override delete(value: string): boolean {
    note(this.storeName, "delete", value);
    return super.delete(value);
  }

  /** Whether the set holds `cap` entries or more: a limit that is checked this way can differ between runs without the unit doing otherwise. */
  reachedCap(cap: number): boolean {
    const full = this.size >= cap;
    note(this.storeName, "cap", cap, full);
    return full;
  }

  snapshot(): unknown {
    return [...super.values()];
  }

  restore(snapshot: unknown): void {
    super.clear();
    for (const value of snapshot as string[]) super.add(value);
  }

  replay(op: string, args: unknown[], context: ReplayContext): boolean {
    const [value, result] = args as [string, unknown];
    if (op === "has") return super.has(value) === result;
    if (op === "add") return void super.add(value), true;
    if (op === "delete") return void super.delete(value), true;
    // A limit that follows from the run, as that of the settings in the states, is the one of now; any other the one it was.
    if (op === "cap") return (this.size >= (context.cap?.[this.storeName] ?? (args[0] as number))) === args[1];
    return false;
  }
}

/** Whether a set reached a limit; through the set when it notes this, so that a unit holds also when the set is larger than before. */
export const reachedCap = (set: Set<string>, cap: number): boolean => (set instanceof TracedSet ? set.reachedCap(cap) : set.size >= cap);

/** One unit as a later run finds it: what it depends on from outside, what it did with the shared state, and what it gave. */
export interface Unit<Out = unknown, Notes = unknown> {
  key: string;
  ops: Op[];
  out: Out;
  /** What the unit noted beside its result, to be taken over in its place when it is kept. */
  notes: Notes;
}

/** The units of one command in a run. */
export interface UnitsFile {
  version: number;
  /** What every unit depends on: when it differs, nothing is kept. */
  base: string;
  units: Record<string, Unit>;
  /** Only of a command that stopped halfway: what it already sent to the site, so it is not sent again. */
  sent?: unknown[];
}

/** Deep copy of what a unit gave, so a caller can change it without changing what is kept. */
export const copy = <T>(value: T): T => (value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T));

/**
 * The units of a command: those of the run before, and the ones of this run as they are done or kept.
 * `stores` are the shared states the units can touch, by name.
 */
export class Units {
  private readonly before: Record<string, Unit>;
  private readonly stores = new Map<string, TracedStore>();
  readonly now: Record<string, Unit> = {};
  kept = 0;
  measured = 0;
  /** The ids of the units measured now, in the order they ended. */
  readonly measuredIds: string[] = [];

  constructor(before: Record<string, Unit> | null) {
    this.before = before ?? {};
  }

  register(name: string, store: TracedStore): void {
    this.stores.set(name, store);
  }

  /** The unit of the run before with this id, when it was made against the same key. */
  previous<Out, Notes>(id: string, key: string | null): Unit<Out, Notes> | null {
    const unit = key === null ? undefined : this.before[id];
    return unit && unit.key === key ? (unit as Unit<Out, Notes>) : null;
  }

  /**
   * Do the operations of a unit of the run before again. True when every read gave what it gave then: the writes
   * are done and the stores are as after that unit. False when one did not: the stores are as they were.
   */
  replay(unit: Unit, context: ReplayContext = {}): boolean {
    const touched = [...new Set(unit.ops.map((op) => op[0]))];
    if (touched.some((name) => !this.stores.has(name))) return false;
    const snapshots = new Map(touched.map((name) => [name, this.stores.get(name)!.snapshot()]));
    for (const [store, op, ...args] of unit.ops) {
      if (this.stores.get(store)!.replay(op, args, context)) continue;
      for (const [name, snapshot] of snapshots) this.stores.get(name)!.restore(snapshot);
      return false;
    }
    return true;
  }

  /** Keep a unit of the run before as a unit of this run. */
  keep<Out>(id: string, unit: Unit<Out>): Out {
    this.now[id] = unit as Unit;
    this.kept++;
    return copy(unit.out);
  }

  /** Note a unit measured now, or null when a later run may not keep it. A unit in which something was not measured is never kept: doing it again may close that gap (#180). */
  measuredNow<Out, Notes>(id: string, unit: Unit<Out, Notes> | null): void {
    this.measured++;
    this.measuredIds.push(id);
    if (unit && findNotMeasured(unit.out).length === 0) this.now[id] = copy(unit) as Unit;
  }

  /**
   * A unit as a whole: kept when the run before did it against the same key and every read holds, else done now
   * with a recording. `notes` takes what the unit noted beside its result and puts it back when it is kept;
   * `stands` says whether what was done now may be kept by a later run.
   */
  async unit<Out, Notes>(
    id: string,
    key: string | null,
    work: () => Promise<Out>,
    notes: { mark: () => unknown; since: (mark: unknown) => Notes; restore: (notes: Notes) => void },
    options: { context?: ReplayContext; stands?: (out: Out, noted: Notes) => boolean } = {},
  ): Promise<Out> {
    const earlier = this.previous<Out, Notes>(id, key);
    if (earlier && this.replay(earlier as Unit, options.context)) {
      notes.restore(copy(earlier.notes));
      return this.keep(id, earlier);
    }
    const mark = notes.mark();
    const ops: Op[] = [];
    const out = await recording.run(ops, work);
    const noted = notes.since(mark);
    const stands = key !== null && (options.stands?.(out, noted) ?? true);
    this.measuredNow(id, stands ? { key: key!, ops, out, notes: noted } : null);
    return out;
  }
}
