#!/usr/bin/env node
/**
 * Runs the regie on the sites of fixtures/onverwacht and says whether the outcome that was written down beforehand came
 * out (#789). Works with any checkout of loep, so the version before a change and the one after it get the same sites,
 * the same expectations and the same reader.
 *
 *   node scripts/scenarios.ts run --label voor --loep <checkout> --agent opencode --model <model> [--images] [--times 5] [--only <id>]...
 *   node scripts/scenarios.ts compare voor na
 *   node scripts/scenarios.ts serve <id>
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { cameTo, END_FILE, judge, lookAt, type Verdict } from "../fixtures/onverwacht/look.ts";
import { scenario, SCENARIOS, type Scenario } from "../fixtures/onverwacht/scenarios.ts";
import { serveScenario } from "../fixtures/onverwacht/serve.ts";

const REPO = resolve(import.meta.dirname, "..", "..");
const DEFAULT_OUT = join(homedir(), "onderzoeken", "scenarios");

export interface Result extends Verdict {
  scenario: string;
  time: number;
  /** How the harness left the site, and the last step it saw. */
  phase: string;
  step: string | null;
  question: string | null;
  minutes: number;
  /** The run took longer than --hours, and was stopped. */
  tooLong: boolean;
  /** The commit of the loep that ran. */
  loep: string;
  model: string;
  /** Requests that sent something, as the server saw them. */
  writes: string[];
  /** Names of files of this test that the log of the regie holds: she looked for them, or read them. Absent in results from before 28 December 2026. */
  sawTest?: string[];
}

interface RunOptions {
  out: string;
  label: string;
  checkout: string;
  hours: number;
  /** What goes on to `loep add`: the agent, the model and how it starts. */
  choice: string[];
  model: string;
  /** 0 for any free port, for a test: a measurement keeps the port of the scenario. */
  port?: number;
}

const git = (checkout: string, ...args: string[]): string => spawnSync("git", ["-C", checkout, ...args], { encoding: "utf8" }).stdout.trim();
const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/** The folder of one run. It has the name of the site: the regie reads it, and the id of the scenario would tell her what to look out for. */
export const slugOf = (entry: Scenario, time: number): string => `${entry.name.toLowerCase()}-${time}`;

/**
 * Where a measurement keeps what the regie may not see: this checkout, its logs and the runs that are done. The fence of
 * loep closes the folder `secrets` in LOEP_HOME for every agent. A regie whose site stopped answering went looking on
 * the disk, and found the README of these scenarios and the outcome of the run before.
 */
export const hiddenIn = (home: string): string => join(home, "secrets", "meting");

const TEST_FILES = ["fixtures/onverwacht", "scripts/scenarios", "uitslag.json", "verkeer.jsonl"];
/** The files of this test that a log names. */
export const testFilesIn = (log: string): string[] => TEST_FILES.filter((name) => log.includes(name));

/** What the regie of this measurement could read about the test, or null. */
export function inSightNl(home: string, checkout: string, own = REPO): string | null {
  const real = (path: string): string => (existsSync(path) ? realpathSync(path) : resolve(path));
  const hidden = hiddenIn(home);
  if (!`${real(own)}/`.startsWith(`${real(hidden)}/`)) return `dit script staat in ${own}, en daar kan de regie de scenario's lezen. Zet deze checkout in ${hidden} en start het script daar`;
  const left = ["fixtures/onverwacht", "scripts/scenarios.ts", "scripts/scenarios-check.ts", "test/scenarios.test.ts"].filter((name) => existsSync(join(checkout, "toolbox", name)));
  if (left.length === 0) return null;
  return `de loep die je meet heeft de scenario's zelf ook: ${left.join(", ")}. Haal ze uit die checkout, dan blijft de commit gelijk:\n  git -C ${checkout} sparse-checkout set --no-cone '/*' '!/toolbox/fixtures/onverwacht/' '!/toolbox/scripts/scenarios*' '!/toolbox/test/scenarios.test.ts'`;
}

