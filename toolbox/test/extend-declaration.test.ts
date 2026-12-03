import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { decideWrites, extendDeclaration, grantsOf, isWriteOrigin, recordWrites, writeAccess, writeOriginForAddress, writeOriginsOf, writesAllowedNl, writesForRun, type WritePermission } from "../src/lib/writes.ts";

// Exploration finds that the app on a declared test environment also sends to an API host of its own:
// a person adds that origin to the declaration of the run, instead of starting a new inventory.
const SITE = "https://app.test.example.nl";
const API = "https://api.test.example.nl";

const dirs: string[] = [];
after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

async function runWith(permission: WritePermission | null): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "loep-extend-"));
  dirs.push(dir);
  await recordWrites(dir, permission);
  return dir;
}

const declared = (): WritePermission => decideWrites(`${SITE}/`, { testEnvironment: SITE, declaredBy: "Eerste Persoon, productowner" })!;

/** A person at a terminal who types back what is asked, and keeps what was shown. */
function person(...typed: string[]) {
  const shown: string[] = [];
  return { shown, terminal: { interactive: true, ask: async (question: string) => (shown.push(question), typed.shift() ?? "") } };
}

test("an added origin is recorded with a declaration of its own, next to the one from inventory", async () => {
  const dir = await runWith(declared());
  const { shown, terminal } = person(API);
  const extended = await extendDeclaration(dir, [`${API}/v1/`], "Tweede Persoon, testcoordinator", terminal);
  assert.match(shown[0]!, /Eerder verklaard door: Eerste Persoon \(productowner\)/);
  assert.match(shown[0]!, new RegExp(`Origin: ${API}`));
  assert.match(shown[0]!, /Functie: testcoordinator/);
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as { writes: WritePermission };
  assert.deepEqual(manifest.writes, extended);
  assert.deepEqual(manifest.writes.declaredBy, { name: "Eerste Persoon", role: "productowner" }, "the declaration of inventory stays as it was");
  assert.equal(manifest.writes.extended!.length, 1);
  const extension = manifest.writes.extended![0]!;
  assert.deepEqual({ grant: extension.grant, origins: extension.origins, declaredBy: extension.declaredBy, recordedVia: extension.recordedVia }, { grant: SITE, origins: [API], declaredBy: { name: "Tweede Persoon", role: "testcoordinator" }, recordedVia: "terminal" });
  assert.ok(!Number.isNaN(Date.parse(extension.declaredAt)));
  // The report names the function of each declarer, never a name.
  const note = writesAllowedNl(extended);
  assert.match(note, /verklaard door iemand met de functie productowner/);
  assert.match(note, new RegExp(`later uitgebreid met ${API}, verklaard door iemand met de functie testcoordinator, bevestigd in een terminal`));
  assert.doesNotMatch(note, /Eerste Persoon|Tweede Persoon/);
  assert.equal(grantsOf(extended).length, 1, "the added origin shares the budget of the grant");
  assert.equal("extended" in grantsOf(extended)[0]!, false);
});

test("after the extension every later command and session may send to the added origin", async () => {
  const dir = await runWith(declared());
  await extendDeclaration(dir, [API], "Eerste Persoon, productowner", person(API).terminal);
  const permission = writesForRun(dir)!;
  assert.deepEqual(writeOriginsOf(permission), [SITE, API]);
  const access = writeAccess(dir, permission, "test");
  assert.deepEqual(access.origins, [SITE, API]);
  assert.equal(isWriteOrigin(access, `${API}/v1/orders`), true);
  assert.equal(writeOriginForAddress(permission, "api.test.example.nl/v1/orders"), API);
  const claim = access.claim("POST", `${API}/v1/orders`);
  assert.equal(claim.ok && claim.entry.origin, API);
});

test("a second extension keeps the first, and names whoever extended before", async () => {
  const dir = await runWith(declared());
  await extendDeclaration(dir, [API], "Tweede Persoon, testcoordinator", person(API).terminal);
  const { shown, terminal } = person("https://chat.test.example.nl");
  const twice = await extendDeclaration(dir, ["https://chat.test.example.nl"], "Derde Persoon, tester", terminal);
  assert.match(shown[0]!, /Eerder uitgebreid met https:\/\/api\.test\.example\.nl door: Tweede Persoon \(testcoordinator\)/);
  assert.deepEqual(twice.extended!.map((extension) => extension.declaredBy.role), ["testcoordinator", "tester"]);
  assert.deepEqual(writeOriginsOf(twice), [SITE, API, "https://chat.test.example.nl"]);
});

