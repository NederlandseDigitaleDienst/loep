import { join } from "node:path";
import type { Page } from "playwright";
import { axInfo, call } from "../browser/call.ts";
import { clipboardLine, clipboardMark, clipboardSince, COPIES_BY_NAME, NOTHING_WRITTEN_NL, refusedByBrowser } from "../browser/clipboard.ts";
import { slugForUrl } from "../lib/canonical.ts";
import { runEngines, type EngineRun } from "../lib/engines.ts";
import type { DialogState, FormErrorState, RevealedRegion, States, TriggerAttributes, UnknownDialogMeasurements } from "../lib/rundata.ts";
import type { Postcondition } from "../lib/sitemodel.ts";
import { criterionById } from "../lib/wcag.ts";
import { holds } from "../session/recipe.ts";
import { activate, namesWithin, revealedScreenshot, SETTLE_MS, where, type Described } from "./activate.ts";
import { pageContrast } from "./contrast.ts";
import { probeForms } from "./forms.ts";
import { tabWalk } from "./keyboard.ts";
import { probeSettings } from "./settings.ts";
import { MINIMUM_TARGET, tooClose } from "./target.ts";

export const DESKTOP = "1280x800";
const MAX_TABS_IN_DIALOG = 40;
/** How far Tab goes from the trigger to find what opened (#824): far enough for a menu that stands after the footer of a long page. */
export const MAX_TABS_TO_OPENED = 80;
/** The Tab stops between the trigger and what opened that a row names; the count says how many there were. */
const BETWEEN_NAMED = 6;
const MAX_CONTROLS_NAMED = 20;
const UNKNOWN_DIALOG_TAB_STOPS = 12;
const UNKNOWN_DIALOG_ROWS = 15;

/** A state of the site model that a trigger may open: the probe says which one it opened by its postcondition. */
export interface ModelPart {
  id: string;
  postcondition: Postcondition;
}

export interface TriggerProbeOptions {
  /** Label of the page in dossiers and reports. */
  label: string;
  url: string;
  /** Directory that the screenshot paths in the result are relative to. */
  outDir: string;
  /** Window size as text, e.g. "1280x800"; part of the screenshot name when it is not the desktop size. */
  viewport: string;
  socketMessagesBlocked: () => number;
  seenSettings: Set<string>;
  /** Passed on to the form probe: a form already tried elsewhere is not tried again. */
  claimForm?: (form: FormErrorState) => boolean;
  /** Passed on to the form probe: each form as soon as it is done, so that a step that runs out of time keeps what was finished. */
  onFormDone?: (form: FormErrorState) => void;
  /** Passed on to the form probe: a form as soon as an attempt sends a request, so that it is not sent twice. */
  onFormSend?: (form: FormErrorState) => void;
  /**
   * The states of the site model with a postcondition. With them the probe records which state the trigger opened,
   * and measures contrast, target size and focus in a dialog that is none of them. Without them it records no state.
   */
  modelParts?: ModelPart[];
  /** How many more times the rule engines may run on what an expander revealed; shared by every trigger of a run. Unlimited when absent. */
  revealedEngines?: { left: number };
}

const place = (state: Described): string => `${state.tag} "${state.text.slice(0, 40)}" ${where(state)}`;
const named = (state: Described): string => `${state.tag} "${state.text.slice(0, 40)}"`;

/** The ids of the model states whose postcondition holds on the page now. */
async function heldParts(page: Page, parts: ModelPart[]): Promise<Set<string>> {
  const held = new Set<string>();
  for (const part of parts) if ((await holds(page, part.postcondition).catch(() => ({ holds: false }))).holds) held.add(part.id);
  return held;
}

/** Engine failures and open questions on elements inside a region: what the engines say about what opened, without the page around it. */
async function failuresWithin(page: Page, ref: number, engines: EngineRun): Promise<DialogState["engineFailures"]> {
  const found: DialogState["engineFailures"] = [];
  for (const result of engines.results) {
    if (result.outcome !== "failed" && result.outcome !== "cantTell") continue;
    if (!result.criteria.some((id) => criterionById(id) && criterionById(id)?.level !== "AAA")) continue;
    const inside = await call<boolean[]>(page, "targetsWithin", ref, result.nodes.map((node) => node.target)).catch(() => [] as boolean[]);
    const nodes = result.nodes.filter((_node, index) => inside[index]);
    if (nodes.length === 0) continue;
    found.push({ engine: result.engine, rule: result.rule, outcome: result.outcome, criteria: result.criteria, nodes: nodes.length, message: nodes[0]?.message ?? result.description });
  }
  return found;
}

