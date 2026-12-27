import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser } from "playwright";
import { launchBrowser } from "../src/browser/session.ts";
import { listenToRunMedia, mediaOfRun, type MediaPlace } from "../src/commands/listen-media.ts";
import { inventory } from "../src/commands/inventory.ts";
import { ModelSweep } from "../src/commands/modelsweep.ts";
import { StreamRecorder } from "../src/commands/stream-recorder.ts";
import { collectFacts } from "../src/instruments/facts.ts";
import { sha256File, writeJson } from "../src/lib/canonical.ts";
import { listening } from "../src/lib/listening-evidence.ts";
import type { RunData } from "../src/lib/rundata.ts";
import { tempDir } from "./temp-dir.ts";

/**
 * A dialog with one player for two films, opened by two buttons, and a player in an embedded window that gets its film from a
 * button in that window. The films play from a blob: address, so each has to be recorded in its own state.
 */
const FILMS = join(import.meta.dirname, "..", "fixtures", "src", "kijkpunt", "film");
const PLAYER = `async function toon(naam) { const film = document.querySelector("video"); film.src = URL.createObjectURL(await (await fetch("/" + naam + ".webm")).blob()); }`;
const PAGE = `<!doctype html><html lang="nl"><head><meta charset="utf-8"><title>Films</title></head><body><main><h1>Films</h1>
<button id="een" onclick="open_('stalling', 'De stalling')">Film over de stalling</button><button id="twee" onclick="open_('raad', 'De raad')">Film over de raad</button>
<dialog><h2 id="kop"></h2><video id="film" controls></video></dialog><iframe src="/venster" title="Venster" width="400" height="300"></iframe></main>
<script>${PLAYER} function open_(naam, titel) { document.getElementById("kop").textContent = "Dit is " + titel; document.querySelector("dialog").showModal(); toon(naam); }</script></body></html>`;
const WINDOW = `<!doctype html><html lang="nl"><head><meta charset="utf-8"><title>Venster</title></head><body><video id="film" controls></video><script>${PLAYER} toon("stalling");</script></body></html>`;

let server: Server;
let browser: Browser;
let origin: string;
let run: string;

before(async () => {
  server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://site").pathname;
    if (path.endsWith(".webm")) return void response.writeHead(200, { "content-type": "video/webm" }).end(readFileSync(join(FILMS, path.slice(1))));
    if (path !== "/" && path !== "/venster") return void response.writeHead(404).end();
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(path === "/" ? PAGE : WINDOW);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  run = tempDir("loep-stream-state-");
  await inventory({ baseUrl: `${origin}/`, out: run, maxPages: 1, fixedUrls: [`${origin}/`] });
  mkdirSync(join(run, "recipes"), { recursive: true });
  const component = (name: string, button: string, text: string): Record<string, unknown> => {
    writeFileSync(join(run, "recipes", `${name}.json`), JSON.stringify({ id: name, name, savedBy: "explore:verken", savedAt: "2026-12-24T00:00:00.000Z", url: `${origin}/`, domSha256: null, start: { url: `${origin}/`, width: 1280, height: 800, scheme: "light" }, steps: [{ command: "click", args: [], options: {}, target: [button] }] }));
    return { id: name, type: "dialog", descriptionNl: text, pageTypes: ["type-1"], viewport: null, recipe: name, postcondition: { kind: "text-visible", text } };
  };
  writeFileSync(join(run, "sample.json"), JSON.stringify({ items: [] }));
  const model = {
    version: 1,
    baseUrl: `${origin}/`,
    descriptionNl: "Een proefsite met twee films in één dialoogvenster.",
    pageTypes: [{ id: "type-1", descriptionNl: "Startpagina", representative: `${origin}/`, pages: [`${origin}/`] }],
    blockers: [],
    components: [component("film-een", "#een", "Dit is De stalling"), component("film-twee", "#twee", "Dit is De raad")],
    processes: [],
    frames: [],
    notesNl: [],
  };
  writeFileSync(join(run, "site.json"), JSON.stringify(model));
  await writeJson(join(run, "site-check.json"), { ok: true, siteSha256: await sha256File(join(run, "site.json")), checkedAt: new Date().toISOString(), problems: [], replays: [], unusedRecipes: [] });
  browser = await launchBrowser();
});

after(async () => {
  await browser?.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  rmSync(run, { recursive: true, force: true });
});

test("one player with another film in each state gives a stream for each, recorded in its own state", async () => {
  const states = [];
  for (const opener of (await ModelSweep.load(run, browser)).openers()) {
    const { surface, reached, reasonNl } = await opener.open!();
    assert.ok(reached && surface, reasonNl ?? "");
    await surface.page.waitForFunction(() => document.querySelector("video")!.readyState >= 1);
    const facts = join("site-states", opener.base.id, "facts.json");
    mkdirSync(join(run, "site-states", opener.base.id), { recursive: true });
    writeFileSync(join(run, facts), JSON.stringify(await collectFacts(surface.page)));
    states.push({ id: opener.base.id, reached: true, url: `${origin}/`, viewport: { width: 1280, height: 800 }, files: { facts } });
    await surface.context.close();
  }
  writeFileSync(join(run, "site-states.json"), JSON.stringify({ states }));
  const streams = (await mediaOfRun(run)).filter((entry) => entry.stream && entry.seenOn[0]!.frame === null);
  assert.deepEqual(streams.map((entry) => entry.seenOn.map((seen) => seen.state)), [["film-een"], ["film-twee"]]);

  const recorder = new StreamRecorder(run);
  try {
    const recorded = await Promise.all(streams.map((entry, index) => recorder.at(entry.seenOn[0]!)(join(run, `${index}.webm`), (n) => join(run, `${index}-${n}.png`))));
    assert.deepEqual(recorded.map((entry) => (entry.ok ? Math.round(entry.recording.filmSeconds) : entry.reason)), [9, 12]);
    for (const entry of recorded) assert.ok(entry.ok && entry.recording.whole, JSON.stringify(entry));
  } finally {
    await recorder.close();
  }
});

