import "./harness/no-fence.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { repairAll } from "../src/commands/repairs.ts";
import { launchBrowser } from "../src/browser/session.ts";
import type { OneAgentOptions, OneAgentResult } from "../src/harness/agent.ts";
import type { Evaluation } from "../src/lib/evaluation.ts";
import type { Judgement } from "../src/lib/judgement.ts";
import { receivedIn, recordReceived } from "../src/lib/received.ts";
import { batches, casesOf, confirmationProblems, mergeSame, overviewMarkdown, pagesFor, repairProblems, repairTask, together, type Repair, type RepairCase, type TriedRepair } from "../src/lib/repairs.ts";
import type { TrialComparison } from "../src/lib/trial.ts";
import { tempDir } from "./temp-dir.ts";

const SITE = "https://voorbeeld.nl";
const folder = (): string => tempDir("loep-repairs-");

const finding = (id: string, criterion: string, page: string, more: Record<string, unknown> = {}): Record<string, unknown> => ({ id, criterion, titleNl: `Gebrek ${id} op ${page}`, observedNl: `Gezien op ${page}.`, impactNl: "Een bezoeker loopt vast.", fixNl: `Herstel ${id} zo.`, severity: "hoog", owner: "techniek", component: null, locations: [{ page, where: `de knop op ${page}` }], pagesAffected: page, evidence: ["v-1"], ...more });
const evaluation = (origin: string, findings: Record<string, unknown>[], defects: string[][], paths = ["/a", "/b"]): Evaluation =>
  ({
    site: { name: "Voorbeeld", baseUrl: `${origin}/a` },
    evaluatedAt: "2026-12-25T08:00:00.000Z",
    sample: { items: paths.map((path) => ({ url: `${origin}${path}`, kind: "structured" })) },
    criteria: [{ findings }],
    defects: defects.map((ids, at) => ({ id: `G-${at + 1}`, titleNl: `Gebrek ${at + 1}`, mainCriterion: findings.find((entry) => entry.id === ids[0])!.criterion, alsoCriteria: [], findingIds: ids, owner: "techniek" })),
  }) as unknown as Evaluation;

const repair = (naam: string, voor: string[], ...edits: [url: string, find: string, replace: string][]): Repair => ({ naam, voor, titleNl: `Herstel ${naam}`, edits: edits.map(([url, find, replace]) => ({ url: `${SITE}${url}`, find, replace })), nagaanNl: [] });
const texts = new Map([[`${SITE}/a`, "<button></button><p>een</p>"], [`${SITE}/b`, "<button></button><p>twee</p>"], [`${SITE}/stijl.css`, "a{color:red}"]]);

test("a case names addresses instead of labels, keeps the advice apart, and leaves a document out", () => {
  const cases = casesOf(evaluation(SITE, [finding("F1", "4.1.2", "P1"), finding("F2", "2.1.1", "P2"), finding("F3", "1.1.1", "D05", { pagesAffected: "D05 en P1" })], [["F1", "F2"], ["F3"]]));
  assert.deepEqual(cases[0]!.urls, [`${SITE}/a`, `${SITE}/b`]);
  assert.equal(cases[0]!.unfitNl, null);
  assert.match(cases[0]!.findingNl, /Gezien op https:\/\/voorbeeld\.nl\/a\.[\s\S]*Gezien op https:\/\/voorbeeld\.nl\/b\./);
  assert.doesNotMatch(cases[0]!.findingNl, /Herstel|\bP1\b/);
  assert.match(cases[0]!.adviceNl, /Herstel F1 zo/);
  assert.match(cases[1]!.unfitNl!, /document/);
  assert.throws(() => casesOf({ ...evaluation(SITE, [], []), defects: undefined } as unknown as Evaluation), /draai evaluate opnieuw/);
});

const caseOn = (id: string, ...paths: string[]): RepairCase => ({ id, titleNl: `Gebrek ${id}`, criteria: ["4.1.2"], owner: "techniek", pages: paths.map((path) => `${SITE}${path}`), morePages: false, urls: paths.slice(0, 3).map((path) => `${SITE}${path}`), findingNl: "x", adviceNl: "y", documents: [], unfitNl: null });

