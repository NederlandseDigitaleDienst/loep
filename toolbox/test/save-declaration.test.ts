import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { declareForRun, DECLARATION_FILE, decideWrites, extendDeclaration, grantOriginsOf, recordWrites, writesAllowedNl, type WritePermission } from "../src/lib/writes.ts";

// An inventory on a declared test environment fails (an expired session, a missing API host, a bug):
// the next inventory in the same directory should not make the person type every origin again.
const SITE = "https://app.test.example.nl";
const API = "https://api.test.example.nl";
const DECLARER = "Eerste Persoon, productowner";

const dirs: string[] = [];
after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function runDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "loep-declaration-"));
  dirs.push(dir);
  return dir;
}

const flags = (origins: string[], declaredBy = DECLARER, maxWrites?: string): WritePermission =>
  decideWrites(`${SITE}/`, { testEnvironment: origins, declaredBy, ...(maxWrites ? { maxWrites } : {}) })!;

/** A person at a terminal who types back what is asked, and keeps what was shown. */
function person(...typed: string[]) {
  const shown: string[] = [];
  return { shown, terminal: { interactive: true, ask: async (question: string) => (shown.push(question), typed.shift() ?? "") } };
}

/** No person: anything asked fails, as from an agent without a terminal. */
const nobody = { interactive: false, ask: async (): Promise<string> => assert.fail("nothing may be asked") };

test("the declaration is saved as soon as the person confirms, readable for its owner only", async () => {
  const dir = runDir();
  const { shown, terminal } = person(SITE, API);
  const { permission } = await declareForRun(dir, flags([SITE, API]), terminal);
  assert.equal(shown.length, 2);
  const path = join(dir, DECLARATION_FILE);
  assert.ok(existsSync(path), "saved before inventory starts");
  assert.equal(statSync(path).mode & 0o777, 0o600);
  const saved = JSON.parse(readFileSync(path, "utf8")) as { runDir: string; permission: WritePermission };
  assert.deepEqual(saved.permission, permission);
  assert.equal(saved.permission.recordedVia, "terminal");
  assert.doesNotMatch(saved.runDir, /\//, "the directory is kept as a hash, not as a path");
  assert.equal(existsSync(join(dir, "manifest.json")), false, "the manifest gets the permission only after inventory");
});

test("a second inventory in the same directory reuses the declaration without asking, also for fewer origins", async () => {
  const dir = runDir();
  const first = await declareForRun(dir, flags([SITE, API]), person(SITE, API).terminal);
  const before = readFileSync(join(dir, DECLARATION_FILE), "utf8");
  const again = await declareForRun(dir, flags([SITE, API]), nobody);
  assert.deepEqual(again.permission, first.permission);
  assert.equal(again.notesNl.length, 1);
  assert.match(again.notesNl[0]!, new RegExp(`^verklaring hergebruikt: ${SITE} en ${API}, verklaard door Eerste Persoon \\(productowner\\) op \\d`));
  const fewer = await declareForRun(dir, flags([API]), nobody);
  assert.deepEqual(grantOriginsOf(fewer.permission), [API]);
  assert.equal(fewer.permission.declaredAt, first.permission.declaredAt);
  assert.equal(readFileSync(join(dir, DECLARATION_FILE), "utf8"), before, "reuse leaves the saved declaration as it was");
});

test("a new origin asks only for that one, and is kept as an extension", async () => {
  const dir = runDir();
  await declareForRun(dir, flags([SITE]), person(SITE).terminal);
  const { shown, terminal } = person(API, SITE);
  const { permission, notesNl } = await declareForRun(dir, flags([API, SITE], "Tweede Persoon, testcoordinator"), terminal);
  // Another declarer confirms everything again.
  assert.equal(shown.length, 2, "another declarer confirms every origin");
  assert.match(notesNl[0]!, /iemand anders/);
  assert.deepEqual(grantOriginsOf(permission), [API, SITE]);

  const same = runDir();
  await declareForRun(same, flags([SITE]), person(SITE).terminal);
  const asked = person(API);
  const extended = await declareForRun(same, flags([API, SITE]), asked.terminal);
  assert.equal(asked.shown.length, 1, "only the new origin is asked");
  assert.match(asked.shown[0]!, /Eerder verklaard door: Eerste Persoon \(productowner\)/);
  assert.match(asked.shown[0]!, new RegExp(`Origin: ${API}`));
  assert.doesNotMatch(asked.shown[0]!, new RegExp(`Origin: ${SITE}`));
  assert.deepEqual(grantOriginsOf(extended.permission), [SITE, API], "the grant is named after the origin that was declared first");
  assert.deepEqual(extended.permission.extended!.map((extension) => ({ grant: extension.grant, origins: extension.origins, recordedVia: extension.recordedVia })), [{ grant: SITE, origins: [API], recordedVia: "terminal" }]);
  assert.match(writesAllowedNl(extended.permission), new RegExp(`later uitgebreid met ${API}, verklaard door iemand met de functie productowner`));
  // The saved declaration grew: the third inventory asks nothing.
  const third = await declareForRun(same, flags([SITE, API]), nobody);
  assert.deepEqual(third.permission.extended, extended.permission.extended);
});

test("another declarer, or a higher budget, asks again", async () => {
  const dir = runDir();
  await declareForRun(dir, flags([SITE]), person(SITE).terminal);
  await assert.rejects(declareForRun(dir, flags([SITE], "Tweede Persoon, productowner"), nobody), /interactieve terminal/);
  await assert.rejects(declareForRun(dir, flags([SITE], DECLARER, "9"), nobody), /interactieve terminal/);
  const lower = await declareForRun(dir, flags([SITE], DECLARER, "3"), nobody);
  assert.equal(lower.permission.maxWrites, 3);
});

test("a declaration is never reused in another run directory", async () => {
  const dir = runDir();
  await declareForRun(dir, flags([SITE]), person(SITE).terminal);
  const other = runDir();
  copyFileSync(join(dir, DECLARATION_FILE), join(other, DECLARATION_FILE));
  await assert.rejects(declareForRun(other, flags([SITE]), nobody), /interactieve terminal/);
  const { shown, terminal } = person(SITE);
  const { notesNl } = await declareForRun(other, flags([SITE]), terminal);
  assert.equal(shown.length, 1);
  assert.match(notesNl[0]!, /andere map/);
  // Confirmed here, so from now on it is this directory's own.
  await declareForRun(other, flags([SITE]), nobody);
});

test("a malformed saved declaration is refused, and a person confirms again", async () => {
  const dir = runDir();
  await declareForRun(dir, flags([SITE]), person(SITE).terminal);
  const path = join(dir, DECLARATION_FILE);
  const saved = JSON.parse(readFileSync(path, "utf8")) as { runDir: string; permission: WritePermission };
  const broken: Array<[string, unknown]> = [
    ["geen geldige JSON", "{"],
    ["niet in een terminal bevestigd", { ...saved, permission: { ...saved.permission, recordedVia: "gesprek" } }],
    ["niet in een terminal bevestigd", { ...saved, permission: { ...saved.permission, recordedVia: undefined } }],
    ["naam of functie ontbreekt", { ...saved, permission: { ...saved.permission, declaredBy: { name: "Eerste Persoon", role: "" } } }],
    ["geen origin", { ...saved, permission: { ...saved.permission, origin: "https://app.test.example.nl/pad" } }],
    ["lokaal adres", { ...saved, permission: { ...saved.permission, origin: "http://localhost:3000" } }],
    ["geen verklaring", { ...saved, permission: { ...saved.permission, declaredBy: null } }],
    ["geen toestemming", { runDir: saved.runDir }],
  ];
  for (const [reason, content] of broken) {
    writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content));
    await assert.rejects(declareForRun(dir, flags([SITE]), nobody), /interactieve terminal/, reason);
    const { notesNl } = await declareForRun(dir, flags([SITE]), person(SITE).terminal);
    assert.match(notesNl[0]!, new RegExp(`wordt niet gebruikt: .*${reason}`), reason);
  }
});

