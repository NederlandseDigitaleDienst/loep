import assert from "node:assert/strict";
import { test } from "node:test";
import { coveredPage, coveredRun } from "./fixtures/covered-run.ts";
import { buildDossier } from "../src/lib/dossier.ts";
import { chunksOf } from "../src/lib/dossier-view.ts";
import { CHARS_PER_TOKEN, DOSSIER_TOKEN_CEILING, dossierSize, dossierSizeProblems } from "../src/lib/dossier-size.ts";
import { siteStatesOf, stateEngineIssues } from "../src/lib/extractors.ts";
import { loadAllProcedures } from "../src/lib/procedures.ts";
import type { PageData, RunData } from "../src/lib/rundata.ts";

/*
 * Every dossier leaves a judge room in its window for the work (#852). The run here has the shape
 * of the testsite: thirty pages over sixteen page types, a cookie banner in four variants and
 * twenty-five components and a process, each state with its twenty-odd files. Before #852 the
 * legend repeated every state with its files and coverage for every page, and `siteStates` gave
 * each state its full list of files: on the real testsite that was over 240.000 characters in every
 * dossier, whatever the criterion. Pages built by hand carry too little for every extractor of
 * `evidence`, so here each procedure gets its dossier without its own evidence: what is left is
 * what every dossier carries. The sweep check (scripts/sweep-check.ts) holds the whole dossiers of
 * the real testsite to the ceiling, also what another change adds to them.
 */

const PAGES = 30;
const PAGE_TYPES = 16;
const COMPONENTS = 25;
const FILE_KINDS: Record<string, string> = {
  accessibilityTree: "aria.yaml", contrast: "contrast.json", engines: "engines.json", facts: "facts.json", focusCovered: "focus-covered.json", languages: "languages.json", order: "order.json", overlays: "overlays.json", pictures: "pictures.json", reflow: "reflow.json", reflowScreenshot: "reflow.png", screenshot: "screenshot.png", screenshotFullPage: "screenshot-full.png", tabwalk: "tabwalk.json", targets: "targets.json", text: "text.txt", textSpacing: "textspacing.json", textSpacingScreenshot: "textspacing.png", textScaling: "textscaling.json", textScalingScreenshot: "textscaling.png", timeLimits: "timelimits.json", zoom200: "zoom200.json", zoom200Screenshot: "zoom200.png", contrastDark: "contrast-dark.json", screenshotDark: "screenshot-dark.png",
};
const url = (index: number): string => `https://site.test/p${String(index + 1).padStart(2, "0")}/`;
const label = (index: number): string => `P${String(index + 1).padStart(2, "0")}`;
const FOOTER = "#voet > a.mastodon";

/** An engine result for 4.1.2 at one element, as the page and the states have it. */
const nameless = (target: string) => ({ engine: "axe-core", rule: "link-name", ruleUrl: "", outcome: "failed", criteria: ["4.1.2"], description: "Links must have discernible text", nodeCount: 1, nodes: [{ target, message: "Element is in tab order and does not have accessible text" }] });

