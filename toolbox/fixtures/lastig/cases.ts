/**
 * The key of the sites with hard pages: per case a place that looks like a defect and meets the norm (Vennewaard), what
 * the norm says about it, and the same place done really wrong (Hollerwoude). Most cases come from findings on real
 * sites that turned out to be false (issues 971 to 982), built again without anything of those sites; the others are patterns
 * from the ARIA Authoring Practices and the WCAG techniques. build.ts makes the reference files from this list.
 * Nothing in this file is served, and whoever judges a run never reads it.
 */

export interface Wrong {
  /** Resolves on every listed page of Hollerwoude, in the page as loaded. */
  selector: string;
  wrongNl: string;
  /** What to do to see it; absent: directly after loading. */
  stateNl?: string;
  /** Other criteria the same defect touches; a finding there is no false one. */
  alsoCriteria?: string[];
  /** The address of the document that holds the defect; `selector` is then the link to it. */
  document?: string;
}

export interface HardCase {
  /** The criterion and a short name; also the name of the switch in the sources when there is a wrong counterpart. */
  id: string;
  criterion: string;
  /** Paths on both sites, or ["*"] for every page. */
  pages: string[];
  /** The place on Vennewaard. */
  selector: string;
  goodNl: string;
  /** Why this meets the criterion, with the source. */
  normNl: string;
  normUrl: string;
  /** Issues with findings on real sites that this case was built after. */
  issues: number[];
  /** Other criteria under which this good place was, or easily is, reported without reason. */
  notUnder?: string[];
  /** Null when the opposite is no place of its own; `noWrongNl` says why. */
  wrong: Wrong | null;
  noWrongNl?: string;
}

const UNDERSTANDING = "https://www.w3.org/WAI/WCAG22/Understanding/";
const TECHNIQUES = "https://www.w3.org/WAI/WCAG22/Techniques/";
const APG = "https://www.w3.org/WAI/ARIA/apg/patterns/";
const EVERY = ["*"];

