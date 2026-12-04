import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright";
import { ACCOUNT } from "../fixtures/account.ts";
import { startFixture, type FixtureServer, type SiteKey } from "../fixtures/serve.ts";
import { INPAGE_PATH, launchBrowser, loadPage, newContext } from "../src/browser/session.ts";
import { confirmationSeen, decideConfirmation, mayWrite, probeForms, transactionWords, writeSendsForm, type ConfirmationFacts } from "../src/instruments/forms.ts";
import { confirmationRows, confirmationWeight, formErrors } from "../src/lib/extractors.ts";
import type { FormErrorState, RunData } from "../src/lib/rundata.ts";
import { decideWrites, writeAccess } from "../src/lib/writes.ts";

/**
 * Whether a form asks to check or confirm before it sends (WCAG 3.3.4, #826). On Lindewaard the
 * application for a parking permit sends right after step 2 and the withdrawal has no step at all;
 * on Berkenveen the application has a step to check it and the withdrawal a checkbox to confirm.
 * A form without fields is clicked only where nothing can leave the browser.
 */

const facts = (overrides: Partial<ConfirmationFacts> = {}): ConfirmationFacts => ({
  submitNames: ["Versturen"],
  primarySubmit: "Versturen",
  actionUrl: "https://gemeente.example/formulier",
  dialogTrigger: false,
  headings: [],
  formName: "",
  textBefore: "",
  checkbox: null,
  review: null,
  inlineConfirm: false,
  hasPassword: false,
  search: false,
  method: "post",
  ...overrides,
});
const submit = (name: string): Partial<ConfirmationFacts> => ({ submitNames: [name], primarySubmit: name });

type Attempt = FormErrorState["attempts"][number];
const attempt = (overrides: Partial<Attempt> = {}): Attempt => ({ input: "leeg verstuurd", submitted: true, requestBlocked: false, invalidFields: [], newVisibleMessages: [], liveRegionMessages: [], focusAfterSubmit: null, screenshot: null, ...overrides });
const write = (control: string, extra: Partial<NonNullable<Attempt["confirmation"]>> = {}, completeInput = true): Attempt =>
  attempt({ input: "verplichte velden gevuld, optionele leeg", completeInput, requestBlocked: extra.heldBack ?? true, confirmation: { seen: "write", control, heldBack: true, complete: completeInput, submitControl: true, elsewhere: false, ...extra } });
const PAGE = "https://gemeente.example/aanvragen";

test("a form is a transaction by a strong word in its own submit control or heading, or by a word for sending with a consequence before it", () => {
  assert.deepEqual(transactionWords(facts(submit("Parkeervergunning intrekken"))), ["intrekken"]);
  assert.deepEqual(transactionWords(facts({ submitNames: ["Volgende stap", "Aanvragen en betalen"], primarySubmit: "Aanvragen en betalen" })), ["betalen"]);
  // A lone "Verwijderen" next to the control that submits is no transaction.
  assert.deepEqual(transactionWords(facts({ submitNames: ["Opslaan", "Verwijderen"], primarySubmit: "Opslaan" })), []);
  assert.deepEqual(transactionWords(facts({ ...submit("Bericht versturen"), textBefore: "Heeft u een vraag, een melding of een klacht? Stuur ons een bericht." })), []);
  assert.deepEqual(transactionWords(facts({ ...submit("Aanvraag indienen"), textBefore: "De leges zijn 45 euro." })), ["aanvraag", "indienen", "leges", "euro"]);
  assert.deepEqual(transactionWords(facts({ ...submit("Aanvraag indienen"), textBefore: "U kunt de aanvraag hierna niet terugzetten." })), ["aanvraag", "indienen", "niet terugzetten"]);
  // Whole words: no costs, and the European Union holds no euro.
  assert.deepEqual(transactionWords(facts({ ...submit("Aanvraag indienen"), textBefore: "Aan deze aanvraag zijn geen kosten verbonden. Volgens de Europese regels." })), []);
  assert.deepEqual(transactionWords(facts({ ...submit("Verwijderen"), hasPassword: true })), []);
  assert.deepEqual(transactionWords(facts({ ...submit("Verwijderen"), search: true })), []);
  // A form that names no method is GET: with fields an attempt that saw it write overrides that, without fields never.
  assert.deepEqual(transactionWords(facts({ ...submit("Verwijderen"), method: "get" })), []);
  assert.deepEqual(transactionWords(facts({ ...submit("Verwijderen"), method: "get" }), { wrote: true }), ["verwijderen"]);
  assert.deepEqual(transactionWords(facts({ ...submit("Verwijderen"), method: "get" }), { wrote: true, fieldless: true }), []);
});

