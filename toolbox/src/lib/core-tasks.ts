import { pageIndex } from "./defects.ts";
import type { Evaluation, ReportFinding } from "./evaluation.ts";
import type { SiteModel } from "./sitemodel.ts";
import { TASK_ALL, type SiteTask } from "./weighing.ts";

/**
 * What visitors come to the site to do, and per step the parts nobody can do without. Recorded once per run,
 * before anyone sees a finding, so every agent that weighs and every weighing after it asks the same question:
 * is the place of this finding one of these parts? When each weighing thought of its own tasks, the same finding
 * stopped a task in one weighing and none in the next.
 */
export interface CoreStep {
  id: string;
  nameNl: string;
  /** Labels of the pages and documents where a visitor does this step. */
  pages: string[];
  /** The parts without which nobody can do this step. */
  partsNl: string[];
}
export interface CoreTask extends SiteTask {
  steps: CoreStep[];
}
export interface CoreTasks {
  tasks: CoreTask[];
  /** Parts on every page that every task needs. */
  everywhereNl: string[];
  /** The pages and documents no task needs, so that none was forgotten. */
  outside: { pages: string[]; whyNl: string }[];
}

export const TASKS_MIN = 1;
export const TASKS_MAX = 8;
/** The name of a core task is a heading in the report. */
export const TASK_WORDS_MAX = 8;
export const STEPS_MAX = 6;
export const PARTS_OF_STEP_MAX = 8;
export const PART_WORDS_MAX = 15;

/** What a finding names instead of a part when it stops the visitor before the parts of the step. */
export const ON_THE_WAY = "onderweg";

const words = (text: string): number => text.trim().split(/\s+/).filter(Boolean).length;
const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const SHORT_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const labelsOf = (evaluation: Evaluation): string[] => [...pageIndex(evaluation).labels, ...(evaluation.documents?.items ?? []).map((document) => document.label)];

/** What the core tasks follow from: the site, its pages and documents, and what the explorer found on them. No finding, so none can pull a task towards it. */
export function coreTasksInput(evaluation: Evaluation, model: SiteModel | null): Record<string, unknown> {
  const { labels } = pageIndex(evaluation);
  const items = evaluation.sample.items;
  const labelOf = new Map(items.map((item, index) => [item.url, labels[index]!]));
  const pagesOf = (urls: readonly string[]): string[] => urls.flatMap((url) => labelOf.get(url) ?? []);
  return {
    site: { name: evaluation.site.name, descriptionNl: evaluation.site.descriptionNl ?? null },
    pages: Object.fromEntries(labels.map((label, index) => [label, { title: items[index]!.title || null, url: items[index]!.url }])),
    documents: Object.fromEntries((evaluation.documents?.items ?? []).map((document) => [document.label, { kind: document.kind, title: document.title, url: document.url }])),
    ...(model
      ? {
          pageTypes: model.pageTypes.map((type) => ({ descriptionNl: type.descriptionNl, pages: pagesOf(type.pages) })),
          components: model.components.map((component) => ({
            descriptionNl: component.descriptionNl,
            pages: component.siteWide ? TASK_ALL : [...new Set(model.pageTypes.filter((type) => component.pageTypes.includes(type.id)).flatMap((type) => pagesOf(type.pages)))],
          })),
          processes: model.processes.map((process) => process.descriptionNl),
        }
      : {}),
  };
}

/** A list of names in the visitor's words, each once. */
function partProblems(value: unknown, at: string, most: number): string[] {
  if (!Array.isArray(value) || value.length > most) return [`${at} must be a list of at most ${most} parts`];
  const problems = value.flatMap((part, index) => (typeof part !== "string" || words(part) < 1 || words(part) > PART_WORDS_MAX ? [`${at}[${index}] must name a part in 1 to ${PART_WORDS_MAX} words`] : part.trim() === ON_THE_WAY ? [`${at}[${index}]: "${ON_THE_WAY}" is no part`] : []));
  if (new Set(value).size !== value.length) problems.push(`${at} names a part twice`);
  return problems;
}

