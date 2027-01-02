/**
 * Makes the housing plans of the test site on the structure of a long pdf, in memory: the same bytes every time, so
 * nothing is committed. A pdf is written here by hand, because a program that makes tagged pdfs does not make the
 * mistakes the key wants. See key.ts for what is wrong on purpose.
 */
import { STRUCTURE_SITES, type StructureSite } from "./key.ts";

type Table = { rows: string[][]; kind: "plain" | "twoWay"; wrong?: "noHeaders" | "paragraphs" | "noScope" };
type Block =
  | { h: 1 | 2 | 3; text: string; wrong?: "paragraph"; small?: true }
  | { p: string; lead?: string; bold?: true; wrong?: "heading" }
  | { quote: string }
  | { list: string[]; wrong?: "paragraphs" }
  | { contents: string[] }
  | { columns: [string[], string[]]; wrong?: "mixed" }
  | { before: string; aside: string; after: string; wrong?: "between" }
  | Table;

const HOMES = [["Wijk", "Huurwoningen", "Koopwoningen"], ["Centrum", "410", "260"], ["De Kamp", "380", "540"], ["Oosterveld", "150", "720"]];
const RENTS = [["Soort woning", "Huur per maand"], ["Studio", "410 euro"], ["Appartement", "560 euro"], ["Eengezinswoning", "690 euro"]];
const COSTS = [["", "Kosten", "Kosten", "Inkomsten", "Inkomsten"], ["Onderdeel", "2026", "2027", "2026", "2027"], ["Grond", "4,1", "3,8", "2,0", "5,6"], ["Wegen", "1,2", "2,4", "0,3", "0,4"]];

