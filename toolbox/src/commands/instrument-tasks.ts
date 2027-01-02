import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { notAllowed } from "../lib/bans.ts";
import { NOT_WALKED_NAME, SKIPPED_END } from "../lib/judged-on.ts";
import { REPLAY_TASK_NL } from "../lib/recordings.ts";
import { isFreeCommand } from "../session/free.ts";
import { inScope, scopeForRun } from "../session/safety.ts";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { EXTENSION, extensionsOf, finishBudget, judgeBudget, candidateLooks, verifyBudget, walkBudget, type Coverage } from "../lib/budget.ts";
import { canonicalJson, pageLabels, readJson, sha256, sha256File, writeFileAtomic, writeJson } from "../lib/canonical.ts";
import { asksForTheRest, exemptDocumentsOf, failsOnlyOnExempt, pointsWithoutExempt, type ExemptDocuments } from "../lib/exemption.ts";
import { buildDossier, statesWith } from "../lib/dossier.ts";
import { sideFilesOf } from "../lib/extractors.ts";
import { dossierReads, nameOf, readsOfSession, requiredParts, unreadPartsProblems } from "../lib/dossier-view.ts";
import { cliCall } from "../lib/commands.ts";

/** The parts of a dossier the criterion counts on, as a task names them: `controls`, `images` en `siteStates`. */
function dossierPartsNl(dossier: Record<string, unknown>): string {
  const names = requiredParts(dossier).map((path) => `\`${nameOf(dossier, path)}\``);
  if (names.length === 0) return "geen";
  return names.length === 1 ? names[0]! : `${names.slice(0, -1).join(", ")} en ${names.at(-1)}`;
}

const dossierPartsOfFile = (runDir: string, path: string): string => dossierPartsNl(JSON.parse(readFileSync(join(runDir, path), "utf8")) as Record<string, unknown>);

/**
 * Which rules an observation may name in `engineRules`: the ones an engine failed in this dossier, the same list check-verdict holds the
 * answer to. Judges named rules that passed or could not tell as well, and every one of those cost a refused verdict.
 */
export function engineRulesNl(dossier: { evidence?: unknown }): string {
  const failed = failedEngineRules((dossier.evidence ?? {}) as Record<string, unknown>);
  const others = "Een regel met een andere uitkomst, zoals `cantTell` of `passed`, of een regel die alleen in je eigen sessie faalde, noem je in `observedNl` en niet in `engineRules`.";
  return failed.length === 0
    ? `In dit dossier heeft geen regel \`failed\`: laat \`engineRules\` in elke waarneming weg. ${others}`
    : `In dit dossier ${failed.length === 1 ? "is dat" : "zijn dat"} alleen ${failed.map((rule) => `\`${rule}\``).join(", ")}. ${others}`;
}
/** The line of the task about the rulings on the documents, which ends the line before it in the template: a run without documents has nothing of it. */
const documentRulingsLine = (evidence: unknown, session: string, round: Round): string => {
  const text = documentRulingsNl((evidence ?? {}) as Record<string, unknown>, session, round);
  return text === "" ? "" : `\n${text}`;
};
const evidenceOfFile = (runDir: string, path: string): Record<string, unknown> => (JSON.parse(readFileSync(join(runDir, path), "utf8")) as { evidence?: Record<string, unknown> }).evidence ?? {};
const engineRulesOfFile = (runDir: string, path: string): string => engineRulesNl(JSON.parse(readFileSync(join(runDir, path), "utf8")) as Record<string, unknown>);
import { type Manifest, stepStart, writeManifest } from "../lib/manifest.ts";
import { loadAllProcedures, type Procedure } from "../lib/procedures.ts";
import { fill, readTemplate } from "../lib/templates.ts";
import { imagesNotSeen, imagesNotSeenIn, imagesNotSeenNl, IMAGES_NOT_SEEN_PROBLEM_NL } from "../lib/images-not-seen.ts";
import { endOf, loginExpiredNl, readBlockades, siteGivenUpNl, siteOutageNl, sitePauseNl, siteRefusalNl } from "../session/blockade.ts";
import { loadRun, type RunData } from "../lib/rundata.ts";
import { documentRulingProblems, documentRulingsNl, documentsToRuleOn } from "../lib/document-rulings.ts";
import { dossierContradictions } from "../lib/contradictions.ts";
import { pagesWithMeasurements } from "../lib/row-nature.ts";
import {
  canonicalCommand,
  citedObservations,
  failedEngineRules,
  FINISH_FACTOR,
  documentPageProblems,
  documentPagesToSee,
  frameFocusProblems,
  notLoadedProblems,
  indexObservations,
  KINDS_FOR_AGAIN,
  MEASURE_COMMANDS,
  notSentPointProblems,
  openPoint,
  rowsToExplain,
  placesToMeasure,
  searchableText,
  UNREACHABLE,
  validateCandidates,
  validateFinish,
  validateJudgeVerdict,
  validateVerification,
  pagesOfObservation,
  addressedPages,
  type Candidate,
  type CandidateRuling,
  type CandidateList,
  type CrossCandidate,
  type CrossLoop,
  type Finding,
  type FindingMove,
  type ObservationIndex,
  type ObservationRecordLike,
  type Outcome,
  type Verdict,
  outsideScopePointProblems,
  sessionOfObservation,
  webOriginOf,
  passedOnPlace,
  passedOnPointNl,
  SENDING_BUDGET_OUT,
  NOT_SENT,
  VERDICT_RULES_VERSION,
  decisionRuleProblems,
} from "../lib/verdict.ts";
import { CRITERIA, criterionById } from "../lib/wcag.ts";
import { agentLoginNl } from "../lib/login.ts";
import { disputedPictures } from "../lib/picture-dispute.ts";
import { agentMailboxNl } from "../lib/mailbox.ts";
import { readsAllowedNl } from "../lib/reads.ts";
import { budgetEmptyNl, criterionSender, DEFAULT_WRITE_SPACING_SECONDS, grantMaxWrites, grantOriginsOf, SHARE_OUT, grantsOf, reservedNl, reservedWrites, spacingNl, WRITES_BLOCKED_NL, writeBudget, writeBudgets, writeBudgetsNl, writesAfterExtensions, writesAfterRaises, writesAllowedNl, writesForRun, writesLow, type WriteBudget, type WriteGrant, type WritePermission } from "../lib/writes.ts";
import { sweepCandidates } from "../lib/sweep-candidates.ts";
import { dossierCandidates } from "../lib/dossier-candidates.ts";
import { makeWorkDir } from "../lib/workdir.ts";
import { refuseUnderSeal } from "../lib/seal.ts";
import { PAGES_AT_ONCE } from "../lib/documents.ts";
import { siteHosts, siteLabel } from "../lib/origins.ts";
import { sweepIncompleteNl } from "../lib/sweep-coverage.ts";
import { stopSessions } from "../session/client.ts";
import { ObservationOrigin, refusedObservationNl } from "../session/provenance.ts";

/*
 * The flow of a run with a site model: an agent walks every page type and leaves candidates,
 * one judge per criterion works from the dossier with instruments, and a verifier reproduces
 * every finding and writes the final verdict. What the evaluation itself then still left open
 * (coverage that was missing, a budget that ran out, a probe that did not work, a verdict that
 * never came) goes to a finishing round: one more agent per such criterion, with a budget of
 * its own. Nothing here judges anything: it writes task files, routes candidates between them,
 * and checks what comes back.
 */

export const INSTRUMENT_FLOW = "instrumenten";

export const BUDGETS = {
  walk: { commands: 110, minutes: 40 },
  judge: { commands: 80, minutes: 30 },
  /** The verifier's commands grow with what there is to reproduce. */
  verify: { base: 20, perFinding: 5, perDismissedCandidate: 3, afterPass: 30, minutes: 30 },
  /** The finishing round: the budget of a judge times `FINISH_FACTOR`, so it follows when a judge gets more or less. */
  get finish(): { commands: number; minutes: number } {
    return { commands: Math.round(this.judge.commands * FINISH_FACTOR), minutes: Math.round(this.judge.minutes * FINISH_FACTOR) };
  },
};

/** How many documents an agent has to look at for this criterion. */
const documentLooks = (evidence: Record<string, unknown>): number => documentsToRuleOn(evidence).filter(({ nothingNl }) => nothingNl === undefined).length;

/** The rounds that write a verdict: the judge, the verifier (the final verdict) and the finishing round. */
export const ROUNDS = ["judge", "final", "finish"] as const;
export type Round = (typeof ROUNDS)[number];

export interface WalkTask {
  pageType: string;
  /** Label of the page that is walked. */
  page: string;
  prompt: string;
  output: string;
  session: string;
  maxCommands: number;
  maxMinutes: number;
  /** What the task rests on (see `TaskPart.basisSha256`): here also the states it goes through. */
  basisSha256?: string;
}

/** One round of a criterion in the index. */
export interface TaskPart {
  prompt: string;
  output: string;
  candidates: string;
  session: string;
  maxCommands: number;
  maxMinutes: number;
  /** How many raises of the budget for sending its task names (`WritePermission.raised`). Absent: none. */
  raises?: number;
  /** How many extensions of the declaration for sending its task names (`WritePermission.extended`). Absent: none. */
  extensions?: number;
  /**
   * Hash of what the task rests on: the evidence for its criterion, the procedure, the candidates and the text around
   * them. Not what the explorer wrote about the site in his own words, the budget that follows from the size of the site
   * model, or the read requests: with the same basis a verdict that holds keeps its task as it was (#983).
   */
  basisSha256?: string;
}

export interface InstrumentTask {
  criterion: string;
  titleNl: string;
  procedureVersion: number;
  procedureSha256: string;
  dossier: string;
  dossierSha256: string;
  passCommands: string[];
  /** What a failure must cite (`fail_observations`). Absent in an index from before: then nothing. */
  failCommands?: Record<string, string[]>;
  decisiveCommands: string[];
  /** The recommendation rules of the procedure. Absent in an index from before recommendations existed: then none. */
  recommendationRules?: string[];
  /** The lists in the dossier whose rows a pass explains one by one (`pass_explains`). Absent in an index from before: then none. */
  passExplains?: string[];
  judge: TaskPart;
  /** Written once every judge verdict of the run is in: only then is it known what other criteria hand over. */
  verify: TaskPart | null;
  /**
   * Written once every verifier is in, and only for a criterion the evaluation itself left open.
   * `points` are the open points the task lists, in that order: the verdict accounts for each.
   * Absent in an index from before the finishing round existed.
   */
  finish?: (TaskPart & {
    points: string[];
    /** The verdicts of earlier finishing rounds of this criterion, oldest first, kept when the round ran again with `--again`. Absent when it ran once. */
    earlier?: string[];
    /** Asked for with `--again`: its points stay as they were asked for, and it also gets what other finishing rounds passed on. */
    again?: true;
    /**
     * With `again`: what other finishing rounds had passed on when the round was asked for. It stays as it was: read anew
     * at every `tasks`, two rounds that pass something on to each other each undid the verdict of the other.
     */
    handed?: Candidate[];
  }) | null;
  /**
   * The verifier and the finishing round this criterion had, kept while a judge of the run is open again: when their
   * turn comes they are compared with it, and a verdict on the same basis stands (#983). Absent once both are decided.
   */
  before?: Pick<InstrumentTask, "verify" | "finish">;
}

export interface InstrumentIndex {
  flow: typeof INSTRUMENT_FLOW;
  templates: Record<string, string>;
  withoutProcedure: string[];
  /** Criteria left out on purpose with `--only`; empty for a full run. */
  only: string[];
  walks: WalkTask[];
  tasks: InstrumentTask[];
  /** True once every verifier is in: from then on it is known which criteria get a finishing round. Absent in an older index. */
  finishDecided?: boolean;
  /**
   * The attempts per task whose agent came back without a result that holds, under `<phase>:<id>`
   * (`walks:start`, `judges:1.4.3`). The workflow counts them with `tasks --attempted`, so the count
   * survives a restart. An agent that stopped with an error (a limit or a failure of the model) is no
   * attempt, but a task whose sessions keep stopping that way is given up on by `pending` (#751).
   * Absent when there is none.
   */
  attempts?: Record<string, number>;
  /**
   * Per task the moment its sessions count anew: set by `unskip`, and by a finishing round that runs
   * again. Sessions that started before it are no attempt of that round. Absent when no task was taken back.
   */
  attemptsFrom?: Record<string, string>;
}

export interface TaskOptions {
  /** Judge only these criteria. */
  only?: string[] | undefined;
  /** Walk only these page types. */
  pageTypes?: string[] | undefined;
  /**
   * A new finishing round for these criteria, also when the run is done: only for a criterion whose
   * final verdict is open with a point "niet bereikbaar" or "proef werkte niet". The earlier verdict is kept.
   */
  again?: string[] | undefined;
  /** Let a finished run go back to the rounds before the finishing round; without it `tasks` refuses that and changes nothing. */
  reopen?: boolean | undefined;
  /** As `reopen`, also when more than MAX_REOPENED verdicts lapse. */
  reopenAll?: boolean | undefined;
  /** For tests: the run data and the dossier builder, instead of what is read from the run directory. */
  run?: RunData;
  buildDossier?: typeof buildDossier;
}

const INDEX = join("tasks", "index.json");
const NOT_WALKED = join("rondgang", NOT_WALKED_NAME);
const stampOf = (path: string): string => path.replace(/\.json$/, ".stamp.json");
const skipOf = (path: string): string => path.replace(/\.json$/, SKIPPED_END);
/**
 * Why a walk or a verdict was given up on: the agent came back twice without a result that holds,
 * or the model was not there to do it (a limit of the subscription, a failure of the service).
 * The second is no fault of an agent or of loep, and the report and the finishing round say so.
 */
export const SKIP_KINDS = ["geen geldig resultaat", "storing"] as const;
export type SkipKind = (typeof SKIP_KINDS)[number];
/** The phases of the flow as `pending` names them; the attempts of a task are counted under `<phase>:<id>`. */
export const PHASES = ["walks", "judges", "verifiers", "finishers"] as const;
export type Phase = (typeof PHASES)[number];
/** Where the task file of each phase is, relative to the run. The workflow derives the same paths from the ids `pending --brief` gives. */
export const TASK_FILES: Record<Phase, (id: string) => string> = {
  walks: (id) => join("rondgang", `${id}.md`),
  judges: (id) => join("tasks", id, "beoordeel.md"),
  verifiers: (id) => join("tasks", id, "verifieer.md"),
  finishers: (id) => join("tasks", id, "afmaak.md"),
};
/**
 * The session name for one attempt at a task. A session keeps its budget and its clock for the
 * life of the run, so a task that is done again needs a fresh one: the name it had while its
 * result is current or nobody started on it, and otherwise the first name that has no session yet.
 */
function nextSession(runDir: string, base: string): string {
  for (let attempt = 2; ; attempt++) if (!sessionStarted(runDir, `${base}-${attempt}`)) return `${base}-${attempt}`;
}
const sessionStarted = (runDir: string, name: string): boolean => existsSync(join(runDir, "observations", name));

const sessionPart = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 24);

/** The session name of the first attempt at a task; a later one adds `-2`, `-3` (see `nextSession`). */
const SESSION_BASE: Record<Phase, (id: string) => string> = {
  walks: (id) => `r-${sessionPart(id)}`,
  judges: (id) => `b-${id.replaceAll(".", "")}`,
  verifiers: (id) => `v-${id.replaceAll(".", "")}`,
  finishers: (id) => `a-${id.replaceAll(".", "")}`,
};

/**
 * What `pending` says when the session before the current one of an open task has no time left.
 * Its clock runs from its first start, also through a pause of the workflow, so after a pause it
 * can be far past its maximum (#359). `tasks` already gave the task a fresh session, as for any
 * session that gave no result that holds; this says so, and where the old one is. Null when there
 * is no earlier session, or it still had time.
 */
function spentSessionNl(runDir: string, phase: Phase, id: string, current: string): string | null {
  const base = SESSION_BASE[phase](id);
  const attempt = current === base ? 1 : Number(current.slice(base.length + 1));
  if (!current.startsWith(`${base}-`) || !Number.isInteger(attempt) || attempt < 2) return null;
  const earlier = attempt === 2 ? base : `${base}-${attempt - 1}`;
  let file: { startedAt?: string; limits?: { maxMinutes?: number } };
  try {
    file = JSON.parse(readFileSync(join(runDir, "observations", earlier, "session.json"), "utf8"));
  } catch {
    return null;
  }
  // The limit in the session file includes what the session added itself with `session extend`.
  const minutes = (Date.now() - Date.parse(file.startedAt ?? "")) / 60_000;
  const max = file.limits?.maxMinutes;
  if (!Number.isFinite(minutes) || typeof max !== "number" || minutes < max) return null;
  return `de sessie ${earlier} gaf geen resultaat dat telt en heeft geen tijd meer: ${Math.round(minutes)} van ${max} minuten sinds haar eerste start, een pauze van de werkstroom meegeteld. Deze opdracht krijgt daarom een verse sessie, ${current}, met een eigen klok. De waarnemingen van ${earlier} blijven in observations/${earlier}`;
}

/**
 * How many sessions of a task may do work and stop without a result before each further one counts as
 * an attempt. A session that stops without an answer is no answer of the agent and no failure of the
 * model that a limit explains: the first few are free, so one restart after a pause costs nothing.
 * Without that bound such a task gets a fresh session for ever, and the run never reaches its gate (#751).
 */
export const FREE_STALLED_SESSIONS = 2;

/** What a session's record says about the end of it: the command it ran, and what the run held back or paused during it. */
type SessionRecord = { command?: string; blockades?: { reason?: string }[]; blocked?: { kind?: string; url?: string; at?: string }[] };

/** The observation files of a session, oldest first; session.json of a session is not one. */
function observationFilesOf(runDir: string, name: string): string[] {
  try {
    return readdirSync(join(runDir, "observations", name))
      .map((entry) => /^(\d+)\.json$/.exec(entry))
      .filter((match): match is RegExpExecArray => match !== null)
      .sort((a, b) => Number(a[1]) - Number(b[1]))
      .map((match) => join(runDir, "observations", name, match[0]));
  } catch {
    return [];
  }
}

/**
 * Whether a session did measuring work and stopped for its own task: one command that measured, and a last
 * record that did not run into a blockade of the run. A session whose last command was paused or held back
 * by the site stopped for the site, not for its task; the workflow pauses there, and such a session counts
 * no attempt (#751, review). Asking where things stand is no work either: it writes a record and no command.
 */
function sessionWorked(runDir: string, name: string): boolean {
  const recordOf = (path: string): SessionRecord | null => {
    try {
      return JSON.parse(readFileSync(path, "utf8")) as SessionRecord;
    } catch {
      return null;
    }
  };
  const files = observationFilesOf(runDir, name);
  const last = files.length > 0 ? recordOf(files.at(-1)!) : null;
  if ((last?.blockades ?? []).length > 0 || (last?.blocked ?? []).some((entry) => entry.kind === "blockade" || entry.kind === "login")) return false;
  const file = sessionFileOf(runDir, name);
  if (file) return (file.commands ?? 0) > 0;
  // No session file: the records tell, and a record of a command that only asks where things stand says nothing.
  return files.some((path) => {
    const record = recordOf(path);
    return record?.command !== undefined && !isFreeCommand(record.command);
  });
}

/** The blockades after which loep tells an agent to stop and answer that the site has an outage, refuses the run, or that the login ran out. */
const STOPPING_BLOCKADES: ReadonlySet<string> = new Set(["outage", "refused", "login"]);

/**
 * Whether the last command a session measured with ran into an outage or a refusal of the site, as the
 * session process noted it on statuses and not on text. A free command after it (asking where things
 * stand) says nothing about the site and is passed over. A pause after a 429 or after failed navigations
 * does not count: loep does not tell the agent to stop for it, and it can be of an embedded window of
 * another party on every page. The workflow believes an agent that says the site has an outage or
 * refuses the run only when this or `pending` confirms it (#912).
 */
function sessionSawBlockade(runDir: string, name: string): boolean {
  const records = observationFilesOf(runDir, name)
    .map((path) => {
      try {
        return JSON.parse(readFileSync(path, "utf8")) as SessionRecord;
      } catch {
        return null;
      }
    })
    .filter((record): record is SessionRecord => record !== null);
  const last = records.findLast((record) => record.command === undefined || !isFreeCommand(record.command));
  if ((last?.blockades ?? []).some((entry) => STOPPING_BLOCKADES.has(entry.reason ?? ""))) return true;
  // A request the blockade refused names no reason: the newest entry of its origin at that moment in blockades.json does.
  const entries = readBlockades(runDir);
  return (last?.blocked ?? []).some((refused) => {
    if (refused.kind === "login") return true;
    if (refused.kind !== "blockade" || !refused.url || !refused.at) return false;
    let origin: string;
    try {
      origin = new URL(refused.url).origin;
    } catch {
      return false;
    }
    const at = Date.parse(refused.at);
    const cause = entries.filter((entry) => entry.origin === origin && Date.parse(entry.at) <= at).sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).at(-1);
    return cause !== undefined && STOPPING_BLOCKADES.has(cause.reason);
  });
}

/**
 * Of the tasks named as `<phase>:<id>` whose agent said the site has an outage or refuses the run, the
 * ones whose current session ran into a blockade at its last measuring command. The workflow asks it
 * with `pending --site-said`; a name that is no task of the run is not confirmed (#912).
 */
export async function siteSeen(runDir: string, keys: string[]): Promise<string[]> {
  const index = await loadInstrumentIndex(runDir);
  const sessionOf = (key: string): string | undefined => {
    const at = key.indexOf(":");
    const phase = key.slice(0, at);
    const id = key.slice(at + 1);
    if (phase === "walks") return index.walks.find((walk) => walk.pageType === id)?.session;
    const task = index.tasks.find((entry) => entry.criterion === id);
    if (phase === "judges") return task?.judge.session;
    if (phase === "verifiers") return task?.verify?.session;
    if (phase === "finishers") return task?.finish?.session;
    return undefined;
  };
  return keys.filter((key) => {
    const session = sessionOf(key);
    return session !== undefined && sessionSawBlockade(runDir, session);
  });
}

/** The session file of a task as `session list` leaves it: its clock and how much it measured. */
function sessionFileOf(runDir: string, name: string): { startedAt?: string; commands?: number } | null {
  try {
    return JSON.parse(readFileSync(join(runDir, "observations", name, "session.json"), "utf8")) as { startedAt?: string; commands?: number };
  } catch {
    return null;
  }
}

/**
 * The sessions of a task before `current`, oldest first, with whether each did work. `tasks` gives a
 * task the first session name that has no folder yet, so the names run from the base upward without a
 * gap, and the first folder that is missing is the session the task has now.
 */
function earlierSessions(runDir: string, base: string, current: string): { name: string; worked: boolean }[] {
  const found: { name: string; worked: boolean }[] = [];
  for (let attempt = 1; ; attempt++) {
    const name = attempt === 1 ? base : `${base}-${attempt}`;
    if (name === current || !sessionStarted(runDir, name)) return found;
    found.push({ name, worked: sessionWorked(runDir, name) });
  }
}

/**
 * The sessions of an open task that did work but left no result, and how many of those count as an
 * attempt (#751). `tasks --attempted` counts the sessions that came back, so what is left of the
 * sessions that worked is what stopped without an answer. The first `FREE_STALLED_SESSIONS` of them
 * are free; every one after that counts as an attempt, and two attempts have the task skipped like
 * any task that came back twice without a result. A session from before `since` (a task taken back
 * with `unskip`, or a finishing round that runs again) counts nothing.
 */
function stalledSessions(runDir: string, phase: Phase, id: string, current: string, attempts: number, since: string | undefined): { stopped: number; counted: number } {
  const worked = earlierSessions(runDir, SESSION_BASE[phase](id), current).filter((entry) => entry.worked && (!since || (sessionFileOf(runDir, entry.name)?.startedAt ?? "") > since));
  const stopped = Math.max(0, worked.length - attempts);
  return { stopped, counted: Math.max(0, stopped - FREE_STALLED_SESSIONS) };
}

/** What `pending` says when sessions of a task did work but left no result, and from which session on they count as an attempt. */
function stalledNl(stopped: number, counted: number): string {
  const sessions = stopped === 1 ? "1 verse sessie die werk deed maar zonder resultaat stopte" : `${stopped} verse sessies die werk deden maar zonder resultaat stopten`;
  const tail = counted === 0 ? `; ${FREE_STALLED_SESSIONS} van zulke sessies zijn gratis` : `; na ${FREE_STALLED_SESSIONS} van zulke sessies telt elke volgende als poging, en dat ${counted === 1 ? "is er nu één" : `zijn er nu ${counted}`}`;
  return `deze opdracht kreeg ${sessions}${tail}`;
}

/** What a command that needs the task files says when they are not there. */
export const NO_TASKS_NL = "deze run heeft geen opdrachten om te beoordelen: draai eerst tasks, en daarvoor explore als de site nog niet is verkend";

export function isInstrumentRun(runDir: string): boolean {
  const path = join(runDir, INDEX);
  return existsSync(path) && (JSON.parse(readFileSync(path, "utf8")) as { flow?: string }).flow === INSTRUMENT_FLOW;
}

export async function loadInstrumentIndex(runDir: string): Promise<InstrumentIndex> {
  return readJson<InstrumentIndex>(join(runDir, INDEX));
}

/** Every observation record of the run that its session process wrote, the hash of the file each came from, and what is known of their origin (#178). */
export function loadObservations(runDir: string): { origin: ObservationOrigin; index: ObservationIndex; records: Map<string, ObservationRecordLike & { target?: { path: string[] } | null; page?: { url: string } | null; state: { id?: string; start: unknown; steps?: unknown[] } | null }>; sha: (id: string) => string | null } {
  const root = join(runDir, "observations");
  const records = new Map<string, ObservationRecordLike & { target?: { path: string[] } | null; page?: { url: string } | null; state: { id?: string; start: unknown; steps?: unknown[] } | null }>();
  const hashes = new Map<string, string>();
  const origin = new ObservationOrigin(runDir);
  for (const session of existsSync(root) ? readdirSync(root).sort() : []) {
    const dir = join(root, session);
    let files: string[];
    try {
      files = readdirSync(dir);
    } catch {
      continue;
    }
    for (const file of files.filter((name) => /^\d+\.json$/.test(name)).sort()) {
      const text = readFileSync(join(dir, file), "utf8");
      const hash = sha256(text);
      if (origin.check(session, file.slice(0, -5), hash).standing === "refused") continue;
      const record = JSON.parse(text) as ObservationRecordLike;
      records.set(record.id, record);
      hashes.set(record.id, hash);
    }
  }
  return { origin, index: indexObservations(records.values()), records, sha: (id) => hashes.get(id) ?? null };
}

/** What the walk-through prompt reads of a saved recipe. */
interface WalkRecipe {
  start?: { url?: string; width?: number } | null;
  steps?: { command: string; args: string[] }[];
}

/** The narrow window a walk opens a component in when nothing says at which width its recipe was recorded. */
const NARROW_WALK_WIDTH = 360;

/**
 * The window width at which a walk opens a component that only exists up to a certain width: the
 * width its recipe was recorded at, or else a width within the limits of the component. A fixed
 * narrow width can lie above `maxWidth`, where the component is not there.
 */
export function walkWidthFor(viewport: { minWidth?: number; maxWidth?: number }, recordedWidth: number | undefined): number {
  const max = viewport.maxWidth ?? Infinity;
  const min = viewport.minWidth ?? 0;
  if (recordedWidth !== undefined && recordedWidth <= max && recordedWidth >= min) return recordedWidth;
  return Math.max(Math.min(NARROW_WALK_WIDTH, max), Math.min(min, max));
}

/** The states a walk goes through, one line each as the walk-through prompt shows them. Empty when the site model names none for the page type. */
function stateLinesFor(run: RunData, typeId: string, recipes: Record<string, WalkRecipe>): string[] {
  const model = run.siteModel!;
  const type = model.pageTypes.find((entry) => entry.id === typeId)!;
  const lines: string[] = [];
  for (const blocker of model.blockers) lines.push(`- Over de pagina ligt: ${blocker.descriptionNl.replace(/\.$/, "")}.${blocker.triggerSteps !== undefined ? " Dit komt pas nadat de bezoeker iets deed, zoals een eerste klik of toets." : ""} Een gewone \`open\` sluit dit vanzelf; met \`--with-blockers\` ${blocker.triggerSteps !== undefined ? "wordt het opgeroepen en blijft het" : "blijft het"} staan (stap 1).`);
  for (const component of model.components.filter((entry) => entry.pageTypes.includes(typeId))) {
    const start = component.recipe ? recipes[component.recipe]?.start : undefined;
    const width = component.viewport?.maxWidth ? walkWidthFor(component.viewport, start?.width) : null;
    const narrow = width === null ? "" : ` Bestaat alleen tot ${component.viewport!.maxWidth} pixels breed: open met \`--width ${width}\`.`;
    // A recipe is recorded on one page; on a page of another type its steps may not find their controls.
    const elsewhere = typeof start?.url === "string" && !type.pages.includes(start.url) ? ` Het recept is opgenomen op een pagina van een ander paginatype. Gaat de toestand hier niet open, open het onderdeel dan zelf${width === null ? "" : ` op ${width} pixels breed`} en bewaar de toestand (\`state save rondgang-<naam>\`).` : "";
    if (component.recipe) lines.push(`- \`${component.recipe}\`: ${component.descriptionNl.replace(/\.$/, "")}.${narrow}${elsewhere}`);
    else lines.push(`- geen recept: ${component.descriptionNl.replace(/\.$/, "")}. ${component.notOpenedNl ?? ""} ${notAllowed(component.notOpenedNl) ? "Open het ook zelf niet." : "Probeer het zelf te openen."}`);
  }
  for (const process of model.processes) {
    // A process belongs to the page type it ends on: the last page it goes to, or the page it starts on.
    const recipe = recipes[process.recipe];
    const visited = [recipe?.start?.url, ...(recipe?.steps ?? []).filter((step) => step.command === "goto").map((step) => step.args[0])].filter((url): url is string => typeof url === "string");
    const last = visited.at(-1);
    if (last !== undefined && type.pages.includes(last)) lines.push(`- \`${process.recipe}\` (proces): ${process.descriptionNl.replace(/\.$/, "")}.`);
  }
  return lines;
}

