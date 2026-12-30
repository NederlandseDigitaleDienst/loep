import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, afterEach, before, test } from "node:test";
import type { Browser } from "playwright";
import { confirmLogin, PAGE_LIMITS_MS } from "../src/browser/open.ts";
import { launchBrowser, PageBusy } from "../src/browser/session.ts";
import { sha256File, writeJson } from "../src/lib/canonical.ts";
import { IDLE_SESSION_FILE, setRunLogin, storeLoginSession, writeLoginFile, type LoginSession } from "../src/lib/login.ts";
import type { States } from "../src/lib/rundata.ts";
import { tempDir } from "./temp-dir.ts";

/**
 * Every command that opens a page, on a page whose script keeps the browser busy (#142, #179): the command goes on with the
 * next page and says why this one was not measured. `inventory`, `collect` and `contrast` are in busy-page.test.ts, on the
 * wait after a load; here the limits of the layer itself are lowered, so that a hanging page costs seconds.
 */
Object.assign(PAGE_LIMITS_MS, { step: 12_000, stateProbe: 20_000, pageProbe: 30_000, state: 12_000, component: 12_000, operables: 20_000, login: 8_000, look: 3_000, visit: 8_000 });
// Read after the limits were lowered: `states` takes its limit per step when it is loaded.
const { checkLogin } = await import("../src/commands/check-login.ts");
const { checkSite } = await import("../src/commands/explore.ts");
const { collect } = await import("../src/commands/collect.ts");
const { inventory } = await import("../src/commands/inventory.ts");
const { states } = await import("../src/commands/states.ts");
const { StreamRecorder } = await import("../src/commands/stream-recorder.ts");
const { watchSession } = await import("../src/commands/watch-session.ts");
const { loginHolds, visitInBrowser } = await import("../src/session/probe.ts");

let server: Server;
let browser: Browser;
let origin: string;
let scratch: string;
/** How long after its load the page behind the login starts to keep the browser busy; null: it answers. */
let accountBusyAfterMs: number | null = null;

const PAGE = (title: string, body: string): string => `<!doctype html><html lang="nl"><head><meta charset="utf-8"><title>${title}</title></head><body><main><h1>${title}</h1>${body}</main></body></html>`;
const busyAfter = (ms: number): string => `<script>addEventListener("load", () => setTimeout(() => { for (;;) {} }, ${ms}));</script>`;
const OPENS = `<button id="goed" aria-expanded="false" onclick="this.setAttribute('aria-expanded', 'true'); document.getElementById('tekst').hidden = false">Openingstijden</button><p id="tekst" hidden>Open van negen tot vijf.</p>`;
// The pause lets the click itself end: a script that starts at once can hold up its answer, and then the click fails after 3 seconds instead of the page.
const HANGS = `<button id="vast" onclick="setTimeout(() => { for (;;) {} }, 200)">Kaart tonen</button>`;

before(async () => {
  scratch = tempDir("loep-busy-commands-");
  server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://localhost").pathname;
    const html = (status: number, text: string): void => void response.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(text);
    if (path === "/knoppen") return html(200, PAGE("Knoppen", OPENS + HANGS));
    if (path === "/busy") return html(200, PAGE("Bezig", `<p>Deze pagina houdt de browser bezig.</p>${busyAfter(0)}`));
    if (path === "/mijn") return html(200, PAGE("Mijn gegevens", `<p>Tekst op de pagina.</p>${accountBusyAfterMs === null ? "" : busyAfter(accountBusyAfterMs)}`));
    if (path === "/" || path === "/a" || path === "/inloggen") return html(200, PAGE("Tekst", `<p>Tekst op de pagina.</p>${OPENS}`));
    html(404, PAGE("Niet gevonden", "<p>Deze pagina bestaat niet.</p>"));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await launchBrowser();
});

afterEach(() => {
  setRunLogin(null);
  accountBusyAfterMs = null;
});

after(async () => {
  await browser?.close();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(scratch, { recursive: true, force: true });
});

