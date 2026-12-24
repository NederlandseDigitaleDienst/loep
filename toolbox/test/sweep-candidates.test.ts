import assert from "node:assert/strict";
import { test } from "node:test";
import type { ColourOnlyGroup, ColourOnlyReport } from "../src/instruments/colouronly.ts";
import type { AppearedText, DialogState, PageData, RunData } from "../src/lib/rundata.ts";
import { sweepCandidates } from "../src/lib/sweep-candidates.ts";

/**
 * What code measured as a likely defect for one criterion goes to its judge as a candidate, so it gets a ruling of
 * its own instead of waiting in the dossier to be noticed. In two runs on the test site the chat's welcome message
 * stood in the 4.1.3 dossier (`dialogs`, announced false) and in no verdict, and the colour-only bin icons stood in
 * the 1.4.1 dossier and were set aside in one sweeping observation.
 */

const text = (value: string, where: string, extra: Partial<AppearedText> = {}): AppearedText => ({ text: value, where, region: null, statusRegion: null, announced: false, ...extra });

const dialog = (trigger: string, kind: string, texts: AppearedText[], extra: Partial<DialogState> = {}): DialogState =>
  ({
    page: "P01",
    viewport: "1280x800",
    trigger,
    triggerWhere: `button.${trigger}`,
    opened: true,
    activatedBy: "Enter",
    kind,
    dialogName: null,
    focusMovedInto: null,
    screenshot: `states/${trigger}.png`,
    appeared: { texts, moreTexts: 0, elsewhere: 0, disappeared: 0, focusAfter: "#chat-invoer", transient: false, closesAgain: null },
    ...extra,
  }) as unknown as DialogState;

/** The chat as the sweep of a later run records it: the panel stood hidden in the page, the welcome message was added after the press. */
const chat = dialog("Chat met ons", "uitklapper", [
  text("Chat met de gemeente", "#chatvenster > h2"),
  text("Gemeente:", "#chatvenster > div:nth-of-type(2) > p > strong", { added: true }),
  text("Welkom bij de chat van de gemeente. Waarmee kunnen wij u helpen?", "#chatvenster > div:nth-of-type(2) > p", { added: true }),
  text("Uw bericht", "#chatvenster > form > label", { region: "form" }),
]);

const runWith = (dialogs: DialogState[], extra: Partial<RunData> = {}): RunData =>
  ({ pages: [{ label: "P01", item: { url: "http://site.test/" } } as unknown as PageData], states: { dialogs }, siteStates: { states: [] }, ...extra }) as unknown as RunData;

