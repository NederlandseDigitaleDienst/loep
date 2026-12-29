/**
 * Worked examples for the classifiers of `compare --findings`: how a finding of ours without a
 * counterpart is classified, and why. They are written as generic cases, not as the pages of a
 * test site, so that a test site whose findings resemble them is not graded against itself.
 * The fixed prompt shows them as a table; `merge` counts the findings that probably resemble one,
 * so that a share of unjustified findings can be read with and without them.
 */

export interface CompareExample {
  id: string;
  criterion: string;
  class: "terecht" | "discutabel" | "onterecht";
  situationNl: string;
  reasonNl: string;
  /** All of these must match the title or the observation of a finding under `criterion`. A rough test: a resemblance, not a decision. */
  resembles: RegExp[];
}

export const COMPARE_EXAMPLES: readonly CompareExample[] = [
  {
    id: "V1",
    criterion: "1.1.1",
    class: "onterecht",
    situationNl: 'Een logo met `alt=""` staat in een melding of kaart direct naast tekst in hetzelfde onderdeel die de naam van de organisatie al noemt.',
    reasonNl: "Het logo herhaalt de tekst ernaast. De uitleg van W3C bij 1.1.1 en techniek H67 zeggen dat zo'n afbeelding verborgen moet zijn voor hulpsoftware; de procedure noemt een verborgen logo alleen een fout als het informatie geeft die niet ook in tekst staat. Noemt geen tekst in hetzelfde onderdeel de naam, dan geldt dit voorbeeld niet.",
    resembles: [/logo|wapen|beeldmerk/i, /alt=""|lege beschrijving|zonder (tekstalternatief|beschrijving)|verborgen voor hulpsoftware/i],
  },
  {
    id: "V2",
    criterion: "2.4.6",
    class: "onterecht",
    situationNl: "Dezelfde koptekst staat twee keer op een pagina, bijvoorbeeld in de hoofdinhoud en in de voettekst, en beschrijft beide keren wat eronder staat.",
    reasonNl: "Criterium 2.4.6 vraagt koppen die hun onderwerp beschrijven, geen unieke koppen. Geen regel steunt de afkeuring.",
    // In one sentence: a heading that occurs twice, not two labels with a heading mentioned elsewhere.
    resembles: [/\bkop(pen)?\b[^.]*(twee keer|tweemaal|dubbel|herhaald)|(twee keer|tweemaal|dubbel|herhaald)[^.]*\bkop(pen)?\b/i],
  },
  {
    id: "V3",
    criterion: "2.4.3",
    class: "discutabel",
    situationNl: 'Uit een modaal venster (`aria-modal="true"`) gaat de focus met Tab naar de knop die het venster opent en sluit, die direct na het venster staat; de volgende Tab gaat terug het venster in.',
    reasonNl: "De procedure van 2.4.3 vraagt dat de focus binnen een modaal venster blijft, en dat steunt de afkeuring. Het doel van het criterium wijst de andere kant op: de volgorde houdt betekenis en bediening intact, want de focus komt bij geen andere inhoud. Gaat de focus naar andere inhoud achter het venster, dan is de bevinding terecht; is het venster niet modaal, dan onterecht.",
    resembles: [/focus/i, /venster|dialoog/i, /buiten|verlaat|achter|niet vast/i],
  },
  {
    id: "V4",
    criterion: "3.3.2",
    class: "discutabel",
    situationNl: "Een formulier heeft maar één veld: een verplicht bevestigingsvakje waarvan het label zegt wat de gebruiker bevestigt. Er staat geen sterretje of \"(verplicht)\" bij.",
    reasonNl: "Stap 4 van de procedure van 3.3.2 vraagt dat een verplicht veld vooraf zichtbaar is aangegeven, en dat steunt de afkeuring. Het doel van het criterium wijst de andere kant op: het label is zelf de instructie, en er is geen ander veld waarmee het te verwarren is.",
    resembles: [/vakje|selectievakje|checkbox/i, /verplicht/i],
  },
  {
    id: "V5",
    criterion: "1.3.3",
    class: "onterecht",
    situationNl: 'Een tekst noemt een ding bij een naam waar een kleur in zit, zoals "de blauwe bak", en dezelfde pagina gebruikt die naam ook elders als naam van dat ding.',
    reasonNl: "Criterium 1.3.3 gaat over een instructie die alleen leunt op vorm, kleur, grootte, plek of geluid. Een naam in tekst is te lezen door iedereen; de procedure noemt een instructie die het onderdeel bij naam noemt goed.",
    resembles: [/kleur/i, /(groen|rood|blauw|geel|oranje|grijs|zwart|wit|paars|bruin)e? \p{L}+/iu],
  },
  {
    id: "V6",
    criterion: "1.4.1",
    class: "onterecht",
    situationNl: "Een gekozen tab of knop heeft een donkere achtergrond met lichte tekst, de andere een lichte achtergrond met donkere tekst; het verschil in lichtheid is 3:1 of meer, ook zonder kleurzien gemeten.",
    reasonNl: "De uitleg van W3C bij 1.4.1 telt een verschil in lichtheid met een contrast van 3:1 of meer als een zichtbaar kenmerk naast kleur. De toestand is dus niet alleen aan kleur te herkennen, en een meting in de run laat dat zien.",
    resembles: [/gekozen|geselecteerd|actie[fv]e?|huidige/i, /kleur/i],
  },
  {
    id: "V7",
    criterion: "2.5.2",
    class: "onterecht",
    situationNl: 'Een gewone schuifregelaar van de browser (`input type="range"`) verandert al bij het indrukken, en na afbreken (wegschuiven en loslaten) springt de waarde terug.',
    reasonNl: "Criterium 2.5.2 staat uitdrukkelijk toe dat loslaten terugdraait wat het indrukken deed. De proef in de run zag het terugspringen.",
    resembles: [/schuif|range|slider/i],
  },
  {
    id: "V8",
    criterion: "3.3.1",
    class: "discutabel",
    situationNl: "In een berichtvenster doet de verzendknop niets als het berichtveld leeg is: geen melding, geen verandering.",
    reasonNl: "WCAG rekent informatie die de pagina vereist en die de gebruiker wegliet tot de invoerfouten, en techniek G83 vraagt daar een melding in tekst. Of een leeg bericht zo'n fout is, zegt W3C niet: het veld is niet als verplicht aangeduid, en er is niets ingevuld dat verloren gaat.",
    resembles: [/leeg|lege/i, /niets|geen melding|zegt niets|stil/i],
  },
];

/** The examples as the table in the fixed prompt. */
export function examplesTable(): string {
  const cell = (text: string): string => text.replaceAll("|", "\\|");
  return ["| Nr. | Criterium | Situatie | Klasse | Waarom |", "|---|---|---|---|---|", ...COMPARE_EXAMPLES.map((example) => `| ${example.id} | ${example.criterion} | ${cell(example.situationNl)} | \`${example.class}\` | ${cell(example.reasonNl)} |`)].join("\n");
}

/** The example a finding probably resembles: the same criterion, and every pattern found in its title or observation. */
export function resemblingExample(finding: { criterion: string; titleNl: string; observedNl: string }): CompareExample | null {
  const text = `${finding.titleNl}\n${finding.observedNl}`;
  return COMPARE_EXAMPLES.find((example) => example.criterion === finding.criterion && example.resembles.every((pattern) => pattern.test(text))) ?? null;
}
