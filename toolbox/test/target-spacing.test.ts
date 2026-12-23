import assert from "node:assert/strict";
import { test } from "node:test";
import { underFixedLineNl, type TextUnderFixedLayers, type UnderFixedLine } from "../src/instruments/overflow.ts";
import { clearsWhenScrolledNl, spacing, tooClose, type ScrollPlace, type Target } from "../src/instruments/target.ts";
import { targetSize, zoom } from "../src/lib/extractors.ts";
import type { PageData, RunData } from "../src/lib/rundata.ts";

// The sitemap of Berkenveen at 320 by 640, as measured: the link "Raadsvergadering terugkijken" at
// y=617 and the fixed chat button at y=580 to 624 in the window. At the top of the page the button is
// within the circle of 24 pixels around the link; after 60 pixels of scrolling it is not.
const WINDOW = 640;
const chatBox = (scrollY: number) => ({ x: 120, y: 580 + scrollY, width: 184, height: 44 });
const chat: Target = { tag: "button", text: "Chat met ons", path: [".chat > button"], box: chatBox(0), width: 184, height: 44, inlineInText: false, pinned: { layer: [".chat"], position: "fixed" } };
const base: Target = { tag: "a", text: "Raadsvergadering terugkijken", path: ["#sitemap a:nth-of-type(9)"], box: { x: 24, y: 617, width: 210, height: 18 }, width: 210, height: 18, inlineInText: false };
const above: Target = { ...base, text: "Nieuws", path: ["#sitemap a:nth-of-type(8)"], box: { ...base.box, y: 593 } };

/** The places where a target at page y `top` stands whole in the window, each 20 pixels, with the chat button near when it is within 48 pixels. */
function placesFor(top: number, height: number, all: Target[], onTop: (scrollY: number) => boolean = () => true): ScrollPlace[] {
  const places: ScrollPlace[] = [];
  for (let scrollY = Math.max(0, top + height - WINDOW); scrollY <= top; scrollY += 20) {
    const box = chatBox(scrollY);
    const gap = Math.max(0, box.y - (top + height), top - (box.y + box.height));
    places.push({ scrollY, onTop: onTop(scrollY), near: gap < 48 ? [{ index: all.indexOf(chat), box }] : [] });
  }
  return places;
}
const withPlaces = (target: Target, all: Target[], onTop?: (scrollY: number) => boolean): Target => Object.assign(target, { scroll: { scrollY: 0, places: placesFor(target.box.y, target.box.height, all, onTop) } });

test("a fixed button next to a small target only at the top of the page leaves it room", () => {
  const link = { ...base };
  const all = [above, link, chat];
  withPlaces(link, all);
  const room = spacing(link, all);
  assert.equal(room.tooCloseTo, null);
  assert.equal(room.clearsWhenScrolled?.text, "Chat met ons");
  assert.equal(room.clearsWhenScrolled?.position, "fixed");
  assert.equal(room.clearsWhenScrolled?.scrolledBy, 60, "the nearest position with room");
  assert.equal(tooClose(link, all), null);
  // Without the scroll positions, the boxes of the top of the page are all there is: too close.
  const { scroll: _scroll, ...flat } = link;
  assert.equal(tooClose(flat, [above, flat, chat])?.text, "Chat met ons");
});

test("B1: a position where something is painted over the target does not count as room", () => {
  // An opaque fixed header covers the link wherever the chat button is out of its circle.
  const link = { ...base };
  const all = [above, link, chat];
  withPlaces(link, all, (scrollY) => scrollY < 40);
  assert.equal(spacing(link, all).tooCloseTo?.text, "Chat met ons", "only covered positions are clear of the button");
  // Covered everywhere: the measurement itself decides.
  withPlaces(link, all, () => false);
  assert.equal(spacing(link, all).tooCloseTo?.text, "Chat met ons");
});

test("a fixed bar that lies over a small target at every scroll position still makes it too close", () => {
  const bar: Target = { ...chat, text: "Menu", path: [".balk button"], box: { x: 0, y: WINDOW - 60, width: 320, height: 60 }, width: 320, height: 60, pinned: { layer: [".balk"], position: "fixed" } };
  const last: Target = { ...base, text: "Laatste", path: ["#laatste"], box: { ...base.box, y: 1500 } };
  const all = [last, bar];
  // The last link of the page: at the end the bar lies over the bottom 60 pixels of the window, right under it.
  last.scroll = { scrollY: 0, places: [880, 900, 917].map((scrollY) => ({ scrollY, onTop: true, near: [{ index: 1, box: { x: 0, y: scrollY + WINDOW - 60, width: 320, height: 60 } }] })) };
  assert.equal(spacing(last, all).tooCloseTo?.text, "Menu", "also when the measurement at the top of the page did not see them together");
  assert.equal(spacing(last, all).clearsWhenScrolled, undefined);
});