/** What a walk goes through, without the words the explorer has for it: which blockers, components and processes, at which width and by which recipe. */
function walkedStates(run: RunData, typeId: string, recipes: Record<string, WalkRecipe>): unknown {
  const model = run.siteModel!;
  return {
    blockers: model.blockers.map((entry) => entry.id),
    components: model.components.filter((entry) => entry.pageTypes.includes(typeId)).map((entry) => ({ id: entry.id, viewport: entry.viewport ?? null, recipe: entry.recipe ? (recipes[entry.recipe] ?? null) : null })),
    processes: model.processes.map((entry) => ({ id: entry.id, recipe: recipes[entry.recipe] ?? null })),
  };
}

const NO_STATES_NL = "- Het sitemodel noemt voor dit paginatype geen meldingen, onderdelen of processen. Loop de pagina door zoals ze laadt, breed en smal.";

/**
 * What a criterion has to cover on this site, for its budget: the page types it applies to and
 * the states that can be opened there. A criterion about something countable (forms, media)
 * applies to the page types where the inventory counted it; any other to all of them.
 */
export function coverageOf(run: RunData, procedure: Pick<Procedure, "inapplicableIfZero">): Coverage {
  const model = run.siteModel;
  if (!model) return { pageTypes: 0, states: 0 };
  const keys = procedure.inapplicableIfZero;
  // Run data built by hand may come without the pages of the inventory: then nothing was counted anywhere.
  const counted = new Set((run.inventory.pages ?? []).filter((page) => keys.some((key) => typeof page.counts[key] === "number" && (page.counts[key] as number) > 0)).map((page) => page.url));
  // An element that only stands in an opened state (a step of a process, a dialog) counts on the page types of that state.
  const withElement = new Set(keys.flatMap((key) => statesWith(run, key).map((row) => row.state)));
  const inStates = new Set((run.siteStates?.states ?? []).filter((state) => withElement.has(state.id)).flatMap((state) => state.pageTypes));
  const types = keys.length === 0 ? model.pageTypes : model.pageTypes.filter((type) => type.pages.some((url) => counted.has(url)) || inStates.has(type.id));
  const ids = new Set(types.map((type) => type.id));
  const components = model.components.filter((component) => component.pageTypes.some((id) => ids.has(id))).length;
  return { pageTypes: types.length, states: types.length === 0 ? 0 : components + model.processes.length + model.blockers.length };
}

async function readRecipes(runDir: string): Promise<Record<string, WalkRecipe>> {
  const dir = join(runDir, "recipes");
  const recipes: Record<string, WalkRecipe> = {};
  for (const file of existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith(".json")).sort() : []) recipes[file.slice(0, -5)] = await readJson(join(dir, file));
  return recipes;
}

interface WalkStamp {
  promptSha256: string;
  outputSha256: string;
  observations: Record<string, string>;
}

interface VerdictStamp {
  criterion: string;
  round: Round;
  dossierSha256: string;
  procedureSha256: string;
  promptSha256: string;
  candidatesSha256: string;
  verdictSha256: string;
  /** Hash of every observation record the verdict cites: a verdict is stale when one of them changed or is gone. */
  observations: Record<string, string>;
  /** For the final verdict: the judge verdict it verified. */
  judgeSha256?: string;
  /** For the finishing round: the verdicts it built on, each null when there was none that counted. */
  baseSha256?: { judge: string | null; final: string | null };
}

const observationHashes = (ids: string[], sha: (id: string) => string | null): Record<string, string> => Object.fromEntries(ids.map((id) => [id, sha(id) ?? "missing"]));

/** The stamp next to a result when it says what is expected of it, or else null. The version of the rules in it is no part of that: the rules themselves are applied again. */
async function matchingStamp(runDir: string, path: string, expected: object | null): Promise<{ rules?: unknown } | null> {
  if (expected === null || !existsSync(join(runDir, stampOf(path)))) return null;
  const { stampedAt: _stampedAt, rules, ...stamp } = await readJson<Record<string, unknown>>(join(runDir, stampOf(path)));
  return canonicalJson(stamp) === canonicalJson(expected) ? { rules } : null;
}

async function walkStamp(runDir: string, walk: WalkTask, sha: (id: string) => string | null): Promise<WalkStamp | null> {
  if (!existsSync(join(runDir, walk.output))) return null;
  const list = await readJson<Partial<CandidateList>>(join(runDir, walk.output));
  const cited = [...(list.states ?? []).flatMap((state) => state.evidence ?? []), ...(list.candidates ?? []).flatMap((candidate) => candidate.evidence ?? [])];
  // An observation that is not there, or that the session process did not write: `check-walk` never lets that through, so no stamp can stand for it.
  if (cited.some((id) => sha(id) === null)) return null;
  return { promptSha256: await sha256File(join(runDir, walk.prompt)), outputSha256: await sha256File(join(runDir, walk.output)), observations: observationHashes([...new Set(cited)].sort(), sha) };
}

const partOf = (task: InstrumentTask, round: Round): InstrumentTask["judge"] | null => (round === "judge" ? task.judge : round === "final" ? task.verify : (task.finish ?? null));

async function verdictStamp(runDir: string, task: InstrumentTask, round: Round, observations: ReturnType<typeof loadObservations>): Promise<VerdictStamp | null> {
  const part = partOf(task, round);
  if (!part || !existsSync(join(runDir, part.output)) || !existsSync(join(runDir, part.prompt))) return null;
  let cited: string[];
  try {
    // An agent that was stopped halfway can leave an empty or half-written file: that is no verdict.
    cited = citedObservations(await readJson<Verdict>(join(runDir, part.output)), observations.index);
  } catch {
    return null;
  }
  return {
    criterion: task.criterion,
    round,
    dossierSha256: task.dossierSha256,
    procedureSha256: task.procedureSha256,
    promptSha256: await sha256File(join(runDir, part.prompt)),
    candidatesSha256: await sha256File(join(runDir, part.candidates)),
    verdictSha256: await sha256File(join(runDir, part.output)),
    observations: observationHashes(cited, observations.sha),
    ...(round === "final" ? { judgeSha256: await sha256File(join(runDir, task.judge.output)) } : {}),
    ...(round === "finish" ? { baseSha256: await baseHashes(runDir, task, observations) } : {}),
  };
}

/** The hash of each verdict before the finishing round that counts: a finishing verdict is stale when one of them changed, came or went. */
async function baseHashes(runDir: string, task: InstrumentTask, observations: ReturnType<typeof loadObservations>): Promise<{ judge: string | null; final: string | null }> {
  const hash = async (round: "judge" | "final"): Promise<string | null> => ((await instrumentVerdictIsCurrent(runDir, task, round, observations)) ? sha256File(join(runDir, partOf(task, round)!.output)) : null);
  return { judge: await hash("judge"), final: await hash("final") };
}

export async function walkIsCurrent(runDir: string, walk: WalkTask, observations = loadObservations(runDir)): Promise<boolean> {
  return (await matchingStamp(runDir, walk.output, await walkStamp(runDir, walk, observations.sha))) !== null;
}

/**
 * Whether a verdict counts, and why not.
 * - `stamp`: it was never validated, or something it rests on changed since;
 * - `origin`: it cites an observation that the session process did not write;
 * - `rules`: the rules of now refuse it, whatever its stamp says (#178).
 * `olderRulesNl`: it counts although the rules of now refuse it. Only for a verdict from before stamps named
 * their rules, on observations nobody signed: a run of then stays readable, and `evaluate` says so.
 */
export type VerdictStanding = { counts: true; olderRulesNl?: string } | { counts: false; why: "stamp" | "origin" | "rules"; detailNl: string };

/** What the rules said of a verdict, per set of observations: one command asks for the same verdict many times. */
const rulesSaid = new WeakMap<ReturnType<typeof loadObservations>, Map<string, string[]>>();

export async function verdictStanding(runDir: string, task: InstrumentTask, round: Round, observations = loadObservations(runDir)): Promise<VerdictStanding> {
  const part = partOf(task, round);
  const lapsed = { counts: false, why: "stamp", detailNl: "geen stempel dat bij deze opdracht en dit bewijs hoort" } as const;
  if (!part || !existsSync(join(runDir, part.output))) return lapsed;
  const forged = refusedCited(await readJson<Verdict>(join(runDir, part.output)).catch(() => null), observations); // empty: a half-written file is no verdict, and it has no stamp that matches
  if (forged.length > 0) return { counts: false, why: "origin", detailNl: forged.join("; ") };
  const expected = await verdictStamp(runDir, task, round, observations);
  const stamp = await matchingStamp(runDir, part.output, expected);
  if (stamp === null) return lapsed;
  // The stamp of a finishing verdict names the verdicts it built on, so it needs no judge of its own.
  if (round === "final") {
    const judge = await verdictStanding(runDir, task, "judge", observations);
    if (!judge.counts) return { ...judge, detailNl: `het oordeel van de beoordelaar telt niet: ${judge.detailNl}` };
  }
  const said = rulesSaid.get(observations) ?? new Map<string, string[]>();
  rulesSaid.set(observations, said);
  const key = canonicalJson(expected);
  const problems = said.get(key) ?? (await ruleProblems(runDir, task, round, observations).catch((error: Error) => [error.message]));
  said.set(key, problems);
  // Every stamp of now names its rules. Without them it is from before, or written by hand: only a session from before gets the benefit of the doubt.
  if (stamp.rules === undefined && !observations.origin.predates(part.session)) return { counts: false, why: "rules", detailNl: "het stempel noemt geen versie van de regels, en check-verdict zet die er altijd in" };
  if (problems.length === 0) return { counts: true };
  if (stamp.rules === undefined) return { counts: true, olderRulesNl: problems[0]! };
  return { counts: false, why: "rules", detailNl: `aangenomen onder versie ${String(stamp.rules)} van de regels, geweigerd onder versie ${VERDICT_RULES_VERSION}: ${problems[0]}${problems.length > 1 ? ` (en nog ${problems.length - 1})` : ""}` };
}

