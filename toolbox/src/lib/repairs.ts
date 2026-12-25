/**
 * Repairs for a whole evaluation: which defects can be tried, what an agent is asked about them, which repairs go
 * together, and the overview for the owner of the site or its supplier. Everything here is text in and text out; the
 * measuring and the agents are in src/commands/repairs.ts.
 */
import { pageIndex, pagesOf } from "./defects.ts";
import type { Evaluation, ReportFinding } from "./evaluation.ts";
import { applyChange, CHANGE_SCHEMA, changeProblems, covers, type Change, type Edit } from "./change.ts";
import { code, NO_REQUIREMENT_NL, UNTOLD_CONTRAST_NL, type TrialComparison, type TrialLine } from "./trial.ts";
import { markdownLine, NOT_OPENED_NL, type Judgement, type Made } from "./judgement.ts";
import { WORK_DIR } from "./workdir.ts";

/** One defect of the evaluation, as the agents get it. */
export interface RepairCase {
  id: string;
  titleNl: string;
  criteria: string[];
  owner: string;
  /** Every page the evaluation names for it. */
  pages: string[];
  /** The evaluation says it is on more pages than it names. */
  morePages: boolean;
  /** The pages it is looked at and tried on. */
  urls: string[];
  /** What is wrong, where and for whom, without how to repair it. */
  findingNl: string;
  /** What the evaluation advises. Only for whoever writes the repair. */
  adviceNl: string;
  /** The documents it is in as well; a change in a page does not repair those. */
  documents: string[];
  /** Why no change in what the site sends can be tried for it, or null. */
  unfitNl: string | null;
}

/** A defect on every page is tried on a few of them; all good repairs together are measured on every page. */
export const PAGES_PER_CASE = 3;
/** How many defects one agent gets at once. */
export const CASES_PER_AGENT = 6;

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

const isDocument = (label: string): boolean => /^D\d+$/.test(label);

/** The defects of an evaluation as it merged them: findings with the same cause are one defect there. */
export function casesOf(evaluation: Evaluation): RepairCase[] {
  if (evaluation.defects === undefined) throw new Error("deze evaluatie voegt bevindingen nog niet samen tot gebreken; draai evaluate opnieuw");
  const findings = new Map(evaluation.criteria.flatMap((criterion) => criterion.findings).map((finding) => [finding.id, finding]));
  const index = pageIndex(evaluation);
  const urlOf = new Map(index.labels.map((label, position) => [label, evaluation.sample.items[position]!.url]));
  const addressed = (text: string): string => oneLine(text).replace(/\bP\d+\b/g, (label) => urlOf.get(label) ?? label);
  return evaluation.defects.map((defect) => {
    const own = defect.findingIds.map((id) => findings.get(id)!);
    const labels = own.flatMap((finding) => finding.locations.map((location) => location.page));
    // The places the judge pointed at first, then the pages the finding only names.
    const pages = [...new Set([...labels, ...own.flatMap((finding) => pagesOf(finding, index))].flatMap((label) => urlOf.get(label) ?? []))];
    const describe = (finding: ReportFinding): string[] => [
      `### ${addressed(finding.titleNl)}`,
      "",
      `Criterium: ${finding.criterion}`,
      "",
      addressed(finding.observedNl),
      "",
      `Gevolg: ${addressed(finding.impactNl)}`,
      "",
      ...finding.locations.map((location) => `- ${urlOf.get(location.page) ?? location.page}: ${addressed(location.where)}${location.text ? `, bij "${oneLine(location.text)}"` : ""}`),
      "",
    ];
    return {
      id: defect.id,
      titleNl: addressed(defect.titleNl),
      criteria: [defect.mainCriterion, ...defect.alsoCriteria],
      owner: defect.owner,
      pages,
      morePages: defect.morePages,
      urls: pages.slice(0, PAGES_PER_CASE),
      findingNl: own.flatMap(describe).join("\n").trim(),
      adviceNl: own.map((finding) => `- ${finding.criterion}: ${addressed(finding.fixNl)}`).join("\n"),
      documents: [...new Set(own.flatMap((finding) => finding.locations.filter((location) => isDocument(location.page)).map((location) => addressed(location.where))))],
      unfitNl: labels.length > 0 && labels.every(isDocument) ? "Het gebrek zit in een document. loep kan alleen uitproberen wat een webpagina stuurt." : pages.length === 0 ? "Het onderzoek noemt er geen pagina uit de steekproef bij, dus loep kan het nergens uitproberen." : null,
    };
  });
}

/** The cases in groups for one agent each. Cases on the same pages go together: they can have the same cause. */
export function batches(cases: readonly RepairCase[], size = CASES_PER_AGENT): RepairCase[][] {
  const everywhere = (entry: RepairCase): number => (entry.pages.length > PAGES_PER_CASE ? 0 : 1);
  const sorted = [...cases].sort((a, b) => everywhere(a) - everywhere(b) || a.urls[0]!.localeCompare(b.urls[0]!) || a.id.localeCompare(b.id));
  return Array.from({ length: Math.ceil(sorted.length / size) }, (_entry, at) => sorted.slice(at * size, (at + 1) * size));
}

// ---------------------------------------------------------------- is the defect there

const HOLDS_NL = ["ja", "nee", "kan niet bepalen"] as const;

