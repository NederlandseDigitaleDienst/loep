import assert from "node:assert/strict";
import { test } from "node:test";
import { circlePoints, crossCandidates, crossLoops } from "../src/commands/instrument-tasks.ts";
import { consistency } from "../src/lib/extractors.ts";
import { movedItems, orderChange, sameNavigation } from "../src/lib/item-order.ts";
import type { PageData, RunData } from "../src/lib/rundata.ts";
import { sweepCandidates } from "../src/lib/sweep-candidates.ts";
import { indexObservations, validateJudgeVerdict, validateVerification, type Candidate, type Finding, type JudgeContext, type ObservationRecordLike, type Verdict } from "../src/lib/verdict.ts";

/**
 * What code saw to differ is answered by a pass, not reasoned away. In the measurement for 0.48.0 the menu of the test
 * site stood in another order on the contact page; judge and verifier of 3.2.3 both saw it and both passed it, while
 * 3.2.6 had the same place as a finding. And a tooltip that broke two requirements of 1.4.13 got a finding about one.
 */

type Item = { name: string; region: string; href?: string };
const MENU = ["Home", "Nieuws", "Producten", "Afval", "Contact"];
const nav = (names: string[], region = "nav:Hoofdmenu"): Item[] => names.map((name) => ({ name, region, href: `/${name.toLowerCase()}` }));
const page = (label: string, items: Item[], extra: { landmarks?: string[]; embedded?: boolean } = {}): PageData =>
  ({
    label,
    dir: `pages/${label}`,
    item: { url: `http://site.test/${label}`, ...(extra.embedded ? { kind: "embedded" } : {}) },
    facts: {
      links: items.map(({ name, region, href }) => ({ tag: "a", text: name, visible: true, region, href: href ?? null, ax: { role: "link", name, ignored: false } })),
      controls: [],
      landmarks: (extra.landmarks ?? []).map((role) => ({ tag: "div", ax: { role, name: "", ignored: false } })),
    },
  }) as unknown as PageData;
const runOf = (pages: PageData[], extra: Partial<RunData> = {}): RunData => ({ pages, states: { dialogs: [] }, siteStates: { states: [] }, ...extra }) as unknown as RunData;
const of = (run: RunData, criterion: string): Candidate[] => sweepCandidates(run).filter((candidate) => candidate.criterion === criterion);

test("the item that moved is named, not the ones it moved past; what comes or goes moves nothing", () => {
  assert.deepEqual(movedItems(MENU, ["Contact", ...MENU.slice(0, -1)]), ["Contact"]);
  assert.deepEqual(movedItems(MENU, ["Home", "Producten", "Zoeken", "Contact"]), []);
  assert.deepEqual(movedItems(["Home", "Contact"], ["Contact", "Home"]), ["Home", "Contact"], "of two, neither is the one that moved");
  assert.deepEqual(movedItems(["Meer", "Home", "Meer"], ["Home", "Meer"]), [], "an item that stands twice has no single place");
  assert.ok(!sameNavigation(["A", "B", "C", "D", "E"], ["B", "A", "X", "Y", "Z"]), "two shared names of five are no navigation that comes back");
  assert.equal(orderChange([{ items: MENU, pages: ["P01"] }, { items: MENU.slice(1), pages: ["P02"] }]), null);
});

test("3.2.3: a menu in another order is a candidate with the pages on each side, also when the item points at the page itself; a contact link makes it one for 3.2.6 too", () => {
  const run = runOf([page("P01", nav(MENU)), page("P02", nav(MENU.slice(1))), page("P03", nav(["Contact", ...MENU.slice(0, -1)]))]);
  const [candidate, ...rest] = of(run, "3.2.3");
  assert.equal(rest.length, 0);
  assert.equal(candidate!.id, "S-V01");
  assert.equal(candidate!.page, "P03");
  assert.match(candidate!.where, /^"Contact" in nav:Hoofdmenu$/);
  assert.match(candidate!.noteNl, /Dat een item de huidige pagina aanwijst, maakt een andere plek niet goed/);
  assert.deepEqual(candidate!.sides![1], ["P03"]);
  assert.ok(candidate!.sides![0]!.includes("P01"));
  assert.deepEqual(of(run, "3.2.6").map((entry) => [entry.id, entry.where]), [["S-H01", '"Contact" in nav:Hoofdmenu']]);
  const regions = (consistency(run, "3.2.3") as { regions: { sameOrderOnAllPages: boolean }[] }).regions;
  assert.equal(regions[0]!.sameOrderOnAllPages, false);
});

