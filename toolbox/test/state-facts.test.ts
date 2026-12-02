import assert from "node:assert/strict";
import { test } from "node:test";
import { controls, forms, headings, keyboard, keyShortcuts, landmarks, language, links, pointer, readsAnyStateSection, STATES_COMPARED_NL, tables } from "../src/lib/extractors.ts";
import type { PageData, RunData } from "../src/lib/rundata.ts";

// What an opened state of the site model adds to the facts of the pages, per extractor (#827).

const box = { x: 0, y: 0, width: 100, height: 20 };
const ax = (role: string, name: string, properties: Record<string, unknown> = {}) => ({ role, name, description: null, ignored: false, properties });
const element = (tag: string, path: string, extra: Record<string, unknown> = {}) => ({ tag, path: [path], box, visible: true, text: "", region: "main", roleAttr: null, ariaLabel: null, ariaHidden: false, lang: null, ax: ax(tag, ""), ...extra });
const link = (path: string, text: string, href: string, extra: Record<string, unknown> = {}) => element("a", path, { text, href, target: null, context: "", sentence: null, sentenceFrom: null, ax: ax("link", text, { focusable: true }), ...extra });
const button = (path: string, name: string, extra: Record<string, unknown> = {}) => element("button", path, { text: name, type: "button", autocomplete: null, required: false, placeholder: null, disabled: false, labelText: null, inForm: false, tabindex: null, ax: ax("button", name, { focusable: true }), ...extra });
const field = (path: string, label: string, extra: Record<string, unknown> = {}) => element("input", path, { type: "text", autocomplete: null, required: false, placeholder: null, disabled: false, labelText: label, inForm: true, tabindex: null, region: "form", ax: ax("textbox", label, { focusable: true }), ...extra });
const heading = (path: string, level: number, text: string) => element(`h${level}`, path, { level, text, ax: ax("heading", text) });
const facts = (extra: Record<string, unknown> = {}) => ({ url: "", title: "", lang: "nl", headings: [], landmarks: [], images: [], backgroundImages: [], links: [], controls: [], langParts: [], iframes: [], tables: [], counts: {}, listeners: {}, timers: { intervals: [], longTimeouts: [] }, mainText: "", ...extra });

function page(label: string, url: string, pageFacts: Record<string, unknown>): PageData {
  return { label, item: { url, kind: "structured", status: 200, slug: label, templateHash: label, reason: "" }, dir: `pages/${label}`, facts: facts(pageFacts), tabwalk: { outcome: "completed", stopCount: 0, stops: [] }, scrollRegions: [] } as unknown as PageData;
}
const state = (id: string, url = "https://site.nl/", extra: Record<string, unknown> = {}) => ({ id, kind: "component", url, viewport: { width: 1280, height: 800 }, reached: true, files: {}, pageTypes: [], ...extra });
const runWith = (pages: PageData[], states: ReturnType<typeof state>[], evidence: Record<string, Record<string, unknown>>): RunData =>
  ({
    pages,
    states: null,
    contrast: null,
    dir: "",
    inventory: { totals: {}, pages: [] },
    sample: { items: [] },
    siteModel: { blockers: [], pageTypes: [], components: [], processes: [], frames: [], notesNl: [] },
    siteStates: { siteSha256: "", seeded: { blockers: [], cookies: 0, storedValues: 0 }, dismissals: [], states },
    stateEvidence: Object.fromEntries(Object.entries(evidence).map(([id, entry]) => [id, { engines: { results: [] }, contrast: { measurements: [], controls: [], graphics: [] }, ...entry }])),
  }) as unknown as RunData;

// The page header, as the page has it and as thirty states have it after an element was inserted before it.
const header = [link("#top > div:nth-of-type(1) > a", "Home", "https://site.nl/"), button("#top > div:nth-of-type(1) > button", "Zoeken")];
const shifted = [link("#top > div:nth-of-type(2) > a", "Home", "https://site.nl/"), button("#top > div:nth-of-type(2) > button", "Zoeken")];

