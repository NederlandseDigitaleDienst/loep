import { existsSync, readdirSync, readFileSync } from "node:fs";
import { challengesNl } from "../lib/challenge.ts";
import { purposeForRun } from "../lib/purpose.ts";
import { BASIS_NL, criterionBasis, placeBasis, type Basis } from "../lib/basis.ts";
import { replaysNl } from "../lib/recordings.ts";
import { findingCutout, type CutoutContext } from "../lib/cutout.ts";
import { dirname, join } from "node:path";
import { approvedReads, frameStanding, type AcceptedGapDecider } from "../lib/sitemodel.ts";
import { readJson, sha256File } from "../lib/canonical.ts";
import { CARRIED_KEY, aiGeneratedMark, allCriteriaSorted, carryFindingIds, ESTABLISHED_BY_NL, idsAcrossVersionsNl, knownCommit, measuredWithProblems, OUTCOME_LABEL, markVendor, openCriteria, openPointsInFailedNl, outsideScopeNl, resolveCriterion, summarise, TRIAL_NAME, versionAccuracyProblems, type BrowserUse, type CriterionInput, type CriterionResult, type Evaluation, type PointAnswer, type RoundVerdicts, type VersionAccuracy } from "../lib/evaluation.ts";
import { matchFindings, sideOf } from "../lib/difference.ts";
import { keepEarlierRound } from "../lib/follow-up.ts";
import { keyCheckDeviates, keyCheckFor, keyCheckLinesNl } from "../lib/keycheck.ts";
import { documentScopeNl, evaluationDocuments, omittedByPageLimit, siteDocuments } from "../lib/documents.ts";
import { excludedPathNl, loginServicesLinked, pagesInScopeNl, siteAddressFor, siteOrigins, thirdPartiesOutOfScopeNl } from "../lib/origins.ts";
import { readJudgedOn } from "../lib/judged-on.ts";
import { type Manifest, stepStart, sweepToolchain, writeManifest } from "../lib/manifest.ts";
import { agentPhaseTimings } from "../lib/timing.ts";
import { sessionWatchAnswers } from "../lib/timelimits.ts";
import { stopSessionWatch } from "./watch-session.ts";
import { extensionUse } from "../lib/budget.ts";
import { loadAllProcedures, REPO_ROOT, runLimitsNl } from "../lib/procedures.ts";
import { reportedModels } from "../lib/models.ts";
import { loadRun } from "../lib/rundata.ts";
import { openPoint, passedOnPlace, sessionOfObservation, UNREACHABLE, waitsOnlyOnSending, type Verdict } from "../lib/verdict.ts";
import { loginNl, NOT_LOGGED_IN_NL } from "../lib/login.ts";
import { mailboxLimitationsNl } from "../lib/mailbox.ts";
import { secretLimitationsNl } from "../lib/secrets.ts";
import { challengesOfSweep, fixedReadsOfSweep, fixedReadsUsed, heldBackSearches, heldBackSearchNl, readsAllowedNl, refusedCoveredReads } from "../lib/reads.ts";
import { LOCAL_TEST_ENVIRONMENT_NL, WRITES_BLOCKED_NL, writesAllowedNl } from "../lib/writes.ts";
import { blockadesNl } from "../session/blockade.ts";
import { leftOutNl, unmeasuredPagesNl } from "../lib/left-out.ts";
import { slowedAfter429Nl } from "../lib/pace.ts";
import { unmeasuredPagesOf } from "../lib/sweep-coverage.ts";
import { METHODS } from "../instruments/methods/registry.ts";
import type { Gate } from "./gate.ts";
import { refuseWhileSealed } from "./verify.ts";
import { readEvaluation, writeEvaluation } from "./sign.ts";
import { mergeInto, mergeLineNl } from "./merge.ts";
import { summaryInto, summaryLineNl } from "./summarize.ts";
import { weighInto, weighingLineNl } from "./weigh.ts";
import { neededDocuments } from "../lib/exemption.ts";
import { adjustmentsFile, standingAdjustments, storedAdjustments, withdrawnFindings, withWithdrawn, type Adjustments, findingFingerprint } from "../lib/adjustment.ts";
import { countingVerdict, loadAnswers } from "./answer.ts";
import { earlierFinishOf, verdictStanding, isInstrumentRun, loadInstrumentIndex, circlePoints, crossLoops, loadObservations, NO_TASKS_NL, skippedForOutage, strandedFindings, unruledCrossPoints, type InstrumentTask, type MeasuredRecords } from "./instrument-tasks.ts";

export interface EvaluateOptions {
  run: string;
  name: string;
  organisation: string | null;
  model: string;
  /** Evaluation of an earlier round of the same site: findings that recur keep their identifier. */
  previous?: string | undefined;
  /** The address the report names for the site (`--url`); the scope stays that of the inventory. */
  url?: string | undefined;
  /** `--trial <name>`: the run tries out loep itself and is no audit of a release (#925). Once given, it stays on the evaluations after it. */
  trial?: string | undefined;
}

/** Where the measurement of each version of loep as a whole is kept, one file per version. */
export const VERSIONS_DIR = join(REPO_ROOT, "validatie", "versies");

/**
 * When this version of loep was last measured as a whole, from `validatie/versies/<version>.json`;
 * null when there is no such file. A file that is there but wrong stops the evaluation: the report
 * would otherwise say less, or more, than was measured.
 */
export function readVersionAccuracy(version: string, dir = VERSIONS_DIR): VersionAccuracy | null {
  const path = join(dir, `${version}.json`);
  if (!existsSync(path)) return null;
  const value = JSON.parse(readFileSync(path, "utf8")) as unknown;
  const problems = versionAccuracyProblems(value, version);
  if (problems.length > 0) throw new Error(`${path}: ${problems.join("; ")}`);
  const { measuredAt, againstNl, resultNl, agent, model, images } = value as VersionAccuracy;
  // Both or nothing: half of it says nothing about what was measured.
  return { version, measuredAt, againstNl, resultNl, ...(measuredWithProblems(value).length === 0 ? { agent: agent!.trim(), model: model!.trim(), ...(images === true ? { images } : {}) } : {}) };
}

/** Short uppercase prefix for finding identifiers, derived from the site name. */
export function sitePrefix(name: string): string {
  const letters = name.replace(/[^a-zA-Z]/g, "").toUpperCase();
  return (letters.slice(0, 4) || "SITE").padEnd(3, "X");
}

export interface GatheredVerdicts {
  verdicts: RoundVerdicts;
  /** Hash of each verdict file that counts. Slot "b" belonged to the second judge of the older chain; it stays so the shape of the file does not change. */
  hashes: Record<string, string | null>;
  /** What a person recorded about open points of the verdict that counts. */
  answers: PointAnswer[];
  /** See `CriterionInput.outsideHeldOpen`. */
  outsideHeldOpen?: boolean;
  /** What a person withdrew or adjusted at this criterion (#339). */
  adjustments?: Adjustments;
  /** Verdicts and answers that are there but do not count, each with the reason. */
  rejected: string[];
  /** Verdicts that count although the rules of now refuse them (see `VerdictStanding`), each with the first reason. */
  olderRules: string[];
}

/**
 * Everything that decides the outcome of one criterion, read from the run: the verdict of the
 * judge (slot "a"), the final verdict of the verifier, that of the finishing round when the
 * criterion had one, and the answers of a person to what was still open after that. A verdict
 * counts only with a stamp that matches the current dossier, procedure and prompt, on observations
 * the session process wrote, and when the rules of now accept it: any other is treated as absent.
 */
/**
 * Sessions that measured with other code than the run was made with, so the report does not name one version for all of it.
 * Only known commits are compared: a toolbox outside a git repository has none, and then nothing can be said to differ.
 */
export function otherCodeNl(runDir: string, runCommit: string | null): string[] {
  const commit = knownCommit({ commit: runCommit });
  if (commit === null) return [];
  const root = join(runDir, "observations");
  const byCommit = new Map<string, string[]>();
  for (const name of existsSync(root) ? readdirSync(root).sort() : []) {
    const file = join(root, name, "session.json");
    if (!existsSync(file)) continue;
    const used = knownCommit((JSON.parse(readFileSync(file, "utf8")) as { toolbox?: { commit: string | null } }).toolbox);
    if (used && used !== commit) byCommit.set(used, [...(byCommit.get(used) ?? []), name]);
  }
  return [...byCommit].map(([used, sessions]) => `${sessions.length === 1 ? "De sessie" : "De sessies"} ${sessions.join(", ")} ${sessions.length === 1 ? "is" : "zijn"} gedaan met loep commit ${used.slice(0, 12)}, de rest van het onderzoek met commit ${commit.slice(0, 12)}.`);
}

