import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { sweepAtOnce, withSpacing } from "../lib/atonce.ts";
import { canonicalJson, readJson, sha256, writeJson } from "../lib/canonical.ts";
import { countByKind, documentScopeNl, evaluationDocuments, omittedByPageLimit, siteDocuments } from "../lib/documents.ts";
import { aiGeneratedMark, allCriteriaSorted, resolveCriterion, summarise, type Evaluation } from "../lib/evaluation.ts";
import { assessCriterion, assessPartitionedEvidence, assessTextContrast, reviewAssessmentOverlaps, type Assessment } from "../lib/fast-assessment.ts";
import { collectContentProbes, loadContentProbes } from "../lib/fast-content-probes.ts";
import { diagramContrast } from "../lib/fast-diagram-contrast.ts";
import { documentExcerpts, fastDossier, pageTextEvidence } from "../lib/fast-dossier.ts";
import { evidenceLookup } from "../lib/fast-evidence.ts";
import { discoverFastSite, repairFastSite } from "../lib/fast-explore.ts";
import { fastFollowups } from "../lib/fast-followups.ts";
import { loadFocusObscuration, measureFocusObscuration } from "../lib/fast-focus-evidence.ts";
import { loadFocusedReplay, loadReplayEvidence, measurePriorLeads, recheckDocuments } from "../lib/fast-replay.ts";
import { applyFocusedRecheck, FOCUSED_REPLAY_SOURCE, newFocusedCases } from "../lib/fast-recheck.ts";
import { loadSharedProbes, publicSurface, sharedBrowserProbes } from "../lib/fast-probes.ts";
import { expandFastSample, freshImageDocumentLinks } from "../lib/fast-sample.ts";
import { documentByteLimit } from "./documents.ts";
import { loadVisualEvidence, measureImages } from "../lib/fast-vision.ts";
import { isAssessmentTimeout, loadAuditRunner, type AuditRunner } from "../lib/fast-runner.ts";
import { loadPageReviews, pageReviews, reviewAsCollected } from "../lib/fast-page-review.ts";
import { pdfLayouts, pdfViewerTitles } from "../lib/fast-pdf-layout.ts";
import { loginNl } from "../lib/login.ts";
import { type Manifest, stepStart, writeManifest } from "../lib/manifest.ts";
import { excludedPathNl, pagesInScopeNl, siteOrigins, thirdPartiesOutOfScopeNl } from "../lib/origins.ts";
import { loadAllProcedures } from "../lib/procedures.ts";
import { purposeForRun } from "../lib/purpose.ts";
import { fixedReadsLog, fixedReadsOfSweep, fixedReadsUsed, readsAllowedNl, refusedReadsLog, setRunReads, useRunFixedReads } from "../lib/reads.ts";
import { loadRun, type PageData } from "../lib/rundata.ts";
import { sampleSearchTerms, textHasTerm } from "../lib/searchterm.ts";
import { approvedReads, frameStanding, type SiteModel } from "../lib/sitemodel.ts";
import { WRITES_BLOCKED_NL, writesAllowedNl } from "../lib/writes.ts";
import { setRunBlockade } from "../session/blockade.ts";
import { setRunScope } from "../session/safety.ts";
import type { Sample, SampleItem } from "./sample.ts";
import { normaliseUrl, type Inventory } from "./inventory.ts";
import { readVersionAccuracy, sitePrefix } from "./evaluate.ts";
import { gateChecks } from "./gate.ts";
import { mergeInto } from "./merge.ts";
import { render } from "./render.ts";
import { writeEvaluation } from "./sign.ts";
import { sweepStep, type SweepOptions, type SweepStep } from "./sweep.ts";
import { checkSeal, seal } from "./verify.ts";

const CLI = fileURLToPath(new URL("../cli.ts", import.meta.url));
const describe = (line: string) => process.stderr.write(`${line}\n`);
const DETAIL_CRITERIA = new Set(["1.1.1", "1.2.1", "1.2.2", "1.2.3", "1.2.4", "1.2.5", "1.3.1", "1.3.2", "1.3.3", "1.4.1", "1.4.3", "1.4.4", "1.4.10", "1.4.11", "1.4.12", "1.4.13", "2.4.2", "2.4.3", "2.4.4", "2.4.6", "2.4.7", "2.5.3", "2.5.8", "3.1.1", "3.1.2", "3.2.2", "3.2.6", "3.3.1", "3.3.2", "3.3.3", "4.1.2", "4.1.3"]);
const DENSE_CRITERIA = new Set(["1.3.1", "1.3.2", "1.4.3", "2.4.4", "2.5.8", "3.1.2"]);

interface Options {
  run: string;
  name: string;
  organisation: string | null;
  concurrency: number;
  runner: AuditRunner;
  checkpoint: string;
  reference?: string | null;
  resume?: boolean;
}

function step(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/(?:_API_KEY|_ACCESS_TOKEN|_AUTH_TOKEN)$/.test(key)));
    const child = spawn(process.execPath, [CLI, "audit", ...args], { stdio: "inherit", env });
    child.once("error", reject);
    child.once("exit", (code, signal) => code === 0 ? resolve() : reject(new Error(`${args[0]} stopte (${signal ?? code})`)));
  });
}

async function copyModel(source: string, run: string, origin: string, reference: string | null): Promise<void> {
  const path = join(source, "site.json");
  const { acceptedGaps: _acceptedGaps, ...model } = await readJson<SiteModel>(path);
  if (new URL(model.baseUrl).origin !== origin) throw new Error("Het sitemodel is voor een andere site.");
  if (reference) {
    const inventory = await readJson<Inventory>(join(run, "inventory.json"));
    const pages = new Set(inventory.pages.map(({ url }) => url));
    model.pageTypes = model.pageTypes.map((entry) => ({ ...entry, pages: entry.pages.filter((url) => pages.has(url)) }));
    const oldInventory = await readJson<Inventory>(join(reference, "inventory.json"));
    // The fixed page list can choose a different word from the full crawl. Keep the old
    // search stimulus when it occurs on a page that was just inventoried.
    const term = model.searchTerm?.term ?? oldInventory.searchTerm;
    if (term) {
      for (const page of inventory.pages) {
        if (page.status !== 200) continue;
        const content = await readFile(join(run, "pages", page.slug, "snapshot.txt"), "utf8").catch(() => "");
        if (!textHasTerm(content, term)) continue;
        model.searchTerm = { term, page: page.url };
        break;
      }
    }
  }
  await writeJson(join(run, "site.json"), model);
  const recipes = join(source, "recipes");
  if (!existsSync(recipes)) return;
  await mkdir(join(run, "recipes"), { recursive: true });
  for (const entry of await readdir(recipes, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith(".json")) await copyFile(join(recipes, entry.name), join(run, "recipes", entry.name));
  }
}

