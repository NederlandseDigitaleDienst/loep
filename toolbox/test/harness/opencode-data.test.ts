import "./no-fence.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { dataHomeFor, opencodeConfig, type Choice } from "../../src/harness/backend.ts";
import { bytesUnder, dataRoot, openDataHome, removeDataHome, runDataDir, siteDataDir, sweepDataHomes, userAuthFile, userDataHome, USER_DATA_HOME_ENV } from "../../src/harness/opencode-data.ts";
import { runAgent } from "../../src/harness/waves.ts";
import { tempDir } from "../temp-dir.ts";

/*
 * Every OpenCode process of loep keeps its sessions in a data folder of its own, under its run in the state of
 * loep, and that folder goes once the process is gone. The database of the person grew by 200 MB a minute
 * during a run before. The login of the person is linked in, never copied.
 */

const OPENCODE: Choice = { agent: "opencode", model: "proef/model", command: null, passEnv: [] };

interface Place {
  home: string;
  person: string;
  source: NodeJS.ProcessEnv;
  done: () => void;
}

/** A home of loep and a data folder of the person with a login, in a temporary folder. */
function place(): Place {
  const root = realpathSync(tempDir("opencode-data-"));
  const home = join(root, "onderzoeken");
  const person = join(root, "share");
  mkdirSync(join(person, "opencode"), { recursive: true });
  writeFileSync(join(person, "opencode", "auth.json"), JSON.stringify({ proef: { type: "api", key: "geen-echte-sleutel" } }), { mode: 0o600 });
  const before = process.env["LOEP_HOME"];
  process.env["LOEP_HOME"] = home;
  return {
    home,
    person,
    source: { HOME: join(root, "thuis"), XDG_DATA_HOME: person },
    done: () => {
      if (before === undefined) delete process.env["LOEP_HOME"];
      else process.env["LOEP_HOME"] = before;
    },
  };
}

/** The pid of a process that is gone. */
const deadPid = (): number => Number(spawnSync(process.execPath, ["-e", "console.log(process.pid)"], { encoding: "utf8" }).stdout.trim());

test("de gegevensmap van een run staat onder de stand van loep, per site en per dag", () => {
  const at = place();
  try {
    const run = join(at.home, "lindewaard", "2026-12-09");
    assert.equal(runDataDir(run), join(at.home, ".loep", "opencode", "data", "lindewaard", "2026-12-09"));
    assert.equal(siteDataDir(run), join(dataRoot(), "lindewaard"));
    // A run elsewhere gets a folder of its own as well, and the same one every time.
    const elsewhere = runDataDir("/ergens/anders/2026-12-09");
    assert.match(elsewhere, /data\/elders\/2026-12-09-[0-9a-f]{12}$/);
    assert.equal(runDataDir("/ergens/anders/2026-12-09"), elsewhere);
    assert.notEqual(runDataDir("/ergens/ander/2026-12-09"), elsewhere);
    assert.equal(runDataDir(null), join(dataRoot(), "zonder-run"));
  } finally {
    at.done();
  }
});

test("elk proces krijgt een eigen map met een link naar de inlog van de gebruiker", () => {
  const at = place();
  try {
    const run = join(at.home, "lindewaard", "2026-12-09");
    const one = openDataHome(run, at.source);
    const two = openDataHome(run, at.source);
    assert.notEqual(one, two);
    assert.match(one, new RegExp(`/${process.pid}-[0-9a-f]{8}$`));
    assert.equal(statSync(one).mode & 0o777, 0o700);
    const link = join(one, "opencode", "auth.json");
    assert.equal(lstatSync(link).isSymbolicLink(), true, "een link, geen kopie: een vernieuwde token komt zo bij de gebruiker terecht");
    assert.equal(readlinkSync(link), join(at.person, "opencode", "auth.json"));
    // Without a login file of the person there is nothing to link; a key in a variable needs none.
    const none = openDataHome(run, { ...at.source, XDG_DATA_HOME: join(at.home, "leeg") });
    assert.equal(existsSync(join(none, "opencode", "auth.json")), false);
    // Without XDG_DATA_HOME OpenCode uses ~/.local/share.
    assert.equal(userAuthFile({ HOME: "/thuis" }), "/thuis/.local/share/opencode/auth.json");
    // Claude Code needs none.
    assert.equal(dataHomeFor({ agent: "claude" }, run, at.source), null);
  } finally {
    at.done();
  }
});

