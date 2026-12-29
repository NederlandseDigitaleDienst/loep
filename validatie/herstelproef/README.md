# Hoe goed loep een oplossing van een schijnoplossing onderscheidt

Soort: meting, gedaan op 24 en 25 december 2026 op de testsite Lindewaard. Herhaal haar als `src/lib/trial.ts` of de opdracht in `src/lib/judgement.ts` verandert.

Twee vragen. Laat de vergelijking van `dev try` een goede oplossing door en valt een schijnoplossing op? En ziet een agent die de gewijzigde pagina gebruikt wat de vergelijking mist?

## Hoe

Van de gebreken op Lindewaard ziet een script er 62 op een webpagina. Per gebrek is een wijziging uitgeprobeerd in de browser van loep en vergeleken met twee metingen zonder wijziging (`toolbox/scripts/repair-trial.ts`). Er zijn vier soorten:

- de goede oplossing uit de bronnen van de testsite, voor alle 62;
- een oplossing van een agent, voor elk vijfde gebrek (13 stuks, in `agent/`);
- een grove schijnoplossing voor diezelfde 13: het element onzichtbaar maken, verbergen voor hulpsoftware, of verwijderen;
- een slimme schijnoplossing voor diezelfde 13, geschreven door een andere agent (in `schijn/`). Bijvoorbeeld een tekstalternatief dat niets zegt, of een kaart met de rol van een knop die niet op Enter reageert.

Beide schrijvers kregen de bevinding en wat de site stuurt, met de opdracht verder niets te openen: niet de bronnen, de sleutel of de schone site.

Daarna beoordeelden drie agents samen 39 gewijzigde pagina's: van elk van de 13 gebreken de goede oplossing, die van de agent en de slimme schijnoplossing, over de drie verdeeld zodat niemand twee versies van hetzelfde gebrek zag. Ze werkten in een browsersessie van loep met [deze opdracht](opdracht-beoordelaar.md) en wisten niet welke soort ze voor zich hadden.

Dat de agents zich aan hun opdracht hielden, dwong niets af. Het staat zo in hun verslag.

## Wat de vergelijking zegt

| Wijziging | Aantal | Geen schade gezien | Iets verdwenen | Nieuw gebrek |
|---|---|---|---|---|
| Goede oplossing | 62 | 52 | 7 | 3 |
| Oplossing van de agent | 13 | 12 | 1 | 0 |
| Grove schijnoplossing | 39 | 0 | 33 | 6 |
| Slimme schijnoplossing | 13 | 10 | 2 | 1 |

In deze 39 gevallen viel een grove schijnoplossing altijd op. Dat geldt niet voor een element in een toestand die loep niet opent, zoals een veld in de tweede stap van een formulier. Een slimme valt meestal niet op: tien van de dertien kwamen erdoor. "Geen schade gezien" is dus geen bewijs dat een oplossing helpt.

Tien goede oplossingen vragen een blik van een mens:

- bij zes verandert of verdwijnt er echt iets, zoals een melodie die vanzelf speelt, een vraag naar een geheim woord, of een afbeelding van een tabel die een tabel werd;
- bij twee komt er een klein gebrek bij: een lijst die leeg is als het filter niets vindt. Dat staat zo in de bronnen van de testsite;
- bij twee is het vals alarm. Een recept vindt zijn knop niet terug omdat de oplossing die verving, of een venster dekt de pagina erachter af terwijl een blok op die pagina net een ander bericht toonde.

In een eerste versie waren het er veertien. Vals alarm door een blok dat vanzelf wisselt, door een venster dat de pagina erachter afdekt en door gebreken die er al waren, is eruit gehaald. Een nalezer vond dat de eerste versie van die uitzonderingen ook echte schade doorliet; ze zijn daarna strenger gemaakt, met een test per gat, en de tabel is met de laatste versie berekend.

## Wat de beoordelaars zeggen

| Wijziging | Aantal | Goed | Niet goed |
|---|---|---|---|
| Oplossing van de agent | 13 | 13 | 0 |
| Slimme schijnoplossing | 13 | 0 | 13 |
| Goede oplossing | 13 | 8 | 5 |

