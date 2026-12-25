/**
 * Lays the readings of NVDA next to the simulated reader and the accessibility tree (validatie/nvda/README.md).
 *
 *   node scripts/nvda-compare.ts --references <references.json> --out <uitkomst.md> <round.json>...
 *
 * Per case and site: whether each source gives the fact of scripts/nvda-cases.ts, in every round, next to what the key
 * leads one to expect, with the words that decided it. And how alike the rounds are: per page the lines that every round
 * has the same, per case whether the words were the same and whether the answer was.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { CASES, type Case, type Site } from "./nvda-cases.ts";
import type { References, Round } from "./nvda-read.ts";

export type Answer = "ja" | "nee" | "mislukt" | "kan niet";

const JOIN = " | ";
const answer = (pattern: RegExp, text: string): Answer => (pattern.test(text) ? "ja" : "nee");

/** The lines around the first that matches; null when no line does. */
export function around(lines: string[], { at, before = 0, after = 0 }: NonNullable<Case["read"]>): string | null {
  const index = lines.findIndex((line) => at.test(line));
  return index < 0 ? null : lines.slice(Math.max(0, index - before), index + after + 1).join(JOIN);
}

/** What NVDA said for a case in one round, and whether that holds the fact. */
export function heardIn(round: Round, item: Case, site: Site): { answer: Answer; words: string } {
  if (item.read) {
    const page = round.pages.find((entry) => entry.path === item.path && entry.site === site);
    if (!page || page.failed || !page.ended) return { answer: "mislukt", words: page?.failed ?? "pagina niet tot het eind gelezen" };
    // A place that is never said is an answer too: whoever listens does not get the fact.
    const words = around(page.lines, item.read) ?? "(niet voorgelezen)";
    return { answer: answer(item.fact.nvda!, words), words };
  }
  const reading = round.cases.find((entry) => entry.id === item.id && entry.site === site);
  if (!reading || reading.failed) return { answer: "mislukt", words: reading?.failed ?? "niet gedaan" };
  const words = reading.said.join(JOIN);
  return { answer: answer(item.fact.nvda!, words), words };
}

function referenceOf(references: References, item: Case, site: Site): { simulated: Answer; simulatedWords: string; tree: Answer } {
  const page = references.pages.find((entry) => entry.path === item.path && entry.site === site);
  const tree = item.fact.tree && page ? answer(item.fact.tree, page.tree.join("\n")) : "kan niet";
  if (!item.fact.simulated) return { simulated: "kan niet", simulatedWords: "", tree };
  if (item.act?.page) {
    const reading = references.cases.find((entry) => entry.id === item.id && entry.site === site);
    if (!reading) return { simulated: "mislukt", simulatedWords: "", tree };
    // What was hidden and shows now: that reader says itself that it does not know.
    if (reading.spoken.length === 0 && reading.revealed.some((line) => item.fact.simulated!.test(line))) return { simulated: "kan niet", simulatedWords: `werd zichtbaar: ${reading.revealed.join(JOIN)}`, tree };
    const words = reading.spoken.join(JOIN);
    return { simulated: answer(item.fact.simulated, words), simulatedWords: words, tree };
  }
  if (!page) return { simulated: "mislukt", simulatedWords: "", tree };
  const words = page.simulated.join(JOIN);
  return { simulated: answer(item.fact.simulated, words), simulatedWords: item.fact.simulated.exec(words)?.[0] ?? "", tree };
}

/** Text that is another at every visit by itself: the clock on the contact page of the site with defects. */
const still = (line: string): string => line.replace(/\b\d{1,2}:\d\d\b/g, "0:00");

/** How many lines two readings share in the same order, against the longer of the two. */
export function sharedLines(left: string[], right: string[]): { same: number; of: number } {
  const [a, b] = [left.map(still), right.map(still)];
  let above = new Array<number>(b.length + 1).fill(0);
  for (const line of a) {
    const row = [0];
    for (let index = 0; index < b.length; index++) row.push(line === b[index] ? above[index]! + 1 : Math.max(above[index + 1]!, row[index]!));
    above = row;
  }
  return { same: above.at(-1)!, of: Math.max(a.length, b.length) };
}

const SITE_NL: Record<Site, string> = { defect: "met gebreken", clean: "schoon", proof: "proefpagina" };
const cell = (text: string): string => text.replace(/\|/g, "/").replace(/\s+/g, " ").trim();
const cut = (text: string): string => (text.length > 260 ? `${text.slice(0, 257)}...` : text);
const percent = (part: number, whole: number): string => (whole === 0 ? "geen" : `${((100 * part) / whole).toFixed(1).replace(".", ",")}%`);
const middle = (values: number[]): number => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)]!;