test("een loep onder een agent vindt de gegevensmap van de gebruiker terug", () => {
  const at = place();
  try {
    const own = openDataHome(null, at.source);
    // The plugin of loep gives a command its folder back; should that not work, the variable of loep says what it was.
    assert.equal(userDataHome({ XDG_DATA_HOME: own, [USER_DATA_HOME_ENV]: at.person }), at.person);
    assert.equal(userDataHome({ XDG_DATA_HOME: own }), "");
    assert.equal(userDataHome({ XDG_DATA_HOME: at.person }), at.person);
    // So a second process links to the login of the person, not to the link of the first.
    const nested = openDataHome(null, { ...at.source, XDG_DATA_HOME: own, [USER_DATA_HOME_ENV]: at.person });
    assert.equal(readlinkSync(join(nested, "opencode", "auth.json")), join(at.person, "opencode", "auth.json"));
  } finally {
    at.done();
  }
});

test("opruimen haalt de map weg en laat de inlog van de gebruiker staan", () => {
  const at = place();
  try {
    const run = join(at.home, "lindewaard", "2026-12-09");
    const own = openDataHome(run, at.source);
    writeFileSync(join(own, "opencode", "opencode.db"), Buffer.alloc(4096));
    assert.equal(bytesUnder(runDataDir(run)), 4096, "de link naar de inlog telt niet mee");
    removeDataHome(own);
    assert.equal(existsSync(own), false);
    // The empty folders of the run and the site go too; the root stays.
    assert.equal(existsSync(runDataDir(run)), false);
    assert.equal(existsSync(siteDataDir(run)), false);
    assert.equal(existsSync(dataRoot()), true);
    assert.deepEqual(JSON.parse(readFileSync(join(at.person, "opencode", "auth.json"), "utf8")), { proef: { type: "api", key: "geen-echte-sleutel" } });
    assert.equal(bytesUnder(runDataDir(run)), 0);
    // Twice is fine, and so is a folder that is not there.
    removeDataHome(own);
  } finally {
    at.done();
  }
});

test("vegen haalt alleen weg wat van een gestopt proces van loep is", () => {
  const at = place();
  try {
    const run = join(at.home, "lindewaard", "2026-12-09");
    const earlier = join(at.home, "lindewaard", "2026-12-01");
    const live = openDataHome(run, at.source);
    const dead = join(runDataDir(run), `${deadPid()}-0badc0de`);
    const deadEarlier = join(runDataDir(earlier), `${deadPid()}-0badc0de`);
    for (const dir of [dead, deadEarlier]) {
      mkdirSync(join(dir, "opencode"), { recursive: true });
      writeFileSync(join(dir, "opencode", "opencode.db"), "x");
    }
    // A folder that is no process folder is walked through, never removed whole.
    mkdirSync(join(siteDataDir(run), "iets-anders", "1-zonderhex"), { recursive: true });
    writeFileSync(join(siteDataDir(run), "iets-anders", "1-zonderhex", "bestand"), "x");
    assert.equal(sweepDataHomes(siteDataDir(run)), 2);
    assert.equal(existsSync(live), true, "een proces van loep dat leeft, ruimt zelf op");
    assert.equal(existsSync(dead), false);
    assert.equal(existsSync(runDataDir(earlier)), false, "een verlaten run van de site gaat mee");
    assert.equal(existsSync(join(siteDataDir(run), "iets-anders", "1-zonderhex")), true);
    // A folder that is not there is no error.
    assert.equal(sweepDataHomes(join(dataRoot(), "bestaat-niet")), 0);
  } finally {
    at.done();
  }
});

