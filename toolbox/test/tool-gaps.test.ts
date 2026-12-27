import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { after, before, test } from "node:test";
import { INPAGE_PATH, launchBrowser } from "../src/browser/session.ts";
import { browserListeners } from "../src/instruments/keys.ts";
import { autocompleteLineNl, fittingAutocomplete, type AutocompleteField } from "../src/lib/autocomplete.ts";
import { Daemon, type Response } from "../src/session/daemon.ts";
import { installReplay } from "../src/session/recipe.ts";
import { startServer, type FixtureServer } from "./fixtures/session-site/server.ts";
import { tempDir } from "./temp-dir.ts";

// Gaps that blind judges ran into: an answer that read as "nothing wrong" while the tool had not looked, or had
// left the page in another state than a user would.

let site: FixtureServer;
let run: string;
let daemon: Daemon;

before(async () => {
  site = await startServer();
  run = tempDir("loep-tool-gaps-");
  daemon = await Daemon.create(run, { hosts: [new URL(site.origin).host], baseUrl: `${site.origin}/`, strict: false }, { navigationDelayMs: 0, secondBrowsers: false });
  assert.equal((await daemon.handle({ op: "start", session: "main" })).ok, true);
});

after(async () => {
  await daemon.close();
  await site.close();
  rmSync(run, { recursive: true, force: true });
});

type Print = Record<string, unknown> & { id: string };

async function loep(command: string, args: (string | number)[] = [], options: Record<string, string | boolean> = {}): Promise<Print> {
  const response: Response = await daemon.handle({ op: "command", session: "main", command, args: args.map(String), options });
  assert.equal(response.ok, true, `${command} ${args.join(" ")}: ${JSON.stringify(response.print)}`);
  return response.print as Print;
}

const open = (): Promise<Print> => loep("open", ["/tool-gaps.html"]);
const found = async (query: string): Promise<string[]> => ((await loep("find", [query])).found as string[]).map((line) => line.replace(/^\d+ /, ""));

/** The id of what has focus after one Tab; null when focus left the page. */
async function afterTab(command: "tab" | "key" = "tab", options: Record<string, boolean> = {}): Promise<string | null> {
  await loep(command, command === "key" ? ["Tab"] : [], options);
  const ref = ((await loep("find", ["css::focus"])).found as string[])[0]?.split(" ")[0];
  return ref ? (/ id="([^"]+)"/.exec((await loep("html", [ref])).html as string)?.[1] ?? "") : null;
}

test("find role: knows the roles HTML gives a table, a list to choose from and a landmark", async () => {
  await open();
  assert.deepEqual(await found("role:columnheader"), ["columnheader: Restafval", "columnheader: Papier"]);
  assert.deepEqual(await found("role:rowheader"), ["rowheader: Noord"]);
  assert.equal((await found("role:cell")).length, 3, "the cells of a table for layout are none");
  assert.equal((await found("role:row")).length, 3);
  assert.deepEqual(await found("role:caption"), ["caption: Ophaaldagen"]);
  assert.equal((await found("role:listbox")).length, 1);
  assert.equal((await found("role:combobox")).length, 1);
  assert.deepEqual(await found("role:region"), ["region: Met naam"]);
  assert.deepEqual(await found("role:banner"), [], "the header of an article is no banner");
  assert.equal((await found("role:STATUS")).length, 1);
});

test("find says when a role does not exist, and still finds it in the code", async () => {
  await open();
  assert.deepEqual(await found("role:logo"), ["logo: Bestaat niet"]);
  const none = await loep("find", ["role:kolomkop"]);
  assert.equal(none.total, 0);
  assert.match(none.note as string, /^"kolomkop" is geen rol uit ARIA/);
  assert.equal((await loep("find", ["role:slider"])).note, undefined);
});

test("find finds the words a visitor sees: on a submit button, across a soft hyphen, in the label of a group", async () => {
  await open();
  assert.equal((await found("Aanvraag nakijken")).length, 1);
  assert.equal((await found("paspoortaanvraag")).length, 1);
  assert.equal((await found("Buitengebied")).length, 1);
  assert.equal((await found("Laatste   knop")).length, 1);
  assert.equal((await found("tag:TABLE")).length, 2);
});

test("select and upload give the field focus, as a user does, and Tab goes on from there", async () => {
  await open();
  const chosen = await loep("select", ["css:#wijk", "Zuid"]);
  assert.match(chosen.focus as string, /combobox/);
  assert.deepEqual(chosen.appeared, ["Kies de wijk waar u woont"], "what the page does on focus is part of choosing");
  assert.equal(await afterTab(), "bestand");
  await open();
  await loep("upload", ["css:#bestand"]);
  assert.equal(await afterTab(), "verstuur");
});

