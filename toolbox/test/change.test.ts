import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { applyChange, CHANGE_FILE, CHANGE_SCHEMA, changeProblems, editsNotMade, editsSeen, recordAttempts, TRIAL_FILE, trialRefusalNl, type Change } from "../src/lib/change.ts";
import { modelForPages, trialRun, tryChange } from "../src/commands/try.ts";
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
  // The measurement without the change holds a part of a run, and is no evaluation either.
  const beside = tempDir("loep-trial-");
  writeFileSync(join(beside, TRIAL_FILE), "{}");
  assert.match(trialRefusalNl(beside, "tasks") ?? "", /geen onderzoek/);
});

/** A run as far as a trial reads it, with a pace, a site that refused, and a login. */
function sourceRun(origin: string): string {
  const run = tempDir("loep-bron-");
  const write = (name: string, content: unknown): void => writeFileSync(join(run, name), JSON.stringify(content));
  write("inventory.json", { origin, baseUrl: `${origin}/` });
  write("sample.json", { items: [{ slug: "a", url: `${origin}/a.html` }] });
  write("site.json", { pageTypes: [{ id: "a", representative: `${origin}/a.html`, pages: [`${origin}/a.html`] }] });
  write("manifest.json", { steps: [], navigationDelayMs: 5000, login: { origin, role: null } });
  write("blockades.json", { entries: [] });
  write("login-session.json", { origin });
  return run;
}

test("a trial keeps the pace and the refusals of the run, and gives no permission to send", async () => {
  const source = sourceRun("http://127.0.0.1:1");
  writeFileSync(join(source, "manifest.json"), JSON.stringify({ steps: [], navigationDelayMs: 5000, writes: { grants: [] } }));
  const dir = join(tempDir("loep-proef-"), "met");
  await trialRun(source, dir, ["http://127.0.0.1:1/a.html"], change({ url: PAGE, find: "a", replace: "b" }));
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
  assert.equal(manifest.navigationDelayMs, 5000);
  assert.equal(manifest.writes, undefined);
  for (const name of ["blockades.json", CHANGE_FILE, TRIAL_FILE]) assert.ok(existsSync(join(dir, name)), name);
  assert.match(readFileSync(join(dir, ".gitignore"), "utf8"), /login-session\.json/);
});

test("a trial does not start inside the run, nor behind a login elsewhere", async () => {
  const source = sourceRun("https://voorbeeld.nl");
  const file = join(tempDir("loep-wijziging-"), "wijziging.json");
  writeFileSync(file, JSON.stringify(change({ url: PAGE, find: "a", replace: "b" })));
  await assert.rejects(tryChange({ run: source, change: file, finding: file, out: join(source, "proef") }), /ligt in het onderzoek zelf/);
  await assert.rejects(tryChange({ run: source, change: file, finding: file, out: join(tempDir("loep-uit-"), "proef") }), /achter een inlog/);
});

test("a line that was reworded is not lost, a line that is gone is", () => {
  assert.deepEqual(lostText("Lees meer\nBel ons op 14 0345", "Lees meer over parkeren\nBel ons op 14 0345"), []);
  assert.deepEqual(lostText("Lees meer\nBel ons op 14 0345", "Lees meer"), ["Bel ons op 14 0345"]);
  assert.deepEqual(lostText("Lees meer\nLees meer", "Lees meer"), ["Lees meer"]);
});

interface Side {
  controls?: { role: string; name: string; hidden?: boolean }[];
  text?: string;
  failed?: Record<string, unknown>[];
  collectError?: string;
  /** Fields of facts.json, such as the images or the files that did not load. */
  facts?: Record<string, unknown>;
  /** An engine that broke off in the light measurement. */
  broken?: string;
  /** Files of the page that are left out, as when a measurement was not made. */
  without?: string[];
  contrast?: { failed: number; cantTell: number };
  /** Text that fails on contrast on the page; in a state, what an open window covers starts with "achter ". */
  pale?: string[];
  state?: { reached?: boolean; pale?: string[]; failed?: Record<string, unknown>[]; text?: string; controls?: { role: string; name: string; hidden?: boolean }[]; aria?: string; stops?: number; openWith?: string; url?: string };
  /** Lines a timer of the page put there or took away. */
  timed?: string[];
}

const ENGINES_OK = { "axe-core": { ok: true }, alfa: { ok: true } };

