import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright";
import { call } from "../src/browser/call.ts";
import { INPAGE_PATH, launchBrowser, loadPage, newContext } from "../src/browser/session.ts";
import { pageContrast, elementContrast } from "../src/instruments/contrast.ts";
import { focusIndicatorOf } from "../src/instruments/focus.ts";
import { tabWalk } from "../src/instruments/keyboard.ts";
import { probeDownEvent } from "../src/instruments/pointer.ts";
import { spacing, targetSize, type Target } from "../src/instruments/target.ts";
import { Daemon } from "../src/session/daemon.ts";
import { startServer, type FixtureServer } from "./fixtures/session-site/server.ts";
import { tempDir } from "./temp-dir.ts";

// Pages that meet the criterion and were measured as if they did not, each with a page next to it that really fails.
let site: FixtureServer;
let browser: Browser;
let run: string;
let daemon: Daemon;

before(async () => {
  site = await startServer();
  browser = await launchBrowser();
  run = tempDir("loep-no-false-failures-");
  daemon = await Daemon.create(run, { hosts: [new URL(site.origin).host], baseUrl: `${site.origin}/`, strict: false }, { navigationDelayMs: 50, maxSessions: 1, secondBrowsers: false });
  assert.equal((await daemon.handle({ op: "start", session: "main" })).ok, true);
});

after(async () => {
  await daemon?.close();
  await browser?.close();
  await site?.close();
  rmSync(run, { recursive: true, force: true });
});

async function open(path: string): Promise<Page> {
  const context = await newContext(browser);
  await context.addInitScript({ path: INPAGE_PATH });
  const page = await context.newPage();
  await loadPage(page, `${site.origin}${path}`);
  return page;
}

/** A page with this body, for a case that needs no file of its own. */
async function show(body: string, viewport?: { width: number; height: number }): Promise<Page> {
  const context = await newContext(browser);
  await context.addInitScript({ path: INPAGE_PATH });
  const page = await context.newPage();
  if (viewport) await page.setViewportSize(viewport);
  await page.setContent(`<!doctype html><html lang="nl"><head><title>Proef</title><style>body { margin: 0; font: 16px sans-serif; } a, input, button { outline: none; }</style></head><body>${body}</body></html>`);
  return page;
}

interface Stop {
  path: string[];
  visible: boolean;
  focusPixelShare: number | null;
  focusNotMeasured?: string;
  appearsOnFocus?: true;
  indicatorOn?: string;
  coveredBy: string[] | null;
}

async function stopsOf(page: Page): Promise<{ outcome: string; wayOut?: { key: string; to: string | null }; stop: (id: string) => Stop }> {
  const dir = tempDir("loep-walk-");
  const walk = (await tabWalk(page, { fromTop: true, focusDir: join(dir, "focus"), focusPath: "focus" })) as unknown as { outcome: string; wayOut?: { key: string; to: string | null }; stops: Stop[] };
  await page.context().close();
  return { ...walk, stop: (id) => walk.stops.find((entry) => entry.path.at(-1) === `#${id}`)! };
}

async function loep(command: string, args: (string | number)[] = [], options: Record<string, string | boolean> = {}): Promise<Record<string, unknown>> {
  const response = await daemon.handle({ op: "command", session: "main", command, args: args.map(String), options });
  assert.equal(response.ok, true, `${command} ${args.join(" ")}: ${JSON.stringify(response.print)}`);
  return response.print as Record<string, unknown>;
}

