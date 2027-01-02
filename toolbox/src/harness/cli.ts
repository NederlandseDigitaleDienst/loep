#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { HANDED_OVER_COMMANDS } from "../lib/commands.ts";
import type { Evaluation } from "../lib/evaluation.ts";
import { notWeighedNl } from "../lib/weighing.ts";
import { packedBytes, readPackRecord, sizeNl } from "../lib/pack.ts";
import { bytesUnder, runDataDir } from "./opencode-data.ts";
import { BACKENDS, choiceNl, choiceProblemNl, DEFAULT_AGENT, notReadyNl, sameChoice, toChoice, unusableNl, type Backend, type Choice, type RawChoice } from "./backend.ts";
import { addSite, NO_LOGIN, readBacklog, siteChoice, type LoginChoice, type Site } from "./backlog.ts";
import { choiceCheck, doctor, doctorTextNl, freeFloorGb, freeGb, runChecks } from "./doctor.ts";
import { submitSheets, submittedNl } from "./submit-sheets.ts";
import { keyVerdictNl, metingCollection, metingHome, metingSet, prepareBacklog, silent } from "./meting.ts";
import { backlogPath, cliArgs, homeDir, reportsDir, siteDir, stateDir, statePath, toolboxCli } from "./paths.ts";
import { commandNl, commandStatusNl, quotedNl, vetCommand } from "./question.ts";
import { lastWords, readTranscript } from "./run.ts";
import { readSchedule, windowAt } from "./breedte.ts";
import { handOutMissing, lockPath, lockPaths, NotStartedError, pauseSite, runSite, spaceForRunNl, spaceProblemNl, StoppedError, transcriptPath } from "./runner.ts";
import { acquireLock, brokenStateNl, changeSite, isGone, PHASES_NL, readLock, readState, readStateOrThrow, readStateStrict, regieRuns, releaseLock, siteState, standNl, stillRuns, updateSite, type RunnerLock, type SiteState } from "./state.ts";
import { momentNl } from "./time.ts";
import { takeoverNl } from "./opencode-config.ts";
import { askModel, probeProblemNl } from "./probe.ts";
import { letSignalsIn, signalGroup } from "./process.ts";
import { runsOfSite, stopRunOfSite } from "./left-behind.ts";
import { startedNl, startedRuns, type Started } from "./started.ts";
import { readSettings, settingsPath, writeSettings } from "./settings.ts";
import { versionNl } from "./version.ts";
import { watch } from "./watch.ts";

const USAGE = `loep setup|add|run|status|pause|resume|stop|log|watch|doctor: het harnas, loep over een backlog van sites, met een mens erbij waar dat nodig is

  setup [--agent ${BACKENDS.join("|")}] [--model <model>] [--command <programma>] [--pass-env <naam>]... [--images]
        [--requests-at-once <n> [--requests-proxy <url>]]
                                         Stel in waarop nieuwe sites draaien. Zonder opties vraagt loep het.
                                         loep bewaart het pas als het model een getal in een afbeelding
                                         leest, en zet op OpenCode images: true aan als dat nodig is.
                                         Met --requests-at-once gaan de vragen van OpenCode aan het model
                                         door de verzoekpoort van loep, hooguit n tegelijk op deze machine.
                                         Zonder terminal en zonder opties toont het wat er is ingesteld
  add <url> [--slug <naam>] [--name <naam>] [--organisation <naam>] [--purpose verbeteren|verantwoorden]
            [--agent <agent>] [--model <model>] [--command <programma>] [--pass-env <naam>]... [--images]
            [--requests-at-once <n> [--requests-proxy <url>]]
            [--allow-sending] [--max-sends <n>] [--sending-to <origin>]...
            [--also-origin <url>]... [--outside-origin <url>]... [--exclude-path <pad>]... [--max-pages <n>] [--urls <bestand>]
            [--chosen <bestand>] [--previous <run|evaluation.json>] [--never-open <host>]...
            [--login-page <url> --login-role <rol> | --no-login] [--at-once <n>] [--navigation-delay <s>] [--mailbox <url>]
            [--vendor-tag <prefix>]... [--note <tekst>]
                                         Zet een site in de backlog. Wat je weglaat vraagt loep als er een
                                         terminal is, en anders vult het de standaard in.
                                         Agent en model komen uit loep setup. Met --agent en --model
                                         samen geldt voor deze site alleen wat je hier opgeeft.
                                         --urls is een lijst waaruit de steekproef komt, --chosen een lijst
                                         pagina's die er zeker in moeten, elk met één adres per regel.
                                         --previous is een eerder onderzoek van deze site: een bevinding op
                                         dezelfde plek houdt haar nummer. --sending-to noemt de adressen
                                         waar berichten heen mogen, als dat niet alleen de site is
  run [--sites <n>] [--only <site>] [--new]
                                         De backlog afwerken: een regie per site, in de orde van het
                                         bestand. Met --sites <n> lopen er tot n tegelijk, en is er
                                         een klaar, dan begint de volgende tot de rij op is. Zonder
                                         --sites loopt er één site, en daarna stopt loep.
                                         Een site die op een mens wacht slaat loep over.
                                         --new begint naast de run die er al staat, met een nieuwe map,
                                         ook voor een site die klaar is of wacht
  resume <site> [--what <tekst>]         Ga verder met een site die stopte, met wat de mens deed
  log <site> [--follow]                  Wat de regie deed, regel voor regel
  status [<site>] [--json]               De backlog met de stand van elke site, of wat er met één site
                                         gebeurde en wat er nu moet
  pause <site>                           Zet een site stil; de run blijft staan
  stop <site>                            Stop de regie van een site die nog loopt, zoals Ctrl-C dat doet;
                                         de run blijft staan en loep resume gaat verder
  watch [<site>]                         Eén regel per gebeurtenis van een run die uren duurt: een vraag,
                                         een stap, een site die klaar is. Stopt als geen site meer bezig
                                         is, met 0 als dan niets op een mens wacht en 1 als dat wel zo is
  doctor [--probe] [<site> | --run <site>]
                                         Controleer wat een run nodig heeft, en met een site de
                                         schijfruimte, de checkout, de agent en de regie van die run.
                                         --probe laat elk model een getal in een afbeelding lezen

De menselijke stappen van een run staan onder \`audit\`: \`loep audit login <site>\` opent het venster
waarin je zelf met het testaccount inlogt, en \`loep audit answer|adjust|sign|decide <site>\` geven de terminal aan
loep zelf. \`loep audit recheck <site> --finding <id>\` meet een bevinding opnieuw op de site van nu,
met de agent en het model van die run. De verklaring is \`loep statement <site>\`, want die staat op zichzelf. Waar een stap een
run vraagt, mag ook de site staan.

De backlog staat in ${backlogPath()} en de stand van de backlog in ${stateDir()}.
`;

/** The help of `loep dev meting`: the one verb of the harness that lives under `dev`. */
const METING_USAGE = `loep dev meting [--set gebreken|lastig] [--sites <n>] [--only <site>] [--new]
                [--agent <agent>] [--model <model>] [--command <programma>] [--pass-env <naam>]... [--images]

Meet loep op zijn eigen testwebsites, met de regie, in een backlog apart van die van echte
eigenaren. Vereist een draaiende testsite: just testsite, of voor --set lastig: just testsite-lastig.

  --set <set>   gebreken (standaard): de testsite met ingebouwde gebreken en de schone tweeling. lastig:
                pagina's die fout lijken en goed zijn, en dezelfde pagina's echt fout; de uitslag
                zegt welk deel van de bevindingen onterecht is
  --sites <n>   Hoeveel testwebsites, één voor één
  --only <site> Alleen deze site
  --new         Begin naast de run die er al staat
  --agent, --model, --command, --pass-env, --images
                Waarop testwebsites draaien die nog niet in de backlog van de meting staan. Zonder deze
                opties is dat wat loep setup bewaarde. Wat al in die backlog staat, verandert niet

Staat in de map van de meting een kloon van de verzameling van meetbladen (meting/meetbladen), dan
stuurt loep het meetblad van elke afgeronde meting daar vanzelf in. Zonder die kloon gaat er niets weg.
`;

