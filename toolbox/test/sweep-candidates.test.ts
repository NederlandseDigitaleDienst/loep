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

type Group = { path: string[]; role: string; name: string; unknown: boolean };
const legendGroup = (name: string, extra: Partial<Group> = {}): Group => ({ path: ["#formulier > fieldset"], role: "group", name, unknown: false, ...extra });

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
    assert.equal(candidate?.where, '3 keuzerondjes ("Vraag", "Melding", "Klacht"), P01: #formulier > label:nth-of-type(1) > input');
    assert.match(candidate?.noteNl ?? "", groups.length > 0 ? /heeft geen naam/ : /geen groep omheen/);
  }
});

test("1.3.1: no candidate with a named group around only this choice, for a single or hidden radio button, or in an older run", () => {
  const none = (controls: object[], message: string): void => assert.deepEqual(sweepCandidates(radioRun([controls])), [], message);
  none(radios(SUBJECTS, [legendGroup("Waar gaat uw bericht over?")]), "a legend or aria-labelledby");
  none(radios(["Vraag"], []), "one radio button");
  none(radios(SUBJECTS, [], { visible: false }), "not on screen");
  none(radios(SUBJECTS, undefined), "a run from before the groups were recorded");
});

test("1.3.1: a group around each single option does not name the choice", () => {
  const options = SUBJECTS.flatMap((label, index) => radios([label], [legendGroup(label, { path: [`#optie-${index}`] })], { at: `#optie-${index}` }));
  assert.equal(sweepCandidates(radioRun([options])).length, 1);
});

test("1.3.1: a named group around more than one choice, or outside a group without a name, does not name the choice", () => {
  const form = legendGroup("Uw gegevens", { path: ["#gegevens"] });
  const two = (inner: Group[]): object[] => [...radios(["Ja", "Nee"], [...inner, form], { set: 0, at: "#een", name: "a" }), ...radios(["Man", "Vrouw", "Anders"], [form], { set: 1, at: "#twee", name: "b" })];
  const loose = sweepCandidates(radioRun([two([])]));
  assert.equal(loose.length, 2);
  for (const candidate of loose) assert.match(candidate.noteNl, /om meer dan één keuze/);
  assert.match(sweepCandidates(radioRun([two([legendGroup("")])]))[0]!.noteNl, /heeft geen naam/);
  assert.equal(sweepCandidates(radioRun([two([legendGroup("Akkoord?")])])).length, 1, "only the choice without a group of its own");
  const hidden = [...radios(["Ja", "Nee"], [form], { set: 0 }), ...radios(["Man", "Vrouw"], [form], { set: 1, visible: false })];
  assert.equal(sweepCandidates(radioRun([hidden])).length, 1, "a second question that is not on screen counts in the group");
});

test("1.3.1: the candidate names every group around the choice, as one further out can name the question", () => {
  const question = legendGroup("Akkoord?", { path: ["#vraag"] });
  const note = (controls: object[]): string => sweepCandidates(radioRun([controls]))[0]!.noteNl;
  assert.match(note(radios(["Ja", "Nee"], [legendGroup("", { path: ["#binnen"] }), question, legendGroup("Uw gegevens", { path: ["#deel"] })])), /geen naam\. Namen van groepen eromheen, van binnen naar buiten: "Akkoord\?", "Uw gegevens"\. Ga na/);
  const followUp = legendGroup("Waarom?", { path: ["#vervolg"] });
  const nested = sweepCandidates(radioRun([[...radios(["Ja", "Nee"], [question], { set: 0 }), ...radios(["Te duur", "Te ver"], [followUp, question], { set: 1, at: "#vervolg" })]]));
  assert.deepEqual(nested.map((candidate) => /"Akkoord\?"/.test(candidate.noteNl)), [true], "the question around its follow-up; the follow-up has a group of its own");
});

