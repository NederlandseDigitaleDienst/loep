import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser } from "playwright";
import { startFixture } from "../fixtures/serve.ts";
import { call } from "../src/browser/call.ts";
import { launchBrowser } from "../src/browser/session.ts";
import { controlKey, type Control } from "../src/instruments/overflow.ts";
import { missedInPicture, pictureNoteNl } from "../src/commands/gate.ts";
import { frameState, pictureOwedNl, waitForPictures } from "../src/commands/modelsweep.ts";
import type { Postcondition } from "../src/lib/sitemodel.ts";
import type { Recipe } from "../src/session/daemon.ts";
import { effectRefusalNl, regionPlaceNl, type Effect } from "../src/session/effect.ts";
import { HELD_BEFORE_NL, replayFromClean, type CleanReplay } from "../src/session/recipe.ts";
import { DEFAULT_DAEMON_LIMITS, Politeness } from "../src/session/safety.ts";
import { openSurface, type Env } from "../src/session/surface.ts";
import { startServer, type FixtureServer } from "./fixtures/session-site/server.ts";
import { tempDir } from "./temp-dir.ts";

/**
 * What a recipe changed, as `replayFromClean` records it once for check-site and the sweep: what
 * appeared, which state flipped, whether the page changed, and the box of the change.
 */

let site: FixtureServer;
let browser: Browser;
let run: string;