const OPTIONS = {
  set: { type: "string" },
  slug: { type: "string" },
  name: { type: "string" },
  organisation: { type: "string" },
  purpose: { type: "string" },
  agent: { type: "string" },
  model: { type: "string" },
  command: { type: "string" },
  "pass-env": { type: "string", multiple: true },
  images: { type: "boolean" },
  "requests-at-once": { type: "string" },
  "requests-proxy": { type: "string" },
  "allow-sending": { type: "boolean" },
  "max-sends": { type: "string" },
  "sending-to": { type: "string", multiple: true },
  "exclude-path": { type: "string", multiple: true },
  "max-pages": { type: "string" },
  urls: { type: "string" },
  chosen: { type: "string" },
  previous: { type: "string" },
  "also-origin": { type: "string", multiple: true },
  "outside-origin": { type: "string", multiple: true },
  "never-open": { type: "string", multiple: true },
  "login-page": { type: "string" },
  "login-role": { type: "string" },
  "no-login": { type: "boolean" },
  "at-once": { type: "string" },
  "navigation-delay": { type: "string" },
  mailbox: { type: "string" },
  "vendor-tag": { type: "string", multiple: true },
  note: { type: "string" },
  json: { type: "boolean" },
  run: { type: "string" },
  probe: { type: "boolean" },
  sites: { type: "string" },
  only: { type: "string" },
  what: { type: "string" },
  new: { type: "boolean" },
  follow: { type: "boolean", short: "f" },
  help: { type: "boolean", short: "h" },
} as const;

/** "1 site" or "3 sites", for a line a person reads. */
const sitesNl = (count: number): string => `${count} ${count === 1 ? "site" : "sites"}`;

/** "3 uur geleden", for a moment in the past; the state and the log are read by a person. */
function agoNl(iso: string | null): string {
  if (iso === null) return "nooit";
  const seconds = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (!Number.isFinite(seconds)) return "onbekend";
  if (seconds < 60) return "net";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} ${minutes === 1 ? "minuut" : "minuten"} geleden`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} ${hours === 1 ? "uur" : "uur"} geleden`;
  const days = Math.round(hours / 24);
  return `${days} ${days === 1 ? "dag" : "dagen"} geleden`;
}

/** One row per site of the backlog, in the order of the file, with the phase from the state. */
function listTextNl(sites: Site[], state: ReturnType<typeof readState>): string {
  if (sites.length === 0) return `De backlog is leeg. Zet er een site in met: loep add <url>\n`;
  const rows = sites.map((site) => {
    const site_ = siteState(state, site.slug);
    return [site.slug, standNl(site_), site_.step ?? "", agoNl(site_.updatedAt)];
  });
  const header = ["site", "stand", "stap", "bijgewerkt"];
  const widths = header.map((title, column) => Math.max(title.length, ...rows.map((row) => row[column]!.length)));
  const line = (row: string[]): string => row.map((cell, column) => (column === 0 ? cell.padEnd(widths[column]!) : ` ${cell}`)).join("  ").trimEnd();
  // A run of hours that fills the disk is not something to find out later from one status call (#783).
  const low = sites.filter((site) => siteState(state, site.slug).lowSpaceGb !== null);
  const warning = low.length === 0 ? "" : `\nDe schijf kwam onder de vloer bij: ${low.map((site) => site.slug).join(", ")}. loep status <site> zegt hoeveel ruimte er was.\n`;
  return `${[line(header), ...rows.map(line)].join("\n")}\n${warning}`;
}

/**
 * What the run of a site works with. Before the first start that is what the backlog says; after it the
 * run decides, and a backlog that says something else is named, because `resume` refuses on it.
 */
function agentNl(site: Site, site_: SiteState): string {
  const problem = choiceProblemNl(site.choice);
  const backlogNl = problem ?? choiceNl(siteChoice(site));
  const begun = site_.choice ?? null;
  if (begun === null) return backlogNl;
  return problem === null && sameChoice(begun, site.choice) ? backlogNl : `${choiceNl(begun)}; in de backlog: ${backlogNl}`;
}

/** That the findings of a finished run were not weighed, or null. A packed run has no evaluation to read. */
function weighingProblemNl(run: string): string | null {
  try {
    return notWeighedNl(JSON.parse(readFileSync(join(run, "evaluation.json"), "utf8")) as Evaluation);
  } catch {
    return null;
  }
}

/** Everything about one site: the file, the run, the question, and what to do next. */
function statusTextNl(site: Site, site_: SiteState, words: string[] = []): string {
  const lines: string[] = [`${site.slug}  ${standNl(site_)}`];
  const field = (label: string, value: string | null): void => {
    if (value !== null && value !== "") lines.push(`  ${label.padEnd(10)} ${value}`);
  };
  field("url", site.url);
  field("naam", site.name);
  field("eigenaar", site.organisation);
  field("doel", site.purpose === "verantwoorden" ? "verantwoorden hoe de site ervoor staat" : "de site beter maken");
  field("agent", agentNl(site, site_));
  field("run", site_.run);
  // Whether a run is packed is read from the run itself, never from the state: a run that a step
  // unpacked to work on is no longer packed, and the state would still say it is.
  const pack = site_.run === null ? null : readPackRecord(site_.run);
  if (pack !== null) field("ingepakt", `${momentNl(pack.packedAt)}, ${sizeNl(packedBytes(pack))}; uitpakken: loep audit unpack --run ${site_.run}`);
  field("stap", site_.step);
  // The sessions of opencode for this run: loep removes them when the agent stops, so a large number is a regie that runs long.
  const opencodeBytes = site_.run === null ? 0 : bytesUnder(runDataDir(site_.run));
  if (opencodeBytes > 0) field("opencode", `${sizeNl(opencodeBytes)} aan sessies van agents die nu lopen of afgebroken zijn`);
  field("sinds", site_.startedAt === null ? null : `${momentNl(site_.startedAt)} (${agoNl(site_.startedAt)})`);
  field("versie", site_.version === null ? null : versionNl(site_.version));
  // The run goes on under the floor; this is the warning nobody would get from `df` at four in the morning (#783).
  // The floor comes from the state and not from this process: a run can have started under another
  // LOEP_MIN_FREE_GB, and then the number here would be one that run never saw.
  if (site_.lowSpaceGb !== null) {
    const floor = site_.lowSpaceFloorGb === null ? "" : ` (vloer ${site_.lowSpaceFloorGb} GB)`;
    field(
      "schijf",
      site_.phase === "loopt" && !isGone(site_)
        ? `de schijf kwam onder de vloer: ${site_.lowSpaceGb} GB vrij${floor}; de run gaat door, maar maak ruimte`
        : `tijdens de run kwam de schijf onder de vloer: ${site_.lowSpaceGb} GB vrij${floor}`,
    );
  }
  if (site.sending.allow) field("versturen", site.sending.max === null ? "ja, met het budget van loep" : `ja, hooguit ${site.sending.max}`);
  for (const file of site_.handouts) field("rapport", file);
  // Read from the run, as the pack above: a weighing that failed is also in the report, but nobody opens that to see how a run went.
  if (site_.phase === "klaar" && site_.run !== null) field("weging", weighingProblemNl(site_.run));
  if (site_.question) {
    // Every line of the question is marked as the words of the regie, so none of them passes for a line of loep (#913).
    lines.push("", "  Vraag van de regie:", ...quotedNl(site_.question.textNl, "  "));
    if (site_.question.command) lines.push(...commandStatusNl(vetCommand(site_.question.command, site), join(siteDir(site.slug), "vraag.md")));
  }
  if (isGone(site_)) {
    lines.push(
      "",
      regieRuns(site_)
        ? `  Het proces van loep is weg, maar de regie loopt nog in proces ${String(site_.regiePid)}. Stop hem met: loep stop ${site.slug}. Daarna gaat loep run --only ${site.slug} verder in dezelfde run.`
        : `  Het proces van loep is weg terwijl de run nog liep. loep run --only ${site.slug} gaat verder in dezelfde run.`,
    );
  }
  const beside = site_.phase === "loopt" && !isGone(site_) ? [] : startedRuns(site.slug);
  if (beside.length > 0) lines.push("", `  Van de regie loopt nog ${startedNl(beside)}. Hervatten kan pas als dat weg is. Stop het met: loep stop ${site.slug}`);
  if (site_.phase === "fout" && !site_.question) {
    lines.push("", "  De regie stopte zonder vraag en zonder verzegelde run. De laatste regels:");
    for (const word of words) lines.push(`    ${word}`);
    if (words.length === 0) lines.push("    (er staat nog niets in het transcript)");
  }
  return `${lines.join("\n")}\n`;
}

function findSite(sites: Site[], wanted: string): Site {
  const site = sites.find((entry) => entry.slug === wanted);
  if (site) return site;
  const known = sites.map((entry) => entry.slug);
  throw new Error(`geen site "${wanted}" in de backlog${known.length > 0 ? `; ik ken ${known.join(", ")}` : "; de backlog is leeg"}`);
}

/** Ask what the flags left open, but only when a person is at a terminal: a script gets the defaults. */
interface Added {
  name: string | undefined;
  organisation: string | undefined;
  purpose: string | undefined;
  login: LoginChoice;
}

/**
 * Ask what the flags left open, but only when a person is at a terminal: a script gets the defaults.
 * The login is asked here and not thirty minutes into a run, but never the password: loep opens a
 * window for that when the run needs it, so the secret stays out of the backlog and out of loep.
 */
