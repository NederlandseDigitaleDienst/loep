import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { PNG } from "pngjs";
import { compactPacks, compactedNl } from "../src/commands/pack-compact.ts";
import { checkSeal, seal } from "../src/commands/verify.ts";
import { sha256 } from "../src/lib/canonical.ts";
import { isPacked, openPack, PACK_ARCHIVE, PACK_PARTS, PACK_RECORD, PACK_RECORD_NEXT, PART, PICTURE, packRun, unpackRun } from "../src/lib/pack.ts";
import { decodePicture, encodePicture } from "../src/lib/picture-codec.ts";
import { tempDir } from "./temp-dir.ts";

const cli = join(import.meta.dirname, "..", "src", "cli.ts");
const plenty = (): number => Number.MAX_SAFE_INTEGER;

/** Something like a page: flat color, lines of small marks, and a gradient. Another seed is another page. */
function picture(seed: number, options: { width?: number; height?: number; colorType?: 2 | 6; alpha?: (x: number, y: number) => number } = {}): Buffer {
  const { width = 320, height = 400, colorType = 2, alpha = () => 255 } = options;
  const png = new PNG({ width, height, colorType });
  let state = seed * 7919 + 1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      state = (state * 1103515245 + 12345) & 0x7fffffff;
      const at = (y * width + x) * 4;
      const mark = y % 24 > 14 && (x * 7 + (y >> 1) * seed) % 11 < 3;
      const photo = y % 200 > 140;
      png.data[at] = mark ? 20 : photo ? (x + (state >> 20) % 9) & 255 : 250;
      png.data[at + 1] = mark ? 30 : photo ? (y + seed) & 255 : 250;
      png.data[at + 2] = mark ? 60 : photo ? (x + y) & 255 : 245;
      png.data[at + 3] = alpha(x, y);
    }
  }
  // Runs of the same byte only: that comes out the same on every machine, where the search for longer matches does not.
  return PNG.sync.write(png, { colorType, deflateLevel: 6, deflateStrategy: 3, filterType: -1 });
}

async function packedRun(run: string, day: number, files: Record<string, Buffer | string>): Promise<void> {
  mkdirSync(run, { recursive: true });
  writeFileSync(join(run, "evaluation.json"), JSON.stringify({ site: { baseUrl: "https://www.example.nl/" }, evaluatedAt: `2026-10-0${String(day)}T10:00:00.000Z`, criteria: [] }));
  writeFileSync(join(run, "manifest.json"), JSON.stringify({ steps: [] }));
  for (const [name, bytes] of Object.entries(files)) {
    mkdirSync(dirname(join(run, name)), { recursive: true });
    writeFileSync(join(run, name), bytes);
  }
  await seal(run);
  await packRun(run);
}

const same = picture(1);
const page = (seed: number): Record<string, Buffer | string> => ({
  "pages/p1/screenshot-light.png": same,
  "pages/p1/screenshot-dark.png": picture(seed),
  "pages/p1/page.html": `<html>${"gelijk op elke ronde ".repeat(2000)}</html>`,
  "observations/a/0001.png": picture(seed),
  "observations/a/0001.json": JSON.stringify({ seed }),
  "observations/a/broken.png": Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(9000, seed)]),
});

/** A home with two rounds of one site, and what each file was. */
async function twoRounds(): Promise<{ home: string; first: string; second: string }> {
  const home = tempDir("loep-compact-");
  const [first, second] = [join(home, "a.nl", "2026-10-01"), join(home, "a.nl", "2026-10-02")];
  await packedRun(first, 1, page(2));
  await packedRun(second, 2, page(3));
  return { home, first, second };
}

async function holds(run: string, seed: number): Promise<void> {
  assert.deepEqual((await checkSeal(run))?.problems, []);
  const pack = openPack(run)!;
  try {
    for (const [name, bytes] of Object.entries(page(seed))) assert.equal(sha256(pack.read(name)), sha256(Buffer.from(bytes)), name);
  } finally {
    pack.close();
  }
}