test("S1: a fixed control inside a focusable wrapper around the whole page is not too close to the wrapper", () => {
  const wrapper: Target = { tag: "div", text: "", path: ["#___gatsby > div"], box: { x: 0, y: 0, width: 320, height: 3000 }, width: 320, height: 3000, inlineInText: false };
  const button: Target = { ...chat, text: "?", path: ["#help"], box: { x: 290, y: 600, width: 20, height: 20 }, width: 20, height: 20 };
  assert.equal(tooClose(button, [wrapper, button])?.where, "#___gatsby > div", "without the DOM, another layer is not nested");
  const inside = { ...button, inside: [0] };
  assert.equal(tooClose(inside, [wrapper, inside]), null, "the wrapper holds the button in the DOM");
  // A neighbour that is no ancestor still counts.
  const link: Target = { ...base, box: { x: 270, y: 600, width: 18, height: 18 }, width: 18 };
  assert.equal(tooClose(inside, [wrapper, inside, link])?.text, base.text);
});

test("S2: of a fixed and a real neighbour, the one too close at every visible position is named, from the target's own layer first", () => {
  const link = { ...base };
  const real: Target = { ...above, box: { ...above.box, y: 630 } };
  // The chat button comes first in the DOM.
  const all = [chat, real, link];
  withPlaces(link, all);
  const room = spacing(link, all);
  assert.equal(room.tooCloseTo?.text, "Nieuws");
  assert.equal(room.clearsWhenScrolled, undefined);
  // Without scroll positions the neighbour in the same layer is still named first.
  const { scroll: _scroll, ...flat } = link;
  assert.equal(tooClose(flat, [chat, real, flat])?.text, "Nieuws");
});

test("S7: the sentence states the measurement, with the position, and no verdict", () => {
  const link = { ...base };
  const all = [above, link, chat];
  withPlaces(link, all);
  const sentence = clearsWhenScrolledNl(spacing(link, all).clearsWhenScrolled!);
  assert.equal(sentence, 'Het vaste element button "Chat met ons" ligt bovenaan de pagina binnen de cirkel van 24 pixels om het doel. Na 60 pixels naar beneden scrollen staat het doel helemaal in beeld, ligt er niets overheen en raakt de cirkel geen ander doel.');
  assert.doesNotMatch(sentence, /geen fout|één scrollpositie/);
  assert.match(clearsWhenScrolledNl({ tag: "a", text: "x", where: "a", position: "sticky", fromScrollY: 300, scrolledBy: -40 }), /ligt bij 300 pixels gescrold .* Na 40 pixels naar boven scrollen/);
});

const page = (label: string, extra: Record<string, unknown>): PageData => {
  const probe = { horizontalScroll: false, scrollWidth: 640, viewportWidth: 640, offenders: [], clipped: [], visibleControls: [] };
  return { label, item: { url: `https://site.nl/${label}` }, dir: `pages/${label}`, facts: { links: [], controls: [] }, targets: [], reflow: probe, zoom200: probe, portrait: probe, ...extra } as unknown as PageData;
};
const runOf = (...pages: PageData[]): RunData => ({ pages, states: null, contrast: null, dir: "", inventory: { totals: {} }, sample: { items: [] } }) as unknown as RunData;
const withRegion = (target: Target) => ({ ...target, region: "main", visible: true });

test("the dossier of 2.5.8 says in a sentence what was measured at the top of the page and after scrolling", () => {
  const link = { ...base };
  const higher = { ...above };
  const all = [higher, link, chat];
  withPlaces(link, all);
  withPlaces(higher, all);
  const run = runOf(page("P1", { smallest: { viewport: { width: 320, height: 640 }, targets: all.map(withRegion) } }));
  const result = targetSize(run, "2.5.8") as { at320: { smallerThanMinimum: unknown[]; enoughRoomAfterScrolling: { name: string; spacing: string }[] } };
  assert.deepEqual(result.at320.smallerThanMinimum, []);
  const row = result.at320.enoughRoomAfterScrolling.find((entry) => entry.name === "Raadsvergadering terugkijken");
  assert.ok(row);
  assert.match(row.spacing, /^genoeg ruimte na scrollen\. Het vaste element button "Chat met ons" ligt bovenaan de pagina binnen de cirkel/);
});

