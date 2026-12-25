import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { exportWorkList, workList, workListCsv as csvOf, workListIssues as issuesOf, type AfterSigning } from "../src/commands/export.ts";
import { readEvaluation } from "../src/commands/sign.ts";
import { canonicalJson } from "../src/lib/canonical.ts";
import { mergeFindings } from "../src/lib/defects.ts";
import { summarise, type Evaluation, type ReportFinding } from "../src/lib/evaluation.ts";
import { deriveReport } from "../src/lib/report-markdown.ts";
import { exampleEvaluation } from "./fixtures/example-evaluation.ts";
import { weighed } from "./fixtures/weighed.ts";
import { tempDir } from "./temp-dir.ts";

const dir = tempDir("loep-export-");
after(() => rmSync(dir, { recursive: true, force: true }));

/** The example evaluation with one grey block that three criteria found, and one other finding with a comma and quotes in it. */
function evaluation(): Evaluation {
  const result = exampleEvaluation();
  const path = ["#menu > app-list > app-list-item:nth-of-type(2)", "div > a"];
  const finding = (criterion: string, extra: Partial<ReportFinding> = {}): ReportFinding => ({
    id: `T-${criterion}-1`,
    criterion,
    titleNl: "Huidige pagina in het menu alleen met een grijs vlak aangegeven",
    observedNl: "Het vlak is #d9dee5 op #f5f7f9 (1,2:1).",
    impactNl: "Wie slecht ziet, ziet niet waar hij is.",
    fixNl: "Geef het item een tweede kenmerk naast de kleur.",
    severity: "midden",
    owner: "design",
    component: "zijmenu",
    locations: [{ page: "P01", where: "zijmenu, het item van de huidige pagina" }],
    pagesAffected: "P01",
    evidence: [],
    targets: [{ page: "P01", path, state: null }],
    ...extra,
  });
  const findings: Record<string, ReportFinding[]> = {
    "1.4.1": [finding("1.4.1")],
    "1.4.3": [finding("1.4.3", { titleNl: "Tekst op het grijze vlak" })],
    "1.4.11": [finding("1.4.11", { titleNl: "Het grijze vlak steekt te weinig af" })],
    "2.4.4": [finding("2.4.4", { titleNl: 'Link "Lees meer", zonder doel', observedNl: "Drie links heten \"Lees meer\", zonder meer.", severity: "hoog", owner: "content", component: null, targets: [{ page: "P02", path: ["#nieuws > a"], state: null }], locations: [{ page: "P02", where: "#nieuws > a" }], pagesAffected: "P02" })],
  };
  for (const criterion of result.criteria) {
    criterion.findings = findings[criterion.id] ?? [];
    criterion.outcome = criterion.findings.length > 0 ? "failed" : criterion.outcome === "failed" ? "passed" : criterion.outcome;
  }
  result.summary = summarise(result.criteria);
  result.defects = mergeFindings(result);
  return result;
}

/** The repairs alone: the example also has criteria to check, which the tests below about them read. */
const repairs = (from: Evaluation) => workList(from).lines.filter((line) => line.kind === "herstellen");
const workListCsv = (from: Evaluation): string => csvOf(repairs(from));
const workListIssues = (from: Evaluation) => issuesOf(from, repairs(from));

