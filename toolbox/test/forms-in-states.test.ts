import assert from "node:assert/strict";
import { mkdtemp, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright";
import { INPAGE_PATH, launchBrowser, loadPage, newContext } from "../src/browser/session.ts";
import { arrowFocusInState, FormClaims, probeArrowFocusInStates, probeFormsInStates } from "../src/commands/states.ts";
import type { ModelSweep, StateOpener } from "../src/commands/modelsweep.ts";
import { lookOnlyChanges, probeForms, type FieldLook } from "../src/instruments/forms.ts";
import { focusChanges, formErrors, settings } from "../src/lib/extractors.ts";
import type { RunData, States } from "../src/lib/rundata.ts";
import { holds } from "../src/session/recipe.ts";
import type { Surface } from "../src/session/surface.ts";
import { startServer, type FixtureServer } from "./fixtures/session-site/server.ts";

/**
 * The form, settings and arrow-key probes in a state of the site model (#832): a later step of an
 * application with a form that only exists there, and a field that only turns red when it is left empty.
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
  await browser.close();
  await site.close();
});

/** A page in a context without permission to send: the guard holds back every request that can change something. */
async function open(path: string): Promise<Page> {
  const context = await newContext(browser, { writes: null }, { active: true, blocked: 0 });
  await context.addInitScript({ path: INPAGE_PATH });
  const page = await context.newPage();
  await loadPage(page, `${site.origin}${path}`);
  return page;
}

/** Step 2 of the application, opened by its recipe: the button that shows it. */
function stepTwo(counter: { opened: number }): StateOpener & { open: NonNullable<StateOpener["open"]> } {
  const post = { kind: "visible" as const, selector: "#stap2" };
  return {
    base: { id: "proces-aanvraag-stap-2", kind: "process", modelId: "aanvraag", pageTypes: ["start"], recipe: "proces-aanvraag-stap-2", openWith: "--state proces-aanvraag-stap-2" },
    primary: true,
    ownScheme: false,
    startUrl: `${site.origin}/state-form.html`,
    key: "k",
    open: async () => {
      counter.opened++;
      const page = await open("/state-form.html");
      await page.click("#verder");
      return { surface: { page, context: page.context() } as unknown as Surface, reached: (await holds(page, post)).holds, reasonNl: null, post };
    },
  };
}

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
  assert.deepEqual(found.forms.map((form) => form.action), ["post /aanvraag"], "only the form of step 2; the search form was claimed on the page");
  const [form] = found.forms;
  assert.equal(form!.state, "proces-aanvraag-stap-2");
  assert.equal(form!.openedVia, "toestand proces-aanvraag-stap-2");
  assert.equal(form!.page, "P1");
  assert.ok(form!.attempts.every((attempt) => attempt.sent === undefined), "no attempt was really sent");
  assert.ok(form!.attempts.some((attempt) => attempt.requestBlocked), "a submission that wanted to leave was held back by the guard");
  assert.ok(!form!.attempts.some((attempt) => attempt.input === "geldige testwaarden"), "without permission there is no attempt with valid values");

  // The name field only turned red when it was left empty: no aria-invalid, no text.
  const empty = form!.attempts.find((attempt) => attempt.input === "leeg verstuurd")!;
  assert.deepEqual(empty.invalidFields, []);
  assert.deepEqual(empty.styleChangedOnly?.map((field) => field.name), ["Naam"]);
  assert.match(empty.styleChangedOnly![0]!.changes.join(" "), /border: 1px solid rgb\(118, 118, 118\) -> 2px solid rgb\(212, 0, 0\)/);
  assert.equal(empty.outcome?.nothing, false, "a field that turned red is something a visitor notices");

  // The select list in step 2 is new there and changed once; the row says where.
  assert.equal(found.settings.length, 1);
  assert.equal(found.settings[0]!.state, "proces-aanvraag-stap-2");
  assert.equal(found.settings[0]!.openedVia, "toestand proces-aanvraag-stap-2");
  assert.deepEqual(found.rows.map((row) => [row.state, row.examined, row.forms, row.settings]), [["proces-aanvraag-stap-2", true, 1, 1], ["niet-te-openen", false, 0, 0]]);
  assert.match(found.rows[1]!.reasonNl!, /de knop ontbrak/);

  // A second run over the same states tries nothing again: the form is claimed and the setting was changed.
  const again = await probeFormsInStates(modelWith([stepTwo(counter)]), { outDir: out, claims, seen, labelOf: () => "P1" });
  assert.deepEqual([again.forms.length, again.settings.length], [0, 0]);
  assert.deepEqual(writesReceived(), []);

  // The dossier carries the state rows that say something and the field that only changed look.
  const states = { dialogs: [], formErrors: [...pageForms, ...found.forms], singleKeys: { pagesExamined: 1, keysPressed: [], reactions: [] }, hover: [], examined: { triggers: 0, forms: 2, hoverTargets: 0 }, settings: found.settings, formsInStates: found.rows } satisfies States;
  const run = { pages: [], states } as unknown as RunData;
  const dossier = formErrors(run, "3.3.1") as { fieldsOnlyChangedLook: { state?: string; fields: { name: string | null }[] }[]; inStates: { notReached: unknown[]; withFindings: { state: string }[] } };
  assert.deepEqual(dossier.fieldsOnlyChangedLook.map((entry) => [entry.state, entry.fields.map((field) => field.name)]), [["proces-aanvraag-stap-2", ["Naam"]]]);
  assert.deepEqual(dossier.inStates.withFindings.map((row) => row.state), ["proces-aanvraag-stap-2"]);
  assert.equal(dossier.inStates.notReached.length, 1);
  assert.equal(((settings(run, "3.2.2") as { inStates: { withFindings: unknown[] } }).inStates.withFindings).length, 1);
});

