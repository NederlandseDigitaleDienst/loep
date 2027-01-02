import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, request, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { connect, type AddressInfo, type Socket } from "node:net";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createServer as createTlsServer } from "node:https";
import { join } from "node:path";
import tls from "node:tls";
import { test } from "node:test";
import { behindGate, choiceProblemNl, regieEnvOf, toChoice, type Choice } from "../../src/harness/backend.ts";
import { bare400, createGate, ensureGate, gateBaseUrl, gateHealth, GATE_PROTOCOL, gateToken, heldLimit, LIMIT_HELD_MS, machineProxy, OUTAGE_HOLD_MS, parseGatePath, stopGate, tokenPrint, type GateLogLine } from "../../src/harness/model-gate.ts";
import { choiceKeys, readRawChoice } from "../../src/harness/settings.ts";
import { tempDir } from "../temp-dir.ts";

/*
 * The request gate: VLAM allows ten requests of one key at the same time, and answers the eleventh with
 * a 429. The gate holds every run of the machine under a limit, queues the rest in order, tries a 429 again
 * itself, passes a stream on as it comes, and writes down nothing of a header or a body.
 */

/** The token of the gates in this file. */
const TOKEN = "token-van-de-machine";

const listen = (server: Server): Promise<number> => new Promise((done) => server.listen(0, "127.0.0.1", () => done((server.address() as AddressInfo).port)));
const close = (server: Server): Promise<void> =>
  new Promise((done) => {
    server.closeAllConnections();
    server.close(() => done());
  });

interface Answer {
  status: number;
  body: string;
}

function post(port: number, path: string, body: string, headers: Record<string, string> = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = request({ hostname: "127.0.0.1", port, path, method: "POST", headers: { "content-type": "application/json", ...headers }, agent: false }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => (text += chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text }));
    });
    req.on("error", reject);
    req.end(body);
  });
}

/** A gate in this process, in front of an upstream in this process. */
async function setUp(upstream: (req: IncomingMessage, res: ServerResponse, body: string) => void, limit: number, extra: Partial<Parameters<typeof createGate>[0]> = {}) {
  const lines: GateLogLine[] = [];
  const up = createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk: string) => (body += chunk));
    req.on("end", () => upstream(req, res, body));
  });
  const upPort = await listen(up);
  // No proxy of the machine running the tests: these gates talk to providers on 127.0.0.1.
  const gate = createGate({ token: TOKEN, log: (line) => lines.push(line), backoffMs: () => 5, env: {}, ...extra });
  const gatePort = await listen(gate);
  const pathFor = (asked: number, token = TOKEN, holdMs = 0): string => `${new URL(gateBaseUrl({ upstream: `http://127.0.0.1:${String(upPort)}/v1`, limit: asked, proxy: null, holdMs }, gatePort, token)).pathname}/chat/completions`;
  return { lines, gate, gatePort, path: pathFor(limit), pathFor, done: async () => Promise.all([close(gate), close(up)]) };
}

test("de poort laat niet meer verzoeken tegelijk door dan de grens, en elk verzoek komt aan", { timeout: 30_000 }, async () => {
  let running = 0;
  let most = 0;
  const at = await setUp((_req, res, body) => {
    running += 1;
    most = Math.max(most, running);
    setTimeout(() => {
      running -= 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ echo: body }));
    }, 40);
  }, 3);
  try {
    const answers = await Promise.all(Array.from({ length: 12 }, (_, index) => post(at.gatePort, at.path, `{"n":${String(index)}}`)));
    assert.deepEqual(answers.map(({ status }) => status), Array(12).fill(200));
    assert.deepEqual(answers.map(({ body }) => (JSON.parse(body) as { echo: string }).echo), Array.from({ length: 12 }, (_, index) => `{"n":${String(index)}}`));
    assert.equal(most, 3);
    assert.equal(at.lines.length, 12);
    assert.ok(at.lines.some((line) => line.waitMs >= 30), "wie in de rij stond, wachtte");
    assert.ok(at.lines.every((line) => line.running <= 3));
  } finally {
    await at.done();
  }
});

test("zonder het token van de machine stuurt de poort niets door", { timeout: 30_000 }, async () => {
  let reached = 0;
  const at = await setUp((_req, res) => {
    reached += 1;
    res.end("{}");
  }, 2);
  try {
    assert.equal((await post(at.gatePort, at.pathFor(2, "ander-token-van-gelijke-lengte"), "{}")).status, 403);
    assert.equal((await post(at.gatePort, at.pathFor(2, "kort"), "{}")).status, 403);
    assert.equal((await post(at.gatePort, at.path.replace(/^\/[^/]+/, ""), "{}")).status, 404, "het pad zonder token");
    assert.equal(reached, 0);
    // Nor did a request without the token change the limit of the provider.
    assert.equal(at.gate.pools.size, 0);
    assert.equal((await post(at.gatePort, at.path, "{}")).status, 200);
    assert.equal(reached, 1);
  } finally {
    await at.done();
  }
});

test("de laagste grens van de runs die nu vragen geldt, en een grens die lang niet gevraagd is vervalt", { timeout: 30_000 }, async () => {
  let running = 0;
  let most = 0;
  const at = await setUp((_req, res) => {
    running += 1;
    most = Math.max(most, running);
    setTimeout(() => {
      running -= 1;
      res.end("{}");
    }, 40);
  }, 2);
  try {
    // A run with limit 2 asks first; a run with limit 6 that comes after it does not raise the limit.
    await post(at.gatePort, at.path, "{}");
    const answers = await Promise.all(Array.from({ length: 8 }, () => post(at.gatePort, at.pathFor(6), "{}")));
    assert.deepEqual(answers.map(({ status }) => status), Array(8).fill(200));
    assert.equal(most, 2);
  } finally {
    await at.done();
  }
  const asked = new Map([[2, 0], [6, 1000]]);
  assert.equal(heldLimit(asked, 1000), 2);
  assert.equal(heldLimit(asked, LIMIT_HELD_MS + 500), 6, "the run with 2 has not asked for longer than the limit is held");
  assert.deepEqual([...asked.keys()], [6]);
});