/** The fields of a CSV text, as RFC 4180 reads them. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [[]];
  let field = "";
  let quoted = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') (field += '"'), index++;
      else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"') quoted = true;
    else if (char === ",") rows.at(-1)!.push(field), (field = "");
    else if (char === "\r" && text[index + 1] === "\n") rows.at(-1)!.push(field), (field = ""), rows.push([]), index++;
    else field += char;
  }
  return rows.filter((row) => row.length > 0);
}

test("the CSV has a row per line of the work list: three findings on one element are one row with the three criteria", () => {
  const rows = parseCsv(workListCsv(evaluation()));
  assert.deepEqual(rows[0], ["gebrek", "titel", "ernst", "eigenaar", "hoofdcriterium", "criteria", "paginas", "onderdeel", "element", "wat_is_er_mis", "wie_heeft_er_last_van", "oplossing", "bevindingen", "groepen", "kerntaak", "soort", "hoe_na_te_gaan", "besluit"]);
  assert.equal(rows.length, 3, "a header and two lines");
  // The heaviest first, as in the report.
  const [link, block] = rows.slice(1);
  assert.deepEqual([link![2], link![4], link![5], link![9]], ["hoog", "2.4.4", "2.4.4", 'Drie links heten "Lees meer", zonder meer.'], "a comma and quotes survive");
  assert.equal(link![1], 'Link "Lees meer", zonder doel');
  assert.deepEqual([block![1], block![2], block![3], block![4], block![5], block![6], block![7]], ["Huidige pagina in het menu alleen met een grijs vlak aangegeven", "midden", "design", "1.4.1", "1.4.1 1.4.3 1.4.11", "P01", "zijmenu"]);
  assert.equal(block![12], "T-1.4.1-1 T-1.4.3-1 T-1.4.11-1");
  // Without a weighing: what the judge wrote, and no groups or core task.
  assert.deepEqual([block![10], block![13], block![14]], ["Wie slecht ziet, ziet niet waar hij is.", "", ""]);
  assert.match(block![0]!, /^T-G-[0-9a-f]{4}$/);
});

test("a weighed work list names the groups with the worst that happens to each, and the core task", () => {
  const rows = parseCsv(workListCsv(weighed(evaluation())));
  // The grey block is heaviest now: one of its findings stops a group at a core task.
  const [block, link] = rows.slice(1);
  assert.deepEqual([block![1], block![2], block![14]], ["Huidige pagina in het menu alleen met een grijs vlak aangegeven", "blokkerend", "Een vergunning aanvragen"]);
  // Three findings, one line: a group stands once, with the worst of the three.
  assert.equal(block![13], "mensen die niet zien (kan dit niet); mensen die slecht zien (alleen met een omweg); alle bezoekers (kost extra moeite); mensen die kleuren niet onderscheiden (kost extra moeite)");
  assert.ok(block![10]!.startsWith("Mensen die niet zien kunnen dit niet gebruiken. Ze gaan met de schermlezer van kop naar kop door de pagina. Het onderdeel heeft geen naam, dus ze weten niet wat het is. "), block![10]);
  // No group hindered: still a line of the work list, on the lowest step.
  assert.deepEqual([link![2], link![10], link![13], link![14]], ["laag", "Uit de bevindingen blijkt geen gevolg voor een groep bezoekers. Het blijft een afwijking van de norm.", "", ""]);
  const issue = workListIssues(weighed(evaluation())).find((entry) => entry.title.startsWith("Huidige pagina"))!;
  assert.ok(issue.body.includes("- Ernst: blokkerend\n") && issue.body.includes("- Kerntaak: Een vergunning aanvragen\n"));
  assert.ok(issue.body.includes("## Wie heeft er last van\n\nMensen die niet zien kunnen dit niet gebruiken. "));
});

test("the issues have a title and a body per line, and export writes them to files or standard output, never into the run", async () => {
  const blocks = workListIssues(evaluation());
  assert.equal(blocks.length, 2);
  const block = blocks.find((entry) => entry.title.startsWith("Huidige pagina"))!;
  assert.ok(block.body.includes("- WCAG-succescriteria: 1.4.1 (hoofdcriterium), raakt ook 1.4.3, 1.4.11"));
  assert.ok(block.body.includes("## Oplossing\n\nGeef het item een tweede kenmerk naast de kleur."));
  assert.ok(block.body.includes("- T-1.4.11-1 onder 1.4.11: Het grijze vlak steekt te weinig af"));
  assert.equal((block.body.match(/^- P01 \(/gm) ?? []).length, 1, "the same place named by three findings stands once");

  writeFileSync(join(dir, "evaluation.json"), canonicalJson(evaluation()));
  const csv = await exportWorkList({ run: dir, format: "csv" });
  assert.equal(csv.text!.split("\r\n")[0], "gebrek,titel,ernst,eigenaar,hoofdcriterium,criteria,paginas,onderdeel,element,wat_is_er_mis,wie_heeft_er_last_van,oplossing,bevindingen,groepen,kerntaak,soort,hoe_na_te_gaan,besluit");
  const out = join(dir, "issues");
  const written = await exportWorkList({ run: dir, format: "issues", out });
  assert.deepEqual([written.repairs, written.written.length], [2, 2 + written.checks]);
  // The evaluation as it was read from the file, as render reads it: its hash is the one the report shows.
  const read = workListIssues(await readEvaluation(join(dir, "evaluation.json")))[1]!;
  const file = readFileSync(written.written.find((path) => path.endsWith(`${read.id}.md`))!, "utf8");
  assert.equal(file.split("\n")[0], `# ${read.title}`);
  assert.equal(file.split("\n").slice(2).join("\n"), read.body);
  assert.ok(read.body.includes(`evaluatie ${deriveReport(await readEvaluation(join(dir, "evaluation.json"))).hashShort}.`), "the issue names the version of the evaluation as the report does");
  await assert.rejects(exportWorkList({ run: dir, format: "xlsx" }), /export verwacht --format csv of issues/);
});

/** The example with one criterion of each kind of open point, and nothing else open. */
function withOpenPoints(): Evaluation {
  const result = evaluation();
  const open: Record<string, string[]> = {
    "1.2.5": ["mens nodig: Luister op P02 of de audiodescriptie vertelt wat er in beeld gebeurt."],
    "2.2.1": ["proef werkte niet: de sessieproef stopte na een minuut."],
    "3.3.4": ["versturen niet toegestaan: het formulier op P03 is niet verstuurd.", "keuze nodig: Is de aanvraag juridisch bindend?"],
  };
  for (const criterion of result.criteria) {
    const points = open[criterion.id];
    criterion.outcome = points ? "cantTell" : criterion.outcome === "cantTell" || criterion.outcome === "untested" ? "passed" : criterion.outcome;
    criterion.missingNl = points ?? [];
    delete criterion.limitsNl;
  }
  result.summary = summarise(result.criteria);
  return result;
}

