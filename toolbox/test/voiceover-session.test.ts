import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { after, before, test } from "node:test";
import { chromium, type Browser } from "playwright";
import { GuestQueue, type Guest, type GuestAnswer, type Versions } from "../src/lib/voiceover.ts";
import { Daemon, type Response } from "../src/session/daemon.ts";
import type { Observation } from "../src/session/observations.ts";
import type { Env } from "../src/session/surface.ts";
import { UNAVAILABLE_NL, VOICEOVER_FOR_TESTS, voiceoverOutcome } from "../src/session/voiceover-command.ts";
import { startServer, type FixtureServer } from "./fixtures/session-site/server.ts";
import { tempDir } from "./temp-dir.ts";

// The session command `voiceover` from start to end, without a virtual Mac: the guest is played
// by an object that takes the files and commands the real one takes, and plays the test page it
// gets in Chromium, the way Safari plays it in the virtual Mac. What VoiceOver would say is made
// up from the page: these tests are about the test page, the rules and the record, not about VoiceOver.

const VERSIONS: Versions = { macos: "26.4", build: "25E246", safari: "26.4", node: "v24.21.0", language: "en_US" };

let site: FixtureServer;
let run: string;
let pages: string;
let daemon: Daemon;
let browser: Browser;
const guest = { running: true, forwarded: [] as string[][], closed: 0, seen: [] as { dialogOpen: boolean; kind: string; message: string; ownScript: string | null }[], keys: [] as { focus: string; skipShown: boolean; menuOpen: boolean; onTestPage: boolean }[] };

/** What the reader in the guest answers for a test page: played in Chromium, with the control pressed by its name. */
async function playInBrowser(files: Map<string, Buffer>, url: string, steps: number, press: string | null): Promise<GuestAnswer> {
  const name = url.split("/pages/")[1]!;
  const file = join(pages, name);
  writeFileSync(file, files.get(`pages/${name}`)!);
  const page = await browser.newPage();
  try {
    await page.goto(pathToFileURL(file).href);
    await page.waitForFunction(() => location.hash.includes("%22done%22%3Atrue"), null, { timeout: 15_000 });
    const start = page.url();
    guest.seen.push(await page.evaluate(() => ({ dialogOpen: (document.getElementById("feedback") as HTMLDialogElement | null)?.open === true, kind: (document.getElementById("kind") as HTMLSelectElement | null)?.value ?? "", message: (document.getElementById("message") as HTMLTextAreaElement | null)?.value ?? "", ownScript: document.documentElement.dataset.ownScript ?? null })));
    // Where focus is after the steps, whether the skip link shows, whether the menu in the shadow root opened, and whether Safari is still on the test page.
    guest.keys.push(await page.evaluate(() => ({ focus: document.activeElement?.id || document.activeElement?.localName || "", skipShown: (document.getElementById("skip")?.getBoundingClientRect().left ?? -1) >= 0, menuOpen: document.querySelector("site-menu")?.shadowRoot?.querySelector("button")?.getAttribute("aria-expanded") === "true", onTestPage: location.protocol === "file:" })));
    const spoken = await page.evaluate(() => [...document.querySelectorAll("dialog[open] h2, dialog[open] button")].map((element) => `${element.textContent!.trim()} ${element.localName === "button" ? "button" : "heading level 2"}`));
    let pressed: GuestAnswer["press"];
    if (press) {
      const index = spoken.findIndex((phrase) => phrase.toLowerCase().includes(press.toLowerCase()));
      if (index === -1) pressed = { asked: press, step: null };
      else {
        await page.getByRole("button", { name: spoken[index]!.replace(/ button$/, ""), exact: true }).click();
        await page.waitForTimeout(400);
        const byItself = await page.evaluate(() => [...document.querySelectorAll("[role=status]:not([hidden]), [role=alert]:not([hidden])")].map((element) => element.textContent!.trim()).filter(Boolean));
        pressed = { asked: press, step: index + 1, control: spoken[index]!, spokenByItself: byItself };
      }
    }
    return { ok: true, url: start, title: await page.title(), spoken: spoken.slice(0, steps), ended: false, ...(await page.evaluate(() => { const modal = (JSON.parse(decodeURIComponent(location.hash.slice("#loep-played=".length))) as { page: { modal: string | null } }).page.modal; return modal === null ? {} : { dialog: modal }; })), preferences: "de voorkeuren waarmee VoiceOver wordt geleverd", ...(pressed ? { press: pressed } : {}), marks: { start, end: page.url() }, versions: VERSIONS };
  } finally {
    await page.close();
  }
}

