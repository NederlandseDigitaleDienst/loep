import assert from "node:assert/strict";
import test from "node:test";
import { PNG } from "pngjs";
import { fadingGraphicParts } from "../src/lib/fast-diagram-contrast.ts";

test("diagram contrast retains a dark line with insufficient contrast after a theme change", () => {
  const diagram = (surface: number, ink: number) => {
    const image = new PNG({ width: 90, height: 66 });
    image.data.fill(surface);
    for (let x = 20; x < 60; x++) image.data.fill(ink, (30 * image.width + x) * 4, (30 * image.width + x) * 4 + 3);
    return image;
  };
  const light = diagram(255, 0);
  const dark = diagram(35, 0);
  const result = fadingGraphicParts(light, dark);
  assert.deepEqual(result?.surfaces, { light: "#ffffff", dark: "#232323" });
  assert.deepEqual(result?.parts[0]?.span, { x: 20, y: 30, width: 40, height: 1 });
  assert.equal(result?.parts[0]?.sample.lightRatio, 21);
  assert.ok(result?.parts[0] && result.parts[0].sample.darkRatio < 3);
  assert.equal(fadingGraphicParts(light, diagram(35, 255)), null);
});
