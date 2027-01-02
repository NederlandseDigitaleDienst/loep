import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync } from "node:fs";
import { recordTimeline } from "../lib/timeline.ts";
import { join } from "node:path";
import type { Browser, BrowserContext, Page } from "playwright";
import { call } from "../browser/call.ts";
import { confirmLogin, openContext, openTab, PAGE_LIMITS_MS, timeIsUp, tryPages, withPages } from "../browser/open.ts";
import { firstLineOf, launchBrowser, loadPage, loadSampled, markRefused, PageBusy, refusedSoFar, retryOnce, settlePage, type WriteGuard } from "../browser/session.ts";
import { whyNotAt } from "../browser/bans.ts";
import { bansOfRun } from "../lib/bans.ts";
import { isLogout, LoginExpired, runLoginMark, throwIfLoginExpired } from "../lib/login.ts";
import { canonicalJson, sha256, sha256File, slugForUrl, writeJson } from "../lib/canonical.ts";
import { RUN_FILES, writeEvidence } from "../lib/evidence-files.ts";
import { EvidenceRoom, sayRoom } from "../lib/evidence-room.ts";
import { measuredPages, pageKey, pageStampPath, readStamp, standsUnder, STATE_STAMP, STATES_UNITS, SWEEP_STAMP_VERSION, UNITS_VERSION, type Fresh } from "../lib/sweepstamp.ts";
import { inOrder, Slots, sweepAtOnce, Turns, withSpacing } from "../lib/atonce.ts";
import { stepStart, writeManifest } from "../lib/manifest.ts";
import { isNotMeasured, measuredOr, orNotMeasured } from "../lib/not-measured.ts";
import { loadRun, type FormErrorState, type PageData, type RunData, type States } from "../lib/rundata.ts";
import { writeOriginsOf, writesForRun, type WritePermission } from "../lib/writes.ts";
import { contextState, newTextWatch, where as placeOf, type Described, type TextWatch } from "../instruments/activate.ts";
import { DESKTOP, probeTrigger, type ModelPart, type RevealedEngines } from "../instruments/dialog.ts";
import { formKey, formShotName, probeForms } from "../instruments/forms.ts";
import { probeHoverTarget } from "../instruments/hover.ts";
import { browserListeners, firstKeyReaction, KEYS, leaveTextEntry, probeArrowFocus, type FreshPage } from "../instruments/keys.ts";
import { arrowReach, triesArrows } from "../instruments/keyboard.ts";
import { progressLine, sayingItRuns, STILL_RUNNING_MS } from "../instruments/limit.ts";
import { ProgressFile } from "../lib/progress.ts";
import { copy, note, reachedCap, TracedSet, Units, type TracedStore, type UnitsFile } from "../lib/units.ts";
import { DELEGATING, DOWN_EVENTS, downEventTargets, downKind, probeDownEvent, type DownTarget } from "../instruments/pointer.ts";
import { MAX_SETTINGS, probeSettings, watchWrites } from "../instruments/settings.ts";
import { OriginBlocked, SiteUnavailable, throwIfSiteUnavailable } from "../session/blockade.ts";
import { holds } from "../session/recipe.ts";
import type { Surface } from "../session/surface.ts";
import { ModelSweep, type StateOpener } from "./modelsweep.ts";

/** Where the probes reached each embedded window of the sample: on the page it stands on, or on its own and why. */
type Embedded = NonNullable<States["embedded"]>[number];

/**
 * One group of probes that runs on its own: its own guard, so that nothing a probe submits reaches a
 * server while another group loads a page, its own copy of the sweep for the blockers it closes, and
 * what it skipped and where it reached each embedded window. The groups are taken together in a fixed
 * order, so what is written does not depend on whether they ran one after the other or at the same time.
 */
interface Lane {
  guard: WriteGuard;
  /** Set when the run has a site model: closes what covers a page before a probe acts on it. */
  sweep: ModelSweep | null;
  skipped: { page: string; step: string }[];
  windows: Map<string, Embedded>;
  /** The group of probes this lane runs, for the progress of the step. */
  group?: StatesGroup;
}

/** The five groups of probes, in the order their findings are taken. `estimate` reckons with the same five. */
export const STATES_GROUPS = ["forms", "keys", "keysInStates", "pointer", "arrows"] as const;
export type StatesGroup = (typeof STATES_GROUPS)[number];
/** How far each group is while the command runs; null outside it. */
let progress: ProgressFile | null = null;

/** The group of the whole command, and of every probe that runs outside a group. */
const mainLane: Lane = { guard: { active: false, blocked: 0 }, sweep: null, skipped: [], windows: new Map() };
const lanes = new AsyncLocalStorage<Lane>();
const lane = (): Lane => lanes.getStore() ?? mainLane;
// What the guard of the lane refused so far: socket messages, and navigations it answered with "no content" that a probe cannot see fail (#860).
const refusedInLane = (): number => refusedSoFar(lane().guard);
const socketMessagesSent = (): number => lane().guard.sent ?? 0;
/** Where a blocker came up again: the group of probes that loaded the page, so the dossier can name the probes it stood in the way of. */
const dismissedDuring = (): string => `states:${lane().group ?? "other"}`;

/** A browser context in the group that runs now, in the default window or in another size. */
type OpenContext = (viewport?: { width: number; height: number }) => Promise<BrowserContext>;

/**
 * The browsers all groups of probes share, and how many pages one group goes over at the same time.
 * A piece of work that has a browser open holds a slot; together they never hold more than `atOnce`.
 */
let budget = { atOnce: 1, slots: new Slots(1) };

/** A lane of its own for work next to other work of the same group: a fork of the group's sweep, with notes of its own, in the progress of the group. */
function laneOf(group: Lane): Lane {
  const fork = group.sweep?.fork() ?? null;
  return { guard: fork?.guard ?? { active: false, blocked: 0 }, sweep: fork, skipped: [], windows: new Map(), ...(group.group ? { group: group.group } : {}) };
}

/** What a lane noted beside the results of one unit of probes: what it skipped, where it reached embedded windows, the blockers it closed, the write requests it refused and the socket messages it held back. */
interface LaneNotes {
  skipped: Lane["skipped"];
  windows: [string, Embedded][];
  sweep: ReturnType<ModelSweep["since"]> | null;
  blocked: number;
}

/** How a unit of `Units` takes what the lane it runs in noted, and puts it back when a later run keeps the unit. */
const laneNotes = {
  mark: (): { skipped: number; windows: Map<string, { apartNl: string | null; failed: number }>; sweep: ReturnType<ModelSweep["mark"]> | null; blocked: number } => {
    const own = lane();
    return { skipped: own.skipped.length, windows: new Map([...own.windows].map(([label, entry]) => [label, { apartNl: entry.apartNl, failed: entry.failedNl.length }])), sweep: own.sweep?.mark() ?? null, blocked: own.guard.blocked };
  },
  since: (from: unknown): LaneNotes => {
    const mark = from as ReturnType<typeof laneNotes.mark>;
    const own = lane();
    const windows: [string, Embedded][] = [];
    for (const [label, entry] of own.windows) {
      const before = mark.windows.get(label);
      if (!before) windows.push([label, { ...entry, failedNl: [...entry.failedNl] }]);
      else if (entry.apartNl !== before.apartNl || entry.failedNl.length > before.failed) windows.push([label, { ...entry, apartNl: entry.apartNl !== before.apartNl ? entry.apartNl : null, failedNl: entry.failedNl.slice(before.failed) }]);
    }
    return { skipped: own.skipped.slice(mark.skipped), windows, sweep: mark.sweep && own.sweep ? own.sweep.since(mark.sweep) : null, blocked: own.guard.blocked - mark.blocked };
  },
  restore: (notes: LaneNotes): void => {
    const own = lane();
    own.skipped.push(...notes.skipped);
    takeWindows(own.windows, new Map(notes.windows));
    if (notes.sweep) own.sweep?.restore(notes.sweep);
    own.guard.blocked += notes.blocked;
  },
};

/** A control a run in which someone is logged in, or one with bans, leaves alone on purpose: no gap, the same in every run. */
const LEFT_ALONE = /: (?:logt uit|niet toegestaan), niet bediend$/;

/** Whether what a unit noted lets a later sweep keep it: nothing skipped or failed, and every blocker closed. A unit with a gap is measured again, which may close it. */
const notesClean = (notes: LaneNotes): boolean =>
  notes.skipped.every((entry) => LEFT_ALONE.test(entry.step)) && notes.windows.every(([, entry]) => entry.failedNl.length === 0) && (notes.sweep?.dismissals ?? []).every((entry) => entry.dismissed);

/**
 * The units of the probes in this run, and what each page and state of the sample was measured as: a unit of a
 * page is kept by a later sweep only when `collect` left the page as it was, a unit of a state when the state was
 * captured as it was. Outside a run of `states`, as when a test calls a probe, nothing is kept.
 */
let memo: { units: Units; page: (data: PageData) => string | null; state: (opener: StateOpener) => string | null } = { units: new Units(null), page: () => null, state: () => null };
/** The key of a unit from the things it depends on; null when one of them is not known. */
const unitKey = (...parts: unknown[]): string | null => (parts.some((part) => part === null || part === undefined) ? null : sha256(canonicalJson(parts)));

/** Take over what a lane noted, after what was taken over before: as one lane would hold it that did both one after the other. */
function takeLane(into: Lane, from: Lane): void {
  if (into.sweep && from.sweep) into.sweep.absorb(from.sweep);
  else into.guard.blocked += from.guard.blocked;
  into.skipped.push(...from.skipped);
  takeWindows(into.windows, from.windows);
}

/**
 * Work on each of `count` pages of the group that runs now, as many at the same time as the budget
 * allows: each page in a browser slot and a lane of its own, so that one page that silences its
 * sockets does not let another speak. What the pages noted is taken over in their order, and the
 * results come back in that order, as with one page after the other.
 */
function perPage<T>(count: number, work: (index: number) => Promise<T>): Promise<T[]> {
  const group = lane();
  const own: Lane[] = [];
  return inOrder(
    count,
    budget.atOnce,
    (index) => {
      own[index] = laneOf(group);
      return budget.slots.run(() => lanes.run(own[index]!, () => work(index)));
    },
    (index) => takeLane(group, own[index]!),
  );
}

/**
 * Two parts of one group at the same time, each with notes of its own, taken over first of the
 * one and then of the other. Both are waited for before a failure is passed on, so that no page is
 * still open when the browser closes.
 */
async function besideEachOther<A, B>(one: () => Promise<A>, other: () => Promise<B>): Promise<[A, B]> {
  const group = lane();
  const own = [laneOf(group), laneOf(group)] as const;
  const [first, second] = await Promise.allSettled([lanes.run(own[0], one), lanes.run(own[1], other)]);
  takeLane(group, own[0]);
  takeLane(group, own[1]);
  if (first.status === "rejected") throw first.reason;
  if (second.status === "rejected") throw second.reason;
  return [first.value, second.value];
}

/** Work in a browser context of its own, closed afterwards. */
const inContext = <T>(open: OpenContext, viewport: { width: number; height: number } | undefined, work: (context: BrowserContext) => Promise<T>): Promise<T> => withPages(null, async () => work(await open(viewport)));

/**
 * The most controls the hover probe points at in the pages of the sample. It counts kinds of control, not controls:
 * of each kind a few are pointed at, so the number that is reached follows the design of a site and not its size.
 * Far above what a site has; when it is reached all the same, the output names the kinds that were left out.
 */
export const MAX_HOVER_TARGETS = 400;
/** How many controls of one kind are pointed at. The second one shows whether the first was an exception. */
const HOVER_EXAMPLES_PER_KIND = 2;
const MOBILE = { width: 360, height: 740 };
/**
 * How many kinds of control the press probe tries on the pages; the output names what was left out. A kind is a look,
 * a place and the code that hears the press, not a name, so the number follows the design of a site and not its size.
 * The states of the model are not held to it: they are few, they come last, and a form that only exists in a state has
 * the controls where a press matters most.
 */
export const MAX_DOWN_TARGETS = 600;
/** A probe in a state of the model opens the state again when what it did closed it, at most this often. */
const MAX_REOPENINGS = 12;
/** What is found in the narrow window is counted apart from the same control in the default window: it can look and behave differently there. */
const NARROW_KEY = "smal|";
const DEFAULT_WIDTH = 1280;
/** A state that was recorded in a window narrower than this is a state of the narrow layout. */
const NARROW_BELOW = 768;
const MAX_KEY_REACTIONS_IN_STATE = 8;
const EXAMPLES_NOT_EXAMINED = 25;

const STEP_TIMEOUT_MS = PAGE_LIMITS_MS.step;
/** Each kind of setting is changed once in a run. */
const seenSettings = new TracedSet("settings");
/** The limit check of the settings probe on a set of states: noted, so that a unit holds also when the set is larger than before. */
const settingsFull = (seen: Set<string>) => (cap: number): boolean => reachedCap(seen, cap);

/**
 * Run one probe step with a time limit. A page that never settles must not stall the
 * whole run; the step is recorded as not examined instead. What the step opened is closed
 * when it ends or the time is up, so that the probe it gives up on cannot send a form after
 * the step is over (#723).
 */
async function withinTime<T>(page: string, step: string, fallback: T, work: () => Promise<T>, limitMs = STEP_TIMEOUT_MS): Promise<T> {
  const outcome = await sayingItRuns(`states ${page} ${step}`, () => tryPages(limitMs, work));
  if (outcome.ok) return outcome.value;
  // A session that ran out, or a site that is down, is no step that was skipped: the command stops.
  throwIfLoginExpired();
  throwIfSiteUnavailable();
  lane().skipped.push({ page, step: `${step}: ${outcome.reason}` });
  process.stderr.write(`states ${page} ${step} overgeslagen: ${outcome.reason}\n`);
  return fallback;
}

/** Say which probe starts on which page or state, and how far along it is. */
const say = (probe: string, index: number, total: number, what: string): void => {
  const group = lane().group;
  if (group) progress?.tick(group, probe, index, total);
  process.stderr.write(progressLine("states", probe, index, total, what));
};
/** One page or state of a probe: a line when it starts, and a line every half minute while it is busy. */
const step = <T>(probe: string, index: number, total: number, what: string, work: () => Promise<T>): Promise<T> => {
  say(probe, index, total, what);
  return sayingItRuns(`states ${probe} ${index + 1}/${total} ${what}`, work);
};

