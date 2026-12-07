import type { Page } from "playwright";
import { blend, contrastRatio, floorRatio, type Rgb } from "./contrast.ts";

const rgb = (colour: string | null): Rgb | null => {
  const parts = colour?.match(/^rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)(?:,\s*1(?:\.0+)?)?\s*\)$/i);
  return parts ? [Number(parts[1]), Number(parts[2]), Number(parts[3])] : null;
};

const contrast = (first: string | null, second: string | null): number | null => {
  const a = rgb(first);
  const b = rgb(second);
  return a && b ? floorRatio(contrastRatio(a, b)) : null;
};

const foreground = (colour: string, background: string | null): string => {
  const rgba = colour.match(/^rgba\(\s*(\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\s*\)$/);
  const under = rgb(background);
  if (!rgba || !under) return colour;
  return `rgb(${blend([Number(rgba[1]), Number(rgba[2]), Number(rgba[3])], Number(rgba[4]), under).join(", ")})`;
};

/** Record paired colours for the selected and unselected items of actual interface groups. */
export async function visibleStateColors(page: Page) {
  const measured = await page.evaluate(() => {
    const show = (element: Element) => element.getClientRects().length > 0 && element.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    const name = (element: Element) => ((element as HTMLElement).innerText || element.getAttribute("aria-label") || "").trim().replace(/\s+/g, " ").slice(0, 100);
    const paint = (element: Element) => {
      const style = getComputedStyle(element);
      let backdrop: string | null = null;
      for (let parent = element.parentElement; parent; parent = parent.parentElement) {
        const layer = getComputedStyle(parent);
        if (layer.backgroundImage !== "none" || Number(layer.opacity) < 1) break;
        if (layer.backgroundColor === "rgba(0, 0, 0, 0)" || layer.backgroundColor === "transparent") continue;
        backdrop = layer.backgroundColor;
        break;
      }
      const background = style.backgroundImage !== "none" ? null : style.backgroundColor === "rgba(0, 0, 0, 0)" ? backdrop : style.backgroundColor;
      const generated = (pseudo: string) => {
        const content = getComputedStyle(element, pseudo).content;
        return ["none", "normal", '""'].includes(content) ? null : content?.slice(0, 80);
      };
      return { name: name(element), foreground: style.color, background, backdrop, opacity: Number(style.opacity),
        decoration: style.textDecorationLine, weight: style.fontWeight,
        border: style.borderBottom, outline: style.outline, before: generated("::before"), after: generated("::after"), markup: element.outerHTML.slice(0, 360),
        classes: [...element.classList].filter((value) => value !== "disabled").sort().join(" ") };
    };
    const navigationSelected = 'a[aria-current]:not([aria-current=false]),a.active,li.active > a';
    const disabled = 'a.disabled,a[aria-disabled=true]';
    return [...document.querySelectorAll(`[role=tab][aria-selected=true],${navigationSelected},${disabled},button[aria-pressed=true]`)]
      .filter(show).sort((a, b) => Number(b.matches(disabled)) - Number(a.matches(disabled))).slice(0, 20).flatMap((element) => {
      const tag = element.getAttribute("role") === "tab" ? "Tabblad" : element.matches(disabled) ? "Uitgeschakeld anker" : element.localName === "a" ? "Navigatie" : "Knop";
      const group = tag === "Tabblad" ? element.closest("[role=tablist]") : tag === "Navigatie" ? element.closest("nav,[role=navigation],ul,ol") : tag === "Uitgeschakeld anker"
        ? element.closest("ul,ol,[role=group],[role=navigation],nav") ?? element.parentElement : element.closest('[role=group],fieldset');
      if (!group || !name(element)) return [];
      const others = tag === "Tabblad" ? '[role=tab][aria-selected=false]' : tag === "Knop" ? 'button[aria-pressed=false]' : 'a[href]';
      const peer = [...group.querySelectorAll(others)].find((node) => !node.matches(`${navigationSelected},${disabled}`) && show(node) && name(node));
      return peer || tag === "Uitgeschakeld anker" ? [{ kind: tag, selected: paint(element), unselected: peer ? paint(peer) : null, width: innerWidth,
        scheme: matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light" }] : [];
    });
  });
  return measured.map(({ selected, unselected, ...reading }) => {
    const visible = (style: typeof selected) => {
      const composite = (colour: string | null) => {
        if (style.opacity === 1) return colour;
        const front = rgb(colour);
        const behind = rgb(style.backdrop);
        return front && behind ? `rgb(${blend(front, style.opacity, behind).join(", ")})` : null;
      };
      return { ...style, paintedForeground: composite(foreground(style.foreground, style.background)), paintedBackground: composite(style.background) };
    };
    const active = visible(selected);
    if (!unselected) return { ...reading, selected: active, unselected: null, contrast: null };
    const rest = visible(unselected);
    return { ...reading, selected: active, unselected: rest, contrast: { background: contrast(active.paintedBackground, rest.paintedBackground),
      foreground: contrast(active.paintedForeground, rest.paintedForeground), selectedText: contrast(active.paintedForeground, active.paintedBackground),
      unselectedText: contrast(rest.paintedForeground, rest.paintedBackground) } };
  });
}

/** Use the same control at the same width when its whole local group is unavailable. */
export function pairDisabledControlColors(rows: readonly { page: string; rows: Awaited<ReturnType<typeof visibleStateColors>> }[]) {
  const measured = rows.flatMap(({ page, rows }) => rows.filter(({ kind }) => kind === "Uitgeschakeld anker").map((row) => ({ page, ...row })));
  return measured.flatMap(({ page, selected, scheme, width, unselected }) => {
    if (unselected || !selected.classes) return [];
    const peer = measured.find((peer) => peer.page !== page && peer.scheme === scheme && peer.width === width
      && peer.unselected?.classes === selected.classes && peer.unselected.name === selected.name);
    if (!peer?.unselected) return [];
    const available = peer.unselected;
    return [{ page, width, scheme, disabled: selected, availableOn: peer.page, available,
      backgroundRatio: contrast(selected.paintedBackground, available.paintedBackground),
      foregroundRatio: contrast(selected.paintedForeground, available.paintedForeground) }];
  });
}
