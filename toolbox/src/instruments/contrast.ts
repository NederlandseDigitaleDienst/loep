import type { Page } from "playwright";
import { PNG } from "pngjs";
import { call, nativeThumb, type Thumb } from "../browser/call.ts";
import { regionScreenshot, wholePageScreenshot, type ScreenshotClip } from "../browser/screenshot.ts";
import type { ColorScheme } from "../browser/session.ts";
import type { ForcedProbe } from "./forced.ts";
import { backgroundBehind, backgroundRange, blend, colourShares, containsColour, contrastRatio, floorRatio, coloursAt, luminance, requiredRatio, ringColour, type BackgroundSample, type Rgb } from "../lib/contrast.ts";

export interface TextRun {
  text: string;
  colour: [number, number, number, number];
  opacity: number;
  fontSizePx: number;
  bold: boolean;
  box: { x: number; y: number; width: number; height: number };
  disabled: boolean;
  ariaHidden: boolean;
  tag: string;
  region: string | null;
  path: string[];
}

export interface ContrastMeasurement {
  text: string;
  tag: string;
  region: string | null;
  where: string;
  box: TextRun["box"];
  fontSizePx: number;
  bold: boolean;
  foreground: string;
  background: string | null;
  /** Rounded down to one decimal, so a ratio is never reported as better than it is. */
  ratio: number | null;
  required: number;
  outcome: "passed" | "failed" | "cantTell" | "exempt";
  reason: string | null;
  /**
   * Only for text on a background that is not flat: the contrast against the lightest and
   * the darkest substantial background colour. `ratio` then holds the case that decided.
   */
  range?: { lightest: string; darkest: string; worstRatio: number; bestRatio: number };
}

export interface Positioned {
  tag: string;
  text: string;
  region: string | null;
  path: string[];
  box: { x: number; y: number; width: number; height: number };
  /** Only for a slider that the browser draws: its thumb; null when it was not found or is not drawn. */
  thumb?: Thumb | null;
}

/** How clearly a control stands out from what surrounds it (WCAG 1.4.11). */
export interface ControlContrast {
  tag: string;
  text: string;
  region: string | null;
  where: string;
  box: Positioned["box"];
  outside: string | null;
  edge: string | null;
  fill: string | null;
  edgeRatio: number | null;
  fillRatio: number | null;
  /**
   * "duidelijk": border or fill reaches 3:1. "kandidaat": neither does, so someone has to look.
   * "tekstlink": a link without a boundary of its own; it is recognised by its text, not by a border.
   */
  outcome: "duidelijk" | "kandidaat" | "tekstlink" | "cantTell";
  /** Set for a slider that the browser draws: `outside`, `edge` and `fill` are those of its thumb. Absent for any other control and in older runs. */
  part?: "schuifknop";
  /** The box of that thumb, from the top left corner of `box`; null when it was not found. */
  thumb?: Positioned["box"] | null;
  /** Why such a slider is "cantTell". */
  reason?: string;
  /** With that reason: the colours of the thumb and of what is next to it, in pairs. Measured, so that a judge only says which of them show the thumb. */
  pairs?: ColourPair[];
}

/** Two colours that were read, what they are the colours of, and the ratio between them, rounded down. */
export interface ColourPair {
  parts: [string, string];
  colours: [string, string];
  ratio: number;
}

export interface GraphicContrast {
  tag: string;
  region: string | null;
  where: string;
  box: Positioned["box"];
  inControl: string | null;
  controlHasText: boolean | null;
  background: string | null;
  foreground: string | null;
  ratio: number | null;
  outcome: "duidelijk" | "kandidaat" | "cantTell";
}

/** One part of a drawn shape in an svg: its line or its area, against the colour around it. */
export interface ShapeContrast {
  tag: string;
  where: string;
  box: Positioned["box"];
  part: "lijn" | "vlak";
  strokeWidth: number;
  dashed: boolean;
  /** The colour as painted, with the opacity of the shape blended over the background. */
  foreground: string | null;
  background: string | null;
  ratio: number | null;
  outcome: "duidelijk" | "kandidaat" | "cantTell";
  reason: string | null;
}

interface Shape {
  tag: string;
  path: string[];
  box: Positioned["box"];
  stroke: Paint | null;
  fill: Paint | null;
  strokeWidth: number;
  dashed: boolean;
}

interface Paint {
  colour: Rgb | null;
  alpha: number;
  reason: string | null;
}

/** Colours this close to the colour of the shape are the shape itself, or its smoothed edge. */
const SHAPE_TOLERANCE = 40;
const distance = (first: Rgb, second: Rgb): number => Math.abs(first[0] - second[0]) + Math.abs(first[1] - second[1]) + Math.abs(first[2] - second[2]);

/**
 * The line and the area of a shape against what is around it: the most common colour in and
 * just around its box that is not the colour of the shape. A line in a diagram is often thin,
 * so its colour is taken from the browser and looked for in the picture, not read from it.
 */