test("what thirty states share with their page is no row, also when opening the state shifted the paths", () => {
  const home = page("P1", "https://site.nl/", { links: [header[0]], controls: [header[1]] });
  const ids = Array.from({ length: 30 }, (_, index) => `component-${index}`);
  const evidence = Object.fromEntries(ids.map((id, index) => [id, { facts: facts({ links: [shifted[0]], controls: [shifted[1], ...(index < 3 ? [button("#dialoog > button", "Sluiten")] : [])] }) }]));
  const run = runWith([home], ids.map((id) => state(id)), evidence);
  const found = (controls(run, "4.1.2") as { inStates: { controlsOnlyInStates: number; others: string[] } }).inStates;
  assert.equal(found.controlsOnlyInStates, 1, "the header is compared by its content, not by its path");
  assert.deepEqual(found.others, ['button "Sluiten" [component-0, component-1, component-2]'], "one row, with every state it was in");
  assert.equal((links(run, "2.4.4") as { inStates: { linksOnlyInStates: number } }).inStates.linksOnlyInStates, 0);
});

test("a row names at most five states and pages, and counts the rest", () => {
  const ids = Array.from({ length: 12 }, (_, index) => `component-${index}`);
  const pages = ids.map((id, index) => page(`P${index}`, `https://site.nl/${index}`, {}));
  const run = runWith(pages, ids.map((id, index) => state(id, `https://site.nl/${index}`)), Object.fromEntries(ids.map((id) => [id, { facts: facts({ controls: [button("#chat", "Chat"), field("#vraag", "Uw vraag")] }) }])));
  const found = (controls(run, "4.1.2") as { inStates: { others: string[] } }).inStates.others;
  assert.deepEqual(found, ['button "Chat" [component-0, component-1, component-2, component-3, component-4 +7]']);
  const row = (forms(run, "1.3.5") as { inStates: { fields: { states: string[]; statesMore?: number; capturedOn: string[]; capturedOnMore?: number }[] } }).inStates.fields[0]!;
  assert.deepEqual([row.states.length, row.statesMore, row.capturedOn.length, row.capturedOnMore], [5, 7, 5, 7]);
});

test("a control without text or name is only the same as one of the page where it stands", () => {
  const icon = (path: string) => button(path, "", { ax: ax("button", "", { focusable: true }) });
  const home = page("P1", "https://site.nl/", { controls: [icon("#kop > button")] });
  const run = runWith([home], [state("component-dialoog")], { "component-dialoog": { facts: facts({ controls: [icon("#kop > button"), icon("#dialoog > button")] }) } });
  const rows = (controls(run, "4.1.2") as { inStates: { rows: { flags: string[]; where: string }[] } }).inStates.rows;
  assert.deepEqual(rows.map((row) => [row.where, row.flags]), [["#dialoog > button", ["geen toegankelijke naam"]]], "the nameless close button of the dialog is not taken for the nameless button of the page");
});

test("a state is compared with the page it was opened on, and with every page when that page is not in the sample", () => {
  const home = page("P1", "https://site.nl/", {});
  const contact = page("P2", "https://site.nl/contact", { controls: [button("#chat", "Chat")] });
  const run = runWith([home, contact], [state("component-chat"), state("component-elders", "https://site.nl/elders")], {
    "component-chat": { facts: facts({ controls: [button("#chat", "Chat")] }) },
    "component-elders": { facts: facts({ controls: [button("#chat", "Chat")] }) },
  });
  const rows = (controls(run, "4.1.2") as { inStates: { others: string[] } }).inStates.others;
  assert.deepEqual(rows, ['button "Chat" [component-chat]'], "the start page has no chat button; a page outside the sample is compared with all pages");
});

