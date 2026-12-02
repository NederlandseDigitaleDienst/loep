import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright";
import { startFixture, type FixtureServer } from "../fixtures/serve.ts";
import { call } from "../src/browser/call.ts";
import { INPAGE_PATH, launchBrowser, loadPage, newContext } from "../src/browser/session.ts";
import type { Described } from "../src/instruments/activate.ts";
import { probeTrigger } from "../src/instruments/dialog.ts";
import type { DialogState } from "../src/lib/rundata.ts";

/**
 * A button that only shows text, or puts a message on the page, did something: the trigger
 * probe records what appeared, where, and whether a status region tells it (#836).
 * Lindewaard has 4.1.2-uitklapper and 4.1.3-bedankt planted; Berkenveen has neither.
 */
let fixture: FixtureServer;
let browser: Browser;
let scratch: string;

const VRAGEN = "/veelgestelde-vragen.html";
const QUESTION = "Hoe geef ik een verhuizing door?";

before(async () => {
  scratch = await mkdtemp(join(tmpdir(), "loep-activate-text-"));
  fixture = await startFixture({ ports: { defect: 0, clean: 0, thirdParty: 0 }, logFile: join(scratch, "server.log") });
  browser = await launchBrowser();
});

after(async () => {
  await browser.close();
  await fixture.close();
  await rm(scratch, { recursive: true, force: true });
});

async function open(origin: string): Promise<Page> {
  const context = await newContext(browser);
  await context.addInitScript({ path: INPAGE_PATH });
  const page = await context.newPage();
  await loadPage(page, `${origin}${VRAGEN}`);
  // The cookie notice lies over the page; the sweep opens each page past it as well.
  const refuse = page.locator("[data-keuze=weigeren]");
  if (await refuse.isVisible().catch(() => false)) await refuse.click();
  await page.waitForTimeout(200);
  return page;
}

async function probe(origin: string, name: string): Promise<DialogState> {
  const page = await open(origin);
  try {
    const trigger = (await call<Described[]>(page, "triggers")).find((element) => element.text === name);
    assert.ok(trigger, `no trigger "${name}"`);
    const { dialog } = await probeTrigger(page, trigger, { label: "P01", url: page.url(), outDir: scratch, viewport: "1280x800", socketMessagesBlocked: () => 0, seenSettings: new Set() });
    return dialog;
  } finally {
    await page.context().close();
  }
}

test("an answer that a question button shows without aria-expanded is an expander whose state did not change (4.1.2-uitklapper)", async () => {
  const defect = await probe(fixture.origins.defect, QUESTION);
  assert.equal(defect.activatedBy, "Enter");
  assert.equal(defect.kind, "uitklapper");
  assert.equal(defect.stateChanged, false);
  assert.equal(defect.appeared?.closesAgain, true);
  const answer = defect.appeared!.texts.find((text) => text.text.startsWith("U geeft uw verhuizing door"));
  assert.ok(answer, JSON.stringify(defect.appeared));
  assert.match(answer.where!, /antwoord-1/);
  assert.equal(answer.announced, false);
  assert.ok(defect.screenshot);

  // Berkenveen reports aria-expanded: the state changed, and what appeared is recorded alongside.
  const clean = await probe(fixture.origins.clean, QUESTION);
  assert.equal(clean.activatedBy, "Enter");
  assert.equal(clean.kind, "uitklapper");
  assert.equal(clean.stateChanged, true);
  assert.equal(clean.appeared?.closesAgain, null);
  assert.ok(clean.appeared!.texts.some((text) => text.text.startsWith("U geeft uw verhuizing door")));
});

test("a thank-you that appears outside a status region is not announced (4.1.3-bedankt); in role=status it is", async () => {
  const defect = await probe(fixture.origins.defect, "Ja");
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

  const clean = await probe(fixture.origins.clean, "Ja");
  assert.equal(clean.activatedBy, "Enter");
  assert.equal(clean.kind, "tekst verschenen");
  const told = clean.appeared!.texts.find((text) => text.text === "Bedankt voor uw reactie.");
  assert.ok(told, JSON.stringify(clean.appeared));
  assert.equal(told.announced, true);
  assert.equal(told.statusRegion, "role=status");
  assert.equal(told.regionBefore, "leeg");
  // Nothing was sent to either site.
  assert.deepEqual(fixture.writes(), []);
});
