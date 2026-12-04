/**
 * TextDecoder, but with windows-1252 that is windows-1252 on every Node that loep supports. Node 22
 * decodes windows-1252 (and the labels that mean it by the Encoding Standard, such as latin1,
 * iso-8859-1 and us-ascii) as ISO-8859-1: the bytes 0x80 to 0x9f become C1 control characters
 * instead of €, curly quotes and dashes (nodejs/node#56542, fixed in Node 23.6). Text in that
 * character set then reads as binary data, and the characters are lost.
 */

/** The characters of the bytes 0x80 to 0x9f in windows-1252; the five bytes it leaves open stay the control character of the same number. */
const WINDOWS_1252_HIGH = "€\x81‚ƒ„…†‡ˆ‰Š‹Œ\x8dŽ\x8f\x90‘’“”•–—˜™š›œ\x9džŸ";

/** Bytes in windows-1252 as text. */
export function decodeWindows1252(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    .toString("latin1")
    .replace(/[\x80-\x9f]/g, (c) => WINDOWS_1252_HIGH[c.charCodeAt(0) - 0x80]!);
}

/** A decoder for `label`, as `new TextDecoder(label, options)`, also throwing a RangeError for a label it does not know. */
export function textDecoder(label = "utf-8", options?: TextDecoderOptions): { encoding: string; decode(input: Uint8Array, options?: TextDecodeOptions): string } {
  const native = new TextDecoder(label, options);
  if (native.encoding !== "windows-1252") return native;
  return { encoding: native.encoding, decode: (input) => decodeWindows1252(input) };
}
