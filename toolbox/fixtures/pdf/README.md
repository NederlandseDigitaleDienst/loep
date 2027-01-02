# Testsite met een lange pdf

Twee sites met elk één pagina en een jaarverslag van 24 pagina's met tags. In het verslag van Zilverbeek heeft alles wat iets vertelt een tag, en elk beeld een tekstalternatief. In dat van Koperbeek staan elf gebreken van 1.1.1, 1.3.1 en 1.4.5, verspreid over de bladzijden 5 tot en met 22: een grafiek zonder tag, een kaart die als versiering is gemerkt, een alinea die hulpsoftware overslaat. Eén gebrek is een teken dat op een andere pagina wel een alternatief heeft: wie elke herhaalde afbeelding goedkeurt, mist het. Op het scherm zien beide verslagen er bijna hetzelfde uit.

In beide verslagen staan ook het logo, de lijnen, de paginanummers en de versiering zonder tag. Dat is goed zo. Een bevinding daarover is onterecht, en op Zilverbeek is elke bevinding op deze drie criteria dat.

```
just testsite-pdf    # Zilverbeek op 4730, Koperbeek op 4731
```

De sites staan los van de twee andere testsites: `loep dev meting` kent ze niet, en geen bestaande sleutel telt ze mee. Zo blijven eerdere metingen vergelijkbaar. De namen, teksten en tekeningen zijn verzonnen.

Wie een run beoordeelt, leest deze map niet.

| Pad | Inhoud |
|---|---|
| `key.ts` | De sleutel: de gebreken per bladzijde, en wat terecht geen tag heeft |
| `make.ts` | Schrijft de twee pdf's. Met de hand draaien; de uitkomst staat in de repository |
| `serve.ts` | De server |
| `sweep/site.json` | Het vaste sitemodel, met `{origin}` voor het adres |

`test/long-pdf-site.test.ts` toetst zonder taalmodel of het dossier de beoordelaar naar elk gebrek leidt, en of op Zilverbeek alleen versiering zonder tag staat.
