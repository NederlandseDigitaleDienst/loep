import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, readJson, sha256, sha256File } from "./canonical.ts";
import { addressOf, readMatches, readRequestProblems, type ReadRequest } from "./reads.ts";
import { TERM_SERVICES } from "./searchbody.ts";
import { SEARCH_FALLBACK, SEARCH_NONE, SEARCH_TERM_FORM } from "./searchterm.ts";
import { requestVerdict, type SendRefusal, type SentWrite } from "./sendrefusals.ts";
import type { WritePermission } from "./writes.ts";

/**
 * The site model: what an exploring agent found out about a site before anything is
 * measured. Which pages share a type, what lies over a page and how to close it, which
 * parts only show after an action and how to open them, and which frames are whose.
 * Every way of getting somewhere is a saved state of the session (a recipe), and every
 * claim that something opened or closed is a condition a script can check.
 */
export const SITE_MODEL_VERSION = 1;

export const POSTCONDITION_KINDS = ["gone", "not-covering", "visible", "expanded", "dialog-open", "text-visible", "url-contains", "value"] as const;
export type PostconditionKind = (typeof POSTCONDITION_KINDS)[number];

/**
 * - gone: no visible element matches `selector`
 * - not-covering: what matches `selector` covers less than a small share of the window
 * - visible: a visible element matches `selector`
 * - expanded: an element matching `selector` has aria-expanded="true", or is an open <details>
 * - dialog-open: a dialog is visible (one matching `selector`, when given)
 * - text-visible: `text` is part of the visible text of the page
 * - url-contains: the address of the page contains `text`
 * - value: a field matching `selector` has a value; with `text`, that value
 *
 * With `frame` the condition is checked in the document of that embedded frame instead of the page around it.
 * `{{searchTerm}}` in `text` stands for the search term of the run (see `fillSearchTerm`), so a
 * recipe that searches keeps working when another run searches for another word.
 */
export interface Postcondition {
  kind: PostconditionKind;
  selector?: string;
  text?: string;
  /** Address of an embedded frame, as `frames` has it. */
  frame?: string;
}

export interface PageType {
  id: string;
  descriptionNl: string;
  /** The page the explorer looked at for this type; one of `pages`. */
  representative: string;
  pages: string[];
}

export const BLOCKER_KINDS = ["cookie-banner", "modal", "overlay", "other"] as const;

export interface Blocker {
  id: string;
  kind: (typeof BLOCKER_KINDS)[number];
  descriptionNl: string;
  /** Name of the saved state that dismisses it: only the steps needed for that, from a clean page. */
  recipe: string;
  /**
   * For a notice that only comes up once the visitor did something, such as a first click or key: how many steps at the
   * start of the recipe call it up. The steps after those close it. Absent when it is there on a fresh page.
   */
  triggerSteps?: number;
  postcondition: Postcondition;
}

export const COMPONENT_TYPES = ["menu", "submenu", "dialog", "accordion", "tabs", "carousel", "form", "player", "search", "chat", "tooltip", "other"] as const;

export interface ViewportCondition {
  /** The component only exists at or below this window width, in CSS pixels. */
  maxWidth?: number;
  /** The component only exists at or above this window width. */
  minWidth?: number;
}

export interface Component {
  id: string;
  type: (typeof COMPONENT_TYPES)[number];
  descriptionNl: string;
  /**
   * Ids of the page types it occurs on. In site.json it may also be "all" (`ALL_PAGE_TYPES`): a
   * part on every page, such as a menu button on a narrow screen. Reading the model turns that
   * into the list of every page type and sets `siteWide`.
   */
  pageTypes: string[];
  /** Set when reading the model: site.json says the component is on every page type. */
  siteWide?: boolean;
  viewport: ViewportCondition | null;
  /** Name of the saved state in which it is open; null when the explorer could not open it. */
  recipe: string | null;
  postcondition: Postcondition | null;
  /** Required without a recipe: what was tried and why it did not open. */
  notOpenedNl?: string;
  /** Requests the component needs that an evaluation never sends or may not send: a write request, or a host outside the run. */
  blockedRequests?: BlockedRequest[];
  /** For a component that is an embedded window with something to operate: the address of that window, as `frames` has it. */
  frame?: string;
  /** For a part that sends something: the address it sends to, with `*` for what changes per connection or session (see `sendsToProblems`). */
  sendsTo?: string;
}

export interface BlockedRequest {
  method: string;
  /** Host and path, without query. */
  address: string;
}

export const CONTENT_KINDS = ["video", "audio", "moving", "map", "other"] as const;

/** Content that is there without any action and that a judge has to know about: a player, a block that changes by itself. */
export interface PresentContent {
  id: string;
  kind: (typeof CONTENT_KINDS)[number];
  descriptionNl: string;
  pageTypes: string[];
}

export interface Process {
  id: string;
  descriptionNl: string;
  /** Name of the saved state at the end of the process: a search done, a form filled in but not sent. */
  recipe: string;
  postcondition: Postcondition;
  /** For a process that sends something: the address it sends to, as a component has it. */
  sendsTo?: string;
}

/**
 * Where a part sends to, as a pattern: `wss://chat.example.nl/ws/kanaal/*` or
 * `https://test.example.nl/api/aanvraag/*`. A `*` stands for one part of the path or one query
 * value that changes per connection or session, such as a token; the rest of the path and query
 * has to be the same. The explorer finds it by opening the part twice and comparing the
 * addresses, and `check-site` checks it the same way. A recording of a send is then looked up by
 * the pattern instead of by a rule that guesses which part of an address is a token (see
 * `socketRecordings`).
 */
const SENDS_TO_PROTOCOLS = ["ws:", "wss:", "http:", "https:"];

/** The http(s) twin of a socket address: the origin a socket and a page share. */
export function httpTwin(url: URL): URL {
  const twin = new URL(url.href);
  if (twin.protocol === "ws:") twin.protocol = "http:";
  if (twin.protocol === "wss:") twin.protocol = "https:";
  return twin;
}

/** Whether an address or pattern is a socket or a request over HTTP. */
export const connectionKind = (url: string): "websocket" | "http" => (/^wss?:/i.test(url) ? "websocket" : "http");

/** What is wrong with a pattern for `sendsTo`, in Dutch, for the explorer: empty when it is a narrow address with a `*` only where it may be. */
export function sendsToProblems(value: unknown, where: string): string[] {
  if (typeof value !== "string" || !value.trim()) return [`${where}: sendsTo is het adres waar het onderdeel naartoe verstuurt, als tekst, met * voor wat per verbinding verandert (bijvoorbeeld wss://chat.example.nl/ws/kanaal/*)`];
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return [`${where}: sendsTo "${value.slice(0, 120)}" is geen adres; een * mag alleen in het pad of de query staan, niet in de host`];
  }
  if (/\*|%2a/i.test(url.host)) return [`${where}: sendsTo "${value.slice(0, 120)}" heeft een * in de host; een * mag alleen in het pad of de query staan, niet in de host`];
  if (!SENDS_TO_PROTOCOLS.includes(url.protocol)) return [`${where}: sendsTo begint met ${url.protocol}; alleen ws://, wss://, http:// en https:// kunnen iets versturen`];
  if (url.hash || value.includes("#")) return [`${where}: sendsTo heeft geen anker (#)`];
  // A pattern that every address of the origin falls under says nothing about which part sent: one fixed part of the path at least.
  if (!url.pathname.split("/").some((segment) => segment !== "" && !segment.includes("*"))) return [`${where}: sendsTo "${value}" past op elk adres van ${httpTwin(url).origin}; geef het pad met ten minste één vast deel, en een * alleen voor wat per verbinding of sessie verandert (bijvoorbeeld ${url.protocol}//${url.host}/ws/kanaal/*)`];
  return [];
}

