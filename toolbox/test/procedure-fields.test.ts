import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { mayHoldPasteField } from "../src/instruments/paste.ts";
import { documents } from "../src/lib/document-evidence.ts";
import { KIND_NAME_NL } from "../src/lib/documents.ts";
import { controls, focusChanges, keyboard, links, uiContrast } from "../src/lib/extractors.ts";
import { loadAllProcedures, loadProcedure, parseProcedure, PROCEDURES_DIR } from "../src/lib/procedures.ts";
import type { RunData } from "../src/lib/rundata.ts";

/** Every key at any depth of a dossier part. */
function keys(value: unknown, into = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const entry of value) keys(entry, into);
  else if (value && typeof value === "object")
    for (const [key, entry] of Object.entries(value)) {
      into.add(key);
      keys(entry, into);
    }
  return into;
}

/** The procedure names each field between backticks, and the dossier part has it. */
function namedAndThere(id: string, part: unknown, fields: string[]): void {
  const body = loadProcedure(id).body;
  const there = keys(part);
  for (const field of fields) {
    const last = field.split(".").at(-1)!;
    assert.ok(body.includes(`\`${field}\``), `${id} does not name \`${field}\``);
    assert.ok(there.has(last), `the dossier of ${id} has no ${field}`);
  }
}

const picture = (recognised: boolean) => ({
  label: "D01",
  item: { url: "https://voorbeeld.example/organogram.png", kind: "image", linkedFrom: [{ page: "https://voorbeeld.example/", text: "Organogram" }] },
  facts: {
    status: "read", kind: "image", url: "https://voorbeeld.example/organogram.png", title: null, language: null, pages: 1,
    images: [{ page: 1, alt: null, context: "het bestand zelf: een afbeelding van 400 bij 60 pixels" }], headings: [], tables: [], links: [], fields: [],
    image: { format: "png", width: 400, height: 60, recognisedWords: recognised ? 5 : null, recognisedText: recognised ? "Aanvraag indienen voor 1 maart" : null },
    notMeasuredNl: recognised ? [] : ["tekstherkenning is niet beschikbaar; of de afbeelding tekst bevat, is niet nagegaan"],
    files: { text: "documents/D01/text.txt", tagTree: null, pageImages: ["documents/D01/page-1.png"] },
  },
});
const runWith = (document: ReturnType<typeof picture>): RunData => ({ documents: [document], sample: {} }) as unknown as RunData;

test("the procedures on documents name what the dossier gives for a picture file, by the kind the dossier writes (#636)", () => {
  const kind = KIND_NAME_NL.image;
  for (const id of ["1.1.1", "1.4.5", "4.1.1"]) assert.ok(loadProcedure(id).body.includes(`\`kind\` is \`${kind}\``), `${id} does not name the kind ${kind}`);
  const read = runWith(picture(true));
  namedAndThere("1.1.1", documents(read, "1.1.1"), ["pictureFile", "linkTexts", "linkedOn", "images.withoutAlternative", "pictureFile.recognisedText"]);
  namedAndThere("1.4.5", documents(read, "1.4.5"), ["pictureFile", "recognisedWords", "recognisedText"]);
  namedAndThere("2.4.2", documents(read, "2.4.2"), ["titleProperty", "notApplicableNl", "linkTexts"]);
  for (const id of ["3.1.1", "3.1.2"]) namedAndThere(id, documents(read, id), ["languageProperty", "notApplicableNl"]);
  // Without text recognition the count is null and notMeasuredNl says why: 1.4.5 names both, so the judge looks instead.
  const withForm = { ...read, documents: [{ ...read.documents![0]!, facts: { ...read.documents![0]!.facts!, pictureFile: null, pages: 1, fields: [], pdf: { tagged: true, pageText: [], scanPages: [], counts: { fields: 0, fieldsWithoutName: 0 }, forms: { xfa: "static", sends: 0, aboutRequired: [], tabOrder: [], groups: [] } } } }] } as unknown as RunData;
  const shared = ["xfa", "formExamined", "pagesToLookAt"];
  namedAndThere("2.1.1", documents(withForm, "2.1.1"), [...shared, "onlyOnMouse", "buttons"]);
  namedAndThere("2.4.3", documents(withForm, "2.4.3"), [...shared, "tabOrder"]);
  namedAndThere("3.3.1", documents(withForm, "3.3.1"), [...shared, "fieldsWithCheck", "requiredFields", "buttonsThatSend"]);
  namedAndThere("3.3.2", documents(withForm, "3.3.2"), [...shared, "fields", "choices", "textAboutRequired"]);
  namedAndThere("4.1.2", documents(withForm, "4.1.2"), ["xfa", "fields", "pagesToLookAt"]);

  const unread = documents(runWith(picture(false)), "1.4.5") as { documents: { pictureFile: { recognisedWords: number | null }; notMeasuredNl?: string[] }[] };
  assert.equal(unread.documents[0]!.pictureFile.recognisedWords, null);
  assert.ok(unread.documents[0]!.notMeasuredNl!.length > 0);
  namedAndThere("1.4.5", unread, ["recognisedWords", "notMeasuredNl"]);
});