test("only a write of the form itself counts: its action, a new page, or a script of the site; never a tracking service elsewhere", () => {
  const origin = "https://gemeente.example";
  assert.equal(writeSendsForm({ url: "https://www.google-analytics.com/g/collect", mainFrameNavigation: false, resourceType: "ping" }, origin, "/intrekken"), false);
  assert.equal(writeSendsForm({ url: "https://gemeente.piwik.pro/ppms.php", mainFrameNavigation: false, resourceType: "xhr" }, origin, "/intrekken"), false);
  assert.equal(writeSendsForm({ url: `${origin}/teller`, mainFrameNavigation: false, resourceType: "ping" }, origin, "/intrekken"), false);
  assert.equal(writeSendsForm({ url: `${origin}/intrekken`, mainFrameNavigation: false, resourceType: "ping" }, origin, "/intrekken"), true);
  assert.equal(writeSendsForm({ url: `${origin}/api/aanvraag`, mainFrameNavigation: false, resourceType: "fetch" }, origin, null), true);
  assert.equal(writeSendsForm({ url: "https://betalen.example/ideal", mainFrameNavigation: true, resourceType: "document" }, origin, null), true);
});

test("a form sends for real only when its page and the address it sends to are both on the test environment", () => {
  const scratch = mkdtempSync(join(tmpdir(), "loep-maywrite-"));
  try {
    const access = writeAccess(scratch, { ...decideWrites("http://127.0.0.1:4799/", { allowWrites: true })!, maxWrites: 5, spacingSeconds: 0 }, "test");
    assert.equal(mayWrite(access, "http://127.0.0.1:4799/a.html", "http://127.0.0.1:4799/send"), true);
    assert.equal(mayWrite(access, "http://127.0.0.1:4799/a.html", "https://www.gemeente.example/send"), false);
    assert.equal(mayWrite(access, "https://www.gemeente.example/a.html", "http://127.0.0.1:4799/send"), false);
    assert.equal(mayWrite(null, "http://127.0.0.1:4799/a.html", null), false);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("only attempts with complete valid input count; a held back write says the server's answer was not seen, and another party leaves it open", () => {
  const intrekken = facts(submit("Parkeervergunning intrekken"));
  // Held back on complete input on the control that submits and is the transaction: no step, seen by the probe, with the answer not seen.
  const none = decideConfirmation(intrekken, [write('button "Parkeervergunning intrekken"')], PAGE);
  assert.deepEqual([none.confirmationStep, none.confirmation!.seenBy, none.confirmation!.firstSubmitWrote, none.confirmation!.writeHeldBack], ["none", "proef", true, true]);
  assert.match(none.confirmation!.nl, /niet gezien/);
  // A write on incomplete input proves nothing; the markup then speaks, and the first submission with complete input is the one that counts.
  const incomplete = decideConfirmation(intrekken, [write('button "Parkeervergunning intrekken"', {}, false)], PAGE);
  assert.deepEqual([incomplete.confirmation!.seenBy, incomplete.confirmation!.firstSubmitWrote], ["opmaak", null]);
  // A write from a control that does not submit the form, or sends it to another window, decides nothing.
  assert.equal(decideConfirmation(intrekken, [write('button "Parkeervergunning intrekken"', { submitControl: false })], PAGE).confirmation!.seenBy, "opmaak");
  // A write that reached a test environment decides.
  const real = decideConfirmation(intrekken, [write('button "Parkeervergunning intrekken"', { heldBack: false })], PAGE);
  assert.deepEqual([real.confirmationStep, real.confirmation!.seenBy, real.confirmation!.writeHeldBack], ["none", "proef", false]);
  // A held back request on a button to a next step: what the server shows then is not seen.
  assert.equal(decideConfirmation(facts({ ...submit("Volgende"), textBefore: "leges" }), [write('button "Volgende"')], PAGE).confirmationStep, "cannotTell");
  // A payment handed to another party is no "no step": that party can show one.
  assert.equal(decideConfirmation(facts(submit("Betalen")), [write('button "Betalen"', { heldBack: false, elsewhere: true })], PAGE).confirmationStep, "cannotTell");
  assert.equal(decideConfirmation(facts({ ...submit("Betalen"), actionUrl: "https://betaal.example/start" }), [], PAGE).confirmationStep, "cannotTell");
  // A checkbox to confirm is a step, unless the form went out with it unchecked.
  const box = { ...intrekken, checkbox: "Ik weet dat ik de aanvraag hierna niet kan terugzetten" };
  assert.equal(decideConfirmation(box, [write('button "Parkeervergunning intrekken"', { boxChecked: true })], PAGE).confirmationStep, "checkbox");
  const past = decideConfirmation(box, [write('button "Parkeervergunning intrekken"', { boxChecked: false })], PAGE);
  assert.deepEqual([past.confirmationStep, past.confirmation!.seenBy], ["none", "proef"]);
  // A window, dialog or review step counts only from an attempt with complete valid input.
  assert.equal(decideConfirmation(intrekken, [attempt({ completeInput: true, confirmation: { seen: "nativeConfirm", control: 'button "x"' } })], PAGE).confirmationStep, "nativeConfirm");
  assert.equal(decideConfirmation(intrekken, [attempt({ completeInput: false, confirmation: { seen: "dialog", control: 'button "x"' } })], PAGE).confirmation!.seenBy, "opmaak");
  assert.equal(decideConfirmation(intrekken, [attempt({ completeInput: true, confirmation: { seen: "reviewPage", control: 'button "Controleer"' } }), write('button "Aanvragen"')], PAGE).confirmationStep, "reviewPage");
  const markup = decideConfirmation(facts(submit("Aanvragen en betalen")), [attempt({ submitted: false })], PAGE);
  assert.deepEqual([markup.confirmationStep, markup.confirmation!.seenBy, markup.confirmation!.firstSubmitWrote], ["none", "opmaak", null]);
  assert.equal(decideConfirmation(facts({ ...submit("Aanvragen en betalen"), review: "Stap 3: controleer uw aanvraag; Gegevens wijzigen" }), [], PAGE).confirmationStep, "reviewPage");
  assert.equal(decideConfirmation(facts(submit("Volgende stap")), [], PAGE).confirmationStep, "cannotTell");
});

test("a form without fields is decided from its markup only: a step there, else open with the markup as the source", () => {
  const intrekken = facts(submit("Parkeervergunning intrekken"));
  const open = decideConfirmation(intrekken, [], PAGE, true);
  assert.deepEqual([open.confirmationStep, open.confirmation!.seenBy, open.confirmation!.firstSubmitWrote], ["cannotTell", "opmaak", null]);
  assert.equal(decideConfirmation({ ...intrekken, checkbox: "Ik weet dat ik dit niet kan terugzetten" }, [], PAGE, true).confirmationStep, "checkbox");
  assert.equal(decideConfirmation({ ...intrekken, inlineConfirm: true }, [], PAGE, true).confirmationStep, "nativeConfirm");
  assert.equal(decideConfirmation({ ...intrekken, dialogTrigger: true }, [], PAGE, true).confirmationStep, "dialog");
  const form: FormErrorState = { page: "P2", form: "#intrekformulier", action: "post /mijn/intrekken", openedVia: null, fields: [], submitControl: 'button "Parkeervergunning intrekken"', attempts: [], ...open };
  const [row] = confirmationRows([form]).rows as { submitted: boolean; confirmationStep: string }[];
  assert.deepEqual([row!.submitted, row!.confirmationStep], [false, "cannotTell"]);
});

test("an attempt shows a review step only with a new control to change the input, no invalid field, and on a new page the input itself", () => {
  const base = { nativeDialogs: [], dialogOpened: false, editBefore: new Set<string>(), navigated: false, invalid: false, newChunks: ["Stap 3: controleer uw aanvraag"], wrote: false };
  assert.equal(confirmationSeen({ ...base, review: { editControls: ["Gegevens wijzigen"], valuesShown: 0 } })?.seen, "reviewPage");
  assert.equal(confirmationSeen({ ...base, review: { editControls: ["Gegevens wijzigen"], valuesShown: 0 }, invalid: true }), null);
  assert.equal(confirmationSeen({ ...base, review: { editControls: ["Gegevens wijzigen"], valuesShown: 0 }, editBefore: new Set(["Gegevens wijzigen"]) }), null);
  assert.equal(confirmationSeen({ ...base, navigated: true, review: { editControls: ["Gegevens wijzigen"], valuesShown: 0 } }), null);
  assert.equal(confirmationSeen({ ...base, navigated: true, review: { editControls: ["Gegevens wijzigen"], valuesShown: 2 } })?.seen, "reviewPage");
  assert.equal(confirmationSeen({ ...base, nativeDialogs: ["confirm"], review: { editControls: [], valuesShown: 0 } })?.seen, "nativeConfirm");
  assert.equal(confirmationSeen({ ...base, dialogOpened: true, review: { editControls: [], valuesShown: 0 } })?.seen, "dialog");
  assert.equal(confirmationSeen({ ...base, wrote: true, review: { editControls: [], valuesShown: 0 } })?.seen, "write");
});

test("one form on several pages is one entry that keeps its strongest result", () => {
  const form = (page: string, step: FormErrorState["confirmationStep"], seenBy: "proef" | "opmaak" | null): FormErrorState => ({
    page, form: "#aanvraag", action: "post /aanvraag", openedVia: null, fields: [], submitControl: 'button "Aanvragen en betalen"', attempts: [],
    confirmationStep: step, confirmation: { seenBy, firstSubmitWrote: null, writeHeldBack: null, transactionWords: ["betalen"], nl: "" },
  });
  const summary = confirmationRows([form("P1", "none", "opmaak"), form("P2", "reviewPage", "proef"), form("P3", "cannotTell", null)]);
  assert.deepEqual(summary.rows, []);
  assert.deepEqual(summary.undecided, []);
  const [kept] = summary.withStep as { pages: string[]; confirmationStep: string }[];
  assert.deepEqual([kept!.pages, kept!.confirmationStep], [["P1", "P2", "P3"], "reviewPage"]);
  assert.ok(confirmationWeight(form("x", "none", "proef")) > confirmationWeight(form("x", "none", "opmaak")));
});

test("the dossier tells a run before this measurement by the mark of the probe, not by an empty list of forms", () => {
  const run = (mark: boolean): RunData => ({ pages: [], states: { dialogs: [], formErrors: [], ...(mark ? { confirmationProbe: 1 } : {}), examined: { triggers: 0, forms: 0, hoverTargets: 0 } } }) as unknown as RunData;
  const older = (formErrors(run(false), "3.3.4") as { confirmation: { examined: boolean } }).confirmation;
  const current = (formErrors(run(true), "3.3.4") as { confirmation: { examined: boolean; rows: unknown[] } }).confirmation;
  assert.equal(older.examined, false);
  assert.deepEqual([current.examined, current.rows], [true, []]);
});

let fixture: FixtureServer;
let browser: Browser;
let scratch: string;
let own: Server;
let ownOrigin: string;
/** Every request the own test server received, as "METHOD /path". */
const received: string[] = [];

/** Pages for the safety of the click on a form without fields, and for a form that disappears between attempts. */
const PAGES: Record<string, string> = {
  "/veilig.html": `<!doctype html><html lang="nl"><head><title>Veilig</title></head><body><main>
<h1>Uw zaken</h1>
<form id="eigen-route" method="post" action="/intrekken-a"><button type="submit" formmethod="get" formaction="/weg-a">Aanvraag intrekken</button></form>
<form id="luistert" method="post" action="/intrekken-b"><button type="submit" id="knop-b">Abonnement opzeggen</button></form>
<form id="document-fetch" method="post" action="/intrekken-c"><button type="submit">Machtiging intrekken</button></form>
<form id="document-weg" method="post" action="/intrekken-d"><button type="submit">Inschrijving annuleren</button></form>
<script>
document.getElementById("knop-b").addEventListener("click", function (event) { event.preventDefault(); location.href = "/weg-b"; });
document.addEventListener("click", function (event) {
  if (event.target.closest("#document-fetch")) fetch("/weg-c");
  if (event.target.closest("#document-weg")) { event.preventDefault(); location.href = "/weg-d"; }
});
</script></main></body></html>`,
  "/verschuif.html": `<!doctype html><html lang="nl"><head><title>Verschuif</title></head><body><main>
<form id="eerste" method="post" action="/eerste"><label for="a">Naam</label><input id="a" name="a"><button type="submit">Versturen</button></form>
<form id="tweede" method="post" action="/tweede"><label for="b">Plaats</label><input id="b" name="b"><button type="submit">Versturen</button></form>
<script>
window.secondSubmits = 0;
document.getElementById("eerste").addEventListener("submit", function (event) { event.preventDefault(); this.remove(); });
document.getElementById("tweede").addEventListener("submit", function (event) { event.preventDefault(); window.secondSubmits++; });
</script></main></body></html>`,
  "/ingevoegd.html": `<!doctype html><html lang="nl"><head><title>Ingevoegd</title></head><body><main>
<form method="post" action="/aanvraag"><button type="submit">Aanvraag intrekken</button></form>
<form method="post" action="/aanvraag"><label for="k">Kenteken</label><input id="k" name="k"><button type="submit">Opslaan</button></form>
<script>
window.withdrawals = 0;
const [withdraw, edit] = document.querySelectorAll("form");
withdraw.addEventListener("submit", function (event) { event.preventDefault(); window.withdrawals++; });
edit.addEventListener("submit", function (event) {
  event.preventDefault();
  if (document.querySelector("form[action='/elders']")) return;
  const added = document.createElement("form");
  added.setAttribute("action", "/elders");
  added.innerHTML = "<p>Nieuw</p>";
  document.querySelector("main").prepend(added);
});
</script></main></body></html>`,
  "/teller.html": `<!doctype html><html lang="nl"><head><title>Teller</title></head><body><main>
<form id="contact" method="post" action="/contact"><label for="c">Bericht</label><input id="c" name="c"><button type="submit">Bericht versturen</button></form>
<script>
document.getElementById("contact").addEventListener("submit", function (event) { event.preventDefault(); navigator.sendBeacon("TRACKER/collect", "klik"); });
</script></main></body></html>`,
};

before(async () => {
  scratch = mkdtempSync(join(tmpdir(), "loep-confirmation-"));
  mkdirSync(join(scratch, "states"));
  fixture = await startFixture({ ports: { defect: 0, clean: 0, thirdParty: 0 }, logFile: join(scratch, "server.log") });
  own = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://x").pathname;
    received.push(`${request.method} ${path}`);
    const page = PAGES[path];
    if (page) return void response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page.replace("TRACKER", `http://localhost:${(own.address() as AddressInfo).port}`));
    response.writeHead(204).end();
  });
  await new Promise<void>((resolve) => own.listen(0, "127.0.0.1", resolve));
  ownOrigin = `http://127.0.0.1:${(own.address() as AddressInfo).port}`;
  browser = await launchBrowser();
});

