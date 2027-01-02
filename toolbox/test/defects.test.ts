import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { checkMerge, merge, mergeLineNl } from "../src/commands/merge.ts";
import { render } from "../src/commands/render.ts";
import { readEvaluation, sign, signatureIsCurrent } from "../src/commands/sign.ts";
import { seal } from "../src/commands/verify.ts";
import { canonicalJson, readJson } from "../src/lib/canonical.ts";
import { carryDefectIds, mainCriterion, mergeFindings, pageIndex, pagesOf, parseTargets, type Defect } from "../src/lib/defects.ts";
import { evaluationHash, summarise, type Evaluation, type ReportFinding } from "../src/lib/evaluation.ts";
import { renderMarkdown } from "../src/lib/report-markdown.ts";
import { joinPairs, pairsInput, pairsToAsk, validatePairAnswers, type Pair, type PairAnswer } from "../src/lib/same-defect.ts";
import { logStamp } from "../src/harness/agent-log.ts";
import { exampleEvaluation } from "./fixtures/example-evaluation.ts";
import { mergeAsAgent } from "./fixtures/merged.ts";
import { typesSeal } from "./fixtures/terminal.ts";
import { tempDir } from "./temp-dir.ts";

type Draft = Partial<ReportFinding> & { where: string | string[]; page?: string };

/** The example evaluation with exactly these findings, by criterion. A finding is "T-<criterion>-<n>". */
function evaluationWith(byCriterion: Record<string, Draft[]>): Evaluation {
  // Only a report to account for is signed (#318).
  const evaluation = { ...exampleEvaluation(), purpose: "verantwoorden" as const };
  for (const criterion of evaluation.criteria) {
    const drafts = byCriterion[criterion.id] ?? [];
    criterion.outcome = drafts.length > 0 ? "failed" : criterion.outcome === "failed" ? "passed" : criterion.outcome;
    criterion.findings = drafts.map(({ where, page, ...rest }, index) => ({
      titleNl: `Probleem onder ${criterion.id}`,
      observedNl: "Wat er mis is.",
      impactNl: "Wie er last van heeft.",
      fixNl: "Wat er moet gebeuren.",
      severity: "midden",
      owner: "techniek",
      component: null,
      locations: (Array.isArray(where) ? where : [where]).map((entry) => ({ page: page ?? "P01", where: entry })),
      pagesAffected: page ?? "P01",
      evidence: ["engine"],
      id: `T-${criterion.id}-${index + 1}`,
      criterion: criterion.id,
      ...rest,
    }));
  }
  evaluation.summary = summarise(evaluation.criteria);
  return evaluation;
}

const groups = (evaluation: Evaluation): string[][] => mergeFindings(evaluation).map((defect) => [...defect.findingIds].sort()).sort((a, b) => a[0]!.localeCompare(b[0]!));

test("selectors are read from a description of a place, and what only says where to look is left out", () => {
  // A selector in brackets after another is the same element written a second way.
  assert.deepEqual(parseTargets("div.search-icon in de kop (#page > header > div:nth-of-type(3) > div)"), [["div.search-icon", "#page > header > div:nth-of-type(3) > div"]]);
  // A list is several elements; a range of ids names everything in between.
  assert.deepEqual(parseTargets("#input_2_3, #input_2_5 en input#input_2_8"), [["#input_2_3"], ["#input_2_5"], ["#input_2_8"]]);
  assert.deepEqual(parseTargets("#choice_6_5_1 tot en met #choice_6_5_3, het getekende vakje"), [["#choice_6_5_1"], ["#choice_6_5_2"], ["#choice_6_5_3"]]);
  assert.deepEqual(parseTargets("#menu > li:nth-of-type(1), li:nth-of-type(2) en li:nth-of-type(5)"), [["#menu > li:nth-of-type(1)"], ["#menu > li:nth-of-type(2)"], ["#menu > li:nth-of-type(5)"]]);
  // Custom elements and shadow roots are part of a chain; a word with a hyphen on its own is not a selector.
  assert.deepEqual(parseTargets("#content > nldd-box > nldd-card:nth-of-type(3) >>> a, het e-mailveld"), [["#content > nldd-box > nldd-card:nth-of-type(3) > a"]]);
  assert.deepEqual(parseTargets("img Afvalvrij_R-Ladder_V4.2-1536x1316.png, onder de kop"), [["file:afvalvrij_r-ladder_v4.2-1536x1316.png"]]);
  assert.deepEqual(parseTargets("de zoekresultaten onder het zoekveld #search"), []);
  assert.deepEqual(parseTargets("#input_1_1 in formulier #gform_1, groene balk onderaan"), [["#input_1_1"]]);
  assert.deepEqual(parseTargets("blok met foto en groene tegels boven de voet"), []);
});

test("the pages a finding names include ranges and leave out what it excludes", () => {
  const evaluation = evaluationWith({ "1.1.1": [{ where: "#a", pagesAffected: "P02 tot en met P04" }, { where: "#b", pagesAffected: "7 van 8 (alle behalve P08)" }, { where: "#c", pagesAffected: "alle 8" }] });
  const [range, except, all] = evaluation.criteria.find((criterion) => criterion.id === "1.1.1")!.findings.map((finding) => pagesOf(finding, pageIndex(evaluation)));
  assert.deepEqual(range, ["P01", "P02", "P03", "P04"]);
  assert.deepEqual(except, ["P01", "P02", "P03", "P04", "P05", "P06", "P07"]);
  assert.equal(all!.length, 8);
});

