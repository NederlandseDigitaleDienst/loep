import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { checkGate, gate } from "../src/commands/gate.ts";
import { sha256File, writeJson } from "../src/lib/canonical.ts";
import { tempDir } from "./temp-dir.ts";

// A run with a complete sweep of nothing: what the gate says here depends on the site model alone.
const url = "https://example.test/";
const MODEL = { version: 1, baseUrl: url, descriptionNl: "Een proefsite.", pageTypes: [], blockers: [], components: [], processes: [], frames: [], notesNl: [] };
let run: string;
const checked = async (over: Record<string, unknown> = {}): Promise<string> => writeJson(join(run, "site-check.json"), { ok: true, siteSha256: await sha256File(join(run, "site.json")), checkedAt: "2026-12-25T10:00:00.000Z", problems: [], replays: [], unusedRecipes: [], ...over });

before(async () => {
  run = tempDir("loep-gate-site-model-");
  await writeJson(join(run, "inventory.json"), { baseUrl: url, origin: "https://example.test", sitemapUrls: 0, notFoundProbe: `${url}404`, pages: [], skipped: [], totals: {} });
  await writeJson(join(run, "sample.json"), { method: "fixed-list", seed: "seed", populationSize: 0, note: "", items: [] });
  await writeJson(join(run, "site-states.json"), { states: [], dismissals: [] });
  await writeJson(join(run, "states.json"), { singleKeys: { states: [] }, hoverCoverage: { kinds: 0, narrowPages: 0, states: [], notExamined: 0 }, downEventCoverage: { narrowPages: 0, states: [], notExamined: 0 } });
  await writeJson(join(run, "contrast.json"), []);
  writeFileSync(join(run, "site.json"), JSON.stringify(MODEL));
});
after(() => rmSync(run, { recursive: true, force: true }));

/** The verdict with the pictures looked at: there are none, so the answers are an empty list. */
async function verdict(): Promise<Awaited<ReturnType<typeof gate>>> {
  const first = await gate(run);
  writeFileSync(first.review.answers, JSON.stringify({ sheets: [] }));
  assert.deepEqual(await checkGate(run), []);
  return gate(run);
}
const about = (result: Awaited<ReturnType<typeof gate>>) => result.gaps.filter((gap) => gap.check === "site-model-checked");

test("a run whose site model passed check-site has no gap about it", async () => {
  await checked();
  const result = await verdict();
  assert.deepEqual([result.gaps, result.sufficient, result.next], [[], true, "proceed"]);
});

test("after a site model that check-site rejected, the gate sends the run back to the explorer", async () => {
  await checked({ ok: false, problems: ["blokkade cookies: het recept werkt niet"] });
  const result = await verdict();
  assert.deepEqual([result.sufficient, result.next], [false, "explore"]);
  const [gap, ...more] = about(result);
  assert.ok(gap, "a gap about the model");
  assert.deepEqual(more, []);
  assert.equal(gap.fixedBy, "explorer");
  assert.match(gap.missingNl, /afgekeurd door check-site/);
  assert.ok(!gap.missingNl.includes(run), "the text can end up in the report, so it names no directory");
});

test("so does a site model that changed after the check, or that was never checked", async () => {
  await checked();
  writeFileSync(join(run, "site.json"), JSON.stringify({ ...MODEL, notesNl: ["later toegevoegd"] }));
  assert.match(about(await verdict())[0]!.missingNl, /gewijzigd na de laatste controle/);
  rmSync(join(run, "site-check.json"));
  assert.match(about(await verdict())[0]!.missingNl, /niet gecontroleerd/);
});

test("the model cannot accept its own rejection", async () => {
  writeFileSync(join(run, "site.json"), JSON.stringify({ ...MODEL, acceptedGaps: [{ check: "site-model-checked", page: null, reasonNl: "Dit hoort zo.", observation: "verken-0001", decidedBy: "verkenner" }] }));
  await checked({ ok: false, problems: ["een probleem"] });
  assert.equal(about(await verdict()).length, 1);
});

test("a run without a site model has nothing to check", async () => {
  rmSync(join(run, "site.json"));
  assert.deepEqual(about(await verdict()), []);
});
