#!/usr/bin/env node
/**
 * Serves the sites that are built like a large government portal. Node built-ins only, nothing leaves the machine.
 *
 *   node fixtures/praktijk/serve.ts [--hazelmeer 4760] [--iepenmeer 4761]
 *   LOEP_PRAKTIJK_WACHTWOORD=... node fixtures/praktijk/serve.ts --sealed <file>
 *   LOEP_PRAKTIJK_WACHTWOORD=... node fixtures/praktijk/serve.ts --sealed <file> --key > <file>
 *   node fixtures/praktijk/serve.ts --reference iepenmeer > <file>
 *
 * The second form serves the sealed sites for a measurement from memory: their pages never reach the disk. The third opens
 * the key of those sites, with its own password. The last writes the key of a working site for `loep dev compare`.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { PRACTICE_DEFECTS, PRACTICE_SITES, type PracticeSite } from "./key.ts";
import { fromJson, openSealed, PASSWORD_VARIABLE, portalReference, readSealed, type PortalSite } from "./sealed.ts";
import { practiceFiles } from "./site.ts";

export interface PortalServer {
  origins: Record<string, string>;
  /** Everything that came in and was no GET or HEAD: a site never asks for that. */
  writes: { site: string; method: string; path: string }[];
  close(): Promise<void>;
}

export function practiceSites(): PortalSite[] {
  return (Object.keys(PRACTICE_SITES) as PracticeSite[]).map((id) => ({ id, name: PRACTICE_SITES[id].name, port: PRACTICE_SITES[id].port, files: practiceFiles(id) }));
}

export async function servePortals(sites: PortalSite[], ports: Record<string, number | undefined> = {}): Promise<PortalServer> {
  const origins: Record<string, string> = {};
  const writes: PortalServer["writes"] = [];
  const servers: Server[] = [];
  const close = async (): Promise<void> => {
    for (const server of servers) {
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    }
  };
  try {
    for (const site of sites) {
      const server = createServer((request, response) => {
        const method = request.method ?? "GET";
        const { pathname } = new URL(request.url ?? "/", "http://127.0.0.1");
        if (method !== "GET" && method !== "HEAD") {
          writes.push({ site: site.id, method, path: pathname });
          request.resume();
          return void response.writeHead(405, { "content-type": "text/plain; charset=utf-8" }).end("Alleen lezen.\n");
        }
        const found = site.files.get(pathname);
        const file = found ?? site.files.get("/404")!;
        response.writeHead(found && pathname !== "/404" ? 200 : 404, { "content-type": file.type, "content-length": file.body.length, "cache-control": "no-store" }).end(method === "HEAD" ? undefined : file.body);
      });
      servers.push(server);
      await new Promise<void>((done, fail) => server.once("error", fail).listen(ports[site.id] ?? site.port, "127.0.0.1", done));
      origins[site.id] = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    }
  } catch (error) {
    await close();
    throw error;
  }
  return { origins, writes, close };
}

function main(): Promise<void> | void {
  const { values } = parseArgs({ options: { hazelmeer: { type: "string" }, iepenmeer: { type: "string" }, sealed: { type: "string" }, key: { type: "boolean" }, reference: { type: "string" } } });
  if (values.reference !== undefined) {
    const site = PRACTICE_SITES[values.reference as PracticeSite];
    if (!site) throw new Error(`Onbekende site: ${values.reference}. Kies ${Object.keys(PRACTICE_SITES).join(" of ")}.`);
    return void process.stdout.write(`${JSON.stringify(portalReference(site.name, site.right ? [] : PRACTICE_DEFECTS), null, 2)}\n`);
  }
  const password = process.env[PASSWORD_VARIABLE];
  if (values.key && !values.sealed) throw new Error("--key hoort bij --sealed <bestand>.");
  if (values.sealed && !password) throw new Error(`Zet het wachtwoord in ${PASSWORD_VARIABLE}.`);
  if (values.sealed && values.key) return void process.stdout.write(openSealed(readSealed(values.sealed), "key", password!));
  const sites = values.sealed ? fromJson(openSealed(readSealed(values.sealed), "sites", password!)) : practiceSites();
  const port = (text: string | undefined): number | undefined => (text === undefined ? undefined : Number(text));
  return servePortals(sites, { hazelmeer: port(values.hazelmeer), iepenmeer: port(values.iepenmeer) }).then((server) => {
    for (const site of sites) process.stdout.write(`${site.name}: ${server.origins[site.id]}/\n`);
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main();
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n`);
    process.exitCode = 1;
  }
}
