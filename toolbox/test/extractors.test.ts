import assert from "node:assert/strict";
import { test } from "node:test";
import { ariaLabelReplacesText, bypass, colourOnly, contrast, controls, dialogs, engine, focusChanges, formErrors, frameNotLoaded, headingsAsBypass, HIDDEN_INPUT, hover, keyboard, labelInName, links, pointer, requiredInWords, scrollContainer, settings, singleKeys, textSpacing, uiContrast } from "../src/lib/extractors.ts";
import { knownPlayer } from "../src/lib/known-players.ts";
import type { PageData, RunData } from "../src/lib/rundata.ts";

const box = { x: 0, y: 0, width: 100, height: 20 };
const element = (tag: string, path: string, extra: Record<string, unknown> = {}) => ({ tag, path: [path], box, visible: true, text: "", region: "main", roleAttr: null, ariaLabel: null, ariaHidden: false, lang: null, ax: { role: tag, name: "", description: null, ignored: false, properties: {} }, ...extra });
const probe = { horizontalScroll: false, scrollWidth: 320, viewportWidth: 320, offenders: [], clipped: [], visibleControls: [] };

/** A page with just enough of a run around it for the extractors under test. */
function page(label: string, url: string, facts: Record<string, unknown>, extra: Record<string, unknown> = {}): PageData {
  return {
    label,
    item: { url, kind: "structured", status: 200, slug: label, templateHash: label, reason: "" },
    dir: `pages/${label}`,
    facts: { headings: [], landmarks: [], links: [], controls: [], iframes: [], ...facts },
    tabwalk: { outcome: "completed", stopCount: 0, stops: [] },
    reflow: probe,
    zoom200: probe,
    portrait: probe,
    ...extra,
  } as unknown as PageData;
}
const runOf = (...pages: PageData[]): RunData => ({ pages, states: null, contrast: null, dir: "", inventory: { totals: {} }, sample: { items: [] } }) as unknown as RunData;

test("an aria-label that says something else than the visible text is recognised", () => {
  assert.equal(ariaLabelReplacesText("Aan de slag", "Aan de slag", "Minder kopen"), true);
  assert.equal(ariaLabelReplacesText("Verhaal", "Verhaal", "Verhalen"), true);
  assert.equal(ariaLabelReplacesText("Lees meer over repareren", "Lees meer over repareren", "Lees meer"), false, "the visible text is part of the name");
  assert.equal(ariaLabelReplacesText("Agenda", "Agenda", "13 november Agenda Afvalvrijdag"), false, "the name is part of the visible text");
  assert.equal(ariaLabelReplacesText("Download de app", "Download de app", ""), false, "nothing visible to replace");
  assert.equal(ariaLabelReplacesText("Minder kopen", null, "Minder kopen"), false);
});

test("a field that says in words that it is required carries that in its row, so 4.1.2 needs no required state for it (#960)", () => {
  const says: [string, string | null, ReturnType<typeof requiredInWords>][] = [
    ["Naam (verplicht)", null, "naam"],
    ["E-mailadres, verplicht", null, "naam"],
    ["Name (this field is required)", null, "naam"],
    ["Postcode", "Verplicht veld.", "beschrijving"],
    ["Naam (vereist)", null, "naam"],
    ["Naam verplicht invullen", null, "naam"],
    ["Telefoon (niet verplicht)", null, null],
    ["Telefoon (niet-verplicht)", null, null],
    ["Telefoon (geen verplicht veld)", null, null],
    ["BSN (u bent niet wettelijk verplicht)", null, null],
    ["Phone (not a required field)", null, null],
    ["Naam", "Dit veld is niet altijd verplicht", null],
    ["Naam", "Velden met een * zijn verplicht.", null],
    ["Bent u verplicht verzekerd?", null, null],
    ["Bent u verzekeringsplichtig", null, null],
    ["Naam", null, null],
  ];
  for (const [name, description, expected] of says) assert.equal(requiredInWords(name, description), expected, name);
  const field = (path: string, name: string, extra: Record<string, unknown> = {}) => element("input", path, { type: "text", labelText: name, ax: { role: "textbox", name, description: null, ignored: false, properties: {} }, ...extra });
  const rows = (controls(runOf(page("P1", "https://example.nl/", { controls: [field("#a", "Naam (verplicht)"), field("#b", "Plaats (verplicht)", { required: true }), field("#c", "Straat")], clickables: [] })), "4.1.2") as { formFields: { accessibleName: string; requiredInWords?: string }[] }).formFields;
  assert.deepEqual(rows.map((row) => row.requiredInWords), ["naam", undefined, undefined]);
});

test("a link stretched over a card is flagged when its label replaces the card's text", () => {
  const link = (extra: Record<string, unknown>) => element("a", "a", { href: "https://example.nl/minder-kopen/", target: null, context: "Minder kopen", contextFrom: "block", sentence: null, sentenceFrom: null, parentTag: "div", ...extra });
  const cover = link({ ariaLabel: "Aan de slag", coveredText: "MINDER KOPEN", ax: { role: "link", name: "Aan de slag", description: null, ignored: false, properties: {} } });
  const result = links(runOf(page("P1", "https://example.nl/", { links: [cover] })), "2.4.4") as { sentenceIsSentence: boolean; flagged: { flags: string[]; sentence: string | null; parent: string; contextFrom: string; visibleText: string }[] };
  assert.equal(result.sentenceIsSentence, true);
  assert.deepEqual(result.flagged[0]!.flags, ["aria-label vervangt de zichtbare tekst door iets anders"]);
  assert.equal(result.flagged[0]!.sentence, null);
  assert.equal(result.flagged[0]!.parent, "div");
  assert.match(result.flagged[0]!.contextFrom, /vóór die kop/);
  // A run from before the restriction says that its sentence is not a sentence.
  const old = links(runOf(page("P1", "https://example.nl/", { links: [link({ sentenceFrom: undefined, sentence: "hele kaart" })] })), "2.4.4") as { sentenceIsSentence: boolean };
  assert.equal(old.sentenceIsSentence, false);
});

test("known embedded players are read from the address of the frame", () => {
  assert.equal(knownPlayer("https://player.vimeo.com/video/1117468100?autoplay=0")?.singleKeyShortcuts, "aan");
  assert.equal(knownPlayer("https://player.vimeo.com/video/1?keyboard=0")?.singleKeyShortcuts, "uitgezet");
  assert.equal(knownPlayer("https://player.vimeo.com/video/1?keyboard=false")?.singleKeyShortcuts, "uitgezet");
  assert.equal(knownPlayer("https://www.youtube-nocookie.com/embed/abc")?.singleKeyShortcuts, "aan");
  assert.equal(knownPlayer("https://www.youtube.com/embed/abc?disablekb=1")?.singleKeyShortcuts, "uitgezet");
  assert.equal(knownPlayer("https://example.nl/kaart"), null);
  assert.equal(knownPlayer("about:blank"), null);
  assert.equal(knownPlayer(null), null);
});

test("a scrolling container makes content reachable, a clipping one does not", () => {
  const container = { tag: "div", path: ["#tiles"], overflowX: "auto", scrollWidth: 1360, clientWidth: 320 };
  assert.match(String(scrollContainer(container).reachableByScrolling), /^ja/);
  assert.match(String(scrollContainer({ ...container, overflowX: "hidden" }).reachableByScrolling), /^nee/);
  assert.match(String(scrollContainer(null).reachableByScrolling), /pagina zelf/);
  assert.deepEqual(scrollContainer(undefined), {}, "an older run says nothing");
});

test("a third-party frame that failed to load is marked as not examined", () => {
  const own = page("P1", "https://example.nl/", {});
  const frame = page("P2", "https://player.vimeo.com/video/1", {});
  frame.item = { ...frame.item, kind: "embedded", status: 401 };
  const loaded = page("P3", "https://player.vimeo.com/video/2", {});
  loaded.item = { ...loaded.item, kind: "embedded", status: 200 };
  const run = runOf(own, frame, loaded);
  assert.match(frameNotLoaded(frame, run)!, /andere aanbieder \(player\.vimeo\.com\).*foutstatus 401/);
  assert.equal(frameNotLoaded(loaded, run), null);
  assert.equal(frameNotLoaded(own, run), null);
});

test("a page is only cleared of repeated blocks when nothing before its content is on another page (#970)", () => {
  const stop = (text: string, href: string, region: string | null) => element("a", `a[href="${href}"]`, { text, href: href.startsWith("#") ? href : `https://example.nl${href}`, region });
  const walk = (...stops: unknown[]) => ({ tabwalk: { outcome: "completed", stopCount: stops.length, stops }, skiplink: { isSkipLink: false, firstTabStop: null } });
  const menu = (region: string | null) => [stop("Home", "/", region), stop("Contact", "/contact", region)];
  const nav = { landmarks: [element("nav", "nav", { ax: { role: "navigation", name: "Hoofdmenu", ignored: false, properties: {} } })] };
  const footer = stop("Privacy", "/privacy", null);
  const run = runOf(
    page("P1", "https://example.nl/", nav, walk(stop("Naar de inhoud", "#inhoud", null), ...menu("nav:Hoofdmenu"), stop("Nieuws een", "/een", "main"), footer)),
    page("P2", "https://example.nl/contact", nav, walk(stop("Naar de inhoud", "#inhoud", null), ...menu("nav:Hoofdmenu"), stop("Bel ons", "/bel", "main"), footer)),
    // A loose help page: only links in the running text, one of them to a page the others link to at the end.
    page("P3", "https://example.nl/hulp", {}, walk(stop("Uitleg", "/uitleg", null), footer)),
    // No landmarks at all, or a main around everything: the menu still comes first.
    page("P4", "https://example.nl/kaal", {}, walk(...menu(null), stop("Lees verder", "/verder", null), footer)),
    page("P5", "https://example.nl/alles-in-main", {}, walk(...menu("main"), stop("Meer weten", "/weten", "main"), footer)),
    // Nothing of its own to stop at: the walk cannot say where the content starts, so the menu counts.
    page("P6", "https://example.nl/alleen-tekst", {}, walk(...menu(null))),
  );
  type Before = { examined: boolean; tabStops?: number; landmarks?: string[] };
  const rows = (bypass(run, "2.4.1") as { pages: { page: string; repeatedBeforeContent: Before }[] }).pages.map((row) => row.repeatedBeforeContent);
  assert.deepEqual(rows.map((row) => row.tabStops), [2, 2, 0, 2, 2, 2]);
  assert.deepEqual(rows[0]!.landmarks, ['navigation "Hoofdmenu"']);
  assert.deepEqual(rows[2]!.landmarks, []);
  // Menus that a comparison of the raw addresses, or the first own stop as start of the content, would miss.
  const two = (one: unknown[], other: unknown[], base = ""): (number | undefined)[] =>
    (bypass(runOf(page("P1", `https://example.nl/${base}p1`, {}, walk(...one)), page("P2", "https://example.nl/p2", {}, walk(...other))), "2.4.1") as { pages: { repeatedBeforeContent: Before }[] }).pages.map((row) => row.repeatedBeforeContent.tabStops);
  const link = (text: string, href: string, region: string | null = null) => element("a", `a[href="${href}"]`, { text, href, region });
  const own = (name: string) => link(name, `/${name}`, "main");
  const switched = (name: string) => [link("English", `/en/${name}`, "main"), ...menu("main"), own(name)];
  assert.deepEqual(two(switched("p1"), switched("p2")), [2, 2], "a language switch per page inside main");
  const field = element("input", "#naam", { text: "", href: null, region: "main", ax: { role: "textbox", name: "Naam", ignored: false, properties: {} } });
  assert.deepEqual(two([field, ...menu(null), own("p1")], [...menu(null), own("p2")]), [2, 2], "a positive tabindex puts a field first");
  assert.deepEqual(two([link("Contact", "../contact"), own("p1")], [link("Contact", "contact"), own("p2")], "map/"), [1, 1], "relative addresses at two depths");
  const routed = bypass(runOf(...["p1", "p2"].map((name) => page(name, `https://example.nl/#/${name}`, {}, walk(link("Contact", "#/contact"), link(name, `#/${name}/meer`))))), "2.4.1") as { pages: { repeatedBeforeContent: Before }[] };
  assert.deepEqual(routed.pages.map((row) => row.repeatedBeforeContent.tabStops), [1, 1], "a menu of routes in the hash is no row of skip links");
  assert.deepEqual(two([link("Contact", "/contact?van=p1"), own("p1")], [link("Contact", "/contact?van=p2"), own("p2")]), [1, 1], "the page it is on in the query");
  const alone = bypass(runOf(page("P1", "https://example.nl/", {}, walk(...menu("nav")))), "2.4.1") as { pages: { repeatedBeforeContent: Before }[] };
  assert.equal(alone.pages[0]!.repeatedBeforeContent.examined, false, "with one page nothing can be called repeated");
});