/** A page of the sample that did not load, also not the second time: the probe that wanted it is noted as not done and the command goes on. */
class PageNotLoaded extends Error {}

/**
 * Load a page of the sample normally, then silence its sockets: from here on only probes act on it.
 * An embedded window is opened the way the sweep measures it: on the page it stands on, with the
 * frame handed to the probe as a page. When it is not there it is opened on its own, and that is kept.
 * A page that does not load is tried once more, as `collect` and `contrast` do.
 */
async function freshPage(context: BrowserContext, data: PageData): Promise<Page> {
  const { guard, sweep, windows } = lane();
  // A step that ran out must not let the pages of the next one speak.
  if (timeIsUp()) throw new PageBusy("de tijd voor deze pagina is op");
  guard.active = false;
  const mark = sweep?.mark();
  const { page, placement } = await retryOnce(`states ${data.label} ${data.item.url}`, async () => {
    // A try that failed leaves no closed blocker behind.
    if (mark) sweep?.rewind(mark);
    const tab = await openTab(context, sweep);
    try {
      return await loadSampled(tab, data.item, async (loaded) => void (await sweep?.dismiss(context, loaded, dismissedDuring())));
    } catch (error) {
      await tab.close().catch(() => undefined);
      throw error;
    }
  }).catch((error: Error) => {
    throwIfLoginExpired();
    throwIfSiteUnavailable();
    if (error instanceof LoginExpired || error instanceof SiteUnavailable) throw error;
    throw new PageNotLoaded(error instanceof OriginBlocked ? error.message : `de pagina laadde ook bij de tweede poging niet (${firstLineOf(error)})`);
  });
  if (placement) {
    const known = windows.get(data.label) ?? { page: data.label, url: data.item.url, inPlaceOn: placement.inPlaceOn, apartNl: placement.apartNl, failedNl: [] };
    // Once on its own is what the reader has to know, also when other probes found the window in place.
    if (placement.apartNl) Object.assign(known, { inPlaceOn: null, apartNl: placement.apartNl });
    windows.set(data.label, known);
  }
  guard.active = true;
  return page;
}

/** Bring a page that a probe navigated away from back to the page under test, as a fresh page is. */
const restore = (context: BrowserContext, data: PageData) => async (page: Page): Promise<void> => {
  const { guard, sweep } = lane();
  guard.active = false;
  const frame = page.mainFrame();
  if (frame.parentFrame()) {
    // An embedded window that went elsewhere goes back to its own address; the page around it stays as it is.
    await frame.goto(data.item.url, { waitUntil: "load", ...(data.item.embeddedOn?.[0] ? { referer: data.item.embeddedOn[0] } : {}) });
    await settlePage(page);
  } else {
    await loadPage(page, data.item.url, data.item.embeddedOn?.[0]);
    await sweep?.dismiss(context, page, dismissedDuring());
  }
  guard.active = true;
};

/**
 * One probe on one page. Inside an embedded window a probe that fails is written down as not
 * done there and the rest goes on; on a page of the site a failure stops the command, as it did,
 * unless the page did not load twice or no longer answers: then the probe is written down as not done there.
 */
async function inWindow<T>(data: PageData, probeNl: string, fallback: T, work: () => Promise<T>): Promise<T> {
  try {
    return await withPages(PAGE_LIMITS_MS.pageProbe, work);
  } catch (error) {
    throwIfLoginExpired();
    throwIfSiteUnavailable();
    const reason = firstLineOf(error);
    const { skipped: skippedSteps, windows } = lane();
    if (!data.item.embeddedOn?.length) {
      if (!(error instanceof PageNotLoaded || error instanceof PageBusy)) throw error;
      skippedSteps.push({ page: data.label, step: `${probeNl}: ${reason}` });
      process.stderr.write(`states ${data.label} ${probeNl} overgeslagen: ${reason}\n`);
      return fallback;
    }
    const known = windows.get(data.label) ?? { page: data.label, url: data.item.url, inPlaceOn: null, apartNl: null, failedNl: [] };
    known.failedNl.push(`${probeNl}: ${reason}`);
    windows.set(data.label, known);
    skippedSteps.push({ page: data.label, step: `${probeNl} in het ingesloten venster: ${reason}` });
    process.stderr.write(`states ${data.label} ${probeNl} in het ingesloten venster overgeslagen: ${reason}\n`);
    return fallback;
  }
}

/** What the form probe of a step did before the step ended: the forms it finished, and those it really sent (#723). */
interface FormsDuringStep {
  done: FormErrorState[];
  sent: FormErrorState[];
}

/** The form steps of the command that runs now: what they sent is kept when the command stops halfway. */
const formSteps: FormsDuringStep[] = [];
const formStep = (): FormsDuringStep => {
  const step: FormsDuringStep = { done: [], sent: [] };
  formSteps.push(step);
  return step;
};

/**
 * Per page: what changes by itself, watched once and shared by the triggers there, at every window size (#836). A unit
 * of the form probe notes what it found here when it begins and what it leaves when it ends, so that a later run that
 * keeps the unit on the wide screen leaves the same watch for the narrow one.
 */
class TextWatches implements TracedStore {
  private readonly watches = new Map<string, TextWatch>();
  private static plain = (watch: TextWatch | undefined): string | null => (watch ? canonicalJson({ patterns: [...watch.patterns].sort(), regions: [...watch.regions].sort(), watched: watch.watched }) : null);
  private static from = (plain: string): TextWatch => {
    const parsed = JSON.parse(plain) as { patterns: string[]; regions: string[]; watched: boolean };
    return { patterns: new Set(parsed.patterns), regions: new Set(parsed.regions), watched: parsed.watched };
  };

  of(label: string): TextWatch {
    const watch = this.watches.get(label) ?? newTextWatch();
    this.watches.set(label, watch);
    return watch;
  }

  /** What a unit on this page finds when it begins. */
  begin(label: string): void {
    note("textWatch", "is", label, TextWatches.plain(this.watches.get(label)));
  }

  /** What a unit on this page leaves when it ends. */
  end(label: string): void {
    note("textWatch", "set", label, TextWatches.plain(this.watches.get(label)));
  }

  clear(): void {
    this.watches.clear();
  }

  snapshot(): unknown {
    return [...this.watches].map(([label, watch]) => [label, TextWatches.plain(watch)]);
  }

  restore(snapshot: unknown): void {
    this.watches.clear();
    for (const [label, plain] of snapshot as [string, string][]) this.watches.set(label, TextWatches.from(plain));
  }

  replay(op: string, args: unknown[]): boolean {
    const [label, plain] = args as [string, string | null];
    if (op === "is") return TextWatches.plain(this.watches.get(label)) === plain;
    if (op !== "set") return false;
    if (plain === null) this.watches.delete(label);
    else this.watches.set(label, TextWatches.from(plain));
    return true;
  }
}
const textWatches = new TextWatches();
/** How often a run lets the rule engines look at what an expander revealed: an FAQ of many questions shares one build. */
const REVEALED_ENGINE_RUNS = 30;
/**
 * What is left of that budget in this run, and how much each page used. The triggers go one after the other in the order
 * of the pages, so the same run spends it on the same triggers. Both are set back at the start of every run: a count of
 * an earlier run in the same process (a test that sweeps twice) would leave the engines out on other triggers.
 */
class EngineBudget implements RevealedEngines, TracedStore {
  left = REVEALED_ENGINE_RUNS;
  readonly perPage = new Map<string, number>();

  reset(): void {
    this.left = REVEALED_ENGINE_RUNS;
    this.perPage.clear();
  }

  spent(): boolean {
    const spent = this.left <= 0;
    note("engines", "spent", spent);
    return spent;
  }

  fullOn(label: string, limit: number): boolean {
    const full = (this.perPage.get(label) ?? 0) >= limit;
    note("engines", "full", label, limit, full);
    return full;
  }

  take(label: string): void {
    note("engines", "take", label);
    this.left--;
    this.perPage.set(label, (this.perPage.get(label) ?? 0) + 1);
  }

  snapshot(): unknown {
    return { left: this.left, perPage: [...this.perPage] };
  }

  restore(snapshot: unknown): void {
    const { left, perPage } = snapshot as { left: number; perPage: [string, number][] };
    this.left = left;
    this.perPage.clear();
    for (const [label, count] of perPage) this.perPage.set(label, count);
  }

  replay(op: string, args: unknown[]): boolean {
    if (op === "spent") return this.left <= 0 === args[0];
    if (op === "full") return ((this.perPage.get(args[0] as string) ?? 0) >= (args[1] as number)) === args[2];
    if (op !== "take") return false;
    this.left--;
    this.perPage.set(args[0] as string, (this.perPage.get(args[0] as string) ?? 0) + 1);
    return true;
  }
}
const revealedEngines = new EngineBudget();

/** The states of the site model a trigger can open on the page itself: a component with a recipe and a postcondition outside an embedded window. */
function modelParts(): ModelPart[] {
  return modelPartsOf(lane().sweep);
}

function modelPartsOf(sweep: ModelSweep | null): ModelPart[] {
  const model = sweep?.model;
  if (!model) return [];
  return model.components.flatMap((component) => (component.recipe && component.postcondition && !component.frame && !component.postcondition.frame ? [{ id: component.id, postcondition: component.postcondition }] : []));
}

/**
 * What makes two buttons one: the same element, words and part of the page. Buttons without words or label would all be one
 * in the same part, a menu and a card that turns over alike: those also need the same place in the code, apart from its numbers.
 */
const triggerKey = (trigger: Described): string =>
  `${trigger.tag}|${trigger.text.slice(0, 40)}|${trigger.ariaLabel}|${trigger.region}${trigger.text === "" && !trigger.ariaLabel ? `|${placeOf(trigger).replace(/:nth-of-type\(\d+\)/g, "").replace(/\d+/g, "#")}` : ""}`;

/** How often an answer with the same words in the same part of the page is pressed again for another question: a question that names its page would be a new one everywhere. */
export const MAX_SAME_ANSWER = 4;
/** How many answers are pressed in one state of the model: each on an opening of its own, and a state opens at most `MAX_REOPENINGS` times. */
const MAX_ANSWERS_IN_STATE = 8;

/** A button of the page as `triggers` finds it; `question` when it is one of the answers to a question, `inForm` when it can send a form. */
type Trigger = Described & { question?: string; inForm?: true };

/**
 * Which buttons were pressed in this run. A button is pressed once, on the first page that has it: the same words in the same
 * part of the page. The answers to a question are told apart by their question as well, so "Nee" below one question does
 * not stand for "Nee" below another.
 */
export class ButtonsPressed {
  readonly seen = new TracedSet("triggers");
  readonly answers = new TracedSet("answers");

  /**
   * Take a button on: null when it was pressed before. `extra` says that nothing may leave the page meanwhile: an answer
   * that can send its form, or one that is pressed only because its question is another.
   */
  take(trigger: Trigger): { extra: boolean } | null {
    const key = triggerKey(trigger);
    const first = !this.seen.has(key);
    if (first) this.seen.add(key);
    if (trigger.question === undefined) return first ? { extra: false } : null;
    const asked = `${key}|${trigger.question}`;
    if (this.answers.has(asked)) return null;
    if (!first) {
      const turn = Array.from({ length: MAX_SAME_ANSWER - 1 }, (_, index) => `#${index + 2}|${key}`).find((mark) => !this.answers.has(mark));
      if (turn === undefined) return null;
      this.answers.add(turn);
    }
    this.answers.add(asked);
    return { extra: !first || trigger.inForm === true };
  }

  /** How many buttons were pressed. */
  get count(): number {
    return this.seen.size + [...this.answers].filter((entry) => entry.startsWith("#")).length;
  }
}

async function triggerOnFreshPage(context: BrowserContext, data: PageData, trigger: Described, runDir: string, viewport: string, claimForm: (form: FormErrorState) => boolean, forms?: FormsDuringStep, holdAll = false): ReturnType<typeof probeTrigger> {
  const textWatch = textWatches.of(data.label);
  const page = await freshPage(context, data);
  return await probeTrigger(page, trigger, {
    label: data.label,
    url: data.item.url,
    outDir: runDir,
    viewport,
    socketMessagesBlocked: refusedInLane,
    socketMessagesSent,
    seenSettings,
    settingsFull: settingsFull(seenSettings),
    // Where nothing may leave, a form that opens is not tried either: claiming it here would keep the probe of the forms from it.
    claimForm: holdAll ? () => false : claimForm,
    ...(holdAll ? { holdAll } : {}),
    textWatch,
    modelParts: modelParts(),
    revealedEngines,
    ...(forms !== undefined ? { onFormDone: (form: FormErrorState) => forms.done.push(form), onFormSend: (form: FormErrorState) => forms.sent.push(form) } : {}),
  });
}

async function probeSingleKeys(open: OpenContext, pages: PageData[]): Promise<States["singleKeys"]> {
  const perPageFound = await perPage(pages.length, (index) => {
    const data = pages[index]!;
    return memo.units.unit(`keys:${data.item.slug}`, memo.page(data), () => singleKeysOnPage(open, data, index, pages.length), laneNotes, { stands: (_found, noted) => notesClean(noted) });
  });
  return { pagesExamined: pages.length, keysPressed: KEYS, reactions: perPageFound.flatMap((found) => found.reactions), unattributed: perPageFound.flatMap((found) => found.unattributed) };
}

type KeysOnPage = { reactions: States["singleKeys"]["reactions"]; unattributed: NonNullable<States["singleKeys"]["unattributed"]> };

/** The single keys on one page of the sample: after a reaction the page loads again and the rest of the keys follow. */
async function singleKeysOnPage(open: OpenContext, data: PageData, index: number, of: number): Promise<KeysOnPage> {
  const found: KeysOnPage = { reactions: [], unattributed: [] };
  await step("toetsen", index, of, data.label, () =>
    inContext(open, undefined, (context) =>
      inWindow(data, "losse toetsen", undefined, async () => {
        for (let rest = KEYS; rest.length > 0; ) {
          const page = await freshPage(context, data);
          const { reaction, unattributed, next } = await firstKeyReaction(page, rest, async () => {
            const again = await freshPage(context, data);
            return { page: again, close: () => again.close() };
          });
          await page.close();
          found.unattributed.push(...unattributed.map((change) => ({ page: data.label, ...change })));
          if (reaction) found.reactions.push({ page: data.label, key: reaction.key, change: reaction.change, details: reaction.details });
          rest = next === null ? [] : rest.slice(next);
        }
      }),
    ),
  );
  return found;
}

