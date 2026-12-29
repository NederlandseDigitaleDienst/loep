import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { chromium } from "playwright";
import { checkSite, sharedByParts } from "../src/commands/explore.ts";
import { ModelSweep } from "../src/commands/modelsweep.ts";
import { writeJson } from "../src/lib/canonical.ts";
import { validateSiteModel, type SiteModel } from "../src/lib/sitemodel.ts";
import { blockersKey, stateKey } from "../src/lib/sweepstamp.ts";
import { Daemon } from "../src/session/daemon.ts";
import { holds } from "../src/session/recipe.ts";
import { tempDir } from "./temp-dir.ts";

/**
 * A notice that covers the page only after the visitor did something: half a second after the first click or key. The
 * choice is kept in a cookie. The page has a button of its own that opens a block of text.
 */
const page = (title: string): string => `<!doctype html><html lang="nl"><head><meta charset="utf-8"><title>${title}</title><style>#melding { position: fixed; inset: 0; background: #fff; }</style></head>
<body><main><h1>${title}</h1><p>Tekst op de pagina.</p><button id="meer" type="button" aria-expanded="false" aria-controls="uitleg">Meer uitleg</button><div id="uitleg" hidden>De uitleg.</div></main>
<script>
  document.getElementById("meer").addEventListener("click", (event) => { const open = event.target.getAttribute("aria-expanded") === "true"; event.target.setAttribute("aria-expanded", String(!open)); document.getElementById("uitleg").hidden = open; });
  let asked = false;
  const later = () => {
    if (asked || document.cookie.includes("keuze=")) return;
    asked = true;
    setTimeout(() => {
      const layer = document.createElement("div");
      layer.id = "melding";
      layer.setAttribute("role", "dialog");
      layer.setAttribute("aria-label", "Cookies");
      layer.innerHTML = '<p>Mogen wij tellen?</p><button id="ok" type="button">Alleen noodzakelijke</button>';
      layer.querySelector("button").addEventListener("click", () => { document.cookie = "keuze=ja; path=/"; layer.remove(); });
      document.body.append(layer);
    }, 500);
  };
  document.addEventListener("click", later, true);
  document.addEventListener("keydown", later, true);
</script></body></html>`;

let server: Server;
let origin: string;
let run: string;
let daemon: Daemon;
const model = (over: Record<string, unknown> = {}): SiteModel =>
  ({
    version: 1,
    baseUrl: `${origin}/`,
    descriptionNl: "Dit is een kleine proefsite van een gemeente die niet bestaat. Bezoekers lezen er een korte tekst en kunnen met een knop meer uitleg openen. Voor het onderzoek valt op dat er een cookiemelding over de hele pagina komt te liggen, maar pas nadat de bezoeker voor het eerst ergens op klikt of een toets indrukt.",
    pageTypes: [{ id: "start", descriptionNl: "Startpagina", representative: `${origin}/`, pages: [`${origin}/`] }],
    blockers: [{ id: "cookies", kind: "cookie-banner", descriptionNl: "Cookiemelding na de eerste klik of toets", recipe: "blocker-cookies", triggerSteps: 1, postcondition: { kind: "gone", selector: "#melding" }, ...over }],
    components: [{ id: "uitleg", type: "accordion", descriptionNl: "Knop Meer uitleg", pageTypes: ["start"], viewport: null, recipe: "component-uitleg", postcondition: { kind: "expanded", selector: "#meer" } }],
    processes: [],
    frames: [],
    notesNl: [],
  }) as SiteModel;
const write = (value: SiteModel): void => writeFileSync(join(run, "site.json"), JSON.stringify(value, null, 2));

async function loep(command: string, args: string[] = [], options: Record<string, string | boolean> = {}): Promise<Record<string, unknown>> {
  const response = await daemon.handle({ op: "command", session: "verken", command, args, options });
  assert.equal(response.ok, true, `${command} ${args.join(" ")}: ${JSON.stringify(response.print)}`);
  return response.print;
}
const click = async (selector: string): Promise<Record<string, unknown>> => loep("click", [((await loep("find", [`css:${selector}`])).found as string[])[0]!.split(" ")[0]!]);

