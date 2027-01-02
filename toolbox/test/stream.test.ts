import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright";
import { startFixture, type FixtureServer } from "../fixtures/serve.ts";
import { INPAGE_PATH, launchBrowser, loadSampled } from "../src/browser/session.ts";
import { listenToRunMedia, type Listened } from "../src/commands/listen-media.ts";
import { collectFacts } from "../src/instruments/facts.ts";
import { compareCaptions } from "../src/instruments/listen-media.ts";
import { binary } from "../src/instruments/methods/registry.ts";
import { filmTime, inOneMoment, MOMENT_SECONDS, momentsOf, perMoment, PLAY_NAME, recordMedia, WHOLE_SECONDS, type Moment } from "../src/instruments/record-media.ts";
import { listening } from "../src/lib/listening-evidence.ts";
import type { RunData } from "../src/lib/rundata.ts";
import { Daemon } from "../src/session/daemon.ts";
import { tempDir } from "./temp-dir.ts";

let fixture: FixtureServer;
let browser: Browser;
let root: string;

before(async () => {
  root = tempDir("loep-stream-");
  fixture = await startFixture({ ports: { defect: 0, clean: 0, thirdParty: 0 }, logFile: join(root, "server.log") });
  browser = await launchBrowser();
});

after(async () => {
  await browser.close();
  await fixture.close();
  rmSync(root, { recursive: true, force: true });
});

/** Two moments of a film of 100 seconds: 0 to 9 and 40 to 49, one after the other in the file. */
const TWO: Moment[] = [{ from: 0, to: 9, inFile: 0 }, { from: 40, to: 49, inFile: 9 }];

test("a short film is recorded whole, a long one in moments from the first second to just before the end", () => {
  assert.deepEqual(momentsOf(WHOLE_SECONDS), [{ from: 0, seconds: WHOLE_SECONDS }]);
  assert.deepEqual(momentsOf(3610).map((moment) => moment.from), [0, 900, 1800, 2700, 3600]);
  // Just past the limit the moments still do not run into each other or past the end.
  for (const seconds of [WHOLE_SECONDS + 1, 60, 7200]) {
    const moments = momentsOf(seconds);
    for (const [index, moment] of moments.entries()) assert.ok(moment.from + MOMENT_SECONDS <= (moments[index + 1]?.from ?? seconds), `${seconds}: ${JSON.stringify(moments)}`);
  }
});

test("a time in the recording is given as the time in the film", () => {
  assert.equal(filmTime(TWO, 3), 3);
  assert.equal(filmTime(TWO, 12), 43);
  assert.equal(filmTime(TWO, 99), 49);
  assert.deepEqual(perMoment(TWO, { from: 7, to: 11 }), [{ from: 7, to: 9 }, { from: 40, to: 42 }]);
  assert.deepEqual(inOneMoment(TWO, { from: 8, to: 12, text: "a" }), { from: 40, to: 43, text: "a" });
});

test("the subtitles of a film recorded in moments are compared only where it was recorded", () => {
  const cue = (from: number, text: string): { from: number; to: number; text: string } => ({ from, to: from + 4, text });
  const cues = [cue(1, "De gemeente bouwt een stalling."), cue(20, "Hier hoorde de meting niets van."), cue(42, "Er is plaats voor zeshonderd fietsen.")];
  const heard = [cues[0]!, cues[2]!];
  const recording = { filmSeconds: 100, whole: false, moments: TWO, onPage: [], missedNl: [], notesNl: [] };
  assert.equal(compareCaptions(heard, cues, recording).coverage, 1);
  assert.equal(compareCaptions(heard, cues, recording).heard, 1, "a line outside the moments does not count as one that nobody said");
  assert.ok(compareCaptions(heard, cues, undefined).heard! < 1);
});

/** Speech is written out where whisper is; without it the recording is measured all the same. */
async function whisperOrNone(): Promise<boolean> {
  if ((await binary("whisper")).available) return true;
  process.env.LOEP_WHISPER = join(root, "geen-whisper");
  return false;
}

/** A page with one player on it. */
async function playerPage(html: string): Promise<Page> {
  const context = await browser.newContext();
  await context.addInitScript({ path: INPAGE_PATH });
  const page = await context.newPage();
  await page.goto(`${fixture.origins.clean}/`);
  await page.setContent(html);
  return page;
}

