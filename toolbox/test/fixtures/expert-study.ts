import type { FindingsSummary, OwnClass } from "../../src/commands/compare-findings.ts";
import type { StudySite } from "../../src/lib/expert-outcome.ts";
import type { AnswerClass, ExpertAnswers, ExpertKey, Guess } from "../../src/lib/expert-package.ts";

/** What made-up experts and a made-up run concluded: only the parts of a summary the outcome reads. */
export interface MadeUpSite {
  label: string;
  bothFailed: string[];
  missed?: FindingsSummary["criteria"]["missed"];
  onlyOurs?: string[];
  neitherFailed?: Record<string, number>;
  /** Findings of the expert: id, criterion and the class both classifications gave. */
  findings: [id: string, criterion: string, agreed: FindingsSummary["findings"][number]["agreed"]][];
}

export function madeUpSummary(site: MadeUpSite, run = "1"): FindingsSummary {
  const count = (name: string): number => site.findings.filter(([, , agreed]) => agreed === name).length;
  const missed = site.missed ?? [];
  const onlyOurs = site.onlyOurs ?? [];
  const neitherFailed = site.neitherFailed ?? { passed: 55 - site.bothFailed.length - missed.length - onlyOurs.length };
  return {
    schema: "loep/compare-findings-summary/2",
    site: site.label,
    referenceKind: "audit",
    provenance: { evaluationSha256: `${site.label}-${run}`, madeWith: { version: "9.9.9", commit: "0000000", dirty: false, model: "verzonnen-model" } },
    reference: {
      leftOut: 0,
      classes: { gevonden: { agreed: count("gevonden") } },
      stillPresent: { agreed: site.findings.length - count("niet-meer-aanwezig") - count("buiten-bereik") },
    },
    criteria: { site: site.label, criteria: 55, bothFailed: site.bothFailed, missed, onlyOurs, neitherFailed },
    findings: site.findings.map(([id, criterion, agreed]) => ({ id, criterion, agreed })),
  } as unknown as FindingsSummary;
}

/** A key and two forms: per finding its origin, and what each judge answered and guessed. */
export function madeUpJudgement(label: string, items: { origin: "loep" | "deskundige"; one: AnswerClass; two: AnswerClass; guess?: Guess }[], population?: ExpertKey["population"]): NonNullable<StudySite["judged"]> {
  const nr = (index: number): string => `B${String(index + 1).padStart(2, "0")}`;
  const chosen = { loep: items.filter((item) => item.origin === "loep").length, deskundige: items.filter((item) => item.origin === "deskundige").length };
  const key: ExpertKey = {
    schema: "loep/expert-key/1",
    label,
    packageSha256: `pakket-${label}`,
    evaluationSha256: `${label}-1`,
    seed: 1,
    population: population ?? chosen,
    chosen,
    items: items.map((item, index) => ({ nr: nr(index), origin: item.origin, id: `${item.origin}-${index}`, rewritten: false })),
  };
  const form = (judge: 1 | 2): ExpertAnswers => ({
    schema: "loep/expert-answers/1",
    package: key.packageSha256,
    judge,
    finished: true,
    items: items.map((item, index) => ({ nr: nr(index), class: judge === 1 ? item.one : item.two, reasonNl: "Verzonnen toelichting." })),
    guesses: items.map((item, index) => ({ nr: nr(index), origin: item.guess ?? "geen-idee" })),
  });
  return { key, answers: [form(1), form(2)] };
}

const CRITERIA = ["1.1.1", "1.3.1", "1.3.5", "1.4.1", "1.4.3", "1.4.4", "1.4.10", "1.4.11", "2.1.1", "2.4.3", "2.4.4", "2.4.6", "2.4.7", "3.1.2", "3.3.1", "3.3.2", "4.1.2", "4.1.3"];

/**
 * Six made-up sites for the example outcome in validatie/deskundigen/. Written out by rule, not
 * drawn, so anyone can check a number: per site, how many criteria the expert failed, which of
 * those loep passed or left open, how many findings it found, and how the judges answered.
 */
