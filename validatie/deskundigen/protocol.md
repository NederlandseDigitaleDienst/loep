# Protocol: loep naast onderzoeken van deskundigen

**Concept, nog niet vastgesteld.** De drempels zijn een voorstel. Tot de beheerders dit protocol hebben vastgesteld en gepubliceerd, opent niemand een site uit de toetsset en telt geen uitkomst voor 1.0.0. Het hoort bij [#185](https://github.com/NederlandseDigitaleDienst/loep/issues/185) en neemt de herhaalbaarheid uit [#414](https://github.com/NederlandseDigitaleDienst/loep/issues/414) mee. Hoe je de stappen draait, staat in [README.md](README.md).

## De vraag

Kan iemand die een rapport van loep leest erop rekenen dat "voldoet" klopt? Dat is de hoofdvraag, want een gemist gebrek ziet de lezer niet. Een onterechte bevinding kost werk, maar komt bij het herstellen boven water. Daarnaast meten we hoeveel loep vindt van wat een deskundige vindt, hoeveel van wat loep meldt onterecht is, en of een tweede run hetzelfde zegt.

De deskundige is hier de maat, en die maat is niet scherp. Brajnik, Yesilada en Harper lieten 22 ervaren onderzoekers dezelfde vier pagina's toetsen aan WCAG 2.0 ([2010](https://doi.org/10.1145/1878803.1878813)). Van wat zij meldden was ongeveer 20% onterecht, en ze misten ongeveer 32% van de echte problemen. In het vervolg ([2012](https://doi.org/10.1145/2141943.2141946)) waren ervaren onderzoekers het gemiddeld 70 tot 75% van de tijd eens. Van beide artikelen is voor dit protocol alleen de samenvatting gebruikt. Een deel van elk verschil met loep komt dus van de deskundige. Daarom beoordelen twee andere deskundigen de bevindingen blind.

## Wie doet wat

| Rol | Doet | Weet niet |
|---|---|---|
| Onderzoeker | Onderzoekt de site volgens WCAG-EM en levert het rapport. Bij de twee klaarliggende onderzoeken is dat al gebeurd | Wat loep op de site vindt |
| Makers van loep | Bevriezen de versie en draaien loep op de steekproef van de onderzoeker | Welke gebreken het onderzoek noemt, tot alle runs klaar en verzegeld zijn |
| Leider | Bouwt niet aan loep. Schrijft het onderzoek over naar `bestaand.json`, legt de bevindingen naast elkaar, maakt de pakketten, bewaart de sleutels en rekent de uitkomst uit | |
| Beoordelaar 1 en 2 | Deskundigen die niet aan loep bouwen en de site niet zelf hebben onderzocht. Beoordelen per bevinding of ze klopt | Van wie een bevinding komt, en wat de ander antwoordt |

Eén persoon kan onderzoeker zijn van de ene site en beoordelaar van een andere.

De leider deelt als ronde `b` van `compare --findings` zelf in welke bevindingen bij elkaar horen. Ronde `a` doet een agent met de vaste opdracht. Alleen waar beide "gevonden" zeggen, telt een bevinding als gevonden.

## Volgorde

1. De beheerders stellen dit protocol en `drempels.json` vast, met datum. Daarna verandert er niets meer aan maten of drempels tot de uitkomst er is.
2. De makers zetten een tag op de versie die wordt gemeten. Alle runs gebruiken die tag en één model. Een fout die een run laat mislukken mag worden hersteld; dan komt er een nieuwe tag en beginnen alle runs opnieuw.
3. Eerst de twee klaarliggende onderzoeken. Die toetsen vooral of deze werkwijze uitvoerbaar is. Over de drempels beslissen ze niet, zie [Hoeveel sites](#hoeveel-sites).
4. Dan drie tot acht nieuwe sites. De onderzoeker en loep kijken binnen twee weken na elkaar, met dezelfde steekproef van pagina's.
5. Op minstens drie sites draait loep nog een keer volledig, met een eigen veegronde. Een kopie van de eerste veegronde laat niet zien hoeveel het verzamelen zelf verschilt.
6. De leider vergelijkt, maakt per site een pakket en stuurt elke beoordelaar alleen het formulier.
7. De uitkomst komt in de repository, ook als ze tegenvalt. Alleen labels en getallen: geen sitenaam en geen tekst van een bevinding.

Een site die is gebruikt, is daarna geen toets meer.

## Regels bij het overschrijven van een onderzoek

- Eén rij per bevinding, met de kern in één zin en één plek in gewone woorden: "zoekveld in de kop", geen selector. Bij `page` een volledig adres, een pad dat met `/` begint, of `alle`. Loep levert ook één zin en één plek, zodat de vorm de herkomst niet verraadt.
- Laat `failedOnlyInDocuments` leeg. Loep beoordeelt documenten inmiddels zelf, en een criterium in dat veld valt uit de kruistabel. Een document buiten bereik herkent het script.
- Schrijf over voordat je de uitkomst van loep ziet.

## Maten

Een aandeel krijgt altijd een interval van 95%, over alle sites samen. Criteria van één site lijken op elkaar, dus het interval wordt breder als sites onderling verschillen. Bij weinig sites is een interval van 95% dat niet helemaal: in een simulatie bevatte het de echte waarde in 92 tot 97% van de trekkingen bij vijf en acht sites, en in 87 tot 98% bij drie. Een test houdt een ondergrens van 90% vast bij de aantallen die de drempels vragen (`toolbox/test/expert-outcome.test.ts`). Bij een aandeel van 0 of 100% is niet te zien of sites verschillen; dan telt elk criterium als onafhankelijk en is het interval aan de smalle kant.

**Onterecht "voldoet" (hoofdmaat).** Van de criteria die de deskundige afkeurt: het deel dat loep goedkeurt of niet van toepassing noemt. Open telt niet als onterecht "voldoet", want het rapport zegt dan dat iemand moet kijken. Het aandeel open staat er daarom altijd naast. Een criterium telt niet mee als volgens beide indelingen alle gebreken eronder verdwenen zijn of buiten bereik van loep liggen, zoals een document op een ander domein. Dat geldt ook als loep het afkeurt. De uitkomst noemt welke criteria dat zijn.

**Gevonden.** Van de bevindingen van de deskundige die er nog zijn en binnen bereik liggen: het deel dat loep op dezelfde plek beschrijft. "Deels" telt niet.

**Onterecht gemeld.** Van de bevindingen van loep: het deel dat een blinde beoordelaar onterecht noemt. Verschillen de twee beoordelaars, dan telt het strengste oordeel. Er moeten er twee zijn geweest op elke site met een blinde beoordeling. Het aandeel terecht staat ernaast.

**Zelfde uitkomst.** Van alle criteria: het deel dat loep in twee runs op dezelfde site allebei afkeurt of allebei niet.

De uitkomst geeft ook het omgekeerde van de hoofdmaat: van alles wat loep "voldoet" noemt, het deel dat de deskundige afkeurt. Dat getal is lager en vleiender, omdat de makkelijke criteria meetellen en een goede site het drukt. Daarom is het niet de hoofdmaat.

## Voorgestelde drempels voor 1.0.0

De grens van het interval moet de drempel halen, niet alleen het gemeten aandeel.

| Maat | Drempel | Nodig | Waarom deze |
|---|---|---|---|
| Onterecht "voldoet": criteria die de deskundige afkeurt en die loep goedkeurt of niet van toepassing noemt | bovengrens hooguit 10% | minstens 5 sites en 80 criteria | Streng, omdat de lezer deze fout niet ziet. De eerdere keten zat op 1 van de 33 criteria over twee sites |
| Criteria die de deskundige afkeurt en die loep openlaat | bovengrens hooguit 25% | minstens 5 sites en 80 criteria | Zonder deze drempel haalt een loep die alles openlaat de hoofdmaat. De eerdere keten liet er 10 van de 33 open, dus 30% |
| Bevindingen van loep die onterecht zijn, blind beoordeeld | bovengrens hooguit 20% | minstens 5 sites en 100 bevindingen | Niet slechter dan de ervaren onderzoekers in het artikel uit 2010 |
| Bevindingen van de deskundige die loep vindt | ondergrens minstens 50% | minstens 5 sites en 100 bevindingen | Een tweede deskundige zou op ongeveer twee derde uitkomen. De eerdere keten vond 34 van de 91, dus 37% |
| Criteria met dezelfde uitkomst (afgekeurd of niet) in twee runs | ondergrens minstens 90% | minstens 3 sites en 150 criteria | Een vergelijking tussen versies zegt anders weinig |

De cijfers van de eerdere keten staan in [iteraties.md](../iteraties.md).

## Hoeveel sites

Op de twee gebruikte toetssites keurde de onderzoeker 16 en 17 criteria af. Met 16 per site, en fouten die over de sites verspreid liggen:

| Omvang | Onterecht "voldoet" dat nog mag bij een bovengrens van 10% | Bovengrens bij nul fouten |
|---|---|---|
| 2 sites, 32 criteria | geen enkele | 10,7% |
| 5 sites, 80 criteria | 2 | 4,6% |
| 8 sites, 128 criteria | 6 | 2,9% |
| 10 sites, 160 criteria | 8 | 2,3% |

"Geen enkele" betekent hier dat zelfs nul fouten niet genoeg is: de twee klaarliggende onderzoeken kunnen de hoofdmaat dus niet beslissen. Het voorstel is acht sites in totaal. Met vijf kost een derde fout de drempel al, en twee fouten op één site ook.

Een run kost in de orde van 150 tot 250 dollar op de API ([PLAN.md](../../PLAN.md)). Acht sites met een tweede run op drie daarvan zijn elf runs, dus ongeveer 1.650 tot 2.750 dollar, zonder de uren van de deskundigen.

## De blinde beoordeling

Per site gaan hooguit 40 bevindingen van loep in het pakket, met het lot gekozen, en hooguit 40 van de onderzoeker die loep volgens beide indelingen niet vond. Een bevinding die beide deden, staat er één keer in, in de woorden van loep. De volgorde is willekeurig.

Het script houdt woorden tegen die alleen loep gebruikt, en code in de plek, zoals een selector. De leider schrijft zo'n bevinding om zonder de inhoud te veranderen; de sleutel houdt bij welke dat zijn. Loep noemt vaak een selector, dus reken op handwerk: in het gepubliceerde voorbeeldrapport ging het om ongeveer de helft van de bevindingen. Als alle oordelen vastliggen, vraagt het formulier waar de beoordelaar dacht dat elke bevinding vandaan kwam. Zo is achteraf te zien of het blind was.

De antwoorden zijn dezelfde als in `compare --findings`: terecht, discutabel, onterecht. Daar komt "niet na te gaan" bij, dat nergens meetelt.

## De toetsset afschermen

De lijst staat niet in deze repository, en geen opdracht, issue of PR noemt een site eruit. Nu houdt alleen hun opdracht agents bij die sites weg (`neverOpen`), en dat ging op 10 oktober 2026 een keer mis ([iteraties.md](../iteraties.md)). Voor de eerste toetsrun is een technische grens nodig: de netwerktoegang van agents die bouwen staat die adressen niet toe, op een plek waar de agent zelf niet bij kan. Die grens is er nog niet, zie [#177](https://github.com/NederlandseDigitaleDienst/loep/issues/177). De site die toen is geopend, krijgt een aantekening, en de uitkomst staat er ook zonder die site.

## Wat dit niet laat zien

- Of de ernst van een bevinding klopt, en of het advies werkt.
- Hoe loep het doet achter een inlog, tenzij een van de sites er een heeft.
- Of een criterium dat de onderzoeker en loep allebei goedkeuren echt voldoet.
- Iets over een versie na de gemeten tag die een uitkomst verandert.

## Vast te stellen

1. De vijf drempels en de aantallen die nodig zijn.
2. Acht sites, of een ander aantal, en het budget.
3. Wie de leider is, en wie de onderzoekers en beoordelaars vraagt en betaalt.
4. Of de eigenaren van nieuwe sites vooraf toestemming geven, en of ze de uitkomst van hun site krijgen.