before(async () => {
  server = createServer((request, response) => {
    const known = request.url === "/";
    response.writeHead(known ? 200 : 404, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(page(known ? "Start" : "Niet gevonden"));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  run = tempDir("loep-blocker-after-click-");
  await writeJson(join(run, "inventory.json"), { baseUrl: `${origin}/`, origin, sitemapUrls: 0, notFoundProbe: `${origin}/404`, pages: [{ url: `${origin}/`, slug: "start", status: 200, title: "Start", templateHash: "t", contentHash: "c", foundVia: ["start"], counts: {} }], skipped: [], totals: {} });
  daemon = await Daemon.create(run, { hosts: [new URL(origin).host], baseUrl: `${origin}/`, strict: false }, { navigationDelayMs: 0, secondBrowsers: false });
  await daemon.handle({ op: "start", session: "verken" });
  // As the explorer records it: something that calls the notice up, then what closes it.
  await loep("open", ["/"]);
  await loep("key", ["Tab"]);
  await new Promise((resolve) => setTimeout(resolve, 900));
  await click("#ok");
  await loep("state", ["save", "blocker-cookies"]);
  await loep("open", ["/"], { state: "blocker-cookies" });
  await click("#meer");
  await loep("state", ["save", "component-uitleg"]);
});
after(async () => {
  await daemon.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  rmSync(run, { recursive: true, force: true });
});

test("check-site accepts a notice that only comes after a first step, and says what is wrong when the steps do not call it up", { timeout: 300_000 }, async () => {
  write(model());
  const check = await checkSite(run, { navigationDelayMs: 0 });
  assert.deepEqual(check.problems, []);
  assert.equal(check.ok, true);
  // Steps that call up something else than what the postcondition is about.
  write(model({ postcondition: { kind: "gone", selector: "#een-andere-melding" } }));
  assert.match((await checkSite(run, { navigationDelayMs: 0 })).problems.join("\n"), /blocker "cookies".*na de eerste stap van het recept kwam de melding niet/);
});

test("a recipe that holds before its first step names the field that is missing", { timeout: 300_000 }, async () => {
  write(model({ triggerSteps: undefined }));
  const check = await checkSite(run, { navigationDelayMs: 0 });
  assert.match(check.problems.join("\n"), /blocker "cookies".*geldt al op de verse pagina.*triggerSteps/);
});

test("the number of steps is a whole number and leaves steps to close the notice", () => {
  const context = { pages: [`${origin}/`], frames: [], recipes: { "blocker-cookies": { width: 1280, steps: 2, url: `${origin}/` }, "component-uitleg": { width: 1280, steps: 3, url: `${origin}/` } } } as unknown as Parameters<typeof validateSiteModel>[1];
  const about = (over: Record<string, unknown>): string[] => validateSiteModel(model(over), context).filter((problem) => problem.includes("triggerSteps"));
  assert.deepEqual(about({}), []);
  for (const triggerSteps of [0, 1.5, "1", 2]) assert.equal(about({ triggerSteps }).length, 1, String(triggerSteps));
});

test("a session closes the notice before the first click of a judge, and shows it with --with-blockers", { timeout: 300_000 }, async () => {
  write(model());
  await checkSite(run, { navigationDelayMs: 0 });
  assert.deepEqual((await loep("open", ["/"])).blockersClosed, ["cookies"]);
  await click("#meer");
  await new Promise((resolve) => setTimeout(resolve, 900));
  assert.equal(((await loep("find", ["css:#melding"])).found as string[]).length, 0, "the choice was made, so the click brings nothing over the page");
  await loep("open", ["/"], { "with-blockers": true });
  assert.equal(((await loep("find", ["css:#ok"])).found as string[]).length, 1, "called up by the first steps of its recipe");
  assert.equal((await loep("open", ["/"], { state: "component-uitleg" })).reproduced, true);
});

test("the sweep starts every page with the choice made, and captures the notice itself", { timeout: 300_000 }, async () => {
  write(model());
  await checkSite(run, { navigationDelayMs: 0 });
  const browser = await chromium.launch();
  try {
    const sweep = await ModelSweep.load(run, browser);
    assert.deepEqual(sweep.seededCookies.map((cookie) => cookie.name), ["keuze"]);
    const openers = sweep.openers().filter((opener) => opener.base.kind === "blocker");
    assert.ok(openers.length > 1);
    for (const opener of openers) {
      const opened = await opener.open!();
      assert.deepEqual([opener.base.id, opened.reached, opened.reasonNl], [opener.base.id, true, null]);
      assert.equal((await holds(opened.surface!.page, { kind: "gone", selector: "#melding" })).holds, false);
      await opened.surface!.context.close();
    }
  } finally {
    await browser.close();
  }
});

test("a model without the field keeps the measurements it has; the field is part of what they depend on", () => {
  const recipes = JSON.parse(readFileSync(join(run, "recipes", "blocker-cookies.json"), "utf8")) as { steps: never[]; start: unknown };
  const plain = model({ triggerSteps: undefined }).blockers;
  const triggered = model().blockers;
  assert.notEqual(blockersKey(plain, { "blocker-cookies": recipes }), blockersKey(triggered, { "blocker-cookies": recipes }));
  const state = { id: "blocker-cookies", kind: "blocker", startUrl: `${origin}/` };
  assert.equal(stateKey(state, plain[0]!.postcondition, recipes), stateKey(state, plain[0]!.postcondition, recipes, undefined));
  assert.notEqual(stateKey(state, plain[0]!.postcondition, recipes), stateKey(state, plain[0]!.postcondition, recipes, 1));
  assert.ok(existsSync(join(run, "recipes", "blocker-cookies.json")));
});

test("a part of the check is done again when the number of steps that call the notice up changes", () => {
  // Every part starts with the notice closed, by the steps after triggerSteps.
  assert.notDeepEqual(sharedByParts(model({ triggerSteps: 1 }), {}), sharedByParts(model({ triggerSteps: 2 }), {}));
});
