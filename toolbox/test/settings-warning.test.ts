import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Browser } from "playwright";
import { INPAGE_PATH, launchBrowser } from "../src/browser/session.ts";
import { changeWarning, NO_WARNING_NL, NOT_READ_NL, probeSettings } from "../src/instruments/settings.ts";

/**
 * 3.2.2 (#862): a sentence that explains what a choice is for is no warning of a change of
 * context. A row whose context changed says whether the text near the control names the change.
 */

let browser: Browser;

before(async () => {
  browser = await launchBrowser();
});

after(async () => {
  await browser.close();
});

test("a sentence about the purpose names no change; a sentence about reloading or going elsewhere does", () => {
  assert.equal(changeWarning("Uw wijk. Kies uw wijk om uw ophaaldag te zien."), NO_WARNING_NL);
  assert.equal(changeWarning(null), NOT_READ_NL);
  const found = (text: string, quoted: RegExp): void => {
    const result = changeWarning(text);
    assert.match(result, /^tekst bij het element noemt mogelijk de verandering: ".*" \(kandidaat, geen oordeel\)$/, text);
    assert.match(result, quoted, text);
  };
  found("Uw wijk. Kies uw wijk. De pagina wordt meteen bijgewerkt.", /"De pagina wordt meteen bijgewerkt\."/);
  found("Taal. U gaat direct naar de Engelse site.", /gaat direct naar/);
  found("Deze keuze opent in een nieuw venster.", /opent in een nieuw venster/);
  found("Uw keuze wordt direct toegepast.", /direct toegepast/);
  found("U wordt doorgestuurd naar de pagina van uw wijk.", /doorgestuurd/);
  found("Het overzicht wordt ververst zodra u kiest.", /ververst/);
  found("De lijst springt naar de gekozen wijk.", /springt naar/);
  found("The page reloads when you choose.", /reloads/);
  found("Choosing a language takes you to that version of the site.", /takes you to/);
  found("Opens in a new tab.", /Opens in a new tab/);
  // A long sentence is cut around the phrase, which stays in the quote.
  found(`${"Een heel lange inleiding over afval en de wijken van de gemeente ".repeat(3)}en de pagina wordt opnieuw geladen als u kiest.`, /\.\.\..*pagina wordt opnieuw geladen/);
});

test("a word that also means something else is no warning", () => {
  for (const text of [
    "Laatst bijgewerkt op 3 maart 2026.",
    "Deze pagina is bijgewerkt op 12-03-2026.",
    "Probeer het opnieuw.",
    "Het loket opent om 9.00 uur.",
    "Kies uw wijk om direct naar uw ophaaldag te gaan.",
    "Ga naar de homepage.",
    "Openingstijden van het stadhuis",
    "Last updated in March.",
  ]) assert.equal(changeWarning(text), NO_WARNING_NL, text);
});

// As on the test site: the sentence stands in a paragraph before the wrapper of the list, and the list reloads the page on a choice.
const page = (warning: string): string => `<!doctype html><html lang="nl"><body><header><a href="#inhoud">Ga naar de inhoud</a></header><main id="inhoud">
<h1>Afval</h1>
<p>Wij halen restafval aan huis op. ${warning}</p>
<div class="wijkkeuze"><div>
  <label for="wijk">Uw wijk</label>
  <select id="wijk" name="wijk" onchange="location.href='/?wijk=' + this.value">
    <option value="">Kies</option><option value="centrum">Centrum</option>
  </select>
</div></div>
<p>Een tekst verder op de pagina, die er niets mee te maken heeft. De pagina wordt elke week bijgewerkt.</p>
</main></body></html>`;

async function probe(html: string): Promise<NonNullable<Awaited<ReturnType<typeof probeSettings>>>> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  try {
    await context.addInitScript({ path: INPAGE_PATH });
    const tab = await context.newPage();
    await tab.route(/^http:\/\/loep\.test\//, (route) => route.fulfill({ contentType: "text/html", body: html }));
    await tab.goto("http://loep.test/");
    return await probeSettings(tab, { label: "P1", openedVia: null, seen: new Set() });
  } finally {
    await context.close();
  }
}

test("a select list that reloads the page with only its purpose next to it is marked as having no warning", async () => {
  const rows = await probe(page("Kies uw wijk om uw ophaaldag te zien."));
  assert.equal(rows.length, 1);
  assert.match(rows[0]!.contextChange!, /wijk=centrum/);
  assert.equal(rows[0]!.warningNl, NO_WARNING_NL, "text elsewhere on the page does not count as near the control");
});

test("a select list with the change named before it carries that sentence for the judge", async () => {
  const rows = await probe(page("Kies uw wijk. De pagina wordt meteen bijgewerkt."));
  assert.match(rows[0]!.contextChange!, /wijk=centrum/);
  assert.match(rows[0]!.warningNl!, /De pagina wordt meteen bijgewerkt/);
});

test("a hint directly after the select list counts as text at the control", async () => {
  const inWrapper = await probe(page("Kies uw wijk om uw ophaaldag te zien.").replace("</select>", '</select>\n  <span class="hint">U gaat direct naar de pagina van uw wijk</span>'));
  assert.match(inWrapper[0]!.warningNl!, /"U gaat direct naar de pagina van uw wijk\." \(kandidaat, geen oordeel\)/);
  // The hint in a block of its own right after the wrapper of the list.
  const afterWrapper = await probe(page("Kies uw wijk om uw ophaaldag te zien.").replace("</div></div>", '</div><p class="hint">De pagina wordt dan opnieuw geladen.</p></div>'));
  assert.match(afterWrapper[0]!.warningNl!, /"De pagina wordt dan opnieuw geladen\." \(kandidaat, geen oordeel\)/);
});

test("a setting that changes no context gets no mark", async () => {
  const rows = await probe(page("Kies uw wijk om uw ophaaldag te zien.").replace(` onchange="location.href='/?wijk=' + this.value"`, ""));
  assert.equal(rows[0]!.contextChange, null);
  assert.equal(rows[0]!.warningNl, undefined);
});
