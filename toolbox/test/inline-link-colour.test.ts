import assert from "node:assert/strict";
import test from "node:test";
import { INPAGE_PATH, launchBrowser } from "../src/browser/session.ts";
import { inlineLinkHoverStyles } from "../src/lib/fast-inline-colour.ts";

test("the inline link probe reads the contrast with surrounding text after actual hover", async () => {
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.setContent(`<style>p{color:#212529}a{color:#007bc7;text-decoration:none}
      a:hover{color:#00629f}.underlined:hover{text-decoration:underline}</style>
      <main><p>Lees ook de <a href="/detail">voorbeeldinformatie</a> in dit hoofdstuk.</p>
      <p>Lees ook de <a class="underlined" href="/bron">bijbehorende bron</a> voor meer uitleg.</p></main>`);
    await page.addScriptTag({ path: INPAGE_PATH });
    const readings = await inlineLinkHoverStyles(page);
    assert.deepEqual(readings.map(({ text, contrastWithProse, hoverContrastWithProse }) => [text, contrastWithProse, hoverContrastWithProse]),
      [["voorbeeldinformatie", 3.4, 2.3]]);
  } finally {
    await browser.close();
  }
});
