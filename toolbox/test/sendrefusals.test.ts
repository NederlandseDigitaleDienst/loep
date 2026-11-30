import assert from "node:assert/strict";
import { test } from "node:test";
import type { Blocked } from "../src/session/safety.ts";
import { addressKey, requestVerdict, sendRefusalFor, sendRefusalsOf, type SentWrite } from "../src/lib/sendrefusals.ts";
import type { WritePermission } from "../src/lib/writes.ts";

const SITE = "https://site.nl";
const writes: WritePermission = { origin: SITE, local: false, declaredBy: { name: "Iemand", role: "beheerder" }, declaredAt: "2026-11-30T10:00:00.000Z" };
const blocked = (method: string, url: string, extra: Partial<Blocked> = {}): Blocked => ({ at: "2026-11-29T09:00:00.000Z", kind: "method", method, url, resourceType: "xhr", ...extra });
const refusalOf = (failures: Blocked[], permission = writes) => sendRefusalsOf([{ id: "verken-0001", blocked: failures }], permission);

test("a request address is the host and the path, without scheme or query (#724)", () => {
  assert.equal(addressKey("https://site.nl:443/admin-ajax.php?action=x"), "site.nl/admin-ajax.php");
  assert.equal(addressKey("site.nl/admin-ajax.php"), "site.nl/admin-ajax.php");
  assert.equal(addressKey("http://127.0.0.1:4710/x"), "127.0.0.1:4710/x");
  assert.equal(addressKey(""), null);
});

test("only a refusal that names nothing but the method is about permission (#724)", () => {
  const refusals = sendRefusalsOf(
    [
      { id: "verken-0001", blocked: [blocked("POST", `${SITE}/admin-ajax.php`)] },
      { id: "verken-0002", blocked: [blocked("POST", `${SITE}/formulier?x=1`, { reasonNl: "het budget voor versturen van deze run is op", writeBudget: "out" })] },
      { id: "verken-0003", blocked: [blocked("PUT", `${SITE}/grens`, { kind: "boundary", reasonNl: "de grens hield het tegen" })] },
      // No write, or no origin the run may send to: the site model never names those under blockedRequests.
      { id: "verken-0004", blocked: [blocked("GET", `${SITE}/pagina`), blocked("POST", "https://elders.example/verstuur"), blocked("SEND", `${SITE}/socket`)] },
    ],
    writes,
  );
  assert.deepEqual(refusals.map((refusal) => [refusal.kind, refusal.method, refusal.address]), [
    ["permission", "POST", "site.nl/admin-ajax.php"],
    ["budget", "POST", "site.nl/formulier"],
    ["other", "PUT", "site.nl/grens"],
  ]);
  assert.equal(sendRefusalFor(refusals, "post", "site.nl/admin-ajax.php?action=x")?.kind, "permission");
  assert.equal(sendRefusalFor(refusals, "POST", "site.nl/anders"), null);
});

test("a request refused more than once keeps the refusal that says the most (#724)", () => {
  const permission = blocked("POST", `${SITE}/x`);
  const budget = blocked("POST", `${SITE}/x`, { reasonNl: "het budget is op", writeBudget: "out" });
  for (const failures of [[permission, budget], [budget, permission]]) {
    const [refusal] = sendRefusalsOf([{ id: "verken-0001", blocked: failures }], writes);
    assert.equal(refusal?.kind, "budget", "a spent budget is the reason that still holds");
    assert.equal(refusal?.reasonNl, "het budget is op");
  }
});

test("a request to an origin the run may send to holds only when its refusal was not about permission (#724)", () => {
  const permission = refusalOf([blocked("POST", `${SITE}/x`)]);
  const budget = refusalOf([blocked("POST", `${SITE}/x`, { reasonNl: "het budget is op", writeBudget: "out" })]);
  assert.equal(requestVerdict(writes, permission, [], "POST", "site.nl/x").holds, false, "a refusal from before the right holds nothing back");
  assert.deepEqual([requestVerdict(writes, budget, [], "POST", "site.nl/x").holds, requestVerdict(writes, budget, [], "POST", "site.nl/x").whyNl], [true, "het budget is op"]);
  const unshown = requestVerdict(writes, [], [], "POST", "site.nl/y");
  assert.deepEqual([unshown.holds, unshown.basis], [true, "unshown"], "without a send or a refusal the entry stands as unshown");
  assert.match(unshown.whyNl, /geen waarneming en geen verzending in deze run laat zien dat dit verzoek aankwam/);
  assert.equal(requestVerdict(null, permission, [], "POST", "site.nl/x").holds, true, "a run without the right sends nowhere");
  assert.equal(requestVerdict(writes, permission, [], "POST", "betaal.example.nl/x").holds, true, "another origin is not opened by the right");
});