test("the same contrast failure in the light and the dark scheme is one defect", () => {
  const where = ["#post-1437 > div:nth-of-type(2) section h1 ('Hulp nodig?')", "oranje blok onder het nieuwsbericht"];
  const evaluation = evaluationWith({
    "1.4.3": [
      { titleNl: "Witte koppen op oranje zijn slecht leesbaar (donker kleurenschema)", where },
      { titleNl: "Witte tekst op oranje is slecht leesbaar (donker kleurenschema)", where: "#post-1437 > div:nth-of-type(2) section p:nth-of-type(1) > span" },
      { titleNl: "Witte koppen op oranje zijn slecht leesbaar (licht kleurenschema)", where },
    ],
  });
  const defects = mergeFindings(evaluation);
  assert.deepEqual(groups(evaluation), [["T-1.4.3-1", "T-1.4.3-3"], ["T-1.4.3-2"]]);
  const joined = defects.find((defect) => defect.findingIds.length === 2)!;
  assert.deepEqual(joined.mergedBy, ["duplicate"]);
  assert.deepEqual(joined.alsoCriteria, []);
});

test("one element reported under four criteria is one defect, filed under the criterion about the cause", () => {
  const each = ["#choice_6_5_1", "#choice_6_5_2", "#choice_6_5_3"];
  const evaluation = evaluationWith({
    "1.3.1": [{ where: "#choice_6_5_1 tot en met #choice_6_5_3", severity: "hoog", owner: "content" }],
    "1.3.5": [{ where: "#choice_6_5_1 tot en met #choice_6_5_3, het getekende vakje voor elk label", owner: "design" }],
    "2.1.1": [{ where: each }],
    "2.5.3": [{ where: each, severity: "laag" }],
    "4.1.2": [{ where: "input#choice_6_5_1 tot en met #choice_6_5_3", titleNl: "Aankruisvakjes bestaan niet voor hulpsoftware", component: "aanmeldformulier" }, { where: "#search", titleNl: "Zoekveld heeft geen naam" }],
  });
  const defects = mergeFindings(evaluation);
  // Which autocomplete a field needs is another repair than what it is called.
  assert.deepEqual(groups(evaluation), [["T-1.3.1-1", "T-2.1.1-1", "T-2.5.3-1", "T-4.1.2-1"], ["T-1.3.5-1"], ["T-4.1.2-2"]]);
  const defect = defects.find((entry) => entry.findingIds.length === 4)!;
  assert.equal(defect.mainCriterion, "4.1.2");
  assert.equal(defect.mainFindingId, "T-4.1.2-1");
  assert.equal(defect.titleNl, "Aankruisvakjes bestaan niet voor hulpsoftware");
  assert.deepEqual(defect.alsoCriteria, ["1.3.1", "2.1.1", "2.5.3"]);
  assert.deepEqual(defect.findingIds, ["T-4.1.2-1", "T-1.3.1-1", "T-2.1.1-1", "T-2.5.3-1"]);
  assert.equal(defect.severity, "hoog", "the highest severity among its findings");
  assert.equal(defect.owner, "techniek", "the owner of the main finding");
  assert.equal(defect.component, "aanmeldformulier");
  assert.equal(defect.element, "#choice_6_5_1");
  assert.deepEqual(defect.pages, ["P01"]);
  assert.deepEqual(defect.mergedBy, ["element"]);
  // Nothing was taken from the findings themselves.
  assert.equal(evaluation.criteria.flatMap((criterion) => criterion.findings).length, 6);
});

test("the main criterion follows a fixed order of precedence", () => {
  assert.equal(mainCriterion(["2.4.7", "2.4.11"]), "2.4.11");
  assert.equal(mainCriterion(["1.4.4", "1.4.10"]), "1.4.10");
  assert.equal(mainCriterion(["1.3.1", "2.4.6"]), "1.3.1");
  assert.equal(mainCriterion(["4.1.2", "2.5.3", "2.4.4"]), "2.4.4");
  assert.equal(mainCriterion(["1.4.10", "1.4.5", "1.1.1"]), "1.4.5");
  // Without a rule for either: the order of WCAG.
  assert.equal(mainCriterion(["3.2.4", "1.4.3"]), "1.4.3");
});

test("findings at different places stay different defects", () => {
  // The same selector on pages the findings do not share.
  assert.equal(mergeFindings(evaluationWith({ "1.3.1": [{ where: "#main > section:nth-of-type(1) h1", page: "P02" }], "2.4.6": [{ where: "#main > section:nth-of-type(1) h1", page: "P03" }] })).length, 2);
  // The same component, but other elements in it.
  const sameComponent = evaluationWith({
    "1.3.1": [{ component: "zoekresultaten", where: "#content > div:nth-of-type(1) > h2" }],
    "1.4.10": [{ component: "zoekresultaten", where: "#content > div:nth-of-type(2) > div:nth-of-type(1)" }],
    "3.1.2": [{ component: "Zoekresultaten", where: "laatste resultaat onder de kop 'Webpagina's'" }],
  });
  assert.equal(mergeFindings(sameComponent).length, 3);
  // A selector that only says where to look.
  assert.equal(mergeFindings(evaluationWith({ "1.3.1": [{ where: "de zoekresultaten onder het zoekveld #search" }], "4.1.2": [{ where: "#search" }] })).length, 2);
  // A finding about one button does not dissolve into a finding about four.
  const header = evaluationWith({ "2.4.7": [{ where: "#header > a:nth-of-type(1)" }], "4.1.2": [{ where: ["#header > a:nth-of-type(1)", "#header > a:nth-of-type(2)", "#header > a:nth-of-type(3)", "#header > a:nth-of-type(4)"] }] });
  assert.equal(mergeFindings(header).length, 2);
  // The block around an element is not the element.
  assert.equal(mergeFindings(evaluationWith({ "1.1.1": [{ where: "#post-25, img.wp-image-2198 onder 'Meld je aan'" }], "2.4.4": [{ where: "#post-25, rij met logo's: a.partner > img" }] })).length, 2);
});

