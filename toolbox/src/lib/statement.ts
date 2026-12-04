import { measureDate, remeasuredNl, type Decision, type FindingRecheck } from "./decisions.ts";
import { complianceStatus, evaluationHash, madeWith, type ComplianceStatus, type CriterionResult, type Evaluation } from "./evaluation.ts";
import { furtherOrigins, siteAddressOf } from "./origins.ts";
import { recordedNl } from "./recorded.ts";
import type { WcagVersion } from "./wcag.ts";

/**
 * The accessibility statement follows the model that is legally binding since
 * 1 October 2026 (Besluit modeltoegankelijkheidsverklaring digitale toegankelijkheid
 * overheid, Stcrt. 2026, 515). Section headings and fixed sentences are taken from
 * that model; what only the organisation knows is asked for, never invented.
 */
export interface StatementInput {
  organisation: string;
  /** Number of the organisation on dashboard.digitoegankelijk.nl. */
  dashboardOrganisationNumber?: string;
  subdomains?: string[];
  reportUrl?: string;
  contactUrl?: string;
  complaintsUrl?: string;
  ombudsmanUrl?: string;
  additionalInformationNl?: string;
  /** ISO date by which the site will comply in full (status B and C). */
  targetDate?: string;
  /** ISO date of the planned further evaluation (status C). */
  plannedEvaluationDate?: string;
  alternativesNl?: string;
  /**
   * Measure per failed criterion, keyed by criterion id; a general text under "*". The fallback for a
   * run without decisions: the measures come from what the organisation decided per defect (`decide`).
   */
  measuresNl?: Record<string, string>;
  approval?: { date: string; functionTitle: string; lastReviewed: string };
}

/** WCAG 2.1 is what EN 301 549 v3.2.1 requires today; 2.2 is reported next to it. */
export const LEGAL_VERSION: WcagVersion = "2.1";

/**
 * The status as the model statement names it; the label joins letter and name. "geen" is not
 * a status of the model: it is what the toolbox writes when the evaluation cannot carry one
 * (not signed, or a criterion not judged). Status D of the register ("voldoet niet") is never
 * computed here.
 */
const STATUS_NAME: Record<ComplianceStatus, string> = {
  A: "voldoet volledig",
  B: "voldoet gedeeltelijk",
  C: "eerste maatregelen genomen",
  geen: "nog niet vast te stellen",
};

const STATUS_LABEL: Record<ComplianceStatus, string> = {
  A: `A – ${STATUS_NAME.A}`,
  B: `B – ${STATUS_NAME.B}`,
  C: `C – ${STATUS_NAME.C}`,
  geen: STATUS_NAME.geen,
};

const ask = (what: string): string => `[nog invullen: ${what}]`;

function nlDate(iso: string | undefined, what: string): string {
  if (!iso) return ask(what);
  return new Intl.DateTimeFormat("nl-NL", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Amsterdam" }).format(new Date(iso));
}

/** A date as the invulassistent asks for it: dd-mm-jjjj. */
function formDate(iso: string): string {
  const parts = new Intl.DateTimeFormat("nl-NL", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "Europe/Amsterdam" }).formatToParts(new Date(iso));
  const part = (type: string) => parts.find((p) => p.type === type)!.value;
  return `${part("day")}-${part("month")}-${part("year")}`;
}

/**
 * The statement as a document: an ordered list of blocks. The Markdown and the PDF are
 * both rendered from this, so they always say the same thing.
 */
export type StatementSpan = { text: string } | { link: string } | { open: string };

export type StatementBlock =
  | { type: "heading"; level: 1 | 2 | 3; spans: StatementSpan[] }
  | { type: "paragraph"; spans: StatementSpan[] }
  | { type: "list"; items: { spans: StatementSpan[]; items: StatementSpan[][] }[] }
  /** A warning that stands apart from the statement itself, such as the concept notice. */
  | { type: "note"; title: string; spans: StatementSpan[] };

export interface StatementModel {
  status: ComplianceStatus;
  blocks: StatementBlock[];
  /** For status B: the deviations without a measure with a date, in one message. Null when every deviation has one, and for any other status. */
  missingMeasuresNl: string | null;
}

export interface StatementOptions {
  concept: boolean;
  /** What the organisation decided per defect, after signing. */
  decisions?: Decision[];
  /** The rechecks of findings that passed their check; they say whether "opgelost" was measured again. */
  rechecks?: FindingRecheck[];
}

const SPAN = /<([a-z][a-z0-9+.-]*:[^>\s]+)>|\[nog invullen: ([^\]]+)\]/g;

/** Split a sentence into plain text, links and the places the organisation still has to fill in. */
export function statementSpans(text: string): StatementSpan[] {
  const spans: StatementSpan[] = [];
  let position = 0;
  for (const match of text.matchAll(SPAN)) {
    if (match.index > position) spans.push({ text: text.slice(position, match.index) });
    spans.push(match[1] !== undefined ? { link: match[1] } : { open: match[2]! });
    position = match.index + match[0].length;
  }
  if (position < text.length) spans.push({ text: text.slice(position) });
  return spans;
}

