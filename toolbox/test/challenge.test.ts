import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser } from "playwright";
import { launchBrowser, newContext } from "../src/browser/session.ts";
import { challengesNl } from "../src/lib/challenge.ts";
import { challengesOfSweep, fixedReadsLog, setRunReads } from "../src/lib/reads.ts";
import { Daemon } from "../src/session/daemon.ts";
import type { Observation } from "../src/session/observations.ts";
import { startServer, type FixtureServer } from "./fixtures/session-site/server.ts";

let site: FixtureServer;
let run: string;
let daemon: Daemon;
let browser: Browser;

before(async () => {
  site = await startServer();
  run = mkdtempSync(join(tmpdir(), "loep-challenge-"));
  // The inventory found /form.html only as a window embedded on /choose.html.
  const pages = [
    { url: `${site.origin}/`, foundVia: [] },
    { url: `${site.origin}/form.html`, foundVia: [`iframe:${site.origin}/choose.html`] },
  ];
  writeFileSync(join(run, "inventory.json"), JSON.stringify({ baseUrl: `${site.origin}/`, origin: site.origin, pages }));
  daemon = await Daemon.create(run, { hosts: [new URL(site.origin).host], baseUrl: `${site.origin}/`, strict: false }, { navigationDelayMs: 50, maxSessions: 9, secondBrowsers: false });
  browser = await launchBrowser();
});

after(async () => {
  await browser.close();
  await daemon.close();
  await site.close();
  rmSync(run, { recursive: true, force: true });
});

async function open(session: string, address: string): Promise<{ print: Record<string, unknown>; record: Observation }> {
  assert.equal((await daemon.handle({ op: "start", session })).ok, true);
  const response = await daemon.handle({ op: "command", session, command: "open", args: [address], options: {} });
  assert.equal(response.ok, true, JSON.stringify(response.print));
  const print = response.print as Record<string, unknown> & { id: string };
  const nr = print.id.slice(print.id.lastIndexOf("-") + 1);
  return { print, record: JSON.parse(readFileSync(join(run, "observations", session, `${nr}.json`), "utf8")) as Observation };
}

const posted = (path: string): number => site.requests.filter((request) => request.method === "POST" && request.path === path).length;
const CHECK = "/cdn-cgi/challenge-platform/h/b/flow/test";
const OTHER = "/cdn-cgi/challenge-platform/opdracht";
const FORM = "/cdn-cgi/challenge-platform/h/b/flow/form";

test("Cloudflare's check passes in a session only on a host that answers through Cloudflare, and a form next to it stays held back", async () => {
  site.requests.length = 0;
  const plain = await open("plain", "/challenge.html");
  assert.deepEqual(plain.record.blocked.map((entry) => `${entry.method} ${new URL(entry.url).pathname}`).sort(), [`POST ${CHECK}`, `POST ${OTHER}`, "POST /submit"]);
  assert.equal(plain.record.challenges, undefined);
  assert.equal(posted(CHECK), 0, "a host that does not answer through Cloudflare gets nothing");

  const behind = await open("cloudflare", "/challenge.html?cloudflare");
  assert.deepEqual(behind.record.blocked.map((entry) => `${entry.method} ${new URL(entry.url).pathname}`).sort(), [`POST ${OTHER}`, "POST /submit"]);
  assert.deepEqual(behind.record.challenges?.map((entry) => `${entry.method} ${new URL(entry.url).pathname}`), [`POST ${CHECK}`]);
  assert.match(String(behind.print.challenge), /^1 verzoek van de controle van Cloudflare tegen robots doorgelaten \(127\.0\.0\.1\)/);
  assert.equal(posted(CHECK), 1);
  assert.equal(posted("/submit"), 0, "the form of the site is not sent");
  assert.equal(posted(OTHER), 0, "a path under the platform that is no part of the check is not sent");
});

test("a ray id alone, or a form to the path of the check, opens nothing past the guard for sending (#914)", async () => {
  site.requests.length = 0;
  // A server that passes on cf-ray without being Cloudflare: the check is held back as on any host.
  const rayOnly = await open("cf-ray-alone", "/challenge.html?cf-ray");
  assert.ok(rayOnly.record.blocked.some((entry) => entry.method === "POST" && new URL(entry.url).pathname === CHECK), JSON.stringify(rayOnly.record.blocked));
  assert.equal(rayOnly.record.challenges, undefined);
  assert.equal(posted(CHECK), 0);
  // Behind Cloudflare, a form that posts to the path of the check is still a form of the page.
  await open("challenge-form", "/challenge-form.html?cloudflare");
  assert.equal(await until(() => posted(FORM) > 0), false, "the form is not sent");
  assert.ok(site.requests.some((request) => request.path === "/challenge-form.html"), "the page itself loaded");
});

test("the sweep lets Cloudflare's check through on the same terms, and notes what passed for the report (#914)", async () => {
  site.requests.length = 0;
  const sweep = mkdtempSync(join(tmpdir(), "loep-challenge-sweep-"));
  // As the command line does for a command of the sweep: what passes past the budget is noted in the run.
  setRunReads([], null, fixedReadsLog(sweep, "collect"));
  try {
    for (const [address, check] of [["/challenge.html", "Controle: tegengehouden."], ["/challenge.html?cloudflare", "Controle: ontvangen."]] as const) {
      const context = await newContext(browser, { writes: null, reads: [] });
      try {
        const page = await context.newPage();
        await page.goto(`${site.origin}${address}`);
        await page.waitForFunction(() => !document.body.textContent!.includes("bezig"));
        assert.equal(await page.textContent("#check"), check, address);
        assert.equal(await page.textContent("#form"), "Formulier: tegengehouden.", address);
        assert.equal(await page.textContent("#other"), "Ander pad: tegengehouden.", address);
      } finally {
        await context.close();
      }
    }
    assert.equal(posted(CHECK), 1);
    assert.equal(posted("/submit"), 0);
    assert.equal(posted(OTHER), 0);
    assert.deepEqual(challengesOfSweep(sweep).map((entry) => `${entry.method} ${new URL(entry.url).pathname}`), [`POST ${CHECK}`]);
    assert.match(challengesNl(challengesOfSweep(sweep)) ?? "", /één verzoek van die controle ging door zonder van het budget voor versturen af te gaan, naar 127\.0\.0\.1/);
  } finally {
    setRunReads([], null, null);
    rmSync(sweep, { recursive: true, force: true });
  }
});

