/**
 * Read rules of loep for a test environment the run was given (`inventory --test-environment`, or an address on this
 * machine): a request that is not GET but only reads, by a pattern instead of one exact address. A single-page app
 * behind a login reads all its data that way, and renews its short session that way; without these rules every page
 * of it falls back to the login screen within minutes. They hold only for the hosts of the test environment and their
 * siblings under the same parent domain (`inTestEnvironment`), never on a live site, and never for a navigation.
 * Like a fixed rule of `fixed-reads.json` they take nothing from the budget for sending, and whatever passed is named
 * in the report.
 */
export interface EnvironmentRead {
  id: "connect-rpc-read" | "login-refresh";
  method: "POST";
  /** For in the report: where the rule holds. No real origin: the rule holds on the hosts of the test environment. */
  origin: string;
  /** For in the report: the form of the path. */
  path: string;
  reasonNl: string;
  testEnvironment: true;
}

export const ENVIRONMENT_READS: readonly EnvironmentRead[] = [
  {
    id: "connect-rpc-read",
    method: "POST",
    origin: "https://<host van de testomgeving>",
    path: "/<pakket>.v<n>.<Naam>Service/Get… of /List…",
    reasonNl:
      "Een app op de testomgeving vraagt hiermee gegevens op via Connect. Alleen een methode die met Get of List begint en verder geen woord heeft dat iets wijzigt, zoals Create, Update of Delete, ging door",
    testEnvironment: true,
  },
  {
    id: "login-refresh",
    method: "POST",
    origin: "https://<host van de testomgeving>",
    path: "/…/refresh",
    reasonNl: "De pagina vernieuwt hiermee de korte inlogsessie van de run met een cookie die langer geldt. Het verzoek verlengt alleen de sessie en wijzigt niets op de site",
    testEnvironment: true,
  },
];

/** The parent domain a host lends its siblings: the host without its first label, when that has two labels or more; else null. */
export function familyOf(host: string): string | null {
  if (/^\d+(\.\d+){3}$/.test(host) || host.startsWith("[")) return null;
  const parent = host.toLowerCase().split(".").slice(1);
  return parent.length >= 2 ? parent.join(".") : null;
}

/**
 * Whether an address lies on the test environment: an origin of it exactly, or a host under the parent domain of one
 * (`familyOf`) with the same scheme and port. A declared `console.example.nl` so covers `api.example.nl`, never `example.com`.
 */
export function inTestEnvironment(url: string, origins: readonly string[]): boolean {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return false;
  }
  return origins.some((origin) => {
    let declared: URL;
    try {
      declared = new URL(origin);
    } catch {
      return false;
    }
    if (declared.origin === target.origin) return true;
    if (declared.protocol !== target.protocol || declared.port !== target.port) return false;
    const family = familyOf(declared.hostname);
    return family !== null && target.hostname.toLowerCase().endsWith(`.${family}`);
  });
}

/** The path of a Connect call: `/<package>.v<n>.<Name>Service/<Method>`, with a version such as v1, v1beta1 or v2alpha3. */
const RPC_PATH = /^\/(?:[a-z_][a-z0-9_]*\.)+v\d+(?:(?:alpha|beta)\d+)?\.[A-Z][A-Za-z0-9]*Service\/([A-Za-z0-9_]+)$/;

/** Words in the name of a method that point at a change, also after Get or List: `GetOrCreateUser` is no read. */
const CHANGING_WORDS = new Set([
  "create", "update", "delete", "remove", "insert", "save", "set", "put", "add", "send", "submit", "upload", "revoke", "reset", "invite",
  "install", "uninstall", "approve", "reject", "cancel", "start", "stop", "restart", "scale", "apply", "patch", "move", "rename", "assign",
  "grant", "join", "leave", "post", "write", "mark", "enable", "disable", "register", "unregister", "subscribe", "unsubscribe", "accept",
  "decline", "confirm", "trigger", "run", "execute", "deploy", "sync", "import", "rotate", "upsert", "archive", "restore", "logout", "login",
]);

/** The content types a Connect client sends a unary call with. */
const RPC_CONTENT_TYPES = new Set(["application/json", "application/proto", "application/connect+json", "application/connect+proto"]);

/** The words of a name in camel case: `GetClusterWorkloadMetrics` is get, cluster, workload, metrics. */
const wordsOf = (name: string): string[] => name.split(/_|(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/).filter(Boolean).map((word) => word.toLowerCase());

/** Whether the name of a method only reads: it starts with Get or List, and no word after that changes something. */
export function readsByName(method: string): boolean {
  if (!/^(Get|List)(?:[A-Z0-9_]|$)/.test(method)) return false;
  return !wordsOf(method).slice(1).some((word) => CHANGING_WORDS.has(word));
}

/** A refresh sends at most a small token, never a form. */
export const REFRESH_MAX_BODY_BYTES = 4096;

export interface EnvironmentRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  /** Bytes in the body; 0 without one. */
  bodyBytes: number;
}

export interface TestEnvironment {
  /** The origins the run may send to: every grant of its permission (`WriteAccess.origins`). */
  origins: readonly string[];
  /** Whether the run is logged in: only then does a refresh renew a session of the run. */
  loggedIn: boolean;
}

/**
 * The rule of `ENVIRONMENT_READS` that covers a request, or null. A preflight of a browser (OPTIONS, asking whether a
 * POST may follow) is covered by the path alone, as for a fixed rule: it carries no body and no content type.
 */
export function environmentReadFor(request: EnvironmentRequest, environment: TestEnvironment | null | undefined): EnvironmentRead | null {
  if (!environment || environment.origins.length === 0) return null;
  const upper = request.method.toUpperCase();
  const preflight = upper === "OPTIONS";
  const asked = preflight ? (request.headers["access-control-request-method"] ?? "").toUpperCase() : upper;
  if (asked !== "POST" || !inTestEnvironment(request.url, environment.origins)) return null;
  const path = new URL(request.url).pathname;
  const rpc = RPC_PATH.exec(path);
  if (rpc) {
    if (!readsByName(rpc[1]!)) return null;
    const type = (request.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
    return preflight || RPC_CONTENT_TYPES.has(type) ? ENVIRONMENT_READS[0]! : null;
  }
  const last = path.split("/").filter(Boolean).pop() ?? "";
  if (environment.loggedIn && last === "refresh" && request.bodyBytes <= REFRESH_MAX_BODY_BYTES) return ENVIRONMENT_READS[1]!;
  return null;
}
