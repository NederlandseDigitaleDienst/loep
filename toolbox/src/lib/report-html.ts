import { readFileSync } from "node:fs";
import { buildSync } from "esbuild";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Defect } from "./defects.ts";
import { madeWith, type CriterionResult, type Evaluation, type ReportFinding } from "./evaluation.ts";
import type { DecisionLayer } from "./decisions.ts";
import { siteAddressOf } from "./origins.ts";
import type { PagePart, PageShot } from "./page-shots.ts";
import {
  allFindings,
  alsoOnNl,
  deriveReport,
  findingsByComponent,
  groupCriteria,
  OUTCOME_SYMBOL,
  methodTypeNl,
  REPORT_TEXT,
  STATUS_LABEL,
  versionNote,
  VERSIONS,
  withCurrentSignature,
  type CutoutPictures,
  type OpenGroup,
  type ReportCard,
  type ReportDerived,
  type ReportPlace,
  type ShownOutcome,
  type WeighingDerived,
} from "./report-markdown.ts";

/**
 * The report as one HTML file in the NLDD design system: the same content as the Markdown and
 * the PDF, drawn from the same derived data and the same fixed sentences. Everything it needs is
 * inside the file (the stylesheets, the components, the fonts and the cutouts), so it opens
 * offline and can sit in an archive for years. The same evaluation gives the same bytes.
 *
 * The layout is made of `nldd-*` components and their attributes only. Two small things are the
 * report's own: a stylesheet the design system's content page pattern asks for (the button that
 * opens the table of contents on a narrow screen), and a script that switches between the report
 * and its appendices, and opens everything for printing.
 */

/** The version of the design system this rendering is written against; package.json pins the same. */
export const DESIGN_SYSTEM_VERSION = "0.29.3";

/** The version of the toolbox doing the rendering, from its package.json. A fragment says when it differs from the version that measured. */
export const RENDERER_VERSION = (JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { version: string }).version;

const require = createRequire(import.meta.url);

/** The files of the design system that go into the page, read once. */
export interface Assets {
  /** Per entry stylesheet, such as global.css, the stylesheet with all it imports and every font as a data URI. */
  css: (entry: string) => string;
  script: string;
  dist: string;
}

let assets: Assets | null = null;

