import assert from "node:assert/strict";
import { test } from "node:test";
import { findNotMeasured, isNotMeasured, measuredOr, notMeasuredBecause, orDocumentGone, orNotMeasured } from "../src/lib/not-measured.ts";
import type { PageData, RunData } from "../src/lib/rundata.ts";
import { NOT_MEASURED_CHECK, sweepCoverageGaps } from "../src/lib/sweep-coverage.ts";
import { Units, type Unit } from "../src/lib/units.ts";

/** The outcome of a measurement that did not work (#180), from the instrument to the gate. */

test("a reading that throws says what was not measured and why; one that works gives its value, also when that is empty", async () => {
  const failed = await orNotMeasured("welke tekst verscheen", Promise.reject(new Error("page.evaluate: Target closed.\n  at somewhere")));
  assert.deepEqual(failed, { notMeasured: true, reasonNl: "welke tekst verscheen, is niet gemeten: Target closed" });
  assert.deepEqual(await orNotMeasured("welke tekst verscheen", Promise.resolve([])), []);
  assert.equal(await orNotMeasured("of het venster open is", Promise.resolve(null)), null);
  assert.equal(measuredOr(failed, null), null);
  assert.equal(measuredOr(false as boolean, null), false);
  assert.equal(isNotMeasured({ notMeasured: [{ page: "P01" }] }), false, "a list in the dossier under that name is no mark");
});

test("marks are found wherever they stand, named by their fields", () => {
  const mark = notMeasuredBecause("de naam, is niet gemeten: weg");
  assert.deepEqual(findNotMeasured({ rows: [{ name: mark, texts: [] }, { name: "Menu", after: { state: mark } }] }, ["dialogs"]).map((entry) => entry.field), ["dialogs.rows.name", "dialogs.rows.after.state"]);
});

test("the gate has one gap for the sweep per page and per state with something that was not measured", () => {
  const mark = notMeasuredBecause("welke tekst verscheen, is niet gemeten: Target closed");
  const page = { label: "P01", item: { url: "https://site.nl/", slug: "p01", kind: "structured" }, facts: { links: [], controls: [], iframes: [], counts: {} }, tabwalk: { outcome: "completed", stops: [] } } as unknown as PageData;
  const states = { examined: { triggers: 2 }, errors: [], dialogs: [{ page: "P01", appeared: mark }, { page: "P01", appeared: mark, triggerName: notMeasuredBecause("de naam, is niet gemeten: weg") }], hoverContrast: [{ page: "P01", state: "menu", texts: mark }] };
  const run = { pages: [page], states, contrast: null, dir: "", siteStates: { states: [{ id: "menu", url: "https://site.nl/", reached: true, files: {} }] } } as unknown as RunData;
  const gaps = sweepCoverageGaps(run).coverage.filter((gap) => gap.check === NOT_MEASURED_CHECK);
  assert.deepEqual(gaps.map((gap) => [gap.page, gap.state, gap.fixedBy]), [["P01", "default", "sweep"], [null, "menu", "sweep"]]);
  assert.deepEqual(gaps[0]!.measured, { missing: ["dialogs.appeared", "dialogs.triggerName"], times: 3 });
  assert.match(gaps[0]!.missingNl, /Target closed; de naam, is niet gemeten: weg\. Draai de veegronde opnieuw\.$/);
  const clean = { ...run, states: { ...states, dialogs: [{ page: "P01", appeared: null }], hoverContrast: [] } } as unknown as RunData;
  assert.deepEqual(sweepCoverageGaps(clean).coverage.filter((gap) => gap.check === NOT_MEASURED_CHECK), [], "nothing found is a measurement");
});

test("a page with something that was not measured is measured again by the next sweep", async () => {
  const notes = { mark: () => null, since: () => null, restore: () => undefined };
  const sweep = async (before: Record<string, Unit> | null, answer: unknown): Promise<{ units: Units; worked: string[] }> => {
    const units = new Units(before);
    const worked: string[] = [];
    for (const page of ["P01", "P02"]) await units.unit(page, `${page} unchanged`, async () => (worked.push(page), page === "P01" ? answer : []), notes);
    return { units, worked };
  };
  const first = await sweep(null, [{ appeared: notMeasuredBecause("welke tekst verscheen, is niet gemeten: weg") }]);
  const second = await sweep(first.units.now, [{ appeared: null }]);
  assert.deepEqual(second.worked, ["P01"]);
  assert.deepEqual((await sweep(second.units.now, [])).worked, []);
});

test("a document that went away is an answer; one that does not answer is not", async () => {
  const ask = (message: string): Promise<unknown> => orDocumentGone("wat er in het veld staat", Promise.reject(new Error(message)));
  assert.equal(await ask("elementHandle.evaluate: Execution context was destroyed, most likely because of a navigation"), null);
  assert.equal(await ask("frame.evaluate: Frame was detached"), null);
  assert.deepEqual(await ask("page.evaluate: Target crashed"), notMeasuredBecause("wat er in het veld staat, is niet gemeten: Target crashed"));
  assert.equal(await orDocumentGone("wat er in het veld staat", Promise.resolve("")), "");
});

test("the gate also finds what was not measured of audio and video, of pasting, in an embedded window and in what a state said", () => {
  const mark = (what: string) => notMeasuredBecause(`${what}, is niet gemeten: weg`);
  const page = {
    label: "P01",
    item: { url: "https://site.nl/", slug: "p01", kind: "structured" },
    facts: { links: [], controls: [], iframes: [], counts: {}, media: { elements: [{ timeAdvances: mark("of het speelt") }] } },
    tabwalk: { outcome: "completed", stops: [] },
    paste: { fields: [{ arrived: null, notRead: mark("wat er na het plakken staat") }] },
    operablesNotRead: [mark("wat er te bedienen is")],
  } as unknown as PageData;
  const run = { pages: [page], states: null, contrast: null, dir: "", siteStates: { states: [{ id: "menu", url: "https://site.nl/", reached: true, files: {}, spokenByItself: mark("wat er werd uitgesproken") }] }, stateEvidence: { menu: { paste: { fields: [{ notRead: mark("wat er na het plakken staat") }] } } } } as unknown as RunData;
  const gaps = sweepCoverageGaps(run).coverage.filter((gap) => gap.check === NOT_MEASURED_CHECK);
  assert.deepEqual(gaps.map((gap) => [gap.page, gap.state, (gap.measured as { missing: string[] }).missing]), [
    ["P01", "default", ["mediaAtLoad.elements.timeAdvances", "operables", "paste.fields.notRead"]],
    [null, "menu", ["paste.fields.notRead", "spokenByItself"]],
  ]);
});
