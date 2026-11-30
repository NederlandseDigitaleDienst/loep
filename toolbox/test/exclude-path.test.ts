import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, request as forward, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { startFixture, type FixtureServer } from "../fixtures/serve.ts";
import { launchBrowser, newContext } from "../src/browser/session.ts";
import { inventory, type Inventory } from "../src/commands/inventory.ts";
import { excludedBy, excludedPathNl, excludedPathsOfRun, parseExcludedPath } from "../src/lib/origins.ts";
import { excludedPageNl, guardContext, guardRedirects, guardRedirectsByRoute, scopeForRun, setRunScope, watchRedirectsOn, type Guard } from "../src/session/safety.ts";

const site = "https://platform.example";

test("an excluded path is an origin of the site and a path, and a page is below it by whole segments", () => {
  assert.equal(parseExcludedPath("/gebruikers/", [site]), `${site}/gebruikers`);
  assert.equal(parseExcludedPath("https://docs.platform.example/archief", [site, "https://docs.platform.example"]), "https://docs.platform.example/archief");
  assert.throws(() => parseExcludedPath("/", [site]), /hele origin/);
  assert.throws(() => parseExcludedPath("gebruikers", [site]), /begint niet met/);
  assert.throws(() => parseExcludedPath("https://elders.example/a", [site]), /niet op een origin van de site/);
  assert.throws(() => parseExcludedPath("/a?b=1", [site]), /vraag of anker/);
  assert.deepEqual(excludedPathsOfRun([site], ["/gebruikers", "/gebruikers/"]), [`${site}/gebruikers`], "each once");

  const excluded = [`${site}/gebruikers`, `${site}/*/*`];
  assert.equal(excludedBy(`${site}/gebruikers`, excluded), `${site}/gebruikers`);
  assert.equal(excludedBy(`${site}/gebruikers/`, excluded), `${site}/gebruikers`);
  assert.equal(excludedBy(`${site}/gebruikers/iemand?tab=1`, excluded), `${site}/gebruikers`);
  assert.equal(excludedBy(`${site}/gebruikersvoorwaarden`, excluded), null, "a path that only starts with the same letters is not below it");
  assert.equal(excludedBy(`${site}/eigenaar/repository`, excluded), `${site}/*/*`, "a * is one segment");
  assert.equal(excludedBy(`${site}/eigenaar/repository/issues`, excluded), `${site}/*/*`);
  assert.equal(excludedBy(`${site}/eigenaar/`, excluded), null, "one segment deep is not two");
  assert.equal(excludedBy(`${site}/over`, excluded), null);
  assert.equal(excludedBy("https://elders.example/gebruikers", excluded), null, "another origin has its own paths");
  assert.equal(excludedBy(`${site}/gebruikers`, []), null, "a run without excluded paths leaves everything in");
  // A server reads these as /gebruikers/iemand: a link written so is below the path all the same.
  assert.equal(excludedBy(`${site}/gebr%75ikers/iemand`, excluded), `${site}/gebruikers`, "percent-encoded");
  assert.equal(excludedBy(`${site}/Gebruikers/iemand`, excluded), `${site}/gebruikers`, "in other case");
  assert.equal(excludedBy(`${site}/a/%2e%2e/gebruikers`, excluded), `${site}/gebruikers`, "with a dot segment");
});

test("the scope of the report names an excluded path as a choice of scope, with what the inventory found there", () => {
  assert.equal(excludedPathNl(`${site}/gebruikers`, 12), `Pagina's onder ${site}/gebruikers, die bij het begin van het onderzoek buiten de afbakening zijn gehouden. De inventarisatie vond er 12 adressen en nam er geen op.`);
  assert.match(excludedPathNl(`${site}/*/*`, 1), /Een \* staat voor één deel van het pad\. De inventarisatie vond er 1 adres en/);
  assert.match(excludedPathNl(`${site}/leeg`, 0), /vond er geen adres\.$/);
});

let fixture: FixtureServer;
let proxy: Server;
let origin: string;
let scratch: string;
/** Every request that reached the test site through the proxy, as method and path. */
const asked: { method: string; path: string }[] = [];

