// Counts per moment of the trial replay what is drawn over the stage: marks and rings, the mark of
// the moment, red marks, copies of pages, figures and cut-outs. It plays each moment from its start
// with the voice off, one frame per frame of the browser, and samples it at four points. Stepping
// faster than the screen does not work: a menu that opens, a copy that loads or a ring that waits for
// its element come a moment later in the time of the browser, and would land in a later step than a
// visitor sees them. Several moments play side by side in their own page (--workers, 4 by default).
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
  console.error("usage: site-proef-beelden.mjs <url of afgespeeld/> (--save <file> | --against <file>) [--size WxH] [--workers N]");
  process.exit(2);
}
const require = createRequire(process.env.PLAYWRIGHT_PACKAGE_JSON || resolve("toolbox/package.json"));
const { chromium } = require("playwright");
const FRACTIONS = [0.25, 0.5, 0.75, 0.98];
const WORKERS = Math.max(1, Number(flag("--workers") || 4));

const browser = await chromium.launch();
const errors = [];
async function open() {
  const page = await browser.newPage({ viewport: { width: w, height: h } });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(base);
  await page.waitForFunction(() => window.loepProef && !document.querySelector("[data-pf='toggle']").hasAttribute("disabled"), null, { timeout: 60000 });
  await page.evaluate(() => window.loepProef.voice(false));
  return page;
}
const first = await open();
const holds = await first.evaluate(() => window.loepProef.holdInfo());
const moments = [];
for (const [t, d, id] of holds) if (id && !moments.some((m) => m.id === id)) moments.push({ t, d, id });
const counts = {};
async function measure(page, { t, d, id }) {
  await page.evaluate((t) => window.loepProef.seek(t - 0.0002), t);
  // The copies of the moment load first, as playing waits for them too.
  await page.waitForFunction(() => !window.loepProef.run().loading(), null, { timeout: 15000 });
  await page.waitForTimeout(600);
  let done = 0;
  const samples = [];
  for (const f of FRACTIONS) {
    const n = Math.round((f * d - done) * 60);
    // One step of 1/60 s per frame of the browser, so what waits for the browser keeps its place.
    await page.evaluate((n) => new Promise((ok) => {
      const r = window.loepProef.run();
      let i = 0;
      (function frame() { if (i++ >= n) return ok(); r.step(1 / 60); requestAnimationFrame(frame); })();
    }), n);
    done = f * d;
    await page.waitForTimeout(300);
    samples.push(await page.evaluate(() => {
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
  counts[id] = samples;
}
const queue = moments.slice();
const pages = [first].concat(await Promise.all(Array.from({ length: Math.min(WORKERS, moments.length) - 1 }, open)));
await Promise.all(pages.map(async (page) => { for (let m = queue.shift(); m; m = queue.shift()) await measure(page, m); }));
// Stored and reported in the order of the replay, whichever page measured a moment.
const ordered = {};
for (const m of moments) ordered[m.id] = counts[m.id];
Object.keys(counts).forEach((k) => delete counts[k]);
Object.assign(counts, ordered);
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
