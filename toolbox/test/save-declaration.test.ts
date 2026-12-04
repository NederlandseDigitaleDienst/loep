import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { notHashed } from "../src/lib/seal.ts";
import { declareForRun, DECLARATION_FILE, decideWrites, extendDeclaration, forgetDeclaration, grantOriginsOf, raiseWrites, recordWrites, writesAllowedNl, writesForRun, type WritePermission } from "../src/lib/writes.ts";
import type { Terminal } from "../src/lib/recorded.ts";

// An inventory on a declared test environment fails (an expired session, a missing API host, a bug):
// the retry in the same directory should not make the person type every origin again.
const SITE = "https://app.test.example.nl";
const API = "https://api.test.example.nl";
const DECLARER = "Eerste Persoon, productowner";
const OPTIONS = { target: `${SITE}/`, site: [SITE], mailbox: false };

const dirs: string[] = [];
after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function runDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "loep-declaration-"));
  dirs.push(dir);
  return dir;
}

const flags = (origins: string[], declaredBy = DECLARER, maxWrites?: string): WritePermission => decideWrites(`${SITE}/`, { testEnvironment: origins, declaredBy, ...(maxWrites ? { maxWrites } : {}) })!;
const declare = (dir: string, permission: WritePermission, terminal: Terminal, options = OPTIONS) => declareForRun(dir, permission, options, terminal);

/** A person at a terminal who types back what is asked, and keeps what was shown. */
function person(...typed: string[]) {
  const shown: string[] = [];
  return { shown, terminal: { interactive: true, ask: async (question: string) => (shown.push(question), typed.shift() ?? "") } };
}

/** No person: anything asked fails, as from an agent without a terminal. */
const nobody: Terminal = { interactive: false, ask: async (): Promise<string> => assert.fail("nothing may be asked") };

/** What `inventory` does once it succeeded. */
async function inventorySucceeded(dir: string, permission: WritePermission): Promise<void> {
  await recordWrites(dir, permission);
  forgetDeclaration(dir);
}

