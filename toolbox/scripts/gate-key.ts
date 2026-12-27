#!/usr/bin/env node
/**
 * What does the gate of a finished evaluation (`quick --from`) catch on the testsite, and how much
 * does it report where nothing changed?
 *
 *   node scripts/gate-key.ts <new folder> [--quick]
 *
 * There is no evaluation by agents in this repository, so this script imitates one on the clean twin.
 * On every page type of the fixed site model it does the measurements a judge does, by one rule for
 * every page: the page as a whole, and of every kind of element the first few that were not on an
 * earlier page. Each goes under the criteria it says something about, as passed. The rule does not
 * read the key. An evaluation by agents chooses its places by looking, so what is caught here is no
 * forecast for a real evaluation.
 *
 * Then the gate runs twice: against the clean twin itself, where everything it reports is noise, and
 * against the variant with defects, as if that were the next release. With `--quick` the ordinary
 * `quick` measures the same pages with the clean twin as its baseline. A defect counts as caught when its criterion is
 * reported on one of its pages, as in quick-key.ts.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startFixture } from "../fixtures/serve.ts";
import { quickFrom } from "../src/commands/quick-from.ts";
import { quick } from "../src/commands/quick.ts";
import { toolboxVersion } from "../src/lib/manifest.ts";
import { pagePath } from "../src/lib/quick.ts";
import type { GateEntry, GateSummary } from "../src/lib/replay-gate.ts";
import { Daemon } from "../src/session/daemon.ts";
import { readObservation } from "../src/session/observations.ts";
import { scopeForRun } from "../src/session/safety.ts";

interface Defect {
  id: string;
  criterion: string;
  alsoCriteria?: string[];
  pages: string[];
  state: string;
  class: string;
  document?: string;
}
interface Item {
  ref: number;
  kind: string;
  tag: string;
  role: string | null;
  text: string;
  path: string[];
  region: string | null;
  frame?: number;
  ax?: { role: string; ignored: boolean; properties: Record<string, unknown> } | null;
}

const FIXTURES = fileURLToPath(new URL("../fixtures/", import.meta.url));
const [out, ...flags] = process.argv.slice(2);
if (!out || existsSync(out)) throw new Error("geef een nieuwe map op");
mkdirSync(out, { recursive: true });
const PAGES = (JSON.parse(readFileSync(join(FIXTURES, "sweep", "site.json"), "utf8")) as { pageTypes: { representative: string }[] }).pageTypes.map((type) => type.representative.replace("{origin}", "")).filter((path) => !path.startsWith("/mijn"));
const DISMISS = 'css:[data-keuze="alles"]';
const AT_ONCE = 4;
/** Elements per kind on one page. Together with the measurements of the page itself that comes near to what a real evaluation rests on. */
const PER_KIND = 5;
const fixture = await startFixture({ ports: { defect: 0, clean: 0, thirdParty: 0 }, logFile: join(out, "server.log") });

