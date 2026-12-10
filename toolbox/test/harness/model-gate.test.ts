import assert from "node:assert/strict";
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { connect, type AddressInfo, type Socket } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { behindGate, choiceProblemNl, regieEnvOf, toChoice, type Choice } from "../../src/harness/backend.ts";
import { createGate, gateBaseUrl, parseGatePath, type GateLogLine } from "../../src/harness/model-gate.ts";
import { choiceKeys, readRawChoice } from "../../src/harness/settings.ts";
import { tempDir } from "../temp-dir.ts";

/*
 * The request gate: VLAM allows ten requests of one key at the same time, and answers the eleventh with
 * a 429. The gate holds every run of the machine under a limit, queues the rest in order, tries a 429 again
 * itself, passes a stream on as it comes, and writes down nothing of a header or a body.
 */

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
  const gate = createGate({ log: (line) => lines.push(line), backoffMs: () => 5, ...extra });
  const gatePort = await listen(gate);
  const base = new URL(gateBaseUrl({ upstream: `http://127.0.0.1:${String(upPort)}/v1`, limit, proxy: null }, gatePort));
  return { lines, gate, gatePort, path: `${base.pathname}/chat/completions`, done: async () => Promise.all([close(gate), close(up)]) };
}

test("de poort laat niet meer verzoeken tegelijk door dan de grens, en elk verzoek komt aan", async () => {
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

test("wie eerst komt, gaat eerst", async () => {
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

test("een 429 probeert de poort zelf opnieuw, en de agent ziet hem niet", async () => {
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

test("blijft de provider 429 geven, dan krijgt de agent na het laatste antwoord die 429", async () => {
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

test("een stroom gaat door zoals hij binnenkomt, niet pas aan het eind", async () => {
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

test("Authorization gaat ongewijzigd door, en in het log staat geen header of body", async () => {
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

test("een agent die weggaat terwijl hij in de rij staat, houdt geen plek bezet", async () => {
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

test("een provider die het verzoek aanneemt en nooit antwoordt, houdt geen plek bezet en OpenCode krijgt een fout", async () => {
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

test("via een proxy loopt het verzoek door een CONNECT-tunnel", async () => {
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
  const gate = createGate();
  const gatePort = await listen(gate);
  try {
    const base = new URL(gateBaseUrl({ upstream: `http://provider.invalid:${String(upPort)}/v1`, limit: 2, proxy: `http://127.0.0.1:${String(proxyPort)}` }, gatePort));
    const answer = await post(gatePort, `${base.pathname}/models`, "");
    assert.equal(answer.body, "via de tunnel");
    assert.deepEqual(tunnels, [`provider.invalid:${String(upPort)}`]);
  } finally {
    await Promise.all([close(gate), close(up), close(proxy)]);
  }
});

test("het pad van de poort draagt adres, grens en proxy, en verder niets", () => {
  const route = { upstream: "https://vlam.example/v1/", limit: 9, proxy: "http://localhost:1056" };
  const url = new URL(`${gateBaseUrl(route, 47821)}/chat/completions?x=1`);
  assert.equal(url.host, "127.0.0.1:47821");
  assert.deepEqual(parseGatePath(`${url.pathname}${url.search}`), { route: { ...route, upstream: "https://vlam.example/v1" }, rest: "/chat/completions?x=1" });
  assert.equal(parseGatePath("/r/bm9n"), null);
  assert.equal(parseGatePath("/anders"), null);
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
  assert.equal(behindGate(VLAM, provider), provider);
  const gated = behindGate({ ...VLAM, requestsAtOnce: 9, requestsProxy: "http://localhost:1056" }, provider, 47821) as { options: { baseURL: string; apiKey: string } };
  assert.equal(gated.options.apiKey, "{env:VLAM_KEY}");
  const parsed = parseGatePath(new URL(gated.options.baseURL).pathname);
  assert.deepEqual(parsed?.route, { upstream: "https://vlam.example/v1", limit: 9, proxy: "http://localhost:1056" });
  assert.throws(() => behindGate({ ...VLAM, requestsAtOnce: 9 }, null), /options\.baseURL/);
  assert.throws(() => behindGate({ ...VLAM, requestsAtOnce: 9 }, { options: { baseURL: "{env:URL}" } }), /options\.baseURL/);

  // The whole path: the configuration of a run, and a proxy of the person that must not get the requests to the gate.
  const root = realpathSync(tempDir("model-gate-"));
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
    assert.match(config.provider.vlam.options.baseURL, /^http:\/\/127\.0\.0\.1:\d+\/r\//);
    assert.equal(env["NO_PROXY"], "intern.voorbeeld,127.0.0.1,localhost");
    const plain = regieEnvOf(VLAM, source, dataHome);
    assert.equal((JSON.parse(readFileSync(String(plain["OPENCODE_CONFIG"]), "utf8")) as typeof config).provider.vlam.options.baseURL, "https://vlam.example/v1");
    assert.equal(plain["NO_PROXY"], "intern.voorbeeld");
  } finally {
    if (before === undefined) delete process.env["LOEP_HOME"];
    else process.env["LOEP_HOME"] = before;
    rmSync(root, { recursive: true, force: true });
  }
});
