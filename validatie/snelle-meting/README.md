# De snelle meting teruggerekend op afgeronde onderzoeken

Soort: meting, gedaan op 15 november 2026. Ze wordt herhaald als `quick` een signaal erbij krijgt.

De vraag: als `quick` een criterium aanwijst, keurt een volledig onderzoek het dan ook af, en hoeveel van de afkeuringen van een onderzoek wijst `quick` aan?

## Hoe

Een afgerond onderzoek bevat alles wat `quick` zou meten: de veegronde legt per pagina de uitkomsten van de regelsets vast, en of er bij 320 pixels breed en bij 200 procent zoom inhoud buiten beeld valt. Daaruit is per onderzoek en per criterium afgeleid of `quick` het had aangewezen. Dat is gelegd naast de einduitkomst van het onderzoek.

Gebruikt is de laatste run van elk van 12 sites van Nederlandse overheden, onderzocht tussen 10 oktober en 14 november 2026 met loep 0.0.1 tot en met 0.30.0. Samen 226 afgekeurde criteria. De runs en de namen van de sites staan niet in deze repository.

## Uitkomst

| Signalen | Aangewezen | Terecht | Van de 226 afkeuringen gevonden |
|---|---|---|---|
| Regelsets | 46 | 39 (85%) | 17% |
| Regelsets, reflow en zoom | 65 | 54 (83%) | 24% |

Per proef, over alle 28 runs van die 12 sites: reflow wees 1.4.10 26 keer aan, 21 keer terecht, en miste geen enkele afkeuring van 1.4.10. Zoom wees 1.4.4 17 keer aan, 12 keer terecht, en miste er 7.

Drie kwart van wat een onderzoek afkeurt, komt dus niet uit deze meting. Dat zijn vooral criteria waar iemand moet kijken of iets klopt: tekstalternatieven, koppen, linkteksten, zichtbare focus, statusmeldingen.

## Wat dit niet zegt

- De veegronde van deze onderzoeken draaide twee regelsets op elke pagina (axe-core en Alfa). `quick` draait er vier. Het echte cijfer kan dus iets hoger liggen; gemeten is dat niet.
- In een onderzoek zijn reflow en zoom gemeten nadat een cookiemelding was gesloten. `quick` sluit haar niet.
- Twaalf sites is weinig, en een deel deelt een huisstijl of een leverancier.
- De einduitkomst van een onderzoek van loep is zelf niet tegen deskundigen gevalideerd ([PLAN.md](../../PLAN.md)).

## De vaste lijst als meetlat

Sites vallen grotendeels op dezelfde criteria. Wie zonder te meten de criteria noemt die op 40 procent of meer van de andere sites zijn afgekeurd, heeft in 68 procent van de gevallen gelijk en vindt 81 procent van de afkeuringen. Dat is als voorspelling van een onderzoek beter dan elke meting zonder taalmodel die is geprobeerd, en het zegt niets over de site. Daarom staat zo'n lijst niet in de samenvatting van `quick`.

Het is wel de meetlat voor een nieuw signaal: het is de moeite waard als het voor een site iets zegt wat de vaste lijst niet zegt, zoals een plek of een criterium dat hier juist niet misgaat.

Geprobeerd en nog niet ingebouwd, met het aandeel terechte aanwijzingen op dezelfde 12 sites: een afwijkende koppenstructuur voor 1.3.1 en 2.4.6 (22 van 24), het contrast van bedieningselementen voor 1.4.11 (10 van 12) en een tekstalternatief in een andere taal voor 3.1.2 (8 van 11). Die cijfers zijn gekozen en getoetst op dezelfde sites en vallen op andere sites lager uit.

## Ingebouwde gebreken van de testsite

De terugrekening hierboven meet tegen een onderzoek. Voor een poort telt iets anders: maakt een release iets stuk, slaat de vergelijking dan aan? De testsite heeft een sleutel met 79 gebreken die met opzet zijn ingebouwd, en een schone tweeling met dezelfde paden. De schone tweeling is gemeten als basislijn, daarna de variant met gebreken ertegen, op 15 pagina's. `just quick-key <run>` telt per gebrek of de vergelijking zijn criterium als slechter meldt op een van zijn pagina's.

| | Regelsets, reflow en zoom, elke melding telt | Met de proeven erbij, elke melding telt (`--strict`) | Met de proeven erbij, alleen sterke gronden (standaard) |
|---|---|---|---|
| Alle gebreken | 31 van 79 | 41 van 79 | 33 van 79 |
| Meetbaar met een instrument | 22 van 41 | 31 van 41 | 26 van 41 |
| Vraagt kijken | 6 van 18 | 6 van 18 | 4 van 18 |
| Vraagt een handeling | 3 van 20 | 4 van 20 | 3 van 20 |
| In de begintoestand van de pagina | 23 van 50 | 27 van 50 | 22 van 50 |
| Gemeld waar de sleutel geen gebrek heeft | 5 | 5 | 3 |
| Duur voor 15 pagina's | ongeveer 2 minuten | 3 tot 4,5 minuten | 3 tot 4,5 minuten |

