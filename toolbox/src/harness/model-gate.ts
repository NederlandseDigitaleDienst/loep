import { spawn } from "node:child_process";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { appendFileSync, existsSync, linkSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest, type IncomingHttpHeaders, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { request as httpsRequest } from "node:https";
import { homedir } from "node:os";
import { join } from "node:path";
import { isIP, type Socket } from "node:net";
import { connect as tlsConnect } from "node:tls";
import { fileURLToPath } from "node:url";

/*
 * The request gate. A provider such as VLAM limits how many requests of one key run at the same time:
 * the eleventh gets a 429 at once. loep used to stay under that by counting agents, but an agent waits on its
 * tools a third of the time, so that count leaves most of the room unused. The gate counts requests instead.
 *
 * It is a small HTTP server on 127.0.0.1, one per machine, shared by every run whatever its LOEP_HOME: the
 * limit is per key, not per backlog. OpenCode talks to it instead of to the address of the provider. The path
 * holds where the request goes (the real address, the limit and the proxy to use), signed with a token of the machine,
 * so one gate serves every provider and every run without a configuration of its own, and the port is the lock:
 * a second gate cannot bind it. The signature keeps out every other program on the machine, such as a page in a
 * browser, and holds an agent to the route of its run: without it the gate would send anything anywhere.
 *
 * Per address of a provider it lets `limit` requests run, and puts the rest in a queue, first come first
 * served. Runs that ask another limit for the same provider get the lowest one asked in the last
 * `LIMIT_HELD_MS`. A 429 it tries again itself, with a growing pause, before the agent sees anything. The
 * answer goes back as it comes in, so a stream of OpenCode streams.
 *
 * A provider that is gone for some minutes it waits out as well, for a route that asks for that (`holdMs`). An
 * agent that gets an error stops, and everything it measured and read is then done again by another: in one audit
 * that cost a tenth of all tokens. Held, the agent goes on where it was. Only an answer that never started is
 * tried again, so no agent gets half an answer twice.
 *
 * What it never does: write down a header, a body or a key. Authorization goes through as it came. Its log
 * holds per request the time, the wait, the duration, the status and the host of the provider.
 */

/** Where a request goes, as the path of the gate carries it. */
export interface Route {
  /** The real base address of the provider, such as https://vlam.example/v1. */
  upstream: string;
  /** How many requests to this provider run at the same time. */
  limit: number;
  /** An HTTP proxy that leads to the provider, such as the tunnel of vlam-code, or null for none. */
  proxy: string | null;
  /** How long the gate keeps trying while the provider is gone, in ms from the moment the request came in; 0 to say so at once. */
  holdMs: number;
}

export const DEFAULT_GATE_PORT = 47821;
/** The default limit: VLAM allows 10, and one place stays free for whoever works with the same key by hand. */
export const DEFAULT_REQUESTS_AT_ONCE = 9;
/**
 * How long the gate waits for the provider to start its answer (the status and headers). A provider that took
 * the request and never answers would hold a place of the limit for as long as OpenCode waits. A streamed
 * answer starts within seconds; after the start a long stream is not cut.
 */
export const UPSTREAM_RESPONSE_MS = 5 * 60_000;
/**
 * How long a request of an agent waits for a provider that is gone. The outages of VLAM that were measured took one
 * to ten minutes. What takes longer needs a pause of the waves or a person, and for that the agent has to hear it.
 */
export const OUTAGE_HOLD_MS = 15 * 60_000;
/**
 * The same for a 400 without a reason, which a balancer in front of the model gives when the model behind it is gone. It is
 * shorter: a request that really is wrong gets the same answer every time.
 */
export const BARE_400_HOLD_MS = 5 * 60_000;
/** What the gate answers on, so `ensureGate` knows it is this gate and not something else on the port. */
const HEALTH_PATH = "/loep-gate";
const GATE_NAME = "loep-model-gate";
/** Raise when what the gate takes in its path changes: a gate of another protocol is stopped and started anew. 2: the token in the path. 3: the proxy and certificates of the machine. 4: a signature of the route instead of the token. 5: how long it holds a request. */
export const GATE_PROTOCOL = 5;
/** How long after its last question a gate still counts as in use: an agent thinks or runs a tool between two questions. */
export const GATE_QUIET_MS = 15 * 60_000;

/** Which token a gate takes, without saying it: the start of its sha256. */
export const tokenPrint = (token: string): string => createHash("sha256").update(token).digest("hex").slice(0, 12);
/**
 * How long a limit a run asked counts after its last request. A run at work asks every few seconds; once the
 * run with the lowest limit is gone this long, the limit of the others holds again.
 */
export const LIMIT_HELD_MS = 10 * 60_000;

export const gatePort = (env: NodeJS.ProcessEnv = process.env): number => {
  const port = Number(env["LOEP_GATE_PORT"] ?? DEFAULT_GATE_PORT);
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : DEFAULT_GATE_PORT;
};

/** The folder of the gate: per machine, not per LOEP_HOME, because the limit is per key. */
export const gateDir = (env: NodeJS.ProcessEnv = process.env): string =>
  env["LOEP_GATE_DIR"] ?? join(env["XDG_STATE_HOME"] || join(env["HOME"] || homedir(), ".local", "state"), "loep", "model-gate");

const toBase64Url = (text: string): string => Buffer.from(text, "utf8").toString("base64url");

/**
 * The token of the gate on this machine, in its folder, made the first time it is asked. Only the person can read it,
 * and no agent does: the address OpenCode gets holds a signature made with it (`gateBaseUrl`). It is written whole to a
 * file of its own and then linked to its name, so a run that reads it at the same moment never finds it empty, and
 * a link never replaces a token that is there: of runs that start at once, the first link counts for all of them.
 */
export function gateToken(env: NodeJS.ProcessEnv = process.env): string {
  const dir = gateDir(env);
  const path = join(dir, "token");
  if (!existsSync(path)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const own = join(dir, `token.${String(process.pid)}.${randomBytes(4).toString("hex")}`);
    try {
      writeFileSync(own, randomBytes(24).toString("hex"), { mode: 0o600, flag: "wx" });
      linkSync(own, path);
    } catch (error) {
      // Another run made it first: that one counts.
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    } finally {
      rmSync(own, { force: true });
    }
  }
  const token = readFileSync(path, "utf8").trim();
  if (token === "") throw new Error(`het token van de verzoekpoort in ${path} is leeg. Verwijder dat bestand; loep maakt dan een nieuw token`);
  return token;
}

/** What says that loep itself made a route: an agent knows the one in its own address, and cannot make another for an address of its choice (#177). */
const signatureOf = (route: string, token: string): string => createHmac("sha256", token).update(route).digest("hex");

/** The base address OpenCode gets instead of that of the provider. */
export function gateBaseUrl(route: Route, port: number, token: string): string {
  const encoded = toBase64Url(JSON.stringify({ u: route.upstream.replace(/\/+$/, ""), n: route.limit, p: route.proxy, h: route.holdMs }));
  return `http://127.0.0.1:${String(port)}/${signatureOf(encoded, token)}/r/${encoded}`;
}

/** Whether loep signed the route with `token`, the route and the rest of the path out of a request to the gate, or null when it is no request for a provider. */
export function parseGatePath(url: string, token: string): { signed: boolean; route: Route; rest: string } | null {
  const match = /^\/([A-Za-z0-9_-]+)\/r\/([A-Za-z0-9_-]+)(\/[^?]*)?(\?.*)?$/.exec(url);
  if (match === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(match[2]!, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== "object") return null;
  const { u, n, p, h } = parsed as Record<string, unknown>;
  if (typeof u !== "string" || !/^https?:\/\/[^/\s]+/.test(u)) return null;
  if (typeof n !== "number" || !Number.isInteger(n) || n < 1) return null;
  if (p !== null && (typeof p !== "string" || !/^http:\/\/[^/\s]+/.test(p))) return null;
  if (typeof h !== "number" || !Number.isFinite(h) || h < 0) return null;
  return { signed: sameText(match[1]!, signatureOf(match[2]!, token)), route: { upstream: u, limit: n, proxy: p, holdMs: h }, rest: `${match[3] ?? ""}${match[4] ?? ""}` };
}

/** One line of the log of the gate. Nothing in it comes from a header or a body. */
export interface GateLogLine {
  at: string;
  host: string;
  waitMs: number;
  ms: number;
  status: number | null;
  attempts: number;
  /** How many ran for this provider when the request got its place, itself included. */
  running: number;
  /** How many waited behind it at that moment. */
  queued: number;
}

export interface GateOptions {
  /** The token that signed the route in the path of every request (`gateToken`). */
  token: string;
  /** Where a line goes per request. */
  log?: (line: GateLogLine) => void;
  /** The pause before a request is tried again, by attempt (1 is the first retry). */
  backoffMs?: (attempt: number, retryAfter: string | undefined) => number;
  /** How many times one request is sent at most when the provider keeps answering 429. */
  maxAttempts?: number;
  /** Called when the gate has had no request for a provider for `idleMs`, also when it never got one. A health check or a refused request does not count. */
  onIdle?: () => void;
  idleMs?: number;
  /** How long to wait for the status and headers of the provider; `UPSTREAM_RESPONSE_MS` when absent. */
  responseTimeoutMs?: number;
  /** Where the proxy of the machine is read (`machineProxy`); the environment of the process when absent. */
  env?: NodeJS.ProcessEnv;
}

/** What the gate passes on from the machine when it starts: how to reach a provider behind a proxy or with a certificate of its own. */
export const GATE_NETWORK_ENV = ["NODE_EXTRA_CA_CERTS", "HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "NO_PROXY", "no_proxy"];

/** Whether a host is this machine itself: a proxy elsewhere cannot reach it. */
export const isLoopback = (host: string): boolean => host === "localhost" || host.endsWith(".localhost") || host === "::1" || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);

/** A host of NO_PROXY or of an address, without brackets, port or leading dot: `[::1]:8080` and `::1` are one host. */
export function bareHost(entry: string): string {
  const host = entry.trim().toLowerCase();
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(host);
  if (bracketed) return bracketed[1]!;
  // More than one colon and no brackets: an IPv6 address without a port.
  if ((host.match(/:/g) ?? []).length > 1) return host;
  return host.replace(/:\d+$/, "").replace(/^\*?\./, "");
}

/**
 * The proxy of the machine for a provider, as OpenCode would use it: HTTPS_PROXY for https and HTTP_PROXY for http, unless
 * the provider is this machine itself or NO_PROXY names the host, by its name or as the end of it. A proxy without a
 * scheme is http. Null when there is none. A range of addresses (CIDR) in NO_PROXY is not read.
 */
export function machineProxy(target: URL, env: NodeJS.ProcessEnv): string | null {
  const proxy = target.protocol === "https:" ? env["HTTPS_PROXY"] || env["https_proxy"] : env["HTTP_PROXY"] || env["http_proxy"];
  if (!proxy) return null;
  const host = bareHost(target.hostname);
  if (isLoopback(host)) return null;
  const skipped = (env["NO_PROXY"] || env["no_proxy"] || "")
    .split(",")
    .map(bareHost)
    .filter((entry) => entry !== "");
  if (skipped.some((entry) => entry === "*" || host === entry || host.endsWith(`.${entry}`))) return null;
  return proxy.includes("://") ? proxy : `http://${proxy}`;
}

/** A pause of 1, 2, 4 ... seconds up to 20, or what Retry-After says when that is shorter than a minute, with some spread. */
export function defaultBackoffMs(attempt: number, retryAfter: string | undefined): number {
  const asked = retryAfter !== undefined && /^\d+(\.\d+)?$/.test(retryAfter.trim()) ? Number(retryAfter) * 1000 : null;
  const base = asked !== null && asked <= 60_000 ? asked : Math.min(1000 * 2 ** (attempt - 1), 20_000);
  return base + Math.floor(Math.random() * 250);
}

/** What a gateway in front of the model says when the model itself is gone. */
const GONE = new Set([502, 503, 504]);

/**
 * Whether the body of a 400 gives no reason: `400 Bad Request` and nothing of what was wrong. A 400 about the request
 * itself, such as a context that is too long, says so, and trying that again would change nothing.
 */
export function bare400(body: string): boolean {
  let message = body;
  try {
    const parsed = JSON.parse(body) as { error?: { message?: unknown } | null; message?: unknown } | null;
    const said = parsed?.error?.message ?? parsed?.message;
    if (typeof said === "string") message = said;
  } catch {
    // Not JSON: the text itself is what it says.
  }
  const first = message.trim().split("\n")[0]!.trim();
  return /^(?:litellm\.BadRequestError: )?(?:[A-Za-z_]+Exception - )?(?:Bad Request: )?(?:400 )?Bad Request$/i.test(first);
}

/** The whole body of an answer, for the few that are read before they go on. */
async function bodyOf(response: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  try {
    for await (const chunk of response) chunks.push(chunk as Buffer);
  } catch {
    // It broke off: the status is what counts, and what came in goes along.
  }
  return Buffer.concat(chunks);
}

interface Pool {
  limit: number;
  running: number;
  queue: Array<() => void>;
  /** Per limit a run asked, when it last asked it. */
  asked: Map<number, number>;
}

/** The lowest limit asked within `LIMIT_HELD_MS`; a limit asked longer ago is forgotten. */
export function heldLimit(asked: Map<number, number>, now: number): number {
  for (const [limit, at] of asked) if (now - at > LIMIT_HELD_MS) asked.delete(limit);
  return Math.min(...asked.keys());
}

const sameText = (given: string, wanted: string): boolean => given.length === wanted.length && timingSafeEqual(Buffer.from(given), Buffer.from(wanted));

/** Headers that belong to one connection and are not passed on. */
const HOP_BY_HOP = new Set(["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "proxy-connection", "te", "trailer", "transfer-encoding", "upgrade", "host", "content-length"]);

function forwardHeaders(headers: IncomingHttpHeaders): Record<string, string | string[]> {
  const kept: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(headers)) if (value !== undefined && !HOP_BY_HOP.has(name.toLowerCase())) kept[name] = value;
  return kept;
}

/** Open a request to the provider: straight, or through a CONNECT tunnel of the proxy. */
function openUpstream(target: URL, method: string, headers: Record<string, string | string[]>, proxy: string | null, onResponse: (response: IncomingMessage) => void, onError: (error: Error) => void): { abort: () => void; send: (body: Buffer) => void } {
  const secure = target.protocol === "https:";
  const port = Number(target.port || (secure ? 443 : 80));
  // Node looks a host with brackets up in DNS: an IPv6 address connects without them, while Host and CONNECT keep them.
  const host = bareHost(target.hostname);
  const options = { method, hostname: host, port, path: `${target.pathname}${target.search}`, headers: { ...headers, host: target.host } };
  let current: ReturnType<typeof httpRequest> | null = null;
  let aborted = false;
  let pending: Buffer | null = null;
  let handshake: Socket | null = null;
  /** Without a socket: straight to the provider. With one: over that tunnel, which is already open and, for https, already secure. */
  const start = (tunnel?: Socket): void => {
    if (aborted) {
      tunnel?.destroy();
      return;
    }
    // A request over a socket that is already connected must be plain HTTP: https.request would wait for a
    // connect event that an open socket never gives again.
    current =
      tunnel === undefined
        ? (secure ? httpsRequest : httpRequest)({ ...options, agent: false }, onResponse)
        : // No agent: with one, node ignores createConnection and connects to the provider itself, past the proxy.
          httpRequest({ ...options, createConnection: () => tunnel }, onResponse);
    current.on("error", onError);
    if (pending !== null) current.end(pending);
  };
  if (proxy === null) start();
  else {
    const via = new URL(proxy);
    // A proxy of a company often asks who is there: the name and password in its address.
    const login = via.username ? { "proxy-authorization": `Basic ${Buffer.from(`${decodeURIComponent(via.username)}:${decodeURIComponent(via.password)}`).toString("base64")}` } : {};
    const connect = httpRequest({ method: "CONNECT", hostname: bareHost(via.hostname), port: Number(via.port || 80), path: `${target.hostname}:${String(port)}`, headers: { host: `${target.hostname}:${String(port)}`, ...login }, agent: false });
    connect.on("connect", (response, socket) => {
      if (response.statusCode !== 200) {
        socket.destroy();
        onError(new Error(`de proxy gaf ${String(response.statusCode)} op CONNECT`));
        return;
      }
      if (aborted) {
        socket.destroy();
        return;
      }
      if (!secure) {
        start(socket);
        return;
      }
      // TLS takes no address as server name and throws on one; `host` is then what the certificate is checked against.
      const secured = tlsConnect({ socket, host, servername: isIP(host) === 0 ? host : "" }, () => start(secured));
      secured.on("error", onError);
      // An abort during the handshake must close this socket too: the CONNECT request no longer owns it.
      handshake = secured;
    });
    connect.on("error", onError);
    connect.end();
    current = connect;
  }
  return {
    abort: () => {
      aborted = true;
      current?.destroy();
      handshake?.destroy();
    },
    send: (body) => {
      pending = body;
      if (current !== null && current.method !== "CONNECT") current.end(body);
    },
  };
}

/** The gate as a server that does not listen yet. */
export function createGate(options: GateOptions): Server & { pools: Map<string, Pool> } {
  const pools = new Map<string, Pool>();
  const log = options.log ?? ((): void => {});
  const backoff = options.backoffMs ?? defaultBackoffMs;
  const maxAttempts = options.maxAttempts ?? 8;
  const responseTimeoutMs = options.responseTimeoutMs ?? UPSTREAM_RESPONSE_MS;
  let idleTimer: NodeJS.Timeout | null = null;
  let open = 0;
  /** When the last question for a provider came in, in ms; null before the first. */
  let lastRequestAt: number | null = null;
  const busy = (): void => {
    open += 1;
    lastRequestAt = Date.now();
    if (idleTimer !== null) clearTimeout(idleTimer);
    idleTimer = null;
  };
  /** Count the idle time from now: once the gate listens, and after its last open request. */
  const startIdle = (): void => {
    if (options.onIdle === undefined) return;
    idleTimer = setTimeout(options.onIdle, options.idleMs ?? 60 * 60_000);
    idleTimer.unref();
  };
  const done = (): void => {
    open -= 1;
    if (open === 0) startIdle();
  };

  const acquire = (pool: Pool, cancelled: () => boolean): Promise<boolean> =>
    new Promise((resolve) => {
      if (pool.running < pool.limit && pool.queue.length === 0) {
        pool.running += 1;
        resolve(true);
        return;
      }
      const waiter = (): void => {
        if (cancelled()) {
          resolve(false);
          release(pool);
          return;
        }
        resolve(true);
      };
      pool.queue.push(waiter);
    });
  /** Give the place to the first in the queue, or free it. A place passes on without being free in between. */
  const release = (pool: Pool): void => {
    if (pool.queue.length > 0 && pool.running <= pool.limit) pool.queue.shift()!();
    else pool.running -= 1;
  };
  /** Fill places that came free because the limit went up. */
  const pump = (pool: Pool): void => {
    while (pool.running < pool.limit && pool.queue.length > 0) {
      pool.running += 1;
      pool.queue.shift()!();
    }
  };

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const url = req.url ?? "/";
    if (url === HEALTH_PATH) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ gate: GATE_NAME, protocol: GATE_PROTOCOL, token: tokenPrint(options.token), pid: process.pid, lastRequestAt: lastRequestAt === null ? null : new Date(lastRequestAt).toISOString(), pools: Object.fromEntries([...pools].map(([host, pool]) => [host, { limit: pool.limit, running: pool.running, queued: pool.queue.length }])) }));
      return;
    }
    const parsed = parseGatePath(url, options.token);
    if (parsed === null || !parsed.signed) {
      req.resume();
      res.writeHead(parsed === null ? 404 : 403, { "content-type": "text/plain; charset=utf-8" });
      res.end(parsed === null ? "loep model gate: unknown path\n" : "loep model gate: wrong signature\n");
      return;
    }
    const { route, rest } = parsed;
    const target = new URL(`${route.upstream}${rest}`);
    const host = target.host;
    const pool = pools.get(host) ?? { limit: route.limit, running: 0, queue: [], asked: new Map<number, number>() };
    pools.set(host, pool);
    // The lowest limit of the runs that ask now holds for all: a run with a higher one cannot crowd a run with a lower one.
    pool.asked.set(route.limit, Date.now());
    pool.limit = heldLimit(pool.asked, Date.now());
    pump(pool);
    busy();
    const arrived = Date.now();
    let gone = false;
    let finished = false;
    let upstream: ReturnType<typeof openUpstream> | null = null;
    res.on("close", () => {
      if (!res.writableFinished) {
        gone = true;
        upstream?.abort();
      }
    });
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const body = Buffer.concat(chunks);
      if (gone) return;
      const got = await acquire(pool, () => gone);
      if (!got || gone) {
        if (got) release(pool);
        return;
      }
      const placed = Date.now();
      const running = pool.running;
      const queued = pool.queue.length;
      let attempts = 0;
      let limited = 0;
      let status: number | null = null;
      let timedOut = false;
      /** An answer that was read already, as the provider gave it. */
      const pass = (response: IncomingMessage, said: Buffer): void => {
        res.writeHead(response.statusCode ?? 502, forwardHeaders(response.headers));
        res.end(said);
        finished = true;
      };
      try {
        for (;;) {
          attempts += 1;
          const headers = forwardHeaders(req.headers);
          if (body.length > 0 || !["GET", "HEAD"].includes(req.method ?? "GET")) headers["content-length"] = String(body.length);
          /** Pause before the next attempt when the provider is gone and the request may wait `holdMs`; false when the agent has to hear it. */
          const waits = async (holdMs: number, retryAfter?: string): Promise<boolean> => {
            const pause = backoff(attempts, retryAfter);
            if (gone || Date.now() - arrived + pause > holdMs) return false;
            await new Promise((resolve) => setTimeout(resolve, pause));
            return !gone;
          };
          const asked = new Promise<IncomingMessage>((resolve, reject) => {
            const timer = setTimeout(() => {
              timedOut = true;
              upstream?.abort();
              reject(new Error("no answer"));
            }, responseTimeoutMs);
            const settle =
              <T>(then: (value: T) => void) =>
              (value: T): void => {
                clearTimeout(timer);
                then(value);
              };
            upstream = openUpstream(target, req.method ?? "GET", headers, route.proxy ?? machineProxy(target, options.env ?? process.env), settle(resolve), settle(reject));
            upstream.send(body);
          });
          let response: IncomingMessage;
          try {
            response = await asked;
          } catch (error) {
            // A provider that took the request and said nothing already had its time.
            if (!timedOut && (await waits(route.holdMs))) continue;
            throw error;
          }
          status = response.statusCode ?? 502;
          const retryAfter = response.headers["retry-after"];
          if (status === 429 && limited + 1 < maxAttempts && !gone) {
            limited += 1;
            response.resume();
            await new Promise((resolve) => setTimeout(resolve, backoff(limited, retryAfter)));
            if (gone) return;
            continue;
          }
          if (GONE.has(status) && route.holdMs > 0) {
            const said = await bodyOf(response);
            if (await waits(route.holdMs, retryAfter)) continue;
            if (gone) return;
            pass(response, said);
            return;
          }
          if (status === 400 && route.holdMs > 0) {
            const said = await bodyOf(response);
            if (bare400(said.toString("utf8")) && (await waits(Math.min(route.holdMs, BARE_400_HOLD_MS), retryAfter))) continue;
            if (gone) return;
            pass(response, said);
            return;
          }
          res.writeHead(status, forwardHeaders(response.headers));
          // A stream goes on as it comes: every piece is written when it arrives.
          res.flushHeaders();
          await new Promise<void>((resolve) => {
            response.on("data", (chunk: Buffer) => res.write(chunk));
            response.on("end", () => {
              res.end();
              resolve();
            });
            response.on("error", () => {
              res.destroy();
              resolve();
            });
            response.on("aborted", () => {
              res.destroy();
              resolve();
            });
            res.on("close", () => {
              response.destroy();
              resolve();
            });
          });
          finished = true;
          return;
        }
      } catch {
        if (!res.headersSent && !gone) {
          // A provider that never started its answer is a gateway timeout; one that could not be reached a bad gateway.
          status = timedOut ? 504 : 502;
          const message = timedOut ? `loep model gate: the provider did not answer within ${String(Math.round(responseTimeoutMs / 1000))} seconds` : "loep model gate: the provider could not be reached";
          res.writeHead(status, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: { message, type: "gate_error" } }));
        } else res.destroy();
      } finally {
        release(pool);
        log({ at: new Date(arrived).toISOString(), host, waitMs: placed - arrived, ms: Date.now() - placed, status: gone && !finished ? null : status, attempts, running, queued });
      }
    } finally {
      done();
    }
  };

  const server = createServer((req, res) => {
    void handle(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  }) as Server & { pools: Map<string, Pool> };
  // A stream of minutes must not be cut by the server itself.
  server.requestTimeout = 0;
  server.headersTimeout = 60_000;
  server.pools = pools;
  // A gate that never gets a request has to stop as well.
  server.once("listening", startIdle);
  return server;
}

