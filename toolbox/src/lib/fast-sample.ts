import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { DomUtils, parseDocument } from "htmlparser2";
import { normaliseUrl, type Inventory } from "../commands/inventory.ts";
import { mainAddresses, type Sample, type SampleItem } from "../commands/sample.ts";
import { inOrder } from "./atonce.ts";
import { stableId } from "./canonical.ts";
import type { SampleDocument } from "./documents.ts";
import { readPublicMarkup } from "./fast-probes.ts";
import type { SiteModel } from "./sitemodel.ts";

/** Confirm how each image document is offered, without adding the linking pages to the sample. */
export async function freshImageDocumentLinks(documents: readonly SampleDocument[], origin: string) {
  const targets = new Map(documents.filter(({ kind }) => kind === "image").map(({ url, linkedFrom }) => [normaliseUrl(url), linkedFrom.map(({ page }) => page)]));
  const addresses = [...new Set([...targets.values()].flat())].filter((address) => URL.parse(address)?.origin === origin).slice(0, 20);
  const results = await inOrder(addresses.length, 3, async (index) => {
    const page = addresses[index]!;
    const source = await readPublicMarkup(page, origin, /^text\/html(?:[; ]|$)/i);
    if (!source) return [];
    const markup = parseDocument(source);
    const base = DomUtils.findOne(({ name, attribs }) => name === "base" && !!attribs.href, markup.children);
    const baseUrl = base ? URL.parse(base.attribs.href!, page)?.href ?? page : page;
    const textOf = (element: Parameters<typeof DomUtils.textContent>[0], limit: number) => DomUtils.textContent(element).replace(/\s+/g, " ").trim().slice(0, limit);
    return DomUtils.findAll(({ name, attribs }) => name === "a" && !!attribs.href, markup.children).flatMap((anchor) => {
      const { href, download } = anchor.attribs;
      const url = URL.parse(href!, baseUrl);
      if (!url || !targets.has(normaliseUrl(url.href))) return [];
      let context = anchor.parent;
      while (context && "name" in context && !["p", "li", "td", "figure", "div", "section"].includes(context.name)) context = context.parent;
      const text = textOf(anchor, 250);
      return [{ url: normaliseUrl(url.href), link: { page, text, context: context ? textOf(context, 650) : text, ...(download === undefined ? {} : { download }) } }];
    });
  });
  const links = new Map<string, SampleDocument["linkedFrom"]>();
  for (const { url, link } of results.flat()) {
    const rows = links.get(url) ?? [];
    if (rows.some(({ page, text }) => page === link.page && text === link.text)) continue;
    rows.push(link);
    links.set(url, rows);
  }
  return links;
}

const FEATURES = {
  graphicDocument: "een inhoudelijke afbeelding met een documentversie",
  graphicTable: "een afbeelding in tabelinhoud",
  textAndImage: "een inhoudelijk diagram of gegevensmodel",
  longHeading: "een lange hoofdkop die op een smal scherm moet afbreken",
  embeddedIllustration: "een externe bron met een inhoudelijke illustratie in de pagina",
  fileFormats: "een artikel met verschillende bestandsformaten voor hetzelfde onderwerp",
  diverseStructure: "een andere combinatie van tabellen en codevoorbeelden",
  sectionStart: "een sectiestart met eigen inhoud en navigatie",
} as const;
type Feature = keyof typeof FEATURES;
const diagram = /diagram|schema|model|kaart|atlas|grafiek|chart|visualisatie|infographic/i;