export function compare(rounds: Round[], references: References): string {
  const rows = CASES.flatMap((item) => (Object.keys(item.key) as Site[]).map((site) => ({ item, site, heard: rounds.map((round) => heardIn(round, item, site)), ...referenceOf(references, item, site) })));
  const expected = (row: (typeof rows)[number]): Answer => (row.item.key[row.site] ? "ja" : "nee");
  const settled = rows.filter((row) => row.heard.every((one) => one.answer === row.heard[0]!.answer) && row.heard[0]!.answer !== "mislukt");
  const both = settled.filter((row) => row.simulated === "ja" || row.simulated === "nee");
  const withTree = settled.filter((row) => row.tree === "ja" || row.tree === "nee");
  const failed = rows.flatMap((row) => row.heard).filter((one) => one.answer === "mislukt").length;
  const sameWords = settled.filter((row) => row.heard.every((one) => still(one.words) === still(row.heard[0]!.words))).length;
  const pages = rounds[0]!.pages.map(({ path, site }) => {
    const readings = rounds.map((round) => round.pages.find((page) => page.path === path && page.site === site));
    const whole = readings.every((page) => page !== undefined && page.ended && !page.failed);
    const pairs = whole ? readings.slice(1).map((page) => sharedLines(readings[0]!.lines, page!.lines)) : [];
    return { path, site, readings, whole, same: pairs.length > 0 ? Math.min(...pairs.map((pair) => pair.same)) : 0, of: pairs.length > 0 ? Math.max(...pairs.map((pair) => pair.of)) : 0 };
  });
  const [same, of] = [pages.reduce((sum, page) => sum + page.same, 0), pages.reduce((sum, page) => sum + page.of, 0)];
  const seconds = (ms: number): string => `${Math.round(ms / 1000)} s`;
  const lines = [
    "# Uitkomst van de proef met NVDA",
    "",
    "Gemaakt door `toolbox/scripts/nvda-compare.ts`; niet met de hand bijwerken. Wat het betekent staat in [README.md](README.md).",
    "",
    `NVDA ${rounds[0]!.nvda} met ${[...new Set(rounds.map((round) => round.browser))].join(" en ")} op Windows ${[...new Set(rounds.map((round) => round.windows))].join(" en ")}, ${rounds.length} rondes. De nagebootste schermlezer en de toegankelijkheidsboom: Chrome ${references.browser}.`,
    "",
    "## Cijfers",
    "",
    "| Wat | Uitkomst |",
    "|---|---|",
    `| Gevallen, elk per site geteld | ${rows.length} |`,
    `| Mislukte metingen | ${failed} van ${rows.length * rounds.length} |`,
    `| NVDA hing en is opnieuw gestart | ${rounds.reduce((sum, round) => sum + round.hung.length, 0)} keer (${[...new Set(rounds.flatMap((round) => round.hung))].join(", ") || "nergens"}) |`,
    `| Zelfde antwoord in alle rondes | ${settled.length} van ${rows.length} |`,
    `| Ook woord voor woord gelijk in alle rondes | ${sameWords} van ${rows.length} |`,
    `| Voorgelezen regels die in elke ronde gelijk zijn | ${same} van ${of} (${percent(same, of)}) |`,
    `| NVDA anders dan de opbouw van de pagina doet verwachten | ${settled.filter((row) => row.heard[0]!.answer !== expected(row)).length} van ${settled.length} |`,
    `| NVDA anders dan de nagebootste schermlezer | ${both.filter((row) => row.heard[0]!.answer !== row.simulated).length} van ${both.length} |`,
    `| De nagebootste schermlezer kan het niet zeggen, NVDA wel | ${settled.filter((row) => row.simulated === "kan niet").length} |`,
    `| NVDA anders dan de toegankelijkheidsboom | ${withTree.filter((row) => row.heard[0]!.answer !== row.tree).length} van ${withTree.length} |`,
    `| NVDA starten | ${rounds.map((round) => seconds(round.startMs)).join(", ")} |`,
    `| Een hele ronde | ${rounds.map((round) => seconds(round.ms)).join(", ")} |`,
    `| Eén pagina van boven naar beneden, middelste waarde | ${seconds(middle(rounds.flatMap((round) => round.pages.map((page) => page.ms))))} |`,
    `| Eén geval met toetsen, middelste waarde | ${seconds(middle(rounds.flatMap((round) => round.cases.map((one) => one.ms))))} |`,
    "",
    "## Per geval",
    "",
    "Krijgt wie luistert het feit? `Verwacht` volgt uit de opbouw van de pagina. Bij NVDA staat het antwoord per ronde als de rondes verschillen.",
    "",
    "| Geval | Feit | Site | Verwacht | NVDA | Nagebootst | Boom | Wat NVDA zei |",
    "|---|---|---|---|---|---|---|---|",
    ...rows.map((row) => {
      const answers = row.heard.map((one) => one.answer);
      const words = [...new Set(row.heard.map((one) => one.words))][0]!;
      return `| ${row.item.id}${row.item.criterion ? ` (${row.item.criterion})` : ""} | ${cell(row.item.factNl)} | ${SITE_NL[row.site]} | ${expected(row)} | ${new Set(answers).size === 1 ? answers[0] : answers.join(", ")} | ${row.simulated} | ${row.tree} | ${cell(cut(words)) || "(stil)"} |`;
    }),
    "",
    "## Hoe gelijk de rondes zijn, per pagina",
    "",
    "| Pagina | Site | Regels per ronde | Gelijk |",
    "|---|---|---|---|",
    ...pages.map((page) => `| ${page.path} | ${SITE_NL[page.site]} | ${page.readings.map((reading) => reading?.lines.length ?? "geen").join(", ")} | ${page.whole ? `${page.same} van ${page.of}` : `niet te zeggen: ${cell(page.readings.map((reading) => reading?.failed ?? (reading?.ended === false ? "niet tot het eind" : "")).filter(Boolean).join("; "))}`} |`),
    "",
  ];
  return lines.join("\n");
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { references: { type: "string" }, out: { type: "string" } } });
  if (!values.references || !values.out || positionals.length === 0) throw new Error("geef --references <bestand>, --out <bestand> en de rondes");
  const read = <T>(path: string): T => JSON.parse(readFileSync(path, "utf8")) as T;
  writeFileSync(values.out, compare(positionals.map((path) => read<Round>(path)), read<References>(values.references)));
}