/**
 * Tab inside what opened, from where focus stands: the distinct controls reached, and where focus went when it left.
 * Focus often starts on the last one, and Tab then passes the browser itself before it comes back to the first:
 * leaving for the browser does not end the walk, only the page behind it or a full circle does.
 */
async function walkInside(page: Page, ref: number, start: Described | null): Promise<{ stops: string[]; left: boolean; leftTo?: string }> {
  const reached = new Set<string>();
  if (start && (await call<boolean>(page, "contains", ref))) reached.add(place(start));
  let left = false;
  let leftTo: string | undefined;
  let throughBrowser = 0;
  for (let index = 0; index < MAX_TABS_IN_DIALOG; index++) {
    await page.keyboard.press("Tab");
    const state = await call<Described | null>(page, "focusState");
    if (state && (await call<boolean>(page, "contains", ref))) {
      const here = place(state);
      if (reached.has(here)) break;
      reached.add(here);
      continue;
    }
    left = true;
    // Where focus went matters: to the browser itself is fine, to the page behind a modal dialog is not.
    if (state) {
      leftTo = `${state.tag} "${state.text.slice(0, 40)}" [${state.region ?? "-"}] op de pagina achter het venster`;
      break;
    }
    leftTo ??= "de browser zelf (buiten de pagina)";
    if (++throughBrowser > 1) break;
  }
  return { stops: [...reached], left, ...(leftTo !== undefined ? { leftTo } : {}) };
}

/**
 * Whether focus gets into what opened, and after how many Tab stops from the trigger (#824). A region with
 * nothing that takes focus has no answer: null.
 */
async function focusToOpened(page: Page, trigger: Described, region: { ref: number; focusables: number }): Promise<NonNullable<DialogState["focusToOpened"]> | null> {
  if (region.focusables === 0) return null;
  if (await call<boolean>(page, "contains", region.ref)) return { movedOnOpen: true, stopsBefore: 0, reached: true, stopsWalked: 0, between: [] };
  // From the trigger, as a keyboard user who just pressed it goes on.
  await page.evaluate((chain) => (window as unknown as { __loep: { resolve: (chain: string[]) => HTMLElement | null } }).__loep.resolve(chain)?.focus(), trigger.path);
  const between: string[] = [];
  let outside = 0;
  for (let index = 0; index < MAX_TABS_TO_OPENED; index++) {
    await page.keyboard.press("Tab");
    const state = await call<Described | null>(page, "focusState");
    if (state && (await call<boolean>(page, "contains", region.ref))) return { movedOnOpen: false, stopsBefore: index, reached: true, stopsWalked: index + 1, between: between.slice(0, BETWEEN_NAMED) };
    if (!state) {
      // Out of the page into the browser; a second time means the whole page went round without reaching it.
      if (++outside > 1) return { movedOnOpen: false, stopsBefore: null, reached: false, stopsWalked: index + 1, between: between.slice(0, BETWEEN_NAMED) };
      continue;
    }
    between.push(named(state));
  }
  return { movedOnOpen: false, stopsBefore: null, reached: false, stopsWalked: MAX_TABS_TO_OPENED, between: between.slice(0, BETWEEN_NAMED) };
}

/**
 * Operate the close control of what opened with Enter, then Space, and see whether it closes and where focus goes.
 * A control whose name says it closes but that the keyboard cannot reach is recorded and not clicked.
 */
async function closeWithOwnControl(page: Page, ref: number, trigger: Described, isOpen: () => Promise<boolean>): Promise<DialogState["closeControl"]> {
  const controls = await call<(Described & { keyboard: boolean })[]>(page, "closeControls", ref).catch(() => []);
  const control = controls.find((entry) => entry.keyboard) ?? controls[0];
  if (!control) return null;
  const row: NonNullable<DialogState["closeControl"]> = { control: named(control), keyboard: control.keyboard, closes: null, focusReturnsToTrigger: null };
  if (!control.keyboard) return row;
  await page.evaluate((chain) => (window as unknown as { __loep: { resolve: (chain: string[]) => HTMLElement | null } }).__loep.resolve(chain)?.focus(), control.path);
  for (const key of ["Enter", "Space"] as const) {
    await page.keyboard.press(key);
    await page.waitForTimeout(SETTLE_MS);
    if (!(await isOpen().catch(() => false))) {
      row.closes = true;
      const after = await call<Described | null>(page, "focusState").catch(() => null);
      row.focusReturnsToTrigger = after !== null && where(after) === where(trigger);
      return row;
    }
  }
  row.closes = false;
  return row;
}

