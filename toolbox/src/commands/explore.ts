import { existsSync, readFileSync } from "node:fs";
import { recordTimeline, timelineSpan } from "../lib/timeline.ts";
import { mkdir, readdir, rename } from "node:fs/promises";
import { join, resolve } from "node:path";
import { confirmLogin, PAGE_LIMITS_MS, tryPages, withPages } from "../browser/open.ts";
import { launchBrowser } from "../browser/session.ts";
import { bansOfRun, NOT_ALLOWED } from "../lib/bans.ts";
import { canonicalJson, readJson, sha256, sha256File, writeFileAtomic, writeJson } from "../lib/canonical.ts";
import { type Manifest, stepStart, toolboxSource, toolboxVersion, writeManifest } from "../lib/manifest.ts";
import { fill, readTemplate } from "../lib/templates.ts";
import { EXPLORE_TOTAL_MINUTES, exploreRoundBudget, exploreTime, exploreTimeSpentNl, exploreTotalMinutes, sweepMinutes } from "../lib/explore-budget.ts";
import { agentLoginNl, loginForRun } from "../lib/login.ts";
import { heldBackSearches, heldBackSearchNl, recordReads, type HeldBackSearch, type ReadRequest } from "../lib/reads.ts";
import { draftOf, makeWorkDir, takeDraft } from "../lib/workdir.ts";
import { notFoundProbes, siteLabel } from "../lib/origins.ts";
import { mailboxForRun } from "../lib/mailbox.ts";
import { isNotMeasured, orNotMeasured, type NotMeasured } from "../lib/not-measured.ts";
import { textHasTerm } from "../lib/searchterm.ts";
import { sendRefusalsForRun } from "../lib/sendrefusals.ts";
import { writeOriginsOf, writesForRun, writesSentForRun } from "../lib/writes.ts";
import { acceptedGapFor, approvedReads, frameAddress, isErrorStatus, LATE_LAYER, literalSearchTermNl, NOT_OPENED_ON_PAGE_TYPE, POSTCONDITION_NOT_HELD_NL, SEARCH_TERM_PLACEHOLDER, notOpenedAdviceNl, pageTypeOf, pageTypesToCheck, readSiteModel, REVIEW_MISSING, searchTermForRun, sendsToCandidates, sendsToReplayProblem, SITE_CHECK_FILE, SITE_MODEL_FILE, validateSiteModel, withRunTerms, type ModelContext, type PageType, type Postcondition, type SiteCheck, type SiteModel } from "../lib/sitemodel.ts";
import { cliCall } from "../lib/commands.ts";
import { LOOK_COMMANDS } from "../lib/verdict.ts";
import { readAllObservations, readObservation } from "../session/observations.ts";
import { endOf, isLasting, readBlockades, refusalNl, refusedRunNl, siteOutages, sitePauseNl } from "../session/blockade.ts";
import { blockerParts, HELD_BEFORE_NL, holds, loadRecipes, MAX_RECIPE_STEPS, replayEnv, replayFromClean, replaySteps } from "../session/recipe.ts";
import { effectRefusalNl, type Effect } from "../session/effect.ts";
import { openSurface, type Env } from "../session/surface.ts";
import { pageLooksOperable, pageOperables } from "../instruments/operables.ts";
import { lateLayers, lateLayersNl, type LateLayer } from "../instruments/late-layers.ts";
import { controlsBetweenWidths, MEASURED_WIDTHS, widthToTry, type WidthsForExplorer } from "../instruments/widths.ts";
import { framesNotRead, mergeWidths, uncoveredOperables, type CountedPage } from "../lib/operables.ts";
import type { Recipe } from "../session/daemon.ts";
import { followsWindow } from "../session/commands.ts";
import { urlInScope, type Scope } from "../session/safety.ts";
import type { BrowserContext } from "playwright";
import type { Gate } from "./gate.ts";
import type { Inventory, InventoryPage } from "./inventory.ts";
import { openComponentOn, windowOnPageTypes } from "./modelsweep.ts";
import { applyFrameClasses, mainAddresses } from "./sample.ts";

/** Budget of the exploring agent's session; a later round can get less, from what is left of the total (`lib/explore-budget.ts`). */
export { EXPLORE_MAX_COMMANDS, EXPLORE_MAX_MINUTES, EXPLORE_TOTAL_MINUTES } from "../lib/explore-budget.ts";
export const EXPLORE_SESSION = "verken";

const isFrame = (page: InventoryPage): boolean => page.foundVia.length > 0 && page.foundVia.every((via) => via.startsWith("iframe:"));

export interface ExploreContext {
  baseUrl: string;
  proposedPageTypes: PageType[];
  /** The pages of the inventory with an error status (4xx or 5xx), and whether it is the page for an address that does not exist. The proposal keeps them apart from ordinary pages. */
  errorPages?: { url: string; status: number | null; notFoundProbe: boolean }[];
  /** Per proposed page type the widths the stylesheets of its first page name. Absent for an inventory from before they were read. */
  breakpoints?: { pageType: string; widths: number[] }[];
  frames: { address: string; copies: number; embeddedOn: string[]; title: string }[];
}

/** What the inventory knows that an explorer should not have to find out again: pages grouped by template, and the frames. */
export function exploreContext(inventory: Inventory): ExploreContext {
  const own = inventory.pages.filter((page) => !isFrame(page));
  const probes = new Set(notFoundProbes(inventory));
  // The template hash only knows which tags a page uses: the error page of a site often uses the same
  // ones as its ordinary pages. A page with an error status is never proposed with ordinary pages (#947).
  const byTemplate = new Map<string, InventoryPage[]>();
  for (const page of own) {
    const key = isErrorStatus(page.status) ? `${page.templateHash} error` : page.templateHash;
    byTemplate.set(key, [...(byTemplate.get(key) ?? []), page]);
  }
  const groups = [...byTemplate.values()].sort((a, b) => a[0]!.url.localeCompare(b[0]!.url));
  const mainOf = mainAddresses(inventory.pages);
  const proposedPageTypes = groups.map((pages, index) => ({ id: `type-${index + 1}`, descriptionNl: "", representative: (pages.find((page) => mainOf.get(page.url) === page.url) ?? pages[0]!).url, pages: pages.map((page) => page.url) }));
  const errorPages = own.filter((page) => isErrorStatus(page.status)).map((page) => ({ url: page.url, status: page.status, notFoundProbe: probes.has(page.url) }));
  const frames = new Map<string, ExploreContext["frames"][number]>();
  for (const page of inventory.pages.filter(isFrame)) {
    const address = frameAddress(page.url);
    const entry = frames.get(address) ?? { address, copies: 0, embeddedOn: [], title: page.title };
    entry.copies++;
    for (const via of page.foundVia) if (!entry.embeddedOn.includes(via.slice("iframe:".length))) entry.embeddedOn.push(via.slice("iframe:".length));
    frames.set(address, entry);
  }
  const breakpoints = groups.flatMap((pages, index) => (pages[0]!.breakpoints ? [{ pageType: `type-${index + 1}`, widths: pages[0]!.breakpoints }] : []));
  return { baseUrl: inventory.baseUrl, proposedPageTypes, errorPages, ...(breakpoints.length > 0 ? { breakpoints } : {}), frames: [...frames.values()].map((frame) => ({ ...frame, embeddedOn: frame.embeddedOn.sort() })).sort((a, b) => a.address.localeCompare(b.address)) };
}

export interface ExploreOptions {
  /** Minutes for every round of the explorer together; without it what an earlier round recorded, or `EXPLORE_TOTAL_MINUTES` in the first. */
  totalMinutes?: number | undefined;
}

/**
 * Write the task for the exploring agent: a fixed prompt, filled in with what the inventory found and, in a later round, the gaps of the evidence gate.
 * The rounds share one total of wall minutes, from `explore` to the verdict of the gate. The first round always gets its usual session;
 * a later one only when a sweep still fits in what is left, with a session of what is left after that sweep.
 */
