import assert from "node:assert/strict";
import { test } from "node:test";
import { loadAllProcedures } from "../src/lib/procedures.ts";
import { fill, fitLines, MAX_LINE, readTemplate } from "../src/lib/templates.ts";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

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

test("the task of the gate and of the explorer fill in as every task does: a sheet line of 2.600 characters reaches the agent whole", () => {
  const components = `Onderdelen van dit paginatype volgens het sitemodel: ${Array.from({ length: 60 }, (_, index) => `menu ${index + 1} met een uitklapper en een zoekveld`).join("; ")}.`;
  assert.ok(components.length >= 2_600, String(components.length));
  for (const role of ["poort", "verken"]) {
    const template = readTemplate(role);
    const values = Object.fromEntries([...template.matchAll(/\{\{(\w+)\}\}/g)].map(([, key]) => [key!, key === "sheets" || key === "context" ? components : "x"]));
    const text = fill(template, values);
    for (const line of text.split("\n")) assert.ok(line.length <= MAX_LINE, `${role}: ${line.length}`);
    assert.ok(text.replace(/\s+/g, " ").includes(components.slice(-200).replace(/\s+/g, " ")), `${role}: the end of the line is still there`);
  }
  // One fill for every task: a command with a fill of its own would skip fitLines.
  const commands = new URL("../src/commands/", import.meta.url).pathname;
  const own = readdirSync(commands).filter((file) => file.endsWith(".ts") && /\nfunction fill\(|\nconst fill = /.test(readFileSync(join(commands, file), "utf8")));
  assert.deepEqual(own, []);
});