/** A run with a page of buttons and a page of text, and a site model with a component behind each button of the first. */
async function runFor(name: string): Promise<string> {
  const dir = join(scratch, name);
  const urls = ["/knoppen", "/a"].map((path) => `${origin}${path}`);
  const component = async (id: string, text: string): Promise<object> => {
    await writeJson(join(dir, "recipes", `component-${id}.json`), { id: `component-${id}`, name: `component-${id}`, savedBy: "explore:verken", savedAt: "2026-12-24T00:00:00.000Z", url: urls[0], domSha256: null, start: { url: urls[0], width: 1280, height: 800, scheme: "light" }, steps: [{ command: "click", args: [], options: {}, target: [`#${id}`] }] });
    return { id, type: "accordion", descriptionNl: `Knop ${text}`, pageTypes: ["knoppen"], viewport: null, recipe: `component-${id}`, postcondition: { kind: "expanded", selector: `#${id}` } };
  };
  await inventory({ baseUrl: `${origin}/`, out: dir, maxPages: 2, fixedUrls: urls });
  const pageTypes = [{ id: "knoppen", descriptionNl: "Pagina met knoppen", representative: urls[0], pages: [urls[0]] }, { id: "tekst", descriptionNl: "Tekstpagina", representative: urls[1], pages: [urls[1]] }];
  await writeJson(join(dir, "site.json"), { version: 1, baseUrl: `${origin}/`, descriptionNl: "Dit is een kleine site om te testen, met een pagina met twee knoppen en een pagina met tekst. De ene knop toont de openingstijden, de andere hoort een kaart te tonen maar houdt de browser bezig. Voor het onderzoek valt op dat de site verder uit gewone tekst bestaat en geen formulieren of meldingen heeft.", pageTypes, blockers: [], components: [await component("vast", "Kaart tonen"), await component("goed", "Openingstijden")], processes: [], frames: [], notesNl: [] });
  await writeJson(join(dir, "site-check.json"), { ok: true, siteSha256: await sha256File(join(dir, "site.json")), checkedAt: new Date().toISOString(), problems: [], replays: [], unusedRecipes: [] });
  const items = ["knoppen", "a"].map((slug, index) => ({ id: `P${index + 1}`, url: urls[index], slug, kind: "page", reason: "test", templateHash: slug, contentHash: slug, title: slug, status: 200, aliases: [] }));
  await writeJson(join(dir, "sample.json"), { method: "fixed-list", seed: "seed", populationSize: items.length, note: "", items });
  return dir;
}

/** A run with a login whose page behind the login is `/mijn`. */
async function runWithLogin(name: string): Promise<string> {
  const dir = join(scratch, name);
  const session: LoginSession = { schema: "loep/login-session/1", origin, loginUrl: `${origin}/inloggen`, landingUrl: `${origin}/mijn`, role: "bezoeker", loggedInAt: new Date().toISOString(), storageState: { cookies: [{ name: "sessie", value: "waarde-van-de-sessie", domain: "127.0.0.1", path: "/", expires: -1, httpOnly: true, secure: false, sameSite: "Lax" }], origins: [] } };
  await writeJson(join(dir, "inventory.json"), { baseUrl: `${origin}/`, origin, pages: [{ url: `${origin}/a` }], skipped: [], totals: {} });
  await storeLoginSession(dir, session);
  writeLoginFile(join(dir, IDLE_SESSION_FILE), session);
  return dir;
}

test("states goes on after a button and a state that keep the browser busy, and names both as not examined", { timeout: 900_000 }, async () => {
  const dir = await runFor("states");
  await collect({ run: dir });
  await states(dir);
  const found = JSON.parse(readFileSync(join(dir, "states.json"), "utf8")) as States;
  const busy = (found.skipped ?? []).map((entry) => `${entry.page} ${entry.step}`);
  for (const step of ['P1 knop "Kaart tonen"', "component-vast formulieren en instellingen in toestand", "component-vast toetsen in toestand", "component-vast aanwijzen en indrukken in toestand", "component-vast pijltoetsen in toestand"]) {
    assert.ok(busy.some((entry) => entry.startsWith(`${step}: geen antwoord binnen`)), `${step}: ${busy.join("\n")}`);
  }
  assert.ok(busy.every((entry) => !entry.startsWith("P2") && !entry.startsWith("component-goed")), busy.join("\n"));
  // What answers is measured, on the same page and in the other state.
  assert.deepEqual(found.dialogs.map((entry) => [entry.page, entry.kind]), [["P1", "uitklapper"]]);
  assert.deepEqual(found.singleKeys.states!.map((entry) => [entry.state, entry.examined]), [["component-vast", false], ["component-goed", true]]);
  const opened = JSON.parse(readFileSync(join(dir, "site-states.json"), "utf8")) as { states: { id: string; reached: boolean; reasonNl?: string | null }[] };
  assert.deepEqual(opened.states.map((entry) => [entry.id, entry.reached]), [["component-vast", false], ["component-goed", true]]);
  assert.match(opened.states[0]!.reasonNl ?? "", /geen antwoord binnen/);
});

