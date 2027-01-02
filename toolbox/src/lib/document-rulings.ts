import { asksForTheRest, type ExemptDocuments } from "./exemption.ts";
import { FORM_CRITERIA, hasNoForm, pagesToLookAt, type DocumentFacts } from "./documents.ts";
import { openPoint, sessionOfObservation, type PlacedRecordLike, type Verdict } from "./verdict.ts";

/*
 * Every document that was read gets a ruling of its own, under every criterion that takes documents into account.
 * A judge that found a fault on a page left three documents out of its verdict, with the signs of trouble in its
 * dossier, and nothing said so: a failure does not count what was looked at. So the verdict carries one line per
 * document, whatever its outcome, and the check refuses a verdict that leaves one out.
 */

export const DOCUMENT_RULINGS = ["finding", "noIssue", "open"] as const;

/** What a round decided about one document that was read. */
export interface DocumentRuling {
  /** The label of the document in the legend, such as "D03". */
  document: string;
  ruling: (typeof DOCUMENT_RULINGS)[number];
  /** What was seen in this document. */
  reasonNl: string;
  /** With "finding": the key of a finding that has a place in this document. */
  finding?: string;
  /** Observations of `document` on this label. */
  evidence?: string[];
}

/** A document the dossier asks a ruling on. */
export interface DocumentToRuleOn {
  document: string;
  /** The facts show that there is nothing in it this criterion is about: then no look is asked. */
  nothingNl?: string;
}

const COLOUR_CRITERIA = new Set(["1.4.1", "1.4.3", "1.4.11"]);
/** Whether the file says of all its text which letters it is: text that cannot be read is a matter of 1.1.1 too. */
const lettersAreKnown = (pdf: NonNullable<DocumentFacts["pdf"]>): boolean => pdf.unreadableText != null && pdf.unreadableText.pages.length === 0 && pdf.unreadableText.notChecked === 0;

/**
 * Why a document has nothing this criterion is about, or null when somebody has to look. Only what the file itself
 * settles: a count of zero over the whole document, or a format without the property. In doubt it is a look.
 * Of an office file nobody knows what was not read (a drawing, a form), so that is always a look.
 */
export function nothingToRuleOnNl(facts: DocumentFacts, criterion: string): string | null {
  // Conformance of a document here follows from its format alone (WCAG2ICT); Markdown is the one that stays open.
  if (criterion === "4.1.1") return facts.plain?.format === "markdown" ? null : "volgt uit het soort bestand; zie Documenten in de procedure";
  if (criterion === "2.4.2" && (facts.plain || facts.image)) return "dit soort bestand heeft geen titeleigenschap";
  if ((criterion === "3.1.1" || criterion === "3.1.2") && (facts.plain || facts.image)) return "dit soort bestand kan geen taal opgeven";
  if (COLOUR_CRITERIA.has(criterion) && facts.plain) return "platte tekst heeft geen kleuren";
  if (criterion !== "4.1.2" && FORM_CRITERIA.includes(criterion) && hasNoForm(facts)) return "geen formulier";
  const { pdf } = facts;
  if (!pdf || !pdf.structureRead || facts.partialNl) return null;
  const links = pdf.counts.links + pdf.nestedLinks + pdf.linkAnnotations;
  switch (criterion) {
    case "1.1.1":
    case "1.4.5":
      return pdf.content && pdf.counts.images === 0 && pdf.imageObjects === 0 && pdf.content.total.drawings === 0 && !pdf.scanNotCheckedNl && pagesToLookAt(facts).length === 0 && (criterion !== "1.1.1" || lettersAreKnown(pdf)) ? "geen afbeeldingen, tekeningen of gescande pagina's" : null;
    case "2.4.4":
      return links === 0 ? "geen links" : null;
    case "2.4.6":
      return pdf.counts.headings === 0 && pdf.counts.fields === 0 && pdf.bookmarks.count === 0 && !pdf.forms?.xfa ? "geen koppen, bladwijzers of formuliervelden in de tags" : null;
    case "4.1.2":
      return links === 0 && pdf.counts.fields === 0 && !pdf.forms?.xfa && !pdf.encryption.encrypted ? "geen links en geen formuliervelden" : null;
    default:
      return null;
  }
}