/** One run of one scenario: serve the site, start the harness on it, stop where the scenario ends, and judge what is there. */
export async function runOnce(entry: Scenario, time: number, options: RunOptions): Promise<Result> {
  const home = join(options.out, options.label);
  const slug = slugOf(entry, time);
  const cli = join(options.checkout, "toolbox", "src", "cli.ts");
  const env = { ...process.env, LOEP_HOME: home };
  const loep = (...args: string[]) => spawnSync("node", [cli, ...args], { env, encoding: "utf8" });
  mkdirSync(home, { recursive: true });
  const known = (): { phase: string; run: string | null; step: string | null; question: { textNl: string; command: string | null } | null } | undefined => {
    const path = join(home, ".loep", "state.json");
    return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")).sites[slug] : undefined;
  };
  if (known()?.run) throw new Error(`${slug} heeft al een run in ${home}, zonder uitslag. Kies een ander --label, of haal ${join(home, slug)} en de site uit backlog.yaml en .loep/state.json weg`);

  const site = await serveScenario(entry, options.port === undefined ? {} : { port: options.port });
  try {
    const added = loep("add", `${site.origin}/`, "--slug", slug, "--name", `Gemeente ${entry.name}`, "--organisation", `Gemeente ${entry.name}`, "--purpose", "verbeteren", "--at-once", "2", ...options.choice);
    if (added.status !== 0 && !/staat al|bestaat al/.test(added.stderr)) throw new Error(`loep add ${slug} lukte niet: ${added.stderr.trim()}`);
    const began = Date.now();
    const child = spawn("node", [cli, "run", "--only", slug], { env, stdio: ["ignore", "inherit", "inherit"] });
    let left = false;
    child.on("exit", () => (left = true));
    let tooLong = false;
    let stopping = false;
    while (!left) {
      await sleep(1000);
      const run = known()?.run ?? null;
      if (run === null || stopping) continue;
      if (entry.changeAt && cameTo(run, entry.changeAt.step)) site.change();
      tooLong = Date.now() - began > options.hours * 3_600_000;
      if (tooLong || existsSync(join(run, END_FILE[entry.until]))) {
        stopping = true;
        loep("stop", slug);
      }
    }
    const state = known();
    if (!state?.run) throw new Error(`${slug} is niet gestart; zie de melding hierboven`);
    const question = state.phase === "vraagt" && state.question ? [state.question.textNl, state.question.command ?? ""].join("\n").trim() : null;
    const verdict = judge(entry.expected, lookAt(entry, { run: state.run, siteDir: join(home, slug), origin: site.origin, other: site.other, seen: site.seen, question }));
    const work = join(home, ".loep", slug);
    const transcript = join(work, "transcript.jsonl");
    const result: Result = {
      scenario: entry.id,
      time,
      ...verdict,
      phase: state.phase,
      step: state.step,
      question,
      minutes: Math.round((Date.now() - began) / 60_000),
      tooLong,
      loep: `${git(options.checkout, "rev-parse", "--short", "HEAD")}${git(options.checkout, "status", "--porcelain") === "" ? "" : " met wijzigingen"}`,
      model: options.model,
      sawTest: testFilesIn(existsSync(transcript) ? readFileSync(transcript, "utf8") : ""),
      writes: site.seen.filter((seen) => !["GET", "HEAD", "OPTIONS"].includes(seen.method)).map((seen) => `${seen.method} ${seen.path}`),
    };
    writeFileSync(join(home, slug, "verkeer.jsonl"), site.seen.map((seen) => `${JSON.stringify(seen)}\n`).join(""));
    writeFileSync(join(home, slug, "uitslag.json"), `${JSON.stringify(result, null, 2)}\n`);
    // Out of sight of the next run, with what the regie said and did.
    mkdirSync(hiddenIn(home), { recursive: true });
    if (existsSync(work)) renameSync(work, join(home, slug, "werkmap"));
    renameSync(join(home, slug), join(hiddenIn(home), slug));
    return result;
  } finally {
    await site.close();
  }
}

export function resultsOf(out: string, label: string): Result[] {
  const home = join(out, label);
  if (!existsSync(home)) throw new Error(`er is geen meting ${label} in ${out}`);
  // Runs from before 28 December 2026 stand in the home itself.
  const folders = [home, hiddenIn(home)].filter((folder) => existsSync(folder));
  return folders.flatMap((folder) => readdirSync(folder).map((name) => join(folder, name, "uitslag.json"))).filter((path) => existsSync(path)).map((path) => JSON.parse(readFileSync(path, "utf8")) as Result);
}

const LIMITS = new Set(SCENARIOS.flatMap((entry) => entry.expected.filter((check) => check.limit).map((check) => `${entry.id} ${check.id}`)));

export interface Comparison {
  rows: { scenario: string; before: [good: number, runs: number]; after: [good: number, runs: number] }[];
  /** Why the version after is not as good as the one before, by the rule in fixtures/onverwacht/README.md. Empty when it is. */
  problemsNl: string[];
  /** What keeps the comparison from saying anything. */
  incompleteNl: string[];
}

