import { gotoEnd } from "../browser/onward.ts";
import { noteTimelineWait } from "../lib/timeline.ts";
import { writeFile } from "node:fs/promises";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import type { ElementHandle } from "playwright";
import { PNG } from "pngjs";
import { axInfo, call, INVALID_BY_BROWSER_NL, type AxInfo } from "../browser/call.ts";
import { clipboardMark, clipboardReport, clipboardSince } from "../browser/clipboard.ts";
import { fullscreenChange, fullscreenReading } from "../browser/fullscreen.ts";
import { clipboardNote, hasClipboardPermission, settlePage } from "../browser/session.ts";
import { tabPoint } from "../browser/frame.ts";
import { regionScreenshot } from "../browser/screenshot.ts";
import { elementContrast, type ContrastMeasurement } from "../instruments/contrast.ts";
import { focusIndicatorOf } from "../instruments/focus.ts";
import { distinctByColour, type Side, type Vision, type VisionRatios } from "../instruments/distinct.ts";
import { colourModeView, type Fate } from "../instruments/forced.ts";
import { picture as drawnPicture } from "../instruments/thumb.ts";
import { startAtTop } from "../instruments/focusstart.ts";
import { tabWalk, withoutSmoothScrolling } from "../instruments/keyboard.ts";
import { agreementLine, measuredBy, TOOLBOX_VERSION } from "../instruments/methods.ts";
import { behindLayer, visualOrder } from "../instruments/order.ts";
import { overflowAtSize, overlapFound, overlappingText, overlappingTextNl, overlappingWithoutSpacing, textSpacing, textUnderFixedLayers, underFixedLineNl, type OverlappingText, type TextUnderFixedLayers } from "../instruments/overflow.ts";
import { RAISED_FONT_PX, textScaling, textSizes, zoomOnly, type TextGrowth } from "../instruments/textsize.ts";
import { clearsWhenScrolledNl, targetSize } from "../instruments/target.ts";
import { timeLimits } from "../instruments/timelimits.ts";
import { timerNl } from "../lib/timelimits.ts";
import { whyNotKey, whyNotPress } from "../browser/bans.ts";
import { NOT_ALLOWED } from "../lib/bans.ts";
import { isLogout, LOGOUT_REFUSED_NL, runLoginMark } from "../lib/login.ts";
import { drawMarks, MARK_COLOURS, type Mark } from "./marks.ts";
import { OriginBlocked } from "./blockade.ts";
import { paste, press } from "./inputs.ts";
import type { Images } from "./observations.ts";
import { media } from "./media-command.ts";
import { actWith, axWith, contrastWith, focusWith, holdLive, lang, layoutWith, motion, name, ocrCommand, pointedBox, restoreLive, rules, source, targetWith, taborderWith, type Services } from "./opinions.ts";
import { fittingTestValue, kindHintNl, readConstraints } from "../lib/fitting-value.ts";
import { KEY_PATTERN, TEST_VALUES, testValuesForRun } from "./safety.ts";
import { speakActs, speakWith } from "./speak.ts";
import { changeState, enter, find as findOnPage, followWindow, handleForRef, homeOf, locate, pageFacts, remember, resolveRef, sayFrame, settleAfter, syncRefs, tgs, type Env, type Surface, type TargetInfo } from "./surface.ts";
import { isAriaRole } from "../lib/aria-roles.ts";
import { isNotMeasured, measuredOr, type NotMeasured, orDocumentGone, orNotMeasured } from "../lib/not-measured.ts";

export type Options = Record<string, string | boolean>;

export interface Context {
  env: Env;
  surface: Surface;
  images: Images;
  /** The element the command is about, when it takes one. */
  target: TargetInfo | null;
  /**
   * What the session offers a measuring command besides the page: background jobs and second
   * browsers. Absent when a recorded step is played again; a measuring command then does what
   * it did before there were second opinions, so a recipe leaves the page exactly as it always did.
   */
  services?: Services;
  /** The action opens a new window, and the session goes on in it (`--follow`). */
  follow?: boolean;
}

/** A command that was given wrongly: a ref that does not exist, an option out of range. It costs nothing of the budget. */
export class UsageError extends Error {}

export interface Outcome {
  /** The full result, for the record. */
  result: unknown;
  /** What the agent gets to read: a summary, as small as it can be. */
  print: Record<string, unknown>;
  /** How the step of the recipe is written when the command as given holds only on this page, such as a second element by its number. */
  step?: { args: string[]; options: Options };
}

export type Handler = (context: Context, args: string[], options: Options) => Promise<Outcome>;

export interface Spec {
  /** Where the reference number of the element is given, if the command takes one. "focus": it takes none and goes to whatever has focus. */
  target: "first-argument" | "optional-first-argument" | "option-from" | "none" | "focus";
  /** Whether the command leaves the page in another state: such a command is a step of the recipe. A function when that depends on how the command is given. */
  changes: boolean | ((options: Options) => boolean);
  run: Handler;
}

const SETTLE_MS = 450;
const ACTION_TIMEOUT_MS = 3000;
const brief = (element: { ref: number | null; role?: string | null; tag: string; text: string }): string => `${element.ref ?? "?"} ${element.role ?? element.tag}: ${element.text.slice(0, 40)}`;
const numberOption = (options: Options, name: string, fallback: number, max: number): number => {
  const value = Number(options[name] ?? fallback);
  if (!Number.isFinite(value) || value < 0) throw new UsageError(`--${name} moet een getal zijn`);
  return Math.min(max, Math.round(value));
};
const needTarget = (context: Context): TargetInfo => context.target!;
/** The words that say an element sits in an embedded frame, and in which one. */
const inFrame = (element: { frame?: TargetInfo["frame"] }): string => (element.frame ? ` [in venster: ${sayFrame(element.frame)}]` : "");

const MAX_APPEARED = 8;

/** Perform one action and report what it changed, so an agent does not have to look again after every step. */
export async function act(context: Context, pauseMs: number, action: () => Promise<void>): Promise<{ result: Record<string, unknown>; print: Record<string, unknown> }> {
  const { env } = context;
  let { surface } = context;
  // What an action changes is read on the whole tab, whichever document the action was in.
  let { page } = surface.top;
  const wait = Math.max(env.politeness.remaining(page.url()), env.politeness.remaining(surface.page.url()));
  if (wait > 0) {
    noteTimelineWait("pace", wait);
    await page.waitForTimeout(wait);
  }
  const before = await changeState(surface);
  const fullscreenBefore = await fullscreenReading(page);
  const navigations = surface.navigations;
  const clipboardBefore = await clipboardMark(page);
  await (context.follow ? followWindow(surface, action) : action());
  if (context.follow) {
    // An action in an embedded frame opened it, and that frame stays behind in the old window.
    surface = surface.top;
    page = surface.page;
  }
  await settleAfter(surface, navigations, pauseMs);
  // A click, a back or a reload can land on a page a firewall refused as well: that is no page of the site, and not measured.
  const refusedPage = env.blockade?.refuses(page.url());
  if (refusedPage?.reason === "refused") throw new OriginBlocked(page.url(), refusedPage);
  // An action can start a navigation that arrives while the page is being read: a form that is sent to a slow server.
  // Reading then finds a document without a body, or reads the page that is on its way out. In both cases the new page is waited for and read again.
  let doc: string | null = null;
  let after = before;
  for (let attempt = 0; attempt < 3; attempt++) {
    const seen = surface.navigations;
    try {
      doc = await syncRefs(surface.top);
      after = await changeState(surface);
      if (surface.navigations === seen) break;
    } catch (error) {
      if (attempt === 2) throw error;
    }
    await page.waitForLoadState("load", { timeout: 20_000 }).catch(() => undefined);
    await page.waitForFunction(() => document.body !== null, null, { timeout: 20_000 }).catch(() => undefined);
    await settlePage(page);
  }
  const facts = await pageFacts(surface);
  // What a frame shows is only compared when it was read both times: read once, its whole text looks new or gone.
  const framesNotRead = [...new Set([...before.notRead, ...after.notRead])];
  const navigated = doc !== null && after.doc !== before.doc;
  const had = new Set(before.chunks);
  const has = new Set(after.chunks);
  const appeared = navigated ? [] : after.chunks.filter((chunk) => !had.has(chunk));
  const disappeared = navigated ? [] : before.chunks.filter((chunk) => !has.has(chunk));
  const liveBefore = new Set(before.live);
  const live = navigated ? [] : after.live.filter((text) => !liveBefore.has(text));
  // What the action put on the clipboard, as the page asked for it. A page that says copying failed may be saying
  // something about the test browser, not about itself: whether the browser refused the write settles that.
  const clipboardWrites = await clipboardSince(page, clipboardBefore);
  const fullscreen = navigated ? null : fullscreenChange(fullscreenBefore, await fullscreenReading(page));
  const clipboard = clipboardReport(clipboardWrites, [...appeared, ...live]);
  const note = clipboardNote([...appeared, ...live], hasClipboardPermission(env.browser), clipboardWrites);
  const result = {
    navigated,
    url: after.url,
    urlChanged: after.url !== before.url,
    title: facts?.title ?? null,
    dialogsBefore: before.dialogs,
    dialogsAfter: after.dialogs,
    expandedBefore: before.expanded,
    expandedAfter: after.expanded,
    appeared,
    disappeared,
    liveRegionMessages: live,
    scrolled: after.scroll.join() !== before.scroll.join(),
    ...(clipboard !== null ? { clipboard: clipboardWrites, clipboardNl: clipboard } : {}),
    ...(note ? { note } : {}),
    ...(fullscreen !== null ? { fullscreen } : {}),
    ...(framesNotRead.length > 0 && !navigated ? { framesNotRead } : {}),
    focus: facts?.focus ? { ref: facts.focus.ref, tag: facts.focus.tag, role: facts.focus.role, text: facts.focus.text, path: facts.focus.path, ...(facts.focus.frame ? { frame: facts.focus.frame } : {}) } : null,
  };
  const print: Record<string, unknown> = {};
  if (result.urlChanged || navigated) Object.assign(print, { navigated, url: after.url, title: result.title });
  if (after.dialogs !== before.dialogs) print.dialogs = `${before.dialogs} -> ${after.dialogs}`;
  if (after.expanded !== before.expanded) print.expanded = `${before.expanded} -> ${after.expanded}`;
  if (appeared.length > 0) print.appeared = [...appeared.slice(0, MAX_APPEARED).map((chunk) => chunk.slice(0, 100)), ...(appeared.length > MAX_APPEARED ? [`(+${appeared.length - MAX_APPEARED})`] : [])];
  if (disappeared.length > 0) print.disappeared = disappeared.length;
  if (live.length > 0) print.live = live.slice(0, 3).map((text) => text.slice(0, 100));
  if (clipboard !== null) print.clipboard = clipboard;
  if (note) print.note = note;
  if (fullscreen !== null) print.fullscreen = fullscreen;
  if (framesNotRead.length > 0 && !navigated) print.notMeasured = `wat in een ingesloten venster veranderde, is niet gemeten: ${framesNotRead.join("; ").slice(0, 300)} was niet elke keer te lezen. Tekst die verscheen of verdween, kan daarvandaan komen`;
  if (Object.keys(print).length === 0) print.changed = false;
  // Whether focus sits in an embedded frame decides at 2.1.4 whether a key counts as a shortcut, so the line says it.
  if (result.focus) print.focus = `${brief(result.focus)}${inFrame(result.focus)}`;
  return { result, print };
}

async function handleOrThrow(context: Context): Promise<NonNullable<Awaited<ReturnType<typeof handleForRef>>>> {
  const handle = await handleForRef(context.surface.page, needTarget(context).ref);
  if (!handle) throw new Error("het element is van de pagina verdwenen");
  return handle;
}

