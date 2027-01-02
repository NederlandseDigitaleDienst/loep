/**
 * The summary for whoever leads the organisation: a few paragraphs at the top of the report, written
 * by a language model that read the report, and held to the report by this check. It is text for a
 * reader and no verdict: it adds no finding and takes none away. A summary that does not pass is
 * not in the report, which then opens as it did before there was one.
 */
import { complianceStatus, type Evaluation } from "./evaluation.ts";

/** What the agent hands in. */
export interface SummaryProposal {
  /** The paragraphs of the summary, each with what in the report it rests on. */
  paragraphs: { textNl: string; sources: string[] }[];
  /** The model that wrote it, as the writer gives it. */
  model?: string;
  /** The task the writer worked from, by the hash the task gave: a summary written under an earlier task is written again. */
  taskSha256?: string;
  /** The report the writer read, by the hash the task gave: a summary is held only to the report it was written from. */
  reportSha256?: string;
  /** What loep took out because a second reader did not find it in the report, with what that reader said. */
  cut?: { sentence: string; noteNl: string }[];
}

/** Why a summary that is there is not in the report. */
/** "unread": no second reader held it to the report yet; "refuted": the second reader found a sentence the report does not carry. */
export type SummaryStaleReason = "unchecked" | "report" | "task" | "unread" | "refuted";

/** What the second reader hands in: for each sentence of the summary where the report says it, or that it does not. */
export interface SummaryReading {
  reportSha256?: string;
  proposalSha256?: string;
  /** The task the reader worked from, by the hash the task gave: a reading made under an earlier task does not count. */
  taskSha256?: string;
  model?: string;
  sentences: { n: number; sentence?: string; verdict: "gedragen" | "niet-gedragen"; quotes?: string[]; noteNl?: string }[];
}

/** What the evaluation says about the summary: in the report, or there and not used. */
export type SummaryRecord =
  | { status: "applied"; paragraphs: string[]; sources: string[][]; model?: string; readerModel?: string; templateSha256: string; proposalSha256: string; readingSha256: string; /** How many sentences loep took out. */ cut?: number }
  | { status: "stale"; reason: SummaryStaleReason };

export const SUMMARY_WORDS_MAX = 220;
export const SUMMARY_PARAGRAPHS_MIN = 2;
export const SUMMARY_PARAGRAPHS_MAX = 4;

/** Parts of the report a paragraph can rest on besides a defect or a criterion. */
export const SUMMARY_PARTS = {
  status: "de status en de aantallen criteria",
  vastlopen: "wie bij welke kerntaak vastloopt",
  groepen: "welke groepen bezoekers last hebben van welke gebreken",
  "wat-nu": "de gebreken met hun oplossing, de eigenaar en wat nog uit te zoeken is",
  open: "wat het onderzoek niet heeft vastgesteld",
  beperkingen: "de beperkingen van het onderzoek",
} as const;

/** Words that make a failure sound smaller than the report says, or that speak for every visitor at once. */
const SOFTENING = [
  "over het algemeen", "in het algemeen", "grotendeels", "in grote lijnen", "goed toegankelijk", "redelijk toegankelijk", "formeel", "formele", "technisch gezien",
  "niemand", "geen last", "weinig last", "slechts", "alleen maar", "klein gebrek", "kleine gebreken", "kleinigheid", "cosmetisch", "nagenoeg", "vrijwel geheel", "bijna geheel",
  "gering", "geringe", "nauwelijks", "ruimschoots", "de meeste bezoekers", "bijna alle", "bijna iedereen", "prima", "zonder moeite", "eenvoudig te herstellen", "weinig van", "enkele details", "valt mee", "meevalt",
];
/** Words of how the evaluation was made: the reader of the summary does not know them. */
const PROCESS = ["veegronde", "afmaakronde", "rondgang", "beoordelaar", "verifieerder", "afmaker", "verkenner", "agent", "taalmodel", "de run", "bewijspoort"];
/**
 * Words about whether the report is signed. The summary is written before anyone signs and stands
 * in the signed report unchanged; the status next to it says whether it is provisional.
 */
