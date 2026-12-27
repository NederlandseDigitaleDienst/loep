# Een proef met NVDA

Soort: meting, gedaan op 25 december 2026. Een proef, geen onderdeel van een onderzoek: geen commando van loep gebruikt haar.

NVDA is een schermlezer voor Windows. loep hoort nu een nagebootste schermlezer (`speak`) en op een Mac VoiceOver ([../../docs/voiceover.md](../../docs/voiceover.md)). In [PLAN.md](../../PLAN.md) staat als open besluit of er een proef met NVDA komt op een Windows-machine van GitHub Actions. Deze map geeft de cijfers voor het besluit of loep er iets mee gaat doen. Dat besluit staat hier niet.

## Antwoord

Technisch kan het, en op deze testsite is het betrouwbaar. NVDA start op de machine van GitHub in 2 seconden en gaf in vier rondes op twee machines bij alle 64 metingen hetzelfde antwoord. Geen meting mislukte.

De winst zit bij meldingen en vensters. Bij gewoon lezen kwam NVDA bijna altijd uit op wat de nagebootste schermlezer en de toegankelijkheidsboom al zeiden. Bij meldingen zei NVDA iets wat de nagebootste lezer niet kan zeggen, en in twee gevallen zat die ernaast.

## Hoe

- **Machine:** `windows-2025` van GitHub Actions, met de Chrome die daarop staat. Twee machines, op elk twee rondes na elkaar. Elke ronde start NVDA en Chrome opnieuw.
- **NVDA:** 2026.3.3, de losse versie zonder installatie, met gecontroleerde hash en handtekening. Nederlands, zonder geluid (`silence`), en zonder vanzelf beginnen met voorlezen bij het openen van een pagina. Verder de instellingen waarmee het wordt geleverd.
- **Aansturen:** een kleine uitbreiding in NVDA zelf ([loep_speech.py](../../toolbox/nvda/loep_speech.py)) schrijft op wat NVDA gaat zeggen en geeft toetsen door zoals NVDA ze van een toetsenbord krijgt. Er zit geen pakket van een derde tussen.
- **Lezen:** elke pagina van boven naar beneden met pijl-omlaag. Daarna de gevallen met een handeling: met de sneltoetsen van NVDA naar een knop of veld, een toets, en 5 seconden luisteren.
- **Gevallen:** 36, elk op één tot twee sites, samen 64 metingen ([nvda-cases.ts](../../toolbox/scripts/nvda-cases.ts)). Elk geval vraagt één ding: krijgt wie luistert dit feit? Gelezen zijn zes pagina's van Lindewaard (met gebreken) en Berkenveen (schoon), en [meldingen.html](meldingen.html), een proefpagina met zeven soorten meldingen.
- **Ernaast:** de nagebootste schermlezer en de toegankelijkheidsboom van Chrome, op dezelfde machine en dezelfde pagina's.

De gevallen, het patroon waaraan een antwoord wordt herkend en de verwachting lagen vast in een commit vóór de eerste keer voorlezen. Daarna zijn vier gevallen hersteld waarin de aansturing geen bruikbaar antwoord gaf; hun verwachting bleef gelijk:

| Geval | Wat er misging | Hersteld |
|---|---|---|
| tabelkoppen | De cursor stond op het bijschrift van de tabel, niet in een cel | Eerst naar de rij Maandag. Het patroon vraagt nu om de kolomkop én de rijkop |
| skiplink | De cursor stond al op de skiplink, dus "volgende link" sloeg hem over | Meteen Enter |
| aantal-producten | De melding kwam tijdens het typen; alleen de laatste toets telde | Alles tijdens het typen telt |
| cookievenster | De aansturing wachtte tot de pagina leesbaar was, terwijl de focus in een venster stond | Alleen luisteren, 5 seconden |

De workflow heeft vier keer gedraaid; [ronde.txt](ronde.txt) zegt waarom. De cijfers komen van de vierde keer. Bij de tweede en derde keer leek NVDA te hangen. Dat was de eigen verbinding met NVDA, die na tien stille seconden dichtging.

## Uitkomst

De volledige tabel, met wat NVDA letterlijk zei, staat in [uitkomst.md](uitkomst.md). De ruwe gegevens staan in [2026-12-25/](2026-12-25/).

| Wat | Uitkomst |
|---|---|
| Zelfde antwoord in alle vier de rondes | 64 van 64 |
| Ook woord voor woord gelijk | 60 van 64 |
| Voorgelezen regels die in elke ronde gelijk zijn | 677 van 679 |
| Mislukte metingen | 0 van 256 |
| NVDA anders dan de nagebootste schermlezer | 5 van 50 |
| NVDA anders dan de toegankelijkheidsboom | 2 van 35 |
| NVDA anders dan vooraf verwacht | 5 van 64 |
| Eén pagina van boven naar beneden | 12 seconden |
| Eén geval met een handeling | 7 seconden, waarvan 5 luisteren |
| Een hele ronde | 7,5 minuut |
| Een machine van begin tot eind, met twee rondes en de vergelijking | 17 minuten, waarvan 1 inrichten |
| Wachten op een vrije machine | van minder dan een minuut tot 10 minuten |

De vier gevallen die niet woord voor woord gelijk zijn, verschillen in volgorde of herhaling: "niet beschikbaar" kwam soms voor en soms na "Bedankt voor uw reactie." De twee regels die verschillen, zijn een lege regel bij het verlaten van een ingesloten venster. De tijden zijn van deze testsite, met pagina's van 9 tot 78 regels.