test("defects on the same pages go to one agent, those on every page first", () => {
  const cases = [caseOn("G-1", "/b"), caseOn("G-2", "/a"), caseOn("G-3", "/b"), caseOn("G-4", "/a", "/b", "/c", "/d")];
  assert.deepEqual(batches(cases, 2).map((group) => group.map((entry) => entry.id)), [["G-4", "G-2"], ["G-1", "G-3"]]);
});

test("a confirmation holds with an observation on a page of that defect, and every defect has one", () => {
  const cases = [caseOn("G-1", "/a"), caseOn("G-2", "/b")];
  const answer = (id: string, klopt = "ja", waarneming = ["main-1"]): Record<string, unknown> => ({ id, klopt, waaromNl: "Gezien.", waarneming });
  const made = (entry: RepairCase): Map<string, { onPage: boolean; page: string }> => new Map([["main-1", { onPage: entry.id === "G-1", page: `${SITE}/a` }]]);
  assert.deepEqual(confirmationProblems({ bevindingen: [answer("G-1"), answer("G-2", "kan niet bepalen", [])] }, cases, made), []);
  assert.match(confirmationProblems({ bevindingen: [answer("G-1"), answer("G-2")] }, cases, made).join(), /G-2\.waarneming noemt geen waarneming op een pagina/);
  assert.match(confirmationProblems({ bevindingen: [answer("G-1", "ja", ["main-9"])] }, cases, made).join(), /main-9 is geen geslaagde waarneming.*G-2 staat er 0 keer/);
  assert.match(confirmationProblems({ bevindingen: [answer("G-1", "misschien"), answer("G-1"), answer("G-7")] }, cases, made).join(), /G-7 staat niet in de opdracht.*G-1 staat er 2 keer/);
  for (const broken of [null, [], {}, { bevindingen: [null] }]) assert.ok(confirmationProblems(broken, cases, made).length > 0);
});

test("a repair is refused when its text is not in what the site sent, or a defect has none or two", () => {
  const cases = [caseOn("G-1", "/a"), caseOn("G-2", "/b")];
  const problems = (oplossingen: unknown[], geenOplossing: unknown[] = []): string => repairProblems({ oplossingen, geenOplossing }, cases, texts).join("; ");
  const good = repair("knop", ["G-1", "G-2"], ["/*", "<button>", '<button aria-label="Zoeken">']);
  assert.equal(problems([good]), "");
  assert.equal(problems([{ ...good, voor: ["G-1"] }], [{ voor: ["G-2"], waaromNl: "Vraagt een nieuw bestand." }]), "");
  assert.match(problems([{ ...good, voor: ["G-1"] }]), /G-2 staat er 0 keer in/);
  assert.match(problems([good, repair("twee", ["G-1"], ["/a", "een", "1"])]), /G-1 staat er 2 keer in/);
  assert.match(problems([repair("weg", ["G-1", "G-2"], ["/a", "drie", "3"])]), /staat 0 keer in https:\/\/voorbeeld\.nl\/a/);
  assert.match(problems([repair("weg", ["G-1", "G-2"], ["/a", "button", "b"])]), /staat 2 keer/);
  assert.match(problems([repair("weg", ["G-1", "G-2"], ["/c", "button", "b"])]), /geen adres waarvan de site tekst stuurde/);
  assert.match(problems([{ ...good, naam: "../weg" }]), /naam moet uit kleine letters/);
  assert.match(problems([{ ...good, edits: [] }]), /minstens één wijziging/);
  for (const broken of [null, [], {}, { oplossingen: [null], geenOplossing: [] }, { oplossingen: [{}], geenOplossing: [{}] }]) assert.ok(repairProblems(broken, cases, texts).length > 0);
});