/** The observations a verdict cites that do not count, each with the reason, as an agent is told. */
function refusedCited(verdict: Verdict | null, observations: ReturnType<typeof loadObservations>): string[] {
  const { refused } = observations.origin;
  if (verdict === null || refused.size === 0) return [];
  try {
    return citedObservations(verdict, refused).map((id) => refusedObservationNl(id, refused.get(id)!));
  } catch {
    return []; // empty: a verdict without its form cites nothing, and the rules refuse it for that
  }
}

export const instrumentVerdictIsCurrent = async (runDir: string, task: InstrumentTask, round: Round, observations = loadObservations(runDir)): Promise<boolean> => (await verdictStanding(runDir, task, round, observations)).counts;

/** The verdict a criterion stands on before the finishing round: that of the verifier, or that of the judge when no verifier's came, or none. */
export interface Standing {
  round: "final" | "judge" | null;
  verdict: Verdict | null;
  /** The pictures on which the verifier alone turned the approval of the judge around (`disputedPictures`), as points for a third reader. */
  disputed?: string[];
}

export async function standingVerdict(runDir: string, task: InstrumentTask, observations = loadObservations(runDir)): Promise<Standing> {
  for (const round of ["final", "judge"] as const) {
    if (!(await instrumentVerdictIsCurrent(runDir, task, round, observations))) continue;
    const verdict = await readJson<Verdict>(join(runDir, partOf(task, round)!.output));
    if (round === "judge" || verdict.outcome !== "failed" || !(await instrumentVerdictIsCurrent(runDir, task, "judge", observations))) return { round, verdict };
    const disputed = disputedPictures(await readJson<Verdict>(join(runDir, task.judge.output)), verdict, observations.records);
    return { round, verdict, ...(disputed.length > 0 ? { disputed } : {}) };
  }
  return { round: null, verdict: null };
}

/** What the finishing round is told when the round before it gave nothing: an open point like any other, so the same rules hold for it. */
export const NO_FINAL_NL = "geen geldig resultaat: de verificatie leverde na twee pogingen geen geldig eindoordeel. Het oordeel van de beoordelaar is daardoor niet gecontroleerd.";
export const NO_VERDICT_NL = "geen geldig resultaat: de beoordeling leverde na twee pogingen geen geldig oordeel. Het criterium is daardoor niet beoordeeld.";
/** The same for a round that was skipped because the model was not there: no budget ran out and no agent failed. */
export const NO_FINAL_OUTAGE_NL = "De verificatie is door een storing van het model niet gedaan. Het oordeel van de beoordelaar is daardoor niet gecontroleerd.";
export const NO_VERDICT_OUTAGE_NL = "De beoordeling is door een storing van het model niet gedaan. Het criterium is daardoor niet beoordeeld.";

/**
 * Why a finishing round is there. After a pass it is there only because an agent of another criterion passed something on:
 * a round told that nobody had judged the criterion reads that remark as the defect, and not as a question (1.4.10 on the test site).
 * On a disputed picture it is the third reader, and it is told to look before it reads.
 */
export const DISPUTE_REASON_NL =
  "is voor één website beoordeeld en gecontroleerd. Twee agents keken naar hetzelfde beeld en zagen iets anders, en de uitkomst hangt daarvan af. Jij bent de derde die kijkt. **Kijk eerst zelf en lees pas daarna wat zij schreven**, want wie dat eerst leest, ziet het makkelijk ook. Open de pagina, zoek het element op, vergroot wat ertoe doet met `crop <ref> --at x,y,breedte,hoogte` en schrijf voor jezelf op wat er staat. Lees dan hun oordelen en beslis. Zie jij het gebrek ook, dan is het een bevinding. Zie je het niet, dan vervalt de bevinding die erop rust, en geldt voor de rest wat er al is vastgesteld. Kun je het ook vergroot niet met zekerheid zien, dan blijft het punt open als `mens nodig:`.";
export const finishReasonNl = (before: Outcome | undefined): string =>
  before === "passed" || before === "inapplicable"
    ? `is voor één website beoordeeld en gecontroleerd, met als uitkomst ${before === "passed" ? "\"voldoet\"" : "\"niet van toepassing\""}. Het ging alleen weer open omdat een agent van een ander criterium onderweg iets zag en het aan dit criterium doorgaf. Zo'n doorgegeven punt is een vraag, geen gebrek: die agent kende de procedure van dit criterium niet. Jij beantwoordt haar met je eigen meting. Houdt het punt geen stand, dan blijft de uitkomst wat ze was. Wil je haar omdraaien, lees dan eerst "Als je een goedkeuring omdraait".`
    : "is voor één website beoordeeld en gecontroleerd, en heeft toch geen oordeel. Dat ligt niet aan de site maar aan het onderzoek zelf: iets is vooraf niet gemeten, een proef stopte bij een grens, een instrument gaf geen antwoord, of het budget van een agent was op. Jij maakt het af. Je meet zelf wat ontbreekt en je komt tot een oordeel.";

/**
 * The open points a finishing round has to settle, or null when the criterion needs none. It
 * needs one when the evaluation itself left the question open: the final verdict is "cantTell"
 * with a point about coverage, budget or a probe, or no final verdict came at all. Every open
 * point is listed, also one for the owner of the site: the agent may settle it or leave it.
 * `budgetLeft`: the run may send and its budget is not used up. A point that the budget for sending
 * held back is then for this round too, which may use what was kept for criteria that sent nothing (#899).
 * `exempt`: a verdict that fails only on documents under the exemption for old office files leaves the rest unjudged (#964).
 * A failure that rests only on another reading of a picture the judge had cleared is for this round too (`disputedPictures`).
 */
export function pointsToFinish(standing: Standing, missedBy: SkipKind | null = null, budgetLeft = false, exempt?: ExemptDocuments): string[] | null {
  if (standing.round !== "final") {
    const outage = missedBy === "storing";
    const missed = standing.round === "judge" ? (outage ? NO_FINAL_OUTAGE_NL : NO_FINAL_NL) : outage ? NO_VERDICT_OUTAGE_NL : NO_VERDICT_NL;
    return [...(standing.verdict?.outcome === "cantTell" ? (standing.verdict.missingNl ?? []) : []), missed];
  }
  const verdict = standing.verdict!;
  if (failsOnlyOnExempt(verdict, exempt)) return pointsWithoutExempt(verdict);
  if (standing.disputed?.length) return standing.disputed;
  const points = verdict.missingNl ?? [];
  // A point without a kind is from before the kinds existed: nobody can say it is the owner's, so it is the evaluation's.
  // Only a point about the share of the criterion: one about a budget used up by everyone waits for a raise and `tasks --again` (#400).
  const heldBack = (point: string): boolean => budgetLeft && openPoint(point).kind?.prefix === NOT_SENT && SHARE_OUT.test(point);
  return verdict.outcome === "cantTell" && points.some((point) => openPoint(point).kind?.reader !== "owner" || heldBack(point)) ? points : null;
}

/** Whether a run may send and has something left of a budget: what `pointsToFinish` takes as `budgetLeft`. */
export function sendingBudgetLeft(runDir: string): boolean {
  const permission = writesForRun(runDir);
  return permission !== null && writeBudgets(runDir, permission).some((budget) => budget.left > 0);
}

/** The verdict that counts for a criterion, as `evaluate` takes it: that of the finishing round when it is current, otherwise that of the verifier. */
async function countingOf(runDir: string, task: InstrumentTask, observations: ReturnType<typeof loadObservations>): Promise<{ round: "finish" | "final"; verdict: Verdict } | null> {
  for (const round of ["finish", "final"] as const) {
    if (await instrumentVerdictIsCurrent(runDir, task, round, observations)) return { round, verdict: await readJson<Verdict>(join(runDir, partOf(task, round)!.output)) };
  }
  return null;
}

/** The current verdict of each round of each of these criteria, for what they passed on to other criteria. */
async function passingOf(runDir: string, tasks: InstrumentTask[], observations: ReturnType<typeof loadObservations>): Promise<Map<string, PassingVerdicts>> {
  const read = async (task: InstrumentTask, round: Round): Promise<Verdict | null> => ((await instrumentVerdictIsCurrent(runDir, task, round, observations)) ? readJson<Verdict>(join(runDir, partOf(task, round)!.output)) : null);
  const result = new Map<string, PassingVerdicts>();
  for (const task of tasks) {
    const earlierFinish = await earlierFinishOf(runDir, task);
    result.set(task.criterion, { a: await read(task, "judge"), final: await read(task, "final"), finish: await read(task, "finish"), ...(earlierFinish.length > 0 ? { earlierFinish } : {}) });
  }
  return result;
}

/** The verdicts of the finishing rounds of a criterion that ran again, oldest first; null for one that cannot be read. */
export function earlierFinishOf(runDir: string, task: InstrumentTask): Promise<(Verdict | null)[]> {
  return Promise.all((task.finish?.earlier ?? []).map((path) => readJson<Verdict>(join(runDir, path)).catch(() => null))); // empty: its numbers are then not known, and it was set aside
}

/**
 * The open points a new finishing round for this criterion starts from, or why it cannot get one.
 * It can when its final verdict is open with a point an instrument can measure once the part of
 * the site loads again or the probe works: "niet bereikbaar" or "proef werkte niet". It can also
 * when another criterion passed something on to it that none of its verdicts ruled on and it did
 * not fail: what a finishing round passes on reaches no other round by itself, since those run side by side.
 * And it can when a person raised the budget for sending and a point says that budget was used up,
 * or when a person added an origin to the declaration and a point "versturen niet toegestaan" names it.
 */
async function pointsForAgain(runDir: string, previous: InstrumentIndex | null, id: string, observations: ReturnType<typeof loadObservations>): Promise<string[] | string> {
  if (!criterionById(id)) return `--again: "${id}" is geen succescriterium`;
  const task = previous?.tasks.find((entry) => entry.criterion === id);
  if (!previous || !task) return `--again: ${id} heeft geen opdracht in deze run`;
  if (!previous.finishDecided) return `--again: ${id} kan nog geen nieuwe afmaakronde krijgen, want de afmaakronde is nog niet aan de beurt; draai eerst de fasen ervoor af (tasks en pending)`;
  const counting = await countingOf(runDir, task, observations);
  const kinds = KINDS_FOR_AGAIN.map((kind) => `"${kind}"`).join(" of ");
  const passing = await passingOf(runDir, previous.tasks, observations);
  const unruled = !counting || counting.verdict.outcome === "failed" ? [] : unruledCrossPoints(passing, id, [passing.get(id)?.final, passing.get(id)?.finish], observations.records);
  const permission = writesForRun(runDir);
  const raised = (permission?.raised ?? []).length > 0;
  const spent = raised ? (counting?.verdict.missingNl ?? []).filter((point) => SENDING_BUDGET_OUT.test(point)) : [];
  // A point that could not send to an origin a person added to the declaration later can be measured now.
  const added = (permission?.extended ?? []).flatMap((extension) => extension.origins.map((origin) => new URL(origin).host));
  const namesAdded = (point: string): boolean => openPoint(point).kind?.prefix === NOT_SENT && added.some((host) => new RegExp(`(?<![\\w.-])${host.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`, "i").test(point));
  const nowSendable = (counting?.verdict.missingNl ?? []).filter(namesAdded);
  // A round that failed only on documents under the exemption left the rest unjudged (#964).
  const spared = counting !== null && failsOnlyOnExempt(counting.verdict, exemptDocumentsOf(runDir));
  const open = spared ? pointsWithoutExempt(counting.verdict) : counting?.verdict.outcome === "cantTell" ? (counting.verdict.missingNl ?? []) : [...new Set([...spent, ...nowSendable])];
  if (!counting || (!spared && unruled.length === 0 && spent.length === 0 && nowSendable.length === 0 && !open.some((point) => (KINDS_FOR_AGAIN as readonly string[]).includes(openPoint(point).kind?.prefix ?? "")))) {
    // The verdict that counts can differ from final.json: a finishing round may have settled what the verifier left open, and only what still stands decides.
    const readNl = counting ? `. Gelezen is ${partOf(task, counting.round)!.output}, het oordeel dat telt; wat een eerdere ronde open liet en een latere afhandelde, telt niet meer` : "";
    return `--again: het eindoordeel van ${id} staat niet open met een punt ${kinds}, en niets wat een ander criterium eraan doorgaf, is nog onbeoordeeld; een nieuwe afmaakronde is alleen voor wat een instrument kan meten zodra het deel van de site weer laadt of de proef werkt, voor een punt "${NOT_SENT}" naar een origin die later bij de verklaring kwam (writes --add-origin), of voor wat een ander criterium doorgaf${readNl}`;
  }
  if (counting.round === "final" && task.finish && !skipped(runDir, task.finish.output)) return `--again: de afmaakronde van ${id} staat al klaar; pending noemt haar onder finishers`;
  return [...open, ...unruled];
}

/**
 * Set the files of the last finishing round of a criterion aside, so a new round can write its
 * own: the verdict with its stamp, the prompt, and a record that it was skipped. They keep their
 * name with a number ("afmaak-1.json"). Returns the verdict that was kept, if there was one.
 */
function setFinishAside(runDir: string, finish: NonNullable<InstrumentTask["finish"]>): string[] {
  const numbered = (path: string, number: number): string => path.replace(/(\.[a-z]+)$/, `-${number}$1`);
  let number = 1;
  while (existsSync(join(runDir, numbered(finish.output, number))) || existsSync(join(runDir, numbered(finish.prompt, number)))) number++;
  const kept: string[] = [];
  for (const [from, to] of [
    [finish.output, numbered(finish.output, number)],
    [stampOf(finish.output), stampOf(numbered(finish.output, number))],
    [skipOf(finish.output), skipOf(numbered(finish.output, number))],
    [finish.prompt, numbered(finish.prompt, number)],
  ] as const) {
    if (!existsSync(join(runDir, from))) continue;
    renameSync(join(runDir, from), join(runDir, to));
    if (from === finish.output) kept.push(to);
  }
  return kept;
}

/** Whether a walk or a verdict was given up on with `skip`. */
export const skipped = (runDir: string, output: string): boolean => existsSync(join(runDir, skipOf(output)));

/** Why a walk or a verdict was given up on, or null when it was not. A record from before the kinds existed was always a task without a valid result. */
export function skipKindOf(runDir: string, output: string): SkipKind | null {
  if (!skipped(runDir, output)) return null;
  const kind = (JSON.parse(readFileSync(join(runDir, skipOf(output)), "utf8")) as { kind?: string }).kind;
  return kind === "storing" ? "storing" : "geen geldig resultaat";
}

/** Why the round a standing verdict lacks was given up on: the judge when there is no verdict, the verifier when there is only the judge's. */
function missedBy(runDir: string, task: InstrumentTask, standing: Standing): SkipKind | null {
  const part = standing.round === null ? task.judge : standing.round === "judge" ? task.verify : null;
  return part ? skipKindOf(runDir, part.output) : null;
}

/**
 * Whether a criterion lacks the verdict that counts because the model was not there: the last
 * round of it that was given up on, was given up on for a storing. Then the report says so, and
 * `feedback` drafts no issue: it is no fault of loep.
 */
export function skippedForOutage(runDir: string, task: InstrumentTask): boolean {
  for (const part of [task.finish, task.verify, task.judge]) if (part && skipped(runDir, part.output)) return skipKindOf(runDir, part.output) === "storing";
  return false;
}

/** The verdicts of one criterion that can pass something on to another: the judge's (slot "a"), the verifier's and the finishing round's. */
export interface PassingVerdicts {
  a?: Verdict | null;
  final?: Verdict | null;
  finish?: Verdict | null;
  /** The finishing rounds before this one, oldest first: what `finish` passes on again keeps its identifier, and something new never gets one that was used. */
  earlierFinish?: (Verdict | null)[];
}
type PassingRound = Exclude<keyof PassingVerdicts, "earlierFinish">;

/** How a candidate's identifier says who passed it on: "X145-01" the judge of 1.4.5, "XV145-01" its verifier, "XA145-01" its finishing round. */
const PASSED_BY: readonly [PassingRound, string, string][] = [["a", "X", "beoordelaar"], ["final", "XV", "verifieerder"], ["finish", "XA", "afmaakronde"]];

/**
 * Criteria that ask nearly the same of one place: the order of navigation that comes back (3.2.3) and the place of help
 * that comes back (3.2.6). A finding of one goes to the other as a candidate, by code, so they do not contradict each
 * other in silence: a menu in another order stood as a finding under 3.2.6 while 3.2.3 passed.
 */
const NEIGHBOURS: Record<string, readonly string[]> = { "3.2.3": ["3.2.6"], "3.2.6": ["3.2.3"] };

/** A candidate passed on from another criterion, with that criterion and the entry it came from. */
interface PassedOn {
  candidate: Candidate;
  source: string;
  cross: CrossCandidate;
  /** It is a finding of its source, passed on by code (`NEIGHBOURS`): it stays one there whatever this criterion says. */
  isFinding?: true;
}

/**
 * The findings of a round of a neighbour as what it passes on. One the verifier dropped is no longer passed on, unless it was dropped because it belongs here, and one
 * a round before it already had (the same key, for the verifier) is passed on once. The place in the list stays the
 * number, so a dropped finding does not renumber the rest.
 */
function findingsPassedOn(source: string, rounds: PassingVerdicts, round: PassingRound, criterion: string): (CrossCandidate | null)[] {
  if (!NEIGHBOURS[criterion]?.includes(source)) return [];
  const findings = rounds[round]?.findings ?? [];
  const keysOf = (verdict: Verdict | null | undefined): Set<string | undefined> => new Set((verdict?.findings ?? []).map((finding) => finding.key));
  const movedHere = new Set((rounds.final?.verification?.findings ?? []).filter((check) => check.belongsTo === criterion).map((check) => check.key));
  return findings.map((finding) => {
    if (round === "a" && rounds.final && !keysOf(rounds.final).has(finding.key) && !movedHere.has(finding.key ?? "")) return null;
    if (round === "final" && keysOf(rounds.a).has(finding.key)) return null;
    const place = finding.locations?.[0];
    return place ? { criterion, page: place.page, where: place.where, evidence: finding.evidence, noteNl: `Dit is een bevinding onder ${source}: ${finding.titleNl.replace(/[.\s]+$/, "")}. Ga na of het ook onder ${criterion} fout is.` } : null;
  });
}

/** What the finishing rounds before this one passed on to a criterion, with the numbers it had, and how many numbers are taken. */
function passedEarlier(source: string, rounds: PassingVerdicts, criterion: string): { count: number; entries: { number: number; cross: CrossCandidate }[] } {
  const entries: { number: number; cross: CrossCandidate }[] = [];
  let count = 0;
  for (const verdict of rounds.earlierFinish ?? []) {
    const all = [...(verdict?.crossCandidates ?? []).filter((cross) => cross.criterion === criterion), ...findingsPassedOn(source, { ...rounds, finish: verdict }, "finish", criterion)];
    all.forEach((cross, position) => {
      if (cross) entries.push({ number: count + position + 1, cross });
    });
    count += all.length;
  }
  return { count, entries };
}

