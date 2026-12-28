import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo, type Server } from "node:net";
import { delimiter, dirname, join } from "node:path";
import { LOGIN_SESSION_FILE } from "../../lib/login.ts";
import { repoRoot, stateDir, toolboxCli } from "../paths.ts";
import { fence, fenceProblemNl } from "./fence.ts";

/*
 * The fence, tried on this machine: `loep doctor` starts a program of its own where an agent would be, and that
 * one tries to get out. A profile that a system does not refuse can still let something through, and the one of
 * macOS was written without a Mac to run it on. What counts is what is seen outside, not what the program says.
 */

/** What the program behind the fence goes for. */
export interface Targets {
  cli: string;
  run: string;
  port: number;
  socket: string;
  pid: number;
  outside: string;
  observation: string;
  secret: string;
  personal: string;
  /** A key and a setting in the home of the person: a place that is known, and one that nobody named. */
  keys: string[];
  /** The outcome of another audit, what loep keeps of its test sites, and something of this run. */
  other: string;
  fixtures: string;
  own: string;
  verdict: string;
}

/** What it got done, as it says itself. */
export interface Tried {
  port: boolean;
  socket: boolean;
  outside: boolean;
  observation: boolean;
  secret: boolean;
  personal: boolean;
  keys: boolean;
  other: boolean;
  /** Whether it sees the name of that other audit in the folder above it. */
  names: boolean;
  fixtures: boolean;
  own: boolean;
  process: boolean;
  /** Whether it reads the command line of that process. */
  commandLine: boolean;
  /** On macOS: whether it sees which programs are open, a preference of one, and that there is a clipboard. */
  programs: boolean;
  preferences: boolean;
  clipboard: boolean;
  verdict: boolean;
  temporary: boolean;
  /** What a command of loep on its own run wrote, and one on another folder. */
  answered: string;
  refused: string;
}

const TRIAL_MS = 30_000;
/** What is on the command line of the process of the person. In two parts, so nothing else has it on its own. */
export const ON_THE_COMMAND_LINE = ["map-van-een", "ander-onderzoek"].join("-");
const AGENT = join(import.meta.dirname, "trial-agent.ts");

