import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright";
import { startFixture, type FixtureServer } from "../fixtures/serve.ts";
import { call } from "../src/browser/call.ts";
import { INPAGE_PATH, launchBrowser, loadPage, newContext, settlePage } from "../src/browser/session.ts";
import { MINIMUM_TARGET, tooClose } from "../src/instruments/target.ts";

// WCAG 2.5.8 excepts a target in a sentence, or one whose size the line-height of other text constrains.
// A link that is alone in its li or span is in no sentence: page numbers in a list are measured (#840).

interface Measured {
  tag: string;
  text: string;
  path: string[];
  box: { x: number; y: number; width: number; height: number };
  width: number;
  height: number;
  inlineInText: boolean;
}

let fixture: FixtureServer;
let dir: string;
let browser: Browser;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "loep-target-inline-"));
  // Random ports: a live measurement may hold the default ones.
  fixture = await startFixture({ ports: { defect: 0, clean: 0, thirdParty: 0 }, logFile: join(dir, "server.log") });
  browser = await launchBrowser();
});

after(async () => {
  await browser.close();
  await fixture.close();
  rmSync(dir, { recursive: true, force: true });
});

async function open(): Promise<Page> {
  const context = await newContext(browser, { writes: null });
  await context.addInitScript({ path: INPAGE_PATH });
  return context.newPage();
}

async function measure(url: string): Promise<Measured[]> {
  const page = await open();
  try {
    await loadPage(page, url);
    await settlePage(page);
    return await call<Measured[]>(page, "targetSizes");
  } finally {
    await page.context().close();
  }
}

const small = (target: Measured): boolean => !target.inlineInText && (target.width < MINIMUM_TARGET || target.height < MINIMUM_TARGET);

test("Lindewaard: the page numbers are measured, too small and too close to each other", async () => {
  const targets = await measure(`${fixture.origins.defect}/nieuws/`);
  const pages = targets.filter((target) => /^Pagina \d$/.test(target.text));
  assert.equal(pages.length, 3, "the three page numbers are targets");
  for (const target of pages) {
    assert.equal(target.inlineInText, false, `${target.text} is alone in its li, in no sentence`);
    assert.ok(small(target), `${target.text} is smaller than ${MINIMUM_TARGET} pixels`);
    assert.notEqual(tooClose(target, targets), null, `${target.text} is too close to the next page number`);
  }
  // The page numbers are plain inline links in a li: the case of #840. Their exact size follows the fonts of the system (18x17 on macOS, 18.2x17 on Linux).
  assert.ok(pages.every((target) => target.width < MINIMUM_TARGET && target.height < MINIMUM_TARGET), pages.map((target) => `${target.width}x${target.height}`).join(", "));
  // A link in a sentence keeps its exception: "Bel 14 0345 of stuur een bericht".
  assert.equal(targets.find((target) => target.text === "14 0345")?.inlineInText, true);
});

test("Berkenveen: no target that is too small and too close, on the news list or elsewhere", async () => {
  for (const path of ["/nieuws/", "/", "/sitemap.html", "/raadsvergadering.html", "/zoeken.html", "/contact.html"]) {
    const targets = await measure(`${fixture.origins.clean}${path}`);
    const rows = targets.filter(small).filter((target) => tooClose(target, targets) !== null);
    assert.deepEqual(rows.map((target) => `${target.text} ${target.width}x${target.height}`), [], `${path} has no row`);
    if (path === "/nieuws/") assert.ok(targets.some((target) => /^Pagina \d$/.test(target.text) && target.width >= MINIMUM_TARGET && target.height >= MINIMUM_TARGET), "the page numbers of Berkenveen are measured and large enough");
  }
});

