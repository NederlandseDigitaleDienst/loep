import assert from "node:assert/strict";
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { startFixture, type FixtureServer } from "../fixtures/serve.ts";
import { collect } from "../src/commands/collect.ts";
import { exploreContext } from "../src/commands/explore.ts";
import { inventory } from "../src/commands/inventory.ts";
import { sample } from "../src/commands/sample.ts";
import { states } from "../src/commands/states.ts";
import { readJson, sha256File, writeJson } from "../src/lib/canonical.ts";
import type { Manifest } from "../src/lib/manifest.ts";
import { STATES_UNITS } from "../src/lib/sweepstamp.ts";
import { Daemon } from "../src/session/daemon.ts";
import { tempDir } from "./temp-dir.ts";

/**
 * A second sweep after one page changed, as after a return to the explorer: `states` keeps the parts that
 * did not change and measures the rest, and what it writes is what a `states` from scratch writes on the
 * site as it is now. The change puts a block of the FAQ page (two buttons and a text) on the page with the
 * opening hours, which comes before it: the buttons are then tried there, and the FAQ page has to be gone
 * over again too, while the other pages keep what they found.
 */
describe("a second states measures only what changed, and writes what a states from scratch writes", { timeout: 1_800_000 }, () => {
  let fixture: FixtureServer;
  let scratch: string;
  let origin: string;
  const site = { changed: false };
  const FEEDBACK = `<div class="feedback">\n  <p>Heeft u aan deze pagina iets gehad?</p>\n  <button type="button" class="knop-rustig">Ja</button>\n  <button type="button" class="knop-rustig">Nee</button>\n  <p class="feedback-dank"></p>\n</div>\n`;

  before(async () => {
    scratch = tempDir("loep-states-units-");
    fixture = await startFixture({ ports: { defect: 0, clean: 0, thirdParty: 0 }, logFile: join(scratch, "server.log"), alter: (file, text) => (site.changed && file === join("lindewaard", "openingstijden.html") ? text.replace("</main>", `${FEEDBACK}</main>`) : text) });
    origin = fixture.origins.defect;
  });

  after(async () => {
    await fixture.close();
    rmSync(scratch, { recursive: true, force: true });
  });

  /** An explored run: five pages, one of them with buttons that listen for a press, a cookie notice as blocker and the chat as component, both recorded through a real session. */
  async function explored(): Promise<string> {
    const run = join(scratch, "explored");
    const paths = ["/afval.html", "/openingstijden.html", "/nieuws/zomerfeest.html", "/vergunning.html", "/veelgestelde-vragen.html"];
    await inventory({ baseUrl: `${origin}/`, out: run, maxPages: paths.length, fixedUrls: paths.map((path) => `${origin}${path}`) });
    const daemon = await Daemon.create(run, { hosts: [new URL(origin).host], baseUrl: `${origin}/`, strict: false }, { navigationDelayMs: 20 });
    const loep = async (command: string, args: string[] = [], options: Record<string, string | boolean> = {}): Promise<Record<string, unknown>> => {
      const response = await daemon.handle({ op: "command", session: "verken", command, args, options });
      assert.equal(response.ok, true, `${command}: ${JSON.stringify(response.print)}`);
      return response.print;
    };
    const ref = async (query: string): Promise<string> => ((await loep("find", [query])).found as string[])[0]!.split(" ")[0]!;
    try {
      await daemon.handle({ op: "start", session: "verken" });
      await loep("open", ["/afval.html"]);
      await loep("click", [await ref("css:[data-keuze=weigeren]")]);
      await loep("state", ["save", "blocker-cookies"]);
      await loep("open", ["/afval.html"], { state: "blocker-cookies" });
      await loep("click", [await ref("css:.chat-knop")]);
      await loep("state", ["save", "component-chat"]);
    } finally {
      await daemon.close();
    }
    const context = exploreContext(await readJson(join(run, "inventory.json")));
    const pageTypes = context.proposedPageTypes.map((type, index) => ({ ...type, id: `type-${index + 1}`, descriptionNl: `Paginatype ${index + 1}` }));
    const model = {
      version: 1,
      baseUrl: `${origin}/`,
      descriptionNl: "Dit is de website van een kleine gemeente. Inwoners lezen er nieuws, zoeken op wanneer het afval wordt opgehaald en wanneer het gemeentehuis open is, en kunnen via een chatvenster een vraag stellen. Voor het onderzoek valt op dat er bij het eerste bezoek een cookiemelding over de pagina ligt, die eerst gesloten moet worden voordat de pagina zelf te gebruiken is.",
      pageTypes,
      blockers: [{ id: "cookies", kind: "cookie-banner", descriptionNl: "Cookiemelding", recipe: "blocker-cookies", postcondition: { kind: "gone", selector: "#cookiemelding" } }],
      components: [{ id: "chat", type: "dialog", descriptionNl: "Chatvenster", pageTypes: [pageTypes.find((type) => type.pages.includes(`${origin}/afval.html`))!.id], viewport: null, recipe: "component-chat", postcondition: { kind: "expanded", selector: ".chat-knop" } }],
      processes: [],
      frames: context.frames.map((frame) => ({ address: frame.address, class: "no-content", descriptionNl: "Leeg venster", reasonNl: "Toont de bezoeker niets." })),
      notesNl: [],
    };
    writeFileSync(join(run, "site.json"), JSON.stringify(model, null, 2));
    // What check-site leaves behind when the model holds; the recipes were just recorded.
    await writeJson(join(run, "site-check.json"), { ok: true, siteSha256: await sha256File(join(run, "site.json")), checkedAt: new Date().toISOString(), problems: [], replays: [], unusedRecipes: [] });
    await sample(run, "seed");
    return run;
  }

  /** Limits the pages reach, as in test/atonce-sweep.test.ts: a change early on moves what is left of them for the pages after it. */
  const LIMITS = { hover: 30, down: 1 };

  /**
   * What records a moment or a duration, which two runs with one at a time do not share either: when a
   * timer started and fired, how long a measurement of the timers took and so how often a timer fired
   * in it, when a cookie the page set runs out, and how long the probe of forced colours took.
   */
  const TIMES = new Set(["elapsedMs", "startedAtMs", "firstFiredAtMs", "fired", "expires", "ms"]);
  /** How much of a focus picture changed: the edges of a focus ring differ by a few pixels between two runs with one at a time. Two decimals are kept. */
  const PIXEL_SHARES = /PixelShare$/;
  const normalise = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(normalise);
    if (value === null || typeof value !== "object") return value;
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !TIMES.has(key))
        .map(([key, entry]) => [key, PIXEL_SHARES.test(key) && typeof entry === "number" ? Math.round(entry * 100) / 100 : normalise(entry)]),
    );
  };

  const statesOf = (run: string): string => JSON.stringify(normalise(JSON.parse(readFileSync(join(run, "states.json"), "utf8").replaceAll(run, "<run>"))));
  const lastStates = async (run: string) => (await readJson<Manifest>(join(run, "manifest.json"))).steps.findLast((step) => step.command === "states")!;

  /** Run states, and note which units it says it measured again. */
  async function statesNoting(run: string): Promise<string[]> {
    const lines: string[] = [];
    const write = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
      if (typeof chunk === "string" && chunk.startsWith("states: ")) lines.push(chunk);
      return (write as (...args: unknown[]) => boolean)(chunk, ...rest);
    }) as typeof process.stderr.write;
    try {
      await states(run, { atOnce: 4, limits: LIMITS });
    } finally {
      process.stderr.write = write;
    }
    const line = lines.find((entry) => entry.includes("opnieuw gemeten"));
    return line ? (line.split("opnieuw gemeten: ")[1] ?? "").trim().split(", ").filter(Boolean) : [];
  }

  test("one page changed", async () => {
    const base = await explored();
    const again = join(scratch, "again");
    cpSync(base, again, { recursive: true });
    site.changed = false;
    await collect({ run: again, atOnce: 4 });
    let started = Date.now();
    await statesNoting(again);
    const firstSeconds = Math.round((Date.now() - started) / 1000);
    const first = await lastStates(again);
    assert.equal(first.unitsKept, 0, "the first states keeps nothing");

    // Nothing changed: everything is kept.
    started = Date.now();
    assert.deepEqual(await statesNoting(again), []);
    const unchangedSeconds = Math.round((Date.now() - started) / 1000);
    const unchanged = await lastStates(again);
    assert.equal(unchanged.unitsMeasured, 0);
    assert.equal(unchanged.unitsKept, first.unitsMeasured);
    const before = statesOf(again);

    // The page with the opening hours changes; collect measures it again, and states only what that touches.
    site.changed = true;
    await collect({ run: again, atOnce: 4 });
    started = Date.now();
    const measured = await statesNoting(again);
    const secondSeconds = Math.round((Date.now() - started) / 1000);
    const second = await lastStates(again);
    process.stderr.write(`states: eerste keer ${firstSeconds} s, niets veranderd ${unchangedSeconds} s, één pagina veranderd ${secondSeconds} s; opnieuw gemeten ${second.unitsMeasured} van ${(second.unitsMeasured as number) + (second.unitsKept as number)}: ${measured.join(", ")}\n`);

    // The same as a states from scratch on the site as it is now.
    const fresh = join(scratch, "fresh");
    cpSync(base, fresh, { recursive: true });
    await collect({ run: fresh, atOnce: 4 });
    await states(fresh, { atOnce: 4, limits: LIMITS });
    const kept = statesOf(again);
    assert.notEqual(kept, before, "the change is in what states found");
    let at = 0;
    const scratchRun = statesOf(fresh);
    while (at < kept.length && kept[at] === scratchRun[at]) at++;
    assert.equal(kept, scratchRun, `states.json differs from a states from scratch at: ${kept.slice(Math.max(0, at - 200), at + 200)} | ${scratchRun.slice(Math.max(0, at - 200), at + 200)}`);
    // Every screenshot it names is there.
    const named = [...kept.matchAll(/"(states\/[^"]+\.png)"/g)].map((match) => match[1]!);
    assert.ok(named.length > 0);
    assert.deepEqual(named.filter((path) => !existsSync(join(again, path))), [], "every screenshot states.json names is in the run");

    // What changed is measured again, and what it touches; the rest is kept.
    const opening = (await readJson<{ items: { url: string; slug: string }[] }>(join(again, "sample.json"))).items.find((item) => item.url.endsWith("/openingstijden.html"))!.slug;
    const faq = (await readJson<{ items: { url: string; slug: string }[] }>(join(again, "sample.json"))).items.find((item) => item.url.endsWith("/veelgestelde-vragen.html"))!.slug;
    for (const unit of [`forms:${opening}`, `keys:${opening}`, `hover:${opening}`]) assert.ok(measured.includes(unit), `${unit} is measured again`);
    assert.ok(measured.includes(`forms:${faq}`), "the FAQ page tries its feedback buttons no more: measured again");
    assert.ok((second.unitsKept as number) > (second.unitsMeasured as number), `more kept than measured again (${second.unitsKept} against ${second.unitsMeasured})`);
    assert.ok(existsSync(join(again, STATES_UNITS)));
  });
});
