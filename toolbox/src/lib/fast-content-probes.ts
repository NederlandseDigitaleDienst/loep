import type { BrowserContext, Locator, Page } from "playwright";
import { axInfo } from "../browser/call.ts";
import { launchBrowser } from "../browser/session.ts";
import type { Inventory } from "../commands/inventory.ts";
import { ModelSweep } from "../commands/modelsweep.ts";
import type { Sample } from "../commands/sample.ts";
import { focusKeySequence, tabWalk } from "../instruments/keyboard.ts";
import { nativeControlStyles } from "../instruments/native-controls.ts";
import { tableReadingOrder } from "../instruments/table-order.ts";
import { loadRecipes, replayEnv } from "../session/recipe.ts";
import { openSurface } from "../session/surface.ts";
import { excludedPageNl, outsideSitePath, urlInScope } from "../session/safety.ts";
import { inOrder } from "./atonce.ts";
import { pageLabels, readJson } from "./canonical.ts";
import { evidencePath, RUN_FILES, writeEvidence } from "./evidence-files.ts";
import { loginForRun } from "./login.ts";
import { hoverCheck, linkMarkers, newWindowMarkers } from "./fast-probes.ts";
import { interactionTrials } from "./fast-interaction-probes.ts";
import { chatReplyStatus } from "./fast-chat-status.ts";
import { dialogCardActivation } from "./fast-dialog-cards.ts";
import { filterStatusUpdates } from "./fast-filter-status.ts";
import { formBoundaries, formStructure } from "./fast-form-structure.ts";
import { linkDestinations, linkPurposeContexts } from "./fast-link-destinations.ts";
import { inspectInlineLinkStyles } from "./fast-inline-colour.ts";
import { describeMedia, inspectCustomPlayers, mediaFileReader, nativeRangeValues } from "./fast-media-evidence.ts";
import { gestureTrials } from "./fast-gesture-probes.ts";
import { clientFormJourneys, passwordPasteTrials, preSubmissionFields, testFinalFormSubmission } from "./fast-form-journeys.ts";
import { visibleStateColors } from "./fast-state-colors.ts";
import { countdownTrial } from "./fast-timer-probes.ts";
import { inPlaceSearchResults } from "./fast-local-search.ts";
import { plainAnchorChecks, pointerNavigation } from "./fast-pointer-navigation.ts";
import { clippedTextAtZoom } from "./fast-resize-probes.ts";
import { contentReadingOrder, searchOrderStates } from "./fast-search-order.ts";
import { SEARCH_FALLBACK } from "./searchterm.ts";
import type { TabStop } from "./rundata.ts";
import { approvedSendsTo, connectionKind, httpTwin, readSiteModel } from "./sitemodel.ts";
import { addressOf, fixedReadFor } from "./reads.ts";
import { isLocalHost, isWriteOrigin } from "./writes.ts";
import { runBlockade } from "../session/blockade.ts";
import { join } from "node:path";

const errorText = (error: unknown): string => String(error).split("\n")[0]!.slice(0, 250);

/** Attribute successful fixed reads to the page that initiated them, including embedded requests. */
export function observePageFixedReads(context: BrowserContext, url: string) {
  const reads = new Map<string, { rule: string; method: string; address: string; status: number; reasonNl: string }>();
  const onResponse = (response: import("playwright").Response) => {
    const request = response.request();
    const method = request.method();
    if (method === "GET" || method === "HEAD" || !response.ok() || request.isNavigationRequest() || request.serviceWorker()) return;
    try {
      if (addressOf(request.frame().page().url()) !== addressOf(url)) return;
    } catch { return; }
    const rule = fixedReadFor(method, response.url(), request.headers());
    if (!rule) return;
    const reading = { rule: rule.id, method, address: addressOf(response.url()), status: response.status(), reasonNl: rule.reasonNl };
    reads.set(JSON.stringify(reading), reading);
  };
  context.on("response", onResponse);
  return () => {
    context.off("response", onResponse);
    return [...reads.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, reading]) => reading);
  };
}

/** Use Chromium's own JSON formatting checkbox, including when its shadow tree is closed. */
export async function formattingControlTitle(page: Page, contentType: string | null) {
  if (!contentType || !/^(?:application|text)\/(?:[\w.-]+\+)?json(?:\s*;|$)/i.test(contentType) || !await page.locator(".json-formatter-container").count()) return null;
  const cdp = await page.context().newCDPSession(page);
  try {
    const read = async () => {
      const { nodes } = await cdp.send("Accessibility.getFullAXTree");
      const options = nodes.filter(({ role, name }) => role?.value === "checkbox" && /pretty.print|format|opmaak/i.test(String(name?.value ?? "")));
      if (options.length !== 1) return null;
      const { name, properties } = options[0]!;
      return { title: await page.title(), name: String(name?.value ?? ""),
        focused: properties?.some(({ name, value }) => name === "focused" && value.value === true) ?? false,
        checked: properties?.some(({ name, value }) => name === "checked" && (value.value === "true" || value.value === true)) ?? false,
      };
    };
    const initial = await read();
    if (!initial) return null;
    const url = page.url();
    for (let tabs = 0; tabs < 3; tabs++) {
      await page.keyboard.press("Tab");
      if (page.url() !== url) break;
      if (!(await read())?.focused) continue;
      await page.keyboard.press("Space");
      const after = await read();
      const toggled = page.url() === url && after !== null && after.checked !== initial.checked;
      if (toggled && after.focused) await page.keyboard.press("Space");
      return { initial, after, toggled, tabs: tabs + 1 };
    }
    return { initial, after: null, toggled: false, tabs: null };
  } finally {
    await cdp.detach().catch(() => undefined);
  }
}

async function visibleContent(page: Page) {
  return page.evaluate(() => {
    const text = (value: string | null | undefined) => (value ?? "").replace(/\s+/g, " ").trim().slice(0, 190);
    const rendered = (el: Element) => el.getClientRects().length > 0 && el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    const links = [...document.querySelectorAll<HTMLAnchorElement>("a[href]")].flatMap((el) => {
      const name = text(el.innerText || el.getAttribute("aria-label") || el.title);
      if (!name || !el.protocol.startsWith("http")) return [];
      const region = el.closest("nav,aside,main,footer,header,[role=navigation],[role=main]");
      return [{ href: el.href, name, shown: rendered(el), region: region?.id || region?.className.toString().slice(0, 140) || region?.localName || null }];
    });
    const headings = [...document.querySelectorAll("main h1,main h2,main h3,[role=main] h1,[role=main] h2,[role=main] h3")].flatMap((el) => {
      if (!rendered(el)) return [];
      const range = document.createRange(); range.selectNodeContents(el);
      const rect = range.getBoundingClientRect();
      if (rect.right <= window.innerWidth + 2 && rect.left >= -2) return [];
      let clipping: string | null = null;
      for (let ancestor: Element | null = el; ancestor; ancestor = ancestor.parentElement) {
        const bounds = ancestor.getBoundingClientRect();
        if (["hidden", "clip"].includes(getComputedStyle(ancestor).overflowX) && (rect.left < bounds.left - 2 || rect.right > bounds.right + 2)) {
          clipping = `${ancestor.localName}${ancestor.id ? `#${ancestor.id}` : ""}`;
          break;
        }
      }
      return [{ tag: el.localName, id: el.id, text: text(el.textContent), left: Math.round(rect.left), right: Math.round(rect.right), clipping }];
    });
    return { width: window.innerWidth, scrollWidth: document.documentElement.scrollWidth, links, headings: headings.slice(0, 35) };
  });
}

