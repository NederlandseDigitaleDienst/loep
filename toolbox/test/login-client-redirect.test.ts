import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { chromium } from "playwright";
import { login } from "../src/commands/login.ts";
import { landingFellBack, loggedOutReasonNl, LOGIN_SESSION_FILE, type LoginSession } from "../src/lib/login.ts";

// An app that knows only in the page whether there is a session: without one it shows the page,
// then sends the browser to its own screen with a button that logs in elsewhere. The password
// field is on the page of the other party, here /idp.
let server: Server;
let origin: string;
let scratch: string;

const page = (body: string): string => `<!doctype html><html lang="nl"><head><title>App</title></head><body>${body}</body></html>`;

before(async () => {
  scratch = mkdtempSync(join(tmpdir(), "loep-login-app-"));
  server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://x").pathname;
    response.setHeader("content-type", "text/html; charset=utf-8");
    if (path === "/idp") return void response.end(page(`<form><label>Wachtwoord <input type="password"></label></form>`));
    if (path === "/aanmelden") return void response.end(page(`<h1>Inloggen</h1><a href="/idp">Inloggen met de andere partij</a>`));
    if (path === "/app/overzicht") {
      return void response.end(page(`<h1>Overzicht</h1><script>
        if (!document.cookie.includes("sessie=")) setTimeout(() => { location.href = "/aanmelden"; }, 2500);
      </script>`));
    }
    response.statusCode = 404;
    response.end(page("<h1>Niet gevonden</h1>"));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  rmSync(scratch, { recursive: true, force: true });
});

test("an app that sends a visitor without a session away in the page itself: the screen it sends to tells a session that ran out", { timeout: 120_000 }, async () => {
  const run = join(scratch, "run");
  const done = await login({
    run,
    url: `${origin}/aanmelden`,
    role: "beheerder",
    headless: true,
    say: () => undefined,
    act: async (window) => {
      await window.goto(`${origin}/idp`);
      // A person types there: the window looks at the page before it moves on.
      await window.waitForTimeout(500);
      await window.context().addCookies([{ name: "sessie", value: "abc", url: origin }]);
      await window.goto(`${origin}/app/overzicht`);
    },
  });
  assert.equal(done.mark.loginUrl, `${origin}/idp`);
  assert.equal(done.mark.landingUrl, `${origin}/app/overzicht`);
  assert.equal(done.mark.loggedOutUrl, `${origin}/aanmelden`);
  assert.equal((JSON.parse(readFileSync(join(run, LOGIN_SESSION_FILE), "utf8")) as LoginSession).loggedOutUrl, `${origin}/aanmelden`);

  assert.equal(loggedOutReasonNl(done.mark, { asked: `${origin}/app/overzicht`, final: `${origin}/aanmelden`, passwordField: false }), "de site leidde om naar de inlogpagina");
  assert.equal(loggedOutReasonNl(done.mark, { asked: `${origin}/aanmelden`, final: `${origin}/aanmelden`, passwordField: false }), null);

  // A browser without the session falls back once the page sent it away; with the session it stays.
  const browser = await chromium.launch();
  try {
    const anonymous = await browser.newPage();
    assert.equal(await landingFellBack(anonymous, done.mark), "de site leidde om naar de inlogpagina");
    const context = await browser.newContext();
    await context.addCookies([{ name: "sessie", value: "abc", url: origin }]);
    assert.equal(await landingFellBack(await context.newPage(), done.mark), null);
  } finally {
    await browser.close();
  }
});

test("a page that stays where it is without a session is still refused", { timeout: 120_000 }, async () => {
  await assert.rejects(
    login({ run: join(scratch, "open"), url: `${origin}/aanmelden`, headless: true, say: () => undefined, act: async (window) => void (await window.goto(`${origin}/aanmelden`)) }),
    /inlogpagina zelf|ook zonder inlog te zien/,
  );
});
