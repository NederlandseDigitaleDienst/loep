import assert from "node:assert/strict";
import { test } from "node:test";
import type { Frame, Page } from "playwright";
import { clipboardLine, clipboardMark, clipboardReport, clipboardSince, NOTHING_WRITTEN_NL } from "../src/browser/clipboard.ts";
import { frameRecord } from "../src/browser/frame.ts";
import { wholePageScreenshot } from "../src/browser/screenshot.ts";

/** What a page could not say is not the same as nothing (#180). */

const GONE = "Execution context was destroyed";
const refuse = async (): Promise<never> => Promise.reject(new Error(GONE));

test("a frame whose record of the clipboard cannot be read is not said to have written nothing", async () => {
  let answers = true;
  const frame = (detached: boolean): Frame => ({ evaluate: async () => (answers ? [] : refuse()), isDetached: () => detached }) as unknown as Frame;
  const page = { frames: () => [frame(false), frame(true)] } as unknown as Page;
  const mark = await clipboardMark(page);
  const texts = ["Gekopieerd naar het klembord"];
  assert.equal(clipboardReport(await clipboardSince(page, mark), texts), NOTHING_WRITTEN_NL);
  answers = false;
  const writes = await clipboardSince(page, mark);
  assert.equal(writes.length, 1, "a frame that is gone wrote nothing that counts");
  assert.equal(clipboardLine(writes[0]!), "niet te lezen wat de pagina naar het klembord schreef");
  assert.equal(clipboardReport(writes, texts), clipboardLine(writes[0]!));
});

test("the title of a frame that cannot be read is no missing title, and a page that does not answer has no whole picture", async () => {
  await assert.rejects(frameRecord({ url: () => "https://site.nl/venster", frameElement: refuse } as unknown as Frame), new RegExp(GONE));
  const page = { evaluate: refuse, screenshot: async () => assert.fail("a picture that says it shows the whole page") } as unknown as Page;
  await assert.rejects(wholePageScreenshot(page), new RegExp(GONE));
});