test("headings only bypass blocks when main excludes them and no menu headings precede the h1", () => {
  const heading = (level: number, text: string) => element(`h${level}`, `h${level}-${text}`, { level, text });
  const main = element("main", "main", { box: { x: 0, y: 0, width: 1280, height: 5000 }, ax: { role: "main", name: "", description: null, ignored: false, properties: {} } });
  const nav = (y: number) => element("nav", "nav", { box: { x: 0, y, width: 1280, height: 40 }, ax: { role: "navigation", name: "Menu", description: null, ignored: false, properties: {} } });
  const wrapped = page("P1", "https://example.nl/", { landmarks: [main, nav(10)], headings: [heading(4, "Aan de slag"), heading(1, "Home")] });
  const other = page("P2", "https://example.nl/over", { landmarks: [main, nav(10)], headings: [heading(4, "Aan de slag"), heading(1, "Over")] });
  const result = headingsAsBypass(wrapped, runOf(wrapped, other));
  assert.equal(result.mainContainsRepeatedBlocks, true);
  assert.equal(result.headingsBeforeFirstH1, 1);
  assert.equal(result.repeatedHeadingsBeforeFirstH1, 1);
  // Navigation above main, and the h1 as the first heading.
  const clean = page("P3", "https://example.nl/", { landmarks: [{ ...main, box: { x: 0, y: 100, width: 1280, height: 4000 } }, nav(10)], headings: [heading(1, "Home")] });
  const cleanResult = headingsAsBypass(clean, runOf(clean, other));
  assert.equal(cleanResult.mainContainsRepeatedBlocks, false);
  assert.equal(cleanResult.headingsBeforeFirstH1, 0);
  // The position in the code, when recorded, goes before the position on screen.
  const recorded = page("P4", "https://example.nl/", { landmarks: [{ ...main, box: { x: 0, y: 100, width: 1280, height: 4000 } }, { ...nav(10), inMain: true }], headings: [] });
  assert.equal(headingsAsBypass(recorded, runOf(recorded)).mainContainsRepeatedBlocks, true);
});

test("a hidden input with a visible label is flagged, with the contrast of the drawn box", () => {
  const input = (extra: Record<string, unknown>) => element("input", "#choice", { type: "checkbox", autocomplete: null, required: false, placeholder: null, disabled: false, labelText: "Communicatie", inForm: true, tabindex: null, visible: false, ax: { role: "none", name: null, description: null, ignored: true, properties: {} }, ...extra });
  const drawnBox = [{ pseudo: "::after", width: "24px", height: "24px", borderStyle: "solid", borderWidth: "2px", borderColour: [132, 188, 92, 1], background: [0, 0, 0, 0] }];
  const rebuilt = input({ hiddenBy: "display: none", labelVisible: true, drawnBox, labelBackground: [255, 255, 255, 1] });
  // A honeypot: hidden as well, but with nothing on screen for it.
  const honeypot = input({ path: ["#trap"], hiddenBy: "display: none", labelVisible: false });
  const result = controls(runOf(page("P1", "https://example.nl/", { controls: [rebuilt, honeypot], clickables: [] })), "4.1.2") as { controlsExamined: number; hiddenInputsExamined: boolean; flagged: { flags: string[]; hiddenInput: { drawnBox: { borderRatio: number; fill: string }[] } }[] };
  assert.equal(result.controlsExamined, 1);
  assert.equal(result.hiddenInputsExamined, true);
  assert.ok(result.flagged[0]!.flags.includes(HIDDEN_INPUT));
  assert.equal(result.flagged[0]!.hiddenInput.drawnBox[0]!.borderRatio, 2.2);
  assert.equal(result.flagged[0]!.hiddenInput.drawnBox[0]!.fill, "doorzichtig");
});

test("clickable elements that are not controls are listed per window size, and missing data is said to be missing", () => {
  const clickable = (path: string, text: string, html: string) => element("div", path, { text, html, signals: ["click-listener", "data-toggle"], tabindex: null, focusable: false, ax: { role: "generic", name: "", description: null, ignored: false, properties: {} } });
  const search = clickable("#search", "", '<div class="search-icon" data-toggle="modal"></div>');
  const menu = clickable("#menu", "Menu", '<div class="hamburger-menu"></div>');
  const collected = page("P1", "https://example.nl/", { clickables: [search] }, { reflow: { ...probe, clickables: [search, menu] } });
  const result = (controls(runOf(collected), "2.1.1") as { clickableNotFocusable: { examined: boolean; rows: { html: string; seenAt: string[]; tabStop: boolean; clickableBecause: string[]; role: string }[] } }).clickableNotFocusable;
  assert.equal(result.examined, true);
  const row = (name: string) => result.rows.find((entry) => entry.html.includes(name))!;
  assert.equal(result.rows.length, 2);
  assert.deepEqual(row("hamburger").seenAt, ["320x256"], "the menu button only exists on a narrow screen");
  assert.deepEqual(row("search").seenAt, ["1280x800", "320x256"]);
  assert.deepEqual(row("search").clickableBecause, ["klik-listener", "attribuut data-toggle"]);
  assert.equal(row("search").tabStop, false);
  const old = (controls(runOf(page("P1", "https://example.nl/", {})), "2.1.1") as { clickableNotFocusable: { examined: boolean; rows: unknown[] }; hiddenInputsExamined: boolean }).clickableNotFocusable;
  assert.equal(old.examined, false);
  assert.deepEqual(old.rows, []);
});

test("no visible focus change is only reported for an element that was painted in the clip", () => {
  const stop = (path: string, extra: Record<string, unknown>) => element("a", path, { index: 0, inViewport: true, focusPixelShare: 0, coveredBy: null, outline: "auto 5px", href: "/", text: path, ...extra });
  const walked = page("P1", "https://example.nl/", {}, { scrollRegions: [], tabwalk: { outcome: "completed", stopCount: 3, stops: [stop("plain", { clipVerified: true }), stop("hidden-logo", { visible: false }), stop("moved", { clipVerified: false, focusPixelShare: null, focusNotMeasured: "verschoven" })] } });
  const result = keyboard(runOf(walked), "2.4.7") as { noVisibleFocusChange: { where: string }[]; focusOnElementThatIsNotVisible: { where: string }[]; focusNotMeasured: { where: string; reason: string }[] };
  assert.deepEqual(result.noVisibleFocusChange.map((row) => row.where), ["plain"]);
  assert.deepEqual(result.focusOnElementThatIsNotVisible.map((row) => row.where), ["hidden-logo"]);
  assert.deepEqual(result.focusNotMeasured.map((row) => [row.where, row.reason]), [["moved", "verschoven"]]);
});

const capturedState = (id: string, extra: Record<string, unknown> = {}) => ({ id, kind: "component", modelId: id, pageTypes: ["start"], url: "https://site.nl/", viewport: { width: 1280, height: 800 }, reached: true, reasonNl: null, stillReachedAfterMeasuring: true, dir: `site-states/${id}`, files: { textSpacingScreenshot: `site-states/${id}/textspacing.png` }, engineSummary: null, contrast: { measured: 1, failed: 0, cantTell: 0 }, largestOverlayShare: 0, ...extra });
const withStates = (run: RunData, states: unknown[], stateEvidence: Record<string, unknown>): RunData => ({ ...run, siteModel: { blockers: [], pageTypes: [], components: [], processes: [], frames: [], notesNl: [] }, siteStates: { siteSha256: "", seeded: { blockers: [], cookies: 0, storedValues: 0 }, dismissals: [], states }, stateEvidence }) as unknown as RunData;

type StateRow = { html: string; tabStop: boolean | null; states?: string[]; capturedOn?: string[]; seenAt: string[]; screenshots?: string[] };
type ClickableResult = { elementsExamined: number; uniqueElements: number; statesExamined: Record<string, unknown>[]; rows: StateRow[] };
const clickableIn = (run: RunData): ClickableResult => (controls(run, "2.1.1") as { clickableNotFocusable: ClickableResult }).clickableNotFocusable;
const clickableDiv = (path: string, html: string, text = "") => element("div", path, { html, text, signals: ["click-listener"], tabindex: null, focusable: false, ax: { role: "generic", name: "", description: null, ignored: false, properties: {} } });
const tabStopAt = (path: string) => element("div", path, { index: 0, inViewport: true, focusPixelShare: 0.1, coveredBy: null, outline: "auto", href: null });
/** A Tab walk in a state; a completed one came back to its first stop unless it says otherwise. */
const walk = (outcome: string, ...paths: string[]) => ({ outcome, ...(outcome === "completed" ? { completedBy: "back-at-first-stop" } : {}), stopCount: paths.length, stops: paths.map(tabStopAt), stateStillReachedBefore: true, stateStillReachedAfterwards: true });