/** Follow actual Tab presses from an open navigation toggle to its newly visible links. */
async function openedNavigationRoute(page: Page, toggle: Locator, id: string, destinations: { href: string; name: string }[], proof?: { run: string; page: string; trial: number }) {
  const panel = await toggle.evaluate((button, { id, destinations }) => {
    const shown = (link: Element) => link.getClientRects().length > 0 && link.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    const revealed = [...document.querySelectorAll<HTMLAnchorElement>("a[href]")].filter((link) => {
      const name = (link.innerText || link.getAttribute("aria-label") || link.title).trim().replace(/\s+/gu, " ").slice(0, 190);
      return shown(link) && destinations.some((destination) => destination.href === link.href && destination.name === name);
    });
    const container = document.getElementById(id) ?? revealed.map((link) => link.closest("nav,[role=navigation],[id*=menu i],[class*=menu i]"))
      .find((element) => element && revealed.every((link) => element.contains(link)));
    if (!container?.id || !container.checkVisibility({ visibilityProperty: true })) return null;
    const main = document.querySelector("main,[role=main]");
    const footer = document.querySelector("footer,[role=contentinfo]");
    const follows = (element: Element | null) => element ? Boolean(element.compareDocumentPosition(container) & Node.DOCUMENT_POSITION_FOLLOWING) : null;
    const appearance = (element: HTMLElement) => {
      const style = getComputedStyle(element);
      return [style.outline, style.boxShadow, style.color, style.backgroundColor, style.textDecorationLine, style.borderColor];
    };
    const links = [...container.querySelectorAll<HTMLAnchorElement>("a[href]")].filter(shown).slice(0, 20);
    return { id: container.id, followsMain: follows(main), followsFooter: follows(footer),
      toggleTabIndex: (button as HTMLElement).tabIndex, links: links.map((link) => ({ href: link.href, text: link.innerText.trim().slice(0, 100), tabIndex: link.tabIndex, appearance: appearance(link) })) };
  }, { id, destinations }, { timeout: 850 });
  if (!panel?.links.length) return null;
  await toggle.focus({ timeout: 800 });
  if (!await toggle.evaluate((button) => document.activeElement === button, undefined, { timeout: 700 })) return { panel, focusedToggle: false as const };
  const url = page.url();
  const route = [];
  let entered = false;
  let pressesRecorded = 0;
  let withoutFocusedControl = 0;
  for (let count = 1; count <= 64 && page.url() === url; count++) {
    await page.keyboard.press("Tab");
    pressesRecorded++;
    if (page.url() !== url) break;
    const focused = await page.evaluate((id) => {
      const element = document.activeElement;
      if (!(element instanceof HTMLElement) || element === document.body) return null;
      const region = element.closest("header,main,footer,[role=banner],[role=main],[role=contentinfo]");
      const menu = document.getElementById(id);
      const inMenu = !!menu?.contains(element);
      const link = element instanceof HTMLAnchorElement ? element : null;
      const style = inMenu ? getComputedStyle(element) : null;
      const { describe } = (window as unknown as { __loep: { describe: (element: Element) => { path: string[] } } }).__loep;
      return { tag: element.localName, text: (element.getAttribute("aria-label") || element.innerText || "").trim().slice(0, 100), href: link?.href ?? null,
        region: region?.getAttribute("role") || region?.localName || null, inMenu,
        path: describe(element).path,
        appearance: style ? [style.outline, style.boxShadow, style.color, style.backgroundColor, style.textDecorationLine, style.borderColor] : null };
    }, panel.id);
    if (!focused) {
      withoutFocusedControl++;
      if (entered || withoutFocusedControl > 2) break;
      continue;
    }
    withoutFocusedControl = 0;
    route.push({ count, ...focused });
    if (entered && !focused.inMenu) break;
    entered ||= focused.inMenu;
  }
  const firstInMenu = route.find(({ inMenu }) => inMenu)?.count ?? null;
  const reached = route.filter(({ inMenu, href }) => inMenu && href).map(({ count, text, href, appearance, path }) => {
    const before = panel.links.find((link) => link.href === href && link.text === text) ?? panel.links.find((link) => link.href === href);
    return { count, text, href, path, appearance, atRest: before?.appearance ?? null };
  });
  const unchanged = reached.filter(({ appearance, atRest, path }) => path && appearance && atRest && JSON.stringify(appearance) === JSON.stringify(atRest));
  let focusMeasurements;
  if (proof && unchanged.length && page.url() === url) {
    const targets = unchanged.slice(0, 3);
    const focusPath = join("smalle-menufocus", `${proof.page}-links-${proof.trial}`);
    const first = targets[0]!.count;
    const from = route.find(({ count }) => count === first - 1)?.path ?? await toggle.evaluate((button) => {
      const { describe } = (window as unknown as { __loep: { describe: (element: Element) => { path: string[] } } }).__loep;
      return describe(button).path;
    });
    const walk = await tabWalk(page, { focusDir: join(proof.run, focusPath), focusPath, from,
      imageTargets: targets.map(({ path }) => path), maxStops: targets.at(-1)!.count - first + 3 }).catch(() => null);
    focusMeasurements = (walk?.stops as TabStop[] | undefined)?.flatMap(({ path, clipVerified, coveredBy, focusVisible, focusPixelShare, focusScreenshot, styleChanges, viewportBox }) => {
      const link = targets.find((target) => JSON.stringify(target.path) === JSON.stringify(path));
      return link && clipVerified && !coveredBy && focusVisible && focusPixelShare != null ? [{ text: link.text, href: link.href, path, focusPixelShare, styleChanges, screenshot: focusScreenshot, viewportBox }] : [];
    });
  }
  return { panel, focusedToggle: true as const, firstInMenu, reached, leftMenuAfter: firstInMenu !== null && route.at(-1)?.inMenu === false,
    precedingRegions: [...new Set(route.filter(({ count }) => firstInMenu === null || count < firstInMenu).map(({ region }) => region))],
    firstStops: route.slice(0, 3).map(({ count, tag, text, region }) => ({ count, tag, text, region })), pressesRecorded, focusMeasurements };
}

