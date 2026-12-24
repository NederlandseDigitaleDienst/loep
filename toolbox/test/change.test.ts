import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { applyChange, CHANGE_FILE, CHANGE_SCHEMA, changeProblems, editsNotMade, recordAttempts, trialRefusalNl, type Change } from "../src/lib/change.ts";
import { modelForPages } from "../src/commands/try.ts";
import { editBetween } from "../scripts/repair-trial.ts";
import { compareTrial, lostText, trialMarkdown } from "../src/lib/trial.ts";
import { tempDir } from "./temp-dir.ts";

const PAGE = "https://voorbeeld.nl/a.html";
const change = (...edits: Change["edits"]): Change => ({ schema: CHANGE_SCHEMA, titleNl: "Geef de knop een naam", edits });

test("a change says what is wrong with it", () => {
  assert.deepEqual(changeProblems(change({ url: PAGE, find: "a", replace: "" })), []);
  assert.match(changeProblems(change()).join(), /minstens één/);
  assert.match(changeProblems(change({ url: "/a.html", find: "a", replace: "b" })).join(), /volledig adres/);
  assert.match(changeProblems(change({ url: "https://*.nl/a", find: "a", replace: "b" })).join(), /aan het eind/);
  assert.match(changeProblems(change({ url: PAGE, find: "", replace: "b" })).join(), /find is leeg/);
  assert.match(changeProblems(change({ url: PAGE, find: "a", replace: "a" })).join(), /verandert niets/);
});

test("an edit is made only where its text stands exactly once, and its replacement is taken literally", () => {
  assert.equal(applyChange(change({ url: PAGE, find: "<b>", replace: "$&$1" }), `${PAGE}#kop`, "x<b>y").text, "x$&$1y");
  const twice = applyChange(change({ url: PAGE, find: "b", replace: "c" }), PAGE, "bb");
  assert.deepEqual([twice.text, twice.attempts], ["bb", [{ url: PAGE, edit: 0, matches: 2 }]]);
  assert.deepEqual(applyChange(change({ url: PAGE, find: "b", replace: "c" }), "https://voorbeeld.nl/b.html", "b"), { text: "b", attempts: [] });
  assert.equal(applyChange(change({ url: "https://voorbeeld.nl/*", find: "b", replace: "c" }), PAGE, "b").text, "c");
});

test("an edit that was not made is named: never asked for, not there, or there more than once", () => {
  const run = tempDir("loep-change-");
  const tried = change({ url: PAGE, find: "a", replace: "b" }, { url: "https://voorbeeld.nl/*", find: "c", replace: "d" }, { url: "https://voorbeeld.nl/stijl.css", find: "e", replace: "f" });
  recordAttempts(run, [{ url: PAGE, edit: 0, matches: 2 }, { url: PAGE, edit: 1, matches: 0 }, { url: "https://voorbeeld.nl/b.html", edit: 1, matches: 1 }]);
  const problems = editsNotMade(run, tried);
  assert.equal(problems.length, 2);
  assert.match(problems[0]!, /edits\[0\].*2 keer/);
  assert.match(problems[1]!, /edits\[2\].*niet opgevraagd/);
});

test("a trial can be measured and nothing else", () => {
  const run = tempDir("loep-trial-");
  assert.equal(trialRefusalNl(run, "evaluate"), null);
  writeFileSync(join(run, CHANGE_FILE), "{}");
  for (const command of ["collect", "contrast", "states"]) assert.equal(trialRefusalNl(run, command), null);
  for (const command of ["tasks", "evaluate", "render", "seal", "sign", "statement", "publish", "contribute", "quick"]) assert.match(trialRefusalNl(run, command) ?? "", /geen onderzoek/, command);
});

test("a line that was reworded is not lost, a line that is gone is", () => {
  assert.deepEqual(lostText("Lees meer\nBel ons op 14 0345", "Lees meer over parkeren\nBel ons op 14 0345"), []);
  assert.deepEqual(lostText("Lees meer\nBel ons op 14 0345", "Lees meer"), ["Bel ons op 14 0345"]);
  assert.deepEqual(lostText("Lees meer\nLees meer", "Lees meer"), ["Lees meer"]);
});

interface Side {
  controls?: { role: string; name: string; hidden?: boolean }[];
  text?: string;
  failed?: { rule: string; nodeCount: number }[];
  collectError?: string;
}

