import { leaveFieldFirst } from "../instruments/pointer.ts";
import { stateChanges as statesDiff } from "../instruments/change.ts";
import { ensureHelpers } from "../instruments/methods/capsule.ts";
import { undoneOnRelease } from "../lib/contradictions.ts";
import { fillClipboard, pasteOutcome, pressPaste, readPasteField, watchPasteOn, type PasteWatched } from "../instruments/paste.ts";
import { whyNotPress } from "../browser/bans.ts";
import { act, refuseBanned, UsageError, type Context, type Handler } from "./commands.ts";
import { TEST_VALUES, testValuesForRun } from "./safety.ts";
import { handleForRef } from "./surface.ts";
import { isNotMeasured, measuredOr, orNotMeasured, type NotMeasured } from "../lib/not-measured.ts";

const SETTLE_MS = 450;
const short = (text: string, length: number): string => (text.length > length ? `${text.slice(0, length - 1)}…` : text);

async function handleOf(context: Context): Promise<NonNullable<Awaited<ReturnType<typeof handleForRef>>>> {
  const handle = await handleForRef(context.surface.page, context.target!.ref);
  if (!handle) throw new Error("het element is van de pagina verdwenen");
  return handle;
}

/**
 * Paste a fixed test value into a field the way a user does: the value goes on the clipboard and
 * the paste shortcut is pressed, so whatever the page does on a paste happens. Reports
 * whether the value arrived, and when it did not, whether a handler of the page stopped it
 * (WCAG 3.3.8: a password or code field must accept a paste). The sweep does the same in every
 * password and code field (`pasteProbe`).
 */
export const paste: Handler = async (context, args) => {
  const kind = args[0] ?? "";
  if (!(kind in TEST_VALUES) || TEST_VALUES[kind] === "") throw new UsageError(`"${kind}" is geen vaste testwaarde om te plakken; kies uit: ${Object.keys(TEST_VALUES).filter((name) => TEST_VALUES[name] !== "").join(", ")}`);
  const value = testValuesForRun(context.env.runDir, context.surface.guard.sender)[kind]!;
  const { page } = context.surface;
  const handle = await handleOf(context);
  const wrote = await fillClipboard(page, value);
  if (!wrote) throw new Error("het klembord kon in deze pagina niet gevuld worden; plakken is niet geprobeerd");
  await watchPasteOn(handle);
  const before = await readPasteField(handle, value);
  let watched: PasteWatched | null = null;
  const acted = await act(context, SETTLE_MS, async () => {
    watched = await pressPaste(page);
  });
  const after = acted.result.navigated ? null : await orNotMeasured("wat er na het plakken in het veld staat", readPasteField(handle, value));
  const seen = watched as PasteWatched | null;
  const { arrived, prevented, reasonNl: why } = isNotMeasured(after) ? { arrived: after, prevented: null, reasonNl: after.reasonNl } : pasteOutcome(before, after, seen, value);
  const lengthAfter = measuredOr(after, null)?.length ?? null;
  const result = { ...acted.result, kind, pasted: value, clipboard: wrote, arrived, lengthBefore: before.length, lengthAfter, pasteEvent: seen?.paste ?? null, beforeinputEvent: seen?.beforeinput ?? null, prevented, fieldType: before.type, reason: why };
  const { changed: _changed, ...print } = acted.print as { changed?: boolean };
  return { result, print: { pasted: short(value, 40), arrived: isNotMeasured(arrived) ? "niet gemeten" : arrived, length: `${before.length} -> ${lengthAfter ?? "?"}`, ...(prevented ? { prevented: `${prevented}-handler` } : {}), ...(why ? { reason: why } : {}), ...print } };
};

type States = Record<string, string>;

function states(context: Context): Promise<States | NotMeasured> {
  const { page } = context.surface;
  return orNotMeasured("welke toestand de bedieningselementen hebben", ensureHelpers(page).then(() => page.evaluate(() => (window as unknown as { __loepm: { controlStates: () => States } }).__loepm.controlStates())));
}

interface Phase {
  /** Whether the function of the control went off: text, state, address or a dialog changed. A colour that changes while the pointer is down does not count. Null when nothing was seen and the states could not be read. */
  changed: boolean | null;
  notRead: NotMeasured | null;
  print: Record<string, unknown> | string;
  result: Record<string, unknown>;
}

const MAX_STATES = 6;