test("check-site goes on after a recipe that keeps the browser busy, refuses that one with the reason and passes the other", { timeout: 600_000 }, async () => {
  const check = await checkSite(await runFor("check-site"), { navigationDelayMs: 0 });
  assert.equal(check.ok, false);
  assert.deepEqual(check.replays.map((replay) => [replay.id, replay.ok]), [["vast", false], ["goed", true]], check.problems.join("\n"));
  assert.match(check.replays[0]!.reasonNl!, /geen antwoord binnen \d+ seconden/);
});

test("the recorder of streams says that a page that keeps the browser busy did not open again", { timeout: 120_000 }, async () => {
  const dir = await runFor("stream");
  const recorder = new StreamRecorder(dir);
  try {
    const recorded = await recorder.at({ state: null, url: `${origin}/busy`, frame: null, where: "video" })(join(dir, "film.webm"), (n) => join(dir, `${n}.png`));
    assert.match(recorded.ok ? "" : recorded.reason, /ging niet opnieuw open \(geen antwoord binnen 12 seconden/);
  } finally {
    await recorder.close();
  }
});

test("a visit that asks whether the site is back ends on a page that keeps the browser busy", { timeout: 60_000 }, async () => {
  const dir = await runFor("visit");
  await assert.rejects(visitInBrowser(browser, dir, `${origin}/busy`), PageBusy);
  assert.equal((await visitInBrowser(browser, dir, `${origin}/a`)).status, 200);
});

test("the check of the login ends on a page that keeps the browser busy, and says nothing about the session", { timeout: 120_000 }, async () => {
  const dir = await runWithLogin("login");
  setRunLogin(dir);
  await confirmLogin(browser);
  assert.equal(await loginHolds(dir), true);
  accountBusyAfterMs = 0;
  await assert.rejects(confirmLogin(browser), PageBusy);
  assert.equal(await loginHolds(dir), null);
});

test("check-login goes on after a page that keeps the browser busy, and names it as not opened", { timeout: 180_000 }, async () => {
  const dir = await runWithLogin("check-login");
  const checked = await checkLogin({ run: dir, urls: [`${origin}/busy`], dwellMs: 200 });
  const busy = checked.pages.find((page) => page.url === `${origin}/busy`)!;
  assert.match(busy.unreachableNl ?? "", /geen antwoord binnen/);
  for (const page of checked.pages.filter((entry) => entry !== busy)) assert.equal(page.fellBackNl ?? page.unreachableNl ?? null, null, page.url);
  assert.ok(checked.pages.some((page) => page.url === `${origin}/a`) && checked.pages.some((page) => page.window === 2));
});

test("the watch on the session goes on when the tab that is left alone keeps the browser busy, and counts the looks that failed", { timeout: 120_000 }, async () => {
  const dir = await runWithLogin("watch");
  setRunLogin(dir);
  accountBusyAfterMs = 6_000;
  const watch = await watchSession(dir, { gapsMinutes: [10], maxHours: 25 / 60, minuteMs: 1000, lookSeconds: 30 });
  assert.equal(watch.status, "stopped", JSON.stringify(watch));
  assert.ok(watch.looksFailed! >= 1, JSON.stringify(watch));
  assert.ok(watch.checks.length >= 1 && watch.checks.every((check) => check.alive));
  assert.ok(existsSync(join(dir, "session-watch.json")));
});
