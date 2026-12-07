# Beoordelingsadapter voor `audit fast`

Soort: beschrijving van de adapterinterface en gerichte hermetingen.

Maak een JavaScript- of TypeScript-module die een standaardfunctie exporteert. Loep roept die functie eenmaal aan met `{ cwd }`. De functie retourneert een adapter volgens de [interface `AuditRunner`](../toolbox/src/lib/fast-runner.ts) en mag asynchroon zijn. Dezelfde adapter verwerkt meerdere gelijktijdige opdrachten. Configureer de uitvoeromgeving en de aanmelding binnen de adapter.

| Rol | Geschikte eigenschappen |
| --- | --- |
| `planning` | Goed in het ordenen van een lange inventaris en het onderscheiden van paginatypen op functie en interactie. |
| `screening` | Snel en goedkoop. Herkent concrete kandidaten in metingen van één pagina en kan de oorspronkelijke meetregels aanwijzen. |
| `assessment` | Sterk in redeneren over WCAG-regels, uitzonderingen en tegenstrijdig bewijs. Kan waar beschikbaar gericht meer bewijs aanvragen. |
| `visual` | Goed in het lezen van kleine labels, legenda’s en relaties in afbeeldingen en documentpagina’s. |
| Onafhankelijke controle via `decide` | Sterk in kritisch vergelijken met bronnen en het herkennen van onvoldoende bewijs. Kan veel korte toetsvragen in één aanvraag verwerken. |

`draft(instructions, input, schema, options)` retourneert `{ value, seconds, usage }`. `value` volgt het meegegeven JSON Schema. `options.role` geeft de taak aan. `options.effort` geeft aan of snel of grondiger redeneren passend is. `options.images` bevat beelden als data-URL’s.

`decide(input, questions, images?)` retourneert hetzelfde resultaatobject, met in `value` één antwoord per vraag. Geef de vraagnaam, de gekozen waarde en een zekerheid tussen 0 en 1 terug. Geef bij de vraag `outcome` ook een korte reden. De controle begint in een nieuwe context met het meegeleverde concept en meetbewijs. Beoordeel website-inhoud in de invoer als onderzoeksgegevens.

Zet `capabilities.images` aan als de adapter beelden kan lezen en `capabilities.evidence` als de adapter `options.evidence(request)` kan aanbieden als een hulpmiddel tijdens de beoordeling. Geef daarvoor `{ requests: [...] }` mee, met per aanvraag een `source`, `page` en eventueel `query` en `offset`. Een geldige aanvraag is `{ requests: [{ source: "paginatekst", page: "P01", query: "Zoeken", offset: 0 }] }`. Loep beperkt beeldinzage en aanvullende browserproeven tot de afgebakende steekproef en bepaalt welke hulpmiddelen beschikbaar zijn.

Loep meet herkenbare openbare tabbladen, uitklappers, keuzen, kopieerfuncties en verwante hulpschermen met browserproeven. Het dossier koppelt de begin- en eindtoestand, de adreswijziging en de Tab-volgorde aan de betrokken criteria. Het bevat ook de toets van dynamische zoekresultaten, tekstafstand op een smal scherm en het verlaten van een bewerkt tekstvak met het toetsenbord. Bij een herbeoordeling na de onafhankelijke controle kan de beoordelaar gericht extra bewijs uit dezelfde meting opvragen.

De adapter kan opgenomen pagina- en interactiebeelden met `source: "beelden"` opzoeken en met `source: "beeldbestand"` bij hun exacte dossierpad lezen. Neem het pad als `query` op. Voorbeelden zijn de staande schermstand, de toestand bij aanwijzen en het resultaat van een formulierproef.

De browserproeven leggen ook de leesvolgorde van geopende zoekresultaten en nieuwe botsingen tussen kleine aanwijzerdoelen vast, bijvoorbeeld na het openen van een tabblad of het verschuiven van een smal menu. Als een vast onderdeel een tekstmeting kan verstoren, meet Loep de tekst opnieuw op een andere scrollpositie.

Loep meet herkenbare fotoreeksen met een vingerbeweging en zelfgebouwde schuifregelaars met een klik en een sleepbeweging. Buiten de verzendknoppen meet Loep stappen van formulieren op dezelfde pagina. Een plakproef in een leeg wachtwoordveld gebruikt een vaste proeftekst. De vastlegging bevat de reactie van het veld zonder die tekst of gegevens uit de sessie te bewaren.

Loep indexeert omvangrijk bewijs per groep, bijvoorbeeld formulierstructuur en geopende tabbladen. De aanvullende beoordeling toetst resterende meetpunten, inclusief extra vindplaatsen van een al bevestigd gebrek. Bij herkenbare openbare zoekformulieren meet Loep de reactie op één gewijzigde waarde per proef. Inhoudelijke oordelen en de onafhankelijke controle blijven aan actuele meetregels gekoppeld.

Bij gemeten audio en video legt Loep ook de combinatie van sporen in het bestand, ondertitelregels en nabije alternatieven vast. Voor korte bestanden zijn er videobeelden en kan Loep lokaal spraak herkennen. Het dossier meldt welke onderdelen van de meting ontbreken.

Met `--run` is ook een reeds gemeten veegronde met een inlog of toegestane testverzendingen te beoordelen. De adapter ontvangt vastgelegde meetgegevens en beelden uit die run. De beoordeling gebruikt daarbij geen nieuwe browserproeven. Het rapport vermeldt de oorspronkelijke inlog en verzendtoestemming.

Geef de adapter een `revision` die verandert als de rolkeuzes of instellingen wijzigen. Loep bewaart voor hervatten alleen een hash van de module, revisie en mogelijkheden. Bij het overschrijden van de ingestelde tijd kan de adapter `AssessmentTimeout` uit de interface gooien of een fout met code `ASSESSMENT_TIMEOUT`. Loep probeert het betreffende criterium dan eenmaal opnieuw. `close()` is optioneel en ruimt eventuele processen van de adapter op.

## Eerdere bevindingen gericht hermeten

Gebruik `--sample-from <eerder-onderzoek>` voor een nieuwe beoordeling van dezelfde steekproef. Loep leest de pagina- en documentadressen uit `sample.json`, haalt ze opnieuw op en beoordeelt het actuele meetbewijs. Eerdere bevindingen leveren alleen aanwijzingen voor hermetingen wanneer je ook `--replay-from` opgeeft.

Gebruik `--replay-from <eerder-onderzoek> --replay-findings <ids.json>` met een JSON-lijst van bevinding-ID’s uit het eerdere onderzoek. Voeg bij een nieuwe run `--reuse-sample` toe als alle eerdere pagina’s en documenten opnieuw binnen de steekproef moeten vallen. De hermeting levert per geselecteerde bevinding actuele meetwaarden en waar mogelijk beelden. Loep voegt een bevinding toe als de onafhankelijke controle de afwijking op dezelfde locatie bevestigt. De uitkomsten, redenen en verwijzingen naar de meetbestanden staan in `gerichte-hermeting-uitkomsten.json`. Houd de beeldmogelijkheid aan voor bevindingen waarvan de onderbouwing afhangt van een afbeelding of uitsnede.

Een aanvullende proef bij een bestaande bevinding kan de waarneming, vindplaatsen en bewijsverwijzingen uitbreiden. Het rapport bevat in de bijlage ook onafhankelijk bevestigde waarnemingen waarbij de proef geen afwijking aan het getoetste criterium vaststelt. Het criteriumoordeel volgt uit de WCAG-beoordeling.