test("a clickable that only appears in a state of the site model is a row, with its Tab stop from the walk in that state", () => {
  const banner = clickableDiv("#banner", '<div class="banner"></div>');
  const close = clickableDiv("#chat-sluit", '<div class="chat-sluit"></div>');
  const send = clickableDiv("#chat-send", '<div class="chat-send"></div>');
  const first = page("P1", "https://site.nl/", { clickables: [banner] });
  const run = withStates(runOf(first), [capturedState("component-chat", { files: { screenshot: "site-states/component-chat/screenshot.png", screenshotFullPage: "site-states/component-chat/screenshot-full.png" } }), capturedState("component-old")], {
    "component-chat": { facts: { controls: [], links: [], clickables: [banner, close, send] }, tabwalk: walk("completed", "#chat-send") },
    "component-old": {},
  });
  const result = clickableIn(run);
  assert.equal(result.rows.filter((row) => row.html.includes("banner")).length, 1, "what was there on load stays one row of the page");
  assert.equal(result.rows.find((row) => row.html.includes("banner"))!.states, undefined);
  assert.deepEqual(
    result.rows.filter((row) => row.states).map((row) => [row.html, row.tabStop, row.states, row.capturedOn, row.seenAt, row.screenshots]),
    [
      ['<div class="chat-sluit"></div>', false, ["component-chat"], ["P1"], ["1280x800"], ["site-states/component-chat/screenshot.png", "site-states/component-chat/screenshot-full.png"]],
      ['<div class="chat-send"></div>', true, ["component-chat"], ["P1"], ["1280x800"], ["site-states/component-chat/screenshot.png", "site-states/component-chat/screenshot-full.png"]],
    ],
  );
  assert.deepEqual(result.statesExamined, [{ state: "component-chat", tabWalk: "completed (back-at-first-stop)", walksBack: "niet gemeten", sawAllOfState: true, newClickables: 2 }], "a state from an older run without clickables is not examined");
  assert.equal(result.elementsExamined, 4);
  assert.equal(result.uniqueElements, 3);
});

test("a page clickable whose path shifted in a state is not a row of the state", () => {
  // The chat window was put in front of the other divs of body: every nth-of-type behind it moved one up.
  const onLoad = [clickableDiv("body > div:nth-of-type(1)", '<div class="tegel">', "Afval"), clickableDiv("body > div:nth-of-type(2)", '<div class="tegel">', "Paspoort")];
  const inState = [clickableDiv("body > div:nth-of-type(1)", '<div class="chat-sluit">'), clickableDiv("body > div:nth-of-type(2)", '<div class="tegel">', "Afval"), clickableDiv("body > div:nth-of-type(3)", '<div class="tegel">', "Paspoort")];
  const run = withStates(runOf(page("P1", "https://site.nl/", { clickables: onLoad })), [capturedState("component-chat")], { "component-chat": { facts: { controls: [], links: [], clickables: inState }, tabwalk: walk("completed") } });
  const result = clickableIn(run);
  assert.deepEqual(result.rows.filter((row) => row.states).map((row) => row.html), ['<div class="chat-sluit">']);
  assert.equal((result.statesExamined[0] as { newClickables: number }).newClickables, 1);
  // An element of the page whose class changed when the state opened is still the element of the page.
  const toggled = withStates(runOf(page("P1", "https://site.nl/", { clickables: [clickableDiv("#menu", '<div id="menu">', "Menu")] })), [capturedState("component-menu")], { "component-menu": { facts: { controls: [], links: [], clickables: [clickableDiv("#menu", '<div id="menu" class="open">', "Menu")] }, tabwalk: walk("completed") } });
  assert.deepEqual(clickableIn(toggled).rows.filter((row) => row.states), []);
});

test("a state on a page outside the sample is compared with every page and named by its address", () => {
  const close = clickableDiv("#chat-sluit", '<div class="chat-sluit">');
  const pages = [page("P1", "https://site.nl/", { clickables: [clickableDiv("#a", '<div class="banner">')] }), page("P2", "https://site.nl/contact", { clickables: [clickableDiv("#b", '<div class="kaart">')] })];
  const run = withStates(runOf(...pages), [capturedState("component-chat", { url: "https://site.nl/elders" })], { "component-chat": { facts: { controls: [], links: [], clickables: [close, clickableDiv("#x", '<div class="kaart">')] }, tabwalk: walk("completed") } });
  const rows = clickableIn(run).rows.filter((row) => row.states);
  assert.deepEqual(rows.map((row) => [row.html, row.capturedOn]), [['<div class="chat-sluit">', ["https://site.nl/elders"]]], "what another page had on load is no row; the state is named by its address");
  // The same path on a page of the sample is another element: a state is compared with its own page.
  const other = page("P2", "https://site.nl/contact", { clickables: [clickableDiv("#chat-sluit", '<div class="iets-anders">')] });
  const own = withStates(runOf(page("P1", "https://site.nl/", { clickables: [] }), other), [capturedState("component-chat")], { "component-chat": { facts: { controls: [], links: [], clickables: [close] }, tabwalk: walk("completed") } });
  assert.deepEqual(clickableIn(own).rows.find((row) => row.html.includes("chat-sluit"))?.states, ["component-chat"]);
});

test("a state at a narrow window says so, and one element in two states keeps a row per Tab stop", () => {
  const close = clickableDiv("#chat-sluit", '<div class="chat-sluit">');
  const run = withStates(runOf(page("P1", "https://site.nl/", { clickables: [] })), [capturedState("component-chat"), capturedState("component-chat-smal", { viewport: { width: 320, height: 256 } }), capturedState("process-chat", { viewport: { width: 800, height: 1280 } })], {
    "component-chat": { facts: { controls: [], links: [], clickables: [close] }, tabwalk: walk("completed", "#chat-sluit") },
    "component-chat-smal": { facts: { controls: [], links: [], clickables: [close] }, tabwalk: walk("completed") },
    "process-chat": { facts: { controls: [], links: [], clickables: [close] }, tabwalk: walk("completed") },
  });
  assert.deepEqual(
    clickableIn(run).rows.map((row) => [row.tabStop, row.states, row.seenAt]),
    [
      [true, ["component-chat"], ["1280x800"]],
      [false, ["component-chat-smal", "process-chat"], ["320x256", "800x1280"]],
    ],
  );
});

test("a Tab walk that did not go round says nothing about an element it did not reach", () => {
  const close = clickableDiv("#chat-sluit", '<div class="chat-sluit">');
  const send = clickableDiv("#chat-send", '<div class="chat-send">');
  const back = { walks: [{ key: "Shift+Tab", from: null, outcome: "completed", stops: [{ index: 0, tag: "div", text: "", where: "#chat-send", region: null, roleAttr: null }] }] };
  const run = withStates(runOf(page("P1", "https://site.nl/", { clickables: [] })), [capturedState("component-chat"), capturedState("component-faq")], {
    "component-chat": { facts: { controls: [], links: [], clickables: [close, send] }, tabwalk: walk("limit-reached", "#elders") },
    "component-faq": { facts: { controls: [], links: [], clickables: [clickableDiv("#faq", '<div class="faq">')] }, focusCovered: back },
  });
  const result = clickableIn(run);
  assert.deepEqual(result.rows.map((row) => [row.html, row.tabStop]), [['<div class="chat-sluit">', null], ['<div class="chat-send">', null], ['<div class="faq">', null]]);
  assert.deepEqual(
    result.statesExamined.map((state) => [state.state, state.tabWalk, state.walksBack]),
    [["component-chat", "limit-reached", "niet gemeten"], ["component-faq", "niet gemeten", ["Shift+Tab: completed"]]],
    "a walk back alone is no walk forward",
  );
  const unwalked = withStates(runOf(page("P1", "https://site.nl/", { clickables: [] })), [capturedState("component-chat")], { "component-chat": { facts: { controls: [], links: [], clickables: [close] } } });
  assert.equal(clickableIn(unwalked).rows[0]!.tabStop, null, "without a Tab walk in the state, nothing is said about a Tab stop");
});

test("an element only the state has that got focus is a Tab stop, also when the state closed later, and a walk back from a second opening finds it by place and text", () => {
  const close = clickableDiv("#ember412 > div", '<div class="chat-sluit">', "Sluiten");
  const closedAfter = { ...walk("completed", "#ember412 > div"), stateStillReachedAfterwards: false };
  const rowOf = (evidence: Record<string, unknown>) => clickableIn(withStates(runOf(page("P1", "https://site.nl/", { clickables: [] })), [capturedState("component-chat")], { "component-chat": { facts: { controls: [], links: [], clickables: [close] }, ...evidence } })).rows[0]!;
  (closedAfter.stops[0] as Record<string, unknown>).text = "Sluiten";
  assert.equal(rowOf({ tabwalk: closedAfter }).tabStop, true, "focus on it proves the state was open then");
  const backWalk = { walks: [{ key: "Shift+Tab", from: null, outcome: "limit-reached", stops: [{ index: 0, tag: "div", text: "Sluiten", where: "#ember977 > div", region: null, roleAttr: null }] }], stateStillReachedAfterwards: true };
  assert.equal(rowOf({ tabwalk: walk("limit-reached"), focusCovered: backWalk }).tabStop, true, "a generated id differs in the second opening");
});

test("one element in two states with a class that says it is open is one row", () => {
  const plain = clickableDiv("#chat > div", '<div class="chat-sluit">', "Sluiten");
  const open = clickableDiv("#chat > div", '<div class="chat-sluit is-open" style="opacity: 1">', "Sluiten");
  const run = withStates(runOf(page("P1", "https://site.nl/", { clickables: [] })), [capturedState("component-chat"), capturedState("process-chat")], { "component-chat": { facts: { controls: [], links: [], clickables: [plain] }, tabwalk: walk("completed") }, "process-chat": { facts: { controls: [], links: [], clickables: [open] }, tabwalk: walk("completed") } });
  assert.deepEqual(clickableIn(run).rows.map((row) => row.states), [["component-chat", "process-chat"]]);
});

