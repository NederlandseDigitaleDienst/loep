import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { canonicalJson } from "../src/lib/canonical.ts";
import { bookkeeping, DOCUMENT_FILES, PAGE_FILES, PAGE_PROBES, PAGE_PROBES_LOADED, RUN_FILES, STATE_FILES, STATE_FILES_LOADED } from "../src/lib/evidence-files.ts";
import { DELIBERATE, loadIgnored, WHY, type NotInDossier } from "../src/lib/evidence-ignored.ts";
import { addFields, addOutput, arrival, compareUse, delivered, distinctive, emptyWritten, entryPaths, evidenceFile, evidenceFilesIn, evidenceUse, evidenceUseNl, keyName, parentOf, PATH_DEPTH, readEverywhere, ReadRecorder, unreadFails, type Reading } from "../src/lib/evidence-use.ts";
import type { RunData } from "../src/lib/rundata.ts";
import { rebuild } from "../scripts/evidence-list.ts";

const reading = (): Reading => ({ touched: new Set(), serialized: new Set(), touchedRows: new WeakSet(), rows: new WeakSet(), strings: new Set(), text: "", numbers: new Set() });

test("every JSON file of a run is evidence unless the bookkeeping list names it, so a new file is followed", () => {
  const run = mkdtempSync(join(tmpdir(), "loep-evidence-files-"));
  try {
    const files = {
      "pages/home-1/facts.json": "pages/*/facts.json",
      "pages/home-1/probes/tabwalk.json": "pages/*/probes/tabwalk.json",
      "pages/home-1/sweep.stamp.json": null,
      "site-states/menu/tabwalk.json": "site-states/*/tabwalk.json",
      "site-states/menu/pictures/p1.json": "site-states/*/pictures/p1.json",
      "documents/plan-1/facts.json": "documents/*/facts.json",
      "documents/blocked.json": "documents/blocked.json",
      "states.json": "states.json",
      "contrast.json": "contrast.json",
      "site-states.json": "site-states.json",
      "something-new.json": "something-new.json",
      "inventory.json": null,
      "sample.json": null,
      "manifest.json": null,
      "session-watch.json": null,
      "login-session.json": null,
      "secrets.json": null,
      "gate.json": null,
      "recipes/component-menu.json": null,
      "tasks/1.1.1/dossier.json": null,
      "verdicts/1.1.1/final.json": null,
      "observations/s1/0001.json": null,
      "rondgang/start.json": null,
      "gate/answers.json": null,
      "besluiten/index.json": null,
      "contrast.stamp.json": null,
    } satisfies Record<string, string | null>;
    for (const path of Object.keys(files)) {
      mkdirSync(dirname(join(run, path)), { recursive: true });
      writeFileSync(join(run, path), "{}");
    }
    const found = new Map(evidenceFilesIn(run).map(([name, path]) => [relative(run, path), name]));
    for (const [path, name] of Object.entries(files)) assert.equal(found.get(path) ?? null, name, path);
    // Every file of the run has been decided: evidence or bookkeeping with a reason.
    const all = (dir: string): string[] => readdirSync(dir).flatMap((entry) => (statSync(join(dir, entry)).isDirectory() ? all(join(dir, entry)) : [relative(run, join(dir, entry))]));
    for (const path of all(run)) assert.ok(found.has(path) !== (bookkeeping(path) !== null), `${path}: evidence or bookkeeping, not both or neither`);
  } finally {
    rmSync(run, { recursive: true, force: true });
  }
});

