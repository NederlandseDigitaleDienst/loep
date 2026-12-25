/*
 * An instrument that found nothing is not a site that has nothing (#967). Tesseract that reads no
 * text, a `find` without a hit and a measurement no method had an answer to say what the
 * instrument did not see. A finding "there is no X" that rests on such an outcome alone turns the
 * limit of an instrument into a fact about the site, so `check-verdict` refuses it.
 *
 * Read here, from the record of an observation, whether its outcome is empty, and what the
 * instrument did see: that is what the judge has to write down instead of "there is none".
 */

/** An empty outcome of an instrument. */
export interface EmptyOutcome {
  /** What the instrument did and did not see, in words for the agent that reads `check-verdict`. */
  sawNl: string;
  /** The criteria the outcome says nothing about; absent when it says nothing about any. */
  onlyFor?: string[];
}

/** The part of an observation record this is read from; `command` by its current name. */
interface RecordLike {
  command: string;
  error: string | null;
  result: unknown;
}

/** Criteria a sighted judge settles by looking for captions: what a file has in its picture, no track says. */
const CAPTION_CRITERIA = ["1.2.2", "1.2.4"];

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const list = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.filter(isRecord) : []);

/** The answers of the methods of a measurement, each with its method. */
const answersOf = (result: Record<string, unknown>): Record<string, unknown>[] => list(result.methods).map((entry) => entry.result).filter(isRecord);

function ocrOutcome(result: Record<string, unknown>): EmptyOutcome | null {
  const read = answersOf(result).find((answer) => typeof answer.hasText === "boolean");
  if (!read) return { sawNl: "tesseract gaf geen uitslag voor dit beeld" };
  if (read.hasText) return null;
  const words = typeof read.words === "number" ? read.words : 0;
  const text = typeof read.text === "string" ? read.text.trim().slice(0, 60) : "";
  const confidence = typeof read.confidence === "number" ? `, zekerheid ${Math.round(read.confidence)} van 100` : "";
  return { sawNl: words === 0 ? "tesseract herkende geen woord op dit beeld" : `tesseract herkende op dit beeld ${words === 1 ? "1 woord" : `${words} woorden`}${text ? ` ("${text}")` : ""}${confidence}` };
}

function mediaOutcome(result: Record<string, unknown>): EmptyOutcome | null {
  if (list(result.tracks).some((track) => track.cues !== null && track.cues !== undefined)) return null;
  const stills = list(result.stills);
  if (stills.some((still) => typeof still.text === "string" && still.text.trim() !== "")) return null;
  return {
    sawNl: stills.length === 0 ? "media las geen ondertitelspoor en keek niet naar het beeld van de video" : `media las geen ondertitelspoor, en tesseract herkende geen tekst op ${stills.length === 1 ? "1 stilstaand beeld" : `${stills.length} stilstaande beelden`}`,
    onlyFor: CAPTION_CRITERIA,
  };
}

function motionOutcome(result: Record<string, unknown>): EmptyOutcome | null {
  const answers = answersOf(result).filter((answer) => typeof answer.moves === "boolean");
  if (answers.some((answer) => answer.moves)) return null;
  return { sawNl: answers.length === 0 ? "geen methode kon beweging meten" : `motion zag geen beweging${typeof result.seconds === "number" ? ` in ${result.seconds} s` : ""}` };
}

/** What an observation shows when its instrument found nothing, or null when it did find something. A command that failed is no outcome at all. */
export function emptyOutcome(record: RecordLike): EmptyOutcome | null {
  if (record.error !== null || !isRecord(record.result)) return null;
  const { command, result } = record;
  if (command === "find") return result.total === 0 ? { sawNl: `find vond niets${Array.isArray(result.notSearched) && result.notSearched.length > 0 ? ", en zocht niet in elk venster" : ""}` } : null;
  if (command === "ocr") return Array.isArray(result.methods) ? ocrOutcome(result) : null;
  if (command === "media") return Array.isArray(result.methods) ? mediaOutcome(result) : null;
  if (command === "motion") return Array.isArray(result.methods) ? motionOutcome(result) : null;
  if (result.agreement === "none") return { sawNl: `geen methode van ${command} gaf een uitslag` };
  return null;
}

/**
 * How many stops a walk with Tab made that ended before the page did, or null for a complete walk.
 * "Not among the first five stops" is not "not on the page".
 */
export function walkCutShort(record: RecordLike): { stops: number } | null {
  if (record.command !== "taborder" || record.error !== null || !isRecord(record.result)) return null;
  const walk = [record.result, ...answersOf(record.result)].find((answer) => typeof answer.outcome === "string" && answer.outcome !== "predicted" && Array.isArray(answer.stops));
  return walk && walk.outcome !== "completed" ? { stops: (walk.stops as unknown[]).length } : null;
}
