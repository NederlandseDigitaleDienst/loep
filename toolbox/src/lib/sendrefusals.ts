import { readAllObservations, type Observation } from "../session/observations.ts";
import type { Blocked } from "../session/safety.ts";
import { writeOriginForAddress, writeOriginsNl, type WritePermission } from "./writes.ts";

/**
 * Why a write to an origin the run may send to did not go through. "permission": the run had no
 * right yet when the observation was made, so a later right makes the refusal stale. "budget":
 * the budget for sending was spent, or the share of the sender, or the pause between two writes
 * held it back. "other": the boundary, a blockade of the site, or something else refused it.
 */
export type SendRefusalKind = "permission" | "budget" | "other";

export interface SendRefusal {
  kind: SendRefusalKind;
  method: string;
  /** Host and path, without scheme or query. */
  address: string;
  /** The observation the refusal stands in. */
  observation: string;
  /** What the session said when it held the request back; absent for a refusal that names only the method. */
  reasonNl?: string;
}

const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;

/**
 * Host and path of an address, without scheme or query: what tells two requests apart between the
 * site model, which names host and path, and an observation, which names the whole address. Null
 * for what is no address.
 */
export function addressKey(address: string): string | null {
  const text = address.trim();
  try {
    const url = new URL(SCHEME.test(text) ? text : `https://${text.replace(/^\/+/, "")}`);
    return `${url.host}${url.pathname}`;
  } catch {
    return null;
  }
}

/** How a refusal of a write reads: only one that names nothing but the method is about permission. */
function kindOf(blocked: Blocked): SendRefusalKind {
  if (blocked.writeBudget !== undefined) return "budget";
  if (blocked.kind === "method" && blocked.reasonNl === undefined && blocked.search === undefined) return "permission";
  return "other";
}

const RANK: Record<SendRefusalKind, number> = { permission: 0, other: 1, budget: 2 };

/**
 * The refusals of writes to an origin the run may send to, from the observations of the run, one
 * per request. A request that was refused more than once keeps the refusal that says the most: a
 * spent budget, the boundary or a blockade is a reason that still holds, a plain refusal of the
 * method from before the right is not.
 */
export function sendRefusalsOf(observations: Iterable<Pick<Observation, "id" | "blocked">>, writes: WritePermission): SendRefusal[] {
  const found = new Map<string, SendRefusal>();
  for (const observation of observations) {
    for (const blocked of observation.blocked ?? []) {
      const method = blocked.method.toUpperCase();
      if (method === "GET" || method === "HEAD" || method === "SEND") continue;
      if (writeOriginForAddress(writes, blocked.url) === null) continue;
      const address = addressKey(blocked.url);
      if (address === null) continue;
      const refusal: SendRefusal = { kind: kindOf(blocked), method, address, observation: observation.id, ...(blocked.reasonNl !== undefined ? { reasonNl: blocked.reasonNl } : {}) };
      const key = `${method} ${address}`;
      const seen = found.get(key);
      if (!seen || RANK[refusal.kind] > RANK[seen.kind]) found.set(key, refusal);
      else if (RANK[refusal.kind] === RANK[seen.kind] && seen.reasonNl === undefined && refusal.reasonNl !== undefined) found.set(key, refusal);
    }
  }
  return [...found.values()];
}

/** The refusals of writes to an origin the run may send to; empty when the run may not send anywhere. */
export async function sendRefusalsForRun(runDir: string, writes: WritePermission | null | undefined): Promise<SendRefusal[]> {
  return writes ? sendRefusalsOf(await readAllObservations(runDir), writes) : [];
}

/** The refusal the observations show for this request, or null. */
export function sendRefusalFor(refusals: readonly SendRefusal[], method: string, address: string): SendRefusal | null {
  const key = addressKey(address);
  if (key === null) return null;
  const wanted = `${method.toUpperCase()} ${key}`;
  return refusals.find((entry) => `${entry.method} ${entry.address}` === wanted) ?? null;
}

export interface RequestVerdict {
  /** The origin the run may send to for this address; null when it may not send there. */
  granted: string | null;
  /** The refusal the observations show, when they show one. */
  evidence: SendRefusal | null;
  /** Whether the request still keeps the component from being examined. */
  holds: boolean;
  /** Why it holds, or why the entry is stale, in Dutch. */
  whyNl: string;
}

/**
 * What the rights of the run and its observations say about a write that the site model names
 * under blockedRequests. A request to an origin the run may not send to is held back. A request
 * to an origin it may send to is held back only when an observation shows a refusal that is not
 * about permission: the budget was spent, or the boundary or the site refused it. A refusal that
 * names nothing but the method is from before the right, and then the entry is stale (#724).
 * Without such evidence the entry stands: the gate reports what it cannot show was let through.
 */
export function requestVerdict(writes: WritePermission | null | undefined, refusals: readonly SendRefusal[], method: string, address: string): RequestVerdict {
  const granted = writeOriginForAddress(writes, address);
  if (granted === null) {
    const whyNl = writes == null ? "deze run mag niet versturen (inventory zonder --allow-writes of --test-environment)" : `deze run mag naar ${writeOriginsNl(writes)} versturen, en dit adres valt daar niet onder`;
    return { granted: null, evidence: null, holds: true, whyNl };
  }
  const evidence = sendRefusalFor(refusals, method, address);
  if (evidence?.kind === "permission") return { granted, evidence, holds: false, whyNl: `deze run mag naar ${granted} versturen, en in de waarnemingen is dit verzoek van voor dat recht tegengehouden` };
  if (evidence) return { granted, evidence, holds: true, whyNl: evidence.reasonNl ?? "de grens of de site hield het verzoek tegen" };
  return { granted, evidence: null, holds: true, whyNl: `de run mag naar ${granted} versturen, maar geen waarneming laat zien dat dit verzoek aankwam` };
}