export interface Confirmation {
  id: string;
  klopt: (typeof HOLDS_NL)[number];
  waaromNl: string;
  waarneming: string[];
}

const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
const entriesOf = (input: unknown, key: string): Record<string, unknown>[] | null => {
  const value = input !== null && typeof input === "object" ? (input as Record<string, unknown>)[key] : undefined;
  return Array.isArray(value) && value.every((entry) => entry !== null && typeof entry === "object") ? (value as Record<string, unknown>[]) : null;
};

export function confirmationProblems(input: unknown, cases: readonly RepairCase[], madeOn: (entry: RepairCase) => Made): string[] {
  const answers = entriesOf(input, "bevindingen");
  if (answers === null) return ["het antwoord is geen object met een lijst bevindingen"];
  const problems = answers.filter((answer) => !cases.some((entry) => entry.id === answer.id)).map((answer) => `${String(answer.id)} staat niet in de opdracht`);
  for (const entry of cases) {
    const own = answers.filter((answer) => answer.id === entry.id);
    if (own.length !== 1) {
      problems.push(`${entry.id} staat er ${own.length} keer in, en moet er één keer staan`);
      continue;
    }
    const [answer] = own as [Partial<Confirmation>];
    if (!(HOLDS_NL as readonly unknown[]).includes(answer.klopt)) problems.push(`${entry.id}.klopt moet zijn: ${HOLDS_NL.join(", ")}`);
    if (!isText(answer.waaromNl)) problems.push(`${entry.id}.waaromNl zegt niet wat je zag`);
    if (answer.klopt === "kan niet bepalen") continue;
    const made = madeOn(entry);
    const ids: unknown[] = Array.isArray(answer.waarneming) ? answer.waarneming : [];
    for (const id of ids) if (!made.has(String(id))) problems.push(`${entry.id}.waarneming: ${String(id)} is geen geslaagde waarneming op de site`);
    if (!ids.some((id) => made.get(String(id))?.onPage)) problems.push(`${entry.id}.waarneming noemt geen waarneming op een pagina van deze bevinding`);
  }
  return problems;
}

const sessionNl = (cli: string, run: string, neverOpen: readonly string[]): string[] => [
  "```",
  `node ${cli} session start --run ${run} --model "<naam en versie van je model>"`,
  "```",
  "",
  `Daarna werk je met \`node ${cli} session <opdracht> --run ${run}\`. \`node ${cli} session --help\` toont de opdrachten. Werk alleen op deze site.${neverOpen.length > 0 ? ` Open nooit, op geen enkele manier: ${neverOpen.join(", ")}.` : ""} Stop de sessie als je klaar bent met \`session stop\`.`,
  "",
];

const caseNl = (entry: RepairCase): string[] => [`## ${entry.id}`, "", "Pagina's:", "", ...entry.urls.map((url) => `- ${url}`), "", entry.findingNl, ""];

export function confirmTask(options: { dir: string; run: string; cli: string; cases: readonly RepairCase[]; neverOpen?: readonly string[] | undefined }): string {
  const { dir, run, cli, cases, neverOpen = [] } = options;
  return [
    "# Klopt deze bevinding?",
    "",
    `Een onderzoek naar toegankelijkheid noemt ${cases.length === 1 ? "het gebrek" : `de ${cases.length} gebreken`} hieronder. Niet elke bevinding klopt: soms zag de onderzoeker iets over het hoofd, soms is de site veranderd. Ga per bevinding op de pagina zelf na of het gebrek er is.`,
    "",
    ...sessionNl(cli, `${dir}/${run}`, neverOpen),
    "Per bevinding:",
    "",
    "1. Doe wat de bezoeker doet die er last van heeft: met het toetsenbord, met de schermlezer (`speak`), op een smal scherm, of door iets in te vullen.",
    "2. Zoek ook naar wat de bevinding zou weerleggen: een naam die ergens anders vandaan komt, een tweede manier om hetzelfde te doen, een uitleg die elders op de pagina staat.",
    "3. Is het gebrek er, ook al is het maar voor een deel, antwoord dan `ja`. Is het er niet, of heeft geen bezoeker er last van, antwoord dan `nee`. Kun je het met deze middelen niet nagaan, antwoord dan `kan niet bepalen`.",
    "",
    `Lees in \`${dir}\` alleen deze opdracht en de afbeeldingen van je eigen sessie, en open geen andere mappen van dit onderzoek.`,
    "",
    `Schrijf \`${dir}/${WORK_DIR}/antwoord.json\`, met elke bevinding precies één keer:`,
    "",
    "```json",
    '{ "bevindingen": [{ "id": "…", "klopt": "ja, nee of kan niet bepalen", "waaromNl": "een of twee zinnen met wat je zag", "waarneming": ["main-0003"] }] }',
    "```",
    "",
    "Een waarneming is het `id` dat een sessie-opdracht teruggeeft. Noem er minstens één op een pagina van de bevinding.",
    "",
    ...cases.flatMap(caseNl),
  ].join("\n");
}

// ---------------------------------------------------------------- repairs

export interface Repair {
  naam: string;
  /** The defects this one change is for. */
  voor: string[];
  titleNl: string;
  edits: Edit[];
  /** What only a person can say, such as whether a text for an image is right. */
  nagaanNl: string[];
}

