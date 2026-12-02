import { bodyOf } from "../browser/session.ts";
import { readDecision, runReads } from "./reads.ts";
import { isWriteOrigin, runWrites } from "./writes.ts";

/** Suffixes of two labels under which each name is a site of its own, for the hosts a Dutch government site meets. Not the whole public suffix list. */
const TWO_LABEL_SUFFIXES = new Set(["co.uk", "org.uk", "gov.uk", "ac.uk", "com.au", "gov.au", "co.nz", "com.br", "co.jp", "github.io", "netlify.app", "vercel.app", "azurewebsites.net", "cloudfront.net", "herokuapp.com", "pages.dev"]);

/**
 * The part of a host name that one owner registers: `www.gemeente.nl` and `formulieren.gemeente.nl`
 * both give `gemeente.nl`. An address of this machine or an IP address is itself.
 */
export function registrableDomain(host: string): string {
  const name = host.toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "");
  if (/^\[?[\d:.]+\]?$/.test(name) || !name.includes(".")) return name;
  const labels = name.split(".");
  const lastTwo = labels.slice(-2).join(".");
  return TWO_LABEL_SUFFIXES.has(lastTwo) && labels.length > 2 ? labels.slice(-3).join(".") : lastTwo;
}

/** The parts of a request that decide whether it is a write. */
export interface RequestLike {
  method(): string;
  url(): string;
  headers(): Record<string, string>;
  postData(): string | null;
}

/**
 * Whether a request could change something the page is about: not a GET or HEAD, not a read that
 * the site model allows (a question to a search service), and either to the same site as the page
 * (same registrable domain) or to an address where the run may send. A POST of a counter of visits
 * to another party (GA4, Piwik PRO, Matomo, Siteimprove on their own domains) is none.
 */
export function isMeaningfulWrite(pageUrl: string, request: RequestLike): boolean {
  const method = request.method();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return false;
  if (readDecision(runReads(), method, request.url(), request.headers(), bodyOf(request))?.pass === true) return false;
  let target: URL;
  let page: URL;
  try {
    target = new URL(request.url());
    page = new URL(pageUrl);
  } catch {
    return true;
  }
  return registrableDomain(target.host) === registrableDomain(page.host) || isWriteOrigin(runWrites(), request.url());
}
