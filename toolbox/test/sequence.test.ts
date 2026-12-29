import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// The order of commands for an evaluation is written down twice: in the procedure of the regie, for the agent
// that runs an evaluation, and in the justfile, for whoever does it by hand. They have to
// say the same thing up to and including the gate; after that the procedure decides per phase.
const ROOT = new URL("../../", import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, ROOT), "utf8");
const upToGate = (commands: string[]): string[] => commands.slice(0, commands.indexOf("gate") + 1);

/** The commands of the steps in the procedure: every line of a code block that starts with `LOEP`, without the layer it sits in. */
function procedureSequence(text: string): string[] {
  return text.split("\n").flatMap((line) => /^\s*LOEP (?:audit |dev )?([a-z-]+)/.exec(line)?.[1] ?? []);
}

/** The commands a task of the justfile runs: every line of its recipe that calls the toolbox. */
function justSequence(text: string, task: string): string[] {
  const lines = text.split("\n");
  const start = lines.findIndex((line) => new RegExp(`^${task}( [^:]*)?:`).test(line));
  assert.notEqual(start, -1, `de justfile heeft geen taak ${task}`);
  const commands: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (!/^\s/.test(line)) break;
    const command = /^\s+[-@]*\{\{cli\}\} (?:audit |dev )?([a-z-]+)/.exec(line)?.[1];
    if (command) commands.push(command);
  }
  return commands;
}

test("the procedure of the regie and the justfile run the same commands in the same order, up to and including the gate", () => {
  const procedure = upToGate(procedureSequence(read("templates/regie.md")));
  const justfile = read("justfile");
  const just = upToGate([...justSequence(justfile, "explore"), ...justSequence(justfile, "sweep")]);
  assert.ok(procedure.includes("gate"), "de procedure van de regie noemt het commando gate niet in een stap");
  assert.ok(just.includes("gate"), "de justfile draait het commando gate niet in explore of sweep");
  assert.ok(procedure.length >= 5, `de procedure van de regie geeft maar ${procedure.length} commando's tot en met de poort`);
  assert.deepEqual(just, procedure, "de reeks commando's in de justfile (taken explore en sweep) wijkt af van de stappen in de procedure van de regie");
});

test("the reading of both files finds the commands, also behind a dash or an at sign", () => {
  assert.deepEqual(procedureSequence("tekst met `LOEP inventory` erin\n   LOEP sample --run RUN\n   LOEP check-site --run RUN\n"), ["sample", "check-site"]);
  assert.deepEqual(justSequence("a run:\n    {{cli}} collect --run {{run}}\n    -{{cli}} gate --run {{run}}\n    @echo klaar\n\nb:\n    {{cli}} tasks\n", "a"), ["collect", "gate"]);
});
