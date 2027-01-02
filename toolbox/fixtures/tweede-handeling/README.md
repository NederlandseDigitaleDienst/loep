# Testsite voor een tweede handeling

Twee gemeentesites met elk twee pagina's. Een lijst openen, een knop indrukken of een pagina laden is hier niet genoeg: het gebrek komt pas met de handeling erna. Op Roggendonk (4741) staan vijf gebreken van 1.4.3 en 4.1.3. Op Vlasdonk (4740) werkt alles hetzelfde en is het goed.

- Een veld met suggesties en een keuzelijst: pas na pijl omlaag krijgt een keuze een eigen kleur.
- Een vraag met Ja en Nee waarvan Ja meteen verstuurt en Nee om uitleg vraagt, en een tweede vraag met dezelfde twee knoppen.
- Knoppen die een lijst vullen. Op Roggendonk staat die lijst in een voorleesgebied, een keer met het aantal erin en een keer met het aantal erbuiten. Alleen dat laatste is een gebrek; het eerste is hooguit een aanbeveling.

```
just testsite-tweede-handeling    # Vlasdonk op 4740, Roggendonk op 4741
```

De server schrijft elk verzoek op dat iets verstuurt, met de tijd erbij. Bij een veegronde die niet mag versturen, schrijft hij niets. De sites staan los van de andere testsites: `loep dev meting` kent ze niet en geen bestaande sleutel telt ze mee.

Wie een run beoordeelt, leest deze map niet.

| Pad | Inhoud |
|---|---|
| `key.ts` | De sleutel: de gebreken, wat hooguit een aanbeveling is en wat goed is |
| `serve.ts` | De server, met de pagina's erin |

`test/second-action.test.ts` toetst de metingen los van elkaar. `test/second-action-sweep.test.ts` doet de hele veegronde op beide sites en legt het dossier naast de sleutel.
