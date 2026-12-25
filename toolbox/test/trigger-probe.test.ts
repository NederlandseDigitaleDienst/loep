import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser, BrowserContext, Page } from "playwright";
import { startFixture, type FixtureServer } from "../fixtures/serve.ts";
import { startServer, type FixtureServer as SessionSite } from "./fixtures/session-site/server.ts";
import { call } from "../src/browser/call.ts";
import { INPAGE_PATH, launchBrowser, loadPage, newContext } from "../src/browser/session.ts";
import type { Described } from "../src/instruments/activate.ts";
import { closeControlOf, probeTrigger, type ModelPart } from "../src/instruments/dialog.ts";
import { dialogs, revealedContent } from "../src/lib/extractors.ts";
import { decideWrites, writeAccess, type WritePermission } from "../src/lib/writes.ts";
import type { DialogState, RunData } from "../src/lib/rundata.ts";
import { tempDir } from "./temp-dir.ts";
import { measured } from "./measured.ts";

// The cases of the Lindewaard key (fixtures/reference-lindewaard.json) that live in what a button opens:
// 4.1.2-menuknop, 2.4.3-mobiel-menu, 2.1.2-chat and 1.3.1-tussenkop-uitklapper.

let fixture: FixtureServer;
let browser: Browser;
let session: SessionSite;
/** Every row the probes in this file recorded, in order: the dossier test at the end reads them. */
const probed: DialogState[] = [];
let scratch: string;
const site = JSON.parse(readFileSync(new URL("../fixtures/sweep/site.json", import.meta.url), "utf8")) as { components: { id: string; recipe: string | null; postcondition: ModelPart["postcondition"] | null; frame?: string }[] };
const modelParts: ModelPart[] = site.components.flatMap((component) => (component.recipe && component.postcondition && !component.frame ? [{ id: component.id, postcondition: component.postcondition }] : []));

before(async () => {
  scratch = tempDir("loep-trigger-probe-");
  fixture = await startFixture({ ports: { defect: 0, clean: 0, thirdParty: 0 }, logFile: join(scratch, "server.log") });
  session = await startServer();
  browser = await launchBrowser();
});

after(async () => {
  await browser?.close();
  await fixture?.close();
  await session?.close();
  rmSync(scratch, { recursive: true, force: true });
});

async function open(path: string, viewport = { width: 1280, height: 800 }): Promise<Page> {
  const context = await newContext(browser, { viewport });
  // A visitor who chose before: the cookie notice does not cover the page.
  await context.addCookies([{ name: "cookiekeuze", value: "weigeren", url: fixture.origins.defect }]);
  await context.addInitScript({ path: INPAGE_PATH });
  const page = await context.newPage();
  await loadPage(page, `${fixture.origins.defect}${path}`);
  return page;
}

async function probe(path: string, find: (trigger: Described) => boolean, viewport?: { width: number; height: number }, parts: ModelPart[] = modelParts): Promise<DialogState> {
  const page = await open(path, viewport);
  try {
    const trigger = (await call<Described[]>(page, "triggers")).find(find);
    assert.ok(trigger, `no trigger on ${path}`);
    const writesBefore = fixture.writes().length;
    const { dialog } = await probeTrigger(page, trigger, { label: "P01", url: page.url(), outDir: scratch, viewport: viewport ? `${viewport.width}x${viewport.height}` : "1280x800", socketMessagesBlocked: () => 0, seenSettings: new Set(), modelParts: parts });
    // Pressing a close button is fine; nothing may be sent.
    assert.equal(fixture.writes().length, writesBefore);
    probed.push(dialog);
    return dialog;
  } finally {
    await page.context().close();
  }
}