test("vegen haalt ook een map van deze loep weg die hij niet meer open heeft", () => {
  const at = place();
  try {
    const run = join(at.home, "lindewaard", "2026-12-09");
    const open = openDataHome(run, at.source);
    // Left by this process: a removal that failed, or a regie that something of its group outlived.
    const left = join(runDataDir(run), `${process.pid}-0badc0de`);
    mkdirSync(join(left, "opencode"), { recursive: true });
    writeFileSync(join(left, "opencode", "opencode.db"), "x");
    assert.equal(sweepDataHomes(siteDataDir(run)), 1);
    assert.equal(existsSync(left), false);
    assert.equal(existsSync(open), true, "een map die deze loep nog gebruikt, blijft");
    // Once removed, the folder is no longer open, and a sweep after that finds nothing of it.
    removeDataHome(open);
    assert.equal(existsSync(open), false);
  } finally {
    at.done();
  }
});

/** A data folder of the person with a login in a temporary HOME, as OpenCode finds it without XDG_DATA_HOME. */
function personWithLogin(): { home: string; auth: string; source: NodeJS.ProcessEnv } {
  const home = realpathSync(tempDir("opencode-data-thuis-"));
  const auth = join(home, ".local", "share", "opencode", "auth.json");
  mkdirSync(dirname(auth), { recursive: true });
  writeFileSync(auth, JSON.stringify({ proef: { type: "oauth", refresh: "oud-0123456789" } }), { mode: 0o600 });
  return { home, auth, source: { HOME: home } };
}

/** Make a file a minute older or newer than now. */
const age = (path: string, seconds: number): void => {
  const at = new Date(Date.now() + seconds * 1000);
  utimesSync(path, at, at);
};

/** As OpenCode would write the login anew: a temporary file renamed over the link. */
function writtenOverLink(folder: string, content: string): string {
  const inFolder = join(folder, "opencode", "auth.json");
  writeFileSync(`${inFolder}.tmp`, content, { mode: 0o600 });
  renameSync(`${inFolder}.tmp`, inFolder);
  return inFolder;
}

test("schreef OpenCode de inlog over de link heen, dan krijgt de gebruiker de nieuwere terug, en nooit een oudere", () => {
  const at = place();
  const person = personWithLogin();
  try {
    const run = join(at.home, "lindewaard", "2026-12-09");
    const newer = JSON.stringify({ proef: { type: "oauth", refresh: "nieuw-0123456789" } });
    const said: string[] = [];
    const own = openDataHome(run, person.source);
    assert.equal(readlinkSync(join(own, "opencode", "auth.json")), person.auth);
    age(person.auth, -60);
    writtenOverLink(own, newer);
    removeDataHome(own, (line) => said.push(line));
    assert.equal(readFileSync(person.auth, "utf8"), newer);
    assert.equal(statSync(person.auth).mode & 0o777, 0o600);
    assert.equal(lstatSync(person.auth).isFile(), true);
    assert.equal(said.length, 1);
    assert.match(said[0]!, /^loep zette de vernieuwde inlog van OpenCode terug in .*auth\.json/);
    assert.doesNotMatch(said[0]!, /nieuw-0123456789|refresh/, "de inhoud komt nooit in een regel");
    assert.equal(existsSync(own), false);

    // An older file in the folder leaves the login of the person as it is, and says nothing.
    const older = openDataHome(run, person.source);
    age(writtenOverLink(older, JSON.stringify({ proef: { refresh: "ouder" } })), -3600);
    removeDataHome(older, (line) => said.push(line));
    assert.equal(readFileSync(person.auth, "utf8"), newer);
    assert.equal(said.length, 1);

    // A link that is still a link is the login of the person itself: nothing to copy.
    const linked = openDataHome(run, person.source);
    removeDataHome(linked, (line) => said.push(line));
    assert.equal(said.length, 1);
    assert.equal(lstatSync(person.auth).isFile(), true);
  } finally {
    rmSync(person.home, { recursive: true, force: true });
    at.done();
  }
});