test("1.4.11 names what the dossier gives under uiContrast.pointedAt, and a run without that measurement says so with examined (#636)", () => {
  const boundary = { tag: "button", text: "Verstuur", region: null, where: "#send", box: { x: 0, y: 0, width: 80, height: 30 }, outside: "#ffffff", edge: "#e6e6e6", fill: "#ffffff", edgeRatio: 1.2, fillRatio: 1, outcome: "kandidaat" };
  const run = {
    pages: [{ label: "P1", item: { slug: "p1" }, tabwalk: { stops: [] }, tabwalkDark: null }],
    contrast: [{ url: "x", slug: "p1", scheme: "light", measurements: [], controls: [], graphics: [] }],
    states: { hoverNonText: [{ page: "P1", control: "button Verstuur", where: "#send", boundary, graphic: null, shapes: [] }] },
  } as unknown as RunData;
  const part = uiContrast(run, "1.4.11");
  namedAndThere("1.4.11", part, ["uiContrast.pointedAt", "pointedAt.candidates", "pointedAt.cantTell", "uiContrast.pointedAt.controlsMeasured", "part", "on", "where", "ratio", "foreground", "background", "occurrences"]);
  // The rows can be missing: then examined is false, and the procedure says what to do before it reads a row.
  const older = (uiContrast({ ...run, states: {} } as unknown as RunData, "1.4.11") as { pointedAt: Record<string, unknown> }).pointedAt;
  assert.deepEqual([older.examined, "candidates" in older], [false, false]);
  assert.ok(loadProcedure("1.4.11").body.includes("Lees `uiContrast.pointedAt`") && loadProcedure("1.4.11").body.includes("`examined: false`"));
});

test("every procedure with documents names the limitation document-limit of the gate, and the dossier lists such a document as not read (#636)", () => {
  const withDocuments = loadAllProcedures().procedures.filter((procedure) => procedure.evidence.includes("documents"));
  assert.equal(withDocuments.length, 18);
  for (const procedure of withDocuments) assert.ok(procedure.body.includes("`document-limit`") && procedure.body.includes("`notRead`"), `${procedure.id} does not name document-limit`);
  const tooLarge = { label: "D02", item: { url: "https://voorbeeld.example/groot.pdf", kind: "pdf", linkedFrom: [] }, facts: { status: "failed", kind: "pdf", reasonNl: "het bestand is 300 MB; de grens is 250 MB", limit: "size" } };
  const part = documents({ documents: [tooLarge], sample: {} } as unknown as RunData, "1.1.1") as { notRead: { document: string; reasonNl: string }[] };
  assert.deepEqual(part.notRead.map((entry) => entry.document), ["D02"]);
  assert.match(part.notRead[0]!.reasonNl, /de grens is/);
});

