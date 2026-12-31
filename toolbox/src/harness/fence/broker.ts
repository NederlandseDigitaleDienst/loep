import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:net";
import { signalTree } from "../process.ts";
import { toolboxCli } from "../paths.ts";
import { decide, type Places, type Policy, type Request } from "./policy.ts";

/*
 * The commands of loep that an agent gives, run outside its fence. They need what the agent may not have: the
 * site, a browser, the folders of the run that only loep writes, the login of a mailbox. The agent sends the
 * command line and gets back what the command writes and its exit code (relay.ts); policy.ts says which ones run.
 *
 * One command per connection, in lines of JSON: the request, and then `{out}`, `{err}` and `{code}`.
 */

export interface Broker {
  server: Server;
  /** Settled when no command runs any more. */
  idle: () => Promise<void>;
  /** Stop what runs. */
  stop: (signal: NodeJS.Signals) => void;
}

/** What a request may at most be: a command line, not a file. */
const MAX_REQUEST = 1 << 20;

export function broker(policy: Policy, places: Places, env: NodeJS.ProcessEnv, log: (line: string) => void, agentGone: () => Promise<boolean>): Broker {
  const running = new Set<ChildProcess>();
  let whenIdle: (() => void)[] = [];
  const server = createServer((connection) => {
    let received = "";
    let started = false;
    let child: ChildProcess | null = null;
    const send = (frame: Record<string, unknown>): boolean => connection.writable && connection.write(`${JSON.stringify(frame)}\n`);
    const refuse = (whyNl: string): void => {
      log(`geweigerd: ${whyNl}`);
      send({ err: Buffer.from(`loep: geweigerd: ${whyNl}\n`).toString("base64") });
      send({ code: 1 });
      connection.end();
    };
    connection.setEncoding("utf8");
    connection.on("error", () => connection.destroy());
    connection.on("data", (text: string) => {
      if (started) return;
      received += text;
      const end = received.indexOf("\n");
      if (end === -1) {
        if (received.length > MAX_REQUEST) connection.destroy();
        return;
      }
      started = true;
      let decision;
      let request: Request;
      try {
        request = asRequest(JSON.parse(received.slice(0, end)));
        decision = decide(policy, request, places);
      } catch (error) {
        return refuse(error instanceof Error ? error.message : String(error));
      }
      if ("refusedNl" in decision) return refuse(decision.refusedNl);
      // A session of its own: no terminal, so nothing it runs can take a yes from one.
      child = spawn(process.execPath, [toolboxCli, ...decision.argv], { cwd: decision.cwd, env: { ...env, ...request.env }, stdio: ["ignore", "pipe", "pipe"], detached: true });
      const own = child;
      running.add(own);
      own.stdout!.on("data", (data: Buffer) => send({ out: data.toString("base64") }));
      own.stderr!.on("data", (data: Buffer) => send({ err: data.toString("base64") }));
      let over = false;
      const ended = (code: number): void => {
        if (over) return;
        over = true;
        running.delete(own);
        send({ code });
        connection.end();
        if (running.size === 0) for (const tell of whenIdle.splice(0)) tell();
      };
      own.on("error", () => ended(1));
      // At the close, so nothing it wrote is lost, or a moment after its end when something it left behind holds its output.
      own.on("exit", (code) => setTimeout(() => ended(code ?? 1), 2_000).unref());
      own.on("close", (code) => ended(code ?? 1));
      connection.on("close", () => {
        if (over) return;
        // The agent stopped waiting for it, as on a time limit of its shell: then the command stops as well. When
        // the agent itself is done, what it left running finishes, and its next turn finds the work done.
        void agentGone().then((gone) => {
          if (!gone && !over && own.pid !== undefined) signalTree(own.pid, "SIGTERM");
        });
      });
    });
  });
  return {
    server,
    idle: () => (running.size === 0 ? Promise.resolve() : new Promise((resolve) => (whenIdle = [...whenIdle, resolve]))),
    stop: (signal) => {
      for (const child of running) if (child.pid !== undefined) signalTree(child.pid, signal);
    },
  };
}

/** The variables of the shell of an agent that a command of loep reads. */
const FROM_AGENT = ["LOEP_RUN", "LOEP_SESSION"];

function asRequest(given: unknown): Request {
  const { argv, cwd, env } = (given ?? {}) as { argv?: unknown; cwd?: unknown; env?: unknown };
  if (!Array.isArray(argv) || !argv.every((word) => typeof word === "string") || (typeof cwd !== "string" && cwd !== null)) throw new Error("dit is geen commando");
  const kept = Object.entries((env ?? {}) as Record<string, unknown>).filter((pair): pair is [string, string] => FROM_AGENT.includes(pair[0]) && typeof pair[1] === "string");
  return { argv, cwd, env: Object.fromEntries(kept) };
}