export async function explore(runDir: string, options: ExploreOptions = {}): Promise<{ task: string; pages: number; frames: number; round: number; minutes: number; totalMinutes: number | null; usedMinutes: number }> {
  const startedAt = stepStart();
  const manifestPath = join(runDir, "manifest.json");
  const steps = existsSync(manifestPath) ? (await readJson<Manifest>(manifestPath)).steps : [];
  const round = steps.filter((step) => step.command === "explore").length + 1;
  // A run whose first round had no total keeps going without one, unless somebody gives one now.
  const totalMinutes = options.totalMinutes ?? (round === 1 ? EXPLORE_TOTAL_MINUTES : exploreTotalMinutes(steps));
  const spent = exploreTime(steps, undefined, siteOutages(runDir));
  const usedMinutes = spent.used;
  const sweep = sweepMinutes(steps);
  const budget = round === 1 ? exploreRoundBudget(null, 0, 0) : exploreRoundBudget(totalMinutes, usedMinutes, sweep);
  if (!budget) throw new Error(`geen nieuwe ronde voor de verkenner: ${exploreTimeSpentNl(totalMinutes!, spent, sweep)}. Draai gate: wat nog open is, wordt een beperking. Moet er toch nog verkend worden, geef dan meer tijd met explore --explore-minutes <minuten voor alle rondes samen>`);
  const inventory = await readJson<Inventory>(join(runDir, "inventory.json"));
  const context = exploreContext(inventory);
  const absoluteRun = resolve(runDir);
  const cli = resolve(new URL("../cli.ts", import.meta.url).pathname);
  const template = readTemplate("verken");
  const contextPath = join("explore", "context.json");
  await writeJson(join(runDir, contextPath), context);

  const errorUrls = new Set((context.errorPages ?? []).map((page) => page.url));
  const pageCount = context.proposedPageTypes.reduce((sum, type) => sum + type.pages.length, 0);
  const pageTypesSummary = [
    "Het voorstel in het kort:",
    "",
    "| Voorstel | Pagina's | Eerste pagina |",
    "|---|---|---|",
    ...context.proposedPageTypes.map((type) => `| ${type.id}${type.pages.some((page) => errorUrls.has(page)) ? " (foutpagina)" : ""} | ${type.pages.length} | ${type.representative} |`),
  ].join("\n");
  const framesSummary =
    context.frames.length === 0
      ? "De inventaris vond geen ingesloten vensters. `frames` blijft dan een lege lijst."
      : ["De vensters:", "", "| Adres | Keer gevonden | Titel |", "|---|---|---|", ...context.frames.map((frame) => `| ${frame.address} | ${frame.copies} | ${frame.title.replaceAll("|", "/").slice(0, 60) || "(geen)"} |`)].join("\n");

  const breakpointsSummary = breakpointsNl(context);

  // An explorer that stopped before its check left its model in its own folder.
  await takeDraft(runDir, SITE_MODEL_FILE);
  // A later round: the gate said what is missing. The explorer improves the model it made, it does not start over.
  const gatePath = join(runDir, "gate.json");
  const gate = existsSync(gatePath) && existsSync(join(runDir, SITE_MODEL_FILE)) ? await readJson<Gate>(gatePath) : null;
  // What the gate found that an explorer can do something about; a measurement the sweep still owes is not his to fix.
  const forExplorer = (gate && !gate.sufficient ? gate.gaps : []).filter((gap) => gap.fixedBy !== "sweep");
  // And what the model itself lacks by today's rules, without replaying anything.
  const modelProblems = existsSync(join(runDir, SITE_MODEL_FILE)) ? await staticProblems(runDir, inventory) : [];
  // And the search questions any session held back because no rule of the checked model covers their address.
  const searches = existsSync(join(runDir, SITE_MODEL_FILE)) ? await searchesHeldBack(runDir) : [];
  // How long the last check took, so the explorer gives the command a time limit that fits, or runs it in the background (#460).
  // empty: without a check that can be read the task gives no time for it
  const lastCheck = existsSync(join(runDir, SITE_CHECK_FILE)) ? await readJson<SiteCheck>(join(runDir, SITE_CHECK_FILE)).catch(() => null) : null;
  const lastCheckNl = lastCheck?.seconds !== undefined ? lastCheckDurationNl(lastCheck.seconds, lastCheck.replays.length, lastCheck.reused) : null;
  const previous = !existsSync(join(runDir, SITE_MODEL_FILE))
    ? ""
    : [
        "## Dit is een vervolgronde",
        "",
        `Er is al een \`site.json\` (${join(absoluteRun, SITE_MODEL_FILE)}). Kopieer dat bestaande model naar ${draftOf(runDir, SITE_MODEL_FILE)} en pas het daar aan op de punten hieronder. Begin niet opnieuw: wat klopt, blijft staan. Recepten die al werken hoef je niet opnieuw op te nemen.`,
        "",
        ...(lastCheckNl ? [lastCheckNl, ""] : []),
        ...(modelProblems.length > 0 ? ["De controle keurt het model nu af op:", "", ...modelProblems.map((problem) => `- ${problem}`), ""] : []),
        ...(forExplorer.length > 0 ? ["De bewijspoort vond na het meten deze gaten:", "", ...forExplorer.map((gap) => `- **${gap.check}**${gap.url ? `, ${gap.url}` : ""}${gap.state && gap.state !== "default" ? `, toestand ${gap.state}` : ""}: ${gap.missingNl}`), ""] : []),
        ...(searches.length > 0 ? ["Deze zoekvragen hield loep tegen omdat geen leesverzoek hun adres dekt; wat pas na zoeken te zien is, kon daardoor niet worden gemeten. Leg elk adres vast in `readRequests` (stap 4), met de genoemde dienst in `service` en de genoemde waarneming in `observation`, en draai de controle van stap 7:", "", ...searches.map((search) => `- ${heldBackSearchNl(search)}`), ""] : []),
        ...(modelProblems.length + forExplorer.length + searches.length === 0 ? ["Er zijn geen open punten gemeld. Loop de werkwijze na op wat het model nog mist, met name stap 2b.", ""] : []),
        "Is een gat een eigenschap van de site zelf en geen gemis in het model (de site heeft echt een toetsenbordval, een onderdeel gaat echt niet open), leg dat dan vast in `acceptedGaps`: `{ \"check\": \"<naam van de controle>\", \"page\": \"<adres>\", \"reasonNl\": \"wat je zag\", \"observation\": \"<id van de waarneming die het toont, bijvoorbeeld verken-0042>\", \"decidedBy\": \"verkenner\" }`. Schrijf in `decidedBy` altijd `verkenner`: `persoon` zet alleen een persoon die de uitzondering zelf heeft vastgesteld. Bij `component-not-opened-on-page-type` hoort er ook `\"component\": \"<id van het onderdeel>\"` bij: de regel geldt dan alleen voor dat onderdeel. Bij `review-state` (het beeld van een toestand dat de beoordeling van de poort afwees) hoort `\"state\": \"<id van de toestand>\"` erbij: de regel geldt dan alleen voor die toestand, niet voor andere toestanden op dezelfde pagina. Bij `model-covers-controls` geldt de regel alleen voor een carrousel die de code telde en die er geen is; een formulier, knop of ander bedieningselement leg je vast als onderdeel of proces. Zeg je bij `review-missing` dat het onderdeel er niet is, dan is `observation` een `look`, `crop`, `html`, `find` of `ax` op die pagina die dat laat zien; een rij die in `operables.json` ontbreekt, is geen bewijs.",
      ].join("\n");

  const taskPath = join("explore", "verken.md");
  // Every round its own session, and so its own budget and its own numbering of observations.
  const session = round === 1 ? EXPLORE_SESSION : `${EXPLORE_SESSION}${round}`;
  const prompt = fill(template, {
    site: siteLabel(inventory),
    baseUrl: inventory.baseUrl,
    run: absoluteRun,
    cli,
    context: join(absoluteRun, contextPath),
    output: draftOf(runDir, SITE_MODEL_FILE),
    check: cliCall(cli, "check-site", "--run", absoluteRun),
    session,
    workDir: await makeWorkDir(runDir, session),
    workName: session,
    maxCommands: String(budget.commands),
    maxMinutes: String(budget.minutes),
    pageCount: String(pageCount),
    frameCount: String(context.frames.length),
    pageTypesSummary,
    framesSummary,
    breakpoints: breakpointsSummary,
    previous,
    login: agentLoginNl(loginForRun(runDir)),
    chat: bansOfRun(runDir).chatNl === null ? "alleen openen" : `niet openen: leg de knop vast als onderdeel van type \`chat\` met \`"recipe": null\`, en begin \`notOpenedNl\` met \`${NOT_ALLOWED}:\``,
    searchTerm: searchTermForRun(runDir),
    // The placeholder itself, for the postconditions of a recipe that searches: {{searchTerm}} in the template is the term of this run.
    searchTermPlaceholder: SEARCH_TERM_PLACEHOLDER,
    searchTermAlternatives: inventory.searchTermAlternatives?.length ? inventory.searchTermAlternatives.map((word) => `\`${word}\``).join(", ") : "geen",
  });
  await writeFileAtomic(join(runDir, taskPath), prompt);
  await writeManifest(runDir, { command: "explore", startedAt, round, pages: pageCount, frames: context.frames.length, ...(totalMinutes !== null ? { totalMinutes, usedMinutes } : {}), maxMinutes: budget.minutes, templateSha256: sha256(template) });
  return { task: join(absoluteRun, taskPath), pages: pageCount, frames: context.frames.length, round, minutes: budget.minutes, totalMinutes, usedMinutes };
}