async function measureLeads(run: string, sample: Sample, reference: string, atOnce: number): Promise<void> {
  const startedAt = stepStart();
  const result = await measurePriorLeads(run, reference, sample, atOnce);
  await writeManifest(run, { command: "fast-replay", startedAt, trials: result.trials, completed: result.measured });
  describe(`Hermeting: ${result.measured} van ${result.trials} proeven opnieuw gemeten.`);
}

async function parallelPasses(work: Promise<void>[]): Promise<void> {
  const results = await Promise.allSettled(work);
  const failure = results.find((result) => result.status === "rejected");
  if (failure) throw failure.reason;
}

function pageMilestone<K extends "facts" | "tabwalk">(sample: Sample) {
  type Value = PageData[K] | null;
  const pending = new Map<string, { ready: Promise<Value>; note: (value: Value) => void }>();
  for (const { slug } of sample.items) {
    let note!: (value: Value) => void;
    const ready = new Promise<Value>((resolve) => { note = resolve; });
    pending.set(slug, { ready, note });
  }
  return {
    ready: (item: SampleItem): Promise<Value> => pending.get(item.slug)?.ready ?? Promise.resolve(null),
    finish: () => { for (const { note } of pending.values()) note(null); },
    note: (item: SampleItem, value: Value) => pending.get(item.slug)?.note(value),
  };
}

export async function measureSample(run: string, sample: Sample, atOnce: number, reference: string | null, runner: AuditRunner, documentMaxBytes: number): Promise<void> {
  const measure = async (command: SweepStep, lanes: number, pipeline: Pick<SweepOptions, "parallelStates" | "afterCollect" | "milestones" | "statePipeline" | "parallelViewports"> = {}): Promise<void> => {
    describe(`Snelle veegronde: ${command}`);
    const lines = await sweepStep(command, { run, atOnce: lanes, sampleFocusImages: true, fastContrast: true, documentMaxBytes, ...pipeline });
    for (const line of lines) describe(line);
  };
  const auxiliary = async (lanes: number): Promise<void> => {
    let startedAt = stepStart();
    await sharedBrowserProbes(run, sample, lanes, atOnce >= 12);
    await writeManifest(run, { command: "fast-probes", startedAt, pages: sample.items.length });
    startedAt = stepStart();
    const readings = await collectContentProbes(run, sample, lanes);
    await writeManifest(run, { command: "fast-content-probes", startedAt, pages: readings.length });
    if (reference) await measureLeads(run, sample, reference, lanes);
  };
  const images = async (): Promise<void> => {
    const startedAt = stepStart();
    const data = await loadRun(run);
    const [evidence] = await Promise.all([measureImages(data, runner), ...(atOnce >= 12 ? [measureFocusObscuration(data)] : [])]);
    await writeManifest(run, { command: "fast-images", startedAt, measured: evidence.items.length, skipped: evidence.skipped });
  };
  const walkPages = async (): Promise<void> => {
    const startedAt = stepStart();
    const reviews = await pageReviews(await loadRun(run), runner);
    await writeManifest(run, { command: "fast-page-review", startedAt, pages: reviews.length, candidates: reviews.reduce((count, review) => count + review.candidates.length, 0), failed: reviews.filter(({ error }) => error).length });
  };
  const auxiliaryLanes = 4;
  const viewportCompanions = 4;
  // Collect and interactive state probes run side by side. Keep room for auxiliary work and the extra long-page viewports.
  const measurementLanes = Math.min(8, Math.max(4, Math.floor((atOnce - 2 * auxiliaryLanes - viewportCompanions) / 2)));
  const settings = sweepAtOnce(run, Math.min(atOnce, measurementLanes));
  useRunFixedReads(run);
  setRunReads(approvedReads(run), refusedReadsLog(run, "fast"), fixedReadsLog(run, "fast"));
  setRunBlockade(run);
  setRunScope(run);
  await withSpacing({ ...settings, atOnce }, async () => {
    const lanes = settings.atOnce;
    const spare = Math.min(auxiliaryLanes, atOnce - lanes);
    if (spare > 0) {
      const additionalProbes = auxiliary(spare);
      if (!reference) {
        const viewportSlots = Math.min(2, Math.floor((atOnce - 2 * (lanes + spare)) / 2));
        let parallelViewports: Set<string> | undefined;
        if (viewportSlots > 0) {
          const inventory = await readJson<Inventory>(join(run, "inventory.json"));
          const words = new Map(inventory.pages.map((page) => [page.url, page.words ?? 0]));
          parallelViewports = new Set(sample.items.filter(({ url }) => (words.get(url) ?? 0) >= 5_000)
            .sort((a, b) => words.get(b.url)! - words.get(a.url)!).slice(0, viewportSlots).map(({ slug }) => slug));
        }
        let openContrast!: () => void;
        let rejectContrast!: (error: unknown) => void;
        const available = new Promise<void>((resolve, reject) => { openContrast = resolve; rejectContrast = reject; });
        const early = atOnce >= lanes * 2 + spare;
        const facts = pageMilestone<"facts">(sample);
        const arrows = pageMilestone<"tabwalk">(sample);
        const documents = measure("documents", 1);
        const startedAt = stepStart();
        const pageReview = early ? reviewAsCollected(run, sample, runner, documents) : null;
        const collected = measure("collect", lanes, {
          parallelViewports,
          parallelStates: { after: additionalProbes, atOnce: spare, onComplete: openContrast },
          ...(early ? { milestones: { facts: facts.note, arrows: arrows.note, ...(pageReview ? { page: pageReview.note } : {}) } } : {}),
        }).catch((error: unknown) => {
          rejectContrast(error);
          throw error;
        }).finally(() => {
          facts.finish();
          arrows.finish();
        });
        const states = early
          ? measure("states", lanes, { statePipeline: { facts: facts.ready, arrows: arrows.ready, collected } })
          : collected.then(() => measure("states", lanes));
        const contrast = atOnce >= 2 * (lanes + spare)
          ? measure("contrast", spare, { afterCollect: collected })
          : available.then(() => measure("contrast", spare, { afterCollect: collected }));
        void available.catch(() => undefined);
        const pageCandidates = collected.then(async () => {
          if (!pageReview) return walkPages();
          const reviews = await pageReview.finish();
          await writeManifest(run, { command: "fast-page-review", startedAt, pages: reviews.length, candidates: reviews.reduce((count, review) => count + review.candidates.length, 0), failed: reviews.filter(({ error }) => error).length });
        });
        await parallelPasses([
          additionalProbes, documents, pageCandidates,
          contrast,
          states, collected.then(images),
        ]);
        return;
      }
      await parallelPasses([measure("collect", lanes, { parallelStates: { after: additionalProbes, atOnce: spare } }), additionalProbes, measure("documents", 1)]);
      await parallelPasses([measure("states", lanes), measure("contrast", spare), images(), walkPages()]);
      return;
    }
    await measure("collect", lanes);
    await measure("contrast", lanes);
    await measure("states", lanes);
    await measure("documents", 1);
    await auxiliary(lanes);
    await images();
    await walkPages();
  });
}