test("contrast on an element is its own defect, apart from what else is wrong with the element", () => {
  const evaluation = evaluationWith({
    "3.3.2": [{ where: "#input_1_1 in formulier #gform_1", titleNl: "Veld heeft alleen een voorbeeldtekst" }],
    "4.1.2": [{ where: "#input_1_1" }],
    "1.4.3": [{ where: "#input_1_1", titleNl: "Voorbeeldtekst is te licht" }],
    "1.4.11": [{ where: "#input_1_1, in de groene balk", titleNl: "Veld valt weg tegen de balk" }],
  });
  assert.deepEqual(groups(evaluation), [["T-1.4.11-1"], ["T-1.4.3-1"], ["T-3.3.2-1", "T-4.1.2-1"]]);
});

test("a frame is not an element two findings can meet in, and a defect's pages are those its findings point at", () => {
  const evaluation = evaluationWith({
    "4.1.2": [{ titleNl: "Videovenster zonder naam", where: "iframe#player (player.vimeo.com/video/1)", page: "P03" }],
    "2.1.4": [{ titleNl: "Video heeft sneltoetsen van één teken", where: "ingesloten venster (iframe#player) met adres https://player.vimeo.com/video/1", page: "P03" }],
    "2.4.11": [{ where: "#menu > a", page: "P01", pagesAffected: "7 van 8 (P01 tot en met P07; P08 is een niet geladen ingesloten video)" }],
    "2.4.7": [{ where: "#menu > a", page: "P02", pagesAffected: "7 van 8 (P01 tot en met P07)" }],
  });
  const defects = mergeFindings(evaluation);
  assert.deepEqual(groups(evaluation), [["T-2.1.4-1"], ["T-2.4.11-1", "T-2.4.7-1"], ["T-4.1.2-1"]]);
  const menu = defects.find((defect) => defect.findingIds.length === 2)!;
  assert.deepEqual(menu.pages, ["P01", "P02"], "not the pages the free text mentions");
  assert.equal(menu.morePages, true);
  assert.equal(defects.find((defect) => defect.mainCriterion === "4.1.2")!.morePages, false);
});

test("the same named component on the same pages is one defect when the findings share an element", () => {
  const evaluation = evaluationWith({
    "4.1.2": [{ component: "Videoblok", where: ["div.icon-play.video-play-btn (#page > section:nth-of-type(2) > div:nth-of-type(3) > div)", "div.icon-play.youtube-play-btn, tweede video", "het pictogram ernaast"] }],
    "2.1.1": [{ component: "videoblok", where: ["#page > section:nth-of-type(2) > div:nth-of-type(3) > div (div.video-play-btn)", "#page > section:nth-of-type(2) > div:nth-of-type(5) > div", "de sluitknop", "de volumeknop"] }],
  });
  const [defect, ...rest] = mergeFindings(evaluation);
  assert.equal(rest.length, 0);
  assert.deepEqual(defect!.mergedBy, ["component"]);
});

test("different things wrong with one form are different defects", () => {
  // As the judges of the test site wrote them: all about the same fields, each with a repair of its own.
  const form = (where: string[], fixNl: string): Draft => ({ component: "contactformulier", page: "P03", where, fixNl });
  const evaluation = evaluationWith({
    "1.3.3": [form(["#uitleg", "#verstuur", "#naam"], "Noem de knop bij zijn naam.")],
    "1.3.5": [form(["#naam", "#email", "#telefoon"], 'Zet `autocomplete="name"`, `autocomplete="email"` en `autocomplete="tel"` op de velden.')],
    "2.4.3": [form(["#naam", "#email", "#telefoon"], "Haal de positieve tabindex weg.")],
    "3.3.1": [form(["#verstuur", "#naam"], "Zet bij elk fout veld een tekst en koppel die met `aria-describedby` aan het veld.")],
    "3.3.2": [form(["#email", "#telefoon"], "Zet een zichtbaar label bij elk veld.")],
    "3.3.3": [form(["#datum", "#verstuur"], "Noem in de melding de verwachte datumvorm.")],
    "4.1.2": [form(["#email", "#telefoon"], 'Zet `aria-invalid="true"` op de foute velden en koppel de fouttekst met `aria-describedby`.')],
    "4.1.3": [form(["#verstuur", "#datum"], 'Zet de melding in een gebied met `role="alert"`.')],
  });
  assert.equal(mergeFindings(evaluation).length, 8);
  // With a field that has no name in code either, the label settles both.
  evaluation.criteria.find((criterion) => criterion.id === "4.1.2")!.findings[0]!.fixNl = "Geef elk veld een naam met een gekoppeld label.";
  assert.deepEqual(mergeFindings(evaluation).filter((defect) => defect.findingIds.length > 1).map((defect) => defect.findingIds), [["T-3.3.2-1", "T-4.1.2-1"]]);
});

test("the code a repair names shows that it settles another finding about the same element", () => {
  const fixes = (autocomplete: string, paste: string): number => mergeFindings(evaluationWith({ "1.3.5": [{ where: "#wachtwoord", fixNl: autocomplete }], "3.3.8": [{ where: "#wachtwoord", fixNl: paste }] })).length;
  const autocomplete = 'Zet op `#wachtwoord` `autocomplete="current-password"`.';
  assert.equal(fixes(autocomplete, "Haal `onpaste` weg en zet autocomplete='current-password' op het veld."), 1);
  assert.equal(fixes(autocomplete, "Haal `onpaste` weg, zodat plakken werkt."), 2);
  // One attribute without a value is in many repairs; the element itself is no repair.
  assert.equal(fixes("Gebruik `autocomplete`.", "Haal `onpaste` weg en gebruik `autocomplete`."), 2);
  assert.equal(fixes("Herstel `#wachtwoord`.", "Haal `onpaste` weg van `#wachtwoord`."), 2);
});

