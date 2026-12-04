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
    textScaling: { note: "", blocks: 0, comparedWithZoom: 0, doubledByZoom: 0, doubledByTextOnly: 0, onlyByTextOnly: [], byNeither: [], textOnly: { newlyClipped: [], textGone: [], controlsGone: [], horizontalScroll: false } },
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

/** The interaction probe of a completed sweep: it ran, and had nothing to press keys on or point at. */
function coveredStates(): NonNullable<RunData["states"]> {
  return {
    dialogs: [],
    formErrors: [],
    singleKeys: { pagesExamined: 0, keysPressed: [], reactions: [], states: [] },
    hover: [],
    examined: { triggers: 0, forms: 0, hoverTargets: 0 },
    hoverCoverage: { limit: 0, found: 0, examined: 0, notExamined: 0, notExaminedExamples: [], kinds: 0, narrowPages: [], states: [] },
    downEventCoverage: { limit: 0, kindsFound: 0, examined: 0, goneBeforePress: [], notExamined: 0, notExaminedExamples: [], pagesWithOwnListener: [], pagesWithOnlyDelegatedListener: [], pagesWithoutListener: 0, narrowPages: [], states: [] },
    skipped: [],
  };
}

/** The states of the site model as a completed sweep leaves them: none, because there was nothing to open. */
function coveredSiteStates(): NonNullable<RunData["siteStates"]> {
  return { siteSha256: "", seeded: { blockers: [], cookies: 0, storedValues: 0 }, dismissals: [], states: [] };
}

export function coveredRun(pages: PageData[], extra: Partial<RunData> = {}): RunData {
  return {
    dir: "",
    inventory: { baseUrl: "https://site.test/", notFoundProbe: "", skipped: [], totals: {} },
    sample: { items: [] },
    pages,
    states: coveredStates(),
    siteStates: coveredSiteStates(),
    contrast: coveredContrast(pages),
    ...extra,
  } as unknown as RunData;
}