test("1.4.1 opens each opened component and process on the screenshot of the whole page, which the sweep writes for every state (#815)", () => {
  const steps = loadProcedure("1.4.1").body.split("## Werkwijze")[1]!.split("\n## ")[0]!;
  // The screenshot of the window stops at its lower edge: results after typing can stand below it.
  // Since #852 a state names its folder in `files`, and how each file in it is called stands once in `siteStates.filesInEachState`.
  assert.match(steps, /van elk onderdeel en elk proces in `siteStates` \(`components` en `processes`\) dat is bereikt \(`reached`\) de schermafbeelding van de hele pagina: `screenshot-full\.png` in de map die `files` van de toestand noemt \(`screenshotFullPage` in `siteStates\.filesInEachState`\)/);
  assert.match(steps, /Staat `screenshotFullPage` bij een bereikte toestand onder `filesNotThere`, of staat het bestand niet in de map, open haar dan zelf met `loep open <label>` gevolgd door wat onder `open` staat/);
  assert.match(readFileSync(new URL("../src/commands/modelsweep.ts", import.meta.url), "utf8"), /file\("screenshotFullPage"[,)]/, "the sweep keeps that screenshot under this name in the files of each state");
});

test("the focus, name and contrast procedures name where a row was seen, and the dossier has it (#829)", () => {
  const box = { x: 0, y: 0, width: 100, height: 20 };
  const stop = (path: string, extra: Record<string, unknown> = {}) => ({ tag: "a", path: [path], box, visible: true, text: path, region: "main", ax: { role: "link", name: "", ignored: false, properties: {} }, index: 0, inViewport: true, focusPixelShare: 0, clipVerified: true, coveredBy: ["header"], outline: "none", href: "/", indicatorRatio: 1.2, focusScreenshot: "probes/focus/001.png", ...extra });
  const walk = { outcome: "navigated-on-focus", stopCount: 1, stops: [stop("#a")] };
  const unnamed = { tag: "button", path: ["#menu"], box, visible: true, text: "", region: "header", ax: { role: "button", name: "", ignored: false, properties: {} } };
  const page = { label: "P1", dir: "pages/P1", item: { url: "https://site.nl/", slug: "p1" }, facts: { links: [], controls: [], clickables: [] }, scrollRegions: [], tabwalk: walk, tabwalkDark: null, tabwalkNarrow: walk, narrow: { links: [{ ...unnamed, tag: "a", href: "/m" }], controls: [unnamed] }, reflow: {}, zoom200: {}, portrait: {} };
  const control = { tag: "button", text: "", region: "header", where: "#menu", box, outside: "#ffffff", edge: "#eeeeee", fill: "#ffffff", edgeRatio: 1.1, fillRatio: 1, outcome: "kandidaat" };
  const run = { pages: [page], states: null, contrast: [{ url: "https://site.nl/", slug: "p1", scheme: "light", width: 320, measurements: [], controls: [control], graphics: [] }], inventory: { pages: [] }, sample: {} } as unknown as RunData;
  namedAndThere("2.4.7", keyboard(run, "2.4.7"), ["seenAt", "elsewhere", "keyboard.tabStopsExaminedElsewhere"]);
  namedAndThere("2.4.11", keyboard(run, "2.4.11"), ["seenAt", "elsewhere"]);
  namedAndThere("1.4.11", uiContrast(run, "1.4.11"), ["windows", "uiContrast.statesMeasured", "totalsAllWindows", "seenAt", "elsewhere"]);
  namedAndThere("3.2.1", focusChanges(run, "3.2.1"), ["focusChanges.tabWalk.pagesWhereFocusNavigated", "seenAt", "at"]);
  namedAndThere("4.1.2", controls(run, "4.1.2"), ["controls.flagged", "seenAt"]);
  namedAndThere("2.4.4", links(run, "2.4.4"), ["links.flagged", "seenAt"]);
});