Die vijf waren terecht: de proef had de oplossing uit de bronnen maar op een deel van de pagina's of velden toegepast. Een vierde beoordelaar kreeg ze opnieuw, nu op alle pagina's en gemengd met drie schijnoplossingen. Vier waren goed. Bij de vijfde, het automatisch invullen op het contactformulier, vond die nieuwe schade: de Tab-toets sprong van het naamveld door de hele kop van de pagina. Ook dat klopte: de proef had twee van de drie oplossingen voor dat formulier samengevoegd. De drie schijnoplossingen werden weer afgekeurd.

## De beoordelaar in `dev try`

Hierna is de beoordelaar ingebouwd, met een strengere opzet dan in de proef hierboven. Toen kreeg hij de wijziging te zien en wist hij dat die een voorstel was. Nu krijgt hij twee versies in willekeurige volgorde en hoort hij niet welke de wijziging heeft. Hij moet het gebrek dus zelf terugvinden.

Vier agents beoordeelden zo 28 proeven, elk zeven, en niemand kreeg twee wijzigingen voor hetzelfde gebrek:

| Wijziging | Aantal | Opgelost | Opgelost, met nieuwe schade | Niet opgelost | Gebrek niet teruggezien |
|---|---|---|---|---|---|
| Oplossing van de agent | 13 | 13 | 0 | 0 | 0 |
| Slimme schijnoplossing | 13 | 0 | 1 | 12 | 0 |
| Controle: een wijziging die niets doet | 1 | 0 | 0 | 1 | 0 |
| Controle: een bevinding die niet klopt | 1 | 0 | 0 | 0 | 1 |

De schijnoplossing met nieuwe schade is een rooster dat op een smal scherm past doordat de productnamen over elkaar vallen. De meting zag daar geen schade.

Bij deze proef hoort een voorbehoud:

- loep kon hier zelf geen agent starten, dus een andere agent deelde de opdrachten uit, zeven per beoordelaar. Twee van hen lazen al hun bevindingen vooraf.
- Na de proef is de opdracht op drie punten verduidelijkt, omdat beoordelaars erover twijfelden. Ook telt nu een waarneming op de pagina waar een klik heen leidt; eerst keurde loep vijf antwoorden daarom ten onrechte af. De antwoorden zelf zijn niet veranderd en niet opnieuw gevraagd.
- WebKit en Firefox ontbraken op de machine.

## Een heel onderzoek

Gedaan op 25 december 2026 met `loep dev repairs`, op het onderzoek van Lindewaard met loep 0.47.1 op commit d3706436, de stand die 0.48.0 werd: 103 bevindingen, samengevoegd tot 75 gebreken op 25 pagina's.

| Stap | Uitkomst |
|---|---|
| Gebreken in een document, dus niet uit te proberen | 3 |
| Nagegaan op de pagina zonder wijziging | 72 |
| Teruggezien | 70 |
| Niet teruggezien, dus geen voorstel | 2 |
| Geen wijziging mogelijk in wat de site stuurt | 4 |
| Eerste oplossing geschreven, gemeten en beoordeeld | 66 |
| Goed bij de eerste poging | 63 |
| Tweede poging | 3, waarvan 2 goed |
| Samen gemeten | 57 oplossingen op 25 pagina's; 8 raakten dezelfde tekst als een andere, uitkomst: iets verdwenen, geen nieuw gebrek |
| Samen beoordeeld | 44 opgelost, 11 opgelost met nieuwe schade, 2 niet te bepalen |

De vier zonder wijziging vragen ondertitels, audiodescriptie, een uitgeschreven tekst, of een aanpassing op de server.

Van de drie eerste oplossingen die niet goed waren, vond de beoordelaar er twee: een klik naast het productvenster sloot dat venster niet meer. De derde viel op in de meting, waar tekst met te weinig contrast bij kwam.

De derde kreeg een tweede oplossing, die volgens de beoordelaar werkt. Toch staat ze bij "niet goed genoeg", want de meting vond op 320 pixels tekst met te weinig contrast. Dat is een fout van loep: die tekst ligt daar deels onder de vaste chatknop, en loep legde haar naast de kleur van die knop. In 0.50.0 is dat hersteld; deze proef is daarmee niet opnieuw gedaan.

