import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { checkReading, checkSummary, READING_PART_MAX, summarize, summaryLineNl } from "../src/commands/summarize.ts";
import { seal } from "../src/commands/verify.ts";
import { writeManifest } from "../src/lib/manifest.ts";
import { canonicalJson, sha256, sha256File } from "../src/lib/canonical.ts";
import { mergeFindings } from "../src/lib/defects.ts";
import type { Evaluation } from "../src/lib/evaluation.ts";
import { cutSummary, readingSentences, SUMMARY_WORDS_MAX, validateReading, validateSummary, type SummaryProposal } from "../src/lib/executive-summary.ts";
import { renderHtml } from "../src/lib/report-html.ts";
import { readTemplate } from "../src/lib/templates.ts";
import { deriveReport, renderMarkdown, summarySourceText } from "../src/lib/report-markdown.ts";
import { exampleEvaluation } from "./fixtures/example-evaluation.ts";
import { weighed } from "./fixtures/weighed.ts";
import { tempDir } from "./temp-dir.ts";

/** The example with its defects and a weighing: two groups are stopped, five criteria failed, four are open, status C. */
const example = (): Evaluation => {
  const evaluation = exampleEvaluation();
  evaluation.defects = mergeFindings(evaluation);
  return weighed(evaluation);
};
const STOPPING = ["VRB-G-9fc8", "VRB-G-0518", "VRB-G-e7cb", "VRB-G-69e6"];

const good = (): SummaryProposal => ({
  model: "voorbeeld-model-5",
  paragraphs: [
    { textNl: "De site van Voorbeeldgemeente voldoet niet aan WCAG 2.2 niveau A en AA, de norm voor toegankelijkheid. Van de 55 criteria zijn er 5 niet gehaald en 4 open, en door die 4 open criteria is het status C.", sources: ["status"] },
    { textNl: "Mensen die niet zien kunnen geen vergunning aanvragen, omdat de knop om te versturen voor hen geen naam heeft. Mensen die slecht zien stranden op grijze hulptekst en een zoekveld zonder naam.", sources: ["vastlopen", "VRB-G-e7cb", "VRB-G-9fc8"] },
    { textNl: "Herstel eerst het formulier voor de vergunning. Over 4 criteria is niets vastgesteld; ook daar kan een groep vastlopen.", sources: ["wat-nu", "open"] },
  ],
});

/** A reading that carries every sentence: for each the line of the report that shares most with it, no line more than twice. */
const carried = (sentences: string[], report: string): { n: number; sentence: string; verdict: string; quotes: string[] }[] => {
  const stems = (text: string): Set<string> => new Set([...(text.match(/\d+(?:[.,]\d+)*/g) ?? []), ...(text.toLowerCase().match(/[\p{L}]{5,}/gu) ?? []).map((word) => word.slice(0, 5))]);
  const lines = report.split("\n").map((line) => line.replace(/\s+/g, " ").trim()).filter((line) => (line.match(/[\p{L}]{2,}/gu) ?? []).length >= 3 && line.length <= 300);
  const used = new Map<string, number>();
  return sentences.map((sentence, index) => {
    const wanted = stems(sentence);
    const best = lines.filter((line) => (used.get(line) ?? 0) < 2).map((line) => [line, [...stems(line)].filter((stem) => wanted.has(stem)).length] as const).sort((a, b) => b[1] - a[1])[0]!;
    used.set(best[0], (used.get(best[0]) ?? 0) + 1);
    return { n: index + 1, sentence, verdict: "gedragen", quotes: [best[0]] };
  });
};

/** Have the second reader answer part by part, from the start, until every part is answered or the check says something is wrong. */
const answerParts = async (dir: string, sentences: object[]): Promise<number> => {
  rmSync(join(dir, "verdicts", "samenvatting-lezing"), { recursive: true, force: true });
  let parts = 0;
  for (let { next } = await checkReading(dir); next !== null; { next } = await checkReading(dir)) {
    assert.equal(next.number, ++parts);
    writeFileSync(next.output, JSON.stringify({ model: "lezer-model-5", sentences: sentences.slice((parts - 1) * READING_PART_MAX, parts * READING_PART_MAX) }));
  }
  return parts;
};

const problemsOf = (change: (proposal: SummaryProposal) => void, evaluation = example()): string[] => {
  const proposal = good();
  change(proposal);
  return validateSummary(proposal, evaluation, summarySourceText(evaluation), STOPPING);
};

test("a summary that keeps to the report passes", () => {
  assert.deepEqual(problemsOf(() => undefined), []);
});