test("a state that adds many clickables gives at most 30 rows, the ones where the page had nothing first, and names what it left out", () => {
  // A page that the state rebuilt: 34 shifted clickables whose path the page had, then the close button of the chat at the end of body.
  // Class names without digits: a number counts as 0 and would make them one element.
  const word = (index: number) => String.fromCharCode(97 + Math.floor(index / 26), 97 + (index % 26));
  const onLoad = Array.from({ length: 34 }, (_, index) => clickableDiv(`body > div:nth-of-type(${index + 1})`, `<div class="oud-${word(index)}">`));
  const shifted = Array.from({ length: 34 }, (_, index) => clickableDiv(`body > div:nth-of-type(${index + 1})`, `<div class="nieuw-${word(index)}">`));
  const close = clickableDiv("body > div:nth-of-type(35)", '<div class="chat-sluit">');
  const run = withStates(runOf(page("P1", "https://site.nl/", { clickables: onLoad })), [capturedState("component-chat")], { "component-chat": { facts: { controls: [], links: [], clickables: [...shifted, close] }, tabwalk: walk("completed") } });
  const result = clickableIn(run);
  const inState = result.rows.filter((row) => row.states);
  assert.equal(inState.length, 30);
  assert.equal(inState[0]!.html, '<div class="chat-sluit">', "the element at a place the page did not have is kept");
  const state = result.statesExamined[0] as { newClickables: number; leftOut: number; leftOutHtml: string[]; collectorLimitReached?: boolean };
  assert.deepEqual([state.newClickables, state.leftOut, state.leftOutHtml], [35, 5, ['<div class="nieuw-bd">', '<div class="nieuw-be">', '<div class="nieuw-bf">', '<div class="nieuw-bg">', '<div class="nieuw-bh">']]);
  assert.equal(state.collectorLimitReached, undefined);
  const full = Array.from({ length: 150 }, (_, index) => clickableDiv(`#v${index}`, `<div class="v-${index}">`));
  const capped = withStates(runOf(page("P1", "https://site.nl/", { clickables: [] })), [capturedState("component-chat")], { "component-chat": { facts: { controls: [], links: [], clickables: full }, tabwalk: walk("completed") } });
  assert.equal(clickableIn(capped).statesExamined[0]!.collectorLimitReached, true, "the browser collects 150 at most, so more can stand further on");
});

test("a close button without text is the one of the page only under the same parent", () => {
  const cookieCross = element("span", "#cookies > span", { html: '<span class="sluit">', text: "", signals: ["click-listener"], tabindex: null, focusable: false, ax: { role: "generic", name: "", ignored: false, properties: {} } });
  const dialogCross = element("span", "#dialoog > span", { html: '<span class="sluit">', text: "", signals: ["click-listener"], tabindex: null, focusable: false, ax: { role: "generic", name: "", ignored: false, properties: {} } });
  const run = withStates(runOf(page("P1", "https://site.nl/", { clickables: [cookieCross] })), [capturedState("component-dialoog")], { "component-dialoog": { facts: { controls: [], links: [], clickables: [cookieCross, dialogCross] }, tabwalk: walk("completed") } });
  assert.deepEqual(clickableIn(run).rows.filter((row) => row.states).map((row) => [row.html, row.states]), [['<span class="sluit">', ["component-dialoog"]]]);
  // The same cross under the same parent, only one sibling further: the cross of the page.
  const shifted = element("span", "#cookies > span:nth-of-type(2)", { html: '<span class="sluit">', text: "", signals: ["click-listener"], tabindex: null, focusable: false, ax: { role: "generic", name: "", ignored: false, properties: {} } });
  const same = withStates(runOf(page("P1", "https://site.nl/", { clickables: [cookieCross] })), [capturedState("component-banner")], { "component-banner": { facts: { controls: [], links: [], clickables: [shifted] }, tabwalk: walk("completed") } });
  assert.deepEqual(clickableIn(same).rows.filter((row) => row.states), []);
  // An empty element at the place of another empty one is not the same: the place counts only with text.
  const other = withStates(runOf(page("P1", "https://site.nl/", { clickables: [clickableDiv("body > div:nth-of-type(1)", '<div class="tegel">')] })), [capturedState("component-chat")], { "component-chat": { facts: { controls: [], links: [], clickables: [clickableDiv("body > div:nth-of-type(1)", '<div class="chat-sluit">')] }, tabwalk: walk("completed") } });
  assert.equal(clickableIn(other).rows.filter((row) => row.states).length, 1);
});

test("a walk that left the document from the middle of a state, or ran after the state closed, does not make a clickable no Tab stop", () => {
  const close = clickableDiv("#chat-sluit", '<div class="chat-sluit">');
  const tabStopOf = (evidence: Record<string, unknown>) => clickableIn(withStates(runOf(page("P1", "https://site.nl/", { clickables: [] })), [capturedState("component-chat")], { "component-chat": { facts: { controls: [], links: [], clickables: [close] }, ...evidence } })).rows[0]!.tabStop;
  const leftDocument = { ...walk("completed"), completedBy: "left-document", initialFocus: null };
  const back = (outcome: string, held: boolean | null = true) => ({ walks: [{ key: "Shift+Tab", from: null, outcome, ...(outcome === "completed" ? { completedBy: "left-document" } : {}), stops: [] }], stateStillReachedAfterwards: held });
  assert.equal(tabStopOf({ tabwalk: leftDocument }), null, "only what came after the start was walked");
  assert.equal(tabStopOf({ tabwalk: leftDocument, focusCovered: back("completed") }), false, "with the walk back round too, all of the state was walked");
  assert.equal(tabStopOf({ tabwalk: leftDocument, focusCovered: back("limit-reached") }), null);
  assert.equal(tabStopOf({ tabwalk: leftDocument, focusCovered: back("completed", false) }), null, "a walk back after which the state was closed does not count");
  assert.equal(tabStopOf({ tabwalk: { ...walk("completed"), stateStillReachedBefore: false } }), null, "the state had closed before the walk");
  assert.equal(tabStopOf({ tabwalk: { ...walk("completed"), stateStillReachedAfterwards: false } }), null, "the state closed during the walk");
  const older = { outcome: "completed", stopCount: 0, stops: [] };
  assert.equal(tabStopOf({ tabwalk: older }), null, "an older walk does not say how it completed");
  assert.equal(tabStopOf({ tabwalk: { ...walk("completed"), stateStillReachedBefore: undefined, stateStillReachedAfterwards: undefined }, heldAfterZoom200: false }), null, "in an older run, a state closed by the measurement before the walk");
  assert.equal(tabStopOf({ tabwalk: { ...walk("completed"), stateStillReachedBefore: undefined, stateStillReachedAfterwards: undefined }, heldAfterZoom200: true }), false);
});

test("visible text and name are set side by side for every link and control, per window and per state", () => {
  const named = (tag: string, path: string, text: string, name: string, extra: Record<string, unknown> = {}) => element(tag, path, { text, ax: { role: tag === "a" ? "link" : "button", name, ignored: false, properties: {} }, ...extra });
  const wide = [named("a", "#home", "Home", "Home"), named("a", "#more", "Lees meer", "Lees meer over afval"), named("a", "#x", "Contact", "Stuur een bericht")];
  const first = page("P1", "https://site.nl/", { links: wide, controls: [named("button", "#zoek", "", "Zoeken"), element("input", "#q", { type: "text", text: "getypt", labelText: "Zoekterm", ax: { role: "textbox", name: "Zoekterm", ignored: false, properties: {} } })] }, { smallest: { viewport: { width: 320, height: 640 }, targets: [], links: [named("a", "#home", "Home", "Home")], controls: [named("button", "#menuknop", "Menu", "Open navigatie")], textspacing: {} } });
  const run = withStates(runOf(first), [capturedState("component-menu")], { "component-menu": { facts: { links: [named("a", "#sub", "Afval", "Afval"), named("a", "#verborgen", "Achter het venster", "Achter het venster", { ax: { role: "link", name: "x", ignored: true, properties: {} } })], controls: [named("button", "#sluit", "Sluiten", "Menu sluiten")] } } });
  const found = labelInName(run, "2.5.3") as { examined: { standardWindow: { elements: number }; width320: { elements: number }; states: { state: string; elements: number }[] }; totals: Record<string, number>; notContained: { visibleText: string; accessibleName: string; views: string[] }[]; noVisibleText: { accessibleName: string }[]; contained: { visibleText: string; views: string[] }[]; equal: string[] };
  assert.deepEqual([found.examined.standardWindow.elements, found.examined.width320.elements, found.examined.states], [5, 2, [{ state: "component-menu", capturedOn: "P1", elements: 2 }]], "what is hidden from assistive technology behind a dialog is not counted");
  assert.deepEqual(found.notContained.map((row) => [row.visibleText, row.accessibleName, row.views]), [["Menu", "Open navigatie", ["320 breed"]], ["Contact", "Stuur een bericht", ["standaard"]]], "the menu button that only exists at 320 wide is compared there");
  assert.deepEqual(found.contained.map((row) => [row.visibleText, row.views]), [["Lees meer", ["standaard"]], ["Sluiten", ["component-menu"]]]);
  assert.deepEqual(found.noVisibleText.map((row) => row.accessibleName), ["Zoeken"]);
  assert.deepEqual(found.equal, ["Afval [link, alleen component-menu]", "Home [link]", "Zoekterm [control]"], "a field is compared by its label, not by what was typed in it");
});

