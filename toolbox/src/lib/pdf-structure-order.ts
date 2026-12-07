import { DomUtils, parseDocument } from "htmlparser2";
import { isTag, type Element } from "domhandler";

type Point = { x: number; y: number };
type Box = { left: number; top: number; right: number; bottom: number };
type TextRow = { text: string; top: number; left: number; height: number; width: number; hrefs?: string[] };
const DISTANCE_TO_NODE = 3;

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const area = (box: Box) => (box.right - box.left) * (box.bottom - box.top);
const center = (points: Point[]) => ({
  x: points.reduce((sum, point) => sum + point.x, 0) / points.length,
  y: points.reduce((sum, point) => sum + point.y, 0) / points.length,
});
const bounds = (points: Point[]): Box => ({
  left: Math.min(...points.map(({ x }) => x)), right: Math.max(...points.map(({ x }) => x)),
  top: Math.min(...points.map(({ y }) => y)), bottom: Math.max(...points.map(({ y }) => y)),
});

function paths(node: Element) {
  const [a, b, c, d, x, y] = (node.attribs.transform ?? "").split(/\s+/).map(Number);
  if ([a, b, c, d, x, y].some((value) => !Number.isFinite(value))) return [];
  const subpaths: { points: Point[]; closed: boolean }[] = [];
  for (const command of node.children.filter(isTag)) {
    if (command.name === "moveto") subpaths.push({ points: [], closed: false });
    const subpath = subpaths.at(-1);
    if (!subpath) continue;
    if (command.name === "closepath") subpath.closed = true;
    const px = Number(command.attribs.x3 ?? command.attribs.x);
    const py = Number(command.attribs.y3 ?? command.attribs.y);
    if (Number.isFinite(px) && Number.isFinite(py)) subpath.points.push({ x: a! * px + c! * py + x!, y: b! * px + d! * py + y! });
  }
  return subpaths;
}

function boxAt(point: Point, boxes: Box[]): Box | undefined {
  return boxes.find((box) => point.x >= box.left && point.x <= box.right && point.y >= box.top && point.y <= box.bottom);
}

function distanceToEdge(point: Point, box: Box): number {
  const dx = Math.max(box.left - point.x, point.x - box.right, 0);
  const dy = Math.max(box.top - point.y, point.y - box.bottom, 0);
  if (dx || dy) return Math.hypot(dx, dy);
  return Math.min(point.x - box.left, box.right - point.x, point.y - box.top, box.bottom - point.y);
}

const normalized = (text: string) => text.normalize("NFKC").replace(/\s+/g, " ").trim();

function readableTagOrder(tree: string, pageNumber: number) {
  const ancestors: { type: string; indent: number; line: number }[] = [];
  const result: { label: string; ancestry: { type: string; indent: number; line: number }[] }[] = [];
  for (const [line, value] of tree.split("\n").entries()) {
    const tag = /^(\s*)(\S+)\s+\[p(\d+)[^\]]*\](?:\s+"(.*)")?\s*$/.exec(value);
    if (!tag) continue;
    const [, spaces, type, page, label] = tag;
    const indent = spaces!.length;
    while (ancestors.length && ancestors.at(-1)!.indent >= indent) ancestors.pop();
    ancestors.push({ type: type!, indent, line: line + 1 });
    if (Number(page) === pageNumber && label) result.push({ label: normalized(label), ancestry: [...ancestors] });
  }
  return result;
}

type TagPath = ReturnType<typeof readableTagOrder>[number]["ancestry"];

function commonStructure(paths: TagPath[]) {
  const shared = paths[0]?.findLast(({ line }) => paths.every((path) => path.some((tag) => tag.line === line)));
  return shared ? `${shared.type}:${shared.line}` : null;
}

const tagPath = (path: TagPath) => path.map(({ type, line }) => `${type}:${line}`);

function inside(outline: Point[], point: Point): boolean {
  let enclosed = false;
  for (const [index, first] of outline.entries()) {
    const next = outline[(index + 1) % outline.length]!;
    if ((first.y > point.y) !== (next.y > point.y) && point.x < first.x + (next.x - first.x) * (point.y - first.y) / (next.y - first.y)) enclosed = !enclosed;
  }
  return enclosed;
}

