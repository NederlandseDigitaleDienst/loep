import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright";
import { startFixture, type FixtureServer } from "../fixtures/serve.ts";
import { call } from "../src/browser/call.ts";
import { INPAGE_PATH, launchBrowser, loadPage, newContext } from "../src/browser/session.ts";
import { activate, announcedBy, type Activation, type Described } from "../src/instruments/activate.ts";
import { isMeaningfulWrite, isRefusedWrite, isTrackingHost, registrableDomain } from "../src/lib/meaningful-write.ts";
import { probeTrigger } from "../src/instruments/dialog.ts";
import type { DialogState, RunData } from "../src/lib/rundata.ts";
import { buttonCandidates } from "../src/lib/sweep-candidates.ts";
import { startServer, type FixtureServer as SessionServer } from "./fixtures/session-site/server.ts";
import { tempDir } from "./temp-dir.ts";
import { measured } from "./measured.ts";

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
  scratch = tempDir("loep-activate-text-");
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

/**
 * A fresh page; every request that could change something is refused with "blockedbyclient", as
 * the guard of a run does. The guard counts only refused socket messages, so the probe has to see
 * a refused request itself.
 */
async function open(url: string): Promise<Page> {
  const context = await newContext(browser);
  await context.addInitScript({ path: INPAGE_PATH });
  await context.route("**/*", (route) => {
    if (["GET", "HEAD"].includes(route.request().method())) return route.continue();
    return route.abort("blockedbyclient");
  });
  const page = await context.newPage();
  await loadPage(page, url);
  // The cookie notice lies over the page; the sweep opens each page past it as well.
  const refuse = page.locator("[data-keuze=weigeren]");
  if (await refuse.isVisible().catch(() => false)) await refuse.click();
  await page.waitForTimeout(200);
  return page;
}

async function probe(url: string, name: string, counters: { socketMessagesSent?: () => number; socketMessagesBlocked?: () => number } = {}): Promise<DialogState> {
  const page = await open(url);
  try {
    const trigger = (await call<Described[]>(page, "triggers")).find((element) => element.text === name);
    assert.ok(trigger, `no trigger "${name}"`);
    const { dialog } = await probeTrigger(page, trigger, { label: "P01", url: page.url(), outDir: scratch, viewport: "1280x800", socketMessagesBlocked: () => 0, ...counters, seenSettings: new Set() });
    return dialog;
  } finally {
    await page.context().close();
  }
}

const texts = (dialog: DialogState): string[] => measured(dialog.appeared)?.texts.map((text) => text.text) ?? [];

test("an answer that a question button shows without aria-expanded is an expander whose state did not change (4.1.2-uitklapper)", async () => {
  const defect = await probe(`${fixture.origins.defect}${VRAGEN}`, QUESTION);
  assert.equal(defect.activatedBy, "Enter");
  assert.equal(defect.kind, "uitklapper");
  assert.equal(defect.stateChanged, false);
  assert.equal(measured(defect.appeared)?.closesAgain, true);
  assert.equal(measured(defect.appeared)?.transient, false);
  const answer = measured(defect.appeared)!.texts.find((text) => text.text.startsWith("U geeft uw verhuizing door"));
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
  assert.equal(measured(clean.appeared)?.closesAgain, null);
  assert.ok(texts(clean).some((text) => text.startsWith("U geeft uw verhuizing door")));
});

