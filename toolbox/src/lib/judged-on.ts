import { appendFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/*
 * The agent and the model that the walks and verdicts of a run were made with, as `audit waves` started
 * them. What an agent says about its own model cannot be checked; this is what loep passed along, and it
 * lies under the seal. The report compares it with the measurement of this version (#794). Only the names
 * are compared: what answers behind a name is up to the provider, and loep cannot see it.
 *
 * It is a file of its own and not a step in the manifest: sessions rewrite the manifest while the waves
 * run, and one of two writes at the same moment would be lost. Here a line is only ever added.
 */

export const AGENTS_LOG = "agents.jsonl";

export interface JudgedOn {
  agent: string;
  model: string;
}

/** A line for work that was already there when loep began to keep this: nobody knows what made it. */
const UNKNOWN = { agent: null, model: null };

const sameCombination = (one: JudgedOn, other: JudgedOn): boolean => one.agent === other.agent && one.model === other.model;

/** Every line of the file, or null when one of them is not what loep writes. */
function readLines(run: string): (JudgedOn | typeof UNKNOWN)[] | null {
  const path = join(run, AGENTS_LOG);
  if (!existsSync(path)) return [];
  const lines: (JudgedOn | typeof UNKNOWN)[] = [];
  for (const text of readFileSync(path, "utf8").split("\n").filter((line) => line.trim() !== "")) {
    try {
      const { agent, model } = JSON.parse(text) as { agent?: unknown; model?: unknown };
      if (agent === null && model === null) lines.push(UNKNOWN);
      else if (typeof agent === "string" && agent !== "" && typeof model === "string" && model !== "") lines.push({ agent, model });
      else return null;
    } catch {
      return null;
    }
  }
  return lines;
}

/** Whether walks or verdicts are there already. */
const hasWork = (run: string): boolean =>
  ["rondgang", "verdicts"].some((name) => existsSync(join(run, name)) && readdirSync(join(run, name), { recursive: true }).some((file) => String(file).endsWith(".json")));

/**
 * Write down what the next walk or verdict is made with, before its agent starts. Each combination is
 * there once: a regie that only starts the same waves again must not look like one that got further.
 */
export function recordJudgedOn(run: string, { agent, model }: JudgedOn): void {
  if (!existsSync(run)) return;
  const lines = readLines(run) ?? [UNKNOWN];
  if (lines.some((line) => line.agent !== null && sameCombination(line as JudgedOn, { agent, model }))) return;
  const add = [...(lines.length === 0 && hasWork(run) ? [UNKNOWN] : []), { agent, model }];
  appendFileSync(join(run, AGENTS_LOG), add.map((line) => `${JSON.stringify(line)}\n`).join(""));
}

/** What the walks and verdicts were made with, or null when that is not known for all of them. */
export function readJudgedOn(run: string): JudgedOn[] | null {
  const lines = readLines(run);
  if (lines === null || lines.length === 0 || lines.some((line) => line.agent === null)) return null;
  // Two waves that start at the same moment can both add a line.
  return (lines as JudgedOn[]).filter((line, index, all) => all.findIndex((other) => sameCombination(line, other)) === index);
}

const oneNl = ({ agent, model }: JudgedOn): string => `${agent} en het model ${model}`;

/** Whether the measurement says something about this evaluation, in one or two sentences for the report. */
export function comparedWithMeasurementNl(measured: JudgedOn, judgedOn: JudgedOn[] | null | undefined): string {
  if (!judgedOn || judgedOn.length === 0) {
    return "Van dit onderzoek is niet volledig vastgelegd met welke agent en welk model de rondgangen en oordelen zijn gemaakt. Daarom is niet te zeggen of de meting ervoor geldt.";
  }
  const others = judgedOn.filter((one) => !sameCombination(one, measured));
  if (others.length === 0) return "De rondgangen en oordelen van dit onderzoek zijn met dezelfde agent en dezelfde modelnaam gemaakt. Of de aanbieder intussen een ander model achter die naam heeft gezet, kan loep niet nagaan.";
  const part = others.length < judgedOn.length ? "Een deel van de rondgangen en oordelen van dit onderzoek is" : "De rondgangen en oordelen van dit onderzoek zijn";
  return `${part} met een andere combinatie gemaakt: ${others.map(oneNl).join("; ")}. De meting zegt daarom niet hoe nauwkeurig dit onderzoek is.`;
}

/** The agent and the model of a measurement, as a phrase in a sentence. */
export const measuredWithNl = oneNl;
