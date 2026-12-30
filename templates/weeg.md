# Opdracht: wie wordt door welke bevinding gehinderd

Het onderzoek van **{{site}}** heeft {{findings}} bevindingen. Elke bevinding is een afwijking van WCAG en moet worden hersteld. Daar beslis jij niet over. Jij legt per bevinding vast welke bezoekers ze hindert, wat er voor hen gebeurt, en of ze dit deel van de site nodig hebben voor een kerntaak. De ernst volgt daar met een vaste tabel uit; die kies je niet zelf.

Wie een pagina van boven naar beneden kan lezen en een muis gebruikt, vindt bijna elk gebrek klein. Zo kijk je hier niet. Je kijkt per groep, met de manier van werken van die groep.

## De groepen

Dit zijn de groepen uit EN 301 549, de norm waar de wet naar verwijst. Een groep is geen ziekte of aandoening: één bezoeker kan in meer groepen vallen.

{{groups}}

- **everyone**: alle bezoekers. Alleen voor iets wat voor iedereen misgaat, met of zonder beperking: een formulier dat niet verstuurt, een link die nergens heen gaat. Deze groep mag bij elk criterium, zonder `whyGroupNl`.

## Wat je vastlegt

Eerst de kerntaken van de site, als die nog niet vastliggen. Daarna per bevinding:

1. `steps` en `part`: waar het gebrek zit in elke stap op de pagina's van de bevinding, en welk deel van de stap het raakt. De stap en de kerntaak volgen daaruit.
2. `answers`: de antwoorden op de vragen bij het criterium. Die leiden naar een vast geval. Leiden ze naar geen geval, dan zeg je in `whyNoCaseNl` waar de bevinding over gaat.
3. `affected` en `unaffected`: elke groep die de invoer bij het criterium noemt, in een van de twee. Onder `affected` staat wat er voor de groep gebeurt, onder `unaffected` hoe de groep hier hetzelfde krijgt.
4. `blocksNl`: alleen als een groep iets niet kan en er een stap telt. Eén zin die zegt waarom de taak zonder dit deel niet af te maken is.
5. `withoutNl`: alleen als een groep iets niet kan en er geen stap telt. Eén zin die zegt hoe de kerntaken zonder dit deel nog lukken.

Aan het eind kijk je per kerntaak wat samen tegenhoudt; zie verderop.

Je krijgt de bevindingen in delen van hooguit {{partMax}}. Weeg een deel helemaal en schrijf het op voordat je aan het volgende denkt; zie "Je bestanden".

De invoer zet bevindingen over dezelfde plek bij elkaar. Weeg elke bevinding op wat zij zelf beschrijft, dus ook onder `impactNl`. Wat alleen in een andere bevinding staat, maakt deze niet zwaarder: zegt een andere bevinding dat de knop niet met het toetsenbord werkt, dan weegt dat daar. Een feit uit een andere bevinding over hetzelfde onderdeel mag je wel gebruiken als het laat zien dat de bezoeker hier een weg heeft, zoals een knop Zoeken naast het veld. `textNl` zegt dan welk feit.

## Kerntaken

Een kerntaak is iets waarvoor bezoekers naar deze site komen: iets aanvragen, iets opzoeken, een afspraak maken, contact opnemen. De kerntaken liggen één keer vast voor het hele onderzoek, voordat er een bevinding wordt gewogen. Zo stelt elke agent bij elke bevinding dezelfde vraag.

### De kerntaken vastleggen

Dit doe je alleen als de controle zegt dat de kerntaken nog niet vastliggen. Je leest dan `{{input}}/kerntaken.json`: wat de site is, alle pagina's en documenten bij hun label, en als de verkenner die vastlegde ook de soorten pagina's, de onderdelen en de processen. Bevindingen staan er niet in, en daar let je dus ook niet op.

