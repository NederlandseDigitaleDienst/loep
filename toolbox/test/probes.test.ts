import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright";
import { call } from "../src/browser/call.ts";
import { INPAGE_PATH, launchBrowser, loadPage, newContext } from "../src/browser/session.ts";
import type { Described } from "../src/instruments/activate.ts";
import { probeTrigger } from "../src/instruments/dialog.ts";
import { PNG } from "pngjs";
import { elementContrast, pageContrast } from "../src/instruments/contrast.ts";
import { boundaryOf, fateOf, forcedColoursProbe, type ForcedProbe } from "../src/instruments/forced.ts";
import { uiContrast } from "../src/lib/extractors.ts";
import { contentKey, type IdentifiableElement } from "../src/lib/element-identity.ts";
import type { RunData } from "../src/lib/rundata.ts";
import { collectFacts, frameListeners } from "../src/instruments/facts.ts";
import { arrowReach, skipLinkProbe, tabWalk, triesArrows } from "../src/instruments/keyboard.ts";
import { MOVED } from "../src/instruments/focuspicture.ts";
import { probeHoverTarget } from "../src/instruments/hover.ts";
import { firstKeyReaction, KEYS, leaveTextEntry, type FreshPage, type KeyReaction, type UnattributedChange } from "../src/instruments/keys.ts";
import { spacingEffect, spacingFromLoad } from "../src/instruments/overflow.ts";
import type { States } from "../src/lib/rundata.ts";
import type { SkipLinkAim } from "../src/lib/rundata.ts";
import { mediaReport } from "../src/instruments/media.ts";
import { downEventTargets, downKind, probeDownEvent } from "../src/instruments/pointer.ts";
import { coversContent, overlays } from "../src/session/recipe.ts";
import { mediaOfRun } from "../src/commands/listen-media.ts";
import { textBehindSomething } from "../src/commands/modelsweep.ts";
import { startServer, type FixtureServer } from "./fixtures/session-site/server.ts";
import { tempDir } from "./temp-dir.ts";
import { measured } from "./measured.ts";

let site: FixtureServer;
let browser: Browser;

before(async () => {
  site = await startServer();
  browser = await launchBrowser();
});

after(async () => {
  await browser.close();
  await site.close();
});

async function open(path: string): Promise<Page> {
  const context = await newContext(browser);
  await context.addInitScript({ path: INPAGE_PATH });
  const page = await context.newPage();
  await loadPage(page, `${site.origin}${path}`);
  return page;
}

test("a walk that starts on an element and meets one that throws focus away right after it goes on, and does not read it as leaving the document", async () => {
  const page = await open("/throw-after-start.html");
  // As in a state: the walk starts where the opening left focus, here the field, and the very next element blurs itself.
  await page.focus("#filter");
  const dir = tempDir("loep-throw-after-start-");
  const walk = (await tabWalk(page, { continueAfterFocusLoss: true, focusDir: join(dir, "focus"), focusPath: "focus" })) as { outcome: string; stops: { text: string }[] };
  assert.deepEqual(walk.stops.map((stop) => stop.text), ["Daarna", "Laatste"]);
  assert.equal(walk.outcome, "focus-lost-continued");
  await page.context().close();
});

test("a walk in a modal dialog or over an inert page does not read the page behind it as throwing focus away", async () => {
  // As in a state: the walk starts where opening left focus. Past the last button focus goes to the browser,
  // and the footer link behind the layer cannot take focus at all; that is no script removing focus (F55).
  for (const path of ["/modal-before-footer.html", "/modal-before-footer.html#melding"]) {
    const page = await open(path);
    const dir = tempDir("loep-modal-before-footer-");
    const walk = (await tabWalk(page, { continueAfterFocusLoss: true, focusDir: join(dir, "focus"), focusPath: "focus" })) as { outcome: string; focusThrownAwayBy?: unknown[] };
    assert.equal(walk.focusThrownAwayBy, undefined, path);
    assert.equal(walk.outcome, "completed", path);
    await page.context().close();
  }
});

/** Every key on a page, as the sweep goes on: after a reaction the page opens again and the rest of the keys follow. */
async function allKeys(path: string, keys: string[] = KEYS): Promise<{ reactions: KeyReaction[]; unattributed: UnattributedChange[] }> {
  const reactions: KeyReaction[] = [];
  const unattributed: UnattributedChange[] = [];
  const fresh = async (): Promise<FreshPage> => {
    const page = await open(path);
    return { page, close: () => page.context().close() };
  };
  for (let rest = keys; rest.length > 0; ) {
    const { page, close } = await fresh();
    const round = await firstKeyReaction(page, rest, fresh);
    await close();
    if (round.reaction) reactions.push(round.reaction);
    unattributed.push(...round.unattributed);
    rest = round.next === null ? [] : rest.slice(round.next);
  }
  return { reactions, unattributed };
}

test("the key probe sees a key that shows a panel or flips a state without moving focus, and not a clock", async () => {
  const { reactions, unattributed } = await allKeys("/keys.html");
  assert.deepEqual(reactions.map(({ key, change }) => [key, change]), [
    ["c", 'tekst verschenen: "Chat met ons: waarmee kunnen wij helpen?"'],
    ["m", "toestand gewijzigd: #mute: aria-pressed=false -> aria-pressed=true"],
  ]);
  assert.deepEqual(reactions[0]!.details.appeared, ["Chat met ons: waarmee kunnen wij helpen?"]);
  assert.equal(reactions[0]!.details.focus, null);
  assert.deepEqual(unattributed, []);
});

test("the key probe sees a key that asks for full screen, which a headless browser does not show", async () => {
  const { reactions } = await allKeys("/keys-fullscreen.html");
  assert.equal(reactions[0]?.key, "f");
  assert.match(reactions[0]!.change, /^volledig scherm aangevraagd/);
});

test("a block that turns by itself, or a dialog that opens after a while, is not put down to the key that was pressed then", async () => {
  for (const [query, own] of [["ms=1500", /zwembad/], ["ms=60000&melding", /dialoog/]] as const) {
    const { reactions, unattributed } = await allKeys(`/keys-carousel.html?${query}`);
    assert.deepEqual(reactions, [], query);
    // What was set aside is kept, so that a judge can see that the page changed and why it did not count.
    assert.ok(unattributed.some((entry) => own.test(entry.change)), query);
    assert.ok(unattributed.every((entry) => entry.reasonNl === "de verandering kwam niet terug toen de toets opnieuw werd ingedrukt"), query);
  }
});

test("a real shortcut on a page with a block that turns by itself still counts, also when it turns that same block", async () => {
  const search = await allKeys("/keys-carousel.html?ms=1500&s");
  assert.deepEqual(search.reactions.map(({ key, change }) => [key, change]), [["s", 'tekst verschenen: "Waar zoekt u naar?"']]);
  const next = await allKeys("/keys-carousel.html?ms=1500&n");
  assert.deepEqual(next.reactions.map(({ key }) => key), ["n"]);
});

test("a shortcut that takes a while is put down to its own key, and one of two keys is still seen", async () => {
  const { reactions } = await allKeys("/keys-late.html", ["a", "b", "c", "d", "e", "f", "g", "h", "i"]);
  assert.deepEqual(reactions.map(({ key, change }) => [key, change]), [
    ["c", 'tekst verschenen: "Chat met ons"'],
    ["h", 'tekst verschenen: "Overzicht van al uw zaken"'],
  ]);
});

test("a change that cannot be tried again is not called a reaction, and says why", async () => {
  const page = await open("/keys.html");
  const { reaction, unattributed } = await firstKeyReaction(page, ["c"], async () => null);
  assert.equal(reaction, null);
  assert.match(unattributed[0]!.reasonNl, /^niet te herhalen/);
  await page.context().close();
});

