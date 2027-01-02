/**
 * Makes the application forms of the test site, in memory: the same bytes every time, so nothing is committed. The pdf
 * is written by hand, as the other test sites with a pdf do. See key.ts for what is wrong on purpose. The button that
 * sends leads to an address that does not exist.
 */
import { FORM_SITES, type FormSite } from "./key.ts";

/** The widths of Helvetica from the space on, in thousandths of the size. */
const WIDTHS = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, ...Array<number>(10).fill(556), 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500];
const widthOf = (said: string, size: number): number => ([...said].reduce((sum, sign) => sum + (WIDTHS[sign.charCodeAt(0) - 32] ?? 556), 0) * size) / 1000;
const escaped = (said: string): string => `(${said.replace(/[\\()]/g, "\\$&")})`;
const wrapped = (said: string, width: number, size: number): string[] => said.split(" ").reduce<string[]>((lines, word) => (lines.length > 0 && widthOf(`${lines.at(-1)} ${word}`, size) <= width ? [...lines.slice(0, -1), `${lines.at(-1)} ${word}`] : [...lines, word]), []);

const LEFT = 60;
const WIDE = 470;
const INK = "0.1 0.12 0.11 rg";

interface Field {
  /** What assistive technology gets; none when left out. */
  tip?: string;
  /** Entries of the field and its widget, as the file writes them. */
  more?: string;
  width?: number;
  height?: number;
  /** Text that is drawn in the field. */
  shows?: string;
  /** Left out of the tags. */
  untagged?: boolean;
  hidden?: boolean;
  /** Where Tab and the tags come to this field, on its own page; the order of writing when left out. */
  turn?: number;
}

interface Pen {
  y: number;
  heading(said: string): void;
  say(said: string): void;
  /** A text over a field, and the field under it. */
  text(id: string, label: string | null, field: Field, x?: number): void;
  choice(kind: "check" | "radio", id: string, label: string, field: Field): void;
  button(id: string, caption: string, field: Field): void;
  /** A line to sign on paper. */
  dots(label: string): void;
}

const script = (event: string, code: string): string => `/${event}<</S/JavaScript/JS${escaped(code)}>>`;
const actions = (...events: string[]): string => `/AA<<${events.join("")}>>`;
const REQUIRED = "/Ff 2";

