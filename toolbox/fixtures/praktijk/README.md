# Testsites die lijken op een grote overheidssite

Op Lindewaard vindt loep bijna elk ingebouwd gebrek, op echte sites veel minder. Dat getal zegt dus weinig over de praktijk. Deze sites hebben gebreken die op grote overheidssites vaak voorkomen en die in geen andere sleutel staan: een breed menu dat alleen op de muis reageert, filters die de focus laten verdwijnen, een tabel met twee koprijen, een pdf die zegt dat ze Engels is.

De gevallen staan in twee delen.

| Deel | Sites | Waarvoor |
|---|---|---|
| Werkdeel, in deze map | Hazelmeer (goed) op 4760, Iepenmeer (20 gebreken) op 4761 | Loep beter maken. Procedures en metingen mogen hierop worden aangepast |
| Meetdeel, verzegeld | Een goed en een fout stel, en een schone site, op 4762, 4763 en 4764 | Alleen meten |

Op de goede site staat bij elk gebrek dezelfde plek goed gedaan. `PRACTICE_RIGHT` in `key.ts` noemt daarnaast plekken die op beide sites op een gebrek lijken en dat niet zijn.

```
just testsite-praktijk                                                        # Hazelmeer en Iepenmeer
node toolbox/fixtures/praktijk/serve.ts --reference iepenmeer > <bestand>     # de sleutel voor loep dev compare
```

Wie een run beoordeelt, leest deze map niet. Er is geen vast sitemodel: een verkenner brengt de sites in kaart, zoals op een echte site.

## Het meetdeel

Een geval waarop loep is aangepast, toetst daarna alleen nog die aanpassing. Daarom staat de inhoud van het meetdeel niet in deze repository en niet in een PR. Het is één bestand met twee sloten: een voor de sites en een voor de sleutel met de bronnen. Het bestand heeft deze SHA-256:

```
ffa79809b8602aa3b3257c525a26fdfb9e1b3dcdf9492e8fa9fe44808095c219
```

```
LOEP_PRAKTIJK_WACHTWOORD=... just testsite-praktijk --sealed <bestand>                                       # de sites
LOEP_PRAKTIJK_WACHTWOORD=... node toolbox/fixtures/praktijk/serve.ts --sealed <bestand> --key > <uitvoer>    # de sleutel, met het andere wachtwoord
```

De server houdt de sites in het geheugen en schrijft ze niet naar de schijf. Regels voor het gebruik:

- Wie aan loep werkt, krijgt van een meting alleen aantallen: hoeveel gevonden, gemist en onterecht. Niet welke.
- Open de sleutel pas als de oordelen er zijn, buiten de mappen die een agent kan lezen.
- Is er toch op een geval hersteld, of is de inhoud bekend geworden, dan gaat dat geval naar het werkdeel en komt er een nieuw geval voor in de plaats.

## Welke gevallen geen onafhankelijke toets meer zijn

In `key.ts` krijgt een geval `repairedIn` met de PR, zodra loep erop is aangepast. Het telt dan niet meer mee als bewijs dat loep zo'n gebrek op een onbekende site vindt.

Voor de oudere testsites geldt hetzelfde. Deze procedures zijn gewijzigd na een fout op een testsite, of samen met een eigen kleine testsite. Een goede uitkomst op die site zegt dan dat de wijziging werkt, en niet meer dan dat.

| Site | Criteria | PR |
|---|---|---|
| Vennewaard, Hollerwoude | 1.1.1, 1.3.1, 2.1.1, 2.4.1, 2.4.3, 2.4.4, 2.4.11, 4.1.3 | #1020 |
| Lindewaard, Berkenveen, Vennewaard, Hollerwoude | 1.2.2, 1.2.5, 1.4.10, 2.4.3, 2.4.4, 2.4.5, 2.4.6, 3.3.2, 4.1.2 | #1033 |
| Zilverbeek, Koperbeek | 1.1.1, 1.3.1, 1.4.5 in een pdf | #1058 |
| Nog open: de sites bij andere voorstellen over pdf's, samengestelde onderdelen, tweede handelingen en taal | zie het voorstel | #1063, #1066, #1067, #1068, #1072, #1079, #1080, #1081 |

## Wat waar staat

| Pad | Inhoud |
|---|---|
| `key.ts` | De sleutel van het werkdeel |
| `site.ts`, `look.ts` | De pagina's en de vormgeving. Wat tussen de sites verschilt, loopt via `right` |
| `make-pdf.ts`, `documenten/` | De twee besluitenlijsten. Met de hand draaien; de uitkomst staat in de repository |
| `sealed.ts` | Het slot op het meetdeel, en de sleutel in de vorm die `loep dev compare` leest |
| `serve.ts` | De server. Alles wat geen GET of HEAD is, weigert hij |

`test/practice-sites.test.ts` controleert elk geval in een gewone browser zonder loep: op Hazelmeer voldoet de plek, op Iepenmeer niet. Een geval toevoegen: zet beide versies in `site.ts` of `look.ts`, het geval in `key.ts` en de controle in die test.
