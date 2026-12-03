import { COUNT_UNIT_NL, EXTRACTORS, readsAnyStateSection, siteStatesOf, STATES_COMPARED_NL } from "./extractors.ts";
import type { Procedure } from "./procedures.ts";
import type { RunData } from "./rundata.ts";
import { criterionById } from "./wcag.ts";
import { loginNl } from "./login.ts";
import { siteOrigins } from "./origins.ts";
import { readsAllowedNl } from "./reads.ts";
import { ROW_NATURE_NL, withRowNature } from "./row-nature.ts";
import { grantsOf, WRITES_BLOCKED_NL, writeOriginsOf, writesAfterExtensions, writesAfterRaises, writesAllowedNl, type WritePermission } from "./writes.ts";

const APPLICABILITY_NOTE_NL = "Tellingen over alle pagina's van de site, zoals ze laden. `inStates` noemt de geopende toestanden uit het sitemodel (een dialoog, een stap van een proces) waar het element wel staat, met het aantal daar en de map met de bestanden van die toestand (`files`); bij een iframe ook adres en titel. Lopende animaties tellen in een toestand niet mee: dat is vaak het openen zelf. Alleen als alles nul is en geen toestand het element heeft, kan 'niet van toepassing' overwogen worden.";

/** Counts of a state that say nothing about it: the animations running at the one moment the facts were taken, often the opening itself. */
const NOT_COUNTED_IN_STATES = new Set(["runningAnimations"]);

/** At most this many embedded windows are named per state. */
const IFRAMES_NAMED = 5;

/**
 * The opened states of the site model in which the facts counted this element, with how many and
 * where the files of the state are. For an embedded window also its address and title, since a
 * chat or a map in a frame is no media.
 */
export function statesWith(run: Pick<RunData, "siteStates" | "stateEvidence">, key: string): { state: string; count: number; files: string | null; iframes?: { src: string | null; title: string | null }[] }[] {
  if (NOT_COUNTED_IN_STATES.has(key)) return [];
  return (run.siteStates?.states ?? []).flatMap((state) => {
    const evidence = state.reached ? run.stateEvidence?.[state.id] : undefined;
    const count = evidence?.counts?.[key];
    if (typeof count !== "number" || count <= 0) return [];
    const iframes = key === "iframe" && evidence?.iframes ? evidence.iframes.slice(0, IFRAMES_NAMED).map((frame) => ({ src: frame.src, title: frame.title })) : undefined;
    return [{ state: state.id, count, files: state.dir, ...(iframes ? { iframes } : {}) }];
  });
}

/** Everything the scripts gathered that bears on one criterion. Nothing here judges anything. */
export function buildDossier(run: RunData, procedure: Procedure): Record<string, unknown> {
  const criterion = criterionById(procedure.id)!;
  const extracted: Record<string, unknown> = {};
  for (const name of procedure.evidence) {
    // A run without documents gets the dossier it always had.
    if (name === "documents" && (run.documents ?? []).length === 0) continue;
    extracted[name] = EXTRACTORS[name]!(run, procedure.id);
  }
  // Every row that can point at a defect says whether code measured it or found a candidate (#871).
  const evidence = withRowNature(extracted);
  const counted = run.inventory.pages.length;
  const zero = procedure.inapplicableIfZero.map((key) => {
    const inStates = statesWith(run, key);
    return { key, total: run.inventory.totals[key] ?? 0, onPages: run.inventory.pages.filter((page) => typeof page.counts[key] === "number" && (page.counts[key] as number) > 0).length, ofPages: counted, ...(inStates.length > 0 ? { inStates } : {}) };
  });
  return {
    criterion: { id: criterion.id, titleNl: criterion.titleNl, level: criterion.level },
    // A site on more than one origin names each: an address on any of them is one of the site.
    site: { baseUrl: run.inventory.baseUrl, ...(siteOrigins(run.inventory).length > 1 ? { origins: siteOrigins(run.inventory) } : {}), pagesInSample: run.pages.length, sampleMethod: run.sample.method, sampleNote: run.sample.note },
    // Whether the run may submit: what only shows after sending is out of reach only when it may not.
    // As at inventory: a raise or an extension of the declaration later is no reason to measure again (`writesAfterExtensions`).
    writes: run.writes ? writesInDossier(writesAfterExtensions(writesAfterRaises(run.writes, 0), 0)) : { allowed: false, origin: null, declaredBy: null, noteNl: WRITES_BLOCKED_NL },
    // Requests that only read and go through, such as a question to a search service: what they show was there to see, also when nothing may be sent.
    ...((run.reads ?? []).length > 0 ? { reads: { requests: run.reads!.map((rule) => `${rule.method} ${rule.origin}${rule.path}`), noteNl: readsAllowedNl(run.reads!) } } : {}),
    // Only in a run with a login: the role of the test account, never who it is or how it got in.
    ...(run.login ? { login: { role: run.login.role, noteNl: `${loginNl(run.login)}.` } } : {}),
    legend: EXTRACTORS.legend!(run, procedure.id),
    // Only when the states of the site model were measured. What the engines found in a state and also on its page stands once only when the dossier has the engines of the pages.
    ...(run.siteModel && run.siteStates ? { siteStates: siteStatesOf(run, procedure.id, { pageEnginesInDossier: procedure.evidence.includes("engine") }) } : {}),
    // Once for every state section in the evidence: how a state is compared with its page.
    ...(run.siteModel && run.siteStates && readsAnyStateSection(procedure.id, procedure.evidence) ? { inStatesMethod: STATES_COMPARED_NL } : {}),
    // Once, next to the evidence: what `aard` in a row means.
    rowNature: ROW_NATURE_NL,
    ...(zero.length > 0
      ? { inventoryForApplicability: { note: APPLICABILITY_NOTE_NL, unitNl: COUNT_UNIT_NL, counts: zero, allZero: zero.every((entry) => entry.total === 0 && entry.inStates === undefined) } }
      : {}),
    evidence,
  };
}

/** The permission for sending as a dossier names it. */
const writesInDossier = (writes: WritePermission) => ({
  allowed: true,
  origin: writes.origin,
  ...(writes.alsoOrigins || writes.alsoGrants ? { origins: writeOriginsOf(writes) } : {}),
  declaredBy: grantsOf(writes).find((grant) => grant.declaredBy)?.declaredBy?.role ?? null,
  noteNl: writesAllowedNl(writes),
});