test("ook een map van een gestopte loep geeft een nieuwere inlog terug voordat hij weggaat, en zonder inlog van de gebruiker komt er geen", () => {
  const at = place();
  const person = personWithLogin();
  const home = process.env["HOME"];
  const data = process.env["XDG_DATA_HOME"];
  process.env["HOME"] = person.home;
  delete process.env["XDG_DATA_HOME"];
  try {
    const run = join(at.home, "lindewaard", "2026-12-09");
    const dead = join(runDataDir(run), `${deadPid()}-0badc0de`);
    mkdirSync(join(dead, "opencode"), { recursive: true });
    age(person.auth, -60);
    writtenOverLink(dead, '{"proef":{"refresh":"van-een-gestopte-loep"}}');
    const said: string[] = [];
    assert.equal(sweepDataHomes(siteDataDir(run), (line) => said.push(line)), 1);
    assert.equal(readFileSync(person.auth, "utf8"), '{"proef":{"refresh":"van-een-gestopte-loep"}}');
    assert.equal(said.length, 1);

    // The person logged out: a login in a folder of loep does not bring it back.
    rmSync(person.auth);
    mkdirSync(join(dead, "opencode"), { recursive: true });
    writtenOverLink(dead, '{"proef":{"refresh":"niet-terug"}}');
    sweepDataHomes(siteDataDir(run), (line) => said.push(line));
    assert.equal(existsSync(person.auth), false);
    assert.equal(said.length, 1);
  } finally {
    process.env["HOME"] = home;
    if (data !== undefined) process.env["XDG_DATA_HOME"] = data;
    rmSync(person.home, { recursive: true, force: true });
    at.done();
  }
});

test("de configuratie van loep zet de snapshots van OpenCode uit", () => {
  const at = place();
  try {
    const config = JSON.parse(readFileSync(opencodeConfig(OPENCODE, false, { HOME: join(at.home, "thuis") }), "utf8")) as Record<string, unknown>;
    assert.equal(config["snapshot"], false);
  } finally {
    at.done();
  }
});

test("een agent van de golven draait in een eigen gegevensmap, die weg is als hij klaar is", async () => {
  const at = place();
  const bin = tempDir("opencode-data-bin-");
  const seen = join(bin, "gezien");
  // A fake opencode that writes down where its data is and whether the login is there, and answers.
  writeFileSync(
    join(bin, "opencode"),
    `#!/bin/sh\nprintf '%s\\n' "$XDG_DATA_HOME" > '${seen}'\n[ -L "$XDG_DATA_HOME/opencode/auth.json" ] && echo link >> '${seen}'\nprintf '%s\\n' '{"type":"text","part":{"text":"klaar"}}'\n`,
    { mode: 0o755 },
  );
  const path = process.env["PATH"];
  const data = process.env["XDG_DATA_HOME"];
  process.env["PATH"] = `${bin}:${path ?? ""}`;
  process.env["XDG_DATA_HOME"] = at.person;
  try {
    const run = join(at.home, "lindewaard", "2026-12-09");
    mkdirSync(run, { recursive: true });
    assert.equal(await runAgent(OPENCODE, "vraag", { label: "proef" }, bin, run), "klaar");
    const [dir, link] = readFileSync(seen, "utf8").trim().split("\n");
    assert.equal(dirname(dir!), runDataDir(run));
    assert.equal(link, "link");
    assert.equal(existsSync(dir!), false, "de map is weg zodra de agent klaar is");
    assert.equal(existsSync(join(at.person, "opencode", "auth.json")), true);
  } finally {
    process.env["PATH"] = path;
    if (data === undefined) delete process.env["XDG_DATA_HOME"];
    else process.env["XDG_DATA_HOME"] = data;
    at.done();
  }
});