test("the arrow-key probe walks a menu that only exists in a state and sees focus alone change the address", async () => {
  const counter = { opened: 0 };
  const walked = new Set<string>();
  const { row, found } = await arrowFocusInState(stepTwo(counter), "P1", walked);
  assert.deepEqual([row.examined, row.walks], [true, 1]);
  assert.equal(found.length, 1);
  assert.equal(found[0]!.state, "proces-aanvraag-stap-2");
  assert.equal(found[0]!.key, "ArrowDown");
  assert.match(found[0]!.contextChange!, /#delen/);
  // A menu walked once, on a page or in another state, is not walked again.
  const again = await probeArrowFocusInStates(modelWith([stepTwo(counter)]), () => "P1", walked);
  assert.deepEqual([again.rows[0]!.examined, again.rows[0]!.walks, again.found.length], [true, 0, 0]);
  const dossier = focusChanges({ pages: [], states: { arrowFocus: found, arrowFocusInStates: [row] } } as unknown as RunData, "3.2.1") as { arrowKeys: { contextChanges: { state?: string }[]; inStates: { withFindings: unknown[] } } };
  assert.equal(dossier.arrowKeys.contextChanges[0]!.state, "proces-aanvraag-stap-2");
  assert.equal(dossier.arrowKeys.inStates.withFindings.length, 1);
});

test("only a look that changed without text or an invalid state counts, and focus alone is no change", () => {
  const look = (border: string, outline = "none 0px rgb(0, 0, 0)"): FieldLook["look"] => ({ border, outline, boxShadow: "none", background: "rgb(255, 255, 255)", color: "rgb(0, 0, 0)", size: "200x30", labelColor: "rgb(0, 0, 0)" });
  const field = (border: string, text: string[] = [], focused = false, outline?: string): FieldLook => ({ look: look(border, outline), focused, text });
  const grey = "1px solid rgb(118, 118, 118)";
  const red = "2px solid rgb(212, 0, 0)";
  const before = [field(grey), field(grey, ["Postcode"]), field(grey), field(grey), field(grey)];
  const after = [
    field(red),
    // Turned red with a message in its group: the text says it.
    field(red, ["Postcode", "Vul een postcode in"]),
    // Turned red and has aria-invalid: listed among the invalid fields already.
    field(red),
    // Only got focus: its outline is the focus indicator.
    field(grey, [], true, "auto 2px rgb(0, 95, 204)"),
    field(grey),
  ];
  assert.deepEqual(lookOnlyChanges(before, after, [false, false, true, false, false]), [{ index: 0, changes: [`border: ${grey} -> ${red}`] }]);
  // A field that loses the red of the attempt before goes back to how it looked at first: no change.
  assert.deepEqual(lookOnlyChanges([field(red)], [field(grey)], [false], [field(grey)]), []);
  assert.equal(lookOnlyChanges([field(red)], [field(grey)], [false]).length, 1, "without the first look it is a change");
  // A form built anew has other fields: nothing is paired.
  assert.deepEqual(lookOnlyChanges(before, after.slice(1), [false, false, false, false]), []);
});
