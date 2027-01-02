/**
 * The pages of the two working sites. Words, look and size are the same on both; what differs is chosen with `right`, and
 * each of those places has a case in key.ts.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PRACTICE_SITES, type PracticeSite } from "./key.ts";
import { style } from "./look.ts";
import type { PortalFile } from "./sealed.ts";

interface PageText {
  title: string;
  /** The way from the start page, without the page itself. */
  trail?: [string, string][];
  lang?: "en";
  body: string;
  script?: string;
}

const SUBJECTS: { slug: string; title: string; text: string[] }[] = [
  { slug: "bodem", title: "Bodem en grondwater", text: ["De provincie let op de kwaliteit van de bodem. Wie grond wil verzetten, meldt dat vooraf. Dat geldt ook voor een kelder of een vijver die dieper is dan drie meter.", "Is de grond vervuild, dan maakt de eigenaar een plan om haar schoon te maken. Een bureau dat daarvoor erkend is, doet het onderzoek. De kosten hangen af van de plek en van wat er in de grond zit.", "Grondwater oppompen mag tot tien kubieke meter per uur zonder vergunning. Boeren en bedrijven die meer nodig hebben, vragen die aan."] },
  { slug: "natuur", title: "Natuur en landschap", text: ["In onze provincie liggen zeven natuurgebieden. Samen zijn ze ongeveer twaalfduizend hectare groot. De meeste zijn het hele jaar open voor wandelaars.", "Van half maart tot half juli broeden er vogels in het gras. Honden moeten dan aan de lijn. In het Rietveen is een deel van de paden in die maanden dicht.", "Wilt u een bos kappen of een sloot dempen, dan heeft u toestemming nodig. Vaak moet u ergens anders nieuwe bomen planten."] },
  { slug: "verkeer", title: "Verkeer en wegen", text: ["Wij onderhouden 480 kilometer weg, 310 kilometer fietspad en 92 bruggen. Overdag werken we zo min mogelijk aan drukke wegen.", "Ziet u een gat in de weg of een kapotte lamp langs een provinciale weg, meld het dan. Gevaarlijke plekken zetten we binnen een dag af.", "Voor een uitrit op een provinciale weg vraagt u een vergunning aan. Dat geldt ook als u een bestaande uitrit breder maakt."] },
];

const NEWS = [
  ["brug-oudekerk", "Brug bij Oudekerk twee nachten dicht", "12 november 2026", "Monteurs vervangen de motoren. Het verkeer rijdt om via de Kanaalweg."],
  ["bomen-n418", "Nieuwe bomen langs de N418", "5 november 2026", "Wij planten deze winter 340 iepen en lindes tussen de dorpen."],
  ["daken-van-asbest", "Subsidie voor daken van asbest stopt", "29 oktober 2026", "Aanvragen kan nog tot en met 31 december."],
  ["vroege-bussen", "Meer bussen in de vroege ochtend", "20 oktober 2026", "Vanaf december rijdt lijn 84 al om half zes."],
] as const;

const RESULTS: { title: string; kind: string; text: string }[] = Array.from({ length: 24 }, (_, index) => {
  const subject = ["Grondwater oppompen", "Kappen van bomen", "Uitrit aanleggen", "Evenement langs het water", "Kabels in de berm", "Zwemwater", "Vuurwerk", "Sloten en duikers"][index % 8]!;
  const kind = ["Vergunning", "Besluit", "Nieuws"][index % 3]!;
  return { title: `${subject}: ${{ Vergunning: "zo vraagt u het aan", Besluit: "besluit van de provincie", Nieuws: "wat er verandert" }[kind]} (${2026 - Math.floor(index / 8)})`, kind, text: "Hier leest u wanneer de regels gelden, wat het kost en hoe lang het duurt." };
});

const DECISIONS = [
  ["2026-11-24", "Dijk bij Oudekerk hoger maken", "Waterveiligheid"],
  ["2026-11-10", "Geld voor het streekmuseum", "Cultuur"],
  ["2026-11-03", "Fietspad langs de Kanaalweg", "Verkeer"],
  ["2026-10-27", "Aanwijzen van stil gebied Rietveen", "Natuur"],
] as const;

