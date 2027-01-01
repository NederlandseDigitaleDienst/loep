import type { DocumentField, FieldCheck, PdfForms, PdfTabOrder } from "../../lib/documents.ts";
import { type Bounds, stoppedNl } from "./bounds.ts";
import type { ContentTags } from "./page-content.ts";
import { type Dict, isDict, type Json, type PdfObjects, type PdfPage } from "./qpdf-json.ts";
import { plain } from "./visual-headings.ts";

/**
 * The form in a pdf, read from the file: per field what a visitor sees next to it, what assistive technology gets, what
 * its scripts check and say, and the order Tab goes through. Nothing is filled in, no script runs and nothing is sent:
 * the file is never opened in a viewer.
 */

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}
/** Text on one line without a gap, as the page shows it. */
export interface Segment extends Box {
  text: string;
}

const ref = (value: Json | undefined): value is string => typeof value === "string" && /^\d+ \d+ R$/.test(value);
/** A string of a pdf in the JSON of qpdf. */
const said = (value: Json | undefined): string | null => (typeof value !== "string" ? null : value.startsWith("u:") ? value.slice(2) : value.startsWith("b:") ? Buffer.from(value.slice(2), "hex").toString("latin1") : null);
const nameOf = (value: Json | undefined): string | null => (typeof value === "string" && value.startsWith("/") ? value.slice(1) : null);
const clean = (text: string): string => text.replace(/\s+/g, " ").trim();
const filled = (text: string | null): string | null => (text === null ? null : clean(text) || null);

// ------------------------------------------------------------------ the text around a field

/** The words of `pdftotext -bbox` per page, put together to lines and split where there is a gap or a field. */
export function segmentsOf(output: string, fieldsOn: ReadonlyMap<number, readonly Box[]>, firstPage = 1): Map<number, Segment[]> {
  const pages = new Map<number, Segment[]>();
  let page = firstPage - 1;
  for (const part of output.split(/<page\b/).slice(1)) {
    page++;
    const boxes = fieldsOn.get(page);
    if (!boxes) continue;
    const words: Segment[] = [];
    for (const [, left, top, right, bottom, text] of part.matchAll(/<word xMin="([-\d.]+)" yMin="([-\d.]+)" xMax="([-\d.]+)" yMax="([-\d.]+)">([^<]*)<\/word>/g)) {
      const word = { left: Number(left), top: Number(top), right: Number(right), bottom: Number(bottom), text: plain(text!) };
      // What was filled in, or the caption of a button, is in the text of the page too: no label.
      const [across, down] = [(word.left + word.right) / 2, (word.top + word.bottom) / 2];
      if (!boxes.some((box) => across > box.left && across < box.right && down > box.top && down < box.bottom)) words.push(word);
    }
    const lines: Segment[][] = [];
    for (const word of words.sort((a, b) => a.top + a.bottom - b.top - b.bottom)) {
      const line = lines.at(-1);
      const [first] = line ?? [];
      if (first && Math.abs(first.top + first.bottom - word.top - word.bottom) < first.bottom - first.top) line!.push(word);
      else lines.push([word]);
    }
    const segments: Segment[] = [];
    for (const line of lines) {
      let open: Segment | null = null;
      for (const word of line.sort((a, b) => a.left - b.left)) {
        const before: Segment | null = open;
        const apart = before !== null && (word.left - before.right > (word.bottom - word.top) * 0.9 || boxes.some((box) => box.left >= before.right - 2 && box.right <= word.left + 2 && box.top < word.bottom && box.bottom > word.top));
        if (before && !apart) Object.assign(before, { text: `${before.text} ${word.text}`, right: word.right, top: Math.min(before.top, word.top), bottom: Math.max(before.bottom, word.bottom) });
        else segments.push((open = { ...word }));
      }
    }
    pages.set(page, segments);
  }
  return pages;
}

const sameRow = (a: Box, b: Box): boolean => Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > Math.min(a.bottom - a.top, b.bottom - b.top) / 2;
const overEachOther = (a: Box, b: Box): boolean => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 2;
const FAR_LEFT = 220;
const FAR_RIGHT = 120;
const NEAR_CHOICE = 30;

