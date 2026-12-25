/**
 * The cases of the trial with NVDA (validatie/nvda/README.md), chosen before the first reading. After it the keys of
 * four cases were mended; the README says which and why.
 *
 * Every case asks one thing: does somebody who listens get this fact? The answer comes from what was said, with one
 * pattern per source, because each has words of its own: NVDA speaks Dutch, the simulated reader uses the English names of
 * the standard, and the accessibility tree has roles and properties. `null` where a source cannot answer.
 * `key` is what the way the page was built leads one to expect on the site with defects and on its clean twin.
 */

export type Site = "defect" | "clean" | "proof";
export type Source = "nvda" | "simulated" | "tree";
export const SOURCES: Source[] = ["nvda", "simulated", "tree"];

/** Go to something with a key of browse mode, pressed again until what NVDA says matches. */
export interface Seek {
  key: string;
  until: RegExp;
}

export interface Case {
  id: string;
  /** The criterion the fact matters for; empty for a case about the reader itself. */
  criterion: string;
  factNl: string;
  path: string;
  /** What the way the page was built leads one to expect; a site that is left out is not measured. */
  key: Partial<Record<Site, boolean>>;
  fact: Record<Source, RegExp | null>;
  /** Read: the lines around the first line that matches `at`, as NVDA reads the page. The other sources are searched over the whole page. */
  read?: { at: RegExp; before?: number; after?: number };
  /** Act: what is said after the last key. */
  act?: {
    seek?: Seek[];
    /** The keys after finding it. With `each`, everything said during these keys counts too. */
    keys: string[];
    each?: boolean;
    /** The same action for the simulated reader, with real input on the page. Left out: that reader cannot follow it. */
    page?: { click?: string; type?: [string, string] };
  };
  /** Open the page as somebody who never chose about cookies, and listen from the moment it opens. */
  firstVisit?: boolean;
}

const THANKS = /Bedankt, uw bericht is verzonden/;
const NEWS = "/nieuws/nieuwe-fietsenstalling.html";
const message = (id: string, button: RegExp, key: boolean): Case => ({
  id: `melding-${id}`,
  criterion: "4.1.3",
  factNl: `De melding wordt vanzelf voorgelezen (${id.replace("-", " ")})`,
  path: "/meldingen.html",
  key: { proof: key },
  fact: { nvda: THANKS, simulated: THANKS, tree: null },
  act: { seek: [{ key: "b", until: button }], keys: ["enter"], page: { click: `[data-geval="${id}"]` } },
});