test("the declaration is saved as soon as the person confirms, readable for its owner only and outside the seal", async () => {
  const dir = runDir();
  const { shown, terminal } = person(SITE, API);
  const { permission } = await declare(dir, flags([SITE, API]), terminal);
  assert.equal(shown.length, 2);
  const path = join(dir, DECLARATION_FILE);
  assert.ok(existsSync(path), "saved before inventory starts");
  assert.equal(statSync(path).mode & 0o777, 0o600);
  const saved = JSON.parse(readFileSync(path, "utf8")) as { runDir: string; permission: WritePermission };
  assert.deepEqual(saved.permission, permission);
  assert.equal(saved.permission.recordedVia, "terminal");
  assert.doesNotMatch(saved.runDir, /\//, "the directory is kept as a hash, not as a path");
  assert.equal(existsSync(join(dir, "manifest.json")), false, "the manifest gets the permission only after inventory");
  assert.equal(notHashed(DECLARATION_FILE), true);
});

test("a retry in the same directory reuses the declaration without asking, also for fewer origins", async () => {
  const dir = runDir();
  const first = await declare(dir, flags([SITE, API]), person(SITE, API).terminal);
  const again = await declare(dir, flags([SITE, API]), nobody);
  assert.deepEqual(again.permission, first.permission, "reuse is the same as a fresh declaration");
  assert.equal(again.notesNl.length, 1);
  assert.match(again.notesNl[0]!, new RegExp(`^verklaring hergebruikt: ${SITE} en ${API}, verklaard door Eerste Persoon \\(productowner\\) op \\d`));
  const fewer = await declare(dir, flags([API]), nobody);
  assert.deepEqual(grantOriginsOf(fewer.permission), [API]);
  assert.equal(fewer.permission.declaredAt, first.permission.declaredAt);
});

test("a retry with fewer origins or a lower budget narrows what the next retry may reuse", async () => {
  const dir = runDir();
  await declare(dir, flags([SITE, API]), person(SITE, API).terminal);
  await declare(dir, flags([API]), nobody);
  const saved = (): WritePermission => (JSON.parse(readFileSync(join(dir, DECLARATION_FILE), "utf8")) as { permission: WritePermission }).permission;
  assert.deepEqual(grantOriginsOf(saved()), [API], "the saved declaration is what this attempt asked");
  await assert.rejects(declare(dir, flags([SITE, API]), nobody), /interactieve terminal/, "the origin left out is asked again");
  await declare(dir, flags([API], DECLARER, "3"), nobody);
  assert.equal(saved().maxWrites, 3);
  await assert.rejects(declare(dir, flags([API]), nobody), /interactieve terminal/, "back to the default budget of 5 is higher than 3");
});

test("a retry with a new origin and a lower budget saves the budget the person was shown", async () => {
  const dir = runDir();
  await declare(dir, flags([SITE]), person(SITE).terminal);
  const asked = person(API);
  await declare(dir, flags([SITE, API], DECLARER, "3"), asked.terminal);
  assert.match(asked.shown[0]!, /ten hoogste 3 verzendingen/);
  const saved = (JSON.parse(readFileSync(join(dir, DECLARATION_FILE), "utf8")) as { permission: WritePermission }).permission;
  assert.equal(saved.maxWrites, 3);
  assert.deepEqual(grantOriginsOf(saved), [SITE, API]);
});

test("another start address of inventory asks again", async () => {
  const dir = runDir();
  await declare(dir, flags([SITE]), person(SITE).terminal);
  await assert.rejects(declare(dir, flags([SITE]), nobody, { ...OPTIONS, target: `${SITE}/andere-start` }), /interactieve terminal/);
  const { notesNl } = await declare(dir, flags([SITE]), person(SITE).terminal, { ...OPTIONS, target: `${SITE}/andere-start` });
  assert.match(notesNl[0]!, /ander startadres/);
});

test("a new origin asks only for that one, and becomes part of the declaration with both moments", async () => {
  const dir = runDir();
  const first = await declare(dir, flags([SITE]), person(SITE).terminal);
  const asked = person(API);
  const { permission } = await declare(dir, flags([SITE, API]), asked.terminal, OPTIONS);
  assert.equal(asked.shown.length, 1, "only the new origin is asked");
  assert.match(asked.shown[0]!, /Eerder verklaard door: Eerste Persoon \(productowner\)/);
  assert.match(asked.shown[0]!, new RegExp(`Origin: ${API}`));
  assert.doesNotMatch(asked.shown[0]!, new RegExp(`Origin: ${SITE}`));
  assert.match(asked.shown[0]!, /Aanroepen die alleen lezen \(Connect\) gaan ook naar/, "the same lines as writes --add-origin");
  assert.deepEqual(grantOriginsOf(permission), [SITE, API]);
  assert.equal(permission.extended, undefined, "no extension: the dossier and the tasks see a fresh declaration");
  assert.equal(permission.declaredAt, first.permission.declaredAt, "the first confirmation keeps its moment");
  assert.ok(Date.parse(permission.confirmedAgainAt!) >= Date.parse(permission.declaredAt), "the later confirmation is named next to it");
  assert.deepEqual(permission, { ...flags([SITE, API]), declaredAt: first.permission.declaredAt, recordedVia: "terminal", confirmedAgainAt: permission.confirmedAgainAt });
  assert.match(writesAllowedNl(permission), /bevestigd in een terminal op .*, aangevuld en opnieuw bevestigd op /);
  // The saved declaration grew: the next retry asks nothing.
  const third = await declare(dir, flags([SITE, API]), nobody);
  assert.deepEqual(third.permission, permission);
});

test("a new origin that is the site itself, next to a declaration for a window only, is warned about", async () => {
  const dir = runDir();
  const chat = "https://chat.example.nl";
  await declare(dir, flags([chat]), person(chat).terminal);
  const asked = person(SITE);
  await declare(dir, flags([chat, SITE]), asked.terminal, OPTIONS);
  assert.match(asked.shown[0]!, new RegExp(`LET OP: ${SITE} is de site zelf`));
});

test("another declarer, a higher budget, or a mailbox asks again", async () => {
  const dir = runDir();
  await declare(dir, flags([SITE]), person(SITE).terminal);
  await assert.rejects(declare(dir, flags([SITE], "Tweede Persoon, productowner"), nobody), /interactieve terminal/);
  await assert.rejects(declare(dir, flags([SITE], DECLARER, "9"), nobody), /interactieve terminal/);
  await assert.rejects(declare(dir, flags([SITE]), nobody, { ...OPTIONS, mailbox: true }), /interactieve terminal/);
  const lower = await declare(dir, flags([SITE], DECLARER, "3"), nobody);
  assert.equal(lower.permission.maxWrites, 3);
  const other = person(SITE);
  const { notesNl } = await declare(dir, flags([SITE], "Tweede Persoon, testcoordinator"), other.terminal);
  assert.equal(other.shown.length, 1);
  assert.match(notesNl[0]!, /iemand anders/);
});

test("a budget that may grow with the site model asks again after a fixed one, and a fixed one above its number does too (#899)", async () => {
  const fixed = runDir();
  await declare(fixed, flags([SITE], DECLARER, "8"), person(SITE).terminal);
  // 5 that grows to 20 is less than 8 on a small site, but more on a large one.
  await assert.rejects(declare(fixed, flags([SITE]), nobody), /interactieve terminal/);
  const asked = person(SITE);
  const { notesNl } = await declare(fixed, flags([SITE]), asked.terminal);
  assert.equal(asked.shown.length, 1);
  assert.match(notesNl[0]!, /hoger dan in de bewaarde verklaring \(8\)/);
  const growing = runDir();
  await declare(growing, flags([SITE]), person(SITE).terminal);
  // A fixed 9 is more than a confirmed 5 on a site with few forms, though below the ceiling of 20.
  const again = person(SITE);
  const raised = await declare(growing, flags([SITE], DECLARER, "9"), again.terminal);
  assert.equal(again.shown.length, 1);
  assert.match(raised.notesNl[0]!, /hoger dan in de bewaarde verklaring \(5, of 2 per formulier .* tot ten hoogste 20\)/);
  // What was saved now is the fixed 9: a lower fixed budget needs nobody.
  assert.equal((await declare(growing, flags([SITE], DECLARER, "7"), nobody)).permission.maxWrites, 7);
});

test("after a successful inventory, or one without a declaration, nothing is reused", async () => {
  const dir = runDir();
  const { permission } = await declare(dir, flags([SITE]), person(SITE).terminal);
  await inventorySucceeded(dir, permission);
  assert.equal(existsSync(join(dir, DECLARATION_FILE)), false);
  await assert.rejects(declare(dir, flags([SITE]), nobody), /interactieve terminal/);
  // A declaration taken away by an inventory without one does not come back either.
  const revoked = runDir();
  await declare(revoked, flags([SITE]), person(SITE).terminal);
  forgetDeclaration(revoked);
  await recordWrites(revoked, null);
  await assert.rejects(declare(revoked, flags([SITE]), nobody), /interactieve terminal/);
});

test("a raise in a conversation and an added origin are never saved: the next inventory with that budget asks again", async () => {
  const dir = runDir();
  const { permission } = await declare(dir, flags([SITE]), person(SITE).terminal);
  await inventorySucceeded(dir, permission);
  await raiseWrites(dir, "20", { recordedVia: "gesprek", confirmation: "ja", summary: "Het budget gaat naar 20." }, nobody);
  // A file left from an attempt, to show that the extension never writes it.
  await declare(dir, flags([SITE]), person(SITE).terminal);
  const file = readFileSync(join(dir, DECLARATION_FILE), "utf8");
  await extendDeclaration(dir, [API], "Tweede Persoon, testcoordinator", person(API).terminal);
  assert.equal(readFileSync(join(dir, DECLARATION_FILE), "utf8"), file, "writes --add-origin never writes the saved declaration");
  forgetDeclaration(dir);
  const manifest = readFileSync(join(dir, "manifest.json"), "utf8");
  await assert.rejects(declare(dir, flags([SITE, API], DECLARER, "20"), nobody), /interactieve terminal/);
  assert.equal(readFileSync(join(dir, "manifest.json"), "utf8"), manifest, "the raise and the extension stay in the manifest");
  assert.equal(writesForRun(dir)!.raised!.length, 1);
  assert.equal(writesForRun(dir)!.extended!.length, 1);
});

test("a declaration is never reused in another run directory", async () => {
  const dir = runDir();
  await declare(dir, flags([SITE]), person(SITE).terminal);
  const other = runDir();
  copyFileSync(join(dir, DECLARATION_FILE), join(other, DECLARATION_FILE));
  await assert.rejects(declare(other, flags([SITE]), nobody), /interactieve terminal/);
  const { shown, terminal } = person(SITE);
  const { notesNl } = await declare(other, flags([SITE]), terminal);
  assert.equal(shown.length, 1);
  assert.match(notesNl[0]!, /andere map/);
  // Confirmed here, so from now on it is this directory's own.
  await declare(other, flags([SITE]), nobody);
});

test("a malformed saved declaration is refused with the reason, and a person confirms again", async () => {
  const dir = runDir();
  await declare(dir, flags([SITE]), person(SITE).terminal);
  const path = join(dir, DECLARATION_FILE);
  const saved = JSON.parse(readFileSync(path, "utf8")) as { runDir: string; permission: WritePermission };
  const broken: Array<[string, unknown]> = [
    ["geen geldige JSON", "{"],
    ["niet in een terminal bevestigd", { ...saved, permission: { ...saved.permission, recordedVia: "gesprek" } }],
    ["niet in een terminal bevestigd", { ...saved, permission: { ...saved.permission, recordedVia: undefined } }],
    ["naam of functie ontbreekt", { ...saved, permission: { ...saved.permission, declaredBy: { name: "Eerste Persoon", role: "" } } }],
    ["geen origin", { ...saved, permission: { ...saved.permission, origin: "https://app.test.example.nl/pad" } }],
    ["geen origin", { ...saved, permission: { ...saved.permission, alsoOrigins: "https://api.test.example.nl" } }],
    ["lokaal adres", { ...saved, permission: { ...saved.permission, origin: "http://localhost:3000" } }],
    ["geen verklaring", { ...saved, permission: { ...saved.permission, declaredBy: null } }],
    ["geen toestemming", { runDir: saved.runDir }],
    ["geen toestemming", { runDir: saved.runDir, permission: [] }],
    ["uitbreiding of een verhoging", { ...saved, permission: { ...saved.permission, extended: [null] } }],
    ["uitbreiding of een verhoging", { ...saved, permission: { ...saved.permission, raised: [] } }],
    ["geen lijst", { ...saved, permission: { ...saved.permission, alsoGrants: 5 } }],
    ["geen lijst", { ...saved, permission: { ...saved.permission, alsoGrants: [null] } }],
    ["geen geheel getal", { ...saved, permission: { ...saved.permission, maxWrites: "20" } }],
  ];
  for (const [reason, content] of broken) {
    writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content));
    await assert.rejects(declare(dir, flags([SITE]), nobody), /interactieve terminal/, reason);
    const { notesNl } = await declare(dir, flags([SITE]), person(SITE).terminal);
    assert.match(notesNl[0]!, new RegExp(`wordt niet gebruikt: .*${reason}`), reason);
  }
});

