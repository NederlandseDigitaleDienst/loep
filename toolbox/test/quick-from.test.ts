/**
 * `quick --from` with a real browser on the testsite: a sealed evaluation of the clean twin, played
 * again on the twin itself and then on the variant with defects, as if that were the next release.
 */
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { startFixture, type FixtureServer } from "../fixtures/serve.ts";
import { gateFiles, quickFrom } from "../src/commands/quick-from.ts";
import { checkSeal, seal } from "../src/commands/verify.ts";
import { canonicalJson } from "../src/lib/canonical.ts";
import { writeManifest } from "../src/lib/manifest.ts";
import { Daemon } from "../src/session/daemon.ts";
import { scopeForRun } from "../src/session/safety.ts";
import type { GateEntry, GateSummary } from "../src/lib/replay-gate.ts";
import { exampleEvaluation } from "./fixtures/example-evaluation.ts";
import { tempDir } from "./temp-dir.ts";

const dir = tempDir("loep-quick-from-");
const LOGO = "css:.partners li:first-child img";
const CLOSE = 'css:[data-keuze="alles"]';
let fixture: FixtureServer;
const servers: Server[] = [];

before(async () => {
  fixture = await startFixture({ ports: { defect: 0, clean: 0, thirdParty: 0 }, logFile: join(dir, "server.log") });
});

after(async () => {
  await fixture.close();
  for (const server of servers) server.close();
  rmSync(dir, { recursive: true, force: true });
});

type Call = (command: string, args?: string[]) => Promise<string>;

/** A finished run on a site, whose criteria rest on what `measure` did in a session. */
async function evaluated(name: string, site: string, paths: string[], measure: (call: Call) => Promise<Record<string, { outcome: "passed" | "failed"; evidence: string[] }>>): Promise<string> {
  const run = join(dir, name);
  mkdirSync(run);
  writeFileSync(join(run, "inventory.json"), canonicalJson({ baseUrl: `${site}/`, origin: site, pages: paths.map((path) => ({ url: `${site}${path}` })) }));
  writeFileSync(join(run, "sample.json"), canonicalJson({ items: paths.map((path) => ({ url: `${site}${path}` })) }));
  writeFileSync(join(run, "manifest.json"), canonicalJson({ steps: [], navigationDelayMs: 0 }));
  const daemon = await Daemon.create(run, await scopeForRun(run, {}), { secondBrowsers: false });
  const evaluation = exampleEvaluation();
  try {
    await daemon.handle({ op: "start", session: "j-1" });
    const found = await measure(async (command, args = []) => {
      const answer = await daemon.handle({ op: "command", session: "j-1", command, args, options: {} });
      assert.equal(answer.ok, true, JSON.stringify(answer.print));
      return String(answer.print.id);
    });
    for (const criterion of evaluation.criteria) {
      const given = found[criterion.id];
      Object.assign(criterion, { outcome: given?.outcome ?? "cantTell", findings: [], observations: given ? [{ checkedNl: "", howNl: "", observedNl: "", evidence: given.evidence }] : [] });
    }
  } finally {
    await daemon.close();
  }
  writeFileSync(join(run, "evaluation.json"), canonicalJson(evaluation));
  await writeManifest(run, { command: "evaluate" });
  return run;
}

const quiet = (): void => undefined;
const of = (summary: GateSummary, id: string): GateEntry => summary.entries.find((entry) => entry.observation === id)!;

