#!/usr/bin/env node
/**
 * Writes the annual reports of the test site with a long pdf. Run once by hand, from toolbox/:
 *
 *   node fixtures/pdf/make.ts
 *
 * The output is committed: another Chromium draws other bytes. The pdf is written here by hand, because a program
 * that makes tagged pdfs does not leave a tag out where the key wants that. See key.ts for what is wrong on purpose.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { PNG } from "pngjs";
import { launchBrowser } from "../../src/browser/session.ts";
import { PDF_SITES, type PdfSite } from "./key.ts";

const text = (x: number, y: number, said: string, size = 18, anchor = "middle"): string => `<text x="${x}" y="${y}" font-size="${size}" text-anchor="${anchor}" fill="#1b1f1c">${said}</text>`;
const box = (x: number, y: number, said: string, fill = "#dcebf2"): string => `<rect x="${x}" y="${y}" width="160" height="50" fill="${fill}" stroke="#1f4e66" stroke-width="2"/>${text(x + 80, y + 31, said, 17)}`;
const WAVES = (height: number): string => `<rect width="640" height="${height}" fill="#e3f0f5"/>${[0.35, 0.55, 0.75].map((at, index) => `<path d="M0 ${height * at} ${Array.from({ length: 8 }, () => "q 20 -14 40 0 t 40 0").join(" ")} V${height} H0 z" fill="${["#b9d9e6", "#8fc0d4", "#5f9fb9"][index]}"/>`).join("")}`;
const RATES = [["Huishouden", "Per jaar"], ["Eén persoon", "98 euro"], ["Twee personen", "196 euro"], ["Drie of meer personen", "294 euro"]] as const;

/** Every picture that says something, with the alternative it has in the right report. */
const PICTURES = {
  neerslag: {
    height: 300,
    alt: "Staafgrafiek van de neerslag per kwartaal in 2025, in millimeter. Eerste kwartaal 210, tweede 120, derde 165 en vierde 260.",
    svg: [210, 120, 165, 260].map((value, index) => `<rect x="${90 + index * 130}" y="${260 - value * 0.8}" width="80" height="${value * 0.8}" fill="#1f6f8f"/>${text(130 + index * 130, 250 - value * 0.8, `${value} mm`)}${text(130 + index * 130, 284, `kwartaal ${index + 1}`)}`).join(""),
  },
  organisatie: {
    height: 260,
    alt: "Schema van de organisatie. Het algemeen bestuur staat boven het dagelijks bestuur. Daaronder staat de directie, met drie afdelingen: Waterkering, Zuivering en Vergunningen.",
    svg: `<path d="M320 60 V200 M110 180 H530 M110 180 V200 M530 180 V200" stroke="#1f4e66" stroke-width="2" fill="none"/>${box(240, 10, "Algemeen bestuur")}${box(240, 70, "Dagelijks bestuur")}${box(240, 130, "Directie")}${box(30, 200, "Waterkering", "#f3ead2")}${box(240, 200, "Zuivering", "#f3ead2")}${box(450, 200, "Vergunningen", "#f3ead2")}`,
  },
  kaart: {
    height: 320,
    alt: "Kaart van het gebied. De beek loopt van het noordwesten naar het zuidoosten. Gemaal Noord staat in het noordwesten, gemaal De Brug in het midden en gemaal Zuid in het zuidoosten. Gemaal De Brug is buiten gebruik.",
    svg: `<rect width="640" height="320" fill="#e4ecd3"/><path d="M0 40 C200 60 220 180 340 170 S520 270 640 290" stroke="#5f9fb9" stroke-width="18" fill="none"/>${[[110, 55, "Noord", "#1f6f3a"], [340, 170, "De Brug: buiten gebruik", "#b3261e"], [540, 262, "Zuid", "#1f6f3a"]].map(([x, y, name, fill]) => `<circle cx="${x}" cy="${y}" r="14" fill="${fill}"/>${text(Number(x), Number(y) - 24, String(name))}`).join("")}`,
  },
  stappen: {
    height: 150,
    alt: "Schema met vier stappen. Eerst meldt u de schade, dan komt iemand kijken, daarna volgt een besluit binnen zes weken, en tot slot wordt de schade betaald.",
    svg: ["Schade melden", "Iemand komt kijken", "Besluit in 6 weken", "Betaling"].map((step, index) => `<rect x="${8 + index * 160}" y="45" width="140" height="60" rx="8" fill="#dcebf2" stroke="#1f4e66" stroke-width="2"/>${text(78 + index * 160, 80, step, 14)}${index < 3 ? `<path d="M${150 + index * 160} 75 h12 m-5 -5 l5 5 l-5 5" stroke="#1f4e66" stroke-width="2" fill="none"/>` : ""}`).join(""),
  },
  tarieven: {
    height: 200,
    alt: "",
    svg: RATES.map(([who, price], index) => `<rect x="60" y="${10 + index * 45}" width="520" height="45" fill="${index === 0 ? "#dcebf2" : "#fff"}" stroke="#1f4e66"/>${text(76, 39 + index * 45, who, 18, "start")}${text(400, 39 + index * 45, price, 18, "start")}`).join(""),
  },
  waterpeil: {
    height: 300,
    alt: "Lijngrafiek van het waterpeil in 2025 in centimeter. Het peil was 80 in januari, daalde naar 45 in juli en steeg naar 95 in december.",
    svg: `<path d="M80 20 V250 H600" stroke="#1b1f1c" fill="none"/><path d="M100 ${250 - 160} L350 ${250 - 90} L590 ${250 - 190}" stroke="#1f6f8f" stroke-width="5" fill="none"/>${text(112, 78, "80 cm")}${text(350, 145, "45 cm")}${text(570, 48, "95 cm")}${text(100, 280, "januari")}${text(350, 280, "juli")}${text(570, 280, "december")}`,
  },
  dijk: {
    height: 220,
    alt: "Tekening van een dijk in doorsnede. Links staat het water hoog, rechts ligt het land lager.",
    svg: `<rect width="640" height="220" fill="#eef5f8"/><rect y="80" width="260" height="140" fill="#5f9fb9"/><path d="M180 220 L300 50 H360 L480 220 z" fill="#7d9b57"/><rect x="440" y="185" width="200" height="35" fill="#b9a583"/>${text(110, 150, "water", 20)}${text(560, 176, "land", 20)}`,
  },
  teken: {
    width: 64,
    height: 64,
    alt: "Niet gelukt",
    svg: `<circle cx="32" cy="32" r="28" fill="#fff" stroke="#b3261e" stroke-width="5"/><path d="M20 20 L44 44 M44 20 L20 44" stroke="#b3261e" stroke-width="6"/>`,
  },
} as const;
type Picture = keyof typeof PICTURES;
const widthOf = (key: Picture): number => ("width" in PICTURES[key] ? PICTURES[key].width : 640);