function passedOn(verdicts: Map<string, PassingVerdicts>, criterion: string, from: readonly PassingRound[], records: MeasuredRecords): PassedOn[] {
  const result: PassedOn[] = [];
  // The same place in the same words, or in other words with the same measurement of the same elements.
  const knownAs = (cross: CrossCandidate, before: CrossCandidate): boolean => (before.page === cross.page && before.where === cross.where) || coveredBy(cross, before, records);
  for (const [source, rounds] of [...verdicts.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const earlier: CrossCandidate[] = [];
    for (const [round, prefix] of PASSED_BY) {
      const passed = (rounds[round]?.crossCandidates ?? []).filter((cross) => cross.criterion === criterion);
      const before = round === "finish" ? passedEarlier(source, rounds, criterion) : { count: 0, entries: [] };
      const idOf = (cross: CrossCandidate, position: number): string => {
        const number = before.entries.find((entry) => knownAs(cross, entry.cross))?.number ?? before.count + position + 1;
        return `${prefix}${source.replaceAll(".", "")}-${String(number).padStart(2, "0")}`;
      };
      passed.forEach((cross, position) => {
        if (!from.includes(round) || earlier.some((entry) => knownAs(cross, entry))) return;
        result.push({ source, cross, candidate: { id: idOf(cross, position), criterion, page: cross.page, where: cross.where, evidence: cross.evidence, noteNl: cross.noteNl, support: "bekeken" } });
      });
      const findings = findingsPassedOn(source, rounds, round, criterion);
      findings.forEach((cross, position) => {
        if (!cross || !from.includes(round) || [...earlier, ...passed].some((entry) => entry.page === cross.page && entry.where === cross.where)) return;
        const places = rounds[round]!.findings[position]!.locations.map((location) => `${location.page}: ${location.where}`);
        result.push({ source, cross, isFinding: true, candidate: { id: idOf(cross, passed.length + position), criterion, page: cross.page, where: cross.where, ...(places.length > 1 ? { places } : {}), evidence: cross.evidence, noteNl: cross.noteNl, support: "bekeken", foundUnder: source } });
      });
      earlier.push(...passed, ...findings.filter((cross) => cross !== null));
    }
  }
  return result;
}

/**
 * What the rounds in `from` of other criteria passed on to this one, as candidates. What a verifier
 * or finishing round passes on that a round before it of the same criterion already did (the same
 * page and place, or the same measurement of the same elements) is not passed on twice.
 */
export function crossCandidates(verdicts: Map<string, PassingVerdicts>, criterion: string, from: readonly PassingRound[] = ["a"], records: MeasuredRecords = new Map()): Candidate[] {
  return passedOn(verdicts, criterion, from, records).map((entry) => entry.candidate);
}

/** The part of an observation record that says what was measured where. */
export type MeasuredRecords = ReadonlyMap<string, { command: string; target?: { path: string[] } | null; page?: { url: string } | null }>;

/** What the observations a candidate cites measured: which property (the measuring command) of which element (its path) on which page (its address). */
function measuredBy(cross: CrossCandidate, records: MeasuredRecords): Set<string> {
  const measured = new Set<string>();
  for (const ref of Array.isArray(cross.evidence) ? cross.evidence : []) {
    const record = records.get(ref);
    const command = record ? canonicalCommand(record.command) : "";
    if (record?.page?.url && record.target?.path?.length && (MEASURE_COMMANDS as readonly string[]).includes(command)) measured.add(JSON.stringify([record.page.url, record.target.path, command]));
  }
  return measured;
}

/**
 * Whether what is passed on now was passed on before in other words: everything it measured, the earlier one measured too.
 * One element more is something new, so this asks for all of it and not, like `sameCandidate`, for one.
 */
function coveredBy(cross: CrossCandidate, earlier: CrossCandidate, records: MeasuredRecords): boolean {
  const [now, before] = [measuredBy(cross, records), measuredBy(earlier, records)];
  return now.size > 0 && [...now].every((key) => before.has(key));
}

/**
 * Whether two candidates are the same: both rest on a measurement of the same property of the same
 * element on the same page, such as the name (`name`) of one region on one address. Agents in
 * different sessions find the same element under the same path, so this holds across sessions. A
 * look shows a place but measures nothing there, so two defects of one element (its border and its
 * text) stay apart as long as each rests on a measurement of its own. Without a measurement of an
 * element on either side, only the same page and the same description of the place make it the same.
 */
function sameCandidate(a: CrossCandidate, b: CrossCandidate, records: MeasuredRecords): boolean {
  const [first, second] = [measuredBy(a, records), measuredBy(b, records)];
  if (first.size > 0 || second.size > 0) return [...first].some((key) => second.has(key));
  const place = (text: string): string => text.toLowerCase().replace(/\s+/g, " ").trim();
  return a.page === b.page && place(a.where) === place(b.where);
}

/**
 * The candidates passed on to this criterion that close a loop: in one of its rounds, this criterion
 * passed the same candidate back to the criterion it came from. Which of the two did so first does
 * not matter, since finishing rounds run side by side. Returns the identifiers of those candidates,
 * and one loop per candidate.
 */
export function crossLoops(verdicts: Map<string, PassingVerdicts>, criterion: string, records: MeasuredRecords, from: readonly PassingRound[] = ["a", "final", "finish"]): { closed: Set<string>; loops: CrossLoop[] } {
  const closed = new Set<string>();
  const loops: { loop: CrossLoop; cross: CrossCandidate }[] = [];
  const own = verdicts.get(criterion);
  const back = PASSED_BY.flatMap(([round]) => own?.[round]?.crossCandidates ?? []);
  for (const { candidate, source, cross, isFinding } of passedOn(verdicts, criterion, from, records)) {
    // A finding of a neighbour stands there: that this criterion passes something back does not close it here.
    if (isFinding) continue;
    const returned = back.filter((entry) => entry.criterion === source && sameCandidate(cross, entry, records));
    if (returned.length === 0) continue;
    closed.add(candidate.id);
    const undecided = [...(cross.undecidedNl ? [source] : []), ...(returned.some((entry) => entry.undecidedNl) ? [criterion] : [])];
    const known = loops.find((entry) => entry.loop.with === source && sameCandidate(entry.cross, cross, records));
    if (known) {
      const merged = [...new Set([...(known.loop.undecided ?? []), ...undecided])];
      if (merged.length > 0) known.loop.undecided = merged;
      continue;
    }
    loops.push({ cross, loop: { with: source, page: cross.page, where: cross.where, reasons: [{ criterion: source, noteNl: cross.noteNl }, { criterion, noteNl: returned[0]!.noteNl }], ...(undecided.length > 0 ? { undecided } : {}) } });
  }
  return { closed, loops: loops.map((entry) => entry.loop) };
}

/**
 * What three or more criteria passed on in a circle, each saying it belongs to the next, as open points for the first of
 * them. A loop of two is closed (`crossLoops`); in a longer one every criterion ruled on what it was given, so nothing was
 * unruled, and what all of them saw stood nowhere. The steps are read from the rulings by the identifier of the candidate;
 * from there to what that criterion passed on, the page has to be the same. A circle in which one of them decided on what
 * it got from another, on that page, is no open point. It asks a person: another round would go round again.
 */
export function circlePoints(verdicts: Map<string, PassingVerdicts>, criterion: string, records: MeasuredRecords = new Map()): string[] {
  const all: readonly PassingRound[] = ["a", "final", "finish"];
  const received = new Map([...verdicts.keys()].map((id) => [id, passedOn(verdicts, id, all, records).filter((entry) => !entry.isFinding)]));
  const rulingsOf = (id: string, candidate: string): CandidateRuling[] => all.flatMap((round) => verdicts.get(id)?.[round]?.candidates ?? []).filter((ruling) => ruling.id === candidate);
  const decided = (members: string[], page: string): boolean =>
    members.some((id) => (received.get(id) ?? []).some((entry) => entry.cross.page === page && members.includes(entry.source) && rulingsOf(id, entry.candidate.id).some((ruling) => ruling.ruling === "finding" || ruling.ruling === "noIssue")));
  const circles = new Map<string, { members: string[]; from: string; places: Set<string> }>();
  const seen = new Set<string>();
  /** From what `at` received, along what it said it belongs to, until a criterion that was there already. */
  const follow = (at: string, entry: PassedOn, path: string[], first: Candidate): void => {
    for (const { ruling, criterion: next } of rulingsOf(at, entry.candidate.id)) {
      if (ruling !== "otherCriterion" || !next) continue;
      const start = path.indexOf(next);
      if (start >= 0) {
        const members = path.slice(start);
        if (members.length < 3 || [...members].sort(byCriterion)[0] !== criterion || decided(members, entry.cross.page)) continue;
        const turned = members.indexOf(criterion);
        const inOrder = [...members.slice(turned), ...members.slice(0, turned)];
        // The places in the words of one round only: the others describe the same places in theirs.
        const from = first.id.split("-")[0]!;
        const known = circles.get(inOrder.join()) ?? { members: inOrder, from, places: new Set<string>() };
        if (known.from === from || ![...known.places].some((place) => place.startsWith(`${first.page} (`))) known.places.add(`${first.page} (${first.where})`);
        circles.set(inOrder.join(), known);
        continue;
      }
      for (const onward of received.get(next) ?? []) {
        if (onward.source !== at || onward.cross.page !== entry.cross.page) continue;
        const step = `${first.id}|${path.join()}|${next}|${onward.candidate.id}`;
        if (seen.has(step)) continue;
        seen.add(step);
        follow(next, onward, [...path, next], first);
      }
    }
  };
  for (const [at, entries] of received) for (const entry of entries) follow(at, entry, [entry.source, at], entry.candidate);
  return [...circles.values()].map(({ members, places }) => `mens nodig: ${members.join(", ")} en weer ${members[0]} gaven dit aan elkaar door, en geen van die criteria besliste erover. Beslis of het een gebrek is en bij welk criterium: ${[...places].join("; ")}`);
}

const byCriterion = (a: string, b: string): number => a.localeCompare(b, "en", { numeric: true });

/** A moved finding that stays a finding, and the criterion it stands at in the evaluation. */
export interface StrandedFinding {
  criterion: string;
  finding: Finding;
  move: FindingMove;
  /** The candidates that carried it to the other criterion: where it stands as a finding, they are no open point there as well. */
  carriers: string[];
}

/** The places of a finding as candidates, so `sameCandidate` can hold them against what was passed on or found elsewhere. */
const placesAsCandidates = (finding: Pick<Finding, "locations" | "evidence">, criterion: string, extra: string[] = []): CrossCandidate[] =>
  (Array.isArray(finding.locations) ? finding.locations : []).map((location) => ({ criterion, page: location.page, where: location.where, evidence: [...(finding.evidence ?? []), ...extra], noteNl: "" }));

const sameFinding = (places: CrossCandidate[], findings: Finding[] | undefined, records: MeasuredRecords): boolean =>
  (findings ?? []).some((other) => placesAsCandidates(other, places[0]?.criterion ?? "").some((place) => places.some((own) => sameCandidate(own, place, records))));

/**
 * The findings a verifier moved to another criterion with "wrongCriterion" that no round of that
 * criterion decided on (#817). Passing it on in `crossCandidates` does not make it a finding there:
 * a criterion that failed gets no finishing round for what is passed on, and a loop leaves the
 * candidate open at neither. Such a finding stays one: at the criterion it was moved to when that one
 * failed, because the finding then changes no outcome and stands where the procedure places it; at
 * the criterion it was found at when a round of the other one passed it back. A round decided
 * on it when it ruled "finding" or "noIssue" on a candidate that carried it, or when the verdict that
 * counts there, or a later one here, has the same finding, or when a round here ruled "finding" or
 * "noIssue" on the same defect handed back. A round there that passed it on to a third criterion
 * leaves it to the open point there. Anything else is left to the open point `unruledCrossPoints`
 * writes: a criterion that did not fail cannot pass with it.
 * `failed` says which criteria fail in the evaluation, also by the answer of a person.
 */
export function strandedFindings(verdicts: Map<string, PassingVerdicts>, records: MeasuredRecords, failed: (criterion: string) => boolean): StrandedFinding[] {
  const result: StrandedFinding[] = [];
  for (const [from, rounds] of [...verdicts.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const judge = rounds.a;
    const final = rounds.final;
    if (!judge || !final?.verification) continue;
    for (const check of Array.isArray(final.verification.findings) ? final.verification.findings : []) {
      if (check?.dropped !== "wrongCriterion" || typeof check.belongsTo !== "string" || check.belongsTo === from) continue;
      const to = check.belongsTo;
      const finding = judge.findings.find((entry, position) => (entry.key ?? `F${position + 1}`) === check.key);
      if (!finding) continue;
      const evidence = Array.isArray(check.evidence) ? check.evidence : [];
      const places = placesAsCandidates(finding, to, evidence);
      // The verdict that counts here has it after all (a finishing round found it again): it is a finding here already.
      if (sameFinding(places, (rounds.finish ?? final).findings, records)) continue;
      const there = verdicts.get(to);
      const counting = there?.finish ?? there?.final ?? null;
      // Taken over there: the verdict that counts has the same finding.
      if (counting && sameFinding(places, counting.findings, records)) continue;
      // The candidates that carried it: the same place, or an entry the verifier wrote on its own observations of the move.
      // Only when nothing matches, and the verifier passed on one candidate to that criterion, is that one taken. Never
      // the other candidates at once: a ruling on another defect on another page is no decision on this one.
      const passed = passedOn(verdicts, to, ["a", "final", "finish"], records).filter((entry) => entry.source === from);
      const matching = passed.filter((entry) => places.some((place) => sameCandidate(entry.cross, place, records)) || (Array.isArray(entry.cross.evidence) && entry.cross.evidence.some((ref) => evidence.includes(ref))));
      const byVerifier = passed.filter((entry) => entry.candidate.id.startsWith("XV"));
      const carriers = (matching.length > 0 ? matching : byVerifier.length === 1 ? byVerifier : []).map((entry) => entry.candidate.id);
      const rulings = [there?.final, there?.finish].flatMap((verdict) => verdict?.candidates ?? []).filter((ruling) => carriers.includes(ruling.id));
      if (rulings.some((ruling) => ruling.ruling === "finding" || ruling.ruling === "noIssue")) continue;
      // A round of the criterion it was found at that ruled on the same defect handed back to it: that round decided.
      const returned = passedOn(verdicts, from, ["a", "final", "finish"], records).filter((entry) => entry.source === to && places.some((place) => sameCandidate(entry.cross, { ...place, criterion: from }, records)));
      const ownRulings = [rounds.final, rounds.finish].flatMap((verdict) => verdict?.candidates ?? []).filter((ruling) => returned.some((entry) => entry.candidate.id === ruling.id));
      if (ownRulings.some((ruling) => ruling.ruling === "finding" || ruling.ruling === "noIssue")) continue;
      const { closed } = crossLoops(verdicts, to, records);
      // Passed on to a third criterion is no passing back: there it is an open point, and the finding does not stay here.
      const onward = rulings.filter((ruling) => ruling.ruling === "otherCriterion");
      if (onward.length > 0 && onward.every((ruling) => typeof ruling.criterion === "string" && ruling.criterion !== from) && !carriers.some((id) => closed.has(id))) continue;
      const declined = carriers.some((id) => closed.has(id)) || onward.length > 0;
      const move = (how: FindingMove["how"]): FindingMove => ({ from, to, key: check.key, how, reasonNl: check.reasonNl ?? "", evidence });
      if (declined) result.push({ criterion: from, finding, move: move("passedBack"), carriers });
      else if (failed(to)) result.push({ criterion: to, finding, move: move("notTaken"), carriers });
    }
  }
  return result;
}

/** Who passed a candidate on: "XV1410-01" came from the verifier of 1.4.10. */
const crossSource = (id: string): string => {
  const [, prefix = "X", digits = ""] = /^(X[VA]?)(\d+)-/.exec(id) ?? [];
  return `de ${PASSED_BY.find((entry) => entry[1] === prefix)![2]} van ${digits.slice(0, 1)}.${digits.slice(1, 2)}.${digits.slice(2)}`;
};

/**
 * What the rounds of other criteria passed on to this criterion that no verdict of it ruled on, as
 * open points. The verifier rules on every candidate it is given and the finishing round on what
 * the verifier left; a candidate that neither of them ruled on was not looked at, so the criterion
 * cannot pass. A candidate this criterion passed back closes a loop (`crossLoops`): it was looked
 * at here, and it is no open point.
 */
export function unruledCrossPoints(verdicts: Map<string, PassingVerdicts>, criterion: string, rounds: (Verdict | null | undefined)[], records: MeasuredRecords, from: readonly PassingRound[] = ["a", "final", "finish"]): string[] {
  const ruled = new Set(rounds.flatMap((verdict) => (verdict?.candidates ?? []).map((ruling) => ruling.id)));
  const { closed } = crossLoops(verdicts, criterion, records, from);
  return crossCandidates(verdicts, criterion, from, records)
    .filter((candidate) => !ruled.has(candidate.id) && !closed.has(candidate.id))
    .map((candidate) => passedOnPointNl({ fromNl: crossSource(candidate.id), page: candidate.page, where: candidate.where, id: candidate.id, noteNl: candidate.noteNl }));
}

/**
 * What a judge or verifier passed on to this criterion that the verdict it stands on did not rule
 * on, as points for its finishing round, also when the criterion was settled. None when it failed:
 * a failure it can only add to.
 */
function passedOnPoints(passing: Map<string, PassingVerdicts>, criterion: string, standing: Standing, records: MeasuredRecords): string[] {
  return standing.verdict?.outcome === "failed" && !standing.disputed?.length ? [] : unruledCrossPoints(beforeOwnFinish(passing, criterion), criterion, [standing.round === "final" ? standing.verdict : null], records, ["a", "final"]);
}

/** The verdicts without the finishing round of this criterion: whether it gets that round, and what it is given, cannot follow from what that round wrote. */
const beforeOwnFinish = (passing: Map<string, PassingVerdicts>, criterion: string): Map<string, PassingVerdicts> => new Map([...passing].map(([id, rounds]) => [id, id === criterion ? { ...rounds, finish: null } : rounds]));

/** The phases of a run that had all its judges and verifiers. */
const FINISHED_PHASES: readonly InstrumentPending["phase"][] = ["finishers", "done"];

/** The folders `tasks` writes in, kept aside so a refused call leaves the run as it was. Returns how to put them back. */
function keepTaskFiles(runDir: string): { restore: () => void; drop: () => void } {
  const kept = mkdtempSync(join(tmpdir(), "loep-tasks-"));
  const folders = ["tasks", "rondgang"].filter((name) => existsSync(join(runDir, name)));
  for (const name of folders) cpSync(join(runDir, name), join(kept, name), { recursive: true, preserveTimestamps: true });
  return {
    restore: () => {
      for (const name of folders) {
        rmSync(join(runDir, name), { recursive: true, force: true });
        cpSync(join(kept, name), join(runDir, name), { recursive: true, preserveTimestamps: true });
      }
    },
    drop: () => rmSync(kept, { recursive: true, force: true }),
  };
}

/**
 * How many criteria `--reopen` may open again by itself. A finished run costs hours of agents; a run that goes back
 * for most of its criteria is more often a step that was done again by mistake than a site that changed (#983).
 */
export const MAX_REOPENED = 10;

/**
 * What an explorer says about the site in his own words, and what a measurement counts by the way: none of it is
 * evidence for a criterion, and it stands in the dossier of every criterion. One other word in the site model opened
 * all 56 verdicts of a finished run again (#983).
 */
const NOT_EVIDENCE = new Set(["descriptionNl", "notOpenedOrNotExaminedNl", "cameUpAnywayAndClosedOnThePage"]);

const withoutProse = (value: unknown): unknown =>
  Array.isArray(value) ? value.map(withoutProse) : value !== null && typeof value === "object" ? Object.fromEntries(Object.entries(value).filter(([key]) => !NOT_EVIDENCE.has(key)).map(([key, part]) => [key, withoutProse(part)])) : value;

/** Hash of what a dossier holds as evidence: everything but the words of the explorer and the read requests the run lets through. */
export function evidenceOf(dossier: Record<string, unknown>): string {
  const { reads: _reads, siteStates, ...rest } = dossier;
  return sha256(canonicalJson({ ...rest, ...(siteStates === undefined ? {} : { siteStates: withoutProse(siteStates) }) }));
}

/** The criteria with a verdict of this round that counts, by this index. */
async function criteriaWith(runDir: string, index: InstrumentIndex, round: "judge" | "final"): Promise<string[]> {
  const observations = loadObservations(runDir);
  const found: string[] = [];
  for (const task of index.tasks) if (await instrumentVerdictIsCurrent(runDir, task, round, observations).catch(() => false)) found.push(task.criterion); // empty: a verdict that cannot be read is not current, so it is given again
  return found;
}

/**
 * Why `explore` or `check-site` should not run now, or null. Both renew what the verdicts of the run rest on, and a
 * run that lost its place starts them by mistake. After `explore --reopen` the exploration is on again until the next
 * tasks, so its agent can check the model as often as it needs (#983).
 */
export async function renewsEvidenceNl(runDir: string, step: "explore" | "check-site"): Promise<string | null> {
  if (!isInstrumentRun(runDir)) return null;
  const manifest = join(runDir, "manifest.json");
  const steps = existsSync(manifest) ? (await readJson<Manifest>(manifest)).steps : [];
  if (steps.findLastIndex((entry) => entry.command === "explore") > steps.findLastIndex((entry) => entry.command === "tasks")) return null;
  const judged = await criteriaWith(runDir, await loadInstrumentIndex(runDir), "judge");
  if (judged.length === 0) return null;
  return `deze run heeft al ${judged.length === 1 ? "een oordeel over 1 criterium" : `oordelen over ${judged.length} criteria`}. ${step} hoort bij een eerdere stap en vernieuwt het bewijs waar ze op rusten; daarna kunnen ze vervallen. Weet je niet waar de run staat, draai dan audit pending --run ${runDir} --brief en ga daar verder. Moet het onderzoek echt terug naar de verkenning, draai dan audit explore --run ${runDir} --reopen`;
}

/** Why rounds of a finished run are open again: the dossiers that changed, or else that it was not the dossier. */
function changedNl(previous: InstrumentIndex | null, tasks: InstrumentTask[]): string {
  const changed = tasks.filter((task) => previous?.tasks.find((entry) => entry.criterion === task.criterion)?.dossierSha256 !== task.dossierSha256).map((task) => task.criterion);
  return changed.length > 0 ? `het dossier van ${changed.length} ${changed.length === 1 ? "criterium" : "criteria"} veranderde (${changed.slice(0, 5).join(", ")}${changed.length > 5 ? ", ..." : ""})` : "hun opdracht of een oordeel waarop ze rusten veranderde, niet het dossier";
}

/** The one way on when a judge or verifier is open again, and what it costs: said where `--again` would only refuse. */
const REOPEN_ONLY_NL = "Verder gaan kan alleen met tasks --reopen: de werkstroom start dan voor elk van die criteria opnieuw een beoordelaar en een verifieerder";

/**
 * What a call of `tasks` would undo in a finished run: the rounds that are open again, and why. A
 * refusal costs a command; going on costs an agent for each criterion, and the workflow starts them
 * by itself.
 */
function reopensNl(previous: InstrumentIndex, pending: InstrumentPending, tasks: InstrumentTask[]): string {
  const rounds = [
    [pending.walks.length, "rondgangen", pending.walks.map((walk) => walk.pageType)],
    [pending.judges.length, "beoordelingen", pending.judges.map((judge) => judge.criterion)],
    [pending.verifiers.length, "verificaties", pending.verifiers.map((verifier) => verifier.criterion)],
  ] as const;
  const listed = rounds.filter(([count]) => count > 0).map(([count, name, ids]) => `${count} ${name} (${ids.slice(0, 5).join(", ")}${ids.length > 5 ? ", ..." : ""})`).join(" en ");
  // With a judge or verifier open again, `--again` refuses too: naming it here sent people in a circle (#599).
  const wayOn = pending.judges.length + pending.verifiers.length > 0 ? `Een nieuwe afmaakronde (tasks --again) kan dan niet, want die rust op deze oordelen. ${REOPEN_ONLY_NL}` : "Wil je alleen een nieuwe afmaakronde, gebruik dan tasks --again <criteria>. Moet de run echt terug, draai dan tasks --reopen";
  return `tasks: deze run is af, en dit zou ${listed} opnieuw openzetten: ${changedNl(previous, tasks)}. Er is niets gewijzigd. ${wayOn}`;
}

/**
 * Write the task files of the phase the run is in. Safe to run again at any time: what it
 * writes follows from the run, so a second call changes nothing unless walks or verdicts came in.
 * A finished run does not go back by itself: a call that would open a round before the finishing
 * round again, or an `--again` that cannot go on, leaves everything as it was and says why.
 */
export async function instrumentTasks(runDir: string, options: TaskOptions = {}): Promise<{ walks: number; judges: number; verifiers: number; finishers: number; reopened?: string[] }> {
  // The tasks are written into the run, and their agents measure there: on a sealed run that breaks the seal.
  refuseUnderSeal(join(runDir, "tasks"));
  const previous = isInstrumentRun(runDir) ? await loadInstrumentIndex(runDir) : null;
  // The run is read once: `pending` needs it for the sweep, and `writeTasks` for the tasks. A run that collect left
  // half-written gets the sweep message here; any other read error goes on as it came (#765).
  let loadFailure: unknown = null;
  const run = options.run ?? (await loadRun(runDir).catch((error: unknown) => { loadFailure = error; return null; }));
  // Half-written by collect: there is nothing to judge yet, and the same message as `pending` says why (#765).
  if (!run && existsSync(join(runDir, "pages"))) {
    const sweepNl = unreadableSweepNl(loadFailure);
    if (sweepNl) throw new Error(sweepNl);
    throw loadFailure;
  }
  const withRun = run ? { ...options, run } : options;
  const finished = Boolean(previous?.finishDecided) && FINISHED_PHASES.includes((await instrumentPending(runDir, run ? { run } : {})).phase);
  if (!finished && (options.again ?? []).length === 0) return writeTasks(runDir, withRun, previous, false);
  const reopen = options.reopen === true || options.reopenAll === true;
  const judged = finished && reopen ? await criteriaWith(runDir, previous!, "judge") : [];
  const verified = finished && reopen ? await criteriaWith(runDir, previous!, "final") : [];
  const kept = keepTaskFiles(runDir);
  try {
    const written = await writeTasks(runDir, withRun, previous, finished && !reopen);
    if (!finished || !reopen) return written;
    const index = await loadInstrumentIndex(runDir);
    const [stillJudged, stillVerified] = [await criteriaWith(runDir, index, "judge"), await criteriaWith(runDir, index, "final")];
    // While a judge is open no verifier has a task: whether its verdict lapses shows only when that judge is done.
    const lapses = (task: InstrumentTask): boolean => task.verify !== null && verified.includes(task.criterion) && !stillVerified.includes(task.criterion);
    const reopened = judged.filter((criterion) => !stillJudged.includes(criterion) || index.tasks.some((task) => task.criterion === criterion && lapses(task)));
    if (reopened.length > MAX_REOPENED && !options.reopenAll) {
      throw new Error(`tasks --reopen: dit gooit de oordelen over ${reopened.length} van de ${judged.length} beoordeelde criteria weg (${reopened.join(", ")}), want ${changedNl(previous, index.tasks)}. Dat kost uren aan agents. Er is niets gewijzigd. Is een eerdere stap per ongeluk opnieuw gedraaid, ga dan verder met evaluate: de oordelen gelden nog. Moeten ze echt allemaal opnieuw, draai dan tasks --reopen-all`);
    }
    return { ...written, reopened };
  } catch (error) {
    kept.restore();
    throw error;
  } finally {
    kept.drop();
  }
}

/** A task with the verifier and the finishing round it had, also when a judge that was open took them out of the index. */
const withRoundsBefore = (task: InstrumentTask): InstrumentTask => ({ ...task, verify: task.verify ?? task.before?.verify ?? null, finish: task.finish ?? task.before?.finish ?? null });

async function writeTasks(runDir: string, options: TaskOptions, previous: InstrumentIndex | null, keepFinished: boolean): Promise<{ walks: number; judges: number; verifiers: number; finishers: number }> {
  const startedAt = stepStart();
  const run = options.run ?? (await loadRun(runDir));
  if (!run.siteModel) throw new Error("this run has no site model; the flow with instruments needs one");
  // A sweep that still runs changes the candidates and the dossier when it writes: every verdict on the
  // evidence before it would stop counting. The gate refuses the same coverage; so does `tasks` (#765).
  const sweepNotDone = sweepIncompleteNl(run);
  if (sweepNotDone) throw new Error(`${sweepNotDone}. Een beoordeling op de metingen van nu zou vervallen zodra de veegronde iets schrijft`);
  const { procedures, missing, invalid } = loadAllProcedures();
  if (invalid.length > 0) throw new Error(`invalid procedures:\n${invalid.join("\n")}`);
  // A new finishing round is asked for by name: every criterion is checked before anything is written.
  const observations = loadObservations(runDir);
  const again = new Map<string, string[]>();
  const refused: string[] = [];
  for (const id of options.again ?? []) {
    const points = await pointsForAgain(runDir, previous, id, observations);
    if (typeof points === "string") refused.push(points);
    else again.set(id, points);
  }
  // All of them at once: whoever asked for six should not learn of the refusals one run at a time.
  if (refused.length > 0) throw new Error(refused.join("\n"));
  const only = options.only ?? previous?.only ?? [];
  for (const id of only) if (!criterionById(id)) throw new Error(`--only: "${id}" is not a success criterion`);
  const typeIds = options.pageTypes ?? previous?.walks.map((walk) => walk.pageType) ?? run.siteModel.pageTypes.map((type) => type.id);
  for (const id of typeIds) if (!run.siteModel.pageTypes.some((type) => type.id === id)) throw new Error(`--page-types: "${id}" is not a page type of the site model`);

  const absoluteRun = resolve(runDir);
  const cli = resolve(new URL("../cli.ts", import.meta.url).pathname);
  const templates = Object.fromEntries(["rondgang", "beoordeel", "verifieer", "afmaak"].map((name) => [name, readTemplate(name)])) as Record<"rondgang" | "beoordeel" | "verifieer" | "afmaak", string>;
  const base = { run: absoluteRun, cli, siteModel: join(absoluteRun, "site.json"), login: `${agentLoginNl(run.login)}${agentMailboxNl(runDir, cliCall(cli, "mail"), absoluteRun)}` };
  const readsNl = readsAllowedNl(run.reads ?? []);
  // The budget as it was set, not what is left of it: the task stays the same while agents send, and its hash with it.
  // A budget that grows with the site model is what the model gives it now: the model is fixed before the tasks are written.
  const grantBudgetNl = (grant: WriteGrant): string => {
    const max = grantMaxWrites(grant, runDir);
    const reserved = reservedWrites(grant, max);
    return `${max} verzendingen voor de hele run${spacingNl(grant.spacingSeconds ?? DEFAULT_WRITE_SPACING_SECONDS)}, gedeeld door alle agents en de veegronde${reserved > 0 ? `; ${reservedNl(reserved)}. De sessies van één criterium (beoordelaar, verifieerder, afmaker) tellen samen als één. De afmaakronde mag ook dat laatste deel gebruiken` : ""}`;
  };
  // A run with more than one grant names the budget of each, with its origins.
  const budgetNlOf = (writes: WritePermission): string => {
    const grants = grantsOf(writes);
    const budgetsNl = grants.length === 1 ? `Het budget voor versturen is ${grantBudgetNl(grants[0]!)}` : `Elke origin heeft een eigen budget voor versturen. ${grants.map((grant) => `Naar ${grantOriginsOf(grant).join(" en ")}: ${grantBudgetNl(grant)}`).join(". ")}`;
    return `. ${budgetsNl}; wat er nog over is, zegt \`session list\``;
  };
  const writesNlOf = (writes: WritePermission | null | undefined): string => `${writes ? `ja, ${writesAllowedNl(writes)}${budgetNlOf(writes)}. ${REPLAY_TASK_NL}` : `nee, ${WRITES_BLOCKED_NL}`}${readsNl ? `. Wel gaat door: ${readsNl} (in het dossier onder \`reads\`)` : ""}`;
  // A raise reaches a task when it is written, and leaves a task alone whose verdict holds (`renew`): a person raises the budget to finish what ran out, not to measure everything again.
  // An origin a person added to the declaration later goes the same way: it reaches a task that is written, and leaves a verdict that holds alone.
  const raises = run.writes?.raised?.length ?? 0;
  const extensions = run.writes?.extended?.length ?? 0;
  const writesNlFor = (part: { raises?: number; extensions?: number }): string => writesNlOf(run.writes ? writesAfterExtensions(writesAfterRaises(run.writes, part.raises ?? 0), part.extensions ?? 0) : run.writes);
  /** A part of a task as it stands so far: with the raises and extensions of the same part before, or all of them when it is new. */
  const raisesOf = (earlierPart: { raises?: number; extensions?: number } | null | undefined): { raises?: number; extensions?: number } => {
    const heard = earlierPart ? (earlierPart.raises ?? 0) : raises;
    const heardExtensions = earlierPart ? (earlierPart.extensions ?? 0) : extensions;
    return { ...(heard > 0 ? { raises: heard } : {}), ...(heardExtensions > 0 ? { extensions: heardExtensions } : {}) };
  };
  /**
   * The task was just written as it stood. Without a verdict that holds it is done again: with the
   * budget as it is now, and in a fresh session when the one it had has started.
   */
  const renew = async (part: { session: string; raises?: number; extensions?: number }, base: string, holds: () => Promise<boolean>, write: () => Promise<void>): Promise<void> => {
    const started = sessionStarted(runDir, part.session);
    if ((!started && (part.raises ?? 0) === raises && (part.extensions ?? 0) === extensions) || (await holds())) return;
    if (raises > 0) part.raises = raises;
    if (extensions > 0) part.extensions = extensions;
    if (started) part.session = nextSession(runDir, base);
    await write();
  };
  const criteriaList = CRITERIA.filter((criterion) => procedures.some((procedure) => procedure.id === criterion.id)).map((criterion) => `${criterion.id} ${criterion.titleNl}`).join("\n");
  const recipes = await readRecipes(runDir);

  // Phase 1: one walk per page type, on the page the explorer looked at.
  const walks: WalkTask[] = [];
  for (const type of run.siteModel.pageTypes.filter((entry) => typeIds.includes(entry.id))) {
    const page = run.pages.find((entry) => entry.item.url === type.representative) ?? run.pages.find((entry) => type.pages.includes(entry.item.url));
    if (!page) continue;
    const earlier = previous?.walks.find((entry) => entry.pageType === type.id);
    const session = earlier?.session ?? SESSION_BASE.walks(type.id);
    const stateLines = stateLinesFor(run, type.id, recipes);
    const walkLimits = walkBudget(BUDGETS.walk, stateLines.length);
    const basisSha256 = sha256(canonicalJson({ base, template: templates.rondgang, criteriaList, page: page.item.url, label: page.label, states: walkedStates(run, type.id, recipes) }));
    if (earlier && earlier.basisSha256 === basisSha256 && (await walkIsCurrent(runDir, earlier, observations).catch(() => false))) { // empty: a walk that cannot be read is not current, so it is done again
      walks.push(earlier);
      continue;
    }
    const walk: WalkTask = { pageType: type.id, page: page.label, prompt: TASK_FILES.walks(type.id), output: join("rondgang", `${type.id}.json`), session, maxCommands: walkLimits.commands, maxMinutes: walkLimits.minutes, basisSha256 };
    const writeWalk = async (): Promise<void> => writeFileAtomic(
      join(runDir, walk.prompt),
      fill(templates.rondgang, {
        ...base,
        workDir: await makeWorkDir(runDir, walk.session),
        workName: walk.session,
        site: siteLabel(run.inventory),
        pageType: type.id,
        pageTypeDescription: type.descriptionNl.replace(/\.$/, ""),
        page: page.label,
        url: page.item.url,
        session: walk.session,
        maxCommands: String(walk.maxCommands),
        maxMinutes: String(walk.maxMinutes),
        states: stateLines.length > 0 ? stateLines.join("\n") : NO_STATES_NL,
        idPrefix: page.label,
        criteria: criteriaList,
        output: join(absoluteRun, walk.output),
        check: cliCall(cli, "check-walk", "--run", absoluteRun, "--page-type", type.id),
      }),
    );
    await writeWalk();
    if (sessionStarted(runDir, walk.session) && !(await walkIsCurrent(runDir, walk, observations))) {
      walk.session = nextSession(runDir, SESSION_BASE.walks(type.id));
      await writeWalk();
    }
    walks.push(walk);
  }

  // Candidates of the walks that passed their check, per criterion. Routed here, by code.
  const fromWalks = new Map<string, Candidate[]>();
  // What no walk covered goes to every judge: no candidate from there says nothing about what is there.
  const notWalked: { pageType: string; page: string; notWalkedNl: string[] }[] = [];
  for (const walk of walks) {
    if (!(await walkIsCurrent(runDir, walk, observations))) {
      notWalked.push({ pageType: walk.pageType, page: walk.page, notWalkedNl: ["Van dit paginatype is geen geldige rondgang: er zijn geen kandidaten van."] });
      continue;
    }
    const list = await readJson<CandidateList>(join(runDir, walk.output));
    notWalked.push({ pageType: walk.pageType, page: walk.page, notWalkedNl: list.notWalkedNl });
    for (const candidate of list.candidates) fromWalks.set(candidate.criterion, [...(fromWalks.get(candidate.criterion) ?? []), candidate]);
  }
  const unwalkedTypes = run.siteModel.pageTypes.filter((type) => !walks.some((walk) => walk.pageType === type.id)).map((type) => type.id);
  if (unwalkedTypes.length > 0) notWalked.push({ pageType: unwalkedTypes.join(", "), page: "", notWalkedNl: ["Voor deze paginatypen is geen rondgang gedaan."] });
  await writeJson(join(runDir, NOT_WALKED), notWalked);

  // Phase 2: one judge per criterion.
  const tasks: InstrumentTask[] = [];
  const earlierVerify = new Map<string, InstrumentTask | null>();
  const coverage = new Map<string, Coverage>();
  // Besides the walks, the sweep: what code measured as a likely defect for one criterion. Found once for all criteria.
  const fromSweep = sweepCandidates(run);
  for (const procedure of procedures.filter((entry) => only.length === 0 || only.includes(entry.id))) {
    const criterion = criterionById(procedure.id)!;
    const dir = join("tasks", procedure.id);
    const dossierPath = join(dir, "dossier.json");
    const dossier = (options.buildDossier ?? buildDossier)(run, procedure);
    const earlier = previous?.tasks.find((entry) => entry.criterion === procedure.id);
    const judgeCandidates = [...(fromWalks.get(procedure.id) ?? []), ...fromSweep.filter((candidate) => candidate.criterion === procedure.id), ...dossierCandidates(run, procedure.id, dossier.evidence as Record<string, unknown>)];
    coverage.set(procedure.id, coverageOf(run, procedure));
    const basisSha256 = sha256(canonicalJson({ base, template: templates.beoordeel, procedure: procedure.sha256, evidence: evidenceOf(dossier), candidates: judgeCandidates }));
    // The verdict rests on the same evidence: it keeps its task and its dossier as they were, whatever else the run says differently now (#983).
    if (earlier && earlier.judge.basisSha256 === basisSha256 && existsSync(join(runDir, earlier.dossier)) && (await instrumentVerdictIsCurrent(runDir, earlier, "judge", observations).catch(() => false))) { // empty: a verdict that cannot be read is not current, so it is given again
      const { finish: _finish, before: _before, ...rest } = earlier;
      tasks.push({ ...rest, verify: null });
      earlierVerify.set(criterion.id, withRoundsBefore(earlier));
      continue;
    }
    const dossierSha256 = await writeJson(join(runDir, dossierPath), dossier);
    // What a part of the dossier holds too much of to show in it, such as every row of the language of the blocks.
    for (const file of sideFilesOf(dossier)) await writeJson(join(runDir, file.path), file.content);
    const judgeSession = earlier?.judge.session ?? SESSION_BASE.judges(procedure.id);
    const judgeLimits = judgeBudget(BUDGETS.judge, procedure.id, coverage.get(procedure.id)!, candidateLooks(judgeCandidates), documentLooks(dossier.evidence as Record<string, unknown>) + Math.ceil([...documentPagesToSee(dossier.evidence as Record<string, unknown>).values()].reduce((sum, pages) => sum + pages.length, 0) / PAGES_AT_ONCE));
    const judge: InstrumentTask["judge"] = { prompt: TASK_FILES.judges(procedure.id), output: join("verdicts", procedure.id, "oordeel.json"), candidates: join(dir, "kandidaten.json"), session: judgeSession, maxCommands: judgeLimits.commands, maxMinutes: judgeLimits.minutes, basisSha256, ...raisesOf(earlier?.judge) };
    await writeJson(join(runDir, judge.candidates), judgeCandidates);
    const shared = { ...base, id: criterion.id, title: criterion.titleNl, level: criterion.level, dossier: join(absoluteRun, dossierPath), dossierParts: dossierPartsNl(dossier), engineRules: engineRulesNl(dossier), gate: join(absoluteRun, "gate.json"), procedure: procedure.body };
    const writeJudge = async (): Promise<void> => writeFileAtomic(
      join(runDir, judge.prompt),
      fill(templates.beoordeel, { ...shared, writes: writesNlFor(judge), documentRulings: documentRulingsLine(dossier.evidence, judge.session, "judge"), session: judge.session, workDir: await makeWorkDir(runDir, judge.session), workName: judge.session, maxCommands: String(judge.maxCommands), maxMinutes: String(judge.maxMinutes), candidates: join(absoluteRun, judge.candidates), notWalked: join(absoluteRun, NOT_WALKED), output: join(absoluteRun, judge.output), check: cliCall(cli, "check-verdict", "--run", absoluteRun, "--criterion", criterion.id, "--round", "judge") }),
    );
    const task: InstrumentTask = { criterion: criterion.id, titleNl: criterion.titleNl, procedureVersion: procedure.version, procedureSha256: procedure.sha256, dossier: dossierPath, dossierSha256, passCommands: procedure.passCommands, ...(Object.keys(procedure.failCommands).length > 0 ? { failCommands: procedure.failCommands } : {}), decisiveCommands: procedure.decisiveCommands, recommendationRules: procedure.recommendationRules, ...(procedure.passExplains.length > 0 ? { passExplains: procedure.passExplains } : {}), judge, verify: null };
    await writeJudge();
    await renew(judge, SESSION_BASE.judges(procedure.id), () => instrumentVerdictIsCurrent(runDir, task, "judge", observations), writeJudge);
    tasks.push(task);
    earlierVerify.set(criterion.id, earlier ? withRoundsBefore(earlier) : null);
  }

  // Phase 3: a verifier per criterion, once every judge is in (or given up on).
  const judged = new Map<string, PassingVerdicts>();
  let judgesOpen = 0;
  for (const task of tasks) {
    if (await instrumentVerdictIsCurrent(runDir, task, "judge", observations)) judged.set(task.criterion, { a: await readJson<Verdict>(join(runDir, task.judge.output)) });
    else if (!skipped(runDir, task.judge.output)) judgesOpen++;
  }
  let verifiers = 0;
  if (judgesOpen === 0) {
    for (const task of tasks) {
      const verdict = judged.get(task.criterion)?.a;
      if (!verdict) continue;
      const procedure = procedures.find((entry) => entry.id === task.criterion)!;
      const criterion = criterionById(task.criterion)!;
      const dir = join("tasks", task.criterion);
      const candidates = [...(await readJson<Candidate[]>(join(runDir, task.judge.candidates))), ...crossCandidates(judged, task.criterion, ["a"], observations.records)];
      // Per candidate, not per ruling: one with rows may have several. Set aside, or not given to the judge.
      const dismissed = candidates.filter((candidate) => {
        const rulings = (verdict.candidates ?? []).filter((ruling) => ruling.id === candidate.id);
        return rulings.length === 0 || rulings.some((ruling) => ruling.ruling === "noIssue");
      }).length;
      const budget = BUDGETS.verify;
      const was = earlierVerify.get(task.criterion) ?? null;
      const basisSha256 = sha256(canonicalJson({ base, template: templates.verifieer, procedure: procedure.sha256, judge: task.judge.basisSha256 ?? null, verdict: await sha256File(join(runDir, task.judge.output)), candidates }));
      if (was?.verify && was.verify.basisSha256 === basisSha256 && (await instrumentVerdictIsCurrent(runDir, { ...task, verify: was.verify }, "final", observations).catch(() => false))) { // empty: a verdict that cannot be read is not current, so it is given again
        task.verify = was.verify;
        verifiers++;
        continue;
      }
      const maxCommands = budget.base + budget.perFinding * verdict.findings.length + budget.perDismissedCandidate * Math.max(0, dismissed) + (verdict.outcome === "failed" ? 0 : budget.afterPass);
      // What there is to reproduce is the floor; what the criterion used before and the size of the site come on top.
      const verifyLimits = verifyBudget({ commands: maxCommands, minutes: budget.minutes }, task.criterion, coverage.get(task.criterion)!, documentLooks(evidenceOfFile(runDir, task.dossier)));
      const verify: NonNullable<InstrumentTask["verify"]> = { prompt: TASK_FILES.verifiers(task.criterion), output: join("verdicts", task.criterion, "final.json"), candidates: join(dir, "kandidaten-verificatie.json"), session: was?.verify?.session ?? SESSION_BASE.verifiers(task.criterion), maxCommands: verifyLimits.commands, maxMinutes: verifyLimits.minutes, basisSha256, ...raisesOf(was?.verify) };
      await writeJson(join(runDir, verify.candidates), candidates);
      const writeVerify = async (): Promise<void> => writeFileAtomic(
        join(runDir, verify.prompt),
        fill(templates.verifieer, {
          ...base,
          workDir: await makeWorkDir(runDir, verify.session),
          workName: verify.session,
          id: criterion.id,
          title: criterion.titleNl,
          level: criterion.level,
          dossier: join(absoluteRun, task.dossier),
          dossierParts: dossierPartsOfFile(runDir, task.dossier),
          engineRules: engineRulesOfFile(runDir, task.dossier),
          documentRulings: documentRulingsLine(evidenceOfFile(runDir, task.dossier), verify.session, "final"),
          writes: writesNlFor(verify),
          procedure: procedure.body,
          session: verify.session,
          maxCommands: String(verify.maxCommands),
          maxMinutes: String(verify.maxMinutes),
          verdict: join(absoluteRun, task.judge.output),
          candidates: join(absoluteRun, verify.candidates),
          output: join(absoluteRun, verify.output),
          check: cliCall(cli, "check-verdict", "--run", absoluteRun, "--criterion", criterion.id, "--round", "final"),
        }),
      );
      task.verify = verify;
      await writeVerify();
      await renew(verify, SESSION_BASE.verifiers(task.criterion), () => instrumentVerdictIsCurrent(runDir, task, "final", observations), writeVerify);
      verifiers++;
    }
  }

  // Phase 4: a finishing round per criterion the evaluation itself left open, once every verifier is in (or given up on).
  let verifiersOpen = 0;
  if (judgesOpen === 0) {
    for (const task of tasks) if (task.verify && !(await instrumentVerdictIsCurrent(runDir, task, "final", observations)) && !skipped(runDir, task.verify.output)) verifiersOpen++;
  }
  const finishDecided = judgesOpen === 0 && verifiersOpen === 0;
  // Said here in full, with the cause: a pointer to `tasks` without `--again` led back to this refusal (#599).
  if (again.size > 0 && !finishDecided) {
    const open = judgesOpen > 0 ? `${judgesOpen} ${judgesOpen === 1 ? "beoordeling staat" : "beoordelingen staan"}` : `${verifiersOpen} ${verifiersOpen === 1 ? "verificatie staat" : "verificaties staan"}`;
    throw new Error(`--again: de afmaakronde is niet aan de beurt, want ${open} weer open: ${changedNl(previous, tasks)}. Er is niets gewijzigd. Een afmaakronde rust op die oordelen. ${REOPEN_ONLY_NL}`);
  }
  let finishers = 0;
  if (finishDecided) {
    const budgetLeft = sendingBudgetLeft(runDir);
    const exempt = exemptDocumentsOf(runDir);
    // What every round passed on to another criterion. The finishing round comes after every verifier, so it gets what they passed on;
    // what another finishing round passed on reaches only a round that runs again (`--again`), since they run side by side.
    const passing = await passingOf(runDir, tasks.map((task) => ({ ...task, ...(again.has(task.criterion) ? {} : { finish: earlierVerify.get(task.criterion)?.finish }) })), observations);
    // What the finishing rounds had passed on before any of them is set aside below: two rounds asked for at once each get what the other passed on.
    const atHand = again.size === 0 ? passing : await passingOf(runDir, tasks.map((task) => ({ ...task, finish: earlierVerify.get(task.criterion)?.finish })), observations);
    const handedTo = (criterion: string): Candidate[] => {
      const verdicts = beforeOwnFinish(atHand, criterion);
      const { closed } = crossLoops(verdicts, criterion, observations.records, ["finish"]);
      return crossCandidates(verdicts, criterion, ["finish"], observations.records).filter((candidate) => !closed.has(candidate.id));
    };
    for (const task of tasks) {
      const standing = await standingVerdict(runDir, task, observations);
      const was = earlierVerify.get(task.criterion) ?? null;
      // A round that ran again keeps the points it was given, and the verdicts before it stay where they were set aside.
      let earlierRounds = was?.finish?.earlier ?? [];
      let ranAgain = Boolean(was?.finish && (was.finish.again || earlierRounds.length > 0));
      const missed = missedBy(runDir, task, standing);
      // A finisher written before, while there was budget, keeps its round when the budget ran out since.
      let points = ranAgain ? was!.finish!.points : pointsToFinish(standing, missed, budgetLeft || Boolean(was?.finish), exempt);
      const unruled = passedOnPoints(passing, task.criterion, standing, observations.records);
      if (!ranAgain && unruled.length > 0) points = [...(points ?? standing.verdict?.missingNl ?? []), ...unruled];
      if (again.has(task.criterion)) {
        if (was?.finish) earlierRounds = [...earlierRounds, ...setFinishAside(runDir, was.finish)];
        points = again.get(task.criterion)!;
        ranAgain = true;
      }
      if (!points) continue;
      const procedure = procedures.find((entry) => entry.id === task.criterion)!;
      const criterion = criterionById(task.criterion)!;
      const dir = join("tasks", task.criterion);
      // What the verifier ruled on with an observation of its own is settled; what it left open, and everything nobody verified, is for this round.
      const listed = await readJson<Candidate[]>(join(runDir, (task.verify ?? task.judge).candidates));
      // Nobody else was given what verifiers passed on, nor without a verifier what judges did: this round is, and when it runs again also what other finishing rounds passed on.
      // Not what closes a loop: this criterion passed it back, so it was looked at here already.
      const from: PassingRound[] = ["a", "final"];
      const { closed } = crossLoops(beforeOwnFinish(passing, task.criterion), task.criterion, observations.records, from);
      const handed = !ranAgain ? [] : again.has(task.criterion) ? handedTo(task.criterion) : (was?.finish?.handed ?? handedTo(task.criterion));
      const given = [...crossCandidates(passing, task.criterion, from, observations.records).filter((candidate) => !closed.has(candidate.id)), ...handed];
      const all = [...listed, ...given.filter((candidate) => !listed.some((entry) => entry.id === candidate.id))];
      const ruled = new Set(standing.round === "final" ? (standing.verdict!.candidates ?? []).filter((ruling, _, rulings) => !rulings.some((other) => other.id === ruling.id && other.ruling === "open")).map((ruling) => ruling.id) : []);
      const finishCandidates = all.filter((candidate) => !ruled.has(candidate.id));
      const basisSha256 = sha256(canonicalJson({ base, template: templates.afmaak, procedure: procedure.sha256, judge: task.judge.basisSha256 ?? null, points, earlierRounds, candidates: finishCandidates }));
      if (was?.finish && !again.has(task.criterion) && was.finish.basisSha256 === basisSha256 && (await instrumentVerdictIsCurrent(runDir, { ...task, finish: was.finish }, "finish", observations).catch(() => false))) { // empty: a verdict that cannot be read is not current, so it is given again
        task.finish = was.finish;
        finishers++;
        continue;
      }
      const finishLimits = finishBudget(BUDGETS.finish, { commands: task.judge.maxCommands, minutes: task.judge.maxMinutes }, BUDGETS.judge);
      const finish: NonNullable<InstrumentTask["finish"]> = { prompt: TASK_FILES.finishers(task.criterion), output: join("verdicts", task.criterion, "afmaak.json"), candidates: join(dir, "kandidaten-afmaak.json"), session: was?.finish?.session ?? SESSION_BASE.finishers(task.criterion), maxCommands: finishLimits.commands, maxMinutes: finishLimits.minutes, basisSha256, points, ...(earlierRounds.length > 0 ? { earlier: earlierRounds } : {}), ...(ranAgain ? { again: true as const, handed } : {}), ...raisesOf(was?.finish) };
      await writeJson(join(runDir, finish.candidates), finishCandidates);
      const standingNl =
        standing.round === "final"
          ? `Het eindoordeel van de verifieerder: \`${join(absoluteRun, task.verify!.output)}\`. Het oordeel van de beoordelaar daarvoor: \`${join(absoluteRun, task.judge.output)}\`.`
          : standing.round === "judge"
            ? `Het oordeel van de beoordelaar: \`${join(absoluteRun, task.judge.output)}\`. Een verifieerder heeft het niet gecontroleerd: neem er niets uit over zonder het zelf te meten.`
            : missed === "storing"
              ? "Er is geen eerder oordeel: de beoordeling is door een storing van het model niet gedaan. Je begint bij de procedure en het dossier."
              : "Er is geen eerder oordeel: de beoordeling leverde geen geldig resultaat. Je begint bij de procedure en het dossier.";
      // A round that runs again starts from the verdict of the round before it, which stays in the run.
      const earlierNl =
        earlierRounds.length > 0
          ? points.every((point) => passedOnPlace(point) !== null)
            ? `Er was al een afmaakronde. Haar oordeel blijft bewaard: \`${join(absoluteRun, earlierRounds.at(-1)!)}\`. Sindsdien gaf een ander criterium nog iets door: dat zijn de punten hierboven. Beslis daarover; wat die ronde al vaststelde, hoef je niet over te doen. ${standingNl}`
            : `Een eerdere afmaakronde liet dit criterium open. Haar oordeel blijft bewaard: \`${join(absoluteRun, earlierRounds.at(-1)!)}\`. De punten hierboven komen daaruit. Ze bleven open omdat een deel van de site niet bereikbaar was of een instrument niet werkte. Open dat deel eerst opnieuw: laadt het nu, of werkt het instrument nu, meet dan wat ontbrak. Laadt het nog steeds niet, dan blijft het punt open, met jouw eigen poging in \`finish.attempts\`. ${standingNl}`
          : standingNl;
      const writeFinish = async (): Promise<void> => writeFileAtomic(
        join(runDir, finish.prompt),
        fill(templates.afmaak, {
          ...base,
          workDir: await makeWorkDir(runDir, finish.session),
          workName: finish.session,
          id: criterion.id,
          title: criterion.titleNl,
          level: criterion.level,
          dossier: join(absoluteRun, task.dossier),
          dossierParts: dossierPartsOfFile(runDir, task.dossier),
          engineRules: engineRulesOfFile(runDir, task.dossier),
          documentRulings: documentRulingsLine(evidenceOfFile(runDir, task.dossier), finish.session, "finish"),
          writes: writesNlFor(finish),
          procedure: procedure.body,
          session: finish.session,
          maxCommands: String(finish.maxCommands),
          maxMinutes: String(finish.maxMinutes),
          points: points.map((point, position) => `${position + 1}. ${point.replace(/\s+/g, " ").trim()}`).join("\n"),
          pointCount: String(points.length),
          reason: !ranAgain && standing.disputed?.length ? DISPUTE_REASON_NL : finishReasonNl(standing.verdict?.outcome),
          earlier: earlierNl,
          candidates: join(absoluteRun, finish.candidates),
          notWalked: join(absoluteRun, NOT_WALKED),
          output: join(absoluteRun, finish.output),
          check: cliCall(cli, "check-verdict", "--run", absoluteRun, "--criterion", criterion.id, "--round", "finish"),
        }),
      );
      task.finish = finish;
      await writeFinish();
      await renew(finish, SESSION_BASE.finishers(task.criterion), () => instrumentVerdictIsCurrent(runDir, task, "finish", observations), writeFinish);
      finishers++;
    }
  }

  // The attempts stay with the run; a finishing round that runs again starts counting anew, and so do its sessions (#751).
  const attempts = { ...(previous?.attempts ?? {}) };
  const attemptsFrom = { ...(previous?.attemptsFrom ?? {}) };
  for (const id of again.keys()) {
    delete attempts[`finishers:${id}`];
    attemptsFrom[`finishers:${id}`] = new Date().toISOString();
  }
  if (!finishDecided) {
    for (const task of tasks) {
      const was = earlierVerify.get(task.criterion);
      if (was?.verify || was?.finish) task.before = { verify: was.verify, ...(was.finish ? { finish: was.finish } : {}) };
    }
  }
  const index: InstrumentIndex = { flow: INSTRUMENT_FLOW, templates: Object.fromEntries(Object.entries(templates).map(([name, text]) => [name, sha256(text)])), withoutProcedure: missing, only, walks, tasks, finishDecided, ...(Object.keys(attempts).length > 0 ? { attempts } : {}), ...(Object.keys(attemptsFrom).length > 0 ? { attemptsFrom } : {}) };
  await writeJson(join(runDir, INDEX), index);
  if (keepFinished) {
    const now = await instrumentPending(runDir, { run });
    if (!FINISHED_PHASES.includes(now.phase)) throw new Error(reopensNl(previous!, now, tasks));
  }
  await writeManifest(runDir, { command: "tasks", startedAt, flow: INSTRUMENT_FLOW, walks: walks.length, criteria: tasks.length, verifiers, finishers, withoutProcedure: missing.length });
  return { walks: walks.length, judges: tasks.length, verifiers, finishers };
}

