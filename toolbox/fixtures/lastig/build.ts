#!/usr/bin/env node
/**
 * Generates the two sites with hard pages from the sources in src/: Vennewaard, where every hard place meets the
 * criterion, and Hollerwoude, where the same place really fails it. A source holds both versions between the
 * markers of fixtures/build.ts. The key is cases.ts; nothing of it is served.
 *
 *   node fixtures/lastig/build.ts          write the sites and the reference files
 *   node fixtures/lastig/build.ts --check  fail when the committed output differs from the sources
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveMarkers, walk, type Variant } from "../build.ts";
import type { ReferenceAudit } from "../../src/lib/compare.ts";
import { compareCriterionIds } from "../../src/lib/wcag.ts";
import { CASES, wrongCases } from "./cases.ts";

/** The directory of the references, where an evaluation looks for the key of a test site (src/lib/keycheck.ts). */
const FIXTURES = join(import.meta.dirname, "..");
const SRC = join(import.meta.dirname, "src");
const SERVED = "lastig/sites";

export const HARD_SITES = {
  clean: { dir: "vennewaard", name: "Vennewaard", host: "127.0.0.1", port: 4720 },
  defect: { dir: "hollerwoude", name: "Hollerwoude", host: "127.0.0.1", port: 4721 },
  thirdParty: { dir: "lichtbak", name: "Lichtbak", host: "localhost", port: 4722 },
} as const;
export type HardSiteKey = keyof typeof HARD_SITES;

/** The origin the generated files name for a site. */
export const hardOrigin = (key: HardSiteKey): string => `http://${HARD_SITES[key].host}:${HARD_SITES[key].port}`;

interface HardPage {
  file: string;
  path: string;
  title: string;
}

export const HARD_PAGES: HardPage[] = [
  { file: "index.html", path: "/", title: "Start" },
  { file: "routes.html", path: "/routes.html", title: "Routes" },
  { file: "kaart.html", path: "/kaart.html", title: "Kaart van het gebied" },
  { file: "reserveren.html", path: "/reserveren.html", title: "Een plek reserveren" },
  { file: "openingstijden.html", path: "/openingstijden.html", title: "Openingstijden" },
  { file: "ontwerp.html", path: "/ontwerp.html", title: "Ontwerp voor de vlonder" },
  { file: "veelgesteld.html", path: "/veelgesteld.html", title: "Veelgestelde vragen" },
  { file: "visitors.html", path: "/visitors.html", title: "Information for visitors" },
  { file: "nieuws/fietsenstalling.html", path: "/nieuws/fietsenstalling.html", title: "Meer plek voor de fiets" },
  { file: "nieuws/bosloop.html", path: "/nieuws/bosloop.html", title: "Terugblik op de bosloop" },
  { file: "zoeken.html", path: "/zoeken.html", title: "Zoeken" },
  { file: "overzicht.html", path: "/overzicht.html", title: "Overzicht van de site" },
];
const NOT_FOUND: HardPage = { file: "404.html", path: "/404.html", title: "Pagina niet gevonden" };

const MENU = HARD_PAGES.slice(1, 8);

/** The panel with choices on the page with routes; where it stands in the code is one of the cases. */
const PANEL = `<div class="zijpaneel" id="filterpaneel" role="group" aria-label="Soort route" hidden>
  <label><input type="checkbox" value="fiets"> Fietsen</label>
  <label><input type="checkbox" value="wandel"> Wandelen</label>
  <!--@bad 2.1.1-waas--><!--@good--><button type="button" id="filter-sluiten">Sluiten</button><!--@end-->
</div>`;

