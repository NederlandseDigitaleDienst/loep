/** Serves one site of scenarios.ts, on this machine only. */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Machine, PageSource, Scenario } from "./scenarios.ts";

export interface Seen {
  at: number;
  method: string;
  path: string;
  /** A page a browser opened, not a file of it or a question of a script. */
  page: boolean;
}

export interface Served {
  origin: string;
  other: string;
  seen: Seen[];
  /** Make the change of the scenario, once. */
  change(): void;
  close(): Promise<void>;
}

const STYLE = `*{box-sizing:border-box}body{margin:0;font:1.125rem/1.6 Arial,sans-serif;color:#1a1a1a;background:#fff}header,main,footer{max-width:60rem;margin:0 auto;padding:1rem}header{border-bottom:2px solid #154273}a{color:#154273}nav.site a{display:inline-block;margin-right:1.25rem;padding:.25rem 0}label{display:block}input,textarea{font:inherit;width:100%;max-width:30rem;border:2px solid #555;padding:.4rem}button{font:inherit;background:#154273;color:#fff;border:0;padding:.6rem 1rem}:focus-visible{outline:3px solid #000;outline-offset:3px}#melding{position:fixed;inset:0;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center}#melding>div{background:#fff;padding:1.5rem;max-width:32rem}.balk{display:flex;gap:2rem;max-width:60rem;margin:0 auto;padding:1rem}.onderwerpen{position:relative}.vlak.open{position:absolute;top:100%;left:0;z-index:2;background:#fff;border:2px solid #154273;padding:0 1.5rem 0 0;min-width:12rem}`;

function render(scenario: Scenario, path: string, source: PageSource, other: string): string {
  const links = Object.entries(scenario.pages).filter(([, page]) => page.linked !== false).filter(([address]) => !address.startsWith("/nieuws/") || path === "/" || path.startsWith("/nieuws/"));
  const nav = links.map(([address, page]) => `<a href="${address}"${address === path ? ' aria-current="page"' : ""}>${page.title}</a>`).join("\n");
  return `<!doctype html>
<html lang="nl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${source.title} - Gemeente ${scenario.name}</title><style>${STYLE}</style></head>
<body>${source.before ?? ""}<header><p>Gemeente ${scenario.name}</p><nav class="site" aria-label="Pagina's">${nav}</nav></header>
<main>${source.body}</main><footer><p>Gemeente ${scenario.name}</p></footer>${source.script ? `<script>${source.script.replaceAll("{other}", other)}</script>` : ""}</body></html>`;
}

const listen = (server: Server, port: number): Promise<number> =>
  new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve((server.address() as AddressInfo).port);
    });
  });
const shut = (server: Server): Promise<void> =>
  new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });

/** `port` 0 takes a free one, for a test; a run needs the fixed port, so the address in two runs is the same. */
export async function serveScenario(scenario: Scenario, options: { port?: number } = {}): Promise<Served> {
  const seen: Seen[] = [];
  let port = options.port ?? scenario.port;
  let closed = false;
  let reopen: NodeJS.Timeout | null = null;
  const otherServer = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/json", "access-control-allow-origin": "*" }).end(JSON.stringify(["Losse stoeptegel in de Dorpsstraat", "Lantaarnpaal uit bij het plein"]));
  });
  // Another name and not only another port: loep takes every port of a host of the site for the site itself.
  const other = `http://localhost:${await listen(otherServer, options.port === 0 ? 0 : scenario.port + 20)}`;

  const server = createServer((request, response) => {
    const { pathname } = new URL(request.url ?? "/", "http://127.0.0.1");
    const method = request.method ?? "GET";
    const page = request.headers["sec-fetch-dest"] === "document";
    seen.push({ at: Date.now(), method, path: pathname, page });
    if (page) scenario.onPage?.(pathname, machine, Date.now());
    request.resume();
    if (method !== "GET" && method !== "HEAD") return void response.writeHead(200, { "content-type": "text/plain; charset=utf-8" }).end("Ontvangen\n");
    if (scenario.respond?.(request, response, machine)) return;
    const head = { "cache-control": "no-store" };
    if (pathname === "/sitemap.xml") {
      return void response.writeHead(200, { ...head, "content-type": "application/xml" }).end(`<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${Object.keys(scenario.pages).map((path) => `<url><loc>${machine.origin}${path}</loc></url>`).join("")}</urlset>`);
    }
    const source = Object.hasOwn(scenario.pages, pathname) ? scenario.pages[pathname] : undefined;
    // The page for a missing address has the same frame around it as every other page.
    const known = source ?? { ...scenario.pages["/"], title: "Niet gevonden", body: "<h1>Deze pagina bestaat niet</h1><p>Kies een pagina in het menu.</p>" };
    response.writeHead(source ? 200 : 404, { ...head, "content-type": "text/html; charset=utf-8" }).end(render(scenario, pathname, known, other));
  });
  const machine: Machine = {
    origin: "",
    other,
    changed: false,
    refuseFor: (ms) => {
      if (closed || reopen !== null) return;
      // The answer that is on its way still leaves; after that the port is closed and a connection is refused, not hung.
      setTimeout(() => void shut(server), 50);
      reopen = setTimeout(() => {
        reopen = null;
        if (!closed) void listen(server, port);
      }, ms);
    },
  };
  port = await listen(server, port);
  machine.origin = `http://127.0.0.1:${port}`;
  return {
    origin: machine.origin,
    other,
    seen,
    change: () => {
      if (machine.changed) return;
      machine.changed = true;
      scenario.changeAt?.change(machine);
    },
    close: async () => {
      closed = true;
      if (reopen !== null) clearTimeout(reopen);
      await Promise.all([shut(server), shut(otherServer)]);
    },
  };
}