function side(dir: string, name: string, { controls = [], text = "", failed = [], collectError, facts = {}, broken, without = [], pale, contrast = pale && { failed: 0, cantTell: 0 }, state, timed }: Side): string {
  const run = join(dir, name);
  const page = join(run, "pages", "a");
  mkdirSync(join(page, "probes"), { recursive: true });
  const write = (path: string, content: unknown): void => {
    if (!without.includes(path)) writeFileSync(join(page, path), typeof content === "string" ? content : JSON.stringify(content));
  };
  const results = (entries: Record<string, unknown>[]): unknown[] => entries.map((entry) => ({ engine: "axe-core", outcome: "failed", criteria: ["4.1.2"], nodes: [], ...entry }));
  writeFileSync(join(run, "sample.json"), JSON.stringify({ items: [{ slug: "a", url: PAGE }] }));
  const paleRows = (texts: string[]) => texts.map((text) => ({ outcome: "failed", text: text.replace("achter ", ""), foreground: "#999999", background: "#ffffff", ...(text.startsWith("achter ") ? { behindOverlay: "#venster" } : {}) }));
  const controlFacts = (entries: NonNullable<Side["controls"]>) => entries.map(({ role, name: label, hidden = false }, position) => ({ path: [String(position)], ariaHidden: hidden, ax: { ignored: hidden, role, name: label } }));
  write("facts.json", { controls: controlFacts(controls), ...(collectError ? { collectError } : {}), ...facts });
  write("text.txt", text);
  write("engines-light.json", { status: { ...ENGINES_OK, ...(broken ? { [broken]: { ok: false, error: "afgebroken" } } : {}) }, results: broken ? [] : results(failed) });
  write("engines-dark.json", { status: ENGINES_OK, results: [] });
  for (const probe of ["tabwalk", "tabwalk-narrow", "reflow", "zoom200"]) write(`probes/${probe}.json`, {});
  write("probes/timelimits.json", { timers: timed ? [{ shownText: timed, removedText: [] }] : [] });
  if (contrast) {
    const measurements = [...(["failed", "cantTell"] as const).flatMap((outcome) => Array.from({ length: contrast[outcome] }, () => ({ outcome }))), ...paleRows(pale ?? [])];
    writeFileSync(join(run, "contrast.json"), JSON.stringify([null, 320].flatMap((width) => ["light", "dark"].map((scheme) => ({ url: PAGE, scheme, ...(width ? { width } : {}), measurements })))));
  }
  if (state) {
    mkdirSync(join(run, "site-states", "menu"), { recursive: true });
    writeFileSync(join(run, "site-states", "menu", "engines.json"), JSON.stringify({ status: ENGINES_OK, results: results(state.failed ?? []) }));
    writeFileSync(join(run, "site-states", "menu", "text.txt"), state.text ?? "");
    if (state.stops !== undefined) writeFileSync(join(run, "site-states", "menu", "tabwalk.json"), JSON.stringify({ stops: Array.from({ length: state.stops }, () => ({})) }));
    writeFileSync(join(run, "site-states", "menu", "aria.yaml"), state.aria ?? "");
    writeFileSync(join(run, "site-states", "menu", "facts.json"), JSON.stringify({ controls: controlFacts(state.controls ?? []) }));
    writeFileSync(join(run, "site-states.json"), JSON.stringify({ states: [{ id: "menu", dir: "site-states/menu", url: state.url ?? PAGE, openWith: state.openWith ?? "open", reached: state.reached ?? true, ...(state.pale ? { contrast: { failed: state.pale.filter((text) => !text.startsWith("achter ")).length, cantTell: 0 } } : {}) }] }));
    if (state.pale) writeFileSync(join(run, "site-states", "menu", "contrast.json"), JSON.stringify({ measurements: paleRows(state.pale) }));
  }
  return run;
}

const tried = change({ url: PAGE, find: "a", replace: "b" });
function compared(before: Side | Side[], after: Side, made = true) {
  const dir = tempDir("loep-compare-");
  const without = [before].flat().map((entry, position) => side(dir, `zonder-${position}`, entry));
  const withChange = side(dir, "met", after);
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
  // An image without a name has no name to miss, and is gone all the same.
  const image = (visible: boolean) => ({ images: [{ visible, box: { width: 9, height: 9 }, ariaHidden: true, ax: { ignored: true } }] });
  assert.equal(compared({ facts: image(true) }, { facts: image(false) }).outcome, "iets verdwenen");
});

