import { createRequire } from "node:module";
import { brotliCompressSync, brotliDecompressSync } from "node:zlib";
import type * as NapiImage from "@napi-rs/image";
import { joinPng, splitPng } from "./png-exact.ts";

/*
 * A PNG in about half its room, and the same file again when it is read. The pixels go in as lossless WebP,
 * the recipe of png-exact beside them. The seal of a run holds the sha256 of the PNG, so nothing less than
 * the same bytes will do, and `encodePicture` gives null for every picture where that does not work out.
 *
 * On disk, all numbers four bytes, big-endian: width, height, channels, the length of the recipe, the recipe
 * (brotli), and then for each strip its length and the WebP.
 */

/** WebP stops at 16.383 pixels a side; a long page goes in strips. */
const SIDE = 16_383;

let library: typeof NapiImage | null = null;
function image(): typeof NapiImage {
  // Loaded when it is needed: a platform without the program can still read everything but these pictures.
  library ??= createRequire(import.meta.url)("@napi-rs/image") as typeof NapiImage;
  return library;
}

function word(value: number): Buffer {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value);
  return bytes;
}

/** The pixels of one strip with four channels, which is what the encoder takes. */
function withAlpha(pixels: Buffer, channels: number): Buffer {
  if (channels === 4) return pixels;
  const out = Buffer.alloc((pixels.length / 3) * 4, 255);
  for (let from = 0, to = 0; from < pixels.length; from += 3, to += 4) {
    out[to] = pixels[from]!;
    out[to + 1] = pixels[from + 1]!;
    out[to + 2] = pixels[from + 2]!;
  }
  return out;
}

/** What the decoder gave, with the channels of the PNG: it leaves out a transparency that is nowhere used. */
function withChannels(decoded: Buffer, count: number, channels: number): Buffer {
  const has = decoded.length / count;
  if (has === channels) return decoded;
  if (has === 3) return withAlpha(decoded, 3);
  if (has !== 4) throw new Error("een beeld in het archief heeft een onbekend aantal kanalen");
  const out = Buffer.alloc(count * 3);
  for (let from = 0, to = 0; to < out.length; from += 4, to += 3) {
    out[to] = decoded[from]!;
    out[to + 1] = decoded[from + 1]!;
    out[to + 2] = decoded[from + 2]!;
  }
  return out;
}

/** The picture in its smaller form, or null when it would not come back the same or would not be smaller. */
export function encodePicture(png: Buffer): Buffer | null {
  const parts = splitPng(png);
  if (parts === null || parts.width > SIDE) return null;
  const { width, height, channels, pixels } = parts;
  const recipe = brotliCompressSync(parts.recipe);
  const out = [word(width), word(height), word(channels), word(recipe.length), recipe];
  for (let top = 0; top < height; top += SIDE) {
    const rows = Math.min(SIDE, height - top);
    const strip = pixels.subarray(top * width * channels, (top + rows) * width * channels);
    const webp = image().Transformer.fromRgbaPixels(withAlpha(strip, channels), width, rows).webpLosslessSync();
    // The recipe was tried by png-exact; the pixels are tried here. Under full transparency an encoder may drop the color.
    if (!withChannels(new (image().Transformer)(webp).rawPixelsSync(), width * rows, channels).equals(strip)) return null;
    out.push(word(webp.length), webp);
  }
  const encoded = Buffer.concat(out);
  return encoded.length < png.length ? encoded : null;
}

/** The PNG again, byte for byte. The caller checks its hash. */
export function decodePicture(encoded: Buffer): Buffer {
  const [width, height, channels, recipeLength] = [0, 4, 8, 12].map((at) => encoded.readUInt32BE(at)) as [number, number, number, number];
  const recipe = brotliDecompressSync(encoded.subarray(16, 16 + recipeLength));
  const strips: Buffer[] = [];
  let at = 16 + recipeLength;
  for (let top = 0; top < height; top += SIDE) {
    const length = encoded.readUInt32BE(at);
    const webp = encoded.subarray(at + 4, at + 4 + length);
    strips.push(withChannels(new (image().Transformer)(webp).rawPixelsSync(), width * Math.min(SIDE, height - top), channels));
    at += 4 + length;
  }
  return joinPng(recipe, strips.length === 1 ? strips[0]! : Buffer.concat(strips));
}
