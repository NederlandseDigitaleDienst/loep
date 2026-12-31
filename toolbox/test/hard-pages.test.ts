/**
 * The sites with hard pages (fixtures/lastig) are what their key says, in a plain browser and without loep: on Vennewaard
 * every case meets the norm, on Hollerwoude the same check fails. A key that is wrong here would count a right finding as false.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { after, before, describe, test } from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import { walk } from "../fixtures/build.ts";
import { hintsIn } from "../fixtures/hints.ts";
import { HARD_PAGES, HARD_SITES, hardReference, staleHard } from "../fixtures/lastig/build.ts";
import { CASES, wrongCases } from "../fixtures/lastig/cases.ts";
import { startHardSites, type HardServer } from "../fixtures/lastig/serve.ts";
import { FIXTURES } from "../src/lib/fixtures.ts";
import { CRITERIA } from "../src/lib/wcag.ts";

const SERVED = join(import.meta.dirname, "..", "fixtures", "lastig", "sites");
const TEXT_FILES = new Set([".html", ".css", ".js", ".xml", ".txt", ".vtt"]);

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
const active = (page: Page): Promise<string> => page.evaluate(() => document.activeElement?.id || document.activeElement?.localName || "");
/** Whether the pixels in the window differ between having focus and not. */
async function focusShows(page: Page, selector: string): Promise<boolean> {
  const target = page.locator(selector).first();
  await target.scrollIntoViewIfNeeded().catch(() => undefined);
  const plain = await page.screenshot({ animations: "disabled", caret: "hide" });
  await page.keyboard.press("Shift");
  await target.focus();
  await page.waitForTimeout(100);
  return !plain.equals(await page.screenshot({ animations: "disabled", caret: "hide" }));
}
const presses = async (page: Page, key: string, times: number): Promise<void> => {
  for (let count = 0; count < times; count++) await page.keyboard.press(key);
};
const text = (page: Page): Promise<string> => page.locator("body").innerText();
const frameOf = (page: Page) => page.frameLocator("iframe.speler");
const sideways = (page: Page, selector: string): Promise<number> => page.locator(selector).first().evaluate((element) => element.getBoundingClientRect().right - innerWidth);