test("a finding is not hidden under a main finding that does not reach its places or its repair", () => {
  // The keyboard finding is also about the tabs, so it does not go under "the card is no link".
  const cards = (where: string[]): string[][] => groups(evaluationWith({ "4.1.2": [{ where: ["#kaart-1", "#kaart-2"] }], "2.1.1": [{ where }] }));
  assert.equal(cards(["#kaart-1", "#kaart-2"]).length, 1);
  assert.equal(cards(["#kaart-1", "#kaart-2", "#tabs"]).length, 2);
  // The role settles the keyboard and the keyboard settles the drag, but the finding that names the defect does not settle the announcement.
  const gallery = evaluationWith({ "2.1.1": [{ where: "#galerij" }], "2.5.1": [{ where: "#galerij" }], "4.1.3": [{ where: "#galerij" }] });
  assert.deepEqual(groups(gallery), [["T-2.1.1-1", "T-2.5.1-1"], ["T-4.1.3-1"]]);
  // Two findings of one criterion were kept apart by their judge.
  assert.equal(mergeFindings(evaluationWith({ "1.4.1": [{ where: "#naam", titleNl: "Fout alleen met een rode rand" }, { where: "#naam", titleNl: "Verplicht alleen met een rood label" }] })).length, 2);
});

test("two colours on one background are two measurements", () => {
  const draft = (observedNl: string): Draft => ({ where: "het zoekveld", observedNl, targets: [{ page: "P01", path: ["#search"], state: null }] });
  const count = (text: string, border: string): number => mergeFindings(evaluationWith({ "1.4.3": [draft(text)], "1.4.11": [draft(border)] })).length;
  assert.equal(count("De tekst is #949494 op #ffffff.", "De rand is #cccccc op #ffffff."), 2);
  assert.equal(count("De tekst is #949494 op #ffffff.", "De rand is #949494 op #ffffff."), 1);
});

test("a finding per element belongs to the finding that names all of them", () => {
  const evaluation = evaluationWith({
    "2.1.1": [{ where: "#page > header > div:nth-of-type(3) > div (div.search-icon)" }, { where: ["#page > div:nth-of-type(5) > div:nth-of-type(1) (div.accessibility-contrast)", "#page > div:nth-of-type(5) > div:nth-of-type(2) (div.accessibility-font)"] }],
    "4.1.2": [{ where: ["#page > header > div:nth-of-type(3) > div (div.search-icon)", "#page > div:nth-of-type(5) > div:nth-of-type(1) en div:nth-of-type(2)", "span.search-btn-icon naast het zoekveld"] }],
    "1.4.11": [{ where: "#page > footer > a" }],
  });
  assert.deepEqual(groups(evaluation), [["T-1.4.11-1"], ["T-2.1.1-1", "T-2.1.1-2", "T-4.1.2-1"]]);
  // Without the broad finding the two are about different buttons.
  for (const criterion of evaluation.criteria) if (criterion.id === "4.1.2") criterion.findings = [];
  assert.equal(mergeFindings(evaluation).length, 3);
});

test("with observations of the session the element decides, not the wording", () => {
  const path = ["#aanmelden", "input[name=keuze]"];
  const evaluation = evaluationWith({
    "1.3.1": [{ where: "de vakjes onder 'Waar ben je in geinteresseerd'", targets: [{ page: "P01", path, state: "s-1" }] }],
    "4.1.2": [{ where: "aankruisvakjes in het formulier", targets: [{ page: "P01", path, state: "s-2-dark" }] }],
    "2.1.1": [{ where: "aankruisvakjes in het formulier", targets: [{ page: "P01", path: ["#contact", "input[name=keuze]"], state: "s-1" }] }],
  });
  assert.deepEqual(groups(evaluation), [["T-1.3.1-1", "T-4.1.2-1"], ["T-2.1.1-1"]]);
  assert.equal(mergeFindings(evaluation).find((defect) => defect.findingIds.length === 2)!.element, "#aanmelden >>> input[name=keuze]");
});