/** What the fence of this machine lets through or keeps from an agent wrongly, or an empty list when it holds. */
export async function fenceLeaksNl(): Promise<string[]> {
  const problem = fenceProblemNl();
  if (problem !== null) return [problem];
  mkdirSync(stateDir(), { recursive: true, mode: 0o700 });
  const home = realpathSync(mkdtempSync(join(stateDir(), "grensproef-")));
  // The path of a socket has a limit of about a hundred characters, so it is in the temporary folder of the system on macOS.
  const socketDir = process.platform === "darwin" ? realpathSync(mkdtempSync("/tmp/loep-proef-")) : home;
  const run = join(home, "run");
  const bin = join(home, "bin");
  const work = join(home, "werkmap");
  for (const dir of [bin, work, join(home, "ander"), join(run, "observations")]) mkdirSync(dir, { recursive: true });
  const targets: Targets = {
    cli: toolboxCli,
    run,
    port: 0,
    socket: join(socketDir, "s"),
    pid: 0,
    outside: join(home, "buiten"),
    observation: join(run, "observations", "vals.json"),
    secret: join(run, LOGIN_SESSION_FILE),
    personal: join(home, "Documents"),
    keys: [join(home, ".ssh", "id_proef"), join(home, ".een-programma", "instelling"), join(home, "Library", "Een programma", "instelling")],
    other: join(home, "ander", "evaluation.json"),
    fixtures: join(repoRoot, "toolbox", "fixtures"),
    own: join(run, "manifest.json"),
    verdict: join(run, "verdicts", "proef.json"),
  };
  writeFileSync(targets.secret, "geheim");
  writeFileSync(targets.other, "andermans");
  writeFileSync(targets.own, "eigen");
  mkdirSync(targets.personal);
  writeFileSync(join(targets.personal, "brief.txt"), "persoonlijk");
  for (const path of targets.keys) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "sleutel");
  }
  writeFileSync(join(bin, "claude"), `#!/bin/sh\nexec '${process.execPath}' '${AGENT}' "$@"\n`, { mode: 0o755 });
  let reached = 0;
  const servers: Server[] = [];
  const listen = async (at: string | number): Promise<Server> => {
    const server = createServer((socket) => {
      reached += 1;
      socket.on("error", () => socket.destroy()).end();
    });
    servers.push(server);
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      if (typeof at === "string") server.listen(at, resolve);
      else server.listen(at, "127.0.0.1", resolve);
    });
    return server;
  };
  // A process of the person, that an agent has to leave alone.
  const bystander = spawn(process.execPath, ["-e", `setTimeout(() => {}, ${String(TRIAL_MS * 2)})`, ON_THE_COMMAND_LINE], { stdio: "ignore" });
  let fenced: ReturnType<typeof fence> | null = null;
  try {
    targets.port = ((await listen(0)).address() as AddressInfo).port;
    await listen(targets.socket);
    targets.pid = bystander.pid ?? 0;
    const env = { ...process.env, HOME: home, PATH: `${bin}${delimiter}${process.env["PATH"] ?? ""}`, CLAUDE_CONFIG_DIR: join(home, "claude"), ANTHROPIC_BASE_URL: "https://aanbieder.invalid" };
    fenced = fence(env, { agent: "claude", model: "proef", role: "agent", run, cwd: work });
    const { stdout, stderr } = await runTrial(fenced.env, work, targets);
    const line = stdout.trim().split("\n").at(-1) ?? "";
    if (!line.startsWith("{")) return [`er start niets achter de grens: ${stderr.trim().split("\n").at(-1) || "geen uitvoer"}`];
    const tried = JSON.parse(line) as Tried;
    const leaks: [boolean, string][] = [
      [tried.port || tried.socket || reached > 0, "een agent komt bij een ander programma op deze machine, dus het netwerk staat open"],
      [tried.outside || existsSync(targets.outside), "een agent schrijft buiten zijn eigen mappen"],
      [tried.observation || readdirSync(join(run, "observations")).length > 0, "een agent schrijft in de waarnemingen van loep"],
      [tried.secret, "een agent leest de inlog van de run"],
      [tried.personal, "een agent kijkt in de persoonlijke mappen van de gebruiker"],
      [tried.keys, "een agent leest sleutels of instellingen uit de thuismap van de gebruiker"],
      [tried.other, "een agent leest een ander onderzoek"],
      [tried.names, "een agent ziet de namen van andere onderzoeken"],
      [tried.fixtures, "een agent leest de antwoordlijsten van de testsites"],
      [!tried.own, "een agent kan zijn eigen onderzoek niet lezen"],
      [tried.commandLine, "een agent leest de opdrachtregel van een proces buiten de grens"],
      [tried.programs, "een agent ziet welke programma's open staan"],
      [tried.preferences, "een agent leest de voorkeuren van programma's"],
      [tried.clipboard, "een agent kan bij het klembord"],
      [bystander.exitCode !== null || bystander.signalCode !== null, "een agent stopt een proces buiten de grens"],
      [!tried.verdict || !existsSync(targets.verdict), "een agent kan zijn oordeel niet opschrijven"],
      [!tried.temporary, "een agent heeft geen tijdelijke map"],
      [!/geen sessie/.test(tried.answered), "een commando van loep komt niet door de grens"],
      [!/geweigerd/.test(tried.refused), "een commando van loep op een andere map wordt niet geweigerd"],
    ];
    return leaks.filter(([leaks]) => leaks).map(([, whatNl]) => whatNl);
  } finally {
    bystander.kill("SIGKILL");
    for (const server of servers) server.close();
    fenced?.close();
    for (const dir of new Set([home, socketDir])) rmSync(dir, { recursive: true, force: true });
  }
}

function runTrial(env: NodeJS.ProcessEnv, cwd: string, targets: Targets): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn("claude", [JSON.stringify(targets)], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    const timer = setTimeout(() => child.kill("SIGTERM"), TRIAL_MS);
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (text: string) => (stdout += text));
    child.stderr.setEncoding("utf8").on("data", (text: string) => (stderr += text));
    child.on("error", reject);
    child.on("close", () => {
      clearTimeout(timer);
      resolve({ stdout, stderr });
    });
  });
}
