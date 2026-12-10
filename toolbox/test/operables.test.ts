import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { startFixture } from "../fixtures/serve.ts";
import { installModel } from "../scripts/sweep-check.ts";
import { call } from "../src/browser/call.ts";
import { INPAGE_PATH, launchBrowser, newContext } from "../src/browser/session.ts";
import { pageOperables } from "../src/instruments/operables.ts";
import { MODEL_COVERS_CONTROLS, mergeWidths, modelTouches, uncoveredOperables, type CountedPage, type OperableGroup, type RecipeSteps } from "../src/lib/operables.ts";
import { acceptedGapFor, type SiteModel } from "../src/lib/sitemodel.ts";
import { tempDir } from "./temp-dir.ts";

const group = (kind: OperableGroup["kind"], path: string, text: string, members: string[], more: Partial<OperableGroup> = {}): OperableGroup => ({ key: `${kind} ${path}`, kind, path, region: "main", inMain: true, text, members: members.map((member) => ({ path: member, structural: `html > body > main > ${member.replace("#", "x-")}`, kind: "field" })), ...more });
const step = (target: string, command = "click"): RecipeSteps["steps"][number] => ({ command, args: [], options: {}, target: [target] });

function model(): SiteModel {
  return {
    version: 1,
    baseUrl: "https://site.nl/",
    pageTypes: [
      { id: "start", descriptionNl: "Start", representative: "https://site.nl/", pages: ["https://site.nl/"] },
      { id: "contact", descriptionNl: "Contact", representative: "https://site.nl/contact", pages: ["https://site.nl/contact", "https://site.nl/contact?bedankt=1"] },
    ],
    blockers: [],
    components: [{ id: "tabs", type: "tabs", descriptionNl: "Tabbladen", pageTypes: ["start"], viewport: null, recipe: "component-tabs", postcondition: { kind: "visible", selector: "#paneel" } }],
    processes: [{ id: "contact", descriptionNl: "Contactformulier ingevuld", recipe: "process-contact", postcondition: { kind: "value", selector: "#naam" } }],
    frames: [],
    notesNl: [],
  };
}

const RECIPES: Record<string, RecipeSteps> = {
  "component-tabs": { start: { url: "https://site.nl/" }, steps: [step("#tab-2")] },
  // Starts on the home page and goes on to the contact page: the field is touched there.
  "process-contact": { start: { url: "https://site.nl/" }, steps: [step("#weigeren"), { command: "goto", args: ["/contact"], options: {}, target: null }, step("#naam", "type")] },
};

const HEADER_SEARCH = group("search", "header > form", "Zoek op de site, Zoeken", ["#zoek", "#zoekknop"], { inMain: false, region: "header" });

test("a recipe is read as the elements it operates, each on the page the recipe was on", () => {
  assert.deepEqual(modelTouches(model(), RECIPES).map((touch) => [touch.url, touch.path, touch.declaredTypes]), [
    ["https://site.nl/", "#tab-2", ["start"]],
    ["https://site.nl/", "#weigeren", []],
    ["https://site.nl/contact", "#naam", []],
  ]);
});

