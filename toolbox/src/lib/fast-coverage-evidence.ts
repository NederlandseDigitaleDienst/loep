import type { expandedNavigation, editSearchFields, navigationOrder } from "./fast-interaction.ts";
import type { Element, RunData } from "./rundata.ts";

type Fields = Awaited<ReturnType<typeof editSearchFields>>;
type Nav = Awaited<ReturnType<typeof navigationOrder>>;
type Panels = Awaited<ReturnType<typeof expandedNavigation>>;
type BrowserProbe = { page: string; fieldsWide?: Fields; fieldsNarrow?: Fields; expandedNarrow?: Panels; layoutWide?: Nav; layoutNarrow?: Nav };

/** Index every measured field by page, width, and panel so the verifier can check coverage directly. */
export function searchCoverage(probes: unknown[]) {
  return (probes as BrowserProbe[]).flatMap(({ page, fieldsWide, fieldsNarrow, expandedNarrow }) => {
    const windows: { width: number; panel: string | null; reading?: Fields; error?: string | undefined }[] = [
      { width: 1280, panel: null, ...(fieldsWide ? { reading: fieldsWide } : {}) }, { width: 360, panel: null, ...(fieldsNarrow ? { reading: fieldsNarrow } : {}) },
    ];
    for (const item of Array.isArray(expandedNarrow) ? expandedNarrow : []) {
      if ("error" in item) windows.push({ width: 360, panel: item.id, error: item.error });
      else if (item.fields) windows.push({ width: 360, panel: item.id, reading: item.fields });
    }
    return windows.map(({ width, panel, reading, error }) => {
      if (!Array.isArray(reading?.rows)) return { page, width, panel, error, measured: false };
      const rows = reading.rows.map((row) => row.error ? { error: row.error } : ({
        field: row.before?.html, valueBefore: row.before?.value, valueTyped: row.typed?.value,
        focusAfterTyping: row.afterTyping?.name ?? row.afterTyping?.tag, focusAfterTab: row.afterTab?.name ?? row.afterTab?.tag,
        changedUrl: row.changedUrl, windowsBefore: row.windows, windowsAfter: row.windowsAfter, popups: row.popups, requests: row.requests,
        visibleAfterTyping: { labels: row.typed?.labels, cues: row.typed?.cues },
      }));
      return { page, width, panel, measured: true, fieldsInDom: reading.present, visible: reading.visible, trials: rows };
    });
  });
}

/** Compare only links which recur as peers of one another in the same navigation region. */
export function navigationComparisons(probes: unknown[]) {
  type Variant = { pages: string[]; width: number; panel: string | null; region: string; parent: string | null; links: { href: string; name: string }[] };
  const grouped = new Map<string, Map<string, Variant>>();
  const windowsMeasured: { page: string; width: number; panel: string | null; regions: number }[] = [];
  const failed: { page: string; panel: string; error: string }[] = [];
  for (const { page, layoutWide, layoutNarrow, expandedNarrow } of probes as BrowserProbe[]) {
    const entries: { width: number; panel: string | null; layout: Nav | undefined }[] = [{ width: 1280, panel: null, layout: layoutWide }, { width: 360, panel: null, layout: layoutNarrow }];
    for (const opened of Array.isArray(expandedNarrow) ? expandedNarrow : []) {
      if ("navigation" in opened && opened.reached !== false) entries.push({ width: 360, panel: opened.id, layout: opened.navigation });
      else if ("error" in opened && opened.error) failed.push({ page, panel: opened.id, error: opened.error });
    }
    for (const { width, panel, layout } of entries) {
      if (!Array.isArray(layout)) continue;
      windowsMeasured.push({ page, width, panel, regions: layout.length });
      for (const { region, order } of layout) {
        const peers = new Map<string | null, Variant["links"]>();
        for (const link of order) {
          if (!link.href || !["a", "link"].includes(link.tag)) continue;
          const parent = link.parentLink ?? null;
          const list = peers.get(parent) ?? [];
          list.push({ href: link.href, name: (link.name || link.text || link.title || "").replace(/\s+/g, " ").trim() });
          peers.set(parent, list);
        }
        for (const [parent, links] of peers) {
          const key = JSON.stringify([width, panel, region, parent]);
          const byOrder = grouped.get(key) ?? new Map<string, Variant>();
          const fingerprint = JSON.stringify(links);
          const variant = byOrder.get(fingerprint) ?? { pages: [], width, panel, region, parent, links };
          if (!variant.pages.includes(page)) variant.pages.push(page);
          byOrder.set(fingerprint, variant);
          grouped.set(key, byOrder);
        }
      }
    }
  }
  const reversed: { leftPages: string[]; rightPages: string[]; width: number; panel: string | null; region: string; parent: string | null; first: string; second: string }[] = [];
  const relabelled: { leftPages: string[]; rightPages: string[]; width: number; panel: string | null; region: string; parent: string | null; href: string; first: string; second: string }[] = [];
  const groups = [...grouped.values()].map((variants) => [...variants.values()]);
  let compared = 0;
  for (const variants of groups) for (const [index, left] of variants.entries()) for (const right of variants.slice(index + 1)) {
    const leftPages = left.pages.filter((page) => !right.pages.includes(page));
    const rightPages = right.pages.filter((page) => !left.pages.includes(page));
    if (!leftPages.length || !rightPages.length) continue;
    const pair = { leftPages, rightPages, width: left.width, panel: left.panel, region: left.region, parent: left.parent };
    const uniqueLinks = (v: Variant) => new Map(v.links.filter((link) => v.links.filter(({ href }) => href === link.href).length === 1).map(({ href, name }, index) => [href, { name, index }]));
    const a = uniqueLinks(left);
    const b = uniqueLinks(right);
    const shared = [...a.keys()].filter((href) => b.has(href));
    if (!shared.length) continue;
    compared++;
    for (const [index, href] of shared.entries()) {
      if (a.get(href)!.name !== b.get(href)!.name) relabelled.push({ ...pair, href, first: a.get(href)!.name, second: b.get(href)!.name });
      for (const next of shared.slice(index + 1)) if (b.get(href)!.index > b.get(next)!.index) reversed.push({ ...pair, first: href, second: next });
    }
  }
  return { windowsMeasured, failed, regionsCompared: groups.length, differentVariantsCompared: compared,
    reversed: reversed.slice(0, 25), reversedCount: reversed.length, relabelled: relabelled.slice(0, 35), relabelledCount: relabelled.length,
    samples: groups.flatMap((rows) => rows.slice(0, 2).map(({ links, ...row }) => ({ ...row, links: links.slice(0, 14), linksMeasured: links.length }))).slice(0, 24) };
}

