import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parseSchedule, readSchedule, scheduleProblemNl, widthAt, windowAt, type WidthSchedule, type WidthWindow } from "../../src/harness/breedte.ts";

/*
 * The schedule says how many sites loep runs beside each other, per time of day (#757). The tests use
 * fixed dates in the last week of November 2026, so they never depend on the clock of the machine:
 * Monday the 30th, Saturday the 28th and Sunday the 29th.
 */

const monday = (hour: number, minute = 0): Date => new Date(2026, 10, 30, hour, minute);
const tuesday = (hour: number, minute = 0): Date => new Date(2026, 11, 1, hour, minute);
const saturday = (hour: number, minute = 0): Date => new Date(2026, 10, 28, hour, minute);
const sunday = (hour: number, minute = 0): Date => new Date(2026, 10, 29, hour, minute);

const scheduleOf = (...vensters: WidthWindow[]): WidthSchedule => ({ standaard: null, vensters });

test("een venster binnen de dag dekt zijn eigen uren en dagen", () => {
  const schedule = scheduleOf({ van: "08:00", tot: "18:00", dagen: "werkdagen", sites: 2 });
  assert.equal(widthAt(schedule, monday(12)), 2, "midden op een werkdag");
  assert.equal(widthAt(schedule, monday(8)), 2, "vanaf van doet mee");
  assert.equal(widthAt(schedule, monday(18)), null, "tot is niet inbegrepen");
  assert.equal(widthAt(schedule, saturday(12)), null, "zaterdag valt buiten werkdagen");
});

test("een venster door middernacht telt op de avond ervoor en de ochtend erna", () => {
  const schedule = scheduleOf({ van: "18:00", tot: "08:00", dagen: "werkdagen", sites: 6 });
  assert.equal(widthAt(schedule, monday(19)), 6, "de avond van een werkdag");
  assert.equal(widthAt(schedule, monday(18)), 6, "vanaf van doet mee");
  assert.equal(widthAt(schedule, tuesday(7, 30)), 6, "de ochtend na een werkdag");
  assert.equal(widthAt(schedule, tuesday(8)), null, "tot is niet inbegrepen");
  assert.equal(widthAt(schedule, saturday(1)), 6, "zaterdagochtend hoort bij vrijdagavond");
  assert.equal(widthAt(schedule, sunday(1)), null, "zondagochtend hoort bij zaterdagavond, en zaterdag is geen werkdag");
});

test("weekend en werkdagen kiezen elk hun eigen venster", () => {
  const schedule = scheduleOf(
    { van: "08:00", tot: "18:00", dagen: "werkdagen", sites: 2 },
    { van: "10:00", tot: "14:00", dagen: "weekend", sites: 6 },
  );
  assert.equal(widthAt(schedule, monday(12)), 2, "een werkdag overdag");
  assert.equal(widthAt(schedule, saturday(12)), 6, "een zaterdag overdag");
  assert.equal(widthAt(schedule, saturday(9)), null, "buiten het weekendvenster");
});

test("een venster mag ook losse dagen noemen", () => {
  const schedule = scheduleOf({ van: "00:00", tot: "00:00", dagen: ["ma", "wo"], sites: 4 });
  assert.equal(widthAt(schedule, monday(12)), 4, "maandag staat in de lijst");
  assert.equal(widthAt(schedule, tuesday(12)), null, "dinsdag staat er niet in");
});

test("standaard geldt als geen venster dekt", () => {
  const schedule: WidthSchedule = { standaard: 2, vensters: [{ van: "08:00", tot: "18:00", dagen: "werkdagen", sites: 6 }] };
  assert.equal(windowAt(schedule, saturday(12)), null, "geen venster dekt zaterdag");
  assert.equal(widthAt(schedule, saturday(12)), null, "de aanroeper valt dan terug op standaard");
  assert.equal(schedule.standaard, 2);
});

