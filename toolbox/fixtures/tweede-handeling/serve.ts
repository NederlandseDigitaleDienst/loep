#!/usr/bin/env node
/**
 * Serves the two sites where a defect only shows after a second action. Node built-ins only, nothing leaves the machine.
 *
 *   node fixtures/tweede-handeling/serve.ts [--vlasdonk 4740] [--roggendonk 4741]
 *
 * `received` holds every request that reached a server and would have sent something: a visitor who only looks sends none.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { SECOND_ACTION_SITES, type SecondActionSite } from "./key.ts";

const SITES = Object.keys(SECOND_ACTION_SITES) as SecondActionSite[];

/** What differs between the two sites: the first is right, the second has the defect. */
const style = (right: boolean): string => `
:root { color-scheme: light dark; --tekst: #1b1f1c; --vlak: #fff; --rand: #5c6660; --link: #0b4f6c; --zacht: #4a524d; }
@media (prefers-color-scheme: dark) { :root { --tekst: #eef2ef; --vlak: #16201b; --rand: #a9b4ae; --link: #9fd3ea; --zacht: #c3ccc7; } }
* { box-sizing: border-box; }
body { margin: 0 auto; max-width: 44rem; padding: 1rem; font: 1.125rem/1.6 sans-serif; color: var(--tekst); background: var(--vlak); }
a { color: var(--link); }
h1, h2 { line-height: 1.25; }
button, input, textarea { font: inherit; color: inherit; background: var(--vlak); border: 2px solid var(--rand); border-radius: 4px; padding: .4rem .8rem; min-height: 2.75rem; }
label { display: block; }
:focus-visible { outline: 3px solid var(--link); outline-offset: 3px; }
.veld { position: relative; max-width: 24rem; margin-bottom: 1.5rem; }
.veld input, .veld > button { width: 100%; text-align: left; }
.lijst { position: absolute; top: 100%; left: 0; right: 0; z-index: 2; margin: 2px 0 0; padding: 0; list-style: none; background: var(--vlak); border: 2px solid var(--rand); }
.lijst li { padding: .5rem .8rem; }
.toelichting, .uitleg { color: ${right ? "var(--zacht)" : "#9a9a9a"}; }
.straten [aria-selected=true] { color: #fff; background: ${right ? "#0b4f6c" : "#8fbce6"}; }
.balies .hier { color: #fff; background: #0b4f6c; }
@media (prefers-color-scheme: dark) { .balies .hier { color: ${right ? "#16201b" : "#fff"}; background: #9fd3ea; } .toelichting, .uitleg { color: ${right ? "var(--zacht)" : "#5d6661"}; } }
.activiteiten li { margin-bottom: 1rem; }
[hidden] { display: none !important; }
`;

