# VoiceOver in een virtuele Mac

Soort: beschrijving van een optioneel onderdeel, bij de code van het commando `voiceover`.

Het commando `voiceover` laat een echte schermlezer een pagina voorlezen: VoiceOver met Safari, in een virtuele Mac op de eigen machine. Het is een tweede methode naast de nagebootste schermlezer van `loep speak`, voor dezelfde vraag (spraak). Het is optioneel. Geen stap van een onderzoek heeft het nodig, een run zonder virtuele Mac werkt precies als voorheen, en `just doctor` meldt het ontbreken niet als fout.

Er zijn twee ingangen:

- **In een onderzoek** gebruikt een agent het sessiecommando `loep session voiceover`. Het leest de toestand van zijn sessie voor; zie "In een onderzoek" hieronder.
- **Met de hand** leest `node toolbox/src/cli.ts audit voiceover read` een adres of een bestand voor, buiten een run.

In het register van methoden (`toolbox/src/instruments/methods/registry.ts`) staat VoiceOver als methode `voiceover` voor de vraag `speech`. Een run legt elke methode uit het register vast als gereedschap. Draait de virtuele Mac niet, dan staat VoiceOver daar als ontbrekend, met de reden; de andere methoden antwoorden gewoon.

## Waarom een virtuele Mac

VoiceOver geeft via AppleScript terug wat het als laatste zei. Op een machine die vergrendeld is of waarvan het scherm slaapt, weigert het dat. Een virtuele Mac heeft een eigen scherm dat niet vergrendelt, en de instellingen die VoiceOver bedienbaar maken blijven daarbinnen. Op de machine zelf verandert niets.

De virtuele Mac draait met lume (MIT, `trycua/cua` op GitHub), alleen op een Mac met Apple-chip. In de virtuele Mac stuurt een script van de toolbox VoiceOver aan zoals een gebruiker dat doet: met de eigen commando's en toetsen van VoiceOver, via AppleScript. loep start dat script over ssh, met `/usr/bin/ssh` van macOS. lume zit niet in de toolbox: dat installeer je zelf, zie "lume installeren" hieronder.

## lume installeren

lume draait op een Mac met Apple-chip en macOS 13 of nieuwer. De toolbox is gebouwd en gemeten met lume 0.6.1. Het installatiescript van de maker van lume zet het programma in `~/.local/bin`:

```
curl -fsSL https://cua.ai/lume/install.sh -o lume-install.sh
LUME_VERSION=0.6.1 LUME_TELEMETRY_ENABLED=false bash lume-install.sh --no-background-service
LUME_TELEMETRY_ENABLED=false lume config telemetry disable
lume --version
```

- Lees het script voordat je het draait. Het is van de maker van lume, niet van loep.
- `LUME_VERSION=0.6.1` zet de versie vast waarmee de toolbox is gemeten. Zonder die regel komt de nieuwste stabiele versie.
- `--no-background-service` laat de achtergronddienst weg die het script anders bij elke login start (`lume serve` op poort 7777, als LaunchAgent). loep roept alleen de commando's van lume aan (`pull`, `run`, `get`, `stop`) en heeft die dienst niet nodig.
- Telemetrie staat bij een nieuwe installatie aan, en het script start lume één keer aan het eind. `LUME_TELEMETRY_ENABLED=false` zet het uit voor dat ene proces; `lume config telemetry disable` zet het daarna blijvend uit.
- Staat `~/.local/bin` niet in je `PATH`, dan zegt het script hoe je het toevoegt.

Daarna richt `just voiceover-setup` de virtuele Mac in, zie "Gebruik".

## Gebruik

```
just voiceover-setup
node toolbox/src/cli.ts audit voiceover start --run <run>
node toolbox/src/cli.ts audit voiceover status
node toolbox/src/cli.ts audit voiceover read --url <adres of bestand> --steps 10
node toolbox/src/cli.ts audit voiceover read --url <adres of bestand> --steps 10 --press "Verstuur" --out antwoord.json
node toolbox/src/cli.ts audit voiceover stop --run <run>
```