test("the rows of 2.5.8 keep a target with room after scrolling apart from the same target with room everywhere", () => {
  // The same link on two pages: next to the chat button at the top of one, far from it on the other.
  const near = { ...base };
  const nearAll = [above, near, chat];
  withPlaces(near, nearAll);
  const far: Target = { ...base, box: { ...base.box, x: 24, y: 200 } };
  const farAll = [{ ...above, box: { ...above.box, y: 176 } }, far, chat];
  const run = runOf(page("P1", { targets: nearAll.map(withRegion) }), page("P2", { targets: farAll.map(withRegion) }));
  const result = targetSize(run, "2.5.8") as { enoughRoom: { rows: number }; enoughRoomAfterScrolling: { pages: string }[] };
  assert.equal(result.enoughRoomAfterScrolling.length, 1);
  assert.match(result.enoughRoomAfterScrolling[0]!.pages, /P1/);
  assert.doesNotMatch(result.enoughRoomAfterScrolling[0]!.pages, /P2/, "the page where it has room anyway is a row of its own");
});

test("the dossier of 1.4.4 splits text under a fixed element into lost, readable after scrolling and not measured", () => {
  const line = (text: string, extra: Partial<UnderFixedLine>): UnderFixedLine => ({ tag: "p", text, path: [`p.${text.length}`], region: "main", layer: { tag: "button", text: "Chat met ons", path: [".chat > button"], position: "fixed" }, scrollY: 0, coveredAt: 0, outcome: "readable", ...extra });
  const readable = line("Een aanvraag blijft een jaar in dit overzicht staan nadat de gemeente heeft beslist.", { clearsAt: 64 });
  const lost = line("Dit is de laatste zin van de pagina.", { outcome: "lost", placesTried: 12, coveredAt: 900 });
  const shell = line("Tekst in een eigen scrollgebied.", { outcome: "notMeasured", reasonNl: "de regel staat in main, dat zelf scrolt; loep scrolt alleen het venster" });
  const underFixedLayers: TextUnderFixedLayers = { scrollY: 0, scrollLocked: false, lines: [readable, lost, shell], linesNotFollowed: 7, textNodesNotExamined: 0, excludedLayers: [{ tag: "div", text: "Cookies", path: ["#cookies"], position: "fixed", reasonNl: "dialoog" }] };
  const probe = { horizontalScroll: false, scrollWidth: 640, viewportWidth: 640, offenders: [], clipped: [], visibleControls: [], underFixedLayers };
  const result = zoom(runOf(page("P1", { zoom200: probe })), "1.4.4") as { textUnderFixedLayers: Record<string, { textNl: string }[]> & { linesNotFollowed: { page: string; lines: number }[]; layersLeftOut: unknown[]; method: string } };
  const under = result.textUnderFixedLayers;
  assert.equal(under.readableAfterScrolling![0]!.textNl, 'Het vaste element button "Chat met ons" ligt bovenaan de pagina over een regel van p "Een aanvraag blijft een jaar in dit overzicht staan nadat de". Na 64 pixels naar beneden scrollen staat de hele regel in beeld en ligt er niets vasts overheen.');
  assert.equal(under.lostAtEveryScrollPosition![0]!.textNl, 'Het vaste element button "Chat met ons" ligt bij 900 pixels gescrold over een regel van p "Dit is de laatste zin van de pagina.". Op geen van de 12 scrollposities waarop de hele regel in beeld staat, is de regel vrij.');
  assert.match(under.notMeasured![0]!.textNl, /Of scrollen de regel laat zien, is niet gemeten: de regel staat in main/);
  assert.deepEqual(under.linesNotFollowed, [{ page: "P1", lines: 7 }]);
  assert.equal(under.layersLeftOut.length, 1);
  assert.doesNotMatch(JSON.stringify(under), /geen verlies|Er gaat geen tekst verloren/);
  assert.match(underFixedLineNl({ ...lost, scrollLocked: true }), /De pagina laat zich niet scrollen/);
});
