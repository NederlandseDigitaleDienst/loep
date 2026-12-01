import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Choice } from "../../src/harness/backend.ts";
import { probeProblemNl } from "../../src/harness/probe.ts";
import { readSettings, writeSettings } from "../../src/harness/settings.ts";

/*
 * The question before a run (#787). It has to notice everything that would leave a run waiting: a program
 * that is not there, a model that does not exist, and a model that never answers.
 */

const dir = mkdtempSync(join(tmpdir(), "probe-"));
process.env["LOEP_HOME"] = dir;

/** An agent that runs this script, with the agent itself on the path as well. */
function agent(name: "opencode" | "claude", script: string): Choice {
  const bin = mkdtempSync(join(tmpdir(), "probe-bin-"));
  writeFileSync(join(bin, name), "#!/bin/sh\nexit 9\n", { mode: 0o755 });
  const command = join(bin, "start-agent");
  writeFileSync(command, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  process.env["PATH"] = `${bin}:/usr/bin:/bin`;
  return { agent: name, model: "provider/een-model", command, passEnv: [] };
}

test("een model dat antwoordt is goed, ook als de agent eerst van stdin leest", async () => {
  assert.equal(await probeProblemNl(agent("claude", `cat > /dev/null; echo '{"type":"result","result":"klaar"}'`), 10_000), null);
  assert.equal(await probeProblemNl(agent("opencode", `echo '{"type":"text","part":{"text":"klaar"}}'`), 10_000), null);
});

test("een fout van de agent komt in de melding, en code 0 zonder antwoord is ook een fout", async () => {
  const failing = agent("opencode", `echo '{"type":"error","error":{"data":{"message":"model bestaat niet."}}}'; exit 1`);
  assert.equal(await probeProblemNl(failing, 10_000), "geen antwoord: model bestaat niet (staat het model in de lijst van opencode models, en werkt de sleutel?)");
  assert.equal(await probeProblemNl(agent("claude", `echo '{"type":"result","is_error":true,"result":"limiet bereikt"}'`), 10_000), "geen antwoord: limiet bereikt");
  assert.equal(await probeProblemNl(agent("claude", "echo 'tunnel is uitgelogd' >&2; exit 3"), 10_000), "geen antwoord: tunnel is uitgelogd");
  assert.equal(await probeProblemNl(agent("claude", "exit 0"), 10_000), "geen antwoord");
});

test("een model dat nooit antwoordt stopt na de grens, en een programma dat er niet is meteen", async () => {
  assert.equal(await probeProblemNl(agent("opencode", "exec sleep 30"), 1_000), "geen antwoord binnen 1 seconden");
  const gone = { ...agent("opencode", ""), command: "bestaat-echt-niet" };
  assert.equal(await probeProblemNl(gone, 10_000), "bestaat-echt-niet is niet gevonden");
});

test("instellingen die niet kloppen zijn een fout, en de inhoud komt niet in de melding", () => {
  const path = join(mkdtempSync(join(tmpdir(), "settings-")), "instellingen.yaml");
  assert.equal(readSettings(path), null);
  const choice: Choice = { agent: "opencode", model: "provider/een-model", command: "start-agent", passEnv: ["EEN_SLEUTEL"] };
  writeSettings(choice, path);
  assert.deepEqual(readSettings(path), choice);
  for (const wrong of ["", "- agent: opencode", "agent: opencode", "agent: [geheim-123", "agent: opencode\nmodel: a/b\npass-env: [sk-geheim-123]"]) {
    writeFileSync(path, wrong);
    assert.throws(() => readSettings(path), (error: Error) => /loep setup/.test(error.message) && !error.message.includes("geheim"), wrong);
  }
});