test("inventory reuses the saved declaration without a terminal, asks for a new origin, and forgets it without a declaration", async () => {
  const dir = runDir();
  const cli = (...args: string[]): Promise<{ stdout: string; stderr: string; code: number }> =>
    promisify(execFile)(process.execPath, [fileURLToPath(new URL("../src/cli.ts", import.meta.url)), ...args]).then((output) => ({ ...output, code: 0 }), (error: { stdout: string; stderr: string; code: number }) => error);
  // A bad --vendor-tags stops inventory right after the declaration, before a browser starts.
  const args = ["inventory", `${SITE}/`, "--out", dir, "--test-environment", SITE, "--declared-by", DECLARER, "--vendor-tags", "GEEN"];
  const unsaved = await cli(...args);
  assert.match(unsaved.stderr, /interactieve terminal/);
  await declare(dir, flags([SITE]), person(SITE).terminal);
  const saved = await cli(...args);
  assert.match(saved.stdout, new RegExp(`verklaring hergebruikt: ${SITE}, verklaard door Eerste Persoon \\(productowner\\)`));
  assert.match(saved.stderr, /--vendor-tags/);
  assert.doesNotMatch(saved.stderr, /interactieve terminal/);
  assert.match(readFileSync(join(dir, ".gitignore"), "utf8"), new RegExp(`^${DECLARATION_FILE}$`, "m"));
  const added = await cli("inventory", `${SITE}/`, "--out", dir, "--test-environment", SITE, "--test-environment", API, "--declared-by", DECLARER, "--vendor-tags", "GEEN");
  assert.match(added.stderr, /interactieve terminal/, "a new origin still needs a person");
  const mailbox = await cli(...args, "--mailbox", "imap://mail.example.nl:993");
  assert.match(mailbox.stderr, /interactieve terminal/, "with a mailbox flag the person confirms again");
  await cli("inventory", `${SITE}/`, "--out", dir, "--vendor-tags", "GEEN");
  assert.equal(existsSync(join(dir, DECLARATION_FILE)), false, "an inventory without a declaration forgets the saved one");
});