/** Contrast, target size and a short Tab walk in a dialog that no state of the site model covers: no other probe looks there. */
async function measureUnknownDialog(page: Page, ref: number, startAt: string[] | null, outDir: string, slug: string): Promise<UnknownDialogMeasurements> {
  const inside = (chains: string[][]): Promise<boolean[]> => call<boolean[]>(page, "pathsWithin", ref, chains);
  type Target = Described & { width: number; height: number; inlineInText: boolean };
  const targets: UnknownDialogMeasurements["targets"] = await (async () => {
    const all = await call<Target[]>(page, "targetSizes");
    const within = await inside(all.map((target) => target.path));
    const own = all.filter((_target, index) => within[index]);
    const small = own
      .filter((target) => !target.inlineInText && (target.width < MINIMUM_TARGET || target.height < MINIMUM_TARGET))
      .slice(0, UNKNOWN_DIALOG_ROWS)
      .map((target) => {
        const close = tooClose(target, all);
        return { control: named(target), width: target.width, height: target.height, inlineInText: target.inlineInText, tooCloseTo: close ? `${close.tag} "${close.text}" op ${close.distance} pixels` : null };
      });
    return { measured: own.length, small };
  })().catch((error: Error) => ({ error: error.message.split("\n")[0]! }));

  const focus: UnknownDialogMeasurements["focus"] = await (async () => {
    const dir = join("states", `${slug}-focus`);
    const walk = (await tabWalk(page, { focusDir: join(outDir, dir), focusPath: dir, maxStops: UNKNOWN_DIALOG_TAB_STOPS, ...(startAt ? { from: startAt } : {}) })) as { outcome: string; stops: (Described & Record<string, unknown>)[] };
    const within = await inside(walk.stops.map((stop) => stop.path));
    const value = <T>(entry: unknown): T | null => (entry === undefined ? null : (entry as T));
    return {
      outcome: walk.outcome,
      stops: walk.stops.map((stop, index) => ({
        control: named(stop),
        inDialog: within[index] ?? false,
        focusVisible: value<boolean>(stop.focusVisible),
        outline: value<string>(stop.outline),
        styleChanges: value<boolean>(stop.styleChanges),
        focusPixelShare: value<number>(stop.focusPixelShare),
        indicatorRatio: value<number>(stop.indicatorRatio),
        focusScreenshot: value<string>(stop.focusScreenshot),
        focusNotMeasured: value<string>(stop.focusNotMeasured),
      })),
    };
  })().catch((error: Error) => ({ error: error.message.split("\n")[0]! }));

  // Last: the contrast probe presses Tab once to measure text that only shows with focus.
  const contrast: UnknownDialogMeasurements["contrast"] = await (async () => {
    const measured = await pageContrast(page);
    const within = await inside(measured.measurements.map((row) => row.where.split(" >>> ")));
    const own = measured.measurements.filter((_row, index) => within[index]);
    const rows = own
      .filter((row) => row.outcome === "failed" || row.outcome === "cantTell")
      .slice(0, UNKNOWN_DIALOG_ROWS)
      .map((row) => ({ text: row.text.slice(0, 60), ratio: row.ratio, required: row.required, foreground: row.foreground, background: row.background, outcome: row.outcome, reason: row.reason }));
    return { measured: own.length, rows };
  })().catch((error: Error) => ({ error: error.message.split("\n")[0]! }));
  return { contrast, targets, focus };
}

/**
 * Activate a trigger on a freshly loaded page and record what it opens: a dialog with its name, focus handling,
 * closing and engine results, or an expander, tab or other content with the state of the trigger before and after,
 * what became visible and where focus goes from the trigger.
 */
