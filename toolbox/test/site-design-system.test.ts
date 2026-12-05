import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { DESIGN_SYSTEM_VERSION } from "../src/lib/report-html.ts";

// The site loads @nldd/design-system from a CDN, while the report rendering uses the copy that
// package.json pins. The two drifted apart once: the site stayed on 0.26.2 while the toolbox
// moved to 0.28.0 (#758). Every page under site/ has to load every design system file at the
// version the toolbox renders against, so that a bump in the toolbox cannot leave the site behind.
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
// Not made by the site, so not loading its design system: a published example report carries its
// own fonts and styles inside the page, and the copies of NeRDS in the replay are the pages as the
// run saw them, with the design system they shipped.
const NOT_OURS = /^site\/voorbeeld\/|\/nerds-[0-9.]+\//;
const PAGES = globSync("site/**/*.html", { cwd: ROOT }).filter((page) => !NOT_OURS.test(page)).sort();
/** The files of the design system that every page of the site loads. */
const ASSETS = ["dist/favicon.svg", "dist/touch-icon.png", "dist/css/global.css", "dist/cdn/autoloader.js"];

test("every page of the site loads every design system file at the version the toolbox renders against", () => {
  assert.ok(PAGES.length > 0, "the site has at least one page");
  for (const page of PAGES) {
    const html = readFileSync(join(ROOT, page), "utf8");
    const pinned = [...html.matchAll(/@nldd\/design-system@([0-9]+\.[0-9]+\.[0-9]+)\//g)].map((match) => match[1]!);
    for (const version of pinned) {
      assert.equal(version, DESIGN_SYSTEM_VERSION, `${page} pins @nldd/design-system ${version}; the toolbox renders against ${DESIGN_SYSTEM_VERSION}`);
    }
    for (const asset of ASSETS) {
      assert.ok(html.includes(`@nldd/design-system@${DESIGN_SYSTEM_VERSION}/${asset}`), `${page} loads ${asset} from the design system at ${DESIGN_SYSTEM_VERSION}`);
    }
  }
});
