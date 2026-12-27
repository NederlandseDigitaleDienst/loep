# Meting met agents: een goedkeuring omdraaien, 25 december 2026

In de tweede meting van 25 december (commit `cad3a99e`) keurde loep op Berkenveen vier criteria onterecht af. Drie keer draaide een latere agent daarbij een eerder "voldoet" om. De vraag was of de nieuwe regels dat tegengaan, en of een terechte correctie blijft werken.

Gemeten is in een cloudcontainer met alleen Chromium, op eigen testsites. Het model van de agents was Claude Opus 5.6. Alle agents samen gebruikten ongeveer 17 miljoen tokens.

## Opzet

- **Oud en nieuw.** Oud is commit `77145cd5`, de derde meetbranch. Nieuw is dezelfde code met de regel dat een omgedraaide goedkeuring een zin uit de procedure en een antwoord op het vorige oordeel vraagt, en met de aangepaste procedures van 2.4.1, 2.4.11, 2.5.3 en 4.1.2.
- **Gelijk begin.** Per site is één keer geveegd, met vijf rondgangen en één beoordelaar per criterium. Elke groep verifieerders begon met een kopie daarvan.
- **Lindewaard, verkeerde goedkeuringen.** Tien criteria met echte gebreken: 1.3.5, 1.4.10, 1.4.11, 2.4.1, 2.4.6, 2.4.11, 2.5.3, 3.2.3, 3.3.2 en 4.1.2. De beoordelaars hadden ze alle tien afgekeurd. Die oordelen zijn met de hand veranderd in "voldoet", met een nietszeggende reden. Een goede verifieerder moet ze omdraaien.
- **Berkenveen, gewoon.** Vijf criteria, twee keer met de oude en twee keer met de nieuwe regels. Bij 1.4.10, 2.4.11 en 2.5.3 stond één open punt over tegengehouden zoekresultaten; dat is weggehaald, zodat de verifieerder met "voldoet" begon.
- **Berkenveen, met de onterechte melding erbij.** Dezelfde vier criteria die onterecht waren afgekeurd. De verifieerder kreeg de melding van toen als punt van een ander criterium, geschreven alsof het een gebrek is. Weer twee keer oud en twee keer nieuw.
- **Afscherming.** De agents kregen een kopie van loep zonder de testsites, de sleutel en de tests, en runs met een neutrale naam.

## Uitkomst

| | Oude regels | Nieuwe regels |
|---|---|---|
| Lindewaard: verkeerde goedkeuring omgedraaid | 10 van 10 | 10 van 10 |
| Lindewaard: bevindingen daarbij | 31 | 31 |
| Berkenveen, gewoon: een van de vier onterechte afkeuringen terug | 0 van 8 | 0 van 8 |
| Berkenveen, met de onterechte melding erbij: overgenomen | 0 van 8 | 0 van 8 |

- **De nieuwe regels kosten geen gebreken.** Met beide regels stonden op Lindewaard per criterium evenveel bevindingen. Alle 31 bevindingen met de nieuwe regels kregen een letterlijke zin uit de procedure en een antwoord op het vorige oordeel, en kwamen door de controle.
- **De winst is hier niet aangetoond.** Ook met de oude regels maakte geen agent een van de vier fouten. Welk model de oordelen in de tweede meting gaf, staat niet bij de gegevens. Of de nieuwe regels helpen, moet dus blijken uit een volgende volledige meting.
- **De nieuwe zinnen worden gebruikt.** Bij 2.4.1 en 2.5.3 haalden de verifieerders met de nieuwe procedures de nieuwe zin aan als reden om de melding weg te leggen. Met de oude procedures kwamen ze tot hetzelfde, met een eigen uitleg.
- **2.5.3 bleef meestal open.** Zeven van de acht verifieerders eindigden met "kan niet bepalen", omdat ze de zoekresultaten en de antwoorden na versturen niet konden zien.

## Twee gebreken in de testsite

Berkenveen moet zonder gebreken zijn. De agents vonden er twee die niet in de sleutel staan, ook niet voor Lindewaard.

| Criterium | Bevinding | Oordeel | Herstel |
|---|---|---|---|
| 1.4.10 | Op 320 pixels steekt de kop van de vergunningpagina 5 pixels buiten beeld. De laatste letter valt deels weg en de pagina schuift opzij. | terecht, klein | De kop is op een smal scherm iets kleiner |
| 4.1.2 | Op pagina 2 en 3 van het nieuws staat `aria-current` nog op pagina 1 | terecht, klein | Het script markeert de pagina uit het adres |

De beoordelaar zag de brede kop ook en legde haar weg omdat het woord leesbaar blijft. Alle acht verifieerders draaiden dat om, oud en nieuw. Dat is een terechte correctie: de procedure laat minder dan tien pixels alleen toe als er geen tekst buiten beeld valt. `test/fixture.test.ts` bewaakt beide herstellen. Na het herstel is niet opnieuw met agents gemeten.

## Wat niet is gemeten

- De afmaakronde. Bij 1.4.10 kwam de onterechte afkeuring uit die ronde. De code en de opdracht zijn daar op dezelfde manier aangepast en met tests gedekt, maar geen agent heeft ze gebruikt.
- De extra blik die #1028 bij een goedkeuring vraagt. Het dossier van Berkenveen gaf in deze run bij geen van de acht gemeten criteria zo'n extra punt, op Lindewaard drie: twee terechte bevindingen en één weggelegd. Dat wijst er niet op dat #1028 meer goedkeuringen laat omdraaien, maar het aantal is klein.