/** Whether an address falls under a `sendsTo` pattern: the same kind of connection and origin, and the same path and query, a `*` standing for one part that is not empty. */
export function sendsToMatches(pattern: string, address: string): boolean {
  try {
    if (connectionKind(pattern) !== connectionKind(address)) return false;
    const wanted = httpTwin(new URL(pattern));
    const actual = httpTwin(new URL(address));
    if (wanted.origin !== actual.origin) return false;
    const glob = `${wanted.pathname}${wanted.search}`.split("*").map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[^/?#&=]+");
    return new RegExp(`^${glob}$`).test(`${actual.pathname}${actual.search}`);
  } catch {
    return false;
  }
}

/**
 * What an embedded frame is, by who has a say over it. That decides whether it is part of what
 * is evaluated:
 *
 * - own-content: content of the organisation itself, in a player of its own or one it chose. Counts.
 * - vendor-component: a part the organisation chose from a vendor, such as a captcha, a chat or a payment screen. Counts; the vendor is the one to repair it.
 * - outside-control: content the organisation has no say over. Exempt: it is named and kept out of the verdict.
 * - map: a map of which the essential, such as an address, also stands on the page as text. Exempt.
 * - no-content: machinery that shows a visitor nothing, such as a measuring pixel or an empty helper frame. Nothing to evaluate.
 */
export const FRAME_CLASSES = ["own-content", "vendor-component", "outside-control", "map", "no-content"] as const;
export type FrameClass = (typeof FRAME_CLASSES)[number];

export interface FrameStanding {
  /** Whether what is in the frame is evaluated as part of the page. */
  counts: boolean;
  /** The class in the words of the report. */
  labelNl: string;
  /** What that means for the evaluation, in the words of the report. */
  standingNl: string;
  /** Who repairs a defect in it, when that is not the organisation. */
  owner: "leverancier" | null;
}

export const FRAME_STANDING: Record<FrameClass, FrameStanding> = {
  "own-content": { counts: true, labelNl: "eigen inhoud in een eigen of gekozen speler", standingNl: "Telt mee in het onderzoek", owner: null },
  "vendor-component": { counts: true, labelNl: "gekozen onderdeel van een leverancier", standingNl: "Telt mee in het onderzoek; herstel ligt bij de leverancier", owner: "leverancier" },
  "outside-control": { counts: false, labelNl: "inhoud waar de organisatie geen zeggenschap over heeft", standingNl: "Uitgezonderd: benoemd en buiten het oordeel gehouden", owner: null },
  map: { counts: false, labelNl: "kaart waarvan het wezenlijke ook als tekst op de pagina staat", standingNl: "Uitgezonderd: benoemd en buiten het oordeel gehouden", owner: null },
  "no-content": { counts: false, labelNl: "techniek die de bezoeker niets toont", standingNl: "Er is niets in te onderzoeken", owner: null },
};

/**
 * The classes of a site model from before frames were told apart by who has a say over them.
 * Such a model is still read, with what its classes meant then. It is not accepted again: an
 * earlier class does not say which of the present ones it is.
 */
const EARLIER_STANDING: Record<string, FrameStanding> = {
  own: { counts: true, labelNl: "inhoud van de site zelf", standingNl: "Telt mee in het onderzoek", owner: null },
  embedded: { counts: true, labelNl: "inhoud van een andere partij", standingNl: "Telt mee in het onderzoek", owner: null },
  "third-party": { counts: false, labelNl: "techniek van een andere partij", standingNl: "Telt niet mee in het onderzoek", owner: null },
};

export function frameStanding(frame: { class: string }): FrameStanding {
  return FRAME_STANDING[frame.class as FrameClass] ?? EARLIER_STANDING[frame.class] ?? { counts: false, labelNl: `onbekende soort "${frame.class}"`, standingNl: "Telt niet mee in het onderzoek", owner: null };
}

export interface FrameEntry {
  /** Origin and path of the frame, without query: copies that differ only in their query are one frame. */
  address: string;
  class: FrameClass;
  descriptionNl: string;
  /** Why it is of this class, in plain words, for whoever signs the report. Absent in models from before this was asked. */
  reasonNl?: string;
  /** Set by a person who decided the class, against or in place of the explorer: who that is, by role. */
  decidedBy?: string;
}

/** A gap the evidence gate reports that the explorer confirmed as a property of the site, not of the collecting. */
export interface AcceptedGap {
  check: string;
  /** Address of the page the gap is on. */
  page: string;
  /** Id of the component the gap is about. Required for `component-not-opened-on-page-type`, and only allowed there. */
  component?: string;
  /** Id of the state the gap is about. Required for `review-state`, and only allowed there. */
  state?: string;
  reasonNl: string;
  /** Id of the session observation that shows it. */
  observation: string;
  /** Who decided it is how the site is. The explorer writes "verkenner"; only a person who decided it writes "persoon", by hand. */
  decidedBy: AcceptedGapDecider;
}

/** Who can decide that a gap is a property of the site. */
export const ACCEPTED_GAP_DECIDERS = ["verkenner", "persoon"] as const;
export type AcceptedGapDecider = (typeof ACCEPTED_GAP_DECIDERS)[number];

/** The check that refuses a component that did not open on one of its page types: the gate after the sweep, `check-site` before it. */
export const NOT_OPENED_ON_PAGE_TYPE = "component-not-opened-on-page-type";
/** The check of `check-site` for what only comes over a page after the first key or click of a visitor. */
export const LATE_LAYER = "late-layer";
/** The gap of the gate when the review sees a part on a sheet that the site model does not have. */
export const REVIEW_MISSING = "review-missing";

/** The check for a state picture that the review of the gate rejected. */
export const REVIEW_STATE_CHECK = "review-state";

/** The check that lays what there is to operate next to the model, in the gate and in `check-site`. An accepted gap of it holds only for a carousel: a counted control is a part of the site, not a property of it. */
export const MODEL_COVERS_CONTROLS = "model-covers-controls";

/** How `replaySteps` says that a step did not find its element, and that the steps ran but the postcondition does not hold. */
export const STEP_NOT_FOUND_NL = "vond het element niet terug";
export const POSTCONDITION_NOT_HELD_NL = "na de stappen geldt de postconditie niet";

/**
 * The entry of the model that accepts a gap. For a component that did not open on a page type
 * only an entry that names that component: an entry without one matches nothing. The same for
 * a rejected state picture and its state. For what there is to operate only a carousel: what the
 * code took for one may be a row of pictures that does not change, while a form or a button is
 * there to be captured (`kind` is the kind of the counted group). Nor does an entry that does not
 * say who decided it. A gap that is `personOnly` the explorer cannot accept: most of the sample was not measured.
 */
export function acceptedGapFor(model: Pick<SiteModel, "acceptedGaps"> | null | undefined, gap: { check: string; page: string | null; component?: string | undefined; state?: string | undefined; kind?: unknown; personOnly?: boolean | undefined }): AcceptedGap | undefined {
  if (gap.check === MODEL_COVERS_CONTROLS && gap.kind !== "carousel") return undefined;
  return (model?.acceptedGaps ?? []).find((entry) => entry.check === gap.check && entry.page === gap.page && ACCEPTED_GAP_DECIDERS.includes(entry.decidedBy) && (!gap.personOnly || entry.decidedBy === "persoon") && (gap.check !== NOT_OPENED_ON_PAGE_TYPE || (entry.component !== undefined && entry.component === gap.component)) && (gap.check !== REVIEW_STATE_CHECK || (entry.state !== undefined && entry.state === gap.state)));
}

/**
 * What to do about a component that did not open on a page type, by why it did not. Only a step
 * that did not find its element can mean that the component is not on that page type.
 */
export function notOpenedAdviceNl(reasonNl: string | null): string {
  if (reasonNl?.startsWith(POSTCONDITION_NOT_HELD_NL)) return "De stappen vonden hun element op dit paginatype: maak het recept of de postconditie geldig op elk paginatype van het onderdeel.";
  if (reasonNl !== null && /^stap \d+ \(/.test(reasonNl) && reasonNl.includes(STEP_NOT_FOUND_NL)) return "Ga eerst na of het onderdeel op dit paginatype staat. Staat het er, maak het recept dan geldig op elk paginatype van het onderdeel. Haal het paginatype alleen uit pageTypes van het onderdeel als het onderdeel er echt niet staat.";
  return "Maak het recept en de postconditie geldig op elk paginatype van het onderdeel.";
}

export interface SiteModel {
  version: number;
  baseUrl: string;
  /**
   * What kind of website this is, for a reader who has never seen it: whose it is, who uses
   * it, what a visitor can do there and what stands out for an evaluation. Facts the explorer
   * saw, no judgement. Absent in models from before this was asked.
   */
  descriptionNl?: string;
  pageTypes: PageType[];
  blockers: Blocker[];
  components: Component[];
  processes: Process[];
  /** Players and self-moving content that show without an action. Absent in models from before this was asked. */
  content?: PresentContent[];
  frames: FrameEntry[];
  /** What the explorer saw but could not open or classify, in free text. */
  notesNl: string[];
  acceptedGaps?: AcceptedGap[];
  /**
   * Requests that only read although they are a POST, such as a question to a search service.
   * Let through once `check-site` passed the model; every other write stays held back. Absent in models from before this was asked.
   */
  readRequests?: ReadRequest[];
  /**
   * Another search term than the one the inventory chose, when that one finds nothing on the
   * site's own search: a word that stands in the text of `page`, a page of the inventory.
   * `check-site` loads the page and checks it. Absent: the term of the inventory.
   */
  searchTerm?: { term: string; page: string };
}

/** What the validator needs to know about the run the model belongs to. */
export interface ModelContext {
  /** Addresses of the pages of the site itself, as the inventory recorded them. */
  pages: string[];
  /** Addresses of the frames the inventory found, with their query. */
  frames: string[];
  /** Names of the saved states in the run, with the window width each starts at. */
  recipes: Record<string, { width: number; steps: number; url: string }>;
  /** Ids of session observations that exist; null when not checked. */
  observations?: Set<string> | null;
  /** Per page address: how many audio and video elements the inventory counted there. Absent when not checked. */
  media?: Record<string, { audio: number; video: number }>;
  /** Per observation that a read request names: the requests it held back or let through as a read. Absent when not checked. */
  requestsSeen?: Record<string, { method: string; url: string; /** The search services whose form loep recognised in the body. */ search?: string[] }[]>;
  /** Per observation that an accepted gap of `review-missing` names: the page a look command that succeeded looked at, else null. Absent when not checked. */
  looksSeen?: Record<string, string | null>;
  /**
   * The right of the run to send, from its manifest; null when it has none. Absent when not
   * checked. A blocked request to an origin the run may send to is not a reason a component
   * cannot be examined, unless the observations show it was held back for the budget or the
   * boundary; then the model names a rule that no longer holds (#724).
   */
  writes?: WritePermission | null;
  /**
   * The refusals of writes to an origin the run may send to, from the observations of the run
   * (see `sendRefusalsOf`). A granted request whose refusal names only the method is from
   * before the right, and the model may not keep it in `blockedRequests`. Absent when not checked.
   */
  sendRefusals?: readonly SendRefusal[];
  /**
   * The writes the run sent, from its log, as `requestVerdict` needs them: a request in
   * `blockedRequests` that the log shows went through is no rule of the model, also when the
   * observations of the round that made the model are not in this run any more. Absent when not checked.
   */
  writesSent?: readonly SentWrite[];
  /**
   * Per page address: the HTTP status the inventory got (null when the page did not answer), the
   * fingerprint of what it showed and its title. Absent when not checked.
   */
  answers?: Record<string, { status: number | null; contentHash?: string; title?: string }>;
  /** The addresses the inventory asked for to see the page for a missing address. Absent when not checked. */
  notFoundProbes?: readonly string[];
}

const ID = /^[a-z0-9][a-z0-9-]{0,40}$/;

/**
 * Statuses that say the site was busy at that moment, not what the page is, as the guard of a
 * session takes them (`BUSY_STATUS` in session/safety.ts), and 599, the refusal of loep itself
 * (a 502 can also be the proxy of loep that got no answer): such a page is neither an error page
 * nor an ordinary one when page types are checked.
 */
const MOMENTARY_STATUSES = new Set([429, 502, 503, 504, 599]);

/**
 * Whether a status is that of an error page (4xx or 5xx). Null when it says nothing about the
 * page: no answer, or a site that was busy. A site that answers a missing address with 200 shows
 * its error page with an ordinary status; only the explorer can tell, so that is not judged here.
 */
export function isErrorStatus(status: number | null | undefined): boolean | null {
  if (status === null || status === undefined || MOMENTARY_STATUSES.has(status)) return null;
  return status >= 400;
}

// A description or id that says the page type is the page for an address that does not exist.
const SAYS_ERROR_PAGE = /\b(404|410|niet[- ]gevonden|foutpagina|not[- ]found|error[- ]page)\b|\b(adres|pagina)\b[^.]{0,40}\b(niet bestaat|bestaat niet)\b/i;

const PAGES_NAMED = 20;
const andNl = (items: string[]): string => (items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} en ${items.at(-1)}`);
const pagesNl = (pages: string[]): string => (pages.length <= PAGES_NAMED ? andNl(pages) : `${pages.slice(0, PAGES_NAMED).join(", ")} en nog ${pages.length - PAGES_NAMED} andere (zie inventory.json)`);

/**
 * Error pages and ordinary pages in one page type: the sweep measures a few pages of a type, so
 * the components on the others would silently not be measured (#947). A page with an ordinary
 * status that shows what an error page of the type shows, by its content or its title (a
 * `/404.html` that answers 200), is that error page at another address. Also refused: a type
 * that calls itself the error page while it holds neither a page with an error status nor the
 * page for a missing address. Returns the problems in Dutch, for the explorer.
 */
export function errorPageProblems(pageTypes: readonly { id: string; descriptionNl: string; pages: readonly string[] }[], context: Pick<ModelContext, "answers" | "notFoundProbes">): string[] {
  if (context.answers === undefined) return [];
  const answers = context.answers;
  const probes = context.notFoundProbes ?? [];
  const statusOf = (page: string): number | null => answers[page]?.status ?? null;
  const titleOf = (page: string): string => answers[page]?.title?.trim() ?? "";
  // Titles the error pages of this site show, wherever they stand: a page with an ordinary status
  // and such a title, or a title that says so, is a soft error page and may have a type of its own.
  const siteErrorTitles = new Set(Object.keys(answers).filter((page) => isErrorStatus(statusOf(page)) === true || probes.includes(page)).map(titleOf).filter(Boolean));
  const looksLikeErrorPage = (page: string): boolean => titleOf(page) !== "" && (siteErrorTitles.has(titleOf(page)) || SAYS_ERROR_PAGE.test(titleOf(page)));
  const problems: string[] = [];
  for (const type of pageTypes) {
    const errors = type.pages.filter((page) => isErrorStatus(statusOf(page)) === true);
    const errorContent = new Set(errors.flatMap((page) => answers[page]?.contentHash || []));
    const errorTitles = new Set(errors.flatMap((page) => answers[page]?.title?.trim() || []));
    const sameAsError = (page: string): boolean => Boolean((answers[page]?.contentHash && errorContent.has(answers[page].contentHash)) || (answers[page]?.title?.trim() && errorTitles.has(answers[page].title.trim())));
    const ordinary = type.pages.filter((page) => isErrorStatus(statusOf(page)) === false && !sameAsError(page));
    if (ordinary.length === 0) continue;
    const ordinaryNl = (pages: string[]): string => {
      const statuses = [...new Set(pages.map(statusOf))];
      return statuses.length === 1
        ? `${pages.length === 1 ? `De pagina ${pages[0]} gaf` : `Deze ${pages.length} pagina's gaven`} status ${statuses[0]}${pages.length === 1 ? "" : `: ${pagesNl(pages)}`}.`
        : `${pages.length === 1 ? "Deze pagina gaf" : `Deze ${pages.length} pagina's gaven`} geen foutstatus: ${pagesNl(pages.map((page) => `${page} (status ${statusOf(page)})`))}.`;
    };
    // In a type that holds no error page, a page that looks like one by its title is not misnamed.
    const misnamed = ordinary.filter((page) => !looksLikeErrorPage(page));
    if (errors.length > 0) {
      const errorNl = andNl(errors.map((page) => `${page}${probes.includes(page) ? ", de pagina die de site toont voor een adres dat niet bestaat," : ""} met status ${statusOf(page)}`));
      problems.push(
        `Paginatype "${type.id}" zet foutpagina's en gewone pagina's bij elkaar. ${errors.length === 1 ? "De foutpagina is" : "De foutpagina's zijn"} ${errorNl}. ${ordinaryNl(ordinary)} Een foutpagina krijgt een eigen paginatype, want de veegronde meet van elk type maar een paar pagina's en de onderdelen op de andere pagina's worden dan niet gemeten. Deel de gewone pagina's in naar wat er op staat, en open er een paar voordat je ze indeelt: pagina's met dezelfde bouwstenen kunnen heel andere onderdelen hebben.`,
      );
    } else if (!type.pages.some((page) => probes.includes(page)) && misnamed.length > 0 && (SAYS_ERROR_PAGE.test(type.descriptionNl) || SAYS_ERROR_PAGE.test(type.id))) {
      const probeNl = probes.length > 0 ? ` (in deze run ${andNl([...probes])})` : "";
      problems.push(
        `Paginatype "${type.id}" is volgens zijn naam of beschrijving een foutpagina, maar het heeft geen pagina met een foutstatus en niet de pagina voor een adres dat niet bestaat${probeNl}. ${ordinaryNl(misnamed)} Deel deze pagina's in naar wat er op staat, of beschrijf het type zoals de pagina's werkelijk zijn. Toont een van deze pagina's echt de foutpagina van de site, zet haar dan in het paginatype van de pagina voor een adres dat niet bestaat.`,
      );
    }
  }
  return problems;
}