const SPENDING = [["Dijken", 42], ["Zuivering", 35], ["Gemalen", 18], ["Natuur", 9], ["Overig", 6]] as const;
const SPENDING_ALT = `Staafgrafiek van de uitgaven in 2025 in miljoen euro. ${SPENDING.map(([what, much]) => `${what} ${much}`).join(", ")}.`;

type Block =
  | { h: 1 | 2 | 3; text: string }
  | { p: string; untagged?: true }
  | { list: string[] }
  | { figure: Picture; wrong?: "none" | "decoration" | "paragraph" | "form" }
  | { spending: true }
  | { rates: true }
  | { quote: string }
  | { decoration: "band" | "corner" | "marked" };

const NOTE = "Noot: van dit bedrag is 1,2 miljoen euro nog niet betaald. Daarover loopt een geschil met de aannemer.";
const WARNING = "Let op: in de plas bij de Molenweg mag u niet zwemmen. In het water zit een bacterie waar u ziek van kunt worden.";

/** The 24 pages. What `wrong` and `untagged` say holds only in the report of Koperbeek. */
const PAGES = (name: string): Block[][] => [
  [{ h: 1, text: `Jaarverslag 2025 van ${name}` }, { p: "In dit verslag leest u wat wij in 2025 hebben gedaan, wat het heeft gekost en wat we in 2026 gaan doen." }],
  [{ h: 2, text: "Voorwoord" }, { p: "Het was een jaar met een droge lente en een nat najaar. Onze medewerkers hebben hard gewerkt om het water op peil te houden. Daar zijn wij trots op." }, { p: "Veel inwoners dachten met ons mee, op de markt, aan de telefoon en langs de beek. Dank daarvoor." }],
  [{ h: 2, text: "Hoe een dijk werkt" }, { p: "Een dijk houdt het water tegen. De tekening laat een dijk van opzij zien." }, { figure: "dijk" }, { p: "Elk jaar lopen we alle dijken na. Dat doen we in het voorjaar en na elke storm." }],
  [{ decoration: "band" }, { h: 2, text: "Regen en droogte" }, { p: "Dit hoofdstuk gaat over het weer en wat dat voor ons werk betekende. Het weer was in elk deel van het jaar anders." }],
  [{ h: 3, text: "Neerslag per kwartaal" }, { p: "Wij meten elke dag hoeveel regen er valt. De grafiek laat zien hoeveel dat per kwartaal was." }, { figure: "neerslag", wrong: "none" }, { p: "We gebruiken deze cijfers om te bepalen wanneer de gemalen aan moeten." }],
  [{ h: 3, text: "Wat de droogte deed" }, { p: "Boeren mochten in een deel van de zomer geen water uit de sloten halen. De meeste mensen begrepen dat." }, { quote: "Zonder water geen gras, maar zonder beek ook niet." }, { p: "Dat zei een veehouder die wij in de zomer spraken." }],
  [{ decoration: "corner" }, { h: 3, text: "Wat we daarvan leerden" }, { p: "We willen het water langer vasthouden. Dat doen we op drie manieren." }, { list: ["Sloten minder vaak leegpompen.", "Stuwen eerder dichtzetten.", "Met boeren afspraken maken over natte stukken land."] }, { p: "Is dat in 2025 gelukt? Dat ziet u aan het teken hieronder." }, { figure: "teken" }],
  [{ h: 2, text: "Onze organisatie" }, { p: "In het schema ziet u wie waarover beslist en welke afdelingen er zijn." }, { figure: "organisatie", wrong: "none" }, { p: "In 2025 zijn er geen afdelingen bij gekomen." }],
  [{ h: 2, text: "De nieuwe stuw" }, { p: "Bij de Molenweg hebben we een nieuwe stuw gebouwd. Die kostte 7,4 miljoen euro. De oude stuw was zestig jaar oud." }, { p: "De bouw duurde van maart tot en met oktober. De weg was in die tijd open voor fietsers." }, { p: NOTE, untagged: true }],
  [{ decoration: "band" }, { h: 2, text: "Geld" }, { p: "Dit hoofdstuk gaat over wat ons werk kostte en wie daaraan meebetaalt." }],
  [{ h: 3, text: "Uitgaven" }, { p: "De grafiek laat zien waar het geld naartoe ging, in miljoen euro." }, { spending: true }, { p: "De accountant heeft de cijfers gecontroleerd en goedgekeurd." }],
  [{ h: 3, text: "Leningen" }, { p: "Voor grote werken lenen we geld. Dat betalen we in dertig jaar terug. In 2025 hebben we geen nieuwe lening afgesloten." }, { decoration: "marked" }],
  [{ h: 2, text: "Onze gemalen" }, { p: "Wij hebben drie gemalen. Op de kaart ziet u waar ze staan en of ze werken." }, { figure: "kaart", wrong: "decoration" }, { p: "Een gemaal pompt water van de sloten naar de beek." }],
  [{ h: 3, text: "Onderhoud" }, { p: "Elk gemaal krijgt twee keer per jaar een beurt. De pompen worden dan schoongemaakt en gesmeerd." }, { p: "Is het onderhoud in 2025 op tijd gedaan? Dat ziet u aan het teken hieronder." }, { figure: "teken", wrong: "none" }, { p: "Er waren geen ongelukken." }],
  [{ decoration: "band" }, { h: 2, text: "Voor inwoners" }, { p: "Dit hoofdstuk gaat over wat u van ons kunt verwachten, en wat u zelf kunt regelen." }],
  [{ h: 3, text: "Schade door water" }, { p: "Heeft u schade door hoog water? Dan kunt u ons vragen om die te betalen. Het schema laat zien hoe dat gaat." }, { figure: "stappen", wrong: "paragraph" }, { p: "In 2025 kregen we minder meldingen dan het jaar ervoor." }],
  [{ h: 3, text: "Klachten" }, { p: "Niet alles ging goed. Soms duurde een antwoord te lang. We bellen mensen nu eerst op." }, { quote: "Ik werd dezelfde dag nog gebeld." }, { p: "Dat schreef een inwoner ons in september." }],
  [{ h: 3, text: "Wat u betaalt" }, { p: "Iedereen betaalt mee aan schoon water. Hoeveel dat is, hangt af van het aantal mensen in uw huis." }, { rates: true }, { p: "Kunt u dit niet betalen? Bel ons dan, dan zoeken we samen een oplossing." }],
  [{ decoration: "corner" }, { h: 3, text: "Werken bij het waterschap" }, { p: "We zoeken mensen die graag buiten werken. In 2025 begonnen er veertien nieuwe collega's." }],
  [{ h: 3, text: "Wandelen en zwemmen" }, { p: "Langs de beek kunt u wandelen. De paden zijn het hele jaar open. Honden mogen mee aan de lijn." }, { p: WARNING, untagged: true }, { p: "Er staan banken bij de brug en bij het bos." }],
  [{ decoration: "band" }, { h: 2, text: "Cijfers over het water" }, { p: "Dit hoofdstuk gaat over het peil in de beek." }],
  [{ h: 3, text: "Het waterpeil" }, { p: "Het peil is niet het hele jaar gelijk. De grafiek laat zien hoe het veranderde." }, { figure: "waterpeil", wrong: "form" }, { p: "We meten het peil op één vaste plek, bij de brug." }],
  [{ h: 2, text: "Plannen voor 2026" }, { p: "In 2026 verhogen we de dijk aan de zuidkant. Ook planten we bomen langs de beek, zodat het water koel blijft." }],
  [{ h: 2, text: "Vragen" }, { p: "Heeft u een vraag over dit verslag? Bel ons op werkdagen tussen 9 en 17 uur, of kom langs op het kantoor." }],
];