test("1.3.1: choices with the same answers are one candidate that names every place, whatever their name attribute", () => {
  const block = (index: number): object[] => radios(["Ja", "Nee"], [], { name: `feedback-${index}` });
  const [blocks, ...more] = sweepCandidates(radioRun(Array.from({ length: 9 }, (_, index) => block(index)), { "component-menu": block(0) }));
  assert.equal(more.length, 0);
  assert.match(blocks!.where, /P01: .*, en op 8 andere plekken \(zie places\)$/);
  assert.deepEqual(blocks!.places?.map((place) => place.slice(0, 4)), Array.from({ length: 9 }, (_, index) => `P0${index + 1}:`), "a state that shows what its page has is no place of its own");
  const matrix = sweepCandidates(radioRun([Array.from({ length: 20 }, (_, row) => radios(["Eens", "Oneens"], [], { set: row, name: `rij-${row}`, at: `#rij-${row}` })).flat()]));
  assert.equal(matrix.length, 1);
  assert.equal(matrix[0]!.places?.length, 20);
});

test("1.3.1: a choice that only a state shows is named with the page and the state, also when a later step asks another question in the same place", () => {
  const [candidate, ...rest] = sweepCandidates(radioRun([radios(SUBJECTS, [], { visible: false })], { "process-stap": radios(SUBJECTS, []) }));
  assert.equal(rest.length, 0);
  assert.equal(candidate?.page, "P01");
  assert.match(candidate?.where ?? "", /, P01 in toestand process-stap: #formulier/);
  assert.deepEqual(candidate?.evidence, ["site-states/process-stap/screenshot.png"]);
  // Also with the same name attribute: only its own page can say that a state shows nothing new.
  const steps = sweepCandidates(radioRun([[]], { "stap-1": radios(["Ja", "Nee"], []), "stap-2": radios(["Ja", "Nee"], []) }));
  assert.deepEqual(steps.map((step) => step.places?.map((place) => place.split(":")[0])), [["P01 in toestand stap-1", "P01 in toestand stap-2"]]);
});

test("1.3.1: a group the accessibility tree did not give reaches the judge as unknown, unless the page has the choice with a known group", () => {
  const unknown = radios(SUBJECTS, [legendGroup("", { unknown: true })]);
  const [candidate, ...rest] = sweepCandidates(radioRun([unknown]));
  assert.equal(rest.length, 0);
  assert.match(candidate?.noteNl ?? "", /niet vast te stellen/);
  assert.equal(candidate?.support, "afgeleid");
  assert.deepEqual(sweepCandidates(radioRun([radios(SUBJECTS, [legendGroup("Waar gaat uw bericht over?")])], { "component-dialoog": unknown })), [], "the page behind an open dialog");
});

test("4.1.2: a button that shows and hides something without another state is one candidate, wherever it stands", () => {
  const silent = (trigger: string, extra: Partial<DialogState> = {}, closesAgain: boolean | null = true): DialogState => {
    const made = dialog(trigger, "uitklapper", [text("Het voorbeeld van de brief.", "#uitleg > p", { region: "main" })], { stateChanged: false, ...extra } as Partial<DialogState>);
    return { ...made, appeared: { ...(made.appeared as object), closesAgain } } as unknown as DialogState;
  };
  const found = (dialogs: DialogState[]) => sweepCandidates(runWith(dialogs)).filter((candidate) => candidate.criterion === "4.1.2");
  const [first, ...rest] = found([silent("Voorbeeld"), silent("Voorbeeld", { page: "P02" })]);
  assert.equal(rest.length, 0);
  assert.equal(first!.id, "S-T01");
  assert.equal(first!.support, "gemeten");
  assert.equal(first!.where, 'de knop "Voorbeeld" (button.Voorbeeld)');
  assert.deepEqual(first!.places, ["P01: button.Voorbeeld", "P02: button.Voorbeeld"]);
  // It reports its state, it does not hide what it showed, or it opened a dialog: nothing for this measurement.
  assert.deepEqual(found([silent("Meldt", { stateChanged: true } as Partial<DialogState>), silent("Blijft open", {}, false), silent("Niet gemeten", {}, null), silent("Venster", { kind: "dialoog" } as Partial<DialogState>)]), []);
});

test("1.3.1: paragraphs that are bold as a whole in what a button revealed are one candidate per part", () => {
  const revealed = (page: string, boldOnly: string[], extra: Partial<DialogState> = {}): DialogState => ({ page, trigger: "Wanneer?", opened: true, screenshot: "states/vraag.png", revealed: { where: "#antwoord", boldOnly, headings: [], images: [] }, ...extra }) as unknown as DialogState;
  const found = (dialogs: DialogState[]) => sweepCandidates(runWith(dialogs)).filter((candidate) => candidate.criterion === "1.3.1");
  const [first, ...rest] = found([revealed("P01", ["Papier", "Grofvuil"]), revealed("P01", ["Papier", "Grofvuil"], { viewport: "360x740" } as Partial<DialogState>), revealed("P02", ["Papier", "Grofvuil"])]);
  assert.deepEqual(rest, []);
  assert.deepEqual([first!.id, first!.page, first!.where], ["S-U01", "P01", '"Papier", "Grofvuil" in #antwoord, na de knop "Wanneer?"']);
  assert.deepEqual(first!.places, ["P01: #antwoord", "P02: #antwoord"]);
  assert.deepEqual(found([revealed("P01", []), revealed("P01", ["Papier"], { revealed: { notMeasured: true, reasonNl: "wat verscheen, is niet gemeten" } } as unknown as Partial<DialogState>)]), []);
});

test("1.1.1: a picture file a page links to is a candidate at that page, and a pdf or an unread file is not", () => {
  const file = (label: string, kind: string, status = "read", page = "http://site.test/") => ({ label, item: { url: `http://site.test/${label}`, linkedFrom: [{ page: "http://site.test/elders", text: "Tekening" }, { page, text: "Ontwerptekening" }] }, facts: { status, kind, files: { pageImages: [`documents/${label}/page-1.png`] } } });
  const found = (...documents: object[]) => sweepCandidates(runWith([], { documents } as unknown as Partial<RunData>));
  const [candidate, ...rest] = found(file("D01", "pdf"), file("D02", "image"), file("D03", "image", "failed"));
  assert.deepEqual(rest, []);
  assert.deepEqual([candidate!.id, candidate!.criterion, candidate!.page, candidate!.where, candidate!.support], ["S-B01", "1.1.1", "P01", 'het beeldbestand D02, achter de link "Ontwerptekening"', "gemeten"]);
  assert.deepEqual(candidate!.evidence, ["documents/D02/page-1.png"]);
  assert.equal(found(file("D02", "image", "read", "http://site.test/buiten"))[0]!.page, "D02", "no page of the sample links to it");
});

test("4.1.2: fields that look wrong after a submission while the code says nothing are one candidate per form", () => {
  const red = ["border: 1px solid grey -> 2px solid red"];
  const attempt = (input: string, extra: object = {}): object => ({ input, submitted: true, requestBlocked: false, invalidFields: [], styleChangedOnly: [], newVisibleMessages: [], liveRegionMessages: [], screenshot: `states/${input}.png`, ...extra });
  const found = (attempts: object[], form: object = {}) =>
    sweepCandidates({ ...runWith([]), states: { dialogs: [], formErrors: [{ page: "P01", form: "form#contact", attempts, ...form }] } } as unknown as RunData);
  const [candidate, ...rest] = found([
    attempt("leeg verstuurd", { styleChangedOnly: [{ name: "Naam", changes: red }], styleChangedWithText: [{ name: "Postcode", changes: red, newText: ["Vul een postcode in."], linked: false }] }),
    attempt("ongeldige invoer", { styleChangedOnly: [{ name: "Naam", changes: red }] }),
  ]);
  assert.deepEqual(rest, []);
  assert.deepEqual([candidate!.id, candidate!.criterion, candidate!.page, candidate!.support], ["S-F01", "4.1.2", "P01", "gemeten"]);
  assert.equal(candidate!.where, '"Naam", "Postcode" in form#contact, na: leeg verstuurd en ongeldige invoer');
  assert.deepEqual(candidate!.evidence, ["states/leeg verstuurd.png", "states/ongeldige invoer.png"]);
  assert.match(candidate!.noteNl, /een aanwijzing, nog geen gebrek/);

  const withText = (linked: boolean, told: string[] = []) => found([attempt("leeg verstuurd", { styleChangedWithText: [{ name: "Naam", changes: red, newText: ["Vul uw naam in."], linked }], liveRegionMessages: told })]);
  assert.equal(withText(false).length, 1);
  assert.deepEqual(withText(true), [], "the message is linked to the field");
  assert.deepEqual(withText(false, ["Vul uw naam in."]), [], "a live region told the message");
  assert.deepEqual(found([attempt("leeg verstuurd", { styleChangedOnly: [{ name: "Naam", changes: ["height: 40 -> 44"] }] })]), [], "only taller");
  const sending = { styleChangedOnly: [{ name: "Naam", changes: red }], confirmation: { seen: "write", control: "button", heldBack: true } };
  assert.deepEqual(found([attempt("leeg verstuurd", sending)]), [], "the form went out: the page took the input as right");
  assert.deepEqual(found([attempt("leeg verstuurd", { styleChangedOnly: { notMeasured: true, reasonNl: "niet gelezen" } })]), []);
  assert.deepEqual(found([attempt("leeg verstuurd", { styleChangedOnly: undefined })]), [], "an older run");
});

const clickable = (html: string, text: string, path: string, signals = ["click-listener"]): object => ({ tag: /^<(\w+)/.exec(html)![1], html, text, path: [path], signals, tabindex: null, focusable: false, region: "main", box: null });
const pageWith = (label: string, ...clickables: object[]): object => ({ label, dir: `pages/${label}`, item: { url: `http://site.test/${label}` }, tabwalk: { stops: [] }, facts: { clickables } });
const clicked = (...pages: object[]) => sweepCandidates(runWith([], { pages } as unknown as Partial<RunData>));

test("4.1.2: what responds to a click without being a control is one candidate per kind of element", () => {
  const top = clickable('<a class="naar-boven">', "Naar boven", "footer > a", ["click-listener", "a-without-href"]);
  const found = clicked(
    pageWith("P01", top, clickable('<div class="tab actief">', "Papier", "#t1"), clickable('<div class="tab">', "Glas", "#t2")),
    pageWith("P02", top, clickable('<a id="wijzigen">', "Wijzigen", "h2 > a", ["a-without-href"])),
  );
  assert.deepEqual(found.map((candidate) => [candidate.id, candidate.criterion, candidate.page, candidate.where, candidate.locatedOn, candidate.places?.length]), [
    ["S-D01", "4.1.2", "P01", 'a.naar-boven ("Naar boven") op P01, P02', ["P01", "P02"], 2],
    ["S-D02", "4.1.2", "P01", 'div.tab ("Papier", "Glas") op P01', ["P01"], 2],
  ], "a jump target without a handler is none");
  assert.deepEqual(sweepCandidates(runWith([])), [], "an older run without clickables");
});

test("4.1.2: a site full of clickable elements gives a limited number of candidates and leaves no page out", () => {
  const found = clicked(...Array.from({ length: 30 }, (_, index) => pageWith(`P${index}`, clickable(`<div class="soort-${index}">`, "", `#e${index}`))));
  assert.equal(found.length, 12);
  assert.equal(new Set(found.flatMap((candidate) => candidate.locatedOn!)).size, 30);
});