/** What `pageTypes` of a component says in site.json when the component is on every page. */
export const ALL_PAGE_TYPES = "all";

/** How many page types `check-site` opens a component on that stands on every page. The sweep opens it on all of them. */
export const SITE_WIDE_CHECKED_PAGE_TYPES = 3;

/**
 * The model with `{{searchTerm}}` in the text of each postcondition replaced by the search term of
 * the run; in `url-contains` as the address writes it.
 */
export function fillSearchTerm(model: SiteModel, term: string): SiteModel {
  const fill = <T extends { postcondition: Postcondition | null }>(entry: T): T => {
    const post = entry.postcondition;
    if (!post || typeof post.text !== "string" || !post.text.includes(SEARCH_TERM_PLACEHOLDER)) return entry;
    return { ...entry, postcondition: { ...post, text: post.text.replaceAll(SEARCH_TERM_PLACEHOLDER, post.kind === "url-contains" ? encodeURIComponent(term) : term) } };
  };
  // A model that is no valid model yet (the validator says why) is left as it is.
  if (!Array.isArray(model.blockers) || !Array.isArray(model.components) || !Array.isArray(model.processes)) return model;
  return { ...model, blockers: model.blockers.map(fill), components: model.components.map(fill), processes: model.processes.map(fill) };
}

