/**
 * A change that is tried out: edits in what a site sends, made in the browser of loep only. Most sites under
 * test have no source loep can reach, so a repair is tried on the answer of the server, before the page gets it.
 * The page then starts with the changed text: its scripts, styles and saved states work on it as they would after
 * a real repair. The site itself is never asked for anything it was not asked for already, and nothing is sent to it.
 *
 * Every browser context of a run with `change.json` in its folder gets the change (see `newContext`). Such a run, and
 * the one it is compared with, has `trial.json` as well and is no evaluation: `trialRefusalNl` keeps it out of a verdict, a report and a seal.
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

export const CHANGE_FILE = "change.json";
/** One line per answer an edit was tried on: what the comparison needs to know whether the change was there at all. */
export const CHANGE_LOG = "change-log.jsonl";
/** In both folders of a trial, also the one without the change: those hold a part of a run, measured to compare with. */
export const TRIAL_FILE = "trial.json";
export const CHANGE_SCHEMA = "loep/change/1";

export interface Edit {
  /** The address of the answer to change, as the browser asks for it; with a `*` at the end, every address that begins so. */
  url: string;
  /** Text that stands exactly once in that answer. */
  find: string;
  replace: string;
}

export interface Change {
  schema: typeof CHANGE_SCHEMA;
  /** What the change does, for the owner of the site or its supplier. */
  titleNl: string;
  edits: Edit[];
}

export interface EditAttempt {
  url: string;
  /** The position of the edit in the change. */
  edit: number;
  /** How often its text stood in the answer; only 1 is applied. */
  matches: number;
}