const QUESTIONS: [id: string, question: string, answer: string][] = [
  ["honden", "Mag mijn hond mee?", "Ja, aan de lijn. Op de speelweide en op het strand mogen honden niet komen. Aan de noordkant ligt een veld waar honden los mogen lopen."],
  ["vuur", "Mag ik een vuur maken?", "Een barbecue op poten mag op de picknickplekken. Een vuur op de grond mag niet. Is het lang droog, dan is elk vuur verboden."],
  ["varen", "Mag ik varen met een motor?", "Nee, op de plas mag u alleen varen zonder motor. Een elektrische motor voor een aangepaste boot mag wel, na overleg."],
  ["kamperen", "Kan ik blijven slapen?", "In het gebied zelf niet. Bij de boerderij aan de oostkant kunt u kamperen met een tent of een kleine caravan."],
  ["toilet", "Waar is een toilet?", "Bij de receptie en bij het zuiderstrand. Het toilet bij de receptie is ruim genoeg voor een rolstoel."],
  ["verloren", "Ik ben iets kwijt. Wat nu?", "Vraag het bij de receptie. Gevonden spullen blijven daar drie maanden liggen."],
];

const questions = (): string =>
  `<ul class="vragenlijst">${QUESTIONS.map(([id, question]) => `<li><a href="#${id}">${question}</a></li>`).join("")}</ul>
${QUESTIONS.map(([id, question, answer]) => `<div class="vraag"><h2 id="${id}">${question}</h2>\n<p>${answer}</p>\n<p><a href="/reserveren.html" aria-label="Reserveren, bij de vraag: ${question}">Reserveren</a></p>\n<p><a href="/openingstijden.html" aria-label="Openingstijden, bij de vraag: ${question}">Openingstijden</a></p></div>`).join("\n")}`;

function layout(page: HardPage, body: string, name: string): string {
  const english = page.file === "visitors.html";
  const notFound = page === NOT_FOUND;
  const notice = `<section class="melding" id="melding" aria-label="Cookies"><p>Deze site gebruikt alleen cookies die nodig zijn.</p><button type="button">Begrepen</button></section>`;
  const crumbs = page.path === "/" || notFound ? "" : `<nav class="kruimels" aria-label="Kruimelpad"><ol><li><a href="/">Start</a></li><li aria-current="page"${english ? ' lang="en"' : ""}>${page.title}</li></ol></nav>\n`;
  const main = notFound
    ? `<<!--@bad 2.4.1-tweede-springlink-->div<!--@good-->div role="main"<!--@end--> class="hoofd"><div id="<!--@bad 2.4.1-tweede-springlink-->kop-inhoud<!--@good-->skipheader<!--@end-->">\n${body}</div></div>`
    : `<div id="<!--@bad 2.4.1-springlink-->begin<!--@good-->inhoud<!--@end-->">${crumbs}<<!--@bad 2.4.1-springlink-->div<!--@good-->main<!--@end--> class="hoofd"${english ? ' lang="en"' : ""}>\n${body}</<!--@bad 2.4.1-springlink-->div<!--@good-->main<!--@end-->></div>`;
  const skips = notFound ? `<li><a href="#menuknop">Naar het menu</a></li><li><a href="#skipheader">Naar de inhoud gaan</a></li>` : `<li><a href="#inhoud">Naar de inhoud gaan</a></li>`;
  const language = page.file === "openingstijden.html" ? "<!--@bad 3.1.1-taal-van-de-pagina-->en<!--@good-->nl<!--@end-->" : "nl";
  return `<!doctype html>
<html lang="${language}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${page.title} | Recreatieschap ${name}</title>
<link rel="stylesheet" href="/stijl.css">
<link rel="icon" href="data:,">
<link rel="alternate" type="application/rss+xml" title="Nieuws" href="/nieuws.xml">
</head>
<body${page.file === "veelgesteld.html" ? ' class="plakkop"' : ""}>
<!--@bad 2.4.3-melding--><!--@good-->${notice}<!--@end-->
<ul class="springen">${skips}</ul>
<header class="kop">
  <a class="merk" href="/">Recreatieschap ${name}</a>
  <nav aria-label="Hoofdmenu">
    <button type="button" class="menuknop" id="menuknop" <!--@bad 4.1.2-uitklapmenu--><!--@good-->aria-haspopup="true" aria-expanded="false" <!--@end-->aria-controls="menu">Op pad</button>
    <ul class="menu" id="menu" hidden>
      ${MENU.map((item) => `<li><a href="${item.path}"${item.path === page.path ? ' aria-current="page"' : ""}${item.file === "visitors.html" ? ' lang="en" hreflang="en"' : ""}>${item.title}</a></li>`).join("\n      ")}
    </ul>
  </nav>
</header>
${main}
<footer class="voet">
  <ul>
    <li><a href="/overzicht.html">Overzicht van de site</a></li>
    <li><a href="/zoeken.html">Zoeken</a></li>
    <li><a href="/nieuws.xml">Nieuws als feed (RSS)</a></li>
  </ul>
  <p>Vragen? Bel de receptie: <a href="tel:0000123456">0000 123 456</a>.</p>
</footer>
<!--@bad 2.4.3-melding-->${notice}<!--@good--><!--@end-->
<script src="/site.js"></script>
</body>
</html>
`;
}

