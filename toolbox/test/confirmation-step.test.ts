import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser } from "playwright";
import { ACCOUNT } from "../fixtures/account.ts";
import { startFixture, type FixtureServer, type SiteKey } from "../fixtures/serve.ts";
import { INPAGE_PATH, launchBrowser, loadPage, newContext } from "../src/browser/session.ts";
import { confirmationSeen, decideConfirmation, probeForms, transactionWords, type ConfirmationFacts } from "../src/instruments/forms.ts";
import { confirmationRows } from "../src/lib/extractors.ts";
import type { FormErrorState } from "../src/lib/rundata.ts";

/**
 * Whether a form asks to check or confirm before it sends (WCAG 3.3.4, #826). On Lindewaard the
 * application for a parking permit sends right after step 2 and the withdrawal has no step at all;
 * on Berkenveen the application has a step to check it and the withdrawal a checkbox to confirm.
 */

const facts = (overrides: Partial<ConfirmationFacts> = {}): ConfirmationFacts => ({
  submitNames: ["Versturen"],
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

type Attempt = FormErrorState["attempts"][number];
const attempt = (overrides: Partial<Attempt> = {}): Attempt => ({ input: "leeg verstuurd", submitted: true, requestBlocked: false, invalidFields: [], newVisibleMessages: [], liveRegionMessages: [], focusAfterSubmit: null, screenshot: null, ...overrides });

test("a form is a transaction by a strong word in its button or heading, or by a word for sending with a consequence before it", () => {
  assert.deepEqual(transactionWords(facts({ submitNames: ["Parkeervergunning intrekken"] })), ["intrekken"]);
  assert.deepEqual(transactionWords(facts({ submitNames: ["Volgende stap", "Aanvragen en betalen"] })), ["betalen"]);
  // A contact form sends, but nothing around it names a consequence.
  assert.deepEqual(transactionWords(facts({ submitNames: ["Bericht versturen"], textBefore: "Heeft u een vraag, een melding of een klacht? Stuur ons een bericht." })), []);
  assert.deepEqual(transactionWords(facts({ submitNames: ["Aanvraag indienen"], textBefore: "De leges zijn 45 euro." })), ["aanvraag", "indienen", "leges", "euro"]);
  // Searching, reading and logging in are no transaction, whatever the button says.
  assert.deepEqual(transactionWords(facts({ submitNames: ["Verwijderen"], method: "get" })), []);
  assert.deepEqual(transactionWords(facts({ submitNames: ["Verwijderen"], hasPassword: true })), []);
  assert.deepEqual(transactionWords(facts({ submitNames: ["Verwijderen"], search: true })), []);
});

test("what an attempt showed comes first, then the markup, then a request at the first click", () => {
  const write = (control: string, blocked = true): Attempt => attempt({ requestBlocked: blocked, confirmation: { seen: "write", control } });
  const intrekken = facts({ submitNames: ["Parkeervergunning intrekken"] });
  const none = decideConfirmation(intrekken, [write('button "Parkeervergunning intrekken"')]);
  assert.equal(none.confirmationStep, "none");
  assert.equal(none.confirmation!.seenBy, "proef");
  assert.equal(none.confirmation!.firstSubmitWrote, true);
  // A checkbox to confirm is a step, also when the submission then sends.
  assert.equal(decideConfirmation({ ...intrekken, checkbox: "Ik weet dat ik de aanvraag hierna niet kan terugzetten" }, [write('button "Parkeervergunning intrekken"')]).confirmationStep, "checkbox");
  // A window of the browser or a review step that an attempt showed.
  assert.equal(decideConfirmation(intrekken, [attempt({ confirmation: { seen: "nativeConfirm", control: 'button "x"' } })]).confirmationStep, "nativeConfirm");
  assert.equal(decideConfirmation(intrekken, [attempt(), attempt({ confirmation: { seen: "reviewPage", control: 'button "Controleer"' } }), write('button "Aanvragen"')]).confirmationStep, "reviewPage");
  // A held back request on a button to a next step: what the server shows then is not seen.
  assert.equal(decideConfirmation(facts({ submitNames: ["Volgende"], textBefore: "leges" }), [write('button "Volgende"')]).confirmationStep, "cannotTell");
  // Not submitted, but the button performs the transaction itself and the markup has no step.
  const markup = decideConfirmation(facts({ submitNames: ["Aanvragen en betalen"] }), [attempt({ submitted: false })]);
  assert.equal(markup.confirmationStep, "none");
  assert.equal(markup.confirmation!.seenBy, "opmaak");
  assert.equal(markup.confirmation!.firstSubmitWrote, null);
  assert.equal(decideConfirmation(facts({ submitNames: ["Aanvragen en betalen"], review: "Stap 3: controleer uw aanvraag; Gegevens wijzigen" }), []).confirmationStep, "reviewPage");
  assert.equal(decideConfirmation(facts({ submitNames: ["Volgende stap"] }), []).confirmationStep, "cannotTell");
});

test("an attempt shows a review step only with a new control to change the input and no invalid field", () => {
  const base = { nativeDialogs: [], dialogOpened: false, editBefore: new Set<string>(), navigated: false, invalid: false, newChunks: ["Stap 3: controleer uw aanvraag"], wrote: false };
  assert.equal(confirmationSeen({ ...base, review: { editControls: ["Gegevens wijzigen"], valuesShown: 0 } })?.seen, "reviewPage");
  assert.equal(confirmationSeen({ ...base, review: { editControls: ["Gegevens wijzigen"], valuesShown: 0 }, invalid: true }), null);
  assert.equal(confirmationSeen({ ...base, review: { editControls: ["Gegevens wijzigen"], valuesShown: 0 }, editBefore: new Set(["Gegevens wijzigen"]) }), null);
  assert.equal(confirmationSeen({ ...base, nativeDialogs: ["confirm"], review: { editControls: [], valuesShown: 0 } })?.seen, "nativeConfirm");
  assert.equal(confirmationSeen({ ...base, dialogOpened: true, review: { editControls: [], valuesShown: 0 } })?.seen, "dialog");
  assert.equal(confirmationSeen({ ...base, wrote: true, review: { editControls: [], valuesShown: 0 } })?.seen, "write");
});

let fixture: FixtureServer;
let browser: Browser;
let scratch: string;

before(async () => {
  scratch = mkdtempSync(join(tmpdir(), "loep-confirmation-"));
  mkdirSync(join(scratch, "states"));
  fixture = await startFixture({ ports: { defect: 0, clean: 0, thirdParty: 0 }, logFile: join(scratch, "server.log") });
  browser = await launchBrowser();
});

after(async () => {
  await browser?.close();
  await fixture?.close();
  rmSync(scratch, { recursive: true, force: true });
});

/** The forms of the permit page and of the withdrawal behind the login, probed where nothing may be sent. */
async function probeSite(key: SiteKey): Promise<FormErrorState[]> {
  const origin = fixture.origins[key];
  const context = await newContext(browser, { writes: null }, { active: true, blocked: 0 });
  await context.addInitScript({ path: INPAGE_PATH });
  // The cookie notice was answered before, as the sweep does before a probe: an open notice covers the form.
  await context.addCookies([{ name: "cookiekeuze", value: "weigeren", url: origin }]);
  // Logging in goes past the guard of the pages: it is how a person starts a run with a login.
  const login = await context.request.post(`${origin}/inloggen`, { form: { gebruikersnaam: ACCOUNT.username, wachtwoord: ACCOUNT.password }, maxRedirects: 0 });
  assert.equal(login.status(), 303);
  const page = await context.newPage();
  const forms: FormErrorState[] = [];
  for (const [label, path] of [["P1", "/vergunning.html"], ["P2", "/mijn/aanvragen.html"]] as const) {
    const url = `${origin}${path}`;
    await loadPage(page, url);
    forms.push(...(await probeForms(page, { label, url, outDir: scratch, openedVia: null, socketMessagesBlocked: () => 0, writes: false })));
  }
  await context.close();
  return forms;
}

test("Lindewaard: the permit application and the withdrawal have no step before sending, and nothing reached the site (#826)", async () => {
  const before = fixture.writes().length;
  const forms = await probeSite("defect");
  const rows = confirmationRows(forms).rows as { form: string; pages: string[]; confirmationStep: string; nl: string }[];
  const permit = rows.find((row) => row.form.includes("#vergunningformulier"));
  const withdrawal = rows.find((row) => row.form.includes("#intrekformulier"));
  assert.ok(permit, JSON.stringify(forms.map((form) => [form.form, form.confirmationStep, form.confirmation])));
  assert.deepEqual(permit.pages, ["P1"]);
  assert.ok(withdrawal, JSON.stringify(forms.map((form) => [form.form, form.confirmationStep, form.confirmation])));
  assert.deepEqual(withdrawal.pages, ["P2"]);
  // The withdrawal has no fields: it was submitted once, with the request held back, and that click went straight to sending.
  const withdrawn = forms.find((form) => form.form.includes("#intrekformulier"))!;
  assert.deepEqual(withdrawn.attempts.map((entry) => entry.input), ["leeg verstuurd"]);
  assert.equal(withdrawn.attempts[0]!.requestBlocked, true);
  assert.equal(withdrawn.confirmation!.firstSubmitWrote, true);
  assert.equal(withdrawn.confirmation!.seenBy, "proef");
  // The guard held back every request that can change something: only the login reached the site.
  assert.deepEqual(fixture.writes().slice(before), []);
});

test("Berkenveen: a step to check the application and a checkbox to confirm the withdrawal give no row (#826)", async () => {
  const forms = await probeSite("clean");
  const summary = confirmationRows(forms);
  assert.deepEqual(summary.rows, [], JSON.stringify(forms.map((form) => [form.form, form.confirmationStep, form.confirmation])));
  const steps = Object.fromEntries((summary.withStep as { form: string; confirmationStep: string }[]).map((row) => [row.form.includes("#vergunningformulier") ? "permit" : row.form.includes("#intrekformulier") ? "withdrawal" : row.form, row.confirmationStep]));
  assert.equal(steps.permit, "reviewPage");
  // The step to check was seen by an attempt: the click on "Controleer uw aanvraag" showed the input with a button to change it.
  assert.equal(forms.find((form) => form.form.includes("#vergunningformulier"))!.confirmation!.seenBy, "proef");
  assert.equal(steps.withdrawal, "checkbox");
});
