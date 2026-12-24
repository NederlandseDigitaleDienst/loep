import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { explore } from "../src/commands/explore.ts";
import { checkSeal, seal } from "../src/commands/verify.ts";
import { readTemplate } from "../src/lib/templates.ts";
import { draftOf, takeDraft, WORK_DIR } from "../src/lib/workdir.ts";
import { tempDir } from "./temp-dir.ts";

// Agents run side by side in one run. Two of them once wrote a helper script with the same name in
// a shared folder; one then measured under the other's session. Each session has a folder of its own.
const run = tempDir("loep-workdir-");
after(() => rmSync(run, { recursive: true, force: true }));
writeFileSync(join(run, "inventory.json"), JSON.stringify({ baseUrl: "https://voorbeeld.test/", origin: "https://voorbeeld.test", sitemapUrls: 0, notFoundProbe: "", pages: [], skipped: [], totals: {} }));

test("the task of the explorer names a work folder of its own session, and explore makes it", async () => {
  const first = readFileSync((await explore(run)).task, "utf8");
  const folder = join(run, WORK_DIR, "verken");
  assert.ok(first.includes(`werkmap: \`${folder}\``), "the task names the folder");
  assert.ok(existsSync(folder), "the folder is there before the agent starts");
  // A later round is another session, and so another folder.
  const second = readFileSync((await explore(run)).task, "utf8");
  assert.ok(second.includes(`werkmap: \`${join(run, WORK_DIR, "verken2")}\``) && existsSync(join(run, WORK_DIR, "verken2")));
});

// A worktree can keep an agent out of the run, so it writes to a scratchpad that all agents of the
// session share. Helpers there with a general name (`loep.sh`, `final.json`) were overwritten by
// another agent, who then measured in a session that was not his. Every task says where to go instead.
test("every task says: a folder named after the session when the work folder is out of reach, and never a general name in a shared folder", async () => {
  for (const name of ["verken", "rondgang", "beoordeel", "verifieer", "afmaak", "poort", "samenvoeg"]) {
    const template = readTemplate(name);
    assert.ok(!template.includes("{{workRules}}") && !template.includes("{{tools}}"), `${name}: the shared parts are inserted`);
    assert.ok(template.includes("`<scratchpad>/{{workName}}/`"), `${name}: names a folder of its own in the scratchpad`);
    assert.ok(template.includes("Zet nooit een bestand met een algemene naam"), `${name}: forbids a general name in a shared folder`);
    if (!["poort", "samenvoeg"].includes(name)) assert.ok(template.includes("Geef in elk commando je eigen sessienaam mee, `--session {{session}}`"), `${name}: every command gives its own session`);
  }
  const task = readFileSync((await explore(run)).task, "utf8");
  assert.ok(task.includes("`<scratchpad>/verken3/`"), "the explorer's folder in the scratchpad carries its session");
});

test("what an agent left in its work folder is sealed: a helper script shows how it called the toolbox", async () => {
  mkdirSync(join(run, WORK_DIR, "b-243"), { recursive: true });
  writeFileSync(join(run, WORK_DIR, "b-243", "loep.sh"), "loep() { node cli.ts session \"$@\" --run . --session b-243; }\n");
  await seal(run);
  assert.deepEqual((await checkSeal(run))!.problems, []);
  writeFileSync(join(run, WORK_DIR, "b-243", "loep.sh"), "loep() { node cli.ts session \"$@\" --run . --session b-245; }\n");
  assert.deepEqual((await checkSeal(run))!.problems, [`gewijzigd: ${WORK_DIR}/b-243/loep.sh`]);
});

/** An agent writes in its own folder, and loep takes over what is newest: the folder of the run holds what a session may open and send (#177). */
test("what an agent wrote in its folder comes in the run, a later correction by a person stays, and a link is refused", async () => {
  const run = tempDir("loep-draft-");
  const own = join(run, "site.json");
  const draft = draftOf(run, "site.json");
  await takeDraft(run, "site.json");
  mkdirSync(join(run, "werk"));
  writeFileSync(draft, "een");
  await takeDraft(run, "site.json");
  assert.equal(readFileSync(own, "utf8"), "een");

  writeFileSync(own, "van een persoon");
  utimesSync(draft, 1, 1);
  await takeDraft(run, "site.json");
  assert.equal(readFileSync(own, "utf8"), "van een persoon");

  writeFileSync(draft, "twee");
  utimesSync(own, 1, 1);
  await takeDraft(run, "site.json");
  assert.equal(readFileSync(own, "utf8"), "twee");

  const linked = tempDir("loep-draft-");
  mkdirSync(join(linked, "werk"));
  writeFileSync(join(linked, "geheim"), "geheim");
  symlinkSync(join(linked, "geheim"), draftOf(linked, "site.json"));
  await assert.rejects(takeDraft(linked, "site.json"), /geen gewoon bestand/);
});