/** What answers on the port: nothing, something else, or a gate with its protocol, the print of its token and its process. */
export type GateHealth = { kind: "none" } | { kind: "other" } | { kind: "gate"; protocol: number | null; token: string | null; pid: number | null; busy: number; lastRequestAt: number | null };

/** Whether the gate answers on the port, and which gate. */
export async function gateHealth(port: number = gatePort()): Promise<GateHealth> {
  return new Promise((resolve) => {
    const req = httpRequest({ hostname: "127.0.0.1", port, path: HEALTH_PATH, method: "GET", timeout: 2000, agent: false }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => (text += chunk));
      res.on("end", () => {
        try {
          const answer = JSON.parse(text) as { gate?: unknown; protocol?: unknown; token?: unknown; pid?: unknown; lastRequestAt?: unknown; pools?: Record<string, { running?: unknown; queued?: unknown }> };
          if (answer.gate !== GATE_NAME) return resolve({ kind: "other" });
          // The questions it is answering or holding in its queue, over every pool.
          const busy = Object.values(answer.pools ?? {}).reduce((sum, pool) => sum + (typeof pool.running === "number" ? pool.running : 0) + (typeof pool.queued === "number" ? pool.queued : 0), 0);
          resolve({ kind: "gate", protocol: typeof answer.protocol === "number" ? answer.protocol : null, token: typeof answer.token === "string" ? answer.token : null, pid: typeof answer.pid === "number" ? answer.pid : null, busy, lastRequestAt: typeof answer.lastRequestAt === "string" ? Date.parse(answer.lastRequestAt) || null : null });
        } catch {
          resolve({ kind: "other" });
        }
      });
    });
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve({ kind: "none" }));
    req.end();
  });
}