test("a player that does not give its picture and sound says why", async () => {
  const to = join(root, "geen.webm");
  const reasonOf = async (html: string): Promise<string> => {
    const page = await playerPage(html);
    try {
      const recorded = await recordMedia(page, ["#film"], to, (index) => join(root, `geen-${index}.png`));
      assert.equal(recorded.ok, false);
      return recorded.ok ? "" : recorded.reason;
    } finally {
      await page.context().close();
    }
  };
  assert.match(await reasonOf("<main><video id='film'></video><button>Speel af</button></main>"), /gaf het element geen beeld of geluid, ook niet na een druk op afspelen/);
  assert.match(await reasonOf(`<video id="film" src="${fixture.origins.thirdParty}/film/raad.webm"></video>`), /ander adres dat dat niet toestaat \(CORS\)/);
  assert.match(await reasonOf(`<video id="film" src="/bestaat-niet.mp4"></video>`), /formaat wordt niet ondersteund of de bron is weg/);
  assert.equal(existsSync(to), false, "nothing was recorded");
});

test("a press on play goes to the player itself, not to another button of the page", async () => {
  const page = await playerPage(`<main><button onclick="window.other=true">Speel het fragment af</button><section><video id="film"></video><button onclick="window.own=true">Speel af</button></section></main>`);
  try {
    await recordMedia(page, ["#film"], join(root, "knop.webm"), () => join(root, "knop.png"));
    assert.deepEqual(await page.evaluate(() => [(window as unknown as { own?: boolean }).own, (window as unknown as { other?: boolean }).other]), [true, undefined]);
  } finally {
    await page.context().close();
  }
});

test("a press on play is no press on a link, in a form, on a hidden button or on one with another purpose", async () => {
  const count = 'onclick="window.pressed=(window.pressed||0)+1"';
  for (const html of [
    `<section><a href="/contact.html" ${count}><video id="film"></video></a></section>`,
    `<section><video id="film"></video><a href="/contact.html"><button ${count}>Afspelen</button></a></section>`,
    `<section><video id="film"></video><form action="/contact.html"><button ${count}>Afspelen</button></form></section>`,
    `<section><div role="link" ${count}><video id="film"></video></div></section>`,
    `<section><video id="film"></video><button ${count}>Play - bestel nu</button><button ${count}>Speel af: verstuur aanvraag</button></section>`,
    `<section><video id="film"></video><button hidden ${count}>Afspelen</button><button disabled ${count}>Afspelen</button></section>`,
    `<section><video id="film"></video><button ${count}>Speel de quiz</button><button ${count}>Start aanvraag</button><button ${count}>Play Store</button></section>`,
    `<section><div><video id="film"></video></div><div><video></video><button ${count}>Afspelen</button></div></section>`,
  ]) {
    const page = await playerPage(html);
    try {
      const recorded = await recordMedia(page, ["#film"], join(root, "geenknop.webm"), () => join(root, "geenknop.png"));
      assert.equal(recorded.ok, false);
      assert.equal(await page.evaluate(() => (window as unknown as { pressed?: number }).pressed), undefined, html);
      assert.equal(new URL(page.url()).pathname, "/", html);
    } finally {
      await page.context().close();
    }
  }
  for (const name of ["Afspelen", "Speel af", "Play", "Play (k)", "Video afspelen", "Speel de video af", "Play Video"]) assert.match(name, PLAY_NAME);
  for (const name of ["Speel", "Start", "Speel het lied", "Speel de quiz", "Afspelen van de quiz", "Playlist", "Afspelen: koop een kaartje"]) assert.doesNotMatch(name, PLAY_NAME);
});

test("a press on play sends nothing and leaves the page where it is, also in a shadow root", async () => {
  const page = await playerPage("<main><div id='doos'></div></main>");
  const seen: string[] = [];
  page.on("requestfinished", (request) => void (request.method() !== "GET" && seen.push(request.url())));
  try {
    await page.evaluate(() => {
      const root = document.getElementById("doos")!.attachShadow({ mode: "open" });
      root.innerHTML = "<div><slot></slot><p><video id='film'></video></p></div><button>Video afspelen</button>";
      root.querySelector("button")!.addEventListener("click", () => {
        (window as unknown as { pressed: boolean }).pressed = true;
        void fetch("/contact.html", { method: "POST" }).catch(() => undefined);
        location.href = "/contact.html";
      });
    });
    await recordMedia(page, ["#doos", "#film"], join(root, "schaduw.webm"), () => join(root, "schaduw.png"));
    assert.equal(await page.evaluate(() => (window as unknown as { pressed?: boolean }).pressed), true);
    assert.equal(new URL(page.url()).pathname, "/");
    assert.deepEqual(seen, []);
  } finally {
    await page.context().close();
  }
});

