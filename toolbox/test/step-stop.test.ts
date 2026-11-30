import assert from "node:assert/strict";
import { test } from "node:test";
import { launchBrowser } from "../src/browser/session.ts";
import { StepStop, withinTime } from "../src/instruments/limit.ts";

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

test("a step that runs out of time closes what it opened, once (#723)", async () => {
  const closed: string[] = [];
  const stop = new StepStop();
  stop.watch({ close: async () => void closed.push("page") });
  assert.deepEqual([...closed], [], "nothing is closed while the step runs");
  await stop.stop();
  assert.deepEqual([...closed], ["page"]);
  await stop.stop();
  assert.deepEqual([...closed], ["page"], "a second stop closes nothing again");
  // What the step opens after it stopped is closed at once: nothing of it reaches the site.
  stop.watch({ close: async () => void closed.push("late") });
  assert.deepEqual([...closed], ["page", "late"]);
});

test("work that would send after its step ran out finds its page closed (#723)", async () => {
  // The work of a probe goes on after the limit, as the form probe that is still filling fields does.
  const sent: string[] = [];
  let closed = false;
  const stop = new StepStop();
  stop.watch({ close: async () => void (closed = true) });
  const outcome = await withinTime(10, async () => {
    await sleep(50);
    if (!closed) sent.push("formulier");
    return "verstuurd";
  }, stop);
  assert.equal(outcome.ok, false);
  assert.match((outcome as { reason: string }).reason, /geen antwoord binnen 0\.01 seconden/);
  await sleep(100);
  assert.deepEqual([...sent], [], "what the probe was about to send never left");
});

test("a page of the browser that a step follows is closed when the step stops", async (context) => {
  let browser: Awaited<ReturnType<typeof launchBrowser>>;
  try {
    browser = await launchBrowser();
  } catch (error) {
    if (/Executable doesn't exist|browserType.launch/.test((error as Error).message)) return context.skip("no browser available");
    throw error;
  }
  try {
    const page = await browser.newPage();
    assert.equal(page.isClosed(), false);
    const stop = new StepStop();
    stop.watch(page);
    await stop.stop();
    assert.equal(page.isClosed(), true);
  } finally {
    await browser.close();
  }
});