// Pages of their own for the cases a review found: each is one way the effect or its picture went wrong.
const LONG = `<div style="height:3000px;background:#eef">Inhoud</div>`;
const CASES: Record<string, string> = {
  // A message next to a field the recipe typed in, and a list with one suggestion: what typing showed, not the field's own.
  "/melding": `<form><label>E-mail <span class="veld"><input id="email" type="email" oninput="document.getElementById('fout').hidden = this.value.includes('@')"><span id="fout" hidden>Vul een geldig e-mailadres in</span></span></label></form>`,
  "/suggestie": `<form role="search"><div class="combo"><input id="q" role="combobox" aria-expanded="false" oninput="document.getElementById('sugg').hidden = false"><ul id="sugg" hidden><li><a href="/p">Paspoort aanvragen</a></li></ul></div></form>`,
  // A page that draws itself again: the root is replaced, with the menu after the footer.
  "/opnieuw": `<div id="app"><header><button id="knop">Menu</button></header>${LONG}<footer>Voet</footer></div>
<script>document.getElementById('knop').onclick = () => { const app = document.getElementById('app'); const next = app.cloneNode(true); next.insertAdjacentHTML('beforeend', '<nav id="menu" style="height:300px;background:#036;color:#fff"><a href="/">Inloggen onderaan</a></nav>'); app.replaceWith(next); };</script>`,
  // A backdrop over the whole window, with the menu after the footer, and a postcondition on the button.
  "/achtergrond": `<header><button id="knop" aria-expanded="false">Menu</button></header>${LONG}<footer>Voet</footer><nav id="menu" hidden style="height:300px;background:#036;color:#fff"><a href="/">Inloggen</a></nav>
<script>document.getElementById('knop').onclick = (e) => { e.currentTarget.setAttribute('aria-expanded','true'); document.getElementById('menu').hidden = false; const b = document.createElement('div'); b.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.3)'; document.body.append(b); };</script>`,
  // The text of the postcondition, in what appeared, but placed outside the window where no scrolling brings it.
  "/buiten": `<button id="knop">Open</button><div id="laag" hidden style="height:200px">Laag <span style="position:absolute;left:-5000px">Inloggen buiten beeld</span></div>
<script>document.getElementById('knop').onclick = () => { document.getElementById('laag').hidden = false; };</script>`,
  // A short text that is on the page many times, hidden, before the menu that shows it.
  "/vaak": `<header><button id="knop">Menu</button></header>${Array.from({ length: 25 }, (_, index) => `<p hidden>Neem contact op met team ${index}</p>`).join("")}<nav id="menu" hidden><a href="/c">Contact</a></nav>
<script>document.getElementById('knop').onclick = () => { document.getElementById('menu').hidden = false; };</script>`,
  // Lazy images in a strip that scrolls sideways, inside the layer that opens: only the first is in view.
  "/strook": `<button id="knop">Foto's</button><div id="laag" hidden><div style="overflow:hidden;width:600px"><div style="display:flex;width:6000px">${Array.from({ length: 10 }, (_, index) => `<img loading="lazy" width="600" height="400" alt="foto ${index}" src="/foto?${index}">`).join("")}</div></div></div>
<script>document.getElementById('knop').onclick = () => { document.getElementById('laag').hidden = false; };</script>`,
  // A route of a single-page app: the address changes, the document stays.
  "/route": `<button id="knop">Details</button><div id="paneel" hidden>Details van de regeling</div><script>document.getElementById('knop').onclick = () => { history.pushState({}, '', '/route/details'); document.getElementById('paneel').hidden = false; };</script>`,
  // A menu in a shadow root, with links, a button and an element that only a tabindex makes operable.
  "/schaduw": `<button id="knop">Menu</button><x-menu id="menu" hidden></x-menu>
<script>const host = document.getElementById('menu'); const root = host.attachShadow({ mode: 'open' }); root.innerHTML = '<ul><li><a href="/a">Afval</a></li><li><a href="/b">Belasting</a></li></ul><button>Sluiten</button><span tabindex="0">Meer</span>'; document.getElementById('knop').onclick = () => { host.hidden = false; };</script>`,
  // A newsletter form far down the page, under a strip at the top that moves on by itself: the strip changes while the recipe types.
  "/nieuwsbrief": `<div id="strook">${Array.from({ length: 400 }, (_, index) => `<p class="dia"${index === 0 ? "" : " hidden"}>Bericht ${index + 1}</p>`).join("")}</div>${LONG}
<section id="nieuwsbrief"><h2>Nieuwsbrief</h2><form id="formulier" action="/nieuwsbrief"><label for="email">E-mailadres</label> <input id="email" type="email"> <button type="submit">Aanmelden</button></form></section><footer style="height:600px">Voet</footer>
<script>let at = 0; const slides = document.querySelectorAll('.dia'); setInterval(() => { slides[at].hidden = true; at = (at + 1) % slides.length; slides[at].hidden = false; }, 30);</script>`,
  // A fixed bar of 150 pixels at the top, and a button "Meer laden" under a list that grows by 680 pixels right above it: with the bar the two do not fit in one window.
  "/meer": `<header style="position:fixed;top:0;left:0;right:0;height:150px;background:#333;color:#fff">Kop</header>${LONG}<ul id="lijst"></ul><button id="meer" style="height:40px">Meer laden</button>${LONG}
<script>document.getElementById("meer").onclick = () => { const item = document.createElement("li"); item.id = "nieuw"; item.style.height = "680px"; item.textContent = "Nieuw"; document.getElementById("lijst").append(item); };</script>`,
  // A form taller than the window without a fieldset: typing shows a message right next to the field, and suggestions are added at
  // the end of the page, pointed to with aria-controls.
  "/lang": `${LONG}<form id="f"><div style="height:1000px"></div><label for="e">E-mail</label><input id="e" type="email" aria-controls="lijst" oninput="document.getElementById('fout').hidden = false; document.body.insertAdjacentHTML('beforeend', '<ul id=lijst><li>Voorstel</li></ul>')"><p id="fout" hidden>Vul een geldig e-mailadres in</p></form>`,
  // A mega menu right under the button in the header, taller than the window.
  "/mega": `<header style="height:60px"><button id="knop">Menu</button></header><nav id="menu" hidden style="height:1400px;background:#036;color:#fff"><a href="/">Onderwerpen</a></nav>${LONG}
<script>document.getElementById('knop').onclick = () => { document.getElementById('menu').hidden = false; };</script>`,
};
const PIXEL = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082", "hex");
let cases: Server;
let casesOrigin: string;