async function navigationAtWidth(page: Page, wide: Awaited<ReturnType<typeof visibleContent>>, width: number, proof?: { run: string; page: string }) {
  await page.setViewportSize({ width, height: 800 });
  const narrow = await visibleContent(page);
  const visibleLinks = new Set(narrow.links.filter(({ shown }) => shown).map(({ href }) => href));
  const lost = new Map(wide.links.filter(({ shown, href }) => shown && !visibleLinks.has(href)).map((row) => [row.href, row]));
  const notInitiallyVisible = lost.size;
  const switches = page.locator("button[aria-controls],button[data-target],button[data-bs-target],summary,header button[class*=menu i],[role=banner] button[class*=menu i]");
  const candidates = await switches.evaluateAll((elements) => elements.flatMap((el, index) => {
    if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || !el.getClientRects().length) return [];
    if (el instanceof HTMLButtonElement && (el.disabled || (el.type === "submit" && el.form))) return [];
    const id = (el.getAttribute("aria-controls") || el.getAttribute("data-bs-target") || el.getAttribute("data-target") || "").replace(/^#/, "");
    const panel = document.getElementById(id) ?? (el.localName === "summary" ? el.closest("details") : null);
    const headerMenu = el.matches("header button[class*=menu i],[role=banner] button[class*=menu i]");
    if ((!panel && !headerMenu) || el.getAttribute("aria-expanded") === "true" || panel?.hasAttribute("open")) return [];
    return [{ index, id, label: (el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 130),
      menu: headerMenu || !!el.closest("nav,[role=navigation]") || !!panel?.matches("nav,[role=navigation]"),
      classes: el.getAttribute("class") }];
  }));
  const tested = [];
  for (const candidate of candidates.slice(0, 8)) {
    if (!lost.size) break;
    const toggle = switches.nth(candidate.index);
    const url = page.url();
    try {
      await toggle.focus({ timeout: 700 });
      const focused = await toggle.evaluate((element) => document.activeElement === element, undefined, { timeout: 700 });
      if (!focused) { tested.push({ ...candidate, focused }); continue; }
      const readControl = async () => ({
        expanded: await toggle.getAttribute("aria-expanded", { timeout: 500 }),
        controls: await toggle.getAttribute("aria-controls", { timeout: 500 }),
        accessibility: (await toggle.ariaSnapshot({ timeout: 550 }).catch(() => "")).slice(0, 330),
      });
      const before = candidate.menu ? await readControl() : null;
      await page.keyboard.press("Enter");
      if (page.url() !== url) { tested.push({ ...candidate, changedUrl: true }); break; }
      if (candidate.id) await page.waitForFunction((id) => document.getElementById(id)?.checkVisibility({ visibilityProperty: true }) === true,
        candidate.id, { timeout: 500 }).catch(() => undefined);
      const shown = (await visibleContent(page)).links.filter(({ shown, href }) => shown && lost.has(href));
      for (const { href } of shown) lost.delete(href);
      const control = before ? { before, after: await readControl() } : null;
      const keyboard = width <= 400 && candidate.menu && shown.length ? await openedNavigationRoute(page, toggle, candidate.id, shown,
        proof ? { ...proof, trial: candidate.index + 1 } : undefined).catch(() => null) : null;
      tested.push({ ...candidate, focused, recovered: [...new Set(shown.map(({ href }) => href))],
        destinations: shown.map(({ href, name }) => ({ href, name })).slice(0, 20), control, ...(keyboard ? { keyboard } : {}) });
      await toggle.press("Enter", { timeout: 700 });
    } catch (error) {
      tested.push({ ...candidate, error: errorText(error) });
      if (page.url() !== url) break;
    }
  }
  return { wideWidth: wide.width, narrowWidth: narrow.width, scrollWidth: narrow.scrollWidth, notInitiallyVisible, totalNotRecovered: lost.size, totalDisclosures: candidates.length,
    missing: [...lost.values()].toSorted((a, b) => Number(/main|toc|aside/i.test(b.region ?? "")) - Number(/main|toc|aside/i.test(a.region ?? ""))).slice(0, 25),
    headings: narrow.headings, tested };
}

export async function responsiveContent(page: Page, proof?: { run: string; page: string }) {
  const wide = await visibleContent(page);
  const address = page.url();
  const halfWidth = wide.width >= 1_000 ? await navigationAtWidth(page, wide, Math.round(wide.width / 2)) : null;
  if (page.url() !== address) await page.goto(address, { waitUntil: "domcontentloaded", timeout: 5_000 });
  return { ...await navigationAtWidth(page, wide, 320, proof), halfWidth };
}

