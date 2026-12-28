import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { writeAtomic } from "./atomic.ts";
import { fenceIsOff } from "./fence/fence.ts";
import { USER_DATA_HOME_ENV, userDataHome } from "./opencode-data.ts";
import { stateDir } from "./paths.ts";
import { looksLikeKey } from "./redact.ts";

/*
 * OpenCode in an audit runs on a configuration of loep, not on that of the person (#802). Before, loep laid
 * a file over the whole configuration of the person, and their plugins, MCP servers, agents, commands,
 * instructions and permissions went along into every run. Two people with the same model could get a
 * different audit.
 *
 * OpenCode finds its global configuration in `$XDG_CONFIG_HOME/opencode`, and `OPENCODE_CONFIG_DIR` only adds
 * a folder to that one. So loep points `XDG_CONFIG_HOME` at a folder of its own. The data folder, with the
 * database of the sessions, is one of loep for every process (opencode-data.ts), with the login of the person
 * linked in. Three switches of OpenCode keep out what it reads besides the
 * configuration: a configuration, an AGENTS.md or a CLAUDE.md in a folder above the run, and the CLAUDE.md and
 * skills of the person in `~/.claude` and `~/.agents`.
 *
 * The one thing a run needs from the configuration of the person is the provider of the chosen model, when
 * they set that up themselves: its address, its package and the limits of its models. That entry is copied
 * into the file of loep, and only when every key in it is a reference such as `{env:NAME}`.
 *
 * OpenCode also always reads `~/.opencode`, and follows every link in there: a link to a large folder had it walk
 * the whole home of the person at every start. Behind the fence it therefore gets an empty home (fence/enter.ts),
 * and the commands of an agent get the home of the person back from the plugin below.
 *
 * What loep cannot keep out: the managed configuration of an organisation, a start script that sets
 * `OPENCODE_CONFIG` itself, and `~/.opencode` when the person left the fence off.
 */

/** The folder that `XDG_CONFIG_HOME` points at for OpenCode. OpenCode adds `opencode` to it. */
export const ownConfigHome = (): string => join(stateDir(), "opencode", "xdg");

/** The configuration folder of the person, for the commands an agent runs and for a nested loep. */
export const USER_CONFIG_HOME_ENV = "LOEP_USER_XDG_CONFIG_HOME";
/** The home of the person and their `XDG_CACHE_HOME`, for those commands, when OpenCode itself has an empty home. */
export const USER_HOME_ENV = "LOEP_USER_HOME";
export const USER_CACHE_HOME_ENV = "LOEP_USER_XDG_CACHE_HOME";

/**
 * The variables only hold for OpenCode itself: a command that an agent runs, such as git or a nested loep,
 * reads the folders of the person as before. OpenCode builds the environment of a command as its own
 * environment with what a plugin puts in `output.env` over it (`{ ...process.env, ...output.env }`, checked with
 * OpenCode 1.18), so deleting a key would leave the value of loep. A key set to `undefined` is left out when the
 * command starts, by Bun as by Node: so a person without the variable gets none, and not an empty one.
 */
const SHELL_PLUGIN = `// Written by loep (#802); loep writes it again when it differs. OpenCode reads its configuration and keeps its
// data in folders of loep, and the commands an agent runs get the folders of the person back, or none.
export const LoepShellEnvironment = async () => ({
  "shell.env": async (_input, output) => {
    output.env.XDG_CONFIG_HOME = process.env.${USER_CONFIG_HOME_ENV} || undefined;
    output.env.XDG_DATA_HOME = process.env.${USER_DATA_HOME_ENV} || undefined;
    if (process.env.${USER_HOME_ENV}) {
      output.env.HOME = process.env.${USER_HOME_ENV};
      output.env.XDG_CACHE_HOME = process.env.${USER_CACHE_HOME_ENV} || undefined;
    }
  },
});
`;

const written = new Set<string>();

/** OpenCode writes this file at every start when it is not there, and stops when it may not. */
const IGNORED = "node_modules\npackage.json\npackage-lock.json\nbun.lock\n.gitignore\n";