before(async () => {
  site = await startServer();
  browser = await launchBrowser();
  run = tempDir("loep-recipe-effect-");
  cases = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://site");
    if (url.pathname === "/foto") return void response.writeHead(200, { "content-type": "image/png" }).end(PIXEL);
    const body = CASES[url.pathname.startsWith("/route") ? "/route" : url.pathname];
    if (!body) return void response.writeHead(404).end();
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(`<!doctype html><html lang="nl"><head><meta charset="utf-8"><title>Geval</title><style>body{margin:0}</style></head><body>${body}</body></html>`);
  });
  await new Promise<void>((resolve) => cases.listen(0, "127.0.0.1", resolve));
  casesOrigin = `http://127.0.0.1:${(cases.address() as AddressInfo).port}`;
});

after(async () => {
  await browser.close();
  await site.close();
  cases.closeAllConnections();
  await new Promise((resolve) => cases.close(resolve));
  rmSync(run, { recursive: true, force: true });
});

const env = (): Env => ({ browser, runDir: run, scope: { hosts: [new URL(site.origin).host], baseUrl: `${site.origin}/`, strict: false }, politeness: new Politeness(0), limits: { ...DEFAULT_DAEMON_LIMITS, navigationDelayMs: 0 } });

const recipe = (selectors: string[], options: { type?: string; width?: number; height?: number } = {}): Recipe => ({
  id: "test",
  name: "component-test",
  savedBy: "test",
  savedAt: "2026-12-09T00:00:00.000Z",
  url: null,
  domSha256: null,
  start: { url: `${site.origin}/effects.html`, width: options.width ?? 1280, height: options.height ?? 800, scheme: "light" },
  steps: selectors.map((selector) => (options.type && selector === "#zoekveld" ? { command: "type", args: [options.type], options: {}, target: [selector] } : { command: "click", args: [], options: {}, target: [selector] })),
});

/** `post` is what the replay checks; null for a recipe whose effect is judged against another postcondition below. */
async function replayed<T>(steps: string[], post: Postcondition | null, work: (replay: CleanReplay & { effect: Effect }) => Promise<T>, options: { type?: string } = {}): Promise<T> {
  const replay = await replayFromClean(env(), recipe(steps, options), post);
  try {
    assert.equal(replay.ok, true, replay.reasonNl ?? "");
    assert.ok(replay.effect, "the replay records what changed");
    return await work(replay as CleanReplay & { effect: Effect });
  } finally {
    await replay.surface?.context.close();
  }
}

const context = { endType: "effecten", pageTypes: ["effecten"], siteWide: false };

test("a menu that opens after the footer is what changed, and its picture shows it, whatever the postcondition", async () => {
  for (const post of [{ kind: "text-visible", text: "Inloggen bij Mijn Testsite" }, { kind: "visible", selector: "#menu" }] as Postcondition[]) {
    await replayed(["#menuknop"], post, async ({ effect, surface }) => {
      assert.deepEqual(effect.appeared.map((entry) => entry.path.join(" ")), ["#menu"]);
      // The button whose label became "Sluit menu" counts as a control that was not there, as the sweep always counted it.
      assert.deepEqual(effect.controls, ["Sluit menu", "Home", "Nieuws", "Contact"]);
      assert.equal(effect.postInChange, true);
      assert.ok(effect.region && effect.region.y > 2000, `the change lies far down the page: ${JSON.stringify(effect.region)}`);
      assert.equal(effectRefusalNl(effect, post, context), null);
      const framing = await frameState(surface!.page, post);
      assert.equal(framing.inPicture, true);
      assert.equal(framing.controlInPicture, false, "the button that opened it stays at the top");
      const shown = await surface!.page.evaluate(() => {
        const rect = document.getElementById("menu")!.getBoundingClientRect();
        return rect.top >= 0 && rect.bottom <= innerHeight;
      });
      assert.equal(shown, true, "the menu is in the window");
    });
  }
});

