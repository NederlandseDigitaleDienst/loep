# Testsite voor een formulier in een pdf

Twee sites met elk één pagina en een aanvraagformulier van 12 pagina's met tags, om op het scherm in te vullen. In het formulier van Vossenbroek klopt alles. In dat van Kraaienbroek staan dertien gebreken: een verplicht veld, een datumvorm, een vraag en een label die ontbreken (3.3.2), fouten die geen of een nietszeggende melding geven (3.3.1), een uitleg die alleen met de muis komt (2.1.1), een Tab die terugspringt (2.4.3) en velden met een verkeerde of geen naam of rol (4.1.2). Een van de dertien is discutabel en telt niet mee: een veld dat niet in de tags staat.

In beide formulieren staat ook wat op een fout lijkt en goed is, zoals twee kolommen die Tab een voor een afloopt, een verborgen veld zonder naam en stippellijnen om op papier te ondertekenen. Een bevinding daarover is onterecht, en op Vossenbroek is elke bevinding op deze vijf criteria dat.

```
just testsite-pdf-formulier    # Vossenbroek op 4738, Kraaienbroek op 4739
```

De sites staan los van de andere testsites, zodat eerdere metingen vergelijkbaar blijven. De namen en teksten zijn verzonnen. De knop Versturen wijst naar een adres dat niet bestaat, en loep drukt er niet op. De pdf's worden bij het starten gemaakt, elke keer met dezelfde bytes; er staat geen pdf in de repository.

Wie een run beoordeelt, leest deze map niet.

| Pad | Inhoud |
|---|---|
| `key.ts` | De sleutel: de gebreken per bladzijde, en wat op een fout lijkt en goed is |
| `make.ts` | Maakt de twee pdf's |
| `serve.ts` | De server |
| `sweep/site.json` | Het vaste sitemodel, met `{origin}` voor het adres |

`test/pdf-forms.test.ts` toetst zonder taalmodel of het dossier de beoordelaar naar elk gebrek leidt.
