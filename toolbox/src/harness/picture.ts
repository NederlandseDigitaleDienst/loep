import { randomInt } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";

/*
 * A picture of a number, for the question whether a model sees images (#799). The number is in the pixels
 * only: not in the name of the file, and not as text inside it.
 */

/**
 * Five columns by seven rows for each digit. Without 0, 6, 8 and 9: in so few dots a model that sees takes
 * one for the other, as it did with the first version of this picture.
 */
export const FONT: Record<string, readonly string[]> = {
  "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  "2": ["01110", "10001", "00001", "00110", "01000", "10000", "11111"],
  "3": ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
  "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
  "5": ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
  "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
};

const DIGITS = Object.keys(FONT);

/** Pixels for each dot of the font, and the dots of white around and between the digits. */
export const SCALE = 20;
export const MARGIN = 2;
export const STEP = 7;

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(data.length);
  const check = Buffer.alloc(4);
  check.writeUInt32BE(crc32(body));
  return Buffer.concat([size, body, check]);
}

/** A random number that can be drawn. */
export const numberOf = (length: number): string => Array.from({ length }, () => DIGITS[randomInt(DIGITS.length)]).join("");

/** The digits in black on white, as a png. */
export function pictureOf(digits: string): Buffer {
  const width = (2 * MARGIN + digits.length * STEP - 2) * SCALE;
  const height = (2 * MARGIN + 7) * SCALE;
  const rows: Buffer[] = [];
  for (let y = 0; y < height; y += 1) {
    const row = Buffer.alloc(width + 1, 255);
    // No filter on this row.
    row[0] = 0;
    const line = Math.floor(y / SCALE) - MARGIN;
    for (let x = 0; x < width; x += 1) {
      const dot = Math.floor(x / SCALE) - MARGIN;
      if (dot >= 0 && FONT[digits[Math.floor(dot / STEP)] ?? ""]?.[line]?.[dot % STEP] === "1") row[x + 1] = 0;
    }
    rows.push(row);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  // Eight bits of gray for each pixel.
  header[8] = 8;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", deflateSync(Buffer.concat(rows))), chunk("IEND", Buffer.alloc(0))]);
}
