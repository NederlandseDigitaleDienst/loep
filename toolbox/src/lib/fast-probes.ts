import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { DomUtils, parseDocument } from "htmlparser2";
import type { Locator, Page } from "playwright";
import { editSearchFields, expandedNavigation, navigationDropdownLanguage, navigationOrder } from "./fast-interaction.ts";
import { PNG } from "pngjs";
import { launchBrowser } from "../browser/session.ts";
import { navigationIconHover } from "../instruments/contrast.ts";
import { tabWalk } from "../instruments/keyboard.ts";
import { languageOfPieces, MIN_WORDS } from "../instruments/methods/lang.ts";
import { apiMotion, pixelMotion, renderChangeTiming } from "../instruments/methods/motion.ts";
import { downEventTargets, probeDownEvent } from "../instruments/pointer.ts";
import { collidingTargets } from "../instruments/target.ts";
import { withRaisedFontSize } from "../instruments/textsize.ts";
import type { Inventory } from "../commands/inventory.ts";
import { ModelSweep } from "../commands/modelsweep.ts";
import type { Sample } from "../commands/sample.ts";
import { replayEnv } from "../session/recipe.ts";
import { openSurface, type Surface } from "../session/surface.ts";
import { inOrder } from "./atonce.ts";
import { pageLabels, readJson, writeFileAtomic } from "./canonical.ts";
import { evidencePath, RUN_FILES, writeEvidence } from "./evidence-files.ts";
import { openedContentAtZoom } from "./fast-resize-probes.ts";
import type { TabStop } from "./rundata.ts";
import { readSiteModel } from "./sitemodel.ts";

const ORDINARY_MEDIA = new Set(["audio", "video", "object", "embed", "iframe"]);
const WEB_READ_LIMIT = 2 * 1024 * 1024;

export async function readPublicMarkup(url: string, origin: string, contentType: RegExp): Promise<string | null> {
  try {
    const parsed = new URL(url);
    if (parsed.origin !== origin) return null;
    const response = await fetch(parsed, { redirect: "manual", signal: AbortSignal.timeout(5_000) });
    if (!response.ok || !contentType.test(response.headers.get("content-type") ?? "")) {
      await response.body?.cancel();
      return null;
    }
    const reader = response.body?.getReader();
    if (!reader) return null;
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > WEB_READ_LIMIT) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks).toString("utf8");
  } catch {
    return null;
  }
}

async function stillSvg(url: string, origin: string): Promise<boolean> {
  const source = await readPublicMarkup(url, origin, /^image\/svg\+xml(?:[; ]|$)/i);
  if (!source) return false;
  const parsedSvg = parseDocument(source);
  const root = DomUtils.findOne((element) => element.name === "svg", parsedSvg.children);
  return root !== null
    && !DomUtils.findOne((element) => /^(script|animate.*|set|foreignobject|audio|video|iframe|object|embed)$/i.test(element.name)
      || Object.keys(element.attribs).some((attribute) => attribute.startsWith("on")), root.children)
    && !/animation\s*:|@keyframes/i.test(source);
}

const shorten = (text: string | undefined, limit = 200): string => (text ?? "").replace(/\s+/g, " ").trim().slice(0, limit);

export const addressHeading = (heading: string): boolean => /^(?:https?:\/\/\S+|(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/\S*)?)$/i.test(heading.trim());

export function contentDirections(markup: ReturnType<typeof parseDocument>) {
  const main = DomUtils.findOne((element) => element.name === "main" || element.attribs.role === "main", markup.children);
  const content = DomUtils.findAll((element) => /^(h[1-6]|p|figcaption)$/.test(element.name), main?.children ?? markup.children);
  const direction = /\b(bovenste|onderste|rechter|linker|rechtsboven|linksboven|rechtsonder|linksonder|links van|rechts van|hierboven|hieronder|only in|uppermost|lowest|topmost|left of|right of|above|below|top layer|bottom layer|red button|green button|rode knop|groene knop)\b/i;
  const visualContext = /schema|grafiek|figuur|afbeelding|kaart|laag|link|knop|kolom|diagram|paneel|button|layer|figure|image|graphic|chart/i;
  const instructions: { heading: string; selector: string; text: string; figures: { src: string; alt: string; caption: string }[]; following: string[] }[] = [];
  const headings = new Map<string, { heading: string; parent: string; id: string | null; following: string }[]>();
  const outlinedParent = new Map<(typeof content)[number], string>();
  const context: { level: number; text: string }[] = [];
  const generic: { heading: string; parent: string; id: string | null; following: string; subheading: string | null; firstParagraph: string | null }[] = [];
  const addressHeadings: { heading: string; tag: string; id: string | null; surrounding: string }[] = [];
  for (const [index, node] of content.entries()) {
    const text = shorten(DomUtils.textContent(node), 850);
    if (!text) continue;
    const level = /^h([1-6])$/.exec(node.name)?.[1];
    if (level) {
      if (addressHeading(text) && addressHeadings.length < 20) {
        let container = node.parent;
        while (container && "attribs" in container && !/^(article|section|main)$/.test(container.name) && container.attribs.role !== "main") container = container.parent;
        addressHeadings.push({ heading: text.slice(0, 360), tag: node.name, id: node.attribs.id ?? null,
          surrounding: shorten(DomUtils.textContent(container ?? node.parent ?? node), 790) });
      }
      while (context.at(-1) && context.at(-1)!.level >= Number(level)) context.pop();
      const parent = context.slice(-2).map((heading) => heading.text).join(" > ");
      outlinedParent.set(node, parent);
      const following = content[index + 1];
      const row = { heading: text.slice(0, 120), parent, id: node.attribs.id ?? null, following: following && following.name === "p" ? shorten(DomUtils.textContent(following), 250) : "" };
      if (generic.length < 24 && /^(bijlage|appendix|section|deel|hoofdstuk)\s+\d+[a-z]?$/i.test(row.heading)) {
        let subheading = null;
        let firstParagraph = null;
        for (const candidate of content.slice(index + 1, index + 10)) {
          const nextLevel = /^h([1-6])$/.exec(candidate.name)?.[1];
          if (nextLevel && Number(nextLevel) <= Number(level)) break;
          const value = shorten(DomUtils.textContent(candidate), 250);
          if (nextLevel && value) subheading ??= value;
          if (candidate.name === "p" && value) firstParagraph ??= value;
          if (subheading && firstParagraph) break;
        }
        generic.push({ ...row, subheading, firstParagraph });
      }
      const key = text.toLowerCase();
      const group = headings.get(key) ?? [];
      group.push(row);
      headings.set(key, group);
      context.push({ level: Number(level), text: row.heading });
      continue;
    }
    if (!direction.test(text) || !visualContext.test(text)) continue;
    const heading = context.slice(-2).map((entry) => entry.text).join(" > ");
    const selector = node.attribs.id ? `${node.name}[id=${JSON.stringify(node.attribs.id)}]` : node.name;
    const siblings = node.parent?.children.filter((child) => "attribs" in child) ?? [];
    const at = siblings.indexOf(node);
    const neighbors = siblings.slice(Math.max(0, at - 2), at + 5);
    const nearbyFigures = DomUtils.findAll((element) => /^(img|object)$/.test(element.name), neighbors);
    const figures = nearbyFigures.slice(0, 6).map((figure) => ({
      src: shorten(figure.attribs.src ?? figure.attribs.data, 430), alt: shorten(figure.attribs.alt ?? figure.attribs["aria-label"], 360),
      caption: figure.parent && "name" in figure.parent && figure.parent.name === "figure" ? shorten(DomUtils.textContent(figure.parent), 400) : "",
    }));
    const following = siblings.slice(at + 1, at + 5).map((element) => shorten(DomUtils.textContent(element), 340)).filter(Boolean);
    instructions.push({ heading, selector, text, figures, following });
  }
  const repeated = [...headings.values()].filter((rows) => rows.length > 1 && new Set(rows.map(({ parent, following }) => `${parent}|${following}`)).size > 1)
    .sort((a, b) => Number(b.some(({ following }) => following.length > 0)) - Number(a.some(({ following }) => following.length > 0)) || b.length - a.length)
    .slice(0, 26).map((rows) => rows.slice(0, 4));
  const seriesByLabels = new Map<string, { section: string; rows: { heading: string; id: string | null; next: string; outlinedParent: string }[] }[]>();
  const sections = DomUtils.findAll((element) => /^(article|section|div)$/.test(element.name) && element.children.some((node) => "attribs" in node && node.name === "h1"), main?.children ?? markup.children);
  for (const section of sections) {
    const direct = section.children.filter((node) => "attribs" in node);
    const title = direct.find(({ name }) => name === "h1");
    const rows = direct.filter(({ name }) => /^h[2-6]$/.test(name)).slice(0, 5).map((heading) => {
      const start = direct.indexOf(heading);
      const following = direct.slice(start + 1).find((node) => /^(p|h[1-6])$/.test(node.name));
      return { heading: shorten(DomUtils.textContent(heading), 120), id: heading.attribs.id ?? null, outlinedParent: outlinedParent.get(heading) ?? "",
        next: following?.name === "p" ? shorten(DomUtils.textContent(following), 240) : "" };
    });
    if (!title || rows.length < 3 || !rows.some(({ next }) => next)) continue;
    const key = JSON.stringify(rows.slice(0, 4).map(({ heading }) => heading));
    const series = seriesByLabels.get(key) ?? [];
    series.push({ section: shorten(DomUtils.textContent(title), 160), rows });
    seriesByLabels.set(key, series);
  }
  const sectionSeries = [...seriesByLabels.values()].filter((results) => new Set(results.map(({ section }) => section)).size > 1)
    .sort((a, b) => b.length - a.length).slice(0, 10).map((results) => results.slice(0, 14));
  return { instructions: instructions.slice(0, 50), repeated, generic, sectionSeries, addressHeadings };
}