test("controls and fields of a state get the flags of the pages, with where they were seen", () => {
  const form = page("P1", "https://site.nl/vergunning", { controls: [field("#naam", "Naam", { autocomplete: "name" }), field("#straat", "Straat", { visible: false })] });
  const narrow = state("process-vergunning", "https://site.nl/vergunning", { viewport: { width: 360, height: 800 } });
  const run = runWith([form], [narrow], {
    "process-vergunning": { facts: facts({ controls: [field("#naam", "Naam", { autocomplete: "name" }), field("#straat", "Straat"), button("#menu", "")] }) },
  });
  const found = (controls(run, "1.3.5") as { inStates: { rows: { accessibleName: string | null; flags: string[]; states: string[]; capturedOn: string[]; seenAt: string[]; axProperties: unknown }[] } }).inStates;
  assert.deepEqual(
    found.rows.map((row) => [row.accessibleName, row.flags, row.states, row.capturedOn, row.seenAt]),
    [
      ["Straat", ["persoonsgegeven zonder autocomplete"], ["process-vergunning"], ["P1"], ["360x800"]],
      [null, ["geen toegankelijke naam"], ["process-vergunning"], ["P1"], ["360x800"]],
    ],
    "a field hidden on the page and on screen in the step is the step's; the name field the page shows is not repeated",
  );
  assert.deepEqual((found.rows[0]!.axProperties as Record<string, unknown>).focusable, true);
  const fields = (forms(run, "1.3.5") as { inStates: { fields: { label: string | null }[] } }).inStates.fields;
  assert.deepEqual(fields.map((row) => row.label), ["Straat"], "only fields on screen count, on both sides");
});

test("links of a state: only the flagged ones in full, and a name with two destinations counts pages and states together", () => {
  const home = page("P1", "https://site.nl/", { links: [link("#a", "Afval", "https://site.nl/afval")] });
  const run = runWith([home], [state("component-menu")], {
    "component-menu": { facts: facts({ links: [link("#m1", "Afval", "https://site.nl/afvalwijzer"), link("#m2", "Parkeren", "https://site.nl/parkeren"), link("#m3", "Lees meer", "https://site.nl/x")] }) },
  });
  const found = (links(run, "2.4.4") as { inStates: { linksOnlyInStates: number; flagged: { name: string; flags: string[]; states: string[] }[]; unflagged: string[] }; flagged: { name: string; flags: string[] }[] });
  assert.equal(found.inStates.linksOnlyInStates, 3);
  assert.deepEqual(found.inStates.flagged.map((row) => [row.name, row.flags]), [["Afval", ["zelfde naam, verschillende bestemming"]], ["Lees meer", ["algemene linktekst"]]]);
  assert.deepEqual(found.inStates.unflagged, ["Parkeren -> https://site.nl/parkeren [component-menu]"]);
  assert.deepEqual(found.flagged.map((row) => row.name), ["Afval"], "the page's own link is flagged too, now that the state shows another destination");
});

