import assert from "node:assert/strict";
import { test } from "node:test";
import { atNewPlace, contentKey, contentKeyAt, domName, hrefShape, indexOnLoad, nameOrText, isNewInState, mergeOnLoad, newInState, openingTagShape, parentShape, stateWalkValidity, withoutPageStops, type IdentifiableElement } from "../src/lib/element-identity.ts";

const el = (tag: string, path: string, extra: Partial<IdentifiableElement> & Record<string, unknown> = {}): IdentifiableElement => ({ tag, path: [path], text: "", ...extra });

test("what an element says comes from the DOM: its text, label or aria-label, normalised", () => {
  assert.equal(domName(el("a", "#a", { text: "  Lees   MEER " })), "lees meer");
  assert.equal(domName(el("input", "#i", { labelText: "E-mailadres" })), "e-mailadres");
  assert.equal(domName(el("button", "#b", { ariaLabel: "Sluiten" })), "sluiten");
  assert.equal(domName(el("div", "#x")), "");
});

test("the opening tag loses the ids a framework generates, and keeps the ones a person wrote", () => {
  assert.equal(openingTagShape('<button id=":r3:" aria-controls="menu-4711" class="knop">'), '<button id="" aria-controls="" class="knop">');
  assert.equal(openingTagShape('<div id="menu" class="open">'), '<div id="menu">');
});

test("the opening tag says what an element is, not how it is now", () => {
  assert.equal(openingTagShape('<div class="menu is-open menu-active show" style="top: 4px" aria-expanded="true" hidden data-reactid=".0.1">'), '<div class="menu">');
  assert.equal(openingTagShape('<details open class="faq">'), '<details class="faq">');
  assert.equal(openingTagShape('<div id="ember412" class="kaart-12">'), '<div id="" class="kaart-0">');
  assert.equal(openingTagShape('<li id="ui-id-5">'), '<li id="">');
  assert.equal(contentKey(el("div", "#ember412", { text: "Stap 3 van 7", html: '<div id="ember412">' })), contentKey(el("div", "#ember977", { text: "Stap 4 van 7", html: '<div id="ember977">' })), "numbers in text, ids and paths count as 0");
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
  assert.equal(contentKey(el("a", "#l", { text: "Meer", ax: { role: "link", name: "Meer over afval" } })), contentKey(el("a", "#l", { text: "Meer", ax: { role: "none", name: null, ignored: true } })), "the accessibility tree does not count");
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
  assert.equal(isNewInState(el("span", "#cookies > span", { html: '<span class="sluit is-active">' }), page), false, "a class that says how it is now does not count");
  assert.equal(atNewPlace(el("div", "body > div:nth-of-type(9)"), page), true);
  assert.equal(atNewPlace(el("div", "body > div:nth-of-type(1)"), page), false);
  const both = mergeOnLoad([page, indexOnLoad([el("div", "#kaart", { html: '<div class="kaart">', text: "Kaart" })])]);
  assert.equal(isNewInState(el("div", "#kaart", { html: '<div class="kaart">', text: "Kaart" }), both), false);
});

test("more attributes and classes that say how an element is now drop out of the opening tag", () => {
  assert.equal(openingTagShape('<div class="panel collapsed closed in ng-touched ng-dirty ng-invalid menu--open-left card--active" data-state="open" data-headlessui-state="open" aria-checked="true" inert aria-busy="false" data-focus-visible-added>'), '<div class="panel">');
  assert.equal(openingTagShape('<div class="fade-in login">'), '<div class="fade-in login">', "a class that only ends in -in is a name");
  assert.equal(openingTagShape('<a class="btn--show-more link--open-external">'), '<a class="btn--show-more link--open-external">', "a modifier that only starts with a state word is a name");
});

test("a link target keeps the digits of its path and loses what changes between loads", () => {
  assert.equal(hrefShape("/nieuws/12"), "/nieuws/12");
  assert.notEqual(contentKey(el("a", "#a", { text: "Lees meer", href: "/nieuws/12" })), contentKey(el("a", "#a", { text: "Lees meer", href: "/nieuws/13" })));
  assert.equal(hrefShape("/zoek?q=afval&_=1733131234567"), "/zoek?q=afval&_=0");
  assert.equal(hrefShape("/a;jsessionid=AB12CD?x=1"), "/a;jsessionid=0?x=1");
  assert.equal(hrefShape("/agenda?van=20261202"), "/agenda?van=0", "a run of eight digits is a date or a timestamp");
  assert.equal(nameOrText, domName, "the old name stays as an alias");
  assert.equal(hrefShape("/pagina#ember412"), "/pagina#");
  assert.equal(hrefShape("#:r3:"), "#");
  assert.equal(hrefShape("/faq#collapse-3f2a1b9c"), "/faq#");
  assert.equal(hrefShape("/nieuws#post-17"), "/nieuws#post-17", "a fragment a person wrote stays");
});