export interface InstrumentPending {
  flow: typeof INSTRUMENT_FLOW;
  /** The first phase with work left; run `tasks` again when a phase is finished. Each list is longest expected first (walks by the size of the task file, the others by the size of their candidates file), equal sizes in the order of the index. */
  phase: "walks" | "judges" | "verifiers" | "finishers" | "done";
  /**
   * Each task with `attempts`: how often an agent came back from it without a result that holds (see `InstrumentIndex.attempts`).
   * `sessionNl` is there when the session before `session` has no time left, as after a pause of the workflow (#359).
   * `stalled` is the number of sessions that did work and stopped without a result and count as an attempt (#751);
   * `stalledNl` says how many sessions stopped that way, also when none of them counts yet.
   */
  walks: { pageType: string; task: string; session: string; attempts: number; stalled?: number; stalledNl?: string; sessionNl?: string }[];
  judges: { criterion: string; task: string; session: string; attempts: number; stalled?: number; stalledNl?: string; sessionNl?: string }[];
  verifiers: { criterion: string; task: string; session: string; attempts: number; stalled?: number; stalledNl?: string; sessionNl?: string }[];
  /** The finishing round: one task per criterion the evaluation itself left open. Empty when there is none. */
  finishers: { criterion: string; task: string; session: string; attempts: number; stalled?: number; stalledNl?: string; sessionNl?: string }[];
  /** Given up on with `skip`: no walk, or no verdict, will come. */
  skipped: string[];
  /** The site has an outage now (`blockades.json`): no agent starts until it answers. Absent when it answers. */
  siteOutage?: string;
  /** The site refuses the run with 401 or 403 (`blockades.json`): no agent starts until it allows again. Absent when it allows. */
  siteRefusal?: string;
  /** loep gave up on an origin that keeps refusing after every pause (`blockades.json`): the run cannot go on there. Absent while loep still waits for the site. */
  siteGivenUp?: string;
  /** The site asked for less traffic and its pause is not over yet (`blockades.json`): no agent starts until then. Absent when there is no such pause. */
  sitePause?: string;
  /** The login session of the run ran out (`blockades.json`): no agent starts until a person logged in again. Absent while it holds, in a run without a login, and once nothing is left to measure. */
  loginExpired?: string;
  /** The budget for sending is about to run out, or on this machine without a share kept: has run out. Whoever leads asks the person whether it may be raised (`writes`). */
  sendingLow?: string;
  /** The sweep of this round is not complete: no agent may start, because what it writes changes the candidates and the dossier (#765). */
  sweepIncomplete?: string;
  /** An agent of an open task wrote that it could not see the images (`imagesNotSeenNl`): no agent starts until a person chose another model (#800). */
  imagesNotSeen?: string;
  /** Once the run is done and the site answers again after an outage or a pause it asked for: the criteria whose counting verdict rests on a measurement from before that, open with a point "niet bereikbaar". `tasks --again` gives each a new finishing round. Absent when there is none. */
  again?: string[];
  noteNl: string;
}

