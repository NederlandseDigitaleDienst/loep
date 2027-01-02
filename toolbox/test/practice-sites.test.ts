/**
 * The sites built like a large portal (fixtures/praktijk) are what their key says, in a plain browser and without loep: on
 * Hazelmeer every case meets the norm, on Iepenmeer the same check fails. A key that is wrong here would count a right
 * finding as false, or the other way around.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { after, before, describe, test } from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import { PRACTICE_DEFECTS, PRACTICE_RIGHT, type PracticeSite } from "../fixtures/praktijk/key.ts";
import { fromJson, lock, openSealed, portalReference, toJson } from "../fixtures/praktijk/sealed.ts";
import { practiceSites, servePortals, type PortalServer } from "../fixtures/praktijk/serve.ts";
import { CRITERIA } from "../src/lib/wcag.ts";

const AXE = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
const sites = practiceSites();
const paths = [...sites[0]!.files].filter(([, file]) => file.type.startsWith("text/html")).map(([path]) => path);

let server: PortalServer;
let browser: Browser;
before(async () => {
  server = await servePortals(sites, { hazelmeer: 0, iepenmeer: 0 });
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  await server?.close();
});

async function on<T>(site: PracticeSite, path: string, look: (page: Page) => Promise<T>, width = 1280): Promise<T> {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  try {
    await page.goto(server.origins[site] + path);
    return await look(page);
  } finally {
    await page.close();
  }
}

/** Relative luminance contrast of two colours as getComputedStyle writes them. */
function ratio(a: string, b: string): number {
  const light = (colour: string): number => {
    const [red, green, blue] = colour.match(/[\d.]+/g)!.slice(0, 3).map((part) => {
      const value = Number(part) / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  };
  const [high, low] = [light(a), light(b)].sort((x, y) => y - x) as [number, number];
  return (high + 0.05) / (low + 0.05);
}
const style = (page: Page, selector: string, property: string): Promise<string> => page.locator(selector).first().evaluate((element, name) => getComputedStyle(element).getPropertyValue(name), property);
/** Whether Tab gets to an element that matches. */
async function tabbed(page: Page, selector: string): Promise<boolean> {
  for (let count = 0; count < 60; count++) {
    await page.keyboard.press("Tab");
    if (await page.evaluate((wanted) => document.activeElement?.matches(wanted) ?? false, selector)) return true;
  }
  return false;
}
/** Whether what changes in `selector` stands in a live region that was there before. */
const announced = (page: Page, selector: string): Promise<boolean> => page.locator(selector).first().evaluate((element) => element.closest('[role="status"], [role="alert"], [aria-live="polite"]') !== null);

/** Per case what a person would check: true when the page meets the criterion there. */
const MEETS: Record<string, { look: (page: Page) => Promise<boolean>; width?: number }> = {
  "2.1.1-onderwerpenmenu": {
    look: async (page) => {
      await page.getByText("Onderwerpen", { exact: false }).first().hover();
      for (let count = 0; count < 12; count++) {
        await page.keyboard.press("Tab");
        if (await page.evaluate(() => document.activeElement?.getAttribute("aria-controls") === "sub-onderwerpen")) await page.keyboard.press("Enter");
        if (await page.evaluate(() => document.activeElement?.matches("#sub-onderwerpen a") ?? false)) return true;
        await page.mouse.move(0, 790);
      }
      return false;
    },
  },
  "2.5.3-lees-meer": { look: async (page) => (await page.getByRole("link", { name: /^Lees meer/ }).count()) === 2 },
  "1.4.1-huidige-pagina": { look: async (page) => ratio(await style(page, ".paginering li:first-child a", "color"), await style(page, ".paginering li:last-child a", "color")) >= 3 || (await style(page, ".paginering li:first-child a", "border-top-width")) !== "0px" },
  "3.1.2-nederlands-op-engelse-pagina": { look: async (page) => (await page.locator("header[lang=nl], footer[lang=nl]").count()) === 2 },
  "2.5.8-letters": {
    look: (page) =>
      page.locator(".letters a").evaluateAll((links) => {
        const boxes = links.map((link) => link.getBoundingClientRect());
        return boxes.every((box) => (box.width >= 24 && box.height >= 24) || boxes.every((other) => other === box || Math.hypot(other.x + other.width / 2 - box.x - box.width / 2, other.y - box.y) >= 24));
      }),
  },
  "2.4.3-filter": {
    look: async (page) => {
      await page.locator("#zoekdeel input[type=checkbox]").first().focus();
      await page.keyboard.press("Space");
      await page.keyboard.press("Tab");
      return page.evaluate(() => document.activeElement?.closest("#zoekdeel") !== null);
    },
  },
  "4.1.3-aantal-getoond": {
    look: async (page) => {
      const before = await page.locator("#telling").innerText();
      await page.locator("#meer").click();
      assert.notEqual(await page.locator("#telling").innerText(), before);
      return announced(page, "#telling");
    },
  },
  "1.3.1-kop-als-knop": { look: async (page) => (await page.getByRole("heading", { level: 3 }).count()) === 3 },
  "4.1.2-sortering": {
    look: async (page) => {
      await page.getByRole("button", { name: "Besluit" }).click();
      return (await page.locator("th").nth(1).getAttribute("aria-sort")) === "ascending";
    },
  },
  "3.1.1-taal-van-de-pdf": { look: async (page) => (await (await page.request.get(new URL("/documenten/besluitenlijst-november-2026.pdf", page.url()).href)).body()).includes("/Lang (nl-NL)") },
  "1.3.1-dubbele-koprij": { look: async (page) => (await page.locator("table:has(#woningen) thead td").count()) === 0 },
  "1.1.1-staafgrafiek": { look: async (page) => (await page.getByRole("img", { name: /Staafgrafiek/ }).count()) === 1 && (await page.locator("main").innerText()).includes("Molenwaard: 72.000") },
  "1.4.1-lijngrafiek": { look: async (page) => (await page.locator("main svg").textContent())!.includes("Bus en trein") },
  "1.4.10-lang-adres": { look: (page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), width: 320 },
  "4.1.2-geboortedatum": { look: async (page) => (await page.getByRole("group", { name: "Geboortedatum" }).getByRole("textbox", { name: /^(Dag|Maand|Jaar)$/ }).count()) === 3 },
  "4.1.3-adres-gevonden": {
    look: async (page) => {
      await page.fill("#postcode", "1234 AB");
      await page.fill("#huisnummer", "8");
      await page.keyboard.press("Tab");
      assert.match(await page.locator("#adres").innerText(), /Kanaalweg 8/);
      return announced(page, "#adres");
    },
  },
  "2.1.1-bestand-kiezen": { look: (page) => tabbed(page, "#tekening, #neerzetten") },
  "3.3.2-bestandseisen": { look: async (page) => /pdf van hooguit 5 MB/.test(await page.locator("main").innerText()) },
  "1.4.3-foutmelding": {
    look: async (page) => {
      await page.getByRole("button", { name: "Volgende stap" }).click();
      assert.equal(await page.locator("#naam-fout").innerText(), "Vul uw naam in.");
      return ratio(await style(page, "#naam-fout", "color"), await style(page, "#naam-fout", "background-color")) >= 4.5;
    },
  },
  "1.4.11-schakelaar": { look: async (page) => ratio(await style(page, ".schakelaar[aria-checked=false] .schakelaar__vlak", "background-color"), "rgb(255, 255, 255)") >= 3 },
};

test("the key and the checks name the same cases, and each criterion and page exists", () => {
  assert.deepEqual(Object.keys(MEETS).sort(), PRACTICE_DEFECTS.map((found) => found.id).sort());
  const criteria = new Set(CRITERIA.map((found) => found.id));
  for (const found of [...PRACTICE_DEFECTS, ...PRACTICE_RIGHT]) {
    for (const criterion of [found.criterion, ...("alsoCriteria" in found ? (found.alsoCriteria ?? []) : [])]) assert.ok(criteria.has(criterion), criterion);
    assert.ok(found.page === "*" || paths.includes(found.page), found.page);
  }
});

describe("each case in a plain browser", () => {
  for (const { id, page } of PRACTICE_DEFECTS) {
    test(id, async () => {
      const { look, width } = MEETS[id]!;
      const path = page === "*" ? "/" : page;
      assert.equal(await on("hazelmeer", path, look, width), true, "wrong on Hazelmeer");
      assert.equal(await on("iepenmeer", path, look, width), false, "right on Iepenmeer");
    });
  }
});

describe("apart from the cases", () => {
  for (const width of [1280, 320]) {
    test(`axe finds nothing on Hazelmeer and no page scrolls sideways, ${width} wide`, async () => {
      for (const path of paths) {
        const found = await on(
          "hazelmeer",
          path,
          async (page) => {
            await page.evaluate(AXE);
            return page.evaluate(async () => ({
              wide: document.documentElement.scrollWidth > innerWidth,
              rules: (await (globalThis as unknown as { axe: { run(where: Document, options: object): Promise<{ violations: { id: string; nodes: { html: string }[] }[] }> } }).axe.run(document, { rules: { "target-size": { enabled: true } } })).violations.map((rule) => `${rule.id}: ${rule.nodes[0]!.html}`),
            }));
          },
          width,
        );
        assert.deepEqual({ path, ...found }, { path, wide: false, rules: [] });
      }
    });
  }

  test("every link on both sites leads to a page, and neither site says which one it is", async () => {
    for (const site of sites) {
      for (const [path, file] of site.files) {
        if (!file.type.startsWith("text/")) continue;
        const text = file.body.toString("utf8");
        assert.doesNotMatch(text, /hazelmeer.*iepenmeer|testsite|gebrek|toegankelijk/i, path);
        for (const [, href] of text.matchAll(/href="(\/[^"#?]*)"/g)) assert.ok(site.files.has(href!), `${path} links to ${href}`);
      }
    }
  });
});

test("the reference counts every case but the debatable ones, and none for the site where all is right", () => {
  const counted = PRACTICE_DEFECTS.filter((found) => !found.debatable);
  const reference = portalReference("Provincie Iepenmeer", PRACTICE_DEFECTS);
  assert.deepEqual(reference.findings!.map((found) => found.id), counted.map((found) => found.id));
  assert.match(reference.outcomeNote, /3\.3\.2-bestandseisen/);
  assert.deepEqual(portalReference("Provincie Hazelmeer", []).failed, []);
});

test("a sealed part opens with its own password only, and gives the same sites back", () => {
  const file = { sites: lock("sites", toJson(sites), "een"), key: lock("key", "de sleutel", "twee") };
  assert.deepEqual(fromJson(openSealed(file, "sites", "een")), sites);
  assert.equal(openSealed(file, "key", "twee"), "de sleutel");
  assert.throws(() => openSealed(file, "key", "een"), /opent de sleutel niet/);
  assert.throws(() => openSealed({ ...file, key: file.sites }, "key", "een"), /opent de sleutel niet/);
});
