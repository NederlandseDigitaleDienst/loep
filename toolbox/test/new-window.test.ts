import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { launchBrowser } from "../src/browser/session.ts";
import type { Browser } from "playwright";
import { newWindowsBeside } from "../src/commands/explore.ts";
import { Daemon, type Response } from "../src/session/daemon.ts";
import { loadRecipes, replayEnv, replayFromClean } from "../src/session/recipe.ts";
import { startServer, type FixtureServer } from "./fixtures/session-site/server.ts";
import { tempDir } from "./temp-dir.ts";

/** A process that goes on in a new window (#574): the session follows it when asked, and a saved state does so again. */
let site: FixtureServer;
let run: string;
let daemon: Daemon;
let browser: Browser;

before(async () => {
  site = await startServer();
  run = tempDir("loep-new-window-");
  daemon = await Daemon.create(run, { hosts: [new URL(site.origin).host], baseUrl: `${site.origin}/`, strict: false }, { navigationDelayMs: 20, secondBrowsers: false });
  browser = await launchBrowser();
  assert.equal((await daemon.handle({ op: "start", session: "main" })).ok, true);
});

after(async () => {
  await browser?.close();
  await daemon.close();
  await site.close();
  rmSync(run, { recursive: true, force: true });
});

const raw = (command: string, args: string[] = [], options: Record<string, string | boolean> = {}): Promise<Response> => daemon.handle({ op: "command", session: "main", command, args, options });
async function loep(command: string, args: string[] = [], options: Record<string, string | boolean> = {}): Promise<Record<string, unknown>> {
  const response = await raw(command, args, options);
  assert.equal(response.ok, true, `${command} ${args.join(" ")}: ${JSON.stringify(response.print)}`);
  return response.print;
}

test("without --follow a new window is closed and named, and the session stays", async () => {
  await loep("open", ["/new-window.html"]);
  const clicked = await loep("click", ["css:#noopener"]);
  assert.equal(clicked.navigated, undefined);
  assert.deepEqual(clicked.popups, [`${site.origin}/english.html`]);
  assert.equal((await loep("look")).url, `${site.origin}/new-window.html`);
});

test("with --follow a search that opens a new window goes on there, and a saved state gets there again", async () => {
  await loep("open", ["/new-window.html"]);
  await loep("type", ["css:#term", "search"]);
  const sent = await loep("key", ["Enter"], { follow: true });
  assert.equal(sent.navigated, true);
  assert.match(String(sent.url), /\/changing\.html\?q=/);
  assert.equal(sent.popups, undefined, "a window that was followed is not one that was closed");
  // Everything that measures works in the new window, and what an action changes there is read there.
  const toggled = await loep("click", ["css:#toggle"]);
  assert.equal(toggled.expanded, "0 -> 1");
  assert.equal((await loep("ax", ["css:#toggle"]) as { states: { expanded: boolean } }).states.expanded, true);
  assert.equal((await loep("state", ["save", "process-zoeken"])).steps, 3);

  const opened = await loep("open", [], { state: "process-zoeken" });
  assert.match(String(opened.url), /\/changing\.html\?q=/);
  // The scripts replay the same steps outside a session: check-site and the sweep.
  writeFileSync(join(run, "inventory.json"), JSON.stringify({ baseUrl: `${site.origin}/`, pages: [] }));
  const recipe = (await loadRecipes(run))["process-zoeken"]!;
  const replay = await replayFromClean(await replayEnv(browser, run, { navigationDelayMs: 20 }), recipe, { kind: "expanded", selector: "#toggle" });
  try {
    assert.equal(replay.reasonNl, null);
    assert.match(replay.surface!.page.url(), /\/changing\.html\?q=/);
  } finally {
    await replay.surface?.context.close();
  }
});

test("a window without an opener and one that starts empty are followed too", async () => {
  await loep("open", ["/new-window.html"]);
  assert.match(String((await loep("click", ["css:#noopener"], { follow: true })).url), /\/english\.html$/);
  await loep("open", ["/new-window.html"]);
  assert.match(String((await loep("click", ["css:#later"], { follow: true })).url), /\/embedded\.html$/);
});

test("a new window outside the run, an action that opens none and a command that never does are refused", async () => {
  await loep("open", ["/new-window.html"]);
  const outside = await raw("click", ["css:#outside"], { follow: true });
  assert.equal(outside.ok, false);
  assert.equal((await loep("look")).url, `${site.origin}/new-window.html`, "the session is still on its own page");
  const none = await raw("click", ["css:#same"], { follow: true });
  assert.equal(none.ok, false);
  assert.match(JSON.stringify(none.print), /geen nieuw venster open/);
  const wrong = await raw("hover", ["css:#same"], { follow: true });
  assert.equal(wrong.ok, false);
  assert.match(JSON.stringify(wrong.print), /--follow hoort bij click en key/);
});

test("check-site names only a new window with a page of the site that the inventory misses", () => {
  const scope = { hosts: ["site.test"], baseUrl: "https://site.test/", strict: false } as Parameters<typeof newWindowsBeside>[1];
  const inventory = { pages: [{ url: "https://site.test/privacy" }] } as Parameters<typeof newWindowsBeside>[2];
  assert.deepEqual(newWindowsBeside(["https://site.test/privacy#a", "https://site.test/zoek?q=x", "https://site.test/zoek?q=x", "https://elders.test/", "about:blank"], scope, inventory), ["https://site.test/zoek?q=x"]);
});
