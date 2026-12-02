import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { canonicalJson } from "../src/lib/canonical.ts";
import { PAGE_PROBES, STATE_FILES, STATE_FILES_LOADED } from "../src/lib/evidence-files.ts";
import { NOT_IN_DOSSIER } from "../src/lib/evidence-ignored.ts";
import { compareUse, evidenceFile, evidenceUse, evidenceUseNl, fieldPaths, keyName, PATH_DEPTH, ReadRecorder, within } from "../src/lib/evidence-use.ts";
import type { RunData } from "../src/lib/rundata.ts";

test("evidence files are named without the directory of their page, state or document; bookkeeping is no evidence", () => {
  assert.equal(evidenceFile("pages/home-1234abcd/facts.json"), "pages/*/facts.json");
  assert.equal(evidenceFile("pages/home-1234abcd/probes/tabwalk.json"), "pages/*/probes/tabwalk.json");
  assert.equal(evidenceFile("site-states/menu-open/tabwalk.json"), "site-states/*/tabwalk.json");
  assert.equal(evidenceFile("documents/plan-pdf-1/facts.json"), "documents/*/facts.json");
  assert.equal(evidenceFile("states.json"), "states.json");
  assert.equal(evidenceFile("pages/home-1234abcd/sweep.stamp.json"), null);
  assert.equal(evidenceFile("site-states/menu-open/pictures/1.json"), null);
  assert.equal(evidenceFile("inventory.json"), null);
  assert.equal(evidenceFile("pages/home-1234abcd/aria.yaml"), null);
});

test("a key that is data becomes *, lists become [], and paths stop at the depth limit", () => {
  assert.equal(keyName("focusPixelShare"), "focusPixelShare");
  assert.equal(keyName("axe-core"), "axe-core");
  assert.equal(keyName("H1"), "*");
  assert.equal(keyName("https://site.nl/"), "*");
  const deep = { a: { b: { c: { d: { e: 1 } } } } };
  const paths = [...fieldPaths("f.json", { stops: [{ box: { x: 1 } }, { visible: true }], empty: [], tags: { H1: 2, P: 3 }, ...deep })];
  assert.deepEqual(paths.sort(), ["f.json", "f.json:a", "f.json:a.b", "f.json:a.b.c", "f.json:a.b.c.d", "f.json:empty", "f.json:stops", "f.json:stops[].box", "f.json:stops[].box.x", "f.json:stops[].visible", "f.json:tags", "f.json:tags.*"]);
  assert.equal(PATH_DEPTH, 4);
  assert.deepEqual([...fieldPaths("r.json", [{ url: "x" }])].sort(), ["r.json", "r.json:[].url"]);
});

test("the recorder notes what is read after loading, not what loading picked", () => {
  const recorder = new ReadRecorder();
  const facts = recorder.wrap({ links: [{ name: "a", box: { x: 1 } }], hosts: ["a.nl"], counts: { forms: 1 }, url: "u" }, "facts.json:") as { links: { name: string; box: { x: number } }[]; hosts: string[]; counts: Record<string, number>; url: string };
  // As rundata does: a part taken out while nothing is noted.
  const hosts = facts.hosts;
  const reads = new Set<string>();
  recorder.reads = reads;
  assert.equal(facts.links.map((link) => link.name).join(), "a");
  assert.equal(hosts.includes("a.nl"), true, "a list of strings counts as read when anything of it is read");
  assert.equal("forms" in facts.counts, true);
  assert.equal(Array.isArray(facts.links), true);
  assert.equal(facts.links, facts.links, "the same value read twice is the same object, so comparisons and sets keep working");
  assert.deepEqual([...reads].sort(), ["facts.json", "facts.json:counts", "facts.json:counts.forms", "facts.json:hosts", "facts.json:links", "facts.json:links[].name"]);
  // Written out whole, as a dossier is: every field in it is read.
  canonicalJson({ evidence: facts });
  assert.ok(reads.has("facts.json:links[].box.x") && reads.has("facts.json:url"));
});

