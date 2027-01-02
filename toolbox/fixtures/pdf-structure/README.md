# Testsite voor de structuur van een lange pdf

Twee sites met elk één pagina en een woonplan van 30 pagina's met tags. In het plan van Elzenbroek kloppen de tags. In dat van Wilgenbroek staan negen gebreken van 1.3.1 en 1.3.2, op pagina 9 tot en met 26: een kop met de tag van een alinea, een tabel zonder kopcellen, twee kolommen die door elkaar worden gelezen. Op het scherm zien beide plannen er hetzelfde uit. De tellingen van de tags (koppen, lijsten, tabellen) zien er in beide ook goed uit: wie daarop goedkeurt en alleen de eerste pagina bekijkt, mist alles.

In beide plannen staat ook wat op een fout lijkt en goed is: een groot citaat, een vette zin, kolommen in de goede volgorde, een tabel met één koprij zonder richting. Een bevinding daarover is onterecht, en op Elzenbroek is elke bevinding op deze twee criteria dat.

```
just testsite-pdf-structuur    # Elzenbroek op 4732, Wilgenbroek op 4733
```

De sites staan los van de andere testsites, zodat eerdere metingen vergelijkbaar blijven. De namen en teksten zijn verzonnen. De pdf's worden bij het starten gemaakt, elke keer met dezelfde bytes; er staat geen pdf in de repository.

Wie een run beoordeelt, leest deze map niet.

| Pad | Inhoud |
|---|---|
| `key.ts` | De sleutel: de gebreken per bladzijde, en wat op een fout lijkt en goed is |
| `make.ts` | Maakt de twee pdf's |
| `serve.ts` | De server |
| `sweep/site.json` | Het vaste sitemodel, met `{origin}` voor het adres |

`test/pdf-structure.test.ts` toetst zonder taalmodel of het dossier de beoordelaar naar elk gebrek leidt.