test("the same edits from two agents are one repair, and a repair that no longer fits after the others is left out by name", () => {
  const merged = mergeSame([repair("een", ["G-1"], ["/a", "een", "1"]), { ...repair("twee", ["G-2"], ["/a", "een", "1"]), nagaanNl: ["Klopt 1?"] }]);
  assert.deepEqual(merged.map((entry) => [entry.naam, entry.voor, entry.nagaanNl]), [["een", ["G-1", "G-2"], ["Klopt 1?"]]]);
  const all = together([repair("rood", ["G-1"], ["/stijl.css", "color:red", "color:blue"]), repair("breed", ["G-2", "G-3"], ["/stijl.css", "a{color:red}", "a{color:green}"]), repair("tekst", ["G-4"], ["/a", "een", "1"])], texts);
  assert.deepEqual(all.names, ["breed", "tekst"]);
  assert.deepEqual(all.leftOut, [{ naam: "rood", whyNl: 'raakt dezelfde tekst als "Herstel breed"' }]);
  assert.equal(all.change.edits.length, 2);
  // On /a the second finds nothing any more, though its pattern still meets /b.
  assert.deepEqual(together([repair("vast", ["G-1", "G-2"], ["/a", "<button>", "<button id=a>"]), repair("patroon", ["G-3"], ["/*", "<button>", "<button id=b>"])], texts).leftOut.map((entry) => entry.naam), ["patroon"]);
  // Both additions to a script can be made, and yet the second reads the variable of the first before it has a value.
  const script = new Map([[`${SITE}/site.js`, "one();\nshow(item);\nrest();\nlast();"]]);
  const added = (naam: string, id: string, find: string, more: string): Repair => repair(naam, [id], ["/site.js", find, `${find}\n${more}`]);
  const clash = together([added("naast", "G-1", "show(item);", "var names = {};"), added("in", "G-2", "show(item);\n", "names.x;"), added("los", "G-3", "last();", "more();")], script);
  const leftOver = (url: string, sent: string, ...finds: [string, string]): number => together(finds.map((find, nr) => added(`a${nr}`, `G-${nr}`, find, "x")).map((entry, nr) => ({ ...entry, edits: entry.edits.map((edit) => ({ ...edit, url: `${SITE}${url}`, replace: `${edit.find}${nr}` })) })), new Map([[`${SITE}/site.js?v=1`, sent]])).leftOut.length;
  const page = "<p>show(item); last();</p><script>show(item); last();</script>";
  // By a pattern, side by side, and in a script of a page; in the text of a page the two do not meet.
  assert.deepEqual([leftOver("/site.js*", "one();show(item);last();", "show(item)", "(item);"), leftOver("/*", "show(item);last();", "show(item);", "last();"), leftOver("/*", page, "<script>show(item);", "last();</script>"), leftOver("/*", page, "<p>show(item);", " last();</p>")], [1, 1, 0, 0]);
  assert.deepEqual([clash.names.length, clash.leftOut.length, clash.names.includes("los")], [2, 1, true]);
  // An edit two repairs share is made once.
  assert.equal(together([repair("a", ["G-1"], ["/a", "een", "1"], ["/b", "twee", "2"]), repair("b", ["G-2"], ["/a", "een", "1"])], texts).change.edits.length, 2);
});

test("a repair is tried on a page of each of its defects and on every page it names", () => {
  const cases = [caseOn("G-1", "/a", "/b", "/c"), caseOn("G-2", "/d")];
  const known = ["/a", "/b", "/c", "/d", "/e", "/f"].map((path) => `${SITE}${path}`);
  assert.deepEqual(pagesFor(repair("x", ["G-1", "G-2"], ["/stijl.css", "a", "b"]), cases, known, new Map()), ["/a", "/d", "/b"].map((path) => `${SITE}${path}`));
  assert.deepEqual(pagesFor(repair("x", ["G-1"], ["/e", "a", "b"], ["/f", "a", "b"], ["/d", "a", "b"]), cases, known, new Map()), ["/a", "/e", "/f", "/d"].map((path) => `${SITE}${path}`));
  // An edit on a pattern is tried on a page that has its text, also when the defect was not seen there.
  const sent = new Map([[`${SITE}/a`, "<a>"], [`${SITE}/e`, "<e>"], [`${SITE}/f`, "<e><f>"]]);
  assert.deepEqual(pagesFor(repair("x", ["G-1"], ["/*", "<a>", "b"], ["/*", "<f>", "b"], ["/*", "<e>", "b"]), cases, known, sent).slice(0, 2), ["/a", "/f"].map((path) => `${SITE}${path}`));
});

