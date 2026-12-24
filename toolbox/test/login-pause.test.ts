import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { briefPending, instrumentPending, instrumentTasks, siteSeen, skip } from "../src/commands/instrument-tasks.ts";
import type { LoginMark } from "../src/lib/login.ts";
import type { RunData } from "../src/lib/rundata.ts";
import { indexObservations } from "../src/lib/verdict.ts";
import { Blockade, blockadesNl, isLasting, loginExpiredNl, newestPerOrigin, readBlockades } from "../src/session/blockade.ts";
import { coveredPage, coveredRun } from "./fixtures/covered-run.ts";
import { tempDir } from "./temp-dir.ts";

const SITE = "https://www.example.nl";
const HOME = `${SITE}/`;
const LOGGED_IN = "2026-12-01T08:00:00.000Z";
const at = (time: string) => () => Date.parse(`2026-12-01T${time}:00.000Z`);

function logIn(dir: string, loggedInAt: string): void {
  const login: LoginMark = { origin: SITE, loginUrl: `${SITE}/inloggen`, landingUrl: `${SITE}/mijn/`, role: "aanvrager", loggedInAt };
  writeFileSync(join(dir, "manifest.json"), JSON.stringify({ steps: [], login }));
}

function runDir(loggedInAt: string | null = LOGGED_IN): string {
  const dir = tempDir("loep-login-pause-");
  after(() => rmSync(dir, { recursive: true, force: true }));
  if (loggedInAt) logIn(dir, loggedInAt);
  return dir;
}

test("a login that ran out is noted once, refuses no request and is no refusal of the site", () => {
  const dir = runDir();
  const blockade = new Blockade(dir, at("14:00"));
  assert.equal(blockade.loginExpired()!.at, "2026-12-01T14:00:00.000Z");
  // Another process, a minute later: the same login.
  new Blockade(dir, at("14:01")).loginExpired();
  const entries = readBlockades(dir);
  assert.deepEqual(entries.map((entry) => [entry.reason, entry.origin, entry.url]), [["login", SITE, `${SITE}/mijn/`]]);
  assert.equal(blockade.refuses(HOME), null, "public pages can still be measured, and the login page has to open");
  assert.equal(isLasting(entries[0]!), false);
  assert.equal(newestPerOrigin(entries).size, 0);
  assert.deepEqual(blockadesNl(dir), []);
  // It ran out again after a new login: that is a new note, and the old one ended with the login.
  logIn(dir, "2026-12-01T15:00:00.000Z");
  new Blockade(dir, at("20:00")).loginExpired();
  assert.deepEqual(readBlockades(dir).map((entry) => entry.back ?? null).sort(), ["2026-12-01T15:00:00.000Z", null]);
});

test("a run without a login notes nothing, and pending asks nothing for it", async () => {
  const dir = runDir(null);
  assert.equal(new Blockade(dir).loginExpired(), null);
  assert.deepEqual(readBlockades(dir), []);
  assert.equal(await loginExpiredNl(dir, () => assert.fail("no visit")), null);
});

test("the session as it is now decides: a new login or a mistake of the site ends the pause, a session that does not hold keeps it", async () => {
  const dir = runDir();
  new Blockade(dir, at("14:00")).loginExpired();
  assert.match((await loginExpiredNl(dir, async () => false))!, /^de inlogsessie is verlopen: https:\/\/www\.example\.nl toont sinds 2026-12-01 /);
  // A site that goes past its login party on every visit comes back here after each login: say so, or a person keeps logging in.
  assert.match((await loginExpiredNl(dir, async () => false))!, /Komt deze melding direct na een nieuwe inlog terug, log dan niet nog eens in: loep kan de bewaarde sessie op deze site niet gebruiken$/);
  assert.ok(await loginExpiredNl(dir, async () => null), "no answer says nothing, so it stays as it was");
  assert.ok(await loginExpiredNl(dir, () => Promise.reject(new Error("kapot"))));
  assert.equal(readBlockades(dir)[0]!.back, undefined);
  assert.equal(await loginExpiredNl(dir, async () => true), null);
  assert.ok(readBlockades(dir)[0]!.back);
  assert.equal(await loginExpiredNl(dir, () => assert.fail("it ended: nothing to ask")), null);
});