const PAGES = (name: string, right: boolean): ((pen: Pen) => void)[] => [
  (pen) => {
    pen.heading(`Vergunning voor een evenement, ${name}`);
    pen.say("Met dit formulier vraagt u een vergunning aan voor een evenement in de open lucht. Het invullen kost ongeveer tien minuten.");
    pen.say("Velden met een sterretje (*) moet u invullen. De andere velden mag u leeg laten.");
  },
  (pen) => {
    pen.heading("Uw gegevens");
    pen.text("naam", "Voornaam en achternaam *", { tip: "Voornaam en achternaam, verplicht", more: REQUIRED });
    pen.text("mail", right ? "E-mailadres *" : "E-mailadres", { tip: right ? "E-mailadres, verplicht" : "E-mailadres", more: REQUIRED });
    pen.text("telefoon", "Telefoonnummer", right ? { tip: "Telefoonnummer" } : {});
  },
  (pen) => {
    pen.heading("Het evenement");
    pen.text("evenement", "Naam van het evenement", { tip: "Naam van het evenement" });
    pen.text("datum", right ? "Datum (dd-mm-jjjj) *" : "Datum *", { tip: right ? "Datum, als dd-mm-jjjj, verplicht" : "Datum, verplicht", width: 140, more: `${REQUIRED}${actions(script("K", 'AFDate_KeystrokeEx("dd-mm-yyyy");'), script("F", 'AFDate_FormatEx("dd-mm-yyyy");'))}` });
  },
  (pen) => {
    pen.heading("Eten en drinken");
    pen.say("Voor een kraam met eten gelden regels over afval en brandgevaar.");
    pen.y -= 20;
    if (right) pen.say("Verkoopt u eten of drinken?");
    pen.choice("radio", "eten", "Ja", { tip: right ? "Verkoopt u eten of drinken? Ja" : "Ja" });
    pen.choice("radio", "eten", "Nee", { tip: right ? "Verkoopt u eten of drinken? Nee" : "Nee" });
  },
  (pen) => {
    pen.heading("Bezoekers en medewerkers");
    pen.text("bezoekers", "Aantal bezoekers (hooguit 5000) *", { tip: "Aantal bezoekers, hooguit 5000, verplicht", width: 140, more: `${REQUIRED}${actions(script("V", "hooguit(5000);"))}` });
    pen.text("medewerkers", "Aantal medewerkers", { tip: right ? "Aantal medewerkers" : "Tekst12", width: 140 });
  },
  (pen) => {
    pen.heading("Tijden");
    pen.say("Na 23.00 uur mag er geen evenement meer zijn.");
    pen.text("begin", "Begintijd (uu:mm)", { tip: "Begintijd, als uu:mm", width: 140 });
    pen.text("eind", "Eindtijd (uu:mm, niet later dan 23:00)", { tip: "Eindtijd, als uu:mm, niet later dan 23:00", width: 140, more: actions(script("V", right ? 'if (event.value > "23:00") { app.alert("Eindtijd: kies een tijd die niet later is dan 23:00."); event.rc = false; }' : 'event.target.fillColor = event.value > "23:00" ? color.red : color.white;')) });
  },
  (pen) => {
    pen.heading("Waar is het evenement");
    pen.text("straat", "Straat", { tip: "Straat", turn: 1 });
    pen.text("huisnummer", "Huisnummer", { tip: "Huisnummer", width: 100, turn: right ? 2 : 4 });
    pen.text("postcode", "Postcode (1234 AB)", { tip: "Postcode, als 1234 AB", width: 100, turn: right ? 3 : 5 });
    pen.text("plaats", "Plaats", { tip: "Plaats", turn: right ? 4 : 3 });
  },
  (pen) => {
    pen.heading("Wie kunnen wij bellen op de dag zelf");
    const start = pen.y;
    for (const [at, who] of ["contactpersoon", "reserve"].entries()) {
      pen.y = start;
      for (const what of ["Naam", "Telefoonnummer", "E-mailadres"]) pen.text(`${who}-${what}`, `${what} ${who}`, { tip: `${what} ${who}`, width: 200, ...(!right && at === 1 && what === "E-mailadres" ? { untagged: true } : {}) }, LEFT + at * 250);
    }
  },
  (pen) => {
    pen.heading("Regels");
    pen.say("U ruimt na afloop al het afval op en houdt de weg vrij voor de brandweer.");
    const agree = "Ik houd mij aan de regels";
    if (right) pen.choice("check", "akkoord", agree, { tip: agree });
    else pen.choice("check", "akkoord", agree, { tip: agree, more: `/FT/Btn/Ff 65536/A<</S/JavaScript/JS${escaped('var aan = this.getField("staat"); aan.value = aan.value == "x" ? "" : "x"; event.target.buttonSetCaption(aan.value);')}>>` });
  },
  (pen) => {
    pen.heading("Geluid");
    pen.say("Maakt u muziek? Lees dan eerst hoe hard die mag staan.");
    const show = 'app.alert("Muziek mag tot 22 uur, en niet harder dan 80 decibel bij de gevel van een huis.");';
    pen.button("uitleg", "Uitleg over geluid", { more: right ? `/A<</S/JavaScript/JS${escaped(show)}>>` : actions(script("E", show)) });
    const ask = "Beschrijf welke muziek u maakt";
    pen.text("muziek", right ? ask : null, { tip: ask, height: 90, ...(right ? {} : { shows: ask, more: `/V${escaped(ask)}/DV${escaped(ask)}` }) });
  },
  (pen) => {
    pen.heading("Betalen en versturen");
    pen.say("De aanvraag kost 85 euro. Wij schrijven het bedrag af.");
    pen.text("iban", "Rekeningnummer (bijvoorbeeld NL00 BANK 0123 4567 89) *", { tip: "Rekeningnummer, bijvoorbeeld NL00 BANK 0123 4567 89, verplicht", more: `${REQUIRED}${actions(script("V", `if (!/^NL\\d{2} ?[A-Z]{4}/.test(event.value)) { app.alert("${right ? "Rekeningnummer: begin met NL, twee cijfers en vier letters." : "Fout."}"); event.rc = false; }`))}` });
    pen.text("staat", null, { hidden: true });
    pen.button("versturen", "Versturen", { more: "/A<</S/SubmitForm/F<</FS/URL/F(https://formulier.voorbeeld.invalid/aanvraag)>>/Flags 4>>" });
  },
  (pen) => {
    pen.heading("Liever op papier");
    pen.say("U mag dit formulier ook afdrukken en opsturen. Zet dan hieronder uw handtekening. Verstuurt u het formulier op het scherm, dan is een handtekening niet nodig.");
    pen.dots("Plaats en datum");
    pen.dots("Handtekening");
  },
];

