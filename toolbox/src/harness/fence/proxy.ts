import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { connect as netConnect, createServer as createNetServer, type Server as NetServer, type Socket } from "node:net";
import { bareHost, machineProxy } from "../model-gate.ts";

/*
 * The only way out of the fence: a proxy that connects to the provider of the model and refuses every other
 * address. It sees where a connection goes and not what is in it, so whoever controls the agent can still send
 * something to an account of their own at the same provider (SECURITY.md).
 */

/** Open a connection to `host:port`: straight, or through the proxy of the machine. */
function openTo(host: string, port: number, env: NodeJS.ProcessEnv, done: (error: Error | null, socket?: Socket) => void): void {
  // A connection to port 80 is for http: the proxy of the machine can differ between the two.
  const proxy = machineProxy(new URL(`${port === 80 ? "http" : "https"}://${host.includes(":") ? `[${host}]` : host}:${String(port)}`), env);
  if (proxy === null) {
    const socket = netConnect({ host, port });
    const failed = (error: Error): void => done(error);
    socket.once("error", failed);
    socket.once("connect", () => {
      socket.off("error", failed);
      done(null, socket);
    });
    return;
  }
  const via = new URL(proxy);
  const login = via.username ? { "proxy-authorization": `Basic ${Buffer.from(`${decodeURIComponent(via.username)}:${decodeURIComponent(via.password)}`).toString("base64")}` } : {};
  const target = `${host.includes(":") ? `[${host}]` : host}:${String(port)}`;
  const asked = httpRequest({ method: "CONNECT", hostname: bareHost(via.hostname), port: Number(via.port || 80), path: target, headers: { host: target, ...login }, agent: false });
  asked.on("connect", (response, socket, head) => {
    if (response.statusCode !== 200) {
      socket.destroy();
      return done(new Error(`de proxy gaf ${String(response.statusCode)} op CONNECT`));
    }
    if (head.length > 0) socket.unshift(head);
    done(null, socket);
  });
  asked.on("response", (response) => {
    response.resume();
    done(new Error(`de proxy gaf ${String(response.statusCode)} op CONNECT`));
  });
  asked.on("error", (error) => done(error));
  asked.end();
}

/** Two sockets as one connection: what ends or fails on one side ends the other. */
export function join2(one: Socket, other: Socket): void {
  one.pipe(other);
  other.pipe(one);
  one.on("error", () => other.destroy());
  other.on("error", () => one.destroy());
  one.on("close", () => other.destroy());
  other.on("close", () => one.destroy());
}

/** The proxy, not listening yet. `refused` hears every address it did not let through. */
export function modelProxy(allowed: Set<string>, env: NodeJS.ProcessEnv, refused: (address: string) => void): Server {
  const mayGo = (host: string, port: number): boolean => {
    if (allowed.has(`${host}:${String(port)}`)) return true;
    refused(`${host}:${String(port)}`);
    return false;
  };
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const url = URL.canParse(request.url ?? "") ? new URL(request.url!) : null;
    const host = url === null ? "" : bareHost(url.hostname);
    if (url === null || url.protocol !== "http:" || !mayGo(host, Number(url.port || 80))) {
      response.writeHead(403, { "content-type": "text/plain; charset=utf-8" }).end("loep laat een agent alleen naar de aanbieder van het model\n");
      return;
    }
    openTo(host, Number(url.port || 80), env, (error, socket) => {
      if (error !== null || socket === undefined) {
        response.writeHead(502).end();
        return;
      }
      const { "proxy-connection": _, "proxy-authorization": __, ...headers } = request.headers;
      const onward = httpRequest({ method: request.method, path: `${url.pathname}${url.search}`, headers: { ...headers, host: url.host, connection: "close" }, createConnection: () => socket }, (answer) => {
        response.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(response);
      });
      onward.on("error", () => response.destroy());
      response.on("close", () => onward.destroy());
      request.pipe(onward);
    });
  });
  server.on("connect", (request: IncomingMessage, client: Socket, head: Buffer) => {
    client.on("error", () => client.destroy());
    const [, host = "", port = ""] = /^(.*):(\d+)$/.exec(request.url ?? "") ?? [];
    if (!mayGo(bareHost(host), Number(port))) return void client.end("HTTP/1.1 403 Forbidden\r\nconnection: close\r\n\r\n");
    openTo(bareHost(host), Number(port), env, (error, socket) => {
      if (error !== null || socket === undefined) return void client.end("HTTP/1.1 502 Bad Gateway\r\nconnection: close\r\n\r\n");
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length > 0) socket.write(head);
      join2(client, socket);
    });
  });
  // An agent waits minutes for a model that thinks.
  server.requestTimeout = 0;
  return server;
}

/** A socket that leads to one port of this machine, such as the request gate. */
export const portForward = (port: number): NetServer =>
  createNetServer((client) => {
    const socket = netConnect({ host: "127.0.0.1", port });
    join2(client, socket);
  });
