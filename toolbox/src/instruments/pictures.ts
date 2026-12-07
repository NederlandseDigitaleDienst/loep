import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "playwright";
import { call } from "../browser/call.ts";
import { sha256 } from "../lib/canonical.ts";
import { ocr, type OcrAnswer } from "./methods/ocr.ts";
import { Unavailable } from "./methods/registry.ts";

/** A picture smaller than this on either side holds no text a person reads. */
const MIN_SIDE = 16;
/** At most this many pictures per page or state; the rest are named as not read. */
const MAX_PICTURES = 120;

/** What text recognition found in one picture, or why it did not read it. */
export type PictureOcr = Pick<OcrAnswer, "hasText" | "text" | "words" | "confidence" | "sparseWords" | "smallTextContrast"> | { notReadNl: string };

export interface PictureText {
  /** The element (img, svg, canvas, object) or "achtergrond" for an element with a background image. */
  kind: string;
  tag: string;
  where: string;
  region: string | null;
  src: string | null;
  /** The text alternative in the code: alt, aria-label or the title of a drawing. */
  alt: string | null;
  /** For a background image: the text of the element itself, which recognition reads along. */
  ownText: string;
  box: { x: number; y: number; width: number; height: number };
  /** Browser load state of a native image when its pixels were captured. */
  imageState?: "loaded" | "fallback" | "pending";
  /** Hash of the picture as it was drawn: the same picture on another page is read once. */
  sha256: string | null;
  crop: string | null;
  /** Existing raster pixels read at more detail when the drawn size is too small for text recognition. */
  detailedCrop?: { crop: string; sha256: string; displayScale: number };
  ocr: PictureOcr;
}

export interface PictureReport {
  pictures: PictureText[];
  /** Pictures read here; the others were read before under the same hash, or not read. */
  recognised: number;
  /** Set when text recognition is not available on this machine. */
  unavailableNl?: string;
}

/**
 * What recognition found per hash of a picture, kept for the whole sweep. A reading that is still
 * under way is there as a promise: a page measured at the same time waits for it instead of reading the picture again.
 * The promise gives null when recognition is not available on this machine: the page that waited then finds that out itself.
 */
export type PictureCache = Map<string, PictureOcr | Promise<PictureOcr | null>>;

/**
 * Set `recognised` of each report to what it would have been with one page after the other, in the
 * order given: a picture counts on the first report that has it, and a picture read before (`seen`)
 * counts on none. Pages measured at the same time read a shared picture once, but not always on the
 * page that comes first. Returns the indexes of the reports that changed; `seen` is extended.
 */
export function recountRecognised(reports: PictureReport[], seen: Set<string>): number[] {
  const changed: number[] = [];
  for (const [index, report] of reports.entries()) {
    // Without text recognition nothing is read and nothing is kept for a later page.
    if (report.unavailableNl) continue;
    let recognised = 0;
    for (const picture of report.pictures) {
      if (picture.sha256 === null || picture.imageState === "fallback" || picture.imageState === "pending" || seen.has(picture.sha256)) continue;
      seen.add(picture.sha256);
      if (!("notReadNl" in picture.ocr)) recognised++;
    }
    if (recognised !== report.recognised) {
      report.recognised = recognised;
      changed.push(index);
    }
  }
  return changed;
}

async function detailedRaster(page: Page, path: string[], box: PictureText["box"]) {
  return page.evaluate(({ path, box }) => {
    const { resolve } = (window as unknown as { __loep: { resolve: (path: string[]) => Element | null } }).__loep;
    const image = resolve(path);
    if (!(image instanceof HTMLImageElement) || !image.complete || !image.naturalWidth || !image.naturalHeight) return null;
    const { filter, opacity, mixBlendMode, objectFit } = getComputedStyle(image);
    if (filter !== "none" || opacity !== "1" || mixBlendMode !== "normal" || objectFit === "cover") return null;
    const sampleWidth = Math.floor(Math.min(image.naturalWidth, box.width * 6, 3800));
    const sampleHeight = Math.round(sampleWidth * image.naturalHeight / image.naturalWidth);
    if (sampleWidth < box.width * 1.75 || sampleHeight < box.height * 1.75 || sampleWidth * sampleHeight > 5_300_000) return null;
    const canvas = document.createElement("canvas");
    canvas.width = sampleWidth;
    canvas.height = sampleHeight;
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.imageSmoothingQuality = "high";
    context.drawImage(image, 0, 0, sampleWidth, sampleHeight);
    try { return { data: canvas.toDataURL("image/png").split(",")[1]!, displayScale: Math.max(box.width / sampleWidth, box.height / sampleHeight) }; }
    catch { return null; }
  }, { path, box }).catch(() => null);
}

/**
 * Every picture on the page as it is now, cut out as it is drawn and read with text recognition
 * (WCAG 1.4.5): images, drawings, canvases and elements with a background image. The same picture
 * is read once in a sweep. Nothing is judged: a text in a logo is listed like a text in a banner.
 */
