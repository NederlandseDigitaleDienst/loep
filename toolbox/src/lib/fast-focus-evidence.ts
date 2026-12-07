import { join } from "node:path";
import { readFile } from "node:fs/promises";
import type { JSHandle, Page } from "playwright";
import { launchBrowser } from "../browser/session.ts";
import { ModelSweep } from "../commands/modelsweep.ts";
import { coveredFocusRegion, coverWalk } from "../instruments/keyboard.ts";
import { holds, loadRecipes, replayEnv, replayFromClean } from "../session/recipe.ts";
import { openSurface } from "../session/surface.ts";
import { inOrder } from "./atonce.ts";
import { readJson, writeFileAtomic, writeJson } from "./canonical.ts";
import { stepStart, writeManifest } from "./manifest.ts";
import type { RunData } from "./rundata.ts";

const name = "focus-obscuration.json";
const errorNl = (error: unknown) => String(error).split("\n")[0];

/** Use the actual Tab order to find a focused control fully under the open overlay. */
export async function tabUnderOverlay(page: Page, selector: string, maximum = 65, tested = new Set<string>()) {
  for (let index = 1; index <= maximum; index++) {
    await page.keyboard.press("Tab");
    const reading = await page.evaluate((selector) => {
      const current = document.activeElement;
      const leaf = document.querySelector(selector);
      if (!current || !leaf || !leaf.checkVisibility() || current === document.body) return null;
      let overlay = leaf;
      for (let ancestor: Element | null = leaf; ancestor && ancestor !== document.body; ancestor = ancestor.parentElement) {
        if (ancestor.matches("dialog,[role=dialog],[popover]") || ["absolute", "fixed", "sticky"].includes(getComputedStyle(ancestor).position)) {
          overlay = ancestor;
          break;
        }
      }
      if (overlay.contains(current)) return null;
      for (let ancestor: Element | null = overlay; ancestor; ancestor = ancestor.parentElement) {
        if (Number(getComputedStyle(ancestor).opacity) !== 1) return null;
      }
      const box = current.getBoundingClientRect();
      const { left, right, top, bottom } = box;
      if (box.width < 2 || box.height < 2 || left < 1 || right >= innerWidth - 1 || top < 1 || bottom >= innerHeight - 1) return null;
      const paintAt = (x: number, y: number) => {
        const hit = document.elementFromPoint(x, y);
        if (!overlay.contains(hit)) return null;
        let background: string | null = null;
        for (let layer = hit; layer && overlay.contains(layer); layer = layer.parentElement) {
          const style = getComputedStyle(layer);
          if (Number(style.opacity) !== 1) background = null;
          if (Number(style.opacity) === 1 && /^rgb\(/.test(style.backgroundColor)) background ??= style.backgroundColor;
        }
        return background;
      };
      const points = [left + 0.5, (left + right) / 2, right - 0.5].flatMap((x) => [top + 0.5, (top + bottom) / 2, bottom - 0.5].map((y) => paintAt(x, y)));
      if (!points.every(Boolean)) return null;
      const tools = (window as unknown as { __loep?: { describe: (element: Element) => { path: string[] } } }).__loep;
      return { path: tools?.describe(current).path ?? [], tag: current.localName, text: (current.getAttribute("aria-label") || current.textContent || "").trim().slice(0, 110), href: current.getAttribute("href"),
        coveredPoints: points.length, background: points[0], backgrounds: [...new Set(points)],
        overlay: { tag: overlay.localName, classes: overlay.getAttribute("class"), path: tools?.describe(overlay).path ?? [] },
        box: { x: left, y: top, width: box.width, height: box.height } };
    }, selector);
    if (reading && !tested.has(JSON.stringify([reading.tag, reading.text, reading.href]))) {
      const margin = reading.overlay.path.length ? await coveredFocusRegion(page, reading.overlay.path).catch(() => null) : null;
      return { tabStops: index, target: { ...reading, margin } };
    }
  }
  return { tabStops: maximum, target: null };
}

function focusVisibility(focus: JSHandle<Element | null>) {
  return focus.evaluate((el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const points = [r.left + 1, (r.left + r.right) / 2, r.right - 1].flatMap((x) => [r.top + 1, (r.top + r.bottom) / 2, r.bottom - 1].map((y) => el.contains(document.elementFromPoint(x, y))));
    return { top: Math.round(r.top), scroll: Math.round(scrollY), visiblePoints: points.filter(Boolean).length, sameFocus: el === document.activeElement && document.hasFocus() };
  });
}

/** Step beyond the header landmark with Tab, then reverse across the same boundary. */
export async function focusAcrossHeader(page: Page, directory: string, relative: string) {
  const walks = { dir: directory, relative, max: 28 };
  const forward = await coverWalk(page, "Tab", { ...walks, prefix: "vooruit-boven", until: (stops) => {
    const region = stops.at(-1)?.region;
    const lastHeaderStop = stops.findLastIndex(({ insideHeader }) => insideHeader === true);
    if (lastHeaderStop >= 0) return stops.length - lastHeaderStop > 3;
    return Boolean(region?.startsWith("footer")) || stops.filter((stop) => stop.region?.startsWith("main")).length >= 3;
  } });
  const entry = forward.stops.at(-1);
  const backward = forward.outcome === "boundary" && entry
    ? await coverWalk(page, "Shift+Tab", { ...walks, prefix: "terug-boven" }) : null;
  return { forward, backward };
}

/** Test common ways of revealing the same focused element without moving focus. */
async function keyboardReveal(page: Page, focus: JSHandle<Element | null>) {
  const start = await page.evaluate(() => ({ x: scrollX, y: scrollY }));
  const result = [];
  for (const key of ["PageDown", "PageUp", "Home", "End", "ArrowDown", "ArrowUp", "F6"]) {
    await page.evaluate(({ x, y }) => scrollTo({ left: x, top: y, behavior: "instant" }), start);
    const repeat = key.startsWith("Arrow") ? 32 : 1;
    let before = await focusVisibility(focus);
    let after = before;
    let steps = 0;
    while (steps < repeat) {
      await page.keyboard.press(key);
      await page.waitForTimeout(repeat === 1 ? 300 : 110);
      after = await focusVisibility(focus);
      steps++;
      if (!after?.sameFocus || after.visiblePoints || after.top === before?.top && after.scroll === before?.scroll) break;
      before = after;
    }
    result.push({ key, steps, ...after });
    if (after?.visiblePoints && after.sameFocus) break;
  }
  return result;
}

type RecordedFocusStop = RunData["pages"][number]["tabwalk"]["stops"][number];

/** Use the saved Tab stops to repeat reveal checks on controls missed by the opaque-panel search. */
export async function revealRecordedFocusStops(page: Page, state: Parameters<typeof holds>[1], stops: readonly RecordedFocusStop[]) {
  const pending = new Map(stops.map((stop) => [stop.path.join(" >>> "), stop]));
  const limit = Math.min(160, Math.max(0, ...stops.map(({ index }) => index + 10)));
  const address = page.url();
  const result = [];
  for (let pressed = 0; pressed <= limit && pending.size && page.url() === address; pressed++) {
    const active = await page.evaluate(() => {
      const { describe, deepActiveElement } = (window as unknown as { __loep: { describe: (element: Element) => { path: string[] }; deepActiveElement: () => Element | null } }).__loep;
      const element = deepActiveElement();
      return element ? describe(element).path.join(" >>> ") : null;
    });
    const stop = active ? pending.get(active) : undefined;
    if (stop && active) {
      pending.delete(active);
      const focus = await page.evaluateHandle(() => document.activeElement);
      const scroll = await page.evaluate(() => ({ x: scrollX, y: scrollY }));
      try {
        const before = await focusVisibility(focus);
        const visibleBefore = (await holds(page, state)).holds;
        await page.keyboard.press("Escape");
        await page.waitForTimeout(250);
        const visibleAfter = (await holds(page, state)).holds;
        const escapeVisibility = await focusVisibility(focus);
        const reveal = escapeVisibility?.sameFocus && escapeVisibility.visiblePoints === 0 && visibleAfter
          ? await keyboardReveal(page, focus) : [];
        result.push({ path: stop.path, name: stop.ax?.name || stop.ariaLabel || stop.text, tabStops: pressed,
          before, visibleBefore, visibleAfter, escapeVisibility, reveal });
        if (!visibleAfter || !escapeVisibility?.sameFocus) break;
        await page.evaluate(({ x, y }) => scrollTo({ left: x, top: y, behavior: "instant" }), scroll);
      } finally {
        await focus.dispose();
      }
    }
    if (pending.size && pressed < limit && page.url() === address) await page.keyboard.press("Tab");
  }
  return { reached: result, notReached: [...pending.values()].map(({ path, text, ariaLabel }) => ({ path, name: ariaLabel || text })) };
}

/** Use real keys to check docked content and dismissal of the opened public overlays. */
export async function measureFocusObscuration(run: RunData): Promise<void> {
  const startedAt = stepStart();
  const browser = await launchBrowser();
  try {
    const env = await replayEnv(browser, run.dir);
    const sweep = run.siteModel?.blockers.length ? await ModelSweep.load(run.dir, browser) : null;
    const sticky = await Promise.all(run.pages.map(async (page) => {
      if (page.facts.landmarks.some(({ position }) => position === "fixed" || position === "sticky")) return page;
      const markup = await readFile(join(run.dir, page.dir, "page.html"), "utf8").catch(() => "");
      return /(?:class=["'][^"']*\b(?:sticky-top|fixed-top|fixed-bottom)\b|style=["'][^"']*\bposition:\s*(?:fixed|sticky)\b)/i.test(markup) ? page : null;
    }));
    const ordinary = [run.pages[0], [...run.pages].slice(1).sort((a, b) => b.tabwalk.stops.length - a.tabwalk.stops.length)[0]].filter((page) => page !== undefined);
    const docked = sticky.filter((page) => page !== null);
    const representative = (run.siteModel?.pageTypes ?? []).flatMap(({ representative, pages }) => {
      const page = docked.find(({ item }) => item.url === representative) ?? docked.find(({ item }) => pages.includes(item.url));
      return page ? [page] : [];
    });
    const footerPages = new Set([...new Set([...ordinary, ...representative, ...docked])].slice(0, 11));
    const chosen = run.pages.flatMap((page) => [1280, 320].filter((width) => width === 320 || footerPages.has(page) || docked.includes(page))
      .map((width) => ({ page, width, footer: footerPages.has(page) && (width === 1280 || docked.includes(page)) })));
    const routes = await inOrder(chosen.length, 4, async (index) => {
      const { page: { label: page, item }, width, footer } = chosen[index]!;
      let context: Awaited<ReturnType<typeof openSurface>>["surface"]["context"] | undefined;
      try {
        const { surface } = await openSurface(env, { url: item.url, width, height: 800, scheme: "light" }, (opened) => { context = opened; });
        const pageAddress = surface.page.url();
        const relative = join("interaction-evidence", `${page}-focus-${width}`);
        const blockerFocus = [];
        for (const { id, postcondition } of run.siteModel?.blockers ?? []) {
          if (postcondition.kind !== "gone" || !postcondition.selector || (await holds(surface.page, postcondition)).holds) continue;
          const coverage = await tabUnderOverlay(surface.page, postcondition.selector, 32);
          let screenshot;
          if (coverage.target) {
            screenshot = join(relative, `blokkade-${blockerFocus.length + 1}.png`);
            await writeFileAtomic(join(run.dir, screenshot), await surface.page.screenshot({ animations: "disabled", caret: "hide" }));
          }
          blockerFocus.push({ page, width, blocker: id, coverage, screenshot });
          if (surface.page.url() !== pageAddress) return { page, width, blockerFocus, error: "De pagina veranderde tijdens Tab met een open blokkade." };
        }
        await sweep?.dismiss(surface.context, surface.page, "gerichte focusmeting");
        const blockers = await Promise.all((run.siteModel?.blockers ?? []).map(async ({ id, postcondition }) => ({ id, dismissed: (await holds(surface.page, postcondition)).holds })));
        const positions = await surface.page.evaluate(() => [...document.querySelectorAll("header,footer,nav,[role=banner],[role=contentinfo]")].flatMap((element) => {
          const { position } = getComputedStyle(element);
          const rect = element.getBoundingClientRect();
          return position === "fixed" || position === "sticky" ? [{ position, tag: element.tagName, id: element.id, width: rect.width, height: rect.height }] : [];
        }));
        if (surface.page.url() !== pageAddress) return { page, width, blockerFocus, error: "De pagina veranderde bij het sluiten van een blokkade." };
        const header = await focusAcrossHeader(surface.page, join(run.dir, relative), relative);
        if (!footer || surface.page.url() !== pageAddress) return { page, width, positions, blockers, blockerFocus, header };
        const focusFrom = await surface.page.evaluate(() => {
          window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" });
          const last = [...document.querySelectorAll<HTMLElement>("a[href],button,input,textarea,select,[tabindex]")]
            .reverse().find((node) => node.tabIndex >= 0 && !node.matches(":disabled") && node.checkVisibility() && node.getBoundingClientRect().height > 0);
          last?.focus({ preventScroll: true });
          return last === document.activeElement && last ? { tag: last.tagName, text: last.innerText, href: last.getAttribute("href") } : null;
        });
        if (!focusFrom) return { page, width, positions, blockers, blockerFocus, header, error: "Geen beginpunt voor terugtabben gevonden." };
        const walk = await coverWalk(surface.page, "Shift+Tab", { max: positions.length ? 28 : 12, dir: join(run.dir, relative), relative, prefix: "terug" });
        return { page, width, positions, blockers, blockerFocus, header, focusFrom, walk };
      } catch (error) {
        return { page, width, error: errorNl(error) };
      } finally {
        await context?.close();
      }
    });
    const recipes = await loadRecipes(run.dir);
    const escaped = await inOrder(run.siteModel?.processes.length ?? 0, 2, async (index) => {
      const process = run.siteModel!.processes[index]!;
      const state = run.siteStates?.states.find(({ id, reached }) => reached && id === process.id);
      if (!state || process.postcondition.kind !== "visible" || !recipes[process.recipe]) return [];
      const tested = await replayFromClean(env, recipes[process.recipe]!, process.postcondition);
      const readings: { state: string; [key: string]: unknown }[] = [];
      try {
        if (!tested.ok || !tested.surface) return [{ state: state.id, error: tested.reasonNl }];
        const { page } = tested.surface;
        const label = run.pages.find(({ item }) => item.url === state.url)?.label;
        const selector = process.postcondition.selector;
        const seen = new Set<string>();
        const checkedPaths = new Set<string>();
        let totalStops = 0;
        for (let attempt = 0; attempt < 8 && totalStops < 65; attempt++) {
          const coverage = selector ? await tabUnderOverlay(page, selector, 65 - totalStops, seen) : { tabStops: 0, target: null };
          totalStops += coverage.tabStops;
          if (!coverage.target && attempt > 0) break;
          if (coverage.target) {
            seen.add(JSON.stringify([coverage.target.tag, coverage.target.text, coverage.target.href]));
            checkedPaths.add(coverage.target.path.join(" >>> "));
          }
          const preview = coverage.target ? await page.screenshot({ clip: coverage.target.box, animations: "disabled" }).catch(() => null) : null;
          const screenshot = preview ? join("interaction-evidence", `${state.id.replace(/[^\w-]/g, "-")}-bedekte-focus-${attempt + 1}.png`) : null;
          if (screenshot && preview) await writeFileAtomic(join(run.dir, screenshot), preview);
          const focus = await page.evaluateHandle(() => document.activeElement);
          const start = await page.evaluate(() => ({ x: scrollX, y: scrollY }));
          const focusBefore = await focus.evaluate((element) => element ? { type: element.localName, label: element.getAttribute("aria-label") } : null);
          const visibleBefore = (await holds(page, process.postcondition)).holds;
          await page.keyboard.press("Escape");
          await page.waitForTimeout(250);
          const visibleAfter = (await holds(page, process.postcondition)).holds;
          const keptFocus = await focus.evaluate((element) => Boolean(element && element === document.activeElement && document.hasFocus()));
          const escapeVisibility = coverage.target ? await focusVisibility(focus) : null;
          const reveal = coverage.target && visibleAfter && keptFocus && !escapeVisibility?.visiblePoints ? await keyboardReveal(page, focus) : [];
          const canContinue = visibleAfter && await focus.evaluate((element) => Boolean(element && element === document.activeElement && document.hasFocus()));
          await focus.dispose();
          readings.push({ state: state.id, page: label, selector, key: "Escape", coverage: { ...coverage, tabStops: totalStops }, screenshot, focusBefore, visibleBefore, visibleAfter, keptFocus, escapeVisibility, reveal });
          if (!coverage.target || !canContinue) break;
          await page.evaluate(({ x, y }) => scrollTo({ left: x, top: y, behavior: "instant" }), start);
        }
        const remaining = (run.stateEvidence?.[state.id]?.tabwalk?.stops ?? []).filter(({ path, coveragePoints, focusPaint }) =>
          coveragePoints?.targetHits === 0 && focusPaint?.sameFocus && focusPaint.changedWhenRestored === 0 && focusPaint.componentPixelsChanged === 0
          && !checkedPaths.has(path.join(" >>> ")));
        if (remaining.length) {
          const again = await replayFromClean(env, recipes[process.recipe]!, process.postcondition);
          try {
            if (again.ok && again.surface) readings.push({ state: state.id, page: label, selector,
              recordedFocusStops: await revealRecordedFocusStops(again.surface.page, process.postcondition, remaining) });
            else readings.push({ state: state.id, page: label, error: again.reasonNl });
          } finally {
            await again.surface?.context.close();
          }
        }
        return readings;
      } catch (error) {
        return [...readings, { state: state.id, error: errorNl(error) }];
      } finally {
        await tested.surface?.context.close();
      }
    });
    const header = routes.map(({ page, width, positions, blockers, header, error }) => ({ page, width, positions, blockers, ...header, ...(!header && error ? { error } : {}) }));
    const backward = routes.flatMap(({ page, width, positions, blockers, focusFrom, walk }) => walk ? [{ page, width, positions, blockers, focusFrom, walk }] : []);
    await writeJson(join(run.dir, name), { header, backward, escaped: escaped.flat(), blockerFocus: routes.flatMap(({ blockerFocus }) => blockerFocus ?? []) });
    await writeManifest(run.dir, { command: "fast-focus-obscuration", startedAt, pages: new Set(routes.map(({ page }) => page)).size, footerWalks: backward.length, states: escaped.filter((entry) => entry.length > 0).length });
  } finally {
    await browser.close();
  }
}

export async function loadFocusObscuration(run: string): Promise<unknown> {
  return readJson(join(run, name)).catch(() => null);
}