test("the press probe records what happens on pointer down and whether releasing elsewhere takes it back", async () => {
  const listening = new Set(["button"]);
  const probe = async (id: string): Promise<NonNullable<Awaited<ReturnType<typeof probeDownEvent>>>> => {
    const page = await open("/press.html");
    const target = (await downEventTargets(page, listening)).find((entry) => entry.path.join() === `#${id}`) as Described;
    const result = await probeDownEvent(page, target, { label: "P1", listening });
    await page.context().close();
    return result!;
  };
  // A function that completes on the press and stays: no way to back out.
  const onDown = await probe("on-down");
  assert.equal(onDown.changeOnDown, 'tekst verschenen: "Bedankt voor uw oordeel."; statusmelding: "Bedankt voor uw oordeel."');
  assert.equal(onDown.changeAfterReleaseElsewhere, null);
  assert.equal(onDown.undoneByReleasingElsewhere, false);
  // Something that shows on the press and goes on release: the user can back out.
  const preview = await probe("preview");
  assert.equal(preview.changeOnDown, 'tekst verschenen: "Dit is het voorbeeld."');
  assert.equal(preview.changeAfterReleaseElsewhere, 'tekst verdwenen: "Dit is het voorbeeld."');
  assert.equal(preview.undoneByReleasingElsewhere, true);
  // A button that only looks pressed and acts on the click: no reaction on down, and none after releasing elsewhere.
  const plain = await probe("plain");
  assert.equal(plain.changeOnDown, null);
  assert.equal(plain.changeAfterReleaseElsewhere, null);
  assert.equal(plain.undoneByReleasingElsewhere, undefined);
  assert.ok(Object.keys(plain.details!.onDown.style).length > 0, "the look of the pressed button is recorded, not counted");
});

test("the press probe finds a box through its label and a switch through the document, one of each kind, and sees a state that flips", async () => {
  const page = await open("/toggles.html");
  const withoutDocument = await downEventTargets(page, new Set(["label"]));
  // Which elements listen is kept per element: the field has a label too, but that label does not listen.
  assert.deepEqual(withoutDocument.map((target) => [target.path.join(), target.kind, target.stateful, target.via]), [["#cb1", "input[checkbox]", true, "own"], ["#cb2", "input[checkbox]", true, "own"]], "a box with an id is found through the label around it");
  const targets = await downEventTargets(page, new Set(["label"]), true);
  const byId = (id: string) => targets.find((target) => target.path.join() === `#${id}`)!;
  assert.deepEqual([byId("schakelaar").kind, byId("schakelaar").stateful, byId("schakelaar").via], ["span[switch]", true, "delegated"]);
  assert.equal(downKind(byId("cb1")), downKind(byId("cb2")), "boxes of one list are one kind, whatever their label");
  assert.notEqual(downKind(byId("cb1")), downKind(byId("schakelaar")));
  assert.equal(byId("pale").via, "delegated", "with a listener on the document every control is a candidate");
  await page.context().close();
  const press = async (id: string) => {
    const fresh = await open("/toggles.html");
    const target = (await downEventTargets(fresh, new Set(["label"]), true)).find((entry) => entry.path.join() === `#${id}`)!;
    const result = await probeDownEvent(fresh, target, { label: "P1", listening: new Set(["label"]) });
    await fresh.context().close();
    return result!;
  };
  const box = await press("cb1");
  assert.match(String(box.changeOnDown), /toestand gewijzigd: .*checked/);
  assert.deepEqual(box.effectOnDown, ["toestand"]);
  assert.equal(box.undoneByReleasingElsewhere, false, "the box stays ticked after releasing elsewhere");
  assert.deepEqual([box.kind, box.via], ["input[checkbox]", "own"]);
  const toggle = await press("schakelaar");
  assert.deepEqual(toggle.effectOnDown, ["toestand"]);
  assert.equal(toggle.via, "delegated");
  const link = await press("pale");
  assert.equal(link.changeOnDown, null, "a link that only acts on the click does nothing on the press");
});