const spanMarkdown = (span: StatementSpan): string => ("text" in span ? span.text : "link" in span ? `<${span.link}>` : ask(span.open));
const spansMarkdown = (spans: StatementSpan[]): string => spans.map(spanMarkdown).join("");

/** A list item is a sentence, or a sentence with a nested list under it. */
type ListItem = string | [string, string[]];

/** One sentence for the concept notice: the status the outcomes lead to once somebody signs. The statement itself carries no status until then. */
function provisionalStatusNl(evaluation: Evaluation): string {
  const { status } = complianceStatus({ ...evaluation, signature: { name: "", role: "", organisation: "", signedAt: evaluation.evaluatedAt, statementNl: "", evaluationSha256: "", sealSha256: "" } }, LEGAL_VERSION);
  return status === "geen" ? "Het onderzoek dekt nog niet alle eisen, dus er is ook geen voorlopige status." : `De voorlopige status volgens het onderzoek is ${status} (${STATUS_NAME[status]}); die telt pas na aftekening.`;
}

/**
 * The subdomains and other domains that belong to the website: the further origins the
 * evaluation covered (`inventory --also-origin`), then what the input names, each once.
 */
export function otherDomains(evaluation: Pick<Evaluation, "site">, input: Pick<StatementInput, "subdomains">): string[] {
  return [...new Set([...furtherOrigins(evaluation.site), ...(input.subdomains ?? [])])];
}

/** A decision as one phrase of the statement, with how it was recorded; "opgelost" also says what the rechecks of the findings show. */
function decisionNl(decision: Decision, findingIds: string[], rechecks: FindingRecheck[]): string {
  const what = decision.whatNl ? `: ${decision.whatNl.replace(/\.$/, "")}` : "";
  const notes = [...(decision.decision === "opgelost" ? [remeasuredNl(findingIds, rechecks, (iso) => nlDate(iso, "datum"))] : []), ...[recordedNl(decision, decision.decidedAt)].filter((note): note is string => note !== null)];
  const noted = notes.length > 0 ? ` (${notes.join("; ")})` : "";
  if (decision.decision === "gepland") return `herstel gepland, klaar uiterlijk ${nlDate(`${decision.date}T12:00:00Z`, "datum")}${what}${noted}`;
  if (decision.decision === "opgelost") return `hersteld op ${nlDate(`${measureDate(decision)}T12:00:00Z`, "datum")}${what}${noted}`;
  if (decision.decision === "zienswijze") return `de organisatie ziet dit anders${what}${noted}`;
  if (decision.decision === "onevenredig") return `onevenredige last${what}. Alternatief: ${decision.alternativeNl ?? ask("alternatief")}${noted}`;
  return `nog niet besloten${noted}`;
}

/**
 * The measure for a failed criterion: from the decisions about the defects with a finding under
 * it, or, for a run without decisions, from `measuresNl`. `dated` says whether every defect has a
 * measure with a date (planned or done); for the free text the date is the target date of the statement.
 */
export function measureFor(criterion: CriterionResult, evaluation: Evaluation, input: StatementInput, decisions: Decision[], rechecks: FindingRecheck[] = []): { textNl: string | null; dated: boolean } {
  const ids = new Set(criterion.findings.map((finding) => finding.id));
  const defects = (evaluation.defects ?? []).filter((defect) => defect.findingIds.some((id) => ids.has(id)));
  const byDefect = new Map(decisions.map((decision) => [decision.defect.id, decision]));
  if (defects.some((defect) => byDefect.has(defect.id))) {
    return {
      textNl: `${defects.map((defect) => `${defect.titleNl.replace(/\.$/, "")}: ${byDefect.has(defect.id) ? decisionNl(byDefect.get(defect.id)!, defect.findingIds, rechecks) : "nog niet besloten"}`).join("; ")}.`,
      dated: defects.every((defect) => byDefect.has(defect.id) && measureDate(byDefect.get(defect.id)!) !== null),
    };
  }
  const free = input.measuresNl?.[criterion.id] ?? input.measuresNl?.["*"];
  return { textNl: free ?? null, dated: free !== undefined };
}

