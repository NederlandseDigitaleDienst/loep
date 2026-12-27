import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { repositoryCheck } from "../../src/harness/doctor.ts";
import { fence } from "../../src/harness/fence/fence.ts";
import { ownProject } from "../../src/harness/own-project.ts";
import { tempDir } from "../temp-dir.ts";

/** A home folder that is an empty repository, with the home of loep in it and a work folder of a site. */
function homeInGit(t: TestContext): { home: string; loep: string; work: string } {
  const home = realpathSync(tempDir("eigen-project-"));
  const loep = join(home, "onderzoeken");
  const work = join(loep, ".loep", "voorbeeld");
  mkdirSync(work, { recursive: true });
  execFileSync("git", ["init", "-q", home]);
  const before = { ...process.env };
  process.env["LOEP_HOME"] = loep;
  t.after(() => {
    for (const name of ["LOEP_HOME", "LOEP_AGENT_FENCE"]) {
      if (before[name] === undefined) delete process.env[name];
      else process.env[name] = before[name];
    }
  });
  return { home, loep, work };
}

const topOf = (dir: string): string => execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: dir, encoding: "utf8" }).trim();

test("een agent krijgt zijn werkmap als project, ook in een thuismap die zelf een git-repository is en zonder grens", (t) => {
  const { home, work } = homeInGit(t);
  assert.equal(topOf(work), home, "zo koos git het voor de start");
  process.env["LOEP_AGENT_FENCE"] = "off";
  fence({ PATH: process.env["PATH"] }, { agent: "opencode", model: "nep/m", role: "agent", run: null, cwd: work }).close();
  assert.equal(topOf(work), work);
  assert.equal(execFileSync("git", ["status", "--short"], { cwd: work, encoding: "utf8" }), "");
});

test("een .git in de werkmap die ergens anders heen wijst, wordt weer een eigen project", (t) => {
  const { home, work } = homeInGit(t);
  symlinkSync(join(home, ".git"), join(work, ".git"));
  ownProject(work);
  assert.equal(topOf(work), work);
  assert.ok(existsSync(join(home, ".git", "HEAD")), "de repository zelf blijft staan");
  writeFileSync(join(work, ".git", "config"), `[core]\n\tworktree = ${home}\n`);
  ownProject(work);
  assert.equal(topOf(work), work);
});

test("een repository buiten de werkmappen van loep blijft zoals hij is", (t) => {
  const { home } = homeInGit(t);
  const config = join(home, ".git", "config");
  writeFileSync(config, "[core]\n\tbare = false\n");
  ownProject(home);
  assert.equal(readFileSync(config, "utf8"), "[core]\n\tbare = false\n");
});

test("loep doctor meldt een repository boven de map van loep, en niet een van die map zelf", (t) => {
  const { home, loep } = homeInGit(t);
  const [check] = repositoryCheck();
  assert.equal(check?.labelNl, "git");
  assert.ok(check?.detailNl.includes(`valt onder de git-repository ${home}.`));
  execFileSync("git", ["init", "-q", loep]);
  assert.deepEqual(repositoryCheck(), []);
});
