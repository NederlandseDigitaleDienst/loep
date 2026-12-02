import assert from "node:assert/strict";
import { test } from "node:test";
import { atNewPlace, contentKey, contentKeyAt, indexOnLoad, isNewInState, mergeOnLoad, nameOrText, parentShape, stateWalkValidity, withoutPageStops, type IdentifiableElement } from "../src/lib/element-identity.ts";

const el = (tag: string, path: string, extra: Partial<IdentifiableElement> = {}): IdentifiableElement => ({ tag, path: [path], text: "", ...extra });

test("the name of an element is its accessible name, or its text when that is empty, normalised", () => {
  assert.equal(nameOrText(el("a", "#a", { text: "  Lees   MEER ", ax: { name: "" } })), "lees meer");
  assert.equal(nameOrText(el("a", "#a", { text: "Lees meer", ax: { name: "Lees meer over afval" } })), "lees meer over afval");
  assert.equal(nameOrText(el("div", "#x")), "");
});

test("the shape of the parent leaves out the sibling counts and the element itself", () => {
  assert.equal(parentShape(el("div", "body > div:nth-of-type(3) > span:nth-of-type(2)")), "body > div");
  assert.equal(parentShape({ path: ["#host > my-widget", "div > button"] }), "#host > my-widget >>> div");
  assert.equal(parentShape(el("div", "#chat")), "");
});

test("the content key of an element does not change when a sibling is added, and tells empty elements apart by their parent", () => {
  const before = el("div", "body > div:nth-of-type(1)", { html: '<div class="tegel">', text: "Afval" });
  const after = el("div", "body > div:nth-of-type(2)", { html: '<div class="tegel">', text: "Afval" });
  assert.equal(contentKey(before), contentKey(after));
  assert.notEqual(contentKeyAt(before), contentKeyAt(after), "the path breaks a tie");
  const link = (href: string) => el("a", "#l", { text: "Meer", href });
  assert.notEqual(contentKey(link("/a")), contentKey(link("/b")), "a link is also its target");
  const cookieCross = el("span", "#cookies > span", { html: '<span class="sluit">' });
  const dialogCross = el("span", "#dialoog > span:nth-of-type(2)", { html: '<span class="sluit">' });
  assert.notEqual(contentKey(cookieCross), contentKey(dialogCross));
  assert.equal(contentKey(cookieCross), contentKey(el("span", "#cookies > span:nth-of-type(3)", { html: '<span class="sluit">' })));
});

test("an element of a state is new only when its own page did not have it on load", () => {
  const page = indexOnLoad([el("div", "body > div:nth-of-type(1)", { html: '<div class="tegel">', text: "Afval" }), el("div", "#menu", { html: '<div id="menu">', text: "Menu" }), el("span", "#cookies > span", { html: '<span class="sluit">' })]);
  assert.equal(isNewInState(el("div", "body > div:nth-of-type(2)", { html: '<div class="tegel">', text: "Afval" }), page), false, "shifted by a window added before it");
  assert.equal(isNewInState(el("div", "#menu", { html: '<div id="menu" class="open">', text: "Menu" }), page), false, "its class changed when the state opened");
  assert.equal(isNewInState(el("span", "#dialoog > span", { html: '<span class="sluit">' }), page), true, "the cross of a dialog is not that of the cookie banner");
  assert.equal(isNewInState(el("div", "body > div:nth-of-type(1)", { html: '<div class="chat-sluit">' }), page), true, "an empty element at the place of another is not that one");
  assert.equal(atNewPlace(el("div", "body > div:nth-of-type(9)"), page), true);
  assert.equal(atNewPlace(el("div", "body > div:nth-of-type(1)"), page), false);
  const both = mergeOnLoad([page, indexOnLoad([el("div", "#kaart", { html: '<div class="kaart">', text: "Kaart" })])]);
  assert.equal(isNewInState(el("div", "#kaart", { html: '<div class="kaart">', text: "Kaart" }), both), false);
});

test("a Tab walk in a state saw all of it only when it came round, and counts only when the state held around it", () => {
  const forward = (extra: Record<string, unknown> = {}) => ({ outcome: "completed", completedBy: "back-at-first-stop" as const, stateStillReachedBefore: true, stateStillReachedAfterwards: true, ...extra });
  const back = (outcome: string, held: boolean | null = true) => ({ walks: [{ key: "Shift+Tab", outcome }], stateStillReachedAfterwards: held });
  assert.deepEqual(stateWalkValidity(forward(), undefined), { forwardValid: true, backValid: false, sawAll: true, reasonNl: null });
  const left = forward({ completedBy: "left-document" });
  assert.equal(stateWalkValidity(left, undefined).sawAll, false, "from the middle out of the document is half the state");
  assert.equal(stateWalkValidity(left, back("completed")).sawAll, true, "with Shift+Tab round as well, it is all of it");
  assert.equal(stateWalkValidity(left, back("limit-reached")).sawAll, false);
  assert.deepEqual(stateWalkValidity(left, back("completed", false)), { forwardValid: true, backValid: false, sawAll: false, reasonNl: "de Tab-loop verliet het document vanaf het midden en de loop terug met Shift+Tab ging niet rond" });
  const closedAfter = stateWalkValidity(forward({ stateStillReachedAfterwards: false }), back("completed"));
  assert.deepEqual([closedAfter.forwardValid, closedAfter.sawAll], [false, false], "a walk after which the state was gone walked the page");
  assert.equal(stateWalkValidity(forward({ stateStillReachedBefore: false }), undefined).forwardValid, false);
  assert.equal(stateWalkValidity(forward({ stateStillReachedBefore: null, stateStillReachedAfterwards: null }), undefined).sawAll, true, "without a postcondition, nothing says the state closed");
  assert.equal(stateWalkValidity(forward({ outcome: "limit-reached", completedBy: undefined }), undefined).reasonNl, "de Tab-loop eindigde met limit-reached");
  const older = { outcome: "completed" };
  assert.equal(stateWalkValidity(older, undefined).sawAll, false, "an older walk does not say how it came round");
  assert.equal(stateWalkValidity(older, undefined, false).forwardValid, false, "an older run falls back on the measurement just before the walk");
  assert.equal(stateWalkValidity(older, undefined, true).forwardValid, true);
  assert.equal(stateWalkValidity(undefined, back("completed")).reasonNl, "in deze toestand is niet met Tab gelopen");
});

test("the stops of a state walk without the stops of the page's own walk are what the state added", () => {
  const pageStops = [el("a", "body > a:nth-of-type(1)", { text: "Home", href: "/" }), el("button", "#zoek", { text: "Zoeken" })];
  const stateStops = [el("button", "#chat > button", { text: "Sluiten" }), el("a", "body > a:nth-of-type(2)", { text: "Home", href: "/" }), el("button", "#zoek", { text: "Zoeken" })];
  assert.deepEqual(withoutPageStops(stateStops, pageStops).map((stop) => stop.text), ["Sluiten"]);
});
