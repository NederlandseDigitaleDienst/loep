import { textDecoder } from "./text-decoder.ts";
import { DomUtils, parseDocument } from "htmlparser2";
import type { Page } from "playwright";
import { runBlockade } from "../session/blockade.ts";
import { excludedPageNl, outsideSitePath, urlInScope, type Scope } from "../session/safety.ts";
import type { PageData } from "./rundata.ts";

/** Pair like-named links to an explicit search route and a direct address using the recorded DOM. */
export function sameNameSearchDestinations(links: PageData["facts"]["links"]) {
  type Reading = { href: string; name: string; text: string; where: string[]; context: string; description: string | null; region: string | null; search: boolean };
  const grouped = new Map<string, Reading[]>();
  for (const { href, visible, path, text, ax, sentence, region } of links) {
    if (!visible || !href || !URL.canParse(href) || ax?.ignored) continue;
    const url = new URL(href);
    if (!/^https?:$/.test(url.protocol)) continue;
    const name = (ax?.name || text).normalize("NFKC").replace(/\s+/gu, " ").trim();
    if (!name || name.length > 100) continue;
    const search = /(?:^|\/)(?:search|zoeken|zoekresultaten|search-results)(?:\/|\.|$)/i.test(url.pathname);
    if (search && ![...url.searchParams.keys()].some((key) => /^(?:q|query|term|keywords?|search)$/i.test(key) && url.searchParams.get(key)?.trim())) continue;
    const key = `${url.origin}\n${name.toLocaleLowerCase()}`;
    const group = grouped.get(key) ?? [];
    group.push({ href: url.href, name, text, where: path, context: sentence?.slice(0, 320) ?? "", description: ax?.description ?? null, region: region ?? null, search });
    grouped.set(key, group);
  }
  return [...grouped.values()].flatMap((readings) => {
    const searches = readings.filter(({ search }) => search);
    const direct = readings.filter(({ search }) => !search);
    return searches.length && direct.length ? [{ searches: searches.slice(0, 6), direct: direct.slice(0, 10) }] : [];
  });
}