test("after the repairs stands what somebody has to check, with how; what waits for a new measurement is named apart (#339)", () => {
  const { lines, leftOutNl } = workList(withOpenPoints());
  assert.deepEqual(lines.map((line) => [line.kind, line.mainCriterion]), [["herstellen", "2.4.4"], ["herstellen", "1.4.1"], ["nagaan", "1.2.5"], ["nagaan", "3.3.4"]]);
  const [listen, send] = lines.slice(2);
  assert.deepEqual([listen!.id, listen!.severity, listen!.pages], ["nagaan-1.2.5", null, ["P02"]]);
  assert.deepEqual(listen!.observedNl, ["Luister op P02 of de audiodescriptie vertelt wat er in beeld gebeurt."]);
  assert.match(listen!.checkNl.join(" "), /https:\/\/www\.w3\.org\/.*audit answer --run <run> --criterion 1\.2\.5/);
  assert.equal(send!.observedNl.length, 2, "one line per criterion, with every point");
  assert.match(send!.checkNl.join(" "), /voor aan wie daarover gaat.*zodra dat mag/);
  assert.deepEqual(leftOutNl, ["1 criterium (2.2.1): open door het onderzoek zelf, dat vraagt een nieuwe meting en geen werk van het team"]);

  const rows = parseCsv(csvOf(lines));
  assert.deepEqual([rows[1]![15], rows[3]![2], rows[3]![15]], ["herstellen", "", "nagaan"]);
  const issue = issuesOf(withOpenPoints(), lines).find((entry) => entry.id === "nagaan-1.2.5")!;
  assert.match(issue.body, /^- Soort: nagaan\n/);
  assert.match(issue.body, /## Wat na te gaan is\n\nLuister op P02.*\n\n## Hoe na te gaan\n\n- /);
  assert.ok(!/Ernst|Gebrek:|## Oplossing|## Bevindingen/.test(issue.body), "nothing empty and nothing that only a defect has");
});

test("a criterion a person found failing is a repair, though no instrument has a finding for it (#339)", () => {
  const result = withOpenPoints();
  const criterion = result.criteria.find((entry) => entry.id === "1.2.5")!;
  Object.assign(criterion, { outcome: "failed", missingNl: [], established: { by: "person", noteNl: "Vastgesteld door een persoon." }, answers: [{ pointNl: "mens nodig: Luister", didNl: "Beluisterd op P02: de beschrijving ontbreekt", outcome: "failed", role: "toetser", answeredAt: "2026-12-01T10:00:00Z" }] });
  const line = workList(result).lines.find((entry) => entry.mainCriterion === "1.2.5")!;
  assert.deepEqual([line.kind, line.pages, line.observedNl], ["herstellen", ["P02"], ["Beluisterd op P02: de beschrijving ontbreekt (functie: toetser)"]]);
});

test("after signing only what is left to do stands on the list: a decision and a recheck both count (#339)", () => {
  const result = withOpenPoints();
  const [link, block] = repairs(result);
  const decision = (id: string, kind: string, date: string | null = null) => ({ defect: { id, titleNl: "", mainCriterion: "" }, decision: kind, whatNl: "De beheerder paste het aan", date, alternativeNl: null, name: "Voorbeeld", role: "beheerder", decidedAt: "2026-12-02T10:00:00Z", sealSha256: "0" }) as AfterSigning["decisions"][number];
  const recheck = (finding: string, outcome: "opgelost" | "nog aanwezig", measuredAt = "2026-12-03T10:00:00Z") => ({ finding, outcome, measuredAt });
  const kinds = (after: AfterSigning) => workList(result, after).lines.filter((line) => line.findings.length > 0).map((line) => [line.id, line.kind]);
  const both = [[link!.id, "herstellen"], [block!.id, "herstellen"]];
  const ids = block!.findings.map((finding) => finding.id);

  assert.deepEqual(kinds({ decisions: [], rechecks: [] }), both);
  assert.deepEqual(kinds({ decisions: [decision(link!.id, "gepland", "2027-03-01"), decision(block!.id, "onbesloten")], rechecks: [] }), both);
  assert.match(workList(result, { decisions: [decision(link!.id, "gepland", "2027-03-01")], rechecks: [] }).lines[0]!.decisionNl, /^Herstel gepland \(1 maart 2027\): De beheerder/);
  // Said to be repaired, and nobody measured all of it: something to check, after the repairs.
  const solved = decision(block!.id, "opgelost");
  assert.deepEqual(kinds({ decisions: [solved], rechecks: [] }), [both[0], [block!.id, "nagaan"]]);
  assert.deepEqual(kinds({ decisions: [solved], rechecks: [recheck(ids[0]!, "opgelost")] }), [both[0], [block!.id, "nagaan"]]);
  // The latest recheck counts: still there is a repair again, gone everywhere is no work any more.
  assert.deepEqual(kinds({ decisions: [solved], rechecks: [recheck(ids[0]!, "opgelost"), recheck(ids[0]!, "nog aanwezig", "2026-12-04T10:00:00Z")] }), both);
  assert.deepEqual(kinds({ decisions: [solved], rechecks: ids.map((id) => recheck(id, "opgelost")) }), [both[0]]);
  const declined = workList(result, { decisions: [decision(link!.id, "zienswijze"), solved], rechecks: ids.map((id) => recheck(id, "opgelost")) });
  assert.deepEqual(declined.lines.map((line) => line.kind), ["nagaan", "nagaan"]);
  assert.match(declined.leftOutNl.join("\n"), new RegExp(`1 gebrek \\(${block!.id}\\): opgelost, en dat is nagemeten\\n1 gebrek \\(${link!.id}\\): de organisatie besloot`));
  // The run is signed: an answer would break the seal.
  assert.ok(!declined.lines[0]!.checkNl.join(" ").includes("audit answer"));
});
