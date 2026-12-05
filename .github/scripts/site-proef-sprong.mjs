// Jumping to a point of the trial replay must give the same picture as playing up to it. For every
// point of the time bar this plays from the point before (frame by frame, without the voice) and jumps
// straight to it, and compares what the replay reports: subtitle, marks, counts, verdicts, pages and
// copies, both walls, the worksheet and the desk.
//
// Usage (with site/ served on a port, playwright from toolbox/node_modules):
//   node .github/scripts/site-proef-sprong.mjs http://127.0.0.1:8771/afgespeeld/ [--size 1440x900]
import { createRequire } from "node:module";
import { resolve } from "node:path";

const args = process.argv.slice(2);
const base = args[0];
const i = args.indexOf("--size");
const [w, h] = (i > 0 ? args[i + 1] : "1440x900").split("x").map(Number);
if (!base) {
  console.error("usage: site-proef-sprong.mjs <url of afgespeeld/> [--size WxH]");
  process.exit(2);
}
const require = createRequire(process.env.PLAYWRIGHT_PACKAGE_JSON || resolve("toolbox/package.json"));
const { chromium } = require("playwright");

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: w, height: h } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.goto(base);
await page.waitForFunction(() => window.loepProef && !document.querySelector("[data-pf='toggle']").hasAttribute("disabled"), null, { timeout: 60000 });
await page.evaluate(() => window.loepProef.voice(false));
const points = await page.evaluate(() => window.loepProef.points());
const KEYS = ["clock", "say", "marks", "counts", "criteria", "modes", "frames", "left", "right", "sheet", "desk"];
let differ = 0;
// Seconds of run time before each point played at the pace of the browser, and the wait after landing.
const REAL = 4, SETTLE = 1500;
async function settle() {
  await page.waitForFunction(() => !window.loepProef.run().loading(), null, { timeout: 15000 });
  await page.waitForTimeout(SETTLE);
}
for (let k = 1; k < points.length; k++) {
  const pt = points[k];
  // Both sides get time to lay out after landing, and to load their copies, as they would in the browser of a visitor.
  await page.evaluate((from) => window.loepProef.seek(from), points[k - 1].t);
  await settle();
  // Played in slices with a frame in between, so the walls see their size change as they do in a browser,
  // up to a few seconds before the point. A menu that opens, a copy that loads or a ring that waits for its
  // element comes a moment later in the time of the browser: the last seconds play one step per frame,
  // so those land where a visitor sees them and not after the marks of the moment were cleared.
  const near = Math.max(points[k - 1].t, pt.t - REAL);
  for (let n = 0; n < 5000; n++) {
    const done = await page.evaluate((to) => {
      const run = window.loepProef.run();
      for (let i = 0; i < 120; i++) { if (run.time() >= to) return true; run.advance(1 / 60, to); }
      run.paint();
      return false;
    }, near);
    if (done) break;
    await page.waitForTimeout(20);
  }
  await page.evaluate((to) => new Promise((ok) => {
    const run = window.loepProef.run();
    (function frame() {
      if (run.time() >= to && run.holding() === null) { run.paint(); return ok(); }
      run.advance(1 / 60, to);
      run.paint();
      requestAnimationFrame(frame);
    })();
  }), pt.t);
  await page.waitForTimeout(SETTLE);
  const played = await page.evaluate(() => window.loepProef.snapshot());
  await page.evaluate((to) => window.loepProef.seek(to), pt.t);
  await settle();
  const jumped = await page.evaluate(() => window.loepProef.snapshot());
  const off = KEYS.filter((key) => JSON.stringify(played[key]) !== JSON.stringify(jumped[key]));
  if (off.length) {
    differ++;
    console.log(`${pt.name} (${played.clock}): ${off.map((key) => `${key}: played ${JSON.stringify(played[key]).slice(0, 120)} / jumped ${JSON.stringify(jumped[key]).slice(0, 120)}`).join("; ")}`);
  }
}
await browser.close();
if (errors.length) console.log("page errors:", errors.slice(0, 5).join(" | "));
console.log(differ ? `${differ} of ${points.length - 1} points differ between playing and jumping` : `all ${points.length - 1} points are the same played and jumped`);
process.exit(differ || errors.length ? 1 : 0);