type StateKeys = NonNullable<States["singleKeys"]["states"]>[number];

/** The single keys in one state of the model. After a reaction the state is opened again and the rest of the keys follow. */
async function keysInState(opener: StateOpener & { open: NonNullable<StateOpener["open"]> }): Promise<StateKeys> {
  const row: StateKeys = { state: opener.base.id, examined: false, reasonNl: null, focusAfterOpening: null, focusTakenOutOfTextField: false, keysPressed: 0, reactions: [] };
  /** The state once more, with focus where the keys were pressed the first time; null when it is not there again. */
  const again = async (): Promise<FreshPage | null> => {
    const { reached, surface, post } = await opener.open();
    const close = async (): Promise<void> => void (await surface?.context.close().catch(() => undefined));
    if (reached && surface && (!(await leaveTextEntry(surface.page)).moved || !post || (await holds(surface.page, post)).holds)) return { page: surface.page, close };
    await close();
    return null;
  };
  let rest = KEYS;
  while (rest.length > 0 && row.reactions.length <= MAX_KEY_REACTIONS_IN_STATE) {
    const opened = await opener.open();
    try {
      if (!opened.reached || !opened.surface) return { ...row, reasonNl: opened.reasonNl ?? "de toestand is niet bereikt" };
      const { page } = opened.surface;
      const focus = await leaveTextEntry(page);
      row.focusAfterOpening = focus.focusWas;
      row.focusTakenOutOfTextField = focus.moved;
      if (focus.moved && opened.post && !(await holds(page, opened.post)).holds) return { ...row, reasonNl: "na het openen stond de focus in een invoerveld, waar een letter invoer is; toen de focus eruit werd gehaald, sloot het onderdeel" };
      const { reaction, unattributed, next } = await firstKeyReaction(page, rest, again);
      row.examined = true;
      if (unattributed.length > 0) row.unattributed = [...(row.unattributed ?? []), ...unattributed];
      if (reaction) row.reactions.push({ key: reaction.key, change: reaction.change });
      rest = next === null ? [] : rest.slice(next);
      row.keysPressed = KEYS.length - rest.length;
    } finally {
      await opened.surface?.context.close().catch(() => undefined);
    }
  }
  return rest.length > 0 ? { ...row, reasonNl: `gestopt na ${row.reactions.length} reacties`, keysNotPressed: rest } : row;
}

/** The single keys in every state of the model: a shortcut that only works while a dialog or panel is open is found there. */
export async function probeSingleKeysInStates(model: ModelSweep): Promise<StateKeys[]> {
  const rows: StateKeys[] = [];
  // A blocker is the same at every size and scheme; its first variant stands for it.
  const openers = model.openers().filter((entry) => entry.primary);
  for (const [index, opener] of openers.entries()) {
    const notExamined = (reasonNl: string): StateKeys => ({ state: opener.base.id, examined: false, reasonNl, focusAfterOpening: null, focusTakenOutOfTextField: false, keysPressed: 0, reactions: [] });
    const open = opener.open;
    if (!open) rows.push(notExamined(`de verkenner kon het niet openen: ${opener.notOpenedNl ?? ""}`));
    else {
      rows.push(
        await memo.units.unit(
          `keys-state:${opener.base.id}`,
          memo.state(opener),
          () => {
            say("toetsen in toestand", index, openers.length, opener.base.id);
            return withinTime(opener.base.id, "toetsen in toestand", notExamined(`geen antwoord binnen ${PAGE_LIMITS_MS.stateKeys / 1000} seconden`), () => keysInState({ ...opener, open }), PAGE_LIMITS_MS.stateKeys);
          },
          laneNotes,
          { stands: (row, noted) => row.examined && notesClean(noted) },
        ),
      );
    }
  }
  return rows;
}

type HoverTarget = Described & { kind?: string; iconOnly?: boolean; showsMore?: string[]; title?: string | null; describedBy?: string | null; nonControl?: boolean };
type HoverCoverage = NonNullable<States["hoverCoverage"]>;
type DownCoverage = NonNullable<States["downEventCoverage"]>;
type HoverInState = NonNullable<HoverCoverage["states"]>[number];
type DownInState = NonNullable<DownCoverage["states"]>[number];

const controlNl = (target: Described): string => `${target.tag} "${target.text.slice(0, 40)}" [${target.region ?? "-"}]`;

/** Where a probe looks: a page of the sample in the default window or in the narrow one, or a state of the model. */
interface Place {
  /** Label of the page, or the name of the state. */
  label: string;
  narrow: boolean;
  state?: string;
  /** Start of the file name of a screenshot made here. */
  shot: string;
}

/** The page a probe works on: the same one as long as it is as it was, a fresh one after `fresh`. Null when there is none any more. */
type PageSource = (fresh?: boolean) => Promise<Page | null>;

/**
 * The turn of one page of the sample among the pages a probe goes over at the same time. Which
 * controls of a page are tried depends on what the pages before it had, so a page waits for `turn`
 * before it chooses, and says `chosen` right after; trying them is done at the same time as the others.
 */
interface PageTurn {
  turn: () => Promise<void>;
  chosen: () => void;
}

/** What pointing at controls found in one place, kept apart until it is that place's turn to be taken over. */
interface HoverRows {
  hover: States["hover"];
  contrast: NonNullable<States["hoverContrast"]>;
  nonText: NonNullable<States["hoverNonText"]>;
  iconOnly: NonNullable<HoverCoverage["iconOnly"]>;
  nonControls: number;
}

/** What a pointer probe chose on a page of an earlier sweep: the controls it found there, the ones it chose, what it found, and whether it got to each of them. */
interface PageChoice<Target, Rows> {
  targets: Target[];
  chosen: number[];
  rows: Rows;
  complete: boolean;
}

/** How a page of a pointer probe went: kept from an earlier sweep, or gone over now, with what a later sweep keeps of it. */
interface PageOutcome<Target, Rows> {
  kept: boolean;
  page: PageChoice<Target, Rows> | null;
}

/** What a pointer probe chose in a state of the model, for a later sweep to choose again: the window it was in, the controls it found and the ones it chose. */
interface PlaceTrace<Target> {
  narrow: boolean;
  targets: Target[];
  chosen: number[];
}

const sameChoice = (chosen: { index: number }[] | number[], before: number[]): boolean => chosen.length === before.length && chosen.every((entry, at) => (typeof entry === "number" ? entry : entry.index) === before[at]);

/**
 * Point at controls and give them focus, a few of each kind. Controls that look and behave
 * alike are one kind: the same role, region, component, size and look, the same change under
 * the pointer and with focus, and the same listeners (see `hoverKind` in the in-page library).
 * A control with only a pictogram or with a title or description is always pointed at itself.
 * What was seen in an earlier place is not pointed at again in a later one.
 */
export class HoverRun implements HoverRows {
  readonly hover: States["hover"] = [];
  readonly contrast: NonNullable<States["hoverContrast"]> = [];
  readonly nonText: NonNullable<States["hoverNonText"]> = [];
  readonly iconOnly: NonNullable<HoverCoverage["iconOnly"]> = [];
  private readonly kinds = new Map<string, { controls: Set<string>; examined: number; example: { page: string; control: string } }>();
  examined = 0;
  /** How many of the examined ones are no control. */
  nonControls = 0;
  private readonly runDir: string;
  readonly limit: number;

  constructor(runDir: string, limit = MAX_HOVER_TARGETS) {
    this.runDir = runDir;
    this.limit = limit;
  }

  static rows(): HoverRows {
    return { hover: [], contrast: [], nonText: [], iconOnly: [], nonControls: 0 };
  }

  /** Take over what a place found, in the order of the places. */
  keep(rows: HoverRows): void {
    this.hover.push(...rows.hover);
    this.contrast.push(...rows.contrast);
    this.nonText.push(...rows.nonText);
    this.iconOnly.push(...rows.iconOnly);
    this.nonControls += rows.nonControls;
  }

  /** The controls of a place, and after them what is no control but announces more for whoever points at it: an abbreviation, an icon with a description. */
  private static async targets(page: Page, label: string): Promise<HoverTarget[]> {
    const controls = await call<HoverTarget[]>(page, "hoverTargets");
    const hints = await orNotMeasured("wat geen knop is en bij aanwijzen meer laat zien", call<HoverTarget[]>(page, "hoverHints"));
    // The controls are still pointed at. The step is noted as not finished, so a later sweep does the place again.
    if (isNotMeasured(hints)) lane().skipped.push({ page: label, step: `aanwijzen: ${hints.reasonNl}` });
    return [...controls, ...measuredOr(hints, [])];
  }

  /** Note a control of a place. Returns the kind it is of when it is to be pointed at. */
  private pick(place: Place, target: HoverTarget, found: { controls: number; kinds: number }): { kind: { examined: number }; named: { page: string; control: string } } | null {
    const prefix = place.narrow ? NARROW_KEY : "";
    const control = `${prefix}${target.nonControl ? "geen bediening|" : ""}${target.tag}|${target.text.slice(0, 40)}|${target.region}`;
    const key = `${prefix}${target.kind ?? control}`;
    const named = { page: place.label, control: controlNl(target) };
    let kind = this.kinds.get(key);
    if (!kind) {
      kind = { controls: new Set(), examined: 0, example: named };
      this.kinds.set(key, kind);
      found.kinds++;
    }
    if (kind.controls.has(control)) return null;
    kind.controls.add(control);
    found.controls++;
    if (kind.examined >= HOVER_EXAMPLES_PER_KIND || this.examined >= this.limit) return null;
    return { kind, named };
  }

  /** Count a control as pointed at. */
  private take(kind: { examined: number }): void {
    kind.examined++;
    this.examined++;
  }

  /**
   * The controls of a page this probe points at, in their order, each with its number on the page, which names its
   * screenshots. A number of the page and not of the run: a page a later sweep keeps keeps the names of its screenshots.
   */
  private choose(place: Place, targets: HoverTarget[]): { index: number; target: HoverTarget; number: number; named: { page: string; control: string } }[] {
    const found = { controls: 0, kinds: 0 };
    const chosen: { index: number; target: HoverTarget; number: number; named: { page: string; control: string } }[] = [];
    for (const [index, target] of targets.entries()) {
      const picked = this.pick(place, target, found);
      if (!picked) continue;
      this.take(picked.kind);
      chosen.push({ index, target, number: chosen.length + 1, named: picked.named });
    }
    return chosen;
  }

  /** What the kinds, the counts and the rows hold now, to go back to when a place of an earlier sweep turns out to choose otherwise. */
  snapshot(): unknown {
    return { kinds: [...this.kinds].map(([key, kind]) => [key, { controls: [...kind.controls], examined: kind.examined, example: kind.example }]), examined: this.examined, nonControls: this.nonControls, lengths: [this.hover.length, this.contrast.length, this.nonText.length, this.iconOnly.length] };
  }

  restore(snapshot: unknown): void {
    const saved = snapshot as { kinds: [string, { controls: string[]; examined: number; example: { page: string; control: string } }][]; examined: number; nonControls: number; lengths: number[] };
    this.kinds.clear();
    for (const [key, kind] of saved.kinds) this.kinds.set(key, { controls: new Set(kind.controls), examined: kind.examined, example: kind.example });
    this.examined = saved.examined;
    this.nonControls = saved.nonControls;
    [this.hover.length, this.contrast.length, this.nonText.length, this.iconOnly.length] = saved.lengths as [number, number, number, number];
  }

  /** Add what a place found to rows of the same kind. */
  static add(into: HoverRows, rows: HoverRows): void {
    into.hover.push(...rows.hover);
    into.contrast.push(...rows.contrast);
    into.nonText.push(...rows.nonText);
    into.iconOnly.push(...rows.iconOnly);
    into.nonControls += rows.nonControls;
  }

  /**
   * What `on` chooses in a state of an earlier sweep, given the controls it found there: chosen as `on` chooses when
   * the state stays open to the end, without pointing at anything. The counts are those `on` returns.
   */
  replayOn(place: Place, targets: HoverTarget[]): { found: { controls: number; kinds: number; pointedAt: number; complete: boolean }; chosen: number[] } {
    const found = { controls: 0, kinds: 0, pointedAt: 0, complete: true };
    const chosen: number[] = [];
    for (const [index, target] of targets.entries()) {
      const picked = this.pick(place, target, found);
      if (!picked) continue;
      this.take(picked.kind);
      found.pointedAt++;
      chosen.push(index);
    }
    return { found, chosen };
  }

  private async point(page: Page, place: Place, target: HoverTarget, number: number, named: { page: string; control: string }, into: HoverRows): Promise<void> {
    const measured: NonNullable<States["hoverContrast"]> = [];
    const nonText: NonNullable<States["hoverNonText"]> = [];
    const rows = await probeHoverTarget(page, target, { label: place.label, outDir: this.runDir, contrast: measured, nonText, ...(place.state ? { inState: true } : {}), screenshot: (trigger) => join("states", `${place.shot}-${trigger}-${number}.png`) });
    const where = { ...(place.state ? { state: place.state } : {}), ...(place.narrow ? { viewport: "smal" as const } : {}) };
    for (const row of rows) into.hover.push({ ...row, ...where });
    for (const row of measured) into.contrast.push({ ...row, ...where });
    for (const row of nonText) into.nonText.push({ ...row, ...where });
    // A button with only a pictogram, or a control with a title or description: say what pointing at it showed, also when that is nothing.
    if (target.nonControl) into.nonControls++;
    if (target.iconOnly || target.nonControl || (target.showsMore ?? []).length > 0) into.iconOnly.push({ ...named, ...where, ...(target.nonControl ? { nonControl: true } : {}), iconOnly: target.iconOnly === true, title: target.title ?? null, describedBy: target.describedBy ?? null, contentAppeared: rows.map((row) => row.trigger) });
  }