function siteRun(): RunData {
  // The footer link without a name is on every page; P05 was not walked in the narrow window.
  const pages: PageData[] = Array.from({ length: PAGES }, (_, index) =>
    coveredPage(label(index), url(index), { engines: { light: { results: [nameless(FOOTER)] }, dark: { results: [nameless(FOOTER)] } }, ...(index === 4 ? { tabwalkNarrow: undefined } : {}) }),
  );
  const types = Array.from({ length: PAGE_TYPES }, (_, index) => `type-${index + 1}`);
  const pagesOf = (type: number): string[] => Array.from({ length: PAGES }, (_, index) => index).filter((index) => index % PAGE_TYPES === type).map(url);
  const state = (id: string, kind: "blocker" | "component" | "process", modelId: string, files: Record<string, string>) => ({
    id, kind, modelId, recipe: kind === "blocker" ? null : id, pageTypes: types, url: url(0), viewport: { width: 1280, height: 800 }, reached: true, reasonNl: null, stillReachedAfterMeasuring: true,
    dir: `site-states/${id}`, files: Object.fromEntries(Object.entries(files).map(([kind, name]) => [kind, `site-states/${id}/${name}`])), engineSummary: { "axe-core:failed": 7, "axe-core:passed": 40, "alfa:failed": 9, "alfa:passed": 51 },
    contrast: { measured: 40, failed: 1, cantTell: 0 }, largestOverlayShare: 0.2, ...(kind === "component" ? { contrastDark: { measured: 40, failed: 0, cantTell: 0 }, perPageType: [] } : {}),
  });
  const { contrastDark: _dark, screenshotDark: _shot, ...blockerFiles } = FILE_KINDS;
  const states = [
    ...["", "-dark", "-narrow", "-narrow-dark"].map((variant) => state(`blocker-cookies${variant}`, "blocker", "cookies", blockerFiles)),
    ...Array.from({ length: COMPONENTS }, (_, index) => state(`component-c${index + 1}`, "component", `c${index + 1}`, FILE_KINDS)),
    state("process-zoeken", "process", "zoeken", FILE_KINDS),
  ];
  // In every state the engines see the footer of the page again, and in the menu one thing of its own. In c2 no picture was read.
  const stateEvidence = Object.fromEntries(states.map((entry) => [entry.id, { engines: { results: [nameless(FOOTER), ...(entry.id === "component-c1" ? [nameless("#menu > button")] : [])] }, contrast: { measurements: [], controls: [], graphics: [] }, textSpacing: { appliedBeforeOpening: true }, ...(entry.id === "component-c2" ? {} : { pictures: { pictures: [], recognised: 0 } }) }]));
  return coveredRun(pages, {
    inventory: { baseUrl: url(0), totals: {}, pages: [] } as unknown as RunData["inventory"],
    sample: { method: "per sjabloon", note: "", items: [] } as unknown as RunData["sample"],
    writes: null,
    siteModel: {
      version: 1,
      baseUrl: url(0),
      pageTypes: types.map((id, index) => ({ id, descriptionNl: `Paginatype ${index + 1} met een eigen indeling.`, representative: pagesOf(index)[0]!, pages: pagesOf(index) })),
      blockers: [{ id: "cookies", kind: "cookie-banner", descriptionNl: "Cookiemelding onderaan.", recipe: "blocker-cookies", postcondition: null }],
      components: Array.from({ length: COMPONENTS }, (_, index) => ({ id: `c${index + 1}`, type: "disclosure", descriptionNl: `Onderdeel ${index + 1} dat na een klik iets toont.`, pageTypes: types, viewport: null, recipe: `component-c${index + 1}`, postcondition: null })),
      processes: [{ id: "zoeken", descriptionNl: "Zoeken op een woord.", recipe: "process-zoeken", postcondition: null }],
      frames: [],
      notesNl: [],
    },
    siteStates: { siteSha256: "", seeded: { blockers: ["cookies"], cookies: 1, storedValues: 0 }, dismissals: [], states },
    stateEvidence,
  } as unknown as Partial<RunData>);
}

const run = siteRun();
// Each procedure as it is, but for the parts of `evidence` it asks for.
const procedures = loadAllProcedures().procedures.map((entry) => ({ ...entry, evidence: [] }));
const procedure = (id: string) => procedures.find((entry) => entry.id === id)!;
type Row = { state: string; files: string; filesNotThere?: string[]; coverage?: Record<string, boolean>; engineIssuesForThisCriterion?: { target: string }[]; engineIssuesAlsoOnThePage?: number; contrast?: unknown };
type States = { filesInEachState: Record<string, string>; blockers: { capturedWithTheBlockerInPlace: Row[] }[]; components: Row[]; processes: Row[] };
const rowsOf = (dossier: Record<string, unknown>): Row[] => {
  const states = dossier.siteStates as States;
  return [...states.blockers.flatMap((blocker) => blocker.capturedWithTheBlockerInPlace), ...states.components, ...states.processes];
};

