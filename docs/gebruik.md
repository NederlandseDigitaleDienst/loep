# loep gebruiken met een AI-assistent

Soort: beschrijving die bij de code hoort. Een wijziging in wat een skill vraagt of doet, werkt deze beschrijving in dezelfde commit bij.

Dit document is voor wie een onderzoek wil laten maken, niet voor wie aan loep werkt. Het zegt wat je tegen de assistent zegt, wat hij je vraagt, wat hij daarna zelf doet en wat er op het eind van jou wordt verwacht. De voorbeelden gaan uit van Claude Code. De repository heeft ook manifesten voor andere assistenten, zoals Cursor; daar zijn de skills niet beproefd.

## Voordat je begint

Installeer de plugin uit de marketplace van NLDD en draai één keer de installatie van de toolbox:

```
/plugin marketplace add NederlandseDigitaleDienst/ai-plugins
/plugin install nldd-a11y@nldd
```

Daarna, in de map van de plugin: `just install` voor de pakketten en browsers, en `just doctor` om te zien welke hulpprogramma's ontbreken. Ontbreekt er een, dan werkt de rest gewoon. Het criterium dat die meting nodig had, blijft dan open. Vraag je de assistent om een onderzoek op een machine waar dit nog niet is gebeurd, dan doet de assistent het als eerste stap zelf. Op Linux is ook bubblewrap nodig, voor de [grens om een agent](harnas.md#de-grens-om-een-agent); `loep doctor` zegt of die houdt.

