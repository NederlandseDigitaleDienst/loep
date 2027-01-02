# Het meetblad

Soort: naslag, bij de code van het commando `contribute` (`toolbox/src/lib/run-sheet.ts`). Een veld dat erbij komt of verandert, werkt dit bestand in dezelfde commit bij, en de controle in de verzameling ook.

Een meetblad is één JSON-bestand per onderzoek of snelle meting. Het zegt iets over loep en niets over de site. Waarom het bestaat en hoe het wordt gebruikt, staat in [methode.md](methode.md#het-meetblad-en-het-regelregister); hoe je er een instuurt in [gebruik.md](gebruik.md#een-meetblad-insturen).

## Wat er nooit op staat

Het adres of de naam van de site, een pagina, een selector, een zin uit een oordeel, een bevinding of een pagina, een schermafbeelding, HTML, en wie het onderzoek deed, tekende of besloot.

Dat is op drie plekken geborgd:

- **Bij het maken.** Elke waarde komt uit een vaste lijst, is een regelnummer of een criterium, of is een getal. Een tekst die geen woord van loep is, wordt niet overgenomen.
- **Bij het schrijven.** `contribute` houdt het meetblad tegen wat erop mag staan: alleen de eigen velden, alleen waarden die een woord van loep zijn, alleen technieken die loep kent, niets dat op een adres lijkt, niet de host van de site, en niet de naam van de site als model, als regel of als naam van een proef. In de naam van een proef mag ook geen deel van de host en geen woord uit de naam van de site of de organisatie staan. Vindt het iets, dan schrijft het niets en eindigt het met 1. Het zoekt niet naar losse woorden van de site: een site die "open" heet, heeft een meetblad vol met het veld `open`, en een site op de host `web` een meetblad vol met `qualweb`. De melding noemt het soort en het veld, nooit de waarde, omdat ze wordt doorgegeven aan de makers van loep.
- **Bij het insturen.** `check.mjs` in de verzameling weigert een bestand met een onbekend veld, een waarde die geen woord van loep is, of iets dat op een adres lijkt. Ook een soort run die loep niet kent, een verwijzing die geen nummer van een meetblad is, en een naam van een proef die geen woord van kleine letters, cijfers en streepjes is. Of die naam de site noemt, kan `check.mjs` niet zien, want het kent de site niet: dat houdt alleen `contribute` tegen.

## Wat een meetblad wel prijsgeeft

Een meetblad is te koppelen aan een rapport. Is het rapport van het onderzoek openbaar, dan kan iemand met toegang tot de verzameling het meetblad eraan koppelen door de uitkomsten per criterium naast elkaar te leggen, en weet hij dan van welke site het is. Wat hij daarmee extra ziet, is wat op het meetblad staat: aantallen, versies, het taalmodel, de duur, en wat mensen besloten als aantallen.

De uitkomst per criterium is zelf die vingerafdruk, en zonder haar is een meetblad niets waard. Daarom is alleen grover gemaakt wat de koppeling makkelijker maakt en voor onderzoek weinig kost: het aantal bevindingen per criterium en het aantal pagina's van de site staan er als klasse op. Van een onderzoek zonder openbaar rapport is de koppeling niet te maken. Behandel de verzameling als herleidbaar voor wie erin kan lezen.

## De velden

| Veld | Wat het is |
|---|---|
| `schema`, `kind` | `1` en `run-sheet` |
| `id` | Zestien tekens van een hash van wat de run mat (het zaad van het manifest, of bij een oude run de inventaris) en van zijn oordelen. Hetzelfde na opnieuw evalueren, wegen, tekenen of een besluit, zodat een run die twee keer wordt ingestuurd één bestand blijft dat wordt bijgewerkt. Anders voor een tweede beoordeling van dezelfde veegronde. Een kopie van een run in een andere map geeft hetzelfde nummer |
| `siteKey` | Zestien tekens: een hash met sleutel van het adres van de site: de host zonder `www.` en het eerste deel van het pad van het startadres uit de inventaris. Niet het protocol, en niet een bestand zoals `index.html`. De sleutel staat in een bestand op de machine van de inzender |
| `month` | Jaar en maand van het onderzoek. Niet de dag |
| `runKind` | Wat voor run het is. `audit`: een run op de site van een eigenaar. `testsite`: een run op een testsite van loep, waarvan de antwoorden vastliggen in de repository. `trial`: een proef, die loep zelf toetst. Zie [Soort run](#soort-run). Een meetblad van voor dit veld geldt als `audit` |
| `evidenceOf` | Het nummer van het meetblad waarvan deze run het bewijs opnieuw beoordeelde, als het bewijs niet in deze run is verzameld. Anders `null`. Alleen het nummer, niets anders |
| `trialName` | De naam die `evaluate --trial` of `contribute --trial` aan de proef gaf: één woord van kleine letters, cijfers en streepjes. Anders `null` |
| `toolbox.version`, `browser`, `engines` | De versie van loep, van Chromium en van elk van de vier regelsets |
| `models` | De taalmodellen uit `modelsPerRole` en `usage`, als id |
| `modelsPerRole` | Per rol welk model, hoeveel agents, en in `from` waar dat vandaan komt. `harness`: loep startte de agents op dat model, of het programma noemde het. Dat gaat voor op wat een agent over zichzelf zegt, want dat is niet na te gaan. `agents`: wat de agents opgaven, alleen voor een rol waar loep zelf niets van bewaarde, zoals in een run van voor de logboeken per agent. Van de naam blijft alleen het id over, zonder de aanbieder ervoor. `other` telt agents op een model zonder id dat loep herkent, `notGiven` de agents die niets opgaven |
| `usage` | Per rol en model wat de agents gebruikten. Zie [Verbruik](#verbruik). `null` bij een run van voor de logboeken per agent |
| `purpose` | `verbeteren` of `verantwoorden` |
| `followsUp` | Of het onderzoek volgt op een eerder onderzoek van dezelfde site |
| `technologies` | De technieken die loep op de site herkende, zoals `Web Components (shadow DOM)` |
| `size` | Aantal pagina's in de steekproef, paginatypen, documenten en ingesloten vensters, en het aantal pagina's op de site als klasse (`0-49`, `50-199`, `200-999`, `1000+`) |
| `criteria` | Per succescriterium: de uitkomst, de grond, of de twee beoordelingen het eens waren, hoe het is vastgesteld, de uitkomst per ronde, het aantal bevindingen als klasse (`0`, `1`, `2-5`, `6+`), en per soort het aantal open punten |
| `builtIn` | Alleen bij een run op Lindewaard, Berkenveen, Vennewaard of Hollerwoude: per ingebouwd gebrek of het is gevonden. Zie [Gevonden en gemist op een testsite](#gevonden-en-gemist-op-een-testsite). Anders `null` |
| `rulings` | Per regel en criterium: hoe vaak een beoordelaar die de regel noemde zei bevinding, niets aan de hand, ander criterium of open. Een beoordelaar schrijft de naam van een regel zelf; alleen een naam die een regelset in deze run gaf, wordt overgenomen |
| `sessions` | Per regelset, regel en criterium: hoeveel elementen de regel afkeurde in een sessie van een agent, en hoe de andere regelsets erover dachten: ook afgekeurd (`agreed`), niets gezegd (`alone`) of goedgekeurd (`contradicted`). Een element van een pagina telt één keer per regel, hoe vaak een agent er ook naar vroeg. Een regel die over het element alleen twijfelde, telt niet |
| `sweep` | Per regelset en regel uit de veegronde: op hoeveel pagina's afgekeurd, twijfel en geslaagd, en hoeveel elementen afgekeurd |
| `probes` | De proeven van de veegronde: op hoeveel pagina's reflow, zoom en tekstafstand iets zagen, en hoe vaak de wandeling met Tab niet rond kwam |
| `gate` | De bewijspoort: voldoende of niet, het aantal rondes van de verkenner, het aantal keren opnieuw vegen, en het aantal aanvaarde gaten |
| `defects` | Het aantal gebreken, geteld naar ernst en naar eigenaar |
| `human` | Wat mensen deden, als aantallen: getekend of niet (uit `signed/signature.json`), criteria die een persoon vaststelde, besluiten per soort, het aantal bevindingen dat opnieuw is gemeten met een uitkomst die standhoudt, en de status van de verklaring (A tot en met D) |
| `seconds` | De duur per commando, opgeteld |
| `sessionsPerRole` | Per rol het aantal sessies en hoe vaak het budget is verlengd |
| `quick` | Alleen bij een snelle meting: het aantal pagina's, of er iets over de pagina lag en of er is weggeklikt, per regel en proef het aantal plekken op een sterke en op een zwakke grond, en hoe de vergelijking met de basislijn afliep |

Een onderzoek van een oude versie van loep heeft minder: een beoordelaar legt pas sinds 0.18 per regel een uitspraak vast. Wat een run niet heeft, is op het meetblad leeg of `null`. Er wordt niets geschat.

## Verbruik

`usage` komt uit wat loep zelf bewaarde: de logboeken in `agent-logs/` en `regie-verbruik.jsonl` in de run. Uit die bestanden gaan alleen getallen, de rol en het id van het model mee. Eén rij per rol en model:

| Veld | Wat het is |
|---|---|
| `role` | `lead` (de regie), `explorer`, `gate`, `stand` (vraagt waar de run staat), `walk`, `judge`, `verifier`, `finisher`, `weigher`, `merger`, `summary`, `compare`, of `other` voor een opdracht die loep hier niet kent |
| `agents` | Het aantal agents met dit als hun voornaamste model. Een nieuwe poging is een nieuwe agent. Bij de regie het aantal keren dat loep haar startte |
| `incomplete` | Bij hoeveel daarvan het verbruik niet of niet helemaal bekend is, zoals een agent die werd gestopt. De tokens zijn dan een ondergrens |
| `turns` | Verzoeken aan het model bij OpenCode, beurten zoals Claude Code ze telt bij Claude Code. Vergelijk ze dus niet tussen die twee |
| `tokens` | `input` (niet uit de cache en er niet naartoe), `cacheWrite`, `cacheRead` en `output`, het denkwerk meegeteld. Meldde een model in de hele run geen cache, zoals VLAM, dan zijn `cacheWrite` en `cacheRead` `null` en staat alle invoer onder `input` |
| `seconds` | `added` is de tijd van alle agents opgeteld, `elapsed` de tijd waarin er minstens één liep |

Een subagent die een agent op OpenCode zelf start, staat niet in zijn uitvoer en telt niet mee. Bij Claude Code telt die wel mee. In een kopie die `dev variant` maakte, tellen alleen de agents van na het kopiëren. Agents van een nameting tellen niet mee.

## Gevonden en gemist op een testsite

Bij een run op een testsite van een meting staan de gebreken uit de sleutel met hun naam op het meetblad, zoals `1.1.1-artikelfoto`. Die namen staan in `toolbox/fixtures/reference-<site>.json`, dus ze zeggen niets over de site van iemand anders. De uitkomst per criterium staat voor elke run onder `criteria`, ook bij de schone sites; daar is de lijst met gebreken leeg en zegt `site` om welke het gaat.

| Veld | Wat het is |
|---|---|
| `site`, `measuredAt` | De testsite, en wanneer de run begon. Bij elke andere site blijft het bij de maand |
| `defects` | Per gebrek: `onPlace` zegt of er een bevinding staat onder zijn criterium (of een criterium dat het ook raakt) op een van zijn pagina's. Dat telt code, zonder vergelijker. Is het `false`, dan is het gebrek gemist; is het `true`, dan kan de bevinding ook over iets anders op die pagina gaan. `a` en `b` zijn de oordelen van de twee vergelijkers van `compare --findings`: `found`, `partly`, `missed`, `gone` of `outOfReach`, en `null` zolang er geen vergelijking is |
| `findings` | Het aantal bevindingen, en hoeveel er liggen op een plek waar de sleutel geen gebrek noemt |
| `withoutCounterpart` | Per vergelijker hoeveel bevindingen zonder gebrek in de sleutel terecht (`right`), discutabel (`debatable`) en onterecht (`wrong`) zijn |

De sleutel verandert soms tussen versies. `onPlace` en `outsideKey` worden daarom alleen gevuld als de sleutel sinds de run gelijk bleef; `evaluate` legt daarvoor de hash van de sleutel vast. Bij een run met een andere sleutel staan alleen de gebreken erop die de vergelijkers toen voor zich hadden, en zonder vergelijking is de lijst leeg. Is er na de vergelijking opnieuw geëvalueerd, dan telt ze niet meer. Stuur het meetblad na `compare --findings` opnieuw in; het houdt hetzelfde nummer.

De run zelf krijgt deze lijst niet: een agent die de evaluatie later leest, zou er anders in zien welke gebreken er zijn gemist.

## Soort run

Wie uit de verzameling berekent hoe betrouwbaar een regel is, wil echte sites niet vermengen met de testsites van loep, en niet met proeven waarin hetzelfde bewijs opnieuw is beoordeeld. Daarom zegt elk meetblad wat voor run het is. loep zet het veld alleen op grond van wat het zeker weet, en kijkt nooit naar de naam van een map.

- **`testsite`**: het startadres is dat van een testsite van loep (Lindewaard, Berkenveen, Vennewaard, Hollerwoude en de kleinere testsites in `toolbox/fixtures/`, op hun vaste poort van deze machine, ook als `localhost`), of `evaluate` heeft de run naast de sleutel van een testsite gelegd. Een andere poort op deze machine is geen testsite.
- **`trial`**: de evaluatie is gemaakt met `evaluate --trial <naam>`, of `contribute --trial <naam>` geeft de naam. Gebruik dat voor een run met een procedure of opdracht die nog niet is uitgebracht, of met een ander model om dat te vergelijken. Een proef blijft een proef: wie de run opnieuw evalueert zonder `--trial`, houdt de naam. Ook een proef op een testsite heet `trial`.
- **`trial` met `evidenceOf`**: met `contribute --under` herkent loep een kopie van een run waarin het bewijs opnieuw is beoordeeld. Daarvoor moet alles van het volgende gelden: de twee runs hebben hetzelfde zaad in hun manifest, de stappen van de ene zijn die van de andere met dezelfde tijden en er komen er meer na, en de langere is een kopie: `variant` maakte haar (`variant.json`), of haar sessies van voor dat punt draaiden in de map van de andere run en die van erna in een andere map. Een run die als reservekopie werd bewaard terwijl het onderzoek in de eigen map verderging, is daarmee geen proef. Ook een onderzoek dat halverwege naar een andere map verhuisde terwijl er een reservekopie bleef staan niet: zijn eerste sessies draaiden op de oude plek, niet in de reservekopie. Met `--run` van één kopie is de bron niet te zien en blijft `evidenceOf` leeg.
- **`audit`**: al het andere.

`contribute` weigert een meetblad zonder soort. Het nummer van een meetblad verandert er niet door. Wie een run eerder instuurde, krijgt bij opnieuw insturen hetzelfde bestand terug, nu met de soort. `just rule-register` telt alleen meetbladen van soort `audit`, en zegt hoeveel het er overslaat en hoeveel meetbladen nog geen soort hebben. Met `--runs` herkent het een kopie met opnieuw beoordeeld bewijs zoals `contribute --under` dat doet.

## De sleutel van de site

Runs van dezelfde site moeten bij elkaar te houden zijn, anders telt een site met zeven onderzoeken zeven keer. Een gewone hash van het adres zou te raden zijn: wie een lijst van overheidssites heeft, probeert ze allemaal. Daarom maakt `contribute` een hash met een sleutel uit een bestand op de machine van de inzender (`bijdrage.sleutel` in de configuratiemap van loep), dat daar blijft. Het bestand wordt gemaakt bij het eerste meetblad dat wordt geschreven, niet bij alleen kijken. Een bestand met minder dan 32 tekens wordt geweigerd.

Het gevolg: dezelfde site, ingestuurd door twee mensen, heeft twee sleutels en telt als twee sites. Raakt het bestand weg, dan krijgen dezelfde sites een nieuwe sleutel. Twee startadressen van één site die in hun eerste map verschillen, zoals `/` en `/nl/`, geven ook twee sleutels: aan het adres is niet te zien dat ze één site zijn.

## Wat er nog niet op staat

- **Waar een mens het oneens was met loep.** loep kan nergens vastleggen dat een bevinding niet klopt of dat er een is gemist. Dat is het gegeven waar een verzameling het meest aan heeft.
- **Of een meting twee keer hetzelfde gaf.**