test("what every dossier of a site the size of the testsite carries takes a small part of the ceiling", () => {
  assert.ok(procedures.length >= 50, "every procedure is built");
  assert.deepEqual(dossierSizeProblems(run, procedures), []);
  // On the real testsite legend and siteStates took some 56.000 tokens before #852, and some 11.000 after. The rest of the ceiling is for the evidence of the criterion.
  for (const entry of procedures) assert.ok(dossierSize(buildDossier(run, entry)).tokens < DOSSIER_TOKEN_CEILING / 5, `${entry.id}: ${dossierSize(buildDossier(run, entry)).tokens} tokens without its evidence`);
  // A dossier over the ceiling is named with its largest parts, so whoever added to it sees where.
  const [problem] = dossierSizeProblems(run, [procedure("4.1.2")], 100);
  assert.match(problem!, /^het dossier van 4\.1\.2 is ongeveer \d+ tokens, meer dan de grens van 100 \(toolbox\/src\/lib\/dossier-size\.ts\); de grootste onderdelen in tokens: \w+ \d+/);
});

test("the size is what a judge reads with loep dossier: every part in the compact form", () => {
  const dossier = buildDossier(run, procedure("1.3.1"));
  const size = dossierSize(dossier);
  assert.equal(size.chars, size.parts.reduce((sum, part) => sum + part.chars, 0));
  assert.equal(size.tokens, Math.ceil(size.chars / CHARS_PER_TOKEN));
  assert.equal(size.parts.find((part) => part.name === "legend")!.chars, chunksOf(dossier.legend).join("\n").length);
  assert.ok(size.parts.some((part) => part.name === "siteStates"));
});

test("the legend names the states of a page once, and of its coverage only what is missing", () => {
  const dossier = buildDossier(run, procedure("2.1.1"));
  const legend = dossier.legend as Record<string, { url: string; files: string; pageType: string; states: unknown[]; coverage?: Record<string, boolean> }>;
  assert.equal(Object.keys(legend).length, PAGES, "every page keeps its label, address and folder");
  assert.deepEqual(legend.P01!.states.slice(0, 5), ["blocker-cookies", "blocker-cookies-dark", "blocker-cookies-narrow", "blocker-cookies-narrow-dark", "component-c1"]);
  assert.equal(legend.P01!.states.length, 4 + COMPONENTS + 1);
  assert.equal(legend.P01!.coverage, undefined, "everything was measured on P01");
  assert.deepEqual(legend.P05!.coverage, { tabWalkWithFocusNarrow: false });
  // The legend grows with the pages, not with pages times states.
  assert.ok(chunksOf(legend).join("\n").length / PAGES < 1_000, "under 1.000 characters a page");
});

test("a state names its folder, and how the files in it are called stands once", () => {
  const dossier = buildDossier(run, procedure("1.4.1"));
  const states = dossier.siteStates as States;
  assert.deepEqual(states.filesInEachState, FILE_KINDS);
  const rows = rowsOf(dossier);
  assert.equal(rows.length, 4 + COMPONENTS + 1);
  assert.ok(rows.every((row) => row.files === `site-states/${row.state}`));
  assert.deepEqual(rows[0]!.filesNotThere, ["contrastDark", "screenshotDark"], "a blocker has dark states of its own");
  assert.equal(states.components[0]!.filesNotThere, undefined);
  assert.ok(!JSON.stringify(states).includes("engineSummary"), "the counts over all criteria are in engines.json of the state");
  assert.ok(rows.every((row) => row.contrast === undefined), "the text contrast goes to the criteria about contrast");
  assert.ok(rowsOf(buildDossier(run, procedure("1.4.3"))).every((row) => row.contrast !== undefined));
  // Coverage of a state names what is missing, and is not there when nothing is.
  assert.deepEqual(states.components[1]!.coverage, { imageTextRecognised: false });
  assert.deepEqual([rows[0]!.coverage, states.components[0]!.coverage], [undefined, undefined]);
});

