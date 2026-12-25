/**
 * The text a site sends while it is measured, kept in a trial that has a folder for it. An edit names text in an
 * answer of the server, and what a finished page holds is not that text: scripts changed it.
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserContext } from "playwright";
import { slugForUrl } from "./canonical.ts";
import { maskText } from "./secrets.ts";

export const RECEIVED_DIR = "ontvangen";
export const RECEIVED_LIST = "adressen.jsonl";
/** What an edit can be made in, by content type, with the ending its file gets. */
const TEXT: [type: RegExp, ending: string][] = [
  [/^text\/html\b|^application\/xhtml/i, "html"],
  [/^text\/css\b/i, "css"],
  [/javascript|ecmascript/i, "js"],
  [/^image\/svg/i, "svg"],
  [/\bjson\b/i, "json"],
];

/** An answer with the text of the site. A page for a missing address is one; a site that refuses or is down for a moment is not. */
const isPage = (status: number): boolean => (status >= 200 && status < 300) || status === 404 || status === 410;

export interface Received {
  url: string;
  file: string;
}

export const receivedIn = (dir: string): Received[] => {
  const path = join(dir, RECEIVED_LIST);
  // Two pages that load at once can both be the first with a stylesheet.
  const lines = existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as Received) : [];
  return [...new Map(lines.map((entry) => [entry.url, entry])).values()].sort((a, b) => a.url.localeCompare(b.url));
};

/** Keep the text of every answer this context gets, each address once. */
export function recordReceived(context: BrowserContext, runDir: string): void {
  const dir = join(runDir, RECEIVED_DIR);
  if (!existsSync(dir)) return;
  context.on("response", (response) => {
    const url = response.url().split("#")[0]!;
    const ending = TEXT.find(([type]) => type.test(response.headers()["content-type"] ?? ""))?.[1];
    if (ending === undefined || !/^https?:/.test(url) || response.request().method() !== "GET" || !isPage(response.status())) return;
    const file = `${new URL(url).host.replace(/[^a-z0-9.-]/gi, "_")}-${slugForUrl(url)}.${ending}`;
    if (existsSync(join(dir, file))) return;
    void response.text().then(
      (text) => {
        writeFileSync(join(dir, file), maskText(join(dir, file), text));
        appendFileSync(join(dir, RECEIVED_LIST), maskText(join(dir, RECEIVED_LIST), `${JSON.stringify({ url, file } satisfies Received)}\n`));
      },
      // The page closed before its answer was read. It is loaded more than once, so another time gives it.
      () => undefined,
    );
  });
}
