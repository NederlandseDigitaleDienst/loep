import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { after, before, test } from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import { canonicalJson, sha256 } from "../src/lib/canonical.ts";
import { answerProblems, formHtml, type ExpertAnswers, type ExpertKey, type ExpertPackage } from "../src/lib/expert-package.ts";
import { tempDir } from "./temp-dir.ts";

// The form an expert fills in, in a browser: it opens from disk, without a server or a network.
const PACK: ExpertPackage = {
  schema: "loep/expert-package/1",
  label: "S1",
  wcagVersion: "2.2",
  items: [
    { nr: "B01", criterion: "1.1.1", url: "https://voorbeeld.example/", whereNl: "kop", claimNl: "Logo heeft geen tekstalternatief" },
    { nr: "B02", criterion: "2.4.7", url: "https://voorbeeld.example/contact", whereNl: "formulier", claimNl: "Geen focusrand op de knop" },
  ],
};
const KEY = { packageSha256: sha256(canonicalJson(PACK)), items: PACK.items.map((item, index) => ({ nr: item.nr, origin: index === 0 ? "loep" : "deskundige", id: item.nr, rewritten: false })) } as unknown as ExpertKey;

const dir = tempDir("expert-form-");
const path = join(dir, "formulier.html");
let browser: Browser;
before(async () => {
  writeFileSync(path, formHtml(PACK));
  browser = await chromium.launch();
});
after(() => browser.close());

async function open(colorScheme: "light" | "dark" = "light"): Promise<Page> {
  const page = await (await browser.newContext({ colorScheme })).newPage();
  await page.goto(pathToFileURL(path).href);
  return page;
}

async function save(page: Page): Promise<{ file: string; answers: ExpertAnswers }> {
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Bewaar als bestand" }).click()]);
  const file = join(dir, `${Math.random()}-${download.suggestedFilename()}`);
  await download.saveAs(file);
  return { file, answers: JSON.parse(readFileSync(file, "utf8")) as ExpertAnswers };
}

test("an expert fills in the form, goes on from a saved file in another browser, and hands in a complete one", async () => {
  const first = await open();
  await first.getByText("getoetst aan WCAG 2.2").waitFor();
  await first.getByRole("radio", { name: "Beoordelaar 2" }).check();
  await first.getByRole("group", { name: "Uw oordeel over B01" }).getByRole("radio", { name: "Terecht", exact: true }).check();
  const halfway = await save(first);
  assert.match(answerProblems(halfway.answers, KEY).join("\n"), /tussenstand/);

  const page = await open();
  await page.getByLabel("Open een eerder bewaard bestand").setInputFiles(halfway.file);
  await page.getByText("1 van de 2 bevindingen hebben een oordeel.").waitFor();
  await page.getByRole("group", { name: "Uw oordeel over B02" }).getByRole("radio", { name: "Onterecht" }).check();
  // An older file replaces newer answers only when the expert says so.
  let asked = 0;
  page.once("dialog", (dialog) => {
    asked++;
    void dialog.dismiss();
  });
  await page.getByLabel("Open een eerder bewaard bestand").setInputFiles(halfway.file);
  await page.getByText("Uw antwoorden staan er nog.").waitFor();
  assert.equal(asked, 1);
  assert.equal(await page.getByRole("group", { name: "Uw oordeel over B02" }).getByRole("radio", { name: "Onterecht" }).isChecked(), true);
  await page.getByRole("button", { name: "Oordelen afronden" }).click();
  // Without an explanation the form is not finished, and the message leads to the field.
  assert.equal(await page.locator("#gokken").isVisible(), false);
  await page.getByRole("button", { name: "B02: schrijf een toelichting" }).click();
  await page.keyboard.type("De rand is er wel.");
  await page.getByRole("button", { name: "Oordelen afronden" }).click();
  await page.getByRole("combobox", { name: "B01. Logo heeft geen tekstalternatief" }).selectOption("Een programma");
  const { answers } = await save(page);
  assert.deepEqual(answerProblems(answers, KEY), []);
  assert.deepEqual(answers.items, [{ nr: "B01", class: "terecht", reasonNl: "" }, { nr: "B02", class: "onterecht", reasonNl: "De rand is er wel." }]);
  assert.deepEqual(answers.guesses, [{ nr: "B01", origin: "programma" }, { nr: "B02", origin: "geen-idee" }]);
  assert.equal(answers.judge, 2);

  // The answers survive a reload, and the judgements stay locked once the origin has been asked.
  await page.reload();
  await page.getByText("2 van de 2 bevindingen hebben een oordeel.").waitFor();
  assert.equal(await page.getByRole("group", { name: "Uw oordeel over B02" }).getByRole("radio", { name: "Onterecht" }).isChecked(), true);
  assert.equal(await page.getByRole("group", { name: "Uw oordeel over B02" }).getByRole("radio", { name: "Terecht", exact: true }).isDisabled(), true);
  await page.getByLabel("Open een eerder bewaard bestand").setInputFiles(halfway.file);
  await page.getByText("Uw oordelen liggen al vast").waitFor();
});

