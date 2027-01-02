/**
 * The gate of a finished evaluation: which of its observations can be measured again without an
 * agent, what of each observation is compared, and what the differences mean. Pure functions:
 * `commands/quick-from.ts` measures and calls these.
 *
 * An evaluation says per criterion which observations its verdict rests on. The verdict was given
 * once; here only the measurement is done again. So a difference is no verdict either: it says that
 * what the verdict rests on is not there any more as it was.
 */
import { canonicalJson } from "./canonical.ts";
import type { CriterionResult, Evaluation } from "./evaluation.ts";
import { coveringLayers, elementMark, orderProbe, spacingProbe, tabProbe, type GroupedElement, type TabStop } from "./quick.ts";
import { canonicalCommand } from "./verdict.ts";
import { compareCriterionIds, criterionById } from "./wcag.ts";
import type { Observation, Step, TargetRecord } from "../session/observations.ts";

export const GATE_SCHEMA = 1;

export const GATE_NOTICE_NL =
  "Deze poort speelt de metingen van een afgerond onderzoek opnieuw af, zonder taalmodel. Ze zegt of een meting nu anders uitvalt, niet of een criterium voldoet: het oordeel blijft dat van het onderzoek. Een plek die weg is, heet niet meer te meten en nooit opgelost.";

type Json = Record<string, unknown>;
const object = (value: unknown): Json => (value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {});
const list = <T = Json>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);
const text = (value: unknown): string => (typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "");

// ------------------------------------------------------------------------------------ facts

/** One thing an observation says, in a form two measurements can be held against each other by. */
export interface Fact {
  /** What it is about, in Dutch. */
  key: string;
  /** How much is wrong by this fact: 0 when nothing is, and a fact without a good or bad side is always 0. Null when the instrument could not tell. */
  bad: number | null;
  /** What was measured, for a reader and for "different, not worse". */
  value: string;
  /** Not repeatable enough to stop a pipeline on: more wrong counts as different, not as worse. */
  weak?: true;
}

const fact = (key: string, bad: number | boolean | null, value: unknown, weak = false): Fact => ({ key, bad: bad === null ? null : Number(bad), value: typeof value === "string" ? value : canonicalJson(value ?? null).trim(), ...(weak ? { weak: true as const } : {}) });

/** The result of the first method: for every measuring command that is the one of loep or of Chromium, which a replay runs too. */
const firstMethod = (result: Json): Json => object(object(list(result.methods)[0]).result);

/** States a control tells assistive technology. That it tells one at all is what a release loses; which value it has says how it stands. */
const TOLD_STATES = ["expanded", "checked", "selected", "pressed", "required", "invalid", "haspopup", "modal"];
const NO_ROLE = new Set(["", "none", "generic", "presentation"]);

function nameFacts(answer: Json): Fact[] {
  if (answer.ignored === true) return [fact("aanwezig voor hulpsoftware", true, "nee")];
  const role = text(answer.role);
  const states = object(answer.properties);
  const told = TOLD_STATES.filter((state) => state in states);
  return [
    fact("aanwezig voor hulpsoftware", false, "ja"),
    fact("heeft een naam", text(answer.name) === "", text(answer.name) === "" ? "nee" : "ja"),
    fact("naam", 0, text(answer.name)),
    fact("heeft een rol", NO_ROLE.has(role), role),
    ...told.map((state) => fact(`meldt de toestand ${state}`, false, String(states[state]))),
  ];
}

interface Judged {
  outcome?: string;
  ratio?: number | null;
}
/** Contrast of a group of pieces: how many are too low, and the lowest ratio. A piece the instrument could not decide leaves the group undecided, unless another one fails. */
function contrastFact(key: string, pieces: Judged[], low: string): Fact[] {
  const counted = pieces.filter((piece) => piece.outcome !== "exempt" && piece.outcome !== "tekstlink");
  if (counted.length === 0) return [];
  const failed = counted.filter((piece) => piece.outcome === low).length;
  const ratios = counted.map((piece) => piece.ratio).filter((ratio): ratio is number => typeof ratio === "number");
  const undecided = counted.some((piece) => piece.outcome === "cantTell");
  return [fact(key, failed === 0 && undecided ? null : failed, ratios.length > 0 ? `laagste verhouding ${Math.min(...ratios)}` : "niet te bepalen")];
}

function contrastFacts(measured: Json): Fact[] {
  const one = (value: unknown): Judged[] => (value ? [value as Judged] : []);
  return [...contrastFact("tekst met te weinig contrast", list<Judged>(measured.text), "failed"), ...contrastFact("grens van het bedieningselement met te weinig contrast", one(measured.control), "kandidaat"), ...contrastFact("afbeelding met te weinig contrast", one(measured.graphic), "kandidaat"), ...contrastFact("vormen met te weinig contrast", list<Judged>(measured.shapes), "kandidaat")];
}