test("a player of a state that was measured inside an embedded window is looked for in that window", async () => {
  const recorder = new StreamRecorder(run);
  const place: Pick<MediaPlace, "state" | "url" | "frame" | "where" | "measuredIn"> = { state: null, url: `${origin}/`, frame: null, where: "#film", measuredIn: `${origin}/venster` };
  try {
    const recorded = await recorder.at(place)(join(run, "venster.webm"), (n) => join(run, `venster-${n}.png`));
    assert.equal(recorded.ok ? Math.round(recorded.recording.filmSeconds) : recorded.reason, 9);
    const gone = await recorder.at({ ...place, measuredIn: `${origin}/ander` })(join(run, "ander.webm"), () => join(run, "ander.png"));
    assert.match(gone.ok ? "" : gone.reason, /ging niet opnieuw open \(het ingesloten venster .*\/ander stond er bij het opnemen niet\)/);
  } finally {
    await recorder.close();
  }
});

test("a hidden player with nothing to play keeps one row for the whole site", async () => {
  const own = join(run, "verborgen");
  const element = (visible: boolean, src: string | null) => ({ tag: "audio", src, visible, path: ["#lees"], frame: null, attributes: {}, listen: { src, tracks: [], section: { text: "" } } });
  const pages = ["een", "twee"];
  for (const page of pages) {
    mkdirSync(join(own, "pages", page), { recursive: true });
    writeFileSync(join(own, "pages", page, "facts.json"), JSON.stringify({ media: { elements: [element(false, null)] } }));
  }
  writeFileSync(join(own, "sample.json"), JSON.stringify({ items: pages.map((slug) => ({ url: `${origin}/${slug}`, slug })) }));
  assert.deepEqual((await mediaOfRun(own)).map((entry) => [entry.waiting, entry.seenOn.length]), [[true, 2]]);
  // Hidden and already fed: it can be recorded, so it is.
  writeFileSync(join(own, "pages", "een", "facts.json"), JSON.stringify({ media: { elements: [element(false, `blob:${origin}/1`)] } }));
  assert.deepEqual((await mediaOfRun(own)).map((entry) => [entry.waiting, entry.stream]), [[false, true], [true, true]]);
});

test("a window of a video service without a player gives a row that asks for a person (#505)", async () => {
  const own = join(run, "geen-speler");
  mkdirSync(join(own, "pages", "een"), { recursive: true });
  const vimeo = "https://player.vimeo.com/video/1?dnt=1";
  const youtube = "https://www.youtube.com/embed/voorbeeld?rel=0";
  const window = (src: string | null, visible = true) => ({ src, visible, path: ["main > iframe"] });
  const facts = (elements: unknown[]) => ({ iframes: [window(vimeo), window(youtube), window("https://player.vimeo.com/video/2", false), window("https://kaart.example/"), window(null)], media: { note: "", elements, framesNotInspected: [] } });
  const played = { tag: "video", src: null, visible: true, path: ["video"], frame: "https://www.youtube.com/embed/voorbeeld?rel=0&enablejsapi=1", attributes: {} };
  writeFileSync(join(own, "sample.json"), JSON.stringify({ items: [{ url: `${origin}/een`, slug: "een" }] }));
  writeFileSync(join(own, "pages", "een", "facts.json"), JSON.stringify(facts([played])));
  // YouTube's window has its player, a hidden window shows no video and a map is no player: only Vimeo's is without.
  assert.deepEqual((await mediaOfRun(own)).map((entry) => [entry.src, entry.absent ?? null]), [[played.frame, null], [vimeo, "Vimeo"]]);
  writeFileSync(join(own, "inventory.json"), JSON.stringify({ origin, baseUrl: `${origin}/`, pages: [{ url: `${origin}/een` }] }));
  writeFileSync(join(own, "pages", "een", "facts.json"), JSON.stringify({ ...facts([]), iframes: [window(vimeo)] }));
  const listened = await listenToRunMedia(own);
  assert.deepEqual(listened.files.map((row) => row.status), ["notRead"]);
  for (const criterion of ["1.2.2", "1.2.3", "1.2.5"]) {
    const [row] = listening({ listened } as unknown as RunData, criterion).files as { file: string; reasonNl: string }[];
    assert.equal(row!.file, vimeo);
    assert.match(row!.reasonNl, /^in het venster van Vimeo stond bij het meten geen speler, .* een mens moet hem bekijken$/);
  }
});