test("3.2.3: items that come or go, a list that is another list per page, and an embedded window give no candidate", () => {
  const run = runOf([
    page("P01", [...nav(MENU), ...nav(["Kosten", "Aanvragen", "Bezwaar", "Termijn"], "nav:Op deze pagina")]),
    page("P02", [...nav([...MENU.slice(0, 2), "Agenda", ...MENU.slice(2)]), ...nav(["Aanvragen", "Route", "Kosten", "Parkeren", "Tijden"], "nav:Op deze pagina")]),
    page("P03", nav(MENU.toReversed()), { embedded: true }),
  ]);
  assert.deepEqual(sweepCandidates(run), []);
  const regions = (consistency(runOf(run.pages.slice(0, 2)), "3.2.3") as { regions: { region: string; identicalOnAllPages: boolean; sameOrderOnAllPages: boolean }[] }).regions;
  assert.deepEqual(regions.filter((row) => row.region === "nav:Hoofdmenu").map((row) => [row.identicalOnAllPages, row.sameOrderOnAllPages]), [[false, true]]);
});

test("3.2.3: the same change in the opened menu is one candidate with both places; regions of the page that change places are one too", () => {
  const moved = ["Contact", ...MENU.slice(0, -1)];
  const run = runOf([page("P01", nav(MENU), { landmarks: ["banner", "search", "navigation", "main"] }), page("P02", nav(moved), { landmarks: ["banner", "navigation", "search", "main"] })], {
    siteStates: { states: [{ id: "component-menu", kind: "component", reached: true, files: {}, perPageType: [{ reached: true, url: "http://site.test/P01", opened: MENU }, { reached: true, url: "http://site.test/P02", opened: moved }] }] } as unknown as RunData["siteStates"],
  });
  const candidates = of(run, "3.2.3");
  assert.deepEqual(candidates.map((candidate) => candidate.id), ["S-V01", "S-V02"]);
  assert.deepEqual(candidates[0]!.places, ["nav:Hoofdmenu", "het geopende onderdeel component-menu"]);
  assert.match(candidates[1]!.where, /^paginagebieden /);
});

test("3.2.6: a help block in the header on some pages and in the footer on the rest is one candidate; a mention in the text next to the fixed place is none", () => {
  const block = (region: string): Item[] => [{ name: "Bel 14 012", region, href: "tel:14012" }, { name: "Mail ons", region, href: "mailto:info@site.test" }];
  const [candidate, ...rest] = of(runOf([page("P01", block("footer")), page("P02", block("footer")), page("P03", block("header"))]), "3.2.6");
  assert.equal(rest.length, 0);
  assert.equal(candidate!.where, '"Bel 14 012", "Mail ons" in header');
  assert.deepEqual(candidate!.sides, [["P01", "P02"], ["P03"]]);
  assert.deepEqual(of(runOf([page("P01", block("footer")), page("P02", [...block("main"), ...block("footer")])]), "3.2.6"), []);
  assert.deepEqual(of(runOf([page("P01", block("main")), page("P02", block("aside"))]), "3.2.6"), [], "outside header, navigation and footer the place is for looking");
});

type HoverRow = NonNullable<RunData["states"]>["hover"][number];
const row = (extra: Partial<HoverRow>): HoverRow => ({ page: "P01", control: 'span "i" [main]', newContent: "Op feestdagen dicht.", trigger: "hover", dismissedByEscape: false, staysWhenPointerMovesOntoIt: false, screenshot: "states/uitleg.png", ...extra });
const hovering = (rows: HoverRow[]): RunData => runOf([page("P01", []), page("P02", [])], { states: { dialogs: [], hover: rows } as unknown as RunData["states"] });