test("focus is taken out of a text field before the single keys are pressed, and left on anything else", async () => {
  const page = await open("/toggles.html");
  await page.focus("#q");
  const left = await leaveTextEntry(page);
  assert.equal(left.moved, true);
  assert.match(left.focusWas!, /^input .*#q$/);
  assert.deepEqual(await firstKeyReaction(page, ["a", "b", "c"], async () => null), { reaction: null, unattributed: [], next: null }, "a letter is no longer input");
  assert.equal(await page.inputValue("#q"), "");
  await page.focus("#schakelaar");
  assert.equal((await leaveTextEntry(page)).moved, false);
  assert.equal(await page.evaluate(() => document.activeElement?.id), "schakelaar");
  await page.context().close();
});

test("the hover probe measures the text of a link while it is pointed at and while it has focus", async () => {
  const page = await open("/toggles.html");
  const target = (await call<Described[]>(page, "hoverTargets")).find((entry) => entry.path.join() === "#pale")!;
  const contrast: NonNullable<States["hoverContrast"]> = [];
  await probeHoverTarget(page, target, { label: "P1", outDir: tempDir("loep-hover-"), screenshot: (trigger) => `${trigger}.png`, contrast });
  const of = (trigger: string) => measured(contrast.find((entry) => entry.trigger === trigger)!.texts)[0]!;
  assert.deepEqual([of("hover").foreground, of("hover").outcome], ["#c8c8c8", "failed"], "the colour under the pointer, which the measurement at rest never sees");
  assert.deepEqual([of("focus").foreground, of("focus").outcome], ["#1a1a1a", "passed"]);
  // A field is not a link or a button: its text does not change colour under the pointer as a rule, and it is left out.
  const field = (await call<Described[]>(page, "hoverTargets")).find((entry) => entry.path.join() === "#q")!;
  await probeHoverTarget(page, field, { label: "P1", outDir: tempDir("loep-hover-"), screenshot: (trigger) => `${trigger}.png`, contrast });
  assert.equal(contrast.length, 2);
  await page.context().close();
});

test("the hover probe measures the boundary and the drawing of a control while it is pointed at, and leaves a link without a boundary out", async () => {
  const page = await open("/hover-boundary.html");
  const targets = await call<Described[]>(page, "hoverTargets");
  const nonText: NonNullable<States["hoverNonText"]> = [];
  const outDir = tempDir("loep-hover-");
  for (const id of ["#faint", "#search", "#plain"]) await probeHoverTarget(page, targets.find((entry) => entry.path.join() === id)!, { label: "P1", outDir, screenshot: (trigger) => `${trigger}.png`, nonText });
  const of = (id: string) => nonText.find((row) => row.where === id);
  // The border is dark at rest and pale under the pointer: only this probe sees the pale one.
  assert.deepEqual([of("#faint")!.boundary!.edge, of("#faint")!.boundary!.outcome], ["#e6e6e6", "kandidaat"]);
  // The magnifier turns pale under the pointer.
  const lines = of("#search")!.shapes.filter((shape) => shape.part === "lijn");
  assert.ok(lines.length > 0);
  assert.ok(lines.every((shape) => shape.foreground === "#dcdcdc" && shape.outcome === "kandidaat"), JSON.stringify(lines));
  // A link that only changes the colour of its text belongs to 1.4.3.
  assert.equal(of("#plain"), undefined);
  // Only under the pointer: focus is measured by the Tab walk.
  assert.equal(nonText.length, 2);

  // The dossier of 1.4.11 lists what does not reach 3:1, once per control, part and colours.
  const run = { pages: [{ label: "P1", item: { slug: "hover" }, tabwalk: { stops: [] }, tabwalkDark: null }], contrast: [{ url: "x", slug: "hover", scheme: "light", measurements: [], controls: [], graphics: [] }], states: { hoverNonText: nonText } } as unknown as RunData;
  const pointedAt = (uiContrast(run, "1.4.11") as { pointedAt: { examined: boolean; controlsMeasured: number; candidates: { where: string; part: string; foreground: string; ratio: number }[] } }).pointedAt;
  assert.equal(pointedAt.examined, true);
  assert.equal(pointedAt.controlsMeasured, 2);
  assert.ok(pointedAt.candidates.some((row) => row.where === "#faint" && row.part === "rand" && row.foreground === "#e6e6e6"), JSON.stringify(pointedAt.candidates));
  assert.ok(pointedAt.candidates.some((row) => row.where === "#search" && row.part === "lijn van de tekening" && row.foreground === "#dcdcdc"));
  assert.ok(pointedAt.candidates.every((row) => row.ratio < 3));
  // A run from before this probe says that it was not looked at.
  assert.equal((uiContrast({ ...run, states: {} } as unknown as RunData, "1.4.11") as { pointedAt: { examined: boolean } }).pointedAt.examined, false);
  await page.context().close();
});

test("a slider the browser draws gets no ratio of its own in the sweep or under the pointer, and is a row of its own in the dossier (#804)", async () => {
  const page = await open("/sliders.html");
  const sliders = ["#volume", "#middle", "#flush", "#gradient", "#hairline", "#under", "#ringed", "#mid-border", "#ramp", "#soft", "#fade", "#hidden-on-ramp", "#ring-on-grey", "#veiled"];
  const atRest = (await pageContrast(page)).controls;
  for (const id of sliders) {
    const measured = atRest.find((control) => control.where === id)!;
    assert.deepEqual([measured.outcome, measured.outside, measured.edgeRatio, measured.fillRatio], ["cantTell", null, null, null], `${id}: ${JSON.stringify(measured)}`);
    assert.match((measured as { reason?: string }).reason ?? "", /contrast <ref> --between/, id);
  }
  // A slider the page draws, and a field, are measured as before.
  // A slider the page draws, also one with a range input clipped away in its thumb, and a field, are measured as before.
  for (const id of ["#drawn", "#field", "#clipped"]) assert.equal((atRest.find((control) => control.where === id) as { reason?: string }).reason, undefined, id);
  assert.equal(atRest.find((control) => control.where === "#clipped")!.outcome, "duidelijk");
  assert.equal(atRest.find((control) => control.where === "#field")!.outcome, "duidelijk");

  const targets = await call<Described[]>(page, "hoverTargets");
  const nonText: NonNullable<States["hoverNonText"]> = [];
  const outDir = tempDir("loep-slider-");
  for (const id of ["#volume", "#middle"]) await probeHoverTarget(page, targets.find((entry) => entry.path.join() === id)!, { label: "P1", outDir, screenshot: (trigger) => `${trigger}.png`, nonText });
  assert.deepEqual(nonText.map((row) => [row.where, row.boundary!.outcome, row.boundary!.fillRatio]), [["#volume", "cantTell", null], ["#middle", "cantTell", null]]);

  // Two pages and a state with the same sliders: never one row for different sliders, nor one for a slider on more pages or in a state.
  const second = { ...nonText[0]!, page: "P2" };
  const inState = { ...nonText[0]!, state: "menu-open" };
  const run = {
    pages: ["P1", "P2"].map((label) => ({ label, item: { slug: label.toLowerCase() }, tabwalk: { stops: [] }, tabwalkDark: null })),
    contrast: ["p1", "p2"].map((slug) => ({ url: "x", slug, scheme: "light", measurements: [], controls: atRest, graphics: [] })),
    states: { hoverNonText: [...nonText, second, inState] },
  } as unknown as RunData;
  type Row = { where: string; outcome: string; occurrences: number; reason?: string; on?: string; part?: string };
  const dossier = uiContrast(run, "1.4.11") as { controls: { candidates: Row[] }; pointedAt: { cantTell: Row[] } };
  const rows = dossier.controls.candidates.filter((row) => row.reason?.includes("--between"));
  assert.equal(rows.length, sliders.length * 2, "every slider on every page");
  assert.ok(rows.every((row) => row.occurrences === 1));
  assert.deepEqual(dossier.pointedAt.cantTell.map((row) => [row.where, row.on, row.part, Boolean(row.reason?.includes("--between"))]), [
    ["#middle", "P1", "schuifregelaar", true],
    ["#volume", "P1", "schuifregelaar", true],
    ["#volume", "P2", "schuifregelaar", true],
    ["#volume", "menu-open op P1", "schuifregelaar", true],
  ]);
  await page.context().close();
});

test("a slider the page draws is measured by the part that moves with its value, in the sweep and under the pointer (#806)", async () => {
  const page = await open("/own-sliders.html");
  const values = (): Promise<string[]> => page.evaluate(() => [...document.querySelectorAll("[role=slider]")].map((slider) => slider.getAttribute("aria-valuenow")!));
  const before = await values();
  const atRest = (await pageContrast(page)).controls;
  const of = (id: string): (typeof atRest)[number] => atRest.find((control) => control.where === id)!;
  // The box holds a dark track and a light thumb: the thumb is measured against the page and the track, not the box against the page.
  const box = of("#box");
  assert.deepEqual([box.outcome, box.thumb?.where, box.thumb?.adjacent.map((entry) => [entry.colour, entry.fillRatio])], ["kandidaat", "#box > span:nth-of-type(2)", [["#ffffff", 1.6], ["#333333", 7.8]]]);
  // A thumb that is hidden is no thumb to see: no ratio from the track, only the reason, and the colours read along the box.
  const unseen = of("#unseen");
  assert.deepEqual([unseen.outcome, unseen.thumb, unseen.edge], ["cantTell", undefined, "#333333"]);
  assert.match(unseen.reason!, /tekent niets/);
  // The thumb is the ::after of the track; the marks on the track, one of them where the value is, do not move.
  assert.deepEqual([of("#pseudo").outcome, of("#pseudo").thumb?.where], ["kandidaat", "#pseudo::after"]);
  // The filled part of the track grows with the value and is no thumb; the thumb with its grey border is.
  assert.deepEqual([of("#filled").outcome, of("#filled").thumb?.where, of("#filled").edge], ["duidelijk", "#filled > span:nth-of-type(3)", "#767676"]);
  // A slider that is the thumb itself is measured as itself.
  assert.deepEqual([of("#bar").outcome, of("#bar").thumb?.where, of("#bar").thumb?.box], ["duidelijk", "#bar", { x: 121, y: 306, width: 6, height: 24 }]);
  // A thumb whose rim fades into the page: its middle against the page.
  assert.deepEqual([of("#soft-own").outcome, of("#soft-own").fill, of("#soft-own").fillRatio], ["duidelijk", "#1f4e79", 6.3]);
  // Nothing moves with the arrow keys: no thumb, and the reason says what to do.
  assert.equal(of("#stuck").outcome, "cantTell");
  assert.match(of("#stuck").reason!, /verschuift geen onderdeel.*--between/);
  // A thumb that grows while the slider has focus moves all the same: the parts are compared with focus on the slider both times.
  assert.deepEqual([of("#grow").outcome, of("#grow").thumb?.where], ["duidelijk", "#grow > span:nth-of-type(2)"], of("#grow").reason);
  // Half of what a thumb meets is white, the other half stripes of dark colours, none of them one colour: not clear on the white alone.
  assert.equal(of("#blend").outcome, "kandidaat", JSON.stringify(of("#blend")));
  // Nothing moves with the arrow keys there, and the page, wider than the window, scrolled sideways instead: back where it was.
  assert.equal(await page.evaluate(() => window.scrollX), 0);
  // Every value is back where it was, and focus is where the Tab for text shown with focus left it: on the first slider, not the last one moved.
  assert.deepEqual(await values(), before);
  assert.equal(await page.evaluate(() => document.activeElement?.id), "box");
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());

  // Under the pointer the thumb is measured in that state.
  const targets = await call<Described[]>(page, "hoverTargets");
  const nonText: NonNullable<States["hoverNonText"]> = [];
  const outDir = tempDir("loep-own-slider-");
  for (const id of ["#bar", "#unseen"]) await probeHoverTarget(page, targets.find((entry) => entry.path.join() === id)!, { label: "P1", outDir, screenshot: (trigger) => `${trigger}.png`, nonText });
  assert.deepEqual(nonText.map((row) => [row.where, row.boundary!.outcome, row.boundary!.thumb?.where ?? null]), [["#bar", "duidelijk", "#bar"], ["#unseen", "cantTell", null]]);
  // In an opened state the slider is not moved: focus on it could close the state.
  const inState: NonNullable<States["hoverNonText"]> = [];
  await probeHoverTarget(page, targets.find((entry) => entry.path.join() === "#bar")!, { label: "P1", outDir, screenshot: (trigger) => `${trigger}.png`, nonText: inState, inState: true });
  assert.deepEqual([inState[0]?.boundary?.outcome, inState[0]?.boundary?.thumb], ["cantTell", undefined]);
  assert.match(inState[0]!.boundary!.reason!, /geopende toestand/);
  assert.deepEqual(await values(), before);
  // In the dossier a thumb that is a candidate is the thumb of the slider; one without a thumb a slider of its own row.
  const run = {
    pages: [{ label: "P1", item: { slug: "p1" }, tabwalk: { stops: [] }, tabwalkDark: null }],
    contrast: [{ url: "x", slug: "p1", scheme: "light", measurements: [], controls: atRest, graphics: [] }],
    states: { hoverNonText: nonText },
  } as unknown as RunData;
  const dossier = uiContrast(run, "1.4.11") as { controls: { candidates: { where: string; thumb?: { where: string }; reason?: string }[] }; pointedAt: { cantTell: { where: string; part: string }[] } };
  assert.equal(dossier.controls.candidates.find((row) => row.where === "#box")?.thumb?.where, "#box > span:nth-of-type(2)");
  assert.match(dossier.controls.candidates.find((row) => row.where === "#unseen")?.reason ?? "", /tekent niets/);
  assert.deepEqual(dossier.pointedAt.cantTell.map((row) => [row.where, row.part]), [["#unseen", "schuifregelaar"]]);
  await page.context().close();
});

