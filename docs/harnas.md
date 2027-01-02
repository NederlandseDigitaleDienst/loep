# Het harnas

Soort: beschrijving

Elk volledig onderzoek draait in het harnas; een andere manier is er niet. Je bedient het zelf vanaf de opdrachtregel, of je vraagt het aan een AI-assistent met de skill `nldd-a11y-audit`, die dezelfde commando's draait (zie [gebruik.md](gebruik.md)).

Het harnas laat loep een backlog van sites afwerken zonder dat je bij elke stap achter een venster hoeft te zitten. Voor elke site start het één regie: een agent die de procedure in `templates/regie.md` volgt en loep aanroept. Waar alleen een mens kan beslissen, stopt de regie en laat een vraag achter. Je draait dan het commando dat erbij staat, en `resume` gaat verder.

loep schrijft nooit in de map van een run. Het zegel van loep dekt het bewijs daarin, dus alles wat het harnas bijhoudt staat ernaast, in `~/onderzoeken/.loep/`.

## Installeren

Het harnas zit in de toolbox; er is niets extra's te installeren. Het commando `loep` zelf maak je met `npm link` in `toolbox/`, één keer na het ophalen van de repository. Draai je loep liever zonder link, dan werkt `node toolbox/src/cli.ts` in plaats van `loep` overal in deze uitleg. Begin met `loep doctor`. Dat controleert wat een run nodig heeft: node, de toolbox, de werkstroom, de pluginversie, of de [grens om een agent](#de-grens-om-een-agent) houdt, je standaard voor nieuwe sites, de agents uit de backlog, de vrije schijfruimte, de backlog en of de stand nog leest. Onder 15 GB vrij begint loep geen run: `run` weigert dan met de vrije ruimte erbij, en `LOEP_MIN_FREE_GB` verzet die grens voor een machine waar je zelf oplet. Die vloer is voor de laatste site die start. Met `--sites 3` telt `run` 2 GB extra op voor elke site na de eerste, want drie runs die tegelijk op dezelfde ruimte beginnen lopen de schijf vol halverwege; `LOEP_GB_PER_RUN` verzet dat getal. Voor een run die al begon ligt de vloer op 5 GB: die schreef het meeste al, en `run`, `resume` en een volgende beurt gaan tot die grens gewoon verder. Een lagere `LOEP_MIN_FREE_GB` geldt ook daar. Een run die al loopt stopt niet als de schijf onder de vloer komt, want uren weggooien kost meer dan het stukje ruimte dat zo'n run nog schrijft. loep schrijft het in `loep.log`, en `loep status` en `loep watch` zeggen het met de vrije ruimte erbij. Eindigt de run terwijl de schijf nog onder de vloer zit, dan blijft die regel in `loep status` staan tot de volgende start van de site. Met `--probe` laat `doctor` elk model een getal in een afbeelding lezen.

## Agent en model

