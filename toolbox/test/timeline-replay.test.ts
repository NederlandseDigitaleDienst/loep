import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { chromium, type Browser } from "playwright";
import { newContext, spaceNavigations } from "../src/browser/session.ts";
import { recordTimeline, TIMELINE_LOG, timelineSpan, type TimelineEntry } from "../src/lib/timeline.ts";
import { Daemon } from "../src/session/daemon.ts";
import { loadRecipes, replayFromClean } from "../src/session/recipe.ts";
import { DEFAULT_DAEMON_LIMITS, Politeness } from "../src/session/safety.ts";
import type { Env } from "../src/session/surface.ts";
import { startServer, type FixtureServer } from "./fixtures/session-site/server.ts";

let site: FixtureServer;
let run: string;
let daemon: Daemon;
let browser: Browser;

before(async () => {
  site = await startServer();
  run = mkdtempSync(join(tmpdir(), "loep-timeline-replay-"));
  daemon = await Daemon.create(run, { hosts: [new URL(site.origin).host], baseUrl: `${site.origin}/`, strict: false }, { navigationDelayMs: 0, secondBrowsers: false });
  assert.equal((await daemon.handle({ op: "start", session: "main" })).ok, true);
  browser = await chromium.launch();
});

after(async () => {
  await browser.close();
  await daemon.close();
  await site.close();
  rmSync(run, { recursive: true, force: true });
});

async function loep(command: string, args: (string | number)[] = []): Promise<Record<string, unknown>> {
  const response = await daemon.handle({ op: "command", session: "main", command, args: args.map(String), options: {} });
  assert.equal(response.ok, true, `${command} ${args.join(" ")}: ${JSON.stringify(response.print)}`);
  return response.print;
}

async function click(selector: string): Promise<void> {
  const first = ((await loep("find", [selector])).found as string[])[0];
  assert.ok(first, `nothing found for ${selector}`);
  await loep("click", [Number(first.split(" ")[0])]);
}

test("a replay in a command that records writes each step of its recipe with its time and the wait for the pace, and comes out the same as one that does not", async () => {
  await loep("open", ["/notice.html"]);
  await click("css:#toggle");
  await loep("state", ["save", "component-meer"]);
  const recipes = await loadRecipes(run);
  const env = (): Env => ({ browser, runDir: run, scope: { hosts: [new URL(site.origin).host], baseUrl: `${site.origin}/`, strict: false }, politeness: new Politeness(300), limits: { ...DEFAULT_DAEMON_LIMITS, navigationDelayMs: 300 } });
  const expanded = { kind: "expanded", selector: "#toggle" } as never;
  const replay = async (): Promise<{ ok: boolean; reasonNl: string | null; after: boolean | null }> => {
    const result = await replayFromClean(env(), recipes["component-meer"]!, expanded);
    await result.surface?.context.close();
    return { ok: result.ok, reasonNl: result.reasonNl, after: result.after?.holds ?? null };
  };
  const plain = await replay();
  // Two replays in one recording, the second right after a navigation to the same host.
  const pace = new Politeness(300);
  const recorded = await recordTimeline(run, "check-site", async () => {
    const shared = (): Env => ({ ...env(), politeness: pace });
    const first = await replayFromClean(shared(), recipes["component-meer"]!, expanded);
    await first.surface?.context.close();
    // Another navigation to the site just now, as by a page of the sweep beside it.
    await pace.before(`${site.origin}/`);
    const second = await replayFromClean(shared(), recipes["component-meer"]!, expanded);
    await second.surface?.context.close();
    return { ok: second.ok, reasonNl: second.reasonNl, after: second.after?.holds ?? null };
  });
  assert.deepEqual(recorded, plain, "recording changes nothing the replay finds");
  assert.equal(plain.ok, true, plain.reasonNl ?? "");
  const entries = readFileSync(join(run, TIMELINE_LOG), "utf8").trim().split("\n").map((line) => JSON.parse(line) as TimelineEntry);
  const replays = entries.filter((entry) => entry.kind === "replay");
  assert.equal(replays.length, 2);
  for (const each of replays) {
    assert.equal(each.recipe, "component-meer");
    assert.equal(each.outcome, "ok");
    const steps = entries.filter((entry) => entry.parent === each.id).map((entry) => entry.action);
    assert.deepEqual(steps, ["beginpagina", "voorwaarde vooraf", "click", "voorwaarde"], "the load, the check before, the step of the recipe and the postcondition");
  }
  const click1 = entries.find((entry) => entry.parent === replays[0]!.id && entry.action === "click")!;
  assert.deepEqual([click1.index, click1.recipe, click1.outcome], [1, "component-meer", "ok"]);
  assert.match(click1.target ?? "", /Meer|toggle/i);
  const secondLoad = entries.find((entry) => entry.parent === replays[1]!.id && entry.action === "beginpagina")!;
  assert.ok(secondLoad.paceMs > 0, `the second load waited for the pace (${secondLoad.paceMs} ms)`);
  assert.ok(replays[1]!.paceMs >= secondLoad.paceMs, "the replay counts the wait of its step");
});

test("the wait for the pace in the route of a page of the sweep counts toward that page, not toward the command that opened the browser", async () => {
  const dir = mkdtempSync(join(tmpdir(), "loep-timeline-route-"));
  spaceNavigations(new Politeness(400));
  try {
    await recordTimeline(dir, "collect", async () => {
      for (const path of ["/notice.html", "/notice.html?twee"]) {
        await timelineSpan(`collect ${path}`, async () => {
          const context = await newContext(browser);
          const page = await context.newPage();
          await page.goto(`${site.origin}${path}`);
          await context.close();
        });
      }
    });
  } finally {
    spaceNavigations(null);
  }
  const entries = readFileSync(join(dir, TIMELINE_LOG), "utf8").trim().split("\n").map((line) => JSON.parse(line) as TimelineEntry);
  rmSync(dir, { recursive: true, force: true });
  const second = entries.find((entry) => entry.what === "collect /notice.html?twee")!;
  assert.ok(second.paceMs > 0, `the second page waited for the pace in its own span (${second.paceMs} ms)`);
});