test("a form no recipe touches is reported with its place, kind and text; one that is touched is not", () => {
  const counted: CountedPage[] = [
    { pageType: "start", url: "https://site.nl/", groups: [HEADER_SEARCH, group("tabs", "#tabs", "Een, Twee", ["#tab-1", "#tab-2"]), group("form", "#nieuwsbrief", "E-mailadres, Aanmelden", ["#email", "#aanmelden"])] },
    { pageType: "contact", url: "https://site.nl/contact", groups: [HEADER_SEARCH, group("form", "#contactformulier", "Naam, Vraag, Versturen", ["#naam", "#vraag", "#verstuur"])] },
  ];
  const { counted: total, uncovered } = uncoveredOperables(model(), RECIPES, counted);
  assert.equal(total, 4, "the search form in the header is on both pages and counts once");
  assert.deepEqual(uncovered.map((entry) => [entry.pageType, entry.group.path]), [["start", "#nieuwsbrief"], [null, "header > form"]]);
  assert.match(uncovered[0]!.problemNl, /^paginatype "start" \(https:\/\/site\.nl\/\): een formulier \(2 bedieningselementen\) met de tekst "E-mailadres, Aanmelden" op #nieuwsbrief, in main staat niet in het sitemodel/);
  assert.match(uncovered[1]!.problemNl, /^buiten de inhoud, op elke pagina waar dit blok staat \(geteld op https:\/\/site\.nl\/\): een zoekformulier/);

  // A recipe on any page accounts for a block that returns on every page.
  const withSearch = { ...RECIPES, "process-zoeken": { start: { url: "https://site.nl/contact" }, steps: [step("#zoek", "type")] } };
  const searching = { ...model(), processes: [...model().processes, { id: "zoeken", descriptionNl: "Zoeken", recipe: "process-zoeken", postcondition: { kind: "url-contains" as const, text: "q=" } }] };
  assert.deepEqual(uncoveredOperables(searching, withSearch, counted).uncovered.map((entry) => entry.group.path), ["#nieuwsbrief"]);
});

test("touching an element on another page type does not account for a form here, unless the component names this type", () => {
  const counted: CountedPage[] = [{ pageType: "contact", url: "https://site.nl/contact", groups: [group("tabs", "#tabs", "Een, Twee", ["#tab-1", "#tab-2"])] }];
  assert.equal(uncoveredOperables(model(), RECIPES, counted).uncovered.length, 1, "the tabs were opened on the home page only");
  const both = model();
  both.components[0]!.pageTypes = ["start", "contact"];
  assert.equal(uncoveredOperables(both, RECIPES, counted).uncovered.length, 0);
});

test("a component that could not be opened accounts for controls of its kind, and a player of the browser is covered by content", () => {
  const slider = group("slider", "#prijs", "Hoogste prijs", ["#prijs"]);
  const player = { ...group("player", "#video", "", ["#video"]), members: [{ path: "#video", structural: "html > body > main > video", kind: "player" }] };
  const counted: CountedPage[] = [{ pageType: "start", url: "https://site.nl/", groups: [slider, player] }];
  assert.deepEqual(uncoveredOperables(model(), RECIPES, counted).uncovered.map((entry) => entry.group.kind), ["slider", "player"]);
  const described = model();
  described.components.push({ id: "prijs", type: "other", descriptionNl: "Schuifregelaar voor de hoogste prijs", pageTypes: ["start"], viewport: null, recipe: null, postcondition: null, notOpenedNl: "Slepen kan niet." });
  described.content = [{ id: "video", kind: "video", descriptionNl: "Video", pageTypes: ["start"] }];
  assert.deepEqual(uncoveredOperables(described, RECIPES, counted).uncovered, []);
  // A component of another kind does not: an accordion says nothing about a slider.
  described.components.at(-1)!.type = "accordion";
  assert.deepEqual(uncoveredOperables(described, RECIPES, counted).uncovered.map((entry) => entry.group.kind), ["slider"]);
});

test("an embedded window with controls is a part of the page: classified under frames is not enough, a component that names it is", () => {
  const frame: OperableGroup = { key: "frame https://derde.example/controle", kind: "frame", path: "#contactformulier > iframe", region: "form", inMain: true, text: "Controle: Ik ben geen robot", members: [{ path: "#contactformulier > iframe", structural: "html > body > main > form > iframe", kind: "frame" }], frame: "https://derde.example/controle", controls: 1 };
  const counted: CountedPage[] = [{ pageType: "contact", url: "https://site.nl/contact", groups: [frame] }];
  const classified = { ...model(), frames: [{ address: "https://derde.example/controle", class: "vendor-component" as const, descriptionNl: "Controle tegen robots", reasonNl: "De gemeente koos deze controle en de bezoeker moet haar doorlopen." }] };
  const { uncovered } = uncoveredOperables(classified, RECIPES, counted);
  assert.match(uncovered[0]!.problemNl, /^paginatype "contact" .*een ingesloten venster met iets om te bedienen \(https:\/\/derde\.example\/controle, 1 bedieningselement, "Controle: Ik ben geen robot"\) op #contactformulier > iframe, in form staat niet als onderdeel in het sitemodel/);
  // A component without a recipe of a fitting type says nothing about this window; one that names its address does, on its own page types.
  const named = { ...classified, components: [...classified.components, { id: "controle", type: "other" as const, descriptionNl: "Vak ik ben geen robot", pageTypes: ["start"], viewport: null, recipe: null, postcondition: null, notOpenedNl: "Niet te bedienen in een venster." }] };
  assert.equal(uncoveredOperables(named, RECIPES, counted).uncovered.length, 1);
  named.components.at(-1)!.frame = "https://derde.example/controle";
  assert.equal(uncoveredOperables(named, RECIPES, counted).uncovered.length, 1, "named on another page type only");
  named.components.at(-1)!.pageTypes = ["start", "contact"];
  assert.deepEqual(uncoveredOperables(named, RECIPES, counted).uncovered, []);
});

test("what only the narrow window shows is added and said to be there only", () => {
  const wide = [group("form", "#f", "Naam", ["#naam"])];
  const narrow = [group("form", "#f", "Naam", ["#naam", "#extra"]), group("disclosure", "header > button", "Menu", ["#menuknop"], { inMain: false, region: "header" })];
  const merged = mergeWidths(wide, narrow);
  assert.deepEqual(merged.map((entry) => [entry.kind, entry.members.length, entry.onlyNarrow ?? false]), [["form", 2, false], ["disclosure", 1, true]]);
  const { uncovered } = uncoveredOperables(model(), RECIPES, [{ pageType: "start", url: "https://site.nl/", groups: merged.filter((entry) => entry.kind === "disclosure") }]);
  assert.match(uncovered[0]!.problemNl, /een uitklapper met de tekst "Menu" op header > button, in header \(alleen op een smal scherm\) staat niet/);
});

test("a click on the label of a control operates the control, and a key operates what had focus", () => {
  // Radio buttons that are visually hidden: a visitor clicks the label, the input itself refuses a click.
  const choice = group("choice", "#grafiek", "Grafiek, Tabel", ["#grafiek", "#tabel"]);
  choice.members[0]!.labels = [{ path: "label:nth-of-type(1)", structural: "html > body > main > label:nth-of-type(1)" }];
  choice.members[1]!.labels = [{ path: "label:nth-of-type(2)", structural: "html > body > main > label:nth-of-type(2)" }];
  const counted: CountedPage[] = [{ pageType: "start", url: "https://site.nl/", groups: [choice] }];
  const withChoice = (steps: RecipeSteps["steps"]): [SiteModel, Record<string, RecipeSteps>] => [
    { ...model(), components: [...model().components, { id: "weergave", type: "other", descriptionNl: "Grafiek of tabel", pageTypes: ["start"], viewport: null, recipe: "component-weergave", postcondition: { kind: "visible", selector: "table" } }] },
    { ...RECIPES, "component-weergave": { start: { url: "https://site.nl/" }, steps } },
  ];
  assert.equal(uncoveredOperables(model(), RECIPES, counted).uncovered.length, 1, "without a recipe the choice is not covered");
  assert.deepEqual(uncoveredOperables(...withChoice([step("label:nth-of-type(2)")]), counted).uncovered, [], "a click on the label covers it");
  assert.deepEqual(uncoveredOperables(...withChoice([{ command: "key", args: ["ArrowDown"], options: {}, target: null, focus: ["#grafiek"] }]), counted).uncovered, [], "a key on the focused radio button covers it");
  assert.equal(uncoveredOperables(...withChoice([{ command: "key", args: ["ArrowDown"], options: {}, target: null }]), counted).uncovered.length, 1, "a key without what had focus says nothing");
});

const recipeless = (id: string, type: SiteModel["components"][number]["type"], descriptionNl: string, pageTypes: string[], more: Partial<SiteModel["components"][number]> = {}): SiteModel["components"][number] => ({ id, type, descriptionNl, pageTypes, viewport: null, recipe: null, postcondition: null, notOpenedNl: "Ging niet open.", ...more });
const named = (entry: OperableGroup, names: string[]): OperableGroup => ({ ...entry, members: entry.members.map((member, index) => ({ ...member, name: names[index] ?? "" })) });

test("a click on an element inside a control operates the control: a span in a button", () => {
  // As on the dashboard: the recipe clicks the text inside the button of an accordion.
  const more = named(group("disclosure", "#meer-1", "Meer over de eisen, Meer over de wet", ["#meer-1", "#meer-2"]), ["Meer over de eisen", "Meer over de wet"]);
  const counted: CountedPage[] = [{ pageType: "start", url: "https://site.nl/", groups: [more] }];
  const withRecipe = (target: string): [SiteModel, Record<string, RecipeSteps>] => [{ ...model(), components: [...model().components, { id: "accordeon", type: "accordion", descriptionNl: "Uitleg", pageTypes: ["start"], viewport: null, recipe: "component-accordeon", postcondition: { kind: "visible", selector: "#paneel" } }] }, { ...RECIPES, "component-accordeon": { start: { url: "https://site.nl/" }, steps: [step(target)] } }];
  const inside = uncoveredOperables(...withRecipe("#meer-1 > span"), counted);
  assert.deepEqual(inside.uncovered, []);
  assert.deepEqual(inside.groups[0]!.coveredBy, [{ id: "accordeon", kind: "component", namesNl: ["Meer over de eisen"] }], "the sheet can name which control the recipe operates");
  assert.equal(uncoveredOperables(...withRecipe("#meer-10"), counted).uncovered.length, 1, "an element whose path only starts the same is not inside");
});

test("a component without a recipe covers only a group it names, and says so when it does not", () => {
  // As on the dashboard: a filter of type other without a recipe covered every expander on its page types.
  const toggles = named(group("choice", "#niveau", "A: Voldoet volledig tonen, B: Voldoet gedeeltelijk tonen", ["#a", "#b"]), ["A: Voldoet volledig tonen", "B: Voldoet gedeeltelijk tonen"]);
  const source = named(group("disclosure", "#bron", "Waar komt deze informatie vandaan?", ["#bron"]), ["Waar komt deze informatie vandaan?"]);
  const counted: CountedPage[] = [{ pageType: "start", url: "https://site.nl/", groups: [toggles, source] }];
  const filter = { ...model(), components: [...model().components, recipeless("niveau-filter", "other", "Vakjes om statusniveaus te tonen", ["start"])] };
  const open = uncoveredOperables(filter, RECIPES, counted).uncovered;
  assert.deepEqual(open.map((entry) => entry.group.path), ["#niveau", "#bron"]);
  assert.match(open[1]!.problemNl, /Onderdeel "niveau-filter" heeft geen recept en is van een soort dat dit kan zijn, maar noemt het niet\. Is dit wat dat onderdeel bedoelt, noem dan "Waar komt deze informatie vandaan\?" in descriptionNl of notOpenedNl van dat onderdeel\./);
  filter.components.at(-1)!.descriptionNl = "Vakjes A: voldoet volledig tot en met E om statusniveaus te tonen";
  assert.deepEqual(uncoveredOperables(filter, RECIPES, counted).uncovered.map((entry) => entry.group.path), ["#bron"], "named in the description, the toggles are covered; the expander is not");
  // A short name counts as a word of its own: "Ja" in "Ja en Nee", not in "Jaarverslag".
  const yesNo: CountedPage[] = [{ pageType: "start", url: "https://site.nl/", groups: [named(group("button", "#ja", "Ja, Nee", ["#ja", "#nee"]), ["Ja", "Nee"])] }];
  const feedback = (descriptionNl: string): SiteModel => ({ ...model(), components: [recipeless("oordeel", "other", descriptionNl, ["start"])] });
  assert.deepEqual(uncoveredOperables(feedback("Knoppen Ja en Nee onder de vragen"), RECIPES, yesNo).uncovered, []);
  assert.equal(uncoveredOperables(feedback("Knop bij het Jaarverslag"), RECIPES, yesNo).uncovered.length, 1);
});

test("a block outside the content is covered by a component without a recipe only on a page type where it was counted, or everywhere", () => {
  // As on ciz: a chat component of the live chat page covered the chat button on every page.
  const chatButton = named(group("disclosure", "body > chat-widget >>> button", "Chat openen", ["#chat-open"], { inMain: false, region: null }), ["Chat openen"]);
  const counted: CountedPage[] = [{ pageType: "contact", url: "https://site.nl/contact", groups: [chatButton] }];
  const chat = { ...model(), components: [...model().components, recipeless("chatbot", "chat", "Chat openen met een medewerker", ["start"])] };
  const open = uncoveredOperables(chat, RECIPES, counted).uncovered;
  assert.equal(open.length, 1);
  assert.match(open[0]!.problemNl, /Onderdeel "chatbot" noemt het wel, maar heeft geen van de paginatypen waarop dit blok geteld is in pageTypes\./);
  chat.components.at(-1)!.pageTypes = ["start", "contact"];
  assert.deepEqual(uncoveredOperables(chat, RECIPES, counted).uncovered, []);
  chat.components.at(-1)!.pageTypes = ["start"];
  chat.components.at(-1)!.siteWide = true;
  assert.deepEqual(uncoveredOperables(chat, RECIPES, counted).uncovered, [], "a component on every page type covers it");
});

test("the same group open on more page types is one refusal that names them all", () => {
  const readAloud = (path: string): OperableGroup => named(group("disclosure", path, "Lees voor", [path]), ["Lees voor"]);
  const counted: CountedPage[] = [
    { pageType: "start", url: "https://site.nl/", groups: [readAloud("#lees")] },
    { pageType: "contact", url: "https://site.nl/contact", groups: [readAloud("article > #lees")] },
  ];
  const { counted: total, uncovered } = uncoveredOperables(model(), RECIPES, counted);
  assert.equal(total, 2);
  assert.equal(uncovered.length, 1);
  assert.deepEqual(uncovered[0]!.pageTypes, ["start", "contact"]);
  assert.match(uncovered[0]!.problemNl, /^paginatypen "start" en "contact" \(op de representatieve pagina van elk, zoals https:\/\/site\.nl\/\): een uitklapper met de tekst "Lees voor"/);
});

test("a group without a name a component could name is covered by a component without a recipe of a fitting type, and the refusal asks nothing that cannot work", () => {
  // A close button "×", a help button "?", pages "1", "2", "3" and an icon button without a name: no description can name them, so the explorer looped on the refusal.
  for (const names of [["×"], ["?"], ["1", "2", "3"], [""]]) {
    const counted: CountedPage[] = [{ pageType: "start", url: "https://site.nl/", groups: [named(group("button", "#knop", names.filter(Boolean).join(", "), names.map((_, index) => `#knop-${index}`)), names)] }];
    const open = uncoveredOperables(model(), RECIPES, counted).uncovered;
    assert.equal(open.length, 1, `${JSON.stringify(names)}: nothing in the model`);
    assert.doesNotMatch(open[0]!.problemNl, /noem dan|met "[^"]{0,1}" in descriptionNl/, `${JSON.stringify(names)}: asks for no name that cannot be found`);
    assert.match(open[0]!.problemNl, /met in descriptionNl wat het is/);
    const covered = uncoveredOperables({ ...model(), components: [recipeless("knoppen", "other", "Knop rechtsboven in de inhoud", ["start"])] }, RECIPES, counted);
    assert.deepEqual(covered.uncovered, [], `${JSON.stringify(names)}: a component of a fitting type on the page type covers it`);
    assert.equal(uncoveredOperables({ ...model(), components: [recipeless("knoppen", "other", "Knop rechtsboven", ["contact"])] }, RECIPES, counted).uncovered.length, 1, `${JSON.stringify(names)}: not on another page type`);
    assert.equal(uncoveredOperables({ ...model(), components: [recipeless("speler", "player", "Speler", ["start"])] }, RECIPES, counted).uncovered.length, 1, `${JSON.stringify(names)}: nor of a type that cannot be a button`);
  }
  // One name that can be found is enough to ask for it: "Volgende" next to "1" and "2".
  const pages: CountedPage[] = [{ pageType: "start", url: "https://site.nl/", groups: [named(group("button", "#pagina", "1, 2, Volgende", ["#p1", "#p2", "#volgende"]), ["1", "2", "Volgende"])] }];
  const open = uncoveredOperables({ ...model(), components: [recipeless("paginering", "other", "Knoppen onder de lijst", ["start"])] }, RECIPES, pages).uncovered;
  assert.match(open[0]!.problemNl, /noem dan "Volgende" in descriptionNl/);
});

test("a name counts at the start of a word in the description, not inside one", () => {
  const button = (name: string): CountedPage[] => [{ pageType: "start", url: "https://site.nl/", groups: [named(group("disclosure", "#knop", name, ["#knop"]), [name])] }];
  const covers = (descriptionNl: string, name: string): boolean => uncoveredOperables({ ...model(), components: [recipeless("onderdeel", "other", descriptionNl, ["start"], { notOpenedNl: "Deed niets." })] }, RECIPES, button(name)).uncovered.length === 0;
  assert.equal(covers("Map die geopend wordt", "Open"), false, "Open is not inside geopend");
  assert.equal(covers("Knop Open boven de kaart", "Open"), true);
  assert.equal(covers("Voorleesknoppen van ReadSpeaker", "Read"), true, "at the start of a word: the button of ReadSpeaker is called Read");
  assert.equal(covers("Het afspraakformulier", "Afspraak"), true);
  assert.equal(covers("Een herafspraak maken", "Afspraak"), false, "not inside a word");
});

test("a refusal for more page types names each once, keeps groups without a name apart, and merges only where the advice holds for each", () => {
  const readAloud = (path: string): OperableGroup => named(group("disclosure", path, "Lees voor", [path]), ["Lees voor"]);
  const twice: CountedPage[] = [{ pageType: "start", url: "https://site.nl/", groups: [readAloud("#lees"), readAloud("aside > #lees")] }];
  assert.deepEqual(uncoveredOperables(model(), RECIPES, twice).uncovered.map((entry) => entry.pageTypes), [["start"]], "no \"start\" en \"start\"");
  // Two icon buttons without a name on two page types are two things, not one.
  const icon = (path: string): OperableGroup => named(group("button", path, "", [path]), [""]);
  const nameless: CountedPage[] = [
    { pageType: "start", url: "https://site.nl/", groups: [icon("#icoon")] },
    { pageType: "contact", url: "https://site.nl/contact", groups: [icon("#ander-icoon")] },
  ];
  assert.deepEqual(uncoveredOperables(model(), RECIPES, nameless).uncovered.map((entry) => [entry.pageTypes, entry.group.path]), [[["start"], "#icoon"], [["contact"], "#ander-icoon"]]);
  // A component without a recipe on one of the page types only: naming it there would cover one, so the refusals stay apart and each says what holds there.
  const both: CountedPage[] = [
    { pageType: "start", url: "https://site.nl/", groups: [readAloud("#lees")] },
    { pageType: "contact", url: "https://site.nl/contact", groups: [readAloud("#lees")] },
  ];
  const open = uncoveredOperables({ ...model(), components: [recipeless("voorlezen", "other", "Dienst die de pagina voorleest", ["start"])] }, RECIPES, both).uncovered;
  assert.deepEqual(open.map((entry) => entry.pageTypes), [["start"], ["contact"]]);
  assert.match(open[0]!.problemNl, /Onderdeel "voorlezen" heeft geen recept.*noem dan "Lees voor"/);
  assert.doesNotMatch(open[1]!.problemNl, /voorlezen/);
  // A component that names it on another page type gives one refusal again: the advice is then to add the page types to that component, which holds for both.
  const elsewhere = uncoveredOperables({ ...model(), components: [recipeless("voorlezen", "other", "Dienst die de pagina voorleest", ["start"]), recipeless("leesknop", "other", "Knop Lees voor", ["elders"])] }, RECIPES, both).uncovered;
  assert.deepEqual(elsewhere.map((entry) => entry.pageTypes), [["start", "contact"]]);
  assert.match(elsewhere[0]!.problemNl, /Onderdeel "leesknop" noemt het wel, maar heeft deze paginatypen niet in pageTypes/);
  // With the component on both, it is one refusal again, and the advice holds for both.
  const merged = uncoveredOperables({ ...model(), components: [recipeless("voorlezen", "other", "Dienst die de pagina voorleest", ["start", "contact"])] }, RECIPES, both).uncovered;
  assert.deepEqual(merged.map((entry) => entry.pageTypes), [["start", "contact"]]);
  assert.match(merged[0]!.problemNl, /Onderdeel "voorlezen" heeft geen recept/);
});

test("an accepted gap of the count holds for a carousel only, in the count and in the gate alike", () => {
  const accepted = { check: MODEL_COVERS_CONTROLS, page: "https://site.nl/contact", reasonNl: "Een rij foto's die niet wisselt.", observation: "verken-0001", decidedBy: "verkenner" as const };
  const form = group("form", "#bestellen", "Naam, Bestellen", ["#klant", "#bestel"]);
  const counted: CountedPage[] = [{ pageType: "contact", url: "https://site.nl/contact", groups: [form] }];
  assert.equal(uncoveredOperables({ ...model(), acceptedGaps: [accepted] }, RECIPES, counted).uncovered.length, 1, "a form is not accepted away");
  // The gate asks the same rule with the kind it measured.
  assert.equal(acceptedGapFor({ acceptedGaps: [accepted] }, { check: MODEL_COVERS_CONTROLS, page: "https://site.nl/contact", kind: "form" }), undefined);
  assert.equal(acceptedGapFor({ acceptedGaps: [accepted] }, { check: MODEL_COVERS_CONTROLS, page: "https://site.nl/contact" }), undefined, "nor without a kind");
  assert.equal(acceptedGapFor({ acceptedGaps: [accepted] }, { check: MODEL_COVERS_CONTROLS, page: "https://site.nl/contact", kind: "carousel" }), accepted);
});

test("a carousel is covered by a component of type carousel, by moving content, or by an accepted gap on its page", () => {
  const carousel: OperableGroup = { key: "carousel div.galerij", kind: "carousel", path: "main > div.galerij", region: "main", inMain: true, text: "Foto 1 van 3", members: [{ path: "main > div.galerij", structural: "html > body > main > div", kind: "carousel", name: "Foto 1 van 3" }] };
  const counted: CountedPage[] = [{ pageType: "contact", url: "https://site.nl/contact", groups: [carousel] }];
  const open = uncoveredOperables(model(), RECIPES, counted).uncovered;
  assert.match(open[0]!.problemNl, /een carrousel met de tekst "Foto 1 van 3" op main > div\.galerij, in main staat niet in het sitemodel\..*type carousel.*acceptedGaps met check "model-covers-controls"/);
  // A component of another type without a recipe that names it does not: a carousel is not a button.
  assert.equal(uncoveredOperables({ ...model(), components: [recipeless("fotos", "other", "Foto 1 van 3", ["contact"])] }, RECIPES, counted).uncovered.length, 1);
  assert.deepEqual(uncoveredOperables({ ...model(), components: [recipeless("galerij", "carousel", "Fotogalerij die met vegen wisselt", ["contact"])] }, RECIPES, counted).uncovered, []);
  assert.equal(uncoveredOperables({ ...model(), components: [recipeless("galerij", "carousel", "Fotogalerij", ["start"])] }, RECIPES, counted).uncovered.length, 1, "on another page type only");
  assert.deepEqual(uncoveredOperables({ ...model(), content: [{ id: "banner", kind: "moving", descriptionNl: "Wisselende foto's", pageTypes: ["contact"] }] }, RECIPES, counted).uncovered, []);
  assert.deepEqual(uncoveredOperables({ ...model(), acceptedGaps: [{ check: "model-covers-controls", page: "https://site.nl/contact", reasonNl: "Een rij foto's die niet wisselt.", observation: "verken-0001", decidedBy: "verkenner" }] }, RECIPES, counted).uncovered, []);
  // The same row on two page types is one refusal; an accepted gap holds per page, so the refusal names the address of each, and one round with both settles it.
  const twice: CountedPage[] = [...counted, { pageType: "start", url: "https://site.nl/", groups: [carousel] }];
  const merged = uncoveredOperables(model(), RECIPES, twice).uncovered;
  assert.deepEqual(merged.map((entry) => [entry.pageTypes, entry.urls]), [[["contact", "start"], ["https://site.nl/contact", "https://site.nl/"]]]);
  assert.match(merged[0]!.problemNl, /een regel per pagina, met als adres "https:\/\/site\.nl\/contact" en "https:\/\/site\.nl\/"\.$/);
  const both = ["https://site.nl/contact", "https://site.nl/"].map((page) => ({ check: MODEL_COVERS_CONTROLS, page, reasonNl: "Een rij foto's die niet wisselt.", observation: "verken-0001", decidedBy: "verkenner" as const }));
  assert.deepEqual(uncoveredOperables({ ...model(), acceptedGaps: both }, RECIPES, twice).uncovered, []);
});

test("the page is counted in groups: a form with its fields, tabs, a player, alike buttons, and no plain links", async () => {
  const browser = await launchBrowser();
  try {
    const context = await newContext(browser);
    await context.addInitScript({ path: INPAGE_PATH });
    const page = await context.newPage();
    await page.setContent(`<!doctype html><html lang="nl"><body>
<header><form role="search"><input type="search" aria-label="Zoek op de site"><button>Zoeken</button></form><button aria-expanded="false">Menu</button><a href="/x">Link</a></header>
<main>
<form id="contact"><label for="naam">Naam</label><input id="naam"><label for="soort">Soort</label><select id="soort"><option>A</option></select><button type="submit">Versturen</button></form>
<div role="tablist"><button role="tab" aria-selected="true">Een</button><button role="tab">Twee</button></div>
<ul><li><h2><button>Paspoort</button></h2></li><li><h2><button>Rijbewijs</button></h2></li></ul>
<label for="prijs">Hoogste prijs</label><input type="range" id="prijs">
<div class="speler"><video controls width="200" height="100"></video><button>Afspelen</button></div>
<details><summary>Meer uitleg</summary><p>Tekst</p></details>
<fieldset><legend>Weergave</legend><input type="radio" name="w" id="grafiek" style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)"><label for="grafiek">Grafiek</label><label><input type="radio" name="w" style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)"> Tabel</label></fieldset>
<button disabled>Uit</button><button hidden>Weg</button><a href="/y">Nog een link</a>
</main></body></html>`);
    const groups = await call<OperableGroup[]>(page, "operables");
    assert.deepEqual(
      groups.map((entry) => [entry.kind, entry.inMain, entry.members.length, entry.text]),
      [
        ["search", false, 2, "Zoek op de site, Zoeken"],
        ["disclosure", false, 1, "Menu"],
        ["form", true, 3, "Naam, Soort, Versturen"],
        ["tabs", true, 2, "Een, Twee"],
        ["button", true, 2, "Paspoort, Rijbewijs"],
        ["slider", true, 1, "Hoogste prijs"],
        ["player", true, 2, "Afspelen"],
        ["disclosure", true, 1, "Meer uitleg"],
        ["choice", true, 1, "Grafiek"],
        ["choice", true, 1, "Tabel"],
      ],
    );
    // A visually hidden radio button knows its label, by `for` or by standing in it.
    assert.deepEqual([groups[8]!, groups[9]!].map((entry) => entry.members[0]!.labels?.map((label) => label.path)), [["html > body > main > fieldset > label:nth-of-type(1)"], ["html > body > main > fieldset > label:nth-of-type(2)"]]);
    assert.equal(groups[2]!.members[2]!.labels, undefined, "a button without a label has none");
    assert.equal(groups[2]!.path, "#contact");
    assert.deepEqual(groups[2]!.members.map((member) => member.path), ["#naam", "#soort", "#contact > button"]);
    assert.equal(groups[4]!.members[1]!.structural, "html > body > main > ul > li:nth-of-type(2) > h2 > button");
  } finally {
    await browser.close();
  }
});

/** The carousels the in-page library counts on a page; `listen` are selectors of elements that get a click listener, as a script of the site would add. */
async function countedCarousels(body: string, listen: string[]): Promise<[string, string][]> {
  const browser = await launchBrowser();
  try {
    const context = await newContext(browser);
    await context.addInitScript({ path: INPAGE_PATH });
    const page = await context.newPage();
    await page.setContent(`<!doctype html><html lang="nl"><body><main>${body}</main></body></html>`);
    await page.evaluate((selectors) => {
      for (const selector of selectors) document.querySelector(selector)!.addEventListener("pointerdown", () => undefined);
    }, listen);
    const groups = await call<OperableGroup[]>(page, "operables");
    return groups.filter((entry) => entry.kind === "carousel").map((entry) => [entry.path, entry.text]);
  } finally {
    await browser.close();
  }
}

// A picture that loads: a broken one shows its alt text in a small box, and that is no slide.
const GIF = "data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22200%22%20height%3D%22100%22%2F%3E";
// The photo series of the fixture site: three pictures, two hidden, a counter in a footer with a class like the gallery's, a listener for the pointer and no control.
const GALLERY = `<div class="galerij"><img src="${GIF}" width="200" height="100" alt="Ingang"><img src="${GIF}" width="200" height="100" alt="Rekken" hidden><img src="${GIF}" width="200" height="100" alt="Uitgang" hidden><div class="galerij-voet"><span class="galerij-teller">Foto 1 van 3</span><span>Veeg naar links of rechts</span></div></div>`;
const SWIPER = `<div class="swiper"><div class="swiper-wrapper" style="display:flex;overflow:hidden;width:200px"><div class="swiper-slide" style="flex:0 0 200px;height:50px">A</div><div class="swiper-slide" style="flex:0 0 200px;height:50px">B</div></div></div>`;

test("a carousel that is only swiped is counted as one, and one in a class of a carousel library", async () => {
  assert.deepEqual(await countedCarousels(`${GALLERY}<div id="los"><img src="${GIF}" width="200" height="100" alt="Kaart"></div>${SWIPER}`, [".galerij", "#los"]), [
    ["html > body > main > div:nth-of-type(1)", "Foto 1 van 3"],
    // The innermost of the two elements with the class of the library: the track that holds the slides.
    ["html > body > main > div:nth-of-type(3) > div", "2 beelden"],
  ]);
});

test("what hears a click and holds alike children is no carousel when it is a control, a form of steps, a score or a list with a hidden item", async () => {
  // Each heard a click and came back as a carousel: a button with two icons of which one is hidden, a step counter of a form, a score, and results of which one is hidden behind "Toon meer".
  const body = `<button id="toggle" aria-expanded="false">Meer <img src="${GIF}" width="10" height="10" alt=""><img src="${GIF}" width="10" height="10" alt="" hidden></button>
<div id="iconen"><img src="${GIF}" width="200" height="100" alt="Kaart"><img src="${GIF}" width="200" height="100" alt="" aria-hidden="true" hidden></div>
<div id="stappen"><p>Stap 1 van 4</p><label>Naam <input></label></div>
<div id="review"><p>Score 4/5</p><button>Lees</button></div>
<div id="results"><ul><li>R1</li><li>R2</li><li style="display:none">R3</li></ul><button>Toon meer</button></div>`;
  assert.deepEqual(await countedCarousels(body, ["#toggle", "#iconen", "#stappen", "#review", "#results"]), []);
});

test("a real carousel inside an element that hears a click and holds a list is counted itself", async () => {
  // The section holds a list with a hidden item and the gallery: before, the section was taken for the carousel and the gallery inside it was not looked at.
  const body = `<section id="blok"><ul><li style="width:200px;height:40px">Een</li><li style="width:200px;height:40px" hidden>Twee</li></ul>${GALLERY}</section>`;
  assert.deepEqual(await countedCarousels(body, ["#blok", ".galerij"]), [["#blok > div", "Foto 1 van 3"]]);
});

/** A page with the in-page library on it, for `work`; the browser is closed after. */
async function onPage<T>(html: string, work: (page: import("playwright").Page) => Promise<T>): Promise<T> {
  const browser = await launchBrowser();
  try {
    const context = await newContext(browser);
    await context.addInitScript({ path: INPAGE_PATH });
    const page = await context.newPage();
    await page.setContent(html);
    return await work(page);
  } finally {
    await browser.close();
  }
}

const pageWith = (body: string, style = ""): string => `<!doctype html><html lang="nl"><head><style>${style}</style></head><body><main>${body}</main></body></html>`;

/** The members of kind "reveal" the count of check-site finds on a page, as name, what it shows and place. */
async function countedReveals(body: string, style = ""): Promise<[string, string, string][]> {
  return onPage(pageWith(body, style), async (page) => {
    const groups = await call<OperableGroup[]>(page, "operables", { focusProbe: true });
    return groups.filter((entry) => entry.kind === "reveal").flatMap((entry) => entry.members.map((member): [string, string, string] => [member.name ?? "", member.shows ?? "", member.path]));
  });
}

// The "i" beside a heading on the opening hours of the test site Lindewaard: a span with a Tab stop and the role of a picture, whose explanation only shows on focus or hover.
const INFO_STYLE = ".info .uitleg { display: none; } .info:hover .uitleg, .info:focus .uitleg { display: block; }";
const INFO = `<h2>Gemeentehuis en milieustraat <span class="info" tabindex="0" role="img" aria-label="Uitleg bij de tijden">i<span class="uitleg">Op feestdagen zijn het gemeentehuis en de milieustraat dicht.</span></span></h2>`;
const BAR_STYLE = ".balk li .sub { display: none; } .balk li:focus-within .sub { display: block; }";
const BAR = `<ul class="balk"><li><span tabindex="0">Over ons</span><div class="sub"><a href="/a">Organisatie</a></div></li></ul>`;

test("a Tab stop that is no control but shows text on focus is counted, with the text that appears", async () => {
  assert.deepEqual(await countedReveals(INFO, INFO_STYLE), [["Uitleg bij de tijden", "Op feestdagen zijn het gemeentehuis en de milieustraat dicht.", "html > body > main > h2 > span"]]);
  // A term whose explanation a script shows on focus, and a word in a top bar whose menu beside it only shows while it has focus.
  const referred = `<p>Na een <dfn tabindex="0" aria-describedby="uitleg-kwartaal" onfocus="document.getElementById('uitleg-kwartaal').hidden = false" onblur="document.getElementById('uitleg-kwartaal').hidden = true">kwartaal</dfn> betalen wij uit.</p><div role="tooltip" id="uitleg-kwartaal" hidden>Januari tot en met maart, of een ander blok van drie maanden.</div>`;
  assert.deepEqual(await countedReveals(referred + BAR, BAR_STYLE), [
    ["kwartaal", "Januari tot en met maart, of een ander blok van drie maanden.", "html > body > main > p > dfn"],
    ["Over ons", "Organisatie", "html > body > main > ul > li > span"],
  ]);
});

test("a Tab stop is counted only when text appears on focus: hidden text that stays hidden, text for a screen reader or a container is not", async () => {
  const body = `<div tabindex="0" role="region" aria-label="Tabel"><table><tr><td>Maandag</td><td>9 tot 17 uur</td></tr></table></div>
<table tabindex="0"><tr><td>Kort</td><td><span style="display:none">Label voor een smal scherm</span></td></tr></table>
<ul tabindex="0"><li>Een</li><li style="display:none">Twee</li></ul>
<section tabindex="0" aria-label="Blok">Kort <p hidden>Meer tekst</p></section>
<div tabindex="0" class="schuif"><p style="display:none">Scroll voor meer informatie</p><span><button>Naam oplopend sorteren</button></span></div>
<span tabindex="0" class="icoon"><svg width="16" height="16"><title>Informatie</title><circle cx="8" cy="8" r="8"/></svg></span>
<span tabindex="0">Prijs <span style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)">in euro</span></span>
<span tabindex="0">Mobiel <span class="smal" style="display:none">alleen op een smal scherm</span></span>
<span tabindex="0" aria-describedby="sr">Termijn</span><span id="sr" style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)">Uitleg voor een schermlezer</span>
<span tabindex="0" aria-describedby="weg">Code</span><span id="weg" hidden>Blijft verborgen</span>
<div tabindex="0" class="dia"><span class="een">Beeld een</span><span class="twee" style="opacity:0">Beeld twee</span></div>
<pre tabindex="0">${"regel code ".repeat(3)}<span style="display:none">verborgen</span></pre>
<button aria-describedby="tip">Opslaan</button><div id="tip" hidden>Bewaart het formulier.</div>
<span tabindex="-1">Niet met Tab<span hidden>uitleg</span></span>`;
  assert.deepEqual(await countedReveals(body), []);
});

test("the sweep does not focus: without focusProbe no element gets focus and nothing is counted as showing text", async () => {
  const html = pageWith(`<input id="veld">${INFO}${BAR}`, INFO_STYLE + BAR_STYLE);
  await onPage(html, async (page) => {
    await page.evaluate(() => {
      (window as unknown as { focused: string[] }).focused = [];
      document.addEventListener("focusin", (event) => (window as unknown as { focused: string[] }).focused.push((event.target as Element).localName), true);
    });
    // As collect asks for it, in the page and in the narrow window.
    const swept = await pageOperables(page);
    assert.deepEqual(swept.filter((entry) => entry.kind === "reveal"), []);
    assert.deepEqual(await page.evaluate(() => (window as unknown as { focused: string[] }).focused), []);
    // As check-site asks for it.
    const checked = await pageOperables(page, { focusProbe: true });
    assert.deepEqual(checked.filter((entry) => entry.kind === "reveal").map((entry) => entry.text), ["Uitleg bij de tijden", "Over ons"]);
    assert.deepEqual(await page.evaluate(() => (window as unknown as { focused: string[] }).focused), ["span", "span"]);
  });
});

test("focus goes back where it was after each Tab stop the count gave focus, and nowhere when that element is gone", async () => {
  const twice = `<input id="veld">${INFO}${BAR}`;
  // Back on the field after both, also between them: the second probe does not take the first for where focus was.
  await onPage(pageWith(twice, INFO_STYLE + BAR_STYLE), async (page) => {
    await page.focus("#veld");
    await page.evaluate(() => {
      (window as unknown as { blurredTo: string[] }).blurredTo = [];
      for (const span of document.querySelectorAll("span[tabindex]")) span.addEventListener("blur", (event) => (window as unknown as { blurredTo: string[] }).blurredTo.push(((event as FocusEvent).relatedTarget as Element | null)?.id ?? "niets"));
    });
    await call<OperableGroup[]>(page, "operables", { focusProbe: true });
    assert.equal(await page.evaluate(() => document.activeElement?.id), "veld");
    assert.deepEqual(await page.evaluate(() => (window as unknown as { blurredTo: string[] }).blurredTo), ["veld", "veld"]);
  });
  // Nothing had focus: nothing has it after.
  await onPage(pageWith(twice, INFO_STYLE + BAR_STYLE), async (page) => {
    await call<OperableGroup[]>(page, "operables", { focusProbe: true });
    assert.equal(await page.evaluate(() => document.activeElement === document.body), true);
  });
  // The element that had focus is removed when the Tab stop gets focus: focus goes nowhere, not to the Tab stop.
  const removing = `<input id="veld"><span tabindex="0" class="info" aria-label="Uitleg" onfocus="document.getElementById('veld')?.remove()">i<span class="uitleg">Uitleg bij het veld</span></span>`;
  await onPage(pageWith(removing, INFO_STYLE), async (page) => {
    await page.focus("#veld");
    await call<OperableGroup[]>(page, "operables", { focusProbe: true });
    assert.equal(await page.evaluate(() => document.activeElement === document.body), true);
  });
});

test("an element that shows text no recipe touches is refused with the element and what appears named apart; a tooltip that names it, or a recipe that focuses or points at it, covers it", () => {
  const reveal: OperableGroup = { key: "reveal x", kind: "reveal", path: "#hoofddeel > h2:nth-of-type(1) > span", region: "main", inMain: true, text: "Uitleg bij de tijden", members: [{ path: "#hoofddeel > h2:nth-of-type(1) > span", structural: "html > body > main > h2 > span", kind: "reveal", name: "Uitleg bij de tijden", shows: "Op feestdagen zijn het gemeentehuis en de milieustraat dicht." }] };
  const counted: CountedPage[] = [{ pageType: "start", url: "https://site.nl/", groups: [reveal] }];
  const [refused] = uncoveredOperables(model(), RECIPES, counted).uncovered;
  assert.match(refused!.problemNl, /^paginatype "start" \(https:\/\/site\.nl\/\): het element "Uitleg bij de tijden" op #hoofddeel > h2:nth-of-type\(1\) > span, in main is geen knop of link, maar heeft een Tab-stop en toont bij focus tekst: "Op feestdagen zijn het gemeentehuis en de milieustraat dicht\."\. Het staat niet in het sitemodel/);
  assert.match(refused!.problemNl, /met focus of hover aanwijst.*Een stap met key Tab telt daarvoor niet/);
  const described = model();
  described.components.push({ id: "uitleg-tijden", type: "tooltip", descriptionNl: "Uitleg bij de openingstijden", pageTypes: ["start"], viewport: null, recipe: null, postcondition: null, notOpenedNl: "Niet geopend." });
  assert.deepEqual(uncoveredOperables(described, RECIPES, counted).uncovered, []);
  // A recipe step with focus or hover has the element as its target, as the session records it, and covers it.
  for (const command of ["focus", "hover"]) {
    const pointing = { ...RECIPES, "component-uitleg": { start: { url: "https://site.nl/" }, steps: [step("#hoofddeel > h2:nth-of-type(1) > span", command)] } };
    const recorded = model();
    recorded.components.push({ id: "uitleg", type: "tooltip", descriptionNl: "Uitleg", pageTypes: ["start"], viewport: null, recipe: "component-uitleg", postcondition: { kind: "visible", selector: ".uitleg" } });
    assert.deepEqual(uncoveredOperables(recorded, pointing, counted).uncovered, [], command);
  }
  // A key step keeps the element that had focus before the key: a Tab from the heading onto the "i" does not touch it.
  const tabbing = { ...RECIPES, "component-uitleg": { start: { url: "https://site.nl/" }, steps: [{ command: "key", args: ["Tab"], options: {}, target: null, focus: ["#hoofddeel > h1"] }] } };
  const keyed = model();
  keyed.components.push({ id: "uitleg", type: "tooltip", descriptionNl: "Toelichting", pageTypes: ["start"], viewport: null, recipe: "component-uitleg", postcondition: { kind: "visible", selector: ".uitleg" } });
  assert.equal(uncoveredOperables(keyed, tabbing, counted).uncovered.length, 1);
});

test("on the test site only the \"i\" of the opening hours of Lindewaard is such a Tab stop; the fixed model covers it, and without its tooltip the count refuses it", async () => {
  const pagesOf = (dir: string): string[] => readdirSync(dir).flatMap((name) => (statSync(join(dir, name)).isDirectory() ? pagesOf(join(dir, name)) : name.endsWith(".html") ? [join(dir, name)] : []));
  const fixture = await startFixture({ ports: { defect: 0, clean: 0, thirdParty: 0 }, logFile: join(tempDir("loep-reveal-"), "server.log") });
  const browser = await launchBrowser();
  try {
    const found: string[] = [];
    let openingHours: OperableGroup[] = [];
    for (const [variant, site] of [["defect", "lindewaard"], ["clean", "berkenveen"]] as const) {
      const dir = join(import.meta.dirname, "..", "fixtures", "sites", site);
      const context = await newContext(browser);
      await context.addInitScript({ path: INPAGE_PATH });
      const page = await context.newPage();
      for (const file of pagesOf(dir)) {
        await page.goto(`${fixture.origins[variant]}/${relative(dir, file)}`, { waitUntil: "load" });
        const groups = await pageOperables(page, { focusProbe: true });
        for (const entry of groups.filter((candidate) => candidate.kind === "reveal")) found.push(`${site} ${relative(dir, file)} ${entry.text}`);
        if (variant === "defect" && file.endsWith("openingstijden.html")) openingHours = groups;
      }
      await context.close();
    }
    // Berkenveen has a real button with aria-expanded at the same place, counted as before as a disclosure.
    assert.deepEqual(found, ["lindewaard openingstijden.html Uitleg bij de tijden"]);

    const run = tempDir("loep-reveal-model-");
    installModel(run, "defect", { site: fixture.origins.defect, thirdParty: fixture.origins.thirdParty });
    const fixed = JSON.parse(readFileSync(join(run, "site.json"), "utf8")) as SiteModel;
    const counted: CountedPage[] = [{ pageType: "openingstijden", url: `${fixture.origins.defect}/openingstijden.html`, groups: openingHours }];
    const reveals = (model: SiteModel): string[] => uncoveredOperables(model, {}, counted).uncovered.filter((entry) => entry.group.kind === "reveal").map((entry) => entry.problemNl);
    assert.deepEqual(reveals(fixed), [], "the tooltip of the fixed model names it");
    const without = { ...fixed, components: fixed.components.filter((component) => component.id !== "uitleg-tijden") };
    const [refused, ...more] = reveals(without);
    assert.equal(more.length, 0);
    assert.match(refused!, /^paginatype "openingstijden" .*het element "Uitleg bij de tijden" op #hoofddeel > h2:nth-of-type\(1\) > span, in main is geen knop of link, maar heeft een Tab-stop en toont bij focus tekst: "Op feestdagen zijn het gemeentehuis en de milieustraat dicht/);
  } finally {
    await browser.close();
    await fixture.close();
  }
});
