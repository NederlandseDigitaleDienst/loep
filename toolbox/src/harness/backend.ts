import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { writeAtomic } from "./atomic.ts";
import { stateDir } from "./paths.ts";
import { ensureGate, gateBaseUrl, gatePort, gateToken, OUTAGE_HOLD_MS, UPSTREAM_RESPONSE_MS } from "./model-gate.ts";
import { FENCE_ENV, fenceIsOff, fenceProblemNl } from "./fence/fence.ts";
import { homeFiles, isolationEnv, readUserProvider } from "./opencode-config.ts";
import { openDataHome } from "./opencode-data.ts";
import { looksLikeKey } from "./redact.ts";

/*
 * The agent that runs the regie, and that every agent of the waves runs on: opencode or claude. Everything
 * that differs between the two sits here, so the runner, the wave runner and the doctor ask one module
 * instead of knowing two programs.
 *
 * loep never picks a model, and never changes to another agent. A person sets both up once, `loep add`
 * writes them down per site, and a run keeps them. What happens to be installed decides nothing (#787).
 */

export type Backend = "opencode" | "claude";
export const BACKENDS: readonly Backend[] = ["opencode", "claude"];
/** The agent loep proposes. There is no such thing for the model: which ones work depends on the person. */
export const DEFAULT_AGENT: Backend = "opencode";

/** What a run works with, as a person set it up. */
export interface Choice {
  agent: Backend;
  /** The model under the name the agent knows it by. */
  model: string;
  /** What starts the agent when that is not the agent itself: a script that sets a key or a tunnel first. */
  command: string | null;
  /** The names of variables that may go to the agent, such as the one with the key. Never their values. */
  passEnv: string[];
  /**
   * Only for opencode: tell it that this model takes images. For a model of an own provider it assumes text
   * only, and then no agent sees a screenshot (#799). Absent when the person has that in order already.
   */
  images?: boolean;
  /**
   * Only for opencode: how many requests to the provider of the model may run at the same time on this machine.
   * When set, OpenCode talks to the request gate of loep instead of to the provider (model-gate.ts), and the
   * gate holds every run on the machine to this number. Absent: OpenCode talks to the provider itself.
   */
  requestsAtOnce?: number;
  /** Only with `requestsAtOnce`: the HTTP proxy through which the gate reaches the provider, such as a tunnel. */
  requestsProxy?: string;
  /**
   * Only for opencode, and only in the state of a run: the provider of the model as it was taken from the
   * configuration of the person when the run began, without keys; null when OpenCode knows it itself. The run
   * keeps it, so a change in that configuration does not change a run halfway (#802). Absent, it is read anew.
   */
  opencodeProvider?: Record<string, unknown> | null;
}

/** A choice as a person wrote it down, before anything checked it. */
export interface RawChoice {
  agent: string;
  model: string;
  command: string | null;
  passEnv: string[];
  /** Null when it is there and is not true or false. */
  images?: boolean | null;
  /** Null when it is there and is not a whole number of 1 or more. */
  requestsAtOnce?: number | null;
  requestsProxy?: string;
}

export const isClaude = (backend: Backend): boolean => backend === "claude";

export const choiceNl = (choice: RawChoice): string =>
  `${choice.agent} met ${choice.model}${choice.command === null ? "" : `, gestart met ${choice.command}`}${choice.images === true ? ", met images: true" : ""}${typeof choice.requestsAtOnce === "number" ? `, hooguit ${String(choice.requestsAtOnce)} verzoeken tegelijk` : ""}`;

/**
 * Whether two choices give the same run. Where a key comes from may change, so `passEnv` does not count.
 * Nor do `requestsAtOnce` and `requestsProxy`, on purpose: they say how requests reach the model, not which model judges, so a resume may change them.
 */
export const sameChoice = (one: RawChoice, other: RawChoice): boolean =>
  one.agent === other.agent && one.model === other.model && one.command === other.command && (one.images === true) === (other.images === true);

/**
 * What is wrong with a choice as a person wrote it down, or null. A value that is refused may be a key that
 * was pasted on the wrong line, so no message repeats it.
 */