/**
 * For a recipe that types the search term of the run and whose postcondition did not hold: when
 * the text of the postcondition does not contain that term, it may name the term of an earlier run.
 * Null when that cannot be the reason.
 */
export function literalSearchTermNl(steps: readonly { command: string; args: string[] }[], post: Postcondition, term: string): string | null {
  if (!steps.some((step) => step.command === "type" && step.args[0] === "search") || typeof post.text !== "string") return null;
  const text = post.text.toLowerCase();
  if (text.includes(term.toLowerCase()) || text.includes(encodeURIComponent(term).toLowerCase())) return null;
  return `Het recept typt de zoekterm van deze run ("${term}"), maar de postconditie noemt die niet. Staat er een zoekterm van een eerdere run letterlijk in, schrijf daar dan ${SEARCH_TERM_PLACEHOLDER}: de controle vult de term van de run in. Laat ook een telling als "1 resultaat" of "2 resultaten" weg; die hangt af van het aantal treffers.`;
}

/** A model as the commands read it: every component on its page types, and the search term of the run in the postconditions. */
const asRead = (runDir: string, model: SiteModel): SiteModel => fillSearchTerm(expandSiteWide(model), searchTermForRun(runDir));

/**
 * The model as the commands use it: a component with `"pageTypes": "all"` gets the list of every
 * page type, and `siteWide` so that what has to know (the sheets of the gate) still knows.
 */
export function expandSiteWide(model: SiteModel): SiteModel {
  if (!Array.isArray(model.components) || !model.components.some((component) => (component.pageTypes as unknown) === ALL_PAGE_TYPES)) return model;
  const all = (Array.isArray(model.pageTypes) ? model.pageTypes : []).map((type) => type.id);
  const components = model.components.map((component) => ((component.pageTypes as unknown) === ALL_PAGE_TYPES ? { ...component, pageTypes: [...all], siteWide: true } : component));
  return { ...model, components };
}

/**
 * The page types `check-site` opens a component on: all of them, or for a component on every page
 * a few, spread over the list, so that one that is missing somewhere is likely to show.
 */
export function pageTypesToCheck(component: Pick<Component, "pageTypes" | "siteWide">): string[] {
  const types = component.pageTypes;
  if (!component.siteWide || types.length <= SITE_WIDE_CHECKED_PAGE_TYPES) return types;
  const picked = new Set<string>();
  for (let index = 0; index < SITE_WIDE_CHECKED_PAGE_TYPES; index++) picked.add(types[Math.round((index * (types.length - 1)) / (SITE_WIDE_CHECKED_PAGE_TYPES - 1))]!);
  return types.filter((type) => picked.has(type));
}

/**
 * The page type a page belongs to: the one that lists its address, or else one that lists the
 * same page without query and anchor, such as `zoeken.html` for `zoeken.html?q=gemeente`.
 */
export function pageTypeOf(model: Pick<SiteModel, "pageTypes">, url: string): string | null {
  return model.pageTypes.find((type) => type.pages.includes(url))?.id ?? model.pageTypes.find((type) => type.pages.some((page) => addressOf(page) === addressOf(url)))?.id ?? null;
}

/** Origin and path of a frame: the part of its address that says which frame it is. */
export function frameAddress(url: string): string {
  const parsed = new URL(url);
  return `${parsed.origin}${parsed.pathname}`;
}

export function frameEntry(model: SiteModel, url: string): FrameEntry | null {
  let address: string;
  try {
    address = frameAddress(url);
  } catch {
    return null;
  }
  return model.frames.find((frame) => frame.address === address) ?? null;
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;

/** In the `text` of a postcondition: the search term of the run, filled in when the model is read. */
export const SEARCH_TERM_PLACEHOLDER = "{{searchTerm}}";

function checkPostcondition(value: unknown, where: string, problems: string[]): void {
  if (!isRecord(value)) return void problems.push(`${where}: postcondition ontbreekt of is geen object`);
  if (!POSTCONDITION_KINDS.includes(value.kind as PostconditionKind)) return void problems.push(`${where}: postcondition.kind moet een van ${POSTCONDITION_KINDS.join(", ")} zijn`);
  const kind = value.kind as PostconditionKind;
  const needsSelector = kind === "gone" || kind === "not-covering" || kind === "visible" || kind === "expanded" || kind === "value";
  const needsText = kind === "text-visible" || kind === "url-contains";
  if (needsSelector && !isText(value.selector)) problems.push(`${where}: postcondition "${kind}" vraagt een selector`);
  if (needsText && !isText(value.text)) problems.push(`${where}: postcondition "${kind}" vraagt een text`);
  if (value.selector !== undefined && !isText(value.selector)) problems.push(`${where}: postcondition.selector moet tekst zijn`);
  if (value.frame !== undefined && !isText(value.frame)) problems.push(`${where}: postcondition.frame is het adres van een venster uit frames`);
  for (const key of Object.keys(value)) if (!["kind", "selector", "text", "frame"].includes(key)) problems.push(`${where}: postcondition kent geen veld "${key}"`);
  const other = typeof value.text === "string" ? /\{\{(?!searchTerm\}\})[^}]*\}\}/.exec(value.text)?.[0] : undefined;
  if (other) problems.push(`${where}: postcondition.text noemt ${other}; de enige verwijzing die de controle invult, is ${SEARCH_TERM_PLACEHOLDER}`);
}

/**
 * Check the form of a site model and that it fits the run: every page in exactly one
 * type, every frame classified, every recipe present. Returns the problems, in Dutch,
 * because the explorer reads them. Whether a recipe does what it claims is checked
 * separately, by replaying it.
 */