const SIGNING = ["voorlopig", "voorlopige", "een concept", "dit concept", "conceptrapport", "afgetekend", "aftekent", "aftekenen", "aftekening", "ondertekend", "ondertekening"];

/**
 * What the owner does, said as a fact: "de eigenaar herstelt de gebreken". The report advises and
 * the owner has promised nothing; a reader who decides takes such a sentence for a commitment.
 */
const COMMITMENT = /(?<![\p{L}])de\s+(?:eigenaar|site-eigenaar|gemeente|organisatie|beheerder|redactie|leverancier|provincie|dienst|minister|ministerie)\s+(?:herstelt|repareert|verhelpt|lost|zet|pakt|past|voegt|vervangt|maakt|begint|start|gaat|zal|neemt|laat|zorgt|werkt|heeft\s+toegezegd)(?![\p{L}])/iu;

/** A paragraph that tells of a defect says who it hinders: a group as the report names it ("mensen die niet zien"), or "wie" with what they do. */
const PEOPLE = /(?<![\p{L}])(?:mensen|bezoekers|gebruikers|iedereen|wie)(?![\p{L}])/iu;
/** The norm by its name, version and level, as the report gives it: said once, so the reader knows against what the site was held. */
const NORM = /WCAG 2\.2\b[^.]*\bniveau A en AA\b/;

/** Numbers as words: a count the check cannot hold to the report. One that the report writes the same way, as "zes maanden", stays. */
const NUMBER_WORD = /(?<![\p{L}])(twee|drie|vier|vijf|zes|zeven|acht|negen|tien|elf|twaalf|twintig|dertig|veertig|vijftig|honderd|handvol|dozijn|tientallen|honderden|duizenden)(?![\p{L}])(?:\s+([\p{L}]+))?/giu;