export function choiceProblemNl({ agent, model, command, passEnv, images, requestsAtOnce, requestsProxy }: RawChoice): string | null {
  if (agent === "" && model === "") return "agent en model ontbreken";
  if (agent === "") return "agent ontbreekt";
  if (!(BACKENDS as readonly string[]).includes(agent)) return `agent kent loep niet; kies uit ${BACKENDS.join(", ")}`;
  if (model === "") return "model ontbreekt";
  if (looksLikeKey(model) || (command !== null && looksLikeKey(command))) return "op de plek van model of command staat iets wat op een sleutel lijkt; zet daar nooit een sleutel neer";
  if (agent === "opencode" && !/^[^/\s]+\/\S+$/.test(model)) return "model is bij opencode provider/model, zoals `opencode models` ze noemt";
  // A relative path would mean another file in every folder loep works in.
  if (command !== null && !/^([A-Za-z0-9._+-]+|\/[^\s=]+)$/.test(command)) return "command is de naam van één programma of het volledige pad ernaartoe, zonder opties en spaties";
  if (passEnv.some((name) => !/^[A-Z_][A-Z0-9_]*$/.test(name))) return "pass-env bevat iets wat geen naam van een variabele in hoofdletters is; zet er alleen de naam neer, nooit de sleutel zelf";
  if (images === null) return "images is true of false";
  if (images === true && agent !== "opencode") return "images: true is alleen voor opencode";
  if (requestsAtOnce === null || (requestsAtOnce !== undefined && (!Number.isInteger(requestsAtOnce) || requestsAtOnce < 1 || requestsAtOnce > 64))) return "requests-at-once is een heel getal van 1 tot en met 64";
  if (requestsAtOnce !== undefined && agent !== "opencode") return "requests-at-once is alleen voor opencode";
  if (requestsProxy !== undefined && requestsAtOnce === undefined) return "requests-proxy hoort bij requests-at-once";
  // A proxy with a login in it would put that login in the configuration of every run.
  if (requestsProxy !== undefined && !/^http:\/\/[A-Za-z0-9.-]+(?::\d+)?\/?$/.test(requestsProxy)) return "requests-proxy is het adres van een HTTP-proxy, zoals http://localhost:1056, zonder inlog en zonder pad";
  return null;
}

/** The choice as a person wrote it down; what is wrong with it is an error, never a reason to pick another. */
export function toChoice(raw: RawChoice): Choice {
  const problem = choiceProblemNl(raw);
  if (problem !== null) throw new Error(problem);
  const { images, requestsAtOnce, requestsProxy, ...rest } = raw;
  return {
    ...rest,
    agent: raw.agent as Backend,
    ...(images === true ? { images } : {}),
    ...(typeof requestsAtOnce === "number" ? { requestsAtOnce } : {}),
    ...(requestsProxy !== undefined ? { requestsProxy } : {}),
  };
}

