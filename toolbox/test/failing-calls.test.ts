import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser, CDPSession, Page } from "playwright";
import { startFixture, type FixtureServer } from "../fixtures/serve.ts";
import { call } from "../src/browser/call.ts";
import { INPAGE_PATH, launchBrowser, loadPage, newContext } from "../src/browser/session.ts";
import type { Described } from "../src/instruments/activate.ts";
import { NOT_PLACED_RULE, probeTrigger } from "../src/instruments/dialog.ts";
import { revealedContent } from "../src/lib/extractors.ts";
import { findNotMeasured } from "../src/lib/not-measured.ts";
import type { DialogState, RunData } from "../src/lib/rundata.ts";
import { tempDir } from "./temp-dir.ts";

/**
 * What the interaction probe says when loep cannot read the page (#180). Every function of the in-page library that
 * the probe asks is made to fail in turn. The probe may stop with the error, which its caller notes, or give the
 * answer it gives without the failure, or say what was not measured. It may not give another answer without saying so.
 */

let fixture: FixtureServer;
let browser: Browser;
let scratch: string;

before(async () => {
  scratch = tempDir("loep-failing-calls-");
  fixture = await startFixture({ ports: { defect: 0, clean: 0, thirdParty: 0 }, logFile: join(scratch, "server.log") });
  browser = await launchBrowser();
});

after(async () => {
  await browser?.close();
  await fixture?.close();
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