const SOCKET_CHECK = "/cdn-cgi/challenge-platform/h/b/w";
const until = async (met: () => boolean): Promise<boolean> => {
  for (let tries = 0; tries < 40 && !met(); tries++) await new Promise((resolve) => setTimeout(resolve, 50));
  return met();
};

test("the socket of Cloudflare's check carries what the page says only on a host that answers through Cloudflare (#489)", async () => {
  site.socketMessages.length = 0;
  await open("socket-plain", "/challenge-socket.html");
  // A look afterwards reports what happened since the page opened.
  const plain = await daemon.handle({ op: "command", session: "socket-plain", command: "look", args: [], options: {} });
  assert.equal(plain.ok, true, JSON.stringify(plain.print));
  assert.deepEqual(site.socketMessages, [], "a host that does not answer through Cloudflare gets nothing over the socket");

  const behind = await open("socket-cloudflare", "/challenge-socket.html?cloudflare");
  assert.equal(await until(() => site.socketMessages.length > 0), true, "the check arrives");
  assert.deepEqual(site.socketMessages, ["controle"]);
  assert.equal(behind.record.blocked.some((entry) => entry.url.includes(SOCKET_CHECK)), false, JSON.stringify(behind.record.blocked));
});

test("the sweep passes the socket of Cloudflare's check on the same terms, and counts what a page says on another socket", async () => {
  site.socketMessages.length = 0;
  for (const [address, check, blocked] of [["/challenge-socket.html", "Controle: nog geen antwoord.", 1], ["/challenge-socket.html?cloudflare", "Controle: ontvangen.", 0]] as const) {
    const guard = { active: true, blocked: 0 };
    const context = await newContext(browser, { writes: null, reads: [] }, guard);
    try {
      const page = await context.newPage();
      await page.goto(`${site.origin}${address}`);
      if (blocked === 0) await page.waitForFunction(() => document.body.textContent!.includes("ontvangen"));
      else assert.equal(await until(() => guard.blocked > 0), true, "the message is held back");
      assert.equal(await page.textContent("#check"), check, address);
      assert.equal(guard.blocked, blocked, address);
    } finally {
      await context.close();
    }
  }
  assert.deepEqual(site.socketMessages, ["controle"]);
});

test("without --strict a read with GET to a host outside the scope passes from the page and from an embedded window alike, as a player fetches its stream", async () => {
  site.requests.length = 0;
  const opened = await open("stream", "/player-host.html");
  const reads = site.requests.filter((request) => request.host === "localhost").map((request) => `${request.method} ${request.path}`).sort();
  assert.deepEqual(reads, ["GET /stream-frame.txt", "GET /stream-page.txt"]);
  assert.equal(opened.record.blocked.some((entry) => entry.url.startsWith(site.otherOrigin)), false, JSON.stringify(opened.record.blocked));
});

test("with --strict neither the page nor an embedded window reads from a host outside the scope, and both are noted as held back", async () => {
  const strictRun = mkdtempSync(join(tmpdir(), "loep-challenge-strict-"));
  writeFileSync(join(strictRun, "inventory.json"), JSON.stringify({ baseUrl: `${site.origin}/`, origin: site.origin, pages: [{ url: `${site.origin}/`, foundVia: [] }] }));
  const strict = await Daemon.create(strictRun, { hosts: [new URL(site.origin).host], baseUrl: `${site.origin}/`, strict: true }, { navigationDelayMs: 50, maxSessions: 2, secondBrowsers: false });
  try {
    site.requests.length = 0;
    assert.equal((await strict.handle({ op: "start", session: "streng" })).ok, true);
    const response = await strict.handle({ op: "command", session: "streng", command: "open", args: ["/player-host.html"], options: {} });
    assert.equal(response.ok, true, JSON.stringify(response.print));
    assert.deepEqual(site.requests.filter((request) => request.host === "localhost"), [], "the host outside the scope was asked nothing");
    assert.ok(site.requests.some((request) => request.path === "/stream-player.html"), "the embedded window in the scope itself loads");
    const blocked = (response.print.blocked as string[] | undefined) ?? [];
    for (const path of ["/stream-page.txt", "/stream-frame.txt"]) assert.ok(blocked.includes(`scope: GET ${site.otherOrigin}${path}`), JSON.stringify(blocked));
  } finally {
    await strict.close();
    rmSync(strictRun, { recursive: true, force: true });
  }
});

test("a window that the inventory found only embedded is opened with the page around it as referer", async () => {
  site.requests.length = 0;
  await open("frame", "/form.html");
  await open("page", "/");
  const loads = site.requests.filter((request) => request.method === "GET" && (request.path === "/form.html" || request.path === "/"));
  assert.deepEqual(loads.map((request) => [request.path, request.referer]), [
    ["/form.html", `${site.origin}/choose.html`],
    ["/", ""],
  ]);
});
