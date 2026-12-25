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
import { guardContext, guardRedirectsByRoute, scopeForRun } from "../src/session/safety.ts";
import { tempDir } from "./temp-dir.ts";

let server: Server;
let other: Server;
let origin: string;
let browser: Browser;
const asked: string[] = [];

before(async () => {
  server = createServer((request, response) => {
    asked.push(`${request.method} ${request.url}`);
    if (request.url === "/oud") return void response.writeHead(302, { location: "/" }).end();
    if (request.url === "/weg.html") return void response.writeHead(404, { "content-type": "text/html; charset=utf-8" }).end("<h2>Niet gevonden</h2>");
    if (request.url === "/kader.html") return void response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(`<h2>Kader</h2><iframe src="http://localhost:${(other.address() as AddressInfo).port}/"></iframe>`);
    if (request.url === "/app.js") return void response.writeHead(200, { "content-type": "text/javascript", "content-encoding": "gzip" }).end(gzipSync('document.querySelector("button").dataset.label = document.querySelector("button").textContent;'));
    if (request.url === "/werk.html") return void response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end('<p></p><script>new Worker("/werk.js").onmessage = (event) => { document.querySelector("p").textContent = event.data; };</script>');
    if (request.url === "/werk.js") return void response.writeHead(200, { "content-type": "text/javascript" }).end('postMessage("oud");');
    if (request.url === "/latin.html") return void response.writeHead(200, { "content-type": "text/html; charset=iso-8859-1" }).end(Buffer.from("<p>caf\xe9 x</p>", "latin1"));
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", etag: '"1"' }).end('<!doctype html><title>Één</title><button></button><script src="/app.js"></script>');
  });
  other = createServer((_request, response) => void response.writeHead(200, { "content-type": "text/html" }).end("<p>van een ander</p>"));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  await new Promise<void>((done) => other.listen(0, "localhost", done));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
  for (const each of [server, other]) {
    each.closeAllConnections();
    each.close();
  }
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

test("the script of a worker gets the change too", async () => {
  const tried = change({ url: `${origin}/werk.js`, find: '"oud"', replace: '"nieuw"' });
  const { runDir, page } = await open(tried, "/werk.html");
  await page.getByText("nieuw").waitFor({ timeout: 10_000 });
  assert.deepEqual(editsNotMade(runDir, tried), []);
});

test("a change is made in an error page too, with the status it had", async () => {
  const tried = change({ url: `${origin}/weg.html`, find: "h2", replace: "h1" });
  // The tag is there twice, so nothing is changed; with its text it is there once.
  assert.match(editsNotMade((await open(tried, "/weg.html")).runDir, tried).join(), /2 keer/);
  const once = change({ url: `${origin}/weg.html`, find: "<h2>Niet gevonden</h2>", replace: "<h1>Niet gevonden</h1>" });
  const { runDir, page } = await open(once, "/weg.html");
  assert.equal(await page.locator("h1").textContent(), "Niet gevonden");
  assert.deepEqual(editsNotMade(runDir, once), []);
});

test("a changed page on a local address still gets the parts another local address serves", async () => {
  const { page } = await open(change({ url: `${origin}/kader.html`, find: "<h2>Kader</h2>", replace: "<h1>Kader</h1>" }), "/kader.html");
  assert.equal(await page.frameLocator("iframe").locator("p").textContent({ timeout: 5000 }), "van een ander");
});

test("the watch on redirects of WebKit and Firefox fetches the page itself, and gives it the change as well", async () => {
  const tried = change({ url: `${origin}/`, find: "<button>", replace: "<button>Sluiten" });
  const runDir = tempDir("loep-change-run-");
  writeFileSync(join(runDir, CHANGE_FILE), JSON.stringify(tried));
  const context = await newContext(browser, { writes: null, runDir });
  const scope = await scopeForRun(runDir, { scopeUrl: `${origin}/` });
  const guard = { blocked: [], outsideScopeLoaded: {} };
  await guardContext(context, scope, guard);
  await guardRedirectsByRoute(context, scope, guard);
  const page = await context.newPage();
  await page.goto(`${origin}/`);
  assert.equal(await page.locator("button").textContent(), "Sluiten");
  assert.deepEqual(editsNotMade(runDir, tried), []);
});