export async function probeTrigger(browserPage: Page, trigger: Described, options: TriggerProbeOptions): Promise<{ dialog: DialogState; forms: FormErrorState[]; settings: NonNullable<States["settings"]> }> {
  const { label: pageLabel, url, outDir, viewport } = options;
  const label = (trigger.text || String(trigger.ariaLabel ?? "") || trigger.tag).slice(0, 60);
  const dialog: DialogState = {
    page: pageLabel,
    viewport,
    trigger: label,
    triggerWhere: where(trigger),
    opened: false,
    activatedBy: null,
    kind: null,
    dialogName: null,
    focusMovedInto: null,
    focusAfterOpen: null,
    tabStopsInside: null,
    focusStaysInside: null,
    escapeCloses: null,
    focusReturnsToTrigger: null,
    controlsInside: [],
    engineFailures: [],
    screenshot: null,
  };
  const forms: FormErrorState[] = [];
  const settings: NonNullable<States["settings"]> = [];
  const startUrl = browserPage.url();
  const dialogsBefore = (await call<unknown[]>(browserPage, "visibleDialogs")).length;
  const heldBefore = options.modelParts ? await heldParts(browserPage, options.modelParts) : null;
  const stateBefore = await call<TriggerAttributes | null>(browserPage, "triggerState", trigger.path).catch(() => null);
  // A button that says it copies is the one cheap place to see whether it does: what it writes is recorded in the page.
  const copies = COPIES_BY_NAME.test(`${trigger.text} ${String(trigger.ariaLabel ?? "")} ${String(trigger.title ?? "")}`);
  const clipboardBefore = copies ? await clipboardMark(browserPage) : null;
  // What is visible now: what is visible after the activation and not before, the trigger revealed.
  await call<number>(browserPage, "markShown").catch(() => 0);
  const activation = await activate(browserPage, trigger.path);
  if (clipboardBefore && activation.found) {
    // Enter, Space and a click may each have copied: every write counts, and none at all is the signal.
    const writes = await clipboardSince(browserPage, clipboardBefore).catch(() => []);
    dialog.clipboard = { written: writes.some((write) => write.ok === true), refusedByBrowser: writes.some(refusedByBrowser), writes: writes.slice(0, 6), nl: writes.length === 0 ? NOTHING_WRITTEN_NL : [...new Set(writes.map(clipboardLine))].join("; ") };
  }
  dialog.activatedBy = activation.by;
  if (!activation.found || activation.by === null) return { dialog, forms, settings };
  dialog.stateChanged = activation.stateChanged;
  if (activation.appeared) dialog.appeared = activation.appeared;
  if (browserPage.url() !== startUrl) {
    dialog.kind = "navigatie";
    return { dialog, forms, settings };
  }
  const stateAfter = await call<TriggerAttributes | null>(browserPage, "triggerState", trigger.path).catch(() => null);
  dialog.triggerState = { before: stateBefore, after: stateAfter };
  {
    // activate() left the trigger first in the registry.
    const cdp = await browserPage.context().newCDPSession(browserPage);
    const info = await axInfo(cdp, 0);
    await cdp.detach();
    dialog.triggerRole = info?.role ?? null;
    dialog.triggerName = info?.name ?? null;
  }
  if (heldBefore && options.modelParts) {
    const heldAfter = await heldParts(browserPage, options.modelParts);
    dialog.modelState = options.modelParts.find((part) => heldAfter.has(part.id) && !heldBefore.has(part.id))?.id ?? null;
  }
  const dialogsAfter = await call<(Described & { modal: boolean })[]>(browserPage, "visibleDialogs");
  dialog.opened = true;
  const slug = `${slugForUrl(url)}-${slugForUrl(`https://x/${label}`)}${viewport === DESKTOP ? "" : `-${viewport}`}`;
  if (dialogsAfter.length <= dialogsBefore) {
    // Only text appeared or went, and activating again did not take it back: no expander, a message or a change of content.
    const textOnly = !activation.stateChanged && activation.appeared?.closesAgain !== true;
    dialog.kind = trigger.roleAttr === "tab" ? "tabblad" : textOnly ? (activation.appeared?.texts.length ? "tekst verschenen" : "tekst verdwenen") : "uitklapper";
    dialog.screenshot = await revealedScreenshot(browserPage, outDir, join("states", `${slug}.png`));
    // A message or a change of content has no region to look into; what shows and hides again does.
    if (dialog.kind === "uitklapper" || dialog.kind === "tabblad") await probeRevealed(browserPage, trigger, dialog, options);
    return { dialog, forms, settings };
  }

  const opened = dialogsAfter.at(-1)!;
  dialog.kind = opened.modal ? "modale dialoog" : "dialoog of zijpaneel";
  const cdp = await browserPage.context().newCDPSession(browserPage);
  dialog.dialogName = (await axInfo(cdp, opened.ref))?.name ?? null;
  await cdp.detach();
  dialog.screenshot = join("states", `${slug}.png`);
  await browserPage.screenshot({ path: join(outDir, dialog.screenshot), animations: "disabled" });
  dialog.controlsInside = await namesWithin(browserPage, opened.ref);

  const focus = await call<Described | null>(browserPage, "focusState");
  dialog.focusAfterOpen = focus ? `${focus.tag} "${focus.text.slice(0, 40)}"` : null;
  // describe() registered more elements; the dialog keeps the reference it was given.
  dialog.focusMovedInto = await call<boolean>(browserPage, "contains", opened.ref);

  const engines = await runEngines(browserPage);
  dialog.engineFailures = engines.results
    .filter((result) => (result.outcome === "failed" || result.outcome === "cantTell") && result.criteria.some((id) => criterionById(id)?.level !== "AAA" && criterionById(id)))
    .map((result) => ({ engine: result.engine, rule: result.rule, outcome: result.outcome, criteria: result.criteria, nodes: result.nodeCount, message: result.nodes[0]?.message ?? result.description }));

  const walked = await walkInside(browserPage, opened.ref, dialog.focusMovedInto ? focus : null);
  if (walked.leftTo !== undefined) dialog.focusLeftTo = walked.leftTo;
  dialog.tabStopsInside = walked.stops.length;
  dialog.stopsInside = walked.stops.map((entry) => entry.slice(0, entry.lastIndexOf('" ') + 1));
  dialog.focusStaysInside = !walked.left;
  // Focus stayed behind: how many Tab stops from the trigger before it gets into the dialog (#824).
  if (!dialog.focusMovedInto) {
    const toOpened = await focusToOpened(browserPage, trigger, { ref: opened.ref, focusables: dialog.controlsInside.length });
    if (toOpened) dialog.focusToOpened = toOpened;
  }

  // Where no state of the site model looks, this probe is the only one that sees the dialog: contrast, target size and focus.
  if (options.modelParts && dialog.modelState === null) {
    dialog.unknownDialog = await measureUnknownDialog(browserPage, opened.ref, dialog.focusMovedInto && focus ? focus.path : null, outDir, slug);
    // The walk took focus off the page; Escape is pressed where a visitor would, in the dialog.
    if (dialog.focusMovedInto && focus) await browserPage.evaluate((chain) => (window as unknown as { __loep: { resolve: (chain: string[]) => HTMLElement | null } }).__loep.resolve(chain)?.focus(), focus.path);
  }

  // A form in the dialog is tried after focus was measured: submitting it can replace the page (a search form does).
  forms.push(...(await probeForms(browserPage, { label: pageLabel, url, outDir, openedVia: label, socketMessagesBlocked: options.socketMessagesBlocked, claim: options.claimForm, ...(options.onFormDone !== undefined ? { onDone: options.onFormDone } : {}), ...(options.onFormSend !== undefined ? { onSend: options.onFormSend } : {}) })));
  // The submission replaced the page or closed the dialog: there is nothing left to change or to close with Escape.
  const still = await call<unknown[]>(browserPage, "visibleDialogs").catch(() => []);
  if (still.length < dialogsAfter.length) return { dialog, forms, settings };
  settings.push(...(await probeSettings(browserPage, { label: pageLabel, openedVia: label, seen: options.seenSettings })));
  const isOpen = async (): Promise<boolean> => (await call<unknown[]>(browserPage, "visibleDialogs")).length >= dialogsAfter.length;
  await closeAndReturn(browserPage, opened.ref, trigger, dialog, isOpen);
  return { dialog, forms, settings };
}