export interface RepairAnswer {
  oplossingen: Repair[];
  geenOplossing: { voor: string[]; waaromNl: string }[];
}

/** What the site sent, by address. */
export type Texts = ReadonlyMap<string, string>;

export const changeOf = (repair: Pick<Repair, "titleNl" | "edits">): Change => ({ schema: CHANGE_SCHEMA, titleNl: repair.titleNl, edits: repair.edits });

/** The edits that would not be made in what the site sent, each with why. */
export function editsThatMiss(change: Change, texts: Texts): { edit: number; whyNl: string }[] {
  const attempts = [...texts].flatMap(([url, text]) => applyChange(change, url, text).attempts);
  return change.edits.flatMap((edit, position) => {
    const own = attempts.filter((attempt) => attempt.edit === position);
    if (own.length === 0) return [{ edit: position, whyNl: `${edit.url} is geen adres waarvan de site tekst stuurde` }];
    const wrong = own.find((attempt) => attempt.matches > 1 || (attempt.matches === 0 && !edit.url.endsWith("*")));
    if (wrong) return [{ edit: position, whyNl: `de tekst van find staat ${wrong.matches} keer in ${wrong.url}, en moet er precies één keer staan` }];
    return own.some((attempt) => attempt.matches === 1) ? [] : [{ edit: position, whyNl: `de tekst van find staat op geen enkel adres dat met ${edit.url.slice(0, -1)} begint` }];
  });
}

const sameEdits = (edits: readonly Edit[]): string => JSON.stringify(edits.map(({ url, find, replace }) => [url, find, replace]).sort());

export function repairProblems(input: unknown, cases: readonly RepairCase[], texts: Texts, earlier: ReadonlyMap<string, Earlier> = new Map()): string[] {
  const [repairs, none] = [entriesOf(input, "oplossingen"), entriesOf(input, "geenOplossing")];
  if (repairs === null || none === null) return ["het antwoord is geen object met de lijsten oplossingen en geenOplossing"];
  const problems: string[] = [];
  const forCases = (at: string, value: unknown): string[] => {
    if (!Array.isArray(value) || value.length === 0) return problems.push(`${at}.voor noemt geen gebrek`), [];
    return value.map(String);
  };
  const named = [...repairs, ...none].flatMap((entry, position) => forCases(position < repairs.length ? `oplossingen[${position}]` : `geenOplossing[${position - repairs.length}]`, entry.voor));
  for (const id of new Set(named)) if (!cases.some((entry) => entry.id === id)) problems.push(`${id} staat niet in de opdracht`);
  for (const { id } of cases) {
    const times = named.filter((name) => name === id).length;
    if (times !== 1) problems.push(`${id} staat er ${times} keer in, en hoort bij precies één oplossing of bij geenOplossing`);
  }
  repairs.forEach((entry, position) => {
    const at = `oplossingen[${position}]`;
    const repair = entry as Partial<Repair>;
    if (typeof repair.naam !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(repair.naam) || repair.naam.length > 50) problems.push(`${at}.naam moet uit kleine letters, cijfers en streepjes bestaan, hooguit 50`);
    else if (repairs.filter((other) => other.naam === repair.naam).length > 1) problems.push(`${at}.naam komt twee keer voor`);
    if (!Array.isArray(repair.nagaanNl) || !repair.nagaanNl.every(isText)) problems.push(`${at}.nagaanNl moet een lijst met teksten zijn; leeg mag`);
    const change = { schema: CHANGE_SCHEMA, titleNl: repair.titleNl, edits: repair.edits };
    const wrong = changeProblems(change);
    problems.push(...wrong.map((problem) => `${at}: ${problem}`));
    if (wrong.length > 0) return;
    problems.push(...editsThatMiss(change as Change, texts).map(({ edit, whyNl }) => `${at}.edits[${edit}]: ${whyNl}`));
    // The same change again would only get another judge.
    if (Array.isArray(repair.voor) && repair.voor.some((id) => earlier.has(id) && sameEdits(earlier.get(id)!.repair.edits) === sameEdits(repair.edits!))) problems.push(`${at} is dezelfde wijziging als de vorige, en die was niet goed`);
  });
  none.forEach((entry, position) => {
    if (!isText(entry.waaromNl)) problems.push(`geenOplossing[${position}].waaromNl zegt niet waarom`);
  });
  return problems;
}

/** What an earlier repair of a defect was, and why it was not good. */
export interface Earlier {
  repair: Repair;
  whyNl: string[];
}

