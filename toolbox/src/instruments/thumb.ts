import type { Page } from "playwright";
import { PNG } from "pngjs";
import { call } from "../browser/call.ts";
import { withWritesHeld } from "../browser/session.ts";
import { ownWorld } from "../browser/world.ts";
import { contrastRatio, floorRatio, type Rgb } from "../lib/contrast.ts";

/**
 * The thumb of a slider the page draws (#806). The box of such a slider can hold the track, the
 * thumb, a filled part and marks, so a line along its edge says nothing about the thumb. Which part
 * is the thumb is not guessed from its size or its place: loep moves the value one step with an
 * arrow key, as the keyboard probe does on every Tab stop, and the part that moves along with it is
 * the thumb. Then it puts the value back. What the thumb looks like is read by drawing the slider
 * twice, once with the thumb hidden: the pixels that change are the thumb, and the pixels right
 * outside them are the colours it meets. Without that evidence there is no ratio, only the reason.
 */

type Box = { x: number; y: number; width: number; height: number };

interface PseudoPart {
  pseudo: string;
  place: string;
  size: string;
  text: boolean;
}

interface Part {
  path: string[];
  where: string;
  rect: Box;
  ancestors: string[];
  text: boolean;
  pseudos: PseudoPart[];
}

export interface Parts {
  value: string | null;
  /** How far the window and the elements around the slider are scrolled. */
  scrolled: string;
  widget: string[];
  selfMayMove: boolean;
  /** A range input the browser draws: its thumb is the browser's own. */
  native: boolean;
  /** A range input or an element with the role slider. */
  slider: boolean;
  parts: Part[];
}

/** The part that draws the thumb: an element, or its ::before or ::after; for a slider of the browser its `::-webkit-slider-thumb`. */
export interface ThumbPart {
  path: string[];
  pseudo: string | null;
  /** The path joined, with the pseudo-element. */
  where: string;
}

export type ThumbSearch = { thumb: ThumbPart; key: string; restored: boolean } | { thumb: null; reason: string };

/** How the colours of a thumb were found, for the dossier and the judge. */
export interface ThumbReport {
  /** The part that moved with the value, or the thumb of the browser. */
  where: string;
  /** How loep knows it is the thumb. */
  found: string;
  /** Where the thumb is drawn: its pixels, in CSS pixels of the page. */
  box: Box;
  /** Each colour that touches a real share of the edge of the thumb, with the ratios of the edge and the middle of the thumb against it. */
  adjacent: { colour: string; share: number; edgeRatio: number; fillRatio: number }[];
  /** The middle of the thumb changes gradually: its colour is the one at the centre ("take the central color of that area", WCAG Understanding 1.4.11). */
  gradient?: true;
}

const ARROWS = [
  ["ArrowRight", "ArrowLeft"],
  ["ArrowLeft", "ArrowRight"],
] as const;
/** How long a moved thumb may take to come to rest, in steps of `SETTLE_MS`. */
const SETTLE_TRIES = 12;
const SETTLE_MS = 60;
/** A move of less than this, in CSS pixels, is rounding; a change of size of more is no move but a growing part, such as a filled track. */
const MOVE = 0.5;
const RESIZE = 1;

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const signature = (parts: Parts | null): string => (parts ? JSON.stringify(parts.parts.map((part) => [part.where, Math.round(part.rect.x * 2), Math.round(part.rect.y * 2), Math.round(part.rect.width * 2), Math.round(part.rect.height * 2), part.pseudos.map((pseudo) => pseudo.place + pseudo.size)])) : "");

/** The parts that moved between two readings and kept their size: elements, and pseudo-elements whose place changed. */
export function movedParts(before: Parts, after: Parts): (ThumbPart & { text: boolean; ancestors: string[] })[] {
  const later = new Map(after.parts.map((part) => [part.where, part]));
  const moved: (ThumbPart & { text: boolean; ancestors: string[] })[] = [];
  for (const part of before.parts) {
    const then = later.get(part.where);
    if (!then) continue;
    const shifted = Math.abs(then.rect.x - part.rect.x) > MOVE || Math.abs(then.rect.y - part.rect.y) > MOVE;
    const sameSize = Math.abs(then.rect.width - part.rect.width) <= RESIZE && Math.abs(then.rect.height - part.rect.height) <= RESIZE;
    if (shifted && sameSize) moved.push({ path: part.path, pseudo: null, where: part.where, text: part.text, ancestors: part.ancestors });
    for (const pseudo of part.pseudos) {
      const other = then.pseudos.find((entry) => entry.pseudo === pseudo.pseudo);
      if (other && other.place !== pseudo.place && other.size === pseudo.size) moved.push({ path: part.path, pseudo: pseudo.pseudo, where: `${part.where}${pseudo.pseudo}`, text: pseudo.text, ancestors: [...part.ancestors, part.where] });
    }
  }
  // What moves inside a part that moves, moves with it: only the outermost count.
  const elements = new Set(moved.filter((part) => part.pseudo === null).map((part) => part.where));
  return moved.filter((part) => !part.ancestors.some((where) => elements.has(where)));
}

