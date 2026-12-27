import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser, CDPSession, Page } from "playwright";
import { startFixture, type FixtureServer } from "../fixtures/serve.ts";
import { startServer, type FixtureServer as SessionSite } from "./fixtures/session-site/server.ts";
import { call } from "../src/browser/call.ts";
import { INPAGE_PATH, launchBrowser, loadPage, newContext } from "../src/browser/session.ts";
import type { Described } from "../src/instruments/activate.ts";
import { NOT_PLACED_RULE, probeTrigger } from "../src/instruments/dialog.ts";
import { pageOperables } from "../src/instruments/operables.ts";
import { pasteProbe } from "../src/instruments/paste.ts";
import { downEventTargets, probeDownEvent } from "../src/instruments/pointer.ts";
import { framesNotRead, mergeWidths } from "../src/lib/operables.ts";
import { paste, pointer, revealedContent } from "../src/lib/extractors.ts";
import { findNotMeasured, isNotMeasured } from "../src/lib/not-measured.ts";
import type { DialogState, PageData, RunData, States } from "../src/lib/rundata.ts";
import { tempDir } from "./temp-dir.ts";

/**
 * What the interaction probe says when loep cannot read the page (#180). Every function of the in-page library that
 * the probe asks is made to fail in turn. The probe may stop with the error, which its caller notes, or give the
 * answer it gives without the failure, or say what was not measured. It may not give another answer without saying so.
 */

let fixture: FixtureServer;
let site: SessionSite;
let browser: Browser;
let scratch: string;

before(async () => {
  scratch = tempDir("loep-failing-calls-");
  fixture = await startFixture({ ports: { defect: 0, clean: 0, thirdParty: 0 }, logFile: join(scratch, "server.log") });
  site = await startServer();
  browser = await launchBrowser();
});

after(async () => {
  await browser?.close();
  await fixture?.close();
  await site?.close();
  rmSync(scratch, { recursive: true, force: true });
});

/** The names of the functions asked in loep's own world, and the one that fails. */
interface Fault {
  asked: Set<string>;
  failing: string | null;
}