const which = (name: string, env: NodeJS.ProcessEnv): string | null => {
  try {
    return execFileSync("which", [name], { encoding: "utf8", env, stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
  } catch {
    return null;
  }
};

/**
 * The first variable that is not set, or null. It may be a key that was pasted as a name, so the message
 * points at its place in the list, and whoever writes a list down checks this first.
 */
export function unsetVariableNl(passEnv: string[], env: NodeJS.ProcessEnv = process.env): string | null {
  const unset = passEnv.findIndex((name) => (env[name] ?? "") === "");
  return unset === -1 ? null : `de variabele op plaats ${unset + 1} van pass-env staat niet in je omgeving`;
}

/**
 * What a person gave besides the agent and the model and loep cannot find, or null. Either can be a key on
 * the wrong line, so neither is repeated, and nothing is written down before this says null.
 */
export function unusableNl({ command, passEnv }: Pick<RawChoice, "command" | "passEnv">, env: NodeJS.ProcessEnv = process.env): string | null {
  if (command !== null && which(command, env) === null) return "het programma bij command is niet gevonden";
  return unsetVariableNl(passEnv, env);
}

/** What a choice needs and this machine does not have, in one line, or null. A command still needs the agent behind it. */
export function notReadyNl({ agent, command, passEnv }: Choice, env: NodeJS.ProcessEnv = process.env): string | null {
  if (which(agent, env) === null) return `${agent} is niet gevonden${command === null ? "" : "; ook met een eigen command moet de agent zelf er zijn"}`;
  return unusableNl({ command, passEnv }, env) ?? fenceProblemNl(env) ?? (agent === "opencode" && !fenceIsOff(env) ? noRipgrepNl(env) : null);
}

/** OpenCode searches files with ripgrep and downloads it at the first search, which it cannot behind the fence. */
function noRipgrepNl(env: NodeJS.ProcessEnv): string | null {
  const own = join(env["XDG_CACHE_HOME"] || join(env["HOME"] || homedir(), ".cache"), "opencode", "bin", "rg");
  if (which("rg", env) !== null || existsSync(own)) return null;
  return "ripgrep (rg) ontbreekt, en OpenCode kan daarzonder geen bestanden doorzoeken. Installeer het met just tools, of op Debian en Ubuntu met: sudo apt install ripgrep";
}

/** The variables of a process whose value is a secret: what the person named, and what looks like one. */
export function secretValues(choice: Choice, env: NodeJS.ProcessEnv = process.env): string[] {
  const names = new Set([...choice.passEnv, ...Object.keys(env).filter((name) => /KEY|TOKEN|SECRET|PASSWORD/i.test(name))]);
  return [...names].map((name) => env[name] ?? "").filter((value) => value.length >= 4);
}

/** The program loep starts: the command of the person, or the agent itself. */
export const programOf = (choice: Choice): string => choice.command ?? choice.agent;

/** The rules that keep the site out of every agent that loep starts: they go to both backends. */
const DENIED_HOSTS_NL = "een verzoek aan de site gaat altijd via loep";

/**
 * The configuration of opencode in a run: the procedure for the regie, the tools a run must not reach, and the
 * provider of the model as the person set it up. It is the only configuration opencode reads there, apart from
 * what `opencode-config.ts` cannot keep out (#802). The key stays where the person keeps it: in a variable that
 * the provider refers to, or in the login of opencode. The model is not in it: that goes along on the command
 * line. Only what it takes is there, when the person chose that.
 */
const overlays = new Set<string>();

/**
 * The agent of opencode for the question before a run, which has to be answered by looking: it may open a
 * file, and nothing else. The rules are its own and not those of the run. opencode keeps the order in which
 * rules were written and lets the last one win, so a rule from a place loep cannot keep out (`~/.opencode`)
 * could hide `read`, or leave a tool on that gets the number out of the file without seeing it. Rules of an
 * agent come after all of those, and nobody else has rules for an agent with this name (#799, review).
 */
export const PROBE_AGENT = "loep-beeldcontrole";
const ONLY_READ = { "*": "deny", read: "allow", external_directory: "allow" };

/** The provider of a model in a run: the one the run keeps, or else the one in the configuration of the person. */
export const providerOf = (choice: Pick<Choice, "model" | "opencodeProvider">, source: NodeJS.ProcessEnv = process.env): Record<string, unknown> | null =>
  choice.opencodeProvider !== undefined ? choice.opencodeProvider : readUserProvider(choice.model, source).definition;

/**
 * The real base address of a provider, for the gate, or an error that says why the gate cannot stand in front of
 * it: OpenCode must know where the provider is from the configuration of the person, and as a plain address.
 */
export function upstreamOf(model: string, provider: Record<string, unknown> | null): string {
  const id = model.slice(0, model.indexOf("/"));
  const options = provider?.["options"];
  const base = options !== null && typeof options === "object" ? (options as Record<string, unknown>)["baseURL"] : undefined;
  if (typeof base !== "string" || !/^https?:\/\/[^\s{}]+$/.test(base)) {
    throw new Error(
      `requests-at-once werkt alleen voor een provider met een eigen adres: zet in je configuratie van OpenCode bij provider ${id} options.baseURL als gewoon adres, of haal requests-at-once weg`,
    );
  }
  return base;
}

/** The provider with the gate of loep in front of it, when the choice sets a limit on requests. `holdMs`: how long a request waits for a provider that is gone. */
export function behindGate(choice: Pick<Choice, "model" | "requestsAtOnce" | "requestsProxy">, provider: Record<string, unknown> | null, source: NodeJS.ProcessEnv = process.env, holdMs = OUTAGE_HOLD_MS): Record<string, unknown> | null {
  if (choice.requestsAtOnce === undefined) return provider;
  const upstream = upstreamOf(choice.model, provider);
  const options = (provider?.["options"] ?? {}) as Record<string, unknown>;
  // OpenCode gives up on an answer that did not start within five minutes, and the gate can hold a request longer. Its
  // limit on a stream that stops halfway stays what it is.
  const headerTimeout = holdMs + 2 * UPSTREAM_RESPONSE_MS;
  return { ...provider, options: { ...(holdMs > 0 ? { headerTimeout } : {}), ...options, baseURL: gateBaseUrl({ upstream, limit: choice.requestsAtOnce, proxy: choice.requestsProxy ?? null, holdMs }, gatePort(source), gateToken(source)) } };
}

export function opencodeConfig(choice: Pick<Choice, "model" | "images" | "opencodeProvider" | "requestsAtOnce" | "requestsProxy">, onlyRead = false, source: NodeJS.ProcessEnv = process.env, brief: string | null = null): string {
  const { model, images } = choice;
  const slash = model.indexOf("/");
  const takesImages = { attachment: true, modalities: { input: ["text", "image"], output: ["text"] } };
  // The question before a run asks whether the model answers now: that one hears an outage at once.
  const own = homeFiles(behindGate(choice, providerOf(choice, source), source, onlyRead ? 0 : OUTAGE_HOLD_MS), source);
  const name = model.slice(slash + 1);
  const models = (own?.["models"] ?? {}) as Record<string, Record<string, unknown>>;
  // With images: true the model takes text and images, on top of what the person set for it, such as its limit.
  const provider = images === true ? { ...own, models: { ...models, [name]: { ...models[name], ...takesImages } } } : own;
  const config = {
    $schema: "https://opencode.ai/config.json",
    ...(provider !== null ? { provider: { [model.slice(0, slash)]: provider } } : {}),
    // The brief goes into the system prompt, so it is still there after OpenCode summarizes a long session.
    ...(brief !== null ? { instructions: [brief] } : {}),
    // A snapshot is a copy of the working folder after every step, for undo; an agent of loep never undoes,
    // and in the folder of a run with its screenshots every copy costs space (opencode-data.ts).
    snapshot: false,
    ...(onlyRead ? { agent: { [PROBE_AGENT]: { mode: "primary", description: "Leest een getal in een afbeelding", permission: ONLY_READ } } } : {}),
    permission: {
      // Everything a run does is allowed without asking: a headless session has nobody to ask, and a
      // question would hang the run instead of stopping it. The site stays out through the two below.
      external_directory: "allow",
      read: "allow",
      edit: "allow",
      glob: "allow",
      grep: "allow",
      list: "allow",
      // The regie starts an agent with `audit agent` or `audit waves`, which keep a log and the model of each one.
      task: brief !== null ? "deny" : "allow",
      // The skills of loep are for the assistant of a person: one of them starts an audit with `loep run`.
      skill: "deny",
      todowrite: "allow",
      webfetch: "deny",
      websearch: "deny",
      // Bash is open, as in the claude path, and this only answers the common forms with a clear no. What keeps
      // any other program from the site is the fence around the agent (fence/fence.ts).
      bash: { "*": "allow", "curl*": "deny", "wget*": "deny", "nc*": "deny", "ssh*": "deny" },
    },
  };
  // Sites with another choice can run at the same time, so what the file says is in its name. Every agent of
  // the waves asks for it, and it is written once.
  const text = `${JSON.stringify(config, null, 2)}\n`;
  const dir = join(stateDir(), "opencode");
  const path = join(dir, `opencode-${createHash("sha256").update(text).digest("hex").slice(0, 12)}.json`);
  if (overlays.has(path) && existsSync(path)) return path;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeAtomic(path, text);
  overlays.add(path);
  return path;
}

/**
 * The variables of the machine that reach a regie: what a program needs to run and what the agent
 * itself needs. Everything else stays out: an environment holds tokens of the person, and a regie
 * that runs `env` would put them in the transcript of the run (#741).
 */
const KEPT_ENV = new Set([
  "PATH", "HOME", "SHELL", "USER", "LOGNAME", "PWD", "TMPDIR", "TMP", "TEMP", "TERM", "TZ", "LANG", "LANGUAGE",
  // Where the browsers of the machine are, when the person put them somewhere else than the default.
  "PLAYWRIGHT_BROWSERS_PATH",
  // Where the runs of this machine are: the regie and every command under her read the same home as loep.
  "LOEP_HOME",
  // Where every command under a regie puts itself down, so a stop finds it (STARTED_ENV in started.ts).
  "LOEP_STARTED",
  // That a person left the fence around the agents off: the waves under a regie then do the same.
  FENCE_ENV,
  // The request gate of this machine, when the person moved it: `audit waves` under a regie puts its agents behind the
  // same gate, with the token from the same folder; without them it asks another port and its agents get no answer.
  "LOEP_GATE_PORT", "LOEP_GATE_DIR",
  // The mailbox of the run itself, which her `mail wait` and `mail cleanup` open (MAILBOX_ENV in
  // lib/mailbox.ts). The login reaches her only through the environment, as `mailbox` itself says, so
  // leaving it out would fail every run with a mailbox; a regie that writes `env` into the run does put
  // the password there, which no rule below can prevent while the login travels this way.
  "LOEP_IMAP_USER", "LOEP_IMAP_PASSWORD", "LOEP_IMAP_ADDRESS",
  // Where the instruments of the machine are, when the person put them somewhere else than the
  // default: the measurements use them, and without them a method reports itself absent while the
  // report only says that something was not investigated (registry.ts, and TESSDATA_PREFIX for tesseract).
  "LOEP_JAVA", "LOEP_TESSERACT", "LOEP_FFMPEG", "LOEP_FFPROBE", "LOEP_WHISPER", "LOEP_WHISPER_MODEL", "TESSDATA_PREFIX",
  // The screen reader, or the machine it runs on: the same kind of moved instrument (voiceover.ts).
  "LOEP_VOICEOVER", "LOEP_VOICEOVER_VM",
  // Certificates and a proxy: a machine behind one cannot reach the agent without them, and neither is a secret.
  "SSL_CERT_FILE", "SSL_CERT_DIR", "NODE_EXTRA_CA_CERTS",
  "http_proxy", "https_proxy", "no_proxy", "all_proxy", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "ALL_PROXY",
  // The agent of the run itself: where its key and its endpoint are.
  // Not ANTHROPIC_MODEL or the ANTHROPIC_DEFAULT_*_MODEL: those would give the recorded model another meaning.
  "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL",
  "VLAM_KEY", "VLAM_KEY_PREPAID",
  // A commit of the run over ssh needs the agent of the person, and a socket path is no secret.
  "SSH_AUTH_SOCK", "SSH_AGENT_PID",
]);
const KEPT_ENV_PREFIXES = ["LC_", "XDG_"];

/** The environment of a regie: the variables above, out of the environment wherever loep was started. */
export function regieEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const kept: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(source)) {
    if (value === undefined) continue;
    if (KEPT_ENV.has(name) || KEPT_ENV_PREFIXES.some((prefix) => name.startsWith(prefix))) kept[name] = value;
  }
  return kept;
}