test("a new failure, a page that was not measured and a change that was not made each have their own outcome", () => {
  assert.equal(compared(BROKEN, { ...BROKEN, failed: [{ rule: "button-name", nodeCount: 2 }] }).outcome, "nieuw gebrek");
  assert.equal(compared(BROKEN, { ...BROKEN, collectError: "time-out" }).outcome, "niet gemeten");
  assert.equal(compared(BROKEN, BROKEN, false).outcome, "niet toegepast");
});

test("a measurement that broke off or is missing is never a page without damage", () => {
  const incomplete: [string, Side, Side][] = [
    ["an engine broke off with the change", BROKEN, { ...BROKEN, broken: "axe-core" }],
    ["an engine broke off without it", { ...BROKEN, broken: "alfa" }, BROKEN],
    ["a probe is missing with the change", BROKEN, { ...BROKEN, without: ["probes/reflow.json"] }],
    ["a probe is missing on both sides", { ...BROKEN, without: ["probes/reflow.json"] }, { ...BROKEN, without: ["probes/reflow.json"] }],
    ["a script did not arrive", BROKEN, { ...BROKEN, facts: { notLoaded: [{ url: "https://voorbeeld.nl/app.js" }] } }],
    ["contrast was only measured with the change", BROKEN, { ...BROKEN, contrast: { failed: 3, cantTell: 0 } }],
    ["a state is missing with the change", { ...BROKEN, state: {} }, BROKEN],
  ];
  for (const [what, before, after] of incomplete) assert.equal(compared(before, after).outcome, "niet gemeten", what);
});

test("text whose contrast can no longer be measured is no better contrast", () => {
  const result = compared({ contrast: { failed: 2, cantTell: 0 } }, { contrast: { failed: 0, cantTell: 2 } });
  assert.equal(result.outcome, "iets verdwenen");
  assert.match(result.lost.map((line) => line.textNl).join(), /niet te bepalen van 0 naar 2/);
});

test("what fails inside an opened state counts, and so does a state that no longer opens", () => {
  assert.equal(compared({ state: {} }, { state: { failed: [{ rule: "button-name", nodeCount: 1 }] } }).outcome, "nieuw gebrek");
  assert.equal(compared({ state: {} }, { state: { reached: false } }).outcome, "iets verdwenen");
});

test("what already differs between two measurements without the change is not blamed on the change", () => {
  const [first, second] = [{ text: "Vast\nBericht over de markt" }, { text: "Vast\nNieuws van gisteren" }];
  assert.equal(compared([first], second).outcome, "iets verdwenen");
  assert.equal(compared([first, second], second).outcome, "geen schade gezien");
  assert.equal(compared([first, second], { text: "" }).outcome, "iets verdwenen");
});

test("a block that changes its message by itself shows a line at another moment, and only then it is no loss", () => {
  const [before, after] = [{ text: "Markt op zaterdag", state: { text: "Nieuws" } }, { text: "Nieuws", state: { text: "Markt op zaterdag\nNieuws" } }];
  assert.equal(compared(before, after).outcome, "iets verdwenen");
  const timed = ["Markt op zaterdag"];
  assert.equal(compared({ ...before, timed }, { ...after, timed: [] }).outcome, "geen schade gezien");
  assert.equal(compared({ ...before, timed }, { text: "Nieuws", state: { text: "Nieuws" }, timed: [] }).outcome, "iets verdwenen");
  // The title of the message also stands in a list further on, so the timer did not report it.
  const list = (first: string) => `Markt\n${first}\nNieuws\nMarkt`;
  assert.equal(compared({ text: list("Markt op zaterdag"), state: {}, timed }, { text: "Feest\nFeest op zondag\nNieuws\nMarkt", state: { text: "Markt op zaterdag" }, timed: [] }).outcome, "geen schade gezien");
  assert.equal(compared({ text: list("Markt op zaterdag"), state: {}, timed }, { text: "Feest\nFeest op zondag\nNieuws", state: { text: "Markt op zaterdag" }, timed: [] }).outcome, "iets verdwenen");
  // Another line on a page with such a block does not pass, and is a loss: also when a narrow window still has it, or when the change lets a timer take it away.
  const phone = { text: "Bel ons op 14 0345", state: { text: "Bel ons op 14 0345", openWith: "open --width 360" } };
  assert.equal(compared({ ...phone, timed }, { ...phone, text: "", timed }).outcome, "iets verdwenen");
  assert.equal(compared({ ...phone, timed }, { ...phone, text: "", timed: ["Bel ons op 14 0345"] }).outcome, "iets verdwenen");
});

