import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright";
import { startFixture, type FixtureServer } from "../fixtures/serve.ts";
import { INPAGE_PATH, launchBrowser, loadPage, newContext } from "../src/browser/session.ts";
import { collectFacts, collectNamed } from "../src/instruments/facts.ts";
import { forms } from "../src/lib/extractors.ts";
import type { Facts, PageData, RunData } from "../src/lib/rundata.ts";
import { sweepCandidates } from "../src/lib/sweep-candidates.ts";
import { tempDir } from "./temp-dir.ts";

/**
 * Radio buttons without a group with a name (1.3.1), from the page to the candidate of the judge. On the test site a
 * walk and a judge both missed them once, and nothing in the code asked for an answer.
 */

let fixture: FixtureServer;
let dir: string;
let browser: Browser;

before(async () => {
  dir = tempDir("loep-radio-groups-");
  fixture = await startFixture({ ports: { defect: 0, clean: 0, thirdParty: 0 }, logFile: join(dir, "server.log") });
  browser = await launchBrowser();
});

after(async () => {
  await browser.close();
  await fixture.close();
  rmSync(dir, { recursive: true, force: true });
});

async function open(url: string): Promise<Page> {
  const context = await newContext(browser, { writes: null });
  await context.addInitScript({ path: INPAGE_PATH });
  // As after the sweep dismissed the cookie notice: behind it the page is inert and the tree is empty.
  await context.addInitScript(() => localStorage.setItem("cookiekeuze", "nee"));
  const page = await context.newPage();
  await loadPage(page, url);
  return page;
}

const runOf = (facts: Facts): RunData =>
  ({ pages: [{ label: "P01", dir: "pages/p1", item: { url: facts.url }, tabwalk: { stops: [] }, facts } as unknown as PageData], inventory: { totals: {} }, states: null, siteModel: null, siteStates: null }) as unknown as RunData;

async function runOn(page: Page): Promise<RunData> {
  const facts = (await collectFacts(page)) as unknown as Facts;
  await page.context().close();
  return runOf(facts);
}

/** The candidates for this markup, on a page of the test site emptied for it. `script` runs after the markup is in place. */
async function candidatesOf(html: string, script: () => void = () => {}): Promise<string[]> {
  const page = await open(`${fixture.origins.clean}/contact.html`);
  await page.evaluate((markup) => void (document.body.innerHTML = markup), html);
  await page.evaluate(script);
  return sweepCandidates(await runOn(page)).map((candidate) => candidate.where);
}

const options = (name: string | null, labels = ["Ja", "Nee"]): string => labels.map((label) => `<label><input type="radio"${name ? ` name="${name}"` : ""}> ${label}</label>`).join(" ");

test("the contact form of Lindewaard gives one candidate, that of Berkenveen none", async () => {
  const defect = await runOn(await open(`${fixture.origins.defect}/contact.html`));
  const found = sweepCandidates(defect);
  assert.deepEqual(found.map((candidate) => [candidate.id, candidate.criterion]), [["S-G01", "1.3.1"], ["S-D01", "4.1.2"]], "the choice without a group, and the link to the top that has no address");
  assert.match(found[0]!.where, /^3 keuzerondjes \("Vraag", "Melding", "Klacht"\)/);
  const clean = await runOn(await open(`${fixture.origins.clean}/contact.html`));
  assert.deepEqual(sweepCandidates(clean), []);
  const choice = (run: RunData) => (forms(run, "1.3.1") as { fields: { type: string; choice?: { options: number; group: { role: string; name: string } | null } }[] }).fields.filter((field) => field.type === "radio").map((field) => field.choice);
  assert.deepEqual(choice(defect), Array.from({ length: 3 }, () => ({ options: 3, group: null })));
  assert.deepEqual(choice(clean).map((row) => [row?.options, row?.group?.role, row?.group?.name]), Array.from({ length: 3 }, () => [3, "group", "Waar gaat uw bericht over?"]));
});

