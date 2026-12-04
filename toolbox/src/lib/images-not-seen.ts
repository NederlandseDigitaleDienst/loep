import { readFileSync } from "node:fs";

/**
 * An agent that does not get to see a screenshot says so in one fixed field of its answer, and stops (#800). Reading the
 * text in the picture with a program, or working out its pixels, is no look: such an answer once passed every check and
 * counted. The checks refuse an answer with this field, so the task stays open, and `pending` and the gate say why the
 * run waits. loep cannot see this by itself: OpenCode records "Image read successfully" also when the model gets no image.
 */
export const IMAGES_NOT_SEEN_FIELD = "imagesNotSeenNl";

/** What the agent wrote in the field, or null when it did not use it. Any value other than an empty text counts. */
export function imagesNotSeen(answer: unknown): string | null {
  if (typeof answer !== "object" || answer === null || !(IMAGES_NOT_SEEN_FIELD in answer)) return null;
  const value = (answer as Record<string, unknown>)[IMAGES_NOT_SEEN_FIELD];
  if (value === undefined || value === null || value === false || (typeof value === "string" && value.trim() === "")) return null;
  return typeof value === "string" ? value.trim() : JSON.stringify(value);
}

/** The same, for an answer file; null when the file is not there or cannot be read. */
export function imagesNotSeenIn(path: string): string | null {
  try {
    return imagesNotSeen(JSON.parse(readFileSync(path, "utf8")));
  } catch {
    return null;
  }
}

/** What a check says to the agent that wrote the field: its work does not count, and it stops. */
export const IMAGES_NOT_SEEN_PROBLEM_NL = `je schreef in ${IMAGES_NOT_SEEN_FIELD} dat je een afbeelding niet kon zien. Dit antwoord telt daarom niet: de opdracht blijft open en de run wacht op een model dat afbeeldingen ziet. Laat het veld staan, verander verder niets en stop`;

/** The words `pending` starts its message with; the workflow pauses on them. */
export const IMAGES_NOT_SEEN_PREFIX_NL = "een agent kon de afbeeldingen niet zien: ";

/** The message of `pending` and the gate: which answers said it, and what a person does next. */
export function imagesNotSeenNl(found: { taskNl: string; path: string; text: string }[], again: string): string {
  const which = found.map((entry) => `${entry.taskNl} ("${entry.text.slice(0, 160)}")`).join(", ");
  const files = found.map((entry) => entry.path).join(" ");
  return `${IMAGES_NOT_SEEN_PREFIX_NL}${which}. Zet een model in dat afbeeldingen ziet, verwijder ${found.length === 1 ? "dat antwoord" : "die antwoorden"} (${files}) en ${again}`;
}
