import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { installModel } from "../scripts/sweep-check.ts";
import { checkSite, exploreContext, partsBesideRepresentative } from "../src/commands/explore.ts";
import type { Inventory, InventoryPage } from "../src/commands/inventory.ts";
import { errorPageProblems, isErrorStatus, type SiteModel } from "../src/lib/sitemodel.ts";

// An error page and ordinary pages that share a template hash, as on the fixture site, where the
// page for a missing address uses the same tags as the login page, the products and the news (#947).
const SITE = "http://127.0.0.1:4710";
const PROBE = `${SITE}/deze-pagina-bestaat-niet-toegankelijkheidsonderzoek`;
const SHARED_TEMPLATE = "40a139ea3460";

function inventoryOf(model: SiteModel, counts: Record<string, Record<string, number>> = {}): Inventory {
  const pages: InventoryPage[] = model.pageTypes.flatMap((type) => type.pages).map((url, index) => ({
    url,
    slug: `p${index}`,
    status: url === PROBE ? 404 : 200,
    title: url === PROBE ? "Pagina niet gevonden" : `Pagina ${index}`,
    lang: "nl",
    templateHash: [PROBE, `${SITE}/inloggen.html`, `${SITE}/producten.html`, `${SITE}/vergunning.html`, `${SITE}/zoeken.html`, `${SITE}/nieuws/`, `${SITE}/mijn/`].includes(url) ? SHARED_TEMPLATE : `t${index}`,
    contentHash: `c${index}`,
    foundVia: ["start"],
    counts: counts[url] ?? {},
  }));
  return { baseUrl: `${SITE}/`, origin: SITE, sitemapUrls: 0, notFoundProbe: PROBE, notFoundProbes: [PROBE], pages, skipped: [], totals: {} };
}

/** The fixed model of the fixture, with six page types put under the error page, as the explorer did in the measurement of 0.45.0. */
function lumped(model: SiteModel): SiteModel {
  const moved = new Set(["inloggen", "nieuwsoverzicht", "producten", "vergunning", "zoeken", "mijn-overzicht"]);
  const target = model.pageTypes.find((type) => type.id === "niet-gevonden")!;
  const pages = [...target.pages, ...model.pageTypes.filter((type) => moved.has(type.id)).flatMap((type) => type.pages)];
  const rename = (ids: SiteModel["components"][number]["pageTypes"]): SiteModel["components"][number]["pageTypes"] => (Array.isArray(ids) ? [...new Set(ids.map((id) => (moved.has(id) ? "niet-gevonden" : id)))] : ids);
  return {
    ...model,
    pageTypes: model.pageTypes.filter((type) => !moved.has(type.id)).map((type) => (type.id === "niet-gevonden" ? { ...type, descriptionNl: "De pagina die verschijnt als een adres niet bestaat, met een zoekveld.", pages } : type)),
    components: model.components.map((component) => ({ ...component, pageTypes: rename(component.pageTypes) })),
    content: (model.content ?? []).map((entry) => ({ ...entry, pageTypes: rename(entry.pageTypes) as string[] })),
  };
}

test("check-site refuses the fixture model with ordinary pages lumped under the error page, and names them", async () => {
  const run = mkdtempSync(join(tmpdir(), "loep-947-"));
  try {
    installModel(run, "defect", { site: SITE, thirdParty: "http://127.0.0.1:4712" });
    const fixed = JSON.parse(readFileSync(join(run, "site.json"), "utf8")) as SiteModel;
    const found = inventoryOf(fixed);
    writeFileSync(join(run, "inventory.json"), JSON.stringify(found));
    const answers = Object.fromEntries(found.pages.map((page) => [page.url, { status: page.status, contentHash: page.contentHash, title: page.title }]));
    assert.deepEqual(errorPageProblems(fixed.pageTypes, { answers, notFoundProbes: [PROBE] }), [], "the fixed model keeps the error page apart");

    writeFileSync(join(run, "site.json"), JSON.stringify(lumped(fixed)));
    const checked = await checkSite(run);
    assert.equal(checked.ok, false);
    assert.deepEqual(checked.replays, [], "refused before any recipe is replayed");
    assert.deepEqual(checked.problems, [
      `Paginatype "niet-gevonden" zet foutpagina's en gewone pagina's bij elkaar. De foutpagina is ${PROBE}, de pagina die de site toont voor een adres dat niet bestaat, met status 404. Deze 6 pagina's gaven status 200: ${SITE}/inloggen.html, ${SITE}/nieuws/, ${SITE}/producten.html, ${SITE}/vergunning.html, ${SITE}/zoeken.html en ${SITE}/mijn/. Een foutpagina krijgt een eigen paginatype, want de veegronde meet van elk type maar een paar pagina's en de onderdelen op de andere pagina's worden dan niet gemeten. Deel de gewone pagina's in naar wat er op staat, en open er een paar voordat je ze indeelt: pagina's met dezelfde bouwstenen kunnen heel andere onderdelen hebben.`,
    ]);
  } finally {
    rmSync(run, { recursive: true, force: true });
  }
});

