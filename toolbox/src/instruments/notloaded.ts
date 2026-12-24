import type { BrowserContext, Page, Request, Route } from "playwright";
import { orNotMeasured, type NotMeasured } from "../lib/not-measured.ts";
import { isTrackingHost, registrableDomain } from "../lib/meaningful-write.ts";
import { BUSY_STATUS, CONNECTION_LOST, onSite } from "../session/safety.ts";
import { pattern } from "./change.ts";
import { ensureHelpers } from "./methods/capsule.ts";

/**
 * A part of another party on a page, such as a function that reads the page aloud, can show an error because
 * its own request did not get through in this run: loep held it back, or the connection broke off. A visitor
 * does not see that error, so it is no content of the site (#973). An error that every visitor gets is.
 *
 * What a part shows because of its request is measured, not guessed from its words: the page is loaded with the
 * request kept waiting. What is there while it waits, has nothing to do with it. Then the request fails the way
 * it did, and what appears only then is there because it failed.
 */

/** Why a request failed in this run while it may well work for a visitor. */
export type MissedWhy = "held" | "lost" | "busy";

export interface OutsideMiss {
  /** The owner of the host, such as `voorlezen.example`. */
  party: string;
  method: string;
  /** Host and path, without the query. */
  address: string;
  why: MissedWhy;
  /** The status with which a busy server answered. */
  status?: number;
}

export interface PartNotLoaded {
  party: string;
  requests: { method: string; address: string; why: MissedWhy }[];
  /** What appeared only once those requests failed, in two loads. Empty: nothing on the page depends on them. */
  texts: { text: string; where: string }[];
}

export interface PartsNotLoaded {
  parts: PartNotLoaded[];
  /** Parties whose requests failed and of which it is not known what depends on them, with why. */
  undecided: { party: string; reasonNl: string }[];
}

/** The requests that put something on a page. An image or a count of visits that fails shows no text. */
const CONTENT_TYPES = new Set(["script", "fetch", "xhr"]);

const addressOf = (url: string): { host: string; address: string } | null => {
  try {
    const { host, pathname, protocol } = new URL(url);
    return protocol === "http:" || protocol === "https:" ? { host, address: `${host}${pathname}` } : null;
  } catch {
    return null;
  }
};

/**
 * Note every request of another party that did not get through in a context for a reason of this run. Not what every
 * visitor misses too: a file that does not exist, a host that is not there, a rule of the browser or of the site itself.
 */
export function watchOutsideMisses(context: BrowserContext, siteHosts: string[], noted: (miss: OutsideMiss) => void): void {
  const note = (request: Request, why: MissedWhy, status?: number): void => {
    const target = addressOf(request.url());
    if (!target || !CONTENT_TYPES.has(request.resourceType()) || onSite({ siteHosts }, request.url()) || isTrackingHost(target.host)) return;
    noted({ party: registrableDomain(target.host), method: request.method(), address: target.address, why, ...(status === undefined ? {} : { status }) });
  };
  context.on("requestfailed", (request) => {
    const error = request.failure()?.errorText ?? "";
    if (/BLOCKED_BY_CLIENT/.test(error)) note(request, "held");
    else if (CONNECTION_LOST.test(error)) note(request, "lost");
  });
  context.on("response", (response) => {
    if (BUSY_STATUS.has(response.status())) note(response.request(), "busy", response.status());
  });
}

const keyOf = (method: string, address: string): string => `${method} ${address}`;

/** A page that is about to load, in a context of its own. `load` waits with closing what covers the page until `mayDismiss`. */
export interface LoadingPage {
  context: BrowserContext;
  /** The tab, before anything was loaded in it. */
  tab: Page;
  load: (mayDismiss: Promise<void>) => Promise<Page>;
}

/**
 * How long nothing happens while the requests wait, per load. Text that comes by itself a fixed time after loading would
 * have to come right after both: the second wait begins after the first load stopped looking.
 */
const WAITS_MS = [2000, 5000] as const;
/** How long after the requests failed the page is read for what appears. */
const AFTER_MS = 2500;
const POLL_MS = 250;
/** A page that is still not loaded this long after a request began to wait, waits for it. */
const HOLDS_LOAD_MS = 3000;
const LOAD_MS = 60_000;
const MAX_PARTIES = 5;
const MAX_TEXTS = 30;

type PlacedText = PartNotLoaded["texts"][number];
/** Every piece of visible text with the places where it stands: the same words can stand on the page already, such as a second "[?]". */
type Texts = Map<string, string[]>;

