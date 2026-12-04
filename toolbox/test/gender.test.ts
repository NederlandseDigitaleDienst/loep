import assert from "node:assert/strict";
import { test } from "node:test";
import { genderedLines, genderedSentences, quoteNl, readerNotesNl } from "../src/lib/gender.ts";
import { REPORT_TEXT } from "../src/lib/report-markdown.ts";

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
  assert.deepEqual(genderedSentences("De bezoeker moet nog zijn wachtwoord wijzigen."), ["De bezoeker moet nog zijn wachtwoord wijzigen."]);
  assert.deepEqual(genderedSentences("De bezoeker is hier zijn naam kwijt."), ["De bezoeker is hier zijn naam kwijt."]);
  assert.deepEqual(genderedSentences("de gebruikers zijn tevreden met het formulier"), []);
  assert.deepEqual(genderedSentences("De bezoekers van de site zijn tevreden."), []);
  assert.deepEqual(genderedSentences("het kan zijn dat de bezoeker dit niet ziet"), []);
  assert.deepEqual(genderedSentences("De bezoeker ziet dat de stappen nog niet zijn opgelost."), []);
  // Een woordgroep tussen de persoon en "zijn" laat het bezittelijk voornaamwoord staan: het formulier is
  // wat de bezoeker invult, en "zijn gegevens" hoort bij hem.
  assert.deepEqual(genderedSentences("De bezoeker vult het formulier in met zijn gegevens."), ["De bezoeker vult het formulier in met zijn gegevens."]);
  assert.deepEqual(genderedSentences("De bezoeker opent de pagina en zijn naam staat er niet."), ["De bezoeker opent de pagina en zijn naam staat er niet."]);
  // "Zijn" zonder persoon in dezelfde zin telt als de zin ermee begint; "Daardoor is zijn aanvraag" en
  // "Dat zijn aanwijzingen" blijven buiten.
  assert.deepEqual(genderedSentences("De bezoeker raakt de weg kwijt.\n\nZijn naam staat er niet.", { report: true }), ["Zijn naam staat er niet."]);
  assert.deepEqual(genderedSentences("De bezoeker raakt de weg kwijt.\n\nDat zijn aanwijzingen, geen bevindingen.", { report: true }), []);
  assert.deepEqual(genderedSentences("De bezoeker raakt de weg kwijt. Daardoor is zijn aanvraag onduidelijk."), []);
  // Een "hij" over een ding blijft staan, en een regel zonder persoon in het algemeen levert niets op.
  assert.deepEqual(genderedSentences("Een knop die hij niet kan bereiken."), []);
  assert.deepEqual(genderedSentences("De knop opent een venster. Hij sluit het weer."), []);
  // Een "hij" na een ding in dezelfde zin telt wel: de opmerking weigert niets, en een gemiste zin kost meer
  // dan een zin die de lezer twee keer leest.
  assert.deepEqual(genderedSentences("De bezoeker ziet de knop niet, want hij is verborgen."), ["De bezoeker ziet de knop niet, want hij is verborgen."]);
  // Een zin die de schrijver zelf al goedkeurt, blijft buiten de opmerkingen.
  assert.deepEqual(genderedSentences("de bezoeker verliest wat hij deed", { allow: (hit) => hit.sentence.includes("bezoeker") }), []);
});

test("de titel van een kop en de cellen van een tabel zijn tekst van het rapport (#735)", () => {
  // Een zin in de titel van een kop staat onder die kop, met de bevinding erbij.
  assert.deepEqual(genderedLines("###### 1.4.3 Bezoeker ziet niet waar hij staat", { report: true }).map((hit) => [hit.word, hit.finding]), [["hij", "1.4.3"]]);
  assert.deepEqual(genderedLines("##### 1.4.3 Contrast (minimum)", { report: true }), []);
  // Een tabelrij draagt geen persoon naar de volgende rij of naar de alinea erna.
  const table = ["| Criterium | Uitkomst | Toelichting |", "| --- | --- | --- |", "| 2.4.7 | Voldoet niet | De bezoeker ziet niet waar hij is. |", "| 2.4.8 | Voldoet niet | De knop staat te hoog. |"].join("\n");
  assert.deepEqual(genderedLines(table, { report: true }).map((hit) => [hit.word, hit.line]), [["hij", 3]]);
});

