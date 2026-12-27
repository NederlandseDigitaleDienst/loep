# Testsite met lastige goede pagina's

De meeste onterechte bevindingen van loep gaan over een plek die op een gebrek lijkt en aan de norm voldoet: een springlink die pas met focus verschijnt, een foto waarop toevallig tekst staat, een voorleesknop in het Engels die alleen Engels is omdat loep het verzoek om de vertaling tegenhield. Hier staan 49 van zulke gevallen op een eigen paar sites.

Op Vennewaard is elke plek goed. Op Hollerwoude staan 46 van die gevallen echt fout. Te streng oordelen valt op aan de ene kant, te soepel aan de andere. Lichtbak speelt de videodienst waarvan beide sites een speler insluiten. Namen, teksten en vormgeving zijn verzonnen.

```
just testsite-lastig              # Vennewaard op 4720, Hollerwoude op 4721, Lichtbak op 4722
loep dev meting --set lastig      # beide erdoor met agents; de uitslag noemt het aandeel onterechte bevindingen
just lastig-check                 # zonder taalmodel: staan de feiten in het dossier?
just lastig-check --runs pad/runs # bestaande runs opnieuw lezen
```

Wie een run beoordeelt, leest deze map niet, en de bestanden `reference-vennewaard.json` en `reference-hollerwoude.json` ook niet. De server geeft alleen wat onder `sites/` staat.

## De sleutel

`cases.ts` noemt per geval de plek, waarom die goed is met de bron in de norm, wat er op Hollerwoude fout aan is, en het issue waaruit het komt. Van de 49 komen er 37 uit bevindingen op echte sites die onterecht bleken (#971, #973, #974, #976, #977, #979, #981 en #982). De andere 12 zijn patronen uit de ARIA Authoring Practices en de WCAG-technieken. Drie gevallen hebben geen eigen tegenhanger, omdat een ander geval die al is.

`test/hard-pages.test.ts` controleert elk geval in een gewone browser zonder loep: op Vennewaard voldoet het, op Hollerwoude niet. Dezelfde test gaat ook na dat Vennewaard buiten de gevallen om geen gebrek heeft. Dat had de site eerst wel: acht bevindingen in de twee metingen met agents van 25 december 2026 bleken terecht, zoals een menu dat over de focus bleef staan. Zo telt een fout in de sleutel niet als fout van loep.

## De toets zonder taalmodel

`just lastig-check` draait de hele veegronde op beide sites en maakt per criterium het dossier dat een beoordelaar krijgt. Daarna zoekt hij per geval twee feiten, vastgelegd in `evidence.ts`: het feit waarop de goede plek mag slagen, en het feit dat het gebrek laat zien. Een feit dat op beide sites staat, onderscheidt niets en telt als fout.

Ontbreekt een feit nu al, dan staat dat er als gat bij, met de reden. De toets valt om als een ander feit verdwijnt, en ook als een gat dicht blijkt. Wie een gat dicht, haalt dus in hetzelfde voorstel de regel weg, en vanaf dan bewaakt de toets het feit. `FALSE_FACTS` noemt wat de veegronde beweert terwijl een browser iets anders laat zien.

Met een run per site duurt dit ongeveer een half uur. Tesseract moet geïnstalleerd zijn, anders mist de tekst in afbeeldingen. In de CI draait de toets naast `just sweep-check`.

## Wat waar staat

| Pad | Inhoud |
|---|---|
| `src/` | De bronnen, met `@bad <id>`, `@good` en `@end` zoals in de andere testsite |
| `sites/` | De gegenereerde sites. Het enige wat wordt geserveerd |
| `cases.ts` | De sleutel |
| `evidence.ts` | Per geval het beslissende feit in het dossier, en de bekende gaten |
| `sweep/` | Het vaste sitemodel met de recepten |
| `build.ts` | Bouwt de sites en de referentiebestanden (`just testsite-build`) |
| `serve.ts` | De server |

Een geval toevoegen: zet beide versies in `src/`, het geval in `cases.ts`, de controle in `test/hard-pages.test.ts` en het feit in `evidence.ts`. Een id dat ergens ontbreekt, laat de bouw of een test omvallen.

## Wat er niet in zit

- De wettelijke uitzondering voor online kaarten (#977). Die verandert wat het rapport over een bevinding zegt, en niet of de plek aan WCAG voldoet.
- De lege hulppagina waar niets naar linkt (#979) is geen geval met een plek, maar een valkuil: het nieuwsbestand en het scherm van de redactie staan wel op de sites, en de toets valt om als een van beide in de steekproef komt.
- Een video die maar half is opgehaald (#979). Daar is een bestand van honderden MB voor nodig, of een storing zoals in `../disruptions.ts`.
- Een te klein doel dat achter een open menu ligt (#982). Met het menu dicht is hetzelfde doel gewoon te zien, en dan is het echt te klein. Een goede versie bestaat dus niet.
- Een kaart in een pdf. De getekende kaart op de pagina toetst dezelfde regel.
