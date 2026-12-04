import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright";
import { startFixture, type FixtureServer as TestSite } from "../fixtures/serve.ts";
import { call } from "../src/browser/call.ts";
import { INPAGE_PATH, launchBrowser, loadPage, newContext } from "../src/browser/session.ts";
import type { Described } from "../src/instruments/activate.ts";
import { pointerPath, probeHoverTarget, STAYS_UNKNOWN_NL } from "../src/instruments/hover.ts";
import { startServer, type FixtureServer } from "./fixtures/session-site/server.ts";

/**
 * Whether content that appears on hover stays when the pointer moves onto it (WCAG 1.4.13, #838):
 * the probe moves the pointer in small steps from the control onto the content and reads again.
 */

let site: FixtureServer;
let testsite: TestSite;
let browser: Browser;
let scratch: string;

before(async () => {
  scratch = mkdtempSync(join(tmpdir(), "loep-hover-pointer-"));
  site = await startServer();
  testsite = await startFixture({ ports: { defect: 0, clean: 0, thirdParty: 0 }, logFile: join(scratch, "server.log") });
  browser = await launchBrowser();
});

after(async () => {
  await browser.close();
  await site.close();
  await testsite.close();
  rmSync(scratch, { recursive: true, force: true });
});

async function open(url: string): Promise<Page> {
  const context = await newContext(browser);
  await context.addInitScript({ path: INPAGE_PATH });
  const page = await context.newPage();
  await loadPage(page, url);
  return page;
}

async function targets(page: Page): Promise<Described[]> {
  return [...(await call<Described[]>(page, "hoverTargets")), ...(await call<Described[]>(page, "hoverHints"))];
}

const probe = (page: Page, target: Described) => probeHoverTarget(page, target, { label: "P1", outDir: scratch, screenshot: (trigger) => `${trigger}-${target.path.join("_").replace(/\W+/g, "")}.png` });

test("the procedure of 1.4.13 names the reasons that change what the judge does, word for word", () => {
  const procedure = readFileSync(new URL("../../procedures/1.4.13.md", import.meta.url), "utf8");
  for (const reason of [STAYS_UNKNOWN_NL.ownTextOnly, STAYS_UNKNOWN_NL.stayedAway, STAYS_UNKNOWN_NL.timedOut]) assert.ok(procedure.includes(`\`${reason}\``), reason);
});

test("the pointer path stays on the control and the content where they touch, and crosses only the gap", () => {
  // Content right under the control: from its middle straight down, never off both boxes.
  const touching = pointerPath({ x: 0, y: 0, width: 40, height: 20 }, { x: 0, y: 20, width: 200, height: 40 });
  assert.deepEqual(touching[0], { x: 20, y: 10 });
  assert.deepEqual(touching.at(-1), { x: 100, y: 40 });
  const onEither = (point: { x: number; y: number }) => (point.x >= 0 && point.x <= 40 && point.y >= 0 && point.y <= 20) || (point.x >= 0 && point.x <= 200 && point.y >= 20 && point.y <= 60);
  assert.ok(touching.every(onEither), "every step is on the control or the content");
  for (let index = 1; index < touching.length; index++) assert.ok(Math.hypot(touching[index]!.x - touching[index - 1]!.x, touching[index]!.y - touching[index - 1]!.y) <= 4.01, "small steps");
  // A gap of 16 pixels below the control: only the steps in the gap are off both boxes.
  const gap = pointerPath({ x: 0, y: 0, width: 24, height: 24 }, { x: 0, y: 40, width: 200, height: 60 });
  const off = gap.filter((point) => !(point.y <= 24) && !(point.y >= 40));
  assert.ok(off.length > 0 && off.length <= 5, "the gap is crossed straight down");
  assert.ok(off.every((point) => point.x === 12), "across the gap at the shortest place");
  // A long way over the control and the content is not walked pixel by pixel; the gap still is.
  const long = pointerPath({ x: 0, y: 0, width: 1000, height: 20 }, { x: 0, y: 40, width: 1000, height: 800 });
  assert.ok(long.length <= 1 + 40 + 5 + 40, `at most 40 steps over each box, ${long.length} in all`);
  const crossing = long.filter((point) => point.y > 20 && point.y < 40);
  assert.ok(crossing.length >= 4, "the gap of 20 pixels in steps of a few pixels");
  // A gap of thousands of pixels is crossed in at most 100 steps.
  const wide = pointerPath({ x: 0, y: 0, width: 20, height: 20 }, { x: 0, y: 5020, width: 20, height: 20 });
  assert.ok(wide.filter((point) => point.y > 20 && point.y < 5020).length <= 100, "the gap in at most 100 steps");
});

