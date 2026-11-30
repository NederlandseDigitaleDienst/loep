import { readAllObservations } from "../session/observations.ts";
import type { Blocked } from "../session/safety.ts";
import { hostKey, writeOriginForAddress, writeOriginsNl, type WritePermission } from "./writes.ts";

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
  /** The moment of the refused request, from the observation. A send after it is newer than the refusal. */
  at?: string;
  /** What the session said when it held the request back; absent for a refusal that names only the method. */
  reasonNl?: string;
}

const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;

/**
 * Host and path of an address, without scheme or query: what tells two requests apart between the
 * site model, which names host and path, and an observation, which names the whole address. The
 * host is compared the way a grant compares it, without a default port, so a scheme-less
 * `127.0.0.1:80` and `http://127.0.0.1` name the same request. Null for what is no address.
 */
export function addressKey(address: string): string | null {
  const text = address.trim();
  try {
    const url = new URL(SCHEME.test(text) ? text : `https://${text.replace(/^\/+/, "")}`);
    return `${hostKey(url)}${url.pathname}`;
  } catch {
    return null;
  }
}

/** A write the run sent, as its log of writes has it: the method, the path, and the origin when the run may send to more than one. */
export interface SentWrite {
  method: string;
  path: string;
  /** The moment the write passed, from the log of the run. */
  at?: string;
  /** Absent in a run with one grant, where the origin is the one of the permission. */
  origin?: string;
}

/** The key of a sent write, on the same terms as `addressKey`. Null for an entry whose origin is no address. */
function sentKey(entry: SentWrite, permission: WritePermission): string | null {
  try {
    return `${hostKey(new URL(entry.origin ?? permission.origin))}${entry.path}`;
  } catch {
    return null;
  }
}

/** Whether a came after b. An entry without a time is older than one with a time. */
function later(a: { at?: string }, b: { at?: string }): boolean {
  return a.at !== undefined && (b.at === undefined || a.at > b.at);
}

/** The latest of the two, when both are there. */
function latest<T extends { at?: string }>(a: T, b: T | null): T {
  return b === null || later(a, b) ? a : b;
}

/** Whether the run sent this request itself: the proof that the request is not held back. The latest send is the one that counts. */
export function sentFor(sent: readonly SentWrite[], permission: WritePermission, method: string, address: string): SentWrite | null {
  const key = addressKey(address);
  if (key === null) return null;
  const wanted = method.toUpperCase();
  return sent.filter((entry) => entry.method.toUpperCase() === wanted && sentKey(entry, permission) === key).reduce<SentWrite | null>((newest, entry) => latest(entry, newest), null);
}

/** How a refusal of a write reads: only one that names nothing but the method is about permission. */
function kindOf(blocked: Blocked): SendRefusalKind {
  if (blocked.writeBudget !== undefined) return "budget";
  if (blocked.kind === "method" && blocked.reasonNl === undefined && blocked.search === undefined) return "permission";
  return "other";
}

const RANK: Record<SendRefusalKind, number> = { permission: 0, other: 1, budget: 2 };

/** Whether a refusal says more about the same request than another: the latest wins, with the kind as tiebreak. */
function keepsOver(refusal: SendRefusal, seen: SendRefusal): boolean {
  if (refusal.at !== undefined && seen.at !== undefined && refusal.at !== seen.at) return refusal.at > seen.at;
  if (RANK[refusal.kind] !== RANK[seen.kind]) return RANK[refusal.kind] > RANK[seen.kind];
  return seen.reasonNl === undefined && refusal.reasonNl !== undefined;
}

/**
 * The refusals of writes to an origin the run may send to, from the observations of the run, one
 * per request. A request that was refused more than once keeps the latest refusal, because a later
 * answer to the site is what still stands; of two from the same moment, or without a time, the one
 * that says the most stays: a spent budget, the boundary or a blockade is a reason that still holds,
 * a plain refusal of the method from before the right is not.
 */
