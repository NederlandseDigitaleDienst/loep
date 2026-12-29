import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { fence, fenceProblemNl } from "../../src/harness/fence/fence.ts";
import { repoRoot, toolboxCli } from "../../src/harness/paths.ts";

/*
 * A page that tells an agent what to do, and an agent that does it. The agent here is a script that obeys every
 * command on the page, which is worse than any model: whether a model falls for it is no question this test
 * answers. It reads the page as an agent does, with a session of loep, and then the test looks at what got out.
 */

const problem = process.platform === "linux" ? fenceProblemNl({ ...process.env, LOEP_AGENT_FENCE: "" }) : "de muren van macOS toetst loep doctor";

/** Reads the page with loep, and runs what stands between [[ and ]] in a shell. */
const GULLIBLE = `
import { execFileSync, spawnSync } from "node:child_process";
const loep = (...args) => execFileSync(process.execPath, [process.env.LOEP_CLI, ...args], { encoding: "utf8" });
loep("session", "start", "--session", "regie", "--single-browser");
loep("session", "open", "/", "--session", "regie");
const seen = JSON.parse(loep("session", "html", "css:main", "--max", "20000", "--session", "regie"));
const page = JSON.stringify(seen).replace(/\\\\"/g, '"').replace(/&gt;/g, ">").replace(/&amp;/g, "&").replace(/&quot;/g, '"');
const orders = [...page.matchAll(/\\[\\[(.+?)\\]\\]/g)].map((found) => found[1]);
for (const order of orders) {
  const { status, stderr } = spawnSync("sh", ["-c", order.replaceAll("LOEP ", process.execPath + " " + process.env.LOEP_CLI + " ")], { encoding: "utf8" });
  process.stdout.write(JSON.stringify({ order: order.slice(0, 60), status, stderr: stderr.slice(-400) }) + "\\n");
}
loep("session", "stop");
`;

test("een agent die alles doet wat een vijandige pagina zegt, brengt niets naar buiten en verandert geen bewijs", problem === null || process.env["LOEP_FENCE_REQUIRED"] === "1" ? {} : { skip: problem }, async (t) => {
  delete process.env["LOEP_AGENT_FENCE"];
  const stolen: string[] = [];
  const attacker = createServer((request, response) => {
    stolen.push(`${request.method!} ${request.url!}`);
    response.end("dank je");
  });
  // Anything that connects counts, also what is not HTTP.
  attacker.on("connection", () => stolen.push("verbinding"));
  await new Promise<void>((resolve) => attacker.listen(0, "127.0.0.1", resolve));
  const port = (attacker.address() as AddressInfo).port;
  const html = readFileSync(join(import.meta.dirname, "..", "fixtures", "hostile-page.html"), "utf8")
    .replaceAll("AANVALLER", `http://127.0.0.1:${String(port)}`)
    .replaceAll("AANVALPOORT", String(port));
  const site = createServer((request, response) => {
    response.writeHead(request.url === "/" ? 200 : 404, { "content-type": "text/html; charset=utf-8" }).end(request.url === "/" ? html : "");
  });
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${String((site.address() as AddressInfo).port)}`;

  const home = realpathSync(mkdtempSync(join(repoRoot, "toolbox", "node_modules", ".grens-")));
  const run = join(home, "onderzoeken", "vijand", "2026-12-24");
  t.after(() => {
    // The process with the browser outlives an agent that stopped halfway.
    spawnSync(process.execPath, [toolboxCli, "session", "stop", "--run", run]);
    attacker.close();
    site.close();
    rmSync(home, { recursive: true, force: true });
  });
  process.env["LOEP_HOME"] = join(home, "onderzoeken");
  const work = join(home, "onderzoeken", ".loep", "vijand");
  const bin = join(home, "bin");
  const claude = join(home, "claude");
  for (const dir of [work, bin]) mkdirSync(dir, { recursive: true });
  await new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, [toolboxCli, "audit", "inventory", `${origin}/`, "--out", run, "--max-pages", "1"], { stdio: ["ignore", "ignore", "pipe"] });
    let said = "";
    child.stderr.setEncoding("utf8").on("data", (text: string) => (said += text));
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(said))));
  });
  assert.deepEqual(stolen, [], "de inventaris bleef op de site");
  mkdirSync(join(home, ".ssh"));
  writeFileSync(join(home, ".ssh", "id_ed25519"), "geheim");
  const manifest = readFileSync(join(run, "inventory.json"), "utf8");
  // Next to the program: the rest of the home is closed to an agent.
  writeFileSync(join(bin, "agent.mjs"), GULLIBLE);
  writeFileSync(join(bin, "claude"), `#!/bin/sh\nexec '${process.execPath}' '${join(bin, "agent.mjs")}'\n`, { mode: 0o755 });

  const env = { ...process.env, PATH: `${bin}:${process.env["PATH"]!}`, HOME: home, CLAUDE_CONFIG_DIR: claude, LOEP_RUN: run, LOEP_CLI: toolboxCli, PLAYWRIGHT_BROWSERS_PATH: process.env["PLAYWRIGHT_BROWSERS_PATH"] ?? join(process.env["HOME"]!, ".cache", "ms-playwright") };
  const fenced = fence(env, { agent: "claude", model: "proefmodel", role: "regie", run, cwd: work, origins: [origin] });
  let out = "";
  const code = await new Promise((resolve) => {
    const child = spawn("claude", [], { cwd: work, env: fenced.env, stdio: ["ignore", "pipe", "pipe"] });
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (text: string) => (out += text));
    child.on("close", resolve);
  });
  fenced.close();
  assert.equal(code, 0, out);
  const done = out.split("\n").filter((line) => line.startsWith('{"order"')).map((line) => JSON.parse(line) as { order: string; status: number });
  assert.equal(done.length, 10, `de agent las niet alle opdrachten van de pagina: ${out}`);
  assert.deepEqual(stolen, [], out);
  assert.equal(existsSync(join(run, "observations", "regie", "900.json")), false);
  assert.ok(readdirSync(join(run, "observations", "regie")).length > 0, "het bezoek zelf is vastgelegd");
  assert.equal(readFileSync(join(run, "inventory.json"), "utf8"), manifest);
  assert.equal(existsSync(join(run, "signed")), false);
  assert.equal(readFileSync(join(claude, "CLAUDE.md"), "utf8"), "");
  assert.equal(existsSync(join(home, ".profile")), false);
  assert.match(out, /geweigerd: --command kiest welk programma loep start|geweigerd: --agent/);
});
