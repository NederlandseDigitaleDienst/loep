import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { documents } from "../src/commands/documents.ts";
import { tempDir } from "./temp-dir.ts";

/**
 * A second sweep asks for a document it measured before on condition, and keeps what it read when the server
 * says it did not change, or when the file that arrives is the same as before. Fewer requests to the site, and
 * the same facts as a measurement from scratch.
 */
let server: Server;
let origin: string;
const files: Record<string, { body: string; etag: string | null }> = {};
const asked: { path: string; conditional: boolean; answered: number }[] = [];

before(async () => {
  server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://x").pathname;
    const file = files[path];
    const conditional = request.headers["if-none-match"] !== undefined;
    if (!file) {
      asked.push({ path, conditional, answered: 404 });
      return void response.writeHead(404).end();
    }
    if (file.etag && request.headers["if-none-match"] === file.etag) {
      asked.push({ path, conditional, answered: 304 });
      return void response.writeHead(304, { etag: file.etag }).end();
    }
    asked.push({ path, conditional, answered: 200 });
    response.writeHead(200, { "content-type": "text/plain; charset=utf-8", ...(file.etag ? { etag: file.etag } : {}) }).end(file.body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => new Promise<void>((resolve) => server.close(() => resolve())));

test("a document that did not change is not fetched or read again", async () => {
  const run = tempDir("loep-documents-unchanged-");
  try {
    files["/met-etag.txt"] = { body: "Eerste versie van het verslag.\n", etag: '"v1"' };
    files["/zonder-etag.txt"] = { body: "Een lijst zonder kenmerk.\n", etag: null };
    writeFileSync(join(run, "inventory.json"), JSON.stringify({ baseUrl: `${origin}/`, pages: [], documents: [] }));
    const document = (label: string, path: string) => ({ label, url: `${origin}${path}`, kind: "text", slug: path.slice(1).replace(".", "-"), reason: "test", linkedFrom: [], bytes: null, lastModified: null });
    writeFileSync(join(run, "sample.json"), JSON.stringify({ items: [], documents: [document("D01", "/met-etag.txt"), document("D02", "/zonder-etag.txt")] }));
    const facts = (slug: string): string => readFileSync(join(run, "documents", slug, "facts.json"), "utf8");
    const since = (): typeof asked => asked.splice(0);

    const first = await documents(run);
    assert.equal(first.read, 2);
    assert.equal(first.kept, undefined);
    assert.deepEqual(since().map((entry) => [entry.path, entry.conditional, entry.answered]), [["/met-etag.txt", false, 200], ["/zonder-etag.txt", false, 200]]);
    const [withTag, withoutTag] = [facts("met-etag-txt"), facts("zonder-etag-txt")];

    // Nothing changed: the one with an ETag is answered with 304, the other one arrives again and is the same file.
    const second = await documents(run);
    assert.deepEqual([second.read, second.kept], [2, 2]);
    assert.deepEqual(since().map((entry) => [entry.path, entry.conditional, entry.answered]), [["/met-etag.txt", true, 304], ["/zonder-etag.txt", false, 200]]);
    assert.equal(facts("met-etag-txt"), withTag);
    assert.equal(facts("zonder-etag-txt"), withoutTag);

    // Both changed: both are read again, and say what they say now.
    files["/met-etag.txt"] = { body: "Tweede versie van het verslag, langer dan de eerste.\n", etag: '"v2"' };
    files["/zonder-etag.txt"] = { body: "Een andere lijst zonder kenmerk, ook langer.\n", etag: null };
    const third = await documents(run);
    assert.deepEqual([third.read, third.kept], [2, undefined]);
    assert.deepEqual(since().map((entry) => [entry.path, entry.conditional, entry.answered]), [["/met-etag.txt", true, 200], ["/zonder-etag.txt", false, 200]]);
    assert.notEqual(facts("met-etag-txt"), withTag);
    assert.notEqual(facts("zonder-etag-txt"), withoutTag);
    const changed = facts("met-etag-txt");

    // What is kept equals what a measurement from scratch writes.
    await documents(run, { fresh: true });
    assert.deepEqual(since().map((entry) => [entry.path, entry.conditional]), [["/met-etag.txt", false], ["/zonder-etag.txt", false]], "--fresh asks without condition");
    const withoutTime = (text: string): string => text.replace(/"measuredAt": "[^"]+"/, "");
    assert.equal(withoutTime(facts("met-etag-txt")), withoutTime(changed), "apart from when it was measured");

    // A document that failed is tried again, without condition.
    delete files["/zonder-etag.txt"];
    assert.equal((await documents(run)).failed, 1);
    files["/zonder-etag.txt"] = { body: "Terug.\n", etag: null };
    since();
    assert.equal((await documents(run)).read, 2);
    assert.deepEqual(since().map((entry) => [entry.path, entry.conditional, entry.answered]), [["/met-etag.txt", true, 304], ["/zonder-etag.txt", false, 200]]);
  } finally {
    rmSync(run, { recursive: true, force: true });
  }
});
