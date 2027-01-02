import type { Page } from "playwright";
import { call } from "../browser/call.ts";
import { foreignName, MAX_NAME_WORDS, type ForeignName } from "../lib/foreign-names.ts";
import { languageOfPieces, MIN_WORDS, type LanguageVerdict } from "./methods/lang.ts";

/** One piece of text with the language that holds for it in the code and what the two detectors found. */
export interface LanguagePieceFound {
  /** "alt", "aria-label", "title", "aria-description", "svg-title", "value", "placeholder", or "tekst" for a block of visible text. */
  kind: string;
  text: string;
  words: number;
  /** The lang that holds for the element: its own attribute or that of the nearest element around it. */
  declared: string | null;
  tag: string;
  region: string | null;
  path: string[];
  verdict: LanguageVerdict;
  detected: Record<string, string | null>;
  reason?: string;
}

/** A link or button of a few words that name a language or start an instruction in one, with the lang that holds for those words. */
export interface ForeignNameFound extends ForeignName {
  kind: "tekst" | "aria-label" | "alt" | "value";
  text: string;
  declared: string | null;
  tag: string;
  region: string | null;
  path: string[];
  /** The language of the destination, as the link says it. Not the language of its text. */
  hreflang?: string;
}

export interface LanguagesFound {
  /** The detectors judge a piece from this many words on; a shorter piece is read by a person. */
  minWords: number;
  /** Text alternatives and names that are no visible text. */
  textAlternatives: LanguagePieceFound[];
  /**
   * The blocks of visible text. In a state of the site model every block, with what the opened
   * component shows among them; on a page only the blocks of at least `minWords` words, since a
   * shorter block is "cannot tell" for the detectors and the full text of a page is read from its
   * text file anyway. Absent in a run from before pages had them.
   */
  textBlocks?: LanguagePieceFound[];
  /** On a page: the number of blocks it is cut off at, so a reader knows when not every block was measured. */
  maxBlocks?: number;
  /** The links and buttons that were looked at for a short text in another language, and those recognised, also the ones with the right lang. Absent in older runs. */
  shortNames?: { examined: number; found: ForeignNameFound[] };
}

/** In a state every block, short ones too; on a page the long blocks only, up to this many. */
export const BLOCKS = { state: { max: 300, minWords: 0 }, page: { max: 1000, minWords: MIN_WORDS } } as const;

/**
 * The language of what assistive technology reads and a sighted user does not see as text (text
 * alternatives, aria-label, titles) and of the visible text: each piece with the lang that holds
 * for it and what two detectors found (WCAG 3.1.2). Nothing is judged.
 */
export async function languagesOf(page: Page, options: { blocks: keyof typeof BLOCKS }): Promise<LanguagesFound> {
  type Piece = Omit<LanguagePieceFound, "verdict" | "detected" | "reason">;
  const alternatives = await languageOfPieces(await call<Piece[]>(page, "textAlternatives"));
  const { max, minWords } = BLOCKS[options.blocks];
  const blocks = await languageOfPieces(await call<Piece[]>(page, "textBlocksWithLang", max, minWords));
  const names = await call<{ examined: number; parts: Omit<ForeignNameFound, keyof ForeignName>[] }>(page, "controlNames", MAX_NAME_WORDS);
  const found = names.parts.flatMap((part) => {
    const foreign = foreignName(part.text);
    return foreign ? [{ ...part, ...foreign }] : [];
  });
  return { minWords: MIN_WORDS, textAlternatives: alternatives, textBlocks: blocks, shortNames: { examined: names.examined, found }, ...(options.blocks === "page" ? { maxBlocks: max } : {}) };
}