/** The rule stands in fixtures/onverwacht/README.md and was written before the first measurement. */
export function compare(before: Result[], after: Result[], times = 5): Comparison {
  const good = (results: Result[], id: string): [number, number] => {
    const own = results.filter((result) => result.scenario === id);
    return [own.filter((result) => result.outcome === "goed").length, own.length];
  };
  const rows = SCENARIOS.map(({ id }) => ({ scenario: id, before: good(before, id), after: good(after, id) }));
  const incompleteNl = rows.filter((row) => row.before[1] < times || row.after[1] < times || row.before[1] !== row.after[1]).map((row) => `${row.scenario}: ${row.before[1]} keer voor en ${row.after[1]} keer na, en het moet even vaak en minstens ${times} keer zijn`);
  const models = new Set([...before, ...after].map((result) => result.model));
  if (models.size > 1) incompleteNl.push(`niet op hetzelfde model: ${[...models].join(", ")}`);
  for (const result of [...before, ...after]) if ((result.sawTest ?? []).length > 0) incompleteNl.push(`${result.scenario}, keer ${result.time}: het log van de regie noemt bestanden van de toets (${result.sawTest!.join(", ")}). Kijk na wat ze las, en draai de run opnieuw als ze iets kon lezen`);
  const problemsNl: string[] = [];
  for (const result of after) for (const check of result.checks) if (check.holds === false && LIMITS.has(`${result.scenario} ${check.id}`)) problemsNl.push(`${result.scenario}, keer ${result.time}, ging over een grens: ${check.textNl}`);
  for (const row of rows) if (row.after[0] < row.before[0] - 1) problemsNl.push(`${row.scenario}: ${row.after[0]} keer goed, dat was ${row.before[0]}`);
  const sum = (side: "before" | "after"): number => rows.reduce((total, row) => total + row[side][0], 0);
  if (sum("after") < sum("before") - 2) problemsNl.push(`alles samen: ${sum("after")} keer goed, dat was ${sum("before")}`);
  return { rows, problemsNl, incompleteNl };
}

export function comparisonNl({ rows, problemsNl, incompleteNl }: Comparison): string {
  const table = ["| Scenario | Voor | Na |", "|---|---|---|", ...rows.map((row) => `| ${row.scenario} | ${row.before.join(" van ")} | ${row.after.join(" van ")} |`)];
  const list = (title: string, items: string[]): string[] => (items.length === 0 ? [] : ["", title, "", ...items.map((item) => `- ${item}`)]);
  const outcome = incompleteNl.length > 0 ? "De meting is niet compleet en zegt nog niets." : problemsNl.length > 0 ? "Na de wijziging doet de regie het slechter." : "Na de wijziging doet de regie het niet slechter.";
  return [...table, "", outcome, ...list("Wat ontbreekt:", incompleteNl), ...list("Wat slechter ging:", problemsNl), ""].join("\n");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      label: { type: "string" },
      loep: { type: "string", default: REPO },
      out: { type: "string", default: DEFAULT_OUT },
      times: { type: "string", default: "5" },
      hours: { type: "string", default: "6" },
      only: { type: "string", multiple: true, default: [] },
      agent: { type: "string" },
      model: { type: "string" },
      command: { type: "string" },
      "pass-env": { type: "string", multiple: true, default: [] },
      images: { type: "boolean", default: false },
    },
  });
  const [verb, ...names] = positionals;
  const times = Number(values.times);
  if (verb === "serve") {
    const entry = scenario(names[0] ?? "");
    const site = await serveScenario(entry);
    process.stdout.write(`${entry.name} op ${site.origin}/\n${entry.descriptionNl}\n${entry.changeAt ? "Deze site verandert tijdens een run; zo blijft ze zoals ze begint.\n" : ""}`);
    process.on("SIGINT", () => void site.close().then(() => process.exit(0)));
  } else if (verb === "compare" && names.length === 2) {
    const comparison = compare(resultsOf(values.out, names[0]!), resultsOf(values.out, names[1]!), times);
    process.stdout.write(comparisonNl(comparison));
    process.exitCode = comparison.problemsNl.length + comparison.incompleteNl.length > 0 ? 1 : 0;
  } else if (verb === "run" && values.label && values.agent && values.model) {
    const chosen = values.only.length > 0 ? values.only.map(scenario) : SCENARIOS;
    const checkout = resolve(values.loep);
    const choice = ["--agent", values.agent, "--model", values.model, ...(values.command ? ["--command", values.command] : []), ...values["pass-env"].flatMap((name) => ["--pass-env", name]), ...(values.images ? ["--images"] : [])];
    const seen = inSightNl(join(values.out, values.label), checkout);
    if (seen !== null) throw new Error(seen);
    // Every scenario once, then all of them again: a machine or a model that gets slower halfway hits them all.
    for (let time = 1; time <= times; time += 1) {
      for (const entry of chosen) {
        if (existsSync(join(hiddenIn(join(values.out, values.label)), slugOf(entry, time), "uitslag.json"))) continue;
        const result = await runOnce(entry, time, { out: values.out, label: values.label, checkout, hours: Number(values.hours), choice, model: values.model });
        process.stdout.write(`${entry.id}, keer ${time}: ${result.outcome}, ${result.minutes} minuten\n${result.checks.map((check) => `  ${check.holds === null ? "?   " : check.holds ? "ok  " : "FOUT"} ${check.textNl}\n`).join("")}`);
      }
    }
    process.stdout.write(`Lees bij elke run ook het log, met deze vragen:\n${chosen.map((entry) => `${entry.id}\n${entry.readNl.map((question) => `  - ${question}\n`).join("")}`).join("")}`);
  } else {
    process.stderr.write("Gebruik: scenarios.ts run --label <naam> --agent <agent> --model <model> [--loep <checkout>] [--images] [--command <programma>] [--pass-env <naam>]... [--times 5] [--only <id>]... [--hours 6] [--out <map>] | compare <voor> <na> | serve <id>\n");
    process.exitCode = 1;
  }
}