test("a successful inventory through the command line reuses the saved declaration and then forgets it", async (context) => {
  const server = createServer((_request, response) => void response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end('<!doctype html><html lang="nl"><head><title>Start</title></head><body><main><h1>Start</h1></main></body></html>'));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const own = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const chat = "https://chat.example.nl";
  try {
    const dir = runDir();
    // A site on this machine with a chat elsewhere: the chat has a declaration, and the site needs no network.
    const permission = decideWrites(`${own}/`, { allowWrites: true, testEnvironment: chat, declaredBy: DECLARER })!;
    await declareForRun(dir, permission, { target: `${own}/`, site: [own], mailbox: false }, person(chat).terminal);
    assert.ok(existsSync(join(dir, DECLARATION_FILE)));
    const output = await promisify(execFile)(process.execPath, [fileURLToPath(new URL("../src/cli.ts", import.meta.url)), "inventory", `${own}/`, "--out", dir, "--allow-writes", "--test-environment", chat, "--declared-by", DECLARER, "--max-pages", "2"]).then(
      (result) => ({ ...result, code: 0 }),
      (error: { stdout: string; stderr: string; code: number }) => error,
    );
    if (/Executable doesn't exist|browserType.launch/.test(output.stderr)) return context.skip("no browser available");
    assert.equal(output.code, 0, output.stderr);
    assert.match(output.stdout, new RegExp(`verklaring hergebruikt: ${chat}`));
    assert.equal(existsSync(join(dir, DECLARATION_FILE)), false, "gone once the manifest has the permission");
    assert.deepEqual(writesForRun(dir)!.alsoGrants![0]!.declaredBy, { name: "Eerste Persoon", role: "productowner" });
  } finally {
    server.close();
  }
});