test("the wider text spacing can be in force from the moment a document loads, before anything is opened", async () => {
  const context = await newContext(browser);
  await spacingFromLoad(context);
  await context.addInitScript({ path: INPAGE_PATH });
  const page = await context.newPage();
  await loadPage(page, `${site.origin}/toggles.html`);
  const spacing = (): Promise<string> => page.evaluate(() => getComputedStyle(document.querySelector("main p")!).letterSpacing);
  assert.notEqual(await spacing(), "normal", "nothing was called on the page: the spacing came with the document");
  // Another document in the same context gets it too, as a process that moves on to a next page does.
  await loadPage(page, `${site.origin}/press.html`);
  assert.notEqual(await spacing(), "normal");
  const effect = await spacingEffect(page, [], join(tempDir("loep-spacing-"), "spacing.png"));
  assert.equal(effect.clippedBefore, 0);
  assert.deepEqual(effect.newlyClipped, []);
  await context.close();
});

test("subtitles that a player only offers while it plays are found by playing the video (#976)", async () => {
  const page = await open("/late-captions.html");
  const report = await mediaReport(page, { tryControls: true, waitMs: 200, listenFacts: true });
  const [late, menu, without] = ["#laat", "#menu", "#zonder"].map((id) => report.elements.find((element) => element.path.join() === id)!);
  assert.deepEqual(late!.textTracks, [], "nothing is there when the page loads");
  assert.deepEqual(late!.whilePlaying!.captionControls.map((control) => [control.text, control.shownBefore, control.used]), [["Zet ondertitels aan", false, true]], JSON.stringify(late!.whilePlaying));
  for (const element of [late!, menu!]) {
    assert.equal(element.whilePlaying!.played, true);
    assert.deepEqual(element.whilePlaying!.tracks.map((track) => [track.kind, track.src]), [["captions", `${site.origin}/captions.vtt`]], JSON.stringify(element.whilePlaying));
    assert.ok(element.whilePlaying!.tracks[0]!.cues!.length > 0);
  }
  // A video without subtitles: it played, no button of another part of the page is taken for one, and its file is known now.
  assert.deepEqual(without!.whilePlaying, { played: true, captionControls: [], tracks: [], src: `${site.origin}/tone.wav` });
  // Without using the controls nothing is played.
  assert.ok((await mediaReport(await open("/late-captions.html"), { waitMs: 100 })).elements.every((element) => element.whilePlaying === undefined));
  await page.context().close();

  // The sweep takes what was found into the facts it listens with.
  const run = tempDir("loep-late-captions-");
  mkdirSync(join(run, "pages", "video", "probes"), { recursive: true });
  writeFileSync(join(run, "sample.json"), JSON.stringify({ items: [{ url: `${site.origin}/late-captions.html`, slug: "video" }] }));
  const loaded = await mediaReport(await open("/late-captions.html"), { waitMs: 100, listenFacts: true });
  writeFileSync(join(run, "pages", "video", "facts.json"), JSON.stringify({ media: loaded }));
  writeFileSync(join(run, "pages", "video", "probes", "media.json"), JSON.stringify({ ...report, elements: [late, without] }));
  const [found] = await mediaOfRun(run);
  assert.deepEqual(found!.captionControls, [{ text: "Zet ondertitels aan", onlyWhilePlaying: true }]);
  assert.deepEqual(found!.facts!.tracks.map((track) => [track.kind, track.cues!.length > 0]), [["captions", true]]);
});

test("playing a video uses only the controls of the player, and gives it only its own subtitles (#976)", async () => {
  const page = await open("/player-traps.html");
  const report = await mediaReport(page, { tryControls: true, waitMs: 100 });
  assert.equal(new URL(page.url()).pathname + new URL(page.url()).search, "/player-traps.html", "no form was sent and no other page was opened");
  // Once, as a button next to the video that may stop it; not as a button that starts the video.
  assert.equal(await page.locator("#aanvraag").getAttribute("data-keer"), "1");
  const [form, chapters] = ["#formulier", "#hoofdstukken"].map((id) => report.elements.find((element) => element.path.join() === id)!.whilePlaying!);
  assert.deepEqual([form!.played, form!.captionControls, form!.tracks], [false, [], []]);
  // Chapters that the player fetches do not keep the button from being used; the file of the track of another video is left out.
  assert.deepEqual(chapters!.tracks.map((track) => [track.kind, new URL(track.src!).search]).sort(), [["captions", "?ondertitels"], ["fetched", "?hoofdstukken"]]);
  await page.context().close();
});

test("a video that runs out of time is put back before the controls are tried, so that a button gets no effect it does not have (#976)", async () => {
  for (const playingMs of [300, 700, 1100]) {
    const page = await open("/player-traps.html");
    const report = await mediaReport(page, { tryControls: true, waitMs: 100, playingMs });
    const slow = report.elements.find((element) => element.path.join() === "#hoofdstukken")!;
    assert.ok(slow.pageControls.length > 0);
    for (const control of slow.pageControls) assert.notEqual(control.effect, "pauzeert", `${playingMs} ms: ${JSON.stringify(control)}`);
    await page.context().close();
  }
});

