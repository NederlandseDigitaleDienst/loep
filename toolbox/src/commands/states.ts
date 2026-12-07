import { AsyncLocalStorage } from "node:async_hooks";
import { recordTimeline } from "../lib/timeline.ts";
import { join } from "node:path";
import type { Browser, BrowserContext, Page } from "playwright";
import { call } from "../browser/call.ts";
import { confirmLogin, firstLineOf, INPAGE_PATH, launchBrowser, loadPage, loadSampled, markRefused, newContext, refusedSoFar, retryOnce, settlePage, type WriteGuard } from "../browser/session.ts";
import { isLogout, LoginExpired, runLoginMark, throwIfLoginExpired } from "../lib/login.ts";
import { canonicalJson, pageLabels, readJson, sha256, slugForUrl, writeJson } from "../lib/canonical.ts";
import { RUN_FILES, writeEvidence } from "../lib/evidence-files.ts";
import { measuredPages, pageKey, readStamp, STATES_STAMP } from "../lib/sweepstamp.ts";
import { REFUSED_FOR_RUN } from "../lib/sweep-coverage.ts";
import { inOrder, Slots, sweepAtOnce, Turns, withSpacing } from "../lib/atonce.ts";
import { stepStart, writeManifest } from "../lib/manifest.ts";
import { loadRun, type FormErrorState, type PageData, type RunData, type States } from "../lib/rundata.ts";
import { writeOriginsOf, writesForRun, type WritePermission } from "../lib/writes.ts";
import { contextState, newTextWatch, type Described, type TextWatch } from "../instruments/activate.ts";
import { DESKTOP, probeTrigger, type ModelPart } from "../instruments/dialog.ts";
import { probeForms } from "../instruments/forms.ts";
import { probeHoverTarget } from "../instruments/hover.ts";
import { browserListeners, firstKeyReaction, KEYS, leaveTextEntry, probeArrowFocus } from "../instruments/keys.ts";
import { arrowReach, triesArrows } from "../instruments/keyboard.ts";
import { progressLine, sayingItRuns, StepStop, STILL_RUNNING_MS, withinTime as limited } from "../instruments/limit.ts";
import { ProgressFile } from "../lib/progress.ts";
import { DELEGATING, DOWN_EVENTS, downEventTargets, downProbeKinds, probeDownEvent, type DownTarget } from "../instruments/pointer.ts";
import { MAX_SETTINGS, probeSettings, watchWrites } from "../instruments/settings.ts";
import { OriginBlocked } from "../session/blockade.ts";
import { holds } from "../session/recipe.ts";
import type { Surface } from "../session/surface.ts";
import { ModelSweep, type StateOpener } from "./modelsweep.ts";
import type { Sample, SampleItem } from "./sample.ts";

type StatePage = Pick<PageData, "label" | "item">;