test("2.5.8: a target behind an open menu or in a transparent box is no target there, and one that comes free by scrolling is (#982)", async () => {
  const page = await open("/covered-targets.html");
  const targets = await call<Target[]>(page, "targetSizes", { followScroll: true });
  const byId = (id: string): Target | undefined => targets.find((target) => target.path.at(-1) === `#${id}`);
  assert.deepEqual(targets.filter((target) => target.covered).map((target) => target.path.at(-1)).sort(), ["#behind", "#behind-too", "#under-bar"], "nothing brings the link under the fixed bar from under it");
  assert.equal(byId("faded"), undefined, "a button in a box with opacity 0 is not there for a user");
  for (const id of ["half", "scrolls-free", "scrolled-out", "in-menu"]) assert.ok(byId(id) && !byId(id)!.covered, id);
  // The link in the menu stands within 24 pixels of a link behind it, which is no neighbour.
  assert.equal(spacing(byId("in-menu")!, targets).tooCloseTo, null);
  const measured = await targetSize(page, byId("behind")!.path);
  assert.equal(measured!.covered, true);
  assert.equal(measured!.tooCloseTo, null);
  // The same two links without the menu over them do stand too close.
  await page.evaluate(() => document.querySelector(".menu")!.remove());
  const without = await call<Target[]>(page, "targetSizes", { followScroll: true });
  const behind = without.find((target) => target.path.at(-1) === "#behind")!;
  assert.equal(behind.covered, undefined);
  assert.ok(spacing(behind, without).tooCloseTo);
  await page.context().close();
});

test("1.4.10: an item further on in a list that scrolls is not covered, and says that it is out of sight (#981)", async () => {
  await loep("open", ["/covered-targets.html"]);
  const items = JSON.stringify(await loep("look")).split(/","|\\n/);
  const item = items.find((line) => line.includes("Drie"))!;
  assert.doesNotMatch(item, /bedekt door/);
  assert.match(item, /verder in een onderdeel dat scrolt/);
  assert.match(items.find((line) => line.includes("Ook achter het menu"))!, /bedekt door/);
});

test("1.4.11: the border of the box around a field counts as its boundary, and that of a panel, a bar or a pair of fields does not (#976)", async () => {
  const page = await open("/enclosed-fields.html");
  const { controls } = await pageContrast(page);
  const outcome = Object.fromEntries(controls.map((control) => [control.where.slice(1), [control.outcome, control.enclosedBy ?? null]]));
  assert.deepEqual(outcome.enclosed, ["duidelijk", "#around"]);
  assert.deepEqual(outcome.low, ["duidelijk", "#around-low"]);
  for (const id of ["faint", "in-panel", "in-bar", "first-of-two", "second-of-two"]) assert.deepEqual(outcome[id], ["kandidaat", null], id);
  const one = await elementContrast(page, ["#low"]);
  assert.deepEqual([one!.control!.outcome, one!.control!.enclosedBy], ["duidelijk", "#around-low"], "also where the window has to scroll to it");
  await page.context().close();
});

test("2.1.2: Tab that goes round is a trap only when no other key gets out (#977)", async () => {
  const walk = async (mode: string) => {
    const page = await open(`/tab-loops.html?mode=${mode}`);
    const dir = tempDir("loep-tab-loop-");
    const result = (await tabWalk(page, { fromTop: true, focusDir: join(dir, "focus"), focusPath: "focus" })) as { outcome: string; wayOut?: { key: string; to: string | null } };
    await page.context().close();
    return result;
  };
  const [back, escape, none] = [await walk("back"), await walk("escape"), await walk("none")];
  assert.deepEqual([back.outcome, back.wayOut], ["tab-loop", { key: "Shift+Tab", to: "#before" }]);
  assert.deepEqual([escape.outcome, escape.wayOut], ["tab-loop", { key: "Escape", to: "#before" }]);
  assert.deepEqual([none.outcome, none.wayOut], ["trapped", undefined]);
});

test("1.4.10: a page scrolls sideways only when something to read, see or operate stands past the edge (#974)", async () => {
  type Report = { horizontalScroll: boolean; scrollsToNothing?: true; pastEdge?: { path: string[] }[] };
  const report = async (kind: string): Promise<Report> => {
    const page = await open(`/wider-than-window.html?with=${kind}`);
    const found = await call<Report>(page, "overflowReport");
    await page.context().close();
    return found;
  };
  const strip = await report("nothing");
  assert.deepEqual([strip.horizontalScroll, strip.scrollsToNothing, strip.pastEdge], [false, true, undefined]);
  for (const kind of ["text", "control", "image", "pseudo"]) {
    const found = await report(kind);
    assert.deepEqual([found.horizontalScroll, found.scrollsToNothing, found.pastEdge?.map((element) => element.path.at(-1))], [true, undefined, ["#extra"]], kind);
  }
});

