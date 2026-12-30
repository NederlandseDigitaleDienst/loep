import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkWeigh, type WeighCheck } from "../../src/commands/weigh.ts";
import type { CoreTasks } from "../../src/lib/core-tasks.ts";
import { pageIndex } from "../../src/lib/defects.ts";
import type { Evaluation } from "../../src/lib/evaluation.ts";
import { EVERYONE, groupsFor } from "../../src/lib/groups.ts";
import { questionsFor, type GivenAnswer } from "../../src/lib/weighing-cases.ts";
import { applyWeighing, criterionGroups, MEASURED_LIMIT, TASK_ALL, validateWeighing, type Affected, type Weighing, type WeighingProposal } from "../../src/lib/weighing.ts";

export const WEIGHED_TASKS = [
  { id: "aanvragen", nameNl: "Een vergunning aanvragen" },
  { id: "contact", nameNl: "Contact opnemen" },
];

/** The shortest answers for a criterion that lead to this case, or to none. */
export function answersTo(criterionId: string, wanted: string | null, quote = "een aanhaling"): GivenAnswer[] {
  const questions = questionsFor(criterionId);
  const ways: { question: string; given: GivenAnswer[] }[] = [{ question: questions[0]!.id, given: [] }];
  for (const way of ways) {
    for (const answer of questions.find((question) => question.id === way.question)!.answers) {
      const given = [...way.given, { question: way.question, answer: answer.id, ...(answer.quote ? { quote } : {}) }];
      if (answer.next !== undefined) ways.push({ question: answer.next, given });
      else if (answer.case === wanted) return given;
    }
  }
  throw new Error(`no answers for ${criterionId} lead to ${String(wanted)}`);
}

/** The proposal with what a test is not about: no fixed case, and for each group it does not name how that group gets the same. */
export function complete(proposal: WeighingProposal, evaluation: Evaluation): WeighingProposal {
  const criterionOf = new Map(evaluation.criteria.flatMap((criterion) => criterion.findings).map((finding) => [finding.id, finding.criterion]));
  return {
    ...proposal,
    findings: proposal.findings.map((entry) => {
      const criterion = criterionOf.get(entry.finding);
      if (criterion === undefined) return entry;
      const named = new Set<string>([...entry.affected, ...(entry.unaffected ?? [])].map(({ group }) => group));
      const others = named.has(EVERYONE) ? [] : criterionGroups(criterion).filter((group) => !named.has(group));
      const unaffected = [...(entry.unaffected ?? []), ...others.map((group) => ({ group, sameNl: "Ze krijgen langs de eigen weg hetzelfde." }))];
      return { ...(questionsFor(criterion).length > 0 && !entry.answers ? { answers: answersTo(criterion, null), whyNoCaseNl: "Geen van de gevallen beschrijft dit gebrek." } : {}), ...entry, ...(unaffected.length > 0 ? { unaffected } : {}) };
    }),
  };
}

/** Core tasks with these names: each one step on every page, with one part. */
export function coreTasksWith(tasks: WeighingProposal["tasks"], evaluation: Evaluation): CoreTasks {
  const pages = [...pageIndex(evaluation).labels, ...(evaluation.documents?.items ?? []).map((document) => document.label)];
  return { tasks: tasks.map(({ id, nameNl }) => ({ id, nameNl, steps: [{ id: "stap", nameNl, pages, partsNl: ["het onderdeel"] }] })), everywhereNl: ["het hoofdmenu"], outside: [] };
}

/**
 * An evaluation with defects, weighed as the step would do it. The findings take turns, so the
 * report shows every case: a group stopped at a core task, a detour at every task, more effort
 * with a fact that is missing, a group that can not use a part no task needs, and no group
 * hindered. The first finding also costs everyone effort, and two findings at every task stop a
 * group together.
 */