test("per state: what can take focus there and was not reached with Tab, and the limit of the walk is not examined", () => {
  const home = page("P1", "https://site.nl/", { links: [header[0]], controls: [header[1]] });
  const stop = (path: string, text: string) => element("button", path, { text, index: 0, inViewport: true, focusPixelShare: 0.1, coveredBy: null, outline: "auto" });
  const dialog = [button("#dialoog > button:nth-of-type(1)", "Sluiten"), button("#dialoog > button:nth-of-type(2)", "Verstuur"), button("#dialoog > button:nth-of-type(3)", "Annuleren"), button("#dialoog > button:nth-of-type(4)", "")];
  const back = (outcome: string, stops: { where: string; tag: string; text: string }[]) => ({ walks: [{ key: "Shift+Tab", from: "#dialoog > button:nth-of-type(2)", outcome, ...(outcome === "completed" ? { completedBy: "left-document" } : {}), stops }] });
  const run = runWith([home], [state("component-dialoog"), state("component-grens"), state("component-vooruit"), state("component-dicht"), state("component-oud")], {
    // Focus starts on Verstuur; Tab reaches the nameless button, the walk back (in a second opening, paths shifted) reaches Sluiten by its text. Annuleren is missed.
    "component-dialoog": {
      facts: facts({ links: [shifted[0]], controls: [shifted[1], ...dialog] }),
      tabwalk: { outcome: "completed", completedBy: "left-document", stopCount: 1, stops: [stop("#dialoog > button:nth-of-type(4)", "")], initialFocus: stop("#dialoog > button:nth-of-type(2)", "Verstuur") },
      focusCovered: back("completed", [{ where: "#dialoog-2 > button:nth-of-type(1)", tag: "button", text: "Sluiten" }]),
    },
    "component-grens": { facts: facts({ controls: dialog }), tabwalk: { outcome: "limit-reached", stopCount: 60, stops: [] }, focusCovered: back("completed", []) },
    "component-vooruit": { facts: facts({ controls: dialog }), tabwalk: { outcome: "completed", completedBy: "left-document", stopCount: 0, stops: [] } },
    // Both walks went round, but the smaller window had closed the state before the walk forward.
    "component-dicht": { facts: facts({ controls: dialog }), heldAfterZoom200: false, tabwalk: { outcome: "completed", completedBy: "left-document", stopCount: 0, stops: [] }, focusCovered: back("completed", []) },
    "component-oud": {},
  });
  const found = (keyboard(run, "2.1.1") as { states: { rows: { state: string; focusableOnlyInState?: number; notReachedByTab?: number | null; notReachedNotExaminedNl?: string }[]; notReachedByTab: { rows: { name: string; states: string[] }[]; notExamined: { state: string; reasonNl: string; elements: number }[] } } }).states;
  assert.deepEqual(found.notReachedByTab.rows.map((row) => [row.name, row.states]), [["Annuleren", ["component-dialoog"]]], "the header of the page is no row, the shifted path does not matter");
  const dialoog = found.rows.find((row) => row.state === "component-dialoog")!;
  assert.deepEqual([dialoog.focusableOnlyInState, dialoog.notReachedByTab], [4, 1]);
  assert.deepEqual(
    found.notReachedByTab.notExamined.map((row) => [row.state, row.elements]),
    [
      // Where the walk back started had focus: three left.
      ["component-grens", 3],
      ["component-vooruit", 4],
      ["component-dicht", 3],
    ],
  );
  assert.match(found.notReachedByTab.notExamined[0]!.reasonNl, /eindigde met limit-reached/);
  assert.match(found.notReachedByTab.notExamined[1]!.reasonNl, /verliet het document vanaf het midden/);
  assert.match(found.notReachedByTab.notExamined[2]!.reasonNl, /niet meer open/);
  assert.equal(found.rows.find((row) => row.state === "component-grens")!.notReachedByTab, null, "a walk that stopped at its limit says nothing about what it did not reach");
  assert.equal(found.rows.find((row) => row.state === "component-oud")!.focusableOnlyInState, undefined, "a state without facts is not counted");
});

