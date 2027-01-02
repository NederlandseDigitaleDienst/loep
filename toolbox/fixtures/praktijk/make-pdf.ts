#!/usr/bin/env node
/**
 * Writes the list of decisions of both working sites, with a browser. Without a language in the page, the browser writes
 * en-US in the pdf; that is the defect. Run by hand; the outcome is in the repository.
 */
import { join } from "node:path";
import { chromium } from "playwright";
import { PRACTICE_SITES, type PracticeSite } from "./key.ts";

const browser = await chromium.launch();
for (const id of Object.keys(PRACTICE_SITES) as PracticeSite[]) {
  const { name, right } = PRACTICE_SITES[id];
  const page = await browser.newPage();
  await page.setContent(`<!doctype html><html${right ? ' lang="nl-NL"' : ""}><head><title>Besluitenlijst november 2026 van ${name}</title><style>body { font: 12pt/1.6 Arial, sans-serif; }</style></head><body>
<h1>Besluitenlijst november 2026</h1><p>${name}</p>
<h2>24 november 2026</h2><p>Het bestuur besluit om de dijk bij Oudekerk over een lengte van twee kilometer hoger te maken. Het werk begint in april en duurt tot oktober.</p>
<h2>10 november 2026</h2><p>Het bestuur geeft het streekmuseum 85.000 euro voor een nieuw dak.</p>
<h2>3 november 2026</h2><p>Langs de Kanaalweg komt een fietspad. De eigenaren van de grond krijgen voor het eind van het jaar een brief.</p></body></html>`);
  await page.pdf({ path: join(import.meta.dirname, "documenten", `besluitenlijst-${id}.pdf`), format: "A4", tagged: true, outline: true, margin: { top: "25mm", bottom: "25mm", left: "25mm", right: "25mm" } });
}
await browser.close();