test("the proposal for the explorer never puts an error page with ordinary pages of the same template", () => {
  const fixed = JSON.parse(readFileSync(new URL("../fixtures/sweep/site.json", import.meta.url), "utf8").replaceAll("{origin}", SITE).replaceAll("{thirdParty}", "http://127.0.0.1:4712")) as SiteModel;
  const context = exploreContext(inventoryOf(fixed));
  const withProbe = context.proposedPageTypes.find((type) => type.pages.includes(PROBE))!;
  assert.deepEqual(withProbe.pages, [PROBE]);
  assert.equal(context.proposedPageTypes.find((type) => type.pages.includes(`${SITE}/producten.html`))!.pages.length, 6, "the ordinary pages of that template stay one proposal");
  assert.deepEqual(context.errorPages, [{ url: PROBE, status: 404, notFoundProbe: true }]);
});

test("an error status is 4xx or 5xx; a busy site or no answer says nothing", () => {
  assert.equal(isErrorStatus(200), false);
  assert.equal(isErrorStatus(301), false);
  assert.equal(isErrorStatus(404), true);
  assert.equal(isErrorStatus(500), true);
  assert.equal(isErrorStatus(429), null);
  assert.equal(isErrorStatus(503), null);
  assert.equal(isErrorStatus(502), null, "also the answer of the proxy of loep when it got none");
  assert.equal(isErrorStatus(504), null);
  assert.equal(isErrorStatus(599), null, "a refusal of loep itself");
  assert.equal(isErrorStatus(null), null);
});

