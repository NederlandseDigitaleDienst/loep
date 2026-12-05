/**
 * The list of evidence that does not arrive in a dossier (src/lib/evidence-ignored.json), rebuilt from runs.
 *
 *   node scripts/evidence-list.ts <run>... [--write] [--umbrella <issue>]
 *
 * Runs the check of src/lib/evidence-use.ts on every run and prints what is missing from the list
 * and what can go. With --write it writes the new list: every path that does not arrive on one of
 * the runs gets an entry, with the reason and issue it had, or with a guess from its place that a
 * person checks (`--umbrella` is the issue for what nobody has judged yet). An entry that arrives
 * on every run that wrote it goes; one that no run wrote stays, for a field the sweep writes only
 * sometimes. Paths with the same parent, reason and issue become one entry with their children.
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { canonicalJson } from "../src/lib/canonical.ts";
import { DELIBERATE, IGNORED_FILE, loadIgnored, type NotInDossier, type Why } from "../src/lib/evidence-ignored.ts";
import { arrival, compareUse, entryPaths, evidenceUseNl, parentOf, readRun, type EvidenceUse, type Missing } from "../src/lib/evidence-use.ts";

const DETAIL_KEYS = /^(ariaHidden|ariaLabel|box|fontSizePx|lang|path|ref|region|roleAttr|tag|visible|viewportBox|labelBox|labelPath|scroll|client|where|ax|html|index|depth|frameUrl)$/;
const PROBE_KEYS = /^(note|name|viewport|deviceScaleFactor|viewportWidth|scrollWidth|minWords|measuredAt|limit|ms|elapsedMs)$/;
const IDENTITY_KEYS = /^(url|label|sha256|bytes|siteSha256|slug)$/;

const ISSUES: Partial<Record<Why, number>> = { STATE_FACTS: 827, STATE_CLICKABLES: 822, STATE_COUNTS: 828, STATE_RESIZE: 828, OVERLAYS: 828, STATE_FOCUS: 829, NARROW_FOCUS: 829, NARROW_NAMES: 829, NON_TEXT_CONTRAST: 829, BLOCKERS: 830 };

/** A first reason for a path the list does not have yet, from where it is. */
export function guess(entry: Missing): Why {
  const { path, kind } = entry;
  const [file = "", fields = ""] = path.split(":");
  const keys = fields.replace(/\{.*\}$/, "").split(/\.|\[\]/).filter(Boolean);
  const last = keys.at(-1) ?? "";
  if (/engines(-light|-dark)?\.json$/.test(file)) return "ENGINE_META";
  if (file === "site-states/*/facts.json" && keys[0] === "clickables") return "STATE_CLICKABLES";
  if (file === "site-states/*/facts.json" && keys[0] === "counts") return "STATE_COUNTS";
  if (/^site-states\/\*\/(reflow|zoom200)\.json$/.test(file)) return "STATE_RESIZE";
  if (/overlays(-narrow)?\.json$/.test(file)) return "OVERLAYS";
  if (file === "states.json" && keys[0] === "blockers") return "BLOCKERS";
  if (file === "site-states/*/tabwalk.json") return "STATE_FOCUS";
  if (file === "pages/*/probes/tabwalk-narrow.json") return "NARROW_FOCUS";
  if (/probes\/(named-narrow|smallest)\.json$/.test(file) && (keys[0] === "controls" || keys[0] === "links")) return "NARROW_NAMES";
  if (/^site-states\/\*\/contrast(-dark)?\.json$/.test(file) && (keys[0] === "controls" || keys[0] === "graphics")) return "NON_TEXT_CONTRAST";
  if (file === "contrast.json" && kind === "rows" && /controls|graphics/.test(path)) return "NON_TEXT_CONTRAST";
  if (IDENTITY_KEYS.test(last) && keys.length === 1) return "IDENTITY";
  if (PROBE_KEYS.test(last) && keys.length <= 2) return "PROBE";
  if (kind === "rows") return "ROWS";
  if (file === "site-states/*/facts.json" && !["images", "backgroundImages", "media"].includes(keys[0] ?? "")) return "STATE_FACTS";
  if (keys.some((key) => DETAIL_KEYS.test(key))) return "DETAIL";
  if (kind === "derived") return "DERIVED";
  if (entry.gate) return "GATE";
  return "NOT_JUDGED";
}

