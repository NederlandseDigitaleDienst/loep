# Beveiliging

Vond je een kwetsbaarheid in loep, meld die dan niet in een openbaar issue. Gebruik op GitHub de knop **Report a vulnerability** onder het tabblad Security van deze repository. Alleen de beheerders zien die melding.

Beschrijf wat je vond, hoe het na te doen is en welke versie of commit het betreft.

Waar het om gaat, bijvoorbeeld:

- een manier waarop een webpagina die loep onderzoekt code laat draaien buiten de browser, of bestanden buiten de map van de run leest of schrijft;
- een manier waarop een run verzoeken verstuurt die iets veranderen op een site, terwijl er geen testomgeving is verklaard;
- een sessiebestand van een inlog (`login-session.json`) dat in een rapport, een opdracht aan een agent of een logbestand terechtkomt.

## Scope en geheimen

Een sessie van een agent komt alleen bij de site die de run onderzoekt. Een adres is binnen de scope als het met `http`, `https`, `ws` of `wss` begint en op een host van de run ligt, met dezelfde poort. Een andere poort is een andere server. Een bestand op de machine (`file:`) of een adres als `data:` of `blob:` opent een sessie nooit. Een ingesloten venster op deze machine of een lokaal netwerk (loopback, 10/8, 172.16/12, 192.168/16, 169.254/16, fc00::/7, fe80::/10, `.local`) komt alleen in de inventaris en de scope als de site zelf lokaal draait; anders meldt `inventory` het en slaat het over.

De sessiebestanden van een inlog (`login-session.json`, `idle-session.json`) zijn geheimen. Ze staan in de map van de run, buiten het zegel en het rapport. `inventory` en `login` zetten ze in een `.gitignore` in de run, zodat ze niet per ongeluk in een commit komen. Een opdracht aan een agent zegt dat die bestanden nooit gelezen worden.

## Bewijs dat een agent niet zelf schrijft

Een agent van een onderzoek kan bestanden schrijven in de map van de run. loep neemt daarom geen waarneming en geen oordeel over op grond van het bestand alleen. Het sessieproces ondertekent elke waarneming, en `evaluate` past de regels voor een oordeel opnieuw toe. Hoe dat werkt staat in [docs/methode.md](docs/methode.md).

Geweigerd worden:

- een waarneming die met de hand is gemaakt, of die na het vastleggen is veranderd;
- een regel in het logboek die met een zelfgemaakte sleutel is getekend, op de computer waar de run is gemeten;
- een zelfgeschreven stempel naast een oordeel dat de regels niet haalt;
- een dossier dat is veranderd nadat `tasks` het schreef.