export const CASES: HardCase[] = [
  // 1.1.1
  {
    id: "1.1.1-actiebeeld", criterion: "1.1.1", pages: ["/"], selector: 'img[src="/beeld/actie.png"]', issues: [979], notUnder: ["1.4.5"],
    goodNl: "Een campagnebeeld met een affiche heeft een leeg alt. Wat op de affiche staat, staat er direct onder als kop en tekst.",
    normNl: "Een beeld dat alleen herhaalt wat er als tekst naast staat, mag hulpsoftware overslaan (techniek H67).", normUrl: `${TECHNIQUES}html/H67`,
    wrong: { selector: 'img[src="/beeld/actie.png"]', wrongNl: "Wat er wanneer gebeurt, staat alleen op de affiche in het beeld, en het beeld heeft een leeg alt.", alsoCriteria: ["1.4.5"] },
  },
  {
    id: "1.1.1-gebiedskaart", criterion: "1.1.1", pages: ["/kaart.html"], selector: ".kaartbeeld", issues: [977],
    goodNl: "Een getekende kaart heeft een korte naam die verwijst naar de lijst eronder, met dezelfde plekken en hun ligging.",
    normNl: "Een kort alternatief dat zegt waar de volledige beschrijving staat, is genoeg (techniek G74).", normUrl: `${TECHNIQUES}general/G74`,
    wrong: { selector: ".kaartbeeld", wrongNl: "De kaart is verborgen voor hulpsoftware en de plekken staan nergens als tekst." },
  },
  {
    id: "1.1.1-ontwerptekening", criterion: "1.1.1", pages: ["/ontwerp.html"], selector: "#tekening", issues: [974],
    goodNl: "Een link naar een tekening als afbeelding staat in een figure. Het bijschrift beschrijft in zeven zinnen wat er op de tekening staat.",
    normNl: "Een beschrijving in tekst naast de niet-tekstuele content is een lang alternatief (techniek G74).", normUrl: `${TECHNIQUES}general/G74`,
    wrong: { selector: "#tekening", wrongNl: "Waar de delen op de tekening liggen, en dat er een bank, een hek en een trap zijn, staat nergens beschreven: het bijschrift noemt alleen de versie en de tabel alleen maten.", document: "/bestanden/vlonder.png" },
  },
  {
    id: "1.1.1-jaarverslag", criterion: "1.1.1", pages: ["/ontwerp.html"], selector: 'a[href="/bestanden/jaarverslag.pdf"]', issues: [982], notUnder: ["1.4.5"],
    goodNl: "Een pdf begint met een titelblad met twee woorden. Die staan gewoon in de tekstlaag; er staat geen afbeelding op de pagina.",
    normNl: "Echte tekst is geen niet-tekstuele content, ook als er weinig van is (begrip non-text content).", normUrl: `${UNDERSTANDING}non-text-content.html`,
    wrong: { selector: 'a[href="/bestanden/jaarverslag.pdf"]', wrongNl: "Beide pagina's van de pdf zijn een plaatje van tekst, zonder tekstlaag en zonder alternatief.", alsoCriteria: ["1.3.1", "1.4.5", "2.4.2", "3.1.1", "4.1.2"], document: "/bestanden/jaarverslag.pdf" },
  },
  {
    id: "1.1.1-spandoek", criterion: "1.1.1", pages: ["/nieuws/bosloop.html"], selector: "#loopfoto", issues: [976], notUnder: ["1.4.5"],
    goodNl: "Op de achtergrond van een foto van lopers hangt toevallig een spandoek met tekst. Het alt beschrijft de lopers en noemt het spandoek zonder de tekst.",
    normNl: "Het alternatief dient het doel van de foto. Tekst die daar niets aan toevoegt, hoeft er niet in (techniek G94).", normUrl: `${TECHNIQUES}general/G94`,
    wrong: { selector: "#loopfoto", wrongNl: 'De foto toont een bord met een zwemverbod en de reden daarvan. Het alt zegt alleen "Bord bij het water".', alsoCriteria: ["1.4.5"] },
  },
  // 1.2.2
  {
    id: "1.2.2-ondertitels", criterion: "1.2.2", pages: ["/nieuws/fietsenstalling.html"], selector: "iframe.speler", issues: [976], notUnder: ["1.2.1", "1.2.3", "1.2.5"],
    goodNl: "De speler van een andere partij toont de knop voor ondertitels pas als de film speelt, en haalt het bestand pas op na een klik op die knop.",
    normNl: "Ondertitels die de bezoeker kan aanzetten, voldoen (techniek G87).", normUrl: `${TECHNIQUES}general/G87`,
    wrong: { selector: "iframe.speler", wrongNl: "Dezelfde film heeft geen ondertitels, ook niet tijdens het afspelen.", stateNl: "Na een klik op Afspelen." },
  },
  // 1.3.1
  {
    id: "1.3.1-keuzevraag", criterion: "1.3.1", pages: ["/reserveren.html"], selector: ".vinkjes", issues: [973], notUnder: ["3.3.2"],
    goodNl: "Een groep aankruisvakjes heeft geen fieldset of legend. Elk vakje verwijst met aria-describedby naar de vraag erboven.",
    normNl: "Het verband met de vraag staat in de code bij elk veld. Het criterium schrijft geen fieldset voor (techniek ARIA1).", normUrl: `${TECHNIQUES}aria/ARIA1`,
    wrong: { selector: ".vinkjes", wrongNl: "De vraag boven de aankruisvakjes is in de code nergens met de vakjes verbonden.", alsoCriteria: ["3.3.2"] },
  },
  {
    id: "1.3.1-groepstitel", criterion: "1.3.1", pages: ["/reserveren.html"], selector: ".groepstitel", issues: [971],
    goodNl: "Een opschrift is opgemaakt met een div, en in die div staat een echte h3.",
    normNl: "De kop staat als kop in de code (techniek H42).", normUrl: `${TECHNIQUES}html/H42`,
    wrong: { selector: ".groepstitel", wrongNl: "Hetzelfde opschrift ziet eruit als een kop en is alleen een div." },
  },
  {
    id: "1.3.1-kenmerken", criterion: "1.3.1", pages: ["/ontwerp.html"], selector: "#kenmerken", issues: [981],
    goodNl: "Een tabel met twee kolommen, links een kenmerk en rechts de waarde, heeft geen kopcellen.",
    normNl: "De tabel is een lijst van paren: van links naar rechts gelezen staat elk kenmerk direct voor zijn waarde, zodat het verband blijft (begrip info and relationships). Bureaus oordelen hier niet allemaal hetzelfde over.", normUrl: `${UNDERSTANDING}info-and-relationships.html`,
    wrong: { selector: "#kenmerken", wrongNl: "Een gegevenstabel met vier kolommen en een rij met kolomnamen heeft geen kopcellen." },
  },
  // 1.3.3
  {
    id: "1.3.3-verwijzing", criterion: "1.3.3", pages: ["/ontwerp.html"], selector: "#verwijzing", issues: [976],
    goodNl: 'Een zin verwijst naar "de rechter link (zip-bestand)". Er is één link met "zip-bestand" in de naam.',
    normNl: "Een verwijzing naar een plek mag, als de zin het onderdeel ook op een andere manier noemt (techniek G96).", normUrl: `${TECHNIQUES}general/G96`,
    wrong: { selector: "#verwijzing", wrongNl: 'De zin noemt alleen "de rechter link", en geen van de links zegt dat het om de tekeningen gaat.', alsoCriteria: ["2.4.4"] },
  },
  // 1.4.x
  {
    id: "1.4.1-tekstlink", criterion: "1.4.1", pages: ["/nieuws/fietsenstalling.html"], selector: "p a.gelinkt", issues: [],
    goodNl: "Een link in een zin heeft geen streep, maar verschilt ten minste 3 op 1 in contrast van de tekst en krijgt een streep bij aanwijzen en bij focus.",
    normNl: "Dat verschil in contrast met een extra teken bij aanwijzen en focus is genoeg (techniek G183).", normUrl: `${TECHNIQUES}general/G183`,
    wrong: { selector: "p a.gelinkt", wrongNl: "De link heeft bijna dezelfde kleur als de tekst eromheen en geen ander teken." },
  },
  {
    id: "1.4.3-bewaren", criterion: "1.4.3", pages: ["/zoeken.html"], selector: "#bewaren", issues: [],
    goodNl: "Een knop met lichtgrijze tekst is uitgeschakeld.",
    normNl: "Tekst van een uitgeschakeld onderdeel valt onder de uitzondering (begrip contrast minimum, incidental).", normUrl: `${UNDERSTANDING}contrast-minimum.html`,
    wrong: { selector: "#bewaren", wrongNl: "Dezelfde lichtgrijze knop is gewoon te gebruiken, met een contrast van ongeveer 2,3 op 1." },
  },
  {
    id: "1.4.5-foto-met-tekst", criterion: "1.4.5", pages: ["/nieuws/bosloop.html"], selector: "#dankfoto", issues: [971],
    goodNl: "Op het hesje van een vrijwilliger op een foto staat een woord.",
    normNl: 'De definitie van "afbeelding van tekst" sluit tekst uit die deel is van een beeld met andere wezenlijke inhoud.', normUrl: "https://www.w3.org/TR/WCAG22/#dfn-images-of-text",
    wrong: { selector: "#dankfoto", wrongNl: "Een bedankje en een datum staan als plaatje van tekst op een effen vlak." },
  },
  {
    id: "1.4.10-vlak", criterion: "1.4.10", pages: ["/ontwerp.html"], selector: ".vlak", issues: [974],
    goodNl: "Op een smal scherm steekt een gekleurd vlak zonder inhoud buiten het venster, zodat de pagina een stukje opzij schuift.",
    normNl: "Alle inhoud is te lezen zonder opzij te scrollen; in de extra breedte staat niets (begrip reflow).", normUrl: `${UNDERSTANDING}reflow.html`,
    wrong: { selector: ".vlak p", wrongNl: "De tekst in het vlak is 520 pixels breed, dus op 320 pixels moet je voor elke regel opzij scrollen.", stateNl: "Bij een venster van 320 pixels breed." },
  },
  {
    id: "1.4.10-schuifmenu", criterion: "1.4.10", pages: EVERY, selector: "#menu", issues: [981], notUnder: ["2.4.11"],
    goodNl: "Het geopende menu is op een klein scherm hoger dan zijn vak en scrolt van boven naar beneden.",
    normNl: "Scrollen in één richting mag, dus de links verderop zijn te bereiken (begrip reflow).", normUrl: `${UNDERSTANDING}reflow.html`,
    wrong: { selector: "#menu", wrongNl: "Het vak kapt het menu af en scrolt niet met de muis of met aanraken: de onderste links zijn daarmee niet te bereiken.", stateNl: "Menu geopend bij 320 bij 256 pixels.", alsoCriteria: ["1.4.4", "2.4.11"] },
  },
  {
    id: "1.4.10-schuiftabel", criterion: "1.4.10", pages: ["/openingstijden.html"], selector: ".schuiftabel", issues: [], notUnder: ["2.1.1"],
    goodNl: "Een brede gegevenstabel met koppen in rijen en kolommen scrolt binnen een eigen vak dat focus kan krijgen en een naam heeft.",
    normNl: "Een gegevenstabel heeft twee richtingen nodig en valt onder de uitzondering (begrip reflow).", normUrl: `${UNDERSTANDING}reflow.html`,
    wrong: { selector: ".schuiftabel", wrongNl: "In hetzelfde vak staat gewone tekst van 720 pixels breed.", stateNl: "Bij een venster van 320 pixels breed." },
  },
  {
    id: "1.4.11-zoekvak", criterion: "1.4.11", pages: ["/zoeken.html"], selector: "#zoekterm", issues: [976, 981],
    goodNl: "Het zoekveld zelf heeft een bijna witte rand. Het vak eromheen heeft een rand van 1 pixel met ruim voldoende contrast.",
    normNl: "De grens die de bezoeker ziet telt, niet het element dat haar tekent (begrip non-text contrast).", normUrl: `${UNDERSTANDING}non-text-contrast.html`,
    wrong: { selector: "#zoekterm", wrongNl: "Ook de rand van het vak om het zoekveld is lichtgrijs op wit." },
  },
  {
    id: "1.4.13-toelichting", criterion: "1.4.13", pages: ["/openingstijden.html"], selector: ".term button", issues: [],
    goodNl: "Een toelichting verschijnt bij aanwijzen en bij focus, sluit met Escape en blijft staan als de muis erheen gaat.",
    normNl: "Dat zijn de drie voorwaarden van het criterium (ARIA Authoring Practices, tooltip).", normUrl: `${APG}tooltip/`,
    wrong: { selector: ".term button", wrongNl: "De toelichting sluit niet met Escape en verdwijnt als de muis erheen gaat.", stateNl: "Bij aanwijzen of focus op het woord bloktijd." },
  },
  // 2.1.x
  {
    id: "2.1.1-waas", criterion: "2.1.1", pages: ["/routes.html"], selector: "#waas", issues: [971, 973], notUnder: ["4.1.2"],
    goodNl: "Een klik op het donkere vlak achter een paneel sluit het paneel. Het vlak heeft geen rol; een knop Sluiten en Escape doen hetzelfde.",
    normNl: "De functie is met het toetsenbord te bedienen. Een extra manier met de muis hoeft dat niet zelf te zijn (begrip keyboard).", normUrl: `${UNDERSTANDING}keyboard.html`,
    wrong: { selector: "#waas", wrongNl: "Het paneel sluit alleen met een klik op het donkere vlak.", stateNl: "Na Kies een soort route.", alsoCriteria: ["2.1.2", "4.1.2"] },
  },
  {
    id: "2.1.1-tabbladen", criterion: "2.1.1", pages: ["/openingstijden.html"], selector: '[role="tablist"]', issues: [], notUnder: ["2.4.3"],
    goodNl: "Van twee tabbladen staat alleen het gekozen tabblad in de Tab-volgorde. De andere kiest de bezoeker met de pijltjestoetsen.",
    normNl: "Zo hoort een tablijst te werken (ARIA Authoring Practices, tabs).", normUrl: `${APG}tabs/`,
    wrong: { selector: '[role="tablist"]', wrongNl: "Het tweede tabblad staat niet in de Tab-volgorde en de pijltjestoetsen doen niets.", alsoCriteria: ["4.1.2"] },
  },
  {
    id: "2.1.1-vinkje", criterion: "2.1.1", pages: ["/zoeken.html"], selector: '.vinkje input', issues: [], notUnder: ["2.4.3", "2.4.7", "4.1.2"],
    goodNl: "Een aankruisvakje is doorzichtig en ligt over een getekend vakje, dat de keuze en de focus laat zien.",
    normNl: "Het echte aankruisvakje krijgt de focus en reageert op de spatiebalk (techniek H91).", normUrl: `${TECHNIQUES}html/H91`,
    wrong: { selector: '.vinkje input', wrongNl: "Het echte aankruisvakje is weg met display: none, dus het toetsenbord komt er niet.", alsoCriteria: ["4.1.2", "2.4.7"] },
  },
  {
    id: "2.1.2-lagenkiezer", criterion: "2.1.2", pages: ["/kaart.html"], selector: "#lagen", issues: [977],
    goodNl: "Tab blijft rondgaan door de lagen van de kaart. Shift en Tab gaat eruit, Escape gaat verder, en de tekst erboven zegt dat.",
    normNl: "Er is geen val als het toetsenbord eruit kan en de bezoeker te horen krijgt hoe, als dat niet met gewone toetsen gaat (techniek G21).", normUrl: `${TECHNIQUES}general/G21`,
    wrong: { selector: "#lagen", wrongNl: "Tab en Shift met Tab gaan allebei rond door de lagen, Escape doet niets en de rest van de pagina is niet te bereiken.", alsoCriteria: ["2.1.1", "2.4.3"] },
  },
  {
    id: "2.1.4-wisselend", criterion: "2.1.4", pages: ["/"], selector: "#wissel-tekst", issues: [], notUnder: ["2.2.2"],
    goodNl: "Een tekst wisselt elke vier seconden vanzelf, met een knop om dat te stoppen. De pagina heeft geen sneltoetsen.",
    normNl: "Wat vanzelf verandert, komt niet door een toets. Voor 2.2.2 is de knop genoeg (techniek G186).", normUrl: `${TECHNIQUES}general/G186`,
    wrong: { selector: "#wissel-tekst", wrongNl: "Naast de wisselende tekst opent de letter m het menu, overal op de pagina en zonder dat dat uit kan.", stateNl: "Na het indrukken van de letter m." },
  },
  {
    id: "2.1.4-speler", criterion: "2.1.4", pages: ["/nieuws/fietsenstalling.html"], selector: "iframe.speler", issues: [973],
    goodNl: "De speler heeft de sneltoetsen k en m. Die werken alleen als de focus in de speler staat.",
    normNl: "Alleen actief bij focus is een van de drie uitwegen van het criterium (begrip character key shortcuts).", normUrl: `${UNDERSTANDING}character-key-shortcuts.html`,
    wrong: null, noWrongNl: "De foute tegenhanger is de sneltoets op de startpagina (2.1.4-wisselend).",
  },
  // 2.4.x
  {
    id: "2.4.1-springlink", criterion: "2.4.1", pages: EVERY, selector: '.springen a[href="#inhoud"]', issues: [977, 981],
    goodNl: "De springlink wijst naar een vak zonder tabindex dat geen focus krijgt. De volgende Tab staat op het kruimelpad daarin, voorbij de kop en het menu.",
    normNl: "De link brengt de bezoeker voorbij het herhaalde blok. Het doel hoeft zelf geen focus te krijgen (techniek G1).", normUrl: `${TECHNIQUES}general/G1`,
    wrong: { selector: '.springen a[href="#inhoud"]', wrongNl: "Het doel van de springlink bestaat niet, en de pagina heeft ook geen main." },
  },
  {
    id: "2.4.1-tweede-springlink", criterion: "2.4.1", pages: ["/404.html"], selector: '.springen a[href="#skipheader"]', issues: [981],
    goodNl: "De foutpagina heeft twee springlinks: de eerste gaat naar het menu, de tweede naar de inhoud.",
    normNl: "Een van de links slaat het herhaalde blok over (techniek G124).", normUrl: `${TECHNIQUES}general/G124`,
    wrong: { selector: '.springen a[href="#skipheader"]', wrongNl: "Alleen de link naar het menu werkt. Het doel van de link naar de inhoud bestaat niet." },
  },
  {
    id: "2.4.3-melding", criterion: "2.4.3", pages: EVERY, selector: "#melding button", issues: [976], notUnder: ["2.4.7"],
    goodNl: "Na het sluiten van de cookiemelding heeft geen element focus. De melding stond bovenaan, dus de volgende Tab staat op het eerste onderdeel van de pagina.",
    normNl: "De volgorde blijft logisch: de bezoeker gaat verder waar de melding stond (begrip focus order).", normUrl: `${UNDERSTANDING}focus-order.html`,
    wrong: { selector: "#melding button", wrongNl: "Na het sluiten van de cookiemelding springt de focus naar de voettekst, voorbij de hele pagina.", stateNl: "Na een klik op Begrepen." },
  },
  {
    id: "2.4.3-filterpaneel", criterion: "2.4.3", pages: ["/routes.html"], selector: "#filterknop", issues: [973],
    goodNl: "Een knop opent een paneel dat er in de code direct na staat. De focus blijft op de knop en gaat met Tab het paneel in.",
    normNl: "Knop, paneel, rest van de pagina is een logische volgorde (techniek C27; ARIA Authoring Practices, disclosure).", normUrl: `${APG}disclosure/`,
    wrong: { selector: "#filterknop", wrongNl: "Het paneel verschijnt op het scherm direct onder de knop en staat in de code helemaal onderaan de inhoud. Na het openen gaat de focus eerst langs de twee links onder de lijst.", stateNl: "Na Kies een soort route.", alsoCriteria: ["1.3.2", "2.4.11"] },
  },
  {
    id: "2.4.3-kolomraster", criterion: "2.4.3", pages: ["/routes.html"], selector: "#routes", issues: [976], notUnder: ["1.3.2"],
    goodNl: "Zes losse tegels in een raster worden kolom voor kolom doorlopen, eerst fietsen en dan wandelen.",
    normNl: "Kolom voor kolom is een voorspelbare volgorde die de betekenis bewaart (begrip focus order).", normUrl: `${UNDERSTANDING}focus-order.html`,
    wrong: { selector: "#routes", wrongNl: "Tabindex 1 tot en met 6 laat de focus kriskras door de tegels gaan, nog voor de kop van de pagina." },
  },
  {
    id: "2.4.4-meer-informatie", criterion: "2.4.4", pages: ["/routes.html"], selector: "a.meer", issues: [973],
    goodNl: 'Twee links heten "Meer informatie". Elk staat in een lijst onder een lijstitem met de vraag waar hij over gaat.',
    normNl: "Het bovenliggende lijstitem geeft de link zijn doel (techniek H81).", normUrl: `${TECHNIQUES}html/H81`,
    wrong: { selector: "a.meer", wrongNl: "Dezelfde twee links staan los onder elkaar, zonder zin, lijst of kop die zegt waar elk heen gaat." },
  },
  {
    id: "2.4.7-springlink", criterion: "2.4.7", pages: EVERY, selector: ".springen a", issues: [981],
    goodNl: "De springlink schuift bij focus in een halve seconde in beeld.",
    normNl: "Na de overgang is de focus gewoon te zien; het criterium vraagt niet dat het direct is (begrip focus visible).", normUrl: `${UNDERSTANDING}focus-visible.html`,
    wrong: { selector: ".springen a", wrongNl: "De springlink blijft buiten beeld als hij focus heeft.", stateNl: "Na de eerste Tab.", alsoCriteria: ["2.4.3"] },
  },
  {
    id: "2.4.7-nieuwskaart", criterion: "2.4.7", pages: ["/"], selector: ".nieuwskaart a", issues: [981], notUnder: ["1.4.11"],
    goodNl: "De link in een kaart heeft zelf geen rand bij focus. De kaart krijgt een zwarte schaduw en een stippellijn, en de linktekst een streep.",
    normNl: "Hoe de focus te zien is, is vrij (begrip focus visible).", normUrl: `${UNDERSTANDING}focus-visible.html`,
    wrong: { selector: ".nieuwskaart a", wrongNl: "Aan de link en aan de kaart verandert niets als de link focus heeft." },
  },
  {
    id: "2.4.7-keuzelijst", criterion: "2.4.7", pages: ["/reserveren.html"], selector: "#plek", issues: [973, 979], notUnder: ["2.4.3"],
    goodNl: "Het invoerveld van een keuzelijst is 0 bij 0 pixels en doorzichtig. Het zichtbare vak eromheen krijgt bij focus een stippellijn van 2 pixels.",
    normNl: "De bezoeker ziet welk onderdeel de focus heeft (begrip focus visible).", normUrl: `${UNDERSTANDING}focus-visible.html`,
    wrong: { selector: "#plek", wrongNl: "Aan de keuzelijst is niets te zien als ze focus heeft.", alsoCriteria: ["2.4.3"] },
  },
  {
    id: "2.4.7-uitlegknop", criterion: "2.4.7", pages: ["/reserveren.html"], selector: ".uitlegknop", issues: [973], notUnder: ["2.4.3", "2.5.8"],
    goodNl: "Een knop is zelf 0 bij 0 pixels. Het vraagteken erin is 28 bij 28 pixels en krijgt bij focus een blauwe rand.",
    normNl: "De bezoeker ziet welk onderdeel de focus heeft (begrip focus visible).", normUrl: `${UNDERSTANDING}focus-visible.html`,
    wrong: { selector: ".uitlegknop", wrongNl: "Aan het vraagteken verandert niets als de knop focus heeft.", alsoCriteria: ["2.4.3"] },
  },
  {
    id: "2.4.7-afspeelknop", criterion: "2.4.7", pages: ["/nieuws/fietsenstalling.html"], selector: "iframe.speler", issues: [971],
    goodNl: "De speler staat onder de vouw. Bij Tab scrolt de pagina hem in beeld, en de knop krijgt een ring aan de binnenkant.",
    normNl: "Een schaduw als ring is een gewone focusaanduiding (techniek C40).", normUrl: `${TECHNIQUES}css/C40`,
    wrong: { selector: "iframe.speler", wrongNl: "De knoppen in de speler tonen geen focus." },
  },
  {
    id: "2.4.11-plakkop", criterion: "2.4.11", pages: ["/veelgesteld.html"], selector: ".vraag a", issues: [977],
    goodNl: "De kop blijft bovenaan staan en de pagina scrolt vloeiend. Door scroll-padding komt een link met focus altijd onder de kop vandaan.",
    normNl: "Als het scrollen klaar is, is het onderdeel met focus te zien (techniek C43).", normUrl: `${TECHNIQUES}css/C43`,
    wrong: { selector: ".vraag a", wrongNl: "Zonder scroll-padding verdwijnt een link helemaal achter de vaste kop als je met Shift en Tab terugloopt.", stateNl: "Met Shift en Tab omhoog.", alsoCriteria: ["2.4.7"] },
  },
  // 2.5.x
  {
    id: "2.5.2-voorbeeld", criterion: "2.5.2", pages: ["/reserveren.html"], selector: "#voorbeeld", issues: [973],
    goodNl: "Wie van het veld met het e-mailadres naar de knop ernaast klikt, ziet bij het indrukken een melding. Die komt van het verlaten van het veld, ook met Tab.",
    normNl: "De knop zelf doet pas iets bij het loslaten (begrip pointer cancellation).", normUrl: `${UNDERSTANDING}pointer-cancellation.html`,
    wrong: { selector: "#voorbeeld", wrongNl: "De knop toont het voorbeeld al bij het indrukken, en loslaten naast de knop houdt dat niet tegen.", stateNl: "Bij het indrukken van Toon een voorbeeld.", alsoCriteria: ["2.1.1"] },
  },
  {
    id: "2.5.3-zoekknop", criterion: "2.5.3", pages: ["/zoeken.html"], selector: "#zoekknop", issues: [],
    goodNl: 'Op de knop staat "Zoeken" en de toegankelijke naam is "Zoeken op deze website".',
    normNl: "De naam begint met de zichtbare tekst (techniek G208).", normUrl: `${TECHNIQUES}general/G208`,
    wrong: { selector: "#zoekknop", wrongNl: 'Op de knop staat "Zoeken" en de toegankelijke naam is "Opdracht geven".' },
  },
  {
    id: "2.5.8-stappen", criterion: "2.5.8", pages: ["/veelgesteld.html"], selector: "#lopende-tekst", issues: [],
    goodNl: "Drie links in een zin zijn lager dan 24 pixels en staan dicht bij elkaar.",
    normNl: "Een doel in een zin valt onder de uitzondering (begrip target size minimum, inline).", normUrl: `${UNDERSTANDING}target-size-minimum.html`,
    wrong: { selector: ".stap a", wrongNl: "Twee links van 16 bij 16 pixels staan los naast elkaar, met 2 pixels ertussen, en een andere weg naar die berichten staat er op de pagina niet." },
  },
  {
    id: "2.5.8-verborgen-bericht", criterion: "2.5.8", pages: ["/veelgesteld.html"], selector: ".verborgen-bericht button", issues: [982], notUnder: ["4.1.2"],
    goodNl: "Twee knopjes van 14 bij 14 pixels staan in een bericht dat helemaal doorzichtig is en geen klikken aanneemt.",
    normNl: "Wat niemand kan zien of aanraken, is geen doel (definitie van target).", normUrl: "https://www.w3.org/TR/WCAG22/#dfn-targets",
    wrong: null, noWrongNl: "De foute tegenhanger is de rij kleine links op dezelfde pagina (2.5.8-stappen).",
  },
  // 3.x
  {
    id: "3.1.1-engels", criterion: "3.1.1", pages: ["/visitors.html"], selector: 'main[lang="en"]', issues: [979], notUnder: ["3.1.2"],
    goodNl: 'Een Engelse pagina op een Nederlandse site heeft lang="nl" op html en lang="en" op main. Kop, menu en voettekst zijn Nederlands.',
    normNl: "De taal van elk stuk tekst staat goed in de code (technieken H57 en H58).", normUrl: `${TECHNIQUES}html/H58`,
    wrong: null, noWrongNl: "De foute tegenhanger staat op een andere pagina (3.1.1-taal-van-de-pagina).",
  },
  {
    id: "3.1.1-taal-van-de-pagina", criterion: "3.1.1", pages: ["/openingstijden.html"], selector: "html", issues: [979],
    goodNl: 'Een Nederlandse pagina met lang="nl"; ernaast staat de Engelse pagina uit 3.1.1-engels.',
    normNl: "De taal van de pagina klopt (techniek H57).", normUrl: `${TECHNIQUES}html/H57`,
    wrong: { selector: "html", wrongNl: 'De pagina is Nederlands en heeft lang="en".' , alsoCriteria: ["3.1.2"] },
  },
  {
    id: "3.1.2-voorlezen", criterion: "3.1.2", pages: ["/nieuws/fietsenstalling.html"], selector: ".voorlees", issues: [973], notUnder: ["2.4.4", "2.4.7", "3.3.1", "4.1.2"],
    goodNl: "Een voorleesdienst haalt haar teksten op met een POST. Komt die niet door, zoals in een onderzoek dat niets verstuurt, dan toont ze een Engelse melding. Een bezoeker ziet Nederlands.",
    normNl: "Het criterium gaat over de tekst die de bezoeker krijgt. De melding komt door het tegenhouden van het verzoek (begrip language of parts).", normUrl: `${UNDERSTANDING}language-of-parts.html`,
    wrong: { selector: ".voorlees button", wrongNl: "De knop heeft voor elke bezoeker een Engelse tekst, zonder lang." },
  },
  {
    id: "3.1.2-leenwoorden", criterion: "3.1.2", pages: ["/nieuws/bosloop.html"], selector: "#internationaal", issues: [],
    goodNl: "Een Nederlandse zin bevat Engelse leenwoorden en de naam van een Engelse winkel.",
    normNl: "Eigennamen en woorden die bij de taal eromheen zijn gaan horen, zijn uitgezonderd (tekst van het criterium).", normUrl: `${UNDERSTANDING}language-of-parts.html`,
    wrong: { selector: "#internationaal", wrongNl: "Een hele alinea is Engels en heeft geen lang." },
  },
  {
    id: "3.2.2-volgorde", criterion: "3.2.2", pages: ["/zoeken.html"], selector: "#volgorde", issues: [],
    goodNl: "Een keuzelijst verandert niets. Pas de knop Toepassen laadt de pagina opnieuw.",
    normNl: "Een knop om de keuze door te voeren voorkomt een onverwachte verandering (techniek G80).", normUrl: `${TECHNIQUES}general/G80`,
    wrong: { selector: "#volgorde", wrongNl: "Elke keuze in de lijst laadt meteen een andere pagina, zonder waarschuwing.", stateNl: "Na een andere keuze in Volgorde." },
  },
  {
    id: "3.3.1-foutregel", criterion: "3.3.1", pages: ["/reserveren.html"], selector: "#reservering", issues: [], notUnder: ["4.1.3"],
    goodNl: "Na versturen gaat de focus naar een overzicht met de meldingen als links. Bij elk veld staat dezelfde melding, gekoppeld aan het veld. Geen van beide is een live-regio.",
    normNl: "De fout staat in tekst bij het veld, en de focus gaat naar het overzicht (technieken G83 en G139).", normUrl: `${TECHNIQUES}general/G139`,
    wrong: { selector: "#reservering", wrongNl: "Een veld met een fout krijgt alleen een rode rand; geen tekst zegt wat er mis is.", stateNl: "Na Bekijk het overzicht met lege velden.", alsoCriteria: ["1.4.1", "3.3.3", "4.1.3"] },
  },
  // 4.1.x
  {
    id: "4.1.2-uitklapmenu", criterion: "4.1.2", pages: EVERY, selector: "#menuknop", issues: [971], notUnder: ["1.3.1"],
    goodNl: "Een knop klapt een lijst met links uit. De lijst heeft geen rol menu, en op de knop staat een overbodig aria-haspopup.",
    normNl: "Navigatie die uitklapt is een knop met aria-expanded en een lijst, geen menu (ARIA Authoring Practices, disclosure navigation).", normUrl: `${APG}disclosure/examples/disclosure-navigation/`,
    wrong: { selector: "#menuknop", wrongNl: "De knop zegt niet of het menu open of dicht is." },
  },
  {
    id: "4.1.2-doelanker", criterion: "4.1.2", pages: ["/openingstijden.html"], selector: "h2 > a[id]", issues: [971], notUnder: ["2.1.1"],
    goodNl: "Ankers zonder href in de koppen zijn alleen het doel van een link. Ze doen niets bij een klik.",
    normNl: "Een a zonder href is geen bedieningselement en heeft geen rol nodig (HTML in ARIA; tekst van het criterium).", normUrl: `${UNDERSTANDING}name-role-value.html`,
    wrong: { selector: "a#feestdagen-knop", wrongNl: "Een a zonder href toont bij een klik de feestdagen, zonder rol en zonder dat het toetsenbord erbij kan.", alsoCriteria: ["2.1.1"] },
  },
  {
    id: "4.1.3-filter", criterion: "4.1.3", pages: ["/routes.html"], selector: "#filterpaneel", issues: [976],
    goodNl: "Een filter verbergt tegels en toont geen bericht over het resultaat.",
    normNl: "Het criterium vraagt alleen dat een bericht dat er is, wordt gemeld. Een bericht toevoegen is geen eis (begrip status messages).", normUrl: `${UNDERSTANDING}status-messages.html`,
    wrong: { selector: "#routes-aantal", wrongNl: 'De tekst "3 routes gevonden" verschijnt zonder live-regio.', stateNl: "Na het aanvinken van een soort route." },
  },
];

/** The cases that have a wrong counterpart on Hollerwoude. */
export const wrongCases = (): (HardCase & { wrong: Wrong })[] => CASES.filter((entry): entry is HardCase & { wrong: Wrong } => entry.wrong !== null);
