# Loep naast onderzoeken van deskundigen

Voorbeeld met verzonnen gegevens: zes sites die niet bestaan, om te laten zien hoe een uitkomst eruitziet. Geen enkel getal hieronder zegt iets over loep.

Gemaakt met loep 9.9.9, commit 0000000, model verzonnen-model.

## Drempels

De drempels zijn een voorstel en nog niet vastgesteld. Tegen het voorstel: 1 van de 5 drempels niet gehaald. Voor 1.0.0 telt dit niet mee.

| Maat | Gemeten | 95%-interval | Drempel | Uitkomst |
|---|---|---|---|---|
| Onterecht "voldoet": criteria die de deskundige afkeurt en die loep goedkeurt of niet van toepassing noemt | 4,3% | 1,1% tot 15,7% | bovengrens hooguit 10%, bij minstens 5 sites en 80 criteria | niet gehaald |
| Criteria die de deskundige afkeurt en die loep openlaat | 4,3% | 1,7% tot 10,7% | bovengrens hooguit 25%, bij minstens 5 sites en 80 criteria | gehaald |
| Bevindingen van loep die onterecht zijn, blind beoordeeld | 10,4% | 6,9% tot 15,3% | bovengrens hooguit 20%, bij minstens 5 sites en 100 bevindingen | gehaald |
| Bevindingen van de deskundige die loep vindt | 65,3% | 57,9% tot 72% | ondergrens minstens 50%, bij minstens 5 sites en 100 bevindingen | gehaald |
| Criteria met dezelfde uitkomst (afgekeurd of niet) in twee runs | 99,1% | 96,5% tot 99,8% | ondergrens minstens 90%, bij minstens 3 sites en 150 criteria | gehaald |

## Alle maten

| Maat | Aantal | Sites | Aandeel | 95%-interval | Telt als |
|---|---|---|---|---|---|
| Onterecht "voldoet": criteria die de deskundige afkeurt en die loep goedkeurt of niet van toepassing noemt | 4 van 92 | 6 | 4,3% | 1,1% tot 15,7% | 39 |
| Van wat loep "voldoet" of "niet van toepassing" noemt: door de deskundige afgekeurd | 4 van 236 | 6 | 1,7% | 0,5% tot 5,8% | 124 |
| Criteria die de deskundige afkeurt en die loep openlaat | 4 van 92 | 6 | 4,3% | 1,7% tot 10,7% | 92 |
| Bevindingen van de deskundige die loep vindt | 111 van 170 | 6 | 65,3% | 57,9% tot 72% | 170 |
| Bevindingen van loep die onterecht zijn, blind beoordeeld | 23 van 221 | 6 | 10,4% | 6,9% tot 15,3% | 205 |
| Bevindingen van loep die terecht zijn, blind beoordeeld | 173 van 221 | 6 | 78% | 71,9% tot 83,1% | 205 |
| Bevindingen van de deskundige die loep mist en die blind beoordeeld terecht zijn | 59 van 59 | 6 | 100% | 93,9% tot 100% | 59 |
| Criteria met dezelfde uitkomst (afgekeurd of niet) in twee runs | 327 van 330 | 6 | 99,1% | 96,5% tot 99,8% | 193 |
| Bevindingen van de deskundige die loep in beide runs vindt, van die het in minstens één run vindt | 111 van 111 | 6 | 100% | 96,7% tot 100% | 111 |

"Telt als" is het aantal onafhankelijke criteria of bevindingen waarmee het interval rekent. Het is lager dan het aantal als sites onderling verschillen of als van een site een steekproef is beoordeeld. Met één site zegt een interval niets over andere sites.

## Kruistabel per criterium

| Loep | Deskundige: afgekeurd | Deskundige: niet afgekeurd |
|---|---|---|
| Voldoet niet | 84 | 6 |
| Voldoet | 4 | 112 |
| Niet van toepassing | 0 | 120 |
| Open | 4 | 0 |