/**
 * The environment of the regie. For claude an empty config folder keeps the settings, the plugins and
 * the CLAUDE.md of the person out of a run. opencode gets a configuration folder of loep and the file above, with the provider of the person,
 * and the data folder `dataHome` of its own process, from `openDataHome`; without one it does not start.
 * The variables that the person named go along in both cases. `vlam-claude` picks its key by the model and
 * puts every subagent on it, whatever the command line says, so that script has to know the model as well.
 */
export function regieEnvOf(choice: Choice, source: NodeJS.ProcessEnv = process.env, dataHome: string | null = null): NodeJS.ProcessEnv {
  const { agent, model, command, passEnv } = choice;
  const env = regieEnv(source);
  for (const name of passEnv) if (source[name] !== undefined) env[name] = source[name];
  if (isClaude(agent)) {
    return {
      ...env,
      ...(command !== null && basename(command) === "vlam-claude" ? { VLAM_CLAUDE_MODEL: model } : {}),
      CLAUDE_CONFIG_DIR: join(stateDir(), "claude-home"),
      CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: BG_WAIT_CEILING_MS,
      BASH_MAX_OUTPUT_LENGTH: BASH_OUTPUT_CHARS,
      // Usage metrics, error reports, feedback and update checks go to Anthropic and others, whichever model judges.
      // Any value turns them off, "0" too, so this stands after the variables of the person and cannot be undone by one.
      // https://code.claude.com/docs/en/env-vars (read on 25 December 2026)
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    };
  }
  // Without its own data folder OpenCode would write every session into the database of the person.
  if (dataHome === null) throw new Error("loep start OpenCode alleen met een eigen gegevensmap");
  return { ...env, ...isolationEnv(source, dataHome), ...gateNoProxy(choice, env), OPENCODE_CONFIG: opencodeConfig(choice, false, source), BASH_MAX_OUTPUT_LENGTH: BASH_OUTPUT_CHARS };
}

