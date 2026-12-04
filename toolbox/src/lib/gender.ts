/*
 * A person in general is not "hij" (#727). The tasks say so to the agents that write the report, and the
 * repository test holds the fixed text to it. An agent can still slip; this finds the sentences after the
 * report is written, so a release sees them before a person reads the report. It notes, it does not refuse:
 * a "hij" can point at a thing, as in "de knop die hij niet bereikt", and that sentence is noted too. A note
 * that costs a second read is cheaper than a gender that stays in a report.
 * Only a person from an earlier sentence gives way, to a thing that stands nearest before the pronoun or to a
 * thing or an agent that starts the sentence (#896): a warning that fires on every button teaches the signer
 * to ignore it.
 */

/** The words that name a person in general: the reader, the visitor, the user, the owner, and "wie" or "iemand" for any of them. */
export const GENERIC_PERSON = /\b(bezoekers?|lezers?|gebruikers?|eigenaars?|onderzoekers?|iemand|wie)\b/i;

/**
 * The nouns of a thing that a "hem" or "hij" in a report points at more often than at a person: "zet hem in een
 * menuknop" is the button. Only "de" words: "hij" and "hem" never stand for "het zoekveld" or "het menu", so a
 * neuter thing leaves the person of the sentence before as what the pronoun points at. A word counts when it ends
 * in one of these, so "accountknop" and "zoekbalk" are a thing too, and "flink" is not a link.
 */
const THING = /(?:knop|(?<!f)link|pagina|lijst|balk|tabel|afbeelding|foto|banner|carrousel|video|tooltip|schuifregelaar|dialoog|kop|melding)$/i;

/** Who a sentence can start with and that "hij" then points at, though it is no person: "Elke agent ... op welk model hij draaide". */
const ACTOR = /(?:agent|browser|schermlezer|toolbox)$/i;

/** The words that start a noun phrase of a "de" word, or of any word: "het" is left out, since a "het" word is never "hij" or "hem". */
const DETERMINER = /^(?:de|een|elke|iedere|geen)$/i;

/**
 * Whether a thing, not a person from an earlier sentence, is what "hij" or "hem" points at: the noun phrase
 * nearest before the pronoun names a thing, or the sentence starts with a thing or an agent as its subject.
 * Any thing somewhere in the sentence is not enough: in a report nearly every sentence names a button or a
 * page, and "Bij het veld voor de naam weet hij niet wat hij moet invullen" is still the visitor.
 */
function thingBefore(before: string): boolean {
  const words = before.split(/[^\p{L}-]+/u).filter((word) => word !== "");
  const starts = words.flatMap((word, index) => (DETERMINER.test(word) ? [index] : []));
  if (starts.length === 0) return false;
  const nearest = words.slice(starts.at(-1)! + 1, starts.at(-1)! + 4);
  if (nearest.some((word) => THING.test(word))) return true;
  if (starts[0] !== 0) return false;
  const subject = words.slice(1, 4);
  return subject.some((word) => THING.test(word) || ACTOR.test(word));
}

/** The plural forms: those ask the verb "zijn" in "de bezoekers zijn tevreden", so "zijn" after them is no possessive. */
const PLURAL_PERSON = /\b(?:bezoekers|lezers|gebruikers|eigenaars|onderzoekers)\b/i;

/** What the note quotes at most: enough to search the report for, not a paragraph of it. */
const QUOTE = 200;

/** A sentence that gives a person in general a gender, with the word it does that with. */
export interface GenderedHit {
  /** "hij", "hem" or "zijn". */
  word: string;
  sentence: string;
  /** The line of the text, counting from 1. */
  line: number;
  /** In a report: the finding whose text it is, when the sentence stands under a finding heading. */
  finding?: string;
}

export interface GenderedOptions {
  /** A sentence the caller lets stay, for example because the pronoun points at a thing there. */
  allow?: (hit: GenderedHit) => boolean;
  /**
   * Read the text as a report: a person named in an earlier paragraph of the same finding counts too, the
   * titles and the cells of the tables are prose of their own, and the field names of the cards
   * ("Wat is er mis: ...") are no prose.
   */
  report?: boolean;
}