export function measureShape(shape: Shape, image: PNG): ShapeContrast[] {
  const margin = Math.max(3, Math.ceil(shape.strokeWidth));
  const region = { x: shape.box.x - margin, y: shape.box.y - margin, width: shape.box.width + 2 * margin, height: shape.box.height + 2 * margin };
  const parts: ShapeContrast[] = [];
  for (const [part, paint] of [["lijn", shape.stroke], ["vlak", shape.fill]] as const) {
    if (!paint || (paint.colour !== null && paint.alpha <= 0)) continue;
    const base = { tag: shape.tag, where: shape.path.join(" >>> "), box: shape.box, part, strokeWidth: shape.strokeWidth, dashed: shape.dashed };
    if (shape.box.x + shape.box.width <= 0 || shape.box.y + shape.box.height <= 0 || shape.box.x >= image.width || shape.box.y >= image.height) {
      parts.push({ ...base, foreground: null, background: null, ratio: null, outcome: "cantTell", reason: "de vorm valt buiten het venster: scroll ernaartoe en meet het deel van de tekening dat dan in beeld is" });
      continue;
    }
    if (paint.colour === null) {
      parts.push({ ...base, foreground: null, background: null, ratio: null, outcome: "cantTell", reason: paint.reason });
      continue;
    }
    const solid = paint.colour;
    // An area is set against what is outside it; a line also against what it runs over.
    const around = part === "vlak" ? ringColour(image, shape.box, 2) : null;
    const behind = around && distance(around.colour, solid) > SHAPE_TOLERANCE ? around : colourShares(image, region).find((entry) => distance(entry.colour, solid) > SHAPE_TOLERANCE);
    if (!behind) {
      parts.push({ ...base, foreground: hex(solid), background: null, ratio: null, outcome: "cantTell", reason: "om de vorm heen is geen andere kleur te zien" });
      continue;
    }
    const painted = blend(solid, Math.min(1, paint.alpha), behind.colour);
    const ratio = floorRatio(contrastRatio(painted, behind.colour));
    if (!containsColour(image, region, painted, SHAPE_TOLERANCE)) {
      parts.push({ ...base, foreground: hex(painted), background: hex(behind.colour), ratio, outcome: "cantTell", reason: "de kleur van de vorm is op deze plek niet teruggevonden in de schermafbeelding (bedekt, of te dun om zo te meten)" });
      continue;
    }
    parts.push({ ...base, foreground: hex(painted), background: hex(behind.colour), ratio, outcome: ratio >= NON_TEXT_RATIO ? "duidelijk" : "kandidaat", reason: null });
  }
  return parts;
}

export interface PageContrast {
  url: string;
  slug: string;
  scheme: ColorScheme;
  /** Width of the window when it was not the default one: 320 for the smallest width. Absent for the default window and in older runs. */
  width?: number;
  measurements: ContrastMeasurement[];
  controls: ControlContrast[];
  graphics: GraphicContrast[];
  /** The same page with forced colours: which boundaries and drawings disappeared. Light scheme and default window only; absent in older runs. */
  forced?: ForcedProbe | { error: string };
  /** The text of every link and button while pointed at and while it has focus, on the first page it stands on. Default window only, light and dark; absent in older runs. */
  hoverFocus?: HoverFocusReport;
  /** Set when the page was taller than a picture may be: what stands below `limit` is "cantTell", not measured. Absent when the whole page was in the picture. */
  screenshotClippedAt?: ScreenshotClip;
}

/** WCAG 1.4.11 asks 3:1 for the parts of a control or graphic that are needed to recognise it. */
export const NON_TEXT_RATIO = 3;

/** How far outside a thumb the line around it lies. */
const RIM = 3;
/** How far in from its sides the border of a thumb is looked for. */
const THUMB_BORDER = 3;
/** Of the colours on a part of the line, up to this share can be something else, such as a smoothed edge. */
const STRAY_SHARE = 0.1;

interface Surroundings {
  /** The parts of the line around a thumb that lie next to the page: both sides toward it, and both ends of the sides along the track. */
  rim: BackgroundSample[][];
  /** The middle of the two sides along the track, where the track runs into the thumb. */
  track: BackgroundSample[][];
}

/**
 * The line at some distance around a thumb, in the parts that can lie on something else. A track
 * as thick as the thumb covers the ends of the sides along it; then the sides toward the page
 * show the track and the thumb as one bar, and say nothing about the thumb.
 */
function around(image: PNG, box: Positioned["box"], across: boolean, offset: number): Surroundings {
  const [length, thickness] = across ? [box.width, box.height] : [box.height, box.width];
  const [start, top] = across ? [box.x, box.y] : [box.y, box.x];
  const at = (along: number, beside: number): [number, number] => (across ? [along, beside] : [beside, along]);
  const range = (from: number, to: number): number[] => Array.from({ length: Math.max(0, to - from) }, (_value, index) => from + index);
  const end = Math.max(1, Math.floor(thickness / 5));
  const toward = [top - offset, top + thickness + offset - 1].map((beside) => range(start - offset, start + length + offset).map((along) => at(along, beside)));
  const along = [start - offset, start + length + offset - 1];
  const ends = along.flatMap((place) => [range(top, top + end), range(top + thickness - end, top + thickness)].map((rows) => rows.map((beside) => at(place, beside))));
  const track = along.map((place) => range(top + end, top + thickness - end).map((beside) => at(place, beside)));
  return { rim: [...toward, ...ends].map((points) => coloursAt(image, points)), track: track.map((points) => coloursAt(image, points)) };
}

/** The share of these colours that a colour reaches 3:1 against. */
const clearShare = (colour: Rgb, colours: BackgroundSample[]): number => colours.reduce((sum, entry) => sum + (contrastRatio(colour, entry.colour) >= NON_TEXT_RATIO ? entry.share : 0), 0);

/** Whether a colour reaches 3:1 against everything on these parts ("clear"), against nothing ("lost"), or neither. */
function against(colour: Rgb, parts: BackgroundSample[][]): "clear" | "lost" | "mixed" {
  const shares = parts.filter((part) => part.length > 0).map((part) => clearShare(colour, part));
  if (shares.length === parts.length && shares.every((share) => share >= 1 - STRAY_SHARE)) return "clear";
  return shares.length === parts.length && shares.every((share) => share <= STRAY_SHARE) ? "lost" : "mixed";
}