async function completeAdd(given: Added): Promise<Added> {
  if (!process.stdin.isTTY || (given.name !== undefined && given.organisation !== undefined && given.purpose !== undefined && given.login !== null)) return given;
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const name = given.name ?? ((await terminal.question(`Naam van de site (leeg: de host): `)).trim() || undefined);
    const organisation = given.organisation ?? (await terminal.question("Wie is de eigenaar van de site? ")).trim();
    const purpose = given.purpose ?? ((await terminal.question("Waarvoor is het onderzoek: verbeteren of verantwoorden? (leeg: verbeteren) ")).trim() || "verbeteren");
    let login = given.login;
    if (login === null) {
      const page = (await terminal.question("Staat de site achter een inlog? Zo ja, het adres van de inlogpagina (leeg: nee): ")).trim();
      const role = page === "" ? "" : (await terminal.question("In welke rol test je, bijvoorbeeld aanvrager of beheerder? Geen naam van een persoon: ")).trim();
      login = page === "" ? null : { page, role };
      if (page !== "") process.stdout.write("Het wachtwoord vraagt loep nooit: loep opent aan het begin van de run een venster waarin je zelf inlogt, en bewaart alleen de sessie.\n");
    }
    return { name, organisation, purpose, login };
  } finally {
    terminal.close();
  }
}

/** The step as it comes in, on one line, while the regie runs. */
function progress(step: string): void {
  if (process.stdout.isTTY) process.stdout.write(`\r  ${step.padEnd(24)}`);
}

/** What became of a site, in the words of the next action. */
function report(site: Site, state: SiteState): void {
  if (process.stdout.isTTY) process.stdout.write(`\r${" ".repeat(28)}\r`);
  switch (state.phase) {
    case "vraagt":
      process.stdout.write(`${site.slug} stopt en wacht op jou. De regie vraagt:\n\n${quotedNl(state.question?.textNl ?? "").join("\n")}\n`);
      // The regie wrote this command after reading the site, so loep checks it before it shows it as its own (#913).
      if (state.question?.command) process.stdout.write(commandNl(vetCommand(state.question.command, site), join(siteDir(site.slug), "vraag.md")));
      process.stdout.write(`\nDaarna: loep resume ${site.slug}\n`);
      return;
    case "klaar":
      process.stdout.write(`${site.slug} is verzegeld: de run staat in ${state.run}, het rapport komt in ${reportsDir()}.\n`);
      return;
    case "fout":
      process.stdout.write(`${site.slug} stopte zonder vraag en zonder verzegelde run (laatste stap: ${state.step ?? "onbekend"}).\nBekijk: loep log ${site.slug}\n`);
      return;
    default:
      process.stdout.write(`${site.slug}: ${PHASES_NL[state.phase]}\n`);
  }
}

/** Keep what a person did, so the next resume tells the regie what loep needs now. */
function afterPerson(slug: string, command: string): void {
  const said = AFTER_NL[command];
  if (said === undefined) return;
  try {
    // In one step, so a regie that starts at this moment either hears it or leaves it for the next one.
    changeSite(statePath(), slug, ({ humanNl }) => (humanNl?.includes(said) ? {} : { humanNl: humanNl === null ? said : `${humanNl} ${said}` }));
  } catch (error) {
    // The step itself is in the run. Only the note for the regie is missing, and a person can give that one.
    process.stderr.write(`loep: de stap is gelukt, maar loep kon haar niet onthouden: ${(error as Error).message}\nZeg het de regie bij het hervatten: loep resume ${slug} --what "${said}"\n`);
  }
}

/** The sites that run now, from the locks in the state directory: each site has its own lock (#759). */
function runningSites(): { slug: string; lock: RunnerLock }[] {
  const found: { slug: string; lock: RunnerLock }[] = [];
  const seen = new Set<string>();
  for (const path of lockPaths()) {
    const lock = readLock(path);
    // The file name carries the slug, and the name of a folder in the path must not decide it.
    const slug = lock?.slug ?? basename(path).slice("run-".length, -".lock".length);
    // A site has one slot, also when a lock of the previous version and one of this version both name it.
    if (lock && !seen.has(slug) && stillRuns(lock.pid, lock.since)) {
      seen.add(slug);
      found.push({ slug, lock });
    }
  }
  return found;
}

/**
 * How wide the machine allows loep to work now: the window the schedule gives, never above the machine
 * ceiling. Three browsers at once was what the machine held in practice (#759); a schedule may ask for
 * more at night and less during the day (#757). Read once, when a run starts, so a run does not grow when
 * a wider window begins.
 */
function machineWidth(): { width: number; reasonNl: string; problemNl: string | null } {
  const raw = process.env["LOEP_MAX_SITES"];
  const given = raw === undefined ? 3 : Number(raw);
  const valid = Number.isInteger(given) && given >= 1;
  // A typo or a zero must not loosen the limit: without a usable number the machine holds one site.
  const ceiling = valid ? given : 1;
  const ceilingNl = valid ? null : `LOEP_MAX_SITES is "${String(raw)}", dat is geen heel getal van 1 of meer; de machine staat er 1 toe`;
  const { schedule, problemNl } = readSchedule();
  if (schedule === null) {
    return { width: ceiling, reasonNl: ceilingNl ?? "de standaard; LOEP_MAX_SITES of het breedteschema zet het anders", problemNl };
  }
  const window = windowAt(schedule, new Date());
  const asked = window?.sites ?? schedule.standaard ?? ceiling;
  const from = window ? `het breedteschema, van ${window.van} tot ${window.tot}` : "het breedteschema, buiten de vensters";
  const cap = asked > ceiling ? `: dat vraagt ${asked}, de machine staat er ${ceiling} toe` : "";
  return {
    width: Math.min(asked, ceiling),
    reasonNl: `${from}${cap}${ceilingNl === null ? "" : `; ${ceilingNl}`}`,
    problemNl,
  };
}

/** The site is held by another loep: this is no failure of the site, and the pool may take the next one. */
class SiteBusyError extends Error {}

/** One regie per site: a second loep on another site may run beside this one, within what the machine holds. */
async function withSiteLock<T>(slug: string, body: () => Promise<T>): Promise<T> {
  // A loep of the previous version kept its lock in the state directory itself, and that run still holds the site.
  const legacy = readLock(join(stateDir(), `run-${slug}.lock`));
  if (legacy && stillRuns(legacy.pid, legacy.since)) throw new SiteBusyError(`${slug} loopt al: proces ${legacy.pid} op ${legacy.host}, sinds ${momentNl(legacy.since)}`);
  const taken = acquireLock(lockPath(slug), slug);
  if (!taken.ok) throw new SiteBusyError(`${slug} loopt al: proces ${taken.lock.pid} op ${taken.lock.host}, sinds ${momentNl(taken.lock.since)}`);
  try {
    return await body();
  } finally {
    releaseLock(lockPath(slug));
  }
}

/** What a person has to know when the outcome is on the screen and not in the state. */
function onUnsaved(problem: string): void {
  process.stderr.write(`loep: ${problem}\n`);
  process.exitCode = 1;
}

/**
 * One stop for everything the body starts. Without it every part only knows its own signals, and a site
 * could still start after loep was told to stop (#787, review). A run that was stopped ends with 130,
 * whatever else went wrong.
 */
async function untilStopped(body: (signal: AbortSignal) => Promise<void>): Promise<void> {
  const stop = new AbortController();
  const signals: NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];
  const onSignal = (): void => stop.abort();
  for (const name of signals) process.on(name, onSignal);
  try {
    await body(stop.signal);
  } catch (error) {
    if (!(error instanceof StoppedError)) throw error;
    process.stderr.write(`loep: ${error.message}\n`);
  } finally {
    // A signal that came while loep was busy is not here yet, and is lost once the listeners are gone.
    await letSignalsIn();
    for (const name of signals) process.off(name, onSignal);
    if (stop.signal.aborted) process.exitCode = 130;
  }
}

interface ChoiceFlags {
  agent?: string | undefined;
  model?: string | undefined;
  command?: string | undefined;
  "pass-env"?: string[] | undefined;
  images?: boolean | undefined;
  "requests-at-once"?: string | undefined;
  "requests-proxy"?: string | undefined;
}

/**
 * The choice the flags make, or null when there are none. The flags make a whole choice: the rest does not
 * come from the settings, because a start command or a key for one model says nothing about another.
 */
function choiceOfFlags(flags: ChoiceFlags): RawChoice | null {
  if (
    flags.agent === undefined &&
    flags.model === undefined &&
    flags.command === undefined &&
    flags["pass-env"] === undefined &&
    flags.images === undefined &&
    flags["requests-at-once"] === undefined &&
    flags["requests-proxy"] === undefined
  )
    return null;
  // A model on its own would pick an agent for the person, and perhaps not the one that was set up.
  if (flags.agent === undefined || flags.model === undefined) throw new Error("geef --agent en --model samen op; de andere opties horen daarbij. Zonder al deze opties geldt wat loep setup bewaarde");
  const requests = flags["requests-at-once"];
  return {
    agent: flags.agent.trim(),
    model: flags.model.trim(),
    command: flags.command?.trim() ?? null,
    passEnv: flags["pass-env"] ?? [],
    ...(flags.images === true ? { images: true } : {}),
    ...(requests === undefined ? {} : { requestsAtOnce: /^\d+$/.test(requests.trim()) ? Number(requests) : null }),
    ...(flags["requests-proxy"] === undefined ? {} : { requestsProxy: flags["requests-proxy"].trim() }),
  };
}

