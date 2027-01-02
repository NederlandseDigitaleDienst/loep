import { EXEMPTION_DATE_NL, KIND_NAME_NL, kindsNl, notReadByLimitNl } from "./documents.ts";
import { PARTY_NL, withdrawnFindings, type AdjustedBy } from "./adjustment.ts";
import { BASIS_NL } from "./basis.ts";
import { pageIndex, type Defect } from "./defects.ts";
import { aiGeneratedMark, changedSinceCommit, closeCutQuote, versionAccuracyNl, complianceStatus, evaluationHash, idsAcrossVersionsNl, knownCommit, madeWith, sweepMadeWith, openCriteria, OUTAGE_NL, OUTCOME_LABEL, type ComplianceStatus, type CriterionOutcome, type CriterionResult, type Evaluation, type ReportFinding, type Signature } from "./evaluation.ts";
import { modelOf } from "../instruments/methods/registry.ts";
import { signatureIsCurrent } from "../commands/sign.ts";
import { extensionsNl } from "./budget.ts";
import { keyCheckLinesNl } from "./keycheck.ts";
import { modelsNl } from "./models.ts";
import { NOT_SENT, notSentOrigins, OPEN_POINT_KINDS, openPoint, OUTSIDE_SCOPE, passedOnPlace, SEVERITIES, UNREACHABLE, waitsOnlyOnSending, type CrossLoop, type FindingMove, type Outcome } from "./verdict.ts";
import { furtherOrigins, siteAddressOf } from "./origins.ts";
import { readsAllowedNl } from "./reads.ts";
import { compareCriterionIds, type WcagVersion } from "./wcag.ts";
import { EVERYONE, GROUPS, groupLabelNl, groupsFor, type AffectedGroup } from "./groups.ts";
import { CONSEQUENCE_CLAUSE_NL, CONSEQUENCES, notWeighedNl, TASK_ALL, type Consequence } from "./weighing.ts";
import { LEGAL_VERSION } from "./statement.ts";
import { DECISION_LABEL_NL, decisionLabelNl, measureDate, NO_DATED_MEASURE_NL, NOT_REMEASURED_NL, remeasuredNl, type Decision, type DecisionKind, type DecisionLayer } from "./decisions.ts";
import { deriveHistory, type HistoryDerived } from "./history.ts";
import { dateTimeNl, recordedNl } from "./recorded.ts";
import type { CheckedRecheck, RecheckPlace } from "../commands/recheck.ts";

/**
 * The report as Markdown, and everything the PDF template needs that it cannot work
 * out from the evaluation on its own. Both renderings draw their fixed sentences from
 * here, so the Markdown and the PDF cannot drift apart.
 */

export const OUTCOME_ORDER: CriterionOutcome[] = ["passed", "failed", "inapplicable", "cantTell", "untested"];

/**
 * What the report shows as the outcome of a criterion. "nothingFound" is "cantTell" in the
 * data: no deviation was found, but not everything was measured. It is shown apart so a
 * reader can tell it from a question that is really open; it never counts as a pass.
 */
export type ShownOutcome = CriterionOutcome | "nothingFound";
export const shownOutcome = (criterion: CriterionResult): ShownOutcome => (criterion.outcome === "cantTell" && criterion.nothingFound ? "nothingFound" : criterion.outcome);
export const SHOWN_LABEL: Record<ShownOutcome, string> = { ...OUTCOME_LABEL, nothingFound: "Geen afwijking gevonden, niet volledig gemeten" };
/** The outcomes in the order of the tables; the extra one only when it occurs, so an evaluation without it reads as before. */
const shownOrder = (evaluation: Evaluation): ShownOutcome[] => (evaluation.criteria.some((criterion) => shownOutcome(criterion) === "nothingFound") ? ["passed", "failed", "inapplicable", "nothingFound", "cantTell", "untested"] : OUTCOME_ORDER);

function shownTally(evaluation: Evaluation, version: WcagVersion): Record<ShownOutcome, number> & { total: number } {
  const relevant = evaluation.criteria.filter((criterion) => criterion.versions.includes(version));
  const tally = { passed: 0, failed: 0, inapplicable: 0, nothingFound: 0, cantTell: 0, untested: 0, total: relevant.length };
  for (const criterion of relevant) tally[shownOutcome(criterion)]++;
  return tally;
}

/** Every outcome is shown as a shape plus its label, never as a colour alone. */
export const OUTCOME_SYMBOL: Record<ShownOutcome, string> = {
  nothingFound: "◐",
  passed: "●",
  failed: "✕",
  inapplicable: "−",
  cantTell: "?",
  untested: "○",
};

const SEVERITY_RANK: Record<ReportFinding["severity"], number> = { blokkerend: 0, hoog: 1, midden: 2, laag: 3 };
export const STATUS_LABEL: Record<ComplianceStatus, string> = {
  A: "status A (voldoet volledig)",
  B: "status B (voldoet gedeeltelijk)",
  C: "status C (eerste maatregelen genomen)",
  geen: "geen status",
};
export const VERSIONS: WcagVersion[] = ["2.2", "2.1"];
/** A card in the main part names this many places; a finding with more has them all in appendix A. */
const PLACES_ON_CARD = 3;

/** Fixed sentences that appear in both renderings. */
type ScopeFrame = NonNullable<Evaluation["scope"]["frames"]>[number];

/** One embedded frame under the scope: what it is, whether it counts, why, and who decided when that was a person. */
export const scopeFrameNl = (frame: ScopeFrame): string =>
  `${frame.descriptionNl} (${frame.address}): ${frame.kindNl}. ${frame.standingNl}.${frame.reasonNl ? ` Reden: ${frame.reasonNl.replace(/\.$/, "")}.` : ""}${frame.decidedBy ? ` Bepaald door: ${frame.decidedBy}.` : ""}`;

export const REPORT_TEXT = {
  scopeFrames: "Ingesloten vensters, per venster wat het is en of het meetelt",
  title: "Toegankelijkheidsonderzoek",
  /** The chapters of the main part and of the appendices, in every form of the report. */
  chapter: {
    summary: "Samenvatting",
    history: "Rondes",
    defects: "Gebreken",
    findings: "Bevindingen",
    investigate: "Nog uitzoeken",
    criteria: "Uitkomst per criterium",
    about: "Over dit onderzoek",
    appendixA: "Bijlage A: onderbouwing per criterium",
    appendixB: "Bijlage B: verantwoording van het onderzoek",
    appendixC: "Bijlage C: gebreken per kerntaak, groep, onderdeel en pagina",
  },
  /** In the chapter about the tools, next to the models of the agents: who wrote the summary for the leadership and what holds it to the report. `{model}` is the model the writer gave. */
  executiveLabel: "Samenvatting bovenaan het rapport",
  executiveNote: "Geschreven door een taalmodel{model}, uit de tekst van dit rapport zonder de bijlagen. Een script heeft de tekst aan het rapport gehouden: de status, de norm, elk getal en de gebreken waarop ze rust komen uit het onderzoek. Of een zin iets zegt wat het rapport niet zegt, kan het script niet zien. Daarom heeft een tweede taalmodel{reader} elke zin naast het rapport gelegd en aangewezen waar die staat. Ook dat model kan zich vergissen; wie het rapport tekent, leest de samenvatting mee.",
  concept: "Concept, niet afgetekend",
  staleSignature: "De handtekening hoort bij een eerdere versie van dit onderzoek.",
  scoreNote: "\"Niet van toepassing\" telt niet mee als \"Voldoet\". \"Kan niet bepalen\" en \"Niet beoordeeld\" zijn open: daar is nog geen oordeel.",
  scoreNoteNothingFound: "\"Geen afwijking gevonden, niet volledig gemeten\" is ook open en telt niet mee als \"Voldoet\": er is niets fout gevonden, maar niet alles is gemeten. Wat er wel is gemeten, staat in bijlage A.",
  measured: "Dekking",
  performedBy: "In eigen beheer",
  // Where the report came from: the toolbox measures, a person judges.
  madeWith: "Gemaakt met",
  instrument: "een instrument dat meet en bewijs vastlegt; het oordeel is van wie het rapport aftekent",
  followsUp: "Heronderzoek",
  notSigned: "Nog niet afgetekend",
  noAssistiveTechnology: "Er is geen hulpsoftware gebruikt.",
  browserNotUsed: "niet gebruikt in dit onderzoek",
  dirty: "Let op: de toolbox bevatte wijzigingen die niet in deze commit staan. De commit beschrijft dus niet precies de code die is gebruikt.",
  // A toolbox installed as a plugin is no git repository: there is no commit to name.
  commitUnknown: "onbekend (niet gemaakt vanuit een git-repository)",
  componentIntro: "Bevindingen in hetzelfde onderdeel zijn vaak met één aanpassing op te lossen. Daarom staan ze hier bij elkaar, elk met het nummer dat naar de bevinding verwijst.",
  openLink: "Nog uitzoeken",
  pageIntro: "Een bevinding staat hier bij elke pagina waar een plek is aangewezen. Het probleem kan op meer pagina's spelen; dat staat bij de bevinding zelf.",
  defectIntro: "De gebreken met de grootste gevolgen staan vooraan. Een gebrek is één ding dat hersteld moet worden; het kan onder meer criteria vallen.",
  adviceNote: "Een stuk HTML in een oplossing toont wat de browser moet krijgen, niet per se wat er in de bron verandert. Meet na een wijziging aan ruimte of breedte opnieuw op 320 pixels en op een tussenbreedte, zoals 500 pixels.",
  noDefects: "Er zijn geen gebreken gevonden.",
  card: { wrong: "Wat er mis is", who: "Wie er last van heeft", fix: "Oplossing", where: "Waar", also: "Hetzelfde gebrek geeft ook een bevinding bij" },
  /** The earlier rounds of a follow-up (#150). */
  history: {
    intro: "Dit is een heronderzoek. De tabel telt de criteria van WCAG 2.2, de nieuwste ronde onderaan.",
    head: ["Ronde", "Gemaakt met", "Pagina's", "Voldoet niet", "Voldoet", "Niet van toepassing", "Open", "Gebreken"],
    notCounted: "niet geteld",
    caution: "Deze rondes zijn niet op dezelfde manier gemeten. Een verschil kan ook daaruit komen, en niet uit de site.",
    returned: "Teruggekomen na het besluit opgelost",
    returnedTag: "Teruggekomen",
    gone: "Niet meer gevonden",
    goneIntro: "Niet meer gevonden is niet hetzelfde als hersteld. Per gebrek staat erbij of dit onderzoek de plek heeft bekeken.",
    onCard: "Geschiedenis",
  },
  statusMeaning: "Wat de status betekent",
  /** What a finding has in appendix A besides what its card in the main part says. */
  detail: { finding: "Bevinding", onCard: "Beschreven bij het gebrek", places: "Alle plekken", severity: "Ernst", owner: "Eigenaar", component: "Onderdeel", vendor: "Raakt een element van de leverancier", pages: "Pagina's", check: "Controle" },
  weighing: {
    stopped: "Wie loopt vast",
    becauseOne: "Dat komt door het gebrek",
    becauseMore: "Dat komt door deze gebreken:",
    togetherOne: "Dat komt door de bevindingen samen van het gebrek",
    togetherMore: "Geen van deze gebreken houdt hen alleen tegen:",
    perTask: "Gebreken per kerntaak",
    taskColumns: ["Kerntaak", "Blokkerend", "Midden", "Laag"],
    everyTask: "Elke kerntaak",
    noTask: "Geen kerntaak",
    perGroup: "Gebreken per groep",
    perGroupIntro: "De tabel telt per groep bezoekers hoeveel gebreken haar hinderen, en met welk gevolg.",
    columns: ["Groep", "Kan het niet", "Alleen met een omweg", "Met extra moeite", "Criteria nog open"],
    /** What each consequence means, in the order of the columns 2 to 4; it follows the name of its column. */
    consequences: ["langs de eigen manier van werken is er geen weg.", "de bezoeker moet een andere weg zoeken, zoals een andere pagina.", "de eigen weg werkt, maar kost meer tijd of zoeken."],
    perGroupNote:
      "De laatste kolom telt de criteria die voor deze groep nodig zijn en waarover het onderzoek nog geen oordeel heeft. Wat daar wordt gevonden, kan de telling veranderen. De groepen komen uit EN 301 549, de norm waar de wet naar verwijst. Een groep is geen aandoening: één bezoeker kan in meer groepen vallen, en een gebrek dat meer groepen hindert, telt bij elke groep.",
    task: "Kerntaak",
    noGroup: "Uit de bevinding blijkt geen gevolg voor een groep bezoekers.",
    unsure: "De ernst kan anders uitvallen.",
  },
  // What one examined place in appendix A came to, as the verdict says in its ruling.
  ruling: { finding: "gebrek", noIssue: "in orde", open: "open, nog niet vastgesteld", otherCriterion: "doorgegeven aan een ander criterium", outcome: "Uitkomst", seeFinding: "zie bevinding" },
  measuredStates: "Gemeten toestanden",
  samplePageTypes:
    "Per paginatype uit het sitemodel: hoeveel unieke pagina's het heeft, hoeveel daarvan in de steekproef staan en waarom die. Een groot paginatype krijgt naast de voorbeeldpagina van de verkenner extra pagina's, gekozen op wat hun inhoud toevoegt aan de pagina's van dat type die er al in staan: afbeeldingen, tabellen, formulieren, video, geluid, ingesloten vensters, koppen, lijsten en lengte. Bij elke pagina hierboven staat wat ze toevoegt.",
  defectPageIntro: "Een gebrek staat hier bij elke pagina waar een van zijn bevindingen een plek aanwijst. Het kan op meer pagina's spelen; dat staat bij het gebrek.",
  noHigherStatus: "Zolang er een criterium open is, is status A of B niet mogelijk.",
  unfinished: "Wat dit onderzoek niet heeft vastgesteld, sluit een nieuwe meting of een persoon die het vaststelt.",
  ownerOpen: "Daar kan geen instrument verder mee: een persoon legt het antwoord vast, en daarna telt het mee in de uitkomst.",
  ownerOpenNotSent: "Daar is geen persoon voor nodig: een instrument meet het in een nieuw onderzoek dat mag versturen, zie \"Nog uitzoeken\".",
  ownerOpenBudget: "Daar is geen oordeel van een persoon voor nodig: dit onderzoek mocht versturen, maar het budget voor versturen was op. Gaat het budget omhoog, dan meet een nieuwe afmaakronde ze in dit onderzoek, zie \"Nog uitzoeken\".",
  ownerOpenMixedBudget: "Die meet een nieuwe afmaakronde in dit onderzoek zodra het budget voor versturen omhoog gaat, zie \"Nog uitzoeken\". Bij de andere kan geen instrument verder: een persoon legt het antwoord vast, en daarna telt het mee in de uitkomst.",
  ownerOpenSendingBoth: "Daar is geen oordeel van een persoon voor nodig. Waar het budget op was, meet een nieuwe afmaakronde ze zodra het budget omhoog gaat; de andere meet een instrument in een nieuw onderzoek dat mag versturen. Zie \"Nog uitzoeken\".",
  ownerOpenMixed: "Die meet een instrument in een nieuw onderzoek dat mag versturen, zie \"Nog uitzoeken\". Bij de andere kan geen instrument verder: een persoon legt het antwoord vast, en daarna telt het mee in de uitkomst.",
  personFound: "Vastgesteld door een persoon",
  personAdjusted: "Bijgesteld door een persoon",
  disputed: "Bevindingen op een betwiste lezing",
  disputedIntro: "Bij deze bevindingen zijn Nederlandse en Belgische onderzoeksbureaus het niet eens over de lezing van de norm, of wijkt loep af van wat zij hebben afgesproken. Een ander bureau kan hier dus anders oordelen. De bevindingen tellen gewoon mee. De status achter elk punt komt uit de lijst in deze versie van loep.",
  personFailed: "Door een persoon vastgesteld",
  personFailedIntro: "Bij deze criteria heeft een persoon vastgesteld dat de site niet voldoet. Er staat geen bevinding van een instrument achter: wat er mis is, staat in het antwoord van die persoon, of in de reden waarom die het oordeel bijstelde.",
  answers: "Vastgesteld door een persoon, niet door een instrument",
  before: "Het oordeel dat hiervoor stond",
  exempt: "Telt niet mee: op een document van voor 23 september 2018, dat de wet uitzondert zolang het niet nodig is voor een lopend proces",
  loops: "Door twee criteria bekeken, hoort bij geen van beide",
  establishedBy: "Vastgesteld door",
  versionAccuracy: "Nauwkeurigheid van deze versie",
  recommendations: "Aanbevelingen",
  recommendationsIntro: "Geen eis van WCAG: deze punten maken de site beter en tellen niet mee voor de uitkomst of de status.",
  investigate: {
    owner: "Dit moet een mens nagaan",
    ownerIntro: "Dit kan geen instrument vaststellen, of het vraagt een keuze. Achter elk criterium staat de uitkomst van nu.",
    toCheck: "Ook nakijken bij een criterium dat niet voldoet",
    toCheckIntro:
      "Op deze plekken zag de beoordelaar van een ander criterium iets dat hier hoort. Niemand heeft het daarna beoordeeld, omdat het criterium al niet voldeed. Kijk ze na bij het herstel: er kan een gebrek zitten dat nog niet in dit rapport staat.",
    notSent: "Pas te meten als het onderzoek mag versturen",
    notSentBudget: "Pas te meten met een hoger budget voor versturen",
    notSentBudgetIntro:
      "Dit onderzoek mocht versturen, maar het budget daarvoor was op. Wat pas na een bericht of formulier verschijnt, is hier daarom niet gemeten. Gaat het budget omhoog, dan meet een instrument het alsnog; hoe dat gaat, staat in bijlage B.",
    notSentIntro:
      "Dit onderzoek mocht hier niets versturen. Wat pas na een bericht of formulier verschijnt, is daarom niet gemeten. Een instrument meet het zodra de eigenaar van de site versturen toestaat; hoe dat gaat, staat in bijlage B.",
    howToSend: "Meten wat pas na versturen verschijnt",
    unreachable: "Niet bereikbaar tijdens het onderzoek",
    unreachableIntro:
      "Dit deel van de site laadde bij herhaalde pogingen niet, terwijl de rest wel laadde. Of bezoekers er ook last van hadden, is niet vastgesteld. Een nieuwe meting stelt het vast zodra het weer laadt.",
    unsorted: "Open punten zonder soort",
    unsortedIntro: "Bij deze punten is niet vastgelegd of ze werk zijn voor de eigenaar van de site of over het onderzoek gaan.",
    appendix: "Open, voor een volgende meting",
    limits: "Beperking van dit onderzoek, de uitkomst hangt er niet van af",
  },
  vendorIntro: "Deze bevindingen raken een element van de leverancier. Dat zegt waar het gebrek zit, niet wie het moet herstellen: de oorzaak kan in het component liggen of in de manier waarop de site het gebruikt. Ga per bevinding na welke van de twee het is.",
  instrumentsIntro: "Elke meting van een agent is door een of meer van deze hulpmiddelen beantwoord. De lijst is geteld uit de vastgelegde waarnemingen: ze noemt wat in dit onderzoek is gebruikt, niet wat op de machine stond. Onder Pakketten hierboven staan alle pakketten waarmee de toolbox draait, ook die alleen de metingen vooraf op elke pagina deden. Alle hulpmiddelen zijn open source; de licentie van elk staat in evaluation.json en in de repository van de toolbox.",
  appendixIntro:
    "Deze bijlage is naslag. Per criterium staat hier wat is onderzocht, hoe, en wat daarbij is waargenomen, met de volledige toetsing van het oordeel. Een bevinding die in de hoofdtekst als gebrek is beschreven, heeft hier alleen de gegevens die daar niet staan.",
  shortVersion: "korte versie",
  appendixApart:
    "Dit is de korte versie: de bijlagen staan in het volledige rapport, het bestand rapport.pdf, gemaakt uit dezelfde evaluatie en met hetzelfde kenmerk. Bijlage A onderbouwt elk criterium, bijlage B verantwoordt het onderzoek en bijlage C ordent de gebreken per kerntaak, groep, onderdeel en pagina.",
  aboutMore: "De scope, de steekproef met alle pagina's, het gereedschap, de werkwijze en de beperkingen staan in bijlage B.",
  procedureLimits: "De beperking van de procedure staat per criterium in bijlage A.",
  model: "Beoordelend model, zoals opgegeven",
  modelNote: "opgegeven door wie het onderzoek uitvoerde; de toolbox legt niet zelf vast welk model draaide",
  modelNoteOperator: "opgegeven door wie het onderzoek uitvoerde",
  agentModels: "Model per rol, zoals elke agent het zelf opgaf",
  agentModelsNote: "Elke agent gaf bij de start van de sessie zelf het model op waarop die draaide, of onbekend als de agent het niet wist. De toolbox legt dat vast en kan het niet controleren.",
  extensions: "Verlengd budget",
  extensionsNote: "Een agent kan het budget van zijn sessie hooguit twee keer zelf verlengen, elke keer met de helft van waarmee hij begon. De reden die hij opgaf, staat in het sessiebestand van de run.",
  trace: { judge: "Oordeel beoordelaar", final: "Eindoordeel (verificatie)", finish: "Afmaakronde" },
  traceIntro: "Met deze gegevens is na te gaan welke code, welke procedure en welk bewijs tot elk oordeel hebben geleid. De hashes zijn ingekort tot de eerste acht tekens.",
  sampleMethod: {
    census: "Alle pagina's onderzocht",
    "structured-plus-random": "Gerichte keuze, aangevuld met willekeurige pagina's",
    "fixed-list": "Vaste lijst van pagina's, vooraf opgegeven",
  },
  sampleKind: { structured: "Gericht", random: "Willekeurig", embedded: "Ingesloten venster" },
  forB: {
    missing: "Wat er nog ontbreekt voor status B",
    rests: "Waar status B op rust",
    restsNoDefect: "Waar de status op rust",
    chapter: "De besluiten staan in het hoofdstuk",
  },
  executiveCut: "Zinnen die de tweede lezer niet in het rapport terugvond, heeft loep weggelaten, met de zin erachter als die ernaar verwees. Waar daardoor de uitkomst kon ontbreken of wie er vastloopt, heeft loep dat zelf in de samenvatting gezet. Daarna is de hele tekst opnieuw gelezen.",
  executiveAbsent: {
    unread: "Er is een samenvatting geschreven, maar de tweede lezer heeft niet elke zin naast het rapport gelegd. Daarom staat ze niet in dit rapport, en opent het met de uitkomst zoals loep die zelf opschrijft.",
    refuted: "Er is een samenvatting geschreven, maar de tweede lezer vond er iets in wat het rapport niet zegt. Daarom staat ze niet in dit rapport, en opent het met de uitkomst zoals loep die zelf opschrijft.",
  },
  executiveBeforeDecisions: "Deze samenvatting is geschreven vóór de besluiten van de organisatie. Wat er per gebrek is besloten, staat in het hoofdstuk",
  measures: {
    title: "Maatregelen en beslissingen",
    intro:
      "Wat de organisatie na het aftekenen per gebrek heeft besloten, met de zwaarste gebreken eerst. Een besluit is geen deel van het onderzoek en valt niet onder het zegel: het kan later veranderen, en het eerdere besluit blijft dan bewaard. \"Opgelost\" is wat de organisatie zegt. Of een gebrek echt weg is, laat pas een nieuwe meting op de site zien, en of een criterium dan voldoet, pas een nieuw oordeel over het hele criterium.",
    what: { opgelost: "Hersteld", gepland: "Wat er gebeurt", zienswijze: "Reden", onevenredig: "Afweging", onbesloten: "Toelichting" },
    date: { opgelost: "Hersteld op", gepland: "Klaar uiterlijk" },
    alternative: "Alternatief voor bezoekers",
    by: "Besloten door",
    earlier: "Eerder besloten",
    remeasured: { lead: "Nagemeten, zie bijlage D", clause: "Een nameting van de bevinding zegt niet dat het criterium nu voldoet." },
  },
  rechecks: {
    title: "Bijlage D: nametingen na het onderzoek",
    intro:
      "Na het onderzoek is per bevinding op de site van die dag opnieuw gemeten of het gebrek er nog is, op dezelfde plek, door een agent met instrumenten, zoals de verifieerder in het onderzoek deed. Hier staan alleen de nametingen die de controle haalden. Ze vallen buiten het zegel en buiten de handtekening: wie tekent, tekent het verzegelde onderzoek, niet deze nametingen. Ze veranderen geen oordeel in het rapport. Een bevinding die is opgelost, zegt niet dat het criterium nu voldoet: dat zegt pas een nieuw oordeel over het hele criterium op de hele steekproef.",
    measuredAt: "Nagemeten op",
    where: "Waar",
    places: "Gemeten in",
    observed: "Wat de meting liet zien",
    reason: "Waarom niet na te gaan",
    evidence: "Waarnemingen",
  },
} as const;