/** Sentences end where a capital, a digit or a quote follows: "bijv. het" is no end. */
const SENTENCE_END = /(?<=[.!?])\s+(?=[\p{Lu}\d"'“‘])/u;
const sentencesOf = (text: string): string[] => text.split(SENTENCE_END).filter(Boolean);
/** Abbreviations with a full stop: they break a sentence in two for whoever reads it per sentence, and a reader who does not know them. */
const ABBREVIATION = /(?<![\p{L}])(?:bijv|bv|o\.a|d\.w\.z|m\.b\.t|i\.v\.m|t\.o\.v|z\.s\.m|m\.n|evt|enz|etc|nl|incl|excl|ca|resp)\./iu;

const wordsOf = (text: string): string[] => text.trim().split(/\s+/).filter(Boolean);
const hasPhrase = (text: string, phrase: string): boolean => new RegExp(`(?<![\\p{L}\\p{N}])${phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "iu").test(text);

/** The numbers in a text as someone reads them: "1.400" and "1400" are the same, a year or a percentage too. */
const numbersOf = (text: string): string[] => (text.match(/\d+(?:[.,]\d+)*/g) ?? []).map((number) => number.replace(/[.,](?=\d{3}(?:\D|$))/g, ""));

/** The status letters the evaluation leads to, one per version of WCAG; the same letter twice is one. */
export function summaryStatuses(evaluation: Evaluation): string[] {
  const signed: Evaluation = evaluation.signature === null ? { ...evaluation, signature: { name: "", role: "", organisation: "", signedAt: evaluation.evaluatedAt, statementNl: "", evaluationSha256: "", sealSha256: "" } } : evaluation;
  return [...new Set([complianceStatus(signed, "2.1").status, complianceStatus(signed, "2.2").status])];
}

/** The status letter for one version of WCAG, as it is once the report is signed. */
export function summaryStatusOf(evaluation: Evaluation, version: "2.1" | "2.2"): string {
  const signed: Evaluation = evaluation.signature === null ? { ...evaluation, signature: { name: "", role: "", organisation: "", signedAt: evaluation.evaluatedAt, statementNl: "", evaluationSha256: "", sealSha256: "" } } : evaluation;
  return complianceStatus(signed, version).status;
}

/**
 * Hold a summary to the report it was written from. `reportText` is the text the agent read;
 * `stoppingDefects` are the defects by which a group is stopped at a core task, as the report names them.
 * `ownGroups` is the sentence loep puts in itself for the groups that are stopped: it comes on top of the words the
 * writer has, because a summary that leaves those groups out to stay short leaves out what matters most.
 * Every problem is one line in Dutch that says what is wrong and what to do.
 */
export function validateSummary(proposal: unknown, evaluation: Evaluation, reportText: string, stoppingDefects: readonly string[] = [], ownGroups = ""): string[] {
  const problems: string[] = [];
  const paragraphs = (proposal as SummaryProposal | null)?.paragraphs;
  if (!Array.isArray(paragraphs)) return ['het antwoord heeft geen lijst "paragraphs"'];
  if (paragraphs.length < SUMMARY_PARAGRAPHS_MIN || paragraphs.length > SUMMARY_PARAGRAPHS_MAX) problems.push(`de samenvatting heeft ${paragraphs.length} alinea's; het zijn er ${SUMMARY_PARAGRAPHS_MIN} tot ${SUMMARY_PARAGRAPHS_MAX}`);
  const defects = new Set((evaluation.defects ?? []).map((defect) => defect.id));
  const criteria = new Set(evaluation.criteria.map((criterion) => criterion.id));
  const known = new Set(numbersOf(reportText));
  const used = new Set<string>();
  const toldWithPeople = new Set<string>();
  const toldWithout = new Set<string>();
  let words = 0;
  for (const [index, paragraph] of paragraphs.entries()) {
    const where = `alinea ${index + 1}`;
    const text = typeof paragraph?.textNl === "string" ? paragraph.textNl.trim() : "";
    if (text === "") {
      problems.push(`${where}: geen tekst in textNl`);
      continue;
    }
    words += sentencesOf(text).filter((sentence) => sentence !== ownGroups).reduce((total, sentence) => total + wordsOf(sentence).length, 0);
    if (/[\n\r]/.test(text)) problems.push(`${where}: een alinea is één stuk tekst, zonder regeleinde`);
    if (/[—–]/.test(text)) problems.push(`${where}: gebruik geen gedachtestreepje; maak er twee zinnen van of gebruik een komma`);
    if (/[*#|`_<>[\]]|^\s*[-•]\s/.test(text)) problems.push(`${where}: schrijf lopende tekst, zonder opmaak, lijsttekens of code`);
    const commitment = COMMITMENT.exec(text);
    if (commitment) problems.push(`${where}: "${commitment[0]}" zegt wat de eigenaar doet, alsof dat is toegezegd; het rapport raadt aan en de eigenaar heeft niets beloofd. Schrijf het als advies, zoals "Herstel eerst" of "Het onderzoek raadt aan"`);
    const abbreviation = ABBREVIATION.exec(text);
    if (abbreviation) problems.push(`${where}: schrijf "${abbreviation[0]}" voluit; de lezers kennen de afkorting niet allemaal`);
    if (/[()]/.test(text)) problems.push(`${where}: schrijf zonder haakjes; wat erbij hoort, staat in de zin`);
    if (/https?:\/\/|www\./i.test(text)) problems.push(`${where}: noem geen adres; het rapport noemt de pagina's`);
    const criterion = /\b[1-4]\.\d\.\d{1,2}\b/.exec(text);
    if (criterion) problems.push(`${where}: noem een criterium in woorden, niet met het nummer ${criterion[0]}`);
    for (const phrase of SOFTENING) if (hasPhrase(text, phrase)) problems.push(`${where}: "${phrase}" maakt kleiner wat het rapport zegt, of spreekt voor alle bezoekers; zeg voor welke groep wat geldt`);
    for (const phrase of PROCESS) if (hasPhrase(text, phrase)) problems.push(`${where}: "${phrase}" is een woord van het onderzoek zelf; de lezer kent het niet`);
    for (const phrase of SIGNING) if (hasPhrase(text, phrase)) problems.push(`${where}: "${phrase}" gaat over het tekenen van het rapport; dat staat bij de status en verandert nog, de samenvatting niet`);
    // A number word stands when the report writes the same word before the same noun ("zes maanden"); alone it is a count the check cannot hold.
    for (const match of text.matchAll(NUMBER_WORD)) if (!(match[1]!.toLowerCase() === "acht" && /(?<![\p{L}])in\s+$/iu.test(text.slice(0, match.index))) && (match[2] === undefined || !hasPhrase(reportText, match[0]))) problems.push(`${where}: "${match[0]}" is een aantal in letters dat zo niet in het rapport staat; schrijf het getal in cijfers, zoals het rapport`);
    for (const number of numbersOf(text)) if (!known.has(number)) problems.push(`${where}: het getal ${number} staat niet in het rapport; neem getallen letterlijk over en reken niets uit`);
    const sources = Array.isArray(paragraph.sources) ? paragraph.sources.filter((source): source is string => typeof source === "string") : [];
    if (sources.length === 0) problems.push(`${where}: sources is leeg; noem waar in het rapport de alinea op rust`);
    // A defect is told with who it hinders, once: where it is told, not again where the summary says what to repair first.
    for (const source of sources) if (defects.has(source)) (PEOPLE.test(text) ? toldWithPeople : toldWithout).add(source);
    for (const source of sources) {
      if (!defects.has(source) && !criteria.has(source) && !(source in SUMMARY_PARTS)) problems.push(`${where}: "${source}" in sources is geen gebrek of criterium van dit rapport en geen van ${Object.keys(SUMMARY_PARTS).join(", ")}`);
      used.add(source);
    }
  }
  const nobody = [...toldWithout].filter((id) => !toldWithPeople.has(id));
  if (nobody.length > 0) problems.push(`de samenvatting noemt bij ${nobody.length === 1 ? "het gebrek" : "de gebreken"} ${nobody.join(", ")} niet voor wie het geldt; zeg in een alinea die erop rust welke groep bezoekers het hindert, zoals het rapport dat doet`);
  if (words > SUMMARY_WORDS_MAX) problems.push(`de samenvatting heeft ${words} woorden; het zijn er hooguit ${SUMMARY_WORDS_MAX}`);

  const all = paragraphs.map((paragraph) => (typeof paragraph?.textNl === "string" ? paragraph.textNl : "")).join(" ");
  // The status is the one loep computed, by its letter; another letter is another claim.
  const statuses = summaryStatuses(evaluation).filter((status) => status !== "geen");
  const named = [...all.matchAll(/\bstatus\s+([A-D])\b/gi)].map((match) => match[1]!.toUpperCase());
  for (const letter of named) if (!statuses.includes(letter)) problems.push(`de samenvatting noemt status ${letter}; het rapport komt uit op ${statuses.length > 0 ? `status ${statuses.join(" en ")}` : "geen status"}`);
  // The summary speaks of WCAG 2.2: its status is the one that must be named; the one for 2.1 may be named next to it.
  const tally = evaluation.summary["2.2"];
  const openCount = tally.cantTell + tally.untested;
  const failed = tally.failed > 0;
  const open = openCount > 0;
  const own = summaryStatusOf(evaluation, "2.2");
  if (own !== "geen" && !named.includes(own)) problems.push(`de samenvatting noemt status ${own} niet; zeg welke status uit het rapport volgt`);
  // Status C comes from what was not established, never from how many criteria failed: the sentence that names it says so.
  if (own === "C" && named.includes("C")) {
    const naming = sentencesOf(all).filter((sentence) => /\bstatus\s+C\b/i.test(sentence));
    if (!naming.some((sentence) => /vastgesteld|onderzocht|dekt|(?<![\p{L}])open(?![\p{L}])/iu.test(sentence))) problems.push("de samenvatting zegt niet waardoor de status C is; zeg in de zin met de status dat ze komt door de criteria die niet zijn vastgesteld, niet door het aantal dat niet is gehaald");
  }
  if (!used.has("status")) problems.push('geen alinea rust op "status": de samenvatting zegt of de site voldoet en hoeveel criteria niet zijn gehaald');
  // Whether the site meets the norm is said as the evaluation has it for WCAG 2.2, never rounder.
  if (!NORM.test(all)) problems.push('de samenvatting noemt de norm niet; zeg één keer in een zin "WCAG 2.2 niveau A en AA", zoals het rapport');
  if (failed && !/voldoet niet/i.test(all)) problems.push('het rapport keurt criteria af, en de woorden "voldoet niet" staan niet in de samenvatting; schrijf ze zo, aaneen ("de site voldoet niet aan"), niet als "niet voldoet"');
  // A sentence that says the site meets something says more than the report, unless it denies it, leaves it open, speaks of
  // WCAG 2.1, or uses the name of status B.
  const meets = /(?<![\p{L}])voldoet(?![\p{L}])/iu;
  const older = evaluation.summary["2.1"];
  const olderMeets = older.failed === 0 && older.cantTell + older.untested === 0;
  const notMeeting = olderMeets ? /(?<![\p{L}])(?:niet|open|of)(?![\p{L}])|2\.1/iu : /(?<![\p{L}])(?:niet|open|of)(?![\p{L}])/iu;
  if (failed || open) for (const sentence of sentencesOf(all)) if (meets.test(sentence) && !notMeeting.test(sentence) && !(own === "B" && /voldoet gedeeltelijk/i.test(sentence))) problems.push(`"${sentence.trim()}" zegt dat de site voldoet, en dat draagt het rapport niet`);
  // The two counts the reader decides on are the ones of the evaluation. A count belongs to the words after it:
  // "4 niet gehaald en 5 open" with the two turned around names both numbers and says something else.
  const countBefore = (sentence: string, index: number, wanted: number): string | undefined => numbersOf(sentence.slice(0, index)).filter((number) => number === String(wanted) || (number !== String(tally.total) && number !== "2.2" && number !== "2.1")).at(-1);
  if (failed) {
    const counted = sentencesOf(all).flatMap((sentence) => [...sentence.matchAll(/niet gehaald/gi)].map((match) => countBefore(sentence, match.index, tally.failed)).filter((count): count is string => count !== undefined));
    if (counted.length === 0) problems.push(`de samenvatting zegt niet hoeveel criteria niet zijn gehaald; zet het getal ${tally.failed} vóór de woorden "niet gehaald"`);
    else if (!counted.includes(String(tally.failed))) problems.push(`de samenvatting zegt dat ${counted[0]} criteria niet zijn gehaald; het rapport heeft er ${tally.failed}, ${openCount} open en ${tally.total} in totaal`);
  }
  const openWord = /vastgesteld|(?<![\p{L}])open(?![\p{L}])/giu;
  const saysOpen = sentencesOf(all).some((sentence) => [...sentence.matchAll(openWord)].some((match) => countBefore(sentence, match.index, openCount) === String(openCount)));
  if (open && !saysOpen) problems.push(`de samenvatting noemt niet dat ${openCount} criteria niet zijn vastgesteld; zet het getal ${openCount} vóór de woorden "niet vastgesteld" of "open"`);
  // An open criterion stays open: the summary says what was not established.
  if (open && !used.has("open")) problems.push('het rapport heeft open criteria; een alinea zegt wat niet is vastgesteld, met "open" in sources');
  // A group that is stopped at a core task is the first thing a reader must hear.
  const stopping = new Set(stoppingDefects);
  if (stopping.size > 0 && ![...used].some((source) => stopping.has(source))) problems.push(`een groep bezoekers loopt vast bij een kerntaak; een alinea noemt dat, met in sources het gebrek waardoor (${[...stopping].slice(0, 4).join(", ")})`);
  return problems;
}

/** The sentences of a summary as the second reader gets them, in order. */
export const readingSentences = (proposal: SummaryProposal): string[] => proposal.paragraphs.flatMap((paragraph) => sentencesOf(paragraph.textNl.trim()));

/** What loep writes itself in a summary that lost a sentence; an empty text is left out. */
export interface SummaryOwnText {
  /** Whether the site meets the norm, the counts and the status. */
  outcome: string;
  /** At how many core tasks a group is stopped. */
  stopped: string;
  /** Which groups that are. */
  groups: string;
}

/** A sentence that opens by pointing at the one before it. */
const OPENS_BACK = /^(?:ook|daar\p{L}*|hier\p{L}*|dat|dit|die|deze|dezelfde|diezelfde|hetzelfde|zij|ze|beide|allebei|bovendien|toch|maar|zo|zulke)(?!\p{L})/iu;
/** Words that point back from anywhere in a sentence. "Daar" does so only in the main clause: after a comma it can mean the part before it. */
const POINTS_BACK = /(?<!\p{L})(?:dezelfde|diezelfde|hetzelfde)(?!\p{L})|^[^,;:]*(?<!\p{L})(?:daar|hier|daardoor|hierdoor)(?!\p{L})/iu;
const pointsBack = (sentence: string): boolean => OPENS_BACK.test(sentence) || POINTS_BACK.test(sentence);
const LEANING_NL = "Deze zin verwees naar een zin die eruit ging.";

/**
 * The summary without the sentences a second reader did not find in the report; null when what is left is no summary.
 * A sentence can be one the summary must have, such as the one that says why the status is C. The paragraph it stood in
 * then makes way for `own.outcome`, which loep writes from the evaluation. Where a paragraph about who is stopped at a
 * core task loses a sentence, `own.stopped` and `own.groups` take its place, each once in the whole summary: no script
 * sees whether the lost sentence was the one that said so. A sentence right behind it that points back ("Ook ... daar",
 * "met diezelfde omweg") goes along, because what it points at is gone. The first sentence of the next paragraph stays as
 * it is: "Daarna wegen ... het zwaarst" says something else without "Daarna". A sentence that leans on the lost one
 * without such a word is not seen here. The result is a new text: it goes through the check and to a new reader like any
 * other.
 */
export function cutSummary(proposal: SummaryProposal, refuted: readonly { n: number; sentence: string; noteNl: string }[], evaluation: Evaluation, reportText: string, stoppingDefects: readonly string[], own: SummaryOwnText): SummaryProposal | null {
  const out = new Map(refuted.map((entry) => [entry.n, entry.noteNl]));
  const earlier = Array.isArray(proposal.cut) ? proposal.cut : [];
  // What a reader refused does not come back, also not when loep wrote it.
  const refused = new Set([...earlier, ...refuted].map((entry) => entry.sentence));
  const without = (ownOutcome: boolean, withLeaning: boolean): SummaryProposal => {
    let n = 0;
    const leaning: { sentence: string; noteNl: string }[] = [];
    const split = proposal.paragraphs.map((paragraph) => {
      let behindCut = false;
      // null: a sentence stood here and is gone.
      const sentences = sentencesOf(paragraph.textNl.trim()).map((sentence) => {
        const leans = withLeaning && behindCut && pointsBack(sentence);
        const isRefuted = out.has(++n);
        if (leans && !isRefuted) leaning.push({ sentence, noteNl: LEANING_NL });
        behindCut = isRefuted || leans;
        return behindCut ? null : sentence;
      });
      return { paragraph, sentences };
    });
    const standing = split.flatMap(({ sentences }) => sentences.filter((sentence) => sentence !== null));
    // "Bij 1 van de 8 kerntaken" with what follows: the writer may say the same in a longer sentence.
    const [countOfTasks] = own.stopped.split(" loopt ");
    const pending = [
      ...(standing.some((sentence) => sentence.startsWith(countOfTasks!) && /(?<!\p{L})vast(?!\p{L})/u.test(sentence)) ? [] : [own.stopped]),
      ...(standing.includes(own.groups) ? [] : [own.groups]),
    ].filter((sentence) => sentence !== "" && !refused.has(sentence));
    const paragraphs = split.flatMap(({ paragraph, sentences }) => {
      if (!sentences.includes(null)) return [paragraph];
      const replaced = ownOutcome && paragraph.sources.includes("status");
      const stopped = paragraph.sources.some((source) => source === "vastlopen" || stoppingDefects.includes(source)) ? pending.splice(0) : [];
      const at = sentences.indexOf(null);
      const kept = (part: (string | null)[]): string[] => (replaced ? [] : part.filter((sentence) => sentence !== null));
      const text = [...(replaced ? [own.outcome] : []), ...kept(sentences.slice(0, at)), ...stopped, ...kept(sentences.slice(at))].join(" ");
      if (text === "") return [];
      return [{ textNl: text, sources: [...new Set([...paragraph.sources, ...(replaced ? ["open"] : []), ...(stopped.length > 0 ? ["vastlopen"] : [])])] }];
    });
    return { ...proposal, paragraphs, cut: [...earlier, ...refuted.map(({ sentence, noteNl }) => ({ sentence, noteNl })), ...leaning] };
  };
  // A text that did not change would go round for ever: a reader refused a sentence loep wrote itself.
  const before = proposal.paragraphs.map((paragraph) => paragraph.textNl.trim()).join("\n");
  // The best text first. What the check does not let through, such as too many words, gives way: first loep's own outcome
  // comes in, then the sentence that points back stays. The groups never give way.
  const candidates = [true, false].flatMap((withLeaning) => [false, true].map((ownOutcome) => without(ownOutcome, withLeaning)));
  return candidates.find((candidate) => candidate.paragraphs.map((paragraph) => paragraph.textNl).join("\n") !== before && validateSummary(candidate, evaluation, reportText, stoppingDefects, own.groups).length === 0) ?? null;
}

const QUOTE_MIN = 12;
const QUOTE_WORDS_MIN = 3;
/** A piece of the report points at a place: a paragraph at most, never a chapter. */
const QUOTE_MAX = 300;
/** How many sentences one piece of the report may carry: a line that carries everything carries nothing. */
const QUOTE_USES_MAX = 2;
const flat = (text: string): string => text.replace(/\s+/g, " ").trim();
/** What a sentence and a piece of the report can have in common: numbers, and the first letters of every longer word, so "parkeren" meets "parkeerterrein". */
const stemsOf = (text: string): Set<string> => new Set([...numbersOf(text), ...(text.toLowerCase().match(/[\p{L}]{5,}/gu) ?? []).map((word) => word.slice(0, 5))]);

/**
 * Hold a reading to the summary and the report: every sentence has a verdict, a sentence the report
 * carries comes with text that is literally in the report, one it does not carry says why.
 * `problems` are faults in the reading itself; `refuted` are the sentences the reader did not find in the report.
 */
export function validateReading(reading: unknown, sentences: readonly string[], reportText: string): { problems: string[]; refuted: { n: number; sentence: string; noteNl: string }[] } {
  const problems: string[] = [];
  const refuted: { n: number; sentence: string; noteNl: string }[] = [];
  const entries = (reading as SummaryReading | null)?.sentences;
  if (!Array.isArray(entries)) return { problems: ['het antwoord heeft geen lijst "sentences"'], refuted };
  const report = flat(reportText);
  const seen = new Set<number>();
  const places: { n: number; from: number; to: number }[] = [];
  for (const entry of entries) {
    const n = entry?.n;
    if (!Number.isInteger(n) || n < 1 || n > sentences.length) {
      problems.push(`zin ${String(n)} bestaat niet; de samenvatting heeft de zinnen 1 tot en met ${sentences.length}`);
      continue;
    }
    if (seen.has(n)) problems.push(`zin ${n} staat er twee keer`);
    seen.add(n);
    // The reader repeats the sentence it judged: a verdict on another text than the one that stands is no verdict on this one.
    if (typeof entry.sentence !== "string" || flat(entry.sentence) !== flat(sentences[n - 1]!)) problems.push(`zin ${n}: "sentence" is niet de zin die er nu staat; neem de zin letterlijk over uit de opdracht en oordeel over die zin`);
    if (entry.verdict === "gedragen") {
      const quotes = Array.isArray(entry.quotes) ? entry.quotes.filter((quote): quote is string => typeof quote === "string" && quote.trim() !== "") : [];
      if (quotes.length === 0) problems.push(`zin ${n}: gedragen, maar zonder stuk uit het rapport in quotes`);
      const wanted = stemsOf(sentences[n - 1]!);
      let shared = 0;
      for (const quote of quotes) {
        const text = flat(quote);
        const at = report.indexOf(text);
        if (text.length < QUOTE_MIN || (text.match(/[\p{L}]{2,}/gu) ?? []).length < QUOTE_WORDS_MIN) problems.push(`zin ${n}: "${text}" is te kort om een plek in het rapport aan te wijzen; geef een stuk van minstens ${QUOTE_WORDS_MIN} woorden`);
        else if (text.length > QUOTE_MAX) problems.push(`zin ${n}: een stuk van ${text.length} tekens wijst geen plek aan; geef de zin of de paar zinnen waar het staat, hooguit ${QUOTE_MAX} tekens`);
        else if (at < 0) problems.push(`zin ${n}: "${text.slice(0, 80)}" staat niet letterlijk in het rapport; kopieer het stuk uit het rapport`);
        else places.push({ n, from: at, to: at + text.length });
        shared = Math.max(shared, [...stemsOf(text)].filter((stem) => wanted.has(stem)).length);
      }
      // A sentence in other words than the report shares none with its piece: then the reader says in a line why it follows.
      // Whether it follows, no script can see.
      if (quotes.length > 0 && shared === 0 && wanted.size > 0 && (typeof entry.noteNl !== "string" || entry.noteNl.trim() === "")) problems.push(`zin ${n}: het stuk in quotes deelt geen woord of getal met de zin; zeg in noteNl in één zin waarom de zin eruit volgt, of noem de zin niet-gedragen`);
    } else if (entry.verdict === "niet-gedragen") {
      const noteNl = typeof entry.noteNl === "string" ? entry.noteNl.trim() : "";
      if (noteNl === "") problems.push(`zin ${n}: niet-gedragen, maar noteNl zegt niet wat er niet klopt`);
      refuted.push({ n, sentence: sentences[n - 1]!, noteNl });
    } else problems.push(`zin ${n}: verdict is "gedragen" of "niet-gedragen"`);
  }
  // One place carries at most two sentences, however it is cut out: pieces that mostly overlap are one place.
  for (const place of places) {
    const same = new Set(places.filter((other) => Math.min(place.to, other.to) - Math.max(place.from, other.from) > Math.min(place.to - place.from, other.to - other.from) / 2).map((other) => other.n));
    if (same.size > QUOTE_USES_MAX && place.n === Math.min(...same)) problems.push(`de zinnen ${[...same].sort((a, b) => a - b).join(", ")} rusten op dezelfde plek in het rapport ("${report.slice(place.from, place.from + 60)}…"); een plek draagt hooguit ${QUOTE_USES_MAX} zinnen`);
  }
  const missing = sentences.map((_sentence, index) => index + 1).filter((n) => !seen.has(n));
  if (missing.length > 0) problems.push(`${missing.length === 1 ? "zin" : "de zinnen"} ${missing.join(", ")} ${missing.length === 1 ? "heeft" : "hebben"} geen oordeel`);
  return { problems, refuted };
}

export function clearSummary(evaluation: Evaluation): void {
  delete evaluation.executiveSummary;
}
