import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { chromium, type Page } from "playwright";
import { login } from "../src/commands/login.ts";
import { addressAfterLateRedirect, landingFellBack, loggedOutReasonNl, LOGIN_SESSION_FILE, type LoginSession } from "../src/lib/login.ts";

// Apps that know only in the page whether there is a session: without one they show the page and,
// a moment later, send the browser elsewhere. The password field is on /idp, the party that logs in.
let server: Server;
let origin: string;
let scratch: string;

const html = (body: string): string => `<!doctype html><html lang="nl"><head><title>App</title></head><body>${body}</body></html>`;
const laterTo = (target: string, check = `document.cookie.includes("sessie=")`): string =>
  `<h1>Overzicht</h1><script>if (!(${check})) setTimeout(() => { location.href = "${target}"; }, 2500);</script>`;
const PAGES: Record<string, string> = {
  "/idp": `<form><label>Wachtwoord <input type="password"></label></form>`,
  "/aanmelden": `<h1>Welkom</h1><a href="/idp">Inloggen met de andere partij</a>`,
  // A button of a design system: the link is drawn in its shadow root, the page itself holds none.
  "/scherm": `<h1>Welkom</h1><x-knop href="/idp" text="Log in"></x-knop><script>customElements.define("x-knop", class extends HTMLElement { connectedCallback() { const root = this.attachShadow({ mode: "open" }); const link = document.createElement("a"); link.href = this.getAttribute("href"); link.textContent = this.getAttribute("text"); root.append(link); } });</script>`,
  // The same with the label in the page, passed into the link through a slot.
  "/scherm-slot": `<h1>Welkom</h1><x-slotknop href="/idp">Inloggen</x-slotknop><script>customElements.define("x-slotknop", class extends HTMLElement { connectedCallback() { const root = this.attachShadow({ mode: "open" }); const link = document.createElement("a"); link.href = this.getAttribute("href"); link.append(document.createElement("slot")); root.append(link); } });</script>`,
  "/cookies": `<h1>Cookies</h1><button>Alle cookies accepteren</button>`,
  "/openbaar": `<h1>Iedereen ziet dit</h1>`,
  "/app/overzicht": laterTo("/aanmelden"),
  "/app/direct": laterTo("/idp"),
  "/app/knop": laterTo("/scherm"),
  "/app/slotknop": laterTo("/scherm-slot"),
  "/app/toestemming": laterTo("/cookies"),
  "/app/geheugen": laterTo("/aanmelden", `sessionStorage.getItem("sessie")`),
};