test("a key that is data becomes *, lists become [], paths stop at the depth limit, and each field knows its parent", () => {
  assert.equal(keyName("focusPixelShare"), "focusPixelShare");
  assert.equal(keyName("axe-core"), "axe-core");
  assert.equal(keyName("H1"), "*");
  assert.equal(evidenceFile("pages/home-1234abcd/probes/tabwalk.json"), "pages/*/probes/tabwalk.json");
  const written = addFields("f.json", { stops: [{ box: { x: 1 } }, { visible: true }], tags: { H1: 2 }, a: { b: { c: { d: { e: "deep value" } } } } });
  assert.deepEqual([...written.fields.keys()].sort(), ["f.json", "f.json:a", "f.json:a.b", "f.json:a.b.c", "f.json:a.b.c.d", "f.json:stops", "f.json:stops[].box", "f.json:stops[].box.x", "f.json:stops[].visible", "f.json:tags", "f.json:tags.*"]);
  assert.equal(PATH_DEPTH, 4);
  assert.deepEqual(written.fields.get("f.json:a.b.c.d")!.values, ["deep value"], "what lies below the depth limit counts for the field at the limit");
  assert.equal(parentOf("f.json:stops[].box.x"), "f.json:stops[].box");
  assert.equal(parentOf("f.json:stops[].box"), "f.json:stops");
  assert.equal(parentOf("f.json:stops"), "f.json");
  assert.equal(parentOf("r.json:[].url"), "r.json");
  assert.equal(parentOf("f.json"), null);
});

test("a value is recognised when it is distinctive, also cut short or rounded", () => {
  assert.ok(distinctive("Contact") && !distinctive("ok") && distinctive(4.537) && !distinctive(320) && !distinctive(0.5) && !distinctive(true));
  const out = reading();
  addOutput(out, JSON.stringify({ text: "De knop Verstuur aanvraag nu heeft geen naam", ratio: 4.54 }));
  assert.ok(delivered(out, "Verstuur aanvraag nu"));
  assert.ok(delivered(out, 4.537));
  assert.ok(!delivered(out, 4.61));
  assert.ok(!delivered(out, "Niet in het dossier"));
});

test("the recorder notes nothing while loading, then what is touched apart from what is written out", () => {
  const recorder = new ReadRecorder();
  const raw = { links: [{ name: "a", box: { x: 1 } }], hosts: ["a.nl"], counts: { forms: 1 }, url: "u" };
  const facts = recorder.wrap(raw, "facts.json:") as typeof raw;
  const hosts = facts.hosts;
  const touched = { paths: new Set<string>(), rows: new WeakSet<object>() };
  recorder.into = touched;
  assert.equal(facts.links.map((link) => link.name).join(), "a");
  assert.equal(hosts.includes("a.nl"), true, "a list that rundata took out counts as read when anything of it is read");
  assert.equal("forms" in facts.counts, true);
  assert.equal(facts.links, facts.links, "the same value read twice is the same object");
  assert.deepEqual([...touched.paths].sort(), ["facts.json", "facts.json:counts", "facts.json:counts.forms", "facts.json:hosts", "facts.json:links", "facts.json:links[].name"]);
  assert.ok(touched.rows.has(raw.links[0]!));
  const serialized = { paths: new Set<string>(), rows: new WeakSet<object>() };
  recorder.into = serialized;
  canonicalJson({ evidence: facts });
  assert.ok(serialized.paths.has("facts.json:links[].box.x") && serialized.paths.has("facts.json:url"));
});

test("read and not in a dossier is derived; in a dossier only when the reader read it; rows that never arrive for one window are named", () => {
  const written = emptyWritten();
  const rows = [
    { width: undefined, scheme: "light", controls: [{ where: "nav > button.menu", fill: 1.73 }] },
    { width: 320, scheme: "light", controls: [{ where: "nav > button.menu", fill: 1.73 }] },
  ];
  addFields("c.json", rows, written);
  addFields("s.json", { stops: [{ text: "Menu openen", focusPixelShare: 0.0123 }], copied: "Een tekst die elders staat" }, written);
  const dossiers = reading();
  dossiers.touched = new Set(["c.json", "c.json:[].controls", "c.json:[].controls[].where", "c.json:[].controls[].fill", "s.json", "s.json:stops", "s.json:stops[].text", "s.json:stops[].focusPixelShare"]);
  dossiers.touchedRows.add(rows[0]!.controls[0]!);
  addOutput(dossiers, JSON.stringify({ rows: [{ where: "nav > button.menu", fill: 1.73, text: "Menu openen", other: "Een tekst die elders staat" }] }));
  const of = arrival(written, dossiers);
  assert.equal(of("s.json:stops[].text"), "delivered");
  assert.equal(of("s.json:stops[].focusPixelShare"), "derived");
  assert.equal(of("s.json:copied"), "unread", "the same text elsewhere in a dossier does not make a field nobody read arrive");
  const use = compareUse(written, dossiers, reading(), {});
  assert.deepEqual(
    use.unread.map((entry) => `${entry.kind} ${entry.path}`),
    ["unread c.json:[].scheme", "unread c.json:[].width", 'rows c.json:[].controls{scheme="light",width=320}', "unread s.json:copied", "derived s.json:stops[].focusPixelShare"].sort((a, b) => a.split(" ")[1]!.localeCompare(b.split(" ")[1]!)),
  );
});

