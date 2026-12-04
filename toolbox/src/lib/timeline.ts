import { AsyncLocalStorage } from "node:async_hooks";
import { appendFileSync } from "node:fs";
import { join } from "node:path";

/*
 * Where the time of a sweep goes (#933). The commands that replay recipes and measure pages and states
 * (check-site, collect, contrast, states) write one line per step into the run: when it began, how long it
 * took, how much of that was waiting on the pace of the run or on a blockade, whether a time limit ran out
 * while it was open, and for a step of a recipe which action on which element it was. `audit timeline`
 * draws the run from these lines and from what the run already holds.
 *
 * Recording costs one line per step and changes nothing the step does: a write that fails is dropped, and
 * outside a recording command (an agent's session, a test) every call here does nothing.
 */

/** The lines of the timeline, in the run. */
export const TIMELINE_LOG = "tijdlijn.jsonl";

export type TimelineKind = "command" | "span" | "replay" | "step";

/** One line of `tijdlijn.jsonl`. */
export interface TimelineEntry {
  kind: TimelineKind;
  /** The command that wrote it, once per process and command: `collect-lx3k9a`. */
  session: string;
  command: string;
  id: number;
  /** The frame it ran in; null at the top of its command. */
  parent: number | null;
  /** What it was about, in the words of the progress line: `states P03 toetsen`, `toestand component-menu`. */
  what: string;
  /** Milliseconds since the epoch. */
  start: number;
  ms: number;
  /** Of `ms`: waiting before a navigation for the pace of the run. */
  paceMs: number;
  /** Of `ms`: waiting out the pause of a blockade (a 429, an outage). */
  blockadeMs: number;
  outcome: "ok" | "failed" | "skipped";
  reason?: string;
  /**
   * A time limit of this many milliseconds ran out while this was open. For a step or a replay: it was cut off there.
   * For a span: a limit inside it ran out, which may have cut off only a part, such as the media of a page.
   */
  limitMs?: number;
  /** A step that stopped on its own time-out, such as a click that never got an answer. */
  timedOut?: true;
  /** For a replay and a step: the recipe. */
  recipe?: string;
  /** For a step: its number in the recipe, from 1, its action and the element it acts on. */
  index?: number;
  action?: string;
  target?: string;
}

interface Recording {
  path: string;
  session: string;
  command: string;
  next: number;
  /** False after a write failed: the run goes on without its timeline. */
  writing: boolean;
}

interface Frame {
  id: number;
  parent: Frame | null;
  kind: TimelineKind;
  paceMs: number;
  blockadeMs: number;
  limitMs: number | null;
  open: Set<Frame>;
}

interface Context {
  recording: Recording;
  frame: Frame | null;
}

const store = new AsyncLocalStorage<Context>();

function write(recording: Recording, entry: Omit<TimelineEntry, "session" | "command">): void {
  if (!recording.writing) return;
  try {
    appendFileSync(recording.path, `${JSON.stringify({ session: recording.session, command: recording.command, ...entry })}\n`);
  } catch {
    recording.writing = false;
  }
}

/**
 * Run a command and record its timeline into the run. A run under seal gets nothing: its evidence stays as it
 * was sealed (the commands that record refuse a sealed run before they get here).
 */
export async function recordTimeline<T>(runDir: string, command: string, work: () => Promise<T>): Promise<T> {
  const path = join(runDir, TIMELINE_LOG);
  // Imported here: the instruments import this module, and the seal brings much of the toolbox with it.
  const { underSeal } = await import("./seal.ts");
  if (underSeal(path) !== null) return work();
  // Unique per process and call: two processes of the same command append to the same file, and their ids must not mix.
  const recording: Recording = { path, session: `${command}-${Date.now().toString(36)}-${process.pid.toString(36)}${Math.random().toString(36).slice(2, 6)}`, command, next: 1, writing: true };
  const started = Date.now();
  const top: Frame = { id: recording.next++, parent: null, kind: "command", paceMs: 0, blockadeMs: 0, limitMs: null, open: new Set() };
  let failed: string | null = null;
  try {
    return await store.run({ recording, frame: top }, work);
  } catch (error) {
    failed = firstLine(error);
    throw error;
  } finally {
    write(recording, { kind: "command", id: top.id, parent: null, what: command, start: started, ms: Date.now() - started, paceMs: top.paceMs, blockadeMs: top.blockadeMs, outcome: failed === null ? "ok" : "failed", ...(failed !== null ? { reason: failed } : {}) });
  }
}