test("a legend, aria-labelledby or aria-label names the group; a group without a name does not", async () => {
  for (const [open, close] of [
    ["<fieldset><legend>Akkoord?</legend>", "</fieldset>"],
    ['<p id="v">Akkoord?</p><div role="radiogroup" aria-labelledby="v">', "</div>"],
    ['<div role="group" aria-label="Akkoord?">', "</div>"],
    ['<div role="radiogroup group" aria-label="Akkoord?">', "</div>"],
  ]) assert.deepEqual(await candidatesOf(`<form>${open}${options("a")}${close}</form>`), [], open);
  for (const [open, close] of [["<fieldset>", "</fieldset>"], ['<div role="radiogroup">', "</div>"], ['<fieldset role="presentation"><legend>Akkoord?</legend>', "</fieldset>"]]) assert.equal((await candidatesOf(`<form>${open}${options("a")}${close}</form>`)).length, 1, open);
});

test("the same name in two forms is two choices, a single radio button and checkboxes are none", async () => {
  assert.match((await candidatesOf(`<form id="een">${options("a")}</form><form id="twee">${options("a")}</form>`))[0]!, /en op 1 andere plek /);
  assert.equal((await candidatesOf(`<form><fieldset><legend>Uw gegevens</legend>${options("a")}${options("b", ["Man", "Vrouw"])}</fieldset></form>`)).length, 2);
  assert.deepEqual(await candidatesOf(`<form>${options("a", ["Ja"])}${options("b", ["Nee"])}<label><input type="checkbox" name="c"> Een</label><label><input type="checkbox" name="c"> Twee</label></form>`), []);
});

test("radio buttons without a name attribute and with role=radio go by the part of the page that holds them", async () => {
  const own = (label: string): string => `<div role="radio" tabindex="0" aria-checked="false">${label}</div>`;
  assert.match((await candidatesOf(`<div id="een"><p>Akkoord?</p>${options(null)}</div><div id="twee"><p>Tevreden?</p>${own("Ja")}${own("Nee")}</div>`))[0]!, /en op 1 andere plek /);
  assert.deepEqual(await candidatesOf(`<div role="radiogroup" aria-label="Tevreden?"><div>${own("Ja")}</div><div>${own("Nee")}</div></div>`), []);
});

test("a group is found across shadow roots, and an input inside role=radio is not a second choice", async () => {
  const markup = (group: string): string => `<form><div role="radiogroup" ${group}><x-keuze data-label="Ja"></x-keuze><x-keuze data-label="Nee"></x-keuze></div></form>`;
  const native = (): void => {
    for (const host of document.querySelectorAll<HTMLElement>("x-keuze")) host.attachShadow({ mode: "open" }).innerHTML = `<label><input type="radio" name="a"> ${host.dataset.label}</label>`;
  };
  const withRole = (): void => {
    for (const host of document.querySelectorAll<HTMLElement>("x-keuze")) {
      host.setAttribute("role", "radio");
      host.attachShadow({ mode: "open" }).innerHTML = `<label><input type="radio" name="a"> ${host.dataset.label}</label>`;
    }
  };
  for (const script of [native, withRole]) {
    assert.deepEqual(await candidatesOf(markup('aria-label="Akkoord?"'), script), []);
    assert.equal((await candidatesOf(markup(""), script)).length, 1);
  }
});

test("behind an open dialog the name of a group is unknown, and the candidate says so", async () => {
  const page = await open(`${fixture.origins.clean}/contact.html`);
  await page.evaluate((markup) => {
    document.body.innerHTML = markup;
    document.querySelector("dialog")!.showModal();
  }, `<form><fieldset><legend>Akkoord?</legend>${options("a")}</fieldset></form><dialog><button>Sluiten</button></dialog>`);
  assert.deepEqual(sweepCandidates(await runOn(page)).map((candidate) => candidate.support), ["afgeleid"]);
});

test("the same choice on two pages is one row of the dossier, also when its group stands elsewhere", async () => {
  const factsOf = async (before: string): Promise<Facts> => {
    const page = await open(`${fixture.origins.clean}/contact.html`);
    await page.evaluate((markup) => void (document.body.innerHTML = markup), `${before}<form><fieldset><legend>Akkoord?</legend>${options("a")}</fieldset></form>`);
    return (await runOn(page)).pages[0]!.facts;
  };
  const run = runOf(await factsOf(""));
  run.pages.push({ ...run.pages[0]!, label: "P02", facts: await factsOf("<form></form>") });
  assert.equal((forms(run, "1.3.1") as { fields: unknown[] }).fields.length, 2);
});

test("the narrow window records no groups: they are the same at every width", async () => {
  const page = await open(`${fixture.origins.defect}/contact.html`);
  assert.ok((await collectNamed(page)).controls.every((control) => control.choice === undefined));
  await page.context().close();
});