export function repairTask(options: { dir: string; run: string; received: string; cli: string; cases: readonly RepairCase[]; earlier: ReadonlyMap<string, Earlier>; neverOpen?: readonly string[] | undefined }): string {
  const { dir, run, received, cli, cases, earlier, neverOpen = [] } = options;
  return [
    "# Schrijf oplossingen voor deze gebreken",
    "",
    "Een onderzoek vond de gebreken hieronder op een site waarvan je de broncode niet hebt. Je hebt wel wat de site stuurt: HTML, CSS en JavaScript. Schrijf per oorzaak één wijziging daarin. loep probeert die uit in de eigen browser; de site verandert niet.",
    "",
    `- \`${dir}/${received}/adressen.jsonl\` zegt per adres in welk bestand ernaast de tekst staat zoals de server die stuurde. Wat scripts daarna met de pagina doen, zit er niet in.`,
    "- Een sessie laat de pagina zien zoals een bezoeker haar krijgt, zonder jouw wijziging:",
    "",
    ...sessionNl(cli, `${dir}/${run}`, neverOpen),
    "## Waar een oplossing aan voldoet",
    "",
    "- Eén oorzaak is één oplossing. In `voor` staan de codes uit de koppen hieronder. Hebben twee codes dezelfde oorzaak, noem ze dan samen. Hebben ze dat niet, maak er dan twee oplossingen van, ook als ze op dezelfde pagina staan: ze worden apart beoordeeld.",
    "- Staan er onder één code meer dingen die mis zijn, los ze dan allemaal op in die ene oplossing. Kan dat voor een deel niet, zet dan de hele code in `geenOplossing` en zeg welk deel wel kan.",
    "- Elke oplossing werkt op zichzelf en ook samen met alle andere. Laat `find` daarom zo klein mogelijk, en laat twee oplossingen nooit dezelfde tekst in `find` hebben.",
    "- `find` staat precies één keer in het antwoord van dat adres. `url` is een volledig adres. Met een `*` aan het eind geldt het voor elk adres dat zo begint; dan mag de tekst op een deel daarvan ontbreken, maar nergens twee keer staan. loep maakt de wijzigingen van een oplossing na elkaar, in jouw volgorde.",
    "- Zit het gebrek op elke pagina, herstel het dan op elke pagina: in het gedeelde script of de gedeelde stijl, of met een `*`.",
    "- Los het gebrek op voor de bezoeker. Iets verbergen of weghalen is geen oplossing. Een naam of rol moet kloppen, en wat een rol belooft moet werken, ook met het toetsenbord.",
    "- Laat de rest van de pagina zoals ze is. Gebruik de onderdelen en stijlen van de site zelf, en schrijf zichtbare tekst in de taal van de pagina.",
    "- Verzin geen feiten. Weet je een tekst niet zeker, zoals wat er op een foto staat, zet dan in `nagaanNl` wat een mens moet controleren. Schrijf daar volledige zinnen voor een beheerder die deze opdracht niet kent.",
    "- Is er een nieuw bestand voor nodig, een ondertiteling, of iets wat de server doet, zet het gebrek dan in `geenOplossing` en zeg wat er wel moet gebeuren.",
    "",
    `Lees verder geen bestanden buiten \`${dir}\`. Schrijf \`${dir}/${WORK_DIR}/antwoord.json\`, met elk gebrek precies één keer:`,
    "",
    "```json",
    JSON.stringify({ oplossingen: [{ naam: "zoekknop-naam", voor: ["<code>"], titleNl: "Geef de zoekknop een naam", edits: [{ url: "https://voorbeeld.nl/*", find: "…", replace: "…" }], nagaanNl: ["Klopt …?"] }], geenOplossing: [{ voor: ["<code>"], waaromNl: "…" }] }, null, 2),
    "```",
    "",
    "`titleNl` zegt in één regel wat de wijziging doet.",
    "",
    ...cases.flatMap((entry) => {
      const before = earlier.get(entry.id);
      return [
        ...caseNl(entry),
        ...(entry.pages.length > entry.urls.length ? ["Het onderzoek noemt het ook op:", "", ...entry.pages.slice(entry.urls.length).map((url) => `- ${url}`), ""] : []),
        ...(entry.morePages ? ["Volgens het onderzoek staat het op nog meer pagina's. Zoek in wat de site stuurt waar.", ""] : []),
        "Advies uit het onderzoek:",
        "",
        entry.adviceNl,
        "",
        ...(before
          ? ["Een eerdere oplossing was niet goed genoeg:", "", ...before.whyNl.map((why) => `- ${why}`), "", "Dit was die oplossing:", "", code(JSON.stringify(before.repair.edits, null, 2)), ""]
          : []),
      ];
    }),
  ].join("\n");
}

/** Repairs of different agents that make the very same edits are one repair: their defects have one cause. */
export function mergeSame(repairs: readonly Repair[]): Repair[] {
  const byEdits = new Map<string, Repair>();
  for (const repair of repairs) {
    const key = sameEdits(repair.edits);
    const known = byEdits.get(key);
    if (known) byEdits.set(key, { ...known, voor: [...known.voor, ...repair.voor], nagaanNl: [...new Set([...known.nagaanNl, ...repair.nagaanNl])] });
    else byEdits.set(key, repair);
  }
  return [...byEdits.values()];
}

/** The pages to try a repair on: those of its defects, each page it changes by its own address, and for each edit on a pattern one that has its text. */
export function pagesFor(repair: Repair, cases: readonly RepairCase[], known: readonly string[], texts: Texts): string[] {
  const own = cases.filter((entry) => repair.voor.includes(entry.id));
  const covers = own.map((entry) => entry.urls[0]!);
  const named = repair.edits.flatMap((edit) => known.filter((url) => url.split("#")[0] === edit.url.split("#")[0]));
  // An edit on a pattern is for the pages that have its text, and those need not be the ones the defect was seen on.
  const change = changeOf(repair);
  const madeOn = (url: string): number[] => {
    const text = texts.get(url.split("#")[0]!);
    return text === undefined ? [] : applyChange(change, url, text).attempts.filter((attempt) => attempt.matches === 1).map((attempt) => attempt.edit);
  };
  const needs = [...new Set([...covers, ...named])];
  const met = new Set(needs.flatMap(madeOn));
  repair.edits.forEach((edit, position) => {
    if (!edit.url.endsWith("*") || met.has(position)) return;
    const page = known.find((url) => madeOn(url).includes(position));
    if (page === undefined) return;
    needs.push(page);
    for (const other of madeOn(page)) met.add(other);
  });
  const rest = own.flatMap((entry) => entry.urls);
  const pages = [...new Set([...needs, ...rest])];
  const needed = needs.length;
  return pages.slice(0, Math.max(PAGES_PER_CASE, needed));
}