/** The environment of the regie: that of an agent of the run, with her brief in the configuration of opencode. */
export const leaderEnvOf = (choice: Choice, brief: string, source: NodeJS.ProcessEnv = process.env, dataHome: string | null = null): NodeJS.ProcessEnv => ({
  ...regieEnvOf(choice, source, dataHome),
  ...(isClaude(choice.agent) ? {} : { OPENCODE_CONFIG: opencodeConfig(choice, false, source, brief) }),
});

/** The gate is on this machine: a proxy of the person must not get the requests to it. */
function gateNoProxy(choice: Choice, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  if (choice.requestsAtOnce === undefined) return {};
  const add = (list: string | undefined): string => [...new Set([...(list ?? "").split(",").map((host) => host.trim()).filter((host) => host !== ""), "127.0.0.1", "localhost"])].join(",");
  return { NO_PROXY: add(env["NO_PROXY"]), no_proxy: add(env["no_proxy"] ?? env["NO_PROXY"]) };
}

/** Start the request gate when this choice uses it and it does not run yet. Nothing for any other choice. */
export async function gateFor(choice: Choice, source: NodeJS.ProcessEnv = process.env): Promise<void> {
  if (isClaude(choice.agent) || choice.requestsAtOnce === undefined) return;
  // Said before anything starts: a provider without an address of its own cannot go through the gate.
  upstreamOf(choice.model, providerOf(choice, source));
  await ensureGate(source);
}