test("a thank-you that appears outside a status region is not announced (4.1.3-bedankt); in role=status it is", async () => {
  const defect = await probe(`${fixture.origins.defect}${VRAGEN}`, "Ja");
  // The buttons react to pointer down only: no key shows the text, a click does.
  assert.equal(defect.activatedBy, "click");
  assert.equal(defect.stateChanged, false);
  assert.equal(defect.kind, "tekst verschenen");
  const thanks = measured(defect.appeared)!.texts.find((text) => text.text === "Bedankt voor uw reactie.");
  assert.ok(thanks, JSON.stringify(defect.appeared));
  assert.equal(thanks.announced, false);
  assert.equal(thanks.statusRegion, null);
  assert.equal(thanks.region, "main");
  // A second click on a disabled button takes nothing back.
  assert.equal(measured(defect.appeared)!.closesAgain, false);

  const clean = await probe(`${fixture.origins.clean}${VRAGEN}`, "Ja");
  assert.equal(clean.activatedBy, "Enter");
  assert.match(clean.kind!, /^tekst verschenen/);
  const told = measured(clean.appeared)!.texts.find((text) => text.text === "Bedankt voor uw reactie.");
  assert.ok(told, JSON.stringify(clean.appeared));
  assert.equal(told.announced, true);
  assert.equal(told.statusRegion, "role=status");
  assert.equal(told.regionBefore, "leeg");
  // Nothing was sent to either site.
  assert.deepEqual(fixture.writes(), []);
});

