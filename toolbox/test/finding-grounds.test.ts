import assert from "node:assert/strict";
import { test } from "node:test";
import { aboutPlace, dossierContradictions, observationContradictions, undoneOnRelease } from "../src/lib/contradictions.ts";
import { ROW_NATURE_PATHS, withRowNature } from "../src/lib/row-nature.ts";
import { EXTRACTORS } from "../src/lib/extractors.ts";
import { indexObservations, validateJudgeVerdict, validateVerification, type Finding, type JudgeContext, type ObservationRecordLike, type Verdict, type VerificationContext } from "../src/lib/verdict.ts";

/*
 * A finding rests on an observation of one's own at its place (#871), and a finding that a
 * measurement by code contradicts stands only with an observation of one's own that refutes it
 * (#867). The records below are cut from the measurement for 0.42.0 on the clean twin, where a
 * verifier failed 1.4.1 on tabs that `distinct` set 9.4 to 1 apart, and a judge failed 2.5.2 on a
 * slider of the browser whose value came back when the pointer was let go off it.
 */

const SITE = "http://127.0.0.1:4711";
const at = (path: string) => ({ start: { url: `${SITE}${path}`, width: 1280, height: 800, scheme: "light" } });
const record = (id: string, command: string, path: string, extra: Partial<ObservationRecordLike> & { target?: unknown } = {}): ObservationRecordLike => ({ id, command, error: null, state: at(path), result: {}, ...extra });

const vision = (name: string, ratio: number) => ({ vision: name, ratio, ink: ratio, background: ratio, edge: ratio });
/** `distinct` on the chosen tab "Restafval" against "Papier" (v-141-0026 of the twin). */
const tabsApart = {
  agreement: "single",
  differences: [],
  methods: [
    {
      method: "vision-emulation-pixels",
      result: {
        pair: "two-elements",
        first: { tag: "button", text: "Restafval", where: "#tab-rest" },
        second: { tag: "button", text: "Papier", where: "#tab-papier" },
        visions: [vision("normal", 10.2), vision("protanopia", 9.4), vision("deuteranopia", 10.7), vision("tritanopia", 9.4), vision("achromatopsia", 10.2)],
        lowest: { vision: "protanopia", ratio: 9.4 },
        other: [],
        lead: false,
      },
    },
  ],
};
const tabsClose = { ...tabsApart, methods: [{ ...tabsApart.methods[0]!, result: { ...tabsApart.methods[0]!.result, visions: [vision("normal", 2.1), vision("achromatopsia", 1.4)], lowest: { vision: "achromatopsia", ratio: 1.4 }, lead: true } }] };
/** Far apart as everybody sees them, close in one kind of vision: the colours still differ 3 to 1 in lightness. */
const tabsApartButProtan = { ...tabsApart, methods: [{ ...tabsApart.methods[0]!, result: { ...tabsApart.methods[0]!.result, visions: [vision("normal", 4.2), vision("protanopia", 1.6)], lowest: { vision: "protanopia", ratio: 1.6 }, lead: true } }] };

/** `press --abort` on the price slider (b-252-0008 of the twin): the press set 150 to 80, letting go off it set 80 back to 150. */
const sliderPhase = (from: string, to: string) => ({ appeared: [`${to} euro`], disappeared: [`${from} euro`], navigated: false, stateChanges: [`#maxprijs: value="${from}" -> value="${to}"`] });
const sliderAbort = { mode: "abort", completesOnDown: true, wentThrough: true, down: sliderPhase("150", "80"), afterAbort: sliderPhase("80", "150") };
const slider = { path: ["#maxprijs"], ref: 3, role: "slider", tag: "input", text: "" };

const observations = indexObservations([
  record("v-141-0001", "open", "/afval.html"),
  record("v-141-0002", "look", "/"),
  record("v-141-0009", "style", "/afval.html"),
  record("v-141-0026", "distinct", "/afval.html", { result: tabsApart, target: { path: ["#tab-rest"], tag: "button", text: "Restafval" } }),
  record("v-141-0027", "crop", "/afval.html"),
  record("v-141-0028", "distinct", "/afval.html", { result: tabsClose, target: { path: ["#tab-rest"], tag: "button", text: "Restafval" } }),
  record("j-141-0003", "distinct", "/afval.html", { result: tabsApart, target: { path: ["#tab-rest"], tag: "button", text: "Restafval" } }),
  record("b-252-0004", "look", "/producten.html"),
  record("b-252-0008", "press", "/producten.html", { result: sliderAbort, target: slider }),
  record("b-252-0009", "press", "/producten.html", { result: sliderAbort, target: { ...slider, tag: "div", role: "slider" } }),
  record("b-252-0010", "look", "/producten.html"),
]);

