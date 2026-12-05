// Plays the whole trial replay once in real time with the voice on, the way a visitor watches it, and
// keeps per moment what was in view: marks and rings on the stage, rings that fell off it, red marks,
// and in the live copies of the site every open menu or window and where the focus was. It also lists
// every fragment of the voice that was cut off or never played.
//
// Compared with a stored record of an earlier version it names each moment that now shows less, as a
// list to look at: the counts are the most seen over a moment while the camera moves, so two runs of the
// same version differ by a few. Only a fragment that was cut off or never played fails. For a gate on
// what each moment shows, use site-proef-beelden.mjs, which steps the replay frame by frame.
//
// Usage (with site/ served on a port, playwright from toolbox/node_modules; takes as long as the replay):
//   node .github/scripts/site-proef-afspelen.mjs http://127.0.0.1:8771/afgespeeld/ --save afspelen.json
//   node .github/scripts/site-proef-afspelen.mjs http://127.0.0.1:8771/afgespeeld/ --against afspelen.json [--size 1440x900]
import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const args = process.argv.slice(2);
const base = args[0];
const flag = (name) => { const i = args.indexOf(name); return i > 0 ? args[i + 1] : null; };
const save = flag("--save"), against = flag("--against");
const [w, h] = (flag("--size") || "1440x900").split("x").map(Number);
if (!base) {
  console.error("usage: site-proef-afspelen.mjs <url of afgespeeld/> [--save <file> | --against <file>] [--size WxH]");
  process.exit(2);
}
const require = createRequire(process.env.PLAYWRIGHT_PACKAGE_JSON || resolve("toolbox/package.json"));
const { chromium } = require("playwright");

const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
const page = await browser.newPage({ viewport: { width: w, height: h } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.goto(base);
await page.waitForFunction(() => window.loepProef && !document.querySelector("[data-pf='toggle']").hasAttribute("disabled"), null, { timeout: 60000 });
await page.waitForFunction(() => !document.querySelector("[data-pf='voice']").hidden, null, { timeout: 60000 });
const ids = await page.evaluate(() => { window.loepProef.voice(true); window.loepProef.seek(0); return window.loepProef.holdInfo().map((r) => r[2]); });
await page.waitForTimeout(1500);
await page.evaluate(() => window.loepProef.play());
const started = Date.now();

// What one look at the screen shows, inside a moment.
function look() {
  const st = window.loepProef.state();
  const stage = document.querySelector(".pf-view").getBoundingClientRect();
  const shown = (e) => { const r = e.getBoundingClientRect(), cs = getComputedStyle(e); return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none" && +cs.opacity > 0.05; };
  const inside = (e) => { const r = e.getBoundingClientRect(); return r.right > stage.left && r.left < stage.right && r.bottom > stage.top && r.top < stage.bottom; };
  const all = (sel) => Array.prototype.filter.call(document.querySelectorAll(sel), shown);
  const rings = all(".pf-m-now");
  const open = [], focus = [];
  document.querySelectorAll(".pf-view iframe").forEach((f) => {
    if (!shown(f) || !inside(f)) return;
    let d;
    try { d = f.contentDocument; } catch (e) { return; }
    if (!d || !d.body) return;
    (function walk(root) {
      root.querySelectorAll("*").forEach((el) => {
        if (el.getAttribute("aria-expanded") === "true" && el.tagName !== "DETAILS") open.push("menu " + (el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 30));
        if (el.tagName === "DIALOG" && el.open) open.push("window");
        if (el.shadowRoot) walk(el.shadowRoot);
      });
    })(d);
    let a = d.activeElement;
    while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
    if (a && a !== d.body) focus.push((a.textContent || a.tagName).trim().replace(/\s+/g, " ").slice(0, 30));
  });
  return {
    holding: st.holding, mode: st.mode, clock: st.clock,
    marks: all(".pf-m").filter(inside).length, rings: rings.filter(inside).length, lost: rings.filter((e) => !inside(e)).length,
    red: all(".pf-m-failed, .pf-m-outside, .pf-bad").filter(inside).length, open, focus,
  };
}

const moments = {};
let last = null;
while (Date.now() - started < 60 * 60 * 1000) {
  await page.waitForTimeout(250);
  const s = await page.evaluate(look);
  if (s.mode !== "playing") { last = s; break; }
  if (s.holding === null || !ids[s.holding]) continue;
  const id = ids[s.holding];
  const m = (moments[id] ||= { marks: 0, rings: 0, red: 0, lost: 0, open: [], focus: [] });
  for (const k of ["marks", "rings", "red", "lost"]) m[k] = Math.max(m[k], s[k]);
  for (const k of ["open", "focus"]) s[k].forEach((x) => { if (!m[k].includes(x)) m[k].push(x); });
}
const minutes = ((Date.now() - started) / 60000).toFixed(1);
const book = await page.evaluate(() => {
  const files = [];
  Object.values(window.loepProef.book).forEach((b) => b.lines.forEach((l) => { if (l.file) files.push(l.file.replace(/\?.*$/, "")); }));
  return files;
});
const log = await page.evaluate(() => window.loepProef.voiceLog());
await browser.close();

const heard = new Set(log.map((x) => x.file.replace(/\?.*$/, "")));
const cut = log.filter((x) => x.how && x.how !== "end").map((x) => `${x.file.replace(/\?.*$/, "")} (${x.how})`);
const missed = [...new Set(book)].filter((f) => !heard.has(f));
const lost = Object.entries(moments).filter(([, m]) => m.lost).map(([id, m]) => `${id} (${m.lost})`);
console.log(`played ${minutes} min${last ? ", ended at " + last.clock : ", stopped at the time limit"}; ${log.length} fragments, ${cut.length} cut off, ${missed.length} not played`);
if (cut.length) console.log("cut off:", cut.join(", "));
if (missed.length) console.log("not played:", missed.join(", "));
// A ring on a page the camera is not looking at lies off the stage, and that is fine; it only tells.
if (lost.length) console.log("rings off the stage (for information):", lost.join(", "));
if (errors.length) console.log("page errors:", errors.slice(0, 5).join(" | "));
let fail = cut.length + missed.length + errors.length + (last ? 0 : 1);

if (save) {
  writeFileSync(save, JSON.stringify({ size: `${w}x${h}`, moments }, null, 1) + "\n");
  console.log(`saved ${Object.keys(moments).length} moments to ${save}`);
}
if (against) {
  const stored = JSON.parse(readFileSync(against, "utf8")).moments;
  let less = 0;
  for (const [id, was] of Object.entries(stored)) {
    const now = moments[id];
    if (!now) { less++; console.log(`${id}: not seen`); continue; }
    const out = [];
    for (const k of ["marks", "rings", "red"]) if (now[k] < was[k]) out.push(`${k} ${was[k]} -> ${now[k]}`);
    const gone = was.open.filter((x) => !now.open.includes(x));
    if (gone.length) out.push(`no longer open: ${gone.join(", ")}`);
    if (out.length) { less++; console.log(`${id}: ${out.join("; ")}`); }
  }
  for (const id of Object.keys(moments)) if (!stored[id]) console.log(`${id}: new moment`);
  console.log(less ? `${less} moments show less than ${against}: look at them in the replay` : `no moment shows less than ${against}`);
}
process.exit(fail ? 1 : 0);