/** The 30 pages. What `wrong` says holds only in the plan of Wilgenbroek. */
const PAGES = (name: string): Block[][] => [
  [{ h: 1, text: `Woonplan 2026 van ${name}` }, { p: "In dit plan leest u waar we huizen willen bouwen, voor wie, en wat dat kost." }],
  [{ h: 2, text: "Inhoud" }, { contents: ["Waarom dit plan", "Wat er nu staat", "Waar we bouwen", "Wie er kan wonen", "Wat het kost", "Hoe het verder gaat"] }],
  [{ h: 2, text: "Waarom dit plan" }, { p: "Er zijn te weinig huizen. Jonge mensen blijven lang bij hun ouders wonen, en wie ouder wordt vindt geen kleiner huis." }, { p: "Daarom maken we afspraken met bouwers en met de woningcorporatie. Dit plan zegt welke." }],
  [{ h: 3, text: "Wat inwoners zeiden" }, { p: "We spraken in het voorjaar met driehonderd inwoners, op de markt en in de bibliotheek. De meesten wilden vooral betaalbare huizen." }],
  [{ h: 3, text: "Wat we eerder deden" }, { p: "Het vorige plan is uit 2019. Van de huizen daarin is ongeveer de helft gebouwd. De rest liep vast op de regels voor stikstof." }],
  [{ h: 2, text: "Wat er nu staat" }, { p: "In onze gemeente staan ruim tweeduizend huizen in drie wijken." }, { quote: "Ik wil hier blijven, maar waar dan?" }, { p: "Dat vroeg een inwoner van tweeëntwintig ons." }],
  [{ h: 3, text: "Oude huizen" }, { p: "Een derde van de huizen is van voor 1970. Veel daarvan zijn slecht geïsoleerd. De corporatie knapt er elk jaar vijftig op." }],
  [{ h: 3, text: "Lege panden" }, { p: "van de winkels in het centrum staat een op de acht leeg. Boven die winkels is plaats voor woningen.", lead: "Goed om te weten:" }, { p: "We praten met de eigenaren. Zij beslissen zelf of ze meedoen." }],
  [{ h: 2, text: "Waar we bouwen" }, { p: "We bouwen het liefst op plekken waar al wegen en winkels zijn." }, { h: 3, text: "Bouwen aan de rand", wrong: "paragraph" }, { p: "Aan de rand van het dorp is ruimte voor tachtig huizen. Het land is van de gemeente. De eerste bewoners kunnen er in 2028 terecht." }],
  [{ h: 3, text: "Bouwen in het centrum" }, { p: "In het centrum slopen we de oude school. Daar komen veertig appartementen met een lift." }],
  [{ h: 3, text: "Twee plekken naast elkaar" }, { columns: [["De school. Het gebouw staat leeg sinds de zomer.", "De sloop begint in maart en duurt zes weken.", "Daarna maken we de grond schoon."], ["Het veld. Hier graast nu nog vee van een boer.", "De boer krijgt ander land, dicht bij de stal.", "In het najaar leggen we de eerste weg aan."]], wrong: "mixed" }],
  [{ h: 2, text: "Wie er kan wonen" }, { p: "Op de wachtlijst staan nu negenhonderd mensen. Gemiddeld wachten zij zeven jaar op een huurhuis in onze gemeente.", wrong: "heading" }, { p: "We willen dat dit in 2030 nog vier jaar is. Dat lukt alleen als er elk jaar honderd huizen bij komen." }],
  [{ h: 3, text: "Huurprijzen nu" }, { p: "In de tabel staat wat een huis bij de corporatie nu gemiddeld kost." }, { rows: RENTS, kind: "plain" }, { p: "De prijzen gaan elk jaar in juli omhoog." }],
  [{ h: 3, text: "Huizen per wijk" }, { p: "De tabel laat per wijk zien hoeveel huizen er zijn." }, { rows: HOMES, kind: "plain", wrong: "noHeaders" }, { p: "In Oosterveld staan dus weinig huurhuizen. Dat willen we veranderen." }],
  [{ h: 3, text: "Jong en oud" }, { columns: [["Jongeren zoeken vooral iets kleins en goedkoops.", "Voor hen maken we studio's boven de winkels."], ["Ouderen zoeken een huis zonder trap.", "Voor hen komen er appartementen met een lift."]] }],
  [{ h: 3, text: "Gezinnen" }, { p: "Gezinnen zoeken een huis met een tuin en een school in de buurt. Aan de rand van het dorp komen vooral zulke huizen." }],
  [{ h: 3, text: "Regels voor de verdeling" }, { p: "Een huis gaat naar wie het langst op de lijst staat. Soms gaat iemand anders voor." }, { h: 3, text: "Wie krijgt voorrang", wrong: "paragraph", small: true }, { p: "Mensen die door ziekte niet in hun huis kunnen blijven, gaan voor. Ook wie in de zorg of op een school werkt, krijgt eerder een huis." }],
  [{ h: 3, text: "Inschrijven" }, { p: "U kunt zich inschrijven bij de corporatie. Dat kost niets." }, { p: "Schrijf u op tijd in, ook als u nu nog niet wilt verhuizen.", bold: true }, { p: "Uw plek op de lijst blijft staan zolang u elk jaar laat weten dat u nog zoekt." }],
  [{ h: 2, text: "Wat het kost" }, { p: "Bouwen is duur. De grond, de wegen en de riolering betalen we zelf. De huizen betalen de bouwer en de corporatie." }],
  [{ h: 3, text: "Huurprijzen straks" }, { p: "Dit worden de prijzen van de nieuwe huurhuizen." }, { rows: RENTS, kind: "plain", wrong: "paragraphs" }, { p: "Wie weinig verdient, kan huurtoeslag krijgen." }],
  [{ h: 3, text: "Geld van het Rijk" }, { before: "We hebben het Rijk om een bijdrage gevraagd, en als we die krijgen dan kunnen we", aside: "Kort gezegd: zonder geld van het Rijk bouwen we later.", after: "al in 2027 beginnen met de wegen aan de rand van het dorp.", wrong: "between" }, { p: "Het antwoord komt in juni." }],
  [{ h: 3, text: "Risico's" }, { p: "De prijs van hout en beton gaat op en neer. Daarom houden we een bedrag achter de hand." }],
  [{ h: 3, text: "Kosten en inkomsten" }, { p: "De bedragen zijn in miljoen euro." }, { rows: COSTS, kind: "twoWay", wrong: "noScope" }, { p: "In 2027 verkopen we de eerste grond. Dan komt er meer geld binnen." }],
  [{ h: 2, text: "Hoe het verder gaat" }, { quote: "Een huis bouw je in een jaar, een wijk in tien." }, { p: "Dat zei de bouwmeester toen we met dit plan begonnen." }],
  [{ h: 3, text: "Besluit van de raad" }, { p: "De gemeenteraad praat in april over dit plan. U kunt daar iets over zeggen. Meld u daarvoor aan bij de griffie." }],
  [{ h: 3, text: "Wat we eerst doen" }, { p: "Na het besluit van de raad gaan we aan de slag. Dit doen we in 2026:" }, { list: ["de oude school slopen", "een bouwer kiezen voor het centrum", "de weg aan de rand tekenen"], wrong: "paragraphs" }, { p: "Elk half jaar vertellen we hoe het gaat." }],
  [{ h: 3, text: "Wat later komt" }, { p: "Vanaf 2028 bouwen we aan de rand van het dorp. Hoe die wijk eruit gaat zien, bedenken we samen met de mensen die er willen wonen." }],
  [{ h: 3, text: "Natuur en water" }, { p: "Een tiende van de nieuwe wijk wordt groen. Regenwater gaat niet in het riool maar naar een vijver." }, { list: ["bomen langs elke straat", "een vijver in het midden", "geen tegels in de voortuin"] }],
  [{ h: 3, text: "Verkeer" }, { p: "Wie in de nieuwe wijk woont, kan met de fiets naar de winkels. De bus stopt er elk half uur." }],
  [{ h: 2, text: "Vragen" }, { p: "Heeft u een vraag over dit plan? Bel ons op werkdagen tussen 9 en 17 uur." }],
];