before(async () => {
  scratch = mkdtempSync(join(tmpdir(), "loep-login-app-"));
  server = createServer((request, response) => {
    const body = PAGES[new URL(request.url ?? "/", "http://x").pathname];
    response.statusCode = body === undefined ? 404 : 200;
    response.setHeader("content-type", "text/html; charset=utf-8");
    response.end(html(body ?? "<h1>Niet gevonden</h1>"));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  rmSync(scratch, { recursive: true, force: true });
});

let runs = 0;
/** Log in the way a person does: type on /idp, then go to the page that was asked for. */
const logInTo = (landing: string, keep: (window: Page) => Promise<void> = async (window) => window.context().addCookies([{ name: "sessie", value: "abc", url: origin }])) =>
  login({
    run: join(scratch, `run-${++runs}`),
    url: `${origin}/aanmelden`,
    role: "beheerder",
    headless: true,
    say: () => undefined,
    act: async (window) => {
      await window.goto(`${origin}/idp`);
      // A person types there: the window looks at the page before it moves on.
      await window.waitForTimeout(500);
      await keep(window);
      await window.goto(`${origin}${landing}`);
    },
  });

test("an app that sends a visitor without a session to its own screen: that screen tells a session that ran out", { timeout: 120_000 }, async () => {
  const done = await logInTo("/app/overzicht");
  assert.equal(done.mark.loginUrl, `${origin}/idp`);
  assert.equal(done.mark.loggedOutUrl, `${origin}/aanmelden`);
  assert.ok(done.mark.loggedOutAfterMs! >= 2000 && done.mark.loggedOutAfterMs! < 5000, String(done.mark.loggedOutAfterMs));
  const stored = JSON.parse(readFileSync(join(scratch, `run-${runs}`, LOGIN_SESSION_FILE), "utf8")) as LoginSession;
  assert.equal(stored.loggedOutUrl, `${origin}/aanmelden`);
  assert.equal(loggedOutReasonNl(done.mark, { asked: `${origin}/app/overzicht`, final: `${origin}/aanmelden`, passwordField: false }), "de site leidde om naar de inlogpagina");
  assert.equal(loggedOutReasonNl(done.mark, { asked: `${origin}/aanmelden`, final: `${origin}/aanmelden`, passwordField: false }), null);

  const browser = await chromium.launch();
  try {
    assert.equal(await landingFellBack(await browser.newPage(), done.mark), "de site leidde om naar de inlogpagina");
    const context = await browser.newContext();
    await context.addCookies([{ name: "sessie", value: "abc", url: origin }]);
    const page = await context.newPage();
    assert.equal(await landingFellBack(page, done.mark), null);
    // A page that loaded long enough ago costs no wait.
    await page.waitForTimeout(4500);
    const started = Date.now();
    await addressAfterLateRedirect(page, done.mark, `${origin}/app/overzicht`);
    assert.ok(Date.now() - started < 500, `waited ${Date.now() - started} ms`);
    // A fresh page asked on another origin in the run is not waited on: only the site of the login sends away late.
    const elsewhere = `${origin.replace("127.0.0.1", "localhost")}/openbaar`;
    await page.goto(elsewhere);
    const other = Date.now();
    await addressAfterLateRedirect(page, done.mark, elsewhere);
    assert.ok(Date.now() - other < 500, `waited ${Date.now() - other} ms on another origin`);
    // A page asked on the site of the login is, also when the browser ended up elsewhere first.
    await page.goto(elsewhere);
    const own = Date.now();
    await addressAfterLateRedirect(page, done.mark, `${origin}/app/overzicht`);
    assert.ok(Date.now() - own >= 2000, `waited only ${Date.now() - own} ms for a page asked on the site of the login`);
  } finally {
    await browser.close();
  }
});

test("an app that sends a visitor without a session to the login page late: the wait is kept, so the fall back is seen later", { timeout: 120_000 }, async () => {
  const done = await logInTo("/app/direct");
  assert.equal(done.mark.loggedOutUrl, undefined);
  assert.ok(done.mark.loggedOutAfterMs! >= 2000, String(done.mark.loggedOutAfterMs));
  const browser = await chromium.launch();
  try {
    assert.equal(await landingFellBack(await browser.newPage(), done.mark), "de site leidde om naar de inlogpagina");
  } finally {
    await browser.close();
  }
});

test("an app whose own screen has its login button in a shadow root: that screen is found", { timeout: 120_000 }, async () => {
  const done = await logInTo("/app/knop");
  assert.equal(done.mark.loggedOutUrl, `${origin}/scherm`);
  const slotted = await logInTo("/app/slotknop");
  assert.equal(slotted.mark.loggedOutUrl, `${origin}/scherm-slot`);
});

test("a page that sends a visitor without a session to a cookie wall, or stays, is refused", { timeout: 120_000 }, async () => {
  await assert.rejects(logInTo("/app/toestemming"), /is ook zonder inlog te zien.*Er is niets bewaard/s);
  await assert.rejects(logInTo("/openbaar"), /is ook zonder inlog te zien.*Er is niets bewaard/s);
});

test("a session that lives only in the tab is refused, since a new window would be logged out at once", { timeout: 120_000 }, async () => {
  await assert.rejects(
    logInTo("/app/geheugen", async (window) => void (await window.evaluate(() => sessionStorage.setItem("sessie", "abc")))),
    /houdt niet in een nieuw browservenster/,
  );
});