/** The text that stands with a field. `label` is the likeliest label, `around` everything close to it, the label too. */
export function textWith(field: Box, choice: boolean, segments: readonly Segment[], others: readonly Box[]): { label: string | null; at: "left" | "above" | "right" | "below" | null; around: string } {
  const between = (from: number, to: number): boolean => others.some((other) => other !== field && sameRow(other, field) && other.left >= from - 2 && other.right <= to + 2);
  const left = segments.filter((entry) => sameRow(entry, field) && entry.right <= field.left + 2 && field.left - entry.right < (choice ? NEAR_CHOICE : FAR_LEFT) && !between(entry.right, field.left)).sort((a, b) => b.right - a.right)[0];
  const right = segments.filter((entry) => sameRow(entry, field) && entry.left >= field.right - 2 && entry.left - field.right < (choice ? NEAR_CHOICE : FAR_RIGHT) && !between(field.right, entry.left)).sort((a, b) => a.left - b.left)[0];
  const stacked = (start: Box, up: boolean, most: number): Segment[] => {
    const found: Segment[] = [];
    for (let edge = start; found.length < most; ) {
      const next = segments
        .filter((entry) => !found.includes(entry) && overEachOther(entry, field) && (up ? entry.bottom <= edge.top + 3 && edge.top - entry.bottom < (entry.bottom - entry.top) * (found.length === 0 ? 1.1 : 0.5) : entry.top >= edge.bottom - 3 && entry.top - edge.bottom < (entry.bottom - entry.top) * 0.7))
        .sort((a, b) => (up ? b.bottom - a.bottom : a.top - b.top))[0];
      // Text that stands closer to another field belongs to that one.
      if (!next || others.some((other) => other !== field && overEachOther(other, next) && (up ? other.top >= next.bottom - 3 && other.bottom <= field.top + 3 : other.top >= next.bottom - 3 && other.top - next.bottom < next.top - field.bottom))) break;
      found.push(next);
      edge = next;
    }
    return up ? found.reverse() : found;
  };
  const above = stacked(field, true, 3);
  const below = choice ? [] : stacked(field, false, 1);
  const text = (entries: readonly (Segment | undefined)[]): string => clean(entries.map((entry) => entry?.text ?? "").join(" "));
  const ways = { left: text([left]), above: text(above), right: text([right]), below: text(below) };
  const at = (choice ? (["right", "left", "above"] as const) : (["left", "above", "right", "below"] as const)).find((way) => /[\p{L}\p{N}]/u.test(ways[way])) ?? null;
  return { label: at === null ? null : ways[at], at, around: text([...above, left, right, ...below]) };
}

/** The question over a set of choices: the closest text above the first of them that is no label of a choice, or the text left of it. */
function questionOf(options: readonly Box[], labels: readonly (string | null)[], segments: readonly Segment[], others: readonly Box[]): string | null {
  const first = [...options].sort((a, b) => a.top - b.top || a.left - b.left)[0]!;
  const left = Math.min(...options.map((box) => box.left));
  const above = segments
    .filter((entry) => entry.bottom <= first.top + 3 && first.top - entry.bottom < 40 && entry.left < Math.max(...options.map((box) => box.right)) + 60 && entry.right > left - 40)
    .filter((entry) => !others.some((other) => !options.includes(other) && other.top >= entry.top - 3 && other.bottom <= first.top + 3))
    .sort((a, b) => b.bottom - a.bottom)[0];
  const beside = segments.filter((entry) => sameRow(entry, first) && entry.right <= left + 2 && !labels.includes(clean(entry.text))).sort((a, b) => b.right - a.right)[0];
  return beside?.text ?? above?.text ?? null;
}

// ------------------------------------------------------------------ scripts

/** What the functions of the program itself ask of a value, by the text the file gives them. */
const BUILT_IN = /\b(AF(?:Date|Time|Number|Percent|Special|Range)_\w+)\s*\(([^)]*)\)/g;
const SPECIAL = ["postcode van 5 cijfers", "postcode van 9 cijfers", "telefoonnummer van 10 cijfers", "nummer als 999-99-9999"];

