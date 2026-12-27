# Meting met agents op de lastige testsite, 25 december 2026

De vraag was hoe vaak loep iets afkeurt wat goed is. Vennewaard heeft 49 plekken die fout lijken en aan de norm voldoen. Op Hollerwoude staan 46 van die gevallen echt fout. Agents oordeelden blind, met de gewone opdrachten van loep: een rondgang per paginatype, een beoordelaar per criterium en daarna een verifieerder die elke bevinding opnieuw maakt.

Gemeten is in een cloudcontainer met alleen Chromium, zonder whisper, WebKit, Firefox en VoiceOver. Het model van de agents was Claude Opus 5.6.

## Opzet

- **Eerste ronde.** Commit `cad3a99e`, de 27 criteria waar gevallen onder vallen, op beide sites. 54 beoordelaars en 54 verifieerders.
- **Tweede ronde.** Na de herstellen, met een nieuwe veegronde (stempel 28). Elf criteria per site: de zes met een bevinding op Vennewaard, de vier waarvan de testsite was aangepast, en 1.4.3 omdat de contrastmeting veranderde. 22 beoordelaars en 22 verifieerders, samen met de rondgangen ongeveer 12 miljoen tokens.
- **Apart gehouden.** Negen criteria zijn vóór de eerste meting door een hash gekozen: 1.3.3, 1.4.1, 1.4.3, 2.1.1, 2.4.3, 2.4.4, 2.5.2, 2.5.8 en 3.1.1. Op de procedures daarvan is niet bijgesteld. Van 1.4.3 veranderde wel de meting, naar aanleiding van een andere site, en van 2.4.3 en 2.5.8 de testsite.
- **Afscherming.** De agents kregen een kopie van loep zonder de testsites, de sleutel en de tests, en runs met een neutrale naam.

## Uitkomst

| | Eerste ronde | Tweede ronde |
|---|---|---|
| Criteria per site | 27 | 11 |
| Vennewaard: bevindingen na verificatie | 7 | 3 |
| waarvan onterecht | 1 (1.3.1) | 1 (2.5.8) |
| waarvan een echt gebrek van de testsite | 6 | 2 |
| Hollerwoude: gebreken uit de sleutel gevonden | 43 van 46 | 26 van 26 |

In dezelfde elf criteria vond de eerste ronde 24 van de 26 gebreken. De twee andere waren fouten in de sleutel, die zijn hersteld. Geen herstel liet dus een echt gebrek vallen.

Los gemeld, de criteria waarop niet is bijgesteld:

| | Eerste ronde (9 criteria) | Tweede ronde (1.4.3, 2.4.3, 2.5.8) |
|---|---|---|
| Vennewaard: bevindingen | 0 | 2, waarvan 1 onterecht |
| Hollerwoude: gebreken gevonden | 11 van 13 | 5 van 5 |

Op de criteria waarop wel is bijgesteld, stond er in de tweede ronde geen onterechte bevinding meer op Vennewaard. Een beoordelaar schreef er nog één op, bij 4.1.2, en de verifieerder liet die vervallen.

Vennewaard kreeg in de eerste ronde bij 15 van de 27 criteria "kan niet bepalen", in de tweede bij 6 van de 11. Dat komt bijna steeds door één onderdeel: de voorleesdienst op de pagina met de film laadt niet, omdat loep het verzoek met POST tegenhoudt dat die dienst zelf doet.

## De bevindingen op Vennewaard en hun oorzaak

| Criterium | Bevinding | Oordeel | Oorzaak en herstel |
|---|---|---|---|
| 1.3.1 | Losse links in alinea's zijn geen lijst | onterecht | Procedure: "een rij links" was niet begrensd. Nu staat er wanneer de opmaak links als reeks toont. |
| 1.1.1 | De naam van de kaart noemt twee zwemplekken, ook als die laag uit staat | terecht (F20) | Testsite hersteld |
| 1.4.10 | De toelichting loopt op 320 pixels buiten beeld | terecht | Testsite hersteld |
| 1.4.10 | De laatste menulink is in een laag venster niet te bereiken | terecht | Testsite hersteld |
| 2.4.11 | Het open menu ligt over links met focus | terecht | Testsite hersteld. De procedure sprak zichzelf hier tegen en is gelijkgetrokken met noot 2 van het criterium. |
| 4.1.2 | De knop voor het voorbeeld zegt niet of het open is | terecht | Testsite hersteld |
| 4.1.3 | De fout bij het e-mailadres wordt niet voorgelezen | terecht | Testsite hersteld |
| 2.4.3 (ronde 2) | De focus loopt het open filterpaneel uit, onder het donkere vlak | terecht | Testsite hersteld, daarna niet opnieuw met agents gemeten |
| 2.4.7 (ronde 2) | In het smalle menu wordt de focusrand afgekapt tot één lijn | terecht | Testsite hersteld, daarna niet opnieuw met agents gemeten |
| 2.5.8 (ronde 2) | Een doel dat half onder een geopend menu ligt, is te klein | onterecht | Procedure: ze noemt alleen doelen die helemaal bedekt zijn. Volgens de toelichting van W3C geldt de eis niet voor doelen zolang inhoud die de bezoeker zelf opende ze bedekt. Niet hersteld, want dit criterium is apart gehouden. Dezelfde bevinding stond op Hollerwoude. |

`test/hard-pages.test.ts` bewaakt de acht herstellen van de testsite.

## Fouten in de sleutel van Hollerwoude

- 2.4.3-melding: de cookiemelding stond onder de voettekst. De focus die naar de voettekst sprong, sloeg dus niets over.
- 2.5.8-stappen: naast de kleine links stond op dezelfde pagina een grotere met hetzelfde doel, en dan geldt de uitzondering.

De derde misser, 1.2.2-ondertitels, vraagt whisper. Die ontbrak in de container.

## Wat dit niet zegt

- De aantallen zijn klein, en elke ronde is één keer gedraaid. Eén bevinding meer of minder is geen verschil.
- De eerste ronde keurde 2.4.3, 2.4.7 en 2.5.8 op Vennewaard niet af, terwijl die drie plekken er toen ook al stonden. Beoordelaars verschillen dus van keer tot keer.
- Of een bevinding terecht is, besliste degene die loep ook herstelde. Er was geen tweede vergelijker.
- 1.4.10 kreeg na de tweede veegronde nog een regel over scrollen in een ingesloten venster (versie 15). De beoordelaars werkten al met die versie.
- De poort had in beide rondes zeven gaten voor de verkenner. Die zijn als beperking doorgegeven, zonder verkenner.
- Van de agents is niet nagegaan welke bestanden ze lazen, want hun logboeken blijven niet bewaard. Twee verifieerders in de eerste ronde en één beoordelaar in de tweede meldden zelf dat ze een meetbestand van hun eigen run lazen dat de opdracht niet noemt.
- Tijdens de rondgang overschreven agents elkaars bewaarde toestand `rondgang-menu`, omdat de opdracht iedereen dezelfde naam laat gebruiken. Open.
