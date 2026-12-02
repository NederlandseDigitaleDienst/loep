import { COUNT_UNIT_NL, EXTRACTORS } from "./extractors.ts";
import type { Procedure } from "./procedures.ts";
import type { RunData } from "./rundata.ts";
import { criterionById } from "./wcag.ts";
import { loginNl } from "./login.ts";
import { siteOrigins } from "./origins.ts";
import { readsAllowedNl } from "./reads.ts";
import { grantsOf, WRITES_BLOCKED_NL, writeOriginsOf, writesAfterRaises, writesAllowedNl } from "./writes.ts";

const APPLICABILITY_NOTE_NL = "Tellingen over alle pagina's van de site, zoals ze laden. `inStates` noemt de geopende toestanden uit het sitemodel (een dialoog, een stap van een proces) waar het element wel staat, met het aantal daar. Alleen als alles nul is en geen toestand het element heeft, kan 'niet van toepassing' overwogen worden.";

/** The opened states of the site model in which the facts counted this element, with how many. */
export function statesWith(run: Pick<RunData, "siteStates" | "stateEvidence">, key: string): { state: string; count: number }[] {
  return (run.siteStates?.states ?? []).flatMap((state) => {
    const count = state.reached ? run.stateEvidence?.[state.id]?.counts?.[key] : undefined;
    return typeof count === "number" && count > 0 ? [{ state: state.id, count }] : [];
  });
}

/** Everything the scripts gathered that bears on one criterion. Nothing here judges anything. */
export function buildDossier(run: RunData, procedure: Procedure): Record<string, unknown> {
  const criterion = criterionById(procedure.id)!;
  const evidence: Record<string, unknown> = {};
  for (const name of procedure.evidence) {
    // A run without documents gets the dossier it always had.
    if (name === "documents" && (run.documents ?? []).length === 0) continue;
    evidence[name] = EXTRACTORS[name]!(run, procedure.id);
  }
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
    writes: run.writes
      ? { allowed: true, origin: run.writes.origin, ...(run.writes.alsoOrigins || run.writes.alsoGrants ? { origins: writeOriginsOf(run.writes) } : {}), declaredBy: grantsOf(run.writes).find((grant) => grant.declaredBy)?.declaredBy?.role ?? null, noteNl: writesAllowedNl(writesAfterRaises(run.writes, 0)) }
      : { allowed: false, origin: null, declaredBy: null, noteNl: WRITES_BLOCKED_NL },
    // Requests that only read and go through, such as a question to a search service: what they show was there to see, also when nothing may be sent.
    ...((run.reads ?? []).length > 0 ? { reads: { requests: run.reads!.map((rule) => `${rule.method} ${rule.origin}${rule.path}`), noteNl: readsAllowedNl(run.reads!) } } : {}),
    // Only in a run with a login: the role of the test account, never who it is or how it got in.
    ...(run.login ? { login: { role: run.login.role, noteNl: `${loginNl(run.login)}.` } } : {}),
    legend: EXTRACTORS.legend!(run, procedure.id),
    // Only when the states of the site model were measured.
    ...(run.siteModel && run.siteStates ? { siteStates: EXTRACTORS.siteStates!(run, procedure.id) } : {}),
    ...(zero.length > 0
      ? { inventoryForApplicability: { note: APPLICABILITY_NOTE_NL, unitNl: COUNT_UNIT_NL, counts: zero, allZero: zero.every((entry) => entry.total === 0 && entry.inStates === undefined) } }
      : {}),
    evidence,
  };
}
