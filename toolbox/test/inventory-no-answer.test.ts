import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { inventory, unansweredPagesNl, type Inventory } from "../src/commands/inventory.ts";
import { tempDir } from "./temp-dir.ts";

/** A site that breaks off connections on purpose: all of them for a while, or those of one page for good. */
const html = (title: string, links: string[]): string =>
  `<!doctype html><html lang="nl"><head><title>${title}</title></head><body><main><h1>${title}</h1><ul>${links.map((href) => `<li><a href="${href}">${href}</a></li>`).join("")}</ul></main></body></html>`;
const PAGES: Record<string, string> = {
  "/": html("Start", ["/a", "/b", "/c"]),
  "/a": html("A", ["/"]),
  "/b": html("B", ["/d"]),
  "/c": html("C", ["/"]),
  "/d": html("D", ["/"]),
};

let server: Server;
let origin: string;
let scratch: string;
const asked: string[] = [];
let refuses: (path: string) => boolean = () => false;

before(async () => {
  scratch = tempDir("loep-inventory-no-answer-");
  server = createServer((request, response) => {
    const path = new URL(request.url!, "http://x").pathname;
    if (refuses(path)) return void request.socket.destroy();
    asked.push(path);
    const found = PAGES[path];
    response.writeHead(found ? 200 : 404, { "content-type": "text/html; charset=utf-8" });
    response.end(found ?? html("Niet gevonden", ["/"]));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(async () => {
  await new Promise<void>((resolve) => void server.close(() => resolve()));
  rmSync(scratch, { recursive: true, force: true });
});
beforeEach(() => {
  asked.length = 0;
  refuses = () => false;
});

const walk = (name: string): Promise<Inventory> => inventory({ baseUrl: `${origin}/`, out: join(scratch, name), maxPages: 40, noAnswer: { waitsMs: [50, 100], spacingMs: 0 } });
const paths = (found: Inventory): string[] => found.pages.map((page) => new URL(page.url).pathname).filter((path) => path in PAGES).sort();
const failed = (found: Inventory): string[] => found.skipped.filter((entry) => entry.reason.startsWith("failed to load")).map((entry) => new URL(entry.url).pathname).sort();

test("a page the site refuses for a while is asked for again in the same inventory, and so is what it links to", async () => {
  const refused = new Map<string, number>();
  refuses = (path) => {
    // Chromium asks once more itself when a connection breaks off, so one refusal is not enough to make a navigation fail.
    if (!["/a", "/b"].includes(path)) return false;
    refused.set(path, (refused.get(path) ?? 0) + 1);
    return refused.get(path)! <= 3;
  };
  const found = await walk("for-a-while");
  assert.deepEqual(paths(found), ["/", "/a", "/b", "/c", "/d"]);
  assert.deepEqual(failed(found), []);
  assert.equal(unansweredPagesNl(found), null);
});

test("an inventory that misses pages says so, and a second call with the same options asks only for those", async () => {
  let down = false;
  refuses = (path) => (down ||= path === "/b");
  const first = await walk("down");
  assert.ok(failed(first).includes("/b"));
  assert.match(unansweredPagesNl(first)!, /\/b/);
  assert.match(unansweredPagesNl(first)!, /hetzelfde commando/);

  const had = paths(first);
  asked.length = 0;
  refuses = () => false;
  const second = await walk("down");
  assert.deepEqual(paths(second), ["/", "/a", "/b", "/c", "/d"]);
  assert.deepEqual(failed(second), []);
  assert.equal(unansweredPagesNl(second), null);
  for (const path of had) assert.equal(asked.filter((entry) => entry === path && path !== "/").length, 0, `${path} was already there`);

  asked.length = 0;
  await walk("down");
  assert.deepEqual(asked, [], "a complete inventory asks nothing");
});

test("a site that answered nothing at all is walked from the start by a second call", async () => {
  refuses = () => true;
  const first = await walk("nothing");
  assert.equal(paths(first).length, 0);
  assert.notEqual(unansweredPagesNl(first), null);
  refuses = () => false;
  const second = await walk("nothing");
  assert.deepEqual(paths(second), ["/", "/a", "/b", "/c", "/d"]);
  assert.ok(asked.includes("/sitemap.xml"), "the sitemap that could not be read is asked for again");
});

test("a page that never answers while the rest of the site does stops the first call only", async () => {
  refuses = (path) => path === "/c";
  const first = await walk("one-dead");
  assert.deepEqual(failed(first), ["/c"]);
  assert.match(unansweredPagesNl(first)!, /\/c/);
  const second = await walk("one-dead");
  assert.deepEqual(failed(second), ["/c"], "it stays in the inventory as not loaded, for the gate and the report");
  assert.equal(unansweredPagesNl(second), null);
});

test("the command ends with an error when pages are missing, with the inventory written", async () => {
  // A port nothing listens on any more: every page of the site is refused.
  const gone = createServer();
  await new Promise<void>((resolve) => gone.listen(0, "127.0.0.1", resolve));
  const { port } = gone.address() as { port: number };
  await new Promise<void>((resolve) => void gone.close(() => resolve()));
  const out = join(scratch, "command");
  const ended = spawnSync(process.execPath, ["src/cli.ts", "audit", "inventory", `http://127.0.0.1:${port}/`, "--out", out], { encoding: "utf8" });
  assert.notEqual(ended.status, 0);
  assert.match(ended.stderr, /geen antwoord/);
  assert.ok(existsSync(join(out, "inventory.json")));
  assert.ok((JSON.parse(readFileSync(join(out, "inventory.json"), "utf8")) as Inventory).skipped.length > 0);
});