before(async () => {
  scratch = mkdtempSync(join(tmpdir(), "loep-exclude-path-"));
  fixture = await startFixture({ ports: { defect: 0, clean: 0, thirdParty: 0 }, logFile: join(scratch, "server.log") });
  // The test site logs only what is sent; this proxy in front of it notes every request, also a GET or a HEAD.
  const target = new URL(fixture.origins.defect);
  proxy = createServer((incoming, outgoing) => {
    asked.push({ method: incoming.method ?? "GET", path: new URL(incoming.url ?? "/", "http://x").pathname });
    const upstream = forward({ host: target.hostname, port: target.port, method: incoming.method, path: incoming.url, headers: { ...incoming.headers, host: target.host } }, (answer) => {
      outgoing.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(outgoing);
    });
    upstream.on("error", () => outgoing.destroy());
    incoming.pipe(upstream);
  });
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(proxy.address() as { port: number }).port}`;
});

after(async () => {
  await new Promise<void>((resolve) => void proxy.close(() => resolve()));
  await fixture.close();
  rmSync(scratch, { recursive: true, force: true });
});

const below = (path: string): boolean => path.startsWith("/nieuws") || path.startsWith("/documenten");

test("no step of the run opens a page below an excluded path, and the inventory counts what it found there", async (context) => {
  const run = join(scratch, "run");
  let found: Inventory;
  try {
    found = await inventory({ baseUrl: `${origin}/`, out: run, maxPages: 40, excludePaths: ["/nieuws", "/documenten/"] });
  } catch (error) {
    if (/Executable doesn't exist|browserType.launch/.test((error as Error).message)) return context.skip("no browser available");
    throw error;
  }
  const paths = found.pages.map((page) => new URL(page.url).pathname);
  assert.ok(paths.includes("/") && paths.includes("/contact.html"), "the rest of the site is there");
  assert.deepEqual(paths.filter(below), [], "no page below an excluded path is in the inventory");
  assert.deepEqual((found.documents ?? []).map((each) => each.url).filter((url) => below(new URL(url).pathname)), [], "nor a document");
  assert.deepEqual(asked.filter((entry) => below(entry.path)), [], "and nothing below one was asked for, not even its size");
  assert.deepEqual(found.excludedPaths!.map((each) => each.path), [`${origin}/nieuws`, `${origin}/documenten`]);
  assert.ok(found.excludedPaths!.every((each) => each.found > 0), JSON.stringify(found.excludedPaths));
  const manifest = JSON.parse(readFileSync(join(run, "manifest.json"), "utf8")) as { steps: { command: string; excludedPaths?: string[] }[] };
  assert.deepEqual(manifest.steps.find((step) => step.command === "inventory")!.excludedPaths, [`${origin}/nieuws`, `${origin}/documenten`], "the run keeps the boundary where it keeps its origins");

  // A session of an agent opens no page there, and says why.
  const scope = await scopeForRun(run, {});
  assert.ok(excludedPageNl(scope, `${origin}/nieuws/zomerfeest.html`)?.startsWith("buiten de afbakening"));
  assert.equal(excludedPageNl(scope, `${origin}/contact.html`), null);
  const browser = await launchBrowser();
  try {
    const guard: Guard = { blocked: [], outsideScopeLoaded: {}, sender: "test" };
    const session = await newContext(browser, { writes: null });
    await guardContext(session, scope, guard);
    const page = await session.newPage();
    const before = asked.length;
    // A refused navigation is answered with no content, which the browser reports as an aborted navigation.
    await page.goto(`${origin}/nieuws/zomerfeest.html`).catch(() => null);
    await page.goto(`${origin}/contact.html`);
    assert.deepEqual(asked.slice(before).filter((entry) => below(entry.path)), [], "the session asked nothing below the excluded path");
    assert.ok(guard.blocked.some((entry) => entry.kind === "scope" && entry.url === `${origin}/nieuws/zomerfeest.html` && /buiten de afbakening/.test(entry.reasonNl ?? "")), JSON.stringify(guard.blocked));
    await session.close();

    // Nor does a command of the sweep.
    setRunScope(run);
    const sweep = await newContext(browser, { writes: null });
    const swept = await sweep.newPage();
    const sweptBefore = asked.length;
    await swept.goto(`${origin}/documenten/begroting-2027.pdf`).catch(() => null);
    await swept.goto(`${origin}/afval.html`);
    assert.deepEqual(asked.slice(sweptBefore).filter((entry) => below(entry.path)), [], "the sweep asked nothing below the excluded path");
    assert.ok(asked.slice(sweptBefore).some((entry) => entry.path === "/afval.html"), "a page of the run it opens");
    await sweep.close();
  } finally {
    setRunScope(null);
    await browser.close();
  }
});

test("a run without excluded paths has none in its inventory, its scope or its sweep", async (context) => {
  const run = join(scratch, "without");
  let found: Inventory;
  try {
    found = await inventory({ baseUrl: `${origin}/`, out: run, maxPages: 40 });
  } catch (error) {
    if (/Executable doesn't exist|browserType.launch/.test((error as Error).message)) return context.skip("no browser available");
    throw error;
  }
  assert.ok(!("excludedPaths" in found));
  assert.ok(found.pages.some((page) => new URL(page.url).pathname.startsWith("/nieuws/")), "the news is part of the site");
  assert.ok(!("excludedPaths" in (await scopeForRun(run, {}))));
});

test("the start address may not lie below an excluded path", async () => {
  await assert.rejects(inventory({ baseUrl: `${origin}/nieuws/`, out: join(scratch, "start"), maxPages: 5, excludePaths: ["/nieuws"] }), /startadres .* ligt onder --exclude-path/);
});

test("a redirect into an excluded path or a frame below one stays out of the inventory, and a session does not follow it", async (context) => {
  const seen: string[] = [];
  const page = (body: string): string => `<!doctype html><html lang="nl"><head><title>Pagina</title></head><body><main><h1>Pagina</h1>${body}</main></body></html>`;
  const server = createServer(async (incoming, outgoing) => {
    const path = new URL(incoming.url ?? "/", "http://x").pathname;
    seen.push(path);
    // A moment before the redirect, so that the watch of a new window is in place when the answer comes (#739, review).
    if (path === "/omweg") return void (await new Promise((resolve) => setTimeout(resolve, 300)), outgoing.writeHead(302, { location: "/gebruikers/iemand" }).end());
    if (path === "/venster") return void outgoing.writeHead(302, { location: "/gebruikers/iemand" }).end();
    const body = path === "/" ? `<a href="/omweg">Omweg</a> <a href="#" onclick="window.open('/venster'); return false">Venster</a> <a href="/raam">Raam</a> <a href="/gebr%75ikers/twee">Twee</a>` : path === "/raam" ? `<iframe title="Profiel" src="/gebruikers/drie"></iframe>` : `<p>${path}</p>`;
    outgoing.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page(body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const own = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const below = (path: string): boolean => /^\/gebr(u|%75)ikers\//i.test(path);
  try {
    const run = join(scratch, "redirect");
    let found: Inventory;
    try {
      found = await inventory({ baseUrl: `${own}/`, out: run, maxPages: 10, excludePaths: ["/gebruikers"] });
    } catch (error) {
      if (/Executable doesn't exist|browserType.launch/.test((error as Error).message)) return context.skip("no browser available");
      throw error;
    }
    const kept = found.pages.map((each) => new URL(each.finalUrl ?? each.url).pathname);
    assert.ok(kept.includes("/raam"), JSON.stringify(kept));
    assert.deepEqual(kept.filter(below), [], "no page that lands below the path, nor one written with a percent sign");
    assert.ok(!kept.includes("/omweg"), "the address that redirects there is left out with it");
    assert.deepEqual(seen.filter(below), ["/gebruikers/iemand"], "only the one step of the redirect was asked for: the frame was not loaded");
    assert.equal(found.excludedPaths![0]!.found, 3, JSON.stringify(found.excludedPaths));

    const scope = await scopeForRun(run, {});
    const browser = await launchBrowser();
    try {
      const guard: Guard = { blocked: [], outsideScopeLoaded: {}, sender: "test" };
      const session = await newContext(browser, { writes: null });
      await guardContext(session, scope, guard);
      const tab = await session.newPage();
      await guardRedirects(tab, scope, guard);
      seen.length = 0;
      await tab.goto(`${own}/omweg`).catch(() => null);
      assert.deepEqual(seen.filter(below), [], "the session does not follow the redirect");
      assert.ok(guard.blocked.some((entry) => entry.redirect && /buiten de afbakening/.test(entry.reasonNl ?? "")), JSON.stringify(guard.blocked));
      await session.close();

      // A command of the sweep clicks on a page it loaded itself, to close a blocker: a redirect into an excluded path is not followed there either (#739).
      setRunScope(run);
      const sweeping = await newContext(browser, { writes: null });
      const sweepGuard: Guard = { blocked: [], outsideScopeLoaded: {}, sender: "test" };
      try {
        // De wacht staat er vóór de eerste navigatie: ook de omleiding van de load zelf wordt tegengehouden (#739, review).
        const loaded = await sweeping.newPage();
        await watchRedirectsOn(loaded, scope, sweepGuard);
        seen.length = 0;
        await loaded.goto(`${own}/omweg`).catch(() => null);
        assert.deepEqual(seen.filter(below), [], "de veegronde volgt de omleiding van de load niet");
        assert.ok(sweepGuard.blocked.some((entry) => entry.redirect && /buiten de afbakening/.test(entry.reasonNl ?? "")), JSON.stringify(sweepGuard.blocked));

        const swept = await sweeping.newPage();
        await watchRedirectsOn(swept, scope, sweepGuard);
        await swept.goto(`${own}/`);
        seen.length = 0;
        await Promise.all([swept.waitForNavigation({ timeout: 3000 }).catch(() => null), swept.getByText("Omweg").click().catch(() => null)]);
        assert.deepEqual(seen.filter(below), [], "the sweep does not follow the redirect a click leads to");
        assert.ok(sweepGuard.blocked.some((entry) => entry.redirect && /buiten de afbakening/.test(entry.reasonNl ?? "")), JSON.stringify(sweepGuard.blocked));

        // Een klik van een stap die een nieuw venster opent: de veegronde sluit dat venster, zoals een sessie (#739, review).
        // De browser meldt het venster pas als zijn eerste navigatie begonnen is, dus wat dat venster vraagt is dan al
        // onderweg; de veegronde houdt het niet open, maar kan die eerste omleiding niet meer tegenhouden.
        {
          const fresh = await sweeping.newPage();
          await watchRedirectsOn(fresh, scope, sweepGuard);
          await fresh.goto(`${own}/`);
          seen.length = 0;
          const [popup] = await Promise.all([sweeping.waitForEvent("page", { timeout: 5000 }).catch(() => null), fresh.getByText("Venster").click().catch(() => null)]);
          assert.ok(popup, "er kwam een nieuw venster");
          // Het venster gaat meteen dicht, zoals een sessie het sluit; het blijft niet open om gemeten te worden (#739, review).
          for (let waited = 0; !popup!.isClosed() && waited < 3000; waited += 50) await new Promise((resolve) => setTimeout(resolve, 50));
          assert.ok(popup!.isClosed(), "het nieuwe venster is gesloten");
        }

        // Twee keer dezelfde wacht op één pagina pauzeert een antwoord niet twee keer (#739, review).
        const doubled = await sweeping.newPage();
        await watchRedirectsOn(doubled, scope, sweepGuard);
        await watchRedirectsOn(doubled, scope, sweepGuard);
        await doubled.goto(`${own}/`);
        const redirects = sweepGuard.blocked.filter((entry) => entry.redirect).length;
        await Promise.all([doubled.waitForNavigation({ timeout: 3000 }).catch(() => null), doubled.getByText("Omweg").click().catch(() => null)]);
        assert.equal(sweepGuard.blocked.filter((entry) => entry.redirect).length, redirects + 1, "één wacht, één treffer");
      } finally {
        setRunScope(null);
        await sweeping.close().catch(() => undefined);
      }

      // Dezelfde wacht zonder protocolsessie, zoals WebKit en Firefox hem krijgen: de route van het venster (#739, review).
      const routedContext = await newContext(browser, { writes: null });
      try {
        const routeGuard: Guard = { blocked: [], outsideScopeLoaded: {}, sender: "test" };
        await guardRedirectsByRoute(routedContext, scope, routeGuard);
        const routed = await routedContext.newPage();
        seen.length = 0;
        await routed.goto(`${own}/omweg`).catch(() => null);
        assert.deepEqual(seen.filter(below), [], "de routewacht volgt de omleiding niet");
        assert.ok(routeGuard.blocked.some((entry) => entry.redirect), JSON.stringify(routeGuard.blocked));
      } finally {
        setRunScope(null);
        await routedContext.close().catch(() => undefined);
      }
    } finally {
      await browser.close();
    }
  } finally {
    await new Promise<void>((resolve) => void server.close(() => resolve()));
  }
});
