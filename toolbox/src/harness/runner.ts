import { spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import { outageOf } from "./agent-errors.ts";
import { filesProblemNl, siteChoice, type Site } from "./backlog.ts";
import { choiceNl, dataHomeFor, gateFor, isClaude, leaderEnvOf, notReadyNl, providerOf, regieArgs, sameChoice, type Choice } from "./backend.ts";
import { removeDataHome, runDataDir, siteDataDir, sweepDataHomes } from "./opencode-data.ts";
import { probeProblemNl } from "./probe.ts";
import { continueFloorGb, freeFloorGb, freeGb } from "./doctor.ts";
import { recordRegieUse } from "../lib/agent-usage.ts";
import { isPacked } from "../lib/pack.ts";
import { cliArgs, homeDir, reportsDir, runDirFor, siteDir, stateDir, statePath, toolboxCli } from "./paths.ts";
import { fence, fenceNl, type Fence } from "./fence/fence.ts";
import { continueNl, listFile, regiePrompt, writeBrief } from "./regie.ts";
import { isSealed, lastErrorLine, readQuestion, runSnapshot, startRegie, transcriptSince } from "./run.ts";
import { changeSite, readStateOrThrow, regieRuns, siteState, updateSite, type Question, type SiteState } from "./state.ts";
import { groupRuns, letSignalsIn } from "./process.ts";
import { runsOfSite, stopRunOfSite } from "./left-behind.ts";
import { closeStarted, openStarted, STARTED_ENV, startedNl, startedRuns } from "./started.ts";
import { checkoutVersion, sameVersion, versionNl } from "./version.ts";

/*
 * One site, one regie. The state is written before the regie starts, so a killed loep still says what
 * was running, and again when it stops, with what it left behind. What the run holds decides the
 * phase, not the exit code of the regie: a regie can stop cleanly with a question or a report.
 *
 * A regie can also stop with nothing: it reports that the explorer is at work and ends its turn. A
 * `claude -p` then simply ends. That is a half-done run and not a failure of loep, so loep starts the
 * next turn itself, as long as the run grew and the count stays under MAX_CONTINUES.
 *
 * A turn that ends on an outage of the model says nothing about the regie or the run, so growth does not
 * decide there. loep waits, asks the model whether it answers again, and only then starts the next turn.
 */

export const MAX_CONTINUES = 20;

const MINUTE_MS = 60_000;

/**
 * How long loep waits between two questions to a model that is down (the last one repeats), and after how
 * long without an answer it gives up. Tests set shorter times.
 */
export const outagePacing = { waitsMs: [1, 2, 5, 10, 15].map((minutes) => minutes * MINUTE_MS), limitMs: 120 * MINUTE_MS };

const lastedNl = (ms: number): string => {
  const minutes = Math.max(1, Math.round(ms / MINUTE_MS));
  return minutes === 1 ? "1 minuut" : `${String(minutes)} minuten`;
};

export interface SiteRunOptions {
  site: Site;
  /** What the regie hears about what a person did, from the state as it is when the site starts; null on a first start. */
  resumeNl?: string | ((now: SiteState) => string) | null | undefined;
  /** The outcome of the regie could not be written down; it is in what `runSite` returns. */
  onUnsaved?: ((problem: string) => void) | undefined;
  /**
   * Leave the run that is there and start another one next to it. A run belongs to one checkout, so a
   * site that began in another version can only go on in that version; what is left is a new run.
   */
  newRun?: boolean | undefined;
  /**
   * A person resumes the site: the count of turns starts again. A run that used up its turns ends as
   * "fout", and once somebody looked at it and resumed, it deserves the same twenty turns again.
   */
  byPerson?: boolean | undefined;
  onStep?: ((step: string) => void) | undefined;
  /** The site is about to start, on this choice. */
  onBegin?: ((choice: Choice) => void) | undefined;
  /** Somebody stopped loep: nothing starts any more, and a regie that ends gets no next turn. */
  signal?: AbortSignal | undefined;
  /** Why a choice does not answer, or null when it does. Left out, the model is asked; nothing starts without an answer. */
  probe?: ((choice: Choice) => Promise<string | null>) | undefined;
}

/** How long a stopped agent may take to end before loep lets go of it. */
const STOP_MS = 10_000;

/** The site did not start, and nothing in its run or in the state changed. */
export class NotStartedError extends Error {}

/** Somebody stopped loep before the site started. */
export class StoppedError extends NotStartedError {}

export const transcriptPath = (site: { slug: string }): string => join(siteDir(site.slug), "transcript.jsonl");
/**
 * The lock of one site: two sites have their own run and their own folder, and so their own lock (#759).
 * The locks live in a folder of their own, so a site whose slug looks like a lock file (`run-x.lock`)
 * cannot turn the path of another site into a folder (#760).
 */
export const lockPath = (slug: string): string => join(stateDir(), "locks", `run-${slug}.lock`);

/**
 * Every lock loep knows: the sites that run now, as far as another loep can see. A per-site lock under
 * the old name in the state directory itself counts too; the single `run.lock` of versions before the
 * per-site locks is not read.
 */
export const lockPaths = (): string[] => {
  const dir = stateDir();
  if (!existsSync(dir)) return [];
  const locks: string[] = [];
  const locksDir = join(dir, "locks");
  if (existsSync(locksDir)) {
    for (const name of readdirSync(locksDir)) {
      if (/^run-.+\.lock$/.test(name)) locks.push(join(locksDir, name));
    }
  }
  for (const name of readdirSync(dir)) {
    if (/^run-.+\.lock$/.test(name)) locks.push(join(dir, name));
  }
  return locks;
};

/** How often a run in flight looks at the free space: often enough to warn within the hour, rare enough to cost nothing (#783). */
export const SPACE_CHECK_MS = 5 * 60 * 1000;

/** Put the lists with addresses that the backlog names in the work folder of the regie, where she can read them. */
function placeLists(site: Site): void {
  for (const which of ["urls", "chosen"] as const) {
    const from = site[which];
    if (from !== null && existsSync(from)) copyFileSync(from, listFile(site.slug, which));
  }
}

/** What is wrong with the free space, or null when a run may begin. One that `begun` already goes on under a lower floor. */
export function spaceProblemNl(free: number | null, begun = false): string | null {
  const floor = begun ? continueFloorGb() : freeFloorGb();
  return free !== null && free < floor ? `er is ${free} GB vrij; onder ${floor} GB ${begun ? "gaat loep niet verder met een run" : "begint loep geen run"}. Maak ruimte, of zie loep doctor` : null;
}

/**
 * How much room one run needs on top of the floor. The runs on this machine were around a gigabyte, the
 * largest over two, so two is what the gate keeps free per site that starts (#783). A machine that writes
 * more can say so with LOEP_GB_PER_RUN.
 */
export function gbPerRun(): number {
  const given = Number(process.env["LOEP_GB_PER_RUN"] ?? 2);
  return Number.isFinite(given) && given > 0 ? given : 2;
}

/**
 * The free space, and what the sites that start in this call will add: the floor is only enough for the
 * last of them. Null when there is room, or when the free space is unknown.
 */
export function spaceForRunNl(free: number | null, sites: number, floor: number = freeFloorGb(), perRun: number = gbPerRun()): string | null {
  if (free === null || sites < 2) return null;
  const needed = floor + (sites - 1) * perRun;
  return free < needed
    ? `er is ${free} GB vrij; ${sites} sites die nu starten hebben samen ${needed} GB nodig (${floor} GB vloer, en ${perRun} GB voor elke site na de eerste). Start er minder met --sites, of maak ruimte`
    : null;
}

/** What one look at the free space means. */
export interface SpaceStep {
  /** The line for the log, or null when there is nothing new to say. */
  logNl: string | null;
  /** What the state holds after this look, or undefined when it stays as it is. */
  lowSpace: { gb: number; floor: number } | null | undefined;
  /** What the next look compares against. */
  warned: number | null;
}

/**
 * The decision behind the five-minute check, apart from the writing, so a test can walk it without
 * waiting. A disk that loep cannot read has not recovered: the warning stays until there is a number
 * again. Below the floor loep says it once, and again only when the space fell further since (#783).
 *
 * `ending` is the look on the way out of a run: the same warning, without the promise that the run goes
 * on, because it does not.
 */
export function spaceStep(free: number | null, floor: number, warned: number | null, ending = false): SpaceStep {
  if (free === null) return { logNl: null, lowSpace: undefined, warned };
  if (free < floor) {
    if (warned !== null && free >= warned) return { logNl: null, lowSpace: undefined, warned };
    return {
      logNl: `de schijf is onder de vloer: ${free} GB vrij (vloer ${floor} GB)${ending ? "" : "; de run gaat door, maar maak ruimte"}`,
      lowSpace: { gb: free, floor },
      warned: free,
    };
  }
  if (warned === null) return { logNl: null, lowSpace: undefined, warned };
  return { logNl: `de schijf is weer boven de vloer: ${free} GB vrij`, lowSpace: null, warned: null };
}

/**
 * The choice with the provider that a run on opencode keeps: that of the run when it has one, else the one in the
 * configuration of the person now. A run from before loep kept it takes it at this start (#802).
 */
function withProvider(choice: Choice, begun: Choice | null): Choice {
  if (isClaude(choice.agent)) return choice;
  const kept = begun !== null && begun.model === choice.model ? begun.opencodeProvider : undefined;
  return { ...choice, opencodeProvider: kept !== undefined ? kept : providerOf(choice) };
}

/** The run folder of today, or the next one when today already has one: a second run is not the first. */
function freeRunDir(slug: string): string {
  const base = runDirFor(slug);
  if (!existsSync(base)) return base;
  for (let attempt = 2; ; attempt += 1) {
    const candidate = `${base}-${attempt}`;
    if (!existsSync(candidate)) return candidate;
  }
}

/**
 * The report, out of the run: loep copies it to the reports folder under a name with the site and the
 * day, and loep passes the slug, because a report of 127.0.0.1:4710 says less than one of lindewaard. A
 * run without an evaluation has nothing to hand out, and a handout that fails is said in the log and
 * not a reason to call a sealed run a failure.
 */
export function handOut(slug: string, run: string): string[] {
  if (!existsSync(join(run, "evaluation.json"))) return [];
  const result = spawnSync("node", cliArgs(toolboxCli, "handout", "--run", run, "--out", reportsDir(), "--name", slug), { encoding: "utf8" });
  if (result.status !== 0) return [];
  return result.stdout.split("\n").filter((line) => line.startsWith("/"));
}

/** Where loep keeps the questions of earlier stops, inside the work folder of the regie. */
const OLD_QUESTIONS_DIR = "vragen";

/** The questions in the work folder of the regie under a name with something behind it, such as a date; the newest first. */
function datedQuestions(dir: string): { name: string; writtenAt: number }[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /^vraag-.*\.md$/.test(entry.name))
    .map(({ name }) => ({ name, writtenAt: statSync(join(dir, name)).mtimeMs }))
    .sort((one, other) => other.writtenAt - one.writtenAt);
}