/**
 * What the workflow asks of `pending`: per phase the ids of the open tasks and their attempts, and no
 * paths, so the agent that reads it out has nothing long to copy. The workflow derives each path from
 * its id, as `TASK_FILES` does.
 */
export function briefPending(pending: InstrumentPending): { phase: InstrumentPending["phase"]; siteOutage?: string; siteRefusal?: string; siteGivenUp?: string; sitePause?: string; loginExpired?: string; sendingLow?: string; sweepIncomplete?: string; imagesNotSeen?: string; again?: string[] } & Record<Phase, { id: string; attempts: number; stalled?: number }[]> {
  const brief = (list: { pageType?: string; criterion?: string; attempts: number; stalled?: number }[]): { id: string; attempts: number; stalled?: number }[] =>
    list.map((entry) => ({ id: entry.pageType ?? entry.criterion!, attempts: entry.attempts, ...(entry.stalled ? { stalled: entry.stalled } : {}) }));
  return { phase: pending.phase, walks: brief(pending.walks), judges: brief(pending.judges), verifiers: brief(pending.verifiers), finishers: brief(pending.finishers), ...(pending.siteOutage ? { siteOutage: pending.siteOutage } : {}), ...(pending.siteRefusal ? { siteRefusal: pending.siteRefusal } : {}), ...(pending.siteGivenUp ? { siteGivenUp: pending.siteGivenUp } : {}), ...(pending.sitePause ? { sitePause: pending.sitePause } : {}), ...(pending.loginExpired ? { loginExpired: pending.loginExpired } : {}), ...(pending.again ? { again: pending.again } : {}), ...(pending.sendingLow ? { sendingLow: pending.sendingLow } : {}), ...(pending.sweepIncomplete ? { sweepIncomplete: pending.sweepIncomplete } : {}), ...(pending.imagesNotSeen ? { imagesNotSeen: pending.imagesNotSeen } : {}) };
}