/** The colour that dominates, or else the lightest and the darkest that cover a real part: whatever is there lies between them. */
function shades(colours: BackgroundSample[]): Rgb[] {
  if (colours.length === 0) return [];
  if (colours[0]!.share > 0.5) return [colours[0]!.colour];
  const sorted = [...colours].sort((a, b) => luminance(a.colour) - luminance(b.colour));
  const atShare = (wanted: number): Rgb => {
    let sum = 0;
    return (sorted.find((entry) => (sum += entry.share) >= wanted) ?? sorted.at(-1)!).colour;
  };
  return [atShare(0.05), atShare(0.95)];
}

/**
 * The thumb of a slider that the browser draws, against what is around it (#804). A line at a fixed
 * distance inside the box of the whole slider runs over whatever happens to lie there, such as
 * the one pixel border of the track. The thumb shows the value, so it is the thumb that is measured.
 *
 * "duidelijk" when its border or fill reaches 3:1 against everything next to it outside the middle
 * of the track. "kandidaat" when it reaches that nowhere, not as a gap in the track on both sides
 * either, and its style draws no line or shadow that could. Otherwise "cantTell", with the
 * colours and their ratios, so that a person only has to say which of them show the thumb.
 */
function measureThumb(control: Positioned, image: PNG): ControlContrast {
  const { box: whole, thumb } = control;
  // The pixels the thumb lies on, and the same box from the top left corner of the slider.
  const left = Math.round(whole.x + (thumb?.x ?? 0));
  const top = Math.round(whole.y + (thumb?.y ?? 0));
  const box = thumb && { x: left, y: top, width: Math.round(whole.x + thumb.x + thumb.width) - left, height: Math.round(whole.y + thumb.y + thumb.height) - top };
  const base = { tag: control.tag, text: control.text.slice(0, 60), region: control.region, where: control.path.join(" >>> "), box: whole, part: "schuifknop" as const, thumb: box ? { ...box, x: left - whole.x, y: top - whole.y } : null };
  const undecided = (reason: string, pairs: ColourPair[] = []): ControlContrast => {
    const once = pairs.filter((pair, index) => pairs.findIndex((other) => other.parts.join() === pair.parts.join() && other.colours.join() === pair.colours.join()) === index);
    return { ...base, outside: null, edge: null, fill: null, edgeRatio: null, fillRatio: null, outcome: "cantTell", reason, pairs: once };
  };
  if (!thumb || !box || box.width < 1 || box.height < 1) {
    // Without a thumb the bar itself can show the value: the colours in it and around it, in pairs.
    const bar = colourShares(image, whole).filter((entry) => entry.share >= 0.05).slice(0, 4).map((entry) => ({ part: "kleur in het vak", colour: entry.colour }));
    const page = shades(ringColours(image, whole)).map((colour) => ({ part: "pagina", colour }));
    const pairs = bar.flatMap((own, index) => [...bar.slice(index + 1), ...page].map((other) => pairOf(own, other)));
    return undecided("de knop van de schuifregelaar is niet gevonden of niet getekend", pairs.filter((pair) => pair.colours[0] !== pair.colours[1]));
  }
  if (box.x < 0 || box.y < 0 || box.x + box.width > image.width || box.y + box.height > image.height) return undecided("de knop van de schuifregelaar valt buiten de schermafbeelding");
  // The track runs along the longest side of the slider.
  const across = whole.width >= whole.height;
  const near = around(image, box, across, RIM);
  // Past everything its style can draw around it, unless that can be further away than the thumb is large: then it is not followed.
  const followed = thumb.reach > 0 && thumb.reach <= Math.max(box.width, box.height);
  const far = followed ? around(image, box, across, RIM + thumb.reach) : near;

  // Half the width and half the height: inside a round thumb too, and past its border.
  const inset = { x: Math.floor(box.width / 4), y: Math.floor(box.height / 4) };
  const inside = colourShares(image, { x: box.x + inset.x, y: box.y + inset.y, width: box.width - 2 * inset.x, height: box.height - 2 * inset.y });
  const fill = inside[0] && inside[0].share > 0.5 ? inside[0].colour : null;
  // The border: a colour on more than half of the middle of the four sides. The track is on two sides at most.
  const middle = (start: number, length: number): number[] => Array.from({ length: Math.max(1, Math.round(length / 3)) }, (_value, index) => start + Math.floor((length - Math.max(1, Math.round(length / 3))) / 2) + index);
  const xs = middle(box.x, box.width);
  const ys = middle(box.y, box.height);
  const borders = Array.from({ length: Math.min(THUMB_BORDER, Math.floor(Math.min(box.width, box.height) / 4)) + 1 }, (_value, depth) =>
    coloursAt(image, [...xs.flatMap((x): [number, number][] => [[x, box.y + depth], [x, box.y + box.height - 1 - depth]]), ...ys.flatMap((y): [number, number][] => [[box.x + depth, y], [box.x + box.width - 1 - depth, y]])]),
  ).flatMap((colours) => (colours[0] && colours[0].share > 0.5 ? [colours[0].colour] : []));
  const rimShare = (colour: Rgb): number => near.rim.reduce((sum, part) => sum + clearShare(colour, part), 0);
  const edge = borders.sort((a, b) => rimShare(b) - rimShare(a))[0] ?? null;
  const own = [edge, fill].filter((colour) => colour !== null);

  const page = (surroundings: Surroundings): Rgb[] => shades(merged(surroundings.rim.slice(0, 2)));
  const outside = page(near)[0] ?? null;
  const solid = page(far)[0] ?? outside;
  const lines = solid ? thumb.lines.map(([r, g, b, alpha]) => blend([r, g, b], alpha, solid)) : [];
  const named = (part: string, colours: Rgb[]): Named[] => colours.map((colour) => ({ part, colour }));
  const others = [...named("pagina", page(near)), ...named("pagina verder weg", page(far).filter((colour) => !page(near).some((known) => known.join() === colour.join()))), ...named("baan vóór de knop", shades(near.track[0]!)), ...named("baan na de knop", shades(near.track[1]!))];
  const thumbs = [...named("vlak", fill ? [fill] : shades(inside)), ...named("rand", edge ? [edge] : []), ...named("lijn of schaduw uit de opmaak", lines)];
  const pairs = [...thumbs.flatMap((mine) => others.map((other) => pairOf(mine, other))), ...named("lijn of schaduw uit de opmaak", lines).flatMap((line) => named("vlak", fill ? [fill] : shades(inside)).map((mine) => pairOf(line, mine)))];

  if (own.length > 0 && outside) {
    const seen = { ...base, outside: hex(outside), edge: edge && hex(edge), fill: fill && hex(fill), edgeRatio: edge && floorRatio(contrastRatio(edge, outside)), fillRatio: fill && floorRatio(contrastRatio(fill, outside)) };
    if (own.some((colour) => against(colour, near.rim) === "clear")) return { ...seen, outcome: "duidelijk" };
    const lost = own.every((colour) => against(colour, near.rim) === "lost" && against(colour, far.rim) === "lost");
    const gap = own.some((colour) => near.track.every((part) => clearShare(colour, part) > STRAY_SHARE));
    const line = thumb.unread || (thumb.reach > 0 && !followed) || lines.some((colour) => [solid!, ...own].some((other) => contrastRatio(colour, other) >= NON_TEXT_RATIO));
    if (lost && !gap && !line && fill) return { ...seen, outcome: "kandidaat" };
    if (lost && line) return undecided("de opmaak van de knop van de schuifregelaar tekent een lijn, schaduw of afbeelding die de knop zichtbaar kan maken", pairs);
    if (lost && gap) return undecided("de knop van de schuifregelaar haalt 3:1 tegen de baan aan beide kanten, en niet tegen de pagina", pairs);
  }
  return undecided(fill ? "de knop van de schuifregelaar haalt 3:1 tegen een deel van wat eromheen ligt, en tegen een ander deel niet" : "de knop van de schuifregelaar heeft geen kleur die overheerst", pairs);
}