### Waar NVDA iets anders zegt dan de nagebootste schermlezer

| Geval | Nagebootst | NVDA | Wat dat betekent |
|---|---|---|---|
| Formulier leeg versturen, op de schone site | niets | leest alle foutmeldingen voor | De nagebootste lezer mist een nieuw element met `role="alert"`. Een beoordelaar die alleen daarop afgaat, kan een goede pagina onder 4.1.3 afkeuren |
| Nieuw element met `role="alert"` op de proefpagina | niets | "bericht Bedankt, uw bericht is verzonden" | Hetzelfde, los van de testsite |
| Link met alleen een pictogram | "link" | "contact mastodon link" | NVDA maakt een naam van het adres. De link heeft nog steeds geen naam, dus het gebrek blijft een gebrek |
| "Naar boven" zonder `href` | gewone tekst | "link Naar boven" | Chrome geeft hem de rol link. NVDA noemt dus een link die met Tab niet te bereiken is |
| Kaart die alleen op een klik reageert | gewone kop | "klikbaar kop niveau 2 Paspoort" | NVDA merkt de klikhandler op. Een rol of naam voor de knop is er nog steeds niet |

De laatste drie laten zien waarom "NVDA zegt iets" geen reden is om goed te keuren: NVDA repareert wat de pagina fout doet.

### Wat de nagebootste schermlezer niet kan zeggen

`speak` zegt bij een gebied dat verborgen was en zichtbaar wordt: probeer het met een echte schermlezer. NVDA geeft daar antwoord op. Bij de drie soorten die ook met VoiceOver zijn gemeten, komt het overeen met wat VoiceOver met Safari in de eerste metingen deed ([../voiceover/README.md](../voiceover/README.md)): een lege status wordt gelezen, een verborgen status niet, een verborgen alert wel.

| Wat er verschijnt | NVDA met Chrome |
|---|---|
| Tekst in een `role="status"` die leeg klaarstond | voorgelezen |
| Tekst in een `role="alert"` die leeg klaarstond | voorgelezen |
| Een `role="status"` die verborgen was | stil |
| Een `role="alert"` die verborgen was | voorgelezen |
| Een `role="status"` die nieuw in de pagina komt | stil |
| Een `role="alert"` die nieuw in de pagina komt | voorgelezen |
| Tekst zonder rol | stil |

De verwachting was dat alle zes de gebieden met een rol voorgelezen zouden worden. Bij twee klopte dat niet.

Ook te horen, en niet na te bootsen: dat de focus een venster in gaat, dat een skiplink nergens heen gaat, en dat NVDA voor een Engels citaat van taal wisselt.

## Wat dit niet zegt

- **Alleen Chrome, en alleen NVDA.** Met Firefox of Edge is niet gemeten, met JAWS ook niet.
- **Wat NVDA wil zeggen, niet wat iemand hoort.** Er was geen geluid. Zonder spraak is een zin meteen klaar; met spraak kan een volgende zin of toets een melding afbreken. Of een stem een taal kan uitspreken, is hier ook niet te horen: zonder stem meldt NVDA Engels als "niet ondersteund".
- **Geen mens.** Een vaste reeks toetsen zegt niets over hoe iemand met ervaring een pagina gebruikt.
- **De eigen testsite.** Kleine, snelle pagina's op dezelfde machine. Op een echte site zijn een cookiemelding, trage scripts en een lange pagina te verwachten. Niets daarvan is geprobeerd.
- **Een geval is geen oordeel.** Of een criterium voldoet, volgt uit de norm. NVDA is daarvoor één waarneming.

## Als loep hier iets mee gaat doen

Wat dan nog moet:

- Een onderzoek draait op de machine van wie het doet, meestal geen Windows. Via GitHub Actions gaat de site langs een machine van GitHub, en een agent wacht op een vrije machine en op het inrichten. Een Windows-machine die blijft draaien past beter bij een sessie.
- De handelingen van een sessie naspelen in Chrome op die machine, met dezelfde rem op versturen als in een gewone sessie. Voor VoiceOver doet een proefpagina dat; voor Chrome kan het met Playwright.
- De Nederlandse woorden van NVDA koppelen aan rollen en toestanden, als een regel in code ermee moet vergelijken.

Los van NVDA is er één ding te herstellen: de nagebootste schermlezer zwijgt als er een nieuw gebied met `role="alert"` of `role="status"` in de pagina komt. Hij hoort dat te noemen, zoals hij nu al doet bij een gebied dat verborgen was. Dat is in deze proef niet gedaan.

## Opnieuw draaien

De workflow [nvda-proef.yml](../../.github/workflows/nvda-proef.yml) draait alleen op de branch van de proef, en alleen als [ronde.txt](ronde.txt) verandert. Hij heeft leesrecht en geen geheimen. Op een eigen Windows-machine met Chrome en een losse NVDA:

```
cd toolbox
node scripts/nvda-read.ts --out ../nvda-uit --nvda <map van NVDA> --rounds 2
node scripts/nvda-read.ts --out ../nvda-uit --references
node scripts/nvda-compare.ts --references ../nvda-uit/references.json --out uitkomst.md ../nvda-uit/round-1.json ../nvda-uit/round-2.json
```

NVDA valt onder de GPL-2.0 en zit niet in deze repository: de workflow haalt het op bij NV Access.
