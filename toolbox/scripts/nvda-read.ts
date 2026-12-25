/**
 * The trial with NVDA: a real screen reader reads the test site aloud, and what it says is written down.
 *
 *   node scripts/nvda-read.ts --out <dir> --nvda <dir of a portable copy> [--rounds 2]
 *   node scripts/nvda-read.ts --out <dir> --references [--bundled]
 *
 * The first form needs Windows with a desktop, Chrome and a portable NVDA. Each round starts NVDA and Chrome anew, reads
 * every page of scripts/nvda-cases.ts line by line and does every case that asks for keys. It writes round-<n>.json. The
 * keys go through NVDA itself (nvda/loep_speech.py), the way NVDA gets them from a keyboard. The second form writes
 * references.json: what the simulated reader of `speak` and the accessibility tree of Chrome say about the same pages,
 * with Chrome or with --bundled with the browser of Playwright. scripts/nvda-compare.ts lays them side by side.
 *
 * Only the test site and the page in validatie/nvda are opened, all on this machine.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { connect, type AddressInfo, type Socket } from "node:net";
import { release, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { chromium, type Browser, type Page } from "playwright";
import { startFixture } from "../fixtures/serve.ts";
import { readAloud, startListening, stopListening } from "../src/instruments/methods/speech.ts";
import { isNotMeasured } from "../src/lib/not-measured.ts";
import { CASES, PAGES, type Case, type Seek, type Site } from "./nvda-cases.ts";

const FILES = join(import.meta.dirname, "..", "nvda");
const PROOF_PAGE = join(import.meta.dirname, "..", "..", "validatie", "nvda", "meldingen.html");
const PORT = 4790;
const BROWSER = "Google Chrome";
/** How long is listened after the last key of a case, as with VoiceOver (docs/voiceover.md) less one. */
const LISTEN_MS = 5000;
const NO_ANSWER = "NVDA gaf 15 seconden geen antwoord";
const MOST_LINES = 400;
const MOST_PRESSES = 60;

interface Event {
  event: "speech" | "cancel";
  text?: string[];
  langs?: string[];
  at: number;
}

interface State {
  nvda: string;
  foreground: string;
  focus: { name: string | null; role: string };
  document: string | null;
  ready?: boolean;
  focusMode?: boolean;
  position?: number;
}

export interface CaseReading {
  id: string;
  site: Site;
  /** What was said, one entry per key or per moment. */
  said: string[];
  /** Why the case was not done; what was said is then no answer. */
  failed?: string;
  ms: number;
}

export interface PageReading {
  path: string;
  site: Site;
  lines: string[];
  ended: boolean;
  failed?: string;
  ms: number;
}

export interface Round {
  nvda: string;
  browser: string;
  windows: string;
  startMs: number;
  ms: number;
  /** Where NVDA stopped answering and was started anew; that reading was then done again. */
  hung: string[];
  pages: PageReading[];
  cases: CaseReading[];
}

/** One utterance as text, with the language in front when NVDA switched voices for it. */
const phrase = (event: Event): string => {
  const text = (event.text ?? []).join(" ").replace(/\s+/g, " ").trim();
  const langs = [...new Set(event.langs ?? [])].filter((lang) => !lang.startsWith("nl"));
  return text && langs.length > 0 ? `<${langs.join(",")}> ${text}` : text;
};

/** The connection with the plugin inside NVDA. */
class Reader {
  readonly events: Event[] = [];
  #socket: Socket;
  #next = 1;
  #waiting = new Map<number, (answer: { result?: unknown; error?: string }) => void>();

  constructor(socket: Socket) {
    this.#socket = socket;
    let rest = "";
    // A reader that went away shows as a request without an answer.
    socket.on("error", () => undefined);
    socket.setEncoding("utf8").on("data", (chunk: string) => {
      const lines = (rest + chunk).split("\n");
      rest = lines.pop()!;
      for (const line of lines) {
        const message = JSON.parse(line) as Event & { id?: number; result?: unknown; error?: string };
        if (message.id === undefined) this.events.push(message);
        else this.#waiting.get(message.id)?.(message);
      }
    });
  }

  async #ask(request: Record<string, unknown>): Promise<unknown> {
    const id = this.#next++;
    const answer = new Promise<{ result?: unknown; error?: string }>((done) => this.#waiting.set(id, done));
    this.#socket.write(`${JSON.stringify({ id, ...request })}\n`);
    const given = await Promise.race([answer, sleep(15_000, { error: NO_ANSWER })]);
    this.#waiting.delete(id);
    if (given.error) throw new Error(`${request.do}: ${given.error}`);
    return "result" in given ? given.result : undefined;
  }