interface Named {
  part: string;
  colour: Rgb;
}

const pairOf = (first: Named, second: Named): ColourPair => ({ parts: [first.part, second.part], colours: [hex(first.colour), hex(second.colour)], ratio: floorRatio(contrastRatio(first.colour, second.colour)) });

/** The colours of several parts as one, each part with the same weight. */
function merged(parts: BackgroundSample[][]): BackgroundSample[] {
  const shares = new Map<string, BackgroundSample>();
  for (const { colour, share } of parts.flat()) {
    const known = shares.get(colour.join());
    if (known) known.share += share / parts.length;
    else shares.set(colour.join(), { colour, share: share / parts.length });
  }
  return [...shares.values()].sort((a, b) => b.share - a.share);
}

/** The colours on the line around a box. */
function ringColours(image: PNG, box: Positioned["box"]): BackgroundSample[] {
  const { rim, track } = around(image, box, true, RIM);
  return merged([...rim, ...track]);
}

export function measureControl(control: Positioned, image: PNG): ControlContrast {
  if (control.thumb !== undefined) return measureThumb(control, image);
  const base = { tag: control.tag, text: control.text.slice(0, 60), region: control.region, where: control.path.join(" >>> "), box: control.box };
  const outside = ringColour(image, control.box, 3);
  const edge = ringColour(image, control.box, 0);
  // The fill is read a few pixels in, past the border and before the label.
  const fill = ringColour(image, control.box, -Math.min(4, Math.floor(Math.min(control.box.width, control.box.height) / 4)));
  if (!outside || !edge || !fill || outside.share < FLAT_BACKGROUND_SHARE) return { ...base, outside: null, edge: null, fill: null, edgeRatio: null, fillRatio: null, outcome: "cantTell" };
  const edgeRatio = floorRatio(contrastRatio(edge.colour, outside.colour));
  const fillRatio = floorRatio(contrastRatio(fill.colour, outside.colour));
  const clear = edgeRatio >= NON_TEXT_RATIO || fillRatio >= NON_TEXT_RATIO;
  return { ...base, outside: hex(outside.colour), edge: hex(edge.colour), fill: hex(fill.colour), edgeRatio, fillRatio, outcome: clear ? "duidelijk" : control.tag === "a" ? "tekstlink" : "kandidaat" };
}

export function measureGraphic(graphic: Positioned & { inControl: string | null; controlHasText: boolean | null }, image: PNG): GraphicContrast {
  const base = { tag: graphic.tag, region: graphic.region, where: graphic.path.join(" >>> "), box: graphic.box, inControl: graphic.inControl, controlHasText: graphic.controlHasText };
  const shares = colourShares(image, graphic.box);
  const background = shares[0];
  if (!background) return { ...base, background: null, foreground: null, ratio: null, outcome: "cantTell" };
  // The drawing is whatever stands out most from the background among colours that cover a real part of the box.
  const candidates = shares.slice(1).filter((entry) => entry.share >= 0.02);
  if (candidates.length === 0 || background.share < 0.3) return { ...base, background: hex(background.colour), foreground: null, ratio: null, outcome: "cantTell" };
  const best = candidates.map((entry) => ({ entry, ratio: contrastRatio(entry.colour, background.colour) })).sort((a, b) => b.ratio - a.ratio)[0]!;
  const ratio = floorRatio(best.ratio);
  return { ...base, background: hex(background.colour), foreground: hex(best.entry.colour), ratio, outcome: ratio >= NON_TEXT_RATIO ? "duidelijk" : "kandidaat" };
}

