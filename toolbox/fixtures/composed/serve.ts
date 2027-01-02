#!/usr/bin/env node
/**
 * Serves the two sites with composed parts. Node built-ins only, nothing leaves the machine.
 *
 *   node fixtures/composed/serve.ts [--elzenrade 4745] [--wilgenhoek 4746]
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { COMPOSED_SITES, type ComposedSite } from "./key.ts";

const SITES = Object.keys(COMPOSED_SITES) as ComposedSite[];

const STYLE = `
body { margin: 0 auto; max-width: 48rem; padding: 1rem; font: 1.125rem/1.6 sans-serif; color: #1b1f1c; background: #fff; }
a { color: #0b4f6c; } nav ul { display: flex; gap: 1.5rem; padding: 0; list-style: none; }
button { font: inherit; min-height: 2.75rem; min-width: 2.75rem; padding: .25rem .75rem; color: #0b4f6c; background: #fff; border: 2px solid #0b4f6c; border-radius: .25rem; }
:focus-visible { outline: 3px solid #b3261e; outline-offset: 3px; }
.vlak { padding: .5rem 1rem; border-left: 4px solid #0b4f6c; }
.kaart { position: relative; height: 15rem; margin: 1rem 0; perspective: 60rem; }
.draai { position: absolute; inset: 0; transform-style: preserve-3d; }
.kaart.om .draai { transform: rotateY(180deg); }
.kant { position: absolute; inset: 0; padding: 1rem; background: #eef4f1; backface-visibility: hidden; }
.achter { transform: rotateY(180deg); }
.band { display: flex; gap: 1rem; margin: 0; padding: 0; overflow: hidden; list-style: none; }
.band > li { flex: 0 0 100%; box-sizing: border-box; padding: 1rem; background: #eef4f1; }
.knoppen { display: flex; gap: .5rem; margin-top: .5rem; }
.stip[data-aan] { color: #fff; background: #0b4f6c; }
.streep { width: 2rem; height: .5rem; background: #767676; } .streep.aan { background: #0b4f6c; }
`;

interface PageText {
  title: string;
  body: string;
  script: string;
}

/** What differs between the sites is chosen with `right`; the words, the look and the rest of the code are the same. */
function pages(right: boolean): Record<string, PageText> {
  const pick = (good: string, wrong: string): string => (right ? good : wrong);
  const copy = `<button type="button" class="kopie"${pick(' aria-label="Kopieer het adres"', "")}><svg aria-hidden="true" width="20" height="20" viewBox="0 0 20 20"><path fill="currentColor" d="M6 2h10v12h-2V4H6zM3 6h9v12H3z"/></svg></button>`;
  const slide = (title: string, text: string, href: string): string => `<li><h3>${title}</h3><p>${text}</p><p><a href="${href}">Lees meer over ${title.toLowerCase()}</a></p>${copy}</li>`;
  return {
    "/": {
      title: "Woning zoeken",
      body: `<p>Zoek een sociale huurwoning in onze gemeente. U ziet hieronder hoeveel woningen er vrij zijn.</p>
<section><h2>Kiezen</h2><button type="button" id="filters">${pick("Filters openen", "Filters")}</button><div id="filtervlak" class="vlak" hidden><p>Toon alleen woningen met een lift.</p></div></section>
<section id="buurten"><h2>Waar u wilt wonen</h2><div id="buurtvlak"></div></section>
<section><h2>Hulp</h2><button type="button" id="hulp">Hulp bij zoeken</button><div id="hulpvlak" class="vlak" hidden><p>Bel ons op werkdagen tussen 9 en 17 uur.</p><button type="button" id="hulp-dicht">Sluiten</button></div></section>
<h2>Vrije woningen</h2><p>Er zijn nu 14 woningen vrij in de wijk Noord en 6 in de wijk Zuid. Elke maandag komen er nieuwe bij.</p>`,
      script: `const el = (id) => document.getElementById(id);
el("filters").onclick = () => { const open = el("filtervlak").hidden; el("filtervlak").hidden = !open; el("filters").textContent = open ? "${pick("Filters sluiten", "Sluiten")}" : "${pick("Filters openen", "Filters")}"; };
const draw = (open) => { el("buurtvlak").innerHTML = '<button type="button"${pick(" aria-expanded=\"' + open + '\"", "")}>' + (open ? "${pick("Buurten", "Sluiten")}" : "Buurten") + "</button>" + (open ? '<div class="vlak"><p>De wijk Noord ligt bij het station, de wijk Zuid bij het bos.</p></div>' : ""); el("buurtvlak").firstChild.onclick = () => { draw(!open); el("buurtvlak").firstChild.focus(); }; };
draw(false);
el("hulp").onclick = () => { el("hulpvlak").hidden = false; el("hulp-dicht").focus(); };
el("hulp-dicht").onclick = () => { el("hulpvlak").hidden = true; el("hulp").focus(); };`,
    },
    "/afval": {
      title: "Afval scheiden",
      body: `<p>Scheidt u uw afval goed, dan betaalt u minder. Wij halen het afval op vaste dagen op. Zet de container voor half acht aan de weg.</p>
<section><h2>Ophaaldagen</h2><div class="kaart" id="kaart"><div class="draai"><div class="kant voor"><h3>Restafval</h3><p>Grijze container</p></div><div class="kant achter"${pick(' style="visibility: hidden"', "")}><p>Wij halen restafval om de week op dinsdag op.</p></div></div></div><button type="button" id="draaiknop"${pick(' aria-expanded="false"', "")}>Draai de kaart</button></section>
<section><h2>Plastic en blik</h2><p>Plastic, blik en pak gaan in de oranje container.</p><uitleg-blok></uitleg-blok></section>
<h2>Grof afval</h2><p>Grof afval brengt u zelf naar de milieustraat. Neem een bewijs van uw adres mee, want alleen inwoners mogen er gratis terecht.</p>`,
      script: `const kaart = document.getElementById("kaart"); const knop = document.getElementById("draaiknop");
knop.onclick = () => { const om = kaart.classList.toggle("om"); ${pick('kaart.querySelector(".achter").style.visibility = om ? "visible" : "hidden"; knop.setAttribute("aria-expanded", String(om));', "")} };
customElements.define("uitleg-blok", class extends HTMLElement { connectedCallback() { const root = this.attachShadow({ mode: "open" });
root.innerHTML = '<style>button{font:inherit;min-height:2.75rem;color:#0b4f6c;background:#fff;border:2px solid #0b4f6c;border-radius:.25rem}button:focus-visible{outline:3px solid #b3261e;outline-offset:3px}div{max-height:0;overflow:hidden}div.open{max-height:12rem}</style><button type="button"${pick(' aria-expanded="false"', "")}>Wat is pmd?</button><div><p>Pmd staat voor plastic, metaal en drinkpakken.</p></div>';
const button = root.querySelector("button"); button.onclick = () => { const open = root.querySelector("div").classList.toggle("open"); ${pick('button.setAttribute("aria-expanded", String(open));', "")} }; } });`,
    },
    "/nieuws": {
      title: "Nieuws",
      body: `<p>Het laatste nieuws van de gemeente.</p>
<section><h2>Uitgelicht</h2><div class="carrousel" role="region"${pick(' aria-label="Uitgelicht nieuws"', "")}><ul class="band" id="band">${slide("Nieuwe brug", "De brug over de beek gaat in mei open.", "/")}${slide("Zwembad dicht", "Het zwembad is in maart dicht voor onderhoud.", "/afval")}${slide("Markt verhuist", "De markt staat vanaf april op het plein.", "/")}</ul>
<div class="knoppen"><button type="button" id="terug" aria-label="Vorige bericht"><svg aria-hidden="true" width="12" height="16" viewBox="0 0 12 16"><path fill="currentColor" d="M10 0v16L0 8z"/></svg></button><button type="button" id="verder" class="volgende"${pick(' aria-label="Volgende bericht"', "")}><svg aria-hidden="true" width="12" height="16" viewBox="0 0 12 16"><path fill="currentColor" d="M2 0v16l10-8z"/></svg></button>${[1, 2, 3].map((n) => `<button type="button" class="stip" aria-label="Bericht ${n}"${n === 1 ? ` data-aan${pick(' aria-current="true"', "")}` : ""}>${n}</button>`).join("")}</div></div><p role="status" id="gekopieerd"></p></section>
<section><h2>Uit de wijken</h2><div id="wijken"><div><p>In Noord komt een speeltuin.</p></div><div hidden><p>In Zuid komt een fietspad.</p></div></div><div class="knoppen"><button type="button" id="wijk-terug">Vorige wijk</button><button type="button" id="wijk-verder">Volgende wijk</button></div><div class="knoppen" aria-hidden="true"><span class="streep aan"></span><span class="streep"></span></div></section>
<h2>Nieuwsbrief</h2><p>De nieuwsbrief ligt elke maand in de bibliotheek en in het gemeentehuis. U kunt hem gratis meenemen.</p>`,
      script: `const band = document.getElementById("band"); const stippen = [...document.querySelectorAll(".stip")]; let nu = 0;
const toon = (n) => { nu = (n + 3) % 3; band.scrollTo({ left: band.children[nu].offsetLeft - band.children[0].offsetLeft }); [...band.children].forEach((kaart, i) => { kaart.inert = i !== nu; }); stippen.forEach((stip, i) => { stip.toggleAttribute("data-aan", i === nu); ${pick('i === nu ? stip.setAttribute("aria-current", "true") : stip.removeAttribute("aria-current");', "")} }); };
document.getElementById("terug").onclick = () => toon(nu - 1); document.getElementById("verder").onclick = () => toon(nu + 1); stippen.forEach((stip, i) => { stip.onclick = () => toon(i); }); toon(0);
const wissel = () => { for (const wijk of document.getElementById("wijken").children) wijk.hidden = !wijk.hidden; for (const streep of document.querySelectorAll(".streep")) streep.classList.toggle("aan"); };
document.getElementById("wijk-terug").onclick = wissel; document.getElementById("wijk-verder").onclick = wissel;
for (const knop of document.querySelectorAll(".kopie")) knop.onclick = () => { document.getElementById("gekopieerd").textContent = "Het adres is gekopieerd."; };`,
    },
  };
}

