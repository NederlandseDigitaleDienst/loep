import { appendFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

/*
 * The agent and the model that the walks and verdicts of a run were made with, as `audit waves` started
 * them. What an agent says about its own model cannot be checked; this is what loep passed along, and it
 * lies under the seal. The report compares it with the measurement of this version (#794). Only the names
 * are compared, and whether the model read a picture first: what answers behind a name is up to the provider,
 * and loep cannot see it.
 *
 * It is a file of its own and not a step in the manifest: sessions rewrite the manifest while the waves
 * run, and one of two writes at the same moment would be lost. Here a line is only ever added.
 */

export const AGENTS_LOG = "agents.jsonl";

/** What `tasks` writes in `rondgang/` on every call, also before the first agent: which page types have no walk. */
export const NOT_WALKED_NAME = "niet-doorlopen.json";
/** How the file ends that says a walk or verdict will not come. */
export const SKIPPED_END = ".overgeslagen.json";

export interface JudgedOn {
  agent: string;
  model: string;
  /** This model read a number in a picture before the agents started. Absent when nobody checked that (#799). */
  images?: true;
}

/** A line for work that was already there when loep began to keep this: nobody knows what made it. */
const UNKNOWN = { agent: null, model: null };

const sameCombination = (one: JudgedOn, other: JudgedOn): boolean => one.agent === other.agent && one.model === other.model;
const sameLine = (one: JudgedOn, other: JudgedOn): boolean => sameCombination(one, other) && one.images === other.images;

/** Every line of the file, or null when one of them is not what loep writes. */
function readLines(run: string): (JudgedOn | typeof UNKNOWN)[] | null {
  const path = join(run, AGENTS_LOG);
  if (!existsSync(path)) return [];
  const lines: (JudgedOn | typeof UNKNOWN)[] = [];
  for (const text of readFileSync(path, "utf8").split("\n").filter((line) => line.trim() !== "")) {
    try {
      const { agent, model, images } = JSON.parse(text) as { agent?: unknown; model?: unknown; images?: unknown };
      if (agent === null && model === null) lines.push(UNKNOWN);
      else if (typeof agent === "string" && agent !== "" && typeof model === "string" && model !== "" && (images === undefined || images === true)) lines.push({ agent, model, ...(images === true ? { images } : {}) });
      else return null;
    } catch {
      return null;
    }
  }
  return lines;
}

/** Whether an agent made a walk or verdict already. What loep itself writes next to them is no such work. */
const hasWork = (run: string): boolean =>
  ["rondgang", "verdicts"].some(
    (name) =>
      existsSync(join(run, name)) &&
      readdirSync(join(run, name), { recursive: true })
        .map(String)
        .some((file) => file.endsWith(".json") && !file.endsWith(SKIPPED_END) && basename(file) !== NOT_WALKED_NAME),
  );

/**
 * Write down what the next walk or verdict is made with, before its agent starts. Each combination is
 * there once: a regie that only starts the same waves again must not look like one that got further.
 */
export function recordJudgedOn(run: string, { agent, model, images }: JudgedOn): void {
  const now: JudgedOn = { agent, model, ...(images === true ? { images } : {}) };
  if (!existsSync(run)) return;
  const lines = readLines(run);
  // A damaged file makes the whole unknown for good. More lines would add nothing, and would look like progress.
  if (lines === null || lines.some((line) => line.agent !== null && sameLine(line as JudgedOn, now))) return;
  const add = [...(lines.length === 0 && hasWork(run) ? [UNKNOWN] : []), now];
  appendFileSync(join(run, AGENTS_LOG), add.map((line) => `${JSON.stringify(line)}\n`).join(""));
}

/** What the walks and verdicts were made with, or null when that is not known for all of them. */
export function readJudgedOn(run: string): JudgedOn[] | null {
  const lines = readLines(run);
  if (lines === null || lines.length === 0 || lines.some((line) => line.agent === null)) return null;
  // Two waves that start at the same moment can both add a line.
  return (lines as JudgedOn[]).filter((line, index, all) => all.findIndex((other) => sameLine(line, other)) === index);
}

const oneNl = ({ agent, model }: JudgedOn): string => `${agent} en het model ${model}`;

/**
 * Whether the measurement says something about this evaluation, in one or two sentences for the report.
 * They are about what loep started: a combination is also recorded when its agent made nothing that counts,
 * and an agent that somebody starts by hand is not.
 */
export function comparedWithMeasurementNl(measured: JudgedOn | null, judgedOn: JudgedOn[] | null): string {
  if (measured === null) return "Bij deze meting is niet vastgelegd met welke agent en welk model ze is gedaan. Daarom is niet te zeggen of de meting voor dit onderzoek geldt.";
  if (judgedOn === null || judgedOn.length === 0) {
    return "Van dit onderzoek is niet volledig vastgelegd welke agent en welk model loep voor de rondgangen en oordelen gebruikte. Daarom is niet te zeggen of de meting ervoor geldt.";
  }
  // The same combination can be there twice, with and without the check of the pictures.
  const names = judgedOn.filter((one, index) => judgedOn.findIndex((other) => sameCombination(one, other)) === index);
  const others = names.filter((one) => !sameCombination(one, measured));
  if (others.length === 0) {
    // A model that does not see the screenshots judges something else, under the same name.
    // Nothing about pictures on either side: made before this was kept, and its report may be signed.
    const kept = measured.images === true || judgedOn.some((one) => one.images === true);
    const unchecked = !kept ? [] : [...(measured.images === true ? [] : ["de meting"]), ...(judgedOn.every((one) => one.images === true) ? [] : ["dit onderzoek"])];
    if (unchecked.length > 0) {
      return `loep gebruikte voor de rondgangen en oordelen van dit onderzoek dezelfde agent en dezelfde modelnaam als bij de meting. Voor ${unchecked.join(" en ")} is niet volledig vastgelegd of het model afbeeldingen kon zien. Daarom is niet te zeggen of de meting voor dit onderzoek geldt.`;
    }
    const seenNl = kept ? " Bij allebei las het model vooraf een getal in een afbeelding." : "";
    return `loep gebruikte voor de rondgangen en oordelen van dit onderzoek dezelfde agent en dezelfde modelnaam als bij de meting.${seenNl} Of de aanbieder intussen een ander model achter die naam heeft gezet, kan loep niet nagaan.`;
  }
  const also = others.length < names.length ? "ook " : "";
  return `loep gebruikte voor de rondgangen en oordelen van dit onderzoek ${also}${others.length === 1 ? "een andere combinatie" : "andere combinaties"} dan bij de meting: ${others.map(oneNl).join("; ")}. De meting zegt daarom niet hoe nauwkeurig dit onderzoek is.`;
}

/** The agent and the model of a measurement, as a phrase in a sentence. */
export const measuredWithNl = oneNl;