/**
 * The criteria a new finishing round can measure now that the site is back: the verdict that counts is
 * open with a point "niet bereikbaar", and what it measured is from before the site answered again or
 * before a pause it asked for was over, and `tasks --again` would take it. A verdict whose measurement
 * came after that is not asked for again. Nothing is asked for while a pause still runs, nor when an
 * origin is refused for the rest of the run: a round started then is turned away page by page.
 */
async function againAfterOutage(runDir: string, index: InstrumentIndex, observations: ReturnType<typeof loadObservations>, waiting: boolean): Promise<string[]> {
  // A pause or an outage that still runs: `pending` says so, and no round starts.
  if (waiting) return [];
  // A login that ran out is no site that did not answer: no point "niet bereikbaar" rests on it, so it neither gives nor holds back a round.
  const entries = readBlockades(runDir).filter((entry) => entry.reason !== "login");
  // An origin the run may ask nothing for the rest of it gives no round either; a pause that is over does not hold it back.
  if (entries.some((entry) => !entry.back && endOf(entry) === null)) return [];
  const back = Math.max(
    ...entries.map((entry) => {
      if (entry.back) return Date.parse(entry.back);
      // A 429 pauses the site instead of ending the run (#749): what did not load during the pause is measured again once it is over.
      return entry.reason === "429" && entry.until !== null ? Date.parse(entry.until) : Number.NEGATIVE_INFINITY;
    }),
  );
  if (!Number.isFinite(back)) return [];
  const ids: string[] = [];
  for (const task of index.tasks) {
    const counting = await countingOf(runDir, task, observations);
    if (counting?.verdict.outcome !== "cantTell" || !(counting.verdict.missingNl ?? []).some((point) => openPoint(point).kind?.prefix === UNREACHABLE)) continue;
    // When the measurement happened, not when the verdict about it was written: an agent that was refused during a
    // short pause writes its verdict after it, and that stamp says nothing about what it measured (#749, review).
    // The moment is that of the attempts at the part that did not load; a later look elsewhere in the same verdict
    // would push it past the pause and lose the round, and the attempts are where the open point rests.
    const cited = (counting.verdict.observations ?? []).flatMap((entry) => entry.evidence);
    const attempts = [...(counting.verdict.finish?.attempts ?? []), ...(counting.verdict.finish?.points ?? [])].flatMap((entry) => entry.evidence);
    const timesOf = (refs: string[]): number[] => refs.map((ref) => Date.parse(observations.records.get(ref)?.time ?? "")).filter(Number.isFinite);
    const measured = timesOf(attempts);
    const measuredAt = Math.max(...(measured.length > 0 ? measured : timesOf(cited)));
    const stamp = Number.isFinite(measuredAt) ? measuredAt : Date.parse((await readJson<{ stampedAt?: string }>(join(runDir, stampOf(partOf(task, counting.round)!.output))).catch(() => null))?.stampedAt ?? "");
    if (!Number.isFinite(stamp) || stamp >= back) continue;
    if (Array.isArray(await pointsForAgain(runDir, index, task.criterion, observations))) ids.push(task.criterion);
  }
  return ids;
}

/**
 * The criteria another finishing round passed something on to that none of their verdicts ruled
 * on: the finishing rounds run side by side, so that reaches no round by itself (#302 keeps it from
 * going back and forth). A criterion that failed needs nothing more; `tasks --again` takes the rest.
 */
async function againForHandover(runDir: string, index: InstrumentIndex, observations: ReturnType<typeof loadObservations>): Promise<string[]> {
  const passing = await passingOf(runDir, index.tasks, observations);
  const ids: string[] = [];
  for (const task of index.tasks) {
    const own = passing.get(task.criterion);
    if (unruledCrossPoints(passing, task.criterion, [own?.final, own?.finish], observations.records, ["finish"]).length === 0) continue;
    if (Array.isArray(await pointsForAgain(runDir, index, task.criterion, observations))) ids.push(task.criterion);
  }
  return ids;
}

const sizeOf = (path: string): number => {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
};

/** Largest weight first, equal weights in their given order; the pool takes tasks in list order, so the long ones start first. */
export function longestFirst<T>(items: T[], weight: (item: T) => number): T[] {
  return items
    .map((item, position) => ({ item, position, weight: weight(item) }))
    .sort((a, b) => b.weight - a.weight || a.position - b.position)
    .map((entry) => entry.item);
}

/** The message `tasks` and `pending` give while collect left the run half-written: the sweep still has to finish (#765). */
const UNREADABLE_SWEEP_NL = "de veegronde van deze ronde is nog niet af: de metingen zijn nog niet te lezen. Draai sweep opnieuw en daarna tasks";

/**
 * Whether a run that cannot be read is one that collect is still writing, or a file that is broken in another way.
 * A missing probe or a folder under `pages` is the sweep that has not finished; a corrupt inventory or sample is not.
 */
function unreadableSweepNl(error: unknown): string | null {
  const message = error instanceof Error ? error.message : String(error);
  if (/no collected evidence for /.test(message)) return UNREADABLE_SWEEP_NL;
  if (/ENOENT/.test(message) && /[\\/]pages[\\/]/.test(message)) return UNREADABLE_SWEEP_NL;
  return null;
}

/** What is still to do, per phase. A verdict whose stamp no longer matches dossier, procedure, prompt, candidates or cited observations counts as not there. */
export async function instrumentPending(runDir: string, options: { run?: RunData | null } = {}): Promise<InstrumentPending> {
  const index = await loadInstrumentIndex(runDir);
  const observations = loadObservations(runDir);
  // A sweep that is not complete writes candidates and the dossier when it goes on: no agent may start before it is (#765).
  // A run built by hand has no `pages` folder and no sweep to wait for. A run mid-collect cannot even be read: that is a
  // sweep still to finish, not a reason to fail before the agent starts.
  let sweepNl: string | null = null;
  if (options.run) sweepNl = sweepIncompleteNl(options.run);
  else if (options.run === undefined && existsSync(join(runDir, "pages"))) {
    try {
      sweepNl = sweepIncompleteNl(await loadRun(runDir));
    } catch (error) {
      sweepNl = unreadableSweepNl(error);
      if (!sweepNl) throw error;
    }
  }
  // The refusal first: after a new login it asks the site once, also for an origin it had given up on,
  // and that answer decides whether the origin still counts as given up.
  const siteRefusal = await siteRefusalNl(runDir);
  const siteGivenUp = siteGivenUpNl(runDir);
  const siteOutage = siteGivenUp || siteRefusal ? null : await siteOutageNl(runDir);
  const sitePause = siteGivenUp || siteRefusal || siteOutage ? null : sitePauseNl(runDir);
  // Asked only when an agent would start, and never while the site itself is not asked anything.
  const loginNl = async (): Promise<string | null> => (siteGivenUp || siteRefusal || siteOutage || sitePause ? null : loginExpiredNl(runDir));
  if (sweepNl) {
    const loginExpired = await loginNl();
    return {
      flow: INSTRUMENT_FLOW,
      phase: "walks",
      walks: [],
      judges: [],
      verifiers: [],
      finishers: [],
      skipped: [],
      ...(siteRefusal ? { siteRefusal } : siteOutage ? { siteOutage } : sitePause ? { sitePause } : loginExpired ? { loginExpired } : {}),
      sweepIncomplete: sweepNl,
      noteNl: `${sweepNl}. Start de werkstroom opnieuw als de veegronde klaar is`,
    };
  }
  const absolute = (path: string): string => join(resolve(runDir), path);
  const attempts = (phase: Phase, id: string): number => index.attempts?.[`${phase}:${id}`] ?? 0;
  // How often an agent came back, what became of a session that has no time left, and the sessions that did work without a result.
  const open = (phase: Phase, id: string, session: string): { session: string; attempts: number; stalled?: number; stalledNl?: string; sessionNl?: string } => {
    const sessionNl = spentSessionNl(runDir, phase, id, session);
    const count = attempts(phase, id);
    const stalled = stalledSessions(runDir, phase, id, session, count, index.attemptsFrom?.[`${phase}:${id}`]);
    return {
      session,
      attempts: count,
      ...(stalled.counted > 0 ? { stalled: stalled.counted } : {}),
      ...(stalled.stopped > 0 ? { stalledNl: stalledNl(stalled.stopped, stalled.counted) } : {}),
      ...(sessionNl ? { sessionNl } : {}),
    };
  };
  const given: string[] = [];
  // Open tasks whose agent wrote that it could not see the images: the run waits for a person (#800).
  const notSeen: { taskNl: string; path: string; text: string }[] = [];
  const blind = (taskNl: string, output: string): void => {
    const text = imagesNotSeenIn(absolute(output));
    if (text !== null) notSeen.push({ taskNl, path: absolute(output), text });
  };
  const walks: InstrumentPending["walks"] = [];
  for (const walk of index.walks) {
    if (await walkIsCurrent(runDir, walk, observations)) continue;
    if (skipped(runDir, walk.output)) given.push(`rondgang ${walk.pageType}`);
    else {
      walks.push({ pageType: walk.pageType, task: absolute(walk.prompt), ...open("walks", walk.pageType, walk.session) });
      blind(`rondgang ${walk.pageType}`, walk.output);
    }
  }
  const judges: InstrumentPending["judges"] = [];
  const verifiers: InstrumentPending["verifiers"] = [];
  const candidatesOf = new Map<string, string>();
  let verifierTasksMissing = false;
  for (const task of index.tasks) {
    if (!(await instrumentVerdictIsCurrent(runDir, task, "judge", observations))) {
      if (skipped(runDir, task.judge.output)) given.push(`beoordeling ${task.criterion}`);
      else {
        judges.push({ criterion: task.criterion, task: absolute(task.judge.prompt), ...open("judges", task.criterion, task.judge.session) });
        blind(`beoordeling ${task.criterion}`, task.judge.output);
        candidatesOf.set(`judge ${task.criterion}`, absolute(task.judge.candidates));
      }
      continue;
    }
    if (!task.verify) verifierTasksMissing = true;
    else if (!(await instrumentVerdictIsCurrent(runDir, task, "final", observations))) {
      if (skipped(runDir, task.verify.output)) given.push(`verificatie ${task.criterion}`);
      else {
        verifiers.push({ criterion: task.criterion, task: absolute(task.verify.prompt), ...open("verifiers", task.criterion, task.verify.session) });
        blind(`verificatie ${task.criterion}`, task.verify.output);
        candidatesOf.set(`verify ${task.criterion}`, absolute(task.verify.candidates));
      }
    }
  }
  // The finishing round is decided only when nothing before it is open: until then a verdict can still come that needs none.
  const finishers: InstrumentPending["finishers"] = [];
  let finisherTasksMissing = false;
  if (walks.length + judges.length + verifiers.length === 0 && !verifierTasksMissing) {
    const passing = await passingOf(runDir, index.tasks.map((task) => ({ ...task, finish: null })), observations);
    // A finisher written while there was budget stays open once the budget runs out: it then writes that down itself.
    const budgetLeft = sendingBudgetLeft(runDir);
    const exempt = exemptDocumentsOf(runDir);
    for (const task of index.tasks) {
      // A round that was asked for again is open until its verdict comes, whatever the verdicts before it say.
      const standing = await standingVerdict(runDir, task, observations);
      if (!task.finish?.earlier?.length && !task.finish?.again && !pointsToFinish(standing, null, budgetLeft || Boolean(task.finish), exempt) && passedOnPoints(passing, task.criterion, standing, observations.records).length === 0) continue;
      if (!task.finish) finisherTasksMissing = true;
      else if (!(await instrumentVerdictIsCurrent(runDir, task, "finish", observations))) {
        if (skipped(runDir, task.finish.output)) given.push(`afmaakronde ${task.criterion}`);
        else {
          finishers.push({ criterion: task.criterion, task: absolute(task.finish.prompt), ...open("finishers", task.criterion, task.finish.session) });
          blind(`afmaakronde ${task.criterion}`, task.finish.output);
          candidatesOf.set(`finish ${task.criterion}`, absolute(task.finish.candidates));
        }
      }
    }
  }
  const phase = walks.length > 0 ? "walks" : judges.length > 0 ? "judges" : verifiers.length > 0 || verifierTasksMissing ? "verifiers" : finishers.length > 0 || finisherTasksMissing ? "finishers" : "done";
  const noteNl =
    phase === "walks"
      ? "Start per paginatype één agent met het opdrachtbestand. Draai daarna `tasks` opnieuw: dan komen de kandidaten bij de criteria."
      : phase === "judges"
        ? "Start per criterium één agent met het opdrachtbestand. Draai daarna `tasks` opnieuw: dan worden de opdrachten voor de verificatie geschreven."
        : phase === "verifiers"
          ? verifierTasksMissing
            ? "Alle beoordelingen zijn binnen. Draai `tasks` om de opdrachten voor de verificatie te schrijven."
            : "Start per criterium één agent met het opdrachtbestand voor de verificatie. Draai daarna `tasks` opnieuw: blijft een criterium open door het onderzoek zelf, dan komt er een opdracht voor de afmaakronde."
          : phase === "finishers"
            ? finisherTasksMissing
              ? "Alle verificaties zijn binnen en er zijn criteria die door het onderzoek zelf open bleven. Draai `tasks` om de opdrachten voor de afmaakronde te schrijven."
              : "Start per criterium één agent met het opdrachtbestand voor de afmaakronde: die meet wat ontbrak en komt tot een oordeel."
            : "Alles is beoordeeld en geverifieerd, en geen opdracht staat nog open. Ga door met `evaluate`: dat meldt welke punten niet zijn vastgesteld, ook binnen een afgekeurd criterium.";
  const bySize = <T extends { criterion: string }>(list: T[], round: string): T[] => longestFirst(list, (entry) => sizeOf(candidatesOf.get(`${round} ${entry.criterion}`) ?? ""));
  // Also at done: a pause or an outage that still runs is no moment to ask for the finishing round `again` offers
  // (#749, review). What holds the round back is exactly what `pending` reports, or a run would end in silence.
  const afterOutage = phase === "done" ? await againAfterOutage(runDir, index, observations, siteGivenUp !== null || siteRefusal !== null || siteOutage !== null || sitePause !== null) : [];
  const handedOver = phase === "done" ? (await againForHandover(runDir, index, observations)).filter((id) => !afterOutage.includes(id)) : [];
  const again = [...afterOutage, ...handedOver];
  const loginExpired = phase === "done" && again.length === 0 ? null : await loginNl();
  const permission = phase === "done" ? null : writesForRun(runDir);
  // Each grant of the run on its own: the chat that was declared can run low while the local site has plenty.
  const budgets = permission ? grantsOf(permission).map((grant) => ({ grant, budget: writeBudget(runDir, permission, undefined, undefined, grant.origin) })) : [];
  // On a local run without a share kept, only an empty budget stops anything: there is no recipient to spare.
  const low = budgets.filter(({ grant, budget }) => budget.left === 0 || ((grant.declaredBy || budget.reserved > 0) && writesLow(budget))).map(({ budget }) => budget);
  const sendingLow = low.length > 0 ? writeBudgetsNl(low) : null;
  const empty = budgets.find(({ budget }) => budget.left === 0)?.budget;
  const emptyNl = empty ? `${budgetEmptyNl(empty)}. ` : "";
  const outageNl = afterOutage.length > 0 ? ` De site antwoordt weer, en ${afterOutage.join(", ")} ${afterOutage.length === 1 ? "staat" : "staan"} open met een punt "${UNREACHABLE}" van daarvoor.` : "";
  const handedNl = handedOver.length > 0 ? ` Een afmaakronde gaf iets door aan ${handedOver.join(", ")} waarover nog niemand besliste.` : "";
  const againNl = again.length > 0 ? `${outageNl}${handedNl} Zet een nieuwe afmaakronde klaar met tasks --again ${again.join(",")} en draai daarna pending.` : "";
  const imagesNotSeen = notSeen.length > 0 ? imagesNotSeenNl(notSeen, "start de werkstroom opnieuw") : null;
  const pending: InstrumentPending = {
    flow: INSTRUMENT_FLOW,
    phase,
    walks: longestFirst(walks, (walk) => sizeOf(walk.task)),
    judges: phase === "walks" ? [] : bySize(judges, "judge"),
    verifiers: phase === "verifiers" ? bySize(verifiers, "verify") : [],
    finishers: bySize(finishers, "finish"),
    skipped: given,
    ...(siteGivenUp ? { siteGivenUp, noteNl: `${siteGivenUp}. ${emptyNl}${noteNl}` } : siteRefusal ? { siteRefusal, noteNl: `${siteRefusal}. ${emptyNl}${noteNl}` } : siteOutage ? { siteOutage, noteNl: `${siteOutage}. ${emptyNl}${noteNl}` } : sitePause ? { sitePause, noteNl: `${sitePause}. ${emptyNl}${noteNl}` } : loginExpired ? { loginExpired, noteNl: `${loginExpired}. ${emptyNl}${noteNl}${againNl}` } : { noteNl: `${emptyNl}${noteNl}${againNl}` }),
    ...(again.length > 0 ? { again } : {}),
    ...(sendingLow ? { sendingLow } : {}),
  };
  return imagesNotSeen ? { ...pending, imagesNotSeen, noteNl: `${imagesNotSeen}. ${pending.noteNl}` } : pending;
}

const stampNow = async (runDir: string, path: string, stamp: object): Promise<void> => void (await writeJson(join(runDir, stampOf(path)), { ...stamp, stampedAt: new Date().toISOString() }));

