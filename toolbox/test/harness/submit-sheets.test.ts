import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { metingCollection } from "../../src/harness/meting.ts";
import { submitSheets, submittedNl } from "../../src/harness/submit-sheets.ts";
import { recordRegieUse } from "../../src/lib/agent-usage.ts";
import { tempDir } from "../temp-dir.ts";

const git = (dir: string, ...args: string[]): string => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** A collection on a "server", a clone of it, and a folder with one finished run. */
function setup(check = "process.exit(0)"): { server: string; collection: string; run: string; submit: () => ReturnType<typeof submitSheets>; clone: (name: string) => string } {
  const dir = tempDir("submit-sheets-");
  const server = join(dir, "server.git");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", server]);
  const clone = (name: string): string => {
    const into = join(dir, name);
    execFileSync("git", ["clone", "-q", server, into], { stdio: "ignore" });
    for (const [key, value] of [["user.name", "Test"], ["user.email", "test@example.org"], ["commit.gpgsign", "false"]]) git(into, "config", key!, value!);
    return into;
  };
  const first = clone("eerste");
  git(first, "checkout", "-q", "-B", "main");
  mkdirSync(join(first, "meetbladen"));
  writeFileSync(join(first, "meetbladen", ".gitkeep"), "");
  writeFileSync(join(first, "check.mjs"), check);
  git(first, "add", ".");
  git(first, "commit", "-q", "-m", "begin");
  git(first, "push", "-q", "-u", "origin", "main");
  const run = join(dir, "runs", "voorbeeldstad");
  mkdirSync(run, { recursive: true });
  writeFileSync(join(run, "evaluation.json"), JSON.stringify({ site: { baseUrl: "https://www.voorbeeldstad.nl/" }, criteria: [{ id: "1.1.1", outcome: "passed" }] }));
  writeFileSync(join(run, "manifest.json"), JSON.stringify({ seed: "een" }));
  const collection = clone("kloon");
  return { server, collection, run, clone, submit: () => submitSheets({ collection, run, keyFile: join(dir, "sleutel") }) };
}

test("a sheet goes to the collection once, in a commit that names no site", () => {
  const { server, collection, run, submit } = setup();
  assert.deepEqual(submit(), { added: 1, changed: 0, unchanged: 0, pushed: true, warningsNl: [] });
  assert.equal(git(server, "log", "-1", "--format=%B", "main"), "meetbladen: 1 nieuw, 0 bijgewerkt");
  assert.equal(git(server, "ls-tree", "--name-only", "main", "meetbladen/").split("\n").length, 2);
  const again = submit();
  assert.deepEqual(again, { added: 0, changed: 0, unchanged: 1, pushed: false, warningsNl: [] });
  assert.match(submittedNl(again), /stond al in de verzameling/);
  assert.deepEqual(submitSheets({ collection, under: join(run, "..", ".."), keyFile: join(run, "..", "..", "sleutel") }), { added: 0, changed: 0, unchanged: 1, pushed: false, warningsNl: [] });
});

test("a push that fell behind comes along with the next one", () => {
  const { server, collection, submit } = setup();
  const url = git(collection, "remote", "get-url", "origin");
  git(collection, "remote", "set-url", "--push", "origin", `${url}-weg`);
  assert.throws(submit, /git push lukte niet/);
  git(collection, "remote", "set-url", "--push", "origin", url);
  assert.deepEqual(submit(), { added: 0, changed: 0, unchanged: 1, pushed: true, warningsNl: [] });
  assert.equal(git(server, "rev-parse", "main"), git(collection, "rev-parse", "HEAD"));
});

test("what the check refuses is not sent and leaves the clone as it was; changes of somebody else stop it first", () => {
  const { server, collection, submit } = setup('console.error("een veld dat er niet hoort"); process.exit(1)');
  const before = git(server, "rev-parse", "main");
  assert.throws(submit, /keurt het af: een veld dat er niet hoort/);
  assert.equal(git(collection, "status", "--porcelain"), "");
  assert.deepEqual(readdirSync(join(collection, "meetbladen")), [".gitkeep"]);
  writeFileSync(join(collection, "notitie.txt"), "van iemand");
  assert.throws(submit, /wijzigingen die niet zijn vastgelegd/);
  assert.deepEqual(readdirSync(collection).includes("notitie.txt"), true);
  assert.equal(git(server, "rev-parse", "main"), before);
});

test("a measurement that cost far more than the one before it is sent, and said", () => {
  const { run, submit } = setup();
  const measure = (day: string, input: number): void => {
    writeFileSync(join(run, "evaluation.json"), JSON.stringify({ site: { baseUrl: "http://127.0.0.1:4711/" }, criteria: [{ id: "1.1.1", outcome: "passed" }] }));
    writeFileSync(join(run, "manifest.json"), JSON.stringify({ seed: day, steps: [{ command: "inventory", at: `2027-01-${day}T10:00:00.000Z` }] }));
    writeFileSync(join(run, "regie-verbruik.jsonl"), "");
    recordRegieUse(run, { model: "vlam/vlam-code-vast", startedAt: `2027-01-${day}T10:00:00.000Z`, seconds: 1, stream: JSON.stringify({ type: "step_finish", part: { tokens: { input, output: 0 } } }) });
  };
  measure("01", 100_000_000);
  assert.deepEqual(submit().warningsNl, []);
  measure("02", 200_000_000);
  const sent = submit();
  assert.equal(sent.pushed, true);
  assert.match(submittedNl(sent), /1 nieuw, 0 bijgewerkt\nlet op, berkenveen kostte 200 miljoen tokens, tegen 100 miljoen/);
});

test("without a clone in the folder of the meting nothing is ever sent", () => {
  const home = tempDir("submit-home-");
  const kept = process.env["LOEP_HOME"];
  process.env["LOEP_HOME"] = home;
  try {
    assert.equal(metingCollection(), null);
    // A folder with that name is no clone.
    mkdirSync(join(home, "meting", "meetbladen"), { recursive: true });
    assert.equal(metingCollection(), null);
    mkdirSync(join(home, "meting", "meetbladen", ".git"));
    assert.equal(metingCollection(), join(home, "meting", "meetbladen"));
  } finally {
    if (kept === undefined) delete process.env["LOEP_HOME"];
    else process.env["LOEP_HOME"] = kept;
  }
});