/** A page at the address of YouTube's embedded player that gets its film as that player does: it asks for it with a POST once somebody presses play. */
async function youtubeLike(onPlay: string): Promise<{ page: Page; asked: string[] }> {
  const context = await browser.newContext();
  await context.addInitScript({ path: INPAGE_PATH });
  const asked: string[] = [];
  const film = readFileSync(join(import.meta.dirname, "..", "fixtures", "src", "kijkpunt", "film", "stalling.webm"));
  const html = `<!doctype html><html lang="nl"><body><div><video id="film" width="640" height="360"></video><button aria-label="Afspelen">&#9658;</button></div><script>document.querySelector("button").onclick = async () => { ${onPlay} };</script></body></html>`;
  await context.route(/^https:\/\/([a-z0-9.-]+\.)?(youtube|googlevideo)\.com\//, (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === "POST") asked.push(url.pathname);
    if (url.pathname === "/videoplayback") return route.fulfill({ body: film, contentType: "video/webm", headers: { "access-control-allow-origin": "*" } });
    if (url.pathname === "/api/timedtext") return route.fulfill({ json: { wireMagic: "pb3", events: [{ tStartMs: 0, dDurationMs: 9000 }, { tStartMs: 500, dDurationMs: 2000, segs: [{ utf8: "Goedemiddag, " }, { utf8: "welkom\nbij de raad." }] }, { tStartMs: 60000, dDurationMs: 2000, segs: [{ utf8: "Tot ziens." }] }] } });
    return url.pathname.startsWith("/youtubei/") ? route.fulfill({ json: { stream: "https://rr1---sn-voorbeeld.googlevideo.com/videoplayback" } }) : route.fulfill({ body: html, contentType: "text/html; charset=utf-8" });
  });
  const page = await context.newPage();
  await page.goto("https://www.youtube.com/embed/voorbeeld");
  return { page, asked };
}

test("the reads with which YouTube's player gets its film pass while it is recorded, and what it reports does not (#505)", async () => {
  const { page, asked } = await youtubeLike(`
    fetch("/youtubei/v1/log_event", { method: "POST", body: "{}" }).catch(() => undefined);
    const { stream } = await (await fetch("/youtubei/v1/player", { method: "POST", body: "{}" })).json();
    // A real service takes its time to answer.
    await new Promise((resolve) => setTimeout(resolve, 3000));
    const film = document.querySelector("video");
    film.src = URL.createObjectURL(await (await fetch(stream, { method: "POST" })).blob());
    await film.play();`);
  try {
    const recorded = await recordMedia(page, ["#film"], join(root, "youtube.webm"), (index) => join(root, `youtube-${index}.png`), SHORT);
    assert.ok(recorded.ok, JSON.stringify(recorded));
    assert.deepEqual(recorded.recording.missedNl, []);
    assert.deepEqual(asked, ["/youtubei/v1/player", "/videoplayback"]);
  } finally {
    await page.context().close();
  }
});

test("a player that stays still names what loep held back meanwhile (#505)", async () => {
  const { page, asked } = await youtubeLike(`await fetch("/youtubei/v1/log_event?key=geheim", { method: "POST", body: "{}" });`);
  try {
    const recorded = await recordMedia(page, ["#film"], join(root, "stil.webm"), () => join(root, "stil.png"));
    assert.match(recorded.ok ? "" : recorded.reason, /ook niet na een druk op afspelen; ondertussen hield loep tegen: POST https:\/\/www\.youtube\.com\/youtubei\/v1\/log_event$/);
    assert.deepEqual(asked, []);
  } finally {
    await page.context().close();
  }
});

/** The film of the test site in a player like YouTube's, which draws its subtitles itself: the element has no text track. */
const CAPTIONED = (subtitles: string): string => `
  const film = document.querySelector("video");
  ${subtitles}
  const { stream } = await (await fetch("/youtubei/v1/player", { method: "POST", body: "{}" })).json();
  film.src = URL.createObjectURL(await (await fetch(stream, { method: "POST" })).blob());
  await film.play();`;

