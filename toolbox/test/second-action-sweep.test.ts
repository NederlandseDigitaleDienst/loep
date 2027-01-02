import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import type { SecondActionSite } from "../fixtures/tweede-handeling/key.ts";
import { startSecondActionSites, type SecondActionServer } from "../fixtures/tweede-handeling/serve.ts";
import { collect } from "../src/commands/collect.ts";
import { contrast } from "../src/commands/contrast.ts";
import { exploreContext } from "../src/commands/explore.ts";
import { inventory } from "../src/commands/inventory.ts";
import { sample } from "../src/commands/sample.ts";
import { states } from "../src/commands/states.ts";
import { readJson, sha256File, writeJson } from "../src/lib/canonical.ts";
import { EXTRACTORS } from "../src/lib/extractors.ts";
import { loadRun, type RunData } from "../src/lib/rundata.ts";
import { Daemon } from "../src/session/daemon.ts";
import { tempDir } from "./temp-dir.ts";

/**
 * The whole sweep on the two sites of fixtures/tweede-handeling, with the recipes recorded through a real session: what
 * the dossier says about each defect of the key, that it says nothing on the site where all is right, and that nothing was sent.
 */
describe("what only shows after a second action reaches the dossier", { timeout: 1_800_000 }, () => {
  let sites: SecondActionServer;
  let scratch: string;

  before(async () => {
    scratch = tempDir("loep-second-action-sweep-");
    sites = await startSecondActionSites({ vlasdonk: 0, roggendonk: 0 });
  });

  after(async () => {
    await sites?.close();
    rmSync(scratch, { recursive: true, force: true });
  });

  async function swept(site: SecondActionSite): Promise<RunData> {
    const run = join(scratch, site);
    const origin = sites.origins[site];
    await inventory({ baseUrl: `${origin}/`, out: run, maxPages: 2, fixedUrls: [`${origin}/`, `${origin}/agenda`] });
    const daemon = await Daemon.create(run, { hosts: [new URL(origin).host], baseUrl: `${origin}/`, strict: false }, { navigationDelayMs: 20 });
    const loep = async (command: string, args: string[] = []): Promise<Record<string, unknown>> => {
      const response = await daemon.handle({ op: "command", session: "verken", command, args, options: {} });
      assert.equal(response.ok, true, `${command}: ${JSON.stringify(response.print)}`);
      return response.print;
    };
    const ref = async (query: string): Promise<string> => ((await loep("find", [query])).found as string[])[0]!.split(" ")[0]!;
    try {
      await daemon.handle({ op: "start", session: "verken" });
      await loep("open", ["/"]);
      await loep("type", [await ref("css:#straat"), "text"]);
      await loep("state", ["save", "component-straten"]);
      await loep("open", ["/"]);
      await loep("click", [await ref("css:#balie")]);
      await loep("state", ["save", "component-balies"]);
      await loep("open", ["/agenda"]);
      await loep("click", [await ref("css:[data-toon=alles]")]);
      await loep("state", ["save", "component-activiteiten"]);
    } finally {
      await daemon.close();
    }
    const context = exploreContext(await readJson(join(run, "inventory.json")));
    const pageTypes = context.proposedPageTypes.map((type, index) => ({ ...type, id: `type-${index + 1}`, descriptionNl: `Paginatype ${index + 1}` }));
    const typeOf = (url: string): string => pageTypes.find((type) => JSON.stringify(type).includes(`"${url}"`))!.id;
    const component = (id: string, type: string, descriptionNl: string, page: string, postcondition: object) => ({ id, type, descriptionNl, pageTypes: [typeOf(page)], viewport: null, recipe: `component-${id}`, postcondition });
    const model = {
      version: 1,
      baseUrl: `${origin}/`,
      descriptionNl: "Dit is de website van een kleine gemeente. Inwoners zoeken er op wanneer het afval wordt opgehaald, kiezen een balie voor een afspraak en lezen in de agenda wat er te doen is. Voor het onderzoek valt op dat de lijsten met straten en balies pas na een handeling verschijnen, en dat vragen met twee antwoorden elk iets anders laten zien.",
      pageTypes,
      blockers: [],
      components: [
        component("straten", "other", "Suggesties onder het veld voor de straat", `${origin}/`, { kind: "visible", selector: "#straten" }),
        component("balies", "other", "Keuzelijst met balies", `${origin}/`, { kind: "visible", selector: "#balies" }),
        component("activiteiten", "other", "Lijst met activiteiten", `${origin}/agenda`, { kind: "visible", selector: "#lijst li" }),
      ],
      processes: [],
      frames: [],
      notesNl: [],
    };
    writeFileSync(join(run, "site.json"), JSON.stringify(model, null, 2));
    await writeJson(join(run, "site-check.json"), { ok: true, siteSha256: await sha256File(join(run, "site.json")), checkedAt: new Date().toISOString(), problems: [], replays: [], unusedRecipes: [] });
    await sample(run, "seed");
    await collect({ run, atOnce: 3 });
    await contrast(run, { atOnce: 3 });
    await states(run, { atOnce: 3, limits: { hover: 2, down: 1 } });
    return loadRun(run);
  }

  /** What the dossier of 1.4.3 and 4.1.3 says about the second actions. */
  function told(run: RunData) {
    type Rows = Record<string, any>;
    const text = EXTRACTORS.contrast!(run, "1.4.3") as Rows;
    const answers = (EXTRACTORS.revealedContent!(run, "1.4.3") as Rows).answers as Rows;
    const reads = EXTRACTORS.regionReads!(run, "4.1.3") as Rows;
    return { chosen: text.chosenOption as Rows, answers, reads, dialogs: run.states!.dialogs };
  }

  test("on the site with the defects, each one is in the dossier", async () => {
    const { chosen, answers, reads } = told(await swept("roggendonk"));
    assert.equal(chosen.examined, true, JSON.stringify(chosen));
    assert.equal(chosen.lists, 2);
    assert.equal(chosen.notMeasured, undefined, JSON.stringify(chosen.notMeasured));
    assert.deepEqual(chosen.failed.map((row: { state: string; scheme: string }) => `${row.state} ${row.scheme}`).sort(), ["component-balies dark", "component-straten dark", "component-straten light"]);
    assert.equal(answers.examined, true);
    const wrong = JSON.stringify(answers.failed);
    assert.match(wrong, /Schrijf hier geen persoonlijke gegevens op/);
    assert.match(wrong, /Wij sturen u alleen een bericht/);
    assert.equal(answers.failed.length, 2, wrong);
    const regions = reads.regions as { where: string; whyNl: string; read: { links: number } }[];
    assert.equal(regions.length, 1, JSON.stringify(regions));
    assert.deepEqual(sites.received.roggendonk, [], "nothing was sent");
  });

  test("on the site where all is right, nothing stands out and everything was looked at", async () => {
    const { chosen, answers, reads } = told(await swept("vlasdonk"));
    assert.equal(chosen.lists, 2);
    assert.deepEqual([chosen.failed, chosen.cantTell, chosen.notMeasured], [[], [], undefined]);
    assert.ok(chosen.passed >= 4, String(chosen.passed));
    assert.equal(answers.examined, true);
    assert.deepEqual([answers.failed, answers.cantTell, answers.notMeasured], [[], [], undefined]);
    assert.ok(answers.textsMeasured > 0);
    assert.deepEqual(reads.regions, []);
    assert.deepEqual(sites.received.vlasdonk, [], "nothing was sent");
  });
});