export interface StatePipeline {
  facts: (item: SampleItem) => Promise<PageData["facts"] | null>;
  arrows: (item: SampleItem) => Promise<PageData["tabwalk"] | null>;
  collected: Promise<void>;
}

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
function perPage<T>(count: number, work: (index: number) => Promise<T>, before?: (index: number) => Promise<T | undefined>): Promise<T[]> {
  const group = lane();
  const own: Lane[] = [];
  return inOrder(
    count,
    budget.atOnce,
    async (index) => {
      own[index] = laneOf(group);
      const skip = before ? await before(index) : undefined;
      if (skip !== undefined) return skip;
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
async function inContext<T>(open: OpenContext, viewport: { width: number; height: number } | undefined, work: (context: BrowserContext) => Promise<T>): Promise<T> {
  const context = await open(viewport);
  try {
    return await work(context);
  } finally {
    await context.close().catch(() => undefined);
  }
}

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
/** A state with many controls takes longer than one step on a page. */
const STATE_PROBE_TIMEOUT_MS = 600_000;
/** What is found in the narrow window is counted apart from the same control in the default window: it can look and behave differently there. */
const NARROW_KEY = "smal|";
const DEFAULT_WIDTH = 1280;
/** A state that was recorded in a window narrower than this is a state of the narrow layout. */
const NARROW_BELOW = 768;
const MAX_KEY_REACTIONS_IN_STATE = 8;
const EXAMPLES_NOT_EXAMINED = 25;

const STEP_TIMEOUT_MS = 180_000;
/** Each kind of setting is changed once in a run. */
const seenSettings = new Set<string>();

/**
 * Run one probe step with a time limit. A page that never settles must not stall the
 * whole run; the step is recorded as not examined instead. The `stop` follows what the
 * step opened and closes it when the time is up, so that the probe it gives up on cannot
 * send a form after the step is over (#723).
 */
async function withinTime<T>(page: string, step: string, fallback: T, work: () => Promise<T>, limitMs = STEP_TIMEOUT_MS, stop?: StepStop): Promise<T> {
  const outcome = await sayingItRuns(`states ${page} ${step}`, () => limited(limitMs, work, stop));
  if (outcome.ok) return outcome.value;
  // A session that ran out is no step that was skipped: the command stops.
  throwIfLoginExpired();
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
async function freshPage(context: BrowserContext, data: StatePage): Promise<Page> {
  const { guard, sweep, windows } = lane();
  guard.active = false;
  const mark = sweep?.mark();
  const { page, placement } = await retryOnce(`states ${data.label} ${data.item.url}`, async () => {
    // A try that failed leaves no closed blocker behind.
    if (mark) sweep?.rewind(mark);
    const tab = await context.newPage();
    // Watched before the load: a page that redirects into an excluded path is not opened at all (#739).
    await sweep?.watchRedirects(tab);
    try {
      return await loadSampled(tab, data.item, async (loaded) => void (await sweep?.dismiss(context, loaded, dismissedDuring())));
    } catch (error) {
      await tab.close().catch(() => undefined);
      throw error;
    }
  }).catch((error: Error) => {
    throwIfLoginExpired();
    if (error instanceof LoginExpired) throw error;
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
const restore = (context: BrowserContext, data: StatePage) => async (page: Page): Promise<void> => {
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
 * unless the page did not load twice: then the probe is written down as not done there.
 */
async function inWindow<T>(data: StatePage, probeNl: string, fallback: T, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throwIfLoginExpired();
    const reason = firstLineOf(error);
    const { skipped: skippedSteps, windows } = lane();
    if (!data.item.embeddedOn?.length) {
      if (!(error instanceof PageNotLoaded)) throw error;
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

/** Per page: what changes by itself, watched once and shared by the triggers there, at every window size (#836). */
const textWatches = new Map<string, TextWatch>();
/** How often a run lets the rule engines look at what an expander revealed: an FAQ of many questions shares one build. */
const REVEALED_ENGINE_RUNS = 30;
/**
 * What is left of that budget in this run, and how much each page used. The triggers go one after the other in the order
 * of the pages, so the same run spends it on the same triggers. Both are set back at the start of every run: a count of
 * an earlier run in the same process (a test that sweeps twice) would leave the engines out on other triggers.
 */
const revealedEngines: { left: number; perPage: Map<string, number> } = { left: REVEALED_ENGINE_RUNS, perPage: new Map() };

/** The states of the site model a trigger can open on the page itself: a component with a recipe and a postcondition outside an embedded window. */
function modelParts(): ModelPart[] {
  const model = lane().sweep?.model;
  if (!model) return [];
  return model.components.flatMap((component) => (component.recipe && component.postcondition && !component.frame && !component.postcondition.frame ? [{ id: component.id, postcondition: component.postcondition }] : []));
}

async function triggerOnFreshPage(context: BrowserContext, data: StatePage, trigger: Described, runDir: string, viewport: string, claimForm: (form: FormErrorState) => boolean, stop?: StepStop, forms?: FormsDuringStep): ReturnType<typeof probeTrigger> {
  const textWatch = textWatches.get(data.label) ?? newTextWatch();
  textWatches.set(data.label, textWatch);
  const page = await freshPage(context, data);
  // A button can submit a form: when the step runs out of time, this window closes (#723).
  stop?.watch(page);
  try {
    return await probeTrigger(page, trigger, {
      label: data.label,
      url: data.item.url,
      outDir: runDir,
      viewport,
      socketMessagesBlocked: refusedInLane,
      socketMessagesSent,
      seenSettings,
      claimForm,
      textWatch,
      modelParts: modelParts(),
      revealedEngines,
      ...(forms !== undefined ? { onFormDone: (form: FormErrorState) => forms.done.push(form), onFormSend: (form: FormErrorState) => forms.sent.push(form) } : {}),
    });
  } finally {
    await page.close();
  }
}

async function probeSingleKeys(open: OpenContext, pages: StatePage[]): Promise<States["singleKeys"]> {
  const perPageFound = await perPage(pages.length, async (index) => {
    const data = pages[index]!;
    const reactions: States["singleKeys"]["reactions"] = [];
    await step("toetsen", index, pages.length, data.label, () =>
      inContext(open, undefined, (context) =>
        inWindow(data, "losse toetsen", undefined, async () => {
          let page = await freshPage(context, data);
          let rest = KEYS;
          for (;;) {
            const reaction = await firstKeyReaction(page, rest);
            if (!reaction) break;
            reactions.push({ page: data.label, key: reaction.key, change: reaction.change, details: reaction.details });
            rest = rest.slice(reaction.index + 1);
            await page.close();
            page = await freshPage(context, data);
          }
          await page.close();
        }),
      ),
    );
    return reactions;
  });
  return { pagesExamined: pages.length, keysPressed: KEYS, reactions: perPageFound.flat() };
}

type StateKeys = NonNullable<States["singleKeys"]["states"]>[number];

/** The single keys in one state of the model. After a reaction the state is opened again and the rest of the keys follow. */
async function keysInState(opener: StateOpener & { open: NonNullable<StateOpener["open"]> }, stop?: StepStop): Promise<StateKeys> {
  const row: StateKeys = { state: opener.base.id, examined: false, reasonNl: null, focusAfterOpening: null, focusTakenOutOfTextField: false, keysPressed: 0, reactions: [] };
  let rest = KEYS;
  for (let round = 0; round <= MAX_KEY_REACTIONS_IN_STATE; round++) {
    const opened = await opener.open();
    // A key can submit a form: when the step runs out of time, this window closes (#723).
    if (opened.surface) stop?.watch(opened.surface.context);
    try {
      if (!opened.reached || !opened.surface) return { ...row, reasonNl: opened.reasonNl ?? "de toestand is niet bereikt" };
      const { page } = opened.surface;
      const focus = await leaveTextEntry(page);
      row.focusAfterOpening = focus.focusWas;
      row.focusTakenOutOfTextField = focus.moved;
      if (focus.moved && opened.post && !(await holds(page, opened.post)).holds) return { ...row, reasonNl: "na het openen stond de focus in een invoerveld, waar een letter invoer is; toen de focus eruit werd gehaald, sloot het onderdeel" };
      const reaction = await firstKeyReaction(page, rest);
      row.examined = true;
      if (!reaction) return { ...row, keysPressed: KEYS.length };
      row.reactions.push({ key: reaction.key, change: reaction.change });
      rest = rest.slice(reaction.index + 1);
      row.keysPressed = KEYS.length - rest.length;
    } finally {
      await opened.surface?.context.close().catch(() => undefined);
    }
  }
  return rest.length > 0 ? { ...row, reasonNl: `gestopt na ${row.reactions.length} reacties`, keysNotPressed: rest } : row;
}

/** The single keys in every state of the model: a shortcut that only works while a dialog or panel is open is found there. */
export async function probeSingleKeysInStates(model: ModelSweep, kept: (opener: StateOpener) => StateKeys | null = () => null): Promise<StateKeys[]> {
  const rows: StateKeys[] = [];
  // A blocker is the same at every size and scheme; its first variant stands for it.
  const openers = model.openers().filter((entry) => entry.primary);
  for (const [index, opener] of openers.entries()) {
    const known = kept(opener);
    if (known) {
      rows.push(known);
      continue;
    }
    const notExamined = (reasonNl: string): StateKeys => ({ state: opener.base.id, examined: false, reasonNl, focusAfterOpening: null, focusTakenOutOfTextField: false, keysPressed: 0, reactions: [] });
    const open = opener.open;
    if (!open) rows.push(notExamined(`de verkenner kon het niet openen: ${opener.notOpenedNl ?? ""}`));
    else {
      say("toetsen in toestand", index, openers.length, opener.base.id);
      const stop = new StepStop();
      rows.push(await withinTime(opener.base.id, "toetsen in toestand", notExamined(`geen antwoord binnen ${STEP_TIMEOUT_MS / 1000} seconden`), () => keysInState({ ...opener, open }, stop), STEP_TIMEOUT_MS, stop));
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
type SparePage = (work: (source: PageSource) => Promise<void>) => Promise<void> | undefined;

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
    HoverRun.append(this, rows);
  }

  private static append(into: HoverRows, rows: HoverRows): void {
    into.hover.push(...rows.hover);
    into.contrast.push(...rows.contrast);
    into.nonText.push(...rows.nonText);
    into.iconOnly.push(...rows.iconOnly);
    into.nonControls += rows.nonControls;
  }

  /** The controls of a place, and after them what is no control but announces more for whoever points at it: an abbreviation, an icon with a description. */
  private static async targets(page: Page): Promise<HoverTarget[]> {
    return [...(await call<HoverTarget[]>(page, "hoverTargets")), ...(await call<HoverTarget[]>(page, "hoverHints").catch(() => []))];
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

  /** Count a control as pointed at; its number names its screenshots. */
  private take(kind: { examined: number }): number {
    kind.examined++;
    this.examined++;
    return this.examined;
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
  async on(place: Place, source: PageSource, progress: (done: number, of: number) => void = () => undefined): Promise<{ controls: number; kinds: number; pointedAt: number; complete: boolean }> {
    const first = await source();
    if (!first) return { controls: 0, kinds: 0, pointedAt: 0, complete: false };
    const targets = await HoverRun.targets(first);
    const found = { controls: 0, kinds: 0, pointedAt: 0, complete: true };
    for (const [index, target] of targets.entries()) {
      const picked = this.pick(place, target, found);
      if (!picked) continue;
      const page = await source();
      if (!page) {
        found.complete = false;
        break;
      }
      const number = this.take(picked.kind);
      found.pointedAt++;
      progress(index, targets.length);
      await this.point(page, place, target, number, picked.named, this);
    }
    return found;
  }

  /**
   * Go over the controls of one page of the sample, next to other pages: at its turn the page
   * chooses all controls it points at, then points at them while the next page chooses. What it
   * found goes into `into`, which the caller keeps in the order of the pages. A page of the sample
   * loads again when asked, so every control chosen is pointed at, as `on` would have done.
   * Long pages may use idle browser slots for independent copies of the page.
   */
  async onPage(place: Place, source: PageSource, into: HoverRows, order: PageTurn, progress: (done: number, of: number) => void = () => undefined, spare?: SparePage): Promise<void> {
    const first = await source();
    if (!first) return;
    const targets = await HoverRun.targets(first);
    await order.turn();
    const found = { controls: 0, kinds: 0 };
    const chosen: { index: number; target: HoverTarget; number: number; named: { page: string; control: string } }[] = [];
    for (const [index, target] of targets.entries()) {
      const picked = this.pick(place, target, found);
      if (picked) chosen.push({ index, target, number: this.take(picked.kind), named: picked.named });
    }
    order.chosen();
    if (spare && chosen.length >= 36) {
      const measurements: (HoverRows | undefined)[] = new Array(chosen.length);
      const helpers: Promise<void>[] = [];
      let next = 0;
      const measure = async (position: number, pageSource: PageSource): Promise<boolean> => {
        const page = await pageSource();
        if (!page) return false;
        const { index, target, number, named } = chosen[position]!;
        const measured = HoverRun.rows();
        progress(index, targets.length);
        await this.point(page, place, target, number, named, measured);
        measurements[position] = measured;
        return true;
      };
      const work = async (pageSource: PageSource, primary: boolean): Promise<void> => {
        while (next < chosen.length) {
          if (primary && helpers.length < 2 && chosen.length - next >= 20 && next % 5 === 0) {
            const helper = spare((pageSource) => work(pageSource, false));
            if (helper) helpers.push(helper.catch(() => undefined));
          }
          if (!await measure(next++, pageSource)) return;
        }
      };
      try { await work(source, true); }
      finally { await Promise.all(helpers); }
      let canRetry = true;
      for (let position = 0; position < chosen.length; position++) {
        if (!measurements[position] && canRetry) canRetry = await measure(position, source);
        const rows = measurements[position];
        if (rows) HoverRun.append(into, rows);
      }
      return;
    }
    for (const { index, target, number, named } of chosen) {
      const page = await source();
      if (!page) break;
      progress(index, targets.length);
      await this.point(page, place, target, number, named, into);
    }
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
  private pick(place: Place, target: DownTarget, kind: string, found: { kindsFound: number }): boolean {
    const key = `${place.narrow ? NARROW_KEY : ""}${kind}`;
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

  /** Go over the controls of a state of the model, one after the other: when the state does not open again, the controls after it are not noted. */
  async on(place: Place, source: PageSource, listening: Set<string>, delegated: boolean, progress: (done: number, of: number) => void = () => undefined): Promise<{ kindsFound: number; pressed: number; complete: boolean }> {
    const first = await source();
    if (!first) return { kindsFound: 0, pressed: 0, complete: false };
    const targets = await downEventTargets(first, listening, delegated);
    const kinds = downProbeKinds(targets);
    const found = { kindsFound: 0, pressed: 0, complete: true };
    // Whether the next control gets a fresh page carries over from one control to the next.
    const state = { fresh: false };
    for (const [index, target] of targets.entries()) {
      if (!this.pick(place, target, kinds.get(target)!, found)) continue;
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
  async onPage(place: Place, source: PageSource, listening: Set<string>, delegated: boolean, into: DownRows, order: PageTurn, progress: (done: number, of: number) => void = () => undefined): Promise<void> {
    const first = await source();
    if (!first) return;
    const targets = await downEventTargets(first, listening, delegated);
    const kinds = downProbeKinds(targets);
    await order.turn();
    const chosen = [...targets.entries()].filter(([, target]) => this.pick(place, target, kinds.get(target)!, { kindsFound: 0 })).map(([index, target]) => ({ index, target }));
    order.chosen();
    await this.press(place, source, chosen, targets.length, listening, delegated, into, progress);
  }
}

/** What pressing found in one place, kept apart until it is that place's turn to be taken over. */
interface DownRows {
  results: NonNullable<States["downEvents"]>;
  gone: { page: string; control: string }[];
}

/** A page of the sample for a probe that goes over many controls: loaded once, and again when the probe asks for a fresh one. */
function pageSource(context: BrowserContext, data: StatePage): { source: PageSource; close: () => Promise<void> } {
  let page: Page | null = null;
  const close = async (): Promise<void> => {
    await page?.close().catch(() => undefined);
    page = null;
  };
  return {
    close,
    source: async (fresh = false) => {
      if (page && !fresh) {
        await page.mouse.move(0, 0).catch(() => undefined);
        return page;
      }
      await close();
      page = await freshPage(context, data);
      return page;
    },
  };
}

type OpenableState = StateOpener & { open: NonNullable<StateOpener["open"]> };

/**
 * A state of the model for a probe that goes over the controls in it. The state is opened by its
 * recipe; when a step of the probe closed it (Escape after a tooltip, a press that acted), it is
 * opened again from a clean page and the probe goes on with the next control.
 */
export async function inState<T extends { complete: boolean }>(opener: OpenableState, work: (source: PageSource, narrow: boolean, writesHeldBack: () => number) => Promise<T>, stop?: StepStop, options: { holdWrites?: boolean } = {}): Promise<{ examined: boolean; reasonNl: string | null; viewport: string | null; found: T | null; heldBack: number }> {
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
    if (stop?.stopped) {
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
    // The window of this step, so that a step that runs out of time closes it: a page that is closed presses nothing (#723).
    stop?.watch(next.surface.context);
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
  const counts = await call<Record<string, Record<string, number>>>(page, "listenerCounts").catch(() => ({}) as Record<string, Record<string, number>>);
  return DOWN_EVENTS.some((event) => DELEGATING.some((target) => (counts[event]?.[target] ?? 0) > (ownOfBrowser[event]?.[target] ?? 0)));
}

/** The pointer probes in one state of the model: what is in the state and was not on a page is pointed at and pressed. */
export async function pointerInState(opener: OpenableState, hovering: HoverRun, pressing: DownRun, ownOfBrowser: Record<string, Record<string, number>>, stop?: StepStop): Promise<{ hover: HoverInState; down: DownInState }> {
  const id = opener.base.id;
  const pointed = await inState(opener, (source, narrow) => hovering.on({ label: id, narrow, state: id, shot: `state-${id}` }, source), stop);
  const pressed = await inState(opener, async (source, narrow) => {
    const page = await source();
    return pressing.on({ label: id, narrow, state: id, shot: `state-${id}` }, source, new Set(), page ? await documentListens(page, ownOfBrowser) : false);
  }, stop);
  return {
    hover: { state: id, viewport: pointed.viewport, examined: pointed.examined, reasonNl: pointed.reasonNl, controls: pointed.found?.controls ?? 0, kinds: pointed.found?.kinds ?? 0, pointedAt: pointed.found?.pointedAt ?? 0 },
    down: { state: id, viewport: pressed.viewport, examined: pressed.examined, reasonNl: pressed.reasonNl, kindsFound: pressed.found?.kindsFound ?? 0, pressed: pressed.found?.pressed ?? 0 },
  };
}

/** One page of each page type, for the probes that are repeated in the narrow window. */
function onePagePerType<T extends StatePage>(model: ModelSweep, pages: T[]): T[] {
  const chosen: T[] = [];
  for (const type of model.model.pageTypes) {
    const page = pages.find((entry) => entry.item.url === type.representative) ?? pages.find((entry) => type.pages.includes(entry.item.url));
    if (page && !chosen.includes(page)) chosen.push(page);
  }
  return chosen;
}

/** A page of the sample a pointer probe goes over: in the default window or in the narrow one, with its place in that list. */
interface SamplePlace<T extends StatePage = StatePage> {
  data: T;
  narrow: boolean;
  index: number;
  of: number;
}

/** Every page of the sample in the default window, then one page of each page type in the narrow one. */
const samplePlaces = <T extends StatePage>(pages: T[], narrowPages: T[]): SamplePlace<T>[] => [...pages.map((data, index) => ({ data, narrow: false, index, of: pages.length })), ...narrowPages.map((data, index) => ({ data, narrow: true, index, of: narrowPages.length }))];

/**
 * A pointer probe on pages of the sample, as many at the same time as the budget allows, each in
 * a browser context of its own. A page chooses its controls at its turn, after the pages before it
 * (see `PageTurn`), so that a limit is used up in the order of the pages, as with one after the
 * other. Returns per page, in their order, what it found and whether it was gone over to the end.
 */
function overPages<P extends SamplePlace, R>(open: OpenContext, places: P[], probe: string, probeNl: string, rows: () => R, work: (place: P, source: PageSource, into: R, order: PageTurn, progress: (done: number, of: number) => void, spare: SparePage) => Promise<void>, eligible?: (place: P) => Promise<boolean>): Promise<{ rows: R; reached: boolean }[]> {
  const turns = new Turns(places.length);
  return perPage(places.length, async (at) => {
    const place = places[at]!;
    const { data, narrow, index, of } = place;
    const name = narrow ? `${probe} smal` : probe;
    const into = rows();
    try {
      say(name, index, of, data.label);
      const quiet = { since: Date.now() };
      // A page with many elements takes minutes: say how far it is.
      const progress = (done: number, total: number): void => {
        if (Date.now() - quiet.since <= STILL_RUNNING_MS) return;
        quiet.since = Date.now();
        process.stderr.write(`states ${name} ${index + 1}/${of} ${data.label} loopt nog (element ${done + 1} van ${total})\n`);
      };
      const group = lane();
      const companions: Lane[] = [];
      const spare: SparePage = (probe) => {
        const companion = laneOf(group);
        const allocated = budget.slots.tryRun(() => lanes.run(companion, () => inContext(open, narrow ? MOBILE : undefined, async (context) => {
          const { source, close } = pageSource(context, data);
          try { await probe(source); }
          finally { await close(); }
        })));
        if (allocated) companions.push(companion);
        return allocated;
      };
      const reached = await inContext(open, narrow ? MOBILE : undefined, (context) => {
        const { source, close } = pageSource(context, data);
        return inWindow(data, narrow ? `${probeNl} op een smal scherm` : probeNl, false, async () => {
          try {
            await work(place, source, into, { turn: () => turns.turn(at), chosen: () => turns.done(at) }, progress, spare);
            return true;
          } finally {
            await close();
          }
        });
      });
      for (const companion of companions) takeLane(group, companion);
      return { rows: into, reached };
    } finally {
      // A page that did not get to choose, because it did not load, lets the next one choose.
      turns.done(at);
    }
  }, eligible ? async (at) => {
    if (await eligible(places[at]!)) return undefined;
    turns.done(at);
    return { rows: rows(), reached: false };
  } : undefined);
}

/** The hover probe on every page of the sample in the default window, and on one page of each page type in the narrow one. */
async function probeHover(open: OpenContext, pages: StatePage[], narrowPages: StatePage[], run: HoverRun): Promise<string[]> {
  const places = samplePlaces(pages, narrowPages);
  const done = await overPages(open, places, "aanwijzen", "aanwijzen", HoverRun.rows, ({ data, narrow }, source, into, order, progress, spare) =>
    run.onPage({ label: data.label, narrow, shot: `${slugForUrl(data.item.url)}${narrow ? "-smal" : ""}` }, source, into, order, progress, spare),
  );
  for (const { rows } of done) run.keep(rows);
  return places.filter((place, at) => place.narrow && done[at]!.reached).map((place) => place.data.label);
}

/**
 * The press probe on every page of the sample that listens for a press, and on one page of each
 * page type in the narrow window. `ownOfBrowser` is what the test browser itself registers on an
 * empty page: a listener on the document that is the browser's own makes no control a candidate.
 */
async function probeDownEvents<T extends StatePage>(open: OpenContext, pages: T[], narrowPages: T[], ownOfBrowser: Record<string, Record<string, number>>, run: DownRun, read: (page: T) => PageData["facts"] | null | Promise<PageData["facts"] | null>): Promise<Pick<DownCoverage, "pagesWithOwnListener" | "pagesWithOnlyDelegatedListener" | "pagesWithoutListener" | "narrowPages">> {
  const evidence = new Map<T, Promise<{ listening: Set<string>; delegated: boolean } | null>>();
  for (const page of pages) evidence.set(page, Promise.resolve(read(page)).then((facts) => {
    if (!facts) return null;
    const ofSite = DOWN_EVENTS.flatMap((event) => Object.entries(facts.listeners[event] ?? {}).filter(([target, count]) => count > (ownOfBrowser[event]?.[target] ?? 0)).map(([target]) => target));
    const listening = new Set(ofSite.filter((target) => !DELEGATING.includes(target)));
    return { listening, delegated: ofSite.some((target) => DELEGATING.includes(target)) };
  }));
  const places = samplePlaces(pages, narrowPages);
  const listens = (found: Awaited<ReturnType<(typeof evidence)["get"]>>): boolean => Boolean(found && (found.listening.size > 0 || found.delegated));
  const done = await overPages(open, places, "indrukken", "indrukken en elders loslaten", DownRun.rows, async ({ data, narrow }, source, into, order, progress) => {
    const { listening, delegated } = (await evidence.get(data))!;
    await run.onPage({ label: data.label, narrow, shot: slugForUrl(data.item.url) }, source, listening, delegated, into, order, progress);
  }, async ({ data }) => listens(await evidence.get(data)));
  for (const { rows } of done) run.keep(rows);
  const found = await Promise.all(places.map(async (place, index) => ({ ...place, answer: await evidence.get(place.data), reached: done[index]!.reached })));
  const onPages = found.filter((place) => !place.narrow && place.answer);
  return {
    pagesWithOwnListener: onPages.filter(({ answer }) => answer!.listening.size > 0).map((place) => place.data.label),
    pagesWithOnlyDelegatedListener: onPages.filter(({ answer }) => answer!.listening.size === 0 && answer!.delegated).map((place) => place.data.label),
    pagesWithoutListener: onPages.filter(({ answer }) => !listens(answer)).length,
    narrowPages: found.filter(({ narrow, answer, reached }) => narrow && answer && (!listens(answer) || reached)).map((place) => place.data.label),
  };
}

/**
 * The pointer probes in every state of the model, each state once: a blocker in its first variant.
 * A state for which `kept` says yes is left alone: an earlier sweep probed it with the same recipe.
 */
export async function probePointerInStates(model: ModelSweep, hovering: HoverRun, pressing: DownRun, ownOfBrowser: Record<string, Record<string, number>>, kept: (opener: StateOpener) => boolean = () => false): Promise<{ hover: HoverInState[]; down: DownInState[] }> {
  const rows = { hover: [] as HoverInState[], down: [] as DownInState[] };
  const openers = model.openers().filter((entry) => entry.primary);
  for (const [index, opener] of openers.entries()) {
    if (kept(opener)) continue;
    const id = opener.base.id;
    const notExamined = (reasonNl: string): { hover: HoverInState; down: DownInState } => ({ hover: { state: id, viewport: null, examined: false, reasonNl, controls: 0, kinds: 0, pointedAt: 0 }, down: { state: id, viewport: null, examined: false, reasonNl, kindsFound: 0, pressed: 0 } });
    const open = opener.open;
    let row: { hover: HoverInState; down: DownInState };
    if (!open) row = notExamined(`de verkenner kon het niet openen: ${opener.notOpenedNl ?? ""}`);
    else {
      say("aanwijzen en indrukken in toestand", index, openers.length, id);
      const stop = new StepStop();
      row = await withinTime(id, "aanwijzen en indrukken in toestand", notExamined(`geen antwoord binnen ${STATE_PROBE_TIMEOUT_MS / 1000} seconden`), () => pointerInState({ ...opener, open }, hovering, pressing, ownOfBrowser, stop), STATE_PROBE_TIMEOUT_MS, stop);
    }
    rows.hover.push(row.hover);
    rows.down.push(row.down);
  }
  return rows;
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
export async function formsInState(opener: OpenableState, shared: FormsInStatesRun, claim: (form: FormErrorState) => boolean, during: FormsDuringStep, stop?: StepStop): Promise<{ row: FormsInStateRow; settings: SettingRow[] }> {
  const id = opener.base.id;
  const label = shared.labelOf(opener);
  const openedVia = `toestand ${id}`;
  const formed = await inState(
    opener,
    async (source, _narrow, writesHeldBack) => {
      for (let round = 0; ; round++) {
        if (stop?.stopped) return { complete: false };
        const page = await source(round > 0);
        if (!page) return { complete: false };
        // A form that a submission took away is not back after a reload of the address: openedVia makes the probe stop there. Only then is the state opened again, for the forms that are left.
        const tried = await probeForms(page, { label, url: page.url(), outDir: shared.outDir, openedVia, socketMessagesBlocked: writesHeldBack, claim, onDone: (form) => during.done.push(form), onSend: (form) => during.sent.push(form) });
        if (!tried.some((form) => form.attempts.some((attempt) => attempt.navigated))) return { complete: true };
      }
    },
    stop,
  );
  // A step that ran out changes nothing more.
  if (stop?.stopped) return { row: { state: id, viewport: formed.viewport, examined: false, reasonNl: "de stap liep af op zijn tijdslimiet", forms: new Set([...during.done, ...during.sent]).size, settings: 0 }, settings: [] };
  const capped = { hit: false };
  const changed = await inState(
    opener,
    async (source) => {
      const page = await source();
      if (!page) return { complete: false, rows: [] as SettingRow[] };
      // Without openedVia in the kind: a setting the pages already had is the same setting here.
      const rows = await probeSettings(page, { label, openedVia: null, seen: shared.seen, ...(shared.cap !== undefined ? { cap: shared.cap } : {}), ...(shared.known ? { known: shared.known } : {}), capped, writesHeld: true });
      return { complete: true, rows: rows.map((row) => ({ ...row, openedVia, state: id })) };
    },
    stop,
    { holdWrites: true },
  );
  const forms = new Set([...during.done, ...during.sent]);
  for (const form of forms) form.state = id;
  const examined = formed.examined && changed.examined && !capped.hit;
  const reasonNl = capped.hit ? `limiet van ${MAX_SETTINGS_IN_STATES} instellingen in de toestanden bereikt: niet elke instelling in deze toestand is gewijzigd` : (formed.reasonNl ?? changed.reasonNl ?? "de toestand is niet bereikt");
  return {
    row: { state: id, viewport: formed.viewport ?? changed.viewport, examined, reasonNl: examined ? null : reasonNl, forms: forms.size, settings: changed.found?.rows.length ?? 0, ...(changed.heldBack > 0 ? { writesHeldBack: changed.heldBack } : {}) },
    settings: changed.found?.rows ?? [],
  };
}

/**
 * The form and settings probes in every state of the model, each state once, after the pages: a
 * form the pages already tried is claimed and not tried again. What a step finished before it ran
 * out of time is kept, and what it claimed but did not finish is given back (#723). A state for
 * which `kept` says yes is left alone: an earlier sweep probed it with the same recipe.
 */
export async function probeFormsInStates(model: ModelSweep, shared: FormsInStatesRun, kept: (opener: StateOpener) => boolean = () => false): Promise<{ rows: FormsInStateRow[]; forms: FormErrorState[]; settings: SettingRow[] }> {
  const found = { rows: [] as FormsInStateRow[], forms: [] as FormErrorState[], settings: [] as SettingRow[] };
  // The states have a limit of their own, on top of what the pages changed: the limit of the pages does not leave them without.
  const run = { ...shared, cap: shared.cap ?? shared.seen.size + MAX_SETTINGS_IN_STATES };
  const openers = model.openers().filter((entry) => entry.primary);
  for (const [index, opener] of openers.entries()) {
    if (kept(opener)) continue;
    const id = opener.base.id;
    const notExamined = (reasonNl: string): FormsInStateRow => ({ state: id, viewport: null, examined: false, reasonNl, forms: 0, settings: 0 });
    const open = opener.open;
    if (!open) {
      found.rows.push(notExamined(`de verkenner kon het niet openen: ${opener.notOpenedNl ?? ""}`));
      continue;
    }
    say("formulieren en instellingen in toestand", index, openers.length, id);
    const inStep = shared.claims.probe();
    const during: FormsDuringStep = { done: [], sent: [] };
    const stop = new StepStop();
    const done = await withinTime(id, "formulieren en instellingen in toestand", null, () => formsInState({ ...opener, open }, run, inStep.claim, during, stop), STATE_PROBE_TIMEOUT_MS, stop);
    const forms = [...new Set([...during.done, ...during.sent])];
    inStep.settle(forms);
    for (const form of forms) form.state = id;
    found.forms.push(...forms);
    found.rows.push(done?.row ?? { ...notExamined(`geen antwoord binnen ${STATE_PROBE_TIMEOUT_MS / 1000} seconden`), forms: forms.length });
    found.settings.push(...(done?.settings ?? []));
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
export const arrowWalkedOnPages = (pages: Pick<PageData, "tabwalk">[]): Set<string> =>
  new Set(pages.flatMap((page) => [...page.tabwalk.stops.map((stop) => stop.path.join(" >>> ")), ...(page.tabwalk.arrowReach ?? []).flatMap((walk) => [walk.from, ...walk.reached.map((item) => item.where)])]));

/**
 * The arrow-key probe in one state of the model: every list, menu, tab set or group of radio buttons
 * in the state that no page had is walked with the arrow keys from a freshly opened state, and each
 * walk is repeated on a freshly opened state to see whether focus alone changes the context (WCAG
 * 3.2.1). A walk that changed the context before it reached anything is a row all the same. Nothing
 * that can change something leaves the window meanwhile. `walked` holds where a walk started before,
 * on the pages and in other states, and gets each start of this state once it was walked.
 */
export async function arrowFocusInState(opener: OpenableState, label: string, walked: Set<string>, stop?: StepStop): Promise<{ row: ArrowInStateRow; found: ArrowRow[] }> {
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
        if (stop?.stopped) return { complete: false, rows, walks, notWalked };
        // Each start from the state as it opens: a walk before may have moved focus, changed the page or left it.
        const page = at === 0 ? first : await source(true);
        if (!page) return { complete: false, rows, walks, notWalked };
        const from = start.path.join(" >>> ");
        const before = await contextState(page).catch(() => null);
        // A walk that took the page elsewhere cannot be read on: what it reached is then nothing, and the changed context says what happened.
        // A radio button that saves its choice sends when the arrow key selects it: held back, and said.
        const writes = watchWrites(page, true);
        const reached = (await arrowReach(page, [start]).catch(() => [])) as Parameters<typeof probeArrowFocus>[1][];
        await page.waitForLoadState("load", { timeout: 5000 }).catch(() => undefined);
        const sentNl = writes.stop();
        const after = await contextState(page).catch(() => `adres ${page.url()}`);
        walked.add(from);
        if (reached.length === 0) {
          if ((before !== null && after !== before) || sentNl) {
            walks++;
            rows.push({ page: label, state: id, fromTabStop: from, key: "ArrowDown, ArrowRight", steps: 0, contextChange: [before !== null && after !== before ? `met de pijltjestoetsen, voordat een ander element focus kreeg: ${after}` : null, sentNl].filter(Boolean).join("; ") });
          }
          continue;
        }
        for (const walk of reached) {
          walks++;
          const fresh = await source(true);
          if (!fresh) return { complete: false, rows, walks, notWalked };
          const watched = watchWrites(fresh, true);
          const result = await probeArrowFocus(fresh, walk, label).catch(() => null);
          const sent = watched.stop();
          if (result) rows.push({ ...result, state: id, contextChange: [result.contextChange, sent].filter(Boolean).join("; ") || null });
        }
      }
      return { complete: true, rows, walks, notWalked };
    },
    stop,
    { holdWrites: true },
  );
  const notWalked = done.found?.notWalked ?? 0;
  return { row: { state: id, viewport: done.viewport, examined: done.examined, reasonNl: done.reasonNl, walks: done.found?.walks ?? 0, ...(notWalked > 0 ? { notWalked } : {}) }, found: done.found?.rows ?? [] };
}

/** The arrow-key probe in every state of the model, each state once: menus are where arrow navigation lives. A state for which `kept` says yes is left alone. */
export async function probeArrowFocusInStates(model: ModelSweep, labelOf: (opener: StateOpener) => string, walked: Set<string>, kept: (opener: StateOpener) => boolean = () => false): Promise<{ rows: ArrowInStateRow[]; found: ArrowRow[] }> {
  const all = { rows: [] as ArrowInStateRow[], found: [] as ArrowRow[] };
  const openers = model.openers().filter((entry) => entry.primary);
  for (const [index, opener] of openers.entries()) {
    if (kept(opener)) continue;
    const id = opener.base.id;
    const notExamined = (reasonNl: string): ArrowInStateRow => ({ state: id, viewport: null, examined: false, reasonNl, walks: 0 });
    const open = opener.open;
    if (!open) {
      all.rows.push(notExamined(`de verkenner kon het niet openen: ${opener.notOpenedNl ?? ""}`));
      continue;
    }
    say("pijltoetsen in toestand", index, openers.length, id);
    const stop = new StepStop();
    const done = await withinTime(id, "pijltoetsen in toestand", { row: notExamined(`geen antwoord binnen ${STEP_TIMEOUT_MS / 1000} seconden`), found: [] as ArrowRow[] }, () => arrowFocusInState({ ...opener, open }, labelOf(opener), walked, stop), STEP_TIMEOUT_MS, stop);
    all.rows.push(done.row);
    all.found.push(...done.found);
  }
  return all;
}

/**
 * When what was found on the pages is taken over: the form, settings and arrow-key probes in the
 * states that an earlier sweep did not probe with the same recipe, also all of them when that sweep
 * was from before these probes. Every form the earlier sweep tried is claimed first, so nothing it
 * sent is sent again; its rows stay. What the earlier sweep found in a state that is probed again is
 * replaced, apart from the forms.
 */
export async function formsAndArrowsInStatesAgain(sweep: ModelSweep, run: RunData & { states: States }, runDir: string, stands: (opener: StateOpener, rows: { state: string; examined: boolean }[] | undefined) => boolean): Promise<void> {
  const states = run.states;
  const claims = new FormClaims();
  // Also a form of a run from before the address of a form was kept: no form with its fields is sent again.
  for (const form of states.formErrors) claims.takeEarlier(form);
  const formsKept = (opener: StateOpener): boolean => stands(opener, states.formsInStates);
  // A setting of a page or of a state that stands is not changed again: the kinds of the earlier sweep are not known here, its rows are, and they take nothing from the limit.
  const standing = new Set(sweep.openers().filter(formsKept).map((opener) => opener.base.id));
  const knownControls = new Set((states.settings ?? []).filter((row) => row.state === undefined || standing.has(row.state)).map((row) => row.control));
  const formed = await probeFormsInStates(sweep, { outDir: runDir, claims, seen: new Set(), known: knownControls, labelOf: startLabel(run.pages) }, formsKept);
  const formsRedone = new Set(formed.rows.map((row) => row.state));
  const settingsBefore = (states.settings ?? []).filter((row) => row.state === undefined || !formsRedone.has(row.state));
  states.formErrors = [...states.formErrors, ...formed.forms];
  states.examined.forms = states.formErrors.length;
  states.settings = [...settingsBefore, ...formed.settings.filter((row) => !knownControls.has(row.control))];
  states.formsInStates = [...(states.formsInStates ?? []).filter((row) => !formsRedone.has(row.state)), ...formed.rows];
  const arrowsKept = (opener: StateOpener): boolean => stands(opener, states.arrowFocusInStates);
  const keptArrows = (states.arrowFocus ?? []).filter((row) => row.state === undefined || sweep.openers().some((opener) => opener.base.id === row.state && arrowsKept(opener)));
  const walked = arrowWalkedOnPages(run.pages);
  for (const row of keptArrows) walked.add(row.fromTabStop);
  const arrowed = await probeArrowFocusInStates(sweep, startLabel(run.pages), walked, arrowsKept);
  const arrowsRedone = new Set(arrowed.rows.map((row) => row.state));
  states.arrowFocus = [...keptArrows, ...arrowed.found];
  states.arrowFocusInStates = [...(states.arrowFocusInStates ?? []).filter((row) => !arrowsRedone.has(row.state)), ...arrowed.rows];
}

/** The label of the page of the sample a state starts from; the id of the state when it starts elsewhere. */
const startLabel = (pages: StatePage[]) => (opener: StateOpener): string => pages.find((page) => page.item.url === opener.startUrl)?.label ?? opener.startUrl ?? opener.base.id;

/** Repeat every arrow-key walk from the keyboard probe and watch whether focus alone changes the context. */
async function arrowFocus<T extends StatePage>(open: OpenContext, pages: T[], read: (page: T) => PageData["tabwalk"] | null | Promise<PageData["tabwalk"] | null>): Promise<NonNullable<States["arrowFocus"]>> {
  const evidence = pages.map((page) => Promise.resolve(read(page)).then((walk) => walk?.arrowReach ?? []));
  const perPageFound = await perPage(pages.length, async (index) => {
    const data = pages[index]!;
    const walks = await evidence[index]!;
    const results: NonNullable<States["arrowFocus"]> = [];
    if (walks.length === 0) return results;
    say("pijltoetsen", index, pages.length, data.label);
    await inContext(open, undefined, async (context) => {
      for (const walk of walks) {
        await inWindow(data, "pijltoetsen", undefined, async () => {
          const page = await freshPage(context, data);
          try {
            const result = await probeArrowFocus(page, walk, data.label);
            if (result) results.push(result);
          } finally {
            await page.close();
          }
        });
      }
    });
    return results;
  }, async (index) => (await evidence[index]!).length === 0 ? [] : undefined);
  return perPageFound.flat();
}

async function listenersOnEmptyPage(context: BrowserContext): Promise<Record<string, Record<string, number>>> {
  lane().guard.active = false;
  const page = await context.newPage();
  try {
    return await browserListeners(page);
  } finally {
    await page.close();
  }
}

/**
 * What makes a form the same form on another page: where it sends to and the names of its fields. Two
 * forms that send to different addresses are never one form. A field without a name counts by its type
 * and place, so that two forms whose fields have no name are not taken for one.
 */
export const formKey = (form: Pick<FormErrorState, "fields" | "action">): string =>
  [form.action ?? "", ...form.fields.map((field, index) => field.name ?? `${index}:${field.type ?? field.role ?? "?"}`)].join("|");

/**
 * The forms the form probe of a run has taken on. A form with the same key is tried once, on the
 * first page that has it: with permission to send, every other try would send the site the same
 * submission again and spend the budget for sending on it. A form is claimed before its first
 * attempt, so also pages that run at the same time never submit it twice.
 */
export class FormClaims {
  private readonly claimed = new Set<string>();
  /** The fields of forms an older run tried without knowing where they send: a form with the same fields is taken, wherever it sends. */
  private readonly byFieldsOnly = new Set<string>();

  /**
   * Take on a form an earlier run tried. A run from before the address of a form was kept (#635)
   * has forms without `action`: its key has no address, where a form tried now has one. So that such
   * a form is not sent again, every form with the same fields counts as taken.
   */
  takeEarlier(form: FormErrorState): void {
    this.claimed.add(formKey(form));
    if (form.action === undefined) this.byFieldsOnly.add(formKey({ fields: form.fields, action: null }));
  }

  /**
   * A claimer for one probe on one page. What that probe claimed but did not finish, because it
   * ran out of time or failed, is given back when it is settled: another page may then try it. A
   * form the probe did finish stays taken, also when the step was cut off afterwards (#723).
   * A settled probe claims nothing more.
   */
  probe(): { claim: (form: FormErrorState) => boolean; settle: (delivered: FormErrorState[]) => void } {
    const taken = new Set<string>();
    let open = true;
    return {
      claim: (form) => {
        const key = formKey(form);
        if (!open || this.claimed.has(key) || this.byFieldsOnly.has(formKey({ fields: form.fields, action: null }))) return false;
        this.claimed.add(key);
        taken.add(key);
        return true;
      },
      settle: (delivered) => {
        open = false;
        const kept = new Set(delivered.map(formKey));
        for (const key of taken) if (!kept.has(key)) this.claimed.delete(key);
      },
    };
  }
}

interface StatesStamp {
  /** Hash over every page of the sample as `collect` measured it: the probe goes over all pages and keeps what it saw first, so one changed page makes the whole of it stale. */
  pages: string | null;
  /** Per state of the model the key its keys were pressed against. */
  states: Record<string, string>;
  /** The origins the run may send to: the form probe submits there for real, and holds back everywhere else. Absent in an older stamp: see `statesStampStands`. */
  writes?: string[];
}

/** The origins a run may send to, sorted, as the stamp of `states` keeps them. */
export const stampWrites = (permission: WritePermission | null): string[] => (permission ? [...new Set(writeOriginsOf(permission))].sort() : []);

/** Whether an earlier form probe really sent: only a probe that may send tries a form with valid test values. */
export const formsSent = (before: Pick<States, "formErrors"> | undefined): boolean => (before?.formErrors ?? []).some((form) => form.attempts.some((attempt) => attempt.input === "geldige testwaarden"));

/**
 * Whether what an earlier `states` found on the pages stands: no page changed, and the run may send to the same origins as then.
 * A stamp from before the origins were kept counts as made with the permission of now when its form probe really sent, and as made without permission when it did not.
 */
/**
 * Whether a blocker came up during the earlier probe and stayed: what the probes found on that page is no
 * measurement of it, so the earlier result is not taken over. A refusal for the rest of the run is not a blocker.
 */
export const blockerStoodInTheWay = (before: Pick<States, "blockers"> | undefined): boolean => (before?.blockers?.notClosed ?? []).some((entry) => !REFUSED_FOR_RUN.test(entry.reasonNl ?? ""));

export const statesStampStands = (stamp: StatesStamp | null, pagesNow: string | null, writesNow: string[], sentBefore: boolean): stamp is StatesStamp =>
  stamp !== null && pagesNow !== null && stamp.pages === pagesNow && (stamp.writes === undefined ? sentBefore === writesNow.length > 0 : canonicalJson(stamp.writes) === canonicalJson(writesNow));

/**
 * Everything that only shows after interaction: dialogs, form errors, key shortcuts and hover content.
 * When no page changed since the last time and the blockers are the same, what was found on
 * the pages is kept and only the keys in the states whose recipe changed are pressed again;
 * with `fresh` everything is done again. `limits` sets other limits for the hover and press probes
 * than 400 and 600, for a test that has to reach them on a small site.
 */
interface StatesOptions {
  fresh?: boolean | undefined;
  atOnce?: number;
  limits?: { hover?: number; down?: number };
  pipeline?: StatePipeline;
}

export async function states(runDir: string, options: StatesOptions = {}): Promise<States> {
  return recordTimeline(runDir, "states", () => statesRecorded(runDir, options));
}

async function statesRecorded(runDir: string, options: StatesOptions): Promise<States> {
  const startedAt = stepStart();
  const run = options.pipeline ? null : await loadRun(runDir);
  const sample = run?.sample ?? await readJson<Sample>(join(runDir, "sample.json"));
  const labels = pageLabels(sample.items.length);
  const pages: StatePage[] = run?.pages ?? sample.items.map((item, index) => ({ item, label: labels[index]! }));
  const measuredBySlug = new Map(run?.pages.map((page) => [page.item.slug, page]));
  const readFacts = ({ item }: StatePage) => options.pipeline ? options.pipeline.facts(item) : measuredBySlug.get(item.slug)?.facts ?? null;
  const readArrows = ({ item }: StatePage) => options.pipeline ? options.pipeline.arrows(item) : measuredBySlug.get(item.slug)?.tabwalk ?? null;
  const settings = sweepAtOnce(runDir, options.atOnce ?? 1);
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
  const logsOut = (page: string, trigger: Described): boolean => {
    if (!loggedIn || !isLogout({ text: trigger.text || String(trigger.ariaLabel ?? "") })) return false;
    lane().skipped.push({ page, step: `knop "${trigger.text.slice(0, 30)}": logt uit, niet bediend` });
    return true;
  };
  mainLane.sweep = sweep;
  const blockers = sweep.blockersKey;
  const currentStamp = async (): Promise<string | null> => {
    const measured = await measuredPages(runDir, sample.items);
    return sample.items.every((item) => [pageKey(blockers, item), pageKey(blockers, item, true)].includes(measured[item.slug]?.key ?? "")) ? sha256(canonicalJson(sample.items.map((item) => [item.slug, measured[item.slug]]))) : null;
  };
  const pagesNow = run ? await currentStamp() : null;
  const stateKeys = Object.fromEntries(sweep.openers().filter((opener) => opener.primary).map((opener) => [opener.base.id, opener.key]));
  const stamp = options.fresh ? null : await readStamp<StatesStamp>(join(runDir, STATES_STAMP));
  // A states.json from before the non-text contrast under the pointer was measured is not taken over: its pages would count as measured with nothing found.
  const writesNow = stampWrites(writesForRun(runDir));
  if (run?.states && run.states.hoverNonText !== undefined && !blockerStoodInTheWay(run.states) && statesStampStands(stamp, pagesNow, writesNow, formsSent(run.states))) {
    try {
      const before = run.states.singleKeys.states ?? [];
      let pressedAgain = 0;
      run.states.singleKeys.states = await probeSingleKeysInStates(sweep, (opener) => {
        const row = before.find((entry) => entry.state === opener.base.id);
        if (row && (row.examined || !opener.open) && stamp.states[opener.base.id] === opener.key) return row;
        pressedAgain++;
        return null;
      });
      // The pointer probes in the states whose recipe changed: what an earlier sweep found in the other states stands.
      const hoverBefore = run.states.hoverCoverage?.states;
      const downBefore = run.states.downEventCoverage?.states;
      if (hoverBefore && downBefore) {
        const hovering = new HoverRun(runDir, options.limits?.hover);
        const pressing = new DownRun(options.limits?.down);
        const again = await probePointerInStates(sweep, hovering, pressing, run.states.browserListeners ?? {}, (opener) => stamp.states[opener.base.id] === opener.key && hoverBefore.some((row) => row.state === opener.base.id && (row.examined || !opener.open)));
        const stands = (row: { state?: string }): boolean => row.state === undefined || (row.state in stateKeys && !again.hover.some((entry) => entry.state === row.state));
        run.states.hover = [...run.states.hover.filter(stands), ...hovering.hover];
        run.states.hoverContrast = [...(run.states.hoverContrast ?? []).filter(stands), ...hovering.contrast];
        run.states.hoverNonText = [...(run.states.hoverNonText ?? []).filter(stands), ...hovering.nonText];
        run.states.downEvents = [...(run.states.downEvents ?? []).filter(stands), ...pressing.results];
        run.states.hoverCoverage = { ...run.states.hoverCoverage!, iconOnly: [...(run.states.hoverCoverage!.iconOnly ?? []).filter(stands), ...hovering.iconOnly], states: [...hoverBefore.filter(stands), ...again.hover] };
        run.states.downEventCoverage = { ...run.states.downEventCoverage!, states: [...downBefore.filter(stands), ...again.down] };
      }
      await formsAndArrowsInStatesAgain(sweep, { ...run, states: run.states }, runDir, (opener, rows) => stamp.states[opener.base.id] === opener.key && (rows ?? []).some((row) => row.state === opener.base.id && (row.examined || !opener.open)));
      process.stderr.write(`states: geen pagina is veranderd; overgenomen wat op de pagina's is gevonden, en in ${pressedAgain} toestanden de toetsen opnieuw ingedrukt\n`);
      await writeEvidence(runDir, RUN_FILES, "states", run.states);
      await writeJson(join(runDir, STATES_STAMP), { pages: pagesNow, states: stateKeys, writes: writesNow } satisfies StatesStamp);
      await writeManifest(runDir, { command: "states", startedAt, ...run.states.examined, reused: true, statesProbedAgain: pressedAgain }, browser.version());
      return run.states;
    } finally {
      await browser.close();
    }
  }
  /** A browser context of the group that runs now: with its guard, and seeded and watched by its copy of the sweep. */
  const contextOfLane = async (viewport?: { width: number; height: number }): Promise<BrowserContext> => {
    const { guard, sweep: own } = lane();
    const context = await newContext(browser, viewport ? { viewport } : {}, guard);
    await context.addInitScript({ path: INPAGE_PATH });
    await own?.install(context);
    return context;
  };
  // confirmationProbe: the form probe records the step before sending (WCAG 3.3.4); the dossier tells such a run from an older one by it.
  const result: States = { dialogs: [], formErrors: [], confirmationProbe: 1, singleKeys: { pagesExamined: 0, keysPressed: KEYS, reactions: [] }, hover: [], examined: { triggers: 0, forms: 0, hoverTargets: 0 } };
  try {
    seenSettings.clear();
    textWatches.clear();
    revealedEngines.left = REVEALED_ENGINE_RUNS;
    revealedEngines.perPage.clear();
    // The forms, the buttons and the settings. Each distinct trigger is activated once, on the first page that has it.
    const triggersAndForms = async (): Promise<{ dialogs: States["dialogs"]; formErrors: States["formErrors"]; settings: NonNullable<States["settings"]>; triggers: number; inStates: FormsInStateRow[] }> => {
      const allSettings: NonNullable<States["settings"]> = [];
      const dialogs: States["dialogs"] = [];
      const formErrors: States["formErrors"] = [];
      const seenTriggers = new Set<string>();
      let settingsReloadsSkipped = 0;
      const formClaims = new FormClaims();
      const context = await contextOfLane();
      try {
        for (const [index, data] of pages.entries()) {
          say("formulieren en knoppen", index, pages.length, `${data.label} ${data.item.url}`);
          const inPage = formClaims.probe();
          const formsStop = new StepStop();
          const settingsStop = new StepStop();
          // A form the probe finished before the step ran out stays taken, and so does a form it really sent: only the rest goes back (#723).
          const formsDuringPage: FormsDuringStep = { done: [], sent: [] };
          const { triggers } = await withinTime(data.label, "formulieren", { triggers: [] as Described[], inPageForms: [] as FormErrorState[] }, async () => {
            const page = await freshPage(context, data);
            formsStop.watch(page);
            const found = await call<Described[]>(page, "triggers");
            const forms = await probeForms(page, { label: data.label, url: data.item.url, outDir: runDir, openedVia: null, socketMessagesBlocked: refusedInLane, restore: restore(context, data), claim: inPage.claim, onDone: (form) => formsDuringPage.done.push(form), onSend: (form) => formsDuringPage.sent.push(form) });
            await page.close();
            return { triggers: found, inPageForms: forms };
          }, STEP_TIMEOUT_MS, formsStop);
          allSettings.push(
            ...(await withinTime(data.label, "instellingen", [] as NonNullable<States["settings"]>, async () => {
              const settingsPage = await freshPage(context, data);
              settingsStop.watch(settingsPage);
              const changed = await probeSettings(settingsPage, { label: data.label, openedVia: null, seen: seenSettings });
              await settingsPage.close();
              return changed;
            }, STEP_TIMEOUT_MS, settingsStop)),
          );
          inPage.settle([...formsDuringPage.done, ...formsDuringPage.sent]);
          // What the step measured before it ran out is evidence all the same, also a form it did not finish after the send.
          formErrors.push(...new Set([...formsDuringPage.done, ...formsDuringPage.sent]));
          for (const trigger of triggers) {
            const key = `${trigger.tag}|${trigger.text.slice(0, 40)}|${trigger.ariaLabel}|${trigger.region}`;
            if (seenTriggers.has(key)) continue;
            seenTriggers.add(key);
            if (logsOut(data.label, trigger)) continue;
            const inDialog = formClaims.probe();
            const stop = new StepStop();
            // What the probe finished before the step ran out stays taken, and so does what it really sent; only the rest goes back (#723).
            const formsDuring: FormsDuringStep = { done: [], sent: [] };
            const probed = await withinTime(data.label, `knop "${trigger.text.slice(0, 30)}"`, null, () => triggerOnFreshPage(context, data, trigger, runDir, DESKTOP, inDialog.claim, stop, formsDuring), STEP_TIMEOUT_MS, stop);
            inDialog.settle([...formsDuring.done, ...formsDuring.sent]);
            // A form in a dialog of a step that ran out is kept: it was measured, and its window is closed. A send counts all the same.
            formErrors.push(...new Set([...formsDuring.done, ...formsDuring.sent]));
            if (!probed) continue;
            dialogs.push(probed.dialog);
            allSettings.push(...probed.settings);
            process.stderr.write(`states ${data.label} "${probed.dialog.trigger}" -> ${probed.dialog.kind ?? "geen reactie"}\n`);
          }
        }
      } finally {
        await context.close().catch(() => undefined);
      }
      // Some controls only exist on a narrow screen, such as a menu button. Activate those there.
      const mobile = await contextOfLane(MOBILE);
      try {
        for (const [index, data] of pages.entries()) {
          say("knoppen smal", index, pages.length, data.label);
          const triggers = await inWindow(data, "knoppen op een smal scherm", [] as Described[], async () => {
            const page = await freshPage(mobile, data);
            const found = await call<Described[]>(page, "triggers");
            await page.close();
            return found;
          });
          for (const trigger of triggers) {
            const key = `${trigger.tag}|${trigger.text.slice(0, 40)}|${trigger.ariaLabel}|${trigger.region}`;
            if (seenTriggers.has(key)) continue;
            seenTriggers.add(key);
            if (logsOut(data.label, trigger)) continue;
            // A form in a dialog that only opens here is kept as the wide screen keeps it; one the wide screen already tried is claimed and not sent again.
            const inDialog = formClaims.probe();
            const stop = new StepStop();
            const formsDuring: FormsDuringStep = { done: [], sent: [] };
            const probed = await withinTime(data.label, `knop "${trigger.text.slice(0, 30)}" (smal)`, null, () => triggerOnFreshPage(mobile, data, trigger, runDir, `${MOBILE.width}x${MOBILE.height}`, inDialog.claim, stop, formsDuring), STEP_TIMEOUT_MS, stop);
            inDialog.settle([...formsDuring.done, ...formsDuring.sent]);
            formErrors.push(...[...new Set([...formsDuring.done, ...formsDuring.sent])].map((form) => ({ ...form, viewport: "smal" as const })));
            if (!probed) continue;
            dialogs.push(probed.dialog);
            allSettings.push(...probed.settings.map((setting) => ({ ...setting, viewport: "smal" as const })));
            process.stderr.write(`states ${data.label} smal "${probed.dialog.trigger}" -> ${probed.dialog.kind ?? "geen reactie"}\n`);
          }
        }
      } finally {
        await mobile.close().catch(() => undefined);
      }
      // The forms and settings in the states of the model, after the pages: a form the pages tried is claimed and left alone (#832).
      const inStates = await probeFormsInStates(lane().sweep!, { outDir: runDir, claims: formClaims, seen: seenSettings, labelOf: startLabel(pages) });
      formErrors.push(...inStates.forms);
      allSettings.push(...inStates.settings);
      return { dialogs, formErrors, settings: allSettings, triggers: seenTriggers.size, inStates: inStates.rows };
    };
    const keysOnPages = (): Promise<States["singleKeys"]> => probeSingleKeys(contextOfLane, pages);
    const keysInStates = (): Promise<StateKeys[]> => budget.slots.run(() => probeSingleKeysInStates(lane().sweep!));
    // The pointer probes: every page in the default window, one page of each page type in the narrow one, and every state of the model.
    const pointer = async () => {
      // What the test browser itself listens for on an empty page: to be subtracted from every page's count.
      const browserListeners = await budget.slots.run(() => inContext(contextOfLane, undefined, listenersOnEmptyPage));
      const narrowPages = onePagePerType(sweep, pages);
      const hovering = new HoverRun(runDir, options.limits?.hover);
      const pressing = new DownRun(options.limits?.down);
      const [hoveredNarrow, pressedOn] = await besideEachOther(
        () => probeHover(contextOfLane, pages, narrowPages, hovering),
        () => probeDownEvents(contextOfLane, pages, narrowPages, browserListeners, pressing, readFacts),
      );
      // The counts are those of the pages; what a state added is in its own row.
      const pagesHover = hovering.coverage();
      const pagesDown = { kindsFound: pressing.seen.size + pressing.left.size, examined: pressing.results.length };
      const inStates = await budget.slots.run(() => probePointerInStates(lane().sweep!, hovering, pressing, browserListeners));
      return { browserListeners, hovering, pressing, hoveredNarrow, pressedOn, pagesHover, pagesDown, inStates };
    };
    // The arrow-key walks of the pages, then those in the states of the model that start where no page had a list (#832).
    const arrows = async (): Promise<{ onPages: NonNullable<States["arrowFocus"]>; inStates: Awaited<ReturnType<typeof probeArrowFocusInStates>> }> => {
      const onPages = await arrowFocus(contextOfLane, pages, readArrows);
      const measuredWalks = await Promise.all(pages.map(readArrows));
      const walked = arrowWalkedOnPages(measuredWalks.flatMap((tabwalk) => tabwalk ? [{ tabwalk }] : []));
      const inStates = await budget.slots.run(() => probeArrowFocusInStates(lane().sweep!, startLabel(pages), walked));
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
    // What a probe did not reach because the session ran out is not written down as not there.
    await confirmLogin(browser);
    result.blockers = { closedOnPage: sweep.dismissals.filter((entry) => entry.dismissed).length, notClosed: sweep.dismissals.filter((entry) => !entry.dismissed).map((entry) => ({ url: entry.url, blocker: entry.blocker, reasonNl: entry.reasonNl, where: entry.where })) };
    await options.pipeline?.collected;
    const pagesAfter = options.pipeline ? await currentStamp() : pagesNow;
    await writeEvidence(runDir, RUN_FILES, "states", result);
    await writeJson(join(runDir, STATES_STAMP), { pages: pagesAfter, states: stateKeys, writes: writesNow } satisfies StatesStamp);
    await writeManifest(runDir, { command: "states", startedAt, ...result.examined, ...(atOnce > 1 ? { atOnce } : {}), laneSeconds: tracked.finish() }, browser.version());
  } finally {
    progress = null;
    await browser.close();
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