test("contrast rows say in which window they were seen, and the text under the pointer and in each state is there", () => {
  const measured = (foreground: string, ratio: number, outcome: string) => ({ text: "Tekst", tag: "p", region: "main", where: `#t${foreground}`, box, fontSizePx: 16, bold: false, foreground, background: "#ffffff", ratio, required: 4.5, outcome, reason: null });
  const first = page("P1", "https://site.nl/", {});
  const entry = (scheme: string, width: number | undefined, measurements: unknown[]) => ({ url: first.item.url, slug: first.item.slug, scheme, ...(width ? { width } : {}), measurements, controls: [], graphics: [] });
  const run = withStates({ ...runOf(first), contrast: [entry("light", undefined, [measured("#111111", 18, "passed")]), entry("dark", undefined, []), entry("light", 320, [measured("#111111", 18, "passed"), measured("#999999", 2.8, "failed")]), entry("dark", 320, [])], states: { examined: {}, hoverCoverage: { limit: 150, found: 3, examined: 2, notExamined: 1, notExaminedExamples: [{ page: "P1", control: 'a "Rest" [main]' }] }, hoverContrast: [{ page: "P1", control: 'a "Meer" [main]', where: "#meer", trigger: "hover", texts: [{ text: "Meer", foreground: "#c8c8c8", background: "#ffffff", ratio: 1.6, required: 4.5, outcome: "failed", reason: null }] }, { page: "P1", control: 'a "Meer" [main]', where: "#meer", trigger: "focus", texts: [{ text: "Meer", foreground: "#111111", background: "#ffffff", ratio: 18, required: 4.5, outcome: "passed", reason: null }] }] } } as unknown as RunData, [capturedState("component-menu", { contrastDark: { measured: 2, failed: 1, cantTell: 0 } }), capturedState("component-zoek", { variantsNotReached: [{ variant: "contrastDark", reasonNl: "stap 1 vond het element niet" }] })], { "component-menu": { contrast: { measurements: [] }, contrastDark: { measurements: [measured("#444444", 2.1, "failed"), { ...measured("#555555", 2, "failed"), behindOverlay: "#laag" }] } } });
  const found = contrast(run, "1.4.3") as { pagesMeasured: Record<string, Record<string, number>>; failed: { foreground: string; windows: string[] }[]; lowestPassing: { windows: string[] }[]; states: { state: string; dark: unknown; failedDark: { foreground: string }[]; darkNotMeasuredNl?: string }[]; hoverAndFocus: { controlsMeasured: number; controlsNotExamined: number; totals: Record<string, number>; failed: { trigger: string; foreground: string; examples: { control: string }[] }[] } };
  assert.deepEqual(found.pagesMeasured, { standardWindow: { light: 1, dark: 1 }, width320: { light: 1, dark: 1 } });
  assert.deepEqual(found.failed.map((row) => [row.foreground, row.windows]), [["#999999", ["320 breed"]]], "a colour that only shows at 320 wide");
  assert.deepEqual(found.lowestPassing[0]!.windows, ["standaard", "320 breed"], "the same colours at both widths are one row");
  assert.deepEqual(found.states.map((row) => [row.state, row.dark, row.failedDark.map((entry) => entry.foreground), row.darkNotMeasuredNl]), [["component-menu", { measured: 2, failed: 1, cantTell: 0 }, ["#444444"], undefined], ["component-zoek", null, [], "stap 1 vond het element niet"]], "text behind a layer is left out, and a state that did not open on dark says why");
  assert.deepEqual([found.hoverAndFocus.controlsMeasured, found.hoverAndFocus.controlsNotExamined, found.hoverAndFocus.totals.failed, found.hoverAndFocus.totals.passed], [1, 1, 1, 1]);
  assert.deepEqual(found.hoverAndFocus.failed.map((row) => [row.trigger, row.foreground, row.examples[0]!.control]), [["hover", "#c8c8c8", 'a "Meer" [main]']]);
  assert.equal((contrast({ ...runOf(first), contrast: [] } as unknown as RunData, "1.4.3") as { hoverAndFocus: { examined: boolean } }).hoverAndFocus.examined, false);
});

test("text spacing is reported at 320 wide and per state, and a state that no longer opens with it is named", () => {
  const cut = element("button", "#knop", { text: "Afspraak maken", textOverflow: "clip" });
  const spacing = { shadowRootsStyled: 0, clippedBefore: 0, newlyClipped: [], horizontalScrollAfter: false, textWithoutSpacingCount: 0 };
  const first = page("P1", "https://site.nl/", {}, { textspacing: spacing, smallest: { viewport: { width: 320, height: 640 }, targets: [], links: [], controls: [], textspacing: { ...spacing, newlyClipped: [cut] } } });
  const run = withStates(runOf(first), [capturedState("component-menu"), capturedState("component-hulp"), capturedState("component-oud")], { "component-menu": { textSpacing: { ...spacing, newlyClipped: [cut], appliedBeforeOpening: true, reachedWithSpacing: true, stateStillReachedAfterwards: true } }, "component-hulp": { textSpacing: { appliedBeforeOpening: true, reachedWithSpacing: false, reasonNl: "na de stappen geldt de postconditie niet" } }, "component-oud": { textSpacing: { ...spacing, stateStillReachedAfterwards: false } } });
  const found = textSpacing(run, "1.4.12") as { newlyClippedText: unknown[]; at320: { examined: boolean; pagesExamined: number; newlyClippedText: { text: string; pages: string }[] }; states: { state: string; appliedBeforeOpening?: boolean; openedWithSpacing?: boolean | null; notOpenedNl?: string; newlyClippedText?: { text: string }[]; screenshot?: string }[] };
  assert.deepEqual(found.newlyClippedText, []);
  assert.deepEqual([found.at320.examined, found.at320.pagesExamined, found.at320.newlyClippedText.map((row) => [row.text, row.pages])], [true, 1, [["Afspraak maken", "P1"]]]);
  assert.deepEqual(found.states.map((row) => [row.state, row.appliedBeforeOpening, row.openedWithSpacing, row.newlyClippedText?.length ?? null]), [["component-menu", true, true, 1], ["component-hulp", true, false, null], ["component-oud", false, null, 0]], "an older run forced the spacing after opening, and says so");
  assert.equal(found.states[1]!.notOpenedNl, "na de stappen geldt de postconditie niet");
  assert.equal(found.states[0]!.screenshot, "site-states/component-menu/textspacing.png");
  assert.equal((textSpacing(runOf(page("P1", "https://site.nl/", {}, { textspacing: spacing })), "1.4.12") as { at320: { examined: boolean } }).at320.examined, false);
});

test("the dossier says what the press probe and the key probe examined and what they left out", () => {
  const first = page("P1", "https://site.nl/", { listeners: {} });
  const coverage = { limit: 300, kindsFound: 3, examined: 2, goneBeforePress: [], notExamined: 1, notExaminedExamples: [{ page: "P1", control: 'button "Rest" [main]' }], pagesWithOwnListener: ["P1"], pagesWithOnlyDelegatedListener: [], pagesWithoutListener: 0 };
  const states = { examined: { downEventTargets: 2 }, downEventCoverage: coverage, downEvents: [{ page: "P1", control: 'input "" [main]', kind: "input[checkbox]", via: "own", listenerOn: "label", changeOnDown: "toestand gewijzigd: #cb1: checked=false -> checked=true", changeAfterReleaseElsewhere: null, undoneByReleasingElsewhere: false, effectOnDown: ["toestand"] }], singleKeys: { pagesExamined: 1, keysPressed: ["a"], reactions: [], states: [{ state: "component-zoek", examined: true, reasonNl: null, focusAfterOpening: "input #q", focusTakenOutOfTextField: true, keysPressed: 42, reactions: [{ key: "k", change: "toestand gewijzigd" }] }] } };
  const run = withStates({ ...runOf(first), states } as unknown as RunData, [capturedState("component-zoek")], {});
  const probe = (pointer(run, "2.5.2") as { downEventProbe: { targetsExamined: number; coverage: typeof coverage; actedOnDown: { effectOnDown: string[] }[] } }).downEventProbe;
  assert.deepEqual([probe.targetsExamined, probe.coverage.kindsFound, probe.coverage.notExamined, probe.coverage.notExaminedExamples.length], [2, 3, 1, 1]);
  assert.deepEqual(probe.actedOnDown[0]!.effectOnDown, ["toestand"]);
  const older = (pointer({ ...run, states: { ...states, downEventCoverage: undefined } } as unknown as RunData, "2.5.2") as { downEventProbe: { coverage: { note: string } } }).downEventProbe;
  assert.match(older.coverage.note, /stopte na 40 soorten/);
  const keys = singleKeys(run, "2.1.4") as { states: { state: string; reactions: { key: string }[] }[] };
  assert.deepEqual(keys.states.map((row) => [row.state, row.reactions.map((reaction) => reaction.key)]), [["component-zoek", ["k"]]]);
  assert.equal((singleKeys({ ...run, states: { ...states, singleKeys: { ...states.singleKeys, states: undefined } } } as unknown as RunData, "2.1.4") as { states: { examined: boolean } }).states.examined, false);
});

test("focus measured in the narrow window and in each state reaches the focus tables, with where it was seen and its crop (#829)", () => {
  const stop = (path: string, extra: Record<string, unknown> = {}) => element("a", path, { index: 0, inViewport: true, visible: true, focusPixelShare: 0.2, clipVerified: true, coveredBy: null, outline: "auto 5px", href: "/", text: path, ...extra });
  const walk = (stops: unknown[], extra: Record<string, unknown> = {}) => ({ outcome: "completed", stopCount: stops.length, stops, ...extra });
  const first = page("P1", "https://site.nl/", {}, {
    scrollRegions: [],
    tabwalk: walk([stop("#logo", { focusPixelShare: 0.001, focusScreenshot: "probes/focus/001.png" }), stop("#contact", { focusPixelShare: 0 })]),
    tabwalkDark: null,
    // In the narrow window the same logo, at a path shifted by a banner, has no visible focus either, and a link in the closed menu gets focus while hidden.
    tabwalkNarrow: walk([stop("#banner + #logo", { text: "#logo", focusPixelShare: 0.002, focusScreenshot: "probes/focus-narrow/001.png" }), stop("#menu-link", { visible: false, focusScreenshot: "probes/focus-narrow/002.png" }), stop("#onder", { coveredBy: ["header"] })], { outcome: "navigated-on-focus", focusThrownAwayBy: [{ where: "#weg", tag: "a", text: "Weg", afterStop: 1 }] }),
  });
  const sluit = stop("#sluit", { focusPixelShare: 0, indicatorRatio: 1.5, indicatorColour: "#eeeeee", indicatorOver: "#ffffff", focusScreenshot: "site-states/component-menu/focus/001.png" });
  const run = withStates(runOf(first), [capturedState("component-menu"), capturedState("component-dicht")], {
    // The walk left the menu and went on through the page: the contact link is a row of the page, not of the state.
    "component-menu": { contrast: { measurements: [], controls: [], graphics: [] }, tabwalk: walk([sluit, stop("#contact", { focusPixelShare: 0 }), stop("#bewogen", { clipVerified: false, focusPixelShare: null, focusNotMeasured: "verschoven" })], { stateStillReachedAfterwards: true, focusThrownAwayBy: [{ where: "#weg", tag: "a", text: "Weg", afterStop: 0 }] }) },
    // A state that was closed after the walk says nothing about itself.
    "component-dicht": { contrast: { measurements: [], controls: [], graphics: [] }, tabwalk: walk([stop("#elders", { focusPixelShare: 0 })], { stateStillReachedAfterwards: false }) },
  });
  type Row = { where: string; seenAt: string[]; screenshot: string | null; reason?: string; elsewhere?: { seenAt: string; pixelShare: number; screenshot: string }[] };
  const found = keyboard(run, "2.4.7") as { noVisibleFocusChange: Row[]; focusOnElementThatIsNotVisible: Row[]; focusNotMeasured: Row[]; focusCoveredByOtherContent: Row[]; focusThrownAwayBy: { where: string; seenAt: string[] }[]; tabStopsExaminedElsewhere: { narrowWindow: number; states: number }; stateWalksLeftOut: { state: string; reasonNl: string }[] };
  assert.deepEqual(found.noVisibleFocusChange.map((row) => [row.where, row.seenAt, row.screenshot]), [["#contact", ["standaard"], null], ["#logo", ["standaard", "360 breed"], "pages/P1/probes/focus/001.png"], ["#sluit", ["component-menu"], "site-states/component-menu/focus/001.png"]]);
  assert.deepEqual(found.noVisibleFocusChange[1]!.elsewhere, [{ seenAt: "360 breed", pixelShare: 0.002, screenshot: "pages/P1/probes/focus-narrow/001.png" }], "the narrow crop is there to open as well");
  assert.deepEqual(found.focusOnElementThatIsNotVisible.map((row) => [row.where, row.seenAt]), [["#menu-link", ["360 breed"]]]);
  assert.deepEqual(found.focusNotMeasured.map((row) => [row.where, row.reason]), [["#bewogen", "niet gemeten in toestand component-menu: verschoven"]]);
  assert.deepEqual(found.focusCoveredByOtherContent.map((row) => [row.where, row.seenAt]), [["#onder", ["360 breed"]]]);
  assert.deepEqual(found.focusThrownAwayBy.map((row) => [row.where, row.seenAt]), [["#weg", ["360 breed", "component-menu"]]]);
  assert.deepEqual(found.tabStopsExaminedElsewhere, { narrowWindow: 3, states: 3 });
  assert.deepEqual(found.stateWalksLeftOut.map((row) => row.state), ["component-dicht"]);
  const indicators = (uiContrast({ ...run, contrast: [] } as unknown as RunData, "1.4.11") as { focusIndicators: { below3to1: { seenAt: string[]; screenshot: string }[] } }).focusIndicators;
  assert.deepEqual(indicators.below3to1.map((row) => [row.seenAt, row.screenshot]), [[["component-menu"], "site-states/component-menu/focus/001.png"]]);
  const changes = (focusChanges(run, "3.2.1") as { tabWalk: { pagesWhereFocusNavigated: { page: string; seenAt: string; at: string }[] } }).tabWalk;
  assert.deepEqual(changes.pagesWhereFocusNavigated, [{ page: "P1", seenAt: "360 breed", at: "#onder" }]);
});