/** The compliance status as the front of the report shows it: provisional until somebody signs. */
export interface StatusLine {
  /** "Voorlopige status: C (eerste maatregelen genomen)", or without "voorlopige" when signed. */
  headingNl: string;
  provisional: boolean;
  /** Under a provisional status: where it comes from and when it counts. */
  noteNl: string | null;
  /** How many criteria are open and why: what asks a person or a choice, and what the evaluation itself did not establish. */
  openNl: string;
  /** True when a criterion is open through the evaluation itself: the evaluation is not finished. */
  unfinished: boolean;
  /** The status per WCAG version that the heading names, for a rendering that shows the letter on its own. */
  status: Record<WcagVersion, ComplianceStatus>;
}

/** The texts about how the judgment was reached: a judge and a verifier, both with instruments. */
export interface ChainText {
  honestNl: string;
  /** How often the verifier came to another outcome than the judge, and what happened to the findings. */
  agreementNl: string;
  enginesNl: string;
  /** The steps of the evaluation in order. */
  stepsNl: { nameNl: string; textNl: string }[];
  /** Whether forms could be submitted; null when the evaluation does not say. */
  writesNl: string | null;
  /** Which POST requests that only read were let through, such as a question to a search service; null when there were none. */
  readsNl: string | null;
  challengeLabel: string;
  droppedLabel: string;
  verification: { reproduced: string; added: string; unverified: string; repeated: string };
}

export interface CriterionBrief {
  /** What a person recorded about open points of this criterion, one line per answer. Empty when there is none. */
  answersNl: string[];
  /** That the outcome is a person's, in a few words for the table of outcomes; null when it is not. */
  personNl: string | null;
  /** What a person withdrew or adjusted (#339): what it is about, and why, what was checked and by whom. Empty when there is nothing. */
  adjustedNl: { titleNl: string; linesNl: string[] }[];
  /** How many findings were withdrawn, in a few words for the table of outcomes; null when there are none. */
  withdrawnCountNl: string | null;
  /** The verdict that stood before the one that counts: what it concluded and what it left open. Empty when the verifier's verdict counts. */
  beforeNl: string[];
  /** How firm the verdict is, in one line. */
  certaintyNl: string;
  /** What each round concluded, for the appendix. */
  roundsNl: string;
  /** The open points in one line for the table of outcomes: how many and why; null when there are none. */
  openWhyNl: string | null;
  /** How many of them stand in full under "Nog uitzoeken"; the others are in appendix A. Null when none does. */
  openListedNl: string | null;
  /** For a criterion without a deviation that was not fully measured: what was measured. Null otherwise. */
  coverageNl: string | null;
  /** The open points about the evaluation itself, in full: they stand in the appendix. */
  toolboxPointsNl: string[];
  /** What this investigation could not settle in a criterion whose outcome stands without it (#318), in full. Empty when there is none. */
  limitsNl: string[];
  /** What this criterion and another passed on to each other, one line each with what both said. Empty when there is none. */
  loopsNl: string[];
  /** The findings that lie only on documents under the exemption for old office files, one line each with the document and its date. Empty when there is none. */
  exemptNl: string[];
  /** How many those are, in a few words for the table of outcomes; null when there are none. */
  exemptCountNl: string | null;
  /**
   * What each examined place in appendix A came to, in the order of the observations: the ruling
   * in words and, for a defect, the finding in the main part it points at. Null for a place in a
   * verdict from before observations had a ruling.
   */
  placesNl: ({ labelNl: string; findingId: string | null } | null)[];
}

/** The open points of one criterion that stand in the chapter "Nog uitzoeken" in full. */
export interface OpenGroup {
  criterion: string;
  outcomeNl: string;
  pointsNl: string[];
  /** The first place this criterion stands in that chapter: links to its open points land here. */
  anchor: boolean;
}

/** The points that stay open only because the run may not send, and the one declaration at inventory that would have let it. */
export interface NotSent {
  items: OpenGroup[];
  /** The criteria whose every open point is of this kind: one declaration is all they wait for. */
  onlyCriteria: string[];
  /** The sentence before the flags. */
  declarationNl: string;
  /** The flags of inventory, with the origin when the points name exactly one. */
  flags: string;
  /** Which origin to declare, and that it can be the origin of an embedded frame alone. */
  originNl: string;
  /** Only when every point waits for a higher budget, not for permission: the heading and the introduction for that. Absent: those of `REPORT_TEXT.investigate.notSent`. */
  headingNl?: string;
  introNl?: string;
}

/** One recommendation as the report lists it. */
export interface RecommendationItem {
  id: string;
  criterion: string;
  /** The recommendation rule of the procedure, such as "A1". */
  rule: string;
  titleNl: string;
  observedNl: string;
  recommendationNl: string;
  /** Each place with its page, in words of the page where there are any. */
  placesNl: string[];
}

/** Where a recommendation is, as plain text for both reports: words of the page first, as with a finding, and the spot as described when there are none. */
function recommendationPlaceNl(location: { page: string; where: string; heading?: string; text?: string; wholePage?: boolean }): string {
  if (location.wholePage) return `${location.page}: de hele pagina`;
  const words = [location.heading ? `onder de kop \u201c${location.heading}\u201d` : "", location.text ? `bij \u201c${location.text}\u201d` : ""].filter((part) => part !== "");
  return `${location.page}: ${words.length > 0 ? words.join(", ") : location.where}`;
}

export function recommendationItems(evaluation: Evaluation): RecommendationItem[] {
  return [...evaluation.criteria]
    .sort((a, b) => compareCriterionIds(a.id, b.id))
    .flatMap((criterion) => (criterion.recommendations ?? []).map((entry) => ({ id: entry.id, criterion: criterion.id, rule: entry.rule, titleNl: entry.titleNl, observedNl: entry.observedNl, recommendationNl: entry.recommendationNl, placesNl: entry.locations.map(recommendationPlaceNl) })));
}

/** A finding that rests on a reading the audit firms disagree on: whoever signs sees which those are (#969). */
export interface DisputedItem {
  cardId: string;
  findingId: string;
  criterion: string;
  titleNl: string;
  readings: { nameNl: string; statusNl: string; url: string }[];
}

export interface ReportDerived {
  /** How many pages the sample has, and how many of those were not measured. */
  examinedPagesNl: string;
  /** Per page label, what the sample says of a page that was not measured. Empty when all were. */
  unmeasuredNl: Record<string, string>;
  /** The findings on a disputed reading, in the order of the criteria. Empty when there is none. */
  disputed: DisputedItem[];
  hash: string;
  hashShort: string;
  dateNl: string;
  /** The address the report names for the site, from `siteAddressOf`. */
  siteAddress: string;
  /** The origins of the site besides the one of that address, for "Ook onderdeel van de site". */
  furtherOrigins: string[];
  /** Where the report came from: with the commit for the cover, without for the foot of every page. */
  madeWithNl: string;
  madeWithShortNl: string;
  /** Only in a copy made with `variant` whose sweep is of other code: what measured the sweep, for the facts under Gereedschap. Null elsewhere. */
  sweepNl: string | null;
  /** The one sentence that says what the toolbox is and whose the judgment is. */
  instrumentNl: string;
  /** The commit of the toolbox; null when it did not run from a git repository, also for the placeholder an older run wrote. */
  toolboxCommit: string | null;
  /** Whether the toolbox had changes outside its commit. Always false without a known commit. */
  toolboxChanged: boolean;
  signedDateNl: string | null;
  /** A signature for an earlier version does not count: the report is then a concept again. */
  signed: boolean;
  /** The signature that counts, for the template: evaluation.json itself carries none. */
  signature: Signature | null;
  signatureStale: boolean;
  status: Record<WcagVersion, { status: ComplianceStatus; reasonNl: string }>;
  statusSentenceNl: string;
  /** The summary for the leadership, when one was written and passed its check: it opens the report in place of `statusSentenceNl`. `noteNl` says who wrote it, in the chapter about the tools. */
  /** `beforeDecisions`: the summary is part of the sealed evaluation, so it was written before any decision the report now shows. */
  executive: { paragraphs: string[]; noteNl: string; beforeDecisions: boolean } | null;
  /** Why a summary that was written is not in the report, for the chapter about the tools; null when it is there or when nobody wrote one for this report. */
  executiveAbsentNl: string | null;
  statusLine: StatusLine;
  /**
   * For an investigation to account for (#318): what the outcomes rest on, and per open criterion
   * what would close it, so whoever signs sees what is still missing for status B. Null for an
   * investigation to improve.
   */
  /** `decided`: at least one defect has a decision, so the block points to the chapter with the decisions. */
  forB: { headingNl: string; basisNl: string; openNl: { criterion: string; closesNl: string }[]; doneNl: string | null; decided: boolean } | null;
  /** One line when this evaluation follows up a signed one: its date and mark. Null otherwise; a concept is never named. */
  followsUpNl: string | null;
  /** The rounds before this one, and what became of their defects; null when the evaluation follows up nothing. */
  history: HistoryDerived | null;
  /** When this version of loep was last measured as a whole and what came out, or that it never was: always said. */
  versionAccuracyNl: string;
  /** Only in a run on a test site with a key: the chapter that lays the judgement next to the built-in defects. Null for every other run (#781). */
  keyCheck: { titleNl: string; linesNl: string[]; referenceNl: string } | null;
  /** Keywords for the metadata of the PDF that say, readable by a machine, that the verdicts were drafted by a language model, and by which. */
  aiKeywords: string[];
  /** What the agents said about their model, one line per role, and a line when the operator named another. Null when no agent session is known. */
  agentModels: { perRoleNl: string[]; differsNl: string | null } | null;
  /** Per role how many sessions added to their own budget and how often, in one line. Null when none did. */
  extensionsNl: string | null;
  chain: ChainText;
  /** One sentence per embedded frame for under the scope: what it is, whether it counts and why. Empty when the site model names none. */
  scopeFramesNl: string[];
  /** The version of each row of `evaluation.instruments` as the table shows it: a sha256 in it is shortened to eight characters, like the other hashes. */
  instrumentVersions: string[];
  /** The models that recognised speech, with the full sha256 of the file. Empty when nothing listened, and for an evaluation from before the hash was kept. */
  speechModels: { name: string; sha256: string }[];
  /** One line per browser: version, engine and what it was used for. An evaluation from before this was kept names the one browser of its manifest. */
  browsersNl: string[];
  meaningNl: string[];
  /** How the evaluation was made, for the main part: what was examined, against which standard, whether it sent anything, and what an automatic evaluation can say. */
  aboutNl: string[];
  /** Page labels in sample order: the same labels the dossiers and verdicts use. */
  pageLabels: string[];
  /** The documents of the sample as the report lists them; null when the site has none. */
  documents: DocumentsDerived | null;
  /** The chapter with the defects, the heaviest first: a card per defect, or per finding in an evaluation from before findings were merged. */
  cards: ReportCard[];
  /** How many of them there are and with which severity, in a sentence. */
  cardsNl: string;
  /** The heading over the cards of each severity. */
  severityHeadingNl: Record<string, string>;
  /** Per finding what appendix A says about it. */
  details: Record<string, FindingDetail>;
  /** The page titles for in running text: without the end that most pages share, such as the name of the site. */
  pageNames: Record<string, { titleNl: string; url: string }>;
  disagreementNl: string;
  /** The short form of each criterion for the main part, by criterion id. */
  briefs: Record<string, CriterionBrief>;
  /** The recommendations of every criterion, in the order of the criteria: never part of an outcome. Empty when there is none. */
  recommendations: RecommendationItem[];
  todo: { /** Criteria a person found failing: there is no finding of an instrument behind them, so they stand here by name. */ person: { criterion: string; textNl: string }[]; /** Findings that touch an element of the vendor, per element; null when no vendor was given. */ vendor: { nameNl: string; elements: { tag: string; findingIds: string[] }[] } | null; /** Every open point of the evaluation by whose work it is. The owner's points and those without a kind stand here in full; those about the evaluation itself stand in appendix A. */ investigate: { owner: OpenGroup[]; /** Places another round passed on to a failed criterion that nobody ruled on: no open point, since the outcome stands, but work for the owner when repairing it (#629). */ toCheck: OpenGroup[]; /** The points that stay open only because the run may not send, with the declaration that would have let it; null when there are none. */ notSent: NotSent | null; /** The points about a part of the site that did not load while the rest did, in full: they say what and when. */ unreachable: OpenGroup[]; unsorted: OpenGroup[]; /** The criteria with points about the evaluation itself, in a sentence: those points stand in appendix A. Null when there are none. */ toolboxNl: string | null } };
  /** The findings grouped into things to repair; null for an evaluation from before that step existed. */
  defects: DefectsDerived | null;
  /** Who each finding and each defect hinders and at which core task; null when the step that weighs the findings did not run. */
  weighing: WeighingDerived | null;
  /** What the organisation decided per defect: only in a signed report of an evaluation with defects, null otherwise. */
  measures: MeasuresDerived | null;
  /** Appendix C, in a signed report with rechecks that passed their check; null otherwise. */
  rechecks: RechecksDerived | null;
  /** How the signature was recorded, when the agent recorded it in the conversation; null otherwise. */
  signatureRecordedNl: string | null;
  /** Limitations of the evaluation as a whole; those of a single procedure are in the appendix. */
  generalLimitationsNl: string[];
  procedureLimitations: number;
  outcomeOrder: ShownOutcome[];
  outcomeLabel: Record<ShownOutcome, string>;
  /** Per criterion what the report shows as its outcome. */
  shown: Record<string, ShownOutcome>;
  /** The counts per shown outcome: "cantTell" here is without the criteria that were not fully measured without a deviation. */
  tally: Record<WcagVersion, Record<ShownOutcome, number> & { total: number }>;
  scoreNoteNl: string;
  text: typeof REPORT_TEXT;
}

export interface DocumentsDerived {
  /** "Documenten op de site: 12", ... */
  factsNl: [string, string][];
  rows: { label: string; title: string; url: string; kindNl: string; /** "ingelezen" or why not. */ statusNl: string; reasonNl: string; /** Defects, or findings in an evaluation without defects, with a place in this document. */ here: { id: string; titleNl: string }[]; /** How many findings in it do not count, because it is under the exemption for old office files; null when there is none. */ exemptNl: string | null }[];
}

export interface DefectsDerived {
  /** "27 gebreken, 61 bevindingen onder 18 criteria". */
  countsNl: string;
  /** Per defect: its pages in a short form. */
  pagesNl: Record<string, string>;
  /** Per page label: the defects with a finding that points at a place on that page. */
  byPage: Record<string, string[]>;
  /** How the grouping was done, for the section on reliability. */
  mergeNl: string;
  /** Where the severity of a defect comes from, for the same section. */
  severityNl: string;
  /** Said with the list of defects when no weighing counts, so a reader of the severities sees it; null otherwise. */
  notWeighedNl: string | null;
}

/** What the weighing of one finding says, in the words of the report. */
export interface FindingWeighingDerived {
  /** Per hindered group, the heaviest consequence first: a sentence that names the group and what happens to it ("Mensen die niet zien kunnen dit niet gebruiken."), and the account of the step that follows on it, closed as a sentence. */
  groups: { leadNl: string; textNl: string }[];
  /** For a finding without a hindered group: per group the criterion is essential for, a sentence that names it and how it gets the same. */
  unaffected: { leadNl: string; textNl: string }[];
  /** Why the finding has its severity, in sentences: why not heavier, and for the two highest steps what the step said about the core task. */
  reasonNl: string;
  /** A fact the findings did not give, after a sentence that says what it means for the severity; null when there is none. */
  unsureNl: string | null;
  /** The core task the part is needed for, as a fact next to owner and pages: its name, "elke kerntaak" or "geen". */
  taskNl: string;
}

/** The findings of one defect together, for the card of the defect. */
export interface DefectWeighingDerived {
  /** In running sentences: the group with the heaviest consequence and what happens to it, then the other groups per consequence. */
  whoNl: string;
  /** The name of the core task it belongs to, or "elke kerntaak"; null when it belongs to none. */
  taskNl: string | null;
}

/** The weighing as the report shows it; only when the step ran. */
export interface WeighingDerived {
  /** The answer before the account: at how many of the core tasks a group is stopped. */
  headlineNl: string;
  /** Which groups are stopped at a core task, in one sentence; empty when none is. The report lists them per task; the summary says it once. */
  stoppedGroupsNl: string;
  /** What a core task is, where the tasks come from, and what being stopped means. */
  introNl: string;
  /**
   * Per core task at which a group is stopped, the task with the most defects first and what
   * holds for every task before that. Each cause is one set of groups: who is stopped, and the
   * defects with why the task can not be finished. A reason the defects share stands once, in
   * `whyNl`; otherwise each defect carries its own. `together` marks findings that stop a group
   * only together.
   */
  stopped: { taskNl: string; causes: { whoNl: string; whyNl: string; together: boolean; defects: { id: string; titleNl: string; whyNl: string }[] }[] }[];
  /** The core tasks at which no defect stops a group, in sentences; null when every task has one or something stops a group at every task. */
  notStoppedNl: string | null;
  /** What the section can not show: findings are weighed one by one, and criteria without a verdict can hide more. */
  limitsNl: string;
  /** What the table per core task counts, and where the defects are that it leaves out. */
  tasksIntroNl: string;
  /** Per core task the number of defects that are "blokkerend", "midden" and "laag"; then what belongs to every task and to none. "Hoog" has no column: what a group can not use at a core task is "blokkerend", so "hoog" never belongs to a task. */
  tasks: { taskNl: string; counts: number[] }[];
  /** Per group of EN 301 549: how many defects with each consequence, and how many criteria essential for the group have no verdict yet. A defect counts once per group, with the worst that happens to it. "Alle bezoekers" only when a defect names it, without a number of criteria. */
  groups: { groupNl: string; cannot: number; detour: number; effort: number; open: number | null }[];
  ofFinding: Record<string, FindingWeighingDerived>;
  ofDefect: Record<string, DefectWeighingDerived>;
}

/** Where a finding is, as a card and appendix A show it: words of the page first, then the spot as recorded. */
export interface ReportPlace {
  page: string;
  /** "onder de kop “Contact”, bij “Stuur een bericht”"; empty when the finding gives no words of the page. */
  wordsNl: string;
  where: string;
}

/** One defect in the main part: what is wrong, who suffers, what to do and where. How it was established is in appendix A. */
export interface ReportCard {
  /** The anchor of the card: the id of the defect, or of the finding when findings were not merged. */
  id: string;
  /** The finding the card describes; its id is an anchor of the card too. */
  findingId: string;
  titleNl: string;
  severity: ReportFinding["severity"];
  owner: string;
  criterion: string;
  alsoCriteria: string[];
  pagesNl: string;
  taskNl: string | null;
  wrongNl: string;
  whoNl: string;
  fixNl: string;
  places: ReportPlace[];
  /** Said when the finding has more places than the card names. */
  morePlacesNl: string | null;
  /** The other findings of the same defect, in full in appendix A. */
  others: { id: string; criterion: string; titleNl: string }[];
  /** Which of the others gives the defect its severity, when the finding on the card weighs lighter; else null. */
  severityFromNl: string | null;
}

/** A finding in appendix A. One that a card describes in the main part gives only what the card leaves out. */
export interface FindingDetail {
  /** The card that describes this finding or, for another finding of the same defect, the card of that defect. */
  cardId: string;
  onCard: boolean;
  factsNl: [string, string][];
  /** Where it was found and why it stands at this criterion, for a finding that was moved (#817). */
  movedNl: string | null;
  /** What is wrong and the fix; null when the card says it. */
  wrongNl: string | null;
  fixNl: string | null;
  /** Who suffers, in paragraphs: the account per group of a weighed finding. Empty when the card says it all. */
  whoNl: string[];
  /** Every place; empty when the card names them all. */
  places: ReportPlace[];
}

export interface MeasuresDerived {
  /** "2 van de 6 gebreken hebben een besluit; 4 nog niet." */
  countsNl: string;
  /** Where the decisions are kept and the mark of their layer. */
  layerNl: string;
  /** Per defect, heaviest first: its decision, or that there is none yet. */
  rows: { defectId: string; titleNl: string; severity: string; criteriaNl: string; decisionNl: string; linesNl: string[]; /** The anchors in appendix C of the rechecks of its findings, for an "opgelost" that was measured again. */ remeasured: { findingId: string; anchor: string }[] }[];
}

export interface RechecksDerived {
  /** Per recheck of a finding, by finding and then by moment. The latest of each finding has the anchor `nameting-<finding>`. */
  entries: { anchor: string; findingId: string; titleNl: string; criterion: string; outcome: string; linesNl: string[] }[];
  notesNl: string[];
}