test("1.4.13: each requirement a tooltip breaks is a candidate of its own, once for all the places it was seen", () => {
  const found = of(hovering([row({}), row({ trigger: "focus", staysWhenPointerMovesOntoIt: null }), row({ page: "P02", viewport: "smal" })]), "1.4.13");
  assert.deepEqual(found.map((candidate) => [candidate.id, candidate.aspect, candidate.places?.length]), [["S-A01", "escape", 3], ["S-A02", "pointer", 2]]);
});

test("1.4.13: text the page changed by itself, a longer label, and what meets both requirements are no candidate", () => {
  const changes = "de content verscheen niet opnieuw bij nog eens aanwijzen";
  assert.deepEqual(of(hovering([row({ staysWhenPointerMovesOntoIt: null, staysUnknownNl: changes }), row({ trigger: "focus", staysWhenPointerMovesOntoIt: null })]), "1.4.13"), []);
  assert.deepEqual(of(hovering([row({ staysWhenPointerMovesOntoIt: null, staysUnknownNl: "alleen tekst in het element zelf veranderde" })]), "1.4.13"), []);
  assert.deepEqual(of(hovering([row({ dismissedByEscape: true, staysWhenPointerMovesOntoIt: true })]), "1.4.13"), []);
});

test("1.4.13: a clock and a block of news that moves on are no content on hover or focus; a tooltip that stays open is", () => {
  const known = (control: string, newContent: string, staysUnknownNl?: string, trigger: "hover" | "focus" = "hover") => row({ control, newContent, trigger, staysWhenPointerMovesOntoIt: null, staysUnknownNl });
  const stayed = "de content bleef staan toen de muis van het element af was";
  const clock = [known('input "Naam"', "9:58", "de content verscheen niet opnieuw bij nog eens aanwijzen"), known('a "Hulp"', "9:31", undefined, "focus")];
  const news = [known('a "Home"', "De Dorpsstraat krijgt asfalt", stayed), known('a "Nieuws"', "De Dorpsstraat krijgt asfalt", undefined, "focus")];
  assert.deepEqual(of(hovering([...clock, ...news]), "1.4.13"), []);
  assert.deepEqual(of(hovering([known('span "i"', "Op feestdagen dicht", stayed)]), "1.4.13").map((candidate) => candidate.aspect), ["escape"]);
});

const PLACES: Record<string, string[]> = { "b-1-0001": ["P01"], "b-1-0002": ["P03"], "b-1-0003": ["P03"], "v-1-0001": ["P01"], "v-1-0002": ["P03"] };
const record = (id: string): ObservationRecordLike => ({ id, command: "look", error: null, state: { start: { url: "http://site.test/" } }, result: {} });
const context = (candidate: Partial<Candidate>, criterion = "3.2.3"): JudgeContext => {
  const full = { id: "S-V01", support: "gemeten" as const, ...candidate };
  return { criterion, evidenceNames: ["consistency"], pageLabels: ["P01", "P03"], observations: indexObservations(Object.keys(PLACES).map(record)), candidateIds: [full.id], candidates: [full], passCommands: ["look"], decisiveCommands: [], session: "b-1", pagesOf: (ref) => PLACES[ref] ?? [], addressedPages: ["P01", "P03"] };
};
const pass = (evidence: string[]): Verdict => ({
  criterion: "3.2.3",
  outcome: "passed",
  rule: "R3",
  summaryNl: "De herhaalde navigatie staat overal in dezelfde volgorde.",
  observations: [{ checkedNl: "Het hoofdmenu", howNl: "Bekeken op twee pagina's", observedNl: "Zeven items houden hun volgorde.", evidence: ["b-1-0001"], ruling: "noIssue" }],
  findings: [],
  candidates: [{ id: "S-V01", ruling: "noIssue", reasonNl: "Contact wijst de huidige pagina aan.", evidence }],
});
const SIDES = { sides: [["P01", "P02"], ["P03"]] };

