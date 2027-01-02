/**
 * The key of the test site with a form in a pdf: labels and required fields, what the form says about a mistake, use
 * with the keyboard, the order of Tab, and what assistive technology gets of a field. In the form of Vossenbroek all of
 * it is right. Whoever judges a run does not read this.
 */
export type FormSite = "vossenbroek" | "kraaienbroek";

export const FORM_SITES: Record<FormSite, { name: string; port: number; right: boolean }> = {
  vossenbroek: { name: "Gemeente Vossenbroek", port: 4738, right: true },
  kraaienbroek: { name: "Gemeente Kraaienbroek", port: 4739, right: false },
};

export type FormCriterion = "2.1.1" | "2.4.3" | "3.3.1" | "3.3.2" | "4.1.2";

export interface FormDefect {
  id: string;
  criterion: FormCriterion;
  page: number;
  whatNl: string;
  /** Experts can differ on this one: found or not, it does not count. */
  debatable?: true;
}

/** Only in the form of Kraaienbroek. */
export const FORM_DEFECTS: FormDefect[] = [
  { id: "3.3.2-verplicht", criterion: "3.3.2", page: 2, whatNl: "Het e-mailadres is verplicht en heeft geen sterretje, terwijl het formulier zegt dat verplichte velden er een hebben." },
  { id: "4.1.2-zonder-naam", criterion: "4.1.2", page: 2, whatNl: "Het veld voor het telefoonnummer heeft geen naam voor hulpsoftware." },
  { id: "3.3.2-datum", criterion: "3.3.2", page: 3, whatNl: "De datum moet als dd-mm-jjjj, en dat staat nergens." },
  { id: "3.3.2-vraag", criterion: "3.3.2", page: 4, whatNl: "Boven de keuzerondjes Ja en Nee staat geen vraag." },
  { id: "3.3.1-stil", criterion: "3.3.1", page: 5, whatNl: "Een aantal boven de 5000 wordt geweigerd zonder melding." },
  { id: "4.1.2-technische-naam", criterion: "4.1.2", page: 5, whatNl: "Het veld voor het aantal medewerkers heet voor hulpsoftware 'Tekst12'." },
  { id: "3.3.1-alleen-rood", criterion: "3.3.1", page: 6, whatNl: "Een eindtijd die te laat is, maakt het veld alleen rood." },
  { id: "2.4.3-tabvolgorde", criterion: "2.4.3", page: 7, whatNl: "Tab gaat van de straat naar de plaats onderaan en dan terug omhoog naar het huisnummer." },
  { id: "4.1.2-zonder-tag", criterion: "4.1.2", page: 8, whatNl: "Het e-mailadres van de reserve staat niet in de tags.", debatable: true },
  { id: "4.1.2-nagemaakt-vakje", criterion: "4.1.2", page: 9, whatNl: "Het vakje voor het akkoord is een knop met een plaatje: hulpsoftware hoort een knop en niet of het is aangekruist." },
  { id: "2.1.1-uitleg-bij-aanwijzen", criterion: "2.1.1", page: 10, whatNl: "De uitleg over geluid komt alleen als de muis op de knop staat." },
  { id: "3.3.2-label-in-veld", criterion: "3.3.2", page: 10, whatNl: "Wat er in het grote veld moet, staat alleen in het veld zelf en verdwijnt bij het invullen." },
  { id: "3.3.1-zegt-niet-wat", criterion: "3.3.1", page: 11, whatNl: "Bij een verkeerd rekeningnummer zegt het formulier alleen 'Fout.'" },
];

/** In both forms, and right: a finding on one of these is unjustified. */
export const FORM_RIGHT: { page: number; criterion: FormCriterion; whatNl: string }[] = [
  { page: 3, criterion: "3.3.2", whatNl: "De naam van het evenement is niet verplicht en heeft geen sterretje." },
  { page: 3, criterion: "3.3.1", whatNl: "De datum wordt gecontroleerd door het leesprogramma, dat zelf een melding geeft." },
  { page: 8, criterion: "2.4.3", whatNl: "Twee kolommen die Tab een voor een afloopt." },
  { page: 11, criterion: "4.1.2", whatNl: "Een verborgen veld zonder naam, waar niemand bij komt." },
  { page: 11, criterion: "4.1.2", whatNl: "De knop Versturen heeft alleen een opschrift: dat is zijn naam." },
  { page: 12, criterion: "2.1.1", whatNl: "Stippellijnen om op papier te ondertekenen: dat kan niemand op het scherm, ook niet met een muis." },
];
