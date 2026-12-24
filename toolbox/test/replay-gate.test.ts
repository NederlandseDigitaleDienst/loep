import assert from "node:assert/strict";
import { test } from "node:test";
import { originMover } from "../src/lib/side-run.ts";
import { closingSteps, compareFacts, confirmed, factsOf, gateMarkdown, markKnown, measuredAtPlace, measuredOf, placeOf, planGate, stopsPipeline, type GateChange, type GateEntry, type GateSummary } from "../src/lib/replay-gate.ts";
import type { Observation, Step } from "../src/session/observations.ts";

const method = (result: unknown) => ({ methods: [{ method: "m", implementation: "loep", version: "1", result }] });
const nameResult = (name: string, role = "button", properties: Record<string, unknown> = {}) => method({ name, role, properties });
const compared = (command: string, was: unknown, is: unknown, criteria = ["4.1.2"]): GateChange[] => compareFacts(factsOf(command, was, criteria)!, factsOf(command, is, criteria)!)!;
const kinds = (changes: GateChange[]): string[] => changes.map((change) => `${change.kind} ${change.key}`);

test("a name: another one is different, none at all is worse, and a state that is no longer told is worse", () => {
  assert.deepEqual(compared("name", nameResult("Menu"), nameResult("Menu")), []);
  assert.deepEqual(kinds(compared("name", nameResult("Menu"), nameResult("Hoofdmenu"))), ["changed naam"]);
  assert.deepEqual(kinds(compared("name", nameResult("Menu"), nameResult(""))), ["worse heeft een naam", "changed naam"]);
  assert.deepEqual(kinds(compared("name", nameResult("Menu"), nameResult("Menu", "generic"))), ["worse heeft een rol"]);
  assert.deepEqual(kinds(compared("name", nameResult("Menu", "button", { expanded: false }), nameResult("Menu"))), ["worse meldt de toestand expanded"]);
  // Gone from the tree is said once, not once more for everything that follows from it.
  assert.deepEqual(kinds(compared("ax", nameResult("Menu"), method({ ignored: true, name: "", role: "none" }))), ["worse aanwezig voor hulpsoftware"]);
});

test("focus and contrast: gone is worse, what the instrument cannot tell is not worse and not the same", () => {
  const focus = (share: number | null, ratio: number | null = 5, coveredBy: string[] | null = null) => method({ focusable: true, focusPixelShare: share, indicatorRatio: ratio, coveredBy, focusNotMeasured: null });
  assert.deepEqual(compared("focus", focus(0.12), focus(0.1312)), [], "another share of pixels is no difference");
  assert.deepEqual(kinds(compared("focus", focus(0.12), focus(0))), ["worse focus is te zien"]);
  assert.deepEqual(kinds(compared("focus", focus(0.12), focus(0.12, 5, ["#balk"]))), ["worse element met focus ligt onder iets anders"]);
  const contrast = (outcome: string, ratio: number | null) => method({ text: [{ outcome, ratio }], control: null, graphic: null, shapes: [] });
  assert.deepEqual(kinds(compared("contrast", contrast("passed", 7), contrast("failed", 2.1))), ["worse tekst met te weinig contrast"]);
  assert.deepEqual(kinds(compared("contrast", contrast("failed", 2.1), contrast("passed", 7))), ["better tekst met te weinig contrast"]);
  assert.deepEqual(kinds(compared("contrast", contrast("passed", 7), contrast("cantTell", null))), ["undecided tekst met te weinig contrast"]);
  assert.equal(measuredOf(compared("contrast", contrast("passed", 7), contrast("cantTell", null))).status, "unmeasurable");
  assert.equal(compareFacts(factsOf("contrast", contrast("cantTell", null), [])!, factsOf("contrast", contrast("failed", 2), [])!), null, "an evaluation that could not tell either is no yardstick");
});

test("the rule engines are read for the criteria that lean on them, and only where two agree", () => {
  const rules = (...elements: [string, string[]][]) => ({ methods: [], grouped: { elements: elements.map(([criterion, failed], index) => ({ criterion, where: `main > p:nth-of-type(${index + 1})`, verdicts: Object.fromEntries(failed.map((engine) => [engine, "failed"])) })) } });
  assert.deepEqual(compared("rules", rules(), rules(["4.1.2", ["alfa"]], ["1.4.3", ["alfa", "axe-core"]])), []);
  assert.deepEqual(kinds(compared("rules", rules(), rules(["4.1.2", ["alfa", "ibm"]]))), ["worse plekken die twee of meer regelsets afkeuren onder 4.1.2"]);
});