/** The documents the dossier asks a ruling on. Empty for a dossier from before it asked: an older verdict stays as it was accepted. */
export function documentsToRuleOn(evidence: Record<string, unknown>): DocumentToRuleOn[] {
  const rows = (evidence.documents as { ruleOnEach?: unknown } | undefined)?.ruleOnEach;
  return (Array.isArray(rows) ? rows : []).filter((row): row is DocumentToRuleOn => typeof row?.document === "string");
}

/** Whether a text names this label, and not a longer one. */
const names = (text: string, label: string): boolean => new RegExp(`(?<![\\w-])${label}(?![\\w-])`).test(text);

/** What the check on the rulings needs to know of a round. */
export interface RulingContext {
  session: string;
  /** For the finishing round: the points it was given and the documents under the exemption. */
  openPoints?: readonly string[];
  exempt?: ExemptDocuments;
  /** For the finishing round: the verdict it started from. What that settled on a document, it may take over with its observations. */
  before?: Verdict | null;
}

/** The documents a round has to rule on: all, but not the old ones it was told to leave out. */
export function documentsOfRound(evidence: Record<string, unknown>, context: Pick<RulingContext, "openPoints" | "exempt">): DocumentToRuleOn[] {
  const leftOut = context.openPoints && asksForTheRest(context.openPoints) ? context.exempt : undefined;
  return documentsToRuleOn(evidence).filter(({ document }) => !leftOut?.has(document));
}

/** What is wrong with the rulings on the documents: one for each, with a look at that document and a place where it reaches the reader. */
export function documentRulingProblems(verdict: Partial<Verdict>, evidence: Record<string, unknown>, records: ReadonlyMap<string, PlacedRecordLike & { error?: string | null }>, context: RulingContext): string[] {
  const asked = documentsOfRound(evidence, context);
  const known = new Set(documentsToRuleOn(evidence).map(({ document }) => document));
  const given = verdict.documentRulings;
  if (known.size === 0) return given === undefined || (Array.isArray(given) && given.length === 0) ? [] : ["documentRulings: the dossier has no documents that were read; leave the field out"];
  if (given !== undefined && !Array.isArray(given)) return ["documentRulings must be a list with one entry per document"];
  const rulings = (given ?? []).filter((entry): entry is DocumentRuling => entry !== null && typeof entry === "object");
  const problems: string[] = [];
  const missing = asked.filter(({ document }) => !rulings.some((entry) => entry.document === document)).map(({ document }) => document);
  if (missing.length > 0) problems.push(`documentRulings: no ruling on ${missing.join(", ")}. Every document in documents.ruleOnEach of the dossier gets one entry, whatever the outcome and also when something else failed already: look at it with "document <label>" (up to four labels in one command) and say what you saw: "finding", "noIssue" or "open"`);

  const findings = Array.isArray(verdict.findings) ? verdict.findings : [];
  const points = (Array.isArray(verdict.missingNl) ? verdict.missingNl : []).filter((point): point is string => typeof point === "string");
  const lookedAt = (ref: unknown, label: string): { own: boolean; failed: boolean } | null => {
    const record = typeof ref === "string" ? records.get(ref) : undefined;
    return record?.command === "document" && Array.isArray(record.args) && record.args.includes(label) ? { own: sessionOfObservation(ref as string) === context.session, failed: Boolean(record.error) } : null;
  };
  const seen = new Set<string>();
  rulings.forEach((entry, position) => {
    const label = entry.document;
    const at = `documentRulings[${position}] (${String(label)})`;
    if (!known.has(label)) return void problems.push(`${at}: not a document of this dossier that was read (${[...known].join(", ")})`);
    if (seen.has(label)) return void problems.push(`${at}: "${label}" has two rulings; one entry says everything about it`);
    seen.add(label);
    if (!DOCUMENT_RULINGS.includes(entry.ruling)) return void problems.push(`${at}: ruling must be one of ${DOCUMENT_RULINGS.join(", ")}; what belongs to another criterion is "noIssue" here, with an entry in crossCandidates`);
    if (typeof entry.reasonNl !== "string" || entry.reasonNl.trim().length < 10) problems.push(`${at}: reasonNl says what you saw in this document`);

    const here = findings.filter((finding) => (Array.isArray(finding?.locations) ? finding.locations : []).some((location) => location?.page === label));
    if (entry.ruling === "finding" && !here.some((finding) => finding.key === entry.finding)) problems.push(`${at}: "finding" names the key of a finding in this verdict that has a place in this document: a location with "page": "${label}". Give the finding that place, or this document a finding of its own`);
    if (entry.ruling !== "finding" && here.length > 0) problems.push(`${at}: ${here.map((finding) => `"${finding.key}"`).join(", ")} has a place in this document, so the ruling is "finding"`);
    const naming = points.filter((point) => names(point, label));
    if (entry.ruling === "open") {
      if (verdict.outcome === "passed" || verdict.outcome === "inapplicable") problems.push(`${at}: a "${verdict.outcome}" outcome cannot leave a document open. What the procedure itself leaves open for this kind of file is a limit of the procedure, and no reason for "open"`);
      if (naming.length === 0) problems.push(`${at}: "open" needs a point in missingNl that names ${label} and says what could not be decided`);
    }

    if (asked.find(({ document }) => document === label)?.nothingNl && entry.ruling === "noIssue") return;
    if (entry.ruling === "open" && naming.some((point) => openPoint(point).kind?.prefix === "budget op")) return;
    const looks = (Array.isArray(entry.evidence) ? entry.evidence : []).map((ref) => ({ ref, look: lookedAt(ref, label) }));
    const before = Array.isArray(context.before?.documentRulings) ? context.before.documentRulings.find((earlier) => earlier?.document === label && earlier.ruling === entry.ruling && earlier.ruling !== "open") : undefined;
    const counts = looks.some(({ ref, look }) => look && (look.own ? !look.failed || entry.ruling === "open" : !look.failed && before?.evidence?.includes(ref)));
    if (!counts) problems.push(`${at}: evidence needs an observation of "document ${label}" from session "${context.session}"${context.before ? ", or the one the verdict before yours gave for the same ruling on it" : ""}. The dossier and the look of another agent say what to look for, not what you saw`);
  });
  return problems;
}

