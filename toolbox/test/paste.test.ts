import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import type { Browser } from "playwright";
import { launchBrowser, newContext } from "../src/browser/session.ts";
import { holdsConnection, holdSockets, holdsFrame, releaseSockets } from "../src/browser/hold.ts";
import { mayHoldPasteField, pasteOutcome, pasteProbe, type PasteFieldState } from "../src/instruments/paste.ts";
import { paste } from "../src/lib/extractors.ts";
import type { PageData, RunData } from "../src/lib/rundata.ts";
import { TEST_VALUES } from "../src/session/safety.ts";

const TEXT = TEST_VALUES.text!;

/** The paste of the sweep (3.3.8): which fields it finds, what it records, and that it leaves the page as it was. */

const PAGE = `<!doctype html><html lang="nl"><head><title>Velden</title></head><body>
<form id="inlog" action="/verzenden" method="post" onsubmit="window.submits = (window.submits || 0) + 1; return false">
  <label for="naam">Naam</label><input id="naam" name="naam">
  <label for="ww">Wachtwoord</label><input type="password" id="ww" name="ww" autocomplete="current-password">
  <label for="geen">Wachtwoord herhalen</label><input type="password" id="geen" name="geen" onpaste="return false" autocomplete="off">
  <label for="code">Code</label><input id="code" name="c" autocomplete="one-time-code" value="12">
  <label for="sms">Sms-code</label><input id="sms" name="s">
  <label for="vast">Verificatiecode</label><input id="vast" name="v" readonly>
  <input type="password" id="weg" name="weg" hidden>
  <label for="invoer">Eenmalige code</label><input id="invoer" name="i">
  <label for="kort">Verificatiecode</label><input id="kort" autocomplete="one-time-code" maxlength="1" inputmode="numeric">
  <label for="lang">Wachtwoord</label><input id="lang" type="password" maxlength="32">
  <label for="getal">Sms-code</label><input id="getal" type="number">
  <label for="kaart">Security code (CVC)</label><input id="kaart" name="cvc">
  <label for="vol">Activeringscode</label><input id="vol" autocomplete="one-time-code" maxlength="2" value="34">
  <div id="login-card"><label for="kaartlezer">Code van de bankkaartlezer</label><input id="kaartlezer" name="respons" autocomplete="one-time-code"></div>
  <label for="zelf">Inlogcode</label><input id="zelf" name="zelf">
  <label for="staat">Toegangscode</label><input id="staat" autocomplete="one-time-code">
  <button>Inloggen</button>
</form>
<input type="password" aria-label="Pincode"><input type="password" aria-label="Pincode herhalen">
<div id="host"></div>
<script>
  document.getElementById("invoer").addEventListener("beforeinput", (event) => { if (event.inputType === "insertFromPaste") event.preventDefault(); });
  // A field that checks its code by itself, at once: a check of a wrong code must not reach the site.
  document.getElementById("zelf").addEventListener("input", (event) => {
    fetch("/controle?code=" + encodeURIComponent(event.target.value)).catch(() => {});
    fetch("/controle", { method: "POST", body: event.target.value }).catch(() => {});
    navigator.sendBeacon("/baken", "x");
    new Image().src = "/plaatje.png";
    window.open("/venster");
    try { new WebSocket("ws://" + location.host + "/ws?code=" + event.target.value); } catch {}
    // A check put off until the visitor stops typing: it comes after the probe, when the page is gone.
    setTimeout(() => fetch("/later", { method: "POST", body: "x" }).catch(() => {}), 1500);
  });
  // What a page sends as it is left: it meets the hold, as the page goes to an empty document before it closes.
  addEventListener("pagehide", () => { navigator.sendBeacon("/weg", "x"); fetch("/weg", { method: "POST", keepalive: true }).catch(() => {}); });
  // A component that keeps its own copy of the value and puts it back.
  let kept = "";
  const staat = document.getElementById("staat");
  staat.addEventListener("input", () => { kept = staat.value; });
  setInterval(() => { if (staat.value !== kept) staat.value = kept; }, 50);
  const root = document.getElementById("host").attachShadow({ mode: "open" });
  root.innerHTML = '<input type="password" id="schaduw" aria-label="Pincode">';
</script>
</body></html>`;

let server: Server;
let origin: string;
let browser: Browser;
const asked: string[] = [];

