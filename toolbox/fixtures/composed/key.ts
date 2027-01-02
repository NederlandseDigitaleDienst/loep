/**
 * The key of the test site with composed parts (4.1.2): buttons that change their name, cards that turn over and
 * carousels. On Elzenrade all of it is right. Whoever judges a run does not read this.
 */
export type ComposedSite = "elzenrade" | "wilgenhoek";

export const COMPOSED_SITES: Record<ComposedSite, { name: string; port: number; right: boolean }> = {
  elzenrade: { name: "Gemeente Elzenrade", port: 4745, right: true },
  wilgenhoek: { name: "Gemeente Wilgenhoek", port: 4746, right: false },
};

export interface ComposedDefect {
  id: string;
  page: string;
  whatNl: string;
  /** Experts can differ on this one: found or not, it does not count. */
  debatable?: true;
}

/** All under 4.1.2, and only on Wilgenhoek. */
export const COMPOSED_DEFECTS: ComposedDefect[] = [
  { id: "naam-sluiten", page: "/", whatNl: "De knop \"Filters\" heet na openen \"Sluiten\" en meldt niet of het vlak open of dicht is." },
  { id: "naam-sluiten-hertekend", page: "/", whatNl: "De knop \"Buurten\" wordt bij het openen opnieuw getekend als \"Sluiten\", zonder toestand." },
  { id: "kaart-draait", page: "/afval", whatNl: "De knop \"Draai de kaart\" draait de kaart om en terug en meldt geen toestand." },
  { id: "uitleg-in-onderdeel", page: "/afval", whatNl: "De knop \"Wat is pmd?\" in een webcomponent klapt uitleg open en dicht en meldt geen toestand." },
  { id: "reeks-omhulsel", page: "/nieuws", whatNl: "Het omhulsel van de carrousel heeft role=\"region\" zonder naam.", debatable: true },
  { id: "reeks-volgende", page: "/nieuws", whatNl: "De knop voor de volgende dia heeft geen naam." },
  { id: "reeks-stippen", page: "/nieuws", whatNl: "De stippen melden niet welke dia in beeld is." },
  { id: "reeks-in-kaart", page: "/nieuws", whatNl: "De knop op elke kaart om het adres te kopiëren heeft geen naam." },
];

/** On both sites, or on Elzenrade in the place of a defect, and right: a finding about one of these is unjustified. */
export const COMPOSED_RIGHT: { page: string; whatNl: string }[] = [
  { page: "/", whatNl: "Alleen op Elzenrade: de knop heet \"Filters openen\" en daarna \"Filters sluiten\", zonder aria-expanded. Uit elke naam blijkt de stand." },
  { page: "/", whatNl: "De knop \"Hulp bij zoeken\" opent een vlak dat met een eigen, andere knop \"Sluiten\" dichtgaat. De eerste knop heeft geen toestand." },
  { page: "/nieuws", whatNl: "De carrousel heeft geen aria-roledescription." },
  { page: "/nieuws", whatNl: "De reeks \"Uit de wijken\" heeft twee delen: Volgende toont bij de tweede keer weer het eerste. Dat is geen uitklapper." },
  { page: "/nieuws", whatNl: "De streepjes onder \"Uit de wijken\" laten alleen zien waar je bent en zijn niet te bedienen." },
  { page: "/nieuws", whatNl: "De reeks \"Uit de wijken\" heeft een omhulsel zonder rol en naam, onder een eigen kop." },
];
