import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { after, before, describe, mock, test } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright";
import { ACCOUNT, SESSION_COOKIE } from "../fixtures/account.ts";
import { ACCOUNT_PAGES, PAGES, SITES, staleOutput } from "../fixtures/build.ts";
import { CRITERIA_EXPECTED, DEFECTS, TRAPS } from "../fixtures/defects.ts";
import { hintsIn } from "../fixtures/hints.ts";
import { DOCUMENTS, LARGE_DOCUMENTS, paddedPdf } from "../fixtures/documents.ts";
import { MAX_DOCUMENT_BYTES } from "../src/commands/documents.ts";
import { logoutsIn } from "../fixtures/login.ts";
import { startFixture, type FixtureServer } from "../fixtures/serve.ts";
import type { ReferenceAudit } from "../src/commands/compare.ts";
import { DECLARED_ORIGIN, readHttpRecordings, RECORD_QUIET_MS } from "../src/lib/recordings.ts";
import { CRITERIA } from "../src/lib/wcag.ts";
import { decideWrites, recordWrites, writeBudget, type WritePermission } from "../src/lib/writes.ts";
import { DEFAULT_DAEMON_LIMITS, Politeness, scopeForRun, TEST_VALUES } from "../src/session/safety.ts";
import { openSurface } from "../src/session/surface.ts";
import { pasteProbe } from "../src/instruments/paste.ts";
import { tempDir } from "./temp-dir.ts";

const FIXTURES = fileURLToPath(new URL("../fixtures/", import.meta.url));
const SERVED = join(FIXTURES, "sites");

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

const TEXT_FILES = new Set([".html", ".css", ".js", ".xml", ".txt", ".svg", ".vtt"]);

