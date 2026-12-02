import { randomInt } from "node:crypto";
import { PNG } from "pngjs";
import { DIGITS } from "../session/marks.ts";
import { sha256 } from "./canonical.ts";

/*
 * Whether a judge looked at a screenshot. An agent opens an image with the file tool of its own
 * harness, and loep does not see that. So `view` hands the agent a copy of each screenshot the
 * procedure asks it to open, with a band on top that holds a code of a few digits, and the agent
 * passes the codes it read back to `view`. The code is only in the pixels: an agent that cites a
 * path, or reads the log, has not got it. Only the hash of the code is kept.
 */

export const CODE_LENGTH = 4;
/** Cells of the bitmap font across the band: four digits of five, three gaps, and a margin of two on each side. */
const CELLS_ACROSS = CODE_LENGTH * 5 + (CODE_LENGTH - 1) + 4;
const BAND_COLOUR: [number, number, number] = [232, 232, 232];
const INK: [number, number, number] = [0, 0, 0];

export function newCode(): string {
  return Array.from({ length: CODE_LENGTH }, () => String(randomInt(10))).join("");
}

/** What the log keeps of a code: a hash tied to the session and the image, so a code read on one image does not count for another. */
export function codeHash(session: string, image: string, code: string): string {
  return sha256(`${session}\n${image}\n${code}`);
}

/** A code as an agent may type it: digits, perhaps with spaces or dashes between them. */
export function normalCode(typed: string): string {
  return typed.replace(/[\s-]/g, "");
}

/**
 * The size of one cell of the font. Large enough to read once a harness has scaled a tall full-page
 * screenshot down to fit, and never wider than the image.
 */
export function cellSize(width: number, height: number): number {
  return Math.max(1, Math.min(Math.floor(width / CELLS_ACROSS), Math.max(12, Math.floor(height / 60))));
}

/** The screenshot with a band above it that shows the code. The screenshot itself is copied unchanged below the band. */
export function stampCode(png: Uint8Array, code: string): Buffer {
  const original = PNG.sync.read(Buffer.from(png));
  const cell = cellSize(original.width, original.height);
  const band = (7 + 4) * cell;
  const out = new PNG({ width: original.width, height: original.height + band });
  for (let at = 0; at < original.width * band; at++) out.data.set([...BAND_COLOUR, 255], at * 4);
  for (const [index, digit] of [...code].entries()) {
    const rows = DIGITS[digit];
    if (!rows) throw new Error(`a code has only digits, not "${digit}"`);
    for (const [row, bits] of rows.entries()) {
      for (const [column, bit] of [...bits].entries()) {
        if (bit !== "1") continue;
        const left = (2 + index * 6 + column) * cell;
        const top = (2 + row) * cell;
        for (let y = top; y < top + cell; y++) for (let x = left; x < Math.min(original.width, left + cell); x++) out.data.set([...INK, 255], (y * original.width + x) * 4);
      }
    }
  }
  original.data.copy(out.data, original.width * band * 4);
  return PNG.sync.write(out);
}

/**
 * The files the procedure asks a judge to open (`screenshots_to_open`), in the order of the dossier.
 * A path runs through lists, and its last key is the field that holds the file: "screenshots.pages.light"
 * takes the light screenshot of every page.
 */
export function screenshotsToOpen(evidence: Record<string, unknown>, paths: string[]): string[] {
  const files: string[] = [];
  const spread = (values: unknown[]): unknown[] => values.flatMap((value) => (Array.isArray(value) ? value : [value]));
  for (const path of paths) {
    let values: unknown[] = [evidence];
    for (const key of path.split(".")) values = spread(values).flatMap((value) => (value && typeof value === "object" && !Array.isArray(value) && key in value ? [(value as Record<string, unknown>)[key]] : []));
    for (const value of spread(values)) if (typeof value === "string" && value !== "" && !files.includes(value)) files.push(value);
  }
  return files;
}