test("content that stays under the pointer is true, content beyond a gap, with a hide delay or a fade-out is false, and what cannot be measured is unknown with a reason", async () => {
  const page = await open(`${site.origin}/hover-tooltips.html`);
  const all = await targets(page);
  const row = async (id: string) => {
    const found = (await probe(page, all.find((entry) => entry.path.join() === id)!)).find((entry) => entry.trigger === "hover");
    assert.ok(found, `content appeared on hover over ${id}`);
    return found;
  };
  // A clock on the page ticks all the time: its new text is not the content of the button.
  const stays = await row("#stays-button");
  assert.match(stays.newContent, /blijft staan/);
  assert.equal(stays.staysWhenPointerMovesOntoIt, true);
  assert.equal(stays.staysUnknownNl, undefined);
  assert.equal((await row("#gap-button")).staysWhenPointerMovesOntoIt, false);
  assert.equal((await row("#delay-button")).staysWhenPointerMovesOntoIt, false, "still there after 300 ms, gone after a second");
  assert.equal((await row("#fade-button")).staysWhenPointerMovesOntoIt, false, "faded out, though its text is still in the page");
  // The button's own label grows: only the note under it is judged.
  assert.equal((await row("#label-button")).staysWhenPointerMovesOntoIt, true);
  const own = await row("#own-button");
  assert.equal(own.staysWhenPointerMovesOntoIt, null);
  assert.equal(own.staysUnknownNl, STAYS_UNKNOWN_NL.ownTextOnly);
  // Drawn over the wide button but not part of it: its own content, not a label.
  assert.equal((await row("#portal-button")).staysWhenPointerMovesOntoIt, true);
  // The panel swaps its lower part once the pointer is on it; what the pointer went to stays.
  assert.equal((await row("#menu-button")).staysWhenPointerMovesOntoIt, true);
  // Hidden by a timer a second after it appeared: with the pointer on the button too, so not this requirement.
  const timed = await row("#timed-button");
  assert.equal(timed.staysWhenPointerMovesOntoIt, null);
  assert.equal(timed.staysUnknownNl, STAYS_UNKNOWN_NL.timedOut);
  // Still there with the pointer away: the pointer cannot make it go.
  const kept = await row("#kept-button");
  assert.equal(kept.staysWhenPointerMovesOntoIt, null);
  assert.equal(kept.staysUnknownNl, STAYS_UNKNOWN_NL.stayedAway);
  // A link over two lines: the pointer starts on its first line, not in the middle of its box.
  assert.equal((await row("#wrapped-link")).staysWhenPointerMovesOntoIt, true);
  const far = await row("#far-button");
  assert.equal(far.staysWhenPointerMovesOntoIt, null);
  assert.equal(far.staysUnknownNl, STAYS_UNKNOWN_NL.outsideWindow);
  await page.context().close();
});

test("Lindewaard: the explanation by the opening hours closes neither with Escape nor stays under the pointer; Berkenveen gives no row", async () => {
  const defect = await open(`${testsite.origins.defect}/openingstijden.html`);
  const info = (await targets(defect)).find((entry) => entry.tag === "span" && entry.text === "i")!;
  assert.ok(info, "the round i is pointed at");
  const rows = await probe(defect, info);
  const hover = rows.find((entry) => entry.trigger === "hover")!;
  assert.match(hover.newContent, /feestdagen/);
  assert.equal(hover.dismissedByEscape, false);
  assert.equal(hover.staysWhenPointerMovesOntoIt, false);
  // On focus the explanation appears too, but it need not stay under the pointer: not measured.
  const focus = rows.find((entry) => entry.trigger === "focus")!;
  assert.equal(focus.dismissedByEscape, false);
  assert.equal(focus.staysWhenPointerMovesOntoIt, null);
  assert.equal(focus.staysUnknownNl, undefined);
  await defect.context().close();

  const clean = await open(`${testsite.origins.clean}/openingstijden.html`);
  const found = (await targets(clean)).filter((entry) => entry.text === "Uitleg bij de tijden");
  assert.ok(found.length > 0, "the button with the explanation is pointed at");
  for (const target of found) assert.deepEqual(await probe(clean, target), []);
  await clean.context().close();
});
