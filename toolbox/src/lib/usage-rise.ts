import type { RoleUsage, UsageRole } from "./agent-usage.ts";
import type { RunSheet } from "./run-sheet.ts";

/*
 * Whether a measurement of a test site cost much more than the one before it. The same pages and the same questions
 * should cost about the same, so a jump says something about loep: agents that were started again, a role that reads
 * far more than it did. It is a warning and no verdict, for whoever sends the sheet.
 *
 * The bounds come from the 23 measurements of December 2026. From one measurement to the next on the same site the
 * total rose by 21 percent at most, apart from the one this is for, which rose by 61.
 */
const TOTAL_TIMES = 1.3;
const ROLE_TIMES = 1.5;
/** A role counts when it adds this share of the tokens of the whole measurement before, or this many agents: a small role doubles by chance. */
const ROLE_SHARE = 0.1;
const ROLE_AGENTS = 20;

const ROLE_NL: Record<UsageRole, string> = { lead: "regie", explorer: "verkenner vooraf", gate: "poort", stand: "standvraag", walk: "rondgang", judge: "beoordelaar", verifier: "tegenlezer", finisher: "afmaker", weigher: "weger", merger: "samenvoeger", summary: "samenvatting", compare: "vergelijker", other: "overig" };

const tokensOf = (rows: readonly RoleUsage[]): number => rows.reduce((sum, { tokens }) => sum + tokens.input + (tokens.cacheWrite ?? 0) + (tokens.cacheRead ?? 0) + tokens.output, 0);
const agentsOf = (rows: readonly RoleUsage[]): number => rows.reduce((sum, row) => sum + row.agents, 0);
const judged = (sheet: RunSheet): number => sheet.criteria.filter((criterion) => criterion.outcome !== "untested").length;
/** In millions, and below one with a decimal. */
const millionsNl = (tokens: number): string => `${tokens >= 1_000_000 ? Math.round(tokens / 1_000_000) : (tokens / 1_000_000).toFixed(1).replace(".", ",")} miljoen`;

/** The measurement before this one: the same test site on the same models, as complete as this one, with its use known. */
export function previousMeasurement(sheet: RunSheet, others: readonly RunSheet[]): RunSheet | null {
  const at = (other: RunSheet): string => other.builtIn?.measuredAt ?? "";
  const candidates = others.filter((other) => other.id !== sheet.id && other.runKind === "testsite" && other.builtIn?.site === sheet.builtIn?.site && other.usage && at(other) !== "" && at(other) < at(sheet) && other.models.join() === sheet.models.join() && judged(other) >= 0.9 * judged(sheet));
  return candidates.sort((a, b) => at(a).localeCompare(at(b))).at(-1) ?? null;
}

/** The warning about a measurement that cost much more than the one before it, or null. */
export function usageRiseNl(sheet: RunSheet, others: readonly RunSheet[]): string | null {
  if (sheet.runKind !== "testsite" || !sheet.builtIn || !sheet.usage) return null;
  const before = previousMeasurement(sheet, others);
  if (before === null) return null;
  const [now, then] = [tokensOf(sheet.usage), tokensOf(before.usage!)];
  const roles = [...new Set(sheet.usage.map((row) => row.role))].flatMap((role) => {
    const [mine, theirs] = [sheet.usage!, before.usage!].map((rows) => rows.filter((row) => row.role === role)) as [RoleUsage[], RoleUsage[]];
    const [tokens, had, agents, hadAgents] = [tokensOf(mine), tokensOf(theirs), agentsOf(mine), agentsOf(theirs)];
    const moreTokens = tokens >= ROLE_TIMES * had && tokens - had >= ROLE_SHARE * then;
    const moreAgents = agents >= ROLE_TIMES * hadAgents && agents - hadAgents >= ROLE_AGENTS;
    return (moreTokens && then > 0) || moreAgents ? [`${ROLE_NL[role]}: ${agents} agents tegen ${hadAgents}, ${millionsNl(tokens)} tokens tegen ${millionsNl(had)}`] : [];
  });
  const higher = then > 0 && now >= TOTAL_TIMES * then;
  if (!higher && roles.length === 0) return null;
  return `let op, ${sheet.builtIn.site} kostte ${millionsNl(now)} tokens, tegen ${millionsNl(then)} bij de vorige meting${roles.length > 0 ? `. Veel hoger per rol: ${roles.join("; ")}` : ""}`;
}
