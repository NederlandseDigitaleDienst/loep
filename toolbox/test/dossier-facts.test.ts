import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright";
import { INPAGE_PATH, launchBrowser, loadPage, newContext } from "../src/browser/session.ts";
import { ModelSweep } from "../src/commands/modelsweep.ts";
import { SITE_CHECK_FILE, SITE_MODEL_FILE } from "../src/lib/sitemodel.ts";
import { collectFacts } from "../src/instruments/facts.ts";
import { skipLinkProbe, tabWalk, walkBack } from "../src/instruments/keyboard.ts";
import { mediaReport } from "../src/instruments/media.ts";
import { lightWalk } from "../src/instruments/methods/taborder.ts";
import type { Facts } from "../src/lib/rundata.ts";
import type { LastStepSpeech, Recipe } from "../src/session/daemon.ts";
import { replayFromClean } from "../src/session/recipe.ts";
import { DEFAULT_DAEMON_LIMITS, Politeness } from "../src/session/safety.ts";
import type { Env } from "../src/session/surface.ts";
import { startServer, type FixtureServer } from "./fixtures/session-site/server.ts";
import { tempDir } from "./temp-dir.ts";

// What the sweep measures so that a good place that looks wrong can be told from a wrong one: each fact here
// decides a case of the hard-pages site (fixtures/lastig). What the dossier makes of them is in dossier-rows.test.ts.

let site: FixtureServer;
let browser: Browser;

before(async () => {
  site = await startServer();
  browser = await launchBrowser();
});

after(async () => {
  await browser?.close();
  await site.close();
});

async function open(path: string): Promise<Page> {
  const context = await newContext(browser);
  await context.addInitScript({ path: INPAGE_PATH });
  const page = await context.newPage();
  await loadPage(page, `${site.origin}${path}`);
  return page;
}

const walkDown = async (page: Page) => {
  const dir = tempDir("loep-dossier-facts-");
  return (await tabWalk(page, { fromTop: true, focusDir: join(dir, "focus"), focusPath: "focus" })) as unknown as Record<string, unknown> & { outcome: string; stops: { path: string[]; coveredBy: string[] | null }[] };
};
const env = (runDir: string): Env => ({ browser, runDir, scope: { hosts: [new URL(site.origin).host], baseUrl: `${site.origin}/`, strict: false }, politeness: new Politeness(0), limits: { ...DEFAULT_DAEMON_LIMITS, navigationDelayMs: 0 } });
const clicks = (path: string, selector: string, name: string): Recipe =>
  ({ id: name, name, savedBy: "explore", savedAt: "2026-01-01T00:00:00Z", url: `${site.origin}${path}`, domSha256: null, start: { url: `${site.origin}${path}`, width: 1280, height: 800, scheme: "light" }, steps: [{ command: "click", args: [], options: {}, target: [selector] }] }) as unknown as Recipe;
const last = (entry: { path: string[] }): string => entry.path.at(-1)!;

test("a player that sets its file itself is started with its own button, not stopped by it", async () => {
  const page = await open("/lazy-player.html");
  const report = await mediaReport(page, { tryControls: true, waitMs: 100 });
  const playing = report.elements[0]!.whilePlaying!;
  assert.equal(playing.played, true, JSON.stringify(playing));
  assert.deepEqual(playing.captionControls.map((control) => [control.text, control.shownBefore]), [["Ondertitels", false]]);
  await page.context().close();
});

test("a walk from the top starts with the positive tabindex, as in a browser", async () => {
  const expected = ["#voorop", "#tweede", "#eerste", "#laatste"];
  const page = await open("/tabindex-order.html");
  const walk = await walkDown(page);
  assert.deepEqual([walk.outcome, walk.stops.map(last)], ["completed", expected]);
  assert.equal(await page.evaluate(() => document.body.hasAttribute("tabindex")), false, "the page is as it was");
  assert.deepEqual((await lightWalk(page, { key: "Tab", max: 20 })).stops.map((stop) => stop.where), expected);
  await page.context().close();
});

test("the facts of a page hold the item above a nested list and the caption of a figure", async () => {
  const page = await open("/hidden-structure.html");
  const facts = (await collectFacts(page)) as unknown as Facts;
  const link = (id: string) => facts.links.find((entry) => last(entry) === `#${id}`)!;
  assert.equal(link("hond").parentItem, "Mag mijn hond mee naar binnen?");
  assert.equal(link("los").parentItem, null);
  assert.match(link("tekening").figureCaption!, /^Het plateau is vierkant/);
  assert.equal(link("los").figureCaption, null);
  await page.context().close();
});

test("the facts of a page hold the columns of a table and a block styled as a heading", async () => {
  const page = await open("/hidden-structure.html");
  const facts = (await collectFacts(page)) as unknown as Facts;
  assert.deepEqual(facts.tables.map((table) => table.columns), [2, 4]);
  assert.deepEqual(facts.structure!.boldLeads.map((lead) => [lead.text, lead.kind]), [["Extra wensen", "styled-block"]], "a block in the style of the text is no candidate");
  await page.context().close();
});

