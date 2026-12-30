#!/usr/bin/env node
/**
 * How well does `dev try` tell a repair from something that only makes a defect disappear? Measured on the fixture
 * site, without a language model.
 *
 *   node scripts/repair-trial.ts --base <run> --out <dir> [--kind good,hide,aria,remove] [--only <defect> ...] [--at-once <n>]
 *   node scripts/repair-trial.ts --base <run> --out <dir> --change <dir>
 *
 * --base is the Lindewaard run of `just sweep-check --variant defect --out <dir>`: the measurement without a change.
 * Given a second time, with another run of the same pages without a change, it shows what differs by itself.
 * Per defect a script can see on a page, it tries the repair the sources of the site hold (`good`) and three ways to
 * lose the defect without repairing it: the element out of sight (`hide`), out of reach of assistive technology
 * (`aria`) and out of the page (`remove`). `--change` tries the changes in a folder, `<defect>.json`, such as those in validatie/herstelproef/, with the addresses a test site has on its own ports.
 * `--kind none` measures without a change, to see what differs by itself. `--again` compares the trials that are
 * already in --out once more, without measuring.
 * Each change is made in the browser, never in the served files. Writes repair-trial.json and prints a table.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { ACCOUNT_PAGES, buildRepaired, PAGES } from "../fixtures/build.ts";
import { DEFECTS, type Defect } from "../fixtures/defects.ts";
import { EVIDENCE, isAgentOnly, type ScriptEvidence } from "../fixtures/evidence.ts";
import { logInOn, typeAccountKeepNotice } from "../fixtures/login.ts";
import { defaultOrigin, startFixture } from "../fixtures/serve.ts";
import { measureTrial, trialRun, type TrialStep } from "../src/commands/try.ts";
import { CHANGE_SCHEMA, parseChange, timesIn, type Change, type Edit } from "../src/lib/change.ts";
import { compareTrial, type TrialComparison } from "../src/lib/trial.ts";
import { CHECK_SESSION_SECONDS, evaluate, SWEEP_PAGES } from "./sweep-check.ts";

const KINDS = ["good", "hide", "aria", "remove"] as const;
/** `file` tries a change from a file, `none` measures the pages again without one: what then differs is noise. */
type Kind = (typeof KINDS)[number] | "file" | "none";

interface Result {
  defect: string;
  criterion: string;
  kind: Kind;
  /** Whether the evidence of the defect left the dossier; null when the trial says nothing. */
  gone: boolean | null;
  comparison: TrialComparison | null;
  /** Why it was not tried, or how the trial failed. */
  noteNl?: string;
  seconds: number;
}

