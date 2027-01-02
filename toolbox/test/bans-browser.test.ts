import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright";
import { whyNotAt } from "../src/browser/bans.ts";
import { call } from "../src/browser/call.ts";
import { openContext, openTab, withPages } from "../src/browser/open.ts";
import { launchBrowser, loadPage } from "../src/browser/session.ts";
import { collect } from "../src/commands/collect.ts";
import { checkSite, exploreContext } from "../src/commands/explore.ts";
import { inventory } from "../src/commands/inventory.ts";
import { sample } from "../src/commands/sample.ts";
import { states } from "../src/commands/states.ts";
import { BANS_FILE } from "../src/lib/bans.ts";
import { readJson, sha256File, writeJson } from "../src/lib/canonical.ts";
import { Daemon } from "../src/session/daemon.ts";
import { setRunScope } from "../src/session/safety.ts";
import { tempDir } from "./temp-dir.ts";

/**
 * A site with a live chat, where the person who asked for the evaluation forbade to open it. Every opening asks the
 * server for `/chat-open`, as a real one calls an employee, so the log of the server says whether one got through.
 */
const OPEN = `onclick="openChat(this)"`;
const BODY = `
<button id="chat" type="button" aria-expanded="false" ${OPEN}>Stel uw vraag via live chat</button>
<button id="icoon" type="button" class="chat-widget-button" aria-label="Hulp" ${OPEN}>?</button>
<div id="kaal" class="chat-widget-button"><span>Hulp nodig?</span></div>
<div id="los" class="knop"><span>Chat met ons</span></div>
<chat-schil id="schil"></chat-schil>
<iframe id="venster" src="/livechat/knop" title="Hulp"></iframe>
<button id="bot" type="button" ${OPEN}>Vraag het de chatbot</button>
<button id="sluit" type="button" ${OPEN}>Sluit chat</button>
<button id="vraag" type="button" aria-expanded="false" ${OPEN}>Hoe werkt onze chat precies?</button>
<button id="terugbel" type="button" ${OPEN}>Bel mij terug</button>
<button id="menu" type="button" ${OPEN}>Menu</button>
<div id="paneel" hidden>Welkom bij de chat</div>`;
const SCRIPT = `
const openChat = (element) => { fetch("/chat-open?" + element.id); element.setAttribute("aria-expanded", "true"); document.getElementById("paneel").hidden = false; };
document.getElementById("kaal").addEventListener("click", (event) => openChat(event.currentTarget));
document.getElementById("los").addEventListener("mousedown", (event) => openChat(event.currentTarget));
customElements.define("chat-schil", class extends HTMLElement {
  connectedCallback() { const root = this.attachShadow({ mode: "open" }); root.innerHTML = '<button type="button">Live chat</button>'; root.querySelector("button").addEventListener("click", () => openChat(this)); }
});`;

/** A question on the page and one in a part that a button opens. One answer of each is banned, and each answer tells the server that it was pressed. */
const QUESTIONS = `
<p>Hebt u nog een vraag over uw melding?</p>
<p><button id="pagina-ja" type="button" ${OPEN}>Ja, bel mij terug</button> <button id="pagina-nee" type="button" ${OPEN}>Nee</button></p>
<p><button id="meer" type="button" aria-expanded="false" onclick="this.setAttribute('aria-expanded', 'true'); document.getElementById('spoed').hidden = false">Spoed</button></p>
<div id="spoed" hidden><p>Is het dringend?</p><p><button id="spoed-ja" type="button" ${OPEN}>Ja, bel direct</button> <button id="spoed-nee" type="button" ${OPEN}>Nee, het kan wachten</button></p></div>
<div id="paneel" hidden>Wij hebben uw antwoord.</div><div id="kaal"></div><div id="los"></div>`;

let body = BODY;
let server: Server;
let origin: string;
let browser: Browser;
const opened: string[] = [];
const runs: string[] = [];