const legend = { P01: { url: `${SITE}/` }, P02: { url: `${SITE}/afval.html` }, P15: { url: `${SITE}/producten.html` } };
const pageOf = (ref: string): string[] => {
  const start = (({ "v-141-0002": "/" }) as Record<string, string>)[ref] ?? (ref.startsWith("b-252") ? "/producten.html" : "/afval.html");
  return Object.entries(legend).filter(([, entry]) => entry.url === `${SITE}${start}`).map(([label]) => label);
};

const base = { evidenceNames: ["pointer", "colourOnly", "controls"], pageLabels: Object.keys(legend), observations, candidateIds: [], passCommands: [], decisiveCommands: [], pagesOf: pageOf, addressedPages: Object.keys(legend) };

const tabFinding: Finding = {
  key: "F1",
  titleNl: "De gekozen tab is alleen aan zijn kleur te herkennen",
  observedNl: "De gekozen tab Papier heeft dezelfde vorm als de andere; alleen de kleur verschilt.",
  impactNl: "Bezoekers met een kleurafwijking zien niet welk tabblad gekozen is.",
  fixNl: "Geef de gekozen tab een tweede kenmerk naast kleur, zoals een dikke onderrand.",
  severity: "midden",
  owner: "design",
  component: "tabs",
  locations: [{ page: "P02", where: "de tabbladen onder de kop, de gekozen tab", heading: "Wat hoort waar?", text: "Papier" }],
  pagesAffected: "P02",
  evidence: ["v-141-0027"],
};
const failedOn = (criterion: string, finding: Finding, extra: Partial<Verdict> = {}): Verdict => ({
  criterion,
  outcome: "failed",
  rule: "R3",
  summaryNl: "Een onderdeel is alleen aan zijn kleur te herkennen.",
  observations: [{ checkedNl: "Het onderdeel", howNl: "Geopend en bekeken", observedNl: "Zie de bevinding", evidence: finding.evidence, ruling: "finding", finding: finding.key }],
  findings: [finding],
  ...extra,
});

// Without the distinct measurements: this test is about the place alone.
const judge141: JudgeContext = { ...base, criterion: "1.4.1", session: "v-141", observations: new Map([...observations].filter(([, entry]) => entry.command !== "distinct")) };

test("a finding rests on an observation of one's own on a page of its places, never on a row of the dossier alone (#871)", () => {
  // A look on P01 and the dossier part: the finding is on P02, so nothing shows the defect where it is.
  const elsewhere = { ...tabFinding, evidence: ["colourOnly", "v-141-0002"] };
  const problems = validateJudgeVerdict(failedOn("1.4.1", elsewhere), judge141);
  assert.equal(problems.length, 1, problems.join("\n"));
  assert.match(problems[0]!, /findings\[0\]: a finding rests on what you saw yourself at its place, never on a row of the dossier alone: a row with "aard": "kandidaat" is a lead/);
  assert.match(problems[0]!, /made on P02/);
  // A crop on P02, in the session of the judge: it stands.
  assert.deepEqual(validateJudgeVerdict(failedOn("1.4.1", { ...elsewhere, evidence: ["colourOnly", "v-141-0027"] }), judge141), []);
  // A legend without addresses, or a check without the pages of observations, cannot say where: then it is not held to it.
  assert.deepEqual(validateJudgeVerdict(failedOn("1.4.1", elsewhere), { ...judge141, addressedPages: [] }), []);
  assert.deepEqual(validateJudgeVerdict(failedOn("1.4.1", elsewhere), { ...judge141, pagesOf: undefined }), []);
});

