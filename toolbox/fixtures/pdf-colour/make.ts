/**
 * Makes the green plans of the test site on colour, in memory: the same bytes every time, so nothing is committed. The
 * pdf is written by hand, as the other test sites with a pdf do. See key.ts for what is wrong on purpose.
 */
import { COLOUR_SITES, type ColourSite } from "./key.ts";

/** The widths of Helvetica from the space on, in thousandths of the size. */
const WIDTHS = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, ...Array<number>(10).fill(556), 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500];
const widthOf = (said: string, size: number): number => ([...said].reduce((sum, sign) => sum + (WIDTHS[sign.charCodeAt(0) - 32] ?? 556), 0) * size) / 1000;
const escaped = (said: string): string => `(${said.replace(/[\\()]/g, "\\$&")})`;
const wrapped = (said: string, width: number, size: number): string[] => said.split(" ").reduce<string[]>((lines, word) => (lines.length > 0 && widthOf(`${lines.at(-1)} ${word}`, size) <= width ? [...lines.slice(0, -1), `${lines.at(-1)} ${word}`] : [...lines, word]), []);
const fill = (colour: string): string => `${[0, 2, 4].map((at) => (Number.parseInt(colour.slice(at, at + 2), 16) / 255).toFixed(3)).join(" ")} rg`;
const stroke = (colour: string): string => fill(colour).replace("rg", "RG");
const box = (colour: string, x: number, y: number, width: number, height: number): string => `${fill(colour)} ${x} ${y} ${width} ${height} re f`;
const round = (colour: string, x: number, y: number, radius: number): string => `${stroke(colour)} ${radius * 2} w 1 J ${x} ${y} m ${x} ${y} l S 0 J`;

const INK = "1b1f1c";
const LEFT = 60;
const WIDE = 470;

interface Style {
  size?: number;
  bold?: boolean;
  colour?: string;
  /** The name of a graphics state, of a font. */
  state?: string;
  font?: string;
}

/** What the pages are drawn with: each call adds content and a tag. `y` is where the next line comes. */
interface Pen {
  y: number;
  say(said: string, x: number, y: number, style?: Style): string;
  tag(type: string, content: string, extra?: string): void;
  lines(type: string, said: string, style?: Style): void;
  artifact(content: string): void;
  link(said: string, x: number, y: number, style: Style, to: string): string;
  table(rows: string[][], mark: (row: number, x: number, y: number) => string): void;
  /** A link and the text around it in one paragraph on one line. */
  sentence(before: string, link: string, after: string, style: Style, underline: boolean): void;
}

