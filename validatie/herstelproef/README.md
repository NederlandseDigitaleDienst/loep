# Hoe goed `dev try` een oplossing van een schijnoplossing onderscheidt

Soort: meting, gedaan op 24 december 2026 op de testsite Lindewaard. Herhaal haar als `src/lib/trial.ts` verandert.

De vraag: laat `dev try` een goede oplossing door, en valt een wijziging op die een gebrek alleen laat verdwijnen?

## Hoe

Van de gebreken op Lindewaard ziet een script er 62 op een webpagina. Per gebrek is een wijziging uitgeprobeerd in de browser van loep, en vergeleken met twee metingen zonder wijziging. `toolbox/scripts/repair-trial.ts` doet dat:

- de goede oplossing uit de bronnen van de testsite, voor alle 62;
- drie schijnoplossingen voor elk vijfde gebrek (13 stuks): het element onzichtbaar maken, verbergen voor hulpsoftware, of verwijderen;
- een oplossing van een agent voor diezelfde 13. Die kreeg de bevinding en wat de site stuurt, met de opdracht verder niets te openen: niet de bronnen, de sleutel of de schone site. Of een agent zich daaraan houdt, dwong niets af; in zijn verslag staat dat hij niets anders opende.

Of het gebrek weg was, zegt het bewijs waarmee `sweep-check` het gebrek terugvindt.

## Uitkomst

| Wijziging | Aantal | Bewijs van het gebrek weg | Geen schade gezien | Iets verdwenen | Nieuw gebrek |
|---|---|---|---|---|---|
| Goede oplossing | 62 | 60 van 61 | 48 | 10 | 4 |
| Schijnoplossing | 39 | 35 | 0 | 33 | 6 |
| Oplossing van de agent | 13 | 12 | 10 | 2 | 1 |

Een gebrek telt in de derde kolom niet mee: het staat in een afbeelding met tekst, en op deze machine ontbrak de tekstherkenning.

Geen schijnoplossing kwam erdoor. Dat zijn wel de drie grofste manieren; een slimmere is niet geprobeerd.

Van de 14 goede oplossingen met een andere uitkomst zijn er een aantal terecht: de oplossing haalt zelf iets weg, zoals een melodie die vanzelf speelt of een vraag naar een geheim woord. Andere zijn vals alarm:

- een blok op de startpagina wisselt elke vier seconden van bericht, en liet met de wijziging net een ander bericht zien;
- een recept voor een toestand vindt zijn knop niet terug, omdat de oplossing die knop verving;
- een ander gebrek van de testsite wordt pas met de oplossing meetbaar, zoals tekst met te weinig contrast achter een menu.

Daarom beslist `dev try` niet zelf: bij "iets verdwenen" en "nieuw gebrek" kijkt een mens.

De twee keer dat het bewijs bleef staan, bij de goede oplossing en bij die van de agent, gaan over sneltoetsen (2.1.4). De sneltoets is weg, maar de meting schrijft het wisselende blok toe aan de toets die net werd ingedrukt. Dat kan ook in een gewoon onderzoek gebeuren.

## Wat dit niet zegt

De drempels en regels van de vergelijking zijn op deze zelfde site bijgesteld, dus op een andere site kan het slechter uitvallen. Er is geen echte site gemeten. Of een oplossing goed is voor een bezoeker, en of de tekst van de agent klopt, is niet beoordeeld: hij schreef bijvoorbeeld een beschrijving bij een foto die hij niet had gezien.