- `start` start de virtuele Mac, wacht tot hij rustig is en warmt hem op. Voortgang met tijden komt op stderr. Laat hem daarna draaien zolang het onderzoek duurt.
- Met `--run <run>` meldt `start` de run aan als gebruiker van de virtuele Mac, en `stop --run <run>` meldt haar weer af. Zolang een andere run is aangemeld, of een `start` nog loopt, weigert `stop` met afsluitcode 1 en blijft de virtuele Mac aan. Met `--force` sluit hij toch af. De aanmeldingen staan per run in `~/.cache/loep/voiceover/<naam>.users/`. Een aanmelding telt niet mee zolang de run 6 uur niets schreef, zodat een afgebroken run de virtuele Mac niet voor altijd bezet houdt, en vervalt als de run niet meer bestaat, of na de aanmelding is verzegeld of ingepakt: dan is het onderzoek klaar. Komt een run terug na een langere pauze, zoals op een weeklimiet, dan telt `pending --run <run>` haar weer mee. Een `start` die begint terwijl een `stop` de virtuele Mac afsluit, wacht tot die klaar is en start hem dan opnieuw.
- Draait de virtuele Mac maar geeft elke verbinding een minuut lang "No route to host", dan zoekt `start` uit of dat aan de virtuele Mac ligt of aan dit proces, en start hem alleen in het eerste geval één keer opnieuw; zie "Geen route naar de virtuele Mac" hieronder.
- `status` zegt of VoiceOver nu kan voorlezen: de virtuele Mac draait en is opgewarmd sinds hij opstartte. Opgewarmd is hij als het merkteken van de opwarming het nummer draagt dat macOS aan deze start gaf (`kern.bootsessionuuid`); is hij het niet, dan zegt `status` onder `notWarm` of het merkteken ontbreekt of van een eerdere start is. `pending` warmt een virtuele Mac die draait maar niet is opgewarmd zelf op de achtergrond op. Het noemt ook een `start` die nog loopt en hoe de laatste `start` afliep; die laat daarvoor een bestand achter in `~/.cache/loep/voiceover/`. Afsluitcode 0 als VoiceOver voorleest, anders 1. `estimate` en `pending` melden hetzelfde zolang de virtuele Mac is ingericht maar niet voorleest.
- `read` opent de pagina in Safari, gaat de webinhoud in en geeft per stap de zin die VoiceOver uitsprak. Een bestand op de eigen machine wordt naar de virtuele Mac gekopieerd. Een adres op `localhost`, `127.0.0.1` of `[::1]` van de eigen machine werkt ook, zie "Een site op deze machine" hieronder.
- Met `--press` drukt VoiceOver het eerste onderdeel in waarvan de uitgesproken zin die tekst bevat, met de toetsen VO-spatie. Geef daarom de naam met de rol erbij (`--press "Verstuur button"`). Het antwoord bewaart wat VoiceOver in de 6 seconden daarna uit zichzelf zei.
- `--out` bewaart het volledige antwoord, met de versies van macOS, Safari en node in de virtuele Mac en de voorkeuren waarmee VoiceOver draaide.
- `stop` sluit de virtuele Mac af. Er is één virtuele Mac per machine. Daarom weigert `stop` zolang het sessieproces van een andere run op deze machine nog sessies heeft: dat onderzoek kan VoiceOver nog nodig hebben. Met `--run <run>` tellen de sessies van je eigen run niet mee, en met `--force` sluit hij toch af. Een run die niet is aangemeld, heeft de virtuele Mac niet gestart en sluit hem met `stop --run` ook niet af: hij kan met de hand zijn gestart. Een onderzoek dat op dat moment geen sessie heeft, zoals tijdens de veegronde, ziet `stop` aan zijn aanmelding (hierboven).

De afdruk van `read` heeft de sleutels van `speak --steps`: `steps`, `reader` en `readerNote`. Het volledige antwoord heeft `methods`, `agreement` en `differences` zoals elke meting met meer bronnen, met VoiceOver als bron die niet is nagebootst (`simulated: false`) en de taal van de uitspraak (`language`).

## In een onderzoek

```
loep session voiceover [<label of adres>] [--state <naam>] [--from "<tekst>"] [--steps n] [--press "<naam> <rol>"] [--no-popup] [--no-mailto]
```

