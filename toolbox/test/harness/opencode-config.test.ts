import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { probeEnvOf, regieEnvOf, type Choice } from "../../src/harness/backend.ts";
import { tempDir } from "../temp-dir.ts";
import { openDataHome, removeDataHome, USER_DATA_HOME_ENV } from "../../src/harness/opencode-data.ts";
import { homeFiles, homeOpencodeNl, ownConfigHome, plainJson, readUserProvider, takeoverNl, USER_CONFIG_HOME_ENV, writtenKeyAt } from "../../src/harness/opencode-config.ts";

/*
 * OpenCode in an audit runs on a configuration of loep (#802). Plugins, MCP servers, agents, instructions and
 * permissions of the person stay out; the provider of the chosen model comes along, without keys, with the
 * limits of its models. These tests hold both halves, with a configuration of a person in a folder of their own.
 */

const VLAM: Choice = { agent: "opencode", model: "vlam/vlam-code-vast", command: null, passEnv: [] };
/** A data folder of OpenCode as openDataHome gives it; regieEnvOf only passes it on. */
const DATA = "/tmp/loep-data-van-een-proces";

/** A configuration of OpenCode as a person can have it: comments, a trailing comma, and much that is not for a run. */
const PERSON = `{
  // The provider of the person, with a key in a variable and the limit of the model.
  "$schema": "https://opencode.ai/config.json",
  "provider": {
    "vlam": {
      "npm": "@ai-sdk/openai-compatible",
      "options": { "baseURL": "https://vlam.voorbeeld/v1", "apiKey": "{env:VLAM_KEY}", "headers": { "Authorization": "Bearer {env:VLAM_KEY}" } },
      "models": {
        "vlam-code-vast": { "name": "code", "limit": { "context": 240000, "output": 32000 } },
      },
    },
    "ander": { "options": { "apiKey": "{env:ANDER_KEY}" } },
  },
  /* All of this stays out of a run. */
  "plugin": ["./plugins/eigen.js"],
  "mcp": { "eigen": { "type": "local", "command": ["eigen-mcp"] } },
  "agent": { "build": { "permission": { "read": "deny" } } },
  "permission": { "bash": "ask" },
  "instructions": ["~/eigen-regels.md"],
  "model": "ander/een-model",
}
`;

interface Place {
  home: string;
  loep: string;
  userXdg: string;
  source: NodeJS.ProcessEnv;
  done: () => void;
}

/** A home of loep, a home of the person and a configuration folder of OpenCode of the person, all in a temporary folder. */
function place(config: string = PERSON): Place {
  const root = realpathSync(tempDir("opencode-config-"));
  const home = join(root, "thuis");
  const loep = join(root, "loep");
  const userXdg = join(root, "xdg");
  mkdirSync(join(userXdg, "opencode", "plugins"), { recursive: true });
  mkdirSync(home, { recursive: true });
  writeFileSync(join(userXdg, "opencode", "opencode.jsonc"), config);
  writeFileSync(join(userXdg, "opencode", "plugins", "eigen.js"), "export const Eigen = async () => ({});\n");
  const before = process.env["LOEP_HOME"];
  process.env["LOEP_HOME"] = loep;
  const source: NodeJS.ProcessEnv = { PATH: "/usr/bin:/bin", HOME: home, XDG_CONFIG_HOME: userXdg, VLAM_KEY: "geheim-uit-de-omgeving" };
  return {
    home,
    loep,
    userXdg,
    source,
    done: () => {
      if (before === undefined) delete process.env["LOEP_HOME"];
      else process.env["LOEP_HOME"] = before;
      rmSync(root, { recursive: true, force: true });
    },
  };
}

const configOf = (env: NodeJS.ProcessEnv): Record<string, unknown> => JSON.parse(readFileSync(String(env["OPENCODE_CONFIG"]), "utf8")) as Record<string, unknown>;

