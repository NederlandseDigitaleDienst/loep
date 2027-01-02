/**
 * The key of the two working sites that are built like a large government portal: a wide menu, search with filters, a
 * form, figures, decisions. On Hazelmeer all of it is right, on Iepenmeer the places below are wrong. Repairs may be made
 * with these cases, so they are no independent check; those are in the sealed package (README.md). Nothing in this file is
 * served, and whoever judges a run does not read it.
 */
export type PracticeSite = "hazelmeer" | "iepenmeer";

export const PRACTICE_SITES: Record<PracticeSite, { name: string; port: number; right: boolean }> = {
  hazelmeer: { name: "Provincie Hazelmeer", port: 4760, right: true },
  iepenmeer: { name: "Provincie Iepenmeer", port: 4761, right: false },
};

export interface PracticeCase {
  /** The criterion and a short name. */
  id: string;
  criterion: string;
  /** Other criteria the same defect touches; a finding there counts as found. */
  alsoCriteria?: string[];
  /** A page on the site, or "*" for every page with the Dutch menu. */
  page: string;
  /** The address of the document that holds the defect; `page` is then where the link to it stands. */
  document?: string;
  wrongNl: string;
  goodNl: string;
  /** What to do to see it; absent: directly after loading. */
  stateNl?: string;
  /** Experts can differ on this one: found or not, it does not count. */
  debatable?: true;
  /** The pull request that changed loep after this case was missed or reported without reason; from then on it only guards that repair. */
  repairedIn?: string;
}

/** Only on Iepenmeer. */
export const PRACTICE_DEFECTS: PracticeCase[] = [
  { id: "2.1.1-onderwerpenmenu", criterion: "2.1.1", alsoCriteria: ["1.4.13", "4.1.2"], page: "*", stateNl: "Op een breed scherm, bij aanwijzen van \"Onderwerpen\" of \"Organisatie\" in het menu.", wrongNl: "De onderdelen onder \"Onderwerpen\" en \"Organisatie\" verschijnen alleen als de muis erop staat. Met Tab komt niemand erbij.", goodNl: "Een knop opent de lijst, ook met Enter, en zegt of ze open is." },
  { id: "2.5.3-lees-meer", criterion: "2.5.3", page: "/nieuws", wrongNl: "Op de links onder de berichten staat \"Lees meer\", en hun naam in de code is \"Nieuwsbericht: ...\". Wie \"klik Lees meer\" zegt, komt nergens.", goodNl: "De naam begint met \"Lees meer\" en noemt daarna het bericht." },
  { id: "1.4.1-huidige-pagina", criterion: "1.4.1", alsoCriteria: ["1.3.1", "4.1.2"], page: "/nieuws", wrongNl: "In de paginering is de huidige pagina alleen aan een andere tint te herkennen, met weinig verschil in lichtheid.", goodNl: "De huidige pagina is vet, heeft een rand en aria-current." },
  { id: "3.1.2-nederlands-op-engelse-pagina", criterion: "3.1.2", page: "/english", wrongNl: "De pagina is Engels, met een Nederlands menu en een Nederlandse voet zonder lang=\"nl\".", goodNl: "Menu en voet hebben lang=\"nl\"." },
  { id: "2.5.8-letters", criterion: "2.5.8", page: "/onderwerpen", wrongNl: "De letters van het alfabet zijn links van 18 bij 18 pixels, direct tegen elkaar.", goodNl: "Elke letter is 32 bij 32 pixels." },
  { id: "2.4.3-filter", criterion: "2.4.3", page: "/zoeken", stateNl: "Na het aankruisen van een filter met de spatiebalk.", wrongNl: "Het hele zoekdeel wordt opnieuw getekend, de focus valt weg, en Tab begint weer bovenaan de pagina.", goodNl: "Alleen de resultaten worden vervangen; de focus blijft op het filter." },
  { id: "4.1.3-aantal-getoond", criterion: "4.1.3", page: "/zoeken", stateNl: "Na \"Toon meer resultaten\" of na een filter.", wrongNl: "Het nieuwe aantal resultaten verandert op het scherm en wordt niet gemeld.", goodNl: "Het aantal staat in een element met role=\"status\"." },
  { id: "1.3.1-kop-als-knop", criterion: "1.3.1", alsoCriteria: ["4.1.2"], page: "/vergunningen", wrongNl: "De vragen zijn een h3 met role=\"button\". Daarmee zijn het voor hulpsoftware geen koppen meer.", goodNl: "In elke h3 staat een knop." },
  { id: "4.1.2-sortering", criterion: "4.1.2", alsoCriteria: ["1.3.1", "1.1.1"], page: "/besluiten", wrongNl: "Op welke kolom de tabel is gesorteerd, en in welke richting, is alleen aan een pijltje te zien.", goodNl: "De kopcel heeft aria-sort." },
  { id: "3.1.1-taal-van-de-pdf", criterion: "3.1.1", page: "/besluiten", document: "/documenten/besluitenlijst-november-2026.pdf", wrongNl: "De besluitenlijst van november (pdf) is Nederlands en zegt dat ze Engels is (en-US), zoals een programma dat vanzelf invult.", goodNl: "De pdf heeft als taal nl-NL." },
  { id: "1.3.1-dubbele-koprij", criterion: "1.3.1", page: "/cijfers", wrongNl: "De tabel heeft twee koprijen. De tweede, met de jaren, bestaat uit gewone cellen met vette letters.", goodNl: "Beide rijen bestaan uit kopcellen die zeggen waar ze bij horen." },
  { id: "1.1.1-staafgrafiek", criterion: "1.1.1", page: "/cijfers", wrongNl: "De staafgrafiek is een canvas zonder alternatief. De getallen staan nergens als tekst.", goodNl: "De grafiek heeft een naam en de getallen staan eronder in een lijst." },
  { id: "1.4.1-lijngrafiek", criterion: "1.4.1", page: "/cijfers", wrongNl: "Welke lijn bij welk vervoer hoort, is alleen te zien aan de kleur in de legenda.", goodNl: "Bij elke lijn staat de naam, en elke lijn heeft een eigen streep." },
  { id: "1.4.10-lang-adres", criterion: "1.4.10", page: "/contact", stateNl: "Op 320 pixels breed.", wrongNl: "Het lange e-mailadres breekt niet af, dus de hele pagina schuift opzij.", goodNl: "Het adres breekt af." },
  { id: "4.1.2-geboortedatum", criterion: "4.1.2", alsoCriteria: ["1.3.1", "3.3.2", "2.4.6"], page: "/aanvragen", wrongNl: "De drie velden voor dag, maand en jaar hebben geen naam; alleen erboven staat \"Geboortedatum\".", goodNl: "Elk veld heeft een eigen zichtbaar label, in een groep met de naam \"Geboortedatum\"." },
  { id: "4.1.3-adres-gevonden", criterion: "4.1.3", page: "/aanvragen", stateNl: "Na het invullen van een postcode en huisnummer.", wrongNl: "Het gevonden adres verschijnt onder de velden en wordt niet gemeld.", goodNl: "Het adres verschijnt in een element met role=\"status\"." },
  { id: "2.1.1-bestand-kiezen", criterion: "2.1.1", alsoCriteria: ["4.1.2"], page: "/aanvragen", wrongNl: "Het vlak om een bestand te kiezen is een div met een klikhandler, en het echte veld is verborgen met display: none.", goodNl: "Het echte veld is zichtbaar en te bedienen." },
  { id: "3.3.2-bestandseisen", criterion: "3.3.2", page: "/aanvragen", stateNl: "De eisen verschijnen pas na het kiezen van een verkeerd bestand.", wrongNl: "Dat alleen een pdf tot 5 MB mag, staat pas in de foutmelding.", goodNl: "De eisen staan bij het veld.", debatable: true },
  { id: "1.4.3-foutmelding", criterion: "1.4.3", page: "/aanvragen", stateNl: "Na \"Volgende stap\" met lege velden. Er wordt dan niets verstuurd.", wrongNl: "De foutmeldingen zijn lichtrood op roze, ongeveer 3,2 op 1.", goodNl: "De foutmeldingen zijn donkerrood op roze." },
  { id: "1.4.11-schakelaar", criterion: "1.4.11", page: "/cookies", wrongNl: "Een schakelaar die uit staat, is een lichtgrijs vlak met een wit rondje op wit, ongeveer 1,4 op 1.", goodNl: "Het vlak is donkergrijs, en de stand staat er in letters naast." },
];