test("a measurement leaves the start of the Tab key where it was", async () => {
  for (const measure of [() => loep("rules"), () => loep("contrast", ["css:#los"]), () => loep("target", ["css:#verstuur"]), () => loep("forced")]) {
    await open();
    await measure();
    assert.equal(await afterTab(), "naam", "at the top of a page that was just opened");
  }
  await open();
  await loep("rules");
  assert.equal(await afterTab("key"), "naam");
  // After a click on something that takes no focus, Tab goes on from there.
  await open();
  await loep("click", ["css:#los"]);
  await loep("rules");
  assert.equal(await afterTab(), "laatste");
  // What had focus keeps it.
  await open();
  await loep("focus", ["css:#mail"]);
  await loep("rules");
  assert.equal(await afterTab(), "tel");
});

test("what loep listens for to know where Tab starts is not counted as a listener of the page", async () => {
  const browser = await launchBrowser();
  try {
    const context = await browser.newContext();
    await context.addInitScript({ path: INPAGE_PATH });
    await installReplay(context);
    const page = await context.newPage();
    await page.goto(`${site.origin}/tool-gaps.html`);
    const counts = await browserListeners(page);
    assert.equal(counts.mousedown, undefined);
    assert.equal(counts.focusin, undefined);
  } finally {
    await browser.close();
  }
});

test("a measurement on a page with a positive tabindex leaves the first Tab at that element", async () => {
  await loep("open", ["/tabindex-order.html"]);
  const fresh = await afterTab();
  await loep("open", ["/tabindex-order.html"]);
  await loep("rules");
  assert.equal(await afterTab(), fresh);
  assert.equal((await loep("find", ["css:body[tabindex]"])).total, 0);
});

test("rules lays the value of autocomplete next to the label, as the engines pass any value that exists", async () => {
  await open();
  const all = await loep("rules", [], { criterion: "1.3.5" });
  const lines = all.autocomplete as string[];
  assert.deepEqual(lines.filter((line) => line.includes("lijkt niet te passen")).map((line) => line.split(":")[0]), ["#naam", "#mail", "#tel"]);
  assert.ok(lines.includes('#achternaam: section-a family-name bij "Achternaam"'));
  assert.ok(lines.includes('#onderwerp: geen autocomplete bij "Onderwerp"'));
  assert.match(all.note as string, /^geslaagd zegt dat de regels van de engines geen fout vonden/);
  const one = await loep("rules", ["css:#tel"], { criterion: "1.3.5" });
  assert.deepEqual(one.autocomplete, ['#tel: tel-extension bij "Telefoonnummer"; lijkt niet te passen; het label vraagt zo te zien om tel of tel-national']);
});

test("engines without a rule for what was asked do not agree with each other", async () => {
  await open();
  const silent = await loep("rules", ["css:#onderwerp"], { criterion: "1.3.5" });
  assert.equal(silent.methods, "0 met een uitspraak");
  assert.match(silent.note as string, /geen goedkeuring en geen afkeuring/);
});

test("reflow names text over text and text under its neighbour, and says what was there in the wide window too", async () => {
  await open();
  const narrow = await loep("reflow");
  const lines = narrow.firstOverlapping as string[];
  assert.equal(narrow.overlapping, 3, lines.join("\n"));
  assert.ok(lines.some((line) => /^h3 "Identiteitskaart" en h3 "Parkeren" staan over elkaar, \d+ bij \d+ pixels$/.test(line)), lines.join("\n"));
  assert.ok(lines.some((line) => /^h3 "Bewonersvergunning" loopt \d+ pixels uit zijn vak en ligt daar onder div "Markt"$/.test(line)), lines.join("\n"));
  assert.ok(lines.some((line) => /^span "Altijd over elkaar" en span "Steeds op dezelfde plek" .*\(in het gewone venster ook\)$/.test(line)), lines.join("\n"));
  // Slides on top of each other, lines close together and text for a screen reader are not named. In half the window one card is still too narrow.
  assert.equal((await loep("zoom")).overlapping, 2);
});

test("spacing names text that runs into its neighbour because of the wider spacing", async () => {
  await loep("open", ["/tool-gaps.html"], { width: "540" });
  const lines = (await loep("spacing")).firstOverlapping as string[];
  assert.ok(lines.some((line) => /Identiteitskaart.*Parkeren/.test(line) && !line.includes("ook)")), lines.join("\n"));
});

test("the words of a label say which values of autocomplete fit, and nothing when they do not say it", () => {
  for (const [label, value] of [["Uw naam *", "name"], ["Naam organisatie", "organization"], ["Straat en huisnummer", "street-address"], ["Mobiel nummer", "tel"], ["Land", "country-name"], ["Nieuw wachtwoord", "new-password"], ["E-mail", "username"]]) assert.ok(fittingAutocomplete(label!)?.includes(value!), label);
  for (const label of ["Naam van het project", "Onderwerp", "Plaats een reactie", "Toestelnummer", "Landcode telefoon", ""]) assert.equal(fittingAutocomplete(label), null, label);
  const field: AutocompleteField = { where: "#a", type: "text", autocomplete: "shipping street-address", label: "Adres", visible: false };
  assert.equal(autocompleteLineNl(field), '#a [verborgen]: shipping street-address bij "Adres"');
  assert.match(autocompleteLineNl({ ...field, autocomplete: "off" }), /^#a \[verborgen\]: off bij "Adres"; het label vraagt/);
});