/** The models the person has in opencode, or an empty list when it does not say: then they type the name. */
function opencodeModels(command: string | null): string[] {
  const listed = spawnSync(command ?? "opencode", ["models"], { encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "ignore"] });
  return listed.status === 0 ? listed.stdout.split("\n").map((line) => line.trim()).filter((line) => /^[^/\s]+\/\S+$/.test(line)) : [];
}

/** More than this on a screen hides the question below it. */
const MODELS_SHOWN = 20;

/** Ask for the parts of a choice that only a person knows. Enter keeps what was set up; a model is never filled in otherwise. */
async function askChoice(before: Choice | null): Promise<RawChoice> {
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  const ask = async (question: string, fallback: string): Promise<string> => (await terminal.question(`${question}${fallback === "" ? "" : ` (leeg: ${fallback})`}: `)).trim() || fallback;
  try {
    const agent = await ask(`Welke agent: ${BACKENDS.join(" of ")}?`, before?.agent ?? DEFAULT_AGENT);
    // Every answer is checked where it is given, not after the last question.
    if (!(BACKENDS as readonly string[]).includes(agent)) throw new Error(`die agent kent loep niet; kies uit ${BACKENDS.join(", ")}`);
    // What was set up for one agent says nothing about the other.
    const same = before !== null && before.agent === agent ? before : null;
    const command = await ask("Start je de agent met een eigen script, bijvoorbeeld voor een sleutel of een tunnel? Zo ja, welk? Typ - voor geen script", same?.command ?? "-");
    const started = command === "-" ? null : command;
    const problem = choiceProblemNl({ agent, model: "provider/model", command: started, passEnv: [] }) ?? notReadyNl({ agent: agent as Backend, model: "", command: started, passEnv: [] });
    if (problem !== null) throw new Error(`${problem}. Los dit op en draai loep setup opnieuw`);
    if (agent === "opencode") {
      const models = opencodeModels(started);
      const more = models.length > MODELS_SHOWN ? `\n  en nog ${models.length - MODELS_SHOWN}; opencode models noemt ze allemaal` : "";
      if (models.length > 0) process.stdout.write(`Modellen in je OpenCode:\n${models.slice(0, MODELS_SHOWN).map((model) => `  ${model}`).join("\n")}${more}\n`);
      else process.stdout.write("OpenCode noemt geen modellen. Stel eerst een provider in, bijvoorbeeld met opencode auth login, of typ het model zelf.\n");
    }
    let model = "";
    while (model === "") model = await ask("Welk model?", same?.model ?? "");
    const names = await ask("Staat de sleutel in een omgevingsvariabele? Typ dan alleen de naam, nooit de sleutel zelf. Meer namen: met een spatie ertussen. Typ - voor geen", same !== null && same.passEnv.length > 0 ? same.passEnv.join(" ") : "-");
    return { agent, model, command: started, passEnv: names === "-" ? [] : names.split(/[\s,]+/).filter((name) => name !== "") };
  } finally {
    terminal.close();
  }
}

/**
 * Set up what new sites run on. Nothing is kept until the model read the number in a picture, so a typo
 * replaces nothing that works. This is the only place that tries the setting for images: every other start
 * takes the choice as it is, and says what is wrong with it.
 */
async function setUp(flags: ChoiceFlags): Promise<Choice> {
  let raw = choiceOfFlags(flags);
  if (raw === null) {
    let before: Choice | null = null;
    try {
      before = readSettings();
    } catch (error) {
      // This command is how a person repairs the file, so a broken one must not stop it.
      process.stdout.write(`${(error as Error).message}\n`);
    }
    raw = await askChoice(before);
  }
  let choice = toChoice(raw);
  if (choice.agent === "opencode") {
    // What goes along into an audit, and what does not, before the model is asked with it (#802).
    try {
      process.stdout.write(takeoverNl(choice.model));
    } catch (error) {
      throw new Error(`deze keuze werkt niet: ${(error as Error).message}. Er is niets bewaard`);
    }
  }
  process.stdout.write("loep laat het model een getal in een afbeelding lezen.\n");
  let answer = await askModel(choice);
  let alsoNl = "";
  if (answer.blind && choice.agent === "opencode" && choice.images !== true) {
    process.stdout.write("Dat lukt niet. loep probeert het nog een keer met images: true, want OpenCode weet niet van elk model dat het afbeeldingen aankan.\n");
    choice = { ...choice, images: true };
    answer = await askModel(choice);
    // OpenCode can give an error now that points at the model or the key, but without images it did answer.
    if (!answer.blind) alsoNl = "zonder images: true ziet het model de afbeelding niet, en met images: true lukt het ook niet: ";
  }
  if (answer.problemNl !== null) throw new Error(`deze keuze werkt niet: ${alsoNl}${answer.problemNl}. Er is niets bewaard`);
  writeSettings(choice);
  process.stdout.write(`Het model ziet de afbeelding. Nieuwe sites draaien op ${choiceNl(choice)} (${settingsPath()}).\n`);
  return choice;
}

/** What a new site runs on: the flags, what was set up, or the answers of a person at a terminal. */
async function choiceForAdd(flags: ChoiceFlags): Promise<RawChoice> {
  const given = choiceOfFlags(flags);
  if (given !== null) {
    const choice = toChoice(given);
    const problem = unusableNl(choice);
    if (problem !== null) throw new Error(`${problem}. Er is niets bewaard`);
    return choice;
  }
  const settings = readSettings();
  if (settings !== null) return settings;
  if (process.stdin.isTTY) {
    process.stdout.write("loep weet nog niet op welke agent en welk model het moet draaien. Dat stel je één keer in.\n");
    return setUp({});
  }
  throw new Error("loep weet nog niet op welke agent en welk model deze site draait. Draai eerst loep setup, of geef --agent en --model mee. Welke modellen je hebt, zegt: opencode models");
}

/** Work the backlog in the order of the file, skipping a site that waits for a person. */
async function runBacklog(options: { sites?: string | undefined; only?: string | undefined; newRun?: boolean | undefined }): Promise<Set<string>> {
  const notStarted = new Set<string>();
  await untilStopped((signal) => workBacklog(options, signal, notStarted));
  return notStarted;
}

/** How long a good answer of a model counts for the next site with the same choice. */
const PROBE_KEPT_MS = 10 * 60_000;

