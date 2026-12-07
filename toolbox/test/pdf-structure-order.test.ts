import assert from "node:assert/strict";
import test from "node:test";
import { pdfReadingConnections, pdfReadingGroups } from "../src/lib/pdf-structure-order.ts";

test("the reading-order probe compares painted diagram connections with tagged labels", () => {
  const box = (left: number) => `<stroke_path transform="1 0 0 1 ${left} 0">
    <moveto x="0" y="0"/><lineto x="24" y="0"/><lineto x="24" y="12"/><lineto x="0" y="12"/><closepath/>
  </stroke_path>`;
  const trace = `<page>${box(0)}${box(55)}
    <stroke_path transform="1 0 0 1 0 0"><moveto x="24" y="6"/><lineto x="55" y="6"/></stroke_path>
  </page>`;
  const rows = [
    { text: "Functie", left: 3, top: 4, width: 18, height: 5 },
    { text: "Standaard", left: 58, top: 4, width: 20, height: 5, hrefs: ["https://voorbeeld.nl/standaard"] },
  ];
  const between = ["Ander gebied", "Andere functie", "Andere standaard", "Versie"];
  const tagTree = (labels: string[]) => labels.map((label) => `NonStruct [p1] "${label}"`).join("\n");
  const measured = pdfReadingConnections(trace, rows, tagTree(["Functie", ...between, "Standaard"]), 1, 1);
  assert.deepEqual(measured.map(({ labels, style, between, examplesBetween }) => [labels.map(({ text, tags }) => [text, tags]), style, between, examplesBetween]), [
    [[["Functie", [1]], ["Standaard", [6]]], "line", 4, between],
  ]);
  assert.deepEqual(pdfReadingConnections(trace, rows, tagTree(["Functie", "Standaard", ...between]), 1, 1), []);
  assert.deepEqual(pdfReadingConnections(trace, rows, tagTree(["Functie", ...between, "Standaard", "Standaard"]), 1, 1), []);
});

test("nested visual areas retain separate labels and links for comparison with the tag tree", () => {
  const outline = (inset: number) => `<stroke_path transform="1 0 0 1 0 0">
    <moveto x="${inset}" y="${inset}"/><lineto x="${150 - inset}" y="${inset}"/>
    <lineto x="${150 - inset}" y="${110 - inset}"/><lineto x="${inset}" y="${110 - inset}"/><closepath/>
  </stroke_path>`;
  const rows = [0, 15, 30].flatMap((inset, index) => [
    { text: `Regio ${index}`, left: 67, top: inset + 2, width: 15, height: 7 },
    { text: `Toelichting ${index}`, left: 67, top: inset + 10, width: 18, height: 3 },
    { text: `Standaard ${index}`, left: 68, top: inset + 6, width: 20, height: 3, hrefs: [`https://voorbeeld.nl/standaard${index}`] },
  ]);
  const tags = ["Document [p1]", "  NonStruct [p1]", ...rows.map(({ text }) => `    Div [p1] "${text}"`)].join("\n");
  const groups = pdfReadingGroups(`<page>${outline(0)}${outline(15)}${outline(30)}</page>`, rows, tags, 1, 1);
  assert.deepEqual(groups.map(({ captions, links, commonTag, innerOutlines }) => [captions[0]?.text, links[0]?.text, commonTag, innerOutlines.length]), [
    ["Regio 2", "Standaard 2", "NonStruct:2", 0],
    ["Regio 1", "Standaard 1", "NonStruct:2", 1],
    ["Regio 0", "Standaard 0", "NonStruct:2", 1],
  ]);
});
