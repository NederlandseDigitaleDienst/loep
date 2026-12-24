import { EXEMPTION_DATE_NL, KIND_NAME_NL, kindsNl, notReadByLimitNl } from "./documents.ts";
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
import { CONSEQUENCE_CLAUSE_NL, CONSEQUENCES, TASK_ALL, type Consequence } from "./weighing.ts";
import { LEGAL_VERSION } from "./statement.ts";
import { DECISION_LABEL_NL, decisionLabelNl, measureDate, NO_DATED_MEASURE_NL, NOT_REMEASURED_NL, remeasuredNl, type Decision, type DecisionKind, type DecisionLayer } from "./decisions.ts";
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
/** The summary also shows the second step of severity that occurs, as long as the list then stays this short. */
const TOP_WITH_SECOND_STEP = 10;
const OWNER_ORDER = ["techniek", "content", "design", "leverancier"];
/** The owners in the order of the work list: the fixed ones first, then any other, such as the components of a vendor, as a list of its own. */
const ownersOf = (items: { owner: string }[]): string[] => [...OWNER_ORDER, ...[...new Set(items.map((item) => item.owner))].filter((owner) => !OWNER_ORDER.includes(owner)).sort()];
/** In the main part a list shows this many items of this length; the appendix has everything. */

/** Fixed sentences that appear in both renderings. */
type ScopeFrame = NonNullable<Evaluation["scope"]["frames"]>[number];

/** One embedded frame under the scope: what it is, whether it counts, why, and who decided when that was a person. */
export const scopeFrameNl = (frame: ScopeFrame): string =>
  `${frame.descriptionNl} (${frame.address}): ${frame.kindNl}. ${frame.standingNl}.${frame.reasonNl ? ` Reden: ${frame.reasonNl.replace(/\.$/, "")}.` : ""}${frame.decidedBy ? ` Bepaald door: ${frame.decidedBy}.` : ""}`;

