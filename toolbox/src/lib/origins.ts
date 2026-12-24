/**
 * The origins a site is made of. Most sites have one: the origin of the address the inventory
 * started from. A site can also be spread over more, such as a landing page on example.nl and
 * its documentation on docs.example.nl; then the inventory is given each further origin with
 * `--also-origin`, and every place that asks "is this the site?" asks it of the whole list.
 * An origin that was not given, such as another subdomain, is not part of the site.
 */

/** Where the origins of a site can be read: an inventory, the site of an evaluation or a dossier. */
export interface OriginSource {
  /** All origins of the site, the one of the start address first. Absent in runs from before `--also-origin`. */
  origins?: readonly string[] | undefined;
  /** The origin of the start address, in an inventory. */
  origin?: string | undefined;
  /** The start address, in an evaluation or a dossier. */
  baseUrl?: string | undefined;
}

/** The origins of the site, the one of the start address first. An older run without `origins` has the one origin it always had. */
export function siteOrigins(source: OriginSource): string[] {
  if (source.origins && source.origins.length > 0) return [...source.origins];
  if (source.origin) return [source.origin];
  if (source.baseUrl) {
    try {
      return [new URL(source.baseUrl).origin];
    } catch {
      return [];
    }
  }
  return [];
}

/**
 * The address a report names for the site: the one in `address` when the evaluation has one
 * (`evaluate --url`, or the origin of a run with a login), else the start address of the run.
 * The scope of the site stays that of the inventory; this is only what the reader is told.
 */
export function siteAddressOf(site: { baseUrl: string; address?: string | undefined }): string {
  return site.address ?? site.baseUrl;
}

/**
 * The origins of the site besides the one of the address the report names, for "Ook onderdeel van
 * de site". Every origin when that address lies on none of them, such as a main domain that the run
 * itself did not visit.
 */
export function furtherOrigins(site: OriginSource & { address?: string | undefined }): string[] {
  const origins = siteOrigins(site);
  if (site.address === undefined) return origins.slice(1);
  const own = new URL(site.address).origin;
  return origins.filter((origin) => origin !== own);
}

/**
 * The address an evaluation stores apart from the start address, or undefined when the start address
 * is the one to name. Given (`evaluate --url`) it must be an http or https address. Without one, a run
 * with a login names the origin of the site: its start address is the page a person pointed at after
 * logging in, which is a page somewhere in the application, not the site.
 */
export function siteAddressFor(baseUrl: string, options: { url?: string | undefined; loggedIn: boolean }): string | undefined {
  if (options.url !== undefined) {
    const url = URL.canParse(options.url) ? new URL(options.url) : null;
    if (url === null || (url.protocol !== "http:" && url.protocol !== "https:")) throw new Error(`--url "${options.url}" is geen http- of https-adres`);
    // The address goes into the evaluation, the report and the statement: never a name or password in it.
    if (url.username !== "" || url.password !== "") throw new Error("--url bevat een gebruikersnaam of wachtwoord; geef het adres zonder");
    return url.href;
  }
  if (!options.loggedIn) return undefined;
  const origin = `${new URL(baseUrl).origin}/`;
  return origin === baseUrl ? undefined : origin;
}

/** The hosts of the site, with the port where the address has one ("127.0.0.1:4710"), as `URL.host` gives them. */
export function siteHosts(source: OriginSource): string[] {
  return [...new Set(siteOrigins(source).map((origin) => new URL(origin).host))];
}

/** Whether an address lies on one of the origins of the site. */
export function isOwnAddress(url: string, origins: readonly string[]): boolean {
  try {
    return origins.includes(new URL(url).origin);
  } catch {
    return false;
  }
}

/** The origins of the site as one phrase for a reader: "https://example.nl en https://docs.example.nl". */
export function originsNl(origins: readonly string[]): string {
  return origins.length <= 1 ? origins.join("") : `${origins.slice(0, -1).join(", ")} en ${origins.at(-1)}`;
}

/** The name of the site in a task for an agent: its host, or its hosts when it has more than one ("example.nl en docs.example.nl"). */
export function siteLabel(source: OriginSource): string {
  const names = [...new Set(siteOrigins(source).map((origin) => new URL(origin).hostname))];
  return originsNl(names);
}

