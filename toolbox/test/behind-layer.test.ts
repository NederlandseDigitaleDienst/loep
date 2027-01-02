import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright";
import { INPAGE_PATH, launchBrowser, loadPage, newContext } from "../src/browser/session.ts";
import { languagesOf } from "../src/instruments/languages.ts";
import { behindLayer, breaksSequence, type BehindLayer } from "../src/instruments/order.ts";

/** What lies behind a menu over the whole window (1.3.2), and the short texts of links in another language (3.1.2), in a real browser. */

const MENU = '<nav id="menu" aria-label="Hoofdmenu"><ul><li><a href="/wonen">Wonen</a></li><li><a href="/afval">Afval</a></li></ul></nav>';
const BUTTON = '<button id="knop" aria-expanded="true">Menu</button>';
const CONTENT = `<main id="inhoud"><h1>Welkom in Kastanjehof</h1><p>Het stadhuis is open van negen tot vijf.</p>${"<p>Een alinea tekst.</p>".repeat(30)}<a href="/contact">Contact</a></main>`;
const SKIP = '<a class="sla-over" href="#inhoud">Naar de inhoud</a>';
const STYLE = "body{margin:0;font:16px/1.5 Arial;background:#fff}header{height:60px}.sla-over{position:absolute;transform:translateY(-300%)}#menu{position:fixed;inset:60px 0 0 0;background:#fff;z-index:5}.half #menu{inset:60px 50% 0 0}.glas #menu{background:rgba(255,255,255,.4)}";
const PAGES: Record<string, string> = {
  "/achteraan": `${SKIP}<header>${BUTTON}</header>${CONTENT}${MENU}`,
  "/aansluitend": `${SKIP}<header>${BUTTON}${MENU}</header>${CONTENT}`,
  "/inert": `${SKIP}<header>${BUTTON}</header><div inert>${CONTENT}</div>${MENU}`,
  "/verborgen": `<header>${BUTTON}</header><div style="display:none">${CONTENT}</div>${MENU}`,
  "/half": `<div class="half"><header>${BUTTON}</header>${CONTENT}${MENU}</div>`,
  "/glas": `<div class="glas"><header>${BUTTON}</header>${CONTENT}${MENU}</div>`,
  "/dialoog": `<header>${BUTTON}</header>${CONTENT}<dialog id="venster" style="inset:0;width:100%;height:100%;max-width:none;max-height:none;border:0;padding:0"><h2>Menu</h2><a href="/wonen">Wonen</a></dialog><script>document.getElementById("venster").showModal()</script>`,
  "/gewoon": `<header>${BUTTON}</header>${CONTENT}`,
  "/schaduw": `<header>${BUTTON}</header>${CONTENT}<site-menu></site-menu><script>customElements.define("site-menu",class extends HTMLElement{connectedCallback(){this.attachShadow({mode:"open"}).innerHTML='<style>nav{position:fixed;inset:0;background:#fff}</style><nav><a href="/wonen">Wonen</a></nav>'}})</script>`,
  "/talen": '<header><a href="/en" hreflang="en">English</a> <a href="/de" lang="de">Deutsch</a> <a href="/fr"><span lang="fr">Français</span></a> <a href="/tr" aria-label="Türkçe">TR</a> <a href="/es"><img alt="Español" width="20" height="10" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="></a> <a hidden href="/pl">Polski</a> <button>Read more</button> <a href="/x">Lees meer</a></header>',
};

let browser: Browser;
before(async () => void (browser = await launchBrowser()));
after(async () => browser.close());

async function open(path: string): Promise<Page> {
  const context = await newContext(browser, { viewport: { width: 360, height: 740 } });
  await context.addInitScript({ path: INPAGE_PATH });
  await context.route("**/*", (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: `<!doctype html><html lang="nl"><title>Proef</title><style>${STYLE}</style><body>${PAGES[new URL(route.request().url()).pathname] ?? ""}</body></html>` }));
  const page = await context.newPage();
  await loadPage(page, `http://kastanjehof.test${path}`);
  return page;
}
async function behind(path: string, focus: string | null = null): Promise<BehindLayer | null> {
  const page = await open(path);
  const found = await behindLayer(page, focus ? [focus] : null);
  await page.context().close();
  return found;
}

test("a menu at the end of the code over the whole window: the page is read before it, unless focus went in", async () => {
  const found = (await behind("/achteraan"))!;
  assert.ok(found.share >= 0.8 && found.solidShare >= 0.8, JSON.stringify(found));
  assert.deepEqual([found.layer.path, found.button!.path, found.focusInLayer], [["#menu"], ["#knop"], false]);
  assert.equal(found.examples[0]!.text, "Welkom in Kastanjehof", "not the skip link, which stands above the window");
  assert.equal(found.betweenButtonAndLayer, found.behind.exposed.text, "what stands below the window is read too");
  assert.equal(breaksSequence(found), true);
  const inside = (await behind("/achteraan", "#menu > ul > li:nth-of-type(1) > a"))!;
  assert.deepEqual([inside.focusInLayer, breaksSequence(inside)], [true, false]);
  const shadow = (await behind("/schaduw"))!;
  assert.equal(breaksSequence(shadow), true, "the menu is in a shadow tree");
});

test("a menu right after its button: the page can still be read, and the order is right", async () => {
  const found = (await behind("/aansluitend"))!;
  assert.ok(found.behind.exposed.text > 30);
  assert.deepEqual([found.betweenButtonAndLayer, found.amongLayer, breaksSequence(found)], [0, 0, false]);
});

test("a page that is inert or behind a modal dialog of the browser is closed off", async () => {
  for (const path of ["/inert", "/dialoog"]) {
    const found = (await behind(path))!;
    assert.deepEqual(found.behind.exposed, { text: 0, controls: 0 }, path);
    assert.ok(found.behind.closedOff.text > 30, path);
  }
});

test("no layer, a layer over half the window and a page that is not shown give nothing; a layer that shines through says so", async () => {
  for (const path of ["/gewoon", "/half", "/verborgen"]) assert.equal(await behind(path), null, path);
  const glass = (await behind("/glas"))!;
  assert.deepEqual([glass.solidShare, breaksSequence(glass)], [0, false]);
});

test("the short texts of links and buttons come with the lang that holds for the text itself", async () => {
  const page = await open("/talen");
  const { found, examined } = (await languagesOf(page, { blocks: "page" })).shortNames!;
  await page.context().close();
  assert.equal(examined, 7, "a hidden link is not looked at");
  assert.deepEqual(found.map((item) => [item.text, item.declared, item.kind]), [["English", "nl", "tekst"], ["Deutsch", "de", "tekst"], ["Français", "fr", "tekst"], ["Türkçe", "nl", "aria-label"], ["Español", "nl", "alt"], ["Read more", "nl", "tekst"]]);
  assert.equal(found[0]!.hreflang, "en");
});
