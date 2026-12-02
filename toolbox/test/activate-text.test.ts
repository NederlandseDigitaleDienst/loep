import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright";
import { startFixture, type FixtureServer } from "../fixtures/serve.ts";
import { call } from "../src/browser/call.ts";
import { INPAGE_PATH, launchBrowser, loadPage, newContext } from "../src/browser/session.ts";
import { announcedBy, type Described } from "../src/instruments/activate.ts";
import { probeTrigger } from "../src/instruments/dialog.ts";
import type { DialogState } from "../src/lib/rundata.ts";
import { startServer, type FixtureServer as SessionServer } from "./fixtures/session-site/server.ts";

/**
 * A button that only shows text, or puts a message on the page, did something: the trigger
 * probe records what appeared, where, and whether a status region tells it (#836).
 * Lindewaard has 4.1.2-uitklapper and 4.1.3-bedankt planted; Berkenveen has neither.
 */
let fixture: FixtureServer;
let session: SessionServer;
let browser: Browser;
let scratch: string;

const VRAGEN = "/veelgestelde-vragen.html";
const QUESTION = "Hoe geef ik een verhuizing door?";

before(async () => {
  scratch = await mkdtemp(join(tmpdir(), "loep-activate-text-"));
  fixture = await startFixture({ ports: { defect: 0, clean: 0, thirdParty: 0 }, logFile: join(scratch, "server.log") });
  session = await startServer();
  browser = await launchBrowser();
});

after(async () => {
  await browser.close();
  await session.close();
  await fixture.close();
  await rm(scratch, { recursive: true, force: true });
});

/** A fresh page; every request that could change something is refused and counted, as the guard of a run does. */
async function open(url: string): Promise<{ page: Page; blocked: () => number }> {
  const context = await newContext(browser);
  await context.addInitScript({ path: INPAGE_PATH });
  let blocked = 0;
  await context.route("**/*", (route) => {
    if (["GET", "HEAD"].includes(route.request().method())) return route.continue();
    blocked++;
    return route.abort();
  });
  const page = await context.newPage();
  await loadPage(page, url);
  // The cookie notice lies over the page; the sweep opens each page past it as well.
  const refuse = page.locator("[data-keuze=weigeren]");
  if (await refuse.isVisible().catch(() => false)) await refuse.click();
  await page.waitForTimeout(200);
  return { page, blocked: () => blocked };
}

async function probe(url: string, name: string): Promise<DialogState> {
  const { page, blocked } = await open(url);
  try {
    const trigger = (await call<Described[]>(page, "triggers")).find((element) => element.text === name);
    assert.ok(trigger, `no trigger "${name}"`);
    const { dialog } = await probeTrigger(page, trigger, { label: "P01", url: page.url(), outDir: scratch, viewport: "1280x800", socketMessagesBlocked: blocked, seenSettings: new Set() });
    return dialog;
  } finally {
    await page.context().close();
  }
}

const texts = (dialog: DialogState): string[] => dialog.appeared?.texts.map((text) => text.text) ?? [];

test("an answer that a question button shows without aria-expanded is an expander whose state did not change (4.1.2-uitklapper)", async () => {
  const defect = await probe(`${fixture.origins.defect}${VRAGEN}`, QUESTION);
  assert.equal(defect.activatedBy, "Enter");
  assert.equal(defect.kind, "uitklapper");
  assert.equal(defect.stateChanged, false);
  assert.equal(defect.appeared?.closesAgain, true);
  assert.equal(defect.appeared?.transient, false);
  const answer = defect.appeared!.texts.find((text) => text.text.startsWith("U geeft uw verhuizing door"));
  assert.ok(answer, JSON.stringify(defect.appeared));
  assert.match(answer.where, /antwoord-1/);
  assert.equal(answer.announced, false);
  assert.ok(defect.screenshot);
  assert.equal(defect.requestBlocked, undefined);

  // Berkenveen reports aria-expanded: the state changed, and what appeared is recorded alongside.
  const clean = await probe(`${fixture.origins.clean}${VRAGEN}`, QUESTION);
  assert.equal(clean.activatedBy, "Enter");
  assert.equal(clean.kind, "uitklapper");
  assert.equal(clean.stateChanged, true);
  assert.equal(clean.appeared?.closesAgain, null);
  assert.ok(texts(clean).some((text) => text.startsWith("U geeft uw verhuizing door")));
});

