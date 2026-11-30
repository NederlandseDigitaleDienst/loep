import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { delineationDifferenceNl, inventory, PROGRESS_FILE, type Inventory, type InventoryDelineation } from "../src/commands/inventory.ts";

const delineation = (over: Partial<InventoryDelineation> = {}): InventoryDelineation => ({ baseUrl: "https://example.test/", origins: ["https://example.test"], maxPages: 40, fixedUrls: null, excludePaths: [], navigationDelayMs: null, loggedIn: false, ...over });

test("a second call only goes on where an earlier one stopped when the delineation is the same (#775)", () => {
  assert.equal(delineationDifferenceNl(delineation(), delineation()), null);
  assert.equal(delineationDifferenceNl(delineation(), delineation({ baseUrl: "https://example.test/nieuws/" })), "het startadres");
  assert.equal(delineationDifferenceNl(delineation(), delineation({ origins: ["https://example.test", "https://docs.example.test"] })), "--also-origin");
  assert.equal(delineationDifferenceNl(delineation(), delineation({ maxPages: 400 })), "--max-pages");
  assert.equal(delineationDifferenceNl(delineation(), delineation({ navigationDelayMs: 5000 })), "--navigation-delay");
  assert.equal(delineationDifferenceNl(delineation(), delineation({ excludePaths: ["https://example.test/nieuws"] })), "--exclude-path");
  assert.equal(delineationDifferenceNl(delineation(), delineation({ fixedUrls: ["https://example.test/a"] })), "--urls");
  assert.equal(delineationDifferenceNl(delineation(), delineation({ loggedIn: true })), "de inlogsessie van de run");
});

const html = (title: string, links: string[]): string =>
  `<!doctype html><html lang="nl"><head><title>${title}</title></head><body><main><h1>${title}</h1><ul>${links.map((href) => `<li><a href="${href}">${href}</a></li>`).join("")}</ul></main></body></html>`;

const PAGES: Record<string, string> = {
  "/": html("Start", ["/a", "/b"]),
  "/a": html("A", ["/", "/c"]),
  "/b": html("B", ["/"]),
  "/c": html("C", ["/a"]),
};

let server: Server;
let origin: string;
let scratch: string;
const asked = [] as string[];
before(async () => {
  scratch = mkdtempSync(join(tmpdir(), "loep-inventory-resume-"));
  asked.length = 0;
  server = createServer((request, response) => {
    const path = new URL(request.url!, "http://x").pathname;
    asked.push(path);
    if (path === "/sitemap.xml") {
      response.writeHead(200, { "content-type": "application/xml" });
      response.end(`<?xml version="1.0"?><urlset>${Object.keys(PAGES).map((key) => `<url><loc>${origin}${key}</loc></url>`).join("")}</urlset>`);
    } else if (PAGES[path]) {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(PAGES[path]);
    } else {
      response.writeHead(404, { "content-type": "text/html; charset=utf-8" });
      response.end(html("Niet gevonden", ["/"]));
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(async () => {
  await new Promise<void>((resolve) => void server.close(() => resolve()));
  rmSync(scratch, { recursive: true, force: true });
});

/** Run the inventory and collect what it says on stderr: the lines a person sees while it walks. */
async function walk(out: string, over: { maxPages?: number; navigationDelayMs?: number } = {}): Promise<{ found: Inventory; said: string }> {
  const said: string[] = [];
  const write = process.stderr.write;
  process.stderr.write = ((chunk: string) => (said.push(String(chunk)), true)) as typeof process.stderr.write;
  asked.length = 0;
  try {
    const found = await inventory({ baseUrl: `${origin}/`, out, maxPages: over.maxPages ?? 40, ...(over.navigationDelayMs !== undefined ? { navigationDelayMs: over.navigationDelayMs } : {}) });
    return { found, said: said.join("") };
  } finally {
    process.stderr.write = write;
  }
}

const paths = (urls: string[]): string[] => [...new Set(urls)].sort();

test("an interrupted inventory goes on where it stopped, and a second call asks the site nothing (#775)", async (context) => {
  const out = join(scratch, "interrupted");
  let first: { found: Inventory; said: string };
  try {
    first = await walk(out);
  } catch (error) {
    if (/Executable doesn't exist|browserType.launch/.test((error as Error).message)) return context.skip("no browser available");
    throw error;
  }
  assert.equal(first.found.pages.length, 5, "the four pages of the site and the page for a missing address");
  assert.ok(first.found.pages.some((page) => page.url === `${origin}/c`));

  // What an interruption leaves: the file says how far the walk came, without the pages it had not done.
  const progressPath = join(out, PROGRESS_FILE);
  const left = JSON.parse(readFileSync(progressPath, "utf8")) as { pages: { url: string }[] };
  assert.ok(left.pages.length >= 3, "the file holds the pages the walk did");
  const dropped = left.pages.slice(-2).map((page) => new URL(page.url).pathname);
  left.pages = left.pages.slice(0, -2);
  const kept = left.pages.length;
  writeFileSync(progressPath, JSON.stringify(left));

  const second = await walk(out);
  assert.deepEqual(paths(asked), dropped.sort(), "only the pages the file did not have are asked again, and the sitemap is not read twice");
  assert.ok(!asked.includes("/sitemap.xml"), "the sitemap of the earlier call is kept");
  assert.match(second.said, new RegExp(`${kept} pagina's uit de vorige aanroep overgenomen; het gaat verder met de wachtrij`), "the walk says how many it took over");
  assert.equal(second.found.pages.length, first.found.pages.length, "the inventory is complete again");
  assert.deepEqual(second.found.pages.map((page) => page.url).sort(), first.found.pages.map((page) => page.url).sort());

  const third = await walk(out);
  assert.deepEqual([...asked], [], "a call on a complete inventory asks the site nothing");
  assert.match(third.said, /alle pagina's van deze inventaris stonden er al; er is niets opnieuw opgevraagd/);
  assert.deepEqual(third.found.pages.map((page) => page.url).sort(), second.found.pages.map((page) => page.url).sort());

  const other = await walk(out, { maxPages: 3 });
  assert.match(other.said, /de afbakening van deze map is anders dan bij de vorige aanroep \(--max-pages\); de pagina's die er al staan tellen niet mee/);
  assert.ok(asked.includes("/"), "another limit is another inventory, which starts at the start address again");
  assert.equal(other.found.pages.length, 3);

  // The pace the run was given is part of the delineation too: another pace is another inventory.
  const paced = await walk(join(scratch, "paced"), { navigationDelayMs: 0 });
  assert.equal(paced.found.pages.length, 5);
  const pacedAgain = await walk(join(scratch, "paced"), { navigationDelayMs: 1000 });
  assert.match(pacedAgain.said, /\(--navigation-delay\)/);
  assert.ok(asked.includes("/"));
});