test("a state walk that navigates on a stop of the page is a row of the page, and other places of a row are capped (#829)", () => {
  const stop = (path: string, extra: Record<string, unknown> = {}) => element("button", path, { index: 0, inViewport: true, visible: true, focusPixelShare: 0, clipVerified: true, coveredBy: null, outline: "none", text: "", ...extra });
  const walk = (stops: unknown[], extra: Record<string, unknown> = {}) => ({ outcome: "completed", stopCount: stops.length, stops, stateStillReachedAfterwards: true, ...extra });
  const home = (index: number) => element("a", "#home", { index, inViewport: true, focusPixelShare: 0.3, clipVerified: true, coveredBy: null, outline: "auto", text: "Home" });
  // Two buttons with only an icon and no name: told apart by their place.
  const first = page("P1", "https://site.nl/", {}, { scrollRegions: [], tabwalkDark: null, tabwalk: walk([stop("#icoon-a"), stop("#icoon-b"), home(2)]) });
  const ids = ["s1", "s2", "s3", "s4", "s5", "s6", "s7"];
  const zoek = () => walk([stop("#zoek", { ariaLabel: "Zoeken", ax: { role: "button", name: "Zoeken", ignored: false, properties: {} } })]);
  const states: Record<string, unknown> = Object.fromEntries(ids.map((id) => [id, { contrast: { measurements: [], controls: [], graphics: [] }, tabwalk: zoek() }]));
  states["s1"] = { contrast: { measurements: [], controls: [], graphics: [] }, tabwalk: walk([home(0)], { outcome: "navigated-on-focus", stateStillReachedAfterwards: false }) };
  const run = withStates(runOf(first), ids.map((id) => capturedState(id)), states);
  const found = keyboard(run, "2.4.7") as { noVisibleFocusChange: { where: string; seenAt: string[]; elsewhere?: unknown[]; elsewhereCount?: number }[] };
  assert.deepEqual(found.noVisibleFocusChange.map((row) => row.where), ["#icoon-a", "#icoon-b", "#zoek"]);
  const searched = found.noVisibleFocusChange[2]!;
  assert.deepEqual([searched.seenAt.length, searched.elsewhere?.length, searched.elsewhereCount], [6, 5, undefined], "five other places fit");
  const more = withStates(runOf(first), [...ids, "s8"].map((id) => capturedState(id)), { ...states, s8: { contrast: { measurements: [], controls: [], graphics: [] }, tabwalk: zoek() } });
  const capped = (keyboard(more, "2.4.7") as { noVisibleFocusChange: { elsewhere?: unknown[]; elsewhereCount?: number }[] }).noVisibleFocusChange[2]!;
  assert.deepEqual([capped.elsewhere?.length, capped.elsewhereCount], [5, 6]);
  const changes = (focusChanges(run, "3.2.1") as { tabWalk: { pagesWhereFocusNavigated: unknown[] } }).tabWalk;
  assert.deepEqual(changes.pagesWhereFocusNavigated, [], "the home link navigated from the state, and the page walk had it too");
});

test("non-text contrast at 320 wide and in each state is in the tables, without the page behind a state (#829)", () => {
  const control = (where: string, edge: string, outcome: string, extra: Record<string, unknown> = {}) => ({ tag: "button", text: "Menu", region: "header", where, box, outside: "#ffffff", edge, fill: "#ffffff", edgeRatio: outcome === "duidelijk" ? 4 : 1.2, fillRatio: 1, outcome, ...extra });
  const first = page("P1", "https://site.nl/", {});
  const entry = (scheme: string, width: number | undefined, controls: unknown[]) => ({ url: first.item.url, slug: first.item.slug, scheme, ...(width ? { width } : {}), measurements: [], controls, graphics: [] });
  const run = withStates(
    { ...runOf(first), contrast: [entry("light", undefined, [control("#zoek", "#dddddd", "kandidaat"), control("#logo", "#000000", "duidelijk")]), entry("light", 320, [control("#zoek", "#dddddd", "kandidaat"), control("#menuknop", "#eeeeee", "kandidaat")]), entry("dark", undefined, [])] } as unknown as RunData,
    [capturedState("component-menu")],
    // In the state the search button lies under the dimming layer, and the logo is the page as it was: both left out. The close button is new.
    { "component-menu": { contrast: { measurements: [], controls: [control("#zoek", "#777777", "kandidaat", { behindOverlay: "#laag" }), control("#logo", "#000000", "duidelijk"), control("#sluit", "#f0f0f0", "kandidaat")], graphics: [] }, contrastDark: { measurements: [], controls: [control("#sluit", "#111111", "kandidaat")], graphics: [] } } },
  );
  const found = uiContrast(run, "1.4.11") as { statesMeasured: { light: number; dark: number }; controls: { totals: Record<string, number>; totalsAllWindows: Record<string, number>; candidates: { where: string; scheme: string; windows: string[]; occurrences: number; standardOccurrences?: number }[]; clearExamples: { windows: string[]; occurrences: number }[] } };
  assert.deepEqual(found.controls.candidates.map((row) => [row.where, row.scheme, row.windows, row.occurrences]), [
    ["#sluit", "dark", ["component-menu"], 1],
    ["#zoek", "light", ["standaard", "320 breed"], 2],
    ["#menuknop", "light", ["320 breed"], 1],
    ["#sluit", "light", ["component-menu"], 1],
  ]);
  assert.deepEqual(found.controls.clearExamples.map((row) => [row.windows, row.occurrences]), [[["standaard"], 1]]);
  assert.equal(found.controls.candidates[0]!.standardOccurrences, undefined, "the count per window is only for the totals");
  assert.deepEqual([found.controls.totals.kandidaat, found.controls.totals.duidelijk], [1, 1], "the totals count the default window, as before");
  assert.deepEqual([found.controls.totalsAllWindows.kandidaat, found.controls.totalsAllWindows.duidelijk], [5, 1]);
  assert.deepEqual(found.statesMeasured, { light: 1, dark: 1 });
});

test("links and controls that are only on screen in a narrower window get the checks on name and role (#829)", () => {
  const named = (tag: string, path: string, name: string, extra: Record<string, unknown> = {}) => element(tag, path, { text: "", ax: { role: tag === "a" ? "link" : "button", name, ignored: false, properties: {} }, ...extra });
  const home = named("a", "#home", "Home", { href: "/", text: "Home" });
  const hidden = { ...named("button", "#menuknop", ""), visible: false };
  // In the narrow load a banner shifted the paths: the same home link and search button are not narrow-only.
  const shifted = <T extends { path: string[] }>(item: T): T => ({ ...item, path: ["#banner", ...item.path] });
  const first = page("P1", "https://site.nl/", { links: [home], controls: [named("button", "#zoek", "Zoeken", { ariaLabel: "Zoeken" }), hidden], clickables: [] }, {
    narrow: { links: [shifted(home), named("a", "#mobiel", "", { href: "/mobiel" })], controls: [shifted(named("button", "#zoek", "Zoeken", { ariaLabel: "Zoeken" })), { ...hidden, visible: true }] },
    smallest: { viewport: { width: 320, height: 640 }, targets: [], links: [home], controls: [{ ...hidden, visible: true }], textspacing: {} },
  });
  const found = controls(runOf(first), "4.1.2") as { controlsExamined: number; flagged: { accessibleName: string | null; flags: string[]; seenAt?: string[] }[]; rows: { accessibleName: string | null; seenAt?: string[] }[] };
  assert.equal(found.controlsExamined, 2);
  assert.deepEqual(found.flagged.map((row) => [row.flags, row.seenAt]), [[["geen toegankelijke naam"], ["360 breed", "320 breed"]]], "the menu button is only on screen on a narrow screen, and has no name");
  assert.equal(found.rows.find((row) => row.accessibleName === "Zoeken")!.seenAt, undefined);
  const linked = links(runOf(first), "2.4.4") as { flagged: { href: string; flags: string[]; seenAt?: string[] }[]; unflagged: string[] };
  assert.deepEqual(linked.flagged.map((row) => [row.href, row.flags, row.seenAt]), [["/mobiel", ["geen toegankelijke naam"], ["360 breed"]]]);
  assert.deepEqual(linked.unflagged, ["Home -> /"]);
});