/**
 * Keep the question of an earlier stop: it says what a person answered. In a folder of its own, because
 * loep used to keep it beside vraag.md as `vraag-<time>.md`, and a regie then wrote its next question under
 * such a name. Whatever has one now goes along, so a dated question found after a turn is one of that turn.
 */
function archiveQuestions(dir: string): void {
  const kept = join(dir, OLD_QUESTIONS_DIR);
  const move = (name: string, as: string): void => {
    mkdirSync(kept, { recursive: true, mode: 0o700 });
    let to = join(kept, as);
    for (let count = 2; existsSync(to); count += 1) to = join(kept, as.replace(/\.md$/, `-${String(count)}.md`));
    renameSync(join(dir, name), to);
  };
  for (const { name } of datedQuestions(dir)) move(name, name);
  if (existsSync(join(dir, "vraag.md"))) move("vraag.md", `vraag-${new Date().toISOString().replace(/[:.]/g, "-")}.md`);
}

/**
 * The question the regie left, also when it stands under a dated name instead of in vraag.md: a person who
 * only has to log in again would otherwise read that the regie stopped without a question. The newest one
 * becomes vraag.md, the file loep and the documentation point at. `since` leaves out what is older than the
 * last regie, for a start after a loep that was killed.
 */
function questionLeft(dir: string, since: string | null, log: (message: string) => void): Question | null {
  const question = readQuestion(dir);
  if (question !== null) return question;
  const from = since === null ? -Infinity : Date.parse(since);
  const found = datedQuestions(dir).find(({ name, writtenAt }) => writtenAt >= from && readFileSync(join(dir, name), "utf8").trim() !== "");
  if (found === undefined) return null;
  renameSync(join(dir, found.name), join(dir, "vraag.md"));
  log(`de regie schreef haar vraag in ${found.name}; die staat nu in vraag.md`);
  return readQuestion(dir);
}