function fakeGuest(): Guest {
  const files = new Map<string, Buffer>();
  const answers = new Map<string, Promise<GuestAnswer>>();
  return {
    state: async () => (guest.running ? "running" : "stopped"),
    boot: async () => undefined,
    halt: async () => undefined,
    forward: async (origins) => {
      guest.forwarded.push(origins);
      return () => void (guest.closed += 1);
    },
    exec: async (command) => {
      if (command.includes("base64 -D")) {
        const [, content, path] = /echo (\S+) \| base64 -D > "\$HOME\/loep-voiceover\/([^"]+)"/.exec(command)!;
        files.set(path!, Buffer.from(content!, "base64"));
        return "copied";
      }
      if (command === 'echo "$HOME"') return "/Users/lume";
      if (command.includes("reader.js") && command.includes("'read'")) {
        const out = /rm -f (\S+\.json)/.exec(command)![1]!;
        const words = [...command.matchAll(/'((?:[^']|'\\'')*)'/g)].map((match) => match[1]!.replace(/'\\''/g, "'"));
        const [, , url, steps, press, played] = words;
        assert.equal(played, "played", "the reader is told to wait for the test page");
        answers.set(out, playInBrowser(files, url!, Number(steps), press || null));
        return "started";
      }
      if (command.startsWith("cat /tmp/loep-voiceover-")) {
        const answer = answers.get(/cat (\S+)/.exec(command)![1]!);
        return answer ? JSON.stringify(await answer) : "";
      }
      return "";
    },
  };
}

before(async () => {
  site = await startServer();
  run = tempDir("loep-voiceover-session-");
  pages = tempDir("loep-voiceover-pages-");
  daemon = await Daemon.create(run, { hosts: [new URL(site.origin).host], baseUrl: `${site.origin}/`, strict: false }, { navigationDelayMs: 0, secondBrowsers: false });
  for (const session of ["main", "second"]) assert.equal((await daemon.handle({ op: "start", session })).ok, true);
  browser = await chromium.launch();
  VOICEOVER_FOR_TESTS.guest = fakeGuest();
  VOICEOVER_FOR_TESTS.queue = new GuestQueue({ file: join(pages, "vm.lock") });
});

after(async () => {
  VOICEOVER_FOR_TESTS.guest = null;
  VOICEOVER_FOR_TESTS.queue = null;
  await browser.close();
  await daemon.close();
  await site.close();
  rmSync(run, { recursive: true, force: true });
  rmSync(pages, { recursive: true, force: true });
});

type Print = Record<string, unknown> & { id: string; error?: string };

async function loep(command: string, args: string[] = [], options: Record<string, string | boolean> = {}, session = "main"): Promise<Print> {
  const response: Response = await daemon.handle({ op: "command", session, command, args, options });
  return response.print as Print;
}

const ref = async (selector: string, session = "main"): Promise<string> => String(((await loep("find", [`css:${selector}`], {}, session)).found as string[])[0]).split(" ")[0]!;
const used = async (session = "main"): Promise<number> => Number(String((await loep("status", [], {}, session)).commands).split(" ")[0]);
const record = (id: string): Observation => {
  const split = id.lastIndexOf("-");
  return JSON.parse(readFileSync(join(run, "observations", id.slice(0, split), `${id.slice(split + 1)}.json`), "utf8")) as Observation;
};

