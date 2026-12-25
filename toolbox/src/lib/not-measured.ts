/**
 * The outcome of a measurement that did not work (#180). An empty list, `false`, `0` or `null` says that something was
 * looked for and is not there; this says that nobody looked. An instrument puts it where the value would have been, so
 * that it goes with the evidence into the dossier, and the gate finds it there and asks for the measurement again.
 */
export interface NotMeasured {
  notMeasured: true;
  /** What was not measured and why, in one sentence without a full stop: "welke tekst verscheen, is niet gemeten: Target closed". */
  reasonNl: string;
}

export const notMeasuredBecause = (reasonNl: string): NotMeasured => ({ notMeasured: true, reasonNl });

export const isNotMeasured = (value: unknown): value is NotMeasured => typeof value === "object" && value !== null && (value as { notMeasured?: unknown }).notMeasured === true && typeof (value as { reasonNl?: unknown }).reasonNl === "string";

/** The first line of what was thrown, without the name of the page function around it. */
const causeOf = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error))
    .split("\n")[0]!
    .replace(/^(?:\w+\.\w+: )+/, "")
    .slice(0, 160)
    .replace(/[.\s]+$/, "");

/** The value, or that it was not measured when reading it threw. `whatNl` is a subject that takes "is niet gemeten", such as "welke tekst verscheen". */
export async function orNotMeasured<T>(whatNl: string, reading: Promise<T>): Promise<T | NotMeasured> {
  try {
    return await reading;
  } catch (error) {
    return notMeasuredBecause(`${whatNl}, is niet gemeten: ${causeOf(error)}`);
  }
}

/** What the browser says when the document that was asked went away during the question: the page navigated, or the frame was taken out. */
const DOCUMENT_GONE = /Execution context was destroyed|Cannot find context with specified id|Inspected target navigated|because of a navigation|frame (?:was|got) detached/i;

/** As `orNotMeasured`, with null when the document that was read is gone: another page came, which is an answer and no failure. */
export async function orDocumentGone<T>(whatNl: string, reading: Promise<T>): Promise<T | null | NotMeasured> {
  try {
    return await reading;
  } catch (error) {
    return DOCUMENT_GONE.test(error instanceof Error ? error.message : String(error)) ? null : orNotMeasured(whatNl, Promise.reject(error));
  }
}

/** The value where it was measured, and `otherwise` where it was not: for a reader that has nothing to do with a value that is not there, and leaves saying so to whoever shows the mark itself. */
export const measuredOr = <T, O>(value: T | NotMeasured, otherwise: O): T | O => (isNotMeasured(value) ? otherwise : value);

/** Every such outcome in a piece of evidence, with where it is: the names of the fields, without the positions in lists. */
export function findNotMeasured(value: unknown, at: string[] = []): { field: string; reasonNl: string }[] {
  if (typeof value !== "object" || value === null) return [];
  if (isNotMeasured(value)) return [{ field: at.join("."), reasonNl: value.reasonNl }];
  if (Array.isArray(value)) return value.flatMap((entry) => findNotMeasured(entry, at));
  return Object.entries(value).flatMap(([key, entry]) => findNotMeasured(entry, [...at, key]));
}
