import assert from "node:assert/strict";
import { test } from "node:test";
import { genderedLines, genderedSentences, quoteNl, readerNotesNl } from "../src/lib/gender.ts";

/*
 * A person in general gets no gender in the report (#727): the reader of a finding can be anyone. The
 * tasks say so to the agent, and `render` notes what still slips through (#735); the test in docs.test.ts
 * holds the fixed text of the repository to the same rule.
 */

test("een persoon in het algemeen krijgt geen geslacht in de rapporttekst (#735)", () => {
  assert.deepEqual(genderedSentences("Wie niet ziet `detour`. Hij moet de knop proberen."), ["Hij moet de knop proberen."]);
  assert.deepEqual(genderedSentences("de bezoeker verliest wat hij deed"), ["de bezoeker verliest wat hij deed"]);
  assert.deepEqual(genderedSentences("wie zijn handen moeilijk gebruikt"), ["wie zijn handen moeilijk gebruikt"]);
  // Het bezittelijk voornaamwoord telt ook, en een "zijn" dat werkwoord is niet.
  assert.deepEqual(genderedSentences("de bezoeker verliest zijn plek in het overzicht"), ["de bezoeker verliest zijn plek in het overzicht"]);
  assert.deepEqual(genderedSentences("de gebruikers zijn tevreden met het formulier"), []);
  assert.deepEqual(genderedSentences("het kan zijn dat de bezoeker dit niet ziet"), []);
  // Een "hij" over een ding blijft staan, en een regel zonder persoon in het algemeen levert niets op.
  assert.deepEqual(genderedSentences("Een knop die hij niet kan bereiken."), []);
  assert.deepEqual(genderedSentences("De knop opent een venster. Hij sluit het weer."), []);
  // Een ding tussen de persoon en het voornaamwoord: de "hij" kan dat ding zijn en telt niet.
  assert.deepEqual(genderedSentences("De bezoeker ziet de knop niet, want hij is verborgen."), []);
  // Een zin die de schrijver zelf al goedkeurt, blijft buiten de opmerkingen.
  assert.deepEqual(genderedSentences("de bezoeker verliest wat hij deed", { allow: (hit) => hit.sentence.includes("bezoeker") }), []);
});

test("een persoon in het algemeen geldt ook in de alinea erna, tot de volgende kop (#735)", () => {
  const card = [
    "###### 1.1.1 Statuspictogram zonder tekstalternatief",
    "",
    "**Wat is er mis**",
    "",
    "Op de statuspagina staat bij elke dienst een gekleurd bolletje.",
    "",
    "**Oplossing**",
    "",
    "De bezoeker ziet de status niet. Hij moet de pagina zelf lezen.",
  ].join("\n");
  assert.deepEqual(genderedLines(card, { report: true }).map((hit) => [hit.word, hit.finding, hit.line]), [["hij", "1.1.1", 9]]);
  // Een kop begint een ander deel: de persoon van de alinea ervoor telt daar niet meer.
  const next = card.replace("De bezoeker ziet de status niet. Hij moet de pagina zelf lezen.", "De status staat nergens in tekst.\n\n###### 1.1.2 Een tweede kop\n\nHij staat er wel.");
  assert.deepEqual(genderedSentences(next, { report: true }), []);
});

test("het etiket van een kaart is geen tekst van het rapport (#735)", () => {
  const card = "- Wie heeft er last van: De knop is te klein, hij is 12 pixels hoog.";
  assert.deepEqual(genderedSentences(card, { report: true }), []);
  // Een persoon in een eerdere regel van dezelfde kaart telt wel, over het etiket heen.
  const two = ["- Wat is er mis: De bezoeker ziet de knop niet.", "- Wie heeft er last van: Hij kan niet verder."].join("\n");
  assert.deepEqual(genderedSentences(two, { report: true }), ["Hij kan niet verder."]);
});

test("de opmerking noemt de zin zelf, zodat wie het rapport doorleest hem zo terugvindt (#735)", () => {
  assert.deepEqual(readerNotesNl("de bezoeker verliest wat hij deed"), ['de rapporttekst noemt een persoon in het algemeen "hij": de bezoeker verliest wat hij deed']);
  assert.deepEqual(readerNotesNl("de bezoeker verliest zijn plek"), ['de rapporttekst noemt een persoon in het algemeen "zijn": de bezoeker verliest zijn plek']);
  assert.deepEqual(readerNotesNl("Het rapport zegt het zonder voornaamwoord."), []);
  // Met de bevinding erbij is de zin in het rapport terug te vinden.
  assert.deepEqual(readerNotesNl("###### 2.4.4 Een kop\n\nDe bezoeker verliest wat hij deed"), ['de rapporttekst noemt een persoon in het algemeen "hij" (bevinding 2.4.4): De bezoeker verliest wat hij deed']);
});

test("een zin die te lang is wordt op een heel woord afgekapt, met een teken dat er meer was (#735)", () => {
  const long = `${"De bezoeker ziet dit en ".repeat(12)}hij mist de knop.`;
  const quoted = quoteNl(long);
  assert.ok(quoted.length <= 201 && quoted.endsWith("…"), quoted);
  const cut = quoted.slice(0, -1);
  assert.ok(long.startsWith(cut) && /\s/.test(long[cut.length] ?? ""), `afgekapt midden in een woord: ${quoted}`);
  assert.ok(!quoted.includes("  "), quoted);
});