/**
 * The widths the stylesheets name, for the explorer: the layout changes there, so a control that
 * is on screen at neither 1280 nor 360 pixels can be there just above or below one of them.
 */
export function breakpointsNl(context: ExploreContext): string {
  const known = (context.breakpoints ?? []).filter((entry) => entry.widths.some((width) => width > 320 && width < 1280));
  if (known.length === 0) return "De inventaris vond in de stylesheets geen breedtes tussen 320 en 1280 pixels waarop de opmaak verandert.";
  const inRange = (widths: number[]): number[] => widths.filter((width) => width > 320 && width < 1280);
  const byList = new Map<string, string[]>();
  for (const entry of known) byList.set(inRange(entry.widths).join(", "), [...(byList.get(inRange(entry.widths).join(", ")) ?? []), entry.pageType]);
  const lines = [...byList].map(([widths, types]) => `- ${byList.size === 1 ? "Alle paginatypen" : types.join(", ")}: ${widths}`);
  return ["De stylesheets noemen deze breedtes tussen 320 en 1280 pixels; daar verandert de opmaak:", "", ...lines, "", "Een knop of menu dat je op 1280 en op 360 pixels niet ziet, kan net boven of net onder zo'n breedte wel bestaan. Open dan een pagina op zo'n breedte (`--width <breedte>`) en neem het recept daar op. `check-site` meldt na het tellen welke bedieningselementen alleen tussen de gemeten breedtes in beeld staan, met de breedte waarop je ze vindt."].join("\n");
}

async function modelContext(runDir: string, inventory: Inventory): Promise<ModelContext> {
  const recipes = await loadRecipes(runDir);
  const writes = writesForRun(runDir);
  return {
    pages: inventory.pages.filter((page) => !isFrame(page)).map((page) => page.url),
    frames: inventory.pages.filter(isFrame).map((page) => page.url),
    recipes: Object.fromEntries(Object.entries(recipes).map(([name, recipe]) => [name, { width: recipe.start?.width ?? 0, steps: recipe.steps.length, url: recipe.start?.url ?? "" }])),
    observations: await observationIds(runDir),
    requestsSeen: await requestsSeen(runDir),
    looksSeen: await looksSeen(runDir),
    media: Object.fromEntries(inventory.pages.filter((page) => !isFrame(page)).map((page) => [page.url, { audio: Number(page.counts.audio ?? 0), video: Number(page.counts.video ?? 0) }])),
    // What each page answered: an error page and an ordinary page do not share a page type (#947).
    answers: Object.fromEntries(inventory.pages.filter((page) => !isFrame(page)).map((page) => [page.url, { status: page.status, contentHash: page.contentHash, title: page.title }])),
    notFoundProbes: notFoundProbes(inventory),
    // A blocked request to an origin the run may send to is no rule of the model, unless its refusal
    // was about the budget or the boundary rather than permission (#724).
    writes,
    sendRefusals: await sendRefusalsForRun(runDir, writes),
    // A request the run sent itself is no rule of the model, whatever a round without that right said (#709).
    writesSent: writes ? writesSentForRun(runDir) : [],
  };
}

/** The problems of the model as it is on disk, by the validator alone. */
async function staticProblems(runDir: string, inventory: Inventory): Promise<string[]> {
  try {
    return validateSiteModel(JSON.parse(readFileSync(join(runDir, SITE_MODEL_FILE), "utf8")), await modelContext(runDir, inventory));
  } catch {
    return [`${SITE_MODEL_FILE} is geen geldige JSON`];
  }
}

/** For every observation a read request of the model names: what that command held back, and what it let through as a read. */
export async function requestsSeen(runDir: string): Promise<Record<string, { method: string; url: string; search: string[] }[]>> {
  let rules: unknown = null;
  try {
    rules = (JSON.parse(readFileSync(join(runDir, SITE_MODEL_FILE), "utf8")) as { readRequests?: unknown }).readRequests;
  } catch {
    rules = null;
  }
  const seen: Record<string, { method: string; url: string; search: string[] }[]> = {};
  for (const rule of Array.isArray(rules) ? (rules as unknown[]) : []) {
    const id = (rule as { observation?: unknown } | null)?.observation;
    if (typeof id !== "string" || id in seen) continue;
    // empty: an observation that is not there is no ground, and the validator refuses what names it
    const observation = await readObservation(runDir, id).catch(() => null);
    if (!observation) continue;
    seen[id] = [
      ...observation.blocked.filter((entry) => entry.kind === "method").map((entry) => ({ method: entry.method, url: entry.url, search: entry.search ?? [] })),
      ...(observation.reads ?? []).map((entry) => ({ method: entry.method, url: entry.url, search: entry.service ? [entry.service] : [] })),
    ];
  }
  return seen;
}

/**
 * Per observation that an accepted gap of the review question `missing` names: the page it
 * looked at, when it was a look command that succeeded, and null otherwise. Such a gap says a
 * part the review saw is not there, and only a look at the page can show that.
 */
export async function looksSeen(runDir: string): Promise<Record<string, string | null>> {
  let gaps: unknown = null;
  try {
    gaps = (JSON.parse(readFileSync(join(runDir, SITE_MODEL_FILE), "utf8")) as { acceptedGaps?: unknown }).acceptedGaps;
  } catch {
    gaps = null;
  }
  const seen: Record<string, string | null> = {};
  for (const gap of Array.isArray(gaps) ? (gaps as unknown[]) : []) {
    const { check, observation: id } = (gap ?? {}) as { check?: unknown; observation?: unknown };
    if (check !== REVIEW_MISSING || typeof id !== "string" || id in seen) continue;
    // empty: an observation that is not there is no ground, and the validator refuses what names it
    const observation = await readObservation(runDir, id).catch(() => null);
    if (!observation) continue;
    seen[id] = (LOOK_COMMANDS as readonly string[]).includes(observation.command) && observation.error === null ? (observation.page?.url ?? null) : null;
  }
  return seen;
}

/** The search questions the sessions of this run held back that no read request of the checked model covers. */
export async function searchesHeldBack(runDir: string): Promise<HeldBackSearch[]> {
  return heldBackSearches(await readAllObservations(runDir), approvedReads(runDir));
}

/** The observations of the run that count: those the session process wrote (#178). */
const observationIds = async (runDir: string): Promise<Set<string>> => new Set((await readAllObservations(runDir)).map((observation) => observation.id));

/** Where `check-site` keeps what it counted on every page type, for whoever wants to see why it reports a part as missing. */
export const OPERABLES_FILE = join("explore", "operables.json");
const WIDE = { width: 1280, height: 800 };
const NARROW = { width: 360, height: 740 };

/**
 * Whether a page could not be opened because its address redirects outside the run. The explorer
 * cannot close that: it is a property of the site and the scope, not a gap in the model.
 */