test("the check holds a summary to the report: length, form, numbers, status and what it rests on", () => {
  const refused = (name: string, change: (proposal: SummaryProposal) => void, reason: RegExp): void => {
    const problems = problemsOf(change);
    assert.ok(problems.some((problem) => reason.test(problem)), `${name}: ${problems.join(" | ") || "geen probleem gemeld"}`);
  };
  const first = (text: string) => (proposal: SummaryProposal) => void (proposal.paragraphs[0]!.textNl = text);
  const add = (text: string) => (proposal: SummaryProposal) => void (proposal.paragraphs[2]!.textNl += ` ${text}`);

  refused("too long", add("woord ".repeat(SUMMARY_WORDS_MAX).trim()), new RegExp(`hooguit ${SUMMARY_WORDS_MAX}`));
  refused("one paragraph", (proposal) => void proposal.paragraphs.splice(1), /het zijn er 2 tot 4/);
  refused("a number that is not in the report", add("Dat raakt 37 pagina's."), /het getal 37 staat niet in het rapport/);
  refused("another status", first("De site voldoet niet aan WCAG 2.2 niveau A en AA. Van de 55 criteria zijn er 5 niet gehaald, en daaruit volgt status B."), /noemt status B; het rapport komt uit op status C/);
  refused("status without its cause", first("De site voldoet niet aan WCAG 2.2 niveau A en AA. Van de 55 criteria zijn er 5 niet gehaald en 4 open. Daaruit volgt status C."), /zegt niet waardoor de status C is/);
  refused("no status", first("De site voldoet niet aan WCAG 2.2 niveau A en AA. Van de 55 criteria zijn er 5 niet gehaald en 4 open."), /noemt status C niet/);
  refused("says the site conforms", first("De site voldoet aan WCAG 2.2 niveau A en AA, op 5 van de 55 criteria na. Daaruit volgt status C."), /voldoet niet|zegt dat de site voldoet/);
  refused("softens", add("Over het algemeen is de site goed te gebruiken."), /"over het algemeen" maakt kleiner/);
  refused("speaks for every visitor", add("Niemand merkt daar iets van."), /"niemand"/);
  refused("a failure called formal", add("Dat is een formele afwijking."), /"formele"/);
  refused("a criterion by its number", add("Dat is criterium 1.4.3."), /niet met het nummer 1\.4\.3/);
  refused("words of the evaluation itself", add("De beoordelaar zag dat in de veegronde."), /"beoordelaar" is een woord van het onderzoek zelf/);
  // The summary stands in the signed report as it was written: it says nothing about signing.
  refused("about signing", add("De status is voorlopig."), /"voorlopig" gaat over het tekenen/);
  refused("a dash", add("Het formulier — het belangrijkste deel — werkt niet."), /gedachtestreepje/);
  refused("brackets", add("Het formulier (voor de vergunning) werkt niet."), /zonder haakjes/);
  refused("a list", first("- De site voldoet niet aan WCAG 2.2 niveau A en AA. Van de 55 criteria zijn er 5 niet gehaald en 4 open, en door die 4 open criteria is het status C."), /lopende tekst/);
  refused("emphasis", add("Dat is **het zwaarste** gebrek."), /lopende tekst/);
  refused("an address", add("Zie https://voorbeeld.example/contact."), /noem geen adres/);
  refused("no source", (proposal) => void (proposal.paragraphs[1]!.sources = []), /sources is leeg/);
  refused("a source that is not in the report", (proposal) => void proposal.paragraphs[1]!.sources.push("VRB-G-0000"), /"VRB-G-0000" in sources is geen gebrek of criterium/);
  // The norm by its name: "the norm for accessibility" alone does not say against what the site was held.
  refused("the norm not named", first("De site van Voorbeeldgemeente voldoet niet aan de norm voor toegankelijkheid. Van de 55 criteria zijn er 5 niet gehaald en 4 open, en door die 4 open criteria is het status C."), /noemt de norm niet; zeg één keer in een zin "WCAG 2\.2 niveau A en AA"/);
  // A defect without who it hinders.
  refused("a defect without a group", (proposal) => void (proposal.paragraphs[1]!.textNl = "De knop om de aanvraag te versturen heeft geen naam. Grijze hulptekst is slecht te lezen."), /noemt bij de gebreken VRB-G-e7cb, VRB-G-9fc8 niet voor wie het geldt/);
  // The two counts are the ones of the evaluation, not any two numbers the report has somewhere.
  refused("other counts", first("De site voldoet niet aan WCAG 2.2 niveau A en AA. Van de 55 criteria zijn er 4 niet gehaald en 5 open, en door die open criteria is het status C."), /zegt dat 4 criteria niet zijn gehaald; het rapport heeft er 5, 4 open en 55 in totaal/);
  refused("a count in words at the end of a clause", add("Het zijn er acht."), /"acht" is een aantal in letters/);
  refused("what the owner does, as a fact", add("De eigenaar herstelt de gebreken, het formulier eerst."), /"De eigenaar herstelt" zegt wat de eigenaar doet, alsof dat is toegezegd/);
  refused("what the municipality does, as a fact", add("De gemeente laat binnen zes maanden aanvullend onderzoek doen."), /"De gemeente laat" zegt wat de eigenaar doet/);
  refused("an abbreviation", add("Dat geldt bijv. voor het zoekveld."), /schrijf "bijv\." voluit/);
  refused("a count in words that the report has in a title only", add("Het gaat om vier."), /"vier" is een aantal in letters/);
  refused("meets, with what was established", add("Op alles wat is vastgesteld voldoet de site verder."), /zegt dat de site voldoet/);
  refused("a count in words", first("De site voldoet niet aan WCAG 2.2 niveau A en AA. Van de 55 criteria zijn er vijf niet gehaald en 4 open, en door die 4 open criteria is het status C."), /"vijf niet" is een aantal in letters/);
  refused("meets with another adverb", add("Aan de overige eisen voldoet de site ruimschoots."), /zegt dat de site voldoet|ruimschoots/);
  refused("meets, turned around", add("Aan de meeste eisen voldoet de site wel."), /zegt dat de site voldoet/);
  refused("another status with a capital", add("Status A is daarmee bereikt."), /noemt status A; het rapport komt uit op status C/);
  refused("softer words", add("De meeste bezoekers merken hier nauwelijks iets van."), /"nauwelijks" maakt kleiner/);
  // A group is stopped at a core task: a paragraph rests on a defect that stops it.
  refused("silent about who is stopped", (proposal) => void (proposal.paragraphs[1]!.sources = ["groepen"]), /een groep bezoekers loopt vast bij een kerntaak/);
  // Open criteria stay open: a paragraph says what was not established.
  refused("silent about what is open", (proposal) => void (proposal.paragraphs[2]!.sources = ["wat-nu"]), /het rapport heeft open criteria/);
});

test("sentences a writer would write pass: the count before the total, a colon, what is open, a second mention", () => {
  const first = (text: string) => (proposal: SummaryProposal) => void (proposal.paragraphs[0]!.textNl = text);
  for (const text of [
    "De site voldoet niet aan WCAG 2.2 niveau A en AA. 5 van de 55 criteria zijn niet gehaald en 4 zijn open, en door die open criteria is het status C.",
    "De site voldoet niet aan WCAG 2.2 niveau A en AA: 5 criteria van WCAG 2.2 niveau A en AA zijn niet gehaald. Het is status C: 4 criteria zijn niet vastgesteld.",
    "De site voldoet niet aan WCAG 2.2 niveau A en AA. Van de 55 criteria zijn er 5 niet gehaald. Of de site aan 4 andere voldoet, is open, en daardoor is het status C. Wat niet gehaald is, staat hieronder.",
  ]) assert.deepEqual(problemsOf(first(text)), [], text);
  // A later sentence with the same words and another number does not take the place of the count.
  assert.deepEqual(problemsOf((proposal) => void (proposal.paragraphs[2]!.textNl += " Bij 1 kerntaak is het doel niet gehaald.")), []);
  assert.deepEqual(problemsOf((proposal) => void (proposal.paragraphs[2]!.textNl += " De gemeente moet de regels in acht nemen.")), []);
  // What the owner can do or must do is advice, no commitment.
  assert.deepEqual(problemsOf((proposal) => void (proposal.paragraphs[2]!.textNl += " De eigenaar kan versturen op een testomgeving toestaan.")), []);
  // Words of a site, not of the evaluation.
  assert.deepEqual(problemsOf((proposal) => void (proposal.paragraphs[2]!.textNl += " De sessie verloopt zonder waarschuwing.")), []);
});