  /**
   * Go over the controls of one place, one after the other: a control is counted once a page for it
   * is there. For a state of the model, which may not open again. Returns how many controls and kinds
   * were new here and how many were pointed at.
   */
  async on(place: Place, source: PageSource, progress: (done: number, of: number) => void = () => undefined, trace?: PlaceTrace<HoverTarget>): Promise<{ controls: number; kinds: number; pointedAt: number; complete: boolean }> {
    const first = await source();
    if (!first) return { controls: 0, kinds: 0, pointedAt: 0, complete: false };
    const targets = await HoverRun.targets(first, place.label);
    if (trace) Object.assign(trace, { narrow: place.narrow, targets, chosen: [] });
    const found = { controls: 0, kinds: 0, pointedAt: 0, complete: true };
    for (const [index, target] of targets.entries()) {
      const picked = this.pick(place, target, found);
      if (!picked) continue;
      const page = await source();
      if (!page) {
        found.complete = false;
        break;
      }
      this.take(picked.kind);
      found.pointedAt++;
      trace?.chosen.push(index);
      progress(index, targets.length);
      await this.point(page, place, target, found.pointedAt, picked.named, this);
    }
    return found;
  }

  /**
   * Go over the controls of one page of the sample, next to other pages: at its turn the page
   * chooses all controls it points at, then points at them while the next page chooses. What it
   * found goes into `into`, which the caller keeps in the order of the pages. A page of the sample
   * loads again when asked, so every control chosen is pointed at, as `on` would have done.
   */
  async onPage(place: Place, source: PageSource, into: HoverRows, order: PageTurn, progress: (done: number, of: number) => void = () => undefined, earlier: PageChoice<HoverTarget, HoverRows> | null = null): Promise<PageOutcome<HoverTarget, HoverRows>> {
    // A page an earlier sweep went over, as it was: at its turn it chooses from the controls it had then. When that is what it chose then, what it found stands.
    let turned = false;
    if (earlier) {
      await order.turn();
      turned = true;
      const before = this.snapshot();
      if (sameChoice(this.choose(place, earlier.targets), earlier.chosen)) {
        HoverRun.add(into, earlier.rows);
        order.chosen();
        return { kept: true, page: earlier };
      }
      this.restore(before);
    }
    const first = await source();
    if (!first) return { kept: false, page: null };
    const targets = await HoverRun.targets(first, place.label);
    if (!turned) await order.turn();
    const chosen = this.choose(place, targets);
    order.chosen();
    let complete = true;
    for (const { index, target, number, named } of chosen) {
      const page = await source();
      if (!page) {
        complete = false;
        break;
      }
      progress(index, targets.length);
      await this.point(page, place, target, number, named, into);
    }
    return { kept: false, page: { targets, chosen: chosen.map((entry) => entry.index), rows: into, complete } };
  }

  coverage(): Pick<HoverCoverage, "limit" | "perKind" | "found" | "kinds" | "examined" | "notExamined" | "sameKindNotExamined" | "notExaminedExamples" | "nonControlsExamined"> {
    const all = [...this.kinds.values()];
    const left = all.filter((kind) => kind.examined === 0);
    return {
      limit: this.limit,
      perKind: HOVER_EXAMPLES_PER_KIND,
      found: all.reduce((sum, kind) => sum + kind.controls.size, 0),
      kinds: all.length,
      examined: this.examined,
      notExamined: left.length,
      sameKindNotExamined: all.filter((kind) => kind.examined > 0).reduce((sum, kind) => sum + kind.controls.size - kind.examined, 0),
      notExaminedExamples: left.map((kind) => kind.example).slice(0, EXAMPLES_NOT_EXAMINED),
      nonControlsExamined: this.nonControls,
    };
  }
}

/**
 * Press and release elsewhere, once for every kind of control a down-event can reach a
 * listener through. A page is used for the next control as long as the press changed nothing;
 * after a press that did something the next one gets a fresh page.
 */
export class DownRun {
  readonly results: NonNullable<States["downEvents"]> = [];
  readonly seen = new Set<string>();
  readonly left = new Map<string, { page: string; control: string }>();
  readonly gone: { page: string; control: string }[] = [];

  readonly limit: number;

  constructor(limit = MAX_DOWN_TARGETS) {
    this.limit = limit;
  }

  static rows(): DownRows {
    return { results: [], gone: [] };
  }

  /** Take over what a place found, in the order of the places. */
  keep(rows: DownRows): void {
    this.results.push(...rows.results);
    this.gone.push(...rows.gone);
  }

  /** Note a control of a place: whether it is pressed. A kind is pressed once; after the limit a kind on a page is named as left out. */
  private pick(place: Place, target: DownTarget, found: { kindsFound: number }): boolean {
    const key = `${place.narrow ? NARROW_KEY : ""}${downKind(target)}`;
    if (this.seen.has(key) || this.left.has(key)) return false;
    found.kindsFound++;
    if (!place.state && this.seen.size >= this.limit) {
      this.left.set(key, { page: place.label, control: controlNl(target) });
      return false;
    }
    this.seen.add(key);
    return true;
  }

  /** Press the chosen controls of a place in turn. Returns how many were pressed and whether a page was there for each of them. */
  private async press(place: Place, source: PageSource, chosen: { index: number; target: DownTarget }[], of: number, listening: Set<string>, delegated: boolean, into: DownRows, progress: (done: number, of: number) => void, state = { fresh: false }): Promise<{ pressed: number; complete: boolean }> {
    const done = { pressed: 0, complete: true };
    for (const { index, target } of chosen) {
      const page = await source(state.fresh);
      if (!page) {
        done.complete = false;
        break;
      }
      progress(index, of);
      const before = page.url();
      const result = await probeDownEvent(page, target, { label: place.label, listening: new Set([...listening, ...(delegated ? ["document of window"] : [])]) });
      if (result) {
        into.results.push({ ...result, ...(place.state ? { state: place.state } : {}), ...(place.narrow ? { viewport: "smal" as const } : {}) });
        done.pressed++;
      } else into.gone.push({ page: place.label, control: controlNl(target) });
      // Only a page on which the press did nothing is the page the next control is pressed on.
      state.fresh = !result || result.changeOnDown !== null || result.changeAfterReleaseElsewhere !== null || page.url() !== before;
    }
    return done;
  }

  /** What the kinds and rows hold now, to go back to when a place of an earlier sweep turns out to choose otherwise. */
  snapshot(): unknown {
    return { seen: [...this.seen], left: [...this.left], lengths: [this.results.length, this.gone.length] };
  }

  restore(snapshot: unknown): void {
    const saved = snapshot as { seen: string[]; left: [string, { page: string; control: string }][]; lengths: number[] };
    this.seen.clear();
    for (const key of saved.seen) this.seen.add(key);
    this.left.clear();
    for (const [key, entry] of saved.left) this.left.set(key, entry);
    [this.results.length, this.gone.length] = saved.lengths as [number, number];
  }

  /** The controls of a place this probe presses, in their order. */
  private choose(place: Place, targets: DownTarget[]): { index: number; target: DownTarget }[] {
    return [...targets.entries()].filter(([, target]) => this.pick(place, target, { kindsFound: 0 })).map(([index, target]) => ({ index, target }));
  }

  /** What `on` chooses in a state of an earlier sweep, given the controls it found there, as when the state stays open to the end. */
  replayOn(place: Place, targets: DownTarget[]): { kindsFound: number; chosen: number[] } {
    const found = { kindsFound: 0 };
    const chosen = [...targets.entries()].filter(([, target]) => this.pick(place, target, found)).map(([index]) => index);
    return { kindsFound: found.kindsFound, chosen };
  }

  /** Go over the controls of a state of the model, one after the other: when the state does not open again, the controls after it are not noted. */
  async on(place: Place, source: PageSource, listening: Set<string>, delegated: boolean, progress: (done: number, of: number) => void = () => undefined, trace?: PlaceTrace<DownTarget>): Promise<{ kindsFound: number; pressed: number; complete: boolean }> {
    const first = await source();
    if (!first) return { kindsFound: 0, pressed: 0, complete: false };
    const targets = await downEventTargets(first, listening, delegated);
    if (trace) Object.assign(trace, { narrow: place.narrow, targets, chosen: [] });
    const found = { kindsFound: 0, pressed: 0, complete: true };
    // Whether the next control gets a fresh page carries over from one control to the next.
    const state = { fresh: false };
    for (const [index, target] of targets.entries()) {
      if (!this.pick(place, target, found)) continue;
      trace?.chosen.push(index);
      const done = await this.press(place, source, [{ index, target }], targets.length, listening, delegated, this, progress, state);
      found.pressed += done.pressed;
      if (!done.complete) {
        found.complete = false;
        break;
      }
    }
    return found;
  }

  /**
   * Go over the controls of one page of the sample, next to other pages: at its turn the page
   * chooses the kinds it presses, then presses them while the next page chooses. What it found goes
   * into `into`, which the caller keeps in the order of the pages.
   */
  async onPage(place: Place, source: PageSource, listening: Set<string>, delegated: boolean, into: DownRows, order: PageTurn, progress: (done: number, of: number) => void = () => undefined, earlier: PageChoice<DownTarget, DownRows> | null = null): Promise<PageOutcome<DownTarget, DownRows>> {
    // A page an earlier sweep went over, as it was: when it chooses what it chose then, what it found stands.
    let turned = false;
    if (earlier) {
      await order.turn();
      turned = true;
      const before = this.snapshot();
      if (sameChoice(this.choose(place, earlier.targets), earlier.chosen)) {
        into.results.push(...earlier.rows.results);
        into.gone.push(...earlier.rows.gone);
        order.chosen();
        return { kept: true, page: earlier };
      }
      this.restore(before);
    }
    const first = await source();
    if (!first) return { kept: false, page: null };
    const targets = await downEventTargets(first, listening, delegated);
    if (!turned) await order.turn();
    const chosen = this.choose(place, targets);
    order.chosen();
    const done = await this.press(place, source, chosen, targets.length, listening, delegated, into, progress);
    return { kept: false, page: { targets, chosen: chosen.map((entry) => entry.index), rows: into, complete: done.complete } };
  }
}

/** What pressing found in one place, kept apart until it is that place's turn to be taken over. */
interface DownRows {
  results: NonNullable<States["downEvents"]>;
  gone: { page: string; control: string }[];
}

/** A page of the sample for a probe that goes over many controls: loaded once, and again when the probe asks for a fresh one. */
function pageSource(context: BrowserContext, data: PageData): PageSource {
  let page: Page | null = null;
  return async (fresh = false) => {
    if (page && !fresh) {
      await page.mouse.move(0, 0).catch(() => undefined);
      return page;
    }
    await page?.close().catch(() => undefined);
    page = null;
    page = await freshPage(context, data);
    return page;
  };
}

type OpenableState = StateOpener & { open: NonNullable<StateOpener["open"]> };

/**
 * A state of the model for a probe that goes over the controls in it. The state is opened by its
 * recipe; when a step of the probe closed it (Escape after a tooltip, a press that acted), it is
 * opened again from a clean page and the probe goes on with the next control.
 */
export async function inState<T extends { complete: boolean }>(opener: OpenableState, work: (source: PageSource, narrow: boolean, writesHeldBack: () => number) => Promise<T>, options: { holdWrites?: boolean } = {}): Promise<{ examined: boolean; reasonNl: string | null; viewport: string | null; found: T | null; heldBack: number }> {
  const now: { opened: Awaited<ReturnType<OpenableState["open"]>> | null; openings: number; reasonNl: string | null; viewport: string | null; heldBack: number } = { opened: null, openings: 0, reasonNl: null, viewport: null, heldBack: 0 };
  // What the guard of the open window held back so far that could have changed something: a write, also a navigation it answered with "no content", and a socket message. The form probe tells a held-back submission by it.
  const writesHeldBack = (): number => (now.opened?.surface?.guard?.blocked ?? []).filter((entry) => entry.method !== "GET" && entry.method !== "HEAD").length;
  const close = async (): Promise<void> => {
    await now.opened?.surface?.context.close().catch(() => undefined);
    now.opened = null;
  };
  const source: PageSource = async (fresh = false) => {
    const current = now.opened;
    if (current?.surface && !fresh && (!current.post || (await holds(current.surface.page, current.post)).holds)) {
      await current.surface.page.mouse.move(0, 0).catch(() => undefined);
      return current.surface.page;
    }
    await close();
    // A step that ran out does not play its recipe again: the window it would open could still send something (#723).
    if (timeIsUp()) {
      now.reasonNl = "de stap liep af op zijn tijdslimiet";
      return null;
    }
    if (now.openings >= MAX_REOPENINGS) {
      now.reasonNl = `gestopt nadat de toestand ${MAX_REOPENINGS} keer was geopend`;
      return null;
    }
    now.openings++;
    const next = await opener.open();
    if (!next.reached || !next.surface) {
      now.reasonNl = next.reasonNl ?? "de toestand is niet bereikt";
      await next.surface?.context.close().catch(() => undefined);
      return null;
    }
    if (options.holdWrites) await holdWritesIn(next.surface, () => now.heldBack++);
    now.opened = next;
    const size = next.surface.page.viewportSize();
    now.viewport = size ? `${size.width}x${size.height}` : null;
    return next.surface.page;
  };
  try {
    const first = await source();
    if (!first) return { examined: false, reasonNl: now.reasonNl, viewport: now.viewport, found: null, heldBack: now.heldBack };
    const narrow = (first.viewportSize()?.width ?? DEFAULT_WIDTH) < NARROW_BELOW;
    const found = await work(source, narrow, writesHeldBack);
    return { examined: found.complete, reasonNl: found.complete ? null : now.reasonNl, viewport: now.viewport, found, heldBack: now.heldBack };
  } finally {
    await close();
  }
}

const HELD_BACK_IN_STATE_NL = "tijdens het wijzigen van instellingen en de pijltjesproef in een toestand gaat geen verzoek weg dat iets kan wijzigen: dat doet alleen de formulierproef, één keer per formulier";

/**
 * Hold back every request of a window that can change something, before the guard of the run gets
 * to decide: a select list or radio button in a later step of a process can send its form by itself,
 * and only the form probe may send, once per form under its claim (#832). A navigation is answered
 * with "no content", so the page stays; what was held back is noted with the guard.
 */
async function holdWritesIn(surface: Pick<Surface, "context"> & { guard?: Surface["guard"] }, held: () => void): Promise<void> {
  await surface.context.route("**/*", async (route) => {
    const request = route.request();
    const method = request.method();
    if (method === "GET" || method === "HEAD") return route.fallback();
    held();
    surface.guard?.blocked.push({ at: new Date().toISOString(), kind: "method", method, url: request.url().slice(0, 300), resourceType: request.resourceType(), reasonNl: HELD_BACK_IN_STATE_NL });
    markRefused(request);
    return request.isNavigationRequest() ? route.fulfill({ status: 204, body: "" }) : route.abort("blockedbyclient");
  });
}