export function redirectLeftScope(message: string): boolean {
  return message.includes("ERR_BLOCKED_BY_CLIENT") && /\(geweigerd: .*\(doorverwijzing vanaf /.test(message);
}

/** A message of the blockade ends without a period; a sentence that follows it starts on its own. */
function sentence(text: string): string {
  const trimmed = text.trim();
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/**
 * What stops a check when the run is not asking the site now: a pause after a 429 or after failed navigations,
 * or an origin given up for the rest of the run. Null when the site may be asked. A refusal at such a moment says
 * nothing about the site model, so check-site stops instead of writing it down as a problem of the model.
 */
function blockadeStopNl(runDir: string): string | null {
  const pause = sitePauseNl(runDir);
  if (pause !== null) return pause;
  const entries = readBlockades(runDir);
  const lasting = entries.filter(isLasting);
  if (lasting.length > 0) return lasting.map(refusedRunNl).join(" ");
  const running = entries.find((entry) => {
    const end = endOf(entry);
    return end !== null && end > Date.now();
  });
  return running ? refusalNl(running) : null;
}

/** What of the model every part of a check depends on: how the blockers close, and which read requests pass. */
export const sharedByParts = (model: SiteModel, recipes: Record<string, Recipe>): Record<string, unknown> => ({
  blockers: model.blockers.map((blocker) => ({ postcondition: blocker.postcondition, recipe: recipes[blocker.recipe], triggerSteps: blocker.triggerSteps })),
  readRequests: model.readRequests ?? [],
});

/** What was counted on one page type, as `CheckParts` keeps it. */
interface CountedPart {
  counted: CountedPage;
  widths: { pageType: string } & (WidthsForExplorer | NotMeasured);
  leftScope: string[];
}

/**
 * Count the forms and loose controls on the representative page of every page type, with
 * the blockers closed, in the default window and in a narrow one. `stop` is asked before each page:
 * a caller that must not go on while the site is not asked throws from it.
 */
export async function countOperables(env: Env, model: SiteModel, recipes: Record<string, Recipe>, stop?: () => void, parts?: CheckParts): Promise<{ counted: CountedPage[]; problems: string[]; widths: ({ pageType: string } & (WidthsForExplorer | NotMeasured))[]; leftScope: string[] }> {
  const counted: CountedPage[] = [];
  const problems: string[] = [];
  const leftScope: string[] = [];
  const widths: ({ pageType: string } & (WidthsForExplorer | NotMeasured))[] = [];
  const add = (page: CountedPart): void => {
    counted.push(page.counted);
    widths.push(page.widths);
    leftScope.push(...page.leftScope);
  };
  for (const type of model.pageTypes) {
    stop?.();
    const name = `telling ${type.id}`;
    const inputs = { id: type.id, representative: type.representative, ...sharedByParts(model, recipes) };
    const standing = parts?.standing<CountedPart>(name, inputs);
    if (standing) {
      add(standing.value);
      continue;
    }
    try {
      await withPages(PAGE_LIMITS_MS.operables, async () => {
        const { surface } = await openSurface(env, { url: type.representative, ...WIDE, scheme: "light" });
        for (const blocker of model.blockers) {
          if ((await holds(surface.page, blocker.postcondition)).holds) continue;
          await replaySteps(env, surface, blockerParts(recipes[blocker.recipe]!.steps, blocker.triggerSteps).closing, blocker.postcondition);
        }
        // What only reads comes first: the focus probe of the counts below can leave something open that a focus handler showed.
        const looksOperable = await pageLooksOperable(surface.page);
        // The wide count on the page as it loaded, before the widths scan resizes it: a layout set once at load stays as it was.
        const wide = await pageOperables(surface.page, { focusProbe: true });
        // The same scan of the widths in between as the sweep makes: a control that only shows there is tried at such a width.
        // Whatever the probe above left open shows at every width, so the scan does not report it as only between widths.
        const between = { pageType: type.id, ...(await orNotMeasured("welke bedieningselementen alleen tussen de gemeten breedtes in beeld staan", controlsBetweenWidths(surface.page))) };
        await surface.page.setViewportSize(NARROW);
        await surface.page.waitForTimeout(300);
        const narrow = await pageOperables(surface.page, { focusProbe: true });
        const notRead = framesNotRead(wide, narrow).map((mark) => `paginatype "${type.id}", ${type.representative}: ${mark.reasonNl}. De veegronde probeert dat venster opnieuw; lukt dat niet, dan blijft het een beperking van de meting.`);
        const page: CountedPart = { counted: { pageType: type.id, url: type.representative, groups: mergeWidths(wide, narrow), ...(looksOperable.length > 0 ? { looksOperable } : {}) }, widths: between, leftScope: notRead };
        add(page);
        // A frame or a width that was not read is tried again by the next check.
        if (notRead.length === 0 && !isNotMeasured(between)) await parts?.keep(name, inputs, page);
      });
    } catch (error) {
      const message = (error as Error).message.split("\n")[0]!;
      const line = `paginatype "${type.id}": op ${type.representative} was niet te tellen wat er te bedienen is: ${message}`;
      if (redirectLeftScope(message)) leftScope.push(`${line}. Dit adres verwijst door naar een adres buiten de run; het blijft een beperking van de meting.`);
      else problems.push(line);
    }
  }
  return { counted, problems, widths, leftScope };
}

/**
 * What comes over the representative page of every page type after the first key or click of a visitor, with the
 * blockers closed that are there from the start. An explorer that only looks and scrolls does not see such a notice, and
 * neither does the sweep: whatever it lies over is then measured with the notice on top, or without it.
 */
async function findLateLayers(env: Env, model: SiteModel, recipes: Record<string, Recipe>, stop: () => void, parts: CheckParts): Promise<{ problems: string[]; hintsNl: string[] }> {
  const found: (LateLayer & { pageType: string; url: string })[] = [];
  const hintsNl: string[] = [];
  const entries = [...model.blockers, ...model.components, ...model.processes];
  const known = {
    selectors: [...new Set(entries.flatMap((entry) => [entry.postcondition?.selector, ...(entry.recipe === null ? [] : (recipes[entry.recipe]?.steps ?? []).map((step) => step.target?.at(-1)))]).filter((selector): selector is string => selector !== undefined))].sort(),
    frames: [...new Set(entries.flatMap((entry) => [entry.postcondition?.frame, "frame" in entry ? entry.frame : undefined]).filter((address): address is string => address !== undefined))].sort(),
  };
  for (const type of model.pageTypes) {
    stop();
    const name = `na de eerste toets of klik ${type.id}`;
    const accepted = acceptedGapFor(model, { check: LATE_LAYER, page: type.representative }) !== undefined;
    const inputs = { id: type.id, representative: type.representative, known, accepted, ...sharedByParts(model, recipes) };
    if (accepted || parts.standing<true>(name, inputs)) continue;
    try {
      const layers = await withPages(PAGE_LIMITS_MS.state, async () => {
        const { surface } = await openSurface(env, { url: type.representative, ...WIDE, scheme: "light" });
        return lateLayers(surface, known, async () => {
          for (const blocker of model.blockers) {
            if (blocker.triggerSteps !== undefined || (await holds(surface.page, blocker.postcondition)).holds) continue;
            await replaySteps(env, surface, blockerParts(recipes[blocker.recipe]!.steps).closing, blocker.postcondition);
          }
        });
      });
      const unknown = layers.filter((layer) => !layer.known);
      found.push(...unknown.map((layer) => ({ ...layer, pageType: type.id, url: type.representative })));
      if (unknown.length === 0) await parts.keep(name, inputs, true);
    } catch (error) {
      const message = (error as Error).message.split("\n")[0]!;
      // The count of the same page says that its address leads out of the run.
      if (!redirectLeftScope(message)) hintsNl.push(`Paginatype "${type.id}": op ${type.representative} kon loep niet nagaan of er na de eerste toets of klik iets over de pagina komt (${message}). Druk daar zelf op Tab, wacht een paar seconden en kijk.`);
    }
  }
  const said = lateLayersNl(found);
  return { problems: said.problems, hintsNl: [...hintsNl, ...said.hintsNl] };
}

/**
 * For each control that is only on screen between the measured widths and that no recipe was
 * recorded at such a width for: where it shows and the width to open the page at. A hint, not a
 * problem: the explorer decides whether it is a part of its own.
 */
export function widthHints(model: SiteModel, recipes: Record<string, Recipe>, scanned: ({ pageType: string } & (WidthsForExplorer | NotMeasured))[]): string[] {
  const recorded = [...model.components.map((entry) => ({ recipe: entry.recipe, pageTypes: entry.pageTypes as string[] | null })), ...model.processes.map((entry) => ({ recipe: entry.recipe, pageTypes: null }))]
    .map((entry) => ({ width: entry.recipe ? recipes[entry.recipe]?.start?.width : undefined, pageTypes: entry.pageTypes }))
    .filter((entry): entry is { width: number; pageTypes: string[] | null } => entry.width !== undefined);
  const byControl = new Map<string, { control: string; shownAt: number[]; pageTypes: string[] }>();
  const notScanned: string[] = [];
  for (const type of scanned) {
    if (isNotMeasured(type)) {
      notScanned.push(`Op paginatype ${type.pageType}: ${type.reasonNl}. Verklein daar het venster zelf en kijk of er een knop of menu verschijnt dat op ${MEASURED_WIDTHS.join(", ")} niet te zien is.`);
      continue;
    }
    for (const control of type.controls) {
      const [low, high] = [Math.min(...control.shownAt), Math.max(...control.shownAt)];
      if (recorded.some((entry) => entry.width >= low && entry.width <= high && (entry.pageTypes === null || entry.pageTypes.includes(type.pageType)))) continue;
      const entry = byControl.get(control.where) ?? { control: control.control, shownAt: control.shownAt, pageTypes: [] };
      entry.pageTypes.push(type.pageType);
      byControl.set(control.where, entry);
    }
  }
  const hints = [...byControl.values()].map((entry) => {
    const [low, high] = [Math.min(...entry.shownAt), Math.max(...entry.shownAt)];
    const types = entry.pageTypes.length > 3 ? `${entry.pageTypes.slice(0, 3).join(", ")} en ${entry.pageTypes.length - 3} meer` : entry.pageTypes.join(", ");
    return `${entry.control} staat alleen ${low === high ? `op ${low}` : `tussen ${low} en ${high}`} pixels breed in beeld, op geen van ${MEASURED_WIDTHS.join(", ")} (paginatype ${types}). Open de pagina met --width ${widthToTry(entry.shownAt)} en bedien het daar; lukt dat niet, leg het dan vast met "recipe": null en zeg in notOpenedNl op welke breedte je het probeerde.`;
  });
  return [...hints, ...notScanned];
}

/**
 * A representative that is another address of a page of the sample, by the rules `sample` applies
 * with this model. The sample measures that page at its own address, but the sweep opens the
 * representative as written: at an address that redirects to an anchor, halfway down the page.
 */
export function aliasRepresentatives(model: SiteModel, inventory: Inventory): string[] {
  const mainOf = mainAddresses(applyFrameClasses(inventory.pages, model).pages);
  return model.pageTypes.flatMap((type) => {
    const main = mainOf.get(type.representative);
    if (main === undefined || main === type.representative) return [];
    return [`paginatype "${type.id}": representative ${type.representative} is een ander adres van dezelfde pagina als ${main}. De steekproef meet die pagina op ${main}; zet dat adres als representative${type.pages.includes(main) ? "" : " en in pages"}`];
  });
}

/** Kinds of things to operate the inventory counts per page, with how a hint names one. */
const OPERABLE_KINDS: [string, string][] = [
  ["forms", "een formulier"],
  ["passwordFields", "een wachtwoordveld"],
  ["fileInputs", "een veld om een bestand te kiezen"],
  ["dialogs", "een dialoogvenster"],
  ["details", "een uitklapper"],
  ["draggable", "iets om te verslepen"],
];

/**
 * Pages of a page type that have something to operate which its representative page lacks, by
 * the counts of the inventory. The check counts what there is to operate on the representative
 * only, so such a part is easily lost when the type lumps different pages together (#947). A
 * hint, not a refusal: many pages of one type can differ in a form without needing a type of their own.
 */
export function partsBesideRepresentative(model: SiteModel, inventory: Inventory): string[] {
  const byUrl = new Map(inventory.pages.map((page) => [page.url, page]));
  const count = (page: InventoryPage | undefined, kind: string): number => Number(page?.counts[kind] ?? 0) || 0;
  const hints: string[] = [];
  for (const type of model.pageTypes) {
    const representative = byUrl.get(type.representative);
    if (!representative || type.pages.length < 2) continue;
    const found = OPERABLE_KINDS.flatMap(([kind, nameNl]) => {
      if (count(representative, kind) > 0) return [];
      const pages = type.pages.filter((url) => url !== type.representative && count(byUrl.get(url), kind) > 0);
      if (pages.length === 0) return [];
      return [`${nameNl} op ${pages.slice(0, 3).join(", ")}${pages.length > 3 ? ` en nog ${pages.length - 3} andere` : ""}`];
    });
    if (found.length === 0) continue;
    hints.push(`Op pagina's van paginatype "${type.id}" telde de inventaris wat de representatieve pagina ${type.representative} niet heeft: ${found.length === 1 ? found[0] : `${found.slice(0, -1).join("; ")} en ${found.at(-1)}`}. De controle telt alleen op de representatieve pagina. Kijk of daar een onderdeel staat dat het model mist, en geef zo'n pagina een eigen paginatype als ze anders is.`);
  }
  return hints;
}

/**
 * A component's recipe on the representative page of every page type it stands on (of a few, for
 * one on every page: the sweep opens it on all of them), in the window the sweep opens it in there. What the gate would refuse after the sweep is told now, unless the
 * model accepts it as how the site is, the way the gate does.
 */
async function componentOnPageTypes(env: Env, model: SiteModel, id: string, recipe: Recipe & { start: NonNullable<Recipe["start"]> }, post: Postcondition | null): Promise<NonNullable<SiteCheck["replays"][number]["onPageTypes"]>> {
  const component = model.components.find((entry) => entry.id === id)!;
  const size = windowOnPageTypes({ width: recipe.start.width, height: recipe.start.height }, component.viewport);
  const rows: NonNullable<SiteCheck["replays"][number]["onPageTypes"]> = [];
  for (const typeId of pageTypesToCheck(component)) {
    const type = model.pageTypes.find((entry) => entry.id === typeId);
    if (!type) continue;
    const opened = await withPages(null, () => openComponentOn(env, recipe, post, type.representative, size));
    const accepted = gapAccepted(model, id, type.representative);
    rows.push({ pageType: typeId, url: type.representative, viewport: size, reached: opened.reached, reasonNl: opened.reasonNl, accepted });
  }
  return rows;
}

/** Whether the model accepts that a component does not open on the representative page of a page type. */
const gapAccepted = (model: SiteModel, component: string, page: string): boolean => acceptedGapFor(model, { check: NOT_OPENED_ON_PAGE_TYPE, page, component }) !== undefined;

/** Why a component's recipe does not end in what the component shows, from what the recipe changed; null when it does. */
function componentEffectNl(model: SiteModel, id: string, post: Postcondition, effect: Effect, options: { recipeOnly?: boolean } = {}): string | null {
  const component = model.components.find((entry) => entry.id === id);
  if (!component) return null;
  return effectRefusalNl(effect, post, { endType: pageTypeOf(model, effect.url.after), pageTypes: component.pageTypes, siteWide: component.siteWide === true }, options);
}

/** Keep every address a page of the context opens a socket to or sends a request to. */
const watchAddresses =
  (into: string[]) =>
  (context: BrowserContext): void => {
    context.on("request", (request) => void into.push(request.url()));
    context.on("page", (page) => page.on("websocket", (socket) => void into.push(socket.url())));
  };

/** Whether the page the explorer named shows the search term in its text. Null when it does. */
async function searchTermProblem(env: Env, chosen: { term: string; page: string }): Promise<string | null> {
  try {
    const text = await withPages(PAGE_LIMITS_MS.state, async () => {
      const { surface } = await openSurface(env, { url: chosen.page, ...WIDE, scheme: "light" });
      return surface.page.evaluate(() => document.body?.innerText ?? "");
    });
    return textHasTerm(text, chosen.term) ? null : `searchTerm: het woord "${chosen.term}" staat niet in de tekst van ${chosen.page}; kies een woord dat op die pagina staat, of een andere pagina`;
  } catch (error) {
    return `searchTerm: ${chosen.page} laadt niet (${(error as Error).message.split("\n")[0]}); kies een pagina die laadt`;
  }
}

export interface CheckOptions {
  navigationDelayMs?: number;
  progress?: (line: string) => void;
  /** Replay everything, also what an earlier check found in order on the same inputs. */
  fresh?: boolean;
  /** The checkout that checks; a test names one, so what it finds does not depend on uncommitted changes. */
  toolbox?: ToolboxSource;
}

/**
 * Validate the site model and replay every recipe from a clean page, except what an earlier check
 * found in order on the same inputs (`CheckParts`). An entry whose
 * recipe does not run, or whose postcondition does not hold afterwards, is refused; so is
 * a component that does not open on one of its page types, as the sweep will open it. The
 * outcome is written next to the model; the sweep only accepts a model that passed.
 */
export async function checkSite(runDir: string, options: CheckOptions = {}): Promise<SiteCheck> {
  await takeDraft(runDir, SITE_MODEL_FILE);
  if (!options.fresh) {
    const standing = await checkStands(runDir, Date.now(), options.toolbox);
    if (standing) {
      const startedAt = stepStart();
      options.progress?.(`het sitemodel, de recepten en de inventaris zijn niet veranderd sinds de controle van ${standing.checkedAt}, die slaagde: niet opnieuw afgespeeld (--fresh speelt alles opnieuw af)`);
      await writeManifest(runDir, { command: "check-site", startedAt, ok: true, problems: 0, replays: standing.replays.length, reused: true });
      return standing;
    }
  }
  return recordTimeline(runDir, "check-site", () => checkSiteRecorded(runDir, options));
}

/** The origins a run may write to, or null for a run that sends nothing. */
const writeOriginsFor = (runDir: string): string[] | null => {
  const permission = writesForRun(runDir);
  return permission ? writeOriginsOf(permission) : null;
};

type ToolboxSource = ReturnType<typeof toolboxSource>;

/** How long a check that passed stands for the same inputs: the site itself can change too, so a check of yesterday is done again. */
export const CHECK_STANDS_HOURS = 6;

/**
 * Hash of everything a check reads apart from the site: the model, each recipe it can use, the inventory the
 * page types and the scope come from (origins, excluded paths), the settings of the run that widen the scope
 * or change what a replay sees (origins of the write permission, mailbox origins, login), the search term of the run and the
 * toolbox that checks. A checkout with changes that are not committed has no stamp: its code may differ from
 * the code of the check before.
 */
export async function checkInputs(runDir: string, toolbox: ToolboxSource = toolboxSource()): Promise<string | null> {
  if (toolbox.dirty) return null;
  const recipesDir = join(runDir, "recipes");
  const recipes: Record<string, string> = {};
  if (existsSync(recipesDir)) for (const name of (await readdir(recipesDir)).filter((file) => file.endsWith(".json")).sort()) recipes[name] = await sha256File(join(recipesDir, name));
  return sha256(canonicalJson({ site: await sha256File(join(runDir, SITE_MODEL_FILE)), recipes, ...(await runInputs(runDir, toolbox)) }));
}

/** What every part of a check depends on besides the model and its recipes: the inventory with the scope, the search term, the settings of the run and the toolbox. */
async function runInputs(runDir: string, toolbox: ToolboxSource): Promise<Record<string, unknown>> {
  const inventory = join(runDir, "inventory.json");
  return {
    inventory: existsSync(inventory) ? await sha256File(inventory) : null,
    searchTerm: searchTermForRun(runDir),
    // The origins writes may go to, not the budget: a raised budget changes nothing a replay sees. A new login has another loggedInAt.
    settings: { writeOrigins: writeOriginsFor(runDir), linkOrigins: mailboxForRun(runDir)?.linkOrigins ?? null, login: loginForRun(runDir) },
    toolbox: { version: toolboxVersion(), commit: toolbox.commit },
  };
}

const youngEnough = (at: string, now: number): boolean => {
  const age = now - Date.parse(at);
  return age >= 0 && age < CHECK_STANDS_HOURS * 3_600_000;
};

/** Where a check keeps what it found per part, written as each part ends: a check that was cut off goes on from there (#460). */
export const CHECK_PARTS_FILE = join("explore", "check-parts.json");

/**
 * The parts of a check that stand on their own: a recipe with its pages, or the count on one page type. Each is
 * kept with a hash of what it read, so the next check replays only what changed or what did not pass. A part stands
 * as long as a whole check does. Nothing is taken over from a toolbox with changes that are not committed.
 */
export class CheckParts {
  private readonly path: string;
  private readonly shared: Record<string, unknown> | null;
  private readonly now: () => number;
  private readonly kept: Record<string, { inputsSha256: string; at: string; value: unknown }>;

  private constructor(path: string, shared: Record<string, unknown> | null, kept: CheckParts["kept"], now: () => number) {
    this.path = path;
    this.shared = shared;
    this.kept = kept;
    this.now = now;
  }

  static async open(runDir: string, options: { fresh?: boolean | undefined; toolbox?: ToolboxSource | undefined; now?: () => number } = {}): Promise<CheckParts> {
    const path = join(runDir, CHECK_PARTS_FILE);
    const toolbox = options.toolbox ?? toolboxSource();
    // empty: parts that cannot be read are not taken over, so everything is replayed
    const kept = options.fresh || !existsSync(path) ? {} : await readJson<CheckParts["kept"]>(path).catch(() => ({}));
    return new CheckParts(path, toolbox.dirty ? null : await runInputs(runDir, toolbox), kept, options.now ?? Date.now);
  }

  private hash(inputs: unknown): string {
    return sha256(canonicalJson({ inputs, shared: this.shared }));
  }

  /** What an earlier check found for this part on the same inputs, and when; null when it has to be done. */
  standing<T>(name: string, inputs: unknown): { value: T; at: string } | null {
    const kept = this.shared && Object.hasOwn(this.kept, name) ? this.kept[name]! : null;
    return kept && kept.inputsSha256 === this.hash(inputs) && youngEnough(kept.at, this.now()) ? { value: kept.value as T, at: kept.at } : null;
  }

  async keep(name: string, inputs: unknown, value: unknown): Promise<void> {
    if (!this.shared) return;
    this.kept[name] = { inputsSha256: this.hash(inputs), at: new Date(this.now()).toISOString(), value };
    await writeJson(this.path, this.kept);
  }
}

/**
 * The last check, when it passed on exactly the inputs there are now and is younger than `CHECK_STANDS_HOURS`:
 * replaying every recipe again would only find what it found. Null otherwise, also for a check from before the inputs were kept.
 */
export async function checkStands(runDir: string, now = Date.now(), toolbox: ToolboxSource = toolboxSource()): Promise<SiteCheck | null> {
  const checkPath = join(runDir, SITE_CHECK_FILE);
  if (!existsSync(checkPath) || !existsSync(join(runDir, SITE_MODEL_FILE))) return null;
  // empty: a check that cannot be read does not stand, and is done again
  const check = await readJson<SiteCheck>(checkPath).catch(() => null);
  if (!check?.ok || !check.inputsSha256) return null;
  // A recipe that was taken over from an earlier check is as old as the replay itself.
  if (![check.checkedAt, ...check.replays.map((replay) => replay.replayedAt ?? check.checkedAt)].every((at) => youngEnough(at, now))) return null;
  return (await checkInputs(runDir, toolbox)) === check.inputsSha256 ? check : null;
}

/** What a check found for one recipe, as `CheckParts` keeps it. */
interface CheckedEntry {
  replay: SiteCheck["replays"][number];
  hintsNl: string[];
}

/** The read requests of the model that the validator found nothing against. A message names the rule it is about by its place in the list. */
function passedReads(model: unknown, problems: string[]): ReadRequest[] {
  const rules = (model as { readRequests?: unknown } | null)?.readRequests;
  return Array.isArray(rules) ? (rules as ReadRequest[]).filter((_, index) => !problems.some((problem) => problem.includes(`readRequests[${index}]`))) : [];
}

/** The windows a recipe opened and left alone that show a page of the site the inventory does not have. */
export function newWindowsBeside(opened: string[], scope: Scope, inventory: Pick<Inventory, "pages">): string[] {
  const plain = (url: string): string => url.split("#")[0]!;
  const known = new Set(inventory.pages.map((page) => plain(page.url)));
  return [...new Set(opened.filter((url) => /^https?:/.test(url)).map(plain))].filter((url) => urlInScope(scope, url) && !known.has(url));
}

async function checkSiteRecorded(runDir: string, options: CheckOptions): Promise<SiteCheck> {
  const startedAt = stepStart();
  const began = Date.now();
  // While it runs, a line per recipe: a check that a time limit cuts off still shows how far it came (#460).
  const say = (line: string): void => options.progress?.(`[${String(Math.round((Date.now() - began) / 1000)).padStart(4)} s] ${line}`);
  const path = join(runDir, SITE_MODEL_FILE);
  if (!existsSync(path)) throw new Error(`er is geen ${SITE_MODEL_FILE} in ${runDir}`);
  const inventory = await readJson<Inventory>(join(runDir, "inventory.json"));
  const recipes = await loadRecipes(runDir);
  // A site that is not being asked now says nothing about the model: stop before the model is judged or a check is written.
  const refusedAtStart = blockadeStopNl(runDir);
  if (refusedAtStart !== null) throw new Error(`${sentence(refusedAtStart)} De controle van het sitemodel is niet begonnen; het model is niet afgekeurd.`);
  const context = await modelContext(runDir, inventory);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    parsed = null;
    void error;
  }
  const problems = parsed === null ? [`${SITE_MODEL_FILE} is geen geldige JSON`] : validateSiteModel(parsed, context);
  if (problems.length === 0) problems.push(...aliasRepresentatives(parsed as SiteModel, inventory));
  const replays: SiteCheck["replays"] = [];
  const hintsNl: string[] = problems.length === 0 ? partsBesideRepresentative(parsed as SiteModel, inventory) : [];
  let operables: SiteCheck["operables"];
  const parts = await CheckParts.open(runDir, options);
  /** A blockade noted since `since` stops the check: such a refusal is no problem of the model, and nothing is written as rejected. */
  const stopAfter = (since: number): void => {
    const noted = readBlockades(runDir).filter((entry) => Date.parse(entry.at) >= since);
    if (noted.length === 0) return;
    const login = noted.find((entry) => entry.reason === "login");
    const stop = login ? `de inlogsessie voor ${login.origin} is verlopen. Laat een mens opnieuw inloggen met loep audit login --run ${runDir} en geef dit commando daarna opnieuw` : blockadeStopNl(runDir) ?? "de site antwoordde met 429 (te veel verzoeken) tijdens de controle";
    throw new Error(`${sentence(stop)} De controle van het sitemodel is hier gestopt; het model is niet afgekeurd.`);
  };

  if (problems.length === 0) {
    const model = (await readSiteModel(runDir)) as SiteModel;
    const entries: { kind: SiteCheck["replays"][number]["kind"]; id: string; recipe: string; postcondition: Postcondition; sendsTo?: string | undefined; triggerSteps?: number | undefined }[] = [
      ...model.blockers.map((entry) => ({ kind: "blocker" as const, id: entry.id, recipe: entry.recipe, postcondition: entry.postcondition, triggerSteps: entry.triggerSteps })),
      ...model.components.filter((entry) => entry.recipe !== null).map((entry) => ({ kind: "component" as const, id: entry.id, recipe: entry.recipe!, postcondition: entry.postcondition!, sendsTo: entry.sendsTo })),
      ...model.processes.map((entry) => ({ kind: "process" as const, id: entry.id, recipe: entry.recipe, postcondition: entry.postcondition, sendsTo: entry.sendsTo })),
    ];
    const browser = await launchBrowser();
    try {
      // In a run with a login: a recipe that fails because the session ran out says nothing about the model.
      await confirmLogin(browser);
      // The read requests of the model passed the validator above; a recipe that searches is replayed with them, as the sweep will.
      const env: Env = { ...(await replayEnv(browser, runDir, options.navigationDelayMs === undefined ? {} : { navigationDelayMs: options.navigationDelayMs })), reads: withRunTerms(runDir, model.readRequests ?? []) };
      const term = searchTermForRun(runDir);
      // The steps that close a blocker are skipped in another recipe when the blocker is gone already, so every part depends on them.
      const everywhere = sharedByParts(model, recipes);
      const plan = entries.map((entry) => {
        const component = entry.kind === "component" ? model.components.find((candidate) => candidate.id === entry.id)! : null;
        const inputs = { entry, recipe: recipes[entry.recipe], ...everywhere, ...(component ? { pageTypes: model.pageTypes, standsOn: component.pageTypes, siteWide: component.siteWide === true, viewport: component.viewport } : {}) };
        const name = `${entry.kind} ${entry.id}`;
        const standing = parts.standing<CheckedEntry>(name, inputs);
        // Whether a page type where it does not open is accepted, is asked of the model as it is now.
        const onPageTypes = standing?.value.replay.onPageTypes?.map((row) => ({ ...row, accepted: gapAccepted(model, entry.id, row.url) }));
        const reused = standing && (onPageTypes ?? []).every((row) => row.reached || row.accepted) ? { replay: { ...standing.value.replay, ...(onPageTypes ? { onPageTypes } : {}), replayedAt: standing.at }, hintsNl: standing.value.hintsNl } : null;
        return { entry, inputs, name, reused };
      });
      const toPlay = plan.filter((item) => !item.reused).length;
      say(`${toPlay} ${toPlay === 1 ? "recept" : "recepten"} afspelen${toPlay < plan.length ? `; ${plan.length - toPlay} niet veranderd sinds een eerdere controle en overgenomen (--fresh speelt alles opnieuw af)` : ""}`);
      for (const [index, { entry, inputs, name, reused }] of plan.entries()) if (reused) {
        replays.push(reused.replay);
        hintsNl.push(...reused.hintsNl);
      } else await timelineSpan(`check-site ${entry.kind} ${entry.id}`, async () => {
        const entryStart = Date.now();
        const recipe = recipes[entry.recipe]!;
        const problemsBefore = problems.length;
        const entryHintsNl: string[] = [];
        let reasonNl: string | null = null;
        let before = "";
        let after = "";
        let sendsTo: SiteCheck["replays"][number]["sendsTo"];
        if (recipe.steps.length > MAX_RECIPE_STEPS) reasonNl = `het recept heeft ${recipe.steps.length} stappen, meer dan ${MAX_RECIPE_STEPS}; begin met een verse open en doe alleen wat nodig is`;
        else if (entry.kind === "blocker" && recipe.steps.some((step) => step.command === "goto")) reasonNl = "het recept van een blokkade gaat door naar een andere pagina; bewaar het direct na het sluiten, op de pagina waar je begon";
        else if (entry.kind === "blocker" && recipe.steps.some(followsWindow)) reasonNl = "het recept van een blokkade gaat verder in een nieuw venster (--follow); een blokkade sluit je op de pagina waar ze ligt";
        else {
          // A part with sendsTo is replayed twice, and the addresses it opened or sent to have to fall under the pattern both times.
          const seen: string[][] = [];
          for (let round = 0; round < (entry.sendsTo ? 2 : 1); round++) {
            const addresses: string[] = [];
            seen.push(addresses);
            // A component that sends nothing runs its steps even when its postcondition holds before them: what they change is a second problem to tell in the same round.
            const played = await tryPages(PAGE_LIMITS_MS.state, async () => {
              const replay = await replayFromClean(env, recipe, entry.postcondition, {}, entry.sendsTo ? watchAddresses(addresses) : undefined, undefined, { stepsWhenHeld: entry.kind === "component" && !entry.sendsTo, triggerSteps: entry.triggerSteps });
              // A part may connect a moment after the last step.
              if (entry.sendsTo) await replay.surface?.page.waitForTimeout(500).catch(() => undefined);
              return replay;
            });
            if (!played.ok) {
              if (played.error) throw played.error;
              reasonNl = `de stappen kwamen niet tot een eind: ${played.reason}`;
              break;
            }
            const replay = played.value;
            reasonNl = replay.reasonNl;
            // A window the recipe opened and did not go on in: what is in it, nobody looked at (#574).
            if (round === 0 && replay.surface) for (const url of newWindowsBeside(replay.surface.popups, env.scope, inventory)) entryHintsNl.push(`${entry.kind} "${entry.id}" (recept ${entry.recipe}): opent ${url} in een nieuw venster, en die pagina staat niet in de inventaris. Hoort ze bij het proces, neem het recept dan opnieuw op met --follow bij de stap die het venster opent.`);
            before = replay.before?.detail ?? "";
            after = replay.after?.detail ?? "";
            // A component's recipe has to end in what the component shows, on its own page: what it changed says whether it does.
            if (reasonNl === null && entry.kind === "component" && replay.effect) reasonNl = componentEffectNl(model, entry.id, entry.postcondition, replay.effect);
            else if (reasonNl?.startsWith(HELD_BEFORE_NL) && entry.kind === "component" && replay.effect) {
              // Only what is wrong with the steps themselves: whether the postcondition lies in the change says nothing of a postcondition that still has to be chosen.
              const also = componentEffectNl(model, entry.id, entry.postcondition, replay.effect, { recipeOnly: true });
              if (also) reasonNl = `${reasonNl}. Ook met een andere postconditie keurt de controle dit recept af: ${also}`;
            }
            else if (reasonNl === null && entry.kind === "component" && round === 0) entryHintsNl.push(`component "${entry.id}" (recept ${entry.recipe}): niet vastgelegd wat het recept veranderde, want ${replay.effectUnknownNl ?? "de pagina antwoordde niet"}. Of het recept eindigt in wat het onderdeel toont, is daarom niet gecontroleerd.`);
            if (reasonNl?.startsWith(HELD_BEFORE_NL) && entry.kind === "blocker") reasonNl = `${reasonNl}. Komt de melding pas nadat de bezoeker iets deed, zoals een eerste klik of toets, zeg dan in triggerSteps met hoeveel stappen het recept haar oproept`;
            if (reasonNl !== null) break;
          }
          if (entry.sendsTo && reasonNl === null) {
            sendsTo = { pattern: entry.sendsTo, seen: seen.map((addresses) => sendsToCandidates(entry.sendsTo!, addresses)) };
            const problem = sendsToReplayProblem(`${entry.kind} "${entry.id}"`, entry.sendsTo, seen);
            if (problem !== null) problems.push(problem);
          }
        }
        // Steps that ran but did not get there, in a recipe that searches: the postcondition may name the term of an earlier run.
        if (reasonNl?.startsWith(POSTCONDITION_NOT_HELD_NL)) {
          const literal = literalSearchTermNl(recipe.steps, entry.postcondition, term);
          if (literal) reasonNl = `${reasonNl}. ${literal}`;
        }
        const onPageTypes = entry.kind === "component" && reasonNl === null && recipe.start ? await componentOnPageTypes(env, model, entry.id, { ...recipe, start: recipe.start }, entry.postcondition) : undefined;
        stopAfter(entryStart);
        say(`${index + 1}/${entries.length} ${reasonNl === null ? "ok  " : "FOUT"} ${entry.kind} ${entry.id} (recept ${entry.recipe})`);
        const replay: CheckedEntry["replay"] = { kind: entry.kind, id: entry.id, recipe: entry.recipe, ok: reasonNl === null, reasonNl, before, after, ...(onPageTypes ? { onPageTypes } : {}), ...(sendsTo ? { sendsTo } : {}) };
        replays.push(replay);
        hintsNl.push(...entryHintsNl);
        if (reasonNl !== null) problems.push(`${entry.kind} "${entry.id}" (recept ${entry.recipe}): ${reasonNl}`);
        for (const row of onPageTypes ?? []) {
          if (row.reached || row.accepted) continue;
          problems.push(`component "${entry.id}" (recept ${entry.recipe}): gaat op paginatype "${row.pageType}" (${row.url}) niet open in een staand venster van ${row.viewport.width} bij ${row.viewport.height}: ${row.reasonNl ?? "geen reden vastgelegd"}. ${notOpenedAdviceNl(row.reasonNl)}${model.components.find((component) => component.id === entry.id)?.siteWide ? ' Het onderdeel heeft "pageTypes": "all"; staat het niet op elke pagina, geef dan de lijst van paginatypen waar het wel staat.' : ""}`);
        }
        // What went wrong is tried again by the next check: a page can have been slow.
        if (problems.length === problemsBefore) await parts.keep(name, inputs, { replay, hintsNl: entryHintsNl } satisfies CheckedEntry);
      });
      // Another search term has to stand in the text of the page the explorer named.
      if (model.searchTerm) {
        const searchStart = Date.now();
        const problem = await searchTermProblem(env, model.searchTerm);
        stopAfter(searchStart);
        if (problem !== null) problems.push(problem);
      }
      // What there is to operate on each page type, next to what the model says. Only with the blockers closing: otherwise their buttons are counted as parts of the page.
      if (replays.every((replay) => replay.kind !== "blocker" || replay.ok)) {
        say("tellen wat er te bedienen is op elk paginatype");
        const countStart = Date.now();
        const { counted, problems: notCounted, widths, leftScope } = await countOperables(env, model, recipes, () => stopAfter(countStart), parts);
        stopAfter(countStart);
        const compared = uncoveredOperables(model, recipes, counted);
        hintsNl.push(...widthHints(model, recipes, widths));
        hintsNl.push(...leftScope);
        await writeJson(join(runDir, OPERABLES_FILE), { note: "Wat check-site telde op de representatieve pagina van elk paginatype, met de blokkades gesloten: formulieren, losse bedieningsonderdelen, ingesloten vensters met iets om te bedienen en elementen met een Tab-stop die bij focus tekst tonen (kind reveal, met in shows de tekst die verschijnt), zonder gewone links. uncovered is wat geen recept van het sitemodel aanraakt. betweenWidths zegt per paginatype welke breedtes de stylesheets noemen en welke bedieningselementen alleen tussen 1280, 360 en 320 pixels in beeld staan, met de breedtes waarop. looksOperable zegt per paginatype wat er bedienbaar lijkt (een klik- of drukluisteraar, een onclick, een cursor als handje) zonder rol en zonder Tab-stop, zoals een schuif van div's: dat telt niet mee in uncovered, want niets zegt wat het is, maar het staat wel op de pagina.", pageTypes: counted, uncovered: compared.uncovered, betweenWidths: widths });
        operables = { counted: compared.counted, uncovered: compared.uncovered.length };
        say("kijken wat er na de eerste toets of klik over de pagina komt");
        const lateStart = Date.now();
        const late = await findLateLayers(env, model, recipes, () => stopAfter(lateStart), parts);
        stopAfter(lateStart);
        problems.push(...late.problems);
        hintsNl.push(...late.hintsNl);
        problems.push(...notCounted, ...compared.uncovered.map((entry) => entry.problemNl));
      }
      await confirmLogin(browser);
    } finally {
      await browser.close();
    }
  }

  // A saved state that the model does not use is a recipe nobody checked. Once the model holds, such files are set aside, so `open --state` only knows states that work.
  const unusedRecipes: string[] = [];
  if (problems.length === 0) {
    const model = (await readSiteModel(runDir)) as SiteModel;
    const used = new Set([...model.blockers, ...model.components, ...model.processes].map((entry) => entry.recipe));
    for (const name of Object.keys(recipes).filter((candidate) => !used.has(candidate) && recipes[candidate]!.savedBy.startsWith(EXPLORE_SESSION))) {
      await mkdir(join(runDir, "recipes", "unused"), { recursive: true });
      await rename(join(runDir, "recipes", `${name}.json`), join(runDir, "recipes", "unused", `${name}.json`));
      unusedRecipes.push(name);
    }
  }
  // The inputs after the unused recipes were set aside: what a next check compares with.
  const inputsSha256 = await checkInputs(runDir, options.toolbox);
  const reused = replays.filter((replay) => replay.replayedAt !== undefined).length;
  // A read request that holds by itself passes in a session, whatever else is still wrong with the model (#460).
  const reads = passedReads(parsed, problems);
  const check: SiteCheck = { ok: problems.length === 0, siteSha256: await sha256File(path), ...(inputsSha256 ? { inputsSha256 } : {}), checkedAt: new Date().toISOString(), seconds: Math.round((Date.now() - began) / 1000), problems, replays, ...(reused > 0 ? { reused } : {}), reads, unusedRecipes, ...(operables ? { operables } : {}), ...(hintsNl.length > 0 ? { hintsNl } : {}) };
  await writeJson(join(runDir, SITE_CHECK_FILE), check);
  // Which read requests the run lets through is part of its record, as the permission to write is.
  if (check.ok) await recordReads(runDir, withRunTerms(runDir, (await readSiteModel(runDir))?.readRequests ?? []));
  await writeManifest(runDir, { command: "check-site", startedAt, ok: check.ok, problems: problems.length, replays: replays.length, ...(reused > 0 ? { replaysReused: reused } : {}) });
  return check;
}

/** For the next task of the explorer: how long the last check took, and what that means for the command. */
export function lastCheckDurationNl(seconds: number, replays: number, reused = 0): string {
  const minutes = Math.max(1, Math.round(seconds / 60));
  const played = replays - reused;
  const span = `${minutes} ${minutes === 1 ? "minuut" : "minuten"} voor ${played} ${played === 1 ? "recept" : "recepten"}${reused > 0 ? ` (${reused} overgenomen van een eerdere controle)` : ""}`;
  return seconds >= 300
    ? `De vorige controle van stap 7 duurde ${span}. Geeft je shell een commando minder tijd, start de controle dan op de achtergrond en lees haar uitvoer als ze klaar is: ze schrijft per recept een regel terwijl ze loopt.`
    : `De vorige controle van stap 7 duurde ${span}.`;
}