/** Which of the parts that moved is the thumb; a reason when that does not follow. */
export function thumbOf(before: Parts, after: Parts): ThumbPart | string {
  const moved = movedParts(before, after);
  if (moved.length === 0) return "bij een stap met de pijltjestoetsen verschuift geen onderdeel van de schuif, dus welk onderdeel de knop is, blijkt niet";
  const widget = before.widget.join(" >>> ");
  if (!before.selfMayMove && moved.some((part) => part.where === widget)) return "alles rond de schuif verschuift samen met de waarde, dus waar de knop ophoudt, blijkt niet";
  const drawn = moved.filter((part) => !part.text);
  if (drawn.length === 0) return `wat met de waarde verschuift, is tekst (${moved.map((part) => part.where).join(", ")}), geen knop`;
  if (drawn.length > 1) return `meer onderdelen verschuiven los van elkaar met de waarde mee (${drawn.map((part) => part.where).join(", ")}), dus welk de knop is, blijkt niet`;
  return { path: drawn[0]!.path, pseudo: drawn[0]!.pseudo, where: drawn[0]!.where };
}

/**
 * Find the thumb of a slider the page draws by moving its value one step with an arrow key and
 * back. Focus goes back to where it was, and the window to where it was scrolled.
 */
export async function findThumb(page: Page, control: string[]): Promise<ThumbSearch> {
  const read = (): Promise<Parts | null> => call<Parts | null>(page, "sliderParts", control).catch(() => null);
  const settled = async (): Promise<Parts | null> => {
    let last = await read();
    for (let index = 0; index < SETTLE_TRIES; index++) {
      await wait(SETTLE_MS);
      const now = await read();
      if (signature(now) === signature(last)) return now;
      last = now;
    }
    return last;
  };
  if (!(await read())) return { thumb: null, reason: "de schuif is van de pagina verdwenen" };
  const url = page.url();
  const focused = await ownWorld(page).evaluate((chain: string[]) => {
    const library = (window as unknown as { __loep: { resolve: (chain: string[]) => HTMLElement | null } }).__loep;
    let active = document.activeElement;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    const element = library.resolve(chain);
    // Where focus was, and how far the window and each element around the slider were scrolled: all of it is put back.
    const scrolled: [Element | null, number, number][] = [[null, window.scrollX, window.scrollY]];
    for (let node: Element | null = element; node; node = (node.assignedSlot ?? node.parentElement ?? ((node.getRootNode() as ShadowRoot).host as Element | undefined) ?? null) as Element | null) scrolled.push([node, node.scrollLeft, node.scrollTop]);
    (globalThis as unknown as { __loepBefore: unknown }).__loepBefore = { focus: active && active !== document.body ? active : null, scrolled };
    element?.focus({ preventScroll: true });
    let now = document.activeElement;
    while (now?.shadowRoot?.activeElement) now = now.shadowRoot.activeElement;
    return element !== null && now === element;
  }, control);
  let found: ThumbSearch = { thumb: null, reason: "de schuif krijgt geen focus, dus loep kan de waarde niet met de pijltjestoetsen verschuiven om de knop te vinden" };
  try {
    if (!focused) return found;
    // Read with focus on the slider, as after a step: a thumb that grows or a ring that shows with focus is no move.
    const before = await settled();
    if (!before) return (found = { thumb: null, reason: "de schuif is van de pagina verdwenen" });
    // A step to find the thumb never needs to send: whatever the page sends on a new value is held back, also to a test environment.
    found = await withWritesHeld(page.context(), async (): Promise<ThumbSearch> => {
      let reason = "";
      for (const [key, back] of ARROWS) {
        await page.keyboard.press(key);
        const after = await settled();
        if (!after) return { thumb: null, reason: "na een stap van de schuif was de schuif van de pagina verdwenen" };
        const scrolled = after.scrolled !== before.scrolled;
        // Without a value, what moved tells whether the step did anything.
        const stepped = before.value !== null ? after.value !== before.value : signature(after) !== signature(before);
        if (!stepped) {
          // The value may stand at its end: the other way round is tried once. A scrolled page is put back at the end.
          reason = scrolled ? "de pijltjestoetsen verschuiven de pagina en niet de waarde van de schuif, dus welk onderdeel de knop is, blijkt niet" : "bij een stap met de pijltjestoetsen verschuift geen onderdeel van de schuif, dus welk onderdeel de knop is, blijkt niet";
          continue;
        }
        await page.keyboard.press(back);
        const again = await settled();
        // Back at the same value; a page may draw that a pixel apart from how it first drew it. Without a value, the parts tell.
        const restored = again !== null && (before.value !== null ? again.value === before.value : signature(again) === signature(before));
        if (page.url() !== url) return { thumb: null, reason: "na een stap van de schuif ging de pagina naar een ander adres" };
        if (scrolled) return { thumb: null, reason: "met de stap van de schuif schoof ook de pagina, dus wat met de waarde meeschuift, blijkt niet" };
        // The two readings after a key: both with the focus a key gives, such as a ring or a thumb that grows only with :focus-visible.
        const thumb = thumbOf(again ?? before, after);
        return typeof thumb === "string" ? { thumb: null, reason: thumb } : { thumb, key, restored };
      }
      return { thumb: null, reason };
    });
    return found;
  } finally {
    await ownWorld(page)
      .evaluate(() => {
        const state = (globalThis as unknown as { __loepBefore?: { focus: HTMLElement | null; scrolled: [Element | null, number, number][] } }).__loepBefore;
        if (!state) return;
        let active = document.activeElement;
        while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
        if (state.focus?.isConnected) state.focus.focus({ preventScroll: true });
        else {
          (active as HTMLElement | null)?.blur?.();
          // Blurred, a browser goes on with Tab from the slider; the body takes focus for a moment, so Tab starts from the top again.
          const previous = document.body.getAttribute("tabindex");
          document.body.setAttribute("tabindex", "-1");
          document.body.focus({ preventScroll: true });
          if (previous === null) document.body.removeAttribute("tabindex");
          else document.body.setAttribute("tabindex", previous);
        }
        for (const [node, left, top] of [...state.scrolled].reverse()) {
          if (node) node.scrollTo({ left, top, behavior: "instant" });
          else window.scrollTo({ left, top, behavior: "instant" });
        }
        delete (globalThis as unknown as { __loepBefore?: unknown }).__loepBefore;
      })
      .catch(() => undefined);
  }
}