test("a button that only changes itself is refused, and so is a recipe that ends closed", async () => {
  await replayed(["#alleen-zelf"], { kind: "text-visible", text: "Ingedrukt" }, async ({ effect }) => {
    assert.equal(effect.appearedCount, 0);
    assert.deepEqual(effect.control?.changed, ["class", "tekst"]);
    assert.match(effectRefusalNl(effect, { kind: "text-visible", text: "Ingedrukt" }, context) ?? "", /niets nieuws zichtbaar geworden en is niets opengegaan\. Alleen button "Ingedrukt" veranderde \(class, tekst\)/);
  });
  await replayed(["#uitleg > summary"], null, async ({ effect }) => {
    assert.match(effectRefusalNl(effect, { kind: "visible", selector: "#uitleg" }, context) ?? "", /Het recept eindigt dus dicht/);
  });
});

test("typing that only brings a clear button next to the field is no effect", async () => {
  await replayed(["#zoekveld"], { kind: "value", selector: "#zoekveld" }, async ({ effect, surface }) => {
    assert.equal(effect.appearedCount, 0);
    assert.equal(effect.companions, 1);
    // As a process, the field is what the picture shows.
    assert.equal((await frameState(surface!.page, { kind: "value", selector: "#zoekveld" })).inPicture, true);
    assert.match(effectRefusalNl(effect, { kind: "text-visible", text: "Zoek" }, context) ?? "", /Alleen input kreeg een waarde\. Wat bij het veld verscheen, zoals een knop om het te wissen of een teller, telt niet als resultaat\. Een ingevuld veld is een proces/);
  }, { type: "search" });
});

test("a switch for the colours and a play button are an effect, though nothing appears", async () => {
  await replayed(["#contrast"], { kind: "visible", selector: "body.donker" }, async ({ effect }) => {
    assert.equal(effect.appearedCount, 0);
    assert.ok(effect.restyled > 0);
    assert.equal(effectRefusalNl(effect, { kind: "visible", selector: "body.donker" }, context), null);
  });
  await replayed(["#afspelen"], null, async ({ effect }) => {
    assert.deepEqual(effect.flipped.map((flip) => [flip.attribute, flip.to]), [["paused", "false"]]);
    assert.equal(effectRefusalNl(effect, { kind: "visible", selector: "#afspelen" }, context), null);
  });
});

test("a tip that shows on hover inside the operated mark, and a gallery that turns inside the operated block, are an effect", async () => {
  const replay = await replayFromClean(env(), { ...recipe(["#info"]), steps: [{ command: "hover", args: [], options: {}, target: ["#info"] }] }, { kind: "text-visible", text: "Op feestdagen zijn wij dicht" });
  try {
    assert.equal(replay.ok, true, replay.reasonNl ?? "");
    assert.equal(effectRefusalNl(replay.effect!, { kind: "text-visible", text: "Op feestdagen zijn wij dicht" }, context), null);
    assert.equal(replay.effect!.postInChange, true);
  } finally {
    await replay.surface?.context.close();
  }
  await replayed(["#galerij"], { kind: "text-visible", text: "Tweede foto" }, async ({ effect }) => {
    assert.equal(effectRefusalNl(effect, { kind: "text-visible", text: "Tweede foto" }, context), null);
  });
});

test("a link to an anchor or with a query stays on its page; one to another page leaves it", async () => {
  for (const link of ["#anker", "#filter"]) {
    await replayed([link], null, async ({ effect }) => {
      assert.equal(effect.url.pathChanged, false, link);
    });
  }
  await replayed(["#weg"], null, async ({ effect }) => {
    assert.equal(effect.url.pathChanged, true);
    assert.match(effectRefusalNl(effect, { kind: "visible", selector: "main" }, { endType: null, pageTypes: ["effecten"], siteWide: false }) ?? "", /het recept eindigt op .*notice\.html, niet op de pagina waar de eigen stappen begonnen/);
    assert.equal(effectRefusalNl(effect, { kind: "visible", selector: "main" }, { endType: "nieuws", pageTypes: ["effecten", "nieuws"], siteWide: false }), null, "a page type the component also stands on");
  });
});

test("a postcondition about the label of a toggle that changed with what it opened is tied to the change", async () => {
  for (const post of [{ kind: "text-visible", text: "Sluit menu" }, { kind: "visible", selector: "#menuknop.open" }] as Postcondition[]) {
    await replayed(["#menuknop"], post, async ({ effect }) => {
      assert.equal(effect.postInChange, true);
      assert.equal(effectRefusalNl(effect, post, context), null);
    });
  }
});