Het sessiecommando leest de pagina voor in de toestand waarin de sessie van de agent is: de pagina die hij opende met de stappen die hij daarna deed. Met `--state` is het een bewaarde toestand uit `recipes/`, met een label of adres de pagina zonder handelingen vooraf. De code staat in `toolbox/src/session/voiceover-command.ts`.

Zo gaat het:

1. **De pagina wordt één keer opgehaald**, met GET, binnen de scope van de run en met de pauze tussen twee verzoeken naar dezelfde host, zoals elke `open`. Een doorverwijzing buiten de scope wordt geweigerd en komt bij de geweigerde verzoeken van de waarneming. Een run met een inlog weigert het commando: de virtuele Mac heeft de sessie van het testaccount niet.
2. **Er komt een proefpagina van** (`toolbox/src/lib/voiceover-page.ts`): de pagina zoals de server haar stuurde, met bovenaan een `<base href>` naar het adres van de pagina, een beleid voor inhoud (CSP) en een script (`toolbox/voiceover/test-page.js`). Safari haalt de eigen scripts, stijlen en afbeeldingen van de site daardoor zelf op en voert ze uit.
3. **Het script houdt alles tegen wat iets verstuurt.** Alleen GET en HEAD naar de hosts van de run gaan de pagina uit. Een ander verzoek met `fetch` of `XMLHttpRequest`, een beacon, een bericht over een websocket en het versturen van een formulier gebeuren niet; het beleid voor inhoud staat ook alleen die hosts toe voor verzoeken en ingesloten vensters, en geen formulier. Wat de site doet als een verzoek mislukt, gebeurt wel: dat hoort VoiceOver.
4. **Het script speelt de stappen na**, na het laden en met een korte pauze ertussen, en zoekt een element zoals de sessie dat doet: op zijn keten van selectors, dan op rol en naam, dan op de keten zonder id's. `click`, `type`, `paste`, `select`, `key`, `hover`, `scroll`, `focus`, `spacing --keep` en `speak --click` of `--type` speelt het na met gebeurtenissen in de pagina. Een meting zonder blijvend gevolg (`reflow`, `zoom`, `taborder`, `forced`, `spacing` zonder `--keep`) slaat het over. Een Tab (`tab`, `key Tab`) doet het zelf na, omdat een browser de focus niet verplaatst op een toets die een script maakte: de focus gaat naar het volgende onderdeel in de tabvolgorde, door shadow roots en slots heen, met een positieve `tabindex` vooraan en binnen een open modaal venster. Dat is een eigen lezing van de tabvolgorde en geen toetsaanslag. Ze wijkt af van de browser van de sessie bij een positieve `tabindex` binnen een shadow root, bij een speler met bediening (in Chromium twee stops), en bij een blok dat schuift zonder bedienbare inhoud (in Chromium een stop). In een ingesloten venster komt die Tab niet: staat de focus op zo'n venster, dan mislukt de volgende Tab en staat er `notReached`. Een link naar een plek op de pagina zelf, zoals een skiplink, volgt het script ook zelf, anders zou Safari de proefpagina verlaten voor de site; `:target` en `hashchange` blijven daarbij uit. Een link naar het begin van de pagina (`#` of `#top`) schuift alleen en laat de focus staan. Wijst de link naar een plek die er niet is, dan gebeurt er niets en staat dat onder `heldBack`. `press`, `back`, een stap naar een andere pagina en een stap op een element in een ingesloten venster kan het niet naspelen: dan weigert het commando, zonder kosten. Een ingesloten venster dat in de keten alleen aan zijn id te herkennen is, valt pas in Safari op; dan staat er `notReached`.
5. **Het script schrijft wat het deed in het adres van de pagina** (`#loep-played=...`). De lezer in de gast wacht daarop voordat VoiceOver begint, en leest het adres aan het eind opnieuw: dan staat erin wat na de druk is tegengehouden.
6. **VoiceOver leest** zoals bij `voiceover read`: vanaf het begin van de webinhoud, of vanaf het venster dat open staat, en met `--press` drukt het met VO-spatie op het eerste onderdeel waarvan de uitgesproken zin die tekst bevat.

