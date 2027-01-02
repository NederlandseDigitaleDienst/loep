/**
 * Links and buttons whose few words are in another language than the page (WCAG 3.1.2). The language detectors
 * say nothing under five words, so "English" and "Read more" on a Dutch page came into no list and depended on a judge who
 * happened to see them. What is recognised here is small and fixed: the name of a language in that
 * language, and the first words of an instruction that is no Dutch. Titles ("Privacy Policy", "About us")
 * are left out, as the procedure lets those pass as names.
 */

export interface ForeignName {
  /** ISO 639-1 code of every language the text is in. */
  languages: string[];
  because: "taalnaam" | "aansporing";
}

/** Lower case, without accents, as words. Arabic, Cyrillic and the like stay as they are. */
const wordsOf = (text: string): string[] => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().match(/[\p{L}\p{M}]+/gu) ?? [];

/** What a language calls itself, as it stands in a language menu. Papiamentu and Kurdish have more than one spelling. */
const OWN_NAMES: Record<string, string[]> = {
  nl: ["Nederlands"],
  en: ["English"],
  de: ["Deutsch"],
  fr: ["Français"],
  fy: ["Frysk"],
  es: ["Español", "Castellano"],
  it: ["Italiano"],
  pt: ["Português"],
  pl: ["Polski"],
  ro: ["Română"],
  hu: ["Magyar"],
  cs: ["Čeština"],
  sk: ["Slovenčina"],
  hr: ["Hrvatski"],
  lt: ["Lietuvių"],
  da: ["Dansk"],
  sv: ["Svenska"],
  fi: ["Suomi"],
  tr: ["Türkçe"],
  ku: ["Kurdî", "Kurmancî"],
  so: ["Soomaali"],
  pap: ["Papiamentu", "Papiamento"],
  bg: ["Български"],
  ru: ["Русский"],
  uk: ["Українська"],
  el: ["Ελληνικά"],
  ar: ["العربية", "عربي"],
  fa: ["فارسی"],
  ti: ["ትግርኛ"],
  zh: ["中文", "简体中文", "繁體中文"],
  ja: ["日本語"],
};
const LANGUAGE_OF = new Map(Object.entries(OWN_NAMES).flatMap(([language, names]) => names.map((name) => [wordsOf(name).join(" "), language] as const)));
/** A language as an adjective: only with one of the words below next to it, as "Deutsche Version". */
const ADJECTIVES = new Map([["deutsche", "de"], ["francaise", "fr"], ["espanola", "es"], ["italiana", "it"]]);
/** What may stand next to the name of a language without making it a name of something else, as "Cambridge English" would be. */
const BESIDE = new Set(["in", "this", "page", "read", "view", "the", "version", "website", "site", "translation", "translate", "to", "switch", "information", "auf", "en", "diese", "seite", "versione"]);
const isCode = (word: string): boolean => /^[a-z]{2}$/.test(word);

/** How an instruction in another language starts. None of them is usual in Dutch, as "log in", "download" and "feedback" are. */
const INSTRUCTIONS: Record<string, string[]> = {
  en: [
    "read more", "read the", "read this", "learn more", "find out", "more information", "more about", "click here", "skip to", "sign up", "sign in", "go to", "go back", "back to", "view all", "view more", "see all", "see more",
    "show all", "show more", "show less", "load more", "contact us", "follow us", "share this", "subscribe to", "get in touch", "watch the", "download the", "open the", "close the", "apply now", "search for",
  ],
  de: ["mehr erfahren", "mehr lesen", "mehr anzeigen", "weiterlesen", "hier klicken", "zum inhalt", "zuruck zu"],
  fr: ["en savoir plus", "lire la suite", "voir plus", "cliquez ici", "retour a", "plus d informations", "aller au contenu"],
};

/** At most this many words: a longer text is for the detectors. */
export const MAX_NAME_WORDS = 6;

/** The languages a short text is in when that can be said without guessing; null otherwise, which is no proof that it is in the language of the page. */
export function foreignName(text: string): ForeignName | null {
  const words = wordsOf(text);
  if (words.length === 0 || words.length > MAX_NAME_WORDS) return null;
  const languages = words.map((word) => LANGUAGE_OF.get(word) ?? (words.length > 1 ? ADJECTIVES.get(word) : undefined));
  const named = [...new Set(languages.filter((language): language is string => language !== undefined))];
  if (named.length > 0 && words.every((word, index) => languages[index] !== undefined || BESIDE.has(word) || isCode(word))) return { languages: named, because: "taalnaam" };
  const line = `${words.join(" ")} `;
  const found = Object.entries(INSTRUCTIONS).find(([, starts]) => starts.some((start) => line.startsWith(`${start} `)));
  return found ? { languages: [found[0]], because: "aansporing" } : null;
}
