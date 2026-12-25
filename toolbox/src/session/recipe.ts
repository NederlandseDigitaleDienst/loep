import { existsSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser, BrowserContext, Frame, Page } from "playwright";
import { call } from "../browser/call.ts";
import { canonicalJson, readJson } from "../lib/canonical.ts";
import { frameAddress, POSTCONDITION_NOT_HELD_NL, type Postcondition } from "../lib/sitemodel.ts";
import { blockerSteps, recipeNames, runSteps, STEP_APPEAR_MS, type LastStepSpeech, type Recipe } from "./daemon.ts";
import { currentTimelineKind, openTimelineFrame, type TimelineFrame } from "../lib/timeline.ts";
import { Images, type StartState, type Step } from "./observations.ts";
import { DEFAULT_DAEMON_LIMITS, Politeness, scopeForRun, type DaemonLimits } from "./safety.ts";
import { openSurface, SESSION_INPAGE_PATH, topSurface, type Env, type Surface } from "./surface.ts";
import { runPace } from "../lib/pace.ts";
import { Blockade, runBlockade } from "./blockade.ts";
import { effectAfter, effectBefore, ownStepsFrom, type Effect, type Noted } from "./effect.ts";

/**
 * Recipes outside a session: the same steps an agent saved, replayed by a script. The
 * sweep uses this to close what covers a page and to open a component before measuring;
 * `check-site` uses it to find out whether a recipe does what the site model says.
 */

/** A window covered for less than this share counts as not covered. */
export const NOT_COVERING_SHARE = 0.05;
/** More steps than this is not a way to open one thing, but a walk through the site. */
export const MAX_RECIPE_STEPS = 15;

export async function loadRecipes(runDir: string): Promise<Record<string, Recipe>> {
  const dir = join(runDir, "recipes");
  const recipes: Record<string, Recipe> = {};
  if (!existsSync(dir)) return recipes;
  for (const file of (await readdir(dir)).filter((name) => name.endsWith(".json")).sort()) recipes[file.slice(0, -5)] = await readJson<Recipe>(join(dir, file));
  for (const [name, recipe] of Object.entries(recipes)) recipeNames.set(recipe.steps, name);
  await markBlockerSteps(runDir, recipes);
  return recipes;
}

const sameStep = (first: Step, second: Step): boolean => first.command === second.command && canonicalJson(first.args) === canonicalJson(second.args) && canonicalJson(first.target) === canonicalJson(second.target);

/** Note for each recipe how many of its first steps are the recipe of a blocker in site.json (`blockerSteps`). The recipes themselves stay as they are. */
async function markBlockerSteps(runDir: string, recipes: Record<string, Recipe>): Promise<void> {
  const path = join(runDir, "site.json");
  if (!existsSync(path)) return;
  const model = await readJson<{ blockers?: { recipe?: string | null }[] }>(path).catch(() => null); // empty: `loadSiteModel` and check-site refuse this model; without it no step counts as closing a blocker
  const names = new Set((model?.blockers ?? []).map((blocker) => blocker.recipe).filter((name): name is string => typeof name === "string"));
  const closers = [...names].map((name) => recipes[name]?.steps.slice(0, Math.max(0, recipes[name]!.steps.findIndex((step) => step.command === "goto")) || recipes[name]!.steps.length) ?? []).filter((steps) => steps.length > 0);
  for (const [name, recipe] of Object.entries(recipes)) {
    if (names.has(name)) continue;
    const length = Math.max(0, ...closers.map((steps) => (steps.length < recipe.steps.length && steps.every((step, index) => sameStep(step, recipe.steps[index]!)) ? steps.length : 0)));
    if (length > 0) blockerSteps.set(recipe.steps, length);
  }
}

/**
 * Everything a replay shares with a session: the scope of the run, the spacing between navigations, and
 * the blockade of the run. A page that is already open waits out a short pause after a 429 like the
 * pages of the sweep do, instead of asking the site again while it asked for quiet (#715).
 */
