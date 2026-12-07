import type { Page } from "playwright";
import { focusKeySequence } from "../instruments/keyboard.ts";

async function afterScrollTab(page: Page) {
  const route = await focusKeySequence(page, "Tab", 1);
  return { focus: route.initial, nextFocus: route.after[0]?.focus, scrollAfterTab: await page.evaluate(() => scrollY) };
}

/** Check whether anchors rendered as ordinary text execute a visible action when clicked. */
export async function plainAnchorChecks(page: Page) {
  const anchors = page.locator("a:not([href]):not([onclick],[tabindex],[role]):visible");
  const candidates = await anchors.evaluateAll((elements) => elements.flatMap((element, index) => {
    const anchor = element as HTMLAnchorElement;
    const cursor = getComputedStyle(anchor).cursor;
    const text = (anchor.querySelector<HTMLElement>("h1,h2,h3,h4,h5,h6")?.innerText || anchor.innerText).trim().replace(/\s+/g, " ");
    if (!text || !["auto", "default", "text"].includes(cursor) || anchor.closest("form,button,[role=button]") || anchor.querySelector("a[href],button,input,textarea,select,[role=button]")) return [];
    return [{ index, id: anchor.id || null, name: anchor.getAttribute("name"), text: text.slice(0, 130), cursor }];
  }).slice(0, 6));
  const read = () => ({ url: location.href, documentStart: performance.timeOrigin, scroll: [scrollX, scrollY], focus: document.activeElement?.outerHTML.slice(0, 100),
    text: document.body.innerText, open: [...document.querySelectorAll("dialog[open],details[open],[popover]:popover-open")].map((element) => element.outerHTML.slice(0, 160)) });
  const results = [];
  for (const { index, ...candidate } of candidates) {
    const anchor = anchors.nth(index);
    if (!await anchor.scrollIntoViewIfNeeded({ timeout: 850 }).then(() => true, () => false)) continue;
    const accessibility = (await anchor.ariaSnapshot({ timeout: 850 }).catch(() => "")).slice(0, 380);
    const before = await page.evaluate(read);
    let popupOpened = false;
    const onPopup = () => { popupOpened = true; };
    page.on("popup", onPopup);
    try {
      if (!await anchor.click({ timeout: 850 }).then(() => true, () => false)) continue;
      await page.waitForTimeout(140);
    } finally {
      page.off("popup", onPopup);
    }
    const after = await page.evaluate(read).catch(() => null);
    const documentChanged = !after || before.documentStart !== after.documentStart;
    const addressChanged = before.url !== page.url();
    results.push({ ...candidate, accessibility, clicked: true, documentChanged, addressChanged, popupOpened,
      textChanged: after ? before.text !== after.text : null, panelChanged: after ? JSON.stringify(before.open) !== JSON.stringify(after.open) : null,
      focusChanged: after ? before.focus !== after.focus : null, scrollChanged: after ? JSON.stringify(before.scroll) !== JSON.stringify(after.scroll) : null });
    if (documentChanged || addressChanged) break;
  }
  return results;
}