/** The imitated evaluation: per page the whole-page measurements, then every element once, then what a click or a value does. */
async function imitate(run: string): Promise<number> {
  const site = fixture.origins.clean;
  mkdirSync(run);
  writeFileSync(join(run, "inventory.json"), JSON.stringify({ baseUrl: `${site}/`, origin: site, pages: PAGES.map((path) => ({ url: `${site}${path}` })) }));
  writeFileSync(join(run, "sample.json"), JSON.stringify({ items: PAGES.map((path) => ({ url: `${site}${path}` })) }));
  writeFileSync(join(run, "manifest.json"), JSON.stringify({ steps: [], navigationDelayMs: 100 }));
  const daemon = await Daemon.create(run, await scopeForRun(run, {}), { navigationDelayMs: 0, secondBrowsers: false });
  const evidence = new Map<string, string[]>();
  const seen = new Set<string>();
  const work = [...PAGES];
  const judge = async (session: string): Promise<void> => {
    await daemon.handle({ op: "start", session, limits: { maxCommands: 5000, maxMinutes: 120 } });
    const call = async (command: string, args: string[] = [], options: Record<string, string | boolean> = {}): Promise<string | null> => {
      const answer = await daemon.handle({ op: "command", session, command, args, options });
      return answer.ok ? String(answer.print.id) : null;
    };
    const measure = async (criteria: string[], command: string, args: string[] = [], options: Record<string, string | boolean> = {}): Promise<void> => {
      const id = await call(command, args, options);
      if (id) for (const criterion of criteria) evidence.set(criterion, [...(evidence.get(criterion) ?? []), id]);
    };
    for (let path = work.shift(); path !== undefined; path = work.shift()) {
      const fresh = async (): Promise<void> => {
        await call("open", [`${site}${path}`]);
        // The testsite remembers the choice for the rest of a visit, and every open is a new visit.
        if (!(await call("click", [DISMISS]))) throw new Error(`de cookiemelding op ${path} ging niet dicht`);
      };
      await fresh();
      const looked = await call("look", [], { full: true, max: "200" });
      if (!looked) continue;
      for (const criterion of ["1.1.1", "1.3.1", "4.1.2"]) evidence.set(criterion, [...(evidence.get(criterion) ?? []), looked]);
      const items = ((await readObservation(run, looked)).result as { items: Item[] }).items.filter((item) => item.frame === undefined);
      const taken = new Map<string, number>();
      const isNew = (item: Item, what: string): boolean => {
        const count = taken.get(what) ?? 0;
        if (count === PER_KIND) return false;
        const key = `${what}\n${item.path.join(" >>> ")}\n${item.text}`;
        // What stands in the header, the menu and the footer is the same on every page: a judge measures it once.
        const place = item.region && /header|banner|nav|footer|contentinfo|search/.test(item.region) ? key : `${path}\n${key}`;
        if (seen.has(place)) return false;
        seen.add(place);
        taken.set(what, count + 1);
        return true;
      };
      await measure(["3.1.1", "3.1.2"], "lang");
      await measure(["1.4.2"], "media");
      await measure(["1.3.2", "2.4.3"], "order");
      await measure(["1.4.3", "4.1.2", "2.4.4", "1.3.1"], "rules");
      for (const item of items) {
        const at = [String(item.ref)];
        if (item.kind === "control" && isNew(item, "control")) {
          const field = ["input", "select", "textarea"].includes(item.tag);
          await measure(["4.1.2", ...(item.tag === "a" ? ["2.4.4"] : []), ...(field ? ["3.3.2", "1.3.1"] : [])], "name", at);
          await measure(["2.5.8"], "target", at);
          await measure(["1.4.3", "1.4.11"], "contrast", at);
          await measure(["2.4.7", "1.4.11"], "focus", at);
        }
        if (item.kind === "heading" && isNew(item, "heading")) {
          await measure(["1.3.1", "2.4.6"], "name", at);
          await measure(["1.4.3"], "contrast", at);
        }
        if (item.kind === "image" && isNew(item, "image")) await measure(["1.1.1"], "name", at);
      }
      await fresh();
      await measure(["2.1.1", "2.1.2", "2.4.3", "2.4.7", "2.4.11", "3.2.1"], "taborder");
      await fresh();
      await measure(["1.4.10"], "reflow");
      await measure(["1.4.4"], "zoom");
      await measure(["1.4.12"], "spacing");
      // A button that is not in a form, and whatever says it opens something, is pressed on a fresh page.
      for (const item of items.filter((entry) => entry.kind === "control" && (entry.tag === "button" || entry.ax?.properties.expanded !== undefined || entry.tag === "summary") && isNew(entry, "press"))) {
        await fresh();
        await measure(["2.1.1", "4.1.2", "4.1.3"], "click", [`css:${item.path[0]}`]);
      }
      for (const item of items.filter((entry) => ["input", "textarea"].includes(entry.tag) && ["textbox", "searchbox"].includes(entry.ax?.role ?? "") && isNew(entry, "fill"))) {
        await fresh();
        await measure(["3.2.2", "3.3.1"], "type", [`css:${item.path[0]}`, "invalid-email"]);
      }
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, (_, index) => judge(`j-${index + 1}`)));
  await daemon.close();
  const criteria = [...evidence].map(([id, refs]) => ({ id, outcome: "passed", observations: [{ evidence: refs }], findings: [] }));
  writeFileSync(join(run, "evaluation.json"), JSON.stringify({ evaluatedAt: new Date().toISOString(), toolchain: { toolbox: { version: toolboxVersion() } }, criteria }));
  return new Set([...evidence.values()].flat()).size;
}

const seconds = async <T>(work: () => Promise<T>): Promise<[T, number]> => {
  const started = Date.now();
  return [await work(), Math.round((Date.now() - started) / 1000)];
};
const quiet = (): void => undefined;
const lines: string[] = [];
const say = (line: string): void => {
  lines.push(line);
  process.stdout.write(`${line}\n`);
};