const RGB = (hex: string): string => [1, 3, 5].map((at) => (Number.parseInt(hex.slice(at, at + 2), 16) / 255).toFixed(3)).join(" ");
const shown = (said: string): string => `(${said.replace(/[\\()]/g, "\\$&")})`;
const wrap = (said: string, width: number): string[] => said.split(" ").reduce<string[]>((lines, word) => ((lines.at(-1)!.length + word.length + 1 <= width || lines.at(-1) === "") ? [...lines.slice(0, -1), `${lines.at(-1)} ${word}`.trim()] : [...lines, word]), [""]);

const LEFT = 60;
const ACROSS = 475;

/** One report as the bytes of a pdf. `right` gives everything that says something a tag and an alternative. */
function report(name: string, right: boolean, pictures: ReadonlyMap<string, PNG>): Buffer {
  const objects: (Buffer | null)[] = [null];
  const reserve = (): number => objects.push(null) - 1;
  const put = (at: number, body: string, stream?: Buffer): number => {
    const packed = stream && deflateSync(stream, { level: 9 });
    objects[at] = packed ? Buffer.concat([Buffer.from(`<<${body}/Filter/FlateDecode/Length ${packed.length}>>\nstream\n`, "latin1"), packed, Buffer.from("\nendstream")]) : Buffer.from(body, "latin1");
    return at;
  };
  const add = (body: string, stream?: Buffer): number => put(reserve(), body, stream);
  const [catalog, tree, root, whole] = [reserve(), reserve(), reserve(), reserve()] as const;
  const font = add("<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>");
  const bold = add("<</Type/Font/Subtype/Type1/BaseFont/Helvetica-Bold/Encoding/WinAnsiEncoding>>");
  const images = new Map([...pictures].map(([key, png]) => [key, add(`/Type/XObject/Subtype/Image/Width ${png.width}/Height ${png.height}/ColorSpace/DeviceRGB/BitsPerComponent 8`, Buffer.from(png.data.filter((_byte, index) => index % 4 !== 3)))]));
  const inForm = add(`/Type/XObject/Subtype/Form/BBox[0 0 1 1]/Resources<</XObject<</I ${images.get("waterpeil")} 0 R>>>>`, Buffer.from("/I Do"));
  const xobjects = `${[...images].map(([key, at]) => `/${key} ${at} 0 R`).join("")}/inForm ${inForm} 0 R`;
  const top: number[] = [];
  const parents: string[] = [];
  const pageObjects = PAGES(name).map((blocks, index) => {
    const number = index + 1;
    const page = reserve();
    const held: number[] = [];
    const ops: string[] = [];
    let y = 740;
    /** An element of the tags on this page around content, or around other elements. */
    const element = (type: string, parent: number, kids: string, extra = ""): number => add(`<</Type/StructElem/S/${type}/P ${parent} 0 R/Pg ${page} 0 R/K ${kids}${extra}>>`);
    const tagged = (type: string, parent: number, content: string, extra = ""): number => {
      const mcid = held.length;
      const at = element(type, parent, String(mcid), extra);
      held.push(at);
      ops.push(`/${type} <</MCID ${mcid}>> BDC ${content} EMC`);
      return at;
    };
    const say = (said: string, x: number, at: number, size = 11, face = "F", colour = "#1b1f1c"): string => `BT ${RGB(colour)} rg /${face} ${size} Tf ${x} ${at} Td ${shown(said)} Tj ET`;
    const lines = (said: string, size = 11, face = "F", width = 84): string => {
      const all = wrap(said, width).map((line, row) => say(line, LEFT, y - row * size * 1.45, size, face));
      y -= all.length * size * 1.45 + 12;
      return all.join(" ");
    };
    const draw = (key: string, height: number, width = 640): string => {
      const scale = ACROSS / 640;
      y -= height * scale;
      const drawn = `q ${(width * scale).toFixed(1)} 0 0 ${(height * scale).toFixed(1)} ${LEFT} ${y.toFixed(1)} cm /${key} Do Q`;
      y -= 24;
      return drawn;
    };
    const figure = (content: string, alt: string): void => void top.push(tagged("Figure", whole, content, `/Alt${shown(alt)}`));

    // Without a tag on purpose, in both reports: nobody misses a repeated logo, a line, or the number of a page.
    if (number > 1) ops.push(`q 36 0 0 36 ${LEFT} 782 cm /logo Do Q`, `${RGB("#1f4e66")} RG 1 w ${LEFT} 772 m ${LEFT + ACROSS} 772 l S`, say("Jaarverslag 2025", LEFT, 36, 9), say(String(number), LEFT + ACROSS - 12, 36, 9));
    else {
      figure(`q 90 0 0 90 ${LEFT} 660 cm /logo Do Q`, `Logo van ${name}`);
      y = 600;
    }
    for (const block of blocks) {
      if ("h" in block) top.push(tagged(`H${block.h}`, whole, lines(block.text, [24, 18, 15][block.h - 1], "B", block.h === 1 ? 34 : 50)));
      else if ("p" in block) {
        if (block.untagged && !right) ops.push(lines(block.p));
        else top.push(tagged("P", whole, lines(block.p)));
      } else if ("list" in block) {
        const list = reserve();
        const items = block.list.map((item) => {
          const li = reserve();
          const label = tagged("Lbl", li, say("\x95", LEFT + 8, y));
          const body = tagged("LBody", li, say(item, LEFT + 24, y));
          y -= 18;
          put(li, `<</Type/StructElem/S/LI/P ${list} 0 R/K[${label} 0 R ${body} 0 R]>>`);
          return li;
        });
        put(list, `<</Type/StructElem/S/L/P ${whole} 0 R/K[${items.map((item) => `${item} 0 R`).join(" ")}]/A<</O/List/ListNumbering/Disc>>>>`);
        top.push(list);
      } else if ("quote" in block) {
        ops.push(`${RGB("#e3f0f5")} rg ${LEFT} ${y - 36} ${ACROSS} 50 re f`);
        y -= 16;
        top.push(tagged("BlockQuote", whole, say(block.quote, LEFT + 16, y, 13, "B")));
        y -= 46;
      } else if ("decoration" in block) {
        if (block.decoration === "band") ops.push(draw("band", 120));
        else if (block.decoration === "marked") ops.push(`/Artifact BMC ${draw("band", 120)} EMC`);
        else for (let row = 0; row < 8; row++) ops.push(`${RGB(row % 2 ? "#8fc0d4" : "#5f9fb9")} rg ${420 + row * 15} 785 m ${432 + row * 15} 785 l ${426 + row * 15} ${797 + (row % 3) * 4} l f`);
      } else if ("figure" in block) {
        const { alt, height } = PICTURES[block.figure];
        const wrong = right ? undefined : block.wrong;
        const drawn = draw(wrong === "form" ? "inForm" : block.figure, height, widthOf(block.figure));
        if (wrong === undefined) figure(drawn, alt);
        else if (wrong === "decoration") ops.push(`/Artifact BMC ${drawn} EMC`);
        else if (wrong === "paragraph") top.push(tagged("P", whole, drawn));
        else ops.push(drawn);
      } else if ("spending" in block) {
        const bars = SPENDING.map(([what, much], row) => {
          const at = y - 20 - row * 34;
          return `${say(what, LEFT, at + 6)} ${RGB("#1f6f8f")} rg ${LEFT + 80} ${at} ${much * 8} 22 re f ${say(String(much), LEFT + 88 + much * 8, at + 6)}`;
        }).join(" ");
        y -= SPENDING.length * 34 + 24;
        if (right) figure(bars, SPENDING_ALT);
        else ops.push(bars);
      } else if (right) {
        const table = reserve();
        const rows = RATES.map((cells, row) => {
          const tr = reserve();
          ops.push(`/Artifact BMC ${RGB("#1f4e66")} RG ${LEFT} ${y - 8} ${ACROSS} 24 re S EMC`);
          const made = cells.map((cell, column) => tagged(row === 0 || column === 0 ? "TH" : "TD", tr, say(cell, LEFT + 10 + column * 260, y, 11, row === 0 ? "B" : "F"), row === 0 || column === 0 ? `/A<</O/Table/Scope/${row === 0 ? "Column" : "Row"}>>` : ""));
          y -= 24;
          put(tr, `<</Type/StructElem/S/TR/P ${table} 0 R/K[${made.map((cell) => `${cell} 0 R`).join(" ")}]>>`);
          return tr;
        });
        put(table, `<</Type/StructElem/S/Table/P ${whole} 0 R/K[${rows.map((row) => `${row} 0 R`).join(" ")}]>>`);
        top.push(table);
        y -= 12;
      } else ops.push(draw("tarieven", PICTURES.tarieven.height));
    }
    parents.push(`${index}[${held.map((at) => `${at} 0 R`).join(" ")}]`);
    const content = add("", Buffer.from(ops.join("\n"), "latin1"));
    put(page, `<</Type/Page/Parent ${tree} 0 R/MediaBox[0 0 595 842]/StructParents ${index}/Contents ${content} 0 R/Resources<</Font<</F ${font} 0 R/B ${bold} 0 R>>/XObject<<${xobjects}>>>>>>`);
    return page;
  });
  put(catalog, `<</Type/Catalog/Pages ${tree} 0 R/Lang(nl-NL)/MarkInfo<</Marked true>>/StructTreeRoot ${root} 0 R/ViewerPreferences<</DisplayDocTitle true>>>>`);
  put(tree, `<</Type/Pages/Count ${pageObjects.length}/Kids[${pageObjects.map((page) => `${page} 0 R`).join(" ")}]>>`);
  put(root, `<</Type/StructTreeRoot/K ${whole} 0 R/ParentTree<</Nums[${parents.join(" ")}]>>/ParentTreeNextKey ${parents.length}>>`);
  put(whole, `<</Type/StructElem/S/Document/P ${root} 0 R/K[${top.map((at) => `${at} 0 R`).join(" ")}]>>`);
  const info = add(`<</Title(Jaarverslag 2025 van ${name})>>`);
  const parts: Buffer[] = [Buffer.from("%PDF-1.7\n%\xe2\xe3\xcf\xd3\n", "latin1")];
  let at = parts[0]!.length;
  const places = objects.slice(1).map((object, index) => {
    const bytes = Buffer.concat([Buffer.from(`${index + 1} 0 obj\n`), object!, Buffer.from("\nendobj\n")]);
    parts.push(bytes);
    const place = at;
    at += bytes.length;
    return `${String(place).padStart(10, "0")} 00000 n \n`;
  });
  parts.push(Buffer.from(`xref\n0 ${objects.length}\n0000000000 65535 f \n${places.join("")}trailer\n<</Size ${objects.length}/Root ${catalog} 0 R/Info ${info} 0 R>>\nstartxref\n${at}\n%%EOF\n`));
  return Buffer.concat(parts);
}