test("the menu button on a narrow screen opens content without saying it is open, and Tab passes the page before it reaches the menu (#831, #824)", async () => {
  const dialog = await probe("/", (trigger) => String(trigger.path.at(-1)).includes("button") && trigger.text === "" && trigger.box.width > 0, { width: 360, height: 740 });
  assert.equal(dialog.opened, true);
  assert.notEqual(dialog.activatedBy, null);
  // It shows and hides the menu, while its own state stays unset.
  assert.equal(dialog.kind, "uitklapper");
  assert.equal(dialog.stateChanged, false);
  assert.equal(measured(dialog.appeared)?.closesAgain, true);
  // The menu stands after the footer, far from the button: its text counts because pressing again hid it and once more showed it.
  assert.ok(measured(dialog.appeared)!.texts.length > 0 && measured(dialog.appeared)!.texts.every((text) => text.via === "revealed"), JSON.stringify(measured(dialog.appeared)));
  assert.deepEqual(dialog.triggerState, { before: { expanded: null, selected: null, pressed: null }, after: { expanded: null, selected: null, pressed: null } });
  assert.equal(dialog.modelState, "menu-smal");
  // 4.1.2-menuknop: the button has no name.
  assert.equal(dialog.triggerRole, "button");
  assert.equal(dialog.triggerName, "");
  assert.equal(measured(dialog.revealed)?.foundBy, "nieuw zichtbaar");
  assert.match(measured(dialog.revealed)!.where, /mobiel-menu/);
  assert.ok(measured(dialog.revealed)!.controls.some((control) => control.name === "Nieuws"));
  // 2.4.3-mobiel-menu: the menu stands after the footer, so Tab goes through the page first.
  assert.equal(dialog.focusToOpened?.movedOnOpen, false);
  assert.equal(dialog.focusToOpened!.reached, true);
  assert.ok(dialog.focusToOpened!.stopsBefore! > 5, JSON.stringify(dialog.focusToOpened));
  assert.equal(dialog.focusToOpened!.between.length, 6);
});

test("the chat button says it is expanded, the chat holds focus, Escape does not close it and its close mark is out of reach of the keyboard (#831)", async () => {
  const dialog = await probe("/", (trigger) => trigger.text === "Chat met ons");
  assert.equal(dialog.kind, "uitklapper");
  assert.deepEqual(dialog.triggerState, { before: { expanded: "false", selected: null, pressed: null }, after: { expanded: "true", selected: null, pressed: null } });
  assert.equal(dialog.modelState, "chat");
  assert.equal(dialog.triggerName, "Chat met ons");
  assert.equal(measured(dialog.revealed)?.foundBy, "aria-controls");
  assert.equal(dialog.focusToOpened?.movedOnOpen, true);
  assert.equal(dialog.focusMovedInto, true);
  // 2.1.2-chat: Tab does nothing in the field, and Escape leaves the chat open.
  assert.equal(dialog.focusStaysInside, true);
  assert.equal(dialog.escapeCloses, false);
  assert.equal(dialog.closedBy, null);
  assert.deepEqual(dialog.closeControl, { control: 'div "×"', keyboard: false, closes: null, focusReturnsToTrigger: null });
});

test("a question that opens its answer records the bold paragraphs that look like headings, and Tab from it lands in the answer (#831, #824)", async () => {
  const dialog = await probe("/veelgestelde-vragen.html", (trigger) => trigger.text === "Wanneer wordt mijn afval opgehaald?");
  assert.equal(dialog.kind, "uitklapper");
  // Only the second question is a state of the model; the third is not.
  assert.equal(dialog.modelState, null);
  assert.match(measured(dialog.revealed)!.where, /antwoord-3/);
  assert.deepEqual(measured(dialog.revealed)!.boldOnly, ["Restafval en papier", "Grofvuil"]);
  assert.deepEqual(measured(dialog.revealed)!.headings, []);
  assert.deepEqual(dialog.focusToOpened, { movedOnOpen: false, stopsBefore: 0, reached: true, stopsWalked: 1, between: [] });
  // An answer that does not take focus is no panel: no Escape, no close control.
  assert.equal(dialog.escapeCloses, null);
  assert.equal(dialog.closedBy, undefined);
});

test("the answer with the fee table shows its image with an empty alt, and the engines only report what stands in the answer (#831)", async () => {
  const dialog = await probe("/veelgestelde-vragen.html", (trigger) => trigger.text === "Wat kost een paspoort of rijbewijs?");
  assert.equal(dialog.modelState, "faq");
  assert.equal(measured(dialog.revealed)!.images.length, 1);
  assert.equal(measured(dialog.revealed)!.images[0]!.src, "tarieven.svg");
  assert.equal(measured(dialog.revealed)!.images[0]!.alt, "");
  // Whatever the engines report, it is about an element inside the answer: none of the page's own failures come along.
  for (const failure of measured(dialog.engineFailures)) assert.ok(failure.nodes > 0);
});