**Beginnen bij een onderdeel.** VoiceOver begint bovenaan, en op een gewone pagina zijn 15 onderdelen op voordat het hoofdmenu uit is. Met `--from "<tekst>"` loopt de lezer eerst door tot het eerste onderdeel waarvan de uitgesproken zin die tekst bevat, zonder op te nemen wat ervoor komt; de `--steps` tellen vanaf daar en `--press` zoekt vanaf daar. Het antwoord zegt onder `from` hoeveel onderdelen ervoor stonden. De pagina zelf verandert er niet door. Het zoeken duurt ongeveer een seconde per onderdeel en stopt na 110 seconden, dus na zo'n 100 onderdelen (en altijd na 300). Wat verderop staat, is zo niet te bereiken. Vindt de lezer de tekst niet, dan zegt het commando tot waar hij kwam en of dat het eind van de pagina was. `voiceover read` heeft dezelfde optie.

**Een stap zonder zin.** Geeft VoiceOver bij een stap geen zin terug, dan staat er "(geen zin ontvangen)", met `emptyNote`. Dat is geen bewijs dat het onderdeel geen naam heeft. Op 27 december 2026 gebeurde het bij een `tel:`-link met tekst. De lezer nam toen ook een leeg antwoord dat maar even duurde voor de zin van het onderdeel; nu vraagt hij door, hooguit 2,5 seconden. Of dat bij die link de oorzaak was, is niet vastgesteld.

**Een open venster.** Staat er een modaal venster open, zoals een cookiemelding, dan blijft VoiceOver daarin. De lezer stapt het venster meteen in (VO-Shift-pijl-omlaag). Deed hij dat niet, dan ging VoiceOver op 27 december 2026 van de titel van de cookiemelding naar de tekst in de logo's achter het venster, en bleven de tekst en de knoppen van de melding ongelezen. Het antwoord zegt onder `dialog` welk venster open stond en dat de pagina erachter niet is voorgelezen. Een agent sluit het venster dan eerst in zijn sessie; de proefpagina doet die klik na. `voiceover read` met de hand kan niets sluiten.

Het antwoord heeft de sleutels van `voiceover read` en daarnaast:

- `state`: welke toestand, en hoeveel stappen Safari naspeelde. `notReached` als een stap mislukte of niet terugkwam: dan las VoiceOver een andere toestand, en dat is geen bewijs voor de gevraagde.
- `imitated`: een stap van de toestand was een Tab, en die is nagedaan. Waar de focus in een browser komt en of ze zichtbaar is, meet `tab` in de sessie.
- `scripts` of `notLoaded`: of de eigen scripts van de pagina in Safari werkten, voor zover de proefpagina dat ziet. `notLoaded` noemt de scripts die Safari niet kon ophalen, de scripts van buiten de scope die de proefpagina in een run met een strikte scope zelf tegenhield, en de custom elements die niet zijn gedefinieerd; een kale voorlezing is dan geen bewijs over de site. Kwam elk script binnen en zijn er toch custom elements zonder definitie, dan staat dat onder `scripts`: een site kan zulke namen gebruiken zonder ze te definiëren. De proefpagina is een bestand, dus een script van het type module komt alleen binnen als de site het aan een andere origin toestaat (CORS). Een script dat wel laadde en daarna een fout gaf, ziet de proefpagina niet. Een voorlezing waarbij Safari een script van de pagina niet kon ophalen, telt in `evaluate` niet als gebruik van een schermlezer: het rapport noemt VoiceOver dan niet onder de hulpsoftware en niet onder de instrumenten. Een script dat de proefpagina in een strikte scope tegenhield, telt daarbij niet mee, want de browser van de sessie hield het ook tegen.
- `heldBack`: wat de pagina wilde versturen of openen en wat is tegengehouden.
- `changed`: met `--no-popup` zijn `window.open` en links met `target="_blank"` vervangen, zodat er geen nieuw venster opent; met `--no-mailto` opent een `mailto:`-adres het e-mailprogramma niet. Zonder deze opties neemt het nieuwe venster of het e-mailprogramma het van Safari over, en hoort VoiceOver dat.
- `differs`: de toestand is op een andere breedte of in het donkere kleurenschema vastgelegd; Safari leest in zijn eigen venster, licht.
- `waited`: hoe lang de agent op de virtuele Mac wachtte en hoeveel voorlezingen voorgingen.
- `note`: dat dit VoiceOver met Safari is, en dat NVDA en JAWS het anders kunnen doen.