const browser = await launchBrowser();
try {
  const page = await browser.newPage({ deviceScaleFactor: 2 });
  const shoot = async (width: number, height: number, svg: string): Promise<PNG> => {
    await page.setViewportSize({ width, height });
    await page.setContent(`<body style="margin:0"><svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" font-family="sans-serif" style="display:block;background:#fff">${svg}</svg>`);
    return PNG.sync.read(await page.screenshot());
  };
  const pictures = new Map<string, PNG>([["band", await shoot(640, 120, WAVES(120))]]);
  for (const key of Object.keys(PICTURES) as Picture[]) pictures.set(key, await shoot(widthOf(key), PICTURES[key].height, PICTURES[key].svg));
  for (const site of Object.keys(PDF_SITES) as PdfSite[]) {
    const { name, right } = PDF_SITES[site];
    const letter = name.split(" ")[1]![0]!;
    pictures.set("logo", await shoot(120, 120, `<circle cx="60" cy="60" r="56" fill="#1f4e66"/><path d="M10 84 q 12 -10 25 0 t 25 0 t 25 0 t 25 0" stroke="#8fc0d4" stroke-width="7" fill="none"/><text x="60" y="68" font-size="46" font-weight="700" text-anchor="middle" fill="#fff">${letter}</text>`));
    writeFileSync(join(import.meta.dirname, "sites", site, "jaarverslag-2025.pdf"), report(name, right, pictures));
  }
} finally {
  await browser.close();
}
