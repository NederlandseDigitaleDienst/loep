import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser } from "playwright";
import { PNG } from "pngjs";
import { launchBrowser } from "../src/browser/session.ts";
import { gateChecks, pictureNoteNl, route, STATE_NOT_IN_PICTURE } from "../src/commands/gate.ts";
import { inventory } from "../src/commands/inventory.ts";
import { ModelSweep, pictureOwedNl } from "../src/commands/modelsweep.ts";
import { sha256File, writeJson } from "../src/lib/canonical.ts";
import { STATE_STAMP } from "../src/lib/sweepstamp.ts";
import type { RunData } from "../src/lib/rundata.ts";
import { tempDir } from "./temp-dir.ts";

/**
 * The picture of a state is framed on what its recipe changed, whatever the postcondition: a menu after the
 * footer is pictured open, and one taller than the window is cut out whole for the sheet. A state that is gone
 * by the time of its picture is opened once more, and then a gap of the sweep, not a picture for a reviewer.
 */

// A long page. The menu stands after the footer and is taller than the window; the notice under the
// content hides itself as soon as the page scrolls, which is what bringing it into view does.
const PAGE = `<!doctype html><html lang="nl"><head><meta charset="utf-8"><title>Start - Proefsite</title>
<style>body { margin: 0; font-family: sans-serif } .lang { height: 3000px; background: #eef } #menu { background: #036; color: #fff } #menu li { height: 120px } #melding { background: #fc0 }</style></head>
<body><header><button type="button" id="menuknop">Menu</button><button type="button" id="meldknop">Meld</button><button type="button" id="smalknop">Smal</button><button type="button" id="eenmaalknop">Eenmalig</button></header><div id="smalmenu" hidden>Menu dat dichtgaat als het venster verandert</div>
<main><h1>Start</h1><div class="lang">Inhoud</div><p id="melding" hidden>Uw melding is ontvangen</p><p id="eenmalig" hidden>Eenmalige melding</p></main><footer>Voet</footer>
<nav id="menu" hidden><ul>${Array.from({ length: 10 }, (_, index) => `<li><a href="/">Onderdeel ${index + 1}</a></li>`).join("")}</ul><p>Inloggen bij Mijn Proefsite</p></nav>
<script>
document.getElementById("menuknop").addEventListener("click", () => { document.getElementById("menu").hidden = false; });
// A menu that closes when the window changes size, as many do: the picture of the whole page does that.
document.getElementById("smalknop").addEventListener("click", () => { document.getElementById("smalmenu").hidden = false; });
addEventListener("resize", () => { document.getElementById("smalmenu").hidden = true; });
// A notice the server gives once: a second opening of the state finds nothing.
document.getElementById("eenmaalknop").addEventListener("click", () => {
  fetch("/eenmaal").then((answer) => {
    if (!answer.ok) return;
    const notice = document.getElementById("eenmalig");
    notice.hidden = false;
    addEventListener("scroll", () => { notice.hidden = true; }, { once: true });
  });
});
document.getElementById("meldknop").addEventListener("click", () => {
  const melding = document.getElementById("melding");
  melding.hidden = false;
  addEventListener("scroll", () => { melding.hidden = true; }, { once: true });
});
</script></body></html>`;

let server: Server;
/** How often the server gave the notice that it gives once. */
const once = { asked: 0 };
let origin: string;
let run: string;
let browser: Browser;
let model: Record<string, unknown>;

const recipe = (name: string, target: string): Record<string, unknown> => ({ id: name, name, savedBy: "explore:verken", savedAt: "2026-12-09T00:00:00.000Z", url: `${origin}/`, domSha256: null, start: { url: `${origin}/`, width: 1280, height: 800, scheme: "light" }, steps: [{ command: "click", args: [], options: {}, target: [target] }] });

