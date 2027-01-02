import assert from "node:assert/strict";
import { test } from "node:test";
import { dossierCandidates } from "../src/lib/dossier-candidates.ts";
import { language, links, readingOrder, technicalName, TECHNICAL_NAME } from "../src/lib/extractors.ts";
import { foreignName } from "../src/lib/foreign-names.ts";
import type { RunData } from "../src/lib/rundata.ts";

const box = { x: 0, y: 0, width: 100, height: 20 };
const page = (label: string, extra: Record<string, unknown> = {}) => ({ label, dir: `pages/${label}`, item: { url: `https://site.nl/${label}`, kind: "structured" }, facts: { lang: "nl", langParts: [], mainText: "", links: [], controls: [] }, ...extra });
const runOf = (pages: unknown[], evidence: Record<string, unknown> = {}): RunData =>
  ({
    pages,
    inventory: { totals: {}, pages: [] },
    sample: {},
    siteModel: { blockers: [], pageTypes: [], components: [], processes: [], frames: [] },
    siteStates: { states: Object.keys(evidence).map((id) => ({ id, kind: "component", modelId: id, url: "https://site.nl/P01", reached: true, files: {}, pageTypes: [], viewport: { width: 1280, height: 800 } })) },
    stateEvidence: evidence,
  }) as unknown as RunData;

test("the name of a language in that language and an instruction in another language are recognised, a Dutch text, a title and a proper name are not", () => {
  const read = (text: string): string | null => {
    const found = foreignName(text);
    return found && `${found.because} ${found.languages.join(",")}`;
  };
  for (const [text, expected] of [
    ["English", "taalnaam en"], ["ENGLISH ", "taalnaam en"], ["EN - English", "taalnaam en"], ["English version", "taalnaam en"], ["Read this page in English", "taalnaam en"], ["Français", "taalnaam fr"], ["Turkce", "taalnaam tr"], ["Українська", "taalnaam uk"], ["العربية", "taalnaam ar"],
    ["Deutsche Version", "taalnaam de"], ["Nederlands", "taalnaam nl"], ["Nederlands / English", "taalnaam nl,en"], ["Read more", "aansporing en"], ["Skip to main content", "aansporing en"], ["Mehr erfahren", "aansporing de"], ["En savoir plus", "aansporing fr"],
  ] as const) assert.equal(read(text), expected, text);
  for (const text of ["", "Engels", "EN", "Lees meer", "Cambridge English", "Cursus English B1", "Deutsche Bank", "Privacy Policy", "Download", "Log in", "Contact", "Open data", "Dashboard", "Back-up maken", "Een lange zin over de English version van deze website"]) assert.equal(read(text), null, text);
});

const name = (text: string, declared: string | null, extra: Record<string, unknown> = {}) => ({ kind: "tekst", text, declared, tag: "a", region: "header", path: ["#taal"], ...foreignName(text)!, ...extra });
const names = (...found: unknown[]) => ({ languages: { minWords: 5, textAlternatives: [], textBlocks: [], shortNames: { examined: 9, found } } });

test("3.1.2: a short link in another language without the right lang is one candidate over pages and states, and has to be answered", () => {
  const run = runOf([page("P01", names(name("English", "nl", { hreflang: "en" }), name("Deutsch", "de"))), page("P02", names(name("English", "nl")))], { menu: names(name("Français", "nl", { region: "nav" })) });
  const found = (language(run, "3.1.2") as { shortNames: { alreadyMarked: number; rows: Record<string, unknown>[] } }).shortNames;
  assert.equal(found.alreadyMarked, 1, "Deutsch has lang=de");
  assert.deepEqual(found.rows.map((row) => [row.text, row.language, row.declaredLang, row.pages ?? row.page, row.states]), [["English", "en", "nl", "P01,P02", undefined], ["Français", "fr", "nl", "P01", ["menu"]]]);
  const [candidate, ...rest] = dossierCandidates(run, "3.1.2", { language: { shortNames: found } });
  assert.deepEqual(rest, []);
  assert.deepEqual(candidate!.rows!.map((row) => row.where), ["P01: English (ook op andere pagina's)", "menu: Français"]);
  assert.equal((language(run, "3.1.1") as Record<string, unknown>).shortNames, undefined);
});

test("3.1.2: on a page in English the Dutch name is the other one, and a page without any lang says nothing by itself", () => {
  const rows = (lang: string | null) => (language(runOf([page("P01", names(name("Nederlands", lang), name("English", lang)))]), "3.1.2") as { shortNames: { rows: { text: string }[] } }).shortNames.rows.map((row) => row.text);
  assert.deepEqual(rows("en-GB"), ["Nederlands"]);
  assert.deepEqual(rows(null), []);
  const older = language(runOf([page("P01", { languages: { minWords: 5, textAlternatives: [] } })]), "3.1.2") as { shortNames: { examined: boolean } };
  assert.equal(older.shortNames.examined, false);
});