test("1.4.10: a page that holds its content still does not scroll sideways, and what it cuts off stays in the report", async () => {
  type Part = { path: string[] }[];
  const report = async (css: string, body = `<div style="width: 900px; text-align: right"><a href="#x" id="far">Ver weg</a></div>`) => {
    const page = await show(`<style>${css}</style>${body}`, { width: 320, height: 600 });
    const found = await call<{ horizontalScroll: boolean; scrollsToNothing?: true; pastEdge?: Part; cutOffPastEdge?: Part }>(page, "overflowReport");
    // What a visitor can do: wheel sideways over the page.
    await page.mouse.move(20, 16);
    await page.mouse.wheel(300, 0);
    await page.waitForTimeout(150);
    const moved = await page.evaluate(() => window.scrollX + document.documentElement.scrollLeft + document.body.scrollLeft > 0);
    await page.context().close();
    const last = (parts?: Part): string | undefined => parts?.[0]?.path.at(-1);
    assert.equal(found.horizontalScroll, moved, `the report agrees with the wheel: ${css}`);
    return [found.horizontalScroll, last(found.pastEdge), last(found.cutOffPastEdge), found.scrollsToNothing];
  };
  const cut = [false, undefined, "#far", undefined];
  const scrolls = [true, "#far", undefined, undefined];
  for (const css of ["body { overflow-x: hidden; }", "html { overflow-x: hidden; }", "html { overflow-x: clip; }", "html, body { overflow-x: hidden; }", "html { overflow-y: scroll; } body { overflow-x: hidden; }"]) assert.deepEqual(await report(css), cut, css);
  for (const css of ["", "html { overflow-y: scroll; }", "body { overflow-y: scroll; }", "html { overflow-x: auto; }", "html { overflow: hidden; } body { overflow-x: auto; }"]) assert.deepEqual(await report(css), scrolls, css || "nothing set");
  assert.deepEqual(await report("body { overflow-x: hidden; }", `<div style="width: 900px; height: 20px; background: #eee"></div>`), [false, undefined, undefined, undefined], "nothing is lost");
});

test("1.4.10: a session says that a page cuts off instead of scrolling, and that only a script moves it", async () => {
  await loep("open", ["/held-still.html?buttons"], { width: "320" });
  const reflow = await loep("reflow");
  assert.equal(reflow.horizontalScroll, false);
  assert.match(JSON.stringify(reflow.cutOffPastEdge), /Stap 2/);
  assert.match(String(reflow.cutOffNote), /schuift niet opzij.*knoppen/);
  assert.match(String((await loep("scroll", ["css:#three"])).movedHeldStill), /^body \(opzij\).*alleen voor een script/);
  // A box that a visitor can scroll is nothing to warn about.
  await loep("open", ["/covered-targets.html"]);
  assert.equal((await loep("scroll", ["bottom"])).movedHeldStill, undefined);
});

test("3.3.1: an empty required field is called invalid by the browser, and the site is not the one that says so", async () => {
  await loep("open", ["/held-still.html"]);
  const states = async (id: string) => {
    const answer = await loep("ax", [`css:#${id}`]);
    return [(answer.states as Record<string, unknown>).invalid, (answer.states as Record<string, unknown>).invalidBy, typeof answer.invalidNote];
  };
  assert.deepEqual(await states("star1"), ["true", "browser", "string"]);
  // The site marks this one itself, before anybody typed: that stays a finding.
  assert.deepEqual(await states("marked"), ["true", undefined, "undefined"]);
  assert.deepEqual(await states("own"), ["true", undefined, "undefined"], "a message the site set itself");
  assert.match(JSON.stringify(await loep("look")), /1 ster \[[^\]]*invalid=true, invalidBy=browser/);
});