test("OpenCode krijgt een eigen configuratiemap, en de opdrachten van een agent die van de gebruiker (#802)", () => {
  const at = place();
  try {
    const env = regieEnvOf(VLAM, at.source, DATA);
    // OpenCode reads its global configuration in $XDG_CONFIG_HOME/opencode; that is now the folder of loep.
    assert.equal(env["XDG_CONFIG_HOME"], join(at.loep, ".loep", "opencode", "xdg"));
    assert.equal(env["XDG_CONFIG_HOME"], ownConfigHome());
    // What OpenCode reads besides the configuration: a folder above, ~/.claude and ~/.agents.
    assert.equal(env["OPENCODE_DISABLE_PROJECT_CONFIG"], "1");
    assert.equal(env["OPENCODE_DISABLE_CLAUDE_CODE"], "1");
    assert.equal(env["OPENCODE_DISABLE_EXTERNAL_SKILLS"], "1");
    // The data folder is the one of this process, and the commands of an agent get that of the person back.
    assert.equal(env["XDG_DATA_HOME"], DATA);
    assert.equal(env[USER_DATA_HOME_ENV], "");
    assert.equal(regieEnvOf(VLAM, { ...at.source, XDG_DATA_HOME: "/eigen/data" }, DATA)[USER_DATA_HOME_ENV], "/eigen/data");
    // Without a data folder of its own OpenCode does not start: it would write into the database of the person.
    assert.throws(() => regieEnvOf(VLAM, at.source), /eigen gegevensmap/);
    // A command of an agent gets the folder of the person back, through a plugin of loep.
    assert.equal(env[USER_CONFIG_HOME_ENV], at.userXdg);
    assert.match(readFileSync(join(ownConfigHome(), "opencode", "plugins", "loep-shell-env.js"), "utf8"), /"shell\.env"/);
    // Without an XDG_CONFIG_HOME of the person it is empty, which every program takes as none.
    assert.equal(regieEnvOf(VLAM, { ...at.source, XDG_CONFIG_HOME: undefined }, DATA)[USER_CONFIG_HOME_ENV], "");
    // A loep under an agent where the plugin did not work still finds the folder of the person.
    const nested = regieEnvOf(VLAM, { ...at.source, XDG_CONFIG_HOME: ownConfigHome(), [USER_CONFIG_HOME_ENV]: at.userXdg }, DATA);
    assert.equal(nested[USER_CONFIG_HOME_ENV], at.userXdg);
    assert.equal(nested["XDG_CONFIG_HOME"], ownConfigHome());
    // The question before a run is kept apart in the same way.
    assert.equal(probeEnvOf(VLAM, at.source, DATA)["XDG_CONFIG_HOME"], ownConfigHome());
    // Claude Code has a folder of its own and gets none of this.
    assert.equal(regieEnvOf({ ...VLAM, agent: "claude", model: "opus" }, at.source)["OPENCODE_DISABLE_PROJECT_CONFIG"], undefined);
  } finally {
    at.done();
  }
});

/** What a command of an agent sees of `names`, with the plugin of loep run the way OpenCode runs it in `env`. */
async function commandSees(env: NodeJS.ProcessEnv, names: string[]): Promise<Record<string, string>> {
  const plugin = join(ownConfigHome(), "opencode", "plugins", "loep-shell-env.js");
  const { LoepShellEnvironment } = (await import(`${pathToFileURL(plugin).href}?${Math.random()}`)) as { LoepShellEnvironment: () => Promise<Record<string, (input: unknown, output: { env: Record<string, string | undefined> }) => Promise<void>>> };
  const output: { env: Record<string, string | undefined> } = { env: {} };
  const before = process.env;
  // The plugin reads the environment of OpenCode itself.
  process.env = { ...env };
  try {
    await (await LoepShellEnvironment())["shell.env"]!({}, output);
  } finally {
    process.env = before;
  }
  // As OpenCode 1.18 builds the environment of a command: its own, with the plugin over it.
  const script = names.map((name) => `echo "${name}=\${${name}-<geen>}"`).join("; ");
  const said = spawnSync("sh", ["-c", script], { env: { ...env, ...output.env } as NodeJS.ProcessEnv, encoding: "utf8" }).stdout;
  return Object.fromEntries(said.trim().split("\n").map((line) => line.split("=", 2) as [string, string]));
}

test("een commando van een agent krijgt de mappen van de gebruiker terug, of geen, en nooit een lege (#802)", async () => {
  const at = place();
  try {
    const names = ["XDG_CONFIG_HOME", "XDG_DATA_HOME"];
    const own = regieEnvOf(VLAM, { ...at.source, XDG_DATA_HOME: join(at.home, "data") }, DATA);
    assert.deepEqual(await commandSees(own, names), { XDG_CONFIG_HOME: at.userXdg, XDG_DATA_HOME: join(at.home, "data") });
    // A person without the variables: the command has none, as outside loep, and not an empty one.
    const none = regieEnvOf(VLAM, { ...at.source, XDG_CONFIG_HOME: undefined, XDG_DATA_HOME: undefined }, DATA);
    assert.equal(none["XDG_DATA_HOME"], DATA);
    assert.deepEqual(await commandSees(none, names), { XDG_CONFIG_HOME: "<geen>", XDG_DATA_HOME: "<geen>" });
  } finally {
    at.done();
  }
});

