import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { measureDocument } from "../src/commands/documents.ts";
import { Bounds } from "../src/instruments/documents/bounds.ts";
import { measureContent } from "../src/instruments/documents/page-content.ts";
import { writeJson } from "../src/lib/canonical.ts";
import { documents as documentsExtractor } from "../src/lib/document-evidence.ts";
import { type DocumentFacts, documentDir, originalPath, pagesToLookAt, type SampleDocument } from "../src/lib/documents.ts";
import { isNotMeasured } from "../src/lib/not-measured.ts";
import type { RunData } from "../src/lib/rundata.ts";
import { documentOutcome } from "../src/session/document-command.ts";
import { Images } from "../src/session/observations.ts";
import { tempDir } from "./temp-dir.ts";

const scratch = tempDir("loep-untagged-");
after(() => rmSync(scratch, { recursive: true, force: true }));

const installed = (program: string): boolean => {
  try {
    execFileSync("which", [program], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};
const NEEDS_PDF_TOOLS = ["qpdf", "pdfinfo", "pdftotext", "pdftoppm"].every(installed) ? false : "qpdf or poppler is not installed";

/** A PDF from its objects, by number; a pair is a dictionary with a stream. */
function pdfOf(name: string, objects: Record<number, string | [string, string]>): string {
  let out = "%PDF-1.7\n";
  const places: string[] = [];
  for (const [number, object] of Object.entries(objects)) {
    places.push(`${number} 1\n${String(out.length).padStart(10, "0")} 00000 n \n`);
    out += `${number} 0 obj\n${typeof object === "string" ? object : `<<${object[0]}/Length ${object[1].length}>>\nstream\n${object[1]}\nendstream`}\nendobj\n`;
  }
  const file = join(scratch, name);
  writeFileSync(file, `${out}xref\n0 1\n0000000000 65535 f \n${places.join("")}trailer\n<</Size ${Math.max(...Object.keys(objects).map(Number)) + 1}/Root 1 0 R>>\nstartxref\n${out.length}\n%%EOF\n`, "latin1");
  return file;
}

const picture = (extra = ""): [string, string] => [`/Type/XObject/Subtype/Image/Width 1/Height 1/ColorSpace/DeviceGray/BitsPerComponent 8${extra}`, "\x80"];
const form = (content: string, extra = ""): [string, string] => [`/Type/XObject/Subtype/Form/BBox[0 0 600 800]${extra}`, content];
const place = (name: string, width = 200, height = 100): string => `q ${width} 0 0 ${height} 50 400 cm /${name} Do Q`;
const LOGO = `/Artifact BMC ${place("Logo", 40, 40)} EMC`;
const bars = (count: number): string => Array.from({ length: count }, (_bar, index) => `${50 + index * 30} 200 20 ${20 + index * 10} re f`).join(" ");
const PAGES = [
  // A tagged heading and a figure with an alternative.
  `/H1 <</MCID 0>> BDC BT /F 20 Tf 50 700 Td (Jaarplan) Tj ET EMC /Figure <</MCID 1>> BDC ${place("A")} EMC`,
  // A tagged paragraph, and then a picture and a paragraph without a tag; the spaces between them are nothing.
  `/P <</MCID 0>> BDC BT /F 12 Tf 50 700 Td (Met tag.) Tj ET EMC BT ( ) Tj ET ${place("B")} BT /F 12 Tf 50 300 Td (Deze alinea heeft) Tj ( geen tag.) Tj ET`,
  // A picture in the tag of a paragraph, the picture of page 2 again, and one inside a form, all unheard.
  `/P <</MCID 0>> BDC BT /F 12 Tf 50 700 Td (Zie de foto.) Tj ET ${place("C")} EMC ${place("B")} /FormD Do`,
  // A chart of six bars without a tag, and a border and a thin line that are no drawing.
  `/P <</MCID 0>> BDC BT /F 12 Tf 50 700 Td (Zie de grafiek.) Tj ET EMC ${bars(6)} 50 100 m 500 100 l S /Artifact BMC 40 90 500 400 re S EMC`,
  // Everything is held by a tag: by a name in the resources, as a whole object, and by the numbering of the form itself.
  `/P /Named BDC BT /F 12 Tf 50 700 Td (Alles met tag.) Tj ET EMC ${place("E")} /FormF Do /Artifact BMC q 9 0 0 9 9 9 cm BI /W 1 /H 1 /BPC 8 /CS /G ID \x80 EI Q EMC`,
];

function mixedPdf(name: string, tagged = true): string {
  const page = (index: number): number => 10 + index * 2;
  const objects: Record<number, string | [string, string]> = {
    1: `<</Type/Catalog/Pages 2 0 R/Lang(nl-NL)${tagged ? "/MarkInfo<</Marked true>>/StructTreeRoot 30 0 R" : ""}>>`,
    // The pages have their resources from the node above them.
    2: `<</Type/Pages/Count 5/Kids[${PAGES.map((_page, index) => `${page(index)} 0 R`).join(" ")}]/MediaBox[0 0 595 842]/Resources<</Font<</F 3 0 R>>/Properties<</Named<</MCID 0>>>>/XObject<</Logo 50 0 R/A 51 0 R/B 52 0 R/C 53 0 R/FormD 54 0 R/E 56 0 R/FormF 57 0 R/Unused 59 0 R>>>>>>`,
    3: "<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>",
    30: "<</Type/StructTreeRoot/K 31 0 R/RoleMap<</Foto/Figure>>>>",
    31: "<</Type/StructElem/S/Document/P 30 0 R/K[32 0 R 33 0 R 34 0 R 35 0 R 36 0 R 37 0 R 38 0 R 39 0 R]>>",
    32: "<</Type/StructElem/S/H1/P 31 0 R/Pg 10 0 R/K 0>>",
    33: "<</Type/StructElem/S/Figure/Alt(Een stijgende lijn)/P 31 0 R/Pg 10 0 R/K 1>>",
    34: "<</Type/StructElem/S/P/P 31 0 R/Pg 12 0 R/K 0>>",
    35: "<</Type/StructElem/S/P/P 31 0 R/Pg 14 0 R/K[0]>>",
    36: "<</Type/StructElem/S/P/P 31 0 R/Pg 16 0 R/K 0>>",
    37: "<</Type/StructElem/S/P/P 31 0 R/K<</Type/MCR/Pg 18 0 R/MCID 0>>>>",
    38: "<</Type/StructElem/S/Foto/Alt(Het stadhuis)/P 31 0 R/Pg 18 0 R/K<</Type/OBJR/Obj 56 0 R>>>>",
    39: "<</Type/StructElem/S/Figure/Alt(De haven)/P 31 0 R/Pg 18 0 R/K<</Type/MCR/Pg 18 0 R/Stm 57 0 R/MCID 0>>>>",
    50: picture(),
    51: picture(),
    52: picture(),
    53: picture(),
    54: form("q 100 0 0 50 0 0 cm /D Do Q", "/Matrix[2 0 0 2 0 0]/Resources<</XObject<</D 55 0 R>>>>"),
    55: picture(),
    56: picture("/StructParent 9"),
    57: form("/Figure <</MCID 0>> BDC q 100 0 0 50 0 0 cm /F Do Q EMC", "/Resources<</XObject<</F 58 0 R>>>>"),
    58: picture(),
    59: picture(),
  };
  PAGES.forEach((content, index) => {
    // In two streams that part between an operator and its operands, as Acrobat writes them.
    const all = `${LOGO} ${content}`;
    const at = all.search(/(?: Tj| BDC)(?!.*(?: Tj| BDC))/);
    objects[page(index)] = `<</Type/Page/Parent 2 0 R/Contents[${page(index) + 1} 0 R ${70 + index} 0 R]>>`;
    objects[page(index) + 1] = ["", all.slice(0, at)];
    objects[70 + index] = ["", all.slice(at)];
  });
  return pdfOf(name, objects);
}

const ITEM: SampleDocument = { label: "D01", url: "https://site.example/jaarplan.pdf", kind: "pdf", slug: "jaarplan", reason: "test", linkedFrom: [], bytes: null, lastModified: null };

async function measured(name: string, file: string): Promise<{ run: string; facts: DocumentFacts }> {
  const run = join(scratch, name);
  mkdirSync(join(run, documentDir(ITEM)), { recursive: true });
  const facts = await measureDocument(run, ITEM, file, statSync(file).size);
  return { run, facts };
}

test("pictures, text and drawings that no tag holds are counted per page", { skip: NEEDS_PDF_TOOLS }, async () => {
  const { facts } = await measured("facts", mixedPdf("gemengd.pdf"));
  assert.deepEqual([facts.status, facts.partialNl, facts.pdf!.tagged, facts.pdf!.tagTextRead], ["read", undefined, true, true]);
  assert.deepEqual(facts.images, [
    { page: 2, alt: null, alsoOn: [3], context: "afbeelding zonder tag: hulpsoftware slaat haar over (200 bij 100 punten)" },
    { page: 3, alt: null, context: "afbeelding in een tag P, zonder eigen tag en zonder alternatief (200 bij 100 punten)" },
    { page: 3, alt: null, context: "afbeelding zonder tag: hulpsoftware slaat haar over (200 bij 100 punten)" },
    { page: 1, alt: "Een stijgende lijn", context: "Figure" },
    { page: 5, alt: "Het stadhuis", context: "Figure" },
    { page: 5, alt: "De haven", context: "Figure" },
    { page: 1, alt: null, alsoOn: [2, 3, 4, 5], decorative: true, context: "afbeelding die als versiering is gemerkt (40 bij 40 punten)" },
    { page: 5, alt: null, decorative: true, context: "afbeelding die als versiering is gemerkt (9 bij 9 punten)" },
  ]);
  const { counts, content, imageObjects } = facts.pdf!;
  assert.deepEqual([counts.images, counts.imagesWithoutAlternative, counts.imagesDecorative], [8, 3, 2]);
  assert.equal(imageObjects, 8, "the picture that is only in the resources is painted nowhere");
  assert.deepEqual(content, {
    total: { pages: 3, textPieces: 2, pictures: 3, shapes: 6, drawings: 1 },
    untagged: [
      { page: 2, textPieces: 2, text: "Deze alinea heeft geen tag.", pictures: 1, shapes: 0 },
      { page: 3, textPieces: 0, text: "", pictures: 2, shapes: 0 },
      { page: 4, textPieces: 0, text: "", pictures: 0, shapes: 6 },
    ],
    drawings: [{ page: 4, shapes: 6, marking: "none" }],
  });
});

test("the judge gets the pages to look at, the worst first, and no count of zero", { skip: NEEDS_PDF_TOOLS }, async () => {
  const { run, facts } = await measured("evidence", mixedPdf("gemengd-2.pdf"));
  assert.deepEqual(pagesToLookAt(facts), [
    { page: 2, withoutAlternative: 1 },
    { page: 3, withoutAlternative: 2 },
    { page: 1, withAlternative: 1, markedDecorative: 1 },
    { page: 4, drawnShapes: 6 },
    { page: 5, withAlternative: 2, markedDecorative: 1 },
  ]);
  const data = { dir: run, sample: { documents: [ITEM] }, pages: [], documents: [{ label: "D01", item: ITEM, dir: documentDir(ITEM), facts }] } as unknown as RunData;
  const evidence = (criterion: string) => (documentsExtractor(data, criterion) as { documents: Record<string, any>[] }).documents[0]!;
  const pictures = evidence("1.1.1");
  assert.deepEqual([pictures.images.total, pictures.images.withAlternative, pictures.images.decorative, pictures.images.withoutAlternative.total], [8, 3, 2, 3]);
  assert.equal(pictures.contentWithoutTagExamined, true);
  assert.deepEqual(pictures.pagesToLookAt.shown.map((entry: { page: number }) => entry.page), [2, 3, 1, 4, 5]);
  assert.deepEqual(evidence("1.4.5").pagesToLookAt, pictures.pagesToLookAt);
  assert.deepEqual(evidence("1.3.1").withoutTag.textPerPage, { total: 1, shown: [{ page: 2, text: "Deze alinea heeft geen tag.", textPieces: 2 }] });
  // A measurement from before, or one that did not work, does not say that there is nothing.
  for (const content of [undefined, null]) {
    const older = { ...data, documents: [{ ...data.documents![0]!, facts: { ...facts, pdf: { ...facts.pdf!, content } } }] } as unknown as RunData;
    const said = documentsExtractor(older, "1.1.1") as { documents: Record<string, any>[] };
    assert.equal(said.documents[0]!.contentWithoutTagExamined, false);
    assert.deepEqual((documentsExtractor(older, "1.3.1") as { documents: Record<string, any>[] }).documents[0]!.withoutTag, { examined: false });
  }

  await writeJson(join(run, "sample.json"), { documents: [ITEM] });
  await writeJson(join(run, documentDir(ITEM), "facts.json"), facts);
  execFileSync("cp", [mixedPdf("gemengd-3.pdf"), join(run, originalPath(ITEM))]);
  const shown = async (options: Record<string, string>): Promise<Record<string, any>> => (await documentOutcome(run, ["D01"], options, new Images(run, "test"))).print as Record<string, any>;
  const whole = await shown({});
  assert.deepEqual(whole.withoutTag, { pages: 3, textPieces: 2, pictures: 3, shapes: 6, drawings: 1, text: ["pagina 2: Deze alinea heeft geen tag."] });
  assert.equal(whole.images.withoutAlternative.length, 3);
  const third = await shown({ page: "3" });
  assert.deepEqual(third.withoutTag, { page: 3, textPieces: 0, text: "", pictures: 2, shapes: 0 });
  assert.equal(third.images.length, 4, "a picture that returns is named on every page that shows it");
  assert.equal((await shown({ page: "5" })).withoutTag, "niets");
});

test("in a file without tags every picture is without alternative, also one marked as decoration", { skip: NEEDS_PDF_TOOLS }, async () => {
  const { facts } = await measured("plain", mixedPdf("zonder-tags.pdf", false));
  assert.equal(facts.pdf!.tagged, false);
  assert.equal(facts.pdf!.counts.imagesWithoutAlternative, 8);
  assert.ok(facts.images.every((image) => image.alt === null && !image.decorative));
  assert.deepEqual(facts.pdf!.content!.untagged, []);
});

test("content that could not be followed is not measured, not empty", { skip: NEEDS_PDF_TOOLS }, async () => {
  const objects = { get: () => undefined };
  const said = await measureContent(mixedPdf("gestopt.pdf"), [{ object: "10 0 R", number: 1, contents: ["11 0 R"] }], objects, new Map(), new Bounds(scratch, { documentMs: 0 }), 1000);
  assert.ok(isNotMeasured(said));
  assert.match(said.reasonNl, /geen tag hebben, is niet gemeten: qpdf is gestopt/);
});
