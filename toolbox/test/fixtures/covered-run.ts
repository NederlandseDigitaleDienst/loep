import type { PageData, RunData } from "../../src/lib/rundata.ts";

/**
 * A page and a run as a completed sweep leaves them: every measurement the gate's coverage check
 * asks for is there, so that `tasks` may write judgment tasks on it (#765). Tests that build a
 * run by hand start from this and take away what their case is about.
 */
export function coveredPage(label: string, url: string, extra: Record<string, unknown> = {}): PageData {
  return {
    label,
    item: { url, kind: "structured", status: 200, slug: label },
    dir: `pages/${label}`,
    facts: { links: [], controls: [] },
    engines: { light: {}, dark: {} },
    tabwalk: { outcome: "completed", stopCount: 0, stops: [] },
    tabwalkDark: { outcome: "completed", stopCount: 0, stops: [] },
    tabwalkNarrow: { outcome: "completed", stopCount: 0, stops: [] },
    reflow: { content: {} },
    zoom200: { content: {} },
    portrait: { content: {} },
    textspacing: { controls: {} },
    content: {},
    targets: [],
    skiplink: {},
    motion: { runningAnimations: 0, longOrInfinite: [], gifImages: 0, autoplayMedia: 0, marqueeBlink: 0, intervals: [], longTimeouts: [] },
    scrollRegions: [],
    smallest: { viewport: { width: 320, height: 640 }, targets: [], links: [], controls: [], textspacing: { controls: {} } },
    narrow: { links: [], controls: [] },
    order: {},
    order320: {},
    spacedText: { candidates: [] },
    languages: { minWords: 5, textAlternatives: [] },
    pictures: { pictures: [], recognised: 0 },
    widths: { widthsTried: [], breakpoints: [], controls: [], measuredAt: [] },
    ...extra,
  } as unknown as PageData;
}

/** The contrast measurement of a completed sweep: light and dark, wide and at 320 pixels, with the pointer and focus. */
function coveredContrast(pages: PageData[]): RunData["contrast"] {
  return pages.flatMap((page) =>
    ["light", "dark"].flatMap((scheme) => [
      { slug: page.item.slug, scheme, hoverFocus: { controls: 0, measured: 0, withoutText: 0, fromPicture: 0, rows: [] } },
      { slug: page.item.slug, scheme, width: 320 },
    ]),
  ) as unknown as RunData["contrast"];
}

export function coveredRun(pages: PageData[], extra: Partial<RunData> = {}): RunData {
  return {
    dir: "",
    inventory: { baseUrl: "https://site.test/", notFoundProbe: "", skipped: [], totals: {} },
    sample: { items: [] },
    pages,
    states: null,
    contrast: coveredContrast(pages),
    ...extra,
  } as unknown as RunData;
}