test("van de configuratie van de gebruiker gaat alleen de provider van het model mee, met zijn grens (#802)", () => {
  const at = place();
  try {
    const config = configOf(regieEnvOf(VLAM, at.source, DATA));
    const provider = config["provider"] as Record<string, Record<string, unknown>>;
    assert.deepEqual(Object.keys(provider), ["vlam"]);
    const vlam = provider["vlam"]!;
    assert.equal(vlam["npm"], "@ai-sdk/openai-compatible");
    assert.deepEqual((vlam["models"] as Record<string, unknown>)["vlam-code-vast"], { name: "code", limit: { context: 240000, output: 32000 } });
    // The key stays a reference; the value from the environment never reaches the file.
    assert.equal((vlam["options"] as Record<string, unknown>)["apiKey"], "{env:VLAM_KEY}");
    assert.equal(JSON.stringify(config).includes("geheim-uit-de-omgeving"), false);
    // Plugins, MCP servers, agents, permissions, instructions and the default model of the person stay out.
    for (const key of ["plugin", "mcp", "instructions", "model"]) assert.equal(key in config, false, key);
    assert.equal("agent" in config, false);
    assert.equal((config["permission"] as Record<string, unknown>)["bash"] !== "ask", true);
    // With images: true the model takes images, and its limit stays.
    const seen = configOf(regieEnvOf({ ...VLAM, images: true }, at.source, DATA));
    const model = ((seen["provider"] as Record<string, Record<string, Record<string, Record<string, unknown>>>>)["vlam"]!["models"]!)["vlam-code-vast"]!;
    assert.deepEqual(model["limit"], { context: 240000, output: 32000 });
    assert.deepEqual(model["modalities"], { input: ["text", "image"], output: ["text"] });
    assert.equal(model["attachment"], true);
    // A provider OpenCode knows itself, and that is not in the configuration, gets no entry.
    assert.equal("provider" in configOf(regieEnvOf({ ...VLAM, model: "anthropic/een-model" }, at.source, DATA)), false);
  } finally {
    at.done();
  }
});

test("een run houdt de provider waarmee hij begon, ook als de configuratie verandert (#802)", () => {
  const at = place();
  try {
    const kept = readUserProvider(VLAM.model, at.source).definition;
    writeFileSync(join(at.userXdg, "opencode", "opencode.jsonc"), '{"provider":{"vlam":{"options":{"baseURL":"https://anders.voorbeeld/v1"}}}}');
    const config = configOf(regieEnvOf({ ...VLAM, opencodeProvider: kept }, at.source, DATA));
    assert.equal(((config["provider"] as Record<string, Record<string, Record<string, unknown>>>)["vlam"]!["options"]!)["baseURL"], "https://vlam.voorbeeld/v1");
    // Kept as none: then nothing, whatever the configuration says now.
    assert.equal("provider" in configOf(regieEnvOf({ ...VLAM, opencodeProvider: null }, at.source, DATA)), false);
  } finally {
    at.done();
  }
});

test("een sleutel die zelf in de provider staat, neemt loep niet over en noemt het niet (#802)", () => {
  for (const [options, where] of [
    [{ apiKey: "een-echte-sleutel" }, "options.apiKey"],
    [{ apiKey: "sk-abcdefghijklmnop" }, "options.apiKey"],
    [{ headers: { Authorization: "Bearer een-echte-sleutel" } }, "options.headers.Authorization"],
    [{ headers: { "X-Tenant": "a1b2c3d4e5f6g7h8i9j0" } }, "options.headers.X-Tenant"],
    [{ baseURL: "https://naam:een-echte-sleutel@vlam.voorbeeld/v1" }, "options.baseURL"],
  ] as const) {
    const at = place(JSON.stringify({ provider: { vlam: { options } } }));
    try {
      assert.equal(writtenKeyAt({ options }), where);
      assert.throws(
        () => readUserProvider(VLAM.model, at.source),
        (error: Error) => error.message.includes(`bij ${where}`) && error.message.includes("{env:NAAM}") && !/een-echte-sleutel|sk-abc|a1b2c3/.test(error.message),
      );
      // The start writes nothing either: no file of loep with the key in it.
      assert.throws(() => regieEnvOf(VLAM, at.source, DATA));
      assert.throws(() => takeoverNl(VLAM.model, at.source), /sleutel zelf/);
    } finally {
      at.done();
    }
  }
  // References, also in a header, and plain values are no key.
  assert.equal(writtenKeyAt({ options: { apiKey: "{env:VLAM_KEY}", headers: { Authorization: "Bearer {env:VLAM_KEY}", "HTTP-Referer": "https://loep.voorbeeld" }, baseURL: "https://vlam.voorbeeld/v1" } }), null);
  assert.equal(writtenKeyAt({ options: { apiKey: "{file:~/.vlam-sleutel}" } }), null);
});

