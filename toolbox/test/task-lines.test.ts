import assert from "node:assert/strict";
import { test } from "node:test";
import { fill } from "../src/commands/instrument-tasks.ts";
import { loadAllProcedures } from "../src/lib/procedures.ts";
import { fitLines, MAX_LINE, readTemplate } from "../src/lib/templates.ts";

/** What OpenCode and Claude Code show of one line of a file an agent reads: the rest is cut off. */
const READ_LINE = 2000;

test("a long line goes on in a line of the same list item, and nothing of it is lost", () => {
  const sentence = "Dit is een zin over een regel van de controle, met `code. die niet breekt` erin. ";
  const line = `   - **N6. Een stap.** ${sentence.repeat(60)}`;
  const lines = fitLines(line).split("\n");
  assert.ok(lines.length > 1);
  for (const part of lines) assert.ok(part.length <= MAX_LINE);
  for (const part of lines.slice(1)) assert.match(part, /^ {5}\S/, "indented like the text of the list item");
  assert.equal(lines.map((part) => part.trim()).join(" "), line.trim(), "every word is still there, in order");
  for (const part of lines) assert.equal((part.match(/`/g) ?? []).length % 2, 0, "no break inside code between backticks");
  assert.equal(fitLines(`| ${"x ".repeat(1200)}|`), `| ${"x ".repeat(1200)}|`, "a row of a table stays as it is");
  assert.equal(fitLines("```\n" + "y ".repeat(1200) + "\n```"), "```\n" + "y ".repeat(1200) + "\n```", "nor does code");
});

test("every line of every task reaches the agent whole, with every procedure in it", () => {
  const { procedures } = loadAllProcedures();
  assert.ok(procedures.length > 50);
  for (const role of ["rondgang", "beoordeel", "verifieer", "afmaak", "verken", "natoets"]) {
    const template = readTemplate(role);
    const values = Object.fromEntries([...template.matchAll(/\{\{(\w+)\}\}/g)].map(([, key]) => [key!, "x"]));
    for (const procedure of "procedure" in values ? procedures : procedures.slice(0, 1)) {
      const text = fill(template, { ...values, ...("procedure" in values ? { procedure: procedure.body } : {}) });
      for (const [position, line] of text.split("\n").entries()) assert.ok(line.length < READ_LINE, `${role} with ${procedure.id}, line ${position + 1}: ${line.length} characters, ${line.slice(0, 60)}`);
    }
  }
});