/** Turn a Playwright action error into a line that says what a user would run into. The original stays as the cause: a replay tells a time-out by it. */
function actionError(verb: string, error: Error): Error {
  const message = error.message;
  const cause = { cause: error };
  const intercepts = /(<[^\n]{0,160}?)\s+(?:from <[^\n]*? subtree )?intercepts pointer events/.exec(message)?.[1];
  if (intercepts) return new Error(`${verb} lukt niet: een ander element ligt eroverheen (${intercepts.slice(0, 120)})`, cause);
  if (/not visible|not attached|outside of the viewport/.test(message)) return new Error(`${verb} lukt niet: het element is niet zichtbaar`, cause);
  if (/not enabled/.test(message)) return new Error(`${verb} lukt niet: het element is uitgeschakeld`, cause);
  if (/not an <input>|not editable|cannot be filled|Element is not/.test(message)) return new Error(`${verb} lukt niet: dit is geen invoerveld`, cause);
  return new Error(`${verb} lukt niet: ${message.split("\n")[0]}`, cause);
}

/** Say in words that a press is not allowed, before it is made. The page holds it back as well (`installBans`), and would then only seem to do nothing. */
export function refuseBanned(whyNl: string | null): void {
  if (whyNl !== null) throw new UsageError(`${NOT_ALLOWED}: ${whyNl}. loep drukt hier niet op. In een sitemodel leg je dit vast als onderdeel met "recipe": null, met deze reden in notOpenedNl`);
}

const click: Handler = async (context) => {
  // In a run with a login a control that logs out is never clicked: it would end the session for everybody after this.
  if (runLoginMark() && context.target && isLogout({ text: context.target.text })) throw new UsageError(LOGOUT_REFUSED_NL);
  const handle = await handleOrThrow(context);
  refuseBanned(await whyNotPress(handle));
  return act(context, SETTLE_MS, () => handle.click({ timeout: ACTION_TIMEOUT_MS }).catch((error: Error) => Promise.reject(actionError("klikken", error))));
};

/**
 * Press keys with smooth scrolling off, in the tab and in the frame the session stands in. A page that
 * scrolls smoothly is otherwise still on its way to the focused element, such as a player further down,
 * when its place is read, and that then reads as focus outside the window (#971).
 */
const scrollingAtOnce = (surface: Surface, press: () => Promise<void>): Promise<void> => withoutSmoothScrolling(surface.top.page, () => (surface.page === surface.top.page ? press() : withoutSmoothScrolling(surface.page, press)));

/** Press Tab. When a measurement moved the place where Tab starts and that was the top of the document, it starts there again. */
async function pressTab(surface: Surface, name: string): Promise<void> {
  const page = surface.top.page;
  const started = (await tgs<boolean>(surface.top, "takeLostStart")) ? await startAtTop(page) : null;
  await surface.page.keyboard.press(name);
  await started?.();
}

const key: Handler = async (context, args) => {
  const name = args[0] ?? "";
  if (!KEY_PATTERN.test(name)) throw new UsageError(`toets "${name}" is niet toegestaan; wel: Enter, Space, Escape, Tab, pijltoetsen (ArrowDown), Home, End, PageUp, PageDown, Backspace, Delete, F1-F12, een letter, cijfer of leesteken, met Shift+ Control+ Alt+ Meta+ ervoor`);
  const presses = /^(?:\w+\+)*(Enter|Space)$/.exec(name)?.[1];
  if (presses) refuseBanned(await whyNotKey(context.surface.page, presses === "Space" ? " " : "Enter"));
  return act(context, SETTLE_MS, () => scrollingAtOnce(context.surface, () => (/^(?:Shift\+)?Tab$/.test(name) ? pressTab(context.surface, name) : context.surface.page.keyboard.press(name))));
};

const MAX_TABS = 50;

const tab: Handler = async (context, args, options) => {
  const count = Math.max(1, Math.min(MAX_TABS, Number(args[0] ?? 1) || 1));
  const { surface } = context;
  const stops: Record<string, unknown>[] = [];
  const walk = async (): Promise<void> => {
    for (let index = 0; index < count; index++) {
      await pressTab(surface, options.shift ? "Shift+Tab" : "Tab");
      const facts = await pageFacts(surface);
      if (!facts?.focus) {
        stops.push({ ref: null, outside: true });
        continue;
      }
      // The document that holds the focused element says how it shows.
      const home = (await locate(surface.top, facts.focus.path))?.surface ?? surface;
      const state = await home.page.evaluate(() => (window as unknown as { __loep: { focusState: () => { focusVisible: boolean; inViewport: boolean; coveredBy: string[] | null } | null } }).__loep.focusState());
      stops.push({ ref: facts.focus.ref, tag: facts.focus.tag, role: facts.focus.role, text: facts.focus.text, path: facts.focus.path, ...(facts.focus.frame ? { frame: facts.focus.frame } : {}), focusVisible: state?.focusVisible ?? null, inViewport: state?.inViewport ?? null, coveredBy: state?.coveredBy ?? null });
    }
  };
  const acted = await act(context, 150, () => scrollingAtOnce(surface, walk));
  const line = (stop: Record<string, unknown>): string =>
    stop.outside ? "(focus verlaat de pagina: browserbalk of begin van het document)" : `${brief(stop as never)}${inFrame(stop as never)}${stop.inViewport === false ? " [buiten venster]" : ""}${stop.coveredBy ? " [bedekt]" : ""}${stop.focusVisible === false ? " [geen :focus-visible]" : ""}`;
  const { focus: _focus, ...print } = acted.print;
  return { result: { ...acted.result, stops }, print: { ...print, stops: stops.map(line) } };
};

const type: Handler = async (context, args) => {
  const kind = args[0] ?? "";
  if (!(kind in TEST_VALUES)) throw new UsageError(`"${kind}" is geen vaste testwaarde; kies uit: ${Object.keys(TEST_VALUES).join(", ")}`);
  const values = testValuesForRun(context.env.runDir, context.surface.guard.sender);
  const handle = await handleOrThrow(context);
  // A field with min, max, step, a length or a pattern gets a fixed value it accepts, so the form can get past it.
  const constraints = await readConstraints(handle);
  const value = constraints ? fittingTestValue(kind, values, constraints) : values[kind]!;
  const acted = await act(context, SETTLE_MS, () => handle.fill(value, { timeout: ACTION_TIMEOUT_MS }).catch((error: Error) => Promise.reject(actionError("invullen", error))));
  const reading = handle
    .evaluate((element) => {
      const input = element as HTMLInputElement;
      const labelledBy = (input.getAttribute("aria-labelledby") ?? "").split(/\s+/).map((id) => (id ? document.getElementById(id)?.textContent ?? "" : ""));
      const labels = [...(input.labels ?? [])].map((label) => label.textContent ?? "");
      const words = [input.getAttribute("name"), input.id, input.getAttribute("aria-label"), input.getAttribute("placeholder"), ...labelledBy, ...labels].filter(Boolean).join(" ");
      return { value: input.value ?? null, ariaInvalid: input.getAttribute("aria-invalid"), nativeInvalid: typeof input.checkValidity === "function" ? !input.checkValidity() : false, validationMessage: input.validationMessage || null, identity: { type: typeof input.type === "string" ? input.type : input.isContentEditable ? "contenteditable" : null, role: input.getAttribute("role"), autocomplete: input.getAttribute("autocomplete"), words } };
    });
  const read = await orNotMeasured("wat er na het invullen in het veld staat", reading);
  const field = measuredOr(read, null);
  const hint = field ? kindHintNl(kind, field.identity) : null;
  const { identity: _identity, ...state } = field ?? { identity: null };
  return { result: { ...acted.result, kind, entered: value, field: isNotMeasured(read) ? read : state, ...(hint ? { hint } : {}) }, print: { entered: value.slice(0, 40), ...(isNotMeasured(read) ? { notMeasured: read.reasonNl } : {}), ...(field?.ariaInvalid === "true" || field?.nativeInvalid ? { invalid: field.validationMessage ?? "aria-invalid" } : {}), ...(hint ? { hint } : {}), ...acted.print } };
};

/**
 * Choose an option of a native select, by the text a user sees or by its place in the list.
 * The options are those the page offers; nothing an agent makes up reaches the page.
 */
const select: Handler = async (context, args) => {
  const wanted = args.join(" ").trim();
  if (!wanted) throw new UsageError("select verwacht een ref en een optie: de zichtbare tekst, of #n voor de n-de optie");
  const handle = await handleOrThrow(context);
  const options = await handle.evaluate((element) => (element.localName === "select" ? [...(element as unknown as HTMLSelectElement).options].map((option) => ({ label: (option.label || option.textContent || "").replace(/\s+/g, " ").trim(), disabled: option.disabled })) : null));
  if (!options) {
    const target = needTarget(context);
    throw new UsageError(`dit is geen <select> maar een <${target.tag}>${target.role ? ` met rol ${target.role}` : ""}: een eigen keuzelijst bedien je met click en key (ArrowDown, ArrowUp, Enter, Escape)`);
  }
  const numbered = /^#(\d+)$/.exec(wanted);
  const index = numbered ? Number(numbered[1]) - 1 : options.findIndex((option) => option.label === wanted);
  const listed = options.map((option, at) => `#${at + 1} ${option.label}`).slice(0, 20).join(", ");
  if (index < 0 || index >= options.length) throw new UsageError(`geen optie "${wanted}"; de opties zijn: ${listed}`);
  if (options[index]!.disabled) throw new UsageError(`optie "${options[index]!.label}" is uitgeschakeld`);
  const acted = await act(context, SETTLE_MS, async () => {
    // A user who chooses has the list focused, by mouse and by keyboard. Without this what the page does on
    // focus does not happen, and the next Tab starts somewhere else.
    await handle.focus().then(() => handle.selectOption({ index }, { timeout: ACTION_TIMEOUT_MS })).catch((error: Error) => Promise.reject(actionError("kiezen", error)));
  });
  return { result: { ...acted.result, chosen: options[index]!.label, index: index + 1, options: options.map((option) => option.label) }, print: { chosen: options[index]!.label, ...acted.print } };
};

/** The one file an agent can choose in a form: small, harmless and saying it is a test file of loep. */
export const TEST_FILE = fileURLToPath(new URL("../../data/loep-testbestand.txt", import.meta.url));

/**
 * Choose the test file in a file field, as a user does with the file dialog, and report what the
 * form does with it. Nothing is sent: a form that uploads on change meets the same guard as every write.
 * The ref is the <input type="file"> itself, or a <label> of one, which is what a styled field often shows.
 */
const upload: Handler = async (context) => {
  const handle = await handleOrThrow(context);
  const field = await handle.evaluateHandle((element) => {
    const isFile = (node: Element | null | undefined): node is HTMLInputElement => node?.localName === "input" && (node as HTMLInputElement).type === "file";
    if (isFile(element)) return element;
    const control = element.localName === "label" ? (element as HTMLLabelElement).control : null;
    return isFile(control) ? control : null;
  });
  const input = field.asElement() as ElementHandle<HTMLInputElement> | null;
  if (!input) {
    const target = needTarget(context);
    throw new UsageError(`dit is geen bestandsveld maar een <${target.tag}>${target.role ? ` met rol ${target.role}` : ""}: upload verwacht een <input type="file"> of een <label> ervan; zoek het veld met find 'css:input[type=file]'`);
  }
  if (await input.evaluate((element) => element.disabled)) throw new UsageError("het bestandsveld is uitgeschakeld");
  const acted = await act(context, SETTLE_MS, async () => {
    // The file dialog opens from the field and gives focus back to it. A field that is not displayed takes none.
    await input.focus().then(() => input.setInputFiles(TEST_FILE, { timeout: ACTION_TIMEOUT_MS })).catch((error: Error) => Promise.reject(actionError("een bestand kiezen", error)));
  });
  const reading = input
    .evaluate((element) => ({
      files: [...(element.files ?? [])].map((file) => file.name),
      accept: element.getAttribute("accept"),
      ariaInvalid: element.getAttribute("aria-invalid"),
      nativeInvalid: !element.checkValidity(),
      validationMessage: element.validationMessage || null,
    }));
  const read = await orNotMeasured("of het veld het bestand houdt", reading);
  const state = measuredOr(read, null);
  const chosen = basename(TEST_FILE);
  return {
    result: { ...acted.result, file: chosen, field: read },
    print: {
      chosen,
      ...(isNotMeasured(read) ? { notMeasured: read.reasonNl } : {}),
      ...(state && state.files.length === 0 ? { kept: "nee: het veld heeft het bestand niet gehouden" } : {}),
      ...(state?.accept ? { accept: state.accept } : {}),
      ...(state?.ariaInvalid === "true" || state?.nativeInvalid ? { invalid: state.validationMessage ?? "aria-invalid" } : {}),
      ...acted.print,
    },
  };
};