export function validateSiteModel(value: unknown, context: ModelContext): string[] {
  const problems: string[] = [];
  if (!isRecord(value)) return ["site.json is geen JSON-object"];
  const model = value as Partial<SiteModel> & Record<string, unknown>;
  if (model.version !== SITE_MODEL_VERSION) problems.push(`version moet ${SITE_MODEL_VERSION} zijn`);
  if (!isText(model.baseUrl)) problems.push("baseUrl ontbreekt");
  for (const key of ["pageTypes", "blockers", "components", "processes", "frames", "notesNl"] as const) {
    if (!Array.isArray(model[key])) problems.push(`${key} ontbreekt of is geen lijst (een lege lijst mag)`);
  }
  for (const key of Object.keys(model)) if (!["version", "baseUrl", "descriptionNl", "pageTypes", "blockers", "components", "processes", "content", "frames", "notesNl", "acceptedGaps", "readRequests", "searchTerm"].includes(key)) problems.push(`onbekend veld "${key}"`);
  problems.push(...descriptionProblems(model.descriptionNl));
  if (problems.length > 0) return problems;

  const ids = new Set<string>();
  const checkId = (id: unknown, where: string): void => {
    if (typeof id !== "string" || !ID.test(id)) return void problems.push(`${where}: id moet bestaan uit kleine letters, cijfers en streepjes`);
    if (ids.has(id)) problems.push(`${where}: id "${id}" komt twee keer voor`);
    ids.add(id);
  };
  const checkRecipe = (name: unknown, where: string): { width: number; steps: number; url: string } | null => {
    if (!isText(name)) {
      problems.push(`${where}: recipe ontbreekt`);
      return null;
    }
    const recipe = context.recipes[name];
    if (!recipe) {
      problems.push(`${where}: er is geen bewaarde toestand "${name}" in recipes/; bewaar hem met state save ${name}`);
      return null;
    }
    if (recipe.steps === 0) problems.push(`${where}: toestand "${name}" heeft geen stappen en opent of sluit dus niets`);
    return recipe;
  };

  // Page types: every page of the site in exactly one type.
  const typeIds = new Set<string>();
  const assigned = new Map<string, string>();
  for (const [index, type] of model.pageTypes!.entries()) {
    const where = `pageTypes[${index}]`;
    if (!isRecord(type)) {
      problems.push(`${where} is geen object`);
      continue;
    }
    checkId(type.id, where);
    typeIds.add(String(type.id));
    if (!isText(type.descriptionNl)) problems.push(`${where}: descriptionNl ontbreekt`);
    if (!Array.isArray(type.pages) || type.pages.length === 0) {
      problems.push(`${where}: pages ontbreekt of is leeg`);
      continue;
    }
    if (!type.pages.includes(type.representative)) problems.push(`${where}: representative moet een van de pages zijn`);
    for (const page of type.pages as unknown[]) {
      if (typeof page !== "string" || !context.pages.includes(page)) problems.push(`${where}: "${String(page)}" is geen pagina van deze run (neem het adres letterlijk over uit de opdracht)`);
      else if (assigned.has(page)) problems.push(`${where}: ${page} staat ook in paginatype "${assigned.get(page)}"`);
      else assigned.set(page, String(type.id));
    }
  }
  const unassigned = context.pages.filter((page) => !assigned.has(page));
  if (unassigned.length > 0) problems.push(`${unassigned.length} pagina's staan in geen enkel paginatype: ${unassigned.slice(0, 5).join(", ")}${unassigned.length > 5 ? " ..." : ""}`);
  // Error pages and ordinary pages apart, so the components on the ordinary ones are measured (#947).
  problems.push(...errorPageProblems((model.pageTypes as unknown[]).filter((type): type is PageType => isRecord(type) && typeof type.id === "string" && Array.isArray(type.pages) && type.pages.every((page) => typeof page === "string")).map((type) => ({ ...type, descriptionNl: typeof type.descriptionNl === "string" ? type.descriptionNl : "" })), context));

  for (const [index, blocker] of model.blockers!.entries()) {
    const where = `blockers[${index}]`;
    if (!isRecord(blocker)) {
      problems.push(`${where} is geen object`);
      continue;
    }
    checkId(blocker.id, where);
    if (!BLOCKER_KINDS.includes(blocker.kind as never)) problems.push(`${where}: kind moet een van ${BLOCKER_KINDS.join(", ")} zijn`);
    if (!isText(blocker.descriptionNl)) problems.push(`${where}: descriptionNl ontbreekt`);
    const recipe = checkRecipe(blocker.recipe, where);
    if (blocker.triggerSteps !== undefined) {
      if (!Number.isInteger(blocker.triggerSteps) || (blocker.triggerSteps as number) < 1) problems.push(`${where}: triggerSteps is het aantal stappen aan het begin van het recept dat de melding oproept, een geheel getal vanaf 1; staat de melding er al op een verse pagina, laat het veld dan weg`);
      else if (recipe && recipe.steps > 0 && (blocker.triggerSteps as number) >= recipe.steps) problems.push(`${where}: triggerSteps is ${blocker.triggerSteps} en het recept heeft ${recipe.steps} ${recipe.steps === 1 ? "stap" : "stappen"}; na het oproepen blijft er dan geen stap over om de melding te sluiten`);
    }
    checkPostcondition(blocker.postcondition, where, problems);
  }

  for (const [index, component] of model.components!.entries()) {
    const where = `components[${index}]`;
    if (!isRecord(component)) {
      problems.push(`${where} is geen object`);
      continue;
    }
    checkId(component.id, where);
    if (!COMPONENT_TYPES.includes(component.type as never)) problems.push(`${where}: type moet een van ${COMPONENT_TYPES.join(", ")} zijn`);
    if (!isText(component.descriptionNl)) problems.push(`${where}: descriptionNl ontbreekt`);
    if ((component.pageTypes as unknown) === ALL_PAGE_TYPES) {
      // On every page: nothing to look up.
    } else if (!Array.isArray(component.pageTypes) || component.pageTypes.length === 0) problems.push(`${where}: pageTypes ontbreekt of is leeg (of "${ALL_PAGE_TYPES}" voor een onderdeel dat op elke pagina staat)`);
    else for (const type of component.pageTypes as unknown[]) if (!typeIds.has(String(type))) problems.push(`${where}: paginatype "${String(type)}" bestaat niet${type === "alle" || type === ALL_PAGE_TYPES ? `; staat het onderdeel op elke pagina, schrijf dan "pageTypes": "${ALL_PAGE_TYPES}" zonder lijst` : ""}`);
    const viewport = component.viewport;
    if (viewport !== null && !isRecord(viewport)) problems.push(`${where}: viewport is null of een object met maxWidth of minWidth`);
    if (isRecord(viewport)) {
      for (const [key, limit] of Object.entries(viewport)) {
        if (!["maxWidth", "minWidth"].includes(key) || typeof limit !== "number" || !Number.isInteger(limit) || limit < 200 || limit > 4000) problems.push(`${where}: viewport.${key} moet maxWidth of minWidth zijn, een geheel getal tussen 200 en 4000`);
      }
    }
    if (component.blockedRequests !== undefined && !(Array.isArray(component.blockedRequests) && component.blockedRequests.every((request) => isRecord(request) && isText(request.method) && isText(request.address)))) problems.push(`${where}: blockedRequests is een lijst van { method, address }`);
    // A write request to an origin the run may send to is no rule of the model, unless the observations
    // show the budget, the boundary or the site held it back: a plain refusal is from before the right (#724).
    if (context.writes !== undefined && Array.isArray(component.blockedRequests)) {
      for (const request of component.blockedRequests as unknown[]) {
        if (!isRecord(request) || !isText(request.method) || !isText(request.address)) continue;
        if (["GET", "HEAD"].includes(request.method.toUpperCase())) continue;
        const verdict = requestVerdict(context.writes, context.sendRefusals ?? [], context.writesSent ?? [], request.method, request.address);
        if (!verdict.holds) problems.push(`${where}: onderdeel "${String(component.id)}" noemt ${request.method} ${request.address} onder blockedRequests, maar ${verdict.whyNl}; haal het weg uit blockedRequests`);
      }
    }
    if (component.frame !== undefined && !(model.frames as unknown[]).some((frame) => isRecord(frame) && frame.address === component.frame)) problems.push(`${where}: frame "${String(component.frame)}" staat niet in frames; neem het adres daar letterlijk over`);
    if (component.sendsTo !== undefined) problems.push(...sendsToProblems(component.sendsTo, where), ...(component.recipe === null ? [`${where}: sendsTo vraagt een recept: check-site opent het onderdeel twee keer en kijkt of beide adressen onder het patroon vallen`] : []));
    if ((model.frames as unknown[]).some((frame) => isRecord(frame) && frame.address === component.frame && frame.class === "no-content")) problems.push(`${where}: het venster ${String(component.frame)} heeft iets om te bedienen en is dus geen no-content; deel het in als own-content of vendor-component`);
    if (component.recipe === null) {
      if (!isText(component.notOpenedNl)) problems.push(`${where}: zonder recipe is notOpenedNl verplicht: wat is geprobeerd en waarom het niet openging`);
      if (component.postcondition !== null) problems.push(`${where}: zonder recipe is postcondition null`);
      continue;
    }
    const recipe = checkRecipe(component.recipe, where);
    checkPostcondition(component.postcondition, where, problems);
    // A filled field shows nothing the visitor did not type: check-site would refuse the recipe for changing nothing but the field.
    if (isRecord(component.postcondition) && component.postcondition.kind === "value") problems.push(`${where}: onderdeel "${String(component.id)}" heeft postconditie value. Een ingevuld veld is een proces; leg het vast als proces met postconditie value. Verandert het typen iets anders op de pagina, zoals een lijst die korter wordt, kies dan een postconditie over dat deel`);
    const inFrame = isRecord(component.postcondition) ? component.postcondition.frame : undefined;
    if (isText(inFrame) && !(model.frames as unknown[]).some((frame) => isRecord(frame) && frame.address === inFrame)) problems.push(`${where}: postcondition.frame "${inFrame}" staat niet in frames; neem het adres daar letterlijk over`);
    if (recipe && isRecord(viewport)) {
      if (typeof viewport.maxWidth === "number" && recipe.width > viewport.maxWidth) problems.push(`${where}: toestand "${String(component.recipe)}" is bewaard op ${recipe.width} pixels breed, maar het onderdeel bestaat volgens viewport alleen tot ${viewport.maxWidth}`);
      if (typeof viewport.minWidth === "number" && recipe.width < viewport.minWidth) problems.push(`${where}: toestand "${String(component.recipe)}" is bewaard op ${recipe.width} pixels breed, maar het onderdeel bestaat volgens viewport pas vanaf ${viewport.minWidth}`);
    }
  }

  for (const [index, process] of model.processes!.entries()) {
    const where = `processes[${index}]`;
    if (!isRecord(process)) {
      problems.push(`${where} is geen object`);
      continue;
    }
    checkId(process.id, where);
    if (!isText(process.descriptionNl)) problems.push(`${where}: descriptionNl ontbreekt`);
    checkRecipe(process.recipe, where);
    checkPostcondition(process.postcondition, where, problems);
    if (process.sendsTo !== undefined) problems.push(...sendsToProblems(process.sendsTo, where));
  }

  // Players and moving content that are there without an action.
  const contentKinds = new Map<string, Set<string>>();
  for (const [index, content] of (Array.isArray(model.content) ? model.content : []).entries()) {
    const where = `content[${index}]`;
    if (!isRecord(content)) {
      problems.push(`${where} is geen object`);
      continue;
    }
    checkId(content.id, where);
    if (!CONTENT_KINDS.includes(content.kind as never)) problems.push(`${where}: kind moet een van ${CONTENT_KINDS.join(", ")} zijn`);
    if (!isText(content.descriptionNl)) problems.push(`${where}: descriptionNl ontbreekt`);
    if (!Array.isArray(content.pageTypes) || content.pageTypes.length === 0) problems.push(`${where}: pageTypes ontbreekt of is leeg`);
    else {
      for (const type of content.pageTypes as unknown[]) {
        if (!typeIds.has(String(type))) problems.push(`${where}: paginatype "${String(type)}" bestaat niet`);
        contentKinds.set(String(type), (contentKinds.get(String(type)) ?? new Set()).add(String(content.kind)));
      }
    }
  }
  if (model.content !== undefined && !Array.isArray(model.content)) problems.push("content is een lijst");
  // What the inventory counted has to be in the model: a page with a player whose type names no player.
  for (const [page, counted] of Object.entries(context.media ?? {})) {
    const type = assigned.get(page);
    if (!type) continue;
    for (const kind of ["audio", "video"] as const) {
      if (counted[kind] > 0 && !contentKinds.get(type)?.has(kind)) problems.push(`op ${page} staat ${counted[kind]} keer <${kind}>, maar content noemt voor paginatype "${type}" geen ${kind}; neem het op in content`);
    }
  }

  // Frames: every frame the inventory found has to be classified, once per address.
  const classified = new Set<string>();
  for (const [index, frame] of model.frames!.entries()) {
    const where = `frames[${index}]`;
    if (!isRecord(frame)) {
      problems.push(`${where} is geen object`);
      continue;
    }
    if (typeof frame.class === "string" && frame.class in EARLIER_STANDING) problems.push(`${where}: class "${frame.class}" is de indeling van een eerder sitemodel en zegt niet wie er zeggenschap over het venster heeft; kies opnieuw uit ${FRAME_CLASSES.map((name) => `${name} (${FRAME_STANDING[name].labelNl})`).join(", ")}, en geef de reden in reasonNl`);
    else if (!FRAME_CLASSES.includes(frame.class as FrameClass)) problems.push(`${where}: class moet een van ${FRAME_CLASSES.join(", ")} zijn`);
    if (!isText(frame.descriptionNl)) problems.push(`${where}: descriptionNl ontbreekt`);
    if (!isText(frame.reasonNl)) problems.push(`${where}: reasonNl ontbreekt: waarom het venster van deze soort is, in gewone woorden, voor wie het rapport tekent`);
    if (frame.decidedBy !== undefined && !isText(frame.decidedBy)) problems.push(`${where}: decidedBy is de rol van de persoon die de soort heeft bepaald, of ontbreekt`);
    for (const key of Object.keys(frame)) if (!["address", "class", "descriptionNl", "reasonNl", "decidedBy"].includes(key)) problems.push(`${where}: een venster kent geen veld "${key}"`);
    let address: string | null = null;
    try {
      address = isText(frame.address) ? frameAddress(frame.address) : null;
    } catch {
      address = null;
    }
    if (address === null) problems.push(`${where}: address is geen adres`);
    else if (address !== frame.address) problems.push(`${where}: address is het adres zonder query en zonder anker: ${address}`);
    else if (classified.has(address)) problems.push(`${where}: ${address} staat twee keer in frames`);
    else classified.add(address);
  }
  const found = [...new Set(context.frames.map(frameAddress))].sort();
  for (const address of found) if (!classified.has(address)) problems.push(`het venster ${address} is niet ingedeeld in frames`);

  if (!(model.notesNl as unknown[]).every((note) => typeof note === "string")) problems.push("notesNl is een lijst van teksten");

  if (model.acceptedGaps !== undefined) {
    if (!Array.isArray(model.acceptedGaps)) problems.push("acceptedGaps is een lijst");
    else {
      for (const [index, gap] of model.acceptedGaps.entries()) {
        const where = `acceptedGaps[${index}]`;
        if (!isRecord(gap) || !isText(gap.check) || !isText(gap.page) || !isText(gap.reasonNl) || !isText(gap.observation)) {
          problems.push(`${where}: check, page, reasonNl en observation zijn verplicht`);
          continue;
        }
        if (!context.pages.includes(gap.page as string)) problems.push(`${where}: "${String(gap.page)}" is geen pagina van deze run`);
        if (gap.check === NOT_OPENED_ON_PAGE_TYPE) {
          if (gap.component === undefined) problems.push(`${where}: bij "${NOT_OPENED_ON_PAGE_TYPE}" hoort "component", het id van het onderdeel dat daar niet opengaat; zonder telt de regel voor geen enkel onderdeel`);
          else if (!(model.components as unknown[]).some((component) => isRecord(component) && component.id === gap.component)) problems.push(`${where}: onderdeel "${String(gap.component)}" staat niet in components`);
        } else if (gap.component !== undefined) problems.push(`${where}: "component" hoort alleen bij "${NOT_OPENED_ON_PAGE_TYPE}"`);
        if (gap.check === REVIEW_STATE_CHECK) {
          if (!isText(gap.state)) problems.push(`${where}: bij "${REVIEW_STATE_CHECK}" hoort "state", het id van de toestand waarvan het beeld is afgewezen; zonder telt de regel voor geen enkele toestand`);
        } else if (gap.state !== undefined) problems.push(`${where}: "state" hoort alleen bij "${REVIEW_STATE_CHECK}"`);
        if (!(ACCEPTED_GAP_DECIDERS as readonly unknown[]).includes(gap.decidedBy)) problems.push(`${where}: "decidedBy" zegt wie de uitzondering heeft vastgesteld: "verkenner" als de verkenner dat deed, "persoon" als een persoon dat zelf deed; zonder telt de regel niet`);
        if (context.observations && !context.observations.has(gap.observation as string)) problems.push(`${where}: waarneming ${String(gap.observation)} bestaat niet in deze run`);
        else if (gap.check === REVIEW_MISSING && context.looksSeen) {
          // Saying a part the review saw is not there needs a look at the page that shows it; a row missing from operables.json shows nothing.
          const looked = context.looksSeen[gap.observation as string];
          if (!looked || addressOf(looked) !== addressOf(gap.page as string)) problems.push(`${where}: een onderdeel dat de bewijspoort mist, doe je alleen af als niet bestaand met een waarneming die dat laat zien: een look, crop, html, find of ax op ${String(gap.page)} die slaagde. Waarneming ${String(gap.observation)} is dat niet. Dat een rij in operables.json ontbreekt, laat niets zien; kijk naar de pagina zelf.`);
        }
      }
    }
  }

  // Requests that only read: each one narrow, with its reason and the observation that shows it.
  if (model.readRequests !== undefined) {
    if (!Array.isArray(model.readRequests)) problems.push("readRequests is een lijst");
    else {
      const seenRules = new Set<string>();
      for (const [index, rule] of (model.readRequests as unknown[]).entries()) {
        const where = `readRequests[${index}]`;
        const own = readRequestProblems(rule, where);
        if (isRecord(rule)) checkId(rule.id, where);
        problems.push(...own);
        if (own.length > 0) continue;
        const read = rule as ReadRequest;
        const key = `${read.origin}${read.path}`;
        if (seenRules.has(key)) problems.push(`${where}: ${read.method} ${key} staat twee keer in readRequests`);
        seenRules.add(key);
        if (context.observations && !context.observations.has(read.observation)) problems.push(`${where}: waarneming ${read.observation} bestaat niet in deze run`);
        else if (context.requestsSeen) {
          const seen = (context.requestsSeen[read.observation] ?? []).filter((request) => readMatches(read, request.method, request.url));
          if (seen.length === 0) problems.push(`${where}: in waarneming ${read.observation} is geen ${read.method} naar ${read.origin}${read.path} tegengehouden; geef het id van het commando waarvan het antwoord dit verzoek onder blocked noemt`);
          else if (!seen.some((request) => (request.search ?? []).includes(read.service))) {
            const found = [...new Set(seen.flatMap((request) => request.search ?? []))];
            problems.push(`${where}: loep herkende de body van dat verzoek in waarneming ${read.observation} niet als zoekvraag aan ${read.service}${found.length > 0 ? ` (wel als ${found.join(", ")})` : ""}; een verzoek waarvan loep de body niet herkent, blijft tegengehouden en kan geen leesverzoek worden`);
          }
        }
        // A request that may pass is not also a request a component cannot do without.
        for (const component of model.components as unknown[]) {
          if (!isRecord(component) || !Array.isArray(component.blockedRequests)) continue;
          for (const blocked of component.blockedRequests as unknown[]) {
            if (isRecord(blocked) && typeof blocked.method === "string" && typeof blocked.address === "string" && readMatches(read, blocked.method, `${new URL(read.origin).protocol}//${blocked.address}`)) {
              problems.push(`components: onderdeel "${String(component.id)}" noemt ${blocked.method} ${blocked.address} onder blockedRequests, maar ${where} laat dat verzoek door; haal het weg uit blockedRequests`);
            }
          }
        }
      }
    }
  }

  // Another search term: one word, on a page of the inventory. Whether the page has it, check-site sees when it loads the page.
  if (model.searchTerm !== undefined) {
    const chosen = model.searchTerm as unknown;
    if (!isRecord(chosen) || typeof chosen.term !== "string" || typeof chosen.page !== "string") problems.push('searchTerm is een object met "term" (één woord) en "page" (het adres van een pagina uit de inventaris waarop het woord staat)');
    else {
      if (!SEARCH_TERM_FORM.test(chosen.term)) problems.push(`searchTerm.term "${chosen.term.slice(0, 60)}" is geen enkel woord van 3 tot 40 letters of cijfers`);
      else if (chosen.term.toLowerCase() === SEARCH_NONE) problems.push(`searchTerm.term mag niet ${SEARCH_NONE} zijn: dat is de vaste term die niets vindt (search-none)`);
      if (!context.pages.includes(chosen.page)) problems.push(`searchTerm.page ${chosen.page.slice(0, 120)} is geen pagina uit de inventaris`);
      for (const key of Object.keys(chosen)) if (!["term", "page"].includes(key)) problems.push(`searchTerm kent geen veld "${key}"`);
    }
  }
  return problems;
}

