import { gateToken } from "../../src/harness/model-gate.ts";

/** Print the token of the gate in the folder given, as a run that starts does: for runs that start at the same moment. */
process.stdout.write(`${gateToken({ ...process.env, LOEP_GATE_DIR: process.argv[2] })}\n`);