const hover: Handler = async (context) => {
  const handle = await handleOrThrow(context);
  return act(context, 700, () => handle.hover({ timeout: ACTION_TIMEOUT_MS }).catch((error: Error) => Promise.reject(actionError("aanwijzen", error))));
};

type Point = { x: number; y: number };
type Box = Point & { width: number; height: number };

const MAX_GESTURE_PX = 4000;
const SWIPE_DIRECTIONS = ["left", "right", "up", "down"] as const;
const SWIPE_STEPS = 12;
const SWIPE_STEP_MS = 16;

/**
 * Perform a gesture on the element of the command as an act command does, with a picture of the
 * window before and after: what a gesture changes is often only to be seen, a next photo in a series.
 * `move` gets the box of the element in the window of its document, once it is brought into view, and
 * returns what it did: for the record, and the line the agent reads. Positions are in that window.
 */
async function gesture(context: Context, verb: string, move: (box: Box) => Promise<{ result: Record<string, unknown>; print: Record<string, unknown> }>): Promise<Outcome> {
  const { surface, images } = context;
  const handle = await handleOrThrow(context);
  const before = images.image("-before");
  const after = images.image("-after");
  let done: { result: Record<string, unknown>; print: Record<string, unknown> } | null = null;
  const acted = await act(context, SETTLE_MS, async () => {
    await handle.scrollIntoViewIfNeeded({ timeout: ACTION_TIMEOUT_MS }).catch(() => undefined);
    const box = await handle.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    });
    if (box.width < 1 || box.height < 1) throw new Error(`${verb} lukt niet: het element is niet zichtbaar`);
    await surface.top.page.screenshot({ path: before });
    done = await move(box);
  });
  await surface.top.page.screenshot({ path: after });
  const { result, print } = done!;
  return { result: { ...acted.result, ...result }, print: { ...print, imageBefore: images.relative(before), image: images.relative(after), ...acted.print } };
}

const round = (point: Point): Point => ({ x: Math.round(point.x), y: Math.round(point.y) });

/** How long a page gets between picking up and moving, and between moving and putting down: one that draws itself again adds its listeners a moment after the click. */
const CARRY_PAUSE_MS = 150;

/** How far the element moved over the page since `from`, in pixels. Null when it is gone, or when the window scrolled and a shift says nothing. */
async function shiftSince(handle: Awaited<ReturnType<typeof handleOrThrow>>, from: Place): Promise<Point | null | NotMeasured> {
  const now = await orDocumentGone("of het element meebewoog", placeOf(handle));
  if (now === null || isNotMeasured(now)) return now;
  return now.connected && now.scroll.join() === from.scroll.join() ? round({ x: now.x - from.x, y: now.y - from.y }) : null;
}

type Place = Point & { scroll: [number, number]; connected: boolean };
const placeOf = (handle: Awaited<ReturnType<typeof handleOrThrow>>): Promise<Place> =>
  handle.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return { x: rect.x, y: rect.y, scroll: [scrollX, scrollY] as [number, number], connected: element.isConnected };
  });
const shiftNl = (shift: Point | null | NotMeasured): string => (shift === null ? "onbekend: het element is vervangen of het venster scrolde" : isNotMeasured(shift) ? shift.reasonNl : shift.x === 0 && shift.y === 0 ? "nee" : `${shift.x}, ${shift.y} pixels`);

/**
 * Move an element with the mouse from its middle to an end, in one of two ways.
 * - `drag`: press, move in steps and let go.
 * - `carry`: click, move in the same steps with no button down, and click again. This is how a page
 *   lets you move something without dragging (2.5.7): a click picks it up, it follows the pointer, and
 *   a second click puts it down. A page that only needs to know where to, such as a slider that takes
 *   a click on its track, gets that from the second click.
 * The end is a shift in pixels (`drag <ref> 120 0`) or the middle of a second element (`drag <ref> --to <ref>`).
 * A step of the recipe keeps the shift, so a fresh page moves it just as far.
 */
const moveWith = (how: "drag" | "carry"): Handler => async (context, args, options) => {
  // The first click of a carry is an ordinary click on the element, and `click` refuses a control that logs out.
  if (how === "carry" && runLoginMark() && context.target && isLogout({ text: context.target.text })) throw new UsageError(LOGOUT_REFUSED_NL);
  const to = options.to !== undefined ? await otherElement(context, "--to", options.to) : null;
  const shift = args.map(Number);
  if (to && args.length > 0) throw new UsageError(`${how} verwacht een verschuiving of --to, niet allebei`);
  if (!to && (args.length !== 2 || !args.every((value) => /^[+-]?\d+$/.test(value)))) throw new UsageError(`${how} verwacht een ref en een verschuiving in pixels, naar rechts en naar beneden (${how} <ref> 120 0, ${how} <ref> -80 0), of een tweede element: ${how} <ref> --to <ref>`);
  if (shift.some((value) => Math.abs(value) > MAX_GESTURE_PX)) throw new UsageError(`een verschuiving is hooguit ${MAX_GESTURE_PX} pixels`);
  const { page } = context.surface;
  const handle = await handleOrThrow(context);
  let step: string[] = [];
  let from: Place | null = null;
  const outcome = await gesture(context, how === "drag" ? "slepen" : "verplaatsen zonder slepen", async (box) => {
    from = await placeOf(handle);
    const start = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const end = to
      ? await (async () => {
          const handle = await handleForRef(page, to.ref);
          if (!handle) throw new Error("--to: het element is van de pagina verdwenen");
          const rect = await handle.evaluate((element) => element.getBoundingClientRect().toJSON() as Box);
          return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
        })()
      : { x: start.x + shift[0]!, y: start.y + shift[1]! };
    const distance = Math.hypot(end.x - start.x, end.y - start.y);
    const steps = Math.max(5, Math.min(30, Math.round(distance / 10)));
    const moved = round({ x: end.x - start.x, y: end.y - start.y });
    step = [String(moved.x), String(moved.y)];
    const result = { from: round(start), to: round(end), dx: moved.x, dy: moved.y, steps };
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    if (how === "drag") {
      await page.mouse.move(end.x, end.y, { steps });
      await page.mouse.up();
      return { result, print: { dragged: `${moved.x}, ${moved.y} pixels in ${steps} stappen` } };
    }
    await page.mouse.up();
    await page.waitForTimeout(CARRY_PAUSE_MS);
    await page.mouse.move(end.x, end.y, { steps });
    await page.waitForTimeout(CARRY_PAUSE_MS);
    const followed = await shiftSince(handle, from);
    await page.mouse.click(end.x, end.y);
    return { result: { ...result, followed }, print: { carried: `klik, ${moved.x}, ${moved.y} pixels in ${steps} stappen zonder knop, klik`, followedPointer: shiftNl(followed) } };
  });
  const elementMoved = await shiftSince(handle, from!);
  const print: Record<string, unknown> = { ...outcome.print, elementMoved: shiftNl(elementMoved) };
  // No text changed, but the element stands elsewhere: that is a change, and the answer may not deny it. Where that is not known, it does not say that nothing changed either.
  if (elementMoved === null || isNotMeasured(elementMoved) || elementMoved.x !== 0 || elementMoved.y !== 0) delete print.changed;
  const told = { ...outcome, result: { ...(outcome.result as Record<string, unknown>), elementMoved }, print };
  return to ? { ...told, step: { args: step, options: Object.fromEntries(Object.entries(options).filter(([name]) => name !== "to")) } } : told;
};
const drag = moveWith("drag");
const carry = moveWith("carry");

/**
 * Swipe over an element with one finger: a touch on the element that moves in a direction and is
 * let go, as the browser gets it from a touch screen. A page gets touch events and pointer events
 * of the kind touch, and whichever it listens to it hears; mouse events do not come.
 */
const swipe: Handler = async (context, args) => {
  const direction = args[0] as (typeof SWIPE_DIRECTIONS)[number];
  if (!SWIPE_DIRECTIONS.includes(direction)) throw new UsageError("swipe verwacht een ref en een richting: left, right, up of down");
  const { page, top } = context.surface;
  const tab = top.page;
  const cdp = await tab.context().newCDPSession(tab);
  try {
    return await gesture(context, "vegen", async (box) => {
      const viewport = page.viewportSize() ?? { width: 1280, height: 800 };
      const across = direction === "left" || direction === "right";
      const sign = direction === "left" || direction === "up" ? -1 : 1;
      // The finger lands on the element and travels most of its length, at least 80 pixels, so that a page that wants a long swipe gets one; all within the window, where a finger can be.
      const size = across ? box.width : box.height;
      const span = Math.max(80, size * 0.6);
      const centre = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      const limit = across ? viewport.width : viewport.height;
      const at = (value: number): Point => {
        const along = Math.min(limit - 2, Math.max(2, value));
        return across ? { x: along, y: centre.y } : { x: centre.x, y: along };
      };
      const landing = (across ? centre.x : centre.y) - sign * Math.min(span / 2, Math.max(0, size / 2 - 4));
      const start = at(landing);
      const end = at(landing + sign * span);
      const touch = async (type: "touchStart" | "touchMove" | "touchEnd", point: Point | null): Promise<void> => {
        const at = point ? await tabPoint(page, point.x, point.y) : null;
        await cdp.send("Input.dispatchTouchEvent", { type, touchPoints: at ? [{ x: at[0], y: at[1], id: 1, radiusX: 4, radiusY: 4, force: 1 }] : [] });
      };
      await touch("touchStart", start);
      for (let index = 1; index <= SWIPE_STEPS; index++) {
        await tab.waitForTimeout(SWIPE_STEP_MS);
        await touch("touchMove", { x: start.x + ((end.x - start.x) * index) / SWIPE_STEPS, y: start.y + ((end.y - start.y) * index) / SWIPE_STEPS });
      }
      await touch("touchEnd", null);
      const length = Math.round(Math.hypot(end.x - start.x, end.y - start.y));
      return { result: { direction, from: round(start), to: round(end), length, steps: SWIPE_STEPS }, print: { swiped: `${direction}, ${length} pixels` } };
    });
  } finally {
    await cdp.detach().catch(() => undefined);
  }
};