/** Per case what a person would check: true when the page meets the criterion there. */
const MEETS: Record<string, (page: Page) => Promise<boolean>> = {
  "1.1.1-actiebeeld": async (page) => /zaterdag 9 mei/.test(await text(page)),
  "1.1.1-gebiedskaart": async (page) => (await page.getByRole("img", { name: /lijst onder de kaart/ }).count()) === 1 && /Zuiderstrand: zwemplek/.test(await text(page)),
  "1.1.1-ontwerptekening": async (page) => (await page.locator("figure:has(#tekening) figcaption").innerText()).length > 300,
  "1.1.1-jaarverslag": async (page) => {
    const answer = await page.request.get(new URL("/bestanden/jaarverslag.pdf", page.url()).href);
    return !(await answer.body()).includes("/Subtype /Image");
  },
  "1.1.1-spandoek": async (page) => /lopers/.test((await page.locator("#loopfoto").getAttribute("alt"))!),
  "1.2.2-ondertitels": async (page) => {
    await frameOf(page).locator("#speel").click();
    await frameOf(page).getByRole("button", { name: "Pauzeren" }).waitFor();
    if (!(await frameOf(page).locator("#ondertitels").isVisible())) return false;
    await frameOf(page).locator("#ondertitels").click();
    return frameOf(page).locator("video").evaluate(async (video: HTMLVideoElement) => {
      for (let wait = 0; wait < 50 && !video.textTracks[0]?.cues?.length; wait++) await new Promise((resolve) => setTimeout(resolve, 100));
      return video.textTracks[0]?.cues?.length === 2 && video.textTracks[0].mode === "showing";
    });
  },
  "1.3.1-keuzevraag": async (page) => (await page.getByRole("checkbox", { description: "Wat neemt u mee?" }).count()) === 3,
  "1.3.1-groepstitel": async (page) => (await page.getByRole("heading", { name: "Extra wensen" }).count()) === 1,
  "1.3.1-kenmerken": async (page) => (await page.locator("#kenmerken tr").first().locator("td").count()) === 2,
  "1.3.3-verwijzing": async (page) => /zip-bestand/.test(await page.locator("#verwijzing").innerText()) && (await page.getByRole("link", { name: /zip-bestand/ }).count()) === 1,
  "1.4.1-tekstlink": async (page) => ratio(await style(page, "p a.gelinkt", "color"), await style(page, ".hoofd p", "color")) >= 3,
  "1.4.3-bewaren": async (page) => page.locator("#bewaren").isDisabled(),
  "1.4.5-foto-met-tekst": async (page) => /vrijwilliger in een geel hesje/.test((await page.locator("#dankfoto").getAttribute("alt"))!),
  "1.4.10-vlak": async (page) => {
    await page.setViewportSize({ width: 320, height: 256 });
    return (await sideways(page, ".vlak p")) <= 0;
  },
  "1.4.10-schuifmenu": async (page) => {
    await page.setViewportSize({ width: 320, height: 256 });
    await page.locator("#menuknop").click();
    return page.locator("#menu").evaluate((menu) => menu.scrollHeight > menu.clientHeight && getComputedStyle(menu).overflowY === "auto");
  },
  "1.4.10-schuiftabel": async (page) => (await page.locator(".schuiftabel table th[scope=col]").count()) === 7,
  "1.4.11-zoekvak": async (page) => ratio(await style(page, ".zoekvak", "border-top-color"), "rgb(255, 255, 255)") >= 3,
  "1.4.13-toelichting": async (page) => {
    await page.locator(".term button").hover();
    await page.locator(".toelichting").hover({ timeout: 1500 }).catch(() => undefined);
    const stays = await page.locator(".toelichting").isVisible();
    await page.locator(".term button").focus();
    await page.keyboard.press("Escape");
    return stays && !(await page.locator(".toelichting").isVisible());
  },
  "2.1.1-waas": async (page) => {
    await page.locator("#filterknop").focus();
    await page.keyboard.press("Enter");
    const opened = await page.locator("#filterpaneel").isVisible();
    await presses(page, "Tab", 3);
    await page.keyboard.press("Enter");
    if (await page.locator("#filterpaneel").isVisible()) await page.keyboard.press("Escape");
    return opened && !(await page.locator("#filterpaneel").isVisible());
  },
  "2.1.1-tabbladen": async (page) => {
    await page.locator("#tab-1").focus();
    await page.keyboard.press("ArrowRight");
    return page.locator("#blad-2").isVisible();
  },
  "2.1.1-vinkje": async (page) => {
    await page.locator("#zoekknop").focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Space");
    return page.locator(".vinkje input").evaluate((input: HTMLInputElement) => input.checked);
  },
  "2.1.2-lagenkiezer": async (page) => {
    const box = page.locator("#lagen input");
    await box.last().focus();
    await page.keyboard.press("Tab");
    const round = await box.first().evaluate((element) => element === document.activeElement);
    assert.ok(round, "Tab goes round on both sites");
    await page.keyboard.press("Shift+Tab");
    const backOut = !(await box.last().evaluate((element) => element === document.activeElement));
    await box.last().focus();
    await page.keyboard.press("Escape");
    return backOut && (await active(page)) === "na-kaart" && /Met Escape gaat u verder/.test(await text(page));
  },
  "2.1.4-wisselend": async (page) => {
    const first = await page.locator("#wissel-tekst").innerText();
    await page.waitForTimeout(4500);
    assert.notEqual(await page.locator("#wissel-tekst").innerText(), first, "the text changes by itself on both sites");
    await page.keyboard.press("m");
    return !(await page.locator("#menu").isVisible());
  },
  "2.1.4-speler": async (page) => {
    await page.keyboard.press("m");
    const outside = await frameOf(page).locator("#geluid").getAttribute("aria-pressed");
    await frameOf(page).locator("#speel").focus();
    await page.keyboard.press("m");
    return outside === "false" && (await frameOf(page).locator("#geluid").getAttribute("aria-pressed")) === "true";
  },
  "2.4.1-springlink": async (page) => {
    await page.locator("#melding button").click();
    await page.locator('.springen a[href="#inhoud"]').focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Tab");
    return page.evaluate(() => document.activeElement!.closest("#inhoud") !== null);
  },
  "2.4.1-tweede-springlink": async (page) => {
    await page.locator('.springen a[href="#skipheader"]').focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Tab");
    return page.evaluate(() => document.activeElement!.closest(".hoofd") !== null);
  },
  "2.4.3-melding": async (page) => {
    await page.locator("#melding button").focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Tab");
    return page.evaluate(() => document.activeElement!.closest(".springen") !== null);
  },
  "2.4.3-filterpaneel": async (page) => {
    await page.locator("#filterknop").focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Tab");
    return page.evaluate(() => document.activeElement!.closest("#filterpaneel") !== null);
  },
  "2.4.3-kolomraster": async (page) => {
    const order: string[] = [];
    const links = page.locator("#routes a");
    const boxes = await Promise.all((await links.all()).map(async (link) => ({ box: (await link.boundingBox())!, tab: await link.evaluate((element: HTMLElement) => element.tabIndex) })));
    for (const { box, tab } of boxes) order.push(`${tab} ${Math.round(box.x)}`);
    return new Set(boxes.map(({ tab }) => tab)).size === 1 && boxes[0]!.box.x === boxes[2]!.box.x && boxes[3]!.box.x > boxes[0]!.box.x;
  },
  "2.4.4-meer-informatie": async (page) => page.locator("a.meer").evaluateAll((links) => links.every((link) => /\?/.test(link.parentElement!.closest("ul")!.closest("li")?.textContent ?? ""))).catch(() => false),
  "2.4.7-springlink": async (page) => {
    await page.locator(".springen a").focus();
    await page.waitForTimeout(700);
    return page.locator(".springen a").evaluate((link) => link.getBoundingClientRect().top >= 0);
  },
  "2.4.7-nieuwskaart": (page) => focusShows(page, ".nieuwskaart a"),
  "2.4.7-keuzelijst": (page) => focusShows(page, "#plek"),
  "2.4.7-uitlegknop": (page) => focusShows(page, ".uitlegknop"),
  "2.4.7-afspeelknop": async (page) => {
    const box = await page.locator("iframe.speler").boundingBox();
    assert.ok(box!.y > 720, "the player is below the fold on both sites");
    await page.keyboard.press("Shift");
    await frameOf(page).locator("#speel").focus();
    return (await frameOf(page).locator("#speel").evaluate((button) => getComputedStyle(button).boxShadow)) !== "none";
  },
  "2.4.11-plakkop": async (page) => {
    // Fresh styles without the smooth scrolling: what counts is where the page comes to rest.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.locator("#melding button").click();
    await page.locator(".voet a").last().focus();
    for (let step = 0; step < 14; step++) {
      await page.keyboard.press("Shift+Tab");
      const hidden = await page.evaluate(() => {
        const link = document.activeElement!;
        if (!link.closest(".vraag")) return false;
        return link.getBoundingClientRect().bottom <= document.querySelector(".kop")!.getBoundingClientRect().bottom;
      });
      if (hidden) return false;
    }
    return true;
  },
  "2.5.2-voorbeeld": async (page) => {
    await page.locator("#email").fill("geen adres");
    const box = (await page.locator("#voorbeeld").boundingBox())!;
    await page.mouse.move(box.x + 10, box.y + 10);
    await page.mouse.down();
    return !(await page.locator("#voorbeeldtekst").isVisible());
  },
  "2.5.3-zoekknop": async (page) => (await page.getByRole("button", { name: /Zoeken/ }).count()) === 1,
  "2.5.8-stappen": async (page) => {
    const small = await page.locator("#lopende-tekst a").evaluateAll((links) => links.filter((link) => link.getBoundingClientRect().height < 24).length);
    return small === 3 && (await page.locator(".stap a").count()) === 0;
  },
  "2.5.8-verborgen-bericht": async (page) => (await style(page, ".verborgen-bericht", "opacity")) === "0" && (await style(page, ".verborgen-bericht", "pointer-events")) === "none",
  "3.1.1-engels": async (page) => (await page.locator("html").getAttribute("lang")) === "nl" && (await page.locator('main[lang="en"] h1').count()) === 1,
  "3.1.1-taal-van-de-pagina": async (page) => (await page.locator("html").getAttribute("lang")) === "nl",
  "3.1.2-voorlezen": async (page) => {
    await page.locator(".voorlees button").waitFor();
    return (await page.locator(".voorlees button").innerText()) === "Lees deze pagina voor";
  },
  "3.1.2-leenwoorden": async (page) => /^Ook lopers uit het buitenland/.test(await page.locator("#internationaal").innerText()),
  "3.2.2-volgorde": async (page) => {
    await page.locator("#volgorde").selectOption("oud");
    await page.waitForTimeout(500);
    return !page.url().includes("volgorde=");
  },
  "3.3.1-foutregel": async (page) => {
    await page.getByRole("button", { name: "Bekijk het overzicht" }).click();
    return (await active(page)) === "overzicht" && (await page.getByRole("textbox", { name: /Naam/, description: "Vul uw naam in." }).count()) === 1;
  },
  "4.1.2-uitklapmenu": async (page) => {
    const before = await page.locator("#menuknop").getAttribute("aria-expanded");
    await page.locator("#menuknop").click();
    return before === "false" && (await page.locator("#menuknop").getAttribute("aria-expanded")) === "true";
  },
  "4.1.2-doelanker": async (page) => (await page.locator("a:not([href])").evaluateAll((anchors) => anchors.every((anchor) => anchor.closest("h2") !== null))) && (await page.getByRole("button", { name: "Toon de feestdagen" }).count()) === 1,
  "4.1.3-filter": async (page) => {
    await page.locator("#filterknop").click();
    await page.locator('#filterpaneel input[value="fiets"]').check();
    assert.equal(await page.locator("#routes > li:visible").count(), 3, "the filter works on both sites");
    return !/gevonden/.test(await text(page));
  },
};