before(async () => {
  server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://site").pathname;
    if (path === "/eenmaal") return void response.writeHead(++once.asked === 1 ? 200 : 404, { "cache-control": "no-store" }).end("ok");
    if (path !== "/") return void response.writeHead(404).end();
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(PAGE);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  run = tempDir("loep-state-framing-");
  await inventory({ baseUrl: `${origin}/`, out: run, maxPages: 1, fixedUrls: [`${origin}/`] });
  mkdirSync(join(run, "recipes"), { recursive: true });
  writeFileSync(join(run, "recipes", "component-menu.json"), JSON.stringify(recipe("component-menu", "#menuknop")));
  writeFileSync(join(run, "recipes", "component-melding.json"), JSON.stringify(recipe("component-melding", "#meldknop")));
  writeFileSync(join(run, "recipes", "component-smal.json"), JSON.stringify(recipe("component-smal", "#smalknop")));
  model = {
    version: 1,
    baseUrl: `${origin}/`,
    descriptionNl: "Een proefsite met een menu achter een knop en een melding.",
    pageTypes: [{ id: "type-1", descriptionNl: "Startpagina", representative: `${origin}/`, pages: [`${origin}/`] }],
    blockers: [],
    components: [
      { id: "menu", type: "menu", descriptionNl: "Menu achter een knop", pageTypes: ["type-1"], viewport: null, recipe: "component-menu", postcondition: { kind: "text-visible", text: "Inloggen bij Mijn Proefsite" } },
      { id: "melding", type: "other", descriptionNl: "Melding na een klik", pageTypes: ["type-1"], viewport: null, recipe: "component-melding", postcondition: { kind: "text-visible", text: "Uw melding is ontvangen" } },
      { id: "smal", type: "menu", descriptionNl: "Menu dat dichtgaat als het venster verandert", pageTypes: ["type-1"], viewport: null, recipe: "component-smal", postcondition: { kind: "text-visible", text: "Menu dat dichtgaat" } },
    ],
    processes: [],
    frames: [],
    notesNl: [],
  };
  writeFileSync(join(run, "site.json"), JSON.stringify(model, null, 2));
  await writeJson(join(run, "site-check.json"), { ok: true, siteSha256: await sha256File(join(run, "site.json")), checkedAt: new Date().toISOString(), problems: [], replays: [], unusedRecipes: [] });
  browser = await launchBrowser();
});

after(async () => {
  await browser?.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  rmSync(run, { recursive: true, force: true });
});