function askedByProgram(name: string, args: string): string | null {
  const quoted = /["']([^"']*)["']/.exec(args)?.[1];
  const numbers = args.split(",").map((part) => part.trim());
  if (/^AFDate_/.test(name)) return quoted ? `datum als ${quoted}` : "datum";
  if (/^AFTime_/.test(name)) return quoted ? `tijd als ${quoted}` : "tijd";
  if (/^AFSpecial_KeystrokeEx/.test(name)) return quoted ? `vorm ${quoted}` : null;
  if (/^AFSpecial_/.test(name)) return SPECIAL[Number(numbers[0])] ?? null;
  if (/^AFRange_Validate/.test(name)) return [numbers[0] === "true" ? `vanaf ${numbers[1]}` : "", numbers[2] === "true" ? `tot en met ${numbers[3]}` : ""].filter(Boolean).join(" ") || null;
  return /^AF(?:Number|Percent)_/.test(name) ? "getal" : null;
}

const withoutComments = (code: string): string => code.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[\s;{}])\/\/[^\n\r]*/g, "$1");

/** The functions a script of the document itself declares, by name, each with its whole body. */
export function functionsOf(code: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const match of code.matchAll(/\bfunction\s+([A-Za-z_$][\w$]*)\s*\(|\b(?:var|let|const)\s+([A-Za-z_$][\w$]*)\s*=\s*function\b/g)) {
    const open = code.indexOf("{", match.index);
    if (open < 0) continue;
    let depth = 0;
    let at = open;
    for (; at < code.length; at++) if (code[at] === "{") depth++; else if (code[at] === "}" && --depth === 0) break;
    found.set((match[1] ?? match[2])!, code.slice(match.index, at + 1));
  }
  return found;
}