test("the same colour measured on the same element is one defect, whatever each judge called the part", () => {
  const item = (nth: number): string[] => [`#menu > app-list > app-list-item:nth-of-type(${nth})`, "div > a"];
  const draft = (extra: Partial<Draft>): Draft => ({ where: "item van de huidige pagina in het zijmenu", ...extra });
  const narrow = draft({ component: "zijmenu (app-list-item, current)", observedNl: "Het vlak is #D9DEE5 op #f5f7f9: 1,2 op 1. In donker #3c4450 op #1a1e24.", page: "P03", pagesAffected: "P03 en P07", targets: [{ page: "P03", path: item(1), state: null }, { page: "P03", path: [item(1)[0]!], state: null }, { page: "P07", path: item(2), state: null }, { page: "P07", path: ["#footer > app-crumb:nth-of-type(3)"], state: null }] });
  // The other judge measured the same item on another page, and the items that are current elsewhere.
  const wide = draft({ component: "zijmenu en menuvenster (app-list-item)", observedNl: "Alleen een grijs vlak (rgb(217, 222, 229)) dat 1,2 op 1 afsteekt.", page: "P03", pagesAffected: "P02, P03, P05 en P06", targets: [{ page: "P02", path: item(1), state: null }, { page: "P05", path: item(9), state: null }, { page: "P06", path: item(10), state: "s-1" }, { page: "P03", path: ["html > body > app-sheet > app-list > app-list-item:nth-of-type(3)", "div > a"], state: "s-2" }] });
  const evaluation = evaluationWith({ "1.4.1": [wide], "1.4.11": [narrow] });
  const [defect, ...rest] = mergeFindings(evaluation);
  assert.deepEqual(rest, []);
  assert.deepEqual([defect!.findingIds, defect!.mergedBy, defect!.mainCriterion, defect!.alsoCriteria], [["T-1.4.1-1", "T-1.4.11-1"], ["measurement"], "1.4.1", ["1.4.11"]]);
  // Another colour on the same element is not shown to be the same thing: the other rules decide, and they see mostly different places.
  assert.equal(mergeFindings(evaluationWith({ "1.4.1": [wide], "1.4.11": [{ ...narrow, observedNl: "De rand is #cccccc op #ffffff." }] })).length, 2);
  // The same colour on another element is another defect: a site uses one grey in many places.
  assert.equal(mergeFindings(evaluationWith({ "1.4.1": [wide], "1.4.11": [{ ...narrow, targets: [{ page: "P03", path: ["#search", "input"], state: null }] }] })).length, 2);
  // Only for colour: what is wrong with the name of the item is repaired somewhere else than its colour.
  assert.equal(mergeFindings(evaluationWith({ "1.4.1": [wide], "4.1.2": [narrow] })).length, 2);
  // And only with elements an observation recorded: a selector in prose and a colour in common prove too little.
  const { targets: _narrow, ...narrowProse } = narrow;
  const { targets: _wide, ...wideProse } = wide;
  assert.equal(mergeFindings(evaluationWith({ "1.4.1": [{ ...wideProse, where: "#menu app-list-item, item van de huidige pagina", page: "P02", pagesAffected: "P02" }], "1.4.11": [{ ...narrowProse, where: "#crumbs app-crumb, huidige pagina" }] })).length, 2);
});

test("three findings with the same measured pair of colours at one element are one defect in the report, with the criteria", () => {
  const item = (nth: number): string[] => [`#menu > app-list > app-list-item:nth-of-type(${nth})`, "div > a"];
  // Each judge cites the item that is current on the page it looked at: another item of the same menu on every page.
  const draft = (page: string, nth: number, extra: Partial<Draft> = {}): Draft => ({ where: "item van de huidige pagina in het zijmenu", page, pagesAffected: `${page} en P02`, observedNl: "Het vlak is #D9DEE5 op #f5f7f9 (1,2:1).", targets: [{ page, path: item(nth), state: null }], ...extra });
  const three = { "1.4.1": [draft("P02", 2, { component: "zijmenu" })], "1.4.3": [draft("P04", 4, { observedNl: "De tekst staat op een vlak van rgb(245, 247, 249) op #d9dee5." })], "1.4.11": [draft("P05", 5, { component: "menu-item, geselecteerd" })] };
  const evaluation = evaluationWith(three);
  const defects = mergeFindings(evaluation);
  assert.equal(defects.length, 1);
  assert.deepEqual([defects[0]!.findingIds, defects[0]!.mergedBy, defects[0]!.mainCriterion, defects[0]!.alsoCriteria], [["T-1.4.1-1", "T-1.4.3-1", "T-1.4.11-1"], ["cause"], "1.4.1", ["1.4.3", "1.4.11"]]);
  // The outcome per criterion and the findings stay as they were; the report has one defect.
  assert.deepEqual(evaluation.criteria.filter((criterion) => criterion.findings.length > 0).map((criterion) => [criterion.id, criterion.outcome, criterion.findings.length]), [["1.4.1", "failed", 1], ["1.4.3", "failed", 1], ["1.4.11", "failed", 1]]);
  evaluation.defects = defects;
  const chapter = renderMarkdown(evaluation).split("## Gebreken\n")[1]!.split("\n## ")[0]!;
  assert.equal(chapter.split(`<a id="${defects[0]!.id}"></a>`).length - 1, 1);
  assert.ok(chapter.includes("Criterium [1.4.1](#sc-1.4.1), raakt ook [1.4.3](#sc-1.4.3), [1.4.11](#sc-1.4.11) · "));

  // The same component in the same words, without observations, is the same element too.
  const named = (page: string, criterion: string): Draft => ({ where: "het zoekveld", page, component: "Zoekveld", observedNl: `Rand ${criterion}: #949494 op #ffffff.` });
  assert.equal(mergeFindings(evaluationWith({ "1.4.3": [named("P01", "a")], "1.4.11": [named("P01", "b")] })).length, 1);

  // Strict: one colour in common, a ratio without colours, another element, or a criterion not about colour stays apart.
  const apart = (extra: Record<string, Draft[]>): number => mergeFindings(evaluationWith({ ...three, ...extra })).length;
  assert.equal(apart({ "1.4.3": [draft("P04", 4, { observedNl: "De tekst is #d9dee5 op #ffffff." })] }), 2, "one colour of the pair is not the pair");
  assert.equal(apart({ "1.4.3": [draft("P04", 4, { observedNl: "Het vlak steekt 1,2 op 1 af." })] }), 2, "a ratio alone is not a measured pair");
  assert.equal(apart({ "1.4.3": [draft("P04", 4, { targets: [{ page: "P04", path: ["#footer > app-crumb:nth-of-type(2)"], state: null }] })] }), 2, "the same pair elsewhere is another place to repair");
  assert.equal(mergeFindings(evaluationWith({ "1.4.1": three["1.4.1"], "1.3.1": [draft("P02", 2)] })).length, 2, "what is wrong in the code is repaired somewhere else than the colour");
  const { targets: _targets, ...prose } = draft("P02", 2);
  assert.equal(mergeFindings(evaluationWith({ "1.4.1": [{ ...prose, where: "#menu app-list-item, huidige pagina" }], "1.4.11": [{ ...prose, where: "#crumbs app-crumb, huidige pagina" }] })).length, 2, "a selector read from prose is not enough");
});

