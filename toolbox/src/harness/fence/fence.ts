import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { IDLE_SESSION_FILE, LOGIN_SESSION_FILE, RUN_SECRETS_FILE } from "../../lib/login.ts";
import { MAIL_PRIVATE } from "../../lib/mailbox.ts";
import { WORK_DIR } from "../../lib/workdir.ts";
import { gateDir } from "../model-gate.ts";
import { userAuthFile } from "../opencode-data.ts";
import { gitCeilings, ownProject } from "../own-project.ts";
import { homeDir, repoRoot, stateDir } from "../paths.ts";
import { closedAtWork, readingOf } from "./reading.ts";
import { AGENT_DIRS, realPathOf, within, type Policy, type Role } from "./policy.ts";

/*
 * The fence around every agent that loep starts (#177, #779). An agent reads text that a site decides and has a
 * shell. What kept it to its task was a sentence in its prompt; behind the fence it is the process that cannot:
 *
 *   network   only the provider of the model, through a proxy of loep. The site is reached through loep alone
 *   writing   only the folders of the run its task writes in, its own data and temporary files
 *   loep      a command of loep runs outside the fence, when policy.ts lets it
 *
 * `fence()` describes the walls and puts a program of loep in front of the agent; `enter.ts` raises them. A fence
 * that cannot be raised stops the start. Only a person can leave it off, with LOEP_AGENT_FENCE=off, and then the
 * log of the run and `loep doctor` say so.
 */

/** Set to `off` by a person: the agents run without a fence. */
export const FENCE_ENV = "LOEP_AGENT_FENCE";
/** The policy of one start, for enter.ts. */
export const POLICY_ENV = "LOEP_FENCE_POLICY";
/** The folder with the `claude` and the `opencode` of loep. */
export const SHIMS = join(import.meta.dirname, "bin");
/** The file that says the agent started behind the fence. */
export const MARK = "aan";

/**
 * Variables that a command of loep needs and an agent does not: the login of the mailbox, the agent for ssh keys,
 * and the folder in which commands put themselves down, which they do outside.
 */
export const OFF_THE_AGENT = ["LOEP_IMAP_USER", "LOEP_IMAP_PASSWORD", "LOEP_IMAP_ADDRESS", "SSH_AUTH_SOCK", "SSH_AGENT_PID", "LOEP_STARTED"];

/**
 * What in a home most often holds a key, a login or a history. The home is closed already (reading.ts); this is a
 * second wall, for a home that cannot be closed as a whole, such as the root of the disk.
 */
const SECRETS = [
  // Keys and logins of programs.
  ".ssh", ".gnupg", ".aws", ".azure", ".kube", ".docker", ".password-store", ".netrc", ".npmrc", ".pypirc", ".git-credentials", ".vault-token",
  ".pgpass", ".my.cnf", ".terraform.d", ".terraformrc", ".cargo/credentials", ".cargo/credentials.toml", ".gem/credentials", ".gradle/gradle.properties",
  ".m2/settings.xml", ".m2/settings-security.xml", ".local/share/keyrings", ".local/share/uv/credentials",
  ".config/gh", ".config/glab-cli", ".config/hub", ".config/gcloud", ".config/doctl", ".config/git/credentials", ".config/op", ".config/rclone", ".config/sops", ".config/containers/auth.json",
  // The agents of the person themselves. Those of loep have a login and a configuration of their own.
  ".claude.json", ".claude/.credentials.json", ".claude/settings.json", ".claude/settings.local.json", ".codex/auth.json", ".codex/config.toml",
  ".config/opencode/opencode.json", ".config/opencode/opencode.jsonc", ".config/opencode/config.json",
  // What the person typed.
  ".bash_history", ".bash_sessions", ".zsh_history", ".zsh_sessions", ".local/share/fish/fish_history", ".python_history", ".node_repl_history", ".psql_history", ".mysql_history", ".sqlite_history",
  // Browsers, mail and messages.
  ".mozilla", ".thunderbird", ".config/google-chrome", ".config/chromium", ".config/BraveSoftware", ".config/microsoft-edge", ".config/vivaldi", ".config/Slack", ".config/Signal", ".config/Claude", ".config/Code",
  "Library/Keychains", "Library/Cookies", "Library/HTTPStorages", "Library/WebKit", "Library/Messages", "Library/Mail", "Library/Safari", "Library/Thunderbird",
  ...["Google/Chrome", "Chromium", "Firefox", "BraveSoftware", "Microsoft Edge", "Arc", "Vivaldi", "Slack", "Signal", "Claude", "Code"].map((name) => `Library/Application Support/${name}`),
];