/** Check the core tasks: names that hold, and every page and document either in a step or set aside with a reason. */
export function validateCoreTasks(input: unknown, evaluation: Evaluation): string[] {
  if (!isObject(input) || !Array.isArray(input["tasks"]) || !Array.isArray(input["outside"])) return ['the core tasks must be a JSON object with the lists "tasks", "everywhereNl" and "outside"'];
  const problems: string[] = [];
  const labels = labelsOf(evaluation);
  const placed = new Set<string>();
  const inSteps = new Set<string>();
  const place = (pages: unknown, at: string, step: boolean): void => {
    if (!Array.isArray(pages) || pages.length === 0) problems.push(`${at}: pages must name at least one page or document by its label`);
    else for (const label of pages as unknown[]) {
      if (typeof label !== "string" || !labels.includes(label)) problems.push(`${at}: "${String(label)}" is not a page or document of this run`);
      else {
        if (!step && inSteps.has(label)) problems.push(`${at}: ${label} is in a step as well; leave it out here`);
        placed.add(label);
        if (step) inSteps.add(label);
      }
    }
  };
  const named = (entry: unknown, at: string, seen: Set<string>): entry is Record<string, unknown> => {
    if (!isObject(entry) || typeof entry["id"] !== "string" || !SHORT_NAME.test(entry["id"])) {
      problems.push(`${at}: id must be a short name in lower case letters, digits and hyphens`);
      return false;
    }
    if (entry["id"] === TASK_ALL) problems.push(`${at}: id "${TASK_ALL}" is the name for every core task together; give this one a name of its own`);
    if (seen.has(entry["id"])) problems.push(`${at}: id "${entry["id"]}" is used twice`);
    seen.add(entry["id"]);
    if (typeof entry["nameNl"] !== "string" || words(entry["nameNl"]) < 1 || words(entry["nameNl"]) > TASK_WORDS_MAX) problems.push(`${at}: nameNl must say in 1 to ${TASK_WORDS_MAX} words what the visitor comes to do`);
    return true;
  };
  if (input["tasks"].length < TASKS_MIN || input["tasks"].length > TASKS_MAX) problems.push(`tasks must name ${TASKS_MIN} to ${TASKS_MAX} core tasks of the site`);
  const tasks = new Set<string>();
  for (const [index, task] of input["tasks"].entries()) {
    const at = `tasks[${index}]`;
    if (!named(task, at, tasks)) continue;
    const steps = task["steps"];
    if (!Array.isArray(steps) || steps.length === 0 || steps.length > STEPS_MAX) {
      problems.push(`${at}: steps must be a list of 1 to ${STEPS_MAX} steps`);
      continue;
    }
    const seen = new Set<string>();
    for (const [position, step] of steps.entries()) {
      const here = `${at}.steps[${position}]`;
      if (!named(step, here, seen)) continue;
      place(step["pages"], here, true);
      problems.push(...partProblems(step["partsNl"], `${here}.partsNl`, PARTS_OF_STEP_MAX));
      if (Array.isArray(step["partsNl"]) && step["partsNl"].length === 0) problems.push(`${here}.partsNl is empty; a step without a part nobody can do without is no step`);
    }
  }
  problems.push(...partProblems(input["everywhereNl"], "everywhereNl", PARTS_OF_STEP_MAX));
  for (const [index, entry] of input["outside"].entries()) {
    const at = `outside[${index}]`;
    if (!isObject(entry)) {
      problems.push(`${at}: needs pages and whyNl`);
      continue;
    }
    place(entry["pages"], at, false);
    if (typeof entry["whyNl"] !== "string" || words(entry["whyNl"]) < 3) problems.push(`${at}: whyNl must say why no core task needs these pages`);
  }
  const missing = labels.filter((label) => !placed.has(label));
  if (missing.length > 0) problems.push(`${missing.join(", ")}: in no step and not under outside; every page and document stands in one of them`);
  return problems;
}

