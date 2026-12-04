import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { sayingItRuns, withinTime } from "../src/instruments/limit.ts";
import { SEAL_INDEX } from "../src/lib/seal.ts";
import { noteTimelineWait, openTimelineFrame, recordTimeline, TIMELINE_LOG, timelineBound, timelineSpan, type TimelineEntry } from "../src/lib/timeline.ts";
import { durationNl, lanesOf, readTimeline, renderTimeline } from "../src/lib/timeline-html.ts";
import { stepTargetNl } from "../src/session/daemon.ts";
import { Politeness } from "../src/session/safety.ts";

const LINT = fileURLToPath(new URL("../node_modules/@nldd/design-system/lint/cli.js", import.meta.url));
const run = (): string => mkdtempSync(join(tmpdir(), "loep-timeline-"));
const lines = (dir: string): TimelineEntry[] => (existsSync(join(dir, TIMELINE_LOG)) ? readFileSync(join(dir, TIMELINE_LOG), "utf8").trim().split("\n").map((line) => JSON.parse(line) as TimelineEntry) : []);
const quiet = (): void => undefined;

/** The same work twice: what each step gives back, and the order in which the steps ran. */
async function work(): Promise<string[]> {
  const done: string[] = [];
  for (let page = 1; page <= 3; page++) {
    done.push(
      await sayingItRuns(
        `collect ${page}/3 /pagina-${page}`,
        async () => {
          const inner = await timelineSpan(`toestand menu-${page}`, async () => `menu-${page}`);
          return `${inner} op ${page}`;
        },
        30_000,
        quiet,
      ),
    );
  }
  const limited = await sayingItRuns("states P01 toetsen", () => withinTime(20, () => new Promise<string>((resolve) => setTimeout(() => resolve("te laat"), 200))), 30_000, quiet);
  done.push(limited.ok ? limited.value : `niet: ${limited.reason}`);
  return done;
}