/** The body of `runBacklog`; `notStarted` keeps every site that was to start and did not. */
async function workBacklog(options: { sites?: string | undefined; only?: string | undefined; newRun?: boolean | undefined }, signal: AbortSignal, notStarted: Set<string>): Promise<void> {
  const backlog = readBacklog(backlogPath());
  const state = readStateOrThrow(statePath());
  const waiting = new Set(["klaar", "vraagt", "gepauzeerd"]);
  const asked = options.sites === undefined ? 1 : Number(options.sites);
  if (!Number.isInteger(asked) || asked < 1) throw new Error("--sites moet een heel getal van 1 of meer zijn");
  // --new starts a new run, so also for a site that is done or waits for a person: after a new
  // version that is exactly the site that needs it.
  const todo = backlog.sites.filter((entry) => (options.only === undefined || entry.slug === options.only) && (options.newRun === true || !waiting.has(siteState(state, entry.slug).phase)));
  for (const entry of todo) notStarted.add(entry.slug);
  // A run that was done before loep handed reports out still gets them: no regie, only the copy.
  for (const entry of backlog.sites) {
    if (options.only !== undefined && entry.slug !== options.only) continue;
    const known = siteState(readState(statePath()), entry.slug);
    for (const file of handOutMissing(entry.slug, known)) process.stdout.write(`rapport: ${file}\n`);
  }
  // A site whose regie still runs cannot get a second one, but that is no reason to hold up the rest:
  // every site has its own run and its own folder, and a sweep of hours would wait hours.
  const busy = todo.filter((entry) => regieRuns(siteState(state, entry.slug)));
  for (const entry of busy) {
    const known = siteState(state, entry.slug);
    process.stdout.write(`${entry.slug}: de regie loopt nog in proces ${String(known.regiePid)}, ook al is loep zelf weg. Stop hem met: loep stop ${entry.slug}, en ga daarna verder met: loep run --only ${entry.slug}\n`);
  }
  // loep fills in no agent and no model, so a site without them waits; the rest of the backlog does not.
  const unset = todo.filter((entry) => !busy.includes(entry) && choiceProblemNl(entry.choice) !== null);
  for (const entry of unset) {
    try {
      siteChoice(entry);
    } catch (error) {
      process.stderr.write(`loep: ${(error as Error).message}\n`);
    }
    process.exitCode = 1;
  }
  const runnable = todo.filter((entry) => !busy.includes(entry) && !unset.includes(entry));
  if (runnable.length === 0 && unset.length > 0) {
    process.stdout.write("Er is niets gestart.\n");
    return;
  }
  if (runnable.length === 0) {
    process.stdout.write(`Niets te doen: elke site is klaar, wacht op een mens, of staat stil${options.only === undefined ? "" : ` (--only ${options.only})`}.\n`);
    return;
  }
  // The room is what the machine holds, not what the backlog asks: a site that runs already has its lock.
  const { width, reasonNl, problemNl } = machineWidth();
  if (problemNl !== null) process.stdout.write(`Het breedteschema is niet te gebruiken: ${problemNl}. loep rekent met ${sitesNl(width)}.\n`);
  process.stdout.write(`Breedte: ${sitesNl(width)} (${reasonNl}).\n`);
  const running = runningSites();
  const room = width - running.length;
  if (room < 1) {
    const names = running.map(({ slug, lock }) => `${slug} (proces ${lock.pid} op ${lock.host}, sinds ${momentNl(lock.since)})`).join(", ");
    process.stdout.write(`Er loopt al ${running.length === 1 ? "een site" : `${running.length} sites`} naast elkaar: ${names}. Meer naast elkaar kan met LOEP_MAX_SITES, als de machine het houdt.\n`);
    process.exitCode = 1;
    return;
  }
  // The machine says how many run beside each other, the row says which. A site that another loep holds does not use
  // up a slot (#760), and a site that is done gives its slot to the next one until the row is empty (#961).
  const concurrency = Math.min(asked, room);
  if (concurrency < asked) {
    const why = running.length === 0 ? `de machine houdt het bij ${width} naast elkaar` : `de machine houdt het bij ${width} naast elkaar, en er lopen er al ${running.length}`;
    process.stdout.write(`Er ${concurrency === 1 ? "loopt 1 site" : `lopen ${concurrency} sites`} tegelijk, niet ${asked}: ${why}.\n`);
  }
  // The floor is for the last site that starts; the ones before it need room of their own. Without this, three
  // runs of 250 pages could begin on the same 15 GB and fill the disk halfway (#783).
  // Not the sites in this call, but the sites that can begin in it: with two in the backlog and --sites 3,
  // two runs start and two is what the floor has to cover (review #783).
  const shortOfRoom = spaceForRunNl(freeGb(homeDir()), Math.min(concurrency, runnable.length));
  if (shortOfRoom !== null) {
    process.stdout.write(`${shortOfRoom}\nEr is niets gestart.\n`);
    process.exitCode = 1;
    return;
  }
  // Sites that share a choice share the question and its answer. A failure is not kept: it can be over by
  // the time the next site asks. A good answer is kept for the sites that start together, and not for one that
  // starts hours later: a limit can be reached in between.
  const probes = new Map<string, { at: number; answer: Promise<string | null> }>();
  const probe = (choice: Choice): Promise<string | null> => {
    const key = JSON.stringify(choice);
    const known = probes.get(key);
    if (known !== undefined && Date.now() - known.at < PROBE_KEPT_MS) return known.answer;
    const answer = probeProblemNl(choice, { signal }).then((problem) => {
      if (problem !== null) probes.delete(key);
      return problem;
    });
    probes.set(key, { at: Date.now(), answer });
    return answer;
  };
  const pool = runnable;
  // Without --sites one site, as `loep run` always did: a run costs hours. With --sites n the whole row, n at a time.
  const limit = options.sites === undefined ? 1 : Infinity;
  let started = 0;
  let active = 0;
  let stopped = false;
  /**
   * Why no further site may start, once one ran: what was checked at the start can be hours old. The schedule can
   * have become narrower, another loep can have taken a place, and the runs before it filled the disk.
   */
  const noNextNl = (): string | null => {
    const now = machineWidth().width;
    const beside = runningSites().length;
    if (beside >= now) return `er lopen er nu ${beside} naast elkaar en de machine houdt het bij ${now}`;
    const free = freeGb(homeDir());
    const shortage = spaceProblemNl(free) ?? spaceForRunNl(free, active + 1);
    if (shortage !== null) process.exitCode = 1;
    return shortage;
  };
  const work = async (): Promise<void> => {
    for (;;) {
      if (stopped || signal.aborted || started >= limit || pool.length === 0) return;
      const refusal = started >= concurrency ? noNextNl() : null;
      if (refusal !== null) {
        process.stdout.write(`Er start hier geen volgende site: ${refusal}.\n`);
        return;
      }
      const entry = pool.shift()!;
      started += 1;
      active += 1;
      try {
        const result = await withSiteLock(entry.slug, async () => {
          // Another loep can have finished this site since the list was made.
          const { phase } = siteState(readStateOrThrow(statePath()), entry.slug);
          if (options.newRun !== true && waiting.has(phase)) throw new SiteBusyError(`${entry.slug} is intussen al gedaan of wacht op een mens`);
          const onBegin = (choice: Choice): void => {
            notStarted.delete(entry.slug);
            process.stdout.write(`${entry.slug}: ${choiceNl(choice)}\n`);
          };
          return runSite({ site: entry, newRun: options.newRun, onStep: progress, onBegin, onUnsaved, signal, probe });
        });
        // Also for a site that did not start because its last outcome was still to be told.
        notStarted.delete(entry.slug);
        report(entry, result);
        // The model may be what failed: the next site asks it again instead of taking the good answer from before.
        if (result.phase === "fout") probes.clear();
        // A regie that stopped because somebody stopped loep is no reason to begin the next site.
        if (result.phase === "gepauzeerd") {
          stopped = true;
          process.exitCode = 130;
          return;
        }
      } catch (error) {
        if (error instanceof StoppedError) return;
        // A site that did not start gives its slot to the next one in the row. When another loep already
        // runs it, that is no failure of this run: only the message says it was skipped.
        if (error instanceof SiteBusyError || error instanceof NotStartedError) started -= 1;
        process.stderr.write(`loep: ${(error as Error).message}\n`);
        if (!(error instanceof SiteBusyError)) process.exitCode = 1;
      } finally {
        active -= 1;
      }
    }
  };
  await Promise.all(Array.from({ length: concurrency }, work));
  if (limit === Infinity && pool.length > 0) process.stdout.write(`Nog niet gestart: ${pool.map((entry) => entry.slug).join(", ")}. Ga verder met: loep run --sites ${asked}\n`);
}

/** Continue a site that stopped, with what the person did since. */
async function resumeSite(site: Site, what: string | undefined): Promise<void> {
  // A resume starts a regie too, so it counts against the same width as a run (#760).
  const machine = machineWidth();
  if (machine.problemNl !== null) process.stdout.write(`Het breedteschema is niet te gebruiken: ${machine.problemNl}. loep rekent met ${sitesNl(machine.width)}.\n`);
  const others = runningSites().filter(({ slug }) => slug !== site.slug);
  if (others.length >= machine.width) {
    const names = others.map(({ slug, lock }) => `${slug} (proces ${lock.pid} op ${lock.host}, sinds ${momentNl(lock.since)})`).join(", ");
    throw new Error(`er lopen al ${others.length === 1 ? "een site" : `${others.length} sites`} naast elkaar: ${names}. De machine staat er ${machine.width} toe (${machine.reasonNl})`);
  }
  await untilStopped((signal) => withSiteLock(site.slug, async () => {
    const known = siteState(readStateOrThrow(statePath()), site.slug);
    if (known.run === null) throw new Error(`${site.slug} is nog niet begonnen; start hem met: loep run --only ${site.slug}`);
    const resumeNl = (now: SiteState): string => {
      const verdict = now.question?.command ? vetCommand(now.question.command, site) : null;
      const asked =
        now.question === null
          ? null
          : verdict?.kind === "withheld"
            ? "De mens las de vraag in vraag.md. Het commando erin toonde loep niet, omdat het geen gewone stap van loep was."
            : `De mens voerde het commando uit dat in vraag.md stond${verdict ? ` (${verdict.command})` : ""}.`;
      return [what ?? null, now.humanNl, what === undefined ? asked : null].filter((part) => part !== null).join(" ") || "De vorige regie stopte zonder een vraag achter te laten.";
    };
    let begun = false;
    const onBegin = (): void => void (begun = true);
    const result = await runSite({ site, resumeNl, byPerson: true, onStep: progress, onBegin, onUnsaved, signal });
    report(site, result);
    if (!begun) {
      // The regie left this question before loep could show it, so what the person said was not an answer to it.
      process.stderr.write(`loep: er staat nog een vraag van de regie open, dus er is niets gestart${what === undefined ? "" : " en je tekst bij --what is niet doorgegeven"}. Ga daarna verder met: loep resume ${site.slug}\n`);
      process.exitCode = 1;
    }
    if (result.phase === "gepauzeerd") process.exitCode = 130;
  }));
}