/**
 * What the shell of an agent hands back of a command, in characters. Claude Code hands back 30.000 by default and
 * cuts longer output in the middle; this raises it to what OpenCode hands back. In OpenCode the variable changes
 * nothing but says the same to the commands of loep: an answer of `dossier` is as long as `maxAnswer` reads here,
 * so an agent reads the dossier in the same few turns on both.
 */
export const BASH_OUTPUT_CHARS = "50000";

/** The data folder an agent needs: one of its own for opencode, none for claude. Removed with `removeDataHome`. */
export const dataHomeFor = (choice: Pick<Choice, "agent">, run: string | null, source: NodeJS.ProcessEnv = process.env): string | null => (isClaude(choice.agent) ? null : openDataHome(run, source));

/** The environment of the question before a run: that of the run, with the agent of opencode that may only read. */
export const probeEnvOf = (choice: Choice, source: NodeJS.ProcessEnv = process.env, dataHome: string | null = null): NodeJS.ProcessEnv => ({
  ...regieEnvOf(choice, source, dataHome),
  ...(isClaude(choice.agent) ? {} : { OPENCODE_CONFIG: opencodeConfig(choice, true, source) }),
});

/**
 * Six hours: `claude -p` waits that long for a subagent that is still running when the turn ends, and
 * stops it after ten minutes by default. The explorer and a round of the workflow take longer than
 * that, so the default kills them and ends the turn with a half-done run.
 */
export const BG_WAIT_CEILING_MS = "21600000";

/** The tools an agent of the waves may use. The regie has no Task: she starts an agent with `audit agent`. */
const AGENT_TOOLS = ["Bash", "Read", "Write", "Edit", "Glob", "Grep", "Task"];
const REGIE_TOOLS = AGENT_TOOLS.filter((tool) => tool !== "Task");
const DISALLOWED_TOOLS = ["WebFetch", "WebSearch", "Bash(curl:*)", "Bash(wget:*)", "Bash(nc:*)", "Bash(ssh:*)"];