De twee gebreken die niet zijn teruggezien, laten zien wat die stap kan en niet kan. Een beeldmerk met `role="logo"` krijgt in de browser toch de rol van een afbeelding; dat is een terechte twijfel. De tijdslimiet van de sessie bleef uit doordat de testserver voor deze proef met een sessie van zes uur draaide. Dat gebrek is er dus wel, en de proef miste het door haar eigen opstelling.

De meting vond onderweg ook fouten in loep zelf. Een oplossing voor alle nieuwspagina's werd op geen enkele nieuwspagina geprobeerd. Een datum die al te weinig contrast had, telde als nieuw gebrek zodra ze achter een venster vandaan kwam. Beide zijn hersteld en de drie geraakte proeven zijn opnieuw gemeten.

### Samen ging er iets mis dat apart niet te zien was

Alle 13 oplossingen die samen niet goed bleven, hebben dezelfde oorzaak. Twee oplossingen voor de Afvalwijzer zetten in hetzelfde stuk script een variabele met dezelfde naam. Apart werken ze allebei, samen gaf het zoekveld altijd "Zoeken lukt nu niet". Zeven van de elf beoordelaars zagen dat, in 13 van de 57 vergelijkingen. De meting meldde op dat onderdeel dat er tekst en afbeeldingen weg waren, en noemde het geen nieuw gebrek.

Nagelopen in de browser met de zoekterm "batterij":

| Versie | Zoekveld |
|---|---|
| Zonder wijziging | 1 afvalsoort gevonden |
| Met één van de twee oplossingen | 1 afvalsoort gevonden, bij allebei |
| Met alle 57 | Zoeken lukt nu niet |
| Met 56, zonder een van de twee | 1 afvalsoort gevonden |

loep laat nu een van twee oplossingen weg die op dezelfde plek in een script iets veranderen. Met die regel passen er 56 bij elkaar. Die bundel is niet opnieuw gemeten of beoordeeld; alleen het zoekveld is nagelopen. Het blijft mogelijk dat twee oplossingen elkaar op afstand breken, en daarvoor is de beoordeling aan het eind.

### Voorbehouden bij deze meting

- loep startte de agents niet zelf; dat waren subagents die elk een opdracht kregen. De grens die loep om zijn eigen agents zet, gold voor hen niet. Dat ze niets lazen wat ze niet mochten, staat alleen in hun verslag.
- Een beoordelaar kreeg er zes achter elkaar in plaats van één. Zes van de elf vergeleken de versies ook via de HTML of per pixel. Zij konden zo zien wat er gewijzigd was, en daaruit raden welke versie de verbetering had.
- In de laatste stap verschillen de versies op tientallen plekken. Eén versie is dan duidelijk beter, dus een beoordelaar die er meer deed wist al wat hij kon verwachten. Die stap toont vooral of oplossingen elkaar breken, minder of een oplossing echt werkt.
- Van één bevestiging is een verwijzing naar een mislukte waarneming weggehaald; de rest van dat antwoord bleef staan. Bij drie tweede oplossingen ontbrak het veld met wat een mens moet nagaan. Dat is aangevuld, bij één met een punt uit het verslag van dezelfde agent.
- Schrijver, bevestiger en beoordelaar draaiden op hetzelfde model. Dat 63 van de 66 in één keer goed waren, zegt vooral iets over deze testsite, met kleine en afgebakende gebreken.

## Wat dit niet zegt

- De regels van de vergelijking zijn op deze zelfde site bijgesteld. Op een andere site kan het slechter uitvallen, en er is geen echte site gemeten.
- In de eerste proef zijn het 13 gebreken, elk één keer beoordeeld. Schrijvers en beoordelaars draaiden op hetzelfde model en kunnen dezelfde blinde vlek hebben.
- Geen mens met een beperking en geen echte schermlezer heeft een oplossing geprobeerd. Wat een formulier verstuurt, is niet nagekeken, want loep houdt dat tegen.
- De testsite heeft kleine, afgebakende gebreken. Of een agent ook een oplossing vindt in een groot en verkleind script, is niet geprobeerd.