De waarneming bewaart de proefpagina naast zich (`<nr>-proefpagina.html`, met haar hash in `images`), de hash van de opgehaalde pagina, welke stappen hoe zijn nagespeeld, wat is tegengehouden en de versies van macOS en Safari. De methode heet `screen-reader` met implementatie `voiceover`. `evaluate` neemt haar op bij de gebruikte instrumenten, en het rapport noemt VoiceOver met Safari en de versies onder de hulpsoftware en in de beperkingen.

**Eén virtuele Mac, een wachtrij.** VoiceOver leest één pagina tegelijk. Voorlezingen van de agents van één sessieproces gaan na elkaar, in de volgorde waarin ze kwamen; een slot op schijf (`~/.cache/loep/voiceover/<naam>.lock`) houdt een voorlezing van een ander proces buiten, ook `voiceover read` met de hand. Een slot van een proces dat niet meer bestaat, of dat ouder is dan 7 minuten, wordt overgenomen. Na 10 minuten wachten geeft een voorlezing het op. Het commando mag daarom langer duren dan de gewone 90 seconden: tot 17 minuten. Het wachten telt mee in de minuten van de agent.

**Eén virtuele Mac voor alle onderzoeken.** Er is één virtuele Mac per machine. Een onderzoek meldt zich bij de start aan en houdt de virtuele Mac zo het hele onderzoek bezet, ook als het even geen sessie heeft, zoals tijdens de veegronde, tussen twee rondes en na een pauze. `pending` warmt een virtuele Mac op met de run erbij en meldt haar daarmee ook aan.

**Een site op deze machine.** Voor de virtuele Mac is `localhost` van de eigen machine een andere machine. Draait de site op `localhost`, `127.0.0.1` of `[::1]`, dan opent loep daarom voor de duur van de voorlezing een weg terug, met `ssh -R`: dezelfde poort in de virtuele Mac komt uit bij dezelfde poort op de eigen machine. Dat geldt voor elke poort op deze machine die bij de scope van de run hoort, ook die van een ingesloten venster, en voor geen andere. Een andere naam voor de eigen machine, zoals `site.localhost` of `site.test`, weigert het sessiecommando zonder kosten. Een poort onder 1024 kan de virtuele Mac niet openen; dan zegt het commando dat.

**Niet beschikbaar.** Draait de virtuele Mac niet, dan antwoordt het commando meteen dat VoiceOver niet beschikbaar is en dat de agent verder werkt zoals zonder. Het kost dan niets, net als een toestand die Safari niet kan naspelen. De opdrachten aan de agents (`templates/gereedschap.md`, `beoordeel.md`, `verifieer.md`, `afmaak.md`) zeggen wanneer ze het gebruiken: waar de nagebootste lezer zegt "probeer het met een echte schermlezer", en waar het oordeel afhangt van wat een schermlezer werkelijk voorleest, voordat ze `mens nodig` schrijven.

**Opstarten in een onderzoek.** De regie start de virtuele Mac tegelijk met de veegronde, als `loep audit check-tools` zegt dat hij er is, en stopt hem na de laatste fase met agents, als dit onderzoek hem startte en er geen ander onderzoek op deze machine loopt. Het commando `estimate` zegt hetzelfde als de virtuele Mac is ingericht.

## Wat het kost

| Wat | Hoeveel |
|---|---|
| Schijf | 20 GB ophalen, daarna 27 GB in de map van lume |
| Geheugen | 6 GB toegewezen; het proces neemt 2 tot 6 GB op de machine. Met 4 GB werkte het één keer ook |
| Tijd tot de eerste meting | 9 minuten als de eerste start goed gaat, 20 tot 30 minuten als een herstart nodig is |
| Tijd per `read` | 40 tot 50 seconden; als sessiecommando met een proefpagina 52 tot 58 seconden |

## De stilstand bij de eerste spraak

