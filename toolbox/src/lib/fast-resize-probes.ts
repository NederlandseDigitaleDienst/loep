import type { Locator, Page } from "playwright";
import { call } from "../browser/call.ts";
import { textSizes, withRaisedFontSize } from "../instruments/textsize.ts";
import { openSurface, type Env, type Surface } from "../session/surface.ts";
import { logsOut } from "./login.ts";
import type { OverflowProbe } from "./rundata.ts";

type Cut = { lost: boolean; linesCut: number; linesHidden: number; pixels: number; hiddenCharacters?: number };
export type Clipped = OverflowProbe["clipped"][number] & { textCut?: Cut };
const pathKey = (path: readonly string[]) => path.join(" >>> ");

/** Compare the contents of the same opened panel at the original and the effective 200% width. */
export async function openedContentAtZoom(page: Page, panel: Locator, options: { frame?: Page; keyboard?: boolean } = {}) {
  const normal = page.viewportSize();
  if (!normal || (!options.keyboard && normal.width < 1_000) || !await panel.isVisible()) return null;
  const zoom = { width: Math.floor(normal.width / 2), height: Math.floor(normal.height / 2) };
  const keyboardRoute = async () => {
    const anchor = options.frame ? await panel.evaluateHandle((root) => root.contains(document.activeElement) ? document.activeElement : null) : null;
    const focused = () => panel.evaluate((root) => {
      const active = document.activeElement as HTMLElement | null;
      if (!active || active === document.body || !root.contains(active) || !document.hasFocus()) return null;
      const { describe } = (window as unknown as { __loep: { describe: (element: Element) => { path: string[] } } }).__loep;
      const rendered = active.getBoundingClientRect();
      const left = Math.max(0, rendered.left);
      const right = Math.min(innerWidth, rendered.right);
      const top = Math.max(0, rendered.top);
      const bottom = Math.min(innerHeight, rendered.bottom);
      const x = (left + right) / 2;
      const y = (top + bottom) / 2;
      const hit = right > left && bottom > top ? document.elementFromPoint(x, y) : null;
      const associated = active instanceof HTMLInputElement ? [...(active.labels ?? [])].map((label) => label.innerText).join(" ") : "";
      return { path: describe(active).path, name: (active.getAttribute("aria-label") || active.innerText || associated || active.getAttribute("title") || "").trim().slice(0, 130),
        width: Math.round(rendered.width), withinViewport: Math.max(0, Math.round(right - left)), centerHit: !!hit && active.contains(hit) };
    }, undefined, { timeout: 500 }).catch(() => null);
    try {
      const route = [await focused()];
      const visited = new Set(route[0] ? [pathKey(route[0].path)] : []);
      for (let index = 0; index < 12; index++) {
        await page.keyboard.press("Tab");
        const entry = await focused();
        route.push(entry);
        if (entry) {
          const key = pathKey(entry.path);
          if (visited.has(key)) break;
          visited.add(key);
        }
      }
      return route;
    } finally {
      await anchor?.asElement()?.focus().catch(() => undefined);
      await anchor?.dispose();
    }
  };
  const read = async () => {
    const surface = await panel.evaluate((root) => {
      const { describe } = (window as unknown as { __loep: { describe: (element: Element) => { path: string[] } } }).__loep;
      const shown = (element: Element) => element.getClientRects().length > 0 && element.checkVisibility({ opacityProperty: true, visibilityProperty: true });
      const clean = (text: string | null | undefined) => (text ?? "").trim().replace(/\s+/gu, " ").slice(0, 170);
      const selector = "input,select,textarea,button,summary,a[href],h1,h2,h3,h4,h5,h6,p,li,th,td,[role=button],[role=link],[role=status]";
      const elements = [...root.querySelectorAll<HTMLElement>(selector)];
      if (root instanceof HTMLElement && root.matches(selector)) elements.unshift(root);
      const items = elements
        .filter(shown).map((element) => ({
          path: describe(element).path, tag: element.localName, text: clean(element.innerText || element.getAttribute("aria-label") || element.getAttribute("placeholder")),
          fontSize: Number.parseFloat(getComputedStyle(element).fontSize), control: element.matches("input,select,textarea,button,summary,a[href],[role=button],[role=link]"),
        }));
      const rect = root.getBoundingClientRect();
      return { path: describe(root).path, shown: shown(root), text: clean((root as HTMLElement).innerText), width: Math.round(rect.width), items };
    }, undefined, { timeout: 850 }).catch(() => null);
    if (!surface) return null;
    const { clipped } = await call<{ clipped: Clipped[] }>(options.frame ?? page, "overflowReport", true);
    const key = pathKey(surface.path);
    const within = clipped.filter(({ path, textCut }) => textCut?.lost && (pathKey(path) === key || pathKey(path).startsWith(`${key} >`)));
    return { ...surface, clipped: within, ...(options.keyboard && surface.shown ? { keyboardRoute: await keyboardRoute() } : {}) };
  };
  const before = await read();
  if (!before?.shown) return null;
  let at200;
  await page.setViewportSize(zoom);
  try {
    await page.waitForTimeout(140);
    at200 = await read();
  } finally {
    await page.setViewportSize(normal);
  }
  if (!at200) return { before: normal, zoom, path: before.path, at200: null };
  const comparison = (after: NonNullable<Awaited<ReturnType<typeof read>>>, scale: number) => {
    const old = new Map(before.clipped.map(({ path, textCut }) => [pathKey(path), textCut]));
    const current = new Map(after.items.map((item) => [pathKey(item.path), item]));
    const missing = before.items.filter((item) => !current.has(pathKey(item.path)));
    const undersized = before.items.flatMap((item) => {
      const at = current.get(pathKey(item.path));
      return at && item.text && Math.round((at.fontSize * scale / item.fontSize) * 100) < 195 ? [{ path: item.path, text: item.text, from: item.fontSize, to: at.fontSize * scale }] : [];
    });
    const clipped = after.clipped.filter(({ path, textCut }) => {
      const previous = old.get(pathKey(path));
      return !previous || (textCut?.hiddenCharacters ?? 0) > (previous.hiddenCharacters ?? 0) || (textCut?.linesHidden ?? 0) > (previous.linesHidden ?? 0);
    });
    return { shown: after.shown, text: after.text, panelWidth: after.width, items: after.items.length, controls: after.items.filter(({ control }) => control).length,
      ...(after.keyboardRoute ? { keyboardRoute: after.keyboardRoute } : {}),
      missing: missing.length, missingExamples: missing.slice(0, 9), undersized: undersized.length, undersizedExamples: undersized.slice(0, 6),
      newlyClipped: clipped.length, clippingExamples: clipped.slice(0, 6).map(({ path, text, textCut }) => ({ path, text, textCut })) };
  };
  const enlarged = comparison(at200, 2);
  let textOnly = null;
  if (options.keyboard || !enlarged.shown || enlarged.missing || enlarged.undersized || enlarged.newlyClipped) {
    const raised = await withRaisedFontSize(page, read).catch(() => null);
    if (raised) textOnly = comparison(raised, 1);
  }
  return { before: normal, zoom, path: before.path, base: { text: before.text, items: before.items.length, controls: before.items.filter(({ control }) => control).length, previouslyClipped: before.clipped.length,
    ...(before.keyboardRoute ? { keyboardRoute: before.keyboardRoute } : {}) },
    at200: enlarged, textOnly };
}

