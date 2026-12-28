import { existsSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { ownConfigHome } from "../opencode-config.ts";
import { homeDir, repoRoot, stateDir } from "../paths.ts";
import { realPathOf, within, type Reading, type Role } from "./policy.ts";

/*
 * What an agent may read. A manipulated agent sends what it reads to its model, and an honest one that comes
 * across the outcome of another audit, or the key of a test site, no longer judges what is on the page. So the
 * folders where a person keeps their work are closed as a whole, with the runs of loep and its checkout, and
 * open is what this one agent needs. Of two folders inside each other the deepest counts.
 */

/** What of the checkout an agent needs: the instructions, and loep itself to hand its commands over. Closed stay the test sites with their keys, the tests, the measurements and the history of git. */
const OF_LOEP = [
  ".claude-plugin", "skills", "procedures", "templates", "docs/methode.md", "docs/harnas.md",
  "toolbox/src", "toolbox/data", "toolbox/node_modules", "toolbox/package.json", "toolbox/tsconfig.json", "justfile",
];

/** The sessions that Claude Code and OpenCode keep of the person: conversations about the same sites, also those of an earlier measurement. */
const SESSIONS = [
  ".claude/projects", ".claude/history.jsonl", ".claude/file-history", ".claude/paste-cache", ".claude/plans", ".claude/tasks", ".claude/todos",
  ".codex/sessions", ".codex/history.jsonl", ".local/share/opencode", ".local/state/opencode",
];

/** What of an earlier turn is in the work folder of a site. The transcript goes on over every round of that site. */
const OF_THE_HARNESS = ["transcript.jsonl", "loep.log", "commands"];
const OF_THE_REGIE = [...OF_THE_HARNESS, "uitvoer.log", "vraag.md"];

/** Variables that name a file or a folder an agent needs. */
const NAMED = ["CLAUDE_CONFIG_DIR", "OPENCODE_CONFIG", "OPENCODE_CONFIG_DIR", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "SSL_CERT_DIR", "PLAYWRIGHT_BROWSERS_PATH", "TESSDATA_PREFIX"];

const namesIn = (dir: string): string[] => {
  try {
    return readdirSync(dir);
  } catch {
    // empty: what is not there, or not to be listed, has nothing to open
    return [];
  }
};

/** Where a link leads, or null for what is no link. A folder on the PATH can lie where this person may not look, such as in the home of another. */
function targetOf(path: string): string | null {
  try {
    return readlinkSync(path);
  } catch {
    return null;
  }
}

/** The links on the way to `path`, each with where it leads: a closed folder on Linux is a new one, without them. */
function linksOn(path: string): [string, string][] {
  const found: [string, string][] = [];
  const look = (given: string, left: number): void => {
    let at = "/";
    for (const part of resolve(given).split("/").filter((name) => name !== "")) {
      at = join(at, part);
      const target = targetOf(at);
      if (target === null) continue;
      found.push([at, target]);
      if (left > 0) look(resolve(dirname(at), target), left - 1);
      at = realPathOf(at);
    }
  };
  look(path, 8);
  return found;
}

/** The entries of a home that programs keep their settings in. Those that lead elsewhere, as with a repository of dotfiles, by their real path too. */
function settingsIn(home: string): string[] {
  const names = namesIn(home).filter((name) => name.startsWith("."));
  const own = names.map((name) => join(home, name));
  const deeper = namesIn(join(home, ".config")).map((name) => join(home, ".config", name));
  const linked = [...own, ...deeper].filter((path) => targetOf(path) !== null && existsSync(path));
  return [...own, join(home, "Library"), ...linked];
}

/** The folders of a program: its own, the installation around a `bin`, and the packages next to the one it is in. */
function installedAt(path: string, keepClosed: string[]): string[] {
  const dir = dirname(path);
  const found = [dir];
  if (["bin", "sbin"].includes(basename(dir)) && !keepClosed.some((folder) => within(folder, dirname(dir)))) found.push(dirname(dir));
  const packages = path.indexOf("/node_modules/");
  if (packages !== -1) found.push(path.slice(0, packages + "/node_modules".length));
  return found;
}

/** The files that the configuration of loep for OpenCode points at, such as one with the key of the provider. */
function filesOfConfig(path: string | undefined): string[] {
  if (path === undefined || !existsSync(path)) return [];
  return [...readFileSync(path, "utf8").matchAll(/\{file:([^}]+)\}/g)].map((found) => resolve(dirname(path), found[1]!));
}

/** What an agent may not read of the work folder it stands in: the regie her transcript, and any other agent nothing at all. */
export function closedAtWork(role: Role, cwd: string): string[] {
  if (role === "probe") return [];
  const names = role === "regie" ? OF_THE_HARNESS : [...OF_THE_REGIE, ...namesIn(cwd).filter((name) => name !== ".git")];
  return [...new Set(names)].map((name) => join(cwd, name));
}

export interface ReadingOptions {
  env: NodeJS.ProcessEnv;
  role: Role;
  program: string;
  run: string | null;
  cwd: string;
  /** What the agent writes, which it reads as well. */
  write: string[];
  /** The temporary folder of this start. */
  tmp: string;
}

export function readingOf({ env, role, program, run, cwd, write, tmp }: ReadingOptions): Reading {
  const home = realPathOf(env["HOME"] || homedir());
  const closed = [home, homeDir(), stateDir(), repoRoot, ...SESSIONS.map((name) => join(home, name))];
  // The other rounds of the site, for a run outside the home of loep. Not when somebody put the run in a wide place, with all else in it.
  const around = run === null ? null : dirname(realPathOf(run));
  if (around !== null && ![home, homeDir(), repoRoot, tmpdir()].some((folder) => within(realPathOf(folder), around))) closed.push(around);
  // A folder of its own on Linux. On macOS everybody shares these, and an agent writes and reads in /tmp: only what was there already is closed.
  if (process.platform === "darwin") closed.push(tmpdir(), ...namesIn("/private/tmp").map((name) => join("/private/tmp", name)));

  const needed = [
    ...settingsIn(home),
    ...OF_LOEP.map((name) => join(repoRoot, name)),
    ...(env["PATH"] ?? "").split(delimiter).filter((dir) => dir !== "").flatMap((dir) => installedAt(join(dir, "x"), [home, homeDir(), repoRoot])),
    ...[program, realPathOf(program), process.execPath, realPathOf(process.execPath)].flatMap((path) => installedAt(path, [home, homeDir(), repoRoot])),
    ...NAMED.flatMap((name) => (env[name] ? [env[name]] : [])),
    ...filesOfConfig(env["OPENCODE_CONFIG"]),
    ...(run === null ? [] : [run]),
    ...(role === "probe" ? [ownConfigHome()] : []),
    cwd,
    tmp,
    ...write,
  ];

  // A service can have the root of the disk for its home.
  const roots = [...new Set(closed.map(realPathOf))].filter((path) => dirname(path) !== path);
  const inRoot = (path: string): boolean => roots.some((root) => within(path, root));
  const open = [...new Set(needed.map(realPathOf))].filter((path) => existsSync(path) && inRoot(path) && !roots.includes(path));
  const deepest = (path: string, folders: string[]): number => Math.max(0, ...folders.filter((folder) => within(path, folder)).map((folder) => folder.length));
  // Where something open lies over a link, the link is there already.
  const links = new Map([...needed, homeDir()].flatMap(linksOn).filter(([link]) => deepest(link, roots) > deepest(link, open)));
  return {
    closed: roots,
    open,
    links: [...links],
  };
}