test("the same input gives the same defects, and a defect keeps its identifier across evaluations", () => {
  const build = (extra: Draft[] = []): Evaluation => evaluationWith({ "1.3.1": [{ where: "#search" }], "3.3.2": [{ where: "#search" }], "4.1.2": [{ where: "#menu > button" }, ...extra], "2.4.7": [{ where: "#footer > a" }] });
  const first = mergeFindings(build());
  assert.equal(canonicalJson(mergeFindings(build())), canonicalJson(first));
  assert.equal(new Set(first.map((defect) => defect.id)).size, first.length);
  for (const defect of first) assert.match(defect.id, /^T-G-[0-9a-f]{4}$/);

  // A defect that gains a finding is still the same defect.
  const grown = mergeFindings(build([{ where: "#search", titleNl: "Het veld heeft geen naam" }]));
  const search = (defects: typeof first) => defects.find((defect) => defect.findingIds.includes("T-3.3.2-1"))!;
  assert.equal(search(grown).findingIds.length, 3);
  assert.equal(search(grown).id, search(first).id);

  // After a re-evaluation the identifier is carried by the findings the defect holds, like finding identifiers are.
  const later = mergeFindings(build());
  for (const defect of later) defect.id = `T-G-new${later.indexOf(defect)}`;
  assert.deepEqual(carryDefectIds(later, first), { carried: 3, fresh: 0 });
  assert.deepEqual(later.map((defect) => defect.id), first.map((defect) => defect.id));
  // A defect that did not exist before gets no identifier of another.
  const other = mergeFindings(evaluationWith({ "1.1.1": [{ where: "#logo" }], "2.4.7": [{ where: "#footer > a" }] }));
  assert.deepEqual(carryDefectIds(other, first), { carried: 1, fresh: 1 });
  assert.equal(new Set([...other.map((defect) => defect.id)]).size, 2);
});

/** The findings of a defect by the last parts of their identifiers, for the defects the second step joined. */
const joinedBy = (defects: Defect[]): string[][] => defects.filter((defect) => defect.mergedBy.includes("proposal")).map((defect) => [...defect.findingIds].sort());
const answersTo = (pairs: Pair[], repairs: Record<string, "first" | "second" | "both">): PairAnswer[] =>
  pairs.map((pair) => {
    const which = repairs[pair.id];
    const after = (covers: boolean) => ({ leftNl: covers ? "niets" : "De knop mist nog een naam." });
    return { pair: pair.id, afterFirst: after(which === "first" || which === "both"), afterSecond: after(which === "second" || which === "both") };
  });

const SUMMARY_FIX = "Zet lang=\"en\" op het blok met de Engelse samenvatting.";
/** Two judges describe one defect in other words, next to findings about something else. */
function pairCase(): Evaluation {
  return evaluationWith({
    "1.1.1": [{ titleNl: "Logo van de gemeente heeft geen tekstalternatief", observedNl: "Het logo in de voettekst heeft een lege alt.", fixNl: "Geef het logo een alt met de naam van de gemeente.", where: "#page > footer > img", page: "P03" }],
    "2.1.1": [{ titleNl: "Kalender werkt niet met het toetsenbord", observedNl: "De dagen in de kalender reageren alleen op de muis.", fixNl: "Maak van elke dag een button.", where: "#kalender > div", page: "P03" }],
    "3.1.1": [{ titleNl: "Engelse samenvatting wordt als Nederlands voorgelezen", observedNl: "De Engelse samenvatting onderaan staat in een pagina met lang=nl.", fixNl: SUMMARY_FIX, where: "de Engelse samenvatting onder het artikel", page: "P03" }],
    "3.1.2": [{ titleNl: "Geen taalwissel bij de Engelse samenvatting", observedNl: "Het blok met de samenvatting is Engels en heeft geen eigen taalcode.", fixNl: "Geef de samenvatting een taalcode met lang=\"en\".", where: "#artikel > section:nth-of-type(4)", page: "P03" }],
  });
}

test("the second step asks about findings that say much the same on one page, and about no others", () => {
  const evaluation = pairCase();
  const asked = (change: (evaluation: Evaluation) => void = () => undefined): string[] => {
    const changed = pairCase();
    change(changed);
    return pairsToAsk(changed, mergeFindings(changed)).map((pair) => pair.id);
  };
  const byRules = mergeFindings(evaluation);
  assert.equal(byRules.length, 4, "the rules see two places: one is in prose, the other a selector");
  assert.deepEqual(asked(), ["T-3.1.1-1+T-3.1.2-1"]);
  const finding = (changed: Evaluation, id: string): ReportFinding => changed.criteria.flatMap((criterion) => criterion.findings).find((entry) => entry.id === id)!;
  // On different pages it is another summary.
  assert.deepEqual(asked((changed) => Object.assign(finding(changed, "T-3.1.2-1"), { pagesAffected: "P02", locations: [{ page: "P02", where: "#artikel > section:nth-of-type(4)" }] })), []);
  // Two selectors with ids that have nothing in common are two places, whatever the words say.
  assert.deepEqual(asked((changed) => Object.assign(finding(changed, "T-3.1.1-1"), { locations: [{ page: "P03", where: "#zijbalk > div:nth-of-type(2)" }] })), []);
  // Colour is repaired in the style sheet, so it is never asked with something else.
  assert.deepEqual(asked((changed) => void (finding(changed, "T-3.1.2-1").criterion = "1.4.3")), []);
  // One judge wrote both findings of a criterion and kept them apart.
  assert.deepEqual(asked((changed) => void (finding(changed, "T-3.1.2-1").criterion = "3.1.1")), []);
  // The agent reads the repair of both, and not how much they are alike.
  const [pair] = (pairsInput(evaluation, pairsToAsk(evaluation, byRules)) as { pairs: Record<string, Record<string, unknown>>[] }).pairs;
  assert.deepEqual(Object.keys(pair!), ["pair", "first", "second"]);
  assert.equal(pair!.first!.fixNl, SUMMARY_FIX);
});