export async function picturesWithText(page: Page, dir: string, relative: string, cache: PictureCache, only?: ReadonlySet<string>): Promise<PictureReport> {
  type Found = { kind: string; tag: string; path: string[]; region: string | null; src: string | null; alt: string | null; ownText: string; box: PictureText["box"] };
  const all = await call<Found[]>(page, "pictures");
  const found = only ? all.filter(({ path }) => only.has(path.join(" >>> "))) : all;
  const pictures: PictureText[] = [];
  let recognised = 0;
  let detailed = 0;
  let unavailableNl: string | undefined;
  const work = await mkdtemp(join(tmpdir(), "loep-pictures-"));
  try {
    for (const [index, picture] of found.entries()) {
      const base = { kind: picture.kind, tag: picture.tag, where: picture.path.join(" >>> "), region: picture.region, src: picture.src, alt: picture.alt, ownText: picture.ownText, box: picture.box };
      if (index >= MAX_PICTURES) {
        pictures.push({ ...base, sha256: null, crop: null, ocr: { notReadNl: `niet gelezen: meer dan ${MAX_PICTURES} afbeeldingen op deze pagina` } });
        continue;
      }
      if (picture.box.width < MIN_SIDE || picture.box.height < MIN_SIDE) {
        pictures.push({ ...base, sha256: null, crop: null, ocr: { notReadNl: `kleiner dan ${MIN_SIDE} pixels: daar past geen leesbare tekst in` } });
        continue;
      }
      const jsHandle = await page.evaluateHandle((chain) => (window as unknown as { __loep: { resolve: (chain: string[]) => HTMLElement | null } }).__loep.resolve(chain), picture.path);
      const handle = jsHandle.asElement();
      const shot = handle ? await handle.screenshot({ animations: "disabled", timeout: 3000 }).catch(() => null) : null;
      const imageState = shot && handle && picture.tag === "img" ? await handle.evaluate((element) => {
        if (!(element instanceof HTMLImageElement)) return undefined;
        if (element.naturalWidth > 0) return "loaded" as const;
        return element.complete ? "fallback" as const : "pending" as const;
      }).catch(() => undefined) : undefined;
      await jsHandle.dispose().catch(() => undefined);
      if (!shot) {
        pictures.push({ ...base, sha256: null, crop: null, ocr: { notReadNl: "de afbeelding was niet uit te snijden (niet in beeld te brengen of van de pagina verdwenen)" } });
        continue;
      }
      const hash = sha256(shot);
      const name = `${hash.slice(0, 16)}.png`;
      if (!existsSync(join(dir, name))) {
        await mkdir(dir, { recursive: true });
        await writeFile(join(dir, name), shot);
      }
      if (imageState === "fallback" || imageState === "pending") {
        pictures.push({ ...base, imageState, sha256: hash, crop: `${relative}/${name}`,
          ocr: { notReadNl: imageState === "fallback"
            ? "Chromium heeft geen afbeeldingspixels geladen. De uitsnede kan de vervangende tekst tonen."
            : "Chromium meldde dat het beeld bij de opname nog niet klaar was." } });
        continue;
      }
      let read: PictureOcr | undefined = (await cache.get(hash)) ?? undefined;
      if (!read && unavailableNl) read = { notReadNl: unavailableNl };
      if (!read) {
        const path = join(work, name);
        await writeFile(path, shot);
        const reading = ocr(path, { sparse: true, smallTextContrast: picture.box.width >= 160 && picture.box.height >= 50 }).then(
          ({ languages: _languages, scale: _scale, ...answer }): PictureOcr => answer,
          (error: Error): PictureOcr => {
            if (error instanceof Unavailable) unavailableNl = `tekstherkenning is op deze machine niet beschikbaar: ${error.message}`;
            return { notReadNl: unavailableNl ?? `tekstherkenning gaf geen antwoord: ${(error.message ?? String(error)).split("\n")[0]}` };
          },
        );
        // Whoever asks for the same picture in the meantime waits for this reading.
        cache.set(hash, reading.then((answer) => (unavailableNl ? null : answer)));
        read = await reading;
        if (unavailableNl) cache.delete(hash);
        else {
          cache.set(hash, read);
          if (!("notReadNl" in read)) recognised++;
        }
      }
      let detailedCrop: PictureText["detailedCrop"];
      if (detailed < 2 && imageState === "loaded" && picture.alt?.trim() && picture.box.width >= 250 && picture.box.height >= 90 &&
        "words" in read && (read.words ?? 0) <= 2) {
        const raster = await detailedRaster(page, picture.path, picture.box);
        if (raster) {
          detailed++;
          const bytes = Buffer.from(raster.data, "base64");
          const detailedHash = sha256(bytes);
          const detailedName = `${detailedHash.slice(0, 16)}.png`;
          const key = `${detailedHash}:${raster.displayScale}`;
          const path = join(dir, detailedName);
          let enhanced = await cache.get(key);
          if (!enhanced) {
            const transient = join(work, detailedName);
            const pending = writeFile(transient, bytes).then(() => ocr(transient, { sparse: true, smallTextContrast: true, displayScale: raster.displayScale })).then(
              ({ languages: _languages, scale: _scale, ...answer }) => answer, () => null,
            );
            cache.set(key, pending);
            enhanced = await pending;
            if (enhanced) cache.set(key, enhanced);
            else cache.delete(key);
          }
          if (enhanced && "words" in enhanced && (enhanced.words > read.words || enhanced.smallTextContrast?.length)) {
            if (!existsSync(path)) await writeFile(path, bytes);
            read = enhanced;
            detailedCrop = { crop: `${relative}/${detailedName}`, sha256: detailedHash, displayScale: raster.displayScale };
          }
        }
      }
      pictures.push({ ...base, ...(imageState ? { imageState } : {}), sha256: hash, crop: `${relative}/${name}`, ...(detailedCrop ? { detailedCrop } : {}), ocr: read });
    }
  } finally {
    await rm(work, { recursive: true, force: true });
  }
  return { pictures, recognised, ...(unavailableNl ? { unavailableNl } : {}) };
}