Een criterium dat alleen loep afkeurt, is geen bewezen fout: een onderzoek noemt voorbeelden en is niet uitputtend. Of zo'n afkeuring klopt, zegt de blinde beoordeling hieronder.

Per criterium, in aantallen sites. Een criterium dat geen van beide ergens afkeurde, staat er niet in.

| Criterium | Beide afgekeurd | Loep onterecht "voldoet" | Loep open | Alleen loep |
|---|---|---|---|---|
| 1.1.1 | 6 | 0 | 0 | 0 |
| 1.3.1 | 6 | 0 | 0 | 0 |
| 1.3.5 | 5 | 0 | 1 | 0 |
| 1.4.1 | 6 | 0 | 0 | 0 |
| 1.4.3 | 5 | 0 | 1 | 0 |
| 1.4.4 | 5 | 1 | 0 | 0 |
| 1.4.10 | 5 | 1 | 0 | 0 |
| 1.4.11 | 6 | 0 | 0 | 0 |
| 2.1.1 | 6 | 0 | 0 | 0 |
| 2.4.3 | 4 | 1 | 1 | 0 |
| 2.4.4 | 5 | 1 | 0 | 0 |
| 2.4.6 | 6 | 0 | 0 | 0 |
| 2.4.7 | 5 | 0 | 0 | 0 |
| 2.4.11 | 0 | 0 | 0 | 2 |
| 2.5.8 | 0 | 0 | 0 | 4 |
| 3.1.2 | 5 | 0 | 0 | 0 |
| 3.3.1 | 3 | 0 | 1 | 0 |
| 3.3.2 | 3 | 0 | 0 | 0 |
| 4.1.2 | 2 | 0 | 0 | 0 |
| 4.1.3 | 1 | 0 | 0 | 0 |

## Per site

| Site | Onterecht "voldoet" | Open | Gevonden | Loep onterecht | Loep terecht | Zelfde uitkomst in twee runs |
|---|---|---|---|---|---|---|
| V1 | 0 van 16 | 1 van 16 | 21 van 30 | 3 van 40 | 32 van 40 | 54 van 55 |
| V2 | 2 van 14 | 0 van 14 | 14 van 24 | 6 van 40 | 28 van 40 | 55 van 55 |
| V3 | 0 van 18 | 2 van 18 | 27 van 41 | 3 van 40 | 33 van 40 | 53 van 55 |
| V4 | 2 van 15 | 0 van 15 | 16 van 22 | 2 van 31 | 26 van 31 | 55 van 55 |
| V5 | 0 van 17 | 0 van 17 | 20 van 35 | 5 van 40 | 30 van 40 | 55 van 55 |
| V6 | 0 van 12 | 1 van 12 | 13 van 18 | 4 van 30 | 24 van 30 | 55 van 55 |

- V1, omgeslagen tussen de twee runs: 1.4.11.
- V3, omgeslagen tussen de twee runs: 2.4.6, 3.3.1.

## Blinde beoordeling

| Oordeel | Bevindingen van loep | Bevindingen van de deskundige die loep miste |
|---|---|---|
| Terecht | 173 | 59 |
| Discutabel | 25 | 0 |
| Onterecht | 23 | 0 |
| Niet na te gaan | 0 | 0 |

Geven twee beoordelaars een verschillend oordeel, dan telt het oordeel dat het minst gunstig is voor loep: bij een bevinding van loep het strengste, bij een gemiste bevinding het mildste. Bij 263 van de 280 bevindingen gaven ze hetzelfde antwoord (93,9%).

Blind of niet: de beoordelaars raadden de herkomst 156 van de 290 keer goed (53,8%) en hadden 270 keer geen idee. Wie steeds de grootste groep noemt, scoort 73,8%. Ligt het aandeel goed daar duidelijk boven, dan was de herkomst te zien en is de precisie met die kanttekening te lezen.