const scroll: Handler = async (context, args) => {
  const { page } = context.surface;
  const where = args[0] ?? "";
  /** The boxes this command moved and a visitor cannot: a script can move what `overflow: hidden` holds still. */
  let held: string[] = [];
  if (context.target) {
    const handle = await handleOrThrow(context);
    held = await handle.evaluate((element) => {
      const around: Element[] = [];
      for (let current: Node | null = element; current; current = (current as Element).assignedSlot ?? current.parentNode ?? (current as ShadowRoot).host ?? null) if (current instanceof Element && current !== element) around.push(current);
      const before = around.map((box) => [box.scrollLeft, box.scrollTop]);
      element.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
      // The root scrolls the window, and the body speaks for it as long as the root says nothing.
      const overflow = (box: Element): [string, string] => {
        const own = getComputedStyle(box);
        const speaks = box === document.documentElement && own.overflowX === "visible" && own.overflowY === "visible" && document.body ? getComputedStyle(document.body) : own;
        return [speaks.overflowX, speaks.overflowY];
      };
      const still = (value: string): boolean => value === "hidden" || value === "clip";
      return around.flatMap((box, index) => {
        const [across, down] = overflow(box);
        const [left, top] = before[index]!;
        const axes = [...(box.scrollLeft !== left && still(across) ? ["opzij"] : []), ...(box.scrollTop !== top && still(down) ? ["omhoog of omlaag"] : [])];
        return axes.length > 0 ? [`${box.localName}${box.id ? `#${box.id}` : ""} (${axes.join(" en ")})`] : [];
      });
    });
  } else if (where === "top" || where === "bottom") {
    await page.evaluate((to) => window.scrollTo({ top: to === "top" ? 0 : document.documentElement.scrollHeight, behavior: "instant" }), where);
  } else if (where === "down" || where === "up" || /^[+-]\d+$/.test(where)) {
    await page.evaluate((by) => window.scrollBy({ top: by === "down" ? innerHeight - 100 : by === "up" ? 100 - innerHeight : Number(by), behavior: "instant" }), where);
  } else throw new UsageError("scroll verwacht een ref, css:<selector>, top, bottom, down, up of een afstand met teken (+400 of -400)");
  await page.waitForTimeout(150);
  const facts = await pageFacts(context.surface);
  const result = { scroll: facts?.scroll ?? null, pageHeight: facts?.pageHeight ?? null, viewport: facts?.viewport ?? null, ...(held.length > 0 ? { movedHeldStill: held } : {}) };
  return { result, print: { ...(held.length > 0 ? { movedHeldStill: `${held.join(", ")}: dit kapt af en schuift niet voor een bezoeker, alleen voor een script. Dat het onderdeel nu in beeld staat, zegt dus niet dat de pagina schuift of dat een bezoeker het zo bereikt` } : {}), window: facts ? `${facts.scroll[1]}-${facts.scroll[1] + facts.viewport.height} van ${facts.pageHeight}` : null } };
};

const back: Handler = async (context) => {
  const { page } = context.surface;
  // The empty page a browser starts on is in the history too; going back to it would only lose the page.
  const possible = await page.evaluate(() => ((window as unknown as { navigation?: { currentEntry: { index: number } | null } }).navigation?.currentEntry?.index ?? 0) > 0);
  if (!possible) throw new Error("er is geen vorige pagina");
  return act(context, SETTLE_MS, async () => void (await page.goBack({ waitUntil: "load" })));
};

/** Internal step of a recipe: go on to another page in the same browser context, so cookies and storage stay. Not a command of its own. */
const goto: Handler = async (context, args) => {
  const { surface, env } = context;
  await env.politeness.before(args[0]!);
  const response = await gotoEnd(surface.page, args[0]!, { waitUntil: "load" });
  // A navigation that a firewall refused is no page of the site: the response listener noted the blockade as the answer came in.
  const refused = env.blockade?.refuses(args[0]!);
  if (refused?.reason === "refused") throw new OriginBlocked(args[0]!, refused);
  await settlePage(surface.page);
  const facts = await pageFacts(surface);
  const result = { status: response?.status() ?? null, url: facts?.url ?? null, title: facts?.title ?? null };
  return { result, print: result };
};

const STATE_PROPERTIES = ["expanded", "checked", "selected", "pressed", "disabled", "required", "invalid", "invalidBy", "modal", "haspopup"];

function axStates(info: AxInfo | null): string[] {
  if (!info) return [];
  return STATE_PROPERTIES.filter((name) => name in info.properties && !(["invalid", "haspopup"].includes(name) && String(info.properties[name]) === "false") && !(["disabled", "required", "modal"].includes(name) && info.properties[name] === false)).map((name) => `${name}=${String(info.properties[name])}`);
}

interface OutlineItem {
  ref: number;
  /** Number of the frame element this element sits in, when it sits in an embedded frame. */
  frame?: number;
  /** For a frame element: how far its document starts inside its box, and what could be read of it. */
  inset?: [number, number];
  /** For a frame element: how many pixels of the tab one pixel of its document takes across and down, under a CSS zoom or scale around it. */
  scale?: [number, number];
  address?: string;
  unread?: boolean;
  /** For a frame element: how many parts of its document stand outside what its own window shows, and how many of those a visitor cannot scroll to. `--full` shows neither. */
  outsideFrame?: number;
  outOfReach?: number;
  /** The frame does not let a visitor scroll in it (`scrolling="no"`). */
  fixedFrame?: boolean;
  reg?: number;
  kind: string;
  tag: string;
  role: string | null;
  text: string;
  path: string[];
  region: string | null;
  box: { x: number; y: number; width: number; height: number };
  level?: number | null;
  alt?: string | null;
  type?: string;
  value?: string;
  coveredBy?: string;
  /** Scrolled out of a box around it, or cut off by one: not covered, and not in sight. */
  outOfBox?: "scrolls" | "cuts";
  ax?: AxInfo | null;
}

interface Outline {
  items: OutlineItem[];
  notShown: number;
  outsideWindow: number;
  /** Of those outside the window: how many stand where a visitor cannot scroll to. */
  outOfReach: number;
  behindDialog: number;
  modal: number | null;
  focus: number | null;
}

function outlineLine(item: OutlineItem): string {
  const role = item.ax?.role && !["generic", "none", "presentation"].includes(item.ax.role) ? item.ax.role : (item.role ?? item.tag);
  const name = item.ax?.name?.trim() ?? "";
  const notes = [...axStates(item.ax ?? null)];
  if (item.kind === "clickable") notes.push("klikbaar, geen bedieningselement");
  if (item.kind === "image") notes.push(item.alt === null ? "geen alt" : `alt="${(item.alt ?? "").slice(0, 30)}"`);
  if (item.ax?.ignored) notes.push("verborgen voor hulptechnologie");
  if (item.value) notes.push(`waarde="${item.value}"`);
  if (item.coveredBy) notes.push(`bedekt door ${item.coveredBy}`);
  if (item.outOfBox) notes.push(item.outOfBox === "scrolls" ? "niet in beeld: verder in een onderdeel dat scrolt" : "niet in beeld: afgekapt door een onderdeel eromheen");
  if (item.frame !== undefined) notes.push(`in venster ${item.frame}`);
  if (item.address) notes.push(`venster van ${item.address.slice(0, 60)}`);
  if (item.unread) notes.push("inhoud van het venster niet te lezen");
  const reachable = (item.outsideFrame ?? 0) - (item.outOfReach ?? 0);
  if (reachable > 0) notes.push(`nog ${reachable} buiten beeld in dit venster, te bereiken door erin te scrollen: zoek met find, dan scroll <ref>`);
  if (item.outOfReach) notes.push(`${item.outOfReach} buiten beeld in dit venster waar een bezoeker niet heen kan scrollen`);
  const label = name ? name.slice(0, 60) : item.text ? `(geen naam; tekst: ${item.text.slice(0, 40)})` : "(geen naam)";
  return `${item.ref} ${role}${item.kind === "heading" && item.level ? item.level : ""}: ${label}${notes.length > 0 ? ` [${notes.join(", ")}]` : ""}`;
}

const DEFAULT_MARKS = 80;
/** The ways of seeing that Chromium can emulate. */
const VISION_TYPES = ["achromatopsia", "deuteranopia", "protanopia", "tritanopia", "blurredVision", "reducedContrast"];
const MAX_MARKS = 200;

/**
 * The outline of one document with, right after each embedded frame, what that frame shows in
 * its own window, placed where the frame stands. Inside a frame the numbers are for what its
 * window shows; the rest of its document is reached with find and scroll.
 */
async function outlineOf(surface: Surface, options: { full: boolean; max: number }): Promise<Outline> {
  const doc = await syncRefs(surface);
  const outline = await tgs<Outline>(surface, "outline", options);
  const cdp = await surface.page.context().newCDPSession(surface.page);
  for (const item of outline.items) {
    item.ax = await axInfo(cdp, item.reg!);
    delete item.reg;
  }
  await cdp.detach();
  if (doc) remember(surface, doc, outline.items);
  const items: OutlineItem[] = [];
  for (const item of outline.items) {
    const [left, top] = item.inset ?? [0, 0];
    const [across, down] = item.scale ?? [1, 1];
    delete item.inset;
    delete item.scale;
    items.push(item);
    if (item.kind !== "frame") continue;
    const inner = await enter(surface, item.path).catch(() => null); // empty: the row says `unread`
    if (!inner) {
      item.unread = true;
      continue;
    }
    item.address = inner.frame!.url;
    const nested = await outlineOf(inner, { ...options, full: false });
    for (const child of nested.items) items.push({ ...child, frame: child.frame ?? item.ref, box: { x: item.box.x + (left + child.box.x) * across, y: item.box.y + (top + child.box.y) * down, width: child.box.width * across, height: child.box.height * down } });
    outline.notShown += nested.notShown;
    if (nested.outsideWindow > 0) {
      item.outsideFrame = nested.outsideWindow;
      item.outOfReach = item.fixedFrame ? nested.outsideWindow : nested.outOfReach;
    }
    delete item.fixedFrame;
    outline.behindDialog += nested.behindDialog;
  }
  return { ...outline, items };
}

const look: Handler = async (context, _args, options) => {
  const { surface, images } = context;
  const { page } = surface;
  const full = options.full === true;
  const max = numberOption(options, "max", DEFAULT_MARKS, MAX_MARKS);
  const outline = await outlineOf(surface, { full, max });
  if (!full) {
    // What a frame shows in its own window can still lie outside the window of the tab.
    const viewport = page.viewportSize() ?? { width: 1280, height: 800 };
    const shown = outline.items.filter((item) => item.frame === undefined || (item.box.x + item.box.width > 0 && item.box.y + item.box.height > 0 && item.box.x < viewport.width && item.box.y < viewport.height));
    outline.outsideWindow += outline.items.length - shown.length;
    outline.items = shown;
  }
  outline.notShown += Math.max(0, outline.items.length - max);
  outline.items = outline.items.slice(0, max);
  // Chromium can paint a page the way someone with a colour vision deficiency sees it; the page itself is not touched.
  const vision = typeof options.vision === "string" ? options.vision : null;
  if (vision && !VISION_TYPES.includes(vision)) throw new UsageError(`--vision is een van: ${VISION_TYPES.join(", ")}`);
  const emulation = vision ? await page.context().newCDPSession(page) : null;
  if (emulation) await emulation.send("Emulation.setEmulatedVisionDeficiency", { type: vision as "deuteranopia" });
  let picture: PNG;
  try {
    picture = PNG.sync.read(await page.screenshot({ fullPage: full, animations: "disabled" }));
  } finally {
    if (emulation) {
      await emulation.send("Emulation.setEmulatedVisionDeficiency", { type: "none" }).catch(() => undefined);
      await emulation.detach().catch(() => undefined);
    }
  }
  const marks: Mark[] = outline.items.map((item) => ({ label: String(item.ref), box: item.box, colour: MARK_COLOURS[item.kind] ?? MARK_COLOURS.control!, frame: item.kind === "control" || item.kind === "clickable" ? 2 : 1 }));
  // Without marks the picture shows the page as it is, for when a number would sit on what has to be read.
  if (options.plain !== true) drawMarks(picture, marks);
  const path = images.image();
  await writeFile(path, PNG.sync.write(picture));
  const facts = await pageFacts(surface);
  outline.focus = facts?.focus?.ref ?? null;
  const { focus: focusRef, modal: modalRef, ...listed } = outline;
  const result = { full, ...(vision ? { vision } : {}), ...(options.plain === true ? { plain: true } : {}), ...listed, focusRef, modalRef, window: facts ? { scroll: facts.scroll, viewport: facts.viewport, pageHeight: facts.pageHeight } : null };
  const more = [
    outline.notShown > 0 ? `${outline.notShown} meer in beeld dan genummerd (--max)` : null,
    outline.outsideWindow > 0 ? `${outline.outsideWindow} buiten het venster (scroll of --full)` : null,
    outline.behindDialog > 0 ? `${outline.behindDialog} achter het open venster` : null,
  ].filter(Boolean);
  return {
    result,
    print: {
      url: facts?.url,
      title: facts?.title,
      window: facts ? `${facts.scroll[1]}-${facts.scroll[1] + facts.viewport.height} van ${facts.pageHeight}` : null,
      image: images.relative(path),
      ...(vision ? { vision } : {}),
      ...(outline.focus ? { focus: outline.focus } : {}),
      outline: outline.items.map(outlineLine),
      ...(more.length > 0 ? { more } : {}),
    },
  };
};

/** The longest side a piece of an element is enlarged to, in pixels of its picture, and the most times it is enlarged. */
const ENLARGED = { side: 1000, times: 8 } as const;

/**
 * A piece of an element, drawn again at a larger scale. A drawing or photo that is only small on the
 * page is misread at its own size: two agents read one and the same picture differently, and one of
 * them turned an approval around on it. The picture has no place in a report: it has its own scale.
 */
async function enlargedPiece(context: Context, target: TargetInfo, at: string | boolean): Promise<Outcome> {
  const { surface: { page }, images } = context;
  const piece = pointedBox(at, target.box);
  const viewport = page.viewportSize()!;
  if (piece.width > viewport.width || piece.height > viewport.height) throw new UsageError(`--at: het kader is groter dan het venster van ${viewport.width} bij ${viewport.height} pixels; kies een kleiner kader`);
  const placed = await page.evaluate(({ ref, piece }) => {
    const element = (window as unknown as { __loeps: { get: (ref: number) => HTMLElement | null } }).__loeps.get(ref)!;
    const original = [window.scrollX, window.scrollY] as [number, number];
    const outside = (): DOMRect | null => {
      const rect = element.getBoundingClientRect();
      const [left, top] = [rect.left + piece.x, rect.top + piece.y];
      return left < 0 || top < 0 || left + piece.width > innerWidth || top + piece.height > innerHeight ? rect : null;
    };
    if (outside()) element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    // An element larger than the window: the piece itself goes to the middle.
    const rect = outside();
    if (rect) window.scrollBy({ left: rect.left + piece.x + piece.width / 2 - innerWidth / 2, top: rect.top + piece.y + piece.height / 2 - innerHeight / 2, behavior: "instant" });
    const now = element.getBoundingClientRect();
    return { original, x: now.x + piece.x, y: now.y + piece.y };
  }, { ref: target.ref, piece });
  const scale = Math.max(1, Math.min(ENLARGED.times, ENLARGED.side / Math.max(piece.width, piece.height)));
  const path = images.image();
  const drawn = await drawnPicture(page, { x: placed.x, y: placed.y, width: piece.width, height: piece.height }, scale);
  await writeFile(path, PNG.sync.write(drawn));
  await page.evaluate(([left, top]) => window.scrollTo({ left: left!, top: top!, behavior: "instant" }), placed.original);
  const times = Math.round((drawn.width / piece.width) * 10) / 10;
  return { result: { box: target.box, at: piece, times }, print: { image: images.relative(path), at: `${piece.x},${piece.y},${piece.width},${piece.height}`, times, size: `${drawn.width}x${drawn.height}` } };
}

const crop: Handler = async (context, _args, options) => {
  const { surface, images } = context;
  const { page } = surface;
  const target = needTarget(context);
  if (options.at !== undefined) return enlargedPiece(context, target, options.at);
  const margin = numberOption(options, "margin", 16, 200);
  const viewport = page.viewportSize()!;
  const path = images.image();
  const fits = target.box.width + 2 * margin <= viewport.width && target.box.height + 2 * margin <= viewport.height;
  if (!fits) {
    // Larger than the window: cut it out of a picture of the whole page.
    const clip = { x: Math.max(0, target.box.x - margin), y: Math.max(0, target.box.y - margin), width: target.box.width + 2 * margin, height: target.box.height + 2 * margin };
    const picture = await regionScreenshot(page, clip, { path });
    return { result: { box: target.box, margin, fullPage: true, inImage: inPicture(target.box, clip, picture) }, print: { image: images.relative(path), size: `${target.box.width}x${target.box.height}` } };
  }
  const placed = await page.evaluate((ref) => {
    const element = (window as unknown as { __loeps: { get: (ref: number) => HTMLElement | null } }).__loeps.get(ref)!;
    const original = [window.scrollX, window.scrollY] as [number, number];
    const rect = element.getBoundingClientRect();
    if (rect.bottom > innerHeight || rect.top < 0 || rect.right > innerWidth || rect.left < 0) element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    const now = element.getBoundingClientRect();
    return { original, box: { x: now.x, y: now.y, width: now.width, height: now.height } };
  }, target.ref);
  const x = Math.max(0, Math.floor(placed.box.x - margin));
  const y = Math.max(0, Math.floor(placed.box.y - margin));
  const clip = { x, y, width: Math.max(1, Math.min(viewport.width, Math.ceil(placed.box.x + placed.box.width + margin)) - x), height: Math.max(1, Math.min(viewport.height, Math.ceil(placed.box.y + placed.box.height + margin)) - y) };
  const picture = await page.screenshot({ path, clip, animations: "disabled" });
  await page.evaluate(([left, top]) => window.scrollTo({ left: left!, top: top!, behavior: "instant" }), placed.original);
  return { result: { box: target.box, margin, fullPage: false, inImage: inPicture(placed.box, clip, picture) }, print: { image: images.relative(path), size: `${target.box.width}x${target.box.height}` } };
};

/**
 * Where the element lies in the picture a crop made, in the pixels of that picture: the box and
 * the clip are in CSS pixels, the picture may be made at a larger scale. A report cuts its piece
 * for a finding from this, and outlines the element (see `findingCutout`).
 */
function inPicture(box: Box, clip: Box, picture: Buffer): Box {
  const scale = picture.length >= 24 ? picture.readUInt32BE(16) / clip.width : 1;
  return { x: Math.round((box.x - clip.x) * scale), y: Math.round((box.y - clip.y) * scale), width: Math.round(box.width * scale), height: Math.round(box.height * scale) };
}

const ax: Handler = async (context) => {
  const { page } = context.surface;
  const reg = await tgs<number>(context.surface, "toRegistry", needTarget(context).ref);
  const cdp = await page.context().newCDPSession(page);
  const info = await axInfo(cdp, reg);
  await cdp.detach();
  if (!info) throw new Error("de browser gaf geen toegankelijkheidsinformatie voor dit element");
  return { result: info, print: { role: info.role, name: info.name, ...(info.description ? { description: info.description } : {}), ...(info.ignored ? { ignored: true } : {}), states: info.properties, ...(info.properties["invalidBy"] === "browser" ? { invalidNote: INVALID_BY_BROWSER_NL } : {}) } };
};

/** Values that say nothing: left out of the printed summary when the agent did not ask for a property by name. */
const PLAIN_VALUES = new Set(["none", "normal", "auto", "0px", "visible", "static", "start", "rgba(0, 0, 0, 0)", "0", "1", "row", "clip", ""]);

const style: Handler = async (context, args) => {
  // Properties may be given with commas or as separate words: "color,background-color" or "color background-color".
  const properties = args.flatMap((argument) => argument.split(",")).map((name) => name.trim()).filter(Boolean);
  const found = await tgs<{ values: Record<string, string>; generated: Record<string, string>; matchesFocusVisible: boolean; matchesHover: boolean }>(context.surface, "style", needTarget(context).ref, properties);
  const shown = properties.length > 0 ? found.values : Object.fromEntries(Object.entries(found.values).filter(([, value]) => !PLAIN_VALUES.has(value)));
  return { result: found, print: { style: shown, ...(Object.keys(found.generated).length > 0 ? { generated: found.generated } : {}), ...(found.matchesFocusVisible ? { focusVisible: true } : {}), ...(found.matchesHover ? { hover: true } : {}) } };
};

const html: Handler = async (context, _args, options) => {
  const found = await tgs<{ length: number; html: string; truncated: boolean; shadowRoot: string | null }>(context.surface, "html", needTarget(context).ref, numberOption(options, "max", 1200, 6000));
  return { result: found, print: { html: found.html, ...(found.truncated ? { truncated: `${found.length} tekens in totaal (--max)` } : {}), ...(found.shadowRoot ? { shadowRoot: found.shadowRoot } : {}) } };
};

/**
 * Every timer of a second or more on the page as the session has it now, also the ones a step
 * just started (after sending a form), with what each did: the waiting ones are set off, the
 * shortest first, and the rule of the dossier says which can be a time limit (2.2.1). That changes
 * the page, so it is a step: open the state again before going on with something else.
 */
const timers: Handler = async (context) => {
  const probe = await timeLimits(context.surface.page);
  const seconds = (ms: number): number => Math.round(ms / 100) / 10;
  const rows = probe.timers.map((timer) => ({ ...timerNl(timer), startedAfterSeconds: seconds(timer.startedAtMs) }));
  const limits = rows.filter((row) => row.limit === "kan een tijdslimiet zijn").length;
  return {
    result: { measuredAfterSeconds: seconds(probe.elapsedMs), timers: rows, metaRefresh: probe.metaRefresh, shortTimeouts: probe.shortTimeouts, fieldsFilledBeforeFiring: probe.fieldsFilledBeforeFiring },
    print: {
      timers:
        rows.length === 0
          ? "geen timer van een seconde of langer sinds het laden"
          : rows.map((row) => `${row.kind} van ${seconds(row.delayMs)} s, gestart ${row.startedAfterSeconds} s na het laden: ${row.wentOff.replace("aan het eind van de meting", "nu")}; ${row.whatHappenedNl.join(", ")}. ${row.limit}: ${row.whyNl}`),
      ...(probe.metaRefresh.length > 0 ? { metaRefresh: probe.metaRefresh.map((entry) => `${entry.content}${entry.seconds !== null ? ` (${entry.seconds} s)` : ""}`) } : {}),
      conclusion: limits === 0 ? "geen timer die een tijdslimiet kan zijn" : `${limits} ${limits === 1 ? "timer die een tijdslimiet kan zijn" : "timers die een tijdslimiet kunnen zijn"}`,
      note: `gemeten ${seconds(probe.elapsedMs)} s na het laden; wat nog niet was afgegaan, is nu afgegaan en de pagina is daardoor veranderd: open de toestand opnieuw voor een volgende meting`,
    },
  };
};

const find: Handler = async (context, args, options) => {
  const query = args.join(" ").trim();
  if (!query) throw new UsageError("find verwacht een tekst, of role:<rol>, tag:<naam> of css:<selector>");
  const prefixed = /^(role|tag|css):(.*)$/s.exec(query);
  if (prefixed && prefixed[1] !== "css" && !prefixed[2]!.trim()) throw new UsageError(`find ${prefixed[1]}: verwacht een ${prefixed[1] === "role" ? "rol, zoals role:button" : "naam, zoals tag:img"}`);
  const found = await findOnPage(context.surface, prefixed ? prefixed[1]! : "text", prefixed ? prefixed[2]!.trim() : query, numberOption(options, "max", 20, 60)).catch((error: Error) => {
    throw new UsageError(prefixed?.[1] === "css" ? `ongeldige selector: ${error.message.split("\n")[0]}` : error.message.split("\n")[0]);
  });
  // Nothing found for a role that does not exist reads as "there is none of these on the page".
  const unknownRole = prefixed?.[1] === "role" && found.total === 0 && !isAriaRole(prefixed[2]!) ? prefixed[2]!.trim() : null;
  return {
    result: found,
    print: { total: found.total, ...(found.hidden > 0 ? { hidden: found.hidden } : {}), found: found.items.map((item) => `${brief(item)}${item.visible ? "" : " [verborgen]"}${inFrame(item)}`), ...(found.total > found.items.length ? { more: `${found.total - found.items.length} niet getoond (--max)` } : {}), ...(found.notSearched ? { notSearched: found.notSearched } : {}), ...(unknownRole !== null ? { note: `"${unknownRole}" is geen rol uit ARIA: dat er niets is gevonden, zegt alleen dat geen element die rol in de code heeft` } : {}) },
  };
};

/**
 * Give the result of a measuring command the shape that can hold several methods side by
 * side. Today each has one, made by this toolbox in this browser.
 */
function oneMethod(method: string, run: Handler): Handler {
  return async (context, args, options) => {
    const outcome = await run(context, args, options);
    const measured = measuredBy([{ method, implementation: "loep", version: `${TOOLBOX_VERSION} chromium ${context.env.browser.version()}`, result: outcome.result }]);
    return { result: measured, print: { ...outcome.print, methods: agreementLine(measured) } };
  };
}

const MAX_TEXT_PRINTED = 8;

const contrast: Handler = async (context) => {
  const measured = await elementContrast(context.surface.page, needTarget(context).path);
  if (!measured) throw new Error("het element is van de pagina verdwenen");
  // Pieces of text with the same colours and size are one line in the summary; the lowest ratio comes first.
  const groups = new Map<string, { entry: ContrastMeasurement; count: number }>();
  for (const entry of measured.text) {
    const key = [entry.foreground, entry.background, entry.ratio, entry.required, entry.outcome, entry.reason].join("|");
    const group = groups.get(key);
    if (group) group.count++;
    else groups.set(key, { entry, count: 1 });
  }
  const text = [...groups.values()]
    .sort((a, b) => (a.entry.ratio ?? 99) - (b.entry.ratio ?? 99))
    .slice(0, MAX_TEXT_PRINTED)
    .map(({ entry, count }) => ({ text: entry.text.slice(0, 30), fg: entry.foreground, bg: entry.background, ratio: entry.ratio, required: entry.required, outcome: entry.outcome, ...(entry.reason ? { reason: entry.reason } : {}), ...(count > 1 ? { pieces: count } : {}) }));
  const control = measured.control ? { outside: measured.control.outside, edge: measured.control.edge, fill: measured.control.fill, edgeRatio: measured.control.edgeRatio, fillRatio: measured.control.fillRatio, outcome: measured.control.outcome, ...(measured.control.enclosedBy ? { enclosedBy: measured.control.enclosedBy } : {}), ...(measured.control.reason ? { reason: measured.control.reason } : {}), ...(measured.control.thumb ? { thumb: `${measured.control.thumb.where}: ${measured.control.thumb.found}`, thumbBox: measured.control.thumb.box, adjacent: measured.control.thumb.adjacent.map((entry) => `${entry.colour} (${Math.round(entry.share * 100)}% van de rand): rand ${entry.edgeRatio}, midden ${entry.fillRatio}`) } : {}) } : null;
  const graphic = measured.graphic ? { fg: measured.graphic.foreground, bg: measured.graphic.background, ratio: measured.graphic.ratio, outcome: measured.graphic.outcome } : null;
  // Shapes with the same colours are one line: a diagram has many lines of one grey.
  const shapeGroups = new Map<string, { entry: (typeof measured.shapes)[number]; count: number }>();
  for (const entry of measured.shapes) {
    const key = [entry.part, entry.foreground, entry.background, entry.ratio, entry.outcome, entry.reason].join("|");
    const group = shapeGroups.get(key);
    if (group) group.count++;
    else shapeGroups.set(key, { entry, count: 1 });
  }
  const shapes = [...shapeGroups.values()]
    .sort((a, b) => (a.entry.ratio ?? Infinity) - (b.entry.ratio ?? Infinity))
    .slice(0, MAX_TEXT_PRINTED)
    .map(({ entry, count }) => ({ part: entry.part, fg: entry.foreground, bg: entry.background, ratio: entry.ratio, outcome: entry.outcome, ...(entry.dashed ? { dashed: true } : {}), ...(entry.reason ? { reason: entry.reason } : {}), shapes: count, first: entry.where.split(" > ").slice(-2).join(" > ") }));
  return { result: measured, print: { text, ...(groups.size > MAX_TEXT_PRINTED ? { moreText: groups.size - MAX_TEXT_PRINTED } : {}), ...(control ? { control } : {}), ...(graphic ? { graphic } : {}), ...(shapes.length > 0 ? { shapes } : {}), ...(shapeGroups.size > MAX_TEXT_PRINTED ? { moreShapes: shapeGroups.size - MAX_TEXT_PRINTED } : {}) } };
};

const focus: Handler = async (context) => {
  const { surface, images } = context;
  const focused = images.image();
  const measured = await focusIndicatorOf(surface.page, needTarget(context).path, { focused, unfocused: images.image("-unfocused") });
  if (!measured) throw new Error("het element is van de pagina verdwenen");
  return {
    result: measured,
    print: {
      focusable: measured.focusable,
      ...(measured.focusable
        ? {
            focusVisible: measured.focusVisible,
            outline: measured.outline,
            ...(measured.boxShadow !== "none" ? { boxShadow: measured.boxShadow } : {}),
            styleChanges: measured.styleChanges,
            pixelShare: measured.focusPixelShare === null ? null : Math.round(measured.focusPixelShare * 10000) / 10000,
            indicator: measured.indicatorColour ? `${measured.indicatorColour} over ${measured.indicatorOver}` : null,
            indicatorRatio: measured.indicatorRatio,
            ...(measured.indicatorOn ? { indicatorOn: measured.indicatorOn } : {}),
            ...(measured.coveredBy ? { coveredBy: measured.coveredBy.join(" >>> ") } : {}),
            ...(measured.clipVerified ? { image: images.relative(focused) } : {}),
          }
        : {}),
      ...(measured.focusNotMeasured ? { notMeasured: measured.focusNotMeasured } : {}),
    },
  };
};

const target: Handler = async (context) => {
  const element = needTarget(context);
  const measured = await targetSize(context.surface.page, element.path);
  if (!measured) {
    const result = { control: false, box: element.box };
    return { result, print: { control: false, size: `${element.box.width}x${element.box.height}`, note: "geen zichtbaar, ingeschakeld bedieningselement: de eis voor doelgrootte geldt hier niet" } };
  }
  return { result: measured, print: { size: `${measured.width}x${measured.height}`, largeEnough: measured.largeEnough, ...(measured.inlineInText ? { inlineInText: true } : {}), ...(measured.covered ? { covered: "er ligt iets anders over het hele element: het is nu niet te bedienen en telt hier niet als doel" } : {}), ...(measured.tooCloseTo ? { tooCloseTo: `${measured.tooCloseTo.tag}: ${measured.tooCloseTo.text} (${measured.tooCloseTo.distance}px)` } : {}), ...(measured.clearsWhenScrolled ? { roomAfterScrolling: clearsWhenScrolledNl(measured.clearsWhenScrolled) } : {}), nearest: measured.nearest ? `${measured.nearest.tag}: ${measured.nearest.text} (${measured.nearest.gap}px)` : null } };
};

const MAX_LISTED = 5;
const where = (element: { tag: string; text: string }): string => `${element.tag}: ${element.text.slice(0, 40)}`;

/** What an answer says about text over text: how many places and the first few. Nothing found is said too, so that it is not taken for "not measured". */
function overlapPrint(now: OverlappingText, before: OverlappingText | null, beforeNl: string): Record<string, unknown> {
  const lines = overlappingTextNl(now, before, beforeNl);
  const missed = now.notExamined + now.textNodesNotExamined;
  return {
    overlapping: lines.length + now.notNamed,
    ...(lines.length > 0 ? { firstOverlapping: lines.slice(0, MAX_LISTED) } : {}),
    ...(missed > 0 ? { overlapNotMeasured: `op ${missed} plekken is niet gekeken of tekst over elkaar ligt: de pagina heeft er te veel` } : {}),
  };
}

/** The visible text of the page, line by line. */
const textLines = async (page: Context["surface"]["page"]): Promise<string[]> => (await call<string>(page, "bodyText")).split("\n").filter(Boolean);

const closedNl = (width: number, standing: boolean): string =>
  `deze tekst verdween door het verkleinen van het venster: de maten hierboven zijn van de pagina zonder dat onderdeel. ${standing ? "Voor het geopende onderdeel geldt `asItStands`" : `Open de toestand in een venster van ${width} breed (\`loep open <label> --width ${width} --state <naam>\`) en meet opnieuw: dan staat er ook \`asItStands\``}`;

const CUT_OFF_NL = "de pagina schuift niet opzij: ze kapt af wat voorbij de rand van het venster staat (overflow-x hidden of clip op html of body). De breedte in `scrollWidth` en op de afbeelding ziet een bezoeker niet. Ga na of de pagina de inhoud op een andere manier in beeld brengt, zoals met knoppen: zo niet, dan is ze op deze breedte niet te bereiken";

async function overflow(context: Context, viewport: { width: number; height: number }, note: string, alsoAtSize?: () => Promise<void>): Promise<Outcome> {
  const { surface, images } = context;
  const path = images.image();
  let underFixedLayers: TextUnderFixedLayers | null = null;
  let overlapping: OverlappingText | null = null;
  const textBefore = await textLines(surface.page);
  // A window that already has the width is measured as it stands too: changing only its height can close what the pointer or the focus opened.
  const asItStands = surface.page.viewportSize()?.width === viewport.width ? await call<{ horizontalScroll: boolean; cutOffPastEdge?: unknown[]; scrollWidth: number }>(surface.page, "overflowReport") : null;
  let textAtSize = textBefore;
  // Text under something fixed or sticky is followed through the scroll positions at this size, after the picture.
  const measured = await overflowAtSize(surface.page, viewport, path, async () => {
    textAtSize = await textLines(surface.page);
    await alsoAtSize?.();
    underFixedLayers = await textUnderFixedLayers(surface.page);
    overlapping = await overlappingText(surface.page);
  });
  // Text that is gone at this size while the width stayed the same was closed by the change of the window: the measurement is of the page without it.
  // From a wider window the layout can hide text too, and that is back with the window; what stays away was closed.
  const textAfter = new Set(await textLines(surface.page));
  const atSize = new Set(textAtSize);
  const closedByResize = textBefore.filter((line) => !atSize.has(line) && (asItStands !== null || !textAfter.has(line)));
  // Only when there is something to compare: looking scrolls the page, and a menu can close on that. The size measured comes first for the same reason.
  const overlappingBefore = overlapFound(overlapping!) ? await overlappingText(surface.page) : null;
  const report = measured.report as { horizontalScroll: boolean; scrollsToNothing?: true; pastEdge?: { tag: string; text: string }[]; cutOffPastEdge?: { tag: string; text: string }[]; scrollWidth: number; viewportWidth: number; offenders: { tag: string; text: string; right: number; overflowContainer: { tag: string; overflowX: string } | null }[]; clipped: { tag: string; text: string }[] };
  const under = (underFixedLayers as TextUnderFixedLayers | null)?.lines ?? [];
  return {
    result: { note, viewport, ...measured.report, visibleControls: measured.visibleControls, clickables: measured.clickables, ...(asItStands ? { asItStands } : {}), ...(closedByResize.length > 0 ? { closedByResize } : {}), ...(underFixedLayers ? { underFixedLayers } : {}), overlappingText: overlapping, overlappingTextBefore: overlappingBefore },
    print: {
      viewport: `${viewport.width}x${viewport.height}`,
      horizontalScroll: report.horizontalScroll,
      scrollWidth: report.scrollWidth,
      ...(asItStands && (closedByResize.length > 0 || asItStands.horizontalScroll !== report.horizontalScroll || Boolean(asItStands.cutOffPastEdge) !== Boolean(report.cutOffPastEdge)) ? { asItStands: `voor het verkleinen, ook ${viewport.width} breed: ${asItStands.horizontalScroll ? "schuift opzij" : asItStands.cutOffPastEdge ? "schuift niet opzij en kapt af wat voorbij de rand staat" : "schuift niet opzij"} (inhoud ${asItStands.scrollWidth} px breed)` } : {}),
      ...(closedByResize.length > 0 ? { closedByResize: closedByResize.slice(0, MAX_LISTED).map((line) => line.slice(0, 80)), closedNote: closedNl(viewport.width, asItStands !== null) } : {}),
      ...(report.scrollsToNothing ? { note: "de pagina schuift opzij, maar voorbij de rand van het venster staat geen tekst, bedieningselement of afbeelding" } : {}),
      ...(report.pastEdge ? { pastEdge: report.pastEdge.map(where) } : {}),
      ...(report.cutOffPastEdge ? { cutOffPastEdge: report.cutOffPastEdge.map(where), cutOffNote: CUT_OFF_NL } : {}),
      offenders: report.offenders.length,
      ...(report.offenders.length > 0 ? { first: report.offenders.slice(0, MAX_LISTED).map((offender) => `${where(offender)} (tot ${offender.right}px${offender.overflowContainer ? `, in ${offender.overflowContainer.tag} met overflow-x ${offender.overflowContainer.overflowX}` : ""})`) } : {}),
      clipped: report.clipped.length,
      ...(report.clipped.length > 0 ? { firstClipped: report.clipped.slice(0, MAX_LISTED).map(where) } : {}),
      ...(under.length > 0 ? { underFixed: [...under.filter((line) => line.outcome !== "readable"), ...under.filter((line) => line.outcome === "readable")].slice(0, MAX_LISTED).map(underFixedLineNl) } : {}),
      ...overlapPrint(overlapping!, overlappingBefore, "in het gewone venster"),
      image: images.relative(path),
    },
  };
}

const reflow: Handler = (context) => overflow(context, { width: 320, height: 256 }, "WCAG 1.4.10: het venster teruggebracht tot 320 bij 256 CSS-pixels en daarna hersteld");

/**
 * 200% zoom as the halved window, and next to it the other way a browser offers to read text at
 * 200%: the default font size doubled. WCAG asks for one way that works (#328).
 */
const zoom: Handler = async (context) => {
  const page = context.surface.page;
  const viewport = page.viewportSize()!;
  const before = await textSizes(page);
  let atZoom: Awaited<ReturnType<typeof textSizes>> = [];
  const outcome = await overflow(context, { width: Math.round(viewport.width / 2), height: Math.round(viewport.height / 2) }, "WCAG 1.4.4: het venster gehalveerd, wat de indeling geeft van 200% zoom, en daarna hersteld", async () => {
    atZoom = await textSizes(page);
  });
  const picture = context.images.image("-textonly");
  const line = (entry: TextGrowth): string => `${entry.tag}: ${entry.text.slice(0, 40)} (${entry.drawn}px, zoom ${entry.byZoom ?? "-"}x, alleen tekst ${entry.byTextOnly ?? "-"}x)`;
  // A page that does not let its font size be set keeps its measurement at 200% zoom: then a pass rests on zoom alone.
  const tried = await textScaling(page, before, atZoom, picture).then(
    (scaling) => ({ ok: true as const, scaling }),
    (error: Error) => ({ ok: false as const, only: zoomOnly(before, atZoom, `alleen de tekst vergroten lukte niet: ${error.message.split("\n")[0]}`) }),
  );
  if (!tried.ok) {
    const only = tried.only;
    return {
      result: { ...(outcome.result as Record<string, unknown>), textScaling: only },
      print: {
        ...outcome.print,
        textScaling: `${only.failedNl}. ${only.blocks} stukken tekst: ${only.doubledByZoom} tot 200% met zoom`,
        ...(only.notDoubledByZoom.length > 0 ? { notDoubledByZoom: only.notDoubledByZoom.length, firstNotDoubledByZoom: only.notDoubledByZoom.slice(0, MAX_LISTED).map(line) } : {}),
      },
    };
  }
  const scaling = tried.scaling;
  return {
    result: { ...(outcome.result as Record<string, unknown>), textScaling: scaling },
    print: {
      ...outcome.print,
      textScaling: `${scaling.blocks} stukken tekst: ${scaling.doubledByZoom} tot 200% met zoom, ${scaling.doubledByTextOnly} met alleen de tekst groter (standaardlettergrootte ${RAISED_FONT_PX}px)`,
      ...(scaling.onlyByTextOnly.length > 0 ? { onlyByTextOnly: scaling.onlyByTextOnly.length, firstOnlyByTextOnly: scaling.onlyByTextOnly.slice(0, MAX_LISTED).map(line) } : {}),
      ...(scaling.byNeither.length > 0 ? { byNeither: scaling.byNeither.length, firstByNeither: scaling.byNeither.slice(0, MAX_LISTED).map(line) } : {}),
      textOnly: {
        newlyClipped: scaling.textOnly.newlyClipped.length,
        ...(scaling.textOnly.newlyClipped.length > 0 ? { firstClipped: scaling.textOnly.newlyClipped.slice(0, MAX_LISTED).map(where) } : {}),
        textGone: scaling.textOnly.textGone.length,
        ...(scaling.textOnly.textGone.length > 0 ? { firstGone: scaling.textOnly.textGone.slice(0, MAX_LISTED).map(where) } : {}),
        controlsGone: scaling.textOnly.controlsGone.length,
        horizontalScroll: scaling.textOnly.horizontalScroll,
        ...(scaling.textOnly.cutOffPastEdge ? { cutOffPastEdge: scaling.textOnly.cutOffPastEdge.map(where) } : {}),
        image: context.images.relative(picture),
      },
    },
  };
};

/** With `--keep` the page keeps the wider spacing after the measurement: what only exists with it can then be opened and looked at. */
const spacing: Handler = async (context, _args, options) => {
  const { surface, images } = context;
  const path = images.image();
  let overlapping: OverlappingText | null = null;
  let overlappingBefore: OverlappingText | null = null;
  const measured = await textSpacing(surface.page, path, options.keep !== true, async () => {
    overlapping = await overlappingText(surface.page);
    if (overlapFound(overlapping)) overlappingBefore = await overlappingWithoutSpacing(surface.page);
  });
  const clipped = measured.newlyClipped as unknown as { tag: string; text: string; textCut?: { lost: boolean; linesCut: number; linesHidden: number; pixels: number } }[];
  // Whether letters fall away, or only padding or line height runs past the edge.
  const cutNl = (cut: (typeof clipped)[number]["textCut"]): string => (!cut ? "" : cut.lost ? ` (tekst verdwijnt: ${cut.linesCut} regel(s) tot ${cut.pixels}px buiten beeld, ${cut.linesHidden} helemaal)` : " (geen tekst buiten beeld, alleen ruimte rond de tekst)");
  return {
    result: { ...measured, overlappingText: overlapping, overlappingTextBefore: overlappingBefore },
    print: {
      newlyClipped: clipped.length,
      ...(clipped.length > 0 ? { textLost: clipped.filter((element) => element.textCut?.lost).length, first: clipped.slice(0, MAX_LISTED).map((element) => `${where(element)}${cutNl(element.textCut)}`) } : {}),
      textWithoutSpacing: measured.textWithoutSpacingCount,
      horizontalScrollAfter: measured.horizontalScrollAfter,
      ...(measured.cutOffPastEdgeAfter ? { cutOffPastEdgeAfter: measured.cutOffPastEdgeAfter.map(where) } : {}),
      ...overlapPrint(overlapping!, overlappingBefore, "zonder de ruimere afstand"),
      ...(options.keep === true ? { kept: "de ruimere tekstafstand blijft aan tot de volgende open" } : {}),
      image: images.relative(path),
    },
  };
};

const MODE_FOCUS = 10;
const MAX_MODE_FOCUS = 40;

/** What the answer of `forced` says about its own standing: the mode is no requirement, what disappears is a lead. */
export const FORCED_NOTE = "geforceerde kleuren en de wens om meer contrast zijn geen eis van WCAG. Wat hier verdwijnt is een aanwijzing voor 1.4.11 (grens, pictogram), 2.4.7 (focusaanduiding) en 1.4.1 (kleur als enig onderscheid) en een open punt, geen bevinding op zich: meet het criterium in de gewone stand";

/** The page, or one element, seen again with forced colours or with the wish for more contrast: what the mode takes away. */
const forced: Handler = async (context, _args, options) => {
  const { surface, images } = context;
  const mode = options["more-contrast"] === true ? "more-contrast" : "forced-colors";
  const only = context.target?.path ?? null;
  const image = images.image();
  const focusImage = only ? images.image("-focus") : null;
  const held = await holdLive(surface);
  const measured = await colourModeView(surface.page, mode, { only, maxFocus: only ? 1 : numberOption(options, "max", MODE_FOCUS, MAX_MODE_FOCUS), image, ...(focusImage ? { focusImage } : {}) }).finally(() => (held ? restoreLive(surface, held) : undefined));
  if (!measured.applied) throw new Error("de browser nam de stand niet aan: de pagina zag geen geforceerde kleuren of wens om meer contrast");
  const name = (item: { tag: string; text?: string; inControl?: string | null }): string => `${item.tag}: ${(item.text ?? item.inControl ?? "").slice(0, 40)}`;
  const count = (fates: Fate[], fate: Fate): number => fates.filter((entry) => entry === fate).length;
  const listed = (lines: string[]): string[] => [...lines.slice(0, MAX_LISTED), ...(lines.length > MAX_LISTED ? [`(+${lines.length - MAX_LISTED})`] : [])];
  const boundaries = measured.controls.map((control) => control.boundary.fate);
  const focused = measured.controls.filter((control) => control.focus);
  const share = (value: number | null | undefined): string => (value === null || value === undefined ? "?" : String(Math.round(value * 10000) / 10000));
  const boundaryGone = measured.controls.filter((control) => control.boundary.fate === "disappears").map((control) => `${name(control)} (${control.boundary.before.ratio} -> ${control.boundary.after?.ratio ?? "?"})`);
  const focusGone = focused.filter((control) => control.focus!.fate === "disappears").map((control) => `${name(control)} (aandeel ${share(control.focus!.before.pixelShare)} -> ${share(control.focus!.after?.pixelShare)})`);
  const drawingsGone = measured.graphics.filter((graphic) => graphic.drawing.fate === "disappears").map((graphic) => `${graphic.where.split(" >>> ").at(-1)!.slice(0, 50)}${graphic.controlHasText === false ? " (bedieningselement zonder tekst)" : ""} (${graphic.drawing.before.ratio} -> ${graphic.drawing.after?.ratio ?? "leeg"})`);
  return {
    result: measured,
    print: {
      mode: mode === "forced-colors" ? "geforceerde kleuren" : "meer contrast",
      controls: measured.controls.length,
      boundary: { blijft: count(boundaries, "stays"), verdwijnt: count(boundaries, "disappears"), komtErbij: count(boundaries, "appears"), wasErNiet: count(boundaries, "absent"), nietGemeten: count(boundaries, "unknown") },
      ...(boundaryGone.length > 0 ? { boundaryDisappears: listed(boundaryGone) } : {}),
      focus: { gemeten: focused.length, blijft: count(focused.map((control) => control.focus!.fate), "stays"), verdwijnt: focusGone.length, ...(measured.focusNotMeasured > 0 ? { nietGevraagd: measured.focusNotMeasured } : {}), ...(measured.focusFailed ? { nietGemeten: listed(measured.focusFailed.map((entry) => entry.reasonNl)) } : {}) },
      ...(focusGone.length > 0 ? { focusDisappears: listed(focusGone) } : {}),
      drawings: measured.graphics.length,
      ...(drawingsGone.length > 0 ? { drawingsDisappear: listed(drawingsGone) } : {}),
      image: images.relative(image),
      ...(focusImage && focused.some((control) => control.focus!.after?.pixelShare !== null && control.focus!.after !== null) ? { focusImage: images.relative(focusImage) } : {}),
      note: FORCED_NOTE,
    },
  };
};

const VISION_NL: Record<Vision, string> = { normal: "gewoon", protanopia: "protanopie", deuteranopia: "deuteranopie", tritanopia: "tritanopie", achromatopsia: "achromatopsie" };

/** What the answer of `distinct` says about its own standing: where the limit of 3 to 1 comes from, and what it does not see. */
export const DISTINCT_NOTE = "verhouding volgens de contrastformule van WCAG tussen de kleuren van de twee, afgelezen van de pixels: gewoon en zoals Chromium protanopie, deuteranopie, tritanopie en achromatopsie nabootst. Een verhouding onder 3 op 1 zonder ander kenmerk is een aanwijzing voor 1.4.1: dat is techniek G183 van W3C voor links, een techniek en geen normtekst. other noemt wat in de opmaak naast kleur verschilt; een pictogram, vorm of tekst die het verschil ook toont, stel je zelf vast (crop)";

/** A second element, given with an option (`--against`, `--to`): a number or a selector, in the same document as the first. */
async function otherElement(context: Context, option: string, value: string | boolean): Promise<TargetInfo> {
  if (typeof value !== "string" || !(/^\d+$/.test(value) || value.startsWith("css:"))) throw new UsageError(`${option} verwacht het nummer van een element (uit look of find) of css:<selector>`);
  let info: TargetInfo;
  try {
    if (value.startsWith("css:")) {
      const found = await findOnPage(context.surface, "css", value.slice(4).trim(), 1);
      if (found.total !== 1) throw new Error(found.total === 0 ? `geen element voor ${value}` : `${found.total} elementen voor ${value}; maak de selector preciezer of kies een nummer uit find`);
      info = found.items[0]!;
    } else info = await resolveRef(context.surface, Number(value));
  } catch (error) {
    throw new UsageError(`${option}: ${(error as Error).message.split("\n")[0]}`);
  }
  const home = await homeOf(context.surface, info);
  if (home.surface.page !== context.surface.page) throw new UsageError(`${option}: de twee elementen staan niet in hetzelfde venster`);
  return home.target;
}

/** Which of the three colours sets the two furthest apart in one kind of vision. */
const decides = (entry: VisionRatios): string | null => (entry.ratio === null ? null : entry.ratio === entry.ink ? "tekst" : entry.ratio === entry.background ? "achtergrond" : "rand");

/** How far a link is from the text around it in colour, or one element from another, as everybody sees it and with each kind of colour vision deficiency. */
const distinct: Handler = async (context, _args, options) => {
  const against = options.against !== undefined ? await otherElement(context, "--against", options.against) : null;
  const measured = await distinctByColour(context.surface.page, needTarget(context).path, against?.path ?? null);
  if ("error" in measured) throw new UsageError(measured.error);
  const side = (item: Side): string => `${item.tag}: ${item.text.slice(0, 40)}`;
  const normal = measured.visions[0]!;
  const by = decides(normal);
  const colour = (colours: VisionRatios["first"]): string | null => (by === "tekst" ? colours.ink : by === "achtergrond" ? colours.background : colours.edge);
  return {
    result: measured,
    print: {
      pair: measured.pair === "link-in-text" ? "element tegenover de tekst eromheen" : "twee elementen",
      first: side(measured.first),
      second: side(measured.second),
      ...(by ? { colours: `${by} ${colour(normal.first)} tegenover ${colour(normal.second)}` } : {}),
      ratios: Object.fromEntries(measured.visions.map((entry) => [VISION_NL[entry.vision], entry.ratio])),
      ...(measured.lowest ? { lowest: `${VISION_NL[measured.lowest.vision]} ${measured.lowest.ratio}` } : {}),
      other: measured.other.length > 0 ? measured.other : "geen gevonden in de opmaak",
      lead: measured.lead,
      note: DISTINCT_NOTE,
    },
  };
};

const MAX_JUMPS = 12;

const order: Handler = async (context) => {
  const { surface, images } = context;
  const { page } = surface;
  const report = await visualOrder(page);
  const behind = await behindLayer(page);
  const doc = await syncRefs(surface);
  const refs = await tgs<(number | null)[]>(surface, "refsForPaths", report.sequence.map((item) => item.path));
  const sequence = report.sequence.map((item, index) => ({ ...item, ref: refs[index] ?? null }));
  if (doc) remember(surface, doc, sequence);
  const picture = PNG.sync.read(await page.screenshot({ fullPage: true, animations: "disabled" }));
  drawMarks(picture, sequence.map((item) => ({ label: String(item.ref ?? item.index), box: item.box, colour: MARK_COLOURS[item.kind]!, frame: 1 })));
  const path = images.image();
  await writeFile(path, PNG.sync.write(picture));
  const byIndex = new Map(sequence.map((item) => [item.index, item]));
  const listed = (items: { tag: string; text: string }[], extra: (item: never) => string): string[] => items.slice(0, MAX_LISTED).map((item) => `${where(item)} (${extra(item as never)})`);
  return {
    result: { ...report, behind, sequence },
    print: {
      items: sequence.length,
      sequence: sequence.map((item) => item.ref).join(" "),
      jumps: report.jumps.slice(0, MAX_JUMPS).map((jump) => `${jump.direction}: ${brief(byIndex.get(jump.from)!)} -> ${brief(byIndex.get(jump.to)!)}`),
      ...(report.jumps.length > MAX_JUMPS ? { moreJumps: report.jumps.length - MAX_JUMPS } : {}),
      ...(report.cssOrder.length > 0 ? { cssOrder: listed(report.cssOrder, (item: { order: string }) => `order ${item.order}`) } : {}),
      ...(report.reversed.length > 0 ? { reversed: listed(report.reversed, (item: { flexDirection: string }) => item.flexDirection) } : {}),
      ...(report.positioned.length > 0 ? { positioned: listed(report.positioned, (item: { position: string }) => item.position) } : {}),
      ...(report.positiveTabindex.length > 0 ? { positiveTabindex: listed(report.positiveTabindex, (item: { tabindex: string }) => `tabindex ${item.tabindex}`) } : {}),
      ...(behind ? { behindLayer: { layer: `${behind.layer.tag} "${behind.layer.text.slice(0, 40)}"`, share: behind.share, solidShare: behind.solidShare, ariaModal: behind.ariaModal, focusInLayer: behind.focusInLayer, button: behind.button?.text ?? null, ...behind.behind, betweenButtonAndLayer: behind.betweenButtonAndLayer, amongLayer: behind.amongLayer, examples: behind.examples.map((item) => item.text) } } : {}),
      image: images.relative(path),
      note: `sequence: de refs in de volgorde van de code; jumps: waar die volgorde op het scherm terugspringt${behind ? "; behindLayer: een laag bedekt (bijna) het hele venster, en exposed telt wat hulpsoftware daarachter nog voorleest" : ""}`,
    },
  };
};

const DEFAULT_TAB_STOPS = 25;
const MAX_TAB_STOPS = 120;

const tabwalk: Handler = async (context, _args, options) => {
  const { surface, images } = context;
  const dir = images.dir("focus");
  const walk = (await tabWalk(surface.page, { focusDir: dir.absolute, focusPath: dir.relative, maxStops: numberOption(options, "max", DEFAULT_TAB_STOPS, MAX_TAB_STOPS), ...(context.target ? { from: context.target.path, startIsStop: true } : { fromTop: true }) })) as {
    outcome: string;
    stopCount: number;
    stops: { path: string[]; tag: string; text: string; inViewport: boolean; coveredBy: string[] | null; focusPixelShare: number | null; indicatorRatio: number | null; focusNotMeasured?: string }[];
  };
  const doc = await syncRefs(surface);
  const refs = await tgs<(number | null)[]>(surface, "refsForPaths", walk.stops.map((stop) => stop.path)).catch(() => [] as (number | null)[]); // empty: a stop without a number is listed with "?"
  const stops = walk.stops.map((stop, index) => ({ ...stop, ref: refs[index] ?? null }));
  if (doc) remember(surface, doc, stops);
  const share = (stop: (typeof stops)[number]): string => (stop.focusPixelShare === null ? "niet gemeten" : `${Math.round(stop.focusPixelShare * 10000) / 10000}${stop.indicatorRatio !== null ? ` ${stop.indicatorRatio}:1` : ""}`);
  return {
    result: { ...walk, stops },
    print: {
      outcome: walk.outcome,
      stops: stops.map((stop) => `${brief(stop)} | ${share(stop)}${stop.coveredBy ? " [bedekt]" : ""}${stop.inViewport ? "" : " [buiten venster]"}`),
      images: dir.relative,
      note: "per stop: ref, element, aandeel pixels dat met focus verandert en contrast van de focusindicator",
    },
  };
};

/** The closed list of commands that act on, look at or measure a page. */
export const COMMANDS: Record<string, Spec> = {
  // Each act command also reports what changed without any text changing; see actWith.
  click: { target: "first-argument", changes: true, run: actWith(click) },
  key: { target: "focus", changes: true, run: actWith(key) },
  tab: { target: "none", changes: true, run: actWith(tab) },
  type: { target: "first-argument", changes: true, run: actWith(type) },
  select: { target: "first-argument", changes: true, run: actWith(select) },
  upload: { target: "first-argument", changes: true, run: actWith(upload) },
  // Paste and press in parts live in inputs.ts.
  paste: { target: "first-argument", changes: true, run: actWith(paste) },
  press: { target: "first-argument", changes: true, run: press },
  hover: { target: "first-argument", changes: true, run: actWith(hover) },
  drag: { target: "first-argument", changes: true, run: actWith(drag) },
  carry: { target: "first-argument", changes: true, run: actWith(carry) },
  swipe: { target: "first-argument", changes: true, run: actWith(swipe) },
  scroll: { target: "optional-first-argument", changes: true, run: scroll },
  back: { target: "none", changes: true, run: actWith(back) },
  goto: { target: "none", changes: true, run: goto },
  look: { target: "none", changes: false, run: look },
  crop: { target: "first-argument", changes: false, run: crop },
  ax: { target: "first-argument", changes: false, run: axWith(ax) },
  name: { target: "first-argument", changes: false, run: name },
  style: { target: "first-argument", changes: false, run: style },
  html: { target: "first-argument", changes: false, run: html },
  find: { target: "none", changes: false, run: find },
  // Each of the measuring commands below answers one question with every method that can; see opinions.ts.
  contrast: { target: "first-argument", changes: false, run: contrastWith(contrast, oneMethod("pixel-screenshot", contrast)) },
  // The instruments below move focus, resize the window or restyle the text, and put back
  // what they can. What they may have set off stays, so they count as steps of the recipe.
  focus: { target: "first-argument", changes: true, run: focusWith(focus, oneMethod("pixel-diff", focus)) },
  target: { target: "first-argument", changes: false, run: targetWith(target, oneMethod("layout-box", target)) },
  reflow: { target: "none", changes: true, run: layoutWith(reflow, oneMethod("overflow-geometry", reflow), "reflow") },
  spacing: { target: "none", changes: true, run: layoutWith(spacing, oneMethod("forced-text-spacing", spacing), "spacing") },
  zoom: { target: "none", changes: true, run: layoutWith(zoom, oneMethod("overflow-geometry", zoom), "zoom") },
  order: { target: "none", changes: false, run: oneMethod("box-order", order) },
  // Moves focus over the controls and puts the colours back: what focus set off stays, so it is a step of the recipe.
  forced: { target: "optional-first-argument", changes: true, run: oneMethod("colour-mode-emulation", forced) },
  distinct: { target: "first-argument", changes: false, run: oneMethod("vision-emulation-pixels", distinct) },
  rules: { target: "optional-first-argument", changes: false, run: rules },
  // The earlier name of `rules`.
  engines: { target: "optional-first-argument", changes: false, run: rules },
  taborder: { target: "option-from", changes: true, run: taborderWith(tabwalk, oneMethod("keyboard-walk", tabwalk), "taborder") },
  // The earlier name of `taborder`.
  tabwalk: { target: "option-from", changes: true, run: taborderWith(tabwalk, oneMethod("keyboard-walk", tabwalk), "tabwalk") },
  lang: { target: "optional-first-argument", changes: false, run: lang },
  parse: { target: "none", changes: false, run: source },
  // The earlier name of `parse`, which a shell guard reads as the builtin `source`.
  source: { target: "none", changes: false, run: source },
  ocr: { target: "first-argument", changes: false, run: ocrCommand },
  motion: { target: "none", changes: false, run: motion },
  // Sets off the timers that are waiting, which changes the page.
  timers: { target: "none", changes: true, run: timers },
  media: { target: "optional-first-argument", changes: false, run: media },
  // What a simulated screen reader says; with --click or --type it acts first, like the act commands above, and is then a step of the recipe.
  speak: { target: "optional-first-argument", changes: speakActs, run: speakWith({ click: actWith(click), type: actWith(type), key: actWith(key) }) },
};

/** The commands that can open a new window and go on in it with `--follow`. */
export const FOLLOWING_COMMANDS: readonly string[] = ["click", "key"];

/** Whether a step of a recipe goes on in the window it opened: what comes after it happens on another page. */
export const followsWindow = (step: { command: string; options?: Options }): boolean => step.options?.follow === true && FOLLOWING_COMMANDS.includes(step.command);

/** Commands an agent may give; `goto` exists only as a step inside a recipe. */
export const PUBLIC_COMMANDS = Object.keys(COMMANDS).filter((name) => name !== "goto");
