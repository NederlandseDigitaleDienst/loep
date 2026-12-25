import assert from "node:assert/strict";
import { test } from "node:test";
import { CASES, PAGES } from "../scripts/nvda-cases.ts";
import { compare, heardIn, sharedLines } from "../scripts/nvda-compare.ts";
import type { References, Round } from "../scripts/nvda-read.ts";

const round = (change: Partial<Round> = {}): Round => ({ nvda: "1", browser: "Chrome 1", windows: "10", startMs: 1000, ms: 2000, hung: [], pages: [], cases: [], ...change });
const thanks = CASES.find((item) => item.id === "bedankt")!;
const box = CASES.find((item) => item.id === "vinkje")!;
const references: References = { browser: "1", pages: [], cases: [{ id: "bedankt", site: "clean", spoken: ["polite: Bedankt voor uw reactie."], revealed: [] }] };

test("een geval dat mislukte is geen stilte", () => {
  const failed = round({ cases: [{ id: "bedankt", site: "clean", said: [""], failed: "met b kwam de knop niet langs", ms: 1 }] });
  assert.equal(heardIn(failed, thanks, "clean").answer, "mislukt");
  assert.equal(heardIn(round({ cases: [{ id: "bedankt", site: "clean", said: [""], ms: 1 }] }), thanks, "clean").answer, "nee");
  assert.equal(heardIn(round(), thanks, "clean").answer, "mislukt");
});

test("een pagina die niet tot het eind is gelezen, zegt niets over wat er ontbreekt", () => {
  const page = { path: "/contact.html", site: "clean" as const, lines: ["Naam"], ms: 1 };
  assert.equal(heardIn(round({ pages: [{ ...page, ended: false }] }), box, "clean").answer, "mislukt");
  assert.equal(heardIn(round({ pages: [{ ...page, ended: true }] }), box, "clean").answer, "nee");
  assert.equal(heardIn(round({ pages: [{ ...page, lines: ["Naam", "selectievakje uitgeschakeld Stuur mij een kopie"], ended: true }] }), box, "clean").answer, "ja");
});

test("gelijke regels tellen in volgorde, en de klok op de pagina telt niet als verschil", () => {
  assert.deepEqual(sharedLines(["a", "U heeft nog 9:58", "c"], ["a", "U heeft nog 9:41", "b", "c"]), { same: 3, of: 4 });
});

test("rondes die verschillen staan elk in de tabel en tellen niet mee in de vergelijking met de andere bronnen", () => {
  const said = (text: string): Round => round({ pages: [{ path: "/contact.html", site: "clean", lines: ["Naam"], ended: true, ms: 1 }], cases: [{ id: "bedankt", site: "clean", said: [text], ms: 1 }] });
  const text = compare([said("Bedankt voor uw reactie."), said("")], references);
  assert.match(text, /\| bedankt \(4\.1\.3\) \| [^|]+ \| schoon \| ja \| ja, nee \| ja \|/);
  assert.match(text, /NVDA anders dan de nagebootste schermlezer \| 0 van 0 \|/);
});

test("elk geval heeft een plek om te lezen of een handeling, en elke pagina staat in de rondgang", () => {
  for (const item of CASES) assert.ok(Boolean(item.read) !== Boolean(item.act), item.id);
  for (const item of CASES.filter((entry) => entry.read)) assert.ok(PAGES.some((page) => page.path === item.path), item.id);
  assert.equal(new Set(CASES.map((item) => item.id)).size, CASES.length);
});