test("headings, structure, landmarks, tables, language parts, frames and listeners of a state reach their extractor", () => {
  const home = page("P1", "https://site.nl/", {
    headings: [heading("#h1", 1, "Welkom")],
    landmarks: [element("main", "#hoofd", { ax: ax("main", "") })],
    listeners: { click: { button: 2 } },
    structure: { beforeHeading: [], headingsWithoutContent: [], cardTitlesAtSectionLevel: [], boldLeads: [], dashLines: [] },
  });
  const boldLead = { tag: "p", path: ["#antwoord-3 > p:nth-of-type(1)"], region: "main", text: "Grofvuil", kind: "whole-paragraph", followedBy: "U kunt grofvuil..." };
  const run = runWith([home], [state("component-faq"), state("component-video")], {
    "component-faq": {
      facts: facts({
        headings: [heading("#h1-verschoven", 1, "Welkom"), heading("#vraag > h3", 3, "Vraag drie")],
        landmarks: [element("main", "#hoofd", { ax: ax("main", "") })],
        structure: { beforeHeading: [], headingsWithoutContent: [], cardTitlesAtSectionLevel: [], boldLeads: [boldLead], dashLines: [] },
        tables: [element("table", "#tarieven", { caption: "Tarieven", headerCells: 0, rows: 4, text: "Grofvuil 25 euro" })],
        langParts: [element("span", "#en", { langValue: "en", text: "Bulky waste" })],
        listeners: { click: { button: 2 }, keydown: { document: 1 }, pointermove: { div: 1 } },
      }),
    },
    "component-video": {
      facts: facts({ landmarks: [], headings: [heading("#h1", 1, "Welkom")], iframes: [element("iframe", "#speler", { title: "Video", src: "https://www.youtube.com/embed/abc" })] }),
    },
  });
  const heads = (headings(run, "1.3.1") as { inStates: { headings: { heading: string; previousHeadingInState: string | null; skippedLevel?: string; states: string[] }[]; candidates: { boldLeads: { boldText: string; kind: string; states: string[] }[] } } }).inStates;
  assert.deepEqual(heads.headings.map((row) => [row.heading, row.previousHeadingInState, row.skippedLevel, row.states]), [["h3 Vraag drie", "h1 Welkom", "h1 -> h3", ["component-faq"]]]);
  assert.deepEqual(heads.candidates.boldLeads.map((row) => [row.boldText, row.kind, row.states]), [["Grofvuil", "hele alinea is vet", ["component-faq"]]], "the rows read as on the pages");
  const marks = (landmarks(run, "1.3.1") as { inStates: { variants: unknown[]; statesWithoutLandmarks: string[] } }).inStates;
  assert.deepEqual([marks.variants, marks.statesWithoutLandmarks], [[], ["component-video"]], "a state without landmarks, such as a modal dialog, is no variant");
  assert.deepEqual((tables(run, "1.3.1") as { inStates: { tables: { caption: string; headerCells: number }[] } }).inStates.tables.map((row) => [row.caption, row.headerCells]), [["Tarieven", 0]]);
  assert.deepEqual((language(run, "3.1.2") as { elementsWithOwnLanguageInStates: { elementsWithOwnLanguage: { lang: string; text: string }[] } }).elementsWithOwnLanguageInStates.elementsWithOwnLanguage.map((row) => [row.lang, row.text]), [["en", "Bulky waste"]]);
  const keys = keyShortcuts(run, "2.1.4") as { embeddedPlayers: { inStates: { rows: { player: string; singleKeyShortcuts: string; states: string[] }[] } }; keyListenersInStates: { rows: { event: string; target: string }[] } };
  assert.deepEqual(keys.embeddedPlayers.inStates.rows.map((row) => [row.player, row.singleKeyShortcuts, row.states]), [["YouTube", "aan", ["component-video"]]]);
  assert.deepEqual(keys.keyListenersInStates.rows.map((row) => [row.event, row.target]), [["keydown", "document"]]);
  const moves = (pointer(run, "2.5.1") as { inStates: { moveListeners: { event: string; target: string; states: string[] }[]; gestureListeners: unknown[] } }).inStates;
  assert.deepEqual(moves.moveListeners.map((row) => [row.event, row.target, row.states]), [["pointermove", "div", ["component-faq"]]], "the click listener the page already had is not repeated");
});

test("without a site model, or in an older run without facts in the states, each section says so", () => {
  const home = page("P1", "https://site.nl/", {});
  const without = { ...runWith([home], [], {}), siteModel: null } as unknown as RunData;
  assert.match((controls(without, "4.1.2") as { inStates: { note: string } }).inStates.note, /geen sitemodel/);
  const older = runWith([home], [state("component-menu")], { "component-menu": {} });
  for (const section of [(controls(older, "4.1.2") as { inStates: unknown }).inStates, (headings(older, "1.3.1") as { inStates: unknown }).inStates, (keyboard(older, "2.1.1") as { states: { notReachedByTab: unknown } }).states.notReachedByTab]) {
    assert.deepEqual((section as { examined: boolean }).examined, false);
    assert.match((section as { note: string }).note, /oudere run/);
  }
});

test("behind an open dialog the page loses role and name in the tree, and is still the page's own", () => {
  const home = page("P1", "https://site.nl/", {
    controls: [button("#zoek", "Zoeken"), field("#q", "Zoekterm", { region: "header" })],
    landmarks: [element("header", "#kop", { ax: ax("banner", "") }), element("main", "#hoofd", { ax: ax("main", "") })],
  });
  // The browser marks the page behind the dialog as hidden: role none, no name.
  const hidden = { ignored: true, role: "none", name: null, description: null, properties: {} };
  const run = runWith([home], [state("component-dialoog")], {
    "component-dialoog": {
      facts: facts({
        controls: [button("#top > div:nth-of-type(2) #zoek", "Zoeken", { ax: hidden }), field("#top > div:nth-of-type(2) #q", "Zoekterm", { region: "header", ax: hidden }), button("#dialoog > button", "Sluiten")],
        landmarks: [element("header", "#kop", { ax: hidden }), element("main", "#hoofd", { ax: hidden }), element("div", "#dialoog", { ax: ax("dialog", "Inloggen") })],
      }),
    },
  });
  const found = (controls(run, "4.1.2") as { inStates: { controlsOnlyInStates: number; rows: { flags: string[] }[]; others: string[] } }).inStates;
  assert.equal(found.controlsOnlyInStates, 1, "the page's own controls, hidden from the tree behind the dialog, are no rows");
  assert.deepEqual(found.others, ['button "Sluiten" [component-dialoog]']);
  assert.deepEqual((forms(run, "1.3.5") as { inStates: { fields: unknown[] } }).inStates.fields, []);
  const variants = (landmarks(run, "1.3.1") as { inStates: { variants: { landmarks: string[] }[] } }).inStates.variants;
  assert.deepEqual(variants.map((row) => row.landmarks), [['dialog "Inloggen"']], "hidden landmarks are left out of the set");
});

