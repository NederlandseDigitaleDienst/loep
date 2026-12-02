import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Browser } from "playwright";
import { INPAGE_PATH, launchBrowser } from "../src/browser/session.ts";
import { changeWarning, NO_WARNING_NL, probeSettings } from "../src/instruments/settings.ts";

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
  assert.equal(changeWarning("Uw wijk Kies uw wijk om uw ophaaldag te zien."), NO_WARNING_NL);
  assert.match(changeWarning("Uw wijk Kies uw wijk. De pagina wordt meteen bijgewerkt."), /noemt mogelijk de verandering: "De pagina wordt meteen bijgewerkt\."/);
  assert.match(changeWarning("Taal U gaat direct naar de Engelse site."), /direct naar/);
  assert.match(changeWarning("Deze keuze opent een nieuw venster"), /nieuw venster/);
  assert.equal(changeWarning("Openingstijden van het stadhuis"), NO_WARNING_NL, "a word that only starts like a change word is none");
  assert.equal(changeWarning(null), "tekst bij het element niet gelezen");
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
<p>Een tekst na de keuzelijst, die er niets mee te maken heeft. Ga naar de homepage.</p>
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

test("a setting that changes no context gets no mark", async () => {
  const rows = await probe(page("Kies uw wijk om uw ophaaldag te zien.").replace(` onchange="location.href='/?wijk=' + this.value"`, ""));
  assert.equal(rows[0]!.contextChange, null);
  assert.equal(rows[0]!.warningNl, undefined);
});