/** Reproduce navigation operated through a card or through a link without an address. */
export async function pointerNavigation(page: Page, observedAddresses: readonly string[]) {
  const start = page.url();
  const scope = "main,[role=main],[role=contentinfo],footer";
  const candidates = page.locator(scope).locator("a:not([href]),article,div,li");
  const readings = await candidates.evaluateAll((elements, addresses) => {
    const observed = new Set(addresses);
    const shown = (element: Element) => element.getClientRects().length > 0 && element.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    const links = [...document.querySelectorAll<HTMLAnchorElement>("a[href]")].filter(shown);
    const clean = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, " ").trim().slice(0, 130);
    const addressesOf = (element: Element) => [...element.attributes].flatMap(({ name, value }) => {
      if (!name.startsWith("data-") || !/^(?:\/|https?:\/\/)/i.test(value)) return [];
      const address = URL.parse(value, location.href);
      return address && address.origin === location.origin && address.href !== location.href ? [{ attribute: name, address }] : [];
    });
    const belowList = (url: URL) => location.pathname.length > 1 && location.pathname.endsWith("/") && url.pathname.startsWith(location.pathname) && !url.search && !url.hash;
    return elements.flatMap((element, index) => {
      if (!(element instanceof HTMLElement) || !shown(element) || element.closest("form,a[href],button,[role=button]")) return [];
      const heading = element.querySelector<HTMLElement>("h2,h3,h4,[role=heading]");
      const text = clean(element.getAttribute("aria-label") || heading?.innerText || element.innerText);
      if (!text) return [];
      // Following a sibling is another state of this list when the same card markup already leads to an inventoried child.
      const destination = heading ? addressesOf(element).find(({ attribute, address }) => observed.has(address.href) || belowList(address) &&
        [...(element.parentElement?.children ?? [])].slice(0, 40).some((sibling) => sibling.localName === element.localName &&
          addressesOf(sibling).some(({ attribute: name, address: target }) => name === attribute && belowList(target) && observed.has(target.href)))) : null;
      const scroll = element.localName === "a" && getComputedStyle(element).cursor === "pointer" &&
        /^(?:naar boven|terug naar boven|back to top|scroll to top|nach oben|retour en haut)$/i.test(text);
      if (!destination && !scroll) return [];
      const equivalents = destination ? links.filter(({ href }) => href === destination.address.href).map((link) => clean(link.innerText || link.getAttribute("aria-label"))).slice(0, 8) : [];
      return [{ index, text, destination: destination ? { attribute: destination.attribute, address: destination.address.href } : null, scroll, equivalents, tag: element.localName, id: element.id || null,
        tabindex: element.getAttribute("tabindex"), sampleMarkup: (element.cloneNode(false) as HTMLElement).outerHTML.slice(0, 360) }];
    }).slice(0, 4);
  }, observedAddresses);
  const trials = [];
  for (const { index, ...reading } of readings) {
    const target = candidates.nth(index);
    if (!await target.isVisible()) continue;
    const viewport = page.viewportSize();
    const shortDocument = reading.scroll && viewport && viewport.height > 600 &&
      await page.evaluate(() => (document.scrollingElement?.scrollHeight ?? 0) <= innerHeight);
    try {
      if (shortDocument) await page.setViewportSize({ width: viewport.width, height: 600 });
      await target.scrollIntoViewIfNeeded({ timeout: 1_000 });
      const accessibility = (await target.ariaSnapshot({ timeout: 850 }).catch(() => "")).slice(0, 320);
      const before = await page.evaluate(() => scrollY);
      const scrollStart = reading.scroll && before > 0 ? await target.evaluateHandle((element) => {
        const region = element.closest("footer,[role=contentinfo],main,[role=main]");
        const links = [...(region?.querySelectorAll<HTMLAnchorElement>("a[href]") ?? [])].filter((link) =>
          link.tabIndex >= 0 && link.checkVisibility({ visibilityProperty: true }) && (link.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING));
        for (const link of links.slice(0, 6)) {
          link.focus({ preventScroll: true });
          if (link === document.activeElement) return link;
        }
        return null;
      }) : null;
      const startControl = scrollStart?.asElement() ?? null;
      const prepareScroll = async () => {
        if (!startControl) return false;
        await startControl.focus();
        const focused = await startControl.evaluate((element) => element === document.activeElement);
        await target.scrollIntoViewIfNeeded({ timeout: 850 });
        return focused;
      };
      await target.focus({ timeout: 850 }).catch(() => undefined);
      if (page.url() !== start) { await scrollStart?.dispose(); break; }
      const focusReached = await target.evaluate((element) => document.activeElement === element, undefined, { timeout: 850 });
      const activatedByKey = [] as string[];
      if (focusReached) {
        for (const key of ["Enter", "Space"]) {
          await page.keyboard.press(key);
          if (reading.scroll ? before > 0 && await page.evaluate(() => scrollY < 2).catch(() => false) : page.url() !== start) {
            activatedByKey.push(key);
            break;
          }
        }
      }
      let pointer = null;
      if (page.url() === start && !activatedByKey.length) {
        const prepared = reading.scroll && await prepareScroll().catch(() => false);
        await target.click({ timeout: 1_800 }).catch(() => undefined);
        if (reading.destination) await page.waitForURL((address) => address.href !== start, { waitUntil: "domcontentloaded", timeout: 800 }).catch(() => undefined);
        if (reading.scroll) await page.waitForFunction(() => scrollY < 2, undefined, { timeout: 500 }).catch(() => undefined);
        const scroll = await page.evaluate(() => scrollY).catch(() => null);
        pointer = { address: page.url(), scroll, ...(prepared && page.url() === start && scroll != null && scroll < 2
          ? { subsequentTab: await afterScrollTab(page).catch(() => null) } : {}) };
      }
      let standardScrollKey = null;
      if (reading.scroll && before > 0 && pointer?.address === start && page.url() === start) {
        const prepared = await prepareScroll().catch(() => false);
        if (!prepared) await target.scrollIntoViewIfNeeded({ timeout: 850 });
        await page.keyboard.press("Control+Home");
        await page.waitForFunction(() => scrollY < 2, undefined, { timeout: 500 }).catch(() => undefined);
        const scroll = await page.evaluate(() => scrollY).catch(() => null);
        standardScrollKey = { key: "Control+Home", scroll, ...(prepared && page.url() === start && scroll != null && scroll < 2
          ? { subsequentTab: await afterScrollTab(page).catch(() => null) } : {}) };
      }
      await scrollStart?.dispose();
      trials.push({ ...reading, viewport: page.viewportSize(), accessibility, focusReached, activatedByKey, start, before, pointer, standardScrollKey });
      if (page.url() === start) continue;
      if (page.url() !== reading.destination?.address) break;
      if (!await page.goBack({ waitUntil: "domcontentloaded", timeout: 1_800 }).then(() => page.url() === start, () => false)) break;
    } finally {
      if (shortDocument) await page.setViewportSize(viewport);
    }
  }
  return trials;
}