test("equal elements are counted: a dialog with a second close button adds one, a banner that shifts nameless buttons adds none", () => {
  const cross = (path: string) => button(path, "", { ax: ax("button", "", { focusable: true }) });
  const home = page("P1", "https://site.nl/", { controls: [button("#a > button", "Sluiten"), cross("#kop > div:nth-of-type(1) > button")] });
  const run = runWith([home], [state("component-dialoog"), state("blocker-banner")], {
    "component-dialoog": { facts: facts({ controls: [button("#a > button", "Sluiten"), button("#dialoog > button", "Sluiten"), cross("#kop > div:nth-of-type(1) > button")] }) },
    // The banner is inserted before the header: the nameless button keeps its parent, only its sibling count moves.
    "blocker-banner": { facts: facts({ controls: [button("#a > button", "Sluiten"), cross("#kop > div:nth-of-type(2) > button")] }) },
  });
  const found = (controls(run, "4.1.2") as { inStates: { others: string[]; rows: unknown[] } }).inStates;
  assert.deepEqual(found.others, ['button "Sluiten" [component-dialoog]']);
  assert.deepEqual(found.rows, [], "the shifted nameless button is the page's own");
});

test("a state in a narrow window is also compared with the narrow window of its page, and a carousel slide hidden on the page says so", () => {
  const menu = button("#menuknop", "Menu");
  const slide = link("#dia-2 > a", "Tweede bericht", "https://site.nl/2");
  const home = page("P1", "https://site.nl/", { links: [{ ...slide, visible: false }] });
  (home as unknown as { narrow: unknown }).narrow = { links: [], controls: [menu] };
  const run = runWith([home], [state("component-menu-smal", "https://site.nl/", { viewport: { width: 360, height: 800 } })], {
    "component-menu-smal": { facts: facts({ controls: [menu], links: [slide] }) },
  });
  assert.equal((controls(run, "4.1.2") as { inStates: { controlsOnlyInStates: number } }).inStates.controlsOnlyInStates, 0, "the menu button is on the page at 360 wide already");
  const flagged = (links(run, "2.4.4") as { inStates: { unflagged: string[]; linksOnlyInStates: number } }).inStates;
  assert.equal(flagged.linksOnlyInStates, 1);
  const row = (keyboard(run, "2.1.1") as { states: { notReachedByTab: { notExamined: { state: string }[] } } }).states.notReachedByTab;
  assert.equal(row.notExamined.length, 1, "without walks the state is not examined");
  const field_ = (forms(runWith([page("P1", "https://site.nl/", { controls: [field("#f", "Naam", { visible: false })] })], [state("component-stap")], { "component-stap": { facts: facts({ controls: [field("#f", "Naam")] }) } }), "1.3.5") as { inStates: { fields: { hiddenOnPage?: boolean }[] } }).inStates.fields;
  assert.deepEqual(field_.map((entry) => entry.hiddenOnPage), [true], "a field the page had hidden, on screen in the state");
});