/** A background counts as flat when one colour makes up at least this share of the pixels behind the text. */
export const FLAT_BACKGROUND_SHARE = 0.4;

const hex = (colour: Rgb): string => `#${colour.map((value) => value.toString(16).padStart(2, "0")).join("")}`;

export function measure(run: TextRun, image: PNG): ContrastMeasurement {
  const base = {
    text: run.text,
    tag: run.tag,
    region: run.region,
    where: run.path.join(" >>> "),
    box: run.box,
    fontSizePx: run.fontSizePx,
    bold: run.bold,
    foreground: hex(run.colour.slice(0, 3) as Rgb),
    required: requiredRatio(run.fontSizePx, run.bold),
  };
  const undecided = (reason: string): ContrastMeasurement => ({ ...base, background: null, ratio: null, outcome: "cantTell", reason });
  if (run.disabled) return { ...base, background: null, ratio: null, outcome: "exempt", reason: "tekst in een uitgeschakeld bedieningselement" };
  if (run.box.x + run.box.width <= 0 || run.box.y + run.box.height <= 0 || run.box.x >= image.width || run.box.y >= image.height) return undecided("de tekst valt buiten de schermafbeelding");
  const alpha = run.colour[3] * run.opacity;
  const solid = run.colour.slice(0, 3) as Rgb;
  // The text colour as painted depends on the background when it is partly transparent; the background is
  // found first with the unblended colour, which is close enough to tell text pixels from the rest.
  const background = backgroundBehind(image, run.box, solid);
  if (!background) return undecided("op deze plek is geen andere kleur dan de tekstkleur te zien (tekst niet zichtbaar, of tekst en achtergrond zijn gelijk)");
  if (background.share < FLAT_BACKGROUND_SHARE) {
    // On a photo or gradient there is no single ratio, but there is a worst and a best case.
    const uneven = `de achtergrond is niet egaal (grootste kleurvlak achter de tekst ${Math.round(background.share * 100)}%)`;
    const spread = backgroundRange(image, run.box, solid);
    if (!spread) return undecided(uneven);
    if (spread.textShare === 0 && alpha >= 0.99) return undecided("de tekstkleur is op deze plek niet teruggevonden in de schermafbeelding (bedekt, of getekend als afbeelding)");
    const against = (colour: Rgb): number => floorRatio(contrastRatio(blend(solid, alpha, colour), colour));
    const cases = [
      { colour: spread.lightest, ratio: against(spread.lightest) },
      { colour: spread.darkest, ratio: against(spread.darkest) },
    ].sort((a, b) => a.ratio - b.ratio) as [{ colour: Rgb; ratio: number }, { colour: Rgb; ratio: number }];
    const [worst, best] = cases;
    const range = { lightest: hex(spread.lightest), darkest: hex(spread.darkest), worstRatio: worst.ratio, bestRatio: best.ratio };
    const nl = (ratio: number): string => `${String(ratio).replace(".", ",")}:1`;
    const both = `tegen de ongunstigste achtergrondkleur ${hex(worst.colour)} is het contrast ${nl(worst.ratio)}, tegen de gunstigste ${hex(best.colour)} is het ${nl(best.ratio)}`;
    if (best.ratio < base.required) return { ...base, background: hex(best.colour), ratio: best.ratio, outcome: "failed", reason: `${uneven}; ook in het gunstigste geval te weinig: ${both}`, range };
    // Background that looks like the text is counted as text above, so the worst case may be worse than measured.
    const hidden = spread.textShare > 0.5 || spread.textColourAround;
    if (worst.ratio >= base.required && !hidden) return { ...base, background: hex(worst.colour), ratio: worst.ratio, outcome: "passed", reason: `${uneven}; ook in het ongunstigste geval genoeg: ${both}`, range };
    return { ...base, background: null, ratio: null, outcome: "cantTell", reason: `${uneven}; ${both}${hidden ? "; een deel van de achtergrond heeft de kleur van de tekst, dus het ongunstigste geval kan lager liggen" : ""}`, range };
  }
  const foreground = blend(solid, alpha, background.colour);
  if (!containsColour(image, run.box, foreground)) return undecided("de tekstkleur is op deze plek niet teruggevonden in de schermafbeelding (bedekt, of getekend als afbeelding)");
  const ratio = Math.floor(contrastRatio(foreground, background.colour) * 10) / 10;
  return { ...base, foreground: hex(foreground), background: hex(background.colour), ratio, outcome: ratio >= base.required ? "passed" : "failed", reason: null };
}

/** Adds to each slider that the browser draws where its thumb is; any other control is left as it is. */
async function withThumbs(page: Page, targets: (Positioned & { nativeThumb?: boolean })[]): Promise<Positioned[]> {
  // Only Chromium can say it; in another browser the thumb is not found.
  for (const target of targets) if (target.nativeThumb) target.thumb = await nativeThumb(page, target.path, target.box).catch(() => null);
  return targets;
}

export type Graphic = Positioned & { inControl: string | null; controlHasText: boolean | null };

/**
 * Pieces of a page below the limit of one picture overlap by this much. What is measured in a
 * piece stands at least half of it below the top, under a fixed header that each piece shows
 * there too, so text and controls up to that height stand wholly in one piece.
 */
const PIECE_OVERLAP = 400;