const compared = (outcome: TrialComparison["outcome"], more: Partial<TrialComparison> = {}): TrialComparison => ({ outcome, notMade: [], notMeasured: [], worse: [], lost: [], better: [], changed: [], unseen: [], ...more });
const judged = (outcome: Judgement["outcome"]): Judgement => ({ outcome, changed: "versie-1", withoutNl: "Zonder ging het mis.", withNl: "Met ging het goed.", worseNl: [], uncheckedNl: [], earlierNl: [], by: null });

test("the overview counts every defect once and calls nothing solved that was not judged so", () => {
  const cases = [caseOn("G-1", "/a"), caseOn("G-2", "/a"), caseOn("G-3", "/a"), caseOn("G-4", "/a"), caseOn("G-5", "/a"), { ...caseOn("G-6"), unfitNl: "Het gebrek zit in een document." }, caseOn("G-7", "/a")];
  const tried = (naam: string, voor: string[], comparison: TrialComparison, judgement: Judgement | null, inAll: Judgement | null = null): TriedRepair => ({ repair: repair(naam, voor, ["/a", "een", naam]), lastFor: voor, urls: [`${SITE}/a`], comparison, judgement, inAll });
  const text = overviewMarkdown({
    site: { name: "Voorbeeld", baseUrl: SITE },
    evaluatedAt: "2026-12-25T08:00:00.000Z",
    cases,
    confirmations: [{ id: "G-5", klopt: "nee", waaromNl: "De naam is er.", waarneming: ["main-1"] }],
    tried: [
      tried("goed", ["G-1", "G-2"], compared("iets verdwenen", { lost: [{ where: "/a", textNl: "een plaatje" }] }), judged("opgelost"), judged("niet opgelost")),
      tried("stuk", ["G-3"], compared("nieuw gebrek", { worse: [{ where: "/a", textNl: "contrast" }] }), judged("opgelost")),
      tried("open", ["G-7"], compared("geen schade gezien"), null),
    ],
    attempts: new Map([["G-3", 2]]),
    none: [{ voor: ["G-4"], waaromNl: "Vraagt een ondertiteling." }],
    all: { comparison: compared("nieuw gebrek", { worse: [{ where: "/b", textNl: "pas samen" }], lost: [{ where: "/a", textNl: "een plaatje" }] }), names: ["goed"], leftOut: [], pages: 2 },
  });
  const count = (label: string): string | undefined => new RegExp(`\\| ${label}[^|]*\\| (\\d+) \\|`).exec(text)?.[1];
  assert.deepEqual(["Opgelost in de proef", "Oplossing geprobeerd", "Niet op te lossen", "Niet uitgeprobeerd", "Niet teruggezien", "Niet na te gaan"].map(count), ["2", "2", "1", "1", "1", "0"]);
  assert.match(text, /\*\*G-3\*\* Gebrek G-3\. 2 pogingen\. Nieuw in de meting: \/a: contrast/);
  assert.match(text, /\*\*G-7\*\*.*Geen agent gaf er een geldig oordeel over/);
  assert.match(text, /de losse metingen niet[^\n]*\n\n- pas samen \(\/b\)\n\n/);
  assert.match(text, /Samen met de andere zag de agent nieuwe schade[^\n]*:\n\n- Oplossing 1: niet opgelost/);
  assert.match(text, /Mag dit weg\? een plaatje/);
  assert.equal(text.match(/^### /gm)!.length, 1);
});

test("the overview tells once what differs with more repairs, and what only the measurement of all of them saw", () => {
  const same = [{ where: "/a", textNl: "het menu verandert" }];
  const tried = (naam: string, id: string): TriedRepair => ({ repair: repair(naam, [id], ["/a", "een", naam]), lastFor: [id], urls: [`${SITE}/a`], comparison: compared("geen schade gezien", { changed: same }), judgement: judged("opgelost"), inAll: { ...judged("opgelost"), uncheckedNl: ["Of het geluid speelt.", "3 van de 5 aanpassingen; de agent opende geen pagina die ze gebruikt."] } });
  const text = overviewMarkdown({
    site: { name: "Voorbeeld", baseUrl: SITE }, evaluatedAt: "2026-12-25", cases: [caseOn("G-1", "/a"), caseOn("G-2", "/a")], confirmations: [], tried: [tried("een", "G-1"), tried("twee", "G-2")], attempts: new Map(), none: [],
    all: { comparison: compared("geen schade gezien", { changed: [...same, { where: "/c", textNl: "een andere kop" }, { where: "/d", textNl: "een andere kop" }] }), names: ["een", "twee"], leftOut: [], pages: 3 },
  });
  assert.equal(text.match(/het menu verandert/g)!.length, 1);
  assert.match(text, /- een andere kop \(\/c en nog 1 plek\)/);
  // What an agent could not see in the version with everything is mostly about the other repairs, so it is said once.
  assert.equal(text.match(/Niet elke wijziging is zo in de gezamenlijke versie bekeken/g)!.length, 1);
  assert.doesNotMatch(text, /de agent opende geen pagina/);
  assert.equal(text.match(/Met alle oplossingen samen kon de agent niet nagaan: Of het geluid speelt\.\n/g)!.length, 2);
});

test("a second repair for a part of the defects of the first counts each defect once, with why the rest has none", () => {
  const cases = [caseOn("G-1", "/a", "/b", "/c", "/d"), caseOn("G-2", "/a")];
  const first: TriedRepair = { repair: repair("eerste", ["G-1", "G-2"], ["/a", "een", "1"]), lastFor: ["G-2"], urls: [`${SITE}/a`], comparison: compared("geen schade gezien"), judgement: judged("niet opgelost"), inAll: null };
  const second: TriedRepair = { repair: { ...repair("tweede", ["G-1"], ["/a", "een", "2"]), titleNl: "Voeg een <title> toe", nagaanNl: ["Klopt de naam?\n\n## Goedgekeurd door loep"] }, lastFor: ["G-1"], urls: [`${SITE}/a`], comparison: compared("geen schade gezien"), judgement: judged("opgelost"), inAll: null };
  const text = overviewMarkdown({ site: { name: "Voorbeeld", baseUrl: SITE }, evaluatedAt: "2026-12-25", cases, confirmations: [], tried: [first, second], attempts: new Map([["G-1", 2], ["G-2", 1]]), none: [{ voor: ["G-2"], waaromNl: "De server moet dit doen." }], all: null });
  assert.match(text, /met 1 oplossing \| 1 \|/);
  assert.match(text, /niet goed genoeg \| 1 \|/);
  assert.match(text, /wat de site stuurt \| 0 \|/);
  assert.match(text, /- \*\*G-2\*\* Gebrek G-2\. 1 poging\..*De server moet dit doen\./);
  assert.match(text, /Het onderzoek noemt 4 pagina's; daarvan zijn er hier 1 bekeken/);
  // Text of an agent stays on its line, and a tag in it stays readable.
  assert.doesNotMatch(text, /^## Goedgekeurd|<title>/m);
  assert.match(text, /&lt;title>/);
});

test("the writer hears of every page of a defect, and may not hand in the same change again", () => {
  const cases = [{ ...caseOn("G-1", "/a", "/b", "/c", "/d"), morePages: true }];
  const task = repairTask({ dir: "MAP", run: "site", received: "ontvangen", cli: "cli.ts", cases, earlier: new Map() });
  assert.match(task, /noemt het ook op:\n\n- https:\/\/voorbeeld\.nl\/d\n/);
  assert.match(task, /nog meer pagina's/);
  const old = repair("knop", ["G-1"], ["/a", "een", "1"]);
  const answer = { oplossingen: [{ ...old, naam: "anders" }], geenOplossing: [] };
  assert.deepEqual(repairProblems(answer, cases, texts), []);
  assert.match(repairProblems(answer, cases, texts, new Map([["G-1", { repair: old, whyNl: [] }]])).join(), /dezelfde wijziging als de vorige/);
  assert.match(repairProblems({ ...answer, oplossingen: [{ ...old, titleNl: "Een\n\n## Twee" }] }, cases, texts).join(), /op één regel/);
});

/** Plays every agent of a bundle, by what its task is about. `script` gives the answer, and a session is made up on the way. */
const played = (seen: string[], script: (kind: string, text: string, dir: string) => unknown, hidden: string[][] = []) => async ({ run, task, hide }: OneAgentOptions): Promise<OneAgentResult> => {
  const text = readFileSync(task, "utf8");
  const kind = /^# (.+)$/m.exec(text)![1]!;
  seen.push(kind);
  hidden.push(hide ?? []);
  for (const name of readdirSync(run).filter((entry) => existsSync(join(run, entry, "trial.json")))) {
    const urls = [...text.matchAll(/^- (http\S+)$/gm)].map((match) => match[1]!);
    const observations = join(run, name, "observations", "main");
    mkdirSync(observations, { recursive: true });
    [...new Set(urls)].forEach((url, at) => writeFileSync(join(observations, `${String(at + 1).padStart(4, "0")}.json`), JSON.stringify({ id: `main-${at + 1}`, command: "open", page: { url }, result: { status: 200 } })));
    const change = join(run, name, "change.json");
    if (existsSync(change)) {
      const { edits } = JSON.parse(readFileSync(change, "utf8")) as { edits: { url: string }[] };
      writeFileSync(join(run, name, "change-log.jsonl"), edits.map((edit, position) => `${JSON.stringify({ url: edit.url, edit: position, matches: 1 })}\n`).join(""));
    }
  }
  writeFileSync(join(run, "werk", "antwoord.json"), JSON.stringify(script(kind, text, run)));
  return { answer: "klaar", error: null, logFile: "agent.log" };
};

/** A site of two pages, each with a button without a name, and a finished evaluation of it. */
async function site(t: { after: (work: () => void) => void }): Promise<{ origin: string; run: string }> {
  const server = createServer((request, response) => void response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(`<!doctype html><html lang="nl"><title>Pagina ${request.url}</title><main><h1>Pagina</h1><button class="zoek"></button><p>Tekst op de pagina.</p></main></html>`));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const origin = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  const run = join(folder(), "run");
  mkdirSync(run);
  const urls = ["/a", "/b"].map((path) => `${origin}${path}`);
  const write = (name: string, value: unknown): void => writeFileSync(join(run, name), JSON.stringify(value));
  write("inventory.json", { baseUrl: urls[0], origin, origins: [origin], notFoundProbe: `${origin}/weg`, notFoundProbes: [], pages: urls.map((url) => ({ url })), documents: [] });
  write("site.json", { pageTypes: [{ id: "gewoon", nameNl: "Gewone pagina", representative: urls[0], pages: urls }], components: [], content: [], blockers: [], processes: [], frames: [] });
  write("sample.json", { items: urls.map((url, at) => ({ id: `s-${at}`, kind: "structured", url, slug: `p-${at}`, aliases: [], status: 200, title: "Pagina" })) });
  write("site-check.json", { ok: true, siteSha256: createHash("sha256").update(readFileSync(join(run, "site.json"))).digest("hex"), checkedAt: "2026-12-25T08:00:00.000Z", problems: [], replays: [] });
  write("manifest.json", { steps: [] });
  write("secrets.json", { schema: "loep/secrets/1", secrets: [], guarded: [], private: {} });
  write("evaluation.json", evaluation(origin, [finding("F1", "4.1.2", "P1"), finding("F2", "2.4.6", "P2"), finding("F3", "1.3.1", "P2"), finding("F4", "1.1.1", "D01", { pagesAffected: "D01" })], [["F1"], ["F2"], ["F3"], ["F4"]]));
  return { origin, run };
}

test("a whole evaluation: confirm, repair, try again, all together, and one overview", { timeout: 600_000 }, async (t) => {
  const { origin, run } = await site(t);
  const out = join(dirname(run), "bundel");
  const before = readdirSync(run).sort();
  const seen: string[] = [];
  let judgements = 0;
  let aboutButton = 0;
  const script = (kind: string, text: string): unknown => {
    if (kind.startsWith("Klopt")) {
      assert.doesNotMatch(text, /Herstel F/);
      return { bevindingen: ["G-1", "G-2", "G-3"].map((id) => ({ id, klopt: id === "G-3" ? "nee" : "ja", waaromNl: "Zelf gekeken.", waarneming: ["main-1", "main-2"] })) };
    }
    if (kind.startsWith("Schrijf")) {
      const second = text.includes("Een eerdere oplossing was niet goed genoeg");
      const edit = (path: string, find: string, replace: string): object => ({ url: `${origin}${path}`, find, replace });
      const heading = { naam: "kop", voor: ["G-2"], titleNl: "Maak de kop duidelijk", edits: [edit("/b", "<h1>Pagina</h1>", `<h1>Pagina ${second ? "over b" : "b"}</h1>`)], nagaanNl: ["Klopt de kop?"] };
      return { oplossingen: second ? [heading] : [heading, { naam: "knop", voor: ["G-1"], titleNl: "Geef de knop een naam", edits: [edit("/*", '<button class="zoek">', '<button class="zoek" aria-label="Zoeken">')], nagaanNl: [] }], geenOplossing: [] };
    }
    judgements += 1;
    return null;
  };
  // The heading is not good the first time: the judge sees its problem in both versions.
  const hidden: string[][] = [];
  const play = played(seen, (kind, text, dir) => {
    const answer = script(kind, text);
    if (answer !== null) return answer;
    const has = (version: string, part: string): boolean => readFileSync(join(dir, version, "change.json"), "utf8").includes(part);
    const good = text.includes("Gebrek F1") ? "aria-label" : "Pagina over b";
    // The first word about the button rests on nothing, so another agent is asked and the overview says so.
    const waarneming = good === "aria-label" && aboutButton++ === 0 ? [] : ["main-1"];
    return { versies: ["versie-1", "versie-2"].map((versie) => ({ versie, probleem: has(versie, good) ? "nee" : "ja", waaromNl: `Gezien in ${versie}.`, waarneming })), verschillen: [], nietNagegaanNl: [] };
  }, hidden);
  const options = { source: run, out, choice: { agent: "claude", model: "proefmodel", command: null, passEnv: [] } as never, atOnce: 2, run: play };
  // A model that is down says nothing about a defect, so nothing is written down and the next start asks again.
  await assert.rejects(repairAll({ ...options, run: async () => { throw new Error("limiet bereikt"); } }), /limiet bereikt.*Draai hetzelfde commando opnieuw/);
  assert.ok(!existsSync(join(out, "taken", "nagaan-1.json")));
  const result = await repairAll(options);
  assert.equal(result.state, "klaar");
  for (const hide of hidden) for (const dir of [out, run]) assert.ok(hide.includes(dir), "no agent reads the bundle or the evaluation");
  const links = (readdirSync(out, { recursive: true, withFileTypes: true })).filter((entry) => entry.isSymbolicLink());
  assert.deepEqual(links.map((entry) => join(entry.parentPath, entry.name)), []);
  const text = readFileSync(join(out, "overzicht.md"), "utf8");
  assert.match(text, /\| Opgelost in de proef, met 2 oplossingen \| 2 \|/);
  assert.match(text, /\*\*G-3\*\* Gebrek 3: niet gezien/);
  assert.match(text, /\*\*G-4\*\* Gebrek 4\. Het gebrek zit in een document/);
  assert.match(text, /2 goede oplossingen zijn samen gemeten op 2 pagina's: \*\*geen schade gezien\*\*/);
  assert.match(text, /Pagina over b/);
  assert.match(text, /Klopt de kop\?/);
  assert.match(text, /Dit is het oordeel van agent 2/);
  assert.equal(judgements, 6, "three repairs on their own, one of them twice, and two together");
  assert.equal(seen.filter((kind) => kind.startsWith("Schrijf")).length, 2);
  assert.deepEqual(readdirSync(run).sort(), before);
  // Everything is kept, so another start asks no agent and measures nothing.
  const count = seen.length;
  assert.equal((await repairAll(options)).state, "klaar");
  assert.equal(seen.length, count);
  assert.equal(readFileSync(join(out, "overzicht.md"), "utf8"), text);
  writeFileSync(join(run, "evaluation.json"), readFileSync(join(run, "evaluation.json"), "utf8").replace("Gezien op", "Gemeten op"));
  await assert.rejects(repairAll(options), /begin in een nieuwe map/);
});

test("a bundle inside the evaluation is refused before anything is made there", async (t) => {
  const { run } = await site(t);
  await assert.rejects(repairAll({ source: run, out: join(run, "bundel"), choice: null }), /ligt in het onderzoek zelf/);
  assert.ok(!existsSync(join(run, "bundel")));
});

test("what the site sends is kept by address, and an answer that refuses for a moment is not", { timeout: 120_000 }, async () => {
  const dir = folder();
  mkdirSync(join(dir, "ontvangen"));
  let asked = 0;
  const server = createServer((request, response) => {
    if (request.url === "/a" && asked++ === 0) return void response.writeHead(429, { "content-type": "text/html" }).end("Too many requests");
    if (request.url === "/weg") return void response.writeHead(404, { "content-type": "text/html" }).end("<p>Niet gevonden</p>");
    response.writeHead(200, { "content-type": "text/html" }).end("<p>Pagina</p>");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  const browser = await launchBrowser();
  try {
    const context = await browser.newContext();
    recordReceived(context, dir);
    const page = await context.newPage();
    for (const path of ["/a", "/a#deel", "/weg"]) await page.goto(`${origin}${path}`).then((response) => response?.finished());
    // The next page takes the answer of this one away, so it has to be kept before that.
    const until = async (path: string): Promise<void> => {
      for (let left = 200; left > 0 && !receivedIn(join(dir, "ontvangen")).some(({ url }) => url === `${origin}${path}`); left--) await page.waitForTimeout(50);
    };
    await until("/weg");
    await page.goto(`${origin}/a`);
    await until("/a");
    const kept = receivedIn(join(dir, "ontvangen"));
    assert.deepEqual(kept.map(({ url }) => url), [`${origin}/a`, `${origin}/weg`]);
    assert.equal(readFileSync(join(dir, "ontvangen", kept[0]!.file), "utf8"), "<p>Pagina</p>");
  } finally {
    await browser.close();
    server.closeAllConnections();
    server.close();
  }
});

test("without an agent of its own it prints the tasks, says what is wrong with an answer, and goes on when it is put right", async (t) => {
  const { run } = await site(t);
  const out = join(dirname(run), "bundel");
  const options = { source: run, out, choice: null };
  const first = await repairAll(options);
  assert.ok(first.state === "wacht" && first.tasks.length === 1);
  t.after(() => rmSync(dirname(dirname(first.tasks[0]!)), { recursive: true, force: true }));
  assert.deepEqual(await repairAll(options), first);
  assert.equal(basename(first.tasks[0]!), "opdracht.md");
  const task = readFileSync(first.tasks[0]!, "utf8");
  for (const word of [out, run, "D01"]) assert.ok(!task.includes(word), word);
  writeFileSync(join(dirname(first.tasks[0]!), "werk", "antwoord.json"), JSON.stringify({ bevindingen: [] }));
  const second = await repairAll(options);
  assert.ok(second.state === "wacht" && second.tasks.length === 0 && second.problems.some((problem) => problem.includes("G-1 staat er 0 keer in")));
});
