import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { startFixture } from "../fixtures/serve.ts";
import { addressLevels, inventory, linksToFollow, nextAddress, noteVisited, pageLimitNl, pageLimitReason, readsOutsideRunNl, readsOutsideRunOfRunNl, type Inventory } from "../src/commands/inventory.ts";
import { buildSample } from "../src/commands/sample.ts";
import { EDITOR_LOGIN_REASON, ELSEWHERE_LOGIN_REASON, leftOutNl } from "../src/lib/left-out.ts";
import { omittedByPageLimit } from "../src/lib/documents.ts";
import { tempDir } from "./temp-dir.ts";

/** Visit every candidate in the order `inventory` would, when all are known from the start. */
function visitOrder(urls: string[], limit: number): string[] {
  const visited = new Map<string, number>();
  const open = new Set(urls);
  const order: string[] = [];
  while (order.length < limit) {
    const next = nextAddress(open, visited);
    if (next === undefined) break;
    open.delete(next);
    noteVisited(visited, next);
    order.push(next);
  }
  return order;
}

const site = "https://example.test";

test("a query is one level below the path it belongs to", () => {
  assert.deepEqual(addressLevels(`${site}/`), []);
  assert.deepEqual(addressLevels(`${site}/blog/`), ["blog"]);
  assert.deepEqual(addressLevels(`${site}/blog/tag/a?page=2`), ["blog", "tag", "a", "?page=2"]);
});