test("subtitles that YouTube's player fetches for itself are read with their times, and say so when recognition made them (#505)", async () => {
  for (const automatic of [false, true]) {
    const { page } = await youtubeLike(CAPTIONED(`await fetch("/api/timedtext?v=voorbeeld&lang=nl&expire=99&signature=geheim&fmt=json3${automatic ? "&kind=asr" : ""}");`));
    try {
      const recorded = await recordMedia(page, ["#film"], join(root, "ondertiteld.webm"), (index) => join(root, `ondertiteld-${index}.png`), SHORT);
      assert.ok(recorded.ok, JSON.stringify(recorded));
      assert.deepEqual(recorded.facts.tracks, [{ kind: "captions", language: "nl", label: automatic ? "automatisch gemaakt" : "", src: `https://www.youtube.com/api/timedtext?v=voorbeeld&lang=nl${automatic ? "&kind=asr" : ""}`, cues: [{ from: 0.5, to: 2.5, text: "Goedemiddag, welkom bij de raad." }, { from: 60, to: 62, text: "Tot ziens." }], ...(automatic ? { automatic: true } : {}) }]);
    } finally {
      await page.context().close();
    }
  }
});

test("subtitles that a player draws over the picture are read from the page, and its button, title and hidden text are not (#505)", async () => {
  const { page } = await youtubeLike(CAPTIONED(`
    const over = (name, text, tag = "div", style = "") => {
      const part = document.createElement(tag);
      part.className = name;
      part.textContent = text;
      part.style = "position:absolute;left:200px;top:280px;" + style;
      film.parentElement.append(part);
      return part;
    };
    over("ytp-title", "De titel");
    over("ytp-subtitles-button", "Ondertitels", "button");
    over("caption-help", "Verborgen uitleg", "div", "opacity:0");
    over("caption-below", "Bijschrift onder de video", "p", "top:900px");
    const line = over("caption-window", "");
    line.innerHTML = '<span style="display:block"><span>Eerst gaan we</span></span><span style="display:block"><span>kort in op de raad.</span></span>';
    film.addEventListener("timeupdate", () => { if (film.currentTime > 2) line.textContent = "Daarna volgt de rest."; });`));
  try {
    const recorded = await recordMedia(page, ["#film"], join(root, "getekend.webm"), (index) => join(root, `getekend-${index}.png`), { wholeSeconds: 20, moments: 3, momentSeconds: 1.5 });
    assert.ok(recorded.ok, JSON.stringify(recorded));
    const [track, ...rest] = recorded.facts.tracks;
    assert.deepEqual([track!.kind, track!.src, rest.length], ["drawn", null, 0], JSON.stringify(recorded.facts.tracks));
    assert.deepEqual(track!.cues!.map((cue) => cue.text), ["Eerst gaan we kort in op de raad.", "Daarna volgt de rest."]);
    assert.ok(track!.cues![0]!.to > 1.5 && track!.cues![1]!.from >= 2 && track!.cues![1]!.to > 7, JSON.stringify(track!.cues));
  } finally {
    await page.context().close();
  }
});

/** The player of the test site, on its own page, with a film of nine seconds. */
async function kijkpunt(film = "stalling"): Promise<Page> {
  const context = await browser.newContext();
  await context.addInitScript({ path: INPAGE_PATH });
  const page = await context.newPage();
  await page.goto(`${fixture.origins.thirdParty}/speler.html?film=${film}`);
  return page;
}
const SHORT = { wholeSeconds: 4, moments: 3, momentSeconds: 1.5 };

test("a longer film is recorded in moments, and the player is put back as it was", async () => {
  const page = await kijkpunt();
  try {
    await page.evaluate(async () => {
      const film = document.querySelector("video")!;
      document.getElementById("speel")!.click();
      while (film.readyState < 4) await new Promise((resolve) => setTimeout(resolve, 50));
      film.loop = true;
      film.playbackRate = 2;
    });
    const recorded = await recordMedia(page, ["#film"], join(root, "momenten.webm"), (index) => join(root, `momenten-${index}.png`), SHORT);
    assert.ok(recorded.ok, JSON.stringify(recorded));
    const { recording } = recorded;
    assert.deepEqual([recording.whole, recording.missedNl], [false, []]);
    assert.deepEqual([...new Set(recording.moments.map((moment) => Math.round(moment.from)))].filter((from) => [0, 3, 7].includes(from)), [0, 3, 7]);
    for (const moment of recording.moments) assert.ok(moment.to > moment.from, JSON.stringify(recording.moments));
    // Recorded at the speed of the film: a second in the file is one of the film.
    const measured = recording.moments.reduce((sum, moment) => sum + moment.to - moment.from, 0);
    const last = recording.moments.at(-1)!;
    assert.ok(Math.abs(measured - (last.inFile + last.to - last.from)) < 1, JSON.stringify(recording.moments));
    assert.deepEqual(await page.evaluate(() => [document.querySelector("video")!.loop, document.querySelector("video")!.playbackRate, document.querySelector("video")!.paused]), [true, 2, false]);
  } finally {
    await page.context().close();
  }
});