test("a nameless element is not taken as unreached when the walk back started elsewhere", () => {
  const home = page("P1", "https://site.nl/", {});
  const stop = (path: string, text: string) => element("button", path, { text, index: 0, inViewport: true, focusPixelShare: 0.1, coveredBy: null, outline: "auto" });
  const icon = button("#dialoog > button:nth-of-type(1)", "", { ax: ax("button", "Sluiten", { focusable: true }) });
  const run = runWith([home], [state("component-dialoog")], {
    "component-dialoog": {
      facts: facts({ controls: [icon, button("#dialoog > button:nth-of-type(2)", "Verstuur")] }),
      tabwalk: { outcome: "completed", completedBy: "left-document", stopCount: 0, stops: [], initialFocus: stop("#dialoog > button:nth-of-type(2)", "Verstuur") },
      focusCovered: { walks: [{ key: "Shift+Tab", from: "#elders", outcome: "completed", stops: [] }] },
    },
  });
  const found = (keyboard(run, "2.1.1") as { states: { rows: { state: string; notReachedByTab?: number | null }[]; notReachedByTab: { rows: unknown[]; notExamined: { reasonNl: string; elements: number }[] } } }).states;
  assert.deepEqual(found.notReachedByTab.rows, []);
  assert.deepEqual(found.notReachedByTab.notExamined.map((row) => row.elements), [1]);
  assert.match(found.notReachedByTab.notExamined[0]!.reasonNl, /niet vanaf dezelfde plek/);
  assert.equal(found.rows[0]!.notReachedByTab, null, "not known: the one missed element could not be found back");
});

test("a criterion whose procedure does not read a state section does not get it", () => {
  const run = runWith([page("P1", "https://site.nl/", {})], [state("component-menu")], { "component-menu": { facts: facts({ controls: [button("#x", "X")] }) } });
  assert.equal((controls(run, "1.4.13") as { inStates?: unknown }).inStates, undefined);
  assert.notEqual((controls(run, "4.1.2") as { inStates?: unknown }).inStates, undefined);
  assert.equal((keyboard(run, "2.4.7") as { states: { notReachedByTab?: unknown } }).states.notReachedByTab, undefined);
});

test("a field of a later step with the same label as a field of the first step is still its own field", () => {
  const home = field("#straat", "Straat en huisnummer", { name: "straat", autocomplete: "address-line1" });
  const billing = field("#factuurstraat", "Straat en huisnummer", { name: "factuurstraat" });
  const form = page("P1", "https://site.nl/vergunning", { controls: [home, { ...billing, visible: false }] });
  const run = runWith([form], [state("process-vergunning", "https://site.nl/vergunning")], {
    "process-vergunning": { facts: facts({ controls: [{ ...home, visible: false }, billing] }) },
  });
  const rows = (controls(run, "1.3.5") as { inStates: { rows: { where: string; flags: string[]; hiddenOnPage?: boolean }[] } }).inStates.rows;
  assert.deepEqual(rows.map((row) => [row.where, row.flags, row.hiddenOnPage]), [["#factuurstraat", ["persoonsgegeven zonder autocomplete"], true]]);
});

test("of four equal links on the page and five in the state, one is new and it was not hidden on the page", () => {
  const more = (path: string) => link(path, "Lees meer", "https://site.nl/meer");
  const ids = ["#ka", "#kb", "#kc", "#kd", "#ke"];
  const home = page("P1", "https://site.nl/", { links: ids.slice(0, 4).map((id) => more(`${id} > a`)) });
  const run = runWith([home], [state("component-lijst")], { "component-lijst": { facts: facts({ links: ids.map((id) => more(`${id} > a`)) }) } });
  const found = (links(run, "2.4.4") as { inStates: { linksOnlyInStates: number; flagged: { hiddenOnPage?: boolean; where: string }[] } }).inStates;
  assert.equal(found.linksOnlyInStates, 1);
  assert.deepEqual(found.flagged.map((row) => [row.where, row.hiddenOnPage]), [["#ke > a", undefined]], "the fifth is new on the page too");
});

test("a step that swaps a field into the same container with the same label is a new field", () => {
  const step1 = field("#stap > input", "Straat en huisnummer", { name: "straat", autocomplete: "address-line1" });
  const step2 = field("#stap > input", "Straat en huisnummer", { name: "factuurstraat" });
  const run = runWith([page("P1", "https://site.nl/aanvraag", { controls: [step1] })], [state("process-aanvraag", "https://site.nl/aanvraag")], {
    "process-aanvraag": { facts: facts({ controls: [step2] }) },
  });
  const rows = (controls(run, "1.3.5") as { inStates: { rows: { flags: string[] }[] } }).inStates.rows;
  assert.deepEqual(rows.map((row) => row.flags), [["persoonsgegeven zonder autocomplete"]]);
});