export interface Together {
  change: Change;
  /** The names of the repairs in it. */
  names: string[];
  /** Repairs that cannot be made after the others. */
  leftOut: { naam: string; whyNl: string }[];
}

/** Whether this place in what the site sent is script. A file without an extension counts, unless it is a page. */
function isScript(url: string, text: string, at: number): boolean {
  if (/\.(?:css|json|svg|xml)$/i.test(new URL(url).pathname)) return false;
  if (!text.trimStart().startsWith("<")) return true;
  const before = text.slice(0, at).toLowerCase();
  return before.lastIndexOf("<script") > before.lastIndexOf("</script");
}

/** One change with every repair that still fits after those before it. The repair for the most defects goes first. */
export function together(repairs: readonly Repair[], texts: Texts): Together {
  const order = [...repairs].sort((a, b) => b.voor.length - a.voor.length || a.naam.localeCompare(b.naam));
  const kept: Repair[] = [];
  const leftOut: Together["leftOut"] = [];
  const editsOf = (list: readonly Repair[]): Edit[] => [...new Map(list.flatMap((repair) => repair.edits).map((edit) => [JSON.stringify([edit.url, edit.find, edit.replace]), edit])).values()];
  /** On which addresses each edit is made, when these repairs are made in turn. */
  const madeBy = (list: readonly Repair[]): Set<string> => {
    const edits = editsOf(list);
    return new Set([...texts].flatMap(([url, text]) => applyChange(changeOf({ titleNl: "samen", edits }), url, text).attempts.filter((attempt) => attempt.matches === 1).map((attempt) => JSON.stringify([url, edits[attempt.edit]]))));
  };
  /** Where a repair changes a script, in the text the site sent: a file of its own, or one in a page. */
  const scriptSpans = new Map(repairs.map((repair) => [repair, [...texts].flatMap(([url, text]) => repair.edits.flatMap((edit) => {
    const from = covers(edit, url) ? text.indexOf(edit.find) : -1;
    return from < 0 || !isScript(url, text, from) ? [] : [{ url, from, to: from + edit.find.length, key: JSON.stringify([edit.url, edit.find, edit.replace]) }];
  }))]));
  // Two additions at one place in a script can both be made and still break each other, as with a variable of the same name.
  const sameScript = (one: Repair, other: Repair): boolean => scriptSpans.get(one)!.some((a) => scriptSpans.get(other)!.some((b) => a.url === b.url && a.key !== b.key && a.from <= b.to && b.from <= a.to));
  // A repair fits when all of them are made on every address where each is made alone: a pattern can miss one page and still meet another.
  const fits = (list: readonly Repair[]): boolean => {
    const made = madeBy(list);
    return !list.some((repair, position) => list.slice(0, position).some((earlier) => sameScript(earlier, repair))) && list.every((repair) => [...madeBy([repair])].every((edit) => made.has(edit)));
  };
  for (const repair of order) {
    if (fits([...kept, repair])) {
      kept.push(repair);
      continue;
    }
    const other = kept.find((entry) => !fits([entry, repair]));
    leftOut.push({ naam: repair.naam, whyNl: other ? `raakt dezelfde tekst als "${other.titleNl}"` : "raakt dezelfde tekst als andere oplossingen samen" });
  }
  return { change: changeOf({ titleNl: `${kept.length} oplossingen samen`, edits: editsOf(kept) }), names: kept.map((repair) => repair.naam), leftOut };
}

// ---------------------------------------------------------------- the overview

export interface TriedRepair {
  repair: Repair;
  /** The defects for which no later repair was tried. */
  lastFor: string[];
  urls: string[];
  comparison: TrialComparison;
  /** Null when there was nothing to judge, or no agent gave a judgement that holds. */
  judgement: Judgement | null;
  /** What the agent said of this repair with all the others there too; null when it was not among them. */
  inAll: Judgement | null;
}

export const isGood = (tried: TriedRepair): boolean => tried.judgement?.outcome === "opgelost" && ["geen schade gezien", "iets verdwenen"].includes(tried.comparison.outcome);

/** Why a tried repair is not good, for whoever tries another and for the overview. */
export function whyNotNl(tried: TriedRepair): string[] {
  const { comparison, judgement } = tried;
  const at = (lines: TrialLine[]): string[] => lines.map((line) => `${line.where}: ${line.textNl}`);
  if (comparison.outcome === "niet toegepast") return comparison.notMade;
  if (comparison.outcome === "niet gemeten") return at(comparison.notMeasured).map((line) => `Niet gemeten: ${line}`);
  const lines = comparison.outcome === "nieuw gebrek" ? [`Nieuw in de meting: ${at(comparison.worse).join("; ")}.`] : [];
  if (judgement === null) return [...lines, "Geen agent gaf er een geldig oordeel over."];
  if (judgement.outcome === "opgelost") return lines;
  return [...lines, `De agent die de pagina gebruikte zegt: ${judgement.outcome}. Zonder de wijziging: ${judgement.withoutNl} Met de wijziging: ${judgement.withNl}`, ...judgement.worseNl.map((line) => `Slechter met de wijziging: ${line}`)];
}