test("the message names the pages on both sides, and only refuses what mixes or misnames", () => {
  const type = (id: string, pages: string[], descriptionNl = `Type ${id}.`) => ({ id, descriptionNl, pages });
  const status = (code: number | null, contentHash?: string) => ({ status: code, ...(contentHash ? { contentHash } : {}) });
  const answers = { "https://a.nl/": status(200, "s"), "https://a.nl/a": status(200, "a"), "https://a.nl/b": status(403, "b"), "https://a.nl/c": status(429), "https://a.nl/d": status(null), "https://a.nl/x": status(404, "fout"), "https://a.nl/404.html": status(200, "fout"), "https://a.nl/soft": status(200, "zacht") };
  const context = { answers, notFoundProbes: ["https://a.nl/x"] };
  assert.deepEqual(errorPageProblems([type("gewoon", ["https://a.nl/", "https://a.nl/a", "https://a.nl/c", "https://a.nl/d"])], context), [], "429 and no answer are no error page");
  assert.deepEqual(errorPageProblems([type("fout", ["https://a.nl/x", "https://a.nl/b", "https://a.nl/404.html"], "Pagina niet gevonden.")], context), [], "error pages together are fine, also the same error page at an address that answers 200");
  const titled = { answers: { ...answers, "https://a.nl/x": { status: 404, contentHash: "fout", title: "Oeps, verkeerde afslag" }, "https://a.nl/oeps": { status: 200, contentHash: "anders", title: "Oeps, verkeerde afslag" } }, notFoundProbes: ["https://a.nl/x"] };
  assert.deepEqual(errorPageProblems([type("fout", ["https://a.nl/x", "https://a.nl/oeps"])], titled), [], "a page with the title of the error page is that page at another address");
  assert.deepEqual(errorPageProblems([type("geweigerd", ["https://a.nl/", "https://a.nl/b"])], context), [
    `Paginatype "geweigerd" zet foutpagina's en gewone pagina's bij elkaar. De foutpagina is https://a.nl/b met status 403. De pagina https://a.nl/ gaf status 200. Een foutpagina krijgt een eigen paginatype, want de veegronde meet van elk type maar een paar pagina's en de onderdelen op de andere pagina's worden dan niet gemeten. Deel de gewone pagina's in naar wat er op staat, en open er een paar voordat je ze indeelt: pagina's met dezelfde bouwstenen kunnen heel andere onderdelen hebben.`,
  ]);
  const soft = { answers: { ...answers, "https://a.nl/x": status(200, "zacht") }, notFoundProbes: ["https://a.nl/x"] };
  assert.deepEqual(errorPageProblems([type("foutpagina", ["https://a.nl/x", "https://a.nl/soft"], "Foutpagina: de pagina bestaat niet.")], soft), [], "a site that answers a missing address with 200: the explorer decides what is an error page");
  assert.deepEqual(errorPageProblems([type("niet-gevonden", ["https://a.nl/a", "https://a.nl/"], "Wat je ziet als een pagina niet bestaat.")], context), [
    `Paginatype "niet-gevonden" is volgens zijn naam of beschrijving een foutpagina, maar het heeft geen pagina met een foutstatus en niet de pagina voor een adres dat niet bestaat (in deze run https://a.nl/x). Deze 2 pagina's gaven status 200: https://a.nl/a en https://a.nl/. Deel deze pagina's in naar wat er op staat, of beschrijf het type zoals de pagina's werkelijk zijn. Toont een van deze pagina's echt de foutpagina van de site, zet haar dan in het paginatype van de pagina voor een adres dat niet bestaat.`,
  ]);
  // A soft error page elsewhere on the site, with a title of its own: in a type of its own it is not misnamed,
  // and in the type of the probe its title differs, so it could otherwise go nowhere.
  const elsewhere = { answers: { ...answers, "https://a.nl/x": { status: 404, title: "404" }, "https://a.nl/zacht": { status: 200, title: "Pagina niet gevonden | Site" }, "https://a.nl/zacht2": { status: 200, title: "404" } }, notFoundProbes: ["https://a.nl/x"] };
  assert.deepEqual(errorPageProblems([type("zachte-foutpagina", ["https://a.nl/zacht", "https://a.nl/zacht2"], "Foutpagina die gewoon status 200 geeft.")], elsewhere), [], "pages that show an error page by their title");
  assert.equal(errorPageProblems([type("zachte-foutpagina", ["https://a.nl/zacht", "https://a.nl/a"], "Foutpagina die gewoon status 200 geeft.")], elsewhere).length, 1, "an ordinary page beside it is still named");
  assert.match(errorPageProblems([type("zachte-foutpagina", ["https://a.nl/zacht", "https://a.nl/a"], "Foutpagina die gewoon status 200 geeft.")], elsewhere)[0]!, /De pagina https:\/\/a\.nl\/a gaf status 200\. Deel/);
  for (const descriptionNl of ["Foutpagina 404.", "Page not found."]) assert.equal(errorPageProblems([type("x", ["https://a.nl/a"], descriptionNl)], context).length, 1, descriptionNl);
  for (const descriptionNl of ["Zoekresultaten; zonder treffers staat er niets gevonden.", "Formulier met een foutmelding bij een leeg veld."]) assert.deepEqual(errorPageProblems([type("x", ["https://a.nl/a"], descriptionNl)], context), [], descriptionNl);
  assert.deepEqual(errorPageProblems([type("gewoon", ["https://a.nl/", "https://a.nl/x"])], {}), [], "without answers nothing is checked");

  const many = Object.fromEntries(Array.from({ length: 25 }, (_, index) => [`https://a.nl/n${index}`, status(200, `n${index}`)]));
  const long = errorPageProblems([type("lang", ["https://a.nl/x", ...Object.keys(many)])], { answers: { ...answers, ...many }, notFoundProbes: ["https://a.nl/x"] })[0]!;
  assert.match(long, /De foutpagina is https:\/\/a\.nl\/x, de pagina die de site toont voor een adres dat niet bestaat, met status 404\. Deze 25 pagina's gaven status 200: https:\/\/a\.nl\/n0, .*https:\/\/a\.nl\/n19 en nog 5 andere \(zie inventory\.json\)\./);
  const mixed = errorPageProblems([type("door", ["https://a.nl/b", "https://a.nl/a", "https://a.nl/z"])], { answers: { ...answers, "https://a.nl/z": status(302, "z") } })[0]!;
  assert.match(mixed, /Deze 2 pagina's gaven geen foutstatus: https:\/\/a\.nl\/a \(status 200\) en https:\/\/a\.nl\/z \(status 302\)\./);
});

test("check-site gives a hint for pages of a type with something to operate that the representative lacks", () => {
  const fixed = JSON.parse(readFileSync(new URL("../fixtures/sweep/site.json", import.meta.url), "utf8").replaceAll("{origin}", SITE).replaceAll("{thirdParty}", "http://127.0.0.1:4712")) as SiteModel;
  const model = lumped(fixed);
  const found = inventoryOf(fixed, { [PROBE]: { forms: 3 }, [`${SITE}/inloggen.html`]: { forms: 3, passwordFields: 1 }, [`${SITE}/producten.html`]: { forms: 2, dialogs: 1 } });
  assert.deepEqual(partsBesideRepresentative(model, found), [
    `Op pagina's van paginatype "niet-gevonden" telde de inventaris wat de representatieve pagina ${PROBE} niet heeft: een wachtwoordveld op ${SITE}/inloggen.html en een dialoogvenster op ${SITE}/producten.html. De controle telt alleen op de representatieve pagina. Kijk of daar een onderdeel staat dat het model mist, en geef zo'n pagina een eigen paginatype als ze anders is.`,
  ]);
  assert.deepEqual(partsBesideRepresentative(fixed, found), [], "a type of one page has nothing beside its representative");
});