De standaard telt alleen een sterke grond: twee of meer regelsets keuren de plek af, of een proef van loep ziet het. Dat kost 8 gebreken tegenover elke melding laten tellen. Zeven daarvan ziet maar één regelset; het achtste is tekstafstand, waarvan de proef een zwakke aanwijzing is geworden (zie Herhaalbaarheid). Waarom dat de standaard is: een regel van één regelset die elke link afkeurt, keurt ook de link af die een release toevoegt, en dan is er niets stuk. Op een echte site kwamen zo 1618 plekken van één regelset.

De proeven die erbij kwamen: tekstafstand, de volgorde van de code tegenover het scherm, geluid dat vanzelf start, een wandeling met Tab, en dubbele paginatitels. Op de schone tweeling meldden ze samen één plek, op de variant met gebreken 159. Welk criterium bij welke proef hoort, is gekozen met deze sleutel ernaast. Op echte sites zijn deze proeven niet teruggerekend: de cijfers bovenaan dit bestand gaan alleen over de regelsets, reflow en zoom.

De sleutel noemt alleen wat met opzet fout is gemaakt, dus een melding waar ze geen gebrek heeft hoeft geen valse melding te zijn; nagelopen zijn ze niet.

De telling is grover dan het gebrek: een ander gebrek onder hetzelfde criterium op dezelfde pagina telt ook. Van wat een instrument kan meten, mist de poort nog `autocomplete` (1.3.5), de rand van een veld (1.4.11), een bedieningselement dat Tab niet bereikt (2.1.1), sneltoetsen (2.1.4), een blok dat vanzelf wisselt (2.2.2) en de volgorde van het menu over pagina's (3.2.3). Wat een handeling vraagt, zoals een menu openen of een formulier invullen, ziet ze bijna niet.

Vergelijken per element in plaats van per telling ving, vóór de nieuwe proeven, één gebrek meer (31 tegen 30). De winst zit in een geval dat de tweeling niet heeft: één gebrek hersteld en een ander erbij op dezelfde pagina, onder dezelfde regel. Dat geval is door tests gedekt, niet op een site gemeten.

Op de schone tweeling keurde één regelset (QualWeb, twee regels over toetsenbord en focus) ruim 400 links af die de andere drie niet afkeuren. In de samenvatting staat dat als één regel onder "Alleen volgens één meetprogramma", en in een vergelijking houdt het niets tegen.

## Herhaalbaarheid

Een poort in een pipeline mag niet op toeval falen.

**Op de testsite.** De variant met gebreken is twee keer gemeten op 15 pagina's, met alle proeven, en de tweede meting is tegen de eerste gehouden: geen plek erbij en geen plek minder, exitcode 0. De schone tweeling als basislijn en de variant met gebreken op dezelfde paden gaf exitcode 1.

**Op een echte site.** Tien pagina's van een documentatiesite van de overheid zijn op 15 november 2026 zeven keer gemeten, in twee reeksen, steeds tegen de eerste meting van de reeks. Een meting duurde ongeveer zes minuten, een halve minuut per pagina, en alle tien pagina's werden elke keer gemeten.

Over 2131 plekken en ruim 1200 tellingen verschilde tussen de metingen steeds hetzelfde: de proef voor tekstafstand zag op één of twee pagina's een menuknop wegvallen in de ene meting en niet in de andere. In de eerste reeks viel dat toevallig goed uit. In de tweede gaf het twee keer exitcode 1 op een site waar niets was veranderd. De tweede meting ter bevestiging hielp niet: binnen één sessie kwam de melding beide keren terug.

De oorzaak zit in het instrument. Het wacht een vaste kwart seconde nadat het de afstanden zet, en een menu dat zichzelf opnieuw indeelt, is dan niet altijd klaar. Dat geldt ook voor een onderzoek, waar een agent dezelfde meting doet. De proef is daarom in `quick` een zwakke aanwijzing: ze staat in de samenvatting en houdt niets tegen. Met de vergelijking zoals ze nu is, opnieuw gerekend op de bewaarde metingen van de tweede reeks, geven beide exitcode 0. Een meting met de definitieve code op die site is er niet.

Geen andere proef en geen regelset gaf over de zeven metingen een verschil. Zeven metingen van één site op één middag zeggen niets over een site waarvan de inhoud tussen twee releases verandert.