/** Retain the actual context of equal link names and links in generic table cells. */
export function linkPurposeContexts(page: Page) {
  return page.evaluate(() => {
    const main = document.querySelector("main,[role=main]") ?? document.body;
    const clean = (text: string | null | undefined) => text?.replace(/\s+/g, " ").trim().slice(0, 170) ?? "";
    const generic = /^(?:hier|klik hier|deze pagina|meer|lees meer|meer informatie|details|link|here|this page|read more|more)$/i;
    const groups = new Map<string, HTMLAnchorElement[]>();
    const acrossRegions = new Map<string, { link: HTMLAnchorElement; name: string; region: string }[]>();
    for (const link of document.querySelectorAll<HTMLAnchorElement>("a[href]")) {
      if (!link.getClientRects().length || !link.checkVisibility({ visibilityProperty: true }) || !URL.canParse(link.href)) continue;
      const name = clean(link.getAttribute("aria-label") || link.innerText || link.getAttribute("title"));
      if (!name || name.length > 50) continue;
      if (main.contains(link)) {
        const list = groups.get(name) ?? [];
        list.push(link);
        groups.set(name, list);
      }
      const landmark = link.closest("aside,footer,header,nav,main,[role=complementary],[role=contentinfo],[role=banner],[role=navigation],[role=main]");
      if (!landmark) continue;
      const key = name.normalize("NFKC").toLowerCase();
      const list = acrossRegions.get(key) ?? [];
      list.push({ link, name, region: landmark.getAttribute("role") || landmark.localName });
      acrossRegions.set(key, list);
    }
    const described = (link: HTMLAnchorElement, name: string) => (link.getAttribute(name) ?? "").split(/\s+/).filter(Boolean).map((id) => clean(document.getElementById(id)?.textContent)).filter(Boolean);
    const context = (element: Element | null) => element ? { tag: element.localName, text: clean(element.textContent) } : null;
    const table = [];
    const differentDestinations = [];
    const headingNodes = [...main.querySelectorAll("h1,h2,h3,h4,h5,h6,[role=heading]")];
    for (const [name, links] of groups) {
      const destinationTypes = links.map((link) => {
        const href = new URL(link.href);
        return href.origin !== location.origin ? "ander domein" : href.pathname === location.pathname && !!href.hash ? "sectie op deze pagina" : "pagina op dit domein";
      });
      const different = new Set(destinationTypes).size > 1;
      const externalAndFragment = destinationTypes.includes("ander domein") && destinationTypes.includes("sectie op deze pagina");
      for (const [index, link] of links.entries()) {
        const cell = link.closest<HTMLTableCellElement>("td,th");
        const row = cell?.parentElement;
        const headerCells = cell && row instanceof HTMLTableRowElement && row.cells.length > 1
          ? [...row.cells].filter((other) => other !== cell && other.localName === "th").map((other) => clean(other.innerText)) : [];
        const address = new URL(link.href);
        const place = link.closest("[id]")?.id ?? null;
        const linkInfo = { name, href: address.href, containerId: place,
          description: described(link, "aria-describedby"), labelledBy: described(link, "aria-labelledby"), title: link.getAttribute("title") };
        if (cell && generic.test(name) && clean(cell.innerText) === name && row instanceof HTMLTableRowElement) {
          const element = cell.closest<HTMLTableElement>("table");
          const simpleHeader = element?.tHead?.rows.length === 1 ? element.tHead.rows[0] : null;
          const columnHeader = simpleHeader?.cells.length === row.cells.length && [...simpleHeader.cells, ...row.cells].every((item) => item.colSpan === 1 && item.rowSpan === 1)
            ? context(simpleHeader.cells[cell.cellIndex] ?? null) : null;
          table.push({ ...linkInfo, cell: context(cell), columnHeader, headerCells, cellHeaders: (cell.headers || "").split(/\s+/).filter(Boolean).map((id) => context(document.getElementById(id))),
            neighbouringCells: [...row.cells].filter((other) => other !== cell).slice(0, 6).map(context) });
        }
        if (different) {
          const closestTextBlock = link.closest("p,li,td,th,dd,figcaption");
          const heading = headingNodes.findLast((node) => Boolean(link.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_PRECEDING));
          differentDestinations.push({ ...linkInfo, externalAndFragment, destinationType: destinationTypes[index], nearbyText: context(link.parentElement), textBlock: context(closestTextBlock), heading: context(heading ?? null) });
        }
      }
    }
    differentDestinations.sort((a, b) => Number(b.externalAndFragment) - Number(a.externalAndFragment) ||
      Number(a.textBlock !== null) - Number(b.textBlock !== null));
    const repeatedNames = [...acrossRegions.entries()].flatMap(([name, matches]) => {
      if (new Set(matches.map(({ region }) => region)).size < 2 || new Set(matches.map(({ link }) => link.href)).size < 2) return [];
      return [{ name, links: matches.map(({ link, name, region }) => ({
        name, region, href: link.href, childText: clean(link.innerText), nearbyText: context(link.parentElement),
        textBlock: context(link.closest("p,li,td,th,dd,figcaption")),
        description: described(link, "aria-describedby"), labelledBy: described(link, "aria-labelledby"), title: link.getAttribute("title"),
      })) }];
    });
    return { table: table.slice(0, 30), differentDestinations: differentDestinations.slice(0, 120), repeatedNames: repeatedNames.slice(0, 20) };
  });
}

