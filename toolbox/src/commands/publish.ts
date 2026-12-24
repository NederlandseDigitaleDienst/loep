import { copyFile, readdir, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { readJson, writeFileAtomic, writeJson } from "../lib/canonical.ts";
import { evaluationHash, type Evaluation } from "../lib/evaluation.ts";
import { siteAddressOf } from "../lib/origins.ts";
import { deriveReport } from "../lib/report-markdown.ts";
import { comparable, type Publication, type Round } from "../lib/rounds.ts";
import { siteIndex, withRoundBar, type SiteOf } from "../lib/rounds-html.ts";
import { renderOutside } from "./render.ts";
import { readEvaluation, signatureIsCurrent } from "./sign.ts";
import { SIGNED_DIR } from "./verify.ts";

export interface PublishResult {
  /** The directory of this round: `<out>/<site>/<date>/`. */
  round: string;
  /** The index of the site, with every round in `<out>/<site>/`. */
  index: string;
  publication: Publication;
  /** What the reader should know: a PDF that is not there, a concept that is not signed. */
  notesNl: string[];
}

export const PUBLICATION_FILE = "publicatie.json";

/** The list of rounds at the root of a site: what a copy elsewhere is compared with before it is replaced. */
export const ROUNDS_FILE = "ronden.json";

export interface Rounds {
  schema: "loep/rounds/1";
  rounds: { dir: string; evaluationSha256: string; files: string[] }[];
}

/** The name of the directory of a site: its host and path, in letters, digits and hyphens. */
export function siteSlug(baseUrl: string): string {
  const url = new URL(baseUrl);
  return [url.hostname, ...url.pathname.split("/").filter(Boolean)].join("-").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

/**
 * The directory of a round under the site: the date of the evaluation. A second evaluation on the
 * same day gets `-2`, `-3`; the same evaluation published again goes to the directory it had.
 */
async function roundDir(siteDir: string, date: string, hash: string): Promise<string> {
  for (let n = 1; ; n++) {
    const dir = join(siteDir, n === 1 ? date : `${date}-${n}`);
    const file = join(dir, PUBLICATION_FILE);
    if (!existsSync(file) || (await readJson<Round["publication"]>(file)).evaluationSha256 === hash) return dir;
  }
}

/**
 * Put the report of a run in a directory for publication, in a fixed layout: `<out>/<site>/<date>/`
 * with the report as one HTML page, the PDFs when `render` made them, and `publicatie.json`; and
 * `<out>/<site>/index.html` with every round published there, compared per criterion. A bar around each
 * report leads to the other rounds. Only what the report already shows goes
 * in: no manifest, no answers, no observations, no sessions. Nothing in the run changes. Where the
 * directory goes online is for the organisation to decide.
 */
export async function publish(runDir: string, out: string, options: { site?: string } = {}): Promise<PublishResult> {
  const evaluation = await readEvaluation(resolve(runDir, "evaluation.json"));
  const signed = signatureIsCurrent(evaluation);
  const hash = evaluationHash(evaluation);
  const site = options.site ?? siteSlug(siteAddressOf(evaluation.site));
  if (!/^[a-z0-9][a-z0-9-]*$/.test(site)) throw new Error(`--site "${site}" mag alleen kleine letters, cijfers en streepjes bevatten`);
  const siteDir = resolve(out, site);
  const dir = await roundDir(siteDir, evaluation.evaluatedAt.slice(0, 10), hash);
  const notesNl: string[] = [];

  await writeFileAtomic(join(dir, "index.html"), await renderOutside(runDir, "standalone"));
  const files = ["index.html"];
  // The PDFs that render made for this state of the run: the signed ones after signing, the concept before.
  const source = join(runDir, signed ? SIGNED_DIR : "report");
  for (const pdf of ["rapport.pdf", "rapport-kort.pdf"]) {
    if (!existsSync(join(source, pdf))) continue;
    await copyFile(join(source, pdf), join(dir, pdf));
    files.push(pdf);
  }
  if (!files.includes("rapport.pdf")) notesNl.push(`er staat geen rapport.pdf in ${source}: draai render, en publiceer daarna opnieuw als de pdf erbij moet`);
  if (!signed) notesNl.push("het rapport is niet afgetekend: het staat er als concept");

  const derived = deriveReport(evaluation);
  const signature = signed ? evaluation.signature! : null;
  const publication: Publication = {
    schema: "loep/publication/2",
    site: evaluation.site.name,
    baseUrl: evaluation.site.baseUrl,
    evaluatedAt: evaluation.evaluatedAt,
    evaluationSha256: hash,
    sealSha256: signature?.sealSha256 ?? null,
    signed,
    signedAt: signature?.signedAt ?? null,
    signedBy: signature ? `${signature.role} (${signature.organisation})` : null,
    status: { "2.1": derived.status["2.1"].status, "2.2": derived.status["2.2"].status },
    files,
    ...comparable(evaluation),
  };
  await writeJson(join(dir, PUBLICATION_FILE), publication);
  const index = await writeSiteIndex(siteDir, evaluation);
  return { round: dir, index, publication, notesNl };
}

/** Write the index of a site, its list of rounds and the bar around each report again, from the rounds that are in its directory. */
export async function writeSiteIndex(siteDir: string, evaluation: SiteOf): Promise<string> {
  const rounds = await roundsOf(siteDir);
  const index = join(siteDir, "index.html");
  await writeFileAtomic(index, siteIndex(evaluation, rounds));
  for (const { dir } of rounds) {
    const page = join(siteDir, dir, "index.html");
    if (existsSync(page)) await writeFileAtomic(page, withRoundBar(await readFile(page, "utf8"), dir, rounds, evaluation));
  }
  const list: Rounds = { schema: "loep/rounds/1", rounds: rounds.map(({ dir, publication }) => ({ dir, evaluationSha256: publication.evaluationSha256, files: publication.files })) };
  await writeJson(join(siteDir, ROUNDS_FILE), list);
  return index;
}

/** Every round published under a site, newest first, with its directory name. */
export async function roundsOf(siteDir: string): Promise<Round[]> {
  const rounds: Round[] = [];
  for (const entry of await readdir(siteDir, { withFileTypes: true })) {
    const file = join(siteDir, entry.name, PUBLICATION_FILE);
    if (entry.isDirectory() && existsSync(file)) rounds.push({ dir: entry.name, publication: JSON.parse(await readFile(file, "utf8")) as Round["publication"] });
  }
  return rounds.sort((a, b) => b.publication.evaluatedAt.localeCompare(a.publication.evaluatedAt) || b.dir.localeCompare(a.dir));
}