type LanguageSample = { page: string; tag: string; text: string; declared: string | null; words: number; context?: string; href?: string };

function languageSamples(markup: ReturnType<typeof parseDocument>, page: string): LanguageSample[] {
  const dateContainer = /(?:^|[\s_-])(?:lastmod|last-modified|updated)(?:[\s_-]|$)/i;
  const englishMonth = /\b(?:January|February|March|May|June|July|August|October)\s+\d{1,2},?\s+\d{4}\b/i;
  const elements = DomUtils.findAll((element) => /^(title|time|a|blockquote|q|p|li|code|h[1-6])$/.test(element.name) ||
    /^(div|span)$/.test(element.name) && dateContainer.test(element.attribs.class ?? ""), markup.children);
  return elements.flatMap((element) => {
    let declared: string | null = null;
    for (let ancestor = element; ; ) {
      if ("hidden" in ancestor.attribs || ancestor.attribs["aria-hidden"] === "true") return [];
      declared ??= ancestor.attribs.lang ?? null;
      if (!ancestor.parent || !("attribs" in ancestor.parent)) break;
      ancestor = ancestor.parent;
    }
    if (DomUtils.findOne((child) => "lang" in child.attribs, element.children)) return [];
    const raw = DomUtils.textContent(element);
    if (/^(div|span)$/.test(element.name)) {
      const date = englishMonth.exec(raw)?.[0];
      return date ? [{ page, tag: "date-phrase", text: date, declared, words: 1, context: shorten(raw, 175) }] : [];
    }
    const parts = element.name === "code"
      ? raw.split("\n").flatMap((line) => /^\s*(?:#|\/\/|--|\/\*|\*)\s+(.+)/.exec(line)?.[1] ?? [])
      : [raw, ...[...raw.matchAll(/“([^”]+)”|‘([^’]+)’|"([^"]+)"/g)].map((match) => match[1] ?? match[2] ?? match[3]!)];
    return parts.slice(0, 12).flatMap((part, index) => {
      const text = shorten(part, 240);
      const words = text.match(/\p{L}+/gu)?.length ?? 0;
      const sourceLink = !index && element.name === "a" && /(?:^|\s)(?:external|foaf:page|doc-biblioref)(?:\s|$)/i.test(element.attribs.rel ?? "");
      const tag = element.name === "code" ? "code-comment" : index ? "quotation" : sourceLink ? "source-link" : element.name;
      if (words < MIN_WORDS && !(words >= 2 && /^(title|time|q|quotation|blockquote)$/.test(tag)) && !(sourceLink && words >= 4)) return [];
      return [{ page, tag, text, declared, words, ...(sourceLink ? { context: shorten(DomUtils.textContent(element.parent ?? element), 350), href: element.attribs.href } : {}) }];
    });
  });
}

async function groupLanguageSamples(samples: LanguageSample[]) {
  const unique = new Map<string, LanguageSample & { pages: string[] }>();
  for (const sample of samples) {
    const key = JSON.stringify([sample.tag, sample.text, sample.declared]);
    const row = unique.get(key);
    if (!row) unique.set(key, { ...sample, pages: [sample.page] });
    else if (!row.pages.includes(sample.page)) row.pages.push(sample.page);
  }
  const detected = await languageOfPieces([...unique.values()]);
  const groups = new Map<string, typeof detected>();
  for (const row of detected) {
    const shortStructured = /^(title|time|date-phrase|q|quotation|blockquote|code-comment|source-link)$/.test(row.tag);
    if (row.verdict === "match" || !shortStructured && row.verdict === "cantTell" && !Object.values(row.detected).some((lang) => lang && lang !== row.declared?.toLowerCase().split("-")[0])) continue;
    const list = groups.get(row.tag) ?? [];
    list.push(row);
    groups.set(row.tag, list);
  }
  return [...groups.entries()].flatMap(([tag, rows]) => rows.sort((a, b) =>
    Number(b.verdict === "mismatch") - Number(a.verdict === "mismatch") || b.pages.length - a.pages.length).slice(0, tag === "source-link" ? 32 : 12));
}

export interface PublicSurface {
  inventoryPages: number;
  inspectedMarkup: number;
  fields: { tag: string; type: string; name: string; autocomplete: string; role: string; purpose: string; count: number; pages: number; examples: string[] }[];
  media: { tag: string; src: string; type: string; title: string; count: number; samplePages: string[]; stillSvg?: boolean }[];
  languageCandidates: Awaited<ReturnType<typeof groupLanguageSamples>>;
  structures: {
    page: string;
    language: string;
    titles: string[];
    browserTitle: string;
    browserTitleLanguage?: { own: string | null; inherited: string | null };
    emptyTableHeaders: { caption: string; headers: string[]; cellsBelow: string[] }[];
    urlLinkMarkup: { href: string; text: string; markup: string }[];
    skipLinks: { href: string; text: string; target: string | null }[];
    forms: { action: string; inputs: { tag: string; type: string; name: string; autocomplete: string; label: string }[] }[];
    figures: { src: string; alt: string | null; caption: string; labels: string; headings: string }[];
    content: ReturnType<typeof contentDirections>;
  }[];
}

export async function publicSurface(run: string, inventory: Inventory, sample: Sample, resolveSvg: boolean = true): Promise<PublicSurface> {
  const labelOf = new Map(sample.items.map((item, index) => [item.slug, pageLabels(sample.items.length)[index]!]));
  const media = new Map<string, PublicSurface["media"][number]>();
  const fields = new Map<string, PublicSurface["fields"][number] & { seen: Set<string> }>();
  const structures: PublicSurface["structures"] = [];
  const language: LanguageSample[] = [];
  let inspectedMarkup = 0;
  for (const page of inventory.pages) {
    const path = join(run, "pages", page.slug, "page.html");
    if (!existsSync(path)) continue;
    const markup = parseDocument(await readFile(path, "utf8"));
    inspectedMarkup++;
    const label = labelOf.get(page.slug);
    const tags = DomUtils.findAll((element) => ORDINARY_MEDIA.has(element.name), markup.children);
    for (const entry of tags) {
      const { type, title, src, data } = entry.attribs;
      let address = src || data || "";
      if (address) {
        try { address = new URL(address, page.url).href; } catch { /* Leave malformed addresses as recorded. */ }
      }
      const information = { tag: entry.name, src: shorten(address, 400), type: shorten(type), title: shorten(title) };
      const key = JSON.stringify(information);
      const result = media.get(key) ?? { ...information, count: 0, samplePages: [] };
      result.count++;
      if (label && !result.samplePages.includes(label)) result.samplePages.push(label);
      media.set(key, result);
    }
    for (const { name: tag, attribs } of DomUtils.findAll((element) => /^(input|textarea|select)$/.test(element.name) && !/^(hidden|submit|reset|button|image)$/i.test(element.attribs.type ?? ""), markup.children)) {
      const description = { tag, type: shorten(attribs.type), name: shorten(attribs.name), autocomplete: shorten(attribs.autocomplete),
        role: shorten(attribs.role), purpose: shorten(attribs["aria-label"] || attribs.placeholder) };
      const key = JSON.stringify(description);
      const row = fields.get(key) ?? { ...description, count: 0, pages: 0, examples: [], seen: new Set<string>() };
      row.count++;
      row.seen.add(page.url);
      if (label && !row.examples.includes(label)) row.examples.push(label);
      fields.set(key, row);
    }
    if (!label) continue;
    for (const candidate of languageSamples(markup, label)) language.push(candidate);
    const elements = DomUtils.findAll((element) => ["html", "title", "h1", "a", "form", "figure", "table"].includes(element.name), markup.children);
    const rootLanguage = elements.find((element) => element.name === "html")?.attribs.lang ?? null;
    const title = elements.find(({ name, parent }) => name === "title" && parent && "name" in parent && parent.name === "head");
    const titleParent = title?.parent;
    structures.push({
      page: label,
      content: contentDirections(markup),
      language: rootLanguage ?? "",
      titles: elements.filter((element) => element.name === "h1").map((entry) => shorten(DomUtils.textContent(entry))),
      browserTitle: title ? shorten(DomUtils.textContent(title)) : "",
      ...(title ? { browserTitleLanguage: { own: title.attribs.lang ?? null, inherited: (titleParent && "attribs" in titleParent ? titleParent.attribs.lang : undefined) ?? rootLanguage } } : {}),
      emptyTableHeaders: elements.filter(({ name }) => name === "table").flatMap((table) => {
        const headers = DomUtils.findAll((element) => element.name === "th", table.children).map((cell) => shorten(DomUtils.textContent(cell), 130));
        if (!headers.includes("")) return [];
        const caption = DomUtils.findOne((element) => element.name === "caption", table.children);
        return [{ caption: caption ? shorten(DomUtils.textContent(caption)) : "", headers, cellsBelow: DomUtils.findAll((element) => element.name === "td", table.children).slice(0, 12).map((cell) => shorten(DomUtils.textContent(cell), 160)) }];
      }).slice(0, 12),
      urlLinkMarkup: elements.flatMap((element) => {
        if (element.name !== "a" || !element.attribs.href) return [];
        const text = shorten(DomUtils.textContent(element), 250);
        return /^https?:\/\//i.test(text) ? [{ href: shorten(element.attribs.href, 350), text, markup: DomUtils.getOuterHTML(element).slice(0, 650) }] : [];
      }).slice(0, 35),
      skipLinks: elements.filter((element) => element.name === "a" && /^#.+/.test(element.attribs.href ?? "") && (/(skip|direct|overslaan|spring|naar de |ga naar|inhoud)/i.test(DomUtils.textContent(element)) || /skip/i.test(element.attribs.class ?? ""))).slice(0, 10).map((entry) => {
        const href = entry.attribs.href!;
        const id = href.slice(1);
        const target = DomUtils.findOne((element) => element.attribs.id === id, markup.children);
        return { href, text: shorten(DomUtils.textContent(entry)), target: target ? `${target.name}#${id}` : null };
      }),
      forms: elements.filter((element) => element.name === "form").slice(0, 8).map((entry) => ({
        action: shorten(entry.attribs.action),
        inputs: DomUtils.findAll((element) => /^(input|textarea|select)$/.test(element.name), entry.children).filter((element) => element.attribs.type !== "hidden").slice(0, 20).map(({name, attribs}) => ({ tag: name, type: shorten(attribs.type), name: shorten(attribs.name), autocomplete: shorten(attribs.autocomplete), label: shorten(attribs["aria-label"] || attribs.placeholder) })),
      })),
      figures: elements.filter((element) => element.name === "figure").flatMap((entry) => {
        const image = DomUtils.findOne((element) => element.name === "img" || element.name === "object", entry.children);
        if (!image) return [];
        const caption = DomUtils.findOne((element) => element.name === "figcaption", entry.children);
        const section = entry.parent;
        const index = section?.children.indexOf(entry) ?? -1;
        const nearby = section?.children.slice(Math.max(0, index - 3), index + 4) ?? [];
        return [{
          src: shorten(image.attribs.src || image.attribs.data, 400),
          alt: image.attribs.alt ?? null,
          caption: shorten(caption ? DomUtils.textContent(caption) : "", 450),
          labels: shorten(nearby.map((element) => DomUtils.textContent(element)).join(" "), 650),
          headings: shorten(nearby.filter((element) => "name" in element && /^h[1-6]$/.test(String(element.name))).map((element) => DomUtils.textContent(element)).join(" / ")),
        }];
      }).slice(0, 40),
    });
  }
  const origin = new URL(inventory.baseUrl).origin;
  const mediaEntries = [...media.values()];
  if (resolveSvg) await inOrder(mediaEntries.length, 4, async (index) => {
    const item = mediaEntries[index]!;
    if (item.tag === "object" && item.type.toLowerCase() === "image/svg+xml") item.stillSvg = await stillSvg(item.src, origin);
  });
  return { inventoryPages: inventory.pages.length, inspectedMarkup, fields: [...fields.values()].map(({ seen, ...field }) => ({ ...field, pages: seen.size })), media: mediaEntries, structures, languageCandidates: await groupLanguageSamples(language) };

}

const SHOW_TOOLTIP = "[role=tooltip],.tooltip.show,.clipboard-feedback";
const EXTRA_TOOLTIP = "span.uitleg,span.tooltip,span[data-tooltip-content]";
const INLINE_TOOLTIP_TRIGGERS = "[role=img][tabindex],[data-tooltip],span:has(> span.uitleg),span:has(> [data-tooltip-content])";
const TOOLTIPS = `[data-bs-toggle=tooltip],[data-toggle=tooltip],button[title],a[title],[aria-describedby],${INLINE_TOOLTIP_TRIGGERS}`;
const CODE_COPY = "button.td-click-to-copy,button.copy-code-btn,button.btn-copy,button[data-bs-original-title*='opy'],button[aria-label*='opy code' i],button[title='Copy'],button[title='Copy to clipboard']";

async function visibleTooltips(page: Page, includeInline = false) {
  return page.locator(includeInline ? `${SHOW_TOOLTIP},${EXTRA_TOOLTIP}` : SHOW_TOOLTIP).evaluateAll((nodes) => nodes.flatMap((node) => {
    const rect = node.getBoundingClientRect();
    const style = getComputedStyle(node);
    if (rect.width === 0 || rect.height === 0 || style.visibility === "hidden" || Number(style.opacity) === 0) return [];
    return [{ id: node.id || null, text: (node.textContent ?? "").trim().slice(0, 180), role: node.getAttribute("role"), lang: node.closest("[lang]")?.getAttribute("lang") ?? null,
      live: node.closest("[aria-live],[role=status],[role=alert]")?.outerHTML.slice(0, 240) ?? null, rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } }];
  }));
}

function focusBeforeControl(target: Locator) {
  return target.evaluate((current) => {
    const controls = [...document.querySelectorAll<HTMLElement>("a[href],button,input,select,textarea,[tabindex]")].filter((entry) =>
      entry.tabIndex >= 0 && !entry.hasAttribute("disabled") && entry.getBoundingClientRect().width > 0 && getComputedStyle(entry).visibility !== "hidden");
    const previous = controls[controls.indexOf(current as HTMLElement) - 1];
    previous?.focus({ preventScroll: true });
    return Boolean(previous && document.activeElement === previous);
  });
}

async function copiedFeedback(page: Page, activate = true, button: Locator = page.locator(CODE_COPY).first(), proof?: { run: string; label: string; state: string }) {
  if (!await button.count()) return null;
  await button.scrollIntoViewIfNeeded({ timeout: 2_000 });
  const identity = await button.evaluate((el) => el.outerHTML.slice(0, 450));
  const context = await button.evaluate((el) => {
    const code = el.closest(".highlight,pre,figure,li")?.querySelector("code");
    const language = (node: Element) => node.closest("[lang]")?.getAttribute("lang") ?? null;
    const marked = code ? [...code.querySelectorAll(".c,.c1,.cm,.comment")].map((node) => ({ text: node.textContent?.trim().slice(0, 180), lang: language(node) })) : [];
    const comments = marked.length ? marked : (code?.textContent ?? "").split(/\r?\n/).flatMap((line) => /^(?:\s*\/\/|\s*#|\s*\/\*)\s+\p{L}/u.test(line)
      ? [{ text: line.trim().slice(0, 180), lang: code ? language(code) : null }] : []);
    return { index: [...document.querySelectorAll<Element>("button")].indexOf(el), code: code?.textContent?.trim().slice(0, 100) ?? null,
      label: el.getAttribute("aria-label") || el.getAttribute("data-bs-original-title") || el.getAttribute("title"), lang: language(el), comments: comments.slice(0, 12) };
  });
  await button.hover({ timeout: 2_000 });
  await page.waitForTimeout(230);
  const hover = await visibleTooltips(page);
  const indicator = () => button.evaluate((el) => {
    const style = getComputedStyle(el);
    const box = el.getBoundingClientRect();
    return { outline: style.outline, outlineStyle: style.outlineStyle, boxShadow: style.boxShadow, background: style.backgroundColor, border: style.borderColor, color: style.color, focusVisible: el.matches(":focus-visible"), width: box.width, height: box.height, opacity: style.opacity };
  });
  // Put focus on the preceding element without moving the pointer, then use a real Tab for the test.
  const prior = await focusBeforeControl(button);
  const before = await indicator();
  const beforeTooltip = await visibleTooltips(page);
  const point = await button.boundingBox();
  const viewport = page.viewportSize();
  const clip = point && viewport && point.x >= 7 && point.y >= 7 && point.x + point.width + 7 <= viewport.width && point.y + point.height + 7 <= viewport.height
    ? { x: Math.floor(point.x - 6), y: Math.floor(point.y - 6), width: Math.ceil(point.width + 13), height: Math.ceil(point.height + 13) } : null;
  const beforePixels = clip && prior ? await page.screenshot({ clip, animations: "disabled" }).catch(() => null) : null;
  await page.keyboard.press("Tab");
  const tabReached = await button.evaluate((node) => document.activeElement === node);
  const focusNearby = await visibleTooltips(page);
  const focused = await indicator();
  const focusPoint = await button.boundingBox();
  const samePosition = focusPoint && point && Math.abs(focusPoint.x - point.x) < 1 && Math.abs(focusPoint.y - point.y) < 1;
  const afterPixels = clip && beforePixels && tabReached && samePosition ? await page.screenshot({ clip, animations: "disabled" }).catch(() => null) : null;
  let changedPixels: number | null = null;
  let changedButtonPixels: number | null = null;
  let screenshots;
  if (beforePixels && afterPixels && point && clip) {
    const baseline = PNG.sync.read(beforePixels);
    const focused = PNG.sync.read(afterPixels);
    if (baseline.width === focused.width && baseline.height === focused.height) {
      let changed = 0;
      let buttonPixels = 0;
      let changedInside = 0;
      for (let index = 0; index < baseline.data.length; index += 4) {
        const x = clip.x + (index / 4) % baseline.width;
        const y = clip.y + Math.floor(index / 4 / baseline.width);
        const inside = x >= Math.ceil(point.x) && x < Math.floor(point.x + point.width) && y >= Math.ceil(point.y) && y < Math.floor(point.y + point.height);
        if (inside) buttonPixels++;
        if (Math.max(...[0, 1, 2].map((offset) => Math.abs(baseline.data[index + offset]! - focused.data[index + offset]!))) < 12) continue;
        changed++;
        if (inside) changedInside++;
      }
      changedPixels = changed / (baseline.width * baseline.height);
      changedButtonPixels = buttonPixels ? changedInside / buttonPixels : null;
      if (proof) {
        const stem = join("interaction-evidence", `${proof.label}-${proof.state}-${context.index}`);
        screenshots = { before: `${stem}-before.png`, after: `${stem}-tab.png` };
        await Promise.all([writeFileAtomic(join(proof.run, screenshots.before), beforePixels), writeFileAtomic(join(proof.run, screenshots.after), afterPixels)]);
      }
    }
  }
  if (activate) {
    await button.click({ timeout: 2_000 });
    await page.waitForTimeout(290);
  }
  return { identity, context, hover, before, focused, tabReached, beforeTooltip, tooltipDuringFocus: focusNearby, samePosition, changedPixels, changedButtonPixels, screenshots, after: await visibleTooltips(page), labelAfter: await button.evaluate((el) => el.outerHTML.slice(0, 450)) };
}

/** Read the sizing of the same navigation links during an observed clipboard confirmation. */
export async function targetsAfterCopy(page: Page) {
  const copy = page.locator(CODE_COPY).first();
  if (!await copy.count() || !await page.locator('a[id*="print" i],a[aria-label*="print" i],a[aria-label*="afdruk" i],button[id*="print" i]').first().isVisible()
    || !await copy.evaluate((element) => element instanceof HTMLButtonElement && (!element.form || element.type === "button"))) return null;
  const nearNavigation = (rows: Awaited<ReturnType<typeof collidingTargets>>) => rows.filter(({ region, path, name }) =>
    /aside|navigat|nav/.test(region ?? "") || /print|afdruk/i.test(`${path} ${name}`)).slice(0, 12);
  const before = nearNavigation(await collidingTargets(page, true));
  if (!before.length) return null;
  const address = page.url();
  const reading = await copiedFeedback(page, true, copy);
  if (!reading || page.url() !== address) return null;
  const confirmation = reading.after.filter(({ text }) => /copied|gekopieerd/i.test(text));
  if (!confirmation.length) return null;
  const after = nearNavigation(await collidingTargets(page, true));
  return { width: page.viewportSize()?.width, activation: "pointer", control: reading.identity, confirmation, before, after };
}

/** A text range may extend outside its button while the containing element still fits the viewport. */
export async function zoomedControls(page: Page, comparable: readonly string[] = []) {
  return page.evaluate((names) => [...document.querySelectorAll<HTMLElement>("button,[role=button],a[href]")].flatMap((control) => {
    const box = control.getBoundingClientRect();
    const text = control.textContent?.replace(/\s+/g, " ").trim().slice(0, 120);
    if (box.width === 0 || box.height === 0 || !control.checkVisibility({ visibilityProperty: true }) || !text || (names.length && !names.includes(text))) return [];
    const range = document.createRange();
    range.selectNodeContents(control);
    const rects = [...range.getClientRects()].filter((rect) => rect.width > 0 && rect.height > 0);
    const style = getComputedStyle(control);
    const clips = (value: string): boolean => value === "hidden" || value === "clip";
    const beyond = rects.filter((rect) => (control.localName === "button" || control.getAttribute("role") === "button" || clips(style.overflowY) || clips(style.overflowX)) && (rect.top < box.top - 1.5 || rect.bottom > box.bottom + 1.5 || rect.left < box.left - 1.5 || rect.right > box.right + 1.5));
    // Include a link whose own text fits its box but is cut by a clipping ancestor.
    let clipping: { tag: string; id: string | null; className: string; overflowX: string; overflowY: string } | null = null;
    for (let ancestor = control.parentElement; ancestor && ancestor !== document.body; ancestor = ancestor.parentElement) {
      const css = getComputedStyle(ancestor);
      if (!clips(css.overflowX) && !clips(css.overflowY)) continue;
      const bounds = ancestor.getBoundingClientRect();
      if (!rects.some((rect) => (clips(css.overflowX) && (rect.left < bounds.left - 2 || rect.right > bounds.right + 2)) || (clips(css.overflowY) && (rect.top < bounds.top - 2 || rect.bottom > bounds.bottom + 2)))) continue;
      clipping = { tag: ancestor.localName, id: ancestor.id || null, className: ancestor.getAttribute("class") ?? "", overflowX: css.overflowX, overflowY: css.overflowY };
      break;
    }
    if (beyond.length === 0 && !clipping && !names.length) return [];
    let enclosingBackground: string | null = null;
    for (let ancestor = control.parentElement; ancestor; ancestor = ancestor.parentElement) {
      const color = getComputedStyle(ancestor).backgroundColor;
      if (color.startsWith("rgb(") || (color.startsWith("rgba(") && color.endsWith(", 1)"))) {
        enclosingBackground = color;
        break;
      }
    }
    return [{ html: control.outerHTML.slice(0, 260), text, font: style.fontSize, background: style.backgroundColor, enclosingBackground,
      disabled: control.matches(':disabled,[aria-disabled="true"]'),
      color: style.color, overflow: style.overflow, box: box.toJSON(), clipping, beyond: beyond.slice(0, 4).map((rect) => rect.toJSON()) }];
  }).sort((a, b) => Number(b.beyond.length > 0) - Number(a.beyond.length > 0)).slice(0, 36), comparable);
}

/** Record each of the same controls at its initial size and with both browser scaling methods. */
export async function compareNarrowControlZoom(page: Page, width: number) {
  const normal = { width, height: 800 };
  const zoomWidth = Math.floor(width / 2);
  await page.setViewportSize({ width: zoomWidth, height: 400 });
  const zoom = await zoomedControls(page).catch((error) => ({ error: probeError(error) }));
  await page.setViewportSize(normal);
  const names = Array.isArray(zoom) ? [...new Set(zoom.map(({ text }) => text))] : [];
  const base = names.length ? await zoomedControls(page, names).catch((error) => ({ error: probeError(error) })) : [];
  const largerFont = names.length ? await withRaisedFontSize(page, () => zoomedControls(page, names)).catch((error) => ({ error: probeError(error) })) : [];
  return { width, zoomWidth, base, zoom, largerFont };
}

export async function hoverCheck(page: Page, kind: "all" | "code" | "inline" | "footer" = "all", trigger: "hover" | "focus" = "hover", limit = 7) {
  const targets = kind === "footer" ? page.locator("footer,[role=contentinfo]").locator(TOOLTIPS)
    : page.locator(kind === "code" ? CODE_COPY : kind === "inline" ? INLINE_TOOLTIP_TRIGGERS : TOOLTIPS);
  const includeInline = kind !== "code";
  const selected = Math.min(await targets.count(), limit);
  const trials = [];
  for (let index = 0; index < selected; index++) {
    const target = targets.nth(index);
    if (!await target.isVisible()) continue;
    const identity = await target.evaluate((el) => el.outerHTML.slice(0, 300));
    if (trigger === "focus") {
      await page.mouse.move(0, 0);
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    }
    const before = new Set((await visibleTooltips(page, includeInline)).map(({ text }) => text));
    if (trigger === "hover") await target.hover({ timeout: 2_000 }).catch(() => undefined);
    else {
      if (!await focusBeforeControl(target).catch(() => false)) continue;
      await page.keyboard.press("Tab");
      if (!await target.evaluate((element) => document.activeElement === element).catch(() => false)) continue;
    }
    await page.waitForTimeout(190);
    const hovered = (await visibleTooltips(page, includeInline)).filter(({ text }) => !before.has(text));
    if (!hovered.length) continue;
    const id = await target.getAttribute("aria-describedby");
    const tip = hovered.find((item) => item.id && id?.split(/\s+/).includes(item.id)) ?? hovered[0]!;
    const overlaps = await target.evaluate((element, { x, y, width, height }) => {
      const candidates = [...document.querySelectorAll("a[href],button,input,select,textarea,[role=link],[role=button],pre code,p,th,td,h1,h2,h3")];
      return candidates.flatMap((other) => {
        if (other === element || element.contains(other) || other.contains(element)) return [];
        const style = getComputedStyle(other);
        if (style.visibility === "hidden" || Number(style.opacity) === 0) return [];
        const range = document.createRange(); range.selectNodeContents(other);
        const rects = other.localName === "code" ? [...range.getClientRects()] : [other.getBoundingClientRect()];
        const overlap = rects.some((r) => Math.min(x + width, r.right) - Math.max(x, r.left) > 1 && Math.min(y + height, r.bottom) - Math.max(y, r.top) > 1);
        return overlap ? [{ tag: other.localName, text: (other.getAttribute("aria-label") || other.textContent || "").trim().slice(0, 100), href: other.getAttribute("href") }] : [];
      }).slice(0, 12);
    }, tip.rect);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(170);
    const afterEscape = await visibleTooltips(page, includeInline);
    if (trigger === "focus") {
      trials.push({ identity, tooltip: tip, overlaps, hovered, afterEscape, movedOntoContent: null, trigger });
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      continue;
    }
    if (!afterEscape.some((item) => item.text === tip.text)) {
      await page.mouse.move(0, 0);
      await target.hover({ timeout: 1_200 }).catch(() => undefined);
      await page.waitForTimeout(190);
    }
    const { x, y, width, height } = tip.rect;
    await page.mouse.move(x + width / 2, y + height / 2);
    await page.waitForTimeout(220);
    const movedOntoContent = await visibleTooltips(page, includeInline);
    trials.push({ identity, tooltip: tip, overlaps, hovered, afterEscape, movedOntoContent, trigger });
    await page.mouse.move(0, 0);
    await page.waitForTimeout(150);
  }
  return trials;
}

/** Record links drawn solely with private-use characters from a loaded icon font. */
export function navigationFontIcons(page: Page) {
  return page.evaluate(() => {
    const { describe } = (window as unknown as { __loep: { describe: (element: Element) => { path: string[] } } }).__loep;
    return [...document.querySelectorAll<HTMLAnchorElement>("nav a[href],header a[href],footer a[href],[role=contentinfo] a[href]")].flatMap((link) => {
      if (!link.checkVisibility() || link.innerText.trim() || link.querySelector("img,svg,canvas,object,video")) return [];
      const elements = [link, ...link.querySelectorAll("*")];
      if (elements.some((element) => getComputedStyle(element).backgroundImage !== "none")) return [];
      const generated = elements.flatMap((element) => ["::before", "::after"].flatMap((part) => {
        const style = getComputedStyle(element, part);
        const glyph = style.content.replace(/^['"]|['"]$/g, "");
        if (!glyph || style.content === "none" || style.content === "normal" || style.visibility !== "visible" || style.display === "none") return [];
        return [{ part, classes: element.getAttribute("class"), glyph, fontFamily: style.fontFamily, fontLoaded: document.fonts.check(`${style.fontSize} ${style.fontFamily}`, glyph) }];
      }));
      if (!generated.length || generated.some(({ glyph, fontLoaded }) => !fontLoaded || !/^[\uE000-\uF8FF]+$/u.test(glyph))) return [];
      return [{ path: describe(link).path, href: link.href, visibleText: link.innerText.trim(), ariaLabel: link.getAttribute("aria-label"),
        icons: generated.map(({ glyph, ...item }) => ({ ...item, codePoints: [...glyph].map((character) => `U+${character.codePointAt(0)!.toString(16).toUpperCase()}`) })) }];
    }).slice(0, 15);
  });
}

/** Read how a page marks a current link or gives a link a generated icon. */
export async function linkMarkers(page: Page) {
  return page.evaluate(() => {
    const text = (node: Element) => (node.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 170);
    const style = (node: Element) => {
      const s = getComputedStyle(node);
      return { color: s.color, background: s.backgroundColor, weight: s.fontWeight, decoration: s.textDecorationLine, border: s.borderBottomWidth, outline: s.outlineStyle };
    };
    const name = (node: HTMLAnchorElement) => ({ label: node.getAttribute("aria-label"), current: node.getAttribute("aria-current"), title: node.title || null, text: text(node), href: node.getAttribute("href"), className: node.className });
    const navigation = [...document.querySelectorAll<HTMLAnchorElement>("nav a[aria-current],nav a.active,nav li.active > a,aside a[aria-current],aside a.active,aside li.active > a")]
      .filter((node) => node.getBoundingClientRect().width > 0).slice(0, 16).map((node) => {
        const next = [...(node.closest("ul,ol,nav")?.querySelectorAll<HTMLAnchorElement>("a[href]") ?? [])]
          .find((peer) => peer !== node && !peer.matches(".active,[aria-current],li.active > a") && peer.getBoundingClientRect().width > 0);
        return { marked: { ...name(node), style: style(node) }, adjacent: next ? { ...name(next), style: style(next) } : null };
      });
    const groups = new Map<string, { count: number; examples: { at: string; content: string; graphic: string | null; font: string; color: string; context: string; markup: string }[] }>();
    for (const node of document.querySelectorAll<HTMLAnchorElement>("main a[href],[role=main] a[href],nav a[href],aside a[href]")) {
      if (!node.getClientRects().length || !node.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      for (const at of ["::before", "::after"]) {
        const s = getComputedStyle(node, at);
        const value = s.content;
        const graphic = [s.backgroundImage, s.maskImage].find((image) => image && image !== "none") ?? null;
        if (["none", "normal"].includes(value) || (['\"\"', "''"].includes(value) && !graphic) || s.display === "none" || s.visibility === "hidden") continue;
        const key = JSON.stringify([at, value, graphic, s.fontFamily, s.color, node.className]);
        const group = groups.get(key) ?? { count: 0, examples: [] };
        group.count++;
        if (group.examples.length < 3) group.examples.push({ ...name(node), at, content: value, graphic: graphic?.slice(0, 170) ?? null, font: s.fontFamily, color: s.color,
          context: text(node.closest("li,td,p") ?? node), markup: node.outerHTML.slice(0, 360) });
        groups.set(key, group);
      }
    }
    const generated = [...groups.values()].slice(0, 16).flatMap(({ count, examples }) => examples.map((row) => ({ ...row, count })));
    const legend = generated.length ? [...document.querySelectorAll("main p,main li,main figcaption,main legend,main aside,[role=main] [class*=legend i]")]
      .map(text).filter((value) => /legenda|legend|mandatory|required|verplicht|optioneel|markering|indicator/i.test(value))
      .toSorted((a, b) => Number(/legenda|legend|GDI:/i.test(b)) - Number(/legenda|legend|GDI:/i.test(a))).slice(0, 22) : [];
    return { navigation, generated, legend };
  });
}

/** Record the icon and browser name together for links to a new browsing context. */
export async function newWindowMarkers(page: Page, scope = "html") {
  const links = page.locator(scope).locator('a[target="_blank"]:visible');
  const candidates = await links.evaluateAll((elements) => elements.flatMap((element, index) => {
    const link = element as HTMLAnchorElement;
    const graphic = ["::before", "::after"].map((where) => {
      const style = getComputedStyle(link, where);
      return { where, source: [style.backgroundImage, style.maskImage].find((image) => image && image !== "none"), content: style.content,
        painted: !["none", "normal"].includes(style.content) && style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity) > 0 };
    }).find(({ source, painted }) => source && painted);
    const text = link.innerText.trim().replace(/\s+/g, " ").slice(0, 170);
    if (!graphic || !text) return [];
    return [{ index, text, href: link.getAttribute("href"), title: link.getAttribute("title"), id: link.id || null,
      classes: link.className, heading: link.closest("h1,h2,h3,h4,h5,h6")?.localName ?? null, graphic: { ...graphic, source: graphic.source?.slice(0, 300) } }];
  }).sort((a, b) => Number(!!b.heading) - Number(!!a.heading)).slice(0, 8));
  return Promise.all(candidates.map(async ({ index, ...candidate }) => ({ ...candidate,
    browserAccessibility: (await links.nth(index).ariaSnapshot({ timeout: 750 }).catch(() => "")).slice(0, 300) })));
}

const probeError = (error: unknown): string => String(error instanceof Error ? error.message : error).split("\n")[0]!.slice(0, 350);

export async function visibleBlockerImages(page: Page, blockers: readonly { id: string; selector: string }[]) {
  return Promise.all(blockers.map(async ({ id, selector }) => {
    const root = page.locator(selector).first();
    const width = page.viewportSize()?.width;
    if (!await root.isVisible()) return { blocker: id, selector, width, stoodOpen: false, images: [], accessibility: "" };
    const images = await root.locator("img,svg[role=img],[role=img]").evaluateAll((nodes) => nodes.flatMap((element) => {
      const { width, height } = element.getBoundingClientRect();
      if (width <= 0 || height <= 0 || !element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return [];
      const img = element instanceof HTMLImageElement ? element : null;
      return [{ tag: element.localName, id: element.id || null, alt: element.getAttribute("alt"), label: element.getAttribute("aria-label"),
        role: element.getAttribute("role"), src: img?.currentSrc || img?.getAttribute("src") || null, loaded: img?.complete && img.naturalWidth > 0,
        width: Math.round(width), height: Math.round(height), ancestorControl: element.closest("a[href],button,[role=link],[role=button]")?.localName ?? null,
        caption: element.closest("figure")?.querySelector("figcaption")?.textContent?.trim().slice(0, 180) ?? null }];
    }));
    return { blocker: id, selector, width, stoodOpen: true, images: images.slice(0, 15),
      accessibility: (await root.ariaSnapshot({ timeout: 900 }).catch(() => "")).slice(0, 3_000) };
  }));
}

export async function visibleBlockerControls(page: Page, blockers: readonly { id: string; selector: string }[]) {
  return Promise.all(blockers.map(async ({ id, selector }) => {
    const root = page.locator(selector).first();
    const width = page.viewportSize()?.width;
    if (!await root.isVisible()) return { blocker: id, width, open: false, controls: [] };
    const controls = await root.locator("a[href],button,input,select,textarea,[role=button]").evaluateAll((nodes) => nodes.flatMap((element) => {
      const box = element.getBoundingClientRect();
      if (box.width <= 0 || !element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return [];
      let left = Math.max(0, box.left);
      let right = Math.min(innerWidth, box.right);
      const clipping = [];
      for (let ancestor = element.parentElement; ancestor && ancestor !== document.body; ancestor = ancestor.parentElement) {
        const { overflowX } = getComputedStyle(ancestor);
        if (!/^(?:hidden|clip|auto|scroll)$/.test(overflowX)) continue;
        const bounds = ancestor.getBoundingClientRect();
        const from = bounds.left + ancestor.clientLeft;
        const to = from + ancestor.clientWidth;
        if (from > left || to < right) clipping.push({ tag: ancestor.localName, id: ancestor.id || null, classes: ancestor.getAttribute("class"),
          overflowX, clientWidth: ancestor.clientWidth, scrollWidth: ancestor.scrollWidth });
        left = Math.max(left, from);
        right = Math.min(right, to);
      }
      return [{ tag: element.localName, name: (element.getAttribute("aria-label") || (element as HTMLElement).innerText || (element as HTMLInputElement).value || "").trim(),
        width: Math.round(box.width), visibleWidth: Math.round(Math.max(0, right - left)), left: Math.round(box.left), right: Math.round(box.right), clipping }];
    }));
    return { blocker: id, width, open: true, controls: controls.slice(0, 20) };
  }));
}

/** Record the preferences opened from a blocker without accepting or submitting them. */
export async function inspectBlockerPreferences(page: Page, blocker: { id: string; selector: string }) {
  const root = page.locator(blocker.selector).first();
  const button = root.getByRole("button", { name: /(?:^|\b)(?:aanpassen|voorkeuren|instellingen|settings|preferences|customi[sz]e)(?:\b|$)/i }).filter({ visible: true });
  if (await button.count() !== 1) return null;
  const allowed = await button.evaluate((element) => !element.closest("a[href]") &&
    (!element.closest("form") || (element instanceof HTMLButtonElement && element.type === "button")));
  if (!allowed) return null;
  const url = page.url();
  const initial = await visibleBlockerControls(page, [blocker]);
  const label = (await button.ariaSnapshot({ timeout: 750 })).split("\n")[0];
  const expansion = () => button.getAttribute("aria-expanded", { timeout: 500 }).catch(() => null);
  const initialExpansion = await expansion();
  await button.press("Enter", { timeout: 900 });
  if (page.url() !== url || !await root.isVisible()) return { blocker: blocker.id, width: page.viewportSize()?.width, label, opened: false, navigated: page.url() !== url };
  const focus = () => root.evaluate((blocker) => {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || active === document.body) return null;
    const text = active.getAttribute("aria-label") || active.innerText || (active instanceof HTMLInputElement ? [...(active.labels ?? [])].map((label) => label.innerText).join(" ") : "");
    const style = getComputedStyle(active);
    return { tag: active.localName, text: text.trim().slice(0, 130), inside: blocker.contains(active),
      type: active.getAttribute("type"), outline: style.outline, shadow: style.boxShadow };
  });
  const after = await visibleBlockerControls(page, [blocker]);
  const tree = (await root.ariaSnapshot({ timeout: 850 }).catch(() => "")).slice(0, 3000);
  const language = await root.evaluate((element) => ({
    lang: element.closest("[lang]")?.getAttribute("lang") ?? null,
    passages: [...element.querySelectorAll<HTMLElement>("[lang]")].filter((part) => part.checkVisibility({ visibilityProperty: true }))
      .slice(0, 12).map((part) => ({ lang: part.lang, text: part.innerText.trim().slice(0, 140) })),
  })).catch(() => null);
  const controls = (entry: typeof initial) => entry[0]?.controls.map(({ tag, name }) => [tag, name]);
  const opened = JSON.stringify(controls(initial)) !== JSON.stringify(controls(after));
  const openFocus = await focus();
  const openExpansion = await expansion();
  const route = [];
  for (let index = 0; index < 8 && page.url() === url; index++) {
    await page.keyboard.press("Tab");
    if (page.url() !== url) break;
    route.push(await focus());
  }
  const inputs = await root.locator("input:visible").evaluateAll((elements) => elements.flatMap((element) => element instanceof HTMLInputElement ? [{
    name: element.name, type: element.type, checked: element.checked, required: element.required,
    labels: [...(element.labels ?? [])].map((label) => label.innerText.trim().slice(0, 130)),
  }] : []));
  const checkboxes = root.locator("input[type=checkbox]:visible");
  const choiceChanges = [];
  for (let index = 0, count = Math.min(4, await checkboxes.count()); index < count && page.url() === url; index++) {
    const choice = checkboxes.nth(index);
    if (!await choice.isEnabled()) continue;
    const read = async () => ({ checked: await choice.isChecked(), browser: (await choice.ariaSnapshot({ timeout: 550 }).catch(() => "")).slice(0, 250) });
    const before = await read();
    await choice.press("Space", { timeout: 650 });
    if (page.url() !== url || !await choice.isVisible()) break;
    const after = await read();
    if (before.checked !== after.checked) await choice.press("Space", { timeout: 650 });
    choiceChanges.push({ before, after, restored: await read() });
  }
  const pointer = [];
  if (opened && page.url() === url) {
    const targets = await downEventTargets(page, new Set(), true).catch(() => []);
    const inside = await root.evaluate((blocker, paths) => {
      const { resolve } = (window as unknown as { __loep: { resolve: (path: string[]) => Element | null } }).__loep;
      return paths.map((path) => {
        const element = resolve(path);
        return !!element && blocker.contains(element) && !element.closest("form,a[href]");
      });
    }, targets.map(({ path }) => path));
    for (const target of targets.filter((_, index) => inside[index]).slice(0, 6)) {
      const reading = await probeDownEvent(page, target, { label: blocker.id, listening: new Set() }).catch(() => null);
      if (reading) pointer.push({ control: reading.control, path: target.path, changeOnDown: reading.changeOnDown,
        changeAfterReleaseElsewhere: reading.changeAfterReleaseElsewhere, effectOnDown: reading.effectOnDown, undoneByReleasingElsewhere: reading.undoneByReleasingElsewhere });
      if (page.url() !== url) break;
    }
  }
  let reopened = null;
  if (opened && page.url() === url && await button.isVisible() && await root.isVisible()) {
    await button.press("Enter", { timeout: 650 });
    if (page.url() === url) {
      const onSecondEnter = await visibleBlockerControls(page, [blocker]);
      reopened = { expansion: await expansion(), controls: onSecondEnter[0], sameChoices: JSON.stringify(controls(after)) === JSON.stringify(controls(onSecondEnter)) };
    }
  }
  const exit = opened && page.url() === url ? await inspectBlockerKeyboardExit(page, blocker).catch(() => null) : null;
  return { blocker: blocker.id, width: page.viewportSize()?.width, label, opened, navigated: page.url() !== url, initial: initial[0], after: after[0], tree, language, openFocus, keyboardRoute: route, inputs, choiceChanges,
    expansion: { before: initialExpansion, open: openExpansion, secondEnter: reopened }, exit, pointer };
}

/** Use the reject or essential-only button only when the normal Tab route reaches it. */
export async function inspectBlockerKeyboardExit(page: Page, blocker: { id: string; selector: string }) {
  const root = page.locator(blocker.selector).first();
  if (!await root.isVisible()) return null;
  const button = root.getByRole("button", { name: /^(?:(?:alles|optionele cookies) weigeren|weigeren|alleen noodzakelijk(?:e cookies)?|reject(?: all)?|decline(?: all)?|only essential(?: cookies)?)$/i }).filter({ visible: true });
  if (await button.count() !== 1 || !await button.evaluate((element) => element instanceof HTMLButtonElement && element.type === "button" && !element.form)) return null;
  const label = (await button.ariaSnapshot({ timeout: 750 }).catch(() => "")).split("\n")[0];
  const url = page.url();
  const focused = () => page.evaluate((selector) => {
    const active = document.activeElement as HTMLElement | null;
    const root = document.querySelector(selector);
    return active ? { id: active.id || null, tag: active.localName, inside: !!root?.contains(active),
      text: (active.getAttribute("aria-label") || active.innerText || "").trim().slice(0, 130) } : null;
  }, blocker.selector);
  const route = [await focused()];
  let reached = false;
  for (let index = 0; index <= 24 && page.url() === url && await root.isVisible(); index++) {
    if (await button.evaluate((element) => document.activeElement === element, undefined, { timeout: 500 }).catch(() => false)) {
      reached = true;
      break;
    }
    if (index < 24) {
      await page.keyboard.press("Tab");
      route.push(await focused());
    }
  }
  const viewport = page.viewportSize();
  const scheme = await page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  if (!reached) return { blocker: blocker.id, label, viewport, scheme, route, reached, closed: false };
  await page.keyboard.press("Enter");
  const closed = page.url() === url && await root.waitFor({ state: "hidden", timeout: 900 }).then(() => true, () => false);
  const after = closed ? await focused() : null;
  if (closed) await page.keyboard.press("Tab");
  return { blocker: blocker.id, label, viewport, scheme, route, reached, closed, after,
    next: closed ? await focused() : null, sameAddress: page.url() === url };
}

async function animationPaint(page: Page, paths: string[][]) {
  return page.evaluate((paths) => {
    const { resolve } = (window as unknown as { __loep: { resolve: (path: string[]) => Element | null } }).__loep;
    const active = new Set(document.getAnimations().flatMap((animation) => animation.playState === "running" && animation.effect instanceof KeyframeEffect && animation.effect.target ? [animation.effect.target] : []));
    return { atMs: Math.round(performance.now()), animationTargets: paths.map((path) => {
      const element = resolve(path);
      if (!element) return { path, found: false, running: false, painted: false };
      const hiddenBy = [];
      for (let ancestor: Element | null = element; ancestor; ancestor = ancestor.parentElement) {
        const { opacity, display, visibility } = getComputedStyle(ancestor);
        if (Number(opacity) === 0 || display === "none" || visibility === "hidden") hiddenBy.push({ tag: ancestor.localName, id: ancestor.id || null, classes: ancestor.getAttribute("class"), opacity, display, visibility });
      }
      return { path, found: true, running: active.has(element), painted: element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && element.getBoundingClientRect().width > 0, hiddenBy };
    }) };
  }, paths);
}

/** Use the existing focus instrument on reachable navigation toggles at the 320-pixel width. */
export async function narrowNavigationFocus(page: Page, run: string, label: string, scheme: "light" | "dark") {
  const paths = await page.locator("button[aria-controls]:visible,button[data-bs-toggle=collapse]:visible").evaluateAll((buttons) => {
    const { describe } = (window as unknown as { __loep: { describe: (element: Element) => { path: string[] } } }).__loep;
    return buttons.flatMap((button) => {
      const id = (button.getAttribute("aria-controls") || button.getAttribute("data-bs-target") || "").replace(/^#/, "");
      const panel = document.getElementById(id);
      if (!panel || !panel.querySelector("a[href]") || !(panel.closest("nav,aside,header,[role=navigation]") || panel.querySelector("nav,[role=navigation]"))) return [];
      return [describe(button).path];
    }).slice(0, 4);
  });
  if (!paths.length) return [];
  const focusPath = join("smalle-menufocus", `${label}-${scheme}`);
  const walk = await tabWalk(page, { focusDir: join(run, focusPath), focusPath, imageTargets: paths, maxStops: 20, fromTop: true });
  return (walk.stops as TabStop[]).flatMap(({ path, clipVerified, coveredBy, focusVisible, ariaLabel, text, indicatorRatio, indicatorColour, indicatorOver, outline, boxShadow, focusScreenshot }) => {
    if (!clipVerified || coveredBy || !focusVisible || indicatorRatio == null || !indicatorColour || !indicatorOver) return [];
    return [{ scheme, width: 320, name: ariaLabel || text, path, indicatorRatio, indicatorColour, indicatorOver, outline, boxShadow, focusScreenshot }];
  });
}

async function motionReadings(page: Page, representative: boolean, inspectLongPage: boolean) {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  try {
    const api = await apiMotion(page).catch((error) => ({ error: probeError(error) }));
    const paths = "longOrInfinite" in api ? api.longOrInfinite.flatMap(({ target }) => target?.path.length ? [target.path] : []) : [];
    const appearances = async () => {
      const readings = [];
      if (paths.length) for (const pause of [0, 170, 260, 440]) {
        if (pause) await page.waitForTimeout(pause);
        readings.push(await animationPaint(page, paths));
      }
      return readings;
    };
    const sample = (): ReturnType<typeof pixelMotion> => pixelMotion(page, 2, representative ? 6 : 3);
    const [top, visibility] = await Promise.all([sample().catch((error) => ({ error: probeError(error) })), appearances().catch((): Awaited<ReturnType<typeof animationPaint>>[] => [])]);
    if (paths.length) {
      const after = await animationPaint(page, paths).catch(() => null);
      if (after) visibility.push(after);
    }
    let singleChangeFollowUp;
    let renderedChanges;
    if ("moves" in api && !api.moves && !api.gifImages && !api.marqueeBlink && "changedPixels" in top &&
        top.changedPixels.filter((count) => count > 0).length === 1 && top.changedPixels.at(-1) === 0) {
      const topAfterLoad = await pixelMotion(page, 8, 7).catch((error) => ({ error: probeError(error) }));
      singleChangeFollowUp = { topAfterLoad };
      if ("changedPixels" in topAfterLoad && topAfterLoad.changedPixels.filter((count) => count > 0).length > 1) {
        renderedChanges = await renderChangeTiming(page, topAfterLoad).catch((error) => ({ error: probeError(error) }));
      }
    }
    if (!singleChangeFollowUp && !inspectLongPage && "area" in top && top.area === "page") return { api, top, ...(visibility.length ? { visibility } : {}) };
    let middle;
    if (inspectLongPage) {
      await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight / 2, behavior: "instant" }));
      middle = await sample().catch((error) => ({ error: probeError(error) }));
    }
    await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" }));
    const bottom = await sample().catch((error) => ({ error: probeError(error) }));
    const bottomApi = await apiMotion(page).catch((error) => ({ error: probeError(error) }));
    return { api, top, middle, bottom, bottomApi, ...(visibility.length ? { visibility } : {}), ...(singleChangeFollowUp ? { singleChangeFollowUp } : {}), ...(renderedChanges ? { renderedChanges } : {}) };
  } finally {
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
    await page.emulateMedia({ reducedMotion: "reduce" });
  }
}

/** Record the outward route of a visible authentication button, with the run's request guards in force. */
async function authenticationDestination(surface: Surface, origins: readonly string[]) {
  const { page, guard } = surface;
  const control = page.getByRole("button", { name: /(?:inloggen|aanmelden|log in|sign in)\s+(?:met|bij|with|via)\s/i }).first();
  if (!await control.count() || !await control.isVisible()) return null;
  const safe = await control.evaluate((node) => !node.closest("form") || (node instanceof HTMLButtonElement && node.type === "button"));
  if (!safe) return null;
  const label = await control.ariaSnapshot();
  const originOf = (url: string): string | null => {
    try { const address = new URL(url.split(" ", 1)[0]!); return /^https?:$/.test(address.protocol) ? address.origin : null; } catch { return null; }
  };
  const before = page.url();
  const mark = guard.blocked.length;
  const popups = surface.popups.length;
  await control.press("Enter", { timeout: 1_500 }).catch(() => undefined);
  await page.waitForTimeout(1_200);
  const destinations = [...new Set([...(page.url() !== before ? [page.url()] : []), ...surface.popups.slice(popups),
    ...guard.blocked.slice(mark).filter(({ resourceType, method }) => resourceType === "document" && method === "GET").map(({ url }) => url),
  ].flatMap((address) => originOf(address) ?? []))];
  return { label, destinations, externalOnly: destinations.length > 0 && destinations.every((origin) => !origins.includes(origin)), navigationAttempted: destinations.length > 0 };
}

/** Shared UI trials are recorded once per sampled page. Only local hover, focus and clipboard actions are tried. */
export async function sharedBrowserProbes(run: string, sample: Sample, atOnce: number, interactionEvidence = false): Promise<void> {
  const browser = await launchBrowser();
  try {
    const env = await replayEnv(browser, run);
    const model = await readSiteModel(run);
    const sweep = interactionEvidence && model?.blockers.length ? await ModelSweep.load(run, browser) : null;
    const blockers = (model?.blockers ?? []).flatMap(({ id, postcondition }) => {
      const { kind, selector } = postcondition;
      return kind === "gone" && selector ? [{ id, selector }] : [];
    });
    const inventory = interactionEvidence ? await readJson<Inventory>(join(run, "inventory.json")) : undefined;
    const longest = inventory?.pages.filter(({ url, status }) => status === 200 && sample.items.some((item) => item.url === url)).sort((a, b) => (b.words ?? 0) - (a.words ?? 0))[0]?.url;
    const origins = inventory?.origins ?? (inventory ? [inventory.origin] : []);
    const labels = pageLabels(sample.items.length);
    const pages = await inOrder(sample.items.length, atOnce, async (index) => {
      const item = sample.items[index]!;
      const label = labels[index]!;
      const start = { url: item.url, width: 1280, height: 900, scheme: "light" as const };
      const surface = await openSurface(env, start).catch((error) => ({ error: probeError(error) }));
      if ("error" in surface) return { page: label, url: item.url, error: surface.error };
      const page = surface.surface.page;
      let first;
      try {
        const blockerImages = blockers.length ? await visibleBlockerImages(page, blockers).catch(() => []) : undefined;
        let blockerControls;
        const blockerPreferences = [];
        if (interactionEvidence && blockerImages?.some(({ stoodOpen }) => stoodOpen)) {
          const wide = await visibleBlockerControls(page, blockers).catch(() => []);
          await page.setViewportSize({ width: 320, height: 800 });
          try { blockerControls = { wide, narrow: await visibleBlockerControls(page, blockers).catch(() => []) }; }
          finally { await page.setViewportSize({ width: start.width, height: start.height }); }
        }
        if (interactionEvidence && index === 0) {
          const visible = new Set((blockerImages ?? []).filter(({ stoodOpen }) => stoodOpen).map(({ blocker }) => blocker));
          for (const blocker of blockers.filter(({ id }) => visible.has(id)).slice(0, 2)) {
            for (const width of [1280, 320]) {
              const trial = await openSurface(env, { ...start, width }).catch(() => null);
              if (!trial) continue;
              try {
                const reading = await inspectBlockerPreferences(trial.surface.page, blocker).catch(() => null);
                if (reading) blockerPreferences.push(reading);
              } finally {
                await trial.surface.context.close();
              }
            }
          }
        }
        const representativeBlockers = interactionEvidence && index === 0 ? blockers.filter(({ id }) =>
          blockerImages?.some(({ blocker, stoodOpen }) => blocker === id && stoodOpen)).slice(0, 2) : [];
        const [blockerKeyboardExits, blockerResize] = await Promise.all([Promise.all(representativeBlockers.flatMap((blocker) =>
          (["light", "dark"] as const).flatMap((scheme) => [{ width: 1280, height: 800 }, { width: 360, height: 740 }].map(async (viewport) => {
            const trial = await openSurface(env, { ...start, ...viewport, scheme }).catch(() => null);
            if (!trial) return null;
            try { return await inspectBlockerKeyboardExit(trial.surface.page, blocker).catch(() => null); }
            finally { await trial.surface.context.close(); }
          })))), Promise.all(representativeBlockers.flatMap((blocker) => (["light", "dark"] as const).map(async (scheme) => {
          const trial = await openSurface(env, { ...start, width: 360, height: 740, scheme }).catch(() => null);
          if (!trial) return null;
          try {
            const page = trial.surface.page;
            const reading = await openedContentAtZoom(page, page.locator(blocker.selector).first(), { keyboard: true }).catch(() => null);
            return reading ? { blocker: blocker.id, scheme, reading } : null;
          } finally { await trial.surface.context.close(); }
        })))]);
        // After the blocker itself has been measured, use the same verified dismissal as the main sweep.
        if (sweep) await sweep.fork().dismiss(surface.surface.context, page, "gedeelde browserproeven");
        const motionReading = interactionEvidence
          ? await motionReadings(page, index === 0 || item.url === longest, item.url === longest).catch((error) => ({ error: probeError(error) })) : undefined;
        const footerFocusWide = interactionEvidence && index < 2 ? await hoverCheck(page, "footer", "focus", 6).catch(() => []) : [];
        const layoutWide = interactionEvidence ? await navigationOrder(page).catch((error) => ({ error: probeError(error) })) : undefined;
        const dropdownLanguageWide = interactionEvidence ? await navigationDropdownLanguage(page).catch(() => []) : [];
        const fontIconsWide = interactionEvidence ? await navigationFontIcons(page).catch(() => []) : [];
        const iconHover = interactionEvidence && (index === 0 || model?.pageTypes.some(({ representative }) => representative === item.url))
          ? await navigationIconHover(page).catch((error) => ({ error: probeError(error) })) : undefined;
        const fieldsWide = interactionEvidence ? await editSearchFields(page).catch((error) => ({ error: probeError(error) })) : undefined;
        const markers = await linkMarkers(page).catch((error) => ({ error: probeError(error) }));
        const copyWide = await copiedFeedback(page, false, undefined, { run, label, state: "wide" }).catch((error) => ({ error: probeError(error) }));
        const copyVariants = [];
        if (interactionEvidence && copyWide && !("error" in copyWide)) {
          const copies = page.locator(CODE_COPY);
          const last = await copies.count() - 1;
          for (const index of new Set([1, Math.floor(last / 2), last])) {
            if (index > 0 && index <= last) copyVariants.push(await copiedFeedback(page, false, copies.nth(index), { run, label, state: "wide" }).catch((error) => ({ error: probeError(error) })));
          }
        }
        const copiedTargets = interactionEvidence && copyWide && !("error" in copyWide) ? await targetsAfterCopy(page).catch(() => null) : null;
        const baseText = interactionEvidence ? await zoomedControls(page).catch((error) => ({ error: probeError(error) })) : undefined;
        await page.setViewportSize({ width: 640, height: 400 });
        const resized = await zoomedControls(page).catch((error) => ({ error: probeError(error) }));
        let textOnly;
        if (interactionEvidence && Array.isArray(resized) && resized.length > 0) {
          await page.setViewportSize({ width: 1280, height: 900 });
          textOnly = await withRaisedFontSize(page, () => zoomedControls(page)).catch((error) => ({ error: probeError(error) }));
        }
        const mobileText = interactionEvidence ? await compareNarrowControlZoom(page, 320) : undefined;
        const mobileText360 = mobileText && Array.isArray(mobileText.zoom) && mobileText.zoom.length ? await compareNarrowControlZoom(page, 360) : undefined;
        let fontIconsNarrow;
        if (fontIconsWide.length) {
          await page.setViewportSize({ width: 320, height: 800 });
          fontIconsNarrow = await navigationFontIcons(page).catch(() => []);
        }
        await page.setViewportSize({ width: 360, height: 800 });
        const layoutNarrow = interactionEvidence ? await navigationOrder(page).catch((error) => ({ error: probeError(error) })) : undefined;
        const fieldsNarrow = interactionEvidence ? await editSearchFields(page).catch((error) => ({ error: probeError(error) })) : undefined;
        const expandedNarrow = interactionEvidence ? await expandedNavigation(page).catch((error) => ({ error: probeError(error) })) : undefined;
        const dropdownLanguageNarrow = dropdownLanguageWide.length ? await navigationDropdownLanguage(page).catch(() => []) : [];
        let expandedAt320;
        let menuFocus: Awaited<ReturnType<typeof narrowNavigationFocus>> = [];
        if (Array.isArray(expandedNarrow) && expandedNarrow.some((reading) => "reached" in reading && reading.reached &&
          reading.navigation.some(({ order }) => order.some(({ currentAddress }) => currentAddress)))) {
          await page.setViewportSize({ width: 320, height: 800 });
          try {
            expandedAt320 = await expandedNavigation(page).catch((error) => ({ error: probeError(error) }));
            menuFocus = await narrowNavigationFocus(page, run, label, "light").catch(() => []);
            if (menuFocus.length) {
              const dark = await openSurface(env, { ...start, width: 320, height: 800, scheme: "dark" }, sweep ?
                (context) => sweep.installBlockerStorage(context) : undefined).catch(() => null);
              if (dark) {
                try { menuFocus.push(...await narrowNavigationFocus(dark.surface.page, run, label, "dark").catch(() => [])); }
                finally { await dark.surface.context.close(); }
              }
            }
          }
          finally { await page.setViewportSize({ width: 360, height: 800 }); }
        }
        const hover = await hoverCheck(page).catch((error) => ({ error: probeError(error) }));
        const footerRepresentative = interactionEvidence && (index < 2 || model?.pageTypes.some(({ representative }) => representative === item.url)
          || await page.locator("main table:visible,[role=main] table:visible").count() > 0);
        const footerFocus = footerRepresentative ? await hoverCheck(page, "footer", "focus", 6).catch(() => []) : [];
        const footerHover = footerRepresentative ? await hoverCheck(page, "footer", "hover", 6).catch(() => []) : [];
        const copy = await copiedFeedback(page, true, undefined, { run, label, state: "narrow" }).catch((error) => ({ error: probeError(error) }));
        const authentication = interactionEvidence ? await authenticationDestination(surface.surface, [...origins, new URL(item.url).origin]).catch((error) => ({ error: probeError(error) })) : undefined;
        first = { page: label, url: item.url, width: 360, hover, copy, copyWide, copyVariants, markers, resized, baseText, textOnly, mobileText, mobileText360, layoutWide, layoutNarrow, fieldsWide, fieldsNarrow, expandedNarrow, motionReading, authentication, blockerImages, blockerControls,
          ...(expandedAt320 ? { expandedAt320 } : {}),
          ...(menuFocus.length ? { menuFocus } : {}),
          ...(dropdownLanguageWide.length || dropdownLanguageNarrow.length ? { dropdownLanguage: [...dropdownLanguageWide, ...dropdownLanguageNarrow] } : {}),
          ...(blockerPreferences.length ? { blockerPreferences } : {}),
          ...(blockerKeyboardExits.some(Boolean) ? { blockerKeyboardExits: blockerKeyboardExits.filter(Boolean) } : {}),
          ...(blockerResize.some(Boolean) ? { blockerResize: blockerResize.filter(Boolean) } : {}),
          ...(footerFocus.length ? { footerFocus } : {}),
          ...(footerFocusWide.length ? { footerFocusWide } : {}),
          ...(footerHover.length ? { footerHover } : {}),
          ...(copiedTargets ? { copiedTargets } : {}),
          ...(fontIconsWide.length ? { fontIcons: { wide: fontIconsWide, narrow: fontIconsNarrow } } : {}),
          ...(iconHover ? { iconHover: { width: start.width, scheme: start.scheme, readings: iconHover } } : {}) };
      } finally {
        await surface.surface.context.close();
      }
      if (!first.copyWide || "error" in first.copyWide) return first;
      const dark = await openSurface(env, { ...start, scheme: "dark" }, sweep ? (context) => sweep.installBlockerStorage(context) : undefined).catch((error) => ({ error: probeError(error) }));
      if ("error" in dark) return { ...first, copyDark: dark };
      try {
        const page = dark.surface.page;
        if (sweep) await sweep.fork().dismiss(dark.surface.context, page, "gedeelde browserproeven donker", "dark");
        const copyDark = await copiedFeedback(page, false, undefined, { run, label, state: "dark" }).catch((error) => ({ error: probeError(error) }));
        const copyDarkVariants = [];
        if (interactionEvidence && copyDark && !("error" in copyDark)) {
          const copies = page.locator(CODE_COPY);
          const last = await copies.count() - 1;
          for (const index of new Set([1, Math.floor(last / 2), last])) {
            if (index > 0 && index <= last) copyDarkVariants.push(await copiedFeedback(page, false, copies.nth(index), { run, label, state: "dark" }).catch((error) => ({ error: probeError(error) })));
          }
        }
        let darkCopyFocus: Awaited<ReturnType<typeof hoverCheck>> = [];
        if (interactionEvidence && copyDark && !("error" in copyDark) && copyDark.hover.length) {
          await page.setViewportSize({ width: 360, height: 800 });
          darkCopyFocus = await hoverCheck(page, "code", "focus", 3).catch(() => []);
        }
        return { ...first, copyDark, copyDarkVariants, ...(darkCopyFocus?.length ? { darkCopyFocus } : {}) };
      } finally {
        await dark.surface.context.close();
      }
    });
    await writeEvidence(run, RUN_FILES, "sharedProbes", pages);
  } finally {
    await browser.close();
  }
}

export const loadSharedProbes = async (run: string): Promise<unknown[]> => existsSync(evidencePath(run, RUN_FILES, "sharedProbes")) ? readJson(evidencePath(run, RUN_FILES, "sharedProbes")) : [];