/** A script with the functions of the document it calls, also those these call. */
function withFunctions(code: string, functions: ReadonlyMap<string, string>): string {
  const used = new Set<string>();
  let whole = code;
  for (let from = code; from; ) {
    const called = [...from.matchAll(/([A-Za-z_$][\w$]*)\s*\(/g)].map((match) => match[1]!).filter((name) => functions.has(name) && !used.has(name));
    for (const name of called) used.add(name);
    from = [...new Set(called)].map((name) => functions.get(name)!).join("\n");
    if (from) whole += `\n${from}`;
  }
  return whole;
}

const MAX_CODE = 900;

/** What a script does with a value, as far as its text tells: the judge gets the script as well. */
export function checkOf(code: string): FieldCheck | null {
  const text = withoutComments(code);
  const asks: string[] = [];
  let byProgram = false;
  for (const [, name, args] of text.matchAll(BUILT_IN)) {
    const asked = askedByProgram(name!, args!);
    if (asked && !asks.includes(asked)) asks.push(asked);
    if (/_(Keystroke|Validate)/.test(name!)) byProgram = true;
  }
  const own = text.replace(BUILT_IN, "");
  const refuses = /\bevent\s*\.\s*rc\s*=\s*(?:false|0)\b/.test(own);
  const speaks = /\bapp\s*\.\s*(?:alert|response|popUp\w*)\s*\(/.test(own);
  const messages = [...own.matchAll(/\bapp\s*\.\s*alert\s*\(\s*(?:\{[^}]*?\bcMsg\s*:\s*)?(["'])((?:\\.|(?!\1).)*)\1/g)].map((match) => clean(match[2]!.replace(/\\[nrt]/g, " ").replace(/\\(.)/g, "$1")));
  const colours = /\.\s*(?:fillColor|strokeColor|borderColor|textColor)\s*=[^=]/.test(own);
  // A text that is put in another field, or a part that is shown, can be a message as well.
  const shows = /\.\s*(?:hidden|display)\s*=[^=]/.test(own) || /\bgetField\s*\([^)]*\)\s*\.\s*value\s*=[^=]/.test(own);
  if (asks.length === 0 && !byProgram && !refuses && !speaks && !colours) return null;
  const tells = speaks ? "message" : shows ? "showsSomething" : refuses ? "nothing" : colours ? "colourOnly" : byProgram ? "program" : null;
  return { ...(asks.length > 0 ? { asks } : {}), ...(refuses ? { refuses } : {}), ...(tells ? { tells: tells === "nothing" && colours ? "colourOnly" : tells } : {}), ...(messages.length > 0 ? { messages: [...new Set(messages)] } : {}), ...(own.trim().replace(/[;\s]/g, "") !== "" ? { script: code.length > MAX_CODE ? `${code.slice(0, MAX_CODE)}…` : code } : {}) };
}

// ------------------------------------------------------------------ the order of Tab

/** Places on a page in the order of reading: from top to bottom, on one row from left to right. */
export function readingOrder<T extends { box: Box }>(entries: readonly T[]): T[] {
  const rows: T[][] = [];
  for (const entry of [...entries].sort((a, b) => a.box.top + a.box.bottom - b.box.top - b.box.bottom)) {
    const row = rows.find((known) => sameRow(known[0]!.box, entry.box));
    if (row) row.push(entry);
    else rows.push([entry]);
  }
  return rows.flatMap((row) => row.sort((a, b) => a.box.left - b.box.left));
}

/** Whether Tab goes back: up without going to a column on the right, or to the left on one row. */
const goesBack = (from: Box, to: Box): boolean => (sameRow(from, to) ? to.right <= from.left + 2 : to.bottom <= from.top + 2 && to.left < from.right - 2);

// ------------------------------------------------------------------ the form

/** Events a mouse causes and a keyboard does not, and those a keyboard causes too. Of pressing down (D) programs differ. */
const MOUSE_EVENTS = { E: "aanwijzen", X: "weggaan met de muis", D: "indrukken" } as const;
const CHECK_EVENTS = ["K", "V", "F"] as const;
const MAX_SCRIPTS = 300;
const TECHNICAL = /^(?:text|tekst|textfield|tekstveld|tekstvak|field|veld|undefined|untitled|naamloos|check ?box|selectievakje|radio(?: ?button)?|keuzerondje|button|knop|dropdown(?:list)?|numericfield|datetimefield|radiobuttonlist|lijstkeuzerondje|combo ?box|list ?box|group|groep)[\s_.-]*\d*$/i;
/** A sign or a word that says a field has to be filled in. "Niet verplicht" says the opposite. */
const REQUIRED_SIGN = /\*|(?<!niet\s)(?<!niet-)\b(?:verplicht|vereist|required|mandatory)\b/i;
const ABOUT_REQUIRED = /\bverplicht|\bvereist|\boptione(?:el|le)\b|\brequired\b|\boptional\b|\*/i;

interface Widget {
  object: string | null;
  page: PdfPage;
  box: Box;
  dict: Dict;
  /** The field with its parents, from the widget up. */
  chain: Dict[];
}

export interface FormMeasurement {
  fields: DocumentField[];
  forms: PdfForms | null;
  /** The text around the fields was not read: then a missing label says nothing. */
  textNotReadNl: string | null;
}

/** Whether a small square stands on its own, and not in a row of squares for one letter each. */
function standsAlone(box: Box, others: readonly Box[]): boolean {
  const [width, height] = [box.right - box.left, box.bottom - box.top];
  return width <= 22 && height <= 22 && width > height * 0.6 && width < height * 1.7 && !others.some((other) => other !== box && sameRow(other, box) && Math.abs(other.right - other.left - width) < 2 && Math.min(Math.abs(other.left - box.right), Math.abs(box.left - other.right)) < width);
}

export async function measureForms(pdf: string, pages: readonly PdfPage[], catalog: Dict, objects: PdfObjects, content: ContentTags | null, bounds: Bounds, timeoutMs: number): Promise<FormMeasurement> {
  const get = (value: Json | undefined): Json | undefined => {
    if (!ref(value)) return value;
    const entry = objects.get(value);
    return entry ? ((entry.value as Json | undefined) ?? (isDict(entry.stream) ? entry.stream.dict : undefined)) : undefined;
  };
  const dictOf = (value: Json | undefined): Dict | null => {
    const found = get(value);
    return isDict(found) ? found : null;
  };
  const inherited = (chain: readonly Dict[], key: string): Json | undefined => {
    for (const dict of chain) if (dict[key] !== undefined) return get(dict[key]);
    return undefined;
  };
  const upwards = (dict: Dict): Dict[] => {
    const chain = [dict];
    while (chain.length < 40) {
      const parent = dictOf(chain.at(-1)!["/Parent"]);
      if (!parent || chain.includes(parent)) break;
      chain.push(parent);
    }
    return chain;
  };

  const widgets: Widget[] = [];
  const turned = new Set<number>();
  const tabs = new Map<number, string | null>();
  for (const page of pages) {
    const dict = dictOf(page.object);
    const annotations = get(dict?.["/Annots"]);
    if (!dict || !Array.isArray(annotations)) continue;
    let media: number[] | null = null;
    for (const reference of annotations) {
      const annotation = dictOf(reference);
      if (!annotation || nameOf(annotation["/Subtype"]) !== "Widget") continue;
      const chain = upwards(annotation);
      if (nameOf(inherited(chain, "/FT")) === null) continue;
      if (!media) {
        const above = upwards(dict);
        const box = inherited(above, "/MediaBox");
        media = Array.isArray(box) ? box.map((value) => Number(get(value))) : [0, 0, 612, 792];
        if (Number(inherited(above, "/Rotate") ?? 0) % 360 !== 0) turned.add(page.number);
        tabs.set(page.number, nameOf(get(dict["/Tabs"])));
      }
      const rect = get(annotation["/Rect"]);
      const [a, b, c, d] = (Array.isArray(rect) ? rect : [0, 0, 0, 0]).map((value) => Number(get(value))) as [number, number, number, number];
      const [x, y] = [Math.min(media[0]!, media[2]!), Math.max(media[1]!, media[3]!)];
      widgets.push({ object: ref(reference) ? reference : null, page, dict: annotation, chain, box: { left: Math.min(a, c) - x, right: Math.max(a, c) - x, top: y - Math.max(b, d), bottom: y - Math.min(b, d) } });
    }
  }
  const form = dictOf(catalog["/AcroForm"]);
  const xfa = form?.["/XFA"] === undefined ? null : catalog["/NeedsRendering"] === true ? ("dynamic" as const) : ("static" as const);
  if (widgets.length === 0) return { fields: [], forms: xfa ? { xfa, sends: 0, aboutRequired: [], tabOrder: [], groups: [] } : null, textNotReadNl: null };

  // Scripts stand in the file as a text or as a stream; the streams are read one by one.
  const streams = new Map<string, string | null>();
  let scriptsLeftOut = 0;
  const codeOf = async (value: Json | undefined): Promise<string | null> => {
    const direct = said(get(value));
    if (direct !== null || !ref(value)) return direct;
    if (!streams.has(value)) {
      if (streams.size >= MAX_SCRIPTS) scriptsLeftOut++;
      const read = streams.size >= MAX_SCRIPTS ? null : await bounds.run("qpdf", [`--show-object=${value.split(" ").slice(0, 2).join(",")}`, "--filtered-stream-data", pdf], timeoutMs);
      if (read && !read.ok && !/^WARNING/m.test(read.output)) scriptsLeftOut++;
      streams.set(value, read ? read.stdout : null);
    }
    return streams.get(value)!;
  };
  /** The script of an action and of those that follow it, and what else it does. */
  const actionOf = async (value: Json | undefined): Promise<{ does: string[]; code: string }> => {
    const does: string[] = [];
    const code: string[] = [];
    const queue = [get(value)];
    for (let step = 0; step < queue.length && step < 20; step++) {
      const action = queue[step];
      if (!isDict(action)) continue;
      const kind = nameOf(get(action["/S"]));
      if (kind) does.push(kind);
      const script = kind === "JavaScript" ? await codeOf(action["/JS"]) : null;
      if (script) code.push(script);
      const next = get(action["/Next"]);
      for (const entry of Array.isArray(next) ? next : next === undefined ? [] : [next]) queue.push(get(entry));
    }
    return { does, code: code.join("\n") };
  };
  const declared: string[] = [];
  const visit = async (node: Dict | null, depth: number): Promise<void> => {
    if (!node || depth > 20) return;
    const names = get(node["/Names"]);
    if (Array.isArray(names)) for (let at = 1; at < names.length; at += 2) declared.push((await actionOf(names[at])).code);
    const kids = get(node["/Kids"]);
    if (Array.isArray(kids)) for (const kid of kids) await visit(dictOf(kid), depth + 1);
  };
  await visit(dictOf(dictOf(catalog["/Names"])?.["/JavaScript"]), 0);
  const functions = functionsOf(declared.join("\n"));

  // What a visitor sees next to each field.
  const boxes = new Map<number, Box[]>();
  const visible = (widget: Widget): boolean => (Number(get(widget.dict["/F"]) ?? 0) & 0b100010) === 0 && widget.box.right - widget.box.left > 1 && widget.box.bottom - widget.box.top > 1;
  for (const widget of widgets) if (visible(widget) && !turned.has(widget.page.number)) boxes.set(widget.page.number, [...(boxes.get(widget.page.number) ?? []), widget.box]);
  const [from, to] = [Math.min(...widgets.map((widget) => widget.page.number)), Math.max(...widgets.map((widget) => widget.page.number))];
  const printed = await bounds.run("pdftotext", ["-bbox", "-f", String(from), "-l", String(to), pdf, "-"], timeoutMs);
  const textRead = printed.ok && !printed.cut;
  const around = textRead ? segmentsOf(printed.stdout, boxes, from) : new Map<number, Segment[]>();

  const fields: DocumentField[] = [];
  const entries: { widget: Widget; field: DocumentField; visible: boolean }[] = [];
  let sends = 0;
  for (const widget of widgets) {
    const { chain, box, page } = widget;
    const type = nameOf(inherited(chain, "/FT"))!;
    const flags = Number(inherited(chain, "/Ff") ?? 0);
    const flag = (bit: number): boolean => (flags & (1 << (bit - 1))) !== 0;
    const kind: DocumentField["kind"] = type === "Tx" ? "text" : type === "Sig" ? "signature" : type === "Ch" ? (flag(18) ? "combo" : "list") : flag(17) ? "button" : flag(16) ? "radio" : "checkbox";
    const choice = kind === "checkbox" || kind === "radio";
    const caption = filled(said(get(dictOf(widget.dict["/MK"])?.["/CA"])));
    const tooltip = filled(said(inherited(chain, "/TU")));
    const isShown = visible(widget);
    const others = boxes.get(page.number) ?? [];
    const known = isShown ? around.get(page.number) : undefined;
    const text = known ? textWith(box, choice, known, others) : null;
    const states = Object.keys(dictOf(dictOf(widget.dict["/AP"])?.["/N"]) ?? {}).filter((key) => key !== "/Off").map((key) => key.slice(1));
    const value = inherited(chain, "/V");
    const shownValue = filled(said(value) ?? nameOf(value));
    const maxLength = Number(inherited(chain, "/MaxLen") ?? 0);

    const events = new Map<string, { does: string[]; code: string }>();
    for (const dict of [...chain].reverse()) for (const [key, action] of Object.entries(dictOf(dict["/AA"]) ?? {})) events.set(key.slice(1), await actionOf(action));
    const pressed = await actionOf(widget.dict["/A"] ?? inherited(chain, "/A"));
    const checks = CHECK_EVENTS.map((event) => events.get(event)?.code).filter((code): code is string => Boolean(code));
    if (kind === "button") checks.push(...[pressed.code, events.get("U")?.code ?? ""].filter((code) => code !== "" && /app\s*\.\s*alert|[cC]olor\s*=/.test(withFunctions(code, functions))));
    // The same function stands in the keystroke and the format script of a date: one text is enough.
    const check = checks.length > 0 ? checkOf(withFunctions([...new Set(checks)].join("\n"), functions)) : null;
    const does = [...new Set([...pressed.does, ...(events.get("U")?.does ?? [])])];
    const submits = kind === "button" && (does.includes("SubmitForm") || /\b(?:submitForm|mailDoc|mailForm)\s*\(/.test(withFunctions(`${pressed.code}\n${events.get("U")?.code ?? ""}`, functions)));
    if (submits) sends++;
    const byMouse = (Object.keys(MOUSE_EVENTS) as (keyof typeof MOUSE_EVENTS)[]).filter((event) => (events.get(event)?.does.length ?? 0) > 0);
    const mouseScript = [...new Set(byMouse.map((event) => events.get(event)!.code).filter((code) => code !== ""))].join("\n");
    const onHover = events.get("E")?.code ?? "";
    // Pressing a button is for the keyboard too, but not when pointing at it shows something else.
    const byKeyboard = ["Fo", "Bl"].some((event) => (events.get(event)?.does.length ?? 0) > 0) || (does.length > 0 && (onHover === "" || [pressed.code, events.get("U")?.code].includes(onHover)));
    const tag = content && widget.object ? (content.get(widget.object)?.type ?? null) : null;
    const assistive = tooltip ?? (kind === "button" ? caption : null);
    const field: DocumentField = {
      page: page.number,
      type,
      name: assistive,
      id: [...chain].reverse().map((dict) => said(get(dict["/T"]))).filter((part): part is string => part !== null).join("."),
      kind,
      ...(isShown ? {} : { hidden: true as const }),
      label: text ? (kind === "button" && caption ? caption : text.label) : null,
      ...(text?.at && !(kind === "button" && caption) ? { labelAt: text.at } : {}),
      ...(isShown && !known ? { labelNotMeasured: true as const } : {}),
      ...(text && text.around !== text.label && text.around !== "" && kind !== "button" ? { around: text.around.slice(0, 300) } : {}),
      ...(flag(2) ? { required: true as const } : {}),
      ...(flag(1) ? { readOnly: true as const } : {}),
      ...(choice && states[0] !== undefined ? { option: states[0] } : {}),
      ...(choice ? { checked: nameOf(get(widget.dict["/AS"])) !== null && nameOf(get(widget.dict["/AS"])) !== "Off" } : shownValue !== null && kind !== "button" ? { value: shownValue.slice(0, 200) } : {}),
      ...(maxLength > 0 ? { maxLength } : {}),
      ...(content ? { tag } : {}),
      ...(assistive !== null && TECHNICAL.test(assistive) ? { nameSaysNothing: true as const } : {}),
      ...((kind === "button" && !/[\p{L}\p{N}]{2}/u.test(caption ?? "") && does.length > 0) || (kind === "text" && maxLength === 1) ? (standsAlone(box, others) ? { looksLikeCheckbox: true as const } : {}) : {}),
      ...(check ? { check } : {}),
      ...(submits ? { sends: true as const } : {}),
      ...(byMouse.length > 0 && !byKeyboard ? { onlyOnMouse: byMouse.map((event) => MOUSE_EVENTS[event]), ...(mouseScript ? { mouseScript: mouseScript.slice(0, 600) } : {}) } : {}),
      ...(kind === "button" && does.length === 0 && byMouse.length === 0 ? { doesNothing: true as const } : {}),
    };
    fields.push(field);
    entries.push({ widget, field, visible: isShown });
  }

  // Radio buttons with one name are one choice: its question stands over the first of them.
  const groups: PdfForms["groups"] = [];
  const sets = new Map<string, typeof entries>();
  for (const entry of entries) if (entry.field.kind === "radio" && entry.visible) sets.set(`${entry.field.page} ${entry.field.id}`, [...(sets.get(`${entry.field.page} ${entry.field.id}`) ?? []), entry]);
  for (const set of sets.values()) {
    const page = set[0]!.field.page!;
    const segments = around.get(page);
    const question = segments ? questionOf(set.map((entry) => entry.widget.box), set.map((entry) => entry.field.label ?? null), segments, boxes.get(page) ?? []) : null;
    groups.push({ page, id: set[0]!.field.id, question, options: set.map((entry) => entry.field.label ?? entry.field.option ?? ""), ...(segments ? {} : { questionNotMeasured: true as const }) });
  }
  const questions = new Map(groups.map((group) => [`${group.page} ${group.id}`, group.question]));
  for (const { field } of entries) {
    if (!field.required || field.hidden || field.labelNotMeasured || field.readOnly || field.kind === "button") continue;
    if (![field.label, field.around, field.name, questions.get(`${field.page} ${field.id}`)].some((text) => REQUIRED_SIGN.test(text ?? ""))) field.requiredNotSaid = true;
  }

  const tabOrder: PdfTabOrder[] = [];
  for (const number of new Set(widgets.map((widget) => widget.page.number))) {
    if (turned.has(number)) continue;
    const here = entries.filter((entry) => entry.field.page === number && entry.visible).map((entry) => ({ ...entry, box: entry.widget.box }));
    const seen = new Set<string>();
    // A set of radio buttons is one stop.
    const stops = (list: typeof here): typeof here => list.filter((entry) => entry.field.kind !== "radio" || (!seen.has(entry.field.id) && Boolean(seen.add(entry.field.id))));
    const how = tabs.get(number) ?? null;
    const placed = readingOrder(here);
    let inOrder = here;
    if (how === "R") inOrder = placed;
    else if (how === "C") inOrder = [...here].sort((a, b) => a.box.left - b.box.left || a.box.top - b.box.top);
    else if (how === "S" && content) {
      const places = new Map([...content.keys()].map((key, index) => [key, index]));
      const at = (entry: (typeof here)[number]): number => (entry.widget.object ? places.get(entry.widget.object) : undefined) ?? Number.MAX_SAFE_INTEGER;
      inOrder = [...here].sort((a, b) => at(a) - at(b) || here.indexOf(a) - here.indexOf(b));
    }
    const walked = stops(inOrder);
    seen.clear();
    const read = stops(placed);
    if (walked.length < 2) continue;
    const say = (entry: (typeof here)[number]): string => (entry.field.kind === "radio" ? questions.get(`${number} ${entry.field.id}`) : null) ?? entry.field.label ?? entry.field.name ?? entry.field.id;
    const back = walked.slice(1).flatMap((entry, index) => (goesBack(walked[index]!.box, entry.box) ? [`van "${say(walked[index]!).slice(0, 60)}" terug naar "${say(entry).slice(0, 60)}"`] : []));
    // A set of radio buttons can be entered at another button than the first: then its place says nothing.
    const places = walked.map((entry) => read.findIndex((other) => other === entry || (entry.field.kind === "radio" && other.field.id === entry.field.id)) + 1);
    tabOrder.push({ page: number, setBy: how === "S" ? "tags" : how === "R" ? "rows" : how === "C" ? "columns" : "file", stops: walked.slice(0, 60).map((entry, index) => `${places[index]}. ${say(entry).slice(0, 60)}`), ...(walked.length > 60 ? { stopsNotShown: walked.length - 60 } : {}), back });
  }

  const aboutRequired = textRead ? await sentencesAboutRequired(pdf, bounds, timeoutMs) : [];
  const notes = [
    ...(textRead ? [] : [`welke tekst bij de formuliervelden staat, is niet gelezen: ${!printed.found ? "pdftotext (poppler) is niet geïnstalleerd" : printed.stopped ? `pdftotext is gestopt, omdat ${stoppedNl(printed.stopped)}` : "pdftotext gaf geen volledig antwoord"}`]),
    ...(turned.size > 0 ? [`op de gedraaide pagina's ${[...turned].slice(0, 20).join(", ")} is niet gemeten welke tekst bij een veld staat en hoe Tab loopt`] : []),
    ...(scriptsLeftOut > 0 ? [`${scriptsLeftOut} scripts van het formulier zijn niet gelezen`] : []),
  ];
  return { fields, forms: { xfa, sends, aboutRequired, tabOrder, groups }, textNotReadNl: notes.length > 0 ? notes.join("; ") : null };
}

/** The lines in the whole document that say which fields have to be filled in, or what a star means. */
async function sentencesAboutRequired(pdf: string, bounds: Bounds, timeoutMs: number): Promise<{ page: number; text: string }[]> {
  const read = await bounds.run("pdftotext", ["-layout", pdf, "-"], timeoutMs);
  const lines = read.stdout.split("\f").flatMap((page, index) => page.split("\n").map((line) => ({ page: index + 1, text: clean(line) })));
  // A label with a star is no explanation: that takes some words.
  return lines.filter((line) => ABOUT_REQUIRED.test(line.text.replace(/\s*\*$/, "")) && line.text.split(" ").length >= 4).slice(0, 12).map((line) => ({ ...line, text: line.text.slice(0, 200) }));
}