De eerste keer dat er na het opstarten spraak naar de geluidsuitvoer gaat, staat de hele virtuele Mac ruim 4 minuten stil (232 tot 243 seconden gemeten). Dat gebeurt in de meeste starts. Het is de hele gast en niet één wachtend commando: een losse teller in de gast heeft hetzelfde gat. Valt de stilstand in de eerste zin van VoiceOver zelf, dan loopt het venstersysteem van de gast in ongeveer de helft van de gevallen voorgoed vast. Zonder maatregel was 4 van de 10 starts onbruikbaar.

`start` vangt dat zo op:

1. Wachten tot de gast rustig is: ingelogd, en de load over een minuut onder de 3. Dat duurt meestal 4 minuten.
2. Een gesproken opwarming: drie zinnen met `say`, met 8 seconden ertussen. De stilstand valt dan in `say`. Het zijn er drie omdat de stilstand soms pas begint nadat de eerste zin klaar is.
3. VoiceOver één keer aan en uit.
4. Mislukt de opwarming, dan sluit `start` de virtuele Mac af en begint opnieuw, hooguit drie starts.

Met de opwarming ging 7 van de 8 starts in één keer goed. De achtste ving de herstart op.

Eenmaal opgewarmd blijft de virtuele Mac warm zolang hij draait: na een half uur niets doen gaf `read` hetzelfde antwoord in dezelfde tijd. Pauzeren en hervatten kan lume 0.6.1 niet; warm houden is laten draaien.

Wat is uitgesloten als oorzaak:

- Het geheugen van de machine: het gebeurt ook met driekwart van het geheugen vrij en zonder ander werk.
- Het tekstpaneel van VoiceOver: uitzetten gaf dezelfde stilstand.
- Het welkomstvenster van VoiceOver: dat staat uit.
- Geluid op zich: een systeemgeluid afspelen geeft geen stilstand, spraak naar een bestand ook niet. Alleen spraak naar de geluidsuitvoer.

Wat niet is uitgezocht: of het aan het virtuele geluidsapparaat ligt of aan de spraaksynthese, en of het wegblijft met een venster aan de virtuele Mac. lume heeft geen optie om het geluidsapparaat weg te laten.

## Geen route naar de virtuele Mac

loep werkt in de virtuele Mac via `/usr/bin/ssh`, het programma van macOS zelf, en niet via `lume ssh`. macOS kan loep en lume van het lokale netwerk houden, maar laat zijn eigen programma's toe. Op één machine werd node ruim vijf uur geweigerd, terwijl `/usr/bin/ssh` en `/usr/bin/nc` vanuit dezelfde processen steeds verbinding kregen.

Soms meldt lume dat de virtuele Mac draait, terwijl elke verbinding vanuit loep "No route to host" geeft. Dat kan twee dingen betekenen:

- **macOS laat dit proces niet toe tot het lokale netwerk.** De virtuele Mac is dan in orde. macOS staat zijn eigen programma's toe, en opdrachten die uit Terminal of via ssh zijn gestart. Bij andere programma's telt de toestemming van de app waaronder ze zijn gestart (zie [TN3179](https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy) van Apple). Waardoor macOS weigert, is niet altijd bekend. Op één machine is het gezien nadat die app was gestopt, maar ook terwijl hij nog draaide, en ook met de toestemming aan. Opnieuw starten van de virtuele Mac helpt niet.
- **Het netwerk van de virtuele Mac is weg.** Dan komt geen enkel programma er nog bij, en kan stoppen en opnieuw starten helpen.

loep houdt ze uit elkaar door dezelfde verbinding ook te proberen met `/usr/bin/nc`, het programma van macOS zelf. Een `nc` van Homebrew telt niet: daarvoor geldt dezelfde toestemming als voor loep. Ook `nc` kan een paar seconden haperen. Daarom is één gelukte verbinding in die minuut genoeg om te weten dat de virtuele Mac er is.

- Komt `nc` er wel bij, dan laat `start` de virtuele Mac draaien. Start loep opnieuw vanuit Terminal of een ander programma dat toegang heeft, of kijk onder Systeeminstellingen > Privacy en beveiliging > Lokaal netwerk.
- Komt ook `nc` er een minuut lang geen enkele keer bij, dan stopt `start` de virtuele Mac en start hem één keer opnieuw. Afsluiten van binnenuit kan niet, want het commando daarvoor komt niet aan, dus dat gaat met `lume stop`. Geeft de virtuele Mac na de nieuwe start weer 4 minuten lang dezelfde fout, dan stopt `start` met proberen.