test("wie eerst komt, gaat eerst", { timeout: 30_000 }, async () => {
  const order: string[] = [];
  const at = await setUp((_req, res, body) => {
    order.push(body);
    setTimeout(() => res.end("{}"), 30);
  }, 1);
  try {
    const sent: Array<Promise<Answer>> = [];
    for (const name of ["a", "b", "c", "d", "e"]) {
      sent.push(post(at.gatePort, at.path, name));
      // Each one is in the queue before the next one leaves.
      await new Promise((resolve) => setTimeout(resolve, 8));
    }
    await Promise.all(sent);
    assert.deepEqual(order, ["a", "b", "c", "d", "e"]);
  } finally {
    await at.done();
  }
});

test("een 429 probeert de poort zelf opnieuw, en de agent ziet hem niet", { timeout: 30_000 }, async () => {
  let calls = 0;
  const at = await setUp((_req, res) => {
    calls += 1;
    if (calls <= 2) {
      res.writeHead(429, { "content-type": "application/json" });
      res.end('{"error":"Service concurrency limit for this user exceeded"}');
      return;
    }
    res.end('{"ok":true}');
  }, 2);
  try {
    const answer = await post(at.gatePort, at.path, "{}");
    assert.equal(answer.status, 200);
    assert.equal(answer.body, '{"ok":true}');
    assert.equal(calls, 3);
    assert.equal(at.lines[0]?.attempts, 3);
    assert.equal(at.lines[0]?.status, 200);
  } finally {
    await at.done();
  }
});

test("een provider die even weg is wacht de poort af, en de agent ziet de storing niet", { timeout: 30_000 }, async () => {
  const bare = JSON.stringify({ error: { message: "litellm.BadRequestError: Hosted_vllmException - 400 Bad Request\n\nLiteLLM: model group 'x' failed with the error above." } });
  const outage: Array<(req: IncomingMessage, res: ServerResponse) => void> = [
    (_req, res) => res.writeHead(502).end("weg"),
    (_req, res) => res.writeHead(503).end(),
    // The connection closes before an answer, as when a tunnel is gone.
    (req) => req.socket.destroy(),
    (_req, res) => res.writeHead(400, { "content-type": "application/json" }).end(bare),
    (_req, res) => res.writeHead(504).end(),
  ];
  const bodies: string[] = [];
  const at = await setUp((req, res, body) => {
    bodies.push(body);
    const fails = outage.shift();
    if (fails !== undefined) return fails(req, res);
    res.writeHead(200);
    res.end("gelukt");
  }, 2);
  try {
    assert.deepEqual(await post(at.gatePort, at.pathFor(2, TOKEN, 20_000), "vraag"), { status: 200, body: "gelukt" });
    assert.deepEqual(bodies, Array(6).fill("vraag"), "elke poging stuurt dezelfde vraag");
    assert.deepEqual([at.lines[0]!.status, at.lines[0]!.attempts], [200, 6]);
  } finally {
    await at.done();
  }
});

test("duurt de storing langer dan de poort wacht, dan krijgt de agent het antwoord van de provider", { timeout: 30_000 }, async () => {
  let asked = 0;
  const at = await setUp((_req, res) => {
    asked += 1;
    res.writeHead(502, { "content-type": "text/plain" });
    res.end("nog steeds weg");
  }, 2, { backoffMs: () => 50 });
  try {
    assert.deepEqual(await post(at.gatePort, at.pathFor(2, TOKEN, 300), ""), { status: 502, body: "nog steeds weg" });
    assert.ok(asked > 1, "de poort probeerde het opnieuw");
    asked = 0;
    assert.equal((await post(at.gatePort, at.path, "")).status, 502);
    assert.equal(asked, 1, "de vraag vooraf wacht niet: die wil weten of het model nu antwoordt");
  } finally {
    await at.done();
  }
});

test("een verzoek dat echt fout is gaat meteen terug naar de agent, met de reden", { timeout: 30_000 }, async () => {
  let asked = 0;
  const reason = JSON.stringify({ error: { message: "This model's maximum context length is 200000 tokens" } });
  const at = await setUp((_req, res) => {
    asked += 1;
    res.writeHead(400, { "content-type": "application/json" });
    res.end(reason);
  }, 2);
  try {
    assert.deepEqual(await post(at.gatePort, at.pathFor(2, TOKEN, 20_000), ""), { status: 400, body: reason });
    assert.equal(asked, 1);
  } finally {
    await at.done();
  }
  assert.equal(bare400("Bad Request: 400 Bad Request"), true);
  assert.equal(bare400("400 Bad Request: max_tokens is too large"), false);
  assert.equal(bare400(""), false);
});

test("een agent die stopt terwijl de poort wacht, houdt geen plaats bezet", { timeout: 30_000 }, async () => {
  const at = await setUp((_req, res) => res.writeHead(502).end(), 1, { backoffMs: () => 30 });
  try {
    const req = request({ hostname: "127.0.0.1", port: at.gatePort, path: at.pathFor(1, TOKEN, 20_000), method: "POST", agent: false });
    req.on("error", () => undefined);
    req.end("x");
    await new Promise((done) => setTimeout(done, 150));
    req.destroy();
    await new Promise((done) => setTimeout(done, 150));
    assert.deepEqual([...at.gate.pools.values()].map(({ running, queue }) => [running, queue.length]), [[0, 0]]);
  } finally {
    await at.done();
  }
});

test("blijft de provider 429 geven, dan krijgt de agent na het laatste antwoord die 429", { timeout: 30_000 }, async () => {
  const at = await setUp((_req, res) => {
    res.writeHead(429);
    res.end("vol");
  }, 2, { maxAttempts: 3 });
  try {
    const answer = await post(at.gatePort, at.path, "{}");
    assert.equal(answer.status, 429);
    assert.equal(at.lines[0]?.attempts, 3);
  } finally {
    await at.done();
  }
});

