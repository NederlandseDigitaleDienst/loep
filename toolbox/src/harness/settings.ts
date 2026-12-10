import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse, stringify, YAMLParseError } from "yaml";
import { writeAtomic } from "./atomic.ts";
import { choiceProblemNl, toChoice, type Choice, type RawChoice } from "./backend.ts";
import { homeDir } from "./paths.ts";

/*
 * What a person set up once with `loep setup`: the agent, the model, and how the agent starts. It is the
 * default for new sites only. `loep add` copies it into the backlog, and a run reads nothing but the
 * backlog, so a change here never changes a site or a run that is already there (#787).
 */

export const settingsPath = (): string => join(homeDir(), "instellingen.yaml");

const HEADER_NL = `# De standaard voor nieuwe sites, gemaakt met \`loep setup\`. \`loep add\` zet deze regels bij elke
# nieuwe site in backlog.yaml. Sites die daar al staan, veranderen niet mee. Zet hier nooit een
# sleutel neer: pass-env heeft alleen de namen van variabelen.
`;

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

/** The keys of a choice, as the settings and every site in the backlog write them. */
export function readRawChoice(entry: Record<string, unknown>): RawChoice {
  const names = entry["pass-env"];
  const images = entry["images"];
  const requests = entry["requests-at-once"];
  const proxy = entry["requests-proxy"];
  return {
    agent: text(entry["agent"]),
    model: text(entry["model"]),
    command: entry["command"] === undefined || entry["command"] === null ? null : text(entry["command"]),
    // Something that is no list of names becomes an empty name, which the check of a choice refuses.
    passEnv: names === undefined || names === null ? [] : Array.isArray(names) ? names.map(text) : [""],
    ...(images === undefined || images === false ? {} : { images: images === true ? true : null }),
    ...(requests === undefined || requests === null ? {} : { requestsAtOnce: typeof requests === "number" && Number.isInteger(requests) ? requests : null }),
    ...(proxy === undefined || proxy === null ? {} : { requestsProxy: text(proxy) }),
  };
}

/** The same keys for a file. What is not used is left out, so most people see two lines. */
export function choiceKeys(choice: RawChoice): Record<string, unknown> {
  return {
    agent: choice.agent,
    model: choice.model,
    ...(choice.command === null ? {} : { command: choice.command }),
    ...(choice.passEnv.length === 0 ? {} : { "pass-env": choice.passEnv }),
    ...(choice.images === true ? { images: true } : {}),
    ...(typeof choice.requestsAtOnce === "number" ? { "requests-at-once": choice.requestsAtOnce } : {}),
    ...(choice.requestsProxy !== undefined ? { "requests-proxy": choice.requestsProxy } : {}),
  };
}

/** Where a yaml file goes wrong. The message of the parser repeats the line, and that could hold a pasted key. */
export function yamlPlaceNl(error: unknown): string {
  const place = error instanceof YAMLParseError ? error.linePos?.[0] : undefined;
  return place === undefined ? "" : ` (regel ${place.line}, kolom ${place.col})`;
}

/** What was set up, or null when nothing was. A file that is there and wrong is an error, not a reason to fill something in. */
export function readSettings(path: string = settingsPath()): Choice | null {
  if (!existsSync(path)) return null;
  let parsed: unknown;
  try {
    parsed = parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`${path} is geen geldige yaml${yamlPlaceNl(error)}; herstel het bestand of verwijder het en draai loep setup`);
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(`in ${path} staan geen instellingen; draai loep setup`);
  const raw = readRawChoice(parsed as Record<string, unknown>);
  const problem = choiceProblemNl(raw);
  if (problem !== null) throw new Error(`${path}: ${problem}. Herstel het bestand of draai loep setup`);
  return toChoice(raw);
}

export function writeSettings(choice: Choice, path: string = settingsPath()): void {
  writeAtomic(path, `${HEADER_NL}${stringify(choiceKeys(choice))}`);
}