test("a player that goes on with something else gives no whole film", async () => {
  const other = `${fixture.origins.thirdParty}/film/raad.webm`;
  // In the middle, and right after the end: an advertisement before the film is over before the film begins.
  for (const when of ["film.currentTime > 2", "film.ended"]) {
    const page = await kijkpunt();
    try {
      await page.evaluate(
        ([test, url]) => {
          const film = document.querySelector("video")!;
          const due = new Function("film", `return ${test}`) as (film: HTMLVideoElement) => boolean;
          const timer = setInterval(() => {
            if (!due(film)) return;
            clearInterval(timer);
            film.src = url!;
            void film.play();
          }, 50);
        },
        [when, other],
      );
      const recorded = await recordMedia(page, ["#film"], join(root, "reclame.webm"), (index) => join(root, `reclame-${index}.png`));
      assert.ok(recorded.ok, JSON.stringify(recorded));
      assert.equal(recorded.recording.whole, false, when);
      assert.match(recorded.recording.missedNl.join(), /ging verder met iets anders/, when);
      assert.ok((recorded.recording.moments.at(-1)?.to ?? 0) <= 9.1, JSON.stringify(recorded.recording));
    } finally {
      await page.context().close();
    }
  }
});

test("a recorder that stops just before the player says it is at its end breaks nothing off", async () => {
  const other = `${fixture.origins.thirdParty}/film/raad.webm`;
  // How long before the end the recorder stops, whether the player then goes on with another film, and what is missed.
  const ways: [number, boolean, RegExp][] = [
    [0.6, false, /^$/],
    [0.6, true, /ging verder met iets anders/],
    [5, false, /brak de browser het opnemen af/],
  ];
  const results = await Promise.all(
    ways.map(async ([before, goesOn, missed], index) => {
      const page = await kijkpunt();
      try {
        await page.evaluate(
          ([before, next]) => {
            const shared = window as unknown as { __loepRecording?: { recorder: MediaRecorder }; stoppedEarly?: boolean };
            const film = document.querySelector("video")!;
            const timer = setInterval(() => {
              const recorder = shared.__loepRecording?.recorder;
              if (recorder?.state !== "recording" || film.currentTime < film.duration - before) return;
              clearInterval(timer);
              shared.stoppedEarly = !film.ended;
              recorder.stop();
            }, 10);
            const goOn = (): void => {
              // On a busy machine the browser names the new source only some time after it dropped the old one.
              const old = film.currentSrc;
              Object.defineProperty(film, "currentSrc", { configurable: true, get: () => old });
              setTimeout(() => delete (film as { currentSrc?: string }).currentSrc, 300);
              film.src = next;
              void film.play();
            };
            if (next) film.addEventListener("ended", () => setTimeout(goOn, 200), { once: true });
          },
          [before, goesOn ? other : ""] as const,
        );
        const recorded = await recordMedia(page, ["#film"], join(root, `eerder-${index}.webm`), (n) => join(root, `eerder-${index}-${n}.png`));
        return { missed, recorded, early: await page.evaluate(() => (window as unknown as { stoppedEarly?: boolean }).stoppedEarly) };
      } finally {
        await page.context().close();
      }
    }),
  );
  for (const { missed, recorded, early } of results) {
    assert.ok(recorded.ok, JSON.stringify(recorded));
    assert.equal(early, true, "the recorder stopped while the player still played");
    assert.match(recorded.recording.missedNl.join(), missed);
    assert.equal(recorded.recording.whole, recorded.recording.missedNl.length === 0, JSON.stringify(recorded.recording));
  }
});

