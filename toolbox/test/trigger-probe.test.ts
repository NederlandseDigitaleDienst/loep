import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright";
import { startFixture, type FixtureServer } from "../fixtures/serve.ts";
import { startServer, type FixtureServer as SessionSite } from "./fixtures/session-site/server.ts";
import { call } from "../src/browser/call.ts";
import { INPAGE_PATH, launchBrowser, loadPage, newContext } from "../src/browser/session.ts";
import type { Described } from "../src/instruments/activate.ts";
import { probeTrigger, type ModelPart } from "../src/instruments/dialog.ts";
import { dialogs, revealedContent } from "../src/lib/extractors.ts";
import type { DialogState, RunData } from "../src/lib/rundata.ts";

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
  scratch = mkdtempSync(join(tmpdir(), "loep-trigger-probe-"));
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
  assert.equal(dialog.appeared?.closesAgain, true);
  assert.deepEqual(dialog.triggerState, { before: { expanded: null, selected: null, pressed: null }, after: { expanded: null, selected: null, pressed: null } });
  assert.equal(dialog.modelState, "menu-smal");
  // 4.1.2-menuknop: the button has no name.
  assert.equal(dialog.triggerRole, "button");
  assert.equal(dialog.triggerName, "");
  assert.equal(dialog.revealed?.foundBy, "nieuw zichtbaar");
  assert.match(dialog.revealed!.where, /mobiel-menu/);
  assert.ok(dialog.revealed!.controls.some((control) => control.name === "Nieuws"));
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
  assert.equal(dialog.revealed?.foundBy, "aria-controls");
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
  assert.match(dialog.revealed!.where, /antwoord-3/);
  assert.deepEqual(dialog.revealed!.boldOnly, ["Restafval en papier", "Grofvuil"]);
  assert.deepEqual(dialog.revealed!.headings, []);
  assert.deepEqual(dialog.focusToOpened, { movedOnOpen: false, stopsBefore: 0, reached: true, stopsWalked: 1, between: [] });
  // An answer that does not take focus is no panel: no Escape, no close control.
  assert.equal(dialog.escapeCloses, null);
  assert.equal(dialog.closedBy, undefined);
});

test("the answer with the fee table shows its image with an empty alt, and the engines only report what stands in the answer (#831)", async () => {
  const dialog = await probe("/veelgestelde-vragen.html", (trigger) => trigger.text === "Wat kost een paspoort of rijbewijs?");
  assert.equal(dialog.modelState, "faq");
  assert.equal(dialog.revealed!.images.length, 1);
  assert.equal(dialog.revealed!.images[0]!.src, "tarieven.svg");
  assert.equal(dialog.revealed!.images[0]!.alt, "");
  // Whatever the engines report, it is about an element inside the answer: none of the page's own failures come along.
  for (const failure of dialog.engineFailures) assert.ok(failure.nodes > 0);
});

test("a dialog that Escape leaves open closes with its own button, and one no state of the model covers gets contrast, target size and a Tab walk (#831)", async () => {
  const run = async (parts: ModelPart[]): Promise<DialogState> => {
    const context = await newContext(browser);
    await context.addInitScript({ path: INPAGE_PATH });
    const page = await context.newPage();
    try {
      await loadPage(page, `${session.origin}/sticky-dialog.html`);
      const trigger = (await call<Described[]>(page, "triggers")).find((entry) => entry.text === "Meer uitleg")!;
      const { dialog } = await probeTrigger(page, trigger, { label: "P02", url: page.url(), outDir: scratch, viewport: "1280x800", socketMessagesBlocked: () => 0, seenSettings: new Set(), modelParts: parts });
      probed.push(dialog);
      return dialog;
    } finally {
      await context.close();
    }
  };
  const unknown = await run([]);
  assert.equal(unknown.kind, "dialoog of zijpaneel");
  assert.equal(unknown.modelState, null);
  // D4: Escape leaves it open; the button named Sluiten closes it with Enter, and focus goes back to the trigger.
  assert.equal(unknown.escapeCloses, false);
  assert.equal(unknown.closedBy, "sluitknop");
  assert.deepEqual(unknown.closeControl, { control: 'button "×"', keyboard: true, closes: true, focusReturnsToTrigger: true });
  assert.equal(unknown.focusReturnsToTrigger, true);
  // D6: what only this probe sees.
  const measured = unknown.unknownDialog!;
  assert.ok(!("error" in measured.targets) && !("error" in measured.contrast) && !("error" in measured.focus), JSON.stringify(measured));
  // The close button and the link below it are both under 24 pixels high.
  assert.deepEqual(measured.targets.small.map((row) => [row.control, row.width, row.height]), [['button "×"', 16, 16], ['a "Verder lezen"', 80.4, 18]]);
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

test("the dossier gives each criterion its part of what the triggers opened, and the dialogs rows leave that part out (#831)", () => {
  const run = { states: { dialogs: probed, examined: { triggers: probed.length }, skipped: [] }, pages: [{ label: "P01", facts: { images: [] } }] } as unknown as RunData;
  const structure = revealedContent(run, "1.3.1") as { examined: boolean; inModel: number; rows: { trigger: string; boldOnly: string[] }[] };
  assert.equal(structure.examined, true);
  // The menu, the chat and the second answer are states of the model, measured there.
  assert.equal(structure.inModel, 3);
  assert.deepEqual(structure.rows.map((row) => [row.trigger, row.boldOnly]), [["Wanneer wordt mijn afval opgehaald?", ["Restafval en papier", "Grofvuil"]]]);
  const contrast = revealedContent(run, "1.4.3") as { dialogsOutsideModel: number; rows: { trigger: string; rows: { text: string }[] }[] };
  assert.equal(contrast.dialogsOutsideModel, 1);
  assert.equal(contrast.rows[0]!.trigger, "Meer uitleg");
  assert.ok(contrast.rows[0]!.rows.some((row) => row.text.includes("lastig te lezen")));
  const targets = revealedContent(run, "2.5.8") as { rows: { small: unknown[] }[] };
  assert.equal(targets.rows[0]!.small.length, 2);
  const focus = revealedContent(run, "2.4.7") as { rows: { stops: { inDialog: boolean }[] }[] };
  assert.ok(focus.rows[0]!.stops.some((stop) => stop.inDialog));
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