/** Dutch long date in the timezone the site is evaluated in, independent of the machine's locale. */
export function dateNl(iso: string): string {
  return new Intl.DateTimeFormat("nl-NL", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Amsterdam" }).format(new Date(iso));
}

const DOCUMENT_STATUS_NL = { read: "Ingelezen", notRead: "Niet ingelezen", failed: "Niet op te halen of te openen", notMeasured: "Niet gemeten" } as const;

/** The documents of the sample with what the report says about each, and the defects or findings that point at them. */
function deriveDocuments(evaluation: Evaluation): DocumentsDerived | null {
  const documents = evaluation.documents;
  if (!documents) return null;
  const findings = evaluation.criteria.flatMap((criterion) => criterion.findings);
  const at = (label: string): ReportFinding[] => findings.filter((finding) => finding.locations.some((location) => location.page === label));
  const exemptHere = (label: string): string | null => {
    const count = evaluation.criteria.flatMap((criterion) => criterion.exemptFindings ?? []).filter((finding) => finding.locations.some((location) => location.page === label)).length;
    return count === 0 ? null : `${findingsCount(count)}, ${count === 1 ? "telt" : "tellen"} niet mee door de uitzondering voor oude documenten.`;
  };
  const read = documents.items.filter((item) => item.status === "read").length;
  return {
    factsNl: [
      ["Documenten op de site", `${documents.onSite} (${kindsNl(documents.byKind)})`],
      ["In de steekproef", String(documents.items.length)],
      ["Ingelezen en beoordeeld", String(read)],
      ["In de steekproef, niet ingelezen", String(documents.items.length - read)],
      ["Niet gekozen, niet onderzocht", String(documents.notChosen)],
      ["Op een ander domein, niet onderzocht", String(documents.elsewhere)],
    ],
    rows: documents.items.map((item) => {
      const here = at(item.label);
      const defects = (evaluation.defects ?? []).filter((defect) => here.some((finding) => defect.findingIds.includes(finding.id)));
      return {
        label: item.label,
        title: item.title || decodeURIComponent(new URL(item.url).pathname.split("/").pop() || item.url),
        url: item.url,
        kindNl: KIND_NAME_NL[item.kind],
        statusNl: item.limit ? notReadByLimitNl(item).replace(/^n/, "N") : `${item.partialNl ? `Voor een deel ingelezen: ${item.partialNl.join(" ").replace(/\.$/, "")}` : DOCUMENT_STATUS_NL[item.status]}${item.status !== "read" && item.reasonNl ? `: ${item.reasonNl}` : ""}${item.exempt ? `. Van voor ${EXEMPTION_DATE_NL}: valt onder de wettelijke uitzondering` : item.needed ? `. Van voor ${EXEMPTION_DATE_NL}, maar nodig voor een lopend proces: telt mee` : ""}`,
        reasonNl: item.reason,
        here: evaluation.defects ? defects.map((defect) => ({ id: defect.id, titleNl: defect.titleNl })) : here.map((finding) => ({ id: finding.id, titleNl: finding.titleNl })),
        exemptNl: exemptHere(item.label),
      };
    }),
  };
}

/** Page labels as the dossiers number them: by position in the sample. */
export const pageLabels = (evaluation: Evaluation): string[] => pageIndex(evaluation).labels;

export function allFindings(evaluation: Evaluation): ReportFinding[] {
  return evaluation.criteria.flatMap((criterion) => criterion.findings);
}

/** How many pages a finding touches, as far as the finding says so itself. */
function pagesTouched(finding: ReportFinding, pageCount: number): number {
  const located = new Set(finding.locations.map((location) => location.page)).size;
  const named = new Set(finding.pagesAffected.match(/\bP\d+\b/g) ?? []).size;
  const all = /\balle\b/i.test(finding.pagesAffected) ? pageCount : 0;
  return Math.max(located, named, all);
}

/** Findings heaviest first, for an evaluation from before findings were merged into defects. */
function sortedFindings(evaluation: Evaluation): ReportFinding[] {
  const pageCount = evaluation.sample.items.length;
  return allFindings(evaluation).sort(
    (a, b) =>
      SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
      pagesTouched(b, pageCount) - pagesTouched(a, pageCount) ||
      compareCriterionIds(a.criterion, b.criterion) ||
      a.id.localeCompare(b.id),
  );
}

const criteriaCount = (count: number): string => (count === 1 ? "1 criterium" : `${count} criteria`);
const isAre = (count: number): string => (count === 1 ? "is" : "zijn");

const UNMEASURED_PAGE_NL = "Niet gemeten: loep kon deze pagina niet meten.";

/** The pages of the sample without measurements, for next to the count of pages and in the first sentence. Empty when all were measured. */
const unmeasuredCountNl = (evaluation: Evaluation): string => {
  const count = evaluation.unmeasuredPages?.length ?? 0;
  return count === 0 ? "" : ` ${count} van de ${plural(evaluation.sample.items.length, "pagina", "pagina's")} van de steekproef ${isAre(count)} niet gemeten; zie de steekproef.`;
};

const statusSentence = (evaluation: Evaluation): string => `${outcomeSentence(evaluation)}${unmeasuredCountNl(evaluation)}`;

/** The outcome in one sentence. With `withPartly` false it leaves out what stands between brackets, for the summary for the leadership. */
export function outcomeSentence(evaluation: Evaluation, withPartly = true): string {
  const tally = evaluation.summary["2.2"];
  const open = tally.cantTell + tally.untested;
  const norm = "WCAG 2.2 niveau A en AA";
  const ofAll = `van de ${tally.total} criteria`;
  const partly = withPartly ? shownTally(evaluation, "2.2").nothingFound : 0;
  const partlyNl = partly > 0 ? ` (bij ${partly} daarvan is geen afwijking gevonden, maar is niet alles gemeten)` : "";
  // The count comes with the criteria it is taken from: "voldoet niet aan de 55 criteria" reads as if all 55 failed.
  if (tally.failed > 0) {
    const openPart = open > 0 ? ` en ${open} nog open${partlyNl}` : "";
    return `${evaluation.site.name} voldoet niet aan ${norm}: ${ofAll} ${isAre(tally.failed)} er ${tally.failed} niet gehaald${openPart}.`;
  }
  if (open > 0) return `Bij ${evaluation.site.name} is geen afwijking gevonden van ${norm}, maar ${ofAll} ${isAre(open)} er ${open} nog open${partlyNl}. Daarom staat niet vast dat de site voldoet.`;
  return `Bij ${evaluation.site.name} is geen afwijking gevonden van de ${tally.total} criteria van ${norm}.`;
}

/**
 * Two sentences that are the same apart from their numbers become one, with both
 * numbers named. Returns null when they differ in more than that.
 */
function mergeCounts(legal: string, latest: string): string | null {
  if (legal === latest) return legal;
  const [left, right] = [legal.split(/(\d+)/), latest.split(/(\d+)/)];
  if (left.length !== right.length) return null;
  const merged: string[] = [];
  for (const [index, part] of left.entries()) {
    const other = right[index]!;
    if (part === other) merged.push(part);
    else if (index % 2 === 1) merged.push(`${part} (WCAG 2.1) of ${other} (WCAG 2.2)`);
    else return null;
  }
  return merged.join("");
}

const roundLabel = (outcome: Outcome | null): string => (outcome ? OUTCOME_LABEL[outcome].toLowerCase() : "geen oordeel");

const findingsCount = (count: number): string => plural(count, "bevinding", "bevindingen");

function certainty(criterion: CriterionResult): string {
  const { a, final } = criterion.rounds;
  const established = criterion.established;
  // An outcome that did not come from the verifier says so first: that is what a reader has to weigh.
  if (established && (established.by !== "verification" || emptied(criterion))) {
    const before = established.before ? ` Daarvoor kwam de ${established.before.roundNl} op ${roundLabel(established.before.outcome)}.` : "";
    return `${established.noteNl}${before}`;
  }
  if (final === null) return "Er is geen eindoordeel.";
  const reproduced = criterion.findings.filter((finding) => finding.verification?.status === "reproduced").length;
  const added = criterion.findings.filter(addedByVerifier).length;
  const dropped = criterion.dropped?.length ?? criterion.droppedNl.length;
  const verdict = a === null ? `Alleen de controle heeft geoordeeld: ${roundLabel(final)}.` : a === final ? "De eerste beoordeling en de controle komen op dezelfde uitkomst." : `De eerste beoordeling kwam op ${roundLabel(a)}, de controle op ${roundLabel(final)}.`;
  const parts = [
    reproduced > 0 ? `${findingsCount(reproduced)} bij de controle bevestigd` : null,
    added > 0 ? `${findingsCount(added)} toegevoegd bij de controle` : null,
    dropped > 0 ? `${findingsCount(dropped)} uit de eerste beoordeling vervallen, zie bijlage A` : null,
  ].filter(Boolean);
  return parts.length > 0 ? `${verdict} ${parts.join(", ").replace(/^./, (letter) => letter.toUpperCase())}.` : verdict;
}

/** Whether a person withdrew every finding a round failed this criterion on (#339), and nobody said since what is left. */
const emptied = (criterion: CriterionResult): boolean => (criterion.withdrawnFindings ?? []).length > 0 && (criterion.rounds.finish ?? criterion.rounds.final) === "failed" && criterion.outcome !== "failed" && criterion.established?.by !== "person";

const roundName = (outcome: Outcome | null): string => (outcome ? OUTCOME_LABEL[outcome] : "geen oordeel");

function roundsLine(criterion: CriterionResult): string {
  const { a, final, finish } = criterion.rounds;
  const by = criterion.established?.by ?? "verification";
  // Without the documents under the exemption the outcome is another than that of the round: then no round gave the final word (#964).
  const spared = (criterion.exemptFindings ?? []).length > 0 && (finish ?? final) === "failed" && criterion.outcome !== "failed";
  const withdrawn = emptied(criterion);
  const last = withdrawn ? "met de vervallen bevindingen erbij" : spared ? "met de oude documenten erbij" : "tevens eindoordeel";
  const parts = [`Eerste beoordeling: ${roundName(a)}.`, `Controle${by === "verification" ? `, ${last}` : ""}: ${roundName(final)}.`];
  if (finish !== undefined) parts.push(`Aanvullende meting${by === "finishing" ? `, ${last}` : ""}: ${roundName(finish)}.`);
  if (withdrawn) parts.push(`Zonder wat een persoon liet vervallen: ${OUTCOME_LABEL[criterion.outcome]}.`);
  else if (spared) parts.push(`Zonder wat onder de uitzondering voor oude documenten valt: ${OUTCOME_LABEL[criterion.outcome]}.`);
  if (by === "person") parts.push(`Een persoon, niet een instrument, ${last}: ${OUTCOME_LABEL[criterion.outcome]}.`);
  if (by === "sessionWatch") parts.push(`Meting van de sessieduur, ${last}: ${OUTCOME_LABEL[criterion.outcome]}.`);
  return parts.join(" ");
}

const answerLine = (answer: NonNullable<CriterionResult["answers"]>[number]): string =>
  `${openPoint(answer.pointNl).textNl.replace(/[.:]+$/, "")}. ${answer.instrument ? "Antwoord van de meting van de sessieduur" : "Antwoord van een persoon"} (${answer.instrument ? "" : "functie: "}${answer.role}, ${recordedNl(answer, answer.answeredAt) ?? dateNl(answer.answeredAt)}): ${answer.didNl.replace(/\.$/, "")}. Uitkomst op dit punt: ${OUTCOME_LABEL[answer.outcome].toLowerCase()}.`;

/** The status the outcomes lead to, shown also when nobody has signed yet. */
function statusLine(evaluation: Evaluation, stale: boolean): StatusLine {
  const provisional = evaluation.signature === null;
  const signed: Evaluation = provisional ? { ...evaluation, signature: { name: "", role: "", organisation: "", signedAt: evaluation.evaluatedAt, statementNl: "", evaluationSha256: "", sealSha256: "" } } : evaluation;
  const [legal, latest] = [complianceStatus(signed, "2.1").status, complianceStatus(signed, "2.2").status];
  const name = (status: ComplianceStatus): string => (status === "geen" ? "geen, het onderzoek dekt niet alle eisen" : STATUS_LABEL[status].replace(/^status /, ""));
  const value = legal === latest ? name(legal) : `${name(legal)} voor WCAG 2.1, ${name(latest)} voor WCAG 2.2`;
  return {
    headingNl: `${provisional ? "Voorlopige status" : "Status"}: ${value}`,
    provisional,
    status: { "2.1": legal, "2.2": latest },
    noteNl: provisional ? `Deze status volgt uit de uitkomsten in dit rapport. Ze telt pas als een persoon met naam het rapport heeft afgetekend.${stale ? ` ${REPORT_TEXT.staleSignature}` : ""}` : null,
    ...openCount(evaluation, [...(legal === "C" ? ["2.1"] : []), ...(latest === "C" ? ["2.2"] : [])]),
  };
}

/** How many criteria are open and why, for next to the status: the two reasons are counted apart, because only one of them is work for the owner. */
function openCount(evaluation: Evaluation, statusCFor: string[]): { openNl: string; unfinished: boolean } {
  const open = openCriteria(evaluation.criteria);
  const total = open.owner.length + open.evaluation.length;
  if (total === 0) {
    // A document nobody read has no verdict, so "none open" says nothing about it.
    const unread = (evaluation.documents?.items ?? []).filter((item) => item.status !== "read").length;
    const partly = (evaluation.documents?.items ?? []).filter((item) => item.partialNl !== undefined).map((item) => item.label);
    const partlyNl = partly.length === 0 ? "" : ` Van ${partly.length === 1 ? "document" : "de documenten"} ${partly.join(", ")} geldt het oordeel alleen voor het deel dat is ingelezen.`;
    const unreadNl = unread === 0 ? "" : ` Dat oordeel geldt niet voor ${unread === 1 ? "het document uit de steekproef dat niet is" : `de ${unread} documenten uit de steekproef die niet zijn`} ingelezen.`;
    return { openNl: `Open criteria: geen. Elk criterium heeft een oordeel.${unreadNl}${partlyNl}`, unfinished: false };
  }
  // The count is across WCAG 2.1 and 2.2 together, the summary sentence counts WCAG 2.2 alone: an id in one version says so, or the two numbers seem to disagree.
  const list = (ids: string[]): string => ` (${idsAcrossVersionsNl(ids, evaluation.criteria)})`;
  const ownerReason = `een mens of een keuze van de eigenaar${list(open.owner)}`;
  const evaluationReason = `door dit onderzoek niet vastgesteld${list(open.evaluation)}`;
  // With one reason the count is not repeated, and a reason that holds for no criterion is left out: "0 vragen een mens" says nothing.
  const reasonsNl =
    open.evaluation.length === 0
      ? `${total}, ${total === 1 ? "vraagt" : "vragen"} ${ownerReason}.`
      : open.owner.length === 0
        ? `${total}, ${evaluationReason}.`
        : `${total}. ${open.owner.length} ${open.owner.length === 1 ? "vraagt" : "vragen"} ${ownerReason}; ${open.evaluation.length} ${isAre(open.evaluation.length)} ${evaluationReason}.`;
  // A criterion that waits only for permission to send needs no person: it is counted apart, so the reader is not sent to one.
  const notSent = open.owner.filter((id) => waitsOnlyOnSending(evaluation.criteria.find((criterion) => criterion.id === id)?.missingNl ?? []));
  // A run that might send and ran out of its budget waits for more sends, not for permission: the two are counted apart (#899).
  const spentIds = notSent.filter((id) => budgetSpent(evaluation, evaluation.criteria.find((criterion) => criterion.id === id)?.missingNl ?? []));
  const notAllowed = notSent.filter((id) => !spentIds.includes(id));
  const waitNl = (ids: string[], forNl: string): string => (ids.length > 0 ? ` Van de criteria voor de eigenaar ${ids.length === 1 ? "wacht" : "wachten"} er ${ids.length} alleen op ${forNl}${list(ids)}.` : "");
  const notSentNl = `${waitNl(notAllowed, "toestemming om te versturen")}${waitNl(spentIds, "meer verzendingen: dit onderzoek mocht versturen, maar het budget voor versturen was op")}`;
  // Content of an address outside the run is a choice of the scope, no fault of loep: counted apart, with what would measure it.
  const outside = open.owner.filter((id) => (evaluation.criteria.find((criterion) => criterion.id === id)?.missingNl ?? []).some((point) => openPoint(point).kind?.prefix === OUTSIDE_SCOPE));
  const outsideNl = outside.length > 0 ? ` Van de criteria voor de eigenaar ${outside.length === 1 ? "bleef" : "bleven"} er ${outside.length} open door inhoud van een adres buiten de afbakening${list(outside)}; een nieuw onderzoek met dat adres erbij meet ze, zie "Nog uitzoeken".` : "";
  const ownerNl =
    notSent.length === 0
      ? REPORT_TEXT.ownerOpen
      : notSent.length === open.owner.length
        ? notAllowed.length === 0
          ? REPORT_TEXT.ownerOpenBudget
          : spentIds.length === 0
            ? REPORT_TEXT.ownerOpenNotSent
            : REPORT_TEXT.ownerOpenSendingBoth
        : notAllowed.length === 0
          ? REPORT_TEXT.ownerOpenMixedBudget
          : REPORT_TEXT.ownerOpenMixed;
  // A part of the site that did not load is counted apart too: the evaluation is not finished, and no fault of the site is established.
  const unreachable = open.evaluation.filter((id) => (evaluation.criteria.find((criterion) => criterion.id === id)?.missingNl ?? []).some((point) => openPoint(point).kind?.prefix === UNREACHABLE));
  const unreachableNl = unreachable.length > 0 ? ` Van de criteria die dit onderzoek niet vaststelde, ${unreachable.length === 1 ? "bleef" : "bleven"} er ${unreachable.length} open doordat een deel van de site tijdens het onderzoek niet bereikbaar was${list(unreachable)}, zie "Nog uitzoeken".` : "";
  // Why the status is C stands next to the status: the chapter that explains it is an appendix, and whoever writes or checks the summary for the leadership does not get it.
  const version = statusCFor.length === 1 ? `voor WCAG ${statusCFor[0]} ` : "";
  const whyNl =
    statusCFor.length > 0
      ? ` ${version ? `Zolang ${version}een criterium open is, is status A of B daarvoor niet mogelijk.` : REPORT_TEXT.noHigherStatus} Daarom is het ${version}status C.`
      : open.evaluation.length > 0
        ? ` ${REPORT_TEXT.noHigherStatus}`
        : "";
  return {
    openNl:
      `Open criteria: ${reasonsNl}${notSentNl}${outsideNl}${unreachableNl}` +
      (open.evaluation.length > 0 ? `${whyNl} ${REPORT_TEXT.unfinished}` : ` ${ownerNl}${whyNl}`),
    unfinished: open.evaluation.length > 0,
  };
}

/** Found in the second round, by the verifier. */
const addedByVerifier = (finding: ReportFinding): boolean => finding.verification?.status === "added" || finding.verification?.status === "unverified";

function chainText(evaluation: Evaluation): ChainText {
  const findings = allFindings(evaluation);
  const reproduced = findings.filter((finding) => finding.verification?.status === "reproduced").length;
  const added = findings.filter(addedByVerifier).length;
  const seenOnce = findings.filter((finding) => finding.verification?.status === "unverified").length;
  const repeated = findings.filter((finding) => finding.verification?.status === "repeated").length;
  const finishedCount = evaluation.criteria.filter((criterion) => criterion.rounds.finish !== undefined).length;
  const withdrawnCount = withdrawnFindings(evaluation).length;
  const adjustedCount = evaluation.criteria.filter((criterion) => criterion.adjustment).length;
  const personCount = evaluation.criteria.filter((criterion) => criterion.established?.by === "person").length;
  const answeredCount = evaluation.criteria.filter((criterion) => (criterion.answers ?? []).length > 0).length;
  const dropped = evaluation.criteria.reduce((total, criterion) => total + (criterion.dropped?.length ?? criterion.droppedNl.length), 0);
  const changed = evaluation.criteria.filter((criterion) => criterion.rounds.a !== null && criterion.rounds.final !== null && criterion.rounds.a !== criterion.rounds.final).length;
  const states = new Set(Object.values(evaluation.measuredStates ?? {}).flat()).size;
  const gate = evaluation.chain?.gate ?? null;
  const packages = evaluation.toolchain.packages;
  const engines = [packages["axe-core"] ? `axe-core ${packages["axe-core"]}` : null, packages["@siteimprove/alfa-rules"] ? `Alfa ${packages["@siteimprove/alfa-rules"]}` : null].filter(Boolean);
  // Engines that only ran in the sessions of the agents: named apart from the two that ran on every page.
  const ON_EVERY_PAGE = ["axe-core", "alfa"];
  const sessionEngines = (evaluation.instruments ?? []).filter((tool) => tool.usedForNl.includes("toetsregels") && !ON_EVERY_PAGE.includes(tool.implementation)).map((tool) => `${tool.implementation}${tool.version ? ` ${tool.version}` : ""}`);
  // Only a weighing that counts: one that is there but not applied did not set the severity.
  const weighed = evaluation.weighing?.status === "applied";
  return {
    honestNl:
      `Dit is een automatisch onderzoek. Scripts hebben de site gemeten. Een taalmodel heeft daarna elk paginatype bekeken, per criterium geoordeeld met meetinstrumenten, en in een tweede ronde elk oordeel gecontroleerd. ${weighed ? `${WEIGHED_NL} ` : ""}"Voldoet" betekent dat in het onderzochte bewijs geen afwijking is gevonden, ook niet toen de controle ernaar zocht. Het is geen garantie dat er geen probleem bestaat. "Kan niet bepalen" betekent dat de vraag nog open is.`,
    agreementNl:
      (finishedCount > 0 ? `Bij ${criteriaCount(finishedCount)} bleef het oordeel na de controle open door een beperking van het onderzoek, of zagen twee beoordelaars in hetzelfde beeld iets anders; daar heeft een aanvullende meting het eindoordeel vastgesteld. Die wordt niet nog eens gecontroleerd: ${repeated === 0 ? "ze leverde geen bevinding op" : `de ${findingsCount(repeated)} uit die meting ${repeated === 1 ? "is" : "zijn"} twee keer door dezelfde beoordelaar vastgelegd, de tweede keer vanaf een verse pagina`}, en een goedkeuring uit die meting is niet door een tweede beoordelaar aangevallen. ` : "") +
      (personCount > 0 ? `Bij ${criteriaCount(personCount)} is de uitkomst vastgesteld door een persoon, niet door een instrument; dat staat bij het criterium, met de functie van die persoon. ` : "") +
      (withdrawnCount > 0 ? `Een persoon liet ${findingsCount(withdrawnCount)} vervallen; ${withdrawnCount === 1 ? "die telt" : "die tellen"} niet mee en ${withdrawnCount === 1 ? "staat" : "staan"} met de reden in bijlage A. ` : "") +
      `Elk oordeel is in een tweede ronde gecontroleerd: de controle. Die ronde begint met een schone context en kent de eerste beoordeling: ze is een controle, geen tweede blinde beoordeling. Bij ${criteriaCount(changed)} kwam de controle op een andere uitkomst dan de eerste beoordeling; de uitkomst van de controle telt. ` +
      `Van de ${findingsCount(findings.length)} in dit rapport ${reproduced === 1 ? "is" : "zijn"} er ${reproduced} bij de controle bevestigd (een tweede beoordelaar zag het gebrek zelf opnieuw, vanaf een verse pagina) en ${added} bij de controle toegevoegd${added === 0 ? "" : seenOnce > 0 ? "; die laatste zijn dus één keer gezien" : "; die laatste zag dezelfde beoordelaar twee keer, en niemand anders"}. ` +
      `${dropped === 0 ? "Geen bevinding uit de eerste beoordeling is vervallen." : `${findingsCount(dropped).replace(/^./, (letter) => letter.toUpperCase())} uit de eerste beoordeling ${dropped === 1 ? "is" : "zijn"} vervallen; de reden staat per criterium in bijlage A.`}`,
    enginesNl:
      `Hulpmiddelen in de zin van de methode zijn de regel-engines ${engines.join(" en ") || "axe-core en Alfa"}: zij draaien op elke pagina van de steekproef. ${sessionEngines.length > 0 ? `In de metingen van de agents draaiden daarnaast ${sessionEngines.join(" en ")} mee, als extra mening. ` : ""}Regel-engines voeren toetsregels voor WCAG uit; een deel daarvan zijn ACT-regels, de gepubliceerde toetsregels. ` +
      "De andere instrumenten van de toolbox verzamelen bewijs en zijn zelf geen toetsregel: de Tab-proef, de metingen van contrast, vergroten, tekstafstand en smal scherm, het openen van menu's, vensters en formulieren, tekstherkenning in afbeeldingen, en het beluisteren en bekijken van video en geluid. Het model handelt en meet alleen via die instrumenten; elke aanroep is vastgelegd als waarneming en kan worden nagespeeld.",
    stepsNl: [
      { nameNl: "Verkennen", textNl: "Een verkenner legt vast welke paginatypen de site heeft, welke meldingen een pagina bedekken, welke onderdelen open kunnen en welke processen er zijn, en hoe elk daarvan te bereiken is." },
      { nameNl: "Meten", textNl: `Scripts meten elke pagina van de steekproef, zoals ze laadt, ook op 320 pixels breed en in het donkere kleurenschema, en in de toestanden die de verkenner heeft vastgelegd${states > 0 ? ` (${states} toestanden; bij de steekproef staat per pagina welke)` : ""}.` },
      ...(gate
        ? [
            {
              nameNl: "Bewijspoort",
              textNl:
                `Voordat er wordt geoordeeld, toetsen vaste controles of het bewijs bruikbaar is. ${gate.review ? `Daarna heeft het model ${gate.review.sheets} ${gate.review.sheets === 1 ? "overzichtsblad" : "overzichtsbladen"} met beelden van de paginatypen bekeken${gate.review.pageTypesWithoutSheet > 0 ? `; van ${gate.review.pageTypesWithoutSheet} ${gate.review.pageTypesWithoutSheet === 1 ? "paginatype zijn" : "paginatypen zijn"} de beelden niet bekeken` : ""}. ` : ""}${gate.checksPassed} van de ${gate.checks} controles waren in orde en het bewijs is ${gate.sufficient ? "voldoende" : "onvoldoende"} bevonden` +
                `${gate.acceptedNl.length > 0 ? `; ${gate.acceptedNl.length} ${gate.acceptedNl.length === 1 ? "gat is" : "gaten zijn"} aanvaard; hieronder staat bij elk waarom` : ""}` +
                `${gate.limitationsNl.length > 0 ? `; ${gate.limitationsNl.length} ${gate.limitationsNl.length === 1 ? "beperking staat" : "beperkingen staan"} hieronder` : ""}.`,
            },
          ]
        : []),
      { nameNl: "Rondgang", textNl: "Het model bekijkt elk paginatype en noteert wat nader onderzoek vraagt. Dat zijn aanwijzingen voor de beoordelaar, nog geen oordeel." },
      { nameNl: "Beoordelen", textNl: "Per criterium oordeelt een beoordelaar volgens een vaste procedure, met het verzamelde bewijs en met eigen metingen. In het rapport heet dit de eerste beoordeling." },
      { nameNl: "Verifiëren", textNl: "Een tweede ronde controleert elke bevinding vanaf een verse pagina en probeert elke goedkeuring onderuit te halen. Een bevinding is bevestigd als de tweede beoordelaar het gebrek zelf opnieuw zag. Wat niet is bevestigd, vervalt. Het oordeel van deze ronde is het eindoordeel. In het rapport heet dit de controle." },
      ...(finishedCount > 0 ? [{ nameNl: "Afmaken", textNl: "Bleef een criterium na de controle open door een beperking van het onderzoek (iets was niet gemeten, een proef stopte bij een grens, de tijd was op), dan meet een aparte beoordelaar met meer tijd wat ontbrak en komt tot een oordeel. Hetzelfde gebeurt als de controle een goedkeuring alleen omdraaide omdat ze in hetzelfde beeld iets anders zag: dan kijkt een derde beoordelaar. Dat oordeel is dan het eindoordeel; het eerdere blijft bewaard. In het rapport heet dit de aanvullende meting." }] : []),
      ...(answeredCount > 0 ? [{ nameNl: "Antwoord van een persoon", textNl: "Wat geen instrument kan vaststellen, of wat een keuze van de eigenaar vraagt, heeft een persoon vastgelegd: wat is gedaan of besloten, en wat dat betekent voor het criterium. Zo'n uitkomst is vastgesteld door een persoon, niet door een instrument." }] : []),
      ...(withdrawnCount + adjustedCount > 0 ? [{ nameNl: "Bijstellen door een persoon", textNl: "Een persoon heeft voor het tekenen een bevinding laten vervallen die niet klopte, of een oordeel bijgesteld. Vastgelegd is waarom, wat die persoon heeft nagegaan, in welke functie, en of die bij de eigenaar van de site hoort. Een taalmodel beslist dit nooit. Vervalt de laatste bevinding bij een criterium, dan voldoet het daarmee nog niet: het staat open tot een persoon vaststelt of de rest voldoet." }] : []),
      ...(evaluation.defects ? [{ nameNl: "Samenvoegen", textNl: "Bevindingen over dezelfde plek worden één gebrek. De bevindingen en de uitkomst per criterium blijven zoals ze zijn." }] : []),
      ...(weighed ? [{ nameNl: "Wegen", textNl: "Per bevinding legt een taalmodel vast welke groepen bezoekers ze hindert en wat er voor elke groep gebeurt. Daarbij staat ook of bezoekers dit deel nodig hebben voor een kerntaak van de site. Het model werkt vanuit de bevindingen en bezoekt de site niet; de ernst in het rapport volgt met een vaste tabel uit wat het vastlegde." }] : []),
    ],
    writesNl: evaluation.chain ? (evaluation.chain.writes.allowed ? `Toegestaan: ${evaluation.chain.writes.noteNl}.` : `Niet toegestaan: ${evaluation.chain.writes.noteNl}.`) : null,
    readsNl: evaluation.chain?.reads && evaluation.chain.reads.length > 0 ? `${readsAllowedNl(evaluation.chain.reads)}.` : null,
    challengeLabel: "Poging om het oordeel onderuit te halen",
    droppedLabel: "Vervallen bij de controle",
    verification: { reproduced: "Bij de controle bevestigd", added: "Toegevoegd bij de controle, twee keer gezien door één beoordelaar", unverified: "Toegevoegd bij de controle, één keer gezien", repeated: "Uit de aanvullende meting, twee keer gezien door één beoordelaar" },
  };
}

/** What the report says about the weighing, after what the model did before it. */
const WEIGHED_NL = "Daarna heeft een taalmodel per bevinding gewogen wie ze hindert; daaruit volgt de ernst.";

/**
 * The type of evaluation as the report names it. The weighing runs after `evaluate` wrote
 * `method.typeNl`, so the sentence about it is added here, when the weighing counts.
 */
export function methodTypeNl(evaluation: Evaluation): string {
  return evaluation.weighing?.status === "applied" ? `${evaluation.method.typeNl} ${WEIGHED_NL}` : evaluation.method.typeNl;
}

const upperFirst = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

/** The open points of a criterion, each with its kind. A criterion that is open without saying why still gets one point. */
function openPoints(criterion: CriterionResult): ReturnType<typeof openPoint>[] {
  if (criterion.missingNl.length > 0) return criterion.missingNl.map(openPoint);
  if (criterion.outcome === "untested") return [{ kind: null, textNl: criterion.outage ? OUTAGE_NL : "Dit criterium is nog niet beoordeeld." }];
  return criterion.outcome === "cantTell" ? [{ kind: null, textNl: "Niet opgegeven." }] : [];
}

/** A candidate two criteria passed on to each other, in one line: where, and what each said. */
function loopLine(criterion: string, loop: CrossLoop): string {
  const sentence = (text: string): string => text.replace(/\s+/g, " ").trim().replace(/([^.!?])$/, "$1.");
  const said = loop.reasons.map((reason) => `${reason.criterion}: ${sentence(reason.noteNl)}`).join(" ");
  const undecided = loop.undecided?.length ? ` De ronde van ${loop.undecided.join(" en ")} kon niet beslissen of het er toch bij hoort; dat beslist een mens.` : "";
  return `Op ${loop.page} (${loop.where.replace(/\s+/g, " ").trim()}): ${loop.with} en ${criterion} gaven het elk aan het andere door. ${said}${undecided}`;
}

/** An open point as a line for a reader: its kind in words, then its text. */
const pointLine = (point: string): string => {
  const { kind, textNl } = openPoint(point);
  return kind ? `${upperFirst(kind.labelNl)}: ${textNl}` : point.replace(/\s+/g, " ").trim();
};

/** Why points are open, between brackets: each kind once. Nothing for points without a kind. */
function kindsOfNl(points: ReturnType<typeof openPoint>[]): string {
  const kinds = [...new Set(points.flatMap((point) => (point.kind ? [point.kind.labelNl] : [])))];
  return kinds.length > 0 ? ` (${kinds.join("; ")})` : "";
}

/** A finding on a document under the exemption, in one line: what, in which document and of when, what was seen and how to repair it. */
function exemptLine(finding: ReportFinding, documents: Evaluation["documents"]): string {
  const sentence = (text: string): string => text.trim().replace(/([^.!?])$/, "$1.");
  const places = [...new Set(finding.locations.map((location) => location.page))].map((label) => {
    const item = documents?.items.find((entry) => entry.label === label);
    return item ? `${label}${item.title ? ` ${item.title}` : ""}, volgens de server van ${dateNl(item.lastModified!)}` : label;
  });
  return `${sentence(finding.titleNl)} Document: ${places.join("; ")}. ${sentence(finding.observedNl)} Oplossing: ${sentence(finding.fixNl)}`;
}

/** Who changed something, how it was recorded, why and after what. */
const adjustedLines = (by: AdjustedBy): string[] => [`Reden: ${by.reasonNl}`, `Nagegaan: ${by.didNl}`, `Door een persoon (functie: ${by.role}; ${PARTY_NL[by.party]}), ${recordedNl(by, by.adjustedAt)}`];

/** What a person withdrew or adjusted at a criterion. A withdrawn finding keeps what loep saw, so a reader can weigh the reason against it. */
function adjustedOf(criterion: CriterionResult): CriterionBrief["adjustedNl"] {
  const { adjustment } = criterion;
  return [
    ...(adjustment ? [{ titleNl: `Oordeel bijgesteld van "${OUTCOME_LABEL[adjustment.from]}" naar "${OUTCOME_LABEL[adjustment.to]}"`, linesNl: adjustedLines(adjustment) }] : []),
    ...(criterion.withdrawnFindings ?? []).map((finding) => ({
      titleNl: `Vervallen bevinding ${finding.id}: ${finding.titleNl}`,
      linesNl: [...adjustedLines(finding.withdrawn!), `Wat het onderzoek schreef: ${finding.observedNl}`, `Waar: ${finding.locations.map((location) => `${location.page}, ${location.where}`).join("; ")}`],
    })),
  ];
}

function brief(criterion: CriterionResult, documents: Evaluation["documents"]): CriterionBrief {
  const points = openPoints(criterion);
  // The points about the evaluation itself stand in appendix A alone.
  const listed = points.filter((point) => point.kind?.reader !== "toolbox").length;
  const before = criterion.established?.before;
  return {
    answersNl: (criterion.answers ?? []).map(answerLine),
    personNl: criterion.established?.by !== "person" ? null : criterion.adjustment && !(criterion.answers ?? []).length ? REPORT_TEXT.personAdjusted : REPORT_TEXT.personFound,
    adjustedNl: adjustedOf(criterion),
    withdrawnCountNl: criterion.withdrawnFindings?.length ? `${findingsCount(criterion.withdrawnFindings.length)} vervallen door een persoon` : null,
    beforeNl: before ? [`De ${before.roundNl} kwam op ${roundLabel(before.outcome)}: ${before.summaryNl}`, ...before.missingNl.map((point) => `Stond open: ${point.replace(/\s+/g, " ").trim()}`)] : [],
    certaintyNl: criterion.basis && criterion.basis !== "open" ? `${upperFirst(BASIS_NL[criterion.basis])}. ${certainty(criterion)}` : certainty(criterion),
    roundsNl: roundsLine(criterion),
    openWhyNl: points.length > 0 ? `Open: ${plural(points.length, "punt", "punten")}${kindsOfNl(points)}` : null,
    openListedNl: listed > 0 ? plural(listed, "punt", "punten") : null,
    coverageNl: shownOutcome(criterion) === "nothingFound" ? criterion.nothingFound!.coverageNl : criterion.established?.by === "finishing" ? (criterion.established.coverageNl ?? null) : null,
    toolboxPointsNl: points.filter((point) => point.kind?.reader === "toolbox").map((point) => `${upperFirst(point.kind!.labelNl)}: ${point.textNl}`),
    limitsNl: (criterion.limitsNl ?? []).map(pointLine),
    exemptNl: (criterion.exemptFindings ?? []).map((finding) => exemptLine(finding, documents)),
    exemptCountNl: (criterion.exemptFindings ?? []).length > 0 ? `${findingsCount(criterion.exemptFindings!.length)} op een oud document, ${criterion.exemptFindings!.length === 1 ? "telt" : "tellen"} niet mee` : null,
    loopsNl: (criterion.crossLoops ?? []).map((loop) => loopLine(criterion.id, loop)),
    placesNl: criterion.observations.map((observation) => {
      const ruling = observation.ruling;
      if (!ruling || !(ruling in REPORT_TEXT.ruling)) return null;
      const finding = ruling === "finding" ? criterion.findings.find((entry) => entry.key !== undefined && entry.key === observation.finding) : undefined;
      const spared = ruling === "finding" && (criterion.exemptFindings ?? []).some((entry) => entry.key !== undefined && entry.key === observation.finding);
      const withdrawn = ruling === "finding" && (criterion.withdrawnFindings ?? []).some((entry) => entry.key !== undefined && entry.key === observation.finding);
      const basis = criterion.placeBasis?.[criterion.observations.indexOf(observation)];
      return { labelNl: `${REPORT_TEXT.ruling[ruling]}${basis ? ` (${basis === "measured" ? "gemeten" : "waarneming van een agent"})` : ""}${spared ? ", telt niet mee door de uitzondering voor oude documenten" : ""}${withdrawn ? ", vervallen door een persoon" : ""}`, findingId: finding?.id ?? null };
    }),
  };
}

/** What closes an open point of each kind, in the words of whoever signs. */
const CLOSES_NL: Record<string, string> = {
  "mens nodig": "een persoon die het vaststelt en het vastlegt met answer",
  "keuze nodig": "een besluit van de eigenaar, vastgelegd met answer",
  "versturen niet toegestaan": "toestemming om te versturen: een testomgeving, verklaard bij inventory",
  "buiten de afbakening": "een nieuw onderzoek met dat adres erbij (inventory --also-origin)",
  "veegronde mist": "een nieuwe afmaakronde (tasks --again), of een instrument dat loep nog mist",
  "budget op": "een nieuwe afmaakronde (tasks --again)",
  "geen geldig resultaat": "een nieuwe afmaakronde (tasks --again)",
  "proef werkte niet": "een proef van loep die werkt: een nieuwe afmaakronde (tasks --again) na een herstel in loep",
  "niet bereikbaar": "een nieuwe afmaakronde (tasks --again) zodra het deel weer laadt",
};

/** How a count of decisions of one kind reads in a sentence. */
const DECIDED_NL: Record<Exclude<DecisionKind, "onbesloten">, string> = {
  gepland: "herstel gepland",
  opgelost: "opgelost volgens de organisatie",
  zienswijze: "een andere zienswijze",
  onevenredig: "onevenredige last",
};

/** The decisions that count in a signed report: one per defect of the evaluation, without "onbesloten". */
function decidedDefects(evaluation: Evaluation, layer: DecisionLayer): Map<string, Decision> {
  const ids = new Set((evaluation.signature ? (evaluation.defects ?? []) : []).map((defect) => defect.id));
  return new Map(layer.decisions.filter((decision) => ids.has(decision.defect.id) && decision.decision !== "onbesloten").map((decision) => [decision.defect.id, decision]));
}

/**
 * What the decisions mean for status B, once nothing is open and the report is signed: how many
 * defects have one, of which kind, and which defect has a decision without a date. The statement
 * asks a dated measure per failed criterion of the legal version (`measureFor`); this part says
 * what the decisions leave open before the statement does (#678).
 */
function decisionsForB(evaluation: Evaluation, layer: DecisionLayer): { textNl: string; complete: boolean; decided: boolean } | null {
  const defects = evaluation.signature ? sortDefects(evaluation.defects ?? []) : [];
  if (defects.length === 0) return null;
  const decisions = decidedDefects(evaluation, layer);
  const kinds = (Object.keys(DECIDED_NL) as (keyof typeof DECIDED_NL)[]).map((kind) => ({ kind, count: [...decisions.values()].filter((decision) => decision.decision === kind).length })).filter((entry) => entry.count > 0);
  const kindsNl = listNl(kinds.map((entry) => `${entry.count} keer ${DECIDED_NL[entry.kind]}`));
  const countNl =
    decisions.size === 0
      ? defects.length === 1
        ? "Bij het gebrek staat nog geen besluit."
        : `Bij geen van de ${defects.length} gebreken staat een besluit.`
      : defects.length === 1
        ? `Bij het gebrek staat een besluit: ${DECIDED_NL[kinds[0]!.kind]}.`
        : `Bij ${decisions.size} van de ${defects.length} gebreken staat een besluit: ${kindsNl}.`;
  // The statement is about the version the law names: a defect under a criterion of 2.2 alone needs no measure there.
  const legal = new Set(evaluation.criteria.filter((criterion) => criterion.versions.includes(LEGAL_VERSION) && criterion.outcome === "failed").flatMap((criterion) => criterion.findings.map((finding) => finding.id)));
  const undated = defects.filter((defect) => defect.findingIds.some((id) => legal.has(id)) && (!decisions.has(defect.id) || measureDate(decisions.get(defect.id)!) === null)).map((defect) => defect.id);
  const asksNl = "Status B vraagt bij elk gebrek een maatregel met een datum.";
  // Without any decision the measures can still come from the input of the statement, so no defect is named.
  const textNl =
    undated.length === 0
      ? `${countNl} ${decisions.size === 0 ? asksNl : "Elk besluit is een maatregel met een datum, en dat is wat status B bij een gebrek vraagt."}`
      : decisions.size === 0
        ? `${countNl} ${asksNl}`
        : `${countNl} ${asksNl} Bij ${listNl(undated)} staat geen besluit met een datum. ${NO_DATED_MEASURE_NL}`;
  return { textNl, complete: undated.length === 0 && decisions.size > 0, decided: decisions.size > 0 };
}

function forStatusB(evaluation: Evaluation, layer: DecisionLayer): ReportDerived["forB"] {
  if (evaluation.purpose !== "verantwoorden") return null;
  const count = (basis: string): number => evaluation.criteria.filter((criterion) => criterion.basis === basis).length;
  const basisNl = `${count("measured")} criteria ${BASIS_NL.measured}, ${count("observed")} ${BASIS_NL.observed}, ${count("person")} ${BASIS_NL.person}, ${count("open")} open.`;
  const open = evaluation.criteria.filter((criterion) => criterion.outcome === "cantTell" || criterion.outcome === "untested");
  const openNl = open.map((criterion) => {
    if (criterion.outcome === "untested") return { criterion: criterion.id, closesNl: "een beoordeling: het criterium heeft nog geen oordeel" };
    const kinds = [...new Set(criterion.missingNl.map((point) => openPoint(point).kind?.prefix ?? null))];
    const closes = kinds.map((kind) => (kind ? CLOSES_NL[kind] : null) ?? "een nieuwe beoordeling: bij een punt staat niet wat het sluit");
    return { criterion: criterion.id, closesNl: [...new Set(closes)].join("; ") };
  });
  const failed = evaluation.criteria.filter((criterion) => criterion.outcome === "failed").length;
  if (open.length > 0) return { headingNl: REPORT_TEXT.forB.missing, basisNl, openNl, doneNl: null, decided: false };
  const decisions = decisionsForB(evaluation, layer);
  if (decisions) return { headingNl: decisions.complete ? REPORT_TEXT.forB.rests : REPORT_TEXT.forB.missing, basisNl, openNl, doneNl: `Er staat geen criterium open. ${decisions.textNl}`, decided: decisions.decided };
  if (failed === 0) return { headingNl: REPORT_TEXT.forB.restsNoDefect, basisNl, openNl, doneNl: "Er staat geen criterium open.", decided: false };
  // Before signing there is no decision yet, so the measures are what is still missing.
  const doneNl = `Er staat geen criterium open. Een gebrek houdt status B niet tegen, als er per gebrek een maatregel bij staat (${failed === 1 ? "1 criterium voldoet" : `${failed} criteria voldoen`} niet).`;
  return { headingNl: REPORT_TEXT.forB.missing, basisNl, openNl, doneNl, decided: false };
}

/** What stands next to the defects: what a person found failing, what touches the vendor, and what to find out. */
function todo(evaluation: Evaluation): ReportDerived["todo"] {
  const findings = sortedFindings(evaluation);
  return {
    person: evaluation.criteria.filter((criterion) => criterion.established?.by === "person" && criterion.outcome === "failed").map((criterion) => ({ criterion: criterion.id, textNl: [...(criterion.answers ?? []).filter((answer) => answer.outcome === "failed").map((answer) => ({ textNl: answer.didNl, role: answer.role })), ...(criterion.adjustment?.to === "failed" ? [{ textNl: criterion.adjustment.reasonNl, role: criterion.adjustment.role }] : [])].map((entry) => `${entry.textNl.replace(/\.$/, "")} (functie: ${entry.role})`).join("; ") })),
    vendor: evaluation.vendor
      ? {
          nameNl: evaluation.vendor.nameNl,
          elements: [...new Set(findings.flatMap((finding) => finding.vendorTags ?? []))].sort().map((tag) => ({ tag, findingIds: findings.filter((finding) => finding.vendorTags?.includes(tag)).map((finding) => finding.id) })),
        }
      : null,
    investigate: investigate(evaluation),
  };
}

/** Whether the points "versturen niet toegestaan" of a run that might send all say that its budget ran out. */
function budgetSpent(evaluation: Evaluation, missingNl: string[]): boolean {
  const points = missingNl.map(openPoint).filter((point) => point.kind?.prefix === NOT_SENT);
  return Boolean(evaluation.chain?.writes.allowed) && points.length > 0 && points.every((point) => /budget voor versturen van deze run is op/.test(point.textNl));
}

/**
 * The declaration that would have closed the points "versturen niet toegestaan": a test
 * environment at inventory. `--test-environment` may be the origin of an embedded frame alone, so
 * nothing is sent to the rest of the site, and it may be repeated. The flags carry the origins the
 * points name. A site on this machine that could send keeps `--allow-writes` next to it.
 */
const testEnvironmentFlags = (evaluation: Evaluation, origins: string[]): string =>
  `${evaluation.chain?.writes.local ? "--allow-writes " : ""}${(origins.length > 0 ? origins : ["<origin>"]).map((origin) => `--test-environment ${origin}`).join(" ")}`;

function notSentDeclaration(evaluation: Evaluation, items: OpenGroup[]): NotSent {
  const origins = notSentOrigins(evaluation.criteria.flatMap((criterion) => criterion.missingNl));
  const named =
    origins.length === 1
      ? `In de open punten staat als adres ${origins[0]}. `
      : origins.length > 1
        ? `In de open punten staan ${origins.length} adressen: ${origins.join(", ")}. `
        : "";
  const spentIds = items.map((item) => item.criterion).filter((id) => budgetSpent(evaluation, evaluation.criteria.find((criterion) => criterion.id === id)?.missingNl ?? []));
  // The budget is raised in this evaluation, and a new finishing round measures what it held back: no new evaluation is needed (#899).
  // On this machine nobody declared anything: whoever runs the evaluation raises it.
  const raiser = evaluation.chain?.writes.local ? "Wie het onderzoek uitvoert" : "Wie de testomgeving verklaarde";
  const raiseNl = (ids: string[]): string => `Daarna meet een nieuwe afmaakronde ze (tasks --run <run> --again ${ids.join(",")}), en wordt het rapport opnieuw gemaakt.`;
  if (spentIds.length === items.length)
    return {
      items,
      onlyCriteria: items.map((item) => item.criterion).filter((id) => waitsOnlyOnSending(evaluation.criteria.find((criterion) => criterion.id === id)?.missingNl ?? [])),
      declarationNl: `Dit onderzoek mocht versturen, maar het budget voor versturen was op voordat deze punten aan de beurt kwamen. ${raiser} verhoogt het budget in dit onderzoek met`,
      flags: "writes --run <run> --max-writes <aantal>",
      originNl: `${raiseNl(spentIds)} ${named}Elk bericht komt echt aan bij wie de chat of het formulier ontvangt. Kies daarom een budget dat de ontvanger verwacht.`,
      headingNl: REPORT_TEXT.investigate.notSentBudget,
      introNl: REPORT_TEXT.investigate.notSentBudgetIntro,
    };
  const spentNl = spentIds.length > 0 ? ` Bij ${spentIds.length === 1 ? "criterium" : "de criteria"} ${spentIds.join(", ")} mocht dit onderzoek wel versturen, maar was het budget voor versturen op. Daarvoor is geen nieuw onderzoek nodig: ${raiser.charAt(0).toLowerCase()}${raiser.slice(1)} verhoogt het budget met writes --run <run> --max-writes <aantal>. ${raiseNl(spentIds)}` : "";
  const already = evaluation.chain?.writes.allowed ? "Dit onderzoek mocht alleen versturen naar de testomgeving die bij de onderzoeksgegevens staat; deze punten gaan over een ander adres. " : "";
  return {
    items,
    onlyCriteria: items.map((item) => item.criterion).filter((id) => waitsOnlyOnSending(evaluation.criteria.find((criterion) => criterion.id === id)?.missingNl ?? [])),
    declarationNl: "Een nieuw onderzoek meet deze punten als bij inventory een testomgeving wordt verklaard, door iemand met naam en functie:",
    flags: `${testEnvironmentFlags(evaluation, origins)} --declared-by "<naam>, <functie>"`,
    originNl:
      `${already}${named}Dat mag de origin van alleen een ingesloten venster zijn, zoals een chat of een formulier van een andere partij: dan gaat alleen daarheen iets weg en wordt naar de rest van de site niets verstuurd. Gaan berichten naar meer adressen, geef dan elke origin met een eigen --test-environment. ` +
      "Neem de origin waar het bericht naartoe gaat; meestal is dat die van het venster zelf. Verklaar het alleen als versturen daar geen gevolgen heeft. Het rapport noemt dan de functie van wie het verklaarde; de naam staat in het dossier van het onderzoek." +
      spentNl,
  };
}

/** Every open point of the evaluation, also the ones next to a verdict that did come: by whose work it is. */
function investigate(evaluation: Evaluation): ReportDerived["todo"]["investigate"] {
  const isOpen = (criterion: CriterionResult): boolean => criterion.outcome === "cantTell" || criterion.outcome === "untested";
  // The criteria without a verdict first: those are what the status waits for.
  const criteria = [...evaluation.criteria.filter(isOpen), ...evaluation.criteria.filter((criterion) => !isOpen(criterion))];
  const result: ReportDerived["todo"]["investigate"] = { owner: [], toCheck: [], notSent: null, unreachable: [], unsorted: [], toolboxNl: null };
  const placed = new Set<string>();
  const anchor = (id: string): boolean => !placed.has(id) && placed.add(id).has(id);
  const full = (wanted: (point: ReturnType<typeof openPoint>) => boolean): OpenGroup[] =>
    criteria.flatMap((criterion) => {
      const points = openPoints(criterion).filter(wanted);
      if (points.length === 0) return [];
      return [{ criterion: criterion.id, outcomeNl: SHOWN_LABEL[shownOutcome(criterion)].toLowerCase(), pointsNl: points.map((point) => (point.kind?.prefix === "keuze nodig" ? `Keuze: ${point.textNl}` : point.kind?.prefix === OUTSIDE_SCOPE ? `Buiten de afbakening: ${point.textNl}` : point.textNl)), anchor: anchor(criterion.id) }];
    });
  // What waits only for permission to send stands apart: no person is needed for it, one declaration is.
  result.owner = full((point) => point.kind?.reader === "owner" && point.kind.prefix !== NOT_SENT);
  // A failed criterion gets no finishing round for what was passed on to it; the places stay in its limits, and stand here for whoever repairs it.
  result.toCheck = criteria.flatMap((criterion) => {
    const places = criterion.outcome === "failed" ? (criterion.limitsNl ?? []).map(passedOnPlace).filter((place) => place !== null) : [];
    if (places.length === 0) return [];
    return [{ criterion: criterion.id, outcomeNl: SHOWN_LABEL[shownOutcome(criterion)].toLowerCase(), pointsNl: places.map((place) => `Op ${place.page} (${place.where}), gezien bij criterium ${place.criterion}: ${place.noteNl}`), anchor: anchor(criterion.id) }];
  });
  const notSent = full((point) => point.kind?.prefix === NOT_SENT);
  result.notSent = notSent.length > 0 ? notSentDeclaration(evaluation, notSent) : null;
  result.unreachable = full((point) => point.kind?.prefix === UNREACHABLE);
  result.unsorted = full((point) => point.kind === null);
  const ofToolbox = criteria.filter((criterion) => openPoints(criterion).some((point) => point.kind?.reader === "toolbox"));
  if (ofToolbox.length > 0) {
    const ids = (some: CriterionResult[]): string => some.map((criterion) => criterion.id).join(", ");
    const without = ofToolbox.filter(isOpen);
    result.toolboxNl = `Bij ${criteriaCount(ofToolbox.length)} staan ook punten over dit onderzoek zelf, zoals een proef die niet werkte (${ids(ofToolbox)}). Daar hoeft de eigenaar van de site niets mee te doen; ze staan in bijlage A.${without.length > 0 ? ` ${without.length === 1 ? "Eén daarvan heeft" : `${without.length} daarvan hebben`} nog geen oordeel (${ids(without)}): dat moet een nieuwe meting of een persoon vaststellen.` : ""}`;
  }
  return result;
}

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

/** Page labels in a short form: three or more in a row become "P01 t/m P14". */
function pagesShort(pages: string[], labels: string[]): string {
  const parts: string[] = [];
  for (let index = 0; index < pages.length; ) {
    let end = index;
    while (end + 1 < pages.length && labels.indexOf(pages[end + 1]!) === labels.indexOf(pages[end]!) + 1 && labels.includes(pages[end]!)) end++;
    if (end - index >= 2) parts.push(`${pages[index]} t/m ${pages[end]}`);
    else parts.push(...pages.slice(index, end + 1));
    index = end + 1;
  }
  return parts.join(", ");
}

/** Whether visitors need the part for a core task, as the weighing step recorded it; false without a weighing. */
const atCoreTask = (defect: Defect): number => Number(defect.weighing !== undefined && defect.weighing.task !== null);

/**
 * Defects heaviest first: by severity, then what visitors need for a core task before the rest,
 * then by how many pages they touch. The chapter with the defects, the one on decisions and `decide` use this order.
 */
export const sortDefects = (defects: Defect[]): Defect[] =>
  [...defects].sort(
    (a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || atCoreTask(b) - atCoreTask(a) || b.pages.length - a.pages.length || compareCriterionIds(a.mainCriterion, b.mainCriterion) || a.id.localeCompare(b.id),
  );

const attemptsNl = (attempts: number): string => (attempts === 1 ? "één agent begon eraan" : `${attempts} agents begonnen eraan`);

function deriveDefects(evaluation: Evaluation, labels: string[]): DefectsDerived | null {
  const defects = evaluation.defects;
  if (!defects) return null;
  const findings = allFindings(evaluation);
  const sorted = sortDefects(defects);
  const proposal = evaluation.merge?.proposal;
  return {
    countsNl: `${plural(defects.length, "gebrek", "gebreken")}, ${plural(findings.length, "bevinding", "bevindingen")} onder ${criteriaCount(new Set(findings.map((finding) => finding.criterion)).size)}`,
    pagesNl: Object.fromEntries(defects.map((defect) => [defect.id, `${pagesShort(defect.pages, labels)}${defect.morePages ? " e.a." : ""}`])),
    byPage: Object.fromEntries(labels.map((label) => [label, sorted.filter((defect) => findings.some((finding) => defect.findingIds.includes(finding.id) && finding.locations.some((location) => location.page === label))).map((defect) => defect.id)])),
    mergeNl:
      "Bevindingen over dezelfde plek zijn met vaste regels samengevoegd tot gebreken. De regels voegen alleen samen wat zeker is. " +
      (proposal?.status === "not-needed"
        ? "Er bleven geen bevindingen over die genoeg op elkaar lijken om nog na te kijken."
        : proposal?.status === "applied"
          ? `${proposal.pairs === undefined ? "Daarna heeft een taalmodel gekeken wat verder bij elkaar hoort" : `Daarna heeft een taalmodel ${proposal.pairs === 1 ? "één paar bevindingen" : `${proposal.pairs} paren bevindingen`} nagekeken die hetzelfde gebrek in andere woorden konden zijn. Het zei per paar wat er van de ene bevinding overblijft als iemand alleen de andere herstelt, en vaste regels hebben samengevoegd waar niets overblijft`}. Die stap geeft niet elke keer dezelfde uitkomst. Ze kan geen bevinding schrappen of wijzigen en geen oordeel over een criterium veranderen. Het aantal gebreken kan daardoor per keer iets verschillen, het aantal bevindingen en de uitkomst per criterium niet. In dit onderzoek voegde de stap ${proposal.joined} keer gebreken samen en koos ze ${proposal.mainOverridden} keer een ander hoofdcriterium.`
          : `Er kunnen nog bevindingen over hetzelfde gebrek los van elkaar staan: de tweede stap, waarin een taalmodel nakijkt wat verder bij elkaar hoort, is niet uitgevoerd${proposal?.pairs ? ` voor ${proposal.pairs === 1 ? "het paar bevindingen" : `de ${proposal.pairs} paren bevindingen`} waarover de regels niet konden beslissen` : ""}.`),
    severityNl:
      evaluation.weighing?.status === "applied"
        ? `De ernst van een bevinding volgt uit wat per bevinding is vastgelegd: welke groepen bezoekers ze hindert, wat er voor elke groep gebeurt, en of bezoekers dit deel nodig hebben voor een kerntaak van de site. Een taalmodel heeft dat vastgelegd uit de bevindingen. De ernst zelf volgt daarna uit een vaste tabel. Kan een groep iets niet wat nodig is voor een kerntaak, dan is de ernst blokkerend. Kan een groep iets anders niet, dan is ze hoog. Lukt het alleen met een omweg, dan is ze midden, en kost het extra moeite, dan laag. De groep die het zwaarst wordt geraakt telt; hoe groot die groep is, telt niet. Een gebrek heeft de hoogste ernst van zijn bevindingen. De groepen zijn de gebruikersbehoeften uit EN 301 549, paragraaf 4.2. Wat bij een bevinding over een groep staat, is afgeleid uit de bevinding en niet met hulpsoftware of met bezoekers waargenomen. Deze stap geeft niet elke keer dezelfde uitkomst. Ze kan geen gebrek schrappen en geen oordeel over een criterium veranderen, en een vaste controle weigert een tekst die een groep klein of onbelangrijk noemt.`
        : evaluation.weighing?.status === "stale"
          ? `De ernst van een gebrek is de hoogste ernst die de beoordelaars aan zijn bevindingen gaven. Er is een weging van de bevindingen per groep bezoekers, maar die is niet toegepast: ${{ unchecked: "ze is niet gecontroleerd, of na de controle gewijzigd", findings: "ze is gemaakt voor andere bevindingen dan deze", task: "ze is gemaakt met een andere versie van de opdracht", "core-tasks": "ze is gemaakt met andere kerntaken" }[evaluation.weighing.reason ?? "findings"]}.`
          : evaluation.weighing
            ? `De ernst van een gebrek is de hoogste ernst die de beoordelaars aan zijn bevindingen gaven. De stap die per bevinding vastlegt welke groepen bezoekers ze hindert, is ${evaluation.weighing.attempts ? `mislukt: ${attemptsNl(evaluation.weighing.attempts)}, en ${evaluation.weighing.partsDone ?? 0} van de ${evaluation.weighing.parts ?? 0} delen is klaar` : "niet uitgevoerd"}.`
            : // An evaluation from before the step existed says nothing about it.
              "De ernst van een gebrek is de hoogste ernst die de beoordelaars aan zijn bevindingen gaven.",
    notWeighedNl: notWeighedNl(evaluation),
  };
}

/** Names in a sentence: each between quotation marks, the last after "en". */
const namesNl = (names: string[]): string => {
  const quoted = names.map((name) => `\u201c${name}\u201d`);
  return quoted.length <= 1 ? quoted.join("") : `${quoted.slice(0, -1).join(", ")} en ${quoted.at(-1)}`;
};

/** A list in a sentence: "a, b en c". */
const listNl = (items: string[]): string => (items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} en ${items.at(-1)}`);

/** Before the names of the other groups a defect hinders, per consequence. */
const ALSO_NL: Record<Consequence, string> = { cannot: "Kunnen het ook niet gebruiken", detour: "Alleen met een omweg", effort: "Met extra moeite" };

/**
 * Who a defect hinders, for its card: the group with the heaviest consequence and what happens to
 * it, then the other groups by name, per consequence. Appendix A has the account of every group.
 */
function whoSentencesNl(affected: { group: AffectedGroup; consequence: Consequence }[], stopped: AffectedGroup[] | null, textOf: (group: AffectedGroup, consequence: Consequence) => string): string {
  // A defect that stops a group at a core task names a group it stops there first: another group can be unable to use a part of it that no task needs.
  const first = affected.find((entry) => stopped?.includes(entry.group) && entry.consequence === "cannot") ?? affected[0];
  if (!first) return REPORT_TEXT.weighing.noGroup;
  const others = CONSEQUENCES.map((consequence) => ({ consequence, names: affected.filter((entry) => entry !== first && entry.consequence === consequence).map((entry) => groupLabelNl(entry.group)) })).filter((step) => step.names.length > 0);
  return [`${upperFirst(groupLabelNl(first.group))} ${CONSEQUENCE_CLAUSE_NL[first.consequence]}.`, closedSentence(textOf(first.group, first.consequence)), ...others.map((step) => `${ALSO_NL[step.consequence]}: ${listNl(step.names)}.`)].filter((part) => part !== "").join(" ");
}

/**
 * Why a finding has its severity: what the heaviest consequence is and why the step is not a
 * higher one. For the highest step the sentence of the weighing on why the core task fails, for
 * the step below it the one on how the tasks work without the part. `groups` are the hindered
 * groups, heaviest first; `taskNl` is "de kerntaak ..." or "elke kerntaak".
 */
function reasonNl(severity: ReportFinding["severity"], groups: { labelNl: string; consequence: Consequence }[], taskNl: string | null, blocksNl: string | null, withoutNl: string | null): string {
  const worst = groups[0]?.consequence ?? null;
  if (worst === null) return `Het blijft een afwijking van de norm, dus de ernst is ${severity}.`;
  if (worst === "cannot" && taskNl) return `Dit deel is nodig voor ${taskNl}.${blocksNl ? ` ${closedSentence(blocksNl)}` : ""} Daarom is de ernst ${severity}.`;
  if (worst === "cannot") return `${withoutNl ? closedSentence(withoutNl) : "De kerntaken van de site lukken ook zonder dit deel."} Daarom is de ernst ${severity} en niet blokkerend.`;
  const one = groups.length === 1;
  if (worst === "detour") return `${one ? "Ze lopen hier niet vast, maar moeten" : `Geen groep loopt hier vast, maar ${listNl(groups.filter((group) => group.consequence === "detour").map((group) => group.labelNl))} moeten`} een andere weg nemen. Daarom is de ernst ${severity}.`;
  return `${one ? "Ze komen er langs de eigen weg" : "Elke groep komt er langs de eigen weg"}, maar het kost meer moeite. Daarom is de ernst ${severity}.`;
}

/**
 * The weighing in the words of the report. A defect is listed under "stopped" when a group can
 * not do something it needs for a core task: the severity "blokkerend" of the table.
 */
function deriveWeighing(evaluation: Evaluation): WeighingDerived | null {
  const record = evaluation.weighing;
  if (record?.status !== "applied" || !evaluation.defects) return null;
  const tasks = record.tasks ?? [];
  const nameOf = (id: string): string => tasks.find((task) => task.id === id)?.nameNl ?? id;
  const whereNl = (id: string): string => (id === TASK_ALL ? "elke kerntaak" : `de kerntaak “${nameOf(id)}”`);
  const factNl = (id: string | null): string => (id === null ? "geen" : id === TASK_ALL ? "elke kerntaak" : nameOf(id));
  const order: AffectedGroup[] = [EVERYONE, ...GROUPS.map((group) => group.id)];
  const byOrder = <T extends { group: AffectedGroup; consequence: Consequence }>(entries: T[]): T[] => [...entries].sort((a, b) => CONSEQUENCES.indexOf(a.consequence) - CONSEQUENCES.indexOf(b.consequence) || order.indexOf(a.group) - order.indexOf(b.group));
  const findings = new Map(allFindings(evaluation).map((finding) => [finding.id, finding]));
  const sorted = sortDefects(evaluation.defects).filter((defect) => defect.weighing);
  const ofFinding = Object.fromEntries(
    [...findings.values()]
      .filter((finding) => finding.weighing)
      .map((finding) => {
        const weighing = finding.weighing!;
        const affected = byOrder(weighing.affected);
        return [
          finding.id,
          {
            groups: affected.map((entry) => ({ leadNl: `${upperFirst(groupLabelNl(entry.group))} ${CONSEQUENCE_CLAUSE_NL[entry.consequence]}.`, textNl: closedSentence(entry.textNl) })),
            unaffected: (weighing.unaffected ?? []).map((entry) => ({ leadNl: `${upperFirst(groupLabelNl(entry.group))} krijgen hier hetzelfde als andere bezoekers.`, textNl: closedSentence(entry.sameNl) })),
            reasonNl: reasonNl(finding.severity, affected.map((entry) => ({ labelNl: groupLabelNl(entry.group), consequence: entry.consequence })), weighing.task === null ? null : whereNl(weighing.task), weighing.blocksNl ?? null, weighing.withoutNl ?? null),
            unsureNl: weighing.unsureNl ? `${REPORT_TEXT.weighing.unsure} ${closedSentence(weighing.unsureNl)}` : null,
            taskNl: factNl(weighing.task),
          },
        ];
      }),
  );
  const stoppedBy = (defect: Defect): AffectedGroup[] | null => {
    if (defect.severity !== "blokkerend") return null;
    const members = defect.findingIds.map((id) => findings.get(id)!).filter((finding) => finding.weighing && finding.weighing.task !== null);
    return order.filter((group) => members.some((finding) => finding.weighing!.affected.some((entry) => entry.group === group && entry.consequence === "cannot")));
  };
  // What happens to a group, in the words of the finding that weighs heaviest for it; the main finding of the defect goes first.
  const textOf = (defect: Defect) => (group: AffectedGroup, consequence: Consequence): string =>
    [defect.mainFindingId, ...defect.findingIds].flatMap((id) => findings.get(id)?.weighing?.affected ?? []).find((entry) => entry.group === group && entry.consequence === consequence)?.textNl ?? "";
  const ofDefect = Object.fromEntries(sorted.map((defect) => [defect.id, { whoNl: whoSentencesNl(byOrder(defect.weighing!.affected), stoppedBy(defect), textOf(defect)), taskNl: defect.weighing!.task === null ? null : factNl(defect.weighing!.task) }]));
  const defectOf = new Map(sorted.flatMap((defect) => defect.findingIds.map((id): [string, string] => [id, defect.id])));
  const stoppedNl = (groups: AffectedGroup[], together: boolean): string => `${upperFirst(listNl(order.filter((group) => groups.includes(group)).map((group) => groupLabelNl(group))))} lopen hier vast${together ? " door gebreken die samenkomen" : ""}.`;
  // A defect stops a group at a task when one of its findings says so: that finding names the task and says why it can not be finished.
  const stopping = (defect: Defect, task: string): ReportFinding[] =>
    [defect.mainFindingId, ...defect.findingIds.filter((id) => id !== defect.mainFindingId)].map((id) => findings.get(id)!).filter((finding) => finding.weighing?.task === task && finding.weighing.affected.some((entry) => entry.consequence === "cannot"));
  const stoppedGroups = new Map<string, Set<AffectedGroup>>();
  const perTask = [{ id: TASK_ALL, nameNl: "Bij elke kerntaak" }, ...tasks].map((task) => {
    // The defects that stop the same groups share a paragraph. Each keeps the reason that was written for it, under the title of the finding that stops the group.
    const causes = new Map<string, { groups: AffectedGroup[]; defects: { id: string; titleNl: string; whyNl: string }[] }>();
    for (const defect of sorted) {
      const by = stopping(defect, task.id);
      if (by.length === 0) continue;
      const groups = order.filter((group) => by.some((finding) => finding.weighing!.affected.some((entry) => entry.group === group && entry.consequence === "cannot")));
      const cause = causes.get(groups.join(" ")) ?? { groups, defects: [] };
      // The title of a defect is that of its main finding; when another finding stops the group, the defect is named by that one.
      cause.defects.push({ id: defect.id, titleNl: by.some((finding) => finding.id === defect.mainFindingId) ? defect.titleNl : by[0]!.titleNl, whyNl: closedSentence(by.map((finding) => finding.weighing!.blocksNl ?? "").find((text) => text !== "") ?? "") });
      causes.set(groups.join(" "), cause);
    }
    const atTask = new Set([...[...causes.values()].flatMap((cause) => cause.groups), ...(record.together ?? []).filter((entry) => entry.task === task.id).map((entry) => entry.group)]);
    if (atTask.size > 0) stoppedGroups.set(task.nameNl, atTask);
    const alone = [...causes.values()].map((cause) => {
      const shared = cause.defects.every((defect) => defect.whyNl === cause.defects[0]!.whyNl);
      return { whoNl: stoppedNl(cause.groups, false), whyNl: shared ? cause.defects[0]!.whyNl : "", together: false, defects: cause.defects.map((defect) => ({ ...defect, whyNl: shared ? "" : defect.whyNl })) };
    });
    const titleOf = new Map(sorted.map((defect) => [defect.id, defect.titleNl]));
    const together = (record.together ?? [])
      .filter((entry) => entry.task === task.id)
      .map((entry) => ({ whoNl: stoppedNl([entry.group], true), whyNl: closedSentence(entry.stopsNl), together: true, defects: [...new Set(entry.findings.map((id) => defectOf.get(id)).filter((id): id is string => id !== undefined))].map((id) => ({ id, titleNl: titleOf.get(id)!, whyNl: "" })) }));
    return { taskNl: task.nameNl, all: task.id === TASK_ALL, defects: alone.reduce((total, cause) => total + cause.defects.length, 0), causes: [...alone, ...together] };
  });
  const everywhere = perTask.some((task) => task.all && task.causes.length > 0);
  const free = perTask.filter((task) => !task.all && task.causes.length === 0).map((task) => task.taskNl);
  const anyStopped = perTask.some((task) => task.causes.length > 0);
  const open = evaluation.criteria.filter((criterion) => !["passed", "failed", "inapplicable"].includes(criterion.outcome));
  const count = (group: AffectedGroup, consequence: Consequence): number => sorted.filter((defect) => defect.weighing!.affected.some((entry) => entry.group === group && entry.consequence === consequence)).length;
  const high = sorted.filter((defect) => defect.severity === "hoog");
  const taskRow = (taskNl: string, of: (defect: Defect) => boolean): { taskNl: string; counts: number[] } => ({ taskNl, counts: SEVERITIES.filter((severity) => severity !== "hoog").map((severity) => sorted.filter((defect) => defect.severity === severity && of(defect)).length) });
  // Something that stops a group at every task stops it at each of them.
  const stoppedTasks = everywhere ? tasks.length : perTask.filter((task) => !task.all && task.causes.length > 0).length;
  const headlineNl =
    tasks.length === 0
      ? "Het onderzoek heeft geen kerntaken uit de site afgeleid."
      : tasks.length === 1
        ? `Bij de enige kerntaak loopt ${stoppedTasks === 0 ? "geen" : "een"} groep bezoekers vast.`
        : stoppedTasks === 0
          ? `Bij geen van de ${tasks.length} kerntaken loopt een groep bezoekers vast.`
          : stoppedTasks === tasks.length
            ? `Bij ${tasks.length === 2 ? "beide" : `alle ${tasks.length}`} kerntaken loopt een groep bezoekers vast.`
            : `Bij ${stoppedTasks} van de ${tasks.length} kerntaken loopt een groep bezoekers vast.`;
  const allStopped = new Set([...stoppedGroups.values()].flatMap((groups) => [...groups]));
  const stoppedAt = stoppedGroups.size > 1 ? "Bij een of meer kerntaken" : everywhere ? "Bij elke kerntaak" : `Bij de kerntaak ${[...stoppedGroups.keys()][0]}`;
  return {
    headlineNl,
    stoppedGroupsNl: allStopped.size === 0 ? "" : `${stoppedAt} lopen ${listNl(order.filter((group) => allStopped.has(group)).map((group) => groupLabelNl(group)))} vast.`,
    introNl: "Een kerntaak is iets waarvoor bezoekers naar de site komen. Het onderzoek heeft de kerntaken uit de site afgeleid. Vastlopen betekent dat een groep iets niet kan wat voor de taak nodig is.",
    // What stops the most stands first; the order of the tasks themselves breaks a tie.
    stopped: perTask
      .filter((task) => task.causes.length > 0)
      .sort((a, b) => Number(b.all) - Number(a.all) || b.defects - a.defects)
      .map(({ taskNl, causes }) => ({ taskNl, causes })),
    // Something that stops a group at every task leaves no task free.
    notStoppedNl:
      free.length === 0 || everywhere
        ? null
        : anyStopped
          ? `Bij ${free.length === 1 ? "de andere kerntaak" : "de andere kerntaken"}, ${namesNl(free)}, loopt op de onderzochte pagina's geen groep vast. Wat daar een omweg of extra moeite geeft, staat bij de gebreken.`
          : // The headline counts the tasks, and the table per core task names them.
            "Het onderzoek vond op de onderzochte pagina's geen gebrek waardoor een groep vastloopt. Wat een omweg of extra moeite geeft, staat bij de gebreken.",
    // Measured: which defects stop a group is the least repeatable part of the weighing (validatie/weging/README.md), so the list says so itself.
    limitsNl: `Deze lijst komt uit één weging door een taalmodel. Bij een tweede weging kan er een enkel gebrek bij komen of af vallen. Elke bevinding is apart gewogen. Dat meer gebreken op dezelfde weg een groep samen tegenhouden, staat hier alleen als het uit de bevindingen bleek.${open.length === 0 ? "" : ` Over ${plural(open.length, "criterium", "criteria")} heeft het onderzoek nog geen oordeel; ook daar kan een groep vastlopen.`}`,
    tasksIntroNl: `De tabel telt per kerntaak de gebreken met elke ernst.${high.length === 0 ? "" : ` ${high.length === 1 ? "Het ene gebrek met ernst hoog hoort" : `De ${high.length} gebreken met ernst hoog horen`} bij geen kerntaak: een groep kan het deel niet gebruiken, maar de kerntaken lukken zonder.`}`,
    tasks: [
      ...tasks.map((task) => taskRow(task.nameNl, (defect) => defect.weighing!.task === task.id)),
      taskRow(REPORT_TEXT.weighing.everyTask, (defect) => defect.weighing!.task === TASK_ALL),
      taskRow(REPORT_TEXT.weighing.noTask, (defect) => defect.weighing!.task === null),
    ].filter((row, index, rows) => index < tasks.length || index === rows.length - 1 || row.counts.some((value) => value > 0)),
    groups: order
      .map((group) => ({
        groupNl: upperFirst(groupLabelNl(group)),
        cannot: count(group, "cannot"),
        detour: count(group, "detour"),
        effort: count(group, "effort"),
        open: group === EVERYONE ? null : open.filter((criterion) => groupsFor(criterion.id)?.primary.includes(group)).length,
      }))
      // Every group of the standard has a row, also one no defect names: an empty row with open criteria is not "no hindrance".
      .filter((row) => row.open !== null || row.cannot + row.detour + row.effort > 0),
    ofFinding,
    ofDefect,
  };
}

