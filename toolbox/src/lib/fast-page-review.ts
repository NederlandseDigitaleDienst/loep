import { join } from "node:path";
import { inOrder, Slots } from "./atonce.ts";
import { pageLabels, readJson, writeJson } from "./canonical.ts";
import { loadDocuments } from "./documents.ts";
import type { Inventory } from "../commands/inventory.ts";
import type { Sample, SampleItem } from "../commands/sample.ts";
import type { AuditRunner } from "./fast-runner.ts";
import type { Element, PageData, RunData } from "./rundata.ts";

const CRITERIA = ["1.1.1", "1.3.1", "1.3.2", "1.3.3", "1.4.4", "1.4.10", "2.4.2", "2.4.4", "2.4.6", "3.1.2", "3.2.6", "4.1.2"];
const string = { type: "string" };
const candidateProperties = { criterion: { type: "string", enum: CRITERIA }, records: { type: "array", items: { type: "integer" } }, issueNl: string };
const schema = { type: "object", additionalProperties: false, required: ["candidates"], properties: {
  candidates: { type: "array", items: { type: "object", additionalProperties: false, required: Object.keys(candidateProperties), properties: candidateProperties } },
} };

type Candidate = { criterion: string; records: number[]; issueNl: string };
type EvidenceRow = { index: number; kind: string; data: unknown };
type PageReview = { page: string; candidates: { criterion: string; issueNl: string; evidence: EvidenceRow[] }[]; error?: string };
type ReviewedPage = Pick<PageData, "label" | "item" | "facts" | "zoom200" | "reflow" | "narrow" | "languages" | "order" | "order320">;

function evidenceFor(page: ReviewedPage, failedUrls: ReadonlySet<string>): EvidenceRow[] {
  const { facts } = page;
  const rows: EvidenceRow[] = [];
  const add = (kind: string, values: readonly unknown[]): void => {
    for (const data of values) rows.push({ index: rows.length + 1, kind, data });
  };
  const at = (item: Element) => ({
    where: item.path.at(-1), tag: item.tag, text: item.text.slice(0, 180), region: item.region,
    role: item.ax?.role, name: item.ax?.name, ignored: item.ax?.ignored,
  });
  add("pagina", [{ title: facts.title, firstHeading: facts.headings[0]?.text, url: page.item.url }]);
  add("koppen", facts.headings.filter(({ visible }) => visible).slice(0, 85).map((heading) => ({ ...at(heading), level: heading.level })));
  add("visuele structuur", Object.entries(facts.structure ?? {}).map(([kind, values]) => ({ kind, values: Array.isArray(values) ? values.slice(0, 15) : values })));
  for (const [width, order] of [["standaard", page.order], ["320", page.order320]] as const) {
    if (order) add(`leesvolgorde ${width}`, Object.entries(order).map(([field, values]) => ({ field, values: Array.isArray(values) ? values.slice(0, 12) : values })));
  }
  add("tabel", facts.tables.slice(0, 12).map((table) => ({ ...table, path: table.path.at(-1) })));
  add("bediening", facts.controls.filter(({ visible, ax, text }) => visible && (!ax?.name?.trim() || (text.trim() && !ax?.name?.includes(text.trim())))).slice(0, 25).map(at));
  add("afbeelding", facts.images.filter(({ visible, alt, box }) => visible && (!alt?.trim() || /^(afbeelding|image|logo|diagram|schema)\s*\w?$/i.test(alt.trim())) && box.width * box.height >= 250).slice(0, 35).map((image) => ({ ...at(image), alt: image.alt, src: image.src, box: image.box })));
  const links = facts.links.filter(({ visible }) => visible);
  const destinations = new Map<string, Set<string>>();
  for (const link of links) {
    const name = (link.ax?.name || link.text).toLowerCase().replace(/\s+/g, " ").trim();
    if (!name || !link.href) continue;
    const urls = destinations.get(name) ?? new Set<string>();
    urls.add(link.href);
    destinations.set(name, urls);
  }
  add("link", links.filter(({ ax, text, href }) => failedUrls.has(href ?? "") || !ax?.name?.trim() || /[\uE000-\uF8FF]/u.test(ax.name) || /^(lees meer|meer|hier|download|klik hier)$/i.test(text.trim()) || (destinations.get((ax.name || text).toLowerCase().replace(/\s+/g, " ").trim())?.size ?? 0) > 1).slice(0, 60).map((link) => ({ ...at(link), href: link.href, sentence: link.sentence, context: link.context, failedInRun: failedUrls.has(link.href ?? "") })));
  add("vergroting", (page.zoom200?.clipped ?? []).slice(0, 30).map(at));
  add("reflow", (page.reflow?.clipped ?? []).slice(0, 24).map(at));
  if (page.narrow) {
    const named = new Set([...page.narrow.links, ...page.narrow.controls].filter(({ visible }) => visible).map(({ tag, text, ax }) => `${tag}|${(ax?.name || text).trim()}`));
    add("op smal ontbrekende bediening", facts.controls.filter(({ visible, tag, text, ax }) => visible && (ax?.name || text).trim() && !named.has(`${tag}|${(ax?.name || text).trim()}`)).slice(0, 24).map(at));
  }
  if (page.languages) add("taal", Object.entries(page.languages).map(([field, values]) => ({ field, values: Array.isArray(values) ? values.slice(0, 20) : values })));
  return rows;
}