/** What goes wrong here goes wrong before the first write. */
function orNotStarted<T>(body: () => T): T {
  try {
    return body();
  } catch (error) {
    throw new NotStartedError(error instanceof Error ? error.message : String(error));
  }
}

/** The first write of a start. When it cannot be made, nothing started. */
const changeSiteOrNot = (slug: string, decide: (now: SiteState) => Partial<SiteState>): SiteState => orNotStarted(() => changeSite(statePath(), slug, decide));

/**
 * Run one site, under its lock. Everything that can refuse comes first, then the question to the model, and
 * only then the first write. A refusal so leaves the run, its question and the state as they were, and no
 * run starts, fresh or resumed, on a model that did not answer (#787).
 */
export async function runSite(options: SiteRunOptions): Promise<SiteState> {
  const { site } = options;
  // A function, because the answer changes while this waits for the model or for the regie.
  const stopped = (): boolean => options.signal?.aborted === true;
  const dir = siteDir(site.slug);
  // The log is appended to, never restarted: it is the history of the site, not of one start.
  const log = (message: string): void => appendFileSync(join(dir, "loep.log"), `${new Date().toISOString()} ${message}\n`, { mode: 0o600 });
  const recorded = siteState(orNotStarted(() => readStateOrThrow(statePath())), site.slug);
  // A run of hours writes gigabytes; a disk that fills up costs the run and the reports.
  const problem = spaceProblemNl(freeGb(homeDir()), options.newRun !== true && recorded.run !== null && existsSync(recorded.run));
  if (problem !== null) throw new NotStartedError(problem);
  // A loep that was killed with a signal it cannot catch leaves its regie running. A second start would
  // put a second regie in the same run, and both would write the same evidence.
  if (regieRuns(recorded)) {
    throw new NotStartedError(
      `de regie van ${site.slug} loopt nog (proces ${String(recorded.regiePid)}), ook al is loep zelf weg. Wacht tot die stopt, of stop die met: loep stop ${site.slug}. Daarna gaat loep run --only ${site.slug} verder in dezelfde run`,
    );
  }
  // loep did not get to write down how the last regie ended: it was killed, or the state was broken. A
  // question that regie left was never shown, so it is now, and nothing starts over it.
  const unsettled = options.newRun !== true && recorded.phase === "loopt" && recorded.run !== null && existsSync(recorded.run);
  const left = unsettled ? orNotStarted(() => questionLeft(dir, recorded.regieSince, log)) : null;
  if (left !== null) return orNotStarted(() => updateSite(statePath(), site.slug, { phase: "vraagt", question: left, toldNl: null, pid: null, regiePid: null, regieSince: null }));
  // What the last regie started can outlive it, and would write in the run together with what starts now, or
  // in a run that is called done (#797).
  const refuseBeside = (): void => {
    const running = orNotStarted(() => startedRuns(site.slug));
    if (running.length > 0) throw new NotStartedError(`${site.slug} is niet gestart: van de vorige regie loopt nog ${startedNl(running)}. Wacht tot dat klaar is, of stop het met: loep stop ${site.slug}`);
  };
  refuseBeside();
  if (unsettled) {
    // No command of the last regie may begin either while loep checks the seal and calls the run done.
    orNotStarted(() => closeStarted(site.slug));
    refuseBeside();
  }
  // The same for a run that was finished. Not when a person said something: a decision or a signature leaves
  // the seal as it is, and the regie that had to work it into the report may not have done so.
  if (unsettled && options.byPerson !== true && recorded.toldNl === null && recorded.humanNl === null && !isPacked(recorded.run!) && isSealed(recorded.run!)) {
    const handouts = handOut(site.slug, recorded.run!);
    return orNotStarted(() => updateSite(statePath(), site.slug, { phase: "klaar", question: null, handouts, pid: null, regiePid: null, regieSince: null }));
  }
  // A run that is gone from disk is no run to go on with: what is left is a new one, in this version.
  const fresh = options.newRun === true || recorded.run === null || !existsSync(recorded.run);
  const known = fresh ? siteState({ sites: {} }, site.slug) : recorded;
  // A run belongs to one checkout: the procedure, the toolbox and the workflow are one version together, and
  // a second version on top would mix evidence that belongs to different code.
  const version = checkoutVersion();
  if (known.version !== null && !sameVersion(known.version, version)) {
    throw new NotStartedError(`${site.slug} is begonnen in ${versionNl(known.version)} en deze checkout is ${versionNl(version)}; maak de run af in de versie waarin hij begon, of begin een nieuwe run: loep run --only ${site.slug} --new`);
  }
  const run = fresh ? freeRunDir(site.slug) : known.run!;
  // A packed run holds the same evidence, but in one file: a regie cannot read or add to it. A run
  // that is done is never resumed without unpacking first, and a new run simply goes next to it.
  if (!fresh && isPacked(run)) {
    throw new NotStartedError(`de run van ${site.slug} is ingepakt: ${run}. Pak hem eerst uit met: loep audit unpack --run ${run}. Een nieuwe run ernaast begint met: loep run --only ${site.slug} --new`);
  }
  // On a run that is there, her work folder has the lists already, so only the earlier audit still has to be where it was.
  const fileProblem = filesProblemNl(fresh ? site : { urls: null, chosen: null, previous: site.previous });
  if (fileProblem !== null) throw new NotStartedError(`${site.slug} start niet: ${fileProblem}`);
  const listed = orNotStarted(() => siteChoice(site));
  const begun = known.choice ?? null;
  if (!fresh && begun === null) {
    throw new NotStartedError(`loep weet niet waarop de run van ${site.slug} is begonnen, en kan dus niet op hetzelfde verdergaan. Begin een nieuwe run: loep run --only ${site.slug} --new`);
  }
  if (begun !== null && !sameChoice(begun, listed)) {
    throw new NotStartedError(
      `${site.slug} is begonnen op ${choiceNl(begun)} en de backlog zegt nu ${choiceNl(listed)}. Zet de regels van de run terug om verder te gaan (agent: ${begun.agent}, model: ${begun.model}, command: ${begun.command ?? "geen"}${begun.agent === "opencode" ? `, images: ${String(begun.images === true)}` : ""}), of begin een nieuwe run: loep run --only ${site.slug} --new`,
    );
  }
  const notReady = notReadyNl(listed);
  if (notReady !== null) throw new NotStartedError(`${site.slug} start niet: ${notReady}. loep kiest geen andere agent`);
  // What the run takes from the configuration of opencode of the person, before the model is asked with it.
  const choice = orNotStarted(() => {
    try {
      return withProvider(listed, begun);
    } catch (error) {
      throw new Error(`${site.slug} start niet: ${(error as Error).message}`);
    }
  });
  const probe = options.probe ?? ((asked: Choice) => probeProblemNl(asked, { signal: options.signal }));
  const silent = await probe(choice);
  if (stopped()) throw new StoppedError(`${site.slug} is niet gestart: loep is gestopt`);
  if (silent !== null) {
    throw new NotStartedError(`${site.slug} start niet, want ${choiceNl(choice)} werkt niet: ${silent}. Los dit op en probeer het opnieuw, of kies voor een nieuwe run een ander model in de backlog. loep kiest zelf geen ander model`);
  }
  const startedAt = known.startedAt ?? new Date().toISOString();
  let resumeNl: string | null = null;
  let before = recorded;
  // The question can take minutes, and other commands can change the site meanwhile. So what can refuse is
  // looked at again, in one step with the first write: nothing can come in between.
  changeSiteOrNot(site.slug, (now) => {
    if (now.phase !== recorded.phase || now.run !== recorded.run || regieRuns(now)) {
      throw new NotStartedError(`${site.slug} is niet gestart: de stand veranderde terwijl loep op het model wachtte. Kijk met: loep status ${site.slug}`);
    }
    if (!fresh && (!existsSync(run) || isPacked(run))) {
      throw new NotStartedError(`${site.slug} is niet gestart: de run is ingepakt of verplaatst terwijl loep op het model wachtte: ${run}`);
    }
    // A shell the last regie left behind can start its next command at any moment, so first no command may begin.
    orNotStarted(() => closeStarted(site.slug));
    refuseBeside();
    // A run that is already there goes on from where it stands, also when nobody says what happened: a
    // loep that was killed, or a regie that stopped with an error. Without this the regie would begin the
    // procedure at the first step, in a run that has one behind it. What a person did goes along in every case.
    before = now;
    const said = typeof options.resumeNl === "function" ? options.resumeNl(now) : (options.resumeNl ?? null);
    // What the last regie was told and may not have done, unless it belongs to the run that is left behind.
    const untold = fresh ? null : now.toldNl;
    const newer = said ?? (fresh ? null : now.humanNl);
    // The older text first, and marked as older: an old yes after a new no would read as permission.
    const older = untold === null ? null : `Eerder gezegd, misschien al verwerkt: "${untold}".${newer === null ? "" : " Wat hierna staat is nieuwer en gaat voor."}`;
    const join = (...parts: (string | null)[]): string | null => parts.filter((part) => part !== null).join(" ") || null;
    resumeNl = join(said === null && !fresh ? continueNl(run) : null, older, newer);
    const told = join(untold, newer);
    return {
      phase: "loopt",
      run,
      pid: process.pid,
      startedAt,
      step: null,
      question: null,
      version: known.version ?? version,
      choice,
      ...(fresh && now.run !== null ? { earlierChoices: { ...now.earlierChoices, [now.run]: now.choice ?? null } } : {}),
      humanNl: null,
      toldNl: told,
      // The run passed the floor to start, so a warning of an earlier run says nothing about this one.
      lowSpaceGb: null,
      lowSpaceFloorGb: null,
      ...(fresh ? { continues: 0, handouts: [] } : {}),
    };
  });
  let started: string;
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    // The transcript holds everything the regie saw, also what a command printed; nobody else on the machine reads it.
    chmodSync(stateDir(), 0o700);
    mkdirSync(run, { recursive: true });
    started = openStarted(site.slug);
    archiveQuestions(dir);
    // The regie reads no file outside the run and her work folder, so the lists of the person go along.
    placeLists(site);
  } catch (error) {
    // Back to what it was, with the question and what a person said. Otherwise the site would say "loopt" for
    // as long as this loep works on the others, and the next regie would hear neither.
    try {
      // Under the lock of the site only a person's step can have come in between, so that is kept as well.
      changeSite(statePath(), site.slug, (now) => ({ ...before, humanNl: [before.humanNl, now.humanNl].filter((part) => part !== null).join(" ") || null }));
    } catch (second) {
      options.onUnsaved?.(`de stand van ${site.slug} is niet teruggezet: ${second instanceof Error ? second.message : String(second)}`);
    }
    throw new NotStartedError(`${site.slug} is niet gestart: ${error instanceof Error ? error.message : String(error)}`);
  }
  options.onBegin?.(choice);

  let step: string | null = null;
  // What a loep that was killed left of the data of opencode, in any run of this site. Nothing of the site runs now.
  sweepDataHomes(siteDataDir(run), log);
  sweepDataHomes(runDataDir(null), log);
  // For the callbacks of a running regie. An error there would end loep and leave the regie behind, so a
  // state that cannot be written is said in the log, and the run goes on.
  const note = (patch: Partial<SiteState>): void => {
    try {
      updateSite(statePath(), site.slug, patch);
    } catch (error) {
      try {
        log(`de stand is niet bij te werken: ${error instanceof Error ? error.message : String(error)}`);
      } catch {
        // The disk may be full, and then the log cannot be written either.
      }
    }
  };
  // The floor stops a run that begins; a run in flight goes on, however little room is left, because stopping
  // throws hours away and the floor says nothing about what this run still has to write. But nobody runs `df`
  // at four in the morning, so loep says it: one line in the log, and `loep status` shows it (#783).
  let warnedSpaceGb: number | null = null;
  const checkSpace = (ending = false): void => {
    const look = spaceStep(freeGb(homeDir()), freeFloorGb(), warnedSpaceGb, ending);
    // A look that cannot write must never cost the run: this is where the disk fills up, so the writes it
    // makes are exactly the ones that fail, and an exception in a timer ends the process (#783, review).
    let written = true;
    try {
      if (look.logNl !== null) log(look.logNl);
    } catch {
      written = false;
    }
    if (look.lowSpace !== undefined) {
      try {
        updateSite(statePath(), site.slug, { lowSpaceGb: look.lowSpace?.gb ?? null, lowSpaceFloorGb: look.lowSpace?.floor ?? null });
      } catch {
        written = false;
      }
    }
    // Only when both landed: otherwise the next look tries again instead of thinking it already said so.
    if (written) warnedSpaceGb = look.warned;
  };
  const spaceTimer = setInterval(checkSpace, SPACE_CHECK_MS);
  // A timer that is never cleared keeps the process alive, so every way out of this site stops it, and
  // unref'd it cannot keep a caller that missed one alive either.
  spaceTimer.unref();
  // How the regie ended matters more than whether it can be written down: a question has to reach the person
  // also when the state is broken. `left` above finds it again after the file is repaired.
  const settle = (patch: Partial<SiteState>): SiteState => {
    try {
      return finish(updateSite(statePath(), site.slug, patch));
    } catch (error) {
      const problem = `hoe de regie van ${site.slug} eindigde is niet bewaard: ${error instanceof Error ? error.message : String(error)}`;
      try {
        log(problem);
      } catch {
        // The disk may be full; the caller still hears it.
      }
      options.onUnsaved?.(problem);
      return finish({ ...siteState({ sites: {} }, site.slug), run, startedAt, version: known.version ?? version, choice, ...patch });
    }
  };
  const finish = (state: SiteState): SiteState => {
    // One last look, so a warning that the disk recovered in the meantime does not outlive the run. It
    // words itself as the end of the run, because that is what it is.
    checkSpace(true);
    clearInterval(spaceTimer);
    // After a seal, a question or a stop: what is left of agents that are gone, such as waves that were killed.
    sweepDataHomes(runDataDir(run), log);
    return state;
  };
  // After a stop the commands of the regie go as well, and the session process with its browser. What does not stop in time keeps the site from starting.
  const endCommands = (): void => {
    const problems = stopRunOfSite(site.slug);
    try {
      for (const problem of problems) log(problem);
    } catch {
      // The disk may be full; the regie has to hear the stop all the same.
    }
  };
  const commandsRun = (): boolean => {
    try {
      return runsOfSite(site.slug).length > 0;
    } catch {
      // The start refuses on the same problem, so there is nothing to wait for here.
      return false;
    }
  };
  const waitWhile = async (runs: () => boolean): Promise<void> => {
    for (const until = Date.now() + STOP_MS; runs() && Date.now() < until; ) await new Promise((done) => setTimeout(done, 100));
    const left = commandsRun() ? runsOfSite(site.slug) : [];
    if (left.length > 0) log(`er loopt nog ${startedNl(left)}; hervatten kan pas als dat weg is`);
  };
  const sleep = (ms: number): Promise<void> =>
    new Promise((done) => {
      if (stopped()) return done();
      const end = (): void => {
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", end);
        done();
      };
      const timer = setTimeout(end, ms);
      options.signal?.addEventListener("abort", end, { once: true });
    });
  // The outage that lasts: since when, and how often loep waited for it. A turn in which the model answered ends it.
  let outageSince: number | null = null;
  let outageWaits = 0;
  /** Wait until the model answers again: true when it does, false when loep was stopped or the outage lasted too long. */
  const modelIsBack = async (since: number): Promise<boolean> => {
    for (;;) {
      const left = since + outagePacing.limitMs - Date.now();
      if (left <= 0) return false;
      const wait = Math.min(left, outagePacing.waitsMs[Math.min(outageWaits, outagePacing.waitsMs.length - 1)]!);
      outageWaits += 1;
      log(`loep vraagt het model over ${lastedNl(wait)} of het weer werkt`);
      await sleep(wait);
      if (stopped()) return false;
      let problem: string | null;
      try {
        problem = await probe(choice);
      } catch (error) {
        problem = error instanceof Error ? error.message : String(error);
      }
      if (stopped()) return false;
      if (problem === null) return true;
      log(`het model werkt nog niet: ${problem}`);
    }
  };
  try {
    // Said in the log, so a run of hours can be read back without guessing what answered.
    log(`regie: ${choiceNl(choice)}`);
    if (!isClaude(choice.agent)) {
      const own = choice.opencodeProvider ? `, met provider ${choice.model.split("/")[0]!} uit je eigen configuratie, vastgelegd bij de run` : "";
      log(`regie: OpenCode draait op de configuratie van loep${own}`);
    }
    log(`regie: ${fenceNl()}`);
    log(`regie start${resumeNl ? " (hervat)" : ""}: ${run}`);

    let continues = options.byPerson === true ? 0 : known.continues;
    for (;;) {
      let regiePid: number | null = null;
      const before = runSnapshot(run);
      const turnSince = Date.now();
      const saidBefore = statSync(transcriptPath(site), { throwIfNoEntry: false })?.size ?? 0;
      let result: Awaited<ReturnType<typeof startRegie>>;
      // The data folder of opencode for this turn: a resume starts a new session, so nothing in it outlives the regie.
      let dataHome: string | null = null;
      let fenced: Fence | null = null;
      try {
        await gateFor(choice);
        dataHome = dataHomeFor(choice, run);
        // `audit waves` reads the choice of this run from the state, so the regie and the waves cannot differ.
        const brief = writeBrief(site.slug, regiePrompt({ site, run, atOnce: site.atOnce, resumeNl }));
        const env = { ...leaderEnvOf(choice, brief, process.env, dataHome), [STARTED_ENV]: started };
        fenced = fence(env, { agent: choice.agent, model: choice.model, role: "regie", run, cwd: dir, origins: [site.url, ...site.alsoOrigins], previous: site.previous });
        result = await startRegie({
          choice,
          args: regieArgs(choice, brief, run),
          env: fenced.env,
          cwd: dir,
          transcript: transcriptPath(site),
          onStep: (found) => {
            if (found === step) return;
            step = found;
            // Written as it changes, so `loep status <site>` in another window says what the regie is doing now
            // and not what it was doing when it last stopped (#748). One write per step, not per line of the stream.
            note({ step: found });
            options.onStep?.(found);
          },
          onStart: (pid) => {
            regiePid = pid;
            note({ regiePid: pid, regieSince: new Date().toISOString() });
          },
          onStop: endCommands,
        });
      } catch (error) {
        if (dataHome !== null) removeDataHome(dataHome, log);
        fenced?.close();
        log(`de regie startte niet: ${error instanceof Error ? error.message : String(error)}`);
        return settle({ phase: "fout", pid: null, regiePid: null, regieSince: null, step: "start" });
      }
      recordRegieUse(run, { model: choice.model, startedAt: new Date(turnSince).toISOString(), seconds: Math.round((Date.now() - turnSince) / 1000), stream: transcriptSince(transcriptPath(site), saidBefore) });
      // The regie is gone when its stream closes; what it left behind decides the rest. Not after a stop: that
      // also ends a filter in a start script, which closes the stream while the agent still stops. Only then
      // does loep wait for the group, because after a normal turn a tunnel of the script may stay in it.
      const interrupted = result.interrupted || stopped();
      const agentRuns = (): boolean => regiePid !== null && groupRuns(regiePid);
      if (interrupted) {
        endCommands();
        await waitWhile(() => agentRuns() || commandsRun());
      }
      if (interrupted && agentRuns()) log(`er loopt nog een agent in de groep van de regie (proces ${String(regiePid)}); hervatten kan pas als die weg is`);
      else note({ regiePid: null, regieSince: null });
      // The regie is gone. Only after a stop can it still be stopping in its group, and then loep stops too: the
      // next start of the site sweeps the folder. After a normal turn whatever stays in the group (a tunnel of a
      // start script) does not use it, and a run of many turns would otherwise keep a database for every turn.
      if (!(interrupted && agentRuns())) {
        if (dataHome !== null) removeDataHome(dataHome, log);
        fenced.close();
      }
      if (interrupted) {
        // Somebody stopped loep: no next turn and no next site. The run stays for resume.
        log(`regie onderbroken (code ${String(result.code)}${result.signal ? `, signaal ${result.signal}` : ""}, laatste stap ${step ?? "geen"}); de run blijft staan`);
        return settle({ phase: "gepauzeerd", pid: null, step, continues, toldNl: null });
      }

      const question = questionLeft(dir, null, log);
      const sealed = isSealed(run);
      const grew = runSnapshot(run) !== before;
      log(`regie stopt (code ${String(result.code)}${result.signal ? `, signaal ${result.signal}` : ""}, laatste stap ${step ?? "geen"})`);
      const half = question === null && !sealed;
      const error = step === null && result.code !== 0 ? lastErrorLine(transcriptPath(site), saidBefore) : null;
      if (error !== null) log(`de agent stopte met: ${error}`);
      // `verify` above kept loep busy for seconds, and a stop in that time has to be heard before the next turn.
      await letSignalsIn();
      if (stopped()) {
        endCommands();
        await waitWhile(commandsRun);
      }
      if (half && stopped()) {
        log("loep is gestopt: er komt geen volgende beurt; de run blijft staan");
        return settle({ phase: "gepauzeerd", pid: null, step, continues, toldNl: null });
      }
      const outage = half ? outageOf(choice.agent, transcriptSince(transcriptPath(site), saidBefore)) : null;
      const space = half && (grew || outage !== null) ? spaceProblemNl(freeGb(homeDir()), true) : null;
      if (space !== null) log(`geen volgende beurt: ${space}`);
      let failedNl: string | null = null;
      if (outage === null) outageSince = null;
      else if (space === null) {
        // Only a turn in which the model answered counts as one of the twenty: the others did nothing, and the
        // limit on the outage bounds them.
        if (outage.answered || outageSince === null) {
          outageSince = outage.answered ? Date.now() : turnSince;
          outageWaits = 0;
        }
        log(`storing van het model: ${outage.whyNl}`);
        if (outage.answered && continues >= MAX_CONTINUES) failedNl = `storing van het model: ${outage.whyNl}, en de ${String(MAX_CONTINUES)} beurten zijn op`;
        else {
          note({ step: "wacht op het model (storing)" });
          options.onStep?.("wacht op het model (storing)");
          const back = await modelIsBack(outageSince);
          if (stopped()) {
            endCommands();
            await waitWhile(commandsRun);
            log("loep is gestopt tijdens een storing van het model; de run blijft staan");
            return settle({ phase: "gepauzeerd", pid: null, step, continues, toldNl: null });
          }
          if (back) {
            if (outage.answered) continues += 1;
            resumeNl = continueNl(run);
            log(outage.answered ? `het model werkt weer: beurt ${continues} van ${MAX_CONTINUES}` : "het model werkt weer: loep geeft de regie haar beurt opnieuw");
            note({ continues, step });
            continue;
          }
          failedNl = `storing van het model: ${outage.whyNl}, ${lastedNl(Date.now() - outageSince)} lang`;
        }
        log(`${failedNl}; de run blijft staan. Ga verder als het model weer werkt, met: loep resume ${site.slug}`);
      }
      if (outage === null && half && grew && space === null && continues < MAX_CONTINUES) {
        continues += 1;
        resumeNl = continueNl(run);
        log(`de run is niet af en er is geen vraag: beurt ${continues} van ${MAX_CONTINUES}`);
        note({ continues, step });
        continue;
      }
      if (half && !grew && outage === null) log("de run is niet veranderd; nog een beurt zou hetzelfde kosten");
      const phase = question !== null ? "vraagt" : sealed ? "klaar" : "fout";
      const handouts = phase === "klaar" ? handOut(site.slug, run) : [];
      for (const file of handouts) log(`rapport: ${file}`);
      if (phase === "klaar" && handouts.length === 0) log("geen rapport om uit te geven: de run heeft geen evaluation.json, of handout faalde");
      log(`stand: ${phase}`);
      return settle({ phase, pid: null, toldNl: null, step: failedNl !== null ? failedNl : phase === "fout" && error !== null ? `start, fout van de agent: ${error}` : step, question, handouts, continues: phase === "klaar" || phase === "vraagt" ? 0 : continues });
    }
  } finally {
    // A throw after the timer exists leaves it behind otherwise, and loep would keep writing the warning
    // for a run it gave up on (review #783).
    clearInterval(spaceTimer);
  }
}

/**
 * A run that finished before loep handed reports out has none in its state; `run` and `meting` fill that
 * in without starting a regie. The copy is a second copy of the same report, and the state then knows it.
 */
export function handOutMissing(slug: string, known: SiteState): string[] {
  if (known.phase !== "klaar" || known.run === null || known.handouts.length > 0) return [];
  const handouts = handOut(slug, known.run);
  if (handouts.length > 0) updateSite(statePath(), slug, { handouts });
  return handouts;
}

/** Standing still on purpose: the run is kept, and `resume` goes on from it. */
export function pauseSite(slug: string): void {
  updateSite(statePath(), slug, { phase: "gepauzeerd", pid: null });
}