/** Only what the format knows, so the same tasks give the same hash whatever else an agent wrote with them. */
export function coreTasksOf(input: CoreTasks): CoreTasks {
  return {
    tasks: input.tasks.map((task) => ({ id: task.id, nameNl: task.nameNl.trim(), steps: task.steps.map((step) => ({ id: step.id, nameNl: step.nameNl.trim(), pages: [...new Set(step.pages)], partsNl: step.partsNl.map((part) => part.trim()) })) })),
    everywhereNl: input.everywhereNl.map((part) => part.trim()),
    outside: input.outside.map((entry) => ({ pages: [...new Set(entry.pages)], whyNl: entry.whyNl.trim() })),
  };
}

interface NamedStep {
  /** "afspraak/formulier": how a finding names the step. */
  ref: string;
  task: string;
  pages: string[];
  partsNl: string[];
}
const stepsOf = (core: CoreTasks): NamedStep[] => core.tasks.flatMap((task) => task.steps.map((step) => ({ ref: `${task.id}/${step.id}`, task: task.id, pages: step.pages, partsNl: step.partsNl })));

/** The steps on the pages a finding names, in the order of the core tasks: the only ones it can belong to. */
export function stepsFor(finding: ReportFinding, core: CoreTasks): string[] {
  const pages = new Set([...finding.locations.map((location) => location.page), ...(finding.pagesAffected.match(/\b[PD]\d+\b/g) ?? [])]);
  return stepsOf(core).filter((step) => step.pages.some((page) => pages.has(page))).map((step) => step.ref);
}

/**
 * From the step and the part an agent named for each finding to the core task it belongs to. The part has to be one
 * that was recorded with the step, or the finding has to be in the way there: a new part can not be thought of here.
 */
export function resolveSteps(findings: unknown[], evaluation: Evaluation, core: CoreTasks): { problems: string[]; findings: unknown[] } {
  const byId = new Map(evaluation.criteria.flatMap((criterion) => criterion.findings).map((finding) => [finding.id, finding]));
  const steps = new Map(stepsOf(core).map((step) => [step.ref, step]));
  const problems: string[] = [];
  const resolved = findings.map((entry, index) => {
    const finding = isObject(entry) && typeof entry["finding"] === "string" ? byId.get(entry["finding"]) : undefined;
    // Not a finding: the check on the weighing says so.
    if (!isObject(entry) || !finding) return entry;
    const at = `findings[${index}] (${finding.id})`;
    const { step, part } = entry;
    if (entry["task"] !== undefined) problems.push(`${at}: task is not asked for; name the step, and the core task follows from it`);
    if (step === null) {
      if (part !== undefined) problems.push(`${at}: part is only for a finding with a step`);
      return { ...entry, task: null };
    }
    const own = stepsFor(finding, core);
    if (typeof step !== "string" || !(step === TASK_ALL || own.includes(step))) {
      problems.push(`${at}: step must be ${own.length > 0 ? `one of ${own.join(", ")} (the steps on the pages of this finding), ` : "(no step is on the pages of this finding) "}"${TASK_ALL}" or null`);
      return { ...entry, task: null };
    }
    const parts = step === TASK_ALL ? core.everywhereNl : steps.get(step)!.partsNl;
    if (part !== ON_THE_WAY && !(typeof part === "string" && parts.includes(part.trim()))) problems.push(`${at}: part must be, word for word, one of ${[...parts, ON_THE_WAY].map((name) => `"${name}"`).join(", ")}; when the finding is about something else, step is null`);
    return { ...entry, task: step === TASK_ALL ? TASK_ALL : steps.get(step)!.task };
  });
  return { problems, findings: resolved };
}
