import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { AUDIT_COMMANDS, SESSION_SHORT_FORMS } from "../../lib/commands.ts";
import { CLI_OPTIONS } from "../../lib/options.ts";
import { bareHost, isLoopback } from "../model-gate.ts";

/*
 * What an agent behind the fence may do, apart from how a system enforces it (profile.ts): which addresses it
 * reaches, and which commands of loep run for it outside the fence. The commands matter as much as the walls:
 * they run with the rights of the person, so one that takes any path or any program would be the way out.
 */

export type Role =
  /** The regie of a run: every step of the audit that asks no person. */
  | "regie"
  /** An agent with one task: the map of the site, a walk, a verdict, a look at the pictures, a weighing. */
  | "agent"
  /** The question before a run: no site, no run, and the one moment OpenCode may fetch its packages. */
  | "probe";

/** What the agent may read of the folders that are closed to it: of two inside each other the deepest counts. */
export interface Reading {
  closed: string[];
  open: string[];
  /** Links in a closed folder on the way to something open, each with where it leads. */
  links: [string, string][];
}

export interface Policy extends Reading {
  agent: "claude" | "opencode";
  /** The real program of the agent, found before the fence was put in front of it. */
  program: string;
  model: string;
  role: Role;
  run: string | null;
  cwd: string;
  /** The folder of this one start, outside the fence: its temporary files, its sockets and its mark. */
  box: string;
  /** Folders and files the agent may write. */
  write: string[];
  /** The ones among those that a command of loep may write in for the agent: in the run and in its work folder. */
  places: string[];
  /** Inside those, what only loep writes. */
  keep: string[];
  /** Folders inside the run that are small runs of their own, on which this agent may hold sessions. */
  versions?: string[];
  /** What the agent may not read, wherever it is. */
  hide: string[];
  /** Folders of the person that have nothing to do with a run: not to be read either, and loep itself never looks whether they are there. */
  personal: string[];
  /** The origins an inventory may be of; empty when loep does not know the site, and then an inventory is refused. */
  origins: string[];
  /** The folder of the earlier audit the person named, which `--previous` may read from; null when there is none. */
  previous: string | null;
}

/** `path` with every link followed, also when its last parts are not there yet. */
export function realPathOf(path: string): string {
  const rest: string[] = [];
  for (let at = resolve(path); ; at = dirname(at)) {
    try {
      return join(realpathSync(at), ...rest.reverse());
    } catch {
      if (dirname(at) === at) return resolve(path);
      rest.push(basename(at));
    }
  }
}

export function within(path: string, folder: string): boolean {
  const rel = relative(folder, path);
  return rel === "" || (rel !== ".." && !rel.startsWith("../") && !isAbsolute(rel));
}

/* The network. */

export interface Endpoints {
  /** `host:port` of what the proxy lets through. */
  remote: Set<string>;
  /** Ports on this machine, such as the request gate or a tunnel, that keep their number inside the fence, each with the host it answers on. */
  local: Map<number, string>;
}

/**
 * Where a provider is that OpenCode knows by itself and has no address for in its list of models: the address is
 * in the package of the provider. Taken from OpenCode 1.19. The further hosts of openai are those of a login with a subscription.
 */
const KNOWN_PROVIDERS: Record<string, string[]> = {
  anthropic: ["https://api.anthropic.com"],
  openai: ["https://api.openai.com", "https://auth.openai.com", "https://chatgpt.com"],
  google: ["https://generativelanguage.googleapis.com"],
  mistral: ["https://api.mistral.ai"],
};

function addressOfProvider(id: string, env: NodeJS.ProcessEnv): string[] {
  const file = env["OPENCODE_CONFIG"];
  if (file !== undefined && existsSync(file)) {
    const config = JSON.parse(readFileSync(file, "utf8")) as { provider?: Record<string, { options?: { baseURL?: unknown } }> };
    const base = config.provider?.[id]?.options?.baseURL;
    if (typeof base === "string") return [base.replace(/\{env:([^}]+)\}/g, (_, name: string) => env[name] ?? "")];
  }
  if (KNOWN_PROVIDERS[id] !== undefined) return KNOWN_PROVIDERS[id];
  const models = join(env["XDG_CACHE_HOME"] || join(env["HOME"] || homedir(), ".cache"), "opencode", "models.json");
  if (existsSync(models)) {
    const api = (JSON.parse(readFileSync(models, "utf8")) as Record<string, { api?: unknown }>)[id]?.api;
    if (typeof api === "string") return [api.replace(/\$\{([^}]+)\}/g, (_, name: string) => env[name] ?? "")];
  }
  throw new Error(`loep weet niet op welk adres provider ${id} antwoordt, en laat een agent alleen daarheen. Zet in je configuratie van OpenCode bij provider ${id} options.baseURL`);
}