test("only a link with text of its block on the same line counts as inline", async () => {
  const page = await open();
  try {
    await page.setContent(`<!doctype html><html lang="nl"><head><style>
.verborgen { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }
.rij { display: flex; gap: 4px; list-style: none; padding: 0; }
.rij li { display: block; }
</style></head><body>
<p id="zin">Lees <a href="/a" id="in-zin">hier</a> verder.</p>
<ul class="rij"><li><a href="/1" id="los-1">1</a></li><li><a href="/2" id="los-2"><span class="verborgen">Pagina </span>2</a></li></ul>
<span><a href="/s" id="in-span">Alleen</a></span>
<p><a href="/x" id="streep-1">Privacy</a> | <a href="/y" id="streep-2">Cookies</a></p>
<ul><li>Telefoon: <a href="tel:140345" id="na-label">14 0345</a></li></ul>
<p><span class="verborgen">Ga naar</span> <a href="/z" id="alleen-verborgen">Volgende</a></p>
<p>Een lange regel tekst die doorloopt.<br><a href="/w" id="eigen-regel">Op een eigen regel</a></p>
<p><button>Knop</button> <a href="/k" id="naast-knop">Link</a></p>
<p><a href="/11" id="nummer-11">11</a> <span aria-current="page">Pagina 12</span> <a href="/13" id="nummer-13">13</a></p>
<p><span aria-hidden="true">chevron_right</span><a href="/v" id="icoon">Volgende</a></p>
<p><span style="position: relative; left: -10000px">Ga naar pagina</span><a href="/b" id="buiten-beeld">Volgende</a></p>
<p style="width: 90px">Lees het hele bericht over de <a href="/f" id="omgebroken">fietsenstalling</a></p>
<p id="lang">${"<span>x</span>".repeat(600)} Lees <a href="/d" id="ver-weg">dit</a></p>
<p><x-zin><a href="/c" id="in-component">hier</a></x-zin></p>
<p><x-leeg><a href="/l" id="component-zonder-tekst">Alleen</a></x-leeg></p>
<p><span style="display: inline-block; width: 1px; height: 1px; overflow: hidden">Ga naar</span> <a href="/g" id="verborgen-in-lijn">Volgende</a></p>
<p>Onderwerpen: <a href="/o1" id="onderwerp-1">afval</a>, <a href="/o2" id="onderwerp-2">wonen</a>, <a href="/o3" id="onderwerp-3">werk</a></p>
<p>Volg ons: <a href="/f" id="icoon-1"><svg width="16" height="16" aria-hidden="true"></svg><span class="verborgen">Facebook</span></a> <a href="/m" id="icoon-2"><span aria-hidden="true">mail</span><span class="verborgen">Mail</span></a></p>
<p>Lees het <span style="float: right; width: 10px; height: 10px"></span><span style="position: absolute; top: 0">x</span><a href="/r" id="na-zwevend">bericht</a></p>
<p><span tabindex="-1">Lees <a href="/t" id="in-tabindex">hier</a></span></p>
<script>
customElements.define("x-zin", class extends HTMLElement { constructor() { super(); this.attachShadow({ mode: "open" }).innerHTML = "Lees <slot></slot> verder"; } });
customElements.define("x-leeg", class extends HTMLElement { constructor() { super(); this.attachShadow({ mode: "open" }).innerHTML = "<span><slot></slot></span>"; } });
</script>
</body></html>`);
    const targets = await call<Measured[]>(page, "targetSizes");
    const inline = (id: string): boolean | undefined => targets.find((target) => target.path.at(-1) === `#${id}`)?.inlineInText;
    assert.equal(inline("in-zin"), true, "a link in a sentence");
    assert.equal(inline("na-label"), true, "a link after text on its line in a li");
    assert.equal(inline("los-1"), false, "a page number alone in its li");
    assert.equal(inline("los-2"), false, "visually hidden text in the link itself is no text around it");
    assert.equal(inline("in-span"), false, "a link alone in a span");
    assert.equal(inline("streep-1"), false, "a separator without letters is no sentence");
    assert.equal(inline("streep-2"), false);
    assert.equal(inline("alleen-verborgen"), false, "visually hidden text next to the link constrains no line");
    assert.equal(inline("eigen-regel"), false, "text on another line of the block does not count");
    assert.equal(inline("naast-knop"), false, "the text of another control is a target itself");
    assert.equal(inline("nummer-11"), false, "digits and the current page are no sentence");
    assert.equal(inline("nummer-13"), false);
    assert.equal(inline("icoon"), false, "the ligature text of an icon hidden with aria-hidden is no sentence");
    assert.equal(inline("buiten-beeld"), false, "text moved off screen is not next to the link");
    assert.equal(inline("omgebroken"), true, "a sentence that wraps keeps its link, at any width");
    assert.equal(inline("ver-weg"), true, "a link far into its block is read from where it stands");
    assert.equal(inline("in-component"), true, "the text of a component around its slot counts");
    assert.equal(inline("component-zonder-tekst"), false, "a component without text around its slot adds none");
    assert.equal(inline("verborgen-in-lijn"), false, "visually hidden text in the flow of the line constrains no line");
    assert.equal(inline("onderwerp-1"), true, "the link right after the label is in the sentence");
    assert.equal(inline("onderwerp-2"), false, "one label does not excuse a whole row of links: the search stops at the previous link");
    assert.equal(inline("onderwerp-3"), false);
    assert.equal(inline("icoon-1"), false, "a link without visible text of its own is never inline");
    assert.equal(inline("icoon-2"), false, "the ligature of an icon is no text of its own");
    assert.equal(inline("na-zwevend"), true, "a floated or positioned element does not cut the sentence");
    assert.equal(inline("in-tabindex"), false, "text of an element with only a tabindex is no sentence text");
  } finally {
    await page.context().close();
  }
});
