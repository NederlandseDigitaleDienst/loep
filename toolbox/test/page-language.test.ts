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
import { blockStrength, language, mainLanguageOf, sureLanguages, wholePageInOtherLanguage } from "../src/lib/extractors.ts";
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
type Blocks = { examined: boolean; rows: { text: string; words: number; verdict: string; declaredLang: string | null; detected: Record<string, string | null>; where: string; pages: string }[]; mainLanguage: Record<string, string | null> };

test("the English quote without lang on the news page of Lindewaard is a row for 3.1.2", async () => {
  const key = (JSON.parse(readFileSync(new URL("../fixtures/reference-lindewaard.json", import.meta.url), "utf8")) as { findings: { id: string; page: string; criterion: string }[] }).findings.find((defect) => defect.id === "3.1.2-engels")!;
  assert.equal(key.page, NEWS);
  const page = await measured(fixture.origins.defect, NEWS, "P1");
  const blocks = (language(runOf(page), "3.1.2") as { textBlocks: Blocks }).textBlocks;
  assert.equal(blocks.examined, true);
  assert.match(String(blocks.mainLanguage.P1), /^nl \(\d+%\)$/, "the page has no lang; its text is Dutch");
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

test("only blocks that point at another language are rows, the strongest first", () => {
  const dutch = piece("Een lange Nederlandse zin over de stalling", 20, null, "undeclared", "nl", "nl");
  const english = piece("A long English sentence about the bicycle parking", 9, null, "undeclared", "en", "en");
  assert.deepEqual(mainLanguageOf([dutch, english]), { language: "nl", share: 20 / 29 });
  assert.equal(blockStrength(dutch, "nl", null, null), 0);
  assert.equal(blockStrength(english, "nl", null, null), 2);
  assert.equal(blockStrength(piece("Een Nederlandse zin die als Engels staat", 8, "en", "mismatch", "nl", "nl"), "nl", "nl", null), 2);
  // One sure detector is enough on a long block, as long as no sure answer names the expected language.
  assert.equal(blockStrength(piece("x", 14, "nl", "cantTell", "en", null), "nl", "nl", null), 1);
  assert.equal(blockStrength(piece("x", 14, "nl", "cantTell", "en", "de"), "nl", "nl", null), 1);
  assert.equal(blockStrength(piece("x", 8, "nl", "cantTell", "en", null), "nl", "nl", null), 0, "too short for one detector alone");
  assert.equal(blockStrength(piece("x", 14, "nl", "cantTell", "nl", "af"), "nl", "nl", null), 0, "cld3 reading Dutch as Afrikaans is no row");
  assert.equal(blockStrength(piece("x", 14, "nl", "match", "nl", "nl"), "nl", "nl", null), 0);
});

test("Frisian that eld reads as Dutch is Frisian when cld3 is sure of it", () => {
  const frisian = piece("Wolkom op de webside fan de gemeente, hjir fine jo alle ynformaasje", 12, "nl", "cantTell", "nl", "fy");
  assert.deepEqual(sureLanguages(frisian), ["fy"]);
  assert.equal(blockStrength(frisian, "nl", "nl", null), 2);
  assert.equal(blockStrength({ ...frisian, declared: null, verdict: "cantTell" }, "nl", null, null), 2, "without lang too");
  assert.equal(blockStrength({ ...frisian, declared: "fy" }, "nl", "nl", null), 0, "with lang=fy it is in order");
});

test("a page is only wholly in another language from 80% of its words on; a Dutch page with a long English part keeps its rows", () => {
  const dutch = piece("Een lange Nederlandse zin over de stalling", 40, "nl", "match", "nl", "nl");
  const speech = piece("A long English speech that takes up more words than the Dutch text", 60, "nl", "mismatch", "en", "en");
  const main = mainLanguageOf([dutch, speech]);
  assert.equal(main!.language, "en");
  assert.equal(wholePageInOtherLanguage(main, "nl"), null, "60% English is a large foreign part, not a page in English");
  assert.equal(blockStrength(speech, main!.language, "nl", null), 2, "so the English speech is a row for 3.1.2");
  const english = mainLanguageOf([piece("x", 10, "nl", "match", "nl", "nl"), { ...speech, words: 90 }]);
  assert.equal(wholePageInOtherLanguage(english, "nl"), "en");
  assert.equal(blockStrength(speech, "en", "nl", "en"), 0, "a page wholly in English with lang=nl is a matter for 3.1.1");
  assert.equal(blockStrength(piece("Een Nederlandse zin die als Engels staat", 8, "en", "mismatch", "nl", "nl"), "en", "nl", "en"), 2, "a Dutch block with lang=en on it still is a row");
});

test("3.1.1 gets the pages whose text is in another language, not the rows of 3.1.2", () => {
  const english = { label: "P2", item: { url: "https://site.nl/en" }, dir: "pages/P2", facts: { lang: "nl", langParts: [], mainText: "" }, languages: { minWords: 5, textAlternatives: [], maxBlocks: 1000, textBlocks: [piece("A long English sentence about the bicycle parking", 50, "nl", "mismatch", "en", "en")] } } as unknown as PageData;
  const forLang = language(runOf(english), "3.1.1") as { textBlocks?: unknown; pagesInAnotherLanguage: { examined: boolean; rows: { page: string; mainLanguage: string; share: number; blocksFile: string }[] } };
  assert.equal(forLang.textBlocks, undefined);
  assert.deepEqual(forLang.pagesInAnotherLanguage.rows, [{ page: "P2", lang: "nl", mainLanguage: "en", share: 1, blocksFile: "pages/P2/probes/languages.json" }]);
  const forParts = language(runOf(english), "3.1.2") as { textBlocks: Blocks; pagesInAnotherLanguage: { rows: unknown[] } };
  assert.equal(forParts.textBlocks.rows.length, 0);
  assert.equal(forParts.pagesInAnotherLanguage.rows.length, 1);
  assert.equal((language(runOf(english), "3.3.7") as { textBlocks?: unknown; pagesInAnotherLanguage?: unknown }).pagesInAnotherLanguage, undefined, "other criteria get neither");
});

test("beyond 60 rows the dossier points at the file with every block", () => {
  const blocks = Array.from({ length: 65 }, (_, index) => piece(`English sentence number ${index} about the parking`, 7 + (index % 3), "nl", "mismatch", "en", "en"));
  const many = { label: "P1", item: { url: "https://site.nl/" }, dir: "pages/P1", facts: { lang: "nl", langParts: [], mainText: "" }, languages: { minWords: 5, textAlternatives: [], maxBlocks: 1000, textBlocks: [...blocks, piece("Nederlands", 2000, "nl", "match", "nl", "nl")] } } as unknown as PageData;
  const found = (language(runOf(many), "3.1.2") as { textBlocks: Blocks & { rowCount: number; rowsNote: string; blocksFiles: string[] } }).textBlocks;
  assert.equal(found.rowCount, 65);
  assert.equal(found.rows.length, 60);
  assert.match(found.rowsNote, /probes\/languages\.json/);
  assert.deepEqual(found.blocksFiles, ["pages/P1/probes/languages.json"]);
  assert.ok(found.rows.every((row, index) => index === 0 || found.rows[index - 1]!.words >= row.words), "the longest first");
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