export async function checkWalk(runDir: string, pageType: string): Promise<string[]> {
  const index = await loadInstrumentIndex(runDir);
  const walk = index.walks.find((entry) => entry.pageType === pageType);
  if (!walk) return [`no walk for page type "${pageType}"; this run has walks for ${index.walks.map((entry) => `"${entry.pageType}"`).join(", ")}`];
  const sample = await readJson<{ items: unknown[] }>(join(runDir, "sample.json"));
  const labels = pageLabels(sample.items.length);
  const observations = loadObservations(runDir);
  const path = join(resolve(runDir), walk.output);
  let list: unknown;
  try {
    list = await readJson(path);
  } catch (error) {
    // Most often the write itself was refused or failed, in the same batch of tool calls as this check: nothing is there yet.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [`there is no list at ${path}: nothing was written there. Look at what the command or tool that should have written it answered; a refused or failed write leaves no file. Write the list there again (if you may not write there directly, write it in your own work folder and copy it with cp), and run this check only once the write has succeeded`];
    return [`cannot read ${path}: ${(error as Error).message.split("\n")[0]}. Write the list there as one JSON object, as the task shows under "Vorm van het resultaat"`];
  }
  // A walk by an agent that could not see the pages does not count, whatever its form (#800).
  if (imagesNotSeen(list) !== null) return [IMAGES_NOT_SEEN_PROBLEM_NL];
  const problems = validateCandidates(list, { pageType, pageLabels: labels, criteria: loadAllProcedures().procedures.map((procedure) => procedure.id), idPrefix: walk.page, observations: observations.index });
  if (problems.length === 0) await stampNow(runDir, walk.output, (await walkStamp(runDir, walk, observations.sha))!);
  return problems;
}

/** The text a quotation is looked up in: what an observation recorded of the page, a part of the dossier, or the saved copy of a page of the sample (by its label). */
export function sourceTexts(runDir: string, records: ReadonlyMap<string, ObservationRecordLike & { target?: unknown; page?: unknown }>, dossier: { evidence: Record<string, unknown>; legend: Record<string, unknown> }): (ref: string) => string | null {
  const cache = new Map<string, string | null>();
  const read = (ref: string): string | null => {
    const record = records.get(ref);
    if (record) return searchableText([record.result, record.target, (record.page as { title?: unknown } | null | undefined)?.title]);
    if (ref in dossier.evidence) return searchableText(dossier.evidence[ref]);
    const files = (dossier.legend[ref] as { files?: unknown } | undefined)?.files;
    if (typeof files !== "string") return null;
    return searchableText(["page.html", "text.txt"].map((name) => join(runDir, files, name)).filter((path) => existsSync(path)).map((path) => readFileSync(path, "utf8")));
  };
  return (ref) => {
    if (!cache.has(ref)) cache.set(ref, read(ref));
    return cache.get(ref)!;
  };
}

export async function checkInstrumentVerdict(runDir: string, criterionId: string, round: Round): Promise<string[]> {
  const index = await loadInstrumentIndex(runDir);
  const task = index.tasks.find((entry) => entry.criterion === criterionId);
  if (!task) return [`no task for criterion ${criterionId}`];
  const part = partOf(task, round);
  if (!part) return [round === "finish" ? "this criterion has no task for the finishing round: it comes only for a criterion the evaluation itself left open, once every verifier is in (run tasks again)" : "the task for the verification is not written yet; run tasks again once every judge verdict is in"];
  const observations = loadObservations(runDir);
  let verdict: Verdict;
  try {
    verdict = await readJson<Verdict>(join(runDir, part.output));
  } catch (error) {
    return [`cannot read ${part.output}: ${(error as Error).message}`];
  }
  if (round === "final" && !(await instrumentVerdictIsCurrent(runDir, task, "judge", observations))) return ["the verdict of the judge must be validated, and unchanged since, before the verification"];
  const receiving = round === "final" ? receivingCriteria(index, verdict) : new Map<string, string>();
  const problems = [...refusedCited(verdict, observations), ...(await ruleProblems(runDir, task, round, observations, (criterion) => receiving.get(criterion) ?? null))];
  // What depends on the moment, such as what is left of the budget for sending, is asked here only: later it says nothing about the verdict.
  const permission = writesForRun(runDir);
  // The budget of the origin the point names; a point that names none is held against the budget with the least left.
  const budgetOf = (origins: string[]): WriteBudget | null => {
    if (!permission) return null;
    // A finisher is asked by its own session: the finishing round may use what was kept for criteria that sent nothing (#899).
    const sender = round === "finish" ? part.session : criterionSender(task.criterion);
    const budgets = origins.length > 0 ? [writeBudget(runDir, permission, Date.now(), sender, origins[0])] : writeBudgets(runDir, permission, Date.now(), sender);
    return budgets.reduce((least, budget) => (budget.left < least.left ? budget : least));
  };
  problems.push(...notSentPointProblems(verdict.missingNl, permission, budgetOf));
  // What the sweep left out the judge measures, so the point is for what it did not get to. Asked here only, so verdicts of
  // an older run stay; under a failure it is a limitation, and the verifier takes the points of the judge over.
  if (round === "judge" && verdict.outcome !== "failed") problems.push(...budgetPointProblems(runDir, verdict, part.session, "veegronde mist"));
  // A run without an inventory has no scope to hold a point against.
  const scope = await scopeForRun(runDir, {}).catch(() => null);
  if (scope) problems.push(...outsideScopePointProblems(verdict.missingNl, (url) => inScope(scope, url), originsHeldBack(observations.records.values(), part.session), hostsLoaded(runDir), originsRefused(observations.records.values())));
  if (problems.length === 0) await stampNow(runDir, part.output, { ...(await verdictStamp(runDir, task, round, observations))!, rules: VERDICT_RULES_VERSION });
  return problems;
}

/**
 * What the rules say against a verdict, from what does not change once it is given: the verdict, its dossier,
 * its candidates, its procedure and the observations of the run. `check-verdict` asks it, and everything that
 * takes a verdict over asks it again, so a stamp alone never carries one (#178). `cannotReceive` is only for
 * `check-verdict`: which criteria a run has can change after the verdict.
 */
async function ruleProblems(runDir: string, task: InstrumentTask, round: Round, observations: ReturnType<typeof loadObservations>, cannotReceive?: (criterion: string) => string | null): Promise<string[]> {
  const part = partOf(task, round)!;
  const criterionId = task.criterion;
  const dossierText = readFileSync(join(runDir, task.dossier), "utf8");
  if (sha256(dossierText) !== task.dossierSha256) return [`${task.dossier} changed after tasks wrote it: run tasks again, which writes it anew`];
  const dossier = JSON.parse(dossierText) as { evidence: Record<string, unknown>; legend: Record<string, unknown>; site?: { baseUrl?: string; origins?: string[] } };
  const verdict = await readJson<Verdict>(join(runDir, part.output));
  // A verdict by an agent that could not see the screenshots does not count, a failure no more than a pass (#800).
  if (imagesNotSeen(verdict) !== null) return [IMAGES_NOT_SEEN_PROBLEM_NL];
  // Whose elements are someone else's is said at inventory; a run without it has no vendor to advise.
  const inventoryPath = join(runDir, "inventory.json");
  const vendorPrefixes = existsSync(inventoryPath) ? (await readJson<{ vendor?: { tagPrefixes?: string[] } }>(inventoryPath)).vendor?.tagPrefixes : undefined;
  const candidates = await readJson<Candidate[]>(join(runDir, part.candidates));
  const context = {
    criterion: criterionId,
    evidenceNames: [...Object.keys(dossier.evidence), "legend", "inventoryForApplicability", "siteStates"],
    pageLabels: Object.keys(dossier.legend),
    observations: observations.index,
    candidateIds: candidates.map((candidate) => candidate.id),
    candidates,
    passCommands: task.passCommands,
    failCommands: task.failCommands ?? {},
    decisiveCommands: task.decisiveCommands,
    recommendationRules: task.recommendationRules ?? [],
    explainOnPass: rowsToExplain(dossier.evidence, task.passExplains ?? []),
    measureOnPass: placesToMeasure(dossier.evidence, criterionId),
    engineFailures: failedEngineRules(dossier.evidence),
    // Every round holds a finding to an observation at its place (#871) and to what code measured against it (#867).
    pagesOf: (ref: string) => pagesOfObservation(observations.records.get(ref), dossier.legend),
    addressedPages: addressedPages(dossier.legend),
    contradictions: dossierContradictions(dossier.evidence, criterionId),
    measuredPages: pagesWithMeasurements(dossier.evidence),
    fileExists: (ref: string) => !ref.includes("..") && existsSync(join(runDir, ref)),
    sourceText: sourceTexts(runDir, observations.records, dossier),
    ...(dossier.site?.baseUrl ? { siteHosts: siteHosts(dossier.site) } : {}),
    ...(vendorPrefixes ? { vendorPrefixes } : {}),
  };
  let problems: string[];
  if (round === "judge") {
    problems = validateJudgeVerdict(verdict, { ...context, session: part.session });
    // The task says to read the dossier in full: a pass rests on it, so the parts the criterion counts on must have been read.
    if (verdict.outcome === "passed") problems.push(...unreadPartsProblems(dossier as unknown as Record<string, unknown>, dossierReads(readsOfSession(runDir, part.session), task.dossier, sha256(dossierText)), part.session));
  }
  else if (round === "finish") problems = validateFinish(verdict, { ...context, session: part.session, openPoints: task.finish!.points, before: (await standingVerdict(runDir, task, observations)).verdict?.outcome ?? null, exempt: exemptDocumentsOf(runDir), ...procedureOfTask(runDir, part.prompt) });
  else {
    problems = validateVerification(verdict, {
      ...context,
      session: part.session,
      judge: await readJson<Verdict>(join(runDir, task.judge.output)),
      ...procedureOfTask(runDir, part.prompt),
      ...(cannotReceive ? { cannotReceive } : {}),
    });
  }
  // Said together with the rest, so a judge that left documents out hears it in the first refusal.
  const finishing = round === "finish" ? { openPoints: task.finish!.points, exempt: exemptDocumentsOf(runDir), before: (await standingVerdict(runDir, task, observations)).verdict } : {};
  problems.push(...documentRulingProblems(verdict, dossier.evidence, observations.records, { session: part.session, ...finishing }));
  problems.push(...decisionRuleProblems(verdict, procedureOfTask(runDir, part.prompt).procedureText), ...budgetPointProblems(runDir, verdict, part.session));
  // Read only once the verdict has its form: it walks the findings and what they cite.
  if (problems.length === 0) problems.push(...frameFocusProblems(verdict, dossier.legend, observations.records), ...notLoadedProblems(verdict, dossier.legend, observations.records), ...documentPageProblems(verdict, dossier.evidence, observations.records, part.session, finishing.openPoints && asksForTheRest(finishing.openPoints) ? finishing.exempt : undefined));
  return problems;
}

/** The hosts outside the scope that the pages of the sessions of a run loaded something from. */
function hostsLoaded(runDir: string): Set<string> {
  const dir = join(runDir, "sessions");
  const files = existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith(".json")) : [];
  return new Set(files.flatMap((name) => Object.keys((JSON.parse(readFileSync(join(dir, name), "utf8")) as { outsideScopeLoaded?: Record<string, number> }).outsideScopeLoaded ?? {})));
}

/** The origins loep refused something of a page because they are outside the scope. A link that was not followed is none of it: that says nothing about what stands on the page. */
function originsRefused(records: Iterable<unknown>): Set<string> {
  const entries = [...records].flatMap((record) => (record as { blocked?: { kind: string; url: string; resourceType?: string }[] }).blocked ?? []);
  return new Set(entries.filter((entry) => entry.kind === "scope" && entry.resourceType !== "document").flatMap((entry) => webOriginOf(entry.url.split(" ")[0]!) ?? []));
}

/** The origins a session held a message or another request that could change something back from. A search that no rule covers waits for a read request, and is left out. */
function originsHeldBack(records: Iterable<unknown>, session: string): Set<string> {
  const origins = new Set<string>();
  for (const record of records) {
    const { id, blocked } = record as { id: string; blocked?: { kind: string; url: string; search?: unknown }[] };
    if (sessionOfObservation(id) !== session) continue;
    for (const entry of blocked ?? []) {
      const origin = (entry.kind === "method" || entry.kind === "socket") && entry.search === undefined ? webOriginOf(entry.url) : null;
      if (origin !== null) origins.add(origin);
    }
  }
  return origins;
}

/**
 * Why the criteria a final verdict moves a finding to with "wrongCriterion" cannot take it as a finding, by criterion.
 * A criterion outside the run has no round at all, so the finding stays where it was found. One its judge failed can:
 * the evaluation keeps the finding there when no round of it decided on it (`strandedFindings`, #817).
 */
function receivingCriteria(index: InstrumentIndex, verdict: Verdict): Map<string, string> {
  const targets = new Set((verdict.verification?.findings ?? []).filter((check) => check?.dropped === "wrongCriterion" && typeof check.belongsTo === "string").map((check) => check.belongsTo!));
  const reasons = new Map<string, string>();
  for (const criterion of targets) {
    if (!index.tasks.some((entry) => entry.criterion === criterion)) reasons.set(criterion, `criterion ${criterion} is not in this run, so no round rules on what is passed on to it`);
  }
  return reasons;
}

/** The heading under which a task file gives the procedure of its criterion, as the templates write it. */
export const PROCEDURE_HEADING = "## Procedure voor dit criterium";

/** The procedure a task file gave its agent: what follows the heading. Nothing when the file or the heading is not there, so an older run is not checked against it. */
export function procedureOfTask(runDir: string, prompt: string): { procedureText?: string } {
  const path = join(runDir, prompt);
  if (!existsSync(path)) return {};
  const text = readFileSync(path, "utf8");
  const at = text.lastIndexOf(PROCEDURE_HEADING);
  return at < 0 ? {} : { procedureText: text.slice(at + PROCEDURE_HEADING.length) };
}

/**
 * A point "budget op:" is only for a session that really ran out: one that extended its budget
 * as often as it may. Before that the agent extends and measures what it would have left open.
 */
export function budgetPointProblems(runDir: string, verdict: Partial<Verdict> | null, session: string, prefix: "budget op" | "veegronde mist" = "budget op"): string[] {
  const points = Array.isArray(verdict?.missingNl) ? verdict.missingNl : [];
  const extended = extensionsOf(runDir, session).length;
  if (extended >= EXTENSION.max) return [];
  return points.flatMap((point, position) =>
    typeof point === "string" && openPoint(point).kind?.prefix === prefix
      ? [`missingNl[${position}]: "${prefix}:" may only stand in the verdict of a session that extended its budget ${EXTENSION.max} times, and session "${session}" did so ${extended} ${extended === 1 ? "time" : "times"}. Extend it (session extend --session ${session} --reason "<wat er nog gemeten moet worden>") and measure what is missing`]
      : [],
  );
}

/** What `skip`, `unskip` and `tasks --attempted` name: a walk by its page type, or a round of a criterion. */
export interface TaskName {
  pageType?: string | undefined;
  criterion?: string | undefined;
  round?: string | undefined;
}

/** The output of the walk or the round that is named, and the key its attempts are counted under; null when the run has no such task. */
function partNamed(index: InstrumentIndex, what: TaskName): { output: string; session: string; key: string } | null {
  if (what.pageType) {
    const walk = index.walks.find((entry) => entry.pageType === what.pageType);
    return walk ? { output: walk.output, session: walk.session, key: `walks:${walk.pageType}` } : null;
  }
  const task = what.criterion ? index.tasks.find((entry) => entry.criterion === what.criterion) : undefined;
  if (!task) return null;
  const round = what.round ?? "judge";
  const part = round === "judge" ? task.judge : round === "final" ? task.verify : round === "finish" ? task.finish : null;
  const phase: Phase = round === "final" ? "verifiers" : round === "finish" ? "finishers" : "judges";
  return part ? { output: part.output, session: part.session, key: `${phase}:${task.criterion}` } : null;
}

const NAMED_NL = "--page-type <id> or --criterion <id> [--round judge|final|finish] that exists in this run";

/** Record that a walk or a verdict will not come, so the next phase is not held up by it. */
export async function skip(runDir: string, what: TaskName, reasonNl: string, kind: string = "geen geldig resultaat"): Promise<string> {
  const part = partNamed(await loadInstrumentIndex(runDir), what);
  if (!part) throw new Error(`skip needs ${NAMED_NL}`);
  if (reasonNl.trim().length < 10) throw new Error("skip needs --reason: why no result will come");
  if (!(SKIP_KINDS as readonly string[]).includes(kind)) throw new Error(`skip --kind is ${SKIP_KINDS.map((entry) => `"${entry}"`).join(" or ")}, not "${kind}"`);
  await writeJson(join(runDir, skipOf(part.output)), { reasonNl, kind, at: new Date().toISOString() });
  return skipOf(part.output);
}

/** Take back a `skip`: the task is open again, with its attempts counted from zero. */
export async function unskip(runDir: string, what: TaskName): Promise<string> {
  const index = await loadInstrumentIndex(runDir);
  const part = partNamed(index, what);
  if (!part) throw new Error(`unskip needs ${NAMED_NL}`);
  if (!skipped(runDir, part.output)) throw new Error(`unskip: ${part.key} is niet overgeslagen`);
  rmSync(join(runDir, skipOf(part.output)));
  // The sessions of the skipped task stay in the run, and they are no attempt of what comes next (#751).
  index.attemptsFrom = { ...(index.attemptsFrom ?? {}), [part.key]: new Date().toISOString() };
  if (index.attempts && part.key in index.attempts) {
    delete index.attempts[part.key];
    if (Object.keys(index.attempts).length === 0) delete index.attempts;
  }
  await writeJson(join(runDir, INDEX), index);
  return skipOf(part.output);
}

/**
 * Count one attempt for each task named as `<phase>:<id>` (`walks:start`, `judges:1.4.3`): its agent
 * came back, and whether its result holds shows in `pending`. The workflow names only the agents that
 * came back without an error, so a limit or a failure of the model counts no attempt. `pending` adds
 * the sessions that did work and stopped without a result once a task had a few of them (#751).
 */
export async function recordAttempts(runDir: string, keys: string[]): Promise<Record<string, number>> {
  refuseUnderSeal(join(runDir, "tasks"));
  const index = await loadInstrumentIndex(runDir);
  const attempts = { ...(index.attempts ?? {}) };
  const attemptsFrom = { ...(index.attemptsFrom ?? {}) };
  const rounds: Record<Phase, string | undefined> = { walks: undefined, judges: "judge", verifiers: "final", finishers: "finish" };
  for (const key of keys) {
    const at = key.indexOf(":");
    const phase = key.slice(0, at) as Phase;
    const id = key.slice(at + 1);
    const part = at < 0 || !PHASES.includes(phase) ? null : partNamed(index, phase === "walks" ? { pageType: id } : { criterion: id, round: rounds[phase] });
    if (!part) throw new Error(`--attempted: "${key}" is no task of this run; write <phase>:<id>, with phase ${PHASES.join(", ")}`);
    // An agent that could not see the images did not get to try: the task keeps its attempts for a model that sees them (#800).
    // Its session did work and leaves no result once a person took the answer away, so `pending` would count it as a stalled
    // session (#751): the stalled sessions of the task count from here on, as after `unskip`.
    if (imagesNotSeenIn(join(runDir, part.output)) !== null) {
      attemptsFrom[key] = new Date().toISOString();
      continue;
    }
    attempts[key] = (attempts[key] ?? 0) + 1;
  }
  await writeJson(join(runDir, INDEX), { ...index, attempts, ...(Object.keys(attemptsFrom).length > 0 ? { attemptsFrom } : {}) });
  return attempts;
}

/**
 * Stop every session of a task of the run. The workflow asks this between two rounds and at its start, when none of
 * its agents runs: a session that is still open is of an agent that is gone, also one that stopped with an error. It
 * would hold a place of the next round, and refuse the next agent of its own task (#972).
 */
export async function stopTaskSessions(runDir: string): Promise<string[]> {
  if (!isInstrumentRun(runDir)) return [];
  const index = await loadInstrumentIndex(runDir);
  return stopSessions(runDir, [...index.walks, ...index.tasks.flatMap((task) => [task.judge, task.verify, task.finish])].flatMap((part) => (part ? [part.session] : [])));
}
