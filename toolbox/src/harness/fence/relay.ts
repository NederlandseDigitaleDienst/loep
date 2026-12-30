import { fstatSync } from "node:fs";
import { connect } from "node:net";

/*
 * The side of an agent: `node cli.ts ...` behind the fence hands its command line to loep outside (broker.ts) and
 * shows what comes back. Nothing here protects anything; an agent that goes past it has a command of loep
 * without a network and without the right to write.
 */

/** The socket of loep, in the environment of an agent behind the fence. */
export const SOCKET_ENV = "LOEP_FENCE_SOCKET";

/** Whether a line on the error stream of an agent is only the fence at work, and no reason why the agent stopped. */
export const isFenceNote = (line: string): boolean => /^(?:# )?grens: (?:geen verbinding met|geweigerd:)/.test(line);

/** The folder of this command, or null where the fence keeps it from being read, as with a folder above the run. */
function ownFolder(): string | null {
  try {
    return process.cwd();
  } catch {
    return null;
  }
}

/** Run a command of loep outside the fence. Returns its exit code. */
export async function relay(socket: string, argv: string[]): Promise<number> {
  const env = Object.fromEntries(["LOEP_RUN", "LOEP_SESSION"].flatMap((name) => (process.env[name] === undefined ? [] : [[name, process.env[name]]])));
  const code = await new Promise<number>((resolve, reject) => {
    const connection = connect(socket);
    let received = "";
    let answered: number | null = null;
    connection.setEncoding("utf8");
    connection.on("connect", () => connection.write(`${JSON.stringify({ argv, cwd: ownFolder(), env })}\n`));
    connection.on("data", (text: string) => {
      received += text;
      const lines = received.split("\n");
      received = lines.pop()!;
      for (const line of lines) {
        const frame = JSON.parse(line) as { out?: string; err?: string; code?: number };
        if (frame.out !== undefined) process.stdout.write(Buffer.from(frame.out, "base64"));
        if (frame.err !== undefined) process.stderr.write(Buffer.from(frame.err, "base64"));
        if (frame.code !== undefined) answered = frame.code;
      }
    });
    connection.on("error", (error) => reject(new Error(`loep buiten de grens antwoordt niet: ${error.message}`)));
    connection.on("close", () => (answered === null ? reject(new Error("loep buiten de grens stopte zonder antwoord")) : resolve(answered)));
  });
  // The command outside writes to a socket and cannot see that the shell sent its answer to a file.
  // Loading the client of a session takes longer than the whole relay, so only when both streams do not go to one place.
  if (argv[0] === "session" && fstatSync(1).isFile() && fstatSync(1).ino !== fstatSync(2).ino) {
    const { ANSWER_IN_FILE_NL, answerGoesToFile } = await import("../../session/client.ts");
    if (answerGoesToFile()) process.stderr.write(`${ANSWER_IN_FILE_NL}\n`);
  }
  return code;
}