async function textsOf(page: Page): Promise<Texts> {
  await ensureHelpers(page);
  const found = await page.evaluate(() => {
    const { where } = (window as unknown as { __loepm: { where: (element: Element) => string | null } }).__loepm;
    const rows: { text: string; where: string }[] = [];
    const visit = (root: Node): void => {
      for (const node of root.childNodes) {
        if (node instanceof Element) {
          if (["script", "style", "noscript", "template"].includes(node.localName)) continue;
          if (node.shadowRoot) visit(node.shadowRoot);
          visit(node);
        } else if (node.nodeType === Node.TEXT_NODE) {
          const text = (node.textContent ?? "").replace(/\s+/g, " ").trim();
          const element = node.parentElement ?? (node.parentNode as ShadowRoot | null)?.host ?? null;
          if (!text || !element?.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
          const place = where(element);
          if (place) rows.push({ text, where: place });
        }
      }
    };
    visit(document.body);
    return rows;
  });
  const texts: Texts = new Map();
  for (const { text, where } of found) texts.set(text, [...(texts.get(text) ?? []), where]);
  return texts;
}

/** What the page changes while nothing happens: the words, without their digits, and the places where they stand. */
class ByItself {
  private readonly patterns = new Set<string>();
  private readonly places = new Set<string>();

  note(earlier: Texts, later: Texts): void {
    for (const { text, where } of [...newIn(later, earlier), ...newIn(earlier, later)]) {
      this.patterns.add(pattern(text));
      this.places.add(where);
    }
  }

  has({ text, where }: PlacedText): boolean {
    return this.patterns.has(pattern(text)) || this.places.has(where);
  }
}

/** What stands in `after` more often than in `before`, at its new places. Text that only moved to another place is not new. */
function newIn(after: Texts, before: Texts): PlacedText[] {
  return [...after].flatMap(([text, places]) => {
    const known = before.get(text) ?? [];
    const fresh = places.filter((place) => !known.includes(place));
    return fresh.length === 0 || fresh.length > places.length - known.length ? [] : fresh.map((where) => ({ text, where }));
  });
}

/** Everything that is asked of a party, held until `fail`, and then answered as it was in the measurement. */
class Waiting {
  private readonly gate: Promise<void>;
  private open: () => void = () => undefined;
  /** When the first of these requests began to wait; null when the page asked for none. */
  since: number | null = null;
  readonly party: string;
  private readonly missed: Map<string, OutsideMiss>;

  constructor(party: string, missed: OutsideMiss[]) {
    this.party = party;
    this.missed = new Map(missed.map((miss) => [keyOf(miss.method, miss.address), miss]));
    this.gate = new Promise((resolve) => (this.open = resolve));
  }

  async install(context: BrowserContext): Promise<void> {
    await context.route(
      (url) => [...this.missed.values()].some((miss) => miss.address === `${url.host}${url.pathname}`),
      async (route: Route) => {
        const target = addressOf(route.request().url());
        const miss = target && this.missed.get(keyOf(route.request().method(), target.address));
        if (!miss) return route.fallback();
        this.since ??= performance.now();
        await this.gate;
        // The context can be closed by the time the request may go on.
        // empty: nothing is read from the answer
        await (miss.why === "held" ? route.abort("blockedbyclient") : miss.why === "lost" ? route.abort("connectionreset") : route.fulfill({ status: miss.status ?? 503, body: "" })).catch(() => undefined);
      },
    );
  }

  fail(): void {
    this.open();
  }
}

/** What one load showed per party: the texts that appeared once its requests failed, or why that is not known. */
type Shown = Map<string, { texts: PlacedText[] } | { reasonNl: string }>;

async function oneLoad(opening: LoadingPage, waiting: Waiting[], waitMs: number, byItself: ByItself, withoutParty: (party: string) => Promise<Texts>): Promise<Shown> {
  const shown: Shown = new Map();
  let mayDismiss: () => void = () => undefined;
  const dismissAllowed = new Promise<void>((resolve) => (mayDismiss = resolve));
  let page: Page | null = null;
  let failed: unknown = null;
  const loaded = opening.load(dismissAllowed).then(
    (result) => void (page = result),
    (error: unknown) => void (failed = error ?? new Error("onbekend")),
  );
  const dismissOnceLoaded = opening.tab.waitForEvent("load", { timeout: LOAD_MS }).then(
    () => true,
    () => false,
  );
  let holdsLoad = false;
  let fired = false;
  void dismissOnceLoaded.then((yes) => (fired = yes));
  const until = performance.now() + LOAD_MS;
  while (page === null && failed === null && performance.now() < until) {
    // The load event came without the requests: the page is loaded as every other measurement loads it.
    if (fired) {
      mayDismiss();
      await loaded;
      break;
    }
    if (waiting.some((entry) => entry.since !== null && performance.now() - entry.since > HOLDS_LOAD_MS)) {
      holdsLoad = true;
      break;
    }
    await opening.tab.waitForTimeout(POLL_MS);
  }
  if (failed !== null) throw failed;
  if (page === null && !holdsLoad) throw new Error("de pagina laadde niet op tijd");
  const seen = page ?? opening.tab;
  if (holdsLoad && (await seen.evaluate(() => document.readyState)) === "loading") {
    // The rest of the page comes after this request too, so what appears says nothing about the part.
    for (const entry of waiting) entry.fail();
    mayDismiss();
    await loaded;
    return new Map(waiting.map((entry) => [entry.party, { reasonNl: "de pagina bouwt pas verder als het verzoek klaar is, dus wat daarna verschijnt zegt niets over het onderdeel" }]));
  }
  for (const entry of waiting) {
    // A page can ask for it only some time after it loaded.
    for (let waited = 0; entry.since === null && waited < waitMs; waited += POLL_MS) await seen.waitForTimeout(POLL_MS);
    if (entry.since === null) {
      shown.set(entry.party, { reasonNl: "de pagina deed het verzoek niet nog een keer" });
      continue;
    }
    // "Loading" at the place of the part comes with the request: that is no text that changes by itself.
    await seen.waitForTimeout(POLL_MS);
    let before = await textsOf(seen);
    for (let waited = 0; waited < waitMs; waited += POLL_MS) {
      await seen.waitForTimeout(POLL_MS);
      const now = await textsOf(seen);
      byItself.note(before, now);
      before = now;
    }
    entry.fail();
    const texts = new Map<string, PlacedText>();
    for (let waited = 0; waited < AFTER_MS; waited += POLL_MS) {
      await seen.waitForTimeout(POLL_MS);
      for (const entry of newIn(await textsOf(seen), before)) texts.set(`${entry.text} ${entry.where}`, entry);
    }
    // The load event waited too, and scripts of the site can wait for that: what they show is there without this party as well.
    const without = holdsLoad && texts.size > 0 ? await withoutParty(entry.party) : new Map<string, string[]>();
    shown.set(entry.party, { texts: [...texts.values()].filter((text) => !without.has(text.text) && !byItself.has(text)) });
  }
  mayDismiss();
  return shown;
}

/**
 * Which text on a page is there only because requests of another party failed in this run. `open` gives the page before it
 * loads. Two loads, with different waits: only what appeared in both counts.
 */
export async function partsNotLoaded(missed: OutsideMiss[], open: () => Promise<LoadingPage>): Promise<PartsNotLoaded> {
  const perParty = new Map<string, Map<string, OutsideMiss>>();
  for (const miss of missed) {
    const own = perParty.get(miss.party) ?? new Map<string, OutsideMiss>();
    own.set(keyOf(miss.method, miss.address), miss);
    perParty.set(miss.party, own);
  }
  // Which request fails first differs from one load to the next: the outcome keeps a fixed order.
  const parties = [...perParty].sort(([a], [b]) => a.localeCompare(b));
  const result: PartsNotLoaded = { parts: [], undecided: parties.slice(MAX_PARTIES).map(([party]) => ({ party, reasonNl: `niet nagegaan: loep gaat per pagina hooguit ${MAX_PARTIES} partijen na` })) };
  const inLoad = async <T>(work: (opening: LoadingPage) => Promise<T>): Promise<T> => {
    const opening = await open();
    try {
      return await work(opening);
    } finally {
      await opening.context.close();
    }
  };
  /** The text of the page when nothing of the party is let through at all. */
  const withoutParty = (party: string): Promise<Texts> =>
    inLoad(async (opening) => {
      await opening.context.route((url) => registrableDomain(url.host) === party, (route) => route.abort("blockedbyclient"));
      return textsOf(await opening.load(Promise.resolve()));
    });
  const left = new Map(parties.slice(0, MAX_PARTIES).map(([party, misses]) => [party, { misses: [...misses].sort(([a], [b]) => a.localeCompare(b)).map(([, miss]) => miss), texts: null as PlacedText[] | null }]));
  const byItself = new ByItself();
  for (const waitMs of WAITS_MS) {
    if (left.size === 0) break;
    await inLoad(async (opening) => {
      const waiting = [...left].map(([party, { misses }]) => new Waiting(party, misses));
      for (const entry of waiting) await entry.install(opening.context);
      const shown = await oneLoad(opening, waiting, waitMs, byItself, withoutParty);
      for (const [party, outcome] of shown) {
        const known = left.get(party)!;
        if ("reasonNl" in outcome) {
          result.undecided.push({ party, reasonNl: outcome.reasonNl });
          left.delete(party);
          continue;
        }
        // By the words: what other parties add on the way can give the same text another place in the next load.
        const before = known.texts?.map(({ text }) => text) ?? null;
        known.texts = outcome.texts.filter(({ text }) => before === null || before.includes(text)).slice(0, MAX_TEXTS);
      }
    });
    // Nothing appeared: no second load is needed to know that nothing depends on it.
    for (const [party, known] of [...left])
      if (known.texts?.length === 0) {
        result.parts.push({ party, requests: known.misses.map(({ method, address, why }) => ({ method, address, why })), texts: [] });
        left.delete(party);
      }
  }
  for (const [party, known] of left) result.parts.push({ party, requests: known.misses.map(({ method, address, why }) => ({ method, address, why })), texts: known.texts ?? [] });
  result.parts.sort((a, b) => a.party.localeCompare(b.party));
  return result;
}

/** The same, or that it was not measured: a page that does not load this way keeps its other measurements. */
export const partsNotLoadedOrReason = (missed: OutsideMiss[], open: () => Promise<LoadingPage>): Promise<PartsNotLoaded | NotMeasured> => orNotMeasured("welke tekst van een andere partij er alleen staat omdat een verzoek in deze run mislukte", partsNotLoaded(missed, open));