function focusFacts(measured: Json): Fact[] {
  const focusable = fact("krijgt focus", measured.focusable !== true, measured.focusable === true ? "ja" : "nee");
  if (measured.focusable !== true) return [focusable];
  const share = measured.focusPixelShare;
  const notMeasured = Boolean(measured.focusNotMeasured) || typeof share !== "number";
  const ratio = measured.indicatorRatio;
  return [
    focusable,
    fact("focus is te zien", notMeasured ? null : share === 0, notMeasured ? "niet te bepalen" : share === 0 ? "nee" : "ja"),
    ...(typeof ratio === "number" ? [fact("contrast van de focusaanduiding is te laag", ratio < 3, ratio < 3 ? "ja" : "nee")] : []),
    fact("element met focus ligt onder iets anders", list(measured.coveredBy).length > 0, list(measured.coveredBy).length > 0 ? "ja" : "nee"),
  ];
}

function targetFacts(measured: Json): Fact[] {
  if (measured.control === false) return [fact("bedieningselement", 0, "nee")];
  if (measured.covered === true) return [fact("doel is te klein", null, "ligt onder iets anders")];
  const small = measured.largeEnough !== true && measured.inlineInText !== true && Boolean(measured.tooCloseTo);
  return [fact("bedieningselement", 0, "ja"), fact("doel is te klein en staat te dicht op een ander", small, small ? "ja" : "nee")];
}

const names = (items: Json[]): string => items.map((item) => `${text(item.tag)} ${text(item.text).slice(0, 40)}`.trim()).join("; ");

function overflowFacts(measured: Json): Fact[] {
  const offenders = list(measured.offenders);
  const scaling = object(measured.textScaling);
  const lost = list(object(measured.underFixedLayers).lines).filter((line) => line.outcome === "lost");
  return [
    fact("pagina schuift opzij", measured.horizontalScroll === true, measured.horizontalScroll === true ? "ja" : "nee"),
    fact("pagina kapt af wat voorbij de rand staat", "cutOffPastEdge" in measured, "cutOffPastEdge" in measured ? "ja" : "nee"),
    fact("onderdelen buiten beeld", offenders.length, names(offenders)),
    fact("tekst die onder een vaste laag blijft", lost.length, names(lost)),
    ...("textScaling" in measured ? [fact("tekst die niet tot 200 procent groeit", list(scaling.byNeither).length, names(list(scaling.byNeither)))] : []),
  ];
}

function rulesFacts(result: Json, criteria: readonly string[]): Fact[] {
  const elements = list<GroupedElement>(object(result.grouped).elements);
  return [...criteria].sort(compareCriterionIds).map((criterion) => {
    const agreed = elements.filter((element) => element.criterion === criterion && Object.values(element.verdicts ?? {}).filter((verdict) => verdict === "failed").length > 1);
    return fact(`plekken die twee of meer regelsets afkeuren onder ${criterion}`, agreed.length, agreed.map((element) => elementMark(element.where ?? null, null)).sort().join("; "));
  });
}

function taborderFacts(result: Json): Fact[] {
  const walk = firstMethod(result);
  const probes = tabProbe(result as Parameters<typeof tabProbe>[0]);
  const stops = list<TabStop & Json>(walk.stops);
  const count = (probe: string): string[] => probes.filter((seen) => seen.probe === probe).map((seen) => seen.element);
  // "limit-reached" is a walk that was cut off, not one that got caught.
  const outcome = text(walk.outcome);
  const caught = outcome !== "completed" && outcome !== "limit-reached";
  const layers = coveringLayers(result as Parameters<typeof coveringLayers>[0]);
  return [
    fact("wandeling met Tab loopt vast", caught, outcome),
    fact("stops zonder zichtbare focus", count("focus-invisible").length, count("focus-invisible").join("; ")),
    fact("stops onder iets anders", count("focus-covered").length, layers.join("; ")),
    fact("elementen die de focus weggooien", count("focus-thrown").length, count("focus-thrown").join("; ")),
    fact("volgorde van de stops", 0, stops.map((stop) => `${text(stop.tag)} ${text(stop.text).slice(0, 40)}`.trim()).join("; ")),
  ];
}

function orderFacts(measured: Json): Fact[] {
  const probes = orderProbe(measured as Parameters<typeof orderProbe>[0]);
  const of = (probe: string): string[] => probes.filter((seen) => seen.probe === probe).map((seen) => seen.element);
  return [fact("onderdelen op een andere plek dan in de code", of("order").length, of("order").join("; ")), fact("eigen plek in de tabvolgorde", of("tabindex").length, of("tabindex").join("; ")), fact("volgorde in de code", 0, names(list(measured.sequence)))];
}

