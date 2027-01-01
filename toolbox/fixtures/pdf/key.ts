/**
 * The key of the test site with a long pdf: what is wrong in the annual report of Koperbeek, and what has no tag in
 * both reports and is right. In the report of Zilverbeek everything that says something has its tag and its alternative.
 * Whoever judges a run does not read this.
 */
export type PdfSite = "zilverbeek" | "koperbeek";

export const PDF_SITES: Record<PdfSite, { name: string; port: number; right: boolean }> = {
  zilverbeek: { name: "Waterschap Zilverbeek", port: 4730, right: true },
  koperbeek: { name: "Waterschap Koperbeek", port: 4731, right: false },
};

export interface PdfDefect {
  id: string;
  criterion: "1.1.1" | "1.3.1" | "1.4.5";
  page: number;
  whatNl: string;
}

/** Only in the report of Koperbeek. The first is on page 5: who opens the first pages alone finds nothing. */
export const PDF_DEFECTS: PdfDefect[] = [
  { id: "1.1.1-neerslag", criterion: "1.1.1", page: 5, whatNl: "De staafgrafiek met de neerslag per kwartaal is een afbeelding zonder tag." },
  { id: "1.1.1-organisatie", criterion: "1.1.1", page: 8, whatNl: "Het schema van de organisatie is een afbeelding zonder tag." },
  { id: "1.3.1-noot", criterion: "1.3.1", page: 9, whatNl: "De noot bij het bedrag, die zegt dat een deel nog niet is betaald, heeft geen tag." },
  { id: "1.1.1-uitgaven", criterion: "1.1.1", page: 11, whatNl: "De grafiek met de uitgaven is met losse vormen en teksten getekend, zonder tag." },
  { id: "1.1.1-kaart", criterion: "1.1.1", page: 13, whatNl: "De kaart met de gemalen is als versiering gemerkt." },
  { id: "1.1.1-teken", criterion: "1.1.1", page: 14, whatNl: "Het teken dat zegt dat het onderhoud niet op tijd is gedaan, heeft geen tag. Hetzelfde teken heeft op pagina 7 wel een alternatief, maar daar gaat het over iets anders." },
  { id: "1.1.1-stappen", criterion: "1.1.1", page: 16, whatNl: "Het schema met de stappen staat in de tag van een alinea, zonder alternatief." },
  { id: "1.1.1-tarieven", criterion: "1.1.1", page: 18, whatNl: "De tabel met tarieven is een afbeelding zonder tag." },
  { id: "1.4.5-tarieven", criterion: "1.4.5", page: 18, whatNl: "De tabel met tarieven is een afbeelding van tekst." },
  { id: "1.3.1-waarschuwing", criterion: "1.3.1", page: 20, whatNl: "De alinea met het zwemverbod heeft geen tag." },
  { id: "1.1.1-waterpeil", criterion: "1.1.1", page: 22, whatNl: "De lijngrafiek met het waterpeil staat in een formulier-object zonder tag." },
];

/** In both reports, without a tag or marked as decoration, and right: a finding on one of these is unjustified. */
export const PDF_DECORATION: { pages: number[]; whatNl: string }[] = [
  { pages: Array.from({ length: 23 }, (_page, index) => index + 2), whatNl: "Het logo bovenaan, het lijntje eronder, en onderaan de naam van het verslag met het paginanummer. De naam staat op pagina 1 als tekst, en het logo heeft daar een tekstalternatief." },
  { pages: [4, 10, 15, 21], whatNl: "De band met golven boven een hoofdstuk." },
  { pages: [6, 17], whatNl: "Het gekleurde vlak achter een citaat." },
  { pages: [7, 19], whatNl: "De driehoekjes in de hoek." },
  { pages: [12], whatNl: "De golven onder de tekst, als versiering gemerkt." },
];
