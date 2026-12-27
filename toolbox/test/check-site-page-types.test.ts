import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { startFixture, type FixtureServer } from "../fixtures/serve.ts";
import { checkSite, exploreContext, lastCheckDurationNl, redirectLeftScope } from "../src/commands/explore.ts";
import { inventory } from "../src/commands/inventory.ts";
import { readJson } from "../src/lib/canonical.ts";
import { ALL_PAGE_TYPES, NOT_OPENED_ON_PAGE_TYPE, notOpenedAdviceNl, searchTermForRun, type SiteModel } from "../src/lib/sitemodel.ts";
import { Daemon } from "../src/session/daemon.ts";
import { writeSignedObservation } from "./fixtures/signed-observation.ts";
import { tempDir } from "./temp-dir.ts";

/**
 * `check-site` tries every component on the representative page of each page type it says it
 * stands on, in the window the sweep uses there: what the gate would refuse after a whole sweep
 * is refused before it.
 */
let fixture: FixtureServer;
let scratch: string;
let origin: string;
let run: string;
let model: SiteModel;
let typeWithQuestions: string;
let typeWithoutQuestions: string;
let representativeWithout: string;
let chatSocket: string;

const VRAGEN = "/veelgestelde-vragen.html";
const OPENINGSTIJDEN = "/openingstijden.html";
const NOT_OPENED = "De knop staat op dit paginatype niet; het is daar niet geprobeerd.";

before(async () => {
  scratch = tempDir("loep-check-site-page-types-");
  fixture = await startFixture({ ports: { defect: 0, clean: 0, thirdParty: 0 }, logFile: join(scratch, "server.log") });
  origin = fixture.origins.clean;
  run = join(scratch, "run");
  await inventory({ baseUrl: `${origin}/`, out: run, maxPages: 3, fixedUrls: [`${origin}${VRAGEN}`, `${origin}${OPENINGSTIJDEN}`] });
  // The cookie notice as blocker and the first question of the list as component, both recorded through a real session.
  const daemon = await Daemon.create(run, { hosts: [new URL(origin).host], baseUrl: `${origin}/`, strict: false }, { navigationDelayMs: 20 });
  const loep = async (command: string, args: string[] = [], options: Record<string, string | boolean> = {}): Promise<Record<string, unknown>> => {
    const response = await daemon.handle({ op: "command", session: "verken", command, args, options });
    assert.equal(response.ok, true, `${command}: ${JSON.stringify(response.print)}`);
    return response.print;
  };
  const ref = async (query: string): Promise<string> => ((await loep("find", [query])).found as string[])[0]!.split(" ")[0]!;
  try {
    await daemon.handle({ op: "start", session: "verken" });
    await loep("open", [VRAGEN]);
    await loep("click", [await ref("css:[data-keuze=weigeren]")]);
    await loep("state", ["save", "blocker-cookies"]);
    await loep("open", [VRAGEN], { state: "blocker-cookies" });
    await loep("click", [await ref("css:.vraag")]);
    await loep("state", ["save", "component-vraag"]);
    // The chat opens a socket: the answer names its address, for the pattern of sendsTo.
    await loep("open", [VRAGEN], { state: "blocker-cookies" });
    chatSocket = ((await loep("click", [await ref("css:.chat-knop")])).sockets as string[])[0]!;
    await loep("state", ["save", "component-chat"]);
  } finally {
    await daemon.close();
  }
  const context = exploreContext(await readJson(join(run, "inventory.json")));
  const pageTypes = context.proposedPageTypes.map((type, index) => ({ ...type, id: `type-${index + 1}`, descriptionNl: `Paginatype ${index + 1}` }));
  const typeOf = (path: string): string => pageTypes.find((type) => type.pages.includes(`${origin}${path}`))!.id;
  typeWithQuestions = typeOf(VRAGEN);
  typeWithoutQuestions = typeOf(OPENINGSTIJDEN);
  assert.notEqual(typeWithQuestions, typeWithoutQuestions, "the two pages are of different types");
  representativeWithout = pageTypes.find((type) => type.id === typeWithoutQuestions)!.representative;
  const all = pageTypes.map((type) => type.id);
  model = {
    version: 1,
    baseUrl: `${origin}/`,
    descriptionNl: "Dit is de website van een kleine gemeente. Inwoners lezen er nieuws, zoeken op wanneer het afval wordt opgehaald en wanneer het gemeentehuis open is, en kunnen via een chatvenster een vraag stellen. Voor het onderzoek valt op dat er bij het eerste bezoek een cookiemelding over de pagina ligt, die eerst gesloten moet worden voordat de pagina zelf te gebruiken is.",
    pageTypes,
    blockers: [{ id: "cookies", kind: "cookie-banner", descriptionNl: "Cookiemelding", recipe: "blocker-cookies", postcondition: { kind: "gone", selector: "#cookiemelding" } }],
    components: [
      // The questions stand on one page type; the model says two.
      { id: "vraag", type: "accordion", descriptionNl: "Uitklapper met een vraag en haar antwoord", pageTypes: [typeWithQuestions, typeWithoutQuestions], viewport: null, recipe: "component-vraag", postcondition: { kind: "expanded", selector: ".vraag" } },
      // What else there is to operate on the two pages, so that the count of check-site is satisfied: a component without a recipe names what it covers.
      { id: "zoeken", type: "search", descriptionNl: "Zoekveld Zoek op de site in de kop", pageTypes: all, viewport: null, recipe: null, postcondition: null, notOpenedNl: NOT_OPENED },
      { id: "menuknop", type: "menu", descriptionNl: "Menuknop op een smal scherm", pageTypes: all, viewport: { maxWidth: 720 }, recipe: null, postcondition: null, notOpenedNl: NOT_OPENED },
      { id: "chat", type: "chat", descriptionNl: "Chatvenster achter de knop Chat met ons", pageTypes: all, viewport: null, recipe: null, postcondition: null, notOpenedNl: NOT_OPENED },
      { id: "overig", type: "other", descriptionNl: "Losse knoppen op de pagina: Uitleg bij de tijden, en Ja en Nee onder de vragen", pageTypes: all, viewport: null, recipe: null, postcondition: null, notOpenedNl: NOT_OPENED },
    ],
    processes: [],
    frames: context.frames.map((frame) => ({ address: frame.address, class: "no-content", descriptionNl: "Leeg venster", reasonNl: "Toont de bezoeker niets." })),
    notesNl: [],
  };
});