/** How the task of an agent says that a point outside the scope leaves nothing open (templates/bevinding.md, #965). */
const OUTSIDE_HOLDS_NOTHING_NL = /`buiten de afbakening:` en houdt niets open/;

/** How `rejected` names a verdict whose stamp holds and that does not count all the same (#178). */
const REFUSED = { origin: "observation not from the session process", rules: "refused by the rules" } as const;

export async function gatherVerdicts(runDir: string, task: InstrumentTask, observations = loadObservations(runDir)): Promise<GatheredVerdicts> {
  const verdicts: RoundVerdicts = { a: null, final: null };
  const hashes: Record<string, string | null> = { a: null, b: null, final: null };
  const rejected: string[] = [];
  const olderRules: string[] = [];
  for (const [round, slot, part] of [["judge", "a", task.judge], ["final", "final", task.verify], ["finish", "finish", task.finish ?? null]] as const) {
    if (!part || !existsSync(join(runDir, part.output))) continue;
    const standing = await verdictStanding(runDir, task, round, observations);
    if (!standing.counts) {
      rejected.push(standing.why === "stamp" ? `${task.criterion}/${round}: no current stamp` : `${task.criterion}/${round}: ${REFUSED[standing.why]}: ${standing.detailNl}`);
      continue;
    }
    if (standing.olderRulesNl) olderRules.push(`${task.criterion}/${round}: ${standing.olderRulesNl}`);
    verdicts[slot] = await readJson<Verdict>(join(runDir, part.output));
    hashes[slot] = await sha256File(join(runDir, part.output));
  }
  // A finishing round that ran again with `tasks --again`: the verdict of the round before it is kept, to show what stood before.
  const earlierFinish = task.finish?.earlier?.at(-1);
  if (verdicts.finish && earlierFinish && existsSync(join(runDir, earlierFinish))) verdicts.finishBefore = await readJson<Verdict>(join(runDir, earlierFinish));
  const current = await countingVerdict(runDir, task, observations);
  const { answers, stale } = await loadAnswers(runDir, task.criterion, current);
  if (stale > 0) rejected.push(`${task.criterion}/answer: ${stale} given to an earlier verdict`);
  const { staleOutcome, ...adjustments } = standingAdjustments(await storedAdjustments(runDir, task.criterion), current?.sha256 ?? null);
  if (staleOutcome) rejected.push(`${task.criterion}/adjust: the outcome was adjusted at an earlier verdict`);
  // What the agent of the verdict that counts was told about a point outside the scope stands in its task. Without it nobody knows, and the point keeps the criterion open.
  const counting = verdicts.finish ? task.finish : task.verify;
  const told = counting && existsSync(join(runDir, counting.prompt)) ? readFileSync(join(runDir, counting.prompt), "utf8") : null;
  return { verdicts, hashes, answers, rejected, olderRules, ...(adjustments.outcome || adjustments.withdrawals.size > 0 ? { adjustments } : {}), ...(counting && (told === null || !OUTSIDE_HOLDS_NOTHING_NL.test(told)) ? { outsideHeldOpen: true } : {}) };
}