const KEY_NL: Record<string, string> = { ArrowRight: "de pijltjestoets naar rechts", ArrowLeft: "de pijltjestoets naar links" };

/** How many pixels of the picture make one CSS pixel, where the browser can draw larger; in an embedded window the picture has the normal scale. */
const THUMB_SCALE = 4;

/** A part of the window drawn as it is now, in a larger scale where possible. `area` in CSS pixels of the window. */
export async function picture(page: Page, area: Box): Promise<PNG> {
  if (!page.mainFrame().parentFrame()) {
    const cdp = await page.context().newCDPSession(page);
    try {
      const [left, top] = await page.evaluate(() => [window.scrollX, window.scrollY] as [number, number]);
      const { data } = await cdp.send("Page.captureScreenshot", { format: "png", clip: { ...area, x: area.x + left, y: area.y + top, scale: THUMB_SCALE } });
      return PNG.sync.read(Buffer.from(data, "base64"));
    } finally {
      // Runtime is never turned on in this session (#808).
      await cdp.detach().catch(() => undefined);
    }
  }
  return PNG.sync.read(await page.screenshot({ clip: area, animations: "disabled" }));
}

/** Hide one part with a style sheet of loep's own, in the document or shadow root of the part; null when it is hidden. */
async function hide(page: Page, part: ThumbPart): Promise<string | null> {
  return ownWorld(page).evaluate(
    ([chain, pseudo]: [string[], string | null]) => {
      const library = (window as unknown as { __loep: { resolve: (chain: string[]) => Element | null } }).__loep;
      const element = library.resolve(chain);
      if (!element) return "de knop is van de pagina verdwenen";
      const root = element.getRootNode() as Document | ShadowRoot;
      const selector = chain[chain.length - 1]!;
      // The selector of the path is unique in a document; in a shadow root it starts below the root, so it is checked.
      if (root.querySelectorAll(selector).length !== 1) return "loep kan de knop niet los van de rest van de schuif verbergen";
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(`${selector}${pseudo ?? ""} { opacity: 0 !important; transition: none !important; }`);
      // Without a transition also while the thumb comes back, so it is back at once.
      const still = new CSSStyleSheet();
      still.replaceSync(`${selector}${pseudo ?? ""} { transition: none !important; }`);
      root.adoptedStyleSheets = [...root.adoptedStyleSheets, still, sheet];
      (globalThis as unknown as { __loepHidden: unknown }).__loepHidden = { root, sheet, still };
      if (pseudo?.startsWith("::-webkit")) return null;
      return getComputedStyle(element, pseudo).opacity === "0" ? null : "loep kan de knop niet verbergen: de pagina houdt hem zichtbaar";
    },
    [part.path, part.pseudo] as [string[], string | null],
  );
}