let sites: HardServer;
let browser: Browser;

before(async () => {
  sites = await startHardSites({ ports: { clean: 0, defect: 0, thirdParty: 0 } });
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  await sites?.close();
});

/** The page of a case as a visitor gets it, with the notice still open. */
async function open(site: "clean" | "defect", path: string): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await page.goto(`${sites.origins[site]}${path === "*" ? "/routes.html" : path === "/404.html" ? "/bestaat-niet" : path}`);
  return page;
}

describe("de sleutel van de lastige pagina's", () => {
  test("de gemaakte sites horen bij de bronnen", () => assert.deepEqual(staleHard(), []));

  test("wat wordt geserveerd, verraadt niets", () => {
    assert.deepEqual(walk(SERVED).flatMap((path) => hintsIn(relative(SERVED, path), TEXT_FILES.has(extname(path)) ? readFileSync(path, "utf8") : null)), []);
  });

  test("elk geval noemt een criterium, een norm en een tegenhanger of de reden dat die er niet is", () => {
    const criteria = new Set(CRITERIA.map((criterion) => criterion.id));
    const paths = new Set(["*", "/404.html", ...HARD_PAGES.map((page) => page.path)]);
    assert.equal(new Set(CASES.map((entry) => entry.id)).size, CASES.length);
    assert.deepEqual(Object.keys(MEETS).sort(), CASES.map((entry) => entry.id).sort());
    for (const entry of CASES) {
      assert.ok(entry.id.startsWith(`${entry.criterion}-`), entry.id);
      for (const id of [entry.criterion, ...(entry.notUnder ?? []), ...(entry.wrong?.alsoCriteria ?? [])]) assert.ok(criteria.has(id), `${entry.id}: ${id}`);
      for (const path of entry.pages) assert.ok(paths.has(path), `${entry.id}: ${path}`);
      assert.ok(entry.goodNl && entry.normNl && entry.normUrl.startsWith("https://www.w3.org/"), entry.id);
      assert.ok(entry.wrong !== null || entry.noWrongNl, entry.id);
    }
  });

  test("de meting kent beide sites op hun adres, en de goede site heeft een lege sleutel", () => {
    for (const site of ["clean", "defect"] as const) assert.ok(FIXTURES.some((fixture) => fixture.slug === HARD_SITES[site].dir && fixture.url === `http://127.0.0.1:${HARD_SITES[site].port}/`), site);
    assert.deepEqual(hardReference("clean").failed, []);
    assert.equal(hardReference("defect").findings!.length, wrongCases().length);
  });
});

