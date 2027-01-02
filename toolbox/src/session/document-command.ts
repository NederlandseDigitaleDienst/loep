import { existsSync } from "node:fs";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PNG } from "pngjs";
import { Bounds } from "../instruments/documents/bounds.ts";
import { renderPage } from "../instruments/documents/pdf.ts";
import { readJson } from "../lib/canonical.ts";
import { charsetNoteNl, type DocumentField, formatNotSaid, KIND_NAME_NL, loadDocuments, originalPath, pagesOfOption, PAGES_AT_ONCE, pagesToLookAt, type DocumentData, type PdfColours, type PdfTextContrast, type SampleDocument } from "../lib/documents.ts";
import { contrastRatio, floorRatio, type Rgb } from "../lib/contrast.ts";
import { UsageError, type Options, type Outcome } from "./commands.ts";
import type { Images } from "./observations.ts";

const MAX_TEXT = 6000;
const MAX_TAG_LINES = 200;
const LOOK_DPI = 100;
/** Pages next to each other are smaller: enough to see what is a heading, a table or a column. */
const TOGETHER_DPI = 72;
const TOGETHER_TAG_LINES = 60;
const TOGETHER_TEXT = 1500;
const BETWEEN = 12;
/** How many documents `document <label> <label>` reads at once. */
const DOCUMENTS_AT_ONCE = 4;
const NO_OFFICE_PICTURE = "geen beeld: van een kantoorbestand wordt geen pagina getekend";

/** The parts of text.txt that belong to one page, slide or sheet. Only a heading loep wrote starts a part, not a line of the document that begins with "=== "; the alternatives of the whole document are a part of their own and belong to no page. */
export function sectionsOf(text: string, page: number): string[] {
  return text.split(/^(?==== (?:(?:pagina|dia|blad) \d|tekstalternatieven ===))/m).filter((section) => new RegExp(`^=== (?:pagina|dia|blad) ${page}\\b`).test(section));
}

/** The lines of the tag tree that are on one page, each with the tags above it so the place in the tree shows. */
export function tagsOfPage(tree: string, page: number): string[] {
  const lines = tree.split("\n").filter(Boolean);
  const keep = new Set<number>();
  const marker = new RegExp(`\\[p${page}[ \\]]`);
  lines.forEach((line, index) => {
    if (!marker.test(line)) return;
    keep.add(index);
    let depth = line.length - line.trimStart().length;
    for (let above = index - 1; above >= 0 && depth > 0; above--) {
      const indent = lines[above]!.length - lines[above]!.trimStart().length;
      if (indent < depth) {
        keep.add(above);
        depth = indent;
      }
    }
  });
  return [...keep].sort((a, b) => a - b).map((index) => lines[index]!);
}