function layoutOfClippedText(page: Page, paths: readonly string[][]) {
  return page.evaluate((paths) => {
    const { resolve } = (window as unknown as { __loep: { resolve: (path: string[]) => HTMLElement | null } }).__loep;
    return paths.map((path) => {
      const element = resolve(path);
      if (!element) return null;
      const style = getComputedStyle(element);
      return { height: element.clientHeight, contentsHeight: element.scrollHeight, width: element.clientWidth, contentsWidth: element.scrollWidth,
        overflowX: style.overflowX, overflowY: style.overflowY, maximumHeight: style.maxHeight, lineClamp: style.webkitLineClamp };
    });
  }, paths);
}

/** Record the list controls around the same text whose painted lines were measured. */
export function clippedCardContexts(page: Page, paths: readonly string[][]) {
  return page.evaluate((paths) => {
    const { resolve } = (window as unknown as { __loep: { resolve: (path: string[]) => HTMLElement | null } }).__loep;
    return paths.map((path) => {
      const description = resolve(path);
      const card = description?.closest("article");
      if (!description || !card) return null;
      const title = card.querySelector<HTMLElement>("h2,h3,h4,[role=heading]");
      const measure = (element: HTMLElement) => ({ tag: element.localName, id: element.id || null,
        text: (element.getAttribute("aria-label") || element.innerText || "").trim().slice(0, 120),
        href: element instanceof HTMLAnchorElement ? element.href : null,
        controls: element.getAttribute("aria-controls"), expanded: element.getAttribute("aria-expanded"),
        visible: element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && element.getBoundingClientRect().height > 0 });
      const text = description.innerText.trim().replace(/\s+/g, " ");
      const controls = [...card.querySelectorAll<HTMLElement>("a[href],button,[role=button],summary,[aria-expanded],[aria-controls]")].slice(0, 14).map(measure);
      return { title: title?.innerText.trim().slice(0, 155) ?? null, lineClamp: getComputedStyle(description).webkitLineClamp,
        titleDestination: title?.querySelector<HTMLAnchorElement>("a[href]:not([download])")?.href ?? null,
        description: text.length <= 1_800 ? text : null,
        descriptionEnd: text.slice(-160), controls, matchingInlineDestination: controls.some(({ href }) => {
          if (!href) return false;
          const target = new URL(href);
          return target.origin === location.origin && target.pathname === location.pathname && target.search === location.search && Boolean(target.hash);
        }) };
    });
  }, paths);
}

