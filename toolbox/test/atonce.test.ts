import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { retryOnce } from "../src/browser/session.ts";
import { recountRecognised, type PictureReport } from "../src/instruments/pictures.ts";
import { Crowd, inOrder, Slots, sweepAtOnce, Turns } from "../src/lib/atonce.ts";
import { DEFAULT_DAEMON_LIMITS } from "../src/session/safety.ts";
import { tempDir } from "./temp-dir.ts";

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("pieces of work at the same time, committed in order", () => {
  test("results and commits come in the order of the indexes, whichever is ready first", async () => {
    const started: number[] = [];
    const committed: number[] = [];
    let running = 0;
    let most = 0;
    const results = await inOrder(
      8,
      3,
      async (index) => {
        started.push(index);
        running++;
        most = Math.max(most, running);
        // The later ones are ready first.
        await pause((8 - index) * 5);
        running--;
        return index * 10;
      },
      (index, value) => {
        assert.equal(value, index * 10);
        committed.push(index);
      },
    );
    assert.deepEqual(results, [0, 10, 20, 30, 40, 50, 60, 70]);
    assert.deepEqual(committed, [0, 1, 2, 3, 4, 5, 6, 7]);
    assert.equal(most, 3, "never more than three at the same time");
  });

  test("one at a time is a plain loop: each commit comes before the next piece starts", async () => {
    const events: string[] = [];
    await inOrder(
      3,
      1,
      async (index) => {
        events.push(`work ${index}`);
        await pause(1);
        return index;
      },
      async (index) => {
        await pause(1);
        events.push(`commit ${index}`);
      },
    );
    assert.deepEqual(events, ["work 0", "commit 0", "work 1", "commit 1", "work 2", "commit 2"]);
  });

  test("after a failure nothing new starts, what came before is committed and the first failure is thrown", async () => {
    const started: number[] = [];
    const committed: number[] = [];
    await assert.rejects(
      inOrder(
        10,
        2,
        async (index) => {
          started.push(index);
          await pause(index === 2 ? 20 : 2);
          if (index === 3) throw new Error("drie");
          if (index === 2) throw new Error("twee");
          return index;
        },
        (index) => void committed.push(index),
      ),
      /twee/,
    );
    assert.deepEqual(committed, [0, 1], "nothing after the first failure in order is committed");
    assert.ok(Math.max(...started) < 6, `no new work after the failure (${started.join(", ")})`);
  });
});

describe("browsers shared by groups, and pages that choose in turn", () => {
  test("never more slots in use than there are, and whoever asked first gets the next one", async () => {
    const slots = new Slots(2);
    const started: string[] = [];
    let running = 0;
    let most = 0;
    const work = (name: string, ms: number) => () =>
      slots.run(async () => {
        started.push(name);
        running++;
        most = Math.max(most, running);
        await pause(ms);
        running--;
        return name;
      });
    // Two groups that ask in turn, the one with long pieces of work and the other with short ones.
    const results = await Promise.all([work("a1", 20)(), work("b1", 2)(), work("a2", 20)(), work("b2", 2)(), work("b3", 2)()]);
    assert.deepEqual(results, ["a1", "b1", "a2", "b2", "b3"]);
    assert.deepEqual(started, ["a1", "b1", "a2", "b2", "b3"], "in the order they asked");
    assert.equal(most, 2);
    // A failure gives the slot back.
    await assert.rejects(slots.run(async () => Promise.reject(new Error("weg"))), /weg/);
    assert.equal(await Promise.all([slots.run(async () => 1), slots.run(async () => 2)]).then((all) => all.length), 2);
  });

  test("pages that choose from one limit at their turn choose what they choose one after the other, whichever loads first", async () => {
    // Each page has kinds of control; a kind is tried once, and at most five are tried in all.
    const pages = [["a", "b", "c"], ["b", "d"], ["e", "a", "f"], ["g", "h"], ["d", "i"]];
    const choose = (seen: Set<string>, kinds: string[]): string[] =>
      kinds.filter((kind) => {
        if (seen.has(kind) || seen.size >= 5) return false;
        seen.add(kind);
        return true;
      });
    const seenAlone = new Set<string>();
    const alone = pages.map((kinds) => choose(seenAlone, kinds));

    for (const atOnce of [1, 3, 5]) {
      const slots = new Slots(atOnce);
      const turns = new Turns(pages.length);
      const seen = new Set<string>();
      const order: string[] = [];
      const chosen = await inOrder(pages.length, atOnce, (index) =>
        slots.run(async () => {
          try {
            // The later pages load first; page 3 does not load at all.
            await pause((pages.length - index) * 4);
            if (index === 3) return [];
            await turns.turn(index);
            const mine = choose(seen, pages[index]!);
            turns.done(index);
            await pause(index * 3);
            order.push(`tried ${index}`);
            return mine;
          } finally {
            turns.done(index);
          }
        }),
      );
      assert.deepEqual(chosen, alone.map((kinds, index) => (index === 3 ? [] : kinds)), `${atOnce} at once`);
      if (atOnce === 1) assert.deepEqual(order, ["tried 0", "tried 1", "tried 2", "tried 4"]);
    }
    assert.deepEqual(alone, [["a", "b", "c"], ["d"], ["e"], [], []], "the limit runs out on the third page");
  });
});