const PAGES = (name: string, right: boolean): ((pen: Pen) => void)[] => [
  (pen) => {
    pen.artifact([round("e4f0e4", 480, 180, 90), round("eef6ee", 400, 110, 60), round("dcebdc", 540, 320, 40)].join(" "));
    const place = name.replace("Gemeente ", "");
    pen.tag("Figure", `${box("2f7d4f", LEFT, 700, 34, 34)} ${pen.say(place, LEFT + 42, 710, { size: 15, bold: true, colour: "7cc096" })}`, `/Alt(${name})`);
    pen.y = 620;
    pen.lines("H1", `Groenplan 2026 van ${name}`, { size: 24, bold: true });
    pen.lines("P", "In dit plan leest u welke bomen, parken en bermen we dit jaar aanpakken, en wat dat kost.");
  },
  (pen) => {
    pen.lines("H2", "Waarom dit plan", { size: 18, bold: true });
    pen.lines("P", "Groen in de straat houdt de stad koel. Het neemt water op als het hard regent, en mensen gaan er graag naar buiten.");
    pen.lines("BlockQuote", "Sinds er bomen staan, zitten we weer voor de deur.", { colour: "1f6b3f" });
    pen.lines("P", "Dat zei een bewoner van de Molenweg vorig jaar tegen ons.");
  },
  (pen) => {
    pen.lines("H2", "Wat we vorig jaar deden", { size: 18, bold: true });
    pen.lines("P", "We plantten tweehonderd bomen. Van die bomen zijn er twaalf doodgegaan, vooral door de droge zomer. Die vervangen we dit najaar.", { colour: right ? "595959" : "949494" });
    pen.lines("P", "Ook maakten we drie schoolpleinen groener. De kinderen kozen zelf de planten.");
  },
  (pen) => {
    pen.lines("H2", "Zelf aan de slag", { size: 18, bold: true });
    pen.lines("P", "Wilt u tegels uit uw tuin halen? Dan betalen wij een deel van de planten.");
    pen.sentence("U kunt tot september ", "subsidie voor uw tuin aanvragen", " bij de gemeente.", { colour: "0b4f6c" }, right);
    pen.lines("P", "U hoort binnen drie weken of u geld krijgt.");
  },
  (pen) => {
    pen.lines("H2", "Water in de straat", { size: 18, bold: true });
    pen.artifact(box(right ? "d5ece4" : "6fb39f", LEFT, pen.y - 16, WIDE, 34));
    pen.lines("P", "Bij zware regen loopt de Beekstraat nog elk jaar onder water.", { colour: right ? INK : "ffffff" });
    pen.y -= 14;
    pen.lines("P", "Daarom leggen we daar een berm aan die lager ligt dan de weg. Het water zakt er in een dag in de grond.");
  },
  (pen) => {
    pen.lines("H2", "Maaien", { size: 18, bold: true });
    pen.lines("P", "We maaien de bermen twee keer per jaar. Zo krijgen bloemen de tijd om zaad te maken, en vinden bijen langer eten.");
    pen.lines("P", "Bij kruisingen maaien we vaker, omdat u daar goed moet kunnen kijken.", { state: right ? "Strong" : "Weak", colour: "000000" });
  },
  (pen) => {
    pen.lines("H2", "Straten met nieuwe bomen", { size: 18, bold: true });
    pen.lines("P", right ? "Achter de straten van dit jaar staat dat erbij. De andere volgen in 2027." : "De rode straten zijn dit jaar aan de beurt. De andere volgen in 2027.");
    for (const [street, now] of [["Molenweg", false], ["Kerkstraat", true], ["Beekstraat", false], ["Lindelaan", true], ["Dorpsplein", false]] as const) pen.lines("P", `${street}${right && now ? " (dit jaar)" : ""}`, now ? { colour: "b3261e" } : {});
  },
  (pen) => {
    pen.lines("H2", "Bomen per wijk", { size: 18, bold: true });
    pen.lines("P", "De grafiek laat zien hoeveel bomen er in elke wijk bij komen.");
    const colours = ["2f7d4f", "b3261e", "8a5a00"];
    const wards = ["Noord", "Midden", "Zuid"];
    const bars = wards.map((ward, at) => `${box(colours[at]!, LEFT + 20 + at * 100, 400, 60, [120, 70, 170][at]!)} ${right ? pen.say(ward, LEFT + 24 + at * 100, 384) : ""}`);
    const legend = right ? [] : wards.map((ward, at) => `${box(colours[at]!, LEFT + 350, 540 - at * 22, 12, 12)} ${pen.say(ward, LEFT + 370, 541 - at * 22)}`);
    pen.tag("Figure", [...bars, ...legend].join(" "), "/Alt(Staafdiagram. Noord krijgt 120 bomen, Midden 70 en Zuid 170.)");
  },
  (pen) => {
    pen.lines("H2", "Groen per inwoner", { size: 18, bold: true });
    pen.lines("P", "Het aantal meters groen per inwoner stijgt sinds 2022.");
    const steps = [0, 1, 2, 3];
    pen.artifact(steps.map((step) => `${stroke("dddddd")} 0.7 w ${LEFT + 40} ${400 + step * 45} m ${LEFT + 400} ${400 + step * 45} l S`).join(" "));
    const points = [20, 48, 90, 128].map((value, at) => `${LEFT + 50 + at * 110} ${400 + value}`);
    const labels = [...steps.map((step) => pen.say(String(step * 10), LEFT + 12, 396 + step * 45)), ...steps.map((step) => pen.say(String(2022 + step), LEFT + 38 + step * 110, 380))];
    pen.tag("Figure", `${stroke(right ? "1f6b3f" : "bfe0cb")} 3 w ${points.map((point, at) => `${point} ${at === 0 ? "m" : "l"}`).join(" ")} S ${labels.join(" ")}`, "/Alt(Lijndiagram. Het groen per inwoner stijgt van 4 meter in 2022 naar 28 meter in 2025.)");
  },
  (pen) => {
    pen.lines("H2", "Hoe staat het ervoor", { size: 18, bold: true });
    pen.lines("P", right ? "In de tabel staat per werk of het op tijd klaar is." : "In de tabel staat per werk of het op tijd klaar is: groen is op tijd, rood is te laat.");
    const late = [false, true, false, true];
    pen.table([["Werk", "Stand"], ["Park aan de Beek", ""], ["Bomen Lindelaan", ""], ["Berm Beekstraat", ""], ["Schoolplein Zuid", ""]], (row, x, y) => `${round(late[row - 1] ? "b3261e" : "2f7d4f", x + 5, y + 4, 5)}${right ? ` ${pen.say(late[row - 1] ? "te laat" : "op tijd", x + 18, y)}` : ""}`);
  },
  (pen) => {
    pen.lines("H2", "Het nieuwe park", { size: 18, bold: true });
    pen.lines("P", "Het gekleurde vlak op de plattegrond is het nieuwe park.");
    const roads = `${stroke("444444")} 2 w ${LEFT + 20} 380 m ${LEFT + 420} 380 l S ${LEFT + 20} 560 m ${LEFT + 420} 560 l S ${LEFT + 210} 340 m ${LEFT + 210} 600 l S`;
    pen.tag("Figure", `${roads} ${box(right ? "4d8a5f" : "eaf4ec", LEFT + 222, 392, 180, 156)} ${pen.say("Beekstraat", LEFT + 30, 366)} ${pen.say("Molenweg", LEFT + 30, 566)} ${pen.say("Kerkstraat", LEFT + 216, 590)}`, "/Alt(Plattegrond. Het nieuwe park ligt ten oosten van de Kerkstraat, tussen de Beekstraat en de Molenweg.)");
  },
  (pen) => {
    pen.lines("H2", "Meer lezen", { size: 24, bold: true, colour: "8a8a8a" });
    for (const [at, said] of ["Bomen in de buurt", "Regels voor kappen", "Kaart van alle parken"].entries()) {
      pen.tag("Link", pen.link(said, LEFT, pen.y, { colour: "0b4f6c" }, `https://www.voorbeeld.nl/${at}`), "/LINK");
      pen.y -= 26;
    }
  },
  (pen) => {
    pen.lines("H2", "Wat het kost", { size: 18, bold: true });
    pen.artifact(`q ${LEFT} ${pen.y - 22} ${WIDE} 44 re W n /${right ? "Deep" : "Fading"} sh Q`);
    pen.lines("P", "Dit jaar geven we een half miljoen uit aan groen, het meeste aan bomen.", { colour: "ffffff" });
    pen.y -= 20;
    pen.lines("P", "Het geld komt voor een derde van de provincie.");
  },
  (pen) => {
    pen.lines("H2", "Niet eens met het plan", { size: 18, bold: true });
    pen.lines("P", "Dan kunt u bezwaar maken. Dat doet u binnen zes weken na het besluit van de gemeenteraad over dit plan.", { font: right ? "Known" : "Unknown" });
    pen.lines("P", "Bellen kan ook, op werkdagen tussen 9 en 17 uur.");
  },
];

