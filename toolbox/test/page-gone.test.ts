import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { collect } from "../src/commands/collect.ts";
import { afterEveryReturn, gateChecks, route } from "../src/commands/gate.ts";
import { sha256File, writeJson } from "../src/lib/canonical.ts";
import { loadRun } from "../src/lib/rundata.ts";
import { setRunScope } from "../src/session/safety.ts";
import { tempDir } from "./temp-dir.ts";

// A site of three pages that all loaded during the inventory. What each answers after that is set per test.
const html = (title: string): string => `<!doctype html><html lang="nl"><head><meta charset="utf-8"><title>${title}</title></head><body><main><h1>${title}</h1><p>Tekst op de pagina.</p></main></body></html>`;
const PATHS = ["/", "/a", "/b"];
const gone = new Map<string, number>();
let server: Server;
let origin: string;
let run: string;

before(async () => {
  server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://site").pathname;
    const status = gone.get(path) ?? (PATHS.includes(path) ? 200 : 404);
    response.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(html(status === 200 ? `Pagina ${path}` : "Niet gevonden"));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  run = tempDir("loep-page-gone-");
  const urls = PATHS.map((path) => `${origin}${path}`);
  await writeJson(join(run, "inventory.json"), { baseUrl: urls[0], origin, sitemapUrls: 0, notFoundProbe: `${origin}/404`, pages: urls.map((url) => ({ url, status: 200 })), skipped: [], totals: {} });
  writeFileSync(join(run, "site.json"), JSON.stringify({ version: 1, baseUrl: urls[0], descriptionNl: "Een proefsite.", pageTypes: [{ id: "start", descriptionNl: "Alle pagina's", representative: urls[0], pages: urls }], blockers: [], components: [], processes: [], frames: [], notesNl: [] }, null, 2));
  await writeJson(join(run, "site-check.json"), { ok: true, siteSha256: await sha256File(join(run, "site.json")), checkedAt: new Date().toISOString(), problems: [], replays: [], unusedRecipes: [] });
  await writeJson(join(run, "sample.json"), { method: "fixed-list", seed: "seed", populationSize: 3, note: "", items: urls.map((url, index) => ({ id: `P${index + 1}`, url, slug: ["start", "a", "b"][index], kind: "page", reason: "test", templateHash: "t", contentHash: `c${index}`, title: url, status: 200, aliases: [] })) });
  setRunScope(run);
});
after(async () => {
  setRunScope(null);
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  rmSync(run, { recursive: true, force: true });
});

const notLoaded = async () => gateChecks(await loadRun(run)).gaps.filter((gap) => gap.check === "pages-loaded");
const SPENT = [{ command: "explore" }, { command: "collect" }, { command: "collect" }, { command: "collect" }, { command: "gate" }];

test("a page that became a 404 after the inventory is not loaded for the gate, and is measured again once it is back", { timeout: 900_000 }, async () => {
  gone.set("/a", 404);
  await collect({ run });
  const gaps = await notLoaded();
  assert.deepEqual(gaps.map((gap) => [gap.page, gap.fixedBy, gap.measured?.status]), [["P2", "sweep", 404]]);
  assert.match(gaps[0]!.missingNl, /status 404/);
  assert.match(gaps[0]!.missingNl, /tijdens de inventaris/);
  // First a new sweep, since a page can be away for a moment; one that stays away is a limitation the judges and the report get.
  assert.equal(route(gaps, [], true, [{ command: "explore" }, { command: "collect" }, { command: "gate" }], () => false).next, "sweep");
  const spent = route(gaps, [], true, SPENT, () => false);
  assert.equal(spent.next, "proceed");
  assert.match(spent.limitations[0]!.missingNl, /foutpagina/);

  gone.clear();
  await collect({ run });
  assert.deepEqual(await notLoaded(), []);
});

test("a site of which most pages are gone is no evidence, also when no new sweep is left", { timeout: 900_000 }, async () => {
  gone.set("/a", 404).set("/b", 410);
  await collect({ run });
  const gaps = await notLoaded();
  assert.deepEqual(gaps.map((gap) => gap.page), ["P2", "P3"]);
  const spent = route(gaps, [], true, [{ command: "explore" }, { command: "explore" }, ...SPENT], () => false);
  assert.equal(afterEveryReturn(spent.next, spent.stage, spent.gaps, (await loadRun(run)).pages).next, "stop");
});
