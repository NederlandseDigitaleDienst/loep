/*
 * A person in general is not "hij" (#727). The tasks say so to the agents that write the report, and the
 * repository test holds the fixed text to it. An agent can still slip; this finds the sentences after the
 * report is written, so a release sees them before a person reads the report. It notes, it does not refuse:
 * "hij" can point at a thing, as in "de knop die hij niet bereikt".
 */

/** The words that name a person in general: the reader, the visitor, the user, the owner, and "wie" or "iemand" for any of them. */
export const GENERIC_PERSON = /\b(bezoekers?|lezers?|gebruikers?|eigenaars?|onderzoekers?|iemand|wie)\b/i;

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
   * Read the text as a report: a person named in an earlier paragraph of the same finding counts too, and the
   * field names of the cards ("Wat is er mis: ...") are no prose.
   */
  report?: boolean;
}

/** A line of the report that a person reads as a title, not as a paragraph: it carries no prose and it does not start one. */
const LABEL = /^\s*(?:\*\*[^*]+\*\*|<a id=[^>]*>\s*)\s*$/;

/** A bullet of a card starts with the name of its field: "Wie heeft er last van: ...". The field name is no prose. */
const FIELD = /^\s*[-*]\s+[^:*\n]{1,60}:\s*/;

/** Words after which "zijn" is the verb: "het kan zijn dat", "zijn niet", "er zijn". */
const VERB_AFTER = /^\W*(?:dat|er|niet|geen|ook|nog|al|wel|zo|nu|te|van|in|op|aan|bij|voor|met|door|uit|over|toe|mee|het|de|een|hier|daar|dan|dus|altijd|nooit|vaak|soms|klaar|bezig|vrij|nodig)\b/i;
/** Words before which "zijn" is the verb: a plural subject ("de gebruikers zijn"), a negation ("nog niet zijn opgelost") or "die zijn". */
const VERB_BEFORE = /\b(?:er|die|deze|dat|ze|we|jullie|bezoekers|lezers|gebruikers|eigenaars|onderzoekers|mensen|personen|niet|nog|al|dan|vaak|altijd|nooit|soms|ook|wel|hier|daar)\s*$/i;
/** A thing that comes between the person and the pronoun: "ziet de knop niet, want hij is verborgen" is about the knop. */
const A_THING = /\b(?:de|het|een|deze|dit)\s+\w/i;

/** The quote of a sentence as the note gives it: cut at a word, so that a sentence too long for a line still reads as one. */
export const quoteNl = (sentence: string): string => (sentence.length <= QUOTE ? sentence : `${sentence.slice(0, QUOTE).replace(/\s+\S*$/, "")}…`);

/**
 * The word with which a sentence gives a person a gender, or null. A person counts when it stands earlier in
 * the sentence or, in a report, in an earlier paragraph of the same finding (`person`).
 * "Zijn" counts only after a person in the same sentence, because the verb is far more common than the
 * possessive, and a pronoun after a thing that the sentence names in between may be about that thing.
 */
function genderedWord(sentence: string, person: boolean): string | null {
  const persons = [...sentence.matchAll(new RegExp(GENERIC_PERSON.source, "gi"))].filter((match) => !/^:/.test(sentence.slice(match.index + match[0].length)));
  for (const pronoun of sentence.matchAll(/\b(hij|hem)\b/gi)) {
    const before = persons.filter((match) => match.index < pronoun.index);
    if (before.length === 0 && !person) continue;
    const last = before.at(-1);
    const from = last ? last.index + last[0].length : 0;
    if (last && A_THING.test(sentence.slice(from, pronoun.index))) continue;
    if (before.length === 0 && A_THING.test(sentence.slice(0, pronoun.index))) continue;
    return pronoun[1]!.toLowerCase();
  }
  for (const zijn of sentence.matchAll(/\bzijn\b/gi)) {
    if (!persons.some((match) => match.index < zijn.index)) continue;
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
 * another part; the field names of the cards ("Wat is er mis: ...") are no prose and are not read as one.
 */
export function genderedLines(text: string, options: GenderedOptions = {}): GenderedHit[] {
  const found: GenderedHit[] = [];
  let person = false;
  let finding: string | undefined;
  text.split("\n").forEach((raw, index) => {
    if (!options.report) {
      const sentences = raw.split(/(?<=[.!?])\s+/);
      let here = false;
      for (const sentence of sentences) {
        const word = genderedWord(sentence, here);
        if (word !== null) found.push({ word, sentence: quoteNl(sentence.trim()), line: index + 1 });
        if (GENERIC_PERSON.test(sentence)) here = true;
      }
      return;
    }
    const heading = /^\s*(#{1,6})\s+(.*)$/.exec(raw);
    if (heading) {
      // A heading starts another part: the person of the part before is no longer the person of this one.
      person = false;
      finding = heading[1]!.length === 6 ? heading[2]!.trim().split(/\s+/)[0] : undefined;
      return;
    }
    if (LABEL.test(raw) || /^\s*\|/.test(raw)) return;
    const line = raw.replace(FIELD, "");
    let here = person;
    for (const sentence of line.split(/(?<=[.!?])\s+/)) {
      const word = genderedWord(sentence, here);
      if (word !== null) found.push({ word, sentence: quoteNl(sentence.trim()), line: index + 1, ...(finding ? { finding } : {}) });
      if (GENERIC_PERSON.test(sentence)) here = true;
    }
    person = here;
  });
  return found.filter((hit) => options.allow?.(hit) !== true);
}

/** The sentences only, without the line and the finding: `genderedLines` with less to hold. */
export const genderedSentences = (text: string, options: GenderedOptions = {}): string[] => genderedLines(text, options).map((hit) => hit.sentence);

/** What `render` says about such a sentence, one line per sentence; empty when the report is clean. */
export function readerNotesNl(markdown: string): string[] {
  return genderedLines(markdown, { report: true })
    .filter((hit) => hit.sentence !== "")
    .map((hit) => `de rapporttekst noemt een persoon in het algemeen "${hit.word}"${hit.finding ? ` (bevinding ${hit.finding})` : ""}: ${hit.sentence}`);
}