export const CASES: Case[] = [
  // Reading: names, roles and structure.
  { id: "keuzegroep", criterion: "1.3.1", factNl: "De keuzerondjes horen bij de vraag \"Waar gaat uw bericht over?\"", path: "/contact.html", key: { defect: false, clean: true }, fact: { nvda: /groepering/, simulated: /(group|fieldset), Waar gaat uw bericht over/, tree: /group "Waar gaat uw bericht over/ }, read: { at: /Waar gaat uw bericht over/, after: 2 } },
  { id: "vinkje", criterion: "4.1.2", factNl: "Er is een selectievakje om een kopie te krijgen", path: "/contact.html", key: { defect: false, clean: true }, fact: { nvda: /selectievakje/, simulated: /checkbox, Stuur mij/, tree: /checkbox "Stuur mij/ }, read: { at: /Stuur mij een kopie/, before: 1 } },
  { id: "plaatshouder", criterion: "3.3.2", factNl: "Het veld heet E-mailadres", path: "/contact.html", key: { defect: true, clean: true }, fact: { nvda: /E-mailadres/, simulated: /textbox, (placeholder )?E-mailadres/, tree: /textbox "E-mailadres/ }, act: { seek: [{ key: "e", until: /Naam/ }], keys: ["e"], each: true } },
  { id: "link-zonder-naam", criterion: "2.4.4", factNl: "De link naar Mastodon zegt waar hij heen gaat", path: "/contact.html", key: { defect: false, clean: true }, fact: { nvda: /mastodon/i, simulated: /link, [^|]*mastodon/i, tree: /link "[^"]*mastodon/i }, act: { keys: ["control+end", "shift+k", "shift+k", "shift+k"], each: true } },
  { id: "rol-logo", criterion: "4.1.2", factNl: "Het wapen in de voet is een afbeelding met de naam van de gemeente", path: "/contact.html", key: { defect: true, clean: true }, fact: { nvda: /afbeelding[^|]*Gemeente|Gemeente[^|]*afbeelding/, simulated: /image, Gemeente \w+/, tree: /(img|image) "Gemeente \w+"/ }, read: { at: /Naar boven/, before: 2 } },
  { id: "naar-boven", criterion: "2.1.1", factNl: "Naar boven is een link", path: "/contact.html", key: { defect: false, clean: true }, fact: { nvda: /link[^|]*Naar boven|Naar boven[^|]*link/, simulated: /link, Naar boven/, tree: /link "Naar boven"/ }, read: { at: /Naar boven/ } },
  { id: "zoekknop", criterion: "2.5.3", factNl: "De knop heet Zoeken, zoals erop staat", path: "/contact.html", key: { defect: false, clean: true }, fact: { nvda: /Zoeken/, simulated: /button, Zoeken/, tree: /button "Zoeken"/ }, act: { keys: ["b"], each: true } },
  { id: "foto-zonder-alt", criterion: "1.1.1", factNl: "Wat er op de foto staat", path: NEWS, key: { defect: false, clean: true }, fact: { nvda: /rij fietsen/, simulated: /rij fietsen/, tree: /rij fietsen/ }, read: { at: /12 mei 2026/, after: 1 } },
  { id: "vette-tussenkop", criterion: "1.3.1", factNl: "\"Wat verandert er voor u?\" is een kop", path: NEWS, key: { defect: false, clean: true }, fact: { nvda: /kop/, simulated: /heading, Wat verandert/, tree: /heading "Wat verandert/ }, read: { at: /Wat verandert er voor u/ } },
  { id: "opsomming", criterion: "1.3.1", factNl: "De drie regels zijn een lijst", path: NEWS, key: { defect: false, clean: true }, fact: { nvda: /lijst/, simulated: /list \| listitem[^|]*\| De stalling is elke dag/, tree: /listitem[^\n]*\n(ListMarker[^\n]*\n)?(StaticText[^\n]*\n)?[^\n]*De stalling is elke dag/ }, read: { at: /De stalling is elke dag open/, before: 1 } },
  { id: "engels-citaat", criterion: "3.1.2", factNl: "Het citaat wordt met een Engelse stem gelezen", path: NEWS, key: { defect: false, clean: true }, fact: { nvda: /<en/, simulated: null, tree: null }, read: { at: /This bicycle parking/ } },
  { id: "kadertitel", criterion: "4.1.2", factNl: "Het venster van de speler heeft een naam", path: NEWS, key: { defect: false, clean: true }, fact: { nvda: /Videospeler/, simulated: /Videospeler/, tree: /Videospeler/ }, read: { at: /In deze korte video vertelt/, after: 1 } },
  { id: "schuif", criterion: "4.1.2", factNl: "De hoogste prijs is een schuifregelaar", path: "/producten.html", key: { defect: false, clean: true }, fact: { nvda: /schuifregelaar/, simulated: /slider, Hoogste prijs/, tree: /slider "Hoogste prijs/ }, read: { at: /Hoogste prijs/, after: 1 } },
  { id: "productkaart", criterion: "4.1.2", factNl: "De kaart Paspoort is te bedienen", path: "/producten.html", key: { defect: false, clean: true }, fact: { nvda: /knop|klikbaar/, simulated: /button, Paspoort/, tree: /button "Paspoort"/ }, read: { at: /^(?!.*(6 producten|Zoek in)).*Paspoort/ } },
  { id: "tabbladen", criterion: "4.1.2", factNl: "Restafval is een tabblad en is gekozen", path: "/afval.html", key: { defect: false, clean: true }, fact: { nvda: /tab[^|]*geselecteerd|geselecteerd[^|]*tab/, simulated: /tab, Restafval[^|]*selected/, tree: /tab "Restafval"[^|]*selected=true/ }, read: { at: /^(?!.*halen).*Restafval/ } },
  { id: "uitklapper-dicht", criterion: "4.1.2", factNl: "Het antwoord is ingeklapt", path: "/veelgestelde-vragen.html", key: { defect: false, clean: true }, fact: { nvda: /samengevouwen/, simulated: /Hoe geef ik[^|]*not expanded/, tree: /"Hoe geef ik[^\n]*expanded=false/ }, read: { at: /Hoe geef ik een verhuizing door/ } },
  { id: "veld-met-fout", criterion: "3.3.1", factNl: "Het veld is fout ingevuld en wat er moet staan", path: "/meldingen.html", key: { proof: true }, fact: { nvda: /ongeldige invoer[^]*Vul een geldig|Vul een geldig[^]*ongeldige invoer/, simulated: /Vul een geldig[^|]*invalid/, tree: /invalid=true/ }, act: { keys: ["e"], each: true } },
  // Reading with keys.
  { id: "tabelkoppen", criterion: "1.3.1", factNl: "Bij een cel hoort de kop van de rij en van de kolom", path: "/openingstijden.html", key: { defect: false, clean: true }, fact: { nvda: /Milieustraat[^]*Dinsdag/, simulated: /columnheader[^]*rowheader/, tree: /columnheader[^]*rowheader/ }, act: { seek: [{ key: "t", until: /tabel/ }, { key: "downArrow", until: /Maandag/ }], keys: ["control+alt+rightArrow", "control+alt+rightArrow", "control+alt+downArrow"], each: true } },
  { id: "vragenlijst", criterion: "4.1.2", factNl: "Het eerste keuzerondje heet 1", path: "/veelgestelde-vragen.html", key: { defect: false, clean: true }, fact: { nvda: /keuzerondje[^]*\b1\b(?! is zeer)|\b1\b(?! is zeer)[^]*keuzerondje/, simulated: /radio, 1\b/, tree: /radio "1"/ }, act: { keys: ["r"], each: true } },
  // Acting: what is said by itself.
  { id: "uitklapper-open", criterion: "4.1.2", factNl: "Het antwoord is uitgeklapt", path: "/veelgestelde-vragen.html", key: { defect: false, clean: true }, fact: { nvda: /uitgevouwen/, simulated: null, tree: null }, act: { seek: [{ key: "b", until: /Hoe geef ik een verhuizing door/ }], keys: ["enter"] } },
  { id: "bedankt", criterion: "4.1.3", factNl: "Bedankt voor uw reactie, vanzelf", path: "/veelgestelde-vragen.html", key: { defect: false, clean: true }, fact: { nvda: /Bedankt voor uw reactie/, simulated: /Bedankt voor uw reactie/, tree: null }, act: { seek: [{ key: "b", until: /\bJa\b/ }], keys: ["enter"], page: { click: ".feedback button" } } },
  { id: "aantal-producten", criterion: "4.1.3", factNl: "Het aantal gevonden producten, vanzelf", path: "/producten.html", key: { defect: false, clean: true }, fact: { nvda: /1 product gevonden/, simulated: /1 product gevonden/, tree: null }, act: { seek: [{ key: "e", until: /Zoek in de producten/ }], keys: ["enter", ..."paspoort"], each: true, page: { type: ["#productfilter", "paspoort"] } } },
  { id: "aantal-afvalsoorten", criterion: "4.1.3", factNl: "Het aantal gevonden afvalsoorten, vanzelf", path: "/afval.html", key: { defect: true, clean: true }, fact: { nvda: /afvalsoort(en)? gevonden/, simulated: /afvalsoort(en)? gevonden/, tree: null }, act: { seek: [{ key: "e", until: /Waar moet het heen/ }], keys: ["enter", ..."glaz"], page: { type: ["#afvalzoeker", "glaz"] } } },
  { id: "formulier-leeg", criterion: "3.3.1", factNl: "Wat er mis is, na versturen met lege velden", path: "/contact.html", key: { defect: false, clean: true }, fact: { nvda: /Vul uw naam in/, simulated: /Vul uw naam in/, tree: null }, act: { seek: [{ key: "b", until: /Bericht versturen/ }], keys: ["enter"], page: { click: "#contactformulier button[type=submit]" } } },
  { id: "venster-open", criterion: "4.1.2", factNl: "Er opent een venster over het paspoort", path: "/producten.html", key: { defect: false, clean: true }, fact: { nvda: /Paspoort[^]*dialoogvenster|dialoogvenster[^]*Paspoort/, simulated: null, tree: null }, act: { seek: [{ key: "h", until: /Paspoort/ }], keys: ["enter"] } },
  { id: "chat-welkom", criterion: "4.1.3", factNl: "Het eerste bericht in de chat, vanzelf", path: "/producten.html", key: { defect: false, clean: true }, fact: { nvda: /Welkom bij de chat/, simulated: /Welkom bij de chat/, tree: null }, act: { seek: [{ key: "b", until: /Chat met ons/ }], keys: ["enter"], page: { click: ".chat-knop" } } },
  { id: "tab-wisselen", criterion: "4.1.2", factNl: "Papier is nu het gekozen tabblad", path: "/afval.html", key: { defect: false, clean: true }, fact: { nvda: /geselecteerd/, simulated: null, tree: null }, act: { seek: [{ key: "downArrow", until: /^(?!.*halen).*Restafval/ }, { key: "control+rightArrow", until: /Papier/ }], keys: ["enter"] } },
  { id: "skiplink", criterion: "2.4.1", factNl: "Na de skiplink leest NVDA verder bij de inhoud", path: "/producten.html", key: { defect: false, clean: true }, fact: { nvda: /Hier vindt u wat u bij de gemeente|Producten en diensten[^|]*kop|kop[^|]*Producten en diensten/, simulated: null, tree: null }, act: { keys: ["enter", "downArrow"], each: true } },
  { id: "cookievenster", criterion: "4.1.2", factNl: "De cookiemelding, bij het openen van de pagina", path: "/sitemap.html", key: { defect: false, clean: true }, fact: { nvda: /Cookies op deze website/, simulated: null, tree: null }, act: { keys: [] }, firstVisit: true },
  message("status-leeg", /Status die leeg/, true),
  message("alert-leeg", /Alert die leeg/, true),
  message("status-verborgen", /Status die verborgen/, true),
  message("alert-verborgen", /Alert die verborgen/, true),
  message("status-nieuw", /Status die nieuw/, true),
  message("alert-nieuw", /Alert die nieuw/, true),
  message("gewone-tekst", /Tekst zonder rol/, false),
];

/** The pages that are read from top to bottom, each on the sites that have it. */
export const PAGES: { path: string; sites: Site[] }[] = [...new Set(CASES.map((item) => item.path))].filter((path) => path !== "/sitemap.html").map((path) => ({ path, sites: path === "/meldingen.html" ? ["proof"] : ["defect", "clean"] }));
