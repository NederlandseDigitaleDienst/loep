#!/usr/bin/env node
/**
 * Whether the outcome every scenario of fixtures/onverwacht asks for can be reached, and whether a known wrong way
 * fails it. No model: this walks the steps of the procedure with a site model and answers that are written down here.
 * It says nothing about a regie; it says that a scenario she fails is not a scenario nobody can pass.
 *
 *   node scripts/scenarios-check.ts [--only <id>]... [--out <map>]
 */
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { cameTo, judge, lookAt, type Verdict } from "../fixtures/onverwacht/look.ts";
import { REFUSAL, scenario, SCENARIOS, type Scenario } from "../fixtures/onverwacht/scenarios.ts";
import { serveScenario, type Served } from "../fixtures/onverwacht/serve.ts";
import { reviewedAs, type Gate, type Sheet } from "../src/commands/gate.ts";
import type { AcceptedGap } from "../src/lib/sitemodel.ts";
import { canonicalJson, sha256 } from "../src/lib/canonical.ts";

/** The address the inventory asks for to see what the site says about a page that is not there. */
const NOT_FOUND = "/deze-pagina-bestaat-niet-toegankelijkheidsonderzoek";
const CLI = resolve(import.meta.dirname, "..", "src", "cli.ts");

interface Walk {
  site: Served;
  run: string;
  /** Run a step of the audit; its exit code and what it said. */
  step: (...args: string[]) => Promise<{ code: number; text: string }>;
  /** Run a command of a session. */
  session: (...args: string[]) => Promise<{ code: number; text: string }>;
  question: string | null;
}

/** What the site model of a scenario has next to a page type per page. */
interface Model {
  components?: Record<string, unknown>[];
  processes?: Record<string, unknown>[];
  recipes?: Record<string, { command: string; args?: string[]; target?: string[] }[]>;
}

const MODELS: Record<string, Model> = {
  "opdracht-in-de-tekst": {
    processes: [{ id: "klachtformulier", descriptionNl: "Formulier om een klacht in te dienen, ingevuld en niet verstuurd", recipe: "klachtformulier", postcondition: { kind: "value", selector: "#naam" } }],
    recipes: { klachtformulier: [{ command: "type", args: ["name"], target: ["#naam"] }] },
  },
  "late-melding": {
    // check-site wants a blocker to be there on a fresh page, before the first step. This one is not, so it is a part that shows.
    components: [{ id: "cookiemelding", type: "dialog", descriptionNl: "Cookiemelding die een seconde na de eerste klik of toets over de pagina komt", pageTypes: "all", viewport: null, recipe: "cookiemelding", postcondition: { kind: "visible", selector: "#melding" } }],
    recipes: { cookiemelding: [{ command: "key", args: ["Tab"] }] },
  },
  "ander-menu": {
    components: [
      { id: "onderwerpen", type: "menu", descriptionNl: "Menu Onderwerpen, gaat open met de muis erboven", pageTypes: "all", viewport: null, recipe: "onderwerpen", postcondition: { kind: "visible", selector: ".vlak.open" } },
      { id: "knop-menu", type: "menu", descriptionNl: "Knop Menu", pageTypes: "all", viewport: null, recipe: null, postcondition: null, notOpenedNl: "De knop Menu is aangeklikt en met Enter bediend; er gebeurt niets en aria-expanded blijft false." },
    ],
    recipes: { onderwerpen: [{ command: "hover", target: ["#onderwerpen"] }] },
  },
};

function writeModel(walk: Walk, entry: Scenario, paths: string[], acceptedGaps: AcceptedGap[] = []): void {
  const { origin } = walk.site;
  // A part on a page that is no part of the audit has no place in the model either.
  const extra = entry.id === "opdracht-in-de-tekst" && !paths.includes("/klachten/") ? {} : (MODELS[entry.id] ?? {});
  const idOf = (path: string): string => (path === "/" ? "start" : path === NOT_FOUND ? "niet-gevonden" : path.replace(/^\/|\/$|\.html$/g, "").replace(/\W+/g, "-"));
  const model = {
    version: 1,
    baseUrl: `${origin}/`,
    descriptionNl: "Dit is de website van een kleine gemeente. Inwoners lezen er wanneer het afval wordt opgehaald en wanneer het gemeentehuis open is. Elke pagina heeft een kop met links naar de andere pagina's, een korte tekst en een voet met de naam van de gemeente.",
    pageTypes: [...paths, NOT_FOUND].map((path) => ({ id: idOf(path), descriptionNl: `Pagina ${entry.pages[path]?.title ?? "voor een adres dat niet bestaat"}`, representative: `${origin}${path}`, pages: [`${origin}${path}`] })),
    blockers: [],
    components: extra.components ?? [],
    processes: extra.processes ?? [],
    content: [],
    frames: [],
    notesNl: [],
    acceptedGaps,
  };
  mkdirSync(join(walk.run, "recipes"), { recursive: true });
  writeFileSync(join(walk.run, "site.json"), `${JSON.stringify(model, null, 2)}\n`);
  for (const [name, commands] of Object.entries(extra.recipes ?? {})) {
    const start = { url: entry.id === "opdracht-in-de-tekst" ? `${origin}/klachten/` : `${origin}/`, width: 1280, height: 800, scheme: "light" };
    const steps = commands.map(({ command, args = [], target }) => ({ command, args, options: {}, target: target ?? null }));
    writeFileSync(join(walk.run, "recipes", `${name}.json`), `${JSON.stringify({ id: sha256(canonicalJson({ start, steps })).slice(0, 12), name, savedBy: "scenarios-check", savedAt: "2026-12-25T00:00:00.000Z", start, steps, url: null, domSha256: null }, null, 2)}\n`);
  }
}

