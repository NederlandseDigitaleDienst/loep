#!/usr/bin/env node
/**
 * Serves the two sites with hard pages and the other party they use. Node built-ins only, nothing leaves the machine.
 *
 *   node fixtures/lastig/serve.ts [--clean 4720] [--defect 4721] [--third 4722] [--log <file>]
 *
 * Every request that is not a GET or HEAD goes to the log as one JSON object per line. The reading service asks for its
 * texts with a POST that sends nothing about the visitor; it stands in the log as "read", as in fixtures/serve.ts.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { HARD_SITES, hardOrigin, type HardSiteKey } from "./build.ts";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".vtt": "text/vtt; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".webm": "video/webm",
  ".png": "image/png",
  ".pdf": "application/pdf",
  ".zip": "application/zip",
};
const TEXT = new Set([".html", ".css", ".js", ".txt", ".vtt", ".xml"]);
const KEYS = Object.keys(HARD_SITES) as HardSiteKey[];
/** The address of the reading service for its texts. */
export const READING_TEXTS = "/voorlezen/taal";

export interface HardLogEntry {
  site: HardSiteKey;
  kind: "request" | "read";
  method: string;
  path: string;
}

export interface HardServer {
  origins: Record<HardSiteKey, string>;
  /** What was sent to a site or to the other party, apart from the question of the reading service. */
  writes(): HardLogEntry[];
  close(): Promise<void>;
}

export async function startHardSites(options: { ports?: Partial<Record<HardSiteKey, number>>; logFile?: string } = {}): Promise<HardServer> {
  const origins = {} as Record<HardSiteKey, string>;
  const servers: Server[] = [];
  const entries: HardLogEntry[] = [];
  const log = (entry: HardLogEntry): void => {
    entries.push(entry);
    if (options.logFile) appendFileSync(options.logFile, `${JSON.stringify({ time: new Date().toISOString(), ...entry })}\n`);
  };
  if (options.logFile) mkdirSync(dirname(options.logFile), { recursive: true });
  /** The files name the default ports; replace them with the ports in use. */
  const rewrite = (text: string): string => KEYS.reduce((result, key) => result.replaceAll(hardOrigin(key), origins[key]), text);

  const send = (response: ServerResponse, path: string, status: number, head: boolean): void => {
    const body = TEXT.has(extname(path)) ? Buffer.from(rewrite(readFileSync(path, "utf8"))) : readFileSync(path);
    const type = path.endsWith(`${sep}nieuws.xml`) ? "application/rss+xml; charset=utf-8" : (TYPES[extname(path)] ?? "application/octet-stream");
    response.writeHead(status, { "content-type": type, "content-length": body.length, "cache-control": "no-store" }).end(head ? undefined : body);
  };

  const close = async (): Promise<void> => {
    for (const server of servers) {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  };

  try {
    for (const key of KEYS) {
      const root = join(import.meta.dirname, "sites", HARD_SITES[key].dir);
      const server = createServer((request, response) => {
        const method = request.method ?? "GET";
        const { pathname } = new URL(request.url ?? "/", "http://127.0.0.1");
        if (key === "thirdParty" && pathname === READING_TEXTS && (method === "POST" || method === "OPTIONS")) {
          log({ site: key, kind: "read", method, path: pathname });
          request.resume();
          response.writeHead(200, { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type", "content-type": "application/json", "cache-control": "no-store" });
          return void response.end(method === "OPTIONS" ? undefined : JSON.stringify({ knop: "Lees deze pagina voor", gestart: "Het voorlezen is gestart." }));
        }
        if (method !== "GET" && method !== "HEAD") {
          log({ site: key, kind: "request", method, path: pathname });
          request.resume();
          return void response.writeHead(405, { "content-type": "text/plain; charset=utf-8" }).end("Niet toegestaan\n");
        }
        const path = normalize(join(root, pathname.endsWith("/") ? `${pathname}index.html` : pathname));
        if (path.startsWith(root + sep) && existsSync(path) && statSync(path).isFile() && pathname !== "/404.html") return send(response, path, 200, method === "HEAD");
        const missing = join(root, "404.html");
        if (existsSync(missing)) return send(response, missing, 404, method === "HEAD");
        response.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("Niet gevonden\n");
      });
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(options.ports?.[key] ?? HARD_SITES[key].port, "127.0.0.1", resolve);
      });
      servers.push(server);
      origins[key] = `http://${HARD_SITES[key].host}:${(server.address() as AddressInfo).port}`;
    }
  } catch (error) {
    await close();
    throw error;
  }
  return { origins, writes: () => entries.filter((entry) => entry.kind === "request"), close };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { clean: { type: "string" }, defect: { type: "string" }, third: { type: "string" }, log: { type: "string" } } });
  const ports: Partial<Record<HardSiteKey, number>> = {};
  for (const [key, value] of [["clean", values.clean], ["defect", values.defect], ["thirdParty", values.third]] as const) if (value !== undefined) ports[key] = Number(value);
  const sites = await startHardSites({ ports, ...(values.log ? { logFile: values.log } : {}) });
  process.stdout.write(KEYS.map((key) => `${HARD_SITES[key].name.padEnd(12)} ${sites.origins[key]}\n`).join(""));
  process.on("SIGINT", () => void sites.close().then(() => process.exit(0)));
}