test("the testsite: the same on the site of the evaluation, worse on the variant with defects, and the seal holds", { timeout: 600_000 }, async () => {
  const ids: Record<string, string> = {};
  const run = await evaluated("onderzoek", fixture.origins.clean, ["/", "/contact.html"], async (call) => {
    await call("open", ["/"]);
    await call("click", [CLOSE]);
    ids.picture = await call("look");
    ids.walk = await call("taborder");
    ids.after = await call("look");
    ids.logo = await call("name", [LOGO]);
    return { "2.4.7": { outcome: "passed", evidence: [ids.walk] }, "1.1.1": { outcome: "passed", evidence: [ids.logo, "images"] }, "1.3.1": { outcome: "passed", evidence: [ids.picture, ids.after] } };
  });
  await seal(run);

  const same = await quickFrom({ from: run, run: join(dir, "zelfde"), say: quiet });
  assert.deepEqual([same.ok, same.counts], [true, { measured: 3, same: 3, different: 0, unmeasurable: 0, stops: 0 }], JSON.stringify(same.entries));
  assert.equal(same.evaluation.sealed, "whole");
  // What was in view after the walk is not held against what is in view after another one.
  assert.deepEqual(same.skipped.map((entry) => [entry.observation, entry.reason]), [[ids.after, "after-walk"]]);

  const next = await quickFrom({ from: run, run: join(dir, "volgende"), url: `${fixture.origins.defect}/`, say: quiet });
  assert.equal(next.ok, false);
  assert.equal(next.site, `${fixture.origins.defect}/`);
  const walk = of(next, ids.walk!);
  assert.ok(walk.stops && walk.changes.some((change) => change.key === "stops zonder zichtbare focus" && change.kind === "worse"), JSON.stringify(walk));
  // The logo has no words to find it by and stands in another structure there: no longer measured, and never "the same".
  const logo = of(next, ids.logo!);
  assert.deepEqual([logo.status, logo.stops], ["unmeasurable", true], JSON.stringify(logo));
  assert.match(readFileSync(gateFiles(join(dir, "volgende")).markdown, "utf8"), /## Houdt de pipeline tegen/);

  // What was accepted with the gate of last time stops nothing the next time.
  const known = await quickFrom({ from: run, run: join(dir, "bekend"), url: `${fixture.origins.defect}/`, baseline: gateFiles(join(dir, "volgende")).summary, only: ["2.4.7"], say: quiet });
  assert.deepEqual([known.ok, known.entries.map((entry) => entry.known)], [true, [true]]);

  // The evaluation is as it was sealed, and nothing was sent to either site.
  assert.deepEqual((await checkSeal(run))!.problems, []);
  assert.ok(!existsSync(join(run, "quick")) && !existsSync(join(run, "rechecks")));
  assert.deepEqual(fixture.writes(), []);
});

test("a page or a place that is gone is not measurable any more, and a notice that is gone does not hide what is behind it", { timeout: 300_000 }, async () => {
  let release = 1;
  const server = createServer((request, response) => {
    const page = (body: string, status = 200): unknown => response.writeHead(status, { "content-type": "text/html; charset=utf-8" }).end(`<!doctype html><html lang="nl"><title>T</title><body><main><h1>Titel</h1>${body}</main></body></html>`);
    if (request.url === "/weg") return page("", release === 1 ? 200 : 404);
    const notice = '<div id="melding"><button id="sluit" onclick="this.parentNode.remove()">Sluiten</button></div>';
    const item = (words: string, label = ""): string => `<li><a href="/weg"${label}>${words}</a></li>`;
    const news = `<ul>${release === 1 ? "" : item("Brug open")}${item("Dijk dicht")}${item("Sluis dicht", release === 1 ? "" : ' aria-label="Lees meer"')}</ul>`;
    if (request.url === "/") return page(release === 1 ? `${notice}<button id="menu">Menu</button><button id="fout"></button>${news}` : `<button id="menu">Menu</button>${news}`);
    return page("", 404);
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const site = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const ids: Record<string, string> = {};
  const run = await evaluated("weg", site, ["/", "/weg"], async (call) => {
    await call("open", ["/weg"]);
    ids.gone = await call("reflow");
    await call("open", ["/"]);
    await call("click", ["css:#sluit"]);
    await call("state", ["save", "melding-dicht"]);
    // Measured first and gone in the next release: what was measured after it does not need it.
    await call("focus", ["css:#fout"]);
    ids.menu = await call("name", ["css:#menu"]);
    ids.nameless = await call("name", ["css:#fout"]);
    ids.dike = await call("name", ["css:li:nth-of-type(1) a"]);
    ids.lock = await call("name", ["css:li:nth-of-type(2) a"]);
    return { "1.4.10": { outcome: "passed", evidence: [ids.gone] }, "2.4.6": { outcome: "passed", evidence: [ids.menu] }, "2.4.4": { outcome: "passed", evidence: [ids.dike, ids.lock] }, "4.1.2": { outcome: "failed", evidence: [ids.nameless] } };
  });
  writeFileSync(join(run, "site.json"), canonicalJson({ blockers: [{ id: "melding", recipe: "melding-dicht" }], components: [], processes: [] }));

  release = 2;
  const summary = await quickFrom({ from: run, run: join(dir, "na"), say: quiet });
  // An error page scrolls nowhere: without a look at the answer of the server this would be "the same".
  assert.deepEqual([of(summary, ids.gone!).status, of(summary, ids.gone!).stops], ["unmeasurable", true]);
  assert.match(of(summary, ids.gone!).reasonNl!, /HTTP 404/);
  assert.equal(of(summary, ids.menu!).status, "same", JSON.stringify(of(summary, ids.menu!)));
  // The button without a name is gone: perhaps repaired, and that is not for the gate to say.
  assert.deepEqual([of(summary, ids.nameless!).status, of(summary, ids.nameless!).stops], ["unmeasurable", false]);

  // One item more in front of the list: the same links are measured, not what stands at their old places.
  assert.equal(of(summary, ids.dike!).status, "same", JSON.stringify(of(summary, ids.dike!)));
  // Another name is different, and whether it is wrong takes someone who reads it: only --strict stops on it.
  const lock = of(summary, ids.lock!);
  assert.deepEqual([lock.status, lock.stops, lock.changes.map((change) => [change.key, change.kind, change.is])], ["different", false, [["naam", "changed", "Lees meer"]]], JSON.stringify(lock));

  await assert.rejects(quickFrom({ from: run, run: join(dir, "na"), say: quiet }), /is niet leeg/);
  await assert.rejects(quickFrom({ from: run, run: join(dir, "ander"), only: ["1.2.2"], say: quiet }), /niets om te bewaken/);
  await assert.rejects(quickFrom({ from: join(dir, "na"), run: join(dir, "ander"), say: quiet }), /zelf een snelle meting/);
});