test("a state is pictured where it changed the page, cut out whole when taller than the window, and a state gone before its picture is a gap of the sweep", { timeout: 600_000 }, async () => {
  const sweep = await ModelSweep.load(run, browser);
  const states = await sweep.captureStates();
  const menu = states.find((state) => state.id === "component-menu")!;
  const melding = states.find((state) => state.id === "component-melding")!;
  const smal = states.find((state) => state.id === "component-smal")!;

  // The menu after the footer: in the picture, and cut out whole for the sheet.
  assert.equal(menu.reached, true, menu.reasonNl ?? "");
  assert.equal(menu.picture?.inPicture, true);
  assert.equal(menu.picture?.heldAfterPicture, true);
  assert.equal(menu.picture?.tall, true);
  assert.ok(menu.picture!.region!.y > 3000, JSON.stringify(menu.picture));
  assert.ok(menu.files.screenshotRegion && existsSync(join(run, menu.files.screenshotRegion)));
  const clip = PNG.sync.read(readFileSync(join(run, menu.files.screenshotRegion)));
  assert.ok(clip.height > 800, `the cut-out is taller than the window: ${clip.height}`);
  // The top of the picture of the state is the dark blue of the menu, not the page above it.
  const shot = PNG.sync.read(readFileSync(join(run, menu.files.screenshot!)));
  const at = (shot.width * 100 + 400) << 2;
  assert.deepEqual([...shot.data.subarray(at, at + 3)], [0, 51, 102]);
  assert.match(pictureNoteNl(menu.picture), /^ Het beeld is gemaakt onderaan de pagina, \d+ pixels van boven\. Het element van de laatste stap van het recept staat niet in beeld: het staat \d+ pixels hoger op de pagina en past niet samen met wat het recept veranderde in één beeld\. Het beeld toont wat het recept veranderde\. Het vak is hoger dan het venster en loopt door tot onder wat het recept veranderde\.$/);
  assert.equal(menu.picture?.changeKnown, true);

  // The notice hides itself when the page scrolls to it: opened once more, and gone again.
  assert.equal(melding.reached, true, melding.reasonNl ?? "");
  assert.equal(melding.picture?.heldAfterPicture, false);
  // Measured on an opening where it is there: the picture closed it, so it was opened once more for the measurements.
  assert.match(readFileSync(join(run, melding.files.accessibilityTree!), "utf8"), /Uw melding is ontvangen/);
  // The menu that closes when the window changes size is in the picture of the window, which the gate sees, and closed in that of the whole page:
  // whether it held is asked right after the picture of the window, and after that of the whole page on its own.
  assert.equal(smal.reached, true, smal.reasonNl ?? "");
  assert.deepEqual([smal.picture?.heldAfterPicture, smal.picture?.heldAfterWholePage], [true, false]);
  // Its picture of the whole page shows the page without it, and goes to no judge; the measurements are of the open menu.
  assert.equal(smal.files.screenshotFullPage, undefined);
  assert.ok(menu.files.screenshotFullPage);
  assert.match(readFileSync(join(run, smal.files.accessibilityTree!), "utf8"), /Menu dat dichtgaat/);
  assert.equal(menu.picture?.heldAfterWholePage, true);
  const run_ = { pages: [], dir: "", inventory: { baseUrl: `${origin}/`, notFoundProbe: `${origin}/404`, skipped: [], totals: {} }, sample: { items: [] }, states: { dialogs: [], skipped: [], singleKeys: { states: [] }, hoverCoverage: { kinds: 0, notExamined: 0, narrowPages: [], states: [] }, downEventCoverage: { notExamined: 0, narrowPages: [], states: [] } }, contrast: [], siteStates: { states: [menu, melding, smal], dismissals: [] } } as unknown as RunData;
  const gaps = gateChecks(run_).gaps.filter((gap) => gap.check === STATE_NOT_IN_PICTURE);
  assert.deepEqual(gaps.map((gap) => [gap.state, gap.fixedBy]), [["component-melding", "sweep"]]);
  assert.match(gaps[0]!.missingNl, /^De toestand was weg op het moment dat het beeld werd gemaakt/);
  // Never to the explorer: after the sweeps that are left it is a limitation.
  assert.equal(route(gaps, [], false, [{ command: "explore" }, { command: "collect" }, { command: "gate" }], () => false).next, "sweep");
  const spent = route(gaps, [], false, [{ command: "explore" }, { command: "collect" }, { command: "collect" }, { command: "collect" }, { command: "gate" }], () => false);
  assert.deepEqual(spent.gaps, []);
  assert.match(spent.limitations[0]!.missingNl, /Er is van deze toestand geen beeld dat haar toont/);

  // The next sweep keeps every measurement. It takes only the picture again of a state whose picture missed it, and of one
  // from a sweep before pictures were noted, here the menu with its note taken away.
  const stampOf = (id: string): string => join(run, "site-states", id, STATE_STAMP);
  const stamp = JSON.parse(readFileSync(stampOf("component-menu"), "utf8")) as { key: string; state: { picture?: unknown } };
  delete stamp.state.picture;
  writeFileSync(stampOf("component-menu"), JSON.stringify(stamp));
  const engines = join(run, menu.files.engines!);
  const measuredAt = statSync(engines).mtimeMs;
  const next = await ModelSweep.load(run, browser);
  const again = await next.captureStates();
  assert.deepEqual([...next.reusedStates].sort(), ["component-melding", "component-menu", "component-smal"]);
  assert.equal(statSync(engines).mtimeMs, measuredAt, "the rule engines did not run again");
  const menuAgain = again.find((state) => state.id === "component-menu")!;
  assert.deepEqual([menuAgain.picture?.inPicture, menuAgain.picture?.heldAfterPicture], [true, true]);
  assert.ok((JSON.parse(readFileSync(stampOf("component-menu"), "utf8")) as { state: { picture?: unknown } }).state.picture, "the stamp holds the new picture");
  const meldingAgain = again.find((state) => state.id === "component-melding")!;
  assert.deepEqual([meldingAgain.picture?.heldAfterPicture, meldingAgain.picture?.retaken], [false, true]);
  // Taken again and missed again: a limitation at once, not a gap that waits for sweeps that take nothing again.
  const retaken = gateChecks({ ...run_, siteStates: { states: [meldingAgain], dismissals: [] } } as unknown as RunData);
  assert.deepEqual(retaken.gaps.filter((gap) => gap.check === STATE_NOT_IN_PICTURE), []);
  assert.deepEqual(
    retaken.limitations.filter((gap) => gap.check === STATE_NOT_IN_PICTURE).map((gap) => [gap.state, gap.missingNl]),
    [["component-melding", "De toestand was weg op het moment dat het beeld werd gemaakt, ook nadat ze nog een keer was geopend. Dat gebeurde ook bij een nieuwe opname. Er is van deze toestand geen beeld dat haar toont; de metingen zijn wel gedaan."]],
  );

  // A picture taken again that misses the state the same way is not taken again by the sweep after it: the stamp stays as it is, so what `states` keeps of the state stands.
  const stampBefore = readFileSync(stampOf("component-melding"), "utf8");
  const third = await ModelSweep.load(run, browser);
  await third.captureStates();
  assert.ok(third.reusedStates.includes("component-melding"));
  assert.equal(readFileSync(stampOf("component-melding"), "utf8"), stampBefore, "the stamp of the state was not written again");
});

