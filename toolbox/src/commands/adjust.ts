import { join } from "node:path";
import { writeJson } from "../lib/canonical.ts";
import { ADJUSTABLE_OUTCOMES, ADJUSTMENTS_DIR, adjustmentsFile, findingFingerprint, PARTIES, PARTY_NL, standingAdjustments, storedAdjustments, withWithdrawn, type AdjustmentFile, type Party, type StoredAdjustment } from "../lib/adjustment.ts";
import { OUTCOME_LABEL, type CriterionResult, type Evaluation, type ReportFinding } from "../lib/evaluation.ts";
import { processTerminal, recordStatement, type RecordingFlags, type Terminal } from "../lib/recorded.ts";
import type { Outcome } from "../lib/verdict.ts";
import { countingVerdict } from "./answer.ts";
import { isInstrumentRun, loadInstrumentIndex, NO_TASKS_NL } from "./instrument-tasks.ts";
import { readEvaluation } from "./sign.ts";
import { sealHash } from "./verify.ts";

/*
 * Before the report is signed, a person can withdraw a finding that turns out to be wrong, or
 * adjust an outcome that has no findings (#339). No agent runs again for it: the next `evaluate`
 * takes it along. The command keeps who did it, in what role, whether that person belongs to the
 * owner of the site, why, and what they checked. It is recorded the way an answer is: the person
 * confirms at an interactive terminal, or the agent records what the person said, word for word.
 * An agent never decides on its own that a finding is wrong.
 */

export const ADJUST_PRIVACY_NL = `de naam staat alleen in ${ADJUSTMENTS_DIR}/ in de map van de run; evaluation.json en het rapport noemen alleen de functie. Het bestand valt onder het zegel. Wie de map van de run deelt of publiceert, deelt ook de naam`;

const MIN_TEXT = 20;

export interface AdjustOptions extends RecordingFlags {
  run: string;
  /** The finding to withdraw, or with `restore` to count again. */
  finding?: string | undefined;
  /** With `outcome` or `restore`: the criterion to adjust. Alone: list the findings of this criterion. */
  criterion?: string | undefined;
  outcome?: string | undefined;
  /** Undo an earlier step: the finding counts again, or the outcome is what the agents gave. */
  restore?: boolean | undefined;
  reason?: string | undefined;
  /** What the person checked. */
  did?: string | undefined;
  party?: string | undefined;
  name?: string | undefined;
  role?: string | undefined;
  /** Where a person confirms it; a test plays the person here. */
  terminal?: Terminal | undefined;
}

export interface AdjustResult {
  findings: { id: string; criterion: string; severity: string; titleNl: string; pages: string[]; withdrawn: boolean }[];
  /** The file the step was written to; null when the findings were only listed. */
  written: string | null;
  /** What was recorded, in one sentence. */
  doneNl: string | null;
}

const oneLine = (text: string | undefined): string => (text ?? "").replace(/\s+/g, " ").trim();

/** The findings of an evaluation with whether each is withdrawn, by what is recorded now and not by the last `evaluate`. */
async function listing(runDir: string, criteria: CriterionResult[]): Promise<AdjustResult["findings"]> {
  const lists = await Promise.all(
    criteria.map(async (criterion) => {
      const { withdrawals } = standingAdjustments(await storedAdjustments(runDir, criterion.id), null);
      return criterion.findings.map((finding) => ({ id: finding.id, criterion: criterion.id, severity: finding.severity, titleNl: finding.titleNl, pages: [...new Set(finding.locations.map((location) => location.page))], withdrawn: withdrawals.has(findingFingerprint(finding)) }));
    }),
  );
  return lists.flat();
}

/** The hash of the verdict an outcome in the evaluation came from. */
const verdictOf = (criterion: CriterionResult): string | null => criterion.provenance.verdictSha256.finish ?? criterion.provenance.verdictSha256.final ?? null;