try {
  const evaluation = join(out, "onderzoek");
  const [cited, took] = await seconds(() => imitate(evaluation));
  say(`Nagebootst onderzoek op de schone tweeling: ${PAGES.length} pagina's, ${cited} waarnemingen, ${took} s.`);
  const counted = (summary: GateSummary, time: number): string => `${summary.counts.measured} metingen in ${time} s: ${summary.counts.same} gelijk, ${summary.counts.different} anders, ${summary.counts.unmeasurable} niet meer te meten, ${summary.counts.stops} houden tegen, ${summary.entries.filter((entry) => entry.unstable).length} niet bevestigd`;
  const [clean, cleanTime] = await seconds(() => quickFrom({ from: evaluation, run: join(out, "poort-schoon"), atOnce: AT_ONCE, say: quiet }));
  say(`Poort op dezelfde site, alles hieronder is ruis: ${counted(clean, cleanTime)}.`);
  const [broken, brokenTime] = await seconds(() => quickFrom({ from: evaluation, run: join(out, "poort-gebreken"), url: `${fixture.origins.defect}/`, atOnce: AT_ONCE, say: quiet }));
  say(`Poort op de variant met gebreken: ${counted(broken, brokenTime)}.`);

  const defects = (JSON.parse(readFileSync(join(FIXTURES, "key.json"), "utf8")) as { defects: Defect[] }).defects;
  type Reported = Map<string, Set<string>>;
  const reportedBy = (entries: readonly GateEntry[]): Reported => {
    const found: Reported = new Map();
    for (const entry of entries) for (const criterion of entry.criteria) found.set(entry.path, (found.get(entry.path) ?? new Set()).add(criterion.id));
    return found;
  };
  const pagesOf = (defect: Defect): string[] => (defect.document ? [] : defect.pages.includes("*") ? PAGES : defect.pages.filter((path) => PAGES.includes(path)));
  // A part on every page was measured on one of them, so a defect on "*" is caught when any page reports it.
  const caught = (reported: Reported): Set<string> => new Set(defects.filter((defect) => pagesOf(defect).some((path) => reported.get(path)?.has(defect.criterion))).map((defect) => defect.id));
  const sure = broken.entries.filter((entry) => !entry.unstable);
  const worse = caught(reportedBy(sure.filter((entry) => entry.stops && entry.status === "different")));
  const stops = caught(reportedBy(sure.filter((entry) => entry.stops)));
  const strict = caught(reportedBy(sure.filter((entry) => entry.stops || entry.status === "different")));
  const reach = defects.filter((defect) => pagesOf(defect).length > 0).length;
  say(`Van ${defects.length} gebreken, ${reach} op een gemeten pagina: ${worse.size} als slechter gemeld, ${stops.size} met ook wat niet meer te meten is (standaard), ${strict.size} met elk verschil (--strict).`);
  if (flags.includes("--quick")) {
    const urls = (key: "clean" | "defect"): string => {
      const file = join(out, `${key}.txt`);
      writeFileSync(file, PAGES.map((path) => `${fixture.origins[key]}${path}\n`).join(""));
      return file;
    };
    const run = (key: "clean" | "defect", baseline?: string) => quick({ url: `${fixture.origins[key]}/`, run: join(out, `quick-${key}`), maxPages: PAGES.length, urlsFile: urls(key), baseline, dismiss: [DISMISS.slice(4)], say: quiet });
    await run("clean");
    const [{ comparison }, time] = await seconds(() => run("defect", join(out, "quick-clean", "quick", "summary.json")));
    const found: Reported = new Map();
    for (const change of comparison!.worse) found.set(change.path, (found.get(change.path) ?? new Set()).add(change.criterion));
    const byQuick = caught(found);
    say(`Gewoon quick op dezelfde pagina's, in ${time} s: ${byQuick.size}. Samen met de poort: ${new Set([...byQuick, ...stops]).size}. Alleen de poort: ${[...stops].filter((id) => !byQuick.has(id)).join(", ") || "geen"}. Alleen quick: ${[...byQuick].filter((id) => !stops.has(id)).join(", ") || "geen"}.`);
  }
  say(`Gemist door de poort: ${defects.filter((defect) => pagesOf(defect).length > 0 && !stops.has(defect.id)).map((defect) => defect.id).join(", ")}.`);
  say(`Verstuurd naar de sites: ${fixture.writes().length}.`);
} finally {
  await fixture.close();
  writeFileSync(join(out, "uitkomst.txt"), `${lines.join("\n")}\n`);
}
