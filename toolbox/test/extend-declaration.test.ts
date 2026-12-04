import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { canonicalJson } from "../src/lib/canonical.ts";
import { buildDossier } from "../src/lib/dossier.ts";
import { loadAllProcedures } from "../src/lib/procedures.ts";
import type { RunData } from "../src/lib/rundata.ts";
import { coveredPage, coveredRun } from "./fixtures/covered-run.ts";
import { decideWrites, extendDeclaration, writesAfterExtensions, grantsOf, isWriteOrigin, recordWrites, writeAccess, writeOriginForAddress, writeOriginsOf, writesAllowedNl, writesForRun, type WritePermission } from "../src/lib/writes.ts";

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

test("two origins at once are each typed back, and the grant to extend is chosen with --origin", async () => {
  const permission = decideWrites("http://localhost:3000/", { allowWrites: true, testEnvironment: "https://chat.example.nl", declaredBy: "Eerste Persoon, productowner" })!;
  // A run with two declared grants: the person says which one is extended.
  const two: WritePermission = { ...permission, alsoGrants: [...permission.alsoGrants!, { ...permission.alsoGrants![0]!, origin: "https://forms.example.nl" }] };
  const dir = await runWith(two);
  const added = ["https://a.example.nl", "https://b.example.nl/pad"];
  await assert.rejects(extendDeclaration(dir, added, "Eerste Persoon, productowner", person("https://a.example.nl", "https://b.example.nl").terminal), /--origin https:\/\/chat\.example\.nl of --origin https:\/\/forms\.example\.nl/);
  await assert.rejects(extendDeclaration(dir, added, "Eerste Persoon, productowner", person().terminal, "https://elders.example.nl"), /hoort niet bij een verklaarde testomgeving/);
  const { shown, terminal } = person("https://a.example.nl", "https://b.example.nl");
  const extended = await extendDeclaration(dir, added, "Eerste Persoon, productowner", terminal, "https://forms.example.nl/contact");
  assert.equal(shown.length, 2, "each origin is typed back");
  assert.match(shown[0]!, /nieuwe origin 1 van 2/);
  assert.match(shown[1]!, /nieuwe origin 2 van 2/);
  assert.deepEqual(extended.alsoGrants!.map((grant) => grant.alsoOrigins), [undefined, ["https://a.example.nl", "https://b.example.nl"]]);
  assert.deepEqual(extended.extended![0]!.origins, ["https://a.example.nl", "https://b.example.nl"]);
  // A wrong second origin records nothing.
  const again = await runWith(two);
  await assert.rejects(extendDeclaration(again, added, "Eerste Persoon, productowner", person("https://a.example.nl", "https://c.example.nl").terminal, "https://forms.example.nl"), /niet bevestigd/);
  assert.equal(writesForRun(again)!.extended, undefined);
});