test("a request the log of writes shows the run sent is stale, from which round the model comes (#709, #724)", () => {
  const sent: SentWrite[] = [{ method: "POST", path: "/admin-ajax.php" }];
  const verdict = requestVerdict(writes, [], sent, "POST", "site.nl/admin-ajax.php");
  assert.deepEqual([verdict.holds, verdict.basis], [false, "sent"]);
  assert.match(verdict.whyNl, /deze run heeft dit verzoek verstuurd \(POST site\.nl\/admin-ajax\.php\)/);
  // The log of a run with more than one grant names the origin of each write; another origin is another request.
  const elsewhere: SentWrite[] = [{ method: "POST", path: "/admin-ajax.php", origin: "https://test.example.nl" }];
  assert.equal(requestVerdict(writes, [], elsewhere, "POST", "site.nl/admin-ajax.php").holds, true);
  // A query in the address is no part of the request the log keeps.
  assert.equal(requestVerdict(writes, [], sent, "POST", "site.nl/admin-ajax.php?action=x").basis, "sent");
});

test("a scheme-less address with a default port is the same request as the observation (#724)", () => {
  const local: WritePermission = { origin: "http://127.0.0.1", local: true, declaredBy: null, declaredAt: "2026-11-30T10:00:00.000Z" };
  const refusals = sendRefusalsOf([{ id: "verken-0001", blocked: [blocked("POST", "http://127.0.0.1:80/admin-ajax.php")] }], local);
  const verdict = requestVerdict(local, refusals, [], "POST", "127.0.0.1:80/admin-ajax.php");
  assert.deepEqual([verdict.granted, verdict.holds], ["http://127.0.0.1", false], "the refusal is found and the entry is stale");
});

test("the later of a send and a refusal decides whether the request still holds (#724)", () => {
  const budget = refusalOf([blocked("POST", `${SITE}/x`, { reasonNl: "het budget is op", writeBudget: "out" })]);
  const sent = (at: string): SentWrite[] => [{ method: "POST", path: "/x", at }];
  const before = requestVerdict(writes, budget, sent("2026-11-29T08:59:00.000Z"), "POST", "site.nl/x");
  assert.deepEqual([before.holds, before.basis], [true, "refused"], "a send from before the refused request does not clear it");
  const after = requestVerdict(writes, budget, sent("2026-11-29T09:01:00.000Z"), "POST", "site.nl/x");
  assert.deepEqual([after.holds, after.basis], [false, "sent"], "a send after the refusal makes the entry stale");
  // Without a time on either side the refusal stands: a send never clears a refusal it cannot place after it.
  assert.equal(requestVerdict(writes, budget, [{ method: "POST", path: "/x" }], "POST", "site.nl/x").holds, true);
  // The latest send counts, not the first: a send before the refusal and one after it clear it.
  const twoSends = [...sent("2026-11-29T08:00:00.000Z"), ...sent("2026-11-29T09:02:00.000Z")];
  assert.deepEqual([requestVerdict(writes, budget, twoSends, "POST", "site.nl/x").holds, requestVerdict(writes, budget, twoSends, "POST", "site.nl/x").basis], [false, "sent"]);
  // The latest refusal counts too: a boundary after a budget is the reason that still stands.
  const merged = sendRefusalsOf([{ id: "verken-0001", blocked: [blocked("POST", `${SITE}/x`, { at: "2026-11-29T09:00:00.000Z", reasonNl: "het budget is op", writeBudget: "out" }), blocked("POST", `${SITE}/x`, { at: "2026-11-29T09:05:00.000Z", kind: "boundary", reasonNl: "de grens hield het tegen" })] }], writes);
  assert.deepEqual([merged[0]?.kind, merged[0]?.reasonNl], ["other", "de grens hield het tegen"], "the latest refusal is the one that stands");
});
