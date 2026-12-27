import { ReadableStream as WebStream } from "node:stream/web";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { createRequire } from "node:module";
import { connect, createServer as createTcpServer, Server as NetServer, type AddressInfo, type Socket } from "node:net";
import { dirname, join } from "node:path";
import { format } from "node:util";
import type { CompletedRequest, Mockttp } from "mockttp";
import type { Browser, BrowserContext, BrowserContextOptions } from "playwright";
import { renewSessionSecrets } from "../lib/login.ts";
import { MAIL_LINK_SOURCE, mailboxForRun } from "../lib/mailbox.ts";
import { spelledSecretsInUrl } from "../lib/mailparse.ts";
import { endContextSecrets, noteSecretEvent, registerGuarded, isBinaryBody, LONGEST_SPELLING, registerSecrets, shieldForRun, type Shield } from "../lib/secrets.ts";
import { claimLink, isLocalHost, isThisMachine, trialFetch, usedLinks, writeAccess, writeOriginsOf, writesForRun } from "../lib/writes.ts";

/*
 * The boundary of `lib/secrets.ts`. A route of Playwright does not see what the browser asks by
 * itself after a redirect, so a boundary made of routes has holes that no list of cases closes. Here
 * the boundary is a proxy on this machine, mockttp: every browser context of a run with secrets has
 * it as its proxy, and every request leaves through it, in Chromium, Firefox and WebKit alike, also the
 * one after a redirect, after a form that is repeated (307, 308), and the upgrade of a socket. A
 * redirect is never followed here: it goes back to the browser, or for WebKit to `fulfillAnswer`, and
 * the next request passes again.
 *
 * Towards an address a value may go to, the proxy fills in the real values, in the address, the
 * headers, the body and the frames of a socket. In the answer it puts the aliases back before the
 * browser gets a byte of it. Any other origin gets what the browser has, which is aliases.
 *
 * All https of the browser ends here, so the only certificate the browser ever sees is the one of
 * this proxy, and `ignoreHTTPSErrors` means no more than that. The proxy itself checks the site
 * against the normal chain, as a browser would, and only lets a site on this machine go.
 *
 * mockttp 4.6.5 leaves three things open, each with its smallest possible answer here:
 * - It listens on every interface and has no host option: `onLoopback`.
 * - It has no proxy authentication and answers every CONNECT with 200. So the browser talks to a
 *   small gate that asks for a password and then only passes bytes (`admit`). A connection that does
 *   not come through the gate gets nothing from any rule (`throughGate`).
 * - It cannot change the frames of a socket. So `swapSocket` takes the place of `handle` on its step, and
 *   wraps the two sockets when they are made. This leans on its inside and on the version pinned
 *   in package.json: the tests in `test/mailbox-boundary.test.ts` and `test/secrets.test.ts` hold it.
 *
 * What the browser does not send through a proxy is what this has to guard against, so a browser
 * is first shown to use it (`boundaryForContext`), and is refused when it does not. WebKit on macOS
 * skips a proxy for a new connection to this machine, so a context of WebKit opens none: `proceed` in
 * `browser/session.ts` fetches everything through this proxy, and the browser only gets the answer.
 */

/** The shield for a request of a run, or null: no secrets, or an address no value may go to. */
export function shieldOf(runDir: string | null | undefined, url: string): Shield | null {
  if (!runDir) return null;
  const shield = shieldForRun(runDir);
  return shield?.covers(url) ? shield : null;
}