function profile(html: string, url: string): { features: Feature[]; figures: number } {
  const tree = parseDocument(html);
  const main = DomUtils.findOne((element) => element.name === "main" || element.attribs.role === "main", tree.children);
  if (!main) return { features: [], figures: 0 };
  const tags = DomUtils.findAll((element) => ["img", "object", "svg", "a", "pre", "table"].includes(element.name), main.children);
  const images = tags.filter(({ name }) => ["img", "object", "svg"].includes(name));
  const figures = images.filter(({ attribs }) => diagram.test(`${attribs.src ?? attribs.data ?? ""} ${attribs.alt ?? ""} ${attribs["aria-label"] ?? ""}`));
  const links = tags.filter(({ name, attribs }) => name === "a" && /\.pdf(?:[?#]|$)/i.test(attribs.href ?? ""));
  const features: Feature[] = [];
  if (figures.length > 0 && links.length > 0) features.push("graphicDocument");
  if (images.some((image) => {
    let ancestor = image.parent;
    while (ancestor && ancestor !== main) {
      if ("name" in ancestor && ancestor.name === "table") return true;
      ancestor = ancestor.parent;
    }
    return false;
  })) features.push("graphicTable");
  if (figures.length > 0) features.push("textAndImage");
  const headings = DomUtils.findAll((element) => /^(h1|h2)$/.test(element.name), main.children);
  if (headings.some((heading) => DomUtils.textContent(heading).trim().split(/\s+/).some((word) => word.length >= 23))) features.push("longHeading");
  if (images.some(({ name, attribs }) => name === "object" && /^image\//i.test(attribs.type ?? ""))) features.push("embeddedIllustration");
  const formats = new Set(tags.flatMap(({ name, attribs }) => {
    const format = name === "a" && /\.(ttl|jsonld|rdf|xml|json|csv|xlsx|pdf|zip)(?:[?#]|$)/i.exec(attribs.href ?? "")?.[1];
    return format ? [format.toLowerCase()] : [];
  }));
  if (formats.size > 1) features.push("fileFormats");
  if (tags.some(({ name }) => name === "table") && tags.some(({ name }) => name === "pre")) features.push("diverseStructure");
  if (new URL(url).pathname.split("/").filter(Boolean).length === 1 && DomUtils.textContent(main).trim().length > 300) features.push("sectionStart");
  return { features, figures: figures.length };
}

/** Extend a new structured draw with a few observed content forms that otherwise lack a representative. */
export async function expandFastSample(run: string, inventory: Inventory, model: SiteModel, sample: Sample): Promise<Sample> {
  if (sample.method !== "structured-plus-random") return sample;
  const remaining = Math.max(0, Math.min(8, 24 - sample.items.length));
  if (!remaining) return sample;
  const primary = mainAddresses(inventory.pages);
  const aliases = new Map<string, string[]>();
  for (const [alias, url] of primary) {
    if (alias === url) continue;
    const addresses = aliases.get(url) ?? [];
    addresses.push(alias);
    aliases.set(url, addresses);
  }
  const types = new Map(model.pageTypes.flatMap((type) => type.pages.map((url) => [url, type.id] as const)));
  const inModel = inventory.pages.filter((page) => page.status === 200 && page.title && types.has(page.url) && primary.get(page.url) === page.url);
  const candidates = inModel.filter((page) => (page.words ?? 0) <= 5000);
  const profiles = await inOrder(candidates.length, 8, async (index) => {
    const page = candidates[index]!;
    const html = await readFile(join(run, "pages", page.slug, "page.html"), "utf8").catch(() => "");
    return { page, ...profile(html, page.url) };
  });
  const chosen = new Set(sample.items.map(({ url }) => url));
  const seen = new Set(profiles.filter(({ page }) => chosen.has(page.url)).flatMap(({ features }) => features));
  const added: SampleItem[] = [];
  const add = (page: Inventory["pages"][number], reason: string): void => {
    if (added.length >= remaining || chosen.has(page.url)) return;
    const { url, slug, title, status, templateHash, contentHash } = page;
    added.push({ id: stableId("s", url), url, slug, title, status, templateHash, contentHash, aliases: (aliases.get(url) ?? []).sort(), kind: "structured", reason: `inhoudsvariatie uit de inventaris: ${reason}` });
    chosen.add(url);
    for (const name of profiles.find((entry) => entry.page === page)?.features ?? []) seen.add(name);
  };

  // Composite print views can have identical templates while gathering very different sections.
  const composite = inModel.filter(({ url, words }) => (words ?? 0) >= 1_000 && /\/_print\/[^/]+\/?$/.test(new URL(url).pathname));
  const compositeSlots = Math.max(0, Math.min(2, 3 - composite.filter(({ url }) => chosen.has(url)).length));
  for (const page of composite.filter(({ url }) => !chosen.has(url)).sort((a, b) => (b.words ?? 0) - (a.words ?? 0)).slice(0, compositeSlots)) {
    add(page, "een afdrukweergave die een afzonderlijke sectie samenbrengt");
  }

  // A machine-readable representation is often reached from the ordinary article.
  const parentOfFormat = new Set(sample.items.filter(({ url }) => /\/index\.(?:jsonld|ttl|rdf|nt|xml)$/i.test(new URL(url).pathname)).map(({ url }) => url.replace(/\/index\.[^/]+$/, "")));
  const article = candidates.find(({ url }) => !chosen.has(url) && parentOfFormat.has(url.replace(/\/$/, "")));
  if (article) add(article, "de publieksweergave naast een gekozen machineleesbare versie");

  const sectionsWithExamples = new Set(sample.items.map(({ url }) => new URL(url).pathname.split("/").filter(Boolean)).filter((parts) => parts.length > 1).map(([section]) => section));
  const sectionEntry = profiles.find(({ page, features }) => !chosen.has(page.url) && features.includes("sectionStart") && sectionsWithExamples.has(new URL(page.url).pathname.split("/").filter(Boolean)[0]));
  if (sectionEntry) add(sectionEntry.page, "de ingang van een sectie waarvan al een dieper voorbeeld is gekozen");

  for (const feature of Object.keys(FEATURES) as Feature[]) {
    if (added.length === remaining || seen.has(feature)) continue;
    const choices = profiles.filter(({ page, features }) => !chosen.has(page.url) && features.includes(feature));
    if (!choices.length) continue;
    choices.sort((a, b) => {
      const unique = (item: typeof a) => item.features.filter((name) => !seen.has(name)).length;
      const brief = (item: typeof a) => item.page.words ?? 0;
      return unique(b) - unique(a) || Math.min(3, b.figures) - Math.min(3, a.figures) || brief(a) - brief(b) || a.page.url.localeCompare(b.page.url);
    });
    add(choices[0]!.page, FEATURES[feature]);
  }
  if (!added.length) return sample;
  const pageTypes = sample.pageTypes?.map((type) => {
    const extra = added.filter(({ url }) => types.get(url) === type.id);
    return extra.length ? { ...type, examined: type.examined + extra.length, reasonNl: `${type.reasonNl} ${extra.map(({ reason }) => reason).join(". ")}.` } : type;
  });
  return { ...sample, items: [...sample.items, ...added].sort((a, b) => a.url.localeCompare(b.url)),
    note: `${sample.note} Op basis van de huidige browserinventaris zijn ${added.length} extra voorbeelden van inhoudsvariatie gekozen.`,
    ...(pageTypes ? { pageTypes } : {}),
  };
}