/** Judge new or previously stored public evidence without starting a browser per criterion. */
export async function fastEvaluate(options: Options): Promise<Evaluation> {
  const startedAt = stepStart();
  const { run: runDir, runner } = options;
  const run = await loadRun(runDir);
  const recordedScope = Boolean(run.writes || run.login);
  useRunFixedReads(runDir);
  const usedFixedReads = fixedReadsUsed([fixedReadsOfSweep(runDir)]);
  const readsOfRun = [
    ...(run.reads ?? []).map(({ method, origin, path, service, reasonNl }) => ({ method, origin, path, service, reasonNl })),
    ...usedFixedReads.map((rule) => ({ method: rule.method, origin: rule.origin, path: rule.path, reasonNl: rule.reasonNl, fixed: true as const, ...("query" in rule && rule.query ? { query: rule.query } : {}), ...("extra" in rule && rule.extra ? { extra: true as const } : {}) })),
  ];
  if (!run.states || !run.contrast || run.pages.length === 0) throw new Error("Eerst collect, contrast, states en documents meten met audit sweep.");
  if (run.pages.length * 2 < run.sample.items.length) throw new Error("Minder dan de helft van de steekproef kon worden gemeten.");
  const manifest = await readJson<Manifest>(join(runDir, "manifest.json"));
  const steps = new Set(manifest.steps.map(({ command }) => command));
  const collection = manifest.steps.findLast(({ command }) => command === "collect");
  const sampledFocus = collection?.focusImages === "representative-styles";
  if (["collect", "contrast", "states", "documents"].some((command) => !steps.has(command))) throw new Error("De veegronde is onvolledig.");
  const catalogue = loadAllProcedures();
  if (catalogue.invalid.length || catalogue.missing.length) throw new Error("De procedures zijn onvolledig of ongeldig.");
  const [surface, probes, replay, focused, excerpts, visual, pageWalks, focusEvidence, browser, pdf, diagrams, pageText, pdfTitles] = await Promise.all([
    publicSurface(runDir, run.inventory, run.sample, !recordedScope), loadSharedProbes(runDir), loadReplayEvidence(runDir), loadFocusedReplay(runDir), documentExcerpts(run), loadVisualEvidence(runDir), loadPageReviews(runDir), loadFocusObscuration(runDir),
    loadContentProbes(runDir), pdfLayouts(run), diagramContrast(run), pageTextEvidence(run), pdfViewerTitles(run).catch(() => []),
  ]);
  const coverage = gateChecks(run);
  await writeJson(join(runDir, "fast-coverage.json"), coverage);
  const replayedDocuments = options.reference ? await recheckDocuments(run, options.reference, replay, excerpts) : 0;
  if (focused && (!options.reference || !focused.selected?.length || focused.previousDate !== (await readJson<Evaluation>(join(options.reference, "evaluation.json"))).evaluatedAt)) {
    throw new Error("Gerichte hermetingen vragen hetzelfde referentieonderzoek en een selectie van bevindingen.");
  }
  if (focused && options.reference) await recheckDocuments(run, options.reference, focused, excerpts);
  const criteria = allCriteriaSorted();
  const procedures = new Map(catalogue.procedures.map((procedure) => [procedure.id, procedure]));
  const prefix = sitePrefix(options.name);
  const results = new Map<string, { evaluation: ReturnType<typeof resolveCriterion>; assessment: Assessment }>();
  const queue = [...criteria];
  // Let the larger assessments overlap the other criteria. The report uses catalogue order below.
  const priority = (id: string) => Number(DETAIL_CRITERIA.has(id)) + Number(options.concurrency > 1 && DENSE_CRITERIA.has(id));
  queue.sort((a, b) => priority(b.id) - priority(a.id));
  const assessmentDir = join(runDir, "gedeeld-bewijs");
  await mkdir(assessmentDir, { recursive: true, mode: 0o700 });
  const settingsPath = join(assessmentDir, "beoordelingsinstellingen.json");
  const settings = { checkpoint: options.checkpoint, evidence: runner.capabilities?.evidence === true, images: runner.capabilities?.images === true };
  if (options.resume) {
    const previousSettings = await readJson(settingsPath).catch(() => null);
    if (canonicalJson(previousSettings) !== canonicalJson(settings)) {
      throw new Error("Hervat de beoordeling met dezelfde beoordelingsadapter en instellingen.");
    }
  } else {
    await Promise.all(criteria.map(({ id }) => rm(join(assessmentDir, `${id}.json`), { force: true })));
    await writeJson(settingsPath, settings);
  }
  let resumed = 0;
  const retry: typeof queue = [];
  const followups = runner.capabilities?.evidence ? fastFollowups(run) : undefined;
  const judgeNext = async (afterTimeout: boolean): Promise<void> => {
    while (queue.length > 0) {
      const criterion = queue.shift()!;
      const procedure = procedures.get(criterion.id)!;
      const dossier = fastDossier(run, procedure, surface, probes, replay, excerpts, visual, true, focusEvidence, { browser, pdf, diagrams, pageText, pdfTitles, readRules: readsOfRun });
      if (criterion.id === "4.1.2" && usedFixedReads.length) {
        dossier.sources.push({ ref: "loggedReadRules", data: usedFixedReads.map(({ id, method, origin, path, reasonNl }) => ({ rule: id, method, origin, path, reasonNl })) });
      }
      const candidates = pageWalks.flatMap(({ page, candidates }) => candidates.filter((candidate) => candidate.criterion === criterion.id).map(({ issueNl, evidence }) => ({ page, issueNl, evidence })));
      if (candidates.length) dossier.sources.push({ ref: "pageReviewCandidates", data: candidates });
      const focusedCases = focused?.criteria[criterion.id];
      if (focusedCases?.length) dossier.sources.push({ ref: FOCUSED_REPLAY_SOURCE, data: focusedCases });
      const dossierPath = join(assessmentDir, `${criterion.id}-dossier.json`);
      const verdictPath = join(assessmentDir, `${criterion.id}.json`);
      const previous = options.resume ? await readJson<typeof dossier>(dossierPath).catch(() => null) : null;
      const comparable = previous && { ...previous, sources: previous.sources.filter(({ ref }) => ref !== "aanvullendMeetbewijs") };
      const previousVerdict = previous ? await readJson<Assessment>(verdictPath).catch(() => null) : null;
      const checkpointMatches = previousVerdict?.first?.criterion === criterion.id && previousVerdict?.final?.criterion === criterion.id;
      const reuse = checkpointMatches && comparable && canonicalJson(comparable) === canonicalJson(dossier);
      const ordinaryDossier = { ...dossier, sources: dossier.sources.filter(({ ref }) => ref !== FOCUSED_REPLAY_SOURCE) };
      const previousCases = comparable?.sources.find(({ ref }) => ref === FOCUSED_REPLAY_SOURCE)?.data as typeof focusedCases;
      const previousOrdinary = comparable && { ...comparable, sources: comparable.sources.filter(({ ref }) => ref !== FOCUSED_REPLAY_SOURCE) };
      const additions = !reuse && checkpointMatches && focusedCases?.length && previousOrdinary && canonicalJson(previousOrdinary) === canonicalJson(ordinaryDossier)
        ? newFocusedCases(previousCases ?? [], focusedCases, previousVerdict.recheck ?? [])
        : null;
      const extend = additions !== null && checkpointMatches && previous !== null;
      if (!reuse && !extend) await rm(verdictPath, { force: true });
      const live = DETAIL_CRITERIA.has(criterion.id) || focusEvidence && ["2.4.3", "2.4.11"].includes(criterion.id);
      const lookup = runner.capabilities?.evidence
        ? evidenceLookup(run, procedure, dossier, live && !afterTimeout ? followups : undefined, runner.capabilities?.images === true, afterTimeout ? 1 : 3) : undefined;
      const began = performance.now();
      let assessment: Assessment;
      let reviewedOrdinary: Assessment | undefined;
      try {
        if (reuse) assessment = previousVerdict;
        else {
          if (extend) {
            const supplemental = previous.sources.find(({ ref }) => ref === "aanvullendMeetbewijs");
            if (supplemental) dossier.sources.push(supplemental);
          }
          const partitioned = criterion.id === "1.4.3" ? assessTextContrast : assessPartitionedEvidence;
          const partLookup = !afterTimeout && runner.capabilities?.evidence
            ? (part: typeof ordinaryDossier) => evidenceLookup(run, procedure, part, undefined, runner.capabilities?.images === true, 1)
            : undefined;
          const parts = extend ? null : await partitioned(runner, procedure, ordinaryDossier, partLookup);
          const ordinary = extend ? previousVerdict : parts ?? await assessCriterion(runner, procedure, ordinaryDossier, lookup, afterTimeout);
          reviewedOrdinary = ordinary;
          const currentSupplement = ordinaryDossier.sources.find(({ ref }) => ref === "aanvullendMeetbewijs");
          if (!extend && currentSupplement) dossier.sources.push(currentSupplement);
          assessment = await applyFocusedRecheck(runDir, runner, procedure, dossier, ordinary, additions ?? undefined);
          if (!options.reference && !parts && !afterTimeout) assessment = await reviewAssessmentOverlaps(runner, assessment);
        }
      } catch (error) {
        if (!isAssessmentTimeout(error)) throw error;
        if (!afterTimeout) {
          retry.push(criterion);
          describe(`${criterion.id} overschreed de beoordelingstijd. Dit criterium wordt afzonderlijk opnieuw beoordeeld.`);
          continue;
        }
        const missingNl = "proef werkte niet: De beoordeling van het beschikbare meetbewijs overschreed tweemaal de beoordelingstijd.";
        const verdict = {
          criterion: criterion.id, rule: "Beoordeling niet afgerond", outcome: "cantTell" as const,
          summaryNl: "De beoordeling en de afzonderlijke herbeoordeling zijn niet binnen de beschikbare tijd afgerond.",
          missingNl: [missingNl],
          observations: [], findings: [],
        };
        assessment = reviewedOrdinary ? { ...reviewedOrdinary, final: { ...reviewedOrdinary.final, missingNl: [...(reviewedOrdinary.final.missingNl ?? []), missingNl] } }
          : { first: verdict, final: verdict,
          check: { outcome: false, contradicted: false, rejected: [], contradictions: [], seconds: 0, usage: null },
          modelSeconds: (performance.now() - began) / 1000, usage: [] };
      }
      const dossierHash = await writeJson(dossierPath, reuse ? previous : dossier);
      if (reuse) resumed++;
      const verdictHash = await writeJson(verdictPath, assessment);
      const evaluated = resolveCriterion({
        criterion,
        verdicts: { a: assessment.first, final: assessment.final },
        procedure: { version: procedure.version, sha256: procedure.sha256, class: procedure.class, limitsNl: procedure.limitsNl },
        provenance: { dossierSha256: dossierHash, verdictSha256: { a: null, b: null, final: verdictHash } },
      }, prefix);
      if (evaluated.established) evaluated.established.noteNl = assessment.modelSeconds === 0
        ? "De beslisregel is rechtstreeks toegepast op de opgenomen metingen."
        : "Het gedeelde dossier is beoordeeld. Een onafhankelijke ronde controleerde de onderbouwing aan hetzelfde meetbewijs.";
      evaluated.basis = evaluated.findings.length > 0 || evaluated.observations.length > 0 ? "measured" : "open";
      results.set(criterion.id, { evaluation: evaluated, assessment });
      const elapsed = (performance.now() - began) / 1000;
      describe(`${criterion.id} ${assessment.final.outcome}, ${assessment.final.findings.length} bevindingen, ${reuse ? "hergebruikt uit dezelfde run" : `${elapsed.toFixed(1)} s verstreken, ${assessment.modelSeconds.toFixed(1)} s beoordelingstijd`}`);
    }
  };
  const judgeQueue = (afterTimeout: boolean) => parallelPasses(Array.from({ length: Math.min(queue.length, options.concurrency) }, () => judgeNext(afterTimeout).catch((error: unknown) => {
    queue.length = 0;
    throw error;
  })));
  try {
    await judgeQueue(false);
    queue.push(...retry);
    await judgeQueue(true);
  } finally {
    await followups?.close();
  }
  const assessed = criteria.map(({ id }) => results.get(id)!.evaluation);
  const actionReadings = browser.flatMap((page) => "interactions" in page && page.interactions && !("error" in page.interactions) ? page.interactions.trials : []);
  const rechecked = [...results.values()].flatMap(({ assessment }) => assessment.recheck ?? []);
  if (rechecked.length) await writeJson(join(runDir, "gerichte-hermeting-uitkomsten.json"), rechecked);
  const origins = siteOrigins(run.inventory);
  const population = run.sample.documentPopulation;
  const documents = population ? evaluationDocuments(run.documents ?? [], population, catalogue.procedures.filter((procedure) => procedure.evidence.includes("documents")).map(({ id }) => id)) : null;
  const docScope = documentScopeNl(documents, origins, siteDocuments(run.inventory).elsewhere, omittedByPageLimit(run.inventory.skipped ?? []));
  const { siteModel, siteStates } = run;
  const measuredStates = siteModel && siteStates ? Object.fromEntries(run.pages.map((page) => {
    const type = siteModel.pageTypes.find((entry) => entry.pages.includes(page.item.url));
    return [page.label, siteStates.states.filter((state) => type && state.reached && state.pageTypes.includes(type.id)).map(({ id }) => id)];
  })) : undefined;
  const frames = siteModel?.frames.map((frame) => {
    const standing = frameStanding(frame);
    return { address: frame.address, descriptionNl: frame.descriptionNl, kindNl: standing.labelNl, standingNl: standing.standingNl, counts: standing.counts, reasonNl: frame.reasonNl ?? null, decidedBy: frame.decidedBy ?? null };
  });
  const toolchain = { toolbox: manifest.toolbox, browser: manifest.browser, runtime: manifest.runtime, packages: manifest.packages, rendering: manifest.rendering };
  const writesNl = run.writes ? writesAllowedNl(run.writes) : WRITES_BLOCKED_NL;
  const readsNl = readsAllowedNl(readsOfRun);
  const evaluation: Evaluation = {
    schema: "loep/evaluation/1",
    site: { baseUrl: run.inventory.baseUrl, name: options.name, organisation: options.organisation, ...(siteModel?.descriptionNl ? { descriptionNl: siteModel.descriptionNl } : {}), ...(origins.length > 1 ? { origins } : {}) },
    evaluatedAt: manifest.steps.findLast(({ command }) => command === "collect")?.at ?? new Date().toISOString(),
    purpose: purposeForRun(runDir),
    method: {
      name: "WCAG-EM",
      version: "1.0",
      url: "https://www.w3.org/TR/WCAG-EM/",
      typeNl: "Automatisch onderzoek met gedeeld meetbewijs, gevolgd door een beoordeling en bewijscontrole per criterium.",
      deviationsNl: [
        "De verzamelde metingen zijn automatisch beoordeeld per criterium. De onafhankelijke controle gebruikt dezelfde meetgegevens.",
        ...(followups ? [`Bij een deel van de criteria kan de beoordelaar aanvullende instrumentgegevens of metingen zonder formulierverzending binnen de steekproef opvragen. Aanvullende browserproeven afgerond: ${followups.count()}.`] : []),
        ...(recordedScope && !followups ? ["De beoordelaar heeft uitsluitend instrumentgegevens en beelden uit de afgelegde veegronde gebruikt."] : []),
        ...(pageWalks.length ? [`Voor ${pageWalks.filter(({ error }) => !error).length} webpagina’s is een afzonderlijke ronde uitgevoerd voor kandidaten die met de opgenomen meetregels aan de norm zijn getoetst.`] : []),
        run.sample.method === "fixed-list"
          ? "De eerdere steekproef is als vaste lijst opnieuw gemeten. De inventaris van deze run volgt die lijst en beslaat geen nieuwe steekproef van de volledige site."
          : "De bezochte pagina’s en geopende toestanden volgen uit de steekproef en het sitemodel.",
        ...(replay ? [`Eerdere bevindingen leverden aanknopingspunten voor gerichte hermetingen. Bij ${replay.measured} van ${replay.trials} geplande proeven lukte de hermeting.`] : []),
        ...(rechecked.length ? [`Bij ${rechecked.length} gerichte hermetingen is het actuele meetbewijs beoordeeld. Onafhankelijke controle bevestigde afwijkingen bij ${rechecked.filter(({ status }) => status === "confirmed").length} hermetingen en aanvullende waarnemingen bij ${rechecked.filter(({ status }) => status === "observed").length} hermetingen.`] : []),
        ...(replayedDocuments ? [`Voor ${replayedDocuments} opnieuw opgehaalde documenten was de SHA-256 gelijk. Eerdere aandachtspunten zijn beoordeeld met de actuele documentmetingen.`] : []),
        ...(sampledFocus ? [`De Tab-volgorde is gemeten tot het einde of de grens van ${Number(collection?.tabStopLimit ?? 250)} stops. Op lange pagina’s vergelijkt de pixelproef steekproeven van herhaalde focusstijlen.`] : []),
        ...(visual?.items.length ? [`Voor de beoordeling zijn ${visual.items.length} actuele uitsneden van afbeeldingen of documentpagina’s beschreven.`] : []),
        ...(browser.length ? [`Voor ${browser.length} pagina’s zijn schermstanden, responsive inhoud en de sluitbediening van de zoekresultaten gecontroleerd waar aanwezig.`] : []),
        ...(actionReadings.length ? [`De browser heeft ${actionReadings.filter((reading) => !("error" in reading)).length} interactieve proeven vastgelegd. De metingen bevatten de toestand vóór en na activering en waar van toepassing de daaropvolgende Tab-stappen.`] : []),
        ...(pdf.length ? [`Voor ${pdf.length} gelezen pdf-bestanden is de positie van de tekst, de inhoudsvolgorde en de bestemming van linkannotaties gemeten op de afgebeelde pagina’s.`] : []),
        "De proeven gebruiken Chromium. Er is geen menselijke schermlezerproef uitgevoerd.",
      ],
    },
    standards: { wcag: ["WCAG 2.2 niveau A en AA", "WCAG 2.1 niveau A en AA"], en301549: documents ? "EN 301 549 v3.2.1, hoofdstuk 9 en 10" : "EN 301 549 v3.2.1, hoofdstuk 9" },
    scope: {
      includedNl: [pagesInScopeNl(origins, run.inventory.baseUrl), ...docScope.includedNl],
      excludedNl: [thirdPartiesOutOfScopeNl([]), ...(run.inventory.excludedPaths ?? []).map(({ path, found }) => excludedPathNl(path, found)), ...docScope.excludedNl],
      ...(frames?.length ? { frames } : {}),
    },
    sample: run.sample,
    baseline: { browsers: [{ name: "Chromium (Chrome for Testing)", version: manifest.browser.version, engine: "Blink" }], assistiveTechnology: [], noteNl: "Browsermetingen, waaronder toetsenbordproeven en de toegankelijkheidsboom." },
    technologies: ["HTML", "CSS", "JavaScript", ...(run.pages.some((page) => page.facts.images.some(({ tag }) => tag === "svg")) ? ["SVG"] : [])],
    toolchain,
    aiGenerated: aiGeneratedMark({ model: "" }, assessed),
    versionAccuracy: readVersionAccuracy(manifest.toolbox.version),
    judgment: { model: "", rounds: ["beoordeling van gedeeld bewijs", "onafhankelijke controle van gedeeld bewijs"], promptTemplates: {} },
    criteria: assessed,
    summary: summarise(assessed),
    limitationsNl: [
      `Versturen van formulieren: ${writesNl}.`,
      ...(run.inventory.noFormSubmissions ? ["Formulieren, ook GET-formulieren, zijn binnen deze meting niet verzonden. Uitvoer en validatie na verzenden vallen buiten het gemeten bereik."] : []),
      ...(readsNl ? [`Leesverzoeken: ${readsNl}.`] : []),
      ...(run.login ? [`${loginNl(run.login)}.`] : []),
      "De controle beoordeelt dezelfde metingen. Bevindingen kunnen een aanvullende meting op de site nodig hebben.",
      ...(run.collectFailed ?? []).map(({ label, item }) => `${label} (${item.url}) kon tijdens de veegronde niet worden gemeten.`),
      ...docScope.limitationsNl,
    ],
    chain: { kind: "shared-evidence", gate: { sufficient: coverage.gaps.length === 0, checks: coverage.checks.length, checksPassed: coverage.checks.filter(({ ok }) => ok).length, exploreRounds: steps.has("fast-explore") ? 1 : 0, acceptedNl: [], limitationsNl: [...coverage.gaps, ...coverage.limitations].map(({ page, missingNl }) => page ? `${page}: ${missingNl}` : missingNl) }, writes: { allowed: Boolean(run.writes), noteNl: writesNl, ...(run.writes?.local ? { local: true as const } : {}) }, ...(readsOfRun.length ? { reads: readsOfRun } : {}) },
    ...(measuredStates ? { measuredStates } : {}),
    ...(documents ? { documents } : {}),
    signature: null,
  };
  await mergeInto(runDir, evaluation);
  await writeEvaluation(join(runDir, "evaluation.json"), evaluation);
  await writeManifest(runDir, { command: "fast-evaluate", startedAt, criteria: criteria.length, resumed, retried: retry.map(({ id }) => id), followupMeasurements: followups?.count() ?? 0, dossierSha256: sha256(JSON.stringify(assessed.map((entry) => entry.provenance.dossierSha256))) });
  return evaluation;
}

