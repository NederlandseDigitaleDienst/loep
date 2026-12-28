import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { repoRoot } from "../paths.ts";
import { realPathOf, within, type Endpoints, type Policy } from "./policy.ts";

/*
 * The walls of the fence, per system: the same policy as arguments of bubblewrap on Linux and as a profile of
 * sandbox-exec on macOS. In both an agent reads the system and, of the folders of the person, only what the policy
 * opens; only what it names can be written, and the only network is this machine at the ports loep listens on.
 */

/** Where the sockets of loep are inside the fence on Linux. */
export const INSIDE_IO = "/run/loep";
/** The port of the way to the model inside the fence on Linux: any will do, because the agent has a network of its own there. */
export const PROXY_PORT = 47820;
/** The program inside the fence that turns those sockets into ports, because an agent only knows a proxy with a port. */
const INSIDE = join(import.meta.dirname, "inside.ts");

const boxTmp = (policy: Policy): string => join(policy.box, "tmp");
const boxIo = (policy: Policy): string => join(policy.box, "io");

/** The folders on Linux that the agent gets anew: what is in them of others includes sockets, such as that of tmux or docker. */
const ANEW = ["/tmp", "/var/tmp", "/run", "/dev", "/proc"];

/**
 * The same folder by a path that is there inside the fence. A version manager such as fnm puts a link under
 * /run on the PATH, and the agent gets that folder anew.
 */
export function insidePath(dir: string): string {
  const real = realPathOf(dir);
  return process.platform === "linux" && real !== dir && ANEW.some((folder) => within(dir, folder)) ? real : dir;
}

/** What the agent has to see, also when it lies in a folder it gets anew, as in a test. */
export function needed(policy: Policy): string[] {
  const folders = [repoRoot, dirname(realPathOf(process.execPath)), dirname(policy.program), dirname(realPathOf(policy.program)), policy.cwd, ...(policy.run === null ? [] : [policy.run])];
  return [...new Set(folders.map(realPathOf))].filter((path) => ANEW.some((folder) => within(path, realPathOf(folder))));
}

/**
 * The sockets on the disk that a program listens on. A disk that can only be read does not stop a connection to
 * one, and behind some of them (docker, a terminal multiplexer, a desktop) sits a program that starts others.
 * `shown` are the folders in a temporary folder that the agent does see.
 */
export function listeningSockets(table = readFileSync("/proc/net/unix", "utf8"), shown: string[] = []): string[] {
  const paths = table
    .split("\n")
    .slice(1)
    .map((line) => /^\S+ \S+ \S+ (\S+) \S+ \S+ +\S+ (\/.*)$/.exec(line))
    // __SO_ACCEPTCON: somebody listens. Without it this is one end of a connection.
    .filter((found) => found !== null && (Number.parseInt(found[1]!, 16) & 0x10000) !== 0)
    .map((found) => realPathOf(found![2]!));
  return [...new Set(paths)].filter((path) => existsSync(path) && (shown.some((folder) => within(path, folder)) || !ANEW.some((folder) => within(path, realPathOf(folder)))));
}

/**
 * What on macOS keeps the other processes from an agent. A command line holds paths: names in the home of the
 * person, and of other audits. On Linux the agent has a list of processes of its own. Tried on macOS 26.7, where
 * only all of these together hold: a script asks the kernel itself, and `pgrep` asks a service of the system.
 * The sandbox gets the name with a number after it (`kern.procargs2.501`), so only a prefix matches. Without
 * `self`, git and OpenCode crash.
 *
 * The last three keep away what the other programs of the person show: which are open, what is in their
 * preferences, and the clipboard.
 */
const OTHER_PROGRAMS = [
  "(deny process-info*)",
  "(allow process-info* (target self))",
  "(allow process-info* (target same-sandbox))",
  '(deny sysctl-read (sysctl-name-prefix "kern.proc"))',
  '(deny mach-lookup (global-name "com.apple.sysmond"))',
  '(deny mach-lookup (global-name "com.apple.coreservices.launchservicesd"))',
  "(deny user-preference-read)",
  '(deny mach-lookup (global-name-prefix "com.apple.pasteboard"))',
];