/** Headers that say something about one connection. */
const HOP_BY_HOP = new Set(["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "proxy-connection", "te", "trailer", "transfer-encoding", "upgrade"]);
/** Headers that say something about the body as it came from the server. */
const STALE_HEADERS = new Set(["content-encoding", "content-length", "etag", "digest", "content-md5"]);
/** The body that goes out is swapped whole; a request larger than this is no form and is refused. */
export const MAX_REQUEST_BYTES = 64 * 1024 * 1024;
const MAX_HEAD_BYTES = 256 * 1024;
/** With this set to 1 the boundary refuses every address that is not on this machine: for a trial that may not reach anything else. */
export const LOCAL_ONLY_ENV = "LOEP_BOUNDARY_LOCAL_ONLY";

/**
 * How the boundary says that it refused something: no status a site uses, so it cannot be taken for
 * an answer of the site. The header says why, and the guard makes a blocked entry of it.
 */
export const REFUSED_STATUS = 599;
export const REFUSED_HEADER = "x-loep-grens";

/** For a test: a made-up host name, on a server on this machine with a certificate of its own. */
export interface BoundaryNetwork {
  lookup?: { servers: string[] };
  trustedCa?: string[];
}

let network: BoundaryNetwork = {};

/** For a test: where the boundary finds the hosts. */
export function setBoundaryNetwork(next: BoundaryNetwork): void {
  network = next;
}

const withoutHopByHop = (headers: IncomingHttpHeaders): Record<string, string | string[]> => Object.fromEntries(Object.entries(headers).filter((entry): entry is [string, string | string[]] => entry[1] !== undefined && !HOP_BY_HOP.has(entry[0])));

/** The headers of a request as the site gets them. An address in a header is spelled the way the site spelled it. */
function outwardHeaders(shield: Shield, headers: IncomingHttpHeaders): Record<string, string | string[]> {
  const swap = (name: string, value: string): string => (name === "referer" ? shield.outwardUrl(value) : shield.outward(value));
  return Object.fromEntries(Object.entries(withoutHopByHop(headers)).map(([name, value]) => [name, Array.isArray(value) ? value.map((part) => swap(name, part)) : swap(name, value)]));
}

const JSON_BODY = /^application\/(?:[\w.+-]*\+)?json\b/i;

/** Headers that are a number or a date by definition: they hold no value of a run, and a short value that happens to match would break them. */
const FIXED_HEADERS = new Set(["accept-ranges", "age", "content-length", "content-range", "date", "expires", "last-modified", "retry-after"]);

const headerInward = (shield: Shield, name: string, value: string): string => (FIXED_HEADERS.has(name) ? value : shield.inward(value));

const headersInward = (shield: Shield, headers: IncomingHttpHeaders): Record<string, string | string[]> =>
  Object.fromEntries(
    Object.entries(headers)
      .filter((entry): entry is [string, string | string[]] => entry[1] !== undefined)
      .map(([name, value]) => [name, Array.isArray(value) ? value.map((part) => headerInward(shield, name, part)) : headerInward(shield, name, value)]),
  );

/** Why a value of a guarded address is not filled in: without the permission to send, such an address may not be opened, and the guard of a page does not see every request. */
const GUARDED_REFUSED_NL = "deze run mag niet versturen, en een persoonlijke link openen telt als versturen: de echte waarde is niet ingevuld";

/** Why an address is refused in a trial that stays on this machine. */
const LOCAL_ONLY_NL = "dit adres ligt buiten deze machine, en deze run blijft hier";

const refusalAnswer = (reasonNl: string) => ({ statusCode: REFUSED_STATUS, statusMessage: "Geweigerd door de grens van loep", headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", [REFUSED_HEADER]: encodeURIComponent(reasonNl) }, body: `loep: ${reasonNl}\n` });

/** How far a link through another party may lead, and how long that party may take per step. */
const MAX_PARTY_HOPS = 5;
const PARTY_TIMEOUT_MS = 10_000;

let loopbackTurn: Promise<unknown> = Promise.resolve();

/** Listen on this machine only: mockttp asks for every interface, and offers no way to say otherwise. One at a time: the second would keep the replacement of the first for good. */
function onLoopback(start: () => Promise<void>): Promise<void> {
  const turn = loopbackTurn.then(async () => {
    const listen = NetServer.prototype.listen;
    NetServer.prototype.listen = function (this: NetServer, ...args: unknown[]): NetServer {
      return (listen as (...parts: unknown[]) => NetServer).apply(this, args.length === 1 && typeof args[0] === "number" ? [args[0], "127.0.0.1"] : args);
    } as typeof listen;
    try {
      await start();
    } finally {
      NetServer.prototype.listen = listen;
    }
  });
  loopbackTurn = turn.catch(() => undefined);
  return turn;
}

// ---- When mockttp takes a connection for a loop --------------------------------------------------------------------------

/** The two ends of a connection, as a socket of Node has them. */
export interface SocketEnds {
  localAddress?: string;
  localPort?: number;
  remoteAddress?: string;
  remotePort?: number;
}

const plainIp = (address: string | undefined): string | undefined => address?.replace(/^::ffff:/i, "");

/**
 * Whether a connection that comes in is the other end of one that mockttp opened: a request it passes on that comes back to
 * itself. mockttp 4.6.5 only compares the port it sent from with the port the request came from. Linux gives connections to
 * different addresses the same port, so the connection of the gate to mockttp and one from mockttp to a site on this machine
 * can share a port, the more often the more connections are open at once. mockttp then answers 500 in place of the page, a
 * stylesheet or a script, and what is measured is not the page. Both ends together tell a real loop apart.
 */
export function isSocketLoop(outgoing: Iterable<SocketEnds>, incoming: SocketEnds): boolean {
  for (const socket of outgoing) {
    if (!socket.localAddress || !socket.localPort || !socket.remoteAddress || !socket.remotePort) continue;
    if (plainIp(socket.localAddress) === plainIp(incoming.remoteAddress) && socket.localPort === incoming.remotePort && plainIp(socket.remoteAddress) === plainIp(incoming.localAddress) && socket.remotePort === incoming.localPort) return true;
  }
  return false;
}

/** The status mockttp answers with when it fails itself: a proxy that did not get the answer, which the watch of `session/safety.ts` notes as not loaded. */
export const PROXY_FAILED_STATUS = 502;

let mockttpFixed = false;

/**
 * Put `isSocketLoop` in the place of the one of mockttp, and let a failure of mockttp itself answer `PROXY_FAILED_STATUS` instead
 * of 500, which a site can answer as well. Leans on the inside of the version pinned in package.json: `test/boundary-loop.test.ts` holds it.
 */
function fixMockttp(): void {
  if (mockttpFixed) return;
  const require = createRequire(import.meta.url);
  const dist = dirname(require.resolve("mockttp"));
  const sockets = require(join(dist, "util", "socket-util.js")) as { isSocketLoop?: unknown };
  const steps = require(join(dist, "rules", "requests", "request-step-impls.js")) as { PassThroughStepImpl?: { prototype: { handle?: (...args: unknown[]) => Promise<unknown> } } };
  const handle = steps.PassThroughStepImpl?.prototype.handle;
  if (typeof sockets.isSocketLoop !== "function" || typeof handle !== "function") throw new Error("mockttp heeft een andere opbouw dan de vastgezette versie: de grens kan niet worden opgezet");
  sockets.isSocketLoop = isSocketLoop;
  steps.PassThroughStepImpl!.prototype.handle = async function (this: unknown, ...args: unknown[]): Promise<unknown> {
    try {
      return await handle.apply(this, args);
    } catch (error) {
      if (error instanceof Error && (error as { statusCode?: number }).statusCode === undefined) Object.assign(error, { statusCode: PROXY_FAILED_STATUS });
      throw error;
    }
  };
  mockttpFixed = true;
}

// ---- What mockttp says on the console -----------------------------------------------------------------------------------

let consoleMasked = false;
/** The runs whose proxy can still print something. A run leaves when its proxy has stopped. */
const maskedRuns = new Set<string>();

/** mockttp prints an address now and then, and on this side of it that address holds the real value. */
function maskConsole(): void {
  if (consoleMasked) return;
  consoleMasked = true;
  for (const method of ["log", "info", "debug", "warn", "error"] as const) {
    const original = console[method].bind(console);
    console[method] = (...args: unknown[]): void => original([...maskedRuns].reduce((text, runDir) => shieldForRun(runDir)?.inward(text) ?? text, format(...args)));
  }
}

// ---- The proxy ---------------------------------------------------------------------------------------------------------

/** A name that exists nowhere: only the proxy can answer it. */
const CHECK_HOST = "loep-boundary.invalid";
const CHECK_START = "/start";
const CHECK_END = "/end";
const CHECK_MARK = "loep-boundary";
const CHECK_TIMEOUT_MS = 15_000;
const PROXY_USER_PREFIX = "loep-";

/** The step of mockttp for a socket from the inside: `swapSocket` calls the real one. */
interface SocketStep {
  ignoreHostHttpsErrors: boolean | string[];
  handle(request: SocketRequest, socket: Socket, head: Buffer, options: unknown): Promise<void>;
}

interface SocketRequest {
  url: string;
  remotePort?: number;
  headers: IncomingHttpHeaders;
  rawHeaders: [string, string][];
}

/** A socket of the `ws` package as mockttp hands it over. */
interface FrameSocket {
  upstreamWebSocket: FrameSocket;
  send(data: Buffer, options: { binary?: boolean } | undefined, done?: (error?: Error) => void): void;
}

class Boundary {
  readonly runDir: string;
  private mock!: Mockttp;
  private readonly gate = createTcpServer((socket) => this.admit(socket));
  /** Stands for a site on this machine. The proxy answers for it, so a browser that comes here went around the proxy. */
  private readonly decoy: Server;
  private readonly password = randomBytes(24).toString("hex");
  /** The ports of the connections the gate opened, with the browser context each belongs to: only those are served. */
  private readonly admitted = new Map<number, string>();
  /** Requests under way to a site, by their id in mockttp, with the address as the browser knows it and the context that asked. */
  private readonly underWay = new Map<string, { url: string; context: string }>();
  /** A cookie with an alias in it, with the way the site spelled it: it goes back the same, as a site compares it to the letter. */
  private readonly cookies = new Map<string, string>();
  private decoyHost = "";
  private readonly localOnly = process.env[LOCAL_ONLY_ENV] === "1";
  /** How many requests reached the decoy past the proxy. */
  bypassed = 0;
  port = 0;
  /** The browsers that have a context behind this boundary. */
  readonly users = new Set<Browser>();

  constructor(runDir: string) {
    this.runDir = runDir;
    this.decoy = createServer((_request, response) => {
      this.bypassed++;
      response.writeHead(200, { "content-type": "text/plain" }).end("buiten de grens om");
    });
    for (const server of [this.gate, this.decoy]) {
      server.on("connection", (socket) => socket.unref());
      server.unref();
    }
  }

  async start(): Promise<void> {
    // Loaded here: a run without secrets does not load a line of it.
    const { generateCACertificate, getLocal, webSocketSteps, matchers } = await import("mockttp");
    fixMockttp();
    const ca = await generateCACertificate({ subject: { commonName: "loep", organizationName: "loep, alleen voor deze run" } });
    this.mock = getLocal({ https: { ...ca, tlsServerOptions: { minVersion: "TLSv1.2" } }, http2: false, recordTraffic: false, suggestChanges: false, cors: false });
    await onLoopback(() => this.mock.start());
    maskConsole();
    const trust = {
      ...(network.trustedCa ? { additionalTrustedCAs: network.trustedCa.map((cert) => ({ cert })) } : {}),
      ...(network.lookup ? { lookupOptions: network.lookup } : {}),
      simulateConnectionErrors: true,
    };
    // Only this machine may have a certificate of its own: a name that ends in `.test` can be any machine.
    const local = (request: CompletedRequest): boolean => isThisMachine(new URL(request.url).hostname);
    const offMachine = (request: CompletedRequest): boolean => !isLocalHost(new URL(request.url).hostname);
    const covered = (request: CompletedRequest): boolean => shieldForRun(this.runDir)?.covers(request.url) ?? false;
    const check = (request: CompletedRequest): boolean => new URL(request.url).hostname === CHECK_HOST || new URL(request.url).host === this.decoyHost;
    // Every rule says `always`: without it mockttp serves a rule once and then moves on to the next one that matches.
    await this.mock.forAnyRequest().matching((request) => !this.throughGate(request)).always().thenCloseConnection();
    // For a trial on this machine: nothing goes further than this machine, whatever a page asks for.
    await this.mock
      .forAnyRequest()
      .matching((request) => this.localOnly && !check(request) && offMachine(request))
      .always()
      .thenCallback((request) => this.refuse(request.url, LOCAL_ONLY_NL));
    await this.mock
      .forAnyRequest()
      .matching(check)
      .always()
      .thenCallback((request) => (new URL(request.url).pathname === CHECK_START ? { statusCode: 302, headers: { location: CHECK_END, "cache-control": "no-store" } } : { statusCode: 200, headers: { "content-type": "text/plain", "cache-control": "no-store" }, body: CHECK_MARK }));
    for (const [nearby, ignoreHostHttpsErrors] of [[false, false], [true, true]] as const) {
      await this.mock
        .forAnyRequest()
        .matching((request) => this.throughGate(request) && !check(request) && local(request) === nearby && covered(request))
        .always()
        .thenPassThrough({ ...trust, ignoreHostHttpsErrors, beforeRequest: (request) => this.swapRequest(request), beforeResponse: (response, request) => this.swapResponse(response, request) });
      await this.mock
        .forAnyRequest()
        .matching((request) => this.throughGate(request) && !check(request) && local(request) === nearby && !covered(request))
        .always()
        .thenPassThrough({ ...trust, ignoreHostHttpsErrors, beforeRequest: (request) => ({ headers: withoutHopByHop(request.headers) }) });
    }
    const step = new webSocketSteps.PassThroughWebSocketStep({ ...trust });
    const boundary = this;
    const handle = function (this: SocketStep, request: SocketRequest, socket: Socket, head: Buffer, options: unknown): Promise<void> {
      return boundary.swapSocket(Object.getPrototypeOf(this) as SocketStep, this, request, socket, head, options);
    };
    await this.mock.addWebSocketRule({ matchers: [new matchers.WildcardMatcher()], steps: [Object.assign(step, { handle })] });
    await this.mock.on("rule-event", (event) => {
      if (event.eventType !== "passthrough-abort") return;
      const asked = this.underWay.get(event.requestId);
      if (!asked) return;
      this.underWay.delete(event.requestId);
      const { error } = event.eventData as { error?: { code?: string } };
      noteSecretEvent(this.runDir, { kind: "unreachable", where: asked.url, noteNl: `de site is niet bereikt: ${error?.code ?? "onbekende fout"}` });
    });
    const listen = (server: NetServer): Promise<number> => new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)));
    this.port = await listen(this.gate);
    this.decoyHost = `127.0.0.1:${await listen(this.decoy)}`;
  }

  async stop(): Promise<void> {
    await this.mock.stop().catch(() => undefined);
    this.gate.close();
    this.decoy.close();
  }

  /** The proxy for one browser context. The user name tells the contexts apart: the password is one, and what a site renews belongs to the context it said it to. */
  proxyFor(context: string): NonNullable<BrowserContextOptions["proxy"]> {
    return { server: `http://127.0.0.1:${this.port}`, username: `${PROXY_USER_PREFIX}${context}`, password: this.password };
  }

  /** The port of mockttp itself, for a test that goes around the gate. */
  get innerPort(): number {
    return this.mock.port;
  }

  private throughGate(request: { remotePort?: number }): boolean {
    return request.remotePort !== undefined && this.admitted.has(request.remotePort);
  }

  /** The context a connection says it is for, when it knows the password. */
  private contextOf(head: string): string | null {
    const given = /^proxy-authorization:\s*basic\s+(\S+)\s*$/im.exec(head)?.[1];
    if (!given) return null;
    const [user = "", ...rest] = Buffer.from(given, "base64").toString().split(":");
    const [offered, expected] = [Buffer.from(rest.join(":")), Buffer.from(this.password)];
    return user.startsWith(PROXY_USER_PREFIX) && offered.length === expected.length && timingSafeEqual(offered, expected) ? user.slice(PROXY_USER_PREFIX.length) : null;
  }

  /** Read the first request of a connection, and let it through to mockttp when it knows the password. After that only bytes pass here. */
  private admit(client: Socket): void {
    client.on("error", () => client.destroy());
    let head: Buffer = Buffer.alloc(0);
    const read = (chunk: Buffer): void => {
      head = Buffer.concat([head, chunk]);
      const end = head.indexOf("\r\n\r\n");
      if (end === -1) {
        if (head.length > MAX_HEAD_BYTES) client.destroy();
        return;
      }
      client.off("data", read);
      client.pause();
      const context = this.contextOf(head.subarray(0, end).toString("latin1"));
      if (context === null) {
        client.end(`HTTP/1.1 407 Proxy Authentication Required\r\nproxy-authenticate: Basic realm="loep"\r\ncontent-length: 0\r\nconnection: close\r\n\r\n`);
        // It was paused above: without reading on, the end of the other side never comes, and the socket stays.
        client.resume();
        return;
      }
      const inner = connect(this.mock.port, "127.0.0.1");
      inner.unref();
      let port = 0;
      inner.on("error", () => client.destroy());
      inner.once("connect", () => {
        port = inner.localPort!;
        this.admitted.set(port, context);
        // WebKit asks for an open socket as `GET ws://`, and mockttp only reads an address with http in that place.
        inner.write(head.subarray(0, 8).toString("latin1") === "GET ws:/" ? Buffer.concat([Buffer.from("GET http:/"), head.subarray(8)]) : head);
        client.pipe(inner).pipe(client);
      });
      inner.once("close", () => {
        this.admitted.delete(port);
        client.destroy();
      });
      client.once("close", () => inner.destroy());
    };
    client.on("data", read);
  }

  private noteRefused(where: string, reasonNl: string): void {
    noteSecretEvent(this.runDir, { kind: "refused", where, noteNl: reasonNl });
  }

  private refuse(where: string, reasonNl: string): ReturnType<typeof refusalAnswer> {
    this.noteRefused(where, reasonNl);
    return refusalAnswer(reasonNl);
  }

  private keepCookies(shield: Shield, headers: IncomingHttpHeaders): void {
    for (const cookie of [headers["set-cookie"] ?? []].flat()) {
      const pair = cookie.split(";")[0]!;
      const alias = shield.inward(pair);
      if (alias !== pair) this.cookies.set(alias, pair);
    }
  }

  /** What the browser sends, with the cookies the site gave back as the site spelled them. */
  private withSiteCookies(headers: IncomingHttpHeaders): IncomingHttpHeaders {
    if (!headers.cookie) return headers;
    return { ...headers, cookie: headers.cookie.split("; ").map((pair) => this.cookies.get(pair) ?? pair).join("; ") };
  }

  /** Whether this address may not get its real values, because this run may not send. */
  private guardedRefused(shield: Shield, url: string): boolean {
    return shield.touchesGuarded(url) && !writesForRun(this.runDir);
  }

  /**
   * What the guard of a page does not see also counts as opening a personal link: a script that asks
   * for one, and a redirect that leads to one. Why that is refused, or null.
   */
  private claimRefusedNl(shield: Shield, url: string): string | null {
    const id = shield.guardedId(url);
    const permission = writesForRun(this.runDir);
    if (!id || !permission || usedLinks(this.runDir).has(id)) return null;
    const refused = claimLink(writeAccess(this.runDir, permission, "grens"), url, id, "grens");
    return refused?.reasonNl ?? null;
  }

  /**
   * A personal link on an origin of another party that was declared at inventory, such as a mailing
   * service. The party is asked here and not by the browser: only for its redirect, with a GET, and
   * nothing of what it answers reaches a page. Where it leads becomes a guarded address in the run
   * before the browser hears of it, so the browser goes on to the site with aliases and the run keeps no
   * value. The redirect has to end on an origin of the run; anything else is refused.
   */
  private async followThrough(shield: Shield, url: string, link: string, through: readonly string[]): Promise<ReturnType<typeof refusalAnswer> | { statusCode: number; headers: Record<string, string> }> {
    const permission = writesForRun(this.runDir);
    const origins = permission ? writeOriginsOf(permission) : [];
    let next = shield.reaching(url).outwardUrl(url);
    for (let hop = 0; hop < MAX_PARTY_HOPS; hop++) {
      // empty: without an answer there is no way to the site, and the address is refused
      const answer = await trialFetch(next, { redirect: "manual", signal: AbortSignal.timeout(PARTY_TIMEOUT_MS) }).catch(() => null);
      await answer?.body?.cancel().catch(() => undefined);
      const location = answer?.headers.get("location");
      if (!answer || answer.status < 300 || answer.status >= 400 || !location || !URL.canParse(location, next)) return this.refuse(url, `${new URL(next).origin} stuurde niet door naar de site: alleen een doorverwijzing daarheen wordt gevolgd`);
      const target = new URL(location, next);
      if (origins.includes(target.origin)) {
        registerSecrets(this.runDir, spelledSecretsInUrl(target.href).map(({ value, spelled }) => ({ value, spelled, source: MAIL_LINK_SOURCE, origins })));
        const shown = new URL(shieldForRun(this.runDir)!.inward(target.href)).href;
        registerGuarded(this.runDir, [{ id: link, url: shown }]);
        return { statusCode: 302, headers: { location: shown, "cache-control": "no-store" } };
      }
      if (!through.includes(target.origin)) return this.refuse(url, `${new URL(next).origin} stuurde door naar ${target.origin}, en dat hoort niet bij de run: die doorverwijzing is tegengehouden`);
      next = target.href;
    }
    return this.refuse(url, "deze doorverwijzing houdt niet op");
  }

  private async swapRequest(request: CompletedRequest) {
    const shield = shieldForRun(this.runDir)!;
    const parts = [request.url, ...Object.values(request.headers).flat().filter((value) => value !== undefined), request.body.buffer.toString("latin1")];
    if ((shield.touchesGuarded(request.url) || shield.holdsGuarded(parts)) && !writesForRun(this.runDir)) return { response: this.refuse(request.url, GUARDED_REFUSED_NL) };
    const unclaimed = this.claimRefusedNl(shield, request.url);
    if (unclaimed) return { response: this.refuse(request.url, unclaimed) };
    const through = mailboxForRun(this.runDir)?.linkOrigins ?? [];
    if (through.includes(new URL(request.url).origin) && shield.carriesAlias(request.url)) {
      const link = request.method === "GET" ? shield.guardedId(request.url) : null;
      return { response: link ? await this.followThrough(shield, request.url, link, through) : this.refuse(request.url, "naar deze partij gaat alleen het openen van een persoonlijke link uit een mail") };
    }
    const reaching = shield.reaching(request.url);
    const sent = request.body.buffer;
    if (sent.length > MAX_REQUEST_BYTES) return { response: this.refuse(request.url, "dit verzoek is te groot om af te schermen, en is niet verstuurd") };
    const contentType = [request.headers["content-type"] ?? ""].flat()[0]!;
    const body = contentType.startsWith("application/x-www-form-urlencoded") ? reaching.outwardForm(sent) : JSON_BODY.test(contentType) ? reaching.outwardJson(sent) : reaching.outwardBytes(sent);
    const target = new URL(reaching.outwardUrl(request.url));
    this.underWay.set(request.id, { url: request.url, context: this.admitted.get(request.remotePort!) ?? "" });
    const headers = {
      ...outwardHeaders(reaching, this.withSiteCookies(request.headers)),
      host: target.host,
      // Asked plainly, so the answer can be read; a server that compresses all the same is unpacked below.
      "accept-encoding": "identity",
      ...(body.length > 0 || request.headers["content-length"] ? { "content-length": String(body.length) } : {}),
    };
    return { url: target.href, headers, ...(body.length > 0 ? { rawBody: body } : {}) };
  }

  private async swapResponse(answer: { id: string; statusCode: number; headers: IncomingHttpHeaders; body: { buffer: Buffer; getDecodedBuffer(): Promise<Buffer | undefined> } }, request: { id: string; url: string }) {
    const url = new URL(request.url);
    const context = this.underWay.get(request.id)?.context ?? "";
    this.underWay.delete(request.id);
    renewSessionSecrets(this.runDir, answer.headers, url, context);
    const shield = shieldForRun(this.runDir)!;
    const where = shield.inward(request.url);
    const location = typeof answer.headers.location === "string" ? answer.headers.location : null;
    if (location && answer.statusCode >= 300 && answer.statusCode < 400) {
      const shown = shield.inward(location);
      const next = absolute(shown, where);
      if (next && shown !== location && shield.outOfReach(next)) return this.refuse(where, `de site stuurde door naar ${new URL(next).origin}, met een vervanging in het adres: die doorverwijzing is tegengehouden`);
    }
    // An empty body has nothing to unpack, also when its header says it is packed: that fails, on a HEAD or a 304.
    const decoded = answer.body.buffer.length === 0 ? answer.body.buffer : await answer.body.getDecodedBuffer();
    if (decoded === undefined) return this.refuse(where, `de site stuurde een antwoord met ${String(answer.headers["content-encoding"])}, en dat is niet af te schermen`);
    this.keepCookies(shield, answer.headers);
    const contentType = [answer.headers["content-type"] ?? ""].flat()[0] || undefined;
    const { data, shortFound } = shield.inwardBody(decoded, contentType);
    noteShortFound(this.runDir, where, shortFound);
    const headers = headersInward(shield, answer.headers);
    const changedBody = data !== decoded;
    if (!changedBody && JSON.stringify(headers) === JSON.stringify(answer.headers)) return undefined;
    if (!changedBody) return { headers };
    return { headers: Object.fromEntries(Object.entries(headers).filter(([name]) => !STALE_HEADERS.has(name))), rawBody: data };
  }

  /**
   * In place of the step of mockttp for a socket: the address and the headers are swapped first, and
   * when the two sockets stand, whatever each is told to send goes through the swap. A message
   * arrives here whole and unpacked, so a value cut in two over frames is one value.
   */
  private async swapSocket(real: SocketStep, step: SocketStep, request: SocketRequest, socket: Socket, head: Buffer, options: unknown): Promise<void> {
    if (!this.throughGate(request)) return void socket.destroy();
    const url = new URL(request.url);
    if (this.localOnly && !isLocalHost(url.hostname)) {
      this.noteRefused(request.url, LOCAL_ONLY_NL);
      return void socket.destroy();
    }
    const shield = shieldForRun(this.runDir);
    const covered = shield?.covers(request.url) ? shield : null;
    if (covered && this.guardedRefused(covered, request.url)) {
      this.noteRefused(request.url, GUARDED_REFUSED_NL);
      return void socket.destroy();
    }
    if (covered) {
      const reaching = covered.reaching(request.url);
      const headers = outwardHeaders(reaching, this.withSiteCookies(request.headers));
      request.url = reaching.outwardUrl(request.url);
      request.rawHeaders = request.rawHeaders.flatMap(([name, value]): [string, string][] => {
        const lower = name.toLowerCase();
        if (lower === "connection" || lower === "upgrade") return [[name, value]];
        if (!(lower in headers)) return [];
        const swapped = headers[lower]!;
        return [[name, Array.isArray(swapped) ? swapped[0]! : swapped]];
      });
    } else request.rawHeaders = request.rawHeaders.filter(([name]) => !name.toLowerCase().startsWith("proxy-"));
    // For every socket, also one that no value reaches now: a value can reach this address from the next frame on.
    socket.once("ws-upgrade", (browserSide: FrameSocket) => {
      const swapping = (target: FrameSocket, swap: (shieldNow: Shield, data: Buffer, binary: boolean) => Buffer): void => {
        const send = target.send.bind(target);
        // Read per message, so a secret that came in between counts from the next frame on.
        target.send = (data, sendOptions, done) => {
          const shieldNow = shieldForRun(this.runDir);
          send(shieldNow?.covers(request.url) ? swap(shieldNow, data, sendOptions?.binary === true) : data, sendOptions, done);
        };
      };
      // Without the permission to send, what is worth something by itself stays what the page has.
      swapping(browserSide.upstreamWebSocket, (now, data) => (now.holdsGuarded([data.toString("latin1")]) && !writesForRun(this.runDir) ? data : now.reaching(request.url).outwardBytes(data)));
      // By its shape, as a body without a type: a number in a frame of JSON is a number there too.
      swapping(browserSide, (now, data, binary) => {
        const swapped = now.inwardBody(data, binary ? "application/octet-stream" : undefined);
        noteShortFound(this.runDir, now.inward(request.url), swapped.shortFound);
        return swapped.data;
      });
    });
    return real.handle.call(Object.create(step, { ignoreHostHttpsErrors: { value: isThisMachine(url.hostname) } }) as SocketStep, request, socket, head, options);
  }

  /** Why this browser does not stay inside the boundary, in Dutch, or null when it does. */
  async refusalNl(browser: Browser, local: boolean): Promise<string | null> {
    const name = browser.browserType().name();
    const context = await browser.newContext({ proxy: this.proxyFor("check"), ignoreHTTPSErrors: true, serviceWorkers: "block" });
    try {
      const page = await context.newPage();
      const reaches = async (start: string): Promise<boolean> => {
        const before = this.bypassed;
        // empty: a browser that does not get through does not use the boundary, and is refused for it
        const answer = await page.goto(start, { timeout: CHECK_TIMEOUT_MS }).catch(() => null);
        // empty: an answer that cannot be read is not that of the boundary
        return answer !== null && (await answer.text().catch(() => "")) === CHECK_MARK && this.bypassed === before;
      };
      if (!(await reaches(`http://${CHECK_HOST}${CHECK_START}`))) return `${name} gebruikt de grens van deze run niet, ook niet op een adres dat alleen de grens kent`;
      if (!(await reaches(`https://${CHECK_HOST}${CHECK_START}`))) return `${name} krijgt over https geen verbinding via de grens van deze run`;
      // A page in WebKit opens no connection (`proceed`), so what WebKit would do here says nothing about it.
      if (local && name !== "webkit" && !(await reaches(`http://${this.decoyHost}${CHECK_START}`))) return `${name} gaat op deze machine buiten de grens van deze run om`;
      return null;
    } finally {
      await context.close().catch(() => undefined);
    }
  }
}

const boundaries = new Map<string, Promise<Boundary>>();

/** An address that a site gave, which can be anything. */
function absolute(address: string, base: string): string | null {
  try {
    return new URL(address, base).href;
  } catch {
    return null;
  }
}

function noteShortFound(runDir: string, where: string, sources: readonly string[]): void {
  for (const source of sources) noteSecretEvent(runDir, { kind: "short-in-binary", where, source, noteNl: "een korte code staat in een binair antwoord en is niet vervangen, omdat ze er ook toevallig kan staan" });
}

function boundaryOf(runDir: string): Promise<Boundary> {
  let boundary = boundaries.get(runDir);
  if (!boundary) {
    const fresh = new Boundary(runDir);
    maskedRuns.add(runDir);
    boundary = fresh.start().then(() => fresh);
    boundaries.set(runDir, boundary);
    // A start that failed is no reason for the next one to fail.
    boundary.catch(() => boundaries.delete(runDir));
  }
  return boundary;
}

/** For a test: the proxy of a run as a stranger on this machine finds it. */
export async function boundaryPortsForTest(runDir: string): Promise<{ gate: number; inner: number; proxy: NonNullable<BrowserContextOptions["proxy"]> }> {
  const boundary = await boundaryOf(runDir);
  return { gate: boundary.port, inner: boundary.innerPort, proxy: boundary.proxyFor("test") };
}

const inside = new WeakSet<BrowserContext>();

/**
 * Note that a context was made with the boundary around it, and let it give the password of the proxy
 * once. From then on Chromium sends it by itself. Before that a protocol session that pauses answers,
 * as `guardRedirects` does, would get the 407 of the gate for an answer of the site.
 */
export async function markInsideBoundary(context: BrowserContext, runDir: string, proxy: NonNullable<BrowserContextOptions["proxy"]>): Promise<void> {
  inside.add(context);
  context.once("close", () => endContextSecrets(runDir, proxy.username!.slice(PROXY_USER_PREFIX.length)));
  if (context.browser()?.browserType().name() !== "chromium") return;
  try {
    const page = await context.newPage();
    try {
      await page.goto(`http://${CHECK_HOST}${CHECK_END}`, { timeout: CHECK_TIMEOUT_MS });
    } finally {
      await page.close();
    }
  } catch (error) {
    // The caller never gets this context, so nobody else can close it.
    await context.close().catch(() => undefined);
    throw error;
  }
}

/** Throw for a context of a run with secrets that has no boundary around it: without one the swap does not happen, and nothing else would say so. */
export function requireBoundary(context: BrowserContext, runDir: string | undefined): void {
  if (runDir !== undefined && shieldForRun(runDir) && !inside.has(context)) throw new BoundaryRefused("geweigerd in een run met geheimen: deze browsercontext loopt niet door de grens van de run. Dit is een fout in loep: meld hem");
}

/** A browser that does not stay inside the boundary. Thrown before it asked the site anything. */
export class BoundaryRefused extends Error {
  override name = "BoundaryRefused";
}

/** Per browser and per run: whether it stays inside the boundary. A browser shown to do so once is not asked again. */
const checked = new WeakMap<Browser, Map<string, Promise<string | null>>>();

/**
 * What a browser context of a run with secrets needs to stay inside the boundary; nothing for any
 * other run. A browser is shown to go through the proxy first, also after a redirect: one that does not
 * is refused here, before it asked the site anything, so a measurement in it is missing and says why.
 */
export async function boundaryForContext(browser: Browser, runDir: string | undefined): Promise<Pick<BrowserContextOptions, "proxy" | "ignoreHTTPSErrors">> {
  const shield = runDir === undefined ? null : shieldForRun(runDir);
  if (!shield) return {};
  const boundary = await boundaryOf(runDir!);
  if (!boundary.users.has(browser)) {
    boundary.users.add(browser);
    browser.once("disconnected", () => {
      boundary.users.delete(browser);
      if (boundary.users.size > 0) return;
      boundaries.delete(runDir!);
      void boundary.stop().finally(() => maskedRuns.delete(runDir!));
    });
  }
  const known = checked.get(browser) ?? new Map<string, Promise<string | null>>();
  checked.set(browser, known);
  const local = shield.secrets.some((secret) => secret.origins.some((origin) => isLocalHost(new URL(origin).hostname)) || (secret.domains ?? []).some(isLocalHost));
  if (!known.has(runDir!)) {
    const asked = boundary.refusalNl(browser, local);
    known.set(runDir!, asked);
    asked.catch(() => known.delete(runDir!));
  }
  const refusalNl = await known.get(runDir!)!;
  if (refusalNl) throw new BoundaryRefused(`geweigerd in een run met geheimen: ${refusalNl}. Zonder grens kan een geheim in de browser en in de run terechtkomen, dus deze browser doet in deze run niet mee`);
  return { proxy: boundary.proxyFor(randomBytes(6).toString("hex")), ignoreHTTPSErrors: true };
}

export interface FetchLimits {
  /** Stop reading a text somewhat past this: the caller cuts it off, and a value across that point has been swapped by then. */
  maxBytes?: number;
  /** Where to note a short value in a binary answer. */
  runDir?: string | undefined;
}

/** A text is searched as a whole, because what counts as a value in it depends on what the text is. A larger one is refused. */
const MAX_HELD_MB = 250;

/** What arrives of an answer. When the signal of the request ends it, what arrived is kept: the caller knows the time was up and says so. */
async function* arriving(body: ReadableStream<Uint8Array> | null, signal: AbortSignal | null | undefined): AsyncGenerator<Uint8Array> {
  try {
    yield* (body ?? []) as AsyncIterable<Uint8Array>;
  } catch (error) {
    if (!signal?.aborted) throw error;
  }
}

/** The start of a body, at least `enough` bytes when it has them. The rest stays in `body`. */
async function startOfBody(body: AsyncGenerator<Uint8Array>, enough: number): Promise<Buffer> {
  const parts: Uint8Array[] = [];
  for (let size = 0; size < enough; ) {
    const next = await body.next();
    if (next.done) break;
    parts.push(next.value);
    size += next.value.length;
  }
  return Buffer.concat(parts);
}

/** A binary body with the aliases in it, passed on while it arrives. */
async function* inwardWhileArriving(shield: Shield, start: Buffer, rest: AsyncGenerator<Uint8Array>, noteShort: (sources: string[]) => void): AsyncGenerator<Uint8Array> {
  const pieces = shield.inwardPieces();
  try {
    const first = pieces.push(start);
    if (first.length > 0) yield first;
    for await (const chunk of rest) {
      const done = pieces.push(chunk);
      if (done.length > 0) yield done;
    }
    const last = pieces.end();
    if (last.length > 0) yield last;
  } finally {
    noteShort([...pieces.shortFound]);
  }
}

/**
 * A request outside the browser, in a run with secrets: the same swap as at the boundary, so what
 * comes back has aliases in it, and a binary answer stays whole. A binary answer is passed on while it
 * arrives. A text is read here, so the limits of the caller have to hold here. Any other run, and any other origin, gets a plain `fetch`.
 */
export async function shieldedFetch(shield: Shield | null, url: string, init: RequestInit, limits: FetchLimits = {}): Promise<Response> {
  if (process.env[LOCAL_ONLY_ENV] === "1" && !isLocalHost(new URL(url).hostname)) {
    if (limits.runDir !== undefined) noteSecretEvent(limits.runDir, { kind: "refused", where: url, noteNl: LOCAL_ONLY_NL });
    return new Response(null, { status: REFUSED_STATUS, headers: { [REFUSED_HEADER]: encodeURIComponent(LOCAL_ONLY_NL) } });
  }
  if (!shield) return fetch(url, init);
  const reaching = shield.reaching(url);
  // A caller may pass on what the browser has: its cookies are aliases, and the site only knows the real values.
  const answer = await fetch(reaching.outwardUrl(url), { ...init, headers: { ...outwardHeaders(reaching, (init.headers ?? {}) as IncomingHttpHeaders), "accept-encoding": "identity" } });
  const headers = new Headers();
  answer.headers.forEach((value, name) => {
    if (!STALE_HEADERS.has(name)) headers.append(name, headerInward(shield, name, value));
  });
  // Set-Cookie is not kept here: a file is asked for with a session, not to change it.
  const answered = { status: answer.status, statusText: answer.statusText, headers };
  if ([101, 204, 205, 304].includes(answer.status)) return new Response(null, answered);
  const type = answer.headers.get("content-type") ?? undefined;
  const noteShort = (sources: string[]): void => {
    if (limits.runDir !== undefined) noteShortFound(limits.runDir, shield.inward(url), sources);
  };
  const body = arriving(answer.body, init.signal);
  const start = await startOfBody(body, 8192);
  if (isBinaryBody(type, start)) return new Response(WebStream.from(inwardWhileArriving(shield, start, body, noteShort)) as ReadableStream<Uint8Array>, answered);
  const held = MAX_HELD_MB * 1024 * 1024;
  const text = Buffer.concat([start, await startOfBody(body, Math.min(held, limits.maxBytes === undefined ? held : limits.maxBytes + LONGEST_SPELLING) - start.length)]);
  await body.return(undefined);
  if (text.length >= held) throw new Error(`tekst boven ${MAX_HELD_MB} MB is in een run met geheimen niet te doorzoeken`);
  const { data, shortFound } = shield.inwardBody(text, type);
  noteShort(shortFound);
  return new Response(new Uint8Array(data), answered);
}
