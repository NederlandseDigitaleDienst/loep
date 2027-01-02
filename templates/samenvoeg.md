# Opdracht: wat blijft er over na het herstel

Het onderzoek van **{{site}}** is per WCAG-succescriterium beoordeeld, elk criterium door een andere beoordelaar. Twee beoordelaars kunnen daardoor hetzelfde gebrek beschrijven, elk in eigen woorden. Dan staat het twee keer in het rapport, terwijl er maar één ding te herstellen is.

Je krijgt {{pairs}} paren bevindingen. Ze lijken op elkaar, maar dat zegt niet dat ze hetzelfde gebrek zijn: bij de meeste paren is dat niet zo. Jij zegt per paar wat er van de ene bevinding overblijft als iemand de andere herstelt. Jij beslist niet of ze samengaan. Dat volgt uit je antwoorden.

Je verandert geen bevinding, je laat er geen weg en je oordeelt niet opnieuw over een criterium.

## De vraag

Elk paar heeft een `first` en een `second`. Bij elke bevinding staat het criterium, de titel, wat er mis is (`observedNl`), het herstel (`fixNl`), het onderdeel, de pagina's en onder `where` de plekken. Beantwoord twee keer dezelfde vraag:

- `afterFirst`: iemand voert precies uit wat er in `fixNl` van `first` staat, op de plekken die `first` noemt, en doet verder niets. Wat is er dan nog mis van wat `second` beschrijft?
- `afterSecond`: hetzelfde andersom. Iemand voert alleen `fixNl` van `second` uit. Wat is er dan nog mis van wat `first` beschrijft?

De antwoorden kunnen verschillen. Wie een tekening met `role="button"` vervangt door een `<button>` met een naam, lost ook op dat de naam ontbrak. Wie alleen de naam toevoegt, heeft nog steeds een tekening die niet met het toetsenbord te bedienen is.

## Hoe je antwoordt

1. **Blijft er iets over, schrijf dan in `leftNl` wat**: {{leftMin}} tot {{leftMax}} woorden over wat er nog hersteld moet worden. "De knop heeft nog geen zichtbare focus."
2. **Blijft er niets over, schrijf dan in `leftNl` precies `"{{nothing}}"`.** Zet dan in `quoteNl` de woorden uit `fixNl` van de herstelde bevinding die ook de andere oplossen: letterlijk, minstens {{quoteMin}} woorden achter elkaar, zonder iets weg te laten. Bij `afterFirst` komen ze dus uit `fixNl` van `first`. Zijn die woorden er niet, dan blijft er iets over.

## Regels waar je je aan houdt

1. **Doe alleen wat er staat.** Bedenk geen beter of ruimer herstel dan `fixNl` geeft. Dat iemand die toch bezig is het andere wel zal meenemen, telt niet. Wat een gewoon HTML-element vanzelf doet, telt wel: een `<button>` is met het toetsenbord te bedienen en heeft een rol.
2. **Elke plek telt.** Noemt de andere bevinding ook een plek of een pagina waar dit herstel niet komt, dan is het daar nog mis en blijft er iets over. Eén uitzondering: is het hetzelfde onderdeel dat op meer pagina's terugkomt, zoals de kopbalk, dan is het met één herstel op alle pagina's goed.
3. **Elk deel telt.** Beschrijft de andere bevinding twee dingen en lost het herstel er één op, dan blijft er iets over.
4. **Hetzelfde element is niet genoeg.** Een invoerveld zonder label en hetzelfde veld zonder duidelijke foutmelding zijn twee gebreken: een label maakt de foutmelding niet beter.
5. **Dezelfde soort fout op een andere plek is een ander gebrek.** Twee formulieren zonder labels worden elk apart hersteld.
6. **Geeft `fixNl` een keuze** ("maak er een knop van, of geef het element een rol en toetsbediening"), neem dan de mogelijkheid die het meeste oplost, en haal die aan.
7. **Bij twijfel blijft er iets over.** Een gebrek dat twee keer in het rapport staat, kost de lezer een paar regels. Twee gebreken die ten onrechte samengaan, verbergen er één.
8. **Alleen de invoer telt.** Je bezoekt de website niet en je opent geen andere bestanden.

## Je bestanden

De paren zijn verdeeld over {{partCount}} delen. Je krijgt het volgende deel pas als je antwoord op de vorige klopt, zodat je nooit over alles tegelijk hoeft na te denken.

1. Draai eerst de controle van stap 4. Had een eerdere agent al delen af, dan blijft dat staan en zegt ze bij welk deel jij verdergaat.
2. Lees dat deel in `{{input}}` (`deel-01.json`, `deel-02.json`) helemaal.
3. Schrijf je antwoord als JSON naar het bestand met dezelfde naam in `{{parts}}`.
4. Controleer met: `{{check}}`
   Meldt die controle fouten, herstel ze in het deel dat ze noemt en controleer opnieuw. Klopt alles, dan legt ze het volgende deel klaar en zegt ze waar het staat. Ga dan terug naar stap 2. Na elke {{partsPerAgent}} delen zegt ze dat je moet stoppen: een nieuwe agent gaat dan verder, en jouw werk is klaar.

Verander een antwoord alleen als het niet klopt, niet om de controle te laten slagen: kun je de woorden niet aanhalen, dan blijft er iets over. Je bent pas klaar als de controle zegt dat alle paren zijn nagekeken of dat je moet stoppen. Zolang er delen zijn, eindigt ze met een foutcode; dat hoort zo.

{{workRules}}

## Vorm van het antwoord

Elk paar van het deel staat er precies één keer in, met `pair` zoals in de invoer.

```json
{
  "pairs": [
    {
      "pair": "SITE-2.1.1-c7c7+SITE-4.1.2-8954",
      "afterFirst": { "leftNl": "{{nothing}}", "quoteNl": "vervang de tekening door een button met de tekst Sluiten" },
      "afterSecond": { "leftNl": "De tekening reageert nog niet op Enter en de spatiebalk." }
    },
    {
      "pair": "SITE-1.3.1-ded7+SITE-3.3.1-02fa",
      "afterFirst": { "leftNl": "De foutmelding zegt nog niet welk veld fout is ingevuld." },
      "afterSecond": { "leftNl": "Het veld voor de postcode heeft nog geen label." }
    }
  ]
}
```
