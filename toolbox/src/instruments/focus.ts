import type { Page } from "playwright";
import { call } from "../browser/call.ts";
import { writeFileAtomic } from "../lib/canonical.ts";
import { compareWithoutFocus, focusPicture, type Clip } from "./focuspicture.ts";
import { withoutSmoothScrolling } from "./keyboard.ts";

export interface FocusMeasurement {
  /** False when the element did not take focus: it is not focusable. */
  focusable: boolean;
  focusVisible: boolean | null;
  outline: string | null;
  outlineOffset: string | null;
  boxShadow: string | null;
  unfocusedOutline: string;
  unfocusedBoxShadow: string;
  styleChanges: boolean | null;
  /** Selector chain of what is painted over the centre of the focused element, if anything (WCAG 2.4.11). */
  coveredBy: string[] | null;
  clipVerified: boolean;
  focusNotMeasured: string | null;
  /** Share of the pixels around the element that look different with focus. */
  focusPixelShare: number | null;
  indicatorColour: string | null;
  indicatorOver: string | null;
  indicatorRatio: number | null;
  /** The element around or beside this one that shows the focus; absent when the element itself does. */
  indicatorOn?: string;
  /** The element is only painted when it has focus, such as a skip link: the share is what appeared. */
  appearsOnFocus?: true;
}

/**
 * Give one element keyboard focus and measure its focus indicator the way the Tab walk
 * does (focuspicture.ts): a picture of the place with and without focus, the share of pixels that changed
 * and the contrast of the indicator against what it replaced. The element keeps focus
 * afterwards. Null when the element is not on the page.
 */
export function focusIndicatorOf(page: Page, target: string[], images: { focused: string; unfocused: string }): Promise<FocusMeasurement | null> {
  return withoutSmoothScrolling(page, () => measureFocus(page, target, images));
}

async function measureFocus(page: Page, target: string[], images: { focused: string; unfocused: string }): Promise<FocusMeasurement | null> {
  const ref = await page.evaluate((chain) => {
    const library = (window as unknown as { __loep: { resolve: (chain: string[]) => HTMLElement | null; deepActiveElement: () => HTMLElement | null; registry: Element[] } }).__loep;
    const element = library.resolve(chain);
    if (!element) return null;
    library.deepActiveElement()?.blur();
    const rect = element.getBoundingClientRect();
    if (rect.bottom > innerHeight || rect.top < 0 || rect.right > innerWidth || rect.left < 0) element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    return library.registry.push(element) - 1;
  }, target);
  if (ref === null) return null;
  // A browser shows the keyboard focus style after script focus only when the last input was a
  // key. Shift alone does nothing on a page and puts the browser in that mode.
  await page.keyboard.press("Shift");
  const focusIt = (): Promise<void> => page.evaluate((index) => ((window as unknown as { __loep: { registry: HTMLElement[] } }).__loep.registry[index] as HTMLElement).focus({ preventScroll: true }), ref);
  const styleOf = (): Promise<{ outline: string; boxShadow: string }> =>
    page.evaluate((index) => {
      const style = getComputedStyle((window as unknown as { __loep: { registry: HTMLElement[] } }).__loep.registry[index] as HTMLElement);
      return { outline: `${style.outlineStyle} ${style.outlineWidth} ${style.outlineColor}`, boxShadow: style.boxShadow };
    }, ref);
  await focusIt();
  const state = await call<(Record<string, unknown> & { path: string[]; viewportBox: Clip }) | null>(page, "focusState");
  const nothing = { clipVerified: false, focusPixelShare: null, indicatorColour: null, indicatorOver: null, indicatorRatio: null };
  if (!state || state.path.join(" >>> ") !== target.join(" >>> ")) {
    const rest = await styleOf();
    return { ...nothing, unfocusedOutline: rest.outline, unfocusedBoxShadow: rest.boxShadow, focusable: false, focusVisible: null, outline: null, outlineOffset: null, boxShadow: null, styleChanges: null, coveredBy: null, focusNotMeasured: "het element kreeg de focus niet: het is niet focusbaar" };
  }
  const picture = await focusPicture(page, ref);
  await page.evaluate(() => (window as unknown as { __loep: { deepActiveElement: () => HTMLElement | null } }).__loep.deepActiveElement()?.blur());
  // The comparison brings the transitions back to their end first; the style without focus is read after it.
  const compared = picture ? await compareWithoutFocus(page, picture) : null;
  const rest = await styleOf();
  await focusIt();
  // The element keeps focus, as it looks when that has settled.
  await call(page, "focusState");
  if (compared) {
    await writeFileAtomic(images.focused, compared.focused);
    await writeFileAtomic(images.unfocused, compared.unfocused);
  }
  const { focused: _focused, unfocused: _unfocused, focusNotMeasured = null, ...measured } = compared ?? { ...nothing, focused: null, unfocused: null, focusNotMeasured: "het element valt buiten het venster" };
  return {
    unfocusedOutline: rest.outline,
    unfocusedBoxShadow: rest.boxShadow,
    focusable: true,
    focusVisible: state.focusVisible as boolean,
    outline: state.outline as string,
    outlineOffset: state.outlineOffset as string,
    boxShadow: state.boxShadow as string,
    styleChanges: rest.outline !== state.outline || rest.boxShadow !== state.boxShadow,
    coveredBy: (state.coveredBy as string[] | null) ?? null,
    focusNotMeasured,
    ...measured,
  };
}