test("het eerste venster dat dekt wint", () => {
  const schedule = scheduleOf(
    { van: "08:00", tot: "20:00", dagen: "alle", sites: 4 },
    { van: "12:00", tot: "14:00", dagen: "alle", sites: 7 },
  );
  assert.equal(widthAt(schedule, monday(13)), 4, "beide dekken het moment; het eerste telt");
});

test("ongeldige tijden, dagen en aantallen geven een probleem", () => {
  const problem = (window: WidthWindow): string | null => scheduleProblemNl({ standaard: null, vensters: [window] });
  assert.match(problem({ van: "25:00", tot: "08:00", dagen: "alle", sites: 2 })!, /venster 1: van is "25:00"/);
  assert.match(problem({ van: "18:00", tot: "8:60", dagen: "alle", sites: 2 })!, /venster 1: tot is "8:60"/);
  assert.match(problem({ van: "18:00", tot: "08:00", dagen: "alle", sites: 0 })!, /sites moet een heel getal van 1 of meer zijn/);
  assert.match(problem({ van: "18:00", tot: "08:00", dagen: "alle", sites: 1.5 })!, /sites moet een heel getal van 1 of meer zijn/);
  const unknownGroup = { van: "18:00", tot: "08:00", dagen: "feestdagen", sites: 2 } as unknown as WidthWindow;
  assert.match(problem(unknownGroup)!, /dagen is "feestdagen"; gebruik alle, werkdagen, weekend of een lijst dagen/);
  const unknownDay = { van: "18:00", tot: "08:00", dagen: ["ma", "xx"], sites: 2 } as unknown as WidthWindow;
  assert.match(problem(unknownDay)!, /"xx" is geen dag/);
  assert.match(scheduleProblemNl({ standaard: 0, vensters: [] })!, /standaard moet een heel getal van 1 of meer zijn/);
  assert.equal(scheduleProblemNl(scheduleOf({ van: "18:00", tot: "08:00", dagen: "alle", sites: 2 })), null, "een geldig schema geeft geen probleem");
});

test("parseSchedule weigert kapotte JSON en een schema zonder vensters", () => {
  const broken = parseSchedule("{ kapot");
  assert.ok("problemNl" in broken);
  assert.match(broken.problemNl, /geen geldige JSON/);
  const missing = parseSchedule('{"standaard": 2}');
  assert.ok("problemNl" in missing);
  assert.match(missing.problemNl, /mist een lijst vensters/);
  const good = parseSchedule(JSON.stringify({ standaard: 2, vensters: [{ van: "08:00", tot: "18:00", dagen: "werkdagen", sites: 4 }] }));
  assert.ok("schedule" in good);
  assert.equal(good.schedule.standaard, 2);
  assert.equal(good.schedule.vensters.length, 1);
});

test("een waarde die geen tijd is geeft een melding in plaats van een crash (#759)", () => {
  // JSON laat alles door: een getal, een null of een venster dat er niet is.
  for (const venster of [
    { van: 18, tot: "08:00", dagen: "alle", sites: 2 },
    { tot: "08:00", dagen: "alle", sites: 2 },
    { van: "18:00", tot: null, dagen: "alle", sites: 2 },
  ]) {
    const parsed = parseSchedule(JSON.stringify({ vensters: [venster] }));
    assert.ok("problemNl" in parsed, JSON.stringify(venster));
    assert.match(parsed.problemNl, /venster 1: (van|tot) is/);
  }
  const noWindow = parseSchedule(JSON.stringify({ vensters: [null] }));
  assert.ok("problemNl" in noWindow);
  assert.match(noWindow.problemNl, /venster 1 is geen venster/);
});

test("een breedte.json dat een map is geeft een melding in plaats van EISDIR (#759)", () => {
  const path = join(mkdtempSync(join(tmpdir(), "breedte-map-")), "breedte.json");
  mkdirSync(path);
  const { schedule, problemNl } = readSchedule(path);
  assert.equal(schedule, null);
  assert.match(problemNl!, /breedte\.json: niet te lezen/);
});
