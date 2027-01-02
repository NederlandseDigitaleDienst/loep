import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { contribute } from "../src/commands/contribute.ts";
import { openAgentLog } from "../src/harness/agent-log.ts";
import { AGENT_LOGS_DIR, agentUses, recordRegieUse, REGIE_USAGE_FILE, roleOfLog, usageOfStream, usagePerRole, useOfLog } from "../src/lib/agent-usage.ts";
import { startedModel } from "../src/lib/run-sheet.ts";
import { outsideSeal } from "../src/lib/seal.ts";
import { tempDir } from "./temp-dir.ts";

const CHOICE = { agent: "opencode" as const, model: "voorbeeldstad/vlam-code-vast", command: null, passEnv: [] };
const step = (input: number, output: number, reasoning: number, read: number): string =>
  JSON.stringify({ type: "step_finish", part: { type: "step-finish", tokens: { input, output, reasoning, cache: { read, write: 1 } } } });
const PAGE = JSON.stringify({ type: "tool_use", part: { tool: "bash", state: { output: 'De gemeente Voorbeeldstad op https://www.voorbeeldstad.nl/ zegt "step_finish" en "result"' } } });

test("opencode closes every request with its tokens, and the thinking counts as output", () => {
  assert.deepEqual(usageOfStream([PAGE, step(10, 5, 2, 100), step(20, 5, 0, 200), '{"type":"step_finish","part":{"tok'].join("\n")), { turns: 2, models: [{ model: null, tokens: { input: 30, cacheWrite: 2, cacheRead: 300, output: 12 } }] });
  // Stopped before its first answer: unknown, not zero.
  assert.equal(usageOfStream(PAGE), null);
});

test("of claude the last running total counts, with the subagents in it, and not one that a crash left empty", () => {
  const result = (turns: number, output: number): string => JSON.stringify({ type: "result", num_turns: turns, usage: { input_tokens: 1, output_tokens: 1 }, modelUsage: { "claude-opus-5-5": { inputTokens: 4, outputTokens: output, cacheReadInputTokens: 50, cacheCreationInputTokens: 6 } } });
  const crashed = JSON.stringify({ type: "result", is_error: true, num_turns: 0, usage: {}, modelUsage: {} });
  assert.deepEqual(usageOfStream([result(3, 70), result(1, 90), crashed].join("\n")), { turns: 4, models: [{ model: "claude-opus-5-5", tokens: { input: 4, cacheWrite: 6, cacheRead: 50, output: 90 } }] });
});

test("the role of an agent is in the name of its log", () => {
  const names = ["walks-start", "judges-1.1.1", "verifiers-1.1.1", "finishers-1.1.1", "stand-2", "controle-judges-1.1.1-2", "explore-verken", "gate-beelden", "tasks-weeg-taak", "tasks-samenvatting-lees-2", "tasks-samenvoeg-taak", "compare-a", "tasks-1.1.1-beoordeel", "tasks-1.1.1-verifieer", "iets-anders"];
  assert.deepEqual(names.map((name) => roleOfLog(`20270101T100000Z-${name}.log`)), ["walk", "judge", "verifier", "finisher", "stand", "stand", "explorer", "gate", "weigher", "summary", "merger", "compare", "judge", "verifier", "other"]);
});

test("a log is read as it is written, and its task and its answer are not read for numbers", () => {
  const run = tempDir("agent-usage-");
  const log = openAgentLog(join(run, AGENT_LOGS_DIR, "20270101T100000Z-judges-1.1.1.log"), CHOICE, `# opdracht\n${step(999, 999, 0, 0)}`, () => {});
  log.transcript(`${step(1, 2, 0, 3)}\n`, "een fout", 1);
  log.transcript(`${step(10, 20, 0, 30)}\n`, "", 0);
  log.ended({ answer: step(999, 999, 0, 0) });
  const use = useOfLog("20270101T100000Z-judges-1.1.1.log", readFileSync(log.file, "utf8"))!;
  assert.deepEqual([use.role, use.model, use.turns, use.seconds, use.incomplete], ["judge", CHOICE.model, 2, 0, false]);
  assert.deepEqual(usagePerRole([use], startedModel)[0]!.tokens, { input: 11, cacheWrite: 2, cacheRead: 33, output: 22 });
  // Stopped while it ran: no end, and no count of what it used.
  const cut = openAgentLog(join(run, AGENT_LOGS_DIR, "20270101T100000Z-walks-start.log"), CHOICE, "# opdracht", () => {});
  const open = useOfLog("20270101T100000Z-walks-start.log", readFileSync(cut.file, "utf8"))!;
  assert.deepEqual([open.seconds, open.incomplete], [null, true]);
  assert.equal(useOfLog("20270101T100000Z-walks-start.log", "iets anders"), null);
});

test("agents side by side: their time added up, and the time in which one of them ran", () => {
  const use = (startedAt: string, seconds: number) => ({ role: "judge" as const, model: "a/claude-opus-5-5", startedAt, seconds, turns: 1, models: [], incomplete: true });
  const [row] = usagePerRole([use("2027-01-01T10:00:00.000Z", 60), use("2027-01-01T10:00:30.000Z", 60), use("2027-01-01T11:00:00.000Z", 10)], startedModel);
  assert.deepEqual([row!.agents, row!.incomplete, row!.seconds], [3, 3, { added: 130, elapsed: 100 }]);
});