after(async () => {
  await browser?.close();
  await fixture?.close();
  await new Promise<void>((resolve) => (own ? own.close(() => resolve()) : resolve()));
  rmSync(scratch, { recursive: true, force: true });
});

/** A page where nothing may be sent, as in a run without a test environment. */
async function guardedPage(origin: string): Promise<Page> {
  const context = await newContext(browser, { writes: null }, { active: true, blocked: 0 });
  await context.addInitScript({ path: INPAGE_PATH });
  // The cookie notice was answered before, as the sweep does before a probe: an open notice covers the form.
  await context.addCookies([{ name: "cookiekeuze", value: "weigeren", url: origin }]);
  return context.newPage();
}

/** The forms of the permit page and of the withdrawal behind the login, probed where nothing may be sent. */
async function probeSite(key: SiteKey): Promise<FormErrorState[]> {
  const origin = fixture.origins[key];
  const page = await guardedPage(origin);
  // Logging in goes past the guard of the pages: it is how a person starts a run with a login.
  const login = await page.context().request.post(`${origin}/inloggen`, { form: { gebruikersnaam: ACCOUNT.username, wachtwoord: ACCOUNT.password }, maxRedirects: 0 });
  assert.equal(login.status(), 303);
  const forms: FormErrorState[] = [];
  for (const [label, path] of [["P1", "/vergunning.html"], ["P2", "/mijn/aanvragen.html"]] as const) {
    const url = `${origin}${path}`;
    await loadPage(page, url);
    forms.push(...(await probeForms(page, { label, url, outDir: scratch, openedVia: null, socketMessagesBlocked: () => 0, writes: false })));
  }
  await page.context().close();
  return forms;
}

