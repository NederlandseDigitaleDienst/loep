# Integratie bewijs, 2 december 2026

Deze branch voegt zeventien beoordeelde voorstellen samen op origin/main (6371088e), om conflicten en fouten te vinden voordat ze een voor een de merge queue in gaan. Ze is niet bedoeld om te mergen.

Volgorde, elk met `git merge --no-ff`: #834, #851, #844, #853, #842, #843, #846, #847, #848, #849, #850, #855, #857, #856, #858, #859, #861.

## Afspraken bij het oplossen

- `SWEEP_STAMP_VERSION` in toolbox/src/lib/sweepstamp.ts: één hoger dan main (20), dus 21, met onder 21 één regel per wijziging. Zeven voorstellen raken het stempel (#834, #853, #842, #843, #856, #858, #859); #853 zette 22, dat is 21 geworden.
- `version:` van een procedure: raakten beide kanten dezelfde procedure, dan krijgt de samenvoeging het volgende nummer na het hoogste van beide kanten, ook zonder tekstconflict. Zo is elke latere wijziging een eigen ophoging.
- Changelog-fragmenten: alle achttien staan erin; er was geen conflict in changelog.d.

## Conflicten en oplossingen per voorstel

### #844
- procedures/2.4.4.md: tekstconflict in "Wat de veegronde moet leveren". Regel van #851 (links.inStates, heeft het dossier nu) gehouden, regel van #844 over seenAt (smalle breedte) eronder. version: beide 10 naar 11, nu 12.
- procedures/4.1.2.md: geen tekstconflict, maar beide 14 naar 15; nu 16.
- toolbox/src/lib/extractors.ts: import: de ruimere lijst van #844 (contentKeyAt, withoutPageStops erbij). links: de opzet van #851 (linkFlags, inStates, criterion) gehouden, met withNarrowOnly en seenAt van #844 erin (groepeersleutel linkKey plus seenAt, seenAt op de rij, unflagged met "(alleen ...)"). controls: de opzet van #851 (controlRow, controlsInStates, focusTargetOnly) gehouden; withNarrowOnly en seenAt van #844 in de controls-extractor ingebouwd via een nieuwe helper shownControl.
- toolbox/src/lib/extractors.ts: NARROW_STATE_WIDTH = 400 stond na de samenvoeging twee keer (beide PR's voegden hem toe, zelfde waarde); de tweede declaratie weg.
- toolbox/src/lib/rundata.ts: StateEvidence.tabwalk: de Pick-vorm van #851 (stopCount, stops, initialFocus, focusThrownAwayBy) gehouden; die dekt het extra veld focusThrownAwayBy van #844.
### #853
- procedures/3.3.2.md: stap 1 van #853 (inStates bij een telling, met de bestanden van de toestand), stap 2 van #851 (velden uit forms.inStates.fields). version: beide 7 naar 8, nu 9.
- procedures/2.4.11.md (7 naar 8 aan beide kanten, nu 9) en procedures/2.5.7.md (6 naar 7 aan beide kanten, nu 8): geen tekstconflict, wel versie opgehoogd.
- toolbox/src/lib/extractors.ts: import: de lijst uit #844/#851 plus de nieuwe imports van #853 (ZOOM200_MIN_WIDTH, coversContent, Overlay). keyboard: focusInStates(run, criterion) van #851 met fixedLayers van #853 bij 2.4.11.
- toolbox/src/lib/extractors.ts: pageOfState stond twee keer (#844 lokaal, #853 geëxporteerd en met pageAddress genormaliseerd). De versie van #853 gehouden; die vergelijkt adressen ruimer en wordt elders geïmporteerd.
- toolbox/src/lib/sweepstamp.ts: geen tekstconflict, maar #834 zette 21 en #853 22. Nu 21 (één hoger dan main), met per wijziging een regel onder 21.
### #842
- toolbox/src/commands/modelsweep.ts: einde van de meting van een toestand. De Tab-loop van #834 (heldBefore, stillOpen, stateStillReachedBefore), dan de tijdslimieten, dan de plakproef van #842 als laatste meting (die sluit de context), en de return met measurementsFailed van de andere kant.
- toolbox/src/lib/rundata.ts: StateEvidence: alleen paste van #842 toegevoegd. images en backgroundImages zijn op main/#851 vervangen door facts, dus die velden van #842 (oude stand) niet teruggezet. loadRun: de nieuwe optionele bestanden van beide kanten (counts, iframes, reflow, zoom200, overlays, paste).
- toolbox/src/lib/extractors.ts: imports van beide kanten (ControlContrast/GraphicContrast en PasteField). De nieuwe extractor paste van #842 voor tables gezet; tables houdt de signatuur (run, criterion) van #851.
- toolbox/src/lib/sweepstamp.ts: #842 zette ook 21. Blijft 21, de regel van #842 als derde regel onder 21.
- procedures/3.3.8.md: geen tekstconflict, beide 6 naar 7; nu 8.
### #843
- toolbox/src/commands/collect.ts: imports van beide kanten (paste van #842, colourOnlyOrReason van #843).
- toolbox/src/lib/rundata.ts: StateEvidence: colourOnly van #843 erbij; tabwalk houdt de Pick-vorm van #834/#851 met heldAfterZoom200 van #853 (de oude vorm van #843 niet teruggezet).
- toolbox/src/lib/extractors.ts: imports van beide kanten; de nieuwe extractor colourOnly van #843 na de toestandsecties van #851 gezet (beide voegden op dezelfde plek code toe).
- toolbox/test/extractors.test.ts: import met colourOnly en focusChanges/uiContrast; de nieuwe test van #843 na de tests van #844. Bij het samenvoegen viel de afsluitende regel van de laatste test van #844 weg; teruggezet.
- toolbox/src/lib/sweepstamp.ts: #843 zette ook 21; blijft 21 met een vierde regel.
- procedures/1.4.1.md: geen tekstconflict, beide 9 naar 10; nu 11.
### #846
- procedures/3.1.2.md: #846 voegde een stap toe (textBlocks), waardoor de latere stappen een nummer opschoven. De extra regel van #851 (elementsWithOwnLanguageInStates) onder stap 6 gehouden en de verwijzing daarin van stap 7 naar stap 8 gezet; stap 7 en 8 in de tekst van #846. R3 in de tekst van #846, met de verwijzing naar elementsWithOwnLanguageInStates van #851 erin. version: beide 10 naar 11, nu 12.
- toolbox/src/commands/collect.ts en modelsweep.ts: de aanroep languagesOf met de nieuwe optie van #846 ("page", "state") en daarna de meting colourOnly van #843.
- toolbox/src/commands/instrument-tasks.ts: imports van beide kanten (statesWith, sideFilesOf).
- toolbox/src/lib/extractors.ts: imports van beide kanten (SURE_WORDS van #846).
### #847
- procedures/1.4.1.md: de nieuwe stap 6 van #843 (colourOnly) gehouden; de stappen over formFields en formErrors in de tekst van #847 (fieldsOnlyChangedLook) als stap 7 en 8. version: integratie 11, #847 10; nu 12.
- procedures/3.2.1.md: de regel over pijltjestoetsen van #847 (ook in toestanden, versturen met een pijltjestoets); de regel over de wandeling in toestanden van #844 (heeft het dossier, met seenAt), die de oude regel over de blocker vervangt. version: beide 6 naar 7, nu 8.
- procedures/4.1.2.md: de regel over settings van #847 (ook in een toestand); de regels over toestanden en blockers van #851 (controls.inStates, links.inStates, heeft het dossier nu). version: integratie 16, #847 15; nu 17.
- procedures/3.2.2.md (nu 9), 3.3.1.md (nu 11), 3.3.3.md (nu 7): geen tekstconflict, wel aan beide kanten opgehoogd.
### #848 en #849
- Zonder conflicten samengevoegd; geen procedure aan beide kanten gewijzigd.
### #850
- procedures/2.1.1.md: alleen de versie; integratie 11, #850 10; nu 12.
- procedures/4.1.2.md: de regel over dialogs.dialogs van #850 (stateChanged, appeared, closesAgain); de regels over settings (#847) en toestanden en blockers (#851) van de integratie. version: integratie 17, #850 15; nu 18.
- procedures/4.1.3.md: de eerste regel van #850 (appeared heeft het dossier nu). De tweede regel van de integratie (#847: formulieren in toestanden heeft het dossier), met de uitgevoerde zoekopdracht van #850 bij de knoppen die nog onbekend zijn. version: beide 14 naar 15, nu 16.
- toolbox/src/commands/states.ts: import uit activate.ts met contextState (integratie) en newTextWatch, TextWatch (#850).
### #855
Let op: #855 is gestapeld op een oudere stand van #850 (8d8d5920). De drie reviewcommits die daarna op #850 kwamen, zitten al in de integratie; de conflicten zijn daarom opgelost door de nieuwste tekst van #850 te houden en de toevoegingen van #855 daarin te zetten.
- procedures/2.5.8.md: stap 6 en 7 van #849 (welke links als lopende tekst tellen), stap 8 van #855 (revealedContent). version: beide 9 naar 10, nu 11.
- procedures/4.1.2.md: de regels over uitklappers in de tekst van #850 (derde keer bedienen, "tekst verschenen, niet opnieuw bediend"), met triggerState van #855 erin en de nieuwe regels over triggerRole, triggerName en revealed.controls van #855 erachter. In de lijst voor de veegronde: de regel over smalle bedieningselementen van #844 (seenAt) aangevuld met triggerRole en triggerName van #855; de regel over dialogs.dialogs van #855. version: integratie 18, #855 16; nu 19.
- procedures/1.1.1.md (nu 13), 1.3.1.md (nu 16), 2.4.7.md (nu 9): geen tekstconflict, wel aan beide kanten opgehoogd.
- toolbox/src/browser/session.ts: in socket.onMessage beide houdgrepen na elkaar: eerst holdsFrame van #842 (hold.ts, plakproef), dan heldWrites van #855 (withWritesHeld). Ze doen bijna hetzelfde (een context houdt frames tegen terwijl een proef handelt); zie "Dubbele hulpfuncties".
- toolbox/src/instruments/dialog.ts: imports van beide kanten. ProbeOptions krijgt textWatch (#850) en modelParts, revealedEngines (#855), met de hulpfuncties van #855 erna. Voor activate eerst de basislijn van #855 (markShown, IDLE_BASELINE_MS, markShown), dan de aanroep van activate met de opties van #850 (socketMessagesBlocked, socketsSent, textWatch).
- toolbox/src/commands/states.ts: imports van beide kanten; textWatches (#850) en REVEALED_ENGINE_RUNS, revealedEngines, modelParts (#855) naast elkaar; de opties en het opruimen aan het eind van beide.
- toolbox/src/lib/extractors.ts: import met DialogState (#855) en StructureCandidates (#851). dialogs: de methodetekst van #850 (nieuwste stand), met de uitleg van #855 over triggerState, revealed, focusToOpened, closedBy en modelState erachter; de rijen via dialogRow van #855.
### #857
- procedures/1.3.1.md: stap 8 van #857 (engine.inDialogs), stap 9 van #851 (de delen inStates). In de lijst voor de veegronde: de engine-regel van #857, de regel over toestanden van #851 (heeft het dossier nu). version: beide 15 naar 16, nu 17.
- procedures/3.1.2.md: de nieuwe stap van #857 over `engine` (valid-lang, sia-r7, inDialogs) als stap 9 achter de stappen van #846 en #851; de verwijzing daarin van stap 5 naar stap 6 gezet (elementsWithOwnLanguage is na #846 stap 6). version: integratie 12, #857 11; nu 13.
- procedures/2.4.4.md: alleen de versie; integratie 12, #857 11; nu 13.
- procedures/1.1.1.md: geen tekstconflict, beide 12 naar 13; nu 14.
- toolbox/src/commands/states.ts: socketMessagesSent (#850) en dismissedDuring (#857) naast elkaar.
- toolbox/src/lib/rundata.ts: FormErrorState krijgt state (#847) en viewport "smal" (#857); settings krijgt beide velden; formsInStates en arrowFocusInStates van #847 gehouden.
- toolbox/src/lib/extractors.ts: dialogs en formErrors: woord voor woord samengevoegd tegen de gemeenschappelijke basis: de methodetekst van #850/#847 met stepsNotExamined: notExaminedSteps(run, ...) van #857. focusChanges.arrowKeys: inStates van #847 en blockedStepsField van #857. settings: de methodetekst noemt nu zowel de smalle dialoog (#857) als de toestanden van het sitemodel (#847).
- toolbox/test/extractors.test.ts: één import met de namen van beide kanten; de tests van #857 na die van #843 en #844, met de afsluitende regel van de test ervoor teruggezet.
### #856
- toolbox/src/instruments/forms.ts: attemptSubmit houdt de parameter pristine van #847 en het retourtype Attempt | string van #856. Voor de eerste poging worden per formulier zowel het uiterlijk van de velden (#847, pristinePerForm) als de feiten voor de stap voor versturen (#856, factsPerForm) gelezen.
- toolbox/src/lib/extractors.ts: formErrors woord voor woord samengevoegd: de methodetekst en velden van #847 en #857 met confirmation van #856 erachter.
- toolbox/src/lib/sweepstamp.ts: #856 zette ook 21; blijft 21 met een vijfde regel.
### #858
- procedures/1.4.4.md: stap 8 (zoom.textScaling) en 9 (zoom.content) van #858, de stap over zoom.states van #853 als stap 10. version: beide 10 naar 11, nu 12.
- toolbox/src/commands/collect.ts: de plakproef van #842 en daarna de meting met alleen de tekst groter van #858; elk opent een eigen context.
- toolbox/src/commands/modelsweep.ts: import van textsize.ts (#858) naast ZOOM200_MIN_WIDTH (#853). In een toestand: reflow met held (#853); dan de tekstgroottes vóór 200% (#858); zoom200 alleen vanaf 640 pixels breed (#853), met in de callback eerst de tekstgroottes op 200% (#858) en dan stillThere (#853); daarna textScaling (#858). Gevolg: in een toestand smaller dan 640 pixels krijgt textScaling een lege lijst voor 200% (zie bevindingen).
- toolbox/src/lib/estimate-sweep.ts: de plakparameters van #842 en capturedStateShare 0.5 met de uitleg van #858.
- toolbox/src/lib/rundata.ts: textScaling van #858 vóór facts van #851 (dat links, controls en timers verving).
- toolbox/src/lib/extractors.ts: imports van beide kanten; de dekking per toestand heeft reflow320, zoom200 (#853) en textOnlyLarger (#858); in de overflow-extractor states en fixedLayersNarrow (#853) en textScaling bij zoom200 (#858); de nieuwe functies van #858 (textOnlyLarger en hulpfuncties) na fixedLayers van #853.
- toolbox/src/lib/sweepstamp.ts: #858 zette ook 21; blijft 21 met een zesde regel.
- toolbox/test/sitemodel.test.ts: in vijf testgegevens de bestanden en dekking van beide kanten (reflow, zoom200 en textScaling).
### #859
- toolbox/src/lib/sweepstamp.ts: #859 zette ook 21; blijft 21 met een zevende regel.
- toolbox/test/procedure-fields.test.ts: de test van #844 en de test van #859 na elkaar.
- procedures/1.2.1.md (nu 8), 1.2.2.md (nu 9), 1.2.3.md (nu 8), 1.2.5.md (nu 8), 1.4.2.md (nu 10): geen tekstconflict, wel aan beide kanten opgehoogd.
### #861
- procedures/1.4.1.md (integratie 12, #861 10; nu 13), 1.4.3.md (16 en 15; nu 17): alleen de versie.
- procedures/1.4.10.md en 1.4.4.md: de regels over toestanden van #853 (reflow.states, zoom.states, fixedLayersNarrow) gehouden, met de nieuwe verwijzing van #861 naar de bestanden (`reflow.json` en `reflow.png`, `zoom200.json` en `zoom200.png` in de map `files` van de toestand). 1.4.10 nu 12, 1.4.4 nu 13.
- toolbox/src/lib/dossier.ts: import met readsAnyStateSection, STATES_COMPARED_NL (#851) en siteStatesOf (#861); siteStates via siteStatesOf van #861, met inStatesMethod van #851 erna.
- toolbox/test/sitemodel.test.ts: de nieuwe vorm van #861 (stateCoverage, measuredOnStart, alleen ontbrekende metingen in coverage), met de sleutels reflow320, zoom200 (#853) en textOnlyLarger (#858) in de verwachte dekking van het menu, en de controle op textOnlyLarger van #858 omgezet naar measuredOnStart.
- toolbox/test/sitemodel.test.ts: geen tekstconflict maar wel een typefout na de samenvoeging: de test van #844 las dialog.files.contrast, en #861 haalde files uit de rij in het dossier. Omgezet naar fileOf(dialog, "contrast"), zoals de rest van de test na #861.

## Dubbele hulpfuncties

- `isMeaningfulWrite` in toolbox/src/lib/meaningful-write.ts (#850) en `writeSendsForm` in toolbox/src/instruments/forms.ts (#856): niet samengevoegd, de betekenis verschilt. De eerste zegt of een verzoek iets kan wijzigen (geen GET of HEAD, geen toegestane lezing, naar dezelfde site of een adres waar de run mag versturen). De tweede zegt of een schrijfverzoek de verzending van dit ene formulier is (een navigatie van het hoofdvenster, of xhr/fetch of het action-pad op dezelfde origin). Ze kunnen naast elkaar bestaan; `writeSendsForm` zou hooguit `isMeaningfulWrite` als eerste filter kunnen gebruiken.
- `holdSockets`/`holdsFrame` in toolbox/src/browser/hold.ts (#842) en `withWritesHeld`/`holdWritesUntilClosed` in toolbox/src/browser/session.ts (#855): bijna dezelfde houdgreep (een context houdt frames tegen terwijl een proef handelt). #842 houdt alleen sockets tegen (frames en nieuwe verbindingen), #855 ook elk verzoek dat geen GET of HEAD is. Beide staan nu na elkaar in `socket.onMessage`. Eén mechanisme met twee standen zou eenvoudiger zijn; dat hoort in een vervolgvoorstel, niet in deze integratie.
- `pageOfState`: #844 en #853 voegden elk een eigen versie toe in extractors.ts; die van #853 is gehouden (adressen genormaliseerd met `pageAddress`). De extractor `paste` van #842 zoekt de pagina van een toestand nog met een eigen vergelijking op `item.url`; die zou `pageOfState` kunnen gebruiken.
- `NARROW_STATE_WIDTH` (400) stond twee keer in extractors.ts; één declaratie gehouden.
- Tekst die vanzelf verandert: #850 deelt per pagina een `TextWatch`, #855 zet vóór elke activering een basislijn met `markShown` en 400 ms wachten. Beide staan nu in dialog.ts. Dat kost per knop 400 ms extra en meet deels hetzelfde.
- Plakproef en tekstvergroting in collect.ts (#842, #858) openen elk een eigen context en laden de pagina opnieuw; dat is bewust (de plakproef sluit haar context), maar het zijn twee extra laadbeurten per pagina.

## Na de eerste CI

De volledige controle (run 46858771631) en een lokale run vonden acht problemen. Twee waren echte fouten van de samenvoeging.

- De menuknop op een smal scherm telde niet meer als geopend (toolbox/src/browser/inpage.js, `textPlaces` en de nieuwe `revealedRegions`). Sinds de reviewcommit 145e898 van #850 telt alleen tekst bij de knop of in een statusgebied, en het menu van Lindewaard staat na de voet. Nu telt ook tekst in een deel dat de knop zichtbaar maakte: een element dat bij `markShown` met eigen tekst in de pagina stond maar niet te zien was, en nu wel. Een element dat leeg was en tekst kreeg (een late regel in de voet, de regel in de wrapper met een nav) telt niet, de pagina en main niet, een deel rond de knop niet, en een deel dat de plaats innam van een zichtbare broer ook niet: dat is een carrousel die vanzelf draait (de dia's op de startpagina van Lindewaard). De regel van #850 tegen wrappers om de hele pagina blijft zoals hij was.
- Het budget voor de regel-engines op wat een uitklapper toont (#855) telde per pagina in een `Map` die tussen twee runs in hetzelfde proces bleef staan (toolbox/src/commands/states.ts, `revealedEngines`). Alleen `left` ging terug naar 30. De test die stap voor stap en vier tegelijk vergelijkt, draait twee keer in één proces; de tweede run had de veelgestelde vragen al op vijf staan en liet de engines weg. `perPage` gaat nu bij elke run leeg. De knoppen gaan in de volgorde van de pagina's, een voor een, dus binnen een run is de verdeling vast. Andere grenzen van de zeventien voorstellen nagelopen: `seenSettings` en `textWatches` gaan al per run leeg en worden een voor een gebruikt, de houdgrepen hangen aan de context, de grenzen voor luisteren zijn tijd per run in een eigen stap, en de telling van gelijke onderdelen in de contrast-extractor rekent op vaste invoer.
- Een toestand smaller dan 640 pixels heeft sinds #853 geen meting op 200%, en #858 legde de tekstgroottes daarnaast. Zo'n toestand stond dus altijd onder `notComparedWithZoom` en werd een plek om zelf na te meten. Nu krijgt hij `zoomNotApplicableNl` ("niet van toepassing op smal scherm"), met de verwijzing naar de meting op 320 pixels van 1.4.10, en `notComparedWithZoom` onwaar (toolbox/src/lib/extractors.ts, `textOnlyLarger`). `placesToMeasure` in verdict.ts slaat zo'n rij ook expliciet over. procedures/1.4.4.md zegt het in stap 8; versie 14. Nieuwe test in toolbox/test/textscaling.test.ts.
- toolbox/test/dossier-size.test.ts: de testgegevens hebben nu `textScaling` en `textScalingScreenshot`, zodat de dekking `textOnlyLarger` van #858 niet als ontbrekend telt.
- toolbox/test/sitemodel.test.ts: de lijst met ontbrekende metingen eindigt nu op `textOnlyLarger`.
- toolbox/test/procedure-fields.test.ts: de test van #815 zocht `files.screenshotFullPage`. #861 (#852) haalde de bestanden uit de rij; stap 5 van 1.4.1 noemt nu `screenshot-full.png` in de map van de toestand en `screenshotFullPage` in `siteStates.filesInEachState`. Dat is de bedoelde tekst na #861, #843 en #847; de test volgt hem.
- toolbox/test/target-inline.test.ts en toolbox/test/trigger-probe.test.ts: de maat van tekst hangt af van de lettertypen van het systeem (18,2 bij 17 op Linux, 18 bij 17 op macOS; de link "Verder lezen" 17 of 18 hoog). De tests vragen nu kleiner dan 24 pixels in plaats van een vaste maat.

De twee houdgrepen (`hold.ts` van #842 en `withWritesHeld` van #855) zijn niet samengevoegd. Ze tellen anders (een object met frames en verbindingen tegen een functie `held`), #842 weigert ook nieuwe sockets en #855 ook verzoeken; samenvoegen raakt de plakproef en het sluiten van dialogen tegelijk. Dat blijft voor een vervolgvoorstel.

### Tweede CI (run 46873915751)

Alle tests uit de lijst hierboven slaagden. Eén nieuwe fout, niet uit de zeventien voorstellen: toolbox/test/harness/started.test.ts (#797, op main) gaf `kill ESRCH` bij het opruimen. Een zombie verdwijnt als haar ouder stopt, en dat kan tussen `isAlive` en `process.kill` vallen. Het opruimen slaat zo'n proces nu over. Dezelfde reparatie hoort ook op main.

### Na de review van de reparaties

Een onafhankelijke review vond twee fouten in `revealedRegions`.

- Een element dat verborgen met tekst in de pagina stond en dat een timer later toont, telde als zichtbaar gemaakt door de knop. Zo leek een knop die niets doet te werken. Tekst die alleen via `revealedRegions` bij de knop hoort (niet in het blok van de knop, niet in een statusgebied), telt nu alleen als een tweede keer bedienen haar verbergt en een derde keer haar weer toont (toolbox/src/instruments/activate.ts, `unconfirmed` en de controle op de wissel). Anders gaat ze naar `elsewhere`. Zo'n tekst heeft `via: "revealed"` op de rij (`AppearedText` in rundata.ts). `textPlaces` geeft `near` en `revealed` nu apart.
- `probeTrigger` nam de basislijn van wat zichtbaar is vóór de twee seconden van `watchIdle` en vóór het aanwijzen met de muis; wat in die tijd verscheen, gold als zichtbaar gemaakt. `activate` roept nu `markShown(true)` aan vlak voor elke eerste druk van Enter, spatie en klik.
- Kleiner: `revealedRegions` geeft niets zonder knop (de aanroep vanuit `watchIdle`), en een geslot element vergelijkt met wat zijn slot kreeg in plaats van met de kinderen van de slot.
- Tests in toolbox/test/activate-text.test.ts: een verborgen regel die een timer toont (`late2` in click-text.html) laat "Doet niets" zonder reactie, en blijft bij "Toon de route" buiten de tekst; een carrousel met een overgang zoals Bootstrap, waarin beide dia's 600 ms zichtbaar zijn (click-carousel-fade.html), geeft geen reactie; en op revealed.html de uitsluitingen een voor een (leeg element dat tekst kreeg, verwisselde dia, `role=main`, een deel rond de knop, verwisselde geslotte dia, geen knop). toolbox/test/trigger-probe.test.ts controleert dat de tekst van het menu `via: "revealed"` heeft. target-inline vraagt nu ten hoogste 19 bij 18.
- Procedures: 2.1.1 (versie 13), 4.1.3 (17) en 4.1.2 (20) noemen `via: "revealed"`.

### Na de review van PR #869

Kon de controle op de wissel niet af en bleef alleen tekst met `via: "revealed"` over, dan ging de proef door met de volgende manier van bedienen. Een menu dat de focus naar zich toe trekt, kreeg zo een spatie op zijn eerste knop, en na een verstuurd of tegengehouden verzoek werd nog eens gedrukt.

- De proef drukt niet verder als er iets is verstuurd of tegengehouden, of als de focus niet meer op de knop staat. De zichtbaar geworden tekst blijft dan staan met `revealedCheck: "niet opnieuw bediend"`, `closesAgain` leeg en zo nodig `stoppedBy`.
- Een onthulling zonder wissel telt ook als de focus in het zichtbaar geworden deel ging (`revealedCheck: "focus erin"`) of als de knop wegging of een andere tekst kreeg (`"knop veranderde"`, een knop "Lees verder"). Een timer doet geen van beide. Bij een wissel staat er `"wisselt"`.
- Naast tekst bij de knop telt zichtbaar geworden tekst alleen als ze bij de derde keer ook terugkwam.
- Een verwisseling, die een deel uitsluit als carrousel, telt alleen tussen delen van dezelfde soort: dezelfde tag en een klasse gemeen (of geen van beide een klasse). Een knop die verdwijnt naast het deel dat hij toont, is geen verwisseling meer. Een dia van Bootstrap, die alleen `active` wisselt, wel.
- Tests in toolbox/test/activate-text.test.ts op een nieuwe pagina reveal-kinds.html: het menu dat de focus neemt (geen druk op zijn eerste knop, "focus erin"), een knop die verstuurt (één druk, `stoppedBy`, "niet opnieuw bediend") en "Lees verder" ("knop veranderde"); op revealed.html de dia's van Bootstrap.
- 2.1.1, 4.1.2 en 4.1.3 noemen `revealedCheck`; 2.1.1 zegt dat een menu ver van de knop dat niet dichtgaat `activatedBy` `null` geeft en met N2 wordt vastgesteld.

### Na de tweede review van PR #869

- "focus erin" telt alleen als de focus direct na het bedienen (bij de eerste lezing, niet na het wachten op een stille pagina) in een zichtbaar geworden deel staat dat bij de knop hoort: wat `aria-controls` of `aria-owns` noemt, of een deel na de knop in dezelfde sectie (header, nav, section en dergelijke). Een deel dat vast of plakkend staat, zoals een banner over cookies of een nieuwsbrief, telt nooit. Anders blijft het "niet opnieuw bediend".
- "knop veranderde" vergelijkt het label van de knop met cijfers gemaskeerd, gelezen bij de eerste lezing. Een dia die de knop bevat, telt als verwisseling, tenzij de knop meteen na de druk weg was (gelezen direct na de toets, nog vóór de 450 ms om te bezinken) en de pagina tijdens het kijken niets vanzelf liet veranderen.
- Verwisseling: dezelfde tag, en een klasse gemeen, of één van beide zonder klasse, of klassen die alleen verschillen in wat sinds `markShown` veranderde (`li.active` tegen `li.verborgen` die van plaats wisselden).
- Bovenaan de lus: is er na een druk iets verstuurd of tegengehouden, dan volgt geen andere manier van bedienen; `stoppedBy` staat dan op de rij van de knop. Staat de focus voor de spatiebalk niet meer op de knop, dan zet de proef hem terug, en lukt dat niet, dan stopt ze.
- Nieuwe testpagina's reveal-timers.html (een vaste banner die de focus neemt, een knop met een teller, een deel dat vanzelf verschijnt) en carousel-buttons.html (een carrousel met een knop per dia die pas na de eerste toets gaat draaien), en op reveal-kinds.html een knop die alleen verstuurt en een die alleen de focus verplaatst. De test met de carrousel faalt met de oude regel en slaagt met de nieuwe.

### Na de derde review van PR #869

- Lukt het niet de focus terug op de knop te zetten (een div met een rol zonder tabindex), dan slaat de proef de spatiebalk over en probeert ze nog de klik. Eerder stopte ze daar met `activatedBy` leeg, en zo kon zo'n element ten onrechte goedgekeurd worden onder 2.1.1.
- "focus erin": eerst wat `aria-controls` of `aria-owns` noemt, daarna pas de controle op een vast of plakkend deel, en die controle stopt bij het eerste deel dat ook de knop bevat (een menu in een plakkende kop). Of het deel in dezelfde sectie staat, gaat nu met `isComposedAncestor(section, root)`, zodat een nav in de kop van de knop meetelt.
- Een dia die de knop bevat, is alleen een verwisseling als onder dezelfde ouder iets vanzelf zichtbaar werd tussen de twee aanroepen van `markShown` waarmee de proef de pagina even met rust laat, of als de knop niet meteen na de druk weg was. De voorwaarde over de hele pagina (de waarneming van tekst die vanzelf verandert) is weg, zodat "Lees verder" op een pagina met een lopende teller zijn reactie houdt.
- `focusInRevealed` gebruikt de knop die `activate` vasthoudt (`registry[0]`).
- Tests: een div met een rol zonder tabindex geeft `activatedBy` "click"; op reveal-sections.html een nav in de kop en een menu in een plakkende kop ("focus erin"); "Lees verder" zonder klassen op een pagina met een teller ("knop veranderde"). De tests voor de nav en voor "Lees verder" falen met de oude regels.

## Tweede integratie

Branch `integratie/bewijs-2`, gemaakt van `integratie/bewijs-2026-12-02` (28bddb92, PR #865). Daarop vijf beoordeelde voorstellen, elk met `git merge --no-ff`, in deze volgorde: #869 (fix/knop-onthuld-tekst, f60d63e9), #874 (fix/860-geweigerd-verstuurd, ffbe1a22), #872 (fix/862-waarschuwing-322, f1e2446b), #873 (fix/868-vergelijker-voorbeelden, 4758af4c), #875 (fix/871-kandidaat-bevestigen, 7a691ac4).

### Conflicten en oplossingen

Geen van de vijf samenvoegingen gaf een tekstconflict. Wat git zelf samenvoegde, is nagelopen:

- toolbox/src/instruments/activate.ts (#869 en #874): #869 bouwde `stoppedBy` op de rij en de regel dat de proef na een verstuurd of tegengehouden verzoek niet verder drukt. #874 veranderde alleen de tekst die `first()` geeft bij een tegengehouden verzending, van "SEND (een tegengehouden bericht over een socket)" in "(een tegengehouden verzending)". Die tekst komt nu in `stoppedBy` terecht. De tests in toolbox/test/activate-text.test.ts verwachten al de nieuwe tekst, en de oude komt nergens meer voor in procedures, sjablonen of code.
- toolbox/src/instruments/dialog.ts (#869 en #874): #869 zet `dialog.stoppedBy`, #874 vult het commentaar bij `socketMessagesBlocked` aan. Verschillende plekken, beide gehouden.
- toolbox/test/activate-text.test.ts (#869 en #874): de nieuwe tests van #869 en de aangepaste verwachting van #874 staan naast elkaar.
- toolbox/src/lib/rundata.ts (#869 en #872): #869 voegt `via`, `revealedCheck` en `stoppedBy` toe aan `AppearedText`, `Appeared` en `DialogState`, #872 `warningNl` aan de rij van `settings`. Verschillende plekken, beide gehouden.

### Versies en fragmenten

- `version:` van de procedures: geen procedure is door twee voorstellen geraakt. #869 zet 2.1.1 op 13, 4.1.2 op 20 en 4.1.3 op 17; #872 zet 3.2.2 op 10; #875 zet 1.4.1 op 14 en 2.5.2 op 11. Die nummers blijven zoals in de voorstellen.
- `SWEEP_STAMP_VERSION` blijft 21: geen van de vijf voorstellen raakt toolbox/src/lib/sweepstamp.ts.
- Changelog-fragmenten: 860.uitkomst.md (#874), 862.uitkomst.md (#872), 868.verder.md (#873), 867.uitkomst.md en 871.uitkomst.md (#875) staan er alle vijf. #869 heeft geen eigen fragment; het is een reparatie binnen deze integratie.
- De gedeelde bestanden extractors.ts, verdict.ts, forms.ts, session.ts, states.ts en inpage.js zijn elk door ten hoogste één van de vijf voorstellen geraakt (verdict.ts door #875; forms.ts, session.ts en states.ts door #874; inpage.js door #869). Alleen activate.ts is door twee geraakt, zie hierboven.

### Lokale controle

- `npx tsc --noEmit` in toolbox: exit 0.
- Testbestanden die de vijf voorstellen raken, een voor een met `node --test --test-concurrency=1`: compare-findings 14 van 14, colouronly 23 van 23, finding-grounds 9 van 9, settings-warning 6 van 6, forms-in-states 12 van 12, trigger-probe 16 van 16, target-inline 3 van 3. activate-text gaf 19 van 20: in "a switcher is no expander, a short message is transient, and a slow load counts its end state" kwam de melding "Gekopieerd." (click-text.html, 700 ms zichtbaar) pas bij de spatiebalk in beeld, niet bij Enter. Op deze machine liep tegelijk een meting. Twee keer opnieuw alleen die test: beide keren geslaagd. Het is een gevoelige timing, geen fout van de samenvoeging.