export async function replayEnv(browser: Browser, runDir: string, limits: Partial<DaemonLimits> = {}): Promise<Env> {
  const all = { ...DEFAULT_DAEMON_LIMITS, ...runPace(runDir), ...limits };
  const politeness = new Politeness(all.navigationDelayMs);
  // A 429 during check-site makes its replays go slower too, for the rest of the run (#749).
  runBlockade()?.blockade.watchPace(politeness);
  return { browser, runDir, scope: await scopeForRun(runDir, {}), limits: all, politeness, blockade: new Blockade(runDir), waitOutPause: true };
}

/** A browser context of the sweep needs the session's part of the in-page library before a recipe can run in it. */
export async function installReplay(context: BrowserContext): Promise<void> {
  await context.addInitScript({ path: SESSION_INPAGE_PATH });
}

/** Treat a page the sweep loaded as the page of a session, so recorded steps can run on it. */
export function adoptPage(context: BrowserContext, page: Page, scheme: StartState["scheme"] = "light"): Surface {
  const viewport = page.viewportSize() ?? { width: 1280, height: 800 };
  const surface = topSurface({ context, page, guard: { blocked: [], outsideScopeLoaded: {} }, start: { url: page.url(), width: viewport.width, height: viewport.height, scheme }, steps: [], refBase: 0, refs: new Map(), popups: [], alerts: [], navigations: 0, framesNavigated: new Set() });
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) surface.navigations++;
    else surface.framesNavigated.add(frame);
  });
  return surface;
}

export interface Held {
  holds: boolean;
  /** Set when the page could not be asked: `holds` is then false because nobody looked. */
  unchecked?: true;
  /** What was found, in Dutch: it is shown to the explorer when a recipe is refused. */
  detail: string;
}

/** How long a postcondition may take to come true after the last step: a class that is set with a delay, a list that is filtered after typing. */
export const POSTCONDITION_WAIT_MS = 2500;

/**
 * Whether a postcondition of the site model holds on the page. With `waitMs` the page gets
 * that long to get there; without it the page is judged as it is now.
 */
export async function holds(page: Page, post: Postcondition, waitMs = 0): Promise<Held> {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const held = await holdsNow(page, post);
    if (held.holds || Date.now() >= deadline) return held;
    await page.waitForTimeout(250);
  }
}

/** The embedded frame on a page that shows the document at an address of the site model. */
export function frameAt(page: Page, address: string): Frame | undefined {
  return page.frames().find((frame) => {
    try {
      return frame !== page.mainFrame() && frameAddress(frame.url()) === address;
    } catch {
      return false;
    }
  });
}

