import { readFileSync } from "node:fs";

/**
 * Why a field the sweep writes does not arrive in a dossier. The list itself is
 * evidence-ignored.json next to this file, one entry per path that lib/evidence-use.ts names, or
 * one entry with the exact children it stands for. `scripts/evidence-list.ts --write` rebuilds it
 * from runs and keeps what was there; a new path gets a guess that a person checks.
 */
export const WHY = {
  // Deliberate: no issue.
  IDENTITY: "identity and bookkeeping of the file; the dossier names the page, state or document by its label",
  PROBE: "settings and notes of the probe itself; the method text of the extractor states them",
  ENGINE_META: "versions, summaries and rule texts of the rule engines; the engine extractor gives rule, criteria and elements",
  SOMETIMES: "arrives on a run where it says something (a failure, a candidate, a difference) and stays away where it does not: the extractor keeps only rows that say something",
  // Gaps, each with the issue that delivers them or decides they can stay away.
  GATE: "read by the gate only, for coverage or scope, and in no dossier",
  DERIVED: "read to work out a row, a count or a filter, but the value itself is in no dossier",
  DETAIL: "where an element sits and how it is marked up (box, path, ref, aria attributes, font size, language): the rows name an element without it",
  ROWS: "these rows of a list never reach a dossier, while other rows of the same list do",
  STATE_FACTS: "a field of the facts of a state that no extractor reads: rundata copies part of the facts, and of links and controls only labelInName reads some fields",
  STATE_CLICKABLES: "clickables that appear only after an action: rundata does not copy them from the facts of a state",
  STATE_COUNTS: "what a state contains (forms, video, password fields): applicability counts the pages only",
  STATE_RESIZE: "reflow at 320 by 256 and zoom 200% per state: written, read by nothing",
  OVERLAYS: "fixed and sticky layers: read by the gate at most, in no dossier",
  STATE_FOCUS: "the focus measurement of the Tab walk in a state: the extractor uses only outcome, stop count and coveredBy",
  NARROW_FOCUS: "the focus measurement of the Tab walk in the narrow window: only reach and trap reach the dossier",
  NARROW_NAMES: "controls and links that exist only narrow or at 320 wide get no check on name or role",
  NON_TEXT_CONTRAST: "non-text contrast in a state or at 320 wide: counted or filtered away, no rows",
  BLOCKERS: "blockers that came up during the states probe, closed or not: read by nothing, so a probe under a banner looks measured",
  NOT_JUDGED: "no extractor delivers it, and nobody has judged yet whether a criterion needs it",
} as const;

export type Why = keyof typeof WHY;

/** The reasons that need no issue: they are deliberate. */
export const DELIBERATE: Why[] = ["IDENTITY", "PROBE", "ENGINE_META", "SOMETIMES"];

export interface NotInDossier {
  why: Why;
  /** The issue that delivers the field or decides it may stay away. Required unless `why` is deliberate. */
  issue?: number;
  /** The exact children of the key this entry stands for; a child that is not named here is not covered. */
  children?: string[];
  /** What the reason does not say for this field. */
  note?: string;
}

export const IGNORED_FILE = new URL("./evidence-ignored.json", import.meta.url);

export function loadIgnored(): Record<string, NotInDossier> {
  return JSON.parse(readFileSync(IGNORED_FILE, "utf8")) as Record<string, NotInDossier>;
}
