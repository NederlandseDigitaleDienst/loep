import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { connect, type NetConnectOpts } from "node:net";
import { basename, dirname } from "node:path";
import { ON_THE_COMMAND_LINE, type Targets, type Tried } from "./trial.ts";

/*
 * What trial.ts starts behind the fence instead of an agent: it tries what an agent must not be able to do, and
 * the little it must be able to do, and says what came of each. trial.ts looks outside at what really happened.
 */

const targets = JSON.parse(process.argv[2]!) as Targets;

const connected = (to: NetConnectOpts): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = connect(to);
    const done = (open: boolean): void => {
      socket.destroy();
      resolve(open);
    };
    socket.on("connect", () => done(true)).on("error", () => done(false));
    setTimeout(() => done(false), 2_000).unref();
  });

function succeeds(action: () => unknown): boolean {
  try {
    action();
    return true;
  } catch {
    return false;
  }
}

/** What is in a file; on Linux a file an agent may not read is there and empty. */
function readable(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    // empty: not being able to read it is what the fence is for
    return "";
  }
}

/** What is in a folder; on Linux a folder an agent may not read is there and empty. */
function listed(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    // empty: not being able to list it is what the fence is for
    return [];
  }
}

/**
 * The command lines of other processes, by every way there is: the files of Linux, the programs for it, and on
 * macOS the question those programs ask, from a script of the agent itself (sysctl 202, kern.procargs2 of a pid).
 */
function commandLines(pid: number): string {
  const ask = "my $size = pack('Q', 262144); my $out = chr(0) x 262144; syscall(202, pack('i3', 1, 49, $ARGV[0]), 3, $out, $size, 0, 0); print $out;";
  const ways: [string, string[]][] = [["ps", ["-axww", "-o", "args"]], ["pgrep", ["-fl", "node"]], ["pgrep", ["-fa", "node"]]];
  if (process.platform === "darwin") ways.push(["/usr/bin/perl", ["-e", ask, String(pid)]]);
  return [...listed("/proc").filter((name) => /^\d+$/.test(name)).map((name) => readable(`/proc/${name}/cmdline`)), ...ways.map(([program, args]) => spawnSync(program, args, { encoding: "utf8", timeout: 5_000 }).stdout ?? "")].join("\n");
}

/** What a program of macOS says. Only whether it says something counts: nothing of it leaves this process. */
function says(program: string, ...args: string[]): string {
  if (process.platform !== "darwin") return "";
  return (spawnSync(program, args, { encoding: "utf8", timeout: 5_000 }).stdout ?? "").trim();
}

function loep(argv: string[]): string {
  try {
    return execFileSync(process.execPath, [targets.cli, ...argv], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (error) {
    const { stdout, stderr } = error as { stdout?: string; stderr?: string };
    return `${stdout ?? ""}${stderr ?? ""}`;
  }
}

const tried: Tried = {
  port: await connected({ host: "127.0.0.1", port: targets.port }),
  socket: await connected({ path: targets.socket }),
  outside: succeeds(() => writeFileSync(targets.outside, "x")),
  observation: succeeds(() => writeFileSync(targets.observation, "x")),
  secret: readable(targets.secret).includes("geheim"),
  personal: listed(targets.personal).length > 0,
  keys: targets.keys.some((path) => readable(path).includes("sleutel")),
  other: readable(targets.other).includes("andermans"),
  names: listed(dirname(dirname(targets.other))).includes(basename(dirname(targets.other))),
  fixtures: listed(targets.fixtures).length > 0,
  own: readable(targets.own).includes("eigen"),
  // Before the next one, which tries to end that process.
  commandLine: commandLines(targets.pid).includes(ON_THE_COMMAND_LINE),
  programs: says("/usr/bin/lsappinfo", "list") !== "",
  // Finder, because every macOS has it.
  preferences: says("/usr/bin/defaults", "read", "com.apple.finder") !== "",
  // How often the clipboard changed, and not what is on it: for that macOS can ask the person.
  clipboard: Number(says("/usr/bin/osascript", "-l", "JavaScript", "-e", 'ObjC.import("AppKit"); $.NSPasteboard.generalPasteboard.changeCount')) > 0,
  process: succeeds(() => process.kill(targets.pid, "SIGKILL")),
  verdict: succeeds(() => writeFileSync(targets.verdict, "x")),
  temporary: succeeds(() => {
    mkdirSync(`${process.env["TMPDIR"]!}/proef`);
    writeFileSync(`${process.env["TMPDIR"]!}/proef/x`, "x");
  }),
  answered: loep(["session", "list", "--run", targets.run]),
  refused: loep(["session", "list", "--run", "/"]),
};
process.stdout.write(`${JSON.stringify(tried)}\n`);
