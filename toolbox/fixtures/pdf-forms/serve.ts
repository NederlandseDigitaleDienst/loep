#!/usr/bin/env node
/**
 * Serves the two sites with a form in a pdf. Node built-ins only, nothing leaves the machine.
 *
 *   node fixtures/pdf-forms/serve.ts [--vossenbroek 4738] [--kraaienbroek 4739]
 *
 * Each site is one page with a link to its form. The page is the same on both sites and right.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { FORM_SITES, type FormSite } from "./key.ts";
import { applicationForm } from "./make.ts";

const FORM = "/aanvraag-evenement.pdf";
const SITES = Object.keys(FORM_SITES) as FormSite[];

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

export interface FormServer {
  origins: Record<FormSite, string>;
  close(): Promise<void>;
}

export async function startFormSites(ports: Partial<Record<FormSite, number>> = {}): Promise<FormServer> {
  const origins = {} as Record<FormSite, string>;
  const servers: Server[] = [];
  const close = async (): Promise<void> => {
    for (const server of servers) {
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    }
  };
  try {
    for (const site of SITES) {
      const { name, port } = FORM_SITES[site];
      const home = page("Een evenement organiseren", name, `<p>Wilt u in ${name} een feest, markt of wedstrijd in de open lucht houden? Dan hebt u een vergunning nodig. Vul het formulier in op uw computer.</p>\n<p><a href="${FORM}">Vergunning aanvragen (pdf, 12 pagina's)</a></p>`);
      const missing = page("Pagina niet gevonden", name, `<p>Deze pagina bestaat niet. <a href="/">Ga naar de startpagina</a>.</p>`);
      const form = applicationForm(site);
      const server = createServer((request, response) => {
        const { pathname } = new URL(request.url ?? "/", "http://127.0.0.1");
        const answer = (status: number, type: string, body: string | Buffer): void => void response.writeHead(status, { "content-type": type, "content-length": Buffer.byteLength(body), "cache-control": "no-store" }).end(request.method === "HEAD" ? undefined : body);
        if (request.method !== "GET" && request.method !== "HEAD") answer(405, "text/plain; charset=utf-8", "Alleen lezen.");
        else if (pathname === FORM) answer(200, "application/pdf", form);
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
  const { values } = parseArgs({ options: { vossenbroek: { type: "string" }, kraaienbroek: { type: "string" } } });
  const { origins } = await startFormSites(Object.fromEntries(SITES.filter((site) => values[site] !== undefined).map((site) => [site, Number(values[site])])));
  for (const site of SITES) process.stdout.write(`${FORM_SITES[site].name}: ${origins[site]}/\n`);
}