/** Whether the document or the window of a page as it is now listens for a press, apart from what the browser itself registers. */
async function documentListens(page: Page, ownOfBrowser: Record<string, Record<string, number>>): Promise<boolean> {
  const counts = await call<Record<string, Record<string, number>>>(page, "listenerCounts");
  return DOWN_EVENTS.some((event) => DELEGATING.some((target) => (counts[event]?.[target] ?? 0) > (ownOfBrowser[event]?.[target] ?? 0)));
}

/** The pointer probes in one state of the model: what is in the state and was not on a page is pointed at and pressed. */
export async function pointerInState(opener: OpenableState, hovering: HoverRun, pressing: DownRun, ownOfBrowser: Record<string, Record<string, number>>, trace?: { hover?: PlaceTrace<HoverTarget>; down?: PlaceTrace<DownTarget> & { delegated: boolean } }): Promise<{ hover: HoverInState; down: DownInState }> {
  const id = opener.base.id;
  const hoverTrace = trace ? ({} as PlaceTrace<HoverTarget>) : undefined;
  const pointed = await inState(opener, (source, narrow) => hovering.on({ label: id, narrow, state: id, shot: `state-${id}` }, source, undefined, hoverTrace));
  const downTrace = trace ? ({} as PlaceTrace<DownTarget> & { delegated: boolean }) : undefined;
  const pressed = await inState(opener, async (source, narrow) => {
    const page = await source();
    const delegated = page ? await documentListens(page, ownOfBrowser) : false;
    if (downTrace) downTrace.delegated = delegated;
    return pressing.on({ label: id, narrow, state: id, shot: `state-${id}` }, source, new Set(), delegated, undefined, downTrace);
  });
  if (trace) Object.assign(trace, { hover: hoverTrace, down: downTrace });
  return {
    hover: { state: id, viewport: pointed.viewport, examined: pointed.examined, reasonNl: pointed.reasonNl, controls: pointed.found?.controls ?? 0, kinds: pointed.found?.kinds ?? 0, pointedAt: pointed.found?.pointedAt ?? 0 },
    down: { state: id, viewport: pressed.viewport, examined: pressed.examined, reasonNl: pressed.reasonNl, kindsFound: pressed.found?.kindsFound ?? 0, pressed: pressed.found?.pressed ?? 0 },
  };
}

/** One page of each page type, for the probes that are repeated in the narrow window. */
function onePagePerType(model: ModelSweep, pages: PageData[]): PageData[] {
  const chosen: PageData[] = [];
  for (const type of model.model.pageTypes) {
    const page = pages.find((entry) => entry.item.url === type.representative) ?? pages.find((entry) => type.pages.includes(entry.item.url));
    if (page && !chosen.includes(page)) chosen.push(page);
  }
  return chosen;
}

/** A page of the sample a pointer probe goes over: in the default window or in the narrow one, with its place in that list. */
interface SamplePlace {
  data: PageData;
  narrow: boolean;
  index: number;
  of: number;
}

/** Every page of the sample in the default window, then one page of each page type in the narrow one. */
const samplePlaces = (pages: PageData[], narrowPages: PageData[]): SamplePlace[] => [...pages.map((data, index) => ({ data, narrow: false, index, of: pages.length })), ...narrowPages.map((data, index) => ({ data, narrow: true, index, of: narrowPages.length }))];

/**
 * A pointer probe on pages of the sample, as many at the same time as the budget allows, each in
 * a browser context of its own. A page chooses its controls at its turn, after the pages before it
 * (see `PageTurn`), so that a limit is used up in the order of the pages, as with one after the
 * other. Returns per page, in their order, what it found and whether it was gone over to the end.
 */
function overPages<P extends SamplePlace, R, T>(
  open: OpenContext,
  places: P[],
  probe: string,
  probeNl: string,
  rows: () => R,
  unitOf: (place: P) => { id: string; key: string | null },
  work: (place: P, source: PageSource, into: R, order: PageTurn, progress: (done: number, of: number) => void, earlier: PageChoice<T, R> | null) => Promise<PageOutcome<T, R>>,
): Promise<{ rows: R; reached: boolean }[]> {
  const turns = new Turns(places.length);
  return perPage(places.length, async (at) => {
    const place = places[at]!;
    const { data, narrow, index, of } = place;
    const name = narrow ? `${probe} smal` : probe;
    const into = rows();
    // A page an earlier sweep went over to the end, as it was, may keep what it found: the probe decides at its turn.
    const unit = unitOf(place);
    const earlier = memo.units.previous<PageChoice<T, R>, LaneNotes>(unit.id, unit.key);
    const mark = laneNotes.mark();
    let outcome: PageOutcome<T, R> | null = null;
    try {
      say(name, index, of, data.label);
      const quiet = { since: Date.now() };
      // A page with many elements takes minutes: say how far it is.
      const progress = (done: number, total: number): void => {
        if (Date.now() - quiet.since <= STILL_RUNNING_MS) return;
        quiet.since = Date.now();
        process.stderr.write(`states ${name} ${index + 1}/${of} ${data.label} loopt nog (element ${done + 1} van ${total})\n`);
      };
      const reached = await inContext(open, narrow ? MOBILE : undefined, (context) => {
        const source = pageSource(context, data);
        return inWindow(data, narrow ? `${probeNl} op een smal scherm` : probeNl, false, async () => {
          outcome = await work(place, source, into, { turn: () => turns.turn(at), chosen: () => turns.done(at) }, progress, earlier?.out.complete ? copy(earlier.out) : null);
          return true;
        });
      });
      const done = outcome as PageOutcome<T, R> | null;
      if (done?.kept && earlier) {
        laneNotes.restore(copy(earlier.notes));
        memo.units.keep(unit.id, earlier);
      } else {
        const noted = laneNotes.since(mark);
        memo.units.measuredNow(unit.id, reached && unit.key !== null && done?.page?.complete && notesClean(noted) ? { key: unit.key, ops: [], out: done.page, notes: noted } : null);
      }
      return { rows: into, reached };
    } finally {
      // A page that did not get to choose, because it did not load, lets the next one choose.
      turns.done(at);
    }
  });
}

/** The hover probe on every page of the sample in the default window, and on one page of each page type in the narrow one. */
async function probeHover(open: OpenContext, pages: PageData[], narrowPages: PageData[], run: HoverRun): Promise<string[]> {
  const places = samplePlaces(pages, narrowPages);
  const done = await overPages<SamplePlace, HoverRows, HoverTarget>(
    open,
    places,
    "aanwijzen",
    "aanwijzen",
    HoverRun.rows,
    ({ data, narrow }) => ({ id: `hover:${data.item.slug}${narrow ? ":smal" : ""}`, key: memo.page(data) }),
    ({ data, narrow }, source, into, order, progress, earlier) => run.onPage({ label: data.label, narrow, shot: `${slugForUrl(data.item.url)}${narrow ? "-smal" : ""}` }, source, into, order, progress, earlier),
  );
  for (const { rows } of done) run.keep(rows);
  return places.filter((place, at) => place.narrow && done[at]!.reached).map((place) => place.data.label);
}

/**
 * The press probe on every page of the sample that listens for a press, and on one page of each
 * page type in the narrow window. `ownOfBrowser` is what the test browser itself registers on an
 * empty page: a listener on the document that is the browser's own makes no control a candidate.
 */
async function probeDownEvents(open: OpenContext, pages: PageData[], narrowPages: PageData[], ownOfBrowser: Record<string, Record<string, number>>, run: DownRun): Promise<Pick<DownCoverage, "pagesWithOwnListener" | "pagesWithOnlyDelegatedListener" | "pagesWithoutListener" | "narrowPages">> {
  const places = samplePlaces(pages, narrowPages).map((place) => {
    const ofSite = DOWN_EVENTS.flatMap((event) => Object.entries(place.data.facts.listeners[event] ?? {}).filter(([target, count]) => count > (ownOfBrowser[event]?.[target] ?? 0)).map(([target]) => target));
    const listening = new Set(ofSite.filter((target) => !DELEGATING.includes(target)));
    return { ...place, listening, delegated: ofSite.some((target) => DELEGATING.includes(target)) };
  });
  const listens = (place: (typeof places)[number]): boolean => place.listening.size > 0 || place.delegated;
  const probed = places.filter(listens);
  const done = await overPages<(typeof probed)[number], DownRows, DownTarget>(
    open,
    probed,
    "indrukken",
    "indrukken en elders loslaten",
    DownRun.rows,
    // What a page listens for beside the test browser itself decides what is pressed there.
    ({ data, narrow, listening, delegated }) => ({ id: `down:${data.item.slug}${narrow ? ":smal" : ""}`, key: unitKey(memo.page(data), [...listening].sort(), delegated) }),
    ({ data, narrow, listening, delegated }, source, into, order, progress, earlier) => run.onPage({ label: data.label, narrow, shot: slugForUrl(data.item.url) }, source, listening, delegated, into, order, progress, earlier),
  );
  for (const { rows } of done) run.keep(rows);
  const onPages = places.filter((place) => !place.narrow);
  return {
    pagesWithOwnListener: onPages.filter((place) => place.listening.size > 0).map((place) => place.data.label),
    pagesWithOnlyDelegatedListener: onPages.filter((place) => place.listening.size === 0 && place.delegated).map((place) => place.data.label),
    pagesWithoutListener: onPages.filter((place) => !listens(place)).length,
    narrowPages: places.filter((place) => place.narrow && (!listens(place) || done[probed.indexOf(place)]!.reached)).map((place) => place.data.label),
  };
}

/**
 * The pointer probes in every state of the model, each state once: a blocker in its first variant.
 * A state for which `kept` says yes is left alone: an earlier sweep probed it with the same recipe.
 */
export async function probePointerInStates(model: ModelSweep, hovering: HoverRun, pressing: DownRun, ownOfBrowser: Record<string, Record<string, number>>): Promise<{ hover: HoverInState[]; down: DownInState[] }> {
  const rows = { hover: [] as HoverInState[], down: [] as DownInState[] };
  const openers = model.openers().filter((entry) => entry.primary);
  for (const [index, opener] of openers.entries()) {
    const id = opener.base.id;
    const notExamined = (reasonNl: string): { hover: HoverInState; down: DownInState } => ({ hover: { state: id, viewport: null, examined: false, reasonNl, controls: 0, kinds: 0, pointedAt: 0 }, down: { state: id, viewport: null, examined: false, reasonNl, kindsFound: 0, pressed: 0 } });
    const open = opener.open;
    let row: { hover: HoverInState; down: DownInState };
    if (!open) row = notExamined(`de verkenner kon het niet openen: ${opener.notOpenedNl ?? ""}`);
    else row = await pointerInStateUnit({ ...opener, open }, hovering, pressing, ownOfBrowser, () => {
      say("aanwijzen en indrukken in toestand", index, openers.length, id);
      const trace: { hover?: PlaceTrace<HoverTarget>; down?: PlaceTrace<DownTarget> & { delegated: boolean } } = {};
      return withinTime(id, "aanwijzen en indrukken in toestand", notExamined(`geen antwoord binnen ${PAGE_LIMITS_MS.stateProbe / 1000} seconden`), () => pointerInState({ ...opener, open }, hovering, pressing, ownOfBrowser, trace), PAGE_LIMITS_MS.stateProbe).then((found) => ({ found, trace }));
    });
    rows.hover.push(row.hover);
    rows.down.push(row.down);
  }
  return rows;
}

/** What pointing and pressing in a state found and chose, for a later sweep: the rows of the state, and what it added to the rows of the run. */
interface PointerStateChoice {
  row: { hover: HoverInState; down: DownInState };
  hover: PlaceTrace<HoverTarget>;
  down: PlaceTrace<DownTarget> & { delegated: boolean };
  added: { hover: HoverRows; down: DownRows };
}

/**
 * The pointer probes in one state as a unit: kept from an earlier sweep when the state was captured as it was and
 * both probes choose in it what they chose then, given what the pages and states before it took; measured otherwise.
 */
async function pointerInStateUnit(opener: OpenableState, hovering: HoverRun, pressing: DownRun, ownOfBrowser: Record<string, Record<string, number>>, measure: () => Promise<{ found: { hover: HoverInState; down: DownInState }; trace: { hover?: PlaceTrace<HoverTarget>; down?: PlaceTrace<DownTarget> & { delegated: boolean } } }>): Promise<{ hover: HoverInState; down: DownInState }> {
  const id = opener.base.id;
  const unitId = `pointer-state:${id}`;
  const key = unitKey(memo.state(opener), ownOfBrowser);
  const earlier = memo.units.previous<PointerStateChoice, LaneNotes>(unitId, key);
  if (earlier) {
    const [hoverBefore, downBefore] = [hovering.snapshot(), pressing.snapshot()];
    const shot = `state-${id}`;
    const pointed = hovering.replayOn({ label: id, narrow: earlier.out.hover.narrow, state: id, shot }, earlier.out.hover.targets);
    const pressed = pressing.replayOn({ label: id, narrow: earlier.out.down.narrow, state: id, shot }, earlier.out.down.targets);
    if (sameChoice(pointed.chosen, earlier.out.hover.chosen) && sameChoice(pressed.chosen, earlier.out.down.chosen)) {
      const kept = memo.units.keep(unitId, earlier);
      HoverRun.add(hovering, kept.added.hover);
      pressing.keep(kept.added.down);
      laneNotes.restore(copy(earlier.notes));
      return kept.row;
    }
    hovering.restore(hoverBefore);
    pressing.restore(downBefore);
  }
  const mark = laneNotes.mark();
  const lengths = { hover: [hovering.hover.length, hovering.contrast.length, hovering.nonText.length, hovering.iconOnly.length], nonControls: hovering.nonControls, down: [pressing.results.length, pressing.gone.length] };
  const { found, trace } = await measure();
  const noted = laneNotes.since(mark);
  const added = {
    hover: { hover: hovering.hover.slice(lengths.hover[0]), contrast: hovering.contrast.slice(lengths.hover[1]), nonText: hovering.nonText.slice(lengths.hover[2]), iconOnly: hovering.iconOnly.slice(lengths.hover[3]), nonControls: hovering.nonControls - lengths.nonControls },
    down: { results: pressing.results.slice(lengths.down[0]), gone: pressing.gone.slice(lengths.down[1]) },
  };
  const stands = key !== null && found.hover.examined && found.down.examined && trace.hover !== undefined && trace.down !== undefined && notesClean(noted);
  memo.units.measuredNow(unitId, stands ? { key, ops: [], out: { row: found, hover: trace.hover!, down: trace.down!, added } satisfies PointerStateChoice, notes: noted } : null);
  return found;
}

