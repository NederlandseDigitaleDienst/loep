import assert from "node:assert/strict";
import { test } from "node:test";
import { missedInPicture, pictureNoteNl } from "../src/commands/gate.ts";
import { pictureOwedNl } from "../src/commands/modelsweep.ts";
import { effectRefusalNl, regionPlaceNl, type Effect } from "../src/session/effect.ts";

/** When check-site refuses a component's recipe for what it changed, and what the tile of a state says about where it is. */

const nothing: Effect = {
  appeared: [],
  appearedCount: 0,
  controls: [],
  disappeared: [],
  disappearedCount: 0,
  flipped: [],
  restyled: 0,
  textChanged: 0,
  companions: 0,
  control: { path: ["#knop"], tag: "button", text: "Toon", changed: [] },
  url: { before: "https://example.nl/a", after: "https://example.nl/a", pathChanged: false },
  pageReplaced: false,
  region: null,
  pageHeight: 2000,
  postInChange: null,
  postMatched: null,
};
const visible = { kind: "visible" as const, selector: "#paneel" };
const own = { endType: "a", pageTypes: ["a"], siteWide: false };

test("an effect other than something appearing is no reason to refuse", () => {
  assert.match(effectRefusalNl(nothing, visible, own) ?? "", /Alleen button "Toon" veranderde\./);
  const flip = (attribute: string, from: string | null, to: string | null, control = false) => ({ path: ["#x"], tag: "div", attribute, from, to, control });
  for (const effect of [
    { ...nothing, flipped: [flip("aria-selected", "false", "true"), flip("aria-selected", "true", "false")] },
    { ...nothing, flipped: [flip("aria-pressed", "true", "false", true)] },
    { ...nothing, flipped: [flip("paused", "true", "false")] },
    { ...nothing, flipped: [flip("aria-expanded", "false", "true", true)] },
    { ...nothing, restyled: 1 },
    { ...nothing, textChanged: 2 },
    // A list a filter narrows: something went away and nothing closed.
    { ...nothing, disappearedCount: 4, disappeared: [{ path: ["#p1"], tag: "li", text: "Paspoort", box: { x: 0, y: 0, width: 10, height: 10 } }] },
    // An anchor or a query is the same page; a page that was replaced by one with the same path changed everything.
    { ...nothing, url: { before: "https://example.nl/a", after: "https://example.nl/a?soort=nieuws#onder", pathChanged: false }, pageReplaced: true },
  ]) assert.equal(effectRefusalNl(effect, visible, own), null, JSON.stringify(effect));
});