test("een sleutel in een bestand naast de configuratie blijft dat bestand vinden (#802)", () => {
  const at = place(JSON.stringify({ provider: { vlam: { options: { apiKey: "{file:./sleutel.txt}", other: "{file:~/x}", abs: "{file:/etc/x}" } } } }));
  try {
    const options = readUserProvider(VLAM.model, at.source).definition?.["options"] as Record<string, string>;
    assert.equal(options["apiKey"], `{file:${join(at.userXdg, "opencode", "sleutel.txt")}}`);
    assert.equal(options["other"], "{file:~/x}");
    assert.equal(options["abs"], "{file:/etc/x}");
  } finally {
    at.done();
  }
});

test("loep setup zegt welke provider meegaat, en dat ~/.opencode zonder grens niet buiten blijft (#802)", () => {
  const at = place();
  try {
    const said = takeoverNl(VLAM.model, at.source);
    assert.match(said, /provider vlam over/);
    assert.match(said, /240000 tokens context en 32000 tokens antwoord/);
    assert.match(said, /plugins\. Die gaan niet mee/);
    const off = { ...at.source, LOEP_AGENT_FENCE: "off" };
    assert.equal(homeOpencodeNl(off), null);
    mkdirSync(join(at.home, ".opencode", "plugins"), { recursive: true });
    // The installer of OpenCode puts bin there itself; that is no configuration.
    mkdirSync(join(at.home, ".opencode", "bin"), { recursive: true });
    assert.match(takeoverNl(VLAM.model, off), /In ~\/\.opencode staat plugins\./);
    assert.doesNotMatch(takeoverNl(VLAM.model, at.source), /\.opencode/, "achter de grens leest OpenCode die map niet");
    assert.match(takeoverNl("anthropic/een-model", at.source), /Provider anthropic staat niet in je configuratie/);
  } finally {
    at.done();
  }
});

test("een commando van een agent krijgt de thuismap van de gebruiker terug, en een sleutelbestand in ~ blijft vindbaar", async () => {
  const at = place();
  try {
    const env = regieEnvOf(VLAM, at.source, DATA);
    const inside = { ...env, HOME: "/tmp/home", LOEP_USER_HOME: at.home, XDG_CACHE_HOME: `${at.home}/.cache`, LOEP_USER_XDG_CACHE_HOME: "" };
    assert.deepEqual(await commandSees(inside, ["HOME", "XDG_CACHE_HOME"]), { HOME: at.home, XDG_CACHE_HOME: "<geen>" });
    assert.deepEqual(homeFiles({ a: ["{file:~/sleutel}", "{env:X}", "{file:/etc/x}"], b: 1 }, { HOME: at.home }), { a: [`{file:${join(at.home, "sleutel")}}`, "{env:X}", "{file:/etc/x}"], b: 1 });
  } finally {
    at.done();
  }
});

test("JSON met commentaar en komma's aan het eind leest zoals OpenCode het leest", () => {
  assert.deepEqual(JSON.parse(plainJson('{\n // a\n "a": "x // y", /* b */ "b": [1, 2,],\n}')), { a: "x // y", b: [1, 2] });
  assert.deepEqual(JSON.parse(plainJson('{"a": "komma ,}", "b": "\\"/*"}')), { a: "komma ,}", b: '"/*' });
  // An error names the file, never what is in it.
  const at = place('{"provider": {"vlam": {"options": {"apiKey": "sk-abcdefghijklmnop"');
  try {
    assert.throws(() => readUserProvider(VLAM.model, at.source), (error: Error) => /niet lezen als JSON/.test(error.message) && !error.message.includes("sk-abc"));
  } finally {
    at.done();
  }
});

/** The OpenCode of this machine, if there is one: then what loep keeps out is checked with OpenCode itself. */
const opencode = spawnSync("opencode", ["--version"], { encoding: "utf8" }).status === 0;