/** One part of a press: do it, and say what it changed in the page. */
async function phase(context: Context, pauseMs: number, action: () => Promise<void>): Promise<Phase> {
  const before = await states(context);
  const acted = await act(context, pauseMs, action);
  const after = acted.result.navigated ? null : await states(context);
  const notRead = isNotMeasured(before) ? before : isNotMeasured(after) ? after : null;
  const stateChanges = !isNotMeasured(before) && after && !isNotMeasured(after) ? statesDiff(before, after, (place) => short(place, 60)) : [];
  const { changed: _nothing, focus: _focus, ...shown } = acted.print as { changed?: boolean; focus?: string };
  const print = { ...shown, ...(stateChanges.length > 0 ? { states: stateChanges.slice(0, MAX_STATES) } : {}) };
  const seen = Object.keys(print).length > 0;
  return { changed: seen || (notRead ? null : false), notRead, print: notRead ? { ...print, notMeasured: notRead.reasonNl } : seen ? print : "geen verandering", result: { ...acted.result, stateChanges: notRead ?? stateChanges } };
}

/**
 * Press on an element in parts, to see on which part its function goes off (WCAG 2.5.2).
 * Without options: pointer down, what changed, pointer up, what changed. With --hold only the
 * down part is measured. With --abort the pointer is moved off the element before it is
 * released: a function that still went through cannot be aborted.
 */
export const press: Handler = async (context, _args, options) => {
  const { page } = context.surface;
  const handle = await handleOf(context);
  refuseBanned(await whyNotPress(handle));
  await leaveFieldFirst(page, handle);
  await handle.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => undefined);
  // In the window of the document the element is in: that is where the pointer of that document is moved.
  const box = await handle.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
  });
  if (box.width < 1 || box.height < 1) throw new Error("drukken lukt niet: het element is niet zichtbaar");
  const viewport = page.viewportSize() ?? { width: 1280, height: 800 };
  const centre = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  // A spot off the element to let go on: straight above or below the point pressed. Moving sideways drags a slider
  // to another value (to its end, past the edge), which would look like the press being undone (#867).
  const away = { x: centre.x, y: box.y > 30 ? box.y - 20 : Math.min(viewport.height - 2, box.y + box.height + 20) };
  const mode = options.abort === true ? "abort" : options.hold === true ? "hold" : "full";
  await page.mouse.move(centre.x, centre.y);
  const down = await phase(context, 350, () => page.mouse.down());
  if (mode === "full") {
    const up = await phase(context, SETTLE_MS, () => page.mouse.up());
    return {
      result: { mode, completesOnDown: down.changed, completesOnUp: up.changed, down: down.result, up: up.result },
      print: { down: down.print, up: up.print, completesOnDown: down.changed, ...(down.changed ? { note: "de functie gaat af bij het indrukken; probeer press --abort om te zien of dat nog af te breken is" } : {}) },
    };
  }
  // The pointer is let go off the element: on the element that would be an ordinary click.
  const released = await phase(context, SETTLE_MS, async () => {
    await page.mouse.move(away.x, away.y, { steps: 4 });
    await page.mouse.up();
  });
  if (mode === "hold") {
    return {
      result: { mode, completesOnDown: down.changed, down: down.result, afterRelease: released.result },
      print: { down: down.print, completesOnDown: down.changed, released: "daarna naast het element losgelaten", ...(released.changed ? { afterRelease: released.print } : {}) },
    };
  }
  // Letting go off the element can also put back what the press did, as a slider of the browser does with its value (#867): that is an abort too.
  const undoneOnAbort = down.changed === true && !down.notRead && !released.notRead && undoneOnRelease(down.result, released.result);
  // Without the states of one of the two parts, what the press did can have been put back unseen.
  const wentThrough = down.notRead || released.notRead ? null : !undoneOnAbort && (down.changed === true || released.changed === true);
  return {
    result: { mode, completesOnDown: down.changed, wentThrough, undoneOnAbort, down: down.result, afterAbort: released.result },
    print: {
      down: down.print,
      afterAbort: released.print,
      completesOnDown: down.changed,
      wentThrough,
      note: undoneOnAbort ? "het indrukken deed iets, maar naast het element loslaten zette alles terug: afbreken kan" : wentThrough === null ? "of de functie doorging, is niet gemeten: de toestand van de bedieningselementen was niet te lezen; doe press --abort opnieuw" : wentThrough ? "de functie ging door hoewel de aanwijzer naast het element is losgelaten: afbreken kan niet" : "naast het element loslaten breekt de handeling af",
    },
  };
};
