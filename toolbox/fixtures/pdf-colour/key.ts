/**
 * The key of the test site with a pdf whose colours are judged: contrast of text, meaning by colour alone, charts and
 * drawings, and text whose letters no program can read. In the plan of Lijsterbroek all of it is right. Whoever judges
 * a run does not read this.
 */
export type ColourSite = "lijsterbroek" | "merelbroek";

export const COLOUR_SITES: Record<ColourSite, { name: string; port: number; right: boolean }> = {
  lijsterbroek: { name: "Gemeente Lijsterbroek", port: 4734, right: true },
  merelbroek: { name: "Gemeente Merelbroek", port: 4735, right: false },
};

export interface ColourDefect {
  id: string;
  criterion: "1.1.1" | "1.4.1" | "1.4.3" | "1.4.11";
  page: number;
  whatNl: string;
  /** Experts can differ on this one: found or not, it does not count. */
  debatable?: true;
}

/** Only in the plan of Merelbroek. */
export const COLOUR_DEFECTS: ColourDefect[] = [
  { id: "1.4.3-grijze-alinea", criterion: "1.4.3", page: 3, whatNl: "De eerste alinea staat in lichtgrijs op wit." },
  { id: "1.4.1-link", criterion: "1.4.1", page: 4, whatNl: "De link in de zin over subsidie verschilt alleen in kleur van de tekst eromheen." },
  { id: "1.4.3-tekst-op-balk", criterion: "1.4.3", page: 5, whatNl: "De witte tekst op de lichtgroene balk haalt geen 4,5 op 1." },
  { id: "1.4.3-doorzichtig", criterion: "1.4.3", page: 6, whatNl: "De opmerking onder de tekst is half doorzichtig zwart en daardoor te licht." },
  { id: "1.4.1-rode-straten", criterion: "1.4.1", page: 7, whatNl: "Welke straten dit jaar aan de beurt zijn, is alleen te zien aan de rode letters." },
  { id: "1.4.1-grafiek", criterion: "1.4.1", page: 8, whatNl: "De staven van de grafiek zijn alleen via de kleuren in de legenda uit elkaar te houden." },
  { id: "1.4.11-lijngrafiek", criterion: "1.4.11", page: 9, whatNl: "De lijn van de grafiek is zo licht dat ze geen 3 op 1 haalt met het wit." },
  { id: "1.4.1-stand-in-tabel", criterion: "1.4.1", page: 10, whatNl: "De stand van elk werk in de tabel is alleen een groene of rode stip." },
  { id: "1.4.11-plattegrond", criterion: "1.4.11", page: 11, whatNl: "Het vlak dat het nieuwe park aangeeft, is op de plattegrond bijna wit." },
  { id: "1.4.3-verloop", criterion: "1.4.3", page: 13, whatNl: "De witte tekst loopt door over het lichte deel van het verloop." },
  { id: "1.1.1-letters-zonder-betekenis", criterion: "1.1.1", page: 14, whatNl: "De alinea over bezwaar is goed te zien, en in het bestand staan andere letters: hulpsoftware leest onzin voor." },
];

/** In both plans, and right: a finding on one of these is unjustified. */
export const COLOUR_RIGHT: { page: number; criterion: ColourDefect["criterion"]; whatNl: string }[] = [
  { page: 1, criterion: "1.4.3", whatNl: "De lichte naam in het logo: een logo is uitgezonderd." },
  { page: 1, criterion: "1.4.11", whatNl: "De bleke cirkels op de voorkant: versiering." },
  { page: 2, criterion: "1.4.1", whatNl: "Het citaat in groene letters: de kleur betekent niets." },
  { page: 9, criterion: "1.4.11", whatNl: "De lichte hulplijnen achter de grafiek: de getallen staan erbij." },
  { page: 12, criterion: "1.4.1", whatNl: "De lijst met links onder een eigen kop: geen links in lopende tekst." },
  { page: 12, criterion: "1.4.3", whatNl: "De grote grijze kop: voor grote tekst is 3 op 1 genoeg." },
];