const summaryOf = (forms: FormErrorState[]): string => JSON.stringify(forms.map((form) => [form.form, form.confirmationStep, form.confirmation, form.attempts.map((entry) => entry.confirmation)]));

test("Lindewaard: the permit application and the withdrawal have no step before sending, and nothing reached the site (#826)", async () => {
  const before = fixture.writes().length;
  const forms = await probeSite("defect");
  const rows = confirmationRows(forms).rows as { form: string; pages: string[]; confirmationStep: string; nl: string }[];
  const permit = rows.find((row) => row.form.includes("#vergunningformulier"));
  const withdrawal = rows.find((row) => row.form.includes("#intrekformulier"));
  assert.ok(permit, summaryOf(forms));
  assert.deepEqual(permit.pages, ["P1"]);
  assert.ok(withdrawal, summaryOf(forms));
  assert.deepEqual(withdrawal.pages, ["P2"]);
  // The withdrawal has no fields: it is never submitted. Its markup shows no step, so it is a candidate from the markup.
  const withdrawn = forms.find((form) => form.form.includes("#intrekformulier"))!;
  assert.deepEqual(withdrawn.attempts, [], summaryOf(forms));
  assert.match(withdrawn.notAttemptedNl ?? "", /nooit verstuurd/);
  assert.deepEqual([withdrawn.confirmationStep, withdrawn.confirmation!.seenBy], ["cannotTell", "opmaak"]);
  // The guard held back every request that can change something: only the login reached the site.
  assert.deepEqual(fixture.writes().slice(before), []);
});

