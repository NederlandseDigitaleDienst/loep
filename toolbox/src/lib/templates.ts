import { readFileSync } from "node:fs";
import { join } from "node:path";
import { TEMPLATES_DIR } from "./procedures.ts";
import { LOOK_COMMANDS, MEASURE_COMMANDS } from "./verdict.ts";

/**
 * Parts of a task that hold for more than one role, written once. A part may hold a later one:
 * the tools hold the rules for the work folder, so those come last.
 */
const INCLUDES: [key: string, file: string][] = [
  ["tools", "gereedschap.md"],
  ["findingRules", "bevinding.md"],
  ["workRules", "werkmap.md"],
];

/**
 * Values a task takes from the code, so the task says what the code does. Agents read `verdict.ts` 3.576 times
 * in thirteen runs, most of all to find which commands count as evidence (`SHOWING`, `LOOK_COMMANDS`).
 */
const FROM_CODE: [key: string, value: () => string][] = [["showingCommands", () => [...LOOK_COMMANDS, ...MEASURE_COMMANDS].map((command) => `\`${command}\``).join(", ")]];

/**
 * The template of a task with its shared parts inserted, before any placeholder is filled, so
 * the hash of a template covers them.
 */
export function readTemplate(name: string): string {
  const included = INCLUDES.reduce(
    (text, [key, file]) => text.replaceAll(`{{${key}}}`, () => readFileSync(join(TEMPLATES_DIR, file), "utf8").trim()),
    readFileSync(join(TEMPLATES_DIR, `${name}.md`), "utf8"),
  );
  return fitLines(FROM_CODE.reduce((text, [key, value]) => text.replaceAll(`{{${key}}}`, value), included));
}

/** A task or a sheet with its placeholders filled in, every line short enough to reach the agent whole (`fitLines`): a procedure brings long lines of its own. */
export function fill(template: string, values: Record<string, string>): string {
  return fitLines(
    template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => {
      if (!(key in values)) throw new Error(`template placeholder {{${key}}} has no value`);
      return values[key]!;
    }),
  );
}

/**
 * OpenCode and Claude Code cut a line of a file they read at 2.000 characters ("line truncated to 2000
 * chars"): the rest of the line never reaches the agent. In the tasks of 0.46.0 that hid the end of a rule
 * for findings in every task, and the end of a step of eight procedures.
 */
export const MAX_LINE = 1_900;

/** Where a long line may break: after the end of a sentence or a clause, outside code between backticks. */
function breakAt(line: string, max: number): number {
  let best = -1;
  let fallback = -1;
  let ticks = 0;
  for (let at = 0; at < Math.min(line.length, max); at++) {
    if (line[at] === "`") ticks++;
    if (ticks % 2 === 1 || line[at + 1] !== " ") continue;
    if (/[.;:]/.test(line[at]!)) best = at + 1;
    else if (/[,)]/.test(line[at]!)) fallback = at + 1;
  }
  return best > max / 2 ? best : fallback > max / 2 ? fallback : line.lastIndexOf(" ", max);
}

/**
 * The text of a task with every line under `max` characters, so an agent reads all of it. A long line
 * goes on in a line indented like its list item: in Markdown the same paragraph. A row of a table cannot
 * break and stays as it is; a test holds the tables of the tasks under the limit.
 */
export function fitLines(text: string, max = MAX_LINE): string {
  let fenced = false;
  return text
    .split("\n")
    .flatMap((line) => {
      if (line.startsWith("```")) fenced = !fenced;
      if (fenced || line.length <= max || line.trimStart().startsWith("|")) return [line];
      const indent = " ".repeat(/^(\s*(?:(?:[-*+]|\d+\.)\s+)?)/.exec(line)![1]!.length);
      const lines: string[] = [];
      let rest = line;
      while (rest.length > max) {
        const at = breakAt(rest, max);
        if (at <= indent.length) break;
        lines.push(rest.slice(0, at).trimEnd());
        rest = `${indent}${rest.slice(at).trimStart()}`;
      }
      return [...lines, rest];
    })
    .join("\n");
}
