import type { Page, Request } from "playwright";
import { SEARCH_NONE } from "./searchterm.ts";

/** Use a verified in-page filter and record its visible counts and live regions. */
export async function filterStatusUpdates(page: Page, selector: string, searchTerm: string) {
  const field = page.locator(selector);
  if (await field.count() !== 1 || !await field.isVisible()) return null;
  const safe = await field.evaluate((element) => element instanceof HTMLInputElement && ["search", "text"].includes(element.type) && !element.form && !element.disabled && !element.readOnly);
  if (!safe) return null;
  const label = await field.evaluate((element) => (element.getAttribute("aria-label") || [...((element as HTMLInputElement).labels ?? [])].map((node) => node.innerText).join(" ") || element.id).trim());
  const read = () => field.evaluate((element) => {
    const region = element.closest("main,[role=main]") ?? document.body;
    const liveSelectors = "[aria-live],[role=status],[role=alert],[role=log]";
    const text = (node: Element) => (node as HTMLElement).innerText?.replace(/\s+/g, " ").trim().slice(0, 170) ?? "";
    const countPattern = /^(?:(?:toont|showing|about|ongeveer|resultaten|results)\s*[: ]*)?\d[\d.,\s]*.{0,65}\b(?:gevonden|found|resultaten?|results?|matches?|treffers?)\b/i;
    const liveOf = (node: Element) => ({ tag: node.localName, id: node.id || null, role: node.getAttribute("role"), live: node.getAttribute("aria-live") });
    const counts = [...region.querySelectorAll(`p,output,span,div,${liveSelectors}`)].filter((node) => {
      const bounds = node.getBoundingClientRect();
      return bounds.width > 0 && bounds.height > 0 && node.checkVisibility({ visibilityProperty: true }) && countPattern.test(text(node));
    });
    const counters = counts.filter((node) => !counts.some((other) => other !== node && node.contains(other) && text(node) === text(other))).slice(0, 10).map((node) => {
      const live = node.closest(liveSelectors);
      return { text: text(node), ...liveOf(node), enclosingLive: live ? liveOf(live) : null };
    });
    const regions = [...document.querySelectorAll(liveSelectors)].slice(0, 24).map((node) => ({ ...liveOf(node), text: text(node) }));
    return { url: location.href, document: performance.timeOrigin, focused: element === document.activeElement, counters, regions };
  });
  const original = await field.inputValue();
  const address = page.url();
  const trials = [];
  const requests: { method: string; resource: string }[] = [];
  const note = (request: Request) => {
    if (request.method() !== "GET" || request.resourceType() === "document") requests.push({ method: request.method(), resource: request.resourceType() });
  };
  let newWindows = 0;
  const opened = () => { newWindows++; };
  page.on("request", note);
  page.context().on("page", opened);
  try {
    for (const term of new Set([searchTerm, SEARCH_NONE])) {
      if (!term || term === original || page.url() !== address) continue;
      await field.focus({ timeout: 800 });
      const before = await read();
      if (!before.counters.length) break;
      const requestStart = requests.length;
      const windowStart = newWindows;
      await field.fill(term, { timeout: 800 });
      await page.waitForTimeout(300);
      if (page.url() !== address) break;
      const after = await read();
      if (before.document === after.document && JSON.stringify(before.counters) !== JSON.stringify(after.counters)) {
        await page.keyboard.press("Tab");
        const afterTab = await page.evaluate(() => {
          const element = document.activeElement as HTMLElement | null;
          return { url: location.href, document: performance.timeOrigin, id: element?.id || null, tag: element?.localName ?? null,
            name: (element?.getAttribute("aria-label") || element?.innerText || "").trim().slice(0, 100) };
        });
        trials.push({ term, before, after, afterTab, windowsOpened: newWindows - windowStart, requests: requests.slice(requestStart) });
      }
    }
  } finally {
    page.off("request", note);
    page.context().off("page", opened);
    if (page.url() === address) await field.fill(original, { timeout: 800 }).catch(() => undefined);
  }
  return trials.length ? { selector, label, trials } : null;
}