test("a dialog that Escape leaves open closes with its own button, and one no state of the model covers gets contrast, target size and a Tab walk (#831)", async () => {
  const run = async (parts: ModelPart[]): Promise<DialogState> => (await onSessionSite("/sticky-dialog.html", "Meer uitleg", parts)).dialog;
  const unknown = await run([]);
  assert.equal(unknown.kind, "dialoog of zijpaneel");
  assert.equal(unknown.modelState, null);
  // D4: Escape leaves it open; the button named Sluiten closes it with Enter, and focus goes back to the trigger.
  assert.equal(unknown.escapeCloses, false);
  assert.equal(unknown.closedBy, "sluitknop");
  assert.deepEqual(unknown.closeControl, { control: 'button "Sluiten"', keyboard: true, closes: true, focusReturnsToTrigger: true });
  assert.equal(unknown.focusReturnsToTrigger, true);
  // D6: what only this probe sees.
  const measured = unknown.unknownDialog!;
  assert.ok(!("error" in measured.targets) && !("error" in measured.contrast) && !("error" in measured.focus), JSON.stringify(measured));
  // The close button and the link below it are both under 24 pixels high.
  // The height of the link follows the fonts of the system: 18 on macOS, 17 on Linux.
  assert.deepEqual(measured.targets.small.map((row) => [row.control, row.width]), [['button "×"', 16], ['a "Verder lezen"', 80.4]]);
  assert.equal(measured.targets.small[0]!.height, 16);
  assert.ok(measured.targets.small[1]!.height < 24, JSON.stringify(measured.targets.small[1]));
  assert.ok(measured.contrast.rows.some((row) => row.text.includes("lastig te lezen") && row.outcome === "failed"), JSON.stringify(measured.contrast));
  const link = measured.focus.stops.find((stop) => stop.control.includes("Verder lezen"));
  assert.ok(link, JSON.stringify(measured.focus));
  assert.equal(link.inDialog, true);
  // A dialog the model covers is measured there, not again here.
  const known = await run([{ id: "uitleg", postcondition: { kind: "dialog-open" } }]);
  assert.equal(known.modelState, "uitleg");
  assert.equal(known.unknownDialog, undefined);
  assert.equal(known.closedBy, "sluitknop");
});

/** Probe one trigger on a page of the session test site; `sent` is what the page marked as sent, and what reached the server. */
async function onSessionSite(path: string, triggerText: string, parts: ModelPart[] = [], mayWrite = false, lingerMs = 0): Promise<{ dialog: DialogState; sent: string | null; posted: string[] }> {
  const context = mayWrite ? await writingContext() : await newContext(browser);
  await context.addInitScript({ path: INPAGE_PATH });
  const page = await context.newPage();
  const before = session.requests.length;
  try {
    await loadPage(page, `${session.origin}${path}`);
    const trigger = (await call<Described[]>(page, "triggers")).find((entry) => entry.text === triggerText)!;
    const { dialog } = await probeTrigger(page, trigger, { label: "P02", url: page.url(), outDir: scratch, viewport: "1280x800", socketMessagesBlocked: () => 0, seenSettings: new Set(), modelParts: parts });
    probed.push(dialog);
    // The page stays open a while, as it may between two steps: a timer it started can fire.
    if (lingerMs > 0) await page.waitForTimeout(lingerMs);
    const sent = await page.evaluate(() => document.body.dataset.sent ?? null);
    return { dialog, sent, posted: session.requests.slice(before).filter((request) => request.method !== "GET" && request.method !== "HEAD").map((request) => request.path) };
  } finally {
    await context.close();
  }
}

test("the close control is the one whose whole name says it closes: not Annuleer aanvraag, not a share link X, not running text with sluit (#831)", async () => {
  const { dialog, sent, posted } = await onSessionSite("/close-choice.html", "Meer over de aanvraag");
  assert.equal(dialog.escapeCloses, false);
  assert.deepEqual(dialog.closeControl, { control: 'button "Sluiten"', keyboard: true, closes: true, focusReturnsToTrigger: true });
  assert.equal(dialog.closedBy, "sluitknop");
  // Nothing that cancels the application was pressed, and nothing was sent.
  assert.equal(sent, null);
  assert.deepEqual(posted, []);
});

test("in that dialog only Sluiten is a close candidate; a region holding the trigger is never searched (#831)", async () => {
  const context = await newContext(browser);
  await context.addInitScript({ path: INPAGE_PATH });
  const page = await context.newPage();
  try {
    await loadPage(page, `${session.origin}/close-choice.html`);
    await page.click("#open");
    const [dialog] = await call<Described[]>(page, "visibleDialogs");
    assert.equal((await closeControlOf(page, dialog!.ref))?.name, "Sluiten");
    // The main element around the trigger lies over nothing: no close control is looked for there.
    const main = await call<number>(page, "refFor", ["main"]);
    assert.deepEqual(await call<unknown[]>(page, "closeCandidates", main), []);
  } finally {
    await context.close();
  }
});