/** The stylesheets with everything they import, with every font as a data URI, and the bundle of all components. */
export function loadAssets(): Assets {
  if (assets) return assets;
  // The package exports no package.json; the bundle sits in dist, with the package root above it.
  const dist = dirname(require.resolve("@nldd/design-system/bundle"));
  const version = (JSON.parse(readFileSync(join(dist, "..", "package.json"), "utf8")) as { version: string }).version;
  if (version !== DESIGN_SYSTEM_VERSION) throw new Error(`@nldd/design-system ${version} is installed, the HTML report is written against ${DESIGN_SYSTEM_VERSION}`);
  const cssDir = join(dist, "css");
  const inline = (file: string, seen: Set<string>): string => {
    if (seen.has(file)) return "";
    seen.add(file);
    const text = readFileSync(join(cssDir, file), "utf8");
    return text
      .replace(/@import\s+"\.\/([\w.-]+\.css)";/g, (_match, name: string) => inline(name, seen))
      .replace(/url\('\.\.\/fonts\/([^']+)'\)/g, (_match, name: string) => `url(data:font/woff2;base64,${readFileSync(join(dist, "fonts", name)).toString("base64")})`);
  };
  const sheets = new Map<string, string>();
  const css = (entry: string): string => {
    if (!sheets.has(entry)) {
      const sheet = inline(entry, new Set());
      if (/url\(['"]?\.\.?\//.test(sheet)) throw new Error("a stylesheet of the design system points at a file that is not embedded");
      sheets.set(entry, sheet);
    }
    return sheets.get(entry)!;
  };
  // A closing tag inside the script would end the element early.
  const script = bundle(dist).replace(/<\/(script)/gi, "<\\/$1");
  assets = { css, script, dist };
  return assets;
}

/**
 * Every component the report can show. The bundle holds these and what they use themselves (an
 * nldd-sidebar-section brings its sheet), so not the whole design system: the full bundle,
 * nldd.min.js, is two and a half times as large. A test checks that the report uses no other.
 */
export const REPORT_COMPONENTS = [
  "nldd-shell", "nldd-page", "nldd-skip-link", "nldd-top-navigation-bar", "nldd-hero", "nldd-page-footer", "nldd-page-footer-legal-bar", "nldd-page-footer-legal-bar-item",
  "nldd-breadcrumbs", "nldd-breadcrumbs-item", "nldd-simple-section", "nldd-one-half-one-half-section", "nldd-one-third-two-thirds-section", "nldd-sidebar-section",
  "nldd-container", "nldd-spacer", "nldd-card", "nldd-title", "nldd-text", "nldd-rich-text", "nldd-tag", "nldd-banner", "nldd-image", "nldd-link", "nldd-button",
  "nldd-visually-hidden", "nldd-list", "nldd-list-item", "nldd-text-cell", "nldd-icon-cell", "nldd-table", "nldd-table-row", "nldd-tab-bar", "nldd-tab-bar-item",
] as const;

/**
 * One classic script with the modules of the report's components, made with esbuild from the
 * package itself. The same package and the same esbuild give the same bytes. The licenses of what
 * is bundled stay, at the end of the script.
 */
function bundle(dist: string): string {
  const manifest = JSON.parse(readFileSync(join(dist, "..", "custom-elements.json"), "utf8")) as { modules: { path: string; declarations?: { tagName?: string }[] }[] };
  const moduleOf = new Map(manifest.modules.flatMap((module) => (module.declarations ?? []).filter((declaration) => declaration.tagName).map((declaration) => [declaration.tagName!, module.path] as const)));
  const files = [...new Set(REPORT_COMPONENTS.map((tag) => {
    const source = moduleOf.get(tag);
    if (!source) throw new Error(`@nldd/design-system ${DESIGN_SYSTEM_VERSION} has no component ${tag}`);
    return `./${source.replace(/^src\//, "").replace(/\.ts$/, ".js")}`;
  }))];
  const result = buildSync({
    stdin: { contents: files.map((file) => `import ${JSON.stringify(file)};`).join("\n"), resolveDir: dist, loader: "js" },
    absWorkingDir: dist,
    bundle: true,
    minify: true,
    format: "iife",
    target: "es2022",
    legalComments: "eof",
    write: false,
    logLevel: "silent",
  });
  return result.outputFiles[0]!.text;
}

// ---------------------------------------------------------------- text

/** Text for an attribute, which `el` escapes: backticks of code are dropped, the words stay. */
function plain(text: string): string {
  return text.replace(/\s+/g, " ").trim().replace(/`([^`]*)`/g, "$1");
}

export function attr(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Text for a place that styles inline HTML (nldd-rich-text, nldd-text): code between backticks becomes code. */
function inline(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  const parts = clean.split("`");
  if (parts.length < 3 || parts.length % 2 === 0) return attr(clean);
  return parts.map((part, index) => (index % 2 === 0 ? attr(part) : part === "" ? "" : `<code>${attr(part)}</code>`)).join("");
}

const upperFirst = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

/** Paragraphs of a text that may hold blank lines. */
const paragraphs = (text: string): string => text.split(/\n\s*\n/).map((part) => `<p>${inline(part)}</p>`).join("");

const link = (href: string, text: string): string => `<a href="${attr(href)}">${text}</a>`;
/** A link in a table cell, where a plain anchor gets no style of the system. */
const cellLink = (href: string, label: string): string => el({ tag: "nldd-link", attrs: { href, text: plain(label) } });

/** An id in this document: what the Markdown uses as anchor, so a link into one works in the other. */
const ID = {
  criterion: (id: string): string => `sc-${id}`,
  appendix: (id: string): string => `bijlage-${id}`,
  open: (id: string): string => `open-${id}`,
};

// ---------------------------------------------------------------- building blocks

export interface Element {
  tag: string;
  attrs?: Record<string, string | number | boolean | null | undefined>;
  children?: string;
}

/** One element; attributes in the order given, a boolean as a bare attribute. */
export function el({ tag, attrs = {}, children = "" }: Element): string {
  const list = Object.entries(attrs)
    .filter(([, value]) => value !== undefined && value !== null && value !== false)
    .map(([name, value]) => (value === true ? ` ${name}` : ` ${name}="${typeof value === "number" ? value : attr(String(value))}"`))
    .join("");
  return `<${tag}${list}>${children}</${tag}>`;
}

const title = (text: string, level: number, size: number, extra: Element["attrs"] = {}): string => el({ tag: "nldd-title", attrs: { size: `display-${size}`, "heading-level": level, text: plain(text), ...extra } });
const rich = (html: string, attrs: Element["attrs"] = {}): string => (html ? el({ tag: "nldd-rich-text", attrs, children: html }) : "");
/** nldd-text takes its text in a paragraph of its own: text straight in the element does not render since design system 0.25.0. */
const text = (html: string, attrs: Element["attrs"] = {}): string => el({ tag: "nldd-text", attrs, children: `<p>${html}</p>` });
/** The same where the text is no paragraph of its own: a number, or text inside the paragraph of a table cell, which cannot hold another. */
const textInline = (html: string, attrs: Element["attrs"] = {}): string => el({ tag: "nldd-text", attrs, children: `<span>${html}</span>` });
const spacer = (size: number, attrs: Element["attrs"] = {}): string => el({ tag: "nldd-spacer", attrs: { size, ...attrs } });
/** A list is `list: true`: since design system 0.23.0 the container takes a role="list" of the page away again. */
const stack = (children: string, attrs: Element["attrs"] = {}): string => el({ tag: "nldd-container", attrs, children });
const tag = (label: string, color = "neutral", attrs: Element["attrs"] = {}): string => el({ tag: "nldd-tag", attrs: { color, size: "sm", text: label, ...attrs } });
/** A row of tags; two or more are a list, so a screen reader hears where the group starts and how many there are (WCAG 1.3.1). */
const tags = (items: string[]): string => {
  if (items.length === 0) return "";
  if (items.length === 1) return stack(items[0]!, { layout: "wrap", gap: 8 });
  return stack(items.join(""), { layout: "wrap", gap: 8, list: true });
};
const list = (items: string[], ordered = false): string => (items.length > 0 ? `<${ordered ? "ol" : "ul"}>${items.map((item) => `<li>${item}</li>`).join("")}</${ordered ? "ol" : "ul"}>` : "");
const facts = (rows: [string, string][]): string => (rows.length > 0 ? `<dl>${rows.map(([name, value]) => `<dt>${attr(name)}</dt><dd>${value}</dd>`).join("")}</dl>` : "");
/**
 * A label above a block of text that is a heading for a screen reader, and looks like the bold label it was (WCAG 1.3.1).
 * `level` is its place under the heading above it; aria-level allows more than 6, so it is capped there.
 */
const subhead = (label: string, level: number): string => `<p role="heading" aria-level="${Math.min(level, 6)}"><strong>${attr(label)}</strong></p>`;
/** A hash as code that may break every 8 characters, so it fits a narrow screen (WCAG 1.4.10); `<wbr>` adds no character, so a copy stays the same hash. */
const longCode = (value: string): string => `<code>${(attr(value).match(/.{1,8}/g) ?? []).join("<wbr>")}</code>`;

/**
 * A table of the design system: a header row and body rows of text cells. A cell is plain text, or HTML in its default slot.
 * No column is hidden on a narrow screen: what a column says stands nowhere else, so the table scrolls in its own box instead (WCAG 1.4.10).
 */
interface Column {
  label: string;
  /** A CSS grid track; its minimum keeps the column readable, and a table wider than the screen scrolls by itself. */
  track: string;
  numeric?: boolean;
}
type Cell = string | { html: string } | { text: string; supporting?: string };

function table(label: string, columns: Column[], rows: { cells: Cell[]; id?: string }[], header = true): string {
  const cell = (value: Cell, column: Column, index: number): string => {
    const common = { "row-header": index === 0 ? true : undefined, "horizontal-alignment": column.numeric ? "right" : undefined, "vertical-alignment": "top" };
    if (typeof value === "string") return el({ tag: "nldd-text-cell", attrs: { ...common, text: plain(value) } });
    // The slot of a cell takes a paragraph. Inline markup reaches its style only inside a component that styles it, such as nldd-text.
    if ("html" in value) return el({ tag: "nldd-text-cell", attrs: common, children: `<p>${value.html.startsWith("<nldd-") ? value.html : textInline(value.html)}</p>` });
    return el({ tag: "nldd-text-cell", attrs: { ...common, text: plain(value.text), "supporting-text": value.supporting ? plain(value.supporting) : undefined } });
  };
  const head = header
    ? el({
        tag: "nldd-table-row",
        attrs: { slot: "header" },
        children: columns.map((column) => el({ tag: "nldd-text-cell", attrs: { text: column.label, "horizontal-alignment": column.numeric ? "right" : undefined } })).join(""),
      })
    : "";
  return el({
    tag: "nldd-table",
    attrs: { "accessible-label": label, columns: columns.map((column) => column.track).join(" ") },
    children: head + rows.map((row) => el({ tag: "nldd-table-row", attrs: { id: row.id }, children: row.cells.map((value, index) => cell(value, columns[index]!, index)).join("") })).join(""),
  });
}

// ---------------------------------------------------------------- outcomes

const OUTCOME_COLOR: Record<ShownOutcome, string> = { passed: "success", failed: "critical", inapplicable: "neutral", nothingFound: "warning", cantTell: "warning", untested: "neutral" };
const TEXT_COLOR: Record<ShownOutcome, string> = { passed: "success", failed: "critical", inapplicable: "secondary", nothingFound: "warning", cantTell: "warning", untested: "secondary" };
const SEVERITY_COLOR: Record<string, string> = { blokkerend: "critical", hoog: "critical", midden: "warning", laag: "neutral" };

const outcomeLabel = (outcome: ShownOutcome, derived: ReportDerived): string => `${OUTCOME_SYMBOL[outcome]} ${derived.outcomeLabel[outcome]}`;
const outcomeTag = (outcome: ShownOutcome, derived: ReportDerived): string => tag(outcomeLabel(outcome, derived), OUTCOME_COLOR[outcome]);
const severityTag = (severity: string): string => tag(`Ernst: ${severity}`, SEVERITY_COLOR[severity] ?? "neutral");

// ---------------------------------------------------------------- the render

interface Context {
  evaluation: Evaluation;
  derived: ReportDerived;
  pictures: CutoutPictures;
  labels: string[];
  findings: Map<string, ReportFinding>;
  defects: Map<string, Defect>;
  criteria: Map<string, CriterionResult>;
  shots: Record<string, PageShot>;
  frame: HtmlFrame;
}

/** The chapters of the report and of the appendices: the table of contents is made from this list. */
interface Chapter {
  id: string;
  titleNl: string;
  body: string;
}

/**
 * The frame around the report. The content is the same in both.
 * - standalone: a page of its own, such as one per evaluated site, with a cover. Anyone may run
 *   loep, so it uses the open typeface and neither the logo nor the ribbon of the Rijksoverheid.
 * - embedded: no page, only the report, to go into a page of a site that has its own bar and footer:
 *   the title as an ordinary heading, then the summary and the chapters. The site loads the design
 *   system itself, so the fragment holds none of it; it brings only its own few rules and script.
 */
export type HtmlFrame = "standalone" | "embedded";

export interface HtmlOptions {
  /** Standalone (the default), or a fragment for a page of another site. */
  frame?: HtmlFrame;
  /** Per page label the picture of the page with the places of its findings, from `pageShots`. Without it the pages are a table. */
  pageShots?: Record<string, PageShot>;
  /**
   * True (the default) puts the stylesheets, fonts and components inside the file. False links to
   * them in the installed package instead: for `nldd lint --pure`, which cannot tell the system's
   * own stylesheet from one of the report once it is inside the page.
   */
  embed?: boolean;
}

export function renderHtml(input: Evaluation, decisions: DecisionLayer = { decisions: [], sha256: null }, pictures: CutoutPictures = {}, options: HtmlOptions = {}): string {
  const derived = deriveReport(input, decisions);
  const { evaluation } = withCurrentSignature(input);
  const labels = derived.pageLabels;
  const context: Context = {
    evaluation,
    derived,
    pictures,
    labels,
    findings: new Map(allFindings(evaluation).map((finding) => [finding.id, finding])),
    defects: new Map((evaluation.defects ?? []).map((defect) => [defect.id, defect])),
    criteria: new Map(evaluation.criteria.map((criterion) => [criterion.id, criterion])),
    shots: options.pageShots ?? {},
    frame: options.frame ?? "standalone",
  };
  // The same chapters in the same order as the other forms of the report (`REPORT_ORDER`).
  const chapter = REPORT_TEXT.chapter;
  const report: Chapter[] = [
    ...(derived.history ? [{ id: "rondes", titleNl: chapter.history, body: rounds(context) }] : []),
    { id: "gebreken", titleNl: evaluation.defects ? chapter.defects : chapter.findings, body: defectsChapter(context) },
    { id: "nog-uitzoeken", titleNl: chapter.investigate, body: investigate(context) },
    ...(derived.recommendations.length > 0 ? [{ id: "aanbevelingen", titleNl: REPORT_TEXT.recommendations, body: recommendations(context) }] : []),
    ...(derived.measures ? [{ id: "maatregelen", titleNl: REPORT_TEXT.measures.title, body: measures(context) }] : []),
    { id: "uitkomst", titleNl: chapter.criteria, body: results(context) },
    { id: "over-dit-onderzoek", titleNl: chapter.about, body: rich(derived.aboutNl.map((paragraph) => `<p>${inline(paragraph)}</p>`).join("")) },
  ];
  const appendices: Chapter[] = [
    { id: "bijlage-a", titleNl: chapter.appendixA, body: appendixA(context) },
    { id: "bijlage-b", titleNl: chapter.appendixB, body: appendixB(context) },
    { id: "bijlage-c", titleNl: chapter.appendixC, body: appendixC(context) },
    ...(derived.rechecks ? [{ id: "bijlage-d", titleNl: REPORT_TEXT.rechecks.title, body: appendixD(context) }] : []),
  ];
  const documentTitle = `${evaluation.site.name} · ${REPORT_TEXT.title}`;
  const frame = options.frame ?? "standalone";
  if (frame === "embedded") {
    // A fragment can be made again for an older evaluation: keep the version that measured it apart from the one that rendered it.
    const measured = madeWith(evaluation);
    const rendered = `loep ${RENDERER_VERSION}`;
    const originNl = measured === rendered ? derived.madeWithShortNl : `Gemeten met ${measured}; opnieuw gerenderd met ${rendered}`;
    return [
      `<!-- ${attr(documentTitle)}, versie van de evaluatie ${attr(derived.hashShort)}. ${attr(originNl)}. Zet dit fragment in een nldd-page van een pagina die @nldd/design-system ${DESIGN_SYSTEM_VERSION} laadt. Het script aan het eind schakelt de tabbladen: zet een framework het fragment als tekst in de pagina, voer dat script dan zelf uit. -->`,
      `<style>${OWN_CSS}</style>`,
      pageTitle(context),
      summary(context),
      body(context, report, appendices),
      `<script>${OWN_SCRIPT}</script>`,
      "",
    ].join("\n");
  }
  const embed = options.embed ?? true;
  const { css, script, dist } = loadAssets();
  const sheet = "global-open-font.css";
  return [
    "<!doctype html>",
    '<html lang="nl">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${attr(documentTitle)}</title>`,
    `<meta name="generator" content="${attr(derived.madeWithShortNl)}">`,
    // Machine-readable, as in the metadata of the PDF: the verdicts were drafted by a language model.
    `<meta name="keywords" content="${attr(derived.aiKeywords.join(", "))}">`,
    embed ? `<style>${css(sheet)}</style>` : `<link rel="stylesheet" href="${attr(pathToFileURL(join(dist, "css", sheet)).href)}">`,
    `<style>${OWN_CSS}</style>`,
    "</head>",
    "<body>",
    "<nldd-shell>",
    "<nldd-page>",
    // Without the logo bar the top bar has no room above its title on md and lg (6 px on sm only): a spacer gives it that room.
    el({ tag: "nldd-spacer", attrs: { slot: "header", size: 24, "sm-size": "12" } }),
    el({ tag: "nldd-skip-link", attrs: { slot: "header", text: "Direct naar de inhoud", href: "#samenvatting" }, children: el({ tag: "nldd-top-navigation-bar", attrs: { "no-logo": true, "website-title": REPORT_TEXT.title } }) }),
    cover(context),
    // The content: the same in either frame.
    summary(context),
    body(context, report, appendices),
    footer(context),
    "</nldd-page>",
    "</nldd-shell>",
    embed ? `<script>${script}</script>` : `<script src="${attr(pathToFileURL(join(dist, "nldd.min.js")).href)}"></script>`,
    `<script>${OWN_SCRIPT}</script>`,
    "</body>",
    "</html>",
    "",
  ].join("\n");
}

// ---------------------------------------------------------------- cover and summary

function cover(context: Context): string {
  const { evaluation, derived } = context;
  // The same make as the hero of the site of loep (site/index.html), and as quiet: the name, where and
  // when, and whether it is signed. The outcome is the first thing in the summary under it.
  const facts = [link(siteAddressOf(evaluation.site), attr(siteAddressOf(evaluation.site))), ...alsoOnNl(evaluation).map((line) => inline(line.replace(/[<>]/g, ""))), `onderzocht op ${attr(derived.dateNl)}`].join(" · ");
  return el({
    tag: "nldd-hero",
    attrs: { "main-background": "accent", "padding-bottom": 0 },
    children: [
      title(evaluation.site.name, 1, 1),
      spacer(16),
      rich(`<p>${facts}</p>`),
      spacer(24),
      signedState(context),
      ...(derived.signatureStale ? [spacer(8), text(attr(REPORT_TEXT.staleSignature))] : []),
    ].join(""),
  });
}

/** The status as one letter when both versions share it, or null. */
function statusLetter(derived: ReportDerived): "A" | "B" | "C" | null {
  const [legal, latest] = [derived.statusLine.status["2.1"], derived.statusLine.status["2.2"]];
  return legal === latest && legal !== "geen" ? legal : null;
}

/** In a page of another site the title is an ordinary heading at the top of the fragment. */
function pageTitle(context: Context): string {
  const { evaluation, derived } = context;
  return el({
    tag: "nldd-simple-section",
    attrs: { "padding-bottom": 0 },
    children: [
      title(`${REPORT_TEXT.title} ${evaluation.site.name}`, 1, 1, { slot: "header" }),
      rich(`<p>${link(siteAddressOf(evaluation.site), attr(siteAddressOf(evaluation.site)))} · Onderzocht op ${attr(derived.dateNl)}</p>`),
      spacer(12),
      signedState(context),
      // In a fragment the tiles stand under the title; on a page of its own, in the summary.
      spacer(24),
      fingerprintImage(context),
    ].join(""),
  });
}

/**
 * Whether the report is signed: a short tag, and who signed it and when as text after it. A tag
 * does not wrap, so the whole sentence in one tag ran past the screen at 320 pixels.
 */
function signedState({ evaluation, derived }: Context): string {
  const signature = evaluation.signature;
  if (!signature) return tag(REPORT_TEXT.concept, "neutral", { size: "md" });
  return stack([tag("Afgetekend", "success", { size: "md" }), text(`door ${attr(signature.role)} (${attr(signature.organisation)}) op ${attr(derived.signedDateNl ?? "")}`)].join(""), { layout: "wrap", gap: 8, "vertical-alignment": "center" });
}

/** The letter of the status, or the whole heading when the two versions differ or there is none. */
function statusCard({ derived }: Context): string {
  const line = derived.statusLine;
  const letter = statusLetter(derived);
  const head = line.provisional ? "Voorlopige status" : "Status";
  const main = letter
    ? [text(attr(head), { size: "sm", weight: "medium" }), textInline(letter, { size: "display-1", "sm-custom-size": "72px", "md-custom-size": "88px", "lg-custom-size": "104px" }), text(attr(STATUS_LABEL[letter].replace(/^status \w \(|\)$/g, "")), { size: "lg", weight: "medium" })].join("")
    : [text(attr(head), { size: "sm", weight: "medium" }), spacer(8), title(line.headingNl.replace(/^[^:]+: /, ""), 3, 4)].join("");
  return el({
    tag: "nldd-card",
    attrs: { background: "accent-tinted" },
    children: stack([main, spacer(16), ...(line.noteNl ? [text(attr(line.noteNl), { size: "sm" }), spacer(8)] : []), text(`${line.unfinished ? "<strong>Het onderzoek is onvolledig.</strong> " : ""}${inline(line.openNl)}`, { size: "sm" })].join(""), { padding: 24, "sm-padding": 16 }),
  });
}

/** The four numbers a reader asks for first, each with the shape of its outcome. */
function numberCards({ derived }: Context): string {
  const tally = derived.tally["2.2"];
  const open = tally.cantTell + tally.untested + tally.nothingFound;
  const cards: [string, number, ShownOutcome][] = [
    [derived.outcomeLabel.failed, tally.failed, "failed"],
    [derived.outcomeLabel.passed, tally.passed, "passed"],
    [derived.outcomeLabel.inapplicable, tally.inapplicable, "inapplicable"],
    ["Open", open, "cantTell"],
  ];
  return stack(
    cards
      .map(([label, count, outcome]) =>
        el({
          tag: "nldd-card",
          children: stack([textInline(String(count), { size: "display-1", "lg-custom-size": "64px", color: count === 0 ? "secondary" : TEXT_COLOR[outcome] }), spacer(4), text(`${OUTCOME_SYMBOL[outcome]} ${attr(label)}`, { size: "md", weight: "medium" })].join(""), { padding: 20 }),
        }),
      )
      .join(""),
    { layout: "grid", "column-count": 2, "sm-column-count": 1, gap: 16, list: true },
  );
}

/** One shape per criterion, a row per principle: the evaluation at a glance. The counts beside it say the same in words. */
/** The shown outcomes that are still open: they share one colour and one count on the cover. */
const OPEN_OUTCOMES: ShownOutcome[] = ["cantTell", "untested", "nothingFound"];
const TILE_FILL: Record<ShownOutcome, string> = { passed: "#2b7a3d", failed: "#c22a1f", inapplicable: "#8a94a1", nothingFound: "#b07800", cantTell: "#b07800", untested: "#b07800" };

/**
 * One tile per criterion of WCAG 2.2, a row per principle, coloured and marked with the shape of
 * its outcome: the evaluation at a glance. An image with the counts as its text alternative.
 */
function fingerprintImage({ evaluation, derived }: Context, attrs: Element["attrs"] = {}): string {
  const relevant = evaluation.criteria.filter((criterion) => criterion.versions.includes("2.2"));
  const principles = groupCriteria(relevant, 1);
  const [tile, gap, labelWidth, rowGap, margin] = [24, 5, 150, 12, 20];
  const most = Math.max(...principles.map((principle) => principle.criteria.length));
  const width = margin * 2 + labelWidth + most * (tile + gap) - gap;
  const height = margin * 2 + principles.length * tile + (principles.length - 1) * rowGap;
  const svgText = (value: string): string => value.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const rows = principles.map((principle, row) => {
    const y = margin + row * (tile + rowGap);
    const tiles = principle.criteria.map((criterion, index) => {
      const outcome = derived.shown[criterion.id]!;
      const x = margin + labelWidth + index * (tile + gap);
      return `<rect x="${x}" y="${y}" width="${tile}" height="${tile}" rx="4" fill="${TILE_FILL[outcome]}" /><text x="${x + tile / 2}" y="${y + tile / 2 + 1}" class="mark">${svgText(OUTCOME_SYMBOL[outcome])}</text>`;
    });
    return `<text x="${margin}" y="${y + tile / 2 + 1}" class="label">${svgText(`${principle.key} ${principle.name}`)}</text>${tiles.join("")}`;
  });
  // Inside the picture, so it follows light and dark like the page around it.
  const style = ".bg{fill:#eef1f5}.label{fill:#1f2933}@media (prefers-color-scheme:dark){.bg{fill:#1c222b}.label{fill:#e4e8ee}}";
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">`,
    `<style>.label{font:600 14px system-ui,sans-serif;dominant-baseline:middle}.mark{fill:#fff;font:700 14px system-ui,sans-serif;text-anchor:middle;dominant-baseline:middle}${style}</style>`,
    `<rect class="bg" width="${width}" height="${height}" rx="8"/>`,
    ...rows,
    "</svg>",
  ].join("");
  const tally = derived.tally["2.2"];
  const open = OPEN_OUTCOMES.reduce((sum, outcome) => sum + tally[outcome], 0);
  const alt = `Uitkomst per criterium van WCAG 2.2 niveau A en AA, één vak per criterium: ${tally.failed} ${derived.outcomeLabel.failed.toLowerCase()}, ${tally.passed} ${derived.outcomeLabel.passed.toLowerCase()}, ${tally.inapplicable} ${derived.outcomeLabel.inapplicable.toLowerCase()}, ${open} open.`;
  return el({ tag: "nldd-image", attrs: { src: `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`, alt, width, "aspect-ratio": `${width}/${height}`, "object-fit": "contain", loading: "eager", ...attrs } });
}

/** The name of a list of the defects that stop a group, for a screen reader: on screen the rows under the reason say it. */
const STOPPED_BY = "Waardoor ze vastlopen";

/** A row of a list that links to a defect or a finding further on. */
const linkRow = (id: string, titleNl: string, supporting: string): string =>
  el({
    tag: "nldd-list-item",
    attrs: { href: `#${id}` },
    children: [el({ tag: "nldd-text-cell", attrs: { text: plain(titleNl), "supporting-text": supporting ? plain(supporting) : undefined } }), el({ tag: "nldd-icon-cell", attrs: { icon: "chevron-right", size: 20, color: "secondary" } })].join(""),
  });

/**
 * What the weighing adds to the summary, only when the findings were weighed: at which core task
 * a group is stopped and why. The answer comes first, and each stopped task is a card of its own.
 */
function stoppedSection({ derived }: Context): string {
  const weighing = derived.weighing!;
  const labels = REPORT_TEXT.weighing;
  // Per core task a card: who is stopped, why, and the defects as rows that lead to them.
  const card = (task: WeighingDerived["stopped"][number]): string =>
    el({
      tag: "nldd-card",
      children: stack(
        [
          title(task.taskNl, 4, 5),
          ...task.causes.flatMap((cause, index) => {
            // What stops a group only together says so before the rows; a single cause needs no words to say the rows are why.
            const lead = cause.together ? (cause.defects.length === 1 ? `${labels.togetherOne}:` : labels.togetherMore) : null;
            return [
              spacer(index === 0 ? 12 : 28),
              text(attr(cause.whoNl), { weight: "medium" }),
              ...(cause.whyNl ? [spacer(4), text(inline(cause.whyNl))] : []),
              ...(lead ? [spacer(8), text(attr(lead))] : []),
              spacer(12),
              el({
                tag: "nldd-list",
                attrs: { "accessible-label": STOPPED_BY, appearance: "box-tinted" },
                // Only the reason of a defect, when each has its own: where it is and under which criteria stands at the defect the row leads to.
                children: cause.defects.map((defect) => linkRow(defect.id, defect.titleNl, defect.whyNl)).join(""),
              }),
            ];
          }),
        ].join(""),
        { padding: 24, "sm-padding": 16 },
      ),
    });
  const head = [title(labels.stopped, 3, 4), spacer(8), text(attr(weighing.headlineNl), { size: "lg", weight: "medium" }), spacer(8), text(inline(weighing.introNl))].join("");
  return el({
    tag: "nldd-simple-section",
    attrs: { "padding-top": 0 },
    children: [
      head,
      ...(weighing.stopped.length > 0 ? [spacer(24), stack(weighing.stopped.map(card).join(""), { layout: "lanes", "column-count": 2, "sm-column-count": 1, gap: 24 })] : []),
      ...(weighing.notStoppedNl ? [spacer(24), text(inline(weighing.notStoppedNl))] : []),
    ].join(""),
  });
}

/** The defects counted per core task and per group, for the appendix; what explains a table stands under it in smaller letters. */
function weighingTables({ derived }: Context): string {
  const weighing = derived.weighing!;
  const labels = REPORT_TEXT.weighing;
  const perTask = [
    title(labels.perTask, 3, 4),
    spacer(12),
    table(
      labels.perTask,
      // The name of a severity is one word: its column is at least as wide as that word, so it does not break in the middle.
      labels.taskColumns.map((label, index) => (index === 0 ? { label, track: "minmax(8rem, 3fr)" } : { label, track: "minmax(max-content, 1fr)", numeric: true })),
      weighing.tasks.map((row) => ({ cells: [row.taskNl, ...row.counts.map(String)] })),
    ),
    spacer(8),
    text(inline(weighing.tasksIntroNl), { size: "sm", color: "secondary" }),
  ].join("");
  const number = { track: "minmax(4.5rem, 1fr)", numeric: true };
  const perGroup = [
    title(labels.perGroup, 3, 4),
    spacer(8),
    text(attr(labels.perGroupIntro)),
    spacer(12),
    table(
      labels.perGroup,
      labels.columns.map((label, index) => (index === 0 ? { label, track: "minmax(10rem, 3fr)" } : { label, ...number })),
      weighing.groups.map((row) => ({ cells: [row.groupNl, String(row.cannot), String(row.detour), String(row.effort), row.open === null ? "" : String(row.open)] })),
    ),
    spacer(16),
    // What the three consequences mean, as terms with their meaning, then where the groups come from.
    rich(facts(labels.consequences.map((meaning, index): [string, string] => [labels.columns[index + 1]!, attr(upperFirst(meaning))]))),
    spacer(12),
    text(attr(labels.perGroupNote), { size: "sm", color: "secondary" }),
  ].join("");
  return [perTask, perGroup].join(spacer(40));
}

/** How many criteria have each outcome, one row per version of WCAG. */
function scoreTable({ derived }: Context): string {
  const order = derived.outcomeOrder;
  const columns: Column[] = [{ label: "Niveau A en AA", track: "minmax(6rem, 1.5fr)" }, ...order.map((outcome) => ({ label: outcomeLabel(outcome, derived), track: "minmax(5.5rem, 1fr)", numeric: true })), { label: "Totaal", track: "minmax(3rem, 1fr)", numeric: true }];
  return table("Uitkomsten per versie van WCAG", columns, VERSIONS.map((version) => ({ cells: [`WCAG ${version}`, ...order.map((outcome) => String(derived.tally[version][outcome])), String(derived.tally[version].total)] })));
}

function summary(context: Context): string {
  const { derived, evaluation } = context;
  const measuresLink = link("#maatregelen", attr(REPORT_TEXT.measures.title));
  const forB = derived.forB
    ? el({
        tag: "nldd-card",
        attrs: { background: "tinted" },
        children: stack(
          [title(derived.forB.headingNl, 3, 5), spacer(8), rich(`<p>Waarop de uitkomsten rusten: ${inline(derived.forB.basisNl)}</p>${derived.forB.doneNl ? `<p>${inline(derived.forB.doneNl)}${derived.forB.decided ? ` ${attr(REPORT_TEXT.forB.chapter)} ${measuresLink}.` : ""}</p>` : list(derived.forB.openNl.map((row) => `${link(`#${ID.criterion(row.criterion)}`, attr(row.criterion))}: ${inline(row.closesNl)}`))}`)].join(""),
          { padding: 20 },
        ),
      })
    : "";
  return [
    el({
      tag: "nldd-one-third-two-thirds-section",
      attrs: { id: "samenvatting" },
      children: [
        // The status and the numbers are what a reader sees first, in one screen; a summary written for the leadership stands right under them.
        stack([title("Samenvatting", 2, 2), ...(derived.executive ? [] : [spacer(12), text(inline(derived.statusSentenceNl), { size: "lg" })])].join(""), { slot: "header" }),
        stack(statusCard(context), { slot: "left" }),
        stack([numberCards(context), spacer(12), text(inline(derived.cardsNl), { color: "secondary" }), ...(context.frame === "standalone" ? [spacer(24), fingerprintImage(context)] : [])].join(""), { slot: "right" }),
      ].join(""),
    }),
    ...(derived.executive
      ? [
          el({
            tag: "nldd-simple-section",
            attrs: { "padding-top": 0 },
            children: rich(`${derived.executive.paragraphs.map((paragraph) => `<p>${inline(paragraph)}</p>`).join("")}${derived.executive.beforeDecisions ? `<p>${attr(REPORT_TEXT.executiveBeforeDecisions)} ${measuresLink}.</p>` : ""}`),
          }),
        ]
      : []),
    // With a weighing the summary says who is stopped where; the tables that count the same defects are in appendix C.
    ...(derived.defects && derived.weighing ? [stoppedSection(context)] : []),
    ...(forB ? [el({ tag: "nldd-simple-section", attrs: { "padding-top": 0 }, children: forB })] : []),
  ].join("\n");
}

// ---------------------------------------------------------------- the body: table of contents, tabs and chapters

function body(context: Context, report: Chapter[], appendices: Chapter[]): string {
  // No row is marked as the current one: the design system marks it with a grey block alone, which fails
  // WCAG 1.4.1 and 1.4.11, and the heading on the screen already says where the reader is.
  const row = (chapter: Chapter): string =>
    el({ tag: "nldd-list-item", attrs: { href: `#${chapter.id}`, "current-type": "location" }, children: el({ tag: "nldd-text-cell", attrs: { text: plain(chapter.titleNl) } }) });
  const toc = stack(
    [
      title("In dit rapport", 2, 5, { id: "inhoud-kop" }),
      spacer(8),
      el({ tag: "nldd-list", attrs: { type: "navigation", appearance: "simple", dividers: "never", "accessible-label": "In dit rapport" }, children: [row({ id: "samenvatting", titleNl: "Samenvatting", body: "" }), ...report.map((chapter) => row(chapter)), ...appendices.map((chapter) => row(chapter))].join("") }),
    ].join(""),
    { slot: "sidebar", padding: 16, "padding-bottom": 8 },
  );
  const chapter = (item: Chapter): string => [title(item.titleNl, 2, 2, { id: item.id }), spacer(24), item.body, spacer(64)].join("");
  const panel = (id: string, tab: string, chapters: Chapter[], hidden: boolean): string => el({ tag: "nldd-container", attrs: { id, role: "tabpanel", "aria-labelledby": tab, hidden }, children: chapters.map(chapter).join("") });
  return el({
    tag: "nldd-sidebar-section",
    attrs: { "sidebar-label": "In dit rapport", grow: true },
    children: [
      el({ tag: "nldd-button", attrs: { slot: "header", id: "inhoud-openen", appearance: "secondary", "start-icon": "bullet-list", text: "In dit rapport", "popup-type": "dialog" } }),
      toc,
      el({
        tag: "nldd-tab-bar",
        attrs: { "accessible-label": "Rapport en bijlagen", id: "delen" },
        children: [el({ tag: "nldd-tab-bar-item", attrs: { id: "tab-rapport", text: "Rapport", controls: "deel-rapport", current: true } }), el({ tag: "nldd-tab-bar-item", attrs: { id: "tab-bijlagen", text: "Bijlagen", controls: "deel-bijlagen" } })].join(""),
      }),
      spacer(40),
      panel("deel-rapport", "tab-rapport", report, false),
      panel("deel-bijlagen", "tab-bijlagen", appendices, true),
    ].join("\n"),
  });
}

function footer({ derived }: Context): string {
  return el({
    tag: "nldd-page-footer",
    attrs: { slot: "footer", "no-ribbon": true },
    children: el({
      tag: "nldd-page-footer-legal-bar",
      attrs: { slot: "legal-bar", "accessible-label": "Over dit rapport" },
      children: [el({ tag: "nldd-page-footer-legal-bar-item", attrs: { slot: "start", text: plain(derived.madeWithShortNl) } }), el({ tag: "nldd-page-footer-legal-bar-item", attrs: { slot: "end", text: `Versie van de evaluatie ${derived.hashShort}` } })].join(""),
    }),
  });
}

// ---------------------------------------------------------------- the defects and what is still open

/** Places as list items: the page by name and address, the words of the page, and the spot as recorded. */
const placeItems = (places: ReportPlace[], derived: ReportDerived): string[] =>
  places.map((place) => {
    const page = derived.pageNames[place.page];
    const name = page ? ` ${link(page.url, inline(page.titleNl || "(geen titel)"))}` : "";
    return `<strong>${attr(place.page)}</strong>${name}: ${[...(place.wordsNl ? [inline(place.wordsNl)] : []), `<code>${attr(place.where.replace(/`/g, "").replace(/\s+/g, " ").trim())}</code>`].join(", ")}`;
  });

function picture(findingId: string, pictures: CutoutPictures): string {
  const found = pictures[findingId];
  if (!found) return "";
  return el({ tag: "nldd-image", attrs: { src: found.file, alt: plain(found.altNl), width: found.width, "aspect-ratio": found.width && found.height ? `${found.width}/${found.height}` : undefined, "object-fit": "contain", loading: "eager", shape: "rounded" } });
}

/** A defect: what is wrong, who suffers, what to do and where. What else is known about it is in appendix A. */
function defectCard(card: ReportCard, context: Context): string {
  const { derived, pictures } = context;
  const labels = REPORT_TEXT.card;
  const toCriterion = (id: string): string => link(`#${ID.criterion(id)}`, attr(id));
  const facts = [
    `Criterium ${toCriterion(card.criterion)}${card.alsoCriteria.length > 0 ? `, raakt ook ${card.alsoCriteria.map(toCriterion).join(", ")}` : ""}`,
    `Pagina's: ${inline(card.pagesNl)}`,
    ...(card.taskNl ? [`${attr(REPORT_TEXT.weighing.task)}: ${inline(card.taskNl)}`] : []),
    attr(card.id),
  ];
  const history = derived.history?.ofCard[card.id];
  const cutout = picture(card.findingId, pictures);
  return el({
    tag: "nldd-card",
    attrs: { id: card.id },
    children: stack(
      [
        title(card.titleNl, 4, 4, card.findingId === card.id ? {} : { id: card.findingId }),
        spacer(12),
        tags([severityTag(card.severity), tag(`Eigenaar: ${card.owner}`), ...(history?.returned ? [tag(REPORT_TEXT.history.returnedTag, "warning")] : [])]),
        spacer(12),
        text(facts.join(" · "), { size: "sm" }),
        ...(cutout ? [spacer(16), cutout] : []),
        spacer(16),
        rich(
          [
            `${subhead(labels.wrong, 5)}<p>${inline(card.wrongNl)}</p>`,
            `${subhead(labels.who, 5)}<p>${inline(card.whoNl)}</p>`,
            `${subhead(labels.fix, 5)}<p>${inline(card.fixNl)}</p>`,
            `${subhead(labels.where, 5)}${list([...placeItems(card.places, derived), ...(card.morePlacesNl ? [attr(card.morePlacesNl)] : [])])}`,
            history ? `${subhead(REPORT_TEXT.history.onCard, 5)}<p>${inline(history.textNl)}</p>` : "",
            card.others.length > 0 ? `<p>${attr(labels.also)} ${card.others.map((other) => `${attr(other.criterion)}: ${link(`#${other.id}`, inline(other.titleNl))}`).join("; ")}.${card.severityFromNl ? ` ${attr(card.severityFromNl)}` : ""}</p>` : "",
          ].join(""),
          { spacing: "tight" },
        ),
      ].join(""),
      { padding: 24, "sm-padding": 16 },
    ),
  });
}

/** The rounds of a follow-up: their counts, and what became of the defects of the round before this one. */
function rounds({ derived, criteria }: Context): string {
  const labels = REPORT_TEXT.history;
  const { rows, cautionsNl, countsNl, returned, gone } = derived.history!;
  const [first, made, pages, ...counts] = labels.head;
  const parts = [
    rich(`<p>${attr(labels.intro)}</p>`),
    spacer(16),
    table(
      REPORT_TEXT.chapter.history,
      [{ label: first!, track: "minmax(8rem, 1.3fr)" }, { label: made!, track: "minmax(6rem, 1fr)" }, { label: pages!, track: "minmax(5rem, 1fr)" }, ...counts.map((label) => ({ label, track: "minmax(5rem, 1fr)" }))],
      rows.map((row) => ({ cells: [row.dateNl, row.madeWithNl, row.pagesNl, ...[row.failed, row.passed, row.inapplicable, row.open].map(String), row.defects === null ? labels.notCounted : String(row.defects)] })),
    ),
    spacer(16),
    rich(
      [
        cautionsNl.length > 0 ? `<p><strong>${attr(labels.caution)}</strong></p>${list(cautionsNl.map(inline))}` : "",
        `<p>${attr(countsNl)}</p>`,
        returned.length > 0 ? `${subhead(labels.returned, 3)}${list(returned.map((entry) => `${link(`#${entry.cardId}`, inline(entry.titleNl))}. ${inline(entry.textNl)}`))}` : "",
        gone.length > 0 ? `${subhead(labels.gone, 3)}<p>${attr(labels.goneIntro)}</p>${list(gone.map((entry) => `${link(`#${ID.criterion(entry.criterion)}`, attr(`${entry.criterion} ${criteria.get(entry.criterion)!.titleNl}`))}: ${inline(entry.titleNl)}. ${inline(entry.textNl)}`))}` : "",
      ].join(""),
    ),
  ];
  return parts.join("");
}

/** The defects: first the whole list, then a card for each under a heading per severity, the heaviest first. */
function defectsChapter(context: Context): string {
  const { derived, criteria } = context;
  const parts: string[] = [];
  if (derived.todo.person.length > 0) {
    parts.push(title(REPORT_TEXT.personFailed, 3, 4), spacer(8), rich(`<p>${attr(REPORT_TEXT.personFailedIntro)}</p>${list(derived.todo.person.map((item) => `${link(`#${ID.criterion(item.criterion)}`, `${attr(item.criterion)} ${attr(criteria.get(item.criterion)!.titleNl)}`)}: ${inline(item.textNl)}`))}`), spacer(32));
  }
  if (derived.cards.length === 0) return [...parts, rich(`<p>${attr(REPORT_TEXT.noDefects)}</p>`)].join("");
  if (derived.defects) parts.push(rich(`<p>${attr(REPORT_TEXT.defectIntro)}</p>${derived.defects.notWeighedNl ? `<p>${attr(derived.defects.notWeighedNl)}</p>` : ""}`), spacer(24));
  parts.push(
    table(
      derived.defects ? "Alle gebreken" : "Alle bevindingen",
      [
        { label: derived.defects ? "Gebrek" : "Bevinding", track: "minmax(10rem, 3fr)" },
        { label: "Ernst", track: "minmax(5.5rem, 0.7fr)" },
        { label: "Eigenaar", track: "minmax(6rem, 0.8fr)" },
        { label: "Criterium", track: "minmax(5rem, 0.8fr)" },
        { label: "Pagina's", track: "minmax(6rem, 1fr)" },
      ],
      derived.cards.map((card) => ({ cells: [{ html: cellLink(`#${card.id}`, card.titleNl) }, card.severity, card.owner, [card.criterion, ...card.alsoCriteria].join(", "), card.pagesNl] })),
    ),
    spacer(24),
    rich(`<p>${attr(REPORT_TEXT.adviceNote)}</p>`),
  );
  for (const severity of new Set(derived.cards.map((card) => card.severity))) {
    const cards = derived.cards.filter((card) => card.severity === severity);
    parts.push(spacer(40), title(derived.severityHeadingNl[severity]!, 3, 3), spacer(16), stack(cards.map((card) => defectCard(card, context)).join(""), { gap: 24 }));
  }
  if (derived.disputed.length > 0) {
    const items = derived.disputed.map((item) => `${link(`#${ID.criterion(item.criterion)}`, attr(item.criterion))}: ${link(`#${item.cardId}`, inline(item.titleNl))}. ${item.readings.map((reading) => `${link(reading.url, attr(reading.nameNl))}, ${attr(reading.statusNl)}`).join("; ")}`);
    parts.push(spacer(40), title(REPORT_TEXT.disputed, 3, 3), spacer(8), rich(`<p>${attr(REPORT_TEXT.disputedIntro)}</p>${list(items)}`));
  }
  return parts.join("");
}

function openGroups(context: Context, groups: [string, string, OpenGroup[]][]): string {
  const { criteria } = context;
  return groups
    .filter(([, , items]) => items.length > 0)
    .map(([heading, intro, items]) =>
      [
        title(heading, 3, 4),
        spacer(8),
        rich(`<p>${attr(intro)}</p>`),
        spacer(12),
        rich(
          list(
            items.map((item) => {
              const criterion = criteria.get(item.criterion)!;
              const head = `${link(`#${ID.criterion(criterion.id)}`, `${attr(criterion.id)} ${attr(criterion.titleNl)}`)} (${attr(item.outcomeNl)})`;
              return `${item.anchor ? `<span id="${ID.open(criterion.id)}"></span>` : ""}${head}${list(item.pointsNl.map(inline))}`;
            }),
          ),
        ),
        spacer(24),
      ].join(""),
    )
    .join("");
}

/** What is still open and asks something of the owner; the points about the evaluation itself are one sentence. */
function investigate(context: Context): string {
  const open = context.derived.todo.investigate;
  const labels = REPORT_TEXT.investigate;
  const groups = openGroups(context, [
    [labels.owner, labels.ownerIntro, open.owner],
    [labels.toCheck, labels.toCheckIntro, open.toCheck],
    ...(open.notSent ? [[open.notSent.headingNl ?? labels.notSent, open.notSent.introNl ?? labels.notSentIntro, open.notSent.items] as [string, string, OpenGroup[]]] : []),
    [labels.unreachable, labels.unreachableIntro, open.unreachable],
    [labels.unsorted, labels.unsortedIntro, open.unsorted],
  ]);
  if (groups === "" && open.toolboxNl === null) return rich("<p>Er zijn geen open punten.</p>");
  return [groups, open.toolboxNl ? rich(`<p>${inline(open.toolboxNl)}</p>`) : ""].join("");
}

function recommendations({ derived, criteria }: Context): string {
  return [
    rich(`<p>${attr(REPORT_TEXT.recommendationsIntro)}</p>`),
    spacer(16),
    stack(
      derived.recommendations
        .map((item) => {
          const criterion = criteria.get(item.criterion)!;
          return el({
            tag: "nldd-card",
            attrs: { id: item.id, background: "tinted" },
            children: stack(
              [
                title(item.titleNl, 3, 5, { "supporting-text": `${item.id} · bij ${criterion.id} ${criterion.titleNl}, aanbeveling ${item.rule} van de procedure` }),
                spacer(12),
                rich(`${subhead("Gezien", 4)}<p>${inline(item.observedNl)}</p>${subhead("Aanbeveling", 4)}<p>${inline(item.recommendationNl)}</p>${subhead("Waar", 4)}${list(item.placesNl.map(inline))}`, { spacing: "tight" }),
              ].join(""),
              { padding: 20 },
            ),
          });
        })
        .join(""),
      { gap: 16 },
    ),
  ].join("");
}

function measures({ derived }: Context): string {
  const data = derived.measures!;
  return [
    rich(`<p>${attr(REPORT_TEXT.measures.intro)}</p><p><strong>${attr(data.countsNl)}</strong></p>`),
    spacer(16),
    rich(
      list(
        data.rows.map(
          (row) =>
            `<strong>${inline(row.titleNl)}</strong> (${link(`#${row.defectId}`, attr(row.defectId))}), ${attr(row.severity)}, ${attr(row.criteriaNl)}: <strong>${attr(row.decisionNl)}</strong>${list([
              ...(row.remeasured.length > 0 ? [`${attr(REPORT_TEXT.measures.remeasured.lead)}: ${row.remeasured.map((entry) => link(`#${entry.anchor}`, attr(entry.findingId))).join(", ")}. ${attr(REPORT_TEXT.measures.remeasured.clause)}`] : []),
              ...row.linesNl.map(inline),
            ])}`,
        ),
      ) + `<p>${inline(data.layerNl)}</p>`,
    ),
  ].join("");
}

// ---------------------------------------------------------------- facts about the evaluation

function evaluationFacts({ evaluation, derived }: Context): string {
  const signature = evaluation.signature;
  const staleNote = derived.signatureStale ? ` ${REPORT_TEXT.staleSignature}` : "";
  const rows: [string, string][] = [
    ["Site", attr(evaluation.site.name)],
    ["URL", link(siteAddressOf(evaluation.site), attr(siteAddressOf(evaluation.site)))],
    ...alsoOnNl(evaluation).map((line): [string, string] => ["Ook onderdeel van de site", attr(line.replace(/^[^:]+: /, "").replace(/[<>]/g, ""))]),
    ["Organisatie", attr(evaluation.site.organisation || "niet opgegeven")],
    ["Datum", attr(derived.dateNl)],
    ["Norm", [...evaluation.standards.wcag, evaluation.standards.en301549].map(inline).join("; ")],
    ["Methode", link(evaluation.method.url, `${attr(evaluation.method.name)} ${attr(evaluation.method.version)}`)],
    ["Type onderzoek", inline(methodTypeNl(evaluation))],
    [REPORT_TEXT.madeWith, inline(derived.instrumentNl)],
    ["Uitgevoerd door", attr(REPORT_TEXT.performedBy.toLowerCase())],
    ...(derived.followsUpNl ? [[REPORT_TEXT.followsUp, inline(derived.followsUpNl)] as [string, string]] : []),
    ...(derived.chain.writesNl ? [["Versturen van formulieren", inline(derived.chain.writesNl)] as [string, string]] : []),
    ...(derived.chain.readsNl ? [["Leesverzoeken", inline(derived.chain.readsNl)] as [string, string]] : []),
    [
      "Afgetekend door",
      signature ? `${attr(signature.role)}, ${attr(signature.organisation)}, op ${attr(derived.signedDateNl!)}${derived.signatureRecordedNl ? `, ${inline(derived.signatureRecordedNl)}` : ""}` : `${attr(REPORT_TEXT.notSigned.toLowerCase())}${staleNote ? `.${attr(staleNote)}` : ""}`,
    ],
  ];
  return rich(
    [
      facts(rows),
      ...(signature ? [`<p>Verklaring bij de ondertekening: ${inline(signature.statementNl)}</p><p>Getekend voor evaluatie <code>${attr(signature.evaluationSha256.slice(0, 12))}</code>, verzegeld als <code>${attr(signature.sealSha256.slice(0, 12))}</code>.</p>`] : []),
      ...(evaluation.method.deviationsNl.length > 0 ? [`<p>Afwijkingen van de methode:</p>${list(evaluation.method.deviationsNl.map(inline))}`] : []),
    ].join(""),
  );
}

function scope({ evaluation, derived }: Context): string {
  return rich(
    [
      `<h4 id="binnen-de-scope">Binnen de scope</h4>${list(evaluation.scope.includedNl.map(inline))}`,
      `<h4 id="buiten-de-scope">Buiten de scope</h4>${evaluation.scope.excludedNl.length > 0 ? list(evaluation.scope.excludedNl.map(inline)) : "<p>Niets uitgesloten.</p>"}`,
      ...(derived.scopeFramesNl.length > 0 ? [`<h4 id="ingesloten-vensters">${attr(REPORT_TEXT.scopeFrames)}</h4>${list(derived.scopeFramesNl.map(inline))}`] : []),
    ].join(""),
  );
}

function baseline({ evaluation }: Context): string {
  const note = evaluation.baseline.noteNl || (evaluation.baseline.assistiveTechnology.length === 0 ? REPORT_TEXT.noAssistiveTechnology : "");
  return rich(
    [
      `<h4 id="browsers">Browsers</h4>${list(evaluation.baseline.browsers.map((browser) => `${attr(browser.name)} ${browser.version ? attr(browser.version) : "(versie onbekend)"}, motor ${attr(browser.engine)}`))}`,
      evaluation.baseline.assistiveTechnology.length === 0 ? "<p>Hulpsoftware: geen.</p>" : `<h4 id="hulpsoftware">Hulpsoftware</h4>${list(evaluation.baseline.assistiveTechnology.map((tool) => `${attr(tool.name)} ${attr(tool.version)}`))}`,
      note ? `<p>${inline(note)}</p>` : "",
      `<p>Technologieën waarop de site steunt: ${evaluation.technologies.map(inline).join(", ")}.</p>`,
    ].join(""),
  );
}

function sample(context: Context): string {
  const { evaluation, derived, labels } = context;
  const parts = [
    rich(
      `<p>${inline(evaluation.sample.note)}</p>${facts([
        ["Werkwijze", attr(REPORT_TEXT.sampleMethod[evaluation.sample.method])],
        ["Unieke pagina's in de inventaris", String(evaluation.sample.populationSize)],
        ["Onderzochte pagina's", derived.examinedPagesNl],
        ["Seed voor de willekeurige keuze", `<code>${attr(evaluation.sample.seed)}</code>`],
      ])}`,
    ),
    spacer(16),
    table(
      "Pagina's in de steekproef",
      [
        { label: "Pagina", track: "minmax(10rem, 2fr)" },
        { label: "Soort", track: "minmax(6rem, 1fr)" },
        { label: "Reden", track: "minmax(10rem, 3fr)" },
      ],
      evaluation.sample.items.map((item, index) => {
        const states = evaluation.measuredStates?.[labels[index]!] ?? [];
        const unmeasured = derived.unmeasuredNl[labels[index]!];
        const extra = [...(unmeasured ? [unmeasured.replace(/\.$/, "")] : []), ...(item.aliases.length > 0 ? [`Dezelfde inhoud staat ook op: ${item.aliases.join(", ")}`] : []), ...(states.length > 0 ? [`${REPORT_TEXT.measuredStates}: ${states.join(", ")}`] : [])];
        return {
          cells: [
            { text: `${labels[index]!} ${item.title || "(geen titel)"}`, supporting: item.url },
            REPORT_TEXT.sampleKind[item.kind],
            { text: item.reason, supporting: extra.length > 0 ? extra.join(". ") : undefined },
          ],
        };
      }),
    ),
  ];
  if (evaluation.sample.pageTypes) {
    parts.push(
      spacer(32),
      title("Paginatypen", 4, 5),
      spacer(8),
      rich(`<p>${attr(REPORT_TEXT.samplePageTypes)}</p>${list(evaluation.sample.pageTypes.map((type) => `<strong>${attr(type.id)}</strong>${type.descriptionNl ? ` (${inline(type.descriptionNl)})` : ""}: ${type.pages} ${type.pages === 1 ? "pagina" : "pagina's"}, ${type.examined} bekeken: ${inline(type.reasonNl)}.`))}`),
    );
  }
  if (derived.documents) {
    parts.push(
      spacer(32),
      title("Documenten", 4, 5),
      spacer(8),
      rich(facts(derived.documents.factsNl.map(([name, value]): [string, string] => [name, inline(value)])) + list(derived.documents.rows.map((row) => `<strong>${attr(row.label)}</strong> ${inline(row.title)}, ${link(row.url, attr(row.url))}. Soort: ${attr(row.kindNl)}. ${inline(row.statusNl)}. Reden: ${inline(row.reasonNl)}.`))),
    );
  }
  return parts.join("");
}

function tools({ evaluation, derived }: Context): string {
  const { toolchain } = evaluation;
  const agentModels = derived.agentModels;
  const short = (hash: string | null | undefined): string => (hash ? `<code>${attr(hash.slice(0, 8))}</code>` : "geen");
  const rows: [string, string][] = [
    ["Toolbox", `loep, versie ${attr(toolchain.toolbox.version)}, commit ${derived.toolboxCommit ? `<code>${attr(derived.toolboxCommit.slice(0, 12))}</code>` : attr(REPORT_TEXT.commitUnknown)}`],
    ...(derived.sweepNl ? [["Toolbox van de veegronde", inline(derived.sweepNl)] as [string, string]] : []),
    ["Lockfile", short(toolchain.toolbox.lockfileSha256)],
    ["Runtime", `Node ${attr(toolchain.runtime.node)} op ${attr(toolchain.runtime.platform)} ${attr(toolchain.runtime.osRelease)} (${attr(toolchain.runtime.arch)})`],
    ["Pakketten", Object.keys(toolchain.packages).sort().map((name) => `<code>${attr(name)}</code> ${attr(toolchain.packages[name]!)}`).join(", ")],
    [derived.browsersNl.length > 1 ? "Browsers" : "Browser", derived.browsersNl.map(inline).join("; ")],
    ["Weergave", `venster ${toolchain.rendering.viewport.width} × ${toolchain.rendering.viewport.height}, schaalfactor ${toolchain.rendering.deviceScaleFactor}, taal ${attr(toolchain.rendering.locale)}, tijdzone ${attr(toolchain.rendering.timezoneId)}, voorkeur voor minder beweging: ${toolchain.rendering.reducedMotion === "reduce" ? "aan" : "uit"}`],
    ["Wachttijden", `${toolchain.rendering.navigationTimeoutMs / 1000} seconden voor het laden van een pagina, ${toolchain.rendering.settleTimeoutMs / 1000} seconden voor het tot rust komen`],
    [REPORT_TEXT.model, `${inline(evaluation.judgment.model)} (${attr(agentModels ? REPORT_TEXT.modelNoteOperator : REPORT_TEXT.modelNote)})`],
    ...(agentModels ? [[REPORT_TEXT.agentModels, `${agentModels.perRoleNl.map(inline).join("; ")}. ${attr(REPORT_TEXT.agentModelsNote)}${agentModels.differsNl ? ` ${inline(agentModels.differsNl)}` : ""}`] as [string, string]] : []),
    ...(derived.executive || derived.executiveAbsentNl ? [[REPORT_TEXT.executiveLabel, inline(derived.executive?.noteNl ?? derived.executiveAbsentNl!)] as [string, string]] : []),
    ["Rondes", evaluation.judgment.rounds.map(inline).join(", ")],
    ...(derived.extensionsNl ? [[REPORT_TEXT.extensions, `${inline(derived.extensionsNl)}. ${attr(REPORT_TEXT.extensionsNote)}`] as [string, string]] : []),
    ["Opdrachtsjablonen", Object.keys(evaluation.judgment.promptTemplates).sort().map((name) => `${attr(name)} ${short(evaluation.judgment.promptTemplates[name])}`).join(", ")],
  ];
  const parts = [rich(facts(rows))];
  if (evaluation.instruments?.length) {
    parts.push(
      spacer(32),
      title("Meetmethoden van de agents", 4, 5),
      spacer(8),
      rich(`<p>${attr(REPORT_TEXT.instrumentsIntro)}</p>`),
      spacer(16),
      table(
        "Meetmethoden van de agents",
        [
          { label: "Hulpmiddel", track: "minmax(8rem, 1.2fr)" },
          { label: "Versie", track: "minmax(6rem, 1fr)" },
          { label: "Gebruikt voor", track: "minmax(10rem, 2fr)" },
          { label: "Metingen", track: "minmax(4rem, 0.6fr)", numeric: true },
        ],
        evaluation.instruments.map((tool, index) => ({ cells: [{ html: `<code>${attr(tool.implementation)}</code>` }, derived.instrumentVersions[index]!, tool.usedForNl.join(", "), String(tool.measurements)] })),
      ),
    );
  }
  if (derived.toolboxChanged) parts.push(spacer(16), el({ tag: "nldd-banner", attrs: { variant: "warning", text: REPORT_TEXT.dirty } }));
  parts.push(spacer(16), rich(`<p>${inline(derived.chain.enginesNl)}</p>`));
  return parts.join("");
}

// ---------------------------------------------------------------- results per criterion

function criterionFacts(criterion: CriterionResult): string {
  const items = [`Niveau ${attr(criterion.level)}`, `EN 301 549: ${attr(criterion.en301549)}`, ...(versionNote(criterion) ? [attr(versionNote(criterion)!)] : []), link(criterion.understandingUrl, "Uitleg van dit criterium bij W3C"), link(`#${ID.criterion(criterion.id)}`, "Terug naar de uitkomst")];
  return text(items.join(" · "), { size: "sm", color: "secondary" });
}

/** What the table of outcomes says next to one: the defects behind a failure, that a person established it, and in one line what is still open. */
function outcomeNote(criterion: CriterionResult, { derived }: Context): Cell {
  const brief = derived.briefs[criterion.id]!;
  const cards = [...new Set(criterion.findings.map((finding) => derived.details[finding.id]!.cardId))].map((id) => derived.cards.find((card) => card.id === id)!);
  const items = [
    ...cards.map((card) => cellLink(`#${card.id}`, card.titleNl)),
    ...(brief.personNl ? [textInline(attr(brief.personNl))] : []),
    ...(brief.withdrawnCountNl ? [cellLink(`#${ID.appendix(criterion.id)}`, brief.withdrawnCountNl)] : []),
    ...(brief.exemptCountNl ? [cellLink(`#${ID.appendix(criterion.id)}`, brief.exemptCountNl)] : []),
    ...(brief.openWhyNl ? [brief.openListedNl ? cellLink(`#${ID.open(criterion.id)}`, brief.openWhyNl) : textInline(attr(brief.openWhyNl))] : []),
  ];
  return items.length === 0 ? "" : { html: stack(items.join(""), { gap: 4 }) };
}

function results(context: Context): string {
  const { evaluation, derived } = context;
  return [
    scoreTable(context),
    spacer(8),
    text(inline(derived.scoreNoteNl), { size: "sm", color: "secondary" }),
    spacer(32),
    table(
      REPORT_TEXT.chapter.criteria,
      [
        { label: "Criterium", track: "minmax(10rem, 2.5fr)" },
        { label: "Niveau", track: "minmax(4.5rem, 0.5fr)" },
        { label: "Uitkomst", track: "minmax(8rem, 1.3fr)" },
        { label: "Toelichting", track: "minmax(12rem, 3.5fr)" },
      ],
      evaluation.criteria.map((criterion) => {
        const outcome = derived.shown[criterion.id]!;
        const color = TEXT_COLOR[outcome] === "secondary" ? undefined : TEXT_COLOR[outcome];
        return {
          id: ID.criterion(criterion.id),
          cells: [{ html: cellLink(`#${ID.appendix(criterion.id)}`, `${criterion.id} ${criterion.titleNl}`) }, criterion.level, { html: textInline(`${OUTCOME_SYMBOL[outcome]} ${attr(derived.outcomeLabel[outcome])}`, { size: "sm", weight: "medium", color }) }, outcomeNote(criterion, context)],
        };
      }),
    ),
  ].join("");
}

/** The findings that touch an element of the vendor, per element. */
function byVendor({ derived }: Context): string | null {
  const vendor = derived.todo.vendor;
  if (!vendor || vendor.elements.length === 0) return null;
  return [
    title(`Raakt een component van ${vendor.nameNl}`, 3, 3),
    spacer(12),
    rich(`<p>${attr(REPORT_TEXT.vendorIntro)}</p>`),
    spacer(16),
    table(
      `Bevindingen per element van ${vendor.nameNl}`,
      [
        { label: "Element", track: "minmax(8rem, 1fr)" },
        { label: "Bevindingen", track: "minmax(10rem, 2fr)" },
      ],
      vendor.elements.map((element) => ({ cells: [{ html: `<code>${attr(element.tag)}</code>` }, { html: stack(element.findingIds.map((id) => cellLink(`#${id}`, id)).join(""), { layout: "wrap", gap: 8 }) }] })),
    ),
  ].join("");
}

function byComponent(context: Context): string {
  const { evaluation } = context;
  if (context.findings.size === 0) return rich("<p>Er zijn geen bevindingen.</p>");
  return [
    rich(`<p>${attr(REPORT_TEXT.componentIntro)}</p>`),
    spacer(16),
    table(
      "Bevindingen per onderdeel",
      [
        { label: "Onderdeel", track: "minmax(9rem, 1fr)" },
        { label: "Bevindingen", track: "minmax(10rem, 2fr)" },
      ],
      findingsByComponent(evaluation).map((group) => ({ cells: [group.component ?? "Zonder onderdeel", { html: stack(group.findings.map((finding) => cellLink(`#${finding.id}`, finding.id)).join(""), { layout: "wrap", gap: 8 }) }] })),
    ),
  ].join("");
}

/** A picture of (a part of) the page with a numbered mark at the place of each defect; the links are in the list under it. */
function annotatedPage(label: string, pageTitle: string, picture: PagePart, numbered: { id: string; n: number; box: { x: number; y: number; width: number; height: number } }[], which: string): string {
  // The marks are drawn in pixels of the picture and shown at the width of the column: they keep the size they had on a picture 1024 wide.
  const k = picture.width / 1024;
  const px = (value: number): number => Math.round(value * k * 10) / 10;
  const marks = numbered.map(({ id, n, box }) => {
    const cx = Math.max(px(16), Math.min(picture.width - px(16), box.x));
    const cy = Math.max(px(16), Math.min(picture.height - px(16), box.y));
    // Out of the tab order and out of the accessibility tree: the list under the image has the same
    // links with the name of each defect, and a link named only "1" says nothing (WCAG 2.4.4).
    return `<a href="#${attr(id)}" tabindex="-1" aria-hidden="true"><rect x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}" fill="none" stroke="#c22a1f" stroke-width="${px(3)}" rx="${px(2)}"/><circle cx="${cx}" cy="${cy}" r="${px(15)}" fill="#c22a1f" stroke="#ffffff" stroke-width="${px(2.5)}"/><text x="${cx}" y="${cy + px(1)}" fill="#ffffff" font-family="system-ui, sans-serif" font-size="${px(15)}" font-weight="700" text-anchor="middle" dominant-baseline="middle">${n}</text></a>`;
  });
  const numbers = numbered.map(({ n }) => n);
  const range = numbers.length === 1 ? `markering ${numbers[0]}` : `de markeringen ${numbers[0]} tot en met ${numbers[numbers.length - 1]}`;
  const alt = `${which} van ${label} ${pageTitle}, met ${range} op de plek van een gebrek. De lijst onder de afbeeldingen noemt ze met dezelfde nummers.`;
  // The picture alone is the image with the text alternative; the marks stand next to it in the drawing. Inside an element with the role of an
  // image nothing can take focus, also not a link that is out of the tab order: assistive technology may still land on it (axe: nested-interactive).
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${picture.width} ${picture.height}"><g role="img" aria-label="${attr(alt)}"><image href="${picture.src}" width="${picture.width}" height="${picture.height}"/></g>${marks.join("")}</svg>`;
  // The design system has no image with links in it, such as an image map; a mark is an <a> in the drawing.
  return el({ tag: "nldd-image", attrs: { shape: "rounded", caption: which === "Schermafbeelding" ? undefined : which }, children: `\n<!-- nldd-lint-disable-next-line html-no-control -- een markering op de afbeelding is een link in de tekening; het systeem heeft geen afbeelding met links -->\n${svg}\n` });
}

function byPage(context: Context): string {
  const { evaluation, derived, labels, defects, findings, shots } = context;
  if (findings.size === 0) return rich("<p>Er zijn geen bevindingen.</p>");
  const grouped = derived.defects !== null;
  const parts: string[] = [rich(`<p>${attr(grouped ? REPORT_TEXT.defectPageIntro : REPORT_TEXT.pageIntro)}</p>`), spacer(32)];
  const quietPages: string[] = [];
  evaluation.sample.items.forEach((item, index) => {
    const label = labels[index]!;
    const pageTitle = item.title || "(geen titel)";
    // Defects in the order of their chapter, or findings in an evaluation without defects.
    const here: { id: string; titleNl: string; severity: string; findingIds: string[] }[] = grouped
      ? derived.defects!.byPage[label]!.map((id) => defects.get(id)!).map((defect) => ({ id: defect.id, titleNl: defect.titleNl, severity: defect.severity, findingIds: defect.findingIds }))
      : [...findings.values()].filter((finding) => finding.locations.some((location) => location.page === label)).map((finding) => ({ id: finding.id, titleNl: finding.titleNl, severity: finding.severity, findingIds: [finding.id] }));
    if (here.length === 0) {
      quietPages.push(`${label} ${pageTitle}`);
      return;
    }
    const shot = shots[label];
    // A defect gets the mark of the first of its findings with a place; numbered from the top of the page down.
    const placed = here
      .flatMap((entry) => {
        for (const [partIndex, picture] of (shot?.parts ?? []).entries()) {
          const box = entry.findingIds.map((id) => picture.marks[id]).find((found) => found !== undefined);
          if (box) return [{ ...entry, partIndex, box }];
        }
        return [];
      })
      .sort((a, b) => a.partIndex - b.partIndex || a.box.y - b.box.y || a.box.x - b.box.x || a.id.localeCompare(b.id))
      .map((entry, order) => ({ ...entry, n: order + 1 }));
    const unplaced = here.filter((entry) => !placed.some((other) => other.id === entry.id));
    const row = (entry: { id: string; titleNl: string; severity: string }): string => `${link(`#${entry.id}`, inline(entry.titleNl))} <small>(ernst ${attr(entry.severity)})</small>`;
    parts.push(title(`${label} ${pageTitle}`, 4, 5, { id: `pagina-${label}`, "supporting-text": item.url }), spacer(16));
    if (shot && placed.length > 0) {
      const pictures = shot.parts.map((picture, partIndex) => ({ picture, marks: placed.filter((entry) => entry.partIndex === partIndex) })).filter((entry) => entry.marks.length > 0);
      pictures.forEach(({ picture, marks }, at) => {
        const which = pictures.length === 1 && picture.fromY === 0 ? "Schermafbeelding" : `Uitsnede ${at + 1} van ${pictures.length}`;
        parts.push(annotatedPage(label, pageTitle, picture, marks, which), spacer(16));
      });
    }
    parts.push(
      rich(
        [
          placed.length > 0 ? list(placed.map(row), true) : "",
          unplaced.length > 0 ? `${placed.length > 0 ? "<p>Ook op deze pagina, zonder plek op de afbeelding:</p>" : ""}${list(unplaced.map(row))}` : "",
        ].join(""),
      ),
      spacer(48),
    );
  });
  const documentRows = (derived.documents?.rows ?? []).map((row) => ({ cells: [`${row.label} ${row.title}`, row.here.length > 0 ? { html: stack(row.here.map((entry) => cellLink(`#${entry.id}`, entry.titleNl)).join(""), { gap: 4 }) } : row.exemptNl ? row.exemptNl : row.statusNl.startsWith("Ingelezen") ? (grouped ? "Geen gebrek met een plek in dit document." : "Geen bevinding met een plek in dit document.") : row.statusNl] as Cell[] }));
  if (quietPages.length > 0) parts.push(rich(`<p>${grouped ? "Geen gebrek met een plek op deze pagina's:" : "Geen bevinding met een plek op deze pagina's:"}</p>${list(quietPages.map(attr))}`), spacer(24));
  if (documentRows.length > 0) parts.push(table("Documenten", [{ label: "Document", track: "minmax(9rem, 1fr)" }, { label: grouped ? "Gebreken" : "Bevindingen", track: "minmax(12rem, 2fr)" }], documentRows));
  return parts.join("");
}

function reliability({ evaluation, derived }: Context): string {
  const gate = evaluation.chain?.gate;
  return rich(
    [
      `<h4 id="nauwkeurigheid">${attr(REPORT_TEXT.versionAccuracy)}</h4><p>${inline(derived.versionAccuracyNl)}</p>`,
      derived.chain.stepsNl.length > 0 ? `<h4 id="werkwijze">Werkwijze</h4>${list(derived.chain.stepsNl.map((step) => `<strong>${attr(step.nameNl)}.</strong> ${inline(step.textNl)}`), true)}` : "",
      `<p>${inline(derived.disagreementNl)}</p>`,
      gate && gate.acceptedNl.length + gate.limitationsNl.length > 0 ? `<p>Wat de bewijspoort heeft vastgesteld:</p>${list([...gate.acceptedNl, ...gate.limitationsNl].map(inline))}` : "",
      derived.defects ? `<p>${inline(derived.defects.mergeNl)}</p><p>${inline(derived.defects.severityNl)}</p>` : "",
      derived.defects && derived.weighing ? `<p>${inline(derived.weighing.limitsNl)}</p>` : "",
      derived.generalLimitationsNl.length > 0 ? `<p>Beperkingen van dit onderzoek:</p>${list(derived.generalLimitationsNl.map(inline))}` : "",
      derived.procedureLimitations > 0 ? `<p>Bij ${derived.procedureLimitations === 1 ? "1 criterium" : `${derived.procedureLimitations} criteria`} heeft de procedure een eigen beperking. ${attr(REPORT_TEXT.procedureLimits)}</p>` : "",
    ].join(""),
  );
}

/** The chapter that lays the judgement next to the key of a test site; only a run on such a site has one (#781). */
function keyCheck({ derived }: Context): string {
  const check = derived.keyCheck!;
  return rich([`<p>Deze site is een testsite van loep: de gebreken erin zijn met opzet aangebracht, en de sleutel noemt ze. Zo staat deze uitkomst ernaast.</p>`, ...check.linesNl.map((line) => `<p>${inline(line)}</p>`), `<p>De sleutel staat in <code>${attr(check.referenceNl)}</code>.</p>`].join(""));
}

// ---------------------------------------------------------------- appendices

/** A finding in appendix A: in full, or for one that a card describes only what the card leaves out. */
function findingDetail(finding: ReportFinding, derived: ReportDerived, pictures: CutoutPictures): string {
  const detail = derived.details[finding.id]!;
  const labels = REPORT_TEXT.card;
  const cutout = detail.onCard ? "" : picture(finding.id, pictures);
  const head = [
    `${detail.onCard ? "" : `<span id="${attr(finding.id)}"></span>`}${subhead(plain(`${REPORT_TEXT.detail.finding} ${finding.id}: ${finding.titleNl}`), 4)}`,
    list([...(derived.defects || detail.onCard ? [`${attr(REPORT_TEXT.detail.onCard)}: ${link(`#${detail.cardId}`, attr(detail.cardId))}`] : []), ...detail.factsNl.map(([name, value]) => `${attr(name)}: ${inline(value)}`), ...(detail.movedNl ? [inline(detail.movedNl)] : [])]),
  ].join("");
  const rest = [
    detail.wrongNl ? `<p>${attr(labels.wrong)}: ${inline(detail.wrongNl)}</p>` : "",
    detail.whoNl.length > 0 ? `<p>${attr(labels.who)}: ${detail.whoNl.map(inline).join(" ")}</p>` : "",
    detail.fixNl ? `<p>${attr(labels.fix)}: ${inline(detail.fixNl)}</p>` : "",
    detail.places.length > 0 ? `<p>${attr(REPORT_TEXT.detail.places)}:</p>${list(placeItems(detail.places, derived))}` : "",
  ].join("");
  return [rich(head, { spacing: "tight" }), ...(cutout ? [spacer(12), cutout, spacer(12)] : []), rich(rest, { spacing: "tight" })].join("");
}

function appendixEntry(criterion: CriterionResult, context: Context): string {
  const { derived, pictures } = context;
  const brief = derived.briefs[criterion.id]!;
  const chain = derived.chain;
  const observations = criterion.observations.map((observation, index) => {
    const place = brief.placesNl[index];
    const outcome = place ? `<strong>${attr(REPORT_TEXT.ruling.outcome)}: ${attr(place.labelNl)}</strong>${place.findingId ? `, ${attr(REPORT_TEXT.ruling.seeFinding)} ${link(`#${place.findingId}`, attr(place.findingId))}` : ""}` : "";
    return `${outcome}${list([`Onderzocht: ${inline(observation.checkedNl)}`, `Hoe: ${inline(observation.howNl)}`, `Waargenomen: ${inline(observation.observedNl)}`, `Bewijs: ${observation.evidence.map((item) => `<code>${attr(item)}</code>`).join(", ")}`])}`;
  });
  const block = (label: string, items: string[]): string => (items.length > 0 ? `<p>${attr(label)}:</p>${list(items.map(inline))}` : "");
  const basis = [criterion.rule ? `Beslisregel ${attr(criterion.rule)}` : null, criterion.procedure ? `procedure versie ${attr(String(criterion.procedure.version))} (${inline(criterion.procedure.class)})` : "geen procedure vastgelegd"].filter(Boolean);
  const html = [
    observations.length > 0 ? `${subhead("Hoe is dit vastgesteld", 4)}${list(observations, true)}` : "",
    `${subhead("Hoe zeker is dit oordeel", 4)}<p>${inline(brief.roundsNl)}</p>`,
    block(REPORT_TEXT.answers, brief.answersNl),
    block(REPORT_TEXT.before, brief.beforeNl),
    criterion.challengeNl ? `<p>${attr(chain.challengeLabel)}: ${inline(criterion.challengeNl)}</p>` : "",
    block(chain.droppedLabel, criterion.droppedNl),
    block(REPORT_TEXT.loops, brief.loopsNl),
    `<p>Grondslag: ${basis.join(", ")}.</p>`,
    criterion.procedure?.limitsNl ? `<p>Beperking van de procedure: ${inline(criterion.procedure.limitsNl)}</p>` : "",
    block(REPORT_TEXT.investigate.appendix, brief.toolboxPointsNl),
    block(REPORT_TEXT.investigate.limits, brief.limitsNl),
    brief.openListedNl ? `<p>Open: ${attr(brief.openListedNl)}, zie ${link(`#${ID.open(criterion.id)}`, attr(REPORT_TEXT.openLink))}.</p>` : "",
  ].join("");
  return [
    title(`${criterion.id} ${criterion.titleNl}`, 3, 4, { id: ID.appendix(criterion.id) }),
    spacer(8),
    tags([outcomeTag(derived.shown[criterion.id]!, derived)]),
    spacer(8),
    criterionFacts(criterion),
    spacer(12),
    rich(`<p>${inline(criterion.summaryNl)}</p><p>Zekerheid: ${inline(brief.certaintyNl)}</p>${brief.coverageNl ? `<p>${attr(REPORT_TEXT.measured)}: ${inline(brief.coverageNl)}</p>` : ""}`, { spacing: "tight" }),
    ...criterion.findings.flatMap((finding) => [spacer(12), findingDetail(finding, derived, pictures)]),
    ...brief.adjustedNl.flatMap((entry) => [spacer(12), rich(`${subhead(entry.titleNl, 4)}${list(entry.linesNl.map(inline))}`, { spacing: "tight" })]),
    ...(brief.exemptNl.length > 0 ? [spacer(12), rich(block(REPORT_TEXT.exempt, brief.exemptNl), { spacing: "tight" })] : []),
    spacer(12),
    rich(html, { spacing: "tight" }),
    spacer(40),
  ].join("");
}

function appendixA(context: Context): string {
  return [rich(`<p>${attr(REPORT_TEXT.appendixIntro)}</p>`), spacer(32), ...context.evaluation.criteria.map((criterion) => appendixEntry(criterion, context))].join("");
}

/** The chapters of an appendix, each under a heading of its own. */
const parts = (chapters: Chapter[]): string => chapters.map((item) => [title(item.titleNl, 3, 3, { id: item.id }), spacer(12), item.body].join("")).join(spacer(48));

function appendixB(context: Context): string {
  const { evaluation, derived } = context;
  const { notSent } = derived.todo.investigate;
  return parts([
    ...(evaluation.site.descriptionNl ? [{ id: "over-deze-website", titleNl: "Over deze website", body: rich(paragraphs(evaluation.site.descriptionNl)) }] : []),
    { id: "onderzoeksgegevens", titleNl: "Onderzoeksgegevens", body: evaluationFacts(context) },
    { id: "status", titleNl: REPORT_TEXT.statusMeaning, body: rich(derived.meaningNl.map((paragraph) => `<p>${inline(paragraph)}</p>`).join("")) },
    ...(notSent ? [{ id: "versturen", titleNl: REPORT_TEXT.investigate.howToSend, body: rich(`<p>${attr(notSent.declarationNl)} <code>${attr(notSent.flags)}</code></p><p>${inline(notSent.originNl)}</p>`) }] : []),
    { id: "scope", titleNl: "Scope", body: scope(context) },
    { id: "basisniveau", titleNl: "Basisniveau van ondersteuning", body: baseline(context) },
    { id: "steekproef", titleNl: "Steekproef", body: sample(context) },
    { id: "gereedschap", titleNl: "Gereedschap", body: tools(context) },
    { id: "betrouwbaarheid", titleNl: "Betrouwbaarheid en beperkingen", body: reliability(context) },
    ...(derived.keyCheck ? [{ id: "sleutel", titleNl: derived.keyCheck.titleNl, body: keyCheck(context) }] : []),
    { id: "herleidbaarheid", titleNl: "Herleidbaarheid", body: traceability(context) },
  ]);
}

/** The same defects ordered in other ways: per core task and group, per element of the vendor, per component and per page. */
function appendixC(context: Context): string {
  const vendor = byVendor(context);
  return [
    ...(context.derived.defects && context.derived.weighing ? [weighingTables(context)] : []),
    ...(vendor ? [vendor] : []),
    parts([
      { id: "per-onderdeel", titleNl: "Bevindingen per onderdeel", body: byComponent(context) },
      { id: "per-pagina", titleNl: context.derived.defects ? "Gebreken per pagina" : "Bevindingen per pagina", body: byPage(context) },
    ]),
  ].join(spacer(48));
}

function traceability({ evaluation, derived }: Context): string {
  const short = (hash: string | null | undefined): Cell => (hash ? { html: `<code>${attr(hash.slice(0, 8))}</code>` } : "geen");
  const withFinish = evaluation.criteria.some((criterion) => criterion.rounds.finish !== undefined);
  return [
    rich(
      `<p>${attr(REPORT_TEXT.traceIntro)}</p>${facts([
        ["Hash van de evaluatie", longCode(derived.hash)],
        ["Commit van de toolbox", derived.toolboxCommit ? `${longCode(derived.toolboxCommit)}${derived.toolboxChanged ? " (met niet vastgelegde wijzigingen)" : ""}` : attr(REPORT_TEXT.commitUnknown)],
        ["Hash van de lockfile", longCode(evaluation.toolchain.toolbox.lockfileSha256)],
        ...derived.speechModels.map((model): [string, string] => [`Hash van het spraakmodel ${model.name}`, `<code>${attr(model.sha256)}</code>`]),
      ])}`,
    ),
    spacer(16),
    table(
      "Herleidbaarheid per criterium",
      [
        { label: "Criterium", track: "minmax(4rem, 0.8fr)" },
        { label: "Procedure", track: "minmax(7rem, 1.2fr)" },
        { label: "Dossier", track: "minmax(6rem, 1fr)" },
        { label: REPORT_TEXT.trace.judge, track: "minmax(6rem, 1fr)" },
        { label: REPORT_TEXT.trace.final, track: "minmax(6rem, 1fr)" },
        ...(withFinish ? [{ label: REPORT_TEXT.trace.finish, track: "minmax(6rem, 1fr)" }] : []),
      ],
      evaluation.criteria.map((criterion) => ({
        cells: [
          criterion.id,
          criterion.procedure ? { html: `v${attr(String(criterion.procedure.version))} <code>${attr(criterion.procedure.sha256.slice(0, 8))}</code>` } : "geen",
          short(criterion.provenance.dossierSha256),
          short(criterion.provenance.verdictSha256.a),
          short(criterion.provenance.verdictSha256.final),
          ...(withFinish ? [criterion.rounds.finish !== undefined ? short(criterion.provenance.verdictSha256.finish) : ""] : []),
        ],
      })),
    ),
  ].join("");
}

function appendixD({ derived }: Context): string {
  const data = derived.rechecks!;
  return rich(
    `<p>${attr(REPORT_TEXT.rechecks.intro)}</p>${list(data.entries.map((entry) => `<span id="${attr(entry.anchor)}"></span><strong>${inline(entry.titleNl)}</strong> (${link(`#${entry.findingId}`, attr(entry.findingId))}), ${attr(entry.criterion)}: <strong>${attr(entry.outcome)}</strong>${list(entry.linesNl.map(inline))}`))}${data.notesNl.map((note) => `<p>${inline(note)}</p>`).join("")}`,
  );
}

// ---------------------------------------------------------------- the report's own

/**
 * The content page pattern of the design system: the button that opens the table of contents
 * shows only while the section is a sheet, and the heading in the column hides while the sheet
 * has its own title bar. The section cannot do this itself yet; the pattern says so.
 */
const OWN_CSS = [
  "/* nldd-lint-disable-next-line stylesheet-no-own -- nldd-sidebar-section kan een knop nog niet alleen in de ingeklapte stand tonen */",
  "nldd-sidebar-section:not([collapsed]) #inhoud-openen { display: none; }",
  "/* nldd-lint-disable-next-line stylesheet-no-own -- nldd-sidebar-section kan een knop nog niet alleen in de ingeklapte stand tonen */",
  "nldd-sidebar-section[collapsed] #inhoud-kop { display: none; }",
  "/* nldd-lint-disable-next-line stylesheet-no-own -- nldd-rich-text breekt een lang woord zonder spatie (een hash, een adres) nog niet af, en dan wordt de pagina bij ruimere tekstafstand breder dan een smal scherm */",
  "nldd-rich-text :is(dd, dt, p, li) { overflow-wrap: anywhere; }",
].join("\n");

/**
 * Switches between the report and its appendices, follows a link into the part that is hidden,
 * and shows every part while printing.
 */
const OWN_SCRIPT = `(() => {
  const bar = document.getElementById("delen");
  const panels = [...document.querySelectorAll('[role="tabpanel"]')];
  const tabs = [...bar.querySelectorAll("nldd-tab-bar-item")];
  const show = (panelId) => {
    for (const panel of panels) panel.hidden = panel.id !== panelId;
    for (const tab of tabs) tab.current = tab.getAttribute("controls") === panelId;
  };
  bar.addEventListener("tab-change", (event) => show(event.detail.item.getAttribute("controls")));
  const panelOf = (element) => panels.find((panel) => panel.contains(element)) || null;
  const reveal = (id) => {
    const target = id && document.getElementById(id);
    if (!target) return false;
    const panel = panelOf(target);
    if (panel && panel.hidden) show(panel.id);
    return true;
  };
  document.addEventListener("click", (event) => {
    const anchor = event.composedPath().find((node) => node instanceof HTMLAnchorElement && node.hash && node.pathname === location.pathname);
    if (!anchor) return;
    const id = decodeURIComponent(anchor.hash.slice(1));
    const target = document.getElementById(id);
    const panel = target && panelOf(target);
    if (!panel || !panel.hidden) return;
    show(panel.id);
    // The browser scrolls before the part it just showed has its height; place the target once it has.
    setTimeout(() => {
      const top = target.getBoundingClientRect().top;
      if (top < -1 || top > window.innerHeight / 2) target.scrollIntoView();
    }, 50);
  }, true);
  if (location.hash) reveal(decodeURIComponent(location.hash.slice(1)));
  window.addEventListener("hashchange", () => {
    const id = decodeURIComponent(location.hash.slice(1));
    const target = id && document.getElementById(id);
    const hidden = target && panelOf(target) && panelOf(target).hidden;
    if (reveal(id) && hidden) setTimeout(() => target.scrollIntoView(), 50);
  });
  const openButton = document.getElementById("inhoud-openen");
  const section = openButton.closest("nldd-sidebar-section");
  openButton.addEventListener("click", () => section.show());
  // A popover inside the section fires a bubbling "open" too: only the section itself counts.
  section.addEventListener("open", (event) => { if (event.target === section) openButton.expanded = true; });
  section.addEventListener("close", () => { openButton.expanded = false; });
  let before = null;
  window.addEventListener("beforeprint", () => {
    before = panels.map((panel) => panel.hidden);
    for (const panel of panels) panel.hidden = false;
  });
  window.addEventListener("afterprint", () => {
    if (before) panels.forEach((panel, index) => { panel.hidden = before[index]; });
    before = null;
  });
})();`;