test("a film that skips, speeds up or starts further on is not called whole", async () => {
  // Each does by itself what a player does that skips an intro, or a gap in what it loaded.
  const ways: [string, RegExp, number][] = [
    ["let klaar = false; film.addEventListener('timeupdate', () => { if (!klaar && film.currentTime > 2) { klaar = true; film.currentTime = 6; } })", /4 seconden vanaf 0:00: de speler sprong vooruit/, 5],
    // Slow to arrive: the player stands still during the jump, as when it has to load what comes after.
    ["let klaar = false; film.addEventListener('timeupdate', () => { if (!klaar && film.currentTime > 2) { klaar = true; film.pause(); film.currentTime = 6; } })", /4 seconden vanaf 0:00: de speler sprong vooruit/, 5],
    ["let klaar = false; film.addEventListener('timeupdate', () => { if (!klaar && film.currentTime > 2) { klaar = true; film.currentTime = film.duration; } })", /[67] seconden vanaf 0:00: de speler sprong vooruit/, 2],
    // The same, seen to stand still before it is at the end: on a slow machine that is what a jump to the end looks like.
    ["let klaar = false; film.addEventListener('timeupdate', () => { if (!klaar && film.currentTime > 2) { klaar = true; film.pause(); film.play = async () => {}; setTimeout(() => { film.currentTime = film.duration; }, 200); } })", /[67] seconden vanaf 0:00: de speler sprong vooruit/, 2],
    ["film.addEventListener('ratechange', () => { if (film.playbackRate !== 2) film.playbackRate = 2; }); film.playbackRate = 2", /speelde versneld/, 9],
    ["film.addEventListener('seeking', () => { if (film.currentTime < 3) film.currentTime = 3; })", /de eerste 3 seconden: de speler begon verderop/, 6],
  ];
  const results = await Promise.all(
    ways.map(async ([script, missed, measured], index) => {
      const page = await kijkpunt();
      try {
        await page.evaluate((code) => void (new Function("film", code) as (film: HTMLVideoElement) => void)(document.querySelector("video")!), script);
        return { missed, measured, recorded: await recordMedia(page, ["#film"], join(root, `sprong-${index}.webm`), (n) => join(root, `sprong-${index}-${n}.png`)) };
      } finally {
        await page.context().close();
      }
    }),
  );
  for (const { missed, measured, recorded } of results) {
    assert.ok(recorded.ok, JSON.stringify(recorded));
    assert.equal(recorded.recording.whole, false, JSON.stringify(recorded.recording));
    assert.match(recorded.recording.missedNl.join(), missed);
    if (measured < 9) assert.ok(Math.abs(recorded.recording.moments.reduce((sum, moment) => sum + moment.to - moment.from, 0) - measured) < 1.2, JSON.stringify(recorded.recording));
  }
});

test("a stream without a length is not recorded, as a live broadcast", async () => {
  const page = await playerPage("<video id='film'></video><canvas id='doek'></canvas>");
  try {
    await page.evaluate(() => {
      const canvas = document.getElementById("doek") as HTMLCanvasElement;
      setInterval(() => canvas.getContext("2d")!.fillRect(Math.random() * 100, 0, 9, 9), 40);
      document.querySelector("video")!.srcObject = canvas.captureStream();
    });
    const recorded = await recordMedia(page, ["#film"], join(root, "live.webm"), () => join(root, "live.png"));
    assert.match(recorded.ok ? "" : recorded.reason, /geen lengte, zoals een live-uitzending/);
  } finally {
    await page.context().close();
  }
});

const observationOf = (run: string, id: string) => JSON.parse(readFileSync(join(run, "observations", id.replace(/-\d+$/, ""), `${id.match(/\d+$/)![0]}.json`), "utf8"));

