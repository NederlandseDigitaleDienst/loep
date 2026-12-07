import { join } from "node:path";
import type { Locator, Page } from "playwright";
import { call } from "../browser/call.ts";
import type { Described } from "../instruments/activate.ts";
import { probeHoverTarget } from "../instruments/hover.ts";
import { firstKeyReaction, KEYS } from "../instruments/keys.ts";
import { collidingTargets, targetSize, targetsInContainer } from "../instruments/target.ts";
import { tableReadingOrder } from "../instruments/table-order.ts";
import type { Env } from "../session/surface.ts";
import { sha256, writeFileAtomic } from "./canonical.ts";
import { editSearchFields, navigationDropdownLanguage, searchFieldCues } from "./fast-interaction.ts";
import { inspectInlineLinkStyles } from "./fast-inline-colour.ts";
import { newWindowMarkers } from "./fast-probes.ts";
import { clippedCardContexts, clippedCardDestinations, clippedTextAtZoom, openedContentAtZoom, type Clipped } from "./fast-resize-probes.ts";
import { SEARCH_NONE } from "./searchterm.ts";
import type { TimeLimitProbe } from "./timelimits.ts";

const choices = "input[type=checkbox],input[type=radio],select,[role=checkbox],[role=radio],[role=switch]";
const controls = `summary,button,a[href],[role=tab],[role=button],[data-panel],[data-paneel],[data-tab],${choices}`;
const textControls = "input:not([type]),input[type=text],input[type=search]";
const focusControls = "a[href],button,input,select,textarea,summary,[tabindex]";
const cleanError = (error: unknown) => String(error).split("\n")[0]!.slice(0, 180);

export async function visibleHelpOrder(page: Page) {
  return page.evaluate(() => {
    const selector = "a[href],button,[role=link],[role=button]";
    const regions = "header,nav,main,aside,footer,[role=banner],[role=navigation],[role=main],[role=complementary],[role=contentinfo]";
    const visible = (element: Element) => element.checkVisibility({ opacityProperty: true, visibilityProperty: true })
      && element.getBoundingClientRect().width > 1 && element.getBoundingClientRect().height > 1;
    const name = (element: Element) => {
      const labelledBy = (element.getAttribute("aria-labelledby") ?? "").trim().split(/\s+/).filter(Boolean);
      return (labelledBy.map((id) => document.getElementById(id)?.textContent?.trim() ?? "").join(" ").trim()
        || element.getAttribute("aria-label") || (element as HTMLElement).innerText || element.getAttribute("title") || "").trim().replace(/\s+/g, " ").slice(0, 125);
    };
    const main = [...document.querySelectorAll("main,[role=main]")].find(visible);
    const navigation = [...document.querySelectorAll("header nav,header [role=navigation],[role=banner] nav,[role=banner] [role=navigation]")].find(visible);
    const relativeTo = (area: Element | undefined, target: Element) => {
      if (!area) return null;
      if (area.contains(target)) return "in";
      return area.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_PRECEDING ? "voor" : "na";
    };
    const active = [...document.querySelectorAll(selector)].filter(visible);
    const helpLinks = active.flatMap((element) => {
      if (!(element instanceof HTMLAnchorElement) || element.origin !== location.origin) return [];
      const href = element.getAttribute("href") ?? "";
      if (!/[?&](?:help|support|manual|handleiding|docs?)=/i.test(href)) return [];
      const list = element.closest("ul,ol,[role=list]");
      const group = list?.getAttribute("aria-labelledby")?.trim().split(/\s+/).map((id) => document.getElementById(id)).find(Boolean);
      const region = element.closest(regions);
      return [{ label: name(element), href: element.href, region: region?.getAttribute("role") || region?.localName || null,
        group: group ? name(group) : list?.previousElementSibling?.textContent?.trim().slice(0, 130) || null }];
    }).slice(0, 24);
    const help = active.flatMap((element) => {
      const label = name(element);
      const href = element instanceof HTMLAnchorElement ? element.getAttribute("href") : null;
      if (!/\b(?:chat\w*|contact|hulp|help|support|faq|veelgestelde vragen|frequently asked questions|bel ons|call us|stuur (?:ons )?een bericht)\b/i.test(label)
        && !/^(?:tel|mailto):/i.test(href ?? "")) return [];
      const region = element.closest(regions);
      const peers = region?.matches("nav,[role=navigation]") ? active.filter((candidate) => region.contains(candidate)) : [];
      const rank = peers.indexOf(element);
      return [{ label, href, region: region?.getAttribute("role") || region?.localName || null,
        relativeToMain: relativeTo(main, element), relativeToHeaderNavigation: relativeTo(navigation, element),
        menu: rank < 0 ? null : { item: rank + 1, total: peers.length, previous: peers[rank - 1] ? name(peers[rank - 1]!) : null, next: peers[rank + 1] ? name(peers[rank + 1]!) : null },
        position: getComputedStyle(element).position }];
    });
    return { width: innerWidth, visibleControls: active.length, candidates: help.length, help: help.slice(0, 24), helpLinks };
  });
}

interface Action {
  path: string;
  type: "toggle" | "tab" | "choice" | "copy" | "help";
  label: string;
  scope: string;
  selectedTab?: true;
}