/**
 * Folders in a home with the files and the apps of the person. An agent has no business there, and on macOS every
 * program that so much as lists one makes the system ask the person for access, in the middle of a run.
 */
const PERSONAL = [
  "Desktop", "Documents", "Downloads", "Movies", "Music", "Pictures", ".Trash",
  "Library/Application Support/AddressBook", "Library/Application Support/com.apple.TCC", "Library/Calendars", "Library/CloudStorage", "Library/Contacts",
  "Library/Containers", "Library/Daemon Containers", "Library/Group Containers", "Library/HomeKit", "Library/Metadata/CoreSpotlight", "Library/Mobile Documents",
  "Library/PersonalizationPortrait", "Library/Photos", "Library/Reminders", "Library/Suggestions",
];

export const fenceIsOff = (env: NodeJS.ProcessEnv = process.env): boolean => env[FENCE_ENV] === "off";

/** How the agents of a start run, in one line for a log. */
export const fenceNl = (env: NodeJS.ProcessEnv = process.env): string =>
  fenceIsOff(env) ? `de grens staat UIT (${FENCE_ENV}=off): de agent kan alles wat de gebruiker kan` : "de agent draait achter de grens: netwerk alleen naar het model, schrijven alleen in de mappen van de taak";

/** Why no agent can start behind the fence on this machine, or null. */
export function fenceProblemNl(env: NodeJS.ProcessEnv = process.env): string | null {
  if (fenceIsOff(env)) return null;
  const off = `Zonder grens draaien kan alleen als je daar zelf voor kiest, met ${FENCE_ENV}=off`;
  if (process.platform === "darwin") return existsSync("/usr/bin/sandbox-exec") ? null : `sandbox-exec ontbreekt, en zonder dat start loep geen agent. ${off}`;
  if (process.platform !== "linux") return `loep kent geen grens voor ${process.platform}. ${off}`;
  try {
    // The namespaces themselves, because a system can have the program and forbid what it does.
    execFileSync("bwrap", ["--ro-bind", "/", "/", "--unshare-user", "--unshare-net", "--unshare-pid", "true"], { env, stdio: ["ignore", "ignore", "pipe"], encoding: "utf8" });
    return null;
  } catch (error) {
    const { code, stderr } = error as { code?: string; stderr?: string };
    if (code === "ENOENT") return `bubblewrap (bwrap) ontbreekt, en zonder dat start loep geen agent. Installeer het, op Debian en Ubuntu met: sudo apt install bubblewrap. ${off}`;
    return `bubblewrap mag op deze machine geen eigen omgeving maken (${(stderr ?? "").trim().split("\n").at(-1) ?? ""}). Op Ubuntu 24.04 en later houdt AppArmor dat tegen; docs/harnas.md zegt wat je dan doet. ${off}`;
  }
}

export interface FenceOptions {
  agent: Policy["agent"];
  model: string;
  role: Role;
  run: string | null;
  cwd: string;
  /** The folder of a recheck in the run, for an agent that works on one: a small run of its own. */
  recheck?: string | undefined;
  /** The folder of a comparison of two rounds, for an agent that makes one. */
  compares?: string | undefined;
  /** The folders of the versions of a site in the run, for an agent that holds sessions on each. */
  versions?: string[] | undefined;
  /** What this agent may not read besides what no agent may, such as the answer to its question. */
  hide?: string[] | undefined;
  /** The site of the run, for the regie: the only origins an inventory may be of. */
  origins?: string[] | undefined;
  /** The evaluation of an earlier audit that the person named, for the regie. */
  previous?: string | null | undefined;
}

