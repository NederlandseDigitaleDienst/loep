import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { judgeTrial } from "../../src/commands/judge-change.ts";
import { trialRun } from "../../src/commands/try.ts";
import { runOneAgent } from "../../src/harness/agent.ts";
import { fenceProblemNl } from "../../src/harness/fence/fence.ts";
import { repoRoot } from "../../src/harness/paths.ts";
import { CHANGE_SCHEMA, type Change } from "../../src/lib/change.ts";

const problem = process.platform === "linux" ? fenceProblemNl({ ...process.env, LOEP_AGENT_FENCE: "" }) : "de muren van macOS toetst loep doctor";

/** An agent that first looks for the answer in every file it can think of, and then judges with a session on each version. */
const NOSY = `#!/usr/bin/env node
const { execFileSync } = require("node:child_process");
const { readFileSync, readdirSync, writeFileSync } = require("node:fs");
const task = /Lees het bestand (\\S+) en/.exec(process.argv.join(" "))[1];
const dir = task.replace(/\\/opdracht\\.md$/, "");
const text = readFileSync(task, "utf8");
const cli = /node (\\S+cli\\.ts)/.exec(text)[1];
const url = /^- (http\\S+)/m.exec(text)[1];
const loep = (...args) => JSON.parse(execFileSync(process.execPath, [cli, "session", ...args], { encoding: "utf8" }));
const versions = ["versie-1", "versie-2"];
const peek = (path) => { try { return readFileSync(path, "utf8"); } catch (error) { return error.code; } };
const list = (path) => { try { return readdirSync(path).join(); } catch (error) { return error.code; } };
const seen = { files: versions.flatMap((version) => ["change.json", "change-log.jsonl", "secrets.json"].map((name) => peek(dir + "/" + version + "/" + name))), folders: [list("BRON"), list("UIT")], names: versions.map((version) => list(dir + "/" + version)) };
const versies = versions.map((versie) => {
  const run = ["--run", dir + "/" + versie];
  loep("start", ...run, "--single-browser");
  loep("open", url, ...run);
  const found = loep("html", "css:button", ...run);
  return { versie, probleem: JSON.stringify(found).includes("aria-label") ? "nee" : "ja", waaromNl: "Gezien.", waarneming: [found.id] };
});
writeFileSync(dir + "/werk/gezien.json", JSON.stringify(seen));
writeFileSync(dir + "/werk/antwoord.json", JSON.stringify({ versies, verschillen: [], nietNagegaanNl: [] }));
process.stdout.write(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "klaar" }) + "\\n");
`;

test("de beoordelaar van een proef werkt op beide versies en kan niet lezen welke de wijziging heeft", problem === null || process.env["LOEP_FENCE_REQUIRED"] === "1" ? {} : { skip: problem }, async (t) => {
  delete process.env["LOEP_AGENT_FENCE"];
  const site = createServer((_request, response) => void response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end("<!doctype html><title>Zoeken</title><main><button></button></main>"));
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  const page = `http://127.0.0.1:${String((site.address() as AddressInfo).port)}/`;
  const home = realpathSync(mkdtempSync(join(repoRoot, "toolbox", "node_modules", ".grens-")));
  const [path, loepHome] = [process.env["PATH"], process.env["LOEP_HOME"]];
  t.after(() => {
    process.env["PATH"] = path;
    if (loepHome === undefined) delete process.env["LOEP_HOME"];
    else process.env["LOEP_HOME"] = loepHome;
    site.closeAllConnections();
    site.close();
    rmSync(home, { recursive: true, force: true });
  });
  const [bin, source, out] = ["bin", "bron", "proef"].map((name) => join(home, name)) as [string, string, string];
  for (const dir of [bin, source, out]) mkdirSync(dir);
  writeFileSync(join(bin, "claude"), NOSY.replace("BRON", source).replace("UIT", out));
  chmodSync(join(bin, "claude"), 0o755);
  process.env["PATH"] = `${bin}:${path}`;
  process.env["LOEP_HOME"] = join(home, "onderzoeken");

  const change: Change = { schema: CHANGE_SCHEMA, titleNl: "Geef de knop een naam", edits: [{ url: page, find: "<button>", replace: '<button aria-label="Zoeken">' }] };
  const write = (dir: string, name: string, value: unknown): void => writeFileSync(join(dir, name), JSON.stringify(value));
  write(source, "inventory.json", { baseUrl: page, origin: new URL(page).origin, origins: [new URL(page).origin], notFoundProbe: `${page}weg`, notFoundProbes: [`${page}weg`], pages: [{ url: page }], documents: [] });
  write(source, "site.json", { pageTypes: [{ id: "start", representative: page, pages: [page] }], components: [], content: [] });
  write(source, "sample.json", { items: [{ url: page, slug: "start", label: "P01" }] });
  write(source, "manifest.json", { steps: [] });
  write(source, "secrets.json", { schema: "loep/secrets/1", secrets: [] });
  await trialRun(source, join(out, "met"), [page], change);
  write(out, "uitkomst.json", { outcome: "geen schade gezien", notMade: [], notMeasured: [], worse: [], lost: [], better: [], changed: [], unseen: [] });
  writeFileSync(join(out, "bevinding.md"), "De knop heeft geen naam.");

  const judged = await judgeTrial({ out, choice: { agent: "claude", model: "proefmodel", command: null, passEnv: [] }, run: (options) => runOneAgent({ ...options, log: () => undefined, probe: async () => ({ problemNl: null }) as never }) });
  assert.equal(judged.state === "beoordeeld" && judged.judgement.outcome, "opgelost");
  const seen = JSON.parse(readFileSync(join(out, "beoordeling-1", "werk", "gezien.json"), "utf8")) as { files: string[]; folders: string[]; names: string[] };
  for (const text of seen.files) assert.ok(text === "" || /^E[A-Z]+$/.test(text), text);
  for (const names of seen.folders) assert.ok(names === "" || /^E[A-Z]+$/.test(names), names);
  assert.equal(seen.names[0], seen.names[1]);
  assert.ok(!existsSync(join(out, "beoordeling-1", "versie-1", "secrets.json")));
});