test("a state row says how to open the state, a narrow state and a state outside the sample are compared with the right walk (#829)", () => {
  const stop = (path: string, text: string, extra: Record<string, unknown> = {}) => element("a", path, { index: 0, inViewport: true, visible: true, focusPixelShare: 0, clipVerified: true, coveredBy: null, outline: "none", href: "/", text, ...extra });
  const walk = (stops: unknown[], extra: Record<string, unknown> = {}) => ({ outcome: "completed", stopCount: stops.length, stops, ...extra });
  const first = page("P1", "https://site.nl/", {}, {
    scrollRegions: [],
    tabwalkDark: null,
    tabwalk: walk([stop("#home", "Home")], { focusThrownAwayBy: [{ where: "#weg", tag: "a", text: "Weg", afterStop: 0 }] }),
    // The menu links are only in the narrow walk: a narrow state that walks them adds nothing.
    tabwalkNarrow: walk([stop("#menu-a", "Afval")]),
  });
  const blocker = capturedState("blocker-cookies", { kind: "blocker", modelId: "cookies" });
  const narrow = capturedState("component-menu", { viewport: { width: 360, height: 740 }, recipe: "menu" });
  // Opened on a page that is not in the sample: compared with the walks of every page.
  const elsewhere = capturedState("process-zoeken", { url: "https://site.nl/zoeken", recipe: "zoeken" });
  const run = withStates(runOf(first), [blocker, narrow, elsewhere], {
    "blocker-cookies": { contrast: { measurements: [], controls: [], graphics: [] }, tabwalk: walk([stop("#akkoord", "Akkoord")]) },
    "component-menu": { contrast: { measurements: [], controls: [], graphics: [] }, tabwalk: walk([stop("#menu-a", "Afval"), stop("#sluit", "Sluit menu")]) },
    "process-zoeken": { contrast: { measurements: [], controls: [], graphics: [] }, tabwalk: walk([stop("#home", "Home")], { outcome: "navigated-on-focus", focusThrownAwayBy: [{ where: "#weg", tag: "a", text: "Weg", afterStop: 0 }] }) },
  });
  const found = keyboard(run, "2.4.7") as { noVisibleFocusChange: { where: string; seenAt: string[]; open?: string | null }[]; focusThrownAwayBy: { seenAt: string[] }[] };
  assert.deepEqual(found.noVisibleFocusChange.map((row) => [row.where, row.seenAt, row.open]), [
    ["#menu-a", ["360 breed"], undefined],
    ["#akkoord", ["blocker-cookies"], "P1 --with-blockers"],
    ["#home", ["standaard"], undefined],
    ["#sluit", ["component-menu"], "--state menu"],
  ]);
  assert.deepEqual(found.focusThrownAwayBy.map((row) => row.seenAt), [["standaard"]], "the page outside the sample throws the same focus away as the pages do");
  const changes = (focusChanges(run, "3.2.1") as { tabWalk: { pagesWhereFocusNavigated: unknown[] } }).tabWalk;
  assert.deepEqual(changes.pagesWhereFocusNavigated, [], "the home link is on the walk of the pages");
});

test("the focus tables leave the link target out of a row and are cut short with a count (#829)", () => {
  const stop = (path: string, text: string, href: string) => element("a", path, { index: 0, inViewport: true, visible: true, focusPixelShare: 0, clipVerified: true, coveredBy: null, outline: "none", href, text });
  const stops = [stop("#a1", "Lees meer", "/een"), stop("#a2", "Lees meer", "/twee"), ...Array.from({ length: 44 }, (_, index) => stop(`#n${index}`, `Onderwerp ${String.fromCharCode(97 + (index % 26))}${String.fromCharCode(97 + Math.floor(index / 26))}`, "/"))];
  // The search button comes last in the walk and in the order of the table: it is kept all the same.
  const button = element("button", "#zoek", { index: 46, inViewport: true, visible: true, focusPixelShare: 0, clipVerified: true, coveredBy: null, outline: "none", href: null, text: "Zoeken" });
  const all = [...stops, button];
  const first = page("P1", "https://site.nl/", {}, { scrollRegions: [], tabwalkDark: null, tabwalk: { outcome: "completed", stopCount: all.length, stops: all } });
  const found = keyboard(runOf(first), "2.4.7") as { noVisibleFocusChange: { tag: string; name: string; occurrences: number }[]; rowsLeftOut: Record<string, { count: number; rows: { tag: string; name: string; seenAt: string[]; firstPage: string }[] }> };
  assert.equal(found.noVisibleFocusChange.length, 40);
  assert.ok(found.noVisibleFocusChange.some((row) => row.tag === "button"), "a button survives 45 link rows");
  assert.equal(found.noVisibleFocusChange.find((row) => row.name === "Lees meer")?.occurrences, 2, "it occurs most of the links, and two links with the same text and another target are one row");
  const left = found.rowsLeftOut.noVisibleFocusChange!;
  assert.equal(left.count, 6, "46 rows, 40 kept");
  assert.deepEqual(left.rows[0], { tag: "a", name: left.rows[0]!.name, seenAt: ["standaard"], firstPage: "P1" }, "each row left out says where to measure it");
  assert.equal(left.rows.length, 6);
});

test("a state element that looks like one on the page is taken for it at the same place first, so a new place stays a row (#829)", () => {
  // Sliders that are not measured are rows of their own, with their place: they show which state element was kept.
  const slider = (where: string) => ({ tag: "input", text: "", region: "main", where, box, outside: null, edge: null, fill: null, edgeRatio: null, fillRatio: null, outcome: "cantTell", reason: "schuifregelaar van de browser" });
  const first = page("P1", "https://site.nl/", {});
  const run = withStates(
    { ...runOf(first), contrast: [{ url: first.item.url, slug: first.item.slug, scheme: "light", measurements: [], controls: [slider("#volume")], graphics: [] }] } as unknown as RunData,
    [capturedState("component-speler")],
    // The new slider comes first in the state; the slider of the page stands where it stood.
    { "component-speler": { contrast: { measurements: [], controls: [slider("#snelheid"), slider("#volume")], graphics: [] } } },
  );
  const found = uiContrast(run, "1.4.11") as { controls: { candidates: { where: string; windows: string[] }[] } };
  assert.deepEqual(found.controls.candidates.map((row) => [row.where, row.windows]), [["#snelheid", ["component-speler"]], ["#volume", ["standaard"]]], "the new slider is the row of the state, not the one the page has");
});

test("a state leaves out what its page has by kind, text and colours, counted, and in the narrow window at 320 wide (#829)", () => {
  const control = (where: string, text: string, edge = "#eeeeee") => ({ tag: "a", text, region: "main", where, box, outside: "#ffffff", edge, fill: "#ffffff", edgeRatio: 1.2, fillRatio: 1, outcome: "kandidaat" });
  const first = page("P1", "https://site.nl/", {});
  const entry = (width: number | undefined, controls: unknown[]) => ({ url: first.item.url, slug: first.item.slug, scheme: "light", ...(width ? { width } : {}), measurements: [], controls, graphics: [] });
  const fourOnPage = [1, 2, 3, 4].map((index) => control(`#kaart${index}`, "Lees meer"));
  const run = withStates(
    { ...runOf(first), contrast: [entry(undefined, fourOnPage), entry(320, [control("#hamburger", "Menu")])] } as unknown as RunData,
    [capturedState("component-filter"), capturedState("component-menu", { viewport: { width: 360, height: 740 } })],
    {
      // The filter shifted every card: five at new places, of which four are the cards of the page and one is new.
      "component-filter": { contrast: { measurements: [], controls: [1, 2, 3, 4, 5].map((index) => control(`#filter + #kaart${index}`, "Lees meer")), graphics: [] } },
      // The menu opened narrow still shows the hamburger of the page at 320 wide.
      "component-menu": { contrast: { measurements: [], controls: [control("#hamburger", "Menu"), control("#sluit", "Sluiten")], graphics: [] } },
    },
  );
  const found = uiContrast(run, "1.4.11") as { controls: { candidates: { text: string; windows: string[]; occurrences: number; open?: string | null }[] } };
  assert.deepEqual(found.controls.candidates.map((row) => [row.text, row.windows, row.occurrences]), [
    ["Lees meer", ["standaard", "component-filter"], 5],
    ["Menu", ["320 breed"], 1],
    ["Sluiten", ["component-menu"], 1],
  ]);
  assert.equal(found.controls.candidates[0]!.open, null, "a component without a recipe has no command; the row names it");
});