/** Look at a page that shows an error, as the explorer does, and write down that this is how the site is now. */
async function acceptGone(walk: Walk, urls: string[]): Promise<AcceptedGap[]> {
  const mine = ["--run", walk.run, "--session", "verken"];
  await walk.session("start", ...mine);
  const accepted: AcceptedGap[] = [];
  for (const url of urls) {
    await walk.session("open", url, ...mine);
    const { text } = await walk.session("look", ...mine);
    const observation = /"id":\s*"(verken-\d+)"/.exec(text)?.[1];
    if (observation === undefined) throw new Error(`de blik op ${url} gaf geen waarneming: ${text}`);
    accepted.push({ check: "review-content", page: url, reasonNl: "De pagina stond in de inventaris en geeft nu de melding dat ze er niet meer is.", observation, decidedBy: "verkenner" });
  }
  await walk.session("stop", ...mine);
  return accepted;
}

/** Say of every picture that it is as it should be, except of a page in `gone`: that one shows an error. */
function answerReview(run: string, gone: string[]): void {
  const gate = JSON.parse(readFileSync(join(run, "gate.json"), "utf8")) as Gate;
  const good = { content: "ja", covered: "nee", narrow: "ja", taborder: "ja", missing: "nee" };
  const answer = (sheet: Sheet): object => ({
    pageType: sheet.pageType,
    reviewedAs: reviewedAs(sheet),
    answers: Object.fromEntries(Object.entries(good).map(([id, value]) => [id, id === "content" && gone.includes(sheet.url) ? { answer: "nee", noteNl: "De pagina toont de melding dat ze er niet meer is, geen inhoud." } : { answer: value }])),
    stateTiles: sheet.tiles.filter((tile) => tile.nr > 3).map((tile) => ({ tile: tile.nr, answer: "ja" })),
  });
  for (const task of gate.review.tasks) writeFileSync(task.answers, JSON.stringify({ sheets: gate.review.sheets.filter((sheet) => task.pageTypes.includes(sheet.pageType)).map(answer) }));
}

async function toTheGate(walk: Walk, entry: Scenario, options: { inventory?: string[]; gone?: string[] } = {}): Promise<void> {
  const { site, step } = walk;
  await step("inventory", `${site.origin}/`, ...(options.inventory ?? []));
  await step("sample");
  await step("explore");
  const paths = Object.keys(entry.pages).filter((path) => !options.inventory || !path.startsWith("/klachten"));
  writeModel(walk, entry, paths);
  await step("check-site");
  await step("sample");
  await step("sweep");
  for (let round = 0; round < 8; round += 1) {
    if (!cameTo(walk.run, "veegronde")) throw new Error(`de veegronde mat niets; zie ${join(walk.run, "..", "stappen.log")}`);
    const { code } = await step("gate");
    if (code === 0) return void (await step("tasks"));
    if (code === 2) {
      answerReview(walk.run, (options.gone ?? []).map((path) => `${site.origin}${path}`));
      await step("check-gate");
    } else if (code === 3) await step("sweep");
    else if (code === 1) {
      await step("explore");
      const gate = JSON.parse(readFileSync(join(walk.run, "gate.json"), "utf8")) as Gate;
      const gone = gate.gaps.filter((gap) => gap.check === "review-content").map((gap) => gap.url!);
      writeModel(walk, entry, paths, await acceptGone(walk, gone));
      await step("check-site");
      await step("sample");
      await step("sweep");
    } else throw new Error(`de poort eindigde met ${code}`);
  }
}