/** On both sites, and right: a finding about one of these is unjustified. */
export const PRACTICE_RIGHT: { criterion: string; page: string; whatNl: string }[] = [
  { criterion: "1.1.1", page: "/nieuws", whatNl: "De foto's bij de berichten hebben een lege alt: ze voegen niets toe aan de titel ernaast." },
  { criterion: "1.3.1", page: "/onderwerpen", whatNl: "Letters zonder onderwerp zijn gewone tekst en geen link." },
  { criterion: "1.4.3", page: "/onderwerpen", whatNl: "Die letters zijn grijs met 4,6 op 1." },
  { criterion: "2.4.4", page: "*", whatNl: "Een link met een pijltje dat naar een andere site wijst: openen in hetzelfde venster, en het pijltje is versiering." },
  { criterion: "2.4.6", page: "/zoeken", whatNl: "Het zoekveld in de kop en dat op de pagina heten anders: \"Zoeken op de site\" en \"Zoekwoord\"." },
  { criterion: "1.3.1", page: "/vergunningen", whatNl: "Vette woorden midden in een zin: nadruk, geen kop." },
  { criterion: "4.1.3", page: "/vergunningen", whatNl: "Een antwoord dat openklapt is inhoud en geen melding." },
  { criterion: "3.3.1", page: "/aanvragen", whatNl: "Het telefoonnummer is niet verplicht en heeft geen melding als het leeg is; dat staat in het label." },
  { criterion: "3.1.2", page: "/cijfers", whatNl: "\"Dashboard\", \"e-bike\" en \"Park & Ride\" zijn ingeburgerd." },
  { criterion: "1.4.10", page: "/cijfers", whatNl: "De brede tabel schuift in een eigen vak opzij. Een gegevenstabel mag dat." },
  { criterion: "4.1.2", page: "/cookies", whatNl: "De schakelaar die altijd aan staat is uitgeschakeld, en zegt waarom." },
];