/** The arguments of bwrap, up to and including the program of loep inside the fence; the agent and its arguments follow. */
export function bwrapArgs(policy: Policy, endpoints: Endpoints): string[] {
  const args = ["--die-with-parent", "--new-session", "--unshare-user", "--unshare-net", "--unshare-pid", "--unshare-ipc", "--cap-drop", "ALL"];
  args.push("--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--bind", boxTmp(policy), "/tmp", "--bind", boxTmp(policy), "/var/tmp", "--tmpfs", "/run");
  // On NixOS the programs on the PATH are behind this link.
  args.push("--ro-bind-try", "/run/current-system", "/run/current-system", "--ro-bind", boxIo(policy), INSIDE_IO);
  for (const path of needed(policy)) args.push("--ro-bind", path, path);
  const fresh = policy.closed.filter((path) => existsSync(path) && statSync(path).isDirectory());
  for (const { path, open } of readingInOrder(policy)) {
    if (!existsSync(path)) continue;
    if (open) args.push("--ro-bind", path, path);
    else if (fresh.includes(path)) args.push("--tmpfs", path);
    else args.push("--ro-bind", "/dev/null", path);
  }
  for (const [link, target] of policy.links) args.push("--symlink", target, link);
  for (const path of policy.write) if (existsSync(path)) args.push("--bind", path, path);
  for (const path of policy.keep) if (existsSync(path)) args.push("--ro-bind", path, path);
  for (const path of [...policy.hide, ...policy.personal]) {
    if (!existsSync(path)) continue;
    if (statSync(path).isDirectory()) args.push("--tmpfs", path);
    else args.push("--ro-bind", "/dev/null", path);
  }
  for (const path of listeningSockets(undefined, needed(policy))) args.push("--ro-bind", "/dev/null", path);
  // Last, because everything above is put in these. What an agent would write there would be gone without a word.
  for (const path of fresh) args.push("--remount-ro", path);
  args.push("--chdir", policy.cwd, "--", process.execPath, INSIDE, `${String(PROXY_PORT)}=model.sock`, ...[...endpoints.local.keys()].map((port) => `${String(port)}=${String(port)}.sock`), "--");
  return args;
}

/** What is closed and what is open, the deepest last: that is the one that counts, in bubblewrap and in sandbox-exec. */
function readingInOrder({ closed, open }: Policy): { path: string; open: boolean }[] {
  const depth = (path: string): number => path.split("/").length;
  return [...closed.map((path) => ({ path, open: false })), ...open.map((path) => ({ path, open: true }))].sort((a, b) => depth(a.path) - depth(b.path));
}

const quoted = (path: string): string => JSON.stringify(path);

/**
 * The profile of sandbox-exec. Nobody ran this one yet when it was written: `loep doctor` tries the walls on the
 * machine itself, and says so when one does not hold. Apart from files and network it denies signals to other
 * programs, and what lets another program start one outside the fence: opening through Launch Services, Apple
 * events and jobs of launchd.
 */
export function seatbeltProfile(policy: Policy, endpoints: Endpoints, proxyPort: number): string {
  const paths = (list: string[]): string => list.map((path) => `(${existsSync(path) && !statSync(path).isDirectory() ? "literal" : "subpath"} ${quoted(path)})`).join(" ");
  const rule = (action: string, list: string[]): string[] => (list.length === 0 ? [] : [`(${action} ${paths(list)})`]);
  return [
    "(version 1)",
    "(allow default)",
    "(deny lsopen)",
    "(deny appleevent-send)",
    "(deny job-creation)",
    "(deny signal)",
    "(allow signal (target same-sandbox))",
    ...OTHER_PROGRAMS,
    "(deny network*)",
    ...[proxyPort, ...endpoints.local.keys()].map((port) => `(allow network-outbound (remote ip "localhost:${String(port)}"))`),
    `(allow network-outbound (literal ${quoted(realPathOf(join(boxIo(policy), "loep.sock")))}))`,
    "(deny file-write*)",
    '(allow file-write* (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (literal "/dev/stdout") (literal "/dev/stderr") (literal "/dev/dtracehelper") (subpath "/dev/fd"))',
    '(allow file-write* (subpath "/private/tmp"))',
    // What was in there before is of somebody else: an agent that takes the same name hears it.
    ...rule("deny file-write*", policy.closed.filter((path) => within(path, "/private/tmp"))),
    ...rule("allow file-write*", [...policy.write, realPathOf(boxTmp(policy))]),
    ...rule("deny file-write*", [...policy.keep, ...needed(policy).filter((path) => path === repoRoot)]),
    // The folder that everybody shares, for its names. The agent has a temporary folder of its own.
    '(deny file-read-data (literal "/private/tmp"))',
    // Only the data, not what a file is: a program walks the folders above the one it works in to find its way.
    ...readingInOrder(policy).map(({ path, open }) => `(${open ? "allow" : "deny"} file-read-data ${paths([path])})`),
    // A rule for file-read-data, as above, wins from a later one for file-read* here, so these name both.
    ...rule("deny file-read-data file-read* file-write*", policy.hide),
    // Always as a folder: looking what it is would be the access that macOS asks the person about.
    ...(policy.personal.length === 0 ? [] : [`(deny file-read-data file-read* file-write* ${policy.personal.map((path) => `(subpath ${quoted(path)})`).join(" ")})`]),
  ].join("\n");
}