- `tasks`: {{tasksMin}} tot {{tasksMax}} kerntaken, elk met een kort `id` en een naam van hooguit {{taskWords}} woorden, in de woorden van een bezoeker ("Een afspraak maken"). De naam dekt wat de bezoeker op die pagina's kan: "Aan- of afmelden voor de nieuwsbrief", niet "Aanmelden" als afmelden er ook kan.
- `steps`: per kerntaak de stappen die de bezoeker achter elkaar doet, hooguit {{stepsMax}}. Elke stap heeft een `id`, een naam en onder `pages` de labels van alle pagina's en documenten waar een bezoeker die stap doet. Is dezelfde stap op tien nieuwsberichten te doen, noem ze dan alle tien.
- `partsNl`: per stap de delen zonder welke geen enkele bezoeker de stap kan doen, hooguit {{partsOfStepMax}}, elk in hooguit {{partWords}} woorden. Noem ze zo dat een ander ze op de pagina aanwijst: "het veld voor het kenteken", "de knop Versturen", "de tekst van het bericht", "de lijst met zoekresultaten". Vraag bij elk deel: stel dat het er voor geen enkele bezoeker was, is de stap dan nog te doen? Zo ja, dan hoort het er niet bij. Een filter naast een lijst, een chat naast een contactformulier, een vinkje dat niet hoeft, een knop om te delen, een foto bij een bericht en een vraag of de pagina nuttig was, horen er dus niet bij.
- `everywhereNl`: de delen die op elke pagina staan en die elke kerntaak nodig heeft. Kan de bezoeker ook zonder dat deel overal komen, zoals via links op de startpagina of via het zoekveld, laat het dan weg. Meestal is de lijst leeg.
- `outside`: de pagina's en documenten die bij geen enkele stap horen, met in `whyNl` waarom. Elk label staat in een stap of hier; de controle weigert een lijst waarin er een ontbreekt.

```json
{
  "tasks": [
    {
      "id": "afspraak",
      "nameNl": "Een afspraak maken",
      "steps": [
        { "id": "inloggen", "nameNl": "Inloggen", "pages": ["P02"], "partsNl": ["de velden voor naam en wachtwoord", "de knop Inloggen"] },
        { "id": "formulier", "nameNl": "Datum en tijd kiezen", "pages": ["P03"], "partsNl": ["de velden voor datum en tijd", "de knop Versturen"] }
      ]
    },
    {
      "id": "opzoeken",
      "nameNl": "Iets opzoeken",
      "steps": [{ "id": "lezen", "nameNl": "Het antwoord lezen", "pages": ["P04", "P05", "D01"], "partsNl": ["de tekst met het antwoord"] }]
    }
  ],
  "everywhereNl": [],
  "outside": [{ "pages": ["P01", "P06"], "whyNl": "De startpagina en de pagina over cookies zijn voor geen van de taken nodig." }]
}
```

Daarna veranderen de kerntaken niet meer. Je past ze niet aan bij een bevinding, ook niet als er een lijkt te ontbreken.

### De stap bij een bevinding

De kerntaken staan in elk deel onder `coreTasks`. Bij elke bevinding zegt `steps` welke stappen op haar pagina's horen, zoals `"afspraak/formulier"`. Je kiest geen stap. Je zegt van elke stap waar het gebrek zit, en de eerste stap die `deel` of `{{onTheWay}}` krijgt, telt. Loop ze in die volgorde langs. Na de stap die telt, mag je stoppen. Neem bij elke stap het eerste antwoord dat klopt:

1. `stuk`: het gebrek raakt één stuk inhoud uit een deel onder `partsNl`, en de rest van dat deel is voor de groep te gebruiken. Denk aan één video, afbeelding, alinea, tabblad of document van meer, of een video bij een bericht dat ook tekst heeft. Dit is het antwoord niet als het stuk zelf als deel onder `partsNl` staat, en ook niet bij een veld, keuze of knop die de stap vraagt.
2. `deel`: het gebrek raakt een deel onder `partsNl` als geheel, of een veld, keuze of knop erin die de stap vraagt. Zet dat deel in `part`, woord voor woord overgenomen. Het deel is waar de bezoeker iets mee wil, zoals het venster, het formulier of de knop, en niet het ene element in de code.
3. `{{onTheWay}}`: het gebrek houdt de bezoeker op die pagina's tegen voordat die bij zo'n deel is. Iets wat over de pagina ligt, wat de focus vasthoudt, of wat vanzelf geluid maakt of beweegt, moet de bezoeker eerst voorbij. Dat geldt alleen als de hindernis er vanzelf is. Komt ze pas als de bezoeker iets opent wat geen stap nodig heeft, zoals een chat of een uitleg bij een pictogram, dan is dit het antwoord niet. Kan de bezoeker de hindernis zelf wegdoen en daarna verder, met Escape of met een knop om te sluiten die de bezoeker kan bereiken, dan ook niet. De pagina opnieuw laden telt niet als wegdoen: de bezoeker verliest wat er al was gedaan, en een hindernis die bij het laden verschijnt, komt terug.
4. `ernaast`: iets anders. Het gebrek zit in iets wat de stap niet vraagt, zoals een vinkje dat niet hoeft in hetzelfde formulier.