test("on the test site the menu after the footer is pictured open, with a text postcondition, and stays a defect of the order", async () => {
  const fixture = await startFixture({ ports: { defect: 0, clean: 0, thirdParty: 0 }, logFile: join(run, "server.log") });
  try {
    const origin = fixture.origins.defect;
    const menu: Recipe = {
      id: "menu",
      name: "component-menu-smal",
      savedBy: "test",
      savedAt: "2026-12-09T00:00:00.000Z",
      url: null,
      domSha256: null,
      start: { url: `${origin}/`, width: 360, height: 740, scheme: "light" },
      steps: [
        { command: "click", args: [], options: {}, target: ["#cookiemelding > div:nth-of-type(2) > button:nth-of-type(3)"] },
        { command: "click", args: [], options: {}, target: ["#top > div:nth-of-type(1) > header > button"] },
      ],
    };
    const post: Postcondition = { kind: "text-visible", text: "Inloggen bij Mijn Lindewaard" };
    const scope = { hosts: [new URL(origin).host, new URL(fixture.origins.thirdParty).host], baseUrl: `${origin}/`, strict: false };
    const replay = await replayFromClean({ ...env(), scope }, menu, post);
    try {
      assert.equal(replay.ok, true, replay.reasonNl ?? "");
      const effect = replay.effect!;
      assert.equal(effect.appeared[0]?.path.join(" "), "#mobiel-menu");
      assert.equal(effectRefusalNl(effect, post, { endType: "start", pageTypes: ["start"], siteWide: false }), null);
      const page = replay.surface!.page;
      const framing = await frameState(page, post);
      assert.equal(framing.inPicture, true);
      assert.ok(framing.region!.y > framing.window.height * 2, `the menu opens far below the first window: ${framing.region!.y}`);
      // In the picture: the link to log in, not the top of the page.
      const shown = await page.evaluate(() => {
        const link = [...document.querySelectorAll("#mobiel-menu a")].find((element) => element.textContent?.includes("Inloggen bij Mijn Lindewaard"))!.getBoundingClientRect();
        const button = document.querySelector("#top header button")!.getBoundingClientRect();
        return { link: link.top >= 0 && link.bottom <= innerHeight, button: button.bottom > 0 && button.top < innerHeight };
      });
      assert.deepEqual(shown, { link: true, button: false });
      assert.equal(regionPlaceNl(framing.region, framing.pageHeight, framing.window.height), "onderaan de pagina");
      // The button and the menu do not fit in one window: the picture rightly shows the menu, says where the button is,
      // and is no gap of the sweep.
      assert.deepEqual([framing.controlInPicture, framing.controlFits], [false, false]);
      assert.ok(framing.controlRegion && framing.controlRegion.y < framing.window.height, `the button is at the top: ${JSON.stringify(framing.controlRegion)}`);
      const picture = { ...framing, heldAfterPicture: true };
      assert.match(pictureNoteNl(picture), /^ Het beeld is gemaakt onderaan de pagina, \d+ pixels van boven\. Het element van de laatste stap van het recept staat niet in beeld: het staat \d+ pixels hoger op de pagina en past niet samen met wat het recept veranderde in één beeld\. Het beeld toont wat het recept veranderde\.$/);
      assert.equal(missedInPicture({ picture }), null);
    } finally {
      await replay.surface?.context.close();
    }
    // Without the defect the menu opens right under its button in the header: both in the picture, at the top of the page.
    const clean = fixture.origins.clean;
    const cleanMenu: Recipe = { ...menu, start: { ...menu.start!, url: `${clean}/` }, steps: [menu.steps[0]!, { command: "click", args: [], options: {}, target: ["#top > div:nth-of-type(3) > header > button"] }] };
    const cleanScope = { hosts: [new URL(clean).host, new URL(fixture.origins.thirdParty).host], baseUrl: `${clean}/`, strict: false };
    const visible: Postcondition = { kind: "visible", selector: "#mobiel-menu" };
    const cleanReplay = await replayFromClean({ ...env(), scope: cleanScope }, cleanMenu, visible);
    try {
      assert.equal(cleanReplay.ok, true, cleanReplay.reasonNl ?? "");
      const framing = await frameState(cleanReplay.surface!.page, visible);
      assert.deepEqual([framing.inPicture, framing.controlInPicture, framing.controlFits], [true, true, true]);
      assert.equal(pictureNoteNl({ ...framing, heldAfterPicture: true }), "");
    } finally {
      await cleanReplay.surface?.context.close();
    }
  } finally {
    await fixture.close();
  }
});

