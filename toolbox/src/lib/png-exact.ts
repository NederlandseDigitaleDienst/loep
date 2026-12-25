import { readFileSync } from "node:fs";

/*
 * A PNG as its pixels and a small recipe, and back again byte for byte. The work is done in
 * png-exact.wasm, made from toolbox/native/png-exact; the reasons stand there. This file only carries
 * bytes in and out of its memory.
 */

export interface PngParts {
  /** What the pixels do not say: the chunks around them, the filter per row, the choices of the compressor. */
  recipe: Buffer;
  pixels: Buffer;
  width: number;
  height: number;
  channels: 3 | 4;
}

interface Exports {
  memory: WebAssembly.Memory;
  reserve(length: number): number;
  release(pointer: number, length: number): void;
  png_split(png: number, length: number, out: number): number;
  png_join(recipe: number, recipeLength: number, pixels: number, pixelsLength: number, out: number): number;
}

/** The memory of WebAssembly grows and never shrinks: past this size the next picture gets a fresh instance. */
const FRESH_ABOVE = 512 * 1024 * 1024;

let compiled: WebAssembly.Module | null = null;
let instance: Exports | null = null;

function wasm(): Exports {
  if (instance !== null && instance.memory.buffer.byteLength <= FRESH_ABOVE) return instance;
  compiled ??= new WebAssembly.Module(readFileSync(new URL("./png-exact.wasm", import.meta.url)));
  instance = new WebAssembly.Instance(compiled).exports as unknown as Exports;
  return instance;
}

/** Runs one call with its buffers in the memory of the module; null when the module has no answer. */
function call<T>(inputs: Buffer[], words: number, run: (from: Exports, pointers: number[], out: number) => number, read: (out: Uint32Array, take: (pointer: number, length: number) => Buffer) => T): T | null {
  const from = wasm();
  try {
    const pointers = inputs.map((bytes) => {
      const pointer = from.reserve(bytes.length);
      new Uint8Array(from.memory.buffer, pointer, bytes.length).set(bytes);
      return pointer;
    });
    // Eight bytes more than the words take, so the first word can start at a multiple of four.
    const room = from.reserve(words * 4 + 8);
    const out = Math.ceil(room / 4) * 4;
    const found = run(from, pointers, out) === 1;
    const take = (pointer: number, length: number): Buffer => {
      const bytes = Buffer.from(new Uint8Array(from.memory.buffer, pointer, length));
      from.release(pointer, length);
      return bytes;
    };
    const result = found ? read(new Uint32Array(from.memory.buffer.slice(out, out + words * 4)), take) : null;
    inputs.forEach((bytes, index) => from.release(pointers[index]!, bytes.length));
    from.release(room, words * 4 + 8);
    return result;
  } catch {
    // empty: a trap (out of memory, or a stream preflate does not follow) leaves the instance unusable; the picture then stays as it is
    instance = null;
    return null;
  }
}

/** The parts of a PNG, or null when it would not come back byte for byte: then it stays a PNG. */
export function splitPng(png: Buffer): PngParts | null {
  return call([png], 7, (from, [pointer], out) => from.png_split(pointer!, png.length, out), (out, take) => ({
    recipe: take(out[0]!, out[1]!),
    pixels: take(out[2]!, out[3]!),
    width: out[4]!,
    height: out[5]!,
    channels: out[6] === 4 ? 4 : 3,
  }));
}

/** The PNG that `splitPng` took apart. */
export function joinPng(recipe: Buffer, pixels: Buffer): Buffer {
  const png = call([recipe, pixels], 2, (from, [first, second], out) => from.png_join(first!, recipe.length, second!, pixels.length, out), (out, take) => take(out[0]!, out[1]!));
  if (png === null) throw new Error("een beeld in het archief is niet terug te zetten: het recept past niet bij de pixels");
  return png;
}