/** Put the plugin in the folder of loep, once per process unless someone removed it. */
function ensureOwnConfigHome(): string {
  const home = ownConfigHome();
  const plugin = join(home, "opencode", "plugins", "loep-shell-env.js");
  const current = (): string | null => {
    try {
      return readFileSync(plugin, "utf8");
    } catch {
      return null;
    }
  };
  const ignore = join(home, "opencode", ".gitignore");
  if (written.has(plugin) && existsSync(plugin) && existsSync(ignore)) return home;
  if (current() !== SHELL_PLUGIN) writeAtomic(plugin, SHELL_PLUGIN, 0o644);
  if (!existsSync(ignore)) writeAtomic(ignore, IGNORED, 0o644);
  written.add(plugin);
  return home;
}

/**
 * The value of `XDG_CONFIG_HOME` of the person, or "" for none. Under an agent of loep the variable is that of
 * the person again, through the plugin; should it still point at the folder of loep, the variable of loep says
 * what it was.
 */
export function userConfigHome(source: NodeJS.ProcessEnv): string {
  const xdg = source["XDG_CONFIG_HOME"] ?? "";
  return xdg !== "" && resolve(xdg) === resolve(ownConfigHome()) ? (source[USER_CONFIG_HOME_ENV] ?? "") : xdg;
}

/** The variables that start OpenCode on the configuration of loep, with `dataHome` from `openDataHome` as its data folder. */
export function isolationEnv(source: NodeJS.ProcessEnv, dataHome: string): Record<string, string> {
  return {
    XDG_CONFIG_HOME: ensureOwnConfigHome(),
    [USER_CONFIG_HOME_ENV]: userConfigHome(source),
    XDG_DATA_HOME: dataHome,
    [USER_DATA_HOME_ENV]: userDataHome(source),
    // A configuration, AGENTS.md or CLAUDE.md in a folder above the run. A run has no project: without a git
    // repository OpenCode looks up to the root of the disk.
    OPENCODE_DISABLE_PROJECT_CONFIG: "1",
    // ~/.claude/CLAUDE.md as an instruction for every agent, and the skills in ~/.claude/skills.
    OPENCODE_DISABLE_CLAUDE_CODE: "1",
    // The skills in ~/.agents/skills. The skills of loep come from the file of loep and stay.
    OPENCODE_DISABLE_EXTERNAL_SKILLS: "1",
  };
}

/** The configuration folder of OpenCode of the person, as OpenCode finds it. */
export function userConfigDir(source: NodeJS.ProcessEnv = process.env): string {
  const xdg = userConfigHome(source);
  return join(xdg !== "" ? xdg : join(source["HOME"] || homedir(), ".config"), "opencode");
}

/** The files OpenCode reads in that folder, in its order: a later one wins. */
const CONFIG_FILES = ["config.json", "opencode.json", "opencode.jsonc"];

/** JSON with comments and trailing commas, as OpenCode allows it, made into plain JSON. Strings stay as they are. */
export function plainJson(text: string): string {
  let uncommented = "";
  for (let at = 0; at < text.length; ) {
    const char = text[at]!;
    if (char === '"') {
      let end = at + 1;
      while (end < text.length && text[end] !== '"') end += text[end] === "\\" ? 2 : 1;
      uncommented += text.slice(at, end + 1);
      at = end + 1;
    } else if (char === "/" && text[at + 1] === "/") {
      while (at < text.length && text[at] !== "\n") at++;
    } else if (char === "/" && text[at + 1] === "*") {
      const end = text.indexOf("*/", at + 2);
      at = end === -1 ? text.length : end + 2;
    } else {
      uncommented += char;
      at++;
    }
  }
  let plain = "";
  for (let at = 0; at < uncommented.length; ) {
    const char = uncommented[at]!;
    if (char === '"') {
      let end = at + 1;
      while (end < uncommented.length && uncommented[end] !== '"') end += uncommented[end] === "\\" ? 2 : 1;
      plain += uncommented.slice(at, end + 1);
      at = end + 1;
      continue;
    }
    if (char === ",") {
      let next = at + 1;
      while (next < uncommented.length && /\s/.test(uncommented[next]!)) next++;
      if (uncommented[next] === "}" || uncommented[next] === "]") {
        at++;
        continue;
      }
    }
    plain += char;
    at++;
  }
  return plain;
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => value !== null && typeof value === "object" && !Array.isArray(value);

function mergeDeep(target: Json, source: Json): Json {
  const merged: Json = { ...target };
  for (const [key, value] of Object.entries(source)) merged[key] = isObject(value) && isObject(merged[key]) ? mergeDeep(merged[key] as Json, value) : value;
  return merged;
}

/** A reference to a key, as OpenCode fills it in: `{env:NAME}` or `{file:path}`. */
const REFERENCE = /\{(?:env|file):[^}]*\}/g;
/** A name under which a value is a key. */
const SECRET_NAME = /key|token|secret|password|passwd|credential|authorization|auth|cookie|session/i;