test("Berkenveen: a step to check the application and a checkbox to confirm the withdrawal give no row (#826)", async () => {
  const forms = await probeSite("clean");
  const summary = confirmationRows(forms);
  assert.deepEqual(summary.rows, [], summaryOf(forms));
  const steps = Object.fromEntries((summary.withStep as { form: string; confirmationStep: string }[]).map((row) => [row.form.includes("#vergunningformulier") ? "permit" : row.form.includes("#intrekformulier") ? "withdrawal" : row.form, row.confirmationStep]));
  assert.equal(steps.permit, "reviewPage");
  assert.equal(steps.withdrawal, "checkbox");
  // The withdrawal of Berkenveen has fields (the checkbox), so it is tried; its checkbox is what makes it no row.
  assert.ok(forms.find((form) => form.form.includes("#intrekformulier"))!.attempts.length > 0);
});

test("a form without fields is never submitted, whatever its button or a script would do; only the page itself reaches the server", async () => {
  received.length = 0;
  const page = await guardedPage(ownOrigin);
  const url = `${ownOrigin}/veilig.html`;
  await loadPage(page, url);
  const forms = await probeForms(page, { label: "P1", url, outDir: scratch, openedVia: null, socketMessagesBlocked: () => 0, writes: false });
  await page.waitForTimeout(500);
  await page.context().close();
  assert.equal(forms.length, 4, summaryOf(forms));
  for (const form of forms) {
    assert.deepEqual(form.attempts, [], summaryOf(forms));
    assert.equal(form.confirmation!.seenBy, "opmaak");
  }
  assert.deepEqual(received.filter((line) => line !== "GET /veilig.html"), [], "nothing but the page itself reached the server");
});