/** What is wrong with a change; empty when it holds. */
export function changeProblems(input: unknown): string[] {
  if (input === null || typeof input !== "object") return ["een wijziging is een JSON-object met schema, titleNl en edits"];
  const change = input as Partial<Change>;
  const problems: string[] = [];
  if (change.schema !== CHANGE_SCHEMA) problems.push(`schema moet "${CHANGE_SCHEMA}" zijn`);
  if (typeof change.titleNl !== "string" || change.titleNl.trim() === "") problems.push("titleNl zegt niet wat de wijziging doet");
  else if (/[\r\n]/.test(change.titleNl)) problems.push("titleNl moet op één regel staan");
  if (!Array.isArray(change.edits) || change.edits.length === 0) return [...problems, "edits moet minstens één wijziging hebben"];
  change.edits.forEach((edit: Partial<Edit> | null, position) => {
    const at = `edits[${position}]`;
    if (edit === null || typeof edit !== "object") return void problems.push(`${at} is geen object`);
    if (typeof edit.url !== "string" || !/^https?:\/\/[^/]+\//i.test(edit.url)) problems.push(`${at}.url moet een volledig adres zijn, met http:// of https://`);
    else if (edit.url.slice(0, -1).includes("*")) problems.push(`${at}.url mag alleen aan het eind een * hebben`);
    if (typeof edit.find !== "string" || edit.find === "") problems.push(`${at}.find is leeg`);
    if (typeof edit.replace !== "string") problems.push(`${at}.replace moet tekst zijn; leeg mag`);
    else if (edit.replace === edit.find) problems.push(`${at} verandert niets`);
  });
  return problems;
}

export function parseChange(text: string, from: string): Change {
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch (error) {
    throw new Error(`${from} is geen geldige JSON: ${(error as Error).message}`);
  }
  const problems = changeProblems(input);
  if (problems.length > 0) throw new Error(`${from} is geen geldige wijziging: ${problems.join("; ")}`);
  return input as Change;
}

const withoutHash = (url: string): string => url.split("#")[0]!;
export const covers = (edit: Edit, url: string): boolean => (edit.url.endsWith("*") ? withoutHash(url).startsWith(edit.url.slice(0, -1)) : withoutHash(url) === withoutHash(edit.url));

/** Whether an edit is meant for the answer from this address. */
export const changeCovers = (change: Change, url: string): boolean => change.edits.some((edit) => covers(edit, url));

/** How often a text stands in another, also where two places overlap: `aba` stands twice in `ababa`, and the first is then not "the" place. */
export function timesIn(text: string, part: string): number {
  let count = 0;
  for (let at = text.indexOf(part); at >= 0; at = text.indexOf(part, at + 1)) count++;
  return count;
}

/** The text with every edit for this address made in turn. An edit whose text is not there exactly once is left out, and its attempt says so. */
export function applyChange(change: Change, url: string, text: string): { text: string; attempts: EditAttempt[] } {
  const attempts: EditAttempt[] = [];
  let result = text;
  change.edits.forEach((edit, position) => {
    if (!covers(edit, url)) return;
    const matches = timesIn(result, edit.find);
    attempts.push({ url: withoutHash(url), edit: position, matches });
    // Not String.replace with a string: that reads `$&` in the new text as a pattern.
    if (matches === 1) result = result.replace(edit.find, () => edit.replace);
  });
  return { text: result, attempts };
}

/** What a version without a change holds in place of one, so its folder looks like that of the version with it. */
export const NO_CHANGE = { schema: CHANGE_SCHEMA, titleNl: "versie", edits: [] };

/** The change of a run, or null: then it is no trial, or a version of one without a change. */
export function changeOfRun(runDir: string | null | undefined): Change | null {
  if (!runDir) return null;
  const path = join(runDir, CHANGE_FILE);
  if (!existsSync(path)) return null;
  const text = readFileSync(path, "utf8");
  return isDeepStrictEqual(JSON.parse(text), NO_CHANGE) ? null : parseChange(text, path);
}

export function recordAttempts(runDir: string, attempts: EditAttempt[]): void {
  if (attempts.length > 0) appendFileSync(join(runDir, CHANGE_LOG), attempts.map((attempt) => `${JSON.stringify(attempt)}\n`).join(""));
}

/**
 * Per edit that did not work out: it met no answer at all, or on an answer its text did not stand there exactly
 * once. On a pattern an answer without the text is no fault, as long as another answer had it.
 */
export function editsNotMade(runDir: string, change: Change): string[] {
  const path = join(runDir, CHANGE_LOG);
  const attempts = existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as EditAttempt) : [];
  return change.edits.flatMap((edit, position) => {
    const own = attempts.filter((attempt) => attempt.edit === position);
    if (own.length === 0) return [`edits[${position}]: ${edit.url} is tijdens de proef niet opgevraagd`];
    const wrong = own.find((attempt) => attempt.matches > 1 || (attempt.matches === 0 && !edit.url.endsWith("*")));
    if (wrong) return [`edits[${position}]: de tekst van find staat ${wrong.matches} keer in ${wrong.url}, en moet er precies één keer staan`];
    return own.some((attempt) => attempt.matches === 1) ? [] : [`edits[${position}]: de tekst van find staat op geen enkel adres dat met ${edit.url.slice(0, -1)} begint`];
  });
}

/** The edits by what became of them in a session: made at least once, met an answer without its text, or never asked for. */
export function editsSeen(runDir: string, change: Change): { made: number; missed: number; notAsked: number } {
  const path = join(runDir, CHANGE_LOG);
  const attempts = existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as EditAttempt) : [];
  const seen = { made: 0, missed: 0, notAsked: 0 };
  change.edits.forEach((edit, position) => {
    const own = attempts.filter((attempt) => attempt.edit === position);
    // On a pattern an answer without the text is no fault: it is another page than the one the edit is for.
    const met = edit.url.endsWith("*") ? own.filter((attempt) => attempt.matches > 0) : own;
    seen[met.length === 0 ? "notAsked" : met.some((attempt) => attempt.matches === 1) ? "made" : "missed"]++;
  });
  return seen;
}

/** What a trial may do besides measuring: nothing that leads to a verdict, a report, a statement or a seal. */
const TRIAL_COMMANDS = new Set(["collect", "contrast", "states", "documents", "sweep"]);

/** Why a command refuses a run with a change; null when it may go on. */
export function trialRefusalNl(runDir: string, command: string): string | null {
  if (TRIAL_COMMANDS.has(command) || ![CHANGE_FILE, TRIAL_FILE].some((name) => existsSync(join(runDir, name)))) return null;
  return `geweigerd: ${runDir} hoort bij een proef met een wijziging die niet op de site staat (loep dev try). Een proef is geen onderzoek; ${command} werkt alleen op een onderzoek van de site zoals ze is`;
}