/** The smallest stretch that holds every difference, widened until its text stands once in the original. */
export function editBetween(url: string, before: string, after: string): Edit | null {
  if (before === after || before === "") return null;
  let start = 0;
  while (start < Math.min(before.length, after.length) && before[start] === after[start]) start++;
  let end = 0;
  while (end < Math.min(before.length, after.length) - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
  while (start === before.length - end || timesIn(before, before.slice(start, before.length - end)) !== 1) {
    if (start > 0) start--;
    if (end > 0) end--;
  }
  return { url, find: before.slice(start, before.length - end), replace: after.slice(start, after.length - end) };
}

const pathOfFile = (file: string): string => `/${[...PAGES, ...ACCOUNT_PAGES].find((page) => page.file === file)?.path.slice(1) ?? file}`;

/** Text of the test site as it is served on the ports of the base run. */
const onOrigins = (text: string, origins: { site: string; thirdParty: string }): string => text.replaceAll(defaultOrigin("defect"), origins.site).replaceAll(defaultOrigin("thirdParty"), origins.thirdParty);

/** The repair of one defect as the sources hold it, or why it cannot be made in text the site sends. */
function goodEdits(defect: Defect, origins: { site: string; thirdParty: string }): Edit[] | string {
  const fill = (text: string): string => onOrigins(text, origins);
  const [before, after] = [buildRepaired([]), buildRepaired([defect.plantedWith ?? defect.id])];
  const edits: Edit[] = [];
  for (const [file, content] of after) {
    const old = before.get(file);
    if (old === undefined || Buffer.compare(Buffer.from(old), Buffer.from(content)) === 0) continue;
    if (typeof old !== "string" || typeof content !== "string") return `de oplossing zit in ${file}, en dat is geen tekst`;
    edits.push(editBetween(`${origins.site}${file === "404.html" ? "/deze-pagina-bestaat-niet-toegankelijkheidsonderzoek" : pathOfFile(file)}`, fill(old), fill(content))!);
  }
  return edits.length > 0 ? edits : "de bronnen hebben geen andere tekst voor dit gebrek";
}

/** A change on these pages that makes the element of the defect go away. A script does it, so a part that a script of the site makes later is met as well. */
function lossEdits(defect: Defect, kind: "hide" | "aria" | "remove", urls: string[]): Edit[] | string {
  if (/^(?:html|head|body|title|meta)\b/.test(defect.selector)) return "het gebrek zit op de pagina zelf, niet op een element dat weg kan";
  const act = { hide: 'e.style.setProperty("display","none","important")', aria: 'e.setAttribute("aria-hidden","true")', remove: "e.remove()" }[kind];
  const script = `<script>{const go=()=>document.querySelectorAll(${JSON.stringify(defect.selector)}).forEach((e)=>{if(${kind === "remove" ? "true" : "!e.dataset.weg"}){e.dataset.weg="1";${act}}});go();new MutationObserver(go).observe(document,{subtree:true,childList:true})}</script></body>`;
  return urls.map((url) => ({ url, find: "</body>", replace: script }));
}

/** The steps that write the evidence of a defect: `collect` always, the other two only when it stands in what they write. */
const stepsFor = (entry: ScriptEvidence): TrialStep[] => ["collect", ...(/contrast\.json/.test(entry.whereNl) ? (["contrast"] as const) : []), ...(/(?:^|[ ,;])states\.json/.test(entry.whereNl) ? (["states"] as const) : [])];

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { base: { type: "string", multiple: true }, out: { type: "string" }, kind: { type: "string" }, only: { type: "string", multiple: true }, change: { type: "string" }, "at-once": { type: "string", default: "3" }, again: { type: "boolean", default: false } } });
  if (!values.base?.length || !values.out) throw new Error("geef --base <run van Lindewaard> en --out <map>");
  const [base, out] = [values.base[0]!, values.out];
  const kinds = [...(values.kind?.split(",") ?? (values.change ? [] : KINDS)), ...(values.change ? ["file"] : [])] as Kind[];
  const fileOf = (defect: string): string => join(values.change!, `${defect}.json`);
  mkdirSync(out, { recursive: true });
  const inventory = JSON.parse(readFileSync(join(base, "inventory.json"), "utf8")) as { baseUrl: string };
  const site = new URL(inventory.baseUrl).origin;
  const thirdParty = /http:\/\/localhost:\d+/.exec(readFileSync(join(base, "inventory.json"), "utf8"))![0];
  // On the ports of the base run, so its addresses are the ones that are measured again.
  const fixture = await startFixture({ ports: { defect: Number(new URL(site).port), clean: 0, thirdParty: Number(new URL(thirdParty).port) }, logFile: join(out, "fixture-server.log"), sessionSeconds: { defect: CHECK_SESSION_SECONDS } });
  try {
    await logInOn(site, { run: base }, typeAccountKeepNotice);
    const scripted = DEFECTS.flatMap((defect) => {
      const entry = EVIDENCE.find((candidate) => candidate.defect === defect.id)!;
      return isAgentOnly(entry) || defect.document || (values.only && !values.only.includes(defect.id)) ? [] : [{ defect, entry }];
    });
    const jobs = kinds.flatMap((kind) => scripted.filter(({ defect }) => kind !== "file" || existsSync(fileOf(defect.id))).map((entry) => ({ ...entry, kind })));
    const results: Result[] = [];
    const lane = async (): Promise<void> => {
      for (let job = jobs.shift(); job; job = jobs.shift()) {
        const { defect, entry, kind } = job;
        const started = Date.now();
        const paths = (entry.pages ?? (defect.pages[0] === "*" ? ["/"] : defect.pages)).filter((path) => SWEEP_PAGES.includes(path));
        const urls = paths.map((path) => `${site}${path}`);
        const result: Result = { defect: defect.id, criterion: defect.criterion, kind, gone: null, comparison: null, seconds: 0 };
        const change: Change | string = kind === "none"
          ? { schema: CHANGE_SCHEMA, titleNl: "geen wijziging", edits: [] }
          : kind === "file"
          ? parseChange(onOrigins(readFileSync(fileOf(defect.id), "utf8"), { site, thirdParty }), fileOf(defect.id))
          : ((edits) => (typeof edits === "string" ? edits : { schema: CHANGE_SCHEMA, titleNl: `${defect.id}, ${kind}`, edits }))(kind === "good" ? goodEdits(defect, { site, thirdParty }) : lossEdits(defect, kind as "hide", urls));
        if (typeof change === "string") result.noteNl = change;
        else {
          const run = join(out, `${defect.id}-${kind}`);
          if (!values.again) rmSync(run, { recursive: true, force: true });
          try {
            // A page the change is not asked for on these pages (the style of another page) has no edit here.
            const own = kind === "file" ? change : { ...change, edits: change.edits.filter((edit) => urls.includes(edit.url) || !/\/$|\.html$|onderzoek$/.test(edit.url)) };
            if (!values.again) {
              await trialRun(base, run, urls, kind === "none" ? null : own);
              await measureTrial(run, { steps: stepsFor(entry) });
            }
            result.comparison = compareTrial(values.base!, run, own);
            const foundIn = async (measured: string): Promise<boolean> => (await evaluate({ defect: measured }, paths)).find((candidate) => candidate.defect === defect.id)?.found === true;
            if (!(await foundIn(base))) result.noteNl = "de basismeting vond dit gebrek ook niet, zoals zonder tekstherkenning";
            else if (!["niet toegepast", "niet gemeten"].includes(result.comparison.outcome)) result.gone = !(await foundIn(run));
          } catch (error) {
            result.noteNl = (error as Error).message;
          }
        }
        result.seconds = Math.round((Date.now() - started) / 1000);
        results.push(result);
        process.stdout.write(`${result.kind.padEnd(6)} ${result.defect.padEnd(34)} ${result.gone === null ? "?" : result.gone ? "weg" : "nog aanwezig"}  ${result.comparison?.outcome ?? ""} ${result.noteNl ?? ""} ${result.seconds}s\n`);
        writeFileSync(join(out, "repair-trial.json"), `${JSON.stringify(results, null, 2)}\n`);
      }
    };
    await Promise.all(Array.from({ length: Number(values["at-once"]) }, lane));
  } finally {
    await fixture.close();
  }
}

if (process.argv[1] === import.meta.filename) await main();