/** Open the dialog on a page of the session test site by hand and ask which control the probe would take to close it, without pressing anything. */
async function closeChoiceOn(path: string): Promise<{ choice: Awaited<ReturnType<typeof closeControlOf>>; candidates: { text: string; glyph: boolean }[] }> {
  const context = await newContext(browser);
  await context.addInitScript({ path: INPAGE_PATH });
  const page = await context.newPage();
  try {
    await loadPage(page, `${session.origin}${path}`);
    await page.click("#open");
    const [dialog] = await call<Described[]>(page, "visibleDialogs");
    return { choice: await closeControlOf(page, dialog!.ref), candidates: await call<{ text: string; glyph: boolean }[]>(page, "closeCandidates", dialog!.ref) };
  } finally {
    await context.close();
  }
}

test("a title, aria-labelledby, a submit button in a web component and a reset button never make a close control (#831)", async () => {
  const { choice, candidates } = await closeChoiceOn("/tricky-names.html");
  // "Verwijder alles" with title Sluiten is named by its text, and the × is named "Account opheffen" by aria-labelledby.
  assert.equal(choice, null);
  // The inner button of the submit component and the reset button are no candidates at all.
  assert.deepEqual(candidates.map((entry) => entry.text).sort(), ["Verwijder alles", "×"]);
});

test("a Sluiten button in a form with method dialog is a close control (#831)", async () => {
  const { choice } = await closeChoiceOn("/method-dialog.html");
  assert.equal(choice?.name, "Sluiten");
  assert.equal(choice?.candidate.keyboard, true);
});

test("a bare Annuleren in \"Wilt u uw afspraak annuleren?\" is never pressed (#831)", async () => {
  const { dialog, sent, posted } = await onSessionSite("/cancel-question.html", "Afspraak annuleren");
  assert.equal(dialog.escapeCloses, false);
  assert.equal(dialog.closeControl, null);
  assert.equal(dialog.closedBy, null);
  assert.equal(sent, null);
  assert.deepEqual(posted, []);
});

test("a close button whose Enter sends a request is not pressed again with Space (#831)", async () => {
  const { dialog, posted } = await onSessionSite("/closing-sends.html", "Toon melding");
  assert.equal(measured(dialog.closeControl)?.closes, null);
  assert.match(dialog.closeControl!.reasonNl!, /naar de site sturen/);
  // At most the one request of Enter (the test browser may hold it back); Space did not add a second.
  assert.ok(posted.length <= 1, JSON.stringify(posted));
});

/** A context of a run that may send to the session test site, with the guard a probe of the sweep has. */
async function writingContext(): Promise<BrowserContext> {
  const permission: WritePermission = { ...decideWrites(`${session.origin}/`, { allowWrites: true })!, maxWrites: 100, spacingSeconds: 0 };
  return newContext(browser, { writes: writeAccess(scratch, permission, "test") }, { active: true, blocked: 0 });
}

test("on a run that may send, a request of a close button never reaches the site: closing holds every write back (#831)", async () => {
  // The permission is real: outside the close step the same request does reach the site.
  const context = await writingContext();
  try {
    const page = await context.newPage();
    await loadPage(page, `${session.origin}/closing-sends.html`);
    const before = session.requests.length;
    await page.evaluate(() => fetch("/melding-gelezen", { method: "POST", body: "ja" }).catch(() => undefined));
    await page.waitForTimeout(300);
    assert.deepEqual(session.requests.slice(before).filter((request) => request.method === "POST").map((request) => request.path), ["/melding-gelezen"]);
  } finally {
    await context.close();
  }
  const { dialog, posted } = await onSessionSite("/closing-sends.html", "Toon melding", [], true);
  assert.equal(measured(dialog.closeControl)?.closes, null);
  assert.match(dialog.closeControl!.reasonNl!, /tegengehouden/);
  assert.deepEqual(posted, []);
});

test("on a run that may send, a write a timer starts half a second after Escape never reaches the site (#831)", async () => {
  const { dialog, sent, posted } = await onSessionSite("/escape-delayed.html", "Toon bericht", [], true, 1500);
  assert.equal(dialog.closedBy, "Escape");
  // The timer ran: the page marked it. Its request was held back.
  assert.equal(sent, "na-escape");
  assert.deepEqual(posted, []);
});

test("a close button that asks for confirmation is pressed with Enter only: Space would confirm, so the probe stops (#831)", async () => {
  const { dialog, sent, posted } = await onSessionSite("/confirm-dialog.html", "Afspraak wijzigen");
  assert.equal(dialog.escapeCloses, false);
  assert.equal(measured(dialog.closeControl)?.control, 'button "Sluiten"');
  assert.equal(measured(dialog.closeControl)?.closes, null);
  assert.match(dialog.closeControl!.reasonNl!, /spatiebalk is niet ingedrukt/);
  assert.equal(dialog.closedBy, null);
  assert.equal(sent, null);
  assert.deepEqual(posted, []);
});