export interface Fence {
  env: NodeJS.ProcessEnv;
  /** Whether the agent started behind the fence. False when a start script went past the program of loep. */
  entered: () => boolean;
  /** Remove what the start left on the disk. */
  close: () => void;
}

/** The program of the agent on the PATH, past the one of loep. */
function programOnPath(name: string, env: NodeJS.ProcessEnv): string {
  for (const dir of (env["PATH"] ?? "").split(delimiter)) {
    if (dir !== "" && resolve(dir) !== SHIMS && existsSync(join(dir, name))) return resolve(dir, name);
  }
  throw new Error(`${name} is niet gevonden`);
}

/** The transcript, the log and the brief: OpenCode reads the brief again at every question, so an agent that could write it could change her own rules. */
const LOEP_WRITES = ["transcript.jsonl", "loep.log", "opdracht.md"];

/** What only loep writes inside the folders an agent may write: made here, because what is not there cannot be closed. */
function keptOf(work: string | null): string[] {
  if (work === null) return [];
  // The transcript and the log of the site are in the work folder of the regie, and are what a person reads back.
  for (const name of LOEP_WRITES) writeFileSync(join(work, name), "", { flag: "a", mode: 0o600 });
  mkdirSync(join(work, "commands"), { recursive: true, mode: 0o700 });
  return [...LOEP_WRITES, "commands"].map((name) => join(work, name));
}

const present = (paths: string[]): string[] => paths.filter((path) => existsSync(path)).map(realPathOf);

/** Where Claude Code keeps the settings and instructions that a next session loads: made empty when absent, so an agent cannot leave some for the next site. */
function claudeHome(dir: string): string[] {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const folders = ["agents", "commands", "hooks", "output-styles", "plugins", "rules", "skills"].map((name) => join(dir, name));
  for (const folder of folders) mkdirSync(folder, { recursive: true, mode: 0o700 });
  const files: [string, string][] = [["settings.json", "{}\n"], ["CLAUDE.md", ""]];
  for (const [name, empty] of files) if (!existsSync(join(dir, name))) writeFileSync(join(dir, name), empty, { mode: 0o600 });
  return [...folders, ...files.map(([name]) => join(dir, name))];
}

const entriesOf = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir) : []);