test("a finding the verifier adds in its attack is held to the same rule, and to distinct (#871, #867)", () => {
  const passedByJudge: Verdict = { ...failedOn("1.4.1", tabFinding), outcome: "passed", rule: "R1", findings: [], observations: [{ checkedNl: "Links in tekst", howNl: "Bekeken", observedNl: "Onderstreept", evidence: ["j-141-0003"], ruling: "noIssue" }] };
  const verifier: VerificationContext = { ...base, criterion: "1.4.1", session: "v-141", judge: passedByJudge };
  const attack = { judgeOutcome: "passed" as const, findings: [], attackNl: "De links, de menukeuze en de tabbladen aangevallen; de gekozen tab valt op.", attackEvidence: ["v-141-0027"] };
  const v1 = (evidence: string[]): Finding => ({ ...tabFinding, key: "V1", evidence });

  // The twin: V1 cites the distinct measurement that set the two tabs 9.4 to 1 apart.
  // The judge measured the same pair (j-141-0003): that speaks against it as well.
  const cited = validateVerification(failedOn("1.4.1", v1(["v-141-0009", "v-141-0026"]), { verification: attack }), verifier);
  assert.equal(cited.length, 2, cited.join("\n"));
  assert.match(cited[1]!, /\(j-141-0003\)/);
  assert.match(cited[0]!, /a measurement by code speaks against this finding: distinct mat tussen "Restafval" en "Papier" 10.2:1 zoals iedereen ze ziet.*\(v-141-0026\)/);
  assert.match(cited[0]!, /add an entry to "resolved" with "v-141-0026"/);

  // Not citing it does not help: the measurement in its own session is about the tab at the place of the finding.
  assert.equal(validateVerification(failedOn("1.4.1", v1(["v-141-0027"]), { verification: attack }), verifier).length, 2);
  // Nor does the measurement of the judge on the same tab.
  const judgeOnly = indexObservations([...["v-141-0027", "v-141-0009"].map((id) => record(id, id.endsWith("27") ? "crop" : "style", "/afval.html")), record("j-141-0003", "distinct", "/afval.html", { result: tabsApart, target: { path: ["#tab-rest"], tag: "button", text: "Restafval" } })]);
  assert.match(validateVerification(failedOn("1.4.1", v1(["v-141-0027"]), { verification: attack }), { ...verifier, observations: judgeOnly }).join(), /\(j-141-0003\)/);

  // An observation of one's own that refutes the measurement, named in resolved: it stands.
  const refuted = { resolved: [{ observations: ["v-141-0026", "j-141-0003"], by: ["v-141-0027"], howNl: "De uitsnede toont dat het donkere vlak een schaduw is die bij alle tabs staat." }], verification: attack };
  assert.deepEqual(validateVerification(failedOn("1.4.1", v1(["v-141-0009", "v-141-0026"]), refuted), verifier), []);
  // The same measurement again refutes nothing, and neither does a reason without an observation.
  assert.equal(validateVerification(failedOn("1.4.1", v1(["v-141-0009", "v-141-0026"]), { ...refuted, resolved: [{ ...refuted.resolved[0]!, by: ["v-141-0026"] }] }), verifier).length, 2);
  assert.equal(validateVerification(failedOn("1.4.1", v1(["v-141-0009", "v-141-0026"]), { ...refuted, resolved: [{ ...refuted.resolved[0]!, by: [] }] }), verifier).length, 2);

  // The test is the ratio as everybody sees them: 3 to 1 or more contradicts, also when one kind of vision is closer.
  assert.equal(observationContradictions({ command: "distinct", error: null, result: tabsApartButProtan, target: null }).length, 1);
  // A distinct under 3 to 1 is a lead, and contradicts nothing.
  assert.deepEqual(validateVerification(failedOn("1.4.1", v1(["v-141-0028"]), { verification: { ...attack, attackEvidence: ["v-141-0028"] } }), { ...verifier, observations: indexObservations([record("v-141-0028", "distinct", "/afval.html", { result: tabsClose, target: { path: ["#tab-rest"] } })]) }), []);
});

