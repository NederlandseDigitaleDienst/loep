import assert from "node:assert/strict";
import { test } from "node:test";
import { TracedSet, Units, type Unit } from "../src/lib/units.ts";

/**
 * A small chain like the form probe of `states`: each page tries the buttons no page before it tried, and the
 * settings until a limit. A second run keeps a page only when it would do what it did; the result is always the
 * one a run from scratch gives.
 */
type Site = Record<string, { key: string; buttons: string[]; settings: string[] }>;

async function sweep(site: Site, before: Record<string, Unit> | null, cap = 3): Promise<{ tried: Record<string, string[]>; units: Units; work: string[] }> {
  const units = new Units(before);
  const buttons = new TracedSet("buttons");
  const settings = new TracedSet("settings");
  units.register("buttons", buttons);
  units.register("settings", settings);
  const tried: Record<string, string[]> = {};
  const work: string[] = [];
  const notes = { mark: () => null, since: () => null, restore: () => undefined };
  for (const [page, { key, buttons: onPage, settings: changed }] of Object.entries(site)) {
    tried[page] = await units.unit(
      page,
      key,
      async () => {
        work.push(page);
        const done: string[] = [];
        for (const button of onPage) {
          if (buttons.has(button)) continue;
          buttons.add(button);
          done.push(button);
        }
        for (const setting of changed) {
          if (settings.has(setting) || settings.reachedCap(cap)) continue;
          settings.add(setting);
          done.push(setting);
        }
        return done;
      },
      notes,
      { context: { cap: { settings: cap } } },
    );
  }
  return { tried, units, work };
}

test("a unit is kept when its page and every read of the shared state are as before, and the result is that of a run from scratch", async () => {
  const site: Site = {
    a: { key: "a1", buttons: ["menu", "zoek"], settings: ["taal"] },
    b: { key: "b1", buttons: ["menu", "filter"], settings: [] },
    c: { key: "c1", buttons: ["menu", "delen"], settings: ["thema"] },
    d: { key: "d1", buttons: ["filter", "print"], settings: [] },
  };
  const first = await sweep(site, null);
  assert.deepEqual(first.work, ["a", "b", "c", "d"]);

  // Nothing changed: everything is kept, nothing is done.
  const again = await sweep(site, first.units.now);
  assert.deepEqual(again.work, []);
  assert.deepEqual(again.tried, first.tried);
  assert.equal(again.units.kept, 4);

  // Page b changed and no longer has the filter: d now tries it, so d is measured again; c reads nothing b changed and is kept.
  const changed: Site = { ...site, b: { key: "b2", buttons: ["menu", "kaart"], settings: [] } };
  const second = await sweep(changed, first.units.now);
  const scratch = await sweep(changed, null);
  assert.deepEqual(second.tried, scratch.tried, "the same as from scratch");
  assert.deepEqual(second.work, ["b", "d"]);
  assert.deepEqual(second.tried.d, ["filter", "print"]);

  // A page that gets a setting: the limit of three is then reached before d, but d has none, so it is kept; and the next run keeps b.
  const fuller: Site = { ...changed, b: { key: "b3", buttons: ["menu", "kaart"], settings: ["grootte"] } };
  const third = await sweep(fuller, second.units.now);
  assert.deepEqual(third.tried, (await sweep(fuller, null)).tried);
  assert.deepEqual(third.work, ["b"]);
  const fourth = await sweep(fuller, third.units.now);
  assert.deepEqual(fourth.work, []);

  // A lower limit: c reads the limit and finds it reached where it was not before.
  const lower = await sweep(fuller, third.units.now, 2);
  assert.deepEqual(lower.tried, (await sweep(fuller, null, 2)).tried);
  assert.deepEqual(lower.work, ["c"]);
});

test("a replay that does not hold leaves the shared state as it was", () => {
  const units = new Units(null);
  const set = new TracedSet("s", ["x"]);
  units.register("s", set);
  const unit: Unit = { key: "k", ops: [["s", "add", "y"], ["s", "has", "x", false]], out: null, notes: null };
  assert.equal(units.replay(unit), false);
  assert.deepEqual([...set], ["x"], "the add before the read that failed was taken back");
  assert.equal(units.replay({ ...unit, ops: [["s", "add", "y"], ["s", "has", "x", true]] }), true);
  assert.deepEqual([...set].sort(), ["x", "y"]);
  assert.equal(units.replay({ ...unit, ops: [["unknown", "has", "x", true]] }), false, "a store this run does not know");
});