test("1.4.11: a ring or a line that focus draws is the indicator, also when the surface changes with it", async () => {
  const base = `button { margin: 20px; width: 86px; height: 48px; border: 2px solid #003282; border-radius: 24px; background: #fff; color: #003282; } button:focus { background: #fff0cc; outline: none; }`;
  const ratio = async (css: string, text = "Ja"): Promise<number | null> => {
    const page = await show(`<style>${base} ${css}</style><button id="b">${text}</button>`);
    const dir = tempDir("loep-focus-ring-");
    const found = await focusIndicatorOf(page, ["#b"], { focused: join(dir, "focused.png"), unfocused: join(dir, "unfocused.png") });
    await page.context().close();
    return found!.indicatorRatio;
  };
  const ring = (style: string): string => `button:focus { outline: ${style}; outline-offset: 1px; }`;
  for (const css of [ring("2px solid #001f7a"), ring("2px dashed #001f7a"), ring("2px dotted #001f7a"), `button { width: 600px; height: 200px; } ${ring("2px solid #001f7a")}`, "button { border-radius: 0; } button:focus { box-shadow: inset 0 -3px #001f7a; }"]) assert.ok((await ratio(css))! > 10, css);
  // What really falls short: no ring, a ring that is hard to see, and letters that change or move.
  assert.equal(await ratio(""), 1.1);
  assert.equal(await ratio(ring("2px solid #ffe08a")), 1.2);
  assert.equal(await ratio(ring("2px solid #e0a000")), 2.2);
  assert.equal(await ratio("button { width: auto; } button:focus { color: #700; }", "Alles weigeren"), 1.1);
  assert.equal(await ratio("button { width: 130px; } button:focus { text-indent: 6px; }", "Alles weigeren"), 1.1);
});

test("2.5.2: what a field shows when it is left is not what the press on the next control does (#973)", async () => {
  const pressed = async (id: string, field: string) => {
    const page = await open("/leave-field.html");
    await page.focus(field);
    const result = await probeDownEvent(page, { path: [`#${id}`], tag: "button", text: id } as never, { label: "P1", listening: new Set(["button"]) });
    await page.context().close();
    return result!;
  };
  assert.equal((await pressed("next", "#mail")).undoneByReleasingElsewhere, undefined, "the message of the field is not the press");
  assert.equal((await pressed("on-down", "#mail")).undoneByReleasingElsewhere, false, "this button does act on the press");
  assert.equal((await pressed("pick", "#place")).undoneByReleasingElsewhere, false, "a suggestion that goes with the field is still pressed");
  // The same in a session.
  await loep("open", ["/leave-field.html"]);
  const look = JSON.stringify(await loep("find", ["Volgende"]));
  const ref = /\[?(\d+)\]? ?button|"ref":(\d+)/.exec(look);
  assert.ok(ref, look);
  assert.equal((await loep("press", [ref[1] ?? ref[2]!], { abort: true })).completesOnDown, false);
});

test("2.4.7: a stop below the fold of a page that scrolls smoothly is read when it stands still, on the page and in a frame (#971)", async () => {
  await loep("open", ["/smooth-scroll.html"]);
  const { stops } = (await loep("tab", [3])) as { stops: string[] };
  assert.match(stops[1]!, /Onder de vouw$/);
  assert.match(stops[2]!, /Afspelen/);
  assert.doesNotMatch(stops.join(), /buiten venster/);
});

// The other way round: what these measurements must keep seeing.

test("2.4.7: a link without an indicator in a box that scrolls, or in a submenu that opens on focus, does not count as shown", async () => {
  const shell = await stopsOf(await show(`<style>html, body { height: 100%; overflow: hidden; } main { height: 100vh; overflow: auto; }</style><main>${Array.from({ length: 25 }, (_, index) => `<p style="height: 60px"><a id="l${index}" href="#x">Link ${index}</a></p>`).join("")}</main>`));
  for (const id of ["l0", "l5", "l24"]) assert.deepEqual([shell.stop(id).appearsOnFocus, shell.stop(id).focusPixelShare], [undefined, 0], id);
  const menu = await stopsOf(await show(`<style>.sub { display: none; background: #fff; } nav:focus-within .sub { display: block; }</style><nav><a id="top" href="#t">Menu</a><ul class="sub"><li><a id="one" href="#1">Een</a></li><li><a id="two" href="#2">Twee</a></li></ul></nav><p style="margin-top: 200px"><a id="end" href="#e">Einde</a></p>`));
  for (const id of ["one", "two"]) {
    assert.equal(menu.stop(id).appearsOnFocus, undefined, id);
    assert.match(menu.stop(id).focusNotMeasured!, /verschijnen tegelijk/);
  }
});