type FormsInStateRow = NonNullable<States["formsInStates"]>[number];
type SettingRow = NonNullable<States["settings"]>[number];

/** How many kinds of setting the states of the model may change between them, apart from what the pages changed. */
export const MAX_SETTINGS_IN_STATES = MAX_SETTINGS;

/** What the form and settings probes share over the states of a run. */
export interface FormsInStatesRun {
  outDir: string;
  /** The forms taken on so far, on the pages and in the states before: a form is never tried twice. */
  claims: FormClaims;
  /** The kinds of setting changed so far: a setting that was on a page is not changed again in a state. */
  seen: Set<string>;
  /** How many kinds `seen` may hold before the states change no more; set by `probeFormsInStates` when left out. */
  cap?: number;
  /** Settings an earlier sweep already changed, by their description: left alone, and not counted against the limit. */
  known?: Set<string>;
  /** The buttons pressed so far, how the buttons of a page are found, and which of them are left alone: one that logs out, or one that is banned. Without it the answers in the states are not pressed. */
  buttons?: { pressed: ButtonsPressed; triggersOn: (page: Page) => Promise<Trigger[]>; leftAlone: (place: string, trigger: Trigger) => boolean };
  /** The label of the page of the sample a state starts from, for the rows of what was found in it. */
  labelOf: (opener: StateOpener) => string;
}

/**
 * The form and settings probes in one state of the model, such as a later step of a process or an
 * opened panel. A form goes through `probeForms` as on a page, with the same claim, so a form that
 * was tried on a page or in another state is left alone, and whether a submission really leaves is
 * decided by the permission of the run as everywhere else. When an attempt took the page elsewhere,
 * the state is opened again for the forms that are left. A setting is changed when no page had the
 * same kind, and while that happens nothing that can change something leaves the window: only the
 * form probe sends. The forms the probe finished or sent are in `during`, also when the step runs out.
 */
export async function formsInState(opener: OpenableState, shared: FormsInStatesRun, claim: (form: FormErrorState) => boolean, during: FormsDuringStep): Promise<{ row: FormsInStateRow; settings: SettingRow[]; answers: Trigger[] }> {
  const id = opener.base.id;
  const label = shared.labelOf(opener);
  const openedVia = `toestand ${id}`;
  let answers: Trigger[] = [];
  const formed = await inState(
    opener,
    async (source, _narrow, writesHeldBack) => {
      for (let round = 0; ; round++) {
        if (timeIsUp()) return { complete: false };
        const page = await source(round > 0);
        if (!page) return { complete: false };
        // A notice is closed by its recipe, and its buttons decide about cookies: those are left to that.
        if (round === 0 && shared.buttons && opener.base.kind !== "blocker") answers = (await shared.buttons.triggersOn(page)).filter((trigger) => trigger.question !== undefined);
        // A form that a submission took away is not back after a reload of the address: openedVia makes the probe stop there. Only then is the state opened again, for the forms that are left.
        const tried = await probeForms(page, { label, url: page.url(), outDir: shared.outDir, openedVia, socketMessagesBlocked: writesHeldBack, claim, onDone: (form) => during.done.push(form), onSend: (form) => during.sent.push(form) });
        if (!tried.some((form) => form.attempts.some((attempt) => attempt.navigated))) return { complete: true };
      }
    },
  );
  // A step that ran out changes nothing more.
  if (timeIsUp()) return { row: { state: id, viewport: formed.viewport, examined: false, reasonNl: "de stap liep af op zijn tijdslimiet", forms: new Set([...during.done, ...during.sent]).size, settings: 0 }, settings: [], answers };
  const capped = { hit: false };
  const changed = await inState(
    opener,
    async (source) => {
      const page = await source();
      if (!page) return { complete: false, rows: [] as SettingRow[] };
      // Without openedVia in the kind: a setting the pages already had is the same setting here.
      const rows = await probeSettings(page, { label, openedVia: null, seen: shared.seen, full: settingsFull(shared.seen), ...(shared.cap !== undefined ? { cap: shared.cap } : {}), ...(shared.known ? { known: shared.known } : {}), capped, writesHeld: true });
      return { complete: true, rows: rows.map((row) => ({ ...row, openedVia, state: id })) };
    },
    { holdWrites: true },
  );
  const forms = new Set([...during.done, ...during.sent]);
  for (const form of forms) form.state = id;
  const examined = formed.examined && changed.examined && !capped.hit;
  const reasonNl = capped.hit ? `limiet van ${MAX_SETTINGS_IN_STATES} instellingen in de toestanden bereikt: niet elke instelling in deze toestand is gewijzigd` : (formed.reasonNl ?? changed.reasonNl ?? "de toestand is niet bereikt");
  return {
    row: { state: id, viewport: formed.viewport ?? changed.viewport, examined, reasonNl: examined ? null : reasonNl, forms: forms.size, settings: changed.found?.rows.length ?? 0, ...(changed.heldBack > 0 ? { writesHeldBack: changed.heldBack } : {}) },
    settings: changed.found?.rows ?? [],
    answers,
  };
}

/**
 * Every answer to a question in one state of the model that was not pressed before, each on a state opened anew: the recipe
 * took one way through, and what the other answer opens, no probe saw. Nothing leaves the page meanwhile, and a form
 * that an answer opens is named and not tried: that takes a state of its own, which the explorer records.
 */
export async function answersInState(opener: OpenableState, answers: Trigger[], shared: FormsInStatesRun): Promise<{ examined: boolean; reasonNl: string | null; dialogs: States["dialogs"] }> {
  const id = opener.base.id;
  const { pressed, leftAlone } = shared.buttons!;
  const dialogs: States["dialogs"] = [];
  const label = shared.labelOf(opener);
  const open = answers.filter((answer) => !leftAlone(id, answer) && pressed.take(answer) !== null);
  const textWatch = newTextWatch();
  if (open.length === 0) return { examined: true, reasonNl: null, dialogs };
  const done = await inState(
    opener,
    async (source, _narrow, writesHeldBack) => {
      for (const [index, answer] of open.slice(0, MAX_ANSWERS_IN_STATE).entries()) {
        if (timeIsUp()) return { complete: false };
        const page = await source(index > 0);
        if (!page) return { complete: false };
        const size = page.viewportSize();
        const probed = await probeTrigger(page, answer, { label, url: page.url(), outDir: shared.outDir, viewport: size ? `${size.width}x${size.height}` : DESKTOP, state: id, holdAll: true, socketMessagesBlocked: writesHeldBack, seenSettings: shared.seen, settingsFull: () => true, claimForm: () => false, textWatch, modelParts: modelParts(), revealedEngines });
        dialogs.push(probed.dialog);
        process.stderr.write(`states ${id} "${probed.dialog.trigger}" -> ${probed.dialog.kind ?? "geen reactie"}\n`);
      }
      return { complete: open.length <= MAX_ANSWERS_IN_STATE };
    },
    { holdWrites: true },
  );
  return { examined: done.examined, reasonNl: done.examined ? null : (done.reasonNl ?? `limiet van ${MAX_ANSWERS_IN_STATE} antwoorden in een toestand bereikt`), dialogs };
}

/**
 * The form and settings probes in every state of the model, each state once, after the pages: a
 * form the pages already tried is claimed and not tried again. What a step finished before it ran
 * out of time is kept, and what it claimed but did not finish is given back (#723). A state for
 * which `kept` says yes is left alone: an earlier sweep probed it with the same recipe.
 */
export async function probeFormsInStates(model: ModelSweep, shared: FormsInStatesRun): Promise<{ rows: FormsInStateRow[]; forms: FormErrorState[]; settings: SettingRow[]; dialogs: States["dialogs"] }> {
  const found = { dialogs: [] as States["dialogs"], rows: [] as FormsInStateRow[], forms: [] as FormErrorState[], settings: [] as SettingRow[] };
  // The states have a limit of their own, on top of what the pages changed: the limit of the pages does not leave them without.
  const run = { ...shared, cap: shared.cap ?? shared.seen.size + MAX_SETTINGS_IN_STATES };
  const openers = model.openers().filter((entry) => entry.primary);
  for (const [index, opener] of openers.entries()) {
    const id = opener.base.id;
    const notExamined = (reasonNl: string): FormsInStateRow => ({ state: id, viewport: null, examined: false, reasonNl, forms: 0, settings: 0 });
    const open = opener.open;
    if (!open) {
      found.rows.push(notExamined(`de verkenner kon het niet openen: ${opener.notOpenedNl ?? ""}`));
      continue;
    }
    const label = shared.labelOf(opener);
    const done = await memo.units.unit(
      `forms-state:${id}`,
      unitKey(memo.state(opener), label),
      async () => {
        say("formulieren en instellingen in toestand", index, openers.length, id);
        const inStep = shared.claims.probe();
        const during = formStep();
        const probed = await withinTime(id, "formulieren en instellingen in toestand", null, () => formsInState({ ...opener, open }, run, inStep.claim, during), PAGE_LIMITS_MS.stateProbe);
        const tried = [...new Set([...during.done, ...during.sent])];
        const forms = [...tried, ...inStep.settle(tried)];
        for (const form of forms) form.state = id;
        const pressed = (probed?.answers.length ?? 0) > 0 ? await withinTime(id, "antwoorden op een vraag in toestand", null, () => answersInState({ ...opener, open }, probed!.answers, run), PAGE_LIMITS_MS.stateProbe) : null;
        if (pressed && !pressed.examined) lane().skipped.push({ page: id, step: `antwoorden op een vraag: ${pressed.reasonNl}` });
        return { dialogs: pressed?.dialogs ?? [], forms, row: probed?.row ?? { ...notExamined(`geen antwoord binnen ${PAGE_LIMITS_MS.stateProbe / 1000} seconden`), forms: forms.length }, settings: probed?.settings ?? [] };
      },
      laneNotes,
      // The limit of the settings in the states follows from what the pages changed: a kept state is held to the limit of now.
      { context: { cap: { settings: run.cap } }, stands: (out, noted) => out.row.examined && notesClean(noted) },
    );
    found.dialogs.push(...done.dialogs);
    found.forms.push(...done.forms);
    found.rows.push(done.row);
    found.settings.push(...done.settings);
  }
  return found;
}

type ArrowRow = NonNullable<States["arrowFocus"]>[number];
type ArrowInStateRow = NonNullable<States["arrowFocusInStates"]>[number];
/**
 * How many lists, menus and tab sets are walked in one state, at most: each takes an opening of the
 * state and one more for its walk, and a state is opened at most `MAX_REOPENINGS` times.
 */
const MAX_ARROW_STARTS_IN_STATE = 5;

/** Every element an arrow-key walk on a page started from or reached as a Tab stop: a list there was walked on the page already. */
export const arrowWalkedOnPages = (pages: PageData[]): Set<string> =>
  new Set(pages.flatMap((page) => [...page.tabwalk.stops.map((stop) => stop.path.join(" >>> ")), ...(page.tabwalk.arrowReach ?? []).flatMap((walk) => [walk.from, ...walk.reached.map((item) => item.where)])]));

/**
 * The arrow-key probe in one state of the model: every list, menu, tab set or group of radio buttons
 * in the state that no page had is walked with the arrow keys from a freshly opened state, and each
 * walk is repeated on a freshly opened state to see whether focus alone changes the context (WCAG
 * 3.2.1). A walk that changed the context before it reached anything is a row all the same. Nothing
 * that can change something leaves the window meanwhile. `walked` holds where a walk started before,
 * on the pages and in other states, and gets each start of this state once it was walked.
 */
export async function arrowFocusInState(opener: OpenableState, label: string, walked: Set<string>): Promise<{ row: ArrowInStateRow; found: ArrowRow[] }> {
  const id = opener.base.id;
  const done = await inState(
    opener,
    async (source) => {
      const rows: ArrowRow[] = [];
      const first = await source();
      if (!first) return { complete: false, rows, walks: 0, notWalked: 0 };
      // Only where the arrow keys move focus: a text field or a select list uses them itself.
      const all = (await call<{ path: string[]; tag: string; inputType: string | null }[]>(first, "arrowStarts")).filter((start) => triesArrows(start) && !walked.has(start.path.join(" >>> ")));
      const starts = all.slice(0, MAX_ARROW_STARTS_IN_STATE);
      const notWalked = all.length - starts.length;
      let walks = 0;
      for (const [at, start] of starts.entries()) {
        if (timeIsUp()) return { complete: false, rows, walks, notWalked };
        // Each start from the state as it opens: a walk before may have moved focus, changed the page or left it.
        const page = at === 0 ? first : await source(true);
        if (!page) return { complete: false, rows, walks, notWalked };
        const from = start.path.join(" >>> ");
        const before = await contextState(page);
        // A walk that took the page elsewhere cannot be read on: what it reached is then nothing, and the changed context says what happened.
        // A radio button that saves its choice sends when the arrow key selects it: held back, and said.
        const writes = watchWrites(page, true);
        const walkedFrom = await orNotMeasured("wat de pijltjestoetsen vanaf hier bereiken", arrowReach(page, [start]) as Promise<Parameters<typeof probeArrowFocus>[1][]>);
        const reached = measuredOr(walkedFrom, []);
        await page.waitForLoadState("load", { timeout: 5000 }).catch(() => undefined);
        const sentNl = writes.stop();
        const after = await contextState(page).catch(() => `adres ${page.url()}`);
        walked.add(from);
        if (reached.length === 0) {
          const contextChange = [after !== before ? `met de pijltjestoetsen, voordat een ander element focus kreeg: ${after}` : null, sentNl].filter(Boolean).join("; ");
          if (contextChange || isNotMeasured(walkedFrom)) {
            walks++;
            rows.push({ page: label, state: id, fromTabStop: from, key: "ArrowDown, ArrowRight", steps: 0, contextChange: contextChange || (isNotMeasured(walkedFrom) ? walkedFrom : null) });
          }
          continue;
        }
        for (const walk of reached) {
          walks++;
          const fresh = await source(true);
          if (!fresh) return { complete: false, rows, walks, notWalked };
          const watched = watchWrites(fresh, true);
          const result = await orNotMeasured("of de pijltjestoetsen vanaf hier de context veranderen", probeArrowFocus(fresh, walk, label));
          const sent = watched.stop();
          if (isNotMeasured(result)) {
            rows.push({ page: label, state: id, fromTabStop: walk.from, key: walk.key, steps: 0, contextChange: sent || result });
            continue;
          }
          if (result) rows.push({ ...result, state: id, contextChange: [result.contextChange, sent].filter(Boolean).join("; ") || null });
        }
      }
      return { complete: true, rows, walks, notWalked };
    },
    { holdWrites: true },
  );
  const notWalked = done.found?.notWalked ?? 0;
  return { row: { state: id, viewport: done.viewport, examined: done.examined, reasonNl: done.reasonNl, walks: done.found?.walks ?? 0, ...(notWalked > 0 ? { notWalked } : {}) }, found: done.found?.rows ?? [] };
}