/** The name of the trial on the evaluation that is in the run, or undefined. */
function trialOfRun(runDir: string): string | undefined {
  const file = join(runDir, "evaluation.json");
  if (!existsSync(file)) return undefined;
  try {
    const trial = (JSON.parse(readFileSync(file, "utf8")) as { trial?: unknown }).trial;
    return typeof trial === "string" && TRIAL_NAME.test(trial) ? trial : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The inputs of the criteria with the moved findings no round decided on (`strandedFindings`, #817).
 * Where such a finding stands depends on whether the criterion it was moved to fails, so that is
 * resolved first without them. The candidate that carried a finding to the criterion it now stands
 * at is no open point there as well. In the same order as `inputs`.
 */
export function withStrandedFindings(inputs: CriterionInput[], passing: Map<string, RoundVerdicts>, records: MeasuredRecords, prefix: string): CriterionInput[] {
  // By what the agents found: where a moved finding stands does not change when a person withdraws another one (#339).
  const failing = new Set(inputs.filter(({ adjustments: _adjustments, ...input }) => resolveCriterion(input, prefix).outcome === "failed").map((input) => input.criterion.id));
  const stranded = strandedFindings(passing, records, (id) => failing.has(id));
  return inputs.map((input) => {
    const here = stranded.filter((entry) => entry.criterion === input.criterion.id);
    if (here.length === 0) return input;
    const carried = new Set(here.flatMap((entry) => entry.carriers));
    return { ...input, unruledNl: (input.unruledNl ?? []).filter((point) => !carried.has(passedOnPlace(point)?.id ?? "")), stranded: here.map(({ finding, move }) => ({ finding, move })) };
  });
}

export async function evaluate(options: EvaluateOptions): Promise<Evaluation> {
  const startedAt = stepStart();
  const run = await loadRun(options.run);
  // The address the report names for the site; a wrong --url stops here, before any work.
  const address = siteAddressFor(run.inventory.baseUrl, { url: options.url, loggedIn: Boolean(run.login) });
  if (options.trial !== undefined && !TRIAL_NAME.test(options.trial)) throw new Error(`--trial "${options.trial}" is geen naam voor een proef: één woord van kleine letters, cijfers en streepjes, hoogstens 40 tekens, zoals procedures-877. De naam komt op het meetblad; noem er de site niet in.`);
  // A trial stays one: an evaluation made again without --trial keeps the name of the one before it.
  const trial = options.trial ?? trialOfRun(options.run);
  const manifest = await readJson<Manifest>(join(options.run, "manifest.json"));
  // A run is judged with instruments: one judge per criterion, then a verifier who writes the final verdict.
  if (!isInstrumentRun(options.run)) throw new Error(NO_TASKS_NL);
  const { tasks: instrumentTasks, templates } = await loadInstrumentIndex(options.run);
  const observations = loadObservations(options.run);
  const labelOfUrl = new Map(run.pages.map((page) => [page.item.url, page.label]));
  const cutoutContext: CutoutContext = { runDir: options.run, records: observations.records, pages: run.pages.map((page) => ({ label: page.label, url: page.item.url, dir: page.dir })) };
  const { procedures } = loadAllProcedures();
  const prefix = sitePrefix(options.name);

  // The watch on the session stops here: what it saw is final from now on.
  const watch = stopSessionWatch(options.run);
  // Documents: what was found, what was read and what was not, and which are under the exemption for old office files.
  const population = run.sample.documentPopulation;
  const documents = population ? evaluationDocuments(run.documents ?? [], population, procedures.filter((procedure) => procedure.evidence.includes("documents")).map((procedure) => procedure.id), neededDocuments(options.run)) : null;
  const exemptDocuments = new Map((documents?.items ?? []).flatMap((item): [string, string][] => (item.exempt ? [[item.label, item.lastModified!]] : [])));
  const criteria: CriterionResult[] = [];
  const rejected: string[] = [];
  const olderRules: string[] = [];
  const readAloud = voiceOverSessions(observations.records);
  const gatheredAll = new Map<string, GatheredVerdicts>();
  for (const task of instrumentTasks) gatheredAll.set(task.criterion, await gatherVerdicts(options.run, task, observations));
  // What each round saw that belongs to another criterion: the verdicts there have to have ruled on it.
  const passing = new Map(await Promise.all(instrumentTasks.map(async (task) => [task.criterion, { ...gatheredAll.get(task.criterion)!.verdicts, earlierFinish: await earlierFinishOf(options.run, task) }] as const)));
  // What each criterion is judged on, before the moved findings: whether a criterion fails decides where those stand (#817).
  const inputs = allCriteriaSorted().map((criterion) => {
    const procedure = procedures.find((entry) => entry.id === criterion.id);
    const instrumentTask = instrumentTasks.find((entry) => entry.criterion === criterion.id);
    // The judge's verdict is slot "a". Only the verifier's verdict gives an outcome, or after it that of the finishing round.
    const gathered: GatheredVerdicts = gatheredAll.get(criterion.id) ?? { verdicts: { a: null, final: null }, hashes: { a: null, b: null, final: null }, answers: [], rejected: [], olderRules: [] };
    const { verdicts, hashes } = gathered;
    rejected.push(...gathered.rejected);
    olderRules.push(...gathered.olderRules);
    const input: CriterionInput = {
      criterion,
      verdicts,
      // The open point about the duration of the session is closed by the watch, when it finished without the session running out.
      answers: criterion.id === "2.2.1" ? [...gathered.answers, ...sessionWatchAnswers(watch, (verdicts.finish ?? verdicts.final)?.missingNl ?? [])] : gathered.answers,
      ...(gathered.outsideHeldOpen ? { outsideHeldOpen: true } : {}),
      ...(gathered.adjustments ? { adjustments: gathered.adjustments } : {}),
      // A limit that says no screen reader was used, or nobody logged in, holds only when that is so for this criterion in this run.
      procedure: procedure ? { version: procedure.version, sha256: procedure.sha256, class: procedure.class, limitsNl: procedure.limitsNl === null ? null : runLimitsNl(procedure.limitsNl, { screenReader: [instrumentTask?.judge.session, instrumentTask?.verify?.session, instrumentTask?.finish?.session].some((session) => session !== undefined && readAloud.has(session)), loggedIn: Boolean(run.login) }) } : null,
      provenance: { dossierSha256: instrumentTask?.dossierSha256 ?? null, verdictSha256: hashes },
      // Also for a criterion outside the run (`tasks --only`): what was passed on to it stays an open point.
      unruledNl: [...unruledCrossPoints(passing, criterion.id, [verdicts.final, verdicts.finish], observations.records), ...circlePoints(passing, criterion.id, observations.records)],
      // What this criterion and another passed on to each other: looked at by both, and open at neither.
      loops: crossLoops(passing, criterion.id, observations.records).loops,
      outage: instrumentTask !== undefined && !verdicts.finish && skippedForOutage(options.run, instrumentTask),
    };
    return { instrumentTask, verdicts, input };
  });
  const oldDocuments = new Map((documents?.items ?? []).flatMap((item): [string, string][] => (item.exempt || item.needed ? [[item.label, item.lastModified!]] : [])));
  const placed = withStrandedFindings(inputs.map(({ input }) => ({ ...input, exemptDocuments, oldDocuments })), passing, observations.records, prefix);
  for (const [at, { instrumentTask, verdicts }] of inputs.entries()) {
    const resolved = resolveCriterion(placed[at]!, prefix);
    const withdrawnHere = resolved.withdrawnFindings ?? [];
    const lost = (placed[at]!.adjustments?.withdrawals.size ?? 0) - new Set(withdrawnHere.map(findingFingerprint)).size;
    if (lost > 0) rejected.push(`${resolved.id}/adjust: ${lost} withdrawn at an earlier verdict, or on a document that does not count (${adjustmentsFile(resolved.id)})`);
    // The findings in the evaluation are those of the verdict that counts: the finishing round's when there is one.
    const counted = verdicts.finish ?? verdicts.final;
    if (instrumentTask && counted && (counted.verification || counted.finish)) {
      // Where a finding is, read from the observations it cites; and whether it was seen again from a fresh page.
      const checks = counted.verification?.findings ?? [];
      const repeats = counted.finish?.findings ?? [];
      for (const finding of [...resolved.findings, ...(resolved.exemptFindings ?? []), ...withdrawnHere]) {
        // One the verifier confirmed stands next to the verdict of a finishing round that judged the rest (#964).
        const carried = finding.key?.startsWith(CARRIED_KEY) ?? false;
        const key = carried ? finding.key!.slice(CARRIED_KEY.length) : finding.key;
        const targets = new Map<string, { page: string; path: string[]; state: string | null }>();
        for (const ref of finding.evidence) {
          const record = observations.records.get(ref);
          if (!record?.target?.path?.length || !record.page) continue;
          const target = { page: labelOfUrl.get(record.page.url) ?? record.page.url, path: record.target.path, state: (record.state?.steps?.length ?? 0) > 0 ? (record.state?.id ?? null) : null };
          targets.set(JSON.stringify(target), target);
        }
        if (targets.size > 0) finding.targets = [...targets.values()];
        // A piece of a screenshot of the run that shows the element, for the report; none when no picture has its box.
        const cutout = findingCutout(finding, cutoutContext);
        if (cutout) finding.cutout = cutout;
        // A moved finding was not verified at this criterion: what happened to it, `moved` says (#817).
        if (finding.moved) continue;
        const check = (carried ? (verdicts.final?.verification?.findings ?? []) : checks).find((entry) => entry.key === key);
        const repeat = repeats.find((entry) => entry.key === key);
        // After the finishing round no verifier comes: its agent showed the finding twice itself, and the report says so.
        // A finding the verifier added itself was seen twice by the verifier and by nobody else; in a verdict from before that was asked, once.
        const added = (verdicts.final?.verification?.added ?? []).find((entry) => entry?.key === key);
        finding.verification = counted.finish && !carried ? { status: "repeated", evidence: repeat?.repeated ?? [] } : check?.reproduced ? { status: "reproduced", evidence: check.evidence } : added ? { status: "added", evidence: added.repeated } : { status: "unverified", evidence: [] };
      }
    }
    // Which elements of the vendor a finding touches. Where it is does not say whose fault it is, so the owner stays
    // what the judge said, unless the advice is about the inside of such an element: that only the vendor can change.
    const vendor = run.inventory.vendor;
    if (vendor) for (const finding of [...resolved.findings, ...withdrawnHere]) markVendor(finding, vendor);
    // What the outcome rests on, from what the verdict cites (#318).
    resolved.basis = criterionBasis(resolved, observations.index);
    resolved.placeBasis = resolved.observations.map((observation) => placeBasis(observation.evidence, observations.index));
    criteria.push(resolved);
  }

  const earlier = options.previous ? await readEvaluation(options.previous) : undefined;

  // Which criteria got their outcome from the finishing round, and which from a person.
  // A criterion the finishing round left open was not established by it, so it is not counted here.
  const finished = criteria.filter((criterion) => criterion.established?.by === "finishing" && criterion.outcome !== "cantTell").map((criterion) => criterion.id);
  const byPerson = criteria.filter((criterion) => criterion.established?.by === "person").map((criterion) => criterion.id);
  const adjusted = criteria.filter((criterion) => criterion.adjustment).map((criterion) => criterion.id);
  const answered = criteria.some((criterion) => (criterion.answers ?? []).length > 0);

  const technologies = new Set<string>(["HTML", "CSS", "JavaScript"]);
  if (run.inventory.totals.shadowRoots) technologies.add("Web Components (shadow DOM)");
  if (run.pages.some((page) => page.facts.images.some((image) => image.tag === "svg"))) technologies.add("SVG");
  if (run.pages.some((page) => [...page.facts.controls, ...page.facts.links, ...page.facts.landmarks].some((element) => element.roleAttr || element.ariaLabel))) technologies.add("WAI-ARIA");

  // The other browsers that answered as a second opinion in a session: which, which version, for what and how often.
  const secondBrowsers = secondBrowserUse(observations.records);
  // Every implementation that answered a measurement in a session: what, which version, for what and how often. Read from the observations, so it lists what was used and not what happened to be installed.
  const QUESTION_NL: Record<string, string> = { name: "naam, rol en toestand", ax: "naam, rol en toestand", rules: "toetsregels", contrast: "contrast", target: "aanwijsgebied", taborder: "Tab-volgorde", focus: "focusaanduiding", ocr: "tekst in beeld", lang: "taal", source: "geldige HTML", motion: "beweging", media: "video en geluid", document: "documenten van de site", order: "volgorde in code en beeld", reflow: "reflow op 320 pixels", spacing: "tekstafstand", zoom: "vergroten tot 200%", speak: "volgens de standaard voorgelezen", forced: "geforceerde kleuren en meer contrast", distinct: "kleur als enig onderscheid", voiceover: "voorgelezen door een echte schermlezer (VoiceOver met Safari)" };
  // The licence of each implementation comes from the register of methods, so it does not depend on a session having asked for the list.
  const licences = new Map(METHODS.map((method) => [method.implementation, method.licence]));
  const instruments: NonNullable<Evaluation["instruments"]> = implementationUse(observations.records)
    .sort((a, b) => a.implementation.localeCompare(b.implementation) || String(a.version).localeCompare(String(b.version)))
    .map((entry) => ({ implementation: entry.implementation, version: entry.version, licence: licences.get(entry.implementation) || null, usedForNl: [...new Set([...entry.commands].sort().map((command) => QUESTION_NL[command] ?? command))], measurements: entry.measurements }));
  const screenReader = screenReaderUse(instruments);
  // The programs that measured the documents of the sample ran outside a session: the step in the manifest names them.
  const documentStep = [...manifest.steps].reverse().find((step) => step.command === "documents") as { read?: number; tools?: { implementation: string; version: string | null; licence: string }[] } | undefined;
  for (const tool of documentStep?.tools ?? []) if (tool.version) instruments.push({ implementation: tool.implementation, version: tool.version, licence: tool.licence, usedForNl: ["documenten van de site"], measurements: documentStep?.read ?? 0 });

  const browsersUsed = browserUse(manifest.browser.version, secondBrowsers);
  const browsersNl = repeatedInBrowsersNl(secondBrowsers);

  // An inventory from before documents were looked for says what it said then.
  const searchedForDocuments = run.inventory.documents !== undefined;
  // The origins of the site: one in most runs, more when the inventory was given --also-origin.
  const origins = siteOrigins(run.inventory);
  const documentScope = searchedForDocuments ? documentScopeNl(documents, origins, siteDocuments(run.inventory).elsewhere, omittedByPageLimit(run.inventory.skipped ?? [])) : null;

  // The read rules of the site model, and the fixed rules of loep that let a request through in a session or the sweep of this run.
  const readsOfRun = [
    ...(run.reads ?? []).map((rule) => ({ method: rule.method, origin: rule.origin, path: rule.path, service: rule.service, reasonNl: rule.reasonNl })),
    ...fixedReadsUsed([...(observations.records.values() as Iterable<{ reads?: { rule: string; fixed?: true }[] }>), fixedReadsOfSweep(options.run)]).map((rule) => ({ method: rule.method, origin: rule.origin, path: rule.path, ...("query" in rule && rule.query ? { query: rule.query } : {}), reasonNl: rule.reasonNl, fixed: true as const, ...("extra" in rule && rule.extra ? { extra: true as const } : {}), ...("testEnvironment" in rule ? { testEnvironment: true as const } : {}) })),
  ];
  // Cloudflare's check went past the guard for sending, in a session and in the sweep: the report names every request of it (#914).
  const challengesPassedNl = challengesNl([
    ...[...(observations.records.values() as Iterable<{ challenges?: { method: string; url: string }[] }>)].flatMap((record) => record.challenges ?? []),
    ...challengesOfSweep(options.run),
  ]);
  // A 429 that made the run go slower: the site asked for less traffic, and the run gave it (#749).
  const slowedNl = slowedAfter429Nl(options.run);
  const unmeasuredPages = unmeasuredPagesOf(run).map((entry) => ({ label: entry.label, url: entry.item.url, reasonNl: entry.error.slice(0, 160) }));
  const limitations = [
    browsersNl,
    screenReader.limitationNl,
    `Versturen van formulieren: ${run.writes ? writesAllowedNl(run.writes) : WRITES_BLOCKED_NL}.`,
    ...(readsAllowedNl(readsOfRun) ? [`Leesverzoeken: ${readsAllowedNl(readsOfRun)}.`] : []),
    ...(challengesPassedNl ? [`${challengesPassedNl}.`] : []),
    // A site that blocked the run: what the sessions could not ask any more is missing.
    ...blockadesNl(options.run),
    ...(slowedNl ? [slowedNl] : []),
    "De beoordeling per criterium is gedaan door een taalmodel, op basis van bewijs dat scripts hebben verzameld en van eigen waarnemingen met meetinstrumenten. Elke handeling en meting van het model is vastgelegd als waarneming en kan worden nagespeeld.",
    "Metingen zijn gedaan op de pagina's van de steekproef, met meldingen open en gesloten, en met de onderdelen geopend die een verkenner vooraf heeft vastgelegd. Een onderdeel dat de verkenner niet vond of niet open kreeg, is door de scripts niet gemeten. Het model heeft zelf in een steekproef van pagina's en toestanden gekeken en gemeten, niet op elke pagina in elke toestand.",
    // Whose observations these are, and which verdicts the rules of now would refuse: what could not be checked is said (#178).
    ...observations.origin.notesNl(),
    ...(olderRules.length > 0 ? [olderRulesNl(olderRules.map((entry) => entry.split(":")[0]!))] : []),
    ...(unmeasuredPages.length > 0 ? [unmeasuredPagesNl(unmeasuredPages, run.sample.items.length)] : []),
    ...leftOutNl(run.inventory.skipped ?? []),
    run.login ? `${loginNl(run.login)}.` : NOT_LOGGED_IN_NL,
    ...mailboxLimitationsNl(options.run),
    ...secretLimitationsNl(options.run),
    ...(documentScope ? documentScope.limitationsNl : ["Pdf-bestanden en andere documenten die geen webpagina zijn, zijn niet beoordeeld; zie de scope."]),
    "Video en geluid zijn alleen beluisterd en bekeken als het bestand op te halen of de stream op te nemen was en de hulpprogramma's daarvoor aanwezig waren, ook in een speler in een ingesloten venster. Van een stream van meer dan 45 seconden zijn vijf momenten opgenomen. Spraak en tekst in beeld zijn herkend door software, die fouten maakt, en de flitsmeting is een benadering van de norm.",
    ...(finished.length > 0
      ? [`Bij ${finished.length === 1 ? "1 criterium" : `${finished.length} criteria`} (${finished.join(", ")}) is het oordeel vastgesteld in een aanvullende meting, nadat het eerst open bleef door een beperking van het onderzoek, of nadat twee beoordelaars in hetzelfde beeld iets anders zagen. Die meting is niet nog eens gecontroleerd: een bevinding is daar twee keer door dezelfde beoordelaar vastgelegd, de tweede keer vanaf een verse pagina, en een goedkeuring is niet door een tweede beoordelaar aangevallen.`]
      : []),
    ...(byPerson.length > 0
      ? [`Bij ${byPerson.length === 1 ? "1 criterium" : `${byPerson.length} criteria`} (${byPerson.join(", ")}) is de uitkomst vastgesteld door een persoon, niet door een instrument. Het onderzoek heeft dat antwoord vastgelegd en niet gecontroleerd; de functie van die persoon staat bij het criterium.`]
      : []),
    ...withdrawnLinesNl(criteria),
    ...criteria.filter((criterion) => criterion.procedure?.limitsNl).map((criterion) => `${criterion.id} ${criterion.titleNl}: ${criterion.procedure!.limitsNl}`),
  ];

  // Only in a run with a site model: the states each page was measured in besides the way it loads.
  const { siteModel, siteStates } = run;
  const measuredStates =
    siteModel && siteStates
      ? Object.fromEntries(
          run.pages.map((page) => {
            const type = siteModel.pageTypes.find((entry) => entry.pages.includes(page.item.url));
            return [page.label, siteStates.states.filter((state) => state.reached && type !== undefined && state.pageTypes.includes(type.id)).map((state) => state.id)];
          }),
        )
      : undefined;

  // What each embedded frame is and whether it counts: what counts first, as the site model has them.
  const scopeFrames = (siteModel?.frames ?? [])
    .map((frame) => ({ address: frame.address, descriptionNl: frame.descriptionNl, kindNl: frameStanding(frame).labelNl, standingNl: frameStanding(frame).standingNl, counts: frameStanding(frame).counts, reasonNl: frame.reasonNl ?? null, decidedBy: frame.decidedBy ?? null }))
    .sort((a, b) => Number(b.counts) - Number(a.counts));

  // What the explorer wrote about the site as a whole; an older site model has no such text.
  const description = siteModel?.descriptionNl?.trim() || null;
  const gatePath = join(options.run, "gate.json");
  const gate = existsSync(gatePath) ? await readJson<Gate>(gatePath) : null;
  const gateSummary = gate
    ? { sufficient: gate.sufficient, checks: gate.checks.length, checksPassed: gate.checks.filter((check) => check.ok).length, exploreRounds: gate.exploreRound, acceptedNl: gate.accepted.map(gateLineNl), limitationsNl: gate.limitations.map(gateLineNl), ...(gate.review?.answered ? { review: { sheets: gate.review.sheets.length, pageTypesWithoutSheet: gate.review.withoutSheet.length } } : {}) }
    : null;

  // Which model each agent said it ran on, per role. Nothing in the run can confirm it.
  const agentModels = await reportedModels(options.run);
  // How often an agent added to its own budget, per role: a run where that happens often has budgets that do not fit.
  const extensions = extensionUse(options.run);

  const sweep = sweepToolchain(options.run, manifest.toolbox);
  const evaluation: Evaluation = {
    schema: "loep/evaluation/1",
    site: { name: options.name, baseUrl: run.inventory.baseUrl, ...(address !== undefined ? { address } : {}), ...(origins.length > 1 ? { origins } : {}), organisation: options.organisation, ...(description ? { descriptionNl: description } : {}) },
    ...(run.inventory.vendor ? { vendor: run.inventory.vendor } : {}),
    evaluatedAt: manifest.steps.find((step) => step.command === "collect")?.at ?? new Date().toISOString(),
    method: {
      name: "WCAG-EM",
      version: "2.0",
      url: "https://www.w3.org/TR/WCAG-EM-2/",
      typeNl: "Automatisch onderzoek: regel-engines, scripts die het gedrag in de browser meten, een verkenning en een rondgang per paginatype door een taalmodel, beoordeling per criterium door een taalmodel met meetinstrumenten, en een tweede ronde waarin een andere agent elke bevinding moet bevestigen.",
      deviationsNl: [
        "Stap 4 (beoordelen) is niet door een mens uitgevoerd maar door een taalmodel, volgens een vaste procedure per criterium.",
        ...(run.sample.method === "census" ? [run.sample.populationSource === "list" ? "Er is geen steekproef getrokken: alle pagina's van de opgegeven lijst zijn onderzocht. Pagina's buiten die lijst zijn niet bekeken." : "Er is geen steekproef getrokken: alle pagina's van de site zijn onderzocht."] : []),
        // WCAG-EM step 3 asks for pages drawn at random next to the ones chosen; a list given as the sample has none (#898).
        ...(run.sample.method === "fixed-list" ? ["Er zijn geen willekeurig getrokken pagina's: de steekproef is een vooraf opgegeven lijst. WCAG-EM vraagt naast gericht gekozen pagina's ook een willekeurige keuze."] : []),
        `Volledige processen (stap 3c) zijn alleen onderzocht voor zover de verkenner ze als reeks stappen kon vastleggen.${run.writes ? "" : " Een proces stopt voor het versturen."}`,
        screenReader.deviationNl,
        ...otherCodeNl(options.run, manifest.toolbox.commit),
        ...(trial ? [`Deze run is een proef (${trial}): ze toetst loep zelf, zoals een procedure of een opdracht die nog niet is uitgebracht. Ze is geen onderbouwing voor een toegankelijkheidsverklaring.`] : []),
      ],
    },
    standards: { wcag: ["WCAG 2.2 niveau A en AA", "WCAG 2.1 niveau A en AA"], en301549: documents ? "EN 301 549 v3.2.1, hoofdstuk 9 (webpagina's) en hoofdstuk 10 (documenten)" : "EN 301 549 v3.2.1, hoofdstuk 9" },
    scope: {
      includedNl: [pagesInScopeNl(origins, run.inventory.baseUrl), ...(documentScope?.includedNl ?? [])],
      excludedNl: [
        thirdPartiesOutOfScopeNl(loginServicesLinked(run.pages.flatMap((page) => [...page.facts.links, ...page.facts.controls]))),
        // The parts of the site the run left out on purpose (inventory --exclude-path): a choice of scope, not a page without findings.
        ...(run.inventory.excludedPaths ?? []).map((each) => excludedPathNl(each.path, each.found)),
        // What a verdict named as outside the run: said here, because it holds no criterion open (#965).
        ...outsideScopeNl(criteria),
        ...(documentScope ? documentScope.excludedNl : ["Pdf-bestanden en andere documenten die geen webpagina zijn, ook als ze op de site zelf staan"]),
      ],
      ...(scopeFrames.length > 0 ? { frames: scopeFrames } : {}),
    },
    sample: run.sample,
    ...(unmeasuredPages.length > 0 ? { unmeasuredPages } : {}),
    purpose: purposeForRun(options.run),
    ...(trial ? { trial } : {}),
    baseline: {
      browsers: [
        { name: "Chromium (Chrome for Testing)", version: manifest.browser.version, engine: secondBrowsers.length > 0 ? "Blink; alle metingen" : "Blink" },
        ...secondBrowsers.map((entry) => ({ name: SECOND[entry.browser].name, version: entry.version, engine: `${SECOND[entry.browser].engine}; alleen voor het herhalen van ${whatOf(entry)} (${entry.count} metingen)` })),
      ],
      assistiveTechnology: screenReader.assistiveTechnology,
      noteNl: screenReader.noteNl,
    },
    browsers: browsersUsed,
    technologies: [...technologies].sort(),
    toolchain: { toolbox: manifest.toolbox, runtime: manifest.runtime, packages: manifest.packages, browser: manifest.browser, rendering: manifest.rendering },
    ...(sweep ? { sweepToolchain: sweep } : {}),
    ...(instruments.length > 0 ? { instruments } : {}),
    aiGenerated: aiGeneratedMark({ model: options.model, models: agentModels }, criteria),
    versionAccuracy: readVersionAccuracy(manifest.toolbox.version),
    judgedOn: readJudgedOn(options.run),
    judgment: { model: options.model, ...(agentModels.length > 0 ? { models: agentModels } : {}), ...(extensions.length > 0 ? { extensions } : {}), rounds: ["rondgang per paginatype", "beoordeling met instrumenten", "verificatie en eindoordeel", ...(criteria.some((criterion) => criterion.rounds.finish !== undefined) ? ["afmaakronde voor wat het onderzoek zelf open liet"] : []), ...(answered ? ["antwoorden van een persoon op open punten"] : []), ...(adjusted.length > 0 || criteria.some((criterion) => criterion.withdrawnFindings) ? ["bijstelling door een persoon"] : [])], promptTemplates: templates },
    criteria,
    summary: summarise(criteria),
    limitationsNl: limitations,
    ...(measuredStates ? { measuredStates } : {}),
    ...(documents ? { documents } : {}),
    chain: { kind: "instruments", gate: gateSummary, writes: { allowed: Boolean(run.writes), noteNl: run.writes ? [writesAllowedNl(run.writes), replaysNl(options.run)].filter(Boolean).join(". ") : WRITES_BLOCKED_NL, ...(run.writes?.local ? { local: true as const } : {}) }, ...(readsOfRun.length > 0 ? { reads: readsOfRun } : {}) },
    signature: null,
  };
  if (earlier) {
    // A finding at the same place under the same criterion keeps its identifier.
    const result = carryFindingIds(criteria, matchFindings(sideOf(withWithdrawn(evaluation)), sideOf(withWithdrawn(earlier))));
    process.stderr.write(`${result.carried} bevindingen houden hun identificatie, ${result.fresh} zijn nieuw\n`);
    // Only a signed evaluation is named in the report: nobody can look up a concept.
    await keepEarlierRound(evaluation, earlier, dirname(options.previous!));
  }
  // The guard at the start of the command saw an unsealed run; the seal may have appeared since. Checked here, before
  // mergeInto writes the first file into the run, so the race cannot leave half a change behind the seal.
  await refuseWhileSealed(options.run, "evaluation.json");
  // Findings about the same place become one defect; the findings themselves stay as they are.
  const merged = await mergeInto(options.run, evaluation, earlier);
  process.stderr.write(`${merged.defects} gebreken uit ${merged.findings} bevindingen\n${merged.findings > 0 ? `${mergeLineNl(merged)}\n` : ""}`);
  // A weighing that was validated against exactly these defects sets their severity; without one the judges' stands.
  const weighed = await weighInto(options.run, evaluation);
  if (weighed.findings > 0) process.stderr.write(`${weighingLineNl(weighed)}\n`);
  // The summary for the leadership counts only for the report it was written from: after anything changed it is written again.
  const summarized = await summaryInto(options.run, evaluation);
  process.stderr.write(`${summaryLineNl(summarized)}\n`);
  // A run on one of loep's test sites lays its judgement against that site's key. A real site has no
  // key, so its evaluation is not touched by this (#781).
  const keyCheck = await keyCheckFor(options.run, evaluation);
  if (keyCheck !== null) {
    evaluation.keyCheck = keyCheck;
    for (const line of keyCheckLinesNl(keyCheck, evaluation)) process.stderr.write(`${line}\n`);
    if (keyCheckDeviates(keyCheck)) process.stderr.write("LET OP: de uitkomst wijkt af van de sleutel van de testsite. De run gaat door, want een meting mag met opzet van de sleutel afwijken.\n");
  }
  await writeEvaluation(join(options.run, "evaluation.json"), evaluation);
  const based = (basis: Basis): number => criteria.filter((criterion) => criterion.basis === basis).length;
  process.stdout.write(`zekerheid: ${based("measured")} criteria ${BASIS_NL.measured}, ${based("observed")} ${BASIS_NL.observed}, ${based("person")} ${BASIS_NL.person}, ${based("open")} open\n`);
  for (const problem of rejected) process.stderr.write(`rejected ${problem}\n`);
  // A verdict that no longer belongs to its task does not count, and its criterion has no outcome: say so where it is read, with what to do (#318).
  const stale = rejected.filter((problem) => problem.endsWith(": no current stamp")).map((problem) => problem.split(":")[0]!);
  for (const why of ["origin", "rules"] as const) {
    const refused = rejected.filter((problem) => problem.includes(`: ${REFUSED[why]}: `)).map((problem) => problem.split(":")[0]!);
    if (refused.length > 0) process.stdout.write(`LET OP: ${refused.length === 1 ? "een oordeel telt" : `${refused.length} oordelen tellen`} niet, want ${refused.length === 1 ? "het" : "ze"} ${why === "origin" ? `${refused.length === 1 ? "rust" : "rusten"} op een waarneming die het sessieproces niet schreef` : `${refused.length === 1 ? "voldoet" : "voldoen"} niet aan de regels van deze versie van loep`} (${refused.join(", ")}). De regels met "rejected" zeggen waarom. Draai tasks opnieuw: dat zet de opdracht opnieuw klaar.\n`);
  }
  for (const entry of olderRules) process.stderr.write(`onder oudere regels ${entry}\n`);
  for (const note of observations.origin.notesNl()) process.stderr.write(`herkomst: ${note}\n`);
  if (stale.length > 0) {
    // stale holds "<criterion>/<round>": only a criterion that ended without an outcome lost it to this; at another a later round still counts (#361).
    const lost = [...new Set(stale.map((entry) => entry.split("/")[0]!))].filter((id) => criteria.find((criterion) => criterion.id === id)?.outcome === "untested");
    const lostNl = lost.length === 0 ? " Een latere ronde telt wel, dus elk criterium heeft nog een uitkomst." : ` ${lost.length === 1 ? `Criterium ${lost[0]} heeft` : `De criteria ${lost.join(", ")} hebben`} daardoor geen uitkomst.`;
    process.stdout.write(`LET OP: ${stale.length === 1 ? "een oordeel telt" : `${stale.length} oordelen tellen`} niet, want ${stale.length === 1 ? "het hoort" : "ze horen"} bij een eerdere opdracht of een eerder dossier (${stale.join(", ")}).${lostNl} Draai tasks opnieuw: dat zet de opdracht opnieuw klaar.\n`);
  }
  // Per criterion who or what established the outcome: counted here, and said for every one that is not the verifier's.
  const by = (kind: keyof typeof ESTABLISHED_BY_NL): CriterionResult[] => criteria.filter((criterion) => criterion.established?.by === kind);
  const shown = (list: CriterionResult[]): string => list.map((criterion) => `${criterion.id} ${OUTCOME_LABEL[criterion.outcome].toLowerCase()}`).join("; ");
  for (const kind of Object.keys(ESTABLISHED_BY_NL) as (keyof typeof ESTABLISHED_BY_NL)[]) if (by(kind).length > 0) process.stderr.write(`vastgesteld door ${ESTABLISHED_BY_NL[kind]} (${by(kind).length}): ${shown(by(kind))}\n`);
  const withdrawn = withdrawnFindings(evaluation);
  if (withdrawn.length > 0) process.stderr.write(`vervallen door een persoon (${withdrawn.length}): ${withdrawn.map((finding) => finding.id).join("; ")}\n`);
  if (adjusted.length > 0) process.stderr.write(`bijgesteld door een persoon (${adjusted.length}): ${adjusted.join("; ")}\n`);
  for (const entry of extensions.filter((role) => role.extended > 0)) process.stderr.write(`budget verlengd, ${entry.roleNl}: ${entry.extended} van de ${entry.sessions} sessies (${entry.extensions} keer)\n`);
  const without = criteria.filter((criterion) => !criterion.established);
  if (without.length > 0) process.stderr.write(`zonder oordeel (${without.length}): ${without.map((criterion) => criterion.id).join("; ")}\n`);
  const open = openCriteria(criteria);
  // What waits only for permission to send needs no person: said apart, with the declaration that would close it.
  const notSent = open.owner.filter((id) => waitsOnlyOnSending(criteria.find((criterion) => criterion.id === id)!.missingNl));
  const person = open.owner.filter((id) => !notSent.includes(id));
  if (person.length > 0) process.stderr.write(`open, vraagt een mens of een keuze: ${idsAcrossVersionsNl(person, criteria)}. Een persoon legt het antwoord vast met answer; daarna opnieuw evaluate.\n`);
  if (notSent.length > 0) process.stderr.write(`open, alleen omdat het onderzoek niet mocht versturen: ${idsAcrossVersionsNl(notSent, criteria)}. Geen persoon nodig: een nieuw onderzoek met een testomgeving, verklaard bij inventory (--test-environment <origin> --declared-by "<naam>, <functie>"), meet het met een instrument. Die origin mag die van alleen het ingesloten venster zijn. ${LOCAL_TEST_ENVIRONMENT_NL}\n`);
  if (open.evaluation.length > 0) process.stderr.write(`LET OP: het onderzoek is niet af. Door dit onderzoek niet vastgesteld: ${idsAcrossVersionsNl(open.evaluation, criteria)}. Draai tasks en pending: de afmaakronde meet wat ontbrak. Is die al geweest, dan kan alleen een persoon het punt nog sluiten, met answer, behalve een punt "${UNREACHABLE}" of "proef werkte niet", of iets wat een andere afmaakronde doorgaf en nog niemand beoordeelde: dat doet een nieuwe afmaakronde met tasks --again <criteria>.\n`);
  // A part of the site that did not load is no fault of loep and no work for the owner: said apart, with the way to measure it once it loads.
  const unreachable = open.evaluation.filter((id) => criteria.find((criterion) => criterion.id === id)!.missingNl.some((point) => openPoint(point).kind?.prefix === UNREACHABLE));
  if (unreachable.length > 0) process.stderr.write(`open, een deel van de site was niet bereikbaar: ${idsAcrossVersionsNl(unreachable, criteria)}. Laadt het weer, zet dan een nieuwe afmaakronde klaar met tasks --again ${unreachable.join(",")}, en draai daarna opnieuw evaluate.\n`);
  // A criterion that fails is not open, but a point in it still is: said here, or the lines above read as if everything was established.
  const inFailed = openPointsInFailedNl(criteria);
  if (inFailed !== null) process.stderr.write(`${inFailed}\n`);
  for (const line of heldBackSearchesNl(options.run, observations.records.values(), instrumentTasks, open.evaluation)) process.stderr.write(`${line}\n`);
  // The phases with agents leave no step of their own: what their sessions say about begin, end and time per agent is kept here.
  await writeManifest(options.run, { command: "evaluate", startedAt, criteria: criteria.length, rejectedVerdicts: rejected.length, ...(rejected.length > 0 ? { rejected } : {}), defects: merged.defects, mergeProposal: merged.proposal, establishedBy: { verification: by("verification").length, finishing: finished.length, person: byPerson.length }, ...(withdrawn.length > 0 ? { withdrawnFindings: withdrawn.length } : {}), ...(adjusted.length > 0 ? { adjusted } : {}), open, extensions, agentPhases: agentPhaseTimings(options.run) });
  return evaluation;
}

/** Says that a person withdrew findings (#339): how many, at which criteria, how many by the owner, and that loep did not check it. Empty when there are none. */
function withdrawnLinesNl(criteria: CriterionResult[]): string[] {
  const at = criteria.filter((criterion) => criterion.withdrawnFindings);
  const all = at.flatMap((criterion) => criterion.withdrawnFindings!);
  if (all.length === 0) return [];
  const byOwner = all.filter((finding) => finding.withdrawn!.party === "owner").length;
  const one = all.length === 1;
  const whoNl = byOwner === 0 ? "Geen van hen hoort bij de eigenaar van de site" : byOwner === all.length ? `${one ? "Die persoon hoort" : "Elke keer hoort die persoon"} bij de eigenaar van de site` : `Bij ${byOwner} van de ${all.length} hoort die persoon bij de eigenaar van de site`;
  return [`${one ? "1 bevinding is" : `${all.length} bevindingen zijn`} vervallen door een persoon (${at.map((criterion) => criterion.id).join(", ")}) en ${one ? "telt" : "tellen"} niet mee. ${one && byOwner === 0 ? "Die persoon hoort niet bij de eigenaar van de site" : whoNl}. Het onderzoek heeft de reden vastgelegd en niet gecontroleerd; ${one ? "ze staat met de bevinding" : "de redenen staan met de bevindingen"} in bijlage A.`];
}

/** Which verdicts of a run from before the rules had a version would be refused now. `verdicts` holds "<criterion>/<round>". */
const olderRulesNl = (verdicts: string[]): string =>
  `${verdicts.length === 1 ? "1 oordeel is" : `${verdicts.length} oordelen zijn`} aangenomen onder oudere regels en ${verdicts.length === 1 ? "voldoet" : "voldoen"} niet aan de regels van deze versie van loep (${[...new Set(verdicts.map((entry) => entry.split("/")[0]!))].join(", ")}). ${verdicts.length === 1 ? "Het telt" : "Ze tellen"} mee zoals ${verdicts.length === 1 ? "het" : "ze"} toen ${verdicts.length === 1 ? "is" : "zijn"} aangenomen.`;

// What a second browser repeated, in the words of the report. `ax` and `name` ask the same of a second browser: what it hands to assistive technology.
const WHAT_NL: Record<string, string> = { taborder: "de Tab-volgorde", tabwalk: "de Tab-volgorde", name: "de toegankelijke naam en rol", ax: "de toegankelijke naam en rol", reflow: "reflow op 320 pixels", zoom: "vergroten tot 200%", spacing: "de tekstafstand" };
const SECOND = { webkit: { name: "WebKit", nameNl: "WebKit (de motor van Safari)", engine: "WebKit" }, firefox: { name: "Firefox", nameNl: "Firefox", engine: "Gecko" } } as const;

const ACCEPTED_BY_NL: Record<AcceptedGapDecider, string> = { verkenner: "Aanvaard door de verkenner, niet door een persoon.", persoon: "Aanvaard door een persoon, volgens het sitemodel; loep gaat dat niet na." };

/** How a text of the gate refers to the place it is about, with the words that name that place by its address. */
const PLACE_BY_ADDRESS_NL: [RegExp, string][] = [
  [/^Deze pagina\b/, "De pagina"],
  [/^Dit ingesloten venster\b/, "Het ingesloten venster"],
  [/^Dit adres\b/, "Het adres"],
];

/**
 * A text of the gate about a place that is not a page of the sample has no label in front of it,
 * so the reader does not know which place "deze pagina" is. The address goes into the sentence,
 * or after it as a sentence of its own when the text does not start by pointing at the place.
 */
function withAddressNl(missingNl: string, url: string | null | undefined): string {
  if (!url) return missingNl;
  const pointer = PLACE_BY_ADDRESS_NL.find(([pattern]) => pattern.test(missingNl));
  if (pointer) return missingNl.replace(pointer[0], `${pointer[1]} ${url}`);
  return `${missingNl.replace(/[^.!?]$/, "$&.")} Dit gaat over ${url}.`;
}

/** A gap or limitation of the gate as the report lists it, with who accepted it for an accepted gap. A gate.json from before that was asked does not say. */
export function gateLineNl(gap: { page?: string | null; url?: string | null; missingNl: string; reasonNl?: string; decidedBy?: AcceptedGapDecider }): string {
  const line = `${gap.page ? `${gap.page}: ` : ""}${gap.page ? gap.missingNl : withAddressNl(gap.missingNl, gap.url)}${gap.reasonNl ? ` ${gap.reasonNl}` : ""}`;
  return gap.decidedBy ? `${line.replace(/[^.!?]$/, "$&.")} ${ACCEPTED_BY_NL[gap.decidedBy]}` : line;
}

type BlockedRecord = { id: string; blocked?: readonly { kind: string; method: string; url: string; search?: readonly string[]; reasonNl?: string }[] };

/**
 * For whoever leads the audit: the POSTs to a search service the sessions held back, with what
 * to do. A search question no read request covers needs a rule of the explorer; a request a rule
 * covers but whose body loep did not recognise needs a new form in loep. Empty when there were
 * none. `open` are the criteria the evaluation left open; those whose agents met such a request
 * are named for `tasks --again`.
 */
export function heldBackSearchesNl(runDir: string, records: Iterable<BlockedRecord>, tasks: readonly Pick<InstrumentTask, "criterion" | "judge" | "verify" | "finish">[], open: readonly string[]): string[] {
  const rules = approvedReads(runDir);
  const all = [...records];
  const held = heldBackSearches(all, rules);
  const refused = refusedCoveredReads(all, rules);
  const sessions = new Set(all.filter((record) => heldBackSearches([record], rules).length + refusedCoveredReads([record], rules).length > 0).map((record) => sessionOfObservation(record.id)));
  const again = open.filter((id) => tasks.some((task) => task.criterion === id && [task.judge.session, task.verify?.session, task.finish?.session].some((session) => session !== undefined && sessions.has(session))));
  const afterwards = `Zet daarna een nieuwe afmaakronde klaar met tasks --again ${again.length > 0 ? again.join(",") : "<criteria>"} en draai opnieuw evaluate.`;
  return [
    ...(held.length > 0 ? [`LET OP: loep hield zoekvragen tegen omdat geen leesverzoek van het sitemodel hun adres dekt; wat pas na zoeken te zien is, is daar niet gemeten. ${held.map(heldBackSearchNl).join("; ")}. Draai explore: de verkenner legt het adres vast in readRequests van site.json, met die waarneming, en draait check-site. ${afterwards}`] : []),
    ...(refused.length > 0
      ? [`LET OP: loep hield verzoeken tegen naar een adres dat een leesverzoek dekt, omdat het de body niet als zoekvraag herkende. ${refused.map((entry) => `POST ${entry.address} (leesverzoek ${entry.rule}): ${entry.count} keer, het eerst in waarneming ${entry.observation}${entry.reasonNl ? `; ${entry.reasonNl}` : ""}`).join("; ")}. Een regel van de verkenner verandert dat niet. Is het een zoekvraag in een vorm die loep nog niet kent, dan komt die vorm erbij in toolbox/src/lib/searchbody.ts, met tests. ${afterwards}`]
      : []),
  ];
}

export interface SecondBrowserUse {
  browser: keyof typeof SECOND;
  /** The version as the measurement recorded it; null when a record carries none. */
  version: string | null;
  commands: Set<string>;
  count: number;
}

/**
 * What the report says about assistive technology, from the instruments that answered in a
 * session: VoiceOver is named with its versions only when an agent read with it.
 */
export function screenReaderUse(instruments: { implementation: string; version: string | null; measurements: number }[]): { assistiveTechnology: { name: string; version: string }[]; limitationNl: string; deviationNl: string; noteNl: string } {
  const used = instruments.filter((entry) => entry.implementation === "voiceover");
  const readings = used.reduce((sum, entry) => sum + entry.measurements, 0);
  if (readings === 0)
    return {
      assistiveTechnology: [],
      limitationNl: "Er is niet getest met hulpsoftware zoals een schermlezer. Wat hulpsoftware aangeboden krijgt, is afgelezen uit de toegankelijkheidsboom van de browser.",
      deviationNl: "Er is geen basisniveau van hulpsoftware vastgesteld: er is geen hulpsoftware gebruikt.",
      noteNl: "Er is geen hulpsoftware gebruikt. Een schermlezer is niet getest.",
    };
  const times = readings === 1 ? "één keer" : `${readings} keer`;
  return {
    assistiveTechnology: used.map((entry) => ({ name: "VoiceOver met Safari, in een virtuele Mac", version: entry.version ?? "onbekend" })),
    limitationNl: `Een echte schermlezer is alleen gebruikt waar een agent dat deed, ${times}: VoiceOver met Safari in een virtuele Mac. Wat VoiceOver uitspreekt, kan in NVDA of JAWS anders zijn; met die schermlezers is niet getest. Verder is wat hulpsoftware aangeboden krijgt afgelezen uit de toegankelijkheidsboom van de browser.`,
    deviationNl: "Er is geen basisniveau van hulpsoftware vastgesteld: alleen VoiceOver met Safari is gebruikt, voor een deel van de metingen.",
    noteNl: `VoiceOver met Safari las ${times} voor, waar een agent dat deed. NVDA en JAWS zijn niet getest.`,
  };
}

const whatOf = (entry: SecondBrowserUse): string => [...new Set([...entry.commands].sort().map((command) => WHAT_NL[command] ?? command))].join(" en ");

/** "a", "a en b", "a, b en c". */
const listNl = (items: string[]): string => (items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} en ${items.at(-1)}`);

/** Which measurements a second browser repeated, per browser, so that each browser is named once. */
export function repeatedInBrowsersNl(secondBrowsers: SecondBrowserUse[]): string {
  if (secondBrowsers.length === 0) return "Alle metingen zijn gedaan in één browser: Chromium, de motor van Chrome en Edge. Geen meting is in een andere browser herhaald.";
  const perBrowser = new Map<string, Set<string>>();
  for (const entry of secondBrowsers) {
    const whats = perBrowser.get(SECOND[entry.browser].nameNl) ?? new Set<string>();
    for (const command of entry.commands) whats.add(WHAT_NL[command] ?? command);
    perBrowser.set(SECOND[entry.browser].nameNl, whats);
  }
  const distinct = new Set([...perBrowser.values()].flatMap((whats) => [...whats]));
  const parts = [...perBrowser.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([browser, whats]) => `in ${browser} ${listNl([...whats].sort((a, b) => a.localeCompare(b)))}`);
  return `Alle metingen zijn gedaan in Chromium, de motor van Chrome en Edge. ${distinct.size === 1 ? "Eén meting is" : "Deze metingen zijn"} daarna herhaald in een andere browser: ${parts.join("; ")}. De andere metingen zijn alleen in Chromium gedaan.`;
}

interface AnsweredMethod {
  method?: unknown;
  implementation?: unknown;
  version?: unknown;
  error?: unknown;
}

/**
 * Every answer of a method in the recorded observations, with the command it answered. A slow
 * method that was still running when its command returned is in the record of the `wait` that
 * picked it up: it counts for the command it completes, and only when the record of that
 * command did not have the answer yet.
 */
export function* methodAnswers(records: ReadonlyMap<string, { command: string; result: unknown }>): Generator<{ command: string; method: AnsweredMethod; result: unknown }> {
  const methodsOf = (result: unknown): AnsweredMethod[] => {
    const methods = (result as { methods?: unknown } | null)?.methods;
    return Array.isArray(methods) ? (methods as AnsweredMethod[]) : [];
  };
  const key = (method: AnsweredMethod): string => `${String(method.method)} ${String(method.implementation)}`;
  for (const record of records.values()) {
    for (const method of methodsOf(record.result)) yield { command: record.command, method, result: record.result };
    const completed = (record.result as { completed?: unknown } | null)?.completed;
    for (const entry of Array.isArray(completed) ? (completed as { completes?: string; command?: string; result?: unknown }[]) : []) {
      const had = new Set(methodsOf(records.get(entry.completes ?? "")?.result).map(key));
      for (const method of methodsOf(entry.result)) if (!had.has(key(method))) yield { command: entry.command ?? record.command, method, result: entry.result };
    }
  }
}

/**
 * Every implementation that answered a measurement, per version, with the commands it answered
 * and how often. A method that failed is not a measurement, and neither is a reading by VoiceOver
 * of a test page without the site's scripts.
 */
export function implementationUse(records: ReadonlyMap<string, { command: string; result: unknown }>): { implementation: string; version: string | null; commands: Set<string>; measurements: number }[] {
  const used = new Map<string, { implementation: string; version: string | null; commands: Set<string>; measurements: number }>();
  for (const { command, method, result } of methodAnswers(records)) {
    if (typeof method.implementation !== "string" || method.error) continue;
    if (method.implementation === "voiceover" && !readByVoiceOver(method, result)) continue;
    const version = typeof method.version === "string" ? method.version : null;
    const entry = used.get(`${method.implementation} ${version}`) ?? { implementation: method.implementation, version, commands: new Set<string>(), measurements: 0 };
    entry.commands.add(command);
    entry.measurements++;
    used.set(`${method.implementation} ${version}`, entry);
  }
  return [...used.values()];
}

/**
 * Whether a reading by VoiceOver was of a test page on which Safari could not fetch one of the
 * page's own scripts: what VoiceOver read there is not the site, so it is no use of a screen
 * reader on the site. A script the test page held back in a run with a strict scope does not
 * count: the browser of the session kept it out as well, so VoiceOver read the page the session
 * measured. A reading from before the test page reported its scripts counts as it did.
 */
export function readWithoutScripts(result: unknown): boolean {
  const scripts = (result as { testPage?: { loaded?: { scripts?: unknown } | null } } | null)?.testPage?.loaded?.scripts;
  return Array.isArray(scripts) && scripts.some((script) => (script as { held?: unknown } | null)?.held !== true);
}

/** Whether an answer counts as a reading by a real screen reader: VoiceOver answered without an error, on a page whose scripts loaded. */
const readByVoiceOver = (method: AnsweredMethod, result: unknown): boolean => method.implementation === "voiceover" && !method.error && !readWithoutScripts(result);

/** The sessions in which a real screen reader read aloud: VoiceOver answered a measurement without an error, on a page whose scripts loaded. */
export function voiceOverSessions(records: ReadonlyMap<string, { id: string; command: string; result: unknown }>): Set<string> {
  const sessions = new Set<string>();
  for (const record of records.values()) {
    for (const { method, result } of methodAnswers(new Map([[record.id, record]]))) if (readByVoiceOver(method, result)) sessions.add(sessionOfObservation(record.id));
  }
  return sessions;
}

/** The measurements a second browser answered, per browser and version, read from the recorded observations. A method that failed is not a measurement. */
export function secondBrowserUse(records: ReadonlyMap<string, { command: string; result: unknown }>): SecondBrowserUse[] {
  const second = new Map<string, SecondBrowserUse>();
  for (const { command, method } of methodAnswers(records)) {
    if ((method.implementation !== "webkit" && method.implementation !== "firefox") || method.error) continue;
    const version = typeof method.version === "string" ? method.version : null;
    const entry = second.get(`${method.implementation} ${version}`) ?? { browser: method.implementation, version, commands: new Set<string>(), count: 0 };
    entry.commands.add(command);
    entry.count++;
    second.set(`${method.implementation} ${version}`, entry);
  }
  return [...second.values()].sort((a, b) => a.browser.localeCompare(b.browser) || String(a.version).localeCompare(String(b.version)));
}

/**
 * Every browser the toolbox can measure in, with the version that ran in this run and what it
 * was used for. A browser no measurement ran in gets no version: none was observed.
 */
export function browserUse(chromiumVersion: string | null, second: SecondBrowserUse[]): BrowserUse[] {
  return [
    { name: "Chromium (Chrome for Testing)", engine: "Blink", version: chromiumVersion, used: true, usedForNl: "alle metingen" },
    ...(["webkit", "firefox"] as const).flatMap((browser): BrowserUse[] => {
      const rows = second.filter((entry) => entry.browser === browser);
      if (rows.length === 0) return [{ name: SECOND[browser].name, engine: SECOND[browser].engine, version: null, used: false, usedForNl: "" }];
      return rows.map((entry) => ({ name: SECOND[browser].name, engine: SECOND[browser].engine, version: entry.version, used: true, usedForNl: `tweede mening voor ${whatOf(entry)} (${entry.count} ${entry.count === 1 ? "meting" : "metingen"})` }));
    }),
  ];
}