/** Show the thumb again; with `done` also take away the sheet that holds its transitions back. */
async function unhide(page: Page, done: boolean): Promise<void> {
  await ownWorld(page).evaluate((all: boolean) => {
    const state = globalThis as unknown as { __loepHidden?: { root: Document | ShadowRoot; sheet: CSSStyleSheet; still: CSSStyleSheet } };
    if (!state.__loepHidden) return;
    const { root, sheet, still } = state.__loepHidden;
    root.adoptedStyleSheets = root.adoptedStyleSheets.filter((entry) => entry !== sheet && (!all || entry !== still));
    if (all) delete state.__loepHidden;
  }, done);
}

export interface ThumbPictures {
  shown: PNG;
  hidden: PNG;
  /** Pixels of the pictures per CSS pixel. */
  scale: number;
  /** Where the pictures start, in CSS pixels of the window. */
  area: Box;
  /** How far the window was scrolled while they were drawn: the area plus this is where they start on the page. */
  scroll?: [number, number];
}

/**
 * The slider drawn as it is now, and drawn with the thumb hidden. Drawn a second time after the
 * thumb is back: what changed between the two is moving, and is not read.
 */
export async function thumbPictures(page: Page, part: ThumbPart, area: Box): Promise<ThumbPictures | string> {
  if (area.width * area.height > MAX_AREA) return "de knop is te groot om zo te meten";
  // Twice: a focus ring that fades after focus went back may still be changing the first time.
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) await wait(STILL_AGAIN_MS);
    const shown = await picture(page, area);
    let hidden: PNG;
    let again: PNG;
    try {
      const refused = await hide(page, part);
      if (refused) return refused;
      hidden = await picture(page, area);
      await unhide(page, false);
      again = await picture(page, area);
    } finally {
      await unhide(page, true).catch(() => undefined);
    }
    if (shown.data.equals(again.data)) return { shown, hidden, scale: shown.width / area.width, area };
  }
  return "de schuif verandert terwijl ze wordt gelezen";
}

/** The largest part of the window drawn for a thumb, in square CSS pixels. */
const MAX_AREA = 400 * 400;
const STILL_AGAIN_MS = 400;

/** Two pixels that differ by more than this, summed over red, green and blue, are not the same: the thumb is there. */
export const PAINTED = 24;
/** A colour that touches at least this share of the edge of the thumb is one it is set against. */
const ADJACENT_SHARE = 0.05;
/** Colours this close are one colour: the smoothing of an edge, a slight gradient. */
const SAME_COLOUR = 24;

const at = (image: PNG, index: number): Rgb => [image.data[index * 4]!, image.data[index * 4 + 1]!, image.data[index * 4 + 2]!];
const apart = (a: Rgb, b: Rgb): number => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
const hex = (colour: Rgb): string => `#${colour.map((value) => value.toString(16).padStart(2, "0")).join("")}`;

/** Which pixels differ between the two pictures by more than `threshold`. */
export function changed(shown: PNG, hidden: PNG, threshold: number): Uint8Array {
  const mask = new Uint8Array(shown.width * shown.height);
  for (let index = 0; index < mask.length; index++) if (apart(at(shown, index), at(hidden, index)) > threshold) mask[index] = 1;
  return mask;
}