/** How many gates that do not fit one start stops, one after the other, before it leaves the port to a person. */
const MAX_GATES_STOPPED = 5;

const SELF = fileURLToPath(import.meta.url);

/** Whether a gate takes what this toolbox sends it: the same protocol and the token of the machine as it is now. */
const fits = (health: GateHealth, token: string): boolean => health.kind === "gate" && health.protocol === GATE_PROTOCOL && health.token === tokenPrint(token);

/**
 * Start the gate when it does not run yet, and wait until it answers. Two runs that start it at the same time
 * are no problem: only one binds the port, and the other stops. A gate of an older loep, or one that took a token
 * that was made anew since, would refuse every request: it is stopped and a new one started, also by two runs at
 * once. A gate that was still starting when another took the port can take it once that one is stopped, with the token
 * of before: that one is stopped as well. An error when something else holds the port, or when the old gate is busy or
 * does not stop.
 */
export async function ensureGate(env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const port = gatePort(env);
  const token = gateToken(env);
  const dir = gateDir(env);
  for (let stopped = 0; ; ) {
    const now = await gateHealth(port);
    if (fits(now, token)) return port;
    if (now.kind === "other") throw new Error(`op poort ${String(port)} van 127.0.0.1 draait iets anders dan de verzoekpoort van loep. Kies een andere poort met LOEP_GATE_PORT`);
    if (now.kind === "gate") {
      if (stopped === MAX_GATES_STOPPED) throw new Error(`op poort ${String(port)} draait na het stoppen van de oude verzoekpoort weer iets dat niet past. Stop het zelf en start opnieuw`);
      await stopGate(port, now, dir, token);
      stopped++;
      continue;
    }
    startGate(port, dir, env);
    const until = Date.now() + 10_000;
    let answer: GateHealth = now;
    while (answer.kind === "none") {
      if (Date.now() >= until) throw new Error(`de verzoekpoort van loep start niet op poort ${String(port)}; zie ${join(dir, "gate.log")}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
      answer = await gateHealth(port);
    }
  }
}

/** Start the gate as a process of its own, that goes on when this one ends. */
function startGate(port: number, dir: string, env: NodeJS.ProcessEnv): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const out = openSync(join(dir, "gate.log"), "a", 0o600);
  // Only what node needs and what reaches the provider: the gate gets no key. Authorization comes with every request.
  // Certificates and a proxy as well: node reads NODE_EXTRA_CA_CERTS only when it starts.
  const network = Object.fromEntries(GATE_NETWORK_ENV.flatMap((name) => (env[name] === undefined ? [] : [[name, env[name]]])));
  const childEnv: NodeJS.ProcessEnv = { PATH: env["PATH"] ?? "", HOME: env["HOME"] ?? homedir(), ...network, LOEP_GATE_PORT: String(port), LOEP_GATE_DIR: dir };
  spawn(process.execPath, [SELF, "serve"], { detached: true, stdio: ["ignore", out, out], env: childEnv }).unref();
}

/** The process the gate of this machine wrote down when it started to listen, or null. */
function recordedPid(dir: string): number | null {
  try {
    const pid = (JSON.parse(readFileSync(join(dir, "gate.json"), "utf8")) as { pid?: unknown }).pid;
    return typeof pid === "number" ? pid : null;
  } catch {
    return null;
  }
}

/**
 * Stop a gate that does not fit, and wait until it is gone or replaced. Only a gate whose process is the one in `gate.json`
 * of this machine is stopped, and only when it has no question running or waiting and got none in the last
 * `GATE_QUIET_MS`: an agent between two questions to the model still counts on it. A gate from before `lastRequestAt`
 * counts by its running and waiting questions alone. Another run that stops the same gate at the same moment is no
 * problem: whoever sees the port free, a gate that fits or another process, goes on.
 */
export async function stopGate(port: number, health: Extract<GateHealth, { kind: "gate" }>, dir: string, token: string): Promise<void> {
  const why = health.protocol !== GATE_PROTOCOL ? "van een oudere versie van loep" : "met een ander token dan nu op deze machine staat";
  if (health.pid === null) throw new Error(`op poort ${String(port)} draait een verzoekpoort ${why}, en ze zegt niet welk proces ze is. Stop haar zelf en start opnieuw`);
  const gone = (now: GateHealth): boolean => now.kind === "none" || fits(now, token) || (now.kind === "gate" && now.pid !== health.pid);
  const pid = String(health.pid);
  if (health.busy > 0) throw new Error(`op poort ${String(port)} draait een verzoekpoort ${why} (proces ${pid}), en die is nog bezig met ${String(health.busy)} ${health.busy === 1 ? "vraag" : "vragen"} van een andere run. Wacht tot die run klaar is en start dan opnieuw`);
  const quietFor = health.lastRequestAt === null ? null : Date.now() - health.lastRequestAt;
  if (quietFor !== null && quietFor < GATE_QUIET_MS) throw new Error(`op poort ${String(port)} draait een verzoekpoort ${why} (proces ${pid}), en die kreeg ${String(Math.max(1, Math.round(quietFor / 60_000)))} minuten geleden nog een vraag van een andere run. Wacht tot ze ${String(GATE_QUIET_MS / 60_000)} minuten niets kreeg en start dan opnieuw`);
  if (recordedPid(dir) !== health.pid) {
    // Another run that replaced it wrote its own process down: then the new gate already answers.
    if (gone(await gateHealth(port))) return;
    throw new Error(`op poort ${String(port)} draait een verzoekpoort ${why} (proces ${pid}), en ${join(dir, "gate.json")} noemt dat proces niet. loep stopt haar daarom niet. Stop haar zelf en start opnieuw`);
  }
  try {
    process.kill(health.pid, "SIGTERM");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw new Error(`op poort ${String(port)} draait een verzoekpoort ${why} (proces ${pid}), en loep kan haar niet stoppen: ${(error as Error).message}`);
  }
  for (const until = Date.now() + 10_000; Date.now() < until; ) {
    if (gone(await gateHealth(port))) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`de verzoekpoort ${why} op poort ${String(port)} (proces ${pid}) stopt niet. Stop haar zelf en start opnieuw`);
}

/** Run the gate in this process until it has been idle for an hour. */
export function serveGate(env: NodeJS.ProcessEnv = process.env): void {
  const dir = gateDir(env);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const requests = join(dir, "requests.jsonl");
  const port = gatePort(env);
  const server = createGate({
    token: gateToken(env),
    log: (line) => {
      try {
        appendFileSync(requests, `${JSON.stringify(line)}\n`, { mode: 0o600 });
      } catch {
        // A full disk must not stop a request.
      }
    },
    onIdle: () => server.close(() => process.exit(0)),
  });
  // Stopped by a run that replaces it: no new connections, and what is under way is answered first.
  process.once("SIGTERM", () => {
    server.close(() => process.exit(0));
    // A stream that never ends does not keep the old gate alive.
    setTimeout(() => process.exit(0), 10 * 60_000).unref();
  });
  server.on("error", (error: NodeJS.ErrnoException) => {
    // Another gate was first: that one serves.
    if (error.code === "EADDRINUSE") process.exit(0);
    process.stderr.write(`${new Date().toISOString()} ${error.message}\n`);
    process.exit(1);
  });
  server.listen(port, "127.0.0.1", () => {
    writeFileSync(join(dir, "gate.json"), `${JSON.stringify({ pid: process.pid, port, since: new Date().toISOString() })}\n`, { mode: 0o600 });
    process.stderr.write(`${new Date().toISOString()} de verzoekpoort luistert op 127.0.0.1:${String(port)}\n`);
  });
}

if (process.argv[1] === SELF && process.argv[2] === "serve") serveGate();
