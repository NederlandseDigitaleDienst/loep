import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser } from "playwright";
import { startFixture, type FixtureServer } from "../fixtures/serve.ts";
import { call } from "../src/browser/call.ts";
import { INPAGE_PATH, launchBrowser, loadPage, newContext } from "../src/browser/session.ts";
import type { Described } from "../src/instruments/activate.ts";
import { DESKTOP, failuresWithin, NOT_PLACED_RULE, probeTrigger } from "../src/instruments/dialog.ts";
import { runEngines } from "../src/lib/engines.ts";
import { engine } from "../src/lib/extractors.ts";
import type { DialogState, RunData } from "../src/lib/rundata.ts";
import { tempDir } from "./temp-dir.ts";
import { measured } from "./measured.ts";

let fixture: FixtureServer;
let browser: Browser;
let scratch: string;

before(async () => {
  scratch = tempDir("loep-dialog-engines-");
  // Random ports: a live measurement may hold the default ones.
  fixture = await startFixture({ ports: { defect: 0, clean: 0, thirdParty: 0 }, logFile: join(scratch, "server.log") });
  browser = await launchBrowser();
});

after(async () => {
  await browser.close();
  await fixture.close();
  rmSync(scratch, { recursive: true, force: true });
});

/** Every trigger on the page whose text matches, probed on a fresh load as the states probe does. */
async function probe(origin: string, path: string, which: RegExp): Promise<DialogState[]> {
  const context = await newContext(browser);
  await context.addInitScript({ path: INPAGE_PATH });
  const page = await context.newPage();
  try {
    await loadPage(page, `${origin}${path}`);
    // The sweep closes the cookie banner before the probe, as a blocker of the site model.
    await page.getByRole("button", { name: "Alles toestaan" }).click();
    await loadPage(page, `${origin}${path}`);
    const triggers = (await call<Described[]>(page, "triggers")).filter((trigger) => which.test(trigger.text));
    const dialogs: DialogState[] = [];
    for (const trigger of triggers) {
      await loadPage(page, `${origin}${path}`);
      dialogs.push((await probeTrigger(page, trigger, { label: path, url: page.url(), outDir: scratch, viewport: DESKTOP, socketMessagesBlocked: () => 0, seenSettings: new Set() })).dialog);
    }
    return dialogs;
  } finally {
    await context.close();
  }
}

const runWith = (dialogs: DialogState[]): RunData => ({ pages: [], states: { dialogs } }) as unknown as RunData;
const rowsFor = (run: RunData, criterion: string): { outcome: string; rule: string; targets?: string[] }[] => (engine(run, criterion) as { inDialogs?: { rows: { outcome: string; rule: string; targets?: string[] }[] } }).inDialogs?.rows ?? [];

test("on the clean site, a window the probe opens adds no failing row: what fails elsewhere on the page stays with the page", async () => {
  const origin = fixture.origins.clean;
  // The chat on these pages opens a modal dialog. With it open, the engines also fail an empty list in the
  // main content and a small link in the footer: those are not in the window.
  const dialogs = [...(await probe(origin, "/afval.html", /^Chat met ons$/)), ...(await probe(origin, "/inloggen.html", /^Chat met ons$/)), ...(await probe(origin, "/producten.html", /^(Paspoort|Rijbewijs)$/))];
  assert.deepEqual(dialogs.map((dialog) => dialog.kind), ["modale dialoog", "modale dialoog", "modale dialoog", "modale dialoog"]);
  for (const dialog of dialogs) for (const failure of measured(dialog.engineFailures)) assert.ok(failure.targets && failure.targets.length > 0, `${failure.rule} names what it found in the window`);
  const run = runWith(dialogs);
  // What the engines could not settle inside the window stays: the close button of the chat, once for both pages.
  assert.deepEqual(
    rowsFor(run, "2.5.3").map((row) => [row.rule, row.outcome, row.targets]),
    [["label-content-name-mismatch", "cantTell", [".chat-sluit"]]],
  );
  for (const criterion of ["1.1.1", "1.3.1", "1.4.3", "2.4.4", "2.4.6", "2.5.3", "2.5.8", "3.1.2", "4.1.2"]) {
    assert.deepEqual(rowsFor(run, criterion).filter((row) => row.outcome === "failed"), [], `no failing row for ${criterion}`);
  }
});

/** A page of its own, served on an address no site has, with what is inside and outside a dialog that is open. */
const BUSY = `<!doctype html><html lang="nl"><head><title>Venster</title></head><body>
<main><h1>Pagina</h1>${Array.from({ length: 120 }, (_, index) => `<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" width="20" height="20" data-n="${index}">`).join("")}<iframe id="buiten" title="Buiten" src="http://ander.invalid/"></iframe></main>
<div role="dialog" aria-modal="true" aria-label="Uitleg" id="venster">
  <p>Uitleg</p>
  <img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" width="20" height="20" id="binnen">
  <svg width="20" height="20" role="img"><circle cx="10" cy="10" r="5"></circle></svg>
  <span id="host"></span>
  <iframe id="kaart" title="Kaart" src="http://ander.invalid/"></iframe>
