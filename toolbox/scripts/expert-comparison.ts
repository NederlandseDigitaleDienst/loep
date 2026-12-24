#!/usr/bin/env node
/**
 * The comparison of loep with audits by experts (#185), after `loep dev compare --findings merge`.
 * What it measures and who does what: validatie/deskundigen/protocol.md.
 */
import { randomInt } from "node:crypto";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { findingsSummary, INPUT, type CompareInput, type FindingsSummary } from "../src/commands/compare-findings.ts";
import { readJson, writeFileAtomic, writeJson } from "../src/lib/canonical.ts";
import { conclusionNl, expertMarkdown, expertOutcome, type StudySite, type Thresholds } from "../src/lib/expert-outcome.ts";
import { answerProblems, DEFAULT_MAX, formHtml, makePackage, type ExpertAnswers, type ExpertKey, type Rewrites } from "../src/lib/expert-package.ts";

const USAGE = `node scripts/expert-comparison.ts <step> [options]

  package --run <run> --label <S1> --form <file.html> --key <file.json>
          [--texts <file.json>] [--max ${DEFAULT_MAX}] [--seed <number>]
                         Write one form with the findings of loep and those of the expert that loep missed,
                         without their origin, and the key that says where each came from. The key goes into
                         another folder than the form. Needs a run with both classifications of compare --findings.
  check --key <file.json> --answers <file.json>
                         Check a form an expert filled in; exits with 1 when something is missing
  outcome --study <file.json> --out <dir>
                         Write uitkomst.md and uitkomst.json: the cross table, every measure with its
                         interval, and the thresholds. The study names per site a label and its files,
                         relative to the study.
`;

/** Which files belong to which site. Paths are relative to this file; a label never names the site. */
interface StudyFile {
  schema: "loep/expert-study/1";
  noteNl: string;
  sites: { label: string; findings: string; again?: string; key?: string; answers?: string[] }[];
}

const THRESHOLDS = fileURLToPath(new URL("../../validatie/deskundigen/drempels.json", import.meta.url));
const SUMMARY_SCHEMA: FindingsSummary["schema"] = "loep/compare-findings-summary/2";

async function readSummary(path: string): Promise<FindingsSummary> {
  const summary = await readJson<FindingsSummary>(path);
  if (summary.schema !== SUMMARY_SCHEMA) throw new Error(`${path}: geen uitkomst van compare --findings merge in de vorm ${SUMMARY_SCHEMA}`);
  return summary;
}

async function readAnswers(path: string, key: ExpertKey): Promise<ExpertAnswers> {
  const answers = await readJson<ExpertAnswers>(path);
  const problems = answerProblems(answers, key);
  if (problems.length > 0) throw new Error(`${path}:\n${problems.map((problem) => `- ${problem}`).join("\n")}`);
  return answers;
}

export async function studySites(studyPath: string): Promise<{ noteNl: string; sites: StudySite[] }> {
  const study = await readJson<StudyFile>(studyPath);
  if (study.schema !== "loep/expert-study/1") throw new Error(`${studyPath}: geen vergelijking (schema loep/expert-study/1)`);
  const at = (path: string): string => resolve(dirname(studyPath), path);
  const sites: StudySite[] = [];
  for (const site of study.sites) {
    if ((site.key === undefined) !== (site.answers === undefined)) throw new Error(`${site.label}: een sleutel en ingevulde formulieren horen bij elkaar`);
    const key = site.key === undefined ? null : await readJson<ExpertKey>(at(site.key));
    const answers: ExpertAnswers[] = [];
    if (key) for (const path of site.answers!) answers.push(await readAnswers(at(path), key));
    sites.push({
      label: site.label,
      summary: await readSummary(at(site.findings)),
      ...(site.again === undefined ? {} : { again: await readSummary(at(site.again)) }),
      ...(key ? { judged: { key, answers } } : {}),
    });
  }
  return { noteNl: study.noteNl, sites };
}

async function main(args: string[]): Promise<void> {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: Object.fromEntries(["run", "label", "form", "key", "texts", "max", "seed", "answers", "study", "out"].map((name) => [name, { type: "string" as const }])),
  }) as { positionals: string[]; values: Record<string, string | undefined> };
  const need = (name: string): string => values[name] ?? fail(`--${name} ontbreekt\n\n${USAGE}`);
  const whole = (name: string, otherwise: number): number => {
    if (values[name] === undefined) return otherwise;
    const value = Number(values[name]);
    return Number.isInteger(value) && value > 0 ? value : fail(`--${name} moet een geheel getal boven 0 zijn`);
  };
  switch (positionals[0]) {
    case "package": {
      const [run, form, keyPath] = [need("run"), resolve(need("form")), resolve(need("key"))];
      if (dirname(form) === dirname(keyPath)) fail("de sleutel hoort niet in de map van het formulier: wie de map doorstuurt, stuurt de herkomst mee");
      for (const path of [form, keyPath]) if (existsSync(path)) fail(`${path} bestaat al; een tweede pakket van dezelfde site past niet bij formulieren die al zijn verstuurd`);
      const { pack, key } = makePackage({
        label: need("label"),
        summary: await findingsSummary(run),
        input: await readJson<CompareInput>(join(run, INPUT)),
        seed: whole("seed", randomInt(1, 2 ** 32)),
        max: whole("max", DEFAULT_MAX),
        ...(values.texts === undefined ? {} : { rewrites: await readJson<Rewrites>(values.texts) }),
      });
      await writeJson(keyPath, key);
      await writeFileAtomic(form, formHtml(pack));
      process.stdout.write(`${pack.items.length} bevindingen: ${key.chosen.loep} van de ${key.population.loep} van loep en ${key.chosen.deskundige} van de ${key.population.deskundige} die loep miste\nVoor de deskundige: ${form}\nHoud zelf: ${keyPath}\n`);
      return;
    }
    case "check": {
      await readAnswers(need("answers"), await readJson<ExpertKey>(need("key")));
      process.stdout.write("OK: het formulier is volledig ingevuld\n");
      return;
    }
    case "outcome": {
      const out = need("out");
      const { noteNl, sites } = await studySites(need("study"));
      const outcome = expertOutcome(sites, await readJson<Thresholds>(THRESHOLDS), noteNl);
      await writeJson(join(out, "uitkomst.json"), outcome);
      await writeFileAtomic(join(out, "uitkomst.md"), expertMarkdown(outcome));
      process.stdout.write(`${conclusionNl(outcome)}\n${join(out, "uitkomst.md")}\n`);
      return;
    }
    default:
      process.stdout.write(USAGE);
      if (positionals.length > 0) process.exitCode = 1;
  }
}

function fail(message: string): never {
  throw new Error(message);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error: Error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}
