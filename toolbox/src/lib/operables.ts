import type { Step } from "../session/observations.ts";
import { acceptedGapFor, MODEL_COVERS_CONTROLS, pageTypeOf, type Component, type SiteModel } from "./sitemodel.ts";
import { type NotMeasured } from "./not-measured.ts";

export { MODEL_COVERS_CONTROLS };

/**
 * What there is to operate on a page, laid next to what the site model says about it. The
 * in-page library counts the forms and loose controls of a page; a recipe of the model
 * touches elements. A group of controls no recipe touches, and no component accounts for,
 * is a part of the site the model does not have. That is decided here, by code, so it does
 * not depend on somebody noticing it in a picture.
 */

export const OPERABLE_KINDS = ["form", "search", "player", "tabs", "slider", "select", "field", "choice", "disclosure", "button", "frame", "carousel", "reveal"] as const;

export type OperableKind = (typeof OPERABLE_KINDS)[number];

/** One thing a visitor operates, as `operables` of the in-page library groups it. */
export interface OperableGroup {
  /** What makes it one group on its page: the form, the row of tabs, the player, or the kind of control and the chain of element names it stands in. */
  key: string;
  kind: OperableKind;
  /** Selector chain of the form, the row of tabs or the player; for loose controls that of the first one. */
  path: string;
  /** Nearest region of the page, as in the facts: "main", "nav:Hoofdmenu". */
  region: string | null;
  /** False for what stands outside the main content: header, navigation and footer, which return on every page. */
  inMain: boolean;
  /** Visible names of the first controls in it. */
  text: string;
  /** With the labels of a control: a click on one of them operates the control, as `label.control` says. */
  /** `name` is the visible name of the control; absent in runs from before it was recorded. */
  /** `shows`: for a Tab stop that is no control (kind "reveal"), the start of the text it shows on focus or when pointed at. */
  members: { path: string; structural: string; kind: string; name?: string; labels?: { path: string; structural: string }[]; shows?: string }[];
  /** Only there in the narrow window, such as the button a menu sits behind. */
  onlyNarrow?: boolean;
  /** For an embedded window with controls of its own: its address without query, as `frames` of the site model has it, and how many controls it holds. */
  frame?: string;
  controls?: number;
  /** For an embedded window that could not be read: why. Such a row counts nothing; `mergeWidths` leaves it out and `framesNotRead` gives it. */
  notRead?: NotMeasured;
}

/** An element that looks operable but has no role and no Tab stop, as `looksOperable` of the in-page library finds it. */
export interface LooksOperable {
  path: string;
  text: string;
  region: string | null;
  /** Why it looks operable: "click-listener", "press-listener", "onclick", "cursor: pointer", a data attribute. */
  signals: string[];
  /** The opening tag: for an empty div often the class name is the only thing that says what it is. */
  html: string;
}

/** The groups of one page type, counted on its representative page. */
export interface CountedPage {
  pageType: string;
  url: string;
  groups: OperableGroup[];
  /** What looks operable there in the default window without presenting itself as a control. Not counted in `groups`: nothing says what it is. */
  looksOperable?: LooksOperable[];
}

/** The groups of a page in the default window, with what only the narrow window adds. */
export function mergeWidths(wide: OperableGroup[], narrow: OperableGroup[]): OperableGroup[] {
  const merged = wide.filter((group) => !group.notRead).map((group) => ({ ...group, members: [...group.members] }));
  for (const group of narrow) {
    if (group.notRead) continue;
    const known = merged.find((candidate) => candidate.key === group.key);
    if (!known) {
      merged.push({ ...group, onlyNarrow: true });
      continue;
    }
    for (const member of group.members) if (!known.members.some((other) => other.structural === member.structural)) known.members.push(member);
  }
  return merged;
}

/** The embedded windows of a page in which nothing could be counted: nothing found there says nothing. */
export const framesNotRead = (...groups: OperableGroup[][]): NotMeasured[] => groups.flat().flatMap((group) => (group.notRead ? [group.notRead] : []));

/** An element a recipe of the model operates, and the page it was on at that step. */
export interface Touch {
  url: string;
  path: string;
  structural: string | null;
  /** Page types the component says it occurs on; empty for a process. */
  declaredTypes: string[];
  /** The component or process whose recipe this is. */
  by: { id: string; kind: "component" | "process" };
}