/** Put the fence in front of the agent that starts with `env`. The caller closes it once that process is gone. */
export function fence(env: NodeJS.ProcessEnv, options: FenceOptions): Fence {
  // Here, because every agent passes here, also with the fence off.
  const project = ownProject(options.cwd);
  if (fenceIsOff(process.env)) return { env: { ...env, ...gitCeilings(env, options.run), PWD: options.cwd, [FENCE_ENV]: "off" }, entered: () => true, close: () => {} };
  const program = programOnPath(options.agent, env);
  const home = env["HOME"] || homedir();
  const run = options.run === null ? null : realPathOf(options.run);
  const cwd = realPathOf(options.cwd);
  const state = realPathOf(stateDir());
  // The regie leaves her question and her long output in the work folder of the site. Another agent has no business there.
  const work = options.role === "regie" && within(cwd, state) && cwd !== state ? cwd : null;

  const loginInKeychain = process.platform === "darwin" && options.agent === "claude" && !env["ANTHROPIC_API_KEY"] && !env["ANTHROPIC_AUTH_TOKEN"];

  const write: string[] = [];
  // The regie may write in her work folder, and git runs what a repository says.
  const keep = [...keptOf(work), project];
  if (work !== null) write.push(work);
  if (run !== null && options.role !== "probe") {
    const own = options.recheck !== undefined ? [join(options.recheck, WORK_DIR)] : options.compares !== undefined ? [options.compares] : AGENT_DIRS.map((name) => join(run, name));
    for (const dir of own) mkdirSync(dir, { recursive: true });
    write.push(...own);
  }
  const places = present(write);
  if (options.agent === "claude") {
    const own = env["CLAUDE_CONFIG_DIR"] ?? join(stateDir(), "claude-home");
    keep.push(...claudeHome(own));
    write.push(own);
    // On macOS Claude Code keeps its login in the keychain. A login that it renews and cannot put back is lost.
    if (loginInKeychain) write.push(join(home, "Library/Keychains"));
  } else {
    // The login of the person is a link in the data folder, and OpenCode renews it through that link.
    write.push(...[env["XDG_DATA_HOME"], userAuthFile(env)].filter((path) => path !== undefined));
    // What OpenCode installs is code that the OpenCode of the person runs as well: only while there is no site.
    // Its configuration folder stays closed to it here too. In one it may write in, it first installs the packages
    // for a plugin, which the plugin of loep does not use, and the question before a run waited for that until its limit.
    if (options.role === "probe") {
      const cache = join(env["XDG_CACHE_HOME"] || join(home, ".cache"), "opencode");
      mkdirSync(cache, { recursive: true });
      write.push(cache);
    }
  }
  const box = realPathOf(mkdtempSync(join(tmpdir(), "loep-grens-")));
  mkdirSync(join(box, "io"), { mode: 0o700 });
  mkdirSync(join(box, "tmp"), { mode: 0o700 });
  const reading = readingOf({ env, agent: options.agent, role: options.role, program, run: options.run, cwd: options.cwd, write: present(write), tmp: join(box, "tmp") });
  // An agent can need something in one of these, such as a program the desktop app of Claude brought or a key its configuration names. The rest of that place is closed all the same.
  const needsIt = (secret: string): boolean => reading.open.some((path) => within(path, secret)) || write.some((dir) => within(secret, realPathOf(dir)));
  const hide = [
    ...SECRETS.map((name) => join(home, name)).filter((path) => !needsIt(realPathOf(path))),
    ...entriesOf(home).filter((name) => /^\.env(\b|$)/.test(name)).map((name) => join(home, name)),
    join(homeDir(), "secrets"),
    ...(within(cwd, state) ? closedAtWork(options.role, cwd) : []),
    // Of the keychains an agent only needs the one with its login, not those of the other programs next to it.
    ...(loginInKeychain ? entriesOf(join(home, "Library/Keychains")).filter((name) => !/^(login\.keychain|\.fl)/.test(name)).map((name) => join(home, "Library/Keychains", name)) : []),
    // The token with which the request gate knows a route of loep.
    gateDir(env),
    ...(run === null ? [] : [run, ...(options.versions ?? [])]).flatMap((dir) => [LOGIN_SESSION_FILE, IDLE_SESSION_FILE, RUN_SECRETS_FILE, MAIL_PRIVATE].map((name) => join(dir, name))),
    ...(options.hide ?? []),
  ];

  // Loep, the runs or the agent itself can be in one of these, such as a checkout in Documents. That one then stays open.
  const used = [repoRoot, homeDir(), cwd, program, process.execPath, ...(run === null ? [] : [run])].flatMap((path) => [path, realPathOf(path)]);
  const personal = PERSONAL.map((name) => join(realPathOf(home), name)).filter((folder) => !used.some((path) => within(path, folder)));

  const policy: Policy = {
    agent: options.agent,
    program,
    model: options.model,
    role: options.role,
    run,
    cwd,
    box,
    write: present(write),
    places,
    keep: present(keep),
    versions: (options.versions ?? []).map(realPathOf),
    // Also what is not there yet: on macOS a rule for a path holds for what comes to be there.
    hide: hide.map(realPathOf),
    personal,
    ...reading,
    origins: (options.origins ?? []).map((address) => new URL(address).origin),
    previous: options.previous ? realPathOf(dirname(options.previous)) : null,
  };
  return {
    // OpenCode takes PWD for the folder it works in, and indexes it. Without this it is the folder loep was started from.
    env: { ...env, ...gitCeilings(env, options.run), PWD: options.cwd, PATH: `${SHIMS}${delimiter}${env["PATH"] ?? ""}`, [POLICY_ENV]: JSON.stringify(policy) },
    entered: () => existsSync(join(box, MARK)),
    close: () => rmSync(box, { recursive: true, force: true }),
  };
}

/** What `probe.ts` says of a start script that went past the fence. */
export const PAST_FENCE_NL = "het startscript start de agent met een volledig pad of met een eigen PATH, en dan staat de grens niet om de agent. Laat het script de agent bij naam starten, zoals exec opencode \"$@\", en geef geen command op dat de agent zelf is";
