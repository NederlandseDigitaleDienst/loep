# Loep naast onderzoeken van deskundigen

Alles voor de vergelijking met onafhankelijke onderzoeken ([#185](https://github.com/NederlandseDigitaleDienst/loep/issues/185)), behalve de deskundigen. Er is nog niets mee gemeten.

| Bestand | Inhoud |
|---|---|
| [protocol.md](protocol.md) | Concept: de maten, de drempels, wie wat doet en wie wat niet weet |
| `drempels.json` | De drempels als gegevens. Het script leest ze. `status` blijft `voorstel` tot de beheerders ze vaststellen; dan wordt het `vastgesteld`, met de datum in `decidedOn` |
| [voorbeeld-uitkomst.md](voorbeeld-uitkomst.md) | Hoe een uitkomst eruitziet, met verzonnen gegevens |
| `testsite.json`, [testsite-uitkomst.md](testsite-uitkomst.md) | Proef van het rekenwerk op de meting van 0.38.0, tegen de sleutel van de testsite |

De map van een echte vergelijking staat niet in deze repository. Alleen de uitkomst komt hier.

## Stappen voor de leider

Per site, met `RUN` een volledige run op de vastgezette versie en `bestaand.json` het overgeschreven onderzoek (vorm: [../README.md](../README.md#de-referentie-bestaandjson)).

1. Leg de bevindingen naast elkaar, zoals in [../README.md](../README.md#vergelijken): `compare --findings tasks`, ronde `a` door een agent, ronde `b` door jezelf, dan `merge`.
2. Maak het pakket. Het formulier en de sleutel moeten in verschillende mappen komen.
   ```
   just expert-comparison package --run RUN --label S1 --form pakket/S1/formulier.html --key sleutels/S1.json
   ```
   Verraadt een tekst de herkomst, staat er een selector in de plek of is de pagina geen adres, dan stopt het script en noemt het de bevinding. Zet een andere tekst in een bestand, met zo nodig ook een `url`, en geef dat mee met `--texts`:
   ```json
   { "loep:LIND-1.1.1-7302": { "claimNl": "Logo heeft als tekstalternatief het woord \"logo\"", "whereNl": "cookiemelding" } }
   ```
   Is het woord op deze site een gewoon woord, zoals "dossier", neem de tekst dan ongewijzigd over. Lees het formulier daarna zelf door: het script kent alleen vaste woorden.
3. Stuur elke beoordelaar `formulier.html`, en verder niets. Het werkt zonder internet en verstuurt niets. Getoetst is het in Chromium, nog niet in Firefox of Safari.
4. Controleer wat je terugkrijgt:
   ```
   just expert-comparison check --key sleutels/S1.json --answers antwoorden/S1-1.json
   ```
5. Beschrijf de vergelijking in een bestand `studie.json`. De paden gelden vanaf dat bestand. `again` is de tweede run en mag ontbreken; `key` en `answers` horen bij elkaar.
   ```json
   {
     "schema": "loep/expert-study/1",
     "noteNl": "Eén of twee zinnen over deze vergelijking.",
     "sites": [
       {
         "label": "S1",
         "findings": "S1/run-1/bevindingen.json",
         "again": "S1/run-2/bevindingen.json",
         "key": "sleutels/S1.json",
         "answers": ["antwoorden/S1-1.json", "antwoorden/S1-2.json"]
       }
     ]
   }
   ```
6. Reken de uitkomst uit:
   ```
   just expert-comparison outcome --study studie.json --out uitkomst
   ```
   In `uitkomst.md` en `uitkomst.json` staan alleen labels, criteria, getallen en je eigen `noteNl`. Het script weigert runs van verschillende versies of modellen, ook bij de tweede run, een sleutel van een andere run, een tussenstand en een run die niet alle criteria beoordeelde.

De tweede run vergelijkt het script op criterium en op de bevindingen van de deskundige. Of loep in beide runs dezelfde eigen bevindingen heeft, zegt `loep dev diff`.

## Na een wijziging in het rekenwerk

`voorbeeld-uitkomst.md` en `testsite-uitkomst.md` worden door een test vergeleken met wat de code nu geeft. Schrijf ze opnieuw met `UPDATE_EXPERTS=1 node --test test/expert-outcome.test.ts` in `toolbox/`.
