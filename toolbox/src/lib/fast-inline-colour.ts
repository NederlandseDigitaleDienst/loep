import type { Locator, Page } from "playwright";
import { contrastRatio, floorRatio, type Rgb } from "./contrast.ts";

function opaqueRgb(value: string): Rgb | null {
  const colour = /^rgb\(\s*(\d+),\s*(\d+),\s*(\d+)\s*\)$/.exec(value);
  return colour ? [Number(colour[1]), Number(colour[2]), Number(colour[3])] : null;
}

/** Count visible inline-link styles and hover one real copy of each candidate style. */
export async function inspectInlineLinkStyles(page: Page, scope?: Locator, measureHover = true, onlyPaths?: readonly string[][]) {
  const main = page.locator("main,[role=main]").first();
  const links = scope ? scope.locator("a[href]") : page.locator(await main.count() ? "main a[href],[role=main] a[href]" : "body a[href]");
  const { candidates, coverage } = await links.evaluateAll((elements, onlyPaths) => {
    const { describe } = (window as unknown as { __loep: { describe: (element: Element) => { path: string[] } } }).__loep;
    type Reading = { index: number; score: number; text: string; href: string; context: string; path: string[]; linkColour: string; surroundingColour: string; restDecoration: string; otherRestCue: boolean; block: string; table: boolean };
    const groups = new Map<string, { representative: Reading; members: Pick<Reading, "text" | "href" | "path">[]; count: number }>();
    const requested = onlyPaths ? new Set(onlyPaths.map((path) => path.join(" >>> "))) : null;
    const listProse: Reading[] = [];
    const tablePaths = new Map<Element, string>();
    let visibleLinks = 0;
    let inlineLinks = 0;
    let nonColourCues = 0;
    let noStyleDifference = 0;
    for (const [index, element] of elements.entries()) {
      const link = element as HTMLAnchorElement;
      const text = link.innerText.trim().replace(/\s+/g, " ");
      const context = link.closest<HTMLElement>("p,li,td,th,dd,[role=cell],[role=gridcell]");
      if (!link.getClientRects().length || !link.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      visibleLinks++;
      if (!context || !text || text.length > 200 ||
          link.querySelector("img,svg,[role=img]") || link.matches("a.btn,[role=button]")) continue;
      const walker = document.createTreeWalker(context, NodeFilter.SHOW_TEXT);
      let prose: HTMLElement | null = null;
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const owner = node.parentElement;
        if (owner?.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && !owner.closest("a[href],button,[role=button]") && /[\p{L}\p{N}]{2,}/u.test(node.textContent ?? "")) {
          prose = owner;
          break;
        }
      }
      if (!prose) continue;
      inlineLinks++;
      const own = getComputedStyle(link);
      const outside = getComputedStyle(prose);
      if (own.textDecorationLine !== outside.textDecorationLine || own.fontWeight !== outside.fontWeight || own.fontStyle !== outside.fontStyle || own.fontFamily !== outside.fontFamily) {
        nonColourCues++;
        continue;
      }
      if (own.color === outside.color) {
        noStyleDifference++;
        continue;
      }
      if (own.backgroundImage !== "none" || Number(own.opacity) !== 1) continue;
      const literalAddress = /^https?:\/\//i.test(text);
      const external = link.origin !== location.origin;
      const cell = link.closest("td,th,[role=cell],[role=gridcell]");
      const table = cell?.closest("table,[role=table],[role=grid]");
      if (table && !tablePaths.has(table)) tablePaths.set(table, describe(table).path.join(" >>> "));
      const block = cell?.localName ?? context.localName;
      const score = Math.min(25, text.length) + (literalAddress && cell ? 9 : 0);
      const path = describe(link).path;
      if (requested && !requested.has(path.join(" >>> "))) continue;
      const key = requested ? path.join(" >>> ") : JSON.stringify([block, table && tablePaths.get(table), own.color, outside.color, own.fontFamily, link.className, literalAddress, external]);
      const borders = [own.borderTopStyle, own.borderRightStyle, own.borderBottomStyle, own.borderLeftStyle];
      const otherRestCue = own.textDecorationLine !== "none" || own.fontSize !== outside.fontSize || own.outlineStyle !== "none" ||
        borders.some((style) => style !== "none" && style !== "hidden") || own.boxShadow !== "none" ||
        own.backgroundColor !== outside.backgroundColor && own.backgroundColor !== "rgba(0, 0, 0, 0)" ||
        ["::before", "::after"].some((part) => {
          const generated = getComputedStyle(link, part);
          return !["normal", "none", '""'].includes(generated.content) || generated.backgroundImage !== "none";
        });
      const reading = { index, score, text, href: link.href, path, context: context.innerText.trim().replace(/\s+/g, " ").slice(0, 250),
        linkColour: own.color, surroundingColour: outside.color, restDecoration: own.textDecorationLine, otherRestCue, block, table: !!table };
      if (!requested && elements.length > 250 && block === "li" && !table && !literalAddress && text.length >= 30 &&
        reading.context.length - text.length >= 120 && context.querySelectorAll("a[href]").length === 1) listProse.push(reading);
      const group = groups.get(key) ?? { representative: reading, members: [], count: 0 };
      group.count++;
      if (group.members.length < 30) group.members.push({ text, href: link.href, path });
      if (score > group.representative.score) group.representative = reading;
      groups.set(key, group);
    }
    const sorted = [...groups.values()].sort((a, b) => b.representative.score - a.representative.score);
    const tableStyles = sorted.filter(({ representative }) => representative.table).slice(0, 9);
    const ordinary = sorted.filter(({ representative }) => !representative.table).slice(0, 9);
    const candidates = [...new Set([...tableStyles, ...ordinary, ...sorted])].slice(0, 18);
    const tested = new Set(candidates.map(({ representative }) => representative.index));
    for (const representative of listProse.filter(({ index }) => !tested.has(index)).sort((a, b) => b.text.length - a.text.length).slice(0, 4)) {
      candidates.push({ representative, members: [], count: 1 });
    }
    const colourOnly = [...groups.values()].reduce((total, { count }) => total + count, 0);
    return { candidates, coverage: { visibleLinks, inlineLinks, nonColourCues, noStyleDifference, colourOnly, colourStyleGroups: groups.size } };
  }, onlyPaths);
  const restContrasts = candidates.flatMap(({ representative }) => {
    const { path, text, context, linkColour, surroundingColour, restDecoration, otherRestCue } = representative;
    const linkInk = opaqueRgb(linkColour);
    const aroundInk = opaqueRgb(surroundingColour);
    if (otherRestCue || !linkInk || !aroundInk) return [];
    const ratio = contrastRatio(linkInk, aroundInk);
    return ratio < 3 ? [{ path, text, context, linkColour, surroundingColour, restDecoration, ratio: floorRatio(ratio), viewport: page.viewportSize(),
      nonColourCuesFound: false }] : [];
  });
  if (!candidates.length || !measureHover) return { measurements: [], restContrasts, coverage: { ...coverage, hoveredStyles: 0 } };
  const scroll = await page.evaluate(() => [scrollX, scrollY] as const);
  const results = [];
  let hoveredStyles = 0;
  const read = (element: Element) => {
    const style = getComputedStyle(element);
    const edge = (width: string, style: string) => Number.parseFloat(width) > 0 && !["none", "hidden"].includes(style) ? `${width} ${style}` : "";
    const generated = (part: string) => {
      const mark = getComputedStyle(element, part);
      return !["none", "normal", '""'].includes(mark.content) ? mark.content : mark.backgroundImage;
    };
    const { width, height } = element.getBoundingClientRect();
    return { colour: style.color, shape: [style.textDecorationLine, style.fontWeight, style.fontStyle, style.fontSize,
      edge(style.outlineWidth, style.outlineStyle), edge(style.borderBottomWidth, style.borderBottomStyle), style.boxShadow,
      style.backgroundImage, generated("::before"), generated("::after"), width, height] };
  };
  try {
    for (const { representative, members, count } of candidates) {
      const { index, score: _score, surroundingColour, linkColour: _linkColour, restDecoration: _restDecoration, otherRestCue: _otherRestCue, ...candidate } = representative;
      const link = links.nth(index);
      await page.mouse.move(0, 0);
      const rest = await link.evaluate(read, undefined, { timeout: 500 }).catch(() => null);
      if (!rest || !await link.hover({ timeout: 750 }).then(() => true).catch(() => false)) continue;
      const hovered = await link.evaluate(read, undefined, { timeout: 500 }).catch(() => null);
      if (hovered) hoveredStyles++;
      if (!hovered || hovered.colour === rest.colour || JSON.stringify(rest.shape) !== JSON.stringify(hovered.shape)) continue;
      await page.mouse.move(0, 0);
      let focused;
      try {
        const address = page.url();
        await link.focus({ timeout: 500 });
        await page.keyboard.press("Shift+Tab");
        if (page.url() === address) await page.keyboard.press("Tab");
        if (page.url() === address && await link.evaluate((element) => element === document.activeElement, undefined, { timeout: 500 })) focused = await link.evaluate(read, undefined, { timeout: 500 });
      } catch { /* The pointer measurement remains usable. */ }
      const normalInk = opaqueRgb(rest.colour);
      const pointedInk = opaqueRgb(hovered.colour);
      const aroundInk = opaqueRgb(surroundingColour);
      results.push({ ...candidate, visualCueChanged: false, surroundingColour, before: rest.colour, hover: hovered.colour, state: page.viewportSize(),
        sameRestStyleCount: count, otherRestExamples: members.filter(({ path }) => path.join(" >>> ") !== candidate.path.join(" >>> ")),
        ...(focused ? { focused: { colour: focused.colour, visualCueChanged: JSON.stringify(rest.shape) !== JSON.stringify(focused.shape), outline: focused.shape[4] } } : {}),
        contrastWithProse: normalInk && aroundInk ? floorRatio(contrastRatio(normalInk, aroundInk)) : null,
        hoverContrastWithProse: pointedInk && aroundInk ? floorRatio(contrastRatio(pointedInk, aroundInk)) : null });
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur()).catch(() => undefined);
    }
  } finally {
    await page.mouse.move(0, 0).catch(() => undefined);
    await page.evaluate(([left, top]) => scrollTo({ left, top, behavior: "instant" }), scroll).catch(() => undefined);
  }
  return { measurements: results, restContrasts, coverage: { ...coverage, hoveredStyles } };
}

export async function inlineLinkHoverStyles(page: Page) {
  return (await inspectInlineLinkStyles(page)).measurements;
}