  state = async (): Promise<State> => (await this.#ask({ do: "state" })) as State;
  front = async (title: string): Promise<boolean> => (await this.#ask({ do: "front", title })) as boolean;

  said(from: number): string {
    return this.events.slice(from).filter((event) => event.event === "speech").map(phrase).filter(Boolean).join(" | ");
  }

  /** Press a key and wait for what NVDA says to it: until it is quiet for a moment, or `limit` when it says nothing. */
  async press(name: string, limit = 1200): Promise<string> {
    const from = this.events.length;
    await this.#ask({ do: "key", name: name === " " ? "space" : name });
    const start = Date.now();
    let [count, changed] = [from, Date.now()];
    while (Date.now() - start < 5000) {
      await sleep(20);
      if (this.events.length !== count) [count, changed] = [this.events.length, Date.now()];
      const heard = this.events.slice(from).some((event) => event.event === "speech");
      if (Date.now() - changed >= (heard ? 150 : limit)) break;
    }
    return this.said(from);
  }

  close(): void {
    this.#socket.destroy();
  }
}

async function until<T>(what: string, seconds: number, attempt: () => Promise<T | null>): Promise<T> {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    const got = await attempt();
    if (got !== null) return got;
    if (Date.now() > end) throw new Error(`${what}: na ${seconds} seconden niet gelukt`);
    await sleep(100);
  }
}

const reach = (port: number): Promise<Socket | null> =>
  new Promise((done) => {
    const socket = connect(port, "127.0.0.1", () => done(socket.off("error", failed)));
    const failed = (): void => done(null);
    socket.once("error", failed);
  });

async function startReader(portable: string, out: string, round: string): Promise<{ reader: Reader; process: ChildProcess }> {
  const config = join(tmpdir(), `loep-nvda-${round}`);
  rmSync(config, { recursive: true, force: true });
  mkdirSync(join(config, "scratchpad", "globalPlugins"), { recursive: true });
  cpSync(join(FILES, "nvda.ini"), join(config, "nvda.ini"));
  cpSync(join(FILES, "loep_speech.py"), join(config, "scratchpad", "globalPlugins", "loep_speech.py"));
  const child = spawn(join(portable, "nvda.exe"), ["--config-path", config, "--log-file", join(out, `nvda-${round}.log`), "--log-level", "12", "--minimal"], { stdio: "ignore", env: { ...process.env, LOEP_NVDA_PORT: String(PORT) } });
  const reader = new Reader(await until("NVDA starten", 60, () => reach(PORT)));
  await reader.state();
  return { reader, process: child };
}

type Origins = Record<Site, string>;
let opened = 0;

/** Every opening gets an address of its own, so a document NVDA still holds is never taken for the new one. */
const addressOf = (origins: Origins, site: Site, path: string): string => `${origins[site]}${path}?proef=${++opened}`;

async function cookies(page: Page, origins: Origins, firstVisit: boolean): Promise<void> {
  await page.context().clearCookies();
  if (!firstVisit) await page.context().addCookies([{ name: "cookiekeuze", value: "alles", url: origins.defect }]);
}

/** Open a page and wait until NVDA has it in browse mode. What it said since is the case about opening. */
async function open(reader: Reader, page: Page, origins: Origins, site: Site, path: string, firstVisit = false): Promise<number> {
  await cookies(page, origins, firstVisit);
  const address = addressOf(origins, site, path);
  const from = reader.events.length;
  await page.goto(address);
  // Whoever comes for the first time hears what comes by itself; a dialog that takes the focus is then no document to wait for.
  if (firstVisit) return from;
  let tries = 0;
  await until(`${path} in NVDA`, 25, async () => {
    const state = await reader.state();
    if (!state.foreground.includes(BROWSER)) await reader.front(BROWSER);
    else if (state.document === address && state.ready) return state;
    // The focus can be in the bars around the page: F6 goes on to the page.
    else if (state.document === null && ++tries % 20 === 0) await reader.press("f6");
    return null;
  });
  await sleep(700);
  return from;
}

async function readPage(reader: Reader, page: Page, origins: Origins, site: Site, path: string): Promise<PageReading> {
  const start = Date.now();
  const lines: string[] = [];
  let ended = false;
  try {
    await open(reader, page, origins, site, path);
    lines.push(await reader.press("control+home"));
    let position = (await reader.state()).position;
    while (lines.length < MOST_LINES) {
      const line = await reader.press("downArrow");
      const next = (await reader.state()).position;
      if (next === position) {
        ended = true;
        break;
      }
      position = next;
      lines.push(line);
    }
    return { path, site, lines, ended, ms: Date.now() - start };
  } catch (error) {
    return { path, site, lines, ended, failed: (error as Error).message, ms: Date.now() - start };
  }
}

async function seek(reader: Reader, step: Seek, said: string[]): Promise<void> {
  for (let count = 0; count < MOST_PRESSES; count++) {
    const line = await reader.press(step.key);
    if (step.until.test(line)) return void said.push(line);
  }
  throw new Error(`met ${step.key} kwam ${step.until} niet langs`);
}

async function doCase(reader: Reader, page: Page, origins: Origins, site: Site, item: Case): Promise<CaseReading> {
  const start = Date.now();
  const found: string[] = [];
  const said: string[] = [];
  const act = item.act!;
  try {
    let from = await open(reader, page, origins, site, item.path, item.firstVisit);
    if (act.keys.length > 0) await reader.press("control+home");
    for (const step of act.seek ?? []) await seek(reader, step, found);
    for (const [index, key] of act.keys.entries()) {
      from = reader.events.length;
      const line = await reader.press(key);
      if (index < act.keys.length - 1) (act.each ? said : found).push(line);
    }
    await sleep(LISTEN_MS);
    said.push(reader.said(from));
    return { id: item.id, site, said, ms: Date.now() - start };
  } catch (error) {
    return { id: item.id, site, said: [...found, ...said], failed: (error as Error).message, ms: Date.now() - start };
  }
}

const sitesOf = (item: Case): Site[] => Object.keys(item.key) as Site[];

async function round(number: number, portable: string, origins: Origins, out: string): Promise<Round> {
  const start = Date.now();
  let nvda = await startReader(portable, out, `${number}`);
  const startMs = Date.now() - start;
  const browser = await chromium.launch({ channel: "chrome", headless: false, args: ["--start-maximized"] });
  const end = async (): Promise<void> => {
    nvda.reader.close();
    if (nvda.process.exitCode !== null) return;
    const gone = new Promise((done) => nvda.process.once("exit", done));
    nvda.process.kill();
    await gone;
  };
  try {
    const page = await (await browser.newContext({ viewport: null, locale: "nl-NL" })).newPage();
    await until("Chrome naar voren", 20, async () => ((await nvda.reader.front(BROWSER)) ? true : null));
    const result: Round = { nvda: (await nvda.reader.state()).nvda, browser: `Chrome ${browser.version()}`, windows: release(), startMs, ms: 0, hung: [], pages: [], cases: [] };
    const keep = (): void => {
      result.ms = Date.now() - start;
      writeFileSync(join(out, `round-${number}.json`), `${JSON.stringify(result, null, 1)}\n`);
    };
    /** Do a reading; when NVDA stops answering, start it anew and do it once more. */
    const once = async <T extends { failed?: string }>(what: string, reading: () => Promise<T>): Promise<T> => {
      const first = await reading();
      if (!first.failed?.includes(NO_ANSWER)) return first;
      result.hung.push(what);
      process.stderr.write(`ronde ${number}: ${what}: NVDA antwoordt niet meer en start opnieuw\n`);
      await end();
      nvda = await startReader(portable, out, `${number}-${result.hung.length}`);
      return reading();
    };
    for (const { path, sites } of PAGES) for (const site of sites) {
      const reading = await once(`${site} ${path}`, () => readPage(nvda.reader, page, origins, site, path));
      result.pages.push(reading);
      process.stderr.write(`ronde ${number}: ${site} ${path}: ${reading.lines.length} regels, ${Math.round(reading.ms / 1000)} s${reading.failed ? `, ${reading.failed}` : ""}\n`);
      keep();
    }
    for (const item of CASES.filter((candidate) => candidate.act)) for (const site of sitesOf(item)) {
      const reading = await once(`${site} ${item.id}`, () => doCase(nvda.reader, page, origins, site, item));
      result.cases.push(reading);
      process.stderr.write(`ronde ${number}: ${site} ${item.id}: ${JSON.stringify(reading.said.at(-1))}${reading.failed ? `, ${reading.failed}` : ""}\n`);
      keep();
    }
    return result;
  } finally {
    await browser.close();
    await end();
  }
}

export interface References {
  browser: string;
  /** The walk of the simulated reader and the accessibility tree, per page. */
  pages: { path: string; site: Site; simulated: string[]; tree: string[] }[];
  /** What the simulated reader said by itself after the action of a case. */
  cases: { id: string; site: Site; spoken: string[]; revealed: string[] }[];
}

interface TreeNode {
  nodeId: string;
  childIds?: string[];
  ignored: boolean;
  role?: { value: string };
  name?: { value: string };
  properties?: { name: string; value: { value?: unknown } }[];
}

async function treeOf(page: Page): Promise<string[]> {
  const session = await page.context().newCDPSession(page);
  const { nodes } = (await session.send("Accessibility.getFullAXTree")) as unknown as { nodes: TreeNode[] };
  const byId = new Map(nodes.map((node) => [node.nodeId, node]));
  const lines: string[] = [];
  // The answer lists the nodes level by level; a reader meets them in the order of the page.
  const visit = (node: TreeNode): void => {
    if (!node.ignored && node.role?.value !== "InlineTextBox") lines.push([`${node.role?.value} "${node.name?.value ?? ""}"`, ...(node.properties ?? []).filter((property) => property.value.value !== undefined).map((property) => `${property.name}=${String(property.value.value)}`)].join(" "));
    for (const id of node.childIds ?? []) if (byId.has(id)) visit(byId.get(id)!);
  };
  visit(nodes[0]!);
  return lines;
}

async function references(browser: Browser, origins: Origins): Promise<References> {
  const page = await (await browser.newContext({ viewport: { width: 1024, height: 700 }, locale: "nl-NL" })).newPage();
  const go = async (site: Site, path: string): Promise<void> => {
    await cookies(page, origins, false);
    await page.goto(addressOf(origins, site, path));
    await page.waitForTimeout(700);
  };
  const result: References = { browser: browser.version(), pages: [], cases: [] };
  for (const { path, sites } of PAGES) for (const site of sites) {
    await go(site, path);
    const tree = await treeOf(page);
    result.pages.push({ path, site, simulated: (await readAloud(page, null, 100_000)).spoken, tree });
  }
  for (const item of CASES) for (const site of sitesOf(item)) {
    const act = item.act?.page;
    if (!act) continue;
    await go(site, item.path);
    await startListening(page);
    if (act.click) await page.locator(act.click).first().click();
    if (act.type) await page.locator(act.type[0]).pressSequentially(act.type[1], { delay: 100 });
    await page.waitForTimeout(2000);
    const heard = await stopListening(page);
    if (heard === null || isNotMeasured(heard)) throw new Error(`${item.id}: de pagina ging weg tijdens het luisteren`);
    result.cases.push({ id: item.id, site, spoken: heard.spoken, revealed: heard.revealed });
  }
  return result;
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { out: { type: "string" }, nvda: { type: "string" }, rounds: { type: "string", default: "2" }, references: { type: "boolean", default: false }, bundled: { type: "boolean", default: false } } });
  if (!values.out || (!values.nvda && !values.references)) throw new Error("geef --out <map> en --nvda <map> of --references");
  const out = resolve(values.out);
  mkdirSync(out, { recursive: true });
  const fixture = await startFixture({ ports: { defect: 0, clean: 0, thirdParty: 0 }, logFile: join(out, "server.log") });
  const proof = createServer((request, response) => {
    const found = new URL(request.url ?? "/", "http://127.0.0.1").pathname === "/meldingen.html";
    response.writeHead(found ? 200 : 404, { "content-type": "text/html; charset=utf-8" }).end(found ? readFileSync(PROOF_PAGE) : "");
  });
  await new Promise<void>((done) => void proof.listen(0, "127.0.0.1", done));
  const origins: Origins = { defect: fixture.origins.defect, clean: fixture.origins.clean, proof: `http://127.0.0.1:${(proof.address() as AddressInfo).port}` };
  try {
    if (values.nvda) for (let number = 1; number <= Number(values.rounds); number++) await round(number, resolve(values.nvda), origins, out);
    if (values.references) {
      const browser = await chromium.launch(values.bundled ? {} : { channel: "chrome" });
      try {
        writeFileSync(join(out, "references.json"), `${JSON.stringify(await references(browser, origins), null, 1)}\n`);
      } finally {
        await browser.close();
      }
    }
    // A form that was sent would mean a case did something else than it says.
    // The survey service counts every visit by itself; that is not a site.
    const sent = fixture.writes().filter((entry) => entry.site !== "thirdParty");
    if (sent.length > 0) throw new Error(`er is iets naar de testsite verstuurd: ${sent.map((entry) => `${entry.method} ${entry.path}`).join(", ")}`);
  } finally {
    await fixture.close();
    proof.closeAllConnections();
    proof.close();
  }
}