test("a PNG comes back byte for byte from its smaller form, whatever wrote it", () => {
  const pictures: Record<string, Buffer> = {
    "schermafbeelding van Chromium": readFileSync(join(import.meta.dirname, "..", "fixtures", "lastig", "src", "beeld", "actie.png")),
    pagina: same,
    "met doorzichtigheid": picture(4, { colorType: 6, alpha: (x) => (x < 100 ? 0 : 128) }),
    "zonder gebruikte doorzichtigheid": picture(5, { colorType: 6 }),
    "één pixel hoog": picture(6, { height: 1, width: 4000 }),
    "langer dan WebP kan": picture(7, { width: 40, height: 20_000 }),
    "zoals pngjs schrijft": PNG.sync.write(PNG.sync.read(same)),
  };
  for (const [name, png] of Object.entries(pictures)) {
    const small = encodePicture(png);
    if (small !== null) assert.ok(decodePicture(small).equals(png), name);
    if (name.startsWith("scherm") || name === "pagina" || name === "langer dan WebP kan") assert.ok(small !== null && small.length < png.length, `${name} wordt kleiner`);
  }
  // What is no such picture stays what it is.
  for (const bytes of [Buffer.alloc(0), Buffer.from("geen beeld"), same.subarray(0, 5000), Buffer.concat([same, Buffer.from([1])])]) assert.equal(encodePicture(bytes), null);
});

