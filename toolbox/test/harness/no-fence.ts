/**
 * For a test whose agent is a script that writes down what it was given: it does that anywhere on the disk, which
 * the fence is there to stop. The fence itself is tested in fence.test.ts. The first import of a test, because
 * some set the environment of the agents as they load.
 */
process.env["LOEP_AGENT_FENCE"] = "off";
