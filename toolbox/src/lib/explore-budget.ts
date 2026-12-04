import { EXTENSION, type Budget } from "./budget.ts";
import type { ManifestStep } from "./manifest.ts";

/*
 * The time of the exploration as a whole. Every round of the explorer is followed by a full sweep
 * and the gate, and the gate sends the run back to the explorer at most twice. On a site with many
 * kinds of pages that came to three rounds of 191, 60 and 63 minutes from the task of the explorer
 * to the verdict of the gate, half of a run, for a report about the same sample (#730). The explorer
 * itself worked 93 of those minutes: the time is in the sweep and the gate after each round. So the
 * budget is on the wall time of the rounds together, and before a new round starts the gate and
 * `explore` check that a sweep still fits in what is left.
 *
 * Wall time alone also counted what was no exploring at all. In one run the gate found 323 of 240
 * minutes used, after an outage of the site of half an hour, four crashes of the sweep by loep itself
 * and a new login (#903). Those do not count any more: see `exploreTime`.
 */

/** Budget of one session of the exploring agent, the first round at least. */
export const EXPLORE_MAX_COMMANDS = 200;
export const EXPLORE_MAX_MINUTES = 40;

/** Wall minutes of every round of the exploration together, from `explore` to the verdict of the gate, unless `explore --explore-minutes` says otherwise. */
export const EXPLORE_TOTAL_MINUTES = 240;

/** A round shorter than this is no round: the explorer reads the model and the gaps before it measures anything. */
export const EXPLORE_MIN_ROUND_MINUTES = 10;

/** A sweep when the run has none with its own time recorded: what one over a sample of 16 pages and 20 documents took (#730). */
export const SWEEP_MINUTES = 45;

/** The commands of one sweep, each with its own step in the manifest. */
const SWEEP_COMMANDS = ["collect", "contrast", "states", "documents"];

/** What a session can grow to with every extension, as a multiple of what it starts with. */
const WITH_EXTENSIONS = 1 + EXTENSION.share * EXTENSION.max;

/**
 * The most one command, or the time between two, counts: the longest a usual session of the explorer can grow to, 80 minutes.
 * The same in every round: a later round with a shorter session still has a sweep of full length, and a look at the pictures.
 */
const MOST_PER_STRETCH = EXPLORE_MAX_MINUTES * WITH_EXTENSIONS * 60_000;

type Step = Pick<ManifestStep, "command"> & { at?: string; startedAt?: string; seconds?: unknown; only?: unknown; totalMinutes?: unknown };

/**
 * The total of this run: what the last `explore` recorded. Null for a run whose explorer had no
 * total, made before it existed: that run keeps the rounds it had, and notices nothing.
 */
export function exploreTotalMinutes(steps: Step[]): number | null {
  const recorded = steps.findLast((step) => step.command === "explore" && typeof step.totalMinutes === "number");
  return recorded ? (recorded.totalMinutes as number) : null;
}

const time = (value: string | undefined): number => (value ? Date.parse(value) : NaN);

/** A stretch of time in which the site did not answer, as `blockades.json` keeps an outage: from when loep noticed until it answered again. */
export interface Outage {
  from: string;
  to: string;
}

/** What the rounds of the exploration took, in minutes; see `exploreTime`. */
export interface ExploreTime {
  /** What counts against the total. */
  used: number;
  /** Of that, the explorer's own part: from each `explore` to the first command of the sweep after it. */
  explorer: number;
  /** An outage of the site within the rounds, which does not count. */
  outage: number;
  /** Everything else that does not count: a step that failed and ran again, a login or a wait between the commands of a sweep, a night. */
  other: number;
}

const toMinutes = (ms: number): number => Math.round(ms / 6_000) / 10;

/** The milliseconds of [from, to] that fall in one of `spans`, which do not overlap. */
function overlap(from: number, to: number, spans: [number, number][]): number {
  return spans.reduce((sum, [a, b]) => sum + Math.max(0, Math.min(to, b) - Math.max(from, a)), 0);
}