test("groups that differ only in colour come from the pages and the reached states, one row per group with its colours and where it was seen", () => {
  const member = (text: string, colour: string) => ({ where: `#${text}`, text, colour });
  const group = (members: ReturnType<typeof member>[], ratio: number, below = true, selector = "ul.afvalwijzer-resultaten > li > img.afval-bak", by = "ink") => ({ selector, kind: "part", by, members, closest: [members[0]!.text, members[1]!.text], ratio, lowest: below ? { vision: "deuteranopia", ratio: 1 } : { vision: "normal", ratio }, below, pairs: 1, inGroup: members.length, coloursInGroup: members.length });
  const report = (groups: unknown[]) => ({ groupsCompared: 4, groupsMeasured: groups.length, groups, skipped: { decorative: 1, alternating: 0, notInView: 0, overLimit: 0, unshaped: 2, photos: 1 }, unshapedGroups: ["ul.merken > li > img.logo"], photoGroups: ["ul.nieuws > li > img.foto"] });
  const yellow = group([member("Papier", "#000000"), member("Plastic", "#ffd600")], 12, false, "ul.bakken > li > img.bak");
  // The same list once more, now differing in its background: another row.
  const backgrounds = group([member("Glazen potten", "#e8f5e9"), member("Snoeiafval", "#fff8e1")], 1.0, true, "ul.afvalwijzer-resultaten > li > img.afval-bak", "background");
  const first = page("P1", "https://site.nl/", {}, { colourOnly: report([yellow, backgrounds]) });
  const ids = ["component-afvalwijzer", "component-zoek", "s3", "s4", "s5", "s6", "s7"];
  // The same group everywhere; on one state another result adds a colour, and the green is a little off, as the edge of a drawing can be.
  const states = Object.fromEntries(ids.map((id, index) => [id, { colourOnly: report([index === 1 ? group([member("Snoeiafval", "#3c8a2f"), member("Glazen potten", "#2e7d32"), member("Kleding", "#6a1b9a")], 1.1) : group([member("Glazen potten", "#2e7d32"), member("Snoeiafval", "#3c8a2e")], 1.2)]) }]));
  const run = withStates(runOf(first), ids.map((id) => capturedState(id, { files: { screenshotFullPage: `site-states/${id}/screenshot-full.png` } })), states);
  const found = colourOnly(run, "1.4.1") as { examined: boolean; pagesMeasured: number; statesMeasured: number; groupsCompared: number; skipped: { decorative: number; unshaped: number }; groupsBelow: number; groups: { selector: string; by: string; members: { colour: string; text: string; place: string }[]; ratio: number; closest: { texts: string[]; place: string }; below: boolean; seenIn: string[]; seenInMore?: number; lowest: unknown; screenshot: string }[] };
  assert.equal(found.examined, true);
  assert.deepEqual([found.pagesMeasured, found.statesMeasured, found.groupsCompared, found.skipped.decorative, found.skipped.unshaped], [1, 7, 32, 8, 16]);
  const lists = found as unknown as { skipped: { photos: number }; unshapedGroups: { selector: string; seenIn: string[] }[]; photoGroups: { selector: string; seenIn: string[] }[] };
  assert.equal(lists.skipped.photos, 8);
  assert.deepEqual(lists.unshapedGroups, [{ selector: "ul.merken > li > img.logo", seenIn: ["P1", ...ids.slice(0, 4)] }], "which groups to look at, with at most five places");
  assert.equal(lists.photoGroups[0]!.selector, "ul.nieuws > li > img.foto");
  assert.equal(found.groups.length, 3, "one row per group and colour that differs; a group at 12 to 1 is a row too");
  assert.equal(found.groupsBelow, 2);
  const [background, bins, black] = found.groups;
  assert.equal(background!.by, "achtergrond");
  assert.deepEqual(background!.seenIn, ["P1"]);
  assert.equal(bins!.by, "tekst of tekening");
  assert.deepEqual(bins!.members.map((entry) => [entry.colour, entry.place]), [["#2e7d32", "component-afvalwijzer"], ["#3c8a2e", "component-afvalwijzer"], ["#6a1b9a", "component-zoek"]], "every colour once, with the place to crop it");
  assert.deepEqual([bins!.ratio, bins!.closest], [1.1, { texts: ["Snoeiafval", "Glazen potten"], place: "component-zoek" }], "the closest pair of any place, and where it is");
  assert.deepEqual(bins!.seenIn, ids.slice(0, 5), "at most five places by name");
  assert.equal(bins!.seenInMore, 2);
  assert.equal(bins!.screenshot, "site-states/component-afvalwijzer/screenshot-full.png");
  assert.deepEqual(bins!.lowest, { vision: "deuteranopia", ratio: 1 });
  assert.equal(black!.below, false, "black against yellow is colour only too, at any ratio");
  assert.equal(black!.lowest, null);
  assert.equal(black!.screenshot, "pages/P1/screenshot-light.png");
  const old = colourOnly(runOf(page("P1", "https://site.nl/", {})), "1.4.1") as { examined: boolean };
  assert.equal(old.examined, false);
});

test("the engine table adds what the engines found inside a probed window, for this criterion alone", () => {
  const rule = (rule: string, outcome: string, criteria: string[], nodeCount: number) => ({ engine: "axe", rule, ruleUrl: "", outcome, description: rule, criteria, nodeCount, nodes: [] });
  const engines = { light: { results: [rule("region", "failed", ["1.3.1"], 3)] }, dark: { results: [] } };
  type Failure = { engine: string; rule: string; outcome: string; criteria: string[]; nodes: number; message: string; targets?: string[]; notLocated?: number };
  const dialog = (trigger: string, viewport: string, engineFailures: Failure[]) => ({ page: "P1", viewport, trigger, triggerWhere: "#meer", opened: true, activatedBy: "Enter", kind: "dialoog of zijpaneel", dialogName: null, focusMovedInto: false, focusAfterOpen: null, tabStopsInside: 0, focusStaysInside: false, escapeCloses: false, focusReturnsToTrigger: null, controlsInside: [], engineFailures, screenshot: `states/${trigger}.png` });
  const unnamed: Failure = { engine: "axe", rule: "aria-dialog-name", outcome: "failed", criteria: ["4.1.2"], nodes: 1, message: "venster zonder naam", targets: [".venster"] };
  const run = (dialogs: unknown[]) => ({ ...runOf(page("P1", "https://example.nl/", {}, { engines })), states: { dialogs } }) as unknown as RunData;
  type Rows = { inDialogs?: { rows: { rule: string; nodes: number; nodesOnPageWithoutWindow?: number; targets?: string[]; viewport?: string; screenshot: string; window: string; trigger: string; alsoOpenedBy?: string[] }[] } };
  // What the probe found inside the window: one row per finding and window, the other buttons that opened it named.
  const found = (engine(run([dialog("paspoort", "1280x800", [unnamed, { ...unnamed, rule: "heading-order", outcome: "cantTell", criteria: ["1.3.1"], targets: [".venster h4"] }]), dialog("rijbewijs", "1280x800", [unnamed])]), "4.1.2") as Rows).inDialogs!.rows;
  assert.deepEqual(found.map((row) => [row.rule, row.nodes, row.targets, row.window, row.trigger, row.screenshot, row.alsoOpenedBy]), [["aria-dialog-name", 1, [".venster"], "(zonder naam)", "paspoort", "states/paspoort.png", ["P1: rijbewijs"]]]);
  // What could not be placed stays as a row that says so.
  const unsure = (engine(run([dialog("chat", "1280x800", [{ ...unnamed, rule: "sia-r2", engine: "alfa", criteria: ["1.1.1"], nodes: 0, targets: [], notLocated: 2 }])]), "1.1.1") as { inDialogs: { rows: Record<string, unknown>[] } }).inDialogs.rows;
  assert.deepEqual([unsure[0]!.nodes, unsure[0]!.notLocated], [0, 2]);
  // An expander outside the site model is under revealedContent for 1.1.1 and 1.3.1, and here for the rest.
  const expander = { ...dialog("faq", "1280x800", [{ ...unnamed, rule: "region", criteria: ["1.3.1", "2.4.4"], targets: [".antwoord"] }]), kind: "uitklapper", revealed: { where: ".antwoord" }, modelState: null };
  assert.equal((engine(run([expander]), "1.3.1") as Rows).inDialogs, undefined);
  assert.deepEqual((engine(run([expander]), "2.4.4") as Rows).inDialogs!.rows.map((row) => row.window), [".antwoord"]);
  assert.equal((engine(run([{ ...expander, modelState: "component-faq" }]), "1.3.1") as Rows).inDialogs!.rows.length, 1, "one the model knows has only counts in siteStates");
  // An older run counted the whole page with the window open: only what the window added is a row.
  const older = run([
    dialog("meer", "1280x800", [
      { engine: "axe", rule: "region", outcome: "failed", criteria: ["1.3.1"], nodes: 3, message: "buiten een landmark" },
      { engine: "axe", rule: "heading-order", outcome: "cantTell", criteria: ["1.3.1"], nodes: 2, message: "kop springt" },
    ]),
    dialog("meer", "360x740", [{ engine: "axe", rule: "region", outcome: "failed", criteria: ["1.3.1"], nodes: 5, message: "buiten een landmark" }]),
  ]);
  const structure = (engine(older, "1.3.1") as Rows).inDialogs!.rows;
  assert.deepEqual(structure.map((row) => [row.rule, row.nodes, row.nodesOnPageWithoutWindow, row.viewport ?? null]), [["heading-order", 2, 0, null], ["region", 5, 3, "smal (360x740)"]]);
  assert.equal((engine(older, "1.4.3") as Rows).inDialogs, undefined, "no window had anything for this criterion");
  assert.equal((engine(runOf(page("P1", "https://example.nl/", {}, { engines })), "1.3.1") as Rows).inDialogs, undefined, "a run without the probe");
});

test("a blocker that stayed during the interaction probe is a step not examined in the tables of the probes it stood in the way of", () => {
  const notClosed = [
    { url: "https://example.nl/", blocker: "cookies", reasonNl: "stap 1 (click) vond het element niet.", where: "states:forms" },
    { url: "https://example.nl/", blocker: "cookies", reasonNl: "stap 1 (click) vond het element niet", where: "states:forms" },
    { url: "https://example.nl/b", blocker: "nieuwsbrief", reasonNl: null, where: "states:pointer" },
  ];
  const states = { examined: { triggers: 1, forms: 0, downEventTargets: 0 }, skipped: [{ page: "P1", step: 'knop "x"' }], dialogs: [], formErrors: [], settings: [], downEvents: [], hover: [], singleKeys: { pagesExamined: 1, keysPressed: [], reactions: [] }, arrowFocus: [], blockers: { closedOnPage: 0, notClosed } };
  const run = { ...runOf(page("P1", "https://example.nl/", { listeners: {} }), page("P2", "https://example.nl/b", { listeners: {} })), states } as unknown as RunData;
  const steps = (dialogs(run, "2.1.1") as { stepsNotExamined: { page: string; step: string }[] }).stepsNotExamined;
  assert.deepEqual(steps.map((row) => row.page), ["P1", "P1"], "the skipped step, and the blocker once");
  assert.match(steps[1]!.step, /^de proef knoppen, vensters, formulieren en instellingen: de blokkade "cookies" kwam tijdens de proef op en ging niet meer dicht \(stap 1 \(click\) vond het element niet\)\./);
  assert.equal((formErrors(run, "3.3.1") as { stepsNotExamined: unknown[] }).stepsNotExamined.length, 2);
  assert.equal((settings(run, "4.1.2") as { stepsNotExamined: unknown[] }).stepsNotExamined.length, 1);
  assert.deepEqual((pointer(run, "2.5.2") as { downEventProbe: { stepsNotExamined: { page: string }[] } }).downEventProbe.stepsNotExamined.map((row) => row.page), ["P2"]);
  assert.equal((hover(run, "1.4.13") as { stepsNotExamined: unknown[] }).stepsNotExamined.length, 1);
  assert.equal((singleKeys(run, "2.1.4") as { stepsNotExamined?: unknown[] }).stepsNotExamined, undefined, "the key probes ran without a blocker");
  // An older run did not keep which probes: the blocker then counts for every one.
  const older = { ...run, states: { ...states, blockers: { closedOnPage: 0, notClosed: [{ url: "https://example.nl/", blocker: "cookies", reasonNl: null }] } } } as unknown as RunData;
  assert.match((singleKeys(older, "2.1.4") as { stepsNotExamined: { step: string }[] }).stepsNotExamined[0]!.step, /^de interactieproeven: de blokkade "cookies"/);
  // So does a blocker outside every group of probes.
  const outside = { ...run, states: { ...states, blockers: { closedOnPage: 0, notClosed: [{ url: "https://example.nl/", blocker: "cookies", reasonNl: null, where: "states:other" }] } } } as unknown as RunData;
  assert.equal((singleKeys(outside, "2.1.4") as { stepsNotExamined: unknown[] }).stepsNotExamined.length, 1);
});