/** The form of one site as the bytes of a pdf. */
export function applicationForm(site: FormSite): Buffer {
  const { name, right } = FORM_SITES[site];
  const objects: string[] = [""];
  const reserve = (): number => objects.push("") - 1;
  const put = (at: number, body: string): number => ((objects[at] = body), at);
  const stream = (content: string, extra = ""): number => put(reserve(), `<<${extra}/Length ${content.length}>>\nstream\n${content}\nendstream`);
  const refs = (kids: number[]): string => `[${kids.map((kid) => `${kid} 0 R`).join(" ")}]`;
  const [catalog, tree, root, whole] = [reserve(), reserve(), reserve(), reserve()] as const;
  const face = (font: string): number => put(reserve(), `<</Type/Font/Subtype/Type1/BaseFont/${font}/Encoding/WinAnsiEncoding>>`);
  const resources = `<</Font<</F ${face("Helvetica")} 0 R/B ${face("Helvetica-Bold")} 0 R>>>>`;
  const functions = stream(`function hooguit(most) {\n  // Meer bezoekers vraagt een andere vergunning.\n  if (Number(event.value) > most) {\n    ${right ? 'app.alert("Aantal bezoekers: vul een getal in tot en met " + most + ".");\n    ' : ""}event.rc = false;\n  }\n}`);

  const top: number[] = [];
  const parents: string[] = [];
  const annotations: string[] = [];
  const fields: number[] = [];
  const sets = new Map<string, { at: number; kids: number[] }>();
  const all = PAGES(name, right);
  const pages = all.map((fillPage, index) => {
    const page = reserve();
    const held: number[] = [];
    const ops: string[] = [];
    const here: { at: number; turn: number; tag: (() => void) | null }[] = [];
    const draw = (said: string, x: number, y: number, size = 11, bold = false): string => `${INK} BT /${bold ? "B" : "F"} ${size} Tf ${x.toFixed(1)} ${y.toFixed(1)} Td ${escaped(said)} Tj ET`;
    const add = (type: string, content: string): void => {
      top.push(put(reserve(), `<</Type/StructElem/S/${type}/P ${whole} 0 R/Pg ${page} 0 R/K ${held.length}>>`));
      ops.push(`/${type} <</MCID ${held.length}>> BDC ${content} EMC`);
      held.push(top.at(-1)!);
    };
    const look = (width: number, height: number, content: string): number => stream(content, `/Type/XObject/Subtype/Form/BBox[0 0 ${width} ${height}]/Resources${resources}`);
    /** The widget of a field, which is the field itself unless it has a parent. */
    const widget = (x: number, y: number, width: number, height: number, entries: string, { tip, more = "", untagged, hidden, turn }: Field): number => {
      const at = reserve();
      const key = all.length + annotations.length;
      if (!hidden && !untagged) annotations.push("");
      const own = more.replace("/FT/Btn", "");
      put(at, `<</Type/Annot/Subtype/Widget/F ${hidden ? 2 : 4}/P ${page} 0 R/Rect[${x} ${y} ${x + width} ${y + height}]${tip ? `/TU${escaped(tip)}` : ""}${entries}${own}${hidden || untagged ? "" : `/StructParent ${key}`}>>`);
      here.push({ at, turn: turn ?? here.length + 1, tag: hidden || untagged ? null : () => {
        const element = put(reserve(), `<</Type/StructElem/S/Form/P ${whole} 0 R/Pg ${page} 0 R/K<</Type/OBJR/Obj ${at} 0 R>>>>`);
        annotations[key - all.length] = `${key} ${element} 0 R`;
        top.push(element);
      } });
      return at;
    };
    const edge = (width: number, height: number): string => `1 1 1 rg 0.3 0.3 0.3 RG 1 w 0.5 0.5 ${width - 1} ${height - 1} re B`;
    const pen: Pen = {
      y: 750,
      heading: (said) => {
        for (const row of wrapped(said, WIDE, 20)) {
          add(index === 0 ? "H1" : "H2", draw(row, LEFT, pen.y, 20, true));
          pen.y -= 28;
        }
        pen.y -= 10;
      },
      say: (said) => {
        const rows = wrapped(said, WIDE, 11);
        add("P", rows.map((row, at) => draw(row, LEFT, pen.y - at * 16)).join(" "));
        pen.y -= rows.length * 16 + 12;
      },
      text: (id, label, field, x = LEFT) => {
        const { width = 300, height = 24, shows } = field;
        if (label !== null) add("P", draw(label, x, pen.y));
        const at = widget(x, pen.y - 8 - height, width, height, `/FT/Tx/T${escaped(id)}/DA(/F 11 Tf 0 g)/AP<</N ${look(width, height, `${edge(width, height)}${shows ? ` ${draw(shows, 4, height - 15)}` : ""}`)} 0 R>>`, field);
        fields.push(at);
        if (!field.hidden) pen.y -= height + 36;
      },
      choice: (kind, id, label, field) => {
        const size = 14;
        const sign = kind === "radio" ? "0.1 0.1 0.1 rg 4 4 6 6 re f" : "0.1 0.1 0.1 RG 1.5 w 3 3 m 11 11 l 3 11 m 11 3 l S";
        const isButton = /Ff 65536/.test(field.more ?? "");
        const states = isButton ? `/N ${look(size, size, edge(size, size))} 0 R` : `/N<</${kind === "radio" ? label : "Ja"} ${look(size, size, `${edge(size, size)} ${sign}`)} 0 R/Off ${look(size, size, edge(size, size))} 0 R>>`;
        const set = kind === "radio" ? (sets.get(id) ?? { at: reserve(), kids: [] }) : null;
        if (set && set.kids.length === 0) fields.push(set.at);
        const at = widget(LEFT, pen.y - 3, size, size, `${set ? `/Parent ${set.at} 0 R` : `/FT/Btn/T${escaped(id)}`}${isButton ? "" : "/AS/Off"}/AP<<${states}>>`, field);
        if (set) {
          set.kids.push(at);
          sets.set(id, set);
        } else fields.push(at);
        add("P", draw(label, LEFT + 22, pen.y));
        pen.y -= 26;
      },
      button: (id, caption, field) => {
        const width = widthOf(caption, 11) + 24;
        fields.push(widget(LEFT, pen.y - 20, width, 26, `/FT/Btn/Ff 65536/T${escaped(id)}/MK<</CA${escaped(caption)}>>/AP<</N ${look(width, 26, `0.9 0.93 0.95 rg 0.3 0.3 0.3 RG 1 w 0.5 0.5 ${width - 1} 25 re B ${draw(caption, 12, 9)}`)} 0 R>>`, field));
        pen.y -= 56;
      },
      dots: (label) => {
        add("P", draw(`${label} ${".".repeat(60)}`, LEFT, pen.y - 20));
        pen.y -= 60;
      },
    };
    fillPage(pen);
    // The tags of the fields come after the text of the page, in the order of Tab.
    const inTurn = here.sort((a, b) => a.turn - b.turn);
    for (const { tag } of inTurn) tag?.();
    ops.push(`/Artifact BMC ${draw(`Aanvraag evenement ${index + 1} van ${all.length}`, LEFT, 36, 9)} EMC`);
    parents.push(`${index}${refs(held)}`);
    return put(page, `<</Type/Page/Parent ${tree} 0 R/MediaBox[0 0 595 842]/Tabs/S/StructParents ${index}/Contents ${stream(ops.join("\n"))} 0 R/Resources${resources}${inTurn.length > 0 ? `/Annots${refs(inTurn.map(({ at }) => at))}` : ""}>>`);
  });
  for (const [id, { at, kids }] of sets) put(at, `<</FT/Btn/Ff 49152/T${escaped(id)}/Kids${refs(kids)}/V/Off>>`);
  put(catalog, `<</Type/Catalog/Pages ${tree} 0 R/Lang(nl-NL)/MarkInfo<</Marked true>>/StructTreeRoot ${root} 0 R/ViewerPreferences<</DisplayDocTitle true>>/Names<</JavaScript<</Names[(regels)<</S/JavaScript/JS ${functions} 0 R>>]>>>>/AcroForm<</Fields${refs(fields)}/DA(/F 11 Tf 0 g)/DR${resources}>>>>`);
  put(tree, `<</Type/Pages/Count ${pages.length}/Kids${refs(pages)}>>`);
  put(root, `<</Type/StructTreeRoot/K ${whole} 0 R/ParentTree<</Nums[${[...parents, ...annotations].join(" ")}]>>/ParentTreeNextKey ${parents.length + annotations.length}>>`);
  put(whole, `<</Type/StructElem/S/Document/P ${root} 0 R/K${refs(top)}>>`);
  const info = put(reserve(), `<</Title(Aanvraag vergunning evenement, ${name})>>`);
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
