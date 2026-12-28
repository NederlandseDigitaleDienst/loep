import { spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:net";
import { constants, homedir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import { USER_CACHE_HOME_ENV, USER_CONFIG_HOME_ENV, USER_HOME_ENV } from "../opencode-config.ts";
import { USER_DATA_HOME_ENV } from "../opencode-data.ts";
import { broker } from "./broker.ts";
import { MARK, OFF_THE_AGENT, POLICY_ENV, SHIMS } from "./fence.ts";
import { endpointsOf, realPathOf, within, type Policy } from "./policy.ts";
import { bwrapArgs, INSIDE_IO, insidePath, needed, PROXY_PORT, seatbeltProfile } from "./profile.ts";
import { modelProxy, portForward } from "./proxy.ts";
import { SOCKET_ENV } from "./relay.ts";

/*
 * The agent of a run, behind its fence. `fence.ts` puts a `claude` and an `opencode` of loep in front of the real
 * ones on the PATH, and those start this. So a start script of the person runs as before, with their rights, and
 * the fence begins where the script starts the agent, with the key and the address the script gave it.
 *
 * This process stays outside, next to the agent, for as long as it lives: it holds the way to the model
 * (proxy.ts) and runs the commands of loep the agent gives (broker.ts).
 *
 *   node enter.ts <claude|opencode> <the arguments of the agent>
 */

const say = (line: string): void => void process.stderr.write(`grens: ${line}\n`);

function fail(whyNl: string): never {
  say(whyNl);
  process.exit(1);
}

/** Say something once: an agent that tries an address again and again fills no log with it. */
function once(tell: (text: string) => void): (text: string) => void {
  const said = new Set<string>();
  return (text) => {
    if (said.has(text) || said.size > 200) return;
    said.add(text);
    tell(text);
  };
}

const listen = (server: Server, path: string): Promise<void> => new Promise((resolve, reject) => server.once("error", reject).listen(path, resolve));

const given = process.env[POLICY_ENV];
if (given === undefined) fail("dit programma start loep zelf");
const policy = JSON.parse(given) as Policy;
const [name, ...args] = process.argv.slice(2);
if (name !== policy.agent) fail(`de run draait op ${policy.agent}, niet op ${String(name)}`);

const path = (process.env["PATH"] ?? "").split(delimiter).filter((dir) => dir !== SHIMS).join(delimiter);
/** The environment of the commands of loep: that of the regie, with the folders of OpenCode of the person back, as the plugin of loep gives them to a shell. */
const outer: NodeJS.ProcessEnv = { ...process.env, PATH: path };
delete outer[POLICY_ENV];
for (const [variable, own] of [["XDG_CONFIG_HOME", USER_CONFIG_HOME_ENV], ["XDG_DATA_HOME", USER_DATA_HOME_ENV]] as const) {
  if (outer[own] === undefined) continue;
  if (outer[own] === "") delete outer[variable];
  else outer[variable] = outer[own];
}

const mac = process.platform === "darwin";
const io = join(policy.box, "io");
const tmp = join(policy.box, "tmp");

let endpoints: ReturnType<typeof endpointsOf>;
try {
  endpoints = endpointsOf(policy, process.env);
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}

let agentEnded = false;
/** Whether the agent is gone. A shell that ends together with the agent can close its connection first, so this waits a moment. */
const agentGone = async (): Promise<boolean> => {
  for (let waited = 0; !agentEnded && waited < 1_000; waited += 50) await new Promise((done) => setTimeout(done, 50));
  return agentEnded;
};

const shown = [...policy.write, ...needed(policy)];
/** A path of the agent on the machine: on Linux its /tmp is the folder of this start. */
const outside = (given: string): string => {
  // Loep or the run itself can lie in a temporary folder, and those the agent sees as they are.
  if (mac || shown.some((dir) => within(given, dir))) return given;
  const own = ["/tmp", "/var/tmp"].find((dir) => within(given, dir));
  return own === undefined ? given : join(tmp, given.slice(own.length));
};

const model = modelProxy(endpoints.remote, process.env, once((address) => say(`geen verbinding met ${address}: een agent komt alleen bij de aanbieder van het model`)));
const commands = broker(policy, { outside }, outer, once((line) => say(line)), agentGone);
let proxyPort = PROXY_PORT;
try {
  await listen(commands.server, join(io, "loep.sock"));
  if (mac) {
    await new Promise<void>((resolve, reject) => model.once("error", reject).listen(0, "127.0.0.1", resolve));
    proxyPort = (model.address() as { port: number }).port;
  } else {
    await listen(model, join(io, "model.sock"));
    for (const [port, host] of endpoints.local) await listen(portForward(port, host), join(io, `${String(port)}.sock`));
  }
} catch (error) {
  fail(`de grens is niet klaar te zetten in ${policy.box}: ${error instanceof Error ? error.message : String(error)}`);
}

/**
 * OpenCode reads `~/.opencode` whatever its settings say and follows the links in it, so it gets an empty home.
 * Its cache stays that of the person. The plugin of loep gives both back to the commands of the agent.
 */
function emptyHome(): NodeJS.ProcessEnv {
  const { HOME, XDG_CACHE_HOME } = process.env;
  mkdirSync(join(tmp, "home"), { recursive: true, mode: 0o700 });
  const home = HOME || homedir();
  return { HOME: join(mac ? realPathOf(tmp) : "/tmp", "home"), [USER_HOME_ENV]: home, XDG_CACHE_HOME: XDG_CACHE_HOME || join(home, ".cache"), [USER_CACHE_HOME_ENV]: XDG_CACHE_HOME ?? "" };
}

const proxy = `http://127.0.0.1:${String(proxyPort)}`;
const inner: NodeJS.ProcessEnv = {
  ...process.env,
  PWD: policy.cwd,
  PATH: path.split(delimiter).map((dir) => (dir === "" ? dir : insidePath(dir))).join(delimiter),
  HTTPS_PROXY: proxy,
  https_proxy: proxy,
  HTTP_PROXY: proxy,
  http_proxy: proxy,
  NO_PROXY: "127.0.0.1,localhost",
  no_proxy: "127.0.0.1,localhost",
  TMPDIR: mac ? realPathOf(tmp) : "/tmp",
  // The settings of the person are closed, and on macOS git stops at a file that is there and that it may not read.
  GIT_CONFIG_GLOBAL: "/dev/null",
  [SOCKET_ENV]: mac ? realPathOf(join(io, "loep.sock")) : `${INSIDE_IO}/loep.sock`,
  // Claude Code keeps files under /tmp by itself, where on macOS those of other sessions are. What an agent remembers would reach the next one through the folder Claude Code writes in.
  ...(policy.agent === "claude" ? { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1", CLAUDE_CODE_TMPDIR: mac ? realPathOf(tmp) : "/tmp" } : {}),
  // OpenCode keeps locks and small settings there; those of the person can only be read from here. Its list of models it fetches in the probe.
  ...(policy.agent === "opencode" ? { XDG_STATE_HOME: join(mac ? realPathOf(tmp) : "/tmp", "state"), ...(policy.role === "probe" ? {} : { OPENCODE_DISABLE_MODELS_FETCH: "true" }), ...emptyHome() } : {}),
};
for (const variable of [POLICY_ENV, "ALL_PROXY", "all_proxy", "TMP", "TEMP", ...OFF_THE_AGENT]) delete inner[variable];

const [program, walls] = mac ? ["/usr/bin/sandbox-exec", ["-p", seatbeltProfile(policy, endpoints, proxyPort)]] : ["bwrap", bwrapArgs(policy, endpoints)];
const child = spawn(program, [...walls, join(insidePath(dirname(policy.program)), basename(policy.program)), ...args], { cwd: policy.cwd, env: inner, stdio: "inherit" });
child.on("spawn", () => writeFileSync(join(policy.box, MARK), ""));
child.on("error", (error) => fail(`${program} start niet: ${error.message}`));

let stopped: NodeJS.Signals | null = null;
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(signal, () => {
    stopped = signal;
    commands.stop(signal);
    child.kill(signal);
  });
}
child.on("exit", (code, signal) => {
  agentEnded = true;
  const end = (): void => {
    rmSync(io, { recursive: true, force: true });
    process.exit(signal === null ? (code ?? 1) : 128 + constants.signals[signal]);
  };
  // What the agent left running finishes first, so the next turn does not start beside it.
  if (stopped !== null) end();
  else void commands.idle().then(end);
});