/** The part of a saved state this needs. */
export interface RecipeSteps {
  start: { url: string } | null;
  steps: Step[];
}

/**
 * Every element the recipes of components and processes operate. The page of a step is the
 * start of the recipe or the last address it went to; a click that leads elsewhere is not
 * followed, so what comes after it counts for the page before.
 */
export function modelTouches(model: SiteModel, recipes: Record<string, RecipeSteps>): Touch[] {
  const touches: Touch[] = [];
  for (const entry of [...model.components, ...model.processes]) {
    const recipe = entry.recipe === null ? undefined : recipes[entry.recipe];
    const by = { id: entry.id, kind: "pageTypes" in entry ? ("component" as const) : ("process" as const) };
    if (!recipe?.start) continue;
    let url = recipe.start.url;
    for (const step of recipe.steps) {
      if (step.command === "goto" && step.args[0]) {
        try {
          url = new URL(step.args[0], url).href;
        } catch {
          // Kept on the page before.
        }
      }
      // A key goes to the element that had focus: an arrow key on a radio button operates that group.
      if (step.target) touches.push({ url, path: step.target.join(" >>> "), structural: step.locators?.structural?.join(" >>> ") ?? null, declaredTypes: "pageTypes" in entry ? entry.pageTypes : [], by });
      else if (step.focus) touches.push({ url, path: step.focus.join(" >>> "), structural: null, declaredTypes: "pageTypes" in entry ? entry.pageTypes : [], by });
    }
  }
  return touches;
}

/** Which kinds of controls a component without a recipe can account for, by its type. It does so only for a group it names, or one without a name it could name (see `recipelessCovers`). */
const KINDS_OF_TYPE: Record<Component["type"], OperableKind[]> = {
  form: ["form", "search", "field", "choice", "select", "slider"],
  search: ["search", "form", "field"],
  player: ["player"],
  accordion: ["disclosure", "reveal"],
  tabs: ["tabs"],
  menu: ["disclosure", "button", "reveal"],
  submenu: ["disclosure", "button", "reveal"],
  dialog: ["disclosure", "button"],
  carousel: ["button", "carousel"],
  chat: ["disclosure", "button", "field"],
  tooltip: ["disclosure", "button", "reveal"],
  other: ["button", "slider", "select", "field", "choice", "disclosure", "reveal"],
};

/** Each kind with an article, in Dutch: "een uitklapper". */
export const OPERABLE_KIND_NL: Record<OperableKind, string> = {
  form: "een formulier",
  search: "een zoekformulier",
  player: "een speler met knoppen",
  tabs: "een rij tabbladen",
  slider: "een schuifregelaar",
  select: "een keuzelijst",
  field: "een invoerveld",
  choice: "een keuzevak of keuzerondje",
  disclosure: "een uitklapper",
  button: "een knop",
  frame: "een ingesloten venster met iets om te bedienen",
  carousel: "een carrousel",
  reveal: "een element met een Tab-stop dat bij focus tekst toont",
};

/** What in the model accounts for a counted group. */
export interface CoveredBy {
  id: string;
  kind: "component" | "process" | "content" | "accepted";
  /** The names of the controls of the group that its recipe operates, or that it names; empty when nothing says which. */
  namesNl: string[];
}

/** A group as counted, with what in the model accounts for it. */
export interface CountedGroup {
  /** Null for a block outside the main content, which counts once for the whole site. */
  pageType: string | null;
  /** The page types it was counted on: one for a group in the content, each page type that shows it for a block outside. */
  pageTypes: string[];
  url: string;
  group: OperableGroup;
  /** Empty when nothing in the model accounts for it. */
  coveredBy: CoveredBy[];
}

export interface Uncovered {
  /** Null for a block outside the main content, which counts once for the whole site. */
  pageType: string | null;
  /** For a group in the content: every page type where a group of the same kind with the same text is not accounted for. One refusal says it for all. */
  pageTypes: string[];
  url: string;
  /** Every counted page the refusal stands for, `url` first: an accepted gap holds per page, so each is named. */
  urls: string[];
  group: OperableGroup;
  /** What is missing, in Dutch: the explorer reads this. */
  problemNl: string;
}