/** The addresses the agent needs to reach its model, and no others. Read when the agent starts, so an address a start script sets counts. */
export function endpointsOf(policy: Pick<Policy, "agent" | "model" | "role">, env: NodeJS.ProcessEnv): Endpoints {
  const own = env["ANTHROPIC_BASE_URL"];
  const addresses =
    policy.agent === "claude"
      ? own
        ? [own]
        : // The second is where a login of Claude Code is renewed.
          ["https://api.anthropic.com", "https://platform.claude.com"]
      : addressOfProvider(policy.model.slice(0, policy.model.indexOf("/")), env);
  // Only before a run, when no site has said anything yet: the packages of a provider and of the plugin of loep, and the list of models.
  if (policy.agent === "opencode" && policy.role === "probe") addresses.push(...["https://registry.npmjs.org", "https://models.dev", "https://models.opencode.ai"]);
  const found: Endpoints = { remote: new Set(), local: new Map() };
  for (const address of addresses) {
    const url = URL.canParse(address) ? new URL(address) : null;
    if (url === null || (url.protocol !== "https:" && url.protocol !== "http:")) throw new Error("het adres van de aanbieder van het model is geen adres met http:// of https://");
    const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
    // Inside the fence loep listens on the same port, and an ordinary user may not under 1024.
    if (isLoopback(bareHost(url.hostname)) && port < 1024 && process.platform === "linux") throw new Error(`een model op je eigen computer op poort ${String(port)} werkt niet achter de grens, want poorten onder 1024 zijn voor de beheerder. Laat het model op een hogere poort luisteren, bijvoorbeeld 8080`);
    if (isLoopback(bareHost(url.hostname))) found.local.set(port, bareHost(url.hostname));
    else found.remote.add(`${bareHost(url.hostname)}:${String(port)}`);
  }
  return found;
}

/* The commands of loep. */

/** Steps that are of a person, or that take a run away or outside. The harness does the last ones itself. */
const NOT_FOR_REGIE = new Set(["login", "sign", "adjust", "publish", "handout", "pack", "unpack"]);
const FOR_REGIE = new Set<string>(AUDIT_COMMANDS.filter((command) => !NOT_FOR_REGIE.has(command)));
const FOR_AGENT = new Set(["check-site", "check-gate", "check-walk", "check-verdict", "check-merge", "check-weigh", "check-summary", "check-reading", "check-recheck", "pending", "tasks", "skip", "estimate", "mail"]);

/** Options that pick a program or an account, widen what the run may reach, or speak for a person. */
const REFUSED_OPTIONS: Record<string, string> = {
  command: "kiest welk programma loep start",
  "pass-env": "geeft een variabele van de gebruiker door",
  agent: "kiest een andere agent dan die van de run",
  models: "kiest een ander model dan dat van de run",
  scope: "verruimt wat een sessie mag openen",
  "allow-host": "verruimt wat een sessie mag openen",
  "declared-by": "is een verklaring van een persoon",
  "add-origin": "is een verklaring van een persoon",
  "test-environment": "is een verklaring van een persoon",
  mailbox: "geeft de run toegang tot een mailbox, en dat doet de gebruiker",
  "mail-link-origin": "geeft de run toegang tot een mailbox, en dat doet de gebruiker",
};

/** Options with a path in them. */
const PATHS = new Set(["run", "out", "urls", "chosen", "from", "task", "previous", "current", "reference", "baseline", "under"]);
/** Those that name something of an earlier round of the same site, which loep only reads: next to the run, or where the person said it is. */
const EARLIER = new Set(["previous"]);

export interface Request {
  argv: string[];
  /** Null: the agent stood in a folder it may not read. The command then counts from the run, and its paths are held to the same places. */
  cwd: string | null;
  env: Record<string, string>;
}

export interface Places {
  /** Where on the machine a path of the agent is: its /tmp is a folder of its own. */
  outside: (path: string) => string;
}

export type Decision = { argv: string[]; cwd: string } | { refusedNl: string };

const valued = (name: string): boolean => (CLI_OPTIONS as Record<string, { type: string }>)[name]?.type === "string" || name === "scope" || name === "allow-host";

/**
 * Whether loep runs this command for the agent, and with which paths. Everything not known is refused: what
 * comes out of here runs with the rights of the person.
 */