test("een stroom gaat door zoals hij binnenkomt, niet pas aan het eind", { timeout: 30_000 }, async () => {
  let second: (() => void) | null = null;
  const at = await setUp((_req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write("data: een\n\n");
    second = () => {
      res.write("data: twee\n\n");
      res.end("data: [DONE]\n\n");
    };
  }, 2);
  try {
    const text = await new Promise<string>((resolve, reject) => {
      const req = request({ hostname: "127.0.0.1", port: at.gatePort, path: at.path, method: "POST", agent: false }, (res) => {
        assert.equal(res.headers["content-type"], "text/event-stream");
        let all = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          all += chunk;
          // The first piece arrived while the upstream still holds the rest: only then does it send more.
          if (all.includes("een") && second !== null) {
            const next = second;
            second = null;
            next();
          }
        });
        res.on("end", () => resolve(all));
      });
      req.on("error", reject);
      req.end("{}");
    });
    assert.equal(text, "data: een\n\ndata: twee\n\ndata: [DONE]\n\n");
  } finally {
    await at.done();
  }
});

test("Authorization gaat ongewijzigd door, en in het log staat geen header of body", { timeout: 30_000 }, async () => {
  let seen: IncomingMessage["headers"] = {};
  const at = await setUp((req, res) => {
    seen = req.headers;
    res.end('{"geheim-antwoord":1}');
  }, 2);
  try {
    await post(at.gatePort, `${at.path}?api-version=1`, '{"prompt":"geheime-vraag"}', { authorization: "Bearer sk-geheim-1234567890", "x-eigen": "waarde" });
    assert.equal(seen["authorization"], "Bearer sk-geheim-1234567890");
    assert.equal(seen["x-eigen"], "waarde");
    assert.match(String(seen["host"]), /^127\.0\.0\.1:\d+$/);
    const logged = JSON.stringify(at.lines);
    for (const secret of ["geheim", "Bearer", "x-eigen", "prompt", "api-version"]) assert.doesNotMatch(logged, new RegExp(secret));
    assert.deepEqual(Object.keys(at.lines[0]!).sort(), ["at", "attempts", "host", "ms", "queued", "running", "status", "waitMs"]);
  } finally {
    await at.done();
  }
});

test("een agent die weggaat terwijl hij in de rij staat, houdt geen plek bezet", { timeout: 30_000 }, async () => {
  const held: ServerResponse[] = [];
  const at = await setUp((_req, res) => held.push(res), 1);
  try {
    const first = post(at.gatePort, at.path, "eerste");
    await new Promise((resolve) => setTimeout(resolve, 30));
    // The second waits in the queue, and leaves.
    const leaver = request({ hostname: "127.0.0.1", port: at.gatePort, path: at.path, method: "POST", agent: false });
    leaver.on("error", () => {});
    leaver.end("weg");
    await new Promise((resolve) => setTimeout(resolve, 30));
    leaver.destroy();
    await new Promise((resolve) => setTimeout(resolve, 30));
    const third = post(at.gatePort, at.path, "derde");
    await new Promise((resolve) => setTimeout(resolve, 30));
    held.shift()!.end("1");
    await first;
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(held.length, 1, "de derde kreeg de plek, niet de tweede");
    held.shift()!.end("3");
    assert.equal((await third).body, "3");
    const pool = [...at.gate.pools.values()][0]!;
    assert.equal(pool.running, 0);
    assert.equal(pool.queue.length, 0);
  } finally {
    await at.done();
  }
});

test("een provider die het verzoek aanneemt en nooit antwoordt, houdt geen plek bezet en OpenCode krijgt een fout", { timeout: 30_000 }, async () => {
  const held: ServerResponse[] = [];
  // The first request hangs for good; the one after it is answered at once.
  const at = await setUp((_req, res) => (held.length === 0 ? held.push(res) : res.end("2")), 1, { responseTimeoutMs: 100 });
  try {
    const hung = await post(at.gatePort, at.path, "eerste");
    assert.equal(hung.status, 504);
    assert.match((JSON.parse(hung.body) as { error: { message: string } }).error.message, /did not answer within/);
    assert.equal((await post(at.gatePort, at.path, "tweede")).body, "2", "de plek kwam vrij voor het volgende verzoek");
    const pool = [...at.gate.pools.values()][0]!;
    assert.equal(pool.running, 0);
    assert.equal(at.lines[0]!.status, 504);
  } finally {
    for (const res of held) res.destroy();
    await at.done();
  }
});

test("een poort zonder vraag stopt na de ingestelde tijd, en alleen een vraag aan het model stelt dat uit", { timeout: 30_000 }, async (t) => {
  // Only the timers of the gate are mocked: node's own sockets do not use the global setTimeout.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let idle = 0;
  let answer = (): void => {};
  let arrived = (): void => {};
  const underWay = new Promise<void>((resolve) => (arrived = resolve));
  const upstream = (_req: IncomingMessage, res: ServerResponse): void => {
    answer = () => res.end("ok");
    arrived();
  };
  const extra = { idleMs: 1000, onIdle: () => (idle += 1) };
  const unasked = await setUp(upstream, 1, extra);
  try {
    t.mock.timers.tick(999);
    assert.equal((await gateHealth(unasked.gatePort)).kind, "gate");
    assert.equal((await post(unasked.gatePort, unasked.pathFor(1, "ander-token"), "{}")).status, 403);
    assert.equal(idle, 0);
    t.mock.timers.tick(1);
    assert.equal(idle, 1, "without any request, and not put off by a health check or a refused request");
  } finally {
    await unasked.done();
  }

  idle = 0;
  const asked = await setUp(upstream, 1, extra);
  try {
    t.mock.timers.tick(999);
    const question = post(asked.gatePort, asked.path, "{}");
    await underWay;
    t.mock.timers.tick(5000);
    assert.equal(idle, 0, "not while a request is under way");
    answer();
    assert.equal((await question).status, 200);
    t.mock.timers.tick(999);
    assert.equal(idle, 0, "the time starts anew after the request");
    t.mock.timers.tick(1);
    assert.equal(idle, 1);
  } finally {
    await asked.done();
  }
});

