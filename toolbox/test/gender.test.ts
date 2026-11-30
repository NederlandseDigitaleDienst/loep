import assert from "node:assert/strict";
import { test } from "node:test";
import { genderedSentences, readerNotesNl } from "../src/lib/gender.ts";

/*
 * A person in general gets no gender in the report (#727): the reader of a finding can be anyone. The
 * tasks say so to the agent, and `render` notes what still slips through (#735); the test in docs.test.ts
 * holds the fixed text of the repository to the same rule.
 */

test("een persoon in het algemeen krijgt geen geslacht in de rapporttekst (#735)", () => {
  assert.deepEqual(genderedSentences("Wie niet ziet `detour`. Hij moet de knop proberen."), ["Hij moet de knop proberen."]);
  assert.deepEqual(genderedSentences("de bezoeker verliest wat hij deed"), ["de bezoeker verliest wat hij deed"]);
  assert.deepEqual(genderedSentences("wie zijn handen moeilijk gebruikt"), ["wie zijn handen moeilijk gebruikt"]);
  // Een "hij" over een ding blijft staan, en een regel zonder persoon in het algemeen levert niets op.
  assert.deepEqual(genderedSentences("Een knop die hij niet kan bereiken."), []);
  assert.deepEqual(genderedSentences("De knop opent een venster. Hij sluit het weer."), []);
  // Een zin die de schrijver zelf al goedkeurt, blijft buiten de opmerkingen.
  assert.deepEqual(genderedSentences("de bezoeker verliest wat hij deed", (sentence) => sentence.includes("bezoeker")), []);
});

test("de opmerking noemt de zin zelf, zodat wie het rapport doorleest hem zo terugvindt (#735)", () => {
  assert.deepEqual(readerNotesNl("de bezoeker verliest wat hij deed"), ['de rapporttekst noemt een persoon in het algemeen "hij" of "hem": de bezoeker verliest wat hij deed']);
  assert.deepEqual(readerNotesNl("Het rapport zegt het zonder voornaamwoord."), []);
});