const firstLine = (error: unknown): string => String((error as Error)?.message ?? error).split("\n")[0]!.slice(0, 300);

/** A frame of the timeline that is open: what runs inside `run` counts toward it, and `end` writes its line. */
export class TimelineFrame {
  private readonly started = Date.now();
  private ended = false;

  private readonly context: Context;
  private readonly frame: Frame;
  private readonly what: string;
  private readonly fields: Pick<TimelineEntry, "recipe" | "index" | "action" | "target">;

  constructor(context: Context, frame: Frame, what: string, fields: Pick<TimelineEntry, "recipe" | "index" | "action" | "target">) {
    this.context = context;
    this.frame = frame;
    this.what = what;
    this.fields = fields;
  }

  get kind(): TimelineKind {
    return this.frame.kind;
  }

  run<T>(work: () => Promise<T>): Promise<T> {
    return store.run({ recording: this.context.recording, frame: this.frame }, work);
  }

  end(outcome: TimelineEntry["outcome"], reason?: string | null, timedOut = false): void {
    if (this.ended) return;
    this.ended = true;
    this.frame.parent?.open.delete(this.frame);
    const { frame } = this;
    write(this.context.recording, {
      kind: frame.kind,
      id: frame.id,
      parent: frame.parent?.id ?? null,
      what: this.what,
      start: this.started,
      ms: Date.now() - this.started,
      paceMs: frame.paceMs,
      blockadeMs: frame.blockadeMs,
      outcome,
      ...(reason ? { reason: reason.split("\n")[0]!.slice(0, 300) } : {}),
      ...(frame.limitMs !== null ? { limitMs: frame.limitMs } : {}),
      ...(timedOut ? { timedOut: true as const } : {}),
      ...this.fields,
    });
  }
}

/** Open a frame inside the current one; null when nothing is recorded. */
export function openTimelineFrame(kind: Exclude<TimelineKind, "command">, what: string, fields: Pick<TimelineEntry, "recipe" | "index" | "action" | "target"> = {}): TimelineFrame | null {
  const context = store.getStore();
  if (!context) return null;
  const parent = context.frame;
  const frame: Frame = { id: context.recording.next++, parent, kind, paceMs: 0, blockadeMs: 0, limitMs: null, open: new Set() };
  parent?.open.add(frame);
  return new TimelineFrame(context, frame, what, fields);
}

/** Run `work` as a span of the timeline: a page, a state, a probe. Outside a recording command it only runs `work`. */
export async function timelineSpan<T>(what: string, work: () => Promise<T>): Promise<T> {
  const frame = openTimelineFrame("span", what);
  if (!frame) return work();
  try {
    const value = await frame.run(work);
    frame.end("ok");
    return value;
  } catch (error) {
    frame.end("failed", firstLine(error));
    throw error;
  }
}

/** The kind of the frame that is open now, if anything is recorded. */
export const currentTimelineKind = (): TimelineKind | null => store.getStore()?.frame?.kind ?? null;

/** Time spent waiting, for the frame that is open and every frame around it. */
export function noteTimelineWait(kind: "pace" | "blockade", ms: number): void {
  if (ms <= 0) return;
  for (let frame = store.getStore()?.frame ?? null; frame; frame = frame.parent) {
    if (kind === "pace") frame.paceMs += ms;
    else frame.blockadeMs += ms;
  }
}

/** A time limit ran out: the frame that set it, and everything still open inside it, is marked. */
export function noteTimelineLimit(limitMs: number): void {
  const frame = store.getStore()?.frame;
  if (!frame) return;
  const mark = (each: Frame): void => {
    if (each.limitMs === null) each.limitMs = limitMs;
    for (const inner of each.open) mark(inner);
  };
  mark(frame);
}

/**
 * A callback that Playwright calls later, such as the handler of a route, bound to the frame that is open now: a wait it
 * makes counts toward the page or state that set it up, not toward whatever opened the browser. A step of a recipe (such
 * as loading the first page) ends long before the handler stops being called, so it binds to the frame around the step.
 * Only the timeline is bound: whatever else the handler reads from its async context stays as it was. Outside a
 * recording it is the callback itself.
 */
export function timelineBound<F extends (...args: never[]) => unknown>(callback: F): F {
  const context = store.getStore();
  if (!context) return callback;
  let frame = context.frame;
  while (frame?.kind === "step") frame = frame.parent;
  const bound: Context = { recording: context.recording, frame };
  return ((...args: Parameters<F>) => store.run(bound, () => callback(...args))) as F;
}
