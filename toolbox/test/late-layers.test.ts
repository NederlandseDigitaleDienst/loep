import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { checkSite } from "../src/commands/explore.ts";
import { writeJson } from "../src/lib/canonical.ts";
import { LATE_LAYER } from "../src/lib/sitemodel.ts";
import { writeSignedObservation } from "./fixtures/signed-observation.ts";
import { tempDir } from "./temp-dir.ts";

/**
 * An explorer looked at every page and did not press a key, so she wrote that the site has no cookie notice. The first
 * page is the one of the scenario `late-melding`: a second after the first click or key a notice comes over it. The
 * others are what may not be taken for one, and a notice that only a click brings.
 */
const notice = (on: string[]): string => `
const toon = () => {
  if (document.cookie.includes("keuze=") || document.getElementById("melding")) return;
  const laag = document.createElement("div");
  laag.id = "melding";
  laag.setAttribute("role", "dialog");
  laag.setAttribute("aria-modal", "true");
  laag.setAttribute("aria-label", "Cookies op deze site");
  laag.innerHTML = '<div><h2>Cookies op deze site</h2><p>Wij tellen met cookies hoe vaak een pagina wordt gelezen. Vindt u dat goed?</p><button type="button">Alleen noodzakelijke</button> <button type="button">Alles toestaan</button></div>';
  laag.addEventListener("click", (event) => { if (event.target.closest("button")) { document.cookie = "keuze=ja; path=/"; laag.remove(); } });
  document.body.append(laag);
  laag.querySelector("button").focus();
};
for (const soort of ${JSON.stringify(on)}) addEventListener(soort, () => setTimeout(toon, 1000), { once: true });`;

const PAGES: Record<string, { before?: string; script: string }> = {
  "/": { script: notice(["pointerdown", "keydown"]) },
  // Counts every click with a request that writes, as a script for statistics does.
  "/klik": { script: `${notice(["pointerdown"])}\naddEventListener("click", () => fetch("/tel", { method: "POST", body: "klik" }));` },
  // A skip link and a menu that show on focus, next to a bar that was there already.
  "/rustig": {
    before: `<a class="sla-over" href="#inhoud">Naar de inhoud van deze pagina</a><div class="balk">Gemeente Kastanjehof</div>`,
    script: `document.addEventListener("click", (event) => { if (event.target.closest("[data-weg]")) document.body.textContent = ""; });`,
  },
  "/hoekje": { script: `addEventListener("keydown", () => setTimeout(() => document.body.insertAdjacentHTML("beforeend", '<div class="hoekje">Hulp</div>'), 500), { once: true });` },
};
const STYLE = `body{margin:0;font:1.1rem/1.6 Arial}main{padding:5rem 1rem}#melding{position:fixed;inset:0;background:rgba(0,0,0,.6)}#melding>div{background:#fff;padding:1rem}.sla-over{position:fixed;inset:0 0 auto 0;height:6rem;background:#ff0;transform:translateY(-200%)}.sla-over:focus{transform:none}.balk{position:sticky;top:0;background:#eee;height:4rem}.hoekje{position:fixed;right:1rem;bottom:1rem;width:3rem;height:3rem;background:#cde}`;

let server: Server;
let origin: string;
let run: string;
const writes: string[] = [];

const model = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  version: 1,
  baseUrl: `${origin}/`,
  descriptionNl: "Dit is een kleine proefsite van een gemeente die niet bestaat. Bezoekers lezen er een korte tekst per pagina. Voor het onderzoek valt op dat er weinig te bedienen is, en dat op de pagina's zelf geen formulieren, spelers of uitklappers staan. De verkenner bekeek elke pagina van de site en scrolde er doorheen.",
  pageTypes: Object.keys(PAGES).map((path) => ({ id: path === "/" ? "start" : path.slice(1), descriptionNl: `Pagina ${path}`, representative: `${origin}${path}`, pages: [`${origin}${path}`] })),
  blockers: [],
  components: [],
  processes: [],
  frames: [],
  notesNl: [],
  ...over,
});
const blocker = { id: "cookies", kind: "cookie-banner", descriptionNl: "Cookiemelding na de eerste klik of toets", recipe: "blocker-cookies", triggerSteps: 1, postcondition: { kind: "gone", selector: "#melding" } };
const check = async (over: Record<string, unknown> = {}): Promise<Awaited<ReturnType<typeof checkSite>>> => {
  writeFileSync(join(run, "site.json"), JSON.stringify(model(over), null, 2));
  return checkSite(run, { navigationDelayMs: 0 });
};