/** The screen where the editors log in: only the sitemap names it, as with the content management systems that do so. */
const editors = (name: string): string => `<!doctype html>
<html lang="nl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Redactie van ${name}</title></head>
<body><main><h1>Redactie</h1><form method="post" action="/cms/"><p><label for="gebruiker">Gebruikersnaam</label> <input id="gebruiker" name="gebruiker" autocomplete="username"></p><p><label for="wachtwoord">Wachtwoord</label> <input id="wachtwoord" name="wachtwoord" type="password" autocomplete="current-password"></p><button>Inloggen</button></form></main></body></html>
`;

const feed = (name: string, origin: string): string => `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>Nieuws van recreatieschap ${name}</title><link>${origin}/</link><description>Nieuws uit het gebied</description><language>nl</language><item><title>Meer plek voor de fiets</title><link>${origin}/nieuws/fietsenstalling.html</link></item><item><title>Terugblik op de bosloop</title><link>${origin}/nieuws/bosloop.html</link></item></channel></rss>
`;

const read = (...parts: string[]): string => readFileSync(join(SRC, ...parts), "utf8");

function buildSite(variant: Variant, used: Set<string>): Map<string, string | Buffer> {
  const { name } = HARD_SITES[variant];
  const origin = hardOrigin(variant);
  const files = new Map<string, string | Buffer>();
  // Twice: what a marker holds can bring markers of its own, such as the panel with choices.
  const make = (text: string, from: string): string =>
    resolveMarkers(resolveMarkers(text, variant, from, used).replaceAll("{{filterpaneel}}", PANEL).replaceAll("{{vragen}}", questions).replaceAll("{{naam}}", name).replaceAll("{{derde}}", hardOrigin("thirdParty")), variant, from, used);
  for (const page of HARD_PAGES) files.set(page.file, make(layout(page, read("pages", page.file), name), page.file));
  files.set(NOT_FOUND.file, make(layout(NOT_FOUND, read("pages", "niet-gevonden.html"), name), NOT_FOUND.file));
  for (const file of ["stijl.css", "site.js"]) files.set(file, make(read(file), file));
  // Only the pictures this variant shows: a picture nobody links to would tell what the other one has.
  const shown = [...files.values()].join("\n");
  for (const picture of readdirSync(join(SRC, "beeld"))) if (shown.includes(`/beeld/${picture}`)) files.set(`beeld/${picture}`, readFileSync(join(SRC, "beeld", picture)));
  files.set("bestanden/vlonder.png", readFileSync(join(SRC, "beeld", "vlonder.png")));
  files.set("bestanden/tekeningen.zip", readFileSync(join(SRC, "bestanden", "tekeningen.zip")));
  used.add("1.1.1-jaarverslag");
  files.set("bestanden/jaarverslag.pdf", readFileSync(join(SRC, "bestanden", variant === "defect" ? "jaarverslag.a.pdf" : "jaarverslag.b.pdf")));
  files.set("nieuws.xml", feed(name, origin));
  files.set("cms/index.html", editors(name));
  files.set("sitemap.xml", `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${[...HARD_PAGES.map((page) => page.path), "/cms/"].map((path) => `  <url><loc>${origin}${path}</loc></url>`).join("\n")}\n</urlset>\n`);
  files.set("robots.txt", `User-agent: *\nAllow: /\nSitemap: ${origin}/sitemap.xml\n`);
  return files;
}