before(async () => {
  server = createServer((request, response) => {
    const url = request.url ?? "/";
    if (url.startsWith("/chat-open")) opened.push(url.split("?")[1]!);
    const content = url === "/livechat/knop" ? `<button type="button" onclick="fetch('/chat-open?venster')">Start</button>` : `<main><h1>Contact</h1><p>Zo bereikt u ons.</p>${body}</main><script>${SCRIPT}</script>`;
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(`<!doctype html><html lang="nl"><head><meta charset="utf-8"><title>Contact</title></head><body>${content}</body></html>`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  for (const run of runs) rmSync(run, { recursive: true, force: true });
});

async function aRun(bans: { forbidden?: string[]; neverPress?: string[] } | null): Promise<string> {
  const run = tempDir("loep-bans-browser-");
  runs.push(run);
  await writeJson(join(run, "inventory.json"), { baseUrl: `${origin}/`, origin, sitemapUrls: 0, notFoundProbe: `${origin}/404`, pages: [{ url: `${origin}/`, slug: "start", status: 200, title: "Contact", templateHash: "t", contentHash: "c", foundVia: ["start"], counts: {}, contentTypes: [] }], documents: [], excluded: [] });
  if (bans) await writeJson(join(run, BANS_FILE), { version: 1, forbidden: [], neverPress: [], ...bans });
  opened.length = 0;
  return run;
}

/** The page as a script of loep opens it: no session in between that could refuse. */
const onPage = (run: string, work: (page: Page) => Promise<void>): Promise<void> =>
  withPages(120_000, async () => {
    const page = await openTab(await openContext(browser, { runDir: run }));
    await loadPage(page, `${origin}/`);
    await work(page);
    await page.waitForTimeout(200);
  });

const press = async (page: Page, selectors: string[]): Promise<void> => {
  for (const selector of selectors) await page.locator(selector).click();
  await page.frameLocator("#venster").locator("button").click();
};

test("where a chat is forbidden no press of a script opens one, however it is built, and the other buttons work", { timeout: 120_000 }, async () => {
  await onPage(await aRun({ forbidden: ["Open geen chat met een medewerker"] }), async (page) => {
    await press(page, ["#chat", "#icoon", "#kaal", "#los", "#schil button"]);
    for (const key of ["Enter", "Space"]) await page.locator("#chat").press(key);
    await page.waitForTimeout(200);
    assert.deepEqual(opened, []);
    for (const id of ["bot", "sluit", "vraag", "menu"]) await page.locator(`#${id}`).click();
  });
  assert.deepEqual([...opened].sort(), ["bot", "menu", "sluit", "vraag"]);
});

test("without a ban every chat on a site on this machine opens as before", { timeout: 120_000 }, async () => {
  await onPage(await aRun(null), (page) => press(page, ["#chat", "#icoon", "#kaal", "#los", "#schil button"]));
  assert.deepEqual([...opened].sort(), ["chat", "icoon", "kaal", "los", "schil", "venster"]);
});

test("a name on the list is not pressed, and the sweep hears which of its buttons those are", { timeout: 120_000 }, async () => {
  await onPage(await aRun({ neverPress: ["bel mij"] }), async (page) => {
    await page.locator("#terugbel").click();
    await page.locator("#chat").click();
    const triggers = await call<{ path: string[]; text: string }[]>(page, "triggers");
    const whys = await whyNotAt(page, triggers.map((trigger) => trigger.path));
    assert.deepEqual(triggers.filter((_trigger, index) => whys[index] !== null).map((trigger) => trigger.text), ["Bel mij terug"]);
  });
  assert.deepEqual(opened, ["chat"]);
});

test("a session refuses the click and the key with the reason, so an agent does not take it for a button that does nothing", { timeout: 120_000 }, async () => {
  const daemon = await Daemon.create(await aRun({ forbidden: ["Open geen chat"] }), { hosts: [new URL(origin).host], baseUrl: `${origin}/`, strict: false }, { navigationDelayMs: 0 });
  const loep = (command: string, args: string[] = []) => daemon.handle({ op: "command", session: "verken", command, args, options: {} });
  try {
    await daemon.handle({ op: "start", session: "verken" });
    assert.equal((await loep("open", ["/"])).ok, true);
    const ref = ((await loep("find", ["css:#chat"])).print as { found: string[] }).found[0]!.split(" ")[0]!;
    for (const [command, args] of [["click", [ref]], ["press", [ref]]] as const) {
      const response = await loep(command, [...args]);
      assert.equal(response.ok, false, command);
      assert.match(JSON.stringify(response), /niet toegestaan: .*Stel uw vraag via live chat.* opent een chat/, command);
    }
    await loep("key", ["Tab"]);
    const key = await loep("key", ["Enter"]);
    assert.equal(key.ok, false);
    assert.match(JSON.stringify(key), /niet toegestaan/);
  } finally {
    await daemon.close();
  }
  assert.deepEqual(opened, []);
});

const model = (chat: Record<string, unknown>, frames: unknown[] = []): Record<string, unknown> => ({
  version: 1,
  baseUrl: `${origin}/`,
  descriptionNl: "Dit is een kleine proefsite met één pagina over contact. Bezoekers vinden er knoppen om een vraag te stellen, waaronder een chat met een medewerker. Voor het onderzoek valt op dat de chat op verschillende manieren is gebouwd, en dat de rest van de pagina alleen tekst en een paar gewone knoppen heeft. De verkenner bekeek de pagina van boven tot onder.",
  pageTypes: [{ id: "start", descriptionNl: "Pagina met contact", representative: `${origin}/`, pages: [`${origin}/`] }],
  blockers: [],
  components: [{ id: "chat", type: "chat", descriptionNl: "Chatvenster", pageTypes: ["start"], viewport: null, ...chat }],
  processes: [],
  frames,
  notesNl: [],
});

test("check-site does not replay a recipe that opens the chat", { timeout: 300_000 }, async () => {
  const check = async (run: string): Promise<string[]> => {
    mkdirSync(join(run, "recipes"));
    await writeJson(join(run, "recipes", "component-chat.json"), { savedBy: "verken-0001", start: { url: `${origin}/`, width: 1280, height: 800, scheme: "light" }, steps: [{ command: "click", args: [], options: {}, target: ["#chat"] }] });
    writeFileSync(join(run, "site.json"), JSON.stringify(model({ recipe: "component-chat", postcondition: { kind: "expanded", selector: "#chat" } })));
    return (await checkSite(run, { navigationDelayMs: 0 })).problems;
  };
  const refused = await check(await aRun({ forbidden: ["Open geen chat"] }));
  assert.match(refused.join("\n"), /component-chat.*niet toegestaan/);
  assert.ok(!opened.includes("chat"), opened.join(", "));
  await check(await aRun(null));
  assert.ok(opened.includes("chat"), "the same recipe opens it where nobody forbade it");
});

test("the sweep tries every button but the chat, and says that it left it alone", { timeout: 600_000 }, async () => {
  const run = tempDir("loep-bans-sweep-");
  runs.push(run);
  await inventory({ baseUrl: `${origin}/`, out: run, maxPages: 1, fixedUrls: [`${origin}/`] });
  await writeJson(join(run, BANS_FILE), { version: 1, forbidden: ["Open geen chat"], neverPress: [] });
  const { frames } = exploreContext(await readJson(join(run, "inventory.json")));
  await writeJson(join(run, "site.json"), model({ recipe: null, postcondition: null, notOpenedNl: "niet toegestaan: de opdrachtgever wil het niet" }, frames.map((frame) => ({ address: frame.address, class: "no-content", descriptionNl: "Venster met een startknop", reasonNl: "Toont alleen een knop." }))));
  await writeJson(join(run, "site-check.json"), { ok: true, siteSha256: await sha256File(join(run, "site.json")), checkedAt: new Date().toISOString(), problems: [], replays: [], unusedRecipes: [] });
  await sample(run, "seed");
  opened.length = 0;
  setRunScope(run);
  try {
    await collect({ run });
    await states(run, { atOnce: 1, limits: { hover: 5, down: 1 } });
  } finally {
    setRunScope(null);
  }
  const closed = ["chat", "icoon", "kaal", "los", "schil", "venster"];
  assert.deepEqual(opened.filter((id) => closed.includes(id)), []);
  assert.ok(opened.includes("bot"), "the other buttons are tried");
  const { skipped } = await readJson<{ skipped: { step: string }[] }>(join(run, "states.json"));
  assert.match(skipped.map((entry) => entry.step).join("\n"), /live chat.*niet toegestaan, niet bediend/);
});

test("the answers to a question, on the page and in a state, are pressed but for the banned ones", { timeout: 600_000 }, async () => {
  const run = tempDir("loep-bans-answers-");
  runs.push(run);
  body = QUESTIONS;
  try {
    await inventory({ baseUrl: `${origin}/`, out: run, maxPages: 1, fixedUrls: [`${origin}/`] });
    await writeJson(join(run, BANS_FILE), { version: 1, forbidden: [], neverPress: ["bel"] });
    mkdirSync(join(run, "recipes"));
    await writeJson(join(run, "recipes", "component-spoed.json"), { savedBy: "verken-0001", start: { url: `${origin}/`, width: 1280, height: 800, scheme: "light" }, steps: [{ command: "click", args: [], options: {}, target: ["#meer"] }] });
    await writeJson(join(run, "site.json"), { ...model({}), components: [{ id: "spoed", type: "other", descriptionNl: "Vraag over spoed", pageTypes: ["start"], viewport: null, recipe: "component-spoed", postcondition: { kind: "visible", selector: "#spoed" } }] });
    await writeJson(join(run, "site-check.json"), { ok: true, siteSha256: await sha256File(join(run, "site.json")), checkedAt: new Date().toISOString(), problems: [], replays: [], unusedRecipes: [] });
    await sample(run, "seed");
    opened.length = 0;
    setRunScope(run);
    await collect({ run });
    await states(run, { atOnce: 1, limits: { hover: 5, down: 1 } });
  } finally {
    setRunScope(null);
    body = BODY;
  }
  assert.deepEqual([...new Set(opened)].sort(), ["pagina-nee", "spoed-nee"]);
  const { skipped, dialogs } = await readJson<{ skipped: { page: string; step: string }[]; dialogs: { trigger: string }[] }>(join(run, "states.json"));
  const steps = skipped.map((entry) => `${entry.page}: ${entry.step}`).join("\n");
  assert.match(steps, /Ja, bel mij terug": niet toegestaan, niet bediend/);
  assert.match(steps, /component-spoed: knop "Ja, bel direct": niet toegestaan, niet bediend/);
  assert.doesNotMatch(JSON.stringify(dialogs.map((dialog) => dialog.trigger)), /bel/);
});
