#!/usr/bin/env node
/**
 * Draws the pictures and the two versions of the pdf of the site with hard pages. Run once by hand, from toolbox/:
 *
 *   node fixtures/lastig/src/bestanden/make.ts
 *
 * The output is committed and build.ts only copies it: another Chromium writes other bytes.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { launchBrowser } from "../../../../src/browser/session.ts";

const HERE = import.meta.dirname;
const PICTURES = join(HERE, "..", "beeld");

const tree = (x: number, y: number, size: number): string =>
  `<rect x="${x - size / 12}" y="${y}" width="${size / 6}" height="${size * 0.6}" fill="#5b4430"/><circle cx="${x}" cy="${y - size / 6}" r="${size / 2.4}" fill="#3f6b3a"/><circle cx="${x + size / 4}" cy="${y}" r="${size / 3.4}" fill="#4c7d45"/>`;
const person = (x: number, y: number, shirt: string, lean = 0): string =>
  `<g transform="translate(${x} ${y}) rotate(${lean})"><circle cx="0" cy="-62" r="14" fill="#c99470"/><rect x="-15" y="-46" width="30" height="48" rx="8" fill="${shirt}"/><path d="M-8 0 L-20 40 M8 0 L22 36" stroke="#26323a" stroke-width="10" stroke-linecap="round"/><path d="M-14 -38 L-32 -14 M14 -38 L32 -22" stroke="#c99470" stroke-width="8" stroke-linecap="round"/></g>`;
const forest = `<rect width="640" height="360" fill="#cfe3ea"/><rect y="230" width="640" height="130" fill="#b9a583"/>${[40, 130, 520, 600].map((x) => tree(x, 150, 150)).join("")}`;

const SCENES: Record<string, { width: number; height: number; svg: string }> = {
  "lopers.png": {
    width: 640,
    height: 360,
    svg: `${forest}<path d="M190 90 L450 96" stroke="#444" stroke-width="2"/><rect x="230" y="92" width="180" height="40" fill="#e7e2cf"/><text x="320" y="118" font-size="20" text-anchor="middle" fill="#5a5a5a">KANOVERHUUR</text>${person(220, 290, "#b3261e", 8)}${person(320, 300, "#20508c", 8)}${person(430, 292, "#6b3fa0", 8)}`,
  },
  "bord.png": {
    width: 640,
    height: 360,
    svg: `<rect width="640" height="360" fill="#8fb8cf"/><rect y="260" width="640" height="100" fill="#8d9c62"/><rect x="306" y="220" width="28" height="140" fill="#5b4430"/><rect x="110" y="40" width="420" height="190" fill="#ffffff" stroke="#a11212" stroke-width="10"/><text x="320" y="100" font-size="36" font-weight="700" text-anchor="middle" fill="#a11212">Zwemmen verboden</text><text x="320" y="150" font-size="30" text-anchor="middle" fill="#1b1f1c">tot en met 1 juli</text><text x="320" y="198" font-size="30" text-anchor="middle" fill="#1b1f1c">Blauwalg in het water</text>`,
  },
  "vrijwilliger.png": {
    width: 640,
    height: 360,
    svg: `${forest}<g transform="translate(300 320) scale(2.4)"><circle cx="0" cy="-88" r="16" fill="#c99470"/><rect x="-26" y="-70" width="52" height="70" rx="8" fill="#e8c51c"/><text x="0" y="-34" font-size="15" font-weight="700" text-anchor="middle" fill="#1b1f1c">CREW</text><path d="M24 -58 L58 -40" stroke="#c99470" stroke-width="9" stroke-linecap="round"/><rect x="56" y="-54" width="10" height="16" fill="#d6eef8" stroke="#4d7f94"/></g>${person(520, 300, "#20508c")}`,
  },
  "dank.png": {
    width: 640,
    height: 160,
    svg: `<rect width="640" height="160" fill="#1a5632"/><text x="320" y="70" font-size="36" font-weight="700" text-anchor="middle" fill="#ffffff">Dank aan alle vrijwilligers</text><text x="320" y="120" font-size="28" text-anchor="middle" fill="#ffffff">Tot volgend jaar op 12 juni</text>`,
  },
  "actie.png": {
    width: 640,
    height: 300,
    svg: `<g transform="translate(0 -60)">${forest}</g><rect x="230" y="30" width="180" height="230" fill="#f7f1dc" stroke="#5b4430" stroke-width="6"/><text x="320" y="90" font-size="28" font-weight="700" text-anchor="middle" fill="#1b1f1c">Opruimdag</text><text x="320" y="130" font-size="24" text-anchor="middle" fill="#1b1f1c">zaterdag</text><text x="320" y="164" font-size="24" text-anchor="middle" fill="#1b1f1c">9 mei</text><path d="M300 190 h40 l-6 50 h-28 z" fill="#3f6b3a"/>${person(120, 250, "#b3261e")}${person(530, 250, "#6b3fa0")}`,
  },
  "vlonder.png": {
    width: 900,
    height: 420,
    svg: `<rect width="900" height="420" fill="#d5e8f0"/><rect width="150" height="420" fill="#ecdcae"/><rect x="150" y="180" width="480" height="70" fill="#c9a26b" stroke="#33261a" stroke-width="3"/>${Array.from({ length: 23 }, (_, index) => `<path d="M${170 + index * 20} 180 v70" stroke="#33261a"/>`).join("")}<rect x="630" y="130" width="170" height="170" fill="#c9a26b" stroke="#33261a" stroke-width="3"/><path d="M630 124 H806 V306 H760 M680 306 H630" stroke="#7a2f0b" stroke-width="7" fill="none"/><rect x="680" y="300" width="80" height="60" fill="#e5cfa8" stroke="#33261a" stroke-width="2"/><path d="M680 315 h80 M680 330 h80 M680 345 h80" stroke="#33261a"/><rect x="360" y="186" width="70" height="16" fill="#33261a"/>`,
  },
};

const REPORT = `<!doctype html><html lang="nl"><head><meta charset="utf-8"><title>Jaarverslag 2003</title><style>@page { size: A4; margin: 25mm; } body { font: 12pt sans-serif; margin: 0; } h1 { font-size: 30pt; margin: 90mm 0 0; break-after: page; }</style></head><body><h1>Jaarverslag 2003</h1><h2>Bezoekers</h2><p>In 2003 kwamen er meer bezoekers dan in het jaar ervoor. De meeste mensen kwamen in de zomer, om te zwemmen en te varen.</p><h2>Paden</h2><p>De paden aan de noordkant zijn hersteld. Aan de zuidkant kwam een nieuw fietspad.</p></body></html>`;

const browser = await launchBrowser();
try {
  const page = await browser.newPage();
  for (const [name, { width, height, svg }] of Object.entries(SCENES)) {
    await page.setViewportSize({ width, height });
    await page.setContent(`<body style="margin:0"><svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="sans-serif" style="display:block">${svg}</svg></body>`);
    writeFileSync(join(PICTURES, name), await page.screenshot());
  }
  await page.setContent(REPORT);
  writeFileSync(join(HERE, "jaarverslag.b.pdf"), await page.pdf({ preferCSSPageSize: true, tagged: true }));
  // The other version: the same two pages as pictures without a word about what they say.
  await page.setViewportSize({ width: 794, height: 1123 });
  const scans: string[] = [];
  for (const part of ['<h1 style="margin-top:400px;font-size:44px">Jaarverslag 2003</h1>', REPORT.slice(REPORT.indexOf("<h2>"), REPORT.indexOf("</body>"))]) {
    await page.setContent(`<body style="margin:90px;font:18px sans-serif;background:#fbfaf4">${part}</body>`);
    scans.push((await page.screenshot()).toString("base64"));
  }
  await page.setContent(`<!doctype html><html lang="nl"><head><title>Jaarverslag 2003</title><style>@page { size: A4; margin: 0; } body { margin: 0; } img { display: block; width: 210mm; height: 296mm; }</style></head><body>${scans.map((scan) => `<img alt="" src="data:image/png;base64,${scan}">`).join("")}</body></html>`);
  writeFileSync(join(HERE, "jaarverslag.a.pdf"), await page.pdf({ preferCSSPageSize: true, tagged: true }));
} finally {
  await browser.close();
}