/** Record text and links inside nested, drawn areas and where the same text belongs in the tag tree. */
export function pdfReadingGroups(trace: string, rows: TextRow[], tagText: string, pageNumber: number, scale: number) {
  const tags = new Map<string, TagPath | null>();
  for (const { label, ancestry } of readableTagOrder(tagText, pageNumber)) tags.set(label, tags.has(label) ? null : ancestry);
  if (!tags.size) return [];
  const nodes = DomUtils.findAll((node) => node.name === "stroke_path", parseDocument(trace, { xmlMode: true }).children);
  const outlines = nodes.flatMap((node) => {
    const parts = paths(node);
    const part = parts[0];
    if (parts.length !== 1 || !part?.closed || part.points.length < 4) return [];
    const box = bounds(part.points);
    return box.right - box.left >= 60 && box.bottom - box.top >= 25 ? [{ box, points: part.points }] : [];
  }).sort((a, b) => area(a.box) - area(b.box));
  const parents = outlines.map(({ box, points }, index) => outlines.slice(index + 1).find((outer) =>
    box.left > outer.box.left && box.top > outer.box.top && box.right < outer.box.right && box.bottom < outer.box.bottom
    && points.every((point) => inside(outer.points, point))));
  const nested = new Set(outlines.flatMap((outline, index) => parents[index] ? [outline, parents[index]!] : []));
  if (nested.size < 3) return [];
  return outlines.filter((outline) => nested.has(outline)).flatMap((outline) => {
    const children = outlines.filter((_, index) => parents[index] === outline);
    const within = rows.filter(({ left, top, width, height }) => {
      const midpoint = { x: (left + width / 2) / scale, y: (top + height / 2) / scale };
      return inside(outline.points, midpoint) && !children.some(({ points }) => inside(points, midpoint));
    });
    const pathsFor = (row: TextRow) => tags.get(normalized(row.text));
    const captions = within.filter((row) => !row.hrefs?.length && /\p{L}/u.test(row.text) && pathsFor(row)).sort((a, b) => b.height - a.height).slice(0, 4);
    if (!captions.length || within.length < 3) return [];
    const linkRows = within.filter((row) => row.hrefs?.length && pathsFor(row));
    const links = linkRows.slice(0, 5);
    const otherText = within.filter((row) => row !== captions[0] && !row.hrefs?.length && pathsFor(row)).slice(0, 4);
    const examples = (selected: TextRow[]) => selected.map((row) => ({ text: row.text, height: Math.round(row.height / scale * 100) / 100,
      at: [Math.round((row.left + row.width / 2) / scale), Math.round((row.top + row.height / 2) / scale)],
      tagPath: tagPath(pathsFor(row)!), ...(row.hrefs?.length ? { hrefs: row.hrefs } : {}) }));
    return [{ outline: outline.box, innerOutlines: children.map(({ box }) => box), positionedTextCount: within.length, linkedTextCount: within.filter(({ hrefs }) => hrefs?.length).length,
      captions: examples(captions), otherText: examples(otherText), links: examples(links),
      commonTag: commonStructure([captions[0]!, ...otherText, ...links].map((row) => pathsFor(row)!)) }];
  }).slice(0, 12);
}