test("compacting keeps every file and the seal, and holds what two rounds share once", async () => {
  const { home, first, second } = await twoRounds();
  try {
    const looked = await compactPacks(home, { dryRun: true, freeRoom: plenty });
    assert.ok(looked.estimate!.shared > 0 && looked.estimate!.ratio < 1);
    assert.equal(existsSync(join(first, PACK_PARTS)), false, "een droge proef verandert niets");

    const done = await compactPacks(home, { freeRoom: plenty });
    assert.deepEqual([done.changed.length, done.failed, done.passed], [2, [], []]);
    assert.ok(done.after < done.before);
    await holds(first, 2);
    await holds(second, 3);
    const { index, close } = openPack(first)!;
    close();
    assert.equal(index.files["pages/p1/screenshot-light.png"]![4], PART);
    assert.equal(index.files["pages/p1/screenshot-dark.png"]![4], PICTURE);
    const part = join(PACK_PARTS, sha256(same));
    assert.equal(statSync(join(first, part)).ino, statSync(join(second, part)).ino, "één bestand op de schijf");

    // Nothing left to do, and a third round takes the part that is there.
    assert.equal((await compactPacks(home, { freeRoom: plenty })).already, 2);
    const third = join(home, "a.nl", "2026-10-03");
    await packedRun(third, 3, page(4));
    await compactPacks(home, { freeRoom: plenty });
    assert.equal(statSync(join(third, part)).ino, statSync(join(first, part)).ino);
    await holds(third, 4);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("a compacted run stands by itself: copied, unpacked, or beside a round that is deleted", async () => {
  const { home, first, second } = await twoRounds();
  const elsewhere = tempDir("loep-compact-los-");
  try {
    await compactPacks(home, { freeRoom: plenty });
    cpSync(first, join(elsewhere, "run"), { recursive: true });
    rmSync(first, { recursive: true });
    await holds(second, 3);
    rmSync(home, { recursive: true });
    const run = join(elsewhere, "run");
    await holds(run, 2);
    unpackRun(run, plenty);
    for (const [name, bytes] of Object.entries(page(2))) assert.deepEqual(readFileSync(join(run, name)), Buffer.from(bytes), name);
    assert.deepEqual(readdirSync(run).filter((name) => name.startsWith("gepakt")), []);
    assert.deepEqual((await checkSeal(run))?.problems, []);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(elsewhere, { recursive: true, force: true });
  }
});

test("unpack and pack bring a compacted run back to the form that an older loep reads", async () => {
  const { home, first, second } = await twoRounds();
  try {
    await compactPacks(home, { freeRoom: plenty });
    unpackRun(first, plenty);
    await packRun(first);
    const { index, close } = openPack(first)!;
    close();
    assert.equal(index.version, 1);
    assert.ok(Object.values(index.files).every((entry) => entry[4] === 0 || entry[4] === 1));
    assert.equal(existsSync(join(first, PACK_PARTS)), false);
    await holds(first, 2);
    await holds(second, 3);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("a part that is gone or changed is named, by verify and by a reader", async () => {
  const { home, first, second } = await twoRounds();
  try {
    await compactPacks(home, { freeRoom: plenty });
    const part = join(first, PACK_PARTS, sha256(same));
    renameSync(part, join(home, "weg"));
    assert.match((await checkSeal(first))!.problems.join("\n"), /kopieer een ingepakt onderzoek altijd met die map erbij/);
    const broken = readFileSync(join(home, "weg"));
    broken[broken.length >> 1]! ^= 0xff;
    writeFileSync(part, broken);
    assert.ok((await checkSeal(first))!.problems.length > 0);
    assert.equal(isPacked(first), true);
    // A round that comes later does not take a broken part for a good one.
    await holds(second, 3);
    const third = join(home, "a.nl", "2026-10-03");
    await packedRun(third, 3, page(4));
    await compactPacks(join(home, "a.nl"), { freeRoom: plenty });
    await holds(third, 4);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

for (const at of ["before-archive", "before-record"] as const) {
  test(`an interruption ${at === "before-archive" ? "before the new archive takes its place" : "between the two renames"} leaves a run that is whole, and the next time goes on`, async () => {
    const { home, first, second } = await twoRounds();
    try {
      const stopped = await compactPacks(home, {
        freeRoom: plenty,
        step: (name) => {
          if (name === at) throw new Error("stroom weg");
        },
      });
      assert.equal(stopped.failed.length, 2);
      assert.ok(existsSync(join(first, PACK_RECORD_NEXT)));
      await holds(first, 2);
      await holds(second, 3);
      const done = await compactPacks(home, { freeRoom: plenty });
      assert.deepEqual(done.failed, []);
      assert.equal(existsSync(join(first, PACK_RECORD_NEXT)), false);
      await holds(first, 2);
      await holds(second, 3);
      assert.equal((await compactPacks(home, { freeRoom: plenty })).already, 2);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
}

test("a process that is killed halfway loses nothing", async () => {
  const { home, first, second } = await twoRounds();
  try {
    for (const after of [250, 500, 900]) {
      const child = spawn("node", [cli, "audit", "pack", "--compact", "--under", home], { stdio: "ignore" });
      const gone = new Promise((resolve) => child.on("exit", resolve));
      setTimeout(() => child.kill("SIGKILL"), after);
      await gone;
      await holds(first, 2);
      await holds(second, 3);
    }
    const done = spawnSync("node", [cli, "audit", "pack", "--compact", "--under", home], { encoding: "utf8" });
    assert.equal(done.status, 0, done.stderr);
    assert.match(done.stdout, /2 archieven|al zo klein/);
    await holds(first, 2);
    await holds(second, 3);
    assert.deepEqual(readdirSync(first).filter((name) => name.endsWith(".tmp")), []);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("a full disk and an archive that changed are left alone, with the reason", async () => {
  const { home, first, second } = await twoRounds();
  try {
    const full = await compactPacks(home, { freeRoom: () => 1024 });
    assert.equal(full.passed.length, 2);
    assert.match(compactedNl(full, home), /tijdelijk tot .* extra nodig/);
    const archive = readFileSync(join(first, PACK_ARCHIVE));
    archive[100]! ^= 0xff;
    writeFileSync(join(first, PACK_ARCHIVE), archive);
    const record = readFileSync(join(first, PACK_RECORD));
    const done = await compactPacks(home, { freeRoom: plenty });
    assert.deepEqual(done.failed.map(({ run }) => run), [first]);
    assert.deepEqual(readFileSync(join(first, PACK_ARCHIVE)), archive);
    assert.deepEqual(readFileSync(join(first, PACK_RECORD)), record);
    await holds(second, 3);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