`voiceover stop` gebruikt in beide gevallen meteen `lume stop`.

`start` stopt een virtuele Mac die het niet kan bereiken nooit als een ander hem gebruikt. Dat is zo als een andere run is aangemeld, als een voorlezing loopt, of als een andere run op deze machine nog sessies heeft. Dan eindigt `start` met afsluitcode 1, zegt het wie dat is, en blijft de virtuele Mac aan. Hetzelfde geldt voor een virtuele Mac die al draaide en om een andere reden 5 minuten geen antwoord over ssh geeft. Die 5 minuten zijn langer dan de stilstand bij de eerste spraak, waarin een verbinding afwisselend niets, "Host is down" en "No route to host" geeft: daar grijpt `start` niet op in.

Loopt er al een `start` van een ander proces, dan wacht een tweede `start` tot die klaar is. Een virtuele Mac die opwarmt, geeft minuten geen antwoord, en de tweede zou hem anders voor kapot houden.

`pending` en `status` melden de fout, maar starten de virtuele Mac niet zelf opnieuw: dat duurt 9 tot 30 minuten en is aan wie het onderzoek leidt.

## Wat er in de virtuele Mac is ingesteld

`just voiceover-setup` (het commando `voiceover setup`) zet dit, en zegt per stap wat gedaan is en wat je zelf moet doen. De scripts staan in `toolbox/voiceover/guest/`.

| Instelling | Waarvoor |
|---|---|
| sudo zonder wachtwoord voor de gebruiker van de virtuele Mac | afsluiten en instellen over ssh |
| Automatisch inloggen, geen vergrendeling, geen slaapstand | het scherm van de gast blijft zoals het is |
| System Integrity Protection uit | de schakelaar die VoiceOver met AppleScript laat bedienen, en de systeemlijst van rechten, zijn anders niet te schrijven |
| Rechten (TCC) voor sshd, bash, zsh en osascript | toetsen sturen, de toegankelijkheidsinterface gebruiken, en Apple Events naar VoiceOver, System Events, Safari en Finder |
| Welkomstvenster van VoiceOver uit, geen herstelde vensters na een herstart | VoiceOver en Safari beginnen elke keer hetzelfde |
| node v24.21.0 in de thuismap van de gast | het script dat VoiceOver aanstuurt; een vaste versie, geen pakketten |

System Integrity Protection zet je zelf uit, in de herstelmodus van de virtuele Mac. Het geautomatiseerde `lume sip off` van lume 0.6.1 werkte hier niet. `just voiceover-setup` stopt bij deze stap met afsluitcode 1 en zegt wat je moet doen:

1. `lume run loep-voiceover --recovery-mode true` opent een venster met de herstelmodus.
2. Kies Options en Continue, en kies een taal. Bij Nederlands heten de menu's daarna anders: Utilities is Hulpprogramma's.
3. Je komt in een venster met vier keuzes, zoals "Installeer macOS Tahoe opnieuw". Kies daar niets en klik niet op "Ga door" (Continue): dat start de herinstallatie van macOS, die daarna om een beheerderswachtwoord vraagt. Ben je daar toch in beland, sluit de app dan met ⌘Q.
4. Open in de menubalk Utilities > Terminal (Hulpprogramma's > Terminal).
5. Typ `csrutil disable` en antwoord `y`. Vraagt de Terminal om een gebruiker en wachtwoord, dan is dat `lume` en `lume`.
6. Typ `shutdown -h now` en draai `just voiceover-setup` opnieuw. Die tweede keer zet het de rechten en node in de virtuele Mac; daarna meldt `just doctor` de virtuele Mac als aanwezig.

Het openbare beeld `macos-tahoe-vanilla` heeft de gebruiker `lume` met het wachtwoord `lume`. Dat wachtwoord is openbaar. De virtuele Mac is alleen vanaf de eigen machine te bereiken, maar zet er niets in wat geheim moet blijven.

lume kan gebruik melden aan de maker. `just voiceover-setup` controleert dat en zegt hoe je het uitzet (`lume config telemetry disable`); het zet zelf niets op de machine.

## Waarom niet met guidepup

Guidepup (`@guidepup/guidepup` 0.35.0, MIT) is gebouwd om VoiceOver in tests aan te sturen en is hier eerst gebruikt. Het is eruit gehaald om wat het bij een statusbericht deed:

- Na een druk op een knop bleef VoiceOver stil bij een statusgebied dat leeg begon en tekst kreeg. Aangestuurd met zijn eigen commando's en VO-spatie spreekt VoiceOver dat bericht uit.
- Dat lag niet aan de vaste voorkeuren die guidepup koppelt: zonder die voorkeuren bleef het stil. Het lag ook niet alleen aan de manier van drukken: met VO-spatie in plaats van guidepups eigen handeling bleef het stil.
- De functie van guidepup die de laatst uitgesproken zin geeft, geeft wat guidepup rond zijn eigen commando's opving. Wat VoiceOver daarna uit zichzelf zegt, komt daar niet in.

Wat er in de start of de navigatie van guidepup precies anders is, is niet uitgezocht. De gesproken opwarming en de herstart zijn van guidepup onafhankelijk.

## Wat het niet kan

- **Alleen Engelse uitspraak.** VoiceOver zegt rollen en toestanden in het Engels ("button", "invalid data"), ook op een Nederlandse pagina. Een poging met Nederlands als taal van de gast liet VoiceOver niet meer starten.
- **Alleen VoiceOver met Safari op macOS.** NVDA en JAWS zeggen het anders en draaien niet in een virtuele Mac.
- **Stilte na een handeling is zes seconden stilte.** Na `--press` luistert het commando 6 seconden. Een bericht dat later komt, is niet gehoord. De aanwijzing die VoiceOver zelf bij een onderdeel geeft ("You are currently on a button ...") telt niet als uitgesproken. Het antwoord zegt dit erbij (`silentNote`). Zie de meting in [../validatie/voiceover/README.md](../validatie/voiceover/README.md).
- **Alleen wat een agent liet voorlezen.** Wat `voiceover read` met de hand geeft, staat niet in de run. Het sessiecommando legt een waarneming vast; een agent haalt haar aan in zijn oordeel. De veegronde gebruikt VoiceOver niet.
- **Een kopie van de pagina.** De proefpagina is een bestand in de virtuele Mac met `<base href>` naar de site. Een site die haar inhoud met een verzoek naar een andere herkomst ophaalt (de bestandspagina heeft herkomst `null`), modules laadt van een server die dat niet toestaat, of haar route uit het adres leest, kan er anders uitzien dan op de site zelf. Gemeten is het op één site; zie [../validatie/voiceover/README.md](../validatie/voiceover/README.md).
- **Niets versturen.** Een melding na een geslaagde verzending hoort VoiceOver niet, ook niet in een run die naar een testomgeving mag versturen.
- **Nagespeeld met gebeurtenissen.** Klikken, invullen en toetsen gaan met gebeurtenissen in de pagina, niet met echte invoer. Wat de browser zelf op een toets doet, is alleen voor Enter, spatie en Escape nagedaan; aanwijzen zet de opmaak bij aanwijzen niet aan.
- **Een stap is een stap van VoiceOver.** VoiceOver slaat over wat het niet als onderdeel ziet, zoals een alinea zonder tekst. Stap 3 van VoiceOver is daardoor niet stap 3 van `speak`.
- **Achter een inlog niet.** De virtuele Mac heeft de sessie van `login` niet.

## Licenties

| Software | Waar | Licentie |
|---|---|---|
| lume 0.6.1 | op de machine, door de gebruiker geïnstalleerd | MIT |
| De stappen van het inrichten volgen `@guidepup/setup` 0.29.2 | overgenomen in `toolbox/voiceover/guest/provision.sh`, niet geïnstalleerd | MIT |
| Node.js v24.21.0 | in de virtuele Mac | MIT en andere, zie de licentie van Node.js |
| macOS, Safari en VoiceOver | in de virtuele Mac | van Apple; de licentie van macOS staat een virtuele Mac op Apple-hardware toe |
