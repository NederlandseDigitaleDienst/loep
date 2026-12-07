import { execFile } from "node:child_process";
import { copyFile, link, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { DomUtils, parseDocument } from "htmlparser2";
import { firefox } from "playwright";
import { PNG } from "pngjs";
import { inOrder } from "./atonce.ts";
import { sha256, sha256File } from "./canonical.ts";
import { containsColour, contrastRatio, dominantColour, type Rgb } from "./contrast.ts";
import { pdfReadingConnections, pdfReadingGroups } from "./pdf-structure-order.ts";
import type { RunData } from "./rundata.ts";

const exec = promisify(execFile);
const PDF_ZOOM = 3;

/** Read the viewer title of an already downloaded PDF with an empty title field. */
export async function pdfViewerTitles(run: RunData) {
  const documents = (run.documents ?? []).flatMap(({ label, dir, item, facts }) => {
    if (facts?.status !== "read" || !facts.pdf?.tagged || facts.title?.trim() || !facts.sha256) return [];
    const encodedName = new URL(item.url).pathname.split("/").at(-1) ?? "";
    let fileName: string;
    try { fileName = decodeURIComponent(encodedName); } catch { return []; }
    if (!/^[^/\\\u0000]+\.pdf$/iu.test(fileName)) return [];
    return [{ document: label, fileName, file: resolve(run.dir, dir, "original.pdf"), hash: facts.sha256 }];
  });
  if (!documents.length) return [];
  const browser = await firefox.launch({ firefoxUserPrefs: { "pdfjs.disabled": false, "pdfjs.enableScripting": false } }).catch(() => null);
  if (!browser) return [];
  const scratch = await mkdtemp(join(tmpdir(), "loep-pdf-title-")).catch(() => null);
  try {
    if (!scratch) return [];
    const context = await browser.newContext({ offline: true });
    const version = browser.version();
    const titles = await inOrder(documents.length, 2, async (index) => {
      const { document: documentLabel, fileName, file, hash } = documents[index]!;
      const folder = join(scratch, String(index));
      const named = join(folder, fileName);
      const currentHash = await sha256File(file).catch(() => null);
      if (currentHash !== hash) return null;
      const page = await context.newPage();
      try {
        await mkdir(folder);
        await link(file, named).catch(() => copyFile(file, named));
        await page.goto(pathToFileURL(named).href, { waitUntil: "domcontentloaded", timeout: 5_000 });
        await page.waitForFunction(() => !!document.title.trim(), undefined, { timeout: 2_000 });
        return { document: documentLabel, fileName, name: "Firefox", version, title: await page.title() };
      } catch {
        return null;
      } finally {
        await page.close().catch(() => undefined);
      }
    });
    return titles.filter((title) => title !== null);
  } finally {
    await browser.close().catch(() => undefined);
    if (scratch) await rm(scratch, { recursive: true, force: true });
  }
}

export function parsePdfLayout(xml: string) {
  return DomUtils.getElementsByTagName("page", parseDocument(xml, { xmlMode: true }).children).map((page) => {
    const fonts = new Map(DomUtils.getElementsByTagName("fontspec", page.children).map(({ attribs }) => [attribs.id, attribs]));
    const rows = DomUtils.getElementsByTagName("text", page.children).flatMap((node) => {
      const { top, left, height, width, font } = node.attribs;
      const text = DomUtils.textContent(node).replace(/\s+/g, " ").trim().slice(0, 360);
      const box = { top: Number(top), left: Number(left), height: Number(height), width: Number(width) };
      if (!text || !Object.values(box).every(Number.isFinite) || box.width <= 0 || box.height <= 0) return [];
      const hrefs = DomUtils.getElementsByTagName("a", node.children).flatMap(({ attribs }) => attribs.href ? [attribs.href.slice(0, 400)] : []);
      const style = fonts.get(font);
      return [{ text, ...box, colour: style?.color ?? null, fontSizePt: style?.size ? Number(style.size) / PDF_ZOOM : null, fontFamily: style?.family ?? null, hrefs }];
    });
    return { page: Number(page.attribs.number), width: Number(page.attribs.width), height: Number(page.attribs.height), rows };
  });
}

function labelBackground(image: PNG, page: ReturnType<typeof parsePdfLayout>[number], row: typeof page.rows[number]) {
  if (!row.colour || !/^#[\da-f]{6}$/i.test(row.colour) || !page.width || !page.height) return null;
  const sx = image.width / page.width;
  const sy = image.height / page.height;
  const left = Math.max(0, Math.ceil(row.left * sx));
  const right = Math.min(image.width, Math.floor((row.left + row.width) * sx));
  const top = Math.max(0, Math.ceil(row.top * sy));
  const bottom = Math.min(image.height, Math.floor((row.top + row.height) * sy));
  const region = { x: left, y: top, width: right - left, height: bottom - top };
  if (region.width < 5 || region.height < 3) return null;
  const foreground = [1, 3, 5].map((index) => Number.parseInt(row.colour!.slice(index, index + 2), 16)) as Rgb;
  const background = dominantColour(image, region, 1);
  if (!background || background.share < 0.6 || background.colour.every((channel, index) => channel === foreground[index]) || !containsColour(image, region, foreground)) return null;
  const ratio = contrastRatio(foreground, background.colour);
  return { background: `#${Buffer.from(background.colour).toString("hex")}`, ratio: Math.round(ratio * 100) / 100, source: "dominante kleur van pixels onder het tekstvak" };
}

/** Record positioned text and actual link action targets even when the structure tree is empty. */
export async function pdfLayouts(run: RunData) {
  return (await Promise.all((run.documents ?? []).flatMap(({ facts, dir, label }) => {
    if (facts?.kind !== "pdf" || facts.status !== "read" || !facts.sha256) return [];
    return [(async () => {
      const path = join(run.dir, dir, "original.pdf");
      const file = await readFile(path).catch(() => null);
      if (!file || sha256(file) !== facts.sha256) return null;
      // Only inspect the pages with captured images, and keep source order instead of sorting by position.
      const count = Math.min(3, facts.files.pageImages.length);
      if (!count) return null;
      const options = { timeout: 8_000, maxBuffer: 2_000_000 };
      const [extracted, stream, tagText] = await Promise.all([
        exec("pdftohtml", ["-xml", "-i", "-nomerge", "-noroundcoord", "-zoom", String(PDF_ZOOM), "-f", "1", "-l", String(count), "-stdout", path], options).catch(() => null),
        exec("pdftotext", ["-raw", "-f", "1", "-l", String(count), path, "-"], options).catch(() => null),
        facts.files.tagTree && facts.pdf?.tagTextRead ? readFile(join(run.dir, facts.files.tagTree), "utf8").catch(() => null) : null,
      ]);
      if (!extracted) return null;
      const pages = await Promise.all(parsePdfLayout(extracted.stdout).map(async (page) => {
        const screenshot = facts.files.pageImages[page.page - 1];
        const [detailed, trace] = await Promise.all([
          page.rows.some(({ hrefs }) => hrefs.length)
            ? exec("pdftoppm", ["-f", String(page.page), "-l", String(page.page), "-singlefile", "-png", "-aa", "no", "-scale-to", "2400", path], { ...options, encoding: "buffer" }).then(({ stdout }) => stdout).catch(() => null)
            : null,
          tagText && page.rows.length >= 15
            ? exec("mutool", ["draw", "-q", "-F", "trace", "-o", "-", path, String(page.page)], { ...options, maxBuffer: 8_000_000 }).then(({ stdout }) => stdout).catch(() => null)
            : null,
        ]);
        const image = detailed || screenshot
          ? await (detailed ? Promise.resolve(detailed) : readFile(join(run.dir, screenshot!))).then((png) => PNG.sync.read(png)).catch(() => null)
          : null;
        const rows = page.rows.map((row, index) => ({ index, ...row, ...(image && row.colour ? { pixelBackground: labelBackground(image, page, row) } : {}) }));
        return { page: page.page, screenshot, total: rows.length, rows: rows.slice(0, 180), links: rows.filter(({ hrefs }) => hrefs.length).slice(0, 100),
          connections: trace && tagText ? pdfReadingConnections(trace, page.rows, tagText, page.page, PDF_ZOOM) : [],
          regions: trace && tagText ? pdfReadingGroups(trace, page.rows, tagText, page.page, PDF_ZOOM) : [],
          contentStreamOrder: stream?.stdout.split("\f")[page.page - 1]?.trim().slice(0, 6_000) ?? null };
      }));
      return { document: label, sha256: facts.sha256, tagTreeRead: facts.pdf?.tagTextRead ?? false, tags: facts.pdf?.tags ?? null, pages };
    })()];
  }))).filter((layout) => layout !== null);
}