/**
 * Where in a provider a key is written down itself, as a path of names, or null. The value is never part of
 * the answer: a person may read it on a screen that others see. Strict on purpose, because a copy would put the
 * key in the state of loep: under a name that says key, under headers, and wherever a value has the form of
 * a key, only a reference may stand.
 */
export function writtenKeyAt(value: unknown, path: string[] = []): string | null {
  if (typeof value === "string") {
    if (value.trim() === "") return null;
    const rest = value.replace(REFERENCE, "").trim();
    const name = path.at(-1) ?? "";
    const underHeaders = path.slice(0, -1).includes("headers");
    if (/:\/\/[^/\s@]+@/.test(value) || looksLikeKey(value)) return path.join(".");
    if (rest !== value.trim() && /^(?:Bearer|Basic|Token)?$/i.test(rest)) return null;
    if (SECRET_NAME.test(name)) return path.join(".");
    if (underHeaders && rest.length >= 16 && /\d/.test(rest) && /[A-Za-z]/.test(rest) && !/\s/.test(rest)) return path.join(".");
    return null;
  }
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) {
      const found = writtenKeyAt(item, [...path, String(index)]);
      if (found !== null) return found;
    }
    return null;
  }
  if (isObject(value)) {
    for (const [key, item] of Object.entries(value)) {
      const found = writtenKeyAt(item, [...path, key]);
      if (found !== null) return found;
    }
  }
  return null;
}

/** A `{file:...}` with a relative path means the folder of the file it was in; in the file of loep it would mean another. */
function absoluteFiles(value: unknown, dir: string): unknown {
  if (typeof value === "string") return value.replace(/\{file:([^}]*)\}/g, (whole, path: string) => (path.startsWith("~/") || isAbsolute(path) ? whole : `{file:${resolve(dir, path)}}`));
  if (Array.isArray(value)) return value.map((item) => absoluteFiles(item, dir));
  if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, absoluteFiles(item, dir)]));
  return value;
}

/** What loep takes from the OpenCode of the person for one model. */
export interface UserProvider {
  /** The id of the provider: what comes before the first slash of the model. */
  id: string;
  /** The entry of that provider in the configuration of the person, or null when OpenCode knows it itself. */
  definition: Json | null;
  /** The files it came from. */
  files: string[];
  /** Whether the configuration of the person loads plugins; those do not go along. */
  plugins: boolean;
}

/** A `{file:~/...}` with the home of the person written out, because OpenCode has another one in a run. */
export function homeFiles<T>(value: T, source: NodeJS.ProcessEnv = process.env): T {
  const home = source["HOME"] || homedir();
  if (typeof value === "string") return value.replace(/\{file:~\/([^}]*)\}/g, (_, path: string) => `{file:${join(home, path)}}`) as T;
  if (Array.isArray(value)) return value.map((item: unknown) => homeFiles(item, source)) as T;
  return isObject(value) ? (Object.fromEntries(Object.entries(value).map(([key, item]) => [key, homeFiles(item, source)])) as T) : value;
}

/**
 * The provider of a model in the global configuration of OpenCode of the person. An error when a file cannot
 * be read, or when a key is written in the provider itself. Neither message repeats a value of the file.
 */