const normalized = (value: string): string =>
  value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** The visible names of the controls of a group: per control where the count recorded them, otherwise the text of the group. */
export function groupNames(group: OperableGroup): string[] {
  const own = [...new Set(group.members.map((member) => member.name ?? "").filter(Boolean))];
  return own.length > 0 ? own : group.text.split(", ").filter(Boolean);
}

/** The start of a name that `mentions` looks for: its first two words, normalized. */
const nameStart = (name: string): string => normalized(name).split(" ").slice(0, 2).join(" ");

/** A name `mentions` can find in words: at least two letters or digits. "×", "?", "1" and an empty name cannot be. */
const matchable = (name: string): boolean => nameStart(name).length >= 2;

/** The names of a group a component can mention; empty for a group of nameless or one-sign controls such as "×" or "1", "2", "3". */
export function matchableNames(group: OperableGroup): string[] {
  return groupNames(group).filter(matchable);
}

/**
 * The names of a group that a component without a recipe mentions: the first two words of a
 * name stand in its id, `descriptionNl` or `notOpenedNl`. A name shorter than four letters counts
 * only as a word of its own ("Ja" not in "Jaarverslag"), a longer one at the start of a word:
 * "Read" in "ReadSpeaker", "Afspraak" in "Afspraakformulier", but "Open" not in "geopend". A
 * component the explorer could not open says what it is in words; that is what ties it to a
 * group, not only its type.
 */
export function mentions(component: Pick<Component, "id" | "descriptionNl" | "notOpenedNl">, group: OperableGroup): string[] {
  const said = ` ${normalized(`${component.id} ${component.descriptionNl} ${component.notOpenedNl ?? ""}`)} `;
  return matchableNames(group).filter((name) => {
    const start = nameStart(name);
    return said.includes(start.length > 3 ? ` ${start}` : ` ${start} `);
  });
}

/**
 * Whether a component without a recipe of a fitting type accounts for a group on its page types:
 * when it names the group, or when the group has no name it could name. Returns the names it
 * covers by, or null when it does not.
 */
function recipelessCovers(component: Component, group: OperableGroup): string[] | null {
  if (matchableNames(group).length === 0) return [];
  const named = mentions(component, group);
  return named.length > 0 ? named : null;
}

/** Whether `inner` is `outer` or an element inside it: a click on the span in a button operates the button. */
const within = (outer: string, inner: string): boolean => inner === outer || inner.startsWith(`${outer} > `) || inner.startsWith(`${outer} >>> `);

/**
 * Lay what was counted next to the model. A group is accounted for when a recipe touches
 * one of its controls, an element inside one, or a label of one, on a page of that type, or on a page type the component says it
 * occurs on; when a component without a recipe of a fitting type names the page type and
 * mentions the group by name; or, for a player that only has the controls of the browser, when
 * `content` names it. An embedded window with controls of its own is such a group too: that
 * it is classified under `frames` says whose it is, not that somebody looked at what the
 * visitor has to do there; it is accounted for by a component that names its address in
 * `frame`. A carousel is accounted for by a component of type carousel on that page type, by
 * moving `content` there, or by an entry of `acceptedGaps` for the page. What stands outside
 * the main content is one group for the whole site, however many page types show it: a recipe
 * on any page accounts for it, a component without a recipe only when it has
 * `"pageTypes": "all"` or one of the page types the block was counted on.
 */
