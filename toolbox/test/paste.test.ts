import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import type { Browser } from "playwright";
import { launchBrowser, newContext } from "../src/browser/session.ts";
import { mayHoldPasteField, pasteOutcome, pasteProbe, type PasteFieldState } from "../src/instruments/paste.ts";
import { paste } from "../src/lib/extractors.ts";
import type { PageData, RunData } from "../src/lib/rundata.ts";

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
  <button>Inloggen</button>
</form>
<div id="host"></div>
<script>
  document.getElementById("invoer").addEventListener("beforeinput", (event) => { if (event.inputType === "insertFromPaste") event.preventDefault(); });
  const root = document.getElementById("host").attachShadow({ mode: "open" });
  root.innerHTML = '<input type="password" id="schaduw" aria-label="Pincode">';
</script>
</body></html>`;

let server: Server;
let origin: string;
let browser: Browser;
const posts: string[] = [];

before(async () => {
  server = createServer((request, response) => {
    if (request.method !== "GET") posts.push(`${request.method} ${request.url}`);
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(PAGE);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await launchBrowser();
});

after(async () => {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
});

test("the sweep pastes into every password and code field, records what happened, puts the old value back and sends nothing", async () => {
  const context = await newContext(browser, {});
  const page = await context.newPage();
  await page.goto(`${origin}/`);
  const guard = { active: false, blocked: 0 };
  const probe = await pasteProbe(page, guard);
  assert.equal(guard.active, false, "the guard is as it was");
  assert.equal(probe.pasted, "text");
  const rows = Object.fromEntries(probe.fields.map((field) => [field.where, { kind: field.kind, arrived: field.arrived, prevented: field.prevented, onpaste: field.onpaste, autocomplete: field.autocomplete, notTried: field.notTriedNl ?? null }]));
  assert.deepEqual(rows, {
    "input#ww": { kind: "password", arrived: true, prevented: null, onpaste: null, autocomplete: "current-password", notTried: null },
    "input#geen": { kind: "password", arrived: false, prevented: "paste", onpaste: "return false", autocomplete: "off", notTried: null },
    "input#code": { kind: "code", arrived: true, prevented: null, onpaste: null, autocomplete: "one-time-code", notTried: null },
    "input#sms": { kind: "code", arrived: true, prevented: null, onpaste: null, autocomplete: null, notTried: null },
    "input#vast": { kind: "code", arrived: null, prevented: null, onpaste: null, autocomplete: null, notTried: "niet geprobeerd: het veld is alleen-lezen" },
    "input#weg": { kind: "password", arrived: null, prevented: null, onpaste: null, autocomplete: null, notTried: "niet geprobeerd: het veld is niet zichtbaar" },
    "input#invoer": { kind: "code", arrived: false, prevented: "beforeinput", onpaste: null, autocomplete: null, notTried: null },
    "input#schaduw": { kind: "password", arrived: true, prevented: null, onpaste: null, autocomplete: null, notTried: null },
  });
  assert.ok(!("input#naam" in rows), "a field that is no password or code field is left alone");
  assert.ok(probe.fields.filter((field) => field.arrived !== null).every((field) => field.restored === true));
  // Every field holds what it held, the form was not sent, and no request left the page.
  assert.deepEqual(await page.evaluate(() => ["ww", "geen", "code", "sms", "invoer"].map((id) => (document.getElementById(id) as HTMLInputElement).value)), ["", "", "12", "", ""]);
  assert.equal(await page.evaluate(() => (window as unknown as { submits?: number }).submits ?? 0), 0);
  assert.deepEqual(posts, []);
  assert.equal(page.url(), `${origin}/`);
  await context.close();
});

test("a page whose facts show no password or code field is not loaded again for the paste", () => {
  assert.equal(mayHoldPasteField([{ tag: "input", type: "text", name: "q", labelText: "Zoeken" }, { tag: "button", type: "submit" }]), false);
  assert.equal(mayHoldPasteField([{ tag: "input", type: "password" }]), true);
  assert.equal(mayHoldPasteField([{ tag: "input", type: "text", autocomplete: "one-time-code" }]), true);
  assert.equal(mayHoldPasteField([{ tag: "input", type: "tel", labelText: "Sms-code" }]), true);
  assert.equal(mayHoldPasteField([{ tag: "input", type: "text", path: ["form > input#otp"] }]), true, "the id is in the path");
  assert.equal(mayHoldPasteField([{ tag: "input", type: "checkbox", labelText: "Stuur mij een sms-code" }]), false, "a checkbox holds no code");
});

test("a paste that did not arrive says why, and a refusal by the page wins", () => {
  const state = (extra: Partial<PasteFieldState> = {}): PasteFieldState => ({ length: 0, holds: false, focused: true, readOnly: false, disabled: false, type: "password", ...extra });
  const fired = { paste: { fired: true, prevented: false }, beforeinput: { fired: true, prevented: false } };
  assert.deepEqual(pasteOutcome(state(), state({ length: 4, holds: true }), fired), { arrived: true, prevented: null, reasonNl: null });
  assert.deepEqual(pasteOutcome(state(), state(), { ...fired, paste: { fired: true, prevented: true } }), { arrived: false, prevented: "paste", reasonNl: "een paste-handler van de pagina hield het plakken tegen" });
  assert.equal(pasteOutcome(state(), null, fired).reasonNl, "de pagina navigeerde bij het plakken");
  assert.match(pasteOutcome(state(), state(), fired).reasonNl!, /zonder dat een handler het plakken tegenhield/);
});

test("the dossier has a row per pasted field, a field on more pages once, and the fields of an opened state apart", () => {
  const field = (where: string, extra: Record<string, unknown> = {}) => ({ kind: "password", where, type: "password", name: "Wachtwoord", autocomplete: "off", onpaste: null, visible: true, arrived: true, prevented: null, reasonNl: null, restored: true, ...extra });
  const page = (label: string, fields: unknown[] | null) => ({ label, item: { url: `https://site.nl/${label}`, slug: label }, facts: {}, ...(fields ? { paste: { note: "", pasted: "text", fields } } : {}) }) as unknown as PageData;
  const refused = field("input#wachtwoord", { onpaste: "return false", arrived: false, prevented: "paste", reasonNl: "een paste-handler van de pagina hield het plakken tegen" });
  const run = {
    pages: [page("P1", [refused]), page("P2", [refused, field("input#nieuw")]), page("P3", null)],
    siteStates: { states: [{ id: "component-inlog", reached: true }] },
    stateEvidence: { "component-inlog": { paste: { note: "", pasted: "text", fields: [field("input#pin", { kind: "code", autocomplete: "one-time-code" })] } } },
  } as unknown as RunData;
  const found = paste(run, "3.3.8") as { examined: boolean; pagesExamined: number; pagesNotExamined: string[]; statesExamined: number; fieldsTried: number; pasteRefused: number; fields: { field: string; prevented: string | null; onpaste: string | null; pages: string }[]; states: { state: string; field: string; kind: string }[] };
  assert.equal(found.examined, true);
  assert.deepEqual([found.pagesExamined, found.pagesNotExamined, found.statesExamined, found.fieldsTried, found.pasteRefused], [2, ["P3"], 1, 4, 2]);
  assert.deepEqual(found.fields.map((row) => [row.field, row.prevented, row.onpaste]), [["input#wachtwoord", "paste-handler", "return false"], ["input#nieuw", null, null]]);
  assert.deepEqual(found.states.map((row) => [row.state, row.field, row.kind]), [["component-inlog", "input#pin", "code"]]);
  const old = paste({ pages: [page("P1", null)] } as unknown as RunData, "3.3.8") as { examined: boolean; note: string };
  assert.equal(old.examined, false);
});
