import type { Site } from "./backlog.ts";
import { statePath } from "./runner.ts";
import { readState, siteState, standNl, type SiteState } from "./state.ts";

/*
 * `loep watch`: one line per event of a run that takes hours. `loep log --follow` follows the stream of
 * the regie, which on opencode is JSON and in which a question is easy to miss. This watches the state
 * instead: a step that changes, a question that appears, a site that is done, a report that is handed
 * out. It reads the state and never writes it, so a watch cannot disturb a run or hold a lock.
 *
 * The watch stops when no site can change without a person: done, waiting for an answer, failed, or
 * held still. The exit code says whether a person is needed, so it can sit in a terminal next to other
 * work and be noticed when it ends.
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
}

function seenOf(site: SiteState): Seen {
  return {
    stand: standNl(site),
    step: site.step,
    question: site.question === null ? "" : `${site.question.textNl}\u0000${site.question.command ?? ""}`,
    handouts: site.handouts,
  };
}

/** The question as one line, which is all the watch writes. */
function askedNl(site: SiteState): string {
  const asked = site.question?.textNl.replace(/\s+/g, " ").trim() ?? "";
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
  // A report that is handed out after the seal leaves the stand at "klaar" and grows this list.
  for (const file of after.handouts.filter((entry) => !before.handouts.includes(entry))) lines.push(`${site.slug} klaar, rapport in ${file}`);
  return lines;
}

const settled = (site: SiteState): boolean => SETTLED.has(standNl(site));
const needsPerson = (site: SiteState): boolean => NEEDS_PERSON.has(standNl(site));

/** The interval a test or a person may shorten with LOEP_WATCH_INTERVAL_MS; a number that does not read is no interval. */
function intervalMs(): number {
  const given = Number(process.env["LOEP_WATCH_INTERVAL_MS"] ?? WATCH_INTERVAL_MS);
  return Number.isFinite(given) && given > 0 ? given : WATCH_INTERVAL_MS;
}

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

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
  const first = readState(statePath());
  const seen = new Map<string, Seen>();
  const show = new Set<string>();
  for (const site of sites) {
    const snapshot = seenOf(siteState(first, site.slug));
    seen.set(site.slug, snapshot);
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
  const outcome = (state: ReturnType<typeof readState>): number | null => {
    const current = sites.map((site) => siteState(state, site.slug));
    return current.every(settled) ? (current.some(needsPerson) ? 1 : 0) : null;
  };
  const atStart = outcome(first);
  if (atStart !== null) return atStart;
  for (;;) {
    await sleep(interval);
    const later = readState(statePath());
    for (const site of sites) {
      const after = seenOf(siteState(later, site.slug));
      // A site that was quiet at the start still reports when it begins: only its first line is left out.
      for (const line of changesNl(siteState(later, site.slug), seen.get(site.slug)!, after)) write(line);
      seen.set(site.slug, after);
    }
    const atEnd = outcome(later);
    if (atEnd !== null) return atEnd;
  }
}
