import assert from "node:assert/strict";
import { test } from "node:test";
import type { RoleUsage, UsageRole } from "../src/lib/agent-usage.ts";
import type { RunSheet } from "../src/lib/run-sheet.ts";
import { previousMeasurement, usageRiseNl } from "../src/lib/usage-rise.ts";

/** A sheet of a measurement: per role its agents and its tokens in millions. */
const sheet = (id: string, day: string, roles: Partial<Record<UsageRole, [number, number]>>, more: Partial<RunSheet> = {}): RunSheet =>
  ({
    id, runKind: "testsite", models: ["vlam-code-vast"], criteria: [{ id: "1.1.1", outcome: "passed" }],
    builtIn: { site: "lindewaard", measuredAt: `2026-12-${day}T10:00:00.000Z`, defects: [], findings: { total: 0, outsideKey: null }, withoutCounterpart: null },
    usage: Object.entries(roles).map(([role, [agents, millions]]): RoleUsage => ({ role: role as UsageRole, model: "vlam-code-vast", agents, incomplete: 0, turns: 1, tokens: { input: millions * 1_000_000, cacheWrite: null, cacheRead: null, output: 0 }, seconds: { added: 1, elapsed: 1 } })),
    ...more,
  }) as RunSheet;

// What Lindewaard cost in two measurements of December 2026, in the roles that matter.
const before = sheet("a", "28", { walk: [18, 95], judge: [71, 404], verifier: [60, 218], stand: [10, 1] });
const jump = sheet("b", "29", { walk: [73, 200], judge: [116, 708], verifier: [62, 267], stand: [29, 1] });

test("een meting die veel meer kost dan de vorige op dezelfde site geeft een waarschuwing met de rollen", () => {
  assert.equal(usageRiseNl(jump, [before, jump]), "let op, lindewaard kostte 1176 miljoen tokens, tegen 718 miljoen bij de vorige meting. Veel hoger per rol: rondgang: 73 agents tegen 18, 200 miljoen tokens tegen 95 miljoen; beoordelaar: 116 agents tegen 71, 708 miljoen tokens tegen 404 miljoen");
  // Dearer by no more than measurements differ, and cheaper: nothing to say.
  assert.equal(usageRiseNl(sheet("c", "29", { walk: [19, 110], judge: [75, 440], verifier: [62, 267], stand: [19, 1] }), [before]), null);
  assert.equal(usageRiseNl(before, [jump, before]), null);
  // One role that explodes, in a total that barely moves.
  assert.match(usageRiseNl(sheet("c", "29", { walk: [18, 95], judge: [71, 404], verifier: [60, 218], finisher: [113, 88] }), [before])!, /afmaker: 113 agents tegen 0/);
});

test("vergeleken wordt met de laatste volledige meting van dezelfde site op hetzelfde model", () => {
  const older = sheet("z", "20", { judge: [56, 300] });
  const others = [
    older,
    sheet("site", "28", { judge: [1, 1] }, { builtIn: { ...before.builtIn!, site: "berkenveen" } }),
    sheet("model", "28", { judge: [1, 1] }, { models: ["claude-opus-5-5"] }),
    sheet("trial", "28", { judge: [1, 1] }, { runKind: "trial" }),
    sheet("part", "28", { judge: [1, 1] }, { criteria: [{ id: "1.1.1", outcome: "untested" }] as RunSheet["criteria"] }),
    sheet("none", "28", {}, { usage: null }),
    sheet("later", "30", { judge: [1, 1] }),
  ];
  assert.equal(previousMeasurement(jump, others)?.id, "z");
  assert.equal(usageRiseNl(jump, []), null);
  assert.equal(usageRiseNl({ ...jump, runKind: "audit" }, others), null);
});