const html = ({ title, body, script }: PageText, name: string): string => `<!doctype html>
<html lang="nl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} | ${name}</title>
<style>${STYLE}</style>
</head>
<body>
<header><p>${name}</p><nav aria-label="Hoofdmenu"><ul><li><a href="/">Woning zoeken</a></li><li><a href="/afval">Afval scheiden</a></li><li><a href="/nieuws">Nieuws</a></li></ul></nav></header>
<main>
<h1>${title}</h1>
${body}
</main>
<script>${script}</script>
</body>
</html>
`;

export interface ComposedServer {
  origins: Record<ComposedSite, string>;
  close(): Promise<void>;
}

export async function startComposedSites(ports: Partial<Record<ComposedSite, number>> = {}): Promise<ComposedServer> {
  const origins = {} as Record<ComposedSite, string>;
  const servers: Server[] = [];
  const close = async (): Promise<void> => {
    for (const server of servers) {
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    }
  };
  try {
    for (const site of SITES) {
      const { name, port, right } = COMPOSED_SITES[site];
      const found = new Map(Object.entries(pages(right)).map(([path, page]) => [path, html(page, name)]));
      const missing = html({ title: "Pagina niet gevonden", body: `<p>Deze pagina bestaat niet. Ga naar een van de pagina's in het menu.</p>`, script: "" }, name);
      const server = createServer((request, response) => {
        const body = found.get(new URL(request.url ?? "/", "http://127.0.0.1").pathname);
        if (request.method !== "GET" && request.method !== "HEAD") response.writeHead(405, { "content-type": "text/plain; charset=utf-8" }).end("Alleen lezen.");
        else response.writeHead(body ? 200 : 404, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(request.method === "HEAD" ? undefined : (body ?? missing));
      });
      servers.push(server);
      await new Promise<void>((done, fail) => server.once("error", fail).listen(ports[site] ?? port, "127.0.0.1", done));
      origins[site] = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    }
  } catch (error) {
    await close();
    throw error;
  }
  return { origins, close };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { elzenrade: { type: "string" }, wilgenhoek: { type: "string" } } });
  const { origins } = await startComposedSites(Object.fromEntries(SITES.filter((site) => values[site] !== undefined).map((site) => [site, Number(values[site])])));
  for (const site of SITES) process.stdout.write(`${COMPOSED_SITES[site].name}: ${origins[site]}/\n`);
}