export function uncoveredOperables(model: SiteModel, recipes: Record<string, RecipeSteps>, counted: CountedPage[]): { counted: number; uncovered: Uncovered[]; groups: CountedGroup[] } {
  const touches = modelTouches(model, recipes);
  const hits = (element: { path: string; structural: string }, touch: Touch): boolean => within(element.path, touch.path) || (touch.structural !== null && within(element.structural, touch.structural));
  const onPage = (types: string[], pageTypes: string[], siteWide: boolean | undefined, site: boolean): boolean => (site && siteWide === true) || types.some((type) => pageTypes.includes(type));

  const coveredBy = (entry: Omit<CountedGroup, "coveredBy">): CoveredBy[] => {
    const { group, pageType, pageTypes } = entry;
    const site = pageType === null;
    const by: CoveredBy[] = [];
    const add = (id: string, kind: CoveredBy["kind"], names: string[]): void => {
      const known = by.find((candidate) => candidate.id === id && candidate.kind === kind);
      if (known) known.namesNl = [...new Set([...known.namesNl, ...names])];
      else by.push({ id, kind, namesNl: [...new Set(names)] });
    };
    // An embedded window is accounted for by the component that names its address, opened or not.
    if (group.kind === "frame") {
      for (const component of model.components) if (component.frame === group.frame && onPage(pageTypes, component.pageTypes, component.siteWide, site)) add(component.id, "component", [group.text]);
      return by;
    }
    // A control is touched itself, through an element inside it, or through one of its labels.
    for (const touch of touches) {
      if (!site && !(touch.declaredTypes.includes(pageType) || pageTypeOf(model, touch.url) === pageType)) continue;
      const touched = group.members.filter((member) => hits(member, touch) || (member.labels ?? []).some((label) => hits(label, touch)));
      if (touched.length === 0) continue;
      const names = touched.map((member) => member.name ?? "").filter(Boolean);
      add(touch.by.id, touch.by.kind, names.length > 0 ? names : [group.text]);
    }
    for (const component of model.components) {
      if (!isRecipeless(component, group) || !onPage(pageTypes, component.pageTypes, component.siteWide, site)) continue;
      if (group.kind === "carousel") {
        if (component.type === "carousel") add(component.id, "component", [group.text]);
        continue;
      }
      const named = recipelessCovers(component, group);
      if (named !== null) add(component.id, "component", named);
    }
    if (group.kind === "carousel") {
      // A component of type carousel with a recipe that does not touch it still says it is there.
      for (const component of model.components) if (component.recipe !== null && component.type === "carousel" && onPage(pageTypes, component.pageTypes, component.siteWide, site)) add(component.id, "component", [group.text]);
      for (const content of model.content ?? []) if (content.kind === "moving" && content.pageTypes.some((type) => pageTypes.includes(type))) add(content.id, "content", [group.text]);
      const accepted = acceptedGapFor(model, { check: MODEL_COVERS_CONTROLS, page: entry.url, kind: group.kind });
      if (accepted) add(MODEL_COVERS_CONTROLS, "accepted", [group.text]);
    }
    if (group.kind === "player" && group.members.every((member) => member.kind === "player")) {
      for (const content of model.content ?? []) if ((content.kind === "video" || content.kind === "audio") && (site || content.pageTypes.some((type) => pageTypes.includes(type)))) add(content.id, "content", [group.text]);
    }
    return by;
  };

  const entries: Omit<CountedGroup, "coveredBy">[] = [];
  // Header, navigation and footer: the same block on every page is one thing to capture.
  const siteWide = new Map<string, Omit<CountedGroup, "coveredBy">>();
  for (const page of counted) {
    for (const group of page.groups) {
      if (group.inMain) {
        entries.push({ pageType: page.pageType, pageTypes: [page.pageType], url: page.url, group });
        continue;
      }
      const key = `${group.kind} ${group.region ?? ""} ${group.text}`;
      const known = siteWide.get(key);
      if (!known) {
        siteWide.set(key, { pageType: null, pageTypes: [page.pageType], url: page.url, group: { ...group, members: [...group.members] } });
        continue;
      }
      if (!known.pageTypes.includes(page.pageType)) known.pageTypes.push(page.pageType);
      for (const member of group.members) if (!known.group.members.some((other) => other.path === member.path && other.structural === member.structural)) known.group.members.push(member);
    }
  }
  const groups: CountedGroup[] = [...entries, ...siteWide.values()].map((entry) => ({ ...entry, coveredBy: coveredBy(entry) }));

  // The same kind of group with the same text open on more page types is one refusal: a button of a read-aloud service in the content of 25 page types is one thing to capture.
  // Only where the advice is the same (see `adviceKey`). A group without a name is not the same group elsewhere.
  const uncovered: Uncovered[] = [];
  const merged = new Map<string, Uncovered>();
  for (const entry of groups.filter((candidate) => candidate.coveredBy.length === 0)) {
    const key = `${entry.group.kind} ${entry.group.text} ${adviceKey(model, entry.group, entry.pageTypes)}`;
    const known = entry.pageType === null || entry.group.text === "" ? undefined : merged.get(key);
    if (known) {
      if (!known.pageTypes.includes(entry.pageType!)) known.pageTypes.push(entry.pageType!);
      if (!known.urls.includes(entry.url)) known.urls.push(entry.url);
      continue;
    }
    const open: Uncovered = { pageType: entry.pageType, pageTypes: [...entry.pageTypes], url: entry.url, urls: [entry.url], group: entry.group, problemNl: "" };
    if (entry.pageType !== null && entry.group.text !== "") merged.set(key, open);
    uncovered.push(open);
  }
  for (const entry of uncovered) entry.problemNl = problemNl(model, entry);
  return { counted: groups.length, uncovered, groups };
}

