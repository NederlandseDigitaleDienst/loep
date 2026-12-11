import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser } from "playwright";
import { launchBrowser } from "../src/browser/session.ts";
import { countOperables } from "../src/commands/explore.ts";
import type { SiteModel } from "../src/lib/sitemodel.ts";
import { replayEnv } from "../src/session/recipe.ts";
import { startServer, type FixtureServer } from "./fixtures/session-site/server.ts";
import { tempDir } from "./temp-dir.ts";

// check-site gives a Tab stop focus to see what it shows. A focus handler can leave something open, so what
// only reads the page (what looks operable, the widths in between) has to come before that probe.

let site: FixtureServer;
let browser: Browser;
let run: string;

before(async () => {
  site = await startServer();
  browser = await launchBrowser();
  run = tempDir("loep-count-operables-order-");
  writeFileSync(join(run, "inventory.json"), JSON.stringify({ baseUrl: `${site.origin}/`, origin: site.origin, pages: [] }));
}, { timeout: 60_000 });

// Without a browser `before` fails halfway: the test site must close all the same, or the file never ends.
after(async () => {
  await browser?.close();
  await site?.close();
  rmSync(run, { recursive: true, force: true });
});

test("what looks operable is read before the focus probe can leave something open", { timeout: 120_000 }, async () => {
  const page = `${site.origin}/focus-opens.html`;
  const model = { version: 1, baseUrl: `${site.origin}/`, pageTypes: [{ id: "tijden", descriptionNl: "Openingstijden", representative: page, pages: [page] }], blockers: [], components: [], processes: [], frames: [], notesNl: [] } as unknown as SiteModel;
  const { counted, problems } = await countOperables(await replayEnv(browser, run), model, {});
  assert.deepEqual(problems, []);
  const [only] = counted;
  assert.ok(only?.groups.some((group) => group.kind === "reveal"), "the probe still finds the Tab stop that shows text");
  assert.equal(only?.looksOperable, undefined, `the panel the focus handler left behind is not read as part of the page: ${JSON.stringify(only?.looksOperable)}`);
});