async function actions(page: Page, scope: string, includeSelectedTabs = false): Promise<Action[]> {
  return page.locator(scope).first().locator(controls).evaluateAll((nodes, { rootPath, choices, includeSelectedTabs }) => {
    const esc = CSS.escape;
    const path = (node: Element): string => {
      if (node.id) return "#" + esc(node.id);
      const { parentElement: parent, localName: tag } = node;
      if (!parent) return tag;
      return path(parent) + " > " + tag + ":nth-of-type(" + ([...parent.children].filter((child) => child.localName === tag).indexOf(node) + 1) + ")";
    };
    const found = nodes.flatMap((e): Action[] => {
      if (!(e instanceof HTMLElement) || !e.getClientRects().length || !e.checkVisibility({ visibilityProperty: true }) || e.matches(":disabled,[aria-disabled=true]")) return [];
      const box = e.getBoundingClientRect();
      const labels = e instanceof HTMLInputElement ? [...(e.labels ?? [])] : [];
      if ((box.width <= 2 || box.height <= 2) && !labels.some((label) => {
        const bounds = label.getBoundingClientRect();
        return bounds.width > 2 && bounds.height > 2 && label.checkVisibility({ visibilityProperty: true });
      })) return [];
      const label = (e.getAttribute("aria-label") || labels.map((element) => element.innerText).join(" ") || e.innerText || e.getAttribute("title") || e.getAttribute("value") || "").trim();
      const intent = [label, e.getAttribute("title")].join(" ");
      const role = e.getAttribute("role");
      const target = e.getAttribute("data-bs-toggle") ?? e.getAttribute("data-toggle");
      const panelId = (e.getAttribute("data-panel") || e.getAttribute("data-paneel") || e.getAttribute("data-tab"))?.replace(/^#/, "");
      const explicitPanel = panelId ? document.getElementById(panelId) : null;
      const a = e instanceof HTMLAnchorElement ? e : null;
      let type: Action["type"] | undefined;
      let selectedTab = false;
      if (a && /\b(copy|kopieer)\b/i.test(intent) && a.getAttribute("href")?.startsWith("#")) type = "copy";
      else if (role === "tab" || target === "tab" || target === "pill" || explicitPanel && !!e.closest("[role=tablist],.tabs")) {
        selectedTab = e.matches("[aria-selected=true],.active,.actief,.is-active");
        if (!selectedTab || includeSelectedTabs) type = "tab";
      }
      else if (a && a.origin === location.origin && a.pathname === location.pathname && (
        (/help|docs?|manual|handleiding/i.test(a.search) && a.search !== location.search) ||
        (/help|docs?|manual|handleiding/i.test(location.search) && a.getAttribute("href") === "#" && !!a.closest("header,nav,h1,h2,[role=banner]"))
      )) type = "help";
      else if (e.localName === "summary" || !!explicitPanel || /^(dropdown|collapse|offcanvas|modal)$/.test(target ?? "") || e.hasAttribute("aria-expanded") || e.hasAttribute("aria-controls")
        || (e.localName === "button" || role === "button") && /^(?:meer|minder|more|less|open|sluit|close)(?:\b|\s*\()/i.test(label)) type = "toggle";
      else if (e.matches(choices) && !e.closest("form")) type = "choice";
      if (!type || /\b(delete|verwijder|logout|uitloggen|unsubscribe|afmelden|purchase|buy|save|opslaan|verzend|submit)\b/i.test(intent)
        || e instanceof HTMLButtonElement && e.type === "submit" && !!e.form) return [];
      const container = e.closest<HTMLElement>("details,fieldset,[role=tablist],[role=group],[class*=facet i],[class*=filter-group i],section,nav") ?? e.parentElement;
      return [{ path: path(e), type, label: label.slice(0, 130), scope: rootPath === "html" && container && !["body", "html"].includes(container.localName) ? path(container) : rootPath,
        ...(selectedTab ? { selectedTab: true as const } : {}) }];
    });
    const order: Record<Action["type"], number> = { copy: 0, tab: 1, toggle: 2, help: 3, choice: 4 };
    return found.sort((a, b) => order[a.type] - order[b.type]);
  }, { rootPath: scope, choices, includeSelectedTabs });
}

async function inspect(page: Page, scope: string, trigger: string) {
  return page.evaluate(({ scope, trigger, controls, textControls }) => {
    const shown = (el: Element) => el.getClientRects().length > 0 && el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    const painted = (el: Element) => {
      const box = el.getBoundingClientRect();
      if (!shown(el) || box.width <= 2 || box.height <= 2) return false;
      for (let ancestor: Element | null = el; ancestor && ancestor.localName !== "body"; ancestor = ancestor.parentElement) {
        const style = getComputedStyle(ancestor);
        if (style.clip !== "auto" || /inset\(50%/.test(style.clipPath)) return false;
      }
      return true;
    };
    const text = (value: string | null | undefined, limit = 170) => (value ?? "").replace(/\s+/g, " ").trim().slice(0, limit);
    const read = (e: Element) => ({
      tag: e.localName, id: e.id || null, text: text((e as HTMLElement).innerText || e.getAttribute("alt") || e.getAttribute("title")), role: e.getAttribute("role"),
      label: e.getAttribute("aria-label"), labelledby: e.getAttribute("aria-labelledby"), describedby: e.getAttribute("aria-describedby"),
      expanded: e.getAttribute("aria-expanded"), selected: e.getAttribute("aria-selected"), checked: e instanceof HTMLInputElement && /^(checkbox|radio)$/.test(e.type) ? e.checked : e.getAttribute("aria-checked"),
      placeholder: e.getAttribute("placeholder"), lang: e.closest("[lang]")?.getAttribute("lang") ?? null,
      href: e instanceof HTMLAnchorElement ? e.getAttribute("href") : null, shown: shown(e),
      tabIndex: e instanceof HTMLElement ? e.tabIndex : null, painted: painted(e),
      ...(e instanceof HTMLInputElement ? { inputType: e.type } : {}),
      labelText: e instanceof HTMLInputElement ? [...(e.labels ?? [])].map((label) => text(label.innerText)).join(" ") : null,
    });
    const control = document.querySelector(trigger);
    const id = (control?.getAttribute("aria-controls") || control?.getAttribute("data-bs-target") || control?.getAttribute("data-target") || control?.getAttribute("data-panel")
      || control?.getAttribute("data-paneel") || control?.getAttribute("data-tab") || control?.getAttribute("href"))?.replace(/^#/, "");
    const panel = id && /^[\w:.-]+$/.test(id) ? document.getElementById(id) : null;
    const area = (panel && shown(panel) ? panel : document.querySelector(scope)) ?? document.body;
    const count = (selector: string) => [...area.querySelectorAll(selector)].filter(shown).length;
    const group = [...area.querySelectorAll(`${controls},${textControls},[role=tabpanel],[role=alert],[role=status],h1,h2,h3,h4,label`)].filter(shown);
    const rows = [...group.filter((el) => /input|select|label/.test(el.localName)).slice(0, 20), ...group.filter((el) => !/input|select|label/.test(el.localName)).slice(0, 24)];
    const notices = [...document.querySelectorAll("[role=alert],[role=status],[aria-live],.alert,[class*=toast i]")].filter(shown).map((el) => read(el));
    const headings = "h1,h2,h3,h4,h5,h6,[role=heading]";
    const headingRow = (element: Element) => ({ ...read(element), level: element.getAttribute("aria-level") || (/^h[1-6]$/.test(element.localName) ? Number(element.localName[1]) : null) });
    const panelHeadings = panel && shown(panel) ? [...panel.querySelectorAll(headings)].filter(shown) : [];
    const headingRegion = panel?.closest("main,[role=main]") ?? document.body;
    const precedingHeading = panelHeadings.length ? [...headingRegion.querySelectorAll(headings)].findLast((element) =>
      shown(element) && !panel!.contains(element) && Boolean(element.compareDocumentPosition(panel!) & Node.DOCUMENT_POSITION_FOLLOWING)) : undefined;
    const headingContext = panelHeadings.length ? { preceding: precedingHeading ? headingRow(precedingHeading) : null, inside: panelHeadings.slice(0, 8).map(headingRow) } : null;
    const pairs = [...area.querySelectorAll("dt,[role=term],[class*=label i]")].flatMap((element) => {
      const value = element.nextElementSibling;
      if (!value || !shown(element) || !shown(value) || !text(element.textContent) || text(element.textContent).length >= 75) return [];
      const definitionMarkup = element.matches("dt,[role=term]") && value.matches("dd,[role=definition]");
      if (!definitionMarkup && !(element.matches("[class*=field i],[class*=property i],[class*=metadata i],[class*=key i]") || value.matches("[class*=value i]"))) return [];
      const parent = element.parentElement;
      const context = parent?.previousElementSibling;
      const links = (value.matches("a[href]") ? [value] : [...value.querySelectorAll("a[href]")]).slice(0, 3).map(read);
      return [{ label: read(element), value: read(value), parent: parent?.localName, parentRole: parent?.getAttribute("role") ?? null, definitionMarkup,
        heading: context?.matches(headings) ? headingRow(context) : null, links, labelMarkup: element.outerHTML.slice(0, 320), valueMarkup: value.outerHTML.slice(0, 500) }];
    }).sort((a, b) => Number(a.definitionMarkup) - Number(b.definitionMarkup)).slice(0, 15);
    const options = [...area.querySelectorAll<HTMLInputElement>("input[type=checkbox],input[type=radio]")].filter((input) =>
      shown(input) && ([...(input.labels ?? [])].some(painted) || painted(input)));
    const skipped = options.filter((input) => input.tabIndex < 0 && !input.disabled);
    const visualLeads = [...area.querySelectorAll("p > strong:only-child,p > b:only-child")].filter((element) => shown(element)
      && text(element.parentElement?.textContent) === text(element.textContent) && !!element.parentElement?.nextElementSibling).slice(0, 12).map((element) => ({
      label: read(element), following: read(element.parentElement!.nextElementSibling!), parent: element.parentElement!.localName,
    }));
    const images = panel && shown(panel) ? [...panel.querySelectorAll("img,svg,object,[role=img]")].filter(shown) : [];
    return {
      title: document.title, lang: document.documentElement.lang, rootTag: area.localName, rootId: area.id || null, document: performance.timeOrigin,
      area: area !== document.body && area.localName !== "html" ? text((area as HTMLElement).innerText, 2_500) : "",
      trigger: control ? read(control) : null, panel: panel ? read(panel) : null, focus: document.activeElement ? read(document.activeElement) : null,
      counts: { controls: count(controls), choices: count("input[type=checkbox],input[type=radio]"), links: count("a[href]"), headings: count("h1,h2,h3,h4,[role=heading]"), lists: count("ul,ol,[role=list]") },
      visibleChoices: options.length, skippedChoices: skipped.slice(0, 10).map(read),
      rows: rows.map(read), notices: notices.slice(0, 8), pairs, visualLeads, headingContext,
      ...(panel && shown(panel) ? { panelImages: { count: images.length, examples: images.slice(0, 8).map((element) => ({
        ...read(element), source: element.getAttribute("src") ?? element.getAttribute("data"), alt: element.getAttribute("alt"),
      })) } } : {}),
    };
  }, { scope, trigger, controls, textControls });
}

async function keyboard(page: Page, count: number, container?: string, stopAtExit = true) {
  const steps = [];
  let entered = false;
  for (let i = 0; i < count; i++) {
    await page.keyboard.press("Tab");
    const stop = await page.evaluate((container) => {
      const e = document.activeElement;
      if (!(e instanceof HTMLElement)) return null;
      const r = e.getBoundingClientRect();
      const inViewport = r.width > 2 && r.height > 2 && r.right > 0 && r.left < innerWidth && r.bottom > 0 && r.top < innerHeight;
      const covered = inViewport && !document.elementsFromPoint(Math.min(innerWidth - 1, Math.max(0, r.x + r.width / 2)), Math.min(innerHeight - 1, Math.max(0, r.y + r.height / 2)))
        .slice(0, 1).some((top) => e.contains(top) || top.contains(e));
      return {
        tag: e.localName, type: e.getAttribute("type"), id: e.id || null, text: (e.getAttribute("aria-label") || e.getAttribute("placeholder") || e.innerText || "").trim().slice(0, 130),
        title: e.getAttribute("title"), href: e.getAttribute("href"), rect: { x:r.x,y:r.y,w:r.width,h:r.height }, inViewport, covered,
        outline: getComputedStyle(e).outline, shadow: getComputedStyle(e).boxShadow,
        url: location.href, document: performance.timeOrigin, ...(container ? { inside: Boolean(e.closest(container)) } : {}),
      };
    }, container);
    steps.push(stop);
    if (stopAtExit && entered && !stop?.inside) break;
    entered ||= stop?.inside === true;
  }
  return steps;
}

/** Press outside a navigation panel and move away before releasing without using another control. */
async function pressOutsidePanel(page: Page, panel: Locator) {
  if (!await panel.isVisible()) return null;
  const place = await panel.evaluate((element) => {
    const region = element.closest("nav,[role=navigation]");
    if (!region) return null;
    const clickable = 'a[href],button,label,input,select,textarea,[role="link"],[role="button"],[onclick]';
    const text = [...document.querySelectorAll<HTMLElement>("p,h1,h2,h3,legend,small,span")];
    for (const candidate of text) {
      if (region.contains(candidate) || !candidate.innerText.trim() || !candidate.checkVisibility({ visibilityProperty: true })) continue;
      const { left, top, right, bottom } = candidate.getBoundingClientRect();
      if (right < 5 || left > innerWidth - 5 || bottom < 5 || top > innerHeight - 5) continue;
      const x = (Math.max(4, left) + Math.min(innerWidth - 4, right)) / 2;
      const y = (Math.max(4, top) + Math.min(innerHeight - 4, bottom)) / 2;
      const painted = document.elementFromPoint(x, y);
      if (candidate.contains(painted) && !painted?.closest(clickable)) return { x, y, text: candidate.innerText.trim().slice(0, 100) };
    }
    for (const y of [innerHeight / 3, innerHeight / 2, innerHeight * 2 / 3]) {
      for (const x of [8, innerWidth - 8]) {
        const painted = document.elementFromPoint(x, y);
        if (painted && !region.contains(painted) && !painted.closest(clickable) && /^(body|main|section|div)$/.test(painted.localName)) return { x, y, text: null };
      }
    }
    return null;
  }, undefined, { timeout: 850 });
  if (!place) return null;
  const address = page.url();
  await page.mouse.move(place.x, place.y);
  const before = await panel.isVisible();
  await page.mouse.down();
  let pressed;
  try {
    await page.waitForTimeout(140);
    pressed = await panel.isVisible();
    await page.mouse.move(Math.max(1, place.x - 70), Math.min((page.viewportSize()?.height ?? 800) - 2, place.y + 35));
  } finally {
    await page.mouse.up();
  }
  await page.waitForTimeout(140);
  return { text: place.text, before, pressed, released: await panel.isVisible(), sameAddress: page.url() === address };
}

/** Probe menus that appear inside a narrow navigation disclosure, with the parent still open. */
async function nestedNavigationMenus(page: Page, parent: NonNullable<Awaited<ReturnType<typeof measureAction>>>) {
  const { action, after, activation, tabs } = parent;
  if (activation !== "keyboard" || !after.panel?.shown || !after.panel.id) return [];
  const panelSelector = `[id=${JSON.stringify(after.panel.id)}]`;
  const panel = page.locator(panelSelector);
  if (!await panel.isVisible() || !await panel.evaluate((node) => Boolean(node.closest("nav,[role=navigation]")), undefined, { timeout: 500 })) return [];
  const url = page.url();
  const reading = [];
  for (const item of (await actions(page, panelSelector)).filter(({ type }) => type === "toggle").slice(0, 3)) {
    const trigger = page.locator(item.path).first();
    const id = await trigger.getAttribute("id");
    if (!id || !tabs.some((stop) => stop?.id === id)) continue;
    const controlled = await trigger.getAttribute("aria-controls");
    const container = controlled ? `[id=${JSON.stringify(controlled)}]` : `[aria-labelledby~=${JSON.stringify(id)}]`;
    const menu = panel.locator(container);
    if (await menu.count() !== 1 || await menu.isVisible()) continue;
    await trigger.press("Enter", { timeout: 850 });
    if (page.url() !== url || !await menu.waitFor({ timeout: 800, state: "visible" }).then(() => true, () => false)) continue;
    const expanded = await trigger.getAttribute("aria-expanded");
    const accessibility = (await menu.ariaSnapshot({ timeout: 850 }).catch(() => "")).slice(0, 1_300);
    const links = await menu.locator("a[href]:visible").evaluateAll((elements) => elements.slice(0, 20).map((element) => {
      const { width, height } = element.getBoundingClientRect();
      return { text: (element as HTMLAnchorElement).innerText.trim().slice(0, 100), href: element.getAttribute("href"), width, height };
    }));
    const pointerTargets = await targetsInContainer(page, `${panelSelector} ${container}`).catch(() => null);
    const inlinePointerHandlers = await menu.evaluate((node) => [node, ...node.querySelectorAll("[onmousedown],[onpointerdown],[ontouchstart]")]
      .filter((element) => element.matches("[onmousedown],[onpointerdown],[ontouchstart]")).slice(0, 10).map((element) => element.outerHTML.slice(0, 300)));
    const layoutWithMenu = (page.viewportSize()?.width ?? 1280) <= 320 ? await layout(page).catch(() => null) : null;
    const outsidePress = await pressOutsidePanel(page, menu).catch(() => null);
    if (outsidePress?.before && !outsidePress.released && outsidePress.sameAddress) await trigger.press("Enter", { timeout: 850 }).catch(() => undefined);
    const windowsBefore = page.context().pages().length;
    const documentAtStart = await page.evaluate(() => performance.timeOrigin);
    const route = await keyboard(page, Math.min(20, links.length + 2));
    const changedAddress = page.url() !== url;
    const windowsAfter = page.context().pages().length;
    reading.push({ width: page.viewportSize()?.width, openedFrom: action.label, label: item.label, menu: container, expanded, accessibility, links, route, pointerTargets, inlinePointerHandlers, layoutWithMenu,
      windowsBefore, windowsAfter, changedAddress, sameDocument: route.every((stop) => !stop || stop.document === documentAtStart), outsidePress });
    if (page.url() !== url) break;
    if (await menu.isVisible()) await trigger.press("Escape", { timeout: 850 }).catch(() => undefined);
  }
  return reading;
}

async function filterKeyboardRoute(page: Page, trigger: Locator, panelId: string, limit = 19) {
  const startingUrl = page.url();
  const state = () => page.evaluate((panelId) => {
    const active = document.activeElement;
    const panel = document.getElementById(panelId);
    if (!(active instanceof HTMLElement) || !panel) return null;
    const labels = active instanceof HTMLInputElement ? [...(active.labels ?? [])].map((label) => label.innerText).join(" ") : "";
    const choiceIndex = active.matches("input[type=checkbox],input[type=radio]")
      ? [...panel.querySelectorAll("input[type=checkbox],input[type=radio]")].indexOf(active) : -1;
    return { inside: panel.contains(active), id: active.id || null, tag: active.localName,
      label: (active.getAttribute("aria-label") || labels || active.innerText || active.getAttribute("placeholder") || "").trim().replace(/\s+/g, " ").slice(0, 130),
      panelVisible: panel.checkVisibility(), document: performance.timeOrigin, choiceIndex };
  }, panelId);
  const original = await state();
  const windowsBefore = page.context().pages().length;
  await trigger.focus({ timeout: 800 });
  const forward = [];
  let firstInsideAt = -1;
  for (let index = 0; index < limit && page.url() === startingUrl; index++) {
    await page.keyboard.press("Tab");
    const next = await state();
    forward.push(next);
    if (!next || next.document !== original?.document || !next.panelVisible || !next.inside && firstInsideAt >= 0) break;
    if (next.inside && firstInsideAt < 0) firstInsideAt = index;
    if (firstInsideAt < 0 && index === 3) break;
  }
  const backward = [];
  if (firstInsideAt >= 0 && page.url() === startingUrl && forward.at(-1)?.panelVisible) {
    await trigger.focus({ timeout: 800 });
    for (let index = 0; index <= firstInsideAt; index++) await page.keyboard.press("Tab");
    const focused = await state();
    if (focused?.inside) {
      await page.keyboard.press("Shift+Tab");
      backward.push(await state());
    }
  }
  return { forward, backward, firstInsideAt, changedUrl: page.url() !== startingUrl, windowsBefore, windowsAfter: page.context().pages().length };
}

async function expandedFilterChoices(page: Page, trigger: Locator, panel: Locator, panelId: string) {
  const more = panel.getByRole("button", { name: /^(?:meer|more)(?:\s*\(|\s|$)/i }).first();
  const less = panel.getByRole("button", { name: /^(?:minder|less)(?:\s*\(|\s|$)/i }).first();
  if (!await more.isVisible()) return null;
  const reading = () => panel.evaluate((element) => {
    const shown = (label: HTMLLabelElement) => {
      if (!label.getClientRects().length || !label.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
      for (let ancestor: Element | null = label; ancestor && ancestor !== element; ancestor = ancestor.parentElement) {
        const style = getComputedStyle(ancestor);
        if (style.clipPath === "inset(50%)" || /^(?:absolute|fixed)$/.test(style.position) && style.clip === "rect(0px, 0px, 0px, 0px)") return false;
      }
      return true;
    };
    const choices = [...element.querySelectorAll<HTMLInputElement>("input[type=checkbox],input[type=radio]")].flatMap((input, index) => {
      const element = [...(input.labels ?? [])].find(shown);
      if (!element) return [];
      const { x, y } = element.getBoundingClientRect();
      const label = element.innerText.trim().replace(/\s+/g, " ").slice(0, 150);
      const identity = input.id || JSON.stringify([input.type, input.name, input.value, label]);
      return [{ id: input.id, identity, index, label, x, y, tabIndex: input.tabIndex, disabled: input.disabled }];
    });
    const visualOrder = choices.toSorted((a, b) => a.y - b.y || a.x - b.x).map(({ index }) => index);
    return { choices, visualOrder };
  });
  const buttonState = async (control: Locator) => {
    if (!await control.count()) return null;
    const reading = await control.evaluate((element) => {
      const style = getComputedStyle(element);
      const bounds = element.getBoundingClientRect();
      return { label: (element as HTMLElement).innerText.trim().slice(0, 130),
        expanded: element.getAttribute("aria-expanded"), controls: element.getAttribute("aria-controls"), focused: document.activeElement === element,
        clipped: style.clipPath === "inset(50%)" || style.clip === "rect(0px, 0px, 0px, 0px)",
        inViewport: bounds.width > 1 && bounds.height > 1 && bounds.right > 0 && bounds.bottom > 0 && bounds.left < innerWidth && bounds.top < innerHeight };
    }, undefined, { timeout: 500 }).catch(() => null);
    if (!reading) return null;
    return { ...reading, accessibility: (await control.ariaSnapshot({ timeout: 500 }).catch(() => "")).slice(0, 240) };
  };
  const buttons = async () => ({ more: await buttonState(more), less: await buttonState(less) });
  const before = await reading();
  const initially = await buttons();
  const label = initially.more?.label || (await more.innerText()).trim();
  const url = page.url();
  let shortListTab = null;
  if (initially.less?.clipped) {
    await more.focus({ timeout: 650 });
    await page.keyboard.press("Tab");
    if (page.url() !== url || !await panel.isVisible()) return null;
    const reached = await buttons();
    shortListTab = reached.less?.focused ? { less: reached.less, choiceCount: (await reading()).choices.length } : null;
  }
  await more.press("Enter", { timeout: 850 });
  if (page.url() !== url || !await panel.isVisible()) return null;
  let collapsedWithSpace = false;
  try {
    const opened = await reading();
    const previous = new Set(before.choices.map(({ identity }) => identity));
    const extra = opened.choices.filter(({ identity }) => !previous.has(identity));
    if (!extra.length) return null;
    const accessibility = await panel.ariaSnapshot({ timeout: 1_500 }).catch(() => "");
    const pointerTargets = await targetsInContainer(page, `[id=${JSON.stringify(panelId)}]`).catch(() => null);
    const expanded = await buttons();
    const nextAfterExpansion = expanded.more?.focused || expanded.less?.focused ? await keyboard(page, 2) : [];
    const declaredNames = [...accessibility.matchAll(/^\s*-\s+(?:checkbox|radio)\s+("(?:[^"\\]|\\.)*")/gm)].flatMap((match) => {
      try { return [String(JSON.parse(match[1]!)).replace(/\s+/g, " ").trim().slice(0, 150)]; } catch { return []; }
    });
    const route = await filterKeyboardRoute(page, trigger, panelId, Math.min(196, opened.choices.length + 10));
    const visited = new Set(route.forward.flatMap((step) => step?.inside && step.choiceIndex >= 0 ? [step.choiceIndex] : []));
    const unvisited = extra.filter(({ index, disabled }) => !disabled && !visited.has(index));
    const last = route.forward.at(-1);
    const keys = !route.changedUrl ? await filterSingleKeys(page, trigger).catch(() => null) : null;
    let collapsed;
    if (page.url() === url && await less.isVisible()) {
      collapsedWithSpace = await less.press("Space", { timeout: 850 }).then(() => true, () => false);
      if (collapsedWithSpace && page.url() === url && await panel.isVisible()) {
        const closed = await reading();
        const afterSpace = await buttons();
        const next = await keyboard(page, 1);
        await page.keyboard.press("Shift+Tab");
        collapsed = { choiceCount: closed.choices.length, afterSpace, next, afterShiftTab: await buttons() };
      }
    }
    return {
      openedWith: label, countBefore: before.choices.length, countAfter: opened.choices.length,
      disclosure: { initially, shortListTab, expanded, nextAfterExpansion, collapsed },
      choices: opened.choices.slice(0, 40).map(({ identity: _identity, ...choice }) => choice),
      sameVisualAndDomOrder: opened.choices.every(({ index }, position) => index === opened.visualOrder[position]),
      measuredAccessibleNames: declaredNames.length,
      sameAccessibleAndDomOrder: declaredNames.length === opened.choices.length && declaredNames.every((name, index) => name === opened.choices[index]?.label),
      visualOrder: opened.visualOrder.slice(0, 40), accessibility: accessibility.slice(0, 6_000), pointerTargets,
      reached: extra.filter(({ index }) => visited.has(index)).map(({ id, label }) => ({ id, label })),
      unvisited: unvisited.map(({ id, label, tabIndex }) => ({ id, label, tabIndex })),
      leftPanel: last?.inside === false && last.panelVisible, changedUrl: route.changedUrl, windowsBefore: route.windowsBefore, windowsAfter: route.windowsAfter, keys,
    };
  } finally {
    if (!collapsedWithSpace && page.url() === url && await less.isVisible()) await less.press("Enter", { timeout: 850 }).catch(() => undefined);
  }
}

async function filterSingleKeys(page: Page, trigger: Locator) {
  if (page.viewportSize()?.width !== 1280) return null;
  await trigger.focus({ timeout: 800 });
  const reaction = await firstKeyReaction(page, KEYS);
  return { keysPressed: reaction ? reaction.index + 1 : KEYS.length, reaction };
}

/** Use the sweep's hover and focus probe on distinct controls in an opened panel. */
async function openedPanelHover(page: Page, container: Locator, proof: { run: string; page: string }, maximum = 6) {
  type Candidate = Described & { kind?: string; title?: string | null; describedBy?: string | null };
  const [controls, hints] = await Promise.all([call<Candidate[]>(page, "hoverTargets"), call<Candidate[]>(page, "hoverHints")]);
  const targets = [...hints, ...controls];
  const surfaces = await container.evaluate((area, paths) => {
    const { resolve, describe } = (window as unknown as { __loep: { resolve: (path: string[]) => HTMLElement | null; describe: (element: Element) => { path: string[] } } }).__loep;
    const painted = (element: Element) => {
      const { width, height } = element.getBoundingClientRect();
      if (width < 2 || height < 2 || !element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
      for (let node: Element | null = element; node && node !== area; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.clipPath === "inset(50%)" || style.clip === "rect(0px, 0px, 0px, 0px)") return false;
      }
      return true;
    };
    return paths.map((path) => {
      const control = resolve(path);
      if (!control || !area.contains(control)) return null;
      if (painted(control)) return { path, label: null };
      const label = control instanceof HTMLInputElement ? [...(control.labels ?? [])].find(painted) : undefined;
      return label ? { path: describe(label).path, label: label.innerText.trim().slice(0, 130) } : null;
    });
  }, targets.map(({ path }) => path), { timeout: 850 });
  const distinct = new Map<string, { target: Candidate; surface: NonNullable<(typeof surfaces)[number]> }>();
  for (const [index, target] of targets.entries()) {
    const surface = surfaces[index];
    if (!surface) continue;
    const kind = target.kind || JSON.stringify([target.tag, target.region, target.title, target.describedBy]);
    if (!distinct.has(kind)) distinct.set(kind, { target, surface });
  }
  const tested = [];
  for (const { target, surface } of [...distinct.values()].slice(0, maximum)) {
    if (!await container.isVisible()) break;
    const reached = { hover: false, focus: false };
    const key = sha256(JSON.stringify([page.viewportSize(), target.path])).slice(0, 12);
    const content = await probeHoverTarget(page, target, {
      label: proof.page, outDir: proof.run, reached, pointerPath: surface.path,
      screenshot: (action) => join("interaction-evidence", `${proof.page}-panel-${key}-${action}.png`),
    });
    tested.push({ text: target.text || surface.label, path: target.path, pointerPath: surface.path, reached, content });
  }
  return { kinds: distinct.size, tested, panelStillOpen: await container.isVisible() };
}

/** Record motion and pointer behavior advertised by the visible elements of an opened panel. */
export function openedPanelActivity(container: Locator) {
  return container.evaluate((area) => {
    const { hearsDown } = (window as unknown as { __loep: { hearsDown: (element: Element) => boolean } }).__loep;
    const visible = [area, ...area.querySelectorAll("*")].filter((element) => element.checkVisibility({ opacityProperty: true, visibilityProperty: true }));
    const attributes = ["onmousedown", "onpointerdown", "ontouchstart", "ontouchmove", "onpointermove", "onmousemove", "ongesturestart", "ongesturechange", "ondragstart", "ondragover", "ondrop"];
    const controls = visible.filter((element) => element.matches('button,a[href],label,input,select,textarea,[role=button],[role=checkbox],[role=slider]'));
    const running = area.getAnimations({ subtree: true }).filter(({ playState }) => playState === "running");
    return { atMs: Math.round(performance.now()), examined: visible.length, controls: controls.length,
      controlsWithPressListeners: controls.filter((element) => hearsDown(element)).length,
      inlineHandlers: Object.fromEntries(attributes.map((attribute) => [attribute, visible.filter((element) => element.hasAttribute(attribute)).length])),
      keyboardAttributes: Object.fromEntries(["aria-keyshortcuts", "onkeydown", "onkeyup", "onkeypress"].map((attribute) =>
        [attribute, visible.filter((element) => element.hasAttribute(attribute)).length])),
      draggable: visible.filter((element) => element.matches('[draggable=true],[aria-grabbed=true],[role=slider]')).length,
      runningAnimations: running.length, media: visible.filter((element) => element.matches('audio,video,img[src$=".gif" i],marquee')).length };
  }, undefined, { timeout: 850 });
}

/** Collect all distinct filter field names without spending a full interaction trial on each. */
async function filterFieldNames(page: Page, schemes: readonly ("light" | "dark")[] = ["light", "dark"], limit = 12, proof?: { run: string; page: string }) {
  const candidates = await page.locator("button[aria-controls]:visible").evaluateAll((buttons, maximum) => buttons.flatMap((button) => {
    const id = button.getAttribute("aria-controls");
    const panel = id ? document.getElementById(id) : null;
    if (!panel?.querySelector("input[type=checkbox],input[type=radio]") || !button.id
        || button instanceof HTMLButtonElement && button.type === "submit" && !!button.form) return [];
    return [{ id: button.id, panel: id!, label: (button as HTMLElement).innerText.trim() }];
  }).slice(0, maximum), limit);
  if (!candidates.length) return [];
  const result = [];
  let proofTaken = false;
  try {
    for (const scheme of schemes) {
      await page.emulateMedia({ colorScheme: scheme });
      for (const { id, panel, label } of candidates) {
        const trigger = page.locator(`[id=${JSON.stringify(id)}]`).first();
        const container = page.locator(`[id=${JSON.stringify(panel)}]`);
        const field = container.locator("input[type=search],input[placeholder]").first();
        const url = page.url();
        const opened = !await container.isVisible();
        if (opened) await trigger.press("Enter", { timeout: 1_000 }).catch(() => undefined);
        if (page.url() !== url) return result;
        if (await container.waitFor({ state: "visible", timeout: 450 }).then(() => true).catch(() => false)) {
          if (opened) await page.evaluate(() => new Promise<void>((ready) => requestAnimationFrame(() => requestAnimationFrame(() => ready()))));
          const activityAtOpen = scheme === "light" ? await openedPanelActivity(container).catch(() => null) : null;
          const searchVisible = await field.isVisible();
          const text = searchVisible ? await field.evaluate((el: HTMLInputElement) => {
            const style = getComputedStyle(el);
            const placeholder = getComputedStyle(el, "::placeholder");
            const canvas = document.createElement("canvas").getContext("2d");
            let fit = null;
            if (canvas && !el.value && el.placeholder && document.fonts.status === "loaded" && placeholder.visibility === "visible" && placeholder.opacity !== "0") {
              canvas.font = `${placeholder.fontStyle} ${placeholder.fontWeight} ${placeholder.fontSize} ${placeholder.fontFamily}`;
              const horizontalPadding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
              const available = Math.max(0, el.clientWidth - horizontalPadding - (parseFloat(style.textIndent) || 0));
              const size = (text: string) => canvas.measureText(text).width + (parseFloat(placeholder.letterSpacing) || 0) * [...text].length;
              const letters = [...el.placeholder];
              const firstClipped = letters.findIndex((_, index) => size(letters.slice(0, index + 1).join("")) > available);
              fit = { available: Math.round(available * 10) / 10, needed: Math.round(size(el.placeholder) * 10) / 10, fullyWithin: letters.slice(0, firstClipped < 0 ? letters.length : firstClipped).join("") };
            }
            return { placeholder: el.placeholder, fit, explicitName: el.getAttribute("aria-label"), labels: [...(el.labels ?? [])].map((label) => label.innerText.trim()), path: el.id || el.className };
          }) : null;
          const initialDisclosure = text?.fit ? await container.getByRole("button", { name: /^(?:meer|more)(?:\s*\(|\s|$)/i })
            .evaluateAll(([element]) => element ? { label: (element as HTMLElement).innerText.trim(), expanded: element.getAttribute("aria-expanded"),
              visible: element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && element.getBoundingClientRect().width > 1 } : null).catch(() => null) : null;
          const graphics = await container.evaluate((area) => {
            const visible = (el: Element) => el.getClientRects().length > 0 && el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
            const pictures = [...area.querySelectorAll("img,svg,object,canvas,video,input[type=image]")].filter(visible);
            const elements = [area, ...area.querySelectorAll("*")].filter(visible);
            const backgrounds = new Map<string, { occurrences: number; place: string }>();
            for (const element of elements) {
              for (const pseudo of [null, "::before", "::after"]) {
                const style = getComputedStyle(element, pseudo);
                const background = style.backgroundImage;
                if (background === "none" || style.visibility === "hidden" || Number(style.opacity) === 0 ||
                  pseudo && ["none", "normal"].includes(style.content)) continue;
                const previous = backgrounds.get(background);
                if (previous) previous.occurrences++;
                else backgrounds.set(background, { occurrences: 1, place: `${element.localName}${element.id ? `#${element.id}` : ""}${pseudo ?? ""}` });
              }
            }
            const images = pictures.slice(0, 20).map((element) => ({
              tag: element.localName, src: element.getAttribute("src") ?? element.getAttribute("data"), alt: element.getAttribute("alt"),
              labels: [...element.querySelectorAll("text,tspan")].map((text) => text.textContent?.trim().slice(0, 120)).slice(0, 5),
            }));
            return { elementsMeasured: elements.length, imageCount: pictures.length, images, backgroundKinds: backgrounds.size,
              backgrounds: [...backgrounds.entries()].slice(0, 10).map(([image, item]) => ({ ...item, image: image.slice(0, 500) })) };
          }).catch(() => null);
          const fieldPurposes = scheme === "light" ? await container.locator("input,select,textarea,[role=textbox],[role=combobox],[contenteditable=true]").evaluateAll((fields) => {
            const groups = new Map<string, { type: string; name: string | null; autocomplete: string | null; count: number; examples: string[] }>();
            for (const field of fields) {
              if (!field.checkVisibility({ visibilityProperty: true }) || field.matches(":disabled,[aria-disabled=true],input[type=hidden],input[type=submit],input[type=reset],input[type=button],input[type=image]")) continue;
              const type = field instanceof HTMLInputElement ? field.type : field.getAttribute("role") ?? field.localName;
              const name = field.getAttribute("name");
              const autocomplete = field.getAttribute("autocomplete");
              const label = (field.getAttribute("aria-label") || (field instanceof HTMLInputElement || field instanceof HTMLSelectElement || field instanceof HTMLTextAreaElement
                ? [...(field.labels ?? [])].map((element) => element.innerText).join(" ") : "") || field.getAttribute("placeholder") || "").trim().slice(0, 100);
              const key = JSON.stringify([type, name, autocomplete, /^(checkbox|radio)$/.test(type) ? "" : label]);
              const group = groups.get(key) ?? { type, name, autocomplete, count: 0, examples: [] };
              group.count++;
              if (label && group.examples.length < 4 && !group.examples.includes(label)) group.examples.push(label);
              groups.set(key, group);
            }
            return { count: [...groups.values()].reduce((total, { count }) => total + count, 0), groups: [...groups.values()].slice(0, 24) };
          }).catch(() => null) : null;
          let screenshot;
          if (proof && !proofTaken && searchVisible && (page.viewportSize()?.width ?? 1280) <= 320) {
            const originalScroll = await page.evaluate(() => [scrollX, scrollY] as const);
            let bytes;
            try {
              await field.scrollIntoViewIfNeeded({ timeout: 800 });
              bytes = await page.screenshot({ animations: "disabled", timeout: 1_500 });
            } catch { /* The numerical and semantic field readings remain available. */ }
            finally {
              await page.evaluate(([left, top]) => scrollTo({ left, top, behavior: "instant" }), originalScroll).catch(() => undefined);
            }
            if (bytes) {
              const path = join("interaction-evidence", `${proof.page}-portrait-filter.png`);
              await writeFileAtomic(join(proof.run, path), bytes);
              screenshot = { path, sha256: sha256(bytes) };
              proofTaken = true;
            }
          }
          const keyboardRoute = scheme === "light" ? await filterKeyboardRoute(page, trigger, panel).catch(() => null) : null;
          const pointerTargets = scheme === "light" ? await targetsInContainer(page, `[id=${JSON.stringify(panel)}]`).catch(() => null) : null;
          const expandedChoices = scheme === "light"
            ? await expandedFilterChoices(page, trigger, container, panel).catch(() => null) : null;
          const singleKeys = scheme === "light" && page.url() === url ? expandedChoices?.keys ?? await filterSingleKeys(page, trigger).catch(() => null) : null;
          const hover = scheme === "light" && proof && page.url() === url ? await openedPanelHover(page, container, proof).catch(() => null) : null;
          const filtered = scheme === "light" && searchVisible && !new URL(url).search && page.url() === url
            ? await filteredChoices(page, container, field, true).catch(() => null) : null;
          const activityAfter = activityAtOpen && page.url() === url && await container.isVisible() ? await openedPanelActivity(container).catch(() => null) : null;
          result.push({ scheme, viewport: page.viewportSize(), width: page.viewportSize()?.width, label, panel, ...text, initialDisclosure, graphics, fieldPurposes, openedFromHidden: opened, screenshot, keyboardRoute, pointerTargets, expandedChoices, singleKeys, hover,
            ...(activityAtOpen ? { activity: { atOpen: activityAtOpen, afterInteraction: activityAfter } } : {}), ...(filtered ? { filtered } : {}),
            searchVisible, accessibility: searchVisible && page.url() === url ? await field.ariaSnapshot({ timeout: 1_000 }).catch(() => "") : "" });
        }
        if (page.url() !== url) return result;
        if (opened && page.url() === url && await container.isVisible()) await trigger.press("Enter", { timeout: 1_000 }).catch(() => undefined);
      }
    }
  } finally {
    await page.emulateMedia({ colorScheme: "light" });
  }
  return result;
}

async function filteredChoices(page: Page, panel: Locator, field: Locator, traceExit = false) {
  const read = async () => {
    const choices = await panel.locator("input[type=checkbox],input[type=radio]").evaluateAll((inputs) => {
      const paintedLabel = (label: HTMLLabelElement) => {
        const { width, height } = label.getBoundingClientRect();
        if (width <= 2 || height <= 2 || !label.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
        // A visually hidden wrapper can clip a label that still has its ordinary box and accessible name.
        for (let element: Element | null = label; element && element !== document.body; element = element.parentElement) {
          const style = getComputedStyle(element);
          if (style.clip === "rect(0px, 0px, 0px, 0px)" || style.clipPath === "inset(50%)") return false;
          if (style.overflowX === "hidden" && style.overflowY === "hidden" && element.clientWidth <= 1 && element.clientHeight <= 1) return false;
        }
        return true;
      };
      return (inputs as HTMLInputElement[]).map((input) => {
        const labels = [...(input.labels ?? [])];
        return { id: input.id, label: labels.map((label) => label.innerText.trim()).join(" ").slice(0, 190), visible: labels.some(paintedLabel) };
      });
    });
    return {
      visible: choices.filter(({ visible }) => visible).map(({ id }) => id),
      hiddenChoices: choices.filter(({ visible, label }) => !visible && label).slice(0, 12).map(({ id, label }) => ({ id, label })),
      accessibility: (await panel.ariaSnapshot({ timeout: 1_000 })).slice(0, 5_000),
    };
  };
  const before = await read();
  if (before.visible.length < 2) return null;
  const original = await field.inputValue({ timeout: 1_000 });
  const cuesBefore = await searchFieldCues(field).catch(() => null);
  try {
    await field.fill("", { timeout: 1_000 });
    await field.pressSequentially(SEARCH_NONE, { timeout: 1_000 });
    await page.waitForTimeout(260);
    const after = await read();
    const cuesAfter = await searchFieldCues(field).catch(() => null);
    const exits = [];
    const address = page.url();
    if (traceExit) for (const key of ["Tab", "Shift+Tab"] as const) {
      if (page.url() !== address || !await panel.isVisible()) break;
      await field.focus({ timeout: 850 });
      const receivedInput = await field.evaluate((element) => element === document.activeElement && (element as HTMLInputElement).value.length > 0);
      if (!receivedInput) continue;
      const windows = page.context().pages().length;
      await page.keyboard.press(key);
      const focus = await panel.evaluate((element) => {
        const target = document.activeElement;
        return { id: target?.id || null, tag: target?.localName ?? null, inside: !!target && element.contains(target), panelVisible: element.checkVisibility() };
      }, undefined, { timeout: 650 }).catch(() => null);
      exits.push({ key, receivedInput, focus, sameAddress: page.url() === address, noNewWindow: page.context().pages().length === windows });
    }
    return { before, after, term: SEARCH_NONE, cuesBefore, cuesAfter, ...(exits.length ? { exits } : {}) };
  } finally {
    await field.fill(original, { timeout: 1_000 }).catch(() => undefined);
  }
}

function visibleLabel(e: Locator) {
  return e.evaluate((node) => ((node as HTMLElement).innerText || node.getAttribute("aria-label") || "").trim().slice(0, 150));
}

function toggleFocus(target: Locator) {
  return target.evaluate((element) => {
    if (document.activeElement !== element) return null;
    const { left, top, right, bottom, width, height } = element.getBoundingClientRect();
    const inViewport = width > 2 && height > 2 && right > 0 && bottom > 0 && left < innerWidth && top < innerHeight;
    return { inViewport, rect: { left, top, right, bottom }, viewport: { width: innerWidth, height: innerHeight }, scrollY };
  }, undefined, { timeout: 650 }).catch(() => null);
}

async function panelKeyboardExit(page: Page, id: string, opener: Locator) {
  const panel = page.locator(`[id=${JSON.stringify(id)}]`);
  const field = panel.locator("input[type=text]:visible:enabled,input:not([type]):visible:enabled,textarea:visible:enabled").first();
  if (!await field.count()) return null;
  const identity = await field.evaluate((element: HTMLInputElement | HTMLTextAreaElement) => ({
    id: element.id, label: element.getAttribute("aria-label"), name: element.getAttribute("name"),
    visibleLabels: [...(element.labels ?? [])].map((label) => label.innerText.trim()).filter(Boolean),
  }), undefined, { timeout: 850 });
  const fieldAccessibility = (await field.ariaSnapshot({ timeout: 600 }).catch(() => "")).slice(0, 350) || null;
  const active = () => field.evaluate((element) => document.activeElement === element, undefined, { timeout: 850 });
  const press = async (key: string) => {
    await field.focus({ timeout: 850 });
    if (!await active()) return null;
    await page.keyboard.press(key);
    return active().catch(() => false);
  };
  const start = page.url();
  const tabStayed = await press("Tab");
  if (page.url() !== start) return { panel: id, field: { ...identity, accessibility: fieldAccessibility }, before: start, after: page.url(), tabStayed, shiftTabStayed: null, escapeStayed: null, escapeClosedPanel: null };
  const shiftTabStayed = await press("Shift+Tab");
  const escapeStayed = page.url() === start ? await press("Escape") : null;
  const escapeClosedPanel = escapeStayed === null ? null : !await panel.isVisible();
  if (escapeClosedPanel && page.url() === start) await opener.press("Enter", { timeout: 850 }).catch(() => undefined);
  let pointerClose;
  if (tabStayed && shiftTabStayed && escapeClosedPanel === false && page.url() === start) {
    const candidates = panel.locator('[class*="close" i]:visible,[class*="sluit" i]:visible');
    const indexes = await candidates.evaluateAll((elements) => elements.flatMap((element, index) => {
      if (!(element instanceof HTMLElement) || element.tabIndex >= 0 || element.closest("form,a[href]")) return [];
      const label = (element.getAttribute("aria-label") || element.innerText).trim();
      return /^(?:×|✕|✖|x|(?:(?:paneel|chat|venster)\s+)?sluiten|close(?:\s+(?:panel|chat|dialog))?)$/i.test(label) ? [index] : [];
    }));
    if (indexes.length === 1) {
      const close = candidates.nth(indexes[0]!);
      const control = await close.evaluate((element) => ({ markup: element.outerHTML.slice(0, 360), label: (element as HTMLElement).innerText.trim(), tabIndex: (element as HTMLElement).tabIndex }));
      const accessibility = (await close.ariaSnapshot({ timeout: 800 }).catch(() => "")).slice(0, 350);
      const clicked = await close.click({ timeout: 1_500 }).then(() => true, () => false);
      const closed = clicked && await panel.waitFor({ state: "hidden", timeout: 900 }).then(() => true, () => false);
      if (closed && page.url() === start) {
        pointerClose = { ...control, accessibility, closedByClick: true };
        await opener.press("Enter", { timeout: 850 }).catch(() => undefined);
      }
    }
  }
  let keyboardClose;
  if (page.url() === start && await panel.isVisible()) {
    const candidate = panel.getByRole("button", { name: /^(?:×|✕|✖|sluiten|close|(?:venster|chat|paneel|gesprek) sluiten|(?:sluit|close) (?:het |de |the )?(?:venster|chat|paneel|gesprek|dialog|window|panel))$/i });
    if (await candidate.count() === 1 && await candidate.evaluate((element) => !(element instanceof HTMLButtonElement && element.form && element.type === "submit"))) {
      await field.focus({ timeout: 850 });
      const backwards = [];
      for (let index = 0; index < 8; index++) {
        await page.keyboard.press("Shift+Tab");
        if (page.url() !== start) break;
        const stop = await panel.evaluate((element) => {
          const active = document.activeElement as HTMLElement | null;
          return active ? { id: active.id || null, text: (active.getAttribute("aria-label") || active.innerText).trim().slice(0, 100), inside: element.contains(active) } : null;
        }, undefined, { timeout: 850 }).catch(() => null);
        backwards.push(stop);
        if (!stop?.inside) break;
        if (!await candidate.evaluate((element) => element === document.activeElement, undefined, { timeout: 850 }).catch(() => false)) continue;
        await page.keyboard.press("Enter");
        const closed = await panel.waitFor({ state: "hidden", timeout: 500 }).then(() => page.url() === start, () => false);
        const returnedToOpener = closed && await opener.evaluate((element) => element === document.activeElement, undefined, { timeout: 850 }).catch(() => false);
        keyboardClose = { backwards, enterClosedPanel: closed, returnedToOpener };
        if (closed && page.url() === start) await opener.press("Enter", { timeout: 850 }).catch(() => undefined);
        break;
      }
      keyboardClose ??= { backwards, enterClosedPanel: null, returnedToOpener: null };
    }
  }
  return { panel: id, field: { ...identity, accessibility: fieldAccessibility }, before: start, after: page.url(), tabStayed, shiftTabStayed, escapeStayed, escapeClosedPanel, pointerClose, keyboardClose };
}

async function measureAction(page: Page, item: Action, describePanel = false) {
  const url = page.url();
  const target = page.locator(item.path).first();
  const visible = await target.isVisible();
  if (!visible && (item.type !== "choice" || !await target.evaluate((node) =>
    node instanceof HTMLInputElement && !!node.labels?.length && [...node.labels].some((label) => {
      const box = label.getBoundingClientRect();
      return box.width > 2 && box.height > 2 && label.checkVisibility({ visibilityProperty: true });
    })))) return null;
  const currentLabel = await visibleLabel(target);
  if (item.type === "toggle" && /^(?:minder|less)/i.test(currentLabel) && /^(?:meer|more)/i.test(item.label)) return null;
  const narrow = (page.viewportSize()?.width ?? 1280) <= 320;
  const beforeLayout = narrow ? await layout(page) : null;
  const measureTargets = item.type === "toggle" || item.type === "tab";
  const beforeTargets = measureTargets ? await collidingTargets(page).catch(() => null) : null;
  const before = await inspect(page, item.scope, item.path);
  const role = await target.ariaSnapshot({ timeout: 850 }).catch(() => "");
  const href = item.type === "help" ? await target.getAttribute("href") : null;
  const copied = item.type === "copy" ? await page.evaluateHandle(() => {
    const result = { occurred: false };
    document.addEventListener("copy", () => { result.occurred = true; }, { once: true });
    return result;
  }) : null;
  const canFocus = await target.focus({ timeout: 1_100 }).then(() => target.evaluate((node) => document.activeElement === node), () => false);
  if (!canFocus && item.type !== "toggle" && item.type !== "tab") {
    await copied?.dispose();
    return null;
  }
  const focusedBefore = canFocus && item.type === "toggle" ? await toggleFocus(target) : null;
  if (!canFocus) await target.click({ timeout: 1_100 });
  else if (item.type === "choice" && await target.evaluate((e) => e instanceof HTMLSelectElement)) await page.keyboard.press("ArrowDown");
  else await page.keyboard.press(item.type === "choice" ? "Space" : "Enter");
  await page.waitForTimeout(item.type === "choice" ? 280 : 140);
  const focusedAfter = focusedBefore?.inViewport && page.url() === url ? await toggleFocus(target) : null;
  const focusMovedOffscreen = focusedAfter && !focusedAfter.inViewport
    ? { key: "Enter", before: focusedBefore, after: focusedAfter } : undefined;
  const after = await inspect(page, item.scope, item.path);
  const openedPanel = measureTargets && after.panel?.shown && after.panel.id && !before.panel?.shown
    ? page.locator(`[id=${JSON.stringify(after.panel.id)}]`)
    : item.type === "toggle" && after.trigger?.tag === "summary" && page.url() === url
      ? target.locator("xpath=parent::details[@open]") : null;
  const panelActivity = describePanel && openedPanel && await openedPanel.isVisible()
    ? await openedPanelActivity(openedPanel).catch(() => null) : null;
  const describedPanel = measureTargets && after.panel?.shown && after.panel.id ? page.locator(`[id=${JSON.stringify(after.panel.id)}]`) : openedPanel;
  const panelTree = describedPanel ? await describedPanel.ariaSnapshot({ timeout: 850 }).catch(() => "") : "";
  const panelAccessibility = panelTree.split("\n")[0] || null;
  const openedAccessibility = openedPanel && panelTree ? { tree: panelTree.slice(0, 3_500), truncated: panelTree.length > 3_500 } : null;
  const panelLinks = panelAccessibility && after.panel?.id ? await newWindowMarkers(page, `[id=${JSON.stringify(after.panel.id)}]`).catch(() => []) : [];
  const metadataLinks = item.type === "tab" && after.panel?.shown && after.panel.id
    ? await metadataLinkReadings(page, `[id=${JSON.stringify(after.panel.id)}]`).catch(() => []) : [];
  const openedTableOrder = after.panel?.shown && after.panel.id
    ? await tableReadingOrder(page, `[id=${JSON.stringify(after.panel.id)}]`).catch(() => []) : [];
  const panelColourStyles = after.panel?.shown && !before.panel?.shown && after.panel.id
    ? await inspectInlineLinkStyles(page, page.locator(`[id=${JSON.stringify(after.panel.id)}]`), false).then(({ coverage }) => coverage, () => null) : null;
  const openedNavigationHelp = item.type === "toggle" && before.trigger?.expanded !== "true" && after.trigger?.expanded === "true" && page.url() === url
    && await target.evaluate((element) => Boolean(element.closest("nav,[role=navigation]")), undefined, { timeout: 500 }).catch(() => false)
    ? await visibleHelpOrder(page).then(({ helpLinks }) => helpLinks.filter(({ group }) => group === item.label), () => []) : [];
  const afterLayout = narrow ? await layout(page) : null;
  const openedTabLayout = narrow && item.type === "tab" && after.panel?.shown && after.panel.id
    ? await layout(page, `[id=${JSON.stringify(after.panel.id)}]`).catch(() => null) : null;
  const afterTargets = measureTargets ? await collidingTargets(page).catch(() => null) : null;
  const unaltered = new Set((beforeTargets ?? []).map((row) => JSON.stringify(row)));
  const newTargetCollisions = beforeTargets && afterTargets ? afterTargets.filter((row) => !unaltered.has(JSON.stringify(row))).slice(0, 26) : [];
  const afterUrl = page.url();
  if (item.type === "help" && (!href || new URL(afterUrl).origin !== new URL(url).origin)) return null;
  const help = item.type === "help" ? await page.evaluate(() => {
    const text = (node: Element, maximum: number) => (node as HTMLElement).innerText.replace(/\s+/g, " ").trim().slice(0, maximum);
    const directions = [...document.querySelectorAll<HTMLElement>("li,p,td")].filter((node) =>
      /\b(?:left[- ]positioned|right[- ]positioned|uppermost|lowest|links van|rechts van|bovenste|onderste|to the (?:left|right))\b/i.test(node.innerText)).slice(0, 14);
    const lists = new Set(directions.flatMap((node) => {
      const list = node.closest("ol,ul");
      return list ? [list] : [];
    }));
    return {
      title: document.title, language: document.documentElement.lang,
      headingLinks: [...document.querySelectorAll<HTMLAnchorElement>("h1 a[href],h2 a[href],header a[href],[role=banner] a[href]")].filter((link) => link.getClientRects().length > 0).slice(0, 10)
        .map((link) => ({ text: link.innerText.trim(), href: link.getAttribute("href"), destination: link.href, markup: link.outerHTML.slice(0, 320) })),
      instructions: directions.map((node) => text(node, 480)),
      instructionContext: [...lists].slice(0, 3).map((list) => ({
        parent: list.parentElement?.id || null, ordered: list.localName === "ol", totalSteps: list.children.length,
        steps: [...list.children].slice(0, 12).map((node) => text(node, 330)),
      })),
    };
  }) : null;
  const clipboard = await copied?.jsonValue() ?? null;
  await copied?.dispose();
  let outsidePress;
  if (item.type === "toggle" && !after.panel?.shown && page.url() === url && await target.evaluate((element) => Boolean(element.closest("nav,[role=navigation]")), undefined, { timeout: 500 }).catch(() => false)) {
    const id = after.trigger?.id;
    if (id) {
      outsidePress = await pressOutsidePanel(page, page.locator(`[aria-labelledby~=${JSON.stringify(id)}]`).first()).catch(() => null);
      if (outsidePress?.before && !outsidePress.released && outsidePress.sameAddress) await target.press("Enter", { timeout: 850 }).catch(() => undefined);
    }
  }
  const tabPanel = item.type === "tab" && after.panel?.shown && after.panel.id && !before.panel?.shown
    ? `[id=${JSON.stringify(after.panel.id)}]` : undefined;
  const tabPanelFocus = tabPanel ? await page.evaluate((selector) => {
    const panel = document.querySelector(selector);
    if (!(panel instanceof HTMLElement)) return null;
    const describe = (element: HTMLElement) => ({
      tag: element.localName, id: element.id || null, role: element.getAttribute("role"),
      text: (element.getAttribute("aria-label") || element.innerText).trim().replace(/\s+/g, " ").slice(0, 130),
      href: element.getAttribute("href"), tabIndex: element.tabIndex,
    });
    const controls = [...panel.querySelectorAll<HTMLElement>("a[href],button,input,select,textarea,summary,[tabindex],[contenteditable=true]")]
      .filter((element) => element.tabIndex >= 0 && !element.matches(":disabled") && !element.closest("[inert]")
        && element.checkVisibility({ visibilityProperty: true }) && element.getBoundingClientRect().width > 0);
    return { panel: describe(panel), startsInside: panel.contains(document.activeElement), totalTabbableDescendants: controls.length,
      tabbableDescendants: controls.slice(0, 7).map(describe) };
  }, tabPanel).catch(() => null) : null;
  const tabs = item.type === "help" ? [] : await keyboard(page, item.type === "tab" ? 4 : 7, tabPanel, false);
  const panelExit = after.panel?.shown && after.panel.id && !before.panel?.shown && page.url() === url
    ? await panelKeyboardExit(page, after.panel.id, target).catch(() => null) : null;
  let disclosure;
  if (item.type === "toggle" && canFocus && before.trigger?.tag === "button" && before.trigger.expanded === null &&
      after.trigger?.expanded === null && before.panel?.shown === false && after.panel?.shown && after.panel.id && page.url() === url) {
    const panel = page.locator(`[id=${JSON.stringify(after.panel.id)}]`);
    const openSnapshot = await target.ariaSnapshot({ timeout: 850 }).catch(() => "");
    await target.press("Enter", { timeout: 850 }).catch(() => undefined);
    if (page.url() === url && await panel.count()) {
      const closed = await panel.waitFor({ state: "hidden", timeout: 400 }).then(() => true).catch(() => false);
      if (closed) {
        const closedSnapshot = await target.ariaSnapshot({ timeout: 850 }).catch(() => "");
        const expandedWhenClosed = await target.getAttribute("aria-expanded", { timeout: 500 }).catch(() => null);
        disclosure = { closedAfterSecondEnter: true, openSnapshot, closedSnapshot, expandedWhenClosed };
        await target.press("Enter", { timeout: 850 }).catch(() => undefined);
        await panel.waitFor({ state: "visible", timeout: 400 }).catch(() => undefined);
      }
    }
  }
  return { action: item, width: page.viewportSize()?.width, activation: canFocus ? "keyboard" : "pointer", role: role.slice(0, 300), panelAccessibility, openedAccessibility, panelLinks, metadataLinks, openedTableOrder, panelColourStyles, openedNavigationHelp, before, after, afterUrl, help, href, clipboard, tabs, tabPanelFocus, newTargetCollisions, panelActivity,
    layout: beforeLayout && afterLayout ? { before: beforeLayout, after: afterLayout, openedTab: openedTabLayout } : null,
    filtered: null as Awaited<ReturnType<typeof filteredChoices>>,
    fields: null as Awaited<ReturnType<typeof editSearchFields>> | null, panelExit, disclosure, focusMovedOffscreen, outsidePress };
}

async function shiftedNavigationTargets(page: Page, checkSearch = false) {
  const elements = page.locator("nav,[role=navigation]").locator("xpath=descendant-or-self::*");
  const indices = await elements.evaluateAll((nodes) => nodes.flatMap((node, index) => {
    if (!(node instanceof HTMLElement) || !node.checkVisibility() || !/auto|scroll/.test(getComputedStyle(node).overflowX)) return [];
    const overflow = node.scrollWidth - node.clientWidth;
    const indicator = node.parentElement && [...node.parentElement.children].some((element) =>
      [...element.classList].some((value) => /^(?:scroll|pan)[-_](?:right|next|forward)$/i.test(value)) &&
      element.checkVisibility({ opacityProperty: true, visibilityProperty: true }));
    return overflow >= 20 || overflow >= 2 && indicator ? [index] : [];
  }).slice(0, 4));
  if (!indices.length) return [];
  const controlRoles = async (track: Locator) => {
    const candidates = await call<{ path: string[]; signals: string[] }[]>(page, "clickables");
    const controls = await track.evaluate((track, candidates) => {
      const { resolve } = (window as unknown as { __loep: { resolve: (path: string[]) => HTMLElement | null } }).__loep;
      return candidates.flatMap(({ path, signals }) => {
        const element = resolve(path);
        if (!element || element.parentElement !== track.parentElement || getComputedStyle(element).pointerEvents === "none" ||
            !signals.some((signal) => signal === "click-listener" || signal === "onclick")) return [];
        const rect = element.getBoundingClientRect();
        const direction = [...element.classList].some((value) => /^(?:scroll|pan)[-_](?:right|next|forward)$/i.test(value));
        return [{ path, signals, tag: element.tagName.toLowerCase(), role: element.getAttribute("role"), label: element.getAttribute("aria-label"),
          tabIndex: element.tabIndex, width: rect.width, height: rect.height, markup: (element.cloneNode(false) as Element).outerHTML.slice(0, 340),
          forwardScroll: direction && !element.closest("form,a[href]") && !element.querySelector("a[href],button,input") }];
      });
    }, candidates);
    return Promise.all(controls.slice(0, 6).map(async (control) => ({ ...control,
      accessibility: (await page.locator(control.path.join(" >> ")).first().ariaSnapshot({ timeout: 500 }).catch(() => null))?.slice(0, 250) ?? null,
    })));
  };
  const coveredControls = (track: Locator, arrows: Awaited<ReturnType<typeof controlRoles>>) => track.evaluate((track, paths) => {
    const root = track.parentElement;
    if (!root || !paths.length) return [];
    const { describe, resolve } = (window as unknown as { __loep: { describe: (element: Element) => { path: string[] }; resolve: (path: string[]) => HTMLElement | null } }).__loep;
    const layers = paths.flatMap((path) => resolve(path) ?? []);
    return [...root.querySelectorAll<HTMLElement>("a[href],button,[role=button]")].flatMap((element) => {
      if (layers.includes(element) || !element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return [];
      const box = element.getBoundingClientRect();
      const y = Math.floor((box.top + box.bottom) / 2);
      if (box.width < 2 || y < 0 || y >= innerHeight) return [];
      const hits = [0.07, 0.25, 0.5, 0.75, 0.93].flatMap((fraction) => {
        const x = Math.floor(box.left + box.width * fraction);
        const top = x >= 0 && x < innerWidth ? document.elementFromPoint(x, y) : null;
        const covering = layers.find((layer) => layer.contains(top));
        return covering ? [{ x, y, fraction, covering: describe(covering).path }] : [];
      });
      return hits.length ? [{ text: (element.getAttribute("aria-label") || element.innerText || element.title).trim().slice(0, 120),
        path: describe(element).path, hits, left: Math.round(box.left), right: Math.round(box.right) }] : [];
    }).slice(0, 8);
  }, arrows.map(({ path }) => path));
  const before = new Set((await collidingTargets(page, true)).map((row) => JSON.stringify(row)));
  const shifted = [];
  for (const index of indices) {
    const element = elements.nth(index);
    const beforeControls = await controlRoles(element).catch(() => []);
    const beforeCover = await coveredControls(element, beforeControls).catch(() => []);
    const { id, tag, start, extent } = await element.evaluate((node) => ({ id: node.id || null, tag: node.localName, start: node.scrollLeft,
      extent: (getComputedStyle(node).direction === "rtl" ? -1 : 1) * (node.scrollWidth - node.clientWidth) }));
    const arrow = beforeControls.find(({ forwardScroll }) => forwardScroll);
    const url = page.url();
    try {
      let end = start;
      if (arrow && await page.locator(arrow.path.join(" >> ")).first().click({ timeout: 850 }).then(() => true, () => false)) {
        await page.waitForTimeout(360);
        if (page.url() !== url) break;
        end = await element.evaluate((node) => node.scrollLeft);
      }
      const activation = end !== start ? "pointer" : "scroll";
      if (end === start) end = await element.evaluate((node, left) => { node.scrollTo({ left, behavior: "instant" }); return node.scrollLeft; }, extent);
      if (start === end) continue;
      await page.evaluate(() => new Promise<void>((ready) => requestAnimationFrame(() => requestAnimationFrame(() => ready()))));
      const collisions = (await collidingTargets(page, true)).filter((row) => !before.has(JSON.stringify(row))).slice(0, 20);
      const afterControls = await controlRoles(element).catch(() => []);
      const afterCover = await coveredControls(element, afterControls).catch(() => []);
      const searchAfter = checkSearch ? await searchEntryPoints(page) : null;
      const spaced = activation === "pointer" && page.viewportSize()?.width === 360
        ? await compareTextSpacing(page, true, true).catch(() => null) : null;
      if (searchAfter || collisions.length || beforeControls.length || afterControls.length) shifted.push({ id, tag, start, end, activation, width: page.viewportSize()?.width ?? null,
        collisions, beforeControls, afterControls, beforeCover, afterCover, searchAfter, spaced });
    } finally {
      if (page.url() === url) await element.evaluate((node, left) => node.scrollTo({ left, behavior: "instant" }), start);
    }
  }
  return shifted;
}

/** Record search entry points that are hidden at a narrower width, including any visible alternative. */
async function metadataLinkReadings(page: Page, scope = "main,[role=main]") {
  return page.evaluate((scope) => {
    const root = document.querySelector(scope);
    if (!root) return [];
    const { describe } = (window as unknown as { __loep: { describe: (element: Element) => { path: string[] } } }).__loep;
    const lettering = (element: Element) => ((element as HTMLElement).innerText || element.textContent || "").trim().replace(/\s+/g, " ").slice(0, 130);
    const identified = (link: HTMLAnchorElement) => ({
      name: link.getAttribute("aria-label") || lettering(link), text: lettering(link), href: link.href, raw: link.getAttribute("href"),
      labelledby: link.getAttribute("aria-labelledby"), describedby: link.getAttribute("aria-describedby"), title: link.getAttribute("title"), path: describe(link).path,
    });
    const visible = (element: Element) => element.checkVisibility({ visibilityProperty: true }) && element.getClientRects().length > 0;
    return [...root.querySelectorAll("dl dt")].filter(visible).flatMap((term) => {
      const links = [...term.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].filter(visible);
      const fragments = links.flatMap((link) => {
        const raw = link.getAttribute("href")!.slice(1);
        let fragment = raw;
        try { fragment = decodeURIComponent(raw); } catch { /* Invalid escaping leaves the original fragment. */ }
        if (!fragment || document.getElementById(fragment) || document.querySelector(`a[name=${CSS.escape(fragment)}]`)) return [];
        return [{ ...identified(link), fragment, targetPresent: false }];
      });
      const values = [];
      for (let sibling = term.nextElementSibling; sibling?.localName === "dd"; sibling = sibling.nextElementSibling) {
        values.push(...[...sibling.querySelectorAll<HTMLAnchorElement>("a[href]")].filter(visible).map(identified));
      }
      const names = new Map<string, typeof values>();
      for (const link of values) {
        if (!link.name) continue;
        const group = names.get(link.name) ?? [];
        if (!group.some(({ href }) => href === link.href)) group.push(link);
        names.set(link.name, group);
      }
      const repeated = [...names.entries()].flatMap(([name, destinations]) => destinations.length > 1 ? [{ name, destinations }] : []);
      return fragments.length || repeated.length ? [{ term: lettering(term), termPath: describe(term).path, fragments, repeated }] : [];
    }).slice(0, 30);
  }, scope);
}

async function searchEntryPoints(page: Page) {
  return page.evaluate(() => {
    const search = /\b(?:search|zoek|zoeken|doorzoek|rechercher|suche)\b/i;
    const { describe } = (window as unknown as { __loep: { describe: (element: Element) => { path: string[] } } }).__loep;
    return [...document.querySelectorAll<HTMLElement>("input,button,[role=button],[role=searchbox],a[href]")].flatMap((element) => {
      const name = element.getAttribute("aria-label") || element.getAttribute("placeholder") || element.title || element.textContent?.trim() || "";
      if (!element.matches('input[type="search"],[role="searchbox"]') && !search.test(name)) return [];
      const bounds = element.getBoundingClientRect();
      const shown = element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && bounds.width > 0;
      let hiddenBy = null;
      if (!shown) for (let node: HTMLElement | null = element; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.display !== "none" && style.visibility !== "hidden") continue;
        hiddenBy = { path: describe(node).path, display: style.display, visibility: style.visibility };
        break;
      }
      const form = element.closest("form,[role=search]");
      return [{ name: name.slice(0, 130), shown, hiddenBy, path: describe(element).path, tag: element.tagName.toLowerCase(), href: element.getAttribute("href"),
        ...(shown ? { x: Math.round(bounds.left + scrollX), y: Math.round(bounds.top + scrollY), width: Math.round(bounds.width), height: Math.round(bounds.height) } : {}),
        ...(form ? { area: describe(form).path } : {}) }];
    }).slice(0, 28);
  });
}

async function layout(page: Page, scope = "html") {
  return page.evaluate(({ selector, scope }) => {
    const library = (window as unknown as { __loep?: { describe: (element: Element) => { path: string[] } } }).__loep;
    const headings = "h1,h2,h3,h4,h5,h6,[role=heading]";
    const definitions = "dt,dd,[role=term],[role=definition]";
    const root = document.querySelector(scope);
    const items = [...(root?.querySelectorAll<HTMLElement>(`${headings},${definitions},label,legend,span,small,p,td,th,caption,${selector}`) ?? [])];
    const entries = items.flatMap((e) => {
      if (!e.getClientRects().length || !e.checkVisibility({ visibilityProperty: true })) return [];
      const bound = e.getBoundingClientRect();
      const boxFits = bound.right <= innerWidth + 2 && bound.left >= -2;
      const heading = e.matches(headings);
      const definition = scope !== "html" && e.matches(definitions);
      if (boxFits && !heading && !definition) return [];
      if (e.querySelector("button,a,input,p,div") && !heading && !definition && !e.matches("button,a")) return [];
      const text = (e.getAttribute("aria-label") || e.innerText || "").trim().replace(/\s+/g, " ");
      if (!text || text.length > 200 && e.localName !== "p" && !definition) return [];
      const scrollers = [];
      for (let ancestor = e.parentElement; ancestor; ancestor = ancestor.parentElement) {
        const style = getComputedStyle(ancestor);
        if (["auto", "scroll"].includes(style.overflowX) && ancestor.scrollWidth > ancestor.clientWidth + 2) scrollers.push({ tag: ancestor.localName, id: ancestor.id, direction: style.direction, left: ancestor.scrollLeft });
      }
      const range = document.createRange();
      range.selectNodeContents(e);
      const textBox = range.getBoundingClientRect();
      if (boxFits && textBox.right <= innerWidth + 1 && textBox.left >= -1) return [];
      const documentTextLeft = textBox.left + scrollX;
      const documentTextRight = textBox.right + scrollX;
      if (scope !== "html" && documentTextLeft >= -2 && documentTextRight <= innerWidth + 2) return [];
      const previous = e.previousElementSibling;
      const term = definition && previous?.matches("dt,[role=term]") ? (previous as HTMLElement).innerText.trim().slice(0, 100) : null;
      const article = scope !== "html" ? e.closest("article") : null;
      return [{ text: text.slice(0, 200), tag: e.localName, heading, left: Math.round(bound.left * 10) / 10, right: Math.round(bound.right * 10) / 10,
        textLeft: Math.round(textBox.left * 10) / 10, textRight: Math.round(textBox.right * 10) / 10, scrollers, markup: e.outerHTML.slice(0, 240),
        path: library?.describe(e).path, ...(term ? { term } : {}),
        ...(scope !== "html" ? { documentTextLeft: Math.round(documentTextLeft * 10) / 10, documentTextRight: Math.round(documentTextRight * 10) / 10 } : {}),
        ...(article ? { cardHeading: (article.querySelector<HTMLElement>(headings)?.innerText ?? "").trim().slice(0, 200) } : {}) }];
    });
    return { width: innerWidth, scrollWidth: document.scrollingElement?.scrollWidth ?? document.documentElement.scrollWidth,
      scrollX, offscreen: entries.sort((a, b) => Number(b.left < -2) - Number(a.left < -2) || Number(!!b.term) - Number(!!a.term)).slice(0, 38) };
  }, { selector: focusControls, scope });
}

/** Table scrolling may move unrelated prose even when the table itself needs two dimensions. */
async function tableScrollReflow(page: Page, initial: Awaited<ReturnType<typeof layout>>) {
  if (initial.scrollWidth <= initial.width + 12) return null;
  const reading = await page.evaluate(() => {
    const root = document.scrollingElement;
    if (!root || window.scrollX !== 0) return null;
    const table = [...document.querySelectorAll("table,[role=table],[role=grid]")].find((element) => {
      const box = element.getBoundingClientRect();
      return element.checkVisibility() && box.width > innerWidth && box.right > innerWidth
        && ![...ancestors(element)].some((parent) => parent !== root && /auto|scroll|hidden|clip/.test(getComputedStyle(parent).overflowX)
          && parent.getBoundingClientRect().right < box.right);
    });
    if (!table) return null;
    function* ancestors(element: Element) {
      for (let parent = element.parentElement; parent; parent = parent.parentElement) yield parent;
    }
    const textBounds = (element: Element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const { left, right } = range.getBoundingClientRect();
      return { left: Math.round(left * 10) / 10, right: Math.round(right * 10) / 10 };
    };
    const content = [...document.querySelectorAll("nav a,h1,h2,h3,p")].flatMap((element) => {
      if (element.closest("table,[role=table],[role=grid]") || element.contains(table) || !element.checkVisibility()) return [];
      const text = element.textContent?.trim().replace(/\s+/g, " ").slice(0, 170);
      return text ? [{ element, text, ...textBounds(element), tag: element.localName }] : [];
    });
    const outsideAtStart = content.filter(({ left, right }) => left < -2 || right > innerWidth + 2)
      .slice(0, 12).map(({ tag, text, left, right }) => ({ tag, text, left, right }));
    const tableBox = table.getBoundingClientRect();
    const top = window.scrollY;
    try {
      window.scrollTo({ left: Math.min(root.scrollWidth - innerWidth, Math.ceil(tableBox.right - innerWidth)), top, behavior: "instant" });
      if (window.scrollX <= 2) return null;
      const moved = content.flatMap(({ element, text, left, right, tag }) => {
        const after = textBounds(element).left;
        return left >= 0 && left < innerWidth && after < -2 ? [{ tag, text, before: left, beforeRight: right, after }] : [];
      }).slice(0, 12);
      const describe = (window as unknown as { __loep?: { describe: (element: Element) => { path: string[] } } }).__loep?.describe;
      return { width: innerWidth, scrollWidth: root.scrollWidth, scrollX: window.scrollX, tableWidth: tableBox.width, outsideTextMeasured: content.length, outsideAtStart, moved,
        table: describe?.(table).path ?? [] };
    } finally {
      window.scrollTo({ left: 0, top, behavior: "instant" });
    }
  });
  if (!reading?.moved.length || !reading.table.length) return reading;
  const before = await page.evaluate(() => ({ x: scrollX, y: scrollY }));
  try {
    const point = await page.evaluate((path) => {
      const table = (window as unknown as { __loep: { resolve: (chain: string[]) => HTMLElement | null } }).__loep.resolve(path);
      if (!table) return null;
      table.scrollIntoView({ block: "center", inline: "start", behavior: "instant" });
      window.scrollTo({ left: 0, top: scrollY, behavior: "instant" });
      const { left, right, top, bottom } = table.getBoundingClientRect();
      const x = (Math.max(0, left) + Math.min(innerWidth, right)) / 2;
      const y = (Math.max(0, top) + Math.min(innerHeight, bottom)) / 2;
      return table.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
    }, reading.table).catch(() => null);
    if (!point) return reading;
    await page.mouse.move(point.x, point.y);
    await page.mouse.wheel(reading.scrollX, 0);
    await page.waitForFunction(() => window.scrollX !== 0, { timeout: 500 }).catch(() => undefined);
    const wheel = await page.evaluate((samples) => ({
      horizontalPageScroll: scrollX,
      moved: [...document.querySelectorAll("nav a,h1,h2,h3,p")].flatMap((element) => {
        const tag = element.localName;
        const text = element.textContent?.trim().replace(/\s+/g, " ").slice(0, 170);
        if (!element.checkVisibility() || !samples.some((sample) => sample.tag === tag && sample.text === text)) return [];
        const range = document.createRange();
        range.selectNodeContents(element);
        const { left, right } = range.getBoundingClientRect();
        return left < -2 ? [{ tag, text, textLeft: Math.round(left * 10) / 10, textRight: Math.round(right * 10) / 10 }] : [];
      }),
    }), reading.moved);
    return { ...reading, wheel };
  } finally {
    await page.mouse.move(0, 0).catch(() => undefined);
    await page.evaluate(({ x, y }) => window.scrollTo({ left: x, top: y, behavior: "instant" }), before).catch(() => undefined);
  }
}

const placeholderSelector = "input[placeholder]:placeholder-shown";

function placeholderWidths(page: Page) {
  return page.locator(placeholderSelector).evaluateAll((fields) => {
    const canvas = document.createElement("canvas").getContext("2d");
    const library = (window as unknown as { __loep?: { describe: (element: Element) => { path: string[] } } }).__loep;
    if (!canvas || !library) return [];
    return fields.flatMap((element) => {
      if (!(element instanceof HTMLInputElement) || !element.placeholder.trim() || !element.checkVisibility({ visibilityProperty: true }) || element.clientWidth < 2) return [];
      const style = getComputedStyle(element);
      const hint = getComputedStyle(element, "::placeholder");
      const pixels = (value: string) => Number.parseFloat(value) || 0;
      const available = element.clientWidth - pixels(style.paddingLeft) - pixels(style.paddingRight);
      canvas.font = `${hint.fontStyle} ${hint.fontWeight} ${hint.fontSize} ${hint.fontFamily}`;
      const letters = [...element.placeholder];
      const widthOf = (text: string) => canvas.measureText(text).width + pixels(hint.letterSpacing) * [...text].length
        + pixels(hint.wordSpacing) * (text.match(/ /g)?.length ?? 0);
      const clippedAt = letters.findIndex((_letter, index) => widthOf(letters.slice(0, index + 1).join("")) > available);
      return [{ path: library.describe(element).path, placeholder: element.placeholder, available: Math.round(available * 10) / 10,
        needed: Math.round(widthOf(element.placeholder) * 10) / 10, estimatedVisible: clippedAt < 0 ? element.placeholder : letters.slice(0, clippedAt).join(""),
        letterSpacing: hint.letterSpacing, wordSpacing: hint.wordSpacing }];
    }).slice(0, 20);
  });
}

async function compareTextSpacing(page: Page, readClippedText: boolean, readLayout: boolean, checkFieldStates = false) {
  const clipped = () => call<{ clipped: Clipped[] }>(page, "overflowReport", true).then(({ clipped }) =>
    clipped.filter(({ textCut }) => textCut?.lost));
  const before = readClippedText ? await clipped() : [];
  const placeholdersBefore = await placeholderWidths(page);
  let spaced: Awaited<ReturnType<typeof layout>> | null = null;
  let horizontalReach;
  let after: Clipped[] = [];
  let placeholdersAfter: Awaited<ReturnType<typeof placeholderWidths>> = [];
  const fieldStates: { path: string[]; atFocus: typeof placeholdersBefore[number] | null; atHover: typeof placeholdersBefore[number] | null }[] = [];
  const placeholders = new Map(placeholdersBefore.map((reading) => [reading.path.join(" >>> "), reading]));
  const wasClipped = (after: typeof placeholdersBefore[number]) => {
    const before = placeholders.get(after.path.join(" >>> "));
    return before && before.placeholder === after.placeholder && before.needed <= before.available + 0.5 && after.needed > after.available + 2 ? [{ before, after }] : [];
  };
  const applied = await call<{ resistantCount: number; shadowRootsStyled: number }>(page, "applyTextSpacing");
  try {
    if (readLayout) {
      spaced = await layout(page);
      const candidates = spaced.offscreen.filter(({ path, scrollers, textRight }) => path?.length && !scrollers.length && textRight > spaced!.width + 1).slice(0, 12);
      if (candidates.length) horizontalReach = await page.evaluate((rows) => {
        const { resolve } = (window as unknown as { __loep: { resolve: (path: string[]) => Element | null } }).__loep;
        const from = scrollX;
        scrollTo({ left: document.scrollingElement?.scrollWidth ?? 0, behavior: "instant" });
        try {
          return rows.flatMap(({ path, text, textLeft, textRight }) => {
            const element = resolve(path!);
            if (!element?.getClientRects().length) return [];
            const range = document.createRange();
            range.selectNodeContents(element);
            return [{ path, text, leftAtStart: textLeft, rightAtStart: textRight, rightAfterScroll: Math.round(range.getBoundingClientRect().right * 10) / 10, from, to: scrollX }];
          });
        } finally {
          scrollTo({ left: from, behavior: "instant" });
        }
      }, candidates);
    }
    if (readClippedText) after = await clipped();
    if (placeholdersBefore.length) placeholdersAfter = await placeholderWidths(page);
    if (checkFieldStates) {
      const url = page.url();
      const scroll = await page.evaluate(() => [scrollX, scrollY] as const);
      for (const { after } of placeholdersAfter.flatMap(wasClipped).slice(0, 3)) {
        const key = after.path.join(" >>> ");
        const field = page.locator(after.path.join(" >> ")).first();
        const focused = await field.focus({ timeout: 500 }).then(() => field.evaluate((element) => element === document.activeElement), () => false).catch(() => false);
        const atFocus = focused && page.url() === url ? (await placeholderWidths(page)).find(({ path }) => path.join(" >>> ") === key) : null;
        if (page.url() !== url) break;
        if (focused) await field.evaluate((element) => (element as HTMLElement).blur()).catch(() => undefined);
        const hovered = await field.hover({ timeout: 550 }).then(() => field.evaluate((element) => element.matches(":hover")), () => false).catch(() => false);
        const atHover = hovered && page.url() === url ? (await placeholderWidths(page)).find(({ path }) => path.join(" >>> ") === key) : null;
        fieldStates.push({ path: after.path, atFocus: atFocus ?? null, atHover: atHover ?? null });
        await page.mouse.move(0, 0).catch(() => undefined);
        if (page.url() !== url) break;
      }
      if (page.url() === url) await page.evaluate(([left, top]) => scrollTo({ left, top, behavior: "instant" }), scroll).catch(() => undefined);
    }
  } finally {
    await call(page, "removeTextSpacing");
  }
  const previous = new Map(before.map((row) => [row.path.join(" >>> "), row]));
  const clippedText = after.flatMap((row) => {
    const old = previous.get(row.path.join(" >>> "));
    if (old && (old.textCut?.hiddenCharacters ?? 0) >= (row.textCut?.hiddenCharacters ?? 0)
      && (old.textCut?.linesHidden ?? 0) >= (row.textCut?.linesHidden ?? 0)) return [];
    return [{ path: row.path, tag: row.tag, text: row.text, before: old?.textCut ?? null, after: row.textCut }];
  }).slice(0, 20);
  const shifted = spaced?.offscreen.flatMap((row) => row.path?.length && row.textLeft < 0 && !row.scrollers.length ? [{ row, path: row.path }] : []) ?? [];
  const oldPositions = shifted.length ? await page.evaluate((paths) => {
    const { resolve } = (window as unknown as { __loep: { resolve: (path: string[]) => Element | null } }).__loep;
    return paths.map((path) => {
      const element = resolve(path);
      if (!element?.getClientRects().length || !element.checkVisibility({ visibilityProperty: true })) return null;
      const bounds = element.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(element);
      const { left, right } = range.getBoundingClientRect();
      return { left, right, elementLeft: bounds.left, elementRight: bounds.right };
    });
  }, shifted.map(({ path }) => path)) : [];
  const movedText = shifted.flatMap(({ row }, index) => {
    const old = oldPositions[index];
    return old && old.left >= 0 && row.textLeft < -2 ? [{ before: old, after: row }] : [];
  });
  const placeholderClipping = placeholdersAfter.flatMap(wasClipped).map((reading) => ({ ...reading,
    fieldStates: fieldStates.find(({ path }) => path.join(" >>> ") === reading.after.path.join(" >>> ")) ?? null }));
  return { width: page.viewportSize()?.width, applied, spaced, checkedClipping: readClippedText, horizontalReach, clippedText, movedText, placeholderClipping };
}

async function compareReflowText(page: Page, narrow: Awaited<ReturnType<typeof layout>>, readCards: boolean, env?: Env) {
  const normal = page.viewportSize();
  if (!normal) return null;
  const candidates = narrow.offscreen.filter(({ path, scrollers, textLeft }) => path?.length && !scrollers.length && textLeft < -2).slice(0, 15);
  const headings = narrow.offscreen.filter(({ heading, path, textRight, scrollers }) => heading && path?.length && textRight > narrow.width + 1 && !scrollers.length).slice(0, 12);
  if (!candidates.length && !headings.length && !readCards) return null;
  const rightEdges = headings.length ? await page.evaluate((headings) => {
    const root = document.scrollingElement;
    const { resolve } = (window as unknown as { __loep: { resolve: (path: string[]) => Element | null } }).__loep;
    if (!root) return [];
    const start = scrollX;
    window.scrollTo({ left: root.scrollWidth, behavior: "instant" });
    try {
      return headings.flatMap(({ path, text, textRight }) => {
        const element = resolve(path!);
        if (!element) return [];
        const range = document.createRange();
        range.selectNodeContents(element);
        return [{ path, text, start, end: scrollX, textRightAtStart: textRight, textRightAtEnd: Math.round(range.getBoundingClientRect().right * 10) / 10 }];
      });
    } finally {
      window.scrollTo({ left: start, behavior: "instant" });
    }
  }, headings) : [];
  const clipped = () => call<{ clipped: Clipped[] }>(page, "overflowReport", true).then(({ clipped }) => clipped.filter(({ tag, textCut }) => tag === "p" && textCut?.lost));
  const narrowBlocks = readCards ? await clipped() : [];
  const narrowCards = narrowBlocks.length ? await clippedCardContexts(page, narrowBlocks.map(({ path }) => path)) : [];
  await page.setViewportSize({ width: 1280, height: 800 });
  try {
    const wideBounds = !candidates.length && !rightEdges.length ? [] : await page.evaluate((candidates) => {
      const { resolve } = (window as unknown as { __loep: { resolve: (path: string[]) => Element | null } }).__loep;
      return candidates.map(({ path, text }) => {
        const element = resolve(path);
        if (!element?.getClientRects().length || !element.checkVisibility({ visibilityProperty: true }) ||
            (element.getAttribute("aria-label") || (element as HTMLElement).innerText || "").trim().replace(/\s+/g, " ").slice(0, 200) !== text) return null;
        const range = document.createRange();
        range.selectNodeContents(element);
        const { left, right } = range.getBoundingClientRect();
        return { left, right, visibleInWidth: left >= 0 && right <= innerWidth };
      });
    }, [...candidates, ...rightEdges].map(({ path, text }) => ({ path: path!, text })));
    const wideBlocks = narrowBlocks.length ? await clipped() : [];
    const inward = candidates.flatMap((row, index) => wideBounds[index]?.visibleInWidth ? [{ narrow: row, wide: wideBounds[index] }] : []);
    const right = rightEdges.flatMap((row, index) => wideBounds[candidates.length + index]?.visibleInWidth
      ? [{ ...row, wide: wideBounds[candidates.length + index] }] : []);
    const visibleParagraphs = narrowBlocks.length ? await page.evaluate((paths) => {
      const { resolve } = (window as unknown as { __loep: { resolve: (path: string[]) => Element | null } }).__loep;
      return paths.map((path) => {
        const element = resolve(path);
        return !!element?.getClientRects().length && element.checkVisibility({ visibilityProperty: true });
      });
    }, narrowBlocks.map(({ path }) => path)) : [];
    const summaries = narrowBlocks.flatMap((row, index) => {
      if (!visibleParagraphs[index]) return [];
      const key = row.path.join(" >>> ");
      const wide = wideBlocks.find(({ path }) => path.join(" >>> ") === key);
      if (wide && (row.textCut?.hiddenCharacters ?? 0) <= (wide.textCut?.hiddenCharacters ?? 0)) return [];
      return [{ path: row.path, text: row.text, narrow: row.textCut, wide: wide?.textCut ?? null, cardAt320: narrowCards[index] ?? null }];
    });
    const destinations = await clippedCardDestinations(page, summaries.map(({ cardAt320 }) => cardAt320), normal, env).catch(() => null);
    return { narrowWidth: narrow.width, wideWidth: 1280, narrowScrollWidth: narrow.scrollWidth, inward, right,
      summaries: summaries.map((row, index) => ({ ...row, ...(row.cardAt320 ? { detailReading: destinations?.get(index) ?? null } : {}) })) };
  } finally {
    await page.setViewportSize(normal);
  }
}

async function regionStructure(page: Page) {
  return page.evaluate(() => {
    const shown = (el: Element) => el.getClientRects().length && el.checkVisibility({ visibilityProperty: true });
    const clean = (el: Element) => (el as HTMLElement).innerText?.trim().replace(/\s+/g, " ").slice(0, 180);
    const region = (e: Element) => ({ tag: e.localName, id: e.id || null, role: e.getAttribute("role"), parent: e.parentElement?.localName });
    const headings = "h1,h2,h3,h4,h5,h6,[role=heading]";
    const main = document.querySelector("main,[role=main]") ?? document.body;
    const mainHeadings = [...main.querySelectorAll(headings)].filter(shown);
    const headingInfo = (heading: Element) => ({ ...region(heading), text: clean(heading), level: heading.getAttribute("aria-level") ?? /^h([1-6])$/.exec(heading.localName)?.[1] ?? null });
    const pageHeading = mainHeadings.find((heading) => heading.matches("h1,[role=heading][aria-level='1']")) ?? mainHeadings[0];
    const breadcrumb = [...main.querySelectorAll("nav,[role=navigation]")].find((item) => shown(item) &&
      /bread[-\s]?crumb|kruimelpad/i.test(`${item.getAttribute("aria-label") ?? ""} ${item.getAttribute("class") ?? ""} ${item.id}`));
    const contentEntry = pageHeading && breadcrumb && Boolean(breadcrumb.compareDocumentPosition(pageHeading) & Node.DOCUMENT_POSITION_FOLLOWING) ? {
      pageHeading: headingInfo(pageHeading),
      breadcrumb: { ...region(breadcrumb), name: breadcrumb.getAttribute("aria-label"), links: [...breadcrumb.querySelectorAll("a[href]")].filter(shown).slice(0, 8).map(clean) },
      contentHeadingsBefore: mainHeadings.filter((heading) => heading !== pageHeading && Boolean(heading.compareDocumentPosition(pageHeading) & Node.DOCUMENT_POSITION_FOLLOWING)).slice(0, 5).map(headingInfo),
      surroundingNavigationHeadings: [...document.querySelectorAll(headings)].flatMap((heading) => {
        const area = heading.closest("aside,nav,[role=complementary],[role=navigation]");
        if (!area || main.contains(heading) || !Boolean(heading.compareDocumentPosition(pageHeading) & Node.DOCUMENT_POSITION_FOLLOWING) || !shown(heading)) return [];
        return [{ ...headingInfo(heading), area: region(area) }];
      }).slice(0, 8),
    } : null;
    const columnGroups = new Map<Element, Map<Element, Element>>();
    for (const heading of mainHeadings) {
      let column = heading.parentElement;
      for (let depth = 0; column && depth < 4; depth++, column = column.parentElement) {
        const group = column.parentElement;
        if (!group || group === main) break;
        const style = getComputedStyle(group);
        if (!style.display.includes("grid") && !(style.display.includes("flex") && style.flexDirection.startsWith("row"))) continue;
        const columns = columnGroups.get(group) ?? new Map();
        if (!columns.has(column)) columns.set(column, heading);
        columnGroups.set(group, columns);
      }
    }
    const columnHeadings = [...columnGroups].flatMap(([group, columns]) => {
      if (columns.size < 2) return [];
      const items = [...columns.entries()].map(([column, heading]) => {
        const bounds = heading.getBoundingClientRect();
        const area = column.getBoundingClientRect();
        return { ...headingInfo(heading), left: Math.round(bounds.left), top: Math.round(bounds.top), columnLeft: Math.round(area.left), columnRight: Math.round(area.right) };
      });
      const aligned = [...items].sort((a, b) => a.columnLeft - b.columnLeft);
      if (aligned.some(({ columnLeft }, index) => index > 0 && aligned[index - 1]!.columnRight > columnLeft + 2)
        || Math.max(...items.map(({ top }) => top)) - Math.min(...items.map(({ top }) => top)) > 60) return [];
      const preceding = mainHeadings.findLast((heading) => !group.contains(heading) && Boolean(heading.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING));
      if (!preceding) return [];
      return [{ group: { ...region(group), classes: group.getAttribute("class"), display: getComputedStyle(group).display }, preceding: headingInfo(preceding), headings: items }];
    }).slice(0, 12);
    const collections = new Map<Element, { item: Element; heading: Element; summary: string; inList: boolean }[]>();
    for (const heading of mainHeadings) {
      const item = heading.closest("article,li,[role=listitem],[class*=card i],[class~=entry]");
      const container = item?.parentElement;
      const paragraph = item?.querySelector("p");
      if (!item || !container || !shown(item) || !paragraph || !shown(paragraph) || !clean(heading) || !clean(paragraph)) continue;
      const rows = collections.get(container) ?? [];
      if (!rows.some((row) => row.item === item)) rows.push({ item, heading, summary: clean(paragraph), inList: item.matches("li,[role=listitem]") });
      collections.set(container, rows);
    }
    const workspaceTitles = [...document.querySelectorAll<HTMLAnchorElement>("nav a[href],header a[href],[role=banner] a[href]")].flatMap((anchor) => {
      if (!shown(anchor) || !clean(anchor) || anchor.closest(headings)) return [];
      const nav = anchor.closest("nav,header,[role=banner]");
      if (!nav) return [];
      const style = getComputedStyle(anchor);
      const peers = [...nav.querySelectorAll<HTMLAnchorElement>("a[href]")].filter((peer) => anchor !== peer && shown(peer) && clean(peer)).slice(0, 6);
      const hasTitleStyle = /(?:brand|heading|title|titel)/i.test(anchor.className) || peers.some((peer) => Number.parseFloat(style.fontSize) > Number.parseFloat(getComputedStyle(peer).fontSize) + 2);
      if (!hasTitleStyle) return [];
      return [{ text: clean(anchor), markup: anchor.outerHTML.slice(0, 300), font: style.fontSize, weight: style.fontWeight,
        documentTitle: document.title, pageHeadings: [...document.querySelectorAll(headings)].filter(shown).slice(0, 8).map(clean),
        peerLinks: peers.map((peer) => ({ text: clean(peer), font: getComputedStyle(peer).fontSize })),
        formLabels: [...document.querySelectorAll("form label,form legend")].filter(shown).slice(0, 12).map(clean) }];
    }).slice(0, 8);
    const rasterCaptionPairs = [...main.querySelectorAll("img")].flatMap((image) => {
      const box = image.getBoundingClientRect();
      const alt = image.alt.trim().replace(/\s+/g, " ");
      if (!alt || !shown(image) || box.width < 220 || box.height < 130) return [];
      const container = image.closest("figure,table");
      if (!container) return [];
      const caption = container.querySelector("figcaption,caption") ?? (container.localName === "table" && container.querySelectorAll("img").length === 1 ? container : null);
      if (!caption || clean(caption) !== alt) return [];
      const siblings = [...(container.parentElement?.children ?? [])];
      const index = siblings.indexOf(container);
      const surrounding = siblings.slice(Math.max(index - 3, 0), index + 4).flatMap((element) => {
        if (element === container || !shown(element)) return [];
        return [{ tag: element.localName, text: (element.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 400) }];
      });
      return [{ src: image.currentSrc || image.src, alt, caption: clean(caption), captionMarkup: caption === container ? "tekst in dezelfde tabel" : caption.localName, surrounding }];
    }).slice(0, 8);
    return {
      headings: [...document.querySelectorAll("h1,h2,h3,[role=heading]")].filter(shown).slice(0, 22).map((e) => ({ ...region(e), text: clean(e), insideHeader: !!e.closest("header,nav") })),
      mainLandmarks: [...document.querySelectorAll("main,[role=main]")].filter(shown).slice(0, 8).map((e) => ({
        ...region(e), label: e.getAttribute("aria-label"), parentMain: e.parentElement?.closest("main,[role=main]")?.id ?? null,
        nested: !!e.parentElement?.closest("main,[role=main]"),
        headings: [...e.querySelectorAll("h1,h2,[role=heading]")].filter(shown).slice(0, 5).map(clean),
        search: [...e.querySelectorAll("input[type=search],[role=searchbox]")].filter(shown).slice(0, 4).map((field) => field.id || field.getAttribute("aria-label")),
      })),
      pointerDown: ["onmousedown", "onpointerdown", "ontouchstart"].map((attribute) => {
        const nodes = [...document.querySelectorAll(`[${attribute}]`)];
        return { attribute, total: nodes.length, examples: nodes.slice(0, 5).map((e) => ({ ...region(e), text: clean(e), handler: e.getAttribute(attribute)?.slice(0, 200) })) };
      }),
      navigation: [...document.querySelectorAll("header,nav,[role=navigation]")].filter(shown).slice(0, 6).map((nav) => ({
        ...region(nav), links: [...nav.querySelectorAll("a[href]")].filter(shown).slice(0, 10).map((a) => ({ text: clean(a), inList: !!a.closest("ul,ol,[role=list]"), html: a.outerHTML.slice(0, 260) })),
      })),
      footerLabels: [...document.querySelectorAll("footer *,[role=contentinfo] *")].filter((element) => {
        const next = element.nextElementSibling;
        if (!next || element.previousElementSibling || !shown(element) || !shown(next) || element.matches("a,button,input,label,legend")) return false;
        if (element.querySelector("h1,h2,h3,h4,h5,h6,div,ul,ol,p,a,button,input")) return false;
        const title = clean(element);
        const font = getComputedStyle(element);
        const body = getComputedStyle(next);
        return !!title && title.length < 85 && (element.matches("h1,h2,h3,h4,h5,h6,[role=heading]") || Number(font.fontWeight) > Number(body.fontWeight) ||
          Number.parseFloat(font.fontSize) > Number.parseFloat(body.fontSize) || /heading|title|titel/i.test(element.getAttribute("class") ?? ""));
      }).slice(0, 12).map((element) => ({
        ...region(element), text: clean(element), className: element.getAttribute("class"), following: clean(element.nextElementSibling!),
        followingLinks: [...element.nextElementSibling!.querySelectorAll<HTMLAnchorElement>("a[href]")].filter(shown).slice(0, 6).map((link) => ({
          text: clean(link), label: link.getAttribute("aria-label"), title: link.getAttribute("title"), href: link.getAttribute("href"),
          imageOnly: !clean(link) && Boolean(link.querySelector("img,svg,[role=img]")),
        })),
        weight: getComputedStyle(element).fontWeight, size: getComputedStyle(element).fontSize,
      })),
      searchControls: [...document.forms].flatMap((form) => {
        const query = form.querySelector<HTMLInputElement>("input[type=search],input[role=searchbox]");
        if (!query || !query.name || !shown(query)) return [];
        return [...form.elements].flatMap((element) => {
          if (!(element instanceof HTMLButtonElement || element instanceof HTMLInputElement) || element.type !== "submit" || !shown(element)) return [];
          const action = URL.parse(element.hasAttribute("formaction") ? element.formAction : form.action);
          if (!action || !["http:", "https:"].includes(action.protocol)) return [];
          return [{ action: action.origin + action.pathname, method: element.hasAttribute("formmethod") ? element.formMethod : form.method,
            field: query.name, label: clean(element) || (element instanceof HTMLInputElement ? element.value : ""), accessibleLabel: element.getAttribute("aria-label"),
            form: form.id || null, region: form.closest("header,nav,main,footer")?.localName ?? null }];
        });
      }).slice(0, 10),
      articles: [...document.querySelectorAll("article")].filter(shown).slice(0, 10).map((article) => ({ ...region(article), heading: clean(article.querySelector("h1,h2,h3,h4,[role=heading]") ?? article), parentRole: article.parentElement?.getAttribute("role"), parentId: article.parentElement?.id })),
      cardCollections: [...collections].flatMap(([container, items]) => {
        if (items.length < 3) return [];
        const preceding = mainHeadings.findLast((heading) => !container.contains(heading) && (heading.compareDocumentPosition(container) & Node.DOCUMENT_POSITION_FOLLOWING));
        const separator = container.querySelector(":scope > hr, :scope > [role=separator]") ?? container.previousElementSibling;
        const beforeCards = separator?.matches("hr,[role=separator]") && shown(separator) && (separator.compareDocumentPosition(items[0]!.item) & Node.DOCUMENT_POSITION_FOLLOWING);
        return [{
          container: { ...region(container), classes: container.getAttribute("class"), list: container.matches("ul,ol,[role=list]") }, count: items.length,
          precedingHeading: preceding ? headingInfo(preceding) : null, separatorBeforeCards: beforeCards ? region(separator!) : null,
          unmarkedItems: items.filter(({ inList }) => !inList).length,
          examples: items.slice(0, 4).map(({ item, heading, summary, inList }) => ({ ...region(item), heading: clean(heading), headingMarkup: headingInfo(heading), summary, inList, classes: item.getAttribute("class") })),
        }];
      }).slice(0, 8),
      workspaceTitles,
      rasterCaptionPairs,
      columnHeadings,
      contentEntry,
      inputs: [...document.querySelectorAll("input,textarea,select")].filter(shown).slice(0, 23).map((el) => ({
        ...region(el), markup: el.outerHTML.slice(0, 380), nearby: clean(el.parentElement ?? el), labels: "labels" in el ? [...((el as HTMLInputElement).labels ?? [])].map(clean) : [],
      })),
    };
  });
}

/** Check the keyboard exit from an edited multiline field in its current document. */
async function editableExits(page: Page) {
  const fields = page.locator("textarea:visible:enabled:not([readonly])");
  const exits = [];
  for (let i = 0; i < Math.min(await fields.count(), 3); i++) {
    const field = fields.nth(i);
    const original = await field.inputValue({ timeout: 1_000 });
    const address = page.url();
    const markup = await field.evaluate((element) => ({ id: element.id, label: element.getAttribute("aria-label"), name: element.getAttribute("name") }));
    try {
      await field.focus({ timeout: 1_000 });
      if (!await field.evaluate((element) => document.activeElement === element)) continue;
      await page.keyboard.press("End");
      await page.keyboard.insertText(" loep");
      const receivedInput = await field.inputValue({ timeout: 1_000 }) !== original;
      const [tab] = await keyboard(page, 1);
      if (page.url() !== address) { exits.push({ markup, receivedInput, tab, shiftTab: null }); break; }
      await field.focus({ timeout: 1_000 });
      await page.keyboard.press("Shift+Tab");
      const shiftTab = await page.evaluate(() => ({ id: document.activeElement?.id, tag: document.activeElement?.localName, url: location.href }));
      exits.push({ markup, receivedInput, tab, shiftTab });
    } finally {
      if (page.url() === address) await field.fill(original, { timeout: 1_000 }).catch(() => undefined);
    }
  }
  return exits;
}

const readOnlySearch = "input[type=search][hx-get]:visible,input[role=searchbox][hx-get]:visible";

/** Confirm the initial results are present after a fresh load, before comparing their layout. */
async function waitForSearchCards(page: Page) {
  const field = page.locator(readOnlySearch).first();
  if (!await field.count()) return;
  const scope = await field.evaluate((element) => element.closest("[hx-target]")?.getAttribute("hx-target"));
  if (scope && /^#[\w-]+$/.test(scope)) await page.locator(`${scope} article h3:visible,${scope} article h2:visible`).first()
    .waitFor({ state: "visible", timeout: 1_500 }).catch(() => undefined);
}

/** Record visible literal web addresses whose actual anchor destination is different. */
function differentlyLinkedAddresses(page: Page) {
  return page.evaluate(() => {
    const { describe } = (window as unknown as { __loep: { describe: (element: Element) => { path: string[] } } }).__loep;
    return [...document.querySelectorAll<HTMLAnchorElement>("a[href]")].flatMap((element) => {
      const displayed = element.innerText.trim().replace(/[\r\n]/g, "");
      if (!/^https?:\/\/\S+$/i.test(displayed) || !URL.canParse(displayed) || !element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return [];
      const expected = new URL(displayed);
      const actual = URL.parse(element.href);
      if (!actual || expected.href === actual.href) return [];
      const context = element.closest<HTMLElement>("article,p,li,dt,dd,section");
      return [{ path: describe(element).path, displayed, destination: actual.href, title: element.getAttribute("title"), ariaLabel: element.getAttribute("aria-label"),
        labelledBy: element.getAttribute("aria-labelledby"), describedBy: element.getAttribute("aria-describedby"), context: context?.innerText.trim().slice(0, 330) ?? null }];
    }).slice(0, 50);
  });
}

async function tabToControl(page: Page, target: Locator) {
  const previous = await target.evaluate((node, selector) => {
    const stops = [...document.querySelectorAll<HTMLElement>(selector)].filter((element) => element.tabIndex >= 0
      && !element.matches(":disabled") && element.checkVisibility() && element.getBoundingClientRect().height > 0);
    const index = stops.indexOf(node as HTMLElement);
    const control = index > 0 ? stops[index - 1] : undefined;
    control?.focus();
    return control && document.activeElement === control ? control.textContent?.trim().replace(/\s+/g, " ").slice(0, 110) || control.localName : null;
  }, focusControls, { timeout: 550 });
  if (previous === null) return null;
  await page.keyboard.press("Tab");
  return await target.evaluate((node) => document.activeElement === node, undefined, { timeout: 550 }) ? previous : null;
}

/** Use the keyboard on a local navigation control that removes query parameters without submitting a form. */
async function queryResetNavigation(page: Page) {
  if (!new URL(page.url()).search) return null;
  const controls = page.locator("button[type=button][onclick]:visible");
  const candidate = await controls.evaluateAll((elements) => {
    const before = new URL(location.href);
    for (const [index, element] of elements.entries()) {
      const effect = /^\s*(?:window\.)?location(?:\.href)?\s*=\s*(['"])([^'"\r\n]+)\1\s*;?\s*$/.exec(element.getAttribute("onclick") ?? "");
      if (!effect) continue;
      const destination = URL.parse(effect[2]!.replaceAll("\\/", "/"), before);
      if (!destination || destination.origin !== before.origin || destination.pathname !== before.pathname || destination.searchParams.size >= before.searchParams.size
        || [...destination.searchParams].some(([name, value]) => !before.searchParams.getAll(name).includes(value))) continue;
      return { index, label: (element as HTMLButtonElement).innerText.trim().slice(0, 100), before: before.href, expected: destination.href,
        removedParameters: [...new Set(before.searchParams.keys())].filter((name) => !destination.searchParams.has(name)) };
    }
    return null;
  });
  if (!candidate) return null;
  const previous = await tabToControl(page, controls.nth(candidate.index));
  if (previous === null) return { ...candidate, reachedByTab: false, destinationReached: false };
  const navigation = page.waitForURL((url) => url.href === candidate.expected, { waitUntil: "domcontentloaded", timeout: 3_000 }).then(() => true, () => false);
  await page.keyboard.press("Enter");
  const reached = await navigation;
  return { ...candidate, reachedByTab: true, previous, key: "Enter", destinationReached: reached, actual: page.url(), width: page.viewportSize()?.width };
}

async function focusedPaginationTarget(page: Page, link: Locator) {
  const box = await link.evaluate((node) => {
    const { x, y, width, height } = node.getBoundingClientRect();
    const { describe } = (window as unknown as { __loep?: { describe: (element: Element) => { path: string[] } } }).__loep ?? {};
    const hit = document.elementFromPoint(x + width / 2, y + height / 2);
    return { width, height, path: describe?.(node).path, hitsCentre: !!hit && node.contains(hit) };
  }, undefined, { timeout: 550 });
  const measured = box.path && (box.width < 24 || box.height < 24) ? await targetSize(page, box.path).catch(() => null) : null;
  return { ...box, measured };
}

/** Follow standard pagination links reached by Tab in a read-only result list. */
async function initialPagination(page: Page) {
  const field = page.locator(readOnlySearch).first();
  if (!await field.count()) return null;
  const selector = await field.evaluate((element) => element.closest("[hx-target]")?.getAttribute("hx-target") ?? "");
  if (!/^#[\w-]+$/.test(selector)) return null;
  const root = page.locator(selector).first();
  if (!await root.count()) return null;
  const heading = root.locator("h1,h2,h3,[role=heading]").first();
  const result = await heading.innerText({ timeout: 500 }).catch(() => null);
  if (!result) return null;
  const address = page.url();
  const anchors = 'nav a[rel~="previous"][href],nav a[rel~="prev"][href],nav a[rel~="next"][href]';
  const targets = await root.locator(anchors).evaluateAll((links) => links.flatMap((node, index) => {
    if (!(node instanceof HTMLAnchorElement) || node.tabIndex < 0 || !node.checkVisibility() || node.getBoundingClientRect().height > 2
      || node.origin !== location.origin) return [];
    const { width, height } = node.getBoundingClientRect();
    const { clip, clipPath, pointerEvents } = getComputedStyle(node);
    return [{ index, text: node.textContent?.trim().replace(/\s+/g, " "), href: node.href, width, height, clip, clipPath, pointerEvents }];
  }).slice(0, 3));
  const trials = [];
  for (const target of targets) {
    const link = root.locator(anchors).nth(target.index);
    try {
      if (page.url() !== address) await page.goto(address, { waitUntil: "domcontentloaded", timeout: 5_000 });
      if (await link.evaluate((node) => (node as HTMLAnchorElement).href, undefined, { timeout: 550 }) !== target.href) continue;
      const previous = await tabToControl(page, link);
      if (previous === null) continue;
      const focusedTarget = await focusedPaginationTarget(page, link);
      const changed = page.waitForURL((next) => next.href !== address, { waitUntil: "domcontentloaded", timeout: 1_000 }).catch(() => undefined);
      await page.keyboard.press("Enter");
      await changed;
      const after = await heading.innerText({ timeout: 550 }).catch(() => null);
      trials.push({ ...target, previous, focusedHeight: focusedTarget.height, focusedTarget, opened: page.url(), result: after });
    } catch { /* Leave a route out when the focused link could not be verified. */ }
  }
  return trials.length ? { address, result, width: page.viewportSize()?.width, trials } : null;
}

/** Only type into explicitly read-only search interfaces. This probe does not submit forms. */
async function searchUpdates(page: Page, terms: readonly string[], oneTerm = false, env?: Env) {
  const field = page.locator(readOnlySearch).first();
  if (!await field.count()) return [];
  const selector = await field.getAttribute("hx-target") || await field.evaluate((element) => element.closest("[hx-target]")?.getAttribute("hx-target") ?? "");
  if (!/^#[\w-]+$/.test(selector)) return [];
  const related = page.locator(selector).first();
  if (!await related.count()) return [];
  const read = () => related.evaluate((root) => {
    const active = document.activeElement;
    const heading = root.querySelector<HTMLElement>("h1,h2,h3,[role=heading]");
    const activeSearch = [...document.querySelectorAll<HTMLInputElement>('input[type="search"][hx-get],input[role="searchbox"][hx-get]')]
      .find((element) => element.checkVisibility({ visibilityProperty: true }) && element.getClientRects().length > 0);
    const starter = root.querySelector<HTMLElement>("article,[role=listitem],li");
    const semanticOrder = [
      { kind: "search", element: activeSearch?.closest<HTMLElement>("form,[role=search]") ?? activeSearch },
      { kind: "results-heading", element: heading },
      { kind: "first-result", element: starter },
    ].flatMap(({ kind, element }) => element ? [{ kind, element }] : []);
    semanticOrder.sort((a, b) => a.element.compareDocumentPosition(b.element) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
    const order = semanticOrder.map(({ kind, element }) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return { kind, id: element.id, tag: element.tagName.toLowerCase(), role: element.getAttribute("role"), text: (element.getAttribute("aria-label") ?? element.innerText).trim().slice(0, 100),
        left: Math.round(x + scrollX), top: Math.round(y + scrollY), width: Math.round(width), height: Math.round(height) };
    });
    const live = (element: Element) => (element.getAttribute("aria-live") ?? "").toLowerCase();
    const isStatus = (element: Element) => /^(status|alert|log)$/.test(element.getAttribute("role") ?? "") || /^(polite|assertive)$/.test(live(element));
    const contexts = [];
    for (let ancestor: Element | null = heading ?? root; ancestor; ancestor = ancestor.parentElement) if (isStatus(ancestor)) contexts.push({ tag: ancestor.localName, id: ancestor.id, live: live(ancestor), role: ancestor.getAttribute("role") });
    const announcements = [...document.querySelectorAll<HTMLElement>("[aria-live],[role=status],[role=alert],[role=log]")].filter(isStatus).slice(0, 18)
      .map((element) => ({ id: element.id, role: element.getAttribute("role"), live: live(element), text: element.innerText.trim().slice(0, 350) }));
    const links = [...root.querySelectorAll<HTMLAnchorElement>("h2 a,h3 a,h4 a,article a")].slice(0, 27).map((a) => {
      const heading = a.closest<HTMLElement>("h2,h3,h4,[role=heading]");
      return { name: a.innerText.trim(), href: a.href, context: a.closest<HTMLElement>("article")?.innerText.trim().slice(0, 470),
        heading: heading?.innerText.trim().slice(0, 170) ?? null, headingMarkup: heading?.outerHTML.slice(0, 400) ?? null,
        label: a.getAttribute("aria-label"), labelledby: a.getAttribute("aria-labelledby"), describedby: a.getAttribute("aria-describedby") };
    });
    const fields = [...root.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>("input:not([type=hidden]),textarea,select")]
      .filter((element) => element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && element.getBoundingClientRect().height > 0);
    const articles = [...root.querySelectorAll<HTMLElement>("article")];
    const genericCardHeadings = articles.slice(0, 96).flatMap((article, index) => {
      const heading = article.querySelector<HTMLElement>("h2,h3,h4,[role=heading]");
      const label = heading?.innerText.trim().replace(/\s+/g, " ") ?? "";
      if (!/^(?:(?:diverse|verschillende|andere|overige|algemene|miscellaneous|various|other|general)\s+(?:downloads?|bestanden|documenten|informatie|links|files|documents|information)|downloads?|bijlagen|attachments)$/i.test(label)) return [];
      if (!heading?.checkVisibility({ visibilityProperty: true })) return [];
      const destination = heading.querySelector<HTMLAnchorElement>("a[href]")?.href ?? null;
      return [{ index: index + 1, label, destination, context: article.innerText.trim().slice(0, 500) }];
    }).slice(0, 12);
    return { document: performance.timeOrigin, url: location.href, result: heading?.innerText ?? null, title: document.title,
      width: innerWidth, focused: active?.id || active?.localName, live: contexts, announcements, links, order,
      fields: { count: fields.length, examples: fields.slice(0, 18).map((element) => ({
        id: element.id || null, type: element.type, name: element.name, autocomplete: element.getAttribute("autocomplete"), label: element.getAttribute("aria-label"),
        labelledBy: element.getAttribute("aria-labelledby"), labels: [...(element.labels ?? [])].map((label) => label.innerText.trim().slice(0, 150)),
      })) },
      cardCount: articles.length, genericCardHeadings,
      articles: articles.slice(0, 6).map((article) => ({
        parent: article.parentElement?.localName ?? "", role: article.parentElement?.getAttribute("role"),
        title: article.querySelector<HTMLElement>("h2,h3,h4,[role=heading]")?.innerText.trim().slice(0, 140),
        destination: article.querySelector<HTMLAnchorElement>("h2 a,h3 a,h4 a,[role=heading] a")?.href ?? null,
        text: article.innerText.trim().slice(0, 1_100), lists: article.querySelectorAll("ul,ol,[role=list]").length,
        descriptions: [...article.querySelectorAll<HTMLElement>("dd,p")].slice(0, 4).map((element) => ({
          tag: element.localName, text: element.innerText.trim().slice(0, 800), lists: element.querySelectorAll("ul,ol,[role=list]").length,
        })),
      })),
      pagination: [...root.querySelectorAll<HTMLAnchorElement>("nav a[href]")].slice(0, 6).map((link) => {
        const { width, height } = link.getBoundingClientRect();
        const { clip, clipPath, pointerEvents } = getComputedStyle(link);
        return { text: link.innerText.trim(), name: link.getAttribute("aria-label"), href: link.getAttribute("href"), tabIndex: link.tabIndex, width, height, clip, clipPath, pointerEvents };
      }),
    };
  });
  const before = await read();
  const cardOrder = async () => {
    const articles = related.locator("article:visible");
    const reading = await articles.evaluateAll((elements) => {
      const groups = new Map<string, { tags: string[]; visualOrder: number[]; count: number }>();
      const rows = elements.slice(0, 96).map((article, cardIndex) => {
        const visible = [...article.querySelectorAll<HTMLElement>("h2,h3,h4,[role=heading],dt,dd,p")]
          .filter((element) => element.checkVisibility({ visibilityProperty: true }) && element.getBoundingClientRect().height > 0);
        const dom = visible.slice(0, 12).map((element, index) => {
          const { left, top } = element.getBoundingClientRect();
          return { index, tag: element.localName, text: cardIndex < 6 ? element.innerText.trim().slice(0, 220) : "", left: Math.round(left), top: Math.round(top) };
        });
        const visualOrder = [...dom].sort((a, b) => a.top - b.top || a.left - b.left).map(({ index }) => index);
        const tags = dom.map(({ tag }) => tag);
        const key = JSON.stringify([tags, visualOrder]);
        const group = groups.get(key) ?? { tags, visualOrder, count: 0 };
        group.count++;
        groups.set(key, group);
        return { index: cardIndex, top: Math.round(article.getBoundingClientRect().top), dom, visualOrder };
      });
      return { count: elements.length, measured: rows.length, patterns: [...groups.values()].sort((a, b) => b.count - a.count), examples: rows.slice(0, 6) };
    });
    const cards = await Promise.all(reading.examples.map(async (row) => ({ ...row,
      accessibility: (await articles.nth(row.index).ariaSnapshot({ timeout: 850 }).catch(() => "")).slice(0, 1_650),
    })));
    return { coverage: { cardsPresent: reading.count, compared: reading.measured, patterns: reading.patterns }, cards };
  };
  const initialCardOrder = before.articles.length ? await cardOrder().catch(() => null) : null;
  const original = await field.inputValue();
  type PaginationTrial = { link: string; href: string; focused: boolean; focusedTarget: Awaited<ReturnType<typeof focusedPaginationTarget>>; opened: string; results: string | null };
  const examples = [];
  try {
    let previous = before;
    const planned = terms.length ? terms.slice(0, oneTerm ? 1 : 2) : ["data"];
    for (const term of new Set(oneTerm ? planned : [...planned, SEARCH_NONE])) {
      const inputAt = await page.evaluate(() => performance.now());
      const replacement = page.evaluate((selector) => new Promise<boolean>((resolve) => {
        const deadline = AbortSignal.timeout(1_250);
        const complete = (changed: boolean) => {
          deadline.removeEventListener("abort", expired);
          document.removeEventListener("htmx:afterSwap", observe);
          resolve(changed);
        };
        const observe = (event: Event) => {
          const target = (event as CustomEvent<{ target?: Element }>).detail?.target;
          if (target instanceof Element && target.matches(selector)) complete(true);
        };
        const expired = () => complete(false);
        document.addEventListener("htmx:afterSwap", observe);
        deadline.addEventListener("abort", expired, { once: true });
      }), selector).catch(() => false);
      await field.fill(term, { timeout: 1_000 });
      const resultReplaced = await replacement;
      const after = await read();
      if (resultReplaced || previous.result !== after.result || after.url !== previous.url || JSON.stringify(after.articles) !== JSON.stringify(previous.articles)) {
        const timing = await call<Pick<TimeLimitProbe, "elapsedMs" | "timers" | "dropped" | "metaRefresh">>(page, "timerReport").catch(() => null);
        const outputTiming = timing ? {
          elapsedMs: Math.max(0, Math.round(timing.elapsedMs - (after.document === previous.document ? inputAt : 0))),
          dropped: timing.dropped, metaRefresh: timing.metaRefresh,
          timersStartedAfterInput: timing.timers.filter(({ startedAtMs }) => after.document !== previous.document || startedAtMs >= inputAt),
        } : null;
        const zoomedText = after.articles.length ? await clippedTextAtZoom(page, env).catch(() => null) : null;
        const resultCardOrder = after.articles.length ? await cardOrder().catch(() => null) : null;
        const outputTargets = [];
        let outputReflow;
        const viewport = page.viewportSize();
        if (viewport) {
          try {
            for (const width of new Set([viewport.width, 320])) {
              if (width !== viewport.width) await page.setViewportSize({ width, height: viewport.height });
              const targets = await targetsInContainer(page, selector).catch(() => null);
              if (targets) outputTargets.push({ width, ...targets });
              if (width === 320) {
                const reading = await layout(page, selector).catch(() => null);
                if (reading) outputReflow = { width, scrollWidth: reading.scrollWidth, scrollX: reading.scrollX, outside: reading.offscreen };
              }
            }
          } finally {
            if (page.viewportSize()?.width !== viewport.width) await page.setViewportSize(viewport);
          }
        }
        const searchFieldStops = [];
        if (after.url === page.url()) {
          for (const key of ["Tab", "Shift+Tab"]) {
            try {
              await field.focus({ timeout: 600 });
              if (!await field.evaluate((element) => element === document.activeElement)) continue;
              await page.keyboard.press(key);
              const focus = await page.evaluate(() => {
                const element = document.activeElement;
                return element ? { id: element.id, tag: element.localName, text: element.getAttribute("aria-label") || (element as HTMLElement).innerText?.trim().slice(0, 90) } : null;
              });
              searchFieldStops.push({ key, focus });
            } catch { /* The other measurement of this search state remains available. */ }
          }
        }
        const outputControls = related.locator(`:is(${focusControls}):visible:not(:disabled):not([tabindex^="-"])`);
        const controlCount = await outputControls.count();
        const firstControl = outputControls.first();
        let outputKeyboard;
        if (controlCount && page.url() === after.url && await firstControl.focus({ timeout: 800 }).then(() => true, () => false)) {
          const focused = await firstControl.evaluate((control) => control === document.activeElement, undefined, { timeout: 800 }).catch(() => false);
          if (focused && page.url() === after.url) {
            await page.keyboard.press("Shift+Tab");
            const reverseLeft = await related.evaluate((root) => !root.contains(document.activeElement), undefined, { timeout: 800 }).catch(() => null);
            const steps = page.url() === after.url ? await keyboard(page, Math.min(24, controlCount + 3), selector).catch(() => []) : [];
            outputKeyboard = { controlCount, reverseLeft, steps, addressAfter: page.url() };
          }
        }
        examples.push({ term, before: previous, after, resultReplaced, searchFieldStops, outputTargets, outputReflow, outputTiming, outputKeyboard, sameDocument: previous.document === after.document, paginationTrials: [] as PaginationTrial[], zoomedText,
          initialCardOrder: examples.length ? undefined : initialCardOrder?.cards, initialCardCoverage: examples.length ? undefined : initialCardOrder?.coverage,
          resultCardOrder: resultCardOrder?.cards ?? [], resultCardCoverage: resultCardOrder?.coverage });
      }
      previous = after;
    }
    for (const example of [examples.at(0), examples.at(-1)].filter((entry, index, entries) => entry && entries.indexOf(entry) === index)) {
      if (!example || !example.after.result) continue;
      for (const [index, target] of example.after.pagination.entries()) {
        const address = target.href ? URL.parse(target.href, example.after.url) : null;
        if (!address || address.origin !== new URL(before.url).origin || target.tabIndex < 0 || target.height > 2) continue;
        try {
          if (page.url() !== before.url) await page.goto(before.url, { waitUntil: "domcontentloaded", timeout: 4_000 });
          await field.fill(example.term, { timeout: 800 });
          await page.waitForFunction(({ selector, text }) => document.querySelector(selector)?.querySelector<HTMLElement>("h1,h2,h3,[role=heading]")?.innerText === text,
            { selector, text: example.after.result }, { timeout: 1_250 });
          const link = related.locator("nav a[href]").nth(index);
          if (await link.getAttribute("href", { timeout: 550 }) !== target.href) continue;
          if (await tabToControl(page, link) === null) continue;
          const focusedTarget = await focusedPaginationTarget(page, link);
          const changed = page.waitForURL((next) => next.href !== example.after.url, { waitUntil: "domcontentloaded", timeout: 1_000 }).catch(() => undefined);
          await page.keyboard.press("Enter");
          await changed;
          const results = await related.locator("h1,h2,h3,[role=heading]").first().innerText({ timeout: 550 }).catch(() => null);
          example.paginationTrials.push({ link: target.name || target.text, href: address.href, focused: true, focusedTarget, opened: page.url(), results });
        } catch { /* The uncompleted link trial leaves the observed search result intact. */ }
        if (example.paginationTrials.length === 2) break;
      }
    }
  } finally {
    await field.fill(original, { timeout: 1_000 }).catch(() => undefined);
  }
  return examples;
}

/** Reuse the page already open for the content probes. Each attempted control gets before and after evidence. */
export async function interactionTrials(page: Page, url: string, searchTerms: readonly string[] = [], proof?: { run: string; page: string; checkAfterReset?: boolean }, env?: Env) {
  if (page.url() !== url) await page.goto(url, { waitUntil: "domcontentloaded" });
  const openedUrl = page.url();
  await page.setViewportSize({ width: 1280, height: 800 });
  await waitForSearchCards(page);
  const structure = await regionStructure(page);
  const literalAddresses = await differentlyLinkedAddresses(page).catch(() => []);
  const metadataLinks = await metadataLinkReadings(page).catch(() => []);
  const searchWide = await searchEntryPoints(page).catch(() => []);
  const wideHelp = await visibleHelpOrder(page);
  const hasCards = structure.articles.length > 0 || structure.cardCollections.length > 0;
  const textSpacing: ({ state: string; url?: string } & Awaited<ReturnType<typeof compareTextSpacing>>)[] = [];
  let titleLayoutPicture;
  const workspace = structure.workspaceTitles.some(({ formLabels, pageHeadings }) => formLabels.length > 0 && !pageHeadings.length);
  const repeatedTopHeading = structure.headings.filter(({ tag }) => tag === "h1").length > 1 && structure.headings.some(({ tag, insideHeader }) => tag === "h1" && insideHeader);
  if (proof && (workspace || repeatedTopHeading)) {
    const bytes = await page.screenshot({ animations: "disabled", clip: { x: 0, y: 0, width: 1280, height: 410 }, timeout: 1_500 }).catch(() => null);
    if (bytes) {
      const path = join("interaction-evidence", `${proof.page}-title-layout.png`);
      await writeFileAtomic(join(proof.run, path), bytes);
      titleLayoutPicture = { path, sha256: sha256(bytes), workspace, repeatedTopHeading };
    }
  }
  const selectedTabs = await page.locator('[role="tab"][aria-selected="true"][aria-controls]:visible').evaluateAll((elements) =>
    elements.slice(0, 6).flatMap((element) => {
      const target = element.getAttribute("aria-controls");
      if (!target || !document.getElementById(target)) return [];
      const escaped = CSS.escape(target);
      return [{ selector: '[role="tab"][aria-selected="true"][aria-controls=' + escaped + ']', panel: '#' + escaped }];
    }));
  const initialPanels = await Promise.all(selectedTabs.map(async ({ selector, panel }) => {
    const reading = await inspect(page, panel, selector);
    const snapshot = reading.panel?.shown ? await page.locator(panel).ariaSnapshot({ timeout: 850 }).catch(() => "") : "";
    return { ...reading, panelAccessibility: snapshot.split("\n")[0] ?? null };
  }));
  const filterNames = await filterFieldNames(page, ["light", "dark"], 12, proof).catch(() => []);
  if (page.url() !== openedUrl) await page.goto(url, { waitUntil: "domcontentloaded", timeout: 6_000 });
  const discovered = await actions(page, "html", true);
  const found = discovered.filter(({ selectedTab }) => !selectedTab);
  const tabActions = discovered.filter(({ type }) => type === "tab").slice(0, 20);
  const initialTabControls = tabActions.length ? await page.evaluate((tabs) => tabs.flatMap(({ path, label, scope, selectedTab }) => {
    const tab = document.querySelector<HTMLElement>(path);
    if (!tab) return [];
    const role = tab.getAttribute("role");
    const tabIndex = tab.getAttribute("tabindex");
    let focusReached = null;
    if (role !== "tab" && tab.tabIndex < 0 && tabIndex === null) {
      const previous = document.activeElement;
      tab.focus({ preventScroll: true });
      focusReached = tab === document.activeElement;
      if (focusReached && previous !== tab) {
        tab.blur();
        if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
      }
    }
    return [{ path, label, scope, tag: tab.localName, role, groupRole: tab.closest('[role="tablist"],.tabs')?.getAttribute("role") ?? null,
      selected: tab.getAttribute("aria-selected"), visuallySelected: !!selectedTab, tabIndex, focusReached }];
  }), tabActions).catch(() => []) : [];
  const moderateDocument = await page.evaluate(() => document.getElementsByTagName("*").length < 1_500);
  const variants = new Map<string, number>();
  const trials: (NonNullable<Awaited<ReturnType<typeof measureAction>>> | { action: Action; error: string })[] = [];
  const openedHover: ({ label: string; panel: string | null; width?: number } & Awaited<ReturnType<typeof openedPanelHover>>)[] = [];
  const openedZoom: { label: string; panel: string; reading: NonNullable<Awaited<ReturnType<typeof openedContentAtZoom>>> }[] = [];
  let attempts = 0;
  let testedFilterInput = false;
  let comparedFilterPair = false;
  let measuredChoiceLayouts = 0;
  const choiceResize: { action: Action; url: string; reading: NonNullable<Awaited<ReturnType<typeof clippedTextAtZoom>>> }[] = [];
  const tried = new Set<string>();
  const attempt = async (item: Action, nested = false): Promise<void> => {
    if (attempts >= 15 || tried.has(item.path)) return;
    tried.add(item.path);
    attempts++;
    try {
      const reading = await measureAction(page, item, moderateDocument);
      if (!reading) return;
      trials.push(reading);
      const newPanel = !reading.before.panel?.shown || reading.before.panel?.id !== reading.after.panel?.id;
      if (moderateDocument && newPanel && reading.after.panel?.shown && ["tab", "toggle"].includes(item.type) && page.url() === openedUrl && textSpacing.length < 3) {
        const spacing = await compareTextSpacing(page, true, true).catch(() => null);
        if (spacing) textSpacing.push({ state: `na activering van ‘${item.label}’`, url: page.url(), ...spacing });
      }
      if (item.type === "choice" && page.url() !== openedUrl && new URL(page.url()).origin === new URL(openedUrl).origin && measuredChoiceLayouts < 2) {
        measuredChoiceLayouts++;
        await waitForSearchCards(page);
        const size = await clippedTextAtZoom(page, env).catch(() => null);
        if (size) choiceResize.push({ action: item, url: page.url(), reading: size });
        if (hasCards) {
          const spacing = await compareTextSpacing(page, true, false).catch(() => null);
          if (spacing?.clippedText.length) textSpacing.push({ state: `na activering van ‘${item.label}’`, url: page.url(), ...spacing });
        }
      }
      if (page.url() === openedUrl && !nested && item.type === "toggle") {
        const area = reading.after.panel?.id ? `[id=${JSON.stringify(reading.after.panel.id)}]` : item.scope;
        const children = () => actions(page, area).then((entries) => entries.filter(({ path }) => path !== item.path)).catch(() => []);
        const more = (await children()).find(({ label }) => /^(meer|more)\b/i.test(label));
        if (more) {
          await attempt(more, true);
          const less = (await children()).find(({ label }) => /^(minder|less)\b/i.test(label));
          if (less) await attempt(less, true);
        }
        const panel = page.locator(area).first();
        const field = panel.locator("input[type=search]:visible,input[placeholder]:visible").first();
        if (await field.count()) {
          if (!testedFilterInput) {
            reading.filtered = await filteredChoices(page, panel, field).catch(() => null);
            testedFilterInput = reading.filtered !== null;
          }
          reading.fields = await editSearchFields(page, field).catch(() => null);
        }
        const [first] = (await children()).filter(({ type }) => type === "choice");
        if (first) await attempt(first, true);
        if (first && !comparedFilterPair && hasCards && !new URL(openedUrl).search && page.url() === openedUrl && attempts < 14) {
          comparedFilterPair = true;
          if (!await panel.isVisible()) await page.locator(item.path).first().press("Enter", { timeout: 850 }).catch(() => undefined);
          if (await panel.isVisible()) {
            const further = (await children()).find(({ type, label }) => type === "toggle" && /^(meer|more)\b/i.test(label));
            if (further) await page.locator(further.path).first().press("Enter", { timeout: 850 }).catch(() => undefined);
            if (page.url() === openedUrl) {
              const choices = (await children()).filter(({ type, label }) => type === "choice" && label !== first.label);
              const alternate = choices.find(({ label }) => !/^https?:\/\//i.test(label) && /\([2-5]\)$/.test(label)) ?? choices[0];
              if (alternate) await attempt(alternate, true);
            }
          }
        }
      }
      if (proof && moderateDocument && !nested && page.url() === openedUrl && openedHover.length < 3 && reading.panelActivity) {
        const id = reading.after.panel?.id;
        if (!id || !filterNames.some(({ panel }) => panel === id)) {
          const container = id ? page.locator(`[id=${JSON.stringify(id)}]`) : page.locator(item.path).locator("xpath=parent::details[@open]");
          if (await container.isVisible()) {
            const hover = await openedPanelHover(page, container, proof, 4).catch(() => null);
            if (hover) openedHover.push({ label: item.label, panel: id ?? null, width: page.viewportSize()?.width, ...hover });
          }
        }
      }
      const panel = reading.after.panel?.id;
      if (moderateDocument && !nested && panel && newPanel && reading.after.panel?.shown && openedZoom.length < 3 && page.url() === openedUrl) {
        const zoom = await openedContentAtZoom(page, page.locator(`[id=${JSON.stringify(panel)}]`)).catch(() => null);
        if (zoom) openedZoom.push({ label: item.label, panel, reading: zoom });
      }
      if (page.url() !== openedUrl) await page.goto(url, { waitUntil: "domcontentloaded", timeout: 6_000 });
    } catch (error) {
      trials.push({ action: item, error: cleanError(error) });
      if (page.url() !== openedUrl) await page.goto(url, { waitUntil: "domcontentloaded", timeout: 6_000 }).catch(() => undefined);
    }
  };
  for (const item of found) {
    const name = item.type === "toggle" ? item.type + "|" + item.scope : item.type;
    const count = variants.get(name) ?? 0;
    if (count >= (item.type === "choice" ? 2 : 5)) continue;
    variants.set(name, count + 1);
    if (page.url() !== openedUrl) break;
    await attempt(item);
  }
  if (attempts) await page.goto(url, { waitUntil: "domcontentloaded", timeout: 6_000 });
  const queryReset = await queryResetNavigation(page).catch(() => null);
  const resetSearches = queryReset?.destinationReached && proof?.checkAfterReset !== false
    ? await searchUpdates(page, searchTerms, true, env).catch(() => []) : [];
  if (page.url() !== openedUrl) await page.goto(url, { waitUntil: "domcontentloaded", timeout: 6_000 });
  const pagination = await initialPagination(page).catch(() => null);
  if (pagination || page.url() !== openedUrl) await page.goto(url, { waitUntil: "domcontentloaded", timeout: 6_000 });
  const searches = await searchUpdates(page, searchTerms, false, env).catch(() => []);
  if (searches.length) await page.goto(url, { waitUntil: "domcontentloaded", timeout: 6_000 });
  const exits = await editableExits(page).catch(() => []);
  if (page.url() !== openedUrl) await page.goto(url, { waitUntil: "domcontentloaded", timeout: 6_000 });
  if (hasCards) await waitForSearchCards(page);
  if (moderateDocument || hasCards || await page.locator(placeholderSelector).first().count()) {
    const reading = await compareTextSpacing(page, moderateDocument || hasCards, moderateDocument, true).catch(() => null);
    if (reading) textSpacing.push({ state: "begintoestand", ...reading });
    if (reading?.placeholderClipping.length) {
      const dropdown = await navigationDropdownLanguage(page, () => compareTextSpacing(page, false, false).catch(() => null)).catch(() => []);
      for (const { open, measurement } of dropdown) if (measurement) textSpacing.push({ state: `met het menu ‘${open.name}’ geopend`, ...measurement });
      const code = page.locator("pre[tabindex]:visible,code[tabindex]:visible,pre button[type=button]:visible,[class*=highlight i] button[type=button]:visible").first();
      if (await code.count() && await tabToControl(page, code).catch(() => null)) {
        const name = await code.getAttribute("aria-label") ?? "eerste codevoorbeeld";
        const withFocusedCode = await compareTextSpacing(page, false, false).catch(() => null);
        if (withFocusedCode) textSpacing.push({ state: `met focus op ‘${name}’ bij het codevoorbeeld`, ...withFocusedCode });
      }
    }
  }
  await page.setViewportSize({ width: 320, height: 800 });
  // Start the narrow tab tests without a panel left open by an earlier interaction.
  const openedOtherPanel = trials.some((trial) => "after" in trial && trial.action.type !== "tab" &&
    !trial.before.panel?.shown && trial.after.panel?.shown);
  if (openedOtherPanel && await page.getByRole("tab").first().count()) {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 6_000 });
  }
  const searchNarrow = searchWide.some(({ shown }) => shown) ? await searchEntryPoints(page).catch(() => null) : null;
  const narrow = await layout(page);
  const narrowHelp = await visibleHelpOrder(page);
  const rootTableReflow = await tableScrollReflow(page, narrow).catch(() => null);
  const reflowText = await compareReflowText(page, narrow, hasCards, env).catch(() => null);
  const narrowFilterNames = await filterFieldNames(page, ["light"], 12, proof).catch(() => []);
  const searchHiddenAt320 = searchNarrow !== null && !searchNarrow.some(({ shown }) => shown);
  const shiftedTargets: Awaited<ReturnType<typeof shiftedNavigationTargets>> = await shiftedNavigationTargets(page, searchHiddenAt320).catch(() => []);
  if (shiftedTargets.some(({ beforeControls, afterControls }) => beforeControls.length || afterControls.length) && page.url() === openedUrl) {
    await page.setViewportSize({ width: 360, height: 800 });
    shiftedTargets.push(...await shiftedNavigationTargets(page).catch(() => []));
    await page.setViewportSize({ width: 320, height: 800 });
  }
  for (const { start, end, spaced } of shiftedTargets) if (spaced) textSpacing.push({ state: `na verschuiven van het hoofdmenu van ${start} naar ${end} CSS-pixels`, ...spaced });
  const narrowSpacing = await compareTextSpacing(page, moderateDocument || hasCards || shiftedTargets.some(({ activation }) => activation === "pointer"), true).catch(() => null);
  if (narrowSpacing) textSpacing.push({ state: "begintoestand", ...narrowSpacing });
  const spaced = narrowSpacing?.spaced ?? narrow;
  const narrowActions = await actions(page, "html");
  const narrowToggles = narrowActions.filter(({ type }) => type === "toggle").slice(0, 4);
  const narrowTabs = narrowActions.filter(({ type }) => type === "tab").slice(0, 5);
  const nestedNavigation = [];
  let testedNarrowChoice = false;
  let testedNarrowPair = false;
  for (const item of [...narrowTabs, ...narrowToggles]) {
    if (page.url() !== openedUrl) break;
    try {
      const reading = await measureAction(page, item, moderateDocument);
      if (!reading) continue;
      trials.push(reading);
      if (page.url() === openedUrl) nestedNavigation.push(...await nestedNavigationMenus(page, reading).catch(() => []));
      if (!testedNarrowPair && reading.after.panel?.shown && reading.after.panel.id && page.url() === openedUrl) {
        const area = `[id=${JSON.stringify(reading.after.panel.id)}]`;
        const more = (await actions(page, area)).find(({ label }) => /^(meer|more)\b/i.test(label));
        if (more) {
          testedNarrowPair = true;
          const expanded = await measureAction(page, more);
          if (expanded) trials.push(expanded);
          if (page.url() === openedUrl) {
            const less = (await actions(page, area)).find(({ label }) => /^(minder|less)\b/i.test(label));
            const contracted = less ? await measureAction(page, less) : null;
            if (contracted) trials.push(contracted);
          }
        }
      }
      if (!testedNarrowChoice && reading.after.panel?.id && page.url() === openedUrl) {
        const [choice] = (await actions(page, `[id=${JSON.stringify(reading.after.panel.id)}]`)).filter(({ type }) => type === "choice");
        if (choice) {
          testedNarrowChoice = true;
          const selection = await measureAction(page, choice);
          if (selection) trials.push(selection);
          if (page.url() !== openedUrl) await page.goto(url, { waitUntil: "domcontentloaded", timeout: 6_000 });
        }
      }
    } catch (error) {
      trials.push({ action: item, error: cleanError(error) });
    }
  }
  if (narrowSpacing?.movedText.length && page.url() === openedUrl) {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 6_000 });
    await page.setViewportSize({ width: 360, height: 800 });
    const menu = (await actions(page, "html")).find(({ type, label }) => type === "toggle" && /navigation|navigatie|menu/i.test(label));
    if (menu) {
      const button = page.locator(menu.path).first();
      const activated = await button.press("Enter", { timeout: 850 }).then(() => true, () => false);
      const reading = activated && page.url() === openedUrl ? await compareTextSpacing(page, false, true).catch(() => null) : null;
      if (reading) textSpacing.push({ state: `na Enter op ‘${menu.label}’`, ...reading });
    }
  }
  return { openedUrl, discovered: found.length, attempts, trials, openedHover, openedZoom, searches, resetSearches, pagination, queryReset, exits, structure, narrow, helpOrder: [wideHelp, narrowHelp], rootTableReflow, reflowText, spaced, textSpacing, filterNames, narrowFilterNames, nestedNavigation, shiftedTargets, initialPanels, initialTabControls, choiceResize, titleLayoutPicture, metadataLinks, literalAddresses,
    searchEntryPoints: searchNarrow ? { wide: searchWide, narrow: searchNarrow } : null };
}