/** The arrow-key probe in every state of the model, each state once: menus are where arrow navigation lives. A state for which `kept` says yes is left alone. */
export async function probeArrowFocusInStates(model: ModelSweep, labelOf: (opener: StateOpener) => string, walked: Set<string>): Promise<{ rows: ArrowInStateRow[]; found: ArrowRow[] }> {
  const all = { rows: [] as ArrowInStateRow[], found: [] as ArrowRow[] };
  const openers = model.openers().filter((entry) => entry.primary);
  for (const [index, opener] of openers.entries()) {
    const id = opener.base.id;
    const notExamined = (reasonNl: string): ArrowInStateRow => ({ state: id, viewport: null, examined: false, reasonNl, walks: 0 });
    const open = opener.open;
    if (!open) {
      all.rows.push(notExamined(`de verkenner kon het niet openen: ${opener.notOpenedNl ?? ""}`));
      continue;
    }
    const label = labelOf(opener);
    const done = await memo.units.unit(
      `arrows-state:${id}`,
      unitKey(memo.state(opener), label),
      () => {
        say("pijltoetsen in toestand", index, openers.length, id);
        return withinTime(id, "pijltoetsen in toestand", { row: notExamined(`geen antwoord binnen ${STEP_TIMEOUT_MS / 1000} seconden`), found: [] as ArrowRow[] }, () => arrowFocusInState({ ...opener, open }, label, walked));
      },
      laneNotes,
      { stands: (out, noted) => out.row.examined && notesClean(noted) },
    );
    all.rows.push(done.row);
    all.found.push(...done.found);
  }
  return all;
}

/** The label of the page of the sample a state starts from; the id of the state when it starts elsewhere. */
const startLabel = (pages: PageData[]) => (opener: StateOpener): string => pages.find((page) => page.item.url === opener.startUrl)?.label ?? opener.startUrl ?? opener.base.id;

/** Repeat every arrow-key walk from the keyboard probe and watch whether focus alone changes the context. */
async function arrowFocus(open: OpenContext, pages: PageData[]): Promise<NonNullable<States["arrowFocus"]>> {
  const perPageFound = await perPage(pages.length, (index) => memo.units.unit(`arrows:${pages[index]!.item.slug}`, memo.page(pages[index]!), () => arrowFocusOnPage(open, pages, index), laneNotes, { stands: (_found, noted) => notesClean(noted) }));
  return perPageFound.flat();
}

/** Every arrow-key walk of one page of the sample, each on a fresh page. */
async function arrowFocusOnPage(open: OpenContext, pages: PageData[], index: number): Promise<NonNullable<States["arrowFocus"]>> {
  const data = pages[index]!;
  const walks = data.tabwalk.arrowReach ?? [];
  const results: NonNullable<States["arrowFocus"]> = [];
  if (walks.length === 0) return results;
  say("pijltoetsen", index, pages.length, data.label);
  await inContext(open, undefined, async (context) => {
    for (const walk of walks) {
      await inWindow(data, "pijltoetsen", undefined, async () => {
        const result = await probeArrowFocus(await freshPage(context, data), walk, data.label);
        if (result) results.push(result);
      });
    }
  });
  return results;
}

async function listenersOnEmptyPage(context: BrowserContext): Promise<Record<string, Record<string, number>>> {
  lane().guard.active = false;
  return browserListeners(await openTab(context));
}

export { formKey };

/**
 * The row of a form an earlier sweep sent, where this probe found it: on its page, in its dialog. The sample can be drawn
 * anew, so the label of then can be another page now. Where it stands comes from the probe: the caller sets the state
 * or the narrow window, as on its own rows. A picture of an attempt stays only when its name says it is of this form.
 */
function reusedFor(before: FormErrorState, now: FormErrorState): FormErrorState {
  const { state: _state, viewport: _viewport, ...rest } = copy(before);
  const own = `-${formShotName(before)}-`;
  return { ...rest, page: now.page, form: now.form, openedVia: now.openedVia, attempts: rest.attempts.map((attempt) => ({ ...attempt, screenshot: attempt.screenshot?.includes(own) ? attempt.screenshot : null })) };
}

/** Whether an earlier probe really sent a form: an attempt the site took in, or one with valid test values, which only a probe that may send makes. */
const formWasSent = (form: FormErrorState): boolean => form.attempts.some((attempt) => (attempt.sent?.length ?? 0) > 0 || attempt.input === "geldige testwaarden");

/**
 * The forms the form probe of a run has taken on. A form with the same key is tried once, on the
 * first page that has it: with permission to send, every other try would send the site the same
 * submission again and spend the budget for sending on it. A form is claimed before its first
 * attempt, so also pages that run at the same time never submit it twice. Every claim is noted, so
 * that a later sweep keeps a page only when its forms are claimed as they were.
 *
 * `earlier` are the forms of the sweep before in the same run. One that sweep really sent is never
 * tried again, also when the page or state it is on is measured again: the claim takes it as a run
 * from scratch would, and the probe gets back the row of that sweep in its place. A run from before
 * the address of a form was kept (#635) has forms without `action`; such a form counts by its fields,
 * wherever a form with the same fields sends now.
 */
export class FormClaims {
  readonly claimed = new TracedSet("claims");
  private readonly sent = new Map<string, FormErrorState>();
  private readonly sentByFields = new Map<string, FormErrorState>();

  /** `sent`: forms that a sweep which stopped halfway sent, also when it did not see the answer. */
  constructor(earlier: FormErrorState[] = [], sent: FormErrorState[] = []) {
    for (const form of [...earlier.filter(formWasSent), ...sent]) {
      if (form.action === undefined) this.sentByFields.set(formKey({ fields: form.fields, action: null }), form);
      else this.sent.set(formKey(form), form);
    }
  }

  /**
   * A claimer for one probe on one page. What that probe claimed but did not finish, because it
   * ran out of time or failed, is given back when it is settled: another page may then try it. A
   * form the probe did finish stays taken, also when the step was cut off afterwards (#723).
   * A settled probe claims nothing more. `settle` gives the rows of the forms an earlier sweep sent
   * that this probe claimed and did not try: they belong with what the probe found.
   */
  probe(): { claim: (form: FormErrorState) => boolean; settle: (delivered: FormErrorState[]) => FormErrorState[] } {
    const taken = new Set<string>();
    const fromEarlier = new Map<string, FormErrorState>();
    let open = true;
    return {
      claim: (form) => {
        const key = formKey(form);
        if (!open || this.claimed.has(key)) return false;
        this.claimed.add(key);
        taken.add(key);
        const before = this.sent.get(key) ?? this.sentByFields.get(formKey({ fields: form.fields, action: null }));
        if (before === undefined) return true;
        fromEarlier.set(key, reusedFor(before, form));
        return false;
      },
      settle: (delivered) => {
        open = false;
        const kept = new Set([...delivered.map(formKey), ...fromEarlier.keys()]);
        for (const key of taken) if (!kept.has(key)) this.claimed.delete(key);
        return [...fromEarlier.values()];
      },
    };
  }
}

/** The origins a run may send to, sorted, as the stamp of `states` keeps them. */
export const stampWrites = (permission: WritePermission | null): string[] => (permission ? [...new Set(writeOriginsOf(permission))].sort() : []);


/**
 * Everything that only shows after interaction: dialogs, form errors, key shortcuts and hover content.
 * When no page changed since the last time and the blockers are the same, what was found on
 * the pages is kept and only the keys in the states whose recipe changed are pressed again;
 * with `fresh` everything is done again. `limits` sets other limits for the hover and press probes
 * than 400 and 600, for a test that has to reach them on a small site.
 */
export async function states(runDir: string, options: { fresh?: Fresh; atOnce?: number; limits?: { hover?: number; down?: number } } = {}): Promise<States> {
  return recordTimeline(runDir, "states", () => statesRecorded(runDir, options));
}