after(async () => {
  await fixture.close();
  rmSync(scratch, { recursive: true, force: true });
});

const write = (): void => writeFileSync(join(run, "site.json"), JSON.stringify(model, null, 2));

test("a component that does not open on the representative page of one of its page types is refused, with the page type and the reason", { timeout: 300_000 }, async () => {
  write();
  const started = Date.now();
  const lines: string[] = [];
  const check = await checkSite(run, { navigationDelayMs: 20, progress: (line) => lines.push(line) });
  // While it runs, a line per recipe with the time so far, and one before counting (#460); the duration is kept.
  assert.match(lines[0]!, /^\[\s*\d+ s\] \d+ recepten? afspelen$/);
  assert.ok(lines.some((line) => /^\[\s*\d+ s\] \d+\/\d+ (ok  |FOUT) component vraag \(recept component-vraag\)$/.test(line)), lines.join("\n"));
  assert.ok(lines.some((line) => line.endsWith("tellen wat er te bedienen is op elk paginatype")), lines.join("\n"));
  assert.equal(typeof check.seconds, "number");
  process.stderr.write(`check-site met ${model.components.filter((component) => component.recipe).length} recept en 2 paginatypen: ${Math.round((Date.now() - started) / 100) / 10} s\n`);
  assert.equal(check.ok, false);
  const expected = new RegExp(`^component "vraag" \\(recept component-vraag\\): gaat op paginatype "${typeWithoutQuestions}" \\(${representativeWithout.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\) niet open in een staand venster van 800 bij 1280: stap \\d+ \\(click\\) vond het element niet terug\\. ${notOpenedAdviceNl("stap 1 (click) vond het element niet terug").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);
  assert.deepEqual(check.problems.filter((problem) => !expected.test(problem)), [], `only that problem: ${check.problems.join("\n")}`);
  assert.equal(check.problems.length, 1);
  // The record says where it was tried and how, in the window of the sweep.
  const vraag = check.replays.find((replay) => replay.id === "vraag")!;
  assert.equal(vraag.ok, true, "the recipe holds on the page it was recorded on");
  assert.deepEqual(vraag.onPageTypes!.map((row) => [row.pageType, row.viewport.width, row.viewport.height, row.reached, row.accepted]), [[typeWithQuestions, 800, 1280, true, false], [typeWithoutQuestions, 800, 1280, false, false]]);
  assert.equal(check.replays.find((replay) => replay.id === "cookies")!.onPageTypes, undefined, "a blocker is not tried per page type");
});

test("the same model passes when it accepts that gap, as the gate does", { timeout: 300_000 }, async () => {
  const observation = `verken-${readdirSync(join(run, "observations", "verken")).map((file) => /^(\d+)\.json$/.exec(file)?.[1]).filter((nr): nr is string => nr !== undefined).sort()[0]}`;
  model.acceptedGaps = [{ check: NOT_OPENED_ON_PAGE_TYPE, page: representativeWithout, component: "vraag", reasonNl: "De vragen staan op dit paginatype niet; het onderdeel hoort er wel bij voor de bezoeker die er via de voet komt.", observation, decidedBy: "verkenner" }];
  write();
  const check = await checkSite(run, { navigationDelayMs: 20 });
  assert.deepEqual(check.problems, []);
  assert.equal(check.ok, true);
  assert.deepEqual(check.replays.find((replay) => replay.id === "vraag")!.onPageTypes!.map((row) => [row.pageType, row.reached, row.accepted]), [[typeWithQuestions, true, false], [typeWithoutQuestions, false, true]]);
  // Another page accepted is not this one.
  model.acceptedGaps = [{ ...model.acceptedGaps[0]!, page: `${origin}${VRAGEN}` }];
  write();
  assert.equal((await checkSite(run, { navigationDelayMs: 20 })).ok, false);
});

test("an accepted gap covers one component: another component that fails on the same page is still refused", { timeout: 300_000 }, async () => {
  const accepted = model.acceptedGaps![0]!;
  const vraag = model.components.find((component) => component.id === "vraag")!;
  model.components = [...model.components, { ...vraag, id: "vraag2", descriptionNl: "Een tweede uitklapper met een vraag" }];
  try {
    model.acceptedGaps = [{ ...accepted, page: representativeWithout }];
    write();
    const check = await checkSite(run, { navigationDelayMs: 20 });
    assert.equal(check.ok, false);
    assert.deepEqual(check.problems.map((problem) => /^component "([^"]+)"/.exec(problem)?.[1]), ["vraag2"], check.problems.join("\n"));
    assert.deepEqual(check.replays.filter((replay) => replay.kind === "component").map((replay) => [replay.id, replay.onPageTypes!.find((row) => row.pageType === typeWithoutQuestions)!.accepted]), [["vraag", true], ["vraag2", false]]);
    // An entry from before `component` was asked matches no component, and check-site says what to add.
    const { component, ...withoutComponent } = { ...accepted, page: representativeWithout };
    void component;
    model.acceptedGaps = [withoutComponent];
    write();
    const old = await checkSite(run, { navigationDelayMs: 20 });
    assert.equal(old.ok, false);
    assert.deepEqual(old.problems, [`acceptedGaps[0]: bij "${NOT_OPENED_ON_PAGE_TYPE}" hoort "component", het id van het onderdeel dat daar niet opengaat; zonder telt de regel voor geen enkel onderdeel`]);
  } finally {
    model.components = model.components.filter((component) => component.id !== "vraag2");
    model.acceptedGaps = [{ ...accepted, page: representativeWithout }];
  }
});

test("the inventory chooses the search term of the run, and another term of the explorer passes only when its page shows the word", { timeout: 300_000 }, async () => {
  // Three pages that share no word but the name of the site and fixed text: no word scores, and the run searches with the fixed term.
  assert.equal((await readJson<{ searchTerm?: string }>(join(run, "inventory.json"))).searchTerm, undefined);
  write();
  assert.equal(searchTermForRun(run), "test");
  try {
    model.searchTerm = { term: "veelgestelde", page: `${origin}${VRAGEN}` };
    write();
    assert.equal(searchTermForRun(run), "veelgestelde");
    const passed = await checkSite(run, { navigationDelayMs: 20 });
    assert.deepEqual(passed.problems, []);
    model.searchTerm = { term: "afvalkalender", page: `${origin}${OPENINGSTIJDEN}` };
    write();
    const refused = await checkSite(run, { navigationDelayMs: 20 });
    assert.deepEqual(refused.problems, [`searchTerm: het woord "afvalkalender" staat niet in de tekst van ${origin}${OPENINGSTIJDEN}; kies een woord dat op die pagina staat, of een andere pagina`]);
  } finally {
    delete model.searchTerm;
    write();
  }
});

test("a component written as on every page is tried on the page types, and the advice says to give a list when it is not on every page", { timeout: 300_000 }, async () => {
  const vraag = model.components.find((component) => component.id === "vraag")!;
  const accepted = model.acceptedGaps;
  const listed = vraag.pageTypes;
  try {
    (vraag as unknown as { pageTypes: string }).pageTypes = ALL_PAGE_TYPES;
    write();
    const passed = await checkSite(run, { navigationDelayMs: 20 });
    assert.deepEqual(passed.problems, []);
    assert.deepEqual(passed.replays.find((replay) => replay.id === "vraag")!.onPageTypes!.map((row) => [row.pageType, row.reached, row.accepted]), model.pageTypes.map((type) => [type.id, type.id !== typeWithoutQuestions, type.id === typeWithoutQuestions]), "every page type, since there are no more than check-site tries");
    delete model.acceptedGaps;
    write();
    const refused = await checkSite(run, { navigationDelayMs: 20 });
    assert.equal(refused.problems.length, 1, refused.problems.join("\n"));
    assert.match(refused.problems[0]!, new RegExp(`^component "vraag" .*paginatype "${typeWithoutQuestions}".*Het onderdeel heeft "pageTypes": "all"; staat het niet op elke pagina, geef dan de lijst van paginatypen waar het wel staat\\.$`));
  } finally {
    vraag.pageTypes = listed;
    if (accepted) model.acceptedGaps = accepted;
    write();
  }
});

test("check-site replays a part with sendsTo twice, and refuses a pattern that one of the addresses does not fall under or that every address falls under", { timeout: 300_000 }, async () => {
  assert.match(chatSocket, /^ws:\/\/127\.0\.0\.1:\d+\/ws\/chat\/[A-Za-z]{16}$/, "the answer of the click names the socket");
  const chat = model.components.find((component) => component.id === "chat")!;
  const before = { ...chat };
  const ws = origin.replace(/^http/, "ws");
  // A model that passed without the chat recipe set it aside as unused.
  const unused = join(run, "recipes", "unused", "component-chat.json");
  if (existsSync(unused)) renameSync(unused, join(run, "recipes", "component-chat.json"));
  const withPattern = async (sendsTo: string) => {
    Object.assign(chat, { pageTypes: [typeWithQuestions], recipe: "component-chat", postcondition: { kind: "expanded", selector: "button.chat-knop" }, notOpenedNl: undefined, sendsTo });
    write();
    return checkSite(run, { navigationDelayMs: 20 });
  };
  try {
    const passed = await withPattern(`${ws}/ws/chat/*`);
    assert.deepEqual(passed.problems, []);
    const seen = passed.replays.find((replay) => replay.id === "chat")!.sendsTo!;
    assert.equal(seen.pattern, `${ws}/ws/chat/*`);
    assert.equal(seen.seen.length, 2);
    for (const addresses of seen.seen) assert.equal(addresses.filter((address) => /\/ws\/chat\/[A-Za-z]{16}$/.test(address)).length, 1, addresses.join());
    assert.notEqual(seen.seen[0]!.find((address) => address.startsWith("ws")), seen.seen[1]!.find((address) => address.startsWith("ws")), "a token of its own per replay");
    const other = await withPattern(`${ws}/ws/kamer/*`);
    assert.equal(other.ok, false);
    assert.equal(other.problems.length, 1, other.problems.join("\n"));
    assert.match(other.problems[0]!, /^component "chat": sendsTo "ws:.*\/ws\/kamer\/\*" past niet: bij de eerste keer afspelen van het recept ging geen socket naar een adres onder dit patroon \(wel naar ws:.*\/ws\/chat\/[A-Za-z]{16}\)/);
    const everything = await withPattern(`${ws}/*`);
    assert.equal(everything.ok, false);
    assert.match(everything.problems.join("\n"), /components\[3\]: sendsTo "ws:.*\/\*" past op elk adres van http:\/\/127\.0\.0\.1:\d+/);
  } finally {
    for (const key of Object.keys(chat)) delete (chat as unknown as Record<string, unknown>)[key];
    Object.assign(chat, before);
    write();
  }
});

test("check-site names a blocked request the run may send as a rule that no longer holds (#724)", { timeout: 300_000 }, async () => {
  const manifestPath = join(run, "manifest.json");
  const manifest = readFileSync(manifestPath, "utf8");
  const zoeken = model.components.find((component) => component.id === "zoeken")!;
  const at = model.components.findIndex((component) => component.id === "zoeken");
  // A refusal that named only the method, from the round before the run had the right.
  const evidence = join(run, "observations", "verken-724");
  const refusal = { at: "2026-11-29T09:00:00.000Z", kind: "method", method: "POST", url: `${origin}/admin-ajax.php`, resourceType: "xhr" };
  try {
    // The right to send to its own address, as --allow-writes records it for a site on this machine.
    const recorded = JSON.parse(manifest) as Record<string, unknown>;
    writeFileSync(manifestPath, JSON.stringify({ ...recorded, writes: { origin, local: true, declaredBy: null, declaredAt: "2026-11-30T10:00:00.000Z" } }));
    writeSignedObservation(run, "verken-724", 1, { blocked: [refusal] });
    zoeken.blockedRequests = [{ method: "POST", address: `${new URL(origin).host}/admin-ajax.php` }];
    write();
    const check = await checkSite(run, { navigationDelayMs: 20 });
    assert.equal(check.ok, false);
    assert.deepEqual(check.problems, [`components[${at}]: onderdeel "zoeken" noemt POST ${new URL(origin).host}/admin-ajax.php onder blockedRequests, maar deze run mag naar ${origin} versturen, en in de waarnemingen is dit verzoek van voor dat recht tegengehouden; haal het weg uit blockedRequests`]);
  } finally {
    delete zoeken.blockedRequests;
    rmSync(evidence, { recursive: true, force: true });
    writeFileSync(manifestPath, manifest);
    write();
  }
});

test("a component whose postcondition holds before its steps is told in the same round what its steps change", { timeout: 300_000 }, async () => {
  // A recipe that only points at the main content: it is on the fresh page already, and pointing at it shows nothing new.
  const recipePath = join(run, "recipes", "component-kop.json");
  const vraag = JSON.parse(readFileSync(join(run, "recipes", "component-vraag.json"), "utf8")) as { steps: unknown[] };
  writeFileSync(recipePath, JSON.stringify({ ...vraag, steps: [...vraag.steps.slice(0, -1), { command: "hover", args: [], options: {}, target: ["#inhoud"] }] }, null, 2));
  const listed = model.components;
  model.components = [...listed, { id: "kop", type: "other", descriptionNl: "Inhoud van de pagina", pageTypes: [typeWithQuestions], viewport: null, recipe: "component-kop", postcondition: { kind: "visible", selector: "#inhoud" } }];
  try {
    write();
    const check = await checkSite(run, { navigationDelayMs: 20 });
    const problem = check.problems.find((entry) => entry.startsWith('component "kop"')) ?? "";
    assert.match(problem, /de postconditie geldt al op de verse pagina, voor de eerste stap .*; ze bewijst dus niets\. Ook met een andere postconditie keurt de controle dit recept af: na het recept is niets nieuws zichtbaar geworden/, check.problems.join("\n"));
  } finally {
    model.components = listed;
    rmSync(recipePath, { force: true });
    write();
  }
});

test("a check replays only what changed or did not pass, and goes on where an earlier one was cut off (#460)", { timeout: 300_000 }, async () => {
  const listed = model.components;
  const accepted = model.acceptedGaps;
  delete model.acceptedGaps;
  const toolbox = { commit: "abc", dirty: false };
  const vraag = { ...listed.find((component) => component.id === "vraag")!, pageTypes: [typeWithQuestions] };
  const withVraag = (changed: Partial<typeof vraag>): void => {
    model.components = listed.map((component) => (component.id === "vraag" ? { ...vraag, ...changed } : component));
    write();
  };
  const kept = (check: Awaited<ReturnType<typeof checkSite>>): [string, boolean][] => check.replays.map((replay) => [replay.id, replay.replayedAt !== undefined]);
  try {
    // Cut off after the first recipe: the check wrote what it had found.
    withVraag({});
    await assert.rejects(checkSite(run, { navigationDelayMs: 20, toolbox, progress: (line) => { if (line.includes("component vraag")) throw new Error("afgekapt"); } }), /afgekapt/);
    const first = await checkSite(run, { navigationDelayMs: 20, toolbox });
    assert.deepEqual([first.problems, kept(first)], [[], [["cookies", true], ["vraag", false]]]);
    // Words for the reader change nothing a recipe does: nothing is replayed, and the outcome is the same.
    withVraag({ descriptionNl: "Uitklapper met een vraag van een inwoner en het antwoord" });
    const lines: string[] = [];
    const same = await checkSite(run, { navigationDelayMs: 20, toolbox, progress: (line) => lines.push(line) });
    assert.match(lines[0]!, /0 recepten afspelen; 2 niet veranderd sinds een eerdere controle en overgenomen/);
    assert.deepEqual([same.ok, same.reused, kept(same)], [true, 2, [["cookies", true], ["vraag", true]]]);
    assert.deepEqual(same.operables, first.operables);
    const plain = (check: typeof same) => check.replays.map(({ replayedAt: _at, ...replay }) => replay);
    assert.deepEqual(plain(same), plain(first));
    // Another postcondition is another question: only that recipe is replayed, and what fails is not taken over next time.
    withVraag({ postcondition: { kind: "visible", selector: "#bestaat-niet" } });
    for (let round = 0; round < 2; round++) {
      const refused = await checkSite(run, { navigationDelayMs: 20, toolbox });
      assert.deepEqual([refused.ok, kept(refused)], [false, [["cookies", true], ["vraag", false]]]);
    }
    withVraag({});
    assert.deepEqual(kept(await checkSite(run, { navigationDelayMs: 20, toolbox, fresh: true })), [["cookies", false], ["vraag", false]]);
  } finally {
    model.components = listed;
    if (accepted) model.acceptedGaps = accepted;
    write();
  }
});

test("redirectLeftScope: alleen een doorverwijzing naar buiten de run", () => {
  assert.equal(redirectLeftScope("page.goto: net::ERR_BLOCKED_BY_CLIENT at https://site.example/a (geweigerd: GET https://other.example/a (doorverwijzing vanaf https://site.example/a))"), true);
  assert.equal(redirectLeftScope("page.goto: net::ERR_CONNECTION_REFUSED at https://site.example/a"), false);
});

test("the next task names how long the last check took, and from five minutes on says to run it in the background (#460)", () => {
  assert.equal(lastCheckDurationNl(70, 1), "De vorige controle van stap 7 duurde 1 minuut voor 1 recept.");
  assert.match(lastCheckDurationNl(1800, 24), /^De vorige controle van stap 7 duurde 30 minuten voor 24 recepten\. .*op de achtergrond/);
  assert.equal(lastCheckDurationNl(70, 24, 23), "De vorige controle van stap 7 duurde 1 minuut voor 1 recept (23 overgenomen van een eerdere controle).");
});