test("an archive by year is visited from its newest year, and other parts in the order of the alphabet (#479)", () => {
  const years = Array.from({ length: 30 }, (_, index) => 1988 + index);
  const archive = years.flatMap((year) => [`${site}/documenten/${year}/01/besluit-a`, `${site}/documenten/${year}/02/besluit-b`]);
  const order = visitOrder([`${site}/`, ...archive, `${site}/documenten/instructies`, `${site}/documenten/vraag-en-antwoord`], 8);
  const visitedYears = order.map((url) => url.match(/\/documenten\/(\d{4})\//)?.[1]).filter(Boolean);
  assert.deepEqual(visitedYears, ["2017", "2016", "2015", "2014", "2013"], "one page per year, the newest year first");
  assert.ok(order.includes(`${site}/documenten/instructies`) && order.includes(`${site}/documenten/vraag-en-antwoord`), "a part without a year keeps its turn");
  // A slug that starts with a date counts as its year; a number that is no year does not.
  assert.equal(nextAddress([`${site}/nieuws/2019-03-01-a`, `${site}/nieuws/2024-11-05-b`], new Map()), `${site}/nieuws/2024-11-05-b`);
  assert.equal(nextAddress([`${site}/lijst/page/2`, `${site}/lijst/page/10`], new Map()), `${site}/lijst/page/10`);
  assert.equal(nextAddress([`${site}/a/20245`, `${site}/a/20231`], new Map()), `${site}/a/20231`);
});

test("the order takes turns between the parts of the site, and a part full of tags waits within its part", () => {
  const blog = [`${site}/blog/`, `${site}/blog/eerste`, `${site}/blog/tweede`, ...Array.from({ length: 20 }, (_, index) => `${site}/blog/tag/t${index}`), ...Array.from({ length: 20 }, (_, index) => `${site}/blog/tag/t1/page/${index + 2}`)];
  const knowledge = ["a", "b", "c"].flatMap((theme) => [`${site}/kennisbank/${theme}/`, ...Array.from({ length: 5 }, (_, index) => `${site}/kennisbank/${theme}/artikel-${index}`)]);
  const order = visitOrder([`${site}/`, `${site}/contact`, ...blog, ...knowledge], 13);
  assert.equal(order[0], `${site}/`, "the start, with no path, goes first");
  const inPart = (prefix: string): string[] => order.filter((url) => url.startsWith(`${site}${prefix}`));
  assert.equal(inPart("/contact").length, 1);
  assert.equal(inPart("/blog/").length, 5, "the blog gets its share and no more");
  assert.equal(inPart("/kennisbank/").length, 6, "the knowledge base, later in the alphabet, gets its share too");
  assert.deepEqual(inPart("/blog/").slice(0, 3), [`${site}/blog/`, `${site}/blog/eerste`, `${site}/blog/tweede`], "within the blog, the posts go before the tags");
  assert.ok(!order.some((url) => url.includes("/page/")), "no page of a list while there are other pages to see");
  assert.deepEqual(inPart("/kennisbank/").map((url) => url.split("/")[4]).sort(), ["a", "a", "b", "b", "c", "c"], "each theme of the knowledge base comes in");
  assert.deepEqual(visitOrder([...knowledge].reverse(), 99), visitOrder(knowledge, 99), "the order does not depend on the order in which addresses were found");
});

test("pages that differ only in a number are one kind, so a kind one level deeper gets its share of the limit (#620)", () => {
  const groups = Array.from({ length: 300 }, (_, index) => `${site}/groep/${1000 + index}`);
  const parts = groups.flatMap((group) => [1, 2, 3].map((part) => `${group}/onderdeel/${part}`));
  const compare = Array.from({ length: 50 }, (_, index) => `${site}/groep/vergelijk/${index}`);
  const download = Array.from({ length: 50 }, (_, index) => `${site}/groep/download/${index}`);
  const search = Array.from({ length: 300 }, (_, index) => `${site}/zoek?page=${index + 1}`);
  const order = visitOrder([`${site}/`, `${site}/zoek`, ...groups, ...parts, ...compare, ...download, ...search], 200);
  const count = (pattern: RegExp): number => order.filter((url) => pattern.test(new URL(url).pathname)).length;
  assert.ok(count(/^\/groep\/\d+\/onderdeel\/\d+$/) >= 10, "the pages one level below a group come in");
  assert.ok(count(/^\/groep\/vergelijk\/\d+$/) >= 10, "the comparisons come in");
  assert.ok(count(/^\/groep\/download\/\d+$/) >= 10, "the downloads come in");
  assert.ok(count(/^\/groep\/\d+$/) >= 10, "the groups themselves still come in");
  // Ids that run through the years (`/groep/2005`) are numbers like their neighbors, not years of an archive.
  const throughYears = Array.from({ length: 300 }, (_, index) => `${site}/groep/${1900 + index}`);
  const deeper = visitOrder([`${site}/`, ...throughYears, ...throughYears.map((group) => `${group}/onderdeel/1`)], 100);
  assert.ok(deeper.filter((url) => url.includes("/onderdeel/")).length >= 10, "the pages below a group whose id looks like a year come in");
  // A uuid or a long hash identifies a page as a number does; a year keeps its own turn (#479).
  const visited = new Map<string, number>();
  noteVisited(visited, `${site}/zaak/3f2c1a9e-8b7d-4c6e-9a1b-2d3e4f5a6b7c`);
  assert.equal(nextAddress([`${site}/zaak/0b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e`, `${site}/zaak/3f2c1a9e-8b7d-4c6e-9a1b-2d3e4f5a6b7c/stukken`], visited), `${site}/zaak/3f2c1a9e-8b7d-4c6e-9a1b-2d3e4f5a6b7c/stukken`);
});

test("the warning about the limit names per part what was visited and what was left out", () => {
  const page = (path: string): Inventory["pages"][number] => ({ url: `${site}${path}`, slug: path, status: 200, title: "", lang: "nl", templateHash: "", contentHash: "", foundVia: ["link"], counts: {} });
  const found = {
    origin: site,
    notFoundProbe: `${site}/bestaat-niet`,
    pages: [page("/"), page("/bestaat-niet"), page("/blog/"), page("/blog/tag/a"), page("/kennisbank/"), page("/kennisbank/a/")],
    skipped: [
      ...["/blog/tag/b", "/blog/tag/c", "/blog/tag/d", "/kennisbank/a/x"].map((path) => ({ url: `${site}${path}`, reason: pageLimitReason(6) })),
      { url: `${site}/plaatje.png`, reason: "not an HTML page" },
    ],
  };
  const said = pageLimitNl(found, 6)!;
  assert.match(said, /^LET OP: de grens van 6 pagina's \(--max-pages\) is bereikt\. 4 gevonden pagina's zijn niet bezocht/);
  assert.match(said, /\n  \/blog +2 bezocht, +3 weggelaten\n/);
  assert.match(said, /\n  \/kennisbank +2 bezocht, +1 weggelaten\n/);
  assert.match(said, /\n  \/ +1 bezocht, +0 weggelaten\n/);
  assert.ok(!said.includes("bestaat-niet"), "the probe for a missing page is not a part of the site");
  assert.match(said, /hogere --max-pages of met --urls\.$/);
  assert.equal(pageLimitNl({ ...found, skipped: found.skipped.slice(4) }, 6), null, "without the limit there is nothing to say");
  // No document on the visited pages, with pages left out: the documents may be on those (#479).
  const none = { onSite: 0, byKind: {}, elsewhere: 0, elsewhereByKind: {} };
  assert.match(pageLimitNl({ ...found, documentTotals: none }, 6)!, /\nOp de bezochte pagina's staat geen enkel document\. Onder de weggelaten pagina's kunnen er wel staan/);
  assert.ok(!pageLimitNl({ ...found, documentTotals: { ...none, onSite: 2 } }, 6)!.includes("geen enkel document"));
  assert.ok(!said.includes("geen enkel document"), "an inventory that did not count documents says nothing about them");

  assert.equal(omittedByPageLimit(found.skipped), 4, "the report counts what the limit left out by the same reason");
  const many = { ...found, skipped: Array.from({ length: 15 }, (_, index) => ({ url: `${site}/deel-${String(index).padStart(2, "0")}/pagina`, reason: pageLimitReason(6) })) };
  assert.match(pageLimitNl(many, 6)!, /\n  en 6 andere gedeelten: samen 0 bezocht, 6 weggelaten\n/, "beyond twelve parts the rest is summed up");
});

// A site like the one that showed the problem: a blog first in the alphabet, full of tag pages and their pages, and a knowledge base after it.
const POSTS = 4;
const TAGS = 10;
const TAG_PAGES = 4;
const THEMES = ["thema-a", "thema-b", "thema-c"];
const ARTICLES = 6;

function html(title: string, links: string[]): string {
  return `<!doctype html><html lang="nl"><head><title>${title}</title></head><body><main><h1>${title}</h1><ul>${links.map((href) => `<li><a href="${href}">${href}</a></li>`).join("")}</ul></main></body></html>`;
}

const tagLinks = Array.from({ length: TAGS }, (_, index) => `/blog/tag/t${index}`);
const PAGES: Record<string, string> = {
  "/": html("Start", ["/blog/", "/kennisbank/", "/contact"]),
  "/contact": html("Contact", ["/"]),
  "/blog/": html("Blog", Array.from({ length: POSTS }, (_, index) => `/blog/bericht-${index}`)),
  "/kennisbank/": html("Kennisbank", THEMES.map((theme) => `/kennisbank/${theme}/`)),
};
for (let index = 0; index < POSTS; index++) PAGES[`/blog/bericht-${index}`] = html(`Bericht ${index}`, tagLinks);
for (const tag of tagLinks) {
  PAGES[tag] = html(tag, [...Array.from({ length: TAG_PAGES }, (_, index) => `${tag}/page/${index + 2}`), "/blog/bericht-0"]);
  for (let index = 0; index < TAG_PAGES; index++) PAGES[`${tag}/page/${index + 2}`] = html(`${tag} pagina ${index + 2}`, [tag]);
}
for (const theme of THEMES) {
  PAGES[`/kennisbank/${theme}/`] = html(theme, Array.from({ length: ARTICLES }, (_, index) => `/kennisbank/${theme}/artikel-${index}`));
  for (let index = 0; index < ARTICLES; index++) PAGES[`/kennisbank/${theme}/artikel-${index}`] = html(`Artikel ${index}`, [`/kennisbank/${theme}/`]);
}

let server: Server;
let origin: string;
let scratch: string;
before(async () => {
  scratch = tempDir("loep-inventory-");
  server = createServer((request, response) => {
    const path = new URL(request.url!, "http://x").pathname;
    if (path === "/sitemap.xml") {
      // The sitemap names the posts and the articles; tags and their pages are found only by links.
      const named = Object.keys(PAGES).filter((key) => !key.includes("/tag/"));
      response.writeHead(200, { "content-type": "application/xml" });
      response.end(`<?xml version="1.0"?><urlset>${named.map((key) => `<url><loc>${origin}${key}</loc></url>`).join("")}</urlset>`);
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

test("at the limit the inventory covers the site in its breadth and says per part what was left out", async (context) => {
  const maxPages = 24;
  let found: Inventory;
  try {
    found = await inventory({ baseUrl: `${origin}/`, out: join(scratch, "run"), maxPages });
  } catch (error) {
    if (/Executable doesn't exist|browserType.launch/.test((error as Error).message)) return context.skip("no browser available");
    throw error;
  }
  assert.equal(found.pages.length, maxPages);
  // What estimate reckons the sweep with: how long each page took to load, and what there is to operate on it.
  assert.ok(found.pages.every((page) => typeof page.loadMs === "number" && page.loadMs > 0 && typeof page.operable?.links === "number" && typeof page.operable.controls === "number"));
  assert.ok(found.pages.some((page) => page.operable!.links > 0), "the pages link to each other");
  const visited = found.pages.map((page) => new URL(page.url).pathname);
  const knowledge = visited.filter((path) => path.startsWith("/kennisbank/"));
  const blog = visited.filter((path) => path.startsWith("/blog/"));
  assert.ok(knowledge.length >= 9, `the knowledge base gets its share: ${knowledge.length} of ${maxPages}`);
  assert.ok(blog.length <= 11, `the blog does not fill the limit: ${blog.length} of ${maxPages}`);
  for (const theme of THEMES) assert.ok(visited.some((path) => path.startsWith(`/kennisbank/${theme}/artikel-`)), `an article of ${theme} is visited`);
  assert.ok(!visited.some((path) => path.includes("/page/")), "no page of a tag while there are other pages to see");
  assert.ok(visited.includes("/contact"));

  const omitted = found.skipped.filter((entry) => entry.reason === pageLimitReason(maxPages));
  assert.ok(omitted.length > 0);
  const said = pageLimitNl(found, maxPages)!;
  assert.match(said, /^LET OP: de grens van 24 pagina's/);
  const line = (section: string): RegExpMatchArray | null => said.match(new RegExp(`\\n  ${section.replace("/", "\\/")} +(\\d+) bezocht, +(\\d+) weggelaten`));
  assert.equal(Number(line("/kennisbank")![1]), knowledge.length);
  assert.equal(Number(line("/blog")![1]), blog.length);
  assert.equal(Number(line("/blog")![2]) + Number(line("/kennisbank")![2]), omitted.length, "every page left out is counted in its part");
});

/** A small site on its own port: a page per path, a sitemap, a 404 page, and a pdf that answers HEAD. */
async function serveSite(pages: (origin: string) => Record<string, string>, sitemap: string[] = []): Promise<{ origin: string; asked: string[]; close: () => Promise<void> }> {
  const asked: string[] = [];
  let origin = "";
  const site = createServer((request, response) => {
    const path = new URL(request.url!, "http://x").pathname;
    asked.push(path);
    const known = pages(origin);
    if (path === "/sitemap.xml") {
      response.writeHead(200, { "content-type": "application/xml" });
      response.end(`<?xml version="1.0"?><urlset>${sitemap.map((key) => `<url><loc>${origin}${key}</loc></url>`).join("")}</urlset>`);
    } else if (path.endsWith(".pdf")) {
      response.writeHead(200, { "content-type": "application/pdf", "content-length": "1234" });
      response.end(request.method === "HEAD" ? undefined : "%PDF-1.4");
    } else if (known[path]) {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(known[path]);
    } else {
      response.writeHead(404, { "content-type": "text/html; charset=utf-8" });
      response.end(html(`Niet gevonden op ${origin}`, ["/"]));
    }
  });
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(site.address() as { port: number }).port}`;
  return { origin, asked, close: () => new Promise<void>((resolve) => void site.close(() => resolve())) };
}

test("a site on two origins is one inventory: both start pages, both sitemaps, links between them, a 404 page and documents on each, and nothing of an origin not given", async (context) => {
  // Three ports are three origins: the site, its documentation, and a blog that is not part of the site.
  const blog = await serveSite(() => ({ "/": html("Blog", []), "/bericht": html("Bericht", []) }));
  let docsOrigin = "";
  const site = await serveSite((origin) => ({
    "/": html("Start", ["/over", `${docsOrigin}/handleiding/`, `${blog.origin}/bericht`, "/jaarverslag.pdf"]),
    "/over": html("Over", [`${origin}/`]),
  }));
  const docs = await serveSite(
    () => ({
      "/": html("Documentatie", ["/handleiding/", `${site.origin}/over`]),
      "/handleiding/": html("Handleiding", ["/handleiding/installeren", "/handleiding/naslag.pdf"]),
      "/handleiding/installeren": html("Installeren", ["/"]),
      "/alleen-in-sitemap": html("Alleen in de sitemap", []),
    }),
    ["/alleen-in-sitemap"],
  );
  docsOrigin = docs.origin;
  context.after(async () => {
    await Promise.all([blog.close(), site.close(), docs.close()]);
  });
  let found: Inventory;
  try {
    found = await inventory({ baseUrl: `${site.origin}/`, out: join(scratch, "two-origins"), maxPages: 50, alsoOrigins: [`${docs.origin}/handleiding/`] });
  } catch (error) {
    if (/Executable doesn't exist|browserType.launch/.test((error as Error).message)) return context.skip("no browser available");
    throw error;
  }
  assert.equal(found.origin, site.origin);
  assert.deepEqual(found.origins, [site.origin, docs.origin], "the origins of the site, the start address first; a path given with --also-origin is dropped");
  const urls = found.pages.map((page) => page.url);
  for (const url of [`${site.origin}/`, `${site.origin}/over`, `${docs.origin}/`, `${docs.origin}/handleiding/`, `${docs.origin}/handleiding/installeren`, `${docs.origin}/alleen-in-sitemap`]) assert.ok(urls.includes(url), `${url} is a page of the site`);
  assert.ok(!urls.some((url) => url.startsWith(blog.origin)), "an origin that was not given stays outside");
  assert.deepEqual(blog.asked, [], "nothing is asked of an origin that was not given");
  assert.deepEqual(found.notFoundProbes, [found.notFoundProbe, `${docs.origin}/deze-pagina-bestaat-niet-toegankelijkheidsonderzoek`]);
  assert.ok(found.notFoundProbes!.every((probe) => urls.includes(probe)), "the page for a missing address is visited on each origin");
  assert.ok(found.pages.find((page) => page.url === `${docs.origin}/`)!.foundVia.includes("start"), "each further origin starts at its own start page");
  assert.ok(found.pages.find((page) => page.url === `${docs.origin}/handleiding/installeren`)!.foundVia.includes("link"), "links within a further origin are followed");
  assert.ok(found.pages.find((page) => page.url === `${docs.origin}/alleen-in-sitemap`)!.foundVia.includes("sitemap"), "the sitemap of each origin is read");
  assert.equal(found.sitemapUrls, 1);
  assert.deepEqual(found.documents!.map((document) => document.url).sort(), [`${docs.origin}/handleiding/naslag.pdf`, `${site.origin}/jaarverslag.pdf`].sort(), "documents on either origin are documents of the site");
  assert.ok(found.documents!.every((document) => document.bytes === 1234), "each was asked for its size");
  assert.equal(found.documentTotals!.elsewhere, 0);
});

test("an address that redirects to an anchor on a page of the site is recorded with where it lands, and the sample measures the page itself", async (context) => {
  const statement = html("Verklaring", ["/"]).replace("</main>", '<h2 id="account">Account</h2></main>');
  const site = createServer((request, response) => {
    const path = new URL(request.url!, "http://x").pathname;
    if (path === "/aan-de-slag/hulp") return void response.writeHead(302, { location: "/verklaring#account" }).end();
    const known: Record<string, string> = { "/": html("Start", ["/aan-de-slag/hulp", "/verklaring", "/wetten/verklaring"]), "/verklaring": statement, "/wetten/verklaring": statement };
    response.writeHead(known[path] ? 200 : 404, { "content-type": "text/html; charset=utf-8" });
    response.end(known[path] ?? html("Niet gevonden", ["/"]));
  });
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  context.after(() => new Promise<void>((resolve) => void site.close(() => resolve())));
  const at = `http://127.0.0.1:${(site.address() as { port: number }).port}`;
  let found: Inventory;
  try {
    found = await inventory({ baseUrl: `${at}/`, out: join(scratch, "redirect"), maxPages: 10 });
  } catch (error) {
    if (/Executable doesn't exist|browserType.launch/.test((error as Error).message)) return context.skip("no browser available");
    throw error;
  }
  const of = (path: string) => found.pages.find((page) => page.url === `${at}${path}`)!;
  assert.equal(of("/aan-de-slag/hulp").finalUrl, `${at}/verklaring#account`, "where the browser landed, anchor and all");
  assert.equal(of("/aan-de-slag/hulp").status, 200);
  assert.equal(of("/verklaring").finalUrl, undefined, "a page the browser stays on records nothing more");
  assert.equal(of("/aan-de-slag/hulp").contentHash, of("/verklaring").contentHash, "the same page under three addresses");
  assert.equal(of("/wetten/verklaring").contentHash, of("/verklaring").contentHash);
  const item = buildSample(found, "seed").items.find((entry) => entry.contentHash === of("/verklaring").contentHash)!;
  assert.equal(item.url, `${at}/verklaring`, "not the address that redirects, though it comes first in the alphabet");
  assert.equal(item.slug, of("/verklaring").slug);
  assert.deepEqual(item.aliases, [`${at}/aan-de-slag/hulp`, `${at}/wetten/verklaring`]);
});

test("an address that redirects to an anchor records whether the anchor exists, whether its target took focus, and what lies over it", async (context) => {
  // A fixed header over the top of the window: Chromium scrolls the target of the anchor to the top, under it.
  const statement = html("Verklaring", ["/"]).replace(
    "</main>",
    '<header style="position:fixed;top:0;left:0;right:0;height:120px;background:#fff">Kop</header><div style="height:2000px"></div><h2 id="vragen">Vragen</h2><div style="height:2000px"></div><h2 id="formulier" tabindex="-1">Formulier</h2><div style="height:2000px"></div></main>',
  );
  const redirects: Record<string, string> = { "/vragen": "/verklaring#vragen", "/formulier": "/verklaring#formulier", "/weg": "/verklaring#bestaat-niet" };
  const site = createServer((request, response) => {
    const path = new URL(request.url!, "http://x").pathname;
    if (redirects[path]) return void response.writeHead(302, { location: redirects[path] }).end();
    const known: Record<string, string> = { "/": html("Start", ["/verklaring", ...Object.keys(redirects)]), "/verklaring": statement };
    response.writeHead(known[path] ? 200 : 404, { "content-type": "text/html; charset=utf-8" });
    response.end(known[path] ?? html("Niet gevonden", ["/"]));
  });
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  context.after(() => new Promise<void>((resolve) => void site.close(() => resolve())));
  const at = `http://127.0.0.1:${(site.address() as { port: number }).port}`;
  let found: Inventory;
  try {
    found = await inventory({ baseUrl: `${at}/`, out: join(scratch, "anchor-landing"), maxPages: 10 });
  } catch (error) {
    if (/Executable doesn't exist|browserType.launch/.test((error as Error).message)) return context.skip("no browser available");
    throw error;
  }
  const of = (path: string) => found.pages.find((page) => page.url === `${at}${path}`)!;
  assert.deepEqual(of("/vragen").anchor, { id: "vragen", found: true, focused: false, inViewport: null, coveredBy: null }, "a heading takes no focus: no question for 2.4.11");
  const focused = of("/formulier").anchor!;
  assert.deepEqual([focused.found, focused.focused, focused.inViewport], [true, true, true], "a target with tabindex takes focus after the jump");
  assert.match(focused.coveredBy ?? "", /header/, "and lies under the fixed header");
  assert.deepEqual(of("/weg").anchor, { id: "bestaat-niet", found: false, focused: false, inViewport: null, coveredBy: null });
  assert.equal(of("/verklaring").anchor, undefined, "a page the browser stays on records nothing");
});

test("a page with a link whose address Chromium accepts and Node does not is still a page, and its other links are followed", async (context) => {
  const statement = html("Verklaring", ["/"]).replace("</main>", '<a href="http://www.example.nl&nbsp; via">site</a><a href="/contact">Contact</a></main>');
  const site = createServer((request, response) => {
    const path = new URL(request.url!, "http://x").pathname;
    const known: Record<string, string> = { "/": html("Start", ["/verklaring"]), "/verklaring": statement, "/contact": html("Contact", ["/"]) };
    response.writeHead(known[path] ? 200 : 404, { "content-type": "text/html; charset=utf-8" });
    response.end(known[path] ?? html("Niet gevonden", ["/"]));
  });
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  context.after(() => new Promise<void>((resolve) => void site.close(() => resolve())));
  const at = `http://127.0.0.1:${(site.address() as { port: number }).port}`;
  let found: Inventory;
  try {
    found = await inventory({ baseUrl: `${at}/`, out: join(scratch, "invalid-link"), maxPages: 10 });
  } catch (error) {
    if (/Executable doesn't exist|browserType.launch/.test((error as Error).message)) return context.skip("no browser available");
    throw error;
  }
  assert.ok(found.pages.some((page) => page.url === `${at}/verklaring`), "the page with the broken link is in the inventory");
  assert.ok(found.pages.some((page) => page.url === `${at}/contact`), "a link after the broken one is followed");
});

test("a page with a frame whose address Chromium accepts and Node does not is still a page, and its links are followed (#342)", async (context) => {
  const statement = html("Verklaring", ["/"]).replace("</main>", '<iframe src="https://www.example.nl&nbsp; via" title="kaart"></iframe><a href="/contact">Contact</a></main>');
  const site = createServer((request, response) => {
    const path = new URL(request.url!, "http://x").pathname;
    const known: Record<string, string> = { "/": html("Start", ["/verklaring"]), "/verklaring": statement, "/contact": html("Contact", ["/"]) };
    response.writeHead(known[path] ? 200 : 404, { "content-type": "text/html; charset=utf-8" });
    response.end(known[path] ?? html("Niet gevonden", ["/"]));
  });
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  context.after(() => new Promise<void>((resolve) => void site.close(() => resolve())));
  const at = `http://127.0.0.1:${(site.address() as { port: number }).port}`;
  let found: Inventory;
  try {
    found = await inventory({ baseUrl: `${at}/`, out: join(scratch, "invalid-frame"), maxPages: 10 });
  } catch (error) {
    if (/Executable doesn't exist|browserType.launch/.test((error as Error).message)) return context.skip("no browser available");
    throw error;
  }
  assert.ok(found.pages.some((page) => page.url === `${at}/verklaring`), "the page with the broken frame is in the inventory");
  assert.ok(found.pages.some((page) => page.url === `${at}/contact`), "a link after the frame is followed");
});

test("with a fixed list every listed page goes before a frame found on one, also when the frame's server has the lower port", async (context) => {
  const free: number[] = [];
  for (let count = 0; count < 3; count++) {
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
    free.push((probe.address() as { port: number }).port);
    await new Promise<void>((resolve) => void probe.close(() => resolve()));
  }
  free.sort((a, b) => a - b);
  const fixture = await startFixture({ ports: { thirdParty: free[0]!, clean: free[1]!, defect: free[2]! }, logFile: join(scratch, "fixture.log") });
  try {
    const clean = fixture.origins.clean;
    const listed = [`${clean}/afval.html`, `${clean}/contact.html`];
    let found: Inventory;
    try {
      found = await inventory({ baseUrl: `${clean}/`, out: join(scratch, "fixed"), maxPages: 2, fixedUrls: listed });
    } catch (error) {
      if (/Executable doesn't exist|browserType.launch/.test((error as Error).message)) return context.skip("no browser available");
      throw error;
    }
    assert.deepEqual(found.pages.map((page) => page.url).sort(), listed);
    assert.ok(found.skipped.some((entry) => entry.url === `${fixture.origins.thirdParty}/leeg.html` && entry.reason === pageLimitReason(2)), "the frame is left out by the limit");
  } finally {
    await fixture.close();
  }
});

test("a redirect to an address with a code in its query keeps the anchor and leaves the code out of the inventory", async (context) => {
  const site = createServer((request, response) => {
    const asked = new URL(request.url!, "http://x");
    if (asked.pathname === "/terug") return void response.writeHead(302, { location: "/verklaring?code=geheim&state=ook-geheim#x" }).end();
    if (asked.pathname === "/zoeken" && asked.search === "?q=a") return void response.writeHead(302, { location: "/resultaten?q=a" }).end();
    const known: Record<string, string> = { "/": html("Start", ["/terug", "/verklaring", "/zoeken?q=a"]), "/verklaring": html("Verklaring", ["/"]), "/resultaten": html("Resultaten", ["/"]) };
    response.writeHead(known[asked.pathname] ? 200 : 404, { "content-type": "text/html; charset=utf-8" });
    response.end(known[asked.pathname] ?? html("Niet gevonden", ["/"]));
  });
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  context.after(() => new Promise<void>((resolve) => void site.close(() => resolve())));
  const at = `http://127.0.0.1:${(site.address() as { port: number }).port}`;
  let found: Inventory;
  try {
    found = await inventory({ baseUrl: `${at}/`, out: join(scratch, "redirect-code"), maxPages: 10 });
  } catch (error) {
    if (/Executable doesn't exist|browserType.launch/.test((error as Error).message)) return context.skip("no browser available");
    throw error;
  }
  const of = (path: string) => found.pages.find((page) => page.url === `${at}${path}`)!;
  assert.equal(of("/terug").finalUrl, `${at}/verklaring#x`, "the landing keeps its anchor and loses the query the address asked for did not have");
  assert.equal(of("/zoeken?q=a").finalUrl, `${at}/resultaten?q=a`, "a query the address itself has, stays");
  assert.ok(!readFileSync(join(scratch, "redirect-code", "inventory.json"), "utf8").includes("geheim"), "the code is nowhere in inventory.json");
  assert.equal(buildSample(found, "seed").items.find((entry) => entry.contentHash === of("/verklaring").contentHash)!.url, `${at}/verklaring`, "the sample still measures the page itself");
});

test("a page that reads content from a host outside the run is reported with that origin; a beacon, an image and another port of the site's host are not", async (context) => {
  // "localhost" is another host than 127.0.0.1 for the browser and for the scope of a session; another port of 127.0.0.1 is not.
  const elsewhere = createServer((request, response) => {
    const path = new URL(request.url!, "http://x").pathname;
    const cors = { "access-control-allow-origin": "*" };
    if (path === "/evenementen") return void response.writeHead(200, { ...cors, "content-type": "application/json" }).end('[{"titel":"Open dag"}]');
    if (path === "/teller") return void response.writeHead(204, cors).end();
    if (path === "/logo.png") return void response.writeHead(200, { ...cors, "content-type": "image/png" }).end("");
    response.writeHead(404, cors).end();
  });
  await new Promise<void>((resolve) => elsewhere.listen(0, "127.0.0.1", resolve));
  context.after(() => new Promise<void>((resolve) => void elsewhere.close(() => resolve())));
  const port = (elsewhere.address() as { port: number }).port;
  const outside = `http://localhost:${port}`;
  const sameHost = `http://127.0.0.1:${port}`;
  const reads = `<div id="agenda"></div><img src="${outside}/logo.png" alt=""><script>
    fetch("${outside}/evenementen").then((answer) => answer.json()).then((items) => { document.getElementById("agenda").textContent = items[0].titel; });
    fetch("${outside}/teller");
    fetch("${sameHost}/evenementen");
  </script>`;
  const site = createServer((request, response) => {
    const path = new URL(request.url!, "http://x").pathname;
    const known: Record<string, string> = { "/": html("Start", ["/over"]).replace("</main>", `${reads}</main>`), "/over": html("Over", ["/"]) };
    response.writeHead(known[path] ? 200 : 404, { "content-type": "text/html; charset=utf-8" });
    response.end(known[path] ?? html("Niet gevonden", ["/"]));
  });
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  context.after(() => new Promise<void>((resolve) => void site.close(() => resolve())));
  const at = `http://127.0.0.1:${(site.address() as { port: number }).port}`;
  let found: Inventory;
  try {
    found = await inventory({ baseUrl: `${at}/`, out: join(scratch, "reads-outside"), maxPages: 10 });
  } catch (error) {
    if (/Executable doesn't exist|browserType.launch/.test((error as Error).message)) return context.skip("no browser available");
    throw error;
  }
  assert.deepEqual(found.readsOutsideRun, [{ origin: outside, pages: [`${at}/`], requests: 1 }]);
  const said = readsOutsideRunNl(found.readsOutsideRun)!;
  assert.match(said, /^let op: één pagina haalt met GET inhoud op van een adres buiten de run: /);
  assert.ok(said.includes(`--also-origin ${outside}`), "it names the option that takes the origin into the run");
});

test("sample and explore repeat the note as long as the run lacks the origin", () => {
  const outside = "https://forms.example.test";
  const reads = [{ origin: outside, pages: [`${site}/contact`], requests: 2 }];
  const said = readsOutsideRunOfRunNl({ origin: site, readsOutsideRun: reads });
  assert.ok(said?.includes(`--also-origin ${outside}`), "the note names the option and the origin");
  assert.equal(readsOutsideRunOfRunNl({ origin: site, origins: [site, outside], readsOutsideRun: reads }), null, "once the run has the origin, nothing is said");
  assert.equal(readsOutsideRunOfRunNl({ origin: site }), null, "an older run without the field says nothing");
});

test("without a main region the search term comes from the body without header, navigation, footer and search box", async (context) => {
  // Every page has the name of the site in the header and a search box in a plain div; the content differs.
  const page = (title: string, content: string): string =>
    `<!doctype html><html lang="nl"><head><title>${title} - Voorbeeldstad</title></head><body><header>Voorbeeldstad Bestuur</header><nav><a href="/">Wonen</a> <a href="/a">Parkeren</a> <a href="/b">Afval</a> <a href="/c">Overig</a></nav><div><form><input type="search" name="q"><button>Zoeken zoeken zoeken</button></form></div><div><h1>${title}</h1><p>${content}</p></div><footer>Contact Voorbeeldstad Bestuur</footer></body></html>`;
  const site = await serveSite(() => ({
    "/": page("Wonen", "Huurwoning zoeken in de stad."),
    "/a": page("Parkeren", "Een parkeervergunning voor uw kenteken. Parkeervergunning aanvragen."),
    "/b": page("Afval", "Restafval en papier. Een parkeervergunning hoort hier niet."),
    "/c": page("Overig", "Overige zaken."),
  }));
  context.after(() => site.close());
  let found: Inventory;
  try {
    found = await inventory({ baseUrl: `${site.origin}/`, out: join(scratch, "search-term-body"), maxPages: 10 });
  } catch (error) {
    if (/Executable doesn't exist|browserType.launch/.test((error as Error).message)) return context.skip("no browser available");
    throw error;
  }
  assert.equal(found.searchTerm, "parkeervergunning", `${found.searchTerm} ${found.searchTermAlternatives}`);
  for (const word of ["voorbeeldstad", "bestuur", "zoeken", "contact"]) assert.ok(!found.searchTermAlternatives?.includes(word), word);
});

test("linksToFollow: a redirect to another site does not take the inventory along", () => {
  const links = ["https://site.example/a", "https://other.example/b"];
  assert.deepEqual(linksToFollow(links, ["https://site.example"], false), ["https://site.example/a"]);
});

test("linksToFollow: a site under a path of a shared host stays under that path", () => {
  const links = ["https://host.example/team/site/a", "https://host.example/team/other/", "https://host.example/"];
  assert.deepEqual(linksToFollow(links, ["https://host.example"], false, "https://host.example/team/site/"), ["https://host.example/team/site/a"]);
  assert.deepEqual(linksToFollow(links, ["https://host.example"], true, "https://host.example/team/site/"), ["https://host.example/team/site/a"], "the start page too");
});

test("linksToFollow: the start address may redirect", () => {
  const links = ["https://www.site.example/a"];
  assert.deepEqual(linksToFollow(links, ["https://site.example"], true), links);
});

test("a feed, data and the login screen of the editors are no pages of the sample; a login page of the site is (#976)", async (context) => {
  const login = (title: string): string => `<!doctype html><html lang="nl"><head><title>${title}</title></head><body><main><h1>${title}</h1><form><label>Naam <input autocomplete="username"></label><label>Wachtwoord <input type="password"></label></form></main></body></html>`;
  const other = createServer((_request, response) => void response.writeHead(200, { "content-type": "text/html" }).end(login("Aanmelden bij de dienst")));
  await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", resolve));
  const elsewhere = `http://localhost:${(other.address() as { port: number }).port}/authorize`;
  const site = createServer((request, response) => {
    const path = new URL(request.url!, "http://x").pathname;
    const answers: Record<string, [string, string]> = {
      "/": ["text/html", html("Start", ["/feed", "/atom", "/data", "/beheer", "/wp-login.php", "/inloggen", "/contact", "/storing", "/cms/nieuws", "/cms/login"])],
      "/contact": ["text/html; charset=utf-8", html("Contact", ["/"])],
      "/feed": ["application/rss+xml; charset=utf-8", '<?xml version="1.0"?><rss version="2.0"><channel><title>Nieuws</title></channel></rss>'],
      "/atom": ["text/xml", '<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Nieuws</title></feed>'],
      "/data": ["application/json", '{"a":1}'],
      "/wp-login.php": ["text/html", login("Inloggen redactie")],
      "/inloggen": ["text/html", login("Inloggen")],
      // Public pages under the folder of a content management system, with a login box for visitors.
      "/cms/nieuws": ["text/html", login("Nieuws")],
      "/cms/login": ["text/html", login("Redactie")],
    };
    if (path === "/beheer") return void response.writeHead(302, { location: elsewhere }).end();
    if (path === "/storing") return void response.writeHead(503, { "content-type": "application/json" }).end('{"error":"Service Unavailable"}');
    const [type, body] = answers[path] ?? ["text/html", html("Niet gevonden", ["/"])];
    response.writeHead(answers[path] ? 200 : 404, { "content-type": type }).end(body);
  });
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  context.after(() => {
    site.close();
    other.close();
  });
  const at = `http://127.0.0.1:${(site.address() as { port: number }).port}`;
  const found = await inventory({ baseUrl: `${at}/`, out: join(scratch, "left-out"), maxPages: 20 });
  const paths = found.pages.map((page) => new URL(page.url).pathname);
  for (const kept of ["/", "/contact", "/inloggen", "/storing", "/cms/nieuws"]) assert.ok(paths.includes(kept), kept);
  assert.deepEqual(Object.fromEntries(found.skipped.map((entry) => [new URL(entry.url).pathname, entry.reason])), {
    "/atom": "not an HTML page: text/xml",
    "/beheer": ELSEWHERE_LOGIN_REASON,
    "/cms/login": EDITOR_LOGIN_REASON,
    "/data": "not an HTML page: application/json",
    "/feed": "not an HTML page: application/rss+xml",
    "/wp-login.php": EDITOR_LOGIN_REASON,
  });
  assert.deepEqual(found.documents, []);
  const said = leftOutNl(found.skipped);
  assert.equal(said.length, 3);
  assert.match(said[0]!, /^Niet onderzocht, want geen webpagina maar een feed of gegevens: .*\/feed\.$/);
  // Whoever names the address means it.
  const chosen = await inventory({ baseUrl: `${at}/`, out: join(scratch, "left-out-chosen"), maxPages: 20, chosenUrls: [`${at}/wp-login.php`] });
  assert.ok(chosen.pages.some((page) => page.url === `${at}/wp-login.php`));
});