/** The feedback dialog open, with a kind chosen and a text filled in: three steps of the session. */
async function openFilled(session = "main"): Promise<void> {
  await loep("open", ["/voiceover.html"], {}, session);
  await loep("click", [await ref("#open-feedback", session)], {}, session);
  await loep("select", [await ref("#kind", session), "Compliment"], {}, session);
  await loep("type", [await ref("#message", session), "text"], {}, session);
}

test("without the virtual Mac the agent hears so, and the command costs nothing", async () => {
  guest.running = false;
  try {
    await loep("open", ["/voiceover.html"]);
    const spent = await used();
    const answer = await loep("voiceover");
    assert.equal(answer.error, UNAVAILABLE_NL);
    assert.equal(await used(), spent);
  } finally {
    guest.running = true;
  }
  // The guest gets a site on this machine only under a name that means the machine itself there too: refused before it is asked, for free.
  const start = { url: "http://site.test/", width: 1280, height: 800, scheme: "light" as const };
  await assert.rejects(voiceoverOutcome({ env: { runDir: run } as Env, current: { id: "x", start, steps: [] }, args: [], options: {}, images: null as never, blocked: [], resolveUrl: async (url) => url, loadRecipe: async () => assert.fail("no state was named") }), /onder een naam die de virtuele Mac niet kent; .*kostte niets/);
});

test("a window over the page is named in the answer, and closed in the session it is closed in Safari as well", async () => {
  await loep("open", ["/voiceover-notice.html"]);
  const covered = await loep("voiceover");
  assert.match(String(covered.dialog), /^er stond een venster open \("Cookies op deze website"\) en VoiceOver blijft daarin: de pagina erachter is niet voorgelezen\..*loep click/);
  await loep("click", [await ref("#refuse")]);
  const page = await loep("voiceover");
  assert.equal(page.state, "de toestand van je sessie: 1 van 1 stappen in Safari gespeeld");
  assert.equal(page.dialog, undefined);
});

test("VoiceOver reads the state of the session: the page is fetched once, the steps are played with the site's own script, and the mail program does not open", async () => {
  await openFilled();
  const before = site.requests.length;
  const answer = await loep("voiceover", [], { press: "Via e-mail button", "no-mailto": true });
  assert.equal(answer.error, undefined, JSON.stringify(answer));
  assert.equal(answer.state, "de toestand van je sessie: 3 van 3 stappen in Safari gespeeld");
  assert.equal(answer.notReached, undefined);
  // In the browser of the guest: the dialog open, the choices made, and the page's own script ran from the site.
  assert.deepEqual(guest.seen.at(-1), { dialogOpen: true, kind: "Compliment", message: "Testbericht van loep (toegankelijkheidsonderzoek), niet beantwoorden", ownScript: "ran" });
  assert.deepEqual(answer.spoken, ["Uw e-mailprogramma is geopend."]);
  assert.deepEqual(answer.heldBack, ["e-mailprogramma niet geopend: GET mailto:test@example.com?subject=Feedback"]);
  assert.deepEqual(answer.changed, ["een mailto-adres opent het e-mailprogramma niet"]);
  assert.equal(answer.waited, "niet gewacht op de virtuele Mac");
  // The site is on this machine: the guest got a way back to it, and it was closed after the reading.
  assert.deepEqual(guest.forwarded.at(-1), [site.origin]);
  assert.equal(guest.closed, guest.forwarded.length);
  assert.match(String(answer.note), /VoiceOver met Safari.*NVDA en JAWS/);
  // The page itself was asked for once, with GET; the site's own script and style came from the site.
  const since = site.requests.slice(before);
  assert.equal(since.filter((request) => request.path === "/voiceover.html").length, 1);
  assert.ok(since.some((request) => request.path === "/voiceover.js"));
  assert.ok(since.every((request) => request.method === "GET"), JSON.stringify(since));

  // The record: a measurement by VoiceOver, with the test page and what it played and held back.
  const observation = record(answer.id);
  const result = observation.result as { methods: { implementation: string; version: string; result: { simulated: boolean } }[]; testPage: { reached: boolean; file: string; sourceSha256: string; heldBack: { kind: string }[]; plan: { how: string }[] }; waited: { seconds: number; ahead: number } };
  assert.equal(result.methods[0]!.implementation, "voiceover");
  assert.equal(result.methods[0]!.result.simulated, false);
  assert.equal(result.testPage.reached, true);
  assert.deepEqual(result.testPage.plan.map((step) => step.how), ["click", "select", "fill"]);
  assert.deepEqual(result.testPage.heldBack.map((entry) => entry.kind), ["mailto"]);
  assert.match(result.testPage.sourceSha256, /^[0-9a-f]{64}$/);
  assert.ok(existsSync(join(run, result.testPage.file)));
  assert.ok(observation.images.some((image) => image.path === result.testPage.file), "the test page is evidence with its hash");
  assert.deepEqual(observation.state.steps.map((step) => step.command), ["click", "select", "type"]);
});

