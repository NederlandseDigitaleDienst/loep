import assert from "node:assert/strict";
import test from "node:test";
import { PNG } from "pngjs";
import { smallImageTextContrast, type Word } from "../src/instruments/methods/ocr.ts";

test("small image text is flagged only when even the strongest painted pixel is below 4.5:1", () => {
  const image = new PNG({ width: 40, height: 24 });
  image.data.fill(255);
  const word: Word = { text: "Label", confidence: 90, line: "1", box: { x: 8, y: 7, width: 24, height: 10 } };
  const colourPixel = (x: number, y: number, shade: number) => {
    const position = (y * image.width + x) * 4;
    image.data.fill(shade, position, position + 3);
  };
  for (let x = 10; x < 30; x += 2) colourPixel(x, 10, 145);
  assert.deepEqual(smallImageTextContrast(image, [word]), [{
    text: "Label", confidence: 90, box: word.box, foreground: "#919191", background: "#ffffff", bestPaintedRatio: 3.1,
  }]);

  colourPixel(16, 10, 70);
  assert.deepEqual(smallImageTextContrast(image, [word]), []);
});