/** The page titles without the end that at least half of the pages share, such as " - Gemeente Voorbeeld": in a list of places that end says nothing. */
function pageNames(evaluation: Evaluation): ReportDerived["pageNames"] {
  const labels = pageLabels(evaluation);
  const titles = evaluation.sample.items.map((item) => item.title.replace(/\s+/g, " ").trim());
  const count = new Map<string, number>();
  for (const title of titles) for (const match of title.matchAll(/ [-|–·] /g)) if (match.index > 0) count.set(title.slice(match.index), (count.get(title.slice(match.index)) ?? 0) + 1);
  const shared = [...count].filter(([, times]) => times >= 2 && times * 2 >= titles.length).sort(([a], [b]) => b.length - a.length)[0]?.[0] ?? null;
  const pages = evaluation.sample.items.map((item, index): [string, { titleNl: string; url: string }] => [labels[index]!, { titleNl: shared !== null && titles[index]!.endsWith(shared) ? titles[index]!.slice(0, -shared.length) : titles[index]!, url: item.url }]);
  const documents = (deriveDocuments(evaluation)?.rows ?? []).map((row): [string, { titleNl: string; url: string }] => [row.label, { titleNl: row.title, url: row.url }]);
  return Object.fromEntries([...pages, ...documents]);
}