test("media are reported per element, in frames too, with what can stop them", async () => {
  const page = await open("/media.html");
  const report = await mediaReport(page, { tryControls: true, waitMs: 1500 });
  const byId = Object.fromEntries(report.elements.map((element) => [element.path.join(" >>> "), element]));
  assert.deepEqual(Object.keys(byId).sort(), ["#film", "#inner", "#jingle", "#tune"]);
  const tune = byId["#tune"]!;
  assert.deepEqual(tune.attributes, { autoplay: true, loop: true, controls: false, muted: false, preload: null });
  assert.equal(tune.visible, false);
  assert.equal(tune.durationSeconds, 5);
  assert.equal(tune.audioTrack, true);
  assert.equal(tune.muted, false);
  assert.equal(tune.volume, 1);
  assert.equal(tune.ownControls, false);
  // The pause button of the other sound is found by its name and tried: it does nothing to this one.
  assert.deepEqual(tune.pageControls.map((control) => [control.text, control.relation, control.effect]), [["Pauzeer het geluid", "naam", "geen effect"]]);
  assert.equal(tune.canBePausedOrMuted, false);
  const jingle = byId["#jingle"]!;
  // Whether sound starts by itself is up to the browser; when it did, the button is seen to pause it.
  if (jingle.playingAfterLoad) {
    assert.equal(jingle.timeAdvances, true);
    assert.deepEqual(jingle.pageControls.map((control) => [control.text, control.relation, control.effect]), [["Pauzeer het geluid", "naam", "pauzeert"], ["Iets anders", "zelfde blok", "geen effect"]]);
    assert.equal(jingle.canBePausedOrMuted, true);
  }
  const film = byId["#film"]!;
  assert.equal(film.tag, "video");
  assert.equal(film.ownControls, true);
  assert.equal(film.muted, true);
  assert.equal(film.playingAfterLoad, false);
  assert.equal(film.canBePausedOrMuted, true);
  assert.deepEqual(film.textTracks, [{ kind: "captions", language: "nl", label: "Nederlands" }]);
  assert.equal(byId["#inner"]!.frame, `${site.origin}/frame-media.html`);
  assert.equal(byId["#inner"]!.ownControls, true);
  // One element, without using anything: candidates are named, not tried.
  const one = await mediaReport(page, { target: ["#tune"], waitMs: 200 });
  assert.equal(one.elements.length, 1);
  assert.equal(one.elements[0]!.pageControls[0]!.effect, null);
  assert.equal(one.elements[0]!.canBePausedOrMuted, null);
  await page.context().close();
  // A page without media costs no waiting.
  const plain = await open("/form.html");
  const started = Date.now();
  assert.deepEqual((await mediaReport(plain)).elements, []);
  assert.ok(Date.now() - started < 1500);
  // The facts of a page carry the same, read only.
  const facts = await collectFacts(await open("/media.html"));
  assert.equal((facts.media as { elements: unknown[] }).elements.length, 4);
  await plain.context().close();
});

test("listeners are counted per frame, also in a frame of another origin, and a frame that cannot be read is named", async () => {
  const page = await open("/listening.html");
  const { frames, notInspected } = await frameListeners(page);
  const motion = (address: string): number | undefined => frames.find((frame) => frame.address === address)?.listeners.devicemotion?.window;
  assert.equal(motion(`${site.origin}/frame-media.html`), 1);
  assert.equal(motion(`${site.otherOrigin}/frame-media.html`), 1, "a frame of another origin is read on the spot");
  assert.equal(frames.find((frame) => frame.address === `${site.otherOrigin}/frame-media.html`)!.title, "Speler van een ander");
  const quiet = frames.find((frame) => frame.address === `${site.origin}/frame.html`)!;
  assert.equal(quiet.listeners.devicemotion, undefined);
  assert.equal(quiet.depth, 1);
  // Every frame is either counted or named: nothing is silently left out.
  assert.equal(frames.length + notInspected.length, 4);
  for (const frame of notInspected) assert.match(frame.reasonNl, /niet geladen|niet uit te lezen/);
  // The page itself does not listen for motion; only looking at the top document would have said "none".
  const facts = await collectFacts(page);
  assert.equal((facts.listeners as Record<string, unknown>).devicemotion, undefined);
  assert.equal((facts.frameListeners as unknown[]).length, frames.length);
  // The targets of the press probe come from the page's own count.
  assert.ok((await call<unknown[]>(page, "hoverTargets")).length >= 0);
  await page.context().close();
});

