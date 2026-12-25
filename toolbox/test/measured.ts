import assert from "node:assert/strict";
import { isNotMeasured, type NotMeasured } from "../src/lib/not-measured.ts";

/** The value of a field that may say it was not measured; fails with the reason when it does. */
export function measured<T>(value: T): Exclude<T, NotMeasured> {
  if (isNotMeasured(value)) assert.fail(value.reasonNl);
  return value as Exclude<T, NotMeasured>;
}