type CardContext = NonNullable<Awaited<ReturnType<typeof clippedCardContexts>>[number]>;

/** Check the linked description in the same viewport and, when requested, in the alternative text size. */
export async function clippedCardDestinations(page: Page, cards: readonly (CardContext | null)[], viewport: { width: number; height: number }, env?: Env, textOnlyViewport?: { width: number; height: number }) {
  if (!env) return new Map<number, never>();
  const here = new URL(page.url());
  const trials = cards.flatMap((card, index) => {
    const url = card?.titleDestination ? URL.parse(card.titleDestination) : null;
    return card?.description && url && url.origin === here.origin && url.href !== here.href && !logsOut(url.href) && !/\.(?:pdf|zip|docx?|xlsx?)$/i.test(url.pathname)
      ? [{ index, url: url.href, description: card.description }] : [];
  }).slice(0, 2);
  const readings = await Promise.all(trials.map(async ({ index, url, description }) => {
    let surface: Surface | undefined;
    try {
      ({ surface } = await openSurface(env, { url, ...viewport, scheme: "light" }));
      const { page: linked, received } = surface;
      if (new URL(linked.url()).origin !== here.origin) return { index, url, error: "Doorgestuurd naar een ander domein." };
      const read = async () => {
        const scope = await linked.evaluate((description) => {
          const { describe } = (window as unknown as { __loep: { describe: (element: Element) => { path: string[] } } }).__loep;
          const found = [...document.querySelectorAll<HTMLElement>("p,dd,li")].find((element) => element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
            element.innerText.trim().replace(/\s+/g, " ").includes(description));
          if (!found) return null;
          const range = document.createRange();
          range.selectNodeContents(found);
          const { left, right } = range.getBoundingClientRect();
          return { path: describe(found).path, left: Math.round(left), right: Math.round(right), width: innerWidth };
        }, description);
        const { clipped } = scope ? await call<{ clipped: Clipped[] }>(linked, "overflowReport", true) : { clipped: [] };
        const cut = scope ? clipped.find(({ path }) => pathKey(path) === pathKey(scope.path))?.textCut ?? null : null;
        return { width: linked.viewportSize()?.width, sameText: scope !== null, matched: scope, clipped: cut };
      };
      const effectiveWidth = await read();
      let textOnly = null;
      if (textOnlyViewport) {
        await linked.setViewportSize(textOnlyViewport);
        textOnly = await withRaisedFontSize(linked, read);
      }
      return { index, url: linked.url(), status: received?.status() ?? null, effectiveWidth, textOnly };
    } catch (error) {
      return { index, url, error: String(error).split("\n")[0] };
    } finally {
      await surface?.context.close().catch(() => undefined);
    }
  }));
  return new Map(readings.map(({ index, ...reading }) => [index, reading]));
}

