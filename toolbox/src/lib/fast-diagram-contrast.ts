import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { PNG } from "pngjs";
import { sha256, writeFileAtomic } from "./canonical.ts";
import { contrastRatio, floorRatio, type Region, type Rgb } from "./contrast.ts";
import { inOrder } from "./atonce.ts";
import type { RunData } from "./rundata.ts";

type ThemePixels = { light: Rgb; dark: Rgb };
const rgb = (image: PNG, pixel: number): Rgb => [image.data[4 * pixel]!, image.data[4 * pixel + 1]!, image.data[4 * pixel + 2]!];
const hex = (colour: Rgb) => "#" + Buffer.from(colour).toString("hex");

function commonThemeSurface(light: PNG, dark: PNG): ThemePixels | null {
  const surfaces = new Map<number, { pair: ThemePixels; count: number }>();
  const numberOf = ([r, g, b]: Rgb) => r * 65536 + g * 256 + b;
  for (let pixel = 0; pixel < light.width * light.height; pixel += 7) {
    const pair = { light: rgb(light, pixel), dark: rgb(dark, pixel) };
    const key = numberOf(pair.light) * 16777216 + numberOf(pair.dark);
    const row = surfaces.get(key);
    if (row) row.count++;
    else surfaces.set(key, { pair, count: 1 });
  }
  const leading = [...surfaces.values()].reduce<{ pair: ThemePixels; count: number } | null>((best, row) => !best || row.count > best.count ? row : best, null);
  return leading && leading.count >= light.width * light.height / 18 && contrastRatio(leading.pair.light, leading.pair.dark) >= 3 ? leading.pair : null;
}

/** Find pieces of a drawing that contrast in light but fade against the dark paint beneath them. */
export function fadingGraphicParts(light: PNG, dark: PNG) {
  if (light.width !== dark.width || light.height !== dark.height) return null;
  const surface = commonThemeSurface(light, dark);
  if (!surface) return null;
  const { width, height } = light;
  const selected = new Uint8Array(width * height);
  const seenInLight = new Float32Array(selected.length);
  const seenInDark = new Float32Array(selected.length);
  const change = surface.light.map((value, i) => value - surface.dark[i]!);
  if (change.some((value) => Math.abs(value) < 30)) return null;
  const l = surface.light;
  const d = surface.dark;
  for (let pixel = 0; pixel < selected.length; pixel++) {
    const a = rgb(light, pixel);
    const b = rgb(dark, pixel);
    // The change between snapshots should match the same background seen through the same painted pixel.
    const fractions = a.map((value, i) => (value - b[i]!) / change[i]!);
    if (Math.max(...fractions) - Math.min(...fractions) > .025 || Math.max(...fractions) > .7 || Math.min(...fractions) < -.01) continue;
    const lightRatio = contrastRatio(a, l);
    const darkRatio = contrastRatio(b, d);
    if (lightRatio < 3 || darkRatio >= 3) continue;
    selected[pixel] = 1;
    seenInLight[pixel] = lightRatio;
    seenInDark[pixel] = darkRatio;
  }
  const parts = [];
  for (let start = 0; start < selected.length; start++) {
    if (!selected[start]) continue;
    const queue = [start];
    selected[start] = 0;
    let left = width, right = 0, top = height, bottom = 0, highestDark = 0, representative = start;
    for (let index = 0; index < queue.length; index++) {
      const current = queue[index]!;
      const x = current % width;
      const y = Math.floor(current / width);
      left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y);
      highestDark = Math.max(highestDark, seenInDark[current]!);
      if (seenInLight[current]! > seenInLight[representative]!) representative = current;
      for (let ny = Math.max(0, y - 1); ny <= Math.min(height - 1, y + 1); ny++) {
        for (let nx = Math.max(0, x - 1); nx <= Math.min(width - 1, x + 1); nx++) {
          const neighbour = ny * width + nx;
          if (!selected[neighbour]) continue;
          selected[neighbour] = 0;
          queue.push(neighbour);
        }
      }
    }
    const span = { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
    if (queue.length < 24 || Math.max(span.width, span.height) < 22 || queue.length > selected.length / 5) continue;
    parts.push({ span, pixels: queue.length, maxDarkRatio: floorRatio(highestDark),
      sample: { x: representative % width, y: Math.floor(representative / width), light: hex(rgb(light, representative)),
        dark: hex(rgb(dark, representative)), lightRatio: floorRatio(seenInLight[representative]!), darkRatio: floorRatio(seenInDark[representative]!) } });
  }
  return parts.length ? { surfaces: { light: hex(l), dark: hex(d) }, parts: parts.sort((a, b) => b.pixels - a.pixels).slice(0, 8) } : null;
}

async function snapshot(path: string) {
  const info = await stat(path).catch(() => null);
  if (!info || info.size < 24 || info.size > 2_500_000) return null;
  const bytes = await readFile(path);
  if (bytes.readUInt32BE(16) * bytes.readUInt32BE(20) > 10_000_000) return null;
  return PNG.sync.read(bytes);
}

function crop(source: PNG, box: Region): PNG | null {
  if (box.x < 0 || box.y < 0 || box.x + box.width > source.width || box.y + box.height > source.height) return null;
  const image = new PNG({ width: box.width, height: box.height });
  PNG.bitblt(source, image, box.x, box.y, box.width, box.height, 0, 0);
  return image;
}

/** Reuse the collected standard-window screenshots. Findings still require checking what the lines convey. */
export async function diagramContrast(run: RunData) {
  const seen = new Set<string>();
  const pages = run.pages.flatMap(({ label, dir, facts }) => {
    const diagrams = facts.images.filter(({ region, visible, src, box }) => visible && src && /^main/.test(region ?? "") &&
      box.width >= 170 && box.height >= 90 && box.width * box.height <= 900_000 && !seen.has(src) &&
      (facts.screenshotClippedAt === undefined || box.y + box.height <= facts.screenshotClippedAt.limit));
    const usable = diagrams.slice(0, 8);
    for (const { src } of usable) seen.add(src!);
    return usable.length ? [{ label, dir, diagrams: usable }] : [];
  });
  return (await inOrder(pages.length, 3, async (index) => {
    const { label, dir, diagrams } = pages[index]!;
    const [light, dark] = await Promise.all(["light", "dark"].map((theme) => snapshot(join(run.dir, dir, `screenshot-${theme}.png`)).catch(() => null)));
    if (!light || !dark) return [];
    const results = [];
    for (const image of diagrams) {
      const pair = [crop(light, image.box), crop(dark, image.box)];
      const finding = pair[0] && pair[1] ? fadingGraphicParts(pair[0], pair[1]) : null;
      if (!finding) continue;
      const images = await Promise.all(pair.map(async (picture, index) => {
        const bytes = PNG.sync.write(picture!);
        const scheme = index === 0 ? "light" : "dark";
        const path = join("interaction-evidence", `${label}-diagram-${sha256(image.path.join(" >>> ")).slice(0, 9)}-${scheme}.png`);
        await writeFileAtomic(join(run.dir, path), bytes);
        return { scheme, path, sha256: sha256(bytes) };
      }));
      results.push({ page: label, alt: image.alt, context: image.context, src: image.src, selector: image.path, images, ...finding });
    }
    return results;
  })).flat();
}