/** The key and child under which a path is grouped with its siblings. */
function split(path: string): [string, string] | null {
  if (path.endsWith("}")) return null;
  const parent = parentOf(path);
  if (parent === null) return null;
  const key = parent.includes(":") ? parent : `${parent}:`;
  const rest = path.slice(key.length);
  return [key, rest.startsWith(".") ? rest.slice(1) : rest];
}

/** The new list from what the runs miss, keeping the reasons of the old one. */
export function rebuild(old: Record<string, NotInDossier>, uses: EvidenceUse[], umbrella: number | undefined, arrivesSomewhere: (path: string) => boolean = () => false): Record<string, NotInDossier> {
  const known = new Map<string, NotInDossier>();
  for (const [key, entry] of Object.entries(old)) for (const path of entryPaths(key, entry)) known.set(path, { why: entry.why, ...(entry.issue ? { issue: entry.issue } : {}), ...(entry.note ? { note: entry.note } : {}) });
  const flat = new Map<string, NotInDossier>();
  for (const use of uses) {
    for (const entry of use.all) {
      if (flat.has(entry.path)) continue;
      const before = known.get(entry.path);
      // Arriving on another run, it is there when it says something: that is no gap.
      const why = arrivesSomewhere(entry.path) ? "SOMETIMES" : before?.why && before.why !== "SOMETIMES" ? before.why : guess(entry);
      const issue = DELIBERATE.includes(why) ? undefined : (before?.issue ?? ISSUES[why] ?? umbrella);
      flat.set(entry.path, { why, ...(issue ? { issue } : {}), ...(before?.note ? { note: before.note } : {}) });
    }
  }
  // A field that no run wrote stays: the sweep writes it only sometimes.
  for (const [path, entry] of known) if (!flat.has(path) && uses.every((use) => use.notWritten.includes(path))) flat.set(path, entry);
  const groups = new Map<string, { key: string; children: string[]; entry: NotInDossier }>();
  const result: Record<string, NotInDossier> = {};
  for (const [path, entry] of [...flat].sort(([a], [b]) => a.localeCompare(b))) {
    const parts = split(path);
    if (!parts) {
      result[path] = entry;
      continue;
    }
    const id = `${parts[0]}\u0000${entry.why}\u0000${entry.issue ?? ""}\u0000${entry.note ?? ""}`;
    const group = groups.get(id) ?? { key: parts[0], children: [], entry };
    group.children.push(parts[1]);
    groups.set(id, group);
  }
  for (const { key, children, entry } of groups.values()) {
    if (children.length === 1) result[entryPaths(key, { ...entry, children })[0]!] = entry;
    else if (result[key]) for (const child of children) result[entryPaths(key, { ...entry, children: [child] })[0]!] = entry;
    else result[key] = { ...entry, children: children.sort() };
  }
  return Object.fromEntries(Object.entries(result).sort(([a], [b]) => a.localeCompare(b)));
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { write: { type: "boolean", default: false }, umbrella: { type: "string" } } });
  if (positionals.length === 0) throw new Error("noem één of meer runs");
  const old = loadIgnored();
  const uses: EvidenceUse[] = [];
  const arrives: ((path: string) => boolean)[] = [];
  for (const run of positionals) {
    const { written, dossiers, gate } = await readRun(resolve(run));
    const use = compareUse(written, dossiers, gate, old);
    uses.push(use);
    const inDossier = arrival(written, dossiers);
    const missingHere = new Set(use.all.map((entry) => entry.path));
    const rowGroups = new Set(written.rows.map((row) => `${row.list}{${row.group}}`));
    arrives.push((path) => (path.endsWith("}") ? rowGroups.has(path) && !missingHere.has(path) : written.fields.has(path) && inDossier(path) === "delivered"));
    process.stdout.write(`${run}: ${use.written} velden, ${use.unread.length} niet op de lijst, ${use.read.length} op de lijst maar aangekomen, ${use.notWritten.length} op de lijst maar niet geschreven\n`);
    for (const line of evidenceUseNl(use)) process.stdout.write(`  ${line}\n`);
  }
  if (!values.write) return;
  const umbrella = values.umbrella ? Number(values.umbrella) : Object.values(old).find((entry) => entry.why === "NOT_JUDGED")?.issue;
  writeFileSync(IGNORED_FILE, canonicalJson(rebuild(old, uses, umbrella, (path) => arrives.some((check) => check(path)))));
  process.stdout.write(`geschreven: ${fileURLToPath(IGNORED_FILE)}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
