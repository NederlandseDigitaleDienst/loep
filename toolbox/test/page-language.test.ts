import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser } from "playwright";
import { startFixture, type FixtureServer } from "../fixtures/serve.ts";
import { call } from "../src/browser/call.ts";
import { INPAGE_PATH, launchBrowser, loadPage, newContext } from "../src/browser/session.ts";
import { languagesOf, type LanguagePieceFound, type LanguagesFound } from "../src/instruments/languages.ts";
import { blockSaysSomething, language, mainLanguageOf } from "../src/lib/extractors.ts";
import type { PageData, RunData } from "../src/lib/rundata.ts";

/**
 * The blocks of visible text on a page are measured on their language too, not only in the
 * states of the site model (WCAG 3.1.2), and only the blocks that say something reach the dossier.
 */

const NEWS = "/nieuws/nieuwe-fietsenstalling.html";
const QUOTE = /^"This bicycle parking is a great example/;

let fixture: FixtureServer;
let browser: Browser;
let scratch: string;

before(async () => {
  scratch = mkdtempSync(join(tmpdir(), "loep-page-language-"));
  fixture = await startFixture({ ports: { defect: 0, clean: 0, thirdParty: 0 }, logFile: join(scratch, "fixture.log") });
  browser = await launchBrowser();
});

after(async () => {
  await browser.close();
  await fixture.close();
  rmSync(scratch, { recursive: true, force: true });
});

/** What collect records for one page of a fixture site, as the language extractor reads it. */
async function measured(origin: string, path: string, label: string): Promise<PageData> {
  const context = await newContext(browser);
  await context.addInitScript({ path: INPAGE_PATH });
  const page = await context.newPage();
  await loadPage(page, `${origin}${path}`);
  const languages = await languagesOf(page, { blocks: "page" });
  const lang = await page.evaluate(() => document.documentElement.getAttribute("lang"));
  const mainText = await call<string>(page, "bodyText");
  await context.close();
  return { label, item: { url: `${origin}${path}`, kind: "structured", status: 200, slug: label, templateHash: label, reason: "" }, dir: `pages/${label}`, facts: { lang, langParts: [], mainText }, languages } as unknown as PageData;
}
const runOf = (...pages: PageData[]): RunData => ({ pages, states: null, siteModel: null, dir: "", inventory: { totals: {} }, sample: { items: [] } }) as unknown as RunData;
type Blocks = { examined: boolean; rows: { text: string; verdict: string; declaredLang: string | null; detected: Record<string, string | null>; where: string; pages: string }[]; mainLanguage: Record<string, string | null> };

test("the English quote without lang on the news page of Lindewaard is a row for 3.1.2", async () => {
  const key = (JSON.parse(readFileSync(new URL("../fixtures/reference-lindewaard.json", import.meta.url), "utf8")) as { findings: { id: string; page: string; criterion: string }[] }).findings.find((defect) => defect.id === "3.1.2-engels")!;
  assert.equal(key.page, NEWS);
  const page = await measured(fixture.origins.defect, NEWS, "P1");
  const blocks = (language(runOf(page), "3.1.2") as { textBlocks: Blocks }).textBlocks;
  assert.equal(blocks.examined, true);
  assert.equal(blocks.mainLanguage.P1, "nl", "the page has no lang; its text is Dutch");
  const quote = blocks.rows.find((row) => QUOTE.test(row.text));
  assert.ok(quote, JSON.stringify(blocks.rows));
  assert.equal(quote.verdict, "undeclared");
  assert.equal(quote.declaredLang, null);
  assert.deepEqual(Object.values(quote.detected), ["en", "en"]);
  assert.match(quote.where, /blockquote/);
  assert.equal(quote.pages, "P1");
  assert.ok(blocks.rows.every((row) => Object.values(row.detected).some((found) => found !== "nl")), "a Dutch block on a page without lang is no row");
});

test("the same quote with lang=en on the news page of Berkenveen gives no row", async () => {
  const page = await measured(fixture.origins.clean, NEWS, "P1");
  const found = page.languages!.textBlocks!.find((piece) => QUOTE.test(piece.text));
  assert.ok(found, "the quote is measured");
  assert.equal(found.verdict, "match");
  const blocks = (language(runOf(page), "3.1.2") as { textBlocks: Blocks }).textBlocks;
  assert.equal(blocks.examined, true);
  assert.equal(blocks.rows.find((row) => QUOTE.test(row.text)), undefined, JSON.stringify(blocks.rows));
});