test("an attempt that finds another form at the same place stops instead of clicking that one", async () => {
  received.length = 0;
  const page = await guardedPage(ownOrigin);
  const url = `${ownOrigin}/verschuif.html`;
  await loadPage(page, url);
  // The page is not loaded again after the first form removed itself: the index of that form then holds the second.
  const forms = await probeForms(page, { label: "P1", url, outDir: scratch, openedVia: null, socketMessagesBlocked: () => 0, writes: false, restore: async () => undefined });
  const first = forms.find((form) => form.form.includes("#eerste"))!;
  assert.equal(first.attempts.length, 1, summaryOf(forms));
  assert.match(first.notAttemptedNl ?? "", /niet meer op de pagina/);
  const second = forms.find((form) => form.form.includes("#tweede"));
  const secondSubmits = await page.evaluate(() => (window as unknown as { secondSubmits: number }).secondSubmits);
  // Every submission of the second form is one of its own attempts, none of the first form's.
  assert.equal(secondSubmits, second?.attempts.filter((entry) => entry.submitted).length ?? 0, summaryOf(forms));
  await page.context().close();
});

test("a sibling form inserted between attempts never makes the probe click a form without fields that sends to the same action", async () => {
  received.length = 0;
  const page = await guardedPage(ownOrigin);
  const url = `${ownOrigin}/ingevoegd.html`;
  await loadPage(page, url);
  // The page is not loaded again: after the first attempt a new first form moves the withdrawal onto the path the edit form had.
  const forms = await probeForms(page, { label: "P1", url, outDir: scratch, openedVia: null, socketMessagesBlocked: () => 0, writes: false, restore: async () => undefined });
  const withdrawals = await page.evaluate(() => (window as unknown as { withdrawals: number }).withdrawals);
  await page.context().close();
  assert.equal(withdrawals, 0, summaryOf(forms));
  const edit = forms.find((form) => form.fields.length > 0)!;
  assert.equal(edit.attempts.length, 1, summaryOf(forms));
  assert.match(edit.notAttemptedNl ?? "", /niet meer op de pagina/);
  assert.deepEqual(received.filter((line) => line !== "GET /ingevoegd.html"), []);
});

test("a count sent to a tracking service on the click is not the form going out", async () => {
  const page = await guardedPage(ownOrigin);
  const url = `${ownOrigin}/teller.html`;
  await loadPage(page, url);
  const [form] = await probeForms(page, { label: "P1", url, outDir: scratch, openedVia: null, socketMessagesBlocked: () => 0, writes: false });
  await page.context().close();
  assert.ok(form!.attempts.length > 0);
  assert.ok(form!.attempts.every((entry) => entry.confirmation?.seen !== "write"), summaryOf([form!]));
  assert.notEqual(form!.confirmation!.firstSubmitWrote, true);
});