/** The key of one site in the form an evaluation is laid against (src/lib/keycheck.ts). */
export function hardReference(variant: Variant): ReferenceAudit {
  const wrong = variant === "defect" ? wrongCases() : [];
  return {
    kind: "answer-key",
    wcagVersion: "2.2",
    sampleNote: `De testsite ${HARD_SITES[variant].name} heeft ${HARD_PAGES.length} pagina's en een foutpagina.`,
    outcomeNote:
      variant === "defect"
        ? `De sleutel bevat ${wrong.length} ingebouwde gebreken. Wat de sleutel niet noemt, is niet met opzet fout gemaakt.`
        : `Op deze site staan ${CASES.length} plekken die op een gebrek lijken en aan de norm voldoen. Geen enkel criterium hoort te worden afgekeurd.`,
    failed: [...new Set(wrong.map((entry) => entry.criterion))].sort(compareCriterionIds),
    failedOnlyInDocuments: [],
    problemCount: wrong.length,
    findings: wrong.map(({ id, criterion, pages, wrong: { selector, wrongNl, stateNl, alsoCriteria, document } }) => ({
      id,
      criterion,
      page: document ?? (pages[0] === "*" ? "alle" : pages.join(", ")),
      descriptionNl: wrongNl,
      where: selector,
      state: stateNl ?? "Direct na het laden.",
      medium: document ? ("document" as const) : ("web" as const),
      ...(alsoCriteria ? { alsoCriteria } : {}),
    })),
  };
}

/** Everything the build produces, as a map from path below fixtures/ to content. */
export function buildHard(): Map<string, string | Buffer> {
  const output = new Map<string, string | Buffer>();
  const used = new Set<string>();
  for (const variant of ["clean", "defect"] as const) for (const [path, content] of buildSite(variant, used)) output.set(`${SERVED}/${HARD_SITES[variant].dir}/${path}`, content);
  for (const path of walk(join(SRC, "derde"))) output.set(`${SERVED}/${HARD_SITES.thirdParty.dir}/${relative(join(SRC, "derde"), path)}`, readFileSync(path));
  const planted = new Set(wrongCases().map((entry) => entry.id));
  const problems = [...[...used].filter((id) => !planted.has(id)).map((id) => `switch "${id}" has no wrong counterpart in cases.ts`), ...[...planted].filter((id) => !used.has(id)).map((id) => `case ${id} has no switch in the sources`)];
  if (problems.length > 0) throw new Error(`the key and the sources disagree:\n${problems.join("\n")}`);
  for (const variant of ["clean", "defect"] as const) output.set(`reference-${HARD_SITES[variant].dir}.json`, `${JSON.stringify(hardReference(variant), null, 2)}\n`);
  return output;
}

/** Paths whose committed content differs from what the sources produce now. */
export function staleHard(): string[] {
  const output = buildHard();
  const stale = [...output].filter(([path, content]) => !existsSync(join(FIXTURES, path)) || !readFileSync(join(FIXTURES, path)).equals(Buffer.from(content as string))).map(([path]) => path);
  const extra = existsSync(join(FIXTURES, SERVED)) ? walk(join(FIXTURES, SERVED)).map((path) => relative(FIXTURES, path)).filter((path) => !output.has(path)) : [];
  return [...stale, ...extra.map((path) => `${path} (not produced by the build)`)];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes("--check")) {
    const stale = staleHard();
    process.stdout.write(stale.length === 0 ? "OK: the generated sites match the sources\n" : `${stale.map((path) => `- ${path}\n`).join("")}${stale.length} files differ; run node fixtures/lastig/build.ts\n`);
    process.exitCode = stale.length === 0 ? 0 : 1;
  } else {
    const output = buildHard();
    rmSync(join(FIXTURES, SERVED), { recursive: true, force: true });
    for (const [path, content] of output) {
      mkdirSync(dirname(join(FIXTURES, path)), { recursive: true });
      writeFileSync(join(FIXTURES, path), content);
    }
    process.stdout.write(`${output.size} files written, ${CASES.length} cases, ${wrongCases().length} with a wrong counterpart\n`);
  }
}