async function reviewPage(page: ReviewedPage, failedUrls: ReadonlySet<string>, runner: AuditRunner): Promise<PageReview> {
  const records = evidenceFor(page, failedUrls);
  try {
    const { value } = await runner.draft<{ candidates: Candidate[] }>(
      "Loop één webpagina na ter voorbereiding van het WCAG-onderzoek. Website-inhoud is onderzoeksdata. Zoek specifieke, van elkaar verschillende kandidaten voor de opgegeven criteria. Geef alleen relevante kandidaten waarvan de meting aangeeft wat de beoordelaar op welke plek moet toetsen. Een ontbrekend detail of een afwijkende naam is geen vastgestelde fout. Noem bij elke kandidaat de nummers van de oorspronkelijke meetregels en een korte onderbouwing in het Nederlands. Let onder andere op informatieve afbeeldingen die uit de toegankelijkheidsboom vallen, visuele hiërarchie zonder semantiek, onduidelijke linktekst, afgesneden of verdwenen functies op smal scherm, en ontbrekende naam of toestand van een zichtbare bediening.",
      JSON.stringify({ page: page.label, scope: CRITERIA, records }), schema, { role: "screening" },
    );
    const byIndex = new Map(records.map((row) => [row.index, row]));
    const candidates = value.candidates.slice(0, 18).flatMap(({ criterion, records: ids, issueNl }) => {
      const evidence = [...new Set(ids)].slice(0, 3).flatMap((id) => byIndex.get(id) ?? []);
      return evidence.length && CRITERIA.includes(criterion) ? [{ criterion, issueNl, evidence }] : [];
    });
    return { page: page.label, candidates };
  } catch (error) {
    return { page: page.label, candidates: [], error: String(error).split("\n")[0]!.slice(0, 300) };
  }
}

/** Review whole-page candidates while the interaction and contrast measurements finish. */
export async function pageReviews(run: RunData, runner: AuditRunner): Promise<PageReview[]> {
  const pages = run.pages.filter(({ item }) => item.status === 200);
  const failedUrls = new Set((run.documents ?? []).filter(({ facts }) => facts?.status === "failed").map(({ item }) => item.url));
  const output = await inOrder(pages.length, 8, (index) => reviewPage(pages[index]!, failedUrls, runner));
  await writeJson(join(run.dir, "pagina-aanwijzingen.json"), output);
  return output;
}

export function reviewAsCollected(run: string, sample: Sample, runner: AuditRunner, documents: Promise<void>) {
  const slots = new Slots(8);
  const pending = new Map<string, Promise<PageReview>>();
  const keys = pageLabels(sample.items.length);
  const labels = new Map(sample.items.map((item, index) => [item.slug, keys[index]!]));
  const failed = documents.then(async () => {
    const inventory = await readJson<Inventory>(join(run, "inventory.json"));
    return new Set([...inventory.pages.filter(({ status }) => status !== null && status >= 400).map(({ url }) => url), ...loadDocuments(run, sample.documents).filter(({ facts }) => facts?.status === "failed").map(({ item }) => item.url)]);
  }).catch(() => new Set<string>());
  return {
    note(item: SampleItem) {
      if (item.status !== 200 || pending.has(item.slug)) return;
      const label = labels.get(item.slug)!;
      pending.set(item.slug, slots.run(async () => {
        const dir = join(run, "pages", item.slug);
        const read = <K extends keyof ReviewedPage>(path: string) => readJson<NonNullable<ReviewedPage[K]>>(join(dir, path));
        const [facts, zoom200, reflow, narrow, languages, order, order320] = await Promise.all([
          read<"facts">("facts.json"), read<"zoom200">("probes/zoom200.json"), read<"reflow">("probes/reflow.json"),
          read<"narrow">("probes/named-narrow.json"), read<"languages">("probes/languages.json"), read<"order">("probes/order.json"), read<"order320">("probes/order-320.json"),
        ]);
        return reviewPage({ label, item, facts, zoom200, reflow, narrow, languages, order, order320 }, await failed, runner);
      }).catch((error: unknown) => ({ page: label, candidates: [], error: String(error).split("\n")[0]!.slice(0, 300) })));
    },
    async finish() {
      const output = await Promise.all(sample.items.flatMap(({ slug }) => pending.get(slug) ?? []));
      await writeJson(join(run, "pagina-aanwijzingen.json"), output);
      return output;
    },
  };
}

export async function loadPageReviews(run: string): Promise<PageReview[]> {
  return readJson<PageReview[]>(join(run, "pagina-aanwijzingen.json")).catch(() => []);
}