/** For every pixel, how many steps (left, right, up, down) it lies from a pixel on the other side of the mask. */
function distances(mask: Uint8Array, width: number, height: number, inside: boolean): Int32Array {
  const distance = new Int32Array(mask.length).fill(-1);
  const queue: number[] = [];
  for (let index = 0; index < mask.length; index++) {
    if ((mask[index] === 1) !== inside) {
      distance[index] = 0;
      queue.push(index);
    }
  }
  for (let head = 0; head < queue.length; head++) {
    const index = queue[head]!;
    const [x, y] = [index % width, Math.floor(index / width)];
    for (const [nx, ny] of [
      [x - 1, y],
      [x + 1, y],
      [x, y - 1],
      [x, y + 1],
    ] as const) {
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const next = ny * width + nx;
      if (distance[next] !== -1) continue;
      distance[next] = distance[index]! + 1;
      queue.push(next);
    }
  }
  return distance;
}

/** The colours of some pixels, those within `SAME_COLOUR` of each other taken together, most common first, with their share. */
function groups(colours: Rgb[]): { colour: Rgb; share: number }[] {
  const counts = new Map<string, { colour: Rgb; count: number }>();
  for (const colour of colours) {
    const key = colour.join(",");
    const known = counts.get(key);
    if (known) known.count++;
    else counts.set(key, { colour, count: 1 });
  }
  const found: { colour: Rgb; count: number }[] = [];
  for (const entry of [...counts.values()].sort((a, b) => b.count - a.count)) {
    const near = found.find((group) => apart(group.colour, entry.colour) <= SAME_COLOUR);
    if (near) near.count += entry.count;
    else found.push({ ...entry });
  }
  return found.sort((a, b) => b.count - a.count).map((group) => ({ colour: group.colour, share: group.count / colours.length }));
}

export interface ThumbColours {
  /** The colour of the outer edge of the thumb, just inside its smoothing. */
  edge: Rgb;
  /** The colour of its middle; for a thumb that changes gradually, the colour at its centre. */
  fill: Rgb;
  gradient: boolean;
  adjacent: { colour: Rgb; share: number }[];
  /** The pixels of the thumb in the pictures. */
  box: Box;
}

/**
 * The colours of a thumb from the two pictures: its pixels are those that change when it is hidden.
 * Its edge is read a little inside, past the smoothing; what lies a little outside is what it is set
 * against, as it is drawn (another part of the slider or the page). A reason when it draws nothing,
 * runs off the picture, or has no colour around it that covers a real share of its edge.
 */
export function thumbColours(pictures: Pick<ThumbPictures, "shown" | "hidden" | "scale">): ThumbColours | string {
  const { shown, hidden, scale } = pictures;
  const { width, height } = shown;
  const mask = changed(shown, hidden, PAINTED);
  if (!mask.includes(1)) return "de knop tekent niets: verborgen of niet verborgen, de schuif ziet er hetzelfde uit. Of de stand op een andere manier te zien is, zoals aan een gevulde baan, meet je met contrast <ref> --between x1,y1,x2,y2";
  let [left, top, right, bottom] = [width, height, -1, -1];
  for (let index = 0; index < mask.length; index++) {
    if (!mask[index]) continue;
    const [x, y] = [index % width, Math.floor(index / width)];
    [left, top, right, bottom] = [Math.min(left, x), Math.min(top, y), Math.max(right, x), Math.max(bottom, y)];
  }
  if (left === 0 || top === 0 || right === width - 1 || bottom === height - 1) return "de knop loopt buiten het stuk van de pagina dat loep tekende";
  const inner = distances(mask, width, height, true);
  const outer = distances(mask, width, height, false);
  // Past the smoothing of the edge, which is about half a CSS pixel; at the normal scale that is the outermost pixel.
  const from = Math.max(1, Math.ceil(scale / 2));
  const edgePixels: Rgb[] = [];
  const deepPixels: Rgb[] = [];
  const aroundPixels: Rgb[] = [];
  for (let index = 0; index < mask.length; index++) {
    if (mask[index]) {
      if (inner[index]! >= from && inner[index]! <= Math.max(from, scale)) edgePixels.push(at(shown, index));
      if (inner[index]! > 2 * scale) deepPixels.push(at(shown, index));
    } else if (outer[index]! >= from && outer[index]! <= Math.max(from, scale) + Math.ceil(scale / 2)) aroundPixels.push(at(shown, index));
  }
  const edge = groups(edgePixels)[0]?.colour ?? groups([...mask.keys()].filter((index) => mask[index]).map((index) => at(shown, index)))[0]!.colour;
  const deep = groups(deepPixels);
  // One colour over most of the middle is its fill; otherwise it changes gradually, and the colour at the centre counts.
  const centre = Math.round((top + bottom) / 2) * width + Math.round((left + right) / 2);
  const gradient = deep.length > 0 && deep[0]!.share < 0.5 && mask[centre] === 1;
  // The centre of a ring is not the thumb: then the colour of most of the middle counts.
  const fill = deep.length === 0 ? edge : gradient && mask[centre] ? at(shown, centre) : deep[0]!.colour;
  const adjacent = groups(aroundPixels).filter((group) => group.share >= ADJACENT_SHARE);
  if (adjacent.length === 0) return "rond de knop ligt geen kleur die een groot deel van zijn rand raakt, zoals op een verloop: meet de grens die de stand laat zien met contrast <ref> --between x1,y1,x2,y2";
  return { edge, fill, gradient, adjacent, box: { x: left / scale, y: top / scale, width: (right - left + 1) / scale, height: (bottom - top + 1) / scale } };
}