test("the list covers a path exactly or through its named children; a child it does not name is not covered", () => {
  const written = addFields("s.json", { stops: [{ text: "Menu openen", outline: "2px solid", focusContrastRatio: 2.53 }] });
  const dossiers = reading();
  dossiers.touched = new Set(["s.json", "s.json:stops", "s.json:stops[].text"]);
  addOutput(dossiers, JSON.stringify(["Menu openen"]));
  const list: Record<string, NotInDossier> = { "s.json:stops": { why: "DETAIL", issue: 1, children: ["[].outline"] }, "s.json:gone": { why: "NOT_JUDGED", issue: 1 } };
  assert.deepEqual(entryPaths("s.json:stops", list["s.json:stops"]!), ["s.json:stops[].outline"]);
  const use = compareUse(written, dossiers, reading(), list);
  assert.deepEqual(use.unread.map((entry) => entry.path), ["s.json:stops[].focusContrastRatio"]);
  assert.deepEqual(use.notWritten, ["s.json:gone"]);
  // Delivered now: the line can go, and with two variants that both deliver it, it has to.
  const now = reading();
  now.touched = new Set(["s.json", "s.json:stops", "s.json:stops[].text", "s.json:stops[].outline", "s.json:stops[].focusContrastRatio"]);
  addOutput(now, JSON.stringify(["Menu openen", "2px solid", 2.53]));
  const fixed = compareUse(written, now, reading(), list);
  assert.deepEqual(fixed.read.map((entry) => entry.path), ["s.json:stops[].outline"]);
  assert.match(evidenceUseNl(fixed).join("\n"), /s\.json:stops\[\]\.outline: staat op de lijst \(#1\), maar bereikt nu een dossier/);
  assert.deepEqual(readEverywhere([fixed, fixed]), ["s.json:stops[].outline"]);
  assert.deepEqual(readEverywhere([fixed, use]), []);
  assert.deepEqual(readEverywhere([fixed]), [], "one variant alone cannot tell");
});

test("a run of a few pages names what does not arrive but never fails on it, and does not count for a line that arrives everywhere", () => {
  const missingOne = { path: "s.json:stops[].indicatorRatio", kind: "unread" as const, gate: false };
  // Only the full runs fail: a field that is only written when it says something comes and goes on a few pages.
  assert.equal(unreadFails([{ unread: [] }, { unread: [missingOne], partial: true }]), false);
  assert.equal(unreadFails([{ unread: [missingOne] }, { unread: [], partial: true }]), true);
  const arrives = { read: [{ path: "s.json:stops[].outline", entry: { why: "NOT_JUDGED" as const, issue: 1 } }], notWritten: [] };
  const absent = { read: [], notWritten: ["s.json:stops[].outline"] };
  const writtenNotArriving = { read: [], notWritten: [] };
  // Two full runs that deliver it: the line has to go, whatever a partial run did with it.
  assert.deepEqual(readEverywhere([arrives, arrives, { ...writtenNotArriving, partial: true }]), ["s.json:stops[].outline"]);
  assert.deepEqual(readEverywhere([arrives, arrives, { ...absent, partial: true }]), ["s.json:stops[].outline"]);
  // A full run that writes it without delivering keeps the line; a partial run that delivers it cannot make up for one full run.
  assert.deepEqual(readEverywhere([arrives, writtenNotArriving, { ...arrives, partial: true }]), []);
  assert.deepEqual(readEverywhere([arrives, { ...arrives, partial: true }]), [], "one full run alone cannot tell");
});

test("a SOMETIMES line never has to go for arriving on every full run: whether it arrives depends on what the run found", () => {
  // Both variants of one queue run happened to deliver it; the next run of the same variant may not, so the queue would flip.
  const sometimes = { read: [{ path: "p.json:controls[].path", entry: { why: "SOMETIMES" as const } }], notWritten: [] };
  assert.deepEqual(readEverywhere([sometimes, sometimes]), []);
  assert.match(evidenceUseNl({ ...sometimes, unread: [] }).join("\n"), /p\.json:controls\[\]\.path: staat op de lijst, maar bereikt nu een dossier/, "the report of one run still names it");
});

test("the list is rebuilt from what runs miss: kept reasons, guesses for new paths, groups with children", () => {
  const written = addFields("site-states/*/tabwalk.json", { stops: [{ outline: "2px solid", inViewport: true }], outcome: "end" });
  const old = { "site-states/*/tabwalk.json": { why: "NOT_JUDGED", issue: 9 }, "x.json:sometimes": { why: "GATE", issue: 9 } } satisfies Record<string, NotInDossier>;
  const use = compareUse(written, reading(), reading(), old);
  assert.deepEqual(rebuild(old, [use], 854), { "site-states/*/tabwalk.json": { why: "NOT_JUDGED", issue: 9 }, "x.json:sometimes": { why: "GATE", issue: 9 } });
  const partly = reading();
  partly.touched = new Set(["site-states/*/tabwalk.json", "site-states/*/tabwalk.json:outcome", "site-states/*/tabwalk.json:stops"]);
  const narrower = rebuild(old, [compareUse(written, partly, reading(), old)], 854);
  // Read, but nothing of it arrives: the list as a whole is the gap.
  assert.deepEqual(narrower["site-states/*/tabwalk.json:stops"], { why: "STATE_FOCUS", issue: 829 });
  const someArrive = reading();
  someArrive.touched = new Set([...partly.touched, "site-states/*/tabwalk.json:stops[].inViewport"]);
  const children = rebuild(old, [compareUse(written, someArrive, reading(), old)], 854);
  assert.deepEqual(children["site-states/*/tabwalk.json:stops[].outline"], { why: "STATE_FOCUS", issue: 829 });
  assert.equal(narrower["site-states/*/tabwalk.json"], undefined);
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
  write("pages/home/facts.json", { url: "https://site.nl/", title: "Gemeente Home", links: [{ name: "Contact opnemen", box: { x: 1 } }] });
  write("pages/home/engines-light.json", { results: [] });
  write("pages/home/engines-dark.json", { results: [] });
  for (const { probe, required } of PAGE_PROBES_LOADED) if (required) write(`pages/home/${PAGE_PROBES[probe].file}`, { measured: true });
  write("pages/home/sweep.stamp.json", { key: "k" });
  write("site-states.json", { states: [{ id: "menu", reached: true, files: { engines: "site-states/menu/engines.json", contrast: "site-states/menu/contrast.json", tabwalk: "site-states/menu/tabwalk.json", reflow: "site-states/menu/reflow.json" } }] });
  write("site-states/menu/engines.json", { results: [] });
  write("site-states/menu/contrast.json", { measurements: [] });
  write("site-states/menu/tabwalk.json", { outcome: "end", stops: [{ focusPixelShare: 0.0123, text: "Menu openen" }] });
  write("site-states/menu/reflow.json", { horizontalScroll: true });
  write("recipes/menu.json", { steps: [] });
  return run;
}

test("on a run: a file nobody loads, a field nobody reads, a field read and not delivered, and what only the gate uses", async () => {
  const run = smallRun();
  try {
    const readers = {
      dossiers: (data: RunData): unknown[] => {
        const page = data.pages[0]!;
        const state = data.stateEvidence!.menu!;
        const used = state.tabwalk!.stops.filter((stop) => (stop as { focusPixelShare?: number }).focusPixelShare! < 0.5).length;
        return [{ title: page.facts.title, links: page.facts.links.map((link) => link.name), stops: state.tabwalk!.stops.map((stop) => stop.text), used }, ...PAGE_PROBES_LOADED.filter((entry) => entry.required).map((entry) => page[entry.as]), page.engines, state.engines, state.contrast, data.siteStates];
      },
      gate: (data: RunData): unknown => ({ outcome: data.stateEvidence!.menu!.tabwalk!.outcome }),
    };
    const use = await evidenceUse(run, readers, { "site-states/*/reflow.json": { why: "STATE_RESIZE", issue: 828 } });
    assert.deepEqual(
      use.unread.map((entry) => `${entry.kind}${entry.gate ? " gate" : ""} ${entry.path}`),
      ["unread pages/*/facts.json:links[].box", "unread pages/*/facts.json:url", "unread gate site-states/*/tabwalk.json:outcome", "derived site-states/*/tabwalk.json:stops[].focusPixelShare"],
    );
    const bare = await evidenceUse(run, readers, {});
    assert.ok(bare.unread.some((entry) => entry.path === "site-states/*/reflow.json" && entry.kind === "unread"));
    const { loadRun } = await import("../src/lib/rundata.ts");
    assert.equal(JSON.stringify((await loadRun(run)).pages[0]!.facts.links), JSON.stringify([{ box: { x: 1 }, name: "Contact opnemen" }]), "outside the check the run reads as plain values");
  } finally {
    rmSync(run, { recursive: true, force: true });
  }
});

test("every evidence file has one place in the tables, and only writeEvidence writes one", () => {
  const tables = [PAGE_FILES, PAGE_PROBES, STATE_FILES, RUN_FILES, DOCUMENT_FILES];
  const names = Object.values(STATE_FILES).map((entry) => entry.file);
  assert.equal(new Set(names).size, names.length, "two keys of a state write the same file");
  for (const [key, loadedAs] of STATE_FILES_LOADED) assert.equal(key, loadedAs, `site-states.json lists ${key}; the loop in rundata loads it as ${loadedAs}`);
  for (const table of tables) for (const [key, entry] of Object.entries(table)) if ("notLoaded" in entry.use) assert.ok(entry.use.notLoaded.length > 10, `${key}: say why it is not loaded`);
  const evidenceNames = new Set(tables.flatMap((table) => Object.values(table).map((entry) => entry.file.split("/").pop()!)).filter((name) => name.endsWith(".json")));
  const sources = (dir: string): string[] => readdirSync(dir).flatMap((entry) => (statSync(join(dir, entry)).isDirectory() ? sources(join(dir, entry)) : entry.endsWith(".ts") ? [join(dir, entry)] : []));
  const offenders: string[] = [];
  const src = new URL("../src", import.meta.url).pathname;
  for (const file of sources(src)) {
    for (const [index, line] of readFileSync(file, "utf8").split("\n").entries()) {
      if (!/\b(writeJson|writeFileAtomic|writeFile|writeFileSync)\(/.test(line)) continue;
      for (const literal of line.match(/["'`][^"'`]*\.json["'`]/g) ?? []) {
        if (evidenceNames.has(literal.slice(1, -1).split("/").pop()!) || /probes/.test(literal)) offenders.push(`${relative(src, file)}:${index + 1}: ${literal}`);
      }
    }
  }
  assert.deepEqual(offenders, [], "an evidence file written past writeEvidence");
});

test("every entry of the list says why, names an issue unless it is deliberate, and names its children exactly", () => {
  for (const [path, entry] of Object.entries(loadIgnored())) {
    assert.ok(entry.why in WHY, `${path}: unknown reason ${entry.why}`);
    if (!DELIBERATE.includes(entry.why)) assert.ok(Number.isInteger(entry.issue) && entry.issue! > 0, `${path}: a gap needs the issue that decides it`);
    if (entry.children) assert.ok(entry.children.length > 1 && new Set(entry.children).size === entry.children.length, `${path}: children`);
    for (const full of entryPaths(path, entry)) assert.ok(evidenceFile(full.split(":")[0]!.replaceAll("*", "x")), `${full}: not an evidence file`);
  }
});

/** The check on runs of a real sweep, when there are any: LOEP_EVIDENCE_RUNS names run directories, separated by commas. */
test("on the runs named in LOEP_EVIDENCE_RUNS, every field written arrives in a dossier or is on the list", { skip: !process.env.LOEP_EVIDENCE_RUNS, timeout: 600_000 }, async () => {
  for (const run of process.env.LOEP_EVIDENCE_RUNS!.split(",")) {
    const use = await evidenceUse(run);
    assert.deepEqual(evidenceUseNl({ unread: use.unread, read: [] }), [], run);
  }
});