test("4.1.3-chat: the welcome message the chat adds on opening is marked added and becomes a candidate; what the panel held is not, nor a message in role=log", async () => {
  const defect = await probe(`${fixture.origins.defect}${VRAGEN}`, "Chat met ons");
  assert.equal(defect.kind, "uitklapper", JSON.stringify(defect));
  const welcome = measured(defect.appeared)!.texts.find((text) => text.text.startsWith("Welkom bij de chat"));
  assert.ok(welcome, JSON.stringify(defect.appeared));
  assert.equal(welcome.added, true);
  assert.equal(welcome.announced, false);
  // The heading and the label stood hidden in the panel: shown, not added.
  const heading = measured(defect.appeared)!.texts.find((text) => text.text === "Chat met de gemeente");
  assert.ok(heading, JSON.stringify(defect.appeared));
  assert.equal(heading.added, undefined);
  // An answer that stood hidden in the page is shown, not added.
  const answer = await probe(`${fixture.origins.defect}${VRAGEN}`, QUESTION);
  assert.ok(measured(answer.appeared)!.texts.every((text) => text.added === undefined), JSON.stringify(measured(answer.appeared)));

  const asRun = (dialogs: DialogState[]): RunData => ({ pages: [], states: { dialogs } }) as unknown as RunData;
  const candidates = buttonCandidates(asRun([defect, answer]));
  assert.equal(candidates.length, 1, JSON.stringify(candidates));
  assert.equal(candidates[0]!.criterion, "4.1.3");
  assert.match(candidates[0]!.where, /^"Welkom bij de chat.*na de knop "Chat met ons"$/);

  // Berkenveen puts the messages in role=log with aria-live: told, no candidate.
  const clean = await probe(`${fixture.origins.clean}${VRAGEN}`, "Chat met ons");
  const told = measured(clean.appeared)!.texts.find((text) => text.text.includes("Welkom bij de chat"));
  assert.ok(told, JSON.stringify(clean.appeared));
  assert.equal(told.statusRegion, "role=log aria-live=polite");
  assert.deepEqual(buttonCandidates(asRun([clean])), []);
});

test("a menu or an answer that a script builds on opening is content, also when the button changes its own label: no 4.1.3 candidate", async () => {
  const menu = await probe(`${session.origin}/built-panels.html`, "Menu");
  const link = measured(menu.appeared)?.texts.find((text) => text.text === "Afval en milieu in de gemeente");
  assert.ok(link, JSON.stringify(menu.appeared));
  assert.equal(link.added, true);
  const answer = await probe(`${session.origin}/built-panels.html`, "Hoe vraag ik een vergunning aan?");
  assert.ok(measured(answer.appeared)?.texts.some((text) => text.added === true), JSON.stringify(measured(answer.appeared)));
  const asRun = (dialogs: DialogState[]): RunData => ({ pages: [], states: { dialogs } }) as unknown as RunData;
  assert.deepEqual(buttonCandidates(asRun([menu, answer])), []);
});

test("what hovering shows is no reaction to the click, and late text far from the button is not counted", async () => {
  const tip = await probe(`${session.origin}/click-text.html`, "Uitleg");
  assert.equal(tip.activatedBy, null);
  // On the first key a timer fills an empty line in the footer and shows a hidden one with its text: no button did that.
  const nothing = await probe(`${session.origin}/click-text.html`, "Doet niets");
  assert.equal(nothing.activatedBy, null, JSON.stringify(nothing));
});

test("a part a timer shows next to a toggle is set aside, and the toggle still counts as one", async () => {
  const counted = await probe(`${session.origin}/click-text.html`, "Toon de route");
  assert.equal(counted.kind, "uitklapper", JSON.stringify(counted));
  assert.deepEqual(texts(counted), ["De route loopt via de markt."]);
  assert.ok(measured(counted.appeared)!.texts.every((text) => text.via === undefined));
});

test("a carousel that fades one slide into the next, both visible for a moment, is no reaction to a button", async () => {
  const nothing = await probe(`${session.origin}/click-carousel-fade.html`, "Doet niets");
  assert.equal(nothing.activatedBy, null, JSON.stringify(nothing));
});

test("revealed text far from the button: focus going into it and a button that goes count without a toggle, and nothing is pressed after a send or with focus elsewhere", async () => {
  const run = async (name: string | RegExp, path = "/reveal-kinds.html") => {
    const page = await open(`${session.origin}${path}`);
    try {
      const trigger = (await call<Described[]>(page, "triggers")).find((element) => (typeof name === "string" ? element.text === name : name.test(element.text)));
      assert.ok(trigger, `no trigger "${name}"`);
      await call<number>(page, "markShown");
      const activation = await activate(page, trigger.path, { blocked: () => 0 });
      const pressed = await page.evaluate(() => (window as unknown as { pressed?: { inMenu: number; send: number; quiet: number; elsewhere: number } }).pressed ?? { inMenu: 0, send: 0, quiet: 0, elsewhere: 0 });
      return { activation, pressed };
    } finally {
      await page.context().close();
    }
  };
  // The menu takes focus: Space is not pressed on its first control, and focus going in is the proof.
  const menu = await run("Menu met focus");
  assert.equal(menu.activation.by, "Enter", JSON.stringify(menu.activation));
  assert.equal(measured(menu.activation.appeared)?.revealedCheck, "focus erin");
  assert.ok(measured(menu.activation.appeared)!.texts.some((text) => text.text === "Menu met een eigen knop" && text.via === "revealed"));
  assert.equal(menu.pressed.inMenu, 0, "nothing in the menu was pressed");
  // A send ends the pressing: one press, the request named, the revealed text kept as not checked.
  const send = await run("Opslaan en tonen");
  assert.equal(send.activation.by, "Enter", JSON.stringify(send.activation));
  assert.equal(send.pressed.send, 1);
  assert.equal(send.activation.requestBlocked, true);
  assert.equal(measured(send.activation.appeared)?.revealedCheck, "niet opnieuw bediend");
  assert.equal(measured(send.activation.appeared)?.closesAgain, null);
  assert.match(measured(send.activation.appeared)?.stoppedBy ?? "", /^POST /);
  // "Read on" goes away and shows the rest: one way, no toggle to wait for.
  const readOn = await run("Lees verder");
  assert.equal(readOn.activation.by, "Enter", JSON.stringify(readOn.activation));
  assert.equal(measured(readOn.activation.appeared)?.revealedCheck, "knop veranderde");
  assert.ok(measured(readOn.activation.appeared)!.texts.some((text) => text.text === "Hier staat de rest van het verhaal."));
  // A press that only sends: no Space and no click after it, and the request is named.
  const quiet = await run("Stil versturen");
  assert.equal(quiet.activation.by, null, JSON.stringify(quiet.activation));
  assert.equal(quiet.pressed.quiet, 1);
  assert.match(quiet.activation.stoppedBy ?? "", /^POST /);
  // A press that only moves focus elsewhere: Space goes to the trigger again, not to where focus went.
  const away = await run("Focus weg");
  assert.equal(away.pressed.elsewhere, 0, JSON.stringify(away.activation));
  // A div with a role that takes no focus gets no Space, and the click is still tried.
  const clickOnly = await run("Toon de uitleg");
  assert.equal(clickOnly.activation.by, "click", JSON.stringify(clickOnly.activation));
});

test("focus that goes into a menu of the same header counts, also when the menu is a nav of its own and the header is sticky", async () => {
  const run = async (name: string): Promise<Activation> => {
    const page = await open(`${session.origin}/reveal-sections.html`);
    try {
      const trigger = (await call<Described[]>(page, "triggers")).find((element) => element.text === name);
      assert.ok(trigger, `no trigger "${name}"`);
      await call<number>(page, "markShown");
      return await activate(page, trigger.path, { blocked: () => 0 });
    } finally {
      await page.context().close();
    }
  };
  const nav = await run("Menu in de kop");
  assert.equal(measured(nav.appeared)?.revealedCheck, "focus erin", JSON.stringify(nav));
  const sticky = await run("Menu in een vaste kop");
  assert.equal(measured(sticky.appeared)?.revealedCheck, "focus erin", JSON.stringify(sticky));
});

test("what appears by itself next to a button is no reveal of it: a banner that takes focus, a label that counts, a carousel with a button per slide", async () => {
  const run = async (name: string | RegExp, path: string) => {
    const page = await open(`${session.origin}${path}`);
    try {
      const trigger = (await call<Described[]>(page, "triggers")).find((element) => (typeof name === "string" ? element.text === name : name.test(element.text)));
      assert.ok(trigger, `no trigger "${String(name)}"`);
      await call<number>(page, "markShown");
      return await activate(page, trigger.path, { blocked: () => 0 });
    } finally {
      await page.context().close();
    }
  };
  // A banner that stays put and takes focus is not "focus erin": the text is kept as not checked, focus having left the button.
  const banner = await run("Doet niets", "/reveal-timers.html?banner");
  assert.notEqual(measured(banner.appeared)?.revealedCheck, "focus erin", JSON.stringify(banner));
  if (banner.appeared) assert.equal(measured(banner.appeared).revealedCheck, "niet opnieuw bediend");
  // A part that a timer shows, next to a button whose label counts down: no reaction, and no "knop veranderde".
  const counting = await run(/^Nog \d+ tellen$/, "/reveal-timers.html");
  assert.equal(counting.by, null, JSON.stringify(counting));
  // "Read on" in wrappers without class keeps its reaction, also on a page with a counter that ticks.
  const readOn = await run("Lees verder", "/reveal-timers.html");
  assert.equal(readOn.by, "Enter", JSON.stringify(readOn));
  assert.equal(measured(readOn.appeared)?.revealedCheck, "knop veranderde");
  assert.ok(measured(readOn.appeared)!.texts.some((text) => text.text === "Hier staat de rest van het bericht."));
  // The slide that holds the button turns away by itself: no reveal of the next slide.
  const slide = await run(/^Lees de .* dia$/, "/carousel-buttons.html");
  assert.equal(slide.by, null, JSON.stringify(slide));
});

test("revealedRegions: a hidden part with its text that shows counts; an empty line, a swapped slide, the page, a part around the trigger and a swapped slotted slide do not", async () => {
  const page = await open(`${session.origin}/revealed.html`);
  try {
    const place = async (text: string, chain: string[] | null = ["#knop"]): Promise<{ near: boolean; revealed: boolean }> => (await call<{ near: boolean; revealed: boolean }[]>(page, "textPlaces", [text], chain))[0]!;
    await call<number>(page, "markShown");
    await page.evaluate(() => {
      document.getElementById("menu")!.hidden = false;
      document.getElementById("leeg")!.textContent = "Nieuwe regel";
      document.getElementById("dia-1")!.hidden = true;
      document.getElementById("dia-2")!.hidden = false;
      document.getElementById("paginadeel")!.hidden = false;
      document.getElementById("omhulsel")!.hidden = false;
      document.getElementById("slot-1")!.hidden = true;
      document.getElementById("slot-2")!.hidden = false;
      // Bootstrap: the slides differ in `active`, not in `hidden`.
      document.getElementById("item-1")!.classList.remove("active");
      document.getElementById("item-2")!.classList.add("active");
      // Classes that differ only in what changed: `active` and `verborgen` traded places.
      document.getElementById("li-1")!.className = "verborgen";
      document.getElementById("li-2")!.className = "active";
    });
    const menu = await place("Menu-item verderop");
    assert.deepEqual([menu.near, menu.revealed], [false, true], "far from the button, in a part that was hidden with its text");
    assert.equal((await place("Nieuwe regel")).revealed, false, "an element that was empty and got text");
    assert.equal((await place("Tweede dia")).revealed, false, "a slide that took the place of a visible sibling");
    assert.equal((await place("Tekst van het hele deel")).revealed, false, "role=main is the page");
    assert.equal((await place("Tekst bij de knop binnen", ["#binnen"])).revealed, false, "a part that holds the trigger");
    assert.equal((await place("Tweede geslotte dia")).revealed, false, "a slotted slide that took the place of its sibling");
    assert.equal((await place("Tweede item")).revealed, false, "a slide that took the place of one that shares its class");
    assert.equal((await place("Tweede tab")).revealed, false, "an item whose classes differ from its sibling's only in what changed");
    assert.equal((await place("Menu-item verderop", null)).revealed, false, "without a trigger nothing is revealed");
  } finally {
    await page.context().close();
  }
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
  assert.equal(measured(save.appeared)?.closesAgain, null);
  assert.equal(save.kind, "tekst verschenen, niet opnieuw bediend");
  assert.equal(session.requests.filter((request) => request.method === "POST").length, 0);
});

test("a switcher is no expander, a short message is transient, and a slow load counts its end state", async () => {
  const next = await probe(`${session.origin}/click-text.html`, "Andere tip");
  assert.equal(next.activatedBy, "Enter", JSON.stringify(next));
  assert.equal(measured(next.appeared)?.closesAgain, false);
  assert.equal(next.kind, "tekst verschenen");

  const toast = await probe(`${session.origin}/click-text.html`, "Kopieer de code");
  assert.equal(toast.activatedBy, "Enter", JSON.stringify(toast));
  assert.equal(measured(toast.appeared)?.transient, true);
  assert.equal(measured(toast.appeared)?.closesAgain, false);
  assert.deepEqual(texts(toast), ["Gekopieerd."]);

  const more = await probe(`${session.origin}/click-text.html`, "Meer laden");
  assert.equal(more.activatedBy, "Enter", JSON.stringify(more));
  assert.deepEqual(texts(more), ["Er zijn nog vier resultaten."]);
});

test("a status region that was hidden before the message is not certain to be announced", async () => {
  const check = await probe(`${session.origin}/click-text.html`, "Controleer");
  const message = measured(check.appeared)?.texts.find((text) => text.text === "Alles is in orde.");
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

test("a counter of visits on another host does not stop the toggle check; a socket message does, and says so", async () => {
  const counted = await probe(`${session.origin}/click-text.html`, "Toon de route");
  assert.equal(counted.activatedBy, "Enter", JSON.stringify(counted));
  assert.equal(counted.requestBlocked, undefined);
  assert.equal(measured(counted.appeared)?.closesAgain, true);
  assert.equal(counted.kind, "uitklapper");

  // The session counts a message on a socket that was open before the trigger was activated.
  let sent = 0;
  const chat = await probe(`${session.origin}/click-text.html`, "Toon de route", { socketMessagesSent: () => sent++ });
  assert.equal(measured(chat.appeared)?.closesAgain, null);
  assert.equal(measured(chat.appeared)?.stoppedBy, "SEND (een bericht over een socket)");

  // A refusal the guard counts without a failed request (a socket message, or a navigation answered with no content) is named neutrally (#860).
  let refused = 0;
  const held = await probe(`${session.origin}/click-text.html`, "Toon de route", { socketMessagesBlocked: () => refused++ });
  assert.equal(held.requestBlocked, true);
  assert.equal(measured(held.appeared)?.stoppedBy, "(een tegengehouden verzending)");
});

test("a refused write to another domain of the same owner counts as refused; a counter of visits does not", async () => {
  const forward = await probe(`${session.origin}/click-text.html`, "Stuur door");
  assert.equal(forward.activatedBy, "Enter", JSON.stringify(forward));
  assert.equal(forward.requestBlocked, true);
  assert.deepEqual(texts(forward), ["Doorsturen is mislukt."]);
  // Refused, so not pressed again; the row says which request stopped it.
  assert.equal(measured(forward.appeared)?.closesAgain, null);
  assert.match(measured(forward.appeared)?.stoppedBy ?? "", /^POST http:\/\/localhost:\d+\/api\/doorsturen$/);

  const request = (method: string, url: string) => ({ method: () => method, url: () => url });
  assert.equal(isRefusedWrite(request("POST", "https://api.gemeente-x.nl/melding")), true);
  assert.equal(isRefusedWrite(request("POST", "https://region1.google-analytics.com/g/collect")), false);
  assert.equal(isRefusedWrite(request("POST", "https://www.googletagmanager.com/gtm")), false);
  assert.equal(isRefusedWrite(request("POST", "https://gemeente.piwik.pro/ppms.php")), false);
  assert.equal(isRefusedWrite(request("POST", "https://stats.gemeente.nl/matomo.php")), true);
  assert.equal(isRefusedWrite(request("POST", "https://matomo.gemeente.nl/matomo.php")), false);
  assert.equal(isRefusedWrite(request("POST", "https://siteimproveanalytics.com/image.aspx")), false);
  assert.equal(isRefusedWrite(request("POST", "https://www.facebook.com/tr")), false);
  assert.equal(isRefusedWrite(request("GET", "https://api.gemeente-x.nl/melding")), false);
  assert.equal(isRefusedWrite(request("OPTIONS", "https://api.gemeente-x.nl/melding")), false);
  assert.equal(isTrackingHost("www.hotjar.com"), true);
  assert.equal(isTrackingHost("ad.doubleclick.net"), true);
  assert.equal(isTrackingHost("www.gemeente.nl"), false);
});

test("aria-expanded that follows an animation counts as a change of state", async () => {
  const slow = await probe(`${session.origin}/click-text.html`, "Toon de tijden");
  assert.equal(slow.activatedBy, "Enter", JSON.stringify(slow));
  assert.equal(slow.stateChanged, true);
  assert.equal(slow.kind, "uitklapper");
});

test("a wrapper that holds a nav is not the block of the button", async () => {
  const wide = await probe(`${session.origin}/click-text.html`, "Wijd");
  assert.equal(wide.activatedBy, null, JSON.stringify(wide));
});

test("a carousel that announces its slides by itself is set aside", async () => {
  const nothing = await probe(`${session.origin}/click-carousel.html`, "Doet niets");
  assert.equal(nothing.activatedBy, null, JSON.stringify(nothing));
});

test("isMeaningfulWrite: a write to the site itself counts, a counter of visits elsewhere and a read do not", () => {
  const request = (method: string, url: string) => ({ method: () => method, url: () => url, headers: () => ({}), postData: () => null });
  assert.equal(registrableDomain("www.gemeente.nl"), "gemeente.nl");
  assert.equal(registrableDomain("formulieren.gemeente.nl:8443"), "gemeente.nl");
  assert.equal(registrableDomain("site.gov.uk"), "site.gov.uk");
  assert.equal(registrableDomain("127.0.0.1"), "127.0.0.1");
  const page = "https://www.gemeente.nl/contact";
  assert.equal(isMeaningfulWrite(page, request("POST", "https://formulieren.gemeente.nl/verstuur")), true);
  assert.equal(isMeaningfulWrite(page, request("POST", "https://region1.google-analytics.com/g/collect?v=2")), false);
  assert.equal(isMeaningfulWrite(page, request("POST", "https://gemeente.piwik.pro/ppms.php")), false);
  assert.equal(isMeaningfulWrite(page, request("GET", "https://www.gemeente.nl/zoek")), false);
});