export async function orientation(page: Page) {
  const inspect = () => page.evaluate(() => {
    const main = document.querySelector("main,[role=main]") ?? document.body;
    const visible = (el: Element) => el.getClientRects().length > 0 && el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    const centre = document.elementsFromPoint(innerWidth / 2, innerHeight / 2).slice(0, 5).map((el) => `${el.localName}${el.id ? `#${el.id}` : ""}`);
    const covering = [...document.querySelectorAll("body *")].filter((el) => {
      if (getComputedStyle(el).position !== "fixed" || !visible(el)) return false;
      const box = el.getBoundingClientRect();
      return box.left < 8 && box.top < 8 && box.right >= innerWidth - 8 && box.bottom >= innerHeight - 8;
    }).slice(0, 6).map((el) => ({ html: el.outerHTML.slice(0, 230), text: (el.textContent ?? "").trim().slice(0, 140) }));
    return { width: innerWidth, height: innerHeight, mainVisible: visible(main), visibleHeadings: [...main.querySelectorAll("h1,h2,h3")].filter(visible).length,
      headings: [...main.querySelectorAll("h1,h2,h3")].filter(visible).slice(0, 6).map((el) => el.textContent?.trim().slice(0, 140)),
      contentStart: (main as HTMLElement).innerText?.trim().replace(/\s+/g, " ").slice(0, 140), centre, covering };
  });
  await page.setViewportSize({ width: 390, height: 844 });
  const portrait = await inspect();
  await page.setViewportSize({ width: 844, height: 390 });
  const landscape = await inspect();
  const content = () => page.evaluate(() => {
    const main = document.querySelector("main,[role=main]") ?? document.body;
    const visible = (el: Element) => el.getClientRects().length > 0 && el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    const clean = (text: string | null | undefined) => text?.trim().replace(/\s+/g, " ").slice(0, 170) || null;
    const blocks = [...main.querySelectorAll("table,[role=table],[role=grid],figure,canvas,form,video")].slice(0, 100).map((el) => ({
      tag: el.localName, id: el.id || null, parentClass: el.parentElement?.getAttribute("class") ?? null,
      label: clean(el.getAttribute("aria-label") ?? el.querySelector("caption,figcaption,legend")?.textContent ?? el.textContent), visible: visible(el),
    }));
    const messages = [...main.querySelectorAll<HTMLElement>("p,[role=status],[role=alert]")].flatMap((element) => {
      const text = clean(element.innerText);
      return text && visible(element) && /\b(draai|kantel|rotate|switch to landscape|staande stand|liggende stand)\b/i.test(text) ? [text] : [];
    }).slice(0, 6);
    return { blocks, messages };
  });
  // Keep the CSS width constant so a breakpoint alone cannot explain a missing content block.
  await page.setViewportSize({ width: 800, height: 1280 });
  const standing = await content();
  await page.setViewportSize({ width: 800, height: 600 });
  const sideways = await content();
  const hiddenInPortrait = sideways.blocks.filter((block, index) => {
    const standingBlock = standing.blocks[index];
    return block.visible && standingBlock?.visible === false && standingBlock.tag === block.tag && standingBlock.label === block.label && standingBlock.id === block.id;
  });
  return { portrait, landscape, sameWidth: { width: 800, portraitHeight: 1280, landscapeHeight: 600, hiddenInPortrait, portraitMessages: standing.messages, landscapeMessages: sideways.messages } };
}

async function interactionFeatures(page: Page) {
  return page.evaluate(() => {
    const read = (selector: string) => [...document.querySelectorAll(selector)].slice(0, 20).map((el) => ({
      markup: el.outerHTML.slice(0, 280), shown: el.getClientRects().length > 0 && el.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
    }));
    return {
      motionHandlers: read("[ondevicemotion],[ondeviceorientation],[ondeviceorientationabsolute]"),
      cameraControls: read("[capture],video,canvas,[allow*='camera' i]"),
      draggable: read("[draggable=true],[role=slider],[role=separator][tabindex],[role=scrollbar],input[type=range],canvas"),
      dragHandlers: read("[ondragstart],[ondrag],[ondrop],[onpointermove],[onmousemove],[ontouchmove]"),
    };
  });
}

export async function copyControls(page: Page) {
  const controls = page.locator("button[class*=copy i],button[aria-label*=kopi i],button[title*=kopi i],button[aria-label*=copy i],button[title*=copy i]");
  const count = await controls.count();
  const visible = await controls.evaluateAll((elements) => elements.flatMap((element, index) => {
    if (!element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || !element.getClientRects().length) return [];
    const generated = [element, ...element.querySelectorAll("*")].filter((node) =>
      node.checkVisibility({ opacityProperty: true, visibilityProperty: true })).slice(0, 12).flatMap((node) =>
      ["::before", "::after"].flatMap((pseudo) => {
        const style = getComputedStyle(node, pseudo);
        if (style.display === "none" || style.visibility !== "visible" || style.opacity === "0" || /^(normal|none|"")$/.test(style.content)) return [];
        return [{ element: node.localName, pseudo, content: style.content.slice(0, 120), fontFamily: style.fontFamily, fontSize: style.fontSize }];
      }));
    return [{ markup: element.outerHTML.slice(0, 360), index, text: (element as HTMLElement).innerText.trim().slice(0, 180), generated }];
  }));
  const distinct = new Map(visible.map(({ index, ...reading }) => [JSON.stringify(reading), { index, ...reading }]));
  const names = await Promise.all([...distinct.values()].slice(0, 14).map(async ({ index, ...reading }) =>
    ({ ...reading, accessibility: await controls.nth(index).ariaSnapshot({ timeout: 1_000 }) })));
  return { count, visible: visible.length, distinct: distinct.size, names };
}

/** Record visually button-like anchors and anchor handlers that invoke a browser action. */
export async function actionAnchorRoles(page: Page) {
  const anchors = page.locator('a[onclick]:visible,a:not([href]).disabled:visible,a:not([href])[aria-disabled]:visible');
  const candidates = await anchors.evaluateAll((elements) => elements.flatMap((element, index) => {
    const node = element as HTMLAnchorElement;
    const handler = node.getAttribute("onclick");
    const disabledStyle = node.matches(".disabled,[aria-disabled=true]");
    const text = node.innerText.trim().replace(/\s+/g, " ").slice(0, 145);
    if (!text || (!disabledStyle && !/\b(?:window\.)?print\s*\(/i.test(handler ?? ""))) return [];
    const group = node.closest("ul,ol,[role=group],nav");
    const siblings = disabledStyle ? [...(group?.querySelectorAll<HTMLAnchorElement>("a") ?? [])]
      .filter((peer) => peer !== node && peer.getClientRects().length > 0).slice(0, 8)
      .map((peer) => ({ text: peer.innerText.trim().slice(0, 100), href: peer.getAttribute("href"), className: peer.className })) : [];
    const style = getComputedStyle(node);
    const visualGroup = disabledStyle && group ? { tag: group.localName, classes: group.getAttribute("class"), role: group.getAttribute("role"),
      label: group.getAttribute("aria-label"), current: group.querySelector("[aria-current=page]")?.textContent?.trim().slice(0, 80) ?? null,
      pointerEvents: style.pointerEvents, opacity: style.opacity, background: style.backgroundColor } : null;
    return [{ index, text, disabledStyle, handler: handler?.slice(0, 240) ?? null, href: node.getAttribute("href"), ariaDisabled: node.getAttribute("aria-disabled"),
      declaredRole: node.getAttribute("role"), tabIndex: node.tabIndex, siblings, visualGroup, markup: node.outerHTML.slice(0, 420), precedingHeading: node.closest("main,[role=main]")?.querySelector("h1,h2")?.textContent?.trim().slice(0, 120) ?? null }];
  }).slice(0, 15));
  return Promise.all(candidates.map(async ({ index, ...candidate }) => ({ ...candidate,
    browserAccessibility: (await anchors.nth(index).ariaSnapshot({ timeout: 850 }).catch(() => "")).slice(0, 350) })));
}

const visibleSearchFields = "input[type=search]:visible,input[role=searchbox]:visible,form[role=search] input:visible";

/** Prove an apparent close element is a real action and ask Chromium for the exposed semantics. */
export async function searchClose(page: Page, term = "data", field = page.locator(visibleSearchFields).first(), checkFooter = false) {
  if (!await field.count()) return null;
  const value = await field.inputValue({ timeout: 1_200 });
  try {
    await field.fill(term, { timeout: 1_500 });
    // Explicitly recognised as an in-page search or an input outside a form. The run's
    // browser still blocks submissions and navigation beyond its declared scope.
    const opening = await field.evaluate((element) => {
      const region = element.closest("aside,[role=complementary],[class*='sidebar' i],header,nav,main");
      return { offline: element.hasAttribute("data-offline-search-index-json-src"), outsideForm: !element.closest("form"),
        fieldRegion: region ? { tag: region.localName, id: region.id || null, classes: region.getAttribute("class") } : null };
    });
    if (opening.offline || opening.outsideForm) await field.press("Enter", { timeout: 1_500 });
    const closer = page.locator("[class*='search' i] [class*='close' i]:visible,[class*='search' i] [aria-label*='sluiten' i]:visible,[role=search] [aria-label*='close' i]:visible").first();
    if (!await closer.waitFor({ timeout: opening.offline ? 2_500 : 1_100, state: "visible" }).then(() => true).catch(() => false)) return { field: await field.getAttribute("placeholder"), closeFound: false };
    const before = await closer.evaluate((el) => {
      const panel = el.parentElement;
      const results = panel?.parentElement;
      return { markup: el.outerHTML.slice(0, 450), text: (el.textContent ?? "").trim(), before: getComputedStyle(el, "::before").content, after: getComputedStyle(el, "::after").content,
        role: el.getAttribute("role"), label: el.getAttribute("aria-label"), tabIndex: (el as HTMLElement).tabIndex,
        panel: panel?.outerHTML.slice(0, 240), entries: results?.querySelectorAll("li,a[href]").length ?? 0 };
    });
    const title = await closer.evaluate((element) => {
      for (const [location, candidate] of [["sibling", element.previousElementSibling], ["bar", element.parentElement]] as const) {
        if (!(candidate instanceof HTMLElement) || !candidate.getClientRects().length) continue;
        const style = getComputedStyle(candidate);
        const generated = ["::before", "::after"].flatMap((pseudo) => {
          const reading = getComputedStyle(candidate, pseudo);
          return reading.visibility === "visible" && reading.display !== "none" && !["none", "normal", '""'].includes(reading.content)
            ? [{ text: reading.content.slice(0, 120), weight: reading.fontWeight, size: reading.fontSize }] : [];
        });
        const visibleText = location === "sibling" && candidate.checkVisibility({ visibilityProperty: true }) ? candidate.innerText.trim().slice(0, 120) : "";
        if (!visibleText && !generated.length) continue;
        return { location, visibleText, generated, tag: candidate.localName, role: candidate.getAttribute("role"), level: candidate.getAttribute("aria-level"),
          weight: style.fontWeight, size: style.fontSize, markup: candidate.outerHTML.slice(0, 320) };
      }
      return null;
    });
    const titleAccessibility = title ? await closer.locator(title.location === "sibling" ? "xpath=preceding-sibling::*[1]" : "xpath=..").ariaSnapshot({ timeout: 850 }).catch(() => "") : "";
    const readingOrder = await closer.evaluate((element) => {
      const results = element.parentElement?.parentElement;
      if (!results) return null;
      const firstLink = results.querySelector("a[href]");
      const regions = [...document.querySelectorAll("header,main,footer,[role=banner],[role=main],[role=contentinfo]")]
        .filter((node) => !node.contains(results) && !results.contains(node) && node.getClientRects().length > 0);
      const box = results.getBoundingClientRect();
      const style = getComputedStyle(results);
      const heading = results.querySelector("h1,h2,h3,[role=heading]") ?? element.previousElementSibling;
      const links = [...results.querySelectorAll<HTMLAnchorElement>("a[href]")].filter((link) =>
        link.getClientRects().length > 0 && link.checkVisibility({ opacityProperty: true, visibilityProperty: true }));
      const resultRows = links.slice(0, 12).map((link) => {
        const row = link.parentElement;
        const list = link.closest("ul,ol,[role=list]");
        const rect = link.getBoundingClientRect();
        return { text: link.innerText.trim().slice(0, 150), href: link.getAttribute("href"), top: Math.round(rect.top), left: Math.round(rect.left),
          row: row?.localName, rowClass: row?.getAttribute("class"), role: row?.getAttribute("role"),
          list: list && results.contains(list) ? { tag: list.localName, role: list.getAttribute("role") } : null };
      });
      return {
        container: { tag: results.localName, id: results.id, classes: results.getAttribute("class"), role: results.getAttribute("role"), live: results.getAttribute("aria-live"), position: style.position, top: Math.round(box.top), bottom: Math.round(box.bottom) },
        heading: heading?.textContent?.trim().slice(0, 120) ?? null,
        firstLink: firstLink?.textContent?.trim().slice(0, 150) ?? null,
        entries: links.length,
        resultRows,
        comparedWith: regions.slice(0, 10).map((region) => {
          const viewport = region.getBoundingClientRect();
          return { tag: region.localName, id: region.id, role: region.getAttribute("role"), top: Math.round(viewport.top), bottom: Math.round(viewport.bottom),
            regionBeforeResultsInDom: Boolean(region.compareDocumentPosition(results) & Node.DOCUMENT_POSITION_FOLLOWING) };
        }),
      };
    });
    const resultsAccessibility = (await closer.locator("xpath=../..").ariaSnapshot({ timeout: 1_000 }).catch(() => "")).slice(0, 3_600);
    const description = await field.evaluate((input) => {
      const describedBy = (input.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
      return describedBy.flatMap((id) => {
        const element = document.getElementById(id);
        if (!element?.checkVisibility() || element.getAttribute("role") !== "tooltip") return [];
        const links = [...element.querySelectorAll<HTMLAnchorElement>("a[href]")].filter((link) => link.checkVisibility());
        return [{ id, role: element.getAttribute("role"), links: links.length, firstLink: links[0]?.innerText.trim().slice(0, 150),
          text: (element.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 450) }];
      });
    });
    const describedResults = await Promise.all(description.map(async ({ id, ...content }) => {
      const tooltip = page.locator(`[id=${JSON.stringify(id)}]`);
      const accessibility = (await tooltip.ariaSnapshot({ timeout: 850 }).catch(() => "")).split("\n").slice(0, 5).join("\n");
      return { id, ...content, accessibility };
    }));
    const fieldAccessibility = describedResults.length ? (await field.ariaSnapshot({ timeout: 850 }).catch(() => "")).slice(0, 550) : null;
    let fieldDescription = null;
    if (describedResults.length) {
      const ref = await field.evaluate((element) => (window as unknown as { __loep: { describe: (element: Element) => { ref: number } } }).__loep.describe(element).ref);
      const cdp = await page.context().newCDPSession(page).catch(() => null);
      if (cdp) {
        try {
          const reading = await axInfo(cdp, ref).catch(() => null);
          if (reading) fieldDescription = { role: reading.role, name: reading.name, text: reading.description?.slice(0, 1_500) ?? null,
            length: reading.description?.length ?? 0 };
        } finally { await cdp.detach().catch(() => undefined); }
      }
    }
    const features = await interactionFeatures(page);
    const snapshot = await closer.ariaSnapshot({ timeout: 1_200 });
    const address = page.url();
    let footerWhileOpen;
    if (checkFooter) {
      const trials = await hoverCheck(page, "footer", "hover", 6).catch(() => []);
      if (trials.length && await closer.isVisible()) footerWhileOpen = trials;
    }
    await closer.click({ timeout: 1_500 });
    const hiddenAfterClick = await closer.waitFor({ timeout: 1_200, state: "hidden" }).then(() => true).catch(() => false);
    const clearedAfterClick = await field.inputValue({ timeout: 750 }).then((value) => value === "", () => null);
    return { closeFound: true, term, before, title: title && { ...title, accessibility: titleAccessibility.slice(0, 300) },
      readingOrder, snapshot, resultsAccessibility, features, hiddenAfterClick, clearedAfterClick, sameAddress: address === page.url(),
      describedResults, fieldAccessibility, fieldDescription, fieldRegion: opening.fieldRegion, viewport: page.viewportSize(), footerWhileOpen };
  } finally {
    if (await field.count()) await field.fill(value, { timeout: 1_200 }).catch(() => undefined);
  }
}

/** Measure the visible search field inside its opened panel at the narrow width. */
export async function openedPanelSearchClose(page: Page, term: string) {
  const sidebar = page.locator("aside,[role=complementary],[class*='sidebar' i]").locator(visibleSearchFields).first();
  if (await sidebar.isVisible()) {
    const reading = await searchClose(page, term, sidebar, true);
    if (reading?.closeFound) return { ...reading, openedFrom: null };
  }
  const switches = page.locator("button[aria-controls],button[data-bs-toggle=collapse],button[data-toggle=collapse]");
  const candidates = await switches.evaluateAll((elements) => elements.flatMap((element, index) => {
    const id = (element.getAttribute("aria-controls") || element.getAttribute("data-bs-target") || element.getAttribute("data-target") || "").replace(/^#/, "");
    const panel = document.getElementById(id);
    if (!id || !element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) ||
      element instanceof HTMLButtonElement && element.type === "submit" && element.form ||
      !panel?.querySelector("input[type=search],input[role=searchbox],form[role=search] input")) return [];
    return [{ index, id, label: element.getAttribute("aria-label") || (element as HTMLElement).innerText.trim() }];
  }).slice(0, 4));
  const url = page.url();
  for (const { id, index, label } of candidates) {
    const panel = page.locator(`[id=${JSON.stringify(id)}]`);
    const toggle = switches.nth(index);
    const field = panel.locator(visibleSearchFields).first();
    const opened = !await field.isVisible();
    try {
      if (opened) await toggle.press("Enter", { timeout: 850 });
      if (page.url() !== url) return null;
      if (await field.waitFor({ state: "visible", timeout: 750 }).then(() => true, () => false)) {
        const reading = await searchClose(page, term, field, true);
        if (reading?.closeFound) return { ...reading, openedFrom: { id, label, opened } };
      }
    } finally {
      if (opened && page.url() === url && await field.isVisible() && await toggle.isVisible()) await toggle.press("Enter", { timeout: 850 }).catch(() => undefined);
    }
  }
  return null;
}

/** Record the visible graphics in recurring page regions and the controls they identify. */
async function navigationGraphics(page: Page) {
  return page.evaluate(() => {
    const region = "header,nav,footer,[role=banner],[role=navigation],[role=contentinfo]";
    const controls = 'a[href],button,[role="link"],[role="button"]';
    const { describe } = (window as unknown as { __loep: { describe: (element: Element) => { path: string[] } } }).__loep;
    const shown = (element: Element) => element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && element.getClientRects().length > 0;
    const name = (element: Element) => {
      const labelledBy = (element.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean).map((id) => document.getElementById(id)?.textContent?.trim()).filter(Boolean);
      return labelledBy.join(" ") || element.getAttribute("aria-label") || element.getAttribute("alt") || element.getAttribute("title") ||
        (element instanceof HTMLElement ? element.innerText.trim() : element.querySelector("title")?.textContent?.trim()) || "";
    };
    const rows = [...document.querySelectorAll(region)].filter(shown).map((area) => {
      const standalone = [...area.querySelectorAll("img,svg,i,[role=img]")].filter((element) => shown(element) && element.closest(region) === area).map((element) => {
        const owner = element.closest(controls);
        const use = element.querySelector("use");
        return { graphics: element.getAttribute("src") ?? use?.getAttribute("href") ?? use?.getAttribute("xlink:href") ?? element.getAttribute("class"),
          path: describe(element).path, name: name(element), hiddenFromAccessibility: Boolean(element.closest('[aria-hidden="true"]')),
          control: owner ? { name: name(owner), href: owner.getAttribute("href"), path: describe(owner).path } : null };
      });
      const generated = [...area.querySelectorAll(controls)].filter((element) => shown(element) && element.closest(region) === area).flatMap((element) => {
        const graphic = ["::before", "::after"].flatMap((pseudo) => {
          const style = getComputedStyle(element, pseudo);
          if (style.visibility === "hidden" || ["none", "normal"].includes(style.content)) return [];
          if (style.content === '""' && style.maskImage === "none" && style.backgroundImage === "none") return [];
          return [{ pseudo, content: style.content, background: style.maskImage === "none" ? style.backgroundImage : style.maskImage, font: style.fontFamily }];
        });
        return graphic.length ? [{ graphic, name: name(element), path: describe(element).path, href: element.getAttribute("href") }] : [];
      });
      return { tag: area.tagName.toLowerCase(), role: area.getAttribute("role"), path: describe(area).path,
        graphics: standalone.length, generatedCount: generated.length, examples: standalone.slice(0, 20), generated: generated.slice(0, 20) };
    });
    return { width: innerWidth, areas: rows };
  });
}

export async function collectContentProbes(run: string, sample: Sample, atOnce: number) {
  const browser = await launchBrowser();
  try {
    const env = await replayEnv(browser, run);
    const model = await readSiteModel(run);
    const approvedChats = new Set(env.scope.writes && !env.scope.noFormSubmissions ? approvedSendsTo(run) : []);
    const chats = (model?.components ?? []).flatMap(({ type, sendsTo, postcondition }) => {
      if (type !== "chat" || !sendsTo || !approvedChats.has(sendsTo) || connectionKind(sendsTo) !== "websocket" ||
          postcondition?.kind !== "expanded" || !postcondition.selector || !isWriteOrigin(env.scope.writes, sendsTo)) return [];
      const { origin, hostname } = httpTwin(new URL(sendsTo));
      return isLocalHost(hostname) ? [{ origin, selector: postcondition.selector, sendsTo }] : [];
    });
    const playerFrames = new Set(model?.frames.filter(({ class: classification }) => classification === "own-content").map(({ address }) => address));
    const dialogs = model?.components.filter(({ type, recipe }) => type === "dialog" && recipe) ?? [];
    const filters = model?.components.filter(({ type, recipe, postcondition }) => type === "search" && recipe && postcondition?.kind === "value") ?? [];
    const recipes = dialogs.length || filters.length ? await loadRecipes(run) : {};
    const dialogOpeners = new Map(dialogs.flatMap(({ recipe }) => {
      const saved = recipe ? recipes[recipe] : undefined;
      const step = saved?.steps.at(-1);
      return saved?.start?.url && step?.command === "click" && step.target?.length === 1 ? [[saved.start.url, step.target[0]!]] : [];
    }));
    const filterFields = filters.flatMap(({ recipe, postcondition }) => {
      const url = recipe ? recipes[recipe]?.start?.url : undefined;
      return url && postcondition?.selector ? [{ url, selector: postcondition.selector }] : [];
    });
    const sweep = model?.blockers.length ? await ModelSweep.load(run, browser) : null;
    const prepare = sweep ? (context: BrowserContext) => sweep.installBlockerStorage(context) : undefined;
    const blockade = runBlockade()?.blockade;
    if (blockade) env.blockade = blockade;
    const readMediaFile = mediaFileReader(run, env.scope);
    const publicLinks = !env.scope.writes && !loginForRun(run) && !env.scope.linkOrigins?.length;
    const inventory = await readJson<Inventory>(join(run, "inventory.json")).catch(() => null);
    const searchTerm = sample.searchStimuli?.[0] ?? inventory?.searchTerm ?? SEARCH_FALLBACK;
    const searchTerms = sample.searchStimuli?.length ? sample.searchStimuli : [searchTerm];
    const observedAddresses = inventory?.pages.filter(({ status }) => status !== null && status >= 200 && status < 300).map(({ url }) => url) ?? [];
    const labels = pageLabels(sample.items.length);
    const resetRepresentatives = new Map<string, number>();
    for (const [index, item] of sample.items.entries()) {
      const { origin, pathname, search } = new URL(item.url);
      const route = origin + pathname;
      if (search && !resetRepresentatives.has(route)) resetRepresentatives.set(route, index);
    }
    const searchAfterReset = new Set(resetRepresentatives.values());
    const sampleAddresses = sample.items.map(({ url }) => url.split("#", 1)[0]!);
    const sitemapPages = new Map<string, ReturnType<typeof readSitemap>>();
    async function readSitemap(url: string) {
      const opened = await openSurface(env, { url, width: 1280, height: 900, scheme: "light" }, prepare);
      try {
        const page = opened.surface.page;
        if (page.url() !== url) return { url, redirectedTo: page.url(), links: [], visibleLinks: 0, heading: null, hasMain: false };
        return { url, ...await page.evaluate((addresses) => {
          const main = document.querySelector("main,[role=main]");
          const visible = (element: Element) => element.getClientRects().length > 0 && element.checkVisibility({ opacityProperty: true, visibilityProperty: true });
          const candidates = [...(main ?? document.body).querySelectorAll<HTMLAnchorElement>("a[href]")];
          const sample = new Set(addresses);
          let visibleLinks = 0;
          const links = candidates.flatMap((link) => {
            if (!visible(link) || link.origin !== location.origin || !main && link.closest("header,footer,[role=banner],[role=contentinfo]")) return [];
            visibleLinks++;
            if (!sample.has(link.href.split("#", 1)[0]!)) return [];
            const text = (link.innerText || link.getAttribute("aria-label") || "").trim().replace(/\s+/g, " ");
            return text ? [{ text: text.slice(0, 130), url: link.href }] : [];
          });
          const heading = [...(main ?? document.body).querySelectorAll<HTMLElement>("h1,h2,[role=heading]")].find(visible)?.innerText.trim().slice(0, 140) ?? null;
          return { heading, links, visibleLinks, hasMain: !!main };
        }, sampleAddresses) };
      } finally {
        await opened.surface.context.close();
      }
    }
    const rows = await inOrder(sample.items.length, atOnce, async (index) => {
      const { url } = sample.items[index]!;
      const page = labels[index]!;
      let finishReadObservation: ReturnType<typeof observePageFixedReads> | undefined;
      const opened = await openSurface(env, { url, width: 1280, height: 900, scheme: "light" }, async (context) => {
        await prepare?.(context);
        finishReadObservation = observePageFixedReads(context, url);
      }).catch((error) => ({ error: errorText(error) }));
      if ("error" in opened) return { page, url, error: opened.error };
      try {
        const browser = opened.surface.page;
        const fixedReadResponses = finishReadObservation?.() ?? [];
        const formattingTitle = await formattingControlTitle(browser, opened.load.contentType).catch(() => null);
        const sitemapLinks = await browser.locator("a[href]:visible").evaluateAll((anchors) => anchors.flatMap((element) => {
          if (!(element instanceof HTMLAnchorElement) || element.origin !== location.origin || element.search || element.pathname.endsWith(".xml")) return [];
          const name = (element.innerText || element.getAttribute("aria-label") || "").trim().replace(/\s+/g, " ");
          if (!/^(?:sitemap|site ?map|site ?index|websiteoverzicht|overzicht van alle pagina['’]s)$/i.test(name) && !/\/sitemap(?:\.html?|\/)?$/i.test(element.pathname)) return [];
          return [{ name, url: new URL(element.pathname, element.origin).href }];
        }).slice(0, 3)).catch(() => []);
        const sitemaps = sitemapLinks.flatMap(({ name, url }) => {
          if (!urlInScope(env.scope, url) || outsideSitePath(env.scope, url) || excludedPageNl(env.scope, url)) return [];
          let reading = sitemapPages.get(url);
          if (!reading) {
            if (sitemapPages.size >= 3) return [];
            reading = readSitemap(url);
            sitemapPages.set(url, reading);
          }
          return [reading.then((value) => ({ name, ...value }), (error) => ({ name, url, error: errorText(error) }))];
        });
        const positiveTabIndex = await browser.locator("[tabindex]:visible").evaluateAll((controls) => controls.filter((control) => (control as HTMLElement).tabIndex > 0).length);
        const naturalFocus = positiveTabIndex ? await focusKeySequence(browser, "Tab", 6).catch(() => null) : null;
        if (naturalFocus) await browser.goto(url, { waitUntil: "domcontentloaded", timeout: 6_000 });
        const media = (await describeMedia(browser)).map(async (element) => ({ ...element, reading: await readMediaFile(element) }));
        const customPlayers = playerFrames.size ? await inspectCustomPlayers(browser, env.scope, playerFrames) : [];
        const contentOrder = await contentReadingOrder(browser).catch(() => null);
        const stateColors = await visibleStateColors(browser).catch(() => []);
        const lightLinksContrast = await inspectInlineLinkStyles(browser).catch(() => null);
        const inlineLinkColours = (lightLinksContrast?.measurements ?? []).map((reading) => ({ ...reading, scheme: "light" }));
        const inlineLinkRestContrast = (lightLinksContrast?.restContrasts ?? []).map((reading) => ({ ...reading, scheme: "light" }));
        const inlineLinkCoverage = lightLinksContrast ? [{ scheme: "light", ...lightLinksContrast.coverage }] : [];
        let pairInLight: string[][] = [];
        if (lightLinksContrast?.coverage.visibleLinks) {
          await browser.emulateMedia({ colorScheme: "dark" });
          try {
            await browser.evaluate(() => new Promise<void>((ready) => requestAnimationFrame(() => requestAnimationFrame(() => ready()))));
            const darkLinks = await inspectInlineLinkStyles(browser).catch(() => null);
            if (darkLinks) {
              const lightPaths = new Set(lightLinksContrast.measurements.map(({ path }) => path.join(" >>> ")));
              const unmatched = darkLinks.measurements.filter(({ path }) => !lightPaths.has(path.join(" >>> ")));
              pairInLight = [...unmatched.filter(({ table }) => table).slice(0, 4), ...unmatched.filter(({ table }) => !table).slice(0, 4)].map(({ path }) => path);
              inlineLinkColours.push(...darkLinks.measurements.map((reading) => ({ ...reading, scheme: "dark" })));
              inlineLinkRestContrast.push(...darkLinks.restContrasts.map((reading) => ({ ...reading, scheme: "dark" })));
              inlineLinkCoverage.push({ scheme: "dark", ...darkLinks.coverage });
            }
          } finally {
            await browser.emulateMedia({ colorScheme: "light" });
          }
        }
        if (pairInLight.length) {
          await browser.evaluate(() => new Promise<void>((ready) => requestAnimationFrame(() => requestAnimationFrame(() => ready()))));
          const paired = await inspectInlineLinkStyles(browser, undefined, true, pairInLight).catch(() => null);
          if (paired) inlineLinkColours.push(...paired.measurements.map((reading) => ({ ...reading, scheme: "light" })));
        }
        const copy = await copyControls(browser).catch((error) => ({ error: errorText(error) }));
        const actionAnchors = await actionAnchorRoles(browser).catch(() => []);
        const nativeControls = await nativeControlStyles(browser).catch(() => []);
        const dialogOpener = dialogOpeners.get(browser.url());
        const dialogCards = dialogOpener ? await dialogCardActivation(browser, dialogOpener).catch((error) => ({ error: errorText(error) })) : null;
        const filterStatus = [];
        for (const { selector } of filterFields.filter(({ url }) => url === browser.url()).slice(0, 3)) {
          const reading = await filterStatusUpdates(browser, selector, searchTerm).catch((error) => ({ selector, error: errorText(error) }));
          if (reading) filterStatus.push(reading);
        }
        const tableOrder = await tableReadingOrder(browser).catch(() => []);
        const linkContexts = await linkPurposeContexts(browser).catch(() => null);
        const repeatedGraphics = await navigationGraphics(browser).catch(() => null);
        const features = await interactionFeatures(browser).catch((error) => ({ error: errorText(error) }));
        const markers = await linkMarkers(browser).catch((error) => ({ error: errorText(error) }));
        const newWindow = [];
        const lightLinks = await newWindowMarkers(browser).catch(() => []);
        if (lightLinks.length) {
          newWindow.push({ scheme: "light", links: lightLinks });
          await browser.emulateMedia({ colorScheme: "dark" });
          try { newWindow.push({ scheme: "dark", links: await newWindowMarkers(browser).catch(() => []) }); }
          finally { await browser.emulateMedia({ colorScheme: "light" }); }
        }
        await browser.setViewportSize({ width: 1280, height: 800 });
        const zoomedText = await clippedTextAtZoom(browser, env).catch(() => null);
        const search = await searchClose(browser, searchTerm).catch((error) => ({ error: errorText(error) }));
        const searchViewport = browser.viewportSize();
        let searchNarrow;
        if (searchViewport && search && "describedResults" in search && search.describedResults?.some(({ links }) => links > 0)) {
          await browser.setViewportSize({ width: 360, height: searchViewport.height });
          try {
            searchNarrow = await openedPanelSearchClose(browser, searchTerm).catch(() => null) ?? await searchClose(browser, searchTerm).catch(() => null);
          } finally {
            await browser.setViewportSize(searchViewport);
          }
        }
        const responsiveness = await responsiveContent(browser, { run, page }).catch((error) => ({ error: errorText(error) }));
        const codeHover = await hoverCheck(browser, "code").catch((error) => ({ error: errorText(error) }));
        const rotation = await orientation(browser).catch((error) => ({ error: errorText(error) }));
        await browser.setViewportSize({ width: 1280, height: 800 });
        const inlineHover = await hoverCheck(browser, "inline").catch((error) => ({ error: errorText(error) }));
        const formLayout = await formStructure(browser).catch(() => []);
        const formContrast = await formBoundaries(browser).catch(() => []);
        const destinations = publicLinks ? await linkDestinations(browser, env.scope).catch(() => []) : [];
        const rangeValues = await nativeRangeValues(browser).catch(() => []);
        const gestures = await gestureTrials(env, opened.surface, page).catch((error) => ({ error: errorText(error) }));
        const preSubmission = browser.url() === opened.surface.start.url
          ? await preSubmissionFields(browser).catch((error) => ({ error: errorText(error) })) : undefined;
        const formJourneys = await clientFormJourneys(browser, true).catch(() => []);
        const portraitJourneys = formJourneys.length ? await (async () => {
          const viewport = { width: 800, height: 1280 };
          const portrait = await openSurface(env, { url, ...viewport, scheme: "light" }, prepare);
          try {
            await sweep?.dismiss(portrait.surface.context, portrait.surface.page, "formulierstappen in staande weergave");
            const reached = await clientFormJourneys(portrait.surface.page);
            const finalSubmission = env.scope.writes && !env.scope.noFormSubmissions && reached.length === 1
              ? await testFinalFormSubmission(portrait.surface.page, env.scope.writes.origin, reached[0]!).catch((error) => ({ error: errorText(error) })) : undefined;
            return { viewport, reached, finalSubmission };
          } finally {
            await portrait.surface.context.close();
          }
        })().catch((error) => ({ error: errorText(error) })) : undefined;
        const pasteTrials = await passwordPasteTrials(browser).catch(() => []);
        const localSearch = await inPlaceSearchResults(browser, searchTerm, { run, page }).catch(() => []);
        let localSearchPortrait;
        const searchSize = browser.viewportSize();
        if (searchSize && localSearch.some(({ trials }) => trials.length)) {
          await browser.setViewportSize({ width: 800, height: 1280 });
          try { localSearchPortrait = await inPlaceSearchResults(browser, searchTerm, { run, page }).catch(() => []); }
          finally { await browser.setViewportSize(searchSize); }
        }
        const searchOrder = await searchOrderStates(browser).catch(() => []);
        const pointerLinks = await pointerNavigation(browser, observedAddresses).catch(() => []);
        const interactions = await interactionTrials(browser, url, searchTerms, { run, page, checkAfterReset: searchAfterReset.has(index) }, env).catch((error) => ({ error: errorText(error) }));
        const countdown = await countdownTrial(browser).catch((error) => ({ error: errorText(error) }));
        const plainAnchors = publicLinks && browser.url() === opened.surface.start.url ? await plainAnchorChecks(browser).catch(() => []) : [];
        const chatReplies = [];
        for (const chat of chats.filter(({ origin }) => origin === new URL(url).origin)) {
          if (!await browser.locator(chat.selector).count()) continue;
          const reading = await (async () => {
            const { surface } = await openSurface(env, { url, width: 1280, height: 800, scheme: "light" }, prepare);
            try {
              if (surface.page.url() !== url) return null;
              await sweep?.dismiss(surface.context, surface.page, "melding na chatantwoord");
              return await chatReplyStatus(surface, page, run, chat);
            } finally { await surface.context.close(); }
          })().catch(() => null);
          if (reading) chatReplies.push(reading);
        }
        return { page, url, markers, newWindow, search, searchNarrow, responsiveness, rotation, codeHover, inlineHover, features, copy, actionAnchors, nativeControls, dialogCards, filterStatus, tableOrder, linkContexts, repeatedGraphics, interactions, formLayout, formContrast, destinations, gestures, formJourneys, portraitJourneys, pasteTrials, localSearch, localSearchPortrait, searchOrder, pointerLinks, plainAnchors, zoomedText, stateColors, inlineLinkColours, inlineLinkRestContrast, inlineLinkCoverage, countdown, naturalFocus, customPlayers, rangeValues, contentOrder, preSubmission, formattingTitle, fixedReadResponses, chatReplies, sitemaps: sitemaps.length ? await Promise.all(sitemaps) : undefined, media: await Promise.all(media) };
      } finally {
        await opened.surface.context.close();
      }
    });
    await writeEvidence(run, RUN_FILES, "contentProbes", rows);
    return rows;
  } finally {
    await browser.close();
  }
}

export const loadContentProbes = (run: string) => readJson<Awaited<ReturnType<typeof collectContentProbes>>>(evidencePath(run, RUN_FILES, "contentProbes")).catch(() => []);