test("an answer that leaves nothing quotes the repair, and one that leaves something says what", () => {
  const evaluation = pairCase();
  const pairs = pairsToAsk(evaluation, mergeFindings(evaluation));
  const left = { leftNl: "Het blok heeft nog geen eigen taalcode." };
  const problems = (afterFirst: unknown, more: object[] = []): string => validatePairAnswers([{ pair: pairs[0]!.id, afterFirst, afterSecond: left }, ...more], pairs, evaluation).join("\n");
  assert.equal(problems(left), "");
  assert.equal(problems({ leftNl: "niets", quoteNl: "op het blok met de Engelse samenvatting" }), "");
  // Case, quotation marks and a full stop do not matter: a model copies without them.
  assert.equal(problems({ leftNl: "Niets.", quoteNl: "zet lang=en op het blok." }), "");
  for (const quoteNl of [undefined, "het blok", "zet de taal van het blok op Engels", "Geef de samenvatting een taalcode"]) assert.match(problems({ leftNl: "niets", quoteNl }), /T-3\.1\.1-1\+T-3\.1\.2-1 afterFirst: with "niets" quoteNl must copy the words of fixNl of T-3\.1\.1-1/);
  // In between there is no answer: nothing with a reservation is something.
  assert.match(problems({ leftNl: "Niets, als ook de kop wordt meegenomen" }), /either exactly "niets", or what still has to be repaired/);
  assert.match(problems({ leftNl: "de taalcode" }), /in 3 to 30 words/);
  assert.match(problems(null), /leftNl must say what is left/);
  assert.match(problems(left, [{ pair: pairs[0]!.id, afterFirst: left, afterSecond: left }]), /is answered twice/);
  assert.match(problems(left, [{ pair: "T-1.1.1-1+T-2.1.1-1" }]), /is not a pair of this part/);
  assert.match(validatePairAnswers([], pairs, evaluation).join(), /has no answer/);
  assert.match(validatePairAnswers(undefined, pairs, evaluation).join(), /a list "pairs"/);
});

test("defects are joined when one repair covers all of them, and never through a chain or past an answer that kept them apart", () => {
  const evaluation = evaluationWith({ "1.1.1": [{ where: "#a" }], "2.1.1": [{ where: "#b" }], "2.4.4": [{ where: "#c" }], "4.1.2": [{ where: "#d" }] });
  const byRules = mergeFindings(evaluation);
  assert.equal(byRules.length, 4);
  const [IMG, KEY, LINK, NAME] = ["T-1.1.1-1", "T-2.1.1-1", "T-2.4.4-1", "T-4.1.2-1"] as const;
  const pair = (first: string, second: string): Pair => ({ id: `${first}+${second}`, first, second, alike: 0.5 });
  const join = (pairs: Pair[], repairs: Record<string, "first" | "second" | "both">) => joinPairs(evaluation, byRules, pairs, answersTo(pairs, repairs));
  const [keyName, imgKey, imgName] = [pair(KEY, NAME), pair(IMG, KEY), pair(IMG, NAME)];

  // Nobody covers the other: nothing happens.
  assert.deepEqual(joinedBy(join([keyName], {}).defects), []);
  // Both cover each other: the fixed order says which criterion names the defect.
  const both = join([keyName], { [keyName.id]: "both" });
  assert.deepEqual([joinedBy(both.defects), both.joined, both.mainOverridden], [[[KEY, NAME]], 1, 0]);
  assert.deepEqual(both.defects.find((defect) => defect.findingIds.length === 2)!.mainFindingId, NAME);
  // Only the button repairs both, so the button names the defect, whatever the order says.
  const button = join([keyName], { [keyName.id]: "first" });
  const defect = button.defects.find((entry) => entry.findingIds.length === 2)!;
  assert.deepEqual([defect.mainFindingId, defect.mainCriterion, button.mainOverridden], [KEY, "2.1.1", 1]);
  assert.match(defect.mainReasonNl!, /lost de andere bevindingen van dit gebrek ook op/);

  // One covers the two others: one defect. A chain in which each covers only the next is not.
  assert.deepEqual(joinedBy(join([keyName, imgKey], { [keyName.id]: "first", [imgKey.id]: "second" }).defects), [[IMG, KEY, NAME]]);
  assert.deepEqual(joinedBy(join([keyName, imgKey], { [keyName.id]: "first", [imgKey.id]: "first" }).defects), [[KEY, NAME]]);
  // The agent kept two of the three apart: then they do not meet through the third either.
  assert.deepEqual(joinedBy(join([keyName, imgKey, imgName], { [keyName.id]: "first", [imgKey.id]: "second" }).defects), [[KEY, NAME]]);
  // What no pair is about stays as it was, its identifier included.
  assert.equal(button.defects.find((entry) => entry.mainFindingId === LINK)!.id, byRules.find((entry) => entry.mainFindingId === LINK)!.id);
  assert.equal(new Set(button.defects.flatMap((entry) => entry.findingIds)).size, 4);
});