/** The loep that holds a site, also while it still asks the model and the state does not say "loopt" yet. */
function holderOf(slug: string): RunnerLock | null {
  const lock = readLock(lockPath(slug));
  return lock !== null && stillRuns(lock.pid, lock.since) ? lock : null;
}

/** Give a process the stop signal; false when it is already gone or belongs to another user, which is no reason to fail a stop. */
function signalStop(pid: number): boolean {
  try {
    process.kill(pid, "SIGTERM");
    return true;
  } catch {
    return false;
  }
}

/**
 * The state a moment after loep got the stop signal, so `stop` can say what became of the run. A loep
 * that was killed before its handler ran leaves "loopt" with a process that is gone; that becomes
 * "gepauzeerd", unless its regie still runs: then the run has not stopped, and the state says so.
 */
async function settledAfterStop(slug: string): Promise<SiteState> {
  // Longer than loep itself waits for its regie and the commands (STOP_MS in runner.ts).
  for (let attempt = 0; attempt < 150; attempt++) {
    const now = siteState(readState(statePath()), slug);
    if (now.phase !== "loopt") return now;
    // `isGone` once per round: a process that dies between two calls makes the second answer disagree with
    // the first, and the state then reads "loopt" for a loep that is already gone.
    if (isGone(now)) {
      if (regieRuns(now)) return now;
      return updateSite(statePath(), slug, { phase: "gepauzeerd", pid: null, regiePid: null, regieSince: null });
    }
    await new Promise((done) => setTimeout(done, 100));
  }
  return siteState(readState(statePath()), slug);
}

/**
 * The state once the regie that got the stop signal is really gone. Its pid may only leave the state then:
 * a loep started in the meantime takes the run for free and puts a second regie on the same evidence (#748, review).
 * A regie that keeps running stays in the state, so `loep run` keeps refusing that site.
 */
async function settledAfterRegieStop(slug: string, stopped: SiteState): Promise<SiteState> {
  // The same question that keeps a second regie out: a start script can be gone while its agent still stops.
  for (let attempt = 0; attempt < 50 && regieRuns(stopped); attempt++) await new Promise((done) => setTimeout(done, 100));
  return changeSite(statePath(), slug, (now) =>
    now.regiePid !== stopped.regiePid || now.regieSince !== stopped.regieSince
      ? {}
      : // Its loep is gone either way. Left in the state, that pid could be taken for a process that came later.
        regieRuns(stopped) ? { pid: null } : { phase: "gepauzeerd", pid: null, regiePid: null, regieSince: null, toldNl: null },
  );
}

/** Stop what the regie started and the session process, and say what went wrong with that. */
function stopCommands(slug: string): void {
  for (const problem of stopRunOfSite(slug)) process.stderr.write(`loep: ${problem}\n`);
}

/**
 * Stop what the regie left running, once no loep works on the site any more. Returns what does not stop:
 * the site cannot start while that runs.
 */
async function settledCommands(slug: string): Promise<Started[]> {
  if (holderOf(slug) !== null) return runsOfSite(slug);
  stopCommands(slug);
  // What the last look saw: a look after that one can meet a command that a moment later refuses (#923).
  let left = runsOfSite(slug);
  for (let attempt = 0; attempt < 50 && left.length > 0; attempt++) {
    await new Promise((done) => setTimeout(done, 100));
    left = runsOfSite(slug);
  }
  return left;
}

/** How a stop ends: what still runs has to be gone first. */
const goOnNl = (slug: string, left: Started[]): string =>
  left.length === 0 ? `De run blijft staan; ga verder met: loep resume ${slug}` : `Er loopt nog ${startedNl(left)}. De run blijft staan; wacht tot dat weg is en ga dan verder met: loep resume ${slug}`;

/** What loep needs after a person did something, said to the regie at the next resume. */
const AFTER_NL: Record<string, string> = {
  login: "De mens logde in met loep audit login; loep bewaarde de sessie in de run.",
  answer: "De mens legde met answer een antwoord vast. Was de run al verzegeld, doe dan wat je procedure zegt onder \"Een run die al verzegeld was\", bij een antwoord. Anders telt het antwoord vanzelf mee bij evaluate.",
  adjust: "De mens liet met adjust een bevinding vervallen of stelde een oordeel bij. Was de run al verzegeld, doe dan wat je procedure zegt onder \"Een run die al verzegeld was\", bij een bijstelling. Anders telt het vanzelf mee bij evaluate.",
  sign: "De mens tekende met sign. Draai render en verify, zoals je procedure zegt onder \"Een run die al verzegeld was\".",
  decide: "De mens legde met decide besluiten over gebreken vast. Draai render, zoals je procedure zegt onder \"Een run die al verzegeld was\".",
  statement: "De mens maakte met statement de toegankelijkheidsverklaring. Daar hoef je niets voor te doen.",
};

/**
 * Measure a finding, or the findings of one criterion, again on the site as it is now: write the task, start
 * its agent on the model of the run, and put the outcome in the working file and, once the run is signed, in
 * the report. No regie is needed: there is one agent and nothing to decide.
 */
async function recheckSite(site: Site, args: string[]): Promise<void> {
  const { values } = parseArgs({ args, options: { finding: { type: "string" }, criterion: { type: "string" } } });
  if ((values.finding === undefined) === (values.criterion === undefined)) throw new Error("loep audit recheck vraagt --finding <id> of --criterion <id>, een van de twee; de nummers staan in het rapport");
  await withSiteLock(site.slug, async () => {
    const known = siteState(readStateOrThrow(statePath()), site.slug);
    if (known.run === null) throw new Error(`${site.slug} heeft nog geen run; er is niets om opnieuw te meten`);
    if (regieRuns(known)) throw new Error(`de regie van ${site.slug} loopt nog, in proces ${String(known.regiePid)}; opnieuw meten kan als het onderzoek klaar is`);
    const { checkRecheck, recheck } = await import("../commands/recheck.ts");
    const written = await recheck(known.run, values);
    process.stdout.write(`${written.findings.join(", ")}: een agent meet dit opnieuw op ${site.url}. Dat duurt meestal tien tot twintig minuten.\n`);
    const step = (...rest: string[]): number => spawnSync("node", cliArgs(toolboxCli, rest[0]!, "--run", known.run!, ...rest.slice(1)), { stdio: "inherit" }).status ?? 1;
    const agent = step("agent", "--task", join(known.run, written.task), ...site.neverOpen.flatMap((host) => ["--never-open", host]));
    // The agent checks its own outcome, and an agent that stopped halfway did not. Only what holds here counts.
    const { problems } = await checkRecheck(known.run, (values.finding ?? values.criterion)!, basename(written.dir));
    if (problems.length > 0) process.stderr.write(`loep: deze nameting telt niet, want er is geen geldige uitkomst:\n${problems.map((problem) => `- ${problem}`).join("\n")}\nProbeer het opnieuw met hetzelfde commando.\n`);
    const rendered = step("render", "--rechecks");
    const signed = existsSync(join(known.run, "signed")) ? step("render") : 0;
    process.exitCode = agent || rendered || signed || (problems.length > 0 ? 1 : 0);
  });
}

/** The command line of the backlog, called by loep with the verbs it took off the front: `add`, `run`, `status`. */
export async function harnessCli(argv: string[]): Promise<number> {
  try {
    await main(argv);
    return typeof process.exitCode === "number" ? process.exitCode : 0;
  } catch (error) {
    process.stderr.write(`loep: ${(error as Error).message}\n`);
    return process.exitCode === 130 ? 130 : 1;
  }
}