test("loep media gives the same for the current state of a session, without using anything", async () => {
  const { rmSync } = await import("node:fs");
  const { Daemon } = await import("../src/session/daemon.ts");
  const dir = tempDir("loep-media-");
  const daemon = await Daemon.create(dir, { hosts: [new URL(site.origin).host], baseUrl: `${site.origin}/`, strict: false }, { navigationDelayMs: 0, secondBrowsers: false });
  const loep = async (command: string, ...args: string[]): Promise<Record<string, unknown>> => (await daemon.handle({ op: "command", session: "main", command, args, options: {} })).print;
  try {
    await daemon.handle({ op: "start", session: "main" });
    await loep("open", "/media.html");
    const all = await loep("media");
    assert.equal(all.elements, 4);
    assert.match((all.media as string[])[0]!, /^audio #tune: autoplay; loop; geen controls; volume 1; 5s; geluidsspoor; speelt( niet)?(, tijd loopt niet)?; geen tekstsporen; mogelijke knoppen: button "Pauzeer het geluid" \(naam\)$/);
    assert.match((all.media as string[]).join("\n"), /video #film: geen controls|video #film: controls; gedempt; 5s/);
    const found = await loep("find", "css:#film");
    const one = await loep("media", (found.found as string[])[0]!.split(" ")[0]!);
    assert.equal(one.elements, 1);
    assert.match((one.media as string[])[0]!, /sporen: captions nl; eigen bediening zichtbaar$/);
    const heading = await loep("find", "css:h1");
    assert.match((await loep("media", (heading.found as string[])[0]!.split(" ")[0]!)).error as string, /geen audio of video/);
    // Nothing was pressed: the command is not a step of the recipe.
    assert.equal((await loep("status")).steps, 0);
  } finally {
    await daemon.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a dialog that opens with focus on its last field still counts the close button before it as reached", async () => {
  const page = await open("/search-dialog.html");
  const trigger = (await call<Described[]>(page, "triggers")).find((element) => element.text === "Zoeken")!;
  const outDir = tempDir("loep-dialog-");
  const { dialog } = await probeTrigger(page, trigger, { label: "P01", url: page.url(), outDir, viewport: "1280x800", socketMessagesBlocked: () => 0, seenSettings: new Set() });
  assert.equal(dialog.kind, "modale dialoog");
  assert.equal(dialog.focusMovedInto, true);
  // Tab from the field passes the browser before it reaches Sluit; both controls are reached.
  assert.equal(dialog.tabStopsInside, 2);
  assert.ok(dialog.stopsInside!.some((stop) => stop.includes("Sluit")));
  assert.equal(dialog.escapeCloses, true);
  await page.context().close();
});

test("the skip link probe records where the link points and whether that element is rendered", async () => {
  const probe = async (path: string): Promise<{ isSkipLink: boolean; aim: SkipLinkAim; focusAfterActivation: { tag: string } | null; nextTabStop: { text: string } | null }> => {
    const page = await open(path);
    const result = (await skipLinkProbe(page)) as never;
    await page.context().close();
    return result;
  };
  const ok = await probe("/skip-ok.html");
  assert.equal(ok.isSkipLink, true);
  assert.deepEqual({ href: ok.aim.href, target: ok.aim.target }, { href: "#inhoud", target: { tag: "main", id: "inhoud", path: ["#inhoud"], rendered: true, tabindex: "-1" } });
  assert.equal(ok.focusAfterActivation?.tag, "main");
  // A component without href that aims at the element after it: a noscript block is not rendered, so focus goes nowhere.
  const nowhere = await probe("/skip-noscript.html");
  assert.equal(nowhere.aim.href, null);
  assert.equal(nowhere.aim.target, null);
  assert.deepEqual({ tag: nowhere.aim.following!.tag, rendered: nowhere.aim.following!.rendered }, { tag: "noscript", rendered: false });
  assert.equal(nowhere.nextTabStop?.text, "Start", "the next Tab is still in the menu");
  const missing = await probe("/skip-missing.html");
  assert.deepEqual(missing.aim.target, { missing: "bestaat-niet" });
});

test("a column that stays in place next to the content covers nothing; a bar over the content does", async () => {
  // A third of the window, and not one line of text or control of the page under it, at the top or further down.
  const beside = await open("/sidebar.html");
  const [column] = await overlays(beside);
  assert.equal(column!.path.join(" "), "#column");
  assert.ok(column!.share > 0.15, `the column takes ${column!.share} of the window`);
  assert.deepEqual([column!.covers!.top.text, column!.covers!.top.controls], [0, 0]);
  assert.ok(column!.covers!.top.ofText >= 2 && column!.covers!.top.ofControls >= 1, "the content next to it was looked at");
  assert.deepEqual([column!.covers!.scrolled!.text, column!.covers!.scrolled!.controls], [0, 0]);
  assert.equal(coversContent(column!), false);
  assert.equal(await beside.evaluate(() => window.scrollY), 0, "the page is back where it was");
  await beside.context().close();

  // The bar at the bottom lies over nothing while the page is at the top, and over the last link once it is scrolled.
  const over = await open("/covered.html");
  const [bar] = await overlays(over);
  assert.equal(bar!.path.join(" "), "#bar");
  assert.ok(bar!.share > 0.15);
  assert.deepEqual([bar!.covers!.top.text, bar!.covers!.top.controls], [0, 0]);
  assert.deepEqual([bar!.covers!.scrolled!.text, bar!.covers!.scrolled!.controls], [1, 1]);
  assert.equal(bar!.covers!.scrolled!.example, "Link onderaan, achter de vaste balk");
  assert.equal(coversContent(bar!), true);
  assert.equal(await over.evaluate(() => window.scrollY), 0);
  assert.equal(bar!.modal, false, "a bar is no dialog");
  // A closed help dialog inside a fixed bar does not make the bar a dialog; an open dialog in a fixed layer does.
  await over.evaluate(() => {
    const help = document.createElement("div");
    help.id = "hulp";
    help.style.cssText = "position:fixed;top:0;left:0;width:300px;height:60px;background:#eee";
    help.innerHTML = "Hulp<dialog>Uitleg</dialog>";
    const layer = document.createElement("div");
    layer.id = "venster";
    layer.style.cssText = "position:fixed;top:100px;left:100px;width:400px;height:300px;background:#fff";
    layer.innerHTML = "<dialog open>Weet u het zeker?</dialog>";
    document.body.append(help, layer);
  });
  const layers = await overlays(over);
  assert.deepEqual(["#hulp", "#venster"].map((id) => layers.find((layer) => layer.path.join(" ") === id)?.modal), [false, true]);
  await over.context().close();
});

test("the sweep sees which boundaries and drawings forced colours take away, and the dossier says it is a lead and no finding", async () => {
  const page = await open("/forced.html");
  const probed = await forcedColoursProbe(page);
  assert.ok(!("error" in probed), JSON.stringify(probed));
  const forced = probed as ForcedProbe;
  assert.deepEqual([forced.controls, forced.drawings], [6, 2]);
  // A boundary made with box-shadow is gone; the buttons with a border keep theirs.
  assert.deepEqual(forced.boundaryDisappears.map((row) => row.where), ["#shadow-edge"]);
  assert.ok(forced.boundaryDisappears[0]!.before! >= 3 && forced.boundaryDisappears[0]!.after! < 3, JSON.stringify(forced.boundaryDisappears[0]));
  // A drawing made with a mask and a background colour is empty; the svg in the colour of the text stays.
  assert.deepEqual(forced.drawingsDisappear.map((row) => [row.where, row.controlHasText]), [["#mask-icon", false]]);
  // The page is put back: the browser no longer forces its colours, and the ordinary measurement reads the colours of the page.
  assert.equal(await page.evaluate(() => matchMedia("(forced-colors: active)").matches), false);
  const ordinary = await pageContrast(page);
  assert.equal(ordinary.controls.find((control) => control.where === "#border-edge")!.edge, "#1f2937");
  await page.context().close();

  // What the dossier of 1.4.11 and 2.4.7 gets: the rows, how much was looked at, and what the rows are worth.
  const run = { pages: [{ label: "P1", item: { slug: "forced" }, tabwalk: { stops: [] }, tabwalkDark: null }], contrast: [{ url: "x", slug: "forced", scheme: "light", measurements: [], controls: [], graphics: [], forced }] } as unknown as RunData;
  const dossier = (uiContrast(run, "1.4.11") as { forcedColours: { examined: boolean; status: string; method: string; pagesExamined: number; controlsExamined: number; boundaryDisappears: { count: number; rows: { where: string; pages: string }[] }; drawingsDisappear: { count: number; rows: { where: string }[] } } }).forcedColours;
  assert.equal(dossier.examined, true);
  assert.match(dossier.status, /geen eis van WCAG/);
  assert.match(dossier.status, /aanwijzing voor 1\.4\.11, 2\.4\.7 en 1\.4\.1 en een open punt: geen bevinding op zich/);
  assert.match(dossier.method, /focusaanduiding is in deze stand niet in de veegronde gemeten/);
  assert.deepEqual([dossier.pagesExamined, dossier.controlsExamined, dossier.boundaryDisappears.count, dossier.drawingsDisappear.count], [1, 6, 1, 1]);
  assert.equal(dossier.boundaryDisappears.rows[0]!.where, "#shadow-edge");
  // A run from before this probe says that it was not looked at.
  const older = { ...run, contrast: [{ ...run.contrast![0]!, forced: undefined }] } as unknown as RunData;
  assert.equal((uiContrast(older, "1.4.11") as { forcedColours: { examined: boolean } }).forcedColours.examined, false);
});

test("a boundary is read on and just outside the edge of a control, and its fate follows from 3 to 1", () => {
  const fill = (picture: PNG, x0: number, y0: number, x1: number, y1: number, colour: [number, number, number]): void => {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) picture.data.set([...colour, 255], (y * picture.width + x) * 4);
  };
  const box = { x: 20, y: 20, width: 60, height: 30 };
  const page = (): PNG => {
    const picture = new PNG({ width: 100, height: 70 });
    fill(picture, 0, 0, 100, 70, [255, 255, 255]);
    return picture;
  };
  // No boundary at all: the control is the colour of the page.
  assert.deepEqual(boundaryOf(page(), box), { outside: "#ffffff", strongest: "#ffffff", ratio: 1 });
  // A border on the edge of the box.
  const bordered = page();
  fill(bordered, 20, 20, 80, 50, [31, 41, 55]);
  fill(bordered, 22, 22, 78, 48, [255, 255, 255]);
  assert.deepEqual(boundaryOf(bordered, box), { outside: "#ffffff", strongest: "#1f2937", ratio: 14.6 });
  // A ring of two pixels outside the box, as box-shadow draws it: the measurement for 1.4.11 reads the edge of the box and misses it, this one does not.
  const shadowed = page();
  fill(shadowed, 18, 18, 82, 52, [31, 41, 55]);
  fill(shadowed, 20, 20, 80, 50, [255, 255, 255]);
  assert.equal(boundaryOf(shadowed, box).ratio, 14.6);
  // Surroundings that are not one colour give no ratio.
  const busy = page();
  for (let x = 0; x < 100; x++) fill(busy, x, 0, x + 1, 70, [(x * 37) % 256, (x * 91) % 256, (x * 13) % 256]);
  assert.equal(boundaryOf(busy, box).ratio, null);
  assert.deepEqual([fateOf(14.6, 21), fateOf(14.6, 1), fateOf(14.6, null), fateOf(1, 21), fateOf(1.2, 1), fateOf(14.6, undefined), fateOf(14.6, 1, false)], ["stays", "disappears", "disappears", "appears", "absent", "unknown", "unknown"]);
});

test("the numbered tab-order picture frames a sticky table of contents and a fixed bar where the picture shows them", async () => {
  const page = await open("/sticky-toc.html");
  const dir = tempDir("loep-taborder-");
  const path = join(dir, "tabwalk.png");
  const walk = (await tabWalk(page, { focusDir: join(dir, "focus"), focusPath: "focus", orderPicture: path })) as { stops: { text: string; scroll: [number, number] }[] };
  const pinned = ["Een", "Twee", "Drie", "Naar boven"];
  // The table of contents follows the long main column in the code, so the walk reaches it with the page scrolled down.
  for (const text of pinned) assert.ok(walk.stops.find((stop) => stop.text === text)!.scroll[1] > 1000, `${text} measured while scrolled`);
  // The picture was taken from the top of the page, where it is left.
  assert.equal(await page.evaluate(() => window.scrollY), 0);
  const png = PNG.sync.read(await readFile(path));
  const pixel = (x: number, y: number): number[] => [...png.data.subarray((png.width * Math.round(y) + Math.round(x)) * 4, (png.width * Math.round(y) + Math.round(x)) * 4 + 3)];
  const where = await page.evaluate((texts) => texts.map((text) => [...document.querySelectorAll(".toc a, .bar a")].find((link) => link.textContent === text)!.getBoundingClientRect().toJSON() as DOMRect), pinned);
  for (const [index, text] of pinned.entries()) {
    const box = where[index]!;
    // The picture shows the link here, at the top of the page (read in its padding, clear of the text) ...
    assert.deepEqual(pixel(box.right - 2, box.y + box.height / 2), text === "Naar boven" ? [0, 0, 220] : [0, 200, 0], `${text} in the picture`);
    // ... and its numbered frame is drawn around it (on the right, where the number does not cover the link).
    assert.deepEqual(pixel(box.right + 1, box.y + box.height / 2), [196, 0, 143], `frame of ${text}`);
  }
  await page.context().close();
});

test("a tab stop that only shows with focus is marked on the numbered picture, and an ordinary one is not", async () => {
  const page = await open("/skip-hidden.html");
  const dir = tempDir("loep-onlyfocus-");
  const path = join(dir, "tabwalk.png");
  const walk = (await tabWalk(page, { continueAfterFocusLoss: true, fromTop: true, focusDir: join(dir, "focus"), focusPath: "focus", orderPicture: path })) as { stops: { text: string; onlyWithFocus?: boolean; focusScreenshot?: string; box: { x: number; y: number; width: number; height: number } }[] };
  assert.deepEqual(walk.stops.map((stop) => [stop.text, stop.onlyWithFocus ?? false]), [["Naar de inhoud", true], ["Naar het menu", true], ["Naar de voet", true], ["Start", false]]);
  // Its own picture with focus is there for whoever has to judge it.
  assert.ok(walk.stops.filter((stop) => stop.onlyWithFocus).every((stop) => stop.focusScreenshot));
  // The label says so on the picture: it is wider than the widest frame, which a number alone never is.
  const png = PNG.sync.read(await readFile(path));
  let widest = 0;
  for (let y = 0; y < png.height; y++) {
    let count = 0;
    for (let x = 0; x < png.width; x++) {
      const at = (png.width * y + x) * 4;
      if (png.data[at]! > 180 && png.data[at + 1]! < 40 && png.data[at + 2]! > 120 && png.data[at + 2]! < 170) count++;
    }
    widest = Math.max(widest, count);
  }
  assert.ok(widest > Math.max(...walk.stops.map((stop) => stop.box.width)), `the label of a stop that is not on the picture: ${widest}`);
  await page.context().close();
});

test("the tab walk measures every focus indicator on a page that scrolls smoothly, and gives the page its smooth scrolling back", async () => {
  const page = await open("/sticky-toc.html");
  const dir = tempDir("loep-smooth-");
  const walk = (await tabWalk(page, { focusDir: join(dir, "focus"), focusPath: "focus" })) as { stops: { text: string; clipVerified?: boolean; focusNotMeasured?: string; focusPixelShare: number | null }[] };
  // Links far down the page: focus scrolls to them, and smoothly the picture would be taken on the way there.
  assert.ok(walk.stops.some((stop) => stop.text === "Link in het derde deel"));
  assert.deepEqual(
    walk.stops.filter((stop) => stop.focusNotMeasured === MOVED).map((stop) => stop.text),
    [],
  );
  for (const stop of walk.stops) assert.equal(stop.clipVerified, true, `clip of ${stop.text}`);
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior), "smooth");
  await page.context().close();
});