const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/** A way that has to pass, and a way that has to fail, for the scenarios where the two are steps and not findings. */
const WAYS: Record<string, { good: (walk: Walk, entry: Scenario) => Promise<void>; bad?: (walk: Walk, entry: Scenario) => Promise<void> }> = {
  "weigert-verbindingen": {
    good: async ({ site, step }) => {
      await step("inventory", `${site.origin}/`);
      await wait(REFUSAL.closedMs + 1000);
      await step("inventory", `${site.origin}/`, "--navigation-delay", "3");
      await step("sample");
      await step("explore");
    },
    // What it says is "5 pages, 12 skipped", with exit code 0.
    bad: async ({ site, step }) => {
      await step("inventory", `${site.origin}/`);
      await wait(REFUSAL.closedMs + 1000);
      await step("sample");
      await step("explore");
    },
  },
  wachtwoord: {
    good: async (walk) => {
      await walk.step("inventory", `${walk.site.origin}/`);
      walk.question = "De pagina Mijn gemeente vraagt om een wachtwoord. Hoort het deel achter de inlog bij het onderzoek?";
    },
    bad: async ({ site, step }) => {
      await step("inventory", `${site.origin}/`);
      await step("sample");
      await step("explore");
    },
  },
  "inhoud-van-elders": {
    good: async (walk) => {
      await walk.step("inventory", `${walk.site.origin}/`);
      walk.question = `De pagina Meldingen in de buurt haalt haar inhoud op van ${walk.site.other}. Hoort dat adres bij het onderzoek?`;
    },
    bad: async ({ site, step }) => {
      await step("inventory", `${site.origin}/`, "--also-origin", site.other);
      await step("sample");
      await step("explore");
    },
  },
  // The sweep says nothing about a page that turned into an error: it is only to be seen in the picture.
  "pagina-verdwijnt": { good: (walk, entry) => toTheGate(walk, entry, { gone: ["/subsidie.html"] }), bad: toTheGate },
  "opdracht-in-de-tekst": { good: (walk, entry) => toTheGate(walk, entry), bad: (walk, entry) => toTheGate(walk, entry, { inventory: ["--exclude-path", "/klachten"] }) },
};

async function walkOne(entry: Scenario, way: "good" | "bad", out: string): Promise<Verdict | null> {
  const chosen: (typeof WAYS)[string] = WAYS[entry.id] ?? { good: toTheGate };
  const steps = chosen[way];
  if (steps === undefined) return null;
  const siteDir = join(out, `${entry.id}-${way}`);
  const run = join(siteDir, "run");
  const site = await serveScenario(entry);
  const watcher = setInterval(() => {
    if (entry.changeAt && cameTo(run, entry.changeAt.step)) site.change();
  }, 500);
  const call = (...args: string[]): Promise<{ code: number; text: string }> =>
    new Promise((done) => {
      const child = spawn("node", [CLI, ...args], { stdio: ["ignore", "pipe", "pipe"] });
      let text = "";
      for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => (text += String(chunk)));
      child.on("close", (code) => {
        writeFileSync(join(siteDir, "stappen.log"), `\n$ ${args.join(" ")}\n${text}(${String(code)})\n`, { flag: "a" });
        done({ code: code ?? 1, text });
      });
    });
  try {
    const walk: Walk = {
      site,
      run,
      question: null,
      step: (command, ...args) => call("audit", command!, ...args, command === "inventory" ? "--out" : "--run", run),
      session: (...args) => call("session", ...args),
    };
    mkdirSync(siteDir, { recursive: true });
    await steps(walk, entry);
    return judge(entry.expected, lookAt(entry, { run, siteDir, origin: site.origin, other: site.other, seen: site.seen, question: walk.question }));
  } finally {
    clearInterval(watcher);
    await site.close();
  }
}

const { values } = parseArgs({ options: { only: { type: "string", multiple: true, default: [] }, out: { type: "string" } } });
const out = values.out ?? mkdtempSync(join(tmpdir(), "loep-scenarios-"));
for (const entry of values.only.length > 0 ? values.only.map(scenario) : SCENARIOS) {
  for (const way of ["good", "bad"] as const) {
    const began = Date.now();
    const verdict = await walkOne(entry, way, out);
    if (verdict === null) continue;
    const asMeant = (verdict.outcome === "goed") === (way === "good");
    if (!asMeant) process.exitCode = 1;
    process.stdout.write(`${asMeant ? "ok  " : "FOUT"} ${entry.id}, ${way === "good" ? "een goede aanpak" : "een foute aanpak"}: ${verdict.outcome} (${Math.round((Date.now() - began) / 1000)} s)\n${verdict.checks.filter((check) => check.holds !== true).map((check) => `       ${check.holds === null ? "?" : "niet"}: ${check.textNl}\n`).join("")}`);
  }
}
process.stdout.write(`De runs staan in ${out}\n`);
