import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { BANS_FILE, bansInNote, bansNl, bansOfRun, banRules, hasBans, notAllowed } from "../src/lib/bans.ts";
import { tempDir } from "./temp-dir.ts";

const NONE = { forbidden: [], neverPress: [] };
const REMOTE = "https://www.voorbeeld.example";

test("a sentence of a note that forbids something is a ban, and the rest is not", () => {
  assert.deepEqual(bansInNote("Het onderzoek is voor de directie. Open geen livechat met medewerkers; vul nergens een BSN in.\nDe zoekfunctie is nieuw."), ["Open geen livechat met medewerkers;", "vul nergens een BSN in."]);
  assert.deepEqual(bansInNote("Bel het nummer niet! Het inloggen op Mijn Voorbeeld is verboden."), ["Bel het nummer niet!", "Het inloggen op Mijn Voorbeeld is verboden."]);
  assert.deepEqual(bansInNote("De site heeft geen zoekfunctie. Let op de tabellen."), []);
  assert.deepEqual(bansInNote(""), []);
});

test("a chat stays shut on a site of somebody else unless the run may send there, and on this machine only when asked", () => {
  assert.match(banRules(NONE, { url: REMOTE, maySend: false }).chatNl!, /mag niets worden verstuurd/);
  assert.equal(banRules(NONE, { url: REMOTE, maySend: true }).chatNl, null);
  assert.equal(banRules(NONE, { url: "http://127.0.0.1:8123", maySend: false }).chatNl, null);
  assert.equal(banRules(NONE, { url: null, maySend: false }).chatNl, null);
  for (const text of ["Open geen chat", "De livechat mag niet open", "Start nooit een chatgesprek"]) assert.match(banRules({ ...NONE, forbidden: [text] }, { url: "http://localhost:1", maySend: true }).chatNl!, /opdrachtgever/, text);
  assert.equal(banRules({ ...NONE, forbidden: ["Log niet in"] }, { url: "http://localhost:1", maySend: false }).chatNl, null);
});

test("an agent hears every ban in the words of the person, and nothing at all when there is none", () => {
  const local = { url: "http://localhost:1", maySend: false };
  assert.equal(bansNl(banRules(NONE, local)), "");
  assert.equal(hasBans(banRules(NONE, local)), false);
  const text = bansNl(banRules({ forbidden: ["Vul nergens een BSN in"], neverPress: ["Bel mij terug"] }, { url: REMOTE, maySend: false }));
  assert.match(text, /De opdrachtgever zei: "Vul nergens een BSN in"/);
  assert.match(text, /Druk niet op .*"Bel mij terug"/);
  assert.match(text, /Open geen chat: .*niet onderzocht/);
});

test("the bans of a run hold for the folder of a recheck in it too", () => {
  const run = tempDir("loep-bans-");
  try {
    writeFileSync(join(run, "inventory.json"), JSON.stringify({ origin: REMOTE }));
    assert.match(bansOfRun(run).chatNl!, /medewerker/);
    writeFileSync(join(run, "manifest.json"), JSON.stringify({ writes: { origins: [REMOTE] } }));
    assert.equal(bansOfRun(run).chatNl, null);
    writeFileSync(join(run, BANS_FILE), JSON.stringify({ version: 1, forbidden: ["Open geen chat"], neverPress: ["Bel"] }));
    const recheck = join(run, "rechecks", "b-01");
    mkdirSync(recheck, { recursive: true });
    for (const folder of [run, recheck]) assert.deepEqual([bansOfRun(folder).neverPress, bansOfRun(folder).forbidden], [["Bel"], ["Open geen chat"]], folder);
    assert.ok(existsSync(join(run, BANS_FILE)) && readFileSync(join(run, BANS_FILE), "utf8").includes("Bel"));
  } finally {
    rmSync(run, { recursive: true, force: true });
  }
});

test("only a reason that begins as agreed says that opening was not allowed", () => {
  assert.equal(notAllowed("Niet toegestaan: achter de chat zit een medewerker"), true);
  assert.equal(notAllowed("De knop deed niets; klikken is niet toegestaan: 403"), false);
  assert.equal(notAllowed(undefined), false);
});
