import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { delineationDifferenceNl, inventory, nextAddress, noteVisited, PROGRESS_FILE, type Inventory, type InventoryDelineation } from "../src/commands/inventory.ts";

const delineation = (over: Partial<InventoryDelineation> = {}): InventoryDelineation => ({ baseUrl: "https://example.test/", origins: ["https://example.test"], maxPages: 40, fixedUrls: null, excludePaths: [], navigationDelayMs: null, loggedIn: false, ...over });

test("a second call only goes on where an earlier one stopped when the delineation is the same (#775)", () => {
  assert.equal(delineationDifferenceNl(delineation(), delineation()), null);
  assert.equal(delineationDifferenceNl(delineation(), delineation({ baseUrl: "https://example.test/nieuws/" })), "het startadres");
  assert.equal(delineationDifferenceNl(delineation(), delineation({ origins: ["https://example.test", "https://docs.example.test"] })), "--also-origin");
  assert.equal(delineationDifferenceNl(delineation(), delineation({ maxPages: 400 })), "--max-pages");
  assert.equal(delineationDifferenceNl(delineation(), delineation({ navigationDelayMs: 5000 })), "--navigation-delay");
  assert.equal(delineationDifferenceNl(delineation(), delineation({ excludePaths: ["https://example.test/nieuws"] })), "--exclude-path");
  assert.equal(delineationDifferenceNl(delineation(), delineation({ fixedUrls: ["https://example.test/a"] })), "--urls");
  assert.equal(delineationDifferenceNl(delineation(), delineation({ chosenUrls: ["https://example.test/a"] })), "--chosen");
  // The progress of an inventory from before --chosen has no such field: nothing was chosen then.
  assert.equal(delineationDifferenceNl(delineation(), delineation({ chosenUrls: null })), null);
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

/** A second site, in the shape that makes an inventory's order depend on more than its pages: years beside numbers that are no year. */
const NUMBERED: Record<string, string[]> = {
  "/": ["/a", "/groep"],
  "/a": ["/a/2024", "/a/2025", "/a/x", "/groep"],
  "/groep": ["/groep/2024", "/groep/2025", "/groep/onderdeel", "/groep/1630"],
};
/** Where the walk of the numbered site skips an address, as a document or a failed load does: it is a candidate and marks nothing as visited. */
const NUMBERED_SKIPPED = new Set(["/groep/1630"]);


let server: Server;
let origin: string;
/** A site with a part under an excluded path, for the call that must ask nothing the second time. */
let privateServer: Server;
let privateOrigin: string;
let scratch: string;
const asked = [] as string[];
const PRIVATE_PAGES: Record<string, string> = {
  "/": html("Start", ["/prive/geheim", "/a", "/bestand.pdf"]),
  "/a": html("A", []),
  "/prive/geheim": html("Geheim", []),
  "/bestand.pdf": "%PDF-1.4",
};
const serve = async (pages: Record<string, string>): Promise<{ server: Server; origin: string }> => {
  let at = "";
  const started = createServer((request, response) => {
    const path = new URL(request.url!, "http://x").pathname;
    asked.push(path);
    if (path === "/sitemap.xml") {
      response.writeHead(200, { "content-type": "application/xml" });
      response.end(`<?xml version="1.0"?><urlset>${Object.keys(pages).map((key) => `<url><loc>${at}${key}</loc></url>`).join("")}</urlset>`);
    } else if (pages[path]) {
      response.writeHead(200, { "content-type": path.endsWith(".pdf") ? "application/pdf" : "text/html; charset=utf-8" });
      response.end(pages[path]);
    } else {
      response.writeHead(404, { "content-type": "text/html; charset=utf-8" });
      response.end(html("Niet gevonden", ["/"]));
    }
  });
  await new Promise<void>((resolve) => started.listen(0, "127.0.0.1", resolve));
  at = `http://127.0.0.1:${(started.address() as { port: number }).port}`;
  return { server: started, origin: at };
};
before(async () => {
  scratch = mkdtempSync(join(tmpdir(), "loep-inventory-resume-"));
  asked.length = 0;
  ({ server, origin } = await serve(PAGES));
  ({ server: privateServer, origin: privateOrigin } = await serve(PRIVATE_PAGES));
});
after(async () => {
  for (const started of [server, privateServer]) await new Promise<void>((resolve) => void started.close(() => resolve()));
  rmSync(scratch, { recursive: true, force: true });
});

/** Run the inventory and collect what it says on stderr: the lines a person sees while it walks. */
async function walk(out: string, over: { maxPages?: number; navigationDelayMs?: number; at?: string; excludePaths?: string[] } = {}): Promise<{ found: Inventory; said: string }> {
  const said: string[] = [];
  const write = process.stderr.write;
  process.stderr.write = ((chunk: string) => (said.push(String(chunk)), true)) as typeof process.stderr.write;
  asked.length = 0;
  try {
    const found = await inventory({
      baseUrl: `${over.at ?? origin}/`,
      out,
      maxPages: over.maxPages ?? 40,
      ...(over.navigationDelayMs !== undefined ? { navigationDelayMs: over.navigationDelayMs } : {}),
      ...(over.excludePaths !== undefined ? { excludePaths: over.excludePaths } : {}),
    });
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
  const left = JSON.parse(readFileSync(progressPath, "utf8")) as { pages: { url: string }[]; visited?: [string, number][] };
  assert.ok(Array.isArray(left.visited) && left.visited.length > 0, "the file holds the counts the walk orders by, which the pages alone do not give");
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
  assert.doesNotMatch(third.said, /overgenomen/, "and it does not claim to take over pages it then does not walk");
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

const NUMBERED_ORIGINS = ["https://example.test"];
const numberedAt = (path: string): string => `${NUMBERED_ORIGINS[0]}${path}`;

/** Walk the numbered site as the inventory does: the next address from the open set, leaving its counts behind. */
function numberedRun(visited: Map<string, number>, open: Set<string>, length: number): { order: string[]; visited: Map<string, number>; open: Set<string> } {
  const order: string[] = [];
  while (order.length < length) {
    const next = nextAddress(open, visited, NUMBERED_ORIGINS);
    if (next === undefined) break;
    open.delete(next);
    order.push(next);
    // A skipped address is a candidate that marks nothing as visited, as a document or a failed load is.
    if (NUMBERED_SKIPPED.has(new URL(next).pathname)) continue;
    noteVisited(visited, next, NUMBERED_ORIGINS);
    for (const href of NUMBERED[new URL(next).pathname] ?? []) open.add(numberedAt(href));
  }
  return { order, visited, open };
}

test("a walk that goes on after an interruption orders the same pages as one that was never cut off (#775)", () => {
  const whole = numberedRun(new Map(), new Set([numberedAt("/")]), 20).order;
  assert.ok(whole.length >= 8, "the numbered site has enough pages to cut the walk in two");
  const cut = 5;
  const before = numberedRun(new Map(), new Set([numberedAt("/")]), cut);
  // What the file holds at the cut: the counts as they were, with the places where a number is no year.
  const resumed = numberedRun(new Map(before.visited), new Set(before.open), whole.length - cut).order;
  assert.deepEqual([...before.order, ...resumed], whole, "the walk goes on where it would have gone without the interruption");

  // Counts rebuilt from the pages alone lose what a candidate that was never visited marked, and order otherwise.
  const rebuilt = new Map<string, number>();
  for (const url of before.order) noteVisited(rebuilt, url, NUMBERED_ORIGINS);
  const after = numberedRun(rebuilt, new Set(before.open), whole.length - cut).order;
  assert.notDeepEqual([...before.order, ...after], whole, "a walk without the counts of the file would visit other pages, which is why they are in the file");
});

test("a finished inventory with addresses below an excluded path asks the site nothing on a second call (#775)", async (context) => {
  const out = join(scratch, "excluded");
  let first: { found: Inventory; said: string };
  try {
    first = await walk(out, { at: privateOrigin, excludePaths: ["/prive"] });
  } catch (error) {
    if (/Executable doesn't exist|browserType.launch/.test((error as Error).message)) return context.skip("no browser available");
    throw error;
  }
  assert.equal(first.found.pages.length, 3, "the two pages of the site and the page for a missing address");
  assert.deepEqual(first.found.excludedPaths, [{ path: `${privateOrigin}/prive`, found: 1 }]);
  assert.equal(first.found.documents?.length, 1, "the document a page offers");

  const second = await walk(out, { at: privateOrigin, excludePaths: ["/prive"] });
  assert.deepEqual([...asked], [], "the address below the excluded path counts as done, so the walk asks nothing again, also not for the document");
  assert.match(second.said, /alle pagina's van deze inventaris stonden er al; er is niets opnieuw opgevraagd/);
  assert.equal(second.found.pages.length, first.found.pages.length);
});

test("an inventory.json of an earlier run does not answer a call that was interrupted (#775)", async (context) => {
  const out = join(scratch, "stale");
  let whole: { found: Inventory; said: string };
  try {
    whole = await walk(out);
  } catch (error) {
    if (/Executable doesn't exist|browserType.launch/.test((error as Error).message)) return context.skip("no browser available");
    throw error;
  }
  const earlierInventory = readFileSync(join(out, "inventory.json"), "utf8");
  const withThree = await walk(out, { maxPages: 3 });
  assert.equal(withThree.found.pages.length, 3);
  // The window a crash leaves: the inventory of the run before is still in the map, and the file says the new walk is not finished.
  writeFileSync(join(out, "inventory.json"), earlierInventory);
  const progressPath = join(out, PROGRESS_FILE);
  const left = JSON.parse(readFileSync(progressPath, "utf8")) as { finished: boolean };
  left.finished = false;
  writeFileSync(progressPath, JSON.stringify(left));

  const third = await walk(out, { maxPages: 3 });
  assert.doesNotMatch(third.said, /stonden er al/, "an inventory that no finished run wrote is not the answer");
  assert.equal(third.found.pages.length, 3, "the walk of three pages answers, not the ten of the run before");
});

test("a list is the population and a chosen page is visited first and marked as chosen (#898)", async () => {
  // A walk with a limit of two still takes the chosen page, which the start page does not link to.
  const walked = await inventory({ baseUrl: `${origin}/`, out: join(scratch, "chosen-walk"), maxPages: 2, chosenUrls: [`${origin}/c`] });
  const chosen = walked.pages.find((page) => page.url === `${origin}/c`);
  assert.ok(chosen?.foundVia.includes("chosen"), "the chosen page is in the inventory, marked as chosen");
  // With a list nothing outside it is visited, a chosen page belongs to it, and no page is marked as the sample itself.
  const listed = await inventory({ baseUrl: `${origin}/`, out: join(scratch, "chosen-list"), maxPages: 10, fixedUrls: [`${origin}/a`, `${origin}/b`], chosenUrls: [`${origin}/c`] });
  assert.deepEqual(listed.pages.map((page) => page.url).sort(), [`${origin}/a`, `${origin}/b`, `${origin}/c`]);
  assert.ok(listed.pages.every((page) => page.foundVia.includes("url-list") && !page.foundVia.includes("fixed-list")));
  assert.deepEqual(listed.pages.filter((page) => page.foundVia.includes("chosen")).map((page) => page.url), [`${origin}/c`]);
  // A chosen page outside the site is a mistake in the file.
  await assert.rejects(inventory({ baseUrl: `${origin}/`, out: join(scratch, "chosen-outside"), maxPages: 2, chosenUrls: ["https://elders.example.test/x"] }), /--chosen: https:\/\/elders\.example\.test\/x hoort niet bij de site/);
});