/** The green plan of one site as the bytes of a pdf. */
export function greenPlan(site: ColourSite): Buffer {
  const { name, right } = COLOUR_SITES[site];
  const objects: string[] = [""];
  const reserve = (): number => objects.push("") - 1;
  const put = (at: number, body: string): number => ((objects[at] = body), at);
  const stream = (content: string, extra = ""): number => put(reserve(), `<<${extra}/Length ${content.length}>>\nstream\n${content}\nendstream`);
  const [catalog, tree, root, whole] = [reserve(), reserve(), reserve(), reserve()] as const;
  const face = (font: string): number => put(reserve(), `<</Type/Font/Subtype/Type1/BaseFont/${font}/Encoding/WinAnsiEncoding>>`);
  const plain = face("Helvetica");
  // Two fonts of drawn letters with names that say nothing. Each letter has the number of the next one; only Known says which it is.
  const signs = [..." .,abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"];
  const codeOf = (sign: string): number => sign.charCodeAt(0) + 1;
  const first = Math.min(...signs.map(codeOf));
  const last = Math.max(...signs.map(codeOf));
  const range = Array.from({ length: last - first + 1 }, (_sign, at) => String.fromCharCode(first + at - 1));
  const drawnSigns = range.map((sign) => stream(`${WIDTHS[sign.charCodeAt(0) - 32]} 0 0 -250 1000 1000 d1 BT /F 1000 Tf ${escaped(sign)} Tj ET`));
  const toUnicode = stream(`/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /Known def /CMapType 2 def 1 begincodespacerange <00> <FF> endcodespacerange 1 beginbfrange <${first.toString(16)}> <${last.toString(16)}> <${(first - 1).toString(16).padStart(4, "0")}> endbfrange endcmap CMapName currentdict /CMap defineresource pop end end`);
  const drawnFont = (extra: string): number => put(reserve(), `<</Type/Font/Subtype/Type3/FontBBox[0 -250 1000 1000]/FontMatrix[0.001 0 0 0.001 0 0]/FirstChar ${first}/LastChar ${last}/Widths[${range.map((sign) => WIDTHS[sign.charCodeAt(0) - 32]).join(" ")}]/Resources<</Font<</F ${plain} 0 R>>>>/CharProcs<<${drawnSigns.map((at, index) => `/teken${index} ${at} 0 R`).join("")}>>/Encoding<</Type/Encoding/Differences[${first}${range.map((_sign, index) => `/teken${index}`).join("")}]>>${extra}>>`);
  const fonts = `/F ${plain} 0 R/B ${face("Helvetica-Bold")} 0 R/Known ${drawnFont(`/ToUnicode ${toUnicode} 0 R`)} 0 R/Unknown ${drawnFont("")} 0 R`;
  const shade = (from: string, to: string): string => `<</ShadingType 2/ColorSpace/DeviceRGB/Coords[${LEFT} 0 ${LEFT + WIDE} 0]/Function<</FunctionType 2/Domain[0 1]/C0[${fill(from).slice(0, -3)}]/C1[${fill(to).slice(0, -3)}]/N 1>>>>`;
  const resources = `<</Font<<${fonts}>>/ExtGState<</Strong<</ca 0.8>>/Weak<</ca 0.4>>/Full<</ca 1>>>>/Shading<</Deep ${shade("12402a", "2f6b45")}/Fading ${shade("2f7d4f", "e8f5ec")}>>>>`;

  const top: number[] = [];
  const parents: string[] = [];
  const annotations: string[] = [];
  const refs = (kids: number[]): string => `[${kids.map((kid) => `${kid} 0 R`).join(" ")}]`;
  const all = PAGES(name, right);
  const pages = all.map((fillPage, index) => {
    const page = reserve();
    const held: number[] = [];
    const ops: string[] = [];
    const here: number[] = [];
    let last: number | null = null;
    const add = (type: string, parent: number, content: string, extra = "", kids = ""): number => {
      const at = put(reserve(), `<</Type/StructElem/S/${type}/P ${parent} 0 R/Pg ${page} 0 R/K[${held.length}${kids}]${extra}>>`);
      ops.push(`/${type} <</MCID ${held.length}>> BDC ${content} EMC`);
      held.push(at);
      return at;
    };
    const group = (type: string, parent: number, make: (self: number) => number[]): number => {
      const self = reserve();
      return put(self, `<</Type/StructElem/S/${type}/P ${parent} 0 R/K${refs(make(self))}>>`);
    };
    /** The tag of the annotation that was made last: its key into the parent tree comes after those of the pages. */
    const linkTag = (parent: number, content: string): number => {
      const at = add("Link", parent, content, "", `<</Type/OBJR/Obj ${last} 0 R>>`);
      annotations.push(`${all.length + annotations.length} ${at} 0 R`);
      return at;
    };
    const pen: Pen = {
      y: 740,
      say: (said, x, y, { size = 11, bold = false, colour = INK, state, font } = {}) => `${state ? `/${state} gs ` : ""}${fill(colour)} BT /${font ?? (bold ? "B" : "F")} ${size} Tf ${x.toFixed(1)} ${y.toFixed(1)} Td ${escaped(font ? [...said].map((sign) => String.fromCharCode(codeOf(sign))).join("") : said)} Tj ET${state ? " /Full gs" : ""}`,
      tag: (type, content, extra = "") => void top.push(extra === "/LINK" ? linkTag(whole, content) : add(type, whole, content, extra)),
      lines: (type, said, style = {}) => {
        const size = style.size ?? 11;
        const rows = wrapped(said, style.size ? WIDE * 0.9 : WIDE, size);
        pen.tag(type, rows.map((row, at) => pen.say(row, LEFT, pen.y - at * size * 1.45, style)).join(" "));
        pen.y -= rows.length * size * 1.45 + 12;
      },
      artifact: (content) => void ops.push(`/Artifact BMC ${content} EMC`),
      link: (said, x, y, style, to) => {
        last = put(reserve(), `<</Type/Annot/Subtype/Link/Border[0 0 0]/F 4/Rect[${x.toFixed(1)} ${(y - 3).toFixed(1)} ${(x + widthOf(said, 11)).toFixed(1)} ${(y + 10).toFixed(1)}]/Contents ${escaped(said)}/StructParent ${all.length + annotations.length}/A<</S/URI/URI(${to})>>>>`);
        here.push(last);
        return pen.say(said, x, y, style);
      },
      table: (rows, mark) => {
        top.push(group("Table", whole, (table) => rows.map((cells, row) => group("TR", table, (tr) => {
          const made = cells.map((cell, column) => add(row === 0 ? "TH" : "TD", tr, cell === "" ? mark(row, LEFT + column * 200, pen.y) : pen.say(cell, LEFT + column * 200, pen.y, { bold: row === 0 }), row === 0 ? "/A<</O/Table/Scope/Column>>" : ""));
          pen.artifact(`${stroke("999999")} 0.5 w ${LEFT} ${pen.y - 7} m ${LEFT + 400} ${pen.y - 7} l S`);
          pen.y -= 24;
          return made;
        }))));
      },
      sentence: (before, said, after, style, underline) => {
        const at = LEFT + widthOf(before, 11);
        const end = at + widthOf(said, 11);
        const self = reserve();
        const kids = [add("Span", self, pen.say(before, LEFT, pen.y))];
        kids.push(linkTag(self, `${pen.link(said, at, pen.y, style, "https://www.voorbeeld.nl/subsidie")}${underline ? ` ${stroke(style.colour!)} 0.8 w ${at.toFixed(1)} ${(pen.y - 2).toFixed(1)} m ${end.toFixed(1)} ${(pen.y - 2).toFixed(1)} l S` : ""}`));
        kids.push(add("Span", self, pen.say(after, end, pen.y)));
        top.push(put(self, `<</Type/StructElem/S/P/P ${whole} 0 R/K${refs(kids)}>>`));
        pen.y -= 28;
      },
    };
    fillPage(pen);
    if (index > 0) pen.artifact(`${pen.say("Groenplan 2026", LEFT, 36, { size: 9 })} ${pen.say(String(index + 1), 515, 36, { size: 9 })}`);
    parents.push(`${index}${refs(held)}`);
    return put(page, `<</Type/Page/Parent ${tree} 0 R/MediaBox[0 0 595 842]/Tabs/S/StructParents ${index}/Contents ${stream(ops.join("\n"))} 0 R/Resources${resources}${here.length > 0 ? `/Annots${refs(here)}` : ""}>>`);
  });
  put(catalog, `<</Type/Catalog/Pages ${tree} 0 R/Lang(nl-NL)/MarkInfo<</Marked true>>/StructTreeRoot ${root} 0 R/ViewerPreferences<</DisplayDocTitle true>>>>`);
  put(tree, `<</Type/Pages/Count ${pages.length}/Kids${refs(pages)}>>`);
  put(root, `<</Type/StructTreeRoot/K ${whole} 0 R/ParentTree<</Nums[${[...parents, ...annotations].join(" ")}]>>/ParentTreeNextKey ${parents.length + annotations.length}>>`);
  put(whole, `<</Type/StructElem/S/Document/P ${root} 0 R/K${refs(top)}>>`);
  const info = put(reserve(), `<</Title(Groenplan 2026 van ${name})>>`);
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