const priceFinding: Finding = {
  key: "F1",
  titleNl: "Prijsschuif past de waarde al bij het indrukken toe",
  observedNl: "De schuifregelaar verandert al bij het indrukken naar 80 euro.",
  impactNl: "Mensen met een tremor verzetten de schuif zonder bedoeling.",
  fixNl: "Laat de prijs pas filteren als de bezoeker de schuif loslaat.",
  severity: "midden",
  owner: "techniek",
  component: "prijs-schuif",
  locations: [{ page: "P15", where: "de schuifregelaar in het filterblok, `#maxprijs`", heading: "Producten en diensten", text: "Hoogste prijs: 150 euro" }],
  pagesAffected: "P15",
  evidence: ["b-252-0004", "b-252-0008"],
};
const judge252: JudgeContext = { ...base, criterion: "2.5.2", session: "b-252" };

test("2.5.2: a finding on a built-in element whose value came back on letting go off it is refused without counter-evidence (#867)", () => {
  const problems = validateJudgeVerdict(failedOn("2.5.2", priceFinding), judge252);
  assert.equal(problems.length, 1, problems.join("\n"));
  assert.match(problems[0]!, /press --abort op het ingebouwde element #maxprijs zag dat naast het element loslaten de waarde terugzette: afbreken kan \(b-252-0008\)/);
  // Without citing the press: it was made in the session of the judge on the element the finding names.
  assert.equal(validateJudgeVerdict(failedOn("2.5.2", { ...priceFinding, evidence: ["b-252-0004"] }), judge252).length, 1);
  // A look of one's own that shows what the measurement missed refutes it.
  const refuted = { resolved: [{ observations: ["b-252-0008"], by: ["b-252-0010"], howNl: "Na het loslaten blijft de lijst gefilterd op 80 euro, ook al staat de schuif terug." }] };
  assert.deepEqual(validateJudgeVerdict(failedOn("2.5.2", priceFinding, refuted), judge252), []);
  // An element the site built itself is not held to this: its value is the site's.
  assert.deepEqual(validateJudgeVerdict(failedOn("2.5.2", { ...priceFinding, evidence: ["b-252-0004", "b-252-0009"] }), { ...judge252, observations: indexObservations([record("b-252-0004", "look", "/producten.html"), record("b-252-0009", "press", "/producten.html", { result: sliderAbort, target: { ...slider, tag: "div" } })]) }), []);
});

test("2.5.2: the sweep row that saw letting go off a built-in element undo the press contradicts a finding there (#867)", () => {
  const evidence = {
    pointer: {
      downEventProbe: {
        actedOnDown: [
          { kind: "input[range]", control: 'input "" [main]', undoneByReleasingElsewhere: true, details: { onDown: { states: ['#maxprijs: value="150" -> value="80"'] } } },
          { kind: "div", control: "div [main]", undoneByReleasingElsewhere: true, details: { onDown: { states: ['#eigen: value="1" -> value="2"'] } } },
          { kind: "input[range]", control: 'input "" [main]', undoneByReleasingElsewhere: false, details: { onDown: { states: ['#andere: value="1" -> value="2"'] } } },
        ],
      },
    },
  };
  const found = dossierContradictions(evidence, "2.5.2");
  assert.equal(found.length, 1);
  assert.deepEqual(found[0]!.targets, ["#maxprijs"]);
  assert.equal(found[0]!.part, "pointer");
  const withRow: JudgeContext = { ...judge252, contradictions: found, observations: indexObservations([record("b-252-0004", "look", "/producten.html")]) };
  const onRow = { ...priceFinding, evidence: ["pointer", "b-252-0004"] };
  assert.match(validateJudgeVerdict(failedOn("2.5.2", onRow), withRow).join(), /de veegronde zag op het ingebouwde element #maxprijs .*\(pointer\)/);
  assert.deepEqual(validateJudgeVerdict(failedOn("2.5.2", onRow, { resolved: [{ observations: ["pointer"], by: ["b-252-0004"], howNl: "Na het loslaten blijft de lijst gefilterd op 80 euro." }] }), withRow), []);
  // A finding at another place is not about that row.
  assert.deepEqual(validateJudgeVerdict(failedOn("2.5.2", { ...onRow, locations: [{ ...onRow.locations[0]!, where: "de knop `#filter`", text: "Filter" }] }), withRow), []);
});

test("1.4.1: a group colourOnly measured 3 to 1 apart as everybody sees them contradicts a finding on it", () => {
  const evidence = { colourOnly: { groups: [{ selector: "ul.legenda > li", below: true }], apartInLightness: { count: 1, rows: [{ selector: "ul.tabs > li", ratio: 10 }] } } };
  const found = dossierContradictions(evidence, "1.4.1");
  assert.deepEqual(found.map((entry) => entry.targets), [["ul.tabs > li"]]);
  assert.equal(aboutPlace(found[0]!, [{ where: "de tabbladen, `ul.tabs > li`" }]), true);
  assert.equal(aboutPlace(found[0]!, [{ where: "de legenda, `ul.legenda > li`" }]), false);
  assert.deepEqual(dossierContradictions(evidence, "1.4.3"), []);
});

test("letting go off the element undoes the press only when every state and text is back", () => {
  assert.equal(undoneOnRelease(sliderPhase("150", "80"), sliderPhase("80", "150")), true);
  // The sweep on the twin let go at the left of the slider: the value went to 0, not back to 150.
  assert.equal(undoneOnRelease(sliderPhase("150", "80"), sliderPhase("80", "0")), false);
  assert.equal(undoneOnRelease({ stateChanges: [], appeared: ["Bedankt"] }, { stateChanges: [], disappeared: ["Bedankt"] }), false, "a press that changed no state is not a value put back");
  assert.equal(undoneOnRelease({ ...sliderPhase("150", "80"), navigated: true }, sliderPhase("80", "150")), false);
  // A press with --hold is not the abort the criterion asks about, and a failed command measured nothing.
  assert.deepEqual(observationContradictions({ command: "press", error: null, result: { ...sliderAbort, mode: "hold" }, target: slider }), []);
  assert.deepEqual(observationContradictions({ command: "press", error: "drukken lukt niet", result: sliderAbort, target: slider }), []);
  assert.equal(observationContradictions({ command: "press", error: null, result: { ...sliderAbort, undoneOnAbort: true, down: {}, afterAbort: {} }, target: slider }).length, 1, "a newer record says it itself");
});

test("rows of the dossier that can point at a defect say whether code measured them or found a candidate (#871)", () => {
  const evidence = {
    targetSize: { method: "Afmeting", smallerThanMinimum: [{ name: "x", size: "20x20" }], states: [{ state: "menu", smallerThanMinimum: [{ name: "y" }] }] },
    colourOnly: { examined: true, groups: [{ selector: "ul.tabs > li", below: true }], apartInLightness: { count: 1, rows: [{ selector: "ul.menu > li" }] } },
    engine: { results: [{ rule: "aria-roles", outcome: "failed" }, { rule: "color-contrast", outcome: "cantTell" }, { rule: "other", outcome: "passed" }] },
    keyboard: { pages: [{ page: "P01" }] },
  };
  const stamped = withRowNature(evidence) as typeof evidence & Record<string, never>;
  assert.equal((stamped.targetSize.smallerThanMinimum[0] as Record<string, unknown>).aard, "meting");
  assert.equal((stamped.targetSize.states[0]!.smallerThanMinimum[0] as Record<string, unknown>).aard, "meting");
  assert.equal((stamped.targetSize.states[0] as Record<string, unknown>).aard, undefined, "a row on the way is context");
  assert.equal((stamped.colourOnly.groups[0] as Record<string, unknown>).aard, "kandidaat");
  assert.equal((stamped.colourOnly.apartInLightness.rows[0] as Record<string, unknown>).aard, undefined, "a group 3 to 1 apart is information");
  assert.deepEqual(stamped.engine.results.map((row) => (row as Record<string, unknown>).aard), ["meting", "kandidaat", undefined]);
  assert.equal((stamped.keyboard.pages[0] as Record<string, unknown>).aard, undefined, "a list not named is context");
  assert.equal(stamped.keyboard, evidence.keyboard, "what is not stamped stays the same object");
  assert.equal((evidence.targetSize.smallerThanMinimum[0] as Record<string, unknown>).aard, undefined, "the run data is not changed");
  // Every list named belongs to a part of the dossier that exists.
  for (const path of Object.keys(ROW_NATURE_PATHS)) assert.ok(path.split(".")[0]! in EXTRACTORS, path);
});
