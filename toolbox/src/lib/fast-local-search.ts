import type { Locator, Page, Response } from "playwright";
import { join } from "node:path";
import { sha256, writeFileAtomic } from "./canonical.ts";
import { contrastRatio } from "./contrast.ts";
import { openedContentAtZoom } from "./fast-resize-probes.ts";

function currentResults(field: Locator) {
  return field.evaluate((input) => {
    const show = (element: Element) => element.getClientRects().length > 0 && element.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    let area = input.parentElement;
    for (let depth = 0; depth < 3 && area; depth++, area = area.parentElement) {
      if (area.matches("main,body,header,footer") || area.querySelectorAll("input[type=search],[role=searchbox]").length > 1) return null;
      if (!area.querySelector("[role=status],[aria-live],output") || !area.querySelector("ul,ol,[role=list]")) continue;
      const clean = (text: string | null | undefined) => (text ?? "").trim().replace(/\s+/g, " ").slice(0, 170);
      const path = (node: Element): string => {
        if (node.id) return "#" + CSS.escape(node.id);
        const { parentElement: parent, localName: tag } = node;
        return parent ? `${path(parent)} > ${tag}:nth-of-type(${[...parent.children].filter((child) => child.localName === tag).indexOf(node) + 1})` : tag;
      };
      const info = input instanceof HTMLInputElement ? [...(input.labels ?? [])].map((label) => label.innerText).join(" ") : "";
      const palette = (icon: Element): { colors: [number, number, number][]; paintPattern?: string } => {
        if (!(icon instanceof HTMLImageElement) || !icon.complete || !icon.naturalWidth) return { colors: [] };
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 24;
        const context = canvas.getContext("2d");
        if (!context) return { colors: [] };
        try {
          context.drawImage(icon, 0, 0, canvas.width, canvas.height);
          const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
          const colors = new Map<number, number>();
          const pixelAt = (index: number) => data[index + 3]! >= 240 ? data[index]! * 65536 + data[index + 1]! * 256 + data[index + 2]! : -1;
          for (let i = 0; i < data.length; i += 4) {
            const rgb = pixelAt(i);
            if (rgb === -1) continue;
            colors.set(rgb, (colors.get(rgb) ?? 0) + 1);
          }
          const common = [...colors].filter(([, count]) => count > 6).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([rgb]) => rgb);
          const drawing = new Uint8Array(data.length / 4);
          for (let index = 0; index < drawing.length; index++) {
            const rgb = pixelAt(index * 4);
            if (rgb === -1) drawing[index] = 65;
            else {
              const paint = common.findIndex((color) => Math.abs((color >> 16) - (rgb >> 16)) <= 5 &&
                Math.abs(((color >> 8) & 255) - ((rgb >> 8) & 255)) <= 5 && Math.abs((color & 255) - (rgb & 255)) <= 5);
              drawing[index] = paint < 0 ? 69 : 66 + paint;
            }
          }
          return { colors: common.map((rgb) => [rgb >> 16, (rgb >> 8) & 255, rgb & 255]),
            ...(common.length ? { paintPattern: String.fromCharCode(...drawing) } : {}) };
        } catch { return { colors: [] }; }
      };
      return { id: input.id || null, area: path(area), label: clean(info || input.getAttribute("aria-label") || input.getAttribute("placeholder")),
        notices: [...area.querySelectorAll("[role=status],[aria-live],output")].filter(show).slice(0, 6).map((element) => clean((element as HTMLElement).innerText)),
        statusRegions: [...area.querySelectorAll("[role=status],[aria-live],output")].filter(show).slice(0, 6).map((element) => ({
          path: path(element), text: clean((element as HTMLElement).innerText), role: element.getAttribute("role"), live: element.getAttribute("aria-live"),
          atomic: element.getAttribute("aria-atomic"), implicitStatus: element.localName === "output",
        })),
        resultControls: [...area.querySelectorAll('li a[href],li button,li [role=button],li [role=link],[role=listitem] a[href],[role=listitem] button')].filter(show).slice(0, 20).map((element) => ({
          path: path(element), text: clean((element as HTMLElement).innerText), href: element.getAttribute("href"), ariaLabel: element.getAttribute("aria-label"),
        })),
        items: [...area.querySelectorAll("li,[role=listitem]")].filter(show).slice(0, 20).map((element) => ({
          text: clean((element as HTMLElement).innerText),
          images: [...element.querySelectorAll("img,svg,[role=img]")].filter(show).slice(0, 5).map((icon) => ({
            src: icon.getAttribute("src"), tag: icon.localName, alt: icon.getAttribute("alt"), ariaLabel: icon.getAttribute("aria-label"),
            ariaHidden: icon.getAttribute("aria-hidden"), title: icon.getAttribute("title") ?? icon.querySelector("title")?.textContent ?? null, ...palette(icon),
          })),
        })),
      };
    }
    return null;
  });
}