test("a region that only takes focus from a skip link needs no name or role of a control, a nameless widget with tabindex=-1 does", () => {
  const plain = (tag: string, path: string, role: string) => element(tag, path, { text: "", type: null, autocomplete: null, required: false, placeholder: null, disabled: false, labelText: null, inForm: false, tabindex: "-1", ax: ax(role, "", { focusable: true }) });
  const skip = link("#top > a", "Naar de inhoud", "https://site.nl/#doel");
  const run = runWith([page("P1", "https://site.nl/", {
    links: [skip],
    controls: [
      plain("main", "#inhoud", "main"),
      // The target of the skip link above: no role, but a link points at its id.
      plain("div", "#doel", "generic"),
      // A nameless button made of a div, and a toolbar with a roving tabindex: controls without a name.
      plain("div", "#knop", "button"),
      plain("div", "#balk > div:nth-of-type(2)", "generic"),
      plain("div", "#menu > div:nth-of-type(3)", "menuitem"),
    ],
  })], [], {});
  const found = controls(run, "4.1.2") as { flagged: unknown[]; rows: { role: string | null; flags: string[] }[] };
  const shown = (rows: unknown[][]) => rows.map((row) => JSON.stringify(row)).sort();
  assert.deepEqual(
    shown(found.rows.map((row) => [row.role, row.flags])),
    shown([
      ["main", []],
      ["generic", []],
      ["button", ["geen toegankelijke naam"]],
      ["generic", ["geen toegankelijke naam", "geen rol"]],
      ["menuitem", ["geen toegankelijke naam"]],
    ]),
  );
  assert.equal(found.flagged.length, 3);
});

test("the comparison with the page is described once per dossier, and only for a criterion that reads a state section", () => {
  assert.equal(readsAnyStateSection("4.1.2", ["controls", "links"]), true);
  assert.equal(readsAnyStateSection("1.4.13", ["controls", "hover"]), false);
  const run = runWith([page("P1", "https://site.nl/", {})], [state("component-menu")], { "component-menu": { facts: facts({ controls: [button("#x", "X")] }) } });
  const method = (controls(run, "4.1.2") as { inStates: { method: string } }).inStates.method;
  assert.ok(!method.includes(STATES_COMPARED_NL.slice(0, 60)), "the section points to the dossier instead of repeating it");
  assert.match(method, /inStatesMethod/);
});

test("after a walk that went round, an element without text that only a second opening could have reached is not examined", () => {
  const stop = (path: string, text: string) => element("button", path, { text, index: 0, inViewport: true, focusPixelShare: 0.1, coveredBy: null, outline: "auto" });
  const icon = button("#dialoog > button:nth-of-type(1)", "", { ax: ax("button", "Sluiten", { focusable: true }) });
  const run = runWith([page("P1", "https://site.nl/", {})], [state("component-dialoog")], {
    "component-dialoog": {
      facts: facts({ controls: [icon, button("#dialoog > button:nth-of-type(2)", "Verstuur"), button("#dialoog > button:nth-of-type(3)", "Annuleren")] }),
      tabwalk: { outcome: "completed", completedBy: "back-at-first-stop", stopCount: 1, stops: [stop("#dialoog > button:nth-of-type(2)", "Verstuur")], initialFocus: stop("#dialoog > button:nth-of-type(2)", "Verstuur") },
      focusCovered: { walks: [{ key: "Shift+Tab", from: "#elders", outcome: "completed", stops: [] }] },
    },
  });
  const found = (keyboard(run, "2.1.1") as { states: { rows: { notReachedByTab?: number | null; notReachedAtLeast?: number }[]; notReachedByTab: { rows: { name: string }[]; notExamined: { reasonNl: string; elements: number }[] } } }).states;
  assert.deepEqual(found.notReachedByTab.rows.map((row) => row.name), ["Annuleren"], "an element with text is not reached");
  assert.deepEqual(found.notReachedByTab.notExamined.map((row) => row.elements), [1]);
  assert.match(found.notReachedByTab.notExamined[0]!.reasonNl, /andere plek/);
  assert.deepEqual([found.rows[0]!.notReachedByTab, found.rows[0]!.notReachedAtLeast], [null, 1]);
});