test("on a page short blocks are left out of the measurement, so a long page still reaches its deep paragraphs", async () => {
  const page = await measured(fixture.origins.defect, NEWS, "P1");
  const found = page.languages as LanguagesFound;
  assert.ok(found.textBlocks!.every((piece) => piece.words >= found.minWords));
  assert.equal(found.maxBlocks, 1000);
});

const piece = (text: string, words: number, declared: string | null, verdict: LanguagePieceFound["verdict"], eld: string | null, cld3: string | null): LanguagePieceFound => ({ kind: "tekst", text, words, declared, tag: "p", region: "main", path: ["p"], verdict, detected: { eld, cld3 } });

test("only blocks that point at another language are rows, and a page wholly in another language is a matter for 3.1.1", () => {
  const dutch = piece("Een lange Nederlandse zin over de stalling", 20, null, "undeclared", "nl", "nl");
  const english = piece("A long English sentence about the bicycle parking", 9, null, "undeclared", "en", "en");
  assert.equal(mainLanguageOf([dutch, english]), "nl");
  assert.equal(blockSaysSomething(dutch, "nl", null), false);
  assert.equal(blockSaysSomething(english, "nl", null), true);
  // A page with lang=nl whose text is English: its English blocks are no rows here, a Dutch block with lang=en is.
  const wholePage = piece("All of this page is written in English", 9, "nl", "mismatch", "en", "en");
  assert.equal(blockSaysSomething(wholePage, "en", "nl"), false);
  assert.equal(blockSaysSomething(wholePage, "nl", "nl"), true);
  assert.equal(blockSaysSomething(piece("Een Nederlandse zin die als Engels staat", 8, "en", "mismatch", "nl", "nl"), "nl", "nl"), true);
  // Detectors that disagree: only a long block that neither reads in the expected language.
  assert.equal(blockSaysSomething(piece("x", 14, "nl", "cantTell", "nl", "af"), "nl", "nl"), false, "cld3 reading Dutch as Afrikaans is no row");
  assert.equal(blockSaysSomething(piece("x", 14, "nl", "cantTell", "en", "de"), "nl", "nl"), true);
  assert.equal(blockSaysSomething(piece("x", 8, "nl", "cantTell", "en", "de"), "nl", "nl"), false, "too short to be sure");
  assert.equal(blockSaysSomething(piece("x", 14, "nl", "match", "nl", "nl"), "nl", "nl"), false);
});

test("a run from before the measurement says the blocks were not examined, and a state does not repeat a block of a page", () => {
  const old = { label: "P1", item: { url: "https://site.nl/" }, dir: "pages/P1", facts: { lang: "nl", langParts: [], mainText: "" }, languages: { minWords: 5, textAlternatives: [] } } as unknown as PageData;
  assert.equal(((language(runOf(old), "3.1.2") as { textBlocks: Blocks }).textBlocks).examined, false);
  const english = piece("A long English sentence about the bicycle parking", 9, "nl", "mismatch", "en", "en");
  const onPage = { ...old, languages: { minWords: 5, textAlternatives: [], textBlocks: [english, piece("Een lange Nederlandse zin over de stalling bij het station", 30, "nl", "match", "nl", "nl")], maxBlocks: 1000 } } as unknown as PageData;
  const state = { id: "component-menu", reached: true, files: { text: "site-states/component-menu/text.txt" } };
  const run = { ...runOf(onPage), siteModel: {}, siteStates: { states: [state] }, stateEvidence: { "component-menu": { languages: { minWords: 5, textAlternatives: [], textBlocks: [english] } } } } as unknown as RunData;
  const result = language(run, "3.1.2") as { textBlocks: Blocks; states: { rows: { newPieces: number }[] } };
  assert.equal(result.textBlocks.rows.length, 1, "the block is a row on the page");
  assert.equal(result.states.rows[0]!.newPieces, 0, "and not again in the state");
});
