/**
 * Cloudflare's check whether a visitor is a robot. Cloudflare answers these requests itself, at
 * its edge in front of a site it serves: they never reach the site, so a POST there changes
 * nothing on the site. A browser that holds them back is not what a visitor has, and Cloudflare
 * then asks again with a heavier check, until a player or a page stays on its loading screen.
 * Only the check passes: a form or a token that a page sends to the site afterwards is held back
 * as before.
 */
export const CHALLENGE_HOST = "challenges.cloudflare.com";
/**
 * The paths of the check on a host Cloudflare serves: `/cdn-cgi/challenge-platform/h/<letter>/...` for
 * what the check sends (`jsd`, `flow`, `orchestrate`, the socket `w`), and `scripts/` for what it loads.
 * Another path under `/cdn-cgi/challenge-platform/` is no part of the check (#914).
 */
const CHALLENGE_PATH = /^\/cdn-cgi\/challenge-platform\/(h\/[a-z]\/|scripts\/)/;
const CHALLENGE_SCHEMES = new Set(["https:", "http:", "wss:", "ws:"]);
/** What the check sends on a host of the site: it fetches and posts, it never submits a form or uses another method. */
const CHALLENGE_METHODS = new Set(["GET", "HEAD", "POST"]);

/** The header Cloudflare adds to every response it serves. A host without it is not behind Cloudflare, and its paths reach the site. */
export const CLOUDFLARE_HEADER = "cf-ray";
/** A ray id as Cloudflare writes it: sixteen hex digits and the code of the data center, `8f0000000000abcd-AMS`. */
const RAY = /^[0-9a-f]{16}-[A-Z]{3,4}$/i;

/**
 * Whether a response came from Cloudflare's edge: a ray id in its form, and `server: cloudflare`, which
 * Cloudflare sets on every response it serves and a site cannot change there. Any server can send both,
 * but a header passed on from somewhere else, or a `cf-ray` alone, no longer opens the path of the check
 * on a host that is not behind Cloudflare (#914).
 */
export function servedByCloudflare(headers: Readonly<Record<string, string>>): boolean {
  return RAY.test((headers[CLOUDFLARE_HEADER] ?? "").trim()) && (headers["server"] ?? "").trim().toLowerCase() === "cloudflare";
}

/** The request as the check needs it: a socket counts as a GET that is no navigation. */
export interface ChallengeRequest {
  method: string;
  navigation: boolean;
}

/**
 * Whether a request is part of Cloudflare's check: anything to Cloudflare's own host for it or one
 * of its subdomains (Cloudflare loads the check from a host such as `<name>.challenges.cloudflare.com`
 * as well), or a fetch, a POST or a socket to a path of the check (see `CHALLENGE_PATH`) on a host that
 * answered through Cloudflare in this browser context (see `servedByCloudflare`). A navigation with
 * another method than GET there, such as a form, is no check and reaches nothing past the guard (#914).
 * The check also talks over a WebSocket to the same addresses
 * (`wss://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/w`, #489), so `wss:` and `ws:`
 * count as `https:` and `http:` do.
 */
export function isChallenge(url: string, viaCloudflare: (host: string) => boolean, request: ChallengeRequest = { method: "GET", navigation: false }): boolean {
  try {
    const parsed = new URL(url);
    if (!CHALLENGE_SCHEMES.has(parsed.protocol)) return false;
    if (parsed.hostname === CHALLENGE_HOST || parsed.hostname.endsWith(`.${CHALLENGE_HOST}`)) return true;
    const method = request.method.toUpperCase();
    if (!CHALLENGE_METHODS.has(method) || (request.navigation && method !== "GET" && method !== "HEAD")) return false;
    return CHALLENGE_PATH.test(parsed.pathname) && viaCloudflare(parsed.hostname);
  } catch {
    return false;
  }
}

/** The rule a passed request of the check is noted under in the log of the sweep: it is no fixed read, but goes past the budget as one does. */
export const CHALLENGE_RULE = "cloudflare-challenge";

/**
 * What the report says about the requests of the check that went past the guard for sending: every POST
 * and socket, so none goes uncounted, even though none takes from the budget (#914). Null when there were none.
 */
export function challengesNl(all: readonly { method: string; url: string }[]): string | null {
  // A load with GET sends nothing; a session also notes those when they go outside the scope.
  const passed = all.filter((entry) => !["GET", "HEAD"].includes(entry.method.toUpperCase()) || /^wss?:/i.test(entry.url));
  if (passed.length === 0) return null;
  const hosts = [...new Set(passed.map((entry) => {
    try {
      return new URL(entry.url).hostname;
    } catch {
      return entry.url;
    }
  }))].sort();
  const count = passed.length === 1 ? "één verzoek" : `${passed.length} verzoeken`;
  return `Controle van Cloudflare tegen robots: ${count} van die controle ${passed.length === 1 ? "ging" : "gingen"} door zonder van het budget voor versturen af te gaan, naar ${hosts.join(", ")}. Cloudflare beantwoordt ze zelf, de site krijgt ze niet`;
}
