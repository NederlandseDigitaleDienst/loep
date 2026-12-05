import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { launchBrowser } from "../src/browser/session.ts";
import { Blockade, BLOCKADES_FILE, blockadesNl, readBlockades, siteOutageNl, siteRefusalNl, type BlockadeEntry } from "../src/session/blockade.ts";
import { isChallengePage, visitAllows } from "../src/session/probe.ts";

/**
 * A site that answers a plain request and treats the browser differently, as a bot filter does: what it does with a
 * navigation of the browser is set per test. A browser sends `sec-fetch-mode: navigate` with a navigation; a plain
 * request of node does not.
 */
type Mode = "challenge" | "busy" | "clears" | "fine" | "sends";
let mode: Mode = "fine";
let server: Server;
let origin: string;
const seen: { method: string; path: string; browser: boolean }[] = [];
const runs: string[] = [];

const page = (title: string, body = ""): string => `<!doctype html><html lang="nl"><head><meta charset="utf-8"><title>${title}</title></head><body><h1>${title}</h1>${body}</body></html>`;

before(async () => {
  server = createServer((request: IncomingMessage, response) => {
    const browser = request.headers["sec-fetch-mode"] === "navigate";
    seen.push({ method: request.method ?? "GET", path: request.url ?? "/", browser });
    request.resume();
    const html = (status: number, body: string, headers: Record<string, string> = {}): void => {
      response.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", ...headers });
      response.end(body);
    };
    if (request.method !== "GET" && request.method !== "HEAD") return html(200, "ok");
    if (!browser) return html(200, page("Welkom"));
    if (mode === "challenge") return html(403, page("Just a moment..."), { "cf-mitigated": "challenge" });
    if (mode === "busy") return html(503, page("Tijdelijk niet beschikbaar"));
    if (mode === "clears") {
      if (/(?:^|;\s*)passed=1/.test(request.headers.cookie ?? "")) return html(200, page("Welkom"));
      return html(403, page("Just a moment...", `<script>document.cookie = "passed=1; path=/"; setTimeout(() => location.reload(), 300);</script>`), { "cf-mitigated": "challenge" });
    }
    // A page that sends by itself as it loads: the visit lets nothing through that could change the site.
    if (mode === "sends") return html(200, page("Welkom", `<form method="post" action="/verstuur"><input name="a" value="1"></form><script>fetch("/meting", { method: "POST", body: "x" }).catch(() => {}); document.forms[0].submit();</script>`));
    return html(200, page("Welkom"));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  origin = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  for (const dir of runs) rmSync(dir, { recursive: true, force: true });
});

function newRun(): string {
  const dir = mkdtempSync(join(tmpdir(), "loep-probe-"));
  runs.push(dir);
  return dir;
}

/** A run in which the session process noted an outage or a refusal whose pause is over. */
function runWithPauseOver(reason: "outage" | "refused", at = origin): string {
  const run = newRun();
  const entry: BlockadeEntry = { origin: at, reason, at: new Date(Date.now() - 400_000).toISOString(), until: new Date(Date.now() - 100_000).toISOString(), url: `${at}/`, ...(reason === "refused" ? { status: 403, probeUrl: `${at}/` } : {}) };
  writeFileSync(join(run, BLOCKADES_FILE), JSON.stringify({ origins: [entry] }));
  return run;
}

test("a site that answers a plain request but shows the browser a check against robots is not back after an outage (#793)", async () => {
  mode = "challenge";
  const run = runWithPauseOver("outage");
  const before = seen.length;
  // What pending asks: the probe of the outage, with a browser of its own.
  assert.match((await siteOutageNl(run)) ?? "", /^storing van de site: /, "the outage stays: a session would get the check, not a page");
  const entries = readBlockades(run);
  assert.equal(entries.length, 2, "the probe noted the next, longer pause");
  assert.equal(entries[0]!.back, undefined);
  // One plain request and one navigation of the browser, nothing more.
  const asked = seen.slice(before).filter((entry) => entry.method === "GET");
  assert.deepEqual(asked.map((entry) => entry.browser), [false, true]);
});

test("a site that answers the browser with 503 is not back either, and neither is one that refuses the run with a check (#793)", async () => {
  mode = "busy";
  const down = runWithPauseOver("outage");
  assert.match((await siteOutageNl(down)) ?? "", /^storing van de site: /);
  assert.equal(readBlockades(down)[0]!.back, undefined);
  mode = "challenge";
  const refusing = runWithPauseOver("refused");
  assert.match((await siteRefusalNl(refusing)) ?? "", /^de site weigert deze run: /, "a plain request with the headers of a browser no longer counts as allowed");
  assert.equal(readBlockades(refusing)[0]!.back, undefined);
});

test("a check against robots that lets the browser through after a moment is back, and the run says it was found in the browser", async () => {
  mode = "clears";
  const run = runWithPauseOver("outage");
  assert.equal(await siteOutageNl(run), null);
  const [entry] = readBlockades(run);
  assert.ok(entry!.back);
  assert.equal(entry!.backBy, "browser");
  assert.match(blockadesNl(run)[0]!, /; de site antwoordde weer om \d\d:\d\d, bij een bezoek in de browser\. In die tijd is daar niets gevraagd\.$/);
});

test("the visit after a pause sends nothing that could change the site, also when the page itself tries to", async () => {
  mode = "sends";
  const run = runWithPauseOver("outage");
  const before = seen.length;
  assert.equal(await siteOutageNl(run), null, "the page loaded: the site is back");
  assert.deepEqual(seen.slice(before).filter((entry) => entry.method !== "GET" && entry.method !== "HEAD"), [], "no form and no POST of the page reached the site");
});

test("a site that gets no answer to the plain request stays down, and no browser is started for it", async () => {
  // A port nobody listens on: the connection fails.
  const closed = createServer();
  await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
  const address = closed.address();
  const gone = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  await new Promise<void>((resolve) => closed.close(() => resolve()));
  const run = runWithPauseOver("outage", gone);
  let launched = 0;
  const blockade = new Blockade(run, Date.now, undefined, undefined, {
    launch: async () => {
      launched++;
      return launchBrowser();
    },
  });
  assert.equal((await blockade.outages()).length, 1);
  assert.equal(launched, 0, "the cheap request decided: no browser for a site that is gone");
});

test("when the browser itself fails, the plain request decides and the run says the site was found back only outside the browser", async () => {
  mode = "challenge";
  const run = runWithPauseOver("outage");
  const blockade = new Blockade(run, Date.now, undefined, undefined, {
    launch: async () => {
      throw new Error("no browser on this machine");
    },
  });
  assert.deepEqual(await blockade.outages(), []);
  const [entry] = readBlockades(run);
  assert.equal(entry!.backBy, "request");
  assert.match(blockadesNl(run)[0]!, /; de site antwoordde weer om \d\d:\d\d, maar dat bleek alleen uit een verzoek buiten de browser\. In die tijd is daar niets gevraagd\.$/);
});

test("what a visit of the browser counts as a page a session can measure", () => {
  const visit = (status: number | null, headers: Record<string, string> = {}, title = "Welkom") => ({ status, headers, title });
  assert.equal(visitAllows(visit(200)), true);
  assert.equal(visitAllows(visit(404)), true, "a missing address is still the site answering the browser");
  assert.equal(visitAllows(visit(null)), false, "no answer");
  for (const status of [429, 500, 502, 503, 504]) assert.equal(visitAllows(visit(status)), false, `${status} is a site that is busy or down`);
  assert.equal(visitAllows(visit(403)), false);
  assert.equal(visitAllows(visit(401, { "www-authenticate": "Basic" })), true, "a login challenge is the site asking for credentials");
  assert.equal(visitAllows(visit(204)), false, "what the guard answers for a navigation it held back");
  assert.equal(visitAllows(visit(200, { "cf-mitigated": "challenge" })), false);
  assert.equal(visitAllows(visit(200, {}, "Just a moment...")), false);
  assert.equal(isChallengePage(visit(200, {}, "Een ogenblik geduld...")), true);
  assert.equal(isChallengePage(visit(200, {}, "Een moment voor uw zorgverzekering")), false);
});