function outcomeProblemNl(criterion: CriterionResult, adjustedFrom: Outcome | undefined): string | null {
  const findings = [...criterion.findings, ...(criterion.withdrawnFindings ?? [])];
  if (findings.length > 0) return `criterium ${criterion.id} heeft bevindingen (${findings.map((finding) => finding.id).join(", ")}): laat de onterechte vervallen met --finding. Vervalt de laatste, dan blijft het criterium open tot een persoon met answer vastlegt of de rest voldoet`;
  if (adjustedFrom !== undefined) return null;
  if (criterion.established?.by === "person") return `de uitkomst van criterium ${criterion.id} komt van het antwoord van een persoon: geef met answer een nieuw antwoord op dat punt`;
  if (criterion.outcome === "cantTell" || criterion.outcome === "untested") return `criterium ${criterion.id} heeft de uitkomst "${OUTCOME_LABEL[criterion.outcome]}": er is geen oordeel om bij te stellen. Een open punt sluit een persoon met answer`;
  return null;
}

/**
 * List the findings of a run, withdraw one, adjust the outcome of a criterion, or undo either.
 * What is recorded counts at the next `evaluate`. Refused once the report is signed: from then on
 * the organisation says what it makes of a defect with `decide`.
 */
export async function adjust(options: AdjustOptions): Promise<AdjustResult> {
  if (!isInstrumentRun(options.run)) throw new Error(NO_TASKS_NL);
  const read: Evaluation = await readEvaluation(join(options.run, "evaluation.json")).catch(() => {
    throw new Error("deze run heeft nog geen evaluation.json: draai eerst evaluate, dan staat vast welke bevindingen er zijn");
  });
  // With what was withdrawn earlier back among the findings: a person can look it up and undo it.
  const evaluation = withWithdrawn(read);
  const criterionOf = (id: string): CriterionResult => {
    const found = evaluation.criteria.find((criterion) => criterion.id === id);
    if (!found) throw new Error(`${id} is geen criterium van dit onderzoek`);
    return found;
  };
  if (options.finding !== undefined && options.criterion !== undefined) throw new Error("--finding en --criterion gaan apart: een bevinding laten vervallen, of het oordeel over een criterium bijstellen");
  if (options.finding !== undefined && options.outcome !== undefined) throw new Error("--outcome hoort bij --criterion: een bevinding vervalt of telt mee");
  if (options.finding === undefined && options.outcome === undefined && !options.restore) {
    const given = (["reason", "did", "party", "name", "role"] as const).filter((flag) => options[flag] !== undefined);
    if (given.length > 0) throw new Error(`${given.map((flag) => `--${flag}`).join(", ")} hoort bij --finding <nummer> of --criterion <id> --outcome <uitkomst>; er is niets vastgelegd`);
    return { findings: await listing(options.run, options.criterion === undefined ? evaluation.criteria : [criterionOf(options.criterion)]), written: null, doneNl: null };
  }
  if (options.finding === undefined && options.criterion === undefined) throw new Error("--outcome en --restore vragen om wat het betreft: --finding <nummer> of --criterion <id>");

  const { signature } = read;
  if (signature && signature.sealSha256 === (await sealHash(options.run))) throw new Error("dit onderzoek is afgetekend: een bevinding laten vervallen kan alleen voor het tekenen. Leg met decide vast wat de organisatie van het gebrek vindt, zoals een andere zienswijze");

  const finding: ReportFinding | undefined = options.finding === undefined ? undefined : evaluation.criteria.flatMap((criterion) => criterion.findings).find((entry) => entry.id === options.finding);
  if (options.finding !== undefined && !finding) {
    const exempt = evaluation.criteria.flatMap((criterion) => criterion.exemptFindings ?? []).some((entry) => entry.id === options.finding);
    throw new Error(exempt ? `bevinding ${options.finding} telt al niet mee: ze staat op een oud document dat onder de uitzondering valt` : `bevinding ${options.finding} staat niet in dit onderzoek (zonder --finding toont het commando de bevindingen)`);
  }
  const criterion = criterionOf(finding?.criterion ?? options.criterion!);
  // The person read the evaluation: what they say has to be about the verdict that counts now.
  const task = (await loadInstrumentIndex(options.run)).tasks.find((entry) => entry.criterion === criterion.id);
  const counting = task ? await countingVerdict(options.run, task) : null;
  if ((counting?.sha256 ?? null) !== verdictOf(criterion)) throw new Error(`het oordeel over criterium ${criterion.id} is veranderd na de laatste evaluate: draai evaluate opnieuw en bekijk wat er nu staat`);

  const stored = await storedAdjustments(options.run, criterion.id);
  const standing = standingAdjustments(stored, counting?.sha256 ?? null);
  const reasonNl = oneLine(options.reason);
  const didNl = oneLine(options.did);
  let step: Pick<StoredAdjustment, never> & ({ kind: "finding"; state: "withdrawn" | "restored"; finding: { id: string; titleNl: string; sha256: string } } | { kind: "outcome"; state: "adjusted" | "restored"; from: Outcome; to: Outcome; verdictSha256: string });
  let whatNl: string;
  if (finding) {
    const sha256 = findingFingerprint(finding);
    const withdrawn = standing.withdrawals.has(sha256);
    if (withdrawn === !options.restore) throw new Error(`bevinding ${finding.id} ${options.restore ? "telt al mee" : "is al vervallen; met --restore telt ze weer mee"}`);
    step = { kind: "finding", state: options.restore ? "restored" : "withdrawn", finding: { id: finding.id, titleNl: finding.titleNl, sha256 } };
    whatNl = `Bevinding ${finding.id} (${criterion.id}) ${options.restore ? "telt weer mee" : "vervalt"}: ${finding.titleNl}`;
  } else {
    const problem = outcomeProblemNl(criterion, standing.outcome?.from);
    if (problem) throw new Error(problem);
    if (!counting) throw new Error(`criterium ${criterion.id} heeft geen geldig eindoordeel om bij te stellen`);
    const from = counting.verdict.outcome;
    if (options.restore) {
      if (options.outcome !== undefined) throw new Error("--restore zet het oordeel van het onderzoek terug: zonder --outcome");
      if (!standing.outcome) throw new Error(`het oordeel over criterium ${criterion.id} is niet bijgesteld`);
      step = { kind: "outcome", state: "restored", from: standing.outcome.to, to: from, verdictSha256: counting.sha256 };
    } else {
      if (!(ADJUSTABLE_OUTCOMES as readonly string[]).includes(options.outcome!)) throw new Error(`--outcome is de uitkomst die het criterium krijgt: ${ADJUSTABLE_OUTCOMES.join(", ")}`);
      const to = options.outcome as Outcome;
      if (to === (standing.outcome?.to ?? from)) throw new Error(`criterium ${criterion.id} heeft de uitkomst "${OUTCOME_LABEL[to]}" al${to === from ? "" : ", door een eerdere bijstelling"}`);
      if (to === from) throw new Error(`"${OUTCOME_LABEL[to]}" is het oordeel van het onderzoek zelf: zet het terug met --restore`);
      step = { kind: "outcome", state: "adjusted", from, to, verdictSha256: counting.sha256 };
    }
    whatNl = `Criterium ${criterion.id} ${criterion.titleNl}: van "${OUTCOME_LABEL[step.from]}" naar "${OUTCOME_LABEL[step.to]}"`;
  }

  if (reasonNl.length < MIN_TEXT) throw new Error("--reason zegt in een hele zin waarom: wat er niet klopt aan wat loep schreef. Het rapport noemt deze reden");
  if (didNl.length < MIN_TEXT) throw new Error("--did zegt in een hele zin wat de persoon heeft nagegaan: waarmee, op welke pagina, en wat eruit kwam. Het rapport noemt het");
  if (!(PARTIES as readonly string[]).includes(options.party ?? "")) throw new Error("--party zegt of deze persoon bij de eigenaar van de site hoort: owner (ja) of other (nee). Het rapport zegt het erbij, want een lezer weegt het anders");
  if (!options.name?.trim() || !options.role?.trim()) throw new Error(`--name en --role zeggen wie dit vaststelde en in welke functie: ${ADJUST_PRIVACY_NL}`);
  const party = options.party as Party;
  const [name, role] = [oneLine(options.name), oneLine(options.role)];
  const shownNl = [whatNl, `Reden: ${reasonNl}`, `Nagegaan: ${didNl}`, `Door: ${name}, ${role} (${PARTY_NL[party]})`].join("\n");
  const recording = await recordStatement("adjust", options, shownNl, options.terminal ?? processTerminal());
  const entry: StoredAdjustment = {
    ...step,
    reasonNl,
    didNl,
    role,
    party,
    name,
    // The moment of the confirmation: the step is recorded right after it.
    adjustedAt: new Date().toISOString(),
    ...recording,
  };
  await writeJson(join(options.run, adjustmentsFile(criterion.id)), { criterion: criterion.id, adjustments: [...stored, entry] } satisfies AdjustmentFile);
  return { findings: await listing(options.run, [criterion]), written: adjustmentsFile(criterion.id), doneNl: whatNl };
}
