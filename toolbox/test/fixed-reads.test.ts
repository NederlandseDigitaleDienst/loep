import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { fixedReadFor, fixedReadProblems, extraFixedReadProblems, fixedReadRefusalNl, fixedReads, fixedReadsUsed, loadFixedReads, readsAllowedNl, siteReadFor } from "../src/lib/reads.ts";
import { tempDir } from "./temp-dir.ts";

type Case = { rule: string; method: string; url: string; headers?: Record<string, string>; body?: string; /** The origin of the site of the run, for a rule on the site itself. */ site?: string; passes: boolean };
const corpus = (JSON.parse(readFileSync(fileURLToPath(new URL("./fixtures/fixed-reads-corpus.json", import.meta.url)), "utf8")) as { cases: Case[] }).cases;

test("every case of the corpus gets the decision it states, from the rules as loep ships them", () => {
  for (const entry of corpus) {
    const rule = fixedReadFor(entry.method, entry.url, entry.headers ?? {})
      ?? siteReadFor({ method: entry.method, url: entry.url, headers: entry.headers ?? {}, body: entry.body ?? null }, (url) => entry.site !== undefined && new URL(url).origin === entry.site);
    const passes = rule !== null && fixedReadRefusalNl(rule, { method: entry.method, url: entry.url, body: entry.body ?? null }, false) === null;
    assert.equal(passes ? rule.id : null, entry.passes ? entry.rule : null, `${entry.method} ${entry.url} ${entry.body ?? ""}`);
  }
});

test("a rule whose request takes the text of the page along does not hold in a run with a login or another secret", () => {
  const body = "customerid=1&html_base64=PHA%2B";
  for (const id of ["readspeaker-listen", "readspeaker-simple-text"]) {
    const rule = fixedReads().find((entry) => entry.id === id)!;
    const request = { method: "POST", url: `${rule.origin}${rule.path}`, body };
    assert.equal(fixedReadRefusalNl(rule, request, false), null, id);
    assert.match(fixedReadRefusalNl(rule, request, true)!, /niet in een run met een inlog/, id);
    assert.match(fixedReadRefusalNl(rule, { ...request, method: "OPTIONS", body: null }, true)!, /niet in een run met een inlog/, id);
  }
  const player = fixedReads().find((entry) => entry.id === "youtube-player")!;
  assert.equal(fixedReadRefusalNl(player, { method: "POST", url: `${player.origin}${player.path}`, body: null }, true), null);
});

test("every fixed rule has a case that passes and one that does not", () => {
  for (const rule of fixedReads()) {
    assert.ok(corpus.some((entry) => entry.rule === rule.id && entry.passes), `${rule.id} has no case that passes`);
    assert.ok(corpus.some((entry) => entry.rule === rule.id && !entry.passes), `${rule.id} has no case that does not pass`);
  }
  for (const entry of corpus) assert.ok(fixedReads().some((rule) => rule.id === entry.rule), `the corpus names a rule that does not exist: ${entry.rule}`);
});

