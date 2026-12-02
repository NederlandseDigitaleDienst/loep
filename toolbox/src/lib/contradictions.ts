/*
 * Measurements by code that contradict a finding (#867). A verifier that passes a criterion and
 * then "finds" a defect in its own attack, or a judge that fails on a reading of its own, can
 * contradict what code measured with a fixed threshold. Such a finding stands only when an
 * observation of one's own refutes the measurement, named in `resolved`.
 *
 * Each source below says, for one kind of measurement, which criterion it speaks against and on
 * which elements. More cases are added here: an entry in `OBSERVATION_SOURCES` for a session
 * command, or in `DOSSIER_SOURCES` for a list of the dossier.
 */

/** The limit of 3 to 1 between two colours, as `distinct` and `colourOnly` measure it (see instruments/distinct.ts). */
export const DISTINCT_LIMIT = 3;

/** What a measurement contradicts: a finding on `criterion` about one of `targets`. */
export interface Contradiction {
  criterion: string;
  /** What was measured, in words for the agent that reads `check-verdict`. */
  textNl: string;
  /** Selectors and texts of the elements measured: a finding at one of them is contradicted. */
  targets: string[];
}

/** A contradiction from the dossier, with the part it is in: what `resolved` names to refute it. */
export interface DossierContradiction extends Contradiction {
  part: string;
}

/** The part of an observation record a contradiction is read from. */
export interface MeasuredRecordLike {
  command: string;
  error: string | null;
  result: unknown;
  target?: unknown;
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const texts = (...values: unknown[]): string[] => values.filter((value): value is string => typeof value === "string" && value.trim().length >= 3).map((value) => value.trim());

/** The answers of a measurement: of each method when it has them, else the answer itself. */
function answersOf(result: unknown): Record<string, unknown>[] {
  if (!isRecord(result)) return [];
  const methods = Array.isArray(result.methods) ? result.methods.map((method) => (isRecord(method) ? method.result : null)).filter(isRecord) : [];
  return methods.length > 0 ? methods : [result];
}

const CHANGE = /^(.+?): (.*) -> (.*)$/;

/** The state changes of a phase of `press` ("#field: value=\"1\" -> value=\"2\""), by place. */
function changesByPlace(lines: unknown): Map<string, { from: string; to: string }> {
  const changes = new Map<string, { from: string; to: string }>();
  for (const line of Array.isArray(lines) ? lines : []) {
    const match = typeof line === "string" ? CHANGE.exec(line) : null;
    if (match) changes.set(match[1]!, { from: match[2]!, to: match[3]! });
  }
  return changes;
}

/**
 * Whether letting go off the element undid what pressing it did: every state that changed on the
 * press is back at its value from before, and the text that came and went came and went back. A
 * press that changed nothing, or a page that navigated, is not undone.
 */
export function undoneOnRelease(down: unknown, after: unknown): boolean {
  if (!isRecord(down) || !isRecord(after) || down.navigated === true || after.navigated === true) return false;
  const pressed = changesByPlace(down.stateChanges);
  if (pressed.size === 0) return false;
  const released = changesByPlace(after.stateChanges);
  const statesBack = [...pressed].every(([place, change]) => released.get(place)?.to === change.from);
  const list = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);
  const textsBack = list(down.appeared).every((text) => list(after.disappeared).includes(text)) && list(down.disappeared).every((text) => list(after.appeared).includes(text));
  return statesBack && textsBack;
}

/** Elements the browser builds itself: their value is the browser's, not the site's code. */
const NATIVE_TAGS = new Set(["input", "select", "textarea"]);

