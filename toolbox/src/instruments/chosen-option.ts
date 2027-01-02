import type { Page } from "playwright";
import { call } from "../browser/call.ts";
import { regionScreenshot } from "../browser/screenshot.ts";
import { where, type Described } from "./activate.ts";
import { elementContrast } from "./contrast.ts";

/**
 * The text of the choice a visitor is on in an open list, such as the suggestions under a search field. The arrow
 * keys give that choice another colour, and no other measurement sees it: focus stays in the field, so the choice
 * is never the element with focus, and pointing at it can draw it in another way than the keys do (WCAG 1.4.3).
 */
export interface ChosenOption {
  /** The colour scheme it was measured in. */
  scheme: "light" | "dark";
  /** The name of the field the list belongs to, or else of the list. */
  field: string | null;
  /** Selector chain of the list. */
  list: string;
  /** How many choices the list showed. */
  choices: number;
  /** How often the arrow key was pressed before a choice was told apart. */
  presses: number;
  /** The choice the arrow key went to: its text and its place in the list; null when none could be told apart. */
  chosen: { text: string; position: number; where: string } | null;
  /** How the page shows which choice that is: focus in it, `aria-activedescendant`, `aria-selected`, or only its look. */
  shownBy: "focus" | "aria-activedescendant" | "aria-selected" | "uiterlijk" | null;
  /** Each piece of text in that choice, as it is painted while it is chosen. */
  texts: { text: string; foreground: string; background: string | null; ratio: number | null; required: number; outcome: string; reason: string | null }[];
  /** Why nothing was measured; absent when it was. */
  reasonNl?: string;
}

interface OpenList {
  list: string[];
  role: string | null;
  name: string | null;
  field: (Described & { name: string }) | null;
  choices: number;
  focused: boolean;
  fieldRef: number;
}

interface Chosen {
  open: boolean;
  choice: (Described & { position: number }) | null;
  how: ChosenOption["shownBy"];
}

/** How long a list gets to follow an arrow key, with a transition of its colours. */
const FOLLOW_MS = 400;
/** In some lists the first key only moves into the list, and the next one picks a choice. */
const MAX_PRESSES = 2;

/** Whether a list of choices is open on the page now. Reads only. */
export const hasOpenChoices = async (page: Page): Promise<boolean> => (await call<OpenList | null>(page, "openChoiceList")) !== null;

/**
 * Press the down arrow in the open list and measure the text of the choice it goes to. Null when no list is open.
 * Nothing is chosen for good: Enter is not pressed. The list can close or move on by this, so nothing else is
 * measured on the page afterwards. `picture` is where the picture of the chosen option goes.
 */
export async function chosenOption(page: Page, scheme: ChosenOption["scheme"], picture?: string): Promise<ChosenOption | null> {
  const open = await call<OpenList | null>(page, "openChoiceList");
  if (!open) return null;
  const row: ChosenOption = { scheme, field: open.field?.name || open.name, list: open.list.join(" >>> "), choices: open.choices, presses: 0, chosen: null, shownBy: null, texts: [] };
  const stop = (reasonNl: string): ChosenOption => ({ ...row, reasonNl });
  // The arrow key goes to whatever has focus: on the field of the list, or in the list.
  if (!open.focused && !(await call<boolean>(page, "focusRef", open.fieldRef))) return stop("het veld of de lijst nam de focus niet aan, dus een pijltjestoets komt er niet aan");
  let found: Chosen = { open: true, choice: null, how: null };
  while (row.presses < MAX_PRESSES && !found.choice) {
    if ((await call<number>(page, "markChoices")) === 0) return stop("de lijst sloot voordat er een keuze was aangewezen");
    await page.keyboard.press("ArrowDown");
    row.presses++;
    await page.waitForTimeout(FOLLOW_MS);
    found = await call<Chosen>(page, "chosenChoice");
    if (!found.open) return stop("de lijst sloot na pijl omlaag");
  }
  const { choice } = found;
  if (!choice) return stop("na pijl omlaag was niet te zien welke keuze is aangewezen: geen focus, geen aria-activedescendant, geen aria-selected en geen keuze die er anders uitziet dan de andere");
  row.chosen = { text: choice.text.slice(0, 80), position: choice.position, where: where(choice) };
  row.shownBy = found.how;
  const measured = await elementContrast(page, choice.path, { textOnly: true });
  row.texts = (measured?.text ?? []).map(({ text, foreground, background, ratio, required, outcome, reason }) => ({ text: text.slice(0, 80), foreground, background, ratio, required, outcome, reason }));
  if (row.texts.length === 0) return stop("in de aangewezen keuze staat geen tekst die te meten is");
  // Last: a picture of a part of the page can resize the window, and a list closes on that.
  const box = choice.box;
  if (picture) await regionScreenshot(page, { x: Math.max(0, box.x - 24), y: Math.max(0, box.y - 72), width: box.width + 48, height: box.height + 144 }, { path: picture }).catch(() => undefined); // empty: the measurement stands without its picture
  return row;
}