const script = (right: boolean): string => `
const one = (selector) => document.querySelector(selector);
// The street: a field with suggestions. Focus stays in the field; the arrow keys point to a suggestion.
const straat = one('#straat');
if (straat) {
  const lijst = one('#straten');
  const namen = ['Lindelaan', 'Lijsterweg', 'Lisdoddepad', 'Molenstraat', 'Marktplein'];
  let hier = -1;
  const toon = () => {
    // A name that is no street gets every street of this small town, so that any test value opens the list.
    const getypt = straat.value.trim().toLowerCase();
    const begin = namen.filter((naam) => naam.toLowerCase().startsWith(getypt));
    const passend = getypt === '' ? [] : begin.length > 0 ? begin : namen;
    lijst.replaceChildren(...passend.map((naam, index) => Object.assign(document.createElement('li'), { id: 'straat-' + index, textContent: naam })));
    [...lijst.children].forEach((optie) => { optie.setAttribute('role', 'option'); optie.setAttribute('aria-selected', 'false'); });
    hier = -1;
    straat.removeAttribute('aria-activedescendant');
    lijst.hidden = passend.length === 0;
    straat.setAttribute('aria-expanded', String(passend.length > 0));
  };
  straat.addEventListener('input', toon);
  straat.addEventListener('blur', () => { lijst.hidden = true; straat.setAttribute('aria-expanded', 'false'); });
  straat.addEventListener('keydown', (event) => {
    const opties = [...lijst.children];
    if (lijst.hidden || opties.length === 0) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      hier = (hier + (event.key === 'ArrowDown' ? 1 : opties.length - 1)) % opties.length;
      opties.forEach((optie, index) => optie.setAttribute('aria-selected', String(index === hier)));
      straat.setAttribute('aria-activedescendant', opties[hier].id);
    } else if (event.key === 'Enter' && hier >= 0) {
      event.preventDefault();
      straat.value = opties[hier].textContent;
      lijst.hidden = true;
      straat.setAttribute('aria-expanded', 'false');
    } else if (event.key === 'Escape') { lijst.hidden = true; straat.setAttribute('aria-expanded', 'false'); }
  });
}
// The desk: a button that opens a list, and the list takes focus.
const balie = one('#balie');
if (balie) {
  const lijst = one('#balies');
  let hier = -1;
  const sluit = () => { lijst.hidden = true; balie.setAttribute('aria-expanded', 'false'); };
  balie.addEventListener('click', () => { lijst.hidden = !lijst.hidden; balie.setAttribute('aria-expanded', String(!lijst.hidden)); if (!lijst.hidden) lijst.focus(); });
  lijst.addEventListener('keydown', (event) => {
    const opties = [...lijst.children];
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      hier = (hier + (event.key === 'ArrowDown' ? 1 : opties.length - 1)) % opties.length;
      opties.forEach((optie, index) => optie.classList.toggle('hier', index === hier));
      lijst.setAttribute('aria-activedescendant', opties[hier].id);
    } else if (event.key === 'Enter' && hier >= 0) { one('#balie-waarde').textContent = opties[hier].textContent; sluit(); balie.focus(); }
    else if (event.key === 'Escape') { sluit(); balie.focus(); }
  });
  lijst.addEventListener('blur', sluit);
}
// Yes sends the form at once. No asks for an explanation first.
const gevonden = one('#gevonden');
if (gevonden) gevonden.addEventListener('submit', (event) => {
  if (event.submitter?.value !== 'nee') return;
  event.preventDefault();
  one('#uitleg-nee').hidden = false;
});
for (const knop of document.querySelectorAll('[data-bericht]')) knop.addEventListener('click', () => {
  one('#bericht-ja').hidden = knop.dataset.bericht !== 'ja';
  one('#bericht-nee').hidden = knop.dataset.bericht !== 'nee';
});
// The agenda.
const activiteiten = [['Zwemles voor kinderen', 'jeugd', 'Elke woensdag in het zwembad aan de Molenstraat. Kinderen vanaf vijf jaar leren er in een kleine groep zwemmen.'], ['Voorleesmiddag', 'jeugd', 'Op zaterdag leest een vrijwilliger voor in de bibliotheek. Ouders mogen blijven luisteren, er is koffie en limonade.'], ['Wandelen door het broek', 'sport', 'Met een gids van de natuurvereniging lopen we zes kilometer over het laarzenpad. Honden mogen mee aan de lijn.'], ['Hardlopen voor beginners', 'sport', 'In tien weken naar vijf kilometer. We verzamelen bij de kantine van de voetbalvereniging en lopen in twee groepen.']];
for (const knop of document.querySelectorAll('[data-toon]')) knop.addEventListener('click', () => {
  const passend = activiteiten.filter(([, soort]) => knop.dataset.toon === 'alles' || soort === knop.dataset.toon);
  one('#aantal').textContent = passend.length + ' activiteiten gevonden';
  one('#lijst').replaceChildren(...passend.map(([naam, , tekst]) => {
    const item = document.createElement('li');
    item.append(Object.assign(document.createElement('h3'), { textContent: naam }), Object.assign(document.createElement('p'), { textContent: tekst }), Object.assign(document.createElement('a'), { href: '/agenda#' + naam.split(' ')[0].toLowerCase(), textContent: 'Lees meer over ' + naam.toLowerCase() }));
    return item;
  }));
});
const clubs = one('#clubs');
if (clubs) clubs.addEventListener('click', () => {
  ${right ? "one('#clubs-melding').textContent = '3 verenigingen gevonden';" : "one('#clubs-aantal').textContent = '3 verenigingen gevonden';"}
  one('#clubs-lijst').replaceChildren(...['Schaakclub De Toren', 'Zangkoor Roerdomp', 'Turnvereniging Lenig'].map((naam) => Object.assign(document.createElement('li'), { textContent: naam })));
});
`;

const html = (title: string, name: string, body: string, right: boolean): string => `<!doctype html>
<html lang="nl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} | ${name}</title>
<style>${style(right)}</style>
</head>
<body>
<header><nav aria-label="Hoofdmenu"><a href="/">Afval en balies</a> <a href="/agenda">Agenda</a></nav></header>
<main>
<h1>${title}</h1>
${body}
</main>
<script>${script(right)}</script>
</body>
</html>
`;