</div>
<script>document.getElementById("host").attachShadow({ mode: "open" }).innerHTML = '<button></button>';</script>
</body></html>`;

/** A browser context that serves the page and, on another origin, the frames in it. */
async function busyContext() {
  const context = await newContext(browser);
  await context.addInitScript({ path: INPAGE_PATH });
  await context.route("http://venster.invalid/**", (route) => route.fulfill({ contentType: "text/html", body: BUSY }));
  await context.route("http://ander.invalid/**", (route) => route.fulfill({ contentType: "text/html", body: "<!doctype html><html lang=nl><title>Kaart</title><body><button></button></body></html>" }));
  return context;
}

test("the engines' findings inside a dialog are found back through shadow roots and SVG, and a busy page loses none of them", async () => {
  const context = await busyContext();
  const page = await context.newPage();
  try {
    await loadPage(page, "http://venster.invalid/");
    const [dialog] = await call<{ ref: number }[]>(page, "visibleDialogs");
    const failures = await failuresWithin(page, dialog!.ref, await runEngines(page));
    const rule = (engine: string, name: string) => failures.find((failure) => failure.engine === engine && failure.rule === name);
    // 121 images without alt on the page, more than a result keeps: every element the engines named is placed, so the one in the dialog is found.
    assert.deepEqual([rule("axe-core", "image-alt")?.nodes, rule("axe-core", "image-alt")?.targets], [1, ["#binnen"]]);
    assert.equal(rule("alfa", "sia-r2")?.nodes, 1, "Alfa's image rule too, past the hundred it keeps");
    // The button without a name in a shadow root is inside the dialog: Alfa's deep path finds it back.
    const button = failures.find((failure) => failure.engine === "alfa" && failure.criteria.includes("4.1.2") && (failure.targets ?? []).some((target) => target.includes("button")));
    assert.ok(button, `a nameless button in the shadow root: ${JSON.stringify(failures.filter((failure) => failure.engine === "alfa").map((failure) => [failure.rule, failure.targets, failure.notLocated]))}`);
    assert.equal(button!.nodes, 1);
    // Nothing of what Alfa found is left unplaced: shadow roots and SVG resolve.
    assert.deepEqual(failures.filter((failure) => failure.notLocated).map((failure) => failure.rule), []);
  } finally {
    await context.close();
  }
});

test("a target that cannot be found back counts as unknown, not as outside, and a frame settles where what is in it stands", async () => {
  const context = await busyContext();
  const page = await context.newPage();
  try {
    await loadPage(page, "http://venster.invalid/");
    const [dialog] = await call<{ ref: number }[]>(page, "visibleDialogs");
    const places = await call<(boolean | null)[]>(page, "targetsWithin", dialog!.ref, [
      { target: "#binnen", deep: null },
      { target: "main > img:nth-child(2)", deep: null },
      { target: "/html[1]/body[1]/div[1]/span[1]/button[1]", deep: "/html[1]/body[1]/div[1]/span[1]/#shadow/button[1]" },
      { target: "/html[1]/body[1]/div[1]/svg[1]/circle[1]", deep: null },
      { target: "/html[1]/body[1]/div[1]/span[1]/button[1]", deep: null },
      { target: "iframe#kaart | button", deep: null },
      { target: "#buiten | button", deep: null },
      { target: "#nergens | button", deep: null },
      { target: "/html[1]/body[1]/button[1]", deep: "/html[1]/body[1]/div[1]/iframe[1]/#document/html[1]/body[1]/button[1]" },
      { target: "/html[1]/body[1]/button[1]", deep: "/html[1]/body[1]/main[1]/iframe[1]/#document/html[1]/body[1]/button[1]" },
      { target: "#weg", deep: null },
      { target: "document", deep: null },
    ]);
    // An SVG element by its local name is inside; Alfa's path into a shadow root without the deep path does not resolve: unknown.
    // A frame of another origin, by selector or by deep path: where the frame stands says it.
    assert.deepEqual(places, [true, false, true, true, null, true, false, null, true, false, null, false]);
    // When what opened is gone, nothing can be placed: one row says so, not one per rule.
    const engines = await runEngines(page);
    await page.evaluate(() => document.getElementById("venster")!.remove());
    const failures = await failuresWithin(page, dialog!.ref, engines);
    assert.deepEqual(failures.map((failure) => [failure.engine, failure.rule, failure.outcome]), [["loep", NOT_PLACED_RULE, "cantTell"]]);
    assert.ok(failures[0]!.criteria.includes("1.1.1"));
  } finally {
    await context.close();
  }
});
