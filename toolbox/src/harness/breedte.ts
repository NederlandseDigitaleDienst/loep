import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { stateDir } from "./paths.ts";

/*
 * How wide loep may work, per time of day (#757). A machine holds more beside each other at night than
 * during the day, when colleagues and other systems use the same capacity. The schedule says which window
 * holds how many sites; the machine says the most it holds at all. A run reads both once, when it starts,
 * so a run that began in a narrow window does not grow when the wide one begins.
 */

/** The days a window covers: a name for the usual groups, or the days themselves. */
export type WindowDays = "alle" | "werkdagen" | "weekend" | readonly DayNl[];

export const DAYS_NL = ["ma", "di", "wo", "do", "vr", "za", "zo"] as const;
export type DayNl = (typeof DAYS_NL)[number];

export interface WidthWindow {
  /** The time the window opens, "18:00"; a window that opens after it closes runs through midnight. */
  van: string;
  /** The time the window closes, "08:00". */
  tot: string;
  dagen: WindowDays;
  /** How many sites loep may run beside each other in this window. */
  sites: number;
}

export interface WidthSchedule {
  /** The width outside every window; absent means the machine ceiling. */
  standaard: number | null;
  vensters: WidthWindow[];
}

/** A time of the day in minutes, or null when the value is no time. JSON can put anything here. */
const minutes = (text: unknown): number | null => {
  if (typeof text !== "string") return null;
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(text.trim());
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
};

const dayOf = (date: Date): DayNl => DAYS_NL[(date.getDay() + 6) % 7]!;
const isWeekend = (day: DayNl): boolean => day === "za" || day === "zo";

/** Whether a window covers the day of the given moment, for a window that does not wrap. */
function coversDay(days: WindowDays, day: DayNl): boolean {
  if (days === "alle") return true;
  if (days === "werkdagen") return !isWeekend(day);
  if (days === "weekend") return isWeekend(day);
  return days.includes(day);
}

/** The day before, for a window that began the evening before. */
const previousDay = (day: DayNl): DayNl => DAYS_NL[(DAYS_NL.indexOf(day) + DAYS_NL.length - 1) % DAYS_NL.length]!;

/**
 * The window that covers a moment, or null when none does. The first window that covers the moment decides.
 * A window that opens at or after the time it closes runs through midnight: the day it belongs to is the
 * day it opened.
 */
export function windowAt(schedule: WidthSchedule, now: Date): WidthWindow | null {
  const minutesNow = now.getHours() * 60 + now.getMinutes() + now.getSeconds() / 60;
  const today = dayOf(now);
  for (const window of schedule.vensters) {
    const from = minutes(window.van);
    const to = minutes(window.tot);
    if (from === null || to === null) continue;
    if (from < to) {
      if (minutesNow >= from && minutesNow < to && coversDay(window.dagen, today)) return window;
      continue;
    }
    // Through midnight: late in the evening on a day the window covers, or early in the morning on the day after.
    if (minutesNow >= from && coversDay(window.dagen, today)) return window;
    if (minutesNow < to && coversDay(window.dagen, previousDay(today))) return window;
  }
  return null;
}

/** The width the schedule gives at a moment, or null when no window covers it. */
export const widthAt = (schedule: WidthSchedule, now: Date): number | null => windowAt(schedule, now)?.sites ?? null;

/** Why the schedule cannot be used, or null when it is fine. */
export function scheduleProblemNl(schedule: WidthSchedule): string | null {
  if (schedule.standaard !== null && (!Number.isInteger(schedule.standaard) || schedule.standaard < 1)) return `standaard moet een heel getal van 1 of meer zijn, niet ${String(schedule.standaard)}`;
  for (const [index, window] of schedule.vensters.entries()) {
    const where = `venster ${index + 1}`;
    if (window === null || typeof window !== "object") return `${where} is geen venster`;
    if (minutes(window.van) === null) return `${where}: van is "${String(window.van)}"; dat moet een tijd als 18:00 zijn`;
    if (minutes(window.tot) === null) return `${where}: tot is "${String(window.tot)}"; dat moet een tijd als 08:00 zijn`;
    if (!Number.isInteger(window.sites) || window.sites < 1) return `${where}: sites moet een heel getal van 1 of meer zijn`;
    const days = window.dagen;
    if (Array.isArray(days)) {
      const wrong = days.find((day) => !(DAYS_NL as readonly string[]).includes(day));
      if (wrong !== undefined) return `${where}: "${String(wrong)}" is geen dag; gebruik ma, di, wo, do, vr, za en zo`;
    } else if (days !== "alle" && days !== "werkdagen" && days !== "weekend") {
      return `${where}: dagen is "${String(days)}"; gebruik alle, werkdagen, weekend of een lijst dagen`;
    }
  }
  return null;
}

/** The schedule as it is read from a file, or the reason it cannot be used. */
export function parseSchedule(text: string): { schedule: WidthSchedule } | { problemNl: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return { problemNl: `het is geen geldige JSON (${(error as Error).message})` };
  }
  const value = parsed as Partial<WidthSchedule> | null;
  if (value === null || typeof value !== "object" || !Array.isArray(value.vensters)) return { problemNl: "het mist een lijst vensters" };
  const schedule: WidthSchedule = { standaard: typeof value.standaard === "number" ? value.standaard : null, vensters: value.vensters as WidthWindow[] };
  const problem = scheduleProblemNl(schedule);
  return problem === null ? { schedule } : { problemNl: problem };
}

/** Where the schedule lives: next to the backlog, so a machine keeps its own. */
export const schedulePath = (): string => join(stateDir(), "breedte.json");

/** The schedule of this machine, or null when there is none. A file that cannot be used is refused, not guessed around. */
export function readSchedule(path: string = schedulePath()): { schedule: WidthSchedule | null; problemNl: string | null } {
  if (!existsSync(path)) return { schedule: null, problemNl: null };
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    // A directory with the name of the schedule cannot be read as a file; that is a problem to report, not a crash.
    return { schedule: null, problemNl: `${path}: niet te lezen (${(error as Error).message})` };
  }
  const parsed = parseSchedule(text);
  if ("problemNl" in parsed) return { schedule: null, problemNl: `${path}: ${parsed.problemNl}` };
  return { schedule: parsed.schedule, problemNl: null };
}