test("a judge sets a measured difference aside only with a look of its own, and on each side of it", () => {
  assert.match(validateJudgeVerdict(pass([]), context(SIDES)).join(), /not set aside on reasoning alone/);
  assert.match(validateJudgeVerdict(pass(["v-1-0001", "v-1-0002"]), context(SIDES)).join(), /not set aside on reasoning alone/, "another session is not its own");
  assert.match(validateJudgeVerdict(pass(["b-1-0001"]), context(SIDES)).join(), /on each side\. Not looked at: one of P03/);
  assert.deepEqual(validateJudgeVerdict(pass(["b-1-0001", "b-1-0002"]), context(SIDES)), []);
  assert.deepEqual(validateJudgeVerdict({ ...pass([]), candidates: [{ id: "P01-K01", ruling: "noIssue", reasonNl: "Bekeken en in orde." }] }, context({ id: "P01-K01" })), [], "a lead of a walk is not a measurement");
});

test("a verifier is held to both sides as well", () => {
  const judge = pass(["b-1-0001", "b-1-0002"]);
  const verified = (evidence: string[]): string =>
    validateVerification({ ...pass(evidence), observations: [{ ...judge.observations[0]!, evidence: ["v-1-0001"] }], verification: { judgeOutcome: "passed", findings: [], attackNl: "Het menu op drie pagina's naast elkaar gelegd; geen ander item verschoof.", attackEvidence: ["v-1-0001"] } }, { ...context(SIDES), session: "v-1", judge }).join();
  assert.match(verified(["v-1-0001"]), /on each side/);
  assert.equal(verified(["v-1-0001", "v-1-0002"]), "");
});

const tooltip = (titleNl: string, observedNl: string): Verdict => ({
  ...pass([]),
  criterion: "1.4.13",
  outcome: "failed",
  rule: "R1",
  observations: [{ checkedNl: "De uitleg", howNl: "Aangewezen", observedNl: "De uitleg blijft staan na Escape.", evidence: ["b-1-0002"], ruling: "finding", finding: "F1" }],
  findings: [{ key: "F1", titleNl, observedNl, impactNl: "Wie inzoomt, kan de uitleg niet lezen.", fixNl: "Laat Escape de uitleg sluiten.", severity: "midden", owner: "techniek", component: null, locations: [{ page: "P03", where: ".uitleg", heading: "Openingstijden" }], pagesAffected: "P03", evidence: ["b-1-0002"] } satisfies Finding],
  candidates: [{ id: "S-A02", ruling: "finding", finding: "F1", reasonNl: "Dezelfde uitleg als de andere kandidaat." }],
});

test("1.4.13: a finding that answers for the pointer says that the content goes away under it; one about Escape alone does not", () => {
  const pointer = context({ id: "S-A02", aspect: "pointer" }, "1.4.13");
  // The finding of the measurement for 0.48.0, as it was.
  const half = tooltip("Tooltip bij openingstijden niet met Escape te sluiten", "De uitleg bij het info-icoon verschijnt bij aanwijzen en bij focus boven de tabel. Escape sluit de uitleg niet: ze blijft staan en bedekt de kolom Milieustraat.");
  assert.match(validateJudgeVerdict(half, pointer).join(), /does not say what "S-A02" measured: dat de content verdwijnt/);
  assert.deepEqual(validateJudgeVerdict(half, context({ id: "S-A02", aspect: "escape" }, "1.4.13")), []);
  assert.deepEqual(validateJudgeVerdict(tooltip("Uitleg niet te sluiten en niet aan te wijzen", "Escape sluit de uitleg niet. Ze verdwijnt zodra de muis ernaartoe beweegt."), pointer), []);
  assert.deepEqual(validateJudgeVerdict(tooltip("Uitleg verdwijnt als je de muis erheen beweegt", "De uitleg is weg voordat de muis er is."), pointer), []);
});

const menuFinding: Finding = { key: "F2", titleNl: "Link Contact verspringt in het hoofdmenu", observedNl: "Contact staat vooraan.", impactNl: "x", fixNl: "x", severity: "laag", owner: "techniek", component: null, locations: [{ page: "P03", where: "eerste item van het hoofdmenu" }, { page: "P12", where: "laatste item" }], pagesAffected: "P03", evidence: ["v-326-0004"] };
const verdict = (criterion: string, findings: Finding[], extra: Partial<Verdict> = {}): Verdict => ({ criterion, outcome: findings.length > 0 ? "failed" : "passed", rule: "R1", summaryNl: "x", observations: [], findings, ...extra });