/** WCAG 1.4.11 asks 3:1. */
const NON_TEXT = 3;

/** The outcome for a thumb: clear when its edge or middle reaches 3:1 against every colour it meets, a candidate otherwise. */
export function thumbOutcome(colours: ThumbColours): { outcome: "duidelijk" | "kandidaat"; outside: Rgb; edgeRatio: number; fillRatio: number; adjacent: ThumbReport["adjacent"] } {
  const adjacent = colours.adjacent.map((entry) => ({ colour: entry.colour, share: Math.round(entry.share * 100) / 100, edgeRatio: floorRatio(contrastRatio(colours.edge, entry.colour)), fillRatio: floorRatio(contrastRatio(colours.fill, entry.colour)) }));
  // The least contrasting colour it meets decides ("choose the least contrasting area to test", WCAG Understanding 1.4.11).
  const worst = [...adjacent].sort((a, b) => Math.max(a.edgeRatio, a.fillRatio) - Math.max(b.edgeRatio, b.fillRatio))[0]!;
  const clear = Math.max(worst.edgeRatio, worst.fillRatio) >= NON_TEXT;
  return { outcome: clear ? "duidelijk" : "kandidaat", outside: worst.colour, edgeRatio: worst.edgeRatio, fillRatio: worst.fillRatio, adjacent: adjacent.map((entry) => ({ ...entry, colour: hex(entry.colour) })) };
}

/** Room around the thumb in the pictures, in CSS pixels: the colours around it, and a ::before or ::after that sticks out of its element, are in it. */
const AROUND = 12;

/** The box of an element of the page in the window, brought into it first when it is not; and how to scroll back. */
async function intoWindow(page: Page, path: string[]): Promise<{ rect: Box; viewport: { width: number; height: number }; back: [number, number]; scroll: [number, number] } | null> {
  return ownWorld(page).evaluate((chain: string[]) => {
    const element = (window as unknown as { __loep: { resolve: (chain: string[]) => Element | null } }).__loep.resolve(chain);
    if (!element) return null;
    const back: [number, number] = [window.scrollX, window.scrollY];
    let rect = element.getBoundingClientRect();
    if (rect.bottom > innerHeight || rect.top < 0 || rect.right > innerWidth || rect.left < 0) {
      element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      rect = element.getBoundingClientRect();
    }
    return { rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height }, viewport: { width: innerWidth, height: innerHeight }, back, scroll: [window.scrollX, window.scrollY] as [number, number] };
  }, path);
}

/**
 * The pictures of a thumb, with room around it, and the same without the thumb; the window is
 * scrolled back afterwards. The room is taken around the element of the thumb, or around the
 * element whose ::before or ::after it is.
 */
