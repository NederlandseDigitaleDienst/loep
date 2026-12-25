import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { closeSync, ftruncateSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync, writeSync } from "node:fs";
import { delimiter, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { crc32, deflateRawSync, deflateSync } from "node:zlib";
import { paddedPdf } from "../fixtures/documents.ts";
import { measureDocument } from "../src/commands/documents.ts";
import { Bounds } from "../src/instruments/documents/bounds.ts";
import { buildStructure } from "../src/instruments/documents/pdf.ts";
import { type Dict, QpdfJson } from "../src/instruments/documents/qpdf-json.ts";
import { measureText } from "../src/instruments/documents/text.ts";
import { openZip } from "../src/instruments/documents/zipxml.ts";
import { sha256, sha256File } from "../src/lib/canonical.ts";
import { documents as documentsExtractor } from "../src/lib/document-evidence.ts";
import { type DocumentFacts, documentScopeNl, evaluationDocuments, type SampleDocument } from "../src/lib/documents.ts";
import type { RunData } from "../src/lib/rundata.ts";
import { sweepCoverageGaps } from "../src/lib/sweep-coverage.ts";
import { tempDir } from "./temp-dir.ts";

const FIXTURES = fileURLToPath(new URL("./fixtures/documents/", import.meta.url));
const SITE = fileURLToPath(new URL("../fixtures/src/documenten/", import.meta.url));
const MB = 1024 * 1024;
const scratch = tempDir("loep-large-");
after(() => rmSync(scratch, { recursive: true, force: true }));

const which = (program: string): string | null => {
  try {
    return execFileSync("which", [program], { encoding: "utf8" }).trim() || null;
  } catch {
    return null;
  }
};
const NEEDS_PDF_TOOLS = ["qpdf", "pdfinfo", "pdftotext", "pdftoppm"].every((program) => which(program) !== null) ? false : "qpdf or poppler is not installed";

const item = (kind: SampleDocument["kind"], slug: string): SampleDocument => ({ label: "D01", url: `https://site.example/${slug}.${kind === "text" ? "csv" : kind}`, kind, slug, reason: "test", linkedFrom: [], bytes: null, lastModified: null });
let runs = 0;
/** A run directory with room for one document. */
function runFor(slug: string): string {
  const run = join(scratch, `run-${++runs}`);
  mkdirSync(join(run, "documents", slug), { recursive: true });
  return run;
}
const measure = (kind: SampleDocument["kind"], file: string, limits = {}): Promise<DocumentFacts> => measureDocument(runFor("doc"), item(kind, "doc"), file, statSync(file).size, null, limits);

/** A pdf of `count` pages, each with a heading that has a nested span, a paragraph and a link to nowhere; `picture` MB of white on the last page, packed to almost nothing. */
function taggedPdf(name: string, count: number, picture = 0): string {
  const parts: Buffer[] = [Buffer.from("%PDF-1.7\n")];
  const places: [number, number][] = [];
  let at = parts[0]!.length;
  const add = (number: number, body: string, stream?: Buffer): void => {
    places.push([number, at]);
    const bytes = Buffer.concat([Buffer.from(`${number} 0 obj\n${stream ? body.replace(/>>$/, `/Length ${stream.length}>>`) : body}\n`), ...(stream ? [Buffer.from("stream\n"), stream, Buffer.from("\nendstream\n")] : []), Buffer.from("endobj\n")]);
    parts.push(bytes);
    at += bytes.length;
  };
  const numbers = Array.from({ length: count }, (_page, index) => 10 + index * 4);
  add(1, "<</Type/Catalog/Pages 2 0 R/MarkInfo<</Marked true>>/Lang(nl-NL)/StructTreeRoot 4 0 R>>");
  add(2, `<</Type/Pages/Count ${count}/Kids[${numbers.map((number) => `${number} 0 R`).join(" ")}]>>`);
  add(3, "<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>");
  add(4, `<</Type/StructTreeRoot/K 5 0 R/ParentTree<</Nums[${numbers.map((number, index) => `${index}[${number + 2} 0 R ${number + 3} 0 R]`).join(" ")}]>>>>`);
  add(5, `<</Type/StructElem/S/Document/P 4 0 R/K[${numbers.map((number) => `${number + 2} 0 R ${number + 3} 0 R`).join(" ")}]>>`);
  add(6, "<</Title(Begroting)>>");
  if (picture > 0) add(7, "<</Type/XObject/Subtype/Image/Width 1024/Height 1024/ColorSpace/DeviceGray/BitsPerComponent 8/Filter/FlateDecode>>", deflateSync(Buffer.alloc(picture * MB, 255), { level: 1 }));
  numbers.forEach((number, index) => {
    const last = picture > 0 && index === count - 1;
    const content = `BT /F1 12 Tf 40 700 Td /H1 <</MCID 0>> BDC (Pro) Tj /Span <</ActualText (gram)>> BDC (gram) Tj EMC (ma ${index + 1}) Tj EMC 0 -20 Td /P <</MCID 1>> BDC (Lasten van dit programma in euro) Tj EMC ET${last ? " q 9 0 0 9 9 9 cm /I Do Q" : ""}`;
    add(number, `<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/StructParents ${index}/Contents ${number + 1} 0 R/Resources<</Font<</F1 3 0 R>>${last ? "/XObject<</I 7 0 R>>" : ""}>>>>`);
    add(number + 1, "<</Filter/FlateDecode>>", deflateSync(Buffer.from(content)));
    add(number + 2, `<</Type/StructElem/S/H1/P 5 0 R/Pg ${number} 0 R/K 0>>`);
    add(number + 3, `<</Type/StructElem/S/P/P 5 0 R/Pg ${number} 0 R/K 1>>`);
  });
  const file = join(scratch, name);
  writeFileSync(file, Buffer.concat([...parts, Buffer.from(`xref\n0 1\n0000000000 65535 f \n${places.map(([number, place]) => `${number} 1\n${String(place).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<</Size ${10 + count * 4}/Root 1 0 R/Info 6 0 R>>\nstartxref\n${at}\n%%EOF\n`)]));
  return file;
}

test("the budget of 262 MB is read, and never as a whole into memory", { skip: NEEDS_PDF_TOOLS }, async () => {
  const padded = (variant: "a" | "b"): string => {
    const { head, zeros, tail } = paddedPdf(readFileSync(join(SITE, `begroting.${variant}.pdf`)), 262 * MB);
    const file = join(scratch, `begroting.${variant}.pdf`);
    const fd = openSync(file, "w");
    writeSync(fd, head);
    ftruncateSync(fd, head.length + zeros);
    writeSync(fd, tail, 0, tail.length, head.length + zeros);
    closeSync(fd);
    return file;
  };
  const before = process.memoryUsage.rss();
  let most = 0;
  const look = setInterval(() => (most = Math.max(most, process.memoryUsage.rss() - before)), 10);
  const defect = await measure("pdf", padded("a"));
  const clean = await measure("pdf", padded("b"));
  clearInterval(look);
  for (const facts of [defect, clean]) {
    assert.deepEqual([facts.status, facts.limit, facts.partialNl, facts.pages, facts.bytes], ["read", undefined, undefined, 1, 262 * MB]);
    assert.equal(facts.files.pageImages.length, 1);
  }
  assert.equal(defect.pdf!.tagged, false);
  assert.equal(clean.pdf!.tagged, true);
  assert.equal(clean.pdf!.tagTextRead, true);
  assert.ok(most < 200 * MB, `loep itself took ${Math.round(most / MB)} MB more`);
});

test("a picture that unpacks to far more than the document may take is left packed, and the text of the tags is still read whole", { skip: NEEDS_PDF_TOOLS }, async () => {
  const facts = await measure("pdf", taggedPdf("foto.pdf", 5, 120), { scratchMb: 20 });
  assert.deepEqual([facts.status, facts.partialNl], ["read", undefined]);
  assert.equal(facts.pdf!.imageObjects, 1);
  // The nested span would cut the heading off in a file that was not rewritten (#325).
  assert.deepEqual(facts.headings.map((heading) => heading.text), [1, 2, 3, 4, 5].map((page) => `Programma ${page}`));
});

test("an object of the JSON of qpdf read from disk is the object of the whole JSON", { skip: NEEDS_PDF_TOOLS }, async () => {
  for (const name of ["tagged.pdf", "link-span.pdf", "scan.pdf"]) {
    const path = join(scratch, `${name}.json`);
    execFileSync("qpdf", ["--json", "--json-stream-data=none", join(FIXTURES, name), path]);
    const whole = JSON.parse(readFileSync(path, "utf8")) as { pages: { object: string; pageposfrom1: number; contents: string[]; images: unknown[] }[]; qpdf: [Dict, Dict] } & Dict;
    const read = (await QpdfJson.open(path))!;
    for (const [key, value] of Object.entries(whole.qpdf[1])) assert.deepEqual(read.get(key.replace(/^obj:/, "")), value, `${name} ${key}`);
    assert.deepEqual(read.header, whole.qpdf[0]);
    assert.deepEqual(read.pages, whole.pages.map((page) => ({ object: page.object, number: page.pageposfrom1, contents: page.contents, images: page.images.length })));
    for (const key of ["acroform", "encrypt", "outlines"]) assert.deepEqual(read.whole[key], whole[key], `${name} ${key}`);
    read.close();
    // What qpdf did not finish is no answer.
    writeFileSync(path, readFileSync(path).subarray(0, -200));
    assert.equal(await QpdfJson.open(path), null);
  }
});

test("a program is stopped with everything it started when it takes too much memory, disk or time", async () => {
  const dir = tempDir("loep-bounds-");
  const node = process.execPath;
  const hold = "setInterval(() => {}, 1000)";
  const memory = new Bounds(dir, { programMb: 150 });
  // The memory is taken by a process the program starts, as veraPDF does from a script.
  const child = `const b = Buffer.alloc(300 * 1024 * 1024, 1); console.log(process.pid); ${hold}; globalThis.b = b;`;
  const script = join(dir, "start.sh");
  writeFileSync(script, `'${node}' -e "${child}"\necho klaar\n`);
  const tooMuch = await memory.run("sh", [script], 30_000);
  assert.deepEqual([tooMuch.stopped, tooMuch.ok, tooMuch.found], ["memory", false, true]);
  const pid = Number(tooMuch.stdout.trim());
  assert.ok(pid > 0);
  // Without an init in the container the process can wait to be cleaned up: then it is a zombie, and holds nothing.
  const holds = (): boolean => {
    const { stdout } = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" });
    return stdout.trim() !== "" && !stdout.trim().startsWith("Z");
  };
  // The signal is sent; giving back 300 MB takes a busy machine a moment.
  for (let look = 0; look < 100 && holds(); look++) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(holds(), false);
  const space = await new Bounds(dir, { scratchMb: 5 }).run(node, ["-e", `require("fs").writeFileSync(process.argv[1], Buffer.alloc(20 * 1024 * 1024)); ${hold}`, join(dir, "groot")], 30_000);
  assert.equal(space.stopped, "space");
  rmSync(join(dir, "groot"));
  const time = new Bounds(dir);
  const slow = await time.run(node, ["-e", `console.log("begin"); ${hold}`], 3000);
  assert.deepEqual([slow.stopped, slow.stdout, [...time.ranOut]], ["time", "begin\n", ["time"]]);
  // The time of the document counts for every program together.
  assert.equal((await new Bounds(dir, { documentMs: 0 }).run(node, ["-e", hold], 30_000)).stopped, "time");
  const missing = await new Bounds(dir).run("loep-no-such-program", [], 1000);
  assert.deepEqual([missing.found, missing.stopped], [false, null]);
  assert.deepEqual(readdirSync(dir), ["start.sh"], "what was printed is not left behind");
  rmSync(dir, { recursive: true });
});

/** Three pages under one document, each with a heading and a link. */
function objectsOfThreePages(): { get: (reference: string) => Dict | undefined } {
  const objects: Record<string, Dict> = { "1 0 R": { value: { "/K": "2 0 R" } }, "2 0 R": { value: { "/S": "/Document", "/K": ["11 0 R", "12 0 R", "21 0 R", "22 0 R", "31 0 R", "32 0 R"] } } };
  for (const page of [1, 2, 3]) {
    objects[`${page}1 0 R`] = { value: { "/S": "/H1", "/Pg": `10${page} 0 R`, "/K": 0 } };
    objects[`${page}2 0 R`] = { value: { "/S": "/P", "/Pg": `10${page} 0 R`, "/K": 1 } };
  }
  return { get: (reference) => objects[reference] };
}
const PAGE_OF = new Map([1, 2, 3].map((page) => [`10${page} 0 R`, page]));
const CATALOG: Dict = { "/StructTreeRoot": "1 0 R" };
const STRUCT_TEXT = `Document\n${[1, 2, 3].map((page) => `  H1 (block)\n    "Kop ${page}"\n  P (block)\n    "Tekst ${page}"\n`).join("")}`;

test("the text of the tags up to where poppler was stopped is used, and the tag it was at does not count as read", () => {
  // Stopped in the middle of the line with the text of the second heading.
  const cut = STRUCT_TEXT.slice(0, STRUCT_TEXT.indexOf("Kop 2") + 2);
  const { roots, textRead, read } = buildStructure(objectsOfThreePages(), CATALOG, PAGE_OF, cut, true);
  assert.equal(textRead, true);
  assert.deepEqual([...read!].map((node) => [node.type, node.page, node.children]), [["H1", 1, ["Kop 1"]], ["P", 1, ["Tekst 1"]]]);
  assert.equal(roots[0]!.children.length, 6, "the tags after the cut keep their place");
  // The same text without the word that it was cut is another tree.
  assert.equal(buildStructure(objectsOfThreePages(), CATALOG, PAGE_OF, cut).textRead, false);
  const other = buildStructure(objectsOfThreePages(), CATALOG, PAGE_OF, cut.replace("  P (block)", "  Figure (block)"), true);
  assert.equal(other.textRead, false);
});

test("a tree with more tags than loep takes in is read up to there, and says so", () => {
  const { roots, textRead, read, treeCut } = buildStructure(objectsOfThreePages(), CATALOG, PAGE_OF, STRUCT_TEXT, false, 4);
  assert.deepEqual([textRead, treeCut, roots[0]!.children.length], [true, true, 3]);
  assert.deepEqual([...read!].map((node) => [node.type, node.page]), [["H1", 1], ["P", 1]]);
  assert.equal(buildStructure(objectsOfThreePages(), CATALOG, PAGE_OF, STRUCT_TEXT).read, null);
});

test("text and tags beyond what loep takes in are named with the page, and the counts stay those of the whole document", { skip: NEEDS_PDF_TOOLS }, async () => {
  const pages = 60;
  const facts = await measure("pdf", taggedPdf("lang.pdf", pages), { printedBytes: 2000 });
  assert.equal(facts.status, "read");
  assert.equal(facts.partialNl!.length, 2);
  const tagsTo = Number(/^De tekst bij de tags is gelezen tot in pagina (\d+) van 60, omdat er meer tekst is dan loep inleest\./.exec(facts.partialNl![0]!)![1]);
  const textTo = Number(/^De tekst van de pagina's is gelezen tot en met pagina (\d+) van 60/.exec(facts.partialNl![1]!)![1]);
  assert.ok(tagsTo > 1 && tagsTo < pages && textTo > 1 && textTo < pages);
  assert.equal(facts.pdf!.counts.headings, pages);
  assert.ok(facts.headings.length > 0 && facts.headings.length <= tagsTo);
  assert.ok(facts.headings.every((heading) => heading.text === `Programma ${heading.page}`), "no heading without its text is listed");
  assert.equal(facts.pdf!.pageText.length, textTo);
  // A page of which not every tag was read is not compared: the difference would be of loep's making.
  assert.equal(facts.pdf!.pageText[0]!.order, "gelijk");
  assert.ok(!facts.pdf!.pageText.some((page) => page.order === "verschilt"));
  const row = (documentsExtractor(runWith(facts), "2.4.6") as { documents: { headings: { total: number; shown: unknown[]; notShown: number }; partlyReadNl: string[] }[] }).documents[0]!;
  assert.equal(row.headings.total, pages);
  assert.equal(row.headings.shown.length + row.headings.notShown, pages);
  assert.deepEqual(row.partlyReadNl, facts.partialNl);
});

const runWith = (facts: DocumentFacts): RunData => ({ pages: [], sample: {}, documents: [{ label: "D01", item: item(facts.kind, "doc"), dir: "documents/doc", facts }] }) as unknown as RunData;

/** Run with only these programs to be found. */
async function withPrograms<T>(programs: string[], work: () => Promise<T>): Promise<T> {
  const bin = tempDir("loep-bin-");
  for (const program of programs) symlinkSync(which(program)!, join(bin, program));
  const path = process.env.PATH;
  process.env.PATH = [bin].join(delimiter);
  try {
    return await work();
  } finally {
    process.env.PATH = path;
    rmSync(bin, { recursive: true, force: true });
  }
}

test("without qpdf and poppler a pdf is not called broken: a program is missing", { skip: NEEDS_PDF_TOOLS }, async () => {
  const facts = await withPrograms(["ps"], () => measure("pdf", join(FIXTURES, "tagged.pdf")));
  assert.deepEqual([facts.status, facts.limit, facts.reasonNl], ["failed", "tools", "qpdf en poppler zijn niet geïnstalleerd"]);
  const documents = evaluationDocuments(runWith(facts).documents!, { onSite: 1, byKind: { pdf: 1 }, elsewhere: 0, notChosen: 0, notChosenByKind: {} }, ["1.3.1"]);
  const said = documentScopeNl(documents, "https://site.example", 0).limitationsNl.join("\n");
  assert.match(said, /Document D01 is niet ingelezen doordat op de computer van het onderzoek een programma ontbreekt, want qpdf en poppler zijn niet geïnstalleerd\./);
  assert.doesNotMatch(said, /niet te openen/);
  const [gap] = sweepCoverageGaps(runWith(facts)).coverage;
  assert.deepEqual([gap!.check, gap!.fixedBy], ["document-limit", "sweep"]);
  assert.match(gap!.missingNl, /just tools/);
});

test("without qpdf the document is read for a part, and what was not read does not read as missing in the document", { skip: NEEDS_PDF_TOOLS }, async () => {
  const facts = await withPrograms(["ps", "pdfinfo", "pdftotext", "pdftoppm"], () => measure("pdf", join(FIXTURES, "tagged.pdf")));
  assert.deepEqual([facts.status, facts.pages, facts.title, facts.pdf!.tagged, facts.pdf!.structureRead], ["read", 2, "Jaarverslag 2025", true, false]);
  assert.match(facts.partialNl!.join(" "), /^Qpdf is niet geïnstalleerd: de taal, tags, koppen/);
  assert.ok(facts.pdf!.pageText[0]!.characters > 0);
  for (const criterion of ["1.1.1", "1.3.1", "2.4.4", "3.1.1", "4.1.2"]) {
    const row = (documentsExtractor(runWith(facts), criterion) as { documents: Record<string, unknown>[] }).documents[0]!;
    assert.deepEqual([row.tagged, row.structureRead, row.partlyReadNl], [true, false, facts.partialNl], criterion);
    for (const field of ["language", "headings", "images", "tables", "links", "fields"]) assert.ok(!(field in row), `${criterion} ${field}`);
  }
  const [limitation] = sweepCoverageGaps(runWith(facts)).limitations;
  assert.equal(limitation!.check, "document-limit");
  assert.match(limitation!.missingNl, /^Het document is voor een deel ingelezen\. .*geldt niet voor wat niet is gelezen\.$/);
  const documents = evaluationDocuments(runWith(facts).documents!, { onSite: 1, byKind: { pdf: 1 }, elsewhere: 0, notChosen: 0, notChosenByKind: {} }, ["1.3.1"]);
  assert.match(documentScopeNl(documents, "https://site.example", 0).limitationsNl.join("\n"), /Document D01 is voor een deel ingelezen\. Qpdf is niet geïnstalleerd/);
});

test("of a long data file the start is read, and that is said", async () => {
  const file = join(scratch, "data.csv");
  writeFileSync(file, `naam;bedrag\n${"Één;1\n".repeat(400_000)}`);
  const { facts, text } = await measureText(file, "https://site.example/data.csv", "text/csv", MB + 1);
  assert.equal(facts.plain.validUtf8, true, "a character cut in two at the end is no fault of the file");
  assert.ok(text.length < 1.1 * MB);
  assert.deepEqual(facts.partialNl, ["Het bestand is 3,1 MB. Gelezen is het begin, 1 MB; de tekst daarna niet."]);
  assert.equal((await measureText(file, "https://site.example/data.csv", "text/csv")).facts.partialNl, undefined);
});

/** An archive with these parts, packed. */
function archive(parts: Record<string, Buffer>): Buffer {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, data] of Object.entries(parts)) {
    const packed = deflateRawSync(data, { level: 1 });
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(crc32(data), 16);
    entry.writeUInt32LE(packed.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    local.push(header, Buffer.from(name), packed);
    central.push(entry, Buffer.from(name));
    offset += 30 + name.length + packed.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(parts).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

test("of a spreadsheet with a sheet of more than 64 MB the start is read, with its header row, and the rest is named", async () => {
  const row = '<row r="2"><c r="A2" t="inlineStr"><is><t>Wegen</t></is></c><c r="B2"><v>100</v></c></row>';
  const sheet = Buffer.concat([Buffer.from('<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Post</t></is></c><c r="B1" t="inlineStr"><is><t>Bedrag</t></is></c></row>'), Buffer.from(row.repeat(Math.ceil((65 * MB) / row.length))), Buffer.from("</sheetData></worksheet>")]);
  const parts = {
    "xl/workbook.xml": Buffer.from('<workbook xmlns:r="r"><sheets><sheet name="Lasten" sheetId="1" r:id="rId1"/></sheets></workbook>'),
    "xl/_rels/workbook.xml.rels": Buffer.from('<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'),
    "xl/worksheets/sheet1.xml": sheet,
  };
  const file = join(scratch, "lasten.xlsx");
  writeFileSync(file, archive(parts));
  const facts = await measure("xlsx", file);
  assert.equal(facts.status, "read");
  assert.deepEqual(facts.office!.sheets, [{ name: "Lasten", firstRow: ["Post", "Bedrag"], headerRowDefined: false }]);
  assert.equal(facts.partialNl!.length, 1);
  assert.match(facts.partialNl![0]!, /het onderdeel xl\/worksheets\/sheet1\.xml in het bestand is groter dan de 64 MB die loep per onderdeel inleest\. Daarvan is alleen het begin gelezen/);
  const zip = openZip(readFileSync(file));
  const start = zip.read("xl/worksheets/sheet1.xml")!;
  assert.ok(start.length > MB && start.length <= 16 * MB && start.equals(sheet.subarray(0, start.length)));
  assert.deepEqual([...zip.cut], ["xl/worksheets/sheet1.xml"]);
});

test("the hash of a file read in pieces is the hash of its bytes", async () => {
  const path = join(FIXTURES, "tagged.pdf");
  assert.equal(await sha256File(path), sha256(readFileSync(path)));
});