test("2.4.7: a border that a field gets because it was left is no focus indicator", async () => {
  const walk = await stopsOf(await show(`<style>.w { margin: 40px; width: 300px; border: 2px solid #ccc; padding: 40px; } .w.err { border-color: #c00; }</style><div class="w"><input id="field" aria-label="Naam" style="border: 0" onblur="this.parentNode.className = 'w err'"></div><a id="end" href="#e">Einde</a>`));
  assert.deepEqual([walk.stop("field").indicatorOn, walk.stop("field").focusPixelShare], [undefined, 0]);
});

test("2.4.7 and 2.4.11: a link in a closed panel is not visible, and a label does not lie over its own checkbox", async () => {
  const closed = await stopsOf(await show(`<button id="head" type="button">Kop</button><div style="max-height: 0; overflow: hidden"><p>Tekst</p><p><a id="inside" href="#i">In het paneel</a></p></div><p>Tekst eronder</p>`));
  assert.equal(closed.stop("inside").visible, false);
  const boxes = await stopsOf(await show(`<style>input { position: absolute; opacity: 0; } label { display: inline-block; padding: 10px; border: 1px solid #333; } input:focus + label { box-shadow: 0 0 0 3px blue; }</style><form style="padding: 30px"><input type="checkbox" id="one"><label for="one">Een</label> <input type="checkbox" id="two"><label for="two">Twee</label></form>`));
  for (const id of ["one", "two"]) assert.equal(boxes.stop(id).coveredBy, null, id);
});

test("2.1.2: focus that the page puts back a moment later, or that goes round in the other direction too, is a trap", async () => {
  const back = (delay: number): string => `<button id="before">Ervoor</button><input id="held" aria-label="Vast"><button id="after">Erna</button><script>document.getElementById("held").addEventListener("blur", () => setTimeout(() => document.getElementById("held").focus(), ${delay}));</script>`;
  for (const delay of [0, 50]) {
    const walk = await stopsOf(await show(back(delay)));
    assert.equal(walk.wayOut, undefined, `${delay} ms: ${JSON.stringify(walk.wayOut)}`);
    assert.notEqual(walk.outcome, "tab-loop");
  }
  const round = await stopsOf(await show(`<button id="before">Ervoor</button><div id="part"><button id="a">A</button><button id="b">B</button><button id="c">C</button></div><button id="after">Erna</button><script>
    document.getElementById("part").addEventListener("keydown", (event) => { if (event.key !== "Tab") return; event.preventDefault(); const next = event.shiftKey ? { a: "c", b: "a", c: "b" } : { a: "b", b: "c", c: "b" }; document.getElementById(next[document.activeElement.id]).focus(); });</script>`));
  assert.deepEqual([round.outcome, round.wayOut], ["trapped", undefined]);
});

test("2.5.2: a suggestion that comes back only by typing is still pressed", async () => {
  const page = await show(`<input id="q" aria-label="Zoek"><ul id="list"></ul><p id="chosen"></p><script>
    const q = document.getElementById("q"), list = document.getElementById("list");
    q.addEventListener("input", () => { list.innerHTML = '<li id="option" style="padding: 10px">Utrecht</li>'; document.getElementById("option").addEventListener("mousedown", () => { document.getElementById("chosen").textContent = "Gekozen: Utrecht"; }); });
    q.addEventListener("blur", () => { list.innerHTML = ""; });</script>`);
  await page.click("#q");
  await page.keyboard.type("utr");
  const result = await probeDownEvent(page, { path: ["#option"], tag: "li", text: "Utrecht" } as never, { label: "P1", listening: new Set(["li"]) });
  assert.equal(result?.undoneByReleasingElsewhere, false);
  await page.context().close();
});