export function decide(policy: Policy, request: Request, { outside }: Places): Decision {
  const { argv } = request;
  const refused = (whyNl: string): Decision => ({ refusedNl: whyNl });
  const short = Object.entries(SESSION_SHORT_FORMS).some(([, forms]) => forms.some((words) => words.every((word, at) => argv[at] === word)));
  const session = argv[0] === "session" || short;
  // The one command outside an audit that a task names: an agent that compares two rounds checks its own answer.
  const compares = policy.role === "agent" && argv[0] === "dev" && argv[1] === "compare" && argv[2] === "--findings" && argv[3] === "check";
  const step = session ? "session" : argv[0] === "audit" || compares ? argv[1] : undefined;
  const allowed = policy.role === "regie" ? FOR_REGIE : FOR_AGENT;
  if (step === undefined || (!session && !compares && !allowed.has(step))) {
    const name = argv.slice(0, argv[0] === "audit" ? 2 : 1).join(" ");
    return refused(policy.role === "regie" && NOT_FOR_REGIE.has(step ?? "") ? `loep ${name} is een stap van de gebruiker of van het harnas. Zet in vraag.md dat die nodig is` : `een agent mag loep ${name} niet draaien`);
  }
  if (session && argv[1] === "serve") return refused("een agent start het sessieproces met session start");
  if (policy.run === null) return refused("deze agent werkt niet aan een run");
  const run = realPathOf(policy.run);
  const roots = [run, ...policy.places, realPathOf(join(policy.box, "tmp"))];
  const from = request.cwd ?? run;
  const cwd = realPathOf(outside(from));
  const inPlace = (path: string): string => realPathOf(outside(resolve(from, path)));

  const out = [...argv];
  const positionals: string[] = [];
  let runGiven = false;
  for (let at = session ? 1 : 2; at < argv.length; at += 1) {
    const token = argv[at]!;
    if (token === "--") return refused("-- hoort niet in een commando van loep");
    const [, name, inline] = /^--([^=]+)(?:=([\s\S]*))?$/.exec(token) ?? [];
    if (name === undefined) {
      positionals.push(token);
      continue;
    }
    // In a session --model says which model judged, and in evaluate which model the run used; elsewhere it chooses one.
    if (REFUSED_OPTIONS[name] !== undefined) return refused(`--${name} ${REFUSED_OPTIONS[name]}`);
    if (name === "model" && (step === "waves" || step === "agent")) return refused("--model kiest een ander model dan dat van de run");
    if (name === "recorded-via" && step !== "seal") return refused("--recorded-via legt een uitspraak van een persoon vast. De gebruiker doet dat zelf: vraag het in vraag.md");
    if (!valued(name)) continue;
    const value = inline ?? argv[at + 1];
    if (value === undefined) continue;
    const place = (path: string): void => {
      if (inline !== undefined) out[at] = `--${name}=${path}`;
      else out[at + 1] = path;
    };
    if (PATHS.has(name) && !(session && name === "from")) {
      const path = inPlace(value);
      const isRun = name === "run" || (name === "out" && step === "inventory");
      if (isRun) {
        // An agent that compares two versions of a site has a run for each. A recheck has a folder of its own in the run, with a session process of its own.
        if (path !== run && !within(path, join(run, "rechecks")) && !(session && policy.versions?.includes(path))) return refused(`--${name} is een andere map dan die van deze run`);
        runGiven = true;
      } else if (!roots.some((root) => within(path, root)) && !(EARLIER.has(name) && (within(path, dirname(run)) || (policy.previous !== null && within(path, policy.previous))))) return refused(`--${name} ligt buiten de run en de werkmap`);
      place(path);
    } else if (step === "inventory" && name === "also-origin" && !policy.origins.includes(originOf(value))) return refused(`${value} hoort niet bij de site van deze run`);
    else if (step === "check-login" && name === "url" && !policy.origins.includes(originOf(value))) return refused(`${value} hoort niet bij de site van deze run`);
    // A value that looks like an option is looked at as one: whoever reads the options next may take it for that.
    if (inline === undefined && !value.startsWith("--")) at += 1;
  }
  const { LOEP_RUN } = request.env;
  if (!runGiven && LOEP_RUN !== undefined && inPlace(LOEP_RUN) !== run) return refused("LOEP_RUN is een andere map dan die van deze run");
  if (!runGiven && !(session && LOEP_RUN !== undefined) && step !== "voiceover" && step !== "check-tools") return refused("zeg met --run om welke run het gaat");
  if (step === "inventory" && !positionals.every((url) => policy.origins.includes(originOf(url)))) return refused(`${positionals.join(" ")} is niet de site van deze run`);
  if (step === "gaps" && positionals.some((path) => inPlace(path) !== run)) return refused("gaps leest hier alleen deze run");
  // Its other words set up the virtual Mac, or have it open an address or a file of choice.
  if (step === "voiceover" && !["start", "status", "stop"].includes(positionals[0] ?? "")) return refused("van voiceover mag een agent alleen start, status en stop. Lees een pagina met session voiceover");
  // A command writes where its paths lead, and an agent can put a link in the folders it writes in.
  const link = strayLink(policy, run);
  if (link !== null) return refused(`er staat een link naar buiten in een map waarin een agent schrijft: ${link}. Haal die weg`);
  return { argv: out, cwd: roots.some((root) => within(cwd, root)) ? cwd : run };
}

const originOf = (address: string): string => (URL.canParse(address) ? new URL(address).origin : address);

/** A link that leads out of the run, anywhere a command of loep could write for this agent, or null. */
function strayLink(policy: Policy, run: string): string | null {
  const look = (dir: string): string | null => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isSymbolicLink() && !within(realPathOf(path), run)) return path;
      const found = entry.isDirectory() ? look(path) : null;
      if (found !== null) return found;
    }
    return null;
  };
  for (const dir of [...policy.places, join(policy.box, "tmp")]) {
    const found = look(dir);
    if (found !== null) return found;
  }
  return null;
}

/** The folders of a run in which an agent writes what its task asks. */
export const AGENT_DIRS = ["rondgang", "verdicts", "gate", "werk"];