test("a form that would send is held back in Safari, and what the site does then is what VoiceOver hears", async () => {
  await openFilled();
  const posted = site.requests.filter((request) => request.method !== "GET").length;
  const answer = await loep("voiceover", [], { press: "Versturen button" });
  assert.equal(answer.error, undefined, JSON.stringify(answer));
  assert.deepEqual(answer.heldBack, [`verzoek tegengehouden: POST ${site.origin}/submit`]);
  assert.deepEqual(answer.spoken, ["Versturen is niet gelukt."]);
  assert.equal(site.requests.filter((request) => request.method !== "GET").length, posted, "nothing reached the server");
});

test("with --no-popup a new window does not open, and the answer says the page was changed", async () => {
  await openFilled();
  const answer = await loep("voiceover", [], { press: "Via een nieuw venster button", "no-popup": true });
  assert.deepEqual(answer.spoken, ["Het nieuwe venster opende niet."]);
  assert.match(String((answer.heldBack as string[])[0]), /^nieuw venster niet geopend: GET .*\/elsewhere\.html$/);
  assert.deepEqual(answer.changed, ["window.open en links met target=_blank zijn vervangen: een nieuw venster opent niet"]);
});

test("a saved state is read by its name, and a state with a step Safari cannot play is refused for free", async () => {
  await openFilled();
  assert.equal((await loep("state", ["save", "feedback-ingevuld"])).saved, "feedback-ingevuld");
  await loep("open", ["/voiceover.html"]);
  const named = await loep("voiceover", [], { state: "feedback-ingevuld" });
  assert.equal(named.state, "toestand feedback-ingevuld: 3 van 3 stappen in Safari gespeeld");

  // A click in an embedded frame: the test page cannot get in there, and that is known before Safari is asked.
  await loep("open", ["/voiceover-keys.html"]);
  const inFrame = String(((await loep("find", ["Knop in het kader"])).found as string[])[0]).split(" ")[0]!;
  assert.equal((await loep("click", [inFrame])).error, undefined);
  const spent = await used();
  const refused = await loep("voiceover");
  assert.match(String(refused.error), /niet na te spelen: stap 1 \(click\) het element staat in een ingesloten venster.*Dit commando kostte niets/);
  assert.equal(await used(), spent);
});