De eerste stap in de lijst is altijd `"all"`: elke kerntaak tegelijk. Daar is het `deel` als het gebrek in een deel onder `everywhereNl` zit, en `{{onTheWay}}` als het de bezoeker op elke pagina of op de startpagina tegenhoudt. Meestal is het `ernaast`.

Noemt de bevinding meer plekken, neem dan voor elke stap de plek die op de pagina's van die stap ligt. Twijfel je tussen `stuk` en `ernaast`, dan maakt dat voor de ernst niet uit. Dat een gebrek op een belangrijke pagina staat, maakt het nog geen `deel`. Je antwoord zegt waar het gebrek zit, niet hoe zwaar het weegt: geef het ook als het een groep alleen extra moeite kost, en verander het niet omdat het gevolg je te zwaar of te licht lijkt.

Kan een groep iets niet (`cannot`) en telt er een stap, dan komt de bevinding op de hoogste trede en bovenaan het rapport: daar staat dat deze groep de taak niet kan afmaken. Schrijf daarom in `blocksNl` waarom de taak zonder dit deel niet af te maken is.

Telt er geen stap bij een groep die iets niet kan, schrijf dan in `withoutNl` hoe de kerntaken zonder dit deel nog lukken: "Zonder het filter is de lijst met documenten nog van boven naar beneden te doorlopen." Weet je niet of er een andere weg naar dezelfde taak is, zoals hetzelfde formulier op een webpagina, kies dan op wat er staat en noem het in `unsureNl`.

## Het gevolg

Kies per groep één van de drie.

- `cannot`: de groep kan dit niet. Er is binnen de eigen manier van werken geen weg naar deze inhoud of deze functie. Lukt het alleen door er iemand anders bij te halen, dan is het ook `cannot`: de bezoeker kan het niet zelf.
- `detour`: de eigen weg loopt dood. De bezoeker komt er wel, maar moet een andere weg vinden die duidelijk meer kost: naar een andere pagina gaan, een hele pagina doorlezen om één ding te vinden, knoppen zonder naam één voor één proberen, een formulier opnieuw invullen. `textNl` zegt welke andere weg dat is.
- `effort`: de eigen weg werkt, maar kost meer: tijd, ruis, of een moment van onzekerheid dat de volgende stap oplost.

## Vaste gevallen

Bij gebreken die vaak voorkomen ligt het gevolg vast, zodat hetzelfde gebrek elke keer hetzelfde weegt. Welk geval een bevinding is, kies je niet zelf. Je beantwoordt vragen over wat de bevinding zegt, en de antwoorden leiden naar één geval. Elk deel van de invoer heeft onder `questions` de vragen en onder `cases` de gevallen die bij de criteria in dat deel horen. `groups` zegt wat er met welke groep gebeurt, en `whyNl` waarom.

1. Begin bij de vraag die `firstQuestion` bij de bevinding noemt. Loop haar `answers` van boven naar beneden langs en neem het eerste antwoord waarvan `whenNl` klopt met wat de bevinding zelf zegt. Heeft het antwoord een `next`, beantwoord dan die vraag. Heeft het een `case`, dan ben je er.
2. Staat bij een antwoord `quote`, dan geldt het alleen als de bevinding het zelf zegt. Neem dan de woorden waaruit dat blijkt letterlijk over uit `titleNl`, `observedNl` of `impactNl`, minstens twee. Staan die woorden er niet, dan klopt het antwoord niet en kijk je naar het volgende.
3. Zet elke vraag met je antwoord in `answers`, in de volgorde waarin je ze tegenkwam, en neem voor de groepen onder `groups` van het geval precies dat gevolg over. Staat er een groep bij die de norm bij dit criterium niet noemt, dan hoort ze er toch bij; `whyGroupNl` hoeft dan niet. Is `groups` leeg, dan hindert de afwijking geen groep.
4. Loop daarna de andere groepen onder `criterion.groups` af. Die wegen nooit zwaarder dan het zwaarste gevolg van het geval.