/**
 * The origin given on the command line as one of the site: scheme, host and port. A path is
 * allowed and dropped, so `https://docs.example.nl/start` gives `https://docs.example.nl`.
 * Throws a message for the reader when it is not an address with http or https.
 */
export function parseOrigin(text: string): string {
  let parsed: URL;
  try {
    parsed = new URL(text.trim());
  } catch {
    throw new Error(`--also-origin "${text}" is geen adres; geef het schema, de host en eventueel de poort, zoals https://docs.example.nl`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error(`--also-origin "${text}" is geen adres met http:// of https://`);
  return parsed.origin;
}

/** The addresses asked for at inventory to see the page for a missing address: one per origin of the site. An older run has the one it always had. */
export function notFoundProbes(inventory: { notFoundProbe: string; notFoundProbes?: readonly string[] | undefined }): string[] {
  return inventory.notFoundProbes && inventory.notFoundProbes.length > 0 ? [...inventory.notFoundProbes] : [inventory.notFoundProbe];
}

/**
 * The part of the first origin that the run is about: the start address up to its last slash.
 * A site that lives under a path of a host shared with other sites (`https://host/team/site/`)
 * is only that path; a start address on the root gives the whole origin, with its slash.
 */
export function scopePrefix(baseUrl: string): string {
  const parsed = new URL(baseUrl);
  return `${parsed.origin}${parsed.pathname.slice(0, parsed.pathname.lastIndexOf("/") + 1)}`;
}

/** Whether an address lies within the run: under the prefix on the first origin, anywhere on a further origin. */
export function isInScope(url: string, origins: readonly string[], prefix: string): boolean {
  if (!isOwnAddress(url, origins)) return false;
  const parsed = new URL(url);
  return parsed.origin !== origins[0] || `${parsed.origin}${parsed.pathname}`.startsWith(prefix) || `${parsed.origin}${parsed.pathname}/` === prefix;
}

/** The first line of the scope of an evaluation: every page under the start path of the first origin, and every page on each further origin. */
export function pagesInScopeNl(origins: readonly string[], baseUrl?: string): string {
  const prefix = baseUrl === undefined ? null : scopePrefix(baseUrl);
  if (prefix === null || prefix === `${origins[0]}/`) return `Alle pagina's op ${originsNl(origins)}`;
  const under = `Alle pagina's onder ${prefix}`;
  return origins.length <= 1 ? under : `${under}, en alle pagina's op ${originsNl(origins.slice(1))}`;
}

/** The origins of a new inventory: the one of the start address first, then each further one once, in the order given. */
export function originsOfRun(baseUrl: string, also: readonly string[] = []): string[] {
  const main = new URL(baseUrl).origin;
  return [...new Set([main, ...also.map(parseOrigin)])];
}

/**
 * A part of the site that the run leaves out (`inventory --exclude-path`): an origin of the site and a path below it,
 * as `https://example.nl/gebruikers`. A `*` in the path stands for one whole segment, so two of them, one per
 * segment, leave out every page two segments deep, such as the repositories of the visitors of a platform. A page is under
 * the path when its segments start with the segments of the path: `/gebruikers` and `/gebruikers/a`, not `/gebruikersvoorwaarden`.
 */
export function parseExcludedPath(text: string, origins: readonly string[]): string {
  const trimmed = text.trim();
  const usage = "geef een pad zoals /gebruikers, of een adres met het pad zoals https://docs.example.nl/archief";
  let parsed: URL;
  try {
    parsed = new URL(trimmed, `${origins[0]}/`);
  } catch {
    throw new Error(`--exclude-path "${text}" is geen pad; ${usage}`);
  }
  if (!trimmed.startsWith("/") && !/^https?:\/\//i.test(trimmed)) throw new Error(`--exclude-path "${text}" begint niet met / of met http:// of https://; ${usage}`);
  if (!origins.includes(parsed.origin)) throw new Error(`--exclude-path "${text}" ligt niet op een origin van de site (${originsNl(origins)})`);
  if (parsed.search || parsed.hash) throw new Error(`--exclude-path "${text}" heeft een vraag of anker; alleen een pad kan worden uitgesloten`);
  const path = parsed.pathname.replace(/%2A/gi, "*").replace(/\/+$/, "");
  if (path === "") throw new Error(`--exclude-path "${text}" sluit de hele origin uit; laat die origin dan weg`);
  return `${parsed.origin}${path}`;
}

/** The excluded path an address lies under, or null when none (see `parseExcludedPath`). */
export function excludedBy(url: string, excluded: readonly string[]): string | null {
  if (excluded.length === 0) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const segments = pathSegments(parsed.pathname);
  for (const each of excluded) {
    const at = new URL(each);
    if (at.origin !== parsed.origin) continue;
    const wanted = pathSegments(at.pathname);
    if (segments.length >= wanted.length && wanted.every((segment, index) => segment === "*" || segment === segments[index])) return each;
  }
  return null;
}

/**
 * The segments of a path as a server reads them: decoded, without empty ones, in lower case. A server answers
 * `/gebr%75ikers/a` and `//gebruikers/a` as `/gebruikers/a`, and a platform often `/Gebruikers/a` too; leaving out a little more is the safe side.
 */
const pathSegments = (pathname: string): string[] =>
  pathname
    .split("/")
    .filter(Boolean)
    .map((segment) => {
      try {
        return decodeURIComponent(segment).toLowerCase();
      } catch {
        return segment.toLowerCase();
      }
    });

/** The excluded paths of a new inventory, each once, in the order given. */
export function excludedPathsOfRun(origins: readonly string[], given: readonly string[] = []): string[] {
  return [...new Set(given.map((text) => parseExcludedPath(text, origins)))];
}

/** The line in the scope of an evaluation for one excluded path: what was left out, that it was a choice, and how many addresses the inventory found there. */
export function excludedPathNl(path: string, found: number): string {
  const star = path.includes("*") ? " Een * staat voor één deel van het pad." : "";
  const counted = found === 0 ? "De inventarisatie vond er geen adres." : `De inventarisatie vond er ${found === 1 ? "1 adres" : `${found} adressen`} en nam er geen op.`;
  return `Pagina's onder ${path}, die bij het begin van het onderzoek buiten de afbakening zijn gehouden.${star} ${counted}`;
}

/** The schemes a run talks to a site over. Every other scheme (file:, data:, blob:, javascript: and the like) is never in the scope of a run. */
export const WEB_SCHEMES: readonly string[] = ["http:", "https:", "ws:", "wss:"];

/**
 * The host of an address as the scope of a run compares it: the host name with the port. The
 * usual ports (80 and 443) are left off, so http, https, ws and wss of one host are one host;
 * any other port is a host of its own, as it is a server of its own.
 */
export function scopeHost(url: URL): string {
  return url.port === "" || url.port === "80" || url.port === "443" ? url.hostname : `${url.hostname}:${url.port}`;
}

/** A host given on the command line (`--allow-host`), as the scope compares it: a host name, a host name with a port, or a whole address. */
export function scopeHostOf(text: string): string {
  const trimmed = text.trim();
  try {
    return scopeHost(new URL(trimmed.includes("://") ? trimmed : `http://${trimmed}`));
  } catch {
    throw new Error(`--allow-host "${text}" is geen host; geef een naam zoals cdn.example.nl, eventueel met een poort`);
  }
}

function ipv4(host: string): number[] | null {
  const parts = host.split(".");
  if (parts.length !== 4 || !parts.every((part) => /^\d{1,3}$/.test(part))) return null;
  const numbers = parts.map(Number);
  return numbers.every((number) => number <= 255) ? numbers : null;
}

/**
 * Whether a host name, as `URL.hostname` gives it, is an address on this machine or on a local
 * network: loopback (and 0.0.0.0, which reaches this machine too), the private ranges (10/8,
 * 172.16/12, 192.168/16, 100.64/10, fc00::/7), link-local (169.254/16, fe80::/10), a name without a dot, and names under
 * the endings a local network uses. A public name that points to such an address is not recognised: nothing is looked up. A site on the internet that embeds such an address points into the
 * network of whoever runs loep, never at itself.
 */
export function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (/(^|\.)(localhost|local|lan|internal|intranet|home\.arpa|fritz\.box)$/.test(host) || !/[.:]/.test(host)) return true;
  // An IPv4 address written as IPv6 (::ffff:7f00:1, or through a translator 64:ff9b::7f00:1) is that IPv4 address.
  const mapped = /^(?:::ffff:|64:ff9b::|::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
  const high = mapped ? parseInt(mapped[1]!, 16) : 0;
  const low = mapped ? parseInt(mapped[2]!, 16) : 0;
  const four = mapped ? [high >> 8, high & 255, low >> 8, low & 255] : ipv4(host);
  if (four) {
    const [a, b] = four as [number, number];
    return a === 0 || a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
  }
  if (!host.includes(":")) return false;
  if (host === "::" || host === "::1") return true;
  const first = parseInt(host.split(":")[0] || "0", 16);
  // fc00::/7 (unique local) and fe80::/10 (link-local).
  return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80;
}

/**
 * Whether an address found on the site (an embedded window) lies on this machine or a local
 * network while the site itself does not. Such an address is left out of the inventory and the
 * scope. A site that runs locally, such as the test site, may embed one: there it is part of the site.
 */
export function privateFromPublicSite(url: string, origins: readonly string[]): boolean {
  return isPrivateHost(new URL(url).hostname) && !origins.some((origin) => isPrivateHost(new URL(origin).hostname));
}

/** The national login services a site can send a visitor to, with the hosts they live on and the word a link or button names them by. */
const LOGIN_SERVICES: readonly { name: string; hosts: readonly string[]; word: RegExp }[] = [
  { name: "DigiD", hosts: ["digid.nl"], word: /\bdigid\b/i },
  { name: "eHerkenning", hosts: ["eherkenning.nl"], word: /\b(e-?herkenning|erecognition)\b/i },
  { name: "eIDAS", hosts: [], word: /\beidas\b/i },
];

/** Words that say a link or control logs the visitor in, in Dutch and in English. */
const LOGIN_WORD = /\b(inlog\w*|in te loggen|log ?in|login|aanmelden|meld (u|je) aan|sign ?in|log ?on)\b/i;

/** A link or a control as the scope reads it: where it goes and what it is called. */
export interface NamedElement {
  href?: string | null;
  text: string;
  ax?: { name?: string | null } | null;
}

/**
 * The login services the site sends a visitor to, in a fixed order: a link to a host of the
 * service, or a link or control that names it to log in ("Inloggen met DigiD", a button "DigiD",
 * a link "Inloggen" to /auth/digid). A link that only mentions it ("Wat is DigiD?") does not count. A site with none of them
 * gets no word about them in its scope, so the scope does not suggest a login the site lacks.
 */
export function loginServicesLinked(elements: readonly NamedElement[]): string[] {
  const found = new Set<string>();
  for (const element of elements) {
    let host = "";
    try {
      if (element.href) host = new URL(element.href).hostname.toLowerCase();
    } catch {
      // An address that does not parse names no host.
    }
    const name = `${element.ax?.name ?? ""} ${element.text}`;
    // A name counts when it is the service alone ("DigiD") or speaks of logging in, so a news item or a page that explains DigiD does not.
    const words = `${name} ${element.href ?? ""}`;
    for (const service of LOGIN_SERVICES) {
      const alone = (part: string): boolean => service.word.test(part) && part.replace(service.word, "").replace(/[\s\p{P}]/gu, "") === "";
      const named = service.word.test(words) && (LOGIN_WORD.test(words) || alone(element.ax?.name ?? "") || alone(element.text));
      if (service.hosts.some((own) => host === own || host.endsWith(`.${own}`)) || named) found.add(service.name);
    }
  }
  return LOGIN_SERVICES.map((service) => service.name).filter((name) => found.has(name));
}

/** The line of the scope about other parties' websites, with the login services the site links to when it has any. */
export function thirdPartiesOutOfScopeNl(services: readonly string[]): string {
  const base = "Websites van derden waarnaar wordt gelinkt";
  if (services.length === 0) return base;
  return `${base}, ook inloggen bij ${originsNl(services)}: ${services.length === 1 ? "die dienst heeft" : "die diensten hebben"} een eigen toegankelijkheidsverklaring`;
}