const quotedList = (values: string[]): string => {
  const quoted = values.map((value) => `"${value}"`);
  return quoted.length <= 1 ? quoted.join("") : `${quoted.slice(0, -1).join(", ")} en ${quoted.at(-1)}`;
};

/** A component without a recipe and without an embedded window, of a type that can be this group. */
const isRecipeless = (component: Component, group: OperableGroup): boolean => component.recipe === null && component.frame === undefined && (KINDS_OF_TYPE[component.type]?.includes(group.kind) ?? false);

/**
 * The components without a recipe that could be this group on every one of these page types, or
 * on every page for a block outside the content (`site`). Merged refusals share them, so the
 * advice to name the group in one of them holds for each page type of the refusal.
 */
function candidatesFor(model: SiteModel, group: OperableGroup, pageTypes: string[], site: boolean): Component[] {
  return model.components.filter((component) => isRecipeless(component, group) && ((site && component.siteWide === true) || (site ? pageTypes.some((type) => component.pageTypes.includes(type)) : pageTypes.every((type) => component.pageTypes.includes(type)))));
}

/**
 * What the advice of a refusal for a group in the content rests on, on these page types: a
 * component without a recipe that names it, which is then on none of them, or else the
 * components without a recipe that could be it there. Refusals merge only with the same key, so
 * "name it in that component" holds on each page type of the refusal.
 */
function adviceKey(model: SiteModel, group: OperableGroup, pageTypes: string[]): string {
  const naming = model.components.filter((component) => isRecipeless(component, group) && mentions(component, group).length > 0);
  if (naming.length > 0) return `named ${naming.map((component) => component.id).join(" ")}`;
  return `candidates ${candidatesFor(model, group, pageTypes, false).map((component) => component.id).join(" ")}`;
}