test("who a defect hinders is said once: the paragraph that says what to repair first need not say it again", () => {
  assert.deepEqual(problemsOf((proposal) => void proposal.paragraphs[2]!.sources.push("VRB-G-e7cb")), []);
});

test("without paragraphs there is one problem, and it says what is missing", () => {
  const evaluation = example();
  assert.deepEqual(validateSummary({}, evaluation, summarySourceText(evaluation)), ['het antwoord heeft geen lijst "paragraphs"']);
});

test("a criterion of the report may be a source, and a number written with a dot is the same number", () => {
  assert.deepEqual(problemsOf((proposal) => void proposal.paragraphs[1]!.sources.push("1.4.3")), []);
  const evaluation = example();
  const proposal = good();
  proposal.paragraphs[2]!.textNl += " Het nummer 1400 staat in een plaatje.";
  assert.deepEqual(validateSummary(proposal, evaluation, `${summarySourceText(evaluation)}\nBel 1.400 voor vragen.`, STOPPING), []);
});

test("what the writer reads is the report without its appendices and without what changes with every evaluation", () => {
  const evaluation = example();
  const text = summarySourceText(evaluation);
  assert.match(text, /^# Toegankelijkheidsonderzoek Voorbeeldgemeente/);
  for (const chapter of ["## Samenvatting", "## Gebreken", "## Nog uitzoeken", "## Uitkomst per criterium", "## Over dit onderzoek"]) assert.ok(text.includes(chapter), chapter);
  for (const left of ["## Bijlage A", "## Bijlage B", "## Bijlage C", "Versie van de evaluatie", "Gemaakt met", "### Gereedschap", "- Toolbox:", "- Runtime:", "Datum van het onderzoek"]) assert.ok(!text.includes(left), left);
  // The same text with a summary in the evaluation, and after the evaluation was made again on another day.
  const later: Evaluation = { ...evaluation, evaluatedAt: "2026-10-12T09:30:00.000Z", executiveSummary: { status: "applied", paragraphs: ["Een tekst."], sources: [["status"]], templateSha256: "a", proposalSha256: "b", readingSha256: "c" } };
  assert.equal(summarySourceText(later), text);
  // And with another version of loep, of Node or of a package: the report says the same.
  const upgraded = structuredClone(evaluation);
  upgraded.toolchain.toolbox.version = "99.0.0";
  assert.equal(summarySourceText(upgraded), text);
});

test("summarize writes the task and the report, and puts in only a summary that was checked for this report", async () => {
  const dir = tempDir("loep-summary-");
  try {
    const path = join(dir, "evaluation.json");
    writeFileSync(path, canonicalJson(example()));
    writeFileSync(join(dir, "manifest.json"), JSON.stringify({ steps: [] }));
    const read = (): Evaluation => ({ ...(JSON.parse(readFileSync(path, "utf8")) as Evaluation), signature: null });
    // The second reader, for the summary that stands now: every sentence carried by a line of the report that is about it, unless `change` says otherwise.
    const readBy = async (change: (sentences: Record<string, unknown>[]) => void = () => undefined): Promise<void> => {
      const proposal = JSON.parse(readFileSync(join(dir, "verdicts", "samenvatting.json"), "utf8")) as SummaryProposal;
      const sentences: Record<string, unknown>[] = carried(readingSentences(proposal), summarySourceText(read()));
      change(sentences);
      await answerParts(dir, sentences);
    };
    const written = (proposal: object = good()): string => JSON.stringify({ reportSha256: sha256(summarySourceText(read())), taskSha256: sha256(readTemplate("samenvat")), ...proposal });

    // No summary yet: the task and the report as text are there, the evaluation has none.
    const first = await summarize(dir);
    assert.equal(first.summary, "not-run");
    assert.match(summaryLineNl(first), /niet geschreven: het rapport opent met de zin van loep/);
    const task = readFileSync(join(dir, "tasks", "samenvatting", "taak.md"), "utf8");
    assert.match(task, new RegExp(`hooguit ${SUMMARY_WORDS_MAX} woorden`, "i"));
    assert.doesNotMatch(task, /\{\{/);
    assert.ok(task.includes(`"reportSha256": "${sha256(summarySourceText(read()))}"`), "the task gives the hash of the report to copy");
    assert.doesNotMatch(task, /\b[Hh]ij\b/);
    assert.equal(readFileSync(join(dir, "tasks", "samenvatting", "rapport.md"), "utf8"), summarySourceText(read()));
    assert.equal(read().executiveSummary, undefined);

    // Written and not checked: not in the report.
    mkdirSync(join(dir, "verdicts"), { recursive: true });
    writeFileSync(join(dir, "verdicts", "samenvatting.json"), written());
    assert.deepEqual([(await summarize(dir)).summary, read().executiveSummary], ["stale", { status: "stale", reason: "unchecked" }]);

    // Checked, and not read by a second reader yet: not in the report, and the task of the reader is there.
    assert.deepEqual(await checkSummary(dir), []);
    const unread = await summarize(dir);
    assert.deepEqual([unread.summary, unread.reason, read().executiveSummary], ["stale", "unread", { status: "stale", reason: "unread" }]);
    assert.match(summaryLineNl(unread), /Nu legt een tweede lezer haar naast het rapport; een geldig oordeel over deze tekst is er nog niet\. Ze staat niet in het rapport\. De opdracht voor die lezer is nu geschreven\. Start een nieuwe agent, niet de schrijver/);
    const readTask = readFileSync(join(dir, "tasks", "samenvatting", "lees.md"), "utf8");
    assert.doesNotMatch(readTask, /\{\{/);
    // The sentences are not in the task: the reader gets them a few at a time.
    const sentencesNow = readingSentences(good());
    for (const sentence of sentencesNow) assert.ok(!readTask.includes(sentence), sentence);
    assert.deepEqual(unread.readingParts, { done: 0, of: Math.ceil(sentencesNow.length / READING_PART_MAX) });

    // The reader found a sentence the report does not carry: the summary stays out, and the line says how many.
    await readBy((sentences) => void Object.assign(sentences[2]!, { verdict: "niet-gedragen", quotes: undefined, noteNl: "Het rapport noemt hier mensen die niet zien, niet mensen die slecht horen." }));
    const refuted = await summarize(dir);
    assert.deepEqual([refuted.summary, refuted.reason, refuted.refuted], ["stale", "refuted", 1]);
    assert.match(summaryLineNl(refuted), /iets wat het rapport niet draagt\. Ze staat niet in het rapport\. Het gaat om 1 zin/);
    assert.deepEqual([(await checkReading(dir)).problems, (await checkReading(dir)).refuted.map((entry) => entry.n)], [[], [3]]);

    // A reading with a quote that is not in the report, or without a verdict for a sentence, is no reading.
    await readBy((sentences) => void (sentences[0]!.quotes = ["Dit staat nergens in het rapport."]));
    assert.match((await checkReading(dir)).problems.join(" | "), /zin 1: "Dit staat nergens in het rapport\." staat niet letterlijk in het rapport/);
    const faulty = await summarize(dir);
    assert.equal(faulty.reason, "unread");
    assert.match(summaryLineNl(faulty), /Het oordeel dat er ligt heeft \d+ problem(?:en)?; check-reading noemt ze\. Laat de tweede lezer het herstellen/);
    await readBy((sentences) => void sentences.pop());
    assert.match((await checkReading(dir)).problems.join(" | "), /zin \d+ heeft geen oordeel/);
    assert.equal((await summarize(dir)).reason, "unread");

    // A reading made under another version of the reader's task does not count: that task has parts of its own.
    await readBy();
    const answers = join(dir, "verdicts", "samenvatting-lezing");
    renameSync(join(answers, readdirSync(answers)[0]!), join(answers, "van-een-eerdere-opdracht"));
    assert.equal((await checkReading(dir)).next?.number, 1);
    assert.equal((await summarize(dir)).reason, "unread");

    // Read, every sentence carried: in the evaluation, and the report opens with it in every form.
    await readBy();
    assert.deepEqual(await checkReading(dir), { problems: [], refuted: [], next: null });
    assert.equal((await summarize(dir)).summary, "applied");
    const applied = read();
    assert.equal(applied.executiveSummary!.status, "applied");
    const markdown = renderMarkdown(applied);
    const opening = markdown.slice(markdown.indexOf("## Samenvatting"), markdown.indexOf("### Wie loopt vast"));
    assert.match(opening, /De site van Voorbeeldgemeente voldoet niet aan WCAG 2\.2 niveau A en AA, de norm voor toegankelijkheid\./);
    // Who wrote it is said with the tools, next to the models of the agents, not under the text.
    assert.doesNotMatch(opening, /taalmodel/);
    const tools = markdown.slice(markdown.indexOf("### Gereedschap"), markdown.indexOf("## Betrouwbaarheid"));
    assert.match(tools, /- Samenvatting bovenaan het rapport: Geschreven door een taalmodel \(voorbeeld-model-5\), uit de tekst van dit rapport zonder de bijlagen\..* kan het script niet zien\. Daarom heeft een tweede taalmodel \(lezer-model-5\) elke zin naast het rapport gelegd en aangewezen waar die staat\. Ook dat model kan zich vergissen; wie het rapport tekent, leest de samenvatting mee\./);
    // It takes the place of the sentence loep writes itself; the status loep computed stays next to it.
    assert.ok(!opening.includes(deriveReport(applied).statusSentenceNl));
    assert.match(opening, /\*\*Voorlopige status: C/);
    assert.match(renderHtml(applied), /Mensen die niet zien kunnen geen vergunning aanvragen/);
    // Checking again changes nothing: the summary in the evaluation is not part of what the writer read.
    const stampBefore = readFileSync(join(dir, "verdicts", "samenvatting.stamp.json"), "utf8");
    assert.deepEqual(await checkSummary(dir), []);
    assert.equal(readFileSync(join(dir, "verdicts", "samenvatting.stamp.json"), "utf8"), stampBefore, "a second check leaves the stamp as it is: it is under the seal");

    // Changed after the check: not in the report until it is checked again.
    writeFileSync(join(dir, "verdicts", "samenvatting.json"), written({ ...good(), model: "ander-model" }));
    assert.deepEqual([(await summarize(dir)).summary, read().executiveSummary], ["stale", { status: "stale", reason: "unchecked" }]);
    assert.deepEqual(await checkSummary(dir), []);
    // The reading was of the earlier text: the new one waits for a reader.
    assert.equal((await summarize(dir)).reason, "unread");
    await readBy();
    assert.equal((await summarize(dir)).summary, "applied");

    // The report changed: the summary was written for another report.
    const changed = read();
    changed.site.name = "Andere gemeente";
    writeFileSync(path, canonicalJson({ ...changed, signature: undefined }));
    const stale = await summarize(dir);
    assert.deepEqual([stale.summary, stale.reason], ["stale", "report"]);
    assert.match(summaryLineNl(stale), /geschreven voor een rapport dat sindsdien is veranderd\. Ze staat niet in het rapport\. Laat haar opnieuw schrijven/);
    assert.ok(!renderMarkdown(read()).includes("De site van Voorbeeldgemeente voldoet niet aan WCAG 2.2 niveau A en AA, de norm"));
    // Checking the old text again does not bring it back: it was written from another report, whatever its numbers.
    const again = await checkSummary(dir);
    assert.equal(again.length, 1);
    assert.match(again[0]!, /geschreven voor een ander rapport dan dat van nu/);
    assert.deepEqual([(await summarize(dir)).summary, read().executiveSummary?.status], ["stale", "stale"]);

    // A stamp that cannot be read stops no command: the summary is then not checked.
    writeFileSync(join(dir, "verdicts", "samenvatting.json"), written());
    assert.deepEqual(await checkSummary(dir), []);
    writeFileSync(join(dir, "verdicts", "samenvatting.stamp.json"), "{ half");
    assert.equal((await summarize(dir)).reason, "unchecked");
    // Written under another version of the task: checking it again does not make it a text of this task.
    writeFileSync(join(dir, "verdicts", "samenvatting.json"), written({ ...good(), taskSha256: "van-een-eerdere-opdracht" }));
    assert.match((await checkSummary(dir)).join(" | "), /geschreven met een andere versie van de opdracht/);
    assert.equal((await summarize(dir)).summary, "stale");

    // A summary that breaks a rule is not stamped.
    writeFileSync(join(dir, "verdicts", "samenvatting.json"), written({ paragraphs: [{ textNl: "Over het algemeen goed.", sources: ["status"] }] }));
    assert.ok((await checkSummary(dir)).length > 0);
    assert.equal((await summarize(dir)).summary, "stale");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const OWN = { outcome: "Voorbeeldgemeente voldoet niet aan WCAG 2.2 niveau A en AA: van de 55 criteria zijn er 5 niet gehaald en 4 nog open. Voor WCAG 2.2 is het status C, omdat er nog criteria open staan.", stopped: "Bij 1 van de 2 kerntaken loopt een groep bezoekers vast.", groups: "Bij de kerntaak Vergunning aanvragen lopen mensen die niet zien en mensen die slecht zien vast." };
const refute = (proposal: SummaryProposal, ...numbers: number[]) => numbers.map((n) => ({ n, sentence: readingSentences(proposal)[n - 1]!, noteNl: "Staat er niet." }));

test("the report says next to the status why it is C, in the text the writer and the reader get, also when a person has to close what is open", () => {
  const evaluation = example();
  assert.match(summarySourceText(evaluation), /Open criteria: 4, .*Zolang er een criterium open is, is status A of B niet mogelijk\. Daarom is het status C\./);
  // What is open waits for a person: then too, and not only when the evaluation itself is unfinished.
  for (const criterion of evaluation.criteria) if (criterion.outcome === "cantTell") criterion.missingNl = ["mens nodig: of de tekst klopt"];
  const line = deriveReport(evaluation).statusLine;
  assert.deepEqual([line.unfinished, /Daarom is het status C\.$/.test(line.openNl)], [false, true], line.openNl);
  // Open in one version of WCAG alone: the reason names that version, because the other has another status.
  const one = example();
  one.summary["2.1"].cantTell = 0;
  assert.match(deriveReport(one).statusLine.openNl, /Zolang voor WCAG 2\.2 een criterium open is, is status A of B daarvoor niet mogelijk\. Daarom is het voor WCAG 2\.2 status C\./);
  // Nothing open, or criteria nobody judged: no status C, so no reason for one.
  const untested = example();
  untested.summary["2.1"].untested = untested.summary["2.2"].untested = 1;
  assert.doesNotMatch(deriveReport(untested).statusLine.openNl, /status C/);
});

test("a refuted sentence goes and the rest stays, and what goes is kept with the reason", () => {
  const evaluation = example();
  const report = summarySourceText(evaluation);
  const proposal = good();
  const sentences = readingSentences(proposal);
  // Sentence 5 says what to repair first: nothing the summary must have.
  const cut = cutSummary(proposal, refute(proposal, 5), evaluation, report, STOPPING, OWN)!;
  assert.deepEqual(readingSentences(cut), sentences.filter((_sentence, index) => index !== 4));
  assert.deepEqual(cut.cut, [{ sentence: sentences[4], noteNl: "Staat er niet." }]);
  assert.deepEqual(readingSentences(proposal), sentences, "the text that was read is left as it was");
  // The sentence with the counts and the status must be there: loep writes the outcome itself, and the refuted words are gone.
  const outcome = cutSummary(proposal, refute(proposal, 2), evaluation, report, STOPPING, OWN)!;
  assert.equal(outcome.paragraphs[0]!.textNl, OWN.outcome);
  assert.ok(!readingSentences(outcome).includes(sentences[1]!));
  assert.deepEqual(outcome.paragraphs.slice(1), proposal.paragraphs.slice(1));
  // A paragraph about who is stopped lost a sentence: it still says that a group is stopped.
  const stopped = cutSummary(proposal, refute(proposal, 3), evaluation, report, STOPPING, OWN)!;
  assert.equal(stopped.paragraphs[1]!.textNl, `${OWN.stopped} ${OWN.groups} ${sentences[3]}`);
  // A second cut keeps what the first one took out.
  assert.equal(cutSummary(cut, refute(cut, 4), evaluation, report, STOPPING, OWN)!.cut!.length, 2);
});

test("what is left still reads as one text: who is stopped stands where the sentence was, once, and a sentence that pointed at it goes along", () => {
  const evaluation = example();
  const report = summarySourceText(evaluation);
  const told = (...texts: string[]): SummaryProposal => {
    const proposal = good();
    const [status, stopped, next] = proposal.paragraphs as [SummaryProposal["paragraphs"][0], SummaryProposal["paragraphs"][0], SummaryProposal["paragraphs"][0]];
    return { ...proposal, paragraphs: [status, ...texts.map((textNl) => ({ ...stopped, textNl })), next] };
  };
  const headline = OWN.stopped;
  const lost = "Mensen die niet zien lopen vast op de knop om te versturen.";
  const leaning = "Ook mensen die slecht zien lopen daar vast.";
  const last = "Een zoekveld zonder naam kost mensen die niet zien extra moeite.";
  const cut = cutSummary(told(`${headline} ${lost} ${leaning} ${last}`), [{ n: 4, sentence: lost, noteNl: "Staat er niet." }], evaluation, report, STOPPING, OWN)!;
  assert.equal(cut.paragraphs[1]!.textNl, `${headline} ${OWN.groups} ${last}`);
  assert.deepEqual(cut.cut!.map((entry) => entry.sentence), [lost, leaning]);
  assert.match(cut.cut![1]!.noteNl, /verwees naar een zin die eruit ging/);

  // Two paragraphs lose a sentence: the count of the tasks and the groups stand once in the whole text.
  const two = cutSummary(told(`${headline} ${lost}`, `${lost} ${last}`), [{ n: 4, sentence: lost, noteNl: "Staat er niet." }, { n: 5, sentence: lost, noteNl: "Staat er niet." }], evaluation, report, STOPPING, OWN)!;
  assert.deepEqual(two.paragraphs.slice(1, 3).map((paragraph) => paragraph.textNl), [`${headline} ${OWN.groups}`, last]);

  // A paragraph that names no defect, only the part of the report about who is stopped, gets the groups as well.
  const noDefect = told(`${headline} ${lost}`, last);
  noDefect.paragraphs[1]!.sources = ["vastlopen", "groepen"];
  assert.equal(cutSummary(noDefect, [{ n: 4, sentence: lost, noteNl: "Staat er niet." }], evaluation, report, STOPPING, OWN)!.paragraphs[1]!.textNl, `${headline} ${OWN.groups}`);

  // A text that is full keeps the groups: they come on top of the words the writer has.
  const full = told(`${headline} ${lost}`, last);
  const words = (proposal: SummaryProposal): number => proposal.paragraphs.flatMap((paragraph) => paragraph.textNl.split(/\s+/)).length;
  while (words(full) + 8 <= SUMMARY_WORDS_MAX) full.paragraphs[2]!.textNl += " Dat merken mensen die niet zien.";
  assert.deepEqual(validateSummary(full, evaluation, report, STOPPING), []);
  const fullCut = cutSummary(full, [{ n: 4, sentence: lost, noteNl: "Staat er niet." }], evaluation, report, STOPPING, { ...OWN, groups: `${OWN.groups.slice(0, -1)} en blijven ze dat ook na een tweede poging op een ander apparaat.` })!;
  assert.ok(words(fullCut) > SUMMARY_WORDS_MAX);
  assert.match(fullCut.paragraphs[1]!.textNl, /na een tweede poging/);
  assert.match(validateSummary(fullCut, evaluation, report, STOPPING).join(" "), /woorden/, "the same words from the writer are too many");

  // The next paragraph stays as it was: without "Daarna" this sentence would say that the field weighs most of all.
  const counting = cutSummary(told(`${headline} ${lost} ${leaning}`, "Daarna weegt een zoekveld zonder naam het zwaarst voor mensen die niet zien."), [{ n: 4, sentence: lost, noteNl: "Staat er niet." }], evaluation, report, STOPPING, OWN)!;
  assert.equal(counting.paragraphs[2]!.textNl, "Daarna weegt een zoekveld zonder naam het zwaarst voor mensen die niet zien.");

  // A sentence that points at a part of itself stays.
  const itself = "Een zoekveld zonder naam kost mensen die niet zien extra moeite, omdat ze daar niet horen wat ze zoeken.";
  assert.ok(cutSummary(told(`${headline} ${lost} ${itself}`), [{ n: 4, sentence: lost, noteNl: "Staat er niet." }], evaluation, report, STOPPING, OWN)!.paragraphs[1]!.textNl.endsWith(itself));

  // What a reader refused of loep's own text does not come back in the next round.
  const again = cutSummary(cut, [{ n: 4, sentence: OWN.groups, noteNl: "Een groep te veel." }], evaluation, report, STOPPING, OWN)!;
  assert.ok(!readingSentences(again).includes(OWN.groups));
});

test("the report names the groups that are stopped in one sentence, with the core task when there is one", () => {
  const weighing = deriveReport(example()).weighing!;
  assert.match(weighing.stoppedGroupsNl, /^Bij (?:de kerntaak .+|een of meer kerntaken|elke kerntaak) lopen mensen .+ vast\.$/);
  const listed = weighing.stopped.flatMap((task) => task.causes.map((cause) => cause.whoNl.toLowerCase())).join(" ");
  for (const group of weighing.stoppedGroupsNl.match(/mensen die [^,]+?(?=,| en mensen| vast)/g)!) assert.ok(listed.includes(group), group);
});

test("no summary is made of what is left when that does not pass the check, or when nothing changes", () => {
  const evaluation = example();
  const report = summarySourceText(evaluation);
  const proposal = good();
  const all = readingSentences(proposal).map((_sentence, index) => index + 1);
  assert.equal(cutSummary({ ...proposal, paragraphs: proposal.paragraphs.slice(0, 2) }, refute(proposal, 3, 4), evaluation, report, [], { ...OWN, stopped: "", groups: "" }), null);
  assert.equal(cutSummary(proposal, refute(proposal, ...all), evaluation, report, STOPPING, { ...OWN, outcome: "Alles is goed." }), null);
  // A reader who refuses what loep wrote itself does not start an endless round.
  const own = cutSummary(proposal, refute(proposal, 2), evaluation, report, STOPPING, OWN)!;
  assert.equal(cutSummary(own, refute(own, 2), evaluation, report, STOPPING, OWN), null);
});

test("the writer repairs once; after a second refusal summarize takes the sentence out, and only a new reader lets the rest in", async () => {
  const dir = tempDir("loep-summary-cut-");
  try {
    const path = join(dir, "evaluation.json");
    writeFileSync(path, canonicalJson(example()));
    writeFileSync(join(dir, "manifest.json"), JSON.stringify({ steps: [] }));
    await summarize(dir);
    const read = (): Evaluation => ({ ...(JSON.parse(readFileSync(path, "utf8")) as Evaluation), signature: null });
    const source = summarySourceText(read());
    const file = join(dir, "verdicts", "samenvatting.json");
    const standing = (): SummaryProposal => JSON.parse(readFileSync(file, "utf8")) as SummaryProposal;
    const write = (proposal: SummaryProposal): void => writeFileSync(file, JSON.stringify({ ...proposal, reportSha256: sha256(source), taskSha256: sha256(readTemplate("samenvat")) }));
    const readBy = async (refused: number[]): Promise<void> => {
      const sentences = carried(readingSentences(standing()), source).map((entry) => (refused.includes(entry.n) ? { n: entry.n, sentence: entry.sentence, verdict: "niet-gedragen", noteNl: "Het rapport geeft deze oorzaak niet." } : entry));
      await answerParts(dir, sentences);
    };
    const round = async (proposal: SummaryProposal, refused: number[]) => {
      write(proposal);
      assert.deepEqual(await checkSummary(dir), []);
      assert.equal((await summarize(dir)).reason, "unread");
      await readBy(refused);
      return summarize(dir);
    };
    const first = await round(good(), [2]);
    assert.deepEqual([first.reason, first.cut], ["refuted", undefined]);
    assert.equal((await summarize(dir)).reason, "refuted", "asking again is no second text");

    const repaired = good();
    repaired.paragraphs[0]!.textNl = repaired.paragraphs[0]!.textNl.replace("door die 4 open criteria is het", "omdat er 4 open staan geldt");
    const refusedSentence = readingSentences(repaired)[1]!;
    const second = await round(repaired, [2]);
    assert.deepEqual([second.summary, second.reason, second.cut], ["stale", "unread", 1]);
    assert.match(summaryLineNl(second), /loep heeft die zin eruit gehaald\. .*Start een nieuwe agent, niet de schrijver/);
    assert.deepEqual(read().executiveSummary, { status: "stale", reason: "unread" }, "what is left is not in the report before it is read again");
    assert.ok(!readFileSync(join(dir, "tasks", "samenvatting", "lees.md"), "utf8").includes(refusedSentence));
    assert.ok(readdirSync(join(dir, "werk", "samenvatting")).some((name) => /^samenvatting-.*\.json$/.test(name)), "the text with the sentence is kept");
    assert.equal(standing().cut![0]!.noteNl, "Het rapport geeft deze oorzaak niet.");

    // The new reader can refuse another sentence; that goes as well, without a writer.
    await readBy([readingSentences(standing()).findIndex((sentence) => sentence.startsWith("Herstel eerst")) + 1]);
    assert.equal((await summarize(dir)).cut, 1);
    await readBy([]);
    assert.equal((await summarize(dir)).summary, "applied");
    const record = read().executiveSummary!;
    assert.ok(record.status === "applied" && record.cut === 2);
    const markdown = renderMarkdown(read());
    assert.ok(!markdown.includes(refusedSentence));
    assert.match(markdown, /Voor WCAG 2\.2 is het status C, omdat er nog criteria open staan\./);
    assert.match(markdown, /Zinnen die de tweede lezer niet in het rapport terugvond, heeft loep weggelaten, met de zin erachter als die ernaar verwees\./);

    // When loep's own words are refused too, no text is left: the summary stays out, and the line says so.
    const everything = (): number[] => readingSentences(standing()).map((_sentence, index) => index + 1);
    await readBy(everything());
    assert.equal((await summarize(dir)).reason, "unread", "only what loep writes itself is left");
    await readBy(everything());
    const hopeless = await summarize(dir);
    assert.deepEqual([hopeless.reason, hopeless.hopeless, read().executiveSummary?.status], ["refuted", true, "stale"]);
    assert.match(summaryLineNl(hopeless), /blijft er geen samenvatting over .* Laat haar weg/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the second reader gets the sentences in parts, and a reader that stops leaves its parts for the next one", async () => {
  const dir = tempDir("loep-summary-parts-");
  try {
    const path = join(dir, "evaluation.json");
    writeFileSync(path, canonicalJson(example()));
    writeFileSync(join(dir, "manifest.json"), JSON.stringify({ steps: [] }));
    await summarize(dir);
    const read = (): Evaluation => ({ ...(JSON.parse(readFileSync(path, "utf8")) as Evaluation), signature: null });
    const source = summarySourceText(read());
    writeFileSync(join(dir, "verdicts", "samenvatting.json"), JSON.stringify({ ...good(), reportSha256: sha256(source), taskSha256: sha256(readTemplate("samenvat")) }));
    assert.deepEqual(await checkSummary(dir), []);
    await summarize(dir);
    const sentences = readingSentences(good());
    assert.ok(sentences.length > READING_PART_MAX && sentences.length <= 2 * READING_PART_MAX, "the example has two parts");
    const verdicts = carried(sentences, source);
    const part = (next: { input: string }): { before: string[]; sentences: { n: number; sentence: string }[] } => JSON.parse(readFileSync(next.input, "utf8")) as never;

    // The first part holds the first sentences and nothing of what comes after.
    const one = (await checkReading(dir)).next!;
    assert.deepEqual(part(one), { before: [], sentences: sentences.slice(0, READING_PART_MAX).map((sentence, index) => ({ n: index + 1, sentence })) });
    assert.equal(readdirSync(join(one.input, "..")).length, 1);
    // A reader that wrote nothing: the same part is there for the next one, and the summary is still waiting.
    assert.deepEqual((await checkReading(dir)).next, one);
    // A sentence of another part is not answered here.
    writeFileSync(one.output, JSON.stringify({ sentences: verdicts.slice(0, READING_PART_MAX + 1) }));
    const ahead = await checkReading(dir);
    assert.match(ahead.problems.join(" | "), /zin 4 hoort niet bij dit deel; dat heeft de zinnen 1 tot en met 3/);
    assert.equal(ahead.next, null);

    // With the first part done the line says how far it is; the sentences before it come along to be read.
    writeFileSync(one.output, JSON.stringify({ model: "lezer-model-5", sentences: verdicts.slice(0, READING_PART_MAX) }));
    const halfway = await summarize(dir);
    assert.deepEqual([halfway.reason, halfway.readingParts, halfway.readingProblems], ["unread", { done: 1, of: 2 }, undefined]);
    assert.match(summaryLineNl(halfway), /Van de 2 delen van dat oordeel is er 1 klaar\. Start een nieuwe agent.*gaat verder waar de vorige ophield/);
    assert.ok(!existsSync(join(dir, "verdicts", "samenvatting-lezing.json")), "half a reading is not recorded as one");
    // Left like this, the report opens as loep writes it and says what became of the summary.
    assert.ok(renderMarkdown(read()).includes(deriveReport(read()).statusSentenceNl));
    assert.match(renderMarkdown(read()), /Samenvatting bovenaan het rapport: Er is een samenvatting geschreven, maar de tweede lezer heeft niet elke zin naast het rapport gelegd\./);
    assert.match(renderHtml(read()), /de tweede lezer heeft niet elke zin naast het rapport gelegd/);
    const two = (await checkReading(dir)).next!;
    assert.deepEqual([part(two).before, part(two).sentences.map((entry) => entry.n)], [sentences.slice(0, READING_PART_MAX), sentences.slice(READING_PART_MAX).map((_sentence, index) => READING_PART_MAX + index + 1)]);

    // One place carries at most two sentences of the whole summary, also over two parts.
    const quote = verdicts[0]!.quotes;
    writeFileSync(one.output, JSON.stringify({ sentences: verdicts.slice(0, READING_PART_MAX).map((entry, index) => (index < 2 ? { ...entry, quotes: quote, noteNl: "Volgt eruit." } : entry)) }));
    writeFileSync(two.output, JSON.stringify({ sentences: verdicts.slice(READING_PART_MAX).map((entry, index) => (index === 0 ? { ...entry, quotes: quote, noteNl: "Volgt eruit." } : entry)) }));
    assert.match((await checkReading(dir)).problems.join(" | "), /de zinnen 1, 2, 4 rusten op dezelfde plek/);

    // Both parts done: loep puts the answers together, and summarize applies the summary without another check.
    assert.equal(await answerParts(dir, verdicts), 2);
    const whole = JSON.parse(readFileSync(join(dir, "verdicts", "samenvatting-lezing.json"), "utf8")) as { reportSha256: string; sentences: object[] };
    assert.deepEqual([whole.reportSha256, whole.sentences.length], [sha256(source), sentences.length]);
    assert.equal((await summarize(dir)).summary, "applied");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a reading is held to the summary: a number that is no sentence, a verdict that is none, a quote too short", () => {
  const evaluation = example();
  const sentences = readingSentences(good());
  const { problems } = validateReading({ sentences: [{ n: 99, verdict: "gedragen", quotes: ["x"] }, { n: 1, sentence: sentences[0], verdict: "misschien" }, { n: 2, sentence: sentences[1], verdict: "gedragen", quotes: ["Voorbeeld"] }, { n: 3, sentence: sentences[2], verdict: "niet-gedragen" }] }, sentences, summarySourceText(evaluation));
  for (const expected of [/zin 99 bestaat niet/, /zin 1: verdict is "gedragen" of "niet-gedragen"/, /zin 2: "Voorbeeld" is te kort/, /zin 3: niet-gedragen, maar noteNl zegt niet/, /hebben geen oordeel/]) assert.ok(problems.some((problem) => expected.test(problem)), `${expected}: ${problems.join(" | ")}`);
  assert.deepEqual(validateReading({}, sentences, ""), { problems: ['het antwoord heeft geen lijst "sentences"'], refuted: [] });
});

test("a reading without reading in it is no reading: one line for every sentence, a line about something else, a verdict on another sentence", () => {
  const evaluation = example();
  const report = summarySourceText(evaluation);
  const sentences = readingSentences(good());
  assert.deepEqual(validateReading({ sentences: carried(sentences, report) }, sentences, report), { problems: [], refuted: [] });
  const stems = (text: string): string[] => (text.toLowerCase().match(/[\p{L}]{5,}/gu) ?? []).map((word) => word.slice(0, 5));
  // A line of the report that is about something else than sentence 2.
  const line = report.split("\n").map((entry) => entry.replace(/\s+/g, " ").trim()).find((entry) => (entry.match(/[\p{L}]{2,}/gu) ?? []).length >= 4 && entry.length <= 300 && !/\d/.test(entry) && !stems(entry).some((stem) => stems(sentences[1]!).includes(stem)))!;
  const lazy = validateReading({ sentences: sentences.map((sentence, index) => ({ n: index + 1, sentence, verdict: "gedragen", quotes: [line] })) }, sentences, report).problems.join(" | ");
  assert.match(lazy, /de zinnen 1, 2, 3[\d, ]* rusten op dezelfde plek in het rapport .*; een plek draagt hooguit 2 zinnen/);
  assert.match(lazy, /zin 2: het stuk in quotes deelt geen woord of getal met de zin; zeg in noteNl in één zin waarom/);
  // The same place cut out a character shorter each time is still one place, and the whole report is no place.
  assert.match(validateReading({ sentences: sentences.map((sentence, index) => ({ n: index + 1, sentence, verdict: "gedragen", noteNl: "Volgt eruit.", quotes: [line.slice(0, line.length - index)] })) }, sentences, report).problems.join(" | "), /rusten op dezelfde plek/);
  assert.match(validateReading({ sentences: sentences.map((sentence, index) => ({ n: index + 1, sentence, verdict: "gedragen", quotes: [report.slice(0, report.length - index)] })) }, sentences, report).problems.join(" | "), /wijst geen plek aan; geef de zin of de paar zinnen waar het staat, hooguit 300 tekens/);
  // A sentence in other words than the report stands with a line that says why it follows.
  const other = carried(sentences, report).map((entry) => (entry.quotes[0] === line ? { ...entry, quotes: [report.split("\n").map((candidate) => candidate.replace(/\s+/g, " ").trim()).find((candidate) => candidate !== line && candidate.length <= 300 && stems(candidate).some((stem) => stems(entry.sentence).includes(stem)))!] } : entry));
  const paraphrase = { ...other[1]!, quotes: [line] };
  assert.match(validateReading({ sentences: [other[0], paraphrase, ...other.slice(2)] }, sentences, report).problems.join(" | "), /zin 2: het stuk in quotes deelt geen woord of getal/);
  assert.deepEqual(validateReading({ sentences: [other[0], { ...paraphrase, noteNl: "Het rapport zegt dit hier in andere woorden." }, ...other.slice(2)] }, sentences, report).problems, []);
  assert.match(validateReading({ sentences: sentences.map((sentence, index) => ({ n: index + 1, sentence, verdict: "gedragen", quotes: ["| --- | ---: | ---: |"] })) }, sentences, report).problems.join(" | "), /is te kort om een plek in het rapport aan te wijzen/);
  // The same verdicts, for a text in which one sentence was rewritten since.
  const rewritten = [...sentences];
  rewritten[1] = "Mensen die niet horen kunnen geen contact opnemen met de gemeente.";
  assert.match(validateReading({ sentences: carried(sentences, report) }, rewritten, report).problems.join(" | "), /zin 2: "sentence" is niet de zin die er nu staat/);
});

test("a run that an answer took out of its seal gets its summary stamped", async () => {
  const dir = tempDir("loep-summary-seal-");
  const cli = (...args: string[]): { status: number | null; stdout: string; stderr: string } => {
    const result = spawnSync(process.execPath, [join(import.meta.dirname, "..", "src", "cli.ts"), ...args], { encoding: "utf8" });
    return { status: result.status, stdout: String(result.stdout ?? ""), stderr: String(result.stderr ?? "") };
  };
  try {
    const evaluation = example();
    writeFileSync(join(dir, "evaluation.json"), canonicalJson(evaluation));
    await writeManifest(dir, { command: "evaluate" });
    await seal(dir);
    // While the seal covers the run, the check is refused: its stamp would land under the seal.
    const refused = cli("check-summary", "--run", dir);
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /deze run is verzegeld, en check-summary valt onder het zegel/);

    // An answer of a person takes the run out of its seal. The summary is written for the changed run
    // and has to be checked before it counts; the check may then write its stamp.
    mkdirSync(join(dir, "antwoorden"), { recursive: true });
    writeFileSync(join(dir, "antwoorden", "1.4.3.json"), "{}\n");
    const written = await summarize(dir);
    assert.equal(written.summary, "not-run", "zonder voorstel schrijft summarize de opdracht");
    mkdirSync(join(dir, "verdicts"), { recursive: true });
    writeFileSync(join(dir, "verdicts", "samenvatting.json"), JSON.stringify({ reportSha256: sha256(summarySourceText(evaluation)), taskSha256: sha256(readTemplate("samenvat")), ...good() }));

    const checked = cli("check-summary", "--run", dir);
    assert.equal(checked.status, 0, checked.stderr);
    assert.match(checked.stdout, /OK: de samenvatting houdt zich aan het rapport/);
    assert.ok(existsSync(join(dir, "verdicts", "samenvatting.stamp.json")), "de stempel staat er, ook al was de run eerder verzegeld");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