async function main(argv: string[]): Promise<void> {
  // `loep audit login <site> --idle` and `loep audit answer <site> --criterion 1.4.3` belong to loep: parsing them
  // here would refuse every option loep does not know. A `--` in front still works.
  const handedOver = argv[0] !== undefined && (HANDED_OVER_COMMANDS as readonly string[]).includes(argv[0]) && argv[1] !== undefined && !argv[1].startsWith("-");
  const parsed = parseArgs({ args: handedOver ? [] : argv, allowPositionals: true, options: OPTIONS });
  const values = parsed.values;
  const positionals = handedOver ? [argv[0]!, argv[1]!, ...argv.slice(2).filter((arg, index) => !(index === 0 && arg === "--"))] : parsed.positionals;
  const command = positionals[0];
  const target = positionals[1];
  if (values.help || command === "help") {
    process.stdout.write(command === "meting" ? METING_USAGE : USAGE);
    return;
  }
  // Only the doctor of a run takes --run; the other verbs name the site as a word, as `status <site>` does.
  if (values.run !== undefined && command !== "doctor") throw new Error("--run hoort bij loep doctor; de andere verben nemen de site als woord: loep status <site>");
  if (command === undefined) {
    const backlog = readBacklog(backlogPath());
    process.stdout.write(listTextNl(backlog.sites, readState(statePath())));
    process.stdout.write("\nZet er een site bij met: loep add <url>, en start met: loep run. loep --help toont alles.\n");
    return;
  }

  switch (command) {
    case "setup": {
      if (choiceOfFlags(values) === null && !process.stdin.isTTY) {
        const settings = readSettings();
        if (settings === null) throw new Error("er is nog niets ingesteld. Geef --agent en --model mee, of draai loep setup in een terminal. Welke modellen je hebt, zegt: opencode models");
        process.stdout.write(`Nieuwe sites draaien op ${choiceNl(settings)} (${settingsPath()}).\n`);
        return;
      }
      await setUp(values);
      return;
    }
    case "add": {
      if (target === undefined) throw new Error("loep add heeft een url nodig: loep add https://www.voorbeeld.nl/");
      if (values["no-login"] === true && values["login-page"] !== undefined) throw new Error("--no-login en --login-page gaan niet samen: de inlog hoort erbij of niet");
      const choice = await choiceForAdd(values);
      const filled = await completeAdd({
        name: values.name,
        organisation: values.organisation,
        purpose: values.purpose,
        login: values["no-login"] === true ? NO_LOGIN : values["login-page"] === undefined ? null : { page: values["login-page"], role: values["login-role"] ?? "" },
      });
      const site = addSite(backlogPath(), {
        url: target,
        slug: values.slug,
        name: filled.name,
        organisation: filled.organisation,
        purpose: filled.purpose,
        choice,
        sending: { allow: values["allow-sending"] === true, max: values["max-sends"] === undefined ? null : Number(values["max-sends"]), to: values["sending-to"] ?? [] },
        alsoOrigins: values["also-origin"] ?? [],
        outsideOrigins: values["outside-origin"] ?? [],
        excludePaths: values["exclude-path"] ?? [],
        maxPages: values["max-pages"] === undefined ? undefined : Number(values["max-pages"]),
        urls: values.urls,
        chosen: values.chosen,
        previous: values.previous,
        neverOpen: values["never-open"] ?? [],
        login: filled.login,
        atOnce: values["at-once"] === undefined ? 2 : Number(values["at-once"]),
        navigationDelay: values["navigation-delay"] === undefined ? null : Number(values["navigation-delay"]),
        mailbox: values.mailbox ?? null,
        vendorTags: values["vendor-tag"] ?? [],
        note: values.note ?? "",
      });
      process.stdout.write(`${site.slug} staat in de backlog, op ${choiceNl(siteChoice(site))}.\nStart hem met: loep run\n`);
      if (site.login !== null && site.login !== NO_LOGIN) process.stdout.write(`Deze site zit achter een inlog: aan het begin van de run stopt loep daarvoor, en loep audit login ${site.slug} opent het venster.\n`);
      return;
    }
    case "status": {
      const backlog = readBacklog(backlogPath());
      const state = readState(statePath());
      if (target === undefined) {
        if (values.json) {
          process.stdout.write(`${JSON.stringify({ sites: backlog.sites.map((site) => ({ ...siteState(state, site.slug), slug: site.slug })), problems: backlog.problems }, null, 2)}\n`);
          return;
        }
        process.stdout.write(listTextNl(backlog.sites, state));
        return;
      }
      const site = findSite(backlog.sites, target);
      const site_ = siteState(state, site.slug);
      if (values.json) {
        process.stdout.write(`${JSON.stringify({ site, state: site_, question: site_.question, dir: siteDir(site.slug) }, null, 2)}\n`);
        return;
      }
      process.stdout.write(statusTextNl(site, site_, site_.phase === "fout" ? lastWords(transcriptPath(site), 8) : []));
      return;
    }
    case "pause": {
      if (target === undefined) throw new Error("loep pause heeft een site nodig");
      const backlog = readBacklog(backlogPath());
      const site = findSite(backlog.sites, target);
      const known = siteState(readStateOrThrow(statePath()), site.slug);
      // A regie that still runs does not stop because the state says so; the state and the run would drift apart.
      if (known.phase === "loopt" && !isGone(known)) {
        throw new Error(`${site.slug} loopt nu, in proces ${known.pid}. Stop hem met: loep stop ${site.slug}. De run blijft staan en gaat verder met: loep resume ${site.slug}`);
      }
      // A regie that outlived loep would go on writing in the run; the state would say it stands still.
      if (regieRuns(known)) {
        throw new Error(`de regie van ${site.slug} loopt nog in proces ${String(known.regiePid)}, ook al is loep zelf weg. Stop die eerst: loep stop ${site.slug}. Daarna: loep pause ${site.slug}`);
      }
      const beside = startedRuns(site.slug);
      if (beside.length > 0 && holderOf(site.slug) === null) {
        throw new Error(`van de regie van ${site.slug} loopt nog ${startedNl(beside)}. Stop dat eerst: loep stop ${site.slug}. Daarna: loep pause ${site.slug}`);
      }
      const holder = holderOf(site.slug);
      if (holder !== null) {
        throw new Error(`loep gaat ${site.slug} net starten, in proces ${String(holder.pid)}. Stop dat eerst: loep stop ${site.slug}. Daarna: loep pause ${site.slug}`);
      }
      pauseSite(site.slug);
      process.stdout.write(`${site.slug} staat stil. Ga verder met: loep resume ${site.slug}\n`);
      return;
    }
    case "stop": {
      if (target === undefined) throw new Error("loep stop heeft een site nodig");
      const backlog = readBacklog(backlogPath());
      const site = findSite(backlog.sites, target);
      const known = siteState(readStateOrThrow(statePath()), site.slug);
      // The same end as Ctrl-C in the window of `loep run`: loep hears the signal, stops its regie, writes
      // "gepauzeerd" and starts no next turn or next site. The run stays, so `resume` goes on where it was.
      if (known.phase === "loopt" && !isGone(known) && known.pid !== null) {
        const signalled = signalStop(known.pid);
        const after = await settledAfterStop(site.slug);
        const ended = after.phase !== "loopt" ? `, stand ${standNl(after)}` : "; het duurt nog even voor het stopt";
        const heard = signalled ? `kreeg het stopsignaal in proces ${String(known.pid)}` : `was in proces ${String(known.pid)} al weg`;
        const goOn = after.phase === "loopt" ? `De run blijft staan; kijk of alles weg is met: loep status ${site.slug}` : goOnNl(site.slug, await settledCommands(site.slug));
        process.stdout.write(`${site.slug}: loep ${heard}${ended}. ${goOn}\n`);
        return;
      }
      // A loep that was killed with a signal it could not catch leaves its regie behind: that one gets the signal itself.
      if (regieRuns(known)) {
        const regiePid = known.regiePid!;
        // Its group, or an agent behind a start script would go on in the run.
        // First what she started, so nothing new begins while she stops.
        stopCommands(site.slug);
        signalGroup(regiePid, "SIGTERM");
        const after = await settledAfterRegieStop(site.slug, known);
        const left = await settledCommands(site.slug);
        process.stdout.write(
          regieRuns(after)
            ? `${site.slug}: de regie in proces ${String(regiePid)} kreeg het stopsignaal, maar die of een agent eronder loopt nog. De run blijft staan; wacht tot alles is gestopt en ga dan verder met: loep resume ${site.slug}\n`
            : `${site.slug}: de regie stopte in proces ${String(regiePid)}, ook al was loep zelf weg. ${goOnNl(site.slug, left)}\n`,
        );
        return;
      }
      const holder = holderOf(site.slug);
      if (holder !== null) {
        signalStop(holder.pid);
        for (let attempt = 0; attempt < 50 && holderOf(site.slug) !== null; attempt++) await new Promise((done) => setTimeout(done, 100));
        const ended = holderOf(site.slug) === null ? `stand ${standNl(siteState(readStateOrThrow(statePath()), site.slug))}` : "het duurt nog even voor het stopt";
        process.stdout.write(`${site.slug}: loep kreeg het stopsignaal in proces ${String(holder.pid)}, dat de site ging starten; ${ended}\n`);
        return;
      }
      // Both can be gone while a command the regie detached works on, or the session process.
      const beside = runsOfSite(site.slug);
      if (beside.length > 0) {
        const left = await settledCommands(site.slug);
        process.stdout.write(`${site.slug}: loep en de regie waren al weg, maar er liep nog ${startedNl(beside)}. ${goOnNl(site.slug, left)}\n`);
        return;
      }
      throw new Error(`${site.slug} loopt niet: er is geen loep en geen regie om te stoppen`);
    }
    case "run":
      await runBacklog({ sites: values.sites, only: values.only, newRun: values.new === true });
      return;
    case "resume": {
      if (target === undefined) throw new Error("loep resume heeft een site nodig");
      await resumeSite(findSite(readBacklog(backlogPath()).sites, target), values.what);
      return;
    }
    case "log": {
      if (target === undefined) throw new Error("loep log heeft een site nodig");
      const site = findSite(readBacklog(backlogPath()).sites, target);
      const path = transcriptPath(site);
      process.stdout.write(`${readTranscript(path).join("\n")}\n`);
      if (values.follow) spawnSync("tail", ["-f", path], { stdio: "inherit" });
      return;
    }
    case "login": {
      // The login is the one human step that has to happen early: loep opens a window, the person types
      // the test account in it, and only the session that is left over stays in the run.
      if (target === undefined) throw new Error("loep audit login heeft een site nodig; het opent het venster van loep voor het testaccount");
      const site = findSite(readBacklog(backlogPath()).sites, target);
      if (site.login === null || site.login === NO_LOGIN) throw new Error(`${site.slug} heeft geen inlog in de backlog; zet daar login met page en role bij de site, of geef de pagina zelf mee: loep audit login --run <run> --url <inlogpagina>`);
      const known = siteState(readState(statePath()), site.slug);
      if (known.run === null) throw new Error(`${site.slug} heeft nog geen run; een inlog hoort bij een run, en die begint met: loep run --only ${site.slug}`);
      const args = cliArgs(toolboxCli, "login", "--run", known.run, "--url", site.login.page, ...(site.login.role === "" ? [] : ["--role", site.login.role]), ...positionals.slice(2));
      const result = spawnSync("node", args, { stdio: "inherit" });
      if (result.status !== 0) {
        process.exitCode = result.status ?? 1;
        return;
      }
      afterPerson(site.slug, command);
      process.stdout.write(`\nDaarna: loep resume ${site.slug}\n`);
      return;
    }
    case "answer":
    case "adjust":
    case "sign":
    case "decide":
    case "statement": {
      if (target === undefined) throw new Error(`loep ${command} heeft een site nodig`);
      const site = findSite(readBacklog(backlogPath()).sites, target);
      const known = siteState(readState(statePath()), site.slug);
      if (known.run === null) throw new Error(`${site.slug} heeft nog geen run; er is niets om te ${command === "sign" ? "tekenen" : command === "adjust" ? "bijstellen" : "beantwoorden"}`);
      const args = positionals.slice(2);
      const result = spawnSync("node", cliArgs(toolboxCli, command, "--run", known.run, ...args), { stdio: "inherit" });
      if (result.status !== 0) {
        process.exitCode = result.status ?? 1;
        return;
      }
      // `answer --criterion x` without --point only shows the open points; the regie has nothing to do after it.
      // The same for `adjust` without the reason that goes with every step.
      const records = command === "answer" ? args.includes("--point") : command === "adjust" ? args.some((arg) => arg === "--reason" || arg.startsWith("--reason=")) : true;
      if (records) afterPerson(site.slug, command);
      process.stdout.write(`\nDaarna: loep resume ${site.slug}\n`);
      return;
    }
    case "recheck": {
      if (target === undefined) throw new Error("loep audit recheck heeft een site nodig");
      const site = findSite(readBacklog(backlogPath()).sites, target);
      await recheckSite(site, positionals.slice(2));
      return;
    }
    case "watch": {
      const backlog = readBacklog(backlogPath());
      if (target === undefined && backlog.sites.length === 0) {
        process.stdout.write("De backlog is leeg. Zet er een site in met: loep add <url>\n");
        return;
      }
      const sites = target === undefined ? backlog.sites : [findSite(backlog.sites, target)];
      process.exitCode = await watch(sites, { only: target !== undefined });
      return;
    }
    case "doctor": {
      // A site names a run: the doctor then reads the run instead of only the machine (#768).
      const wanted = target ?? values.run;
      if (wanted === undefined) {
        const checks = await doctor({ probe: values.probe === true });
        process.stdout.write(doctorTextNl(checks));
        process.exitCode = checks.every((check) => check.ok) ? 0 : 1;
        return;
      }
      const site = findSite(readBacklog(backlogPath()).sites, wanted);
      // A state that exists and does not parse is not a site that never began, here as in the watch (#768).
      const state = readStateStrict(statePath());
      if (state === null) {
        process.stdout.write(`${brokenStateNl(statePath())}\n`);
        process.exitCode = 1;
        return;
      }
      const known = siteState(state, site.slug);
      const checks = [...runChecks(known), await choiceCheck(site, known, values.probe === true)];
      process.stdout.write(`${site.slug}  ${standNl(known)}\n${doctorTextNl(checks)}`);
      process.exitCode = checks.every((check) => check.ok) ? 0 : 1;
      return;
    }
    case "meting": {
      // The meting has a home of its own, so the fixtures never stand between the sites of real owners.
      // What a person set up is in the ordinary home, so its place is kept before the meting gets its own.
      const ordinarySettings = settingsPath();
      const given = choiceOfFlags(values);
      const choose = (): RawChoice | null => {
        const choice = given ?? readSettings(ordinarySettings);
        const problem = choice === null ? null : (choiceProblemNl(choice) ?? unusableNl(choice));
        if (problem !== null) throw new Error(`${problem}. Er is niets gestart`);
        return choice;
      };
      const { fixtures, recipe } = metingSet(values.set, values.only);
      // Before the home changes: it is the folder of the meting as a person sees it.
      const collection = metingCollection();
      process.env["LOEP_HOME"] = metingHome();
      const silence = await silent(fixtures);
      if (silence.length > 0) {
        throw new Error(`de testsite antwoordt niet op ${silence.map((fixture) => fixture.url).join(" en ")}. Start hem in een ander venster met: just ${recipe}, en probeer het daarna opnieuw`);
      }
      const prepared = prepareBacklog(backlogPath(), choose, fixtures);
      for (const fixture of prepared.added) process.stdout.write(`${fixture.slug} staat vanaf nu in de backlog van de meting.\n`);
      for (const fixture of prepared.filled) process.stdout.write(`${fixture.slug} heeft in de backlog nu login: geen, zodat de regie niet stopt om dat te vragen.\n`);
      process.stdout.write(`De meting van ${fixtures.map((fixture) => fixture.name).join(" en ")} staat in ${metingHome()}.\n`);
      const wanted = values.sites === undefined ? fixtures.length : Number(values.sites);
      if (!Number.isInteger(wanted) || wanted < 1) throw new Error("--sites moet een heel getal van 1 of meer zijn");
      // The meting measures loep itself, so it runs one site at a time: two fixtures beside each other
      // would change what it measures (#760).
      const slugs = values.only !== undefined ? [values.only] : fixtures.slice(0, wanted).map((fixture) => fixture.slug);
      for (const slug of slugs) {
        const notStarted = await runBacklog({ only: slug, sites: "1", newRun: values.new === true });
        // A paused run means loep was stopped: the next testwebsite would cost hours and tokens for nothing.
        if (process.exitCode === 130) break;
        // A site that was to start and did not would be judged on what an earlier run found. One that is done,
        // or waits for a person, was not to start, and is judged on every call: a deviation stays one.
        if (notStarted.has(slug)) {
          process.stdout.write(`${slug} is niet gestart, dus de toets aan de sleutel is overgeslagen\n`);
          process.exitCode = 1;
          continue;
        }
        // The key of the testsite says what the site holds; a run that disagrees with it is the finding
        // of this measurement, so `dev meting` ends with a code that is not zero (#781).
        const state = readStateStrict(statePath());
        // A state that cannot be read is said, like the doctor says it: the key check does not run, and
        // silence would look like a site that agreed with the key.
        if (state === null) process.stdout.write(`${brokenStateNl(statePath())}. De toets aan de sleutel van ${slug} is overgeslagen\n`);
        const run = state === null ? null : siteState(state, slug).run;
        const verdict = run === null ? null : await keyVerdictNl(run);
        if (verdict !== null) {
          process.stdout.write(`${slug}: ${verdict.linesNl.join(" ")}\n`);
          if (verdict.deviates) process.exitCode = 1;
        }
        // Only a run that is done: another verdict would make another sheet of it. A sheet that cannot be sent is
        // said and does not fail the measurement, and the next one sends it along.
        if (collection !== null && run !== null && state !== null && siteState(state, slug).phase === "klaar") {
          try {
            process.stdout.write(`${slug}: ${submittedNl(submitSheets({ collection, run }))}\n`);
          } catch (error) {
            process.stdout.write(`${slug}: het meetblad is niet ingestuurd: ${error instanceof Error ? error.message : String(error)}\n`);
          }
        }
      }
      return;
    }
    default:
      throw new Error(`"${command}" ken ik niet\n\n${USAGE}`);
  }
}

// Started on its own, so a test can call it as a program and a run in flight is not the only way in.
if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = await harnessCli(process.argv.slice(2));