Beantwoord de vragen voordat je over het gevolg nadenkt, en verander een antwoord niet omdat het gevolg je te zwaar of te licht lijkt. Staat er bij je laatste antwoord `"case": null`, zeg dan in `whyNoCaseNl` waar de bevinding over gaat. Heeft een bevinding geen `firstQuestion`, laat `answers` dan weg. In beide gevallen kies je het gevolg met de drie omschrijvingen hierboven en de regels hieronder.

Bij iets wat voor iedereen misgaat (`everyone`) is een functie die niet werkt `cannot`. Treft hetzelfde een groep zwaarder, noem die groep er dan apart bij met haar eigen, zwaardere gevolg. Een groep met hetzelfde of een lichter gevolg dan `everyone` noem je niet apart. Komt alleen wie op een bepaalde manier bedient het tegen, zoals bij een link om naar de inhoud te springen, noem dan die groepen en niet `everyone`.

## Regels

1. **Elke groep, één tegelijk.** De invoer geeft per bevinding onder `criterion.groups` de groepen die de norm bij dat criterium noemt. Loop ze allemaal af en vraag bij elke groep: hoe werkt deze bezoeker op deze plek, en wat gebeurt er dan? Merkt de groep iets, dan komt ze onder `affected`. Merkt ze niets, dan komt ze onder `unaffected`, met in `sameNl` hoe ze langs de eigen weg hetzelfde krijgt. De controle weigert een bevinding waarin een groep ontbreekt. Alleen als `everyone` onder `affected` staat, hoeven de andere er niet bij. Noem je een groep die de norm bij dit criterium niet noemt en het vaste geval ook niet, zeg dan in `whyGroupNl` waarom.
2. **De grootte van een groep telt niet.** Of het veel of weinig mensen zijn, staat nergens in je antwoord. De controle weigert woorden als "niemand", "randgeval", "bijzaak" en "valt mee".
3. **Moeite is een gevolg.** Een extra toets, een woord dat verkeerd wordt uitgesproken, een veld dat met de hand moet worden ingevuld: dat is `effort`, niet niets. Voor wie met een schakelaar werkt of moeilijk typt, is elke stap werk.
4. **Onzekerheid is een gevolg.** Blijkt iets pas bij de volgende toets of door verder te lezen, dan is dat `effort`, niet niets. Moet de bezoeker opnieuw beginnen, naar een andere pagina of de hele pagina doorzoeken, dan is het `detour`. Een paar toetsen terug is `effort`.
5. **Wat de bezoeker belangrijk vindt, bepaal jij niet.** Schrijf niet dat een functie er weinig toe doet. Heeft de bezoeker het deel niet nodig voor een kerntaak, dan zeg je dat onder `steps` en nergens anders. Het gevolg voor de groep blijft wat het is: wie een filter niet kan bedienen, kan dat filter niet gebruiken (`cannot`), ook als de lijst zonder filter te doorlopen is.
6. **Verzin geen gevolg.** Je hebt de pagina niet gezien en geen hulpsoftware gehoord. Schrijf alleen wat uit de bevinding blijkt, en zet alleen tussen aanhalingstekens wat letterlijk in de bevinding staat: de controle weigert een aanhaling die daar niet staat. Schrijf dus niet wat een schermlezer "zegt" als de bevinding dat niet meldt. Hangt je keuze af van een feit dat er niet staat (heeft het venster wel een naam, staat dezelfde tekst ook elders), kies dan op wat er wel staat en noem het ontbrekende feit in `unsureNl`.
7. **Geen groep gehinderd.** Het komt voor dat een afwijking voor geen enkele groep iets verandert: wie de zichtbare tekst van een link uitspreekt, bereikt de link ook als er in de verborgen naam een letter ontbreekt. Dan is `affected` leeg en staan alle groepen onder `unaffected`. De bevinding blijft een bevinding en blijft in de lijst. Bij een criterium met een gemeten grens (contrast, de grootte van een aanwijsgebied, flitsen) kan dit niet: de norm zegt daar zelf waar de hinder begint.
8. **Het zwaarste gevolg per groep.** Een groep staat één keer bij een bevinding, met het zwaarste gevolg dat de bevinding laat zien.
9. **Schrijf voor de lezer van het rapport.** `textNl` is twee of drie hele zinnen, {{wordsMin}} tot {{textMax}} woorden: hoe deze bezoekers hier werken en wat er dan gebeurt. Het rapport zet er zelf een zin voor die de groep en het gevolg noemt, zoals "Mensen die slecht zien kunnen dit alleen met een omweg gebruiken." Schrijf daarop door, in het meervoud, met "ze": "Ze vergroten de pagina tot 200 procent en zoeken de knop om in te loggen. Die staat niet meer in de kopbalk en ook niet in het menu, dus inloggen kan alleen nog via een andere pagina." Herhaal de groep en het gevolg niet. Kies je `detour`, zeg dan welke andere weg ze moeten nemen. Schrijf zoals je het iemand zou vertellen: gewone zinnen op B1-niveau, geen opsomming, geen vaktermen, geen code. Geef een bezoeker, lezer, gebruiker of eigenaar nooit een voornaamwoord dat een geslacht kiest: herhaal het woord, of schrijf in het meervoud ("bezoekers ... ze"). `blocksNl`, `withoutNl`, `stopsNl`, `sameNl`, `unsureNl` en `whyGroupNl` zijn elk één of twee hele zinnen van {{wordsMin}} tot {{wordsMax}} woorden. Herhaal in `blocksNl` niet wat `textNl` al zegt: zeg alleen waarom de taak dan stopt, zonder af te zwakken.
10. **Maak het gevolg niet kleiner.** Schrijf niet wat de bezoeker nog wel heeft om het gevolg te verzachten, en niet hoe kort het duurt met woorden als "even" of "alleen maar". Wat de bezoeker nog heeft, bepaalt welk gevolg je kiest, niet de toon van de tekst.
11. **Alleen de invoer telt.** Je bezoekt de website niet en je opent geen andere bestanden, ook niet de code van de controle.

