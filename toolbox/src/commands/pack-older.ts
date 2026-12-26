import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { statePath } from "../harness/paths.ts";
import { startedRuns } from "../harness/started.ts";
import { readStateStrict, regieRuns, siteState } from "../harness/state.ts";
import { freeBytes, isPacked, packRun, sizeNl, staysReadable } from "../lib/pack.ts";
import { SEAL_INDEX } from "../lib/seal.ts";
import { runsUnder } from "./contribute.ts";
import { checkSeal } from "./verify.ts";

/*
 * `audit pack --older`: every finished run but the newest of each site, packed one after another, and
 * `audit pack --all`: the newest too. The runs of earlier rounds are what shows how a site changed, so nothing is thrown away: what a comparison
 * reads stays where it was, and the pictures come back with `audit unpack`.
 *
 * A run stays as it is as soon as there is doubt: no seal, a question open, or a loep that is still at it. The disk is the reason someone runs this, so the smallest run goes first (it makes
 * room for the next), and a run whose archive does not fit beside it is passed by instead of filling the disk.
 */

/** Room that stays free while an archive is written, for whatever else runs on the machine. */
const SPARE_BYTES = 512 * 1024 * 1024;

export interface PackedOlder {
  packed: { run: string; before: number; after: number }[];
  /** Runs that would be packed, when nothing is to be written yet. */
  planned: { run: string; before: number }[];
  /** The newest finished run of each site: left as it is. */
  newest: string[];
  /** Runs that were packed before. */
  already: number;
  passed: { run: string; whyNl: string }[];
  failed: { run: string; whyNl: string }[];
  unreadable: number;
}

export interface PackOlderOptions {
  dryRun?: boolean | undefined;
  /** Pack the newest run of each site as well. */
  all?: boolean | undefined;
  freeRoom?: (path: string) => number | null;
  /** Called after each run, because one run takes minutes. */
  say?: (line: string) => void;
}

/** When a run was evaluated, or null when its evaluation does not say. */
function evaluatedAt(run: string): string | null {
  try {
    const { evaluatedAt: at } = JSON.parse(readFileSync(join(run, "evaluation.json"), "utf8")) as { evaluatedAt?: unknown };
    return typeof at === "string" ? at : null;
  } catch {
    // empty: a run without a readable evaluation has no date, and then stays as it is with the reason said
    return null;
  }
}

/** What the files that go in the archive take on the disk now; the bytes of a file with two names count once. */
function roomOf(run: string): number {
  const { files } = JSON.parse(readFileSync(join(run, SEAL_INDEX), "utf8")) as { files?: Record<string, string> };
  const counted = new Set<string>();
  let bytes = 0;
  for (const name of Object.keys(files ?? {})) {
    if (staysReadable(name)) continue;
    const found = statSync(join(run, name), { throwIfNoEntry: false });
    if (found === undefined || counted.has(`${found.dev}:${found.ino}`)) continue;
    counted.add(`${found.dev}:${found.ino}`);
    bytes += found.size;
  }
  return bytes;
}

/** Why loep is not done with this run, by the state of the home it lies in; null when it is. */
function busyNl(run: string): string | null {
  for (let dir = dirname(run); dir !== dirname(dir); dir = dirname(dir)) {
    const path = join(dir, ".loep", "state.json");
    if (!existsSync(path)) continue;
    const state = readStateStrict(path);
    // A state that does not read cannot say that nothing runs.
    if (state === null) return `hoort bij een stand die niet te lezen is (${path})`;
    for (const slug of Object.keys(state.sites)) {
      const site = siteState(state, slug);
      if (site.run === null || resolve(site.run) !== run) continue;
      if (site.phase !== "klaar") return `staat op "${site.phase}", niet op klaar`;
      if (regieRuns(site) || (path === statePath() && startedRuns(slug).some(({ pid }) => pid !== process.pid))) return "is nog in gebruik";
    }
    return null;
  }
  return null;
}

