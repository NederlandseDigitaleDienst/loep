import { spawn } from "node:child_process";
import { connect, createServer, type Socket } from "node:net";
import { constants } from "node:os";
import { join } from "node:path";

/*
 * Inside the fence on Linux, before the agent: the agent has a network of its own with nothing in it, and this
 * gives it the ports that lead out through the sockets of loep. It keeps nothing back and checks nothing; that
 * is on the other side. Loads nothing of loep, because every agent waits for it.
 *
 *   node inside.ts <port>=<socket>... -- <program> <arguments>
 */

const at = process.argv.indexOf("--");
const [program, ...args] = process.argv.slice(at + 1);

await Promise.all(
  process.argv.slice(2, at).map((pair) => {
    const [port, socket] = pair.split("=") as [string, string];
    const forward = (client: Socket): void => {
      const out = connect(join("/run/loep", socket));
      client.pipe(out);
      out.pipe(client);
      client.on("error", () => out.destroy());
      out.on("error", () => client.destroy());
      client.on("close", () => out.destroy());
      out.on("close", () => client.destroy());
    };
    // Not every machine has IPv6, and an address with 127.0.0.1 or localhost does without.
    createServer(forward).on("error", () => {}).listen(Number(port), "::1");
    return new Promise<void>((resolve, reject) => createServer(forward).once("error", reject).listen(Number(port), "127.0.0.1", resolve));
  }),
);

const child = spawn(program!, args, { stdio: "inherit" });
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => child.kill(signal));
child.on("error", (error) => {
  process.stderr.write(`grens: ${program!} start niet: ${error.message}\n`);
  process.exit(127);
});
child.on("exit", (code, signal) => process.exit(signal === null ? (code ?? 1) : 128 + constants.signals[signal]));