/** What the task says about the rulings: nothing when the dossier asks for none. */
export function documentRulingsNl(evidence: Record<string, unknown>, session: string, round: "judge" | "final" | "finish"): string {
  const asked = documentsToRuleOn(evidence);
  if (asked.length === 0) return "";
  const look = asked.filter(({ nothingNl }) => nothingNl === undefined).map(({ document }) => document);
  const nothing = asked.filter(({ nothingNl }) => nothingNl !== undefined).map(({ document }) => document);
  const whoseNl =
    round === "finish"
      ? " Wat het oordeel hiervoor over een document al vaststelde en geen open punt raakt, mag je overnemen met dezelfde uitspraak en het nummer van de waarneming dat daar staat; over de andere beslis je met je eigen waarneming. Zegt een open punt dat je een document buiten beschouwing laat, geef het dan geen regel."
      : round === "final"
        ? " De regels van de beoordelaar neem je niet over: kijk zelf in elk document, ook als de uitkomst al `failed` is. Zie je iets wat hij oversloeg, dan is dat een bevinding (`V1`)."
        : "";
  return [
    `- \`documentRulings\`: één regel per ingelezen document, bij elke uitkomst, ook als je al ergens een fout vond: \`{ "document": "${asked[0]!.document}", "ruling": "finding | noIssue | open", "reasonNl": "Wat je in dit document zag, met aantallen.", "finding": "F1", "evidence": ["${session}-0008"] }\`. Dit onderzoek heeft er ${asked.length}: ${asked.map(({ document }) => document).join(", ")}.`,
    `  - \`finding\`: er is iets mis. Noem de \`key\` van een bevinding die dit document bij \`locations\` heeft. \`noIssue\`: niets mis onder dit criterium. \`open\`: niet te beslissen, met een punt in \`missingNl\` dat het document bij zijn label noemt; dat kan niet samen met \`passed\` of \`inapplicable\`.`,
    look.length > 0 ? `  - Kijk zelf in ${look.join(", ")} en zet het nummer van je waarneming met \`document\` in \`evidence\`. Met \`document ${look.slice(0, 4).join(" ")}\` lees je er hooguit vier in één commando; zoek daarna per document op wat de procedure vraagt. Noemt het dossier pagina's om te bekijken (\`pagesToCompare\` of \`pagesToLookAt\`), dan vraagt \`noIssue\` dat die zijn geopend, ook als de uitkomst \`failed\` is.${whoseNl}` : "",
    nothing.length > 0 ? `  - In ${nothing.join(", ")} staat volgens het bestand niets waar dit criterium over gaat (\`documents.ruleOnEach\`, \`nothingNl\`). Die krijgen ook een regel; kijken hoeft niet en \`evidence\` mag weg.` : "",
  ]
    .filter(Boolean)
    .join("\n");
}