/** Preserve the visible positions of navigation links and neighbouring operable elements. */
export function navigationControlOrder(probes: unknown[]) {
  return (probes as BrowserProbe[]).flatMap(({ page, layoutWide, layoutNarrow, expandedNarrow }) => {
    const windows = [{ width: 1280, panel: null, layout: layoutWide }, { width: 360, panel: null, layout: layoutNarrow },
      ...(Array.isArray(expandedNarrow) ? expandedNarrow.flatMap((opened) => "navigation" in opened && opened.reached !== false ? [{ width: 360, panel: opened.id, layout: opened.navigation }] : []) : [])];
    return windows.flatMap(({ width, panel, layout }) => {
      if (!Array.isArray(layout)) return [];
      const regions = layout.flatMap(({ region, order, total }) => {
        const controls = order.filter(({ tag, href }) => tag !== "a" || !href);
        if (!controls.length) return [];
        // The large content menus need the surrounding positions, not a second copy of every link.
        const selected = order.length <= 18 ? order : order.filter((item, index) => controls.includes(item) || controls.includes(order[index - 1]!) || controls.includes(order[index + 1]!));
        return [{ region, total, sequence: selected.map(({ tag, name, text, title, href, row, column }) => ({ tag, label: name || text || title, href, row, column })) }];
      });
      return [{ page, width, panel, regions }];
    });
  });
}

/** Exact DOM and accessibility-tree additions or changes after a tested action. */
export function openedStateChanges(run: RunData) {
  const describe = ({ tag, path, text, roleAttr, ax, region, ariaHidden }: Element) => ({
    tag, where: path.at(-1), text: text.slice(0, 160), roleAttr, role: ax?.role, name: ax?.name,
    properties: ax?.properties, ignored: ax?.ignored, ariaHidden, region,
  });
  return (run.siteStates?.states ?? []).flatMap((state) => {
    const actual = run.stateEvidence?.[state.id];
    const base = run.pages.find(({ item }) => item.url === state.url);
    if (!state.reached || !actual || !base) return [];
    const changed = (after: Element[], before: Element[]) => {
      const original = new Map(before.filter(({ visible }) => visible).map((el) => [el.path.join(" >>> "), JSON.stringify(describe(el))]));
      const rows = after.filter((el) => el.visible && JSON.stringify(describe(el)) !== original.get(el.path.join(" >>> "))).map(describe);
      return { total: rows.length, examples: rows.slice(0, 18) };
    };
    const model = [...(run.siteModel?.components ?? []), ...(run.siteModel?.processes ?? [])];
    return [{ page: base.label, state: state.id, action: model.find(({ id }) => id === state.id)?.descriptionNl, viewport: state.viewport,
      snapshot: state.files.accessibilityTree, panel: actual.openedPanel, headings: changed(actual.headings ?? [], base.facts.headings), landmarks: changed(actual.landmarks ?? [], base.facts.landmarks),
      controls: changed(actual.controls ?? [], base.facts.controls), links: changed(actual.links ?? [], base.facts.links), clickables: changed(actual.clickables ?? [], base.facts.clickables ?? []) }];
  });
}
