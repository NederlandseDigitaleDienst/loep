# Testsite voor kleur in een pdf

Twee sites met elk één pagina en een groenplan van 14 pagina's met tags. In het plan van Lijsterbroek klopt alles. In dat van Merelbroek staan elf gebreken: te lichte tekst (1.4.3), betekenis die alleen in een kleur zit (1.4.1), een grafiek en een plattegrond met een te licht deel (1.4.11) en een alinea waarvan de letters in het bestand andere letters zijn (1.1.1). De tags en de tekstalternatieven kloppen in beide plannen: wie alleen die leest, mist alles.

In beide plannen staat ook wat op een fout lijkt en goed is: een lichte naam in een logo, bleke versiering, hulplijnen achter een grafiek, een citaat in kleur, een grote grijze kop. Een bevinding daarover is onterecht, en op Lijsterbroek is elke bevinding op deze vier criteria dat.

```
just testsite-pdf-kleur    # Lijsterbroek op 4734, Merelbroek op 4735
```

De sites staan los van de andere testsites, zodat eerdere metingen vergelijkbaar blijven. De namen en teksten zijn verzonnen. De pdf's worden bij het starten gemaakt, elke keer met dezelfde bytes; er staat geen pdf in de repository.

Wie een run beoordeelt, leest deze map niet.

| Pad | Inhoud |
|---|---|
| `key.ts` | De sleutel: de gebreken per bladzijde, en wat op een fout lijkt en goed is |
| `make.ts` | Maakt de twee pdf's |
| `serve.ts` | De server |
| `sweep/site.json` | Het vaste sitemodel, met `{origin}` voor het adres |

`test/pdf-colours.test.ts` toetst zonder taalmodel of het dossier de beoordelaar naar elk gebrek leidt.