export function weighed(evaluation: Evaluation): Evaluation {
  const findings = evaluation.criteria.flatMap((criterion) => criterion.findings);
  const TEXT = "Ze gaan met de schermlezer van kop naar kop door de pagina. Het onderdeel heeft geen naam, dus ze weten niet wat het is.";
  const entries = findings.map((finding, index): { finding: string } & Weighing => {
    const [first, second] = criterionGroups(finding.criterion);
    const turn = index % 4;
    if (turn === 3 && !MEASURED_LIMIT.has(finding.criterion)) return { finding: finding.id, task: null, affected: [], unaffected: groupsFor(finding.criterion)!.primary.map((group) => ({ group, sameNl: "Ze krijgen langs de eigen weg dezelfde tekst te horen of te zien." })) };
    // Every second time the turn of "more effort" comes, a group can not use the part and no task needs it.
    const beside = index % 8 === 6;
    return {
      finding: finding.id,
      task: turn === 0 ? "aanvragen" : turn === 1 ? "all" : null,
      ...(turn === 0 ? { blocksNl: "Zonder dit onderdeel is de aanvraag niet te versturen." } : {}),
      ...(beside ? { withoutNl: "Zonder dit onderdeel is de aanvraag nog te versturen en is contact nog op te nemen." } : {}),
      affected: [
        { group: first!, consequence: turn === 0 || beside ? "cannot" : turn === 1 ? "detour" : "effort", textNl: TEXT },
        // Next to everyone a group stands only when it is hit harder, so the first finding names one group and everyone.
        ...(second && index !== 0 ? [{ group: second, consequence: "effort", textNl: "Ze vergroten de pagina en volgen de focus. Het onderdeel valt weg tegen de achtergrond en kost tijd om te vinden" } satisfies Affected] : []),
        ...(index === 0 ? [{ group: EVERYONE, consequence: "effort", textNl: "Ze klikken op het onderdeel om verder te gaan. Er gebeurt pas bij de tweede klik iets." } satisfies Affected] : []),
      ],
      ...(turn === 2 && !beside ? { unsureNl: "Of dezelfde tekst ook elders op de pagina staat, is niet bekend." } : {}),
    };
  });
  // Two findings at every task that both give one group a detour or more effort: together they stop it.
  const everywhere = entries.filter((entry) => entry.task === "all");
  const shared = everywhere
    .flatMap((a, index) => everywhere.slice(index + 1).map((b) => ({ a, b, group: a.affected.map((entry) => entry.group).find((group) => b.affected.some((entry) => entry.group === group)) })))
    .find((pair) => pair.group !== undefined);
  const proposal: WeighingProposal = {
    tasks: WEIGHED_TASKS,
    findings: entries,
    together: shared ? [{ task: "all", group: shared.group!, findings: [shared.a.finding, shared.b.finding], stopsNl: "Na de eerste omweg stuiten ze op het tweede onderdeel, en daarna is er geen weg meer naar het formulier." }] : [],
  };
  assert.deepEqual(validateWeighing(complete(proposal, evaluation), evaluation), []);
  evaluation.weighing = { status: "applied", tasks: WEIGHED_TASKS, together: proposal.together, ...applyWeighing(evaluation, proposal) };
  return evaluation;
}

const partNames = Array.from({ length: 99 }, (_, index) => `deel-${String(index + 1).padStart(2, "0")}.json`);

/** Write the answers to what was given, as the agent does: the core tasks, then per finding the step and part of its task, and in the last part what works together. */
export function answerParts(dir: string, proposal: WeighingProposal): void {
  const evaluation = JSON.parse(readFileSync(join(dir, "evaluation.json"), "utf8")) as Evaluation;
  if (existsSync(join(dir, "tasks", "weeg", "kerntaken.json"))) writeFileSync(join(dir, "verdicts", "weging", "kerntaken.json"), JSON.stringify(coreTasksWith(proposal.tasks, evaluation)));
  const whole = complete(proposal, evaluation);
  for (const [index, name] of partNames.entries()) {
    const input = join(dir, "tasks", "weeg", name);
    if (!existsSync(input)) return;
    const part = JSON.parse(readFileSync(input, "utf8")) as { of: number; places: { findings: { finding: string }[] }[] };
    const ids = part.places.flatMap((place) => place.findings.map((entry) => entry.finding));
    const findings = whole.findings
      .filter((entry) => ids.includes(entry.finding))
      .map(({ task, ...entry }) => (task === TASK_ALL ? { ...entry, steps: { [TASK_ALL]: "deel" }, part: "het hoofdmenu" } : { ...entry, steps: Object.fromEntries([TASK_ALL, ...proposal.tasks.map(({ id }) => `${id}/stap`)].map((ref) => [ref, ref === `${task}/stap` ? "deel" : "ernaast"])), ...(task === null ? {} : { part: "het onderdeel" }) }));
    writeFileSync(join(dir, "verdicts", "weging", name), JSON.stringify({ findings, ...(index + 1 === part.of && proposal.together ? { together: proposal.together } : {}) }));
  }
}

/** Answer part after part until the check has no next one or finds a problem. */
export async function weighAsAgent(dir: string, proposal: WeighingProposal): Promise<WeighCheck> {
  for (;;) {
    answerParts(dir, proposal);
    const check = await checkWeigh(dir);
    if (check.next === null) return check;
  }
}
