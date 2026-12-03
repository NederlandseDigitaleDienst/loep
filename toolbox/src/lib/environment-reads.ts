/**
 * Read rules of loep for a test environment the run was given (`inventory --test-environment`, or an address on this
 * machine): a request that is not GET but only reads, by a pattern instead of one exact address. A single-page app
 * behind a login reads all its data that way, and renews its short session that way; without these rules every page
 * of it falls back to the login screen within minutes. They hold only for an origin the run may write to, exactly
 * (`inTestEnvironment`): the person who declared the test environment names the API and login hosts with
 * `--test-environment` too. Never on a live site, and never for a navigation.
 * Like a fixed rule of `fixed-reads.json` they take nothing from the budget for sending, and whatever passed is named
 * in the report.
 */
export interface EnvironmentRead {
  id: "connect-rpc-read" | "login-refresh";
  method: "POST";
  /** For in the report: where the rule holds. No real origin: the rule holds on every declared origin of the run. */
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
    origin: "https://<verklaarde origin van de testomgeving>",
    path: "/<pakket>.v<n>.<Naam>Service/Get… of /List…",
    reasonNl:
      "Een aanroep van Connect met een methode die met Get, List, Query, Search, Count, Describe, Stream of Watch begint en geen woord heeft dat op wijzigen wijst, zoals Create, Update of Delete. loep neemt aan dat zo'n aanroep alleen opvraagt; dat volgt uit de naam, niet uit wat de server doet",
    testEnvironment: true,
  },
  {
    id: "login-refresh",
    method: "POST",
    origin: "https://<verklaarde origin van de testomgeving>",
    path: "/…/refresh",
    reasonNl: "Een POST zonder formulier en met een body van hooguit 4 KB naar een pad dat eindigt op refresh, op een host of onder een pad dat de inlog noemt (zoals auth, token of session), in een run met een inlog. loep neemt aan dat zo'n verzoek de inlogsessie van de run vernieuwt; dat volgt uit het pad, niet uit wat de server doet",
    testEnvironment: true,
  },
];

/** Whether an address is on an origin of the test environment, exactly: no sibling, no `www`, no other port or scheme. */
export function inTestEnvironment(url: string, origins: readonly string[]): boolean {
  try {
    return origins.includes(new URL(url).origin);
  } catch {
    return false;
  }
}

/** The path of a Connect call: `/<package>.v<n>.<Name>Service/<Method>`, with a version such as v1, v1beta1 or v2alpha3. */
const RPC_PATH = /^\/(?:[a-z_][a-z0-9_]*\.)+v\d+(?:(?:alpha|beta)\d+)?\.[A-Z][A-Za-z0-9]*Service\/([A-Za-z0-9_]+)$/;

/** Words in the name of a method that point at a change, also after a verb that asks: `GetOrCreateUser` is no read. */
const CHANGING_WORDS = new Set([
  "create", "update", "delete", "remove", "insert", "save", "set", "put", "add", "send", "submit", "upload", "revoke", "reset", "invite",
  "install", "uninstall", "approve", "reject", "cancel", "start", "stop", "restart", "scale", "apply", "patch", "move", "rename", "assign",
  "grant", "join", "leave", "post", "write", "mark", "enable", "disable", "register", "unregister", "subscribe", "unsubscribe", "accept",
  "decline", "confirm", "trigger", "run", "execute", "deploy", "sync", "import", "rotate", "upsert", "archive", "restore", "logout", "login",
  "ack", "purge", "clear", "consume", "increment", "lock", "claim", "destroy", "publish", "init", "issue", "mint", "pop", "dequeue", "close",
  "release", "notify", "refresh", "renew", "track", "code", "otp", "next", "verification", "verify", "sms", "pin", "challenge", "magic", "link",
]);

/** Words that join a second action to the read: `GetAndLockItem`, `ListOrCreate`, `GetThenDelete`. */
const JOINING_WORDS = new Set(["and", "or", "then"]);

/** The content types a Connect client sends a unary call with. */
const RPC_CONTENT_TYPES = new Set(["application/json", "application/proto", "application/connect+json", "application/connect+proto"]);

/** The words of a name in camel case: `GetClusterWorkloadMetrics` is get, cluster, workload, metrics. */
const wordsOf = (name: string): string[] => name.split(/_|(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/).filter(Boolean).map((word) => word.toLowerCase());

/** Whether the name of a method only reads: it starts with a verb that asks (Get, List, Query, Search, Count, Describe, Stream, Watch), and no word after that changes something or joins a second action. */
export function readsByName(method: string): boolean {
  if (!/^(Get|List|Query|Search|Count|Describe|Stream|Watch)(?:[A-Z0-9_]|$)/.test(method)) return false;
  return !wordsOf(method).slice(1).some((word) => CHANGING_WORDS.has(word) || JOINING_WORDS.has(word));
}

/** A refresh sends at most a small token, never a form. */
export const REFRESH_MAX_BODY_BYTES = 4096;
const FORM_TYPES = new Set(["application/x-www-form-urlencoded", "multipart/form-data"]);

/** Stems that mark a host or a part of a path as the login: `authn`, `auth-api`, `oauth2`, `sso`. */
const AUTH_STEMS = ["auth", "token", "session", "oauth", "oidc", "login", "sso", "identity", "id"];

/** Whether a name holds a word that starts with one of `AUTH_STEMS`. */
const namesLogin = (name: string): boolean => name.toLowerCase().split(/[^a-z0-9]+/).some((word) => AUTH_STEMS.some((stem) => word.startsWith(stem)));

/** Whether a refresh renews a login, not some other thing: the first label of the host, or a segment of the path before `refresh`, names the login. `/api/keys/42/refresh` does not. */
export function refreshOfLogin(url: string): boolean {
  const parsed = new URL(url);
  return namesLogin(parsed.hostname.split(".")[0]!) || parsed.pathname.split("/").filter(Boolean).slice(0, -1).some(namesLogin);
}

export interface EnvironmentRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  /** Bytes in the body; null when the browser gives none to read: a POST without a body, or a body that is streamed. */
  bodyBytes: number | null;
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
  const type = (request.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
  const rpc = RPC_PATH.exec(path);
  if (rpc) {
    if (!readsByName(rpc[1]!)) return null;
    return preflight || RPC_CONTENT_TYPES.has(type) ? ENVIRONMENT_READS[0]! : null;
  }
  const last = path.split("/").filter(Boolean).pop() ?? "";
  if (!environment.loggedIn || last !== "refresh" || !refreshOfLogin(request.url)) return null;
  // A preflight carries no body; the POST that follows is asked again. A form is no refresh.
  if (preflight) return ENVIRONMENT_READS[1]!;
  // The browser gives no body to read both for a POST without one and for a body that is streamed. Without a content type it
  // is taken for empty, as a refresh that only sends its cookie; with one it is a body loep cannot read, and is refused.
  const bytes = request.bodyBytes ?? (type === "" ? 0 : null);
  return bytes !== null && bytes <= REFRESH_MAX_BODY_BYTES && !FORM_TYPES.has(type) ? ENVIRONMENT_READS[1]! : null;
}
