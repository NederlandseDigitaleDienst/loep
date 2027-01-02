# Verantwoording onder de AVG en de AI-verordening

Soort: concept met open vragen, van 25 december 2026, op 29 december nagelopen tegen de code na versie 0.50.0. Nog niet gelezen door een functionaris gegevensbescherming (FG) of een jurist.

**Dit is een concept.** De uitspraken over de wet zijn onze lezing en nog door niemand getoetst. Er staan 22 vragen open, onder [Vragen die een mens beslist](#vragen-die-een-mens-beslist). Neem de tekst niet over als vastgesteld beleid.

Dit document is voor een organisatie die met loep een website wil onderzoeken en moet uitleggen wat er met gegevens gebeurt. Het is geen juridisch advies en geen DPIA. Het geeft wel de feiten en een ingevulde eerste versie waar een DPIA mee kan beginnen.

Drie soorten uitspraken staan hier door elkaar, en ze zijn zo te herkennen:

- Een **feit over loep** is nagelopen in de code of de beschrijving van dezelfde commit, met een verwijzing.
- Bij een **uitspraak over een regel** staat een nummer tussen vierkante haken. Dat verwijst naar [Bronnen](#bronnen), waar ook staat of de tekst zelf is gelezen of alleen een weergave ervan.
- Wat niemand die loep bouwt kan beslissen, staat als **vraag** met een letter en een nummer, zoals J1. Alle vragen staan bij elkaar onder [Vragen die een mens beslist](#vragen-die-een-mens-beslist).

## In het kort

- Een onderzoek verzamelt alles wat op de onderzochte pagina's staat, ook persoonsgegevens: namen, foto's, contactgegevens, stemmen in een video, vergaderstukken. loep zoekt daar niet naar en maakt ze ook niet onherkenbaar.
- Een agent stuurt wat hij leest en bekijkt naar de aanbieder van het taalmodel. Wie die aanbieder is, kies je zelf. Dat is de keuze met het meeste gewicht voor de AVG.
- De map van een onderzoek blijft staan tot iemand haar weggooit.
- loep is naar onze lezing een AI-systeem en valt niet in een categorie met hoog risico. De regels voor transparantie gelden wel, sinds 2 augustus 2026.
- Overheidsbeleid vraagt vooraf een risicoanalyse en bij persoonsgegevens een (pre-scan) DPIA, en verbiedt AI onder consumentenvoorwaarden. Een eigen abonnement van een medewerker past daar niet bij.

## Welke gegevens loep verwerkt

`<run>` is de map van één onderzoek, op de computer waarop loep draait.

| Gegevens | Van wie | Waar ze staan | Naar de aanbieder van het model |
|---|---|---|---|
| Kopieën van pagina's, tekst, schermafbeeldingen, documenten | Iedereen die op de site staat: medewerkers, bestuurders, bezoekers die een reactie plaatsten, mensen op foto's | `<run>/pages/`, `site-states/`, `documents/`, `observations/` | Ja, wat een agent opent of in zijn opdracht krijgt |
| Beeld en geluid | Wie in een video of opname te zien of te horen is | `<run>/media/`: beelden en een uitgeschreven tekst | De tekst en de beelden. Het geluid wordt op de eigen computer uitgeschreven |
| Bevindingen, met citaten en uitsneden van de schermafbeelding | Wie in de tekst of het beeld van een gebrek voorkomt | `<run>/verdicts/`, `evaluation.json`, `report/`, `signed/` | Ja, ook de controlerende agent leest ze |
| Antwoorden van de site op een verzonden testbericht | Mogelijk een medewerker van een live-chat | `<run>/opnames.jsonl`, woordelijk | Ja, als een agent ze nodig heeft |
| Wat te zien is achter een inlog | De gebruiker van het testaccount, en wie de site aan dat account toont | Als bij de eerste rij | Ja |
| Sessie en cookies van een testaccount | De gebruiker van het testaccount | `login-session.json`, `idle-session.json`, `secrets.json`, alleen leesbaar voor de eigenaar en buiten het zegel | Nee. Agents zien een vervanging ([methode.md](methode.md#een-mailbox)) |
| Mail aan het adres van de run | Afzender en ontvanger van testmail | `<run>/mailbox/`, zonder geheimen | De mail zelf niet, wel een pagina die via de mail opengaat |
| Naam en functie van wie iets verklaart, beantwoordt, bijstelt, besluit of tekent | Medewerkers van de organisatie | `manifest.json`, `declaration.json`, `antwoorden/`, `bijstellingen/`, `besluiten/`, `signed/signature.json`, `evidence-index.json` | Ja, als het in een gesprek met een assistent gebeurt. Nee, als je het zelf in een terminal intypt |
| Namen van mappen en bestanden op de computer waarop loep draait | Wie op die computer werkt, en wie in zo'n naam voorkomt | Op die computer zelf, en in het logboek van een agent die ze opvraagt | Alleen als een agent zelf in zulke mappen kijkt. Voor 0.50.0 ook zonder dat, zie [hieronder](#de-computer-van-de-onderzoeker) |
| Opdracht en uitvoer van elke agent | Alles hierboven kan erin staan | `<run>/agent-logs/`, en bij het harnas `~/onderzoeken/.loep/` | Komt daarvandaan |

Het rapport en de verklaring noemen van een medewerker alleen de functie. De naam blijft in de run ([methode.md](methode.md#wie-vastlegt)).

Een site kan ook **bijzondere persoonsgegevens** tonen, zoals een ervaringsverhaal van een patiënt of een foto waaruit een geloof blijkt. Op de site van een overheid voor zorg, jeugd of asiel is dat te verwachten. loep heeft geen filter dat zulke pagina's overslaat. De eigenaar kan ze bij de afbakening uitsluiten.

### Wat er verder de computer verlaat

- **Naar de onderzochte site** gaan bezoeken, zoals van elke bezoeker. Diensten die in de pagina zijn ingesloten, krijgen die ook. Versturen doet loep alleen op de eigen machine of een vooraf verklaarde testomgeving, met vaste, verzonnen testwaarden ([methode.md](methode.md#versturen)).
- **Naar de makers van loep** gaat niets vanzelf. Een meetblad insturen gebeurt pas na een uitdrukkelijk ja, en er staat geen site en geen persoon op. De uitzondering zijn metingen met `loep dev meting` op de testsites van loep, op een machine waar iemand daarvoor zelf een kloon van de verzameling klaarzette ([harnas.md](harnas.md#de-meetbladen-van-een-meting)). Wie het naast een openbaar rapport legt, kan soms wel zien welk onderzoek het was ([meetblad.md](meetblad.md)). De toets van die verzameling aan de AVG en de Woo staat open in [PLAN.md](../PLAN.md).
- **Op internet** komt een rapport alleen als iemand erom vraagt. De uitsneden en citaten gaan dan mee. Een gezicht of naam in een uitsnede wordt daarmee opnieuw gepubliceerd.
- **Naar de aanbieder van je eigen assistent** gaat het gesprek waarin je het onderzoek aanvraagt, met je naam en functie als je die daarin noemt. Legt de assistent je de uitkomst uit, dan leest hij ook het rapport en de bevindingen. Hij zit niet achter de grens van loep. Dat kan een andere aanbieder zijn dan die van de beoordelende agents.
- **Voor installatie** haalt loep programma's en het spraakmodel op. Daar gaan geen gegevens van een onderzoek in mee.

De [snelle meting](methode.md#de-snelle-meting) gebruikt geen taalmodel. Wat ze verzamelt, blijft op de computer. Is het gebruik van een model nog niet goedgekeurd, dan kan die al wel.

### Wat loep al doet om het te beperken

Elke agent die loep start, zit achter een grens van het besturingssysteem en bereikt alleen de aanbieder van het model. De grens ziet het adres en niet de inhoud. Wat ze verder niet tegenhoudt, staat in [SECURITY.md](../SECURITY.md#de-grens-om-een-agent).

Claude Code stuurt standaard gebruiksgegevens naar Anthropic en naar een dienst voor logboeken, zonder de inhoud van het gesprek [17]. loep zet dat uit bij elke Claude Code die het zelf start ([harnas.md](harnas.md#claude-code-gebruiken)). In je eigen Claude Code, waarin je het onderzoek aanvraagt, moet je dat zelf doen.

De sessies van de beoordelende agents worden niet bewaard buiten de run. Een assistent die je zelf start, volgt je eigen instellingen.

### De computer van de onderzoeker

Een agent draait op de computer van wie het onderzoek doet. Wat hij daar leest, gaat naar de aanbieder van het model. Dat geldt ook voor de namen van mappen en bestanden, en in zo'n naam kan een cliënt, een collega of een dossier staan.

Wat een agent kan zien, verschilt per versie:

- **Voor 0.50.0** nam een agent de hele thuismap als project als die zelf een git-repository was, ook een lege. Claude Code stuurde dan de namen van mappen mee naar het model, en OpenCode liep door alle mappen. Een agent kon ook andere onderzoeken lezen.
- **In 0.50.0** zit elke agent achter een grens die persoonlijke mappen afsluit ([#1019](https://github.com/NederlandseDigitaleDienst/loep/pull/1019)), en heeft elke werkmap een eigen, lege repository ([harnas.md](harnas.md#een-eigen-project-per-site)). Andere onderzoeken bleven leesbaar: in metingen las een agent uitkomsten van een ander onderzoek, en vroeg een andere agent de namen van alle onderzoeken op.
- **Na 0.50.0** leest een agent alleen zijn eigen onderzoek en wat hij nodig heeft om te werken ([#1040](https://github.com/NederlandseDigitaleDienst/loep/pull/1040), samengevoegd met [#1030](https://github.com/NederlandseDigitaleDienst/loep/pull/1030)). De thuismap, andere onderzoeken en andere schijven zijn dicht, ook de namen erin.

De rest van de computer blijft leesbaar, zoals `/opt` en `/etc`. Zet daar geen vertrouwelijke dossiers neer. OpenCode leest bij de start de namen in elke map boven zijn werkmap; in een proef op Linux kwam geen daarvan in een vraag aan het model. Staat de grens uit, of start iemand zelf een agent, dan geldt deze bescherming niet.

Wat dit voor eerdere onderzoeken betekent, is F6.

### Wat loep nu niet doet

- Gezichten, namen of andere persoonsgegevens onherkenbaar maken, in het bewijs of in het rapport.
- Waarschuwen als een pagina bijzondere persoonsgegevens lijkt te bevatten.
- Een onderzoek na een termijn verwijderen.
- Bijhouden welke pagina's precies naar de aanbieder zijn gegaan. Uit de waarnemingen en logboeken is dat voor een groot deel af te leiden.

## Wie welke rol heeft

De AVG noemt degene die doel en middelen bepaalt de verwerkingsverantwoordelijke, en wie namens die partij gegevens verwerkt de verwerker (artikel 4, leden 7 en 8) [1]. Dit is onze lezing. Een contract en de feitelijke gang van zaken kunnen tot een andere leiden.

| Partij | Vermoedelijke rol | Waarom |
|---|---|---|
| De organisatie die het onderzoek laat doen | Verwerkingsverantwoordelijke | Zij kiest de site, het doel, de aanbieder en wat er met het rapport gebeurt |
| Een bureau dat het onderzoek voor een ander uitvoert | Verwerker, of zelf verantwoordelijk | Hangt af van de opdracht: J2 |
| De aanbieder van het model | Verwerker, als het contract dat zegt en de aanbieder de gegevens niet voor eigen doelen gebruikt | Een standaarddienst kan een verwerker zijn [2]. Traint de aanbieder op de gegevens, dan bepaalt die zelf een doel en is dan voor dat deel verantwoordelijk (artikel 28, lid 10) [1] |
| De Nederlandse Digitale Dienst, als uitgever van loep | Geen rol bij een onderzoek van een ander | Levert broncode en ontvangt geen gegevens uit het onderzoek. Voor de verzameling van meetbladen en voor eigen onderzoeken ligt dat anders: J3 |

### De aanbieder van het model kiezen

Met een verwerker is een overeenkomst verplicht (artikel 28, lid 3) [1]. Leg voor loep in elk geval deze punten vast, of stel vast dat de voorwaarden van de aanbieder ze regelen:

1. De aanbieder gebruikt invoer en uitvoer niet om modellen te trainen of te verbeteren, ook niet na feedback.
2. De bewaartermijn van invoer, uitvoer en logboeken, met de uitzonderingen. Vraag apart naar gegevens die voor misbruikcontrole langer blijven staan.
3. Welke subverwerkers er zijn, en in welk land zij opslaan en rekenen.
4. Of medewerkers van de aanbieder invoer kunnen bekijken, en wanneer.
5. Wat er bij het einde van het contract met de gegevens gebeurt.
6. Welke gebruiksgegevens de software van de aanbieder zelf verstuurt.

Wat we over drie wegen vonden:

| Weg | Wat vaststaat | Wat je nog moet nagaan |
|---|---|---|
| VLAM, de AI-voorziening van SSC-ICT | De modellen draaien in een datacenter van de overheid [15] | Bewaartermijn, logboeken, een bestaande DPIA en wie VLAM mag gebruiken. Daarover vonden we niets openbaars: O2 |
| Anthropic, via de API met commerciële voorwaarden | Contractpartij voor de EER is de Ierse vestiging, er wordt niet getraind op invoer van klanten, en een verwerkersovereenkomst hoort bij de voorwaarden [16]. Invoer en uitvoer blijven in beginsel 30 dagen staan, langer als ze zijn gemarkeerd wegens misbruik [16] | Doorgifte buiten de EER, en of een kortere termijn mogelijk is voor het model dat je kiest. Voor sommige modellen is 30 dagen verplicht [16]. Zie J5 |
| Een abonnement voor consumenten, bij welke aanbieder ook | Bij Anthropic kan training aanstaan, en dan bewaart het bedrijf gegevens tot vijf jaar [17] | Niets: het overheidsbrede standpunt sluit consumentenvoorwaarden uit [11] |

Werkt loep met een andere aanbieder, loop dan dezelfde zes punten na. loep kan niet controleren welk model er werkelijk draait; het rapport noemt wat er is opgegeven.

## Bewaartermijnen

De AVG laat gegevens niet langer bewaren dan nodig is voor het doel (artikel 5, lid 1, onder e) [1]. loep kiest geen termijn en verwijdert niets. Ook `audit pack` bewaart alles, in één archief, en `--older` doet dat voor alle oudere onderzoeken tegelijk.

Dit is een **voorstel**. De enige termijn die uit een regel komt, is die van 36 maanden: onder het Besluit modeltoegankelijkheidsverklaring zijn testresultaten bij een verklaring ten hoogste zo oud [7].

| Wat | Voorstel | Reden |
|---|---|---|
| `login-session.json`, `idle-session.json`, `secrets.json` | Weg zodra het onderzoek klaar is | Wie het bestand heeft, is ingelogd. Buiten het zegel, dus zonder gevolg voor het bewijs |
| Testmail in de mailbox zelf | Direct na het onderzoek, met `audit mail cleanup` | Niet meer nodig |
| Een onderzoek om te verbeteren | Tot het volgende onderzoek, met een grens van 12 maanden | Daarna zegt het weinig meer over de site. De 12 maanden zijn een keuze van ons |
| Een onderzoek onder een verklaring, het hele bewijs | Tot een nieuwer onderzoek de verklaring draagt, uiterlijk 36 maanden | Zolang de verklaring erop steunt, moet na te gaan zijn waarop |
| Het afgetekende rapport en de verklaring | Volgens de selectielijst van de organisatie | Waarschijnlijk archiefstukken: J7 |
| Logboeken van het harnas, in `~/onderzoeken/.loep/` | Gelijk met de run | Bevatten dezelfde gegevens en worden snel vergeten |
| Wat bij de aanbieder van het model staat | Zo kort als het contract toelaat | Zie hierboven |

**Zegel en verwijdering botsen.** Het zegel legt van elk bewijsbestand een hash vast. Verwijder je één schermafbeelding uit een verzegeld onderzoek, dan meldt `audit verify` dat het bewijs is veranderd. Dat is de bedoeling van het zegel, maar het maakt een verzoek om verwijdering van één persoon lastig. Tot loep daar iets voor heeft, zijn er twee wegen: het hele onderzoek verwijderen, of het bestand verwijderen, opnieuw verzegelen met `audit seal --again` en een nieuwe handtekening zetten. De aantekening bij het nieuwe zegel noemt dan de reden, zonder de persoon. Die tweede weg is niet beproefd: een oordeel dat op het verwijderde bestand rust, kan daarna niet meer meetellen. Let op dat dezelfde afbeelding onder meer dan één naam in de run kan staan: loep bewaart de inhoud één keer, en die verdwijnt pas als elke naam weg is. Of dat volstaat, is J6.

Vergeet kopieën niet: reservekopieën, een gedeelde map, een verstuurd rapport en een gepubliceerd rapport.

## Sjabloon voor een DPIA

De opbouw volgt het Model DPIA Rijksdienst [6]. De koppen hebben dezelfde nummers, zodat je de tekst kunt overnemen. Wat voor elk onderzoek met loep geldt, is ingevuld. `[...]` vul je zelf in.

**Is een DPIA verplicht?** Dat is zo als een verwerking waarschijnlijk een hoog risico geeft (artikel 35, lid 1) [1]. De Autoriteit Persoonsgegevens heeft een lijst met zeventien soorten verwerkingen waarvoor het altijd moet [5]. Een websiteonderzoek vonden we daar niet als zodanig op. Volgens het model is een DPIA daarnaast waarschijnlijk nodig als twee of meer van negen Europese criteria gelden [6]. Voor loep komen in aanmerking: nieuwe technologie (altijd), grote schaal (bij een grote site of veel sites), gevoelige gegevens en kwetsbare personen (hangt af van de site). Ons advies is om er één te doen voor het gebruik van loep als geheel, en per site alleen na te gaan of die erbinnen past. Zie F1.

### A. Beschrijving van de verwerking

**1. Voorstel.** De organisatie laat met loep onderzoeken of haar websites voldoen aan de toegankelijkheidseisen. Scripts verzamelen pagina's en een taalmodel beoordeelt ze per criterium. Een tweede agent controleert de bevindingen, en een mens leest het rapport en tekent, als het een verklaring moet dragen. Het gaat om deze sites: `[...]`.

**2. Persoonsgegevens.** Zie de tabel onder [Welke gegevens loep verwerkt](#welke-gegevens-loep-verwerkt). Soorten personen op deze sites: `[...]`. Bijzondere of strafrechtelijke gegevens te verwachten op: `[...]`. Is er een deel achter een inlog, en welke gegevens toont het testaccount: `[...]`.

**3. Gegevensverwerkingen.** Verzamelen van de site, opslaan in de map van het onderzoek, laten lezen door het taalmodel, citeren en uitsnijden in het rapport, archiveren, eventueel publiceren, verwijderen.

**4. Technieken en methoden.** Een browser onder besturing van scripts, spraakherkenning op de eigen computer en een taalmodel dat tekst en beeld leest. Aanbieder en model: `[...]`. loep neemt geen besluit over een persoon en maakt geen profielen.

**5. Verwerkingsdoeleinden.** Vaststellen of de site toegankelijk is, gebreken herstellen en een toegankelijkheidsverklaring onderbouwen. Wat er over mensen op de site staat, is bijvangst en geen doel. Schrijf het doel zo concreet op. Over een proef met een AI-assistent bij een gemeente vond de Autoriteit Persoonsgegevens "ondersteuning van de medewerker" te vaag [10].

**6. Betrokken partijen.** Zie [Wie welke rol heeft](#wie-welke-rol-heeft). Verantwoordelijke: `[...]`. Verwerkers, met datum van de overeenkomst: `[...]`. Wie heeft toegang tot de map: `[...]`.

**7. Belangen.** Mensen met een beperking hebben belang bij een site die werkt. De organisatie moet kunnen aantonen hoe het ervoor staat. Wie op de site staat, heeft er belang bij dat naam en beeld niet verder gaan dan de site zelf. Overig: `[...]`.

**8. Verwerkingslocaties.** De computer waarop loep draait: `[...]`. De aanbieder van het model, met land van opslag en van verwerking: `[...]`. Bij een land buiten de EER, het adequaatheidsbesluit of de waarborg: `[...]`.

**9. Juridisch en beleidsmatig kader.** Het Tijdelijk besluit digitale toegankelijkheid overheid [8], het Besluit modeltoegankelijkheidsverklaring [7], de AI-verordening [3], het overheidsbrede standpunt over generatieve AI [11] en voor de Rijksoverheid het cloudbeleid [13]. Eigen beleid: `[...]`.

**10. Bewaartermijnen.** Voorstel onder [Bewaartermijnen](#bewaartermijnen). Vastgesteld op: `[...]`. Wie verwijdert, en wie controleert dat: `[...]`.

### B. Rechtmatigheid

**11. Rechtsgrond.** Voor een overheidsinstantie ligt een taak van algemeen belang voor de hand (artikel 6, lid 1, onder e). Die moet op een wettelijke regel rusten (lid 3) [1]. Het Tijdelijk besluit schrijft de norm en de verklaring voor [8]. Of dat ook dit onderzoek dekt, met een taalmodel erin, is J1. Een gerechtvaardigd belang is er niet voor overheidsinstanties bij de uitoefening van hun taken [1]. Voor een bedrijf kan het wel: `[...]`.

**12. Bijzondere persoonsgegevens.** Verwerken is verboden, tenzij een uitzondering geldt (artikel 9) [1]. De uitzondering voor gegevens die iemand kennelijk zelf openbaar heeft gemaakt, past alleen als die persoon het zelf deed. Een foto of verhaal dat de organisatie plaatste, valt er niet vanzelf onder: J4. Sluit zulke pagina's uit de afbakening als het onderzoek zonder kan: `[...]`.

**13. Doelbinding.** De gegevens stonden op de site om bezoekers te informeren, en worden nu gebruikt om de site te toetsen. Is dat verenigbaar: `[...]`. Gebruik het rapport niet om medewerkers te beoordelen (zie ook [Hoog risico](#hoog-risico)).

**14. Noodzaak en evenredigheid.** Voor een oordeel over contrast, tekstalternatieven of leesvolgorde moet een beoordelaar de pagina zien zoals ze is. Minder ingrijpende keuzes, en of ze zijn overwogen: alleen de snelle meting, een model op eigen servers, een kleinere steekproef, een testomgeving met verzonnen inhoud, een onderzoek door mensen. Afweging: `[...]`.

**15. Rechten van betrokkenen.** Wie niet zelf de gegevens gaf, moet in beginsel worden geïnformeerd (artikel 14). Dat hoeft niet als het onmogelijk blijkt of onevenredig veel moeite kost (lid 5, onder b), en dan zijn wel andere maatregelen nodig, zoals openbare informatie [1]. Voorstel: een alinea in de privacyverklaring van de site. Tekst en datum: `[...]`. Een verzoek om inzage, verwijdering of bezwaar komt binnen bij: `[...]`.

### C en D. Risico's en maatregelen

**16 en 17.** De kans en de ernst moet de organisatie zelf inschatten. De laatste kolom zegt wat loep niet oplost.

| Risico | Wat loep doet | Wat de organisatie moet doen |
|---|---|---|
| De aanbieder gebruikt of bewaart gegevens anders dan bedoeld | Agents bereiken alleen de aanbieder | Contract, instellingen en gebruiksgegevens nalopen |
| Bijzondere gegevens gaan naar de aanbieder | Niets | Pagina's uitsluiten, of een model op eigen servers kiezen |
| Naam of gezicht wordt opnieuw gepubliceerd in het rapport | Medewerkers die tekenen of besluiten staan er alleen met hun functie in | Uitsneden en citaten bekijken voor publicatie |
| Achter een inlog komen gegevens van echte mensen in beeld | Vraagt een testaccount en schermt geheimen af | Alleen een testomgeving met verzonnen gegevens |
| Namen van mappen of bestanden van de onderzoeker gaan mee naar de aanbieder | Een agent leest na 0.50.0 alleen zijn eigen onderzoek, en niets uit de thuismap dat hij niet nodig heeft | Een versie na 0.50.0 gebruiken, en geen dossiers buiten de thuismap leesbaar laten |
| Een pagina geeft een agent verborgen opdrachten | Grens om de agent, controle van elk oordeel | Een aparte computer of gebruiker zonder andere dossiers |
| De map wordt langer bewaard of breder gedeeld dan nodig | Geheimen alleen leesbaar voor de eigenaar | Schijf versleutelen, toegang regelen, een datum voor verwijdering in de agenda |
| Een fout oordeel komt in een openbare verklaring | Verwijst naar bewijs, tweede agent, vermeldt beperkingen en nauwkeurigheid | Een deskundige bevindingen laten nalopen voor het tekenen |
| `[...]` | | |

Advies van de FG (artikel 35, lid 2) [1]: `[...]`. Advies van de CISO: `[...]`. Restrisico, en wie het accepteert: `[...]`. Blijft er een hoog risico over, dan hoort een voorafgaande raadpleging van de Autoriteit Persoonsgegevens erbij (artikel 36) [1]. Opnieuw bekijken bij een andere aanbieder, een ander model of een ander soort site, en uiterlijk op: `[...]`.

## De AI-verordening

De AI-verordening geldt naast de AVG (artikel 2, lid 7) [3]. Verordening (EU) 2026/1744 heeft haar in juli 2026 gewijzigd [4]. Teksten van daarvoor noemen soms oude data.

### Is loep een AI-systeem, en wie is wie?

loep laat een taalmodel uit invoer oordelen afleiden, met een zekere mate van zelfstandigheid. Daarmee past het in de definitie van artikel 3, punt 1 [3]. De snelle meting past daar naar onze lezing niet in: die bestaat uit vaste regels.

- Wie loep onder eigen verantwoordelijkheid gebruikt, is **gebruiksverantwoordelijke** (punt 4).
- Wie een AI-systeem ontwikkelt en onder eigen naam in de handel brengt of in gebruik stelt, is **aanbieder** (punt 3). Voor loep is dat vermoedelijk de Nederlandse Digitale Dienst, in elk geval bij eigen gebruik: ook dat is "in gebruik stellen" (punt 11). Of gratis broncode publiceren door een overheidsdienst telt als "in de handel brengen", hangt af van de vraag of dat een handelsactiviteit is (punt 10): J8.
- De maker van het taalmodel is aanbieder van een AI-model voor algemene doeleinden, met eigen verplichtingen. Die gaan niet op loep over.
- Pas je loep aan en breng je het onder je eigen naam uit, dan kun je zelf aanbieder worden. De richtsnoeren van de Europese Commissie zeggen dat voor wie een bestaand generatief systeem wijzigt [9].

Een open licentie helpt hier niet. De uitzondering voor open source geldt niet voor systemen die onder artikel 50 vallen (artikel 2, lid 12) [3].

### Hoog risico

Een systeem heeft een hoog risico als het onder een gebied van bijlage III valt, zoals biometrie, onderwijs, werk, essentiële diensten, rechtshandhaving of migratie, of een veiligheidsonderdeel is van een gereguleerd product (artikel 6) [3]. loep beoordeelt pagina's en geen mensen, en geen van die gebieden noemt dat. **Onze lezing: geen hoog risico.**

De grens ligt bij het gebruik. Zou een werkgever de bevindingen gebruiken om te volgen hoe een redacteur of ontwikkelaar presteert, dan komt punt 4, onder b, van bijlage III in beeld, over toezicht op werknemers. Spreek af dat dat niet gebeurt. De regels voor bijlage III gelden sinds de wijziging vanaf 2 december 2027 [4].

### Transparantie

Artikel 50 geldt sinds 2 augustus 2026. Voor de machineleesbare markering kregen systemen die er toen al waren tot 2 december 2026 [4]. De eerste versie van loep is van oktober 2026, dus op dat uitstel kan loep niet rekenen.

| Plicht | Voor wie | Hoe loep ervoor staat |
|---|---|---|
| Mensen weten dat ze met AI te maken hebben (lid 1) | Aanbieder | Speelt bij de assistent, niet bij het rapport. Wie loep in Claude Code of OpenCode gebruikt, weet dat |
| Door AI gemaakte tekst is machineleesbaar gemarkeerd (lid 2) | Aanbieder | `evaluation.json` onder `aiGenerated`, en trefwoorden in de metadata van de pdf en het HTML-rapport ([methode.md](methode.md#de-handtekening)). De verklaring heeft zo'n markering niet. Of trefwoorden genoeg zijn, is J9 |
| Wie door AI gemaakte tekst publiceert over een zaak van algemeen belang, zegt dat erbij (lid 4) | Gebruiksverantwoordelijke | Het rapport en de verklaring zeggen dat een taalmodel elk criterium heeft beoordeeld |
| De melding is duidelijk en toegankelijk, uiterlijk bij het eerste contact (lid 5) | Beide | Staat in het rapport in tekst. Of ze vroeg genoeg komt, moet een lezer beoordelen: J9 |

Lid 4 kent een uitzondering als een mens de tekst heeft nagekeken en iemand de redactionele verantwoordelijkheid draagt. Leun daar niet op. Volgens weergaven van de richtsnoeren moet zo'n controle ten minste de feiten omvatten, en is vluchtig goedkeuren te weinig [9]. `audit sign` legt vast dat iemand het rapport heeft gelezen, en meer niet. Haal de vermelding dus nooit weg, ook niet uit een rapport dat is getekend.

### AI-geletterdheid

Aanbieders en gebruiksverantwoordelijken nemen maatregelen om de AI-geletterdheid van hun personeel te bevorderen (artikel 4, zoals gewijzigd) [3]. Wie met loep werkt, moet minstens weten:

- dat een oordeel fout kan zijn, en waar het rapport de nauwkeurigheid en de beperkingen noemt;
- wat er naar de aanbieder gaat, en dat een naam noemen in een gesprek daar ook onder valt;
- wat een handtekening betekent, en wat er eerst nagelopen moet worden;
- welke accounts en modellen zijn toegestaan.

[gebruik.md](gebruik.md) en [methode.md](methode.md#beperkingen) zijn daar bruikbaar voor. Leg vast wie ze heeft gelezen.

### Toezicht en register

Nederland had volgens een overzicht van september 2026 nog geen uitvoeringswet bij de Tweede Kamer liggen [14]. Welke toezichthouder over artikel 50 gaat, is dus nog niet bij wet geregeld. Ga dit na voordat je het overneemt.

Opname in het Algoritmeregister is volgens het kabinet verplicht voor systemen met een hoog risico of veel impact, en voor andere aan te raden [12]. Wij raden opname aan: het is weinig werk en het antwoordt op vragen van buiten. Zie O4.

## Beleid voor de overheid

Het **overheidsbrede standpunt over generatieve AI** van april 2025 geldt voor alle overheidsorganisaties, en voor externe partijen die voor hen werken [11]. Een nieuwere versie vonden we niet.

| Wat het standpunt vraagt | Wat dat voor loep betekent |
|---|---|
| Een duidelijk doel en vooraf een risicoanalyse | Per organisatie te doen. Dit document is een begin |
| Bij persoonsgegevens een (pre-scan) DPIA, en die is dan verplicht [12] | Gebruik het sjabloon hierboven |
| Geen AI onder consumentenvoorwaarden, ook niet door een medewerker op eigen houtje | Geen privéabonnement voor een onderzoek, ook niet om iets te proberen op een openbare site |
| Afspraken met de leverancier over delen, bewaren en trainen | De zes punten onder [De aanbieder van het model kiezen](#de-aanbieder-van-het-model-kiezen) |
| Voorkeur voor open modellen, open source en Europese toepassingen | loep is open source en werkt met elk model dat OpenCode kent en dat afbeeldingen leest. Een ander model kan slechter oordelen: kijk of er een meting van is |

Het **cloudbeleid van juli 2026** geldt voor de Rijksoverheid [13]. Bij persoonsgegevens in een publieke cloud vraagt het een pre-scan en een DPIA, en opslag en verwerking binnen de EER of Zwitserland. Bijzondere persoonsgegevens horen er liever niet. Een taalmodel noemt het niet, maar het geldt ook voor software als dienst. Een rechtstreekse aansluiting op een Amerikaanse aanbieder is daar moeilijk mee te rijmen: J5.

Voor informatiebeveiliging geldt de BIO2, die sinds augustus 2026 via de Cyberbeveiligingswet wettelijk is verankerd [18]. Wat dat voor de computer met onderzoeken betekent, hoort bij de CISO: O3.

## Vragen die een mens beslist

### Voor een jurist

- **J1.** Dragen het Tijdelijk besluit en de taak van de organisatie de verwerking als rechtsgrond, ook voor het deel dat een taalmodel doet en voor een onderzoek zonder verklaring?
- **J2.** Welke rol heeft een bureau dat loep voor een opdrachtgever draait, en is de modelaanbieder dan subverwerker?
- **J3.** Heeft de Nederlandse Digitale Dienst als uitgever ergens een rol onder de AVG, bijvoorbeeld voor de verzameling van meetbladen?
- **J4.** Welke uitzondering van artikel 9 past op bijzondere gegevens die de organisatie zelf op haar site zette? Past er geen, mag zo'n pagina dan alleen met een model op eigen servers worden onderzocht?
- **J5.** Mag een aanbieder buiten de EER worden gebruikt? Het adequaatheidsbesluit voor de Verenigde Staten gold in november 2026 nog, maar er loopt een hogere voorziening [19].
- **J6.** Wat moet er gebeuren met een verzegeld onderzoek als iemand vraagt om verwijdering of bezwaar maakt?
- **J7.** Zijn het rapport en het bewijs archiefstukken, en welke categorie van de selectielijst geldt? De Archiefwet 2026 treedt volgens de aankondiging op 1 januari 2027 in werking [20].
- **J8.** Is de Nederlandse Digitale Dienst aanbieder in de zin van de AI-verordening door loep als broncode te publiceren?
- **J9.** Voldoen de markering en de vermeldingen aan artikel 50, leden 2, 4 en 5?
- **J10.** Is de lezing "geen hoog risico" juist, en is een schriftelijke vastlegging daarvan gewenst?

### Voor een FG

- **F1.** Is een DPIA verplicht, en kan er één voor alle sites van de organisatie dienen?
- **F2.** Is informeren via de privacyverklaring van de site genoeg, met een beroep op artikel 14, lid 5?
- **F3.** Zijn de voorgestelde bewaartermijnen houdbaar? Hoort het volledige bewijs wel 36 maanden te blijven, of volstaat na een tijd het rapport?
- **F4.** Welke pagina's of sites horen niet naar een extern model te gaan?
- **F5.** Hoort deze verwerking als aparte regel in het register van verwerkingen (artikel 30) [1], of past ze bij een bestaande?
- **F6.** Bij een versie voor 0.50.0 gingen namen van mappen uit de thuismap mee naar het model, als die thuismap een git-repository was. Tot en met 0.50.0 kon een agent ook de namen en uitkomsten van andere onderzoeken lezen. Vraagt dat nog iets van een organisatie die zo heeft gewerkt?

### Voor de organisatie

- **O1.** Welke aanbieder en welk model zijn toegestaan, en wie beheert het account?
- **O2.** Als dat VLAM is: wat zegt SSC-ICT over bewaren, logboeken en de DPIA?
- **O3.** Op welke computer draait loep, en is de CISO akkoord?
- **O4.** Komt loep in het Algoritmeregister?
- **O5.** Wie bekijkt uitsneden en citaten voordat een rapport openbaar wordt?
- **O6.** Wie verwijdert onderzoeken als de termijn voorbij is?

## Aannames

Klopt een van deze aannames voor jou niet, dan verandert ook de rest.

- De organisatie onderzoekt haar eigen site, of doet dat in opdracht van de eigenaar.
- De site is openbaar. Achter een inlog wordt alleen een testaccount gebruikt.
- loep draait op een computer van de organisatie en niet in een gedeelde cloudomgeving.
- De grens om de agents staat aan. De assistent waarmee je praat, bedient loep en beoordeelt zelf niets. Op macOS is die grens alleen beproefd met OpenCode, op één Mac, en nog niet met Claude Code.
- Er is geen aanbieder in de keten die we niet kennen. Een eigen startscript of proxy kan er een toevoegen.

## Bronnen

Alles is geraadpleegd op 25 december 2026. "Gelezen" betekent dat de genoemde delen in de officiële tekst zijn gelezen. "Weergave" betekent dat we een kopie of een samenvatting van een ander gebruikten, omdat de officiële tekst niet of niet volledig te openen was. **Een jurist moet die laatste eerst in de bron nalopen.**

| Nr. | Bron | Hoe nagegaan |
|---|---|---|
| 1 | AVG, [Verordening (EU) 2016/679](https://eur-lex.europa.eu/legal-content/NL/TXT/HTML/?uri=CELEX:02016R0679-20160504) | Gelezen in de geconsolideerde tekst op EUR-Lex: artikelen 4, 5, 6, 9, 14, 28, 30 en 35, lid 1 tot en met 3. Artikel 36 niet gelezen: de tekst brak daarvoor af |
| 2 | EDPB, [Richtsnoeren 07/2020](https://www.edpb.europa.eu/system/files/2023-10/edpb_guidelines_202007_controllerprocessor_final_nl.pdf) over verwerkingsverantwoordelijke en verwerker, par. 30 en 40 | Gelezen |
| 3 | AI-verordening, [Verordening (EU) 2024/1689](https://eur-lex.europa.eu/eli/reg/2024/1689/oj?locale=nl) van 13 juni 2024 | Artikelen 2, 3, 4, [50](https://ai-act-service-desk.ec.europa.eu/en/ai-act/article-50) en bijlage III bij de [servicedesk van de Europese Commissie](https://ai-act-service-desk.ec.europa.eu/en/ai-act/article-3), in het Engels en bijgewerkt tot 27 juli 2026. Niet in het Publicatieblad zelf |
| 4 | [Verordening (EU) 2026/1744](https://eur-lex.europa.eu/legal-content/NL/TXT/HTML/?uri=OJ%3AL_202601744) van 8 juli 2026, Publicatieblad van 24 juli 2026 | Overwegingen gelezen. De artikelen met de data als [weergave](https://cypheron.cz/en/resources/ai-act/omnibus-2026) |
| 5 | Autoriteit Persoonsgegevens, lijst van verwerkingen met verplichte DPIA, Stcrt. 2019, 64418 | [Engelse kopie bij de EDPB](https://edpb.europa.eu/sites/default/files/decisions/nl_2020-09-02_-_dpia_list_nl_sa_-_national_decision_en.pdf) |
| 6 | [Model DPIA Rijksdienst](https://www.kcbr.nl/sites/default/files/2026-08/088_T1_20260818%20Model%20DPIA%20Rijksdienst.pdf), bestand van 18 augustus 2026 | Gelezen. Het versienummer vonden we niet |
| 7 | Besluit modeltoegankelijkheidsverklaring, [Stcrt. 2026, 515](https://zoek.officielebekendmakingen.nl/stcrt-2026-515.pdf), in werking sinds 1 oktober 2026 | Gelezen |
| 8 | Tijdelijk besluit digitale toegankelijkheid overheid, [Stb. 2018, 141](https://zoek.officielebekendmakingen.nl/stb-2018-141.html), artikelen 3 en 4 | Gelezen, in de versie van 2018. Latere wijzigingen niet nagelopen |
| 9 | Europese Commissie, richtsnoeren bij artikel 50, C(2026) 5054 van 20 juli 2026, bekendgemaakt als [C/2026/6005](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=OJ%3AC_202606005) op 12 november 2026 | De versie van juli deels gelezen. Wat erin staat over controle door een mens, als [weergave](https://ai-resources.eu/soft-law/transparency-guidelines-art-50/). De versie van november niet gelezen |
| 10 | Autoriteit Persoonsgegevens, advies van 13 juli 2026 na voorafgaande raadpleging over een AI-assistent bij een gemeente | [Weergave](https://www.frijlande.nl/nieuws/ap-advies-na-voorafgaande-raadpleging/) |
| 11 | Overheidsbreed standpunt voor de inzet van generatieve AI, brief van 22 april 2025, [Kamerstuk 26 643, nr. 1331](https://zoek.officielebekendmakingen.nl/kst-26643-1331.html) | [Gelezen](https://www.tweedekamer.nl/downloads/document?id=2025D18124) |
| 12 | Antwoorden op vragen over dat standpunt, 29 augustus 2025, Kamerstuk 26 643, nr. 1385, vragen 2, 29 en 40 | [Gelezen](https://www.tweedekamer.nl/downloads/document?id=2025D36083) |
| 13 | [Rijksbreed cloudbeleid 2026](https://www.tweedekamer.nl/downloads/document?id=2026D35295), 3 juli 2026 | Gelezen |
| 14 | [Overzicht van de uitvoeringswet](https://debleep.nl/dossier/uwai/), stand 11 september 2026 | Weergave |
| 15 | Kamerstuk over [VLAM](https://www.tweedekamer.nl/downloads/document?id=2026D68218) | Gelezen |
| 16 | Anthropic, [commerciële voorwaarden](https://www.anthropic.com/legal/commercial-terms), [bewaartermijnen](https://privacy.claude.com/en/articles/7996866) en [bewaring per model](https://platform.claude.com/docs/en/manage-claude/api-and-data-retention) | Gelezen. Opgave van de aanbieder zelf |
| 17 | Anthropic, [gegevensgebruik van Claude Code](https://code.claude.com/docs/en/data-usage) | Gelezen. Opgave van de aanbieder zelf |
| 18 | [Bericht over de BIO2 en de Cyberbeveiligingswet](https://www.bio-overheid.nl/nieuws/cyberbeveiligingswet-in-werking-bio2-wettelijk-verankerd/) | Bericht gelezen, wet niet |
| 19 | Uitvoeringsbesluit (EU) 2023/1795 en zaak C-703/25 P | Weergave, stand 20 november 2026 |
| 20 | Archiefwet 2026, Stb. 2026, 149 | Bekendmaking en nieuwsbericht. Het besluit over de inwerkingtreding niet gezien |

Twee dingen zijn niet gelezen omdat ze niet te openen waren: de randvoorwaarden voor generatieve AI van de Autoriteit Persoonsgegevens (consultatieversie van mei 2025) en het volledige advies achter nummer 10. Beide zijn voor een FG de moeite waard.
