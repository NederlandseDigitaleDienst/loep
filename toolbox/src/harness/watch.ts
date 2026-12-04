import { existsSync } from "node:fs";
import type { Site } from "./backlog.ts";
import { statePath } from "./paths.ts";
import { visibleText } from "./question.ts";
import { brokenStateNl, readStateStrict, siteState, standNl, type SiteState, type State } from "./state.ts";

/*
 * `loep watch`: one line per event of a run that takes hours. `loep log --follow` follows the stream of
 * the regie, which on opencode is JSON and in which a question is easy to miss. This watches the state
 * instead: a step that changes, a question that appears, a site that is done, a report that is handed
 * out. It reads the state and never writes it, so a watch cannot disturb a run or hold a lock.
 *
 * The watch stops when no site is still running: done, waiting for an answer, failed, held still. The
 * exit code is 0 when no site is still busy and nothing among them waits for a person; a question, a
 * failure, a standstill or a loep that is gone gives 1. A site that never began counts as settled: a
 * watch reports runs, and starting one is not its event.
 */

/** How often the state is read: often enough for a run of hours, quiet enough to cost nothing. */
export const WATCH_INTERVAL_MS = 2000;

/** The stands after which nothing changes without a person, or after which nothing is left to watch. */
const SETTLED = new Set(["klaar", "wacht op een mens", "gestopt met een fout", "gepauzeerd", "proces weg", "nog niet begonnen"]);
/** The stands that ask for a person: an answer, a run to resume, or a run whose process is gone. */
const NEEDS_PERSON = new Set(["wacht op een mens", "gestopt met een fout", "gepauzeerd", "proces weg"]);

/** What a person sees of one site, and what the next round compares against. */
interface Seen {
  /** How `status` words it, so a killed loep reads as gone and not as running. */
  stand: string;
  step: string | null;
  /** The text and the command of the question, together: a changed command is a changed question. */
  question: string;
  handouts: string[];
  /** The free space the run saw under the floor, or null: a run that fills the disk says it here too (#783). */
  lowSpaceGb: number | null;
}

function seenOf(site: SiteState): Seen {
  return {
    stand: standNl(site),
    step: site.step,
    question: site.question === null ? "" : `${site.question.textNl}\u0000${site.question.command ?? ""}`,
    handouts: site.handouts,
    lowSpaceGb: site.lowSpaceGb,
  };
}

/** One read of the state, one stand per site: a stand asks the process list and is not cheap. */
function snapshotsOf(state: State, sites: Site[]): Map<string, Seen> {
  return new Map(sites.map((site) => [site.slug, seenOf(siteState(state, site.slug))]));
}

const settled = (seen: Seen): boolean => SETTLED.has(seen.stand);
const needsPerson = (seen: Seen): boolean => NEEDS_PERSON.has(seen.stand);

/** The question as one line, which is all the watch writes. */
function askedNl(site: SiteState): string {
  const asked = visibleText(site.question?.textNl ?? "").replace(/\s+/g, " ").trim();
  return asked === "" ? `${site.slug} vraagt; zie loep status ${site.slug}` : `${site.slug} vraagt: ${asked}`;
}

/** One line, or a few, for a site that just reached this stand. */
function stateLinesNl(site: SiteState, seen: Seen): string[] {
  const slug = site.slug;
  switch (seen.stand) {
    case "wacht op een mens":
      return [askedNl(site)];
    case "klaar":
      return seen.handouts.length === 0 ? [`${slug} klaar, geen rapport`] : seen.handouts.map((file) => `${slug} klaar, rapport in ${file}`);
    case "gestopt met een fout":
      return [`${slug} stopte met een fout${seen.step === null ? "" : ` (laatste stap: ${seen.step})`}; bekijk loep log ${slug}`];
    case "gepauzeerd":
      return [`${slug} staat stil; ga verder met: loep resume ${slug}`];
    case "proces weg":
      return [`${slug}: het proces van loep is weg terwijl de run nog liep; ga verder met: loep run --only ${slug}`];
    case "loopt zonder loep":
      return [`${slug} loopt zonder loep: de regie werkt door in proces ${String(site.regiePid)}`];
    case "loopt":
      return [`${slug} loopt${seen.step === null ? "" : `, stap ${seen.step}`}`];
    case "nog niet begonnen":
      return [`${slug} is nog niet begonnen; start hem met: loep run --only ${slug}`];
    default:
      return [`${slug}: ${seen.stand}`];
  }
}