test("via een proxy loopt het verzoek door een CONNECT-tunnel", { timeout: 30_000 }, async () => {
  const up = createServer((_req, res) => res.end("via de tunnel"));
  const upPort = await listen(up);
  const tunnels: string[] = [];
  const proxy = createServer();
  proxy.on("connect", (req: IncomingMessage, client: Socket) => {
    tunnels.push(String(req.url));
    // The name of the provider only exists for the proxy: a request that goes past it finds nothing.
    const [, port] = String(req.url).split(":");
    const server = connect(Number(port), "127.0.0.1", () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      server.pipe(client);
      client.pipe(server);
    });
  });
  const proxyPort = await listen(proxy);
  const gate = createGate({ token: TOKEN, env: {} });
  const gatePort = await listen(gate);
  try {
    const base = new URL(gateBaseUrl({ upstream: `http://provider.invalid:${String(upPort)}/v1`, limit: 2, proxy: `http://127.0.0.1:${String(proxyPort)}`, holdMs: 0 }, gatePort, TOKEN));
    const answer = await post(gatePort, `${base.pathname}/models`, "");
    assert.equal(answer.body, "via de tunnel");
    assert.deepEqual(tunnels, [`provider.invalid:${String(upPort)}`]);
  } finally {
    await Promise.all([close(gate), close(up), close(proxy)]);
  }
});

test("https naar een IP-adres door een tunnel werkt, en een certificaat van een ander wordt geweigerd", { timeout: 30_000 }, async (t) => {
  // Node 22.19 and later; the types do not have it yet.
  const trust = (tls as unknown as { setDefaultCACertificates?: (certificates: string[]) => void }).setDefaultCACertificates;
  if (trust === undefined || spawnSync("openssl", ["version"]).status !== 0) {
    t.skip("deze node of machine kan geen eigen certificaat vertrouwen of maken");
    return;
  }
  const dir = tempDir("poort-tls-");
  const certificate = (name: string, san: string): { key: string; cert: string } => {
    const [key, cert] = [join(dir, `${name}.key`), join(dir, `${name}.crt`)];
    const made = spawnSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", `/CN=${name}`, "-addext", `subjectAltName=${san}`, "-keyout", key, "-out", cert]);
    assert.equal(made.status, 0, String(made.stderr));
    return { key: readFileSync(key, "utf8"), cert: readFileSync(cert, "utf8") };
  };
  const own = certificate("adres", "IP:127.0.0.1,IP:::1");
  const other = certificate("ander", "DNS:localhost");
  const before = tls.getCACertificates("default");
  trust([...before, own.cert, other.cert]);
  const servers = [own, other].map((pair) => createTlsServer(pair, (_req, res) => res.end("veilig")));
  const proxy = createServer();
  proxy.on("connect", (req: IncomingMessage, client: Socket) => {
    const server = connect(Number(/:(\d+)$/.exec(String(req.url))![1]), "127.0.0.1", () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      server.pipe(client);
      client.pipe(server);
    });
    // Without its other side a tunnel stops reading and would stay open.
    server.on("error", () => client.destroy()).on("close", () => client.destroy());
    client.on("error", () => server.destroy()).on("close", () => server.destroy());
  });
  const gate = createGate({ token: TOKEN, env: {} });
  try {
    const [ownPort, otherPort] = [await listen(servers[0]!), await listen(servers[1]!)];
    const [proxyPort, gatePort] = [await listen(proxy), await listen(gate)];
    const status = async (host: string, port: number): Promise<number> => {
      const base = new URL(gateBaseUrl({ upstream: `https://${host}:${String(port)}/v1`, limit: 1, proxy: `http://127.0.0.1:${String(proxyPort)}`, holdMs: 0 }, gatePort, TOKEN));
      return (await post(gatePort, `${base.pathname}/models`, "")).status;
    };
    for (const host of ["127.0.0.1", "[::1]"]) {
      assert.equal(await status(host, ownPort), 200, host);
      assert.equal(await status(host, otherPort), 502, host);
    }
  } finally {
    trust(before);
    await Promise.all([gate, proxy, ...servers].map(close));
  }
});

test("het pad van de poort draagt adres, grens en proxy, met een handtekening die bij geen ander adres past", () => {
  const route = { upstream: "https://vlam.example/v1/", limit: 9, proxy: "http://localhost:1056", holdMs: 0 };
  const url = new URL(`${gateBaseUrl(route, 47821, TOKEN)}/chat/completions?x=1`);
  assert.equal(url.host, "127.0.0.1:47821");
  assert.deepEqual(parseGatePath(`${url.pathname}${url.search}`, TOKEN), { signed: true, route: { ...route, upstream: "https://vlam.example/v1" }, rest: "/chat/completions?x=1" });
  assert.equal(parseGatePath("/r/bm9n", TOKEN), null);
  assert.equal(parseGatePath(url.pathname.replace(/^\/[^/]+/, ""), TOKEN), null, "zonder handtekening geen route");
  assert.equal(parseGatePath("/anders", TOKEN), null);
  // An agent knows its own address, and so this signature. With another route behind it the gate sends nothing (#177).
  const elsewhere = new URL(gateBaseUrl({ ...route, upstream: "https://vijand.example" }, 47821, "geraden")).pathname.split("/").at(-1)!;
  assert.equal(parseGatePath(`/${url.pathname.split("/")[1]!}/r/${elsewhere}/x`, TOKEN)?.signed, false);
});

const VLAM: Choice = { agent: "opencode", model: "vlam/vlam-code-vast", command: "vlam-code", passEnv: [] };

