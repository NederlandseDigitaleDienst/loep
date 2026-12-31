import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser } from "playwright";
import { PICTURES_AFTER_429, PICTURES_AT_ONCE, PictureQueue, PLACE_MS } from "../src/browser/pictures.ts";
import { launchBrowser, loadPage, newContext } from "../src/browser/session.ts";
import { runBlockade, setRunBlockade } from "../src/session/blockade.ts";
import { tempDir } from "./temp-dir.ts";

/*
 * The pictures of a page wait for their turn (pictures.ts), and none of them may be missing from what is measured:
 * after `loadPage` every picture is there, also when that took longer than a page normally gets to become quiet.
 */

/** More than fit in the ten seconds a page gets, at the pace after a 429. */
const PHOTOS = 230;
const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
let server: Server;
let origin: string;
let run: string;
let browser: Browser;
let asked: { path: string; at: number }[] = [];
let refuse: string | null = null;

before(async () => {
  server = createServer((request, response) => {
    const path = request.url ?? "/";
    if (path.startsWith("/foto")) {
      asked.push({ path, at: performance.now() });
      if (path === refuse) {
        refuse = null;
        return void response.writeHead(429, { "retry-after": "1" }).end();
      }
      return void setTimeout(() => response.writeHead(200, { "content-type": "image/png" }).end(PIXEL), 30);
    }
    if (path !== "/" && path !== "/later") return void response.writeHead(404).end();
    const photos = Array.from({ length: PHOTOS }, (_, index) => `<img src="/foto/${String(index)}.png" alt="Foto ${String(index)}" width="20" height="20">`).join("");
    // As a page that fetches its list after the load: then only the wait for a quiet network covers them.
    const body = path === "/" ? photos : `<script>addEventListener("load", () => setTimeout(() => document.body.insertAdjacentHTML("beforeend", ${JSON.stringify(photos)}), 50));</script>`;
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(`<!doctype html><html lang="nl"><title>Foto's</title><body><h1>Foto's</h1>${body}</body></html>`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  run = tempDir("loep-pictures-");
  writeFileSync(join(run, "inventory.json"), JSON.stringify({ baseUrl: `${origin}/`, origin, pages: [] }));
  browser = await launchBrowser();
});

after(async () => {
  setRunBlockade(null);
  await browser.close();
  server.close();
  rmSync(run, { recursive: true, force: true });
});

/** Load the page as the sweep does, and say how many pictures are there. */
async function load(path: string): Promise<{ there: number; ms: number; settle: unknown }> {
  asked = [];
  const context = await newContext(browser, { writes: null });
  try {
    const page = await context.newPage();
    const began = performance.now();
    const { settle } = await loadPage(page, `${origin}${path}`);
    const ms = performance.now() - began;
    return { there: await page.evaluate(() => [...document.images].filter((image) => image.complete && image.naturalWidth > 0).length), ms, settle };
  } finally {
    await context.close();
  }
}

test("at most six at once to one origin, in order, and another origin does not wait", async () => {
  const queue = new PictureQueue();
  const went: string[] = [];
  const places: (() => void)[] = [];
  for (let index = 0; index < 10; index++) void queue.turn("a", () => false, () => false).then((leave) => (went.push(String(index)), places.push(leave)));
  void queue.turn("b", () => false, () => false).then(() => went.push("b"));
  await new Promise((done) => setTimeout(done, 20));
  assert.deepEqual(went, ["0", "1", "2", "3", "4", "5", "b"]);
  assert.equal(PICTURES_AT_ONCE, 6);
  places[2]!();
  places[2]!();
  await new Promise((done) => setTimeout(done, 20));
  assert.equal(went.at(-1), "6", "giving a place free twice lets one in");
  // One that never ends gives its place away.
  await new Promise((done) => setTimeout(done, PLACE_MS + 50));
  assert.equal(went.length, 11);
});

test("what is no longer asked of the site does not hold up the rest", async () => {
  const queue = new PictureQueue();
  let refused = false;
  let went = 0;
  const places: (() => void)[] = [];
  for (let index = 0; index < 50; index++) void queue.turn("a", () => refused, () => true).then((leave) => (went++, places.push(leave)));
  await new Promise((done) => setTimeout(done, 20));
  assert.ok(went < 5, String(went));
  refused = true;
  await new Promise((done) => setTimeout(done, 150));
  assert.equal(went, 50);
});

test("no picture is missing: without a 429, after one, and when one comes while the page loads", { timeout: 120_000 }, async () => {
  const before = await load("/");
  assert.equal(before.there, PHOTOS);
  assert.equal(asked.length, PHOTOS);

  setRunBlockade(run);
  refuse = "/foto/10.png";
  const during = await load("/");
  // The one the site refused is not asked again, as before; the others waited out the pause.
  assert.equal(during.there, PHOTOS - 1);
  assert.equal(new Set(asked.map(({ path }) => path)).size, PHOTOS);
  assert.equal(runBlockade()!.blockade.hadTooMany(origin), true);

  const later = await load("/later");
  assert.equal(later.there, PHOTOS);
  assert.ok(later.ms > 10_000, `this has to take longer than a page normally gets: ${String(later.ms)}`);
  assert.equal(later.settle, undefined, JSON.stringify(later.settle));
  const most = Math.max(...asked.map(({ at }) => asked.filter((other) => other.at >= at && other.at < at + 1000).length));
  assert.ok(most <= PICTURES_AFTER_429 + 2, `${String(most)} in one second`);
});