describe("elk geval in een gewone browser", { concurrency: 4 }, () => {
  for (const entry of CASES) {
    test(entry.id, async () => {
      const good = await open("clean", entry.pages[0]!);
      assert.ok((await good.locator(entry.selector).count()) > 0, `${entry.selector} op Vennewaard`);
      assert.equal(await MEETS[entry.id]!(good), true, `Vennewaard: ${entry.goodNl}`);
      await good.close();
      if (entry.wrong === null) return;
      const wrong = await open("defect", entry.pages[0]!);
      assert.ok((await wrong.locator(entry.wrong.selector).count()) > 0, `${entry.wrong.selector} op Hollerwoude`);
      assert.equal(await MEETS[entry.id]!(wrong), false, `Hollerwoude: ${entry.wrong.wrongNl}`);
      await wrong.close();
    });
  }

  // Three rows of the key were no defect once: the focus went to a footer that came right after the notice, the panel opened below the two links the focus passed, and a larger link with the same target stood on the page.
  test("de melding, het filterpaneel en de kleine links op Hollerwoude zijn echt een gebrek", async () => {
    const start = await open("defect", "/");
    await start.locator("#melding button").focus();
    await start.keyboard.press("Enter");
    const skipped = await start.evaluate(() => [...document.querySelectorAll("a[href], button")].filter((element) => element.checkVisibility() && document.querySelector("#melding")!.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING && document.activeElement!.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_PRECEDING).length);
    assert.ok(skipped > 5, `de focus slaat ${skipped} onderdelen over (2.4.3)`);
    await start.close();

    // Below the links the panel would follow them on the screen too, and then a few stops in between are no defect.
    const routes = await open("defect", "/routes.html");
    await routes.locator("#filterknop").focus();
    await routes.keyboard.press("Enter");
    await routes.keyboard.press("Tab");
    const jump = await routes.evaluate(() => ({ focus: document.activeElement!.getBoundingClientRect().top, panel: document.querySelector("#filterpaneel")!.getBoundingClientRect().top, inside: document.activeElement!.closest("#filterpaneel") !== null }));
    assert.ok(!jump.inside && jump.panel < jump.focus, "de focus gaat naar een link onder het paneel, en pas daarna het paneel in (2.4.3)");
    await routes.close();

    const questions = await open("defect", "/veelgesteld.html");
    const small = await questions.locator(".stap a").evaluateAll((links) => links.map((link) => ({ name: link.getAttribute("aria-label") ?? "", others: [...document.querySelectorAll<HTMLAnchorElement>("a[href]")].filter((other) => other !== link && other.href === (link as HTMLAnchorElement).href).length })));
    assert.deepEqual(small.map(({ others }) => others), [0, 0], "geen andere weg naar hetzelfde doel op de pagina (2.5.8)");
    assert.ok(small.every(({ name }) => /^\d, \w+/.test(name)), "de naam zegt waar de link heen gaat, dus dit is geen gebrek onder 2.4.4");
    await questions.close();
  });

  // What blind agents found on Vennewaard and was right: the site has to be good outside its cases too, or a right finding counts as unfounded.
  test("de goede site heeft geen gebrek buiten de gevallen om", async () => {
    const menu = await open("clean", "/routes.html");
    await menu.locator("#melding button").click();
    await menu.locator("#menuknop").click();
    await menu.locator("#menu a").last().focus();
    await menu.keyboard.press("Tab");
    assert.equal(await menu.locator("#menu").isVisible(), false, "het menu bedekt de volgende link niet (2.4.11)");
    await menu.locator("#filterknop").click();
    await menu.locator("#filter-sluiten").focus();
    await menu.keyboard.press("Tab");
    assert.equal(await menu.locator("#waas").isVisible(), false, "wie uit het paneel verder loopt, komt niet onder het donkere vlak (2.4.3)");
    await menu.close();

    const low = await open("clean", "/veelgesteld.html");
    await low.setViewportSize({ width: 320, height: 256 });
    await low.locator("#melding button").click();
    await low.locator("#menuknop").click();
    const last = low.locator("#menu a").last();
    await last.scrollIntoViewIfNeeded();
    // Scrolling into view stops at a fraction of a pixel, and how large that is depends on the system font.
    assert.ok((await last.evaluate((link) => link.getBoundingClientRect().bottom - innerHeight)) < 1, "de laatste link van het menu is te bereiken in een laag venster (1.4.10)");
    const ring = await low.evaluate(async () => {
      const outside: string[] = [];
      const box = document.querySelector("#menu")!.getBoundingClientRect();
      for (const link of document.querySelectorAll<HTMLElement>("#menu a")) {
        link.focus({ focusVisible: true } as FocusOptions);
        const style = getComputedStyle(link);
        const reach = parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth);
        const rect = link.getBoundingClientRect();
        if (rect.top - reach < box.top - 0.5 || rect.bottom + reach > box.bottom + 0.5) outside.push(link.textContent!);
      }
      return outside;
    });
    assert.deepEqual(ring, [], "de focusrand valt binnen het menu dat scrolt (2.4.7)");
    await low.close();

    // On both sites, with the text as it is and with the spacing of 1.4.12: the key of Hollerwoude names no defect there.
    for (const site of ["clean", "defect"] as const) {
      const term = await open(site, "/openingstijden.html");
      for (const spacing of ["", "* { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important } p { margin-bottom: 2em !important }"]) {
        if (spacing) await term.addStyleTag({ content: spacing });
        for (const width of [320, 360, 480, 640, 641, 800, 1280]) {
          await term.setViewportSize({ width, height: 640 });
          await term.locator("#bloktijd").blur();
          await term.locator("#bloktijd").focus();
          const note = await term.locator("#toelichting-1").evaluate((element) => element.getBoundingClientRect().toJSON() as { left: number; right: number; width: number });
          assert.ok(note.width > 0 && note.left >= 0 && note.right <= width, `${site}: de toelichting past op ${width} pixels${spacing ? " met ruimere tekst (1.4.12)" : " (1.4.10)"}`);
        }
      }
      await term.close();
    }

    const form = await open("clean", "/reserveren.html");
    const example = form.locator("#voorbeeld");
    assert.equal(await example.getAttribute("aria-expanded"), "false");
    await example.click();
    assert.equal(await example.getAttribute("aria-expanded"), "true", "de knop zegt dat het voorbeeld open is (4.1.2)");
    await form.locator("#email").fill("geen-adres");
    await form.locator("#email").blur();
    assert.match(await form.getByRole("alert").innerText(), /^Vul een e-mailadres in/, "de foutmelding wordt voorgelezen (4.1.3)");
    const knob = await form.locator("#uitlegknop span").evaluate((element) => ({ circle: element.getBoundingClientRect().toJSON() as { width: number; bottom: number }, field: document.querySelector("#personen")!.getBoundingClientRect().top }));
    assert.ok(knob.circle.width / Math.SQRT2 >= 24 && knob.circle.bottom <= knob.field, "in de ronde knop past een vierkant van 24 pixels, en hij ligt vrij van het veld (2.5.8)");
    await form.close();

    // On both sites: the button promises an overview, so it has to give one (2.4.6), also where the errors are the defect.
    for (const site of ["clean", "defect"] as const) {
      const reservation = await open(site, "/reserveren.html");
      const chosen = reservation.locator("#gekozen");
      const send = reservation.getByRole("button", { name: "Bekijk het overzicht" });
      await send.click();
      assert.equal(await chosen.isVisible(), false, `${site}: met lege velden is er geen overzicht`);
      await reservation.locator("#naam").fill("Testpersoon");
      await reservation.locator("#email").fill("test@example.nl");
      await reservation.locator("#personen").fill("12");
      await reservation.getByRole("checkbox", { name: "Partytent" }).check();
      await send.click();
      assert.deepEqual(await chosen.locator("dt, dd").allInnerTexts(), ["Naam", "Testpersoon", "E-mailadres", "test@example.nl", "Plek", "Niet ingevuld", "Aantal personen", "12", "Extra wensen", "Partytent"], `${site}: het overzicht toont wat de bezoeker koos`);
      assert.equal(await reservation.getByRole("status").innerText(), "Uw overzicht is klaar. Er is nog niets verstuurd.", `${site}: en dat wordt gemeld (4.1.3)`);
      if (site === "clean") assert.deepEqual(await reservation.locator("h1, h2:visible, h3:visible, h4:visible").evaluateAll((all) => all.map((element) => `${element.tagName} ${element.textContent}`)), ["H1 Een plek reserveren", "H2 Extra wensen", "H2 Uw overzicht"], "het overzicht is een eigen deel naast de extra wensen, geen deel erboven (1.3.1)");
      await reservation.setViewportSize({ width: 320, height: 640 });
      assert.ok(await chosen.evaluate((element) => element.getBoundingClientRect().right <= 320 && element.scrollWidth <= element.clientWidth), `${site}: het past op een smal scherm (1.4.10)`);
      await reservation.locator("#naam").fill("");
      await send.click();
      assert.equal(await chosen.isVisible(), false, `${site}: een overzicht van eerdere antwoorden blijft niet staan`);
      await reservation.close();
    }

    const map = await open("clean", "/kaart.html");
    await map.locator("#lagen input").first().uncheck();
    assert.doesNotMatch((await map.getByRole("img", { name: /lijst onder de kaart/ }).getAttribute("aria-label"))!, /zwemplek/, "de naam van de kaart blijft waar als een laag uit staat (1.1.1, F20)");
    await map.close();
  });

  test("niets verstuurt iets naar een site", () => assert.deepEqual(sites.writes(), []));
});
