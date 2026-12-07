import type { Locator, Page } from "playwright";
import { focusKeySequence } from "../instruments/keyboard.ts";

const fieldSelector = "main form input[type=search]:visible,[role=main] form input[type=search]:visible";

function orderOfSearch(field: Locator) {
  return field.evaluate((element) => {
    const form = element.closest("form");
    const container = form?.parentElement;
    if (!form || !container) return null;
    const clean = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, " ").trim().slice(0, 130);
    const children = [...container.children].filter((child) =>
      child.getClientRects().length > 0 && child.checkVisibility({ opacityProperty: true, visibilityProperty: true }));
    const rows = children.slice(0, 22).map((child, sourceOrder) => {
      const box = child.getBoundingClientRect();
      return {
        sourceOrder, order: getComputedStyle(child).order, top: Math.round(box.top), left: Math.round(box.left), height: Math.round(box.height),
        tag: child.localName, id: child.id || null, classes: child.getAttribute("class"), role: child.getAttribute("role"), ariaLabel: child.getAttribute("aria-label"),
        text: clean((child as HTMLElement).innerText), heading: clean(child.querySelector<HTMLElement>("h1,h2,h3,h4,h5,h6,[role=heading]")?.innerText),
        entries: child.querySelectorAll("li,[role=listitem],article").length,
        links: [...child.querySelectorAll<HTMLAnchorElement>("a[href]")].slice(0, 5).map((link) => ({ name: clean(link.innerText), href: link.href })),
        ...(child instanceof HTMLImageElement ? { image: { src: child.currentSrc || child.getAttribute("src"), alt: child.getAttribute("alt"), labelledBy: child.getAttribute("aria-labelledby") } } : {}),
      };
    });
    const visualOrder = rows.filter(({ height }) => height > 0).sort((a, b) => a.top - b.top || a.left - b.left).map(({ sourceOrder }) => sourceOrder);
    return { address: location.href, display: getComputedStyle(container).display, viewport: { width: innerWidth, height: innerHeight },
      hasExplicitOrder: rows.some(({ order }) => order !== "0"), rows, visualOrder };
  }, undefined, { timeout: 1_000 });
}

/** Measure the reading order before and after following one of the search page's own query links. */
export async function searchOrderStates(page: Page) {
  const field = page.locator(fieldSelector).first();
  if (!await field.count()) return [];
  const initial = await orderOfSearch(field);
  if (!initial) return [];
  const suggested = await field.evaluate((input) => {
    if (!(input instanceof HTMLInputElement) || !input.name) return null;
    const search = input.closest("main,[role=main]");
    if (!search) return null;
    const current = new URL(location.href);
    return [...search.querySelectorAll<HTMLAnchorElement>("a[href]")].find((link) => {
      const address = URL.parse(link.href);
      return address && address.origin === current.origin && address.pathname === current.pathname &&
        address.searchParams.size === 1 && !!address.searchParams.get(input.name)?.trim() && address.search !== current.search &&
        link.getClientRects().length > 0 && link.checkVisibility({ visibilityProperty: true });
    })?.href ?? null;
  });
  if (!suggested) return [{ ...initial, keyboard: null }];
  const link = page.locator("main a[href],[role=main] a[href]").filter({ visible: true });
  const index = await link.evaluateAll((elements, href) => elements.findIndex((element) => (element as HTMLAnchorElement).href === href), suggested);
  if (index < 0) return [{ ...initial, keyboard: null }];
  try {
    await link.nth(index).click({ timeout: 1_500 });
    if (page.url() !== suggested) await page.waitForURL(suggested, { waitUntil: "domcontentloaded", timeout: 1_500 }).catch(() => undefined);
    if (page.url() !== suggested || !await field.count()) return [{ ...initial, keyboard: null }];
    const result = await orderOfSearch(field);
    const resultLinks = (result?.rows ?? []).filter(({ tag, entries }) => (tag === "ol" || tag === "ul") && entries > 0).flatMap(({ links }) => links);
    const keyboard = resultLinks.length ? await focusKeySequence(page, "Tab", 24).then((route) => ({ links: resultLinks, route }), () => null) : null;
    return [{ ...initial, keyboard: null }, ...(result ? [{ ...result, keyboard }] : [])];
  } finally {
    if (page.url() === suggested) await page.goBack({ waitUntil: "domcontentloaded", timeout: 1_500 }).catch(() => undefined);
  }
}