async function holdsNow(page: Page, post: Postcondition): Promise<Held> {
  // A condition about an embedded frame is checked in the document of that frame.
  const where = post.frame ? frameAt(page, post.frame) : page;
  if (!where) return { holds: false, detail: `het venster ${post.frame} staat niet op de pagina` };
  try {
    return await where.evaluate(
      ([condition, share]) => {
        const loep = (window as unknown as { __loep: { deepQueryAll: (selector: string) => HTMLElement[]; isVisible: (element: Element) => boolean; textChunks: () => string[] } }).__loep;
        const squash = (text: string): string => text.replace(/\s+/g, " ").trim().toLowerCase();
        const matches = condition.selector ? loep.deepQueryAll(condition.selector) : [];
        const visible = matches.filter((element) => loep.isVisible(element));
        const count = `${matches.length} element(en) voor "${condition.selector}", waarvan ${visible.length} zichtbaar`;
        switch (condition.kind) {
          case "gone":
            return { holds: visible.length === 0, detail: count };
          case "visible":
            return { holds: visible.length > 0, detail: count };
          case "not-covering": {
            const area = innerWidth * innerHeight;
            let largest = 0;
            for (const element of visible) {
              const rect = element.getBoundingClientRect();
              const width = Math.max(0, Math.min(innerWidth, rect.right) - Math.max(0, rect.left));
              const height = Math.max(0, Math.min(innerHeight, rect.bottom) - Math.max(0, rect.top));
              largest = Math.max(largest, (width * height) / area);
            }
            return { holds: largest < share, detail: `${count}; het grootste bedekt ${Math.round(largest * 100)}% van het venster` };
          }
          case "expanded": {
            const open = matches.filter((element) => element.getAttribute("aria-expanded") === "true" || (element.localName === "details" && (element as HTMLDetailsElement).open));
            return { holds: open.length > 0, detail: `${count}; ${open.length} met aria-expanded="true" of een open details` };
          }
          case "dialog-open": {
            const dialogs = loep.deepQueryAll("dialog,[role=dialog],[role=alertdialog],[popover]").filter((element) => loep.isVisible(element));
            const wanted = condition.selector ? dialogs.filter((element) => element.matches(condition.selector!)) : dialogs;
            return { holds: wanted.length > 0, detail: `${dialogs.length} zichtbare dialoog/dialogen${condition.selector ? `, waarvan ${wanted.length} voor "${condition.selector}"` : ""}` };
          }
          case "text-visible": {
            const found = squash(loep.textChunks().join(" ")).includes(squash(condition.text ?? ""));
            return { holds: found, detail: `de tekst "${condition.text}" is ${found ? "" : "niet "}zichtbaar` };
          }
          case "value": {
            const values = matches.map((element) => String((element as HTMLInputElement).value ?? ""));
            const wanted = condition.text;
            const found = values.some((value) => (wanted === undefined ? value !== "" : value === wanted));
            return { holds: found, detail: `${count}; waarde ${values.length > 0 ? `"${values[0]!.slice(0, 40)}"` : "(geen veld)"}${wanted === undefined ? "" : `, verwacht "${wanted}"`}` };
          }
          case "url-contains":
            return { holds: location.href.includes(condition.text ?? ""), detail: `het adres is ${location.href}` };
          default:
            return { holds: false, detail: `onbekende soort "${String(condition.kind)}"` };
        }
      },
      [post, NOT_COVERING_SHARE] as const,
    );
  } catch (error) {
    const message = (error as Error).message.split("\n")[0]!;
    return /selector/i.test(message) ? { holds: false, detail: `ongeldige selector "${post.selector}"` } : { holds: false, detail: `niet te controleren: ${message}`, unchecked: true };
  }
}

export interface Replayed {
  ok: boolean;
  /** Why not, in Dutch; null when the steps ran and the postcondition holds. */
  reasonNl: string | null;
  after: Held | null;
  /** True when a step stopped on a time-out: the page did not respond in time, which can pass on its own. */
  timedOut?: boolean;
  /** What the recipe's own steps changed on the page, when the steps ran and the postcondition held. Null when that could not be recorded; `effectUnknownNl` says why. */
  effect?: Effect | null;
  effectUnknownNl?: string;
}

/** Run recorded steps on a page that is already loaded, and check what they were meant to achieve. */
export async function replaySteps(env: Env, surface: Surface, steps: Step[], post: Postcondition | null, speech?: LastStepSpeech): Promise<Replayed> {
  // A replay from a clean page is a frame of the timeline already; steps played on a page of the sweep get one here.
  if (currentTimelineKind() === "replay") return replayStepsUntimed(env, surface, steps, post, speech);
  return timedReplay(openTimelineFrame("replay", `recept ${recipeNames.get(steps) ?? "(deel)"}`, recipeOf(steps)), () => replayStepsUntimed(env, surface, steps, post, speech));
}

const recipeOf = (steps: Step[]): { recipe?: string } => {
  const name = recipeNames.get(steps);
  return name ? { recipe: name } : {};
};

/** Run a replay in its frame of the timeline, if there is one, and close the frame with how it went. */
async function timedReplay<T extends Replayed>(frame: TimelineFrame | null, work: () => Promise<T>): Promise<T> {
  if (!frame) return work();
  try {
    const replayed = await frame.run(work);
    frame.end(replayed.ok ? "ok" : "failed", replayed.reasonNl, replayed.timedOut === true);
    return replayed;
  } catch (error) {
    frame.end("failed", (error as Error).message);
    throw error;
  }
}