/** What an action did to the page. That it did something is what most criteria ask; a page that goes elsewhere by itself is what 3.2.1 and 3.2.2 forbid. */
function actionFacts(command: string, result: Json, criteria: readonly string[]): Fact[] {
  const live = list<string>(result.liveRegionMessages).map(text);
  const delta = (after: string, before: string): number => Number(result[after] ?? 0) - Number(result[before] ?? 0);
  const [dialogs, expanded] = [delta("dialogsAfter", "dialogsBefore"), delta("expandedAfter", "expandedBefore")];
  const effects = [
    ...(result.navigated === true || result.urlChanged === true ? ["andere pagina of ander adres"] : []),
    ...(dialogs !== 0 ? [dialogs > 0 ? "venster open" : "venster dicht"] : []),
    ...(expanded !== 0 ? [expanded > 0 ? "uitgeklapt" : "ingeklapt"] : []),
    ...(list(result.appeared).length > 0 ? ["tekst erbij"] : []),
    ...(list(result.disappeared).length > 0 ? ["tekst weg"] : []),
  ];
  const focused = object(result.focus);
  const field = object(result.field);
  const stops = list(result.stops);
  const moves = command !== "tab" && command !== "hover";
  const unexpected = criteria.some((criterion) => criterion === "3.2.1" || criterion === "3.2.2");
  return [
    ...(moves ? [fact("de handeling doet iets", unexpected ? 0 : effects.length === 0, effects.join(", ") || "niets")] : [fact("gevolg van de handeling", 0, effects.join(", ") || "niets")]),
    ...(unexpected ? [fact("gaat vanzelf naar een andere pagina of opent een venster", result.navigated === true || dialogs > 0, effects.join(", ") || "niets")] : []),
    fact("melding voor hulpsoftware", live.length === 0, live.join("; ")),
    ...(result.focus !== undefined ? [fact("focus staat na de handeling op een element", result.focus === null, result.focus === null ? "nergens" : `${text(focused.tag)} ${text(focused.text).slice(0, 40)}`.trim())] : []),
    ...(result.field ? [fact("veld meldt een fout", 0, [text(field.ariaInvalid), text(field.validationMessage)].join(" ").trim() || "nee")] : []),
    ...(command === "tab"
      ? [
          fact("stops onder iets anders", stops.filter((stop) => list(stop.coveredBy).length > 0).length, names(stops.filter((stop) => list(stop.coveredBy).length > 0))),
          fact("volgorde van de stops", 0, names(stops)),
        ]
      : []),
  ];
}

function lookFacts(result: Json): Fact[] {
  const items = list(result.items);
  const nameOf = (item: Json): string => text(object(item.ax).name);
  const nameless = items.filter((item) => item.kind === "control" && object(item.ax).ignored !== true && nameOf(item) === "");
  const noAlt = items.filter((item) => item.kind === "image" && item.alt === null && nameOf(item) === "" && object(item.ax).ignored !== true);
  const headings = items.filter((item) => item.kind === "heading").map((item) => `${String(item.level ?? "?")} ${text(item.text).slice(0, 60)}`);
  const inert = items.filter((item) => item.kind === "clickable");
  return [
    fact("bedieningselementen zonder naam", nameless.length, names(nameless)),
    fact("afbeeldingen zonder tekstalternatief", noAlt.length, String(noAlt.length)),
    fact("klikbaar, maar geen bedieningselement", inert.length, names(inert)),
    fact("koppen in beeld", 0, headings.join("; ")),
  ];
}

function languageFacts(result: Json): Fact[] {
  const subject = object(result.subject);
  const wrong = list(result.blocks).filter((block) => block.verdict === "mismatch");
  const declared = text(subject.declared);
  return [fact("pagina zegt in welke taal ze is", declared === "", declared || "nee"), fact("opgegeven taal klopt niet", subject.verdict === "cantTell" ? null : subject.verdict === "mismatch", declared), fact("stukken tekst in een andere taal dan opgegeven", wrong.length, wrong.map((block) => `${text(block.declared)} ${text(block.text).slice(0, 40)}`).join("; "))];
}

function mediaFacts(result: Json): Fact[] {
  const elements = list(result.elements);
  const loud = elements.filter((element) => object(element.attributes).autoplay === true && element.audioTrack === true && element.muted !== true && element.canBePausedOrMuted === false);
  return [fact("geluid dat vanzelf start en niet te stoppen is", loud.length, String(loud.length)), fact("audio en video op de pagina", 0, elements.map((element) => text(element.tag)).join(", "))];
}

/**
 * What an observation says that a later measurement can be held against. Null for a command there is no
 * rule for: a difference in a picture or in raw source says nothing without someone who looks.
 */