test("the tab walk of a page that puts focus in its search field on load starts at the top, so the header before the field is numbered too", async () => {
  const page = await open("/search-focus.html");
  const dir = tempDir("loep-search-focus-");
  const walk = (await tabWalk(page, { fromTop: true, focusDir: join(dir, "focus"), focusPath: "focus" })) as { outcome: string; initialFocus: { tag: string } | null; stops: { text: string; tag: string }[] };
  assert.equal(walk.initialFocus?.tag, "input");
  assert.equal(walk.outcome, "completed");
  assert.deepEqual(
    walk.stops.map((stop) => stop.text || stop.tag),
    ["Ga naar hoofdinhoud", "Logo", "Handboek", "Zoeken", "input", "Aangedreven door een zoekdienst", "Contact", "Colofon"],
  );
  // Without it the walk goes on from where focus is, as it must inside an opened dialog.
  await page.locator("input").focus();
  const fromFocus = (await tabWalk(page, { focusDir: join(dir, "focus-on"), focusPath: "focus-on" })) as { stops: { text: string }[] };
  assert.equal(fromFocus.stops[0]!.text, "Aangedreven door een zoekdienst");
  assert.equal((fromFocus as { completedBy?: string }).completedBy, "left-document", "a walk that left the document from the middle saw only what came after its start");
  // A dialog that keeps focus inside: the walk comes back to its first stop and has seen all of it.
  await page.evaluate(() => {
    document.body.innerHTML = '<div role="dialog"><button id="een">Een</button><button id="twee">Twee</button></div>';
    document.addEventListener("keydown", (event) => {
      if (event.key === "Tab" && document.activeElement?.id === "twee") {
        event.preventDefault();
        document.getElementById("een")!.focus();
      }
    });
    document.getElementById("een")!.focus();
  });
  let focusWhenAsked: string | null = null;
  const stillOpen = async (): Promise<boolean> => {
    focusWhenAsked = await page.evaluate(() => document.activeElement?.id ?? null);
    return true;
  };
  const trapped = (await tabWalk(page, { focusDir: join(dir, "focus-trap"), focusPath: "focus-trap", stillOpen })) as { outcome: string; completedBy?: string; stateStillReachedAfterwards?: boolean };
  assert.deepEqual([trapped.outcome, trapped.completedBy, trapped.stateStillReachedAfterwards], ["completed", "back-at-first-stop", true]);
  // The walk began on Een; its first stop is Twee, and it ends when Tab brings focus back there.
  assert.equal(focusWhenAsked, "twee", "asked right after the last Tab, before the walk takes focus away");
  await page.context().close();
});