/** Compare the same text at its default size, at the effective zoom width and with text-only scaling. */
export async function clippedTextAtZoom(page: Page, env?: Env) {
  const normal = page.viewportSize();
  if (!normal) return null;
  const zoom = { width: Math.floor(normal.width / 2), height: Math.floor(normal.height / 2) };
  const read = async () => (await call<{ clipped: Clipped[] }>(page, "overflowReport", true)).clipped.filter(({ textCut }) => textCut?.lost);
  const before = new Map((await read()).map(({ path, textCut }) => [pathKey(path), textCut]));
  let candidates: Clipped[];
  let cardsAtZoom: Awaited<ReturnType<typeof clippedCardContexts>> = [];
  let boxAtZoom: Awaited<ReturnType<typeof layoutOfClippedText>> = [];
  await page.setViewportSize(zoom);
  try {
    await page.waitForTimeout(100);
    candidates = (await read()).filter(({ path, textCut }) => {
      const base = before.get(pathKey(path));
      return !base || (base.hiddenCharacters !== undefined && textCut?.hiddenCharacters !== undefined && textCut.hiddenCharacters > base.hiddenCharacters);
    }).slice(0, 16);
    if (candidates.length) boxAtZoom = await layoutOfClippedText(page, candidates.map(({ path }) => path));
    if (candidates.some(({ tag }) => tag === "p")) cardsAtZoom = await clippedCardContexts(page, candidates.map(({ path }) => path));
  } finally {
    await page.setViewportSize(normal);
  }
  if (!candidates.length) return null;
  const paths = candidates.map(({ path }) => path);
  const boxAtDefault = await layoutOfClippedText(page, paths);
  const sizesBefore = new Map((await textSizes(page)).map(({ path, drawn }) => [pathKey(path), drawn]));
  const alternative = await withRaisedFontSize(page, async () => ({
    sizes: new Map((await textSizes(page)).map(({ path, drawn }) => [pathKey(path), drawn])),
    clipped: new Map((await read()).map(({ path, textCut }) => [pathKey(path), textCut])),
    boxes: await layoutOfClippedText(page, paths),
    cards: cardsAtZoom.some(Boolean) ? await clippedCardContexts(page, candidates.map(({ path }) => path)) : [],
  })).catch(() => null);
  const alternatives = await clippedCardDestinations(page, cardsAtZoom, zoom, env, normal).catch(() => null);
  return { normal, zoom, candidates: candidates.map(({ tag, text, path, box, textCut, textOverflow }, index) => {
    const key = pathKey(path);
    return { tag, text, path, box, textCut, textOverflow, atDefault: sizesBefore.get(key) ?? null, clippingAtDefault: before.get(key) ?? null,
      layouts: { defaultSize: boxAtDefault[index], zoom: boxAtZoom[index], largerFont: alternative?.boxes[index] ?? null },
      withStandardFontDoubled: alternative?.sizes.get(key) ?? null, stillClippedWithStandardFontDoubled: alternative ? alternative.clipped.has(key) : null,
      clippingWithStandardFontDoubled: alternative?.clipped.get(key) ?? null, ...(cardsAtZoom[index] ? { cardAtZoom: cardsAtZoom[index], cardWithLargerFont: alternative?.cards[index] ?? null,
        detailReading: alternatives?.get(index) ?? null } : {}) };
  }) };
}