test("a picture waits for the image in a layer that just opened", async () => {
  await replayed(["#plaatje"], { kind: "visible", selector: "#laag" }, async ({ surface }) => {
    const page = surface!.page;
    await frameState(page, { kind: "visible", selector: "#laag" });
    assert.equal(await page.evaluate(() => document.querySelector<HTMLImageElement>("#laag img")!.complete), false, "the image is still on its way");
    await waitForPictures(page);
    assert.deepEqual(await page.evaluate(() => [document.querySelector<HTMLImageElement>("#laag img")!.complete, document.querySelector<HTMLImageElement>("#laag img")!.naturalWidth > 0]), [true, true]);
  });
});

const caseEnv = (): Env => ({ ...env(), scope: { hosts: [new URL(casesOrigin).host], baseUrl: `${casesOrigin}/`, strict: false } });
const caseRecipe = (path: string, steps: Recipe["steps"]): Recipe => ({ ...recipe([]), start: { url: `${casesOrigin}${path}`, width: 1280, height: 800, scheme: "light" }, steps });
const click = (selector: string): Recipe["steps"][number] => ({ command: "click", args: [], options: {}, target: [selector] });
const typeIn = (selector: string, kind: string): Recipe["steps"][number] => ({ command: "type", args: [kind], options: {}, target: [selector] });

async function onCase<T>(path: string, steps: Recipe["steps"], post: Postcondition, work: (replay: CleanReplay & { effect: Effect }) => Promise<T>): Promise<T> {
  const replay = await replayFromClean(caseEnv(), caseRecipe(path, steps), post);
  try {
    assert.equal(replay.ok, true, replay.reasonNl ?? "");
    assert.ok(replay.effect, replay.effectUnknownNl ?? "the replay records what changed");
    return await work(replay as CleanReplay & { effect: Effect });
  } finally {
    await replay.surface?.context.close();
  }
}

/** Whether the element stands in the window now. */
const inWindow = (page: import("playwright").Page, selector: string): Promise<boolean> =>
  page.evaluate((query) => {
    const rect = document.querySelector(query)!.getBoundingClientRect();
    return rect.top < innerHeight && rect.bottom > 0 && rect.left < innerWidth && rect.right > 0;
  }, selector);

test("a message or a suggestion that typing brings next to the field is an effect; only the field's own clear button or counter is not", async () => {
  const message: Postcondition = { kind: "text-visible", text: "Vul een geldig e-mailadres in" };
  await onCase("/melding", [typeIn("#email", "invalid-email")], message, async ({ effect }) => {
    assert.deepEqual([effect.appearedCount, effect.companions], [1, 0]);
    assert.equal(effectRefusalNl(effect, message, context), null);
  });
  const suggestion: Postcondition = { kind: "text-visible", text: "Paspoort aanvragen" };
  await onCase("/suggestie", [typeIn("#q", "search")], suggestion, async ({ effect }) => {
    assert.deepEqual([effect.appearedCount, effect.companions], [1, 0]);
    assert.equal(effectRefusalNl(effect, suggestion, context), null);
  });
});

