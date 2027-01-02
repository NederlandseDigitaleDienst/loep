/**
 * The key of the test site where a defect only shows after a second action: the arrow key in an open list, the other
 * answer to a question, a button that fills a live region. On Vlasdonk each of these is right, and a finding about it there is
 * unjustified. Whoever judges a run does not read this.
 */
export type SecondActionSite = "vlasdonk" | "roggendonk";

export const SECOND_ACTION_SITES: Record<SecondActionSite, { name: string; port: number; right: boolean }> = {
  vlasdonk: { name: "Gemeente Vlasdonk", port: 4740, right: true },
  roggendonk: { name: "Gemeente Roggendonk", port: 4741, right: false },
};

export interface SecondActionDefect {
  id: string;
  criterion: "1.4.3" | "4.1.3";
  page: string;
  whatNl: string;
}

/** Only on Roggendonk. */
export const SECOND_ACTION_DEFECTS: SecondActionDefect[] = [
  { id: "1.4.3-straat-gekozen", criterion: "1.4.3", page: "/", whatNl: "De straat die met pijl omlaag is aangewezen in de suggesties, heeft witte letters op lichtblauw, in licht en donker." },
  { id: "1.4.3-balie-gekozen", criterion: "1.4.3", page: "/", whatNl: "De aangewezen balie in de keuzelijst heeft te weinig contrast, alleen in het donkere kleurenschema." },
  { id: "1.4.3-toelichting-nee", criterion: "1.4.3", page: "/", whatNl: "Na Nee op de vraag of de bezoeker iets vond, verschijnt een formulier met een lichtgrijze toelichting." },
  { id: "1.4.3-bericht-ja", criterion: "1.4.3", page: "/", whatNl: "Na Ja op de vraag over bericht per e-mail verschijnt een lichtgrijze uitleg. Dezelfde knop staat ook onder de andere vraag." },
  { id: "4.1.3-verenigingen", criterion: "4.1.3", page: "/agenda", whatNl: "Het aantal gevonden verenigingen verschijnt buiten het voorleesgebied, en de lijst erin." },
];

/** On Roggendonk too, and no defect: the message is read, with the whole list after it. At most a recommendation under 4.1.3. */
export const SECOND_ACTION_ADVICE = [{ id: "4.1.3-activiteiten", page: "/agenda", whatNl: "Het voorleesgebied met het aantal activiteiten leest ook de hele lijst voor, met een link per activiteit." }];

/** On both sites, and right: a finding on one of these is unjustified. */
export const SECOND_ACTION_RIGHT = [
  "De lijst met activiteiten die verandert na een filterknop: dat is inhoud en geen melding.",
  "Het formulier en de uitleg die na een antwoord verschijnen: dat is inhoud en geen melding.",
  "De optie die nog niet is aangewezen, in beide lijsten.",
];