/** A part of a replay that is no step of the recipe, such as loading the first page or waiting for the postcondition, as a step of the timeline. */
async function timedPart<T>(what: string, recipe: string | undefined, work: () => Promise<T>, outcome: (value: T) => { ok: boolean; reason?: string | null } = () => ({ ok: true })): Promise<T> {
  const frame = openTimelineFrame("step", what, { ...(recipe ? { recipe } : {}), action: what });
  if (!frame) return work();
  try {
    const value = await frame.run(work);
    const { ok, reason } = outcome(value);
    frame.end(ok ? "ok" : "failed", reason);
    return value;
  } catch (error) {
    frame.end("failed", (error as Error).message);
    throw error;
  }
}

async function replayStepsUntimed(env: Env, surface: Surface, steps: Step[], post: Postcondition | null, speech?: LastStepSpeech): Promise<Replayed> {
  const scratch = await mkdtemp(join(tmpdir(), "loep-sweep-"));
  try {
    // What the page shows right before the recipe's own steps, after closing a blocker and going to its page: the effect is measured from there.
    const from = ownStepsFrom(steps);
    let noted: Noted | null | undefined;
    const note = async (index: number): Promise<void> => {
      if (index !== from || noted !== undefined) return;
      noted = await effectBefore(surface.page);
    };
    const failed = await runSteps(env, surface, steps, new Images(scratch, "step"), undefined, speech, note);
    if (failed) return { ok: false, reasonNl: `stap ${failed.index + 1} (${failed.command}) ${failed.reason}`, after: null, ...(failed.timedOut ? { timedOut: true } : {}) };
    // Not known is said, so whoever reads it falls back in the open: the picture on the postcondition, check-site without its rules on what changed.
    const effect = async (): Promise<Pick<Replayed, "effect" | "effectUnknownNl">> => {
      if (noted === undefined) return { effect: null, effectUnknownNl: "het recept heeft geen eigen stappen" };
      if (noted === null) return { effect: null, effectUnknownNl: "de pagina antwoordde niet voor de eigen stappen van het recept" };
      const measured = await effectAfter(surface.page, steps, post, noted);
      return measured ? { effect: measured } : { effect: null, effectUnknownNl: "de pagina antwoordde niet na de stappen van het recept" };
    };
    if (!post) return { ok: true, reasonNl: null, after: null, ...(await effect()) };
    const after = await timedPart("voorwaarde", recipeNames.get(steps), () => holds(surface.page, post, POSTCONDITION_WAIT_MS), (held) => ({ ok: held.holds, reason: held.holds ? null : held.detail }));
    return { ok: after.holds, reasonNl: after.holds ? null : `${POSTCONDITION_NOT_HELD_NL}: ${after.detail}`, after, ...(after.holds ? await effect() : {}) };
  } catch (error) {
    return { ok: false, reasonNl: (error as Error).message.split("\n")[0]!, after: null };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/**
 * The steps of a blocker's recipe on its own page, in two parts: those that call the notice up (`triggerSteps` in the
 * model) and those that close it. Whatever comes after a `goto` belongs to another page.
 */
export function blockerParts(steps: Step[], triggerSteps = 0): { trigger: Step[]; closing: Step[] } {
  const away = steps.findIndex((step) => step.command === "goto");
  const own = away === -1 ? steps : steps.slice(0, away);
  return triggerSteps === 0 ? { trigger: [], closing: own } : { trigger: own.slice(0, triggerSteps), closing: own.slice(triggerSteps) };
}

/**
 * Do what makes a notice come up, and wait for it: a script may show it a moment after the click or the key. Null when it
 * is there, else why not, in Dutch.
 */
export async function callUpBlocker(env: Env, surface: Surface, trigger: Step[], post: Postcondition): Promise<string | null> {
  const played = await replaySteps(env, surface, trigger, null);
  if (!played.ok) return played.reasonNl;
  const until = Date.now() + STEP_APPEAR_MS;
  for (;;) {
    const held = await holds(surface.page, post);
    if (!held.holds) return null;
    if (Date.now() >= until) return `na ${trigger.length === 1 ? "de eerste stap" : `de eerste ${trigger.length} stappen`} van het recept kwam de melding niet (${held.detail})`;
    await surface.page.waitForTimeout(250);
  }
}

export interface CleanReplay extends Replayed {
  before: Held | null;
  surface: Surface | null;
}

/** Why a replay stops before its first step: the postcondition holds on the fresh page already. */
export const HELD_BEFORE_NL = "de postconditie geldt al op de verse pagina";

/**
 * Replay a recipe from a clean page, with every limit of a session in place. The
 * postcondition must not hold before the steps and must hold after them: a condition
 * that is true on a fresh page proves nothing. When it does hold and the first step acts on an element,
 * the page gets a moment first, for a notice that a script adds or shows just after the load. The caller closes the surface's context.
 * With `stepsWhenHeld`, a postcondition that holds before the steps still fails the replay, but the
 * steps run, so the caller learns what they change and can say everything wrong with the recipe at once.
 * With `triggerSteps` the recipe is of a notice that only comes up after its first steps: those are played first, and the
 * postcondition has to stop holding by them before the steps that close the notice count.
 */
export async function replayFromClean(env: Env, recipe: Recipe, post: Postcondition | null, start: Partial<StartState> = {}, onContext?: (context: BrowserContext) => void, speech?: LastStepSpeech, options: { stepsWhenHeld?: boolean; triggerSteps?: number | undefined } = {}): Promise<CleanReplay> {
  const name = recipeNames.get(recipe.steps) ?? recipe.name;
  return timedReplay(openTimelineFrame("replay", `recept ${name ?? "(zonder naam)"}`, name ? { recipe: name } : {}), () => replayFromCleanUntimed(env, recipe, post, start, onContext, speech, options.stepsWhenHeld === true, options.triggerSteps));
}

async function replayFromCleanUntimed(env: Env, recipe: Recipe, post: Postcondition | null, start: Partial<StartState>, onContext: ((context: BrowserContext) => void) | undefined, speech: LastStepSpeech | undefined, stepsWhenHeld: boolean, triggerSteps: number | undefined): Promise<CleanReplay> {
  if (!recipe.start) return { ok: false, reasonNl: "de toestand heeft geen beginpagina", before: null, after: null, surface: null };
  const name = recipeNames.get(recipe.steps) ?? recipe.name;
  let surface: Surface;
  try {
    ({ surface } = await timedPart("beginpagina", name, () => openSurface(env, { ...recipe.start!, ...start }, onContext)));
  } catch (error) {
    return { ok: false, reasonNl: `de beginpagina laadt niet: ${(error as Error).message.split("\n")[0]}`, before: null, after: null, surface: null };
  }
  if (post && triggerSteps !== undefined) {
    const before = await timedPart("voorwaarde vooraf", name, () => holds(surface.page, post));
    if (!before.holds) return { ok: false, reasonNl: `de melding staat er al voordat een stap is gedaan (${before.detail}); laat triggerSteps dan weg en bewaar een recept dat haar alleen sluit`, before, after: null, surface };
    const { trigger, closing } = blockerParts(recipe.steps, triggerSteps);
    const missing = await callUpBlocker(env, surface, trigger, post);
    if (missing !== null) return { ok: false, reasonNl: `de melding is niet op te roepen: ${missing}`, before, after: null, surface };
    return { ...(await replaySteps(env, surface, closing, post, speech)), before, surface };
  }
  const before = post ? await timedPart("voorwaarde vooraf", name, () => notYetHeld(surface, recipe, post), (held) => ({ ok: !held.holds, reason: held.holds ? held.detail : null })) : null;
  if (before?.holds) {
    const reasonNl = `${HELD_BEFORE_NL}, voor de eerste stap (${before.detail}); ze bewijst dus niets`;
    if (!stepsWhenHeld) return { ok: false, reasonNl, before, after: null, surface };
    const replayed = await replaySteps(env, surface, recipe.steps, post, speech);
    return { ok: false, reasonNl, before, after: replayed.after, surface, ...(replayed.effect !== undefined ? { effect: replayed.effect } : {}), ...(replayed.effectUnknownNl ? { effectUnknownNl: replayed.effectUnknownNl } : {}) };
  }
  const replayed = await replaySteps(env, surface, recipe.steps, post, speech);
  return { ...replayed, before, surface };
}

/** The postcondition on the fresh page. A notice that a script adds or shows just after the load is not in view yet: look again for a moment until the postcondition no longer holds. */
async function notYetHeld(surface: Surface, recipe: Recipe, post: Postcondition): Promise<Held> {
  let before = await holds(surface.page, post);
  if (before.holds && recipe.steps[0]?.target) {
    const until = Date.now() + STEP_APPEAR_MS;
    while (before.holds && Date.now() < until) {
      await surface.page.waitForTimeout(250);
      before = await holds(surface.page, post);
    }
  }
  return before;
}

/**
 * Play a recipe once more, on a freshly loaded page, when a step stopped on a time-out. Under load
 * (several browsers at once) a click can stall once while the recipe itself is sound. Any other
 * failure, and a second time-out, stands. `firstTimeoutNl` says why the first attempt stopped.
 */
export async function onceMoreAfterTimeout<T extends { ok: boolean; reasonNl: string | null; timedOut?: boolean; surface: Surface | null }>(attempt: () => Promise<T>): Promise<T & { firstTimeoutNl?: string }> {
  const first = await attempt();
  if (first.ok || !first.timedOut) return first;
  await first.surface?.context.close().catch(() => undefined);
  const second = await attempt();
  return { ...second, firstTimeoutNl: first.reasonNl ?? "" };
}

/** What of the page lies under an element that stays in place: lines of text and controls, counted in the window. */
export interface Covered {
  /** Lines of text of the page under the element, and the lines in the window that are not the element's own. */
  text: number;
  ofText: number;
  /** The same for links, buttons and fields. */
  controls: number;
  ofControls: number;
  /** The first thing found under it, to name in a message. */
  example: string | null;
}

export interface Overlay {
  tag: string;
  path: string[];
  text: string;
  position: string;
  /** Share of the window it covers, with the page scrolled to the top. */
  share: number;
  /**
   * What lies under it: with the page at the top, and after scrolling (the most that was found at a place further down;
   * null when the page does not scroll). A column next to the content covers nothing, however much of the window it takes.
   * Absent in a run from before this was measured.
   */
  covers?: { top: Covered; scrolled: Covered | null };
  /** Whether it is, lies in or holds a dialog (`dialog`, `role=dialog` or `alertdialog`, `aria-modal`): what a state opened, not something over the page. Absent in older runs. */
  modal?: boolean;
}

/** Whether an element that stays in place lies over text or controls of the page. A run that did not measure it says yes: that is what the share alone used to mean. */
export function coversContent(overlay: Overlay): boolean {
  if (!overlay.covers) return true;
  return [overlay.covers.top, overlay.covers.scrolled].some((covered) => covered !== null && covered.text + covered.controls > 0);
}

/**
 * Elements that stay in place while the page scrolls, how much of the window each covers, and what
 * of the page lies under it. The page is scrolled and put back within one script, before the browser
 * paints, so the page that is measured afterwards is the page as it loaded. The page does get one
 * `scroll` event: in an opened state this comes after the measurements that count most. One
 * implementation with the text under fixed layers and the target sizes, in the in-page library.
 */
export function overlays(page: Page): Promise<Overlay[]> {
  return call<Overlay[]>(page, "overlays");
}