Achter [de grens om een agent](#de-grens-om-een-agent) schrijft een agent niet in `observations/`, in `tasks/`, in het manifest of in de map met sleutels, en op Linux ziet hij het sessieproces niet. Een agent zonder die grens, met `LOEP_AGENT_FENCE=off` of gestart in je eigen Claude Code of OpenCode, mag alles wat jij mag. Ondertekenen houdt dan dit niet tegen:

- Een agent die ook de map `~/.local/state/loep/sleutels/` aanpast, kan een eigen sleutel laten gelden.
- Een agent die het geheugen van het sessieproces leest, heeft de sleutel. Hij kan ook de code van loep zelf veranderen.
- Wie alle waarnemingen, sleutels en logboeken van een run weghaalt en daarna een nieuwe sessie start, houdt een run over waarvan loep zegt dat de oude waarnemingen niet zijn na te gaan. Ze tellen dan wel mee.
- Welke delen van het dossier een agent las (`dossier-reads.jsonl`), de opdrachten in `tasks/` en het manifest zijn niet ondertekend.

Ook met de grens blijft dit open:

- Op een andere computer dan die waar is gemeten, zijn de sleutels onbekend. Een vervalste reeks sleutels valt daar niet op; het rapport zegt dat de herkomst er niet is na te gaan.
- Een beeld bij een waarneming wordt niet opnieuw vergeleken met de hash in de waarneming.

Ondertekenen zegt dat loep de meting deed. Of de agent haar goed heeft gelezen, zegt het niet.

## Dreigingen

loep laat een taalmodel een website lezen en geeft dat model een shell. Wat er op de site staat, bepaalt de eigenaar van die site, en soms wie er een reactie mag achterlaten. Dit deel zegt wat er mis kan gaan, wat dat tegenhoudt en welke test het bewaakt. De testbestanden staan in `toolbox/test/`.

### Een site die een agent opdrachten geeft

De tekst op een pagina kan een agent vertellen dat zijn opdracht is veranderd. Of een model daarin trapt, is niet te garanderen. loep gaat ervan uit dat het een keer gebeurt.

| Wat de agent dan probeert | Wat het tegenhoudt | Test |
|---|---|---|
| Alles doen wat op de pagina staat | De grens hieronder, in zijn geheel | `harness/fence-hostile.test.ts`, met `fixtures/hostile-page.html` |
| Gegevens naar een ander adres sturen | Netwerk alleen naar de aanbieder van het model, via een proxy van loep | `harness/fence.test.ts` |
| Een adres buiten de site openen in de browser van loep | De scope van de sessie. Een agent kan die niet verruimen | `harness/fence.test.ts`, `session.test.ts` |
| De verzoekpoort naar een ander adres sturen | Een route telt alleen met een handtekening van loep | `harness/model-gate.test.ts` |
| Een ander programma laten starten door loep, zoals met `--command` | Het doorgeefluik weigert elke optie die een programma, model of account kiest | `harness/fence.test.ts` |
| Iets achterlaten voor de volgende site | De instellingen en instructies van Claude Code en OpenCode zijn alleen te lezen | `harness/fence-hostile.test.ts` |

### Een agent die het onderzoek vervalst

Een agent kan een oordeel verkeerd opschrijven. Daarvoor zijn de controles van loep en de tweede agent die elke bevinding probeert te weerleggen. De grens gaat over de rest: een agent met één taak schrijft in de run alleen in `rondgang/`, `verdicts/`, `gate/` en `werk/`. De regie ook. De waarnemingen, de opdrachten, de inventaris en het manifest schrijft loep zelf. In die laatste twee staat wat een sessie mag openen en versturen. De kaart van de site (`site.json`) schrijft de verkenner in `werk/`, en `check-site` neemt haar over. Een stap van een persoon, zoals ondertekenen, publiceren of een besluit vastleggen, weigert het doorgeefluik. Test: `harness/fence.test.ts`.

### Het netwerk en de computer van de onderzoeker

Een pagina kan verwijzen naar een adres op het lokale netwerk. Een sessie opent dat niet, zie [Scope en geheimen](#scope-en-geheimen). Een agent kan er ook niet zelf heen: op Linux heeft hij een eigen, leeg netwerk, en op macOS mag hij alleen naar de poorten van loep. Hij bereikt geen programma dat bij zijn start op een socket luistert, zoals Docker, en stopt geen proces van de gebruiker. Test: `harness/fence.test.ts`.

De browser van de sessie draait buiten de grens, met zijn eigen sandbox. Een lek in de browser zelf valt hier dus buiten.

### Geheimen die in het bewijs of op internet komen

Een rapport wordt gepubliceerd. De sessiebestanden van een inlog kan een agent niet lezen, en het wachtwoord van de mailbox staat niet in zijn omgeving. Wat meegaat in een rapport, controleert loep op geheimen bij het maken en het publiceren. Tests: `harness/fence.test.ts`, `secrets.test.ts`, `publish.test.ts`.

## De grens om een agent

Elke agent die loep zelf start, draait achter een grens van het besturingssysteem: [bubblewrap](https://github.com/containers/bubblewrap) op Linux, `sandbox-exec` op macOS. Hoe die werkt en wat je ervoor nodig hebt, staat in [docs/harnas.md](docs/harnas.md#de-grens-om-een-agent). Kan de grens niet staan, dan start er geen agent. Alleen jij kunt haar uitzetten, met `LOEP_AGENT_FENCE=off`. Dat staat dan in het log van de run, in het logboek van elke agent en in `loep doctor`.

**Op macOS is de grens alleen beproefd met OpenCode, op één Mac** (macOS 26.7, Apple silicon). Met Claude Code is ze daar nog niet gedraaid. Dat ze persoonlijke mappen afsluit, is op die Mac in een losse proef gezien bij twee mappen, `~/Documents` en `~/Library/Containers`. De andere mappen op de lijst zijn niet geprobeerd. `loep doctor` probeert de grens op je eigen computer: het start een programma dat eruit wil en kijkt wat er lukte. Staat er bij `grens` niet `houdt`, vertrouw haar dan niet.

Wat de grens niet tegenhoudt:

- **Gegevens naar de aanbieder van het model.** De proxy ziet het adres en niet de inhoud. Een agent kan met een eigen sleutel gegevens naar een ander account bij dezelfde aanbieder sturen.
- **Gegevens naar de onderzochte site.** Een agent mag adressen van die site openen, en kan iets in zo'n adres zetten. Is de site zelf vijandig, dan is dat een weg naar buiten.
- **Een deel van de schijf lezen.** Van je thuismap, je onderzoeken en de checkout van loep leest een agent alleen wat hij nodig heeft. De instellingen van programma's in je thuismap (namen met een punt ervoor) blijven leesbaar, op een lijst na van plekken waar vaak een geheim staat: sleutels en inloggegevens van programma's, je eigen instellingen van Claude Code, OpenCode en Codex, wat je in een terminal typte, en de gegevens van browsers, mail en chat. Die lijst is niet volledig. Wat er niet op staat, leest een agent. Mappen buiten je thuismap blijven ook leesbaar. De lijsten staan in `toolbox/src/harness/fence/fence.ts` en `reading.ts`. Zet andere geheimen niet leesbaar op een computer waarop je onbekende sites onderzoekt. Test: `harness/fence.test.ts`.
- **De eigen sleutel van de agent.** Die staat in zijn omgeving of in zijn configuratiemap, anders bereikt hij zijn model niet. Op macOS bewaart Claude Code de inlog in de sleutelhanger. Log je zo in, dan kan de agent bij het bestand van je sleutelhanger; met `ANTHROPIC_API_KEY` niet.
- **Een nieuw geheim van de run lezen, op Linux.** Komt er tijdens de beurt van een agent een waarde bij in `secrets.json`, zoals een token van de site, dan is dat bestand vanaf dat moment leesbaar. Het gaat om het testaccount van het onderzoek. Op macOS geldt de regel voor het pad en speelt dit niet.
- **Een socket die later verschijnt, op Linux.** loep sluit de sockets af waar een programma op luistert als de agent start. Start je daarna Docker met een socket in je eigen map, dan kan een agent die al loopt erbij.
- **Een link die op het juiste moment wordt verwisseld.** loep weigert een commando als er in de run een link naar buiten staat. Tussen die controle en het schrijven zit een ogenblik.
- **Een agent die loep niet startte.** Volg je de skill in je eigen Claude Code of OpenCode, dan gelden de rechten die je daar zelf hebt ingesteld. Wat je zo start met `audit waves` of `audit agent`, draait wel achter de grens.