export function buildStatement(evaluation: Evaluation, input: StatementInput, options: StatementOptions): StatementModel {
  const { status, reasonNl } = complianceStatus(evaluation, LEGAL_VERSION);
  const site = evaluation.site.name;
  const organisation = input.organisation;
  const failed = evaluation.criteria.filter((criterion) => criterion.versions.includes(LEGAL_VERSION) && criterion.outcome === "failed");
  const open = evaluation.criteria.filter((criterion) => criterion.versions.includes(LEGAL_VERSION) && criterion.outcome === "cantTell");
  const failedOnly22 = evaluation.criteria.filter((criterion) => !criterion.versions.includes(LEGAL_VERSION) && criterion.outcome === "failed");
  const measures = new Map(failed.map((criterion) => [criterion.id, measureFor(criterion, evaluation, input, options.decisions ?? [], options.rechecks)]));
  // Status B asks a measure with a date for every deviation.
  const undated = status === "B" ? failed.filter((criterion) => !measures.get(criterion.id)!.dated).map((criterion) => criterion.id) : [];
  const blocks: StatementBlock[] = [];
  const heading = (level: 1 | 2 | 3, text: string): void => void blocks.push({ type: "heading", level, spans: statementSpans(text) });
  const paragraph = (...texts: string[]): void => void blocks.push(...texts.map((text): StatementBlock => ({ type: "paragraph", spans: statementSpans(text) })));
  const list = (...items: ListItem[]): void =>
    void blocks.push({
      type: "list",
      items: items.map((item) => (typeof item === "string" ? { spans: statementSpans(item), items: [] } : { spans: statementSpans(item[0]), items: item[1].map(statementSpans) })),
    });

  heading(1, `Toegankelijkheidsverklaring ${site}`);
  if (options.concept) {
    blocks.push({
      type: "note",
      title: "Concept, niet publiceren.",
      spans: statementSpans(
        (evaluation.signature ? "" : `Het onderzoek waarop deze verklaring steunt is nog niet afgetekend. ${provisionalStatusNl(evaluation)} `) +
          "Controleer alle teksten tussen vierkante haken. De verklaring wordt pas geldig na ondertekening door een tekenbevoegd functionaris en publicatie via de invulassistent op toegankelijkheidsverklaring.nl.",
      ),
    });
  }
  paragraph(`${organisation} streeft ernaar om de eigen online informatie en dienstverlening toegankelijk te maken, overeenkomstig het Tijdelijk besluit digitale toegankelijkheid overheid.`);
  paragraph(`Deze toegankelijkheidsverklaring is van toepassing op de website ${site}:`);
  list(
    `hoofddomein: <${siteAddressOf(evaluation.site)}>`,
    `subdomeinen en andere domeinen die behoren tot de website: ${otherDomains(evaluation, input).length ? otherDomains(evaluation, input).map((domain) => `<${domain}>`).join(", ") : "(niet van toepassing)"}`,
  );
  paragraph(
    `Een overzicht van alle websites, mobiele applicaties en bijbehorende verklaringen van ${organisation} is beschikbaar via ${
      input.dashboardOrganisationNumber ? `<https://dashboard.digitoegankelijk.nl/organisaties/${input.dashboardOrganisationNumber}>` : ask("link naar het overzicht van de organisatie op dashboard.digitoegankelijk.nl")
    }.`,
  );

  heading(2, `Nalevingsstatus: ${STATUS_LABEL[status]}`);
  if (status === "A") {
    paragraph(
      `Uit de door ${organisation} gepubliceerde informatie blijkt dat de website ${site} volledig voldoet aan het Tijdelijk besluit digitale toegankelijkheid overheid. Uit onderzoek is gebleken dat aan alle eisen is voldaan.`,
      "De informatie onder de kop Onderbouwing van de verklaring bevat (links naar) gedetailleerde informatie met onderbouwing van de toegankelijkheidsclaim.",
    );
  } else if (status === "B") {
    paragraph(
      `Uit de door ${organisation} gepubliceerde informatie blijkt dat de website ${site} gedeeltelijk voldoet aan het Tijdelijk besluit digitale toegankelijkheid overheid. Uit onderzoek is gebleken dat nog niet aan alle eisen wordt voldaan. Voor de afwijkingen van de eisen zijn maatregelen genomen om de afwijking te kunnen opheffen en wordt een concrete datum genoemd waarop de maatregelen zullen zijn uitgevoerd.`,
      `In de toelichting, onder de kop Onderbouwing van de verklaring, wordt aangegeven hoe ver ${organisation} is gevorderd met de toegankelijkheid van ${site} en welke noodzakelijke maatregelen worden genomen om de website toegankelijker te maken.`,
    );
  } else if (status === "C") {
    paragraph(
      `${organisation} verklaart dat de eerste maatregelen zijn genomen om de website ${site} te laten voldoen aan het Tijdelijk besluit digitale toegankelijkheid overheid.`,
      "Er is een onderzoek gepland, dat binnen zes maanden na de publicatie van deze verklaring zal worden uitgevoerd.",
      "In de toelichting, onder de kop Onderbouwing van de verklaring, wordt aangegeven welke noodzakelijke maatregelen zijn genomen.",
    );
  } else {
    paragraph(`De status is nog niet vast te stellen. ${reasonNl}`);
  }

  heading(2, "Akkoordverklaring");
  paragraph(
    `Deze verklaring is op ${nlDate(input.approval?.date, "datum gezien en akkoord")} getekend voor 'gezien en akkoord' door een tekenbevoegd functionaris van ${organisation}.`,
    `Functie: ${input.approval?.functionTitle ?? ask("onderscheidende functienaam")}.`,
    `De actualiteit, volledigheid en juistheid van deze verklaring zijn voor het laatst gecontroleerd op ${nlDate(input.approval?.lastReviewed, "datum laatste herziening van de verklaring")}.`,
  );

  heading(2, "Feedback en contactgegevens");
  paragraph("Loopt u tegen een toegankelijkheidsprobleem aan? Of heeft u een vraag of opmerking over toegankelijkheid?");
  list(`Neem dan contact op via ${input.contactUrl ? `<${input.contactUrl}>` : ask("link naar contactgegevens")}.`);

  heading(2, "Wat kunt u van ons verwachten?");
  list("Binnen vijf werkdagen krijgt u een ontvangstbevestiging.", "We informeren u over de voortgang en de uitkomst.", "Binnen drie weken is uw verzoek afgehandeld.");

  heading(2, "Handhavingsprocedure");
  paragraph(
    `Bent u niet tevreden met onze reactie? Dan kunt u daarover een klacht indienen via ${input.complaintsUrl ? `<${input.complaintsUrl}>` : ask("link naar de klachtenprocedure van de organisatie")}.`,
    `Bent u niet tevreden met de manier waarop uw klacht is behandeld? Of reageren wij niet op tijd? Dan kunt u contact opnemen met ${input.ombudsmanUrl ? `<${input.ombudsmanUrl}>` : ask("link naar de ombudsman of de instantie die klachten in tweede lijn behandelt")}.`,
  );

  heading(2, `Aanvullende informatie van ${organisation}`);
  const signedHow = evaluation.signature ? recordedNl(evaluation.signature, evaluation.signature.signedAt) : null;
  if (input.additionalInformationNl) paragraph(input.additionalInformationNl);
  paragraph(
    `Het onderzoek is automatisch uitgevoerd met ${madeWith(evaluation)}, een open-source instrument dat meet en bewijs vastlegt: scripts hebben het bewijs verzameld en een taalmodel heeft elk criterium beoordeeld volgens een vaste procedure, met meetinstrumenten, waarna een tweede beoordeling elke bevinding opnieuw heeft gemaakt vanaf een verse pagina. ${
      // The function only: the name of who signed stays in signed/signature.json.
      evaluation.signature
        ? `Voor het onderzoek is getekend door: ${evaluation.signature.role}${signedHow ? `, ${signedHow}` : ""}.`
        : "Er heeft nog niemand voor het onderzoek getekend."
    } Het rapport beschrijft de werkwijze en de beperkingen.`,
  );
  if (open.length > 0) {
    paragraph(
      `Bij de volgende ${open.length} succescriteria kon met dit onderzoek niet worden vastgesteld of eraan is voldaan. Ze worden aanvullend onderzocht op ${nlDate(input.plannedEvaluationDate, "datum van het aanvullende onderzoek, binnen zes maanden")}:`,
    );
    list(...open.map((criterion) => `Succescriterium ${criterion.id} – ${criterion.titleNl}`));
  }
  if (failedOnly22.length > 0) {
    paragraph("Het onderzoek heeft ook getoetst op WCAG 2.2, de opvolger van de norm die nu wettelijk geldt. Aan deze nieuwe succescriteria wordt nog niet voldaan:");
    list(...failedOnly22.map((criterion) => `Succescriterium ${criterion.id} – ${criterion.titleNl}`));
  }
  if (status === "B" || status === "C") paragraph(`De streefdatum waarop de website ${site} volledig zal voldoen: ${nlDate(input.targetDate, "streefdatum voor volledig voldoen")}.`);

  heading(2, "Onderbouwing van de verklaring");
  if (status === "A" || status === "B") {
    heading(3, "Onderzoeksresultaten");
    paragraph(`De website ${site} is onderzocht op toegankelijkheid en uit de rapportage blijkt volgens ${organisation} dat de onderzoeksresultaten aan alle onderstaande kenmerken voldoen:`);
    list(
      `De onderzoeksresultaten waarop de claim is gebaseerd zijn beschikbaar via: ${input.reportUrl ? `<${input.reportUrl}>` : ask("rechtstreekse link naar het rapport op een openbare website")}`,
      [
        "Kenmerken die in de rapportage zijn vastgelegd:",
        [
          `Datum: ${nlDate(evaluation.evaluatedAt, "datum van het onderzoek")}`,
          "Type onderzoek: automatisch onderzoek",
          "Onderzoek uitgevoerd door: in eigen beheer",
          "Gebruikte standaard: EN 301 549",
          "Actualiteit: voldoet aan de voorwaarde. Uit de rapportage blijkt dat de meet- en onderzoeksgegevens waarop het onderzoek is gebaseerd jonger zijn dan 36 maanden.",
          `Onderzoeksmethode: ${evaluation.method.name} ${evaluation.method.version}, met de afwijkingen die het rapport noemt. Of een automatisch onderzoek als gelijkwaardige methode geldt, is niet door de toezichthouder bevestigd.`,
          "Vastlegging: voldoet aan de voorwaarde. Uit de rapportage blijkt dat de onderzoeksresultaten zijn vastgelegd in een voor mensen leesbaar formaat en in een machineleesbaar formaat.",
          `Scope van het onderzoek: ${evaluation.scope.includedNl.join("; ")}`,
        ],
      ],
      ["De onderzoeksresultaten:", [`Zijn representatief voor alle content op het hoofddomein. ${evaluation.sample.note}`, "Omvatten alle eisen uit hoofdstuk 9 van de standaard EN 301 549."]],
    );
    if (status === "A") {
      paragraph("Tijdens het onderzoek zijn geen afwijkingen gevonden op standaard EN 301 549.", `Op basis van de onderzoeksresultaten verklaart ${organisation} dat de website volledig voldoet aan standaard EN 301 549.`);
    } else {
      paragraph(
        "Tijdens het onderzoek zijn afwijkingen gevonden op standaard EN 301 549, die niet konden worden hersteld voordat het onderzoek werd afgerond.",
        `Op basis van de onderzoeksresultaten verklaart ${organisation} dat de website gedeeltelijk voldoet aan standaard EN 301 549.`,
      );
    }
  } else if (status === "C") {
    paragraph(
      `De website ${site} is automatisch onderzocht op ${nlDate(evaluation.evaluatedAt, "datum van het onderzoek")}. Dat onderzoek dekt nog niet alle eisen. Aanvullend onderzoek is binnen 6 maanden ingepland op ${nlDate(input.plannedEvaluationDate, "datum ingepland onderzoek")}.`,
      `De uitkomsten tot nu toe staan in het rapport: ${input.reportUrl ? `<${input.reportUrl}>` : ask("rechtstreekse link naar het rapport op een openbare website")}.`,
    );
  }

  if (failed.length > 0) {
    heading(3, "Afwijkingen van standaard EN 301 549");
    paragraph(`De website ${site} voldoet niet aan de volgende succescriteria:`);
    list(...failed.map((criterion) => `Succescriterium ${criterion.id} – ${criterion.titleNl}`));
    heading(3, "Alternatieven");
    paragraph(`In de tussentijd biedt ${organisation} de volgende alternatieven aan bezoekers die last hebben van de afwijkingen die nog niet zijn opgelost: ${input.alternativesNl ?? ask("alternatieven, bijvoorbeeld hulp via telefoon of e-mail")}`);
    heading(3, "Maatregelen");
    paragraph(`${organisation} neemt de volgende maatregelen om de afwijkingen op te lossen:`);
    list(
      ...failed.map((criterion) => {
        const measure = measures.get(criterion.id)!;
        const proposals = [...new Set(criterion.findings.map((finding) => finding.fixNl))];
        if (measure.textNl === null) return `Succescriterium ${criterion.id} – ${criterion.titleNl}: ${ask("maatregel")} Voorstel uit het rapport: ${proposals.join(" ")}`;
        return `Succescriterium ${criterion.id} – ${criterion.titleNl}: ${measure.textNl}${undated.includes(criterion.id) ? ` ${ask("maatregel met een datum")}` : ""}`;
      }),
    );
    paragraph(`Op ${nlDate(input.targetDate, "datum waarop de afwijkingen zijn opgelost")} zal de website ${site} volledig voldoen aan standaard EN 301 549.`);
  } else if (status === "C" || status === "geen") {
    paragraph("Het is onbekend of er afwijkingen zijn bij de criteria die nog niet zijn vastgesteld.");
  }

  const missingMeasuresNl =
    undated.length === 0
      ? null
      : `status B vraagt bij elke afwijking een maatregel met een datum. Die ontbreekt bij ${undated.join(", ")}. Leg per gebrek een besluit vast met decide: gepland met een datum, of opgelost. Een andere zienswijze, onevenredige last of nog niet besloten is geen maatregel met een datum.`;
  return { status, blocks, missingMeasuresNl };
}

function blockMarkdown(block: StatementBlock): string {
  if (block.type === "heading") return `${"#".repeat(block.level)} ${spansMarkdown(block.spans)}`;
  if (block.type === "note") return `> **${block.title}** ${spansMarkdown(block.spans)}`;
  if (block.type === "paragraph") return spansMarkdown(block.spans);
  return block.items.flatMap((item) => [`- ${spansMarkdown(item.spans)}`, ...item.items.map((nested) => `  - ${spansMarkdown(nested)}`)]).join("\n");
}

export function statementMarkdown(blocks: StatementBlock[]): string {
  return `${blocks.map(blockMarkdown).join("\n\n").trimEnd()}\n`;
}

/** Every place in the statement that the organisation still has to fill in, each named once. */
export function statementOpenItems(blocks: StatementBlock[]): string[] {
  const all = (spans: StatementSpan[]): string[] => spans.flatMap((span) => ("open" in span ? [span.open] : []));
  return [...new Set(blocks.flatMap((block) => (block.type === "list" ? block.items.flatMap((item) => [...all(item.spans), ...item.items.flatMap(all)]) : all(block.spans))))];
}

export interface StatementResult {
  status: ComplianceStatus;
  markdown: string;
  /** What the organisation still has to supply before the statement can be published. */
  openItems: string[];
  missingMeasuresNl: string | null;
}

export function renderStatement(evaluation: Evaluation, input: StatementInput, options: StatementOptions): StatementResult {
  const { status, blocks, missingMeasuresNl } = buildStatement(evaluation, input, options);
  return { status, markdown: statementMarkdown(blocks), openItems: statementOpenItems(blocks), missingMeasuresNl };
}

/** Everything the PDF template needs: the blocks, and what the title block shows. */
export interface StatementDocument {
  title: string;
  /** The kind of document, shown above the site name. */
  kindLabel: string;
  /** The site, with the address the statement names for it (`siteAddressOf`). */
  site: { name: string; address: string };
  organisation: StatementSpan[];
  concept: boolean;
  /** Absent on the answer sheet, which is a working document without a status of its own. */
  status: { code: ComplianceStatus; name: string } | null;
  standard: string;
  evaluatedNl: string;
  evaluationShort: string;
  /** Where the document came from, for the foot of every page: "Gemaakt met loep 0.0.1". */
  madeWithNl: string;
  openItems: string[];
  blocks: StatementBlock[];
}

function documentFor(evaluation: Evaluation, input: StatementInput, kindLabel: string, blocks: StatementBlock[]): Omit<StatementDocument, "concept" | "status"> {
  return {
    title: `${kindLabel} ${evaluation.site.name}`,
    kindLabel,
    site: { name: evaluation.site.name, address: siteAddressOf(evaluation.site) },
    organisation: statementSpans(input.organisation),
    standard: `WCAG ${LEGAL_VERSION} niveau A en AA`,
    evaluatedNl: nlDate(evaluation.evaluatedAt, "datum van het onderzoek"),
    evaluationShort: evaluationHash(evaluation).slice(0, 12),
    madeWithNl: `Gemaakt met ${madeWith(evaluation)}`,
    openItems: statementOpenItems(blocks),
    blocks,
  };
}

export function statementDocument(evaluation: Evaluation, input: StatementInput, options: StatementOptions): StatementDocument {
  const { status, blocks } = buildStatement(evaluation, input, options);
  return { ...documentFor(evaluation, input, "Toegankelijkheidsverklaring", blocks), concept: options.concept, status: { code: status, name: STATUS_NAME[status] } };
}

/**
 * Blocks from the plain Markdown the answer sheet is written in: headings, paragraphs
 * and one-level lists. Not a Markdown parser; it reads back only what this module writes.
 */
export function blocksFromMarkdown(markdown: string): StatementBlock[] {
  const blocks: StatementBlock[] = [];
  for (const line of markdown.split("\n")) {
    const heading = /^(#{1,3}) (.*)$/.exec(line);
    const last = blocks.at(-1);
    if (heading) blocks.push({ type: "heading", level: heading[1]!.length as 1 | 2 | 3, spans: statementSpans(heading[2]!) });
    else if (line.startsWith("- ") && last?.type === "list") last.items.push({ spans: statementSpans(line.slice(2)), items: [] });
    else if (line.startsWith("- ")) blocks.push({ type: "list", items: [{ spans: statementSpans(line.slice(2)), items: [] }] });
    else if (line.trim() !== "") blocks.push({ type: "paragraph", spans: statementSpans(line) });
  }
  return blocks;
}

export function answerSheetDocument(evaluation: Evaluation, input: StatementInput, decisions: Decision[] = [], rechecks: FindingRecheck[] = []): StatementDocument {
  return { ...documentFor(evaluation, input, "Invulblad voor de invulassistent", blocksFromMarkdown(renderAnswerSheet(evaluation, input, decisions, rechecks))), concept: false, status: null };
}

/** A day (jjjj-mm-dd, or an ISO moment) as the invulassistent asks for it: dd-mm-jjjj. */
function formDay(day: string): string {
  return formDate(`${day.slice(0, 10)}T12:00:00Z`);
}

const capitalised = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

type EvaluationDefect = NonNullable<Evaluation["defects"]>[number];

/** The defects with a finding under a criterion, each with the decision about it (undefined when there is none). */
function criterionDecisions(criterion: CriterionResult, evaluation: Evaluation, decisions: Decision[]): { defects: EvaluationDefect[]; decided: (Decision | undefined)[] } {
  const ids = new Set(criterion.findings.map((finding) => finding.id));
  const defects = (evaluation.defects ?? []).filter((defect) => defect.findingIds.some((id) => ids.has(id)));
  const byDefect = new Map(decisions.map((decision) => [decision.defect.id, decision]));
  return { defects, decided: defects.map((defect) => byDefect.get(defect.id)) };
}

/** Whether the latest recheck of every finding under a criterion says it is gone. */
function allRemeasuredGone(criterion: CriterionResult, rechecks: FindingRecheck[]): boolean {
  return criterion.findings.length > 0 && remeasuredNl(criterion.findings.map((finding) => finding.id), rechecks, (iso) => iso).endsWith(": opgelost");
}

/** What was done for a solved criterion, with what the rechecks show unless the organisation's own text already says it. */
function solvedMeasureNl(criterion: CriterionResult, defects: EvaluationDefect[], decided: Decision[], rechecks: FindingRecheck[]): string {
  const done = defects.map((defect, index) => `${defect.titleNl.replace(/\.$/, "")}. ${decided[index]!.whatNl ? `${decided[index]!.whatNl!.replace(/\.$/, "")}.` : ""}`.trim()).join(" ");
  if (/nagemeten/i.test(done)) return done;
  return `${done} ${capitalised(remeasuredNl(criterion.findings.map((finding) => finding.id), rechecks, formDate))}.`;
}

/** The measure for a criterion that is not solved yet, as the single text field of the invulassistent takes it. */
function openMeasureNl(criterion: CriterionResult, evaluation: Evaluation, input: StatementInput, decisions: Decision[], rechecks: FindingRecheck[]): string {
  const { defects, decided } = criterionDecisions(criterion, evaluation, decisions);
  if (decided.some((decision) => decision !== undefined)) {
    return defects
      .map((defect, index) => {
        const decision = decided[index];
        const title = defect.titleNl.replace(/\.$/, "");
        if (decision?.decision === "gepland") return `${title}. ${decision.whatNl ? `${decision.whatNl.replace(/\.$/, "")}. ` : ""}Klaar uiterlijk ${formDay(decision.date!)}.`;
        if (decision?.decision === "opgelost") return `${title}. Opgelost op ${formDay(measureDate(decision)!)}.`;
        return `${title}: ${decision ? decisionNl(decision, defect.findingIds, rechecks) : "nog niet besloten"}.`;
      })
      .join(" ");
  }
  return measureFor(criterion, evaluation, input, decisions, rechecks).textNl ?? ask("maatregel");
}

/** Copy-and-paste values for the nine steps of the invulassistent on toegankelijkheidsverklaring.nl. */
export function renderAnswerSheet(evaluation: Evaluation, input: StatementInput, decisions: Decision[] = [], rechecks: FindingRecheck[] = []): string {
  const statement = renderStatement(evaluation, input, { concept: true, decisions, rechecks });
  const legal = evaluation.criteria.filter((criterion) => criterion.versions.includes(LEGAL_VERSION));
  const failed = legal.filter((criterion) => criterion.outcome === "failed");
  const passed = legal.filter((criterion) => criterion.outcome === "passed").length;
  const inapplicable = legal.filter((criterion) => criterion.outcome === "inapplicable").length;
  // A criterion is marked as solved in the register only when the organisation decided "opgelost" for every defect under it.
  const decidedFor = failed.map((criterion) => ({ criterion, ...criterionDecisions(criterion, evaluation, decisions) }));
  const fixed = decidedFor
    .filter(({ defects, decided }) => defects.length > 0 && decided.every((decision) => decision?.decision === "opgelost"))
    .map((entry) => ({ ...entry, decided: entry.decided as Decision[] }));
  const unresolved = failed.filter((criterion) => !fixed.some((entry) => entry.criterion === criterion));
  const lines = [
    `# Invulblad voor de invulassistent: ${evaluation.site.name}`,
    "",
    "Het register van toegankelijkheidsverklaringen heeft geen koppeling. Neem de waarden hieronder over in de invulassistent op <https://www.toegankelijkheidsverklaring.nl>. Bij stap 4 tot en met 7 staan de vragen zoals de invulassistent ze stelt, in dezelfde volgorde. Bij de andere stappen kunnen de veldnamen afwijken; de volgorde volgt de negen stappen.",
    "",
    "## 1. Kanaal",
    "",
    "- Soort: website",
    `- Naam: ${evaluation.site.name}`,
    "",
    "## 2. Locatie",
    "",
    `- Hoofddomein: ${siteAddressOf(evaluation.site)}`,
    `- Subdomeinen en andere domeinen: ${otherDomains(evaluation, input).join(", ") || "geen"}`,
    "",
    "## 3. Status bepalen",
    "",
    `- Nalevingsstatus: ${STATUS_LABEL[statement.status]}`,
    `- Onderbouwing: ${complianceStatus(evaluation, LEGAL_VERSION).reasonNl}`,
    "",
    "## 4. Onderzoek",
    "",
    "Vul per rapport een blok in. Dit onderzoek is één rapport.",
    "",
    `- Korte beschrijving onderzoek: Automatisch WCAG-onderzoek van ${evaluation.sample.items.length} pagina's van ${evaluation.site.name} met ${madeWith(evaluation)}, volgens ${evaluation.method.name} ${evaluation.method.version}, getoetst op ${evaluation.standards.wcag.join(" en ")} (${evaluation.standards.en301549}).`,
    `- Datum onderzoek: ${formDate(evaluation.evaluatedAt)}`,
    `- Wat is onderzocht? (scope): ${[...evaluation.scope.includedNl, ...evaluation.scope.excludedNl.map((part) => `Niet: ${part.charAt(0).toLowerCase()}${part.slice(1)}`)].join("; ")}`,
    `- Hoeveel succescriteria zijn onderzocht?: ${legal.length} (WCAG ${LEGAL_VERSION} niveau A en AA, de versie waar EN 301 549 naar verwijst)`,
    `- Hoeveel van de onderzochte succescriteria zijn als voldoende beoordeeld?: ${passed + inapplicable} (${passed} voldoet en ${inapplicable} niet van toepassing). Zegt de uitleg bij deze vraag dat niet van toepassing niet meetelt, vul dan ${passed} in.`,
    "- Uitgevoerd door: Interne medewerker",
    "- Is dit een (deel)onderzoek van de techniek van het platform waarop deze website is gebaseerd?: Nee. Ja alleen als het rapport de techniek van een platform onderzoekt waarop meer sites draaien, en niet de inhoud van deze site.",
    "- Voldoet dit rapport aan de eisen die DigiToegankelijk stelt?: niet bevestigd. DigiToegankelijk vraagt dat meer dan tachtig procent van de eisen door een mens is gecontroleerd. In dit onderzoek heeft een taalmodel elk criterium beoordeeld. Kies Ja alleen als wie het rapport aftekende die controle heeft gedaan, anders Nee.",
    `- Directe link naar het onderzoeksrapport: ${input.reportUrl ?? ask("rechtstreekse openbare link, begint met https://")}`,
    "",
    "## 5. Gevonden problemen",
    "",
    ...(failed.length > 0
      ? [
          `Vink bij "Succescriteria" deze ${failed.length} aan. Ze staan zoals de lijst in de invulassistent ze noemt, in dezelfde volgorde.`,
          "",
          ...failed.map((criterion) => `- ${criterion.id} - ${criterion.titleNl} [niveau ${criterion.level}]`),
        ]
      : ["- Geen afwijkingen vastgesteld."]),
    "",
    "## 6. Fouten, alternatieven en maatregelen",
    "",
    fixed.length > 0
      ? `Kies in de tabel met fouten bij deze ${fixed.length} "Markeer als opgelost". Een fout die de organisatie nog niet heeft opgelost, laat je staan.`
      : "In de tabel met fouten is nog niets als opgelost te markeren.",
    "",
    ...fixed.flatMap(({ criterion, defects, decided }) => [
      `### ${criterion.id} ${criterion.titleNl}`,
      "",
      `- Op welke datum zijn de problemen bij dit succescriterium opgelost?: ${formDay(decided.map((decision) => measureDate(decision)!).sort().at(-1)!)}`,
      `- Welke maatregelen zijn genomen om de problemen op te lossen?: ${solvedMeasureNl(criterion, defects, decided, rechecks)}`,
      `- Alle problemen bij dit succescriterium zijn op het hele kanaal opgelost: ${
        allRemeasuredGone(criterion, rechecks)
          ? "aanvinken. Elke bevinding bij dit criterium is nagemeten en weg."
          : "alleen aanvinken als de organisatie dat zeker weet. Niet elke bevinding bij dit criterium is nagemeten als weg."
      }`,
      "",
    ]),
    "### Alternatieven en maatregelen",
    "",
    `- Welke alternatieven biedt jouw organisatie aan bezoekers die last hebben van de problemen die nog niet zijn opgelost?: ${input.alternativesNl ?? ask("alternatieven voor bezoekers")}`,
    `- Welke maatregelen neemt jouw organisatie om de problemen op te lossen?: ${
      unresolved.length > 0 ? unresolved.map((criterion) => `${criterion.id} ${criterion.titleNl}: ${openMeasureNl(criterion, evaluation, input, decisions, rechecks)}`).join(" ") : "geen, alle problemen zijn opgelost"
    }`,
    `- Op welke datum zijn de problemen uiterlijk opgelost?: ${input.targetDate ? formDay(input.targetDate) : ask("streefdatum, in de toekomst")}`,
    ...(statement.status === "C" ? [`- Aanvullend onderzoek gepland op: ${input.plannedEvaluationDate ? formDay(input.plannedEvaluationDate) : ask("datum van het aanvullende onderzoek")}`] : []),
    "",
    "## 7. Contact en klachten",
    "",
    "- Keuze: Gebruik de standaardtekst",
    `- Link naar contactpagina: ${input.contactUrl ?? ask("link naar contactgegevens, begint met https://")}`,
    `- Link naar informatie over klachtenprocedure: ${input.complaintsUrl ?? ask("link naar de klachtenprocedure, begint met https://")}`,
    `- Extra informatie (niet verplicht): ${input.additionalInformationNl ?? `Het onderzoek is automatisch uitgevoerd met ${madeWith(evaluation)}, een open-source instrument. Scripts hebben het bewijs verzameld en een taalmodel heeft elk succescriterium beoordeeld.${evaluation.signature ? " Het rapport is gelezen en afgetekend." : ""}`}`,
    "",
    "## 8. Akkoordverklaring",
    "",
    `- Datum: ${nlDate(input.approval?.date, "datum gezien en akkoord")}`,
    `- Functie van de tekenbevoegde: ${input.approval?.functionTitle ?? ask("onderscheidende functienaam")}`,
    "",
    "## 9. Publiceren",
    "",
    "- Publiceer de verklaring in het register en zet de link naar de verklaring op elke pagina van de site, gebruikelijk in de voettekst.",
    "- Zet het rapport op het adres dat bij stap 4 is ingevuld. Het adres moet rechtstreeks en openbaar zijn.",
    "",
  ];
  return `${lines.join("\n")}`;
}

/**
 * Whether the register accepts a study by loep as the basis for status A or B has not been asked of
 * BZK and Logius (#193). Until it has, `statement` says so at A or B; at C or D the statement claims no compliance.
 */
export function registerCaveatNl(status: string): string | null {
  if (status !== "A" && status !== "B") return null;
  return `of het register van toegankelijkheidsverklaringen een onderzoek met loep aanvaardt als onderbouwing van status ${status}, is niet bevestigd. BZK en Logius is dat nog niet gevraagd. Een verklaring met status ${status} op dit onderzoek publiceer je op eigen risico`;
}
