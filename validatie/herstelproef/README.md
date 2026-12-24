# Hoe goed loep een oplossing van een schijnoplossing onderscheidt

Soort: meting, gedaan op 24 december 2026 op de testsite Lindewaard. Herhaal haar als `src/lib/trial.ts` of de opdracht in `src/lib/judgement.ts` verandert.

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

## Wat dit niet zegt

- De regels van de vergelijking zijn op deze zelfde site bijgesteld. Op een andere site kan het slechter uitvallen, en er is geen echte site gemeten.
- Het zijn 13 gebreken, elk één keer beoordeeld. Schrijvers en beoordelaars draaiden op hetzelfde model en kunnen dezelfde blinde vlek hebben.
- Geen mens met een beperking en geen echte schermlezer heeft een oplossing geprobeerd. Wat een formulier verstuurt, is niet nagekeken, want loep houdt dat tegen.
- De testsite heeft kleine, afgebakende gebreken. Of een agent ook een oplossing vindt in een groot en verkleind script, is niet geprobeerd.
