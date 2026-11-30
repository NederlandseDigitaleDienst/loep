/*
 * A person in general is not "hij" (#727). The tasks say so to the agents that write the report, and the
 * repository test holds the fixed text to it. An agent can still slip; this finds the sentences after the
 * report is written, so a release sees them before a person reads the report. It notes, it does not refuse:
 * "hij" can point at a thing, as in "de knop die hij niet bereikt".
 */

/** The words that name a person in general: the reader, the visitor, the user, the owner, and "wie" or "iemand" for any of them. */
export const GENERIC_PERSON = /\b(bezoekers?|lezers?|gebruikers?|eigenaars?|onderzoekers?|iemand|wie)\b/i;

/** The pronouns that give such a person a gender. "zijn" is also a verb, so only its possessive forms count. */
export const GENDERED = /\b(hij|hem)\b|\bzijn (eigen|handen)\b|\bwie zijn\b/i;

/**
 * The sentences of a text that call a person in general "hij", "hem" or "zijn": a pronoun after such a
 * person in the same or an earlier sentence of the same line. One line is one paragraph here, so a pronoun
 * that looks back to the paragraph before it is not found; that keeps a "hij" over a thing from every
 * paragraph after a "wie" out of the list.
 */
export function genderedSentences(text: string, allow?: (sentence: string) => boolean): string[] {
  const found: string[] = [];
  for (const line of text.split("\n")) {
    const sentences = line.split(/(?<=[.!?])\s+/);
    sentences.forEach((sentence, at) => {
      if (!GENDERED.test(sentence) || !sentences.slice(0, at + 1).some((before) => GENERIC_PERSON.test(before))) return;
      if (allow?.(sentence) === true) return;
      const trimmed = sentence.trim();
      if (trimmed !== "") found.push(trimmed.slice(0, 200));
    });
  }
  return found;
}

/** What `render` says about such a sentence, one line per sentence; empty when the report is clean. */
export function readerNotesNl(markdown: string): string[] {
  return genderedSentences(markdown).map((sentence) => `de rapporttekst noemt een persoon in het algemeen "hij" of "hem": ${sentence}`);
}