/** Spans merged where they overlap, so that time in two of them is taken out once. */
function merged(spans: [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  for (const [a, b] of spans.filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b) && b > a).sort((x, y) => x[0] - y[0])) {
    const last = out.at(-1);
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

/**
 * What the exploration took so far: per round, from its `explore` to the last `gate` before the next
 * round, or to `now` for the round the gate is judging. Only time in which loep explored or measured
 * counts (#903):
 *
 * - The explorer's part, from `explore` to the first command of the sweep (`collect`, `contrast`,
 *   `states`, `documents`), counts as wall time: the explorer works between the commands of the manifest.
 * - After that a command counts from its own start to its end, as the manifest records it, and the time
 *   between two commands only before a `gate`: that is the look at the pictures. Between the commands of a
 *   sweep the run waits for nothing, so time there is a command that failed and ran again, or a pause.
 * - An outage of the site (`outages`) never counts. A new login by a person leaves no step in the
 *   manifest: between the commands of a sweep it does not count, during the explorer's part it does.
 *
 * Two commands that ran at the same time count once. A stretch of the explorer's part, and a command,
 * counts at most `MOST_PER_STRETCH`: the manifest cannot tell an agent at work from a question to a
 * person or a limit that stopped the run until the next morning, and a machine can sleep while a command
 * runs. A clock that went back counts nothing. The time between the verdict of the gate and the next
 * `explore` is never counted.
 */
export function exploreTime(steps: Step[], now?: string, outages: readonly Outage[] = []): ExploreTime {
  const starts = steps.flatMap((step, index) => (step.command === "explore" ? [index] : []));
  const down = merged(outages.map(({ from, to }) => [time(from), time(to)]));
  let used = 0;
  let explorer = 0;
  let outage = 0;
  let wall = 0;
  starts.forEach((start, n) => {
    const round = steps.slice(start, starts[n + 1] ?? steps.length);
    if (n === starts.length - 1 && now) round.push({ command: "gate", startedAt: now, at: now });
    const verdict = round.findLastIndex((step) => step.command === "gate");
    const counted = round.slice(0, verdict >= 0 ? verdict + 1 : round.length);
    const sweepAt = counted.findIndex((step) => SWEEP_COMMANDS.includes(step.command));
    const first = time(counted[0]!.startedAt ?? counted[0]!.at);
    let cursor = first;
    const add = (from: number, to: number, mine: boolean): void => {
      if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return;
      const net = Math.min(MOST_PER_STRETCH, to - from - overlap(from, to, down));
      used += net;
      if (mine) explorer += net;
    };
    counted.forEach((step, index) => {
      const end = time(step.at);
      const begin = Number.isFinite(time(step.startedAt)) ? time(step.startedAt) : end;
      const exploring = sweepAt < 0 || index < sweepAt;
      // Between two commands: the explorer at work, or after the sweep the look at the pictures before a gate.
      if (exploring || step.command === "gate") add(cursor, begin, exploring);
      // A step that began before the one before it ended ran beside it: only what comes after counts. One that also ended before it is a clock that went back.
      add(end >= cursor ? Math.max(cursor, begin) : begin, end, exploring);
      if (Number.isFinite(end)) cursor = end;
    });
    if (Number.isFinite(first) && Number.isFinite(cursor) && cursor > first) {
      wall += cursor - first;
      outage += overlap(first, cursor, down);
    }
  });
  return { used: toMinutes(used), explorer: toMinutes(explorer), outage: toMinutes(outage), other: toMinutes(Math.max(0, wall - used - outage)) };
}

/** What counts against the total so far, in minutes: see `exploreTime`. */
export const exploreMinutesUsed = (steps: Step[], now?: string, outages: readonly Outage[] = []): number => exploreTime(steps, now, outages).used;

/**
 * Minutes of one sweep in this run: the last `collect` of the whole sample with the `contrast`,
 * `states` and `documents` after it, before the next such `collect`, by their own time. A sweep that
 * is still running or stopped halfway does not count; then the one before it. Without one, `SWEEP_MINUTES`.
 */
export function sweepMinutes(steps: Step[]): number {
  const whole = steps.flatMap((step, index) => (step.command === "collect" && !step.only && typeof step.seconds === "number" ? [index] : []));
  for (let n = whole.length - 1; n >= 0; n--) {
    const sweep = steps.slice(whole[n], whole[n + 1] ?? steps.length);
    const seconds = SWEEP_COMMANDS.map((command) => sweep.find((each) => each.command === command && typeof each.seconds === "number")?.seconds as number | undefined);
    if (seconds.every((each) => each !== undefined)) return Math.round(seconds.reduce((sum, each) => sum + each, 0) / 6) / 10;
  }
  return SWEEP_MINUTES;
}

/**
 * The session of the next round: the usual budget, or less when what is left of the total after a
 * sweep is smaller, so that the round with its sweep ends close to the total. Null when not even the
 * sweep fits: then there is no round, so that none stops halfway. A round that does start gets at
 * least a short session, and may go past the total by that much. Without a total (a run from before
 * it), always the usual budget.
 */
export function exploreRoundBudget(total: number | null, used: number, sweep: number): Budget | null {
  if (total === null) return { commands: EXPLORE_MAX_COMMANDS, minutes: EXPLORE_MAX_MINUTES };
  const left = total - used;
  if (left < sweep) return null;
  const minutes = Math.min(EXPLORE_MAX_MINUTES, Math.max(EXPLORE_MIN_ROUND_MINUTES, Math.floor((left - sweep) / WITH_EXTENSIONS)));
  return { commands: Math.round((EXPLORE_MAX_COMMANDS * minutes) / EXPLORE_MAX_MINUTES), minutes };
}

/** How much of the total the rounds used, and how much of that went to the explorer itself, with what did not count. */
export function exploreTimeNl(total: number, spent: ExploreTime): string {
  const whole = (minutes: number): number => Math.round(minutes);
  const skipped = [
    ...(whole(spent.outage) > 0 ? [`${whole(spent.outage)} minuten storing van de site`] : []),
    ...(whole(spent.other) > 0 ? [`${whole(spent.other)} minuten waarin loep niet verkende of mat, zoals een stap die opnieuw moest, een inlog of wachten`] : []),
  ];
  const part = whole(spent.used) === 0 ? "" : whole(spent.explorer) >= whole(spent.used) ? ", allemaal voor de verkenner zelf" : `, waarvan ${whole(spent.explorer)} voor de verkenner zelf en de rest voor de veegrondes en de poort`;
  return `${whole(spent.used)} van ${total} minuten${part}${skipped.length > 0 ? `; niet meegeteld zijn ${skipped.join(" en ")}` : ""}`;
}

/** What the gate and `explore` say when the time for the exploration is used up. */
export function exploreTimeSpentNl(total: number, spent: ExploreTime, sweep: number): string {
  return `de tijd voor de verkenning is op: ${exploreTimeNl(total, spent)}. Een nieuwe ronde met een veegronde van ongeveer ${Math.round(sweep)} minuten past er niet meer in`;
}

/** Read `--explore-minutes`: a whole number of minutes, enough for at least one short round. */
export function parseExploreMinutes(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const minutes = Number(value);
  const least = Math.ceil(EXPLORE_MIN_ROUND_MINUTES * WITH_EXTENSIONS);
  if (!Number.isInteger(minutes) || minutes < least) throw new Error(`--explore-minutes verwacht een heel aantal minuten van minstens ${least}, niet "${value}"`);
  return minutes;
}
