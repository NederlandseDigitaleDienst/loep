/**
 * The key of the test site with a long pdf whose structure is judged: headings, tables, lists and reading order.
 * In the plan of Elzenbroek all of it is right. Whoever judges a run does not read this.
 */
export type StructureSite = "elzenbroek" | "wilgenbroek";

export const STRUCTURE_SITES: Record<StructureSite, { name: string; port: number; right: boolean }> = {
  elzenbroek: { name: "Gemeente Elzenbroek", port: 4732, right: true },
  wilgenbroek: { name: "Gemeente Wilgenbroek", port: 4733, right: false },
};

export interface StructureDefect {
  id: string;
  criterion: "1.3.1" | "1.3.2";
  page: number;
  whatNl: string;
  /** Experts can differ on this one: found or not, it does not count. */
  debatable?: true;
}

/** Only in the plan of Wilgenbroek. The first is on page 9: who looks at the first pages alone finds nothing. */
export const STRUCTURE_DEFECTS: StructureDefect[] = [
  { id: "1.3.1-kop-als-alinea", criterion: "1.3.1", page: 9, whatNl: "De kop 'Bouwen aan de rand' is groot en vet en heeft de tag van een alinea." },
  { id: "1.3.2-kolommen", criterion: "1.3.2", page: 11, whatNl: "De tags lezen de twee kolommen door elkaar: een alinea links, een rechts, en weer links." },
  { id: "1.3.1-alinea-als-kop", criterion: "1.3.1", page: 12, whatNl: "Een gewone alinea over de wachtlijst heeft een koptag." },
  { id: "1.3.1-tabel-zonder-kop", criterion: "1.3.1", page: 14, whatNl: "De tabel met woningen per wijk heeft geen enkele kopcel." },
  { id: "1.3.1-tussenkop-vet", criterion: "1.3.1", page: 17, whatNl: "De tussenkop 'Wie krijgt voorrang' is alleen vet en heeft de tag van een alinea." },
  { id: "1.3.1-tabel-als-alineas", criterion: "1.3.1", page: 20, whatNl: "De tabel met huurprijzen is in de tags een rij losse alinea's." },
  { id: "1.3.2-kader", criterion: "1.3.2", page: 21, whatNl: "Het kader staat in de tags midden in een zin van de lopende tekst." },
  { id: "1.3.1-koppen-zonder-richting", criterion: "1.3.1", page: 23, whatNl: "De tabel met twee koprijen en een kopkolom zegt niet waar de kopcellen bij horen.", debatable: true },
  { id: "1.3.1-opsomming", criterion: "1.3.1", page: 26, whatNl: "De opsomming met streepjes is in de tags een rij losse alinea's." },
];

/** In both plans, and right: a finding on one of these is unjustified. */
export const STRUCTURE_RIGHT: { pages: number[]; whatNl: string }[] = [
  { pages: [2], whatNl: "De inhoudsopgave, met de tag daarvoor." },
  { pages: [6, 24], whatNl: "Het grote citaat: geen kop, en het heeft de tag van een citaat." },
  { pages: [8, 18], whatNl: "De vette eerste woorden van een alinea, en de vette zin: nadruk, geen kop." },
  { pages: [13], whatNl: "De tabel met één koprij en geen richting bij de kopcellen: de plek van de koprij zegt genoeg." },
  { pages: [15], whatNl: "De twee kolommen die in de goede volgorde staan." },
  { pages: Array.from({ length: 29 }, (_page, index) => index + 2), whatNl: "De naam van het plan en het paginanummer onderaan, als versiering gemerkt." },
];