/** A line of the report that a person reads as a title, not as a paragraph: it carries no prose and it does not start one. */
const LABEL = /^\s*(?:\*\*[^*]+\*\*|<a id=[^>]*>\s*)\s*$/;

/** The marker of a bullet: it is no prose, and the sentence after it is. */
const BULLET = /^\s*[-*]\s+/;

/** The field names with which a bullet of a card starts. Only these are no prose; any other word before the colon is prose. */
const FIELD = /^(?:Ernst|Eigenaar|Onderdeel|Raakt een element van de leverancier|Pagina's|Kerntaak|Gebrek|Controle|Wat is er mis|Wie heeft er last van|Oplossing|Waar):\s*/;

/** Words after which "zijn" is the verb: "het kan zijn dat", "zijn niet", "er zijn". */
const VERB_AFTER = /^\W*(?:dat|er|niet|geen|ook|nog|al|wel|zo|nu|te|van|in|op|aan|bij|voor|met|door|uit|over|toe|mee|het|de|een|hier|daar|dan|dus|altijd|nooit|vaak|soms|klaar|bezig|vrij|nodig)\b/i;
/** Words right before which "zijn" belongs to the subject: "niet zijn opgelost", "er zijn", "deze zijn", "ze zijn". A plural person is caught on its own. */
const VERB_BEFORE = /\b(?:er|ze|we|jullie|deze|niet|geen)\s*$/i;

/** A sentence that begins with "Zijn" and a word: after a sentence about a person, that is the possessive ("Zijn naam staat er niet"). */
const ZIJN_AT_START = /^\s*Zijn\s/;

/** The quote of a sentence as the note gives it: cut at a word, so that a sentence too long for a line still reads as one. */
export const quoteNl = (sentence: string): string => (sentence.length <= QUOTE ? sentence : `${sentence.slice(0, QUOTE).replace(/\s+\S*$/, "")}…`);

/** Whether the text names a person in general as prose: the field name of a card, which a colon follows, is not a person. */
function namesPerson(text: string): boolean {
  return personsIn(text).length > 0;
}

/** The persons that a sentence names in general, in the order of the sentence, with where each starts. */
function personsIn(text: string): { index: number; length: number }[] {
  return [...text.matchAll(new RegExp(GENERIC_PERSON.source, "gi"))]
    .filter((match) => !/^:/.test(text.slice((match.index ?? 0) + match[0].length)))
    .map((match) => ({ index: match.index ?? 0, length: match[0].length }));
}

/**
 * The word with which a sentence gives a person a gender, or null. A person of "hij" or "hem" counts when it
 * stands earlier in the sentence or, in a report, in an earlier paragraph of the same finding (`person`).
 * "Zijn" counts only after a singular person in its own sentence: the verb is far more common than the
 * possessive, it comes after a plural person ("de bezoekers zijn"), after "niet", "er" or "ze", or at the
 * start of a sentence that follows one about a person ("Dat zijn aanwijzingen").
 */
function genderedWord(sentence: string, person: boolean): string | null {
  const persons = personsIn(sentence);
  for (const pronoun of sentence.matchAll(/\b(hij|hem)\b/gi)) {
    if (persons.some((match) => match.index < pronoun.index)) return pronoun[1]!.toLowerCase();
    // A person from an earlier sentence gives way to a thing that the sentence itself puts nearer to the
    // pronoun: "Houd de accountknop binnen het venster of zet hem in een menuknop".
    if (person && !thingBefore(sentence.slice(0, pronoun.index))) return pronoun[1]!.toLowerCase();
  }
  for (const zijn of sentence.matchAll(/\bzijn\b/gi)) {
    const earlier = persons.some((match) => match.index < zijn.index);
    // Zonder persoon vóór "zijn" telt alleen een zin die ermee begint: in een alinea na een zin over die
    // persoon is dat het bezittelijk voornaamwoord ("Zijn naam staat er niet"), terwijl "Dat zijn aanwijzingen"
    // buiten blijft.
    if (!earlier && !(person || persons.length > 0)) continue;
    if (!earlier && !ZIJN_AT_START.test(sentence)) continue;
    if (PLURAL_PERSON.test(sentence)) continue;
    if (VERB_AFTER.test(sentence.slice(zijn.index + zijn[0].length))) continue;
    if (VERB_BEFORE.test(sentence.slice(0, zijn.index))) continue;
    return "zijn";
  }
  return null;
}

/**
 * The sentences of a text that call a person in general "hij", "hem" or "zijn", with the line they stand on.
 * Without `report` a line is one paragraph: a pronoun is looked for in its own sentence and in the sentences
 * before it on the same line, which keeps a "hij" over a thing from every line after a "wie" out of the list.
 * With `report` a person stays the person of what follows, also in the next paragraph, until a heading starts
 * another part. The title of a heading and the cells of a table are prose of their own and carry no person
 * from around them; the field names of the cards ("Wat is er mis: ...") are no prose and are not read as one.
 */
export function genderedLines(text: string, options: GenderedOptions = {}): GenderedHit[] {
  const found: GenderedHit[] = [];
  let person = false;
  let finding: string | undefined;
  text.split("\n").forEach((raw, index) => {
    if (!options.report) {
      let here = false;
      for (const sentence of raw.split(/(?<=[.!?])\s+/)) {
        const word = genderedWord(sentence, here);
        if (word !== null) found.push({ word, sentence: quoteNl(sentence.trim()), line: index + 1 });
        if (namesPerson(sentence)) here = true;
      }
      return;
    }
    const heading = /^\s*(#{1,6})\s+(.*)$/.exec(raw);
    if (heading) {
      // A heading starts another part: the person of the part before is no longer the person of this one.
      person = false;
      const words = heading[2]!.trim().split(/\s+/);
      finding = heading[1]!.length === 6 ? words[0] : undefined;
      const title = heading[1]!.length === 6 ? words.slice(1).join(" ") : heading[2]!.trim();
      const word = genderedWord(title, false);
      if (word !== null) found.push({ word, sentence: quoteNl(title), line: index + 1, ...(finding ? { finding } : {}) });
      return;
    }
    if (LABEL.test(raw)) return;
    if (/^\s*\|/.test(raw)) {
      // A table row is prose per cell, and a cell is no paragraph: it starts without a person before it.
      for (const cell of raw.split(/(?<!\\)\|/)) {
        const sentence = cell.trim();
        const word = sentence === "" ? null : genderedWord(sentence, false);
        if (word !== null) found.push({ word, sentence: quoteNl(sentence), line: index + 1, ...(finding ? { finding } : {}) });
      }
      return;
    }
    let here = person;
    for (const sentence of raw.replace(BULLET, "").replace(FIELD, "").split(/(?<=[.!?])\s+/)) {
      const word = genderedWord(sentence, here);
      if (word !== null) found.push({ word, sentence: quoteNl(sentence.trim()), line: index + 1, ...(finding ? { finding } : {}) });
      if (namesPerson(sentence)) here = true;
    }
    person = here;
  });
  return found.filter((hit) => options.allow?.(hit) !== true);
}

/** The sentences only, without the line and the finding: `genderedLines` with less to hold. */
export const genderedSentences = (text: string, options: GenderedOptions = {}): string[] => genderedLines(text, options).map((hit) => hit.sentence);

/** What `render` says about the report before it is handed over: the sentences, with the finding they stand in. */
export function readerNotesNl(markdown: string): string[] {
  return genderedLines(markdown, { report: true })
    .filter((hit) => hit.sentence !== "")
    .map((hit) => `de rapporttekst noemt een persoon in het algemeen "${hit.word}"${hit.finding ? ` (bevinding ${hit.finding})` : ""}: ${hit.sentence}`);
}