test("the procedures on audio and video name what the sweep heard in each file, as the dossier gives it (#841)", async () => {
  const { listening } = await import("../src/lib/listening-evidence.ts");
  const seen = { page: "P02", state: null, url: "https://voorbeeld.example/raad.html", viewport: null, where: "main > video", frame: null, autoplay: true, loop: true, muted: false, controls: true };
  const heard = { src: "https://voorbeeld.example/raad.webm", seenOn: [seen], status: "listened", key: "k", durationSeconds: 12, soundTrack: true, speech: { words: 30, language: "nl", start: "Welkom" }, speechPresent: true, sound: { soundSeconds: 12, silentSeconds: 0, withoutSpeechSeconds: 0, loudestDb: -3 }, tracks: [], captionTracks: 0, descriptionTracks: 0, subtitlesInFile: 0, captions: { track: "captions nl", coverage: 1, heard: 1, offsetSeconds: 0 }, pageText: { coverage: 0.2, words: 4 }, linksNearby: [], shownNotSpoken: [{ atSeconds: 1, image: "media/01/frames/01.png", text: "Agenda", words: ["agenda"], alsoNotInPageText: ["agenda"] }], transcript: "media/01/transcript.vtt", result: "media/01/listen.json" };
  const listened = { version: 1, method: "", limits: {}, files: [{ ...heard, tag: "video", picture: true }, { ...heard, src: "https://voorbeeld.example/gesprek.ogg", tag: "audio", picture: false }] };
  const read = { listened } as unknown as RunData;
  const common = ["listening.files", "seenOn", "status", "durationSeconds", "signalsNl", "result", "transcript"];
  namedAndThere("1.2.1", listening(read, "1.2.1"), [...common, "speech", "sound", "pageText", "linksNearby"]);
  namedAndThere("1.2.2", listening(read, "1.2.2"), [...common, "speech", "tracks", "captionTracks", "subtitlesInFile", "captions"]);
  namedAndThere("1.2.3", listening(read, "1.2.3"), [...common, "speech", "descriptionTracks", "pageText", "linksNearby", "shownNotSpoken", "alsoNotInPageText"]);
  namedAndThere("1.2.5", listening(read, "1.2.5"), [...common, "speech", "descriptionTracks", "shownNotSpoken"]);
  namedAndThere("1.4.2", listening(read, "1.4.2"), ["listening.files", "seenOn", "loop", "sound", "signalsNl"]);
});

