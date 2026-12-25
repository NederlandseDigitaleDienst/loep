import { OUTCOME_LABEL, type Evaluation } from "./evaluation.ts";
import { siteAddressOf } from "./origins.ts";
import { REPORT_TEXT } from "./report-markdown.ts";
import { compares, compareWithPrevious, isOpen, methodReasonsNl, plural, type Change, type Publication, type Round, type RoundComparison } from "./rounds.ts";

/** The pages `publish` makes around the reports of a site: its index with the progress over the rounds, and the bar on each report. */

/** What the index of a site says about the site itself. */
export type SiteOf = { site: Pick<Evaluation["site"], "name" | "baseUrl"> };

const CHANGE_NL: Record<Change, string> = {
  fresh: "Nieuw: voldeed toen, nu niet",
  remained: "Voldoet nog steeds niet",
  solved: "Opgelost: voldeed toen niet, nu wel",
  judged: "Was open, heeft nu een oordeel",
  reopened: "Had een oordeel, is nu open",
  stillOpen: "Nog steeds open",
};

const escape = (text: string): string => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const dateNl = (iso: string): string => new Date(iso).toLocaleDateString("nl-NL", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Amsterdam" });

const shortDateNl = (iso: string): string => new Date(iso).toLocaleDateString("nl-NL", { day: "numeric", month: "short", year: "numeric", timeZone: "Europe/Amsterdam" });

const statusNl = (status: string): string => (status === "geen" ? "geen status" : `status ${escape(status)}`);

/** The place in the index where a round is compared with the one before it. */
const changesId = (dir: string): string => `verschil-${dir}`;

const BAR_START = "<!-- loep:rondes, buiten het rapport -->";
const BAR_END = "<!-- /loep:rondes -->";

/**
 * Put the bar with the other rounds around a published report: a block before the report, which the
 * next publication takes out and makes again. The report itself stays as it was. A page without a
 * body is not one loep published, and is left alone.
 */
export function withRoundBar(html: string, dir: string, rounds: Round[], site: SiteOf): string {
  const start = html.indexOf(BAR_START);
  const end = html.indexOf(BAR_END);
  const report = start >= 0 && end > start ? html.slice(0, start) + html.slice(end + BAR_END.length) : html;
  const body = /<body\b[^>]*>/.exec(report);
  if (!body) return html;
  const at = rounds.findIndex((round) => round.dir === dir);
  const round = rounds[at]!;
  const [next, previous] = [rounds[at - 1], rounds[at + 1]];
  const links = [
    `<a href="../">Alle rondes van ${escape(site.site.name)}</a>`,
    ...(previous ? [`<a href="../${previous.dir}/" rel="prev">Vorige ronde: ${dateNl(previous.publication.evaluatedAt)}</a>`] : []),
    ...(next ? [`<a href="../${next.dir}/" rel="next">Volgende ronde: ${dateNl(next.publication.evaluatedAt)}</a>`] : []),
    ...(compareWithPrevious(round, rounds) ? [`<a href="../#${changesId(dir)}">Wat er veranderde</a>`] : []),
  ];
  const bar = `${BAR_START}<nav class="loep-rondes" aria-label="Rondes"><style>
.loep-rondes { box-sizing: border-box; padding: .5rem 1rem; font: 1rem/1.5 system-ui, sans-serif; color: #1a1a1a; background: #fff; border-bottom: 1px solid #767676; }
.loep-rondes p, .loep-rondes ul { margin: 0; padding: 0; }
.loep-rondes ul { display: flex; flex-wrap: wrap; gap: .25rem 1.5rem; list-style: none; }
.loep-rondes a { display: inline-block; min-height: 1.5rem; color: #154273; }
@media (prefers-color-scheme: dark) { .loep-rondes { color: #eee; background: #161616; } .loep-rondes a { color: #9cc3ef; } }
@media print { .loep-rondes { display: none; } }
</style><p>Ronde ${rounds.length - at} van ${rounds.length}, onderzocht op ${dateNl(round.publication.evaluatedAt)}</p><ul role="list">${links.map((link) => `<li>${link}</li>`).join("")}</ul></nav>${BAR_END}`;
  const insert = body.index + body[0].length;
  return report.slice(0, insert) + bar + report.slice(insert);
}

type Version = "2.1" | "2.2";
const VERSIONS: Version[] = ["2.2", "2.1"];

const failing = (publication: Publication, version: Version, level: string): number => publication.criteria.filter((criterion) => criterion.outcome === "failed" && criterion.level === level && criterion.versions.includes(version)).length;
const open = (publication: Publication, version: Version): number => publication.criteria.filter((criterion) => isOpen(criterion.outcome) && criterion.versions.includes(version)).length;

type Compared = Round & { publication: Publication };

/** One picture of the chart: a bar per round, the parts from the bottom up. Without a value there is no bar. */
interface Panel {
  titleNl: string;
  bars: ({ value: number; className: string }[] | null)[];
  labels: string[];
  /** Under the date of each round. */
  under: string[];
}

const BAR = { width: 40, column: 132, height: 120, top: 44, left: 8 };

/** A panel as SVG: a number over every bar, the date and the status under it, and a dashed line before a round that was done another way. */
function panelSvg(panel: Panel, rounds: Compared[], broken: boolean[]): string {
  const totals = panel.bars.map((parts) => (parts ?? []).reduce((sum, part) => sum + part.value, 0));
  const scale = BAR.height / Math.max(1, ...totals);
  const base = BAR.top + BAR.height;
  const width = BAR.left * 2 + BAR.column * rounds.length;
  const columns = rounds.map((round, at) => {
    const x = BAR.left + at * BAR.column;
    const middle = x + BAR.column / 2;
    let y = base;
    const parts = (panel.bars[at] ?? []).filter((part) => part.value > 0).map((part) => {
      const height = part.value * scale;
      y -= height;
      return `<rect class="${part.className}" x="${middle - BAR.width / 2}" y="${y.toFixed(1)}" width="${BAR.width}" height="${Math.max(1, height - 2).toFixed(1)}" rx="2"/>`;
    });
    return [
      ...(broken[at] ? [`<line class="break" x1="${x}" x2="${x}" y1="22" y2="${base + 40}"/><text class="note" x="${x + 6}" y="18">anders gemeten</text>`] : []),
      ...parts,
      `<text class="value" x="${middle}" y="${(y - 6).toFixed(1)}">${panel.labels[at]}</text>`,
      `<text x="${middle}" y="${base + 18}">${shortDateNl(round.publication.evaluatedAt)}</text>`,
      `<text x="${middle}" y="${base + 36}">${panel.under[at]}</text>`,
    ].join("");
  });
  return `<figure><figcaption>${panel.titleNl}</figcaption><div class="scroll" role="region" aria-label="Grafiek: ${panel.titleNl}" tabindex="0"><svg role="img" aria-label="${panel.titleNl}: ${rounds.map((round, at) => `${dateNl(round.publication.evaluatedAt)} ${panel.labels[at]}${broken[at] ? " (anders gemeten dan de ronde ervoor)" : ""}`).join("; ")}." width="${width}" height="${base + 44}" viewBox="0 0 ${width} ${base + 44}"><line class="axis" x1="${BAR.left}" x2="${width - BAR.left}" y1="${base}" y2="${base}"/>${columns.join("")}</svg></div></figure>`;
}

/** The progress over the rounds: a picture per count, from the table under it. Oldest first, as time runs. */
function progress(rounds: Compared[], comparisons: Map<string, RoundComparison>): string {
  const inTime = [...rounds].reverse();
  const broken = inTime.map((round, at) => at > 0 && methodReasonsNl(round.publication, inTime[at - 1]!.publication).length > 0);
  const panels: Panel[] = [
    ...VERSIONS.map((version): Panel => ({
      titleNl: `Criteria van WCAG ${version} die niet voldoen`,
      bars: inTime.map(({ publication }) => [{ value: failing(publication, version, "A"), className: "a" }, { value: failing(publication, version, "AA"), className: "aa" }]),
      labels: inTime.map(({ publication }) => `${failing(publication, version, "A")} A, ${failing(publication, version, "AA")} AA`),
      under: inTime.map(({ publication }) => statusNl(publication.status[version])),
    })),
    { titleNl: "Gebreken", bars: inTime.map(({ publication }) => (publication.defects === null ? null : [{ value: publication.defects, className: "a" }])), labels: inTime.map(({ publication }) => (publication.defects === null ? "niet geteld" : String(publication.defects))), under: inTime.map(() => "") },
  ];
  const rows = rounds.map((round) => {
    const { publication } = round;
    const comparison = comparisons.get(round.dir);
    const method = !comparison ? "Geen ronde om mee te vergelijken" : comparison.reasonsNl.length === 0 ? `Op dezelfde manier gemeten als op ${dateNl(comparison.previous.publication.evaluatedAt)}` : `<strong>Anders gemeten dan op ${dateNl(comparison.previous.publication.evaluatedAt)}.</strong> ${comparison.reasonsNl.map(escape).join(" ")}`;
    return `<tr><th scope="row">${dateNl(publication.evaluatedAt)}</th>${VERSIONS.map((version) => `<td class="count">${failing(publication, version, "A")} A, ${failing(publication, version, "AA")} AA<br>${open(publication, version)} open<br>${statusNl(publication.status[version])}</td>`).join("")}<td>${publication.defects ?? "niet geteld"}</td><td>${method}</td></tr>`;
  });
  return `<h2 id="voortgang">Voortgang</h2>
<p>De grafieken tonen per ronde hoeveel criteria niet voldoen en hoeveel gebreken er zijn, de oudste ronde links. Een lager getal is niet vanzelf vooruitgang: staat er een streepjeslijn met "anders gemeten" voor een ronde, dan kan het verschil ook uit het onderzoek komen. De tabel zegt waarom.</p>
<p class="legend"><span class="key a"></span> niveau A <span class="key aa"></span> niveau AA</p>
${panels.map((panel) => panelSvg(panel, inTime, broken)).join("\n")}
<div class="scroll" role="region" aria-label="Voortgang per ronde" tabindex="0">
<table>
<thead><tr><th scope="col">Onderzocht op</th>${VERSIONS.map((version) => `<th scope="col">WCAG ${version}: voldoet niet</th>`).join("")}<th scope="col">Gebreken</th><th scope="col">Vergeleken met een eerdere ronde</th></tr></thead>
<tbody>
${rows.join("\n")}
</tbody>
</table>
</div>`;
}

/** What changed per criterion since the round before; every criterion links to its row in the report of the newer round. */
function changes(comparison: RoundComparison): string {
  const { current, previous } = comparison;
  const groups = comparison.changes.map(({ change, criteria }) => {
    const items = criteria.map((criterion) => {
      const between = change === "judged" ? `: ${OUTCOME_LABEL[criterion.outcome].toLowerCase()}` : change === "reopened" ? `: was ${OUTCOME_LABEL[criterion.before].toLowerCase()}` : "";
      return `<li><a href="${current.dir}/#sc-${escape(criterion.id)}">${escape(criterion.id)} ${escape(criterion.titleNl)}</a> (${escape(criterion.level)})${between}</li>`;
    });
    return `<h4>${CHANGE_NL[change]} (${criteria.length})</h4>\n<ul>${items.join("")}</ul>`;
  });
  return `<h3 id="${changesId(current.dir)}">${dateNl(current.publication.evaluatedAt)}, vergeleken met ${dateNl(previous.publication.evaluatedAt)}</h3>
${comparison.reasonsNl.length > 0 ? `<div class="caution"><p><strong>Deze rondes zijn niet op dezelfde manier gemeten.</strong> Een verschil hieronder kan ook daaruit komen, en niet uit de site.</p><ul>${comparison.reasonsNl.map((reason) => `<li>${escape(reason)}</li>`).join("")}</ul></div>\n` : ""}${groups.join("\n")}
<p>${plural(comparison.unchanged, "criterium voldeed of was niet van toepassing, en dat is zo gebleven", "criteria voldeden of waren niet van toepassing, en dat is zo gebleven")}.</p>`;
}

/** The index of a site: the rounds, the newest first, their progress and what changed. A plain page that needs nothing from elsewhere and runs no script. */
export function siteIndex(evaluation: SiteOf, rounds: Round[]): string {
  const name = escape(evaluation.site.name);
  const rows = rounds.map(({ dir, publication }) => {
    const links = [`<a href="${dir}/">Rapport</a>`, ...(publication.files.includes("rapport.pdf") ? [`<a href="${dir}/rapport.pdf">pdf</a>`] : []), ...(publication.files.includes("rapport-kort.pdf") ? [`<a href="${dir}/rapport-kort.pdf">korte pdf</a>`] : [])];
    const signedNl = publication.signed && publication.signedAt ? `Afgetekend door ${escape(publication.signedBy ?? "")} op ${dateNl(publication.signedAt)}` : REPORT_TEXT.concept;
    return `<tr><th scope="row">${dateNl(publication.evaluatedAt)}</th><td>WCAG 2.1: ${statusNl(publication.status["2.1"])}<br>WCAG 2.2: ${statusNl(publication.status["2.2"])}</td><td>${signedNl}</td><td><code>${escape(publication.evaluationSha256.slice(0, 12))}</code></td><td>${links.join(" · ")}</td></tr>`;
  });
  const comparedRounds = rounds.filter((round): round is Compared => compares(round.publication));
  const without = rounds.length - comparedRounds.length;
  const comparisons = new Map(comparedRounds.flatMap((round) => { const comparison = compareWithPrevious(round, rounds); return comparison ? [[round.dir, comparison] as const] : []; }));
  const withoutNl = rounds.length > 1 && without > 0 ? `<p>${plural(without, "ronde is", "rondes zijn")} gepubliceerd met een oudere versie van loep, die de oordelen per criterium niet meegaf. ${without === 1 ? "Die staat" : "Die staan"} wel in de lijst, maar niet in een vergelijking.</p>` : "";
  return `<!doctype html>
<html lang="nl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Toegankelijkheidsrapporten van ${name}</title>
<style>
:root { color-scheme: light dark; --text: #1a1a1a; --muted: #555; --line: #ccc; --link: #154273; --page: #fff; --a: #154273; --aa: #5b8fc7; --caution: #fff4d6; }
@media (prefers-color-scheme: dark) { :root { --text: #eee; --muted: #bbb; --line: #555; --link: #9cc3ef; --page: #161616; --a: #9cc3ef; --aa: #4f7fb5; --caution: #3a2f10; } }
body { margin: 0; padding: 1.5rem 1rem; font: 1rem/1.5 system-ui, sans-serif; color: var(--text); background: var(--page); }
main { max-width: 60rem; margin: 0 auto; }
h1, h2, h3, h4, p, li { overflow-wrap: anywhere; hyphens: auto; }
h2 { margin-top: 2.5rem; }
h3 { margin-top: 2rem; }
h4 { margin-bottom: .25rem; }
h4 + ul { margin-top: 0; }
a { color: var(--link); }
p { color: var(--muted); }
.scroll { overflow-x: auto; }
table { border-collapse: collapse; width: 100%; }
th, td { text-align: left; vertical-align: top; padding: .5rem .75rem .5rem 0; border-bottom: 1px solid var(--line); }
thead th { font-weight: 600; }
.count { white-space: nowrap; }
figure { margin: 1.5rem 0; }
figcaption { font-weight: 600; }
svg { display: block; }
svg text { fill: var(--text); font: .875rem system-ui, sans-serif; text-anchor: middle; }
svg .value { font-weight: 600; }
svg .note { text-anchor: start; }
svg .axis { stroke: var(--muted); }
svg .break { stroke: var(--text); stroke-dasharray: 4 4; }
svg .a { fill: var(--a); }
svg .aa { fill: var(--aa); }
.legend .key { display: inline-block; width: .875rem; height: .875rem; margin-left: .75rem; border-radius: 2px; }
.legend .key:first-child { margin-left: 0; }
.legend .a { background: var(--a); }
.legend .aa { background: var(--aa); }
.caution { padding: .5rem 1rem; background: var(--caution); border-left: 4px solid var(--text); }
.caution p { color: inherit; margin: .25rem 0; }
@media (forced-colors: active) { svg .a, svg .aa { fill: CanvasText; } svg .aa { fill-opacity: .5; } svg text { fill: CanvasText; } .legend .key { forced-color-adjust: none; background: CanvasText; } .legend .aa { opacity: .5; } }
</style>
</head>
<body>
<main>
<h1>Toegankelijkheidsrapporten van ${name}</h1>
<p>Onderzoek van <a href="${escape(siteAddressOf(evaluation.site))}">${escape(siteAddressOf(evaluation.site))}</a> volgens WCAG 2.2 en 2.1, niveau A en AA. Het nieuwste onderzoek staat bovenaan.</p>
<div class="scroll" role="region" aria-label="Onderzoeken" tabindex="0">
<table id="rondes">
<thead><tr><th scope="col">Onderzocht op</th><th scope="col">Uitkomst</th><th scope="col">Aftekening</th><th scope="col">Kenmerk</th><th scope="col">Bestanden</th></tr></thead>
<tbody>
${rows.join("\n")}
</tbody>
</table>
</div>
${[withoutNl, ...(comparedRounds.length > 1 ? [progress(comparedRounds, comparisons)] : []), ...(comparisons.size > 0 ? [`<h2 id="verschil">Wat er veranderde</h2>\n<p>Per criterium, en niet per bevinding: een bevinding is in elk onderzoek opnieuw beschreven, een criterium is steeds hetzelfde.</p>\n${[...comparisons.values()].map(changes).join("\n")}`] : [])].filter(Boolean).join("\n")}
</main>
</body>
</html>
`;
}