const rgbOf = (hex: string): Rgb => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16)) as Rgb;
const cut = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}\n(+${text.length - max} tekens; zie het bestand)` : text);

/** A field on a line: what a visitor sees, what assistive technology gets, and what stands out. */
const fieldLine = (field: DocumentField): string => {
  if (!field.kind) return `${field.type} ${field.id}: ${field.name ?? "(geen naam)"}`;
  const notes = [field.hidden && "verborgen", field.required && (field.requiredNotSaid ? "verplicht, staat er niet bij" : "verplicht"), field.readOnly && "alleen lezen", field.check?.asks && `vraagt ${field.check.asks.join(", ")}${formatNotSaid(field) ? ", staat er niet bij" : ""}`, field.tag === null && "zonder tag", field.looksLikeCheckbox && "ziet eruit als een vakje om aan te kruisen", field.onlyOnMouse && `script alleen bij ${field.onlyOnMouse.join(", ")}`].filter(Boolean);
  return `pagina ${field.page ?? "?"}, ${field.kind} ${field.id}: naam ${field.name === null ? "(geen)" : `"${field.name.slice(0, 80)}"`}, in beeld ${field.labelNotMeasured ? "niet gemeten" : field.label ? `"${field.label.slice(0, 80)}"` : "(geen tekst)"}${notes.length > 0 ? ` (${notes.join("; ")})` : ""}`;
};

/** One combination of colours on a line. */
const contrastLine = (row: PdfTextContrast): string => `pagina ${row.pages.slice(0, 8).join(", ")}${row.pages.length > 8 ? ", ..." : ""}: "${row.examples[0]?.text ?? ""}" (${row.foreground} op ${row.background ?? "een ongelijke achtergrond"}, ${row.ratio === null ? `${row.examples[0]?.worstRatio ?? "?"} tot ${row.examples[0]?.bestRatio ?? "?"}` : row.ratio}:1, nodig ${row.required}:1${row.reasonNl ? `; ${row.reasonNl}` : ""})`;

/** What was measured of the colours on one page. */
function coloursOf(colours: PdfColours, page: number): Record<string, unknown> {
  if (colours.pagesNotMeasured?.includes(page)) return { colours: "niet gemeten" };
  const on = (rows: PdfTextContrast[]): string[] => rows.filter((row) => row.pages.includes(page)).map(contrastLine);
  const drawn = colours.pages.find((entry) => entry.page === page);
  const between = (drawn?.colours ?? []).flatMap((one, index, all) => all.slice(index + 1).flatMap((other) => {
    const ratio = floorRatio(contrastRatio(rgbOf(one.colour), rgbOf(other.colour)));
    return ratio < 3 ? [`${one.colour} en ${other.colour}: ${ratio}:1`] : [];
  }));
  return {
    colours: {
      contrastTooLow: on(colours.failed.rows),
      contrastToJudge: on(colours.cantTell.rows),
      linksByColourAlone: colours.linksByColour.rows.filter((link) => link.page === page),
      colouredText: colours.colouredText.filter((row) => row.pages.includes(page)).map((row) => `${row.colour}: "${row.examples.find((example) => example.page === page)?.text ?? row.examples[0]?.text ?? ""}"`),
      ...(drawn ? { drawn: drawn.colours.map(({ colour, ratio }) => `${colour}: ${ratio}:1 met de pagina (${drawn.paper})`), drawnBelow3to1WithEachOther: between } : { drawn: "niets buiten de tekst, behalve wat op elke pagina staat" }),
    },
  };
}

/** Pictures of pages on one sheet, two next to each other, in reading order. */
async function onOneSheet(pictures: string[], to: string): Promise<void> {
  const pages = await Promise.all(pictures.map(async (path) => PNG.sync.read(await readFile(path))));
  const rows = Array.from({ length: Math.ceil(pages.length / 2) }, (_row, index) => pages.slice(index * 2, index * 2 + 2));
  const width = Math.max(...rows.map((row) => row.reduce((sum, page) => sum + page.width + BETWEEN, BETWEEN)));
  const sheet = new PNG({ width, height: rows.reduce((sum, row) => sum + Math.max(...row.map((page) => page.height)) + BETWEEN, BETWEEN) });
  for (let at = 0; at < sheet.data.length; at += 4) sheet.data.writeUInt32BE(0x808080ff, at);
  let top = BETWEEN;
  for (const row of rows) {
    let left = BETWEEN;
    for (const page of row) {
      PNG.bitblt(page, sheet, 0, 0, page.width, page.height, left, top);
      left += page.width + BETWEEN;
    }
    top += Math.max(...row.map((page) => page.height)) + BETWEEN;
  }
  await writeFile(to, PNG.sync.write(sheet));
}

/**
 * A closer look at one document of the sample: its facts, or one page of it with the text in
 * reading order, the tags on that page and, for a PDF, a picture. It reads what `documents`
 * stored in the run; nothing is fetched and no page of the session is touched.
 */
export async function documentOutcome(runDir: string, args: string[], options: Options, images: Images): Promise<Outcome> {
  // A site with twenty documents asks twenty looks of every agent: the facts of a few fit in one answer.
  if (args.length > 1) {
    if (options.page !== undefined || options.tags === true) throw new UsageError("--page en --tags gaan over één document: geef dan één label");
    if (args.length > DOCUMENTS_AT_ONCE) throw new UsageError(`document leest hooguit ${DOCUMENTS_AT_ONCE} documenten tegelijk`);
    const each: Outcome[] = [];
    for (const label of args) each.push(await documentOutcome(runDir, [label], options, images));
    return { result: { documents: each.map((outcome) => outcome.result) }, print: { documents: each.map((outcome) => outcome.print) } };
  }
  const samplePath = join(runDir, "sample.json");
  const chosen = existsSync(samplePath) ? ((await readJson<{ documents?: SampleDocument[] }>(samplePath)).documents ?? []) : [];
  const all = loadDocuments(runDir, chosen);
  if (all.length === 0) throw new UsageError("deze run heeft geen documenten in de steekproef");
  const document: DocumentData | undefined = all.find((entry) => entry.label === args[0]);
  if (!document) throw new UsageError(`document verwacht het label van een document: ${all.map((entry) => entry.label).join(", ")}`);
  const facts = document.facts;
  if (!facts) throw new Error(`${document.label} is nog niet gemeten; draai eerst: documents --run <run>`);
  const head = { document: document.label, kind: KIND_NAME_NL[facts.kind], url: facts.url, status: facts.status, ...(facts.partialNl ? { partlyRead: facts.partialNl } : {}) };
  if (facts.status !== "read") return { result: facts, print: { ...head, reason: facts.reasonNl, note: "dit document is niet ingelezen; dat is een open punt, geen goedkeuring" } };

  const text = facts.files.text && existsSync(join(runDir, facts.files.text)) ? await readFile(join(runDir, facts.files.text), "utf8") : "";
  const tree = facts.files.tagTree && existsSync(join(runDir, facts.files.tagTree)) ? await readFile(join(runDir, facts.files.tagTree), "utf8") : null;
  const unit = facts.office?.slides ? "dia" : facts.office?.sheets ? "blad" : "pagina";

  // A docx or odt flows: text.txt has no page headings and no fact has a page. The page count in the file is only what the office suite last stored.
  const flows = facts.office !== undefined && !facts.office.slides && !facts.office.sheets;
  const first = <T>(items: T[], max: number): (T | string)[] => [...items.slice(0, max), ...(items.length > max ? [`(+${items.length - max})`] : [])];

  const range = options.page === undefined ? null : pagesOfOption(options.page);
  if (range !== null && range.length > 1) {
    if (facts.kind !== "pdf") throw new UsageError("een reeks pagina's kan alleen bij een pdf; vraag ze hier een voor een");
    if (range.length > PAGES_AT_ONCE) throw new UsageError(`--page toont hooguit ${PAGES_AT_ONCE} pagina's tegelijk, bijvoorbeeld --page ${range[0]}-${range[0]! + PAGES_AT_ONCE - 1}`);
    if (facts.pages !== null && range.at(-1)! > facts.pages) throw new UsageError(`het document heeft ${facts.pages} pagina's`);
    const scratch = await mkdtemp(join(tmpdir(), "loep-page-"));
    let image: string | null = null;
    try {
      const pictures: string[] = [];
      for (const page of range) {
        const picture = await renderPage(join(runDir, originalPath(document.item)), page, join(scratch, `${page}.png`), new Bounds(scratch), TOGETHER_DPI);
        if (picture) pictures.push(picture);
      }
      // A sheet that misses a page would be read as one that shows it.
      if (pictures.length === range.length) {
        const sheet = images.image();
        await onOneSheet(pictures, sheet);
        image = images.relative(sheet);
      }
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
    const perPage = range.map((page) => {
      const tags = tree ? tagsOfPage(tree, page) : [];
      const tables = facts.tables.filter((entry) => entry.page === page);
      const without = facts.pdf?.content?.untagged.find((entry) => entry.page === page);
      const looksLikeHeading = facts.pdf?.visualHeadings?.notTagged.filter((entry) => entry.page === page || entry.alsoOn?.includes(page)) ?? [];
      return {
        page,
        ...(tables.length > 0 ? { tables } : {}),
        ...(looksLikeHeading.length > 0 ? { looksLikeHeading } : {}),
        ...(facts.fields.some((entry) => entry.page === page) ? { fields: facts.fields.filter((entry) => entry.page === page).map(fieldLine) } : {}),
        ...(without && facts.pdf?.tagged ? { withoutTag: without } : {}),
        ...(facts.pdf?.colours ? coloursOf(facts.pdf.colours, page) : {}),
        order: facts.pdf?.pageText.find((entry) => entry.page === page)?.order ?? null,
        ...(tree ? { tags } : { tags: null, text: cut(sectionsOf(text, page).join("\n").trim(), TOGETHER_TEXT) }),
      };
    });
    return {
      result: { ...head, pages: perPage },
      print: {
        ...head,
        ...(image ? { image, imageShows: `pagina ${range.join(", ")}, van links naar rechts en dan naar beneden` } : { imageNote: "geen beeld: pdftoppm (poppler) is niet geïnstalleerd of kon niet elke pagina tekenen; vraag ze een voor een" }),
        pages: perPage.map(({ tags, ...page }) => ({ ...page, ...(tags ? { tags: [...tags.slice(0, TOGETHER_TAG_LINES).map((line) => (line.length > 140 ? `${line.slice(0, 140)}…` : line)), ...(tags.length > TOGETHER_TAG_LINES ? [`(+${tags.length - TOGETHER_TAG_LINES} regels; vraag deze pagina alleen)`] : [])] } : {}) })),
        note: "klein beeld om het geheel te zien; zie je iets wat niet klopt of wat je niet kunt lezen, vraag die pagina dan alleen (--page n)",
      },
    };
  }

  if (options.page !== undefined) {
    const page = range?.[0] ?? Number.NaN;
    if (flows) {
      if (!Number.isInteger(page) || page < 1) throw new UsageError("--page moet een heel getal vanaf 1 zijn");
      const note = "dit soort bestand heeft geen pagina-indeling: dit is het hele document, welk paginanummer je ook vraagt";
      const { headings, images: pictures, tables, links, fields } = facts;
      return {
        result: { ...head, note, facts: { headings, images: pictures, tables, links, fields }, text, tags: [] },
        print: {
          ...head,
          note,
          imageNote: NO_OFFICE_PICTURE,
          headings: first(headings, 40),
          images: first(pictures, 25),
          tables: first(tables, 15),
          links: first(links, 25),
          fields: first(fields, 25),
          text: cut(text.trim(), MAX_TEXT) || "(geen tekst)",
          textFile: facts.files.text,
        },
      };
    }
    if (!Number.isInteger(page) || page < 1 || (facts.pages !== null && page > facts.pages)) throw new UsageError(`--page moet een nummer zijn van 1 tot ${facts.pages ?? "het aantal pagina's"}`);
    // A text file is one page: a line of its own that looks like a page heading starts nothing.
    const sections = facts.plain ? [text] : sectionsOf(text, page);
    const tags = tree ? tagsOfPage(tree, page) : [];
    let image: string | null = null;
    let imageNote: string | null = null;
    if (facts.kind === "pdf") {
      const scratch = await mkdtemp(join(tmpdir(), "loep-page-"));
      const picture = await renderPage(join(runDir, originalPath(document.item)), page, images.image(), new Bounds(scratch), LOOK_DPI).finally(() => rm(scratch, { recursive: true, force: true }));
      if (picture) image = images.relative(picture);
      else imageNote = "geen beeld: pdftoppm (poppler) is niet geïnstalleerd of kon de pagina niet tekenen";
    } else if (facts.kind === "image" && facts.files.pageImages[0]) {
      const picture = images.image();
      await copyFile(join(runDir, facts.files.pageImages[0]), picture);
      image = images.relative(picture);
    } else imageNote = facts.plain ? "geen beeld: platte tekst heeft geen opmaak om te tekenen" : NO_OFFICE_PICTURE;
    const pageFacts = {
      headings: facts.headings.filter((entry) => entry.page === page),
      images: facts.images.filter((entry) => entry.page === page || entry.alsoOn?.includes(page)),
      ...(facts.pdf?.visualHeadings ? { looksLikeHeading: facts.pdf.visualHeadings.notTagged.filter((entry) => entry.page === page || entry.alsoOn?.includes(page)) } : {}),
      tables: facts.tables.filter((entry) => entry.page === page),
      links: facts.links.filter((entry) => entry.page === page),
      fields: facts.fields.filter((entry) => entry.page === page),
      ...(facts.pdf?.forms ? { choices: facts.pdf.forms.groups.filter((entry) => entry.page === page), tabOrder: facts.pdf.forms.tabOrder.find((entry) => entry.page === page) ?? null } : {}),
      ...(facts.pdf ? { text: facts.pdf.pageText.find((entry) => entry.page === page) ?? null } : {}),
      ...(facts.pdf?.colours ? coloursOf(facts.pdf.colours, page) : {}),
      ...(facts.pdf?.unreadableText?.pages.some((entry) => entry.page === page) ? { textThatCannotBeRead: facts.pdf.unreadableText.pages.find((entry) => entry.page === page) } : {}),
      ...(facts.pdf?.tagged ? { withoutTag: facts.pdf.content ? (facts.pdf.content.untagged.find((entry) => entry.page === page) ?? (facts.pdf.content.untagged.length < facts.pdf.content.total.pages ? "deze pagina staat niet in de lijst, die bij een grens stopt" : "niets")) : "niet gemeten" } : {}),
      ...(facts.office?.slides ? { slide: facts.office.slides.find((entry) => entry.slide === page) ?? null } : {}),
      ...(facts.office?.sheets ? { sheet: facts.office.sheets[page - 1] ?? null } : {}),
    };
    return {
      result: { ...head, [unit]: page, facts: pageFacts, text: sections.join("\n"), tags },
      print: {
        ...head,
        [unit]: `${page} van ${facts.pages ?? "?"}`,
        ...(image ? { image } : { imageNote }),
        ...pageFacts,
        text: cut(sections.join("\n").trim(), MAX_TEXT) || "(geen tekst)",
        ...(tree ? { tags: [...tags.slice(0, MAX_TAG_LINES), ...(tags.length > MAX_TAG_LINES ? [`(+${tags.length - MAX_TAG_LINES} regels; zie ${facts.files.tagTree})`] : [])] } : facts.kind === "pdf" ? { tags: facts.pdf?.structureRead === false ? "de tags zijn niet gelezen" : "het bestand heeft geen tags" } : {}),
      },
    };
  }

  if (options.tags === true) {
    if (!tree) throw new UsageError(facts.pdf?.structureRead === false ? "de tags van dit pdf-bestand zijn niet gelezen" : facts.kind === "pdf" ? "dit pdf-bestand heeft geen tags" : "de tagboom bestaat alleen voor een pdf; gebruik document <label> --page n");
    const lines = tree.split("\n").filter(Boolean);
    return { result: { ...head, tags: lines }, print: { ...head, lines: lines.length, tags: [...lines.slice(0, MAX_TAG_LINES), ...(lines.length > MAX_TAG_LINES ? [`(+${lines.length - MAX_TAG_LINES} regels; zie ${facts.files.tagTree}, of vraag een pagina met --page n)`] : [])], note: "per regel: tag [pagina, tekstalternatief, taal, bereik van een kopcel, doel van een link] en de eigen tekst" } };
  }

  // The objects of the pdf were not read: an empty list or a missing language would read as a finding.
  if (facts.pdf?.structureRead === false) {
    const known = { title: facts.title, pages: facts.pages, tagged: facts.pdf.tagged, scanPages: facts.pdf.scanPages, files: facts.files };
    return { result: { ...head, ...known, text: cut(text, 40_000) }, print: { ...head, ...known, note: "de taal, tags, koppen, afbeeldingen, tabellen, links en formuliervelden zijn niet gelezen; dat ze hier ontbreken, is geen bevinding en geen goedkeuring. Met --page n zie je één pagina met beeld en tekst" } };
  }

  return {
    result: { ...facts, text: cut(text, 40_000) },
    print: {
      ...head,
      title: facts.title,
      language: facts.language,
      [facts.office?.slides ? "slides" : facts.office?.sheets ? "sheets" : "pages"]: facts.pages,
      ...(facts.pdf
        ? {
            tagged: facts.pdf.tagged,
            titleShownInTitleBar: facts.pdf.displayDocTitle,
            pdfUa: facts.pdf.pdfUa.available ? (facts.pdf.pdfUa.compliant ? "voldoet aan PDF/UA-1 volgens veraPDF" : first(facts.pdf.pdfUa.failedRules.map((rule) => `${rule.clause}-${rule.test} (${rule.failedChecks} keer): ${rule.description.slice(0, 140)}`), 12)) : facts.pdf.pdfUa.reasonNl,
            bookmarks: facts.pdf.bookmarks.count,
            scanPages: facts.pdf.scanPages,
            encryption: facts.pdf.encryption,
            ...(facts.pdf.tagged ? { withoutTag: facts.pdf.content ? { ...facts.pdf.content.total, text: first(facts.pdf.content.untagged.filter((page) => page.text).map((page) => `pagina ${page.page}: ${page.text!.slice(0, 100)}`), 10) } : "niet gemeten" } : {}),
            order: first(facts.pdf.pageText.filter((page) => page.order !== null && page.order !== "gelijk").map((page) => `pagina ${page.page}: ${page.order}`), 10),
            partsWithOwnLanguage: first(facts.pdf.languageParts, 8),
            ...(facts.pdf.unreadableText?.pages.length ? { textThatCannotBeRead: first(facts.pdf.unreadableText.pages.map((page) => `pagina ${page.page}: in het bestand staat "${page.textLayer.slice(0, 100)}", te lezen is "${page.onPage?.slice(0, 100) ?? "(niet herkend)"}"`), 8) } : {}),
            ...(facts.pdf.colours
              ? {
                  contrastTooLow: first(facts.pdf.colours.failed.rows.map(contrastLine), 20),
                  contrastToJudge: first(facts.pdf.colours.cantTell.rows.map(contrastLine), 20),
                  linksByColourAlone: first(facts.pdf.colours.linksByColour.rows.map((link) => `pagina ${link.page}: "${link.text}" (${link.link} naast ${link.around}, ${link.ratio}:1)`), 15),
                  colouredText: first(facts.pdf.colours.colouredText.map((row) => `${row.colour}, pagina ${row.pages.slice(0, 8).join(", ")}: "${row.examples[0]?.text ?? ""}"`), 15),
                }
              : { contrast: "niet gemeten" }),
          }
        : {}),
      headings: first(facts.headings.map((heading) => `${heading.level > 0 ? `H${heading.level}` : "H"}${heading.page !== null ? ` p${heading.page}` : ""}: ${heading.text.slice(0, 80)}`), 40),
      images: { total: facts.pdf?.counts.images ?? facts.images.length, ...(facts.pdf ? { markedDecorative: facts.pdf.counts.imagesDecorative ?? 0, pagesToLookAt: first(pagesToLookAt(facts), 40) } : {}), withoutAlternative: first(facts.images.filter((image) => !image.alt && !image.decorative).map((image) => `${image.page !== null ? `${unit} ${image.page}: ` : ""}${image.context}${image.alternativeElsewhere ? `; dezelfde afbeelding heeft op pagina ${image.alternativeElsewhere.page} het alternatief "${image.alternativeElsewhere.alt.slice(0, 100)}"` : ""}`), 15), alternatives: first(facts.images.filter((image) => image.alt).map((image) => image.alt!.slice(0, 100)), 15) },
      ...(facts.pdf?.visualHeadings ? { linesThatLookLikeAHeading: first(facts.pdf.visualHeadings.notTagged.map((line) => `pagina ${[line.page, ...(line.alsoOn ?? [])].join(", ")}: "${line.text}" (tag ${line.tag}, ${line.timesBodySize} keer zo groot als de lopende tekst${line.bold ? ", vet" : ""})`), 25) } : {}),
      tables: first(facts.tables.map((table) => `${table.page !== null ? `${unit} ${table.page}: ` : ""}${table.rows ?? "?"} rijen, ${table.hasHeader ? `${table.headerCells} kopcellen` : "geen kopcellen"}; eerste rij: ${table.firstRow.join(" | ").slice(0, 100)}`), 15),
      links: first(facts.links.map((link) => `${link.text || "(geen tekst)"}${link.href ? ` -> ${link.href.slice(0, 80)}` : ""}`), 25),
      ...(facts.fields.length > 0 ? { fields: first(facts.fields.map(fieldLine), 40) } : {}),
      ...(facts.office ? { paragraphsThatLookLikeAHeading: first(facts.office.fakeHeadings.map((entry) => entry.text), 15), lists: facts.office.lists, ...(facts.office.slides ? { slideTitles: first(facts.office.slides.map((slide) => `${slide.slide}: ${slide.title ?? "(geen titel)"}`), 40) } : {}), ...(facts.office.sheets ? { sheetList: facts.office.sheets.map((sheet) => `${sheet.name}: ${sheet.headerRowDefined ? "kopregel vastgelegd" : "geen kopregel vastgelegd"}; eerste rij: ${sheet.firstRow.join(" | ").slice(0, 100)}`) } : {}), partsWithOwnLanguage: first(facts.office.languageParts, 8) } : {}),
      ...(facts.image ? { picture: facts.image } : {}),
      ...(facts.plain ? { plainText: { format: facts.plain.format, contentType: facts.plain.contentType, charset: facts.plain.charset ?? "(geen)", validUtf8: facts.plain.validUtf8, lines: facts.plain.lines, ...(charsetNoteNl(facts.plain) ? { charsetNote: charsetNoteNl(facts.plain) } : {}) } } : {}),
      ...(facts.notMeasuredNl.length > 0 ? { notMeasured: facts.notMeasuredNl } : {}),
      files: facts.files,
      note: `gelezen uit het bestand, zonder schermlezer; ${flows ? "met --page 1 zie je de tekst van het hele document, want dit soort bestand heeft geen pagina-indeling" : `met --page n zie je één ${unit}${facts.kind === "pdf" ? ` met beeld, tekst en tags, met --page a-b hooguit ${PAGES_AT_ONCE} pagina's naast elkaar; met --tags de tagboom` : facts.kind === "image" ? " met beeld en de herkende tekst" : " met tekst"}`}`,
    },
  };
}
