import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, test } from "node:test";
import { sweepAtOnce } from "../src/lib/atonce.ts";
import { writeManifest } from "../src/lib/manifest.ts";
import { parseNavigationDelay, recordNavigationDelay, runNavigationDelayMs, runPace, runSlowedBy429, setSlowAfter429MsForFixture, SLOW_AFTER_429_MS, SLOWED_FILE, slowRunAfter429, slowedAfter429Nl } from "../src/lib/pace.ts";
import { DEFAULT_DAEMON_LIMITS } from "../src/session/safety.ts";

const newRun = (): string => mkdtempSync(join(tmpdir(), "loep-pace-"));

describe("a navigation delay for the whole run (#424)", () => {
  test("--navigation-delay is seconds, given back as milliseconds", () => {
    assert.equal(parseNavigationDelay("3"), 3000);
    assert.equal(parseNavigationDelay("2.5"), 2500);
    assert.equal(parseNavigationDelay("0"), 0);
    for (const wrong of ["", "-1", "drie", "601"]) assert.throws(() => parseNavigationDelay(wrong), /--navigation-delay/);
  });

  test("a run without the setting keeps the default pace", () => {
    const run = newRun();
    assert.equal(runNavigationDelayMs(run), null);
    assert.deepEqual(runPace(run), {});
    const settings = sweepAtOnce(run);
    assert.equal(settings.navigationDelayMs, DEFAULT_DAEMON_LIMITS.navigationDelayMs);
    assert.equal(settings.paced, undefined);
  });

  test("the setting is kept in the manifest, survives the next step and is taken away by an inventory without it", async () => {
    const run = newRun();
    await writeManifest(run, { command: "inventory" });
    await recordNavigationDelay(run, 4000);
    await writeManifest(run, { command: "explore" });
    assert.equal(runNavigationDelayMs(run), 4000);
    assert.deepEqual(runPace(run), { navigationDelayMs: 4000 });
    await recordNavigationDelay(run, null);
    assert.equal(runNavigationDelayMs(run), null);
    assert.equal("navigationDelayMs" in JSON.parse(readFileSync(join(run, "manifest.json"), "utf8")), false);
  });

  test("the sweep takes the run's delay, also over a shorter one of a session process, so that even one page at a time is spaced", async () => {
    const run = newRun();
    await recordNavigationDelay(run, 3000);
    assert.deepEqual({ delay: sweepAtOnce(run).navigationDelayMs, paced: sweepAtOnce(run).paced }, { delay: 3000, paced: true });
    mkdirSync(join(run, "observations", "verken"), { recursive: true });
    writeFileSync(join(run, "observations", "verken", "session.json"), JSON.stringify({ session: "verken", startedAt: "2026-10-16T10:00:00.000Z", limits: { maxSessions: 4, navigationDelayMs: 1000 } }));
    assert.equal(sweepAtOnce(run).navigationDelayMs, 3000);
    writeFileSync(join(run, "observations", "verken", "session.json"), JSON.stringify({ session: "verken", startedAt: "2026-10-16T10:00:00.000Z", limits: { maxSessions: 4, navigationDelayMs: 5000 } }));
    assert.equal(sweepAtOnce(run).navigationDelayMs, 5000, "a slower session process stays slower");

  });
});