test("pending names it to the workflow as long as an agent would start, and a session that ran into it counts no attempt", async () => {
  const dir = runDir();
  const run = coveredRun([coveredPage("P1", HOME)], {
    dir,
    inventory: { baseUrl: HOME } as unknown as RunData["inventory"],
    writes: null,
    siteModel: { version: 1, baseUrl: HOME, pageTypes: [{ id: "start", descriptionNl: "De startpagina.", representative: HOME, pages: [HOME] }], blockers: [], components: [], processes: [], frames: [], notesNl: [] },
  });
  const options = { run, only: ["1.4.11"], buildDossier: () => ({ legend: { P1: {} }, evidence: { contrast: {} } }) };
  await instrumentTasks(dir, options);
  await skip(dir, { pageType: "start" }, "Voor deze test is geen rondgang nodig.");
  await instrumentTasks(dir, options);
  assert.equal((await instrumentPending(dir)).loginExpired, undefined);

  // Without a session file the session cannot hold, so no browser is asked.
  new Blockade(dir).loginExpired();
  const pending = await instrumentPending(dir);
  assert.match(pending.loginExpired!, /^de inlogsessie is verlopen: /);
  assert.ok(pending.noteNl.startsWith(`${pending.loginExpired}. `));
  assert.equal(briefPending(pending).loginExpired, pending.loginExpired);
  assert.equal(pending.judges.length, 1, "the work that is open stays open");

  // Three sessions that ran into it: three times free, where three that stopped by themselves would count an attempt.
  const record = (name: string, entry: Record<string, unknown>): void => {
    mkdirSync(join(dir, "observations", name), { recursive: true });
    writeFileSync(join(dir, "observations", name, "session.json"), JSON.stringify({ startedAt: new Date().toISOString(), commands: 1 }));
    writeFileSync(join(dir, "observations", name, "0001.json"), JSON.stringify({ id: `${name}-0001`, command: "open", error: null, state: { id: "s1", start: { url: HOME }, steps: [] }, target: null, page: null, result: null, blocked: [], ...entry }));
  };
  const blocked = [{ at: new Date().toISOString(), kind: "login", method: "GET", url: `${SITE}/mijn/`, resourceType: "document" }];
  record("b-1411", { blocked });
  assert.deepEqual(await siteSeen(dir, ["judges:1.4.11"]), ["judges:1.4.11"]);
  for (const name of ["b-1411-2", "b-1411-3"]) record(name, { blocked });
  await instrumentTasks(dir, options);
  const [judge] = (await instrumentPending(dir)).judges;
  assert.deepEqual([judge!.session, judge!.attempts, judge!.stalled], ["b-1411-4", 0, undefined]);

  // Nothing left to measure: nobody has to log in for that.
  await skip(dir, { criterion: "1.4.11" }, "Voor deze test is geen oordeel nodig.");
  await instrumentTasks(dir, options);
  await skip(dir, { criterion: "1.4.11", round: "finish" }, "Voor deze test is geen oordeel nodig.");
  const done = await instrumentPending(dir);
  assert.deepEqual([done.phase, done.loginExpired], ["done", undefined]);
});

test("a login that ran out does not let an agent write that the site did not answer", () => {
  const record = { id: "a-1", command: "open", error: "de inlogsessie is verlopen: ...", state: null, result: null };
  const login = { ...record, blockades: [{ reason: "login" }], blocked: [{ kind: "login" }] };
  const outage = { ...record, blockades: [{ reason: "outage" }] };
  assert.equal(indexObservations([login]).get("a-1")!.unanswered ?? false, false);
  assert.equal(indexObservations([outage]).get("a-1")!.unanswered, true);
});
