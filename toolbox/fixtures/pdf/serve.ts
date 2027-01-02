#!/usr/bin/env node
/**
 * Serves the two sites with a long pdf. Node built-ins only, nothing leaves the machine.
 *
 *   node fixtures/pdf/serve.ts [--zilverbeek 4730] [--koperbeek 4731]
 *
 * Each site is one page with a link to its annual report. The page is the same on both sites and right.
 */
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { PDF_SITES, type PdfSite } from "./key.ts";

const REPORT = "/jaarverslag-2025.pdf";
const SITES = Object.keys(PDF_SITES) as PdfSite[];
export const reportOf = (site: PdfSite): string => join(import.meta.dirname, "sites", site, REPORT);

const page = (title: string, name: string, body: string): string => `<!doctype html>
<html lang="nl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} | ${name}</title>
<style>
body { margin: 0 auto; max-width: 40rem; padding: 1rem; font: 1.125rem/1.6 sans-serif; color: #1b1f1c; background: #fff; }
a { color: #0b4f6c; }
a:focus-visible { outline: 3px solid #0b4f6c; outline-offset: 3px; }
</style>
</head>
<body>
<main>
<h1>${title}</h1>
${body}
</main>
</body>
</html>
`;

export interface PdfServer {
  origins: Record<PdfSite, string>;
  close(): Promise<void>;
}

export async function startPdfSites(ports: Partial<Record<PdfSite, number>> = {}): Promise<PdfServer> {
  const origins = {} as Record<PdfSite, string>;
  const servers: Server[] = [];
  const close = async (): Promise<void> => {
    for (const server of servers) {
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    }
  };
  try {
    for (const site of SITES) {
      const { name, port } = PDF_SITES[site];
      const home = page("Jaarverslag 2025", name, `<p>In het jaarverslag van ${name} leest u wat wij in 2025 hebben gedaan en wat het heeft gekost.</p>\n<p><a href="${REPORT}">Jaarverslag 2025 (pdf, 24 pagina's)</a></p>`);
      const missing = page("Pagina niet gevonden", name, `<p>Deze pagina bestaat niet. <a href="/">Ga naar het jaarverslag</a>.</p>`);
      const server = createServer((request, response) => {
        const { pathname } = new URL(request.url ?? "/", "http://127.0.0.1");
        const answer = (status: number, type: string, body: string | Buffer): void => void response.writeHead(status, { "content-type": type, "content-length": Buffer.byteLength(body), "cache-control": "no-store" }).end(request.method === "HEAD" ? undefined : body);
        if (request.method !== "GET" && request.method !== "HEAD") answer(405, "text/plain; charset=utf-8", "Alleen lezen.");
        else if (pathname === REPORT) answer(200, "application/pdf", readFileSync(reportOf(site)));
        else if (pathname === "/") answer(200, "text/html; charset=utf-8", home);
        else answer(404, "text/html; charset=utf-8", missing);
      });
      servers.push(server);
      await new Promise<void>((done, fail) => server.once("error", fail).listen(ports[site] ?? port, "127.0.0.1", done));
      origins[site] = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    }
  } catch (error) {
    await close();
    throw error;
  }
  return { origins, close };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { zilverbeek: { type: "string" }, koperbeek: { type: "string" } } });
  const { origins } = await startPdfSites(Object.fromEntries(SITES.filter((site) => values[site] !== undefined).map((site) => [site, Number(values[site])])));
  for (const site of SITES) process.stdout.write(`${PDF_SITES[site].name}: ${origins[site]}/\n`);
}