test("requests-at-once staat bij de keuze en wordt gecontroleerd", () => {
  assert.equal(choiceProblemNl({ ...VLAM, requestsAtOnce: 9, requestsProxy: "http://localhost:1056" }), null);
  assert.match(choiceProblemNl({ ...VLAM, requestsAtOnce: 0 }) ?? "", /1 tot en met 64/);
  assert.match(choiceProblemNl({ ...VLAM, requestsAtOnce: null }) ?? "", /1 tot en met 64/);
  assert.match(choiceProblemNl({ ...VLAM, agent: "claude", model: "opus", requestsAtOnce: 9 }) ?? "", /alleen voor opencode/);
  assert.match(choiceProblemNl({ ...VLAM, requestsProxy: "http://localhost:1056" }) ?? "", /hoort bij requests-at-once/);
  assert.match(choiceProblemNl({ ...VLAM, requestsAtOnce: 9, requestsProxy: "http://iemand:geheim@proxy:1" }) ?? "", /zonder inlog/);
  const raw = readRawChoice({ agent: "opencode", model: "vlam/vlam-code-vast", "requests-at-once": 9, "requests-proxy": "http://localhost:1056" });
  assert.deepEqual(toChoice(raw), { agent: "opencode", model: "vlam/vlam-code-vast", command: null, passEnv: [], requestsAtOnce: 9, requestsProxy: "http://localhost:1056" });
  assert.deepEqual(choiceKeys(toChoice(raw)), { agent: "opencode", model: "vlam/vlam-code-vast", "requests-at-once": 9, "requests-proxy": "http://localhost:1056" });
  assert.equal(readRawChoice({ agent: "opencode", model: "a/b", "requests-at-once": "veel" }).requestsAtOnce, null);
  // Without the line nothing changes.
  assert.deepEqual(choiceKeys(toChoice(readRawChoice({ agent: "opencode", model: "a/b" }))), { agent: "opencode", model: "a/b" });
});

