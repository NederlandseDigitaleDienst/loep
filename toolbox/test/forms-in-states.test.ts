import assert from "node:assert/strict";
import { mkdtemp, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright";
import { INPAGE_PATH, launchBrowser, loadPage, newContext, refusedSoFar, type WriteGuard } from "../src/browser/session.ts";
import { arrowFocusInState, FormClaims, formsAndArrowsInStatesAgain, inState, probeArrowFocusInStates, probeFormsInStates } from "../src/commands/states.ts";
import type { ModelSweep, StateOpener } from "../src/commands/modelsweep.ts";
import { lookOnlyChanges, probeForms, type FieldLook } from "../src/instruments/forms.ts";
import { StepStop } from "../src/instruments/limit.ts";
import { focusChanges, formErrors, settings } from "../src/lib/extractors.ts";
import type { FormErrorState, RunData, States } from "../src/lib/rundata.ts";
import { decideWrites, recordWrites, setRunWrites, writeBudget, type WritePermission } from "../src/lib/writes.ts";
import { holds } from "../src/session/recipe.ts";
import { DEFAULT_DAEMON_LIMITS, Politeness, scopeForRun, type Scope } from "../src/session/safety.ts";
import { openSurface, type Surface } from "../src/session/surface.ts";
import { startServer, type FixtureServer } from "./fixtures/session-site/server.ts";

/**
 * The form, settings and arrow-key probes in a state of the site model (#832): a later step of an
 * application with a form that only exists there, a field that only turns red when it is left empty,
 * a setting that saves by itself, and a menu where an arrow key takes the visitor elsewhere.
 */

let site: FixtureServer;
let browser: Browser;
let out: string;

before(async () => {
  site = await startServer();
  browser = await launchBrowser();
  out = await mkdtemp(join(tmpdir(), "loep-forms-in-states-"));
  await mkdir(join(out, "states"), { recursive: true });
});

after(async () => {
  setRunWrites(null);
  await browser.close();
  await site.close();
});

const STEP_TWO = { kind: "visible" as const, selector: "#stap2" };

/** A page in a context without permission to send: the guard holds back every request that can change something. */
async function open(path: string): Promise<Page> {
  const context = await newContext(browser, { writes: null }, { active: true, blocked: 0 });
  await context.addInitScript({ path: INPAGE_PATH });
  const page = await context.newPage();
  await loadPage(page, `${site.origin}${path}`);
  return page;
}

/** A state of the model: the page, opened by `reach`, with step 2 shown by its button. */
function stepTwoWith(counter: { opened: number }, reach: () => Promise<{ page: Page; surface: Surface }>): StateOpener & { open: NonNullable<StateOpener["open"]> } {
  return {
    base: { id: "proces-aanvraag-stap-2", kind: "process", modelId: "aanvraag", pageTypes: ["start"], recipe: "proces-aanvraag-stap-2", openWith: "--state proces-aanvraag-stap-2" },
    primary: true,
    ownScheme: false,
    startUrl: `${site.origin}/state-form.html`,
    key: "k",
    open: async () => {
      counter.opened++;
      const { page, surface } = await reach();
      await page.click("#verder");
      return { surface, reached: (await holds(page, STEP_TWO)).holds, reasonNl: null, post: STEP_TWO };
    },
  };
}

/** Step 2 in a window without permission to send. */
const stepTwo = (counter: { opened: number }): ReturnType<typeof stepTwoWith> =>
  stepTwoWith(counter, async () => {
    const page = await open("/state-form.html");
    return { page, surface: { page, context: page.context() } as unknown as Surface };
  });

const modelWith = (openers: StateOpener[]): ModelSweep => ({ openers: () => openers }) as unknown as ModelSweep;
const writesReceived = (): string[] => site.requests.filter((request) => request.method !== "GET" && request.method !== "HEAD").map((request) => `${request.method} ${request.path}`);

test("a form that only exists in a state is tried there without sending anything on a site without permission, and a form a page tried is left alone", async () => {
  site.requests.length = 0;
  const claims = new FormClaims();
  // The page first, as the sweep does: the search form in the header is tried and claimed there.
  const page = await open("/state-form.html");
  const onPage = claims.probe();
  const pageForms = await probeForms(page, { label: "P1", url: page.url(), outDir: out, openedVia: null, socketMessagesBlocked: () => 0, claim: onPage.claim });
  onPage.settle(pageForms);
  await page.context().close();
  assert.deepEqual(pageForms.map((form) => form.action), ["get /zoeken"]);

  const counter = { opened: 0 };
  const seen = new Set<string>();
  const found = await probeFormsInStates(modelWith([stepTwo(counter), { ...stepTwo(counter), base: { ...stepTwo(counter).base, id: "niet-te-openen" }, open: null, notOpenedNl: "de knop ontbrak" }]), { outDir: out, claims, seen, labelOf: () => "P1" });

  assert.deepEqual(writesReceived(), [], "nothing that can change something reached the site");
  // The filter form takes the page elsewhere: the state is opened again for the form after it.
  assert.deepEqual(found.forms.map((form) => form.action), ["get /kinds.html", "post /aanvraag"], "both forms of step 2; the search form was claimed on the page");
  const form = found.forms.find((entry) => entry.action === "post /aanvraag")!;
  assert.equal(form.state, "proces-aanvraag-stap-2");
  assert.equal(form.openedVia, "toestand proces-aanvraag-stap-2");
  assert.equal(form.page, "P1");
  assert.ok(form.attempts.every((attempt) => attempt.sent === undefined), "no attempt was really sent");
  assert.ok(form.attempts.some((attempt) => attempt.requestBlocked), "a submission that wanted to leave was held back by the guard");
  assert.ok(!form.attempts.some((attempt) => attempt.input === "geldige testwaarden"), "without permission there is no attempt with valid values");

  // The name field only turned red when it was left empty: no aria-invalid, no text.
  const empty = form.attempts.find((attempt) => attempt.input === "leeg verstuurd")!;
  assert.deepEqual(empty.invalidFields, []);
  assert.deepEqual(empty.styleChangedOnly?.map((field) => field.name), ["Naam"]);
  assert.match(empty.styleChangedOnly![0]!.changes.join(" "), /border: 1px solid rgb\(118, 118, 118\) -> 2px solid rgb\(212, 0, 0\)/);
  assert.equal(empty.outcome?.nothing, true, "a red border does not hide that no request, message or other page followed");
  // After valid values a look is not compared: a green border there is no error.
  assert.equal(form.attempts.find((attempt) => attempt.input !== "leeg verstuurd" && attempt.input !== "ongeldige invoer")?.styleChangedOnly, undefined);

  // The select list, the checkbox and the radio buttons in step 2 are new there and changed once; the checkbox saves by itself, and that request was held back and is said.
  assert.ok(found.settings.length >= 3, found.settings.map((row) => row.control).join(" | "));
  assert.ok(found.settings.every((row) => row.state === "proces-aanvraag-stap-2" && row.openedVia === "toestand proces-aanvraag-stap-2"));
  const saving = found.settings.find((row) => row.control.startsWith("input[checkbox]"))!;
  assert.ok(saving, found.settings.map((row) => `${row.control}: ${row.contextChange}`).join(" | "));
  assert.match(saving.contextChange!, /verstuurde een verzoek dat iets kan wijzigen: POST \/autosave \(tegengehouden\)/);
  assert.deepEqual(found.rows.map((row) => [row.state, row.examined, row.forms, row.settings]), [["proces-aanvraag-stap-2", true, 2, found.settings.length], ["niet-te-openen", false, 0, 0]]);
  assert.ok((found.rows[0]!.writesHeldBack ?? 0) >= 1, "the request of the setting that saves by itself was held back");
  assert.match(found.rows[1]!.reasonNl!, /de knop ontbrak/);

  // A second run over the same states tries nothing again: the forms are claimed and the settings were changed.
  const again = await probeFormsInStates(modelWith([stepTwo(counter)]), { outDir: out, claims, seen, labelOf: () => "P1" });
  assert.deepEqual([again.forms.length, again.settings.length], [0, 0]);
  assert.deepEqual(writesReceived(), []);

  // The dossier carries the state rows that say something and the field that only changed look; a process of the model without a row counts as not examined.
  const states = { dialogs: [], formErrors: [...pageForms, ...found.forms], singleKeys: { pagesExamined: 1, keysPressed: [], reactions: [] }, hover: [], examined: { triggers: 0, forms: 3, hoverTargets: 0 }, settings: found.settings, formsInStates: found.rows } satisfies States;
  const run = { pages: [], states, siteStates: { states: [{ id: "proces-zonder-rij", kind: "process" }, { id: "blocker-cookies-smal", kind: "blocker" }] } } as unknown as RunData;
  const dossier = formErrors(run, "3.3.1") as { fieldsOnlyChangedLook: { count: number; rows: { state?: string; fields: { name: string | null }[] }[] }; inStates: { notReached: { state: string }[]; withFindings: { state: string }[] } };
  assert.equal(dossier.fieldsOnlyChangedLook.count, 1);
  assert.deepEqual(dossier.fieldsOnlyChangedLook.rows.map((entry) => [entry.state, entry.fields.map((field) => field.name)]), [["proces-aanvraag-stap-2", ["Naam"]]]);
  assert.deepEqual(dossier.inStates.withFindings.map((row) => row.state), ["proces-aanvraag-stap-2"]);
  assert.deepEqual(dossier.inStates.notReached.map((row) => row.state), ["niet-te-openen", "proces-zonder-rij"]);
  assert.equal((settings(run, "3.2.2") as { inStates: { withFindings: unknown[] } }).inStates.withFindings.length, 1);
});

test("a states.json from before these probes gets them in its states, without trying a form it tried before", async () => {
  site.requests.length = 0;
  const counter = { opened: 0 };
  // An earlier sweep tried the application form already, in this state; it had no rows for the probes in states.
  const claims = new FormClaims();
  const earlier = await probeFormsInStates(modelWith([stepTwo(counter)]), { outDir: out, claims, seen: new Set(), labelOf: () => "P1" });
  const application = earlier.forms.find((form) => form.action === "post /aanvraag")!;
  const states = { dialogs: [], formErrors: [application], singleKeys: { pagesExamined: 1, keysPressed: [], reactions: [] }, hover: [], examined: { triggers: 0, forms: 1, hoverTargets: 0 }, settings: [] } as States;
  const run = { pages: [], states } as unknown as RunData & { states: States };
  counter.opened = 0;
  await formsAndArrowsInStatesAgain(modelWith([stepTwo(counter)]), run, out, (_opener, rows) => rows !== undefined);
  // The search form was not in the earlier rows either, so it is tried as well: a GET, which changes nothing.
  assert.deepEqual(states.formErrors.map((form) => form.action), ["post /aanvraag", "get /zoeken", "get /kinds.html"], "the earlier row stays, and only the forms it did not try are tried");
  assert.deepEqual(states.formsInStates?.map((row) => [row.state, row.examined]), [["proces-aanvraag-stap-2", true]]);
  assert.ok((states.settings?.length ?? 0) >= 3);
  assert.deepEqual(states.arrowFocusInStates?.map((row) => [row.state, row.walks]), [["proces-aanvraag-stap-2", 3]]);
  assert.deepEqual(writesReceived(), []);
  // With rows of the same recipe nothing is probed again.
  counter.opened = 0;
  await formsAndArrowsInStatesAgain(modelWith([stepTwo(counter)]), run, out, (_opener, rows) => rows !== undefined);
  assert.equal(counter.opened, 0);
});

test("a step that ran out opens its state no more", async () => {
  const counter = { opened: 0 };
  const stop = new StepStop();
  await stop.stop();
  const done = await inState(stepTwo(counter), async () => ({ complete: true }), stop);
  assert.equal(done.examined, false);
  assert.equal(counter.opened, 0, "the recipe was not played");
  assert.match(done.reasonNl!, /tijdslimiet/);
});

test("the arrow-key probe walks a menu that only exists in a state, also one where an arrow key leaves the page", async () => {
  const counter = { opened: 0 };
  const walked = new Set<string>();
  const { row, found } = await arrowFocusInState(stepTwo(counter), "P1", walked);
  assert.deepEqual([row.examined, row.walks], [true, 3]);
  assert.ok(found.every((entry) => entry.state === "proces-aanvraag-stap-2"));
  const menu = found.find((entry) => entry.contextChange?.includes("#delen"))!;
  assert.equal(menu.key, "ArrowDown");
  assert.match(menu.contextChange!, /#delen/);
  // The quick bar took the page elsewhere before anything else got focus: a row all the same.
  const away = found.find((entry) => entry.steps === 0)!;
  assert.match(away.fromTabStop, /#weg/);
  assert.match(away.contextChange!, /kinds\.html/);
  // An arrow key that chooses the other radio button makes it save itself: held back, and said.
  const choice = found.find((entry) => entry.contextChange?.includes("autosave-keuze"))!;
  assert.match(choice.contextChange!, /verstuurde een verzoek dat iets kan wijzigen: POST \/autosave-keuze \(tegengehouden\)/);
  // A menu walked once, on a page or in another state, is not walked again.
  const again = await probeArrowFocusInStates(modelWith([stepTwo(counter)]), () => "P1", walked);
  assert.deepEqual([again.rows[0]!.examined, again.rows[0]!.walks, again.found.length], [true, 0, 0]);
  const dossier = focusChanges({ pages: [], states: { arrowFocus: found, arrowFocusInStates: [row] } } as unknown as RunData, "3.2.1") as { arrowKeys: { contextChanges: { state?: string }[]; inStates: { withFindings: unknown[] } } };
  assert.ok(dossier.arrowKeys.contextChanges.every((entry) => entry.state === "proces-aanvraag-stap-2"));
  assert.equal(dossier.arrowKeys.inStates.withFindings.length, 1);
});

/** A run that may send to the fixture site, with the budget given; the windows are those a session opens, with the guard of the run. */
async function runThatMaySend(maxWrites: number): Promise<{ dir: string; permission: WritePermission; scope: Scope; surfaceAt: (path: string) => Promise<{ page: Page; surface: Surface }> }> {
  const dir = await mkdtemp(join(tmpdir(), "loep-forms-in-states-writes-"));
  await mkdir(join(dir, "states"), { recursive: true });
  const permission: WritePermission = { ...decideWrites(`${site.origin}/`, { allowWrites: true })!, maxWrites, spacingSeconds: 0 };
  await recordWrites(dir, permission);
  const scope = await scopeForRun(dir, { scopeUrl: `${site.origin}/` });
  setRunWrites(scope.writes ?? null);
  const env = { browser, runDir: dir, scope, limits: DEFAULT_DAEMON_LIMITS, politeness: new Politeness(0) };
  const surfaceAt = async (path: string): Promise<{ page: Page; surface: Surface }> => {
    const { surface } = await openSurface(env, { url: `${site.origin}${path}`, width: 1280, height: 800, scheme: "light" });
    return { page: surface.page, surface };
  };
  return { dir, permission, scope, surfaceAt };
}

const realSends = (forms: FormErrorState[]): number => forms.flatMap((form) => form.attempts).reduce((sum, attempt) => sum + (attempt.sent?.length ?? 0), 0);

test("with permission each real submission takes one from the budget, and a form the page sent is not sent again in the state", async () => {
  site.requests.length = 0;
  const { dir, permission, surfaceAt } = await runThatMaySend(100);
  try {
    const claims = new FormClaims();
    // The page of the sample that shows step 2 at once: its form is sent there, for real.
    const { page, surface } = await surfaceAt("/state-form.html?stap=2");
    const onPage = claims.probe();
    const heldBack = (): number => surface.guard.blocked.filter((entry) => entry.method !== "GET" && entry.method !== "HEAD").length;
    const pageForms = await probeForms(page, { label: "P1", url: page.url(), outDir: dir, openedVia: null, socketMessagesBlocked: heldBack, claim: onPage.claim });
    onPage.settle(pageForms);
    await surface.context.close();
    const sentOnPage = writesReceived().filter((line) => line === "POST /aanvraag").length;
    assert.ok(sentOnPage > 0, "the page sent the form for real");
    assert.equal(writeBudget(dir, permission).sent, realSends(pageForms), "every real submission took one from the budget, and only those");

    // The state shows the same form: it is claimed, so the state sends nothing, and the setting that saves by itself is held back.
    const found = await probeFormsInStates(modelWith([stepTwoWith({ opened: 0 }, () => surfaceAt("/state-form.html"))]), { outDir: dir, claims, seen: new Set(), labelOf: () => "P1" });
    assert.deepEqual(found.forms.map((form) => form.action), []);
    assert.equal(writesReceived().filter((line) => line === "POST /aanvraag").length, sentOnPage, "page and state did not both send");
    assert.deepEqual(writesReceived().filter((line) => line === "POST /autosave"), [], "a setting never sends in a state");
    assert.equal(writeBudget(dir, permission).sent, realSends(pageForms));
  } finally {
    setRunWrites(null);
  }
});

test("with the budget for sending used up, a submission in a state is held back and says so", async () => {
  site.requests.length = 0;
  const { dir, permission, scope, surfaceAt } = await runThatMaySend(1);
  try {
    // The one write of the budget goes elsewhere first.
    assert.equal(scope.writes!.claim("POST", `${site.origin}/vooraf`).ok, true);
    const found = await probeFormsInStates(modelWith([stepTwoWith({ opened: 0 }, () => surfaceAt("/state-form.html"))]), { outDir: dir, claims: new FormClaims(), seen: new Set(), labelOf: () => "P1" });
    assert.deepEqual(writesReceived().filter((line) => line === "POST /aanvraag"), [], "nothing reached the server past the budget");
    const form = found.forms.find((entry) => entry.action === "post /aanvraag")!;
    const wanted = form.attempts.filter((attempt) => attempt.input !== "leeg verstuurd");
    assert.ok(wanted.length > 0);
    // The guard answers a held-back navigation with "no content": the attempt still says it was held back, not sent.
    for (const attempt of wanted) {
      assert.equal(attempt.requestBlocked, true, attempt.input);
      assert.equal(attempt.outcome?.request, "tegengehouden", attempt.input);
      assert.deepEqual(attempt.sent ?? [], [], `the "no content" of the guard is no answer of the server: ${attempt.input}`);
    }
    assert.equal(writeBudget(dir, permission).sent, 1);
  } finally {
    setRunWrites(null);
  }
});

/** A page of the sample in a context of the sweep, with the guard of its lane, on a run that may send to the fixture site. */
async function sweepPage(path: string): Promise<{ page: Page; guard: WriteGuard }> {
  const guard: WriteGuard = { active: false, blocked: 0 };
  const context = await newContext(browser, {}, guard);
  await context.addInitScript({ path: INPAGE_PATH });
  const page = await context.newPage();
  await loadPage(page, `${site.origin}${path}`);
  return { page, guard };
}

test("on a page with the budget for sending used up, a submission is held back and says so, not sent (#860)", async () => {
  site.requests.length = 0;
  const { dir, permission, scope } = await runThatMaySend(1);
  try {
    assert.equal(scope.writes!.claim("POST", `${site.origin}/vooraf`).ok, true);
    const { page, guard } = await sweepPage("/state-form.html?stap=2");
    const forms = await probeForms(page, { label: "P1", url: page.url(), outDir: dir, openedVia: null, socketMessagesBlocked: () => refusedSoFar(guard) });
    await page.context().close();
    assert.deepEqual(writesReceived().filter((line) => line === "POST /aanvraag"), [], "nothing reached the server past the budget");
    assert.ok((guard.refusedNavigations ?? 0) > 0, "the guard counted the navigations it answered with no content");
    const form = forms.find((entry) => entry.action === "post /aanvraag")!;
    const wanted = form.attempts.filter((attempt) => attempt.input !== "leeg verstuurd");
    assert.ok(wanted.length > 0);
    for (const attempt of wanted) {
      assert.equal(attempt.requestBlocked, true, attempt.input);
      assert.equal(attempt.outcome?.request, "tegengehouden", attempt.input);
      assert.deepEqual(attempt.sent ?? [], [], `the "no content" of the guard is no answer of the server: ${attempt.input}`);
    }
    assert.equal(writeBudget(dir, permission).sent, 1, "counting a refusal sends nothing and takes nothing from the budget");
  } finally {
    setRunWrites(null);
  }
});

test("a 204 of the server itself stays an answer, also when the same click had another request refused", async () => {
  site.requests.length = 0;
  const { dir, permission } = await runThatMaySend(100);
  try {
    const { page, guard } = await sweepPage("/form-204.html");
    const forms = await probeForms(page, { label: "P1", url: page.url(), outDir: dir, openedVia: null, socketMessagesBlocked: () => refusedSoFar(guard) });
    await page.context().close();
    const received = writesReceived().filter((line) => line === "POST /opslaan-stil").length;
    assert.ok(received > 0, "the form reached the server");
    assert.equal(guard.refusedNavigations ?? 0, 0, "the guard refused no navigation");
    const form = forms.find((entry) => entry.action === "post /opslaan-stil")!;
    const real = form.attempts.filter((attempt) => (attempt.sent?.length ?? 0) > 0);
    // A submission the same as one before is answered from its recording, so more attempts can have an answer than reached the server.
    assert.ok(real.length >= received, "every submission the server took in has its answer in sent");
    for (const attempt of real) {
      assert.deepEqual(attempt.sent, [{ method: "POST", path: "/opslaan-stil", status: 204 }], attempt.input);
      // The counter of the other party was refused in the same attempt.
      assert.equal(attempt.requestBlocked, true, attempt.input);
    }
    assert.equal(writeBudget(dir, permission).sent, received);
  } finally {
    setRunWrites(null);
  }
});

test("on a page with budget left, a submission is sent and reads sent, with the answer of the server", async () => {
  site.requests.length = 0;
  const { dir, permission } = await runThatMaySend(100);
  try {
    const { page, guard } = await sweepPage("/state-form.html?stap=2");
    const forms = await probeForms(page, { label: "P1", url: page.url(), outDir: dir, openedVia: null, socketMessagesBlocked: () => refusedSoFar(guard) });
    await page.context().close();
    const received = writesReceived().filter((line) => line === "POST /aanvraag").length;
    assert.ok(received > 0, "the page sent the form for real");
    assert.equal(guard.refusedNavigations ?? 0, 0);
    const form = forms.find((entry) => entry.action === "post /aanvraag")!;
    const real = form.attempts.filter((attempt) => (attempt.sent?.length ?? 0) > 0);
    assert.equal(real.length, received);
    for (const attempt of real) {
      assert.equal(attempt.requestBlocked, false, attempt.input);
      assert.equal(attempt.outcome?.request, "verstuurd", attempt.input);
    }
    assert.equal(writeBudget(dir, permission).sent, realSends(forms));
  } finally {
    setRunWrites(null);
  }
});

test("with permission a form that only exists in a state is sent once, and an arrow key on a radio button that saves itself sends nothing", async () => {
  site.requests.length = 0;
  const { dir, permission, surfaceAt } = await runThatMaySend(100);
  try {
    const found = await probeFormsInStates(modelWith([stepTwoWith({ opened: 0 }, () => surfaceAt("/state-form.html"))]), { outDir: dir, claims: new FormClaims(), seen: new Set(), labelOf: () => "P1" });
    // The first submission that leaves takes the page to the answer of the server; the form is not there after that, and it is not tried again.
    assert.equal(writesReceived().filter((line) => line === "POST /aanvraag").length, 1);
    assert.equal(realSends(found.forms), 1);
    assert.deepEqual(writesReceived().filter((line) => line.startsWith("POST /autosave")), [], "the settings sent nothing");
    assert.equal(writeBudget(dir, permission).sent, 1);
    site.requests.length = 0;
    const arrowed = await arrowFocusInState(stepTwoWith({ opened: 0 }, () => surfaceAt("/state-form.html")), "P1", new Set());
    assert.ok(arrowed.found.some((entry) => entry.contextChange?.includes("autosave-keuze (tegengehouden)")));
    assert.deepEqual(writesReceived(), [], "the arrow keys sent nothing");
    assert.equal(writeBudget(dir, permission).sent, 1);
  } finally {
    setRunWrites(null);
  }
});

test("a form an older run tried without its address is taken by its fields, wherever it sends now", () => {
  const fields = [{ role: "textbox", name: "Naam", required: true, type: "text", invalidBeforeInput: false }];
  const older = { page: "P1", form: "#aanvraag", openedVia: null, fields, submitControl: null, attempts: [] } as FormErrorState;
  const claims = new FormClaims();
  claims.takeEarlier(older);
  const probe = claims.probe();
  assert.equal(probe.claim({ ...older, action: "post /aanvraag" }), false, "same fields, now with an address: taken");
  assert.equal(probe.claim({ ...older, action: "post /aanvraag", fields: [...fields, { ...fields[0]!, name: "Postcode" }] }), true, "other fields: another form");
  // A form of a newer run keeps its address in the key.
  const newer = new FormClaims();
  newer.takeEarlier({ ...older, action: "post /a" });
  assert.equal(newer.probe().claim({ ...older, action: "post /b" }), true);
});

test("only a look that changed without text or an invalid state counts, and a field with focus is left out", () => {
  const look = (border: string, outline = "none 0px rgb(0, 0, 0)"): FieldLook["look"] => ({ border, outline, boxShadow: "none", background: "rgb(255, 255, 255)", color: "rgb(0, 0, 0)", height: "30", labelColor: "rgb(0, 0, 0)" });
  const field = (border: string, text: string[] = [], focused = false, outline?: string): FieldLook => ({ look: look(border, outline), focused, text });
  const grey = "1px solid rgb(118, 118, 118)";
  const red = "2px solid rgb(212, 0, 0)";
  const pristine = [field(grey), field(grey, ["Postcode"]), field(grey), field(grey), field(grey)];
  const after = [
    field(red),
    // Turned red with a message in its group: the text says it.
    field(red, ["Postcode", "Vul een postcode in"]),
    // Turned red and has aria-invalid: listed among the invalid fields already.
    field(red),
    // Still had focus: whatever changed may be its focus indicator, also the border.
    field(red, [], true, "auto 2px rgb(0, 95, 204)"),
    field(grey),
  ];
  assert.deepEqual(lookOnlyChanges(pristine, after, [false, false, true, false, false]), [{ index: 0, changes: [`border: ${grey} -> ${red}`] }]);
  // The red of an attempt before that went away again: the field looks as it did at first.
  assert.deepEqual(lookOnlyChanges([field(grey)], [field(grey)], [false]), []);
  // A form built anew has other fields: nothing is paired.
  assert.deepEqual(lookOnlyChanges(pristine, after.slice(1), [false, false, false, false]), []);
});