test("a page that draws itself again, or opens a backdrop, is pictured on the menu after its footer", async () => {
  const text: Postcondition = { kind: "text-visible", text: "Inloggen onderaan" };
  await onCase("/opnieuw", [click("#knop")], text, async ({ effect, surface }) => {
    assert.ok(effect.region && effect.region.height <= 400 && effect.region.y > 2000, `the region is the menu, not the page drawn again: ${JSON.stringify(effect.region)}`);
    const framing = await frameState(surface!.page, text);
    assert.equal(framing.inPicture, true);
    assert.equal(await inWindow(surface!.page, "#menu"), true);
  });
  const expanded: Postcondition = { kind: "expanded", selector: "#knop" };
  await onCase("/achtergrond", [click("#knop")], expanded, async ({ effect, surface }) => {
    assert.ok(effect.region && effect.region.height <= 400 && effect.region.y > 2000, `the backdrop is no part of the region: ${JSON.stringify(effect.region)}`);
    const framing = await frameState(surface!.page, expanded);
    assert.equal(framing.inPicture, true);
    assert.equal(await inWindow(surface!.page, "#menu"), true);
  });
});

test("the picture shows a change only when what the postcondition names is in the window, not when the box around the change is", async () => {
  const post: Postcondition = { kind: "text-visible", text: "Inloggen buiten beeld" };
  await onCase("/buiten", [click("#knop")], post, async ({ surface }) => {
    const framing = await frameState(surface!.page, post);
    assert.equal(await inWindow(surface!.page, "#laag"), true, "what appeared is in the window");
    assert.equal(framing.inPicture, false, "the text the postcondition names is not");
  });
});

test("a text that is hidden on the page many times before is still found in what the recipe opened", async () => {
  const post: Postcondition = { kind: "text-visible", text: "Contact" };
  await onCase("/vaak", [click("#knop")], post, async ({ effect }) => {
    assert.equal(effect.postInChange, true);
    assert.equal(effectRefusalNl(effect, post, context), null);
  });
});

test("a picture does not wait for lazy images that a strip clips away", async () => {
  const post: Postcondition = { kind: "visible", selector: "#laag" };
  await onCase("/strook", [click("#knop")], post, async ({ surface }) => {
    await frameState(surface!.page, post);
    const started = Date.now();
    await waitForPictures(surface!.page);
    assert.ok(Date.now() - started < 1500, `waited ${Date.now() - started} ms`);
  });
});

test("a route a single-page app sets on a path of no page type stays on the page", async () => {
  const post: Postcondition = { kind: "text-visible", text: "Details van de regeling" };
  await onCase("/route", [click("#knop")], post, async ({ effect }) => {
    assert.deepEqual([effect.url.pathChanged, effect.pageReplaced], [true, false]);
    assert.equal(effectRefusalNl(effect, post, { endType: null, pageTypes: ["effecten"], siteWide: false }), null);
  });
});

test("what a menu in a shadow root opened is the list the sweep always counted", async () => {
  const post: Postcondition = { kind: "visible", selector: "#menu" };
  const { surface } = await openSurface(caseEnv(), { url: `${casesOrigin}/schaduw`, width: 1280, height: 800, scheme: "light" });
  let counted: string[];
  try {
    const before = new Set((await call<Control[]>(surface.page, "hoverTargets")).map(controlKey));
    await surface.page.click("#knop");
    counted = (await call<Control[]>(surface.page, "hoverTargets")).filter((control) => !before.has(controlKey(control))).map((control) => (control.text || control.ariaLabel || control.tag).slice(0, 60));
  } finally {
    await surface.context.close();
  }
  assert.deepEqual(counted, ["Afval", "Belasting", "Sluiten", "Meer"]);
  await onCase("/schaduw", [click("#knop")], post, async ({ effect }) => {
    assert.deepEqual(effect.controls, counted);
  });
});

test("a tall menu under the button in the header is pictured from the top, with the button", async () => {
  const post: Postcondition = { kind: "visible", selector: "#menu" };
  await onCase("/mega", [click("#knop")], post, async ({ surface }) => {
    const framing = await frameState(surface!.page, post);
    assert.deepEqual([framing.tall, framing.inPicture, framing.controlInPicture], [true, true, true]);
    assert.equal(await surface!.page.evaluate(() => scrollY), 0);
  });
});