const OBSERVATION_SOURCES: Record<string, (record: MeasuredRecordLike) => Contradiction[]> = {
  // 1.4.1: two elements whose colours are 3 to 1 apart as everybody sees them also differ in lightness, which the
  // Understanding of 1.4.1 counts as an additional visual distinction: they are not told apart by colour alone.
  distinct: (record) =>
    answersOf(record.result).flatMap((answer) => {
      const normal = (Array.isArray(answer.visions) ? answer.visions : []).find((entry) => isRecord(entry) && entry.vision === "normal") as Record<string, unknown> | undefined;
      const first = isRecord(answer.first) ? answer.first : {};
      const second = isRecord(answer.second) ? answer.second : {};
      if (!normal || typeof normal.ratio !== "number" || normal.ratio < DISTINCT_LIMIT) return [];
      return [
        {
          criterion: "1.4.1",
          textNl: `distinct mat tussen "${String(first.text ?? "").slice(0, 40)}" en "${String(second.text ?? "").slice(0, 40)}" ${normal.ratio}:1 zoals iedereen ze ziet: een verschil in lichtheid van 3:1 of meer, en dat telt onder 1.4.1 als kenmerk naast kleur`,
          targets: texts(first.where, second.where, first.text, second.text),
        },
      ];
    }),
  // 2.5.2: a built-in element whose value came back when the pointer was let go off it can be aborted.
  press: (record) => {
    const target = isRecord(record.target) ? record.target : {};
    return answersOf(record.result).flatMap((answer) => {
      if (answer.mode !== "abort" || !NATIVE_TAGS.has(String(target.tag ?? "")) || !(answer.undoneOnAbort === true || undoneOnRelease(answer.down, answer.afterAbort))) return [];
      const path = Array.isArray(target.path) ? target.path.at(-1) : null;
      return [{ criterion: "2.5.2", textNl: `press --abort op het ingebouwde element ${path ?? String(target.tag)} zag dat naast het element loslaten de waarde terugzette: afbreken kan`, targets: texts(path, target.text) }];
    });
  },
};

/** The contradictions one observation carries. A command that failed measured nothing. */
export function observationContradictions(record: MeasuredRecordLike): Contradiction[] {
  if (record.error !== null) return [];
  return OBSERVATION_SOURCES[record.command]?.(record) ?? [];
}

const rowsAt = (value: unknown, path: string[]): Record<string, unknown>[] => {
  let values: unknown[] = [value];
  for (const key of path) values = values.flatMap((item) => (Array.isArray(item) ? item : [item])).flatMap((item) => (isRecord(item) && key in item ? [item[key]] : []));
  return values.flatMap((item) => (Array.isArray(item) ? item : [item])).filter(isRecord);
};

const DOSSIER_SOURCES: Record<string, (evidence: Record<string, unknown>) => DossierContradiction[]> = {
  "1.4.1": (evidence) =>
    rowsAt(evidence, ["colourOnly", "apartInLightness", "rows"])
      .filter((row) => typeof row.selector === "string")
      .map((row) => ({
        part: "colourOnly",
        criterion: "1.4.1",
        textNl: `colourOnly mat in de groep ${row.selector as string} tussen elke twee kleuren minstens 3:1 (laagste ${String(row.ratio)}:1), zoals iedereen ze ziet: een verschil in lichtheid, en dat telt onder 1.4.1 als kenmerk naast kleur`,
        targets: texts(row.selector),
      })),
  "2.5.2": (evidence) =>
    ["actedOnDown", "actedAfterReleaseElsewhere"]
      .flatMap((list) => rowsAt(evidence, ["pointer", "downEventProbe", list]))
      .filter((row) => row.undoneByReleasingElsewhere === true && typeof row.kind === "string" && NATIVE_TAGS.has(row.kind.split("[")[0]!))
      .map((row) => {
        const details = isRecord(row.details) && isRecord(row.details.onDown) ? row.details.onDown : {};
        const places = [...changesByPlace(details.states).keys()];
        return {
          part: "pointer",
          criterion: "2.5.2",
          textNl: `de veegronde zag op het ingebouwde element ${places[0] ?? String(row.kind)} dat naast het element loslaten terugdraaide wat het indrukken deed (undoneByReleasingElsewhere)`,
          targets: texts(...places),
        };
      }),
};

/** The contradictions the dossier of a criterion holds. */
export function dossierContradictions(evidence: Record<string, unknown>, criterion: string): DossierContradiction[] {
  return DOSSIER_SOURCES[criterion]?.(evidence) ?? [];
}

const comparable = (text: string): string => text.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();

/**
 * Whether a contradiction is about a place of a finding: a selector it measured stands in `where`,
 * or a text it measured is the text or the heading of the place.
 */
export function aboutPlace(contradiction: Contradiction, locations: { where?: unknown; text?: unknown }[]): boolean {
  return locations.some((location) => {
    const where = typeof location?.where === "string" ? location.where : "";
    const text = typeof location?.text === "string" ? comparable(location.text) : "";
    return contradiction.targets.some((target) => (/[#.[>]/.test(target) && where.includes(target)) || (text !== "" && comparable(target) === text));
  });
}