test("the procedures read the evidence the dossier already has, and no longer call it new or unknown (#835)", async () => {
  const { motion, hover, readingOrder } = await import("../src/lib/extractors.ts");
  const box = { x: 0, y: 0, width: 100, height: 20 };
  const stop = { tag: "a", path: ["#a"], box, visible: true, text: "a", region: "main", ax: { role: "link", name: "a", ignored: false, properties: {} }, index: 0, inViewport: true, focusPixelShare: 0.5, clipVerified: true, coveredBy: null, outline: "auto", href: "/", indicatorRatio: 3, focusScreenshot: "probes/focus/001.png" };
  const thrown = { where: "#zoek", tag: "input", text: "Zoek", afterStop: 0 };
  const walk = { outcome: "completed", stopCount: 1, stops: [stop], focusThrownAwayBy: [thrown] };
  const element = { frame: null, tag: "video", path: ["main > video"], src: "/film.mp4", visible: true, attributes: { autoplay: true, loop: true, controls: false, muted: false, preload: null }, playingAfterLoad: false, timeAdvances: false, playingAfterSeconds: false, secondsBetweenReadings: 3, currentTime: [0, 0], muted: false, volume: 1, durationSeconds: 20, loop: true, audioTrack: true, textTracks: [{ kind: "descriptions", language: "nl", label: "Beschrijving" }], ownControls: false, pageControls: [{ tag: "button", text: "Pauze", relation: "naam", effect: "pauzeert", path: ["#pauze"] }], canBePausedOrMuted: true, error: null };
  const order = { sequence: [], jumps: [], cssOrder: [], reversed: [], positioned: [], positiveTabindex: [] };
  const page = { label: "P1", dir: "pages/P1", item: { url: "https://site.nl/", slug: "p1" }, facts: { links: [], controls: [], clickables: [] }, scrollRegions: [], tabwalk: walk, tabwalkDark: null, tabwalkNarrow: walk, reflow: {}, zoom200: {}, portrait: {}, motion: { runningAnimations: 0, gifImages: 0, autoplayMedia: 1, marqueeBlink: 0, longOrInfinite: [] }, media: { note: "", elements: [element], framesNotInspected: [] }, order, order320: order };
  const pointed = { found: 2, kinds: 2, perKind: 3, examined: 2, notExamined: 0, nonControlsExamined: 1, iconOnly: [{ tag: "abbr", text: "WOZ", nonControl: true, contentAppeared: [] }], narrowPages: [{ page: "P1", examined: 1 }], states: [{ state: "menu", examined: true }] };
  const run = { pages: [page], states: { hoverCoverage: pointed, hover: [], examined: { hoverTargets: 2 } }, contrast: [], inventory: { pages: [] }, sample: {} } as unknown as RunData;

  // 3.2.1: an element that throws focus away is a finding on the row in the dossier (F55), not a gap.
  namedAndThere("3.2.1", keyboard(run, "3.2.1"), ["keyboard.focusThrownAwayBy", "note", "where", "seenAt"]);
  assert.match(loadProcedure("3.2.1").body, /- R2\. `keyboard\.focusThrownAwayBy` heeft een rij: `failed`/);
  // 2.4.3: the order of the code against the screen is in its dossier, also at 320 and in the states, and the narrow walk has its own picture.
  assert.ok(loadProcedure("2.4.3").evidence.includes("readingOrder"));
  namedAndThere("2.4.3", readingOrder(run, "2.4.3"), ["readingOrder.wide", "readingOrder.at320", "readingOrder.states", "jumps", "cssOrder", "reversed", "positioned", "perPlace", "positiveTabindex"]);
  const menu = { id: "menu", kind: "component", modelId: "menu", reached: true, url: "https://site.nl/", dir: "states/menu", files: {} };
  const withStates = { ...run, siteModel: { pageTypes: [], blockers: [], components: [], processes: [] }, siteStates: { states: [menu] }, stateEvidence: { menu: { tabwalk: { ...walk, focusThrownAwayBy: [] }, focusCovered: { walks: [{ key: "Shift+Tab", from: null, outcome: "completed", stops: [] }] } } } } as unknown as RunData;
  namedAndThere("2.4.3", keyboard(withStates, "2.4.3"), ["keyboard.narrow", "keyboard.narrow.pages", "keyboard.states.rows", "backAndArrows", "orderScreenshot"]);
  namedAndThere("2.1.2", keyboard(withStates, "2.1.2"), ["keyboard.narrow", "keyboard.narrow.trapped", "keyboard.states.rows", "forward.outcome", "backAndArrows"]);
  // Audio and video: the attributes and the controls of every element stand in motion.media.
  const media = motion(run, "1.4.2");
  namedAndThere("1.4.2", media, ["motion.media", "autoplay", "muted", "controlsAttribute", "loop", "timeAdvances", "ownControlsShown", "pageControls", "effect", "canBePausedOrMuted", "controlsTried"]);
  namedAndThere("1.2.1", media, ["motion.media", "controlsAttribute", "audioTrack", "textTracks", "pageControls"]);
  for (const id of ["1.2.3", "1.2.5"]) namedAndThere(id, media, ["motion.media", "textTracks", "kind"]);
  namedAndThere("2.2.2", media, ["motion.media", "controlsAttribute", "ownControlsShown", "pageControls", "effect", "durationSeconds"]);
  // 1.4.13: what is no control, the narrow window and the states were pointed at.
  namedAndThere("1.4.13", hover(run, "1.4.13"), ["hover.iconOnlyAndDescribed", "nonControl", "nonControlsPointedAt", "hover.narrowPages", "hover.states"]);

  const stale: [string, RegExp][] = [
    ["1.4.2", /`muted` staat niet in het dossier/],
    ["1.4.2", /De attributen horen in het dossier te staan/],
    ["1.4.2", /`muted`, `controls` en `loop`, en of het element na het laden werkelijk speelt: alle pagina's\. Nieuw/],
    ["1.4.2", /onbekend of het dossier dit nu heeft/],
    ["1.2.1", /Geen instrument hoort of een video geluid heeft/],
    ["1.2.3", /het soort spoor lees je zelf af/],
    ["1.2.5", /het soort spoor lees je zelf af/],
    ["2.2.2", /Of de speler bedieningsknoppen toont, staat niet in het dossier/],
    ["2.2.2", /`controls`, `muted` en `loop`: nieuw/],
    ["1.4.3", /De meting in het dossier kijkt naar de begintoestand/],
    ["1.4.3", /tekst die de meting niet ziet: tekst in een afbeelding of banner en tijdelijke aanduidingen/],
    ["1.4.3", /onder de donkere laag: nieuw/],
    ["1.4.5", /een uitsnede en wat het toont\. Nieuw/],
    ["1.4.13", /Een tooltip op een afkorting, een pictogram of een stuk tekst dat geen bedieningselement is, vindt het niet/],
    ["1.4.13", /het sitemodel \(geopend menu, dialoog\): nieuw/],
    ["1.4.13", /alleen daar bestaan: nieuw/],
    ["1.3.4", /staand tegen liggend\): alle pagina's\. Nieuw/],
    ["2.4.3", /smalle breedte: één pagina per paginatype\. Nieuw/],
    ["2.1.2", /uit `siteStates`: één pagina per paginatype\. Nieuw/],
    ["2.4.11", /skiplink bij focus bedekt is door een vastgezette kop: alle pagina's met een skiplink\. Onbekend/],
    ...["1.1.1", "1.3.1", "1.4.1", "2.5.3"].map((id): [string, RegExp] => [id, /`engine`[^\n]*onbekend of het dossier dit nu heeft/]),
  ];
  for (const [id, wrong] of stale) assert.doesNotMatch(loadProcedure(id).body, wrong, `${id} still says the dossier lacks what it has`);
  // The engines in a state are in siteStates for every criterion with a site model; the procedures that said unknown name them.
  for (const id of ["1.1.1", "1.3.1", "1.4.1", "2.5.3"]) assert.ok(loadProcedure(id).body.includes("`engineIssuesForThisCriterion`"), `${id} does not name engineIssuesForThisCriterion`);
  // 1.4.3: the sweep measures the placeholder of an empty field, marked so in the text of a row.
  assert.match(readFileSync(new URL("../src/browser/inpage.js", import.meta.url), "utf8"), /text: `\(voorbeeldtekst\) \$\{/);
  assert.ok(loadProcedure("1.4.3").body.includes("`(voorbeeldtekst)`"));
});

test("3.3.8 looks behind the login for a memory question or a code, and says which of them the sweep pasted into (#814)", () => {
  const procedure = loadProcedure("3.3.8");
  const rules = procedure.body.split("## Beslisregels")[1]!.split("## Bewijs bij goedkeuring")[0]!;
  // A field for a code from a text message is one the sweep pastes into: the procedure finds it in `paste`.
  assert.equal(mayHoldPasteField([{ tag: "input", type: "text", labelText: "Sms-code" }]), true);
  assert.match(procedure.body, /Een veld voor een code staat in `paste`/);
  // A code field whose name the sweep does not know is not in `paste` either: the judge pastes the digits there.
  assert.equal(mayHoldPasteField([{ tag: "input", type: "text", labelText: "Code uit de app" }]), false);
  assert.match(procedure.body, /staat het codeveld niet in `paste`, plak er dan zelf de cijfers in \(`loep paste <ref> number`/);
  // With split boxes the second box decides: `number` pastes two digits, and a page that spreads them stops the paste itself.
  assert.match(procedure.body, /Bij losse vakjes beslist het tweede vakje/);
  // The answer to a memory question is not: the procedure has the judge paste there, and the wishes for the sweep name it.
  assert.equal(mayHoldPasteField([{ tag: "input", type: "text", labelText: "Antwoord op uw beveiligingsvraag" }]), false);
  assert.match(procedure.body, /geheugenvraag staat er niet in, want de veegronde plakt daar niet: plak er zelf in \(`loep paste <ref> text`/);
  assert.match(readFileSync(join(PROCEDURES_DIR, "3.3.8.md"), "utf8").split("## Wensen voor de veegronde")[1]!, /geheugenvraag/);
  // R1 holds a refused paste against the field whatever its autocomplete says, and decides on a link to recover the password.
  assert.match(rules, /weigert plakken[^\n]*autocomplete="current-password"/s);
  assert.match(rules, /\(stap 6 en 7\)/);
  assert.doesNotMatch(rules, /legt het nog niet vast/);
  assert.match(rules, /Wachtwoord vergeten\?"\) telt bij het inloggen en bij het huidige wachtwoord niet als andere manier/);
});

test("3.3.8 fails a field that asks for part of a memorised secret even when pasting works, and spares what can be read or pasted whole", () => {
  const { body } = loadProcedure("3.3.8");
  const rules = body.split("## Beslisregels")[1]!.split("## Bewijs bij goedkeuring")[0]!;
  const r1 = rules.split("\n- R2.")[0]!;
  const partOfSecret = r1.split("\n").find((line) => line.includes("een deel of bewerking van een geheim"));
  assert.ok(partOfSecret, "R1 has no case for part of a secret");
  assert.match(partOfSecret, /faalt ook met `arrived: true`/);
  assert.match(partOfSecret, /eigen bevinding/);
  // The whole secret and what the user can read off or knows without memorising it are left to the paste, which has an outcome for them.
  assert.match(partOfSecret, /het hele geheim of om een eigen gegeven, dan beslist de plakproef/);
  const refusedPaste = r1.split("\n").find((line) => line.includes("weigert plakken"))!;
  assert.match(refusedPaste, /eigen gegeven[^.]*klantnummer, geboortedatum, de laatste vier cijfers van een pas[^.]*alleen met `prevented`/);
  // Another way to log in without a cognitive test clears every case of R1, and N2 keeps to that condition.
  assert.match(r1.split("\n").find((line) => line.startsWith("- R1."))!, /geen andere manier zonder denktaak[^:]*bevestigen in een app/);
  const n2 = body.split("\n").find((line) => line.startsWith("- **N2."))!;
  assert.match(n2, /een deel van een geheim vraagt, zonder andere manier op de pagina: R1/);
  assert.match(n2, /`arrived: true`, en geen ander geval van R1: een waarneming/);
  // A paste that works does not turn such a field into an open point, and the pitfall on split boxes is about a whole code.
  assert.match(rules.split("\n- R4.")[1]!, /dat niet onder R1 valt en waar plakken werkt/);
  assert.match(body, /Een code die in haar geheel wordt gevraagd en over losse vakjes/);
});

test("an agent does not get what the sweep does not measure yet, and measures a gap itself", () => {
  for (const { id, body } of loadAllProcedures().procedures) {
    assert.ok(!body.includes("## Wensen voor de veegronde"), `${id}: the wishes are for who builds the sweep`);
    assert.doesNotMatch(body, /een regel (die begint met )?`veegronde mist:`/, `${id}: templates/beoordeel.md says when that point is for`);
  }
  const text = readFileSync(join(PROCEDURES_DIR, "2.3.1.md"), "utf8");
  assert.match(text, /## Wensen voor de veegronde/);
  assert.throws(() => parseProcedure(text.replace("## Wensen voor de veegronde", "- De flitsen per seconde: nieuw.\n\n## Wensen voor de veegronde")), /belongs in "## Wensen/);
});