/** The place in words of the page first: a heading and a text can be searched for in any source, a selector only in the HTML. */
const placeOf = (location: ReportFinding["locations"][number]): ReportPlace => ({
  page: location.page,
  wordsNl: [location.heading ? `onder de kop \u201c${location.heading}\u201d` : "", location.text ? `bij \u201c${location.text}\u201d` : ""].filter((part) => part !== "").join(", "),
  where: location.where,
});

/**
 * The chapter with the defects, and what appendix A adds per finding. The card says what is
 * wrong, who suffers, what to do and where; how the finding was established, the account per
 * group and the other findings of the defect are in the appendix, so no text stands twice (#504).
 */
function deriveCards(evaluation: Evaluation, checkLabels: ChainText["verification"], defects: DefectsDerived | null, weighing: WeighingDerived | null): Pick<ReportDerived, "cards" | "cardsNl" | "details"> {
  const findings = new Map(allFindings(evaluation).map((finding) => [finding.id, finding]));
  const labels = pageLabels(evaluation);
  const pageCount = evaluation.sample.items.length;
  const pagesOf = (finding: ReportFinding): string => {
    const located = labels.concat((evaluation.documents?.items ?? []).map((item) => item.label)).filter((label) => finding.locations.some((location) => location.page === label));
    if (located.length === 0) return finding.pagesAffected;
    return `${pagesShort(located, labels)}${pagesTouched(finding, pageCount) > located.length ? " e.a." : ""}`;
  };
  // Without the step that merges findings every finding is a card of its own.
  const items = evaluation.defects
    ? sortDefects(evaluation.defects).map((defect) => ({ ...defect, pagesNl: defects!.pagesNl[defect.id]!, taskNl: weighing?.ofDefect[defect.id]?.taskNl ?? null, whoNl: weighing?.ofDefect[defect.id]?.whoNl ?? null }))
    : sortedFindings(evaluation).map((finding) => ({ id: finding.id, titleNl: finding.titleNl, severity: finding.severity, owner: finding.owner, mainCriterion: finding.criterion, alsoCriteria: [] as string[], mainFindingId: finding.id, findingIds: [finding.id], pagesNl: pagesOf(finding), taskNl: null, whoNl: null }));
  const cards = items.map((item): ReportCard => {
    const main = findings.get(item.mainFindingId)!;
    const more = main.locations.length - PLACES_ON_CARD;
    const others = item.findingIds.filter((id) => id !== main.id).map((id) => findings.get(id)!);
    const from = [main, ...others].find((finding) => finding.severity === item.severity);
    return {
      id: item.id,
      findingId: main.id,
      titleNl: item.titleNl,
      severity: item.severity,
      owner: item.owner,
      criterion: item.mainCriterion,
      alsoCriteria: item.alsoCriteria,
      pagesNl: item.pagesNl,
      taskNl: item.taskNl,
      wrongNl: main.observedNl,
      whoNl: item.whoNl ?? main.impactNl,
      fixNl: main.fixNl,
      places: main.locations.slice(0, PLACES_ON_CARD).map(placeOf),
      morePlacesNl: more > 0 ? `En op nog ${plural(more, "plek", "plekken")}, zie bijlage A.` : null,
      others: others.map((other) => ({ id: other.id, criterion: other.criterion, titleNl: other.titleNl })),
      severityFromNl: from && from.id !== main.id ? `De ernst ${item.severity} komt van de bevinding bij ${from.criterion}.` : null,
    };
  });
  const labelsNl = REPORT_TEXT.detail;
  const details = Object.fromEntries(
    cards.flatMap((card) =>
      [card.findingId, ...card.others.map((other) => other.id)].map((id): [string, FindingDetail] => {
        const finding = findings.get(id)!;
        const weighed = weighing?.ofFinding[id];
        const onCard = id === card.findingId;
        const facts: [string, string | null][] = [
          [labelsNl.severity, finding.severity],
          [labelsNl.owner, finding.owner],
          [labelsNl.component, finding.component || null],
          [labelsNl.vendor, finding.vendorTags?.length ? finding.vendorTags.join(", ") : null],
          [labelsNl.pages, finding.pagesAffected],
          [REPORT_TEXT.weighing.task, weighed?.taskNl ?? null],
          [labelsNl.check, finding.verification ? checkLabels[finding.verification.status] : null],
        ];
        const groups = weighed ? (weighed.groups.length > 0 ? weighed.groups : weighed.unaffected) : [];
        return [
          id,
          {
            cardId: card.id,
            onCard,
            factsNl: facts.filter((fact): fact is [string, string] => fact[1] !== null),
            movedNl: finding.moved ? movedNl(finding.moved) : null,
            wrongNl: onCard ? null : finding.observedNl,
            fixNl: onCard ? null : finding.fixNl,
            whoNl: weighed
              ? [...(weighed.groups.length > 0 ? [] : [REPORT_TEXT.weighing.noGroup]), ...groups.map((group) => `${group.leadNl} ${group.textNl}`), weighed.reasonNl, ...(weighed.unsureNl ? [weighed.unsureNl] : [])]
              : onCard
                ? []
                : [finding.impactNl],
            places: onCard && card.morePlacesNl === null ? [] : finding.locations.map(placeOf),
          },
        ];
      }),
    ),
  );
  const steps = SEVERITIES.map((severity) => ({ severity, count: cards.filter((card) => card.severity === severity).length })).filter((step) => step.count > 0).sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);
  const total = evaluation.defects ? plural(cards.length, "gebrek", "gebreken") : findingsCount(cards.length);
  const cardsNl = cards.length === 0 ? REPORT_TEXT.noDefects : `Het onderzoek vond ${total}: ${listNl(steps.map((step) => `${step.count} met ernst ${step.severity}`))}.`;
  return { cards, cardsNl, details };
}