test("the dossier gives each criterion its part of what the triggers opened, and the dialogs rows leave that part out (#831)", () => {
  const run = { states: { dialogs: probed, examined: { triggers: probed.length }, skipped: [] }, pages: [{ label: "P01", facts: { images: [] } }] } as unknown as RunData;
  const structure = revealedContent(run, "1.3.1") as { examined: boolean; inModel: number; rows: { trigger: string; boldOnly: string[] }[] };
  assert.equal(structure.examined, true);
  // The menu, the chat and the second answer are states of the model, measured there.
  assert.equal(structure.inModel, 3);
  assert.deepEqual(structure.rows.map((row) => [row.trigger, row.boldOnly]), [["Wanneer wordt mijn afval opgehaald?", ["Restafval en papier", "Grofvuil"]]]);
  const contrast = revealedContent(run, "1.4.3") as { dialogsOutsideModel: number; rows: { trigger: string; rows: { text: string }[] }[] };
  assert.equal(contrast.dialogsOutsideModel, 7);
  const sticky = contrast.rows.find((row) => row.trigger === "Meer uitleg")!;
  assert.ok(sticky.rows.some((row) => row.text.includes("lastig te lezen")));
  const targets = revealedContent(run, "2.5.8") as { rows: { trigger: string; small: unknown[] }[] };
  assert.equal(targets.rows.find((row) => row.trigger === "Meer uitleg")!.small.length, 2);
  const focus = revealedContent(run, "2.4.7") as { rows: { trigger: string; stops: { inDialog: boolean }[] }[] };
  assert.ok(focus.rows.find((row) => row.trigger === "Meer uitleg")!.stops.some((stop) => stop.inDialog));
  assert.equal((revealedContent(run, "3.1.1") as { examined: boolean }).examined, false);
  // The rows for 4.1.2, 2.4.3 and 2.1.2 keep the state, what opened with its names and how it closed, and not the rest.
  const rows = (dialogs(run, "4.1.2") as { dialogs: Record<string, unknown>[] }).dialogs;
  const menu = rows.find((row) => row.trigger === "button")!;
  assert.deepEqual(Object.keys(menu.revealed as object).sort(), ["controls", "foundBy", "parts", "where"]);
  assert.ok(menu.focusToOpened);
  assert.ok(rows.every((row) => !("unknownDialog" in row)));
  assert.equal(rows.find((row) => row.trigger === "Meer uitleg")!.closedBy, "sluitknop");
  // A run from before these measurements says so instead of giving empty rows.
  const older = { states: { dialogs: probed.map(({ triggerState: _state, ...rest }) => rest), examined: { triggers: 1 }, skipped: [] }, pages: [] } as unknown as RunData;
  assert.equal((revealedContent(older, "1.3.1") as { examined: boolean }).examined, false);
});

test("identical rows from several pages are one row with the places where they were seen (#831)", () => {
  const row = (page: string): DialogState => ({ page, viewport: "1280x800", trigger: "Vraag", triggerWhere: "#v", opened: true, activatedBy: "Enter", kind: "uitklapper", dialogName: null, focusMovedInto: false, focusAfterOpen: null, tabStopsInside: null, focusStaysInside: null, escapeCloses: null, focusReturnsToTrigger: null, controlsInside: [], engineFailures: [], screenshot: `${page}.png`, triggerState: { before: null, after: null }, modelState: null, revealed: { foundBy: "nieuw zichtbaar", where: "#antwoord", parts: 1, controls: [], headings: [], boldOnly: ["Kop"], lists: 0, tables: 0, images: [{ tag: "img", src: null, alt: "", accessibleName: null, role: null, ignored: true, size: "10x10", inControl: null }] } });
  const run = { states: { dialogs: [row("P01"), row("P02")], examined: { triggers: 2 }, skipped: [] }, pages: [{ label: "P01", facts: { images: [{ visible: true, src: "", alt: "" }] } }] } as unknown as RunData;
  const structure = revealedContent(run, "1.3.1") as { rows: { seenOn: string[]; screenshot: string }[] };
  assert.equal(structure.rows.length, 1);
  assert.deepEqual(structure.rows[0]!.seenOn, ["P01 (1280x800)", "P02 (1280x800)"]);
  assert.equal(structure.rows[0]!.screenshot, "P01.png");
  // An image without a source is never taken for one on a page that also has none.
  const images = revealedContent(run, "1.1.1") as { rows: { images: unknown[] }[] };
  assert.equal(images.rows[0]!.images.length, 1);
});
