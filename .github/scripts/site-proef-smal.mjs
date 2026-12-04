// The narrow pages for the contrast step of the trial replay: every sampled page at 320 wide,
// light and dark, from the copy of NeRDS 0.3.11 in site/afgespeeld/. The run measured contrast at
// 320 wide but kept no screenshot at that width, so the copy of the same version stands in.
//
// Usage (with site/ served on a port, playwright from toolbox/node_modules):
//   node .github/scripts/site-proef-smal.mjs http://127.0.0.1:8771/afgespeeld/ site/afgespeeld
import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const [base, out] = process.argv.slice(2);
if (!base || !out) {
  console.error("usage: site-proef-smal.mjs <url of afgespeeld/> <site/afgespeeld dir>");
  process.exit(2);
}
const require = createRequire(process.env.PLAYWRIGHT_PACKAGE_JSON || resolve("toolbox/package.json"));
const { chromium } = require("playwright");

const data = readFileSync(join(out, "data.js"), "utf8");
const track = JSON.parse(data.slice(data.indexOf("=") + 1).trim().replace(/;$/, "")).track;
const WIDTH = 320, STORED = 160; // stored smaller: in the replay the narrow page is never larger than this on screen

const browser = await chromium.launch();
for (const scheme of ["light", "dark"]) {
  const page = await browser.newPage({ viewport: { width: WIDTH, height: 640 }, colorScheme: scheme });
  for (const p of track) {
    const path = /^\/deze-pagina-bestaat-niet/.test(p.path) ? "/404.html" : p.path;
    await page.goto(base + "nerds-0.3.11" + path, { waitUntil: "networkidle" });
    await page.evaluate((s) => document.documentElement.setAttribute("data-scheme", s), scheme);
    await page.waitForTimeout(300);
    const png = await page.screenshot({ fullPage: true });
    const webp = await page.evaluate(async ({ b64, w }) => {
      const img = new Image();
      img.src = "data:image/png;base64," + b64;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = w;
      c.height = Math.round((img.naturalHeight * w) / img.naturalWidth);
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      return c.toDataURL("image/webp", 0.45).split(",")[1];
    }, { b64: png.toString("base64"), w: STORED });
    const name = String(p.n).padStart(2, "0") + "-320-" + (scheme === "light" ? "licht" : "donker") + ".webp";
    writeFileSync(join(out, "beelden", name), Buffer.from(webp, "base64"));
  }
  await page.close();
}
await browser.close();
console.log(`beelden: ${track.length * 2} narrow pages at ${WIDTH} wide, stored ${STORED} wide`);