export async function sliderPictures(page: Page, part: ThumbPart): Promise<ThumbPictures | string> {
  const placed = await intoWindow(page, part.path);
  if (!placed) return "de knop is van de pagina verdwenen";
  try {
    const { rect, viewport } = placed;
    const x = Math.max(0, Math.floor(rect.x - AROUND));
    const y = Math.max(0, Math.floor(rect.y - AROUND));
    const right = Math.min(viewport.width, Math.ceil(rect.x + rect.width + AROUND));
    const bottom = Math.min(viewport.height, Math.ceil(rect.y + rect.height + AROUND));
    if (right - x < 2 || bottom - y < 2) return "de knop staat niet in het venster";
    const pictures = await thumbPictures(page, part, { x, y, width: right - x, height: bottom - y });
    return typeof pictures === "string" ? pictures : { ...pictures, scroll: placed.scroll };
  } finally {
    await page.evaluate(([left, top]) => window.scrollTo({ left: left!, top: top!, behavior: "instant" }), placed.back).catch(() => undefined);
  }
}

export interface MeasuredThumb {
  outside: string | null;
  edge: string | null;
  fill: string | null;
  edgeRatio: number | null;
  fillRatio: number | null;
  outcome: "duidelijk" | "kandidaat" | "cantTell";
  reason?: string;
  thumb?: ThumbReport;
}

/** The reason that ends every answer without a thumb: what the judge does then. */
const POINT_IT_OUT = "Wijs de twee kanten van de grens die de stand laat zien aan en meet ze met contrast <ref> --between x1,y1,x2,y2";

/**
 * The contrast of the thumb of a slider the page draws, in the state the page is in now. `control`
 * is the slider as boundaryTargets gives it. The value is moved one step and back to find the
 * thumb; without a thumb the answer is `cantTell` with the reason.
 */
export async function thumbContrast(page: Page, control: { path: string[]; drawnBy?: string[] }): Promise<MeasuredThumb> {
  const none = { outside: null, edge: null, fill: null, edgeRatio: null, fillRatio: null };
  const search = await findThumb(page, control.path).catch((error: Error) => ({ thumb: null, reason: `de knop is niet gezocht: ${error.message.split("\n")[0]}` }) as ThumbSearch);
  if (!search.thumb) return { ...none, outcome: "cantTell", reason: `de pagina tekent de schuif zelf, en welk onderdeel de knop is, staat niet vast: ${search.reason}. ${POINT_IT_OUT}` };
  if (!search.restored) return { ...none, outcome: "cantTell", reason: `na een stap heen en terug had de schuif niet meer de waarde van ervoor, dus de knop is niet gemeten. ${POINT_IT_OUT}` };
  const pictures = await sliderPictures(page, search.thumb).catch((error: Error) => error.message.split("\n")[0]!);
  const colours = typeof pictures === "string" ? pictures : thumbColours(pictures);
  if (typeof colours === "string") return { ...none, outcome: "cantTell", reason: `de knop is ${search.thumb.where}, want die verschuift mee met de waarde, maar ${colours}${colours.includes("--between") ? "" : `. ${POINT_IT_OUT}`}` };
  const measured = thumbOutcome(colours);
  // On the page: where the pictures started in the window, and how far the window was scrolled then.
  const { area, scroll = [0, 0] } = pictures as ThumbPictures;
  const box = { x: Math.round(colours.box.x + area.x + scroll[0]), y: Math.round(colours.box.y + area.y + scroll[1]), width: Math.round(colours.box.width), height: Math.round(colours.box.height) };
  return {
    outside: hex(measured.outside),
    edge: hex(colours.edge),
    fill: hex(colours.fill),
    edgeRatio: measured.edgeRatio,
    fillRatio: measured.fillRatio,
    outcome: measured.outcome,
    thumb: { where: search.thumb.where, found: `verschuift mee als de waarde met ${KEY_NL[search.key] ?? search.key} een stap verandert; daarna is de waarde teruggezet`, box, adjacent: measured.adjacent, ...(colours.gradient ? { gradient: true as const } : {}) },
  };
}

/**
 * The part that draws the thumb of a slider: the browser's own thumb of a range input it draws, or
 * the part of a slider the page draws that moves with its value. Null for an element that is no
 * slider; a reason when the thumb is not found.
 */
export async function thumbPartOf(page: Page, path: string[]): Promise<ThumbPart | string | null> {
  const parts = await call<Parts | null>(page, "sliderParts", path).catch(() => null);
  if (!parts?.slider) return null;
  if (parts.native) return { path, pseudo: "::-webkit-slider-thumb", where: `${path.join(" >>> ")}::-webkit-slider-thumb` };
  const found = await findThumb(page, path);
  if (found.thumb && !found.restored) return "na een stap heen en terug had de schuif niet meer de waarde van ervoor";
  return found.thumb ?? found.reason;
}