before(async () => {
  server = createServer((request, response) => {
    if (request.url !== "/" && request.url !== "/favicon.ico") asked.push(`${request.method} ${request.url}`);
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(PAGE);
  });
  server.on("upgrade", (request, socket) => {
    asked.push(`UPGRADE ${request.url}`);
    socket.destroy();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await launchBrowser();
});

after(async () => {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
});

test("the sweep pastes into every password and code field, records what happened, puts the old value back and lets nothing leave", async () => {
  // With a guard, as in the sweep: the sockets of the page go through the handler that the hold closes.
  const guard = { active: false, blocked: 0 };
  const context = await newContext(browser, {}, guard);
  const page = await context.newPage();
  await page.goto(`${origin}/`);
  const probe = await pasteProbe(page, guard, { passwordFieldsInFacts: 8 });
  assert.equal(guard.active, false, "the guard is as it was");
  assert.equal(probe.pasted, "text");
  const rows = Object.fromEntries(probe.fields.map((field) => [field.where, { kind: field.kind, pasted: field.pasted ?? null, arrived: field.arrived, prevented: field.prevented, onpaste: field.onpaste, notTried: field.notTriedNl ?? null }]));
  const tried = (kind: "password" | "code", arrived: boolean, prevented: "paste" | "beforeinput" | null = null, onpaste: string | null = null) => ({ kind, pasted: kind === "code" ? "number" : "text", arrived, prevented, onpaste, notTried: null });
  const skipped = (kind: "password" | "code", notTried: string) => ({ kind, pasted: null, arrived: null, prevented: null, onpaste: null, notTried });
  assert.deepEqual(rows, {
    "input#ww": tried("password", true),
    "input#geen": tried("password", false, "paste", "return false"),
    "input#code": tried("code", true),
    "input#sms": tried("code", true),
    "input#vast": skipped("code", "niet geprobeerd: het veld is alleen-lezen"),
    "input#weg": skipped("password", "niet geprobeerd: het veld is niet zichtbaar"),
    "input#invoer": tried("code", false, "beforeinput"),
    // A maxlength or a field for digits keeps a part of the value: the paste arrived.
    "input#kort": tried("code", true),
    "input#lang": tried("password", true),
    "input#getal": tried("code", true),
    "input#zelf": tried("code", true),
    "input#staat": tried("code", true),
    "input#vol": skipped("code", "niet geprobeerd: het veld is al vol (maxlength)"),
    "input#kaartlezer": tried("code", true),
    // Two password fields without id or name: each has its own place.
    'input[type="password"] >> nth=4': tried("password", true),
    'input[type="password"] >> nth=5': tried("password", true),
    "input#schaduw": tried("password", true),
  });
  assert.ok(!("input#naam" in rows), "a field that is no password or code field is left alone");
  assert.ok(!("input#kaart" in rows), "the security code of a payment card is no code to log in with");
  assert.ok(probe.fields.filter((field) => field.arrived !== null).every((field) => field.eventOnField === true));
  // The component put the pasted value back: the field was not restored, and the dossier says so.
  assert.deepEqual(probe.fields.filter((field) => field.arrived !== null && field.restored !== true).map((field) => field.where), ["input#staat"]);
  // The probe closed the page before it lifted the hold: the check that was put off never leaves, nor does anything else.
  assert.equal(page.isClosed(), true);
  await new Promise((resolve) => setTimeout(resolve, 2000));
  assert.deepEqual(asked, []);
  // Everything the page asked for while it was held was refused and counted: the checks, the beacon, the picture and the window.
  const examples = probe.heldBack!.examples.map((entry) => entry.replace(origin, ""));
  assert.ok(probe.heldBack!.requests >= 5, `${probe.heldBack!.requests} held back`);
  for (const wanted of ["GET /controle", "POST /controle", "POST /baken", "GET /plaatje.png"]) assert.ok(examples.includes(wanted), `${wanted} in ${examples.join(", ")}`);
  assert.ok((probe.heldBack!.socketsRefused ?? 0) >= 1, "the socket the field opened never connected");
  // The facts counted one password field more than the probe found (one in a frame, say): the probe says so.
  assert.match(probe.notFoundNl!, /De feiten tellen 8 wachtwoordvelden, de proef vond er 7/);
});

test("a context that is held keeps back every socket frame and counts it, until it is released", async () => {
  const context = await newContext(browser, {});
  const count = holdSockets(context);
  assert.equal(holdsFrame(context), true);
  assert.equal(holdsFrame(context), true);
  assert.equal(count.frames, 2);
  assert.equal(holdsConnection(context), true);
  assert.equal(count.connections, 1);
  assert.equal(count.frames, 2);
  // A second hold on the same context: the first release does not end it.
  holdSockets(context);
  releaseSockets(context);
  assert.equal(holdsFrame(context), true);
  releaseSockets(context);
  assert.equal(holdsFrame(context), false);
  releaseSockets(context);
  assert.equal(holdsFrame(context), false, "a release too many changes nothing");
  assert.equal(holdsConnection(context), false);
  await context.close();
});

test("a page whose facts show no password or code field is not loaded again for the paste", () => {
  assert.equal(mayHoldPasteField([{ tag: "input", type: "text", name: "q", labelText: "Zoeken" }, { tag: "button", type: "submit" }]), false);
  assert.equal(mayHoldPasteField([{ tag: "input", type: "password" }]), true);
  assert.equal(mayHoldPasteField([{ tag: "input", type: "text", autocomplete: "one-time-code" }]), true);
  assert.equal(mayHoldPasteField([{ tag: "input", type: "tel", labelText: "Sms-code" }]), true);
  assert.equal(mayHoldPasteField([{ tag: "input", type: "text", path: ["form > input#otp"] }]), true, "the id is in the path");
  assert.equal(mayHoldPasteField([{ tag: "input", type: "text", path: ["div#login-code > input#naam"] }]), false, "the id of what is around the field does not count");
  assert.equal(mayHoldPasteField([{ tag: "input", type: "text", labelText: "Inlogcode van de bankkaartlezer" }]), true, "a code from the card reader of a bank is one to log in with");
  assert.equal(mayHoldPasteField([{ tag: "input", type: "text", labelText: "Beveiligingscode van de creditcard" }]), false);
  assert.equal(mayHoldPasteField([{ tag: "input", type: "text", labelText: "Beveiligingscode betaalkaart" }]), false);
  assert.equal(mayHoldPasteField([{ tag: "input", type: "text", name: "cardVerificationCode" }]), false);
  assert.equal(mayHoldPasteField([{ tag: "input", type: "text", name: "card_security_code" }]), false);
  assert.equal(mayHoldPasteField([{ tag: "input", type: "text", labelText: "Beveiligingscode op de achterkant van uw kaart" }]), false);
  assert.equal(mayHoldPasteField([{ tag: "input", type: "text", labelText: "Kaartlezer code" }]), true, "a code from a card reader is one to log in with");
  assert.equal(mayHoldPasteField([{ tag: "input", type: "text", labelText: "Card reader code" }]), true);
  assert.equal(mayHoldPasteField([{ tag: "input", type: "checkbox", labelText: "Stuur mij een sms-code" }]), false, "a checkbox holds no code");
  assert.equal(mayHoldPasteField([{ tag: "input", type: "text", labelText: "Security code (CVC)", name: "cvc" }]), false, "the security code of a card");
  assert.equal(mayHoldPasteField([{ tag: "input", type: "text", labelText: "Beveiligingscode", autocomplete: "cc-csc" }]), false);
});

test("a paste that did not arrive says why, a refusal by the page wins, and a part of the value that the field kept counts", () => {
  const state = (extra: Partial<PasteFieldState> = {}): PasteFieldState => ({ value: "", length: 0, holds: false, focused: true, readOnly: false, disabled: false, type: "password", maxLength: null, ...extra });
  const holding = (value: string, extra: Partial<PasteFieldState> = {}): PasteFieldState => state({ value, length: value.length, holds: value.includes(TEXT), ...extra });
  const fired = { paste: { fired: true, prevented: false }, beforeinput: { fired: true, prevented: false } };
  assert.deepEqual(pasteOutcome(state(), holding(TEXT), fired, TEXT), { arrived: true, prevented: null, reasonNl: null });
  assert.deepEqual(pasteOutcome(state(), state(), { ...fired, paste: { fired: true, prevented: true } }, TEXT), { arrived: false, prevented: "paste", reasonNl: "een paste-handler van de pagina hield het plakken tegen" });
  assert.equal(pasteOutcome(state(), null, fired, TEXT).reasonNl, "de pagina navigeerde bij het plakken");
  assert.match(pasteOutcome(state(), state(), fired, TEXT).reasonNl!, /zonder dat een handler het plakken tegenhield/);
  assert.match(pasteOutcome(state(), state(), null, TEXT).reasonNl!, /het plakken tegenhield, is niet gemeten$/, "without the watch nothing is known of a handler");
  // A maxlength of 32 keeps the start of the sentence; a field for 6 digits keeps "12" of "12"; a field that had "a" keeps "a" and the start.
  assert.equal(pasteOutcome(state(), holding(TEXT.slice(0, 32)), fired, TEXT).arrived, true);
  assert.equal(pasteOutcome(state(), holding("1"), fired, "12").arrived, true);
  assert.equal(pasteOutcome(holding("a"), holding(`a${TEXT.slice(0, 10)}`), fired, TEXT).arrived, true);
  // Only the digits of what was pasted: a field that strips the rest.
  assert.equal(pasteOutcome(state(), holding("12"), fired, "code 12").arrived, true);
  // Something else than the pasted value, or the focus gone: no arrival.
  assert.equal(pasteOutcome(state(), holding("xyz"), fired, TEXT).arrived, false);
  const lost = pasteOutcome(state(), holding(TEXT.slice(0, 5), { focused: false }), fired, TEXT);
  assert.deepEqual(lost, { arrived: false, prevented: null, reasonNl: "het veld verloor de focus bij het plakken" });
});

test("the dossier has a row per pasted field, a field on more pages once, and a field of opened states once, without what the page already had", () => {
  const field = (where: string, extra: Record<string, unknown> = {}) => ({ kind: "password", where, type: "password", name: "Wachtwoord", autocomplete: "off", onpaste: null, visible: true, pasted: "text", arrived: true, prevented: null, reasonNl: null, eventOnField: true, restored: true, ...extra });
  const page = (label: string, fields: unknown[] | null, extra: Record<string, unknown> = {}) => ({ label, item: { url: `https://site.nl/${label}`, slug: label }, facts: {}, ...(fields ? { paste: { note: "", pasted: "text", fields, heldBack: { requests: 1, socketMessages: 0, examples: [] }, ...extra } } : {}) }) as unknown as PageData;
  const refused = field("input#wachtwoord", { onpaste: "return false", arrived: false, prevented: "paste", reasonNl: "een paste-handler van de pagina hield het plakken tegen" });
  const pin = field("input#pin", { kind: "code", autocomplete: "one-time-code", pasted: "number", restored: false });
  const probe = (fields: unknown[]) => ({ paste: { note: "", pasted: "text", fields, heldBack: { requests: 0, socketMessages: 2, examples: [] } } });
  const run = {
    pages: [page("P1", [refused]), page("P2", [refused, field("input#nieuw")], { notFoundNl: "De feiten tellen 3 wachtwoordvelden, de proef vond er 2." }), page("P3", null)],
    siteStates: { states: [{ id: "component-inlog", reached: true, url: "https://site.nl/P1" }, { id: "component-menu", reached: true, url: "https://site.nl/P1" }, { id: "component-zoek", reached: true, url: "https://site.nl/P2" }] },
    // The login form of P1 stands in every state opened on P1; the field for a code only in the states.
    stateEvidence: { "component-inlog": probe([refused, pin]), "component-menu": probe([refused, pin]), "component-zoek": probe([refused]) },
  } as unknown as RunData;
  const found = paste(run, "3.3.8") as { examined: boolean; pagesExamined: number; pagesNotExamined: string[]; statesExamined: number; fieldsTried: number; pasteRefused: number; heldBack: { requests: number; socketMessages: number }; fieldsNotFound: { page?: string; noteNl: string }[]; fields: { field: string; prevented: string | null; onpaste: string | null; pages: string }[]; states: { states: string[]; field: string; kind: string; pasted: string; restored?: boolean }[] };
  assert.equal(found.examined, true);
  assert.deepEqual([found.pagesExamined, found.pagesNotExamined, found.statesExamined, found.fieldsTried, found.pasteRefused], [2, ["P3"], 3, 8, 5]);
  assert.deepEqual(found.heldBack, { requests: 2, socketMessages: 6, socketsRefused: 0 });
  assert.deepEqual(found.fieldsNotFound, [{ page: "P2", noteNl: "De feiten tellen 3 wachtwoordvelden, de proef vond er 2." }]);
  assert.deepEqual(found.fields.map((row) => [row.field, row.prevented, row.onpaste]), [["input#wachtwoord", "paste-handler", "return false"], ["input#nieuw", null, null]]);
  assert.deepEqual(found.states.map((row) => [row.states, row.field, row.kind, row.pasted, row.restored]), [[["component-inlog", "component-menu"], "input#pin", "code", "number", false]]);
  const old = paste({ pages: [page("P1", null)] } as unknown as RunData, "3.3.8") as { examined: boolean; note: string };
  assert.equal(old.examined, false);
});