test("4.1.3: a message the page added to a panel it opened, outside a status region and without focus, is a candidate", () => {
  const candidates = sweepCandidates(runWith([chat]));
  assert.equal(candidates.length, 1, JSON.stringify(candidates));
  const candidate = candidates[0]!;
  assert.equal(candidate.id, "S-M01");
  assert.equal(candidate.criterion, "4.1.3");
  assert.equal(candidate.page, "P01");
  assert.equal(candidate.support, "gemeten");
  assert.match(candidate.where, /^"Welkom bij de chat van de gemeente\. .*" in #chatvenster > div:nth-of-type\(2\) > p, na de knop "Chat met ons"$/);
  assert.match(candidate.noteNl, /nieuw in de pagina, buiten een voorleesgebied/);
  assert.deepEqual(candidate.evidence, ["states/Chat met ons.png"]);
});

test("4.1.3: what an expander shows of its own, a panel built whole on opening, a told message and focus on the message are no candidates", () => {
  const answer = dialog("Hoe geef ik een verhuizing door?", "uitklapper", [text("U geeft uw verhuizing door binnen vier weken.", "#antwoord-1 > p", { region: "main" })]);
  const builtWhole = dialog("Meer", "uitklapper", [text("Titel", "#paneel > h2", { added: true }), text("Uitleg die met het paneel kwam.", "#paneel > p", { added: true })]);
  const told = dialog("Chat", "uitklapper", [text("Chat", "#chat > h2"), text("Welkom", "#chat > div", { added: true, statusRegion: "role=log aria-live=polite", announced: true })]);
  const focused = dialog("Toon", "uitklapper", [text("Kop", "#vak > h2"), text("Bericht", "#vak > p", { added: true })], { appeared: { texts: [text("Kop", "#vak > h2"), text("Bericht", "#vak > p", { added: true })], moreTexts: 0, elsewhere: 0, disappeared: 0, focusAfter: "#vak > p", transient: false, closesAgain: null } });
  const refused = dialog("Stuur", "tekst verschenen", [text("Er ging iets mis.", "#fout")], { requestBlocked: true });
  // A menu a script fills on opening, with a button that changes its own label: the label stood already, the menu did not.
  const menu = dialog("Menu", "uitklapper", [text("Sluit menu", "button.Menu"), text("Afval en milieu in de gemeente", "#menu > ul > li > a", { added: true })]);
  assert.deepEqual(sweepCandidates(runWith([answer, builtWhole, told, focused, refused, menu])), []);
});

test("4.1.3: text that alone appeared after a button is a candidate, once for two buttons that show the same message", () => {
  const thanks = (trigger: string): DialogState => dialog(trigger, "tekst verschenen", [text("Bedankt voor uw reactie.", "#hoofddeel > div:nth-of-type(4) > p:nth-of-type(2)", { region: "main" })], { page: "P18" });
  const candidates = sweepCandidates(runWith([thanks("Ja"), thanks("Nee")]));
  assert.equal(candidates.length, 1, JSON.stringify(candidates));
  assert.equal(candidates[0]!.page, "P18");
  assert.match(candidates[0]!.where, /na de knop "Ja" of "Nee"$/);
  assert.match(candidates[0]!.noteNl, /een melding is of inhoud/);
});

const group = (selector: string, members: [string, string][], ratio: number): ColourOnlyGroup => ({
  selector,
  kind: "part",
  by: "ink",
  members: members.map(([text, colour], index) => ({ text, colour, where: `${selector}:nth-of-type(${index + 1})` })) as ColourOnlyGroup["members"],
  closest: [members[0]![0], members[1]![0]],
  ratio,
  lowest: { vision: "normal", ratio },
  below: ratio < 3,
  pairs: 1,
  inGroup: members.length,
  coloursInGroup: members.length,
});

const report = (groups: ColourOnlyGroup[]): ColourOnlyReport => ({ groupsCompared: groups.length, groupsMeasured: groups.length, groups, skipped: { decorative: 0, alternating: 0, notInView: 0, overLimit: 0, unshaped: 0, photos: 0 } });

test("1.4.1: each colour-only row of the dossier is a candidate on the page of the state it was seen in, numbered apart from the 4.1.3 candidates", () => {
  const bins = group(
    "ul.afvalwijzer-resultaten > li > img.afval-bak",
    [
      ["Batterijen", "#c4161c"],
      ["Glazen potten", "#2e7d32"],
      ["Snoeiafval", "#3c8a2e"],
    ],
    1.1,
  );
  const run = runWith([chat], {
    pages: [{ label: "P01", item: { url: "http://site.test/" } } as unknown as PageData, { label: "P02", item: { url: "http://site.test/afval.html" }, dir: "pages/afval" } as unknown as PageData],
    siteStates: { states: [{ id: "component-afvalzoeker", kind: "component", reached: true, url: "http://site.test/afval.html", files: { screenshotFullPage: "site-states/component-afvalzoeker/screenshot-full.png" } }] } as unknown as RunData["siteStates"],
    stateEvidence: { "component-afvalzoeker": { colourOnly: report([bins]) } } as unknown as RunData["stateEvidence"],
  });
  const candidates = sweepCandidates(run);
  assert.deepEqual(
    candidates.map((candidate) => [candidate.id, candidate.criterion, candidate.page]),
    [
      ["S-M01", "4.1.3", "P01"],
      ["S-C01", "1.4.1", "P02"],
    ],
  );
  const colour = candidates[1]!;
  assert.match(colour.where, /^ul\.afvalwijzer-resultaten > li > img\.afval-bak \("Batterijen", "Glazen potten", "Snoeiafval"\), in component-afvalzoeker$/);
  assert.match(colour.noteNl, /alleen in kleur \(het dichtste paar 1,1 op 1\)/);
  assert.deepEqual(colour.evidence, ["site-states/component-afvalzoeker/screenshot-full.png"]);
});

const binsRun = (url: string, dialogs: DialogState[] = []): RunData => {
  const bins = group(
    "ul.afvalwijzer-resultaten > li > img.afval-bak",
    [
      ["Batterijen", "#c4161c"],
      ["Glazen potten", "#2e7d32"],
    ],
    1.1,
  );
  return runWith(dialogs, {
    pages: [{ label: "P02", item: { url: "http://site.test/afval.html" }, dir: "pages/afval" } as unknown as PageData],
    siteStates: { states: [{ id: "component-afvalzoeker", kind: "component", reached: true, url, files: {} }] } as unknown as RunData["siteStates"],
    stateEvidence: { "component-afvalzoeker": { colourOnly: report([bins]) } } as unknown as RunData["stateEvidence"],
  });
};

test("1.4.1: a state opened on an address with a query or a fragment still finds its page in the sample", () => {
  for (const url of ["http://site.test/afval.html?wijk=noord", "http://site.test/afval.html#zoeker", "http://site.test/afval.html/"]) {
    assert.deepEqual(
      sweepCandidates(binsRun(url)).map((candidate) => [candidate.id, candidate.page]),
      [["S-C01", "P02"]],
      url,
    );
  }
});

test("the numbers of one source stay when another source finds more or fewer", () => {
  const without = sweepCandidates(binsRun("http://site.test/afval.html"));
  const withChat = sweepCandidates(binsRun("http://site.test/afval.html", [chat, dialog("Ja", "tekst verschenen", [text("Bedankt.", "#dank")])]));
  const colour = (list: { id: string; criterion: string }[]): string[] => list.filter((candidate) => candidate.criterion === "1.4.1").map((candidate) => candidate.id);
  assert.deepEqual(colour(without), ["S-C01"]);
  assert.deepEqual(colour(withChat), ["S-C01"]);
  assert.deepEqual(
    withChat.filter((candidate) => candidate.criterion === "4.1.3").map((candidate) => candidate.id),
    ["S-M01", "S-M02"],
  );
});

test("4.1.3: a message after sending is a candidate on its page, also when the state was opened on the address with a fragment", () => {
  const message = { text: "Bedankt, wij hebben uw vraag ontvangen.", role: "status", ariaLive: null, where: "#bevestiging", before: "verborgen" as const, hiddenBefore: "hidden op het gebied", textBefore: null, focusInside: false };
  const run = {
    pages: [{ label: "P03", item: { url: "http://site.test/contact.html" } } as unknown as PageData],
    states: { dialogs: [] },
    siteStates: { states: [{ id: "process-contact", kind: "process", reached: true, url: "http://site.test/contact.html#formulier", files: { timeLimitsAfterSubmit: "site-states/process-contact/after-submit.json" } }] },
    stateEvidence: { "process-contact": { timeLimitsAfterSubmit: { submitted: true, navigated: false, submitControl: "Verstuur", messages: { messages: [message], textOutsideRegions: [], focusAfter: null } } } },
  } as unknown as RunData;
  const [candidate, ...rest] = sweepCandidates(run);
  assert.equal(rest.length, 0);
  assert.equal(candidate?.id, "S-K01");
  assert.equal(candidate?.page, "P03");
  assert.match(candidate?.where ?? "", /in toestand process-contact \(Verstuur\)/);
});

type Group = { path: string[]; role: string; name: string; ignored: boolean };
const legendGroup = (name: string, extra: Partial<Group> = {}): Group => ({ path: ["#formulier > fieldset"], role: "group", name, ignored: false, ...extra });

/** Radio buttons of one set, as `collectFacts` records them. Without `groups` as in a run from before the groups were recorded. */
const radios = (labels: string[], groups: Group[] | undefined, extra: { set?: number; name?: string | null; at?: string; visible?: boolean } = {}) =>
  labels.map((label, index) => ({
    tag: "input",
    type: "radio",
    name: extra.name === undefined ? "onderwerp" : extra.name,
    labelText: label,
    visible: extra.visible ?? true,
    region: "form",
    path: [`${extra.at ?? "#formulier"} > label:nth-of-type(${index + 1}) > input`],
    ...(groups ? { choice: { set: extra.set ?? 0, groups } } : {}),
  }));

/** A run with these controls per page (P01, P02, ...) and per state, each state opened on the first page. */
const radioRun = (pages: object[][], states: Record<string, object[]> = {}): RunData =>
  runWith([], {
    pages: pages.map((controls, index) => ({ label: `P0${index + 1}`, dir: `pages/p${index + 1}`, item: { url: `http://site.test/${index + 1}` }, facts: { controls } }) as unknown as PageData),
    siteStates: { states: Object.keys(states).map((id) => ({ id, kind: "process", reached: true, url: "http://site.test/1", files: { screenshot: `site-states/${id}/screenshot.png` } })) } as unknown as RunData["siteStates"],
    stateEvidence: Object.fromEntries(Object.entries(states).map(([id, controls]) => [id, { facts: { controls } }])) as unknown as RunData["stateEvidence"],
  });

const SUBJECTS = ["Vraag", "Melding", "Klacht"];

test("1.3.1: radio buttons of one choice without a group with a name are one candidate", () => {
  for (const groups of [[], [legendGroup("")]]) {
    const [candidate, ...rest] = sweepCandidates(radioRun([radios(SUBJECTS, groups)]));
    assert.equal(rest.length, 0);
    assert.deepEqual([candidate?.id, candidate?.criterion, candidate?.page, candidate?.evidence], ["S-G01", "1.3.1", "P01", ["pages/p1/screenshot-light.png"]]);
    assert.equal(candidate?.where, '3 keuzerondjes ("Vraag", "Melding", "Klacht") vanaf #formulier > label:nth-of-type(1) > input, op P01');
    assert.match(candidate?.noteNl ?? "", groups.length > 0 ? /heeft geen naam/ : /geen groep omheen/);
  }
});

test("1.3.1: no candidate with a named group around all options, for a single or hidden radio button, or in an older run", () => {
  const none = (controls: object[], message: string): void => assert.deepEqual(sweepCandidates(radioRun([controls])), [], message);
  none(radios(SUBJECTS, [legendGroup("Waar gaat uw bericht over?")]), "a legend or aria-labelledby");
  none(radios(SUBJECTS, [legendGroup("", { role: "radiogroup", path: ["#groep"] }), legendGroup("Waar gaat uw bericht over?")]), "a named fieldset around a radiogroup without a name");
  none(radios(["Vraag"], []), "one radio button");
  none(radios(SUBJECTS, [], { visible: false }), "not on screen");
  none(radios(SUBJECTS, [legendGroup("", { ignored: true })]), "behind an open dialog the tree has no name for any group");
  none(radios(SUBJECTS, undefined), "a run from before the groups were recorded");
});

test("1.3.1: a group around each single option does not name the choice", () => {
  const options = SUBJECTS.flatMap((label, index) => radios([label], [legendGroup(label, { path: [`#optie-${index}`] })], { at: `#optie-${index}` }));
  assert.equal(sweepCandidates(radioRun([options])).length, 1);
});

test("1.3.1: the same choice on more pages and in states is one candidate; two alike on one page stay two", () => {
  const many = sweepCandidates(radioRun(Array.from({ length: 9 }, () => radios(SUBJECTS, [])), { "process-stap": radios(SUBJECTS, []) }));
  assert.equal(many.length, 1);
  assert.match(many[0]!.where, /op P01; ook op P02, P03, P04, P05, P06 en 3 andere plekken$/);
  const twice = radioRun([[...radios(["Ja", "Nee"], [], { set: 0, at: "#een" }), ...radios(["Ja", "Nee"], [], { set: 1, at: "#twee" })]]);
  assert.deepEqual(sweepCandidates(twice).map((candidate) => candidate.id), ["S-G01", "S-G02"]);
});

test("1.3.1: a choice that only a state shows is a candidate on the page of the state", () => {
  const [candidate, ...rest] = sweepCandidates(radioRun([radios(SUBJECTS, [], { visible: false })], { "process-stap": radios(SUBJECTS, []) }));
  assert.equal(rest.length, 0);
  assert.equal(candidate?.page, "P01");
  assert.match(candidate?.where ?? "", /op P01 in toestand process-stap$/);
  assert.deepEqual(candidate?.evidence, ["site-states/process-stap/screenshot.png"]);
  // Two steps with the same answers and no name attribute are two questions.
  const steps = radioRun([[]], { "stap-1": radios(["Ja", "Nee"], [], { name: null, at: "#stap1" }), "stap-2": radios(["Ja", "Nee"], [], { name: null, at: "#stap2" }) });
  assert.equal(sweepCandidates(steps).length, 2);
});
