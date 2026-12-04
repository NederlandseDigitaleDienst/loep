import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser } from "playwright";
import { launchBrowser } from "../src/browser/session.ts";
import { inventory } from "../src/commands/inventory.ts";
import { ModelSweep } from "../src/commands/modelsweep.ts";
import { sha256File, writeJson } from "../src/lib/canonical.ts";
import { stateWalkValidity, type StateBackWalks, type StateTabWalk } from "../src/lib/element-identity.ts";
import { Daemon } from "../src/session/daemon.ts";

// A narrow menu as on the test site: the button in the header, the links of the menu in the code after the footer.
// Measuring the opened state presses Tab before the walk (the contrast of text that shows only with focus), so the
// walk must not start where that left focus but where the opening did: on the menu button (#929).
const PAGE = `<!doctype html><html lang="nl"><head><meta charset="utf-8"><title>Start - Proefsite</title></head>
<body><header><a href="/">Logo</a><button type="button" id="menuknop" aria-expanded="false" aria-controls="menu">Menu</button></header>
<main><h1>Start</h1><ul><li><a href="/a">Eerste</a></li><li><a href="/b">Tweede</a></li><li><a href="/c">Derde</a></li></ul></main>
<footer><a href="/contact">Contact</a></footer>
<div id="menu" hidden><a href="/nieuws">Nieuws</a><a href="/afval">Afval</a></div>
<script>document.getElementById("menuknop").addEventListener("click", (event) => { event.currentTarget.setAttribute("aria-expanded", "true"); document.getElementById("menu").hidden = false; });</script></body></html>`;

let server: Server;
let origin: string;
let run: string;
let browser: Browser;

before(async () => {
  server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://site").pathname;
    if (path !== "/") return void response.writeHead(404).end();
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(PAGE);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  run = mkdtempSync(join(tmpdir(), "loep-state-walk-start-"));
  await inventory({ baseUrl: `${origin}/`, out: run, maxPages: 1, fixedUrls: [`${origin}/`] });
  const daemon = await Daemon.create(run, { hosts: [new URL(origin).host], baseUrl: `${origin}/`, strict: false }, { navigationDelayMs: 0, secondBrowsers: false });
  const loep = async (command: string, args: string[] = []): Promise<Record<string, unknown>> => {
    const response = await daemon.handle({ op: "command", session: "verken", command, args, options: {} });
    assert.equal(response.ok, true, `${command}: ${JSON.stringify(response.print)}`);
    return response.print;
  };
  try {
    await daemon.handle({ op: "start", session: "verken" });
    await loep("open", ["/"]);
    await loep("click", [((await loep("find", ["css:#menuknop"])).found as string[])[0]!.split(" ")[0]!]);
    await loep("state", ["save", "component-menu"]);
  } finally {
    await daemon.close();
  }
  const model = {
    version: 1,
    baseUrl: `${origin}/`,
    descriptionNl: "Een proefsite met een menu achter een knop.",
    pageTypes: [{ id: "type-1", descriptionNl: "Startpagina", representative: `${origin}/`, pages: [`${origin}/`] }],
    blockers: [],
    components: [{ id: "menu", type: "menu", descriptionNl: "Menu achter een knop", pageTypes: ["type-1"], viewport: null, recipe: "component-menu", postcondition: { kind: "expanded", selector: "#menuknop" } }],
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

test("the Tab walk in a state starts where the opening left focus, not where a measurement before it did (#929)", { timeout: 300_000 }, async () => {
  const states = await (await ModelSweep.load(run, browser)).captureStates();
  const menu = states.find((state) => state.id === "component-menu")!;
  assert.equal(menu.reached, true, menu.reasonNl ?? "");
  const read = <T>(file: string): T => JSON.parse(readFileSync(join(run, file), "utf8")) as T;
  const walk = read<StateTabWalk & { stops: { path: string[]; region: string | null }[] }>(menu.files.tabwalk!);
  const back = read<StateBackWalks>(menu.files.focusCovered!);
  const button = "#menuknop";
  assert.deepEqual(walk.initialFocus?.path, [button], "the walk starts on the button that opened the menu");
  assert.equal(walk.startedAtTop, undefined);
  // Every link after the button, the main part and the footer before the menu: nothing is skipped at the start.
  const texts = walk.stops.map((stop) => (stop as unknown as { text: string }).text);
  assert.deepEqual(texts, ["Eerste", "Tweede", "Derde", "Contact", "Nieuws", "Afval"]);
  // The walk back with Shift+Tab, in a second opening, starts on the same button: between them the walks saw the whole state.
  assert.equal(back.walks.find((entry) => entry.key === "Shift+Tab")?.from, button);
  assert.deepEqual(stateWalkValidity(walk, back), { forwardValid: true, backValid: true, sawAll: true, reasonNl: null });
});