/** The flags that hold for every claude session loep starts, the regie and each agent of the waves. */
function claudeFlags(run: string, tools: string[]): string[] {
  return [
    "--permission-prompts",
    "none",
    "--permission-mode",
    "acceptEdits",
    "--tools",
    tools.join(","),
    // Bash is open: the procedure writes commands like `LOEP audit check-tools | tail -60`, and a permission
    // per command refuses those compound forms. The list below stops the common forms and is inherited
    // by every agent, but it is no boundary: `node -e`, `python3` or `/usr/bin/curl` get past it. The
    // boundary is the fence around the process (fence/fence.ts).
    "--allowedTools",
    ...tools,
    "--disallowedTools",
    ...DISALLOWED_TOOLS,
    // An agent can write the file in which Claude Code keeps its servers, so none of them starts for the next site.
    "--strict-mcp-config",
    "--add-dir",
    run,
  ];
}

/** All a regie is told in the conversation. The rest is in her brief, because a summary of the conversation would lose it. */
const BEGIN_NL = "Voer je opdracht uit. Die staat in je systeemopdracht, na de procedure van de regie.";

/** The command line of the regie, as a stream of JSON that `startRegie` reads. `brief` is the file `writeBrief` made. */
export function regieArgs({ agent, model }: Choice, brief: string, run: string): string[] {
  if (isClaude(agent)) {
    // In the system prompt, so the brief is still there after Claude Code summarizes a long session.
    return ["-p", BEGIN_NL, "--append-system-prompt-file", brief, "--no-session-persistence", ...claudeFlags(run, REGIE_TOOLS), "--model", model, "--output-format", "stream-json", "--verbose"];
  }
  return ["run", "--format", "json", "--title", `loep ${run}`, "--model", model, BEGIN_NL];
}

/** The command line of one agent of the waves: one question, one answer, nothing kept. */
export function agentArgs({ agent, model }: Choice, prompt: string, run: string): string[] {
  if (isClaude(agent)) {
    return ["-p", prompt, "--no-session-persistence", ...claudeFlags(run, AGENT_TOOLS), "--model", model, "--output-format", "json"];
  }
  return ["run", "--format", "json", "--model", model, prompt];
}

/** The tools opencode used, by the names in its stream. claude gives no stream for a question, and has its tools from the command line. */
export function toolsUsed(output: string): string[] {
  const events = output.split("\n").map((line) => (line.trim() === "" ? null : parseLine(line)));
  return [...new Set(events.flatMap((event) => (event?.type === "tool_use" && typeof event.part?.tool === "string" ? [event.part.tool] : [])))];
}

/** The error events in the stream of opencode, as text: not its tool output, which holds what pages and files say. */
export function streamErrorsOf(output: string): string {
  return output
    .split("\n")
    .filter((line) => line.trim() !== "" && parseLine(line)?.type === "error")
    .join("\n");
}

/** The command line of the question before a run. claude may only read, and so may the agent of opencode, which `probeEnvOf` describes. */
export function probeArgs({ agent, model }: Choice, prompt: string): string[] {
  if (isClaude(agent)) return ["-p", prompt, "--no-session-persistence", "--tools", "Read", "--allowedTools", "Read", "--model", model, "--output-format", "json"];
  return ["run", "--format", "json", "--agent", PROBE_AGENT, "--model", model, prompt];
}

interface Block {
  type?: unknown;
  name?: unknown;
  text?: unknown;
  input?: Record<string, unknown>;
}

interface Line {
  type?: unknown;
  subtype?: unknown;
  message?: { content?: unknown };
  result?: unknown;
  is_error?: unknown;
  part?: { tool?: unknown; text?: unknown; state?: { input?: Record<string, unknown> } };
}

const parseLine = (line: string): Line | null => {
  try {
    const parsed: unknown = JSON.parse(line);
    return parsed !== null && typeof parsed === "object" ? (parsed as Line) : null;
  } catch {
    return null;
  }
};

/** The loep command a shell line runs: `cli.ts audit check-gate` is `check-gate`, in the words of `loep status`. */
function stepOfCommand(command: string): string | null {
  const loep = /cli\.ts\s+([a-z][a-z-]*)(?:\s+([a-z][a-z-]*))?/.exec(command);
  if (loep?.[1] === undefined) return null;
  return loep[1] === "audit" || loep[1] === "dev" ? (loep[2] ?? loep[1]) : loep[1];
}