test("an origin added with writes --add-origin is reused by a later inventory", async () => {
  const dir = runDir();
  const { permission } = await declareForRun(dir, flags([SITE]), person(SITE).terminal);
  await recordWrites(dir, permission);
  await extendDeclaration(dir, [API], "Tweede Persoon, testcoordinator", person(API).terminal);
  const again = await declareForRun(dir, flags([SITE, API]), nobody);
  assert.deepEqual(grantOriginsOf(again.permission), [SITE, API]);
  assert.equal(again.permission.extended![0]!.declaredBy.role, "testcoordinator", "the origin keeps who declared it");
});

test("inventory reuses the saved declaration without a terminal, and asks nothing", async () => {
  const dir = runDir();
  const cli = (...args: string[]): Promise<{ stdout: string; stderr: string; code: number }> =>
    promisify(execFile)(process.execPath, [fileURLToPath(new URL("../src/cli.ts", import.meta.url)), ...args]).then((output) => ({ ...output, code: 0 }), (error: { stdout: string; stderr: string; code: number }) => error);
  // A bad --vendor-tags stops inventory right after the declaration, before a browser starts.
  const args = ["inventory", `${SITE}/`, "--out", dir, "--test-environment", SITE, "--declared-by", DECLARER, "--vendor-tags", "GEEN"];
  const unsaved = await cli(...args);
  assert.match(unsaved.stderr, /interactieve terminal/);
  await declareForRun(dir, flags([SITE]), person(SITE).terminal);
  const saved = await cli(...args);
  assert.match(saved.stdout, new RegExp(`verklaring hergebruikt: ${SITE}, verklaard door Eerste Persoon \\(productowner\\)`));
  assert.match(saved.stderr, /--vendor-tags/);
  assert.doesNotMatch(saved.stderr, /interactieve terminal/);
  const added = await cli("inventory", `${SITE}/`, "--out", dir, "--test-environment", SITE, "--test-environment", API, "--declared-by", DECLARER, "--vendor-tags", "GEEN");
  assert.match(added.stderr, /interactieve terminal/, "a new origin still needs a person");
});