/** Read the beginning of an HTML response without downloading an entire long document. */
async function headingOf(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) return { title: "", heading: "" };
  const decoder = textDecoder();
  let html = "";
  try {
    while (html.length < 65_536) {
      const { done, value } = await reader.read();
      if (done) break;
      html += decoder.decode(value, { stream: true });
      if (/<\/h1>/i.test(html)) break;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  const document = parseDocument(html.slice(0, 65_536));
  const content = (name: string) => {
    const node = DomUtils.findOne((element) => element.name === name, document.children);
    return node ? DomUtils.textContent(node).replace(/\s+/g, " ").trim().slice(0, 180) : "";
  };
  return { title: content("title"), heading: content("h1") };
}

/** Read representative destinations of ambiguous labels and relative document links. */
export async function linkDestinations(page: Page, scope: Scope) {
  const candidates = await page.evaluate(() => {
    const groups = new Map<string, Set<string>>();
    const main = document.querySelector("main,[role=main]") ?? document.body;
    const links = [...main.querySelectorAll<HTMLAnchorElement>("a[href]")].flatMap((anchor) => {
      const source = anchor.getAttribute("href")!;
      const caption = (anchor.getAttribute("aria-label") || anchor.innerText).trim().replace(/\s+/g, " ");
      if (!URL.canParse(anchor.href)) return [];
      const address = new URL(anchor.href);
      if (!caption || !anchor.getClientRects().length || !anchor.checkVisibility({ visibilityProperty: true }) || address.origin !== location.origin
          || address.pathname === location.pathname || address.search || !["http:", "https:"].includes(address.protocol)
          || /(?:^|\/)(?:logout|afmelden|unsubscribe|delete|verwijder|auth|oauth)(?:\/|$)/i.test(address.pathname)) return [];
      const row = anchor.closest("tr,li,dd,p");
      const context = (row as HTMLElement | null)?.innerText.replace(/\s+/g, " ").trim().slice(0, 220) ?? "";
      const eligibleFile = !/^(?:\/|[a-z]+:)/i.test(source) && /\.(pdf|svg|zip|docx|xlsx)(?:#|$)/i.test(source);
      groups.set(caption, (groups.get(caption) ?? new Set()).add(address.href));
      return [{ url: address.href, source, caption, context, eligibleFile }];
    });
    const useful = links.filter(({ eligibleFile, caption }) => eligibleFile || (groups.get(caption)?.size ?? 0) > 1);
    const unique = new Map(useful.map((row) => [row.url, row]));
    return [...unique.values()].sort((a, b) => Number(b.eligibleFile) - Number(a.eligibleFile)).slice(0, 10);
  });
  const blockade = runBlockade()?.blockade;
  return (await Promise.all(candidates.filter(({ url }) => urlInScope(scope, url) && !outsideSitePath(scope, url) && !excludedPageNl(scope, url)).map(async (candidate) => {
    try {
      const url = new URL(candidate.url);
      url.hash = "";
      if (blockade?.refuses(url.href)) return null;
      const options = { redirect: "manual", signal: AbortSignal.timeout(3_000) } as const;
      const head = await fetch(url, { ...options, method: "HEAD" });
      const type = head.headers.get("content-type") ?? "";
      const redirect = head.headers.get("location");
      if (head.status === 429) blockade?.tooMany(url.href, head.headers.get("retry-after") ?? undefined, false);
      if (blockade?.refuses(url.href) || head.status === 429) return { ...candidate, status: head.status, type, redirect };
      if (redirect || !/text\/html/i.test(type)) return { ...candidate, status: head.status, type, redirect };
      const response = await fetch(url, options);
      if (response.status === 429) {
        blockade?.tooMany(url.href, response.headers.get("retry-after") ?? undefined, false);
        await response.body?.cancel().catch(() => undefined);
        return { ...candidate, status: response.status, type, redirect: null };
      }
      return { ...candidate, status: response.status, type: response.headers.get("content-type") ?? type, redirect: response.headers.get("location"), ...(await headingOf(response)) };
    } catch {
      return null;
    }
  }))).flatMap((entry) => entry ?? []);
}