async function resultKeyboardRoute(page: Page, area: string) {
  const stop = () => page.evaluate((area) => {
    const active = document.activeElement as HTMLElement | null;
    const selector = active?.id ? "#" + CSS.escape(active.id) : null;
    return { selector, tag: active?.localName ?? null, text: (active?.getAttribute("aria-label") || active?.innerText || "").trim().slice(0, 100),
      inside: !!active?.closest(area), document: performance.timeOrigin, url: location.href };
  }, area);
  const afterInput = await stop();
  const forward = [];
  for (let index = 0; index < 6; index++) {
    await page.keyboard.press("Tab");
    const reading = await stop();
    forward.push(reading);
    if (!reading.inside || reading.document !== afterInput.document || reading.url !== afterInput.url) break;
  }
  if (forward.some(({ document, url }) => document !== afterInput.document || url !== afterInput.url)) return { afterInput, forward, backward: null };
  await page.keyboard.press("Shift+Tab");
  return { afterInput, forward, backward: await stop() };
}

/** Use an in-page search field that already has a nearby live result list. Do not send a form. */
export async function inPlaceSearchResults(page: Page, term: string | null, proof: { run: string; page: string }) {
  const fields = page.locator("input[type=search]:visible,input[role=searchbox]:visible");
  const probes = [];
  for (let index = 0; index < Math.min(await fields.count(), 6); index++) {
    const field = fields.nth(index);
    if (await field.evaluate((input) => !!input.closest("form"))) continue;
    const before = await currentResults(field);
    if (!before) continue;
    const value = await field.inputValue({ timeout: 1_000 });
    const start = page.url();
    const viewport = page.viewportSize();
    const responses: { method: string; path: string; status: number }[] = [];
    const readResponse = (response: Response) => {
      if (responses.length >= 10 || !["fetch", "xhr"].includes(response.request().resourceType())) return;
      const url = new URL(response.url());
      responses.push({ method: response.request().method(), path: `${url.origin}${url.pathname}`, status: response.status() });
    };
    page.on("response", readResponse);
    const trials = [];
    try {
      const planned = [...new Set([term?.trim() || "data", "pa", "ar", "en"])];
      for (let attempt = 0; attempt < Math.min(4, planned.length); attempt++) {
        const search = planned[attempt]!;
        const responseOffset = responses.length;
        await field.fill(search, { timeout: 1_000 });
        await page.waitForTimeout(540);
        if (page.url() !== start) break;
        const after = await currentResults(field);
        if (after && JSON.stringify(after) !== JSON.stringify(before)) {
          const searchResponses = responses.slice(responseOffset);
          const region = page.locator(after.area);
          const accessibility = await region.ariaSnapshot({ timeout: 900 }).then((snapshot) => snapshot.slice(0, 4_500), () => null);
          let screenshot;
          if (after.items.some(({ images }) => images.length)) {
            const bytes = await region.screenshot({ animations: "disabled", timeout: 1_500 }).catch(() => null);
            if (bytes) {
              const path = join("zoekresultaten", `${proof.page}-${viewport?.width ?? 0}x${viewport?.height ?? 0}-${index + 1}-${trials.length + 1}.png`);
              await writeFileAtomic(join(proof.run, path), bytes);
              screenshot = { path, sha256: sha256(bytes) };
            }
          }
          const colors = new Map(after.items.flatMap(({ text, images }) => images.flatMap(({ src, colors, paintPattern, alt, ariaLabel, title }) =>
            src && colors[0] ? [[src, { text, fill: colors[0], alternative: alt || ariaLabel || title, paintPattern }] as const] : [])));
          const distinct = [...colors];
          const iconLuminance = distinct.flatMap(([src, { paintPattern, ...item }], index) => distinct.slice(index + 1).flatMap(([otherSrc, { paintPattern: otherPattern, ...other }]) => {
            const ratio = contrastRatio(item.fill, other.fill);
            return ratio > 1 && ratio < 3 ? [{ src, item, otherSrc, other, ratio: Math.round(ratio * 100) / 100,
              samePaintPattern: !!paintPattern && paintPattern === otherPattern }] : [];
          })).sort((a, b) => a.ratio - b.ratio).slice(0, 12);
          const keyboard = await resultKeyboardRoute(page, after.area).catch(() => null);
          const zoom: Awaited<ReturnType<typeof openedContentAtZoom>> = trials.length === 0 && page.url() === start
            ? await openedContentAtZoom(page, region).catch(() => null) : null;
          trials.push({ search, after, screenshot, iconLuminance, accessibility, keyboard, zoom, searchResponses });
          const resultTerm = after.items.find(({ text }) => text.length >= 5)?.text.match(/^\p{L}{4,20}/u)?.[0]?.toLowerCase();
          if (resultTerm && !planned.includes(resultTerm)) planned.splice(attempt + 1, 0, resultTerm);
        }
        if (trials.flatMap(({ after }) => after.items).some(({ images }) => images.length) && trials.length >= 2) break;
      }
    } finally {
      page.off("response", readResponse);
      if (page.url() === start) await field.fill(value, { timeout: 900 }).catch(() => undefined);
    }
    probes.push({ viewport, before, trials, responses });
    if (probes.length >= 2 || page.url() !== start) break;
  }
  return probes;
}