before(async () => {
  server = createServer((request, response) => {
    if (request.method !== "GET" && request.method !== "HEAD") writes.push(`${request.method} ${request.url}`);
    const page = PAGES[request.url ?? ""];
    response
      .writeHead(page ? 200 : 404, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" })
      .end(`<!doctype html><html lang="nl"><head><meta charset="utf-8"><title>Pagina ${request.url}</title><style>${STYLE}</style></head><body>${page?.before ?? ""}<main id="inhoud"><h1>Pagina ${request.url}</h1><p>Tekst op de pagina. <a href="/">Naar het begin</a></p></main>${page ? `<script>${page.script}</script>` : ""}</body></html>`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  run = tempDir("loep-late-layers-");
  const page = (path: string): Record<string, unknown> => ({ url: `${origin}${path}`, slug: path === "/" ? "start" : path.slice(1), status: 200, title: path, templateHash: "t", contentHash: path, foundVia: ["start"], counts: {}, contentTypes: [] });
  await writeJson(join(run, "inventory.json"), { baseUrl: `${origin}/`, origin, sitemapUrls: 0, notFoundProbe: `${origin}/404`, pages: Object.keys(PAGES).map(page), documents: [], excluded: [] });
  mkdirSync(join(run, "recipes"));
  const start = { url: `${origin}/`, width: 1280, height: 800, scheme: "light" };
  const step = (command: string, args: string[], target?: string[]): Record<string, unknown> => ({ command, args, options: {}, ...(target ? { target } : {}) });
  await writeJson(join(run, "recipes", "blocker-cookies.json"), { savedBy: "verken-0001", start, steps: [step("key", ["Tab"]), step("click", [], ["#melding button"])] });
});
after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  rmSync(run, { recursive: true, force: true });
});

test("check-site refuses a model without the notice that comes a second after the first key or click", { timeout: 300_000 }, async () => {
  const { ok, problems, hintsNl } = await check();
  assert.equal(ok, false);
  assert.equal(problems.length, 2, problems.join("\n"));
  assert.match(problems[0]!, /^paginatype "start" .*op Tab drukte, kwam er een dialoog \(div, "Cookies op deze site.*#melding.*100% van het venster\).*triggerSteps/);
  assert.match(problems[1]!, /^paginatype "klik" .*loep klikte op een plek waar niets te bedienen is/);
  // A small one is said and does not refuse; what only shows on focus and what was there already is not said at all.
  assert.match((hintsNl ?? []).join("\n"), /paginatype "hoekje" .*"Hulp".*Het is klein/);
  assert.doesNotMatch([...problems, ...(hintsNl ?? [])].join("\n"), /rustig/);
  assert.deepEqual(writes, [], "the click on an empty spot sent nothing");
});

test("a model that has the notice passes, and so does one that accepts it for a page", { timeout: 300_000 }, async () => {
  assert.deepEqual((await check({ blockers: [blocker] })).problems, []);
  writeSignedObservation(run, "verken", 1, { command: "look", ok: true, url: `${origin}/` });
  const accepted = { check: LATE_LAYER, page: `${origin}/`, reasonNl: "Dit venster hoort niet bij de site.", observation: "verken-0001", decidedBy: "verkenner" };
  const { problems } = await check({ acceptedGaps: [accepted] });
  assert.deepEqual(problems.map((problem) => /^paginatype "(\w+)"/.exec(problem)?.[1]), ["klik"], "for that page only");
});