/** A page whose in-page library answers as usual, except for the function named in `fault.failing`. */
async function faultyPage(fault: Fault): Promise<Page> {
  const context = await newContext(browser, { viewport: { width: 1280, height: 800 } });
  await context.addCookies([{ name: "cookiekeuze", value: "weigeren", url: fixture.origins.defect }]);
  await context.addInitScript({ path: INPAGE_PATH });
  const open = context.newCDPSession.bind(context);
  context.newCDPSession = async (target) => {
    const session = await open(target);
    const send = session.send.bind(session) as (method: string, parameters?: unknown) => Promise<unknown>;
    session.send = ((method: string, parameters?: { arguments?: unknown }) => {
      const name = method === "Runtime.callFunctionOn" ? /"([a-z]\w+)"/i.exec(JSON.stringify(parameters?.arguments ?? null).replace(/^\[\{"value":/, ""))?.[1] : undefined;
      if (name) fault.asked.add(name);
      if (name && name === fault.failing) return Promise.reject(new Error("de pagina antwoordt niet"));
      return send(method, parameters);
    }) as CDPSession["send"];
    return session;
  };
  const page = await context.newPage();
  await loadPage(page, `${fixture.origins.defect}/`);
  return page;
}

async function probe(text: string, failing: string | null): Promise<{ dialog: DialogState; asked: Set<string> }> {
  const fault: Fault = { asked: new Set(), failing: null };
  const page = await faultyPage(fault);
  try {
    const trigger = (await call<Described[]>(page, "triggers")).find((candidate) => candidate.text === text);
    assert.ok(trigger, `no trigger "${text}"`);
    fault.asked.clear();
    fault.failing = failing;
    const { dialog } = await probeTrigger(page, trigger, { label: "P01", url: page.url(), outDir: scratch, viewport: "1280x800", socketMessagesBlocked: () => 0, seenSettings: new Set(), modelParts: [] });
    return { dialog, asked: fault.asked };
  } finally {
    await page.context().close();
  }
}

/** A row without the counts of what changed elsewhere on the page meanwhile: the carousel of the test site turns by itself. */
const own = (dialog: DialogState): unknown => JSON.parse(JSON.stringify(dialog, (key, value: unknown) => (["disappeared", "elsewhere", "parts"].includes(key) ? undefined : value)));

const isEmptyList = (value: unknown): boolean => Array.isArray(value) && value.length === 0;

test("no function of the page that fails turns into another answer without a mark, and the dossier and the gate say so", async () => {
  const healthy = await probe("Chat met ons", null);
  assert.deepEqual(findNotMeasured(healthy.dialog), []);
  assert.ok(healthy.asked.size > 10, [...healthy.asked].join());
  const without = new Map<string, DialogState>();
  await Promise.all(
    [...healthy.asked].map(async (name) => {
      const answer = await probe("Chat met ons", name).catch((error: Error) => error);
      if (answer instanceof Error) assert.match(answer.message, /de pagina antwoordt niet/, name);
      else without.set(name, answer.dialog);
    }),
  );
  const good = healthy.dialog as unknown as Record<string, unknown>;
  for (const [name, dialog] of without) {
    const row = dialog as unknown as Record<string, unknown>;
    // Nothing that was there is reported as looked for and not found.
    for (const [field, value] of Object.entries(good)) if (!isEmptyList(value)) assert.ok(!isEmptyList(row[field]), `${name}: ${field} is empty without the page having said so`);
    const placed = JSON.stringify(dialog.engineFailures).includes(NOT_PLACED_RULE);
    if (findNotMeasured(dialog).length === 0 && !placed) assert.deepEqual(own(dialog), own(healthy.dialog), `${name} failed, and the answer changed without saying so`);
  }

  // Each kind of failure below is one the judge used to read as "nothing there".
  const marks = (name: string): string[] => findNotMeasured(without.get(name)!).map((mark) => mark.field);
  assert.deepEqual(marks("statusMessages"), ["appeared"]);
  assert.deepEqual(marks("regionShown"), ["escapeCloses", "closedBy"].sort((a, b) => Object.keys(good).indexOf(a) - Object.keys(good).indexOf(b)));
  assert.ok(marks("regionContent").includes("engineFailures"), "nor did the engines get to look inside");

  // The dossier shows them with the reason, and the gate asks for the sweep again.
  const states = { examined: { triggers: 1 }, dialogs: [without.get("regionContent")!], errors: [] };
  const run = { pages: [{ label: "P01", item: { url: "https://site.nl/", slug: "p01" }, facts: { images: [] } }], states } as unknown as RunData;
  const inside = revealedContent(run, "1.3.1") as { notMeasured: { page: string; trigger: string; reasonNl: string }[] };
  assert.deepEqual(inside.notMeasured.map((row) => [row.page, row.trigger]), [["P01", "Chat met ons"]]);
  assert.match(inside.notMeasured[0]!.reasonNl, /is niet gemeten: de pagina antwoordt niet$/);
});

/** A page of the session site, on which the reading of a state fails at the given turns, counted from the first. */
async function pageThatFailsAt(path: string, turns: number[], message: string): Promise<Page> {
  const context = await newContext(browser, { viewport: { width: 1280, height: 800 } });
  await context.addInitScript({ path: INPAGE_PATH });
  const page = await context.newPage();
  await loadPage(page, `${site.origin}${path}`);
  const evaluate = page.evaluate.bind(page) as (fn: unknown, argument?: unknown) => Promise<unknown>;
  let turn = 0;
  page.evaluate = ((fn: unknown, argument?: unknown) => (String(fn).includes("liveRegionTexts") && turns.includes(++turn) ? Promise.reject(new Error(message)) : evaluate(fn, argument))) as Page["evaluate"];
  return page;
}

test("a press of which one look at the page fails says so, and is no reaction and no 'nothing happened'", async () => {
  const listening = new Set(["button"]);
  const press = async (id: string, turns: number[], message = "page.evaluate: de pagina antwoordt niet"): Promise<NonNullable<States["downEvents"]>[number]> => {
    const page = await pageThatFailsAt("/press.html", turns, message);
    try {
      const target = (await downEventTargets(page, listening)).find((entry) => entry.path.join() === `#${id}`)!;
      return (await probeDownEvent(page, target, { label: "P01", listening }))!;
    } finally {
      await page.context().close();
    }
  };
  const healthy = await press("on-down", []);
  assert.match(String(healthy.changeOnDown), /^tekst verschenen/);
  // Before pointing, while pointing and while pressed: without one of these nothing is known of the press.
  const early = await Promise.all([1, 2, 3].map((turn) => press("on-down", [turn])));
  for (const row of early) assert.deepEqual([isNotMeasured(row.changeOnDown), isNotMeasured(row.changeAfterReleaseElsewhere), row.undoneByReleasingElsewhere], [true, true, undefined]);
  // After the release: what the press did is known, whether it was taken back is not.
  const late = await press("on-down", [4]);
  assert.equal(late.changeOnDown, healthy.changeOnDown);
  assert.ok(isNotMeasured(late.changeAfterReleaseElsewhere));
  assert.equal(late.undoneByReleasingElsewhere, undefined, "no claim about backing out");
  // A page that went away on the press is an answer.
  const gone = await press("on-down", [3], "page.evaluate: Execution context was destroyed, most likely because of a navigation");
  assert.match(String(gone.changeOnDown), /^de pagina was na het indrukken niet meer te lezen/);

  const run = { pages: [{ label: "P01", item: { url: "https://site.nl/", slug: "p01" }, facts: { listeners: {} } }], states: { examined: {}, downEvents: [early[2]!, late, healthy], errors: [] }, inventory: { totals: { listeners: {} }, pages: [] } } as unknown as RunData;
  const { downEventProbe: downEvents } = pointer(run, "2.5.2") as { downEventProbe: { actedOnDown: unknown[]; noReaction: number; notMeasured: { reasonNl: string }[] } };
  assert.deepEqual([downEvents.actedOnDown.length, downEvents.noReaction, downEvents.notMeasured.length], [2, 0, 2]);
  assert.match(downEvents.notMeasured[0]!.reasonNl, /is niet gemeten: de pagina antwoordt niet$/);
});

test("a field that cannot be read after the paste is not measured, not a field that refused it", async () => {
  const context = await newContext(browser);
  const page = await context.newPage();
  await page.setContent(`<!doctype html><html lang="nl"><title>Velden</title><body>
    <label>Wachtwoord <input type="password" id="stuk"></label><label>Pincode <input type="password" id="heel"></label>
    <script>
      const field = document.getElementById("stuk");
      const value = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
      let broken = false;
      Object.defineProperty(field, "value", { get() { if (broken) throw new Error("de pagina antwoordt niet"); return value.get.call(this); }, set(text) { value.set.call(this, text); } });
      field.addEventListener("paste", () => { broken = true; });
    </script></body></html>`);
  const probed = await pasteProbe(page);
  const [broken, whole] = ["stuk", "heel"].map((id) => probed.fields.find((field) => field.where.endsWith(`#${id}`))!);
  assert.equal(whole!.arrived, true);
  assert.deepEqual([broken!.arrived, broken!.reasonNl, isNotMeasured(broken!.notRead), isNotMeasured(broken!.restored)], [null, null, true, true]);
  const run = { pages: [{ label: "P01", item: { url: "https://site.nl/", slug: "p01" }, paste: probed }] as unknown as PageData[], dir: scratch, stateEvidence: {}, siteStates: null } as unknown as RunData;
  assert.match(JSON.stringify(paste(run, "3.3.8")), /"notMeasured":"wat er na het plakken in het veld staat, is niet gemeten: [^"]*de pagina antwoordt niet/);
});

test("an embedded window that cannot be counted is named, and is no window without controls", async () => {
  const context = await newContext(browser, { viewport: { width: 1280, height: 800 } });
  await context.addInitScript({ path: INPAGE_PATH });
  const page = await context.newPage();
  await page.route("https://site.example/**", (route) => route.fulfill({ contentType: "text/html", body: route.request().url().endsWith("/venster") ? "<title>Venster</title><button>Kies</button>" : '<!doctype html><html lang="nl"><title>Start</title><body><iframe title="Kaart" src="/venster"></iframe></body></html>' }));
  await loadPage(page, "https://site.example/");
  const healthy = (await pageOperables(page)).filter((group) => group.kind === "frame");
  assert.deepEqual(healthy.map((group) => [group.frame, group.controls, group.notRead]), [["https://site.example/venster", 1, undefined]]);
  const frame = page.frames()[1]!;
  frame.evaluate = (() => Promise.reject(new Error("frame.evaluate: het venster antwoordt niet"))) as typeof frame.evaluate;
  const groups = await pageOperables(page);
  assert.deepEqual(framesNotRead(groups).map((mark) => mark.reasonNl), ["wat er te bedienen is in het ingesloten venster https://site.example/venster, is niet gemeten: het venster antwoordt niet"]);
  assert.deepEqual(mergeWidths(groups, groups).filter((group) => group.kind === "frame"), [], "it is not counted as a part of the page either");
  await context.close();
});