test("a recipe that ends closed is told so", () => {
  const closed = { ...nothing, flipped: [{ path: ["#blok"], tag: "details", attribute: "open", from: "true", to: "false", control: false }], disappearedCount: 1, disappeared: [{ path: ["#blok > p"], tag: "p", text: "Uitleg", box: { x: 0, y: 0, width: 10, height: 10 } }] };
  assert.match(effectRefusalNl(closed, visible, own) ?? "", /wel ging iets dicht of weg: #blok ging dicht; p "Uitleg" verdween\. Het recept eindigt dus dicht\. Is dicht de bedoelde toestand, gebruik dan de postconditie "gone"/);
  assert.equal(effectRefusalNl(closed, { kind: "gone", selector: "#blok > p" }, own), null, "closing was the point");
});

test("a postcondition that holds for something the recipe did not change is refused", () => {
  const effect = { ...nothing, appearedCount: 1, appeared: [{ path: ["#paneel"], tag: "div", text: "Openingstijden", box: { x: 0, y: 0, width: 10, height: 10 } }], postInChange: false, postMatched: "main details" };
  assert.match(effectRefusalNl(effect, { kind: "expanded", selector: "main details" }, own) ?? "", /^wat aan de postconditie voldoet \(main details\), hoort niet bij wat het recept veranderde \(div "Openingstijden"\)\. Kies een postconditie over wat het onderdeel opent$/);
});

test("leaving the page counts only for a path outside the component's page types, and not for a postcondition on the address or in a frame", () => {
  const left = { ...nothing, appearedCount: 1, url: { before: "https://example.nl/404", after: "https://example.nl/zoeken?q=x", pathChanged: true } };
  assert.match(effectRefusalNl(left, visible, { endType: "zoeken", pageTypes: ["niet-gevonden"], siteWide: false }) ?? "", /^het recept eindigt op https:\/\/example\.nl\/zoeken\?q=x, niet op de pagina waar de eigen stappen begonnen \(https:\/\/example\.nl\/404\)\. Die pagina is van paginatype "zoeken"/);
  assert.equal(effectRefusalNl(left, visible, { endType: "zoeken", pageTypes: ["niet-gevonden", "zoeken"], siteWide: false }), null);
  assert.equal(effectRefusalNl(left, visible, { endType: null, pageTypes: ["a"], siteWide: true }), null);
  assert.equal(effectRefusalNl(left, { kind: "url-contains", text: "zoeken" }, own), null);
  assert.equal(effectRefusalNl(nothing, { ...visible, frame: "https://andere.nl/venster" }, own), null);
});

test("an address a single-page app set itself on a path of no page type is not leaving the page; a new document there is", () => {
  const routed = { ...nothing, appearedCount: 1, url: { before: "https://example.nl/regeling", after: "https://example.nl/regeling/details", pathChanged: true } };
  assert.equal(effectRefusalNl(routed, visible, { endType: null, pageTypes: ["a"], siteWide: false }), null);
  assert.match(effectRefusalNl({ ...routed, pageReplaced: true }, visible, { endType: null, pageTypes: ["a"], siteWide: false }) ?? "", /^het recept eindigt op https:\/\/example\.nl\/regeling\/details/);
  assert.match(effectRefusalNl(routed, visible, { endType: "zoeken", pageTypes: ["a"], siteWide: false }) ?? "", /Die pagina is van paginatype "zoeken"/, "a known page type of another kind is still another page");
});

test("typing that changes nothing but the field is told to become a process, not to wait", () => {
  const typed = { ...nothing, control: { path: ["#q"], tag: "input", text: "", changed: ["waarde"] }, companions: 1 };
  const refusal = effectRefusalNl(typed, { kind: "text-visible", text: "Zoek" }, own) ?? "";
  assert.match(refusal, /Alleen input kreeg een waarde\. Wat bij het veld verscheen, zoals een knop om het te wissen of een teller, telt niet als resultaat\. Een ingevuld veld is een proces; leg het vast als proces met postconditie value$/);
  assert.doesNotMatch(refusal, /Wacht op wat verschijnt/);
});

test("the tile says where a change far down the page sits, and a picture that missed its state goes to no reviewer", () => {
  assert.equal(regionPlaceNl({ x: 0, y: 100, width: 10, height: 10 }, 4000, 800), null, "in the first window");
  assert.equal(regionPlaceNl({ x: 0, y: 3000, width: 10, height: 400 }, 4000, 800), "onderaan de pagina");
  assert.equal(regionPlaceNl({ x: 0, y: 1500, width: 10, height: 400 }, 4000, 800), "halverwege de pagina");
  const picture = { region: { x: 0, y: 3000, width: 360, height: 400 }, pageHeight: 4000, window: { width: 360, height: 740 }, inPicture: true, tall: false, controlInPicture: false, heldAfterPicture: true };
  // Where the picture was taken, not what it shows: that is for the reviewer to judge.
  assert.equal(pictureNoteNl(picture), " Het beeld is gemaakt onderaan de pagina, 3000 pixels van boven. Het element van de laatste stap van het recept staat niet in beeld.");
  assert.doesNotMatch(pictureNoteNl(picture), /opende|toont dat deel/);
  // A tile cut out whole, and one the ratio of a tile cut off: the second says how much is missing.
  const tall = { ...picture, region: { x: 0, y: 3000, width: 360, height: 900 }, tall: true };
  assert.match(pictureNoteNl({ ...tall, regionClip: { x: 0, y: 2984, width: 360, height: 932 } }), /Het vak is hoger dan het venster en loopt door tot onder wat het recept veranderde\.$/);
  assert.match(pictureNoteNl({ ...tall, regionClip: { x: 0, y: 2984, width: 360, height: 792 } }), /Het vak is hoger dan het venster, maar afgesneden: de onderste 124 pixels van wat het recept veranderde, staan er niet in\.$/);
  assert.equal(pictureNoteNl({ ...picture, region: { x: 0, y: 10, width: 10, height: 10 }, controlInPicture: true }), "");
  assert.equal(missedInPicture({ picture }), null);
  assert.match(missedInPicture({ picture: { ...picture, inPicture: false } }) ?? "", /stond niet in het venster/);
  assert.equal(missedInPicture({}), null, "an older run says nothing");
});

test("a control of the last step out of the picture is said on every tile and never takes the state from the reviewer", () => {
  const picture = { region: { x: 0, y: 300, width: 600, height: 200 }, pageHeight: 2100, window: { width: 1280, height: 800 }, inPicture: true, tall: false, heldAfterPicture: true };
  // A carousel at the top that moved while a field far below was filled: the change in the first window, the field 1000 pixels lower.
  const far = { ...picture, controlInPicture: false, controlFits: false, controlRegion: { x: 140, y: 1500, width: 200, height: 40 } };
  assert.equal(pictureNoteNl(far), " Het element van de laatste stap van het recept staat niet in beeld: het staat 1000 pixels lager op de pagina en past niet samen met wat het recept veranderde in één beeld. Het beeld toont wat het recept veranderde.");
  assert.equal(missedInPicture({ picture: far }), null, "what changed is in the picture, and the control cannot be with it");
  // A control that fits with the change in one window but is out of the picture: the next sweep takes the picture again, but the
  // change is in the picture, so the state still goes to the reviewer, with the caption.
  const near = { ...picture, controlInPicture: false, controlFits: true, controlRegion: { x: 0, y: 200, width: 100, height: 40 } };
  assert.equal(missedInPicture({ picture: near }), null);
  assert.equal(pictureNoteNl(near), " Het element van de laatste stap van het recept staat niet in beeld: het staat 60 pixels hoger op de pagina.");
  assert.match(pictureOwedNl({ picture: near }) ?? "", /element van de laatste stap niet in beeld/);
  assert.equal(pictureOwedNl({ picture: far }), null);
  // Beside what changed or partly in it: no distance of 0 pixels.
  const beside = { ...picture, controlInPicture: false, controlFits: false, controlRegion: { x: 1300, y: 350, width: 100, height: 40 } };
  assert.equal(pictureNoteNl(beside), " Het element van de laatste stap van het recept staat niet in beeld en past niet samen met wat het recept veranderde in één beeld. Het beeld toont wat het recept veranderde.");
});

test("recipeOnly says what is wrong with the steps, and not that the postcondition lies outside the change", () => {
  const elsewhere = { ...nothing, appearedCount: 1, appeared: [{ path: ["#paneel"], tag: "div", text: "Openingstijden", box: { x: 0, y: 0, width: 10, height: 10 } }], postInChange: false, postMatched: "main details" };
  assert.match(effectRefusalNl(elsewhere, visible, own) ?? "", /^wat aan de postconditie voldoet/);
  assert.equal(effectRefusalNl(elsewhere, visible, own, { recipeOnly: true }), null);
  // Nothing new, or a recipe that leaves its page, stays a reason.
  assert.match(effectRefusalNl(nothing, visible, own, { recipeOnly: true }) ?? "", /^na het recept is niets nieuws zichtbaar geworden/);
  const left = { ...nothing, appearedCount: 1, url: { before: "https://example.nl/a", after: "https://example.nl/b", pathChanged: true }, pageReplaced: true };
  assert.match(effectRefusalNl(left, visible, { ...own, endType: "b" }, { recipeOnly: true }) ?? "", /^het recept eindigt op/);
});