const LINES = [
  { name: "Auto", colour: "#0b4f8a", dash: "", points: [62, 61, 59, 57, 54] },
  { name: "Fiets", colour: "#b3261e", dash: "8 5", points: [22, 24, 26, 28, 31] },
  { name: "Bus en trein", colour: "#2f6b2a", dash: "2 5", points: [16, 15, 12, 14, 15] },
];
const YEARS = [2022, 2023, 2024, 2025, 2026];

function pages(right: boolean, name: string): Record<string, PageText> {
  const pick = (good: string, wrong: string): string => (right ? good : wrong);
  const mail = `aanmeldpuntleefomgevingenvergunningverlening@${name.toLowerCase().replace(" ", "-")}.example`;
  const newsPage = (number: 1 | 2): PageText => ({
    title: number === 1 ? "Nieuws" : "Nieuws, pagina 2",
    body: `${(number === 1 ? NEWS.slice(0, 2) : NEWS.slice(2)).map(([slug, title, date, text]) => `<article class="bericht"><img src="/beeld/nieuws.svg" alt="" width="160" height="107"><div><h2>${title}</h2><p class="bericht__datum">${date}</p><p>${text}</p><p>${pick(`<a href="/nieuws/${slug}">Lees meer<span class="u-alleen-voorlezen"> over: ${title}</span></a>`, `<a href="/nieuws/${slug}" aria-label="Nieuwsbericht: ${title}">Lees meer</a>`)}</p></div></article>`).join("\n")}
<nav aria-label="Pagina's met nieuws"><ul class="paginering">${[1, 2].map((other) => `<li><a href="${other === 1 ? "/nieuws" : "/nieuws/pagina-2"}"${other === number ? pick(' aria-current="page"', ' class="is-actief"') : ""}>${pick('<span class="u-alleen-voorlezen">Pagina </span>', "")}${other}</a></li>`).join("")}</ul></nav>`,
  });
  const question = (id: string, title: string, answer: string): string =>
    `${pick(`<h3 class="vraag"><button type="button" aria-expanded="false" aria-controls="${id}">${title}</button></h3>`, `<h3 class="vraag" role="button" tabindex="0" aria-expanded="false" aria-controls="${id}">${title}</h3>`)}<div class="antwoord" id="${id}" hidden>${answer}</div>`;
  const field = (id: string, label: string, attributes: string, error: string): string => `<div class="veld"><label for="${id}">${label}</label><input id="${id}" ${attributes} aria-describedby="${id}-fout"><p class="fout" id="${id}-fout" hidden data-fout="${error}"></p></div>`;
  const x = (index: number): number => 40 + index * 110;
  const y = (value: number): number => 250 - value * 3.4;
  return {
    "/": {
      title: "Welkom",
      body: `<p>Wij zorgen voor wegen, natuur en water in de hele provincie. Zoek hieronder waar u voor komt.</p>
<ul class="tegels">${[["/vergunningen", "Vergunningen", "Vraag toestemming voor een uitrit, kappen of een evenement."], ["/besluiten", "Besluiten", "Lees wat het bestuur heeft besloten."], ["/cijfers", "Cijfers", "Hoeveel mensen wonen hier, en hoe reizen ze?"], ["/nieuws", "Nieuws", "Wat speelt er in de provincie?"]].map(([href, title, text]) => `<li class="tegel"><h2><a href="${href}">${title}</a></h2><p>${text}</p></li>`).join("")}</ul>
<h2>Waterstand</h2><p>De waterstand in het kanaal is normaal. Varen kan overal. Kijk voor de stand van nu op <a href="https://www.waterstand.example/">waterstand.example <svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14"><path fill="none" stroke="currentColor" stroke-width="2" d="M5 2H2v10h10V9M8 2h4v4M12 2 6 8"/></svg></a>.</p>
<h2>Het bestuur vergadert in het openbaar</h2><p>De volgende vergadering is op dinsdag 8 december 2026 om 10.00 uur in het provinciehuis. U kunt komen luisteren zonder u aan te melden.</p>`,
    },
    "/onderwerpen": {
      title: "Onderwerpen van A tot Z",
      body: `<p>Kies een letter of blader door de lijst.</p>
<nav aria-label="Letters"><ul class="letters">${[..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].map((letter) => `<li>${"BCKNVZ".includes(letter) ? `<a href="#${letter}">${letter}</a>` : `<span>${letter}</span>`}</li>`).join("")}</ul></nav>
${[["B", [["/onderwerpen/bodem", "Bodem en grondwater"], ["/besluiten", "Besluiten"]]], ["C", [["/cijfers", "Cijfers over de provincie"], ["/contact", "Contact"]]], ["K", [["/vergunningen", "Kappen van bomen"]]], ["N", [["/onderwerpen/natuur", "Natuur en landschap"], ["/nieuws", "Nieuws"]]], ["V", [["/onderwerpen/verkeer", "Verkeer en wegen"], ["/vergunningen", "Vergunningen"]]], ["Z", [["/zoeken", "Zoeken"]]]].map(([letter, links]) => `<h2 id="${letter as string}">${letter as string}</h2><ul>${(links as string[][]).map(([href, text]) => `<li><a href="${href}">${text}</a></li>`).join("")}</ul>`).join("\n")}`,
    },
    ...Object.fromEntries(SUBJECTS.map(({ slug, title, text }) => [`/onderwerpen/${slug}`, { title, trail: [["/onderwerpen", "Onderwerpen"]], body: `<p>${text[0]}</p><h2>Wat mag wel en niet</h2><p>${text[1]}</p><h2>Toestemming vragen</h2><p>${text[2]}</p><p><a href="/vergunningen">Bekijk hoe u een vergunning aanvraagt</a></p>` } satisfies PageText])),
    "/zoeken": {
      title: "Zoeken",
      body: `<form action="/zoeken" role="search" aria-label="In alle onderdelen" class="zoek"><div><label for="woord">Zoekwoord</label><input type="search" id="woord" name="q"></div><button class="knop">Zoeken</button></form>
<div class="zoekdeel" id="zoekdeel"></div>`,
      script: `const vraag = new URLSearchParams(location.search).get("q") || ""; document.getElementById("woord").value = vraag; const plek = { Vergunning: "/vergunningen", Besluit: "/besluiten", Nieuws: "/nieuws" };
const alles = ${JSON.stringify(RESULTS)}.filter((r) => r.title.toLowerCase().includes(vraag.trim().toLowerCase())); const soorten = ["Vergunning", "Besluit", "Nieuws"]; let aan = new Set(); let tot = 8;
const deel = document.getElementById("zoekdeel");
const gekozen = () => alles.filter((r) => aan.size === 0 || aan.has(r.kind));
const filters = () => '<form aria-label="Filters"><fieldset class="filter"><legend><strong>Soort</strong></legend>' + soorten.map((s) => '<label><input type="checkbox" value="' + s + '"' + (aan.has(s) ? " checked" : "") + ">" + s + "</label>").join("") + "</fieldset></form>";
const telling = () => { const lijst = gekozen(); return Math.min(tot, lijst.length) + " van " + lijst.length + " resultaten"; };
const lijst = () => gekozen().slice(0, tot).map((r) => '<li class="resultaat"><h3><a href="' + plek[r.kind] + '">' + r.title + "</a></h3><p>" + r.kind + ". " + r.text + "</p></li>").join("");
const meer = () => gekozen().length > tot ? '<button type="button" class="knop knop--licht" id="meer">Toon meer resultaten</button>' : "";
${pick(
  `deel.innerHTML = filters() + '<div><h2>Resultaten</h2><p role="status" id="telling"></p><ul id="lijst" style="padding:0;list-style:none"></ul><div id="onder"></div></div>';
const ververs = () => { document.getElementById("telling").textContent = telling(); document.getElementById("lijst").innerHTML = lijst(); document.getElementById("onder").innerHTML = meer(); };
ververs();`,
  `const ververs = () => { deel.innerHTML = filters() + '<div><h2>Resultaten</h2><p id="telling">' + telling() + '</p><ul id="lijst" style="padding:0;list-style:none">' + lijst() + '</ul><div id="onder">' + meer() + "</div></div>"; };
ververs();`,
)}
deel.addEventListener("change", (e) => { e.target.checked ? aan.add(e.target.value) : aan.delete(e.target.value); tot = 8; ververs();${pick("", ' const top = document.querySelector(".springlink"); top.focus(); top.blur();')} });
deel.addEventListener("click", (e) => { if (e.target.id !== "meer") return; const van = tot; tot += 8; ververs(); document.querySelectorAll("#lijst a")[van].focus(); });`,
    },
    "/nieuws": newsPage(1),
    "/nieuws/pagina-2": { ...newsPage(2), trail: [["/nieuws", "Nieuws"]] },
    ...Object.fromEntries(NEWS.slice(1).map(([slug, title, date, text]) => [`/nieuws/${slug}`, { title, trail: [["/nieuws", "Nieuws"]], body: `<p>${date}</p><p>${text}</p><p>Heeft u vragen, bel of mail ons dan. <a href="/contact">Zo bereikt u ons</a>.</p>` } satisfies PageText])),
    "/nieuws/brug-oudekerk": { title: "Brug bij Oudekerk twee nachten dicht", trail: [["/nieuws", "Nieuws"]], body: `<p>12 november 2026</p><p><strong>De brug over het kanaal bij Oudekerk gaat in de nachten van 23 en 24 november dicht.</strong> Monteurs vervangen dan de motoren die de brug openen.</p><h2>Omrijden</h2><p>Auto's rijden om via de Kanaalweg. Dat kost ongeveer tien minuten. Fietsers en wandelaars kunnen wel over de brug, maar moeten soms een paar minuten wachten.</p><h2>Varen</h2><p>Schepen kunnen van 21.00 tot 05.00 uur niet onder de brug door. Aanleggen kan bij de steiger aan de noordkant.</p>` },
    "/vergunningen": {
      title: "Vergunningen",
      body: `<p>Voor sommige plannen heeft u toestemming van de provincie nodig. U vraagt die <strong>ten minste acht weken</strong> voor het begin aan.</p><p><a href="/aanvragen">Vraag een vergunning aan</a></p>
<h2>Veelgestelde vragen</h2>${question("v1", "Hoe lang duurt het?", "<p>Meestal acht weken. Is het plan groot, dan kan het een half jaar duren.</p>")}${question("v2", "Wat kost het?", "<p>Een uitrit kost 210 euro. Voor een evenement betaalt u 95 euro.</p>")}${question("v3", "Kan ik bezwaar maken?", "<p>Ja, tot zes weken na het besluit. U stuurt een brief met uw naam, de datum en waarom u het niet eens bent met het besluit.</p>")}
<h2>Wat u nodig heeft</h2><p>Een tekening op schaal, foto's van de plek en de gegevens van de eigenaar van de grond.</p>`,
      script: `for (const knop of document.querySelectorAll(".vraag [aria-expanded], .vraag[aria-expanded]")) { const wissel = () => { const open = knop.getAttribute("aria-expanded") !== "true"; knop.setAttribute("aria-expanded", String(open)); document.getElementById(knop.getAttribute("aria-controls")).hidden = !open; }; knop.addEventListener("click", wissel);${pick("", ' knop.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); wissel(); } });')} }`,
    },
    "/aanvragen": {
      title: "Vergunning aanvragen, stap 1 van 2: uw gegevens",
      trail: [["/vergunningen", "Vergunningen"]],
      body: `<p>Vul alle velden in, behalve waar "niet verplicht" staat. In stap 2 logt u in.</p>
<form id="aanvraag" action="/aanvragen/inloggen" novalidate>
${field("naam", "Naam", 'type="text" autocomplete="name" required', "Vul uw naam in.")}
<fieldset class="veld"><legend>Geboortedatum</legend><p class="hint">Bijvoorbeeld 31 01 1980</p><div class="rij">${[["dag", "Dag", 2, "bday-day"], ["maand", "Maand", 2, "bday-month"], ["jaar", "Jaar", 4, "bday-year"]].map(([id, label, size, complete]) => `<div>${pick(`<label for="${id}">${label}</label><br>`, "")}<input type="text" inputmode="numeric" id="${id}" size="${size}" maxlength="${size}" autocomplete="${complete}"></div>`).join("")}</div></fieldset>
<div class="rij"><div class="veld"><label for="postcode">Postcode</label><input type="text" id="postcode" size="8" autocomplete="postal-code"><p class="hint">Bijvoorbeeld 1234 AB</p></div><div class="veld"><label for="huisnummer">Huisnummer</label><input type="text" id="huisnummer" size="5"></div></div>
<p id="adres"${pick(' role="status"', "")}></p>
${field("telefoon", "Telefoonnummer (niet verplicht)", 'type="tel" autocomplete="tel"', "")}
${field("email", "E-mailadres", 'type="email" autocomplete="email" required', "Vul een e-mailadres in, zoals naam@voorbeeld.nl.")}
<div class="veld">${pick('<label for="tekening">Tekening van uw plan</label><p class="hint" id="tekening-eis">Een pdf van hooguit 5 MB.</p><input type="file" id="tekening" accept=".pdf" aria-describedby="tekening-eis tekening-fout">', '<strong>Tekening van uw plan</strong><div class="neerzetten" id="neerzetten">Sleep uw bestand hierheen of klik om te kiezen<input type="file" id="tekening" style="display:none"></div>')}<p class="fout" id="tekening-fout" role="alert" hidden></p></div>
<button class="knop">Volgende stap</button></form>`,
      script: `const el = (id) => document.getElementById(id);
${pick("", 'el("neerzetten").addEventListener("click", (e) => { if (e.target.id !== "tekening") el("tekening").click(); });')}
el("tekening").addEventListener("change", () => { const b = el("tekening").files[0]; const mis = b && (!b.name.toLowerCase().endsWith(".pdf") || b.size > 5e6); el("tekening-fout").hidden = !mis; el("tekening-fout").textContent = mis ? "Dit bestand kan niet. Kies een pdf van hooguit 5 MB." : ""; });
const zoekAdres = () => { const ok = /^\\d{4} ?[a-z]{2}$/i.test(el("postcode").value.trim()) && /^\\d+/.test(el("huisnummer").value.trim()); el("adres").textContent = ok ? "Gevonden adres: Kanaalweg " + el("huisnummer").value.trim() + ", Oudekerk" : ""; };
el("postcode").addEventListener("change", zoekAdres); el("huisnummer").addEventListener("change", zoekAdres);
el("aanvraag").addEventListener("submit", (e) => { let eerste = null; for (const id of ["naam", "email"]) { const veld = el(id); const mis = !veld.value.trim() || (id === "email" && !/.+@.+\\..+/.test(veld.value)); const p = el(id + "-fout"); p.hidden = !mis; p.textContent = mis ? p.dataset.fout : ""; mis ? veld.setAttribute("aria-invalid", "true") : veld.removeAttribute("aria-invalid"); if (mis && !eerste) eerste = veld; } if (eerste) { e.preventDefault(); eerste.focus(); } });`,
    },
    "/aanvragen/inloggen": { title: "Vergunning aanvragen, stap 2 van 2: inloggen", trail: [["/vergunningen", "Vergunningen"], ["/aanvragen", "Uw gegevens"]], body: `<p>U kunt nu niet inloggen. Wij werken aan het systeem. Probeer het morgen opnieuw, of kom langs bij het provinciehuis.</p><p><a href="/contact">Bekijk waar en wanneer u langs kunt komen</a></p>` },
    "/besluiten": {
      title: "Besluiten",
      body: `<p>Het bestuur besluit elke dinsdag. U vindt hier de laatste besluiten. Kies een kolom om de tabel te sorteren.</p>
<div class="schuif" role="region" aria-labelledby="tabelnaam" tabindex="0"><table><caption id="tabelnaam">Besluiten sinds oktober 2026</caption><thead><tr>${["Datum", "Besluit", "Onderwerp"].map((label, index) => `<th scope="col"${index === 0 ? pick(' aria-sort="descending"', "") : ""}><button type="button" data-kolom="${index}">${label} <span class="pijl" aria-hidden="true">${index === 0 ? "▼" : ""}</span></button></th>`).join("")}</tr></thead><tbody id="rijen">${DECISIONS.map(([date, text, subject]) => `<tr><td>${date}</td><td>${text}</td><td>${subject}</td></tr>`).join("")}</tbody></table></div>
<h2>Besluitenlijsten</h2><ul><li><a href="/documenten/besluitenlijst-november-2026.pdf">Besluitenlijst november 2026 (pdf, 1 pagina)</a></li></ul>`,
      script: `let kolom = 0, op = false; const rijen = document.getElementById("rijen");
for (const knop of document.querySelectorAll("[data-kolom]")) knop.addEventListener("click", () => { const k = Number(knop.dataset.kolom); op = k === kolom ? !op : true; kolom = k;
const gesorteerd = [...rijen.children].sort((a, b) => a.children[k].textContent.localeCompare(b.children[k].textContent, "nl") * (op ? 1 : -1)); rijen.append(...gesorteerd);
for (const ander of document.querySelectorAll("[data-kolom]")) { ander.querySelector(".pijl").textContent = ander === knop ? (op ? "▲" : "▼") : "";${pick(' ander === knop ? ander.closest("th").setAttribute("aria-sort", op ? "ascending" : "descending") : ander.closest("th").removeAttribute("aria-sort");', "")} } });`,
    },
    "/cijfers": {
      title: "Cijfers over de provincie",
      body: `<p>Dit dashboard laat zien hoeveel mensen hier wonen en hoe zij reizen. Wij werken het elk jaar bij.</p>
<h2>Inwoners per gemeente</h2><div class="grafiek">${pick('<canvas id="inwoners" width="560" height="240" role="img" aria-label="Staafgrafiek van het aantal inwoners in vier gemeenten. De getallen staan eronder."></canvas><ul><li>Oudekerk: 48.000</li><li>Rietveen: 31.000</li><li>Molenwaard: 72.000</li><li>Zandhuizen: 19.000</li></ul>', '<canvas id="inwoners" width="560" height="240"></canvas>')}</div>
<h2>Hoe mensen naar hun werk gaan</h2><p>Steeds meer mensen pakken de fiets, vaak een e-bike. Bij de Park &amp; Ride in Molenwaard staan elke dag 300 auto's.</p>
<div class="grafiek"><svg viewBox="0 0 640 290" width="640" role="img" aria-label="Lijngrafiek van auto, fiets en bus en trein van 2022 tot en met 2026, in procenten. ${LINES.map((line) => `${line.name}: ${line.points.join(", ")}.`).join(" ")}"><path stroke="#767676" d="M40 250h460M40 30v220"/>${YEARS.map((year, index) => `<text x="${x(index)}" y="275" font-size="14" text-anchor="middle">${year}</text>`).join("")}${LINES.map((line) => `<polyline fill="none" stroke="${line.colour}" stroke-width="3"${right && line.dash ? ` stroke-dasharray="${line.dash}"` : ""} points="${line.points.map((value, index) => `${x(index)},${y(value)}`).join(" ")}"/>${right ? `<text x="490" y="${y(line.points[4]!) + 5}" font-size="14">${line.name}</text>` : ""}`).join("")}</svg>${pick("", `<ul class="legenda">${LINES.map((line) => `<li><i style="background:${line.colour}"></i>${line.name}</li>`).join("")}</ul>`)}</div>
<h2>Woningen</h2><div class="schuif" role="region" aria-labelledby="woningen" tabindex="0"><table><caption id="woningen">Gebouwde en gesloopte woningen per gemeente</caption><thead><tr><th scope="col" rowspan="2">Gemeente</th><th scope="colgroup" colspan="2">Gebouwd</th><th scope="colgroup" colspan="2">Gesloopt</th></tr><tr>${[2025, 2026, 2025, 2026].map((year) => pick(`<th scope="col">${year}</th>`, `<td class="kop">${year}</td>`)).join("")}</tr></thead><tbody>${[["Oudekerk", 210, 260, 14, 9], ["Rietveen", 95, 120, 3, 8], ["Molenwaard", 430, 388, 41, 27]].map(([town, ...numbers]) => `<tr><th scope="row">${town}</th>${numbers.map((value) => `<td class="getal">${value}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`,
      script: `const doek = document.getElementById("inwoners").getContext("2d"); doek.font = "16px Arial"; [["Oudekerk", 48], ["Rietveen", 31], ["Molenwaard", 72], ["Zandhuizen", 19]].forEach(([naam, aantal], i) => { doek.fillStyle = "#0b4f8a"; doek.fillRect(20 + i * 135, 200 - aantal * 2, 80, aantal * 2); doek.fillStyle = "#1c2321"; doek.fillText(naam, 20 + i * 135, 222); doek.fillText(aantal + ".000", 20 + i * 135, 192 - aantal * 2); });`,
    },
    "/contact": {
      title: "Contact",
      body: `<h2>Bellen</h2><p>Bel <a href="tel:+31880000000">088 000 00 00</a> op werkdagen van 8.30 tot 17.00 uur.</p><h2>Mailen</h2><p>Gaat het over uw omgeving of over een vergunning, mail dan naar:</p><p class="adres"><a href="mailto:${mail}">${mail}</a></p><h2>Langskomen</h2><p>Het provinciehuis staat aan de Stationsweg 12 in Molenwaard. U kunt op werkdagen terecht van 9.00 tot 16.00 uur. De ingang is zonder drempel.</p>`,
    },
    "/cookies": {
      title: "Cookies instellen",
      body: `<p>Kies welke cookies wij mogen plaatsen. Wij bewaren uw keuze een half jaar.</p>
${[["Nodig", "Zonder deze cookies werkt de site niet. Daarom staan ze altijd aan.", true], ["Statistiek", "Wij tellen hoe vaak een pagina wordt bekeken.", false], ["Video", "Nodig om films van een andere partij te laten zien.", false]].map(([title, text, fixed], index) => `<div class="schakelrij"><div><h2 id="c${index}">${title as string}</h2><p>${text as string}</p></div><button type="button" role="switch" class="schakelaar" aria-labelledby="c${index}" aria-checked="${String(fixed)}"${fixed ? " disabled" : ""}><span class="schakelaar__vlak"></span>${pick(`<span class="stand" aria-hidden="true">${fixed ? "Aan" : "Uit"}</span>`, "")}</button></div>`).join("")}
<p><button type="button" class="knop" id="bewaar">Keuze bewaren</button></p><p role="status" id="bewaard"></p>`,
      script: `for (const s of document.querySelectorAll(".schakelaar:enabled")) s.addEventListener("click", () => { const aan = s.getAttribute("aria-checked") !== "true"; s.setAttribute("aria-checked", String(aan)); const stand = s.querySelector(".stand"); if (stand) stand.textContent = aan ? "Aan" : "Uit"; });
document.getElementById("bewaar").addEventListener("click", () => { document.getElementById("bewaard").textContent = "Uw keuze is bewaard."; });`,
    },
    "/organisatie": { title: "Organisatie", body: `<p>Bij de provincie werken 640 mensen. Het dagelijks bestuur bestaat uit vijf leden en een voorzitter.</p><h2>Het bestuur</h2><p>De inwoners kiezen elke vier jaar 43 leden. Zij controleren het dagelijks bestuur en stellen elk jaar het geld vast.</p><h2>Werken bij ons</h2><p>Er zijn nu geen vacatures. Nieuwe vacatures staan elke eerste maandag van de maand op deze pagina.</p>` },
    "/english": {
      title: "Information in English",
      lang: "en",
      body: `<p>The province looks after roads, nature and water. Most pages on this site are in Dutch. This page tells you what you can do in English.</p><h2>Permits</h2><p>You need a permit to build an access road, to cut down trees or to hold an event near the water. Please apply at least eight weeks before you start.</p><h2>Contact us</h2><p>Call us on working days between 8.30 am and 5 pm. Our staff speak English and German.</p>`,
    },
    "/404": { title: "Pagina niet gevonden", body: `<p>Deze pagina bestaat niet of niet meer. Zoek op de site, of kies een onderwerp in het menu.</p>` },
  };
}

function html(path: string, page: PageText, right: boolean, name: string): string {
  const english = page.lang === "en";
  const dutch = english && right ? ' lang="nl"' : "";
  const menu = (id: string, label: string, links: [string, string][]): string =>
    `<li class="hoofdnav__item">${right ? `<button type="button" class="hoofdnav__link" aria-expanded="false" aria-controls="${id}">${label} <span aria-hidden="true">▾</span></button>` : `<span class="hoofdnav__link">${label} <span aria-hidden="true">▾</span></span>`}<ul class="hoofdnav__sub" id="${id}">${links.map(([href, text]) => `<li><a href="${href}">${text}</a></li>`).join("")}</ul></li>`;
  const column = (title: string, links: [string, string][]): string => `<div><h2>${title}</h2><ul>${links.map(([href, text]) => `<li><a href="${href}">${text}</a></li>`).join("")}</ul></div>`;
  return `<!doctype html>
<html lang="${page.lang ?? "nl"}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${page.title} | ${name}</title>
<link rel="stylesheet" href="/stijl.css">
<link rel="icon" href="/beeld/nieuws.svg">
</head>
<body>
<a class="springlink" href="#inhoud"${dutch}>Naar de inhoud</a>
<header class="site-kop"${dutch}><div class="u-breedte site-kop__rij"><a class="site-kop__logo" href="/">${name}</a>${english ? '<a href="/">Nederlands</a>' : '<a href="/english" lang="en" hreflang="en">English</a>'}<form class="zoek" action="/zoeken" role="search" aria-label="Site"><div><label for="site-zoek">Zoeken op de site</label><input type="search" id="site-zoek" name="q"></div><button class="knop knop--licht">Zoek</button></form></div>
<nav class="hoofdnav" aria-label="Hoofdmenu"><button type="button" class="knop hoofdnav__knop" aria-expanded="false" aria-controls="hoofdlijst">Menu</button><ul class="hoofdnav__lijst u-breedte" id="hoofdlijst"><li class="hoofdnav__item"><a class="hoofdnav__link" href="/">Home</a></li>${menu("sub-onderwerpen", "Onderwerpen", [["/onderwerpen", "Alle onderwerpen"], ["/onderwerpen/bodem", "Bodem en grondwater"], ["/onderwerpen/natuur", "Natuur en landschap"], ["/onderwerpen/verkeer", "Verkeer en wegen"]])}<li class="hoofdnav__item"><a class="hoofdnav__link" href="/vergunningen">Vergunningen</a></li><li class="hoofdnav__item"><a class="hoofdnav__link" href="/nieuws">Nieuws</a></li>${menu("sub-organisatie", "Organisatie", [["/organisatie", "Wie wij zijn"], ["/besluiten", "Besluiten"], ["/cijfers", "Cijfers"]])}<li class="hoofdnav__item"><a class="hoofdnav__link" href="/contact">Contact</a></li></ul></nav></header>
<div class="u-breedte">${path === "/" || english ? "" : `<nav class="kruimel" aria-label="Kruimelpad"><ol><li><a href="/">Home</a></li>${(page.trail ?? []).map(([href, text]) => `<li><a href="${href}">${text}</a></li>`).join("")}<li aria-current="page">${page.title}</li></ol></nav>`}
<main class="inhoud" id="inhoud" tabindex="-1">
<h1>${page.title}</h1>
${page.body}
</main></div>
<footer class="site-voet"${dutch}><div class="u-breedte site-voet__kolommen">${column("Service", [["/contact", "Contact"], ["/zoeken", "Zoeken"], ["/vergunningen", "Vergunning aanvragen"]])}${column("Over deze site", [["/cookies", "Cookies instellen"], ["/onderwerpen", "Onderwerpen van A tot Z"]])}<div><h2>Adres</h2><p>Stationsweg 12<br>Molenwaard</p></div></div></footer>
<script>
const menuknop = document.querySelector(".hoofdnav__knop"); menuknop.addEventListener("click", () => menuknop.setAttribute("aria-expanded", String(menuknop.getAttribute("aria-expanded") !== "true")));
${right ? `const koppen = [...document.querySelectorAll(".hoofdnav__link[aria-expanded]")]; const dicht = () => koppen.forEach((k) => k.setAttribute("aria-expanded", "false")); koppen.forEach((k) => { k.addEventListener("click", () => { const open = k.getAttribute("aria-expanded") === "true"; dicht(); k.setAttribute("aria-expanded", String(!open)); }); k.parentElement.addEventListener("keydown", (e) => { if (e.key === "Escape") { dicht(); k.focus(); } }); k.parentElement.addEventListener("focusout", (e) => { if (!k.parentElement.contains(e.relatedTarget)) dicht(); }); });` : ""}
${page.script ?? ""}
</script>
</body>
</html>
`;
}

const PICTURE = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 107"><path fill="#bcd6ea" d="M0 0h160v107H0z"/><path fill="#2f6b2a" d="M0 75h160v32H0z"/><path fill="#8a5a34" d="M20 60h120v8H20zM35 68h8v20h-8zM117 68h8v20h-8z"/></svg>';

export function practiceFiles(id: PracticeSite): Map<string, PortalFile> {
  const { name, right } = PRACTICE_SITES[id];
  const text = (type: string, body: string): PortalFile => ({ type: `${type}; charset=utf-8`, body: Buffer.from(body) });
  const files = new Map<string, PortalFile>(Object.entries(pages(right, name)).map(([path, page]) => [path, text("text/html", html(path, page, right, name))]));
  files.set("/stijl.css", text("text/css", style(right)));
  files.set("/beeld/nieuws.svg", { type: "image/svg+xml", body: Buffer.from(PICTURE) });
  files.set("/documenten/besluitenlijst-november-2026.pdf", { type: "application/pdf", body: readFileSync(join(import.meta.dirname, "documenten", `besluitenlijst-${id}.pdf`)) });
  return files;
}