test("an action: a press that does nothing any more is worse, and under 3.2.2 a page that moves by itself is", () => {
  const acted = (fields: Record<string, unknown>) => ({ navigated: false, urlChanged: false, dialogsBefore: 0, dialogsAfter: 0, expandedBefore: 0, expandedAfter: 0, appeared: [], disappeared: [], liveRegionMessages: [], focus: { tag: "button", text: "Menu" }, ...fields });
  assert.deepEqual(kinds(compared("click", acted({ expandedAfter: 1, appeared: ["Contact"] }), acted({}))), ["worse de handeling doet iets"]);
  assert.deepEqual(kinds(compared("click", acted({ appeared: ["Verzonden"], liveRegionMessages: ["Verzonden"] }), acted({ appeared: ["Verzonden"] }), ["4.1.3"])), ["worse melding voor hulpsoftware"]);
  assert.deepEqual(kinds(compared("select", acted({}), acted({ navigated: true }), ["3.2.2"])).filter((kind) => kind.startsWith("worse")), ["worse gaat vanzelf naar een andere pagina of opent een venster"]);
});

test("text spacing never stops a pipeline, and a picture has no rule", () => {
  const spacing = (lost: boolean) => method({ newlyClipped: lost ? [{ tag: "a", text: "Menu", textCut: { lost: true } }] : [] });
  assert.deepEqual(kinds(compared("spacing", spacing(false), spacing(true))), ["changed tekst die wegvalt bij ruimere tekstafstand"]);
  assert.equal(factsOf("crop", {}, []), null);
});

const step = (command: string, target: string | null, args: string[] = []): Step => ({ command, args, options: {}, target: target ? [target] : null });
const seen = (nr: number, command: string, result: unknown, extra: Partial<Observation> = {}): Observation =>
  ({ id: `j-${String(nr).padStart(4, "0")}`, nr, session: "j", command, args: ["3"], options: {}, error: null, result, target: { ref: 3, path: ["#menu"], tag: "button", role: "button", text: "Menu" }, state: { id: "s1", start: { url: "https://site.nl/", width: 1280, height: 800, scheme: "light" }, steps: [] }, images: [], popups: [], alerts: [], blocked: [], ...extra }) as unknown as Observation;
const criterion = (id: string, outcome: string, evidence: string[]) => ({ id, outcome, observations: [{ evidence }], findings: [] }) as never;

test("the plan: what is measured again, once for the same place, and why the rest is not", () => {
  const start = seen(1, "x", null).state.start;
  const observations = [
    seen(1, "name", nameResult("Menu")),
    // The same button in the same state, under another number in another session.
    seen(2, "name", nameResult("Menu"), { args: ["17"] }),
    seen(3, "crop", {}),
    seen(4, "click", { navigated: true, focus: null }, { writes: [{ method: "POST" }] as never, state: { id: "s2", start, steps: [step("type", "#naam", ["name"])] }, target: { path: ["#verstuur"] } as never }),
    seen(5, "name", nameResult("Bedankt", "heading"), { state: { id: "s3", start, steps: [step("type", "#naam", ["name"]), step("click", "#verstuur")] } }),
    seen(6, "document", {}, { state: { id: "0", start: null, steps: [] } }),
    seen(7, "name", nameResult("Menu"), { error: "geen antwoord" }),
  ];
  const plan = planGate({ criteria: [criterion("4.1.2", "passed", ["j-0001", "j-0003", "j-0004", "j-0005", "facts"]), criterion("2.4.4", "failed", ["j-0002", "j-0007"]), criterion("1.2.1", "passed", ["j-0006"]), criterion("1.3.1", "cantTell", ["j-0001"])] }, observations);
  assert.deepEqual(plan.items.map((item) => [item.observation.id, item.same, item.criteria.map((entry) => entry.id)]), [["j-0001", ["j-0002"], ["4.1.2", "2.4.4"]]]);
  assert.deepEqual(plan.skipped.map((entry) => [entry.observation, entry.reason]), [["j-0003", "no-rule"], ["j-0004", "sent"], ["j-0005", "sent"], ["j-0006", "no-page"], ["j-0007", "failed"]]);
  assert.deepEqual(plan.criteria.map((entry) => [entry.id, entry.cited, entry.guarded]), [["1.2.1", 1, 0], ["2.4.4", 2, 1], ["4.1.2", 5, 1]]);
  assert.deepEqual(planGate({ criteria: [criterion("4.1.2", "passed", ["j-0001"]), criterion("2.4.4", "failed", ["j-0002"])] }, observations, ["2.4.4"]).items.map((item) => item.observation.id), ["j-0002"]);
});