test("a finding under 3.2.6 is a candidate for 3.2.3 and the other way around, and for no other criterion", () => {
  const passing = new Map([["3.2.6", { a: verdict("3.2.6", [{ ...menuFinding, key: "F1", locations: [{ page: "P01", where: "voet" }] }, menuFinding]) }]]);
  const found = crossCandidates(passing, "3.2.3");
  assert.deepEqual(found.map((candidate) => [candidate.id, candidate.page, candidate.foundUnder, candidate.places?.length]), [["X326-01", "P01", "3.2.6", undefined], ["X326-02", "P03", "3.2.6", 2]]);
  assert.match(found[1]!.noteNl, /^Dit is een bevinding onder 3\.2\.6: Link Contact verspringt in het hoofdmenu\. Ga na of het ook onder 3\.2\.3 fout is\.$/);
  assert.deepEqual(crossCandidates(passing, "3.2.4"), []);
  assert.deepEqual(crossCandidates(new Map([["3.2.3", passing.get("3.2.6")!]]), "3.2.6").map((candidate) => candidate.id), ["X323-01", "X323-02"]);
});

test("a finding of a neighbour that its verifier confirmed goes there once, one it dropped no longer, and one it moved here still", () => {
  const rounds = ["a", "final"] as const;
  const other: Finding = { ...menuFinding, key: "F1", locations: [{ page: "P01", where: "voet" }] };
  const a = verdict("3.2.6", [other, menuFinding]);
  const ids = (final: Verdict): string[] => crossCandidates(new Map([["3.2.6", { a, final }]]), "3.2.3", rounds).map((candidate) => candidate.id);
  assert.deepEqual(ids(verdict("3.2.6", [other, { ...menuFinding, locations: [{ page: "P03", where: "anders verwoord" }] }])), ["X326-01", "X326-02"]);
  assert.deepEqual(ids(verdict("3.2.6", [menuFinding, { ...other, key: "V1", locations: [{ page: "P09", where: "kop" }] }])), ["X326-02", "XV326-02"], "the numbers stay");
  const moved = verdict("3.2.6", [other], { verification: { judgeOutcome: "failed", findings: [{ key: "F2", reproduced: false, evidence: [], dropped: "wrongCriterion", belongsTo: "3.2.3" }] } });
  assert.deepEqual(ids(moved), ["X326-01", "X326-02"]);
});

test("a finding of a neighbour is never closed as a loop, nor handed back: it is found there, and the question is whether it is wrong here too", () => {
  const passing = new Map([["3.2.6", { a: verdict("3.2.6", [menuFinding]) }], ["3.2.3", { a: null, final: verdict("3.2.3", [], { crossCandidates: [{ criterion: "3.2.6", page: "P03", where: "eerste item van het hoofdmenu", evidence: [], noteNl: "Hoort daar." }] }) }]]);
  assert.deepEqual(crossLoops(passing, "3.2.3", new Map()).loops, []);
  const back: Verdict = { ...pass([]), candidates: [{ id: "X326-02", ruling: "otherCriterion", criterion: "3.2.6", reasonNl: "Dat staat daar al." }], crossCandidates: [{ criterion: "3.2.6", page: "P03", where: "menu", evidence: ["b-1-0002"], noteNl: "Contact staat vooraan in het menu." }] };
  assert.match(validateJudgeVerdict(back, context({ id: "X326-02", support: "bekeken", foundUnder: "3.2.6" })).join(), /is a finding under 3\.2\.6 already/);
});

const covered = "Wisselen stoppen ligt met focus achter het open menu.";
const passes = (from: string, to: string, extra: Partial<Verdict> = {}): Verdict => verdict(from, [], { crossCandidates: [{ criterion: to, page: "P01", where: `de knop onder het menu, volgens ${from}`, evidence: [], noteNl: covered }], ...extra });
const ruled = (id: string, ruling: "otherCriterion" | "finding" | "noIssue", criterion?: string): Pick<Verdict, "candidates"> => ({ candidates: [{ id, ruling, reasonNl: covered, ...(criterion ? { criterion } : {}) }] });