export function factsOf(command: string, result: unknown, criteria: readonly string[]): Fact[] | null {
  const given = object(result);
  switch (canonicalCommand(command)) {
    case "name":
    case "ax":
      return nameFacts(Array.isArray(given.methods) ? firstMethod(given) : given);
    case "contrast":
      return contrastFacts(firstMethod(given));
    case "focus":
      return given.shown === false ? [fact("krijgt focus", null, "niet zichtbaar")] : focusFacts(firstMethod(given));
    case "target":
      return targetFacts(firstMethod(given));
    case "reflow":
    case "zoom":
      return overflowFacts(firstMethod(given));
    case "spacing": {
      // Not repeatable on a real site (validatie/snelle-meting), so it never stops a pipeline.
      const lost = spacingProbe(firstMethod(given) as Parameters<typeof spacingProbe>[0]).map((seen) => seen.element);
      return [fact("tekst die wegvalt bij ruimere tekstafstand", lost.length, lost.join("; "), true)];
    }
    case "rules":
      return rulesFacts(given, criteria);
    case "taborder":
      return taborderFacts(given);
    case "order":
      return orderFacts(firstMethod(given));
    case "lang":
      return languageFacts(given);
    case "media":
      return mediaFacts(given);
    case "look":
      return lookFacts(given);
    case "find":
      return [fact("gezochte elementen op de pagina", given.total === 0, String(given.total ?? 0)), fact("gezochte elementen in beeld", 0, String(Number(given.total ?? 0) - Number(given.hidden ?? 0)))];
    case "click":
    case "key":
    case "tab":
    case "type":
    case "select":
    case "hover":
      return actionFacts(command, given, criteria);
    default:
      return null;
  }
}

// ------------------------------------------------------------------------------------ comparing

export type ChangeKind = "worse" | "better" | "changed" | "undecided";
export interface GateChange {
  key: string;
  kind: ChangeKind;
  was: string;
  is: string;
}

/** Hold two measurements against each other. Null when the first says nothing that can be compared. */
export function compareFacts(was: readonly Fact[], is: readonly Fact[]): GateChange[] | null {
  const known = was.filter((entry) => entry.bad !== null);
  if (known.length === 0) return null;
  const now = new Map(is.map((entry) => [entry.key, entry]));
  const changes: GateChange[] = [];
  for (const before of known) {
    const after = now.get(before.key);
    const change = (kind: ChangeKind): number => changes.push({ key: before.key, kind, was: before.value.slice(0, 300), is: (after?.value ?? "niet gemeten").slice(0, 300) });
    // A state the element no longer tells is lost, not unmeasured.
    if (!after && before.key.startsWith("meldt de toestand")) change(now.get("aanwezig voor hulpsoftware")?.bad === 0 ? "worse" : "undecided");
    else if (!after || after.bad === null) change("undecided");
    else if (after.bad > before.bad!) change(before.weak ? "changed" : "worse");
    else if (after.bad < before.bad!) change("better");
    else if (after.value !== before.value) change("changed");
  }
  // An element that left the accessibility tree, or takes no focus any more, is worse by that one fact; what follows from it is not said again.
  return changes.some((change) => change.kind === "worse") ? changes.filter((change) => change.kind !== "undecided") : changes;
}

// ------------------------------------------------------------------------------------ planning

export type GateOutcome = "passed" | "failed";
export interface GateItem {
  observation: Observation;
  /** The criteria whose verdict rests on it. */
  criteria: { id: string; outcome: GateOutcome }[];
  /** Other observations that measured the same thing in the same state: measured again once. */
  same: string[];
}
export type SkipReason = "sent" | "after-walk" | "failed" | "no-page" | "no-rule" | "says-nothing";
export const SKIP_NL: Record<SkipReason, string> = {
  sent: "hangt aan een handeling die iets verstuurde, en de poort verstuurt niets",
  "after-walk": "hangt af van waar een wandeling met Tab eindigde, en die eindigt bij het afspelen ergens anders",
  failed: "eindigde in het onderzoek zelf in een fout",
  "no-page": "is niet op een pagina gemeten, maar aan een document, een beeld uit de run of de schermlezer op een Mac",
  "no-rule": "is een beeld, een stuk broncode of een handeling waarvoor er geen regel is om twee metingen te vergelijken",
  "says-nothing": "gaf in het onderzoek zelf geen uitkomst om mee te vergelijken",
};
export interface GatePlan {
  items: GateItem[];
  skipped: { observation: string; command: string; criteria: string[]; reason: SkipReason }[];
  /** Every criterion that was passed or failed, with how much of its evidence is measured again. */
  criteria: { id: string; outcome: GateOutcome; cited: number; guarded: number }[];
}

const sameStep = (a: Step, b: Step): boolean => a.command === b.command && canonicalJson(a.args) === canonicalJson(b.args) && canonicalJson(a.target) === canonicalJson(b.target);
const beginsWith = (steps: readonly Step[], first: readonly Step[]): boolean => first.length <= steps.length && first.every((step, index) => sameStep(step, steps[index]!));