export interface Overview {
  site: { name: string; baseUrl: string };
  /** The day of the evaluation, as it says itself. */
  evaluatedAt: string;
  cases: RepairCase[];
  confirmations: Confirmation[];
  /** The last repair that was tried for each defect. */
  tried: TriedRepair[];
  /** How many repairs were tried before it, by the id of the defect. */
  attempts: ReadonlyMap<string, number>;
  none: (RepairAnswer["geenOplossing"][number] & { noAgent?: boolean })[];
  all: { comparison: TrialComparison; names: string[]; leftOut: Together["leftOut"]; pages: number } | null;
}

const OWNER_NL: Record<string, string> = { content: "redactie", design: "vormgeving", techniek: "techniek", leverancier: "leverancier" };
const cell = (text: string): string => markdownLine(text).replaceAll("|", "\\|");
const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

/** The one text for the owner of the site or its supplier. */
export function overviewMarkdown(overview: Overview): string {
  const { cases, confirmations, tried, all, none } = overview;
  const line = markdownLine;
  const caseOf = (id: string): RepairCase => cases.find((entry) => entry.id === id)!;
  const named = (ids: readonly string[]): string => ids.map((id) => `**${id}** ${line(caseOf(id).titleNl)}`).join("; ");
  const holds = (value: Confirmation["klopt"]): Confirmation[] => confirmations.filter((entry) => entry.klopt === value);
  const current = tried.filter((entry) => entry.lastFor.length > 0);
  const good = current.filter(isGood);
  const bad = current.filter((entry) => !isGood(entry));
  const isTried = new Set(current.flatMap((entry) => entry.lastFor));
  // After a repair that was not good there can be no second; that defect was tried, and the reason is told with it.
  const untried = none.map((entry) => ({ ...entry, voor: entry.voor.filter((id) => !isTried.has(id)) })).filter((entry) => entry.voor.length > 0);
  const count = (entries: { voor: string[] }[]): number => entries.flatMap((entry) => entry.voor).length;
  const unfit = cases.filter((entry) => entry.unfitNl !== null);
  const [notSeen, unsure] = [holds("nee"), holds("kan niet bepalen")];
  const number = new Map(good.map((entry, at) => [entry.repair.naam, at + 1]));
  const leftOut = new Map(all?.leftOut.map((entry) => [entry.naam, entry.whyNl]) ?? []);
  // How many edits an agent did not come across is said once, for all of them.
  const uncheckedInAll = (entry: TriedRepair): string[] => (entry.inAll?.uncheckedNl ?? []).filter((text) => !text.endsWith(NOT_OPENED_NL));
  const setBack = good.filter((entry) => entry.inAll !== null && entry.inAll.outcome !== "opgelost");
  const togetherNl = (entry: TriedRepair): string => (leftOut.has(entry.repair.naam) ? "past er niet bij" : (entry.inAll?.outcome ?? (good.length === 1 ? "geen andere" : "niet beoordeeld")));
  const section = (titleNl: string, lines: string[]): string[] => (lines.length === 0 ? [] : [`## ${titleNl}`, "", ...lines, ""]);
  const at = (lines: TrialLine[]): string[] => lines.map((entry) => `- ${entry.where}: ${line(entry.textNl)}`);
  /** The same on more places is one line, with every place, or only the first where nothing was damaged. */
  const grouped = (lines: TrialLine[], every = true): string[] => {
    const places = new Map<string, string[]>();
    for (const { where, textNl } of lines) places.set(textNl, [...(places.get(textNl) ?? []), where]);
    return [...places].map(([textNl, all]) => `${line(textNl)} (${every || all.length === 1 ? all.join(", ") : `${all[0]} en nog ${plural(all.length - 1, "plek", "plekken")}`})`);
  };
  const sub = (titleNl: string, lines: string[]): string[] => (lines.length === 0 ? [] : [titleNl, "", ...lines, ""]);
  // Seen with all of them on every page, and with none of them on its own pages.
  const alone = new Set(good.flatMap((entry) => [...entry.comparison.worse, ...entry.comparison.lost].map(({ where, textNl }) => `${where} ${textNl}`)));
  const onlyInAll = all === null ? [] : [...all.comparison.worse, ...all.comparison.lost].filter(({ where, textNl }) => !alone.has(`${where} ${textNl}`));
  // What differs with more than one repair is told once, with the measurement of all of them.
  const keyOf = ({ where, textNl }: TrialLine): string => `${where} ${textNl}`;
  const changedBy = new Map<string, number>();
  for (const entry of tried) for (const key of new Set(entry.comparison.changed.map(keyOf))) changedBy.set(key, (changedBy.get(key) ?? 0) + 1);
  const asked = (questionNl: string, lines: TrialLine[], every = true): string[] => (lines.length === 0 ? [] : [`${questionNl} ${grouped(lines, every).join("; ")}`]);
  const triedOn = (entry: TriedRepair): string => {
    const pages = new Set(entry.lastFor.flatMap((id) => caseOf(id).pages));
    const known = entry.urls.filter((url) => pages.has(url)).length;
    const more = entry.lastFor.some((id) => caseOf(id).morePages) ? ", en zegt dat het er meer zijn" : "";
    return `${entry.urls.join(", ")}. Het onderzoek noemt ${plural(pages.size, "pagina", "pagina's")}${more}${known < pages.size ? `; daarvan zijn er hier ${known} bekeken` : ""}`;
  };
  return `${[
    `# Geteste oplossingen voor ${line(overview.site.name)}`,
    "",
    `Bij het onderzoek van ${overview.evaluatedAt.slice(0, 10)} op ${overview.site.baseUrl}. loep heeft de oplossingen uitgeprobeerd in zijn eigen browser. De site zelf is niet veranderd.`,
    "",
    `Het onderzoek noemt ${plural(cases.length, "gebrek", "gebreken")}. Bevindingen met dezelfde oorzaak telt het als één gebrek.`,
    "",
    "| | Gebreken |",
    "|---|---|",
    `| Opgelost in de proef, met ${plural(good.length, "oplossing", "oplossingen")} | ${good.flatMap((entry) => entry.lastFor).length} |`,
    ...(setBack.length > 0 ? [`| Waarvan niet meer opgelost, met nieuwe schade of niet te bepalen zodra alle oplossingen samen erin zitten | ${setBack.flatMap((entry) => entry.lastFor).length} |`] : []),
    `| Oplossing geprobeerd, niet goed genoeg | ${bad.flatMap((entry) => entry.lastFor).length} |`,
    `| Niet op te lossen met een wijziging in wat de site stuurt | ${count(untried.filter((entry) => !entry.noAgent))} |`,
    `| Niet uitgeprobeerd: het zit in een document, of het onderzoek noemt er geen pagina bij | ${unfit.length} |`,
    ...(untried.some((entry) => entry.noAgent) ? [`| Geen agent schreef een oplossing die past | ${count(untried.filter((entry) => entry.noAgent))} |`] : []),
    `| Niet teruggezien op de pagina, dus geen voorstel | ${notSeen.length} |`,
    `| Niet na te gaan of het gebrek er is, dus geen voorstel | ${unsure.length} |`,
    "",
    "Opgelost betekent: een agent die de oplossing niet schreef zag het gebrek zonder de wijziging wel en met de wijziging niet meer, en de metingen vonden geen nieuw gebrek op de pagina's waarop de oplossing apart is geprobeerd. Dat oordeel komt van een taalmodel en kan fout zijn. Laat een mens elke oplossing nalopen voordat je haar doorvoert.",
    "",
    ...(all !== null && all.comparison.outcome !== "geen schade gezien" ? [`Voer niet alles in één keer door zonder "Op alle pagina's gemeten" te lezen: de uitkomst van alle goede oplossingen samen is "${all.comparison.outcome}".`, ""] : []),
    ...section("Oplossingen die in de proef werkten", good.length === 0 ? [] : [
      "| Nr. | Oplossing | Voor | Wie | Meting | Met alle andere samen |",
      "|---|---|---|---|---|---|",
      ...good.map((entry) => `| ${number.get(entry.repair.naam)} | ${cell(entry.repair.titleNl)} | ${entry.lastFor.map((id) => `${id} (${caseOf(id).criteria.join(", ")})`).join("; ")} | ${[...new Set(entry.lastFor.map((id) => OWNER_NL[caseOf(id).owner] ?? caseOf(id).owner))].join(", ")} | ${entry.comparison.outcome} | ${togetherNl(entry)} |`),
    ]),
    ...section("Op alle pagina's gemeten", all === null ? [] : [
      `${plural(all.names.length, "goede oplossing is", "goede oplossingen zijn samen")} gemeten op ${plural(all.pages, "pagina", "pagina's")}: **${all.comparison.outcome}**.`,
      "",
      ...sub("Deze meting zag het volgende, en de losse metingen niet. Het kan van één oplossing komen, op een pagina waar zij niet apart is gemeten, of van een combinatie. Kijk ernaar voordat je iets doorvoert:", grouped(onlyInAll).map((entry) => `- ${entry}`)),
      ...sub("Anders dan eerst, en volgens loep geen schade. loep kan zich daarin vergissen, dus loop het na:", grouped(all.comparison.changed.filter(({ textNl }) => !textNl.includes(NO_REQUIREMENT_NL)), false).map((entry) => `- ${entry}`)),
      ...sub("Hier kon loep niet kijken. Open het zelf, met de oplossingen erin:", at(all.comparison.unseen)),
      ...sub("Niet toegepast of niet gemeten:", [...all.comparison.notMade.map((entry) => `- ${line(entry)}`), ...at(all.comparison.notMeasured)]),
      ...(good.some((entry) => entry.inAll) ? ["Of een oplossing ook met de andere samen werkt, bekeek een agent op een paar pagina's van die oplossing. Niet elke wijziging is zo in de gezamenlijke versie bekeken.", ""] : []),
      ...sub("Deze werkten apart wel. Samen met de andere zag de agent nieuwe schade, of kon hij het niet meer bevestigen. Staat bij meer oplossingen dezelfde schade, dan heeft die meestal één oorzaak:", setBack.map((entry) => `- Oplossing ${number.get(entry.repair.naam)}: ${entry.inAll!.outcome}. ${[entry.inAll!.withNl, ...entry.inAll!.worseNl].join(" ")}`)),
      ...sub("Deze zijn niet samen met de rest geprobeerd. Voer ze apart door en meet dan opnieuw:", all.leftOut.map((entry) => `- Oplossing ${number.get(entry.naam)}: ${line(entry.whyNl)}.`)),
    ]),
    ...section("Wat een mens moet nagaan", good.length === 0 ? [] : [
      "Bij elke oplossing:",
      "",
      "- Laat iemand die dagelijks hulpsoftware gebruikt het proberen.",
      "- Verstuur de formulieren een keer. loep houdt versturen tegen, dus wat de server ermee doet is niet geprobeerd.",
      "- Meet na het doorvoeren opnieuw op de site zelf.",
      "",
      ...sub("Bij deze oplossingen ook:", good.flatMap((entry) => {
        const own = [
          ...entry.repair.nagaanNl,
          ...asked("Mag dit weg?", entry.comparison.lost.filter(({ textNl }) => !textNl.startsWith(UNTOLD_CONTRAST_NL))),
          ...asked("Kijk zelf of de tekst leesbaar is, want loep kon het hier minder vaak zeggen dan eerst:", entry.comparison.lost.filter(({ textNl }) => textNl.startsWith(UNTOLD_CONTRAST_NL))),
          ...asked("Anders dan eerst, en volgens loep geen schade. Klopt dat?", entry.comparison.changed.filter((change) => (leftOut.has(entry.repair.naam) || changedBy.get(keyOf(change)) === 1) && !change.textNl.includes(NO_REQUIREMENT_NL)), false),
          // What the measurement of all of them could not see is told there; this one was not in it.
          ...asked("Niet bekeken:", leftOut.has(entry.repair.naam) ? entry.comparison.unseen : []),
          ...entry.lastFor.flatMap((id) => (caseOf(id).documents.length > 0 ? [`${id} zit ook in een document (${caseOf(id).documents.join("; ")}). Dat is hiermee niet opgelost.`] : [])),
          ...(entry.judgement!.earlierNl.length > 0 ? [`Dit is het oordeel van agent ${entry.judgement!.earlierNl.length + 1}; de eerdere gaven geen geldig oordeel.`] : []),
          ...(entry.judgement!.uncheckedNl.length > 0 ? [`Kon de agent niet nagaan: ${entry.judgement!.uncheckedNl.join(" ")}`] : []),
          ...(uncheckedInAll(entry).length > 0 ? [`Met alle oplossingen samen kon de agent niet nagaan: ${uncheckedInAll(entry).join(" ")}`] : []),
        ];
        return own.length === 0 ? [] : [`- Oplossing ${number.get(entry.repair.naam)}, ${line(entry.repair.titleNl)}`, ...own.map((text) => `  - ${line(text)}`)];
      })),
    ]),
    ...section("Waar geen oplossing lukte", [
      ...bad.map((entry) => {
        const later = none.filter((other) => other.voor.some((id) => entry.lastFor.includes(id))).map((other) => line(other.waaromNl));
        return `- ${named(entry.lastFor)}. ${plural(Math.max(...entry.lastFor.map((id) => overview.attempts.get(id) ?? 1)), "poging", "pogingen")}. ${[...whyNotNl(entry).map(line), ...(later.length > 0 ? ["Daarna schreef een agent er geen andere oplossing voor:", ...later] : [])].join(" ")}`;
      }),
      ...untried.map((entry) => `- ${named(entry.voor)}. ${line(entry.waaromNl)}`),
      ...unfit.map((entry) => `- ${named([entry.id])}. ${entry.unfitNl}`),
    ]),
    ...section("Bevindingen die een tweede agent niet bevestigde", [...notSeen, ...unsure].length === 0 ? [] : [
      "Hier is geen oplossing voor gezocht. Zoek eerst uit of de bevinding klopt. Het onderzoek zelf is niet aangepast.",
      "",
      ...[...notSeen, ...unsure].map((entry) => `- ${named([entry.id])}: ${entry.klopt === "nee" ? "niet gezien" : "niet na te gaan"}. ${line(entry.waaromNl)}`),
    ]),
    ...section("De wijzigingen", good.flatMap((entry) => [
      `### ${number.get(entry.repair.naam)}. ${line(entry.repair.titleNl)}`,
      "",
      `Voor: ${named(entry.lastFor)}`,
      "",
      `- Geprobeerd op: ${triedOn(entry)}.`,
      `- Zonder de wijziging zag de agent: ${entry.judgement!.withoutNl}`,
      `- Met de wijziging: ${entry.judgement!.withNl}`,
      ...entry.comparison.better.map(({ where, textNl }) => `- Beter in de meting: ${where}: ${line(textNl)}`),
      "",
      ...entry.repair.edits.flatMap((edit) => [`In ${edit.url}`, "", "Nu:", "", code(edit.find), "", "Wordt:", "", code(edit.replace === "" ? "(niets)" : edit.replace), ""]),
    ])),
  ].join("\n").trimEnd()}\n`;
}
