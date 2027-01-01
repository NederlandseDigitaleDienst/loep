import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { RawChoice } from "../../src/harness/backend.ts";
import { addSite, filesProblemNl, readBacklog, slugFor, siteChoice } from "../../src/harness/backlog.ts";
import { regiePrompt } from "../../src/harness/regie.ts";
import { tempDir } from "../temp-dir.ts";

const CHOICE: RawChoice = { agent: "opencode", model: "provider/een-model", command: null, passEnv: [] };
const cli = fileURLToPath(new URL("../../src/cli.ts", import.meta.url));
const backlogFile = (): string => join(tempDir("backlog-home-"), "backlog.yaml");

test("de slug is de host zonder www, zodat de runs van een site bij elkaar staan", () => {
  assert.equal(slugFor("https://www.voorbeeld.nl/"), "voorbeeld.nl");
  assert.equal(slugFor("https://sub.example.org/pad?x=1"), "sub.example.org");
  assert.throws(() => slugFor("geen url"), /geen geldige url/);
});

test("add schrijft een blok dat read terugleest, met de lege velden erbij", () => {
  const path = backlogFile();
  const site = addSite(path, { choice: CHOICE, url: "https://www.voorbeeld.nl/", name: "Voorbeeld", organisation: "Ministerie van Voorbeeld" });
  assert.equal(site.atOnce, 2, "zonder opgave twee agents tegelijk");
  assert.equal(site.slug, "voorbeeld.nl");
  const file = readFileSync(path, "utf8");
  assert.match(file, /# Sites die onder de loep gaan/);
  assert.match(file, /- url: https:\/\/www\.voorbeeld\.nl\//);
  // Zonder opgave geen eigen getal: dan geldt het budget van loep (5 op een testomgeving), niet een van de backlog.
  assert.match(file, /  sending:\n    allow: false\n    max: null/);
  const backlog = readBacklog(path);
  assert.equal(backlog.problems.length, 0);
  assert.deepEqual(backlog.sites, [site]);
  assert.equal(backlog.sites[0]?.purpose, "verbeteren");
});

test("een tweede site met dezelfde slug wordt geweigerd: hun runs zouden één map delen", () => {
  const path = backlogFile();
  addSite(path, { choice: CHOICE, url: "https://www.voorbeeld.nl/", organisation: "A" });
  assert.throws(() => addSite(path, { choice: CHOICE, url: "https://voorbeeld.nl/andere/", organisation: "B" }), /er staat al een site met de slug voorbeeld\.nl/);
  addSite(path, { choice: CHOICE, url: "https://voorbeeld.nl/andere/", organisation: "B", slug: "voorbeeld-andere" });
  assert.equal(readBacklog(path).sites.length, 2);
});

test("commentaar en volgorde in een met de hand bewerkt bestand blijven staan", () => {
  const path = backlogFile();
  addSite(path, { choice: CHOICE, url: "https://een.example/", organisation: "Een" });
  writeFileSync(path, `${readFileSync(path, "utf8")}# nog eentje hieronder\n`);
  addSite(path, { choice: CHOICE, url: "https://twee.example/", organisation: "Twee" });
  const file = readFileSync(path, "utf8");
  assert.match(file, /# nog eentje hieronder/);
  assert.ok(file.indexOf("een.example") < file.indexOf("twee.example"));
});

test("een slug die geen mapnaam is, of een map van loep zelf, wordt geweigerd", () => {
  const path = backlogFile();
  assert.throws(() => addSite(path, { choice: CHOICE, url: "https://www.voorbeeld.nl/", slug: "rapporten", organisation: "A" }), /map van loep zelf/);
  // De stand van loep deelt de map met de sitemappen: een site met deze naam zou het schema of de sloten raken.
  assert.throws(() => addSite(path, { choice: CHOICE, url: "https://www.voorbeeld.nl/", slug: "breedte.json", organisation: "A" }), /map van loep zelf/);
  assert.throws(() => addSite(path, { choice: CHOICE, url: "https://www.voorbeeld.nl/", slug: "locks", organisation: "A" }), /map van loep zelf/);
  // Met de hand in het bestand gezet: de run zou anders buiten de home van loep komen.
  writeFileSync(path, "- url: https://www.example.org/\n  slug: ../elders\n  organisation: A\n");
  assert.throws(() => readBacklog(path), /regel 1 van de backlog: de slug "..\/elders"/);
  assert.throws(() => addSite(backlogFile(), { choice: CHOICE, url: "https://www.voorbeeld.nl/", organisation: "A", navigationDelay: Number("twee") }), /--navigation-delay/);
});

test("een verkeerd doel en een ontbrekende eigenaar zijn een waarschuwing, geen fout", () => {
  const path = backlogFile();
  writeFileSync(path, "- url: https://www.example.org/\n  purpose: verbeterne\n");
  const backlog = readBacklog(path);
  assert.equal(backlog.sites.length, 1);
  assert.equal(backlog.sites[0]?.purpose, "verbeteren");
  const texts = backlog.problems.map((problem) => problem.textNl).join("\n");
  assert.match(texts, /purpose is "verbeterne"/);
  assert.match(texts, /organisation ontbreekt/);
});

test("een bestand dat geen lijst is zegt hoe het wel moet", () => {
  const path = backlogFile();
  writeFileSync(path, "url: https://www.example.org/\n");
  assert.throws(() => readBacklog(path), /geen lijst van sites/);
});

test("inlog, eigen origins, agents tegelijk en de mailbox komen mee de backlog in", () => {
  const path = backlogFile();
  addSite(path, {
    choice: CHOICE,
    url: "https://www.example.org/",
    organisation: "Example",
    login: { page: "https://www.example.org/inloggen", role: "testgebruiker" },
    atOnce: 5,
    mailbox: "imap://mail.example.org:993",
    alsoOrigins: ["https://docs.example.org/"],
    neverOpen: ["www.example.org"],
    vendorTags: ["vendor-"],
  });
  const site = readBacklog(path).sites[0];
  assert.deepEqual(site?.login, { page: "https://www.example.org/inloggen", role: "testgebruiker" });
  assert.equal(site?.atOnce, 5);
  assert.equal(site?.mailbox, "imap://mail.example.org:993");
  assert.deepEqual(site?.alsoOrigins, ["https://docs.example.org/"]);
  assert.deepEqual(site?.neverOpen, ["www.example.org"]);
  assert.deepEqual(site?.vendorTags, ["vendor-"]);
});

test("een verbod komt mee de backlog in, ook als losse tekst, en een verbod dat loep niet kan lezen houdt het onderzoek tegen", () => {
  const home = tempDir("loep-verbod-");
  const added = spawnSync("node", [cli, "add", "https://www.example.org/", "--organisation", "Example", "--agent", "opencode", "--model", "proef/model", "--forbid", "Open geen chat", "--forbid", "Vul geen BSN in", "--never-press", "Bel mij terug"], { env: { ...process.env, LOEP_HOME: home }, encoding: "utf8" });
  assert.equal(added.status, 0, added.stderr);
  const site = readBacklog(join(home, "backlog.yaml")).sites[0];
  assert.deepEqual([site?.forbidden, site?.neverPress], [["Open geen chat", "Vul geen BSN in"], ["Bel mij terug"]]);
  const path = backlogFile();
  const written = (line: string): void => writeFileSync(path, `- url: https://www.example.org/\n  organisation: Example\n  ${line}\n`);
  written("forbidden: Open geen chat");
  assert.deepEqual(readBacklog(path).sites[0]?.forbidden, ["Open geen chat"]);
  written("forbidden: { chat: false }");
  assert.throws(() => readBacklog(path), /forbidden is geen lijst van teksten/);
});

test("een inlog zonder rol is een waarschuwing: de rol komt in het rapport, een naam niet", () => {
  const path = backlogFile();
  writeFileSync(path, "- url: https://www.example.org/\n  organisation: Example\n  login:\n    page: https://www.example.org/inloggen\n");
  const backlog = readBacklog(path);
  assert.deepEqual(backlog.sites[0]?.login, { page: "https://www.example.org/inloggen", role: "" });
  assert.match(backlog.problems.map((problem) => problem.textNl).join("\n"), /login\.role ontbreekt/);
});

test("login: geen is een antwoord, een leeg veld niet, en een andere tekst is een waarschuwing", () => {
  const path = backlogFile();
  writeFileSync(path, "- url: https://a.example.org/\n  organisation: Example\n  login: geen\n- url: https://b.example.org/\n  organisation: Example\n  login: null\n- url: https://c.example.org/\n  organisation: Example\n  login: /inloggen\n");
  const backlog = readBacklog(path);
  assert.deepEqual(backlog.sites.map((site) => site.login), ["geen", null, null]);
  assert.match(backlog.problems.map((problem) => problem.textNl).join("\n"), /login is "\/inloggen"/);
});

test("--no-login komt als antwoord in de backlog, en gaat niet samen met een inlogpagina", () => {
  const home = tempDir("loep-geen-inlog-");
  const add = (...extra: string[]) => spawnSync("node", [cli, "add", "https://www.example.org/", "--agent", "opencode", "--model", "proef/model", "--no-login", ...extra], { env: { ...process.env, LOEP_HOME: home }, encoding: "utf8" });
  assert.match(add("--login-page", "https://www.example.org/inloggen").stderr, /gaan niet samen/);
  const added = add();
  assert.equal(added.status, 0, added.stderr);
  assert.doesNotMatch(added.stdout, /achter een inlog/);
  assert.equal(readBacklog(join(home, "backlog.yaml")).sites[0]?.login, "geen");
});

test("een tempo voor de site komt uit de backlog en gaat mee in de opdracht", () => {
  const home = tempDir("backlog-tempo-");
  try {
    const path = join(home, "backlog.yaml");
    addSite(path, { choice: CHOICE, url: "https://www.voorbeeld.nl/", organisation: "A", navigationDelay: 1 });
    const site = readBacklog(path).sites[0]!;
    assert.equal(site.navigationDelay, 1);
    assert.match(readFileSync(path, "utf8"), /navigation-delay: 1/);
    assert.match(regiePrompt({ site, run: "/runs/v", atOnce: 2, resumeNl: null }), /--navigation-delay 1/);
    // Zonder waarde doet loep wat het zelf doet, en zegt de opdracht er niets over.
    const second = join(home, "zonder.yaml");
    addSite(second, { choice: CHOICE, url: "https://www.ander.nl/", organisation: "B" });
    const plain = readBacklog(second).sites[0]!;
    assert.equal(plain.navigationDelay, null);
    assert.doesNotMatch(regiePrompt({ site: plain, run: "/runs/v", atOnce: 2, resumeNl: null }), /navigation-delay/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("add schrijft de keuze voluit, en laat weg wat niet wordt gebruikt (#787)", () => {
  const path = backlogFile();
  addSite(path, { choice: CHOICE, url: "https://www.voorbeeld.nl/", organisation: "Organisatie" });
  const plain = readFileSync(path, "utf8");
  assert.match(plain, /^ {2}agent: opencode\n {2}model: provider\/een-model$/m);
  assert.doesNotMatch(plain, /command:|pass-env:/);
  const full: RawChoice = { ...CHOICE, command: "start-agent", passEnv: ["EEN_SLEUTEL"] };
  addSite(path, { choice: full, url: "https://www.tweede.nl/", organisation: "Organisatie" });
  assert.deepEqual(readBacklog(path).sites.map(siteChoice), [CHOICE, full]);
  assert.throws(() => addSite(path, { choice: { ...CHOICE, model: "" }, url: "https://www.derde.nl/" }), /model ontbreekt/);
  assert.equal(readBacklog(path).sites.length, 2);
});

test("een backlog zonder agent en model krijgt ze niet stilletjes, maar een punt om na te lopen (#787)", () => {
  const path = backlogFile();
  writeFileSync(path, "- url: https://www.voorbeeld.nl/\n  organisation: Organisatie\n");
  const { sites, problems } = readBacklog(path);
  assert.deepEqual([sites[0]!.choice.agent, sites[0]!.choice.model], ["", ""]);
  assert.ok(problems.some((problem) => /agent en model ontbreken/.test(problem.textNl)));
  assert.throws(() => siteChoice(sites[0]!), /voorbeeld\.nl start niet/);
});

test("pass-env is een lijst met namen, en iets anders is geen lege lijst (#787)", () => {
  const path = backlogFile();
  for (const wrong of ["EEN_SLEUTEL", "{ EEN_SLEUTEL: geheim-123 }", "[12]"]) {
    writeFileSync(path, `- url: https://www.voorbeeld.nl/\n  agent: opencode\n  model: provider/een-model\n  pass-env: ${wrong}\n`);
    const { sites, problems } = readBacklog(path);
    assert.ok(problems.some((problem) => /alleen de naam/.test(problem.textNl)), wrong);
    assert.ok(problems.every((problem) => !problem.textNl.includes("geheim")), wrong);
    assert.throws(() => siteChoice(sites[0]!), /start niet/);
  }
});

test("de afbakening, een eerder onderzoek en de adressen voor versturen blijven staan, met volledige paden", () => {
  const path = backlogFile();
  const dir = tempDir("backlog-lijsten-");
  writeFileSync(join(dir, "adressen.txt"), "https://www.voorbeeld.nl/een\n");
  writeFileSync(join(dir, "evaluation.json"), "{}");
  const site = addSite(path, {
    choice: CHOICE,
    url: "https://www.voorbeeld.nl/",
    organisation: "Voorbeeld",
    excludePaths: ["/archief"],
    urls: join(dir, "adressen.txt"),
    maxPages: 40,
    // De map van een run is genoeg: loep weet welk bestand het daarin nodig heeft.
    previous: dir,
    sending: { allow: true, max: null, to: ["https://chat.example"] },
  });
  assert.equal(site.previous, join(dir, "evaluation.json"));
  assert.equal(site.chosen, null);
  assert.deepEqual(readBacklog(path), { sites: [site], problems: [] });
});

test("een lijst die er niet is, een grens die geen getal is en een adres zonder schema worden geweigerd", () => {
  const path = backlogFile();
  const add = (rest: object) => () => addSite(path, { choice: CHOICE, url: "https://www.voorbeeld.nl/", ...rest });
  assert.throws(add({ urls: "/bestaat/niet.txt" }), /urls: het bestand \/bestaat\/niet\.txt is er niet/);
  assert.throws(add({ maxPages: 0 }), /--max-pages moet een heel getal/);
  assert.throws(add({ sending: { allow: true, max: null, to: ["chat.example"] } }), /--sending-to: "chat\.example" is geen adres/);
  assert.throws(add({ sending: { allow: false, max: null, to: ["https://chat.example"] } }), /--sending-to hoort bij --allow-sending/);
  assert.equal(filesProblemNl({ urls: "adressen.txt", chosen: null, previous: null }), 'urls is "adressen.txt"; zet daar het volledige pad neer');
});