/**
 * Measures what stands below the limit of the first picture in pictures of the page further
 * down, one piece at a time (#340). `measureAt` measures an item on a picture whose top is at
 * `top` on the page. Items that fit in no piece keep the answer they had.
 */
async function measureBelowTheLimit(page: Page, clip: ScreenshotClip, width: number, items: { box: Positioned["box"]; measureAt: (picture: PNG, top: number) => void }[]): Promise<number> {
  const stride = clip.limit - PIECE_OVERLAP;
  const pending = new Set(items.map((_item, index) => index));
  let pieces = 0;
  for (let top = stride; top < clip.pageHeight && pending.size > 0; top += stride) {
    const height = Math.min(clip.limit, clip.pageHeight - top);
    const here = [...pending].filter((index) => items[index]!.box.y >= top + PIECE_OVERLAP / 2 && items[index]!.box.y + items[index]!.box.height <= top + height);
    if (here.length === 0) continue;
    const picture = PNG.sync.read(await regionScreenshot(page, { x: 0, y: top, width, height }));
    pieces++;
    for (const index of here) {
      items[index]!.measureAt(picture, top);
      pending.delete(index);
    }
  }
  return pieces;
}

/** Measure the contrast of every piece of visible text, control and small graphic on the page as it is now. */
export async function pageContrast(page: Page): Promise<Pick<PageContrast, "measurements" | "controls" | "graphics" | "screenshotClippedAt">> {
  // Text and screenshot are taken from the same page state, so positions match pixel for pixel.
  const runs = await call<TextRun[]>(page, "textRuns");
  const shot = await wholePageScreenshot(page);
  const image = PNG.sync.read(shot.image);
  const clip = shot.clippedAt;
  // On a picture that stops at the limit, what does not stand wholly above it is not measured: a part of it would be read as all of it.
  const below = (box: Positioned["box"]): boolean => clip !== null && box.y + box.height > clip.limit;
  const belowNl = clip ? `staat onder de grens van de schermafbeelding: de pagina is ${clip.pageHeight} pixels hoog, de afbeelding stopt bij ${clip.limit} pixels` : "";
  const measureHere = (run: TextRun, picture: PNG): ContrastMeasurement => {
    const measured = measure(run, picture);
    return below(run.box) && measured.outcome !== "exempt" ? { ...measured, background: null, ratio: null, outcome: "cantTell", reason: `de tekst ${belowNl}` } : measured;
  };
  const controls = await withThumbs(page, await call<Positioned[]>(page, "boundaryTargets"));
  const graphics = await call<Graphic[]>(page, "graphicBoxes");
  const measurements = runs.map((run) => measureHere(run, image));
  const controlResults = controls.map((control) => (below(control.box) ? { ...measureControl(control, image), outside: null, edge: null, fill: null, edgeRatio: null, fillRatio: null, outcome: "cantTell" as const } : measureControl(control, image)));
  const graphicResults = graphics.map((graphic) => (below(graphic.box) ? { ...measureGraphic(graphic, image), background: null, foreground: null, ratio: null, outcome: "cantTell" as const } : measureGraphic(graphic, image)));
  if (clip) {
    // What stands below the limit is measured in pictures further down the page, in the same state.
    const up = <T extends { box: Positioned["box"] }>(item: T, top: number): T => ({ ...item, box: { ...item.box, y: item.box.y - top } });
    const back = <T extends { box: Positioned["box"] }>(measured: T, box: Positioned["box"]): T => ({ ...measured, box });
    await measureBelowTheLimit(page, clip, image.width, [
      ...runs.flatMap((run, index) => (below(run.box) && measurements[index]!.outcome !== "exempt" ? [{ box: run.box, measureAt: (picture: PNG, top: number) => void (measurements[index] = back(measure(up(run, top), picture), run.box)) }] : [])),
      ...controls.flatMap((control, index) => (below(control.box) ? [{ box: control.box, measureAt: (picture: PNG, top: number) => void (controlResults[index] = back(measureControl(up(control, top), picture), control.box)) }] : [])),
      ...graphics.flatMap((graphic, index) => (below(graphic.box) ? [{ box: graphic.box, measureAt: (picture: PNG, top: number) => void (graphicResults[index] = back(measureGraphic(up(graphic, top), picture), graphic.box)) }] : [])),
    ]);
  }
  // Text that only shows when it has focus, such as a skip link, is measured in that state.
  await page.keyboard.press("Tab");
  // That covers text that was not there before, and text that could not be measured without focus (off screen).
  const undecided = (run: TextRun): boolean => measurements.find((entry) => entry.where === run.path.join(" >>> "))?.outcome !== "passed" && measurements.find((entry) => entry.where === run.path.join(" >>> "))?.outcome !== "failed";
  const revealed = (await call<TextRun[]>(page, "focusedTextRuns")).filter(undecided);
  if (revealed.length > 0) {
    const focusedImage = PNG.sync.read((await wholePageScreenshot(page)).image);
    for (const run of revealed) {
      const measured = { ...measureHere(run, focusedImage), text: `(zichtbaar bij focus) ${run.text}`.slice(0, 70) };
      const earlier = measurements.findIndex((entry) => entry.where === measured.where);
      if (earlier >= 0) measurements.splice(earlier, 1, measured);
      else measurements.push(measured);
    }
  }
  return {
    measurements,
    controls: controlResults,
    graphics: graphicResults,
    ...(clip ? { screenshotClippedAt: clip } : {}),
  };
}

export interface ElementContrast {
  /** Every piece of text inside the element, measured as it is painted now. */
  text: ContrastMeasurement[];
  /** The boundary of the element itself, when it is a control. */
  control: ControlContrast | null;
  /** The element as a drawing, when it is a small image or icon. */
  graphic: GraphicContrast | null;
  /** The lines and areas of the svg drawings in the element, or of the drawing it is part of (#324). */
  shapes: ShapeContrast[];
}