function problemNl(model: SiteModel, entry: Uncovered): string {
  const { group, pageType, pageTypes, url, urls } = entry;
  const site = pageType === null;
  const where = site ? `buiten de inhoud, op elke pagina waar dit blok staat (geteld op ${url})` : pageTypes.length === 1 ? `paginatype "${pageType}" (${url})` : `paginatypen ${quotedList(pageTypes)} (op de representatieve pagina van elk, zoals ${url})`;
  const place = `${group.path}${group.region ? `, in ${group.region}` : ""}`;
  if (group.kind === "frame") {
    const on = site ? `buiten de inhoud, op elke pagina waar dit venster staat (geteld op ${url})` : where;
    return `${on}: ${OPERABLE_KIND_NL.frame} (${group.frame}, ${group.controls ?? 1} ${group.controls === 1 ? "bedieningselement" : "bedieningselementen"}, "${group.text}") op ${place} staat niet als onderdeel in het sitemodel. Dat het venster onder frames is ingedeeld, is niet genoeg: het staat in de pagina en de bezoeker moet het gebruiken. Leg het vast als onderdeel met "frame": "${group.frame}" en dit paginatype in pageTypes: met een recept als je het kunt bedienen, anders met recipe null en in notOpenedNl waarom niet.`;
  }
  if (group.kind === "carousel") {
    const here = pageTypes.length > 1 ? "deze paginatypen" : "dit paginatype";
    return `${where}: ${OPERABLE_KIND_NL.carousel} met de tekst "${group.text}" op ${place} staat niet in het sitemodel. Het zijn beelden of blokken waarvan er een tegelijk te zien is en die wisselen, met vegen, een knop of vanzelf. Leg het vast als onderdeel van type carousel op ${here}, met een recept dat naar het volgende beeld gaat, of met recipe null en in notOpenedNl wat je probeerde. Wisselt het vanzelf, noem het dan ook in content met kind moving. Is het geen carrousel, leg dat dan vast in acceptedGaps met check "${MODEL_COVERS_CONTROLS}" en ${urls.length > 1 ? `een regel per pagina, met als adres ${quotedList(urls)}` : `het adres van deze pagina, ${url}`}.`;
  }
  const many = group.members.length > 1 ? ` (${group.members.length} bedieningselementen)` : "";
  // Only a name `mentions` can find is worth naming: asking for "×" or "1" in a description would never cover it.
  const first = matchableNames(group)[0];
  const shows = group.members.find((member) => member.shows)?.shows;
  const lines =
    group.kind === "reveal"
      ? [
          `${where}: het element "${group.text}"${many} op ${place}${group.onlyNarrow ? " (alleen op een smal scherm)" : ""} is geen knop of link, maar heeft een Tab-stop en toont bij focus tekst${shows ? `: "${shows.length > 100 ? `${shows.slice(0, 100)}…` : shows}"` : ""}. Het staat niet in het sitemodel: geen recept van een onderdeel of proces raakt het aan, en geen onderdeel zonder recept noemt het.`,
          "Leg het vast als onderdeel van type tooltip, of menu als er een menu verschijnt, met een recept dat het element met focus of hover aanwijst en eindigt in wat verschijnt. Een stap met key Tab telt daarvoor niet, want die legt het element vast dat vóór de toets focus had.",
        ]
      : [`${where}: ${OPERABLE_KIND_NL[group.kind]}${many} met de tekst "${group.text}" op ${place}${group.onlyNarrow ? " (alleen op een smal scherm)" : ""} staat niet in het sitemodel: geen recept van een onderdeel of proces raakt het aan, en geen onderdeel zonder recept noemt het.`];
  // A component without a recipe that names it, on none of these page types: the list of page types is what is wrong.
  const namedElsewhere = model.components.filter((component) => isRecipeless(component, group) && !candidatesFor(model, group, pageTypes, site).includes(component) && mentions(component, group).length > 0);
  for (const component of namedElsewhere.slice(0, 2)) lines.push(`Onderdeel "${component.id}" noemt het wel, maar heeft ${site ? "geen van de paginatypen waarop dit blok geteld is" : pageTypes.length > 1 ? "deze paginatypen niet" : "dit paginatype niet"} in pageTypes. Staat het daar ook, voeg ${site ? "die paginatypen toe, of geef het onderdeel \"pageTypes\": \"all\" als het op elke pagina staat" : "het paginatype toe aan pageTypes van dat onderdeel"}.`);
  // A component without a recipe of a fitting kind on each of these page types that does not say it is this: the explorer says whether it is.
  // Merged refusals share these components (see the key above), so naming it there covers every page type of the refusal.
  const unnamed = candidatesFor(model, group, pageTypes, site);
  const asOwn = first ? `met "${first}" in descriptionNl` : "met in descriptionNl wat het is";
  if (unnamed.length > 0 && namedElsewhere.length === 0 && first) {
    const ids = unnamed.length === 1 ? `Onderdeel "${unnamed[0]!.id}" heeft geen recept en is van een soort dat dit kan zijn, maar noemt het niet.` : `De onderdelen ${quotedList(unnamed.slice(0, 3).map((component) => component.id))} hebben geen recept en zijn van een soort dat dit kan zijn, maar noemen het niet.`;
    lines.push(`${ids} Is dit wat ${unnamed.length === 1 ? "dat onderdeel" : "een ervan"} bedoelt, noem dan "${first}" in descriptionNl of notOpenedNl van dat onderdeel. Anders leg je het vast als eigen onderdeel of proces met een recept dat het bedient. Lukt bedienen niet, dan als onderdeel met recipe null, ${asOwn} en in notOpenedNl wat je probeerde.`);
  } else lines.push(`Leg het vast als onderdeel of proces met een recept dat het bedient. Lukt bedienen niet, dan als onderdeel met recipe null, ${asOwn} en in notOpenedNl wat je probeerde.`);
  return lines.join(" ");
}