/** The lines under a decision: what, when, the alternative, who decided and how it was recorded. */
export function decisionLines(decision: Decision): string[] {
  const text = REPORT_TEXT.measures;
  const date = decision.decision === "gepland" || decision.decision === "opgelost" ? decision.date : null;
  return [
    ...(decision.whatNl ? [`${text.what[decision.decision]}: ${decision.whatNl}`] : []),
    ...(date ? [`${text.date[decision.decision as "gepland" | "opgelost"]}: ${dateNl(`${date}T12:00:00Z`)}`] : []),
    ...(decision.alternativeNl ? [`${text.alternative}: ${decision.alternativeNl}`] : []),
    `${text.by}: functie ${decision.role}, ${recordedNl(decision, decision.decidedAt) ?? `op ${dateNl(decision.decidedAt)}`}`,
  ];
}

const decisionLabel = (kind: DecisionKind, date: string | null, remeasured?: string): string => decisionLabelNl(kind, date ? dateNl(`${date}T12:00:00Z`) : null, remeasured);

/**
 * Per defect what the organisation decided, for a signed report: the decisions come after
 * signing, as a layer of their own next to the seal. A concept has no such chapter.
 */
function deriveMeasures(evaluation: Evaluation, layer: DecisionLayer): MeasuresDerived | null {
  if (!evaluation.signature || !evaluation.defects || evaluation.defects.length === 0) return null;
  const byDefect = new Map(layer.decisions.map((decision) => [decision.defect.id, decision]));
  const sorted = sortDefects(evaluation.defects);
  const decided = sorted.filter((defect) => byDefect.has(defect.id) && byDefect.get(defect.id)!.decision !== "onbesloten").length;
  return {
    countsNl: `${decided} van de ${plural(sorted.length, "gebrek", "gebreken")} ${decided === 1 ? "heeft" : "hebben"} een besluit; ${sorted.length - decided} nog niet.`,
    layerNl: layer.sha256
      ? `De besluiten staan in de map besluiten van het onderzoek, buiten het zegel, met een eigen kenmerk: ${layer.sha256.slice(0, 12)}. Daar staat ook wie besloot; dit rapport noemt de functie.`
      : "Er is nog niets besloten.",
    rows: sorted.map((defect) => {
      const decision = byDefect.get(defect.id);
      const rechecks = layer.rechecks?.checked ?? [];
      const remeasured = remeasuredNl(defect.findingIds, rechecks, dateNl);
      const measured = decision?.decision === "opgelost" && remeasured !== NOT_REMEASURED_NL ? defect.findingIds.filter((id) => rechecks.some((entry) => entry.finding === id)) : [];
      return {
        defectId: defect.id,
        titleNl: defect.titleNl,
        severity: defect.severity,
        criteriaNl: [defect.mainCriterion, ...defect.alsoCriteria].join(", "),
        decisionNl: decision ? decisionLabel(decision.decision, decision.date, remeasured) : DECISION_LABEL_NL.onbesloten,
        linesNl: decision
          ? [...decisionLines(decision), ...decision.previous.map((earlier) => `${REPORT_TEXT.measures.earlier}: ${decisionLabel(earlier.decision, earlier.date).toLowerCase()}, functie ${earlier.role}, ${recordedNl(earlier, earlier.decidedAt) ?? `op ${dateNl(earlier.decidedAt)}`}`)]
          : [],
        remeasured: measured.map((findingId) => ({ findingId, anchor: recheckAnchor(findingId) })),
      };
    }),
  };
}

const recheckAnchor = (findingId: string): string => `nameting-${findingId}`;

const recheckPlaceNl = (place: RecheckPlace): string => [place.url, place.width !== null ? `${place.width} pixels breed` : null, place.scheme === "dark" ? "donker kleurschema" : null, place.inState ? "in een toestand" : null].filter(Boolean).join(", ");

/**
 * The rechecks of findings after the evaluation, for appendix C of a signed report and for the
 * working file `rechecks/nametingen.md`. Null when no recheck passed its check.
 */
export function deriveRechecks(evaluation: Evaluation, loaded: { checked: CheckedRecheck[]; unchecked: number }): RechecksDerived | null {
  if (loaded.checked.length === 0) return null;
  const text = REPORT_TEXT.rechecks;
  const versions = [...new Set(loaded.checked.map((entry) => entry.toolboxVersion))].sort();
  const madeWith = evaluation.toolchain.toolbox.version;
  return {
    entries: loaded.checked.map((entry, at) => ({
      // The latest recheck of a finding is the one the chapter with the decisions links to.
      anchor: loaded.checked.slice(at + 1).some((later) => later.finding === entry.finding) ? `${recheckAnchor(entry.finding)}-${at + 1}` : recheckAnchor(entry.finding),
      findingId: entry.finding,
      titleNl: entry.titleNl,
      criterion: entry.criterion,
      outcome: entry.outcome,
      linesNl: [
        `${text.measuredAt}: ${dateTimeNl(entry.measuredAt)}`,
        `${text.where}: ${entry.whereNl}`,
        ...(entry.places.length > 0 ? [`${text.places}: ${[...new Set(entry.places.map(recheckPlaceNl))].join("; ")}`] : []),
        `${text.observed}: ${entry.observedNl}`,
        ...(entry.outcome === "niet na te gaan" && entry.reasonNl ? [`${text.reason}: ${entry.reasonNl}`] : []),
        `${text.evidence}: ${entry.evidence.join(", ")}`,
      ],
    })),
    notesNl: [
      ...(versions.some((version) => version !== madeWith) ? [`Nagemeten met loep ${versions.join(" en ")}; het onderzoek is gemaakt met loep ${madeWith}. Een ander resultaat kan dan ook uit de instrumenten komen en niet alleen uit een herstel.`] : []),
      ...(loaded.unchecked > 0 ? [`${loaded.unchecked === 1 ? "Eén nameting haalde" : `${loaded.unchecked} nametingen haalden`} de controle niet, of ${loaded.unchecked === 1 ? "is" : "zijn"} daarna veranderd, en ${loaded.unchecked === 1 ? "staat" : "staan"} hier niet.`] : []),
    ],
  };
}

