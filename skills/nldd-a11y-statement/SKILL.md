---
name: nldd-a11y-statement
description: "Maak met loep de toegankelijkheidsverklaring van een overheidswebsite na een WCAG-onderzoek, volgens het wettelijke model (Stcrt. 2026, 515) en het invulblad voor de invulassistent op toegankelijkheidsverklaring.nl. Gebruik dit bij 'toegankelijkheidsverklaring maken', 'verklaring bijwerken', 'status A, B of C', 'register van toegankelijkheidsverklaringen', 'invulassistent'."
metadata:
  status: concept
---

# Toegankelijkheidsverklaring

Je maakt de verklaring uit een onderzoek dat al bestaat. Heeft de gebruiker nog geen onderzoek, gebruik dan eerst `nldd-a11y-audit`.

## Wat je nooit doet

- **Gegevens van de organisatie verzinnen.** Contactadres, klachtenprocedure, ombudsman, maatregelen, data en de naam of functie van de tekenbevoegde vraag je aan de gebruiker. Wat je niet weet, blijft in de tekst staan als `[nog invullen: ...]`.
- **De status aanpassen.** De toolbox berekent de status uit het onderzoek en kent er drie: A (voldoet volledig), B (voldoet gedeeltelijk) en C (eerste maatregelen genomen). Blijft er één criterium open, dan is de status C. Is het onderzoek niet afgetekend of is een criterium niet beoordeeld, dan geeft de toolbox geen status en staat er "nog niet vast te stellen". Status D (voldoet niet) uit het register geeft de toolbox nooit: vul die niet zelf in. Wil de gebruiker een hogere status, dan moet het onderzoek verder, niet de verklaring.
- **Publiceren of het register invullen.** Dat doet de gebruiker. Het register heeft geen koppeling.
- **Een definitieve verklaring maken van een onderzoek dat niet is afgetekend.** Zonder handtekening kan alleen een concept.

## Stappen

`LOEP` is `node <map van deze plugin>/toolbox/src/cli.ts`, `RUN` de map van het onderzoek. Voor een site uit de backlog noemt `LOEP status <site>` die map.

1. Controleer of het onderzoek is afgetekend en ongewijzigd: `LOEP audit verify --run RUN`. De uitvoer moet nul afwijkingen melden en zeggen op welke datum en voor welk zegel is afgetekend. Staat er "niet afgetekend" of een afwijking, dan kan alleen een concept.
2. Vraag de gebruiker om de gegevens van de organisatie en schrijf ze naar `RUN/verklaring-invoer.json`:
   ```json
   {
     "organisation": "naam van de overheidsinstantie",
     "dashboardOrganisationNumber": "nummer op dashboard.digitoegankelijk.nl",
     "subdomains": ["subdomeinen en andere domeinen die bij de website horen"],
     "reportUrl": "rechtstreeks openbaar adres van het rapport",
     "contactUrl": "...",
     "complaintsUrl": "...",
     "ombudsmanUrl": "...",
     "additionalInformationNl": "...",
     "targetDate": "2027-03-01",
     "plannedEvaluationDate": "2027-01-15",
     "alternativesNl": "...",
     "approval": { "date": "2026-11-01", "functionTitle": "...", "lastReviewed": "2026-11-01" }
   }
   ```
   Is het rapport klaargezet met `LOEP audit publish --run RUN --out <map>`, dan is `reportUrl` het openbare adres van de map van die ronde (`.../<site>/<datum>/`), niet dat van de index.
   Alle velden behalve `organisation` mogen ontbreken. De maatregelen in het rapport zijn voorstellen; de organisatie beslist wat ze toezegt en wanneer. Die besluiten staan per gebrek in `RUN/besluiten/`, vastgelegd met `LOEP audit decide` zoals onder "Besluiten over de gebreken" in `nldd-a11y-audit`. Zijn ze er nog niet, doe die stap dan eerst: `LOEP audit decide --run RUN` toont welke gebreken nog geen besluit hebben. Alleen voor een oud onderzoek zonder besluiten mag `"measuresNl": { "1.4.10": "...", "*": "..." }` in `verklaring-invoer.json` de maatregelen per criterium geven, als vrije tekst van de organisatie.
3. Maak de verklaring: `LOEP statement --run RUN` (of met `--concept` zolang het onderzoek niet is afgetekend). De maatregelen komen uit de besluiten over de gebreken onder elk criterium dat niet voldoet. Bij status B vraagt elke afwijking een maatregel met een datum: elk gebrek eronder moet `gepland` met een datum of `opgelost` zijn. Ontbreekt dat, dan meldt de opdracht `LET OP` met de criteria, en staat er in de verklaring `[nog invullen: maatregel met een datum]`. Ga dan met de gebruiker terug naar die gebreken; vul zelf geen maatregel of datum in. De verklaring en `verklaring-invoer.json` staan buiten het zegel van het onderzoek: ze maken of aanpassen verandert niets aan wat is afgetekend, en `LOEP audit verify --run RUN` blijft kloppen.
4. Laat de gebruiker zien wat er nog open staat. De opdracht meldt het aantal punten; ze staan in `RUN/verklaring/verklaring.json` onder `openItems`.
5. Wijs de gebruiker op `RUN/verklaring/invulassistent.md`: de waarden per stap van de invulassistent, om over te nemen.
6. Vraag, als dat in dit gesprek nog niet is gevraagd, of het meetblad van het onderzoek naar de verzameling van loep mag (`NederlandseDigitaleDienst/loep-meetbladen`), en of onderzoeken van vroeger ook mee mogen. Op een meetblad staat wat het onderzoek zegt over loep en niets over de site: geen adres, geen pagina, geen tekst, niet wie tekende. Bij ja volg je de skill `nldd-a11y-contribute`; bij nee gaat er niets weg.

## Wat de gebruiker moet weten

- De verklaring noemt het onderzoek "automatisch onderzoek" en "in eigen beheer". Of het register dat als onderbouwing voor status A of B aanvaardt, is niet bevestigd. Zie `docs/methode.md`.
- Wettelijk geldt nu WCAG 2.1 via EN 301 549 v3.2.1. De status volgt die versie. Wat alleen onder WCAG 2.2 niet wordt gehaald, staat apart onder de aanvullende informatie.
- Een verklaring moet minstens één keer per jaar worden bijgewerkt en het onderzoek mag niet ouder zijn dan drie jaar.