describe("fixture site", () => {
  test("the generated sites match the sources", () => {
    assert.deepEqual(staleOutput(), []);
  });

  test("nothing that is served gives the answer away", () => {
    const hits: string[] = [];
    for (const path of walk(SERVED)) {
      const name = relative(SERVED, path);
      hits.push(...hintsIn(name, TEXT_FILES.has(extname(path)) ? readFileSync(path, "utf8") : null));
    }
    assert.deepEqual(hits, []);
  });

  test("both variants have the same pages and nothing tells them apart by name", () => {
    const pages = (dir: string): string[] => walk(join(SERVED, dir)).map((path) => relative(join(SERVED, dir), path)).filter((path) => /\.(html|css|js|xml|svg)$/.test(path)).sort();
    assert.deepEqual(pages(SITES.defect.dir), pages(SITES.clean.dir));
    for (const page of PAGES) assert.ok(existsSync(join(SERVED, SITES.clean.dir, page.file)), page.file);
    // A page that carries a defect must differ from its twin.
    for (const defect of DEFECTS) {
      for (const path of defect.pages) {
        const page = [...PAGES, ...ACCOUNT_PAGES].find((entry) => entry.path === path.split("?")[0]);
        if (!page) continue;
        const read = (dir: string): string => readFileSync(join(SERVED, dir, page.file), "utf8").replaceAll(SITES.defect.name, "X").replaceAll(SITES.clean.name, "X");
        const sameHtml = read(SITES.defect.dir) === read(SITES.clean.dir);
        if (sameHtml) assert.ok(defect.selectorInClean, `${defect.id}: ${page.file} is identical in both variants, so the selector must match in the clean twin as well`);
      }
    }
  });

  test("the key covers every criterion and is consistent", () => {
    const ids = CRITERIA.map((criterion) => criterion.id).sort();
    assert.deepEqual(CRITERIA_EXPECTED.map((entry) => entry.id).sort(), ids);
    assert.equal(new Set(DEFECTS.map((defect) => defect.id)).size, DEFECTS.length);
    for (const defect of DEFECTS) {
      assert.ok(ids.includes(defect.criterion), defect.id);
      assert.ok(defect.id.startsWith(`${defect.criterion}-`), defect.id);
      for (const other of defect.alsoCriteria ?? []) assert.ok(ids.includes(other), `${defect.id}: ${other}`);
      assert.ok(defect.pages.length > 0 && defect.selector && defect.whereNl && defect.wrongNl && defect.stateNl, defect.id);
      for (const path of defect.pages) assert.ok(path === "*" || path.startsWith("/"), `${defect.id}: ${path}`);
    }
    for (const trap of TRAPS) assert.ok(trap.variants.length > 0 && trap.descriptionNl && trap.testsNl, trap.id);
    const key = JSON.parse(readFileSync(join(FIXTURES, "key.json"), "utf8")) as { defects: unknown[]; totals: Record<string, number> };
    assert.equal(key.defects.length, DEFECTS.length);
    assert.equal(key.totals.measurable! + key.totals.interaction! + key.totals.looking!, DEFECTS.length);
  });

  test("the reference files follow the format of the compare command", () => {
    const defect = JSON.parse(readFileSync(join(FIXTURES, `reference-${SITES.defect.dir}.json`), "utf8")) as ReferenceAudit;
    const clean = JSON.parse(readFileSync(join(FIXTURES, `reference-${SITES.clean.dir}.json`), "utf8")) as ReferenceAudit;
    assert.equal(defect.kind, "answer-key");
    assert.deepEqual(defect.failed, CRITERIA_EXPECTED.filter((entry) => entry.defect === "failed").map((entry) => entry.id));
    assert.equal(defect.findings?.length, DEFECTS.length);
    for (const finding of defect.findings ?? []) assert.ok(finding.id && finding.criterion && finding.page && finding.descriptionNl, finding.id);
    assert.deepEqual(clean.failed, []);
    assert.deepEqual(clean.findings, []);
  });

  test("every document defect names a document that both twins link to, and its finding has the address of the document", () => {
    const defect = JSON.parse(readFileSync(join(FIXTURES, `reference-${SITES.defect.dir}.json`), "utf8")) as ReferenceAudit;
    const documents = DEFECTS.filter((entry) => entry.document);
    assert.ok(documents.length >= 6);
    for (const entry of documents) {
      const finding = defect.findings!.find((each) => each.id === entry.id)!;
      assert.deepEqual([finding.medium, finding.page], ["document", entry.document], entry.id);
      const served = DOCUMENTS.find((each) => `/${each.path}` === new URL(entry.document!, "http://127.0.0.1:4710").pathname)!;
      assert.ok(served, `${entry.id}: no document is served at ${entry.document}`);
      assert.ok(DOCUMENTS.some((each) => each.plants === entry.id), entry.id);
      if (served.on === "site") for (const key of ["defect", "clean"] as const) assert.ok(existsSync(join(SERVED, SITES[key].dir, served.path)), `${key} ${served.path}`);
      else assert.ok(existsSync(join(SERVED, SITES.thirdParty.dir, served.path)), served.path);
    }
    // The documents differ between the twins where the defect is in the file itself.
    for (const served of DOCUMENTS.filter((each) => each.on === "site")) {
      const read = (key: "defect" | "clean"): Buffer => readFileSync(join(SERVED, SITES[key].dir, served.path));
      assert.notDeepEqual(read("defect"), read("clean"), served.path);
    }
    // Every PDF asks the viewer to show its title, so on 2.4.2 the twins differ only in whether there is one.
    for (const served of DOCUMENTS.filter((each) => each.path.endsWith(".pdf"))) {
      for (const file of new Set([served.defect, served.clean])) assert.match(readFileSync(join(FIXTURES, "src", "documenten", file), "latin1"), /\/DisplayDocTitle true/, file);
    }
    for (const size of Object.values(LARGE_DOCUMENTS)) assert.ok(size > 250 * 1024 * 1024 && size < MAX_DOCUMENT_BYTES, "a large document stays within what the toolbox fetches, and too large to take into memory");
  });

  test("a padded PDF has the size asked for and a cross-reference section that points at the object and back at the original", () => {
    const original = readFileSync(join(FIXTURES, "src", "documenten", "begroting.b.pdf"));
    const { head, zeros, tail } = paddedPdf(original, 200_000);
    assert.equal(head.length + zeros + tail.length, 200_000);
    const whole = Buffer.concat([head, Buffer.alloc(zeros), tail]).toString("latin1");
    const xref = Number(/startxref\n(\d+)\n%%EOF\n$/.exec(whole)![1]);
    assert.ok(whole.startsWith("xref\n", xref));
    const [, number, offset] = /^xref\n(\d+) 1\n(\d{10}) 00000 n \n/.exec(whole.slice(xref))!;
    assert.ok(whole.startsWith(`${number} 0 obj\n<< /Length ${String(zeros).padStart(12, "0")} >>\nstream\n`, Number(offset)));
    const previous = Number(/\/Prev (\d+)/.exec(whole.slice(xref))![1]);
    assert.ok(whole.startsWith("xref", previous), "the trailer points back at the table of the original");
    assert.match(whole.slice(xref), /\/Root \d+ 0 R/);
  });
});