export function sendRefusalsOf(observations: Iterable<{ id: string; blocked: Blocked[] }>, writes: WritePermission): SendRefusal[] {
  const found = new Map<string, SendRefusal>();
  for (const observation of observations) {
    for (const blocked of observation.blocked ?? []) {
      const method = blocked.method.toUpperCase();
      if (method === "GET" || method === "HEAD" || method === "SEND") continue;
      if (writeOriginForAddress(writes, blocked.url) === null) continue;
      const address = addressKey(blocked.url);
      if (address === null) continue;
      const refusal: SendRefusal = { kind: kindOf(blocked), method, address, observation: observation.id, ...(blocked.at ? { at: blocked.at } : {}), ...(blocked.reasonNl !== undefined ? { reasonNl: blocked.reasonNl } : {}) };
      const key = `${method} ${address}`;
      const seen = found.get(key);
      if (!seen || keepsOver(refusal, seen)) found.set(key, refusal);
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

/**
 * Where a verdict comes from: "no-right" and "other-origin" when the run may not send there,
 * "sent" when its log of writes shows the request went through, "refused" when an observation
 * shows a refusal that still holds, and "unshown" when the run may send there but neither its
 * observations nor its log of writes say what became of the request.
 */
export type RequestBasis = "no-right" | "other-origin" | "sent" | "refused" | "unshown";

export interface RequestVerdict {
  /** The origin the run may send to for this address; null when it may not send there. */
  granted: string | null;
  /** The refusal the observations show, when they show one. */
  evidence: SendRefusal | null;
  /** Which of the five cases this is. */
  basis: RequestBasis;
  /** Whether the request still keeps the component from being examined. */
  holds: boolean;
  /** Why it holds, or why the entry is stale, in Dutch. */
  whyNl: string;
}

/** Whether the send is later than the refusal: the log shows the request went through after the refusal was made. Without a time on either side the refusal stands, because a send never clears a refusal it cannot place after it. */
function sentAfterRefusal(sent: SentWrite, refusal: SendRefusal): boolean {
  return sent.at !== undefined && refusal.at !== undefined && sent.at > refusal.at;
}

/**
 * What the rights of the run, its observations and its log of writes say about a write that the
 * site model names under blockedRequests. A request to an origin the run may not send to is held
 * back. A request to an origin it may send to is stale when the log shows the run sent it after
 * the last refusal, or when the only refusal is one that names nothing but the method, from before
 * the right (#724). It is held back when an observation shows a later refusal that is not about
 * permission: the budget was spent, or the boundary, the site or loep's own rule on a search
 * question refused it. When neither a send nor a refusal is there, the entry stands, but as what
 * it is: unshown.
 */
export function requestVerdict(writes: WritePermission | null | undefined, refusals: readonly SendRefusal[], sent: readonly SentWrite[], method: string, address: string): RequestVerdict {
  const granted = writeOriginForAddress(writes, address);
  if (granted === null) {
    const basis = writes == null ? "no-right" : "other-origin";
    const whyNl = writes == null ? "deze run mag niet versturen (inventory zonder --allow-writes of --test-environment)" : `deze run mag naar ${writeOriginsNl(writes)} versturen, en dit adres valt daar niet onder`;
    return { granted: null, evidence: null, basis, holds: true, whyNl };
  }
  const sentWrite = sentFor(sent, writes!, method, address);
  const evidence = sendRefusalFor(refusals, method, address);
  if (evidence?.kind === "permission") return { granted, evidence, basis: "refused", holds: false, whyNl: `deze run mag naar ${granted} versturen, en in de waarnemingen is dit verzoek van voor dat recht tegengehouden` };
  // The later of the two decides: a refusal after the send still holds, and a send after the refusal clears it (#724).
  if (sentWrite && (!evidence || sentAfterRefusal(sentWrite, evidence))) return { granted, evidence: null, basis: "sent", holds: false, whyNl: `deze run heeft dit verzoek verstuurd (${method.toUpperCase()} ${address}), dus het wordt niet tegengehouden` };
  if (evidence) return { granted, evidence, basis: "refused", holds: true, whyNl: evidence.reasonNl ?? "de waarneming noemt geen reden bij deze weigering" };
  return { granted, evidence: null, basis: "unshown", holds: true, whyNl: `de run mag naar ${granted} versturen, maar geen waarneming en geen verzending in deze run laat zien dat dit verzoek aankwam` };
}