test("a fixed rule names one https origin, exact or with one free first label, and one exact path, without a word that points at writing", () => {
  const rule = { id: "speler", method: "POST", origin: "https://speler.example.nl", path: "/api/player", reasonNl: "De speler vraagt hiermee op wat hij gaat afspelen." };
  assert.deepEqual(fixedReadProblems(rule, "regel"), []);
  assert.match(fixedReadProblems({ ...rule, path: "/api/*/player" }, "regel").join(" "), /zonder jokerteken/);
  assert.match(fixedReadProblems({ ...rule, path: "/api/log_event" }, "regel").join(" "), /"log"/);
  assert.match(fixedReadProblems({ ...rule, origin: "http://speler.example.nl" }, "regel").join(" "), /https/);
  assert.match(fixedReadProblems({ ...rule, origin: "https://speler.example.nl/api" }, "regel").join(" "), /origin is precies/);
  // Only the whole first label of the host may vary, below a domain of at least two labels.
  assert.deepEqual(fixedReadProblems({ ...rule, origin: "https://*.speler.example.nl" }, "regel"), []);
  assert.deepEqual(fixedReadProblems({ ...rule, origin: "https://*.example.nl" }, "regel"), []);
  for (const origin of ["https://*", "https://*.nl", "https://rr*.example.nl", "https://www.*.nl", "https://*.*.example.nl", "https://*.example.nl:8443", "http://*.example.nl", "https://*.example.nl/api"]) assert.match(fixedReadProblems({ ...rule, origin }, "regel").join(" "), /origin is precies/, origin);
  assert.match(fixedReadProblems({ ...rule, method: "PUT" }, "regel").join(" "), /POST/);
  assert.match(fixedReadProblems({ ...rule, service: "algolia" }, "regel").join(" "), /geen veld "service"/);
  assert.match(fixedReadProblems({ ...rule, reasonNl: "leest" }, "regel").join(" "), /te kort/);
  assert.deepEqual(fixedReadProblems({ ...rule, query: { cat: "Summary" } }, "regel"), []);
  for (const query of [{}, { cat: "" }, { cat: 1 }, "cat=Summary"]) assert.match(fixedReadProblems({ ...rule, query }, "regel").join(" "), /query noemt/, JSON.stringify(query));
  assert.deepEqual(fixedReadProblems({ ...rule, body: { has: ["klant"], without: ["save"] }, publicOnly: true }, "regel"), []);
  for (const body of [{}, { has: ["klant"] }, { has: [], without: ["save"] }, { has: ["klant"], without: ["save"], only: ["x"] }, "save"]) assert.match(fixedReadProblems({ ...rule, body }, "regel").join(" "), /body noemt/, JSON.stringify(body));
  assert.match(fixedReadProblems({ ...rule, publicOnly: false }, "regel").join(" "), /publicOnly/);
  // A rule on the site itself says what the whole body is: the address alone never lets anything through there.
  const own = { ...rule, origin: "site", form: { exact: { method: "retrieve" }, free: { ids: "numbers" } } };
  assert.deepEqual(fixedReadProblems(own, "regel"), []);
  assert.match(fixedReadProblems({ ...rule, origin: "site" }, "regel").join(" "), /noemt met form de hele body/);
  assert.match(fixedReadProblems({ ...own, origin: rule.origin }, "regel").join(" "), /noemt met form de hele body/);
  assert.match(fixedReadProblems({ ...own, query: { cat: "Summary" } }, "regel").join(" "), /zonder query of body/);
  assert.match(fixedReadProblems({ ...own, path: "/aspx/save" }, "regel").join(" "), /"save"/);
  for (const form of ["ids", {}, { exact: { method: "retrieve" } }, { exact: {}, free: { ids: "numbers" } }, { exact: { method: "" }, free: { ids: "numbers" } }, { exact: { method: "retrieve" }, free: { ids: "text" } }, { exact: { ids: "1" }, free: { ids: "numbers" } }, { ...own.form, more: {} }]) {
    assert.match(fixedReadProblems({ ...own, form }, "regel").join(" "), /form noemt/, JSON.stringify(form));
  }
  assert.deepEqual(fixedReadProblems({ ...own, form: { ...own.form, optional: ["ids"] } }, "regel"), []);
  for (const optional of [[], ["method"], ["other"], "ids", [1]]) assert.match(fixedReadProblems({ ...own, form: { ...own.form, optional } }, "regel").join(" "), /optional noemt/, JSON.stringify(optional));
  assert.match(extraFixedReadProblems(own, "regel").join(" "), /niet voor de site zelf/);
  // A file with a rule that does not pass its checks stops loep: it never lets a request through.
  const dir = tempDir("loep-fixed-reads-");
  try {
    const path = join(dir, "fixed-reads.json");
    writeFileSync(path, JSON.stringify({ rules: [{ ...rule, path: "/api/update" }] }));
    assert.throws(() => loadFixedReads(path), /"update"/);
    writeFileSync(path, JSON.stringify({ rules: [rule, rule] }));
    assert.throws(() => loadFixedReads(path), /hetzelfde id/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the report names the fixed rules that let a request through, apart from the rules of the site model", () => {
  const used = fixedReadsUsed([{ reads: [{ rule: "youtube-nocookie-player", fixed: true }] }, { reads: [{ rule: "zoek" }] }, {}]);
  assert.deepEqual(used.map((rule) => rule.id), ["youtube-nocookie-player"]);
  const said = readsAllowedNl([{ method: "POST", origin: "https://zoek.example.nl", path: "/multi_search", service: "typesense", reasonNl: "Een zoekvraag aan de zoekdienst van de site." }, ...used.map((rule) => ({ ...rule, fixed: true as const }))])!;
  assert.match(said, /^één adres is toegelaten voor leesverzoeken: POST https:\/\/zoek\.example\.nl\/multi_search, zoekvraag aan Typesense/);
  assert.match(said, /\. Eén vaste leesregel van loep liet verzoeken door van een ingesloten speler of venster: POST https:\/\/www\.youtube-nocookie\.com\/youtubei\/v1\/player \(De ingesloten YouTube-speler zonder cookies/);
  assert.equal(readsAllowedNl([]), null);
  const summary = fixedReads().find((rule) => rule.id === "readspeaker-simple-text")!;
  assert.match(readsAllowedNl([{ ...summary, fixed: true }])!, /POST https:\/\/wrapi-eu\.readspeaker\.com\/v1\/\?cat=Summary \(/, "a rule with a query names it");
  const own = fixedReads().find((rule) => rule.id === "iprox-mediawidget")!;
  assert.match(readsAllowedNl([{ ...own, fixed: true }])!, /of van de site zelf die zo'n speler ophaalt: POST \/aspx\/read\.aspx op de site zelf \(/);
});
