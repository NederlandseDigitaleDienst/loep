# Documentatie

Soort: wegwijzer die bij de code hoort.

De afspraak dat een wijziging in gedrag in dezelfde commit de beschrijving bijwerkt, staat in [../CONTRIBUTING.md](../CONTRIBUTING.md). De test `toolbox/test/docs.test.ts` bewaakt het deel dat een script kan zien: elk commando en elke taak die een beschrijving noemt bestaat, elk commando van de toolbox staat in de README of de methode, en elke link naar een bestand komt ergens uit.

| Document | Soort | Wat het is |
|---|---|---|
| [gebruik.md](gebruik.md) | beschrijving | Een onderzoek en een verklaring laten maken door een AI-assistent: wat je vraagt, welke vragen terugkomen, wat er gebeurt en wat daarna van jou is. Ook de snelle meting voor in een pipeline |
| [methode.md](methode.md) | beschrijving | Hoe een onderzoek tot stand komt, ook achter een inlog, wat een uitkomst betekent en wat de methode niet kan |
| [architectuur.md](architectuur.md) | beschrijving | Hoe de toolbox is opgezet: de keten, de rollen, de lagen in de code, de gegevens van een run, en recepten om uit te breiden |
| [plugin.md](plugin.md) | beschrijving | Hoe de repository als plugin met vijf skills is opgezet |
| [meetblad.md](meetblad.md) | naslag | Elk veld van het meetblad dat een onderzoek afgeeft aan de gedeelde verzameling, wat er nooit op staat en hoe dat is geborgd |
| [voiceover.md](voiceover.md) | beschrijving | Het optionele onderdeel dat een echte schermlezer laat voorlezen: VoiceOver in een virtuele Mac, wat het kost en wat het niet kan |
| [harnas.md](harnas.md) | beschrijving | het harnas dat loep een backlog van sites laat afwerken, met een vraag aan een mens waar alleen een mens kan beslissen, en de meting van de testwebsites voor een release |
| [verantwoording.md](verantwoording.md) | concept met open vragen, van 25 december 2026 | Welke gegevens een onderzoek verwerkt en waarheen ze gaan, een ingevuld begin van een DPIA, de plaats onder de AI-verordening en de vragen die een FG en een jurist moeten beantwoorden |
| [niet-ingebouwd.md](niet-ingebouwd.md) | lijst van keuzes van 10 oktober 2026 | Gereedschap dat is bekeken en bewust niet is opgenomen, met de reden |

Een beschrijving hoort te kloppen met de code van dezelfde commit. Een lijst van keuzes verandert alleen als een keuze verandert.

Buiten deze map:

| Document | Wat het is |
|---|---|
| [../README.md](../README.md) | Wat de toolbox doet, hoe je hem gebruikt en wat hij niet doet |
| [../site/index.html](../site/index.html) | De pagina op [toon.rijks.app/nldd/loep](https://toon.rijks.app/nldd/loep/): wat loep is en hoe het werkt, in het kort. Gemaakt met het NLDD Designsysteem; de workflow `site.yml` publiceert de map na een merge |
| [../CONTRIBUTING.md](../CONTRIBUTING.md) | Afspraken voor wie aan de toolbox werkt, en wat nooit mag |
| [../PLAN.md](../PLAN.md) | Wat er loopt, wat hierna komt en welke besluiten openstaan |
| [../procedures/README.md](../procedures/README.md) | Hoe een procedure per succescriterium is opgebouwd |
| [../validatie/README.md](../validatie/README.md) | De metingen: [iteraties.md](../validatie/iteraties.md) is het logboek met de cijfers, [lessen.md](../validatie/lessen.md) zegt per les of iets is gemeten of alleen getest. De terugkoppeling van het team van de eerste echte site staat in `validatie/nerds.digitaledienst.overheid.nl/` |
| `toolbox/src/harness/onderzoek.workflow.js` | De werkstroom die rondgangen, beoordelaars, verifieerders en de afmaakronde start; `loep audit waves` draait haar op de agent en het model van de run |
| [../toolbox/fixtures/README.md](../toolbox/fixtures/README.md) | De testsite met ingebouwde gebreken, met een deel achter een inlog |
| [../toolbox/fixtures/lastig/README.md](../toolbox/fixtures/lastig/README.md) | De testsite met pagina's die fout lijken en goed zijn |
| [../toolbox/fixtures/praktijk/README.md](../toolbox/fixtures/praktijk/README.md) | De testsites die lijken op een grote overheidssite, en het deel dat alleen voor meten is |
| [../toolbox/fixtures/onverwacht/README.md](../toolbox/fixtures/onverwacht/README.md) | Testsites die iets onverwachts doen, om te meten hoe de regie daarmee omgaat |
| [../toolbox/THIRD-PARTY.md](../toolbox/THIRD-PARTY.md) | Software van derden in de toolbox, met versie en licentie |
| [../voorbeelden/LEESMIJ.md](../voorbeelden/LEESMIJ.md) | Het conceptrapport van de derde meting op de eigen site (11 oktober 2026), niet afgetekend en niet nagelopen door het team |