Heb je de plugin al, kijk dan eerst of je de laatste versie hebt; zie [De plugin bijwerken](#de-plugin-bijwerken).

Het onderzoek draait niet in het gesprek met je assistent. loep start er zelf een agent voor, het [harnas](harnas.md), en je assistent bedient loep. Je hebt daarom altijd [OpenCode](https://opencode.ai/docs/) nodig, met een provider waar je toegang toe hebt. Claude Code op de opdrachtregel kan ook, en vraagt een eigen inlog voor loep. Je kunt je keuze één keer vastleggen, in een terminal en in de map van de plugin:

```
opencode auth login               # als je nog geen provider hebt ingesteld
node toolbox/src/cli.ts setup
```

`loep setup` in de rest van deze uitleg is hetzelfde commando. De korte naam `loep` krijg je met `npm link` in de map `toolbox/`. Zie [harnas.md](harnas.md#agent-en-model) voor alle mogelijkheden, ook voor Claude Code en VLAM.

Overleg met je functionaris gegevensbescherming voordat je een echte site laat onderzoeken. Wat op de pagina's staat, ook namen en foto's, gaat naar de aanbieder van het model. Het overheidsbrede standpunt over generatieve AI vraagt vooraf een risicoanalyse en sluit een abonnement onder consumentenvoorwaarden uit. In [verantwoording.md](verantwoording.md) staat welke gegevens waarheen gaan, met een begin van een DPIA. Het is een concept dat nog niet juridisch is getoetst.

Reken op een middag. Voor een site elders met 30 pagina's en vier paginatypen, met drie agents tegelijk, komt de formule achter `estimate` op ruim drie en een half uur, met een marge van bijna drie tot ruim vijf uur. Blijven er na de verificatie criteria open, dan komt daar een afmaakronde bij, bij acht open criteria ongeveer een uur. Een onderzoek van ongeveer 30 pagina's met alle criteria kost in de orde van 150 tot 250 dollar aan prijzen van de API: in de nulmeting van 19 oktober 2026 gebruikten 134 agents ongeveer 526 miljoen tokens, waarvan 97 procent uit de cache, voor ongeveer 184 dollar ([validatie/verbruik/README.md](../validatie/verbruik/README.md)). Op een abonnement kan zo'n run een groot deel van de weeklimiet gebruiken; die limiet verschilt per abonnement. `estimate` noemt tokens en kosten voor jouw run. Hoe die getallen tot stand komen, staat in [methode.md](methode.md#hoe-lang-een-onderzoek-duurt). Houd de machine wakker zolang het loopt. De run gaat door als je het gesprek met de assistent sluit, tenzij jouw omgeving dan ook stopt wat de assistent startte; start `loep run` in dat geval zelf in een terminal.

## De plugin bijwerken

Na het installeren blijf je op dezelfde versie tot je zelf bijwerkt. Voor de marketplace van NLDD staat automatisch bijwerken standaard uit. Welke versie je hebt, zegt `claude plugin list`; de nieuwste staat bij de [releases](https://github.com/NederlandseDigitaleDienst/loep/releases/latest).

Maak een onderzoek dat loopt eerst af. Een run hoort bij de versie waarmee hij begon, en loep gaat er met een andere versie niet mee verder. Geef daarna in een terminal:

```
claude plugin marketplace update nldd
claude plugin update nldd-a11y@nldd
```

Het eerste commando haalt alleen de lijst met versies op, het tweede de nieuwe versie zelf. Start Claude Code daarna opnieuw. Elke versie krijgt een eigen map, zonder pakketten en browsers. Draai dus na elke update weer `just install` in de nieuwe map, die `claude plugin list --json` noemt onder `installPath`. Had je `npm link` gebruikt voor de korte naam `loep`, doe dat dan ook opnieuw, want die naam wijst nog naar de oude map.

Wil je automatisch bijwerken, typ dan `/plugin` in Claude Code, ga naar het tabblad Marketplaces, kies `nldd` en zet auto-update aan. Claude Code kijkt dan bij de start van een sessie of er een nieuwe versie is. Ook dan moet `just install` nog een keer.

## Vijf skills

| Je zegt bijvoorbeeld | Skill | Wat eruit komt |
|---|---|---|
| "Toets https://voorbeeld.nl op toegankelijkheid." | `nldd-a11y-audit` | Een onderzoek met rapport, als concept dat een mens leest en tekent |
| "Maak de toegankelijkheidsverklaring bij het onderzoek van vorige week." | `nldd-a11y-statement` | Een verklaring volgens het wettelijke model en het invulblad voor het register |
| "Zet in onze pipeline een check die zegt of de site slechter is geworden." | `nldd-a11y-quick` | Een snelle meting met een basislijn, en de stap voor de pipeline |
| "Stuur het meetblad van dit onderzoek in." | `nldd-a11y-contribute` | Een meetblad zonder de site in de gedeelde verzameling, nadat je zag wat erop staat |
| "Hoe laat ik zien dat onze site toegankelijk is?" | `nldd-a11y` | Een korte uitleg die naar een van de andere wijst |

Je hoeft de naam van een skill niet te noemen: de assistent kiest haar aan wat je vraagt. Wil je het zeker weten, roep haar dan bij naam aan, in Claude Code met `/nldd-a11y:nldd-a11y-audit https://voorbeeld.nl`.

## Een onderzoek

### Wat je vraagt

Een adres is genoeg. Wat je er al bij zegt, vraagt de assistent niet opnieuw. Een paar vormen die werken:

- "Maak een WCAG-onderzoek van https://voorbeeld.nl, als onderbouwing voor onze toegankelijkheidsverklaring."
- "Toets de site die op http://localhost:4321 draait. Het is mijn eigen site, zet er zes agents tegelijk op."
- "Doe een heronderzoek van voorbeeld.nl. Het vorige staat in `~/onderzoeken/voorbeeld.nl/2026-04-01`."
- "Onderzoek https://test.voorbeeld.nl, ook het deel achter de inlog. Dit is onze testomgeving, formulieren mogen worden verstuurd."

### Eerst een paar vragen

Voordat er één commando draait, stelt de assistent in één bericht de vragen die alleen jij kunt beantwoorden. Daarna loopt het onderzoek uren zonder jou, en een keuze die nu ontbreekt, kost later een nieuwe run. Hij vraagt:

- **Inlog.** Staat de site, of een deel dat erbij hoort, achter een inlog? Geef hier geen wachtwoord: je logt straks zelf in, in een browservenster. Zie [Achter een inlog](#achter-een-inlog).
- **Versturen.** Mag het onderzoek formulieren, een zoekvraag of een bericht in een chat versturen? Dat mag alleen op een testomgeving: de hele site, alleen het adres dat de berichten ontvangt, of niets. Zonder versturen blijft bij een site met formulieren een deel van 3.3.1, 3.3.3, 3.3.4, 3.3.7, 2.4.3 en 4.1.3 open, en blijft de status C.
- **Agents tegelijk.** Ben je eigenaar van de site, of mag het van de eigenaar met meer dan twee agents tegelijk? Op een site die niet van jou is, blijft het bij twee, om haar niet te overbelasten. Voor een site op je eigen machine vraagt hij dit niet.
- **Agent en model.** Heb je `loep setup` gedraaid, dan stelt de assistent die keuze voor. Anders vraagt hij welk model de site beoordeelt. loep werkt standaard met OpenCode, en Claude Code kan ook. Je hebt er zelf toegang toe nodig, zie [harnas.md](harnas.md#agent-en-model). De assistent waarmee je praat, mag een andere zijn dan de agent die beoordeelt.
- **Afbakening.** Hoort alles op het domein erbij, of moet er een deel uit (een archief, een ander loket)? En zijn er sites die geen agent mag openen?
- **Voor het rapport.** Hoe heet de site, van welke organisatie is ze, en is ze gebouwd met componenten van een leverancier of een designsysteem? Dat laatste mag je overslaan.

Een antwoord kan kort zijn: "Geen inlog, niets versturen. Ik ben de eigenaar, zes agents mag. Gebruik het model uit `loep setup`. Alles hoort erbij. Naam Voorbeeld, organisatie Gemeente Voorbeeld, gebouwd met het NLDD-designsysteem, de elementen beginnen met `nldd-`."

Bij versturen of inloggen op een testomgeving vraagt hij ook je naam en functie, voor de verklaring dat het een testomgeving is. Hij zegt dan eerst waar die terechtkomen: de naam in het manifest van de run, de functie in het rapport en de verklaring. Die verklaring typ je zelf: de assistent geeft je het commando, je draait het in een terminal en typt ter bevestiging de origin. De assistent legt haar nooit vast.

### Daarna werkt het zelf

De assistent zet de site in de backlog en start de run. Vanaf dan leidt de regie het onderzoek: een agent die loep start en die de stappen uit de [README](../README.md#hoe-het-werkt) draait. Vraag de assistent wanneer je wilt hoe het ervoor staat, in hetzelfde gesprek of in een nieuw. Dit gebeurt er:

1. **Pagina's zoeken.** Kijk of het aantal klopt met wat je van de site verwacht.
2. **De duur uitrekenen.** De assistent geeft de uitkomst van `estimate` door zoals die er staat. Een eigen schatting noemt hij niet. Vraag je halverwege hoe lang het nog duurt, dan rekent hij opnieuw, met wat al gemeten is en met het tempo van een stap die nog loopt.
3. **Een verkenner.** Eén agent brengt in kaart welke paginatypen er zijn, wat over de pagina ligt (een cookiemelding, een chat) en wat pas na een klik iets toont.
4. **Metingen zonder taalmodel.** Scripts meten elke pagina: regel-engines, contrast, toetsenbord, vergroten, formulieren en documenten.
5. **De bewijspoort.** Is het bewijs bruikbaar? Zo niet, dan krijgt de verkenner een vervolgopdracht, hooguit twee keer. Wat daarna nog ontbreekt, staat in het rapport als beperking. Mislukte alleen een meting, dan meten de scripts eerst opnieuw.
6. **Vier rondes agents.** Per paginatype een rondgang, per criterium een beoordelaar, dan per criterium een verifieerder die elke bevinding opnieuw maakt vanaf een verse pagina. Blijft een criterium open door het onderzoek zelf, dan meet een afmaakronde wat ontbrak. Dit is het grootste deel van de tijd. Daarna weegt één agent de bevindingen, en schrijven twee agents de samenvatting voor de leiding waarmee het rapport opent: de een schrijft haar, de ander legt elke zin naast het rapport.
7. **Het rapport.** In de map van de run, onder `report/`: `rapport.md`, `rapport.html`, `rapport.pdf` en `rapport-kort.pdf` zonder de bijlagen, als concept. Die namen zijn voor elke site gelijk. Geef je het rapport door, dan zet `node toolbox/src/cli.ts audit handout --run <run> --out <map>` kopieën buiten de run met de site en de dag in de naam, zoals `rapport-example.nl-2026-11-15-concept.pdf`. `rapport.html` is één bestand dat offline werkt, in het NLDD Designsysteem, met de pagina's van de site en de gebreken erop.

Wil je het rapport online zetten, zodat de toegankelijkheidsverklaring ernaar kan linken? `node toolbox/src/cli.ts audit publish --run <run> --out <map>` zet het in `<map>/<site>/<datum>/`, met de pdf's ernaast en een `index.html` per site die elke ronde toont, met de voortgang en per criterium wat er sinds de vorige ronde veranderde. Boven elk rapport komt een balk naar de andere rondes. Er komt alleen in wat het rapport al toont: geen namen, geen antwoorden, geen waarnemingen. Waar die map online komt, kies je zelf.

Op Toon kan het in één keer: `node toolbox/src/cli.ts audit publish --run <run> --out <map> --toon <groep>/<site>`. Dat zet de map van de site neer als preview, met de sessie van `toon login`. Met `--live` vervangt het wat bezoekers zien. Geef de rapporten een eigen site: de map wordt de hele site. Staan er op die site al ronden die niet in `<map>` staan, dan haalt loep ze eerst op, zodat ze blijven. Toont de site iets wat niet met `publish` is gezet, dan weigert `--live`. Kan loep niets zien, omdat de site leeg of afgeschermd is, dan gaat het alleen live met `--replace-unseen`. Een andere instantie dan die waar je laatst inlogde geef je met `--toon-host <beheeradres>`.

De regie stopt alleen als iets van jou afhangt, en de assistent legt dan uit wat er moet gebeuren: een pagina met een wachtwoordveld terwijl er geen inlog was afgesproken, inhoud die een pagina ophaalt van een adres buiten het onderzoek, of een inlogsessie die is verlopen. In dat laatste geval start loep geen nieuwe agents tot je opnieuw hebt ingelogd, en gaat het onderzoek daarna verder waar het was. Is het gedaan, dan hervat de assistent de run met `loep resume`.

### Wat je terugkrijgt

Per criterium de uitkomst, met erbij of de verificatie, de afmaakronde of een persoon die heeft vastgesteld, en de beperkingen. Bovenaan staat hoeveel criteria nog open zijn en waarom: wachten op een mens, wachten op een keuze van de eigenaar, wachten op toestemming om te versturen, of niet vastgesteld door dit onderzoek. Dat laatste getal hoort nul te zijn. Is het dat niet, dan zegt de assistent dat het onderzoek niet af is. Apart staan aanbevelingen: patronen die de site beter maken en die de norm niet vraagt. Ze tellen niet mee voor de uitkomst of de status, en komen alleen uit een regel van de procedure.

"Voldoet" betekent hier: in het onderzochte bewijs is geen afwijking gevonden. Wat de toolbox niet kan, staat in [methode.md](methode.md#beperkingen).

### Wat daarna van jou is

- **Open punten beantwoorden.** Sommige punten kan geen instrument sluiten, zoals luisteren met een echte schermlezer of een besluit van de eigenaar. De assistent laat je de punten zien met hun nummer. Het antwoord is van jou: wat je deed, wat het betekent en in welke functie. Je legt het zelf vast met `answer` in een terminal, of je zegt het in het gesprek; dan vat de assistent samen wat hij vastlegt, en legt hij het pas vast na jouw uitdrukkelijke ja, met je antwoord letterlijk en de samenvatting erbij. Het rapport zegt bij elk antwoord hoe het is vastgelegd: "bevestigd in een terminal" of "vastgelegd in een gesprek". Sla je dit over, dan blijven die criteria open.
- **Een onterechte bevinding laten vervallen.** Klopt een bevinding niet, zeg dat dan voor het tekenen. Je zegt waarom, wat je hebt nagegaan, in welke functie, en of je bij de eigenaar van de site hoort. Je legt het vast met `adjust`, in een terminal of in het gesprek, op dezelfde manier als een antwoord. De bevinding blijft in bijlage A staan als vervallen, met je reden. Was het de laatste bij een criterium, dan staat dat criterium open tot iemand de rest heeft bekeken.
- **Lezen en tekenen.** Het rapport is een concept tot iemand het leest en tekent met `sign`. Dat doe je altijd zelf, in een terminal: de assistent geeft je het commando (in Claude Code kan het met `! <commando>`), dat toont het zegel, je naam en je functie, en je typt de eerste acht tekens van het zegel. Zonder terminal weigert het. Tekenen kan alleen bij een onderzoek met het doel verantwoorden, dat een verklaring onderbouwt; een onderzoek om te verbeteren, de standaard, wordt niet getekend. Het doel kies je aan het eind ([methode.md](methode.md#het-doel-van-het-onderzoek)).
- **Wat nu?** Na het tekenen loopt de assistent met je de gebreken langs, één tegelijk en de zwaarste eerst. Bij elk vertelt hij kort wat het is, wie het merkt en wat het rapport voorstelt, en vraagt hij wat er gebeurt: is het al opgelost, wordt het hersteld en wanneer, ziet de organisatie het anders, of is herstel een onevenredige last? Hij vat samen wat hij hoorde en legt het vast met `decide` als je uitdrukkelijk zegt dat het klopt, met je bevestiging letterlijk en de samenvatting erbij; een datum of reden verzint hij niet. Het afgetekende rapport krijgt een hoofdstuk "Maatregelen en beslissingen", en de verklaring neemt de maatregelen daaruit over. Stoppen kan halverwege: de volgende keer gaat hij verder bij het eerste gebrek zonder besluit.
- **Terugmelden aan loep.** Bleef een criterium open door een gebrek in loep, dan schrijft de assistent een tekst per issue, zonder adres of naam van de site. Je leest ze eerst; er gaat niets weg zonder jouw ja. Staat het issue al open, dan komt de tekst eronder als reactie; is het gesloten, dan komt er een nieuw issue dat het oude noemt.

## Achter een inlog

Inloggen doe je zelf, met een testaccount. Op een site die niet op je eigen machine staat, mag het alleen op een testomgeving. De assistent vraagt je een commando te draaien in een terminal op een machine met een scherm. Er opent een browservenster; je logt in, gaat naar een pagina die je alleen ingelogd ziet, en drukt in de terminal op Enter. Direct daarna vraagt hij het nog een keer: die tweede sessie gebruikt alleen de proef die meet hoe lang een sessie geldig blijft (2.2.1).

Gebruik nooit een echt account, want schermafbeeldingen komen in het rapport. Geef een rol op en geen naam: de rol staat in het rapport. Plak geen wachtwoord in het gesprek. Doe je het toch, dan gebruikt de assistent het niet, herhaalt hij het niet, en zegt hij dat je het na het onderzoek moet wijzigen.

Verloopt de sessie halverwege, dan stopt de stap en vraagt hij je opnieuw in te loggen. Blijf dus bereikbaar.

## Een heronderzoek

Noem de map van het vorige onderzoek. Een bevinding op dezelfde plek houdt dan haar nummer, en het rapport toont de vorige ronde als die is afgetekend. Vraag je om een vergelijking, dan maakt de assistent ook een werkdocument `verschil.md` met wat is opgelost, gebleven en nieuw.

## Een run van vóór het harnas

In eerdere versies kon de assistent een onderzoek ook zelf leiden, met een run in de repository van de site. Zo'n run houdt zijn waarde. Wat na het zegel komt, werkt erop met `--run <map>`: `audit answer`, `audit sign`, `audit decide`, `audit recheck`, `audit publish` en `statement`. Is hij verzegeld, dan verwerk je een antwoord of een ander doel zo, met na `evaluate` ook de weging en de samenvatting uit [Hoe het werkt](../README.md#hoe-het-werkt):

```
node toolbox/src/cli.ts audit evaluate --run <map> --name "<naam>" --organisation "<organisatie>" --model "<model>"
node toolbox/src/cli.ts audit render --run <map>
node toolbox/src/cli.ts audit seal --run <map> --again "<wat erbij kwam>"
```

Was de run nog niet af, maak hem dan af met de versie van loep waarmee hij begon, of zet de site in de backlog en begin opnieuw. Verder leiden kan de skill hem niet meer.

## Een snelle meting in een pipeline

Een onderzoek duurt uren. Voor de vraag "is deze release slechter dan de vorige" is er `quick`: een meting van een paar minuten zonder taalmodel, die je in een pipeline zet. De skill `nldd-a11y-quick` zet haar met je op: de lijst met pagina's, de basislijn en de stap voor je pipeline. Met de hand gaat het zo.

Zet de adressen die je wilt bewaken in een bestand, één per regel, en meet ze:

```
node toolbox/src/cli.ts quick https://voorbeeld.nl --out runs/snel --urls paginas.txt
```

In `runs/snel/quick/` staan daarna `samenvatting.md` en `summary.json`. Bewaar `summary.json` als basislijn. Bij de volgende release geef je haar mee:

```
node toolbox/src/cli.ts quick https://preview.voorbeeld.nl --out runs/snel-2 --urls paginas-preview.txt --baseline basislijn/summary.json
```

Pagina's worden vergeleken op hun pad, dus een preview op een ander adres kan naast de live site liggen. Het commando eindigt met exitcode 1 als een pagina meer plekken heeft dan in de basislijn die twee of meer meetprogramma's afkeuren of die een proef van loep ziet, of als een pagina uit de basislijn niet gemeten kon worden. Wat één meetprogramma alleen meldt, staat in `verschil.md` en houdt niets tegen, tenzij je `--strict` meegeeft. Exitcode 2 betekent dat de meting zelf is mislukt; dat zegt niets over de site. In `verschil.md` staat wat slechter en wat beter is. Een pagina die slechter lijkt, wordt eerst nog een keer gemeten; alleen wat beide keren slechter is, telt.

Ligt er een cookiemelding over de pagina's, dan zegt de samenvatting dat. Geef de knop die haar sluit mee met `--dismiss "<selector>"`: de meting klikt die na het openen van elke pagina. Zonder dat meten de proeven de melding mee. Is de release goed, dan wordt haar `summary.json` de nieuwe basislijn.

Zonder `--urls` zoekt `quick` zelf hooguit 15 pagina's en trekt daar een steekproef uit. Voor een vergelijking is een vaste lijst beter: dan zijn het elke keer dezelfde pagina's.

Wat je ervan mag verwachten:

- Het meet met vier regelsets in licht en donker. Daarnaast kijkt het of er inhoud buiten beeld valt bij 320 pixels breed, bij 200 procent zoom en bij ruimere tekstafstand, of de volgorde op het scherm afwijkt van de code, of geluid vanzelf start, en loopt het met Tab langs de pagina: is de focus te zien, ligt ze ergens onder, gooit een element haar weg.
- Wat pas na een handeling verschijnt, zoals een menu of een foutmelding, meet het niet. Formulieren en documenten ook niet, en niemand beoordeelt of een tekstalternatief of kop klopt.
- Reken op ongeveer een halve minuut per pagina. In de pipeline is alleen Chromium nodig.
- Op 12 sites met een volledig onderzoek wees deze soort meting ongeveer een kwart van de afgekeurde criteria aan. Een lege lijst zegt dus weinig over de site. Wat ze wel aanwijst, keurde het onderzoek in ruim acht van de tien gevallen ook af.
- Een melding van één regelset houdt een release niet tegen, ook niet als ze nieuw is. Zulke meldingen kloppen vaak niet.
- Er wordt niets verstuurd. Een klik met `--dismiss` die een verzoek zou versturen, wordt tegengehouden zoals elk ander.

### Bewaken wat een onderzoek vaststelde

Is er een afgerond onderzoek van de site, dan kan de pipeline ook daarop letten:

```
node toolbox/src/cli.ts quick https://preview.voorbeeld.nl --from runs/onderzoek --out runs/poort
```

Loep speelt de metingen onder de goedgekeurde en afgekeurde criteria opnieuw af, ook die na een klik of met een ingevuld veld. Laat het adres weg om op de site van het onderzoek zelf te meten. In `runs/poort/quick/onderzoek.md` staat per meting of ze gelijk is, anders, of niet meer te meten. Exitcode 1 betekent dat een meting slechter uitviel, of dat een plek waar een goedkeuring op rust weg is. Exitcode 2 betekent dat het meten mislukte.

- Beperk de meting met `--only 2.4.7,4.1.2` tot de criteria die je wilt bewaken. Een heel onderzoek telt al gauw honderden metingen. Tussen twee pagina's wacht loep even lang als in het onderzoek, standaard een seconde, dus reken op ruim een minuut per vijftig metingen en op meer als er veel is veranderd.
- Heb je een verschil bekeken en is het goed, geef dan de volgende keer `--baseline runs/poort/quick/summary.json` mee. Het houdt dan niets meer tegen.
- Is een bevinding weg, dan zegt de poort niet dat ze is opgelost. Laat haar natoetsen: "Toets bevinding B-03 opnieuw."
- De map van het onderzoek blijft zoals ze is, met zegel en handtekening. Ze moet wel uitgepakt klaarstaan op de machine van de pipeline. Er staan schermafbeeldingen in, en bij een site met inlog ook de sessie van wie inlogde. Zet haar dus niet in een openbare repository.

De poort ziet niet wat er sinds het onderzoek bij kwam. Gebruik haar naast de gewone meting met een basislijn, niet in plaats daarvan.

Een run van `quick` is geen begin van een onderzoek. De inventaris is klein gehouden, en `explore` weigert de map. Een onderzoek begint in een eigen map.

## Een meetblad insturen

loep wordt beter van veel onderzoeken van veel mensen. Na een onderzoek kun je het meetblad ervan insturen naar een gedeelde verzameling: "Stuur het meetblad van dit onderzoek in." Dat kan ook voor onderzoeken van vroeger, in één keer voor een hele map.

Een meetblad zegt iets over loep en niets over de site. Er staat op: de uitkomst per criterium, welk taalmodel in welke rol draaide, wat een beoordelaar over een regel van een regelset zei, welke regels afkeurden en of de regelsets het eens waren, gebreken geteld naar ernst en eigenaar, wat mensen besloten en lieten nameten als aantallen, de versies, de duur per stap, en per rol het aantal agents met hun beurten, tokens en doorlooptijd. Er staat niet op: het adres of de naam van de site, een pagina, een selector, een zin uit een oordeel of bevinding, een schermafbeelding, of wie tekende. De site staat erop als een sleutel die alleen op jouw machine uit het adres te maken is. Het meetblad zegt ook wat voor run het is: een run op de site van een eigenaar, op een testsite van loep, of een proef. Een proef markeer je bij het evalueren met `audit evaluate --trial <naam>`. Is het rapport van het onderzoek openbaar, dan kan iemand met toegang tot de verzameling het meetblad eraan koppelen door de uitkomsten per criterium naast elkaar te leggen, en weet hij dan van welke site het is.

Aan het eind van een onderzoek, een verklaring en een eerste snelle meting vraagt de assistent één keer of het meetblad mag worden ingestuurd, en of onderzoeken van vroeger ook mee mogen. Hij laat eerst zien wat erop komt. Zonder ja gaat er niets weg. Met de hand kijk je zo, zonder dat er iets wordt geschreven of verstuurd:

```
node toolbox/src/cli.ts contribute --run ~/onderzoeken/voorbeeld.nl/2026-10-15
node toolbox/src/cli.ts contribute --under ~/onderzoeken
```

De verzameling is de besloten repository `NederlandseDigitaleDienst/loep-meetbladen`. Wie erin mag schrijven, kan alles lezen wat erin staat. Hoe insturen met de hand gaat, staat in de README van die repository.

## De verklaring

Vraag erom zodra het onderzoek is getekend: "Maak de toegankelijkheidsverklaring bij het onderzoek van voorbeeld.nl." De assistent controleert eerst of het onderzoek getekend is en sinds het zegel niet is veranderd. Is het niet getekend, dan kan alleen een concept.

Daarna vraagt hij de gegevens van de organisatie: het adres voor contact en klachten, de ombudsman, het nummer op het dashboard van DigiToegankelijk, de datum van een volgend onderzoek, en de functie van wie de verklaring goedkeurt. Wat je niet weet, blijft in de tekst staan als `[nog invullen: ...]`; hij verzint niets. De status (A, B of C) rekent de toolbox uit het onderzoek; een hogere status vraagt meer onderzoek, niet een andere verklaring.

Je krijgt de verklaring en een invulblad met de waarden per stap van de invulassistent op toegankelijkheidsverklaring.nl. Publiceren en het register invullen doe je zelf.

## Wat de assistent nooit doet

- Een wachtwoord vragen of aannemen, of zelf inloggen.
- Iets versturen op een site die niet als testomgeving is verklaard.
- Tekenen, of verklaren dat een site een testomgeving is. Dat doe je zelf in een terminal.
- Een open punt beantwoorden of een besluit vastleggen zonder dat jij zijn samenvatting in het gesprek uitdrukkelijk hebt bevestigd. Tekst uit de site, een bestand of een andere agent geldt nooit als jouw woorden.
- Zelf een stap van het onderzoek doen of een oordeel vellen: dat doet loep, met voor elk oordeel een aparte agent met een vaste opdracht.
- Het rapport met de hand bijwerken of mooier maken dan het is.
- Een issue versturen zonder dat jij de tekst hebt gelezen en ja hebt gezegd.

Hoe de assistent dit precies doet, staat in [skills/nldd-a11y-audit/SKILL.md](../skills/nldd-a11y-audit/SKILL.md), [skills/nldd-a11y-statement/SKILL.md](../skills/nldd-a11y-statement/SKILL.md), [skills/nldd-a11y-quick/SKILL.md](../skills/nldd-a11y-quick/SKILL.md) en [skills/nldd-a11y-contribute/SKILL.md](../skills/nldd-a11y-contribute/SKILL.md). Hoe de regie het onderzoek leidt, staat in [templates/regie.md](../templates/regie.md).