/**
 * The step a stream line stands for: the loep command, the workflow, or a single subagent. The two
 * backends write a different stream: claude puts a tool use in `message.content`, opencode in `part`.
 */
export function stepOf(backend: Backend, line: string): string | null {
  const event = parseLine(line);
  if (event === null) return null;
  if (isClaude(backend)) {
    if (event.type === "system" && event.subtype === "init") return "gestart";
    const content = event.message?.content;
    if (!Array.isArray(content)) return null;
    for (const block of content as Block[]) {
      if (block.type !== "tool_use") continue;
      if (block.name === "Workflow") return "werkstroom";
      if (block.name === "Task") return "subagent";
      if (block.name === "Bash") return stepOfCommand(typeof block.input?.["command"] === "string" ? block.input["command"] : "");
    }
    return null;
  }
  if (event.type === "step_start") return "gestart";
  if (event.type !== "tool_use") return null;
  const tool = typeof event.part?.tool === "string" ? event.part.tool : "";
  if (tool === "task") return "subagent";
  if (tool === "workflow") return "werkstroom";
  if (tool === "bash") return stepOfCommand(typeof event.part?.state?.input?.["command"] === "string" ? (event.part.state.input["command"] as string) : "");
  return null;
}

/**
 * The backend that wrote a line of a transcript, for reading a transcript of a run whose state does not say it
 * (a run from before the choice existed, or one read back without the log). opencode puts every event in a
 * `part`; claude speaks of `message`, `result` and `system`.
 */
export function backendOfLine(line: string): Backend {
  const event = parseLine(line);
  return event !== null && event.part !== undefined ? "opencode" : "claude";
}

/** A line of the transcript a person can read, without the JSON around it. */
export function transcriptText(backend: Backend, line: string): string {
  const event = parseLine(line);
  if (event === null) return line.slice(0, 200);
  if (isClaude(backend)) {
    if (event.type === "system" && event.subtype === "init") return "gestart";
    if (typeof event.result === "string") return event.result.slice(0, 300);
    const content = event.message?.content;
    if (Array.isArray(content)) {
      const texts = (content as Block[])
        .map((block) => (block.type === "text" ? String((block as { text?: unknown }).text ?? "") : block.type === "tool_use" ? `[${String(block.name)}]` : ""))
        .filter((text) => text !== "");
      if (texts.length > 0) return texts.join(" ").slice(0, 300);
    }
    return line.slice(0, 200);
  }
  if (event.type === "step_start") return "gestart";
  // opencode closes every step with a step_finish of its own; the JSON says nothing a person reads (#748).
  if (event.type === "step_finish") return "";
  if (event.type === "text" && typeof event.part?.text === "string") return event.part.text.slice(0, 300);
  if (event.type === "tool_use") return `[${typeof event.part?.tool === "string" ? event.part.tool : "tool"}]`;
  return line.slice(0, 200);
}

/**
 * The answer of one agent, out of what it wrote: the `result` of claude, or the last block of text of
 * opencode. Null when the agent wrote nothing that can be an answer.
 */
export function finalTextOf(backend: Backend, output: string): string | null {
  let answer: string | null = null;
  for (const line of output.split("\n")) {
    if (line.trim() === "") continue;
    const event = parseLine(line);
    if (event === null) continue;
    if (isClaude(backend)) {
      // An error of the model (a limit of the subscription, a failure of the service) also comes as a result,
      // with the message in `result`. That is no answer of an agent, and the workflow counts it as no attempt.
      if (event.is_error === true) return null;
      if (typeof event.result === "string") answer = event.result;
      continue;
    }
    if (event.type === "error") return null;
    if (event.type === "text" && typeof event.part?.text === "string") answer = event.part.text;
  }
  return answer === null || answer.trim() === "" ? null : answer.trim();
}

/** What goes into the transcript: the thinking counters of a stream would fill hours with numbers. */
export function keepInTranscript(backend: Backend, line: string): boolean {
  if (!isClaude(backend)) return true;
  const event = parseLine(line);
  return !(event?.type === "system" && event.subtype === "thinking_tokens");
}

export const deniedHostsNl = DENIED_HOSTS_NL;
