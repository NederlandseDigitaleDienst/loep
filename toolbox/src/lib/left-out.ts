/**
 * What an inventory opened and kept out of the pages: an answer that is no HTML (a feed, data), and the screen where
 * the editors of the site log in. Neither is a page for a visitor, so a page criterion says nothing about it, and the
 * report names it as not examined (#976).
 */

/**
 * The addresses at which well-known content management systems let their editors log in. The address itself and not
 * the folder: public pages can stand under /cms/, with a login box for visitors in their header. An address where
 * visitors log in as well, such as /user/login, is not among them.
 */
const EDITOR_PATH = /(?:\/wp-login\.php|\/wp-admin(?:\/.*)?|^\/(?:umbraco|typo3|administrator|sitecore|episerver|episerver\/cms|optimizely|optimizely\/cms|cms|siteadmin|craft\/admin)(?:\/(?:index\.php|login(?:\.\w+)?))?)\/?$/i;

export const notHtmlReason = (contentType: string): string => `not an HTML page: ${contentType.split(";")[0]!.trim().toLowerCase()}`;
export const EDITOR_LOGIN_REASON = "login screen of the editors";
export const ELSEWHERE_LOGIN_REASON = "login screen on another site";

/**
 * Why a page is a login screen that is no part of the site for its visitors, or null. `login`: the page asks for a
 * password or a user name. A redirect to a login screen on another host is the service that knows the editors, or the
 * visitors, and not the site; a login page on the site itself stays, unless its path is that of a content management system.
 */
export function loginScreenReason(requested: string, landed: string, login: boolean, hosts: readonly string[]): string | null {
  if (!login) return null;
  const there = new URL(landed);
  if (!hosts.includes(there.hostname)) return ELSEWHERE_LOGIN_REASON;
  return [new URL(requested), there].some((url) => EDITOR_PATH.test(url.pathname)) ? EDITOR_LOGIN_REASON : null;
}

const named = (urls: string[]): string => `${urls.slice(0, 5).join(", ")}${urls.length > 5 ? ` en ${urls.length - 5} andere` : ""}`;

/** One sentence per kind for the limitations of the report and for the terminal; empty when nothing was kept out. */
export function leftOutNl(skipped: readonly { url: string; reason: string }[]): string[] {
  const of = (test: (reason: string) => boolean): string[] => skipped.filter((entry) => test(entry.reason)).map((entry) => entry.url);
  const notHtml = of((reason) => reason.startsWith("not an HTML page: "));
  const editors = of((reason) => reason === EDITOR_LOGIN_REASON);
  const elsewhere = of((reason) => reason === ELSEWHERE_LOGIN_REASON);
  return [
    ...(notHtml.length > 0 ? [`Niet onderzocht, want geen webpagina maar een feed of gegevens: ${named(notHtml)}.`] : []),
    ...(editors.length > 0 ? [`Buiten de afbakening: het inlogscherm voor redacteuren op ${named(editors)}. Loggen bezoekers daar ook in, geef het adres dan mee met --chosen.`] : []),
    ...(elsewhere.length > 0 ? [`Buiten de afbakening: ${named(elsewhere)} ${elsewhere.length === 1 ? "verwijst" : "verwijzen"} door naar een inlogscherm op een andere site.`] : []),
  ];
}

/** The pages of the sample the sweep could not measure, as a limitation of the evaluation: which, how many of how many, why, and what a verdict without a finding is then worth. */
export function unmeasuredPagesNl(pages: readonly { label: string; reasonNl: string }[], inSample: number): string {
  const reasons = [...new Set(pages.map((page) => page.reasonNl.replace(/[.\s]+$/, "")))];
  const one = pages.length === 1;
  return `${pages.length} van de ${inSample} pagina's van de steekproef ${one ? "is" : "zijn"} niet gemeten: ${pages.map((page) => page.label).join(", ")}. loep kon ${one ? "die pagina" : "die pagina's"} niet meten (${reasons.slice(0, 3).join("; ")}${reasons.length > 3 ? `; en ${reasons.length - 3} andere fouten` : ""}). Dat zegt niets over de toegankelijkheid van ${one ? "die pagina" : "die pagina's"}. Een criterium zonder bevinding steunt daar hooguit op wat een beoordelaar zelf bekeek.`;
}