Wat de samenvatting van die site liet zien: geen enkel criterium waar twee regelsets het eens zijn, op 19 tellingen na die een proef van loep gaf. Wat één regelset alleen afkeurt: QualWeb 1618 plekken onder tien criteria, Alfa 500 onder één, IBM 13. De proef voor volgorde meldt op elke pagina hetzelfde onderdeel van de kop. Of dat gebreken zijn, is niet nagelopen.

## Een afgerond onderzoek als poort

Soort: meting op de testsite, gedaan op 24 december 2026. `just gate-key <map> --quick` doet haar opnieuw en duurt ongeveer drie kwartier.

`quick --from <onderzoek>` speelt de waarnemingen onder de oordelen van een onderzoek opnieuw af. Een onderzoek door agents staat niet in deze repository, dus het script bootst er een na op de schone tweeling: op 13 pagina's doet het volgens een vaste regel de metingen die een beoordelaar doet, 543 stuks, en zet ze als goedgekeurd onder het criterium waar ze iets over zeggen. Die regel kijkt niet in de sleutel. Daarna is het onderzoek twee keer afgespeeld, met vier sessies tegelijk.

| Afgespeeld op | Metingen | Gelijk | Anders | Niet meer te meten | Houdt tegen | Duur |
|---|---|---|---|---|---|---|
| De schone tweeling zelf | 542 | 542 | 0 | 0 | 0 | 9 minuten |
| De variant met gebreken | 542 | 295 | 122 | 125 | 211 | 15 minuten |

De sleutel heeft 96 gebreken, waarvan 87 op een van de 13 pagina's. Geteld is zoals bij `just quick-key`: een gebrek is gevangen als zijn criterium op een van zijn pagina's gemeld is.

| | Gevangen van de 87 |
|---|---|
| Poort, alleen wat slechter uitviel | 46 |
| Poort, standaard | 48 |
| Poort, met `--strict` | 53 |
| Gewoon `quick` op dezelfde pagina's | 35 |
| Gewoon `quick` en de poort samen | 54 |

De poort ving 19 gebreken die gewoon `quick` niet ving. Dat zijn vooral gebreken die een handeling vragen of een blik op één element: een melding die een schermlezer niet hoort (4.1.3), een kaart of vinkje dat alleen met de muis werkt (2.1.1), een kop die een gewone alinea werd (1.3.1). Gewoon `quick` ving er 6 die de poort niet ving. De twee vullen elkaar dus aan, en daarom raden de documenten aan om ze allebei te draaien.

Na deze meting is één regel toegevoegd: een pagina die niet meer zegt in welke taal ze is, is slechter. Toegepast op de bewaarde waarnemingen komt daar één gebrek bij (3.1.1), en op de schone tweeling geen melding. In de tabellen is dat niet verwerkt.

Wat dit niet zegt:

- **De ruis op een echte site is niet gemeten.** De testsite verandert niet tussen twee metingen. Een site met nieuws, een teller of een advertentie geeft verschillen waar niets stuk is. `--only` en `--baseline` zijn daarvoor bedoeld, maar hoe vaak ze nodig zijn is onbekend.
- **De variant met gebreken is geen gewone release.** Op elke pagina is iets anders, en 112 van de 125 metingen die niet meer konden, misten hun element. Op een site die bij een release een nieuw ontwerp krijgt, gaat het net zo: dan zegt de poort vooral dat het onderzoek niet meer past.
- **De telling is grof.** Een ander gebrek onder hetzelfde criterium op dezelfde pagina telt ook als vangst.
- **De nagebootste metingen zijn niet die van een agent.** Een agent meet minder plekken en kiest ze door te kijken.

In een eerdere ronde liep op de schone tweeling één van de 542 metingen vast. De tweede meting ter bevestiging gaf daar gelijk, dus ze hield niets tegen, maar ze kostte zes minuten. Een meting wordt sindsdien na drie minuten afgebroken.

## Wat de test bewaakt

`toolbox/test/quick-testsite.test.ts` draait `quick` in de volledige controle met een echte browser op drie pagina's van beide tweelingen. Elke proef moet het gebrek vinden dat ervoor is ingebouwd, de proeven moeten op de schone tweeling zwijgen, en er mag niets verstuurd zijn. De telling op de sleutel zit daar niet in: die vraagt 15 pagina's van beide tweelingen en duurt acht minuten. Wie een proef wijzigt, draait `just quick-key` met de hand.

`toolbox/test/quick-from.test.ts` doet hetzelfde voor de poort, met een klein verzegeld onderzoek: gelijk op dezelfde site, slechter op de variant met gebreken, niet meer te meten als een pagina of plek weg is, en het zegel van het onderzoek moet daarna nog kloppen.
