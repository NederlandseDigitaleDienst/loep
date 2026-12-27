import { AsyncLocalStorage } from "node:async_hooks";
import { noteTimelineLimit, timelineSpan } from "../lib/timeline.ts";

/** What came of a step: its value, or why not. `error` is what the step threw; without it the time was up. */
export type Limited<T> = { ok: true; value: T } | { ok: false; reason: string; error?: Error };

/** How long a stopped step waits for what it opened to close: a browser that no longer answers holds nothing beyond this. */
const CLOSE_LIMIT_MS = 5_000;

/**
 * What a step opened and a step that runs out of time closes: a page that is closed sends nothing
 * more, also not the form it was about to submit (#723). Follow a page or a browser context that
 * the step works on; one that is followed after the step stopped closes at once.
 */
export class StepStop {
  private ended = false;

  /** Whether the step ran out: work that is still going on after that opens nothing new. */
  get stopped(): boolean {
    return this.ended;
  }
  private readonly open = new Set<{ close(): Promise<unknown> }>();

  watch(target: { close(): Promise<unknown> }): void {
    if (this.ended) {
      void target.close().catch(() => undefined);
      return;
    }
    this.open.add(target);
  }

  /** Follow something no longer: it is closed already. */
  forget(target: { close(): Promise<unknown> }): void {
    this.open.delete(target);
  }

  /**
   * Close everything the step opened, once: a second call after it already stopped does nothing.
   * A browser that no longer answers can keep a close pending forever, so the step waits at most
   * `limitMs` for it: the step ended at its limit, and closing goes on without it.
   */
  async stop(limitMs = CLOSE_LIMIT_MS): Promise<void> {
    if (this.ended) return;
    this.ended = true;
    const closing = Promise.all([...this.open].map((target) => target.close().catch(() => undefined)));
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, limitMs);
    });
    try {
      await Promise.race([closing, limit]);
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * Run one step with a time limit. A page that never settles must not stall whoever
 * asked; the step is reported as not done instead. The work itself is not interrupted:
 * the caller has to discard the page it was running on, and a `stop` closes what the
 * step opened, so that nothing it was still doing reaches the site.
 */
export async function withinTime<T>(limitMs: number, work: () => Promise<T>, stop?: StepStop): Promise<Limited<T>> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), limitMs);
  });
  try {
    const outcome = await Promise.race([work().then((value) => ({ value }), (error: Error) => ({ failed: error })), limit]);
    if (outcome === "timeout") {
      noteTimelineLimit(limitMs);
      await stop?.stop();
      return { ok: false, reason: `geen antwoord binnen ${limitMs / 1000} seconden` };
    }
    if ("failed" in outcome) return { ok: false, reason: (outcome.failed.message ?? String(outcome.failed)).split("\n")[0]!, error: outcome.failed };
    return { ok: true, value: outcome.value };
  } finally {
    clearTimeout(timer);
  }
}

/** A step that is silent for longer than this says that it still runs. */
export const STILL_RUNNING_MS = 30_000;

/** One line of progress on stderr: which command, which probe, how many of how many, and what it is about. */
export function progressLine(command: string, probe: string | null, index: number, total: number, what: string): string {
  return `${command}${probe ? ` ${probe}` : ""} ${index + 1}/${total} ${what}\n`;
}

/**
 * Run a step and say every half minute that it still runs, so that a long step does not look
 * like a command that hangs. A step that is done sooner writes nothing here.
 */
export async function sayingItRuns<T>(what: string, work: () => Promise<T>, everyMs = STILL_RUNNING_MS, write: (line: string) => void = (line) => void process.stderr.write(line)): Promise<T> {
  const started = Date.now();
  const timer = setInterval(() => write(`${what} loopt nog (${Math.round((Date.now() - started) / 1000)}s)\n`), everyMs);
  timer.unref();
  // Only the outermost step is told: a step within a step is part of its time already.
  const observer = insideStep.getStore() === undefined ? stepObserver : null;
  try {
    // In a command that records its timeline (#933), each step is a span of it, also a step within a step.
    const spanned = (): Promise<T> => timelineSpan(what, work);
    return await (observer ? insideStep.run(true, spanned) : spanned());
  } finally {
    clearInterval(timer);
    observer?.(what, Date.now() - started);
  }
}

/** Who is told how long each step took: the regression check of the sweep, for its time per page (#927). Nobody else. */
let stepObserver: ((what: string, ms: number) => void) | null = null;
const insideStep = new AsyncLocalStorage<true>();

/** Be told, per outermost step of `sayingItRuns`, what it was about and how many milliseconds it took; null stops it. */
export function observeStepTimes(observer: ((what: string, ms: number) => void) | null): void {
  stepObserver = observer;
}
