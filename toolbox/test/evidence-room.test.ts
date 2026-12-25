import assert from "node:assert/strict";
import { existsSync, linkSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { PNG } from "pngjs";
import { SyntaxKind, type Node } from "typescript/unstable/ast";
import { inSources } from "../scripts/source-files.ts";
import { seal, checkSeal } from "../src/commands/verify.ts";
import { sha256, writeFileAtomic } from "../src/lib/canonical.ts";
import { EvidenceRoom, mayShare, packedTight, roomNl } from "../src/lib/evidence-room.ts";
import { packRun, unpackRun } from "../src/lib/pack.ts";
import { tempDir } from "./temp-dir.ts";

/** A picture as the browser writes one: flat areas with some text-like noise, packed at a middle level. */
function picture(seed: number, width = 320, height = 200): Buffer {
  const png = new PNG({ width, height });
  for (let i = 0; i < width * height; i++) {
    const x = i % width;
    const y = Math.floor(i / width);
    const ink = y % 20 < 10 && (x * 7 + y * 13 * seed) % 11 < 3 ? (x * seed) % 200 : 255;
    png.data.set([ink, ink, y < 30 ? 160 : ink, 255], i * 4);
  }
  return PNG.sync.write(png, { colorType: 2, deflateLevel: 3 });
}

const put = (run: string, name: string, bytes: Uint8Array | string): string => {
  mkdirSync(dirname(join(run, name)), { recursive: true });
  writeFileSync(join(run, name), bytes);
  return join(run, name);
};
const ino = (path: string): number => statSync(path).ino;
const pixels = (bytes: Buffer): string => sha256(PNG.sync.read(bytes).data);
const leftovers = (run: string): string[] => (readdirSync(run, { recursive: true }) as string[]).filter((name) => name.endsWith(".tmp"));

async function smaller(run: string, ...dirs: string[]): Promise<EvidenceRoom["report"]> {
  const room = new EvidenceRoom(run);
  for (const dir of dirs) room.later(join(run, dir));
  return room.done();
}

test("a picture gets smaller and keeps every pixel, and the same picture under two names is one file", async () => {
  const run = tempDir("loep-room-");
  const raw = picture(3);
  const light = put(run, "pages/p1/screenshot-light.png", raw);
  const dark = put(run, "pages/p1/screenshot-dark.png", raw);
  const elsewhere = put(run, "pages/p2/probes/focus/001.png", raw);
  const other = put(run, "pages/p2/screenshot-light.png", picture(5));
  const report = await smaller(run, "pages/p1", "pages/p2");
  assert.ok(statSync(light).size < raw.length, `${statSync(light).size} < ${raw.length}`);
  for (const path of [light, dark, elsewhere]) assert.equal(pixels(readFileSync(path)), pixels(raw), path);
  assert.equal(ino(light), ino(dark));
  assert.equal(ino(light), ino(elsewhere));
  assert.notEqual(ino(light), ino(other));
  assert.deepEqual([report.files, report.shared, report.repacked, report.failed], [4, 2, 2, 0]);
  assert.equal(raw.length > 0 && packedTight(raw), false);
  assert.equal(packedTight(readFileSync(light)), true);
  assert.deepEqual(leftovers(run), []);
  assert.match(roomNl(report)!, /minder op schijf \(2 bestanden gelijk aan een ander, 2 beelden zonder verlies kleiner\)/);
});

test("a second step finds nothing to do, and shares with what an earlier step left", async () => {
  const run = tempDir("loep-room-");
  // Two pairs that already have two names each, and one new file: all become one file, whatever the order.
  put(run, "pages/a/x.json", "{}\n");
  put(run, "site-states/s/x.json", "{}\n");
  linkSync(join(run, "site-states/s/x.json"), join(run, "pages/a/y.json"));
  put(run, "site-states/t/x.json", "{}\n");
  put(run, "pages/a/screenshot-light.png", picture(3));
  await smaller(run, "pages", "site-states");
  const all = ["pages/a/x.json", "pages/a/y.json", "site-states/s/x.json", "site-states/t/x.json"].map((name) => ino(join(run, name)));
  assert.equal(new Set(all).size, 1, all.join(" "));
  const again = await smaller(run, "pages", "site-states");
  assert.deepEqual([again.shared, again.repacked, again.failed], [0, 0, 0]);
  assert.equal(roomNl(again), null);
  const later = put(run, "states/form.png", picture(3));
  await smaller(run, "states");
  assert.equal(ino(later), ino(join(run, "pages/a/screenshot-light.png")));
});

test("stamps, cut out pictures named after their bytes, and folders an agent writes in stay as they are", async () => {
  const run = tempDir("loep-room-");
  const raw = picture(3);
  const crop = put(run, `pages/p1/probes/pictures/${sha256(raw).slice(0, 16)}.png`, raw);
  const same = put(run, `pages/p2/probes/pictures/${sha256(raw).slice(0, 16)}.png`, raw);
  const one = put(run, "pages/p1/sweep.stamp.json", "{}\n");
  const two = put(run, "pages/p2/sweep.stamp.json", "{}\n");
  await smaller(run, "pages");
  assert.deepEqual(readFileSync(crop), raw, "the name says which bytes it holds");
  assert.equal(ino(crop), ino(same));
  assert.notEqual(ino(one), ino(two), "standsUnder reads the time of each stamp");
  for (const dir of ["gate", "werk/b-1", "verdicts/1.1.1", "observations/a", "rondgang"]) {
    assert.throws(() => new EvidenceRoom(run).later(join(run, dir)));
    assert.equal(mayShare(join(dir, "x.png")), false, dir);
  }
});

test("a file that is written anew keeps its other name as it was, and wins from the work on its earlier bytes", async () => {
  const run = tempDir("loep-room-");
  const light = put(run, "pages/p1/screenshot-light.png", picture(3));
  const dark = put(run, "pages/p1/screenshot-dark.png", picture(3));
  await smaller(run, "pages");
  await writeFileAtomic(dark, picture(7));
  assert.equal(pixels(readFileSync(light)), pixels(picture(3)));
  // The page is measured again while its earlier picture is being packed.
  const room = new EvidenceRoom(run, async (png) => {
    await writeFileAtomic(dark, picture(9));
    return png.subarray(0, png.length - 1);
  });
  room.later(join(run, "pages"));
  await room.done();
  assert.deepEqual(readFileSync(dark), picture(9));
  assert.deepEqual(leftovers(run), []);
});

test("what fails leaves the file as it was and does not stop the sweep", async () => {
  const run = tempDir("loep-room-");
  const broken = put(run, "pages/p1/half.png", picture(3).subarray(0, 300));
  const good = put(run, "pages/p1/z.png", picture(5));
  const stale = put(run, "pages/p1/z.png.abcd1234.ruimte.tmp", "half");
  const report = await smaller(run, "pages", "states");
  assert.equal(report.failed, 1);
  assert.match(roomNl(report)!, /1 keer lukte dat niet/);
  assert.deepEqual(readFileSync(broken), picture(3).subarray(0, 300));
  assert.ok(statSync(good).size < picture(5).length);
  assert.equal(existsSync(stale), false);
});

test("the seal, the archive and unpacking hold for a file with two names, and it has two names again after unpacking", async () => {
  const run = tempDir("loep-room-");
  put(run, "manifest.json", JSON.stringify({ steps: [] }));
  const raw = picture(3);
  const light = put(run, "pages/p1/screenshot-light.png", raw);
  const dark = put(run, "pages/p1/screenshot-dark.png", raw);
  const looked = put(run, "observations/a/0001.png", raw);
  await smaller(run, "pages");
  writeFileSync(looked, readFileSync(light));
  await seal(run);
  const size = statSync(light).size;
  const record = await packRun(run);
  assert.equal(record.files, 3);
  assert.equal(record.rawBytes, 2 * size, "one file for the page, one for the observation");
  assert.equal((await checkSeal(run))?.problems.length, 0);
  assert.throws(() => unpackRun(run, () => 2 * size - 1), /niet genoeg schijfruimte/);
  assert.equal(unpackRun(run, () => 2 * size).files, 3);
  assert.equal(ino(light), ino(dark));
  assert.notEqual(ino(light), ino(looked), "an observation is a file of its own");
  assert.equal((await checkSeal(run))?.problems.length, 0);
  assert.deepEqual(leftovers(run), []);
});

/**
 * Where a picture may still be written over: a folder of its own, outside what `mayShare` says. Everywhere else a
 * picture goes through `pictureFile`, `wholePageScreenshot` or `regionScreenshot`, which replace the file.
 */
const WRITES_OVER: Record<string, string> = {
  "src/session/commands.ts": "the pictures of an observation, each under a number of its own",
  "src/commands/watch-session.ts": "the looks of the watch on the session, outside the folders of the sweep",
};

test("no picture of the sweep is written over the file that is there", () => {
  type Call = Node & { expression?: Node & { name?: Node }; arguments?: Node[] };
  const found = inSources((source, file) => {
    const places: { file: string; text: string }[] = [];
    const visit = (node: Node): void => {
      const call = node as Call;
      if (node.kind === SyntaxKind.CallExpression && call.expression!.name?.getText(source) === "screenshot" && /\bpath\b\s*[:,}]/.test((call.arguments ?? []).map((argument) => argument.getText(source)).join(" "))) places.push({ file, text: node.getText(source).slice(0, 120) });
      node.forEachChild(visit);
    };
    visit(source);
    return places;
  });
  assert.deepEqual(found.filter((place) => !(place.file in WRITES_OVER)), []);
  assert.deepEqual(Object.keys(WRITES_OVER).filter((file) => !found.some((place) => place.file === file)), [], "an exception that is no longer needed goes");
});

test("two writes of the same file beside each other both succeed, and leave one whole file", async () => {
  const dir = tempDir("loep-same-file-");
  try {
    const path = join(dir, "beeld.png");
    await Promise.all(Array.from({ length: 20 }, (_, index) => writeFileAtomic(path, Buffer.alloc(200_000, index))));
    const bytes = readFileSync(path);
    assert.ok(bytes.length === 200_000 && bytes.every((byte) => byte === bytes[0]));
    assert.deepEqual(readdirSync(dir), ["beeld.png"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