describe("a second try alone", () => {
  test("waits until the work that runs together has ended, and no new work starts together until it is done", async () => {
    const crowd = new Crowd();
    const events: string[] = [];
    const together = (name: string, ms: number) =>
      crowd.together(async () => {
        events.push(`start ${name}`);
        await pause(ms);
        events.push(`end ${name}`);
      });
    const first = together("a", 30);
    const second = together("b", 10);
    await pause(1);
    const alone = crowd.alone(async () => {
      events.push("start alone");
      await pause(10);
      events.push("end alone");
    });
    // Asked for after the second try: it waits for it, also when the work it would join is still running.
    await pause(1);
    const later = together("c", 1);
    await Promise.all([first, second, alone, later]);
    assert.deepEqual(events, ["start a", "start b", "end b", "end a", "start alone", "end alone", "start c", "end c"]);
  });

  test("two second tries run one after the other, and a failure frees the crowd", async () => {
    const crowd = new Crowd();
    let running = 0;
    let most = 0;
    const alone = (fail: boolean) =>
      crowd.alone(async () => {
        running++;
        most = Math.max(most, running);
        await pause(5);
        running--;
        if (fail) throw new Error("tweede poging mislukt");
      });
    await Promise.all([assert.rejects(alone(true), /tweede poging mislukt/), alone(false)]);
    assert.equal(most, 1);
    assert.equal(await crowd.together(async () => 7), 7);
  });

  test("retryOnce tries again alone, and only after a failure", async () => {
    const crowd = new Crowd();
    const events: string[] = [];
    let tries = 0;
    const page = retryOnce(
      "pagina",
      async () => {
        tries++;
        events.push(`try ${tries}`);
        if (tries === 1) throw new Error("page.evaluate: Target crashed");
        return "gemeten";
      },
      crowd,
    );
    const other = crowd.together(async () => {
      await pause(20);
      events.push("other page done");
    });
    assert.equal(await page, "gemeten");
    await other;
    assert.deepEqual(events, ["try 1", "other page done", "try 2"]);
    assert.equal(await retryOnce("pagina", async () => "meteen", crowd), "meteen");
  });
});

describe("how many at once a run allows", () => {
  const runWith = (limits: Record<string, number> | null): string => {
    const run = tempDir("loep-atonce-");
    if (limits) {
      mkdirSync(join(run, "observations", "verken"), { recursive: true });
      writeFileSync(join(run, "observations", "verken", "session.json"), JSON.stringify({ session: "verken", startedAt: "2026-10-16T10:00:00.000Z", limits }));
    }
    return run;
  };

  test("without a session the default of the session process holds, without a number three go at once, and more is lowered with a reason", () => {
    const run = runWith(null);
    assert.deepEqual(sweepAtOnce(run), { atOnce: 3, limit: DEFAULT_DAEMON_LIMITS.maxSessions, limitSource: "default", navigationDelayMs: DEFAULT_DAEMON_LIMITS.navigationDelayMs, noteNl: null });
    const lowered = sweepAtOnce(run, 9);
    assert.equal(lowered.atOnce, DEFAULT_DAEMON_LIMITS.maxSessions);
    assert.match(lowered.noteNl!, /--at-once 9 is meer dan de 4 sessies .* --max-sessions/);
    assert.equal(sweepAtOnce(run, 1).atOnce, 1, "one page after the other when asked");
    assert.throws(() => sweepAtOnce(run, 0), /geheel aantal/);
    const single = runWith({ maxSessions: 1, navigationDelayMs: 1000 });
    assert.deepEqual([sweepAtOnce(single).atOnce, sweepAtOnce(single).noteNl], [1, null], "never more than the run allows, and nothing to say about a number nobody gave");
  });

  test("with a session the limit and the time between navigations are those of its session process", () => {
    const run = runWith({ maxSessions: 8, navigationDelayMs: 1500 });
    assert.deepEqual(sweepAtOnce(run, 6), { atOnce: 6, limit: 8, limitSource: "session", navigationDelayMs: 1500, noteNl: null });
    assert.equal(sweepAtOnce(run, 12).atOnce, 8);
  });
});

test("a picture counts as read on the first page that has it, also when a later page read it first", () => {
  const read = (sha256: string): PictureReport["pictures"][number] => ({ kind: "img", tag: "img", where: "img", region: null, src: null, alt: null, ownText: "", box: { x: 0, y: 0, width: 50, height: 50 }, sha256, crop: null, ocr: { hasText: false, text: "", words: 0, confidence: 0 } });
  // Measured at the same time: the second page read "b" before the first page got to it.
  const first: PictureReport = { pictures: [read("a"), read("b")], recognised: 1 };
  const second: PictureReport = { pictures: [read("b"), read("c"), { ...read("d"), ocr: { notReadNl: "tekstherkenning gaf geen antwoord" } }], recognised: 2 };
  const seen = new Set<string>(["c"]);
  assert.deepEqual(recountRecognised([first, second], seen), [0, 1]);
  assert.deepEqual([first.recognised, second.recognised], [2, 0], "c was read on a page before; d could not be read");
  assert.deepEqual([...seen].sort(), ["a", "b", "c", "d"]);
  // In the order of one page after the other the counts were right already: nothing changes.
  assert.deepEqual(recountRecognised([{ pictures: [read("e")], recognised: 1 }], seen), []);
});