test("a thank-you that appears outside a status region is not announced (4.1.3-bedankt); in role=status it is", async () => {
  const defect = await probe(`${fixture.origins.defect}${VRAGEN}`, "Ja");
  // The buttons react to pointer down only: no key shows the text, a click does.
  assert.equal(defect.activatedBy, "click");
  assert.equal(defect.stateChanged, false);
  assert.equal(defect.kind, "tekst verschenen");
  const thanks = defect.appeared!.texts.find((text) => text.text === "Bedankt voor uw reactie.");
  assert.ok(thanks, JSON.stringify(defect.appeared));
  assert.equal(thanks.announced, false);
  assert.equal(thanks.statusRegion, null);
  assert.equal(thanks.region, "main");
  // A second click on a disabled button takes nothing back.
  assert.equal(defect.appeared!.closesAgain, false);

  const clean = await probe(`${fixture.origins.clean}${VRAGEN}`, "Ja");
  assert.equal(clean.activatedBy, "Enter");
  assert.match(clean.kind!, /^tekst verschenen/);
  const told = clean.appeared!.texts.find((text) => text.text === "Bedankt voor uw reactie.");
  assert.ok(told, JSON.stringify(clean.appeared));
  assert.equal(told.announced, true);
  assert.equal(told.statusRegion, "role=status");
  assert.equal(told.regionBefore, "leeg");
  // Nothing was sent to either site.
  assert.deepEqual(fixture.writes(), []);
});

test("what hovering shows is no reaction to the click, and late text far from the button is not counted", async () => {
  const tip = await probe(`${session.origin}/click-text.html`, "Uitleg");
  assert.equal(tip.activatedBy, null);
  const nothing = await probe(`${session.origin}/click-text.html`, "Doet niets");
  assert.equal(nothing.activatedBy, null);
});

test("text that shows because Space scrolled the page is no reaction to Space", async () => {
  const map = await probe(`${session.origin}/click-text.html`, "Toon de kaart");
  assert.equal(map.activatedBy, "click", JSON.stringify(map));
  assert.deepEqual(texts(map), ["De kaart is geladen."]);
});

test("a message after a refused request is marked, and the button is not pressed again", async () => {
  const save = await probe(`${session.origin}/click-text.html`, "Bewaar");
  assert.equal(save.activatedBy, "Enter");
  assert.equal(save.requestBlocked, true);
  assert.deepEqual(texts(save), ["Bewaren is mislukt."]);
  assert.equal(save.appeared?.closesAgain, null);
  assert.equal(save.kind, "tekst verschenen, niet opnieuw bediend");
  assert.equal(session.requests.filter((request) => request.method === "POST").length, 0);
});

test("a switcher is no expander, a short message is transient, and a slow load counts its end state", async () => {
  const next = await probe(`${session.origin}/click-text.html`, "Andere tip");
  assert.equal(next.activatedBy, "Enter", JSON.stringify(next));
  assert.equal(next.appeared?.closesAgain, false);
  assert.equal(next.kind, "tekst verschenen");

  const toast = await probe(`${session.origin}/click-text.html`, "Kopieer de code");
  assert.equal(toast.activatedBy, "Enter", JSON.stringify(toast));
  assert.equal(toast.appeared?.transient, true);
  assert.equal(toast.appeared?.closesAgain, false);
  assert.deepEqual(texts(toast), ["Gekopieerd."]);

  const more = await probe(`${session.origin}/click-text.html`, "Meer laden");
  assert.equal(more.activatedBy, "Enter", JSON.stringify(more));
  assert.deepEqual(texts(more), ["Er zijn nog vier resultaten."]);
});

test("a status region that was hidden before the message is not certain to be announced", async () => {
  const check = await probe(`${session.origin}/click-text.html`, "Controleer");
  const message = check.appeared?.texts.find((text) => text.text === "Alles is in orde.");
  assert.ok(message, JSON.stringify(check.appeared));
  assert.equal(message.regionBefore, "verborgen");
  assert.equal(message.announced, null);
});

test("announcedBy: off is never announced, an alert always, a region that was hidden or absent is uncertain", () => {
  assert.equal(announcedBy("status", null, "leeg"), true);
  assert.equal(announcedBy("status", "off", "leeg"), false);
  assert.equal(announcedBy(null, "polite", "verborgen"), null);
  assert.equal(announcedBy(null, "polite", "niet in de pagina"), null);
  assert.equal(announcedBy("alert", null, "niet in de pagina"), true);
});