test("what three criteria pass on in a circle is an open point for a person at the first of them, unless one of them decided", () => {
  // As on the test site: 2.4.11 gave it to 2.4.3, that one to 2.4.7, and that one to 2.4.11 again.
  const round = (last: Verdict): Map<string, { a: Verdict; final?: Verdict; finish?: Verdict }> => new Map([
    ["2.4.11", { a: passes("2.4.11", "2.4.3"), finish: last }],
    ["2.4.3", { a: verdict("2.4.3", []), final: passes("2.4.3", "2.4.7", ruled("X2411-01", "otherCriterion", "2.4.7")) }],
    ["2.4.7", { a: verdict("2.4.7", []), finish: passes("2.4.7", "2.4.11", ruled("XV243-01", "otherCriterion", "2.4.11")) }],
  ]);
  const circle = round(verdict("2.4.11", [], ruled("XA247-01", "otherCriterion", "2.4.3")));
  assert.deepEqual(circlePoints(circle, "2.4.3"), ["mens nodig: 2.4.3, 2.4.7, 2.4.11 en weer 2.4.3 gaven dit aan elkaar door, en geen van die criteria besliste erover. Beslis of het een gebrek is en bij welk criterium: P01 (de knop onder het menu, volgens 2.4.7)"]);
  assert.deepEqual([circlePoints(circle, "2.4.7"), circlePoints(circle, "2.4.11")], [[], []], "one place, so a person decides once");
  for (const ruling of ["finding", "noIssue"] as const) assert.deepEqual(circlePoints(round(verdict("2.4.11", [], ruled("XA247-01", ruling))), "2.4.3"), []);
});

test("a candidate from another criterion is decided, or passed on with the passage of the procedure that places it there", () => {
  const procedureText = "- Staat de focus achter een open dialoog, dan is dat een fout voor 2.4.3.\n- Een aanduiding die ontbreekt, hoort bij criterium 2.4.7.";
  const held = { ...context({ id: "X247-01", support: "bekeken" }, "2.4.11"), procedureText };
  const problems = (ruling: "otherCriterion" | "noIssue", reasonNl: string, given: JudgeContext = held): string => {
    const crossCandidates = ruling === "otherCriterion" ? [{ criterion: "2.4.3", page: "P03", where: "de knop", evidence: ["b-1-0002"], noteNl: covered }] : undefined;
    return validateJudgeVerdict({ ...pass([]), criterion: "2.4.11", candidates: [{ id: given.candidateIds[0]!, ruling, reasonNl, evidence: ["b-1-0002"], ...(ruling === "otherCriterion" ? { criterion: "2.4.3" } : {}) }], ...(crossCandidates ? { crossCandidates } : {}) }, given).join("\n");
  };
  assert.match(problems("otherCriterion", "Het menu is zelf geopend; dat hoort bij 2.4.3."), /placed here by another criterion/);
  assert.doesNotMatch(problems("otherCriterion", 'De procedure zegt: "Staat de focus achter een open dialoog, dan is dat een fout voor 2.4.3."'), /placed here by another/);
  assert.match(problems("noIssue", "Het menu is zelf geopend, dus dit hoort bij criterium 2.4.3."), /reasonNl says that it belongs to 2\.4\.3/);
  assert.doesNotMatch(problems("noIssue", "De knop is met focus voor de helft te zien."), /belongs to/);
  // A candidate of the walk was placed here by nobody.
  assert.doesNotMatch(problems("otherCriterion", "Dat hoort bij 2.4.3.", { ...context({ id: "P03-K01", support: "bekeken" }, "2.4.11"), procedureText }), /placed here/);
});

test("a finding that takes several elements together has a location for each candidate it answers", () => {
  const finding = tooltip("Kaarten zijn geen links", "De kaarten hebben geen rol.");
  assert.match(validateJudgeVerdict(finding, context({ id: "S-A02", where: "div.kaart", locatedOn: ["P10"] }, "1.4.13")).join(), /has no location where "S-A02" stands \(div\.kaart\).*P10/);
  assert.deepEqual(validateJudgeVerdict(finding, context({ id: "S-A02", where: "div.kaart", locatedOn: ["P10", "P03"] }, "1.4.13")), []);
});