/**
 * Contrast of one element in the state the page is in now, so also while it is hovered or
 * has focus. Measured on a picture of the window as it is: taking a picture of the whole
 * page would resize the window and can end a hover state.
 */
export async function elementContrast(page: Page, target: string[], options: { textOnly?: boolean } = {}): Promise<ElementContrast | null> {
  const found = await page.evaluate(([chain, textOnly]) => {
    const library = (window as unknown as { __loep: Record<string, (...values: never[]) => unknown> & { registry: Element[] } }).__loep;
    const element = (library.resolve as (chain: string[]) => HTMLElement | null)(chain as string[]);
    if (!element) return null;
    const original = [window.scrollX, window.scrollY] as [number, number];
    const rect = element.getBoundingClientRect();
    if (rect.bottom > innerHeight || rect.top < 0 || rect.right > innerWidth || rect.left < 0) element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    // Only the text inside the element: reading every piece of text on the page for each element is what makes a page with many controls slow.
    const runs = (library.textRuns as (root: Element) => { path: string[] }[])(element);
    const same = (item: { path: string[] }): boolean => item.path.join(" >>> ") === chain.join(" >>> ");
    // A label that draws a hidden checkbox or radio button stands for that control.
    const drawsIt = (item: { drawnBy?: string[] }): boolean => item.drawnBy !== undefined && same({ path: item.drawnBy });
    return {
      runs,
      control: textOnly ? null : ((library.boundaryTargets as () => { path: string[]; drawnBy?: string[] }[])().find((item) => same(item) || drawsIt(item)) ?? null),
      graphic: textOnly ? null : ((library.graphicBoxes as () => { path: string[] }[])().find(same) ?? null),
      shapes: textOnly ? [] : (library.svgShapes as (chain: string[]) => unknown[])(chain as string[]),
      scroll: [window.scrollX, window.scrollY] as [number, number],
      original,
    };
  }, [target, options.textOnly === true] as const);
  if (!found) return null;
  const control = found.control ? (await withThumbs(page, [found.control as unknown as Positioned]))[0]! : null;
  const image = PNG.sync.read(await page.screenshot({ animations: "disabled" }));
  const [left, top] = found.scroll;
  if (left !== found.original[0] || top !== found.original[1]) await page.evaluate(([x, y]) => window.scrollTo({ left: x!, top: y!, behavior: "instant" }), found.original);
  // Positions are relative to the page; the picture shows the window.
  const inWindow = <T extends { box: Positioned["box"] }>(item: T): T => ({ ...item, box: { ...item.box, x: item.box.x - left, y: item.box.y - top } });
  const onPage = <T extends { box: Positioned["box"] }>(item: T): T => ({ ...item, box: { ...item.box, x: item.box.x + left, y: item.box.y + top } });
  return {
    text: (found.runs as unknown as TextRun[]).map((run) => onPage(measure(inWindow(run), image))),
    control: control ? onPage(measureControl(inWindow(control), image)) : null,
    graphic: found.graphic ? onPage(measureGraphic(inWindow(found.graphic as unknown as Graphic), image)) : null,
    shapes: (found.shapes as unknown as Shape[]).flatMap((shape) => measureShape(inWindow(shape), image).map(onPage)),
  };
}

/** Room around an element in the picture its text is measured on: the background just outside the letters is in it. */
const CLIP_MARGIN = 8;

/**
 * The text inside one element as it is painted now, measured on a picture of only that element
 * and a margin: much faster than a picture of the window when every link of a site is measured.
 * The element is brought into the window first when it is not in it.
 */
async function textContrastNow(page: Page, target: string[]): Promise<{ text: ContrastMeasurement[] } | null> {
  const found = await page.evaluate((chain) => {
    const library = (window as unknown as { __loep: { resolve: (chain: string[]) => HTMLElement | null; textRuns: (root: Element) => TextRun[] } }).__loep;
    const element = library.resolve(chain);
    if (!element) return null;
    let rect = element.getBoundingClientRect();
    if (rect.bottom > innerHeight || rect.top < 0 || rect.right > innerWidth || rect.left < 0) {
      element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      rect = element.getBoundingClientRect();
    }
    return { runs: library.textRuns(element), rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height }, scroll: [window.scrollX, window.scrollY] as [number, number], window: [innerWidth, innerHeight] as [number, number] };
  }, target);
  if (!found || found.runs.length === 0) return found ? { text: [] } : null;
  const [left, top] = found.scroll;
  // The runs are in coordinates of the page; the clip around them in those of the window.
  const boxes = found.runs.map((run) => ({ x: run.box.x - left, y: run.box.y - top, right: run.box.x - left + run.box.width, bottom: run.box.y - top + run.box.height }));
  const x = Math.max(0, Math.floor(Math.min(found.rect.x, ...boxes.map((box) => box.x)) - CLIP_MARGIN));
  const y = Math.max(0, Math.floor(Math.min(found.rect.y, ...boxes.map((box) => box.y)) - CLIP_MARGIN));
  const right = Math.min(found.window[0], Math.ceil(Math.max(found.rect.x + found.rect.width, ...boxes.map((box) => box.right)) + CLIP_MARGIN));
  const bottom = Math.min(found.window[1], Math.ceil(Math.max(found.rect.y + found.rect.height, ...boxes.map((box) => box.bottom)) + CLIP_MARGIN));
  if (right - x < 1 || bottom - y < 1) return { text: [] };
  const image = PNG.sync.read(await page.screenshot({ clip: { x, y, width: right - x, height: bottom - y }, animations: "disabled" }));
  return { text: found.runs.map((run) => ({ ...measure({ ...run, box: { ...run.box, x: run.box.x - left - x, y: run.box.y - top - y } }, image), box: run.box })) };
}

