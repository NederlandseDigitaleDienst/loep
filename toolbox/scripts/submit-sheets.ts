#!/usr/bin/env node
/**
 * Send the sheets of our own measurements to the collection (src/harness/submit-sheets.ts).
 *
 *   node scripts/submit-sheets.ts --run <run> | --under <folder> [--collection <clone>]
 *
 * --collection  a clone of the collection; default the one in the folder of the meting
 */
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { metingCollection } from "../src/harness/meting.ts";
import { submitSheets, submittedNl } from "../src/harness/submit-sheets.ts";

const { values } = parseArgs({ options: { run: { type: "string" }, under: { type: "string" }, collection: { type: "string" } } });
const collection = values.collection === undefined ? metingCollection() : resolve(values.collection);
if (collection === null) throw new Error("geen kloon van de verzameling gevonden: geef --collection <map>, of zet er een in de map van de meting");
process.stdout.write(`${submittedNl(submitSheets({ collection, run: values.run, under: values.under }))}\n`);