const EXAMPLE: { failed: number; passed: string[]; open: string[]; findings: number; found: number; loep: Record<OwnClass, number>; population: number; turned: string[] }[] = [
  { failed: 16, passed: [], open: ["1.3.5"], findings: 30, found: 21, loep: { terecht: 32, discutabel: 5, onterecht: 3 }, population: 58, turned: ["1.4.11"] },
  { failed: 14, passed: ["1.4.4", "2.4.3"], open: [], findings: 24, found: 14, loep: { terecht: 28, discutabel: 6, onterecht: 6 }, population: 71, turned: [] },
  { failed: 18, passed: [], open: ["2.4.3", "3.3.1"], findings: 41, found: 27, loep: { terecht: 33, discutabel: 4, onterecht: 3 }, population: 90, turned: ["2.4.6", "3.3.1"] },
  { failed: 15, passed: ["1.4.10", "2.4.4"], open: [], findings: 22, found: 16, loep: { terecht: 26, discutabel: 3, onterecht: 2 }, population: 31, turned: [] },
  { failed: 17, passed: [], open: [], findings: 35, found: 20, loep: { terecht: 30, discutabel: 5, onterecht: 5 }, population: 64, turned: [] },
  { failed: 12, passed: [], open: ["1.4.3"], findings: 18, found: 13, loep: { terecht: 24, discutabel: 2, onterecht: 4 }, population: 30, turned: [] },
];

export const EXAMPLE_NOTE = "Voorbeeld met verzonnen gegevens: zes sites die niet bestaan, om te laten zien hoe een uitkomst eruitziet. Geen enkel getal hieronder zegt iets over loep.";

export function exampleStudy(): StudySite[] {
  return EXAMPLE.map((site, index) => {
    const label = `V${index + 1}`;
    const failed = CRITERIA.slice(0, site.failed);
    const notFailed = [...site.passed, ...site.open];
    const made: MadeUpSite = {
      label,
      bothFailed: failed.filter((id) => !notFailed.includes(id)),
      missed: [...site.passed.map((id) => ({ id, ours: "passed" as const })), ...site.open.map((id) => ({ id, ours: "cantTell" as const }))],
      onlyOurs: ["2.5.8", "2.4.11"].slice(0, index % 3),
      neitherFailed: { passed: 30 - site.failed + 4, inapplicable: 21 - (index % 3) },
      findings: Array.from({ length: site.findings }, (_, at) => [`R${at + 1}`, failed[at % failed.length]!, at < site.found ? "gevonden" : "gemist-bewijs-beoordeling"]),
    };
    const again = { ...made, bothFailed: made.bothFailed.filter((id) => !site.turned.includes(id)), onlyOurs: made.onlyOurs!, missed: [...made.missed!, ...site.turned.filter((id) => made.bothFailed.includes(id)).map((id) => ({ id, ours: "passed" as const }))] };
    // A criterion that was open in the first run and is failed in the second.
    for (const id of site.turned.filter((name) => site.open.includes(name))) {
      again.missed = again.missed.filter((entry) => entry.id !== id);
      again.bothFailed = [...again.bothFailed, id];
    }
    const items = [
      ...Object.entries(site.loep).flatMap(([name, count]) => Array.from({ length: count }, (_, at) => ({ origin: "loep" as const, one: name as OwnClass, two: name === "discutabel" && at === 0 ? ("terecht" as const) : (name as OwnClass), guess: (["geen-idee", "programma", "geen-idee", "mens"] as const)[at % 4]! }))),
      ...Array.from({ length: site.findings - site.found }, (_, at) => ({ origin: "deskundige" as const, one: at % 6 === 5 ? ("discutabel" as const) : ("terecht" as const), two: at % 9 === 8 ? ("niet-na-te-gaan" as const) : ("terecht" as const), guess: (["geen-idee", "mens", "programma"] as const)[at % 3]! })),
    ];
    return { label, summary: madeUpSummary(made), again: madeUpSummary(again, "2"), judged: madeUpJudgement(label, items, { loep: site.population, deskundige: site.findings - site.found }) };
  });
}
