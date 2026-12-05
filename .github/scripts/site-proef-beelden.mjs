// Counts per moment of the trial replay what is drawn over the stage: marks and rings, the mark of
// the moment, red marks, copies of pages, figures and cut-outs. It steps each moment frame by frame
// with the voice off, so the count is the same on every run, and samples it at four points.
//
// Compared with a stored count, it lists every sample where the replay now shows less. A change that
// takes a frame or a ring away by accident then shows up, also in a moment nobody looked at.
//
// Usage (with site/ served on a port, playwright from toolbox/node_modules):
//   node .github/scripts/site-proef-beelden.mjs http://127.0.0.1:8771/afgespeeld/ --against .github/scripts/site-proef-beelden.json
//   node .github/scripts/site-proef-beelden.mjs http://127.0.0.1:8771/afgespeeld/ --save .github/scripts/site-proef-beelden.json
// Save only after looking at what went away and deciding it should.
import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const args = process.argv.slice(2);
const base = args[0];
const flag = (name) => { const i = args.indexOf(name); return i > 0 ? args[i + 1] : null; };
const save = flag("--save"), against = flag("--against");
const [w, h] = (flag("--size") || "2560x1440").split("x").map(Number);
if (!base || (!save && !against)) {
  console.error("usage: site-proef-beelden.mjs <url of afgespeeld/> (--save <file> | --against <file>) [--size WxH]");
  process.exit(2);
}
const require = createRequire(process.env.PLAYWRIGHT_PACKAGE_JSON || resolve("toolbox/package.json"));
const { chromium } = require("playwright");
const FRACTIONS = [0.25, 0.5, 0.75, 0.98];

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: w, height: h } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.goto(base);
await page.waitForFunction(() => window.loepProef && !document.querySelector("[data-pf='toggle']").hasAttribute("disabled"), null, { timeout: 60000 });
await page.evaluate(() => window.loepProef.voice(false));
const holds = await page.evaluate(() => window.loepProef.holdInfo());
const counts = {};
for (const [t, d, id] of holds) {
  if (!id || counts[id]) continue;
  await page.evaluate((t) => window.loepProef.seek(t - 0.0002), t);
  await page.waitForTimeout(600);
  let done = 0;
  counts[id] = [];
  for (const f of FRACTIONS) {
    const n = Math.round((f * d - done) * 60);
    await page.evaluate((n) => { const r = window.loepProef.run(); for (let i = 0; i < n; i++) r.step(1 / 60); }, n);
    done = f * d;
    await page.waitForTimeout(150);
    counts[id].push(await page.evaluate(() => {
      // Only what is on screen: a box of its own, not hidden, not transparent, and on the stage.
      const stage = document.querySelector(".pf-view").getBoundingClientRect();
      const on = (e) => {
        const r = e.getBoundingClientRect(), cs = getComputedStyle(e);
        return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none" && +cs.opacity > 0.05 &&
          r.right > stage.left && r.left < stage.right && r.bottom > stage.top && r.top < stage.bottom;
      };
      const n = (sel) => Array.prototype.filter.call(document.querySelectorAll(sel), on).length;
      return { marks: n(".pf-m"), now: n(".pf-m-now"), red: n(".pf-m-failed, .pf-m-outside, .pf-bad"), copies: n(".pf-view iframe"), figures: n(".pf-obs-shot, .pf-obs-strip, figure, .pf-cut, .pf-crop") };
    }));
  }
}
await browser.close();
if (errors.length) console.log("page errors:", errors.slice(0, 5).join(" | "));

if (save) {
  writeFileSync(save, JSON.stringify({ size: `${w}x${h}`, fractions: FRACTIONS, counts }, null, 1) + "\n");
  console.log(`saved ${Object.keys(counts).length} moments to ${save}`);
  process.exit(errors.length ? 1 : 0);
}
const stored = JSON.parse(readFileSync(against, "utf8"));
let less = 0;
for (const [id, samples] of Object.entries(stored.counts)) {
  if (!counts[id]) { less++; console.log(`${id}: moment is gone`); continue; }
  samples.forEach((was, i) => {
    const now = counts[id][i];
    const lost = Object.keys(was).filter((k) => now[k] < was[k]);
    if (lost.length) { less++; console.log(`${id} at ${stored.fractions[i]}: ${lost.map((k) => `${k} ${was[k]} -> ${now[k]}`).join(", ")}`); }
  });
}
for (const id of Object.keys(counts)) if (!stored.counts[id]) console.log(`${id}: new moment`);
console.log(less ? `${less} samples show less than ${against}` : `no moment shows less than ${against}`);
process.exit(less || errors.length ? 1 : 0);