/**
 * The search term of a run: the explorer's from site.json when it has the form of one, else the
 * one the inventory chose, else the old fixed term. A model that check-site turns down is never
 * used by the sweep or a judge, so the explorer's term is read before the check passed: the
 * explorer's own session and the replays of check-site search with the term the sweep will use.
 */
export function searchTermForRun(runDir: string): string {
  const read = (file: string): Record<string, unknown> | null => {
    try {
      const path = join(runDir, file);
      return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  };
  const chosen = read(SITE_MODEL_FILE)?.searchTerm;
  if (isRecord(chosen) && typeof chosen.term === "string" && SEARCH_TERM_FORM.test(chosen.term) && chosen.term.toLowerCase() !== SEARCH_NONE) return chosen.term;
  const inventory = read("inventory.json")?.searchTerm;
  return typeof inventory === "string" && SEARCH_TERM_FORM.test(inventory) ? inventory : SEARCH_FALLBACK;
}

/** The terms loep types in a search of this run: the term of the run, and the term that finds nothing. */
export const searchTermsForRun = (runDir: string): string[] => [searchTermForRun(runDir), SEARCH_NONE];

/** The rules with the search terms of the run on each rule of a service recognised by them (`searchterm`, `searchform`). */
export const withRunTerms = (runDir: string, rules: readonly ReadRequest[]): ReadRequest[] =>
  rules.map((rule) => (TERM_SERVICES.includes(rule.service) ? { ...rule, terms: searchTermsForRun(runDir) } : rule));

/**
 * The read requests of the model that `check-site` found in order and that have not changed since; empty
 * otherwise. Each rule stands on its own: what else is wrong with the model, or changed in it, does not
 * close it (#460). Read at the moment a browser context is made, so a session that started before
 * the check gets them as soon as the check passed them, and loses one as soon as that rule changes.
 * Every rule is tested again: what is let through never rests on a file alone.
 */
export function approvedReads(runDir: string): ReadRequest[] {
  const path = join(runDir, SITE_MODEL_FILE);
  const checkPath = join(runDir, SITE_CHECK_FILE);
  if (!existsSync(path) || !existsSync(checkPath)) return [];
  try {
    const raw = readFileSync(path);
    const check = JSON.parse(readFileSync(checkPath, "utf8")) as Partial<SiteCheck>;
    const rules = (JSON.parse(raw.toString("utf8")) as { readRequests?: unknown }).readRequests;
    if (!Array.isArray(rules)) return [];
    // A check from before the rules were kept speaks for the whole model only.
    const passed = new Set((check.reads ?? (check.ok === true && check.siteSha256 === sha256(raw) ? (rules as unknown[]) : [])).map((rule) => canonicalJson(rule)));
    return withRunTerms(runDir, (rules as unknown[]).filter((rule): rule is ReadRequest => passed.has(canonicalJson(rule)) && readRequestProblems(rule, "").length === 0));
  } catch {
    return [];
  }
}

/** The addresses of `seen` on the origin of a pattern and of its kind of connection: what a replay of the recipe opened or sent there. */
export function sendsToCandidates(pattern: string, seen: readonly string[]): string[] {
  const kind = connectionKind(pattern);
  const origin = httpTwin(new URL(pattern)).origin;
  return [...new Set(seen.filter((address) => {
    try {
      return connectionKind(address) === kind && httpTwin(new URL(address)).origin === origin;
    } catch {
      return false;
    }
  }))];
}

/**
 * Whether a `sendsTo` pattern holds for the two replays of a recipe in `check-site`: in each, the
 * page opened a socket to, or sent a request to, an address under the pattern. Null when it holds,
 * else what is wrong, in Dutch, for the explorer.
 */
export function sendsToReplayProblem(where: string, pattern: string, seen: readonly (readonly string[])[]): string | null {
  const kind = connectionKind(pattern) === "websocket" ? "socket" : "verzoek";
  for (const [index, addresses] of seen.entries()) {
    const candidates = sendsToCandidates(pattern, addresses);
    if (candidates.some((address) => sendsToMatches(pattern, address))) continue;
    const round = index === 0 ? "de eerste" : "de tweede";
    const found = candidates.length === 0 ? `er ging geen ${kind} naar ${httpTwin(new URL(pattern)).origin}` : `wel naar ${candidates.slice(0, 3).join(", ")}${candidates.length > 3 ? " en meer" : ""}`;
    return `${where}: sendsTo "${pattern}" past niet: bij ${round} keer afspelen van het recept ging geen ${kind} naar een adres onder dit patroon (${found}). Open het onderdeel twee keer, vergelijk de adressen, en zet alleen een * waar ze verschillen; verstuurt het onderdeel pas na de laatste stap van het recept, laat sendsTo dan weg`;
  }
  return null;
}

/**
 * The `sendsTo` patterns of a model that passed `check-site` and has not changed since; empty
 * otherwise, and then a recording is looked up on the declared origin. Read the way
 * `approvedReads` reads the read requests.
 */
export function approvedSendsTo(runDir: string): string[] {
  const path = join(runDir, SITE_MODEL_FILE);
  const checkPath = join(runDir, SITE_CHECK_FILE);
  if (!existsSync(path) || !existsSync(checkPath)) return [];
  try {
    const raw = readFileSync(path);
    const check = JSON.parse(readFileSync(checkPath, "utf8")) as Partial<SiteCheck>;
    if (check.ok !== true || check.siteSha256 !== sha256(raw)) return [];
    const model = JSON.parse(raw.toString("utf8")) as { components?: unknown; processes?: unknown };
    const parts = [...(Array.isArray(model.components) ? model.components : []), ...(Array.isArray(model.processes) ? model.processes : [])] as unknown[];
    return parts.flatMap((part) => (isRecord(part) && sendsToProblems(part.sendsTo, "").length === 0 ? [part.sendsTo as string] : []));
  } catch {
    return [];
  }
}

export const DESCRIPTION_MIN_WORDS = 40;
export const DESCRIPTION_MAX_WORDS = 140;
/** Text that was left standing where a description should be. */
const PLACEHOLDER = /lorem ipsum|\btodo\b|\btbd\b|\bxxx+\b|\{\{|\}\}|<[^>]+>|\.\.\.|…|hier komt|vul (hier )?in|nog in te vullen|beschrijving van de site/i;

/** The description of the site has to be there, of a length a reader gets through, and written. */
export function descriptionProblems(value: unknown): string[] {
  if (!isText(value)) return ["descriptionNl ontbreekt: drie tot zes zinnen over wat voor website dit is"];
  const words = value.trim().split(/\s+/).length;
  const problems: string[] = [];
  if (words < DESCRIPTION_MIN_WORDS || words > DESCRIPTION_MAX_WORDS) problems.push(`descriptionNl telt ${words} woorden; het moeten er tussen ${DESCRIPTION_MIN_WORDS} en ${DESCRIPTION_MAX_WORDS} zijn`);
  const placeholder = PLACEHOLDER.exec(value)?.[0];
  if (placeholder) problems.push(`descriptionNl bevat tekst die op een invulplek lijkt ("${placeholder}"); schrijf de beschrijving uit`);
  return problems;
}

/** The explorer's description of the site, for the report. Null when the run has no site model or an older one without it. */
export async function siteDescription(runDir: string): Promise<string | null> {
  const description = (await readSiteModel(runDir))?.descriptionNl;
  return typeof description === "string" && description.trim() ? description.trim() : null;
}

export const SITE_MODEL_FILE = "site.json";
export const SITE_CHECK_FILE = "site-check.json";

/** What `check-site` recorded: the model as it was when every recipe was replayed. */
export interface SiteCheck {
  ok: boolean;
  siteSha256: string;
  /** Hash of everything the check read apart from the site (`checkInputs`): a check with the same inputs is not done again. Absent in an older check, or from a checkout with changes that were not committed. */
  inputsSha256?: string;
  checkedAt: string;
  /** How long the check took, in whole seconds; the next task of the explorer names it (#460). Absent in a check from before 0.31.0. */
  seconds?: number;
  problems: string[];
  replays: {
    kind: "blocker" | "component" | "process";
    id: string;
    recipe: string;
    ok: boolean;
    reasonNl: string | null;
    before: string;
    after: string;
    /** For a component that replayed: its recipe on the representative page of every page type it stands on, in the window the sweep uses. `accepted` when the model accepts that it does not open there. */
    onPageTypes?: { pageType: string; url: string; viewport: { width: number; height: number }; reached: boolean; reasonNl: string | null; accepted: boolean }[];
    /** For a part with `sendsTo`: the pattern, and per replay of the recipe (two) the addresses on its origin that the page opened a socket to or sent a request to. */
    sendsTo?: { pattern: string; seen: string[][] };
    /** For a recipe that was not replayed by this check, but taken over from an earlier one on the same inputs: when that one replayed it (#460). */
    replayedAt?: string;
  }[];
  /** How many of the replays were taken over from an earlier check; absent when none was. */
  reused?: number;
  /** The read requests the check found nothing against, also when something else in the model was wrong. Absent in an older check. */
  reads?: ReadRequest[];
  /** Saved states of the explorer that the model does not use; moved to recipes/unused when the model passed. */
  unusedRecipes?: string[];
  /** How many forms and groups of controls were counted on the page types, and how many of them no recipe of the model touches. Absent when it was not counted. */
  operables?: { counted: number; uncovered: number };
  /** Controls that are only on screen between the measured widths, with the width to try them at. Hints for the explorer, not problems. */
  hintsNl?: string[];
}

/**
 * Why nobody may go by the site model as it is now, in Dutch, or null when check-site passed it and it has not changed
 * since. Null too when the run has no model. `adviceNl` names the run directory, so it is for the terminal and not for the evidence.
 */
export async function siteModelRefusal(runDir: string): Promise<{ whyNl: string; adviceNl: string } | null> {
  const path = join(runDir, SITE_MODEL_FILE);
  if (!existsSync(path)) return null;
  const checkPath = join(runDir, SITE_CHECK_FILE);
  if (!existsSync(checkPath)) return { whyNl: `${SITE_MODEL_FILE} is niet gecontroleerd`, adviceNl: `draai eerst: check-site --run ${runDir}` };
  const check = await readJson<SiteCheck>(checkPath);
  if (check.siteSha256 !== (await sha256File(path))) return { whyNl: `${SITE_MODEL_FILE} is gewijzigd na de laatste controle`, adviceNl: `draai opnieuw: check-site --run ${runDir}` };
  if (!check.ok) return { whyNl: `${SITE_MODEL_FILE} is afgekeurd door check-site (${check.problems.length} ${check.problems.length === 1 ? "probleem" : "problemen"})`, adviceNl: "herstel het model eerst" };
  return null;
}

/**
 * The site model of a run, for the sweep. Null when the run has none: then the sweep does
 * what it always did. A model that is there but was not checked, or changed since, is
 * refused: the sweep must not act on recipes nobody replayed.
 */
export async function loadSiteModel(runDir: string): Promise<SiteModel | null> {
  const path = join(runDir, SITE_MODEL_FILE);
  if (!existsSync(path)) return null;
  const refusal = await siteModelRefusal(runDir);
  if (refusal) throw new Error(`${refusal.whyNl}; ${refusal.adviceNl}`);
  return asRead(runDir, await readJson<SiteModel>(path));
}

/** The model without the guarantee that it was checked: for commands that only read what it says. */
export async function readSiteModel(runDir: string): Promise<SiteModel | null> {
  const path = join(runDir, SITE_MODEL_FILE);
  return existsSync(path) ? asRead(runDir, await readJson<SiteModel>(path)) : null;
}
