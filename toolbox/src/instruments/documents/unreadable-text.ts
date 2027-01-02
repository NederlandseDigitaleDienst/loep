import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { UnreadablePage } from "../../lib/documents.ts";
import { notMeasuredBecause, type NotMeasured } from "../../lib/not-measured.ts";
import { notSpoken } from "../methods/listen.ts";
import { ocr, type OcrAnswer } from "../methods/ocr.ts";
import { type Bounds, stoppedNl } from "./bounds.ts";

/**
 * Text that looks right and says nothing. A font in a PDF can leave out which letters its signs stand for; the page is
 * drawn well, and a screen reader, a search or a copy gets other signs or none. `pdffonts` names the fonts that give no
 * such table, and text recognition says whether the text layer of the page holds what is to be read on it.
 */

/** Pages on which text recognition is done. */
const MAX_PAGES_READ = 8;
/** Pages with strange words of which the fonts are asked one by one. */
const MAX_PAGES_ASKED = 60;
/** Fewer words that the text layer misses say too little: recognition misreads some. */
const MIN_WORDS = 6;
/** One or two are an abbreviation or a formula. */
const MIN_STRANGE = 3;
const MAX_TEXT = 160;

/** Whether the text has words of signs without meaning: private signs, the sign for "unknown", or control characters. One alone is often a bullet. */
export const hasSignsWithoutMeaning = (text: string): boolean => (text.match(/[\uE000-\uF8FF\uFFFD\u0001-\u0008\u000E-\u001F]{3,}/g)?.length ?? 0) >= 2;

/** Whether `pdffonts` names a font that gives no table to Unicode and whose signs have no names of their own either. */
export function doubtfulFont(listed: string): boolean {
  return listed.split("\n").some((line) => {
    // name, type, encoding, emb, sub, uni, object ID
    const cells = /\s(CID \S+(?: \S+)?|Type \S+|TrueType)(?: \(OT\))?\s+(\S+)\s+(?:yes|no)\s+(?:yes|no)\s+(yes|no)\s+\d+\s+\d+\s*$/.exec(line);
    return cells !== null && cells[3] === "no" && (/^Identity/.test(cells[2]!) || cells[1] === "Type 3" || cells[2] === "Custom" || (cells[1] === "TrueType" && cells[2] === "Builtin"));
  });
}

/** How often the text has what no language writes: a sign such as ! or { between two letters, or a word of four letters or more without a vowel. Addresses are left out. */
export function strangeWords(text: string): number {
  const words = text.replace(/\S*(?:www\.|:\/\/|@)\S*/g, " ");
  const between = words.match(/\p{L}[!"#$%*+<=>[\\\]^_`{|}~](?=\p{L})/gu)?.length ?? 0;
  return between + (words.normalize("NFD").replace(/\p{M}/gu, "").match(/\p{L}{4,}/gu) ?? []).filter((word) => /^\p{Script=Latin}+$/u.test(word) && !/[aeiouy]/i.test(word)).length;
}

/** Whether the text layer has strange words and misses what recognition read. Words in a picture are missing too, and make no word strange. */
export const saysSomethingElse = (textLayer: string, recognised: string): boolean => strangeWords(textLayer) >= MIN_STRANGE && notSpoken(recognised, [{ from: 0, to: 0, text: textLayer }]).length >= MIN_WORDS;

const spread = (pages: number[], most: number): number[] => (pages.length <= most ? pages : Array.from({ length: most }, (_page, index) => pages[Math.floor((index * pages.length) / most)]!));

/** `texts` is the text of each page; a page in `scans` is a picture of text and is accounted for as one. */
export async function measureUnreadable(pdf: string, texts: readonly string[], scans: readonly number[], render: (page: number, to: string) => Promise<string | null>, bounds: Bounds, timeoutMs: number, recognise: (picture: string) => Promise<Pick<OcrAnswer, "text">> = ocr): Promise<{ pages: UnreadablePage[]; notChecked: number } | NotMeasured> {
  const failed = (whyNl: string): NotMeasured => notMeasuredBecause(`of hulpsoftware de tekst op de pagina's kan lezen, is niet gemeten: ${whyNl}`);
  const fonts = await bounds.run("pdffonts", [pdf], timeoutMs);
  if (!fonts.ok) return failed(!fonts.found ? "pdffonts (poppler) is niet geïnstalleerd" : fonts.stopped ? `pdffonts is gestopt, omdat ${stoppedNl(fonts.stopped)}` : "pdffonts gaf een fout");
  const all = texts.map((_text, index) => index + 1).filter((page) => !scans.includes(page));
  const certain = all.filter((page) => hasSignsWithoutMeaning(texts[page - 1]!));
  const doubtful: number[] = [];
  let notAsked = 0;
  if (doubtfulFont(fonts.stdout)) {
    // A program often names every font of the document on every page, so the words say where to look.
    const strange = (page: number): number => strangeWords(texts[page - 1]!);
    const rest = all.filter((page) => !certain.includes(page) && strange(page) >= MIN_STRANGE).sort((a, b) => strange(b) - strange(a));
    const asked = rest.slice(0, MAX_PAGES_ASKED);
    notAsked = rest.length - asked.length;
    for (const page of asked) {
      const here = await bounds.run("pdffonts", ["-f", String(page), "-l", String(page), pdf], timeoutMs);
      if (!here.ok) return failed("pdffonts gaf op een pagina een fout");
      if (doubtfulFont(here.stdout)) doubtful.push(page);
    }
  }
  const pages: UnreadablePage[] = [];
  const read = [...spread(certain, MAX_PAGES_READ), ...doubtful.slice(0, Math.max(0, MAX_PAGES_READ - certain.length))];
  const layer = (page: number): string => texts[page - 1]!.replace(/\s+/g, " ").trim().slice(0, MAX_TEXT);
  let available = true;
  let notRead = 0;
  for (const page of [...certain, ...doubtful].sort((a, b) => a - b)) {
    let seen: string | null = null;
    if (available && read.includes(page)) {
      const picture = await render(page, join(bounds.scratch, `letters-${page}.png`));
      try {
        seen = picture === null ? null : (await recognise(picture)).text.replace(/\s+/g, " ").trim();
      } catch {
        // Without recognition a page with signs without meaning is still one, and of the others nobody knows.
        available = false;
      }
      if (picture) await rm(picture, { force: true });
    }
    if (certain.includes(page) || (seen !== null && saysSomethingElse(texts[page - 1]!, seen))) pages.push({ page, textLayer: layer(page), onPage: seen === null ? null : seen.slice(0, MAX_TEXT) });
    else if (seen === null) notRead++;
  }
  return { pages, notChecked: notRead + notAsked };
}