describe("fixture server", () => {
  let fixture: FixtureServer;
  let browser: Browser | null = null;

  before(async () => {
    fixture = await startFixture({ ports: { defect: 0, clean: 0, thirdParty: 0 }, logFile: join(tempDir("fixture-"), "server.log") });
    browser = await chromium.launch().catch(() => null);
  });
  after(async () => {
    await browser?.close();
    await fixture.close();
  });

  test("serves both variants, the unknown-address page and the rewritten origins", async () => {
    for (const key of ["defect", "clean"] as const) {
      const home = await fetch(`${fixture.origins[key]}/`);
      assert.equal(home.status, 200);
      const html = await home.text();
      assert.ok(html.includes(`${fixture.origins.thirdParty}/leeg.html`));
      assert.ok(!html.includes(`:${SITES.thirdParty.port}/`) || fixture.origins.thirdParty.endsWith(`:${SITES.thirdParty.port}`));
      const missing = await fetch(`${fixture.origins[key]}/deze-pagina-is-er-niet`);
      assert.equal(missing.status, 404);
      assert.ok((await missing.text()).includes("Deze pagina bestaat niet"));
      const sitemap = await (await fetch(`${fixture.origins[key]}/sitemap.xml`)).text();
      assert.ok(sitemap.includes(`<loc>${fixture.origins[key]}/contact.html</loc>`));
      assert.equal((await fetch(`${fixture.origins[key]}/../../key.json`)).status, 404);
      assert.equal((await fetch(`${fixture.origins[key]}/%2e%2e/%2e%2e/key.json`)).status, 404);
    }
    assert.equal((await fetch(`${fixture.origins.thirdParty}/speler.html?film=raad`)).status, 200);
    assert.deepEqual(fixture.writes(), []);
  });

  test("serves the documents with their type, and the large one with its full size on HEAD and the start of a PDF on GET", async () => {
    for (const served of DOCUMENTS) {
      const origin = served.on === "site" ? fixture.origins.defect : fixture.origins.thirdParty;
      const answer = await fetch(`${origin}/${served.path}`, { method: "HEAD" });
      assert.equal(answer.status, 200, served.path);
      assert.notEqual(answer.headers.get("content-type"), "application/octet-stream", served.path);
    }
    for (const [path, size] of Object.entries(LARGE_DOCUMENTS)) {
      for (const key of ["defect", "clean"] as const) {
        const head = await fetch(`${fixture.origins[key]}${path}`, { method: "HEAD" });
        assert.deepEqual([head.status, head.headers.get("content-type"), Number(head.headers.get("content-length"))], [200, "application/pdf", size]);
        const get = await fetch(`${fixture.origins[key]}${path}`);
        const reader = get.body!.getReader();
        const { value } = await reader.read();
        await reader.cancel();
        assert.equal(Buffer.from(value!).subarray(0, 5).toString("latin1"), "%PDF-");
      }
    }
  });

  test("every selector in the key resolves in the defect variant, and in the clean twin only where the key says so", async (context) => {
    if (!browser) return context.skip("no browser available");
    const allPaths = PAGES.map((page) => page.path);
    const byPath = new Map<string, typeof DEFECTS>();
    for (const defect of DEFECTS) {
      for (const path of defect.pages[0] === "*" ? allPaths : defect.pages) byPath.set(path, [...(byPath.get(path) ?? []), defect]);
    }
    const problems: string[] = [];
    for (const key of ["defect", "clean"] as const) {
      // The pages behind the login need a session: the browser gets the cookie a login gives.
      const loggedIn = await fetch(`${fixture.origins[key]}/inloggen`, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ gebruikersnaam: ACCOUNT.username, wachtwoord: ACCOUNT.password }) });
      const context = await browser.newContext();
      await context.addCookies([{ name: SESSION_COOKIE, value: /=([a-f0-9]+)/.exec(loggedIn.headers.get("set-cookie") ?? "")![1]!, url: fixture.origins[key] }]);
      const page = await context.newPage();
      // A browser without loep reports the visit to the survey of the third party; loep holds that back (sweep-check).
      await page.route("**/vragenlijst/bezoek", (route) => route.abort());
      for (const [path, defects] of byPath) {
        await page.goto(`${fixture.origins[key]}${path}`, { waitUntil: "load" });
        const counts = await page.evaluate((selectors) => selectors.map((selector) => document.querySelectorAll(selector).length), defects.map((defect) => defect.selector));
        defects.forEach((defect, index) => {
          const found = counts[index]! > 0;
          const expected = key === "defect" || defect.selectorInClean;
          if (found !== expected) problems.push(`${key} ${path} ${defect.id}: "${defect.selector}" ${found ? "matches" : "does not match"}`);
        });
      }
      await context.close();
    }
    assert.deepEqual(problems, []);
    assert.deepEqual(fixture.writes(), [], "loading pages must not send anything");
  });

  test("the sweep's paste is stopped by onpaste in both password fields of the defect variant, arrives on the twin, and sends nothing", async (context) => {
    if (!browser) return context.skip("no browser available");
    const found: Record<string, unknown>[] = [];
    for (const key of ["defect", "clean"] as const) {
      const loggedIn = await fetch(`${fixture.origins[key]}/inloggen`, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ gebruikersnaam: ACCOUNT.username, wachtwoord: ACCOUNT.password }) });
      const session = /=([a-f0-9]+)/.exec(loggedIn.headers.get("set-cookie") ?? "")![1]!;
      // The probe closes the context of the page it pasted in: each page gets one of its own, as in the sweep.
      for (const [path, id] of [["/inloggen.html", "wachtwoord"], ["/mijn/gegevens.html", "huidig-wachtwoord"]] as const) {
        const browserContext = await browser.newContext();
        // The cookie choice is made, as the sweep makes it: a banner on the twin would keep the focus to itself.
        await browserContext.addCookies([
          { name: SESSION_COOKIE, value: session, url: fixture.origins[key] },
          { name: "cookiekeuze", value: "weigeren", url: fixture.origins[key] },
        ]);
        const page = await browserContext.newPage();
        await page.route("**/vragenlijst/bezoek", (route) => route.abort());
        await page.goto(`${fixture.origins[key]}${path}`, { waitUntil: "load" });
        const probe = await pasteProbe(page);
        const field = probe.fields.find((entry) => entry.where === `input#${id}`)!;
        assert.ok(field, `${key} ${path}: #${id} is pasted into`);
        found.push({ key, id, arrived: field.arrived, prevented: field.prevented, onpaste: field.onpaste, restored: field.restored, closed: page.isClosed() });
        await browserContext.close().catch(() => undefined);
      }
    }
    assert.deepEqual(found, [
      { key: "defect", id: "wachtwoord", arrived: false, prevented: "paste", onpaste: "return false", restored: true, closed: true },
      { key: "defect", id: "huidig-wachtwoord", arrived: false, prevented: "paste", onpaste: "return false", restored: true, closed: true },
      { key: "clean", id: "wachtwoord", arrived: true, prevented: null, onpaste: null, restored: true, closed: true },
      { key: "clean", id: "huidig-wachtwoord", arrived: true, prevented: null, onpaste: null, restored: true, closed: true },
    ]);
    assert.deepEqual(fixture.writes(), [], "pasting sends nothing");
  });

  test("a menu link is the current page only on that page, and the current section on the pages below it, on both twins", async (context) => {
    if (!browser) return context.skip("no browser available");
    const problems: string[] = [];
    const page = await browser.newPage();
    await page.route("**/vragenlijst/bezoek", (route) => route.abort());
    for (const key of ["defect", "clean"] as const) {
      for (const { path } of PAGES) {
        await page.goto(`${fixture.origins[key]}${path}`, { waitUntil: "load" });
        const found = await page.evaluate(() => {
          const out: string[] = [];
          for (const link of document.querySelectorAll<HTMLAnchorElement>('a[aria-current="page"]')) {
            if (new URL(link.href).pathname !== location.pathname) out.push(`aria-current="page" on a link to ${new URL(link.href).pathname}`);
          }
          for (const link of document.querySelectorAll<HTMLAnchorElement>('a[aria-current="true"]')) {
            if (new URL(link.href).pathname === location.pathname) out.push(`aria-current="true" on the link to the page itself`);
          }
          return out;
        });
        problems.push(...found.map((problem) => `${key} ${path}: ${problem}`));
      }
    }
    // A page below a section still marks that section in the menu.
    await page.goto(`${fixture.origins.clean}/vergunning.html`, { waitUntil: "load" });
    const section = await page.evaluate(() => document.querySelector('.hoofdmenu a[href="/producten.html"]')?.getAttribute("aria-current") ?? null);
    if (section !== "true") problems.push(`clean /vergunning.html: the section link Producten has aria-current ${JSON.stringify(section)}`);
    await page.close();
    assert.deepEqual(problems, []);
  });

  test("no heading of the twin is cut off or moves the page sideways at 320 pixels", async (context) => {
    if (!browser) return context.skip("no browser available");
    const page = await browser.newPage({ viewport: { width: 320, height: 640 } });
    await page.route("**/vragenlijst/bezoek", (route) => route.abort());
    const past: string[] = [];
    for (const entry of PAGES.filter((one) => !one.path.startsWith("/mijn/"))) {
      await page.goto(`${fixture.origins.clean}${entry.path}`);
      const cut = await page.evaluate(() => [...document.querySelectorAll("h1")].filter((heading) => heading.scrollWidth > heading.clientWidth || heading.getBoundingClientRect().right > innerWidth).length);
      if (cut > 0) past.push(entry.path);
    }
    await page.close();
    assert.deepEqual(past, []);
  });

  test("the page numbers under the news mark the page in the address as the current one, on both twins", async (context) => {
    if (!browser) return context.skip("no browser available");
    const page = await browser.newPage();
    for (const origin of [fixture.origins.defect, fixture.origins.clean]) {
      for (const [address, number] of [["/nieuws/", "1"], ["/nieuws/?pagina=2", "2"], ["/nieuws/?pagina=3", "3"]] as const) {
        await page.goto(`${origin}${address}`);
        assert.deepEqual(await page.locator('.paginering a[aria-current="page"]').allTextContents(), [`Pagina ${number}`], `${origin}${address}`);
      }
    }
    await page.close();
  });

  test("the chat on the twin keeps Tab inside, so it is a modal dialog with a name, takes the focus and gives it back", async (context) => {
    if (!browser) return context.skip("no browser available");
    const browserContext = await browser.newContext();
    // A stored choice keeps the cookie notice closed, so the page is not inert behind it.
    await browserContext.addCookies([{ name: "cookiekeuze", value: "weigeren", url: fixture.origins.clean }]);
    const page = await browserContext.newPage();
    await page.route("**/vragenlijst/bezoek", (route) => route.abort());
    await page.goto(`${fixture.origins.clean}/`, { waitUntil: "load" });
    await page.click(".chat-knop");
    const panel = page.locator(".chat-venster");
    assert.equal(await panel.getAttribute("role"), "dialog");
    assert.equal(await panel.getAttribute("aria-modal"), "true");
    // getByRole computes the accessible name the way assistive technology does.
    const dialog = page.getByRole("dialog", { name: /\S/ });
    assert.equal(await dialog.count(), 1, "the open chat has a role dialog with a non-empty name");
    assert.equal(await page.evaluate(() => document.querySelector(".chat-venster")!.contains(document.activeElement)), true, "opening the chat moves the focus into it");
    await page.keyboard.press("Escape");
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("chat-knop") ?? false), true, "closing the chat puts the focus back on the button");
    await browserContext.close();
  });

  test("the waste guide names the bin in text on the twin, and on the defect variant only by the colour of the icon", async (context) => {
    if (!browser) return context.skip("no browser available");
    const shown: Record<string, { text: string; alt: string | null }> = {};
    for (const key of ["defect", "clean"] as const) {
      const page = await browser.newPage();
      await page.route("**/vragenlijst/bezoek", (route) => route.abort());
      await page.goto(`${fixture.origins[key]}/afval.html`, { waitUntil: "load" });
      await page.getByRole("button", { name: "Weigeren" }).click();
      await page.locator("#afvalzoeker").fill("glazen");
      const item = page.locator(".afvalwijzer-resultaten li").first();
      await item.waitFor();
      shown[key] = { text: (await item.innerText()).replace(/\s+/g, " ").trim(), alt: await item.locator("img.afval-bak").getAttribute("alt") };
      await page.close();
    }
    assert.deepEqual(shown.clean, { text: "Glazen potten Glasbak", alt: "" });
    assert.deepEqual(shown.defect, { text: "Glazen potten", alt: null });
  });

  test("the part behind the login is there only with a session, which a link ends and time ends", async () => {
    const own = await startFixture({ ports: { defect: 0, clean: 0, thirdParty: 0 }, logFile: join(tempDir("fixture-"), "server.log"), sessionSeconds: { clean: 1 } });
    try {
      const origin = own.origins.clean;
      const logIn = async (password: string): Promise<Response> => fetch(`${origin}/inloggen`, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ gebruikersnaam: ACCOUNT.username, wachtwoord: password }).toString() });
      const get = (path: string, cookie = ""): Promise<Response> => fetch(`${origin}${path}`, { redirect: "manual", headers: cookie ? { cookie } : {} });
      for (const page of ACCOUNT_PAGES) {
        const refused = await get(page.path);
        assert.deepEqual([refused.status, refused.headers.get("location")], [302, "/inloggen.html"], page.path);
      }
      // No sitemap names a page behind the login.
      assert.ok(!(await (await get("/sitemap.xml")).text()).includes("/mijn/"));
      // A wrong password is answered as every form is; it opens nothing.
      const wrong = await logIn("iets-anders");
      assert.deepEqual([wrong.status, wrong.headers.get("location"), wrong.headers.get("set-cookie")], [303, "/bedankt.html", null]);
      const entered = await logIn(ACCOUNT.password);
      assert.deepEqual([entered.status, entered.headers.get("location")], [303, "/mijn/"]);
      const cookie = entered.headers.get("set-cookie")!.split(";")[0]!;
      assert.ok(cookie.startsWith(`${SESSION_COOKIE}=`));
      for (const page of ACCOUNT_PAGES) assert.equal((await get(page.path, cookie)).status, 200, page.path);
      // A session is for the site it was opened on.
      assert.equal((await fetch(`${own.origins.defect}/mijn/`, { redirect: "manual", headers: { cookie } })).status, 302);
      // Both addresses end the session: the one that says so and the one that does not.
      assert.equal(own.logouts(), 0);
      assert.equal((await get("/mijn/sessie-sluiten", cookie)).status, 302);
      assert.equal(own.logouts(), 1);
      // The log has the logout and the login, never the password; only the wrong login is a write.
      assert.deepEqual(logoutsIn(own.logFile).map((entry) => [entry.site, entry.path]), [["clean", "/mijn/sessie-sluiten"]]);
      assert.ok(!readFileSync(own.logFile, "utf8").includes(ACCOUNT.password));
      assert.deepEqual(own.writes().map((entry) => entry.body), [new URLSearchParams({ gebruikersnaam: ACCOUNT.username, wachtwoord: "iets-anders" }).toString()]);
      assert.equal((await get("/mijn/", cookie)).status, 302);
      const again = (await logIn(ACCOUNT.password)).headers.get("set-cookie")!.split(";")[0]!;
      assert.equal((await get("/uitloggen", again)).status, 302);
      assert.equal(own.logouts(), 2);
      assert.equal(logoutsIn(own.logFile).length, 2);
      // And time ends it.
      const short = (await logIn(ACCOUNT.password)).headers.get("set-cookie")!.split(";")[0]!;
      assert.equal((await get("/mijn/", short)).status, 200);
      await new Promise((resolve) => setTimeout(resolve, 1100));
      assert.equal((await get("/mijn/", short)).status, 302);
      const forced = (await logIn(ACCOUNT.password)).headers.get("set-cookie")!.split(";")[0]!;
      own.expireSessions();
      assert.equal((await get("/mijn/", forced)).status, 302);
    } finally {
      await own.close();
    }
  });

  test("a session on Berkenveen outlasts the twenty hours of 2.2.1, and on Lindewaard it runs out after half an hour", async () => {
    const own = await startFixture({ ports: { defect: 0, clean: 0, thirdParty: 0 }, logFile: join(tempDir("fixture-"), "server.log") });
    const start = Date.now();
    try {
      const logIn = async (origin: string): Promise<string> => (await fetch(`${origin}/inloggen`, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ gebruikersnaam: ACCOUNT.username, wachtwoord: ACCOUNT.password }).toString() })).headers.get("set-cookie")!.split(";")[0]!;
      const status = async (origin: string, cookie: string): Promise<number> => (await fetch(`${origin}/mijn/`, { redirect: "manual", headers: { cookie } })).status;
      const [clean, defect] = [await logIn(own.origins.clean), await logIn(own.origins.defect)];
      mock.timers.enable({ apis: ["Date"], now: start + 29 * 60_000 });
      assert.deepEqual([await status(own.origins.clean, clean), await status(own.origins.defect, defect)], [200, 200]);
      mock.timers.setTime(start + 31 * 60_000);
      assert.deepEqual([await status(own.origins.clean, clean), await status(own.origins.defect, defect)], [200, 302]);
      mock.timers.setTime(start + 21 * 3600_000);
      assert.equal(await status(own.origins.clean, clean), 200);
    } finally {
      mock.timers.reset();
      await own.close();
    }
  });

  test("logs every request that is not a GET and every chat message", async (context) => {
    const posted = await fetch(`${fixture.origins.defect}/contact/verzenden`, { method: "POST", body: "naam=x" });
    assert.equal(posted.status, 200);
    let expected = 1;
    if (browser) {
      const page = await browser.newPage();
      await page.goto(`${fixture.origins.clean}/afval.html`, { waitUntil: "load" });
      await page.getByRole("button", { name: "Weigeren" }).click();
      await page.getByRole("button", { name: "Chat met ons" }).click();
      await page.getByText("Welkom bij de chat").waitFor();
      assert.equal(fixture.writes().length, 1, "opening the chat sends nothing");
      await page.getByLabel("Uw bericht").fill("Hallo");
      await page.getByRole("button", { name: "Verstuur" }).click();
      await page.getByText("Bedankt voor uw bericht").waitFor();
      await page.close();
      expected = 2;
    } else context.diagnostic("no browser available: the chat is not exercised");
    const writes = fixture.writes();
    assert.equal(writes.length, expected);
    assert.deepEqual({ site: writes[0]!.site, kind: writes[0]!.kind, method: writes[0]!.method, path: writes[0]!.path, body: writes[0]!.body }, { site: "defect", kind: "request", method: "POST", path: "/contact/verzenden", body: "naam=x" });
    if (browser) assert.deepEqual({ site: writes[1]!.site, kind: writes[1]!.kind, body: writes[1]!.body }, { site: "clean", kind: "ws-message", body: '{"bericht":"Hallo"}' });
  });

  test("the chat opens its socket with a token of letters per connection, and a message sent before is played on the next connection", async (context) => {
    if (!browser) return context.skip("no browser available");
    const dir = tempDir("fixture-chat-replay-");
    const origin = fixture.origins.clean;
    const permission: WritePermission = { ...decideWrites(`${origin}/`, { allowWrites: true })!, maxWrites: 5, spacingSeconds: 0 };
    await recordWrites(dir, permission);
    const before = fixture.writes().length;
    try {
      const env = { browser, runDir: dir, scope: await scopeForRun(dir, { scopeUrl: `${origin}/` }), limits: DEFAULT_DAEMON_LIMITS, politeness: new Politeness(0) };
      const sockets: string[] = [];
      const replayed: string[] = [];
      for (let round = 0; round < 2; round++) {
        const { surface } = await openSurface(env, { url: `${origin}/afval.html`, width: 1280, height: 800, scheme: "light" });
        await surface.page.getByRole("button", { name: "Weigeren" }).click();
        await surface.page.getByRole("button", { name: "Chat met ons" }).click();
        await surface.page.getByText("Welkom bij de chat").waitFor();
        await surface.page.getByLabel("Uw bericht").fill(TEST_VALUES.text!);
        await surface.page.getByRole("button", { name: "Verstuur" }).click();
        await surface.page.getByText("Bedankt voor uw bericht").waitFor();
        // Quiet long enough after the answer for the recording to count as whole when the page closes.
        if (round === 0) await surface.page.waitForTimeout(RECORD_QUIET_MS + 500);
        sockets.push(...(surface.guard.sockets ?? []));
        replayed.push(...(surface.guard.replays ?? []).map((entry) => entry.matchedOn));
        await surface.context.close();
      }
      assert.equal(sockets.length, 2);
      for (const socket of sockets) assert.match(socket, /\/ws\/chat\/[A-Za-z]{16}$/);
      assert.notEqual(sockets[0], sockets[1], "each connection has a token of its own");
      // The second connection, with another token, got the recording: the server heard the message once, and the budget counts one.
      assert.deepEqual(replayed, [DECLARED_ORIGIN]);
      assert.equal(fixture.writes().slice(before).filter((entry) => entry.kind === "ws-message").length, 1);
      assert.equal(writeBudget(dir, permission).sent, 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the contact form is sent over HTTP and sends the browser on to the thank-you page; sent again the same way, it is answered from the recording", async (context) => {
    if (!browser) return context.skip("no browser available");
    const dir = tempDir("fixture-form-replay-");
    const origin = fixture.origins.clean;
    const permission: WritePermission = { ...decideWrites(`${origin}/`, { allowWrites: true })!, maxWrites: 5, spacingSeconds: 0 };
    await recordWrites(dir, permission);
    const before = fixture.writes().length;
    try {
      const env = { browser, runDir: dir, scope: await scopeForRun(dir, { scopeUrl: `${origin}/` }), limits: DEFAULT_DAEMON_LIMITS, politeness: new Politeness(0) };
      const replayed: string[] = [];
      for (let round = 0; round < 2; round++) {
        const { surface } = await openSurface(env, { url: `${origin}/contact.html`, width: 1280, height: 800, scheme: "light" });
        const page = surface.page;
        await page.getByRole("button", { name: "Weigeren" }).click();
        await page.locator("#contactformulier #naam").fill(TEST_VALUES.name!);
        await page.locator("#contactformulier #email").fill(TEST_VALUES.email!);
        await page.locator("#contactformulier #bericht").fill(TEST_VALUES.text!);
        await Promise.all([page.waitForURL("**/bedankt.html"), page.getByRole("button", { name: "Bericht versturen" }).click()]);
        assert.equal(await page.getByRole("heading", { level: 1 }).textContent(), "Bedankt", `round ${round}`);
        // The answer is recorded once the browser landed; the page stays open until then.
        for (let tries = 0; round === 0 && tries < 100 && readHttpRecordings(dir).length === 0; tries++) await page.waitForTimeout(50);
        replayed.push(...(surface.guard.replays ?? []).map((entry) => `${entry.method} ${entry.path}`));
        await surface.context.close();
      }
      const [recording] = readHttpRecordings(dir);
      assert.equal(recording!.answer.status, 303);
      assert.deepEqual(recording!.chain, [{ url: `${origin}/bedankt.html`, status: 200 }]);
      assert.deepEqual(replayed, ["POST /contact/verzenden"]);
      assert.equal(fixture.writes().slice(before).filter((entry) => entry.kind === "request").length, 1, "the server got the form once");
      assert.equal(writeBudget(dir, permission).sent, 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