test("a field name with digits a person wrote stays, one a framework made is blanked", () => {
  const key = (name: string) => contentKey(el("input", "#f > input", { labelText: "Adres", name }));
  assert.notEqual(key("adres[0][straat]"), key("adres[1][straat]"));
  assert.notEqual(key("huisnummer2"), key("huisnummer"));
  assert.equal(key("ember-412"), key("ember-977"));
  assert.equal(key("mat-input-3"), key(""));
  assert.equal(key("ui-id-5"), key(""));
});

test("an element without text is named by what names it in the DOM, so two icon buttons stay two", () => {
  const icon = (domLabel: string | null) => el("button", "#balk > button", { html: '<button class="icoon">', domLabel });
  assert.notEqual(contentKey(icon("Zoeken")), contentKey(icon("Menu")));
  assert.equal(domName(icon("Zoeken")), "zoeken");
  assert.deepEqual(newInState([icon("Zoeken"), icon("Menu")], indexOnLoad([icon("Zoeken")])).map((element) => element.domLabel), ["Menu"]);
  assert.equal(domName(icon(null)), "");
});

test("a form field is also its name and autocomplete, and a generated name does not count", () => {
  const field = (name: string, autocomplete: string | null = null) => el("input", "#stap > input", { type: "text", labelText: "Straat", name, autocomplete });
  assert.notEqual(contentKey(field("straat")), contentKey(field("factuurstraat")));
  assert.notEqual(contentKey(field("straat", "address-line1")), contentKey(field("straat", "billing address-line1")));
  assert.equal(contentKey(field("field_8f3a2c1d9e")), contentKey(field("field_77aa01bc33")), "a name with a long hexadecimal run is generated");
  assert.equal(contentKey(field(":r4:")), contentKey(field("")));
});

test("a field at the place of another with another name is new: a next step of a form", () => {
  const field = (name: string | null, html = "<input>") => el("input", "#stap > input", { type: "text", labelText: "Straat", name, html });
  const page = indexOnLoad([field("straat", '<input class="veld">')]);
  // The class changed and the name too: the same container now holds the billing address.
  assert.equal(isNewInState(field("factuurstraat", '<input class="veld is-active fout">'), page), true, "both have a name and they differ");
  assert.equal(isNewInState(field("straat", '<input class="veld fout">'), page), false, "the same name at the same place with a changed class");
  assert.equal(isNewInState(field(null, '<input class="veld fout">'), page), false, "one side without a name does not refuse the place");
});

test("behind a modal dialog, the page's elements are the same though the accessibility tree ignores them", () => {
  const onPage = [el("a", "body > a:nth-of-type(1)", { text: "Home", href: "/", region: "header", ax: { role: "link", name: "Home", ignored: false } }), el("button", "#zoek", { text: "", ariaLabel: "Zoeken", type: "submit", ax: { role: "button", name: "Zoeken", ignored: false } })];
  const behindDialog = [el("a", "body > a:nth-of-type(2)", { text: "Home", href: "/", region: "header", ax: { role: "none", name: null, ignored: true } }), el("button", "#zoek", { text: "", ariaLabel: "Zoeken", type: "submit", ax: { role: "none", name: null, ignored: true } }), el("button", "#dialoog > button", { text: "Sluiten", ax: { role: "button", name: "Sluiten", ignored: false } })];
  assert.deepEqual(newInState(behindDialog, indexOnLoad(onPage)).map((element) => element.text), ["Sluiten"]);
});

test("identical elements are counted: only what the state has more of than the page is new, and that falls on the new places", () => {
  const more = (path: string) => el("a", path, { text: "Lees meer", href: "/nieuws", html: '<a class="meer">' });
  const page = indexOnLoad([more("main > a:nth-of-type(1)"), more("main > a:nth-of-type(2)")]);
  // The state put a fresh one in front: all paths shifted, and one of the three is at a place the page did not have.
  const state = [more("main > a:nth-of-type(1)"), more("main > a:nth-of-type(2)"), more("main > a:nth-of-type(3)")];
  assert.deepEqual(newInState(state, page).map((element) => element.path[0]), ["main > a:nth-of-type(3)"]);
  assert.deepEqual(newInState(state.slice(0, 2), page), [], "no more than the page had: nothing new");
  const close = (path: string) => el("button", path, { text: "Sluiten", html: "<button>" });
  const twoDialogs = indexOnLoad([close("#cookies > button")]);
  assert.equal(newInState([close("#cookies > button"), close("#chat > button")], twoDialogs).length, 1, "a second Sluiten is new");
});