/**
 * Whether an observation starts from where an earlier walk with Tab left the page: the part in view, or the
 * element with focus. A walk that is a step of a state is played without the second opinions of the session,
 * and then ends elsewhere. A measurement of one element, or of the whole page, does not depend on it.
 */
const dependsOnWalk = (observation: Observation): boolean =>
  observation.state.steps.some((step) => canonicalCommand(step.command) === "taborder") && ((observation.command === "look" && observation.options.full !== true) || observation.command === "tab" || observation.command === "key");

/** The observations a verdict of the evaluation names, over what was seen and what was found. */
export const citedBy = (criterion: Pick<CriterionResult, "observations" | "findings">): string[] => [...new Set([...criterion.observations, ...criterion.findings].flatMap((entry) => entry.evidence))];

/** Which observations to measure again, and why the others are not. `only` narrows it to some criteria. */
export function planGate(evaluation: Pick<Evaluation, "criteria">, observations: readonly Observation[], only?: readonly string[]): GatePlan {
  const byId = new Map(observations.map((observation) => [observation.id, observation]));
  // The states that exist only because something was sent: the steps up to and including the action that sent.
  const sending = observations.filter((observation) => (observation.writes?.length ?? 0) > 0 || (observation.replays?.length ?? 0) > 0);
  const afterSending = (observation: Observation): boolean =>
    sending.some((sent) => {
      const before = sent.state.steps.length;
      const step = observation.state.steps[before];
      return observation.state.start?.url === sent.state.start?.url && step !== undefined && step.command === sent.command && canonicalJson(step.target) === canonicalJson(sent.target?.path ?? null) && beginsWith(observation.state.steps, sent.state.steps);
    });
  const cited = new Map<string, GateItem["criteria"]>();
  const criteria: GatePlan["criteria"] = [];
  for (const criterion of evaluation.criteria) {
    if ((criterion.outcome !== "passed" && criterion.outcome !== "failed") || (only && !only.includes(criterion.id))) continue;
    const refs = citedBy(criterion);
    criteria.push({ id: criterion.id, outcome: criterion.outcome, cited: refs.length, guarded: 0 });
    for (const ref of refs) if (byId.has(ref)) cited.set(ref, [...(cited.get(ref) ?? []), { id: criterion.id, outcome: criterion.outcome }]);
  }
  const items = new Map<string, GateItem>();
  const skipped: GatePlan["skipped"] = [];
  for (const [id, of] of [...cited].sort(([a], [b]) => a.localeCompare(b))) {
    const observation = byId.get(id)!;
    const ids = of.map((criterion) => criterion.id);
    const skip = (reason: SkipReason): number => skipped.push({ observation: id, command: observation.command, criteria: ids, reason });
    if (observation.error) skip("failed");
    else if ((observation.writes?.length ?? 0) > 0 || (observation.replays?.length ?? 0) > 0 || afterSending(observation)) skip("sent");
    else if (!observation.state?.start) skip("no-page");
    else if (dependsOnWalk(observation)) skip("after-walk");
    else {
      const facts = factsOf(observation.command, observation.result, ids);
      if (facts === null) skip("no-rule");
      else if (facts.every((entry) => entry.bad === null)) skip("says-nothing");
      else {
        // A reference number is another number in another session; the element is named by its path.
        const args = observation.target ? observation.args.slice(1) : observation.args;
        const key = canonicalJson([observation.state.id, observation.command, args, observation.options, observation.target?.path ?? null]);
        const item = items.get(key);
        if (!item) items.set(key, { observation, criteria: of, same: [] });
        else {
          item.same.push(id);
          for (const criterion of of) if (!item.criteria.some((entry) => entry.id === criterion.id)) item.criteria.push(criterion);
        }
      }
    }
  }
  for (const criterion of criteria) for (const item of items.values()) if (item.criteria.some((entry) => entry.id === criterion.id)) criterion.guarded += 1;
  return { items: [...items.values()], skipped, criteria: criteria.sort((a, b) => compareCriterionIds(a.id, b.id)) };
}

/** How many steps at the start of these steps close a blocker of the site model: they may be missing when the notice is gone. */
export function closingSteps(steps: readonly Step[], blockers: readonly (readonly Step[])[]): number {
  return Math.max(0, ...blockers.filter((closer) => beginsWith(steps, closer)).map((closer) => closer.length));
}

// ------------------------------------------------------------------------------------ place

/** An element on the page of now, as `find` lists it. */
export type FoundElement = Pick<TargetRecord, "path" | "tag" | "role" | "text" | "heading">;
/**
 * Where the element of an observation is now. A replay goes by the path of the element, and one
 * card more on a page makes that the path of its neighbour: then nothing that comes out is about
 * the element of the evaluation.
 */
export type Place =
  /** At its path, or with the same words at another one. */
  | { at: "own" | "moved"; path: string[] }
  /** Something else is at its path, or the same with other words, and its own words are nowhere. */
  | { at: "replaced"; path: string[]; now: string }
  | { at: "gone" };