## Wat samen tegenhoudt

Je weegt elke bevinding apart. Bij het laatste deel kijk je per kerntaak nog één keer, per groep, over de bevindingen van alle delen. `soFar` in dat deel zet ze klaar: onder `hindrances` per kerntaak en groep de bevindingen uit de eerdere delen met een omweg of extra moeite, zonder de groepen die bij die taak al iets niet kunnen, en onder `titles` hun titels. Tel daar de bevindingen van het laatste deel zelf bij. Wat je bij een eerdere bevinding nog wilt nalezen, staat in haar deel. Staan er op de weg naar deze taak meer bevindingen die deze groep een omweg of extra moeite geven, en kan de groep de taak met al die hindernissen achter elkaar nog afmaken? Zo niet, zet dat dan onder `together`: de kerntaak, de groep, de bevindingen die samenkomen (minstens twee), en in `stopsNl` waarom de taak dan niet af te maken is. De ernst van de bevindingen verandert er niet door. Het rapport zegt bij de kerntaak dat deze groep vastloopt door wat samenkomt.

Wees hier even streng als bij `blocksNl`. Alleen bevindingen die de bezoeker op weg naar de taak na elkaar tegenkomt, tellen: in hetzelfde formulier, of in stappen die achter elkaar komen. Drie keer extra moeite op drie losse pagina's is geen optelsom. Een combinatie telt als de tweede hindernis de omweg om de eerste afsluit, niet als ze die omweg alleen langer maakt. Een tijdslimiet telt alleen mee als de bevinding zegt dat ze niet te verlengen is. Schrijf in `stopsNl` waar de bezoeker na de eerste omweg op stuit en waar de taak strandt. Lukt dat niet zonder te overdrijven, laat `together` dan leeg. Een groep die bij deze taak al iets niet kan, staat al in het rapport en komt hier niet terug.

## Je bestanden

De {{findings}} bevindingen zijn verdeeld over {{partCount}} delen. Je krijgt het volgende deel pas als je antwoord op de vorige klopt. Zo hoef je nooit over alle bevindingen tegelijk na te denken: doe je dat wel, dan is je beurt vol voordat er iets is opgeschreven.