/** Compare prose sections and term-definition sequences with the rendered main region and its browser tree. */
export async function contentReadingOrder(page: Page) {
  const main = page.locator("main:visible,[role=main]:visible").first();
  const content = await main.count() ? main : page.locator("body");
  const groups = await content.evaluate((root) => {
    const heading = "h1,h2,h3,h4,h5,h6,[role=heading]";
    const visible = (element: Element) => (element instanceof HTMLElement) && element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && element.getBoundingClientRect().height > 0;
    const text = (value: string) => value.trim().replace(/\s+/gu, " ");
    const rows = [...root.querySelectorAll<HTMLElement>(heading)].flatMap((element) => {
      const body = element.nextElementSibling;
      if (!(body instanceof HTMLElement) || !body.matches("p,ul,ol,blockquote") || !visible(element) || !visible(body)) return [];
      const first = body.matches("ul,ol") ? body.querySelector("li") : body;
      const firstText = first?.innerText;
      const firstParts = [...(first?.childNodes ?? [])].flatMap((node) => {
        const value = node instanceof HTMLElement && visible(node) ? text(node.innerText) : node.nodeType === Node.TEXT_NODE ? text(node.textContent ?? "") : "";
        return /[\p{L}\p{N}]/u.test(value) ? [value.replace(/^[:;,\s]+/, "").slice(0, 100)] : [];
      }).slice(0, 6);
      const nodes = first && document.createTreeWalker(first, NodeFilter.SHOW_TEXT);
      let firstPhrase = "";
      while (nodes?.nextNode()) {
        const node = nodes.currentNode;
        const value = text(node.textContent ?? "");
        if (value.length >= 12 && node.parentElement && visible(node.parentElement)) {
          firstPhrase = value;
          break;
        }
      }
      const title = text(element.innerText);
      const wrapper = element.parentElement;
      const group = wrapper?.matches("a:not([href]),section,article,[role=region]") && wrapper.querySelectorAll(heading).length === 1
        ? wrapper.parentElement : wrapper;
      return title && firstText?.trim() ? [{ group, title, lead: text(firstText), firstPhrase, firstParts, firstIsListItem: first?.localName === "li",
        headingTop: Math.round(element.getBoundingClientRect().top), bodyTop: Math.round(body.getBoundingClientRect().top) }] : [];
    });
    const paragraphs = new Map<Element | null, typeof rows>();
    for (const row of rows) {
      const group = paragraphs.get(row.group) ?? [];
      group.push(row);
      paragraphs.set(row.group, group);
    }
    const sections = [...paragraphs.values()].sort((a, b) => b.length - a.length).slice(0, 12).map((group) => ({
      visibleSections: group.length,
      contentAboveItsHeading: group.filter(({ headingTop, bodyTop }) => bodyTop < headingTop - 2).length,
      headingsOutOfSequence: group.filter(({ headingTop }, index) => index > 0 && headingTop < group[index - 1]!.headingTop - 2).length,
      examples: group.slice(0, 16).map(({ group: _group, ...row }) => row),
    }));
    const definitions = [...root.querySelectorAll("dl")].slice(0, 6).flatMap((list) => {
      const items = [...list.querySelectorAll<HTMLElement>("dt,dd")].filter((element) => visible(element) && element.closest("dl") === list);
      if (items.length < 2) return [];
      const rtl = getComputedStyle(list).direction === "rtl";
      const rows = items.map((element) => {
        const { top, left, right } = element.getBoundingClientRect();
        return { tag: element.localName, text: text(element.innerText), y: Math.round(top), x: Math.round(rtl ? -right : left) };
      });
      return [{ id: list.id || null, visibleEntries: rows.length, terms: rows.filter(({ tag }) => tag === "dt").length,
        visualReversals: rows.filter(({ x, y }, index) => {
          const previous = rows[index - 1];
          return previous && (y < previous.y - 2 || Math.abs(y - previous.y) <= 2 && x < previous.x - 2);
        }).length, examples: rows.slice(0, 32) }];
    });
    return { sections, definitions };
  });
  if (!groups.sections.length && !groups.definitions.length) return null;
  const tree = (await content.ariaSnapshot({ timeout: 850 }).catch(() => ""))
    .replace(/\\(["\\])/gu, "$1").replace(/\s+/gu, " ");
  const position = (text: string, start: number) => {
    if (text.length < 2) return null;
    const exact = tree.indexOf(text.slice(0, 70), start);
    if (exact >= 0 || text.length < 24) return exact >= 0 ? exact : null;
    const prefix = tree.indexOf(text.slice(0, 24), start);
    return prefix >= 0 ? prefix : null;
  };
  const sections = groups.sections.map(({ examples, ...group }) => {
    let cursor = 0;
    return { ...group, examples: examples.map(({ title, lead, firstPhrase, firstParts, firstIsListItem, headingTop, bodyTop }) => {
      const heading = position(title, cursor);
      const afterHeading = heading !== null ? heading + title.length : cursor;
      const wholeLead = position(lead, afterHeading);
      const body = wholeLead ?? position(firstPhrase, afterHeading);
      const matched = wholeLead !== null ? lead : firstPhrase;
      if (body !== null) cursor = body + Math.min(matched.length, 70);
      const partPositions: { text: string; at: number | null }[] = [];
      if (wholeLead === null && firstParts.length > 1) {
        let next = afterHeading;
        for (const text of firstParts) {
          const at = position(text, next);
          partPositions.push({ text, at });
          if (at === null) break;
          next = at + Math.min(text.length, 70);
        }
      }
      const sameListItem = firstIsListItem && partPositions.length === firstParts.length && partPositions.length > 1 && partPositions.every(({ at }) => at !== null)
        ? !tree.slice(partPositions[0]!.at!, partPositions.at(-1)!.at!).includes("- listitem") : undefined;
      return { title: title.slice(0, 140), lead: lead.slice(0, 210), headingTop, bodyTop, treeHeadingTextAt: heading, treeLeadTextAt: body,
        ...(wholeLead === null && body !== null ? { treeMatchedPhrase: firstPhrase.slice(0, 70) } : {}),
        ...(partPositions.length ? { treeLeadParts: partPositions, sameListItem } : {}) };
    }) };
  });
  const definitions = groups.definitions.map(({ examples, ...group }) => {
    let cursor = 0;
    return { ...group, examples: examples.map(({ text, ...row }) => {
      const anchor = row.tag === "dt" ? "- term" : "- definition";
      const afterRole = tree.indexOf(anchor, cursor);
      const nextRole = afterRole >= 0 ? /- (?:term|definition)\b/u.exec(tree.slice(afterRole + anchor.length))?.index : undefined;
      const match = position(text, afterRole >= 0 ? afterRole + anchor.length : cursor);
      const at = match !== null && afterRole >= 0 && (nextRole === undefined || match < afterRole + anchor.length + nextRole) ? match : null;
      if (at !== null) cursor = at + Math.min(text.length, 70);
      return { ...row, text: text.slice(0, 210), treeTextAt: at };
    }) };
  });
  return { width: page.viewportSize()?.width ?? null, treeRead: tree.length > 0, sections, definitions };
}