/** Escape first; when that leaves it open, the close control of what opened. Records how it closed and whether focus came back. */
async function closeAndReturn(page: Page, ref: number, trigger: Described, dialog: DialogState, isOpen: () => Promise<boolean>): Promise<void> {
  await page.keyboard.press("Escape");
  await page.waitForTimeout(SETTLE_MS);
  dialog.escapeCloses = !(await isOpen());
  if (dialog.escapeCloses) {
    const after = await call<Described | null>(page, "focusState");
    dialog.focusReturnsToTrigger = after !== null && where(after) === where(trigger);
    dialog.closedBy = "Escape";
    return;
  }
  dialog.closeControl = await closeWithOwnControl(page, ref, trigger, isOpen);
  dialog.closedBy = dialog.closeControl?.closes ? "sluitknop" : null;
  if (dialog.closeControl?.closes) dialog.focusReturnsToTrigger = dialog.closeControl.focusReturnsToTrigger;
}

/**
 * What an expander, a tab or another trigger without a dialog made visible: the region (`aria-controls`, or else the
 * largest part that became visible), its controls, headings and images, the engine results inside it, and where focus
 * goes from the trigger. A region that took focus on opening is treated as a panel: Tab inside it, Escape and its close control.
 */
async function probeRevealed(page: Page, trigger: Described, dialog: DialogState, options: TriggerProbeOptions): Promise<void> {
  type Region = Described & { focusables: number };
  const controlled = await call<Region | null>(page, "controlledRegion", trigger.path).catch(() => null);
  const roots = await call<Region[]>(page, "revealedRoots").catch(() => [] as Region[]);
  const region = controlled ?? roots[0] ?? null;
  if (!region) {
    dialog.revealed = null;
    return;
  }
  const content = await call<(Omit<RevealedRegion, "foundBy" | "where" | "parts" | "controls" | "images"> & { images: (Omit<RevealedRegion["images"][number], "accessibleName" | "role" | "ignored"> & { ref: number; ariaLabel: string | null })[] }) | null>(page, "regionContent", region.ref).catch(() => null);
  const cdp = await page.context().newCDPSession(page);
  const images: RevealedRegion["images"] = [];
  for (const image of content?.images ?? []) {
    const info = await axInfo(cdp, image.ref);
    images.push({ tag: image.tag, src: image.src, alt: image.alt, accessibleName: info?.name || null, role: info?.role ?? null, ignored: info?.ignored ?? null, size: image.size, inControl: image.inControl });
  }
  await cdp.detach();
  const revealed: RevealedRegion = {
    foundBy: controlled ? "aria-controls" : "nieuw zichtbaar",
    where: where(region),
    parts: roots.length,
    controls: (await namesWithin(page, region.ref)).slice(0, MAX_CONTROLS_NAMED),
    headings: content?.headings ?? [],
    boldOnly: content?.boldOnly ?? [],
    lists: content?.lists ?? 0,
    tables: content?.tables ?? 0,
    images,
  };
  dialog.revealed = revealed;
  if (options.revealedEngines && options.revealedEngines.left <= 0) revealed.enginesNotRunNl = "de regel-engines zijn in deze run al op het maximum aantal geopende onderdelen gedraaid";
  else {
    if (options.revealedEngines) options.revealedEngines.left--;
    dialog.engineFailures = await failuresWithin(page, region.ref, await runEngines(page));
  }

  const toOpened = await focusToOpened(page, trigger, region);
  if (!toOpened) return;
  dialog.focusToOpened = toOpened;
  dialog.focusMovedInto = toOpened.movedOnOpen;
  if (!toOpened.movedOnOpen) return;
  // It took focus as a dialog does: can the keyboard get out again, and does Escape or its close control close it?
  const focus = await call<Described | null>(page, "focusState");
  dialog.focusAfterOpen = focus ? named(focus) : null;
  const walked = await walkInside(page, region.ref, focus);
  if (walked.leftTo !== undefined) dialog.focusLeftTo = walked.leftTo.replace("op de pagina achter het venster", "op de pagina buiten wat openging");
  dialog.tabStopsInside = walked.stops.length;
  dialog.stopsInside = walked.stops.map((entry) => entry.slice(0, entry.lastIndexOf('" ') + 1));
  dialog.focusStaysInside = !walked.left;
  const isOpen = async (): Promise<boolean> => (await call<{ visible: boolean } | null>(page, "paintedBox", region.ref))?.visible === true;
  await closeAndReturn(page, region.ref, trigger, dialog, isOpen);
}