test("outside a command that records, the steps write nothing and give back what they gave", async () => {
  const dir = run();
  try {
    const result = await work();
    assert.deepEqual(result, ["menu-1 op 1", "menu-2 op 2", "menu-3 op 3", "niet: geen antwoord binnen 0.02 seconden"]);
    assert.equal(existsSync(join(dir, TIMELINE_LOG)), false);
    assert.equal(openTimelineFrame("step", "stap 1 click"), null, "no frame without a recording");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a command that records gives the same results, and writes one line per step with its frame, time and time limit", async () => {
  const dir = run();
  try {
    const plain = await work();
    const recorded = await recordTimeline(dir, "collect", work);
    assert.deepEqual(recorded, plain, "recording changes nothing a step gives back");
    const entries = lines(dir);
    const command = entries.find((entry) => entry.kind === "command")!;
    assert.equal(command.command, "collect");
    assert.equal(command.outcome, "ok");
    const pages = entries.filter((entry) => entry.what.startsWith("collect "));
    assert.equal(pages.length, 3);
    for (const page of pages) {
      assert.equal(page.parent, command.id, "a page is a span of the command");
      const state = entries.find((entry) => entry.parent === page.id);
      assert.ok(state, `${page.what} holds its state`);
      assert.match(state.what, /^toestand menu-\d$/);
    }
    const limited = entries.find((entry) => entry.what === "states P01 toetsen")!;
    assert.equal(limited.limitMs, 20, "the time limit that ran out is on the step that set it");
    assert.ok(entries.every((entry) => entry.session === command.session && entry.ms >= 0 && entry.start > 0));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("waiting for the pace counts toward the step and every frame around it, and a step still open at the time limit is marked", async () => {
  const dir = run();
  try {
    await recordTimeline(dir, "states", async () => {
      await timelineSpan("states component-menu aanwijzen", async () => {
        const politeness = new Politeness(80);
        await politeness.before("https://voorbeeld.test/a");
        const step = openTimelineFrame("step", "stap 1 click", { recipe: "component-menu", index: 1, action: "click", target: 'button "Menu"' })!;
        await step.run(() => politeness.before("https://voorbeeld.test/b"));
        // The step hangs past the limit of its state.
        await withinTime(10, () => step.run(() => new Promise((resolve) => setTimeout(resolve, 60))));
        step.end("failed", "geen antwoord");
      });
    });
    const entries = lines(dir);
    const state = entries.find((entry) => entry.kind === "span")!;
    const step = entries.find((entry) => entry.kind === "step")!;
    assert.ok(step.paceMs >= 50, `the step waited for the pace (${step.paceMs} ms)`);
    assert.ok(state.paceMs >= step.paceMs, "the state counts the wait of its step");
    assert.equal(state.limitMs, 10);
    assert.equal(step.limitMs, 10, "the step that was still open is marked");
    assert.deepEqual([step.recipe, step.index, step.action, step.target, step.outcome], ["component-menu", 1, "click", 'button "Menu"', "failed"]);
    // A wait outside every frame is no one's.
    noteTimelineWait("pace", 100);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a handler bound while a step loads the first page counts its wait toward the replay, and keeps the rest of its async context", async () => {
  const dir = run();
  const other = new AsyncLocalStorage<string>();
  let seen: string | undefined;
  await recordTimeline(dir, "check-site", async () => {
    const replay = openTimelineFrame("replay", "recept component-menu")!;
    await replay.run(async () => {
      const step = openTimelineFrame("step", "beginpagina")!;
      let handler: (() => Promise<void>) | null = null;
      await step.run(async () => {
        handler = other.run("bij het binden", () =>
          timelineBound(async () => {
            seen = other.getStore();
            noteTimelineWait("pace", 500);
          }),
        );
      });
      // Playwright calls a route handler later, from its own context, while the next steps run.
      await other.run("bij het aanroepen", () => handler!());
      step.end("ok");
    });
    replay.end("ok");
  });
  const byWhat = new Map(lines(dir).map((entry) => [entry.what, entry]));
  assert.equal(seen, "bij het aanroepen");
  assert.equal(byWhat.get("beginpagina")!.paceMs, 0);
  assert.equal(byWhat.get("recept component-menu")!.paceMs, 500);
  assert.equal(byWhat.get("check-site")!.paceMs, 500);
  rmSync(dir, { recursive: true, force: true });
});

test("a failing command is written as failed and still throws, and a sealed run gets no timeline", async () => {
  const dir = run();
  try {
    await assert.rejects(recordTimeline(dir, "contrast", () => timelineSpan("contrast 1/1 /", () => Promise.reject(new Error("de browser viel weg")))), /de browser viel weg/);
    const entries = lines(dir);
    assert.deepEqual(entries.map((entry) => [entry.kind, entry.outcome, entry.reason]), [
      ["span", "failed", "de browser viel weg"],
      ["command", "failed", "de browser viel weg"],
    ]);
    const sealed = run();
    writeFileSync(join(sealed, SEAL_INDEX), "{}");
    assert.equal(await recordTimeline(sealed, "collect", () => timelineSpan("collect 1/1 /", async () => 7)), 7);
    assert.equal(existsSync(join(sealed, TIMELINE_LOG)), false);
    rmSync(sealed, { recursive: true, force: true });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("recording costs little: a thousand spans with a recipe step each stay well under a millisecond per span", async () => {
  const dir = run();
  try {
    const many = async (): Promise<number> => {
      let sum = 0;
      for (let index = 0; index < 1000; index++) {
        sum += await timelineSpan(`collect ${index}/1000 /p`, async () => {
          const step = openTimelineFrame("step", "stap 1 click", { index: 1, action: "click" });
          const value = await (step ? step.run(async () => index) : Promise.resolve(index));
          step?.end("ok");
          return value;
        });
      }
      return sum;
    };
    const plainStart = performance.now();
    const plain = await many();
    const plainMs = performance.now() - plainStart;
    const recordedStart = performance.now();
    const recorded = await recordTimeline(dir, "collect", many);
    const recordedMs = performance.now() - recordedStart;
    assert.equal(recorded, plain);
    assert.equal(lines(dir).length, 2001, "a line per span, per step and for the command");
    // A page or a state of the sweep takes seconds; this is the cost of its line.
    assert.ok((recordedMs - plainMs) / 1000 < 1, `recording took ${((recordedMs - plainMs) / 1000).toFixed(3)} ms more per span`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a step names its element by role and name, a goto by its path, and never a value that was typed", () => {
  assert.equal(stepTargetNl({ command: "click", args: [], options: {}, target: ["main > nav > button"], locators: { tag: "button", role: "button", name: "Menu  openen", nth: 0, structural: [] } }), 'button "Menu openen"');
  assert.equal(stepTargetNl({ command: "goto", args: ["https://voorbeeld.test/zoeken?q=1"], options: {}, target: null }), "/zoeken?q=1");
  assert.equal(stepTargetNl({ command: "type", args: ["geheim wachtwoord"], options: {}, target: ["html > body > form > input:nth-of-type(2)"] }), "form > input:nth-of-type(2)");
  assert.equal(stepTargetNl({ command: "press", args: ["Escape"], options: {}, target: null }), undefined);
});

test("lanes put side by side what ran at the same time, and durations read as a person says them", () => {
  const lanes = lanesOf([
    { start: 0, ms: 10 },
    { start: 5, ms: 10 },
    { start: 10, ms: 5 },
    { start: 12, ms: 1 },
  ]);
  assert.deepEqual(lanes.map((lane) => lane.map((item) => item.start)), [[0, 10], [5], [12]]);
  assert.deepEqual([850, 4200, 42_000, 192_000, 3_900_000].map(durationNl), ["850 ms", "4,2 s", "42 s", "3 min 12 s", "1 u 05 min"]);
});

/** A run with what `tijdlijn.html` reads: a manifest, a sample, a site model, a recipe and the timeline of a sweep with a time limit. */
function exampleRun(): string {
  const dir = run();
  const at = Date.parse("2026-12-03T20:00:00Z");
  const iso = (offset: number): string => new Date(at + offset).toISOString();
  writeFileSync(join(dir, "manifest.json"), JSON.stringify({ steps: [{ command: "sample", startedAt: iso(0), at: iso(1000), items: 2 }, { command: "collect", startedAt: iso(2000), at: iso(62_000), pages: 2, atOnce: 2 }] }));
  writeFileSync(join(dir, "sample.json"), JSON.stringify({ items: [{ url: "https://voorbeeld.test/", slug: "home", title: "Home", reason: "de beginpagina" }, { url: "https://voorbeeld.test/zoeken", slug: "zoeken", title: "Zoeken", reason: "vooraf opgegeven pagina" }] }));
  writeFileSync(join(dir, "site.json"), JSON.stringify({ pageTypes: [{ id: "start", pages: ["https://voorbeeld.test/"] }], blockers: [], components: [{ id: "menu", recipe: "component-menu", pageTypes: ["start"] }], processes: [] }));
  mkdirSync(join(dir, "recipes"));
  writeFileSync(join(dir, "recipes", "component-menu.json"), JSON.stringify({ name: "component-menu", savedBy: "verken", savedAt: iso(-60_000), start: { url: "https://voorbeeld.test/" }, steps: [{}, {}] }));
  const session = "collect-abc";
  const entry = (fields: Partial<TimelineEntry> & Pick<TimelineEntry, "kind" | "id" | "parent" | "what" | "start" | "ms">): string => JSON.stringify({ session, command: "collect", paceMs: 0, blockadeMs: 0, outcome: "ok", ...fields, start: at + fields.start });
  writeFileSync(
    join(dir, TIMELINE_LOG),
    [
      entry({ kind: "span", id: 2, parent: 1, what: "collect 1/2 https://voorbeeld.test/", start: 2000, ms: 20_000, paceMs: 1000 }),
      entry({ kind: "step", id: 5, parent: 4, what: "beginpagina", action: "beginpagina", recipe: "component-menu", start: 23_000, ms: 3000, paceMs: 2000 }),
      entry({ kind: "step", id: 6, parent: 4, what: "stap 1 click", index: 1, action: "click", target: 'button "Menu"', recipe: "component-menu", start: 26_000, ms: 30_000, limitMs: 30_000, outcome: "failed", reason: "Target page, context or browser has been closed" }),
      entry({ kind: "replay", id: 4, parent: 3, what: "recept component-menu", recipe: "component-menu", start: 23_000, ms: 34_000, outcome: "failed", reason: "stap 1 (click) Target closed" }),
      entry({ kind: "span", id: 3, parent: 1, what: "toestand component-menu", start: 22_000, ms: 35_000, limitMs: 30_000 }),
      entry({ kind: "span", id: 7, parent: 1, what: "collect 2/2 https://voorbeeld.test/zoeken", start: 3000, ms: 10_000 }),
      entry({ kind: "command", id: 1, parent: null, what: "collect", start: 2000, ms: 60_000 }),
      "{half geschreven",
    ].join("\n"),
  );
  return dir;
}

test("the page shows the steps, a lane per page that ran at once, and the recipe that hit the time limit in red, with words for each", () => {
  const dir = exampleRun();
  try {
    const [session] = readTimeline(dir);
    assert.equal(session!.entries.length, 6, "the half written line is left out");
    const html = renderTimeline(dir);
    const body = html.slice(html.indexOf("<body>"), html.indexOf("<script>", html.indexOf("<body>")));
    assert.match(html, /^<!doctype html>\n<html lang="nl">/);
    // One h1, and no level skipped.
    const levels = [...body.matchAll(/heading-level="(\d)"/g)].map((match) => Number(match[1]));
    assert.equal(levels.filter((level) => level === 1).length, 1);
    levels.forEach((level, index) => index > 0 && assert.ok(level <= levels[index - 1]! + 1, `h${levels[index - 1]} to h${level}`));
    // Every link lands, and no id is used twice.
    const ids = [...body.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]!);
    assert.deepEqual(ids.filter((id, index) => ids.indexOf(id) !== index), []);
    for (const target of [...body.matchAll(/href="#([^"]+)"/g)].map((match) => match[1]!)) assert.ok(ids.includes(target), `#${target} lands`);
    // Two pages at once: two lanes. The state is its own bar, red and striped, and leads to its recipe.
    assert.match(body, /3 onderdelen in 2 banen naast elkaar\. 1 liep tegen een tijdgrens\./);
    assert.match(body, /<div class="tl-bar tl-limit" style="[^"]+" title="toestand component-menu: 35 s, tijdgrens" data-target="d-collect-abc-3">/);
    // The chart is a picture with a text alternative, and can be scrolled with the keyboard.
    assert.match(body, /<div class="tl-scroll" id="c-collect-abc-tl" tabindex="0" role="img" aria-label="Tijdlijn van collect: 3 onderdelen in 2 banen\. De tabel hieronder zegt per onderdeel hetzelfde\.">/);
    // The step that was open when the limit ran out says so in words, next to how long the page took to load and the wait for the pace.
    assert.ok(body.includes('text="Tijdgrens van 30 s bereikt"'));
    assert.ok(body.includes('text="liep nog toen de tijdgrens van 30 s afging"'));
    assert.ok(body.includes('text="2,0 s tempo"'));
    assert.match(body, /<nldd-text-cell row-header vertical-alignment="top" text="1\. click" supporting-text="duurde het langst">/);
    // The sample with its reasons and page types, and the recipe of the explorer.
    assert.ok(body.includes('text="de beginpagina"') && body.includes('text="start"'));
    assert.ok(body.includes('text="component-menu" supporting-text="door verken"'));
    assert.ok(!body.includes(String.fromCodePoint(0x2014)), "no em dash");
    assert.ok(!/<link\b|<script\b[^>]*\bsrc=/.test(html), "one file");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a run without a timeline still gets a page that says when it gets one", () => {
  const dir = run();
  try {
    writeFileSync(join(dir, "manifest.json"), JSON.stringify({ steps: [] }));
    const html = renderTimeline(dir);
    assert.ok(html.includes("Deze run heeft nog geen tijden per pagina en per stap van een recept."));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("nldd lint finds nothing on the timeline, also with the rule that everything comes from the design system", async () => {
  const dir = exampleRun();
  const out = mkdtempSync(join(tmpdir(), "loep-timeline-lint-"));
  try {
    writeFileSync(join(out, "tijdlijn.html"), renderTimeline(dir, { embed: false }));
    const result = await promisify(execFile)(process.execPath, [LINT, "lint", "--pure", "--format", "json", "tijdlijn.html"], { cwd: out }).catch((error: { stdout: string }) => error);
    const findings = (JSON.parse(result.stdout) as { findings: { rule: string; severity: string; message: string }[] }).findings;
    assert.deepEqual(findings.filter((finding) => finding.severity !== "hint").map((finding) => `${finding.rule}: ${finding.message}`), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(out, { recursive: true, force: true });
  }
});