test("what the engines found in a state on the element they also found on the page stands once, when the dossier has the engines of the pages", () => {
  // With `engine` in the dossier, the footer of the page is not repeated in every state.
  const states = siteStatesOf(run, "4.1.2", { pageEnginesInDossier: true }) as States;
  const menu = states.components.find((row) => row.state === "component-c1")!;
  assert.deepEqual(menu.engineIssuesForThisCriterion!.map((issue) => issue.target), ["#menu > button"]);
  assert.equal(menu.engineIssuesAlsoOnThePage, 1);
  const other = states.components.find((row) => row.state === "component-c2")!;
  assert.deepEqual([other.engineIssuesForThisCriterion, other.engineIssuesAlsoOnThePage], [[], 1]);
  // Without it, the state is the only place the judge sees the footer: everything stays.
  const kept = rowsOf(buildDossier(run, procedure("4.1.2"))).find((row) => row.state === "component-c2")!;
  assert.deepEqual([kept.engineIssuesForThisCriterion!.map((issue) => issue.target), kept.engineIssuesAlsoOnThePage], [[FOOTER], undefined]);
  const withEngine = rowsOf(buildDossier(run, { ...procedure("4.1.2"), evidence: ["engine"] })).find((row) => row.state === "component-c2")!;
  assert.deepEqual([withEngine.engineIssuesForThisCriterion, withEngine.engineIssuesAlsoOnThePage], [[], 1], "the dossier of a procedure with engine leaves it out");
});

test("a finding of a state stays unless every element of it was found on the page, by place and HTML", () => {
  const node = (target: string, html = `<a href="#">${target}</a>`) => ({ target, html, message: `bij ${target}` });
  const result = (nodes: { target: string; html: string }[], nodeCount = nodes.length) => ({ engine: "axe-core", rule: "link-name", ruleUrl: "", outcome: "failed", criteria: ["4.1.2"], description: "Links must have discernible text", nodeCount, nodes });
  const key = (target: string, html = `<a href="#">${target}</a>`) => `axe-core|link-name|failed|${target}|${html}`;
  const onThePage = new Set([key("#a"), key("#b")]);
  const issues = (results: ReturnType<typeof result>[]) => stateEngineIssues(results, "4.1.2", onThePage);
  assert.deepEqual(issues([result([node("#a"), node("#b")])]), { rows: [], alsoOnThePage: 1 }, "all elements on the page");
  assert.equal(issues([result([node("#a", "<a href=\"/nieuw\">anders</a>")])]).rows.length, 1, "the same path with other HTML is another element");
  assert.equal(issues([result([node("#a"), node("#b")], 9)]).rows[0]!.nodes, 9, "a list cut short by the engine is not left out");
  // Some elements on the page: the row names how many are not, and the first of those.
  const [partial] = issues([result([node("#a"), node("#c"), node("#d")])]).rows;
  assert.deepEqual([partial!.nodes, partial!.target, partial!.message, partial!.nodesAlsoOnThePage], [2, "#c", "bij #c", 1]);
  assert.deepEqual(stateEngineIssues([result([node("#a")])], "4.1.2", null).rows.map((row) => row.target), ["#a"], "without the page nothing is left out");
});

test("a page result cut short by the engine says nothing about the elements it did not list", () => {
  const capped = { ...run, pages: run.pages.map((page) => ({ ...page, engines: { light: { results: [{ ...nameless(FOOTER), nodeCount: 30 }] }, dark: { results: [] } } })) } as unknown as RunData;
  const states = siteStatesOf(capped, "4.1.2", { pageEnginesInDossier: true }) as States;
  assert.deepEqual(states.components.find((row) => row.state === "component-c2")!.engineIssuesForThisCriterion!.map((issue) => issue.target), [FOOTER]);
});

test("a state captured on an address outside the sample keeps everything the engines found", () => {
  const elsewhere = { ...run, siteStates: { ...run.siteStates!, states: run.siteStates!.states.map((entry) => ({ ...entry, url: "https://site.test/elders/" })) } } as RunData;
  const menu = (siteStatesOf(elsewhere, "4.1.2", { pageEnginesInDossier: true }) as States).components.find((row) => row.state === "component-c1")!;
  assert.deepEqual(menu.engineIssuesForThisCriterion!.map((issue) => issue.target), [FOOTER, "#menu > button"]);
  assert.equal(menu.engineIssuesAlsoOnThePage, undefined);
});
