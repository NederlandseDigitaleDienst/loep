import { execFileSync } from "node:child_process";
import { existsSync, statfsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { sizeNl } from "../lib/pack.ts";
import { bytesUnder, dataRoot } from "./opencode-data.ts";
import { choiceNl, choiceProblemNl, notReadyNl, sameChoice, type Choice } from "./backend.ts";
import { backlogPath, homeDir, pluginFile, statePath, toolboxCli, workflowFile } from "./paths.ts";
import { readBacklog, siteChoice, type Site } from "./backlog.ts";
import { probeProblemNl } from "./probe.ts";
import { FENCE_ENV, fenceIsOff } from "./fence/fence.ts";
import { fenceLeaksNl } from "./fence/trial.ts";
import { repositoryAbove } from "./own-project.ts";
import { readSettings, settingsPath } from "./settings.ts";
import { brokenStateNl, isGone, readStateStrict, regieRuns, standNl, type SiteState } from "./state.ts";
import { momentNl } from "./time.ts";
import { checkoutVersion, sameVersion, versionNl } from "./version.ts";

/*
 * Everything a run needs, checked before it starts: a run that dies after two hours in a tunnel that
 * was logged out costs more than this list. The disk is on it because a sweep with screenshots filled
 * this machine once; below 15 GB nothing new starts.
 */

export interface Check {
  labelNl: string;
  ok: boolean;
  detailNl: string;
}

export const MIN_FREE_GB = 15;

/**
 * The floor under which loep begins no new site: 15 GB, or what LOEP_MIN_FREE_GB says for a machine
 * whose owner watches it. A floor that is no number would make every comparison false, so it is no
 * floor; `run` refuses under the same number, and the doctor of a run reports it.
 */
export function freeFloorGb(): number {
  const given = Number(process.env["LOEP_MIN_FREE_GB"] ?? MIN_FREE_GB);
  return Number.isFinite(given) ? given : MIN_FREE_GB;
}

/**
 * The floor under which loep does not go on with a run that already began. Such a run wrote most of what it
 * writes, and standing still for hours costs more than the room it still takes: twice the largest run seen
 * (2.5 GB, #541). A machine that lowered the first floor keeps the lower one here too.
 */
export const CONTINUE_FREE_GB = 5;
export const continueFloorGb = (): number => Math.min(CONTINUE_FREE_GB, freeFloorGb());

const which = (name: string): string | null => {
  try {
    return execFileSync("which", [name], { encoding: "utf8" }).trim() || null;
  } catch {
    return null;
  }
};

/** The free space of the disk under the home of loep, in whole GB, or null when it cannot be read. */
export function freeGb(path: string): number | null {
  try {
    const stats = statfsSync(existsSync(path) ? path : homedir());
    return Math.floor((stats.bsize * stats.bavail) / 1024 ** 3);
  } catch {
    return null;
  }
}

export interface DoctorOptions {
  /** Also ask every model a short question, which is a real call. */
  probe?: boolean | undefined;
}

/** Whether what a choice starts is there, and with `probe` whether its model answers and sees images. */
async function choiceAnswers(choice: Choice, probe: boolean): Promise<Check> {
  const problem = probe ? await probeProblemNl(choice) : notReadyNl(choice);
  return { labelNl: "agent", ok: problem === null, detailNl: `${choiceNl(choice)}${problem !== null ? `: ${problem}` : probe ? ": antwoordt en ziet afbeeldingen" : ""}` };
}

/**
 * The settings for new sites, and every choice of the settings and the backlog, each once. A site whose
 * choice is wrong is on the list of the backlog itself. Without settings loep still works for the sites
 * that are there, so that only counts as a problem for somebody who has none yet.
 */
async function choiceChecks(sites: Site[], probe: boolean): Promise<Check[]> {
  const checks: Check[] = [];
  const choices = sites.filter((site) => choiceProblemNl(site.choice) === null).map(siteChoice);
  try {
    const settings = readSettings();
    if (settings !== null) choices.unshift(settings);
    checks.push({ labelNl: "standaard", ok: settings !== null || sites.length > 0, detailNl: settings === null ? "nog niets ingesteld voor nieuwe sites; draai loep setup" : `${choiceNl(settings)} (${settingsPath()})` });
  } catch (error) {
    checks.push({ labelNl: "standaard", ok: false, detailNl: error instanceof Error ? error.message : String(error) });
  }
  // With another list of variables the same model can answer for one site and not for the other.
  const each = [...new Map(choices.map((choice) => [JSON.stringify(choice), choice])).values()];
  return [...checks, ...(await Promise.all(each.map((choice) => choiceAnswers(choice, probe))))];
}

/** Whether a resume would go on with the agent and the model of the run: the comparison `resume` makes. */
export async function choiceCheck(site: Site, known: SiteState, probe = false): Promise<Check> {
  const labelNl = "agent";
  const problem = choiceProblemNl(site.choice);
  if (problem !== null) return { labelNl, ok: false, detailNl: `${problem} in de backlog` };
  const choice = siteChoice(site);
  const begun = known.run !== null && existsSync(known.run) ? (known.choice ?? null) : null;
  if (begun !== null && !sameChoice(begun, choice)) {
    return { labelNl, ok: false, detailNl: `de run begon op ${choiceNl(begun)} en de backlog zegt ${choiceNl(choice)}; loep resume weigert` };
  }
  return choiceAnswers(choice, probe);
}

/** Whether the fence around the agents holds on this machine: a program of loep tries to get out of it. */
export async function fenceCheck(): Promise<Check> {
  const labelNl = "grens";
  if (fenceIsOff()) return { labelNl, ok: false, detailNl: `staat uit met ${FENCE_ENV}=off: een agent kan dan overal bij waar jij bij kunt, en ook rechtstreeks naar het netwerk` };
  try {
    const leaks = await fenceLeaksNl();
    return { labelNl, ok: leaks.length === 0, detailNl: leaks.length === 0 ? "houdt: een proefagent kwam niet bij het netwerk en schreef alleen in zijn eigen mappen" : leaks.join("; ") };
  } catch (error) {
    return { labelNl, ok: false, detailNl: `de proef ging mis: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/** Says it when the home of loep is in a repository of something else. No agent sees that one, so it is not a failure. */
export function repositoryCheck(home: string = homeDir()): Check[] {
  const above = repositoryAbove(home);
  if (above === null) return [];
  return [{ labelNl: "git", ok: true, detailNl: `let op: ${home} valt onder de git-repository ${above}. De agents van loep merken daar niets van, want hun werkmap is een eigen project. Andere programma's nemen wel heel ${above} als project. Is dat niet de bedoeling, kijk dan of ${join(above, ".git")} weg kan` }];
}

export async function doctor(options: DoctorOptions = {}): Promise<Check[]> {
  const checks: Check[] = [];
  const node = process.versions.node;
  const [major = 0, minor = 0] = node.split(".").map(Number);
  checks.push({ labelNl: "node", ok: major > 22 || (major === 22 && minor >= 18), detailNl: `${node} (nodig: 22.18 of nieuwer)` });
  checks.push({ labelNl: "toolbox", ok: existsSync(toolboxCli), detailNl: toolboxCli });
  checks.push({ labelNl: "werkstroom", ok: existsSync(workflowFile), detailNl: workflowFile });
  checks.push({ labelNl: "plugin", ok: existsSync(pluginFile), detailNl: `versie ${versionNl(checkoutVersion())}` });

  checks.push({ labelNl: "just", ok: which("just") !== null, detailNl: which("just") ?? "niet gevonden; loep dev meting start de testsites en de taken van de justfile" });

  checks.push(await fenceCheck());
  checks.push(...repositoryCheck());

  const free = freeGb(homeDir());
  const floor = freeFloorGb();
  checks.push({ labelNl: "schijf", ok: free === null ? false : free >= floor, detailNl: free === null ? `onbekend onder ${homeDir()}` : `${free} GB vrij (onder ${floor} GB begint loep niets nieuws)` });
  // The sessions of opencode in runs: removed when an agent stops, so what is here belongs to agents that run or were killed.
  const opencodeBytes = bytesUnder(dataRoot());
  if (opencodeBytes > 0) checks.push({ labelNl: "opencode", ok: true, detailNl: `${sizeNl(opencodeBytes)} aan sessies in ${dataRoot()}. Wat van gestopte agents is, ruimt loep op bij de volgende start van hun site` });

  let backlogDetail: string;
  let backlogOk = true;
  try {
    const backlog = readBacklog(backlogPath());
    checks.push(...(await choiceChecks(backlog.sites, options.probe === true)));
    backlogDetail = backlog.sites.length === 0 ? `${backlogPath()} is leeg` : `${backlog.sites.length} ${backlog.sites.length === 1 ? "site" : "sites"} in ${backlogPath()}`;
    if (backlog.problems.length > 0) {
      backlogOk = false;
      backlogDetail += `; ${backlog.problems.length} ${backlog.problems.length === 1 ? "punt" : "punten"} om na te lopen: ${backlog.problems.map((problem) => `${problem.where}: ${problem.textNl}`).join("; ")}`;
    }
  } catch (error) {
    backlogOk = false;
    backlogDetail = error instanceof Error ? error.message : String(error);
  }
  checks.push({ labelNl: "backlog", ok: backlogOk, detailNl: backlogDetail });

  // `watch` and `doctor --run` point here when the state does not parse, so this check has to look at it.
  const state = readStateStrict(statePath());
  const siteCount = state === null ? 0 : Object.keys(state.sites).length;
  checks.push({
    labelNl: "stand",
    ok: state !== null,
    detailNl: state === null ? brokenStateNl(statePath()) : `${siteCount} ${siteCount === 1 ? "site" : "sites"} in ${statePath()}`,
  });
  return checks;
}

/**
 * The checks of one run (#768). A run of hours changes two things the machine doctor cannot see: the
 * disk can fill up under it, so the next site refuses, and the checkout can change while it runs, so a
 * resume refuses with "begonnen in ... en deze checkout is ...". The third is the regie: after a kill
 * it can outlive loep and hold the run, and then a person has to stop it first. The checkout check is
 * the comparison of `resume`, made before a person tries it; a run folder that is gone is no
 * comparison, since `resume` then begins a new run in this checkout.
 */
export function runChecks(site: SiteState): Check[] {
  const checks: Check[] = [];
  const free = freeGb(homeDir());
  const floor = freeFloorGb();
  checks.push({
    labelNl: "schijf",
    ok: free === null ? false : free >= floor,
    detailNl: free === null ? `onbekend onder ${homeDir()}` : `${free} GB vrij; onder ${floor} GB begint loep geen nieuwe site`,
  });

  // `resume` starts a fresh run when the run folder is gone, and then compares no version at all (#768).
  const checkout = checkoutVersion();
  const runThere = site.run !== null && existsSync(site.run);
  if (site.run === null) {
    checks.push({
      labelNl: "checkout",
      ok: site.version !== null,
      detailNl:
        site.version === null
          ? `${site.slug} is nog niet begonnen; er is geen run om mee te vergelijken. Start hem met: loep run --only ${site.slug}`
          : `de stand kent geen run; loep resume weigert en loep run --only ${site.slug} begint er een`,
    });
  } else if (!runThere) {
    checks.push({ labelNl: "checkout", ok: true, detailNl: `de run-map ${site.run} bestaat niet meer; loep resume begint een nieuwe run in deze checkout` });
  } else if (site.version === null) {
    checks.push({ labelNl: "checkout", ok: true, detailNl: "de stand kent de checkout van deze run niet; loep resume gaat er wel mee door" });
  } else if (sameVersion(site.version, checkout)) {
    checks.push({ labelNl: "checkout", ok: true, detailNl: `deze checkout is dezelfde als waarin de run begon: ${versionNl(site.version)}` });
  } else {
    checks.push({
      labelNl: "checkout",
      ok: false,
      detailNl: `de run begon in ${versionNl(site.version)} en deze checkout is ${versionNl(checkout)}; loep resume weigert. Maak de run af in de versie waarin hij begon, of begin een nieuwe run: loep run --only ${site.slug} --new`,
    });
  }

  if (regieRuns(site)) {
    const since = site.regieSince === null ? "" : `, sinds ${momentNl(site.regieSince)}`;
    const pid = String(site.regiePid);
    checks.push(
      isGone(site)
        ? { labelNl: "regie", ok: false, detailNl: `de regie loopt in proces ${pid}${since}, maar het loep-proces is weg; stop hem met: loep stop ${site.slug}` }
        : { labelNl: "regie", ok: true, detailNl: `de regie loopt in proces ${pid}${since}` },
    );
  } else if (site.phase === "loopt" && isGone(site)) {
    checks.push({ labelNl: "regie", ok: false, detailNl: `de stand zegt loopt, maar het loep-proces en de regie zijn weg; ga verder met: loep run --only ${site.slug}` });
  } else if (site.phase === "loopt") {
    checks.push({
      labelNl: "regie",
      ok: true,
      detailNl:
        site.regiePid === null
          ? `loep houdt de run vast in proces ${String(site.pid)}`
          : `de regie in proces ${String(site.regiePid)} is weg; loep in proces ${String(site.pid)} bepaalt de volgende beurt`,
    });
  } else {
    checks.push({ labelNl: "regie", ok: true, detailNl: `geen regie; de site staat ${standNl(site)}` });
  }
  return checks;
}

export function doctorTextNl(checks: Check[]): string {
  const width = Math.max(...checks.map((check) => check.labelNl.length));
  const lines = checks.map((check) => `${check.ok ? "ok " : "LET OP"} ${check.labelNl.padEnd(width)}  ${check.detailNl}`);
  const bad = checks.filter((check) => !check.ok).length;
  lines.push("", bad === 0 ? "Alles wat een run nodig heeft is er." : `${bad} van ${checks.length} niet in orde.`);
  return `${lines.join("\n")}\n`;
}