export function readUserProvider(model: string, source: NodeJS.ProcessEnv = process.env): UserProvider {
  const id = model.slice(0, model.indexOf("/"));
  const dir = userConfigDir(source);
  let definition: Json | null = null;
  const files: string[] = [];
  let plugins = false;
  for (const name of CONFIG_FILES) {
    const file = join(dir, name);
    if (!existsSync(file)) continue;
    let parsed: unknown;
    try {
      // The message of the parser quotes the file, and that may hold a key.
      parsed = JSON.parse(plainJson(readFileSync(file, "utf8")));
    } catch {
      throw new Error(`loep kan ${file} niet lezen als JSON. Kijk het bestand na; OpenCode moet het ook kunnen lezen`);
    }
    if (!isObject(parsed)) continue;
    if (Array.isArray(parsed["plugin"]) && parsed["plugin"].length > 0) plugins = true;
    const providers = parsed["provider"];
    if (!isObject(providers) || !isObject(providers[id])) continue;
    definition = mergeDeep(definition ?? {}, absoluteFiles(providers[id], dir) as Json);
    files.push(file);
  }
  for (const folder of ["plugin", "plugins"]) {
    try {
      if (readdirSync(join(dir, folder)).some((name) => /\.(?:[cm]?js|[cm]?ts)$/.test(name))) plugins = true;
    } catch {
      // No such folder.
    }
  }
  if (definition !== null) {
    const at = writtenKeyAt(definition);
    if (at !== null) {
      throw new Error(
        `in je configuratie van OpenCode staat bij provider ${id} een sleutel zelf (bij ${at}). loep neemt die niet over in een onderzoek. Zet daar een verwijzing neer, zoals {env:NAAM}, en geef NAAM mee met pass-env, of log in met opencode auth login`,
      );
    }
  }
  return { id, definition, files, plugins };
}

/** What a person should know about `~/.opencode`: without the fence OpenCode reads it, and loep cannot keep it out. */
export function homeOpencodeNl(source: NodeJS.ProcessEnv = process.env): string | null {
  if (!fenceIsOff(source)) return null;
  const dir = join(source["HOME"] || homedir(), ".opencode");
  const found = ["opencode.json", "opencode.jsonc", "plugin", "plugins", "agent", "agents", "command", "commands", "mode", "modes", "skill", "skills"].filter((name) => existsSync(join(dir, name)));
  return found.length === 0 ? null : `In ~/.opencode staat ${found.join(", ")}. Zonder grens leest OpenCode die map ook in een onderzoek, en loep kan dat niet tegenhouden. Haal daar weg wat niet in een onderzoek hoort.`;
}

/** What `loep setup` tells about the provider it takes over, before the model is asked. */
export function takeoverNl(model: string, source: NodeJS.ProcessEnv = process.env): string {
  const provider = readUserProvider(model, source);
  const lines: string[] = [];
  if (provider.definition === null) {
    lines.push(`Provider ${provider.id} staat niet in je configuratie van OpenCode. In een onderzoek werkt hij alleen als OpenCode hem zelf kent, met je inlog van opencode auth login.`);
  } else {
    const name = model.slice(model.indexOf("/") + 1);
    const models = isObject(provider.definition["models"]) ? provider.definition["models"] : {};
    const limit = isObject(models[name]) && isObject((models[name] as Json)["limit"]) ? ((models[name] as Json)["limit"] as Json) : null;
    const limitNl = limit === null ? "zonder grens voor dit model" : `met voor dit model een grens van ${String(limit["context"] ?? "?")} tokens context en ${String(limit["output"] ?? "?")} tokens antwoord`;
    lines.push(`loep neemt provider ${provider.id} over uit je configuratie van OpenCode, ${limitNl}. De rest van je configuratie gaat niet mee in een onderzoek.`);
  }
  if (provider.plugins) lines.push("Je configuratie van OpenCode laadt plugins. Die gaan niet mee. Heeft je provider er een nodig, dan antwoordt het model hieronder niet.");
  const home = homeOpencodeNl(source);
  if (home !== null) lines.push(home);
  return `${lines.join("\n")}\n`;
}