/** Match rendered connector endpoints to shapes and compare their text with the recorded PDF tag order. */
export function pdfReadingConnections(trace: string, rows: TextRow[], tagText: string, pageNumber: number, scale: number) {
  const tags = readableTagOrder(tagText, pageNumber);
  if (!tags.length) return [];
  const nodes = DomUtils.findAll((node) => node.name === "stroke_path" || node.name === "fill_path", parseDocument(trace, { xmlMode: true }).children);
  const boxes: Box[] = [];
  const connections: { start: Point; end: Point; style: "line" | "dashed" }[] = [];
  for (const node of nodes) {
    const parts = paths(node);
    const first = parts[0];
    if (!first?.points.length) continue;
    if (node.name === "stroke_path" && parts.length === 1) {
      const { points, closed } = first;
      if (closed && points.length >= 4) {
        const box = bounds(points);
        const w = box.right - box.left;
        const h = box.bottom - box.top;
        if (w >= 10 && h >= 3 && w <= 150 && h <= 55) boxes.push(box);
      } else if (!closed && points.length >= 2) {
        connections.push({ start: points[0]!, end: points.at(-1)!, style: "line" });
      }
    } else if (node.name === "fill_path" && parts.length >= 5 && parts.every(({ closed, points }) =>
      closed && points.length >= 4 && points.length <= 8 && distance(points[0]!, points.at(-1)!) <= 2)) {
      const centers = parts.map(({ points }) => center(points.slice(0, -1)));
      const steps = centers.slice(1).map((point, index) => distance(centers[index]!, point));
      if (steps.every((step) => step > 0 && step <= 5)) connections.push({ start: centers[0]!, end: centers.at(-1)!, style: "dashed" });
    }
  }
  const smallestFirst = boxes.sort((a, b) => area(a) - area(b));
  const textByBox = new Map<Box, { text: string; position: number; top: number; hrefs: string[] }[]>();
  const ambiguous = new Set<Box>();
  const tagPositions = new Map<string, number>();
  for (const [index, { label }] of tags.entries()) tagPositions.set(label, tagPositions.has(label) ? -1 : index);
  for (const { text, left, top, width, height, hrefs } of rows) {
    const box = boxAt({ x: (left + width / 2) / scale, y: (top + height / 2) / scale }, smallestFirst);
    if (!box) continue;
    const key = normalized(text);
    const position = tagPositions.get(key);
    if (position === undefined || position < 0) {
      ambiguous.add(box);
      continue;
    }
    textByBox.set(box, [...(textByBox.get(box) ?? []), { text, position, top, hrefs: hrefs ?? [] }]);
  }
  const nearby = (point: Point) => [...textByBox.entries()].map(([box, labels]) => ({ box, labels, distance: distanceToEdge(point, box) }))
    .filter(({ distance }) => distance <= DISTANCE_TO_NODE).sort((a, b) => a.distance - b.distance)[0];
  const unique = new Map<string, {
    labels: { text: string; tags: number[]; box: Box; hrefs: string[]; tagPaths: string[][] }[];
    style: string; between: number; examplesBetween: string[]; commonTag: string | null;
  }>();
  for (const { start, end, style } of connections) {
    if (distance(start, end) < 14) continue;
    const [a, b] = [nearby(start), nearby(end)];
    if (!a || !b || a.box === b.box || ambiguous.has(a.box) || ambiguous.has(b.box)) continue;
    const labels = [a, b].map(({ labels, box }) => ({
      text: labels.sort((first, second) => first.top - second.top).map(({ text }) => text).join(" "),
      tags: labels.map(({ position }) => position).toSorted((x, y) => x - y), box, hrefs: [...new Set(labels.flatMap(({ hrefs }) => hrefs))],
    })).sort((x, y) => x.tags[0]! - y.tags[0]!);
    if (labels.some(({ tags }) => tags.at(-1)! - tags[0]! >= tags.length + 2)) continue;
    const left = labels[0]!.tags.at(-1)! + 1;
    const right = labels[1]!.tags[0]!;
    if (right - left < 4) continue;
    const key = labels.map(({ text }) => text).join("|");
    const excerpt = tags.slice(left, right).map(({ label }) => label);
    const examplesBetween = excerpt.length <= 45 ? excerpt : [...excerpt.slice(0, 20), ...excerpt.slice(-15)];
    const ancestries = labels.flatMap(({ tags: indexes }) => indexes.map((index) => tags[index]!.ancestry));
    unique.set(key, {
      labels: labels.map((label) => ({ ...label, tags: label.tags.map((index) => index + 1),
        tagPaths: label.tags.map((index) => tagPath(tags[index]!.ancestry)) })),
      style, between: right - left, examplesBetween, commonTag: commonStructure(ancestries),
    });
  }
  const linked = ({ labels }: { labels: { hrefs: string[] }[] }) => labels.some(({ hrefs }) => hrefs.length);
  return [...unique.values()].sort((a, b) => Number(linked(b)) - Number(linked(a)) || b.between - a.between).slice(0, 16);
}
