import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import type { Browser } from "playwright";
import { launchBrowser } from "../src/browser/session.ts";
import { inventory } from "../src/commands/inventory.ts";
import { ModelSweep, type CapturedState } from "../src/commands/modelsweep.ts";
import { readJson, sha256, sha256File, writeJson } from "../src/lib/canonical.ts";
import { pageContentPath, pageStampPath } from "../src/lib/sweepstamp.ts";
import { Daemon } from "../src/session/daemon.ts";
import { tempDir } from "./temp-dir.ts";

// Two pages with a menu behind a button. What the menu of the first page holds is only fetched on the click, so it is not
// on the page as it loads. The test changes a heading, that text, or a text that differs on every load.
const site = { heading: "h3", menu: "Alles over ons", other: "Contact", tip: () => "vast" };
const page = (title: string, id: string, main: string, script: string): string => `<!doctype html><html lang="nl"><head><meta charset="utf-8"><title>${title} - Proefsite</title></head>
<body><header><button type="button" id="${id}" aria-expanded="false" aria-controls="paneel">${title} menu</button><div id="paneel" hidden></div></header><main><h1>${title}</h1>${main}</main>
<aside class="tip"><h2>Tip van de dag</h2><p>${site.tip()}</p></aside>
<script>document.getElementById("${id}").addEventListener("click", async (event) => { const button = event.currentTarget; ${script} button.setAttribute("aria-expanded", "true"); document.getElementById("paneel").hidden = false; });</script></body></html>`;
const PAGES: Record<string, () => string> = {
  "/": () => page("Start", "startknop", `<${site.heading}>Nieuws</${site.heading}><p>Welkom.</p>`, `document.getElementById("paneel").innerHTML = await (await fetch("/menu")).text();`),
  "/contact": () => page("Contact", "contactknop", `<p>${site.other}</p>`, `document.getElementById("paneel").innerHTML = "<a href='/'>Start</a>";`),
};

let server: Server;
let origin: string;
let run: string;
let browser: Browser;

before(async () => {
  server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://site").pathname;
    const body = path === "/menu" ? `<a href="/contact">${site.menu}</a>` : PAGES[path]?.();
    if (body === undefined) return void response.writeHead(404).end();
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  run = tempDir("loep-state-content-");
  const urls = [`${origin}/`, `${origin}/contact`];
  await inventory({ baseUrl: `${origin}/`, out: run, maxPages: 2, fixedUrls: urls });
  const daemon = await Daemon.create(run, { hosts: [new URL(origin).host], baseUrl: `${origin}/`, strict: false }, { navigationDelayMs: 0, secondBrowsers: false });
  const loep = async (command: string, args: string[] = []): Promise<Record<string, unknown>> => {
    const response = await daemon.handle({ op: "command", session: "verken", command, args, options: {} });
    assert.equal(response.ok, true, `${command}: ${JSON.stringify(response.print)}`);
    return response.print;
  };
  try {
    await daemon.handle({ op: "start", session: "verken" });
    for (const [path, name] of [["/", "start"], ["/contact", "contact"]] as const) {
      await loep("open", [path]);
      await loep("click", [((await loep("find", [`css:#${name}knop`])).found as string[])[0]!.split(" ")[0]!]);
      await loep("state", ["save", `component-${name}`]);
    }
  } finally {
    await daemon.close();
  }
  const component = (id: string) => ({ id, type: "menu", descriptionNl: `Menu van ${id}`, pageTypes: [id], viewport: null, recipe: `component-${id}`, postcondition: { kind: "expanded", selector: `#${id}knop` } });
  const model = {
    version: 1,
    baseUrl: `${origin}/`,
    descriptionNl: "Een proefsite met op elke pagina een menu.",
    pageTypes: ["start", "contact"].map((id, index) => ({ id, descriptionNl: id, representative: urls[index]!, pages: [urls[index]!] })),
    blockers: [],
    components: [component("start"), component("contact")],
    processes: [],
    frames: [],
    notesNl: [],
  };
  writeFileSync(join(run, "site.json"), JSON.stringify(model, null, 2));
  await writeJson(join(run, "site-check.json"), { ok: true, siteSha256: await sha256File(join(run, "site.json")), checkedAt: new Date().toISOString(), problems: [], replays: [], unusedRecipes: [] });
  browser = await launchBrowser();
});

after(async () => {
  await browser?.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  rmSync(run, { recursive: true, force: true });
});

beforeEach(() => Object.assign(site, { heading: "h3", menu: "Alles over ons", other: "Contact", tip: () => "vast" }));

const stampOf = (state: string): string => join(run, "site-states", state, "sweep.stamp.json");

/** One sweep over the states of the model: which were kept, and what stands in the evidence. */
async function sweepStates(): Promise<{ kept: string[]; states: Record<string, CapturedState> }> {
  const sweep = await ModelSweep.load(run, browser);
  const states = await sweep.captureStates();
  for (const state of states) assert.equal(state.reached, true, `${state.id}: ${state.reasonNl}`);
  return { kept: [...sweep.reusedStates].sort(), states: Object.fromEntries(states.map((state) => [state.id, state])) };
}