export async function fastCli(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      run: { type: "string" }, out: { type: "string" }, "site-model": { type: "string" }, "replay-from": { type: "string" }, "reuse-sample": { type: "boolean" }, "sample-from": { type: "string" },
      "replay-findings": { type: "string" },
      resume: { type: "boolean" },
      name: { type: "string" }, organisation: { type: "string" }, seed: { type: "string" },
      "max-pages": { type: "string", default: "200" }, "navigation-delay": { type: "string" }, "no-form-submissions": { type: "boolean", default: false },
      "at-once": { type: "string", default: "4" }, "assessment-at-once": { type: "string", default: "14" }, "document-max-mb": { type: "string" }, runner: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
    allowPositionals: true,
  });
  if (values.help) {
    process.stdout.write("loep audit fast <url> --out <run> --name <site> --runner <module> [--site-model <directory>] [--sample-from <previous-run>] [--replay-from <previous-run>] [--reuse-sample] [--document-max-mb <MiB>] [--no-form-submissions]\nloep audit fast --run <swept-run> --name <site> --runner <module> [--resume]\n\nBeoordeel alle criteria op gedeeld meetbewijs. Zonder --site-model verkent Loep de site opnieuw. --sample-from neemt de eerdere adressen en beschikbare zoekwoorden over voor een nieuwe meting. --no-form-submissions sluit ook verzending met GET uit. --at-once regelt de parallelle browsermetingen, --assessment-at-once de parallelle beoordelingen. Met --replay-from en --replay-findings <ids.json> beoordeelt Loep geselecteerde bevindingen aanvullend op het actuele bewijs.\n");
    return;
  }
  if (!values.name || (values.run ? positionals.length !== 0 || values.out || values["site-model"] : positionals.length !== 1 || !values.out)) {
    throw new Error("Gebruik audit fast <url> --out <run> --name <site>, of audit fast --run <swept-run> --name <site>.");
  }
  if (!values.runner) throw new Error("Geef de beoordelingsadapter op met --runner <module>.");
  if (values["reuse-sample"] && (values.run || !values["replay-from"])) throw new Error("--reuse-sample vraagt een nieuwe run en --replay-from <previous-run>.");
  if (values["sample-from"] && (values.run || values["reuse-sample"])) throw new Error("--sample-from vraagt een nieuwe run en kiest zelf de eerdere steekproef.");
  if (values["replay-findings"] && !values["replay-from"]) throw new Error("--replay-findings vraagt --replay-from <previous-run>.");
  if (values.resume && !values.run) throw new Error("--resume vraagt --run, met de adapter en het bewijs van dezelfde onderbroken beoordeling.");
  const atOnce = Number(values["at-once"]);
  if (!Number.isSafeInteger(atOnce) || atOnce < 1) throw new Error("--at-once moet een positief geheel getal zijn.");
  const concurrency = Number(values["assessment-at-once"]);
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) throw new Error("--assessment-at-once moet een positief geheel getal zijn.");
  if (values.run && values["document-max-mb"] !== undefined) throw new Error("Stel de documentgrens in bij een nieuwe audit of meet de documenten opnieuw met documents --run <run> --document-max-mb <MiB>.");
  if (values.run && values["no-form-submissions"]) throw new Error("Stel --no-form-submissions in bij een nieuwe audit of bij inventory, voordat de meting begint.");
  const documentMaxBytes = documentByteLimit(values["document-max-mb"]);
  const { runner, checkpoint } = await loadAuditRunner(values.runner);
  try {
    const run = resolve((values.run ?? values.out)!);
    const reference = values["replay-from"] ? resolve(values["replay-from"]) : null;
    let replayFindings: Set<string> | null = null;
    if (reference && values["replay-findings"]) {
      const selected = await readJson<unknown>(resolve(values["replay-findings"]));
      const baseline = await readJson<Evaluation>(join(reference, "evaluation.json"));
      const ids = new Set(baseline.criteria.flatMap(({ findings }) => findings.map(({ id }) => id)));
      if (!Array.isArray(selected) || !selected.length || selected.some((id) => typeof id !== "string" || !ids.has(id))) {
        throw new Error("--replay-findings vereist een JSON-lijst met bevinding-ID’s uit het referentieonderzoek.");
      }
      replayFindings = new Set(selected);
    }
    const startedAt = stepStart();
    if (!values.run) {
      if (existsSync(run)) throw new Error("Kies een nieuwe map voor --out.");
      const url = new URL(positionals[0]!);
      const inventoryArgs = ["inventory", url.href, "--out", run, "--max-pages", values["max-pages"], "--at-once", String(Math.min(atOnce, 12)),
        ...(values["navigation-delay"] === undefined ? [] : ["--navigation-delay", values["navigation-delay"]]),
        ...(values["no-form-submissions"] ? ["--no-form-submissions"] : [])];
      let previous: Sample | null = null;
      let searchStimuli: string[] = [];
      if (values["sample-from"]) previous = await readJson<Sample>(join(resolve(values["sample-from"]), "sample.json"));
      else if (values["reuse-sample"] && reference) {
        const audited = await readJson<Evaluation>(join(reference, "evaluation.json"));
        if (new URL(audited.site.baseUrl).origin !== url.origin) throw new Error("De eerdere steekproef is van een andere site.");
        previous = audited.sample;
      }
      if (previous) {
        const addresses = [...previous.items, ...(previous.documents ?? [])].map(({ url }) => url);
        if (!previous.items.length || addresses.some((address) => new URL(address).origin !== url.origin)) throw new Error("De eerdere steekproef is leeg of bevat adressen van een andere herkomst.");
        await mkdir(run, { recursive: true, mode: 0o700 });
        const path = join(run, "vaste-steekproef.txt");
        await writeFile(path, addresses.join("\n") + "\n");
        inventoryArgs.push("--urls", path);
        if (values["sample-from"]) {
          const sampleFrom = resolve(values["sample-from"]);
          const [priorInventory, priorModel] = await Promise.all([
            readJson<Inventory>(join(sampleFrom, "inventory.json")).catch(() => null),
            readJson<Pick<SiteModel, "searchTerm">>(join(sampleFrom, "site.json")).catch(() => null),
          ]);
          searchStimuli = sampleSearchTerms([...(previous.searchStimuli ?? []), priorModel?.searchTerm?.term, priorInventory?.searchTerm, ...(priorInventory?.searchTermAlternatives ?? [])]);
        }
      }
      await step(inventoryArgs);
      const currentInventory = await readJson<Inventory>(join(run, "inventory.json"));
      if (searchStimuli.length) {
        currentInventory.sampleSearchTerms = searchStimuli;
        await writeJson(join(run, "inventory.json"), currentInventory);
      }
      if (values["site-model"]) await copyModel(resolve(values["site-model"]), run, url.origin, previous ? reference : null);
      else await discoverFastSite(run, currentInventory, runner, atOnce);
      const checking = ["check-site", "--run", run, "--at-once", String(Math.min(atOnce, 4)), ...(atOnce >= 12 && !reference ? [] : ["--capture-components"])];
      try {
        await step(checking);
      } catch (error) {
        if (values["site-model"] || !existsSync(join(run, "site-check.json"))) throw error;
        await repairFastSite(run);
        await step(checking);
      }
      await step(["sample", "--run", run, ...(values.seed ? ["--seed", values.seed] : [])]);
      let sampled = await readJson<Sample>(join(run, "sample.json"));
      if (previous) {
        const startedAt = stepStart();
        const selected = new Set(sampled.items.map(({ url }) => url));
        const missed = previous.items.filter(({ url }) => !selected.has(url));
        if (missed.length) throw new Error(`De vaste steekproef mist ${missed.length} eerdere pagina’s; werk het sitemodel bij of draai een nieuwe inventaris.`);
        if (values["sample-from"] && selected.size !== new Set(previous.items.map(({ url }) => url)).size) throw new Error("De gemeten steekproef bevat extra pagina's.");
        const freshLinks = await freshImageDocumentLinks(previous.documents ?? [], url.origin);
        const documents = (previous.documents ?? []).map((document) => {
          const currentLinks = sampled.documents?.find(({ url }) => url === document.url)?.linkedFrom ?? [];
          const confirmed = freshLinks.get(normaliseUrl(document.url)) ?? [];
          return {
            ...document,
            reason: "eerder geselecteerd en opnieuw opgevraagd",
            bytes: null,
            lastModified: null,
            linkedFrom: [...confirmed, ...currentLinks.filter((entry) => !confirmed.some(({ page, text }) => page === entry.page && text === entry.text))],
          };
        });
        // A fixed page inventory need not rediscover every linked image: the explicit document
        // selection is the input and documents() will fetch its URLs again.
        const fixedSample: Sample = {
          ...sampled, documents,
          ...(searchStimuli.length ? { searchStimuli } : {}),
          note: `${sampled.items.length} webpagina’s en ${documents.length} documenten zijn opnieuw opgevraagd op de adressen uit de eerdere steekproef.`,
          documentPopulation: { onSite: documents.length, byKind: countByKind(documents), elsewhere: sampled.documentPopulation?.elsewhere ?? 0, notChosen: 0, notChosenByKind: {} },
        };
        await writeJson(join(run, "sample.json"), fixedSample);
        await writeManifest(run, { command: "fast-sample", startedAt, pages: fixedSample.items.length, documents: documents.length });
        sampled = fixedSample;
      } else if (!values["site-model"]) {
        const startedAt = stepStart();
        const [inventory, model] = await Promise.all([readJson<Inventory>(join(run, "inventory.json")), readJson<SiteModel>(join(run, "site.json"))]);
        const additional = await expandFastSample(run, inventory, model, sampled);
        if (additional !== sampled) {
          sampled = additional;
          await writeJson(join(run, "sample.json"), sampled);
          await writeManifest(run, { command: "fast-sample", startedAt, pages: sampled.items.length, documents: sampled.documents?.length ?? 0 });
        }
      }
      await measureSample(run, sampled, atOnce, replayFindings ? null : reference, runner, documentMaxBytes);
    } else if (existsSync(join(run, "evidence-index.json"))) {
      throw new Error("Kies een onbezegelde run voor een nieuwe beoordeling van het bewijs.");
    } else if (reference && !values.resume && !replayFindings) {
      await measureLeads(run, await readJson<Sample>(join(run, "sample.json")), reference, Math.min(4, atOnce));
    } else if (reference && values.resume) {
      const evidence = await loadReplayEvidence(run);
      const focused = await loadFocusedReplay(run);
      const baseline = await readJson<Evaluation>(join(reference, "evaluation.json"));
      const inventory = await readJson<Inventory>(join(run, "inventory.json"));
      const validFocused = focused?.selected?.length && focused.previousDate === baseline.evaluatedAt;
      if ((!evidence && !validFocused && !replayFindings) || (evidence && evidence.previousDate !== baseline.evaluatedAt) || new URL(inventory.baseUrl).origin !== new URL(baseline.site.baseUrl).origin) {
        throw new Error("Hervat alleen met de eerder vastgelegde hermeting en hetzelfde eerdere onderzoek.");
      }
    }
    if (reference && replayFindings) {
      const startedAt = stepStart();
      const result = await measurePriorLeads(run, reference, await readJson<Sample>(join(run, "sample.json")), Math.min(8, atOnce), replayFindings);
      await writeManifest(run, { command: "fast-focused-replay", startedAt, trials: result.trials, completed: result.measured, findings: replayFindings.size });
    }
    const evaluation = await fastEvaluate({ run, name: values.name, organisation: values.organisation ?? null, runner, checkpoint, concurrency, reference, resume: values.resume ?? false });
    const report = await render(run);
    if (report.pdfChecks.length || report.pdf === null || report.shortPdf === null) throw new Error(`PDF-controle: ${report.pdfChecks.join("; ")}`);
    for (const warning of report.pdfWarnings) describe(warning);
    await writeManifest(run, { command: "fast-report", startedAt, summary: evaluation.summary, artifacts: 3 });
    await seal(run);
    const checked = await checkSeal(run);
    if (!checked || checked.problems.length > 0) throw new Error("De controle vond verschillen na verzegeling.");
    process.stdout.write(`${report.html}\n${report.pdf}\n${report.shortPdf}\n`);
  } finally {
    await runner.close?.();
  }
}