/** The controls whose text usually changes colour under the pointer or with focus. */
export const COLOURED_ON_HOVER = (target: { tag: string; roleAttr?: unknown }): boolean => ["a", "button", "summary"].includes(target.tag) || ["button", "link", "tab", "menuitem"].includes(String(target.roleAttr ?? ""));

/** The text of one link or button measured while it is pointed at, or while it has focus. */
export interface HoverFocusText {
  control: string;
  where: string;
  trigger: "hover" | "focus";
  texts: { text: string; foreground: string; background: string | null; ratio: number | null; required: number; outcome: string; reason: string | null }[];
}

/** One link or button wherever it stands: a control in the header is measured once for the whole site. */
export const hoverFocusKey = (row: { control: string; where: string }): string => `${row.where}|${row.control}`;

export interface HoverFocusReport {
  /** Links and buttons on the page. */
  controls: number;
  /** Those measured here: the others were measured on an earlier page, where they stood first. */
  measured: number;
  /** Measured ones without text of their own, such as a button with only a pictogram: there is no text to measure. */
  withoutText: number;
  /** Measurements made on a picture of the element, because the text was not on one plain colour; the others come from the colours the browser paints. */
  fromPicture: number;
  rows: HoverFocusText[];
}

/**
 * The text of every link and button on the page while it is pointed at and while it has focus
 * (WCAG 1.4.3), each on the first page it stands on: `seen` holds what earlier pages measured.
 * Measured on a picture of the window as it is, as the measurement at rest is.
 */
export async function hoverFocusContrast(page: Page, seen: Set<string>): Promise<HoverFocusReport> {
  type Target = { tag: string; text: string; region: string | null; path: string[]; roleAttr: string | null };
  type Plain = TextRun & { background: Rgb | null; complexNl: string | null };
  const targets = (await call<Target[]>(page, "hoverTargets")).filter(COLOURED_ON_HOVER);
  const report: HoverFocusReport = { controls: targets.length, measured: 0, withoutText: 0, fromPicture: 0, rows: [] };
  const hex = (colour: number[]): string => `#${colour.slice(0, 3).map((value) => value.toString(16).padStart(2, "0")).join("")}`;
  for (const target of targets) {
    const where = target.path.join(" >>> ");
    const control = `${target.tag} "${target.text.slice(0, 40)}" [${target.region ?? "-"}]`;
    const key = hoverFocusKey({ control, where });
    if (seen.has(key)) continue;
    seen.add(key);
    report.measured++;
    let texts = 0;
    for (const trigger of ["hover", "focus"] as const) {
      // Into the window, nothing focused, and the point to put the pointer on.
      const point = await page
        .evaluate((chain) => {
          const element = (window as unknown as { __loep: { resolve: (chain: string[]) => HTMLElement | null } }).__loep.resolve(chain);
          (document.activeElement as HTMLElement | null)?.blur();
          if (!element) return null;
          let rect = element.getBoundingClientRect();
          if (rect.bottom > innerHeight || rect.top < 0 || rect.right > innerWidth || rect.left < 0) {
            element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
            rect = element.getBoundingClientRect();
          }
          return rect.width > 0 && rect.height > 0 ? { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 } : null;
        }, target.path)
        .catch(() => null);
      if (!point) break;
      if (trigger === "hover") await page.mouse.move(point.x, point.y);
      else {
        await page.mouse.move(0, 0);
        await page.evaluate((chain) => (window as unknown as { __loep: { resolve: (chain: string[]) => HTMLElement | null } }).__loep.resolve(chain)?.focus(), target.path);
      }
      // The colours as the browser paints them; text on anything but one plain colour is measured on a picture of the element.
      const plain = await call<Plain[] | null>(page, "plainTextColours", target.path).catch(() => null);
      if (!plain || plain.length === 0) continue;
      let measured: { text: string; foreground: string; background: string | null; ratio: number | null; required: number; outcome: string; reason: string | null }[];
      if (plain.every((run) => run.complexNl === null && run.background !== null)) {
        measured = plain.map((run) => {
          const required = requiredRatio(run.fontSizePx, run.bold);
          if (run.disabled) return { text: run.text, foreground: hex(run.colour), background: hex(run.background!), ratio: null, required, outcome: "exempt", reason: "tekst in een uitgeschakeld bedieningselement" };
          const foreground = blend(run.colour.slice(0, 3) as Rgb, run.colour[3], run.background!);
          const ratio = floorRatio(contrastRatio(foreground, run.background!));
          return { text: run.text, foreground: hex(foreground), background: hex(run.background!), ratio, required, outcome: ratio >= required ? "passed" : "failed", reason: null };
        });
      } else {
        const pictured = await textContrastNow(page, target.path).catch(() => null);
        if (!pictured || pictured.text.length === 0) continue;
        report.fromPicture++;
        measured = pictured.text.map((entry) => ({ text: entry.text, foreground: entry.foreground, background: entry.background, ratio: entry.ratio, required: entry.required, outcome: entry.outcome, reason: entry.reason }));
      }
      texts++;
      report.rows.push({ control, where, trigger, texts: measured.map((entry) => ({ ...entry, text: entry.text.slice(0, 60) })) });
    }
    if (texts === 0) report.withoutText++;
  }
  await page.mouse.move(0, 0).catch(() => undefined);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur()).catch(() => undefined);
  return report;
}