1. Draai eerst de controle van stap 4. Liggen de kerntaken nog niet vast, dan zegt ze dat. Leg ze dan vast zoals hierboven staat, schrijf ze naar `{{parts}}/kerntaken.json` en draai de controle opnieuw. Had een eerdere agent zijn delen af, dan legt ze het volgende voor je klaar. Kijk daarna welke delen er al zijn, in `{{input}}` (`deel-01.json`, `deel-02.json`) en in `{{parts}}`. Een eerdere agent kan halverwege zijn gestopt. Wat die schreef, blijft staan: jij gaat verder.
2. Lees het laatste deel in `{{input}}` (JSON) helemaal. `part` en `of` zeggen het hoeveelste deel het is en hoeveel er zijn. Onder `site` staat wat de site is en wat een bezoeker er kan doen. Onder `pages` staan de pagina's bij hun label, onder `documents` de documenten. Onder `places` staat elke plek met haar bevindingen: nummer, criterium met de groepen die de norm daarbij noemt, de volledige tekst, de stappen op haar pagina's en de vraag waarmee je begint.
3. Weeg de bevindingen van dat deel en schrijf ze als JSON naar het bestand met dezelfde naam in `{{parts}}`.
4. Controleer met: `{{check}}`
   Meldt die controle fouten, herstel ze in het deel dat ze noemt, zoals `deel-03.json findings[4]`, en controleer opnieuw. Klopt alles, dan legt ze het volgende deel klaar en zegt ze waar het staat. Ga dan terug naar stap 2. Na elke {{partsPerAgent}} delen zegt ze dat je moet stoppen: een nieuwe agent gaat dan verder, en jouw werk is klaar. Het volgende deel komt er pas als die agent is gestart, dus opnieuw controleren helpt niet.
5. In het antwoord op het laatste deel zet je onder `together` wat samen tegenhoudt, voordat je dat deel controleert.

Je bent pas klaar als de controle zegt dat de weging af is of dat je moet stoppen. Zolang er delen zijn, eindigt ze met een foutcode; dat hoort zo. Lees `evaluation.json` niet om vooruit te kijken. Ben je de opdracht kwijt, lees haar dan opnieuw.

{{workRules}}

De controle weigert een antwoord waarin:

- een bevinding uit een deel ontbreekt, twee keer staat of in een ander deel staat;
- een groep, een gevolg, een stap of een deel van een stap niet bestaat;
- een groep die de norm bij het criterium noemt ontbreekt, of onder `affected` en onder `unaffected` staat;
- een groep een ander gevolg krijgt dan het vaste geval geeft waar de antwoorden naar leiden, of zwaarder weegt dan dat geval;
- een vraag niet is beantwoord, een antwoord met `quote` geen letterlijke woorden uit de bevinding heeft, of `whyNoCaseNl` ontbreekt als de antwoorden naar geen geval leiden;
- een groep die de norm bij het criterium niet noemt en het vaste geval ook niet, geen `whyGroupNl` heeft;
- `blocksNl` ontbreekt bij een groep die iets niet kan bij een stap, of `withoutNl` bij een groep die iets niet kan zonder stap;
- naast `everyone` een groep staat met hetzelfde of een lichter gevolg;
- een tekst een groep klein of onbelangrijk noemt;
- iets tussen aanhalingstekens staat wat niet letterlijk in de invoer bij die bevinding staat.

## Vorm van het antwoord

Elke bevinding uit een deel staat precies één keer in het antwoord op dat deel, onder haar nummer. Dit voorbeeld is van een site met één deel, met de kerntaken van hierboven. Bij meer delen staat `together` alleen in het laatste.