export async function packOlder(root: string, options: PackOlderOptions = {}): Promise<PackedOlder> {
  const freeRoom = options.freeRoom ?? freeBytes;
  const say = options.say ?? (() => undefined);
  const found = runsUnder(resolve(root));
  const result: PackedOlder = { packed: [], planned: [], newest: [], already: 0, passed: [], failed: [], unreadable: found.unreadable };

  // One folder holds the runs of one site, so the newest is looked for per folder.
  const perSite = new Map<string, { run: string; at: string }[]>();
  for (const run of found.runs) {
    const at = evaluatedAt(run);
    if (at === null) result.passed.push({ run, whyNl: "heeft geen beoordeling met een datum" });
    else if (!existsSync(join(run, SEAL_INDEX))) result.passed.push({ run, whyNl: "is niet verzegeld" });
    else perSite.set(dirname(run), [...(perSite.get(dirname(run)) ?? []), { run, at }]);
  }

  const todo: { run: string; before: number }[] = [];
  for (const runs of perSite.values()) {
    runs.sort((a, b) => a.at.localeCompare(b.at) || basename(a.run).localeCompare(basename(b.run), "en", { numeric: true }));
    if (options.all !== true) result.newest.push(runs.pop()!.run);
    for (const { run } of runs) {
      const busy = busyNl(run);
      if (isPacked(run)) result.already += 1;
      else if (existsSync(join(run, "vraag.md"))) result.passed.push({ run, whyNl: "wacht nog op een mens" });
      else if (busy !== null) result.passed.push({ run, whyNl: busy });
      else {
        try {
          todo.push({ run, before: roomOf(run) });
        } catch (error) {
          result.failed.push({ run, whyNl: (error as Error).message });
        }
      }
    }
  }
  todo.sort((a, b) => a.before - b.before);
  if (options.dryRun === true) return { ...result, planned: todo };

  for (const { run, before } of todo) {
    // The archive stands beside the files until it has read itself back, and at worst it is as large as they are.
    const free = freeRoom(run);
    if (free !== null && free < before + SPARE_BYTES) {
      result.passed.push({ run, whyNl: `heeft tijdens het inpakken tot ${sizeNl(before)} extra nodig, en er is ${sizeNl(free)} vrij` });
      continue;
    }
    try {
      const check = await checkSeal(run);
      if (check === null || check.problems.length > 0) {
        result.passed.push({ run, whyNl: `heeft een zegel dat niet klopt: ${check?.problems[0] ?? "het is weg"}` });
        continue;
      }
      const record = await packRun(run);
      result.packed.push({ run, before, after: record.archiveBytes });
      say(`ingepakt: ${run}, van ${sizeNl(before)} naar ${sizeNl(record.archiveBytes)}`);
    } catch (error) {
      result.failed.push({ run, whyNl: (error as Error).message });
    }
  }
  return result;
}

const countNl = (count: number, one: string, many: string): string => `${String(count)} ${count === 1 ? one : many}`;

/** What happened, for a person: the room won first, then what was left alone and why. */
export function packedOlderNl(result: PackedOlder, root: string): string {
  const lines: string[] = [];
  const total = (sizes: number[]): number => sizes.reduce((sum, size) => sum + size, 0);
  if (result.planned.length > 0) {
    lines.push(`${countNl(result.planned.length, "onderzoek is", "onderzoeken zijn")} in te pakken; daarin staat ${sizeNl(total(result.planned.map((entry) => entry.before)))} aan bewijs. Er is niets veranderd.`);
    for (const { run, before } of result.planned) lines.push(`  ${run} (${sizeNl(before)})`);
  } else if (result.packed.length > 0) {
    const won = total(result.packed.map((entry) => entry.before - entry.after));
    lines.push(`${countNl(result.packed.length, "onderzoek", "onderzoeken")} ingepakt, ${sizeNl(won)} vrijgemaakt. De beoordeling, de oordelen, de metingen en het rapport blijven leesbaar; de rest komt terug met: loep audit unpack --run <run>`);
  } else lines.push(`niets in te pakken onder ${root}`);
  if (result.newest.length > 0) lines.push(`het nieuwste onderzoek van elke site bleef zoals het was (${String(result.newest.length)})`);
  if (result.already > 0) lines.push(`al eerder ingepakt: ${String(result.already)}`);
  for (const { run, whyNl } of result.passed) lines.push(`overgeslagen: ${run} ${whyNl}`);
  for (const { run, whyNl } of result.failed) lines.push(`mislukt: ${run}: ${whyNl}`);
  if (result.unreadable > 0) lines.push(`${countNl(result.unreadable, "map was", "mappen waren")} niet te lezen`);
  return `${lines.join("\n")}\n`;
}
