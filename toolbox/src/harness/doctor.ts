import { execFileSync } from "node:child_process";
import { existsSync, statfsSync } from "node:fs";
import { homedir } from "node:os";
import { chooseBackend } from "./backend.ts";
import { backlogPath, homeDir, pluginFile, statePath, toolboxCli, workflowFile } from "./paths.ts";
import { readBacklog } from "./backlog.ts";
import { isGone, readStateStrict, regieRuns, standNl, type SiteState } from "./state.ts";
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
  /** Also ask the VLAM routes, which costs one request and no model call. */
  routes?: boolean | undefined;
}

/**
 * Whether VLAM answers, asked with `vlam-routes`: one request and no model call. A tunnel that was
 * logged out 24 hours ago stops every agent, and finding that out before a run of hours is cheaper.
 */
export function routesCheck(): Check {
  const routes = which("vlam-routes");
  if (routes === null) return { labelNl: "VLAM", ok: true, detailNl: "vlam-routes niet gevonden; de routes worden niet vooraf geproefd" };
  try {
    execFileSync(routes, [], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 120_000 });
    return { labelNl: "VLAM", ok: true, detailNl: "de routes antwoorden" };
  } catch (error) {
    const stderr = (error as { stderr?: unknown }).stderr;
    const last = typeof stderr === "string" ? stderr.trim().split("\n").at(-1) : undefined;
    return { labelNl: "VLAM", ok: false, detailNl: `vlam-routes faalt${last ? `: ${last}` : ""}; meld je zo nodig opnieuw aan bij de tunnel` };
  }
}

export function doctor(options: DoctorOptions = {}): Check[] {
  const checks: Check[] = [];
  const node = process.versions.node;
  const [major = 0, minor = 0] = node.split(".").map(Number);
  checks.push({ labelNl: "node", ok: major > 22 || (major === 22 && minor >= 18), detailNl: `${node} (nodig: 22.18 of nieuwer)` });
  checks.push({ labelNl: "toolbox", ok: existsSync(toolboxCli), detailNl: toolboxCli });
  checks.push({ labelNl: "werkstroom", ok: existsSync(workflowFile), detailNl: workflowFile });
  checks.push({ labelNl: "plugin", ok: existsSync(pluginFile), detailNl: `versie ${versionNl(checkoutVersion())}` });

  // Which agent runs the regie: LOEP_REGIE, or the first that is installed. loep ships none of them.
  let chosen: ReturnType<typeof chooseBackend> | null = null;
  let noAgentNl: string = "geen agent gevonden; installeer Claude Code of opencode, of zet LOEP_REGIE";
  try {
    chosen = chooseBackend();
  } catch (error) {
    // LOEP_REGIE with a typo or an agent that is not on the path says exactly that, and not "install one".
    chosen = null;
    noAgentNl = error instanceof Error ? error.message : String(error);
  }
  checks.push({
    labelNl: "regie",
    ok: chosen !== null,
    detailNl: chosen === null ? noAgentNl : `${chosen.backend} (${chosen.whyNl})`,
  });
  // The wrapper starts claude itself, so a vlam-claude without claude beside it starts nothing.
  if (chosen?.backend === "vlam-claude") {
    checks.push({ labelNl: "claude", ok: which("claude") !== null, detailNl: which("claude") ?? "niet gevonden; vlam-claude heeft het nodig" });
  }
  checks.push({ labelNl: "just", ok: which("just") !== null, detailNl: which("just") ?? "niet gevonden; loep dev meting start de testsites en de taken van de justfile" });
  const routes = which("vlam-routes");
  checks.push(options.routes === true ? routesCheck() : { labelNl: "VLAM", ok: routes !== null, detailNl: routes ?? "vlam-routes niet gevonden; de routes worden dan niet vooraf geproefd (loep run proeft ze)" });

  const free = freeGb(homeDir());
  const floor = freeFloorGb();
  checks.push({ labelNl: "schijf", ok: free === null ? false : free >= floor, detailNl: free === null ? `onbekend onder ${homeDir()}` : `${free} GB vrij (onder ${floor} GB begint loep niets nieuws)` });

  let backlogDetail: string;
  let backlogOk = true;
  try {
    const backlog = readBacklog(backlogPath());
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
    detailNl: state === null ? `${statePath()} is niet te lezen; herstel of verwijder het bestand` : `${siteCount} ${siteCount === 1 ? "site" : "sites"} in ${statePath()}`,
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
