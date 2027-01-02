import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright";
import type { SecondActionSite } from "../fixtures/tweede-handeling/key.ts";
import { startSecondActionSites, type SecondActionServer } from "../fixtures/tweede-handeling/serve.ts";
import { call } from "../src/browser/call.ts";
import { INPAGE_PATH, launchBrowser, loadPage, newContext } from "../src/browser/session.ts";
import { ButtonsPressed, MAX_SAME_ANSWER } from "../src/commands/states.ts";
import type { Described } from "../src/instruments/activate.ts";
import { chosenOption, hasOpenChoices, type ChosenOption } from "../src/instruments/chosen-option.ts";
import { probeTrigger } from "../src/instruments/dialog.ts";
import { isNotMeasured } from "../src/lib/not-measured.ts";
import type { DialogState } from "../src/lib/rundata.ts";
import { muchReadNl } from "../src/lib/statusmessages.ts";
import { tempDir } from "./temp-dir.ts";

// What only shows after a second action: the arrow key in an open list (1.4.3), the other answer to a question (1.4.3), and a
// button that fills a live region (4.1.3). Each case on a site where it is wrong and on one where it is right.

let sites: SecondActionServer;
let browser: Browser;
let scratch: string;

before(async () => {
  scratch = tempDir("loep-second-action-");
  sites = await startSecondActionSites({ vlasdonk: 0, roggendonk: 0 });
  browser = await launchBrowser();
});

after(async () => {
  await browser?.close();
  await sites?.close();
  rmSync(scratch, { recursive: true, force: true });
});

async function onPage<T>(url: string, work: (page: Page) => Promise<T>, scheme: "light" | "dark" = "light"): Promise<T> {
  const context = await newContext(browser, { colorScheme: scheme });
  try {
    await context.addInitScript({ path: INPAGE_PATH });
    const page = await context.newPage();
    await loadPage(page, url);
    return await work(page);
  } finally {
    await context.close();
  }
}