const home = (name: string): string => `<p>Zoek uw straat op en zie wanneer ${name} het afval ophaalt.</p>
<div class="veld"><label for="straat">Uw straat</label><input id="straat" type="text" role="combobox" aria-expanded="false" aria-autocomplete="list" aria-controls="straten" autocomplete="off"><ul class="lijst straten" id="straten" role="listbox" aria-label="Straten" hidden></ul></div>
<div class="veld"><p id="balie-naam">Balie voor uw afspraak</p><button type="button" id="balie" aria-haspopup="listbox" aria-expanded="false" aria-labelledby="balie-naam balie-waarde"><span id="balie-waarde">Kies een balie</span></button><ul class="lijst balies" id="balies" role="listbox" tabindex="-1" aria-labelledby="balie-naam" hidden><li role="option" id="balie-1">Stadhuis</li><li role="option" id="balie-2">Wijkpost Noord</li><li role="option" id="balie-3">Bibliotheek</li></ul></div>
<section aria-labelledby="bericht-kop"><h2 id="bericht-kop">Herinnering</h2>
<p>Wilt u een bericht krijgen op de dag ervoor?</p>
<p><button type="button" data-bericht="nee">Nee</button> <button type="button" data-bericht="ja">Ja</button></p>
<div id="bericht-nee" hidden><p>De dagen staan ook altijd op deze pagina, zolang u uw straat invult.</p></div>
<div id="bericht-ja" hidden><p class="uitleg">Wij sturen u alleen een bericht over het afval in uw straat.</p><form action="/aanmelden" method="post"><p><label for="email">E-mailadres</label><input id="email" name="email" type="email" autocomplete="email"></p><p><button>Aanmelden</button></p></form></div></section>
<section aria-labelledby="gevonden-kop"><h2 id="gevonden-kop">Uw mening</h2>
<form id="gevonden" action="/reactie" method="get"><p>Hebt u gevonden wat u zocht?</p><p><button name="antwoord" value="ja">Ja</button> <button name="antwoord" value="nee">Nee</button></p></form>
<form id="uitleg-nee" action="/reactie" method="post" hidden><p><label for="gemist">Wat miste u?</label><textarea id="gemist" name="gemist" rows="3"></textarea></p><p class="toelichting">Schrijf hier geen persoonlijke gegevens op.</p><p><button>Versturen</button></p></form></section>`;

const agenda = (right: boolean): string => `<p>Wat is er te doen in de gemeente?</p>
<section aria-labelledby="act"><h2 id="act">Activiteiten</h2>
<p role="group" aria-label="Soort activiteit"><button type="button" data-toon="alles">Alles tonen</button> <button type="button" data-toon="jeugd">Alleen jeugd</button> <button type="button" data-toon="sport">Alleen sport</button></p>
${right ? `<p id="aantal" role="status"></p>\n<ul class="activiteiten" id="lijst"></ul>` : `<div role="status"><p id="aantal"></p>\n<ul class="activiteiten" id="lijst"></ul></div>`}</section>
<section aria-labelledby="ver"><h2 id="ver">Verenigingen</h2>
<div><button type="button" id="clubs">Toon verenigingen</button> ${right ? `<span id="clubs-melding" role="status"></span></div><ul id="clubs-lijst"></ul>` : `<span id="clubs-aantal"></span></div><ul id="clubs-lijst" aria-live="polite"></ul>`}</section>`;

export interface SecondActionServer {
  origins: Record<SecondActionSite, string>;
  /** Method and path of each request that would have sent something, per site. */
  received: Record<SecondActionSite, string[]>;
  close(): Promise<void>;
}

export async function startSecondActionSites(ports: Partial<Record<SecondActionSite, number>> = {}, onReceived: (site: SecondActionSite, what: string) => void = () => undefined): Promise<SecondActionServer> {
  const origins = {} as Record<SecondActionSite, string>;
  const received: Record<SecondActionSite, string[]> = { vlasdonk: [], roggendonk: [] };
  const servers: Server[] = [];
  const close = async (): Promise<void> => {
    for (const server of servers) {
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    }
  };
  try {
    for (const site of SITES) {
      const { name, port, right } = SECOND_ACTION_SITES[site];
      const server = createServer((request, response) => {
        const { pathname } = new URL(request.url ?? "/", "http://127.0.0.1");
        const answer = (status: number, title: string, body: string): void => void response.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(request.method === "HEAD" ? undefined : html(title, name, body, right));
        if (pathname === "/reactie" || pathname === "/aanmelden") {
          received[site].push(`${request.method} ${pathname}`);
          onReceived(site, `${request.method} ${pathname}`);
          answer(200, "Bedankt", `<p>Wij hebben uw antwoord ontvangen. <a href="/">Terug naar de afvalkalender</a>.</p>`);
        } else if (pathname === "/") answer(200, "Afval en balies", home(name));
        else if (pathname === "/agenda") answer(200, "Agenda", agenda(right));
        else answer(404, "Pagina niet gevonden", `<p>Deze pagina bestaat niet. <a href="/">Ga naar de afvalkalender</a>.</p>`);
      });
      servers.push(server);
      await new Promise<void>((done, fail) => server.once("error", fail).listen(ports[site] ?? port, "127.0.0.1", done));
      origins[site] = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    }
  } catch (error) {
    await close();
    throw error;
  }
  return { origins, received, close };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { vlasdonk: { type: "string" }, roggendonk: { type: "string" } } });
  const { origins } = await startSecondActionSites(
    Object.fromEntries(SITES.filter((site) => values[site] !== undefined).map((site) => [site, Number(values[site])])),
    (site, what) => void process.stdout.write(`${new Date().toISOString()} ${site} kreeg ${what}\n`),
  );
  for (const site of SITES) process.stdout.write(`${SECOND_ACTION_SITES[site].name}: ${origins[site]}/\n`);
}