const evidence = (state: CapturedState): string => Object.values(state.files).filter((file) => file.endsWith(".json")).map((file) => readFileSync(join(run, file), "utf8")).join("\n");

/** The measurements of the pages as `collect` leaves them, with the content the test gives each. */
async function pagesMeasured(contents: Record<string, string>): Promise<void> {
  const items = Object.keys(contents).map((slug) => ({ slug, kind: "page", url: slug === "start" ? `${origin}/` : `${origin}/${slug}` }));
  await writeJson(join(run, "sample.json"), { items });
  for (const { slug } of items) {
    mkdirSync(join(run, "pages", slug), { recursive: true });
    await writeJson(pageStampPath(run, slug), { key: "k", contentSha256: sha256(contents[slug]!) });
    writeFileSync(pageContentPath(run, slug), `${contents[slug]!}\n`);
  }
}

test("a state whose page changed is captured again with the same recipe, and a state that shows the same is kept", { timeout: 600_000 }, async () => {
  assert.deepEqual((await sweepStates()).kept, []);
  const before = ["component-start", "component-contact"].map((id) => readFileSync(stampOf(id), "utf8"));
  assert.deepEqual((await sweepStates()).kept, ["component-contact", "component-start"], "nothing changed");
  assert.deepEqual(["component-start", "component-contact"].map((id) => readFileSync(stampOf(id), "utf8")), before, "a kept state leaves its stamp as it was: `states` holds its own measurements against it");

  // The owner repaired the jump from h1 to h3.
  site.heading = "h2";
  const repaired = await sweepStates();
  assert.deepEqual(repaired.kept, ["component-contact"]);
  assert.doesNotMatch(evidence(repaired.states["component-start"]!), /<h3|"level": ?3|heading-order/, "nothing of the earlier heading is left in the evidence");
  assert.deepEqual((await sweepStates()).kept, ["component-contact", "component-start"], "the new capture stands");

  // Only what the click brings in changed: the page as it loads is the same.
  site.menu = "Over de organisatie";
  const clicked = await sweepStates();
  assert.deepEqual(clicked.kept, ["component-contact"]);
  assert.match(evidence(clicked.states["component-start"]!), /Over de organisatie/);
});

test("a stamp from before the sweep compared content is not kept on its recipe alone", { timeout: 600_000 }, async () => {
  await sweepStates();
  const { contentSha256, contentVersion, ...older } = await readJson<Record<string, unknown>>(stampOf("component-start"));
  assert.ok(contentSha256 !== undefined && contentVersion !== undefined);
  await writeJson(stampOf("component-start"), older);
  assert.deepEqual((await sweepStates()).kept, ["component-contact"]);
});

test("a component is opened again on a page type whose page changed, also when the state itself is kept", { timeout: 600_000 }, async () => {
  await pagesMeasured({ start: "start", contact: "contact" });
  await sweepStates();
  const marked = async (id: string): Promise<void> => {
    const stamp = await readJson<{ state: CapturedState }>(stampOf(id));
    stamp.state.perPageType![0]!.reasonNl = "van de vorige keer";
    await writeJson(stampOf(id), stamp);
  };
  await marked("component-start");
  await marked("component-contact");
  await pagesMeasured({ start: "start, gewijzigd", contact: "contact" });
  const { kept, states } = await sweepStates();
  assert.deepEqual(kept, ["component-contact", "component-start"]);
  assert.equal(states["component-start"]!.perPageType![0]!.reasonNl, null, "opened again");
  assert.equal(states["component-contact"]!.perPageType![0]!.reasonNl, "van de vorige keer", "kept");
  await marked("component-start");
  assert.equal((await sweepStates()).states["component-start"]!.perPageType![0]!.reasonNl, "van de vorige keer", "once per change");
});

test("a part that shows another text on every load on every page does not make a state measured again, a text changed on all of them does", { timeout: 600_000 }, async () => {
  const snapshotWith = (title: string, tip: string): string => readFileSync(join(run, "site-states", `component-${title}`, "sweep.content.txt"), "utf8").trimEnd().replace("vast", tip);
  await sweepStates();
  const [start, contact] = [snapshotWith("start", "Bel ons gerust"), snapshotWith("contact", "Schrijf ons gerust")];
  assert.match(start, /Bel ons gerust/);
  await pagesMeasured({ start, contact });
  let load = 0;
  site.tip = () => `Tip ${++load} van vandaag`;
  assert.deepEqual((await sweepStates()).kept, ["component-contact", "component-start"]);

  site.tip = () => "Voortaan overal gelijk";
  await pagesMeasured({ start: start.replace("Bel ons gerust", "Voortaan overal gelijk"), contact: contact.replace("Schrijf ons gerust", "Voortaan overal gelijk") });
  assert.deepEqual((await sweepStates()).kept, []);
});