test("2.4.4: a picture format, a document format the destination does not have and a leftover of a file name are a flag, for 2.4.4 alone", () => {
  for (const [text, href] of [["PNG Openingstijden", "https://site.nl/openingstijden"], ["Openingstijden.jpg", "https://site.nl/openingstijden"], ["Jaarverslag (pdf)", "https://site.nl/jaarverslag.html"], ["IMG_2041", "https://site.nl/park"], ["banner_zomer_v2", "https://site.nl/zomer"], ["Zomer 1200x630", "https://site.nl/zomer"]] as const) assert.equal(technicalName(text, href), true, text);
  for (const [text, href] of [["Jaarverslag (pdf)", "https://site.nl/jaarverslag.pdf?v=2"], ["Jaarverslag (pdf, 2 MB)", "https://site.nl/download/812"], ["Plattegrond (png)", "https://site.nl/plattegrond.png"], ["Plattegrond (jpg)", "https://site.nl/plattegrond.jpeg"], ["https://site.nl/a_b.png", "https://site.nl/a_b"], ["Openingstijden", "https://site.nl/o.png"], ["Agenda 2027", "https://site.nl/agenda"], ["Tabel (xlsx)", "https://site.nl/tabel.XLSX"]] as const) assert.equal(technicalName(text, href), false, text);
  const link = { tag: "a", path: ["#a"], box, visible: true, text: "PNG Openingstijden", region: "main", ariaLabel: null, href: "https://site.nl/openingstijden", target: null, context: "", sentence: null, sentenceFrom: null, ax: { role: "link", name: "PNG Openingstijden", ignored: false, properties: {} } };
  const flags = (criterion: string) => (links(runOf([page("P01", { facts: { lang: "nl", links: [link], controls: [] } })]), criterion) as { flagged: { flags: string[] }[] }).flagged.map((row) => row.flags);
  assert.deepEqual([flags("2.4.4"), flags("4.1.2")], [[[TECHNICAL_NAME]], []]);
});

const layer = (extra: Record<string, unknown> = {}) => ({
  viewport: { width: 360, height: 740 }, share: 1, solidShare: 1, layer: { tag: "nav", path: ["#menu"], role: null, ariaLabel: "Hoofdmenu", text: "Home" }, ariaModal: false, focusInLayer: false,
  button: { tag: "button", text: "Menu", path: ["#knop"] }, behind: { exposed: { text: 12, controls: 4 }, closedOff: { text: 0, controls: 0 } }, betweenButtonAndLayer: 12, amongLayer: 0, examples: [{ text: "Welkom", region: "main", path: ["h1"] }], ...extra,
});
const order = (behind: unknown, behindNarrow?: unknown) => ({ order: { sequence: [], jumps: [], cssOrder: [], reversed: [], positioned: [], positiveTabindex: [], behind, ...(behindNarrow === undefined ? {} : { behindNarrow }) } });

test("1.3.2: a page that is read before the menu that covers it has to be answered; one that is only reachable after it is a row, and a closed-off one is not", () => {
  const run = runOf([page("P01")], {
    los: order(layer()),
    aansluitend: order(layer({ betweenButtonAndLayer: 0 })),
    focus: order(layer({ focusInLayer: true })),
    modaal: order(layer({ ariaModal: true })),
    doorschijnend: order(layer({ solidShare: 0.3 })),
    middenin: order(layer({ focusInLayer: true, amongLayer: 3 })),
    dicht: order(layer({ behind: { exposed: { text: 0, controls: 0 }, closedOff: { text: 12, controls: 4 } }, betweenButtonAndLayer: 0 })),
    paneel: order(null, { stateStillReached: true, behind: layer() }),
    weg: order(null, { stateStillReached: false, behind: null }),
    mislukt: order({ notMeasured: true, reasonNl: "de pagina was weg" }),
  });
  const found = (readingOrder(run, "1.3.2") as { behindLayers: { rows: Record<string, unknown>[]; pageClosedOffIn: string[]; notMeasured: { state: string }[] } }).behindLayers;
  assert.deepEqual(found.rows.map((row) => [row.state, row.breaksSequence]), [["los", true], ["aansluitend", false], ["focus", false], ["modaal", false], ["doorschijnend", false], ["middenin", true], ["paneel", true]]);
  assert.deepEqual([found.pageClosedOffIn, found.notMeasured.map((row) => row.state)], [["dicht (360x740)"], ["weg", "mislukt"]]);
  const [candidate, ...rest] = dossierCandidates(run, "1.3.2", { readingOrder: { behindLayers: found } });
  assert.deepEqual([rest, candidate!.page, candidate!.where], [[], "P01", 'los: nav "Hoofdmenu" (ook in andere toestanden)']);
  const older = readingOrder(runOf([page("P01")], { los: { order: { sequence: [], jumps: [], cssOrder: [], reversed: [], positioned: [], positiveTabindex: [] } } }), "1.3.2") as { behindLayers: { examined: boolean } };
  assert.equal(older.behindLayers.examined, false);
});