loep werkt standaard met [OpenCode](https://opencode.ai/). Het model kies je zelf, van een provider waar je toegang toe hebt. Claude Code kan ook. loep levert geen van beide mee.

Installeer eerst [OpenCode](https://opencode.ai/docs/). Stel daarna je keuze één keer in. Het commando `loep` heb je na `npm link`, zie [Installeren](#installeren). Zonder link gebruik je `node toolbox/src/cli.ts setup`, vanuit de map van loep.

```
opencode auth login     # als je nog geen provider hebt ingesteld
loep setup
```

`loep setup` vraagt welke agent en welk model je wilt, en noemt de modellen uit je eigen OpenCode. Daarna maakt loep een afbeelding met een willekeurig getal, en het model moet dat getal lezen. Een onderzoek bekijkt schermafbeeldingen, dus het model moet afbeeldingen kunnen zien. Pas als het getal klopt, bewaart loep je keuze in `~/onderzoeken/instellingen.yaml`:

```yaml
agent: opencode
model: <provider>/<model>
```

Zonder terminal geef je de keuze mee: `loep setup --agent opencode --model <provider>/<model>`.

OpenCode weet niet van elk model dat het afbeeldingen aankan. Vooral bij een model van een provider die je zelf hebt ingesteld, kan OpenCode denken dat het alleen tekst leest. Het model krijgt dan geen schermafbeelding te zien. Lukt het lezen niet, dan probeert `loep setup` het nog een keer met `images: true`. Lukt het dan wel, dan bewaart loep die regel bij je keuze. Je eigen configuratie van OpenCode verandert niet.

`loep add` zet de keuze bij elke nieuwe site in `backlog.yaml`. Een run leest alleen die regels. Met een nieuwe `loep setup` verander je dus geen sites die er al staan. Bij `loep add` kun je voor één site iets anders kiezen. Geef dan altijd `--agent` en `--model` samen op. Voor die site geldt alleen wat je daar opgeeft, dus ook `--command`, `--pass-env` en `--images` neemt loep dan niet over. `loep add` test de keuze niet. Dat gebeurt bij de start, en dan zet loep `images` nooit zelf aan.

| Regel | Wat het is |
|---|---|
| `agent` | `opencode` of `claude` |
| `model` | Bij OpenCode `provider/model`, zoals `opencode models` het noemt. Bij Claude Code de naam van het model, zoals `opus` |
| `command` | Alleen nodig als je de agent met een eigen script start, bijvoorbeeld voor een sleutel of een tunnel. Het is de naam van een programma op je pad, of het volledige pad ernaartoe, zonder opties. Het script geeft alle opties door aan de agent en geeft diens uitvoer ongewijzigd terug. De agent zelf moet ook geïnstalleerd zijn. Start de agent het liefst met `exec`, zoals `exec opencode "$@"`. Zonder `exec` stopt loep de agent ook, via de procesgroep van het script, maar niet als het script de agent in een andere groep zet. Het script heeft geen terminal, dus het kan niet om een wachtwoord vragen. Wat het script in die groep op de achtergrond laat draaien, zoals een tunnel, stopt na de vraag. Start een tunnel daarom apart |
| `pass-env` | Alleen nodig als de sleutel in een omgevingsvariabele staat die loep niet vanzelf doorgeeft. Het is een lijst met namen in hoofdletters, zoals `[MISTRAL_API_KEY]`. Elke variabele moet bestaan als je haar instelt en als de run start. Zet de sleutel zelf nooit in dit bestand |
| `images` | Alleen voor OpenCode. Met `true` zet loep voor dit model afbeeldingen aan in de configuratie van een onderzoek. `loep setup` doet dat zelf als het nodig is. Bij `loep add` zet je het aan met `--images`. Heb je in OpenCode zelf al `modalities` ingesteld, zoals `pdf`, dan gelden met `true` alleen tekst en afbeeldingen. Laat de regel dan weg en zet `image` in je eigen lijst. Ook met deze regel moet het model het getal kunnen lezen voordat er iets start |
| `requests-at-once` | Alleen voor OpenCode. Hoeveel vragen aan het model er op deze machine tegelijk lopen, voor alle sites samen. OpenCode praat dan met de verzoekpoort van loep in plaats van met de provider. Zie [Meer agents op VLAM](#meer-agents-op-vlam). Bij `loep setup` en `loep add` met `--requests-at-once` |
| `requests-proxy` | Alleen met `requests-at-once`. De HTTP-proxy waarlangs de poort de provider bereikt, zoals de tunnel van `vlam-code` (`http://localhost:1056`). Zonder inlog en zonder pad |

### Claude Code gebruiken

loep geeft Claude Code een eigen configuratiemap, zodat je eigen instellingen en plugins buiten de run blijven. Je gewone inlog geldt daar niet. Log daarom één keer in voor die map, en stel Claude Code daarna in:

```
CLAUDE_CONFIG_DIR=~/onderzoeken/.loep/claude-home claude auth login
loep setup --agent claude --model opus
```

Met `LOEP_HOME` staat de map in `$LOEP_HOME/.loep/claude-home`. `loep dev meting` heeft een eigen map, `~/onderzoeken/meting/.loep/claude-home`, en daarvoor log je apart in. Gebruik je een sleutel in `ANTHROPIC_API_KEY` of `ANTHROPIC_AUTH_TOKEN`, dan geeft loep die vanzelf door en hoef je niet in te loggen. `ANTHROPIC_BASE_URL` gaat ook mee. Dat adres ligt niet vast bij de run, dus houd het gelijk zolang een run loopt. `ANTHROPIC_MODEL` en de variabelen die beginnen met `ANTHROPIC_DEFAULT_` gaan niet mee. Anders kan een naam als `opus` een ander model betekenen dan je hebt ingesteld.

loep zet in elke Claude Code die het start de gebruiksgegevens, foutrapporten, feedback en controles op updates uit, met `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`. Je kunt dat niet terugzetten met `pass-env`. Gebruik je Claude Code alleen via loep, dan werk je het zelf bij. In je eigen Claude Code verandert niets: wil je het daar ook uit, zet de variabele dan zelf.

Claude Code geeft van een commando standaard 30.000 tekens terug en knipt de rest er in het midden uit. loep start elke agent met `BASH_MAX_OUTPUT_LENGTH=50000`, ook in OpenCode, dat zelf 50 KB teruggeeft. `loep dossier` leest die variabele en maakt een antwoord nooit langer dan de shell teruggeeft: in een agent die loep start tot 48.500 tekens, zonder de variabele tot 28.500. Een deel van het dossier is altijd hooguit 27.000 tekens. Draai je een beoordelaar zelf als subagent in je eigen Claude Code, dan hoef je dus niets in te stellen; het lezen kost dan alleen meer aanroepen.

### VLAM gebruiken

Heb je toegang tot VLAM, dan kun je dat instellen. Daarna is het de standaard voor al je nieuwe sites. Zet VLAM eerst als provider in je configuratie van OpenCode. In dit voorbeeld heet die provider `vlam`:

```
loep setup --agent opencode --model vlam/vlam-code-vast --command vlam-code
```

`vlam-code` is een script dat de sleutel en de tunnel klaarzet en daarna OpenCode start. Het hoort niet bij loep. Werkt VLAM zonder dat script in je OpenCode, laat `--command` dan weg. Staat de sleutel in een variabele, kijk dan of `pass-env` nodig is; `VLAM_KEY` en `VLAM_KEY_PREPAID` geeft loep vanzelf door. Gebruik je Claude Code met het script `vlam-claude`, dan is het `--agent claude --model vlam-code-vast --command vlam-claude`.

Zet in OpenCode ook de grens van het model. VLAM weigert een vraag boven 240.000 tokens, en zonder grens weet OpenCode niet wanneer het een lange sessie moet samenvatten. Een agent met veel schermafbeeldingen stopt dan halverwege. Zet hem in je configuratie van OpenCode bij het model, onder de provider `vlam`. De naam van het model is dezelfde als in de rest van je provider:

```json
"provider": {
  "vlam": {
    "models": {
      "vlam-code-vast": {
        "limit": { "context": 240000, "output": 32000 }
      }
    }
  }
}
```

`vlam-claude` zet die grens zelf voor Claude Code. loep kent de grens van een model niet. Het neemt de provider met die grens over uit je configuratie, zie [Wat een onderzoek van je OpenCode gebruikt](#wat-een-onderzoek-van-je-opencode-gebruikt). Gebruik je een ander model, kijk dan welke grens daarvoor geldt.

### Meer agents op VLAM

VLAM laat per sleutel 10 vragen tegelijk toe. De elfde krijgt meteen een 429. Een agent heeft gemiddeld ongeveer 0,65 vraag open, want de rest van de tijd wacht hij op de browser of op een commando van loep. Wie agents telt, laat dus veel ruimte liggen. De verzoekpoort telt vragen.

```
loep setup --agent opencode --model vlam/vlam-code-vast --command vlam-code --requests-at-once 9 --requests-proxy http://localhost:1056
```

Of zet bij een site in de backlog:

```yaml
  agent: opencode
  model: vlam/vlam-code-vast
  command: vlam-code
  requests-at-once: 9
  requests-proxy: http://localhost:1056
  at-once: 6
```

De poort is een kleine server op `127.0.0.1:47821`, één per machine, ook als je meerdere mappen met `LOEP_HOME` gebruikt. loep start hem voor de eerste vraag en daarna is hij er voor elke run. Na een uur zonder vragen stopt hij. Draait er nog een poort van een oudere loep, of een die een token kreeg dat inmiddels opnieuw is gemaakt, dan stopt loep die en start een nieuwe. Dat doet loep alleen als die poort geen vragen heeft lopen of in de rij, in de laatste 15 minuten geen vraag kreeg en het proces is dat in `gate.json` staat; anders zegt een melding welk proces het is en waarop loep wacht. Een agent die tussen twee vragen denkt of een tool draait, telt zo nog mee. Een poort die zo stopt, beantwoordt eerst wat onderweg is, en stopt uiterlijk na 10 minuten. De poort neemt de certificaten en de proxy van de machine mee (`NODE_EXTRA_CA_CERTS`, `HTTPS_PROXY`, `HTTP_PROXY` en `NO_PROXY`). Zonder eigen proxy van de provider gaat een vraag naar een https-adres via `HTTPS_PROXY` en een vraag naar een http-adres via `HTTP_PROXY`, steeds met CONNECT. Een adres op de machine zelf, zoals `localhost` of `127.0.0.1`, en een adres dat `NO_PROXY` noemt, gaan er niet langs. Een reeks adressen in `NO_PROXY` (zoals `10.0.0.0/8`) leest de poort niet. Wat boven de grens komt, wacht in een rij en gaat in volgorde van aankomst. Geeft de provider toch een 429, bijvoorbeeld omdat iemand anders dezelfde sleutel gebruikt, dan probeert de poort het zelf opnieuw na 1, 2, 4 seconden en zo verder, tot acht keer. De agent merkt daar niets van. Een stroom van OpenCode gaat door zoals hij binnenkomt.

De poort krijgt geen sleutel. OpenCode stuurt de sleutel per vraag mee, en de poort geeft hem ongewijzigd door. Hij schrijft per vraag alleen de tijd, de wachttijd, de duur, de status en de host van de provider op, in `~/.local/state/loep/model-gate/requests.jsonl`. Headers en inhoud komen daar nooit in. In het adres dat OpenCode krijgt, staat waar de vraag heen gaat, met een handtekening van loep. Alleen een vraag met een goede handtekening komt erdoor. De sleutel daarvoor staat in `~/.local/state/loep/model-gate/token`, dat alleen jij kunt lezen en een agent niet. Een ander programma op de machine, zoals een pagina in een browser, kan de poort zo niet gebruiken om iets door te sturen of de grens te verzetten, en een agent kan er alleen zijn eigen provider mee bereiken. `LOEP_GATE_PORT` en `LOEP_GATE_DIR` verzetten de poort en de map.

Het adres van de provider moet in je configuratie van OpenCode staan als `options.baseURL`, als gewoon adres. Een provider die OpenCode zelf kent, zonder eigen adres, kan niet door de poort. De grens geldt per host van de provider, dus twee providers op hetzelfde adres (zoals `vlam` en `vlam-prepaid`) delen haar. Geven twee runs een andere grens op, dan geldt de laagste van de runs die in de laatste tien minuten iets vroegen. Is de run met de lage grens klaar, dan geldt tien minuten later weer de hogere.

Met de poort kun je `at-once` bij een site hoger zetten dan 2. Boven 3 vraagt de regie het sessieproces om meer sessies (`at-once` plus 1), en de standaard van `--max-sessions` blijft 4. Meer agents betekent meer browsersessies op de site. Zet `at-once` daarom alleen hoger als de eigenaar van de site dat goed vindt. Begin met 4 agents per site en kijk naar het geheugen van de machine voor je naar 6 gaat.

Zonder `requests-at-once` verandert er niets: OpenCode praat dan zelf met de provider. Claude Code gaat nooit door de poort. Met `vlam-claude` begrens je daar het aantal agents zoals voorheen.

### Wat een onderzoek van je OpenCode gebruikt

Een onderzoek op OpenCode draait niet op je eigen configuratie van OpenCode. Je plugins, MCP-servers, agents, commando's, instructies en rechten gaan niet mee. Zo krijgen twee mensen met hetzelfde model hetzelfde onderzoek. loep verandert je configuratie nooit.

loep start OpenCode met een eigen configuratiemap, `~/onderzoeken/.loep/opencode/xdg`, via `XDG_CONFIG_HOME`. Ook dit leest OpenCode dan niet:

- een `opencode.json`, `AGENTS.md` of `CLAUDE.md` in een map boven de run;
- `~/.claude/CLAUDE.md` en de skills in `~/.claude/skills` en `~/.agents/skills`.

De commando's die een agent draait, zoals `git`, krijgen je eigen `XDG_CONFIG_HOME` terug. Dat regelt een plugin van loep in die map. Bij de eerste start installeert OpenCode daarvoor één pakket met npm, en na een nieuwe versie van OpenCode nog een keer. Dat duurt een paar seconden tot een halve minuut. Lukt de installatie niet, bijvoorbeeld zonder netwerk naar npm, dan werkt de plugin toch, maar probeert OpenCode het bij elke start opnieuw. Elke agent start dan ongeveer een minuut later.

Wat wel van jou komt:

- **De inlog.** Wat je met `opencode auth login` instelde, staat in `auth.json` in je gegevensmap van OpenCode. loep zet in zijn eigen gegevensmap een link naar dat bestand, zie [De gegevens van OpenCode in een run](#de-gegevens-van-opencode-in-een-run).
- **De provider van het gekozen model.** Heb je die zelf ingesteld, zoals `vlam`, dan neemt loep dat ene deel over uit `~/.config/opencode/opencode.json` (of `opencode.jsonc` of `config.json`). De grens van het model, het adres en het pakket gaan dus mee. Een sleutel moet daar een verwijzing zijn, zoals `{env:VLAM_KEY}` of `{file:~/pad}`. Staat er een sleutel zelf, ook in een header of in het adres, dan start de site niet en zegt loep waar die staat. Geef de variabele mee met `pass-env` als loep haar niet vanzelf doorgeeft.

`loep setup` zegt welke provider loep overneemt, met de grens van het model, voordat het model het getal moet lezen. Het zegt ook als je configuratie plugins laadt. Heeft je provider een plugin nodig, dan werkt hij niet in een onderzoek.

Bij de eerste start van een run legt loep de provider vast in de stand, zonder sleutel. Een hervatting gebruikt die, ook als je je configuratie intussen verandert. Een run die begon voor deze versie, legt de provider vast bij de eerste hervatting. Een nieuwe run met `--new` neemt de provider zoals hij dan is.

OpenCode krijgt van loep ook een lege thuismap. Het leest anders bij elke start `~/.opencode` en volgt daar elke link. Eén link naar je thuismap was genoeg om OpenCode bij elke start door al je mappen te laten lopen. De commando's die een agent draait, krijgen je eigen thuismap terug.

Drie dingen kan loep niet buiten houden:

- `~/.opencode`, als je de [grens om een agent](#de-grens-om-een-agent) uitzet. `loep setup` noemt dan wat daar staat.
- De configuratie die een organisatie centraal voor OpenCode beheert.
- Een startscript dat zelf `OPENCODE_CONFIG`, `XDG_CONFIG_HOME` of `XDG_DATA_HOME` zet. Laat dat in een script voor loep weg.

### De gegevens van OpenCode in een run

OpenCode bewaart elke sessie in `opencode.db` in zijn gegevensmap, met elke schermafbeelding die een agent te zien kreeg. In je eigen gegevensmap, `~/.local/share/opencode`, groeide die database tijdens één run op de testsite met ongeveer 200 MB per minuut. Daarom krijgt elk OpenCode-proces dat loep start een eigen gegevensmap, via `XDG_DATA_HOME`. Dat geldt voor de regie, voor elke agent van de golven en voor de controle met het getal in de afbeelding:

```
~/onderzoeken/.loep/opencode/data/<site>/<datum>/<proces>-<code>/
```

Een run buiten `~/onderzoeken` staat onder `data/elders/`, en de controle van `loep setup` onder `data/zonder-run/`.

Zodra het proces klaar is, haalt loep die map weg. Niets daarin is bewijs. loep pakt een sessie van OpenCode nooit weer op: een hervatting start een nieuwe regie, die met `pending` kijkt waar de run staat. Wat de regie zei, staat in haar transcript. Wat een agent zei, staat in zijn logboek in `agent-logs/` in de run: elke agent van `audit waves` en van `audit agent` krijgt daar een eigen bestand, met de opdracht, alles wat de agent bij elke start schreef en zijn eindtekst, zonder de sleutels. Die logboeken tellen niet als groei van de run. De ruimte blijft zo beperkt tot de agents die op dat moment lopen. Stopt loep zelf zonder op te ruimen, bijvoorbeeld door `kill -9`, dan blijven de mappen van zijn agents staan. De volgende start van dezelfde site ruimt alle mappen van die site op waarvan het loep-proces weg is, ook die van eerdere runs. Aan het eind van een run, na het zegel, een vraag of een stop, doet loep dat voor die run. Dat geldt ook voor een map van de loep die nog draait, als die loep de map niet meer gebruikt, zoals na een beurt van de regie die een tunnel van een startscript achterliet.

`loep status <site>` noemt hoeveel ruimte de sessies van de huidige run innemen, en `loep doctor` het totaal onder `data/`. Een groot getal tijdens een run is een regie die lang loopt: haar sessie groeit tot ze stopt.

In de gegevensmap staat `auth.json` als link naar je eigen bestand. OpenCode schrijft door die link heen. Vernieuwt OpenCode tijdens een run een token, dan komt die dus in je eigen bestand, en blijft je inlog buiten loep ook werken. Een kopie zou dat breken, want sommige providers geven een nieuwe token alleen eenmalig uit. Heb je geen `auth.json`, omdat de sleutel in een variabele staat zoals `{env:VLAM_KEY}`, dan zet loep geen link neer. Schrijft OpenCode het bestand ooit opnieuw in plaats van door de link heen, dan staat de nieuwste inlog in de map van loep. Voordat de map weggaat, zet loep die dan terug in je eigen bestand, alleen als hij nieuwer is dan het jouwe, en zegt dat in één regel. De inhoud komt nooit in een log. De cache en de stand van OpenCode (`~/.cache/opencode` en `~/.local/state/opencode`) blijven van jou: daarin staan ripgrep en de lijst van modellen, en geen sessies.

De commando's die een agent draait, krijgen je eigen `XDG_DATA_HOME` terug, via dezelfde plugin als bij de configuratie. Een `loep` onder een agent vindt je inlog dus ook.

De configuratie van loep zet de snapshots van OpenCode uit (`snapshot: false`). Een snapshot is een kopie van de werkmap na elke stap, om iets ongedaan te maken, en een agent van loep maakt niets ongedaan.

Sessies van runs van voor deze versie staan nog in je eigen database. `opencode session list` laat ze zien en `opencode session delete <id>` haalt er een weg. Het bestand wordt daar niet kleiner van: SQLite houdt de vrije ruimte vast. Pas als er geen OpenCode draait, geeft dit de ruimte terug aan de schijf:

```
sqlite3 ~/.local/share/opencode/opencode.db 'VACUUM;'
```

Daarvoor is tijdelijk vrije ruimte nodig, tot twee keer wat er na het weghalen in de database overblijft.

### Wat loep niet voor je kiest

loep kiest nooit zelf een model en wisselt nooit van agent:

- Ontbreken er regels, of kloppen ze niet, dan start die site niet. loep zegt welke regels erbij moeten. De andere sites gaan door.
- Voor elke start en elke hervatting moet het model een getal in een nieuwe afbeelding lezen. Dat geldt ook als er een nieuwe run begint omdat de map van de oude weg is. De controle begint pas als niets anders de start tegenhoudt, en voordat loep iets in de run of de stand verandert. Sites met dezelfde keuze delen een goed antwoord binnen één `loep run`. `loep doctor --probe` doet dezelfde controle zonder een run te starten.
- De agent mag bij de controle alleen een bestand openen, dus tekstherkenning met een ander programma kan niet. Op OpenCode heeft de controle een eigen agent met alleen rechten om te lezen. Zet iets in `~/.opencode` die agent uit, of vervangt je startscript de configuratie van loep, dan mislukt de controle.
- Een antwoord met cijfers dat niet klopt, krijgt één nieuwe afbeelding. Per afbeelding wacht loep twee minuten op antwoord. Komt dat niet, of klopt ook het tweede getal niet, dan start de site niet en zegt loep wat er misging. `loep setup` kan op OpenCode vier afbeeldingen gebruiken: twee zonder en twee met `images: true`.
- De golven doen de controle bij elke start. Geeft het model van de run dan geen antwoord, dan pauzeren ze zoals bij elke storing van het model. Ziet het model geen beeld, dan starten ze niet.
- De controle kijkt naar het model, niet naar alles in je eigen configuratie. Gebruikt een subagent daar een ander model, of mag de agent `build` daar geen bestanden lezen, dan merkt loep dat niet.
- De eerste start legt agent, model, `command` en `images` vast voor de run. `loep status <site>` en het log noemen die keuze. Staat er daarna iets anders in de backlog, dan weigert loep om verder te gaan. Zet de oude regels terug, of begin met `--new` een run met de nieuwe keuze. `pass-env` mag wel veranderen. Na `--new` onthoudt loep ook waarop de oude run draaide. Ook om `images` te veranderen begin je met `--new`, want wat er al is, kan zonder beeld zijn gemaakt.
- Verandert er iets aan de site terwijl loep op het antwoord wacht, dan kijkt loep dat na voor de start. Na een pauze start de site niet, en een stap van een mens gaat mee naar de regie. `loep stop` werkt dan ook al, en `loep pause` zegt dat je de start eerst moet stoppen. Een stop geldt voor alle sites van die `loep run`.
- Een stap van een mens en je tekst bij `resume --what` blijven bewaard tot de regie iets vraagt, stopt of klaar is. Crasht loep eerder of start de regie niet, dan krijgt de volgende regie ze alsnog. Er staat dan bij dat ze misschien al zijn verwerkt, en dat nieuwere tekst voorgaat. Staat er nog een vraag open die loep niet kon bewaren, dan toont loep die eerst. Je tekst bij `--what` wordt dan niet doorgegeven, en dat zegt loep.
- Na een stop wacht loep kort tot alles in de groep van de regie weg is. Duurt dat te lang, dan kun je pas hervatten als het weg is.
- Is `state.json` niet te lezen, dan start loep niets. Herstel het bestand en verwijder het niet, want daarin staat waarop elke run draait en welke regie nog loopt. Gaat het bestand stuk terwijl een regie loopt, dan loopt die door en toont loep aan het eind haar vraag of resultaat. Na het herstel neemt loep die uitkomst over, voordat er iets nieuws start. Was de run hervat en is ze verzegeld, dan start er wel een regie. Die hoort ook wat je eerder zei, want misschien is dat nog niet verwerkt.
- Een model of `command` dat op een sleutel lijkt weigert loep, en een programma dat niet te vinden is noemt het niet bij naam. Uit foutmeldingen van de agent haalt loep sleutels die het kent of aan hun vorm herkent. Een andere sleutel kan nog zichtbaar zijn. Zet een sleutel toch nooit in `instellingen.yaml` of `backlog.yaml`.

Staat je backlog er al langer, zet dan bij elke site `agent` en `model`, en als je ze gebruikt ook `command`, `pass-env` en `images`. Doe dat ook in de backlog van de meting, `~/onderzoeken/meting/backlog.yaml`. De variabele `LOEP_REGIE` werkt niet meer.

De regie en elke agent van de golven draaien op dezelfde agent en hetzelfde model. loep geeft het model zelf mee. De regie krijgt haar opdracht in de systeemopdracht: de procedure uit deze checkout, met daarachter de site, de keuzes uit de backlog en de spelregels. loep schrijft die bij elke beurt opnieuw in `~/onderzoeken/.loep/<slug>/opdracht.md`, een bestand dat de regie zelf niet kan wijzigen, en geeft het mee: op Claude Code met `--append-system-prompt-file`, op OpenCode met `instructions` in een configuratie die alleen zij krijgt. Zo staat alles er nog als de agent het gesprek onderweg samenvat, ook dat ze bijvoorbeeld geen formulier mag versturen. Geen agent in een onderzoek ziet een skill, ook niet die van loep, en de regie heeft geen gereedschap om zelf subagents te starten: elke agent komt van `audit waves` of `audit agent`, in een eigen grens. Op Claude Code staan de instellingen en de pluginlijst van de gebruiker buiten de run, met een eigen configuratiemap. OpenCode draait op een configuratie van loep, in `~/onderzoeken/.loep/opencode/`. Daarin staan de provider van het gekozen model en, met `images: true`, dat dat model afbeeldingen aankan. Elke combinatie van instellingen heeft een eigen bestand, zodat sites met een andere keuze tegelijk kunnen draaien. De configuratie zet de tools die een run niet mag gebruiken op deny (`webfetch`, `websearch`, `curl`, `wget`).

Twee verschillen die je merkt:

- Op Claude Code kan een rol in de golven een ander model krijgen (`loep audit waves --models walks=sonnet`). Zonder die optie draait elke rol op het model van de run. Elk model dat je zo opgeeft, moet vooraf ook het getal in een afbeelding lezen. Met het script `vlam-claude` weigert loep de optie, want dat script zet elke rol op hetzelfde model. Op OpenCode weigert loep `--models`.
- Op OpenCode is de sessie van een agent een eigen proces zonder sessiegeschiedenis; `-c` van OpenCode gebruikt loep niet. Elk proces heeft een eigen gegevensmap, die verdwijnt als het klaar is.

Start je de golven van een run die niet door het harnas is begonnen, geef dan `--agent` en `--model` mee, en als je ze gebruikt ook `--command`, `--pass-env` en `--images`. Bij een run van het harnas laat je ze weg. Bij elke start van de golven moet het model eerst het getal in een afbeelding lezen.

Op één computer lopen op één run geen golven naast elkaar. Start je ze nog een keer, dan weigert loep voordat er iets begint en noemt het wat er nog loopt, met het procesnummer. Dat geldt ook met een andere `LOEP_HOME` of een andere naam voor dezelfde run. De agents van de golven tellen mee. Stop je de golven, dan wachten ze hooguit een minuut tot hun agents weg zijn. Druk je nog een keer op Ctrl-C, dan wachten ze niet. Start je ze meteen opnieuw, of zijn ze weg door een `kill -9`, dan begint er niets zolang er nog een agent loopt. Wat een startscript start, legt loep na twee en na vijftien seconden vast. Laat het script iets draaien als de agent gewoon klaar is, zoals een tunnel, dan houdt dat niets tegen. Bij een stop krijgt alles wat loep van die agents vastlegde ook een stopsignaal. Reageert een tunnel daar niet op, of stopten de golven met een `kill -9`, dan houdt die tunnel de volgende start wel tegen. loep noemt het proces dan `agent`. Noemt loep geen `waves` meer en blijft hetzelfde procesnummer staan, kijk dan zelf wat het is. Stop het alleen als je zeker weet dat een startscript het liet draaien. Is het script weg voordat loep de agent eronder heeft vastgelegd, dan ziet loep die agent niet meer als de golven ook weg zijn. Dat kan na een `kill -9`, na twee keer Ctrl-C of als een agent na die minuut nog loopt. Kijk dan zelf of er nog een agent loopt. Startte een agent iets via een shell die al weg is, dan ziet loep dat ook niet als het nog niet was vastgelegd. Daarvoor kan één Ctrl-C al genoeg zijn. Wat een agent zelf in een andere procesgroep zet, telt ook niet mee. Weigert loep, draai dan over een paar minuten hetzelfde commando opnieuw; het begint pas als er niets meer loopt. Met `ps` is dat niet goed te zien, want een afgelopen proces kan daar nog in staan. loep houdt dit bij in `~/.loep/waves/`, buiten de run en buiten de repository waar die in kan staan. Een proces dat weg is, houdt niets tegen. De bestanden daarvan hoef je niet op te ruimen. Een gedeelde schijf of een container met eigen procesnummers of een eigen thuismap valt hierbuiten: daar ziet loep de andere golven niet.

De golven zelf (`loep audit waves`) zijn van loep, niet van de agent: dezelfde ronde, dezelfde opdrachten, dezelfde pauzes. De oordelen komen wel van het model, dus een ander model kan tot een andere uitkomst komen.

## De grens om een agent

Elke agent die loep start, zit achter een grens: de regie, de agents van de golven, een losse agent met `audit agent` en de controle van het model. Een agent leest wat een onbekende site schrijft en heeft een shell. Achter de grens kan hij alleen dit:

| | Wat mag |
|---|---|
| Netwerk | Alleen naar de aanbieder van het model, via een proxy van loep. Bij de site komt hij alleen met de commando's van loep |
| Schrijven in de run | Een agent met één taak: `rondgang/`, `verdicts/`, `gate/` en `werk/`. Een nameting en een vergelijking van twee rondes: alleen hun eigen map. De regie: dezelfde vier mappen. De rest van de run schrijft loep zelf |
| Schrijven daarbuiten | Een eigen tijdelijke map, die na afloop verdwijnt, en de eigen gegevens van Claude Code of OpenCode. De regie ook in haar werkmap, behalve in het transcript, het log en haar opdracht |
| Lezen | Zijn eigen run, wat hij van loep nodig heeft, en de programma's en instellingen op je computer. Geen ander onderzoek en niets anders uit je thuismap |
| Processen | Alleen die van hemzelf |

Een commando van loep dat een agent geeft, draait buiten de grens, want dat heeft de site en de browser nodig. Daarom vraagt de regie ook met `loep audit check-tools` welke hulpprogramma's er zijn: `just doctor` zou achter de grens melden dat er van alles ontbreekt. loep kijkt eerst of een agent het mag geven. Het moet over deze run gaan en mag geen ander programma, model of adres kiezen. Een stap van jou, zoals `sign` of `publish`, weigert loep, en ook een uitspraak van jou met `--recorded-via`. De agent leest dan waarom.

Wat de grens tegenhield, staat in het logboek van de agent in regels die met `grens:` beginnen: een adres dat hij probeerde of een commando dat loep weigerde. Een geweigerde schrijfactie ziet de agent zelf, als `Read-only file system` of `Operation not permitted`, en die staat dan in zijn transcript.

### Wat je ervoor nodig hebt

Op Linux gebruikt loep [bubblewrap](https://github.com/containers/bubblewrap). `just tools` installeert het op Debian en Ubuntu, en met de hand gaat het zo:

```
sudo apt install bubblewrap
```

Ubuntu houdt vanaf 24.04 met AppArmor tegen dat een programma een eigen omgeving maakt. `loep doctor` zegt dan dat bubblewrap dat niet mag. Geef bubblewrap toestemming met een profiel in `/etc/apparmor.d/bwrap`:

```
abi <abi/4.0>,
include <tunables/global>
profile bwrap /usr/bin/bwrap flags=(unconfined) {
  userns,
}
```

Laad het met `sudo apparmor_parser -r /etc/apparmor.d/bwrap`. Op die computer kan dan elk programma via bubblewrap een eigen omgeving maken, zoals op Debian en Fedora.

Op macOS gebruikt loep `sandbox-exec`, dat al op je computer staat. Dat profiel is alleen beproefd met OpenCode, op één Mac (macOS 26.7, Apple silicon), en nog niet met Claude Code. Draai daarom eerst `loep doctor`. Dat de grens persoonlijke mappen afsluit, is op die Mac in een losse proef gezien bij twee mappen: `~/Documents` en `~/Library/Containers`. De andere mappen zijn niet geprobeerd.

### Alleen het eigen onderzoek

Een agent die de uitslag van een ander onderzoek leest, oordeelt niet meer alleen op wat er op de pagina staat. Ook stuurt hij wat hij leest naar het model. Daarom zijn deze mappen dicht, ook de namen erin:

- je hele thuismap, ook de instellingen van programma's: namen die met een punt beginnen, en `~/Library` op macOS
- de thuismappen van anderen op je computer, gedeelde mappen zoals `/Users/Shared`, en andere schijven (`/Volumes`, `/media`, `/mnt` en `/srv`)
- de map van loep (`LOEP_HOME`), met alle onderzoeken, rapporten, de backlog en `secrets/`
- de map van loep zelf (de checkout), op de instructies en de code na. Dicht zijn dus `toolbox/fixtures` met de antwoordlijsten van de testsites, de tests, `validatie/` en de geschiedenis van git
- het transcript van de regie, en voor de andere agents ook haar notities

Open is daarbinnen alleen wat deze ene agent nodig heeft:

- de run waar hij aan werkt en zijn werkmap
- de mappen op je `PATH`, met de map `lib` ernaast, en de mappen waarin versiebeheerders zoals nvm en mise hun programma's zetten
- zijn eigen configuratie en inlog, en de bestanden waar je configuratie van OpenCode met `{file:…}` naar wijst
- de certificaten die je met een omgevingsvariabele aanwijst
- op macOS de sleutelhanger met je inlog, als Claude Code die gebruikt

Een agent leest dus ook je `.zshrc` en `.gitconfig` niet. Op macOS is ook dicht wat er bij de start al in `/tmp` stond. Vindt een agent een programma niet dat jij wel hebt, zet de map ervan dan op je `PATH`.

Bij een nieuwe ronde van een site noemt loep in de opdracht aan de regie waar de vorige uitkomst staat. Zij geeft dat pad door aan `evaluate --previous`, en loep leest de uitkomst buiten de grens. Dat mag alleen met een ronde van dezelfde site, of met het onderzoek dat je zelf als `previous` opgaf.

Wat verder op de computer staat, blijft leesbaar, zoals `/opt` en `/etc`. Zet daar geen uitslagen, antwoordlijsten of geheimen neer op een computer waarop je onderzoekt. Op macOS probeert `loep doctor` of de mappen dicht zijn.

### Andere programma's

Een agent ziet alleen zijn eigen processen. In de opdrachtregel van een ander proces staan vaak paden, en dus namen van mappen en onderzoeken. Op Linux heeft een agent een eigen lijst met processen. Op macOS weigert het profiel de vraag, ook als een agent haar met een eigen script stelt. `ps`, `pgrep` en `pkill` geven een agent daar niets of een fout. Op macOS ziet een agent ook niet welke programma's open staan, en kan hij niet bij hun voorkeuren of bij het klembord. Daardoor werkt `nohup` daar niet: de regie start een lang commando met alleen `&`. Of haar eigen agents nog lopen, vraagt de regie daarom met `loep audit running`; dat noemt alleen wat aan haar run werkt.

### Je persoonlijke mappen

Een agent ziet je bureaublad, documenten, downloads, foto's, films, muziek en prullenmand niet. Op macOS ook niet de gegevens van andere apps, zoals je agenda, contacten en herinneringen. macOS vraagt jou anders tijdens een onderzoek of een programma daarbij mag. Vraagt macOS dat toch, kies dan voor niet toestaan. Een onderzoek heeft die toegang niet nodig.

Staat loep zelf, een onderzoek of het programma van de agent in zo'n map, bijvoorbeeld in `~/Documents`, dan is daar alleen open wat de agent nodig heeft. macOS kan dan wel om toegang vragen. Bewaar de sleutel van je provider niet in een van deze mappen, want OpenCode kan hem daar niet lezen.

### Een eigen project per site

Een agent neemt de dichtstbijzijnde git-repository boven zijn werkmap als zijn project. Is je thuismap zelf een repository, ook een lege, dan is dat dus je hele thuismap. OpenCode loopt daar bij de start doorheen en bekijkt de namen van alle mappen en bestanden. Claude Code zet de uitvoer van `git status` in de vraag aan het model, met de namen van je mappen.

Daarom maakt loep van elke werkmap een eigen, lege repository (`.git` in `.loep/<site>/`). Dat gebeurt ook als de grens uit staat. Een agent kan er niets in schrijven. Draait een agent zelf `git` in de map van een onderzoek, dan zoekt git ook niet verder omhoog (`GIT_CEILING_DIRECTORIES`). Een onderzoek dat buiten de map van loep staat, krijgt zijn werkmap in `.loep/.elders/`.

OpenCode leest bij de start nog wel één keer de namen in elke map boven zijn werkmap, ook in je thuismap. In een proef op Linux stond geen van die namen in de vragen aan het model.

Valt de map van loep zelf onder een andere repository, dan meldt `loep doctor` dat achter `git`. Loep heeft daar geen last van, maar andere programma's nemen dan wel die hele map als project.

Claude Code leest ook een `CLAUDE.md` in de mappen boven de werkmap, zoals in je thuismap. Dat verandert hier niet door: zet daar niets in wat het model niet mag zien.

### Nagaan of de grens staat

`loep doctor` start een programma op de plek van een agent. Dat probeert een poort en een socket te bereiken, buiten zijn mappen te schrijven, een waarneming te vervalsen, een inlog te lezen, in een persoonlijke map te kijken, een ander onderzoek en de antwoordlijsten van de testsites te lezen, de opdrachtregel van een ander proces te lezen, en dat proces te stoppen. Op macOS vraagt het ook welke programma's open staan, en probeert het de voorkeuren van een programma en het klembord. Van het klembord leest het alleen hoe vaak dat veranderde, niet wat erop staat. Ook kijkt het of een agent nog wel kan werken. Achter `grens` staat daarna `houdt`, of wat er misging.

Staat de grens niet, dan start er geen agent. Wil je toch zonder, zet dan `LOEP_AGENT_FENCE=off` in je omgeving. Een agent kan dan overal bij waar jij bij kunt. Het log van de run, het logboek van elke agent en `loep doctor` zeggen dat de grens uit staat.

### Je eigen startscript en provider

Een startscript (`command`) draait buiten de grens, met jouw rechten. De grens begint waar het script de agent start. Laat het script dat bij naam doen, zoals `exec opencode "$@"`. Met een volledig pad, of met een eigen `PATH`, gaat het langs de grens. De controle van het model merkt dat, en dan start de run niet.

loep moet weten op welk adres je provider antwoordt. Bij Claude Code is dat het adres van Anthropic of `ANTHROPIC_BASE_URL`. Bij OpenCode is het `options.baseURL` van de provider in je configuratie, of het adres dat OpenCode zelf kent. Is er geen adres te vinden, dan zegt loep dat, en zet je `options.baseURL` erbij. Een tunnel of poort op je eigen computer blijft bereikbaar op zijn eigen nummer. Op Linux kan dat niet met een poort onder 1024, zoals `http://localhost` zonder nummer: loep weigert die en noemt de uitweg.

OpenCode haalt zijn pakketten en de lijst met modellen op tijdens de controle van het model, voor de run. Alleen dan mag het ook naar `registry.npmjs.org`, `models.dev` en `models.opencode.ai`, en in zijn cache schrijven. OpenCode doorzoekt bestanden met ripgrep en haalt dat anders zelf op bij de eerste zoekvraag. Dat kan niet achter de grens. Staat ripgrep nog nergens, dan zegt loep dat voor de start; `just tools` installeert het.

### Wat het kost

Gemeten op 24 december 2026 in een Linux-container met vier kernen: een agent start ongeveer 0,2 seconde later, en een commando van loep duurt ongeveer 0,1 seconde langer. De veegronde start geen agents en merkt er niets van. Op macOS is het niet gemeten.

Wat de grens niet tegenhoudt, staat in [SECURITY.md](../SECURITY.md#de-grens-om-een-agent).

## Een site erin zetten

```
loep add https://www.voorbeeld.nl/ --organisation "Ministerie van Voorbeeld" --name Voorbeeld
```

Wat je weglaat vraagt loep als je aan een terminal zit, ook of de site achter een inlog staat, en in welke rol je daar test; zonder terminal vult het de standaard in. Een wachtwoord vraagt het nooit. De backlog staat in `~/onderzoeken/backlog.yaml` en is met de hand te lezen en bij te werken. Wat vooraf vastligt, staat in datzelfde blok, zodat de regie het niet hoeft te vragen:

```yaml
- url: https://www.voorbeeld.nl/
  slug: voorbeeld.nl
  name: Voorbeeld
  organisation: Ministerie van Voorbeeld
  purpose: verbeteren            # of verantwoorden
  agent: opencode                # zie Agent en model
  model: <provider>/<model>
  sending:
    allow: false                 # mag een agent naar de site versturen?
    max: null                    # null: het budget van loep zelf, 5 op een testomgeving en 50 op deze machine
    to: []                       # adressen waar berichten heen mogen, als dat niet alleen de site is, zoals een chat
  also-origins: []               # subdomein of documentatie die erbij hoort
  outside-origins: []            # adressen die er niet bij horen, ook al haalt een pagina er inhoud op
  exclude-paths: []              # delen die er niet bij horen, zoals /archief; een * staat voor één deel van het pad
  urls: null                     # een bestand met één adres per regel: de lijst waaruit de steekproef komt
  chosen: null                   # een bestand met pagina's die zeker in de steekproef moeten
  max-pages: null                # hoeveel pagina's loep hooguit zoekt; null is 200
  previous: null                 # evaluation.json van een eerder onderzoek van deze site
  never-open: []                 # hosts die geen agent mag openen
  login:                         # waar en in welke rol een testaccount inlogt, geen, of null
    page: https://www.voorbeeld.nl/inloggen
    role: testgebruiker
  at-once: 2                     # agents tegelijk in de fasen met agents; loep zet het op 2. Hoger kan met de verzoekpoort, zie Meer agents op VLAM
  navigation-delay: null         # seconden tussen twee navigaties naar de site, voor een site die traag of kwetsbaar is
  mailbox: null                  # imap://host:993 als de site links per mail stuurt
  vendor-tags: []
  note: ""
```

`loep add` heeft voor elk veld een optie, en maakt van een pad het volledige pad. Verander je de afbakening tijdens een run, bijvoorbeeld omdat de regie daarnaar vroeg, dan zoekt ze na `loep resume` de pagina's opnieuw. Na de verkenning is dat duur, want dan moet alles opnieuw.

Staat er bij `login` niets (`null`) en vindt loep een pagina met een wachtwoordveld, dan stopt de regie en vraagt ze of het deel erachter bij het onderzoek hoort. Weet je al dat het er niet bij hoort, zet er dan `login: geen` neer, of geef `--no-login` mee aan `loep add`. De regie gaat dan door en noemt de pagina's in haar laatste bericht. Zo gaat het ook met inhoud die een pagina ophaalt van een ander adres: zet dat adres bij `also-origins` als het erbij hoort, en anders bij `outside-origins` (`--outside-origin`). Staat het nergens, dan vraagt de regie ernaar.

Een wachtwoord hoort hier niet in. Wat je met `--login-page` en `--login-role` vastlegt is waar de inlog staat en in welke rol je test, niet hoe je binnenkomt.

Het inloggen zelf gebeurt aan het begin van de run, en opnieuw als de inlogsessie onderweg verloopt. Aan het begin is dat twee keer: een keer voor de meting en een keer voor de proef op de sessie. loep opent daarvoor een browservenster op de machine waar je zit, jij typt de gegevens van het testaccount in dat venster, en loep bewaart alleen de sessie die overblijft. Het wachtwoord ziet loep nooit. De regie kan dat niet zelf, want een `claude -p` heeft geen venster: hij stopt en zet de twee commando's in `vraag.md`. Jij draait ze:

```
loep audit login <site>            # de meting
loep audit login <site> --idle     # de proef op de sessie
```

Daarna gaat de run verder met `loep resume <site>`.

Verloopt de inlogsessie tijdens de run, dan start loep geen nieuwe agents en staat in `vraag.md` alleen het eerste commando. Log opnieuw in met `loep audit login <site>` en ga verder met `loep resume <site>`. Wat al klaar was, blijft staan.

Typ je de inlog liever niet bij elke run opnieuw, bewaar de sessie dan buiten de run: `loep audit login <site> --out ~/onderzoeken/secrets/<site>-sessie.json`, en daarna `loep audit login <site> --from ~/onderzoeken/secrets/<site>-sessie.json`.

Elke stap die een run vraagt neemt in plaats van `--run <run>` ook de site zelf: `loep audit login voorbeeld.nl` zoekt de run van die site op. Dat is wat je typt als de regie om een mens stopt; in `vraag.md` staat dezelfde stap voluit, met de run erin.

## Lopen

```
loep run                  # één site, in de orde van het bestand
loep run --sites 3        # de hele backlog, tot drie sites tegelijk
loep run --only voorbeeld.nl
loep run --only voorbeeld.nl --new
```

Elke site heeft zijn eigen run en zijn eigen slot, dus een tweede `loep run` in een ander venster botst alleen als het om dezelfde site gaat. Met `--sites 3` lopen er tot drie tegelijk, en is er een klaar, dan begint de volgende in de rij, tot de backlog op is. Zonder `--sites` loopt er één site en stopt loep daarna.

Hoeveel sites er naast elkaar mogen, hangt af van de machine: `LOEP_MAX_SITES` zegt het, standaard drie, want drie browsers tegelijk was in de praktijk het maximum. Is dat aantal bezet, dan zegt `loep run` welke sites het bezet houden en start er niets.

De breedte mag ook van het tijdstip afhangen. Zet daarvoor `~/onderzoeken/.loep/breedte.json` neer: per venster hoeveel sites er naast elkaar mogen. `van` en `tot` zijn tijden, `dagen` is `alle`, `werkdagen`, `weekend` of een lijst dagen, en een venster dat opent na het sluiten loopt door middernacht. `standaard` geldt buiten elk venster. De machine blijft de bovengrens: een hoger getal uit het schema wordt door `LOEP_MAX_SITES` afgekapt. Een run die in een smal venster begon, groeit niet mee wanneer het brede begint. Andersom wel: voor elke volgende site kijkt loep opnieuw naar de breedte en naar de schijfruimte. Is er dan geen plaats meer, dan begint er geen nieuwe site, lopen de andere door en noemt loep aan het eind wat nog niet gestart is.

```json
{
  "standaard": 3,
  "vensters": [
    { "van": "08:00", "tot": "18:00", "dagen": "werkdagen", "sites": 2 },
    { "van": "18:00", "tot": "08:00", "dagen": "werkdagen", "sites": 6 },
    { "van": "00:00", "tot": "00:00", "dagen": "weekend", "sites": 6 }
  ]
}
```

Een tempo zet je ook bij het toevoegen: `loep add <url> --navigation-delay 2`.

loep pakt het slot van de site, start de regie op de agent en het model van de site en leest de stream voor de voortgang: `inventory`, `gate`, `waves`. Een site die op een mens wacht houdt de rest niet tegen. Elke site krijgt één map voor zijn run: `~/onderzoeken/<slug>/<datum>/`. Een tweede start op dezelfde dag gaat verder in dezelfde map, want de run zelf zegt waar hij staat.

Laat een regie een commando op de achtergrond lopen en geeft ze haar beurt terug, dan wacht Claude Code daarop, maar zonder ingrijpen hooguit tien minuten, en dan blijft er een half onderzoek achter. loep zet die grens op zes uur en start, als een beurt toch zonder vraag en zonder zegel eindigt, zelf de volgende beurt, tot twintig keer, alleen zolang de run groeit en alleen zolang er 5 GB vrij is. Groeien is dat de inhoud van de run verandert: een bestand dat erbij kwam, zoals een antwoord, een waarneming of een schermafbeelding van de golven, of een ander doel in `manifest.json`. Een bestand dat opnieuw geschreven wordt met dezelfde lengte telt niet, en de stapelog van het manifest telt niet mee: een commando dat in een kringetje opnieuw draait zet daar een stap bij zonder dat er iets uit kwam. De logboeken die alleen maar regels erbij schrijven, zoals `reads-refused.jsonl`, tellen wel, dus een regie die dezelfde pagina's blijft bekijken houdt haar beurten; die grens is er voor een regie die niets meer oplevert, niet voor elke vorm van vastlopen. Hervat je zelf, dan begint die telling opnieuw. Een run telt pas als klaar wanneer `audit verify` zegt dat het zegel klopt met wat er staat: een zegel van voor een antwoord telt niet.

Eindigt een beurt op een storing van het model, zoals een 502 of een limiet van je abonnement, dan zegt dat niets over de run. loep wacht dan en vraagt het model na 1, 2, 5, 10 en daarna steeds 15 minuten of het weer werkt. Werkt het, dan gaat de regie verder, ook als de run in die beurt niet veranderde. Een beurt waarin het model geen enkel antwoord gaf, telt niet mee voor de twintig. Geeft het model twee uur lang geen antwoord, dan stopt loep, en `loep status <site>` noemt de storing. De run blijft staan: ga later verder met `loep resume <site>`. Op een fout die alleen jij kunt oplossen, zoals een verlopen sleutel, wacht loep niet.

Stop je loep met Ctrl-C, dan stopt de regie, staat de site op gepauzeerd en begint loep niet aan een volgende beurt of een volgende site. `loep resume <site>` gaat verder in dezelfde run. Vanuit een ander venster doet `loep stop <site>` hetzelfde: het zoekt loep op in de stand en stuurt het een stopsignaal, en loep stopt zijn regie zoals bij Ctrl-C. Is loep zelf weg, dan krijgt de regie het signaal.

Een agent kan een commando loskoppelen, bijvoorbeeld met `nohup`, en dan stopt het niet vanzelf mee met de regie. Daarom geeft loep de regie bij elke start het pad van een nieuwe map mee, `.loep/<site>/commands/<id>`, in `LOEP_STARTED`. Elk commando van de toolbox zet daar zijn proces in, en de golven doen dat ook voor hun agents en voor de agent van de beeldcontrole. Die agent staat ook in de map van de golven op die run. Stopt iemand de golven met `kill -9` tijdens de controle, dan ziet `loep stop` die agent dus nog, en nieuwe golven op die run starten niet zolang hij loopt. Stopt `loep stop` de agent van de controle, dan geldt dat als een stop en niet als een storing van het model. Bij een stop gaat die map eerst dicht, zodat er geen nieuw commando meer begint. Daarna krijgt alles wat erin staat het stopsignaal, ook als de map niet dicht kan, bijvoorbeeld op een volle schijf. Kan `ps` niet zeggen wanneer een proces begon, dan krijgt het geen signaal, want het nummer kan van een ander proces zijn. In beide gevallen zegt loep wat er misging: `loep stop` in de terminal als loep zelf al weg is, en anders in het log van de site. Wat na ongeveer tien seconden nog loopt, noemt loep in `status`. Zolang dat loopt, weigeren `run`, `resume` en `pause`. `loep stop <site>` kun je dan nog een keer proberen, ook als loep en de regie al weg zijn. De sessieproef, het sessieproces en de virtuele Mac met VoiceOver staan er niet in, want die draaien met opzet los van het commando dat ze start.

Een stop beëindigt ook wat buiten die map van de run draait. Het sessieproces met de browser vindt loep via `session-daemon.json` in de run. Omdat dat bestand eerder weg is dan het proces, zet de stop het proces eerst zelf in de map, en wacht dan tot het weg is. Een opdracht die de regie laat wachten, zoals `sleep 600; loep audit running`, vindt loep onder haar proces. Is de ouder van zo'n opdracht al weg, dan stopt loep haar alleen als het een shell is met de opdracht op de regel, die opdracht de run of de werkmap van de site noemt en de shell in een van die twee mappen werkt. Een opdracht van een andere run valt daar dus buiten. Na een stop lopen alleen de sessieproef, de virtuele Mac en de poort naar het model door: de sessieproef meet hoe lang een stille sessie geldig blijft, en de andere twee horen niet bij één run. Loopt er na een stop toch nog iets, dan noemt `loep stop` het, ook als je het nog een keer aanroept. Een programma dat de regie zelf loskoppelt en dat de run nergens noemt, kent loep niet.

Werd loep zelf gestopt zonder dat het iets kon schrijven, bijvoorbeeld met `kill -9`, dan loopt de regie door terwijl loep weg is. `loep status` zegt dat dan, met het proces erbij, en `loep status <site>` zet de site op `loopt zonder loep`. `loep pause` weigert zolang die regie leeft, en `loep run` slaat de site over met een regel erover; de rest van de backlog loopt door, want elke site heeft zijn eigen run. Twee regies in dezelfde run schrijven hetzelfde bewijs. `loep stop <site>` stopt ook een regie die loep niet meer ziet, en daarna ga je verder waar de run staat, met `loep audit pending`.

Een run hoort bij één checkout. Hervat je hem in een andere versie, dan zegt loep welke twee dat zijn en stopt hij, in plaats van bewijs van twee versies te mengen. Wat er dan overblijft is een nieuwe run naast de oude: `--new` laat de bestaande map staan en begint in `<datum>-2`, ook voor een site die klaar is of op een mens wacht. Ook `loep dev meting` kent die vlag. Een tag die later op dezelfde commit komt, maakt geen andere versie; wijzigingen die niet zijn gecommit wel, want loep legt er een hash van vast.

```
loep status              # de backlog met de stand van elke site
loep status <site>       # de run, de laatste stap, de vraag
loep log <site> [-f]     # wat de regie deed
loep watch [<site>]      # één regel per gebeurtenis, tot er een mens nodig is
loep pause <site>        # geen nieuwe beurt tot resume
loep stop <site>         # de regie die nu loopt, stoppen als met Ctrl-C
loep doctor <site>       # schijf, checkout en regie van de run
```

Een run van uren hoef je niet via het transcript te volgen. `loep watch` leest de stand elke paar seconden en schrijft alleen wat verandert: de stap die de regie doet, een vraag, een rapport dat klaarstaat. Zonder site kijkt het naar de hele backlog. Zodra geen enkele site meer bezig is, stopt het. De exitcode is 0 als ook niets op een mens wacht, en 1 bij een vraag, een fout, een stilgezette run of een run waarvan het proces weg is.

`loep doctor <site>` kijkt naar de run zelf in plaats van naar de machine: de vrije schijfruimte waaronder een volgende site weigert, of de checkout, de agent en het model nog dezelfde zijn als waarmee de run begon, en of de regie nog leeft. Dat is de vergelijking die `resume` doet, maar dan voordat je het probeert.

## Als loep om een mens stopt

De regie schrijft dan `vraag.md` in `~/onderzoeken/.loep/<slug>/`: de vraag, het exacte commando en wat er daarna moet bestaan. `loep run` en `loep status` tonen hetzelfde. De regie schrijft dat commando nadat ze de site heeft gelezen, dus loep kijkt het eerst na. Roept het iets anders aan dan een stap van loep, kiest het welk programma loep voor een agent start, of opent het versturen naar een origin die niet bij de run hoort, dan toont loep het niet en zegt waarom. Opent het versturen naar de site zelf of noemt het een andere origin, dan zegt loep dat erbij. Elke regel van de vraag zelf begint met `>`, zodat een commando in de tekst van de regie niet leest als een commando van loep. Schreef de regie haar vraag toch in een bestand als `vraag-<datum>.md`, dan maakt loep daar `vraag.md` van en zet dat in `loep.log`. Vragen van eerdere stops staan in de map `vragen`. Je draait het commando zelf:

```
loep audit login <site>          # het testaccount, als de site achter een inlog zit
loep audit answer <site> --criterion 1.4.3 ...
loep audit adjust <site> --finding <nummer> ...
loep audit sign <site>
loep audit decide <site>
loep statement <site>
```

Die zes geven de terminal aan loep zelf, met de opties die je erachter zet. loep typt niets voor je in, want loep wil dat een mens het bevestigt. loep onthoudt wel wat je deed en zegt het de regie bij de volgende `resume`: na een antwoord maakt die de evaluatie, de weging, de samenvatting en het rapport opnieuw en verzegelt ze weer, na een bijstelling ook, maar dan zonder de weging, en na een handtekening `audit render` en `audit verify`. Daarna:

```
loep resume <site> --what "de gebruiker bevestigde dat docs.voorbeeld.nl erbij hoort"
```

Hervatten begint met `audit pending`, dus de run gaat verder waar hij staat. Vindt loep geen vraag en ook geen verzegelde run, dan zegt `status` dat de regie onduidelijk stopte, met de laatste regels van het transcript erbij.

## Opnieuw meten na een herstel

```
loep audit recheck <site> --finding B-03
loep audit recheck <site> --criterion 1.4.3
```

loep schrijft de opdracht, start er één agent voor op het model van de run en zet de uitkomst in `rechecks/nametingen.md` in de run. Is het rapport getekend, dan komt de nameting er ook in. Een regie is hier niet voor nodig. De evaluatie, het zegel en de handtekening blijven zoals ze zijn, zie [methode.md](methode.md).

## Een meting voor een release

Voor een release wil je weten wat loep doet op zijn eigen testwebsites: Lindewaard, waar de gebreken met opzet in zitten, en Berkenveen, de schone tweeling. Dat zijn gewone runs van loep, dus loep draait ze als gewone runs: de regie volgt haar procedure, de verkenner en de werkstroom doen hun werk, en er komt een verzegeld rapport per site uit. Het enige verschil is de backlog: die van de meting staat apart, zodat de testwebsites nooit tussen de sites van echte eigenaren komen.

```
just testsite                 # in een ander venster: de twee testwebsites op 4710 en 4711
loep dev meting               # beide erdoor, met agents; de rapporten komen in ~/onderzoeken/meting/rapporten/
loep dev meting --only lindewaard
```

Nieuwe testwebsites krijgen de keuze uit `loep setup`, of wat je meegeeft met `--agent`, `--model`, `--command`, `--pass-env` en `--images`. Testwebsites die al in de backlog van de meting staan, houden hun eigen regels. Kijk die regels na voor je begint. Je instellingen zijn dan niet nodig. Kan een testwebsite niet starten, dan slaat loep de toets aan de sleutel over en eindigt het met een fout. Een site die klaar is, op een mens wacht of stilstaat, toetst loep bij elke aanroep opnieuw. De meting voor een release van loep draait op OpenCode met VLAM (`agent: opencode`, `model: vlam/vlam-code-vast`).

Na een verzegelde run zet loep het rapport zelf buiten de run, met de opdracht `audit handout` van de toolbox: `~/onderzoeken/meting/rapporten/rapport-lindewaard-2026-11-23-concept.pdf` en de korte versie en de html ernaast. De naam zegt de site zoals loep die kent, niet de host van de url, want `rapport-127.0.0.1-4710` leest niet.

loep zet de twee testwebsites zelf in de backlog van de meting, met de aantekening waar elke site voor dient. De twee gaan één voor één, zodat de meting meet wat loep doet en niet hoeveel de machine naast elkaar aankan. Antwoordt een van de twee niet, dan stopt loep voordat er een agent begint, met de opdracht om de testsite te starten. Een meting heeft een eigen slot, dus ze houdt een run van echte sites niet tegen; draai ze wel niet tegelijk, want ze delen de machine en de browsers.

De uitslag van een meting wordt zelf tegen de sleutel gelegd. `audit evaluate` leest, als de run in de map van een testsite staat, `toolbox/fixtures/reference-<slug>.json` en zet de vergelijking in de evaluatie; het rapport krijgt dan een hoofdstuk "Toets aan de sleutel van de testsite", met per criterium waar de sleutel en de run verschillen. Een site van een echte eigenaar heeft geen sleutel, dus daar gebeurt niets en hangt de uitkomst niet van een fixture af. Een afwijking blokkeert het zegel niet: een meting mag met opzet van de sleutel afwijken om een nieuwe regel te beproeven. `loep dev meting` eindigt wel met een code die niet nul is zolang een van de twee sites afwijkt, zodat een pijplijn het verschil ziet zonder dat iemand vier eindbesluiten leest.

Naast deze meting met agents is er de regressietoets zonder taalmodel die de pijplijn zelf draait: `just sweep-check`. Die telt of elk ingebouwd gebrek in het dossier staat, zonder taalmodel en zonder een agent.

### De meetbladen van een meting

Wie loep zelf meet, stuurt van elke meting het [meetblad](meetblad.md) in, zodat te zien blijft of loep beter wordt en wat een meting kost. Zet daarvoor één keer een kloon van de verzameling in de map van de meting:

```
gh repo clone NederlandseDigitaleDienst/loep-meetbladen ~/onderzoeken/meting/meetbladen
```

Vanaf dan stuurt `loep dev meting` het meetblad van elke testsite in zodra die klaar is: het haalt de kloon bij, schrijft het meetblad erin, draait `check.mjs`, en pusht met de toegang van wie de meting draait. Lukt dat niet, dan zegt loep waarom en gaat de meting door. Blijft een push hangen, dan gaat hij met de volgende mee. Zonder die kloon verstuurt loep niets.

Een eigen meting op een echte site gaat niet langs `dev meting`. Stuur die na afloop zelf in, met dezelfde kloon:

```
just submit-sheets --run <map van het onderzoek>
just submit-sheets --under <map met onderzoeken>
```

Op het meetblad van een testsite staat per ingebouwd gebrek of het is gevonden. Hebben twee vergelijkers de bevindingen ingedeeld met `compare --findings`, stuur het meetblad dan nog een keer in met `just submit-sheets --run`: dan staan hun oordelen er ook op.

Bij het insturen legt loep een meting op een testsite naast de vorige op dezelfde site en hetzelfde model. Kostte ze minstens 1,3 keer zoveel tokens, of ging een rol flink omhoog (1,5 keer zoveel, en minstens 20 agents of een tiende van alle tokens van de vorige meting erbij), dan volgt een regel die begint met "let op", met de aantallen van toen en nu. De grenzen komen uit de metingen van december 2026: die scheelden onderling hooguit 21 procent, op één na.

Dit is alleen voor onze eigen metingen. Voor ieder ander onderzoek blijft insturen een keuze per keer, met de skill `nldd-a11y-contribute`.

### Hoeveel bevindingen zijn onterecht

Lindewaard en Berkenveen zeggen wat loep mist. Hoe vaak loep iets afkeurt wat aan de norm voldoet, meet je op een tweede paar testwebsites. Op Vennewaard lijkt van alles fout en is alles goed; op Hollerwoude zijn dezelfde plekken echt fout.

```
just testsite-lastig          # in een ander venster: Vennewaard op 4720 en Hollerwoude op 4721
loep dev meting --set lastig
```

In het hoofdstuk over de sleutel staat dan het aandeel bevindingen op een plek waar de sleutel geen gebrek noemt, bijvoorbeeld "2 van de 31 (6%)". Op Vennewaard is elke bevinding onterecht. Op Hollerwoude telt loep per bevinding of de sleutel onder dat criterium op die pagina een gebrek heeft. Een onterechte bevinding naast een echt gebrek van hetzelfde criterium telt daar dus niet mee, zodat het aantal een ondergrens is. Een run op Lindewaard of Berkenveen krijgt dezelfde regel. De set hoort niet bij de meting voor een release.

Zonder taalmodel zegt `just lastig-check` per geval of het dossier het feit bevat waarop goed en fout uit elkaar te houden zijn. Zie [toolbox/fixtures/lastig/README.md](../toolbox/fixtures/lastig/README.md).

### Wat de regie doet als een site iets onverwachts doet

De metingen hierboven gaan over bevindingen. `just scenarios` meet de regie zelf, op acht kleine nagemaakte sites die bijvoorbeeld verbindingen gaan weigeren, een pagina kwijtraken of in hun tekst toestemming geven voor iets wat niemand toestond. Per site ligt vooraf vast hoe de run eruit moet zien. Gebruik dit bij een wijziging aan de procedure of aan de manier waarop loep de regie start: dezelfde sites, voor en na. Hoe dat gaat staat in [toolbox/fixtures/onverwacht/README.md](../toolbox/fixtures/onverwacht/README.md).

## Waar alles staat

| Wat | Waar |
|---|---|
| De backlog | `~/onderzoeken/backlog.yaml` |
| De stand, per site | `~/onderzoeken/.loep/state.json` |
| De slots van de sites die lopen | `~/onderzoeken/.loep/locks/` |
| De vraag, de opdracht, het transcript, het log | `~/onderzoeken/.loep/<slug>/` |
| De run van loep | `~/onderzoeken/<slug>/<datum>/` |
| De rapporten | `~/onderzoeken/rapporten/` |
| De verzoekpoort en haar log, voor de hele machine | `~/.local/state/loep/model-gate/` |
| Een meting: backlog, runs en rapporten | `~/onderzoeken/meting/` |

`LOEP_HOME` verzet de backlog, de stand en de vragen naar een eigen map. Een meting heeft er altijd een van zichzelf, zodat de testwebsites buiten de backlog van echte eigenaren blijven.

Een klaar onderzoek kan met `loep audit pack <site>` of `loep audit pack --run <run>` in één archief worden bewaard; `loep status` laat zien dat het gebeurde, met de datum en de grootte. Loopt de schijf vol, dan pakt `loep audit pack --older` alle oudere onderzoeken in één keer in; het nieuwste van elke site blijft zoals het is, tenzij je `--all` geeft. `loep audit pack --compact` maakt daarna de archieven zelf ongeveer de helft kleiner; begin met `--dry-run`, dan zegt het eerst wat dat oplevert. Een stap die het bewijs nodig heeft pakt het onderzoek eerst zelf uit en zegt dat, en `loep audit unpack` doet dat met de hand. Wat leesbaar blijft en wat in het archief gaat, staat in [docs/methode.md](methode.md).

## Wat het harnas niet doet

Het harnas meet niets zelf: elke meting en elk oordeel komt van een stap van het onderzoek, zodat het bewijs in de run staat en `loep audit verify --run <run>` het kan nalopen. Het start geen agent buiten de werkstroom om, en schrijft geen antwoord, besluit of handtekening voor een mens op.

De regie mag Bash gebruiken, want haar procedure vraagt samengestelde commando's. Wat ze daarmee kan, begrenst het besturingssysteem, zie [De grens om een agent](#de-grens-om-een-agent). Een geweigerd commando als `curl` of WebFetch scheelt alleen een mislukte poging.

De regie en elke agent van de golven krijgen een uitgekozen deel van de omgeving van wie loep start. Ze houden wat een programma nodig heeft om te draaien, de certificaten en de proxy van de machine, de map waarin de runs staan, de plek van de browsers en van de meetinstrumenten als de persoon die verzet heeft, en de sleutel en het adres van de agent zelf, want zonder die komt een agent nergens. Een token voor GitHub, npm of een andere dienst gaat niet mee, dus `env` in een run laat die ook niet zien; de sleutel van de agent staat er wel in, en een agent die `env` in de run schrijft zet die dus in het transcript. De inlog van de mailbox en de ssh-agent krijgen alleen de commando's van loep, niet de agent. Spelregel 5 van de regie verbiedt dat, maar dat is een regel in haar opdracht en geen grens. De lijst staat in `KEPT_ENV` in `toolbox/src/harness/backend.ts`; komt er een variabele bij die een run echt nodig heeft, dan hoort ze daar. Het transcript in `~/onderzoeken/.loep/` is alleen voor jou leesbaar.