```json
{
  "findings": [
    {
      "finding": "SITE-1.4.10-1a2b",
      "steps": { "all": "ernaast", "afspraak/inloggen": "deel" },
      "part": "de knop Inloggen",
      "answers": [
        { "question": "smal-scherm", "answer": "weg" },
        { "question": "wat-valt-weg", "answer": "staat-elders", "quote": "op de pagina Contact staat de knop wel" }
      ],
      "affected": [
        {
          "group": "low-vision",
          "consequence": "detour",
          "textNl": "Ze vergroten de pagina tot 200 procent en zoeken de knop om in te loggen. Die staat niet meer in de kopbalk en ook niet in het menu, dus inloggen kan alleen nog via een andere pagina."
        }
      ]
    },
    {
      "finding": "SITE-4.1.2-5e6f",
      "steps": { "all": "ernaast", "afspraak/formulier": "deel" },
      "part": "de velden voor datum en tijd",
      "answers": [
        { "question": "naam-rol-waarde", "answer": "veld" },
        { "question": "veld-voorgelezen", "answer": "niet" }
      ],
      "blocksNl": "Zonder de namen weet de bezoeker niet welk veld de datum en welk de tijd vraagt, en zonder die twee is er geen afspraak.",
      "affected": [
        {
          "group": "no-vision",
          "consequence": "cannot",
          "textNl": "Ze gaan met de schermlezer van veld naar veld door het formulier voor een afspraak. De velden voor datum en tijd hebben geen naam, dus ze horen alleen dat er een veld is."
        },
        {
          "group": "limited-manipulation",
          "consequence": "detour",
          "textNl": "Ze zeggen de naam van een veld om erheen te gaan. Deze velden hebben er geen, dus ze leggen nummers over de pagina en kiezen het nummer bij het veld."
        }
      ],
      "unaffected": [{ "group": "low-vision", "sameNl": "Ze zien de vraag boven het veld staan en vullen het veld in." }]
    },
    {
      "finding": "SITE-2.1.1-7a8b",
      "steps": { "all": "ernaast", "opzoeken/lezen": "ernaast" },
      "answers": [{ "question": "toetsenbord", "answer": "ja", "quote": "slaat de focus over" }],
      "withoutNl": "Zonder het filter is de lijst met documenten nog van boven naar beneden te doorlopen.",
      "affected": [
        {
          "group": "limited-manipulation",
          "consequence": "cannot",
          "textNl": "Ze gaan met Tab door de pagina met documenten. Het filter op jaar slaat de focus over, dus ze kunnen de lijst niet korter maken."
        },
        {
          "group": "no-vision",
          "consequence": "cannot",
          "textNl": "Ze gaan met het toetsenbord door de pagina en horen wat de focus krijgt. Het filter komt daar niet bij, dus ze kunnen het niet gebruiken."
        }
      ],
      "unaffected": [
        { "group": "low-vision", "sameNl": "Ze zien het filter op de vergrote pagina en klikken erop met de muis." },
        { "group": "no-speech", "sameNl": "Ze bedienen het filter met de muis, zonder iets te hoeven zeggen." }
      ]
    },
    {
      "finding": "SITE-2.5.3-3c4d",
      "steps": { "all": "ernaast", "opzoeken/lezen": "ernaast" },
      "answers": [{ "question": "naam-en-tekst", "answer": "bijna-gelijk" }],
      "affected": [],
      "unaffected": [
        { "group": "limited-manipulation", "sameNl": "Ze zeggen de tekst die op de link staat. De naam van de link begint met dezelfde woorden, dus de link gaat open." },
        { "group": "limited-reach", "sameNl": "Ze tikken op de link. Dat de verborgen naam een letter mist, verandert daar niets aan." },
        { "group": "cognitive", "sameNl": "Ze lezen de tekst op de link en klikken erop." }
      ]
    }
  ],
  "together": [
    {
      "task": "afspraak",
      "group": "low-vision",
      "findings": ["SITE-1.4.10-1a2b", "SITE-1.4.3-9e0f"],
      "stopsNl": "Na de omweg naar de inlogpagina staat de knop Versturen in lichtgrijs op wit. Die vinden ze op de vergrote pagina niet terug, en zonder die knop is er geen afspraak."
    }
  ]
}
```

- `steps`: per stap onder `steps` bij de bevinding, in die volgorde, `"stuk"`, `"deel"`, `"{{onTheWay}}"` of `"ernaast"`. Na de eerste stap met `"deel"` of `"{{onTheWay}}"` mag je stoppen: die telt.
- `part`: het deel van de stap die telt, woord voor woord. Alleen als daar `"deel"` staat.
- `answers`: per vraag het `id` van de vraag en van het antwoord, en `quote` alleen bij een antwoord waar `quote` bij staat. Laat het weg als de bevinding geen `firstQuestion` heeft.
- `whyNoCaseNl`: alleen als de antwoorden naar geen vast geval leiden.
- `affected`: de groepen die de bevinding hindert, elk met `group`, `consequence` en `textNl`.
- `blocksNl`: alleen als een groep iets niet kan (`cannot`) en er een stap telt. Laat het anders weg.
- `withoutNl`: alleen als een groep iets niet kan (`cannot`) en er geen stap telt. Laat het anders weg.
- `whyGroupNl`: alleen bij een groep die de norm bij het criterium niet noemt en het vaste geval ook niet.
- `unaffected`: elke andere groep onder `criterion.groups`, met `group` en `sameNl`.
- `unsureNl`: alleen als je keuze afhangt van een feit dat niet in de invoer staat.
- `together`: per kerntaak en groep de bevindingen die samen tegenhouden, met `stopsNl`. `task` is hier het `id` van een kerntaak of `"all"`. Elke bevinding erin hoort bij een stap van die kerntaak of bij `"all"`, en noemt die groep (of `everyone`) met `detour` of `effort`. Meestal is de lijst leeg: `[]`.