function side(dir: string, name: string, { controls = [], text = "", failed = [], collectError }: Side): string {
  const run = join(dir, name);
  const page = join(run, "pages", "a");
  mkdirSync(join(page, "probes"), { recursive: true });
  writeFileSync(join(run, "sample.json"), JSON.stringify({ items: [{ slug: "a", url: PAGE }] }));
  const facts = { controls: controls.map(({ role, name: label, hidden = false }, position) => ({ path: [String(position)], ariaHidden: hidden, ax: { ignored: hidden, role, name: label } })), ...(collectError ? { collectError } : {}) };
  writeFileSync(join(page, "facts.json"), JSON.stringify(facts));
  writeFileSync(join(page, "text.txt"), text);
  writeFileSync(join(page, "engines-light.json"), JSON.stringify({ results: failed.map((entry) => ({ engine: "axe", outcome: "failed", criteria: ["4.1.2"], nodes: [], ...entry })) }));
  return run;
}

const tried = change({ url: PAGE, find: "a", replace: "b" });
function compared(before: Side, after: Side, made = true) {
  const dir = tempDir("loep-compare-");
  const [without, withChange] = [side(dir, "zonder", before), side(dir, "met", after)];
  recordAttempts(withChange, [{ url: PAGE, edit: 0, matches: made ? 1 : 0 }]);
  return compareTrial(without, withChange, tried);
}
const BUTTON = { role: "button", name: "" };
const BROKEN: Side = { controls: [BUTTON], text: "Sluiten", failed: [{ rule: "button-name", nodeCount: 1 }] };

test("a repair that names the button does no harm", () => {
  const result = compared(BROKEN, { controls: [{ role: "button", name: "Sluiten" }], text: "Sluiten" });
  assert.equal(result.outcome, "geen schade gezien");
  assert.equal(result.better.length, 1);
});

test("hiding the element with the defect also takes the defect away, and is seen as a loss", () => {
  const hidden = compared(BROKEN, { controls: [{ ...BUTTON, hidden: true }], text: "Sluiten" });
  assert.equal(hidden.better.length, 1);
  assert.equal(hidden.outcome, "iets verdwenen");
  assert.equal(compared(BROKEN, { text: "" }).lost.length, 2);
});

test("a new failure, a page that was not measured and a change that was not made each have their own outcome", () => {
  assert.equal(compared(BROKEN, { ...BROKEN, failed: [{ rule: "button-name", nodeCount: 2 }] }).outcome, "nieuw gebrek");
  assert.equal(compared(BROKEN, { ...BROKEN, collectError: "time-out" }).outcome, "niet gemeten");
  assert.equal(compared(BROKEN, BROKEN, false).outcome, "niet toegepast");
});

test("the proposal holds the change, also when its text has backticks, and does not say the defect is solved", () => {
  const text = trialMarkdown(change({ url: PAGE, find: "a ``` b", replace: "" }), compared(BROKEN, BROKEN));
  assert.match(text, /````\na ``` b\n````/);
  assert.match(text, /\(niets\)/);
  assert.match(text, /Of het gebrek zelf weg is, zegt deze vergelijking niet/);
});

test("the edit between two texts holds every difference and stands once in the original", () => {
  for (const [before, after] of [["<a><i></i><i></i></a>", "<a><i></i><b></b></a>"], ["aaaa", "aaaaa"], ["x y x", "x x"], ["abc", ""]] as const) {
    const edit = editBetween(PAGE, before, after)!;
    assert.equal(applyChange(change(edit), PAGE, before).text, after, `${before} -> ${after}`);
  }
  assert.equal(editBetween(PAGE, "a", "a"), null);
});

test("a trial on some pages keeps the parts of the site model on those pages, with an example that is measured", () => {
  const model = {
    pageTypes: [{ id: "start", representative: "/", pages: ["/"] }, { id: "nieuws", representative: "/n1", pages: ["/n1", "/n2"] }],
    components: [{ id: "chat", pageTypes: ["start"] }, { id: "menu", pageTypes: ["start", "nieuws"] }],
    readRequests: ["zoek"],
  };
  assert.deepEqual(modelForPages(model, ["/n2"]), { pageTypes: [{ id: "nieuws", representative: "/n2", pages: ["/n2"] }], components: [{ id: "menu", pageTypes: ["nieuws"] }], readRequests: ["zoek"] });
});