test("media --listen records a stream in an embedded player and measures it as a file", async (context) => {
  if (!(await binary("ffmpeg")).available) return context.skip("geen ffmpeg op deze machine");
  const speech = await whisperOrNone();
  const run = join(root, "sessie");
  mkdirSync(run);
  const hosts = Object.values(fixture.origins).map((origin) => new URL(origin).host);
  const daemon = await Daemon.create(run, { hosts, baseUrl: `${fixture.origins.clean}/`, strict: false }, { navigationDelayMs: 0, secondBrowsers: false });
  const loep = async (command: string, args: string[] = [], options: Record<string, string | boolean> = {}): Promise<Record<string, unknown>> => {
    const response = await daemon.handle({ op: "command", session: "main", command, args, options });
    assert.equal(response.ok, true, `${command}: ${JSON.stringify(response.print)}`);
    return response.print as Record<string, unknown>;
  };
  try {
    assert.equal((await daemon.handle({ op: "start", session: "main" })).ok, true);
    for (const [origin, tracks] of [[fixture.origins.defect, /^geen track bij het element$/], [fixture.origins.clean, /cues/]] as const) {
      await loep("open", [`${origin}/nieuws/nieuwe-fietsenstalling.html`]);
      const found = (await loep("find", ["css:video"])).found as string[];
      assert.equal(found.length, 1, JSON.stringify(found));
      const first = await loep("media", [found[0]!.split(" ")[0]!], { listen: true, wait: true });
      // On a busy machine whisper runs on past the time one command may take: then the rest comes with wait, as the answer says.
      let print = first;
      let last = first;
      for (let turn = 0; print.pending !== undefined && turn < 5; turn++) {
        last = await loep("wait");
        print = (last.completed as Record<string, Record<string, unknown>>)[String(first.id)] ?? print;
      }
      assert.equal(print.pending, undefined, JSON.stringify(print));
      assert.equal(print.notRead, undefined, JSON.stringify(print));
      assert.match(String(print.media), /^video \d+(\.\d+)?s; beeld vp8 .*geluid opus/);
      assert.equal(print.stream, "de hele stream is opgenomen terwijl hij speelde");
      assert.equal((print.player as string[]).length, 1);
      assert.match(String(print.tracks), tracks, origin);
      const record = observationOf(run, String(first.id));
      const result = print === first ? record.result : observationOf(run, String(last.id)).result.completed.find((entry: { completes: string }) => entry.completes === first.id).result;
      assert.equal(result.file.recording.whole, true);
      assert.ok(result.file.bytes > 10_000);
      assert.ok(result.stills.length > 1, "the picture was looked at");
      if (speech) assert.match(String(print.speech), /woorden/, JSON.stringify(print));
      assert.ok(record.images.some((image: { path: string }) => image.path.endsWith("-speler-1.png")));
    }
  } finally {
    delete process.env.LOEP_WHISPER;
    await daemon.close();
  }
});

test("the sweep opens a player with a stream again and records it, and the dossier says so", async (context) => {
  if (!(await binary("ffmpeg")).available) return context.skip("geen ffmpeg op deze machine");
  const speech = await whisperOrNone();
  const origin = fixture.origins.clean;
  const run = join(root, "veeg");
  const items = ["/nieuws/nieuwe-fietsenstalling.html"].map((path, index) => ({ url: `${origin}${path}`, slug: `p${index + 1}` }));
  mkdirSync(run);
  writeFileSync(join(run, "inventory.json"), JSON.stringify({ origin, baseUrl: `${origin}/`, pages: items.map((item) => ({ url: item.url })), notFoundProbe: `${origin}/bestaat-niet` }));
  writeFileSync(join(run, "sample.json"), JSON.stringify({ method: "fixed-list", seed: "", populationSize: items.length, note: "", items }));
  const tab = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await tab.addInitScript({ path: INPAGE_PATH });
  const { page } = await loadSampled(await tab.newPage(), items[0]!);
  mkdirSync(join(run, "pages", "p1"), { recursive: true });
  writeFileSync(join(run, "pages", "p1", "facts.json"), JSON.stringify(await collectFacts(page)));
  await tab.close();
  try {
    const listened: Listened = await listenToRunMedia(run);
    const stream = listened.files.filter((row) => row.src.startsWith(fixture.origins.thirdParty));
    assert.equal(stream.length, 1, JSON.stringify(listened.files));
    assert.equal(stream[0]!.status, "listened", JSON.stringify(stream[0]));
    assert.equal(stream[0]!.streamNl, "de hele stream is opgenomen terwijl hij speelde");
    assert.equal(stream[0]!.playerPictures?.length, 1);
    if (speech) assert.ok((stream[0]!.speech?.words ?? 0) >= 10 && (stream[0]!.captions?.coverage ?? 0) >= 0.85, JSON.stringify(stream[0]));
    assert.ok(existsSync(join(run, stream[0]!.playerPictures![0]!.image)));
    const row = (listening({ listened } as unknown as RunData, "1.2.5").files as { file: string; streamNl?: string }[]).find((file) => file.file.startsWith(fixture.origins.thirdParty));
    assert.match(row?.streamNl ?? "", /hele stream/);
  } finally {
    delete process.env.LOEP_WHISPER;
  }
});