export const REPORT_TEXT = {
  scopeFrames: "Ingesloten vensters, per venster wat het is en of het meetelt",
  title: "Toegankelijkheidsonderzoek",
  defectsOverview: "Overzicht van de gebreken",
  /** In the chapter about the tools, next to the models of the agents: who wrote the summary for the leadership and what holds it to the report. `{model}` is the model the writer gave. */
  executiveLabel: "Samenvatting bovenaan het rapport",
  executiveNote: "Geschreven door een taalmodel{model}, uit de tekst van dit rapport zonder de bijlagen. Een script heeft de tekst aan het rapport gehouden: de status, de norm, elk getal en de gebreken waarop ze rust komen uit het onderzoek. Of een zin iets zegt wat het rapport niet zegt, kan het script niet zien. Daarom heeft een tweede taalmodel{reader} elke zin naast het rapport gelegd en aangewezen waar die staat. Ook dat model kan zich vergissen; wie het rapport tekent, leest de samenvatting mee.",
  concept: "Concept, niet afgetekend",
  staleSignature: "De handtekening hoort bij een eerdere versie van dit onderzoek.",
  scoreNote: "\"Niet van toepassing\" telt niet mee als \"Voldoet\". \"Kan niet bepalen\" en \"Niet beoordeeld\" zijn open: daar is nog geen oordeel.",
  scoreNoteNothingFound: "\"Geen afwijking gevonden, niet volledig gemeten\" is ook open en telt niet mee als \"Voldoet\": er is niets fout gevonden, maar niet alles is gemeten. Wat er wel is gemeten, staat bij het criterium.",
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
  overviewIntro: "Elke regel verwijst naar het deel waar de uitkomst wordt onderbouwd.",
  componentIntro: "Bevindingen in hetzelfde onderdeel zijn vaak met één aanpassing op te lossen. Daarom staan ze hier bij elkaar, elk met het nummer dat naar de bevinding verwijst.",
  quietTitle: "Zonder bevinding en zonder open punt",
  quietIntro: "Deze criteria zijn niet van toepassing, of er is aan voldaan zonder bevinding en zonder open punt. Ze hebben daarom geen eigen blok. De waarnemingen en de toetsing staan in bijlage A.",
  openLink: "Nog uitzoeken",
  pageIntro: "Een bevinding staat hier bij elke pagina waar een plek is aangewezen. Het probleem kan op meer pagina's spelen; dat staat bij de bevinding zelf.",
  todoIntro: "Dit is de werklijst die uit het onderzoek volgt. Eerst wat aantoonbaar mis is, daarna wat nog niet is vast te stellen.",
  fixIntro: "De bevindingen bij de criteria die niet zijn gehaald, per eigenaar en met de zwaarste eerst.",
  defectIntro:
    "De gebreken, per eigenaar en met de zwaarste eerst. Een gebrek is één plek die hersteld moet worden. Het onderzoek oordeelt per criterium, dus één gebrek kan onder meerdere criteria een bevinding opleveren. Het gebrek staat hier bij het criterium dat over de oorzaak gaat; \"raakt ook\" noemt de andere criteria.",
  adviceNote:
    "Over de oplossingen: een stuk HTML in een oplossing toont de gewenste uitvoer in de browser, niet per se de wijziging in de bron (Markdown, een sjabloon of een component). Meet na een wijziging aan ruimte, breedte of afbreken opnieuw op 320 pixels breed en op een tussenbreedte, zoals 500 en 640 pixels: een oplossing voor één breedte kan op een andere iets breken.",
  defect: { label: "Gebrek", main: "Hoofdcriterium", also: "Raakt ook", check: "Controle" },
  weighing: {
    stopped: "Wie loopt vast",
    becauseOne: "Dat komt door het gebrek",
    becauseMore: "Dat komt door deze gebreken:",
    togetherOne: "Dat komt door de bevindingen samen van het gebrek",
    togetherMore: "Geen van deze gebreken houdt hen alleen tegen:",
    beside: "Wat een groep niet kan, buiten de kerntaken",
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
  defectPageIntro: "Een gebrek staat hier bij elke pagina waar een van zijn bevindingen een plek aanwijst. Het kan op meer pagina's spelen; dat staat in de werklijst.",
  unfinished: "Zolang er een criterium open is, is status A of B niet mogelijk. Wat dit onderzoek niet heeft vastgesteld, sluit een nieuwe meting of een persoon die het vaststelt.",
  ownerOpen: "Daar kan geen instrument verder mee: een persoon legt het antwoord vast, en daarna telt het mee in de uitkomst.",
  ownerOpenNotSent: "Daar is geen persoon voor nodig: een instrument meet het in een nieuw onderzoek dat mag versturen, zie \"Nog uitzoeken\".",
  ownerOpenBudget: "Daar is geen oordeel van een persoon voor nodig: dit onderzoek mocht versturen, maar het budget voor versturen was op. Gaat het budget omhoog, dan meet een nieuwe afmaakronde ze in dit onderzoek, zie \"Nog uitzoeken\".",
  ownerOpenMixedBudget: "Die meet een nieuwe afmaakronde in dit onderzoek zodra het budget voor versturen omhoog gaat, zie \"Nog uitzoeken\". Bij de andere kan geen instrument verder: een persoon legt het antwoord vast, en daarna telt het mee in de uitkomst.",
  ownerOpenSendingBoth: "Daar is geen oordeel van een persoon voor nodig. Waar het budget op was, meet een nieuwe afmaakronde ze zodra het budget omhoog gaat; de andere meet een instrument in een nieuw onderzoek dat mag versturen. Zie \"Nog uitzoeken\".",
  ownerOpenMixed: "Die meet een instrument in een nieuw onderzoek dat mag versturen, zie \"Nog uitzoeken\". Bij de andere kan geen instrument verder: een persoon legt het antwoord vast, en daarna telt het mee in de uitkomst.",
  personFailed: "Door een persoon vastgesteld",
  personFailedIntro: "Bij deze criteria heeft een persoon vastgesteld dat de site niet voldoet. Er staat geen bevinding van een instrument achter: wat er mis is, staat in het antwoord van die persoon.",
  answers: "Vastgesteld door een persoon, niet door een instrument",
  before: "Het oordeel dat hiervoor stond",
  exempt: "Telt niet mee: op een document van voor 23 september 2018, dat de wet uitzondert zolang het niet nodig is voor een lopend proces",
  loops: "Door twee criteria bekeken, hoort bij geen van beide",
  establishedBy: "Vastgesteld door",
  versionAccuracy: "Nauwkeurigheid van deze versie",
  recommendations: "Aanbevelingen",
  recommendationsIntro: "Wat hier staat, is geen eis van WCAG en telt niet mee voor de uitkomst of de status. Het zijn patronen die de procedure van een criterium aanraadt, en alleen waar de procedure een regel voor een aanbeveling heeft. Een gebrek staat nooit hier: wat de norm fout noemt, staat onder Oplossen.",
  investigateIntro: "Wat het onderzoek open laat, staat hier in delen. Het eerste deel is werk voor de eigenaar van de site. Het laatste deel gaat over grenzen van dit onderzoek: daar hoeft de eigenaar niets mee te doen.",
  investigate: {
    owner: "Dit moet een mens nagaan",
    ownerIntro: "Wat geen instrument kan vaststellen, of wat een keuze vraagt. Achter elk criterium staat de uitkomst die het nu heeft.",
    toCheck: "Ook nakijken bij een criterium dat niet voldoet",
    toCheckIntro:
      "De beoordelaar van een ander criterium zag op deze plekken iets dat bij het criterium hoort. Daarna heeft niemand het beoordeeld, omdat het criterium al niet voldeed en de uitkomst er niet door verandert. Kijk deze plekken na bij het herstel van het criterium, want er kan een gebrek zitten dat nog niet in de werklijst staat.",
    notSent: "Pas te meten als het onderzoek mag versturen",
    notSentBudget: "Pas te meten met een hoger budget voor versturen",
    notSentBudgetIntro:
      "Wat pas verschijnt nadat een bericht of formulier is verstuurd, is hier niet gemeten: dit onderzoek mocht versturen, maar het budget voor versturen was op. Dat budget beschermt wie de berichten ontvangt. Het kan in dit onderzoek omhoog, en een instrument meet het daarna. Achter elk criterium staat de uitkomst die het nu heeft.",
    notSentIntro:
      "Wat pas verschijnt nadat een bericht of formulier is verstuurd, zoals het antwoord van een chat, is hier niet gemeten: dit onderzoek mocht daar niets versturen. Een persoon is er niet voor nodig. Een instrument meet het zodra versturen mag, en dat is een keuze van de eigenaar van de site. Achter elk criterium staat de uitkomst die het nu heeft.",
    unreachable: "Niet bereikbaar tijdens het onderzoek",
    unreachableIntro:
      "Een deel van de site, een pagina of een ingesloten venster, laadde bij herhaalde pogingen niet, terwijl de rest van de site wel laadde. Wat daar staat, is niet gemeten. Bij elk punt staat wat niet bereikbaar was en wanneer. Dat is geen oordeel over de site: of het deel ook voor bezoekers onbereikbaar was, is niet vastgesteld. Een nieuwe meting stelt het vast zodra het weer laadt. Achter elk criterium staat de uitkomst die het nu heeft.",
    unsorted: "Open punten zonder soort",
    unsortedIntro: "Bij deze punten is niet vastgelegd of ze werk zijn voor de eigenaar van de site of over het onderzoek gaan. Ze staan hier volledig.",
    toolbox: "Dit meet de toolbox een volgende keer",
    toolboxIntro: "Wat niet is gemeten, waar de tijd voor op was, of een proef die niet werkte. Per criterium staat hier hoeveel punten er zijn; de punten zelf staan volledig in bijlage A. Staat hier een criterium zonder oordeel, dan is het onderzoek onvolledig: een nieuwe meting of een persoon moet het nog vaststellen.",
    appendix: "Open, voor een volgende meting",
    limits: "Beperking van dit onderzoek, de uitkomst hangt er niet van af",
  },
  vendorIntro: "Deze bevindingen raken een element van de leverancier. Dat zegt waar het gebrek zit, niet wie het moet herstellen: de oorzaak kan in het component liggen of in de manier waarop de site het gebruikt. Ga per bevinding na welke van de twee het is.",
  instrumentsIntro: "Elke meting van een agent is door een of meer van deze hulpmiddelen beantwoord. De lijst is geteld uit de vastgelegde waarnemingen: ze noemt wat in dit onderzoek is gebruikt, niet wat op de machine stond. Onder Pakketten hierboven staan alle pakketten waarmee de toolbox draait, ook die alleen de metingen vooraf op elke pagina deden. Alle hulpmiddelen zijn open source; de licentie van elk staat in evaluation.json en in de repository van de toolbox.",
  appendixIntro:
    "Deze bijlage is naslag. Per criterium staat hier wat is onderzocht, hoe, en wat daarbij is waargenomen, met de volledige toetsing van het oordeel. De hoofdtekst vat dit samen.",
  shortVersion: "korte versie",
  appendixApart:
    "Bijlage A staat niet in deze korte versie. Ze staat in het volledige rapport: het bestand rapport.pdf, gemaakt uit dezelfde evaluatie en met hetzelfde kenmerk. Daar staat per criterium wat is onderzocht, hoe, en wat daarbij is waargenomen. Waar deze versie naar bijlage A verwijst, is dat bestand bedoeld.",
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
    remeasured: { lead: "Nagemeten, zie bijlage C", clause: "Een nameting van de bevinding zegt niet dat het criterium nu voldoet." },
  },
  rechecks: {
    title: "Bijlage C: nametingen na het onderzoek",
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
  verification: { reproduced: string; unverified: string; repeated: string };
}

export interface CriterionBrief {
  /** Who or what established the outcome, in a word or two for a table. */
  establishedNl: string;
  /** What a person recorded about open points of this criterion, one line per answer. Empty when there is none. */
  answersNl: string[];
  /** The verdict that stood before the one that counts: what it concluded and what it left open. Empty when the verifier's verdict counts. */
  beforeNl: string[];
  /** How many observations appendix A holds, as "5 waarnemingen"; null when there are none. */
  observationsNl: string | null;
  /** How firm the verdict is, in one line. */
  certaintyNl: string;
  /** What each round concluded, for the appendix. */
  roundsNl: string;
  /** How many open points this criterion has, as "3 punten"; null when there are none. */
  openNl: string | null;
  /** For a criterion without a deviation that was not fully measured: what was measured. Null otherwise. */
  coverageNl: string | null;
  /** The open points about the evaluation itself, in full: they stand in the appendix, the work list only counts them. */
  toolboxPointsNl: string[];
  /** What this investigation could not settle in a criterion whose outcome stands without it (#318), in full. Empty when there is none. */
  limitsNl: string[];
  /** How many such limits there are, as "2 beperkingen"; null when there are none. */
  limitsCountNl: string | null;
  /** What this criterion and another passed on to each other, one line each with what both said. Empty when there is none. */
  loopsNl: string[];
  /** The findings that lie only on documents under the exemption for old office files, one line each with the document and its date. Empty when there is none. */
  exemptNl: string[];
  /**
   * What each examined place in appendix A came to, in the order of the observations: the ruling
   * in words and, for a defect, the finding in the main part it points at. Null for a place in a
   * verdict from before observations had a ruling.
   */
  placesNl: ({ labelNl: string; findingId: string | null } | null)[];
}

/** The open points of one criterion that stand in the work list in full. */
export interface OpenGroup {
  criterion: string;
  outcomeNl: string;
  pointsNl: string[];
  /** The first place this criterion stands in the work list: links to its open points land here. */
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

export interface ReportDerived {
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
  /** Page labels in sample order: the same labels the dossiers and verdicts use. */
  pageLabels: string[];
  /** The documents of the sample as the report lists them; null when the site has none. */
  documents: DocumentsDerived | null;
  topFindingIds: string[];
  /** Which findings the summary shows, how many it does not show and where those are. */
  topFindingsNoteNl: string;
  disagreementNl: string;
  /** The short form of each criterion for the main part, by criterion id. */
  briefs: Record<string, CriterionBrief>;
  /** Criteria with nothing to act on and nothing to look into: one row in a table, no block of their own. */
  quiet: string[];
  /** The recommendations of every criterion, in the order of the criteria: never part of an outcome. Empty when there is none. */
  recommendations: RecommendationItem[];
  todo: { /** Criteria a person found failing: there is no finding of an instrument behind them, so they stand here by name. */ person: { criterion: string; textNl: string }[]; fix: { owner: string; findingIds: string[] }[]; /** Findings that touch an element of the vendor, per element; null when no vendor was given. */ vendor: { nameNl: string; elements: { tag: string; findingIds: string[] }[] } | null; /** Every open point of the evaluation by whose work it is. The owner's points and those without a kind stand here in full; those about the evaluation itself are counted here and stand in appendix A. */ investigate: { owner: OpenGroup[]; /** Places another round passed on to a failed criterion that nobody ruled on: no open point, since the outcome stands, but work for the owner when repairing it (#629). */ toCheck: OpenGroup[]; /** The points that stay open only because the run may not send, with the declaration that would have let it; null when there are none. */ notSent: NotSent | null; /** The points about a part of the site that did not load while the rest did, in full: they say what and when. */ unreachable: OpenGroup[]; unsorted: OpenGroup[]; toolbox: { criterion: string; outcomeNl: string; countNl: string; kindsNl: string; /** What was measured, for a criterion without a deviation that was not fully measured. */ coverageNl: string | null; anchor: boolean }[] } };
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
  topIds: string[];
  /** Which defects the summary shows, how many it does not show and where those are. */
  topNoteNl: string;
  fix: { owner: string; defectIds: string[] }[];
  /** Per defect: its pages in a short form. */
  pagesNl: Record<string, string>;
  /** Per page label: the defects with a finding that points at a place on that page. */
  byPage: Record<string, string[]>;
  /** Per finding: the defect it belongs to, and where it stands in it. */
  ofFinding: Record<string, { defectId: string; role: "only" | "main" | "other"; compact: boolean }>;
  /** How the grouping was done, for the section on reliability. */
  mergeNl: string;
  /** Where the severity of a defect comes from, for the same section. */
  severityNl: string;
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

/** The findings of one defect together, for a line in the work list. */
export interface DefectWeighingDerived {
  /** In running sentences: the groups with the heaviest consequence, and how many other groups it hinders. */
  whoNl: string;
  /** The name of the core task it belongs to, or "elke kerntaak"; null when it belongs to none. */
  taskNl: string | null;
}

/** The weighing as the report shows it; only when the step ran. */
export interface WeighingDerived {
  /** The answer before the account: at how many of the core tasks a group is stopped. */
  headlineNl: string;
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
  /** The defects a group can not use that no core task needs: severity "hoog". Null when there are none. */
  beside: { defectIds: string[]; noteNl: string } | null;
  /** What the table per core task counts, and where the defects are that it leaves out. */
  tasksIntroNl: string;
  /** Per core task the number of defects that are "blokkerend", "midden" and "laag"; then what belongs to every task and to none. "Hoog" has no column: what a group can not use at a core task is "blokkerend", so "hoog" never belongs to a task. */
  tasks: { taskNl: string; counts: number[] }[];
  /** Per group of EN 301 549: how many defects with each consequence, and how many criteria essential for the group have no verdict yet. A defect counts once per group, with the worst that happens to it. "Alle bezoekers" only when a defect names it, without a number of criteria. */
  groups: { groupNl: string; cannot: number; detour: number; effort: number; open: number | null }[];
  ofFinding: Record<string, FindingWeighingDerived>;
  ofDefect: Record<string, DefectWeighingDerived>;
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
        statusNl: item.limit ? notReadByLimitNl(item.reasonNl).replace(/^n/, "N") : `${DOCUMENT_STATUS_NL[item.status]}${item.status !== "read" && item.reasonNl ? `: ${item.reasonNl}` : ""}${item.exempt ? `. Van voor ${EXEMPTION_DATE_NL}: valt onder de wettelijke uitzondering` : item.needed ? `. Van voor ${EXEMPTION_DATE_NL}, maar nodig voor een lopend proces: telt mee` : ""}`,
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

/**
 * The heaviest of a list sorted by severity: every item of the highest step that occurs, and
 * of the next step too while the list stays short. A step is never cut off halfway, and the
 * note says how many items are not shown and where they are.
 */
function heaviest<T extends { severity: ReportFinding["severity"] }>(sorted: T[], one: string, many: string, whereNl: string): { top: T[]; noteNl: string } {
  const steps = [...new Set(sorted.map((item) => item.severity))];
  const count = (step: T["severity"]): number => sorted.filter((item) => item.severity === step).length;
  const shown = steps.length > 1 && count(steps[0]!) + count(steps[1]!) <= TOP_WITH_SECOND_STEP ? steps.slice(0, 2) : steps.slice(0, 1);
  const top = sorted.filter((item) => shown.includes(item.severity));
  const rest = steps.filter((step) => !shown.includes(step));
  if (rest.length === 0) return { top, noteNl: `Hier ${top.length === 1 ? "staat" : "staan alle"} ${top.length === 1 ? `het enige ${one}` : `${top.length} ${many}`}.` };
  const left = sorted.length - top.length;
  return {
    top,
    noteNl:
      `Hier ${top.length === 1 ? `staat het ene ${one}` : `staan de ${top.length} ${many}`} met ernst ${shown.join(" en ")}${shown[0] === SEVERITIES[0] ? "" : "; een hogere ernst komt niet voor"}. ` +
      (left === 1 ? `Het andere ${one} (ernst ${rest[0]}) staat ${whereNl}.` : `De andere ${left} ${many} (${rest.map((step) => `${count(step)} met ernst ${step}`).join(", ")}) staan ${whereNl}.`),
  };
}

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

const heaviestFindings = (evaluation: Evaluation): { top: ReportFinding[]; noteNl: string } => heaviest(sortedFindings(evaluation), "bevinding", "bevindingen", "bij de resultaten per criterium");

export function topFindings(evaluation: Evaluation): ReportFinding[] {
  return heaviestFindings(evaluation).top;
}

const criteriaCount = (count: number): string => (count === 1 ? "1 criterium" : `${count} criteria`);
const isAre = (count: number): string => (count === 1 ? "is" : "zijn");

function statusSentence(evaluation: Evaluation): string {
  const tally = evaluation.summary["2.2"];
  const open = tally.cantTell + tally.untested;
  const norm = "WCAG 2.2 niveau A en AA";
  const ofAll = `van de ${tally.total} criteria`;
  const partly = shownTally(evaluation, "2.2").nothingFound;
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

const ESTABLISHED_SHORT_NL = { verification: "controle", finishing: "aanvullende meting", person: "een persoon", sessionWatch: "meting van de sessieduur" } as const;

/** Who or what established the outcome, for a table. An evaluation from before this was kept had only the verifier. */
function establishedShort(criterion: CriterionResult): string {
  if (criterion.outcome === "untested") return "geen oordeel";
  return ESTABLISHED_SHORT_NL[criterion.established?.by ?? "verification"];
}

function certainty(criterion: CriterionResult): string {
  const { a, final } = criterion.rounds;
  const established = criterion.established;
  // An outcome that did not come from the verifier says so first: that is what a reader has to weigh.
  if (established && established.by !== "verification") {
    const before = established.before ? ` Daarvoor kwam de ${established.before.roundNl} op ${roundLabel(established.before.outcome)}.` : "";
    return `${established.noteNl}${before}`;
  }
  if (final === null) return "Er is geen eindoordeel.";
  const reproduced = criterion.findings.filter((finding) => finding.verification?.status === "reproduced").length;
  const added = criterion.findings.filter((finding) => finding.verification?.status === "unverified").length;
  const dropped = criterion.dropped?.length ?? criterion.droppedNl.length;
  const verdict = a === null ? `Alleen de controle heeft geoordeeld: ${roundLabel(final)}.` : a === final ? "De eerste beoordeling en de controle komen op dezelfde uitkomst." : `De eerste beoordeling kwam op ${roundLabel(a)}, de controle op ${roundLabel(final)}.`;
  const parts = [
    reproduced > 0 ? `${findingsCount(reproduced)} bij de controle bevestigd` : null,
    added > 0 ? `${findingsCount(added)} toegevoegd bij de controle` : null,
    dropped > 0 ? `${findingsCount(dropped)} uit de eerste beoordeling vervallen, zie bijlage A` : null,
  ].filter(Boolean);
  return parts.length > 0 ? `${verdict} ${parts.join(", ").replace(/^./, (letter) => letter.toUpperCase())}.` : verdict;
}

const roundName = (outcome: Outcome | null): string => (outcome ? OUTCOME_LABEL[outcome] : "geen oordeel");

function roundsLine(criterion: CriterionResult): string {
  const { a, final, finish } = criterion.rounds;
  const by = criterion.established?.by ?? "verification";
  // Without the documents under the exemption the outcome is another than that of the round: then no round gave the final word (#964).
  const spared = (criterion.exemptFindings ?? []).length > 0 && (finish ?? final) === "failed" && criterion.outcome !== "failed";
  const last = spared ? "met de oude documenten erbij" : "tevens eindoordeel";
  const parts = [`Eerste beoordeling: ${roundName(a)}.`, `Controle${by === "verification" ? `, ${last}` : ""}: ${roundName(final)}.`];
  if (finish !== undefined) parts.push(`Aanvullende meting${by === "finishing" ? `, ${last}` : ""}: ${roundName(finish)}.`);
  if (spared) parts.push(`Zonder wat onder de uitzondering voor oude documenten valt: ${OUTCOME_LABEL[criterion.outcome]}.`);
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
    ...openCount(evaluation),
  };
}

/** How many criteria are open and why, for next to the status: the two reasons are counted apart, because only one of them is work for the owner. */
function openCount(evaluation: Evaluation): { openNl: string; unfinished: boolean } {
  const open = openCriteria(evaluation.criteria);
  const total = open.owner.length + open.evaluation.length;
  if (total === 0) {
    // A document nobody read has no verdict, so "none open" says nothing about it.
    const unread = (evaluation.documents?.items ?? []).filter((item) => item.status !== "read").length;
    const unreadNl = unread === 0 ? "" : ` Dat oordeel geldt niet voor ${unread === 1 ? "het document uit de steekproef dat niet is" : `de ${unread} documenten uit de steekproef die niet zijn`} ingelezen.`;
    return { openNl: `Open criteria: geen. Elk criterium heeft een oordeel.${unreadNl}`, unfinished: false };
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
  return {
    openNl:
      `Open criteria: ${reasonsNl}${notSentNl}${outsideNl}${unreachableNl}` +
      (open.evaluation.length > 0 ? ` ${REPORT_TEXT.unfinished}` : ` ${ownerNl}`),
    unfinished: open.evaluation.length > 0,
  };
}

function chainText(evaluation: Evaluation): ChainText {
  const findings = allFindings(evaluation);
  const reproduced = findings.filter((finding) => finding.verification?.status === "reproduced").length;
  const added = findings.filter((finding) => finding.verification?.status === "unverified").length;
  const repeated = findings.filter((finding) => finding.verification?.status === "repeated").length;
  const finishedCount = evaluation.criteria.filter((criterion) => criterion.rounds.finish !== undefined).length;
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
      (finishedCount > 0 ? `Bij ${criteriaCount(finishedCount)} bleef het oordeel na de controle open door een beperking van het onderzoek; daar heeft een aanvullende meting het eindoordeel vastgesteld. Die wordt niet nog eens gecontroleerd: ${repeated === 0 ? "ze leverde geen bevinding op" : `de ${findingsCount(repeated)} uit die meting ${repeated === 1 ? "is" : "zijn"} twee keer door dezelfde beoordelaar vastgelegd, de tweede keer vanaf een verse pagina`}, en een goedkeuring uit die meting is niet door een tweede beoordelaar aangevallen. ` : "") +
      (personCount > 0 ? `Bij ${criteriaCount(personCount)} is de uitkomst vastgesteld door een persoon, niet door een instrument; dat staat bij het criterium, met de functie van die persoon. ` : "") +
      `Elk oordeel is in een tweede ronde gecontroleerd: de controle. Die ronde begint met een schone context en kent de eerste beoordeling: ze is een controle, geen tweede blinde beoordeling. Bij ${criteriaCount(changed)} kwam de controle op een andere uitkomst dan de eerste beoordeling; de uitkomst van de controle telt. ` +
      `Van de ${findingsCount(findings.length)} in dit rapport ${reproduced === 1 ? "is" : "zijn"} er ${reproduced} bij de controle bevestigd (een tweede beoordelaar zag het gebrek zelf opnieuw, vanaf een verse pagina) en ${added} bij de controle toegevoegd; die laatste zijn dus één keer gezien. ` +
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
                `${gate.acceptedNl.length > 0 ? `; ${gate.acceptedNl.length} ${gate.acceptedNl.length === 1 ? "gat is" : "gaten zijn"} aanvaard als eigenschap van de site` : ""}` +
                `${gate.limitationsNl.length > 0 ? `; ${gate.limitationsNl.length} ${gate.limitationsNl.length === 1 ? "beperking staat" : "beperkingen staan"} hieronder` : ""}.`,
            },
          ]
        : []),
      { nameNl: "Rondgang", textNl: "Het model bekijkt elk paginatype en noteert wat nader onderzoek vraagt. Dat zijn aanwijzingen voor de beoordelaar, nog geen oordeel." },
      { nameNl: "Beoordelen", textNl: "Per criterium oordeelt een beoordelaar volgens een vaste procedure, met het verzamelde bewijs en met eigen metingen. In het rapport heet dit de eerste beoordeling." },
      { nameNl: "Verifiëren", textNl: "Een tweede ronde controleert elke bevinding vanaf een verse pagina en probeert elke goedkeuring onderuit te halen. Een bevinding is bevestigd als de tweede beoordelaar het gebrek zelf opnieuw zag. Wat niet is bevestigd, vervalt. Het oordeel van deze ronde is het eindoordeel. In het rapport heet dit de controle." },
      ...(finishedCount > 0 ? [{ nameNl: "Afmaken", textNl: "Bleef een criterium na de controle open door een beperking van het onderzoek (iets was niet gemeten, een proef stopte bij een grens, de tijd was op), dan meet een aparte beoordelaar met meer tijd wat ontbrak en komt tot een oordeel. Dat oordeel is dan het eindoordeel; het eerdere blijft bewaard. In het rapport heet dit de aanvullende meting." }] : []),
      ...(answeredCount > 0 ? [{ nameNl: "Antwoord van een persoon", textNl: "Wat geen instrument kan vaststellen, of wat een keuze van de eigenaar vraagt, heeft een persoon vastgelegd: wat is gedaan of besloten, en wat dat betekent voor het criterium. Zo'n uitkomst is vastgesteld door een persoon, niet door een instrument." }] : []),
      ...(evaluation.defects ? [{ nameNl: "Samenvoegen", textNl: "Bevindingen over dezelfde plek worden één gebrek. De bevindingen en de uitkomst per criterium blijven zoals ze zijn." }] : []),
      ...(weighed ? [{ nameNl: "Wegen", textNl: "Per bevinding legt een taalmodel vast welke groepen bezoekers ze hindert en wat er voor elke groep gebeurt. Daarbij staat ook of bezoekers dit deel nodig hebben voor een kerntaak van de site. Het model werkt vanuit de bevindingen en bezoekt de site niet; de ernst in het rapport volgt met een vaste tabel uit wat het vastlegde." }] : []),
    ],
    writesNl: evaluation.chain ? (evaluation.chain.writes.allowed ? `Toegestaan: ${evaluation.chain.writes.noteNl}.` : `Niet toegestaan: ${evaluation.chain.writes.noteNl}.`) : null,
    readsNl: evaluation.chain?.reads && evaluation.chain.reads.length > 0 ? `${readsAllowedNl(evaluation.chain.reads)}.` : null,
    challengeLabel: "Poging om het oordeel onderuit te halen",
    droppedLabel: "Vervallen bij de controle",
    verification: { reproduced: "Bij de controle bevestigd", unverified: "Toegevoegd bij de controle, één keer gezien", repeated: "Uit de aanvullende meting, twee keer gezien door één beoordelaar" },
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

/**
 * A criterion with nothing to act on and nothing to look into. An outcome the two rounds
 * did not share, or a finding that was dropped, is something to read, so that one keeps its block.
 */
function isQuiet(criterion: CriterionResult): boolean {
  const { a, final } = criterion.rounds;
  // An outcome from the finishing round or from a person is something to read too.
  const settled = (a === null || a === final) && criterion.droppedNl.length === 0 && (criterion.established?.by ?? "verification") === "verification" && (criterion.answers ?? []).length === 0;
  return (criterion.outcome === "passed" || criterion.outcome === "inapplicable") && criterion.findings.length === 0 && (criterion.exemptFindings ?? []).length === 0 && criterion.missingNl.length === 0 && settled;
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

/** A finding on a document under the exemption, in one line: what, in which document and of when, what was seen and how to repair it. */
function exemptLine(finding: ReportFinding, documents: Evaluation["documents"]): string {
  const sentence = (text: string): string => text.trim().replace(/([^.!?])$/, "$1.");
  const places = [...new Set(finding.locations.map((location) => location.page))].map((label) => {
    const item = documents?.items.find((entry) => entry.label === label);
    return item ? `${label}${item.title ? ` ${item.title}` : ""}, volgens de server van ${dateNl(item.lastModified!)}` : label;
  });
  return `${sentence(finding.titleNl)} Document: ${places.join("; ")}. ${sentence(finding.observedNl)} Oplossing: ${sentence(finding.fixNl)}`;
}

function brief(criterion: CriterionResult, documents: Evaluation["documents"]): CriterionBrief {
  const points = openPoints(criterion);
  const before = criterion.established?.before;
  return {
    establishedNl: establishedShort(criterion),
    answersNl: (criterion.answers ?? []).map(answerLine),
    beforeNl: before ? [`De ${before.roundNl} kwam op ${roundLabel(before.outcome)}: ${before.summaryNl}`, ...before.missingNl.map((point) => `Stond open: ${point.replace(/\s+/g, " ").trim()}`)] : [],
    observationsNl: criterion.observations.length > 0 ? plural(criterion.observations.length, "waarneming", "waarnemingen") : null,
    certaintyNl: criterion.basis && criterion.basis !== "open" ? `${upperFirst(BASIS_NL[criterion.basis])}. ${certainty(criterion)}` : certainty(criterion),
    roundsNl: roundsLine(criterion),
    // The open points themselves stand in the work list or in the appendix; here only how many there are.
    openNl: points.length > 0 ? plural(points.length, "punt", "punten") : null,
    coverageNl: shownOutcome(criterion) === "nothingFound" ? criterion.nothingFound!.coverageNl : criterion.established?.by === "finishing" ? (criterion.established.coverageNl ?? null) : null,
    toolboxPointsNl: points.filter((point) => point.kind?.reader === "toolbox").map((point) => `${upperFirst(point.kind!.labelNl)}: ${point.textNl}`),
    limitsNl: (criterion.limitsNl ?? []).map(pointLine),
    limitsCountNl: (criterion.limitsNl ?? []).length > 0 ? plural(criterion.limitsNl!.length, "beperking", "beperkingen") : null,
    exemptNl: (criterion.exemptFindings ?? []).map((finding) => exemptLine(finding, documents)),
    loopsNl: (criterion.crossLoops ?? []).map((loop) => loopLine(criterion.id, loop)),
    placesNl: criterion.observations.map((observation) => {
      const ruling = observation.ruling;
      if (!ruling || !(ruling in REPORT_TEXT.ruling)) return null;
      const finding = ruling === "finding" ? criterion.findings.find((entry) => entry.key !== undefined && entry.key === observation.finding) : undefined;
      const spared = ruling === "finding" && (criterion.exemptFindings ?? []).some((entry) => entry.key !== undefined && entry.key === observation.finding);
      const basis = criterion.placeBasis?.[criterion.observations.indexOf(observation)];
      return { labelNl: `${REPORT_TEXT.ruling[ruling]}${basis ? ` (${basis === "measured" ? "gemeten" : "waarneming van een agent"})` : ""}${spared ? ", telt niet mee door de uitzondering voor oude documenten" : ""}`, findingId: finding?.id ?? null };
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

/** The work that follows from the evaluation: what to fix, by owner, and what to find out. */
function todo(evaluation: Evaluation): ReportDerived["todo"] {
  const pageCount = evaluation.sample.items.length;
  const findings = allFindings(evaluation).sort(
    (a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || pagesTouched(b, pageCount) - pagesTouched(a, pageCount) || compareCriterionIds(a.criterion, b.criterion) || a.id.localeCompare(b.id),
  );
  return {
    person: evaluation.criteria.filter((criterion) => criterion.established?.by === "person" && criterion.outcome === "failed").map((criterion) => ({ criterion: criterion.id, textNl: (criterion.answers ?? []).filter((answer) => answer.outcome === "failed").map((answer) => `${answer.didNl.replace(/\.$/, "")} (functie: ${answer.role})`).join("; ") })),
    fix: ownersOf(findings).map((owner) => ({ owner, findingIds: findings.filter((finding) => finding.owner === owner).map((finding) => finding.id) })).filter((group) => group.findingIds.length > 0),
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
  const result: ReportDerived["todo"]["investigate"] = { owner: [], toCheck: [], notSent: null, unreachable: [], unsorted: [], toolbox: [] };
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
  result.toolbox = criteria.flatMap((criterion) => {
    const points = openPoints(criterion).filter((point) => point.kind?.reader === "toolbox");
    if (points.length === 0) return [];
    const kinds = OPEN_POINT_KINDS.map((kind) => [kind, points.filter((point) => point.kind === kind).length] as const).filter(([, count]) => count > 0);
    return [{ criterion: criterion.id, outcomeNl: SHOWN_LABEL[shownOutcome(criterion)].toLowerCase(), countNl: plural(points.length, "punt", "punten"), kindsNl: kinds.map(([kind, count]) => `${count} keer ${kind.labelNl}`).join(", "), coverageNl: shownOutcome(criterion) === "nothingFound" ? criterion.nothingFound!.coverageNl : null, anchor: anchor(criterion.id) }];
  });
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
 * then by how many pages they touch. The work list, the chapter on decisions and `decide` use this order.
 */
export const sortDefects = (defects: Defect[]): Defect[] =>
  [...defects].sort(
    (a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || atCoreTask(b) - atCoreTask(a) || b.pages.length - a.pages.length || compareCriterionIds(a.mainCriterion, b.mainCriterion) || a.id.localeCompare(b.id),
  );

function deriveDefects(evaluation: Evaluation, labels: string[]): DefectsDerived | null {
  const defects = evaluation.defects;
  if (!defects) return null;
  const findings = allFindings(evaluation);
  const sorted = sortDefects(defects);
  const proposal = evaluation.merge?.proposal;
  const top = heaviest(sorted, "gebrek", "gebreken", "in de werklijst hierna");
  return {
    countsNl: `${plural(defects.length, "gebrek", "gebreken")}, ${plural(findings.length, "bevinding", "bevindingen")} onder ${criteriaCount(new Set(findings.map((finding) => finding.criterion)).size)}`,
    topIds: top.top.map((defect) => defect.id),
    topNoteNl: `${top.noteNl} De bevindingen staan bij de resultaten per criterium.`,
    fix: ownersOf(sorted).map((owner) => ({ owner, defectIds: sorted.filter((defect) => defect.owner === owner).map((defect) => defect.id) })).filter((group) => group.defectIds.length > 0),
    pagesNl: Object.fromEntries(defects.map((defect) => [defect.id, `${pagesShort(defect.pages, labels)}${defect.morePages ? " e.a." : ""}`])),
    byPage: Object.fromEntries(labels.map((label) => [label, sorted.filter((defect) => findings.some((finding) => defect.findingIds.includes(finding.id) && finding.locations.some((location) => location.page === label))).map((defect) => defect.id)])),
    ofFinding: Object.fromEntries(
      defects.flatMap((defect) =>
        defect.findingIds.map((id) => {
          const finding = findings.find((entry) => entry.id === id)!;
          const role = defect.findingIds.length === 1 ? ("only" as const) : id === defect.mainFindingId ? ("main" as const) : ("other" as const);
          // The defect is described under its main criterion; a finding under another criterion gets a card that is set closer.
          return [id, { defectId: defect.id, role, compact: role === "other" && finding.criterion !== defect.mainCriterion }];
        }),
      ),
    ),
    mergeNl:
      "Bevindingen over dezelfde plek zijn met vaste regels samengevoegd tot gebreken. De regels voegen alleen samen wat zeker is: er kunnen dus nog bevindingen over hetzelfde gebrek los van elkaar staan. " +
      (proposal?.status === "applied"
        ? `Daarna heeft een taalmodel voorgesteld wat verder bij elkaar hoort. Die stap geeft niet elke keer dezelfde uitkomst. Dat is aanvaardbaar omdat ze alleen kan samenvoegen: ze kan geen bevinding schrappen of wijzigen en geen oordeel over een criterium veranderen, en een vaste controle weigert elk voorstel waarin de bevindingen niet op dezelfde plek staan. Het aantal gebreken kan daardoor per keer iets verschillen, het aantal bevindingen en de uitkomst per criterium niet. In dit onderzoek voegde de stap ${proposal.joined} keer gebreken samen en koos ze ${proposal.mainOverridden} keer een ander hoofdcriterium.`
        : "De tweede stap, waarin een taalmodel voorstelt wat verder bij elkaar hoort, is niet uitgevoerd."),
    severityNl:
      evaluation.weighing?.status === "applied"
        ? `De ernst van een bevinding volgt uit wat per bevinding is vastgelegd: welke groepen bezoekers ze hindert, wat er voor elke groep gebeurt, en of bezoekers dit deel nodig hebben voor een kerntaak van de site. Een taalmodel heeft dat vastgelegd uit de bevindingen. De ernst zelf volgt daarna uit een vaste tabel. Kan een groep iets niet wat nodig is voor een kerntaak, dan is de ernst blokkerend. Kan een groep iets anders niet, dan is ze hoog. Lukt het alleen met een omweg, dan is ze midden, en kost het extra moeite, dan laag. De groep die het zwaarst wordt geraakt telt; hoe groot die groep is, telt niet. Een gebrek heeft de hoogste ernst van zijn bevindingen. De groepen zijn de gebruikersbehoeften uit EN 301 549, paragraaf 4.2. Wat bij een bevinding over een groep staat, is afgeleid uit de bevinding en niet met hulpsoftware of met bezoekers waargenomen. Deze stap geeft niet elke keer dezelfde uitkomst. Ze kan geen gebrek schrappen en geen oordeel over een criterium veranderen, en een vaste controle weigert een tekst die een groep klein of onbelangrijk noemt.`
        : evaluation.weighing?.status === "stale"
          ? `De ernst van een gebrek is de hoogste ernst die de beoordelaars aan zijn bevindingen gaven. Er is een weging van de bevindingen per groep bezoekers, maar die is niet toegepast: ${{ unchecked: "ze is niet gecontroleerd, of na de controle gewijzigd", findings: "ze is gemaakt voor andere bevindingen dan deze", task: "ze is gemaakt met een andere versie van de opdracht" }[evaluation.weighing.reason ?? "findings"]}.`
          : evaluation.weighing
            ? "De ernst van een gebrek is de hoogste ernst die de beoordelaars aan zijn bevindingen gaven. De stap die per bevinding vastlegt welke groepen bezoekers ze hindert, is niet uitgevoerd."
            : // An evaluation from before the step existed says nothing about it.
              "De ernst van een gebrek is de hoogste ernst die de beoordelaars aan zijn bevindingen gaven.",
  };
}

/** Names in a sentence: each between quotation marks, the last after "en". */
const namesNl = (names: string[]): string => {
  const quoted = names.map((name) => `\u201c${name}\u201d`);
  return quoted.length <= 1 ? quoted.join("") : `${quoted.slice(0, -1).join(", ")} en ${quoted.at(-1)}`;
};

/** A list in a sentence: "a, b en c". */
const listNl = (items: string[]): string => (items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} en ${items.at(-1)}`);

/**
 * Who a defect hinders, for a line in the work list: the groups with the heaviest consequence
 * in one sentence, and how many other groups it hinders. The finding cards give every group.
 */
function whoSentencesNl(affected: { group: AffectedGroup; consequence: Consequence }[], stopped: AffectedGroup[] | null): string {
  const worst = CONSEQUENCES.find((consequence) => affected.some((entry) => entry.consequence === consequence));
  if (worst === undefined) return "Uit de bevindingen blijkt geen gevolg voor een groep bezoekers.";
  // A defect that stops a group at a core task names the groups it stops there: another group can be unable to use a part of it that no task needs.
  const heaviest = affected.filter((entry) => (stopped ? stopped.includes(entry.group) : entry.consequence === worst)).map((entry) => groupLabelNl(entry.group));
  const others = affected.length - heaviest.length;
  return `${upperFirst(listNl(heaviest))} ${CONSEQUENCE_CLAUSE_NL[worst]}.${others === 0 ? "" : others === 1 ? " Ook één andere groep heeft er last van." : ` Ook ${others} andere groepen hebben er last van.`}`;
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
  const ofDefect = Object.fromEntries(sorted.map((defect) => [defect.id, { whoNl: whoSentencesNl(defect.weighing!.affected, stoppedBy(defect)), taskNl: defect.weighing!.task === null ? null : factNl(defect.weighing!.task) }]));
  const defectOf = new Map(sorted.flatMap((defect) => defect.findingIds.map((id): [string, string] => [id, defect.id])));
  const stoppedNl = (groups: AffectedGroup[], together: boolean): string => `${upperFirst(listNl(order.filter((group) => groups.includes(group)).map((group) => groupLabelNl(group))))} lopen hier vast${together ? " door gebreken die samenkomen" : ""}.`;
  // A defect stops a group at a task when one of its findings says so: that finding names the task and says why it can not be finished.
  const stopping = (defect: Defect, task: string): ReportFinding[] =>
    [defect.mainFindingId, ...defect.findingIds.filter((id) => id !== defect.mainFindingId)].map((id) => findings.get(id)!).filter((finding) => finding.weighing?.task === task && finding.weighing.affected.some((entry) => entry.consequence === "cannot"));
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
  const lighter = SEVERITIES.filter((severity) => SEVERITY_RANK[severity] > SEVERITY_RANK.hoog).map((severity) => ({ severity, defects: sorted.filter((defect) => defect.severity === severity).length })).filter((step) => step.defects > 0);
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
  return {
    headlineNl,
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
          ? `Bij ${free.length === 1 ? "de andere kerntaak" : "de andere kerntaken"}, ${namesNl(free)}, loopt op de onderzochte pagina's geen groep vast. Wat daar een omweg of extra moeite geeft, staat in de werklijst.`
          : // The headline counts the tasks, and the table per core task names them.
            "Het onderzoek vond op de onderzochte pagina's geen gebrek waardoor een groep vastloopt. Wat een omweg of extra moeite geeft, staat in de werklijst.",
    // Measured: which defects stop a group is the least repeatable part of the weighing (validatie/weging/README.md), so the list says so itself.
    limitsNl: `Deze lijst komt uit één weging door een taalmodel. Bij een tweede weging kan er een enkel gebrek bij komen of af vallen. Elke bevinding is apart gewogen. Dat meer gebreken op dezelfde weg een groep samen tegenhouden, staat hier alleen als het uit de bevindingen bleek.${open.length === 0 ? "" : ` Over ${plural(open.length, "criterium", "criteria")} heeft het onderzoek nog geen oordeel; ook daar kan een groep vastlopen.`}`,
    beside:
      high.length === 0
        ? null
        : {
            defectIds: high.map((defect) => defect.id),
            noteNl: `${high.length === 1 ? "Dit gebrek heeft" : "Deze gebreken hebben"} ernst hoog: een groep kan het deel niet gebruiken, maar de kerntaken lukken zonder.${lighter.length === 0 ? "" : ` De gebreken met een lichtere ernst (${lighter.map((step) => `${step.defects} met ernst ${step.severity}`).join(", ")}) staan in de werklijst hierna.`}`,
          },
    tasksIntroNl: `De tabel telt per kerntaak de gebreken met elke ernst. Bij dezelfde ernst staat in de werklijst eerst wat bij een kerntaak hoort.${high.length === 0 ? "" : ` ${high.length === 1 ? "Het ene gebrek met ernst hoog hoort" : `De ${high.length} gebreken met ernst hoog horen`} bij geen kerntaak en ${high.length === 1 ? "staat" : "staan"} onder “${REPORT_TEXT.weighing.beside}”.`}`,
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
    executive: evaluation.executiveSummary?.status === "applied" ? { paragraphs: evaluation.executiveSummary.paragraphs, beforeDecisions: decidedDefects(evaluation, decisions).size > 0, noteNl: REPORT_TEXT.executiveNote.replace("{model}", evaluation.executiveSummary.model ? ` (${evaluation.executiveSummary.model})` : "").replace("{reader}", evaluation.executiveSummary.readerModel ? ` (${evaluation.executiveSummary.readerModel})` : "") } : null,
    forB: forStatusB(evaluation, decisions),
    statusLine: statusLine(evaluation, stale),
    followsUpNl: evaluation.followsUp ? `Dit is een heronderzoek. Het vorige onderzoek is van ${dateNl(evaluation.followsUp.evaluatedAt)}, afgetekend op ${dateNl(evaluation.followsUp.signedAt)}, met kenmerk ${evaluation.followsUp.sha256.slice(0, 12)}.` : null,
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
    pageLabels: pageLabels(evaluation),
    documents: deriveDocuments(evaluation),
    topFindingIds: topFindings(evaluation).map((finding) => finding.id),
    topFindingsNoteNl: heaviestFindings(evaluation).noteNl,
    disagreementNl: chain.agreementNl,
    briefs: Object.fromEntries(evaluation.criteria.map((criterion) => [criterion.id, brief(criterion, evaluation.documents)])),
    quiet: evaluation.criteria.filter(isQuiet).map((criterion) => criterion.id),
    recommendations: recommendationItems(evaluation),
    todo: work,
    defects: deriveDefects(evaluation, pageLabels(evaluation)),
    weighing: deriveWeighing(evaluation),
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

function scoreTable(evaluation: Evaluation, version: WcagVersion): string[] {
  const relevant = evaluation.criteria.filter((criterion) => criterion.versions.includes(version));
  const order = shownOrder(evaluation);
  const rows = groupCriteria(relevant, 1).map((group) => [
    `${group.key} ${esc(group.name)}`,
    ...order.map((outcome) => String(group.criteria.filter((criterion) => shownOutcome(criterion) === outcome).length)),
    String(group.criteria.length),
  ]);
  const tally = shownTally(evaluation, version);
  rows.push(["**Totaal**", ...order.map((outcome) => `**${tally[outcome]}**`), `**${tally.total}**`]);
  return table(["Principe", ...order.map(outcomeText), "Totaal"], rows, order.map((_outcome, index) => index + 1).concat(order.length + 1));
}

/** Where a finding stands in its defect, with links: the defect, and the main finding when it is another one. */
function defectLine(finding: ReportFinding, defects: Map<string, Defect>, derived: DefectsDerived): string | null {
  const place = derived.ofFinding[finding.id];
  const defect = place ? defects.get(place.defectId) : undefined;
  if (!place || !defect) return null;
  const link = `[${defect.id}](#${defect.id})`;
  if (place.role === "only") return `${REPORT_TEXT.defect.label}: ${link}`;
  if (place.role === "main") return `${REPORT_TEXT.defect.label}: ${link}. ${REPORT_TEXT.defect.main}: dit criterium. ${REPORT_TEXT.defect.also}: ${defect.alsoCriteria.join(", ") || "geen ander criterium"}`;
  return `${REPORT_TEXT.defect.label}: ${link}. ${REPORT_TEXT.defect.main}: ${defect.mainCriterion}, zie [${defect.mainFindingId}](#${defect.mainFindingId})`;
}

/** The place in words of the page first: a heading and a text can be searched for in any source, a selector only in the HTML. */
const placeNl = (location: { heading?: string; text?: string; where: string }): string =>
  [location.heading ? `onder de kop \u201c${esc(location.heading)}\u201d` : "", location.text ? `bij \u201c${esc(location.text)}\u201d` : "", code(location.where)].filter((part) => part !== "").join(", ");
const whereLines = (finding: ReportFinding, titles: Map<string, string>): string[] => finding.locations.map((location) => `${esc(location.page)}${titles.has(location.page) ? ` ${esc(titles.get(location.page)!)}` : ""}: ${placeNl(location)}`);

/** The cutouts `render` made, by finding: the file relative to the report and its alternative text. */
export type CutoutPictures = Record<string, { file: string; altNl: string; /** In pixels, for a rendering that reserves the room; the Markdown does without. */ width?: number; height?: number }>;

/** The cutout of a finding as an image line, or nothing when it has none. */
const pictureLines = (finding: ReportFinding, pictures: CutoutPictures): string[] => (pictures[finding.id] ? [`![${esc(pictures[finding.id]!.altNl)}](${pictures[finding.id]!.file})`, ""] : []);

/** A sentence that ends as one; an empty text stays empty. */
const closedSentence = (text: string): string => text.trim().replace(/([^.!?])$/, "$1.");

/** Who a finding hinders: per group a paragraph, then why that gives this severity, and what the step could not establish. */
function whoLines(weighed: FindingWeighingDerived): string[] {
  const groups = weighed.groups.length > 0 ? weighed.groups : weighed.unaffected;
  return [
    ...(weighed.groups.length > 0 ? [] : [REPORT_TEXT.weighing.noGroup, ""]),
    ...groups.flatMap((group, index) => [...(index > 0 ? [""] : []), `${group.leadNl} ${esc(group.textNl)}`]),
    "",
    esc(weighed.reasonNl),
    ...(weighed.unsureNl ? ["", esc(weighed.unsureNl)] : []),
  ];
}

/** The same in one line, for a card that is set close. */
function whoInline(weighed: FindingWeighingDerived): string {
  const groups = weighed.groups.length > 0 ? weighed.groups : weighed.unaffected;
  return [...(weighed.groups.length > 0 ? [] : [REPORT_TEXT.weighing.noGroup]), ...groups.map((group) => `${group.leadNl} ${esc(group.textNl)}`), esc(weighed.reasonNl), ...(weighed.unsureNl ? [esc(weighed.unsureNl)] : [])].join(" ");
}

/** Where a moved finding was found and why it stands at this criterion (#817), in whole sentences. */
export function movedNl(move: FindingMove): string {
  return move.how === "notTaken"
    ? `Gevonden bij ${move.from}. De controle daar plaatste dit gebrek bij dit criterium, en geen ronde van dit criterium heeft erover beslist. Het staat hier daarom als bevinding.`
    : `De controle plaatste dit gebrek bij ${move.to}, maar een ronde van ${move.to} gaf het terug. Het blijft daarom een bevinding bij dit criterium.`;
}

/** A finding whose defect is filed under another criterion: the same facts as a full card, set closer together. */
function compactCard(finding: ReportFinding, defectText: string, titles: Map<string, string>, checkLabels: ChainText["verification"], pictures: CutoutPictures, weighed?: FindingWeighingDerived): string[] {
  const vendor = finding.vendorTags?.length ? ` Raakt een element van de leverancier: ${finding.vendorTags.map(code).join(", ")}.` : "";
  return [
    `<a id="${finding.id}"></a>`,
    "",
    `###### ${finding.id} ${esc(finding.titleNl)}`,
    "",
    ...bullets([
      `Ernst: ${finding.severity}. Eigenaar: ${finding.owner}. Onderdeel: ${finding.component ? esc(finding.component) : "geen"}.${vendor}${weighed ? ` ${REPORT_TEXT.weighing.task}: ${esc(weighed.taskNl)}.` : ""} Pagina's: ${esc(finding.pagesAffected)}`,
      defectText,
      ...(finding.verification ? [`${REPORT_TEXT.defect.check}: ${checkLabels[finding.verification.status]}`] : []),
      ...(finding.moved ? [movedNl(finding.moved)] : []),
      `Wat is er mis: ${esc(finding.observedNl)}`,
      `Wie heeft er last van: ${weighed ? whoInline(weighed) : esc(finding.impactNl)}`,
      `Oplossing: ${esc(finding.fixNl)}`,
      ...whereLines(finding, titles).map((line) => `Waar: ${line}`),
    ]),
    "",
    ...pictureLines(finding, pictures),
  ];
}

function findingCard(finding: ReportFinding, titles: Map<string, string>, grouping: { defects: Map<string, Defect>; derived: DefectsDerived; weighing: WeighingDerived | null } | null, checkLabels: ChainText["verification"], pictures: CutoutPictures): string[] {
  const defect = grouping ? defectLine(finding, grouping.defects, grouping.derived) : null;
  const place = grouping?.derived.ofFinding[finding.id];
  const weighed = grouping?.weighing?.ofFinding[finding.id];
  if (defect && place?.compact) return compactCard(finding, defect, titles, checkLabels, pictures, weighed);
  return [
    `<a id="${finding.id}"></a>`,
    "",
    `###### ${finding.id} ${esc(finding.titleNl)}`,
    "",
    ...bullets([
      `Ernst: ${finding.severity}`,
      `Eigenaar: ${finding.owner}`,
      `Onderdeel: ${finding.component ? esc(finding.component) : "geen"}`,
      ...(finding.vendorTags?.length ? [`Raakt een element van de leverancier: ${finding.vendorTags.map(code).join(", ")}`] : []),
      `Pagina's: ${esc(finding.pagesAffected)}`,
      ...(weighed ? [`${REPORT_TEXT.weighing.task}: ${esc(weighed.taskNl)}`] : []),
      ...(defect ? [defect] : []),
      ...(finding.verification ? [`${REPORT_TEXT.defect.check}: ${checkLabels[finding.verification.status]}`] : []),
      ...(finding.moved ? [movedNl(finding.moved)] : []),
    ]),
    "",
    ...pictureLines(finding, pictures),
    "**Wat is er mis**",
    "",
    esc(finding.observedNl),
    "",
    "**Wie heeft er last van**",
    "",
    ...(weighed ? whoLines(weighed) : [esc(finding.impactNl)]),
    "",
    "**Oplossing**",
    "",
    esc(finding.fixNl),
    "",
    "**Waar**",
    "",
    ...bullets(whereLines(finding, titles)),
    "",
  ];
}

/** Level, clause, version and the explanation of W3C: what is fixed about a criterion. */
const criterionFacts = (criterion: CriterionResult): string[] =>
  [`Niveau ${criterion.level}`, `EN 301 549: ${criterion.en301549}`, versionNote(criterion), `[Uitleg van dit criterium bij W3C](${criterion.understandingUrl})`].filter((fact): fact is string => fact !== null);

/** The open points of a criterion stand once: in the work list, or in the appendix when they are about the evaluation itself. Everywhere else a line points to the work list. */
const openLine = (criterion: CriterionResult, short: CriterionBrief): string[] => (short.openNl ? [`Open: ${short.openNl}, zie [${REPORT_TEXT.openLink}](#${openAnchor(criterion.id)}).`, ""] : []);

/** The criterion in the main part: outcome, summary, how firm the verdict is, where its open points are, and the findings. */
function criterionSection(criterion: CriterionResult, short: CriterionBrief, titles: Map<string, string>, grouping: Parameters<typeof findingCard>[2], checkLabels: ChainText["verification"], pictures: CutoutPictures): string[] {
  const appendix = `[Onderbouwing in bijlage A](#${appendixAnchor(criterion.id)})${short.observationsNl ? ` (${short.observationsNl})` : ""}`;
  const lines = [
    `<a id="${criterionAnchor(criterion.id)}"></a>`,
    "",
    `##### ${criterion.id} ${esc(criterion.titleNl)}`,
    "",
    [`**Uitkomst:** ${outcomeText(shownOutcome(criterion))}`, ...criterionFacts(criterion), appendix].join(" · "),
    "",
    esc(criterion.summaryNl),
    "",
    `Zekerheid: ${esc(short.certaintyNl)}`,
    "",
    ...(short.coverageNl ? [`${REPORT_TEXT.measured}: ${esc(short.coverageNl)}`, ""] : []),
    ...openLine(criterion, short),
  ];
  if (short.exemptNl.length > 0) lines.push(`${REPORT_TEXT.exempt}:`, "", ...bullets(short.exemptNl.map(esc)), "");
  if (criterion.findings.length > 0) {
    lines.push(`**Bevindingen (${criterion.findings.length})**`, "");
    for (const finding of criterion.findings) lines.push(...findingCard(finding, titles, grouping, checkLabels, pictures));
  }
  return lines;
}

/**
 * The criterion in the appendix: every observation and the full review of the verdict. A
 * criterion without a block in the main part has its fixed facts here.
 */
function appendixEntry(criterion: CriterionResult, short: CriterionBrief, chain: ChainText, quiet: boolean): string[] {
  const lines = [
    `<a id="${appendixAnchor(criterion.id)}"></a>`,
    "",
    `### ${criterion.id} ${esc(criterion.titleNl)}`,
    "",
    [`**Uitkomst:** ${outcomeText(shownOutcome(criterion))}`, ...(quiet ? criterionFacts(criterion) : []), `[Terug naar het resultaat](#${criterionAnchor(criterion.id)})`].join(" · "),
    "",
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
 * The order of the report, for every form it takes: first what is wrong and for whom, with the
 * defects counted per core task and per group, then what to do, then how each criterion came out,
 * and last how the evaluation was made. The overview stands before the work list: it is short and
 * says what the list is about, and the list is most of the pages before the results.
 */
export const REPORT_ORDER = ["title", "summary", "overview", "whatNext", "measures", "byComponent", "byPage", "resultsHead", "scores", "results", "about", "facts", "scope", "baseline", "sample", "tools", "reliability", "keyCheck", "appendixA", "appendixB", "rechecks"] as const;

/** What the writer of the summary does not read: the appendices, which repeat per criterion what the chapters say and are most of the pages. */
/** Not what the writer of the summary reads: the appendices, and the tools chapter, which changes with every version of loep, of a package or of Node. */
const NOT_SUMMARY_SOURCE: readonly ReportBlock[] = ["appendixA", "appendixB", "rechecks", "tools", "keyCheck"];

function reportBlocks(input: Evaluation, decisions: DecisionLayer = { decisions: [], sha256: null }, pictures: CutoutPictures = {}): Map<ReportBlock, string[]> {
  const derived = deriveReport(input, decisions);
  const { evaluation } = withCurrentSignature(input);
  const staleNote = derived.signatureStale ? ` ${REPORT_TEXT.staleSignature}` : "";
  const labels = derived.pageLabels;
  const titles = new Map([...evaluation.sample.items.map((item, index): [string, string] => [labels[index]!, item.title]), ...(derived.documents?.rows ?? []).map((row): [string, string] => [row.label, row.title])]);
  const findings = allFindings(evaluation);
  const signature = evaluation.signature;
  const { toolchain } = evaluation;
  const agentModels = derived.agentModels;
  const defects = new Map((evaluation.defects ?? []).map((defect) => [defect.id, defect]));
  const grouping = derived.defects ? { defects, derived: derived.defects, weighing: derived.weighing } : null;
  const alsoText = (defect: Defect): string => (defect.alsoCriteria.length > 0 ? `, ${REPORT_TEXT.defect.also.toLowerCase()} ${defect.alsoCriteria.join(", ")}` : "");
  // Each chapter is written into a block of its own; `REPORT_ORDER` says in which order they stand.
  const blocks = new Map<ReportBlock, string[]>();
  let lines: string[] = [];
  const begin = (name: ReportBlock): void => {
    lines = [];
    blocks.set(name, lines);
  };
  const section = (title: string): void => void lines.push(`## ${title}`, "");

  begin("title");
  lines.push(`# ${REPORT_TEXT.title} ${esc(evaluation.site.name)}`, "");
  lines.push(
    signature
      ? `> **Afgetekend** door ${esc(signature.role)} (${esc(signature.organisation)}) op ${derived.signedDateNl}.`
      : `> **${REPORT_TEXT.concept}**${staleNote}`,
    "",
    `> **${derived.statusLine.headingNl}**${derived.statusLine.noteNl ? `. ${derived.statusLine.noteNl}` : ""}`,
    "",
    `> ${derived.statusLine.unfinished ? "**Het onderzoek is onvolledig.** " : ""}${derived.statusLine.openNl}`,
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
  section("Samenvatting");
  // A summary written for the leadership opens the report; without one the sentence loep makes itself does.
  const measuresLink = `[${REPORT_TEXT.measures.title}](#${REPORT_TEXT.measures.title.toLowerCase().replaceAll(" ", "-")})`;
  if (derived.executive) lines.push(...derived.executive.paragraphs.flatMap((paragraph) => [esc(paragraph), ""]), ...(derived.executive.beforeDecisions ? [`${REPORT_TEXT.executiveBeforeDecisions} ${measuresLink}.`, ""] : []));
  else lines.push(derived.statusSentenceNl, "");
  lines.push(`**${derived.statusLine.headingNl}**`, "");
  if (derived.statusLine.noteNl) lines.push(derived.statusLine.noteNl, "");
  lines.push(derived.statusLine.openNl, "");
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
    lines.push(weighing.limitsNl, "");
  }
  if (grouping) lines.push(`Het onderzoek vond ${grouping.derived.countsNl}.`, "");
  begin("scores");
  for (const version of VERSIONS) lines.push(`**WCAG ${version} niveau A en AA (${evaluation.summary[version].total} criteria)**`, "", ...scoreTable(evaluation, version), "");
  lines.push(derived.scoreNoteNl, "");
  begin("overview");
  section(REPORT_TEXT.defectsOverview);
  if (grouping && weighing) {
    // What stops a group at a core task stands above; here what a group can not use beside the tasks.
    if (weighing.beside) lines.push(`### ${REPORT_TEXT.weighing.beside}`, "", ...table(["Gebrek", "Criterium", "Pagina's"], weighing.beside.defectIds.map((id) => defects.get(id)!).map((defect) => [`[${esc(defect.titleNl)}](#${defect.id})`, `${defect.mainCriterion}${alsoText(defect)}`, grouping.derived.pagesNl[defect.id]!])), "", weighing.beside.noteNl, "");
    lines.push(`### ${REPORT_TEXT.weighing.perTask}`, "", weighing.tasksIntroNl, "", ...table([...REPORT_TEXT.weighing.taskColumns], weighing.tasks.map((row) => [esc(row.taskNl), ...row.counts.map(String)]), [1, 2, 3]), "");
    lines.push(`### ${REPORT_TEXT.weighing.perGroup}`, "", REPORT_TEXT.weighing.perGroupIntro, "", ...bullets(REPORT_TEXT.weighing.consequences.map((meaning, index) => `${REPORT_TEXT.weighing.columns[index + 1]}: ${meaning}`)), "", REPORT_TEXT.weighing.perGroupNote, "");
    lines.push(...table([...REPORT_TEXT.weighing.columns], weighing.groups.map((row) => [row.groupNl, String(row.cannot), String(row.detour), String(row.effort), row.open === null ? "" : String(row.open)]), [1, 2, 3, 4]), "");
  } else if (grouping) {
    lines.push("### Zwaarste gebreken", "");
    const top = grouping.derived.topIds.map((id) => defects.get(id)!);
    if (top.length === 0) lines.push("Er zijn geen gebreken.", "");
    else lines.push(...table(["Gebrek", "Criterium", "Ernst", "Pagina's"], top.map((defect) => [`[${esc(defect.titleNl)}](#${defect.id})`, `${defect.mainCriterion}${alsoText(defect)}`, defect.severity, grouping.derived.pagesNl[defect.id]!])), "", grouping.derived.topNoteNl, "");
  } else {
    lines.push("### Zwaarste bevindingen", "");
    const top = topFindings(evaluation);
    if (top.length === 0) lines.push("Er zijn geen bevindingen.", "");
    else lines.push(...table(["Bevinding", "Criterium", "Ernst", "Pagina's"], top.map((finding) => [`${findingLink(finding)} ${esc(finding.titleNl)}`, finding.criterion, finding.severity, esc(finding.pagesAffected)])), "", derived.topFindingsNoteNl, "");
  }
  lines.push("### Wat betekent dit", "", derived.meaningNl.join("\n\n"), "");

  begin("about");
  if (evaluation.site.descriptionNl) {
    section("Over deze website");
    lines.push(...evaluation.site.descriptionNl.split(/\n\s*\n/).flatMap((paragraph) => [esc(paragraph), ""]));
  }

  begin("whatNext");
  section("Wat nu");
  lines.push(REPORT_TEXT.todoIntro, "");
  lines.push("### Oplossen", "");
  if (derived.todo.person.length > 0) {
    lines.push(`**${REPORT_TEXT.personFailed}**`, "", REPORT_TEXT.personFailedIntro, "");
    lines.push(...bullets(derived.todo.person.map((item) => `[${item.criterion} ${esc(evaluation.criteria.find((entry) => entry.id === item.criterion)!.titleNl)}](#${criterionAnchor(item.criterion)}): ${esc(item.textNl)}`)), "");
  }
  if (derived.todo.fix.length === 0) lines.push("Er zijn geen bevindingen om op te lossen.", "");
  else if (grouping) {
    lines.push(REPORT_TEXT.defectIntro, "", REPORT_TEXT.adviceNote, "");
    for (const group of grouping.derived.fix) {
      lines.push(`**${group.owner.charAt(0).toUpperCase()}${group.owner.slice(1)}**`, "");
      for (const defect of group.defectIds.map((id) => defects.get(id)!)) {
        lines.push(`- <a id="${defect.id}"></a>${defect.severity}: **${esc(defect.titleNl)}** (${defect.id})`);
        lines.push(`  - ${REPORT_TEXT.defect.main} ${defect.mainCriterion}${alsoText(defect)}. Pagina's: ${grouping.derived.pagesNl[defect.id]!.replace(/\.$/, "")}.`);
        const weighed = derived.weighing?.ofDefect[defect.id];
        if (weighed) lines.push(`  - ${esc(weighed.whoNl)}`);
        if (weighed?.taskNl) lines.push(`  - ${REPORT_TEXT.weighing.task}: ${esc(weighed.taskNl)}`);
        lines.push(`  - ${defect.findingIds.length === 1 ? "Bevinding" : "Bevindingen"}: ${defect.findingIds.map((id) => `[${id}](#${id})`).join(", ")}`);
      }
      lines.push("");
    }
  } else {
    lines.push(REPORT_TEXT.fixIntro, "", REPORT_TEXT.adviceNote, "");
    for (const group of derived.todo.fix) {
      lines.push(`**${group.owner.charAt(0).toUpperCase()}${group.owner.slice(1)}**`, "");
      lines.push(...bullets(group.findingIds.map((id) => findings.find((finding) => finding.id === id)!).map((finding) => `${finding.severity}: ${findingLink(finding)} ${esc(finding.titleNl)} (${finding.criterion})`)), "");
    }
  }
  if (derived.todo.vendor && derived.todo.vendor.elements.length > 0) {
    lines.push(`### Raakt een component van ${esc(derived.todo.vendor.nameNl)}`, "", REPORT_TEXT.vendorIntro, "");
    lines.push(...bullets(derived.todo.vendor.elements.map((element) => `${code(element.tag)}: ${element.findingIds.map((id) => `[${id}](#${id})`).join(", ")}`)), "");
  }
  lines.push("### Nog uitzoeken", "");
  const open = derived.todo.investigate;
  if (open.owner.length + open.toCheck.length + (open.notSent?.items.length ?? 0) + open.unreachable.length + open.unsorted.length + open.toolbox.length === 0) lines.push("Er zijn geen open punten.", "");
  else {
    lines.push(REPORT_TEXT.investigateIntro, "");
    const head = (item: { criterion: string; outcomeNl: string; anchor: boolean }): string => {
      const criterion = evaluation.criteria.find((entry) => entry.id === item.criterion)!;
      return `- ${item.anchor ? `<a id="${openAnchor(criterion.id)}"></a>` : ""}[${criterion.id} ${esc(criterion.titleNl)}](#${criterionAnchor(criterion.id)}) (${item.outcomeNl})`;
    };
    const groups: [string, string[], OpenGroup[]][] = [
      [REPORT_TEXT.investigate.owner, [REPORT_TEXT.investigate.ownerIntro], open.owner],
      [REPORT_TEXT.investigate.toCheck, [REPORT_TEXT.investigate.toCheckIntro], open.toCheck],
      ...(open.notSent ? [[open.notSent.headingNl ?? REPORT_TEXT.investigate.notSent, [open.notSent.introNl ?? REPORT_TEXT.investigate.notSentIntro, `${open.notSent.declarationNl} ${code(open.notSent.flags)}`, esc(open.notSent.originNl)], open.notSent.items] as [string, string[], OpenGroup[]]] : []),
      [REPORT_TEXT.investigate.unreachable, [REPORT_TEXT.investigate.unreachableIntro], open.unreachable],
      [REPORT_TEXT.investigate.unsorted, [REPORT_TEXT.investigate.unsortedIntro], open.unsorted],
    ];
    for (const [title, intro, items] of groups) {
      if (items.length === 0) continue;
      lines.push(`**${title}**`, "", ...intro.flatMap((paragraph) => [paragraph, ""]));
      for (const item of items) lines.push(head(item), ...item.pointsNl.map((text) => `  - ${esc(text)}`));
      lines.push("");
    }
    if (open.toolbox.length > 0) {
      lines.push(`**${REPORT_TEXT.investigate.toolbox}**`, "", REPORT_TEXT.investigate.toolboxIntro, "");
      for (const item of open.toolbox) lines.push(`${head(item)}: ${item.countNl} (${item.kindsNl}), zie [bijlage A](#${appendixAnchor(item.criterion)})${item.coverageNl ? `. ${REPORT_TEXT.measured}: ${esc(item.coverageNl)}` : ""}`);
      lines.push("");
    }
  }

  if (derived.recommendations.length > 0) {
    lines.push(`### ${REPORT_TEXT.recommendations}`, "", REPORT_TEXT.recommendationsIntro, "");
    for (const item of derived.recommendations) {
      const criterion = evaluation.criteria.find((entry) => entry.id === item.criterion)!;
      lines.push(`- <a id="${item.id}"></a>**${esc(item.titleNl)}** (${item.id})`);
      lines.push(`  - Bij [${criterion.id} ${esc(criterion.titleNl)}](#${criterionAnchor(criterion.id)}), aanbeveling ${item.rule} van de procedure.`);
      lines.push(`  - Gezien: ${esc(item.observedNl)}`);
      lines.push(`  - Aanbeveling: ${esc(item.recommendationNl)}`);
      lines.push(`  - Waar: ${item.placesNl.map(esc).join("; ")}`);
    }
    lines.push("");
  }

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

  begin("facts");
  section("Onderzoeksgegevens");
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

  begin("scope");
  section("Scope");
  lines.push("Binnen de scope:", "", ...bullets(evaluation.scope.includedNl.map(esc)), "");
  lines.push("Buiten de scope:", "", ...(evaluation.scope.excludedNl.length > 0 ? bullets(evaluation.scope.excludedNl.map(esc)) : ["Niets uitgesloten."]), "");
  if (derived.scopeFramesNl.length > 0) lines.push(`${REPORT_TEXT.scopeFrames}:`, "", ...bullets(derived.scopeFramesNl.map(esc)), "");

  begin("baseline");
  section("Basisniveau van ondersteuning");
  lines.push("Browsers:", "", ...bullets(evaluation.baseline.browsers.map((browser) => `${esc(browser.name)} ${browser.version ? esc(browser.version) : "(versie onbekend)"}, motor ${esc(browser.engine)}`)), "");
  if (evaluation.baseline.assistiveTechnology.length === 0) lines.push("Hulpsoftware: geen.", "");
  else lines.push("Hulpsoftware:", "", ...bullets(evaluation.baseline.assistiveTechnology.map((tool) => `${esc(tool.name)} ${esc(tool.version)}`)), "");
  const baselineNote = evaluation.baseline.noteNl || (evaluation.baseline.assistiveTechnology.length === 0 ? REPORT_TEXT.noAssistiveTechnology : "");
  if (baselineNote) lines.push(esc(baselineNote), "");
  lines.push(`Technologieën waarop de site steunt: ${evaluation.technologies.map(esc).join(", ")}.`, "");

  begin("sample");
  section("Steekproef");
  lines.push(esc(evaluation.sample.note), "");
  lines.push(
    ...bullets([
      `Werkwijze: ${REPORT_TEXT.sampleMethod[evaluation.sample.method].toLowerCase()}`,
      `Unieke pagina's in de inventaris: ${evaluation.sample.populationSize}`,
      `Onderzochte pagina's: ${evaluation.sample.items.length}`,
      `Seed voor de willekeurige keuze: ${code(evaluation.sample.seed)}`,
    ]),
    "",
  );
  evaluation.sample.items.forEach((item, index) => {
    lines.push(`- **${labels[index]}** ${esc(item.title || "(geen titel)")}, <${item.url}>. Soort: ${REPORT_TEXT.sampleKind[item.kind].toLowerCase()}. Reden: ${esc(item.reason)}.`);
    if (item.aliases.length > 0) lines.push(`  - Dezelfde inhoud staat ook op: ${item.aliases.map((alias) => `<${alias}>`).join(", ")}`);
    const states = evaluation.measuredStates?.[labels[index]!] ?? [];
    if (states.length > 0) lines.push(`  - ${REPORT_TEXT.measuredStates}: ${states.map(esc).join(", ")}`);
  });
  lines.push("");
  if (evaluation.sample.pageTypes) {
    lines.push("### Paginatypen", "", REPORT_TEXT.samplePageTypes, "");
    for (const type of evaluation.sample.pageTypes) lines.push(`- **${esc(type.id)}**${type.descriptionNl ? ` (${esc(type.descriptionNl)})` : ""}: ${type.pages} ${type.pages === 1 ? "pagina" : "pagina's"}, ${type.examined} bekeken: ${esc(type.reasonNl)}.`);
    lines.push("");
  }
  if (derived.documents) {
    lines.push("### Documenten", "", ...bullets(derived.documents.factsNl.map(([name, value]) => `${name}: ${value}`)), "");
    for (const row of derived.documents.rows) lines.push(`- **${row.label}** ${esc(row.title)}, <${row.url}>. Soort: ${row.kindNl}. ${esc(row.statusNl)}. Reden: ${esc(row.reasonNl)}.`);
    lines.push("");
  }

  begin("tools");
  section("Gereedschap");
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
      ...(derived.executive ? [`${REPORT_TEXT.executiveLabel}: ${esc(derived.executive.noteNl)}`] : []),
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

  begin("resultsHead");
  section("Resultaten per criterium");
  begin("results");
  lines.push(REPORT_TEXT.overviewIntro, "");
  lines.push(
    ...table(
      ["Criterium", "Niveau", "Uitkomst", REPORT_TEXT.establishedBy, "Bevindingen"],
      evaluation.criteria.map((criterion) => [`[${criterion.id} ${esc(criterion.titleNl)}](#${criterionAnchor(criterion.id)})`, criterion.level, outcomeText(shownOutcome(criterion)), derived.briefs[criterion.id]!.establishedNl, String(criterion.findings.length)]),
      [4],
    ),
    "",
  );
  const quiet = new Set(derived.quiet);
  const quietCriteria = evaluation.criteria.filter((criterion) => quiet.has(criterion.id));
  if (quietCriteria.length > 0) {
    lines.push(`### ${REPORT_TEXT.quietTitle}`, "", REPORT_TEXT.quietIntro, "");
    lines.push(
      ...table(
        ["Criterium", "Niveau", "Uitkomst", "Toelichting"],
        quietCriteria.map((criterion) => [`<a id="${criterionAnchor(criterion.id)}"></a>[${criterion.id} ${esc(criterion.titleNl)}](#${appendixAnchor(criterion.id)})`, criterion.level, outcomeText(criterion.outcome), esc(criterion.summaryNl)]),
      ),
      "",
    );
  }
  for (const principle of groupCriteria(evaluation.criteria.filter((criterion) => !quiet.has(criterion.id)), 1)) {
    lines.push(`### ${principle.key} ${esc(principle.name)}`, "");
    for (const guideline of groupCriteria(principle.criteria, 2)) {
      lines.push(`#### Richtlijn ${guideline.key} ${esc(guideline.name)}`, "");
      for (const criterion of guideline.criteria) lines.push(...criterionSection(criterion, derived.briefs[criterion.id]!, titles, grouping, derived.chain.verification, pictures));
    }
  }

  begin("byComponent");
  section("Bevindingen per onderdeel");
  if (findings.length === 0) lines.push("Er zijn geen bevindingen.", "");
  else {
    lines.push(REPORT_TEXT.componentIntro, "");
    lines.push(...table(["Onderdeel", "Bevindingen"], findingsByComponent(evaluation).map((group) => [group.component ? esc(group.component) : "Zonder onderdeel", group.findings.map(findingLink).join(", ")])), "");
  }

  begin("byPage");
  section(grouping ? "Gebreken per pagina" : "Bevindingen per pagina");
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

  begin("reliability");
  section("Betrouwbaarheid en beperkingen");
  lines.push(derived.chain.honestNl, "");
  lines.push(`### ${REPORT_TEXT.versionAccuracy}`, "", esc(derived.versionAccuracyNl), "");
  if (derived.chain.stepsNl.length > 0) lines.push("### Werkwijze", "", ...derived.chain.stepsNl.map((step, index) => `${index + 1}. **${step.nameNl}.** ${esc(step.textNl)}`), "");
  lines.push(derived.disagreementNl, "");
  const gate = evaluation.chain?.gate;
  if (gate && gate.acceptedNl.length + gate.limitationsNl.length > 0) lines.push("Wat de bewijspoort heeft vastgesteld:", "", ...bullets([...gate.acceptedNl, ...gate.limitationsNl].map(esc)), "");
  if (grouping) lines.push(grouping.derived.mergeNl, "", grouping.derived.severityNl, "");
  if (derived.generalLimitationsNl.length > 0) lines.push("Beperkingen van dit onderzoek:", "", ...bullets(derived.generalLimitationsNl.map(esc)), "");
  if (derived.procedureLimitations > 0) lines.push(`Bij ${criteriaCount(derived.procedureLimitations)} heeft de procedure een eigen beperking. ${REPORT_TEXT.procedureLimits}`, "");

  if (derived.keyCheck) {
    begin("keyCheck");
    section(derived.keyCheck.titleNl);
    lines.push("Deze site is een testsite van loep: de gebreken erin zijn met opzet aangebracht, en de sleutel noemt ze. Zo staat deze uitkomst ernaast.", "");
    lines.push(...derived.keyCheck.linesNl.map(esc), "");
    lines.push(`De sleutel staat in ${code(derived.keyCheck.referenceNl)}.`, "");
  }

  begin("appendixA");
  section("Bijlage A: onderbouwing per criterium");
  lines.push(REPORT_TEXT.appendixIntro, "");
  for (const criterion of evaluation.criteria) lines.push(...appendixEntry(criterion, derived.briefs[criterion.id]!, derived.chain, quiet.has(criterion.id)));

  begin("appendixB");
  section("Bijlage B: herleidbaarheid");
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