test("an address that is no http origin is refused before anything is asked", async () => {
  const dir = await runWith(declared());
  for (const address of ["api.test.example.nl", "ftp://api.test.example.nl", "niet een adres"]) {
    const { shown, terminal } = person(address);
    await assert.rejects(extendDeclaration(dir, [address], "Eerste Persoon, productowner", terminal), /--add-origin verwacht een adres met http:\/\/ of https:\/\//);
    assert.equal(shown.length, 0);
  }
  await assert.rejects(extendDeclaration(dir, [], "Eerste Persoon, productowner", person().terminal), /--add-origin verwacht een origin/);
});

test("the confirmation says what a login and the read rules send to the added origin, and warns when a chat-only declaration takes in the site", async () => {
  const chat = decideWrites("https://www.example.nl/", { testEnvironment: "https://chat.example.nl", declaredBy: "Eerste Persoon, productowner" })!;
  const dir = await runWith(chat);
  writeFileSync(join(dir, "inventory.json"), JSON.stringify({ baseUrl: "https://www.example.nl/", origin: "https://www.example.nl", pages: [] }));
  const { shown, terminal } = person("https://www.example.nl");
  await extendDeclaration(dir, ["https://www.example.nl"], "Eerste Persoon, productowner", terminal);
  assert.match(shown[0]!, /LET OP: https:\/\/www\.example\.nl is de site zelf, en de verklaring gold tot nu toe alleen voor https:\/\/chat\.example\.nl/);
  assert.doesNotMatch(shown[0]!, /inlogsessie/);
  // A declaration for the site itself names no warning, and with a login it says that the values of the session go along.
  const site = await runWith(declared());
  writeFileSync(join(site, "inventory.json"), JSON.stringify({ baseUrl: `${SITE}/`, origin: SITE, pages: [] }));
  const manifest = JSON.parse(readFileSync(join(site, "manifest.json"), "utf8")) as Record<string, unknown>;
  writeFileSync(join(site, "manifest.json"), JSON.stringify({ ...manifest, login: { origin: SITE, loginUrl: `${SITE}/login`, landingUrl: `${SITE}/` } }));
  const loggedIn = person(API);
  await extendDeclaration(site, [API], "Eerste Persoon, productowner", loggedIn.terminal);
  assert.doesNotMatch(loggedIn.shown[0]!, /LET OP/);
  assert.match(loggedIn.shown[0]!, /Deze run is ingelogd\. Daarom mogen ook de waarden van de inlogsessie naar https:\/\/api\.test\.example\.nl, en gaan aanroepen die alleen lezen \(Connect\) en het vernieuwen van de inlog daarheen zonder dat ze van het budget aftellen/);
});

test("an origin that mail links run through is refused as a test environment", async () => {
  const dir = await runWith(declared());
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as Record<string, unknown>;
  writeFileSync(join(dir, "manifest.json"), JSON.stringify({ ...manifest, mailbox: { kind: "mailpit", local: false, declaredAt: "2026-12-01T10:00:00.000Z", linkOrigins: ["https://links.mailing.example"] } }));
  await assert.rejects(extendDeclaration(dir, ["https://links.mailing.example"], "Eerste Persoon, productowner", person("https://links.mailing.example").terminal), /--mail-link-origin/);
});

test("an extension leaves every dossier as it was, so a verdict on it stays current", async () => {
  const dir = await runWith(declared());
  const procedures = loadAllProcedures().procedures.map((entry) => ({ ...entry, evidence: [] }));
  const before = writesForRun(dir)!;
  const run = coveredRun([coveredPage("P1", `${SITE}/`)], { writes: before, inventory: { baseUrl: `${SITE}/`, totals: {}, pages: [] } as unknown as RunData["inventory"] });
  const dossiers = procedures.map((procedure) => canonicalJson(buildDossier(run, procedure)));
  const extended = await extendDeclaration(dir, [API], "Tweede Persoon, testcoordinator", person(API).terminal);
  assert.deepEqual(procedures.map((procedure) => canonicalJson(buildDossier({ ...run, writes: extended }, procedure))), dossiers);
  // What the dossier names is the declaration as it was at inventory.
  assert.deepEqual(writesAfterExtensions(extended, 0), before);
});

/** A run with a site model whose component waits on a POST to an origin the run may not send to. */
function runWithHeldBackRequest(writes: WritePermission): RunData {
  const home = "http://localhost:3000/";
  return coveredRun([coveredPage("P1", home)], {
    inventory: { baseUrl: home, totals: {}, pages: [] } as unknown as RunData["inventory"],
    writes,
    siteModel: {
      version: 1,
      baseUrl: home,
      pageTypes: [{ id: "start", descriptionNl: "De startpagina.", representative: home, pages: [home] }],
      blockers: [],
      components: [{ id: "chat", type: "chat", descriptionNl: "Een chat die een bericht verstuurt.", pageTypes: ["start"], viewport: null, recipe: "component-chat", postcondition: null, blockedRequests: [{ method: "POST", address: "https://elders.example.nl/v1/messages" }] }],
      processes: [],
      frames: [],
      notesNl: [],
    },
    siteStates: { siteSha256: "", seeded: { blockers: [], cookies: 0, storedValues: 0 }, dismissals: [], states: [] },
  } as unknown as Partial<RunData>);
}

test("a held-back request of the site model names the origins of inventory, so an extension leaves the dossier as it was, also with more grants and extensions", async () => {
  // A site on this machine with two declared grants: each is extended, one of them twice.
  const local = decideWrites("http://localhost:3000/", { allowWrites: true, testEnvironment: "https://chat.example.nl", declaredBy: "Eerste Persoon, productowner" })!;
  const two: WritePermission = { ...local, alsoGrants: [...local.alsoGrants!, { ...local.alsoGrants![0]!, origin: "https://forms.example.nl" }] };
  const dir = await runWith(two);
  const procedures = loadAllProcedures().procedures.map((entry) => ({ ...entry, evidence: [] }));
  const dossiers = (writes: WritePermission): string[] => procedures.map((procedure) => canonicalJson(buildDossier(runWithHeldBackRequest(writes), procedure)));
  const before = dossiers(two);
  // The held-back request is in the dossier, with the origins the run may send to.
  const one = buildDossier(runWithHeldBackRequest(two), procedures[0]!) as { siteStates: { notExaminableWithoutWriteRequest: { requests: { whyNl: string }[] }[] } };
  assert.match(one.siteStates.notExaminableWithoutWriteRequest[0]!.requests[0]!.whyNl, /deze run mag naar http:\/\/localhost:3000 en https:\/\/chat\.example\.nl en https:\/\/forms\.example\.nl versturen, en dit adres valt daar niet onder/);
  await extendDeclaration(dir, ["https://api.chat.example.nl"], "Eerste Persoon, productowner", person("https://api.chat.example.nl").terminal, "https://chat.example.nl");
  await extendDeclaration(dir, ["https://api.forms.example.nl", "https://upload.forms.example.nl"], "Tweede Persoon, testcoordinator", person("https://api.forms.example.nl", "https://upload.forms.example.nl").terminal, "https://forms.example.nl");
  const extended = await extendDeclaration(dir, ["https://ws.chat.example.nl"], "Derde Persoon, tester", person("https://ws.chat.example.nl").terminal, "https://chat.example.nl");
  assert.equal(extended.extended!.length, 3);
  assert.deepEqual(dossiers(extended), before);
  // Leaving out later extensions keeps the earlier ones, per grant.
  const afterFirst = writesAfterExtensions(extended, 1);
  assert.deepEqual(afterFirst.alsoGrants!.map((grant) => grant.alsoOrigins), [["https://api.chat.example.nl"], undefined]);
  assert.deepEqual(afterFirst.extended!.map((extension) => extension.origins), [["https://api.chat.example.nl"]]);
  assert.deepEqual(writesAfterExtensions(extended, 0), two);
});
