import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { PNG } from "pngjs";
import { buildSheets, QUESTIONS, reviewedAs, sheetText } from "../src/commands/gate.ts";
import type { CapturedState } from "../src/commands/modelsweep.ts";
import type { OperableGroup } from "../src/lib/operables.ts";
import type { RunData } from "../src/lib/rundata.ts";
import type { SiteModel } from "../src/lib/sitemodel.ts";
import { tempDir } from "./temp-dir.ts";

/**
 * A process is captured on one page, but its recipe can operate a control on another page type.
 * On the test site the search on the error page ends on the results page: the sheet of the error
 * page has to say that the search form there is known, or the review reports it as missing.
 */
const ORIGIN = "http://127.0.0.1:4799";
const NOT_FOUND = `${ORIGIN}/deze-pagina-bestaat-niet-toegankelijkheidsonderzoek`;
const fixtureModel = (): SiteModel => JSON.parse(readFileSync(join(import.meta.dirname, "..", "fixtures", "sweep", "site.json"), "utf8").replaceAll("{origin}", ORIGIN).replaceAll("{thirdParty}", "http://127.0.0.1:4798")) as SiteModel;

const member = (path: string, name: string, kind = "field") => ({ path, structural: `html > body > ${path.replaceAll("#", "")}`, kind, name });
const ERROR_SEARCH: OperableGroup = { key: "form #hoofddeel > form", kind: "search", path: "#hoofddeel > form", region: "main", inMain: true, text: "Zoekwoord, Zoeken", members: [member("#zoekterm-leeg", "Zoekwoord"), member("#hoofddeel > form > button", "Zoeken", "button")] };
const HEADER_SEARCH: OperableGroup = { key: "form header > form", kind: "search", path: "header > form", region: "header", inMain: false, text: "Zoek op de site, Zoeken", members: [member("#zoek", "Zoek op de site"), member("header > form > button", "Zoeken", "button")] };

test("the sheet names a process on every page type where its recipe operates a counted control, with the names of those controls", async () => {
  const model = fixtureModel();
  // As the explorer of the test site wrote them: the search on the error page and the search in the header both end on the results page.
  model.processes = [
    { id: "zoeken-foutpagina", descriptionNl: "Zoeken vanaf de foutpagina", recipe: "process-zoeken-fout", postcondition: { kind: "url-contains", text: "q=" } },
    { id: "zoeken-kop", descriptionNl: "Zoeken met het veld in de kop", recipe: "process-zoeken-kop", postcondition: { kind: "url-contains", text: "q=" } },
  ];
  model.components = model.components.filter((component) => component.id !== "formulieren");
  const typeInto = (path: string) => ({ command: "type", args: ["station"], options: {}, target: [path] });
  const recipes = {
    "process-zoeken-fout": { start: { url: NOT_FOUND }, steps: [typeInto("#zoekterm-leeg"), { command: "click", args: [], options: {}, target: ["#hoofddeel > form > button > span"] }] },
    "process-zoeken-kop": { start: { url: `${ORIGIN}/afval.html` }, steps: [typeInto("#zoek")] },
  };
  const dir = tempDir("loep-sheet-coverage-");
  try {
    const png = new PNG({ width: 20, height: 20 });
    png.data.fill(200);
    const picture = (path: string): string => {
      mkdirSync(join(dir, path, ".."), { recursive: true });
      writeFileSync(join(dir, path), PNG.sync.write(png));
      return path;
    };
    const page = (label: string, typeId: string, operables: OperableGroup[]) => {
      picture(`pages/${label}/screenshot-light.png`);
      return { label, item: { url: model.pageTypes.find((type) => type.id === typeId)!.representative, kind: "page" }, dir: `pages/${label}`, facts: { iframes: [] }, operables };
    };
    const pages = [page("P01", "niet-gevonden", [ERROR_SEARCH, HEADER_SEARCH]), page("P02", "zoeken", [HEADER_SEARCH]), page("P03", "afval", [HEADER_SEARCH])];
    const state = (modelId: string): CapturedState => ({ id: `process-${modelId}`, kind: "process", modelId, pageTypes: ["zoeken"], url: `${ORIGIN}/zoeken.html`, viewport: { width: 1280, height: 800 }, reached: true, reasonNl: null, stillReachedAfterMeasuring: true, dir: null, files: { screenshot: picture(`site-states/${modelId}/screenshot.png`) }, engineSummary: null, contrast: null, largestOverlayShare: null });
    const run = { pages, siteModel: model, recipes, siteStates: { states: [state("zoeken-foutpagina"), state("zoeken-kop")] }, states: null } as unknown as RunData;
    const sheets = await buildSheets(run, dir, dir);
    const errorPage = sheets.find((sheet) => sheet.pageType === "niet-gevonden")!;
    const results = sheets.find((sheet) => sheet.pageType === "zoeken")!;
    const waste = sheets.find((sheet) => sheet.pageType === "afval")!;

    // The error page: the process that searches there is named, with what it operates; the click on the span in the button counts for the button.
    assert.deepEqual(errorPage.processesNl, ['zoeken-foutpagina (proces, bedient hier "Zoekwoord", "Zoeken"; het vak staat op het blad van paginatype zoeken)']);
    assert.deepEqual(errorPage.everywhereNl, ['zoeken-kop (proces, bedient hier "Zoek op de site"; het vak staat op het blad van paginatype zoeken)']);
    assert.deepEqual(errorPage.controlsNl, ['een zoekformulier "Zoekwoord, Zoeken", gedekt door zoeken-foutpagina', 'een zoekformulier "Zoek op de site, Zoeken" (buiten de inhoud), gedekt door zoeken-kop']);
    const text = sheetText(errorPage, dir);
    assert.match(text, /Processen van dit paginatype volgens het sitemodel \(formulieren en stappen die het sitemodel al kent\): zoeken-foutpagina \(proces, bedient hier "Zoekwoord", "Zoeken"/);
    assert.match(text, /Geteld door de code op deze pagina en gedekt door het sitemodel, dus bekend: een zoekformulier "Zoekwoord, Zoeken", gedekt door zoeken-foutpagina;/);

    // Where the state was captured the process keeps its line with its description; the header search is named on every sheet that shows the header.
    assert.deepEqual(results.processesNl, ["zoeken-foutpagina: Zoeken vanaf de foutpagina", 'zoeken-kop: Zoeken met het veld in de kop; bedient hier "Zoek op de site"']);
    assert.deepEqual(waste.everywhereNl, ['zoeken-kop (proces, bedient hier "Zoek op de site"; het vak staat op het blad van paginatype zoeken)']);

    // What the sheet says counts for its review, and the reviewer is told that a control the code found covered is not missing.
    assert.notEqual(reviewedAs({ ...errorPage, controlsNl: [] }), reviewedAs(errorPage));
    assert.equal(reviewedAs({ ...errorPage, controlsNl: [] }), reviewedAs({ ...errorPage, controlsNl: undefined }));
    assert.match(QUESTIONS.find((question) => question.id === "missing")!.questionNl, /Wat in de regel 'Geteld door de code' staat, of wat een onderdeel of proces volgens 'bedient hier' bedient, telt ook niet\./);
    const task = readFileSync(join(import.meta.dirname, "..", "..", "templates", "poort.md"), "utf8");
    assert.match(task, /De zoekterm van deze run is `\{\{searchTerm\}\}`/);
    assert.match(task, /"Geteld door de code"/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