/** What changed since the previous round, in the order a person wants to read it. */
function changesNl(site: SiteState, before: Seen, after: Seen): string[] {
  if (after.stand !== before.stand) return stateLinesNl(site, after);
  if (after.question !== before.question) return [askedNl(site)];
  const lines: string[] = [];
  if (after.stand === "loopt" && after.step !== before.step && after.step !== null) lines.push(`${site.slug}: ${after.step}`);
  if (after.stand === "loopt" && after.lowSpaceGb !== before.lowSpaceGb) {
    lines.push(after.lowSpaceGb === null ? `${site.slug}: de schijf is weer boven de vloer` : `${site.slug}: de schijf is onder de vloer, ${after.lowSpaceGb} GB vrij; maak ruimte`);
  }
  // A report that is handed out after the seal leaves the stand at "klaar" and grows this list.
  for (const file of after.handouts.filter((entry) => !before.handouts.includes(entry))) lines.push(`${site.slug} klaar, rapport in ${file}`);
  return lines;
}

/** The interval a test or a person may shorten with LOEP_WATCH_INTERVAL_MS; a number that does not read is no interval. */
function intervalMs(): number {
  const given = Number(process.env["LOEP_WATCH_INTERVAL_MS"] ?? WATCH_INTERVAL_MS);
  return Number.isFinite(given) && given > 0 ? given : WATCH_INTERVAL_MS;
}

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/** A state that was there and is gone or unreadable is not a run that never began (#768). */
const unreadableWhileWatchingNl = (path: string): string => `de stand in ${path} is weg of niet te lezen terwijl de watch keek; herstel het bestand en verwijder het niet, of zie loep doctor`;
/** The same, read before there was anything to watch: the watch did not see it happen. */
const unreadableAtStartNl = (path: string): string => `${brokenStateNl(path)}`;

export interface WatchOptions {
  /** One site, named by a person: show it also when it has not begun or is long done. */
  only?: boolean | undefined;
  intervalMs?: number | undefined;
  /** Where the lines go; the tests read them, a person sees them in the terminal. */
  write?: ((line: string) => void) | undefined;
}

export async function watch(sites: Site[], options: WatchOptions = {}): Promise<number> {
  const write = options.write ?? ((line: string): void => void process.stdout.write(`${line}\n`));
  const interval = options.intervalMs ?? intervalMs();
  const path = statePath();
  const first = readStateStrict(path);
  if (first === null) {
    write(unreadableAtStartNl(path));
    return 1;
  }
  // The file can appear between the exists check and the read, so the read decides whether it was seen.
  let stateSeen = existsSync(path);
  const seen = snapshotsOf(first, sites);
  const show = new Set<string>();
  for (const site of sites) {
    const snapshot = seen.get(site.slug)!;
    // Without a site, a run that finished or never began is no event: only what is going on now is said.
    if (options.only === true || (snapshot.stand !== "klaar" && snapshot.stand !== "nog niet begonnen")) show.add(site.slug);
  }
  if (show.size === 0) {
    write("Er loopt niets en er wacht geen vraag.");
    return 0;
  }
  for (const site of sites) {
    if (!show.has(site.slug)) continue;
    for (const line of stateLinesNl(siteState(first, site.slug), seen.get(site.slug)!)) write(line);
  }
  const outcome = (snapshots: Map<string, Seen>): number | null => {
    const current = sites.map((site) => snapshots.get(site.slug)!);
    return current.every(settled) ? (current.some(needsPerson) ? 1 : 0) : null;
  };
  const atStart = outcome(seen);
  if (atStart !== null) return atStart;
  for (;;) {
    await sleep(interval);
    const later = readStateStrict(path);
    if (later === null || (stateSeen && !existsSync(path))) {
      write(unreadableWhileWatchingNl(path));
      return 1;
    }
    // A state that appears after the start and then disappears must also be reported, not read as never begun.
    stateSeen = stateSeen || existsSync(path);
    const after = snapshotsOf(later, sites);
    for (const site of sites) {
      // A site that was quiet at the start still reports when it begins: only its first line is left out.
      for (const line of changesNl(siteState(later, site.slug), seen.get(site.slug)!, after.get(site.slug)!)) write(line);
    }
    seen.clear();
    for (const [slug, snapshot] of after) seen.set(slug, snapshot);
    const atEnd = outcome(after);
    if (atEnd !== null) return atEnd;
  }
}