test("without an interactive terminal nothing is added", async () => {
  const dir = await runWith(declared());
  const before = readFileSync(join(dir, "manifest.json"), "utf8");
  await assert.rejects(extendDeclaration(dir, [API], "Eerste Persoon, productowner", { interactive: false, ask: async () => API }), /interactieve terminal/);
  await assert.rejects(extendDeclaration(dir, [API], "Eerste Persoon, productowner", person("https://api.example.nl").terminal), /niet bevestigd/);
  assert.equal(readFileSync(join(dir, "manifest.json"), "utf8"), before);
});

test("a local origin, an origin the run already has, and a run without a declaration are refused", async () => {
  const dir = await runWith(declared());
  await assert.rejects(extendDeclaration(dir, ["http://localhost:8080"], "Eerste Persoon, productowner", person("http://localhost:8080").terminal), /lokaal adres.*--allow-writes/);
  await assert.rejects(extendDeclaration(dir, [`${SITE}/andere-pagina`], "Eerste Persoon, productowner", person(SITE).terminal), /hoort al bij/);
  await assert.rejects(extendDeclaration(dir, [API], undefined, person(API).terminal), /--declared-by/);
  await assert.rejects(extendDeclaration(dir, [API], "alleen een naam", person(API).terminal), /naam en een functie/);
  const local = await runWith(decideWrites("http://localhost:3000/", { allowWrites: true }));
  await assert.rejects(extendDeclaration(local, [API], "Eerste Persoon, productowner", person(API).terminal), /geen verklaarde testomgeving/);
  const none = await runWith(null);
  await assert.rejects(extendDeclaration(none, [API], "Eerste Persoon, productowner", person(API).terminal), /geen verklaarde testomgeving/);
});

test("in a site on this machine with a declared chat, the chat is extended and the local grant stays as it was", async () => {
  const permission = decideWrites("http://localhost:3000/", { allowWrites: true, testEnvironment: "https://chat.example.nl", declaredBy: "Eerste Persoon, productowner" })!;
  const dir = await runWith(permission);
  const extended = await extendDeclaration(dir, ["https://chat-api.example.nl"], "Eerste Persoon, productowner", person("https://chat-api.example.nl").terminal);
  assert.equal(extended.alsoOrigins, undefined);
  assert.deepEqual(extended.alsoGrants![0]!.alsoOrigins, ["https://chat-api.example.nl"]);
  assert.equal(extended.extended![0]!.grant, "https://chat.example.nl");
  assert.match(writesAllowedNl(extended), /http:\/\/localhost:3000 \(lokaal adres\); https:\/\/chat\.example\.nl, verklaard door iemand met de functie productowner, .*later uitgebreid met https:\/\/chat-api\.example\.nl/);
});

test("the command line refuses an extension by an agent: without a terminal, in a conversation, and next to another command", async () => {
  const dir = await runWith(declared());
  const before = readFileSync(join(dir, "manifest.json"), "utf8");
  const cli = (...args: string[]): Promise<{ stdout: string; stderr: string; code: number }> =>
    promisify(execFile)(process.execPath, [fileURLToPath(new URL("../src/cli.ts", import.meta.url)), ...args]).then((output) => ({ ...output, code: 0 }), (error: { stdout: string; stderr: string; code: number }) => error);
  const noTerminal = await cli("writes", "--run", dir, "--add-origin", API, "--declared-by", "Eerste Persoon, productowner");
  assert.equal(noTerminal.code, 1);
  assert.match(noTerminal.stderr, /interactieve terminal/);
  assert.match((await cli("writes", "--run", dir, "--add-origin", API, "--declared-by", "Eerste Persoon, productowner", "--recorded-via", "gesprek", "--confirmation", "ja", "--summary", "Er komt een origin bij.")).stderr, /legt de assistent nooit vast/);
  assert.match((await cli("writes", "--run", dir, "--add-origin", API, "--declared-by", "Eerste Persoon, productowner", "--max-writes", "9")).stderr, /apart/);
  assert.match((await cli("sample", "--run", dir, "--add-origin", API)).stderr, /--add-origin hoort bij writes/);
  assert.match((await cli("writes", "--run", dir, "--max-writes", "9", "--declared-by", "Eerste Persoon, productowner")).stderr, /horen bij inventory/);
  assert.equal(readFileSync(join(dir, "manifest.json"), "utf8"), before);
});