test("a state that no measurement opened is named, because nobody saw what the change does there", () => {
  const result = compared({ state: { reached: false } }, { state: { reached: false } });
  assert.deepEqual([result.outcome, result.unseen.length], ["geen schade gezien", 1]);
  assert.match(trialMarkdown(tried, result, "Bevinding", null), /Niet bekeken, dus onbekend/);
});

test("what a window that opened keeps out of reach is not lost, as long as the page still has it", () => {
  const link = { role: "link", name: "Home" };
  const behind = { controls: [{ ...link, hidden: true }], aria: '- dialog "Cookies"' };
  assert.equal(compared({ controls: [link], state: { controls: [link] } }, { controls: [link], state: behind }).outcome, "geen schade gezien");
  assert.equal(compared({ controls: [link], state: { controls: [link] } }, { controls: [link], state: { ...behind, aria: "" } }).outcome, "iets verdwenen");
  assert.equal(compared({ controls: [link], state: { controls: [link] } }, { state: behind }).outcome, "iets verdwenen");
  // A window that was a dialog already excuses nothing: what goes missing then was in it, with or without a name.
  for (const name of ["", "Sluiten"]) {
    const close = { role: "button", name };
    const dialog = { aria: behind.aria, controls: [close], stops: 5 };
    assert.equal(compared({ controls: [close], state: dialog }, { controls: [close], state: { ...dialog, controls: [{ ...close, hidden: true }] } }).outcome, "iets verdwenen", name);
    assert.equal(compared({ controls: [close], state: dialog }, { controls: [close], state: { ...dialog, stops: 1 } }).outcome, "iets verdwenen");
  }
});

test("a failure the page already had is not new when a window no longer lies over it", () => {
  const failing = { rule: "button-name", nodeCount: 1, nodes: [{ target: "#a" }] };
  assert.equal(compared({ failed: [failing], state: {} }, { failed: [failing], state: { failed: [failing] } }).outcome, "geen schade gezien");
  assert.equal(compared({ failed: [failing], state: {} }, { failed: [failing], state: { failed: [{ ...failing, nodes: [{ target: "#b" }] }] } }).outcome, "nieuw gebrek");
  // On the page itself nothing excuses more failures, and a path can hold another element with another reason.
  const on = (...targets: string[]) => ({ failed: [{ rule: "button-name", nodeCount: targets.length, nodes: targets.map((target) => ({ target })) }] });
  assert.equal(compared([on("#a"), on("#b")], on("#a", "#b")).outcome, "nieuw gebrek");
  const because = (message: string) => [{ ...failing, nodes: [{ target: "/html[1]/p[1]", message }] }];
  assert.equal(compared({ failed: because("2.6:1"), state: {} }, { failed: because("2.6:1"), state: { failed: because("1.3:1") } }).outcome, "nieuw gebrek");
  // A change that makes the page longer can move text with too little contrast out from behind the window.
  const pale = (...texts: string[]) => ({ pale: ["12 mei", "28 april"], state: { pale: texts } });
  assert.equal(compared(pale("12 mei", "achter 28 april"), pale("12 mei", "28 april")).outcome, "geen schade gezien");
  assert.equal(compared(pale("12 mei"), pale("12 mei", "Sluiten")).outcome, "nieuw gebrek");
  // The same words elsewhere on the page do not excuse a new place, nor does each of two measurements that had one.
  assert.equal(compared(pale(), pale("28 april", "28 april")).outcome, "nieuw gebrek");
  assert.equal(compared([pale("12 mei", "achter 28 april"), pale("12 mei", "achter 28 april")], pale("12 mei", "28 april", "28 april")).outcome, "nieuw gebrek");
  assert.equal(compared([pale("12 mei", "achter 28 april"), pale("12 mei")], pale("12 mei", "28 april")).outcome, "nieuw gebrek");
  // What only failed in dark colours is new in a state in light ones.
  assert.equal(compared({ failed: [failing], state: { openWith: "open --scheme dark" } }, { failed: [failing], state: { openWith: "open --scheme dark", failed: [failing] } }).outcome, "nieuw gebrek");
});

test("an icon that became a button with the same name is still there", () => {
  const image = { images: [{ visible: true, box: { width: 9, height: 9 }, ax: { role: "img", name: "Uitleg" } }] };
  const result = compared({ facts: image }, { controls: [{ role: "button", name: "Uitleg" }] });
  assert.ok(result.changed.some((line) => /nu een bedieningselement/.test(line.textNl)));
  assert.ok(!result.lost.some((line) => /hulpsoftware/.test(line.textNl)));
  // A heading that became a button is no heading any more.
  assert.equal(compared({ facts: { headings: [{ ax: { role: "heading", name: "Vraag" } }] } }, { controls: [{ role: "button", name: "Vraag" }] }).outcome, "iets verdwenen");
});