async function statesRecorded(runDir: string, options: { fresh?: Fresh; atOnce?: number; limits?: { hover?: number; down?: number } }): Promise<States> {
  const startedAt = stepStart();
  const run = await loadRun(runDir);
  const settings = sweepAtOnce(runDir, options.atOnce);
  if (settings.noteNl) process.stderr.write(`states: ${settings.noteNl}\n`);
  const browser: Browser = await launchBrowser();
  Object.assign(mainLane, { guard: { active: false, blocked: 0 }, skipped: [], windows: new Map() });
  const sweep = await confirmLogin(browser)
    .then(() => ModelSweep.load(runDir, browser, mainLane.guard))
    .catch(async (error: Error) => {
      await browser.close();
      throw error;
    });
  // In a run with a login a control that logs out is never activated: one click ends the session for every probe after it.
  const loggedIn = runLoginMark() !== null;
  const bans = bansOfRun(runDir);
  const pressBans = bans.chatNl === null && bans.neverPress.length === 0 ? null : [bans.chatNl, bans.neverPress];
  /** The buttons of a page, each with why it may not be pressed (bans.ts). */
  const triggersOn = async (page: Page): Promise<Trigger[]> => {
    const triggers = await call<Trigger[]>(page, "triggers");
    if (pressBans === null) return triggers;
    const whys = await whyNotAt(page, triggers.map((trigger) => trigger.path));
    return triggers.map((trigger, index) => ({ ...trigger, bannedNl: whys[index] ?? null }));
  };
  const leftAlone = (page: string, trigger: Trigger): boolean => {
    if (trigger.bannedNl) {
      lane().skipped.push({ page, step: `knop "${trigger.text.slice(0, 30)}": niet toegestaan, niet bediend` });
      return true;
    }
    if (!loggedIn || !isLogout({ text: trigger.text || String(trigger.ariaLabel ?? "") })) return false;
    lane().skipped.push({ page, step: `knop "${trigger.text.slice(0, 30)}": logt uit, niet bediend` });
    return true;
  };
  mainLane.sweep = sweep;
  // What each page and state was measured as: a unit of the probes on it is kept only when that did not change.
  const measured = await measuredPages(runDir, run.sample.items);
  const blockers = sweep.blockersKey;
  // The stamp `collect` left for a page: written anew whenever collect measured the page again, also with the same content (a stylesheet that was missing, a rule engine out of time).
  const pageUnit = new Map<string, string | null>();
  for (const item of run.sample.items) pageUnit.set(item.slug, measured[item.slug]?.key === pageKey(blockers, item) ? unitKey(await sha256File(pageStampPath(runDir, item.slug))) : null);
  const stateUnit = new Map<string, string | null>();
  for (const opener of sweep.openers()) {
    const stamp = join(runDir, "site-states", opener.base.id, STATE_STAMP);
    stateUnit.set(opener.base.id, opener.key && existsSync(stamp) ? unitKey(opener.key, await sha256File(stamp)) : null);
  }
  // What every unit depends on: the version of the sweep, where the run may send, the limits, whether someone is logged in, and the states a button can open.
  const base = sha256(canonicalJson([UNITS_VERSION, SWEEP_STAMP_VERSION, stampWrites(writesForRun(runDir)), options.limits ?? {}, loggedIn, modelPartsOf(sweep), ...(pressBans === null ? [] : [pressBans])]));
  const earlier = !standsUnder(join(runDir, STATES_UNITS), options.fresh) ? null : await readStamp<UnitsFile>(join(runDir, STATES_UNITS));
  const earlierUnits = earlier !== null && earlier.version === UNITS_VERSION && earlier.base === base ? earlier.units : null;
  // What a sweep that stopped halfway sent, and what this one sends.
  const sentBefore = (earlier?.sent ?? []) as FormErrorState[];
  formSteps.length = 0;
  memo = { units: new Units(earlierUnits), page: (data) => pageUnit.get(data.item.slug) ?? null, state: (opener) => stateUnit.get(opener.base.id) ?? null };
  const units = memo.units;
  for (const [name, store] of [["settings", seenSettings], ["engines", revealedEngines], ["textWatch", textWatches]] as const) units.register(name, store);
  /** A browser context of the group that runs now: with its guard, and seeded and watched by its copy of the sweep. */
  const contextOfLane = (viewport?: { width: number; height: number }): Promise<BrowserContext> => {
    const { guard, sweep: own } = lane();
    return openContext(browser, { ...(viewport ? { viewport } : {}), guard, sweep: own });
  };
  // confirmationProbe: the form probe records the step before sending (WCAG 3.3.4); the dossier tells such a run from an older one by it.
  const result: States = { dialogs: [], formErrors: [], confirmationProbe: 1, singleKeys: { pagesExamined: 0, keysPressed: KEYS, reactions: [] }, hover: [], examined: { triggers: 0, forms: 0, hoverTargets: 0 } };
  try {
    seenSettings.clear();
    textWatches.clear();
    revealedEngines.reset();
    // The forms, the buttons and the settings. Each distinct trigger is activated once, on the first page that has it.
    const triggersAndForms = async (): Promise<{ dialogs: States["dialogs"]; formErrors: States["formErrors"]; settings: NonNullable<States["settings"]>; triggers: number; inStates: FormsInStateRow[] }> => {
      const allSettings: NonNullable<States["settings"]> = [];
      const dialogs: States["dialogs"] = [];
      const formErrors: States["formErrors"] = [];
      const pressed = new ButtonsPressed();
      // A form the sweep before really sent is not sent again, also when its page is measured again; with --fresh everything is.
      const formClaims = new FormClaims(options.fresh ? [] : (run.states?.formErrors ?? []), sentBefore);
      memo.units.register("triggers", pressed.seen);
      memo.units.register("answers", pressed.answers);
      memo.units.register("claims", formClaims.claimed);
      /** What one page added, in the order the probe found it. */
      const take = (found: { dialogs: States["dialogs"]; formErrors: States["formErrors"]; settings: NonNullable<States["settings"]> }): void => {
        dialogs.push(...found.dialogs);
        formErrors.push(...found.formErrors);
        allSettings.push(...found.settings);
      };
      // A page is one unit: what it found depends on the page and on what the pages before it took, which the unit notes.
      const onPage = (id: string, data: PageData, work: (found: { dialogs: States["dialogs"]; formErrors: States["formErrors"]; settings: NonNullable<States["settings"]> }) => Promise<void>) =>
        memo.units.unit(
          id,
          memo.page(data),
          async () => {
            const found = { dialogs: [] as States["dialogs"], formErrors: [] as States["formErrors"], settings: [] as NonNullable<States["settings"]> };
            textWatches.begin(data.label);
            await work(found);
            textWatches.end(data.label);
            return found;
          },
          laneNotes,
          { stands: (_found, noted) => notesClean(noted) },
        );
      await inContext(contextOfLane, undefined, async (context) => {
        for (const [index, data] of run.pages.entries()) {
          take(
            await onPage(`forms:${data.item.slug}`, data, async (found) => {
              say("formulieren en knoppen", index, run.pages.length, `${data.label} ${data.item.url}`);
              const inPage = formClaims.probe();
              // A form the probe finished before the step ran out stays taken, and so does a form it really sent: only the rest goes back (#723).
              const formsDuringPage = formStep();
              const { triggers } = await withinTime(data.label, "formulieren", { triggers: [] as Trigger[], inPageForms: [] as FormErrorState[] }, async () => {
                const page = await freshPage(context, data);
                const triggersFound = await triggersOn(page);
                const forms = await probeForms(page, { label: data.label, url: data.item.url, outDir: runDir, openedVia: null, socketMessagesBlocked: refusedInLane, restore: restore(context, data), claim: inPage.claim, onDone: (form) => formsDuringPage.done.push(form), onSend: (form) => formsDuringPage.sent.push(form) });
                return { triggers: triggersFound, inPageForms: forms };
              });
              found.settings.push(
                ...(await withinTime(data.label, "instellingen", [] as NonNullable<States["settings"]>, async () => {
                  const settingsPage = await freshPage(context, data);
                  return probeSettings(settingsPage, { label: data.label, openedVia: null, seen: seenSettings, full: settingsFull(seenSettings) });
                })),
              );
              const sentBefore = inPage.settle([...formsDuringPage.done, ...formsDuringPage.sent]);
              // What the step measured before it ran out is evidence all the same, also a form it did not finish after the send.
              found.formErrors.push(...new Set([...formsDuringPage.done, ...formsDuringPage.sent]), ...sentBefore);
              for (const trigger of triggers) {
                const taken = pressed.take(trigger);
                if (!taken || leftAlone(data.label, trigger)) continue;
                const inDialog = formClaims.probe();
                // What the probe finished before the step ran out stays taken, and so does what it really sent; only the rest goes back (#723).
                const formsDuring = formStep();
                const probed = await withinTime(data.label, `knop "${trigger.text.slice(0, 30)}"`, null, () => triggerOnFreshPage(context, data, trigger, runDir, DESKTOP, inDialog.claim, formsDuring, taken.extra));
                const sentBefore = inDialog.settle([...formsDuring.done, ...formsDuring.sent]);
                // A form in a dialog of a step that ran out is kept: it was measured, and its window is closed. A send counts all the same.
                found.formErrors.push(...new Set([...formsDuring.done, ...formsDuring.sent]), ...sentBefore);
                if (!probed) continue;
                found.dialogs.push(probed.dialog);
                found.settings.push(...probed.settings);
                process.stderr.write(`states ${data.label} "${probed.dialog.trigger}" -> ${probed.dialog.kind ?? "geen reactie"}\n`);
              }
            }),
          );
        }
      });
      // Some controls only exist on a narrow screen, such as a menu button. Activate those there.
      await inContext(contextOfLane, MOBILE, async (mobile) => {
        for (const [index, data] of run.pages.entries()) {
          take(
            await onPage(`forms-smal:${data.item.slug}`, data, async (found) => {
              say("knoppen smal", index, run.pages.length, data.label);
              const triggers = await inWindow(data, "knoppen op een smal scherm", [] as Trigger[], async () => {
                return triggersOn(await freshPage(mobile, data));
              });
              for (const trigger of triggers) {
                const taken = pressed.take(trigger);
                if (!taken || leftAlone(data.label, trigger)) continue;
                // A form in a dialog that only opens here is kept as the wide screen keeps it; one the wide screen already tried is claimed and not sent again.
                const inDialog = formClaims.probe();
                const formsDuring = formStep();
                const probed = await withinTime(data.label, `knop "${trigger.text.slice(0, 30)}" (smal)`, null, () => triggerOnFreshPage(mobile, data, trigger, runDir, `${MOBILE.width}x${MOBILE.height}`, inDialog.claim, formsDuring, taken.extra));
                const sentBefore = inDialog.settle([...formsDuring.done, ...formsDuring.sent]);
                found.formErrors.push(...[...new Set([...formsDuring.done, ...formsDuring.sent]), ...sentBefore].map((form) => ({ ...form, viewport: "smal" as const })));
                if (!probed) continue;
                found.dialogs.push(probed.dialog);
                found.settings.push(...probed.settings.map((setting) => ({ ...setting, viewport: "smal" as const })));
                process.stderr.write(`states ${data.label} smal "${probed.dialog.trigger}" -> ${probed.dialog.kind ?? "geen reactie"}\n`);
              }
            }),
          );
        }
      });
      // The forms and settings in the states of the model, after the pages: a form the pages tried is claimed and left alone (#832).
      const inStates = await probeFormsInStates(lane().sweep!, { outDir: runDir, claims: formClaims, seen: seenSettings, labelOf: startLabel(run.pages), buttons: { pressed, triggersOn, leftAlone } });
      dialogs.push(...inStates.dialogs);
      formErrors.push(...inStates.forms);
      allSettings.push(...inStates.settings);
      return { dialogs, formErrors, settings: allSettings, triggers: pressed.count, inStates: inStates.rows };
    };
    const keysOnPages = (): Promise<States["singleKeys"]> => probeSingleKeys(contextOfLane, run.pages);
    const keysInStates = (): Promise<StateKeys[]> => budget.slots.run(() => probeSingleKeysInStates(lane().sweep!));
    // The pointer probes: every page in the default window, one page of each page type in the narrow one, and every state of the model.
    const pointer = async () => {
      // What the test browser itself listens for on an empty page: to be subtracted from every page's count.
      const browserListeners = await budget.slots.run(() => inContext(contextOfLane, undefined, listenersOnEmptyPage));
      const narrowPages = onePagePerType(sweep, run.pages);
      const hovering = new HoverRun(runDir, options.limits?.hover);
      const pressing = new DownRun(options.limits?.down);
      // Pointing and pressing keep their own counts and limits: their pages run next to each other.
      const [hoveredNarrow, pressedOn] = await besideEachOther(
        () => probeHover(contextOfLane, run.pages, narrowPages, hovering),
        () => probeDownEvents(contextOfLane, run.pages, narrowPages, browserListeners, pressing),
      );
      // The counts are those of the pages; what a state added is in its own row.
      const pagesHover = hovering.coverage();
      const pagesDown = { kindsFound: pressing.seen.size + pressing.left.size, examined: pressing.results.length };
      const inStates = await budget.slots.run(() => probePointerInStates(lane().sweep!, hovering, pressing, browserListeners));
      return { browserListeners, hovering, pressing, hoveredNarrow, pressedOn, pagesHover, pagesDown, inStates };
    };
    // The arrow-key walks of the pages, then those in the states of the model that start where no page had a list (#832).
    const arrows = async (): Promise<{ onPages: NonNullable<States["arrowFocus"]>; inStates: Awaited<ReturnType<typeof probeArrowFocusInStates>> }> => {
      const onPages = await arrowFocus(contextOfLane, run.pages);
      // Where a walk started, on the pages and in the states before: a list there is walked once. A state notes what it looked up and added.
      const walked = new TracedSet("walked", arrowWalkedOnPages(run.pages));
      memo.units.register("walked", walked);
      const inStates = await budget.slots.run(() => probeArrowFocusInStates(lane().sweep!, startLabel(run.pages), walked));
      return { onPages, inStates };
    };
    // Five groups, each in browser contexts of its own. They run one after the other or, with atOnce, at the same time; what they found is taken in this order.
    const groups: (() => Promise<unknown>)[] = [() => budget.slots.run(triggersAndForms), keysOnPages, keysInStates, pointer, arrows];
    const own: Lane[] = groups.map((_, index) => ({ ...laneOf(mainLane), group: STATES_GROUPS[index]! }));
    // Within a group the pages run at the same time as well: together never more browsers than atOnce.
    const atOnce = settings.atOnce;
    budget = { atOnce, slots: new Slots(atOnce) };
    progress = new ProgressFile(runDir, "states", [...STATES_GROUPS], atOnce);
    const tracked = progress;
    if (atOnce > 1) process.stderr.write(`states: ${atOnce} browsers tegelijk, voor de vijf groepen proeven en de pagina's binnen een groep, ${settings.navigationDelayMs} ms tussen twee navigaties naar dezelfde site\n`);
    const found = await withSpacing(settings, () =>
      inOrder<unknown>(
        groups.length,
        atOnce > 1 ? groups.length : 1,
        (index) =>
          lanes.run(own[index]!, async () => {
            tracked.start(STATES_GROUPS[index]!);
            const value = await groups[index]!();
            tracked.end(STATES_GROUPS[index]!);
            return value;
          }),
        (index) => takeLane(mainLane, own[index]!),
      ),
    );
    const [forms, keys, keysStates, pointed, arrowed] = found as [Awaited<ReturnType<typeof triggersAndForms>>, States["singleKeys"], StateKeys[], Awaited<ReturnType<typeof pointer>>, Awaited<ReturnType<typeof arrows>>];
    result.dialogs = forms.dialogs;
    result.formErrors = forms.formErrors;
    result.examined.triggers = forms.triggers;
    result.examined.forms = forms.formErrors.length;
    result.singleKeys = keys;
    result.singleKeys.states = keysStates;
    result.browserListeners = pointed.browserListeners;
    const { hovering, pressing, pagesHover, pagesDown, inStates } = pointed;
    result.hover = hovering.hover;
    result.examined.hoverTargets = hovering.examined;
    result.hoverContrast = hovering.contrast;
    result.hoverNonText = hovering.nonText;
    // A kind that the limit left out is named wherever it was found, on a page or in a state.
    const leftOut = hovering.coverage();
    result.hoverCoverage = { ...pagesHover, notExamined: leftOut.notExamined, notExaminedExamples: leftOut.notExaminedExamples, nonControlsExamined: leftOut.nonControlsExamined, iconOnly: hovering.iconOnly, narrowPages: pointed.hoveredNarrow, states: inStates.hover };
    result.downEvents = pressing.results;
    result.examined.downEventTargets = pressing.results.length;
    result.downEventCoverage = { limit: pressing.limit, ...pagesDown, goneBeforePress: pressing.gone, notExamined: pressing.left.size, notExaminedExamples: [...pressing.left.values()].slice(0, EXAMPLES_NOT_EXAMINED), ...pointed.pressedOn, states: inStates.down };
    result.settings = forms.settings;
    result.arrowFocus = [...arrowed.onPages, ...arrowed.inStates.found];
    result.arrowFocusInStates = arrowed.inStates.rows;
    result.formsInStates = forms.inStates;
    result.skipped = [...mainLane.skipped];
    if (mainLane.windows.size > 0) result.embedded = [...mainLane.windows.values()];
    // What a probe did not reach because the session ran out, or because the site is down, is not written down as not there.
    await confirmLogin(browser);
    throwIfSiteUnavailable();
    result.blockers = { closedOnPage: sweep.dismissals.filter((entry) => entry.dismissed).length, notClosed: sweep.dismissals.filter((entry) => !entry.dismissed).map((entry) => ({ url: entry.url, blocker: entry.blocker, reasonNl: entry.reasonNl, where: entry.where })) };
    await writeEvidence(runDir, RUN_FILES, "states", result);
    await writeJson(join(runDir, STATES_UNITS), { version: UNITS_VERSION, base, units: units.now } satisfies UnitsFile);
    if (units.kept > 0) process.stderr.write(`states: ${units.kept} van de ${units.kept + units.measured} delen overgenomen uit de vorige veegronde, want de pagina of toestand en wat de delen ervoor deden is hetzelfde; ${units.measured} opnieuw gemeten${units.measured > 0 ? `: ${[...units.measuredIds].sort().join(", ")}` : ""}\n`);
    await writeManifest(runDir, { command: "states", startedAt, ...result.examined, atOnce, laneSeconds: tracked.finish(), unitsKept: units.kept, unitsMeasured: units.measured }, browser.version());
  } catch (error) {
    // A session that ran out, or a site that is down: the units that were done are kept, and so is what was sent, so the next run does the rest and sends no form twice (#978).
    if (error instanceof LoginExpired || error instanceof SiteUnavailable) {
      const sent = [...sentBefore, ...formSteps.flatMap((step) => [...new Set([...step.sent, ...step.done.filter(formWasSent)])])];
      await writeJson(join(runDir, STATES_UNITS), { version: UNITS_VERSION, base, units: { ...earlierUnits, ...units.now }, ...(sent.length > 0 ? { sent } : {}) } satisfies UnitsFile);
    }
    throw error;
  } finally {
    progress = null;
    memo = { units: new Units(null), page: () => null, state: () => null };
    await browser.close();
    const room = new EvidenceRoom(runDir);
    room.later(join(runDir, "states"));
    await sayRoom(room, "states");
  }
  return result;
}

/**
 * Take over where one group of probes reached each embedded window, after the groups before it:
 * a window opened on its own once stays so, and what failed in it is added. This is what one list
 * kept by every group in turn would hold.
 */
function takeWindows(into: Map<string, Embedded>, from: Map<string, Embedded>): void {
  for (const [label, entry] of from) {
    const known = into.get(label);
    if (!known) {
      into.set(label, entry);
      continue;
    }
    if (entry.apartNl) Object.assign(known, { inPlaceOn: null, apartNl: entry.apartNl });
    known.failedNl.push(...entry.failedNl);
  }
}
