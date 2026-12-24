import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { gzipSync } from "node:zlib";
import type { Browser } from "playwright";
import { launchBrowser, newContext } from "../src/browser/session.ts";
import { CHANGE_FILE, CHANGE_SCHEMA, editsNotMade, type Change } from "../src/lib/change.ts";
import { tempDir } from "./temp-dir.ts";

let server: Server;
let origin: string;
let browser: Browser;
const asked: string[] = [];

before(async () => {
  server = createServer((request, response) => {
    asked.push(`${request.method} ${request.url}`);
    if (request.url === "/oud") return void response.writeHead(302, { location: "/" }).end();
    if (request.url === "/app.js") return void response.writeHead(200, { "content-type": "text/javascript", "content-encoding": "gzip" }).end(gzipSync('document.querySelector("button").dataset.label = document.querySelector("button").textContent;'));
    if (request.url === "/latin.html") return void response.writeHead(200, { "content-type": "text/html; charset=iso-8859-1" }).end(Buffer.from("<p>caf\xe9 x</p>", "latin1"));
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", etag: '"1"' }).end('<!doctype html><title>Één</title><button></button><script src="/app.js"></script>');
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
  server.closeAllConnections();
  server.close();
});

async function open(change: Change | null, path: string) {
  const runDir = tempDir("loep-change-run-");
  if (change) writeFileSync(join(runDir, CHANGE_FILE), JSON.stringify(change));
  const page = await (await newContext(browser, { writes: null, runDir })).newPage();
  await page.goto(`${origin}${path}`);
  return { runDir, page };
}
const change = (...edits: Change["edits"]): Change => ({ schema: CHANGE_SCHEMA, titleNl: "Proef", edits });

test("the page starts with the changed text, so its own script works on it, and only this run sees it", async () => {
  const tried = change({ url: `${origin}/`, find: "<button>", replace: "<button>Sluiten – nu" }, { url: `${origin}/app.js`, find: "dataset.label", replace: "dataset.naam" });
  const { runDir, page } = await open(tried, "/");
  assert.equal(await page.locator("button").getAttribute("data-naam"), "Sluiten – nu");
  assert.equal(await page.title(), "Één");
  assert.deepEqual(editsNotMade(runDir, tried), []);
  const plain = await open(null, "/");
  assert.equal(await plain.page.locator("button").getAttribute("data-label"), "");
});

test("an address the browser reaches through a redirect passes no route, and the edit counts as not made", async () => {
  const tried = change({ url: `${origin}/`, find: "<button>", replace: "<button>Sluiten" });
  const { runDir, page } = await open(tried, "/oud");
  assert.equal(await page.locator("button").textContent(), "");
  assert.match(editsNotMade(runDir, tried).join(), /niet opgevraagd/);
});

test("the site is asked for the same things with and without the change", async () => {
  asked.length = 0;
  await open(null, "/");
  const without = asked.splice(0).filter((line) => !line.includes("favicon"));
  await open(change({ url: `${origin}/*`, find: "<button>", replace: "<button>Sluiten" }), "/");
  assert.deepEqual(asked.filter((line) => !line.includes("favicon")), without);
});

test("a page in another encoding is left as it is, and the edit counts as not made", async () => {
  const tried = change({ url: `${origin}/latin.html`, find: "x", replace: "y" });
  const { runDir, page } = await open(tried, "/latin.html");
  assert.equal(await page.locator("p").textContent(), "café x");
  assert.equal(editsNotMade(runDir, tried).length, 1);
});