test("a recipe that only fills in a field is pictured on the field and its form, not on what moved by itself meanwhile", async () => {
  const post: Postcondition = { kind: "value", selector: "#email" };
  await onCase("/nieuwsbrief", [typeIn("#email", "email")], post, async ({ effect, surface }) => {
    assert.ok(effect.appearedCount > 0, "the strip at the top moved on while the recipe typed");
    assert.equal(effect.postInChange, true);
    const form = await surface!.page.evaluate(() => {
      const rect = document.getElementById("formulier")!.getBoundingClientRect();
      return { y: Math.round(rect.top + scrollY), height: Math.round(rect.height) };
    });
    assert.ok(effect.region && effect.region.y === form.y && effect.region.height === form.height, `the region is the form: ${JSON.stringify(effect.region)}, form ${JSON.stringify(form)}`);
    const framing = await frameState(surface!.page, post);
    assert.deepEqual([framing.inPicture, framing.controlInPicture, framing.controlFits], [true, true, true]);
    assert.equal(await inWindow(surface!.page, "#email"), true, "the filled field is in the window");
    assert.equal(await inWindow(surface!.page, "#formulier button"), true, "and so is the rest of its form");
  });
});

test("a control that does not fit with what changed below a fixed bar is no gap and the state goes to the reviewer", async () => {
  const post: Postcondition = { kind: "visible", selector: "#nieuw" };
  await onCase("/meer", [click("#meer")], post, async ({ surface }) => {
    await frameState(surface!.page, post);
    const framing = await frameState(surface!.page, post);
    assert.equal(framing.inPicture, true);
    assert.equal(framing.controlFits, false, "680 and 40 pixels do not fit in 800 below a bar of 150");
    const picture = { ...framing, heldAfterPicture: true };
    assert.equal(missedInPicture({ picture }), null, "what changed is in the picture: no gap, and no tile taken from the reviewer");
    assert.equal(pictureOwedNl({ picture }), null, "and no new picture at every sweep");
  });
});

test("a filled field in a form taller than the window is pictured with the message next to it and the list it points to", async () => {
  const post: Postcondition = { kind: "value", selector: "#e" };
  await onCase("/lang", [typeIn("#e", "invalid-email")], post, async ({ effect, surface }) => {
    const boxes = await surface!.page.evaluate(() => Object.fromEntries(["e", "fout", "lijst"].map((id) => {
      const rect = document.getElementById(id)!.getBoundingClientRect();
      return [id, { top: Math.round(rect.top + scrollY), bottom: Math.round(rect.bottom + scrollY) }];
    })));
    const region = effect.region!;
    const holds = (id: string): boolean => region.y <= boxes[id]!.top && region.y + region.height >= boxes[id]!.bottom;
    assert.deepEqual([holds("e"), holds("fout"), holds("lijst")], [true, true, true], JSON.stringify({ region, boxes }));
    const framing = await frameState(surface!.page, post);
    assert.equal(framing.inPicture, true, JSON.stringify(framing));
    assert.equal(await inWindow(surface!.page, "#e"), true);
    assert.equal(await inWindow(surface!.page, "#fout"), true);
  });
});

test("a postcondition that holds before the steps fails the replay, and with stepsWhenHeld the steps still run so their effect is known", async () => {
  // The button itself is visible on the fresh page: the postcondition proves nothing.
  const post: Postcondition = { kind: "visible", selector: "#menuknop" };
  const plain = await replayFromClean(env(), recipe(["#menuknop"]), post);
  try {
    assert.equal(plain.ok, false);
    assert.ok(plain.reasonNl?.startsWith(HELD_BEFORE_NL), plain.reasonNl ?? "");
    assert.equal(plain.effect, undefined, "without the option the steps do not run");
  } finally {
    await plain.surface?.context.close();
  }
  const measured = await replayFromClean(env(), recipe(["#menuknop"]), post, {}, undefined, undefined, { stepsWhenHeld: true });
  try {
    assert.equal(measured.ok, false);
    assert.equal(measured.reasonNl, plain.reasonNl);
    assert.deepEqual(measured.effect?.appeared.map((entry) => entry.path.join(" ")), ["#menu"]);
  } finally {
    await measured.surface?.context.close();
  }
});
