import type { Locator, Page } from "playwright";

const SEARCH = "input[type=search],input[role=searchbox],form[role=search] input:not([type=hidden])";

const controlLanguage = (control: Locator) => control.evaluate((element) => ({
  id: element.id || null, name: element.getAttribute("aria-label"), declared: element.getAttribute("lang"),
  effective: element.closest("[lang]")?.getAttribute("lang") ?? null, expanded: element.getAttribute("aria-expanded"),
}), undefined, { timeout: 650 });

/** Record the visible and programmatic names together, in their actual order within each region. */
export async function navigationOrder(page: Page) {
  return page.evaluate(() => {
    const visible = (el: Element): boolean => {
      const box = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return box.width > 0 && box.height > 0 && style.visibility !== "hidden" && Number(style.opacity) > 0;
    };
    const unique = new Set<Element>();
    return [...document.querySelectorAll("nav,[role=navigation],header,footer,[role=banner],[role=contentinfo]")].flatMap((region) => {
      const items = [...region.querySelectorAll("a[href],button,input:not([type=hidden]),[role=button],[role=link]")].filter((el) => {
        if (unique.has(el) || !visible(el)) return false;
        if (el.closest("nav,[role=navigation],header,footer,[role=banner],[role=contentinfo]") !== region) return false;
        unique.add(el);
        return true;
      });
      if (!items.length) return [];
      return [{ region: region.getAttribute("aria-label") || region.id || region.localName, total: items.length,
        order: items.slice(0, 100).map((el) => {
          const box = el.getBoundingClientRect();
          const parentItem = el.closest("li")?.parentElement?.closest("li");
          const parentLink = parentItem?.querySelector(":scope > a[href]");
          const currentAddress = el instanceof HTMLAnchorElement && !!el.getAttribute("href") && !el.getAttribute("href")?.startsWith("#") &&
            el.origin === location.origin && el.pathname.replace(/\/$/, "") === location.pathname.replace(/\/$/, "") && el.search === location.search && !el.hash;
          return { tag: el.localName, text: (el as HTMLElement).innerText?.trim().slice(0, 140), name: el.getAttribute("aria-label"),
            type: el.getAttribute("type"), title: el.getAttribute("title"), href: el.getAttribute("href"), id: el.id || null,
            ...(currentAddress ? { currentAddress, ariaCurrent: el.getAttribute("aria-current"), fontWeight: getComputedStyle(el.firstElementChild ?? el).fontWeight } : {}),
            parentLink: parentLink?.getAttribute("href") ?? null,
            row: Math.round(box.top + window.scrollY), column: Math.round(box.left + window.scrollX) };
        }) }];
    });
  });
}

