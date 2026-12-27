import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { checkInputs, CheckParts, checkStands, CHECK_STANDS_HOURS } from "../src/commands/explore.ts";
import { writeJson } from "../src/lib/canonical.ts";
import { tempDir } from "./temp-dir.ts";

test("a check that passed on the same model, recipes, inventory, scope, login and toolbox is not done again", async () => {
  const run = tempDir("loep-check-stands-");
  try {
    const clean = { commit: "abc", dirty: false };
    writeFileSync(join(run, "site.json"), JSON.stringify({ version: 1, blockers: [] }));
    writeFileSync(join(run, "inventory.json"), JSON.stringify({ baseUrl: "https://example.org/" }));
    mkdirSync(join(run, "recipes"));
    writeFileSync(join(run, "recipes", "component-menu.json"), JSON.stringify({ steps: [{ command: "click" }] }));
    const at = Date.parse("2026-12-09T20:00:00Z");
    const check = { ok: true, siteSha256: "x", inputsSha256: (await checkInputs(run, clean))!, checkedAt: new Date(at).toISOString(), problems: [], replays: [] };
    await writeJson(join(run, "site-check.json"), check);
    assert.equal((await checkStands(run, at + 60_000, clean))?.checkedAt, check.checkedAt, "the same inputs a minute later: the check stands");
    assert.equal(await checkStands(run, at + CHECK_STANDS_HOURS * 3_600_000 + 1, clean), null, "too old");
    assert.equal(await checkStands(run, at + 60_000, { commit: "def", dirty: false }), null, "another toolbox");
    assert.equal(await checkStands(run, at + 60_000, { commit: "abc", dirty: true }), null, "a toolbox with changes that were not committed");
    assert.equal(await checkInputs(run, { commit: "abc", dirty: true }), null);
    await writeJson(join(run, "site-check.json"), { ...check, replays: [{ kind: "component", id: "menu", recipe: "component-menu", ok: true, reasonNl: null, before: "", after: "", replayedAt: new Date(at - CHECK_STANDS_HOURS * 3_600_000).toISOString() }] });
    assert.equal(await checkStands(run, at + 60_000, clean), null, "a replay it took over is too old by now");
    await writeJson(join(run, "site-check.json"), check);
    writeFileSync(join(run, "recipes", "component-menu.json"), JSON.stringify({ steps: [{ command: "press" }] }));
    assert.equal(await checkStands(run, at + 60_000, clean), null, "a recipe changed");
    writeFileSync(join(run, "recipes", "component-menu.json"), JSON.stringify({ steps: [{ command: "click" }] }));
    assert.ok(await checkStands(run, at + 60_000, clean), "back as it was");
    writeFileSync(join(run, "site.json"), JSON.stringify({ version: 1, blockers: [{ id: "cookies" }] }));
    assert.equal(await checkStands(run, at + 60_000, clean), null, "the model changed");
    writeFileSync(join(run, "site.json"), JSON.stringify({ version: 1, blockers: [] }));
    writeFileSync(join(run, "inventory.json"), JSON.stringify({ baseUrl: "https://example.org/", origins: ["https://example.org", "https://chat.example.org"] }));
    assert.equal(await checkStands(run, at + 60_000, clean), null, "another origin in the scope (--also-origin)");
    writeFileSync(join(run, "inventory.json"), JSON.stringify({ baseUrl: "https://example.org/" }));
    assert.ok(await checkStands(run, at + 60_000, clean), "the scope as it was");
    const login = { origin: "https://example.org", loginUrl: "https://example.org/login", landingUrl: "https://example.org/account", role: null, loggedInAt: "2026-12-09T19:00:00Z" };
    writeFileSync(join(run, "manifest.json"), JSON.stringify({ login }));
    assert.equal(await checkStands(run, at + 60_000, clean), null, "a run with a login now");
    const withLogin = { ...check, inputsSha256: (await checkInputs(run, clean))! };
    await writeJson(join(run, "site-check.json"), withLogin);
    assert.ok(await checkStands(run, at + 60_000, clean), "the same login");
    writeFileSync(join(run, "manifest.json"), JSON.stringify({ login: { ...login, loggedInAt: "2026-12-09T20:30:00Z" } }));
    assert.equal(await checkStands(run, at + 60_000, clean), null, "logged in again");
    writeFileSync(join(run, "manifest.json"), JSON.stringify({ login, writes: { origin: "https://example.org", local: false, declaredBy: null, declaredAt: "2026-12-09T19:00:00Z" } }));
    assert.equal(await checkStands(run, at + 60_000, clean), null, "a run that may write now");
    rmSync(join(run, "manifest.json"));
    await writeJson(join(run, "site-check.json"), { ...check, ok: false });
    assert.equal(await checkStands(run, at + 60_000, clean), null, "a check that did not pass is done again");
    const { inputsSha256: _left, ...older } = check;
    await writeJson(join(run, "site-check.json"), older);
    assert.equal(await checkStands(run, at + 60_000, clean), null, "a check from before the inputs were kept");
  } finally {
    rmSync(run, { recursive: true, force: true });
  }
});

test("a part of a check is taken over on the same inputs, scope and toolbox only, and no longer than a whole check stands", async () => {
  const run = tempDir("loep-check-parts-");
  try {
    const clean = { commit: "abc", dirty: false };
    writeFileSync(join(run, "inventory.json"), JSON.stringify({ baseUrl: "https://example.org/" }));
    const at = Date.parse("2026-12-09T20:00:00Z");
    const open = (options: Parameters<typeof CheckParts.open>[1] = {}) => CheckParts.open(run, { toolbox: clean, now: () => at + 60_000, ...options });
    await (await open({ now: () => at })).keep("component menu", { steps: ["click"] }, { ok: true });
    assert.deepEqual((await open()).standing("component menu", { steps: ["click"] }), { value: { ok: true }, at: new Date(at).toISOString() });
    assert.equal((await open()).standing("component menu", { steps: ["press"] }), null, "the recipe changed");
    assert.equal((await open()).standing("component zoek", { steps: ["click"] }), null, "another part");
    assert.equal((await open({ now: () => at + CHECK_STANDS_HOURS * 3_600_000 })).standing("component menu", { steps: ["click"] }), null, "too old");
    assert.equal((await open({ toolbox: { commit: "def", dirty: false } })).standing("component menu", { steps: ["click"] }), null, "another toolbox");
    assert.equal((await open({ toolbox: { commit: "abc", dirty: true } })).standing("component menu", { steps: ["click"] }), null, "changes that were not committed");
    assert.equal((await open({ fresh: true })).standing("component menu", { steps: ["click"] }), null, "--fresh");
    writeFileSync(join(run, "inventory.json"), JSON.stringify({ baseUrl: "https://example.org/", origins: ["https://chat.example.org"] }));
    assert.equal((await open()).standing("component menu", { steps: ["click"] }), null, "another scope");
  } finally {
    rmSync(run, { recursive: true, force: true });
  }
});