test("OpenCode zelf ziet in een run alleen de configuratie van loep (#802)", { skip: !opencode && "opencode is niet geïnstalleerd", timeout: 600_000 }, () => {
  const at = place();
  try {
    // The skills of the person for Claude Code, which OpenCode reads otherwise.
    mkdirSync(join(at.home, ".claude", "skills", "eigen-skill"), { recursive: true });
    writeFileSync(join(at.home, ".claude", "skills", "eigen-skill", "SKILL.md"), "---\nname: eigen-skill\ndescription: van de gebruiker\n---\nniet in een run\n");
    const run = join(at.home, "run");
    mkdirSync(run);
    // A data and state folder of the person in the temporary folder, with a login, so the real ones stay out. The
    // caches are those of this machine: for a plugin OpenCode installs a package with npm, and with an empty
    // cache that takes a minute.
    const data = { XDG_DATA_HOME: join(at.home, "data"), XDG_STATE_HOME: join(at.home, "state"), XDG_CACHE_HOME: process.env["XDG_CACHE_HOME"] || join(homedir(), ".cache") };
    mkdirSync(join(data.XDG_DATA_HOME, "opencode"), { recursive: true });
    writeFileSync(join(data.XDG_DATA_HOME, "opencode", "auth.json"), JSON.stringify({ proefprovider: { type: "api", key: "geen-echte-sleutel" } }));
    const source = { ...at.source, ...data, PATH: process.env["PATH"] };
    const own = openDataHome(run, source);
    const env = { ...regieEnvOf(VLAM, source, own), OPENCODE_DISABLE_MODELS_FETCH: "1", OPENCODE_DISABLE_AUTOUPDATE: "1", npm_config_cache: process.env["npm_config_cache"] || join(homedir(), ".npm") };
    // OpenCode does not write everything to a pipe before it exits, to a file it does.
    const debug = (what: string): string => {
      const out = join(at.home, `${what}.json`);
      const fd = openSync(out, "w");
      try {
        const done = spawnSync("opencode", ["debug", what], { cwd: run, env, encoding: "utf8", timeout: 240_000, stdio: ["ignore", fd, "pipe"] });
        assert.equal(done.status, 0, done.stderr);
      } finally {
        closeSync(fd);
      }
      return readFileSync(out, "utf8");
    };
    const config = JSON.parse(debug("config")) as Record<string, unknown>;
    assert.deepEqual(Object.keys(config["provider"] as object), ["vlam"]);
    const vlam = (config["provider"] as Record<string, { models: Record<string, { limit?: unknown }> }>)["vlam"]!;
    assert.deepEqual(vlam.models["vlam-code-vast"]?.limit, { context: 240000, output: 32000 });
    assert.equal(config["mcp"] === undefined || Object.keys(config["mcp"] as object).length === 0, true);
    const plugins = (config["plugin"] ?? []) as string[];
    assert.equal(plugins.some((plugin) => plugin.includes("eigen")), false, "de plugin van de gebruiker draait niet mee");
    assert.equal(plugins.some((plugin) => plugin.includes("loep-shell-env")), true, "de plugin van loep wel");
    assert.equal(config["model"], undefined);
    const skills = debug("skill");
    assert.equal(skills.includes("eigen-skill"), false, "een skill van de gebruiker hoort niet in een run");
    assert.equal(skills.includes("nldd-a11y-audit"), false, "een skill van loep ook niet: die start een onderzoek");
    assert.equal(existsSync(join(at.userXdg, "opencode", "opencode.json")), false, "loep schrijft niets in de configuratie van de gebruiker");
    // OpenCode keeps its data in the folder of loep, and finds the login of the person through the link.
    const paths = debug("paths");
    assert.match(paths, new RegExp(`data\\s+${own.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/opencode`));
    const login = spawnSync("opencode", ["auth", "list"], { cwd: run, env, encoding: "utf8", timeout: 60_000 });
    assert.match(login.stdout, /proefprovider/);
    assert.equal(existsSync(join(data.XDG_DATA_HOME, "opencode", "opencode.db")), false, "de database van de gebruiker blijft onaangeroerd");
    removeDataHome(own);
    assert.equal(existsSync(own), false);
    assert.equal(existsSync(join(data.XDG_DATA_HOME, "opencode", "auth.json")), true, "de inlog van de gebruiker blijft staan");
  } finally {
    at.done();
  }
});