test("a surplus of something the page had is new, also at a place the page had", () => {
  // Five posts with a Lees meer each; the ids number the posts, so every place normalises to #post-0 > a.
  const more = (post: number) => el("a", `#post-${post} > a`, { text: "Lees meer", href: "/nieuws", html: '<a class="meer">' });
  const page = indexOnLoad([12, 13, 14, 15, 16].map(more));
  assert.deepEqual(newInState([12, 13, 14, 15, 16, 17].map(more), page).map((element) => element.path[0]), ["#post-17 > a"], "the sixth is new, not swallowed by a place match");
  // An element the page did not have by content still matches its place, but a place used by a content match is gone.
  const menuPage = indexOnLoad([el("div", "#menu", { html: '<div class="menu">', text: "Menu" })]);
  assert.deepEqual(newInState([el("div", "#menu", { html: '<div class="menu">', text: "Menu" }), el("div", "#menu", { html: '<div class="menu extra">', text: "Menu" })], menuPage).length, 1);
});

test("a Tab walk in a state saw all of it only when it came round, and counts only when the state held around it", () => {
  const forward = (extra: Record<string, unknown> = {}) => ({ outcome: "completed", completedBy: "back-at-first-stop" as const, stateStillReachedBefore: true, stateStillReachedAfterwards: true, ...extra });
  const back = (outcome: string, held: boolean | null = true, completedBy = "left-document", from: string | null = "#chat > input") => ({ walks: [{ key: "Shift+Tab", from, outcome, completedBy }], stateStillReachedAfterwards: held });
  assert.deepEqual(stateWalkValidity(forward(), undefined), { forwardValid: true, backValid: false, sawAll: true, reasonNl: null });
  const left = forward({ completedBy: "left-document", initialFocus: { path: ["#chat > input"] } });
  assert.equal(stateWalkValidity(left, undefined).sawAll, false, "from the middle out of the document is half the state");
  assert.equal(stateWalkValidity(left, back("completed")).sawAll, true, "with Shift+Tab round as well, it is all of it");
  assert.equal(stateWalkValidity(left, back("limit-reached", true, "")).sawAll, false);
  assert.equal(stateWalkValidity(left, back("completed", true, "stuck")).sawAll, false, "a walk back that did not move says nothing about what lies before");
  assert.equal(stateWalkValidity(left, back("completed", true, "revisited")).sawAll, false, "nor one that came to a stop it had seen");
  assert.equal(stateWalkValidity(left, back("completed", true, "left-document", "#elders")).sawAll, false, "a walk back from another place does not join the walk forward");
  assert.equal(stateWalkValidity(forward({ completedBy: "left-document", initialFocus: null }), back("completed", true, "left-document", null)).sawAll, true, "both from the document itself");
  assert.equal(stateWalkValidity(forward({ completedBy: "left-document", initialFocus: null, startedAtTop: true }), back("completed", true, "left-document", "#menuknop")).sawAll, true, "from the top of the document to its end is all of it (#929)");
  assert.equal(stateWalkValidity(forward({ completedBy: "left-document", initialFocus: null, startedAtTop: true }), undefined).sawAll, true);
  assert.equal(stateWalkValidity(forward({ completedBy: "left-document", initialFocus: { path: ["#ember412 > input"] } }), back("completed", true, "left-document", "#ember977 > input")).sawAll, true, "a generated id differs between the two openings");
  assert.deepEqual(stateWalkValidity(left, back("completed", false)), { forwardValid: true, backValid: false, sawAll: false, reasonNl: "de Tab-loop verliet het document vanaf het midden en de loop terug met Shift+Tab verliet het document niet vanaf dezelfde plek" });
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
  // A dialog with its own Sluiten on a page that has one: the stops are counted, not merged.
  const close = (path: string) => el("button", path, { text: "Sluiten", region: null });
  assert.deepEqual(withoutPageStops([close("#cookies > button"), close("#dialoog > button")], [close("#cookies > button")]).map((stop) => stop.path[0]), ["#dialoog > button"]);
});
