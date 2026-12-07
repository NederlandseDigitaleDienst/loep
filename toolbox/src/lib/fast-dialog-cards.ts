import type { Page } from "playwright";
import { call } from "../browser/call.ts";
import type { TabStop } from "./rundata.ts";

/** Use a recorded dialog opener to find other labelled cards in the same list. */
export async function dialogCardActivation(page: Page, opener: string) {
  const found = await page.evaluate((selector) => {
    const heading = "h1,h2,h3,h4,h5,h6,[role=heading]";
    const shown = (element: Element) => element.getClientRects().length > 0 && element.checkVisibility({ visibilityProperty: true });
    const segment = (element: Element) => `${element.localName}:nth-of-type(${[...(element.parentElement?.children ?? [])]
      .filter((other) => other.localName === element.localName).indexOf(element) + 1})`;
    const path = (element: Element): string => {
      if (element.id && document.querySelectorAll(`#${CSS.escape(element.id)}`).length === 1) return `#${CSS.escape(element.id)}`;
      const { localName, parentElement } = element;
      if (!parentElement) return localName;
      return `${path(parentElement)} > ${segment(element)}`;
    };
    const initial = document.querySelector(selector);
    if (!initial || !shown(initial)) return null;
    for (let card: Element | null = initial, level = 0; card && level < 3; card = card.parentElement, level++) {
      if (card.matches("main,body,html") || card.closest("form,a[href]")) break;
      const peers = [...(card.parentElement?.children ?? [])].filter((element) =>
        element.localName === card!.localName && [...card!.classList].some((name) => element.classList.contains(name)) && shown(element));
      if (peers.length < 2) continue;
      const positions = [];
      for (let element: Element | null = initial; element && element !== card; element = element.parentElement) positions.unshift(segment(element));
      const peerTarget = positions.length ? `:scope > ${positions.join(" > ")}` : null;
      const cards = peers.flatMap((element) => {
        const title = element.querySelector<HTMLElement>(heading);
        const target = peerTarget ? element.querySelector(peerTarget) : element;
        const name = (title?.innerText || element.getAttribute("aria-label") || "").trim();
        if (!title || !target || !shown(target) || target.closest("form,a[href]") || !name || /\b(verwijder|uitloggen|verzend|bestel|delete|log out|submit|purchase)\b/i.test(name)) return [];
        return [{ name: name.slice(0, 170), card: path(element), target: path(target), tag: element.localName, role: element.getAttribute("role"), tabIndex: (element as HTMLElement).tabIndex,
          keyboardAlternatives: [...element.querySelectorAll<HTMLElement>("a[href],button,input,summary,[tabindex]")]
            .filter((child) => child.tabIndex >= 0 && !child.matches(":disabled") && shown(child)).slice(0, 5).map((child) => (child.getAttribute("aria-label") || child.innerText).trim().slice(0, 90)) }];
      });
      if (cards.length > 1 && cards.some(({ target, card: key }) => (document.querySelector(target) === initial || document.querySelector(key) === initial))) return cards;
    }
    return null;
  }, opener);
  if (!found) return null;
  const url = page.url();
  const panels = page.locator("[hidden],dialog,[role=dialog]");
  const hiddenPanels = await panels.evaluateAll((elements) => elements.flatMap((element) => {
    if (element.getClientRects().length || !element.querySelector("h1,h2,h3,h4,h5,h6,[role=heading]")) return [];
    const mark = element.id ? `#${CSS.escape(element.id)}` : [...element.classList].map((token) => `.${CSS.escape(token)}`).join("");
    // The marker must also find the same part after the hidden attribute changes.
    return mark && document.querySelectorAll(mark).length === 1 ? [mark] : [];
  }));
  if (!hiddenPanels.length) return null;
  const trials = [];
  for (const card of found.slice(0, 8)) {
    const target = page.locator(card.target);
    const cardElement = page.locator(card.card);
    const canFocus = (locator: typeof target) => locator.focus({ timeout: 500 }).then(() => locator.evaluate((element) => document.activeElement === element), () => false);
    const directFocus = await canFocus(target);
    const focusable = directFocus || (card.card !== card.target && await canFocus(cardElement));
    const accessibility = (await (directFocus ? target : cardElement).ariaSnapshot({ timeout: 600 }).catch(() => "")).slice(0, 350);
    const operation = focusable ? "Enter" : "click";
    const acted = await (focusable ? page.keyboard.press("Enter") : target.click({ timeout: 850 })).then(() => true, () => false);
    let panel = null;
    if (acted && page.url() === url) {
      for (const selector of hiddenPanels) {
        const opened = page.locator(selector);
        if (!await opened.isVisible()) continue;
        const title = await opened.locator("h1,h2,h3,h4,h5,h6,[role=heading]").first().innerText({ timeout: 500 }).catch(() => "");
        if (title.trim().slice(0, 170) !== card.name) continue;
        const markup = await opened.evaluate((element) => ({ tag: element.localName, role: element.getAttribute("role"), labelledBy: element.getAttribute("aria-labelledby"),
          label: element.getAttribute("aria-label"), modal: element.getAttribute("aria-modal"), focusInside: !!document.activeElement && element.contains(document.activeElement),
          language: element.closest("[lang]")?.getAttribute("lang") ?? null, text: (element as HTMLElement).innerText.trim().slice(0, 450),
          languageChanges: [...element.querySelectorAll<HTMLElement>("[lang]")].filter((part) => part.checkVisibility()).map((part) => ({ lang: part.lang, text: part.innerText.trim().slice(0, 130) })).slice(0, 12),
        }));
        const accessibility = (await opened.ariaSnapshot({ timeout: 600 }).catch(() => "")).slice(0, 450);
        const read = async () => {
          const stop = await call<TabStop | null>(page, "focusState").catch(() => null);
          return stop && { path: stop.path, text: stop.text, inViewport: stop.inViewport, coveredBy: stop.coveredBy, coveragePoints: stop.coveragePoints };
        };
        const initial = await read();
        await page.keyboard.press("Tab");
        const forward = page.url() === url ? await read() : null;
        const stayedOpenAfterTab = page.url() === url && await opened.isVisible().catch(() => false);
        if (stayedOpenAfterTab) await page.keyboard.press("Shift+Tab");
        const backward = stayedOpenAfterTab && page.url() === url ? await read() : null;
        panel = { selector, title: card.name, ...markup, accessibility, focusRoute: { initial, forward, backward, stayedOpen: page.url() === url && await opened.isVisible().catch(() => false) } };
        break;
      }
    }
    trials.push({ ...card, focusable, operation, accessibility, panel });
    if (!acted) continue;
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 5_000 });
  }
  return { cards: found.length, trials };
}