test("the comparison names the outermost unread field, honours the list, and says which entries are done", () => {
  const written = new Set(["s.json", "s.json:stops", "s.json:stops[].focus", "s.json:stops[].box", "s.json:stops[].box.x", "s.json:outcome", "g.json", "g.json:hosts", "r.json", "r.json:done", "n.json", "n.json:x"]);
  const reads = { dossiers: new Set(["s.json", "s.json:stops", "s.json:outcome", "r.json", "r.json:done"]), gate: new Set(["g.json", "g.json:hosts"]) };
  const list = { "s.json:stops[].box": { reason: "detail" }, "r.json:done": { reason: "fixed by now", issue: 1 }, "gone.json": { reason: "not written" } };
  const use = compareUse(written, reads, list);
  assert.deepEqual(use.unread, [
    { path: "g.json", gate: true },
    { path: "n.json", gate: false },
    { path: "s.json:stops[].focus", gate: false },
  ]);
  assert.deepEqual(use.read.map((entry) => entry.path), ["r.json:done"]);
  assert.deepEqual(use.notWritten, ["gone.json"]);
  assert.ok(within("s.json:stops[].box.x", "s.json:stops[].box") && within("s.json:stops", "s.json") && !within("s.json:stopsAll", "s.json:stops"));
  assert.match(evidenceUseNl(use).join("\n"), /g\.json: geschreven, maar geen dossier leest het \(alleen de poort\)/);
  assert.match(evidenceUseNl(use).join("\n"), /r\.json:done: staat op de lijst \(#1\), maar een dossier leest het nu helemaal/);
});

/** A run as collect and the sweep of the site model leave it, as small as loadRun takes it. */
function smallRun(): string {
  const run = mkdtempSync(join(tmpdir(), "loep-evidence-use-"));
  const write = (path: string, value: unknown): void => {
    mkdirSync(dirname(join(run, path)), { recursive: true });
    writeFileSync(join(run, path), canonicalJson(value));
  };
  write("inventory.json", { baseUrl: "https://site.nl/", pages: [], totals: {} });
  write("sample.json", { method: "fixed-list", note: "", items: [{ id: "P1", url: "https://site.nl/", slug: "home", kind: "page", reason: "test", aliases: [] }] });
  write("pages/home/facts.json", { url: "https://site.nl/", title: "Home", links: [{ name: "Contact", box: { x: 1 } }] });
  write("pages/home/engines-light.json", { results: [] });
  write("pages/home/engines-dark.json", { results: [] });
  for (const name of ["tabwalk", "reflow", "zoom200", "portrait", "textspacing", "targetsize", "skiplink", "motion", "scrollregions"]) write(`pages/home/probes/${name}.json`, { measured: true });
  write("pages/home/sweep.stamp.json", { key: "k" });
  write("site-states.json", { states: [{ id: "menu", reached: true, files: { engines: "site-states/menu/engines.json", contrast: "site-states/menu/contrast.json", tabwalk: "site-states/menu/tabwalk.json", reflow: "site-states/menu/reflow.json" } }] });
  write("site-states/menu/engines.json", { results: [] });
  write("site-states/menu/contrast.json", { measurements: [] });
  write("site-states/menu/tabwalk.json", { outcome: "end", stops: [{ focusPixelShare: 0.2, text: "Menu" }] });
  write("site-states/menu/reflow.json", { horizontalScroll: true });
  return run;
}

test("on a run: a whole file nobody loads, a field nobody reads, and what loading took out but no reader used", async () => {
  const run = smallRun();
  try {
    const readers = {
      dossiers: (data: RunData): void => {
        canonicalJson({ title: data.pages[0]!.facts.title, links: data.pages[0]!.facts.links.map((link) => link.name), stops: data.stateEvidence!.menu!.tabwalk!.stops.map((stop) => stop.text) });
        for (const name of ["tabwalk", "reflow", "zoom200", "portrait", "textspacing", "targets", "skiplink", "motion", "scrollRegions"] as const) canonicalJson(data.pages[0]![name]);
        canonicalJson([data.pages[0]!.engines, data.stateEvidence!.menu!.engines, data.stateEvidence!.menu!.contrast, data.siteStates]);
      },
      gate: (data: RunData): void => void data.stateEvidence!.menu!.tabwalk!.outcome,
    };
    const use = await evidenceUse(run, readers, { "site-states/*/reflow.json": { reason: "read by nothing", issue: 828 } });
    assert.deepEqual(use.unread, [
      { path: "pages/*/facts.json:links[].box", gate: false },
      { path: "pages/*/facts.json:url", gate: false },
      { path: "site-states/*/tabwalk.json:outcome", gate: true },
      { path: "site-states/*/tabwalk.json:stops[].focusPixelShare", gate: false },
    ]);
    assert.deepEqual(use.read, []);
    // Without the entry the file that rundata does not load is named whole.
    const bare = await evidenceUse(run, readers, {});
    assert.ok(bare.unread.some((entry) => entry.path === "site-states/*/reflow.json"));
    // The run is left as it was, and reading it again outside the check gives plain values.
    const { loadRun } = await import("../src/lib/rundata.ts");
    assert.equal(JSON.stringify((await loadRun(run)).pages[0]!.facts.links), JSON.stringify([{ box: { x: 1 }, name: "Contact" }]));
  } finally {
    rmSync(run, { recursive: true, force: true });
  }
});

test("every file a page or state writes has a place in the tables, and the writers take their names from them", () => {
  const names = Object.values(STATE_FILES).map((entry) => entry.file);
  assert.equal(new Set(names).size, names.length, "two keys of a state write the same file");
  for (const [key, loadedAs] of STATE_FILES_LOADED) assert.equal(key, loadedAs, `site-states.json lists ${key}; the state evidence calls it ${loadedAs}, which the loop in rundata assumes is the same`);
  for (const [name, entry] of [...Object.entries(PAGE_PROBES), ...Object.entries(STATE_FILES).map(([key, value]) => [key, value.use] as const)]) {
    if ("notLoaded" in entry) assert.ok(entry.notLoaded.length > 10, `${name}: say why it is not loaded`);
  }
  // A probe written with a name of its own, past the table, would not need an entry.
  const collect = readFileSync(new URL("../src/commands/collect.ts", import.meta.url), "utf8");
  assert.deepEqual(collect.match(/"probes", "[\w-]+\.json"|"probes", `[^`]*\.json`/g) ?? [], []);
  const sweep = readFileSync(new URL("../src/commands/modelsweep.ts", import.meta.url), "utf8");
  assert.deepEqual(sweep.match(/file\("\w+", "/g) ?? [], []);
});

test("every entry of the list says why, and names an issue as a number", () => {
  for (const [path, entry] of Object.entries(NOT_IN_DOSSIER)) {
    assert.ok(evidenceFile(path.split(":")[0]!.replaceAll("*", "x")), `${path}: not an evidence file`);
    assert.ok(entry.reason.length > 10, `${path}: say why`);
    if (entry.issue !== undefined) assert.ok(Number.isInteger(entry.issue) && entry.issue > 0, `${path}: issue`);
  }
});

/** The check on runs of a real sweep, when there are any: LOEP_EVIDENCE_RUNS names run directories, separated by commas. */
test("on the runs named in LOEP_EVIDENCE_RUNS, every field written reaches a dossier or the list", { skip: !process.env.LOEP_EVIDENCE_RUNS, timeout: 600_000 }, async () => {
  for (const run of process.env.LOEP_EVIDENCE_RUNS!.split(",")) {
    const use = await evidenceUse(run);
    assert.deepEqual(evidenceUseNl({ ...use, read: [] }), [], run);
  }
});