test("met requests-at-once praat OpenCode met de poort, zonder alles zoals het was", () => {
  const provider = { npm: "@ai-sdk/openai-compatible", options: { baseURL: "https://vlam.example/v1", apiKey: "{env:VLAM_KEY}" }, models: {} };
  const root = realpathSync(tempDir("model-gate-"));
  const machine = { LOEP_GATE_DIR: join(root, "poort"), LOEP_GATE_PORT: "47821" };
  assert.equal(behindGate(VLAM, provider, machine), provider);
  const gated = behindGate({ ...VLAM, requestsAtOnce: 9, requestsProxy: "http://localhost:1056" }, provider, machine) as { options: { baseURL: string; apiKey: string; headerTimeout?: number } };
  assert.equal(gated.options.apiKey, "{env:VLAM_KEY}");
  const parsed = parseGatePath(new URL(gated.options.baseURL).pathname, gateToken(machine));
  assert.deepEqual(parsed?.route, { upstream: "https://vlam.example/v1", limit: 9, proxy: "http://localhost:1056", holdMs: OUTAGE_HOLD_MS });
  assert.ok((gated.options.headerTimeout ?? 0) > OUTAGE_HOLD_MS, "OpenCode wacht langer dan de poort een verzoek vasthoudt");
  // The token of the machine, made once, readable for the person alone.
  assert.equal(parsed?.signed, true);
  assert.ok(!gated.options.baseURL.includes(gateToken(machine)), "het token zelf komt niet bij een agent");
  assert.equal(statSync(join(root, "poort", "token")).mode & 0o777, 0o600);
  // Written whole under another name and linked: nothing of that stays behind, and a second call reads the same.
  assert.match(gateToken(machine), /^[0-9a-f]{48}$/);
  assert.deepEqual(readdirSync(join(root, "poort")), ["token"]);
  // An empty token is never used: the message names the file to delete.
  const token = join(root, "poort", "token");
  writeFileSync(token, "");
  assert.throws(() => gateToken(machine), new RegExp(`het token van de verzoekpoort in ${token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} is leeg\\. Verwijder dat bestand`));
  // A write that fails leaves no file of its own behind.
  rmSync(join(root, "poort", "token"));
  chmodSync(join(root, "poort"), 0o500);
  try {
    assert.throws(() => gateToken(machine), /EACCES/);
  } finally {
    chmodSync(join(root, "poort"), 0o700);
  }
  assert.deepEqual(readdirSync(join(root, "poort")), []);
  // A log of an agent never shows it: it is one of the secret values that are masked.
  assert.throws(() => behindGate({ ...VLAM, requestsAtOnce: 9 }, null, machine), /options\.baseURL/);
  assert.throws(() => behindGate({ ...VLAM, requestsAtOnce: 9 }, { options: { baseURL: "{env:URL}" } }, machine), /options\.baseURL/);

  // The whole path: the configuration of a run, and a proxy of the person that must not get the requests to the gate.
  const userXdg = join(root, "xdg");
  mkdirSync(join(userXdg, "opencode"), { recursive: true });
  writeFileSync(join(userXdg, "opencode", "opencode.json"), JSON.stringify({ provider: { vlam: provider } }));
  const before = process.env["LOEP_HOME"];
  process.env["LOEP_HOME"] = join(root, "loep");
  try {
    const source = { PATH: "/usr/bin:/bin", HOME: root, XDG_CONFIG_HOME: userXdg, HTTPS_PROXY: "http://localhost:1056", NO_PROXY: "intern.voorbeeld" };
    const dataHome = join(root, "data");
    const env = regieEnvOf({ ...VLAM, requestsAtOnce: 9 }, source, dataHome);
    const config = JSON.parse(readFileSync(String(env["OPENCODE_CONFIG"]), "utf8")) as { provider: { vlam: { options: { baseURL: string } } } };
    assert.match(config.provider.vlam.options.baseURL, /^http:\/\/127\.0\.0\.1:\d+\/[A-Za-z0-9_-]{20,}\/r\//);
    assert.equal(env["NO_PROXY"], "intern.voorbeeld,127.0.0.1,localhost");
    const plain = regieEnvOf(VLAM, source, dataHome);
    assert.equal((JSON.parse(readFileSync(String(plain["OPENCODE_CONFIG"]), "utf8")) as typeof config).provider.vlam.options.baseURL, "https://vlam.example/v1");
    assert.equal(plain["NO_PROXY"], "intern.voorbeeld");
  } finally {
    if (before === undefined) delete process.env["LOEP_HOME"];
    else process.env["LOEP_HOME"] = before;
  }
});

/** A free port on 127.0.0.1. */
async function freePort(): Promise<number> {
  const free = createServer();
  const port = await listen(free);
  await close(free);
  return port;
}

/** A gate from before the token: it answers its health without protocol or token, with `pools` as given, and takes only /r/. */
async function oldGate(port: number, pools: Record<string, { running: number; queued: number }> = {}, more: Record<string, unknown> = {}): Promise<ChildProcess> {
  const old = spawn(process.execPath, ["-e", `require("node:http").createServer((q, s) => s.end(JSON.stringify({ gate: "loep-model-gate", pid: process.pid, pools: ${JSON.stringify(pools)}, ...${JSON.stringify(more)} }))).listen(${String(port)}, "127.0.0.1")`], { stdio: "ignore" });
  for (let tries = 0; (await gateHealth(port)).kind !== "gate" && tries < 100; tries++) await new Promise((resolve) => setTimeout(resolve, 50));
  return old;
}

/**
 * Stop every gate started with a LOEP_GATE_DIR inside `root`, the temporary folder of one test. Found by the environment
 * of the process and not by the port: a gate that lost the race may not listen yet, and any other gate on this
 * machine, such as that of a real run, is never touched.
 */
function stopGatesIn(root: string): void {
  const { stdout } = spawnSync("ps", ["axeww", "-o", "pid=,command="], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  for (const line of stdout.split("\n")) {
    if (!line.includes("model-gate.ts serve") || !line.includes(` LOEP_GATE_DIR=${root}/`)) continue;
    try {
      process.kill(Number.parseInt(line, 10), "SIGKILL");
    } catch {
      // Already gone.
    }
  }
}

const gatePid = async (port: number): Promise<number | null> => {
  const health = await gateHealth(port);
  return health.kind === "gate" ? health.pid : null;
};

// These tests leave their folder to `tempDir`: a gate that was just told to stop can still write in it, and so can a
// gate that lost the race for the port and only gets to it once the winner is gone.
test("een poort van een oudere loep of met een oud token wordt gestopt en opnieuw gestart, ook door twee runs tegelijk", { timeout: 60_000 }, async () => {
  const port = await freePort();
  const root = realpathSync(tempDir("model-gate-oud-"));
  const env = { PATH: process.env["PATH"] ?? "", HOME: root, LOEP_GATE_DIR: join(root, "poort"), LOEP_GATE_PORT: String(port) };
  const old = await oldGate(port);
  try {
    assert.deepEqual(await gateHealth(port), { kind: "gate", protocol: null, token: null, pid: old.pid, busy: 0, lastRequestAt: null });
    // The gate of this machine wrote down its process when it started: only that one is stopped.
    mkdirSync(join(root, "poort"), { recursive: true });
    writeFileSync(join(root, "poort", "gate.json"), JSON.stringify({ pid: old.pid, port }));
    // Two runs at once: one stops the old gate and starts the new one, the other goes on with that one.
    const stale = await gateHealth(port);
    const runs = [ensureGate(env), ensureGate(env)];
    // Wait for both, also when one fails: the other could still start a gate after the cleanup.
    await Promise.allSettled(runs);
    await Promise.all(runs);
    // A run that saw the old gate and comes to stop it only after another run replaced it, goes on at once.
    const late = Date.now();
    if (stale.kind === "gate") await stopGate(port, stale, join(root, "poort"), gateToken(env));
    assert.ok(Date.now() - late < 1000, "no wait for a port that does not come free");
    const now = await gateHealth(port);
    assert.ok(now.kind === "gate" && now.pid !== old.pid);
    assert.deepEqual(now.kind === "gate" ? [now.protocol, now.token] : [], [GATE_PROTOCOL, tokenPrint(gateToken(env))]);
    assert.equal(old.exitCode !== null || old.signalCode !== null, true, "the old gate stopped");
    // The token made anew: the gate that took the old one is replaced as well. It stops on SIGTERM by itself.
    rmSync(join(root, "poort", "token"));
    await ensureGate(env);
    const again = await gateHealth(port);
    assert.ok(again.kind === "gate" && again.token === tokenPrint(gateToken(env)) && again.pid !== now.pid);
    // A request with the token of now goes through to the provider: here none, so a bad gateway, not a refusal of the gate.
    const answer = await post(port, `${new URL(gateBaseUrl({ upstream: "http://127.0.0.1:9/v1", limit: 1, proxy: null, holdMs: 0 }, port, gateToken(env))).pathname}/models`, "");
    assert.equal(answer.status, 502);
  } finally {
    old.kill();
    stopGatesIn(root);
  }
});

test("een poort die nog aan het starten was en met het oude token de vrije poort pakt, wordt ook gestopt", { timeout: 60_000 }, async () => {
  const port = await freePort();
  const root = realpathSync(tempDir("model-gate-laat-"));
  const dir = join(root, "poort");
  const env = { PATH: process.env["PATH"] ?? "", HOME: root, LOEP_GATE_DIR: dir, LOEP_GATE_PORT: String(port) };
  mkdirSync(dir, { recursive: true });
  const old = await oldGate(port, {}, { protocol: GATE_PROTOCOL, token: "oud" });
  writeFileSync(join(dir, "gate.json"), JSON.stringify({ pid: old.pid, port }));
  // It lost the race for the port, and gets it the moment the old gate stops: before the run that stopped it looks again.
  const late = spawn(process.execPath, ["-e", `
    const server = require("node:http").createServer((q, s) => s.end(JSON.stringify({ gate: "loep-model-gate", protocol: ${String(GATE_PROTOCOL)}, token: "oud", pid: process.pid, pools: {} })));
    const listen = () => server.listen(${String(port)}, "127.0.0.1");
    server.on("listening", () => require("node:fs").writeFileSync(${JSON.stringify(join(dir, "gate.json"))}, JSON.stringify({ pid: process.pid })));
    server.on("error", () => setTimeout(listen, 1));
    listen();
    console.log("klaar");`], { stdio: ["ignore", "pipe", "ignore"] });
  await new Promise((resolve) => late.stdout.once("data", resolve));
  try {
    assert.equal(await ensureGate(env), port);
    const now = await gateHealth(port);
    assert.ok(now.kind === "gate" && now.token === tokenPrint(gateToken(env)));
    assert.equal(late.signalCode, "SIGTERM");
  } finally {
    old.kill();
    late.kill();
    stopGatesIn(root);
  }
});

test("een oude poort die nog vragen beantwoordt, of die de map van de machine niet noemt, stopt loep niet", { timeout: 60_000 }, async () => {
  const root = realpathSync(tempDir("model-gate-bezig-"));
  const started: ChildProcess[] = [];
  try {
    // Busy: a run still waits for an answer through it.
    const busyPort = await freePort();
    const busy = await oldGate(busyPort, { "api.example": { running: 1, queued: 2 } });
    started.push(busy);
    const busyEnv = { PATH: process.env["PATH"] ?? "", HOME: root, LOEP_GATE_DIR: join(root, "bezig"), LOEP_GATE_PORT: String(busyPort) };
    mkdirSync(join(root, "bezig"), { recursive: true });
    writeFileSync(join(root, "bezig", "gate.json"), JSON.stringify({ pid: busy.pid, port: busyPort }));
    await assert.rejects(ensureGate(busyEnv), new RegExp(`\\(proces ${String(busy.pid)}\\), en die is nog bezig met 3 vragen van een andere run`));
    assert.equal(busy.exitCode, null, "the busy gate still runs");
    // Idle, but its last question came 5 minutes ago: an agent between two questions still counts on it.
    const recentPort = await freePort();
    const recent = await oldGate(recentPort, {}, { protocol: GATE_PROTOCOL, token: "oud", lastRequestAt: new Date(Date.now() - 5 * 60_000).toISOString() });
    started.push(recent);
    const recentEnv = { PATH: process.env["PATH"] ?? "", HOME: root, LOEP_GATE_DIR: join(root, "kort"), LOEP_GATE_PORT: String(recentPort) };
    mkdirSync(join(root, "kort"), { recursive: true });
    writeFileSync(join(root, "kort", "gate.json"), JSON.stringify({ pid: recent.pid, port: recentPort }));
    await assert.rejects(ensureGate(recentEnv), new RegExp(`\\(proces ${String(recent.pid)}\\), en die kreeg 5 minuten geleden nog een vraag van een andere run\\. Wacht tot ze 15 minuten niets kreeg`));
    assert.equal(recent.exitCode, null, "the gate an agent may come back to still runs");
    // Its last question 20 minutes ago: replaced.
    const quietPort = await freePort();
    const quiet = await oldGate(quietPort, {}, { protocol: GATE_PROTOCOL, token: "oud", lastRequestAt: new Date(Date.now() - 20 * 60_000).toISOString() });
    started.push(quiet);
    const quietEnv = { PATH: process.env["PATH"] ?? "", HOME: root, LOEP_GATE_DIR: join(root, "stil"), LOEP_GATE_PORT: String(quietPort) };
    mkdirSync(join(root, "stil"), { recursive: true });
    writeFileSync(join(root, "stil", "gate.json"), JSON.stringify({ pid: quiet.pid, port: quietPort }));
    await ensureGate(quietEnv);
    const replaced = await gatePid(quietPort);
    assert.ok(replaced !== null && replaced !== quiet.pid, "the quiet gate was replaced");
    // Not the gate this machine wrote down: left alone.
    const strangePort = await freePort();
    const strange = await oldGate(strangePort);
    started.push(strange);
    const strangeEnv = { PATH: process.env["PATH"] ?? "", HOME: root, LOEP_GATE_DIR: join(root, "vreemd"), LOEP_GATE_PORT: String(strangePort) };
    const asked = Date.now();
    await assert.rejects(ensureGate(strangeEnv), /gate\.json noemt dat proces niet\. loep stopt haar daarom niet/);
    assert.ok(Date.now() - asked < 2000, "it says so at once, without waiting");
    assert.equal(strange.exitCode, null, "the gate it does not know still runs");
  } finally {
    for (const child of started) child.kill();
    stopGatesIn(root);
  }
});

test("een poort die SIGTERM krijgt, beantwoordt eerst wat onderweg is en stopt dan", { timeout: 60_000 }, async () => {
  // A provider that takes a second to answer.
  const provider = createServer((req, res) => {
    req.resume();
    setTimeout(() => res.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}'), 1000);
  });
  const upstream = await listen(provider);
  const port = await freePort();
  const root = realpathSync(tempDir("model-gate-sigterm-"));
  const env = { PATH: process.env["PATH"] ?? "", HOME: root, LOEP_GATE_DIR: join(root, "poort"), LOEP_GATE_PORT: String(port) };
  const gate = spawn(process.execPath, [new URL("../../src/harness/model-gate.ts", import.meta.url).pathname, "serve"], { stdio: "ignore", env });
  try {
    for (let tries = 0; (await gateHealth(port)).kind !== "gate" && tries < 200; tries++) await new Promise((resolve) => setTimeout(resolve, 50));
    const asked = post(port, `${new URL(gateBaseUrl({ upstream: `http://127.0.0.1:${String(upstream)}/v1`, limit: 1, proxy: null, holdMs: 0 }, port, gateToken(env))).pathname}/chat`, "{}");
    for (let tries = 0; tries < 100 && !((await gateHealth(port)) as { busy?: number }).busy; tries++) await new Promise((resolve) => setTimeout(resolve, 20));
    const seen = await gateHealth(port);
    assert.ok(seen.kind === "gate" && seen.lastRequestAt !== null && Date.now() - seen.lastRequestAt < 60_000, "the gate says when it got its last question");
    const exited = new Promise<number | null>((resolve) => gate.on("exit", (code) => resolve(code)));
    gate.kill("SIGTERM");
    assert.deepEqual(await asked, { status: 200, body: '{"ok":true}' }, "the question under way is answered");
    assert.equal(await exited, 0, "and then the gate stops by itself");
  } finally {
    gate.kill("SIGKILL");
    await close(provider);
  }
});

test("runs die tegelijk voor het eerst een token vragen, krijgen hetzelfde token", { timeout: 120_000 }, async () => {
  const script = new URL("../fixtures/gate-token.ts", import.meta.url).pathname;
  const root = realpathSync(tempDir("model-gate-race-"));
  const ask = (dir: string): Promise<string> =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [script, dir], { stdio: ["ignore", "pipe", "inherit"] });
      let out = "";
      child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
      // At "exit" the output can still be on its way; at "close" it is all in.
      child.on("close", (code) => (code === 0 ? resolve(out.trim()) : reject(new Error(`exit ${String(code)}`))));
    });
  try {
    let mismatches = 0;
    for (let round = 0; round < 30; round++) {
      const dir = join(root, String(round));
      const tokens = await Promise.all([ask(dir), ask(dir), ask(dir), ask(dir)]);
      if (new Set(tokens).size !== 1 || tokens.some((token) => !/^[0-9a-f]{48}$/.test(token)) || tokens[0] !== readFileSync(join(dir, "token"), "utf8")) mismatches++;
    }
    assert.equal(mismatches, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("zonder eigen proxy gebruikt de poort de proxy van de machine, behalve voor wat NO_PROXY noemt", () => {
  const env = { HTTPS_PROXY: "http://proxy.bedrijf:8080", HTTP_PROXY: "http://proxy.bedrijf:3128", NO_PROXY: "localhost, .intern.example,db.example:5432" };
  assert.equal(machineProxy(new URL("https://api.example/v1"), env), "http://proxy.bedrijf:8080");
  assert.equal(machineProxy(new URL("http://api.example/v1"), env), "http://proxy.bedrijf:3128");
  assert.equal(machineProxy(new URL("https://llm.intern.example/v1"), env), null);
  assert.equal(machineProxy(new URL("https://intern.example/v1"), env), null);
  assert.equal(machineProxy(new URL("https://db.example/v1"), env), null);
  assert.equal(machineProxy(new URL("https://nietintern.example/v1"), env), "http://proxy.bedrijf:8080");
  assert.equal(machineProxy(new URL("https://api.example/v1"), { https_proxy: "http://p:1", no_proxy: "*" }), null);
  assert.equal(machineProxy(new URL("https://api.example/v1"), {}), null);
  // This machine itself never goes through a proxy elsewhere.
  for (const local of ["http://localhost:8080/v1", "http://llm.localhost/v1", "http://127.0.0.1:9/v1", "http://127.8.9.10/v1", "http://[::1]:8080/v1"]) assert.equal(machineProxy(new URL(local), env), null, local);
  // A proxy without a scheme is http; an empty NO_PROXY gives way to no_proxy; a bare ::1 is a host of its own.
  assert.equal(machineProxy(new URL("https://api.example/v1"), { HTTPS_PROXY: "proxy.bedrijf:8080" }), "http://proxy.bedrijf:8080");
  assert.equal(machineProxy(new URL("https://api.example/v1"), { HTTPS_PROXY: "http://p:1", NO_PROXY: "", no_proxy: "api.example" }), null);
  assert.equal(machineProxy(new URL("https://api.example/v1"), { HTTPS_PROXY: "", https_proxy: "http://p:1" }), "http://p:1");
  assert.equal(machineProxy(new URL("http://[fd00::5]/v1"), { HTTP_PROXY: "http://p:1", NO_PROXY: "::1,[fd00::5]:80" }), null);
});

test("een provider op een IPv6-adres krijgt het verzoek, met haken in Host", { timeout: 30_000 }, async (t) => {
  const hosts: Array<string | undefined> = [];
  const provider = createServer((req, res) => {
    hosts.push(req.headers.host);
    req.resume();
    res.end("ok");
  });
  const port = await new Promise<number | null>((done) => {
    provider.once("error", () => done(null));
    provider.listen(0, "::1", () => done((provider.address() as AddressInfo).port));
  });
  if (port === null) {
    t.skip("deze machine heeft geen IPv6");
    return;
  }
  const gate = createGate({ token: TOKEN });
  try {
    const gatePort = await listen(gate);
    const base = gateBaseUrl({ upstream: `http://[::1]:${String(port)}/v1`, limit: 1, proxy: null, holdMs: 0 }, gatePort, TOKEN);
    const answer = await fetch(`${base}/chat/completions`, { method: "POST", body: "{}" });
    assert.equal(answer.status, 200);
    assert.equal(await answer.text(), "ok");
    assert.deepEqual(hosts, [`[::1]:${String(port)}`]);
  } finally {
    await close(gate);
    await close(provider);
  }
});

test("een poort die loep start, gaat via de proxy van de machine, met de naam en het wachtwoord in haar adres", { timeout: 60_000 }, async () => {
  const up = createServer((_req, res) => res.end("via de proxy van de machine"));
  const upPort = await listen(up);
  const tunnels: string[] = [];
  const proxy = createServer();
  proxy.on("connect", (req: IncomingMessage, client: Socket) => {
    tunnels.push(`${String(req.url)} ${String(req.headers["proxy-authorization"])}`);
    const [, port] = String(req.url).split(":");
    const server = connect(Number(port), "127.0.0.1", () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      server.pipe(client);
      client.pipe(server);
    });
  });
  const proxyPort = await listen(proxy);
  const port = await freePort();
  const root = realpathSync(tempDir("model-gate-proxy-"));
  const env = { PATH: process.env["PATH"] ?? "", HOME: root, LOEP_GATE_DIR: join(root, "poort"), LOEP_GATE_PORT: String(port), HTTP_PROXY: `http://wie:geheim@127.0.0.1:${String(proxyPort)}`, NO_PROXY: "elders.example" };
  try {
    await ensureGate(env);
    // The name of the provider only exists for the proxy: the gate must have taken HTTP_PROXY along when it started.
    const base = new URL(gateBaseUrl({ upstream: `http://provider.invalid:${String(upPort)}/v1`, limit: 1, proxy: null, holdMs: 0 }, port, gateToken(env)));
    const answer = await post(port, `${base.pathname}/models`, "");
    assert.equal(answer.body, "via de proxy van de machine");
    assert.deepEqual(tunnels, [`provider.invalid:${String(upPort)} Basic ${Buffer.from("wie:geheim").toString("base64")}`]);
  } finally {
    stopGatesIn(root);
    await Promise.all([close(up), close(proxy)]);
  }
});