test("a model that never reports a cache has none on the sheet, and not zero", () => {
  const use = (role: "judge" | "walk", model: string, cacheRead: number) => ({ role, model, startedAt: "2027-01-01T10:00:00.000Z", seconds: 1, turns: 1, models: [{ model: null, tokens: { input: 5, cacheWrite: 0, cacheRead, output: 1 } }], incomplete: false });
  const rows = usagePerRole([use("walk", "a/vlam-code-vast", 0), use("walk", "claude-opus-5-5", 0), use("judge", "claude-opus-5-5", 7)], startedModel);
  assert.deepEqual(rows.map(({ role, model, tokens }) => [role, model, tokens.cacheWrite, tokens.cacheRead]), [["walk", "claude-opus-5-5", 0, 0], ["walk", "vlam-code-vast", null, null], ["judge", "claude-opus-5-5", 0, 7]]);
});

test("a model goes on a sheet as its id, without the provider somebody named", () => {
  assert.deepEqual(["voorbeeldstad/vlam-code-vast", "gemeente-2/kimi-k3", "claude-opus-5-5[1m]", "proef/model-van-voorbeeldstad", "opus"].map(startedModel), ["vlam-code-vast", "kimi-k3", "claude-opus-5-5", "other", "other"]);
  // Every model a release was measured on has a name on a sheet.
  const versions = new URL("../../validatie/versies/", import.meta.url);
  for (const file of readdirSync(versions).filter((name) => name.endsWith(".json"))) {
    const { model } = JSON.parse(readFileSync(new URL(file, versions), "utf8")) as { model?: string };
    if (model) assert.notEqual(startedModel(model), "other", `${file}: ${model}`);
  }
});

test("a sheet has the agents as loep kept them, and nothing of what stands in their logs", () => {
  const run = tempDir("agent-usage-sheet-");
  const said = [{ role: "judge", notGiven: 0, models: [{ model: "Claude Sonnet (claude-sonnet-4-5)", agents: 1 }] }, { role: "walk", notGiven: 2, models: [] }];
  writeFileSync(join(run, "evaluation.json"), JSON.stringify({ site: { baseUrl: "https://www.voorbeeldstad.nl/", name: "Gemeente Voorbeeldstad" }, criteria: [{ id: "1.1.1", outcome: "passed" }], judgment: { models: said } }));
  // A run from before the logs: what the agents said, marked as such, and no usage.
  const old = contribute(run, { key: "een-sleutel" }).sheet;
  assert.equal(old.usage, null);
  assert.deepEqual(old.models, ["claude-sonnet-4-5"]);

  const log = openAgentLog(join(run, AGENT_LOGS_DIR, "20270101T100000Z-judges-1.1.1.log"), CHOICE, "# judges 1.1.1\n# opdracht\nBeoordeel https://www.voorbeeldstad.nl/inwoners voor Jan Jansen", () => {});
  log.transcript([PAGE, step(10, 5, 2, 100)].join("\n"), "fout op voorbeeldstad.nl", 0);
  log.ended({ answer: "De site van Voorbeeldstad voldoet" });
  recordRegieUse(run, { model: CHOICE.model, startedAt: "2027-01-01T10:00:00.000Z", seconds: 90, stream: `# een regel\n${PAGE}\n${step(1, 1, 0, 1)}` });
  const { sheet, leaks } = contribute(run, { key: "een-sleutel" });
  assert.deepEqual(leaks, []);
  // The judge said it was another model: what loep started it on counts. Of the walks loep kept nothing.
  assert.deepEqual(sheet.modelsPerRole, [{ role: "lead", model: "vlam-code-vast", agents: 1, from: "harness" }, { role: "judge", model: "vlam-code-vast", agents: 1, from: "harness" }, { role: "walk", model: "notGiven", agents: 2, from: "agents" }]);
  assert.deepEqual(sheet.models, ["vlam-code-vast"]);
  assert.deepEqual(sheet.usage, [
    { role: "lead", model: "vlam-code-vast", agents: 1, incomplete: 0, turns: 1, tokens: { input: 1, cacheWrite: 1, cacheRead: 1, output: 1 }, seconds: { added: 90, elapsed: 90 } },
    { role: "judge", model: "vlam-code-vast", agents: 1, incomplete: 0, turns: 1, tokens: { input: 10, cacheWrite: 1, cacheRead: 100, output: 7 }, seconds: { added: 0, elapsed: 0 } },
  ]);
  assert.doesNotMatch(JSON.stringify(sheet), /voorbeeld|jansen|inwoners|http/i);

  // Words where numbers belong, in a file somebody changed: not copied.
  writeFileSync(join(run, REGIE_USAGE_FILE), `{"role":"Voorbeeldstad","model":"x/voorbeeldstad","startedAt":"2027-01-01T10:00:00.000Z","seconds":"Jan","turns":"Jan","models":[{"model":"voorbeeldstad","tokens":{"input":"voorbeeldstad"}}]}\n{ afgebroken`);
  const changed = contribute(run, { key: "een-sleutel" }).sheet;
  assert.doesNotMatch(JSON.stringify(changed), /voorbeeld|Jan/i);
  assert.equal(changed.usage![0]!.model, "other");
});

test("in a copy of a run only the agents of the copy count, and the file of the regie is outside the seal", () => {
  const run = tempDir("agent-usage-variant-");
  mkdirSync(run, { recursive: true });
  for (const startedAt of ["2027-01-01T10:00:00.000Z", "2027-01-03T10:00:00.000Z"]) recordRegieUse(run, { model: "claude-opus-5-5", startedAt, seconds: 1, stream: "" });
  assert.equal(agentUses(run).length, 2);
  writeFileSync(join(run, "variant.json"), JSON.stringify({ madeAt: "2027-01-02T00:00:00.000Z" }));
  assert.deepEqual(agentUses(run).map((use) => use.startedAt), ["2027-01-03T10:00:00.000Z"]);
  assert.equal(outsideSeal(REGIE_USAGE_FILE), true);
});