/** The rechecks as Markdown lines: one item per recheck with its facts under it. `linked` links each finding to its place in the report. */
export function rechecksMarkdownLines(derived: RechecksDerived, linked: boolean): string[] {
  const lines: string[] = [];
  for (const entry of derived.entries) {
    lines.push(`- <a id="${entry.anchor}"></a>**${esc(entry.titleNl)}** (${linked ? `[${entry.findingId}](#${entry.findingId})` : entry.findingId}), ${entry.criterion}: **${entry.outcome}**`);
    lines.push(...entry.linesNl.map((line) => `  - ${esc(line)}`));
  }
  if (derived.notesNl.length > 0) lines.push("", ...derived.notesNl.map(esc));
  return lines;
}

/**
 * What the outcome means for the accessibility statement. An unsigned report has no
 * status, so it also says which status would follow once somebody signs.
 */
function meaning(evaluation: Evaluation, stale: boolean): string[] {
  const paragraphs: string[] = [];
  const signed: Evaluation = evaluation.signature
    ? evaluation
    : { ...evaluation, signature: { name: "", role: "", organisation: "", signedAt: evaluation.evaluatedAt, statementNl: "", evaluationSha256: "", sealSha256: "" } };
  if (!evaluation.signature) {
    paragraphs.push(
      `Dit rapport is een concept: ${stale ? "de handtekening hoort bij een eerdere versie van dit onderzoek" : "niemand heeft ervoor getekend"}. Het kan daarom nog geen toegankelijkheidsverklaring onderbouwen. De bevindingen zijn wel bruikbaar om de site te verbeteren. Hieronder staat welke status past als het rapport wordt afgetekend.`,
    );
  }
  const legal = complianceStatus(signed, "2.1");
  const latest = complianceStatus(signed, "2.2");
  const sentence = (label: string, result: typeof legal): string => `${label}: ${STATUS_LABEL[result.status]}. ${result.reasonNl}`;
  const shared = legal.status === latest.status ? mergeCounts(legal.reasonNl, latest.reasonNl) : null;
  if (shared !== null) {
    paragraphs.push(`Voor WCAG 2.1, de versie waar EN 301 549 naar verwijst, en voor WCAG 2.2: ${STATUS_LABEL[legal.status]}. ${shared}`);
  } else {
    paragraphs.push(sentence("Voor WCAG 2.1, de versie waar EN 301 549 naar verwijst", legal), sentence("Voor WCAG 2.2", latest));
  }
  return paragraphs;
}

/** The evaluation as the report treats it: a signature for another version is set aside. */
export function withCurrentSignature(evaluation: Evaluation): { evaluation: Evaluation; stale: boolean } {
  const stale = evaluation.signature !== null && !signatureIsCurrent(evaluation);
  return { evaluation: stale ? { ...evaluation, signature: null } : evaluation, stale };
}

/** The models that recognised speech in this evaluation: read from the version of the measurements that listened. */
function speechModelsOf(evaluation: Evaluation): { name: string; sha256: string }[] {
  const models = new Map<string, { name: string; sha256: string }>();
  for (const tool of evaluation.instruments ?? []) {
    const model = modelOf(tool.version);
    if (model) models.set(`${model.name} ${model.sha256}`, model);
  }
  return [...models.values()].sort((a, b) => a.name.localeCompare(b.name) || a.sha256.localeCompare(b.sha256));
}

/** The browsers of the run for the list of tools: which version, which engine, used for what. No version is shown for a browser that did not run. */
export function browserLinesNl(evaluation: Evaluation): string[] {
  const version = (found: string | null): string => found ?? "(versie onbekend)";
  // An older evaluation names only the browser, by the id Playwright gives it ("chromium"): a name in the report starts with a capital.
  if (!evaluation.browsers) return [`${evaluation.toolchain.browser.name.replace(/^./, (letter) => letter.toUpperCase())} ${version(evaluation.toolchain.browser.version)}`];
  return evaluation.browsers.map((browser) => (browser.used ? `${browser.name} ${version(browser.version)} (motor ${browser.engine}): ${browser.usedForNl}` : `${browser.name} (motor ${browser.engine}): ${REPORT_TEXT.browserNotUsed}`));
}

export function deriveReport(input: Evaluation, decisions: DecisionLayer = { decisions: [], sha256: null }): ReportDerived {
  const { evaluation, stale } = withCurrentSignature(input);
  const hash = evaluationHash(evaluation);
  // The evaluation repeats each procedure's own limitation in its list; those belong with the criterion.
  const chain = chainText(evaluation);
  const work = todo(evaluation);
  const defects = deriveDefects(evaluation, pageLabels(evaluation));
  const weighing = deriveWeighing(evaluation);
  const cards = deriveCards(evaluation, chain.verification, defects, weighing);
  const history = deriveHistory(evaluation, cards.cards.map((card) => ({ id: card.id, titleNl: card.titleNl, severity: card.severity, findingIds: [card.findingId, ...card.others.map((other) => other.id)] })), dateNl);
  const procedureLimits = new Set(evaluation.criteria.filter((criterion) => criterion.procedure?.limitsNl).map((criterion) => `${criterion.id} ${criterion.titleNl}: ${criterion.procedure!.limitsNl}`));
  const sweep = sweepMadeWith(evaluation);
  return {
    hash,
    hashShort: hash.slice(0, 12),
    dateNl: dateNl(evaluation.evaluatedAt),
    siteAddress: siteAddressOf(evaluation.site),
    furtherOrigins: furtherOrigins(evaluation.site),
    madeWithNl: sweep ? `${REPORT_TEXT.madeWith} ${madeWith(evaluation, true)} voor de fasen van de agents; de veegronde is gemaakt met ${sweep}` : `${REPORT_TEXT.madeWith} ${madeWith(evaluation, true)}`,
    sweepNl: sweep ? `${sweep}, ${evaluation.sweepToolchain!.browser ? `browser ${evaluation.sweepToolchain!.browser.name} ${evaluation.sweepToolchain!.browser.version ?? "onbekend"}` : "browser onbekend (niet vastgelegd in variant.json)"}; de pakketten hieronder zijn die van de fasen van de agents` : null,
    madeWithShortNl: `${REPORT_TEXT.madeWith} ${madeWith(evaluation)}`,
    instrumentNl: `${madeWith(evaluation)}, ${REPORT_TEXT.instrument}.`,
    toolboxCommit: knownCommit(evaluation.toolchain.toolbox),
    toolboxChanged: changedSinceCommit(evaluation.toolchain.toolbox),
    signedDateNl: evaluation.signature ? dateNl(evaluation.signature.signedAt) : null,
    signed: evaluation.signature !== null,
    signature: evaluation.signature,
    signatureStale: stale,
    status: { "2.1": complianceStatus(evaluation, "2.1"), "2.2": complianceStatus(evaluation, "2.2") },
    statusSentenceNl: statusSentence(evaluation),
    examinedPagesNl: `${evaluation.sample.items.length}${evaluation.unmeasuredPages?.length ? `, waarvan ${evaluation.unmeasuredPages.length} niet gemeten` : ""}`,
    unmeasuredNl: Object.fromEntries((evaluation.unmeasuredPages ?? []).map((page) => [page.label, UNMEASURED_PAGE_NL])),
    executiveAbsentNl: evaluation.executiveSummary?.status === "stale" && (evaluation.executiveSummary.reason === "unread" || evaluation.executiveSummary.reason === "refuted") ? REPORT_TEXT.executiveAbsent[evaluation.executiveSummary.reason] : null,
    executive: evaluation.executiveSummary?.status === "applied" ? { paragraphs: [...evaluation.executiveSummary.paragraphs, ...(unmeasuredCountNl(evaluation) ? [unmeasuredCountNl(evaluation).trim()] : [])], beforeDecisions: decidedDefects(evaluation, decisions).size > 0, noteNl: REPORT_TEXT.executiveNote.replace("{model}", evaluation.executiveSummary.model ? ` (${evaluation.executiveSummary.model})` : "").replace("{reader}", evaluation.executiveSummary.readerModel ? ` (${evaluation.executiveSummary.readerModel})` : "") + (evaluation.executiveSummary.cut ? ` ${REPORT_TEXT.executiveCut}` : "") } : null,
    forB: forStatusB(evaluation, decisions),
    statusLine: statusLine(evaluation, stale),
    followsUpNl: evaluation.followsUp ? `Dit is een heronderzoek. Het vorige onderzoek is van ${dateNl(evaluation.followsUp.evaluatedAt)}, afgetekend op ${dateNl(evaluation.followsUp.signedAt)}, met kenmerk ${evaluation.followsUp.sha256.slice(0, 12)}.` : null,
    history,
    chain,
    versionAccuracyNl: versionAccuracyNl(evaluation.versionAccuracy, dateNl, evaluation.judgedOn),
    keyCheck: evaluation.keyCheck ? { titleNl: "Toets aan de sleutel van de testsite", linesNl: keyCheckLinesNl(evaluation.keyCheck, evaluation), referenceNl: evaluation.keyCheck.referenceNl } : null,
    // An evaluation from before the mark was kept was made the same way: by a language model.
    aiKeywords: ["AI-generated", ...(evaluation.aiGenerated ?? aiGeneratedMark(evaluation.judgment, evaluation.criteria)).models.map((model) => `AI-model: ${model}`)],
    agentModels: modelsNl(evaluation.judgment.model, evaluation.judgment.models),
    extensionsNl: extensionsNl(evaluation.judgment.extensions),
    scopeFramesNl: (evaluation.scope.frames ?? []).map(scopeFrameNl),
    browsersNl: browserLinesNl(evaluation),
    instrumentVersions: (evaluation.instruments ?? []).map((tool) => (tool.version ? tool.version.replace(/sha256:([0-9a-f]{8})[0-9a-f]{56}/g, "sha256 $1") : "onbekend")),
    speechModels: speechModelsOf(evaluation),
    meaningNl: meaning(evaluation, stale),
    aboutNl: [
      `Onderzocht zijn ${evaluation.sample.items.length} van de ${plural(evaluation.sample.populationSize, "unieke pagina", "unieke pagina's")} die loep op de site vond, volgens ${listNl([...evaluation.standards.wcag, evaluation.standards.en301549])}.${unmeasuredCountNl(evaluation)}${chain.writesNl ? ` Versturen van formulieren: ${chain.writesNl.replace(/^./, (letter) => letter.toLowerCase())}` : ""}`,
      chain.honestNl,
      REPORT_TEXT.aboutMore,
    ],
    pageLabels: pageLabels(evaluation),
    documents: deriveDocuments(evaluation),
    ...cards,
    pageNames: pageNames(evaluation),
    severityHeadingNl: Object.fromEntries(SEVERITIES.map((severity) => [severity, `Ernst: ${severity}`])),
    disagreementNl: chain.agreementNl,
    briefs: Object.fromEntries(evaluation.criteria.map((criterion) => [criterion.id, brief(criterion, evaluation.documents)])),
    recommendations: recommendationItems(evaluation),
    disputed: [...evaluation.criteria]
      .sort((a, b) => compareCriterionIds(a.id, b.id))
      .flatMap((criterion) => criterion.findings.flatMap((finding) => (finding.disputedReadings ? [{ cardId: cards.details[finding.id]!.cardId, findingId: finding.id, criterion: criterion.id, titleNl: finding.titleNl, readings: finding.disputedReadings }] : []))),
    todo: work,
    defects,
    weighing,
    measures: deriveMeasures(evaluation, decisions),
    rechecks: evaluation.signature && decisions.rechecks ? deriveRechecks(evaluation, decisions.rechecks) : null,
    signatureRecordedNl: evaluation.signature ? recordedNl(evaluation.signature, evaluation.signature.signedAt) : null,
    generalLimitationsNl: evaluation.limitationsNl.filter((limitation) => !procedureLimits.has(limitation)).map(closeCutQuote),
    procedureLimitations: evaluation.limitationsNl.filter((limitation) => procedureLimits.has(limitation)).length,
    outcomeOrder: shownOrder(evaluation),
    outcomeLabel: SHOWN_LABEL,
    shown: Object.fromEntries(evaluation.criteria.map((criterion) => [criterion.id, shownOutcome(criterion)])),
    tally: { "2.1": shownTally(evaluation, "2.1"), "2.2": shownTally(evaluation, "2.2") },
    scoreNoteNl: shownOrder(evaluation).includes("nothingFound") ? `${REPORT_TEXT.scoreNote} ${REPORT_TEXT.scoreNoteNothingFound}` : REPORT_TEXT.scoreNote,
    text: REPORT_TEXT,
  };
}

/**
 * Escape text that comes from data, so it cannot turn into Markdown structure. Code between
 * backticks stays code, as the PDF shows it; with an odd number of backticks every backtick is escaped.
 */
export function esc(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  const escape = (part: string): string => part.replace(/[\\`*_[\]<>|#]/g, (character) => `\\${character}`);
  const parts = clean.split("`");
  if (parts.length < 3 || parts.length % 2 === 0) return escape(clean);
  return parts.map((part, index) => (index % 2 === 0 ? escape(part) : part === "" ? "" : code(part))).join("");
}

/** Inline code that survives backticks in the content and pipes inside a table. */
function code(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim().replace(/\|/g, "\\|");
  const longest = Math.max(0, ...(clean.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  return longest > 0 ? `${fence} ${clean} ${fence}` : `${fence}${clean}${fence}`;
}

const outcomeText = (outcome: ShownOutcome): string => `${OUTCOME_SYMBOL[outcome]} ${SHOWN_LABEL[outcome]}`;
const shortHash = (hash: string | null | undefined): string => (hash ? code(hash.slice(0, 8)) : "geen");
const criterionAnchor = (id: string): string => `sc-${id}`;
const appendixAnchor = (id: string): string => `bijlage-${id}`;
const openAnchor = (id: string): string => `open-${id}`;
const findingLink = (finding: ReportFinding): string => `[${finding.id}](#${finding.id})`;
const bullets = (items: string[]): string[] => items.map((item) => `- ${item}`);

/** The line under the address for a site on more than one origin: the further origins it covers. Nothing for a site on one. */
export const alsoOnNl = (evaluation: Evaluation): string[] => {
  const further = furtherOrigins(evaluation.site);
  return further.length > 0 ? [`Ook onderdeel van de site: ${further.map((origin) => `<${origin}>`).join(", ")}`] : [];
};

function table(header: string[], rows: string[][], numeric: number[] = []): string[] {
  const align = header.map((_cell, index) => (numeric.includes(index) ? "---:" : "---"));
  return [header, align, ...rows].map((row) => `| ${row.join(" | ")} |`);
}

export function versionNote(criterion: CriterionResult): string | null {
  if (!criterion.versions.includes("2.2")) return "Alleen in WCAG 2.1";
  if (!criterion.versions.includes("2.1")) return "Nieuw in WCAG 2.2";
  return null;
}

export interface Grouping {
  key: string;
  name: string;
  criteria: CriterionResult[];
}

/** Criteria grouped by the leading parts of their number, in WCAG order. */
export function groupCriteria(criteria: CriterionResult[], depth: 1 | 2): Grouping[] {
  const groups = new Map<string, Grouping>();
  for (const criterion of criteria) {
    const key = criterion.id.split(".").slice(0, depth).join(".");
    const group = groups.get(key) ?? { key, name: depth === 1 ? criterion.principle : criterion.guideline, criteria: [] };
    group.criteria.push(criterion);
    groups.set(key, group);
  }
  return [...groups.values()];
}

/** How many criteria have each outcome, one row per version of WCAG. */
function scoreTable(derived: ReportDerived): string[] {
  const order = derived.outcomeOrder;
  return table(["Niveau A en AA", ...order.map(outcomeText), "Totaal"], VERSIONS.map((version) => [`WCAG ${version}`, ...order.map((outcome) => String(derived.tally[version][outcome])), String(derived.tally[version].total)]), order.map((_outcome, index) => index + 1).concat(order.length + 1));
}

/** Places as lines: the page by name and address, the words of the page, and the spot as recorded. */
const placeLines = (places: ReportPlace[], pages: ReportDerived["pageNames"]): string[] =>
  places.map((place) => {
    const page = pages[place.page];
    return `${esc(place.page)}${page ? ` [${esc(page.titleNl || "(geen titel)")}](<${page.url}>)` : ""}: ${[place.wordsNl ? esc(place.wordsNl) : "", code(place.where)].filter((part) => part !== "").join(", ")}`;
  });

/** The cutouts `render` made, by finding: the file relative to the report and its alternative text. */
export type CutoutPictures = Record<string, { file: string; altNl: string; /** In pixels, for a rendering that reserves the room; the Markdown does without. */ width?: number; height?: number }>;

/** The cutout of a finding as an image line, or nothing when it has none. */
const pictureLines = (finding: ReportFinding, pictures: CutoutPictures): string[] => (pictures[finding.id] ? [`![${esc(pictures[finding.id]!.altNl)}](${pictures[finding.id]!.file})`, ""] : []);

/** A sentence that ends as one; an empty text stays empty. */
const closedSentence = (text: string): string => text.trim().replace(/([^.!?])$/, "$1.");

/** Where a moved finding was found and why it stands at this criterion (#817), in whole sentences. */
export function movedNl(move: FindingMove): string {
  return move.how === "notTaken"
    ? `Gevonden bij ${move.from}. De controle daar plaatste dit gebrek bij dit criterium, en geen ronde van dit criterium heeft erover beslist. Het staat hier daarom als bevinding.`
    : `De controle plaatste dit gebrek bij ${move.to}, maar een ronde van ${move.to} gaf het terug. Het blijft daarom een bevinding bij dit criterium.`;
}

/** A defect in the main part. */
function cardLines(card: ReportCard, derived: ReportDerived, pictures: CutoutPictures): string[] {
  const text = REPORT_TEXT.card;
  const criterion = (id: string): string => `[${id}](#${criterionAnchor(id)})`;
  const picture = pictures[card.findingId];
  return [
    `<a id="${card.id}"></a>${card.findingId === card.id ? "" : `<a id="${card.findingId}"></a>`}`,
    "",
    `#### ${esc(card.titleNl)}`,
    "",
    [
      `Ernst: ${card.severity}`,
      `Eigenaar: ${card.owner}`,
      `Criterium ${criterion(card.criterion)}${card.alsoCriteria.length > 0 ? `, raakt ook ${card.alsoCriteria.map(criterion).join(", ")}` : ""}`,
      `Pagina's: ${esc(card.pagesNl)}`,
      ...(card.taskNl ? [`${REPORT_TEXT.weighing.task}: ${esc(card.taskNl)}`] : []),
      card.id,
    ].join(" · "),
    "",
    ...(picture ? [`![${esc(picture.altNl)}](${picture.file})`, ""] : []),
    `**${text.wrong}.** ${esc(card.wrongNl)}`,
    "",
    `**${text.who}.** ${esc(card.whoNl)}`,
    "",
    `**${text.fix}.** ${esc(card.fixNl)}`,
    "",
    `**${text.where}**`,
    "",
    ...bullets([...placeLines(card.places, derived.pageNames), ...(card.morePlacesNl ? [card.morePlacesNl] : [])]),
    "",
    ...(derived.history ? [`**${derived.history.ofCard[card.id]!.returned ? `${REPORT_TEXT.history.returnedTag}. ` : ""}${REPORT_TEXT.history.onCard}.** ${esc(derived.history.ofCard[card.id]!.textNl)}`, ""] : []),
    ...(card.others.length > 0 ? [`${text.also} ${card.others.map((other) => `${other.criterion}: [${esc(other.titleNl)}](#${other.id})`).join("; ")}.${card.severityFromNl ? ` ${card.severityFromNl}` : ""}`, ""] : []),
  ];
}

/** A finding in appendix A: in full, or for one that a card describes only what the card leaves out. */
function findingLines(finding: ReportFinding, derived: ReportDerived, pictures: CutoutPictures): string[] {
  const detail = derived.details[finding.id]!;
  const text = REPORT_TEXT.card;
  const picture = detail.onCard ? undefined : pictures[finding.id];
  return [
    ...(detail.onCard ? [] : [`<a id="${finding.id}"></a>`, ""]),
    `**${REPORT_TEXT.detail.finding} ${finding.id}: ${esc(finding.titleNl)}**`,
    "",
    ...bullets([...(derived.defects || detail.onCard ? [`${REPORT_TEXT.detail.onCard}: [${detail.cardId}](#${detail.cardId})`] : []), ...detail.factsNl.map(([name, value]) => `${name}: ${esc(value)}`), ...(detail.movedNl ? [detail.movedNl] : [])]),
    "",
    ...(picture ? [`![${esc(picture.altNl)}](${picture.file})`, ""] : []),
    ...(detail.wrongNl ? [`${text.wrong}: ${esc(detail.wrongNl)}`, ""] : []),
    ...(detail.whoNl.length > 0 ? [`${text.who}: ${detail.whoNl.map(esc).join(" ")}`, ""] : []),
    ...(detail.fixNl ? [`${text.fix}: ${esc(detail.fixNl)}`, ""] : []),
    ...(detail.places.length > 0 ? [`${REPORT_TEXT.detail.places}:`, "", ...bullets(placeLines(detail.places, derived.pageNames)), ""] : []),
  ];
}

/** Level, clause, version and the explanation of W3C: what is fixed about a criterion. */
const criterionFacts = (criterion: CriterionResult): string[] =>
  [`Niveau ${criterion.level}`, `EN 301 549: ${criterion.en301549}`, versionNote(criterion), `[Uitleg van dit criterium bij W3C](${criterion.understandingUrl})`].filter((fact): fact is string => fact !== null);

/** The open points for the owner stand once, under "Nog uitzoeken": appendix A points there. Those about the evaluation itself stand in the appendix. */
const openLine = (criterion: CriterionResult, short: CriterionBrief): string[] => (short.openListedNl ? [`Open: ${short.openListedNl}, zie [${REPORT_TEXT.openLink}](#${openAnchor(criterion.id)}).`, ""] : []);

/** What the table of outcomes says next to one: the defects behind a failure, that a person established it, and in one line what is still open. */
function outcomeNote(criterion: CriterionResult, derived: ReportDerived): string {
  const short = derived.briefs[criterion.id]!;
  const cards = [...new Set(criterion.findings.map((finding) => derived.details[finding.id]!.cardId))].map((id) => derived.cards.find((card) => card.id === id)!);
  return [
    ...cards.map((card) => `[${esc(card.titleNl)}](#${card.id})`),
    ...(short.personNl ? [short.personNl] : []),
    ...(short.withdrawnCountNl ? [`[${esc(short.withdrawnCountNl)}](#${appendixAnchor(criterion.id)})`] : []),
    ...(short.exemptCountNl ? [`[${esc(short.exemptCountNl)}](#${appendixAnchor(criterion.id)})`] : []),
    ...(short.openWhyNl ? [short.openListedNl ? `[${esc(short.openWhyNl)}](#${openAnchor(criterion.id)})` : esc(short.openWhyNl)] : []),
  ].join("<br>");
}

/**
 * The criterion in the appendix: what is fixed about it, how it came out, its findings, every
 * observation and the full review of the verdict. The main part has one row for it.
 */
function appendixEntry(criterion: CriterionResult, derived: ReportDerived, pictures: CutoutPictures): string[] {
  const short = derived.briefs[criterion.id]!;
  const { chain } = derived;
  const lines = [
    `<a id="${appendixAnchor(criterion.id)}"></a>`,
    "",
    `### ${criterion.id} ${esc(criterion.titleNl)}`,
    "",
    [`**Uitkomst:** ${outcomeText(shownOutcome(criterion))}`, ...criterionFacts(criterion), `[Terug naar de uitkomst](#${criterionAnchor(criterion.id)})`].join(" · "),
    "",
    esc(criterion.summaryNl),
    "",
    `Zekerheid: ${esc(short.certaintyNl)}`,
    "",
    ...(short.coverageNl ? [`${REPORT_TEXT.measured}: ${esc(short.coverageNl)}`, ""] : []),
    ...criterion.findings.flatMap((finding) => findingLines(finding, derived, pictures)),
    ...short.adjustedNl.flatMap((entry) => [`**${esc(entry.titleNl)}**`, "", ...bullets(entry.linesNl.map(esc)), ""]),
    ...(short.exemptNl.length > 0 ? [`${REPORT_TEXT.exempt}:`, "", ...bullets(short.exemptNl.map(esc)), ""] : []),
  ];
  if (criterion.observations.length > 0) {
    lines.push("**Hoe is dit vastgesteld**", "");
    criterion.observations.forEach((observation, index) => {
      const place = short.placesNl[index];
      const outcome = place ? `${REPORT_TEXT.ruling.outcome}: ${place.labelNl}${place.findingId ? `, ${REPORT_TEXT.ruling.seeFinding} [${place.findingId}](#${place.findingId})` : ""}` : null;
      lines.push(
        ...(outcome ? [`${index + 1}. ${outcome}`, `   - Onderzocht: ${esc(observation.checkedNl)}`] : [`${index + 1}. Onderzocht: ${esc(observation.checkedNl)}`]),
        `   - Hoe: ${esc(observation.howNl)}`,
        `   - Waargenomen: ${esc(observation.observedNl)}`,
        `   - Bewijs: ${observation.evidence.map(code).join(", ")}`,
      );
    });
    lines.push("");
  }
  lines.push("**Hoe zeker is dit oordeel**", "");
  lines.push(short.roundsNl, "");
  if (short.answersNl.length > 0) lines.push(`${REPORT_TEXT.answers}:`, "", ...bullets(short.answersNl.map(esc)), "");
  if (short.beforeNl.length > 0) lines.push(`${REPORT_TEXT.before}:`, "", ...bullets(short.beforeNl.map(esc)), "");
  if (criterion.challengeNl) lines.push(`${chain.challengeLabel}: ${esc(criterion.challengeNl)}`, "");
  if (criterion.droppedNl.length > 0) lines.push(`${chain.droppedLabel}:`, "", ...bullets(criterion.droppedNl.map(esc)), "");
  if (short.loopsNl.length > 0) lines.push(`${REPORT_TEXT.loops}:`, "", ...bullets(short.loopsNl.map(esc)), "");
  const basis = [criterion.rule ? `Beslisregel ${criterion.rule}` : null, criterion.procedure ? `procedure versie ${criterion.procedure.version} (${esc(criterion.procedure.class)})` : "geen procedure vastgelegd"];
  lines.push(`Grondslag: ${basis.filter(Boolean).join(", ")}.`, "");
  if (criterion.procedure?.limitsNl) lines.push(`Beperking van de procedure: ${esc(criterion.procedure.limitsNl)}`, "");
  if (short.toolboxPointsNl.length > 0) lines.push(`${REPORT_TEXT.investigate.appendix}:`, "", ...bullets(short.toolboxPointsNl.map(esc)), "");
  if (short.limitsNl.length > 0) lines.push(`${REPORT_TEXT.investigate.limits}:`, "", ...bullets(short.limitsNl.map(esc)), "");
  lines.push(...openLine(criterion, short));
  return lines;
}

/** Findings that share a component, so one fix can be planned for all of them. */
export function findingsByComponent(evaluation: Evaluation): { component: string | null; findings: ReportFinding[] }[] {
  const groups = new Map<string, { component: string; findings: ReportFinding[] }>();
  const loose: ReportFinding[] = [];
  for (const finding of allFindings(evaluation)) {
    if (!finding.component) {
      loose.push(finding);
      continue;
    }
    const key = finding.component.toLowerCase().replace(/\s+/g, " ").trim();
    const group = groups.get(key) ?? { component: finding.component.trim(), findings: [] };
    group.findings.push(finding);
    groups.set(key, group);
  }
  const named = [...groups.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, group]) => group);
  return [...named, ...(loose.length > 0 ? [{ component: null, findings: loose }] : [])];
}

/** The chapters of the report, each as the lines of its Markdown. */
export type ReportBlock = (typeof REPORT_ORDER)[number];

/**
 * The order of the report, for every form it takes. The main part is what the owner of the site
 * reads: what is wrong, for whom, where and what to do, then what is still open and how each
 * criterion came out in one line. How that was established, and every count that orders the same
 * defects another way, is in the appendices (#504).
 */
export const REPORT_ORDER = ["title", "summary", "history", "defects", "investigate", "recommendations", "measures", "criteria", "about", "appendixA", "appendixB", "appendixC", "rechecks"] as const;

/** Not what the writer of the summary reads: the counts of earlier rounds, which are not those of this one, and the appendices, which are most of the pages, and hold what changes with every version of loep, of a package or of Node. */
const NOT_SUMMARY_SOURCE: readonly ReportBlock[] = ["history", "appendixA", "appendixB", "appendixC", "rechecks"];

function reportBlocks(input: Evaluation, decisions: DecisionLayer = { decisions: [], sha256: null }, pictures: CutoutPictures = {}): Map<ReportBlock, string[]> {
  const derived = deriveReport(input, decisions);
  const { evaluation } = withCurrentSignature(input);
  const staleNote = derived.signatureStale ? ` ${REPORT_TEXT.staleSignature}` : "";
  const labels = derived.pageLabels;
  const findings = allFindings(evaluation);
  const signature = evaluation.signature;
  const { toolchain } = evaluation;
  const agentModels = derived.agentModels;
  const defects = new Map((evaluation.defects ?? []).map((defect) => [defect.id, defect]));
  const grouping = derived.defects ? { defects, derived: derived.defects, weighing: derived.weighing } : null;
  // Each chapter is written into a block of its own; `REPORT_ORDER` says in which order they stand.
  const blocks = new Map<ReportBlock, string[]>();
  let lines: string[] = [];
  const begin = (name: ReportBlock): void => {
    lines = [];
    blocks.set(name, lines);
  };
  const section = (title: string): void => void lines.push(`## ${title}`, "");
  const part = (title: string): void => void lines.push(`### ${title}`, "");
  const criterionLink = (id: string): string => `[${id} ${esc(evaluation.criteria.find((entry) => entry.id === id)!.titleNl)}](#${criterionAnchor(id)})`;

  begin("title");
  lines.push(`# ${REPORT_TEXT.title} ${esc(evaluation.site.name)}`, "");
  lines.push(
    signature
      ? `> **Afgetekend** door ${esc(signature.role)} (${esc(signature.organisation)}) op ${derived.signedDateNl}.`
      : `> **${REPORT_TEXT.concept}**${staleNote}`,
    "",
  );
  lines.push(
    ...bullets([
      `Website: ${esc(evaluation.site.name)}`,
      `URL: <${siteAddressOf(evaluation.site)}>`,
      ...alsoOnNl(evaluation),
      `Organisatie: ${evaluation.site.organisation ? esc(evaluation.site.organisation) : "niet opgegeven"}`,
      `Datum van het onderzoek: ${derived.dateNl}`,
      `Versie van de evaluatie: ${code(derived.hashShort)}`,
      esc(derived.madeWithNl),
    ]),
    "",
  );

  begin("summary");
  section(REPORT_TEXT.chapter.summary);
  // A summary written for the leadership opens the report; without one the sentence loep makes itself does.
  const measuresLink = `[${REPORT_TEXT.measures.title}](#${REPORT_TEXT.measures.title.toLowerCase().replaceAll(" ", "-")})`;
  if (derived.executive) lines.push(...derived.executive.paragraphs.flatMap((paragraph) => [esc(paragraph), ""]), ...(derived.executive.beforeDecisions ? [`${REPORT_TEXT.executiveBeforeDecisions} ${measuresLink}.`, ""] : []));
  else lines.push(derived.statusSentenceNl, "");
  lines.push(`**${derived.statusLine.headingNl}**`, "");
  if (derived.statusLine.noteNl) lines.push(derived.statusLine.noteNl, "");
  lines.push(`${derived.statusLine.unfinished ? "**Het onderzoek is onvolledig.** " : ""}${derived.statusLine.openNl}`, "");
  if (derived.forB) {
    lines.push(`**${derived.forB.headingNl}**`, "", `Waarop de uitkomsten rusten: ${derived.forB.basisNl}`, "");
    if (derived.forB.doneNl) lines.push(`${derived.forB.doneNl}${derived.forB.decided ? ` ${REPORT_TEXT.forB.chapter} ${measuresLink}.` : ""}`, "");
    else lines.push(...bullets(derived.forB.openNl.map((row) => `${row.criterion}: ${esc(row.closesNl)}`)), "");
  }
  const weighing = grouping ? derived.weighing : null;
  if (weighing) {
    const linkTo = (id: string): string => `[${esc(defects.get(id)!.titleNl)}](#${id})`;
    lines.push(`### ${REPORT_TEXT.weighing.stopped}`, "", weighing.headlineNl, "", weighing.introNl, "");
    for (const task of weighing.stopped) {
      lines.push(`**${esc(task.taskNl)}**`, "");
      for (const cause of task.causes) {
        // One defect closes the paragraph as a sentence; more of them stand under it as a list, each with its own reason when they differ.
        const links = cause.defects.map((defect) => `[${esc(defect.titleNl)}](#${defect.id})`);
        const [one, more] = cause.together ? [REPORT_TEXT.weighing.togetherOne, REPORT_TEXT.weighing.togetherMore] : [REPORT_TEXT.weighing.becauseOne, REPORT_TEXT.weighing.becauseMore];
        lines.push(`${cause.whoNl} ${esc(cause.whyNl)} ${links.length === 1 ? `${one} ${links[0]}.` : more}`.replace(/\s+/g, " "), "");
        if (links.length > 1) lines.push(...cause.defects.map((defect, index) => `- ${links[index]}${defect.whyNl ? `. ${esc(defect.whyNl)}` : ""}`), "");
      }
    }
    if (weighing.notStoppedNl) lines.push(esc(weighing.notStoppedNl), "");
  }
  lines.push(derived.cardsNl, "");

  begin("history");
  if (derived.history) {
    const text = REPORT_TEXT.history;
    const { rows, cautionsNl, countsNl, returned, gone } = derived.history;
    section(REPORT_TEXT.chapter.history);
    lines.push(text.intro, "");
    lines.push(...table([...text.head], rows.map((row) => [row.dateNl, esc(row.madeWithNl), row.pagesNl, String(row.failed), String(row.passed), String(row.inapplicable), String(row.open), row.defects === null ? text.notCounted : String(row.defects)])), "");
    if (cautionsNl.length > 0) lines.push(`**${text.caution}**`, "", ...bullets(cautionsNl.map(esc)), "");
    lines.push(countsNl, "");
    if (returned.length > 0) {
      part(text.returned);
      lines.push(...bullets(returned.map((entry) => `[${esc(entry.titleNl)}](#${entry.cardId}). ${entry.textNl}`)), "");
    }
    if (gone.length > 0) {
      part(text.gone);
      lines.push(text.goneIntro, "", ...bullets(gone.map((entry) => `${criterionLink(entry.criterion)}: ${esc(entry.titleNl)}. ${esc(entry.textNl)}`)), "");
    }
  }

  begin("defects");
  section(grouping ? REPORT_TEXT.chapter.defects : REPORT_TEXT.chapter.findings);
  if (derived.todo.person.length > 0) {
    part(REPORT_TEXT.personFailed);
    lines.push(REPORT_TEXT.personFailedIntro, "", ...bullets(derived.todo.person.map((item) => `${criterionLink(item.criterion)}: ${esc(item.textNl)}`)), "");
  }
  if (derived.cards.length === 0) lines.push(REPORT_TEXT.noDefects, "");
  else {
    if (grouping) lines.push(REPORT_TEXT.defectIntro, "");
    if (grouping?.derived.notWeighedNl) lines.push(grouping.derived.notWeighedNl, "");
    lines.push(...table([grouping ? "Gebrek" : "Bevinding", "Ernst", "Eigenaar", "Criterium", "Pagina's"], derived.cards.map((card) => [`[${esc(card.titleNl)}](#${card.id})`, card.severity, card.owner, [card.criterion, ...card.alsoCriteria].join(", "), esc(card.pagesNl)])), "");
    lines.push(REPORT_TEXT.adviceNote, "");
    derived.cards.forEach((card, index) => {
      if (card.severity !== derived.cards[index - 1]?.severity) part(derived.severityHeadingNl[card.severity]!);
      lines.push(...cardLines(card, derived, pictures));
    });
    if (derived.disputed.length > 0) {
      part(REPORT_TEXT.disputed);
      lines.push(REPORT_TEXT.disputedIntro, "", ...bullets(derived.disputed.map((item) => `${criterionLink(item.criterion)}: [${esc(item.titleNl)}](#${item.cardId}). ${item.readings.map((reading) => `[${reading.nameNl}](${reading.url}), ${reading.statusNl}`).join("; ")}`)), "");
    }
  }

  begin("investigate");
  section(REPORT_TEXT.chapter.investigate);
  const open = derived.todo.investigate;
  const groups: [string, string, OpenGroup[]][] = [
    [REPORT_TEXT.investigate.owner, REPORT_TEXT.investigate.ownerIntro, open.owner],
    [REPORT_TEXT.investigate.toCheck, REPORT_TEXT.investigate.toCheckIntro, open.toCheck],
    ...(open.notSent ? [[open.notSent.headingNl ?? REPORT_TEXT.investigate.notSent, open.notSent.introNl ?? REPORT_TEXT.investigate.notSentIntro, open.notSent.items] as [string, string, OpenGroup[]]] : []),
    [REPORT_TEXT.investigate.unreachable, REPORT_TEXT.investigate.unreachableIntro, open.unreachable],
    [REPORT_TEXT.investigate.unsorted, REPORT_TEXT.investigate.unsortedIntro, open.unsorted],
  ];
  if (groups.every(([, , items]) => items.length === 0) && open.toolboxNl === null) lines.push("Er zijn geen open punten.", "");
  for (const [title, intro, items] of groups) {
    if (items.length === 0) continue;
    part(title);
    lines.push(intro, "");
    for (const item of items) lines.push(`- ${item.anchor ? `<a id="${openAnchor(item.criterion)}"></a>` : ""}${criterionLink(item.criterion)} (${item.outcomeNl})`, ...item.pointsNl.map((text) => `  - ${esc(text)}`));
    lines.push("");
  }
  if (open.toolboxNl) lines.push(open.toolboxNl, "");

  begin("recommendations");
  if (derived.recommendations.length > 0) {
    section(REPORT_TEXT.recommendations);
    lines.push(REPORT_TEXT.recommendationsIntro, "");
    for (const item of derived.recommendations) {
      lines.push(`- <a id="${item.id}"></a>**${esc(item.titleNl)}** (${item.id})`);
      lines.push(`  - Bij ${criterionLink(item.criterion)}, aanbeveling ${item.rule} van de procedure.`);
      lines.push(`  - Gezien: ${esc(item.observedNl)}`);
      lines.push(`  - Aanbeveling: ${esc(item.recommendationNl)}`);
      lines.push(`  - Waar: ${item.placesNl.map(esc).join("; ")}`);
    }
    lines.push("");
  }

  begin("criteria");
  section(REPORT_TEXT.chapter.criteria);
  lines.push(...scoreTable(derived), "", derived.scoreNoteNl, "");
  lines.push(
    ...table(
      ["Criterium", "Niveau", "Uitkomst", "Toelichting"],
      evaluation.criteria.map((criterion) => [`<a id="${criterionAnchor(criterion.id)}"></a>[${criterion.id} ${esc(criterion.titleNl)}](#${appendixAnchor(criterion.id)})`, criterion.level, outcomeText(shownOutcome(criterion)), outcomeNote(criterion, derived)]),
    ),
    "",
  );

  begin("about");
  section(REPORT_TEXT.chapter.about);
  lines.push(...derived.aboutNl.flatMap((paragraph) => [esc(paragraph), ""]));

  begin("measures");
  if (derived.measures) {
    section(REPORT_TEXT.measures.title);
    lines.push(REPORT_TEXT.measures.intro, "", derived.measures.countsNl, "");
    for (const row of derived.measures.rows) {
      lines.push(`- **${esc(row.titleNl)}** ([${row.defectId}](#${row.defectId})), ${row.severity}, ${row.criteriaNl}: **${row.decisionNl}**`);
      if (row.remeasured.length > 0) lines.push(`  - ${REPORT_TEXT.measures.remeasured.lead}: ${row.remeasured.map((entry) => `[${entry.findingId}](#${entry.anchor})`).join(", ")}. ${REPORT_TEXT.measures.remeasured.clause}`);
      lines.push(...row.linesNl.map((line) => `  - ${esc(line)}`));
    }
    lines.push("", derived.measures.layerNl, "");
  }

  begin("appendixA");
  section(REPORT_TEXT.chapter.appendixA);
  lines.push(REPORT_TEXT.appendixIntro, "");
  for (const criterion of evaluation.criteria) lines.push(...appendixEntry(criterion, derived, pictures));

  begin("appendixB");
  section(REPORT_TEXT.chapter.appendixB);
  if (evaluation.site.descriptionNl) {
    part("Over deze website");
    lines.push(...evaluation.site.descriptionNl.split(/\n\s*\n/).flatMap((paragraph) => [esc(paragraph), ""]));
  }

  part("Onderzoeksgegevens");
  lines.push(
    ...bullets([
      `Site: ${esc(evaluation.site.name)}`,
      `URL: <${siteAddressOf(evaluation.site)}>`,
      ...alsoOnNl(evaluation),
      `Organisatie: ${evaluation.site.organisation ? esc(evaluation.site.organisation) : "niet opgegeven"}`,
      `Datum: ${derived.dateNl}`,
      `Norm: ${[...evaluation.standards.wcag, evaluation.standards.en301549].map(esc).join("; ")}`,
      `Methode: [${esc(evaluation.method.name)} ${esc(evaluation.method.version)}](${evaluation.method.url})`,
      `Type onderzoek: ${esc(methodTypeNl(evaluation))}`,
      `${REPORT_TEXT.madeWith}: ${esc(derived.instrumentNl)}`,
      `Uitgevoerd door: ${REPORT_TEXT.performedBy.toLowerCase()}`,
      ...(derived.followsUpNl ? [`${REPORT_TEXT.followsUp}: ${derived.followsUpNl}`] : []),
      ...(derived.chain.writesNl ? [`Versturen van formulieren: ${esc(derived.chain.writesNl)}`] : []),
      ...(derived.chain.readsNl ? [`Leesverzoeken: ${esc(derived.chain.readsNl)}`] : []),
      // The function, not the name: the name of who signed stays in signed/signature.json.
      signature ? `Afgetekend door: ${esc(signature.role)}, ${esc(signature.organisation)}, op ${derived.signedDateNl}${derived.signatureRecordedNl ? `, ${derived.signatureRecordedNl}` : ""}` : `Afgetekend door: ${REPORT_TEXT.notSigned.toLowerCase()}${staleNote ? `.${staleNote}` : ""}`,
    ]),
    "",
  );
  if (signature) lines.push(`Verklaring bij de ondertekening: ${esc(signature.statementNl)}`, "", `Getekend voor evaluatie ${code(signature.evaluationSha256.slice(0, 12))}, verzegeld als ${code(signature.sealSha256.slice(0, 12))}.`, "");
  if (evaluation.method.deviationsNl.length > 0) lines.push("Afwijkingen van de methode:", "", ...bullets(evaluation.method.deviationsNl.map(esc)), "");

  part(REPORT_TEXT.statusMeaning);
  lines.push(...derived.meaningNl.flatMap((paragraph) => [paragraph, ""]));

  if (open.notSent) {
    part(REPORT_TEXT.investigate.howToSend);
    lines.push(`${open.notSent.declarationNl} ${code(open.notSent.flags)}`, "", esc(open.notSent.originNl), "");
  }

  part("Scope");
  lines.push("Binnen de scope:", "", ...bullets(evaluation.scope.includedNl.map(esc)), "");
  lines.push("Buiten de scope:", "", ...(evaluation.scope.excludedNl.length > 0 ? bullets(evaluation.scope.excludedNl.map(esc)) : ["Niets uitgesloten."]), "");
  if (derived.scopeFramesNl.length > 0) lines.push(`${REPORT_TEXT.scopeFrames}:`, "", ...bullets(derived.scopeFramesNl.map(esc)), "");

  part("Basisniveau van ondersteuning");
  lines.push("Browsers:", "", ...bullets(evaluation.baseline.browsers.map((browser) => `${esc(browser.name)} ${browser.version ? esc(browser.version) : "(versie onbekend)"}, motor ${esc(browser.engine)}`)), "");
  if (evaluation.baseline.assistiveTechnology.length === 0) lines.push("Hulpsoftware: geen.", "");
  else lines.push("Hulpsoftware:", "", ...bullets(evaluation.baseline.assistiveTechnology.map((tool) => `${esc(tool.name)} ${esc(tool.version)}`)), "");
  const baselineNote = evaluation.baseline.noteNl || (evaluation.baseline.assistiveTechnology.length === 0 ? REPORT_TEXT.noAssistiveTechnology : "");
  if (baselineNote) lines.push(esc(baselineNote), "");
  lines.push(`Technologieën waarop de site steunt: ${evaluation.technologies.map(esc).join(", ")}.`, "");

  part("Steekproef");
  lines.push(esc(evaluation.sample.note), "");
  lines.push(
    ...bullets([
      `Werkwijze: ${REPORT_TEXT.sampleMethod[evaluation.sample.method].toLowerCase()}`,
      `Unieke pagina's in de inventaris: ${evaluation.sample.populationSize}`,
      `Onderzochte pagina's: ${derived.examinedPagesNl}`,
      `Seed voor de willekeurige keuze: ${code(evaluation.sample.seed)}`,
    ]),
    "",
  );
  evaluation.sample.items.forEach((item, index) => {
    lines.push(`- **${labels[index]}** ${esc(item.title || "(geen titel)")}, <${item.url}>. Soort: ${REPORT_TEXT.sampleKind[item.kind].toLowerCase()}. Reden: ${esc(item.reason)}.`);
    if (item.aliases.length > 0) lines.push(`  - Dezelfde inhoud staat ook op: ${item.aliases.map((alias) => `<${alias}>`).join(", ")}`);
    const states = evaluation.measuredStates?.[labels[index]!] ?? [];
    const unmeasured = derived.unmeasuredNl[labels[index]!];
    if (unmeasured) lines.push(`  - ${esc(unmeasured)}`);
    if (states.length > 0) lines.push(`  - ${REPORT_TEXT.measuredStates}: ${states.map(esc).join(", ")}`);
  });
  lines.push("");
  if (evaluation.sample.pageTypes) {
    lines.push("#### Paginatypen", "", REPORT_TEXT.samplePageTypes, "");
    for (const type of evaluation.sample.pageTypes) lines.push(`- **${esc(type.id)}**${type.descriptionNl ? ` (${esc(type.descriptionNl)})` : ""}: ${type.pages} ${type.pages === 1 ? "pagina" : "pagina's"}, ${type.examined} bekeken: ${esc(type.reasonNl)}.`);
    lines.push("");
  }
  if (derived.documents) {
    lines.push("#### Documenten", "", ...bullets(derived.documents.factsNl.map(([name, value]) => `${name}: ${value}`)), "");
    for (const row of derived.documents.rows) lines.push(`- **${row.label}** ${esc(row.title)}, <${row.url}>. Soort: ${row.kindNl}. ${esc(row.statusNl)}. Reden: ${esc(row.reasonNl)}.`);
    lines.push("");
  }

  part("Gereedschap");
  lines.push(
    ...bullets([
      `Toolbox: loep, versie ${esc(toolchain.toolbox.version)}, commit ${derived.toolboxCommit ? code(derived.toolboxCommit.slice(0, 12)) : REPORT_TEXT.commitUnknown}`,
      ...(derived.sweepNl ? [`Toolbox van de veegronde: ${esc(derived.sweepNl)}`] : []),
      `Lockfile: ${shortHash(toolchain.toolbox.lockfileSha256)}`,
      `Runtime: Node ${esc(toolchain.runtime.node)} op ${esc(toolchain.runtime.platform)} ${esc(toolchain.runtime.osRelease)} (${esc(toolchain.runtime.arch)})`,
      `Pakketten: ${Object.keys(toolchain.packages).sort().map((name) => `${code(name)} ${esc(toolchain.packages[name]!)}`).join(", ")}`,
      `${derived.browsersNl.length > 1 ? "Browsers" : "Browser"}: ${derived.browsersNl.map(esc).join("; ")}`,
      `Weergave: venster ${toolchain.rendering.viewport.width} × ${toolchain.rendering.viewport.height}, schaalfactor ${toolchain.rendering.deviceScaleFactor}, taal ${toolchain.rendering.locale}, tijdzone ${toolchain.rendering.timezoneId}, voorkeur voor minder beweging: ${toolchain.rendering.reducedMotion === "reduce" ? "aan" : "uit"}`,
      `Wachttijden: ${toolchain.rendering.navigationTimeoutMs / 1000} seconden voor het laden van een pagina, ${toolchain.rendering.settleTimeoutMs / 1000} seconden voor het tot rust komen`,
      `${REPORT_TEXT.model}: ${esc(evaluation.judgment.model)} (${agentModels ? REPORT_TEXT.modelNoteOperator : REPORT_TEXT.modelNote})`,
      ...(agentModels ? [`${REPORT_TEXT.agentModels}: ${agentModels.perRoleNl.map(esc).join("; ")}. ${REPORT_TEXT.agentModelsNote}${agentModels.differsNl ? ` ${esc(agentModels.differsNl)}` : ""}`] : []),
      ...(derived.executive || derived.executiveAbsentNl ? [`${REPORT_TEXT.executiveLabel}: ${esc(derived.executive?.noteNl ?? derived.executiveAbsentNl!)}`] : []),
      `Rondes: ${evaluation.judgment.rounds.map(esc).join(", ")}`,
      ...(derived.extensionsNl ? [`${REPORT_TEXT.extensions}: ${esc(derived.extensionsNl)}. ${REPORT_TEXT.extensionsNote}`] : []),
      `Opdrachtsjablonen: ${Object.keys(evaluation.judgment.promptTemplates).sort().map((name) => `${esc(name)} ${shortHash(evaluation.judgment.promptTemplates[name])}`).join(", ")}`,
    ]),
    "",
    ...(evaluation.instruments?.length
      ? [
          "**Meetmethoden van de agents**",
          "",
          REPORT_TEXT.instrumentsIntro,
          "",
          "| Hulpmiddel | Versie | Gebruikt voor | Metingen |",
          "|---|---|---|---|",
          ...evaluation.instruments.map((tool, index) => `| ${code(tool.implementation)} | ${esc(derived.instrumentVersions[index]!)} | ${esc(tool.usedForNl.join(", "))} | ${tool.measurements} |`),
          "",
        ]
      : []),
  );
  if (derived.toolboxChanged) lines.push(`> ${REPORT_TEXT.dirty}`, "");
  lines.push(derived.chain.enginesNl, "");

  part("Betrouwbaarheid en beperkingen");
  lines.push(`#### ${REPORT_TEXT.versionAccuracy}`, "", esc(derived.versionAccuracyNl), "");
  if (derived.chain.stepsNl.length > 0) lines.push("#### Werkwijze", "", ...derived.chain.stepsNl.map((step, index) => `${index + 1}. **${step.nameNl}.** ${esc(step.textNl)}`), "");
  lines.push(derived.disagreementNl, "");
  const gate = evaluation.chain?.gate;
  if (gate && gate.acceptedNl.length + gate.limitationsNl.length > 0) lines.push("Wat de bewijspoort heeft vastgesteld:", "", ...bullets([...gate.acceptedNl, ...gate.limitationsNl].map(esc)), "");
  if (grouping) lines.push(grouping.derived.mergeNl, "", grouping.derived.severityNl, "");
  if (weighing) lines.push(weighing.limitsNl, "");
  if (derived.generalLimitationsNl.length > 0) lines.push("Beperkingen van dit onderzoek:", "", ...bullets(derived.generalLimitationsNl.map(esc)), "");
  if (derived.procedureLimitations > 0) lines.push(`Bij ${criteriaCount(derived.procedureLimitations)} heeft de procedure een eigen beperking. ${REPORT_TEXT.procedureLimits}`, "");

  if (derived.keyCheck) {
      part(derived.keyCheck.titleNl);
    lines.push("Deze site is een testsite van loep: de gebreken erin zijn met opzet aangebracht, en de sleutel noemt ze. Zo staat deze uitkomst ernaast.", "");
    lines.push(...derived.keyCheck.linesNl.map(esc), "");
    lines.push(`De sleutel staat in ${code(derived.keyCheck.referenceNl)}.`, "");
  }

  part("Herleidbaarheid");
  lines.push(REPORT_TEXT.traceIntro, "");
  // The verdict of a finishing round gets a column only in an evaluation that had such a round.
  const withFinish = evaluation.criteria.some((criterion) => criterion.rounds.finish !== undefined);
  lines.push(...bullets([`Hash van de evaluatie: ${code(derived.hash)}`, `Commit van de toolbox: ${derived.toolboxCommit ? `${code(derived.toolboxCommit)}${derived.toolboxChanged ? " (met niet vastgelegde wijzigingen)" : ""}` : REPORT_TEXT.commitUnknown}`, `Hash van de lockfile: ${code(toolchain.toolbox.lockfileSha256)}`, ...derived.speechModels.map((model) => `Hash van het spraakmodel ${esc(model.name)}: ${code(model.sha256)}`)]), "");
  lines.push(
    ...table(
      // One judge and a verifier: the two verdicts that exist.
      ["Criterium", "Procedure", "Dossier", REPORT_TEXT.trace.judge, REPORT_TEXT.trace.final, ...(withFinish ? [REPORT_TEXT.trace.finish] : [])],
      evaluation.criteria.map((criterion) => [
        criterion.id,
        criterion.procedure ? `v${criterion.procedure.version} ${shortHash(criterion.procedure.sha256)}` : "geen",
        shortHash(criterion.provenance.dossierSha256),
        shortHash(criterion.provenance.verdictSha256.a),
        shortHash(criterion.provenance.verdictSha256.final),
        ...(withFinish ? [criterion.rounds.finish !== undefined ? shortHash(criterion.provenance.verdictSha256.finish) : ""] : []),
      ]),
    ),
    "",
  );

  begin("appendixC");
  section(REPORT_TEXT.chapter.appendixC);
  if (weighing) {
    lines.push(`### ${REPORT_TEXT.weighing.perTask}`, "", weighing.tasksIntroNl, "", ...table([...REPORT_TEXT.weighing.taskColumns], weighing.tasks.map((row) => [esc(row.taskNl), ...row.counts.map(String)]), [1, 2, 3]), "");
    lines.push(`### ${REPORT_TEXT.weighing.perGroup}`, "", REPORT_TEXT.weighing.perGroupIntro, "", ...bullets(REPORT_TEXT.weighing.consequences.map((meaning, index) => `${REPORT_TEXT.weighing.columns[index + 1]}: ${meaning}`)), "", REPORT_TEXT.weighing.perGroupNote, "");
    lines.push(...table([...REPORT_TEXT.weighing.columns], weighing.groups.map((row) => [row.groupNl, String(row.cannot), String(row.detour), String(row.effort), row.open === null ? "" : String(row.open)]), [1, 2, 3, 4]), "");
  }
  if (derived.todo.vendor && derived.todo.vendor.elements.length > 0) {
    lines.push(`### Raakt een component van ${esc(derived.todo.vendor.nameNl)}`, "", REPORT_TEXT.vendorIntro, "");
    lines.push(...bullets(derived.todo.vendor.elements.map((element) => `${code(element.tag)}: ${element.findingIds.map((id) => `[${id}](#${id})`).join(", ")}`)), "");
  }

  part("Bevindingen per onderdeel");
  if (findings.length === 0) lines.push("Er zijn geen bevindingen.", "");
  else {
    lines.push(REPORT_TEXT.componentIntro, "");
    lines.push(...table(["Onderdeel", "Bevindingen"], findingsByComponent(evaluation).map((group) => [group.component ? esc(group.component) : "Zonder onderdeel", group.findings.map(findingLink).join(", ")])), "");
  }

  part(grouping ? "Gebreken per pagina" : "Bevindingen per pagina");
  if (findings.length === 0) lines.push("Er zijn geen bevindingen.", "");
  else {
    lines.push(grouping ? REPORT_TEXT.defectPageIntro : REPORT_TEXT.pageIntro, "");
    const none = grouping ? "Geen gebrek met een plek op deze pagina." : "Geen bevinding met een plek op deze pagina.";
    const rows = evaluation.sample.items.map((item, index) => {
      const label = labels[index]!;
      const here = grouping
        ? grouping.derived.byPage[label]!.map((id) => defects.get(id)!).map((defect) => `[${esc(defect.titleNl)}](#${defect.id})`)
        : findings.filter((finding) => finding.locations.some((location) => location.page === label)).map((finding) => `[${esc(finding.titleNl)}](#${finding.id})`);
      return [`${label} ${esc(item.title || "(geen titel)")}`, here.length > 0 ? here.join("<br>") : none];
    });
    // A document of the sample is a place a finding can point at, like a page.
    for (const row of derived.documents?.rows ?? []) rows.push([`${row.label} ${esc(row.title)}`, row.here.length > 0 ? row.here.map((entry) => `[${esc(entry.titleNl)}](#${entry.id})`).join("<br>") : row.exemptNl ? row.exemptNl : row.statusNl.startsWith("Ingelezen") ? (grouping ? "Geen gebrek met een plek in dit document." : "Geen bevinding met een plek in dit document.") : esc(row.statusNl)]);
    lines.push(...table(["Pagina", grouping ? "Gebreken" : "Bevindingen"], rows), "");
  }

  begin("rechecks");
  if (derived.rechecks) {
    section(REPORT_TEXT.rechecks.title);
    lines.push(REPORT_TEXT.rechecks.intro, "", ...rechecksMarkdownLines(derived.rechecks, true), "");
  }

  return blocks;
}

const joined = (lines: string[]): string => `${lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd()}\n`;

/** The report as Markdown, its chapters in the order of `REPORT_ORDER`. */
export function renderMarkdown(input: Evaluation, decisions: DecisionLayer = { decisions: [], sha256: null }, pictures: CutoutPictures = {}): string {
  const blocks = reportBlocks(input, decisions, pictures);
  return joined(REPORT_ORDER.flatMap((name) => blocks.get(name) ?? []));
}

/**
 * What whoever writes the summary for the leadership reads: the whole report as a reader has it,
 * without the summary itself and without the appendices. The
 * lines that name the day and the version of the evaluation and of loep are left out: they change
 * when the same evaluation is made again, and the summary would then count as written for another report.
 */
export function summarySourceText(input: Evaluation): string {
  // Without the summary itself, and without a signature: the text is the same before and after signing.
  const { executiveSummary: _summary, ...evaluation } = input;
  const blocks = reportBlocks({ ...evaluation, signature: null } as Evaluation);
  const lines = REPORT_ORDER.filter((name) => !NOT_SUMMARY_SOURCE.includes(name)).flatMap((name) => blocks.get(name) ?? []).filter((line) => !/^- (?:Versie van de evaluatie|Gemaakt met|Datum van het onderzoek|Datum)\b/.test(line));
  return joined(lines);
}