test("a place that is gone stops the pipeline under a passed criterion and never counts as solved", () => {
  const gone = { status: "unmeasurable" as const, changes: [], reasonNl: "het element van de waarneming is niet teruggevonden" };
  assert.equal(stopsPipeline(gone, [{ id: "2.4.7", outcome: "passed" }], false), true);
  assert.equal(stopsPipeline(gone, [{ id: "2.4.7", outcome: "failed" }], true), false);
  const changed = measuredOf(compared("name", nameResult("Menu"), nameResult("Hoofdmenu")));
  assert.equal(stopsPipeline(changed, [{ id: "4.1.2", outcome: "passed" }], false), false);
  assert.equal(stopsPipeline(changed, [{ id: "4.1.2", outcome: "passed" }], true), true);
});

test("only what two measurements both saw counts", () => {
  const worse = measuredOf(compared("name", nameResult("Menu"), nameResult("")));
  assert.equal(confirmed(worse, worse).unstable, undefined);
  assert.equal(confirmed(worse, { status: "same", changes: [], reasonNl: null }).unstable, true);
  assert.deepEqual(kinds(confirmed(worse, measuredOf(compared("name", nameResult("Menu"), nameResult("Hoofdmenu")))).changes), ["changed naam"]);
});

test("the steps of a blocker are recognised at the start, and an origin moves without touching one that only begins like it", () => {
  const close = step("click", "#sluit");
  assert.equal(closingSteps([close, step("click", "#menu")], [[close]]), 1);
  assert.equal(closingSteps([step("click", "#menu"), close], [[close]]), 0);
  const move = originMover("https://site.nl", "http://localhost:3000");
  assert.equal(move("https://site.nl/a https://site.nl.example/b https://site.nl:8443/c \"https://site.nl\""), "http://localhost:3000/a https://site.nl.example/b https://site.nl:8443/c \"http://localhost:3000\"");
});

const entry = (fields: Partial<GateEntry>): GateEntry => ({ observation: "j-0001", also: [], command: "name", criteria: [{ id: "4.1.2", outcome: "passed" }], path: "/", width: 1280, scheme: "light", element: 'button "Menu"', steps: 0, status: "same", changes: [], reasonNl: null, stops: false, ...fields });

test("a difference the baseline had in the same way is known, another one is not", () => {
  const changes = compared("name", nameResult("Menu"), nameResult(""));
  const before = entry({ status: "different", changes, stops: true });
  const same = structuredClone(before);
  const other = entry({ status: "unmeasurable", reasonNl: "weg", stops: true });
  markKnown([same, other], { entries: [before] });
  assert.deepEqual([same.known, same.stops, other.known, other.stops], [true, false, undefined, true]);
});