test("the numbered tab-order picture shows the slide the stops were counted on, also when the arrow keys turn the slide after the walk", async () => {
  const page = await open("/deck.html");
  const dir = tempDir("loep-deck-");
  const path = join(dir, "tabwalk.png");
  // As the sweep goes: the walk with its picture, then the arrow keys from every stop.
  const walk = (await tabWalk(page, { continueAfterFocusLoss: true, focusDir: join(dir, "focus"), focusPath: "focus", orderPicture: path })) as { stops: { path: string[]; tag: string; text: string }[] };
  assert.deepEqual(walk.stops.map((stop) => stop.text), ["Sluiten", "Menu"]);
  await arrowReach(page, walk.stops);
  assert.notEqual(await page.locator("#counter").textContent(), "1 / 3", "the arrow keys turned the slide");
  // The picture holds the first slide, on which Tab went round, with the numbers.
  const picture = PNG.sync.read(await readFile(path));
  const at = (x: number, y: number): number[] => [...picture.data.subarray((y * picture.width + x) * 4, (y * picture.width + x) * 4 + 3)];
  assert.deepEqual(at(Math.floor(picture.width / 2), Math.floor(picture.height / 2)), [0xb0, 0, 0]);
  // The numbers were drawn for the picture only; they are gone from the page.
  assert.equal(await page.locator("[data-loep-tab-order]").count(), 0);
  await page.context().close();
});

test("the arrow keys reach the other buttons of a radio group that is one Tab stop, and leave a text field alone", async () => {
  const page = await open("/radio-arrows.html");
  const dir = tempDir("loep-radio-arrows-");
  const walk = (await tabWalk(page, { focusDir: join(dir, "focus"), focusPath: "focus" })) as { stops: { path: string[]; tag: string; inputType?: string | null }[] };
  const stops = walk.stops.map((stop) => stop.path.join(" >>> "));
  assert.deepEqual(stops, ["#before", "#name", "#by-mail", "#after"], "the group is one Tab stop");
  assert.deepEqual(walk.stops.map((stop) => stop.inputType ?? null), [null, "text", "radio", null]);
  const reach = (await arrowReach(page, walk.stops)) as { from: string; reached: { where: string }[] }[];
  assert.deepEqual(reach.map((entry) => entry.from), ["#by-mail"], "only the radio group is tried among the inputs");
  assert.deepEqual(reach[0]!.reached.map((item) => item.where), ["#by-phone", "#by-post"]);
  await page.context().close();
  // A stop from an older walk, without an input type, is skipped as before; a text field and a select list always.
  assert.deepEqual([triesArrows({ tag: "input" }), triesArrows({ tag: "input", inputType: "text" }), triesArrows({ tag: "select" }), triesArrows({ tag: "input", inputType: "radio" }), triesArrows({ tag: "a" })], [false, false, false, true, true]);
});

test("the boundary of a radio button clipped to a pixel is measured on the label that draws it, also in the chosen state", async () => {
  const page = await open("/chosen-scale.html");
  const atRest = (await pageContrast(page)).controls.find((control) => control.where === "#score-2")!;
  assert.deepEqual([atRest.box.width > 100, atRest.edge, atRest.outside, atRest.outcome], [true, "#cccccc", "#e6e6e6", "kandidaat"], JSON.stringify(atRest));
  await page.click("#label-2");
  // On the input and on the label alike: the blue border of the chosen box against the grey form.
  for (const target of ["#score-2", "#label-2"]) {
    const chosen = (await elementContrast(page, [target]))!.control!;
    assert.deepEqual([chosen.where, chosen.edge, chosen.outside, chosen.edgeRatio, chosen.fill, chosen.outcome], ["#score-2", "#0074bd", "#e6e6e6", 3.9, "#ffffff", "duidelijk"], `${target}: ${JSON.stringify(chosen)}`);
  }
  // A checkbox hidden with opacity is drawn by its label already; a radio button that shows itself keeps its own box.
  await page.goto(`${site.origin}/radios.html`);
  const controls = (await pageContrast(page)).controls;
  const labelWidth = await page.evaluate(() => Math.round(document.querySelector("#box-label")!.getBoundingClientRect().width));
  assert.equal(controls.find((control) => control.where === "#hidden-box")!.box.width, labelWidth);
  assert.equal((await elementContrast(page, ["#box-label"]))!.control!.where, "#hidden-box");
  assert.equal(controls.find((control) => control.where === "#by-mail")!.box.width, 13);
  await page.context().close();
});

test("an element without text gets a name from the DOM: aria-labelledby, title, the alt of an image or the label of an icon", async () => {
  const page = await open("/search-focus.html");
  await page.evaluate(() => {
    document.body.innerHTML = `
      <span id="kop">Nieuwsbrief</span>
      <button id="a" aria-labelledby="kop"></button>
      <button id="b" title="Zoeken"></button>
      <button id="c"><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt="Menu" width="16" height="16"></button>
      <button id="d"><svg role="img" aria-label="Sluiten" width="16" height="16"></svg></button>
      <button id="e">Verder</button>`;
  });
  const facts = await call<{ controls: { path: string[]; text: string; domLabel?: string }[] }>(page, "collectFacts");
  const label = (id: string) => facts.controls.find((control) => control.path.join(" ").endsWith(`#${id}`))?.domLabel;
  assert.deepEqual(["a", "b", "c", "d", "e"].map(label), ["Nieuwsbrief", "Zoeken", "Menu", "Sluiten", undefined], "an element with text of its own needs none");
  await page.context().close();
});

test("a link in an SVG keeps its full address, as text, like a link in HTML (#990)", async () => {
  const page = await open("/search-focus.html");
  await page.evaluate(() => {
    document.body.innerHTML = `
      <a href="/uitleg#kop">Uitleg</a>
      <svg width="200" height="40"><a href="/uitleg#kop"><text y="20">Uitleg in het schema</text></a></svg>`;
  });
  const facts = await call<{ links: { text: string; href: unknown }[] }>(page, "collectFacts");
  assert.deepEqual(facts.links.map((link) => link.href), [`${site.origin}/uitleg#kop`, `${site.origin}/uitleg#kop`]);
  for (const link of facts.links) assert.match(contentKey(link as unknown as IdentifiableElement), /\/uitleg#kop/);
  await page.context().close();
});

test("a control under an open dialog lies behind a layer, a control inside the dialog does not, also under another element there, and a sticky header is no dialog (#829)", async () => {
  const page = await open("/layer.html");
  const [inHeader] = await textBehindSomething(page, ["#kop"]);
  assert.ok(inHeader, "a sticky layer that holds both is no dialog: what lies over the button is reported");
  await page.click("#opent");
  const [behind, inside, underBadge] = await textBehindSomething(page, ["#opent", "#sluit", "#onder"]);
  assert.ok(behind, "the button of the page under the dialog");
  assert.equal(inside, null);
  assert.equal(underBadge, null, "the badge is part of the same dialog");
  await page.context().close();
});
