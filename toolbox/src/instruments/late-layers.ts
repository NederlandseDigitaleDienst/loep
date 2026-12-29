import { call } from "../browser/call.ts";
import { LATE_LAYER } from "../lib/sitemodel.ts";
import type { Surface } from "../session/surface.ts";

/** Something that came over a page after a key or a click. */
export interface LateLayer {
  tag: string;
  path: string[];
  text: string;
  /** Share of the window it takes. */
  share: number;
  modal: boolean;
  /** Whether a recipe or a postcondition of the site model is about it. */
  known: boolean;
  after: "toets" | "klik";
}

/** Longer than the second a site often waits before it shows such a notice. */
const LATE_MS = 2000;
/** What only shows on focus gets this long to go away. */
const FOCUS_GONE_MS = 400;
/** From this share of the window on it is in the way; smaller is a button in a corner, which is a hint. A dialog always counts. */
const IN_THE_WAY_SHARE = 0.05;

/**
 * What comes over an opened page within two seconds of the first Tab, and, when nothing did, of a click on a spot where a
 * click operates nothing. `close` closes the blockers that are there from the start; what comes up after that counts as
 * well, because closing them is a first click too. Nothing that can change something at the site leaves the page
 * meanwhile, also not in a run that may send: a script that listens on the whole page hears the click.
 */
export async function lateLayers(surface: Surface, known: { selectors: string[]; frames: string[] }, close: () => Promise<void>): Promise<LateLayer[]> {
  const { page } = surface;
  await surface.context.route("**/*", (route) => (["GET", "HEAD", "OPTIONS"].includes(route.request().method()) ? route.fallback() : route.abort()));
  await call(page, "rememberLayers");
  await close();
  const look = async (after: LateLayer["after"]): Promise<LateLayer[]> => {
    await page.waitForTimeout(LATE_MS);
    await call(page, "dropFocus");
    await page.waitForTimeout(FOCUS_GONE_MS);
    // Null: a script of the page went to another document, and nothing can be compared.
    const found = await call<Omit<LateLayer, "after">[] | null>(page, "newLayers", known.selectors, known.frames);
    return (found ?? []).map((layer) => ({ ...layer, after }));
  };
  await page.keyboard.press("Tab");
  const afterKey = await look("toets");
  if (afterKey.length > 0) return afterKey;
  const spot = await call<{ x: number; y: number } | null>(page, "emptySpot");
  if (spot === null) return [];
  await page.mouse.click(spot.x, spot.y);
  return look("klik");
}

/** What the explorer has to do about the layers the model does not have: one line for the same layer on more page types. */
export function lateLayersNl(found: (LateLayer & { pageType: string; url: string })[]): { problems: string[]; hintsNl: string[] } {
  const problems: string[] = [];
  const hintsNl: string[] = [];
  const same = new Map<string, typeof found>();
  for (const layer of found) {
    const key = JSON.stringify([layer.tag, layer.text, layer.after]);
    same.set(key, [...(same.get(key) ?? []), layer]);
  }
  for (const layers of same.values()) {
    const [first] = layers as [(typeof found)[number]];
    const types = layers.map((layer) => `"${layer.pageType}"`);
    const where = `${types.length === 1 ? "paginatype" : "paginatypen"} ${types.length > 4 ? `${types.slice(0, 4).join(", ")} en ${types.length - 4} meer` : types.join(", ")} (gezien op ${first.url})`;
    const what = `${first.modal ? "een dialoog" : "een element"} (${first.tag}, "${first.text}", ${first.path.join(" >>> ")}, ${Math.round(first.share * 100)}% van het venster)`;
    const how = first.after === "toets" ? "nadat loep één keer op Tab drukte" : "nadat loep klikte op een plek waar niets te bedienen is";
    const seen = `${where}: binnen een paar seconden ${how}, kwam er ${what} over de pagina dat niet in het sitemodel staat.`;
    if (first.modal || first.share >= IN_THE_WAY_SHARE) {
      problems.push(
        `${seen} Een bezoeker krijgt dit ook. Leg het vast als blokkade: open een verse pagina, doe eerst de stap die het oproept (${first.after === "toets" ? "`key Tab`" : "een klik; probeer eerst of `key Tab` ook werkt"}), wacht tot het er is, sluit het, en zet in triggerSteps hoeveel stappen het oproepen. Komt het ook zonder dat de bezoeker iets doet, laat triggerSteps dan weg. De selector van de postconditie wijst het element zelf aan. Is het geen blokkade maar een onderdeel, leg het dan vast als onderdeel met een recept. Hoort het echt niet in het model, zet dat dan in acceptedGaps met check "${LATE_LAYER}" en een regel per pagina: ${layers.map((layer) => layer.url).join(", ")}.`,
      );
    } else hintsNl.push(`${seen} Het is klein. Kijk of het een onderdeel is dat het model mist, zoals een chatknop die pas later laadt.`);
  }
  return { problems, hintsNl };
}