test("a state that opens on a page outside the trial counts when it no longer opens, and is named when it was not compared", () => {
  const elsewhere = { url: "https://voorbeeld.nl/" };
  assert.equal(compared({ state: elsewhere }, { state: { ...elsewhere, reached: false } }).outcome, "iets verdwenen");
  assert.match(compared({ state: elsewhere }, { state: elsewhere }).unseen[0]!.textNl, /buiten de proef/);
  assert.match(compared([{ state: {} }, { state: { reached: false } }], { state: {} }).unseen[0]!.textNl, /niet elke keer open/);
});

test("a rule for something an evaluation does not ask is named, and is no defect", () => {
  const result = compared({}, { failed: [{ rule: "sia-r111", criteria: ["2.5.5"], nodeCount: 1 }] });
  assert.deepEqual([result.outcome, result.changed.length], ["geen schade gezien", 1]);
});

test("another element that fails the same rule, and another name, are shown", () => {
  const failing = (target: string, name: string): Side => ({ controls: [{ role: "button", name }], failed: [{ rule: "button-name", nodeCount: 1, nodes: [{ target }] }] });
  assert.equal(compared(failing("#a", "Bestellen"), failing("#z", "Reclame")).changed.length, 2);
});

test("the proposal holds the change, also when its text has backticks, and does not say the defect is solved", () => {
  const text = trialMarkdown(change({ url: PAGE, find: "a ``` b", replace: "" }), compared(BROKEN, BROKEN), "Bevinding", null);
  assert.match(text, /````\na ``` b\n````/);
  assert.match(text, /\(niets\)/);
  assert.match(text, /Of het gebrek voor een bezoeker weg is, zeggen ze niet/);
  assert.match(text, /Beoordeeld door een agent: \*\*nog niet\*\*/);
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

test("a trial that is stopped leaves no link to the session of a person", { skip: process.platform === "win32" }, async () => {
  const dir = tempDir("loep-stop-");
  const write = (name: string, value: unknown): void => writeFileSync(join(dir, name), JSON.stringify(value));
  write("sample.json", { items: [{ url: PAGE }] });
  write("site.json", { pageTypes: [], components: [] });
  write("secrets.json", { schema: "loep/secrets/1", secrets: [], guarded: [], private: {} });
  // The second has two agents of loep that listen for a stop as well.
  for (const [at, [signal, agents, end]] of ([["SIGINT", 0, [130, null]], ["SIGTERM", 2, [143, null]]] as const).entries()) {
    const out = join(dir, `met-${at}`);
    const script = `import { listenForStop } from ${JSON.stringify(new URL("../src/harness/waves.ts", import.meta.url).href)}; for (let agent = 0; agent < ${agents}; agent++) listenForStop(() => undefined); import { trialRun } from ${JSON.stringify(new URL("../src/commands/try.ts", import.meta.url).href)}; await trialRun(${JSON.stringify(dir)}, ${JSON.stringify(out)}, [${JSON.stringify(PAGE)}], null); process.stdout.write("klaar"); setInterval(() => undefined, 1000);`;
    const child = spawn(process.execPath, ["--input-type=module", "--eval", script], { stdio: ["ignore", "pipe", "inherit"] });
    const ended = once(child, "exit");
    await once(child.stdout, "data");
    assert.ok(lstatSync(join(out, "secrets.json")).isSymbolicLink());
    child.kill(signal);
    assert.deepEqual(await ended, end);
    assert.throws(() => lstatSync(join(out, "secrets.json")), /ENOENT/);
  }
});

test("an edit on a pattern that a visited page does not have is not asked for, and no miss", () => {
  const dir = tempDir("loep-gezien-");
  const own = change({ url: "https://voorbeeld.nl/*", find: "a", replace: "b" }, { url: "https://voorbeeld.nl/*", find: "c", replace: "d" }, { url: PAGE, find: "e", replace: "f" });
  recordAttempts(dir, [{ url: PAGE, edit: 0, matches: 0 }, { url: PAGE, edit: 1, matches: 2 }, { url: PAGE, edit: 2, matches: 0 }]);
  assert.deepEqual(editsSeen(dir, own), { made: 0, missed: 2, notAsked: 1 });
});
