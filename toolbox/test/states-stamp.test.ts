import assert from "node:assert/strict";
import { test } from "node:test";
import { stampWrites } from "../src/commands/states.ts";
import { decideWrites } from "../src/lib/writes.ts";

test("the units of states are kept only for a run that may send to the same origins", () => {
  const permission = decideWrites("http://127.0.0.1:8080/", { allowWrites: true })!;
  assert.deepEqual(stampWrites(permission), ["http://127.0.0.1:8080"]);
  assert.deepEqual(stampWrites(null), []);
});