/** Read the painted label and nearby search instructions in the current field state. */
export function searchFieldCues(field: Locator) {
  return field.evaluate((el: HTMLInputElement) => {
    const fieldBox = el.getBoundingClientRect();
    const parent = el.parentElement;
    const nearby = parent ? [...parent.querySelectorAll("button,label,svg,i,[class*=icon],[role=img]")] : [];
    return {
      html: el.outerHTML.slice(0, 420), value: el.value, placeholder: el.placeholder,
      labels: [...(el.labels ?? [])].flatMap((label) => label.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && label.getBoundingClientRect().height > 1 ? [label.innerText.trim()] : []),
      cues: nearby.flatMap((cue) => {
        const box = cue.getBoundingClientRect();
        if (!box.width || !box.height || !cue.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return [];
        if (box.left > fieldBox.right + 28 || box.right < fieldBox.left - 28 || box.top > fieldBox.bottom + 28 || box.bottom < fieldBox.top - 28) return [];
        const pseudo = getComputedStyle(cue, "::before");
        return [{ html: cue.outerHTML.slice(0, 300), text: cue.textContent?.trim().slice(0, 80), before: pseudo.content, pseudoVisible: pseudo.display !== "none" && pseudo.visibility === "visible" && Number(pseudo.opacity) > 0,
          width: box.width, height: box.height, offsetX: Math.round(box.left - fieldBox.left), offsetY: Math.round(box.top - fieldBox.top) }];
      }),
    };
  }, undefined, { timeout: 850 });
}

/** Type and leave each visible search field without submitting it. Capture the persistent visual label. */
export async function editSearchFields(page: Page, fields: Locator = page.locator(SEARCH)) {
  const count = await fields.count();
  const rows = [];
  const restorationWarnings = [];
  let visible = 0;
  const destination = () => page.evaluate(() => {
    const el = document.activeElement;
    return el ? { tag: el.localName, id: el.id || null, name: el.getAttribute("aria-label"), text: (el as HTMLElement).innerText?.trim().slice(0, 80) } : null;
  });
  for (let index = 0; index < count; index++) {
    const field = fields.nth(index);
    if (!await field.isVisible()) continue;
    visible++;
    if (!await field.isEditable()) continue;
    const url = page.url();
    const windows = page.context().pages().length;
    const requests: { method: string; resource: string }[] = [];
    const note = (request: { method(): string; resourceType(): string }) => {
      if (request.method() !== "GET" || request.resourceType() === "document") requests.push({ method: request.method(), resource: request.resourceType() });
    };
    page.on("request", note);
    let popups = 0;
    const newWindow = () => { popups++; };
    page.context().on("page", newWindow);
    try {
      const value = await field.inputValue({ timeout: 1_000 });
      const before = await searchFieldCues(field);
      await field.fill(value === "loep" ? "toegankelijkheid" : "loep", { timeout: 1_500 });
      const afterTyping = await destination();
      const typed = await searchFieldCues(field);
      await page.keyboard.press("Tab");
      await page.waitForTimeout(120);
      rows.push({ url, afterUrl: page.url(), changedUrl: page.url() !== url, windows, windowsAfter: page.context().pages().length, popups, before, typed, afterTyping, afterTab: await destination(), afterTabField: page.url() === url ? await searchFieldCues(field).catch(() => null) : null, requests: [...requests] });
      if (page.url() !== url) break;
      try {
        await field.fill(value, { timeout: 1_000 });
        await field.evaluate((el) => el.blur());
      } catch (error) {
        restorationWarnings.push({ index, error: String(error).split("\n")[0] });
      }
    } catch (error) {
      rows.push({ url, error: String(error).split("\n")[0] });
      if (page.url() !== url) break;
    } finally {
      page.off("request", note);
      page.context().off("page", newWindow);
    }
  }
  return { present: count, visible, examined: rows.length, rows, ...(restorationWarnings.length ? { restorationWarnings } : {}) };
}

/** Record each distinct expandable navigation panel, including search fields it exposes. */
export async function expandedNavigation(page: Page) {
  const toggles = page.locator("button[aria-controls],button[data-bs-toggle=collapse],button[data-toggle=collapse]");
  const candidates = await toggles.evaluateAll((elements) => elements.flatMap((element, index) => {
    const id = (element.getAttribute("aria-controls") || element.getAttribute("data-bs-target") || element.getAttribute("data-target") || "").replace(/^#/, "");
    const panel = document.getElementById(id);
    const area = "nav,[role=navigation],aside,header,[role=banner],form[role=search]";
    if (!id || (panel ? !(panel.closest(area) || panel.querySelector(area)) : !element.closest(area)) || element.getAttribute("aria-expanded") === "true") return [];
    if (element instanceof HTMLButtonElement && element.type === "submit" && element.form) return [];
    const rect = element.getBoundingClientRect();
    if (rect.height === 0 || rect.width === 0 || getComputedStyle(element).visibility === "hidden") return [];
    return [{ index, id, label: element.getAttribute("aria-label") ?? (element as HTMLElement).innerText, title: element.getAttribute("title"), html: element.outerHTML.slice(0, 340), panelPresent: panel !== null }];
  }));
  const rows = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (seen.has(candidate.id)) continue;
    seen.add(candidate.id);
    const toggle = toggles.nth(candidate.index);
    const snapshot = () => toggle.ariaSnapshot({ timeout: 1_000 }).catch(() => "");
    const url = page.url();
    try {
      if (!candidate.panelPresent) {
        const before = await snapshot();
        const panel = page.locator(`[id=${JSON.stringify(candidate.id)}]`);
        const activations = [];
        let reached = false;
        for (const action of ["Enter", "Space", "click"] as const) {
          if (page.url() !== url || reached) break;
          const windows = page.context().pages().length;
          const operated = await (action === "click" ? toggle.click({ timeout: 750 }) : toggle.press(action, { timeout: 750 })).then(() => true, () => false);
          if (operated && page.url() === url) reached = await panel.waitFor({ state: "visible", timeout: 500 }).then(() => true, () => false);
          activations.push({ action, operated, reached, sameAddress: page.url() === url, sameWindowCount: windows === page.context().pages().length });
        }
        rows.push({ ...candidate, width: page.viewportSize()?.width, before, accessibility: await snapshot(),
          navigation: await navigationOrder(page), fields: null, activations, reached, changedUrl: page.url() !== url });
        if (page.url() !== url) break;
        continue;
      }
      await toggle.click({ timeout: 1_500 });
      const panel = page.locator(`[id=${JSON.stringify(candidate.id)}]`);
      await panel.waitFor({ state: "visible", timeout: 1_800 });
      const navigation = await navigationOrder(page);
      // Some sidebars place the search field alongside their toggle in the same form.
      const inputs = await toggle.count() ? panel.locator(SEARCH).or(toggle.locator("xpath=ancestor::form[1]").locator(SEARCH)) : panel.locator(SEARCH);
      const fields = await editSearchFields(page, inputs);
      const accessibility = page.url() === url ? await snapshot() : "";
      const language = accessibility ? await controlLanguage(toggle).catch(() => null) : null;
      rows.push({ ...candidate, width: page.viewportSize()?.width, accessibility, language, navigation, fields, reached: true, changedUrl: page.url() !== url });
      if (page.url() !== url) break;
      if (await toggle.isVisible() && await toggle.getAttribute("aria-expanded", { timeout: 800 }).catch(() => null) === "true") {
        await toggle.click({ timeout: 1_200 }).catch(() => undefined);
      }
    } catch (error) {
      rows.push({ ...candidate, error: String(error).split("\n")[0] });
      if (page.url() !== url) break;
    }
  }
  return rows;
}

/** Use Enter to open navigation dropdowns and read the trigger's name and language in that state. */
export async function navigationDropdownLanguage<T = undefined>(page: Page, measureOpened?: () => Promise<T>) {
  const toggles = page.locator("header button[data-bs-toggle=dropdown][aria-label]:visible,nav button[data-bs-toggle=dropdown][aria-label]:visible,[role=navigation] button[data-toggle=dropdown][aria-label]:visible");
  const readings = [];
  const url = page.url();
  for (let index = 0, count = Math.min(await toggles.count(), 3); index < count; index++) {
    const toggle = toggles.nth(index);
    if (!await toggle.evaluate((button) => button instanceof HTMLButtonElement && button.type === "button" && button.getAttribute("aria-expanded") === "false")) continue;
    const before = await controlLanguage(toggle);
    await toggle.press("Enter", { timeout: 750 });
    if (page.url() !== url) break;
    const open = await controlLanguage(toggle).catch(() => null);
    if (open?.expanded !== "true") continue;
    const accessibility = (await toggle.ariaSnapshot({ timeout: 650 }).catch(() => "")).slice(0, 300);
    const measurement = await measureOpened?.();
    await page.keyboard.press("Escape");
    if (page.url() !== url) break;
    const closed = await controlLanguage(toggle).catch(() => null);
    readings.push({ width: page.viewportSize()?.width, before, open, accessibility, closed: closed?.expanded === "false", ...(measurement ? { measurement } : {}) });
    if (closed?.expanded === "true") await toggle.press("Enter", { timeout: 750 });
  }
  return readings;
}
