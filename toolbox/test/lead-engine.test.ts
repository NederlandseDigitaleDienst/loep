import assert from "node:assert/strict";
import { test } from "node:test";
import { leadOnly, verdictDifferences } from "../src/instruments/methods/element.ts";
import { groupFindings, type EngineAnswer, type EngineId, type Finding, type RulesRun } from "../src/instruments/methods/rules.ts";
import type { MethodResult } from "../src/instruments/methods.ts";

const engine = (id: EngineId, outcomes: [string, Finding["outcome"]][]): MethodResult<EngineAnswer> => ({
  method: id,
  implementation: id,
  version: "1",
  principle: "rule-engine",
  ms: 0,
  result: {
    rules: { name: { criteria: ["4.1.2"], act: [] } },
    findings: outcomes.map(([where, outcome]) => ({ rule: "name", outcome, where, match: "exact" })),
    counts: { failed: 0, cantTell: 0, passed: 0, inapplicable: 0 },
    matching: { withElement: 0, exact: 0, partial: 0, unmatched: 0 },
  },
}) as MethodResult<EngineAnswer>;
const run = (...methods: MethodResult<EngineAnswer>[]): RulesRun => ({ methods, failed: [], domUnchanged: true, usesLightDark: false, live: { hover: null, focus: null } });

test("an element or criterion that only QualWeb fails is marked as a lead, whether another engine passes it or is silent", () => {
  const grouped = groupFindings(run(engine("axe-core", [["#a", "passed"]]), engine("qualweb", [["#a", "failed"], ["#b", "failed"]])));
  assert.deepEqual(grouped.elements.map((element) => [element.where, element.flag, element.lead]), [["#a", "contradiction", true], ["#b", "alone", true]]);
  assert.equal(grouped.criteria[0]!.lead, true);
});

test("a failure another engine shares, or that another engine gives alone, is no lead", () => {
  const shared = groupFindings(run(engine("axe-core", [["#a", "failed"]]), engine("qualweb", [["#a", "failed"], ["#b", "failed"]])));
  assert.deepEqual(shared.elements.map((element) => [element.where, element.lead]), [["#a", undefined], ["#b", true]]);
  assert.equal(shared.criteria[0]!.lead, undefined);
  assert.equal(groupFindings(run(engine("ibm", [["#a", "failed"]]), engine("qualweb", [["#a", "passed"]]))).elements[0]!.lead, undefined);
});

test("for one element a failure of QualWeb alone contradicts nobody, and one it shares still does", () => {
  const pixels = { id: "pixels", verdict: "passed" as const };
  const qualweb = { id: "qualweb", verdict: "failed" as const };
  assert.equal(leadOnly([pixels, qualweb]), "qualweb");
  assert.deepEqual(verdictDifferences([pixels, qualweb]), []);
  const shared = [pixels, qualweb, { id: "alfa", verdict: "failed" as const }];
  assert.equal(leadOnly(shared), null);
  assert.deepEqual(verdictDifferences(shared), ["failed: qualweb, alfa; passed: pixels"]);
});