export const samePath = (a: readonly string[], b: readonly string[]): boolean => canonicalJson(a) === canonicalJson(b);
const sameWords = (a: string | null | undefined, b: string | null | undefined): boolean => text(a) === text(b);
/** A counter or a date that moved on is no other element. */
const withoutNumbers = (value: string | null | undefined): string => text(value).replace(/\d+/g, "0");

/** Whether what is at the path of the element is that element, as far as its words and its heading say. */
export function isOwnPlace(target: FoundElement, there: FoundElement): boolean {
  // Another role on the same words is what a measurement has to find, not another element.
  if (target.tag !== there.tag) return false;
  if (/^#[^ ]+$/.test(target.path.at(-1) ?? "")) return true;
  // An image or an icon has no words of its own: what it stands under has to do.
  return sameWords(target.text, there.text) && (text(target.text) !== "" || sameWords(target.heading, there.heading));
}

/** `there` is what is at the path now, `alike` every element of the page that may be the one that was measured. */
export function placeOf(target: FoundElement, there: FoundElement | null, alike: readonly FoundElement[]): Place {
  const here = there ?? alike.find((element) => samePath(element.path, target.path)) ?? null;
  if (here && isOwnPlace(target, here)) return { at: "own", path: target.path };
  const own = text(target.text) === "" ? [] : alike.filter((element) => element.tag === target.tag && element.role === target.role && sameWords(element.text, target.text));
  const underHeading = own.filter((element) => sameWords(element.heading, target.heading));
  const only = own.length === 1 ? own[0] : underHeading.length === 1 ? underHeading[0] : undefined;
  if (only) return { at: "moved", path: only.path };
  // More than one that could be it: measuring one of them says nothing about the others.
  if (own.length > 0 || !here) return { at: "gone" };
  // Only now, or the link to page 3 would pass for the one to page 2.
  if (here.tag === target.tag && text(target.text) !== "" && withoutNumbers(here.text) === withoutNumbers(target.text)) return { at: "own", path: target.path };
  return { at: "replaced", path: target.path, now: here.text };
}

export const GONE_NL = "het element is niet teruggevonden, niet op zijn plek en niet aan zijn tekst";

/** What a measurement says when something else may stand at the place: that it is wrong there still counts, that it is right there says nothing about the element that was measured. */
export function measuredAtPlace(measured: GateMeasured, place: Place): GateMeasured {
  if (place.at !== "replaced" || measured.status === "unmeasurable") return measured;
  const now = text(place.now).slice(0, 60);
  const noteNl = `op deze plek staat nu ${now ? `"${now}"` : "iets zonder tekst"}`;
  const changes = measured.changes.filter((change) => change.kind !== "better");
  return changes.length === 0 ? { status: "unmeasurable", changes: [], reasonNl: noteNl } : { status: "different", changes, reasonNl: noteNl };
}

// ------------------------------------------------------------------------------------ outcome

export type GateStatus = "same" | "different" | "unmeasurable";
/** What one replay gave. */
export interface GateMeasured {
  status: GateStatus;
  changes: GateChange[];
  /** Why it could not be measured, or what to know about the place where it was. */
  reasonNl: string | null;
}

export function measuredOf(changes: GateChange[]): GateMeasured {
  if (changes.length === 0) return { status: "same", changes, reasonNl: null };
  const undecided = changes.filter((change) => change.kind === "undecided");
  if (undecided.length > 0) return { status: "unmeasurable", changes, reasonNl: `het instrument kan niet meer bepalen: ${undecided.map((change) => change.key).join(", ")}` };
  return { status: "different", changes, reasonNl: null };
}

export interface GateEntry extends GateMeasured {
  observation: string;
  also: string[];
  command: string;
  criteria: GateItem["criteria"];
  /** Path and query of the page the state starts at, and of the page it was measured on when that is another. */
  path: string;
  width: number;
  scheme: string;
  /** The element, in words of the page. Null for a measurement of the whole page. */
  element: string | null;
  steps: number;
  /** Whether it stops a pipeline. */
  stops: boolean;
  /** Seen in one of two measurements only: stops nothing. */
  unstable?: true;
  /** The gate of the baseline had it already, with the same outcome. */
  known?: true;
}

export interface GateSummary {
  schema: number;
  kind: "quick-from";
  noticeNl: string;
  evaluation: { site: string; evaluatedAt: string; toolboxVersion: string; sealed: "whole" | "broken" | "none" };
  site: string;
  startedAt: string;
  finishedAt: string;
  strict: boolean;
  ok: boolean;
  counts: { measured: number; same: number; different: number; unmeasurable: number; stops: number };
  entries: GateEntry[];
  skipped: GatePlan["skipped"];
  criteria: GatePlan["criteria"];
}

/** Whether what a measurement gave stops a pipeline: worse anywhere, or a place under a passed criterion that cannot be measured any more. */
export function stopsPipeline(measured: GateMeasured, criteria: GateItem["criteria"], strict: boolean): boolean {
  if (measured.changes.some((change) => change.kind === "worse")) return true;
  const passed = criteria.some((criterion) => criterion.outcome === "passed");
  // The place of a finding that is gone is often its repair. It is said, never called solved, and it holds up no release.
  if (measured.status === "unmeasurable") return passed;
  return strict && passed && measured.status === "different";
}

/** The same outcome twice: the same status, and the same facts gone the same way. */
export const outcomeKey = (entry: Pick<GateEntry, "status" | "changes">): string => canonicalJson([entry.status, entry.changes.map((change) => [change.key, change.kind]).sort()]);

/** Of two measurements of the same thing, what both saw. A page that loads a part late gives a difference one time and not the next. */
export function confirmed(first: GateMeasured, second: GateMeasured): GateMeasured & { unstable?: true } {
  if (first.status === "same") return first;
  // Twice not as it was, and at least once not to be measured: that is what can be said of it.
  if (second.status !== "same" && (first.status === "unmeasurable" || second.status === "unmeasurable")) return second.status === "unmeasurable" ? second : first;
  const again = new Set(second.changes.map((change) => `${change.key}\n${change.kind}`));
  const both = first.changes.filter((change) => again.has(`${change.key}\n${change.kind}`));
  if (both.length > 0) return { ...measuredOf(both), ...(second.reasonNl ? { reasonNl: second.reasonNl } : {}) };
  return { ...first, unstable: true };
}

/** Hold the entries against an earlier gate: what differed then in the same way was accepted with it. */
export function markKnown(entries: GateEntry[], baseline: Pick<GateSummary, "entries">): void {
  const before = new Map(baseline.entries.filter((entry) => !entry.unstable).map((entry) => [entry.observation, `${outcomeKey(entry)}\n${canonicalJson(entry.changes.map((change) => change.is))}`]));
  for (const entry of entries) {
    if (entry.status === "same" || before.get(entry.observation) !== `${outcomeKey(entry)}\n${canonicalJson(entry.changes.map((change) => change.is))}`) continue;
    entry.known = true;
    entry.stops = false;
  }
}

export function gateCounts(entries: readonly GateEntry[]): GateSummary["counts"] {
  // What only one of two measurements saw is no difference.
  const of = (status: GateStatus): number => entries.filter((entry) => (entry.unstable ? "same" : entry.status) === status).length;
  return { measured: entries.length, same: of("same"), different: of("different"), unmeasurable: of("unmeasurable"), stops: entries.filter((entry) => entry.stops).length };
}

// ------------------------------------------------------------------------------------ words

const plural = (count: number, one: string, more: string): string => `${count} ${count === 1 ? one : more}`;
const KIND_NL: Record<ChangeKind, string> = { worse: "slechter", better: "de gemeten fout is hier weg", changed: "veranderd", undecided: "niet meer te bepalen" };
const cell = (value: string): string => value.slice(0, 100) || "leeg";

const criteriaNl = (criteria: GateItem["criteria"]): string => criteria.map((criterion) => `${criterion.id} (${criterion.outcome === "passed" ? "voldeed" : "voldeed niet"})`).join(", ");
const whereNl = (entry: GateEntry): string => `${entry.path}${entry.width !== 1280 ? `, ${entry.width} pixels breed` : ""}${entry.scheme === "dark" ? ", donker" : ""}${entry.steps > 0 ? `, na ${plural(entry.steps, "handeling", "handelingen")}` : ""}${entry.element ? `, ${entry.element}` : ""}`;

export function entryNl(entry: GateEntry): string {
  const what = entry.status === "unmeasurable" ? `niet meer te meten, ${entry.reasonNl ?? "zonder reden"}` : entry.changes.map((change) => `${change.key}: ${KIND_NL[change.kind]} (was: ${cell(change.was)}; is: ${cell(change.is)})`).join("; ") + (entry.reasonNl ? `; ${entry.reasonNl}` : "");
  return `${whereNl(entry)}. ${criteriaNl(entry.criteria)}, meting ${entry.command} uit waarneming ${entry.observation}: ${what}.`;
}

const SEAL_NL: Record<GateSummary["evaluation"]["sealed"], string> = {
  whole: "Het onderzoek is verzegeld en het zegel klopte bij het lezen.",
  broken: "Let op: het onderzoek is verzegeld, maar klopt niet meer met zijn zegel. Kijk met verify wat er is veranderd.",
  none: "Het onderzoek is niet verzegeld.",
};

export function gateMarkdown(summary: GateSummary): string {
  const { counts, entries } = summary;
  const lines = [`# Onderzoek opnieuw afgespeeld`, "", GATE_NOTICE_NL, "", `Onderzoek van ${summary.evaluation.evaluatedAt.slice(0, 10)}, gemaakt met loep ${summary.evaluation.toolboxVersion}. Gemeten op ${summary.site}, ${summary.finishedAt.slice(0, 10)}. ${SEAL_NL[summary.evaluation.sealed]}`, ""];
  lines.push("| Uitkomst | Metingen |", "|---|---|", `| Gelijk | ${counts.same} |`, `| Anders | ${counts.different} |`, `| Niet meer te meten | ${counts.unmeasurable} |`, "");
  const section = (title: string, intro: string, wanted: (entry: GateEntry) => boolean): void => {
    const found = entries.filter(wanted);
    if (found.length === 0) return;
    lines.push(`## ${title}`, "", intro, "", ...found.map((entry) => `- ${entryNl(entry)}`), "");
  };
  const open = (entry: GateEntry): boolean => !entry.stops && !entry.unstable && !entry.known && entry.status !== "same";
  section("Houdt de pipeline tegen", "Gezien in twee metingen. Een meting valt slechter uit dan in het onderzoek, of een plek waar een goedkeuring op rust is er niet meer.", (entry) => entry.stops);
  section("Plek van een bevinding niet meer te meten", "De plek van een afgekeurd criterium is weg of anders gebouwd. Dat kan de reparatie zijn, en het kan een andere fout zijn. Laat haar natoetsen met recheck.", (entry) => open(entry) && entry.status === "unmeasurable");
  section("Anders, zonder dat het de pipeline tegenhoudt", "De meting geeft iets anders dan in het onderzoek, en slechter is het niet aantoonbaar. Bij een naam, een kop of een volgorde weet alleen iemand die kijkt of het nog klopt. Een fout die hier weg is, is pas opgelost na recheck. Met --strict houdt een verschil onder een goedgekeurd criterium wel tegen.", (entry) => open(entry) && entry.status === "different");
  section("Al bekend uit de basislijn", "De vorige afspeling gaf hetzelfde verschil.", (entry) => entry.known === true);
  section("Niet bevestigd", "Gezien in één van twee metingen. Dat telt niet.", (entry) => entry.unstable === true);
  lines.push("## Wat deze poort niet bewaakt", "");
  const bare = summary.criteria.filter((criterion) => criterion.guarded === 0);
  const guarded = summary.criteria.length - bare.length;
  lines.push(`Van de ${plural(summary.criteria.length, "beoordeeld criterium", "beoordeelde criteria")} ${guarded === 1 ? "heeft er" : "hebben er"} ${guarded} minstens één meting die opnieuw is afgespeeld.`, "");
  if (bare.length > 0) lines.push(`Zonder zo'n meting: ${bare.map((criterion) => `${criterion.id}${criterionById(criterion.id) ? ` ${criterionById(criterion.id)!.titleNl}` : ""}`).join(", ")}. Hun oordeel rust op de veegronde, op een beeld of op tekst die iemand las.`, "");
  const reasons = new Map<SkipReason, number>();
  for (const entry of summary.skipped) reasons.set(entry.reason, (reasons.get(entry.reason) ?? 0) + 1);
  for (const [reason, count] of reasons) lines.push(`- ${plural(count, "waarneming", "waarnemingen")} niet afgespeeld: ${SKIP_NL[reason]}.`);
  if (reasons.size > 0) lines.push("");
  lines.push("Een pagina of onderdeel dat er sinds het onderzoek bij kwam, ziet deze poort niet. Draai daarvoor ook quick met een basislijn.", "");
  return `${lines.join("\n").trimEnd()}\n`;
}

/** The lines `quick --from` prints when it is done. */
export function gateDoneNl(summary: GateSummary, files: { markdown: string }): string {
  const { counts } = summary;
  const stopping = summary.entries.filter((entry) => entry.stops);
  return [
    `${plural(counts.measured, "meting", "metingen")} uit het onderzoek opnieuw afgespeeld: ${counts.same} gelijk, ${counts.different} anders, ${counts.unmeasurable} niet meer te meten.`,
    `${summary.criteria.filter((criterion) => criterion.guarded > 0).length} van de ${summary.criteria.length} beoordeelde criteria hebben een meting die is afgespeeld.`,
    ...(summary.evaluation.sealed === "broken" ? [SEAL_NL.broken] : []),
    stopping.length === 0 ? "Niets houdt de pipeline tegen." : `${plural(stopping.length, "meting houdt", "metingen houden")} de pipeline tegen:`,
    ...stopping.slice(0, 10).map((entry) => `  ${entryNl(entry)}`),
    ...(stopping.length > 10 ? [`  en nog ${stopping.length - 10}`] : []),
    `Zie ${files.markdown}`,
    "",
  ].join("\n");
}
