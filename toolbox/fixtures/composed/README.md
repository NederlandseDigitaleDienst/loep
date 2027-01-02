# Testsite voor samengestelde onderdelen

Twee sites met elk drie pagina's, voor criterium 4.1.2. Op Elzenrade klopt alles. Op Wilgenhoek staan acht gebreken: knoppen die na openen zelf "Sluiten" heten, een kaart die omdraait, uitleg in een webcomponent, en een carrousel waarin het omhulsel, een knop, de stippen en een knop op elke kaart tekortschieten. Het omhulsel is discutabel en telt niet mee.

Op allebei staat ook wat op een fout lijkt en goed is, zoals een reeks van twee delen die bij de tweede keer "Volgende" weer het eerste toont. Een bevinding daarover is onterecht.

```
just testsite-samengesteld    # Elzenrade op 4745, Wilgenhoek op 4746
```

De sites staan los van de andere testsites, zodat eerdere metingen vergelijkbaar blijven. De namen en teksten zijn verzonnen.

Wie een run beoordeelt, leest deze map niet.

| Pad | Inhoud |
|---|---|
| `key.ts` | De sleutel: de gebreken per pagina, en wat op een fout lijkt en goed is |
| `serve.ts` | De pagina's en de server |
| `sweep/` | Het vaste sitemodel met zijn recepten, met `{origin}` voor het adres |

`test/composed-parts.test.ts` toetst zonder taalmodel of het dossier de beoordelaar naar elk gebrek leidt.