test("a state that is gone at its picture and does not open a second time is not measured, and goes back to the explorer", { timeout: 300_000 }, async () => {
  const own = tempDir("loep-state-framing-once-");
  try {
    await inventory({ baseUrl: `${origin}/`, out: own, maxPages: 1, fixedUrls: [`${origin}/`] });
    mkdirSync(join(own, "recipes"), { recursive: true });
    writeFileSync(join(own, "recipes", "component-eenmalig.json"), JSON.stringify(recipe("component-eenmalig", "#eenmaalknop")));
    writeFileSync(join(own, "site.json"), JSON.stringify({ ...model, components: [{ id: "eenmalig", type: "other", descriptionNl: "Melding die de server één keer geeft", pageTypes: ["type-1"], viewport: null, recipe: "component-eenmalig", postcondition: { kind: "text-visible", text: "Eenmalige melding" } }] }, null, 2));
    await writeJson(join(own, "site-check.json"), { ok: true, siteSha256: await sha256File(join(own, "site.json")), checkedAt: new Date().toISOString(), problems: [], replays: [], unusedRecipes: [] });
    once.asked = 0;
    const [state] = await (await ModelSweep.load(own, browser)).captureStates();
    assert.equal(once.asked, 2, "the state was opened a second time, and not a third");
    // The first opening is closed: measuring it would measure the page without the state.
    assert.equal(state!.reached, false);
    assert.match(state!.reasonNl ?? "", /^de toestand was na het maken van het beeld weg en ging niet nog een keer open/);
    assert.equal(state!.files.engines, undefined, "nothing was measured");
  } finally {
    rmSync(own, { recursive: true, force: true });
  }
});

test("a state from a sweep that did not note where its change is, or whose picture missed it, gets a new picture", () => {
  assert.match(pictureOwedNl({}) ?? "", /legde niet vast waar de verandering/);
  const picture = { region: null, pageHeight: 0, window: { width: 1280, height: 800 }, tall: false, controlInPicture: null };
  assert.equal(pictureOwedNl({ picture: { ...picture, inPicture: true, heldAfterPicture: true } }), null);
  assert.match(pictureOwedNl({ picture: { ...picture, inPicture: false, heldAfterPicture: true } }) ?? "", /niet in beeld/);
  assert.match(pictureOwedNl({ picture: { ...picture, inPicture: null, heldAfterPicture: false } }) ?? "", /was de toestand weg/);
  assert.equal(pictureOwedNl({ picture: { ...picture, inPicture: null, heldAfterPicture: false, retaken: true } }), null, "taken again with this recipe already");
});