test("the page for a reader says what is gone without calling it solved, and what is not guarded", () => {
  const summary: GateSummary = {
    schema: 1, kind: "quick-from", noticeNl: "", evaluation: { site: "site.nl", evaluatedAt: "2026-12-01T00:00:00Z", toolboxVersion: "0.47.1", sealed: "whole" }, site: "https://site.nl/", startedAt: "", finishedAt: "2026-12-24T00:00:00Z", strict: false, ok: false,
    counts: { measured: 2, same: 0, different: 0, unmeasurable: 2, stops: 1 },
    entries: [entry({ status: "unmeasurable", reasonNl: "het element is weg", stops: true }), entry({ observation: "j-0002", criteria: [{ id: "2.4.4", outcome: "failed" }], status: "unmeasurable", reasonNl: "het element is weg" })],
    skipped: [{ observation: "j-0003", command: "crop", criteria: ["1.1.1"], reason: "no-rule" }],
    criteria: [{ id: "4.1.2", outcome: "passed", cited: 1, guarded: 1 }, { id: "1.1.1", outcome: "passed", cited: 1, guarded: 0 }],
  };
  const page = gateMarkdown(summary);
  assert.match(page, /## Houdt de pipeline tegen[\s\S]*j-0001[\s\S]*## Plek van een bevinding niet meer te meten[\s\S]*recheck[\s\S]*j-0002/);
  assert.match(page, /Zonder zo'n meting: 1\.1\.1 /);
  assert.doesNotMatch(page, /—/);
});

test("an element is found at its path, by its words at another one, or not at all", () => {
  const element = (path: string, text: string, heading = "Nieuws", role = "link") => ({ path: [path], tag: "a", role, text, heading });
  const second = element("ul > li:nth-of-type(2) > a", "Dijk dicht");
  assert.deepEqual(placeOf(second, second, []), { at: "own", path: second.path });
  // A counter that moved on and another role are the same element: the second is for the measurement to find.
  assert.equal(placeOf(element("a", "Berichten 3"), element("a", "Berichten 12"), []).at, "own");
  assert.equal(placeOf(second, { ...second, role: "button" }, []).at, "own");
  // But the link to page 3 is not the link to page 2, when that one is further on.
  assert.deepEqual(placeOf(element("a:nth-of-type(2)", "Pagina 2"), element("a:nth-of-type(2)", "Pagina 3"), [element("a:nth-of-type(3)", "Pagina 2")]), { at: "moved", path: ["a:nth-of-type(3)"] });
  // One item more in front: at the path stands the neighbour, and the element is one further.
  const third = element("ul > li:nth-of-type(3) > a", "Dijk dicht");
  assert.deepEqual(placeOf(second, element("ul > li:nth-of-type(2) > a", "Brug open"), [element("ul > li:nth-of-type(2) > a", "Brug open"), third]), { at: "moved", path: third.path });
  assert.equal(placeOf(second, null, [third, { ...third, path: ["footer > a"], heading: "Contact" }]).at, "moved");
  assert.equal(placeOf(second, null, [third, { ...third, path: ["footer > a"] }]).at, "gone", "two that could be it");
  assert.deepEqual(placeOf(second, element(second.path[0]!, "Brug open"), []), { at: "replaced", path: second.path, now: "Brug open" });
  assert.equal(placeOf(second, null, []).at, "gone");
  // Without words it goes by what it stands under, and never to another place.
  const icon = element("p > a", "");
  assert.equal(placeOf(icon, element("p > a", "", "Contact"), [icon]).at, "replaced");
  assert.equal(placeOf(icon, null, [element("div > a", "")]).at, "gone");
});

test("what stands at the place of another element can be wrong, and never makes a finding better", () => {
  const replaced = { at: "replaced" as const, path: ["a"], now: "Brug open" };
  const change = (kind: "worse" | "better") => ({ key: "contrast", kind, was: "3", is: "5" });
  assert.equal(measuredAtPlace(measuredOf([]), replaced).status, "unmeasurable");
  assert.deepEqual(measuredAtPlace(measuredOf([change("better")]), replaced), { status: "unmeasurable", changes: [], reasonNl: 'op deze plek staat nu "Brug open"' });
  assert.equal(measuredAtPlace(measuredOf([change("worse")]), replaced).status, "different");
  assert.equal(measuredAtPlace(measuredOf([change("better")]), { at: "moved", path: ["b"] }).status, "different");
});

test("a page that no longer says which language it is in is worse, also when that says nothing about its text", () => {
  const lang = (declared: string | null) => factsOf("lang", { subject: { declared, verdict: declared ? "match" : "none" }, blocks: [] }, ["3.1.1"])!;
  assert.deepEqual(compareFacts(lang("nl"), lang(null))!.map((change) => [change.key, change.kind]), [["pagina zegt in welke taal ze is", "worse"], ["opgegeven taal klopt niet", "changed"]]);
  assert.deepEqual(compareFacts(lang("nl"), lang("nl")), []);
});