const escaped = (said: string): string => `(${said.replaceAll("•", "\x95").replace(/[\\()]/g, "\\$&")})`;
const wrapped = (said: string, width: number): string[] => said.split(" ").reduce<string[]>((lines, word) => (`${lines.at(-1)} ${word}`.length <= width || lines.at(-1) === "" ? [...lines.slice(0, -1), `${lines.at(-1)} ${word}`.trim()] : [...lines, word]), [""]);
const LEFT = 60;

/** The housing plan of one site as the bytes of a pdf. */
export function housingPlan(site: StructureSite): Buffer {
  const { name, right } = STRUCTURE_SITES[site];
  const objects: string[] = [""];
  const reserve = (): number => objects.push("") - 1;
  const put = (at: number, body: string): number => ((objects[at] = body), at);
  const [catalog, tree, root, whole] = [reserve(), reserve(), reserve(), reserve()] as const;
  const face = (font: string): number => put(reserve(), `<</Type/Font/Subtype/Type1/BaseFont/${font}/Encoding/WinAnsiEncoding>>`);
  const fonts = `/F ${face("Helvetica")} 0 R/B ${face("Helvetica-Bold")} 0 R`;
  const top: number[] = [];
  const parents: string[] = [];
  const refs = (kids: number[]): string => `[${kids.map((kid) => `${kid} 0 R`).join(" ")}]`;
  const pages = PAGES(name).map((blocks, index) => {
    const page = reserve();
    const held: number[] = [];
    const ops: string[] = [];
    let y = 750;
    const say = (said: string, x: number, at: number, size = 11, bold = false): string => `BT /${bold ? "B" : "F"} ${size} Tf ${x} ${at.toFixed(1)} Td ${escaped(said)} Tj ET`;
    /** One tag around pieces of content. It is not in the tree until it has a place there. */
    const tag = (type: string, parent: number, content: string, extra = ""): number => {
      const at = put(reserve(), `<</Type/StructElem/S/${type}/P ${parent} 0 R/Pg ${page} 0 R/K ${held.length}${extra}>>`);
      ops.push(`/${type} <</MCID ${held.length}>> BDC ${content} EMC`);
      held.push(at);
      return at;
    };
    const group = (type: string, parent: number, fill: (self: number) => number[]): number => {
      const self = reserve();
      return put(self, `<</Type/StructElem/S/${type}/P ${parent} 0 R/K${refs(fill(self))}>>`);
    };
    const lines = (said: string, x = LEFT, size = 11, bold = false, width = 84): string => {
      const all = wrapped(said, width).map((line, row) => say(line, x, y - row * size * 1.45, size, bold));
      y -= all.length * size * 1.45 + 12;
      return all.join(" ");
    };
    for (const block of blocks) {
      const wrong = right || !("wrong" in block) ? undefined : block.wrong;
      if ("h" in block) top.push(tag(wrong ? "P" : `H${block.h}`, whole, lines(block.text, LEFT, block.small ? 11 : [24, 18, 14][block.h - 1]!, true, 40)));
      else if ("p" in block) {
        const lead = block.lead ? `${say(block.lead, LEFT, y, 11, true)} ` : "";
        if (block.lead) {
          const rest = wrapped(block.p, 66);
          const first = say(rest[0]!, LEFT + 103, y);
          y -= 16;
          top.push(tag("P", whole, `${lead}${first} ${rest.length > 1 ? lines(rest.slice(1).join(" ")) : ""}`));
        } else top.push(tag(wrong ? "H3" : "P", whole, lines(block.p, LEFT, 11, block.bold === true)));
      } else if ("quote" in block) top.push(tag("BlockQuote", whole, lines(block.quote, LEFT + 20, 17, true, 46)));
      else if ("list" in block) {
        const item = (said: string): string => lines(`- ${said}`, LEFT + 10);
        if (wrong) for (const said of block.list) top.push(tag("P", whole, item(said)));
        else top.push(group("L", whole, (list) => block.list.map((said) => group("LI", list, (li) => [tag("LBody", li, item(said))]))));
      } else if ("contents" in block) top.push(group("TOC", whole, (toc) => block.contents.map((said, at) => tag("TOCI", toc, lines(`${said} ${".".repeat(70 - said.length)} ${[3, 6, 9, 12, 19, 24][at]}`)))));
      else if ("columns" in block) {
        const start = y;
        const column = (texts: string[], x: number): string[] => {
          y = start;
          return texts.map((said) => lines(said, x, 11, false, 36));
        };
        const [one, two] = [column(block.columns[0], LEFT), column(block.columns[1], LEFT + 245)];
        const inOrder = wrong ? one.flatMap((said, at) => [said, two[at]!]) : [...one, ...two];
        for (const content of inOrder) top.push(tag("P", whole, content));
      } else if ("aside" in block) {
        const first = lines(block.before);
        y += 12;
        const last = lines(block.after);
        ops.push(`/Artifact BMC 0.9 0.94 0.96 rg ${LEFT} ${(y - 14).toFixed(1)} 470 34 re f 0 g EMC`);
        const aside = lines(block.aside, LEFT + 12);
        if (wrong) top.push(tag("P", whole, first), tag("P", whole, aside), tag("P", whole, last));
        else top.push(tag("P", whole, `${first} ${last}`), tag("P", whole, aside));
      } else {
        const { rows, kind } = block;
        const wide = kind === "twoWay" ? 95 : 155;
        const headRows = kind === "twoWay" ? 2 : 1;
        const draw = (cells: string[], row: number): string[] => cells.map((cell, column) => say(cell, LEFT + column * wide, y, 11, row < headRows));
        const line = (): void => void ops.push(`/Artifact BMC 0.5 w ${LEFT} ${(y - 6).toFixed(1)} m ${LEFT + 470} ${(y - 6).toFixed(1)} l S EMC`);
        if (wrong === "paragraphs") {
          rows.forEach((cells, row) => {
            for (const content of draw(cells, row)) top.push(tag("P", whole, content));
            line();
            y -= 22;
          });
        } else {
          top.push(group("Table", whole, (table) => rows.map((cells, row) => group("TR", table, (tr) => {
            const made = draw(cells, row).map((content, column) => {
              const heads = wrong !== "noHeaders" && (row < headRows || (kind === "twoWay" && column === 0));
              const scope = kind === "twoWay" && heads && !wrong ? `/A<</O/Table/Scope/${row < headRows ? "Column" : "Row"}>>` : "";
              return tag(heads ? "TH" : "TD", tr, content, scope);
            });
            line();
            y -= 22;
            return made;
          }))));
        }
        y -= 10;
      }
    }
    if (index > 0) ops.push(`/Artifact BMC ${say("Woonplan 2026", LEFT, 36, 9)} ${say(String(index + 1), 515, 36, 9)} EMC`);
    parents.push(`${index}${refs(held)}`);
    const content = ops.join("\n");
    const stream = put(reserve(), `<</Length ${Buffer.byteLength(content, "latin1")}>>\nstream\n${content}\nendstream`);
    return put(page, `<</Type/Page/Parent ${tree} 0 R/MediaBox[0 0 595 842]/StructParents ${index}/Contents ${stream} 0 R/Resources<</Font<<${fonts}>>>>>>`);
  });
  put(catalog, `<</Type/Catalog/Pages ${tree} 0 R/Lang(nl-NL)/MarkInfo<</Marked true>>/StructTreeRoot ${root} 0 R/ViewerPreferences<</DisplayDocTitle true>>>>`);
  put(tree, `<</Type/Pages/Count ${pages.length}/Kids${refs(pages)}>>`);
  put(root, `<</Type/StructTreeRoot/K ${whole} 0 R/ParentTree<</Nums[${parents.join(" ")}]>>/ParentTreeNextKey ${parents.length}>>`);
  put(whole, `<</Type/StructElem/S/Document/P ${root} 0 R/K${refs(top)}>>`);
  const info = put(reserve(), `<</Title(Woonplan 2026 van ${name})>>`);
  let out = "%PDF-1.7\n%\xe2\xe3\xcf\xd3\n";
  const places = objects.slice(1).map((object, index) => {
    const place = `${String(out.length).padStart(10, "0")} 00000 n \n`;
    out += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return place;
  });
  const end = out.length;
  out += `xref\n0 ${objects.length}\n0000000000 65535 f \n${places.join("")}trailer\n<</Size ${objects.length}/Root ${catalog} 0 R/Info ${info} 0 R>>\nstartxref\n${end}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}