test("2.5.8: a small target that comes out from under a bar by scrolling the box it stands in, is a target", async () => {
  const tiny = (id: string, left: number): string => `<button id="${id}" aria-label="${id}" style="position: absolute; left: ${left}px; top: 580px; width: 14px; height: 14px; padding: 0"></button>`;
  const page = await show(`<style>html, body { height: 100%; overflow: hidden; }</style><main style="position: relative; height: 600px; overflow: auto"><div style="position: relative; height: 1500px">${tiny("one", 10)}${tiny("two", 26)}</div></main><footer style="position: fixed; top: 560px; left: 0; right: 0; height: 60px; background: #eee">Voet</footer>`, { width: 800, height: 620 });
  const targets = await call<Target[]>(page, "targetSizes", { followScroll: true });
  assert.deepEqual(targets.map((target) => target.covered), [undefined, undefined]);
  assert.ok(spacing(targets[0]!, targets).tooCloseTo);
  assert.equal(await page.evaluate(() => document.querySelector("main")!.scrollTop), 0, "the box is scrolled back");
  await page.context().close();
});

test("1.4.10: scrolling to the left, to a glyph, a meter or a background picture counts, and a closed fixed menu does not", async () => {
  const report = async (body: string) => {
    const page = await show(body, { width: 320, height: 600 });
    const found = await call<{ horizontalScroll: boolean; scrollsToNothing?: true }>(page, "overflowReport");
    await page.context().close();
    return [found.horizontalScroll, found.scrollsToNothing];
  };
  const picture = "url(data:image/gif;base64,R0lGODlhAQABAAAAACw=)";
  assert.deepEqual(await report(`<script>document.documentElement.dir = "rtl";</script><p style="width: 700px; text-align: left">Tekst die links buiten beeld valt</p>`), [true, undefined], "from right to left");
  assert.deepEqual(await report(`<style>#s { display: block; width: 700px; } #s::after { content: "\\2192"; }</style><span id="s"></span>`), [true, undefined], "a glyph");
  assert.deepEqual(await report(`<div role="meter" aria-label="80" style="width: 700px; height: 20px; background: blue"></div>`), [true, undefined], "a meter");
  assert.deepEqual(await report(`<div style="width: 700px; height: 20px; background: ${picture}"></div>`), [true, undefined], "a background picture");
  assert.deepEqual(await report(`<div style="width: 360px; height: 20px; background: #eee"></div><nav style="position: fixed; top: 0; right: -300px; width: 300px"><a href="#m">Menu</a></nav>`), [false, true], "a closed menu");
});

test("1.4.3: something that floats over text is not the background of that text, and text that stands on it still is measured against it", async () => {
  const page = await open("/floating-over-text.html");
  const { measurements, controls } = await pageContrast(page);
  const row = (id: string): [string, string | null] => {
    const found = measurements.find((entry) => entry.where.endsWith(`#${id}`))!;
    return [found.outcome, found.background];
  };
  assert.deepEqual(row("under"), ["passed", "#ffffff"], "a button floats over the whole line");
  assert.deepEqual(row("under-through"), ["passed", "#ffffff"], "what floats there lets the pointer through");
  assert.deepEqual(row("pale"), ["failed", "#ffffff"], "text that is too pale of itself stays a failure");
  assert.deepEqual(row("beside"), ["passed", "#ffffff"]);
  assert.deepEqual(row("on-backdrop"), ["failed", "#2d4a3a"], "something fixed that lies behind the text is its background");
  assert.deepEqual(row("on-bar"), ["failed", "#2d4a3a"], "text in a fixed bar is measured on that bar");
  assert.equal(controls.find((entry) => entry.where.endsWith("#under-field"))!.outcome, "duidelijk", "and a field partly under it has its own boundary");
  const style = await page.evaluate(() => [document.querySelector("#chat")!.getAttribute("style"), document.querySelector("#see-through")!.getAttribute("style"), document.querySelector("#under")!.getAttribute("style")]);
  assert.deepEqual(style, [null, null, null], "the page is left as it was");
  const one = async (id: string): Promise<[string, string | null]> => {
    const { outcome, background } = (await elementContrast(page, [`#${id}`]))!.text[0]!;
    return [outcome, background];
  };
  assert.deepEqual(await one("under"), ["passed", "#ffffff"], "the instrument for one element says the same");
  assert.deepEqual(await one("on-backdrop"), ["failed", "#2d4a3a"]);
  await page.context().close();
});
