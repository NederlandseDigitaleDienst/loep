#!/usr/bin/env node
/**
 * Did the shared reading of the audit firms change since loep wrote it down (#969)?
 *
 *   node scripts/shared-readings.ts
 *
 * Reads the issues of WCAG-Audit-Discussions on GitHub and compares them with
 * data/shared-readings.json. Exits with 1 when a label changed or an issue is new, so a new
 * agreement does not pass by unseen. It changes nothing: what another status means for a decision
 * rule is for a person to say. Afterwards update the list, the section "Gedeelde lezing" of the
 * procedure, and checkedOn.
 */
import { SHARED_READINGS, readingDifferences, readingName, readingUrl, type SharedRepository, type SourceIssue } from "../src/lib/shared-readings.ts";

const PER_PAGE = 100;

/** Every issue of a repository, open and closed, without its pull requests. */
async function issuesOf(repository: SharedRepository): Promise<SourceIssue[]> {
  const path = new URL(SHARED_READINGS.repositories[repository]).pathname;
  const token = process.env.GITHUB_TOKEN;
  const issues: SourceIssue[] = [];
  for (let page = 1; ; page++) {
    const response = await fetch(`https://api.github.com/repos${path}/issues?state=all&per_page=${PER_PAGE}&page=${page}`, {
      headers: { accept: "application/vnd.github+json", "user-agent": "loep", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    });
    if (!response.ok) throw new Error(`${repository}: GitHub antwoordt met ${response.status}. De status is niet nagegaan.`);
    const rows = (await response.json()) as { number: number; title: string; labels: { name: string }[]; pull_request?: unknown }[];
    issues.push(...rows.filter((row) => !row.pull_request).map((row) => ({ number: row.number, title: row.title, labels: row.labels.map((label) => label.name) })));
    if (rows.length < PER_PAGE) break;
  }
  if (issues.length === 0) throw new Error(`${repository}: GitHub geeft geen enkel issue. De status is niet nagegaan.`);
  return issues;
}

const lines: string[] = [];
for (const repository of Object.keys(SHARED_READINGS.repositories) as SharedRepository[]) {
  const issues = await issuesOf(repository);
  const { changed, unknown } = readingDifferences(repository, issues);
  for (const { reading, criteria, now, gone } of changed) lines.push(`${readingName(reading)} (${criteria.join(", ")}): ${gone ? "bestaat niet meer" : `was "${reading.label ?? "geen label"}", is nu "${now ?? "geen label"}"`}. ${readingUrl(reading)}`);
  for (const { issue, label, criteria } of unknown) lines.push(`${readingName({ repository, number: issue.number })} staat niet in de lijst: "${issue.title}", ${label ?? "geen label"}${criteria.length > 0 ? `, criterium ${criteria.join(", ")}` : ""}. ${readingUrl({ repository, number: issue.number })}`);
  process.stdout.write(`${repository}: ${issues.length} issues gelezen, ${changed.length} veranderd, ${unknown.length} niet in de lijst\n`);
}
if (lines.length > 0) {
  process.stdout.write(`\n${lines.map((line) => `- ${line}`).join("\n")}\n\nWerk toolbox/data/shared-readings.json bij en daarna het kopje "Gedeelde lezing" in de procedure. Een issue dat bij geen procedure hoort, komt met de reden onder "elsewhere".\n`);
  process.exitCode = 1;
}