/** A page of its own, for a shape of list or question the two sites do not have. */
async function onHtml<T>(body: string, work: (page: Page) => Promise<T>): Promise<T> {
  const server = createServer((_request, response) => void response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(`<!doctype html><html lang="nl"><head><title>Proef</title></head><body><main><h1>Proef</h1>${body}</main></body></html>`));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  try {
    return await onPage(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`, work);
  } finally {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
}

const failed = (row: ChosenOption | null): boolean => (row?.texts ?? []).some((text) => text.outcome === "failed");

async function street(site: SecondActionSite, scheme: "light" | "dark"): Promise<ChosenOption | null> {
  return onPage(`${sites.origins[site]}/`, async (page) => {
    assert.equal(await hasOpenChoices(page), false, "no list is open when the page loads");
    await page.locator("#straat").click();
    await page.keyboard.type("li");
    return chosenOption(page, scheme);
  }, scheme);
}

async function desk(site: SecondActionSite, scheme: "light" | "dark"): Promise<ChosenOption | null> {
  return onPage(`${sites.origins[site]}/`, async (page) => {
    await page.locator("#balie").click();
    return chosenOption(page, scheme);
  }, scheme);
}

test("the suggestion the arrow key points to is measured, in both schemes", { timeout: 120_000 }, async () => {
  for (const scheme of ["light", "dark"] as const) {
    const bad = await street("roggendonk", scheme);
    assert.equal(bad?.reasonNl, undefined);
    assert.deepEqual([bad?.chosen?.text, bad?.chosen?.position, bad?.shownBy, bad?.choices, bad?.field], ["Lindelaan", 1, "aria-activedescendant", 3, "Uw straat"]);
    assert.equal(failed(bad), true, JSON.stringify(bad));
    const good = await street("vlasdonk", scheme);
    assert.deepEqual([good?.chosen?.text, good?.texts.map((text) => text.outcome)], ["Lindelaan", ["passed"]]);
  }
});

test("a list that takes focus itself is measured too, and a defect in the dark scheme alone is found there", { timeout: 120_000 }, async () => {
  assert.deepEqual([failed(await desk("roggendonk", "light")), failed(await desk("roggendonk", "dark"))], [false, true]);
  assert.deepEqual([failed(await desk("vlasdonk", "light")), failed(await desk("vlasdonk", "dark"))], [false, false]);
});

test("a list without roles that hangs under its field is found, by the look of the choice", { timeout: 60_000 }, async () => {
  const list = `<style>.lijst{position:absolute;background:#fff;border:1px solid}.lijst div div.aan{background:#ccc;color:#fff}</style><div style="position:relative"><label>Zoek <input id="v"></label><div class="lijst" hidden><div><div>Paspoort</div><div>Parkeren</div><div>Pasfoto</div></div></div></div>
<script>const v=document.getElementById('v'),l=document.querySelector('.lijst');let n=-1;v.addEventListener('input',()=>{l.hidden=false});v.addEventListener('keydown',e=>{if(e.key!=='ArrowDown')return;n++;[...l.firstChild.children].forEach((o,i)=>o.className=i===n?'aan':'')})</script>`;
  const row = await onHtml(list, async (page) => {
    await page.locator("#v").click();
    await page.keyboard.type("pa");
    return chosenOption(page, "light");
  });
  assert.deepEqual([row?.chosen?.text, row?.shownBy, failed(row)], ["Paspoort", "uiterlijk", true]);
});

test("a list where the arrow key does nothing says so, and a page without a list gives nothing", { timeout: 60_000 }, async () => {
  const stuck = await onHtml(`<ul role="listbox" aria-label="Kleur" tabindex="0"><li role="option">Rood</li><li role="option">Blauw</li></ul>`, (page) => chosenOption(page, "light"));
  assert.equal(stuck?.chosen, null);
  assert.match(stuck?.reasonNl ?? "", /niet te zien welke keuze/);
  assert.equal(await onHtml(`<p>Tekst</p><ul><li>Een</li><li>Twee</li></ul><label>Naam <input autofocus></label>`, (page) => chosenOption(page, "light")), null);
});

type Trigger = Described & { question?: string; inForm?: true };
const triggersOf = (page: Page): Promise<Trigger[]> => call<Trigger[]>(page, "triggers");

test("the answers to a question are told apart by their question, also in a form without a field", { timeout: 60_000 }, async () => {
  const found = await onPage(`${sites.origins.vlasdonk}/`, triggersOf);
  const answers = found.filter((trigger) => trigger.question !== undefined).map((trigger) => [trigger.text, trigger.question, trigger.inForm === true]);
  assert.deepEqual(answers, [
    ["Nee", "Wilt u een bericht krijgen op de dag ervoor?", false],
    ["Ja", "Wilt u een bericht krijgen op de dag ervoor?", false],
    ["Ja", "Hebt u gevonden wat u zocht?", true],
    ["Nee", "Hebt u gevonden wat u zocht?", true],
  ]);
  // The button that opens the list of desks is no answer, and the two other forms keep their own button to themselves.
  assert.deepEqual(found.filter((trigger) => trigger.question === undefined).map((trigger) => trigger.text), ["Kies een balie"]);
  const pressed = new ButtonsPressed();
  assert.deepEqual(found.map((trigger) => pressed.take(trigger)?.extra), [false, false, false, true, true]);
  assert.deepEqual(found.map((trigger) => pressed.take(trigger)), found.map(() => null), "each is pressed once");
  assert.equal(pressed.count, 5);
});

test("a question with the name of its page in it is not pressed on every page", () => {
  const pressed = new ButtonsPressed();
  const taken = Array.from({ length: 10 }, (_, index) => pressed.take({ ref: 0, tag: "button", text: "Ja", path: [], region: "main", box: { x: 0, y: 0, width: 0, height: 0 }, question: `Hielp pagina ${index} u?` }));
  assert.equal(taken.filter(Boolean).length, MAX_SAME_ANSWER);
});

test("buttons that answer no question stay what they were", { timeout: 60_000 }, async () => {
  const found = await onHtml(
    `<form><label>Zoek <input name="q"></label><button>Zoeken</button><button type="button">Wissen</button></form>
<form><button>Uitloggen</button></form>
<h2>Waar kan ik parkeren?</h2><button aria-expanded="false">Waar kan ik parkeren?</button><button aria-expanded="false">Wat kost het?</button>
<form><p>Hebt u een partner?</p><button type="button">Ja</button><button type="button">Nee</button><label>Naam <input></label><button>Verder</button></form>`,
    triggersOf,
  );
  assert.deepEqual(found.map((trigger) => [trigger.text, trigger.question ?? null]), [
    ["Waar kan ik parkeren?", null],
    ["Wat kost het?", null],
    ["Ja", "Hebt u een partner?"],
    ["Nee", "Hebt u een partner?"],
  ]);
});

async function press(site: SecondActionSite, path: string, text: string, question?: string, holdAll = false): Promise<DialogState> {
  return onPage(`${sites.origins[site]}${path}`, async (page) => {
    const trigger = (await triggersOf(page)).find((entry) => entry.text === text && entry.question === question)!;
    assert.ok(trigger, text);
    return (await probeTrigger(page, trigger, { label: "P01", url: page.url(), outDir: scratch, viewport: "1280x800", socketMessagesBlocked: () => 0, seenSettings: new Set(), ...(holdAll ? { holdAll } : {}) })).dialog;
  });
}

test("what an answer shows is measured, and nothing is sent", { timeout: 180_000 }, async () => {
  const FOUND = "Hebt u gevonden wat u zocht?";
  const REMINDER = "Wilt u een bericht krijgen op de dag ervoor?";
  for (const site of ["roggendonk", "vlasdonk"] as const) {
    const bad = site === "roggendonk";
    for (const [text, question, field, low] of [["Nee", FOUND, "Wat miste u?", "Schrijf hier geen persoonlijke gegevens op."], ["Ja", REMINDER, "E-mailadres", "Wij sturen u alleen een bericht over het afval in uw straat."]] as const) {
      const row = await press(site, "/", text, question, true);
      assert.equal(row.question, question);
      const shown = row.shown;
      assert.ok(shown && !isNotMeasured(shown), JSON.stringify(row));
      assert.deepEqual(shown.fields, [field]);
      assert.ok(!("error" in shown.contrast));
      assert.ok(shown.contrast.measured >= 3, "the label, the explanation and the button of the form");
      assert.deepEqual(shown.contrast.rows.map((entry) => [entry.text, entry.outcome]), bad ? [[low, "failed"]] : []);
    }
    // The other answer sends the form at once: held back, and the page stays.
    const sends = await press(site, "/", "Ja", FOUND, true);
    assert.deepEqual([sends.kind, sends.wentTo, sends.opened], ["navigatie", `GET ${sites.origins[site]}/reactie`, false]);
  }
  assert.deepEqual(sites.received, { vlasdonk: [], roggendonk: [] });
});

test("a live region that reads a whole list says so; one that reads a count does not", { timeout: 120_000 }, async () => {
  const much = async (site: SecondActionSite, button: string) => {
    const { appeared } = await press(site, "/agenda", button);
    assert.ok(appeared && !isNotMeasured(appeared));
    return appeared;
  };
  const list = (await much("roggendonk", "Alles tonen")).muchRead;
  assert.equal(list?.length, 1);
  assert.equal(list![0]!.read.whole, true);
  assert.ok(list![0]!.read.characters > 300);
  assert.match(list![0]!.whyNl, /tekens tekst/);
  const count = await much("vlasdonk", "Alles tonen");
  assert.equal(count.muchRead, undefined);
  assert.ok(count.texts.some((text) => text.announced === true && text.text === "4 activiteiten gevonden"));
  // The real defect: the count stands outside the region, and is a message that nobody hears.
  const outside = await much("roggendonk", "Toon verenigingen");
  assert.ok(outside.texts.some((text) => text.announced === false && text.text === "3 verenigingen gevonden"));
  assert.ok(!(await much("vlasdonk", "Toon verenigingen")).texts.some((text) => text.announced === false && text.text === "3 verenigingen gevonden"));
});

test("what counts as much", () => {
  const read = { whole: true, characters: 40, fields: 0, options: 0, buttons: 0, links: 0, headings: 0 };
  const why = (role: string | null, change: Partial<typeof read>, ariaLive: string | null = null): string | null => muchReadNl({ role, ariaLive, read: { ...read, ...change } });
  assert.equal(why("status", {}), null);
  assert.equal(why("status", { buttons: 2 }), null, "a message with undo and close");
  assert.equal(why("alert", { characters: 260, links: 5, headings: 1 }), null, "a summary of errors with a link per field");
  assert.equal(why("log", { characters: 900, buttons: 4 }), null, "a log reads each entry");
  assert.equal(why(null, { characters: 900 }, "off"), null);
  assert.match(why("status", { characters: 301 }) ?? "", /301 tekens/);
  assert.match(why(null, { fields: 1 }, "polite") ?? "", /1 invoerveld/);
  assert.match(why("status", { buttons: 3 }) ?? "", /3 knoppen/);
  assert.match(why("status", { options: 5 }) ?? "", /5 keuzes/);
});

test("a button that says it opens a part is no answer to the question beside it, unless its words are one", async () => {
  await onHtml(`<div><p>Hulp nodig?</p><button type="button" aria-expanded="false">Chat met ons</button> <button type="button">Bel ons</button></div><div><p>Was dit nuttig?</p><button type="button" aria-expanded="false">Ja</button> <button type="button" aria-expanded="false">Nee</button></div>`, async (page) => {
    const found = await call<(Described & { question?: string })[]>(page, "triggers");
    assert.deepEqual(found.map((trigger) => [trigger.text, trigger.question]), [["Chat met ons", undefined], ["Bel ons", "Hulp nodig?"], ["Ja", "Was dit nuttig?"], ["Nee", "Was dit nuttig?"]]);
  });
});