test("een bullet met een dubbele punt in de tekst behoudt zijn zin (#735)", () => {
  // Alleen de veldnaam van een kaart is geen tekst; een dubbele punt midden in de zin laat de zin staan.
  assert.deepEqual(genderedSentences("- De bezoeker merkt dit: hij ziet de focus niet.", { report: true }), ["De bezoeker merkt dit: hij ziet de focus niet."]);
  assert.deepEqual(genderedSentences("- Wat is er mis: De bezoeker merkt het: hij ziet de focus niet.", { report: true }), ["De bezoeker merkt het: hij ziet de focus niet."]);
  assert.deepEqual(genderedSentences("- Wie heeft er last van: De knop is te klein, hij is 12 pixels hoog.", { report: true }), []);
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

test("een 'hem' over een knop en een 'hij' over een agent slaan niet aan (#896)", () => {
  // De persoon staat in een eerdere zin, en de zin zelf noemt vóór het voornaamwoord een ding of een agent.
  const button = ["###### 1.4.10 Accountknop valt buiten beeld", "", "De bezoeker op een telefoon ziet de accountknop niet.", "", "Houd de accountknop op smalle schermen binnen het venster of zet hem in een menuknop."].join("\n");
  assert.deepEqual(readerNotesNl(button), []);
  const agent = ["Wie het rapport leest, wil weten hoe het tot stand kwam.", "", "Elke agent heeft bij de start van zijn sessie zelf opgegeven op welk model hij draaide."].join("\n");
  assert.deepEqual(readerNotesNl(agent), []);
  assert.deepEqual(genderedSentences("De bezoeker zoekt de link. De knop staat bovenaan, maar hij werkt niet."), []);
  // Een ding ergens in de zin is niet genoeg: het naamwoord vlak vóór het voornaamwoord telt. Een "het"-woord
  // is nooit "hij", en "de naam" is geen ding, dus hier blijft de bezoeker van de zin ervoor tellen.
  assert.deepEqual(genderedSentences("De bezoeker zoekt de knop. Het zoekveld staat bovenaan, maar hij ziet het niet."), ["Het zoekveld staat bovenaan, maar hij ziet het niet."]);
  assert.deepEqual(genderedSentences("De bezoeker vult het formulier in. Bij het veld voor de naam weet hij niet wat te doen."), ["Bij het veld voor de naam weet hij niet wat te doen."]);
  assert.deepEqual(genderedSentences("De bezoeker opent de pagina. Met een schermlezer hoort hij de knop niet."), ["Met een schermlezer hoort hij de knop niet."]);
  // Zonder ding vóór het voornaamwoord blijft de persoon van de zin ervoor tellen.
  assert.deepEqual(readerNotesNl("De bezoeker ziet de knop niet.\n\nHij moet verder zoeken."), ['de rapporttekst noemt een persoon in het algemeen "hij": Hij moet verder zoeken.']);
  // Een persoon in dezelfde zin telt nog steeds, ook met een ding ervoor.
  assert.deepEqual(genderedSentences("Het menu is dicht, dus de bezoeker weet niet waar hij is."), ["Het menu is dicht, dus de bezoeker weet niet waar hij is."]);
});

test("de vaste tekst van loep over de agents noemt geen 'hij' (#896)", () => {
  assert.deepEqual(genderedSentences(REPORT_TEXT.agentModelsNote, { report: true }), []);
  assert.doesNotMatch(REPORT_TEXT.agentModelsNote, /\b(?:hij|hem|zijn)\b/i);
});