test("a state that starts with Tab is played: the skip link gets focus, following it stays on the test page, and the next Tab goes on in the content", async () => {
  await loep("open", ["/voiceover-keys.html"]);
  await loep("tab");
  const first = await loep("voiceover");
  assert.equal(first.error, undefined, JSON.stringify(first));
  assert.equal(first.state, "de toestand van je sessie: 1 van 1 stappen in Safari gespeeld");
  assert.deepEqual(guest.keys.at(-1), { focus: "skip", skipShown: true, menuOpen: false, onTestPage: true });
  // The answer says the Tab was not a key in Safari.
  assert.match(String(first.imitated), /^Tab is in Safari niet ingedrukt/);

  await loep("key", ["Enter"]);
  // Where the browser of the session itself lands: the first link of the content, past the menu.
  assert.match(String(((await loep("tab")).stops as string[])[0]), /Naar het formulier/);
  const followed = await loep("voiceover");
  assert.equal(followed.state, "de toestand van je sessie: 3 van 3 stappen in Safari gespeeld");
  assert.equal(followed.notReached, undefined);
  assert.deepEqual(guest.keys.at(-1), { focus: "first-in-content", skipShown: false, menuOpen: false, onTestPage: true });
  const plan = (record(followed.id).result as { testPage: { plan: { how: string }[]; played: { steps: { note: string | null }[] } } }).testPage;
  assert.deepEqual(plan.plan.map((step) => step.how), ["key", "key", "key"]);
  assert.match(plan.played.steps[0]!.note!, /Tab nagedaan in de pagina/);
});

test("Tab passes what a closed details hides, a link to the top keeps focus, and a Tab from an embedded frame is not guessed", async () => {
  await loep("open", ["/voiceover-keys.html"]);
  // The session: skip link, menu button, summary, first link of the content, link to the top. The link inside the closed details is no stop.
  const stops = (await loep("tab", ["5"])).stops as string[];
  assert.match(String(stops[3]), /Naar het formulier/);
  assert.match(String(stops[4]), /Naar boven/);
  await loep("key", ["Enter"]);
  const top = await loep("voiceover");
  assert.equal(top.notReached, undefined, JSON.stringify(top));
  assert.equal(guest.keys.at(-1)!.focus, "to-top");
  assert.equal(guest.keys.at(-1)!.onTestPage, true);

  // One Tab further is the frame, and the next goes on inside it, where the test page cannot follow.
  await loep("tab", ["2"]);
  const inFrame = await loep("voiceover");
  assert.match(String(inFrame.notReached), /^stap 3 \(tab\): de focus staat op een ingesloten venster/);
});

test("a button in a shadow root is found and pressed, and the answer says which scripts of the page did not work in Safari", async () => {
  await loep("open", ["/voiceover-keys.html"]);
  const menu = ((await loep("find", ["Menu"])).found as string[]).find((line) => / button: /.test(line))!.split(" ")[0]!;
  assert.equal((await loep("click", [menu])).error, undefined);
  const answer = await loep("voiceover");
  assert.equal(answer.state, "de toestand van je sessie: 1 van 1 stappen in Safari gespeeld");
  assert.equal(guest.keys.at(-1)!.menuOpen, true);
  // The module comes from another origin than the file of the test page: the browser does not fetch it, and its element stays undefined.
  assert.match(String(answer.notLoaded), /^1 van de 2 custom elements is in Safari niet gedefinieerd \(site-late\); Safari kon 1 script niet ophalen \(http:\/\/[^)]*\/voiceover-late\.js\)\. .*geen bewijs dat het op de site ontbreekt\. Een script van het type module/);
  assert.equal(answer.scripts, undefined);
  assert.deepEqual((record(answer.id).result as { testPage: { loaded: { custom: number; undefined: number; names: string[] } } }).testPage.loaded.names, ["site-late"]);

  // A page whose scripts all came: one line that says so.
  await loep("open", ["/voiceover.html"]);
  const whole = await loep("voiceover");
  assert.equal(whole.scripts, "Safari kon elk script van de pagina ophalen; de pagina heeft geen custom elements");
  assert.equal(whole.notLoaded, undefined);
  assert.equal(whole.imitated, undefined);
});

test("two agents that ask at the same time are read one after the other, and the second hears it waited", async () => {
  await openFilled("main");
  await openFilled("second");
  const [first, second] = await Promise.all([loep("voiceover", [], {}, "main"), loep("voiceover", [], {}, "second")]);
  const waits = [first, second].map((answer) => (record(answer.id).result as { waited: { ahead: number } }).waited.ahead).sort();
  assert.deepEqual(waits, [0, 1]);
});
