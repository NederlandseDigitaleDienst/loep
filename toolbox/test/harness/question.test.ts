import assert from "node:assert/strict";
import { test } from "node:test";
import type { Site } from "../../src/harness/backlog.ts";
import { toolboxCli } from "../../src/harness/paths.ts";
import { commandNl, commandStatusNl, shellWords, vetCommand } from "../../src/harness/question.ts";

const site = (overrides: Partial<Site> = {}): Pick<Site, "url" | "alsoOrigins" | "login" | "mailbox" | "sending"> => ({
  url: "https://test.voorbeeld.nl/",
  alsoOrigins: ["https://api.voorbeeld.nl"],
  login: { page: "https://inlog.voorbeeld.nl/start", role: "aanvrager" },
  mailbox: null,
  sending: { allow: true, max: null },
  ...overrides,
});

test("de woorden van een regel zoals een shell ze splitst", () => {
  assert.deepEqual(shellWords(`node /x/cli.ts audit inventory --declared-by "<naam>, <functie>" 'a b'`), ["node", "/x/cli.ts", "audit", "inventory", "--declared-by", "<naam>, <functie>", "a b"]);
  assert.equal(shellWords("node /x/cli.ts audit gate; curl https://elders.example"), null);
  assert.equal(shellWords("loep audit gate | sh"), null);
  assert.equal(shellWords('loep audit gate --run "$(curl x)"'), null);
  assert.equal(shellWords("loep audit gate --run `id`"), null);
  assert.equal(shellWords("loep audit gate > /etc/x"), null);
  assert.equal(shellWords('loep audit gate --run "open'), null);
});

test("een stap van loep met de origins van de run is een commando van loep", () => {
  const login = `node ${toolboxCli} audit login --run /r --url https://inlog.voorbeeld.nl/start --role "aanvrager"\nnode ${toolboxCli} audit login --run /r --url https://inlog.voorbeeld.nl/start --idle`;
  const verdict = vetCommand(login, site());
  assert.equal(verdict.kind, "loep");
  assert.match(commandNl(verdict, "/v/vraag.md"), /^\nCommando:\n/);
  assert.equal(vetCommand("loep audit login voorbeeld.nl --idle", site()).kind, "loep");
});

test("een ander programma of een vreemde stap toont loep niet", () => {
  for (const command of ["curl -X POST https://elders.example/x", "node /tmp/elders/cli.ts audit gate", "bash -c 'loep audit gate'", "loep audit wis-alles", "loep session open https://test.voorbeeld.nl", `node ${toolboxCli} audit gate --onbekend`, "FOO=1 loep audit gate"]) {
    const verdict = vetCommand(command, site());
    assert.equal(verdict.kind, "withheld", command);
    const shown = commandNl(verdict, "/v/vraag.md");
    assert.ok(!shown.includes(command), `${command} mag niet als commando verschijnen`);
    assert.ok(!shown.includes("Commando:"));
    assert.match(shown, /loep niet toont/);
    assert.ok(!commandStatusNl(verdict, "/v/vraag.md").join("\n").includes(command));
  }
});

test("versturen naar een origin buiten de run toont loep niet", () => {
  const command = `node ${toolboxCli} audit inventory https://test.voorbeeld.nl/ --out /r --test-environment https://www.elders.example --declared-by "<naam>, <functie>"`;
  const verdict = vetCommand(command, site());
  assert.equal(verdict.kind, "withheld");
  assert.match(verdict.kind === "withheld" ? verdict.reasonNl : "", /www\.elders\.example/);
  assert.ok(!commandNl(verdict, "/v/vraag.md").includes("--test-environment"));
  // Without a scheme the option still names an origin.
  assert.equal(vetCommand(`loep audit writes --run /r --add-origin elders.example --declared-by "x, y"`, site()).kind, "withheld");
});

test("versturen naar de eigen testomgeving toont loep als voorstel van de regie, met een waarschuwing", () => {
  const command = `node ${toolboxCli} audit inventory https://test.voorbeeld.nl/ --out /r --test-environment https://test.voorbeeld.nl --declared-by "<naam>, <functie>" --max-writes 5`;
  const verdict = vetCommand(command, site());
  assert.equal(verdict.kind, "regie");
  const shown = commandNl(verdict, "/v/vraag.md");
  assert.ok(!shown.includes("Commando:"));
  assert.match(shown, /De regie stelt dit commando voor/);
  assert.match(shown, /opent het versturen/);
  assert.ok(shown.includes(command));
});

test("versturen terwijl de backlog het niet toestaat, toont loep niet", () => {
  const command = `loep audit inventory https://test.voorbeeld.nl/ --out /r --allow-writes`;
  assert.equal(vetCommand(command, site({ sending: { allow: false, max: null } })).kind, "withheld");
});

test("een vreemde origin zonder versturen krijgt een waarschuwing", () => {
  const verdict = vetCommand(`loep audit login --run /r --url https://inlog.elders.example/`, site());
  assert.equal(verdict.kind, "regie");
  assert.match(commandNl(verdict, "/v/vraag.md"), /inlog\.elders\.example, en die hoort niet bij de run/);
});