test("the merge step runs without answers, applies validated ones, and drops them when the findings change", async () => {
  const dir = tempDir("merge-");
  const path = join(dir, "evaluation.json");
  const evaluation = pairCase();
  writeFileSync(path, canonicalJson(evaluation));

  const first = await merge(dir);
  assert.deepEqual({ findings: first.findings, criteria: first.criteria, byRules: first.byRules, defects: first.defects, proposal: first.proposal, pairs: first.pairs }, { findings: 4, criteria: 4, byRules: 4, defects: 4, proposal: "not-run", pairs: 1 });
  assert.match(mergeLineNl(first), /^samenvoegen nog niet gedaan: er is één paar bevindingen dat hetzelfde gebrek kan zijn; /);
  const written = await readJson<Evaluation>(path);
  assert.deepEqual(written.merge, { rulesVersion: 4, proposal: { status: "not-run", pairs: 1 } });
  assert.match(renderMarkdown(written), /is niet uitgevoerd voor het paar bevindingen waarover de regels niet konden beslissen/);
  assert.equal(canonicalJson(written.criteria), canonicalJson(JSON.parse(canonicalJson(evaluation)).criteria), "the findings are untouched");
  const next = (await checkMerge(dir)).next!;
  assert.deepEqual([next.number, next.of, next.handOver], [1, 1, false]);

  // Answers that break the rules are not stamped and therefore not applied.
  const answer = join(dir, "verdicts", "samenvoeg", "deel-01.json");
  writeFileSync(answer, JSON.stringify({ pairs: [{ pair: "T-3.1.1-1+T-3.1.2-1", afterFirst: { leftNl: "niets", quoteNl: "maak de hele site beter" }, afterSecond: { leftNl: "niets" } }] }));
  assert.equal((await checkMerge(dir)).problems.length, 2);
  assert.equal((await merge(dir)).proposal, "not-run");

  rmSync(answer);
  assert.deepEqual(await mergeAsAgent(dir, () => "both"), { problems: [], next: null });
  const second = await merge(dir);
  assert.deepEqual({ byRules: second.byRules, defects: second.defects, proposal: second.proposal }, { byRules: 4, defects: 3, proposal: "applied" });
  const applied = await readJson<Evaluation>(path);
  assert.match(renderMarkdown(applied), /heeft een taalmodel één paar bevindingen nagekeken .* voegde de stap 1 keer gebreken samen/);
  // The defects that were not touched keep their identifier.
  const before = new Map(written.defects!.map((defect) => [defect.findingIds.join(), defect.id]));
  for (const defect of applied.defects!) if (before.has(defect.findingIds.join())) assert.equal(defect.id, before.get(defect.findingIds.join()));

  // Defects are part of what is signed.
  assert.notEqual(evaluationHash(applied), evaluationHash(written));
  await render(dir);
  await seal(dir);
  await sign({ run: dir, name: "Een ondertekenaar", role: "Directeur", organisation: "Gemeente Voorbeeld", checkedNl: null, terminal: typesSeal() });
  assert.ok(signatureIsCurrent(await readEvaluation(path)));
  await assert.rejects(merge(dir), /the evaluation is signed/);

  // Another repair: the answers were given about something else and no longer count. The signature is for the earlier evaluation and stops nothing.
  const changed = pairCase();
  changed.criteria.find((criterion) => criterion.id === "3.1.1")!.findings[0]!.fixNl = `${SUMMARY_FIX} Doe dat ook in het archief.`;
  writeFileSync(path, canonicalJson(changed));
  assert.equal((await merge(dir)).proposal, "not-run");
  assert.ok(!existsSync(answer), "the answers to the earlier pairs are gone");

  // Nothing to ask: no task, so nobody starts an agent for an empty list.
  writeFileSync(path, canonicalJson(evaluationWith({ "1.1.1": [{ where: "#logo" }] })));
  const none = await merge(dir);
  assert.deepEqual([none.proposal, none.pairs], ["not-needed", 0]);
  assert.ok(!existsSync(none.task));
  assert.deepEqual(await checkMerge(dir), { problems: [], next: null });
  assert.match(renderMarkdown(await readJson<Evaluation>(path)), /Er bleven geen bevindingen over die genoeg op elkaar lijken/);
});

test("the pairs are handed out part by part, and after six parts the next one waits for a new agent", async () => {
  const dir = tempDir("merge-parts-");
  // Twenty-six pairs: each on a page part of its own, described by two judges.
  const names = Array.from({ length: 26 }, (_, index) => String.fromCharCode(97 + index).repeat(3));
  const draft = (name: string): Draft => ({ titleNl: `Blok ${name}xyz faalt`, where: `het blok ${name}xyz`, page: "P03", fixNl: `Herstel het blok ${name}xyz helemaal.` });
  writeFileSync(join(dir, "evaluation.json"), canonicalJson(evaluationWith({ "3.1.1": names.map(draft), "2.1.1": names.map((name) => ({ ...draft(name), where: `bij ${name}xyz` })) })));
  const first = await merge(dir);
  assert.deepEqual([first.pairs, first.parts, first.partsDone], [26, 7, 0]);
  const logs = join(dir, "agent-logs");
  mkdirSync(logs);
  const started = (n: number): void => writeFileSync(join(logs, `${logStamp(new Date(Date.now() + n * 1000))}-tasks-samenvoeg-taak.log`), "");
  started(1);
  const stop = await mergeAsAgent(dir, () => "none");
  assert.deepEqual([stop.problems, stop.next?.number, stop.next?.handOver], [[], 7, true]);
  assert.equal((await checkMerge(dir)).next!.handOver, true, "asking again does not help");
  const halfway = await merge(dir);
  assert.match(mergeLineNl(halfway), /^samenvoegen niet af: 6 van de 7 delen klaar na één agent\./);
  started(2);
  assert.equal((await checkMerge(dir)).next!.handOver, false);
  assert.deepEqual(await mergeAsAgent(dir, () => "none"), { problems: [], next: null });
  const done = await merge(dir);
  assert.deepEqual([done.proposal, done.defects], ["applied", done.byRules]);
});