test("answers are still there after every reload of the file, not after most of them", async () => {
  // With localStorage Chromium lost them in one of twenty reloads of a file from disk, and in one of four on a busy machine.
  for (let round = 0; round < 25; round++) {
    const page = await open();
    await page.getByRole("group", { name: "Uw oordeel over B01" }).getByRole("radio", { name: "Discutabel" }).check();
    await page.getByLabel("Toelichting bij B01").fill(`Ronde ${round}`);
    // Written, as another page of the same file would read it.
    await page.waitForFunction(async (text) => {
      const [{ name }] = (await indexedDB.databases()) as [{ name: string }];
      return new Promise((resolve) => {
        const request = indexedDB.open(name);
        request.onsuccess = () => {
          const saved = request.result.transaction("antwoorden").objectStore("antwoorden").get("laatste");
          saved.onsuccess = () => {
            request.result.close();
            resolve(saved.result?.items[0].reasonNl === text);
          };
        };
      });
    }, `Ronde ${round}`);
    await page.reload();
    await page.getByText("1 van de 2 bevindingen hebben een oordeel.").waitFor({ timeout: 5_000 });
    assert.equal(await page.getByLabel("Toelichting bij B01").inputValue(), `Ronde ${round}`);
    await page.context().close();
  }
});

test("a browser that keeps nothing says so, and the form still works", async () => {
  const page = await (await browser.newContext()).newPage();
  await page.addInitScript(() => {
    IDBFactory.prototype.open = () => {
      throw new DOMException("geweigerd", "SecurityError");
    };
  });
  await page.goto(pathToFileURL(path).href);
  await page.getByRole("radio", { name: "Beoordelaar 1" }).check();
  await page.getByText("Deze browser onthoudt uw antwoorden niet.").waitFor();
  assert.equal((await save(page)).answers.judge, 1);
});

test("the form has no failures of axe in light and dark, and fits on 320 pixels", async () => {
  const axe = readFileSync(createRequire(import.meta.url).resolve("axe-core"), "utf8");
  for (const scheme of ["light", "dark"] as const) {
    const page = await open(scheme);
    await page.setViewportSize({ width: 320, height: 640 });
    await page.getByRole("button", { name: "Oordelen afronden" }).click();
    await page.evaluate(() => (document.getElementById("gokken")!.hidden = false));
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
    await page.evaluate(axe);
    const violations = await page.evaluate(async () => (await (window as unknown as { axe: { run: () => Promise<{ violations: { id: string; nodes: { html: string }[] }[] }> } }).axe.run()).violations.map((rule) => `${rule.id}: ${rule.nodes[0]!.html}`));
    assert.deepEqual(violations, []);
  }
});