test("a bold term above its explanation in a list item is a candidate, however it is bold; a term inside the sentence is not (NL-BE #3)", async () => {
  const page = await open("/hidden-structure.html");
  await page.evaluate(() => {
    const item = (inner: string) => `<li>${inner}</li>`;
    document.body.innerHTML = `<style>.vet{font-weight:700}.blok{display:block}</style><ul>${[
      "<strong>Appels</strong><br>Appels groeien aan bomen.",
      '<span class="vet">Peren</span><br>Peren groeien ook aan bomen.',
      '<div class="vet">Pruimen</div><div>Pruimen hebben een pit.</div>',
      '<div><strong class="blok">Kersen</strong> Kersen groeien in trossen.</div>',
      '<p><b>Bessen</b></p><p>Bessen groeien aan struiken.</p>',
      "<strong>Noten</strong> groeien ook aan bomen.",
      "<strong>Bieten:</strong> die groeien in de grond.",
      "<h3>Uien</h3>Uien groeien in de grond.",
      "<strong>Groente</strong><ul><li>Prei</li></ul>",
      '<a href="/kool" class="vet">Kool</a><br>Kool groeit op het land.',
      "Gewone tekst<br>en nog een regel.",
    ].map(item).join("")}</ul><dl><dt class="vet">Sla</dt><dd>Sla groeit op het land.</dd></dl>`;
  });
  const facts = (await collectFacts(page)) as unknown as Facts;
  assert.deepEqual(facts.structure!.boldLeads.map((lead) => lead.text).sort(), ["Appels", "Bessen", "Kersen", "Peren", "Pruimen"]);
  await page.context().close();
});

test("the skip link probe reads where every link points with which the page starts, also when the first is no skip link to the content", async () => {
  const page = await open("/skip-links.html");
  const anchorsNow = async () => ((await skipLinkProbe(page)) as unknown as { isSkipLink: boolean; leadingAnchors: { text: string; aim: { target: { id?: string; missing?: string } } }[] });
  const targets = (probe: Awaited<ReturnType<typeof anchorsNow>>) => probe.leadingAnchors.map((entry) => [entry.text, entry.aim.target.id ?? null, entry.aim.target.missing ?? null]);
  const probe = await anchorsNow();
  assert.equal(probe.isSkipLink, true);
  assert.deepEqual(targets(probe), [["Naar de inhoud", "inhoud", null], ["Naar zoeken", null, "zoeken"]], "up to the first other link");
  await loadPage(page, `${site.origin}/skip-links.html`);
  await page.evaluate(() => document.querySelector("a")!.replaceChildren("Naar het menu"));
  const other = await anchorsNow();
  assert.equal(other.isSkipLink, false);
  assert.deepEqual(targets(other), [["Naar het menu", "inhoud", null], ["Naar zoeken", null, "zoeken"]]);
  await page.context().close();
});

test("the walk back finds a link under a header that stays, where the walk down finds none", async () => {
  const page = await open("/sticky-head.html");
  const walk = await walkDown(page);
  assert.deepEqual(walk.stops.filter((stop) => stop.coveredBy !== null).map(last), []);
  const back = (await walkBack(page, walk, join(tempDir("loep-walk-back-"), "focus"), "focus"))!;
  assert.equal(back.outcome, "completed");
  const covered = back.stops.filter((stop) => stop.coveredBy !== null);
  assert.ok(covered.length > 0, JSON.stringify(back.stops));
  assert.ok(covered.every((stop) => /header/.test(JSON.stringify(stop.coveredBy))));
  await page.context().close();
});

test("text that a step shows outside a live region is kept, and text a live region says is not in it", async () => {
  const shown = async (selector: string): Promise<LastStepSpeech> => {
    const speech: LastStepSpeech = { heard: [] };
    const replay = await replayFromClean(env(tempDir("loep-text-on-opening-")), clicks("/filter-result.html", selector, "filter"), null, {}, undefined, speech);
    await replay.surface?.context.close();
    assert.equal(replay.ok, true, replay.reasonNl ?? "");
    return speech;
  };
  assert.deepEqual((await shown("#stil")).text, { appeared: ["3 routes gevonden"], more: 0, focus: "de pagina -> #stil" });
  assert.deepEqual((await shown("#gemeld")).text, { appeared: [], more: 0, focus: "de pagina -> #gemeld" });
});

test("the sweep records where a keyboard user is after a notice is closed", async () => {
  const closing = async (query: string) => {
    const run = tempDir("loep-closing-");
    const start = `${site.origin}/closing-focus.html${query}`;
    writeFileSync(join(run, "inventory.json"), JSON.stringify({ baseUrl: `${site.origin}/`, origin: site.origin, pages: [] }));
    const model = JSON.stringify({
      version: 1,
      baseUrl: `${site.origin}/`,
      descriptionNl: "Een kleine testsite met één melding die bij het eerste bezoek boven de pagina staat en die met een knop sluit.",
      pageTypes: [{ id: "start", descriptionNl: "Startpagina", representative: start, pages: [start] }],
      blockers: [{ id: "cookies", kind: "cookie-banner", descriptionNl: "Cookiemelding", recipe: "blocker-cookies", postcondition: { kind: "gone", selector: "#melding" } }],
      components: [], processes: [], frames: [], notesNl: [],
    });
    writeFileSync(join(run, SITE_MODEL_FILE), model);
    writeFileSync(join(run, SITE_CHECK_FILE), JSON.stringify({ ok: true, siteSha256: createHash("sha256").update(model).digest("hex"), checkedAt: "", problems: [], replays: [] }));
    mkdirSync(join(run, "recipes"));
    writeFileSync(join(run, "recipes", "blocker-cookies.json"), JSON.stringify(clicks(`/closing-focus.html${query}`, "#sluit", "blocker-cookies")));
    const sweep = await ModelSweep.load(run, browser);
    return (await sweep.write([])).closings!;
  };
  const [lost] = await closing("");
  assert.deepEqual([lost!.blocker, lost!.focus, lost!.nextTabStop], ["cookies", null, { tag: "a", text: "Start", region: "header" }]);
  const [below] = await closing("?onderaan");
  assert.deepEqual([below!.focus, below!.nextTabStop], [{ tag: "a", text: "Overzicht onderaan", region: "footer" }, { tag: "a", text: "Contact", region: "footer" }]);
});