describe("a 429 makes the run go slower for the rest of it (#749)", () => {
  test("the pace doubles and is at least five seconds, and the run and the sweep keep it", async () => {
    const run = newRun();
    await recordNavigationDelay(run, 2000);
    const at = new Date(2026, 10, 28, 19, 53).getTime();
    assert.equal(slowRunAfter429(run, "https://www.example.nl", at), SLOW_AFTER_429_MS);
    assert.deepEqual(runSlowedBy429(run), { at: new Date(at).toISOString(), origin: "https://www.example.nl", delayMs: SLOW_AFTER_429_MS });
    assert.equal(runNavigationDelayMs(run), SLOW_AFTER_429_MS, "the pace the site asked for wins over the one the run was given");
    assert.deepEqual(runPace(run), { navigationDelayMs: SLOW_AFTER_429_MS });
    assert.deepEqual({ delay: sweepAtOnce(run).navigationDelayMs, paced: sweepAtOnce(run).paced }, { delay: SLOW_AFTER_429_MS, paced: true }, "even one page at a time is spaced");
    // The next step keeps it: it belongs to the run, not to the step that got the 429.
    await writeManifest(run, { command: "collect" });
    assert.equal(runSlowedBy429(run)?.delayMs, SLOW_AFTER_429_MS);
  });

  test("twice the pace the run had, and a later 429 does not double it again", async () => {
    const run = newRun();
    await recordNavigationDelay(run, 3000);
    assert.equal(slowRunAfter429(run, "https://www.example.nl"), 6000);
    assert.equal(slowRunAfter429(run, "https://www.example.nl"), null, "the first 429 decides the pace of the run");
    assert.equal(runNavigationDelayMs(run), 6000);
  });

  test("only the regression check lowers the least pace, for its fixture, and it can put it back (#927)", async () => {
    try {
      setSlowAfter429MsForFixture(2000);
      assert.equal(slowRunAfter429(newRun(), "http://127.0.0.1:4710"), 2000);
      const paced = newRun();
      await recordNavigationDelay(paced, 3000);
      assert.equal(slowRunAfter429(paced, "http://127.0.0.1:4710"), 6000, "the pace still doubles");
    } finally {
      setSlowAfter429MsForFixture(null);
    }
    assert.equal(slowRunAfter429(newRun(), "https://www.example.nl"), SLOW_AFTER_429_MS);
  });

  test("no command, session or daemon lowers the least pace: only the regression check calls the setter (#927)", () => {
    // The setter lives in this process only, with no flag or environment variable behind it. A measurement of a site
    // runs src/ (the commands, the sessions and their daemon, the harness); none of it may call it or load the check.
    const toolbox = join(dirname(fileURLToPath(import.meta.url)), "..");
    const sources = ["src", "scripts"].flatMap((dir) =>
      readdirSync(join(toolbox, dir), { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
        .map((entry) => relative(toolbox, join(entry.parentPath, entry.name))),
    );
    const calling = sources.filter((file) => file !== join("src", "lib", "pace.ts") && readFileSync(join(toolbox, file), "utf8").includes("setSlowAfter429MsForFixture"));
    assert.deepEqual(calling, [join("scripts", "sweep-check.ts")]);
    const loadingTheCheck = sources.filter((file) => file.startsWith("src") && /scripts\/sweep-check/.test(readFileSync(join(toolbox, file), "utf8")));
    assert.deepEqual(loadingTheCheck, []);
    assert.doesNotMatch(readFileSync(join(toolbox, "src", "lib", "pace.ts"), "utf8"), /process\.env/, "no environment variable sets the pace after a 429");
  });

  test("the mark is a file of its own, so a run without a manifest takes it too", () => {
    const run = newRun();
    assert.equal(slowRunAfter429(run, "https://www.example.nl"), SLOW_AFTER_429_MS);
    assert.equal(runSlowedBy429(run)?.delayMs, SLOW_AFTER_429_MS);
    assert.equal(runNavigationDelayMs(run), SLOW_AFTER_429_MS);
  });

  test("a run that cannot take the mark still goes slower in this process", () => {
    const run = newRun();
    // A directory where the mark belongs: the run stays writable, but the mark cannot be written.
    mkdirSync(join(run, SLOWED_FILE));
    assert.equal(slowRunAfter429(run, "https://www.example.nl"), SLOW_AFTER_429_MS, "the pace is computed, whether or not it was written");
    assert.equal(runSlowedBy429(run), null);
  });

  test("a fresh inventory in the same folder starts without the 429 of the run before it", async () => {
    const run = newRun();
    await recordNavigationDelay(run, 2000);
    slowRunAfter429(run, "https://www.example.nl", new Date(2026, 10, 28, 19, 53).getTime());
    // Inventorying into the same --out with its own pace is a fresh start: the old mark does not win over it.
    await recordNavigationDelay(run, 30000);
    assert.equal(runSlowedBy429(run), null);
    assert.equal(runNavigationDelayMs(run), 30000);
    assert.equal(slowedAfter429Nl(run), null);
  });

  test("the report says the site asked for less traffic and how the run went on", async () => {
    const run = newRun();
    await recordNavigationDelay(run, 1000);
    assert.equal(slowedAfter429Nl(run), null, "a run at its own pace says nothing");
    slowRunAfter429(run, "https://www.example.nl", new Date(2026, 10, 28, 19, 53).getTime());
    assert.equal(slowedAfter429Nl(run), "De site vroeg om minder verkeer: na een 429 op 2026-11-28 om 19:53 ging het onderzoek met 5 seconden tussen twee navigaties verder.");
  });
});
