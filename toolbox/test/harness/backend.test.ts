import "./no-fence.ts";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { agentArgs, backendOfLine, choiceProblemNl, finalTextOf, leaderEnvOf, notReadyNl, probeArgs, probeEnvOf, programOf, regieArgs, regieEnv, regieEnvOf, sameChoice, stepOf, toChoice, transcriptText, type Choice, type RawChoice } from "../../src/harness/backend.ts";
import { tempDir } from "../temp-dir.ts";

/*
 * A person writes the agent and the model down; loep checks them and passes them along, and never picks
 * another. What differs between claude and opencode is the command line, the environment and the stream;
 * these tests hold those three, so a run says which step it is on whichever agent answers.
 */

const CLAUDE: Choice = { agent: "claude", model: "een-model", command: null, passEnv: [] };
const OPENCODE: Choice = { agent: "opencode", model: "provider/een-model", command: null, passEnv: [] };
/** A data folder of OpenCode as openDataHome gives it; regieEnvOf only passes it on. */
const DATA = "/tmp/loep-data-van-een-proces";

/** A PATH with only the programs named, so `which` finds what this test wants it to find. */
function pathWith(...names: string[]): string {
  const dir = tempDir("backend-path-");
  for (const name of names) {
    writeFileSync(join(dir, name), "#!/bin/sh\nexit 0\n");
    chmodSync(join(dir, name), 0o755);
  }
  // `which` itself comes from the system, so the system stays on the path.
  return `${dir}:/usr/bin:/bin`;
}

test("een keuze is een bekende agent met een model, en anders zegt loep wat eraan schort (#787)", () => {
  const problem = (raw: Partial<RawChoice>): string | null => choiceProblemNl({ ...OPENCODE, ...raw });
  assert.equal(problem({}), null);
  assert.equal(problem({ agent: "", model: "" }), "agent en model ontbreken");
  assert.equal(problem({ agent: "" }), "agent ontbreekt");
  assert.equal(problem({ model: "" }), "model ontbreekt");
  assert.match(problem({ agent: "codex" }) ?? "", /kies uit opencode, claude/);
  // Wat wordt geweigerd kan een sleutel zijn die op de verkeerde regel staat.
  for (const wrong of [{ agent: "geheim-123" }, { model: "geheim-123" }, { command: "SLEUTEL=geheim-123 start" }, { command: "SLEUTEL=geheim-123" }, { agent: "claude", model: "sk-geheim-123456" }, { command: "sk-geheim-123456" }, { model: "provider/sk-geheim-123456" }]) assert.doesNotMatch(problem(wrong) ?? "geheim", /geheim/);
  for (const model of ["een-model", "/een-model", "provider/", "provider/een model"]) assert.match(problem({ model }) ?? "", /provider\/model/, model);
  assert.equal(problem({ model: "provider/groep/een-model" }), null);
  assert.equal(problem({ agent: "claude", model: "een-model" }), null);
  assert.equal(problem({ command: "/opt/eigen/start-agent" }), null);
  for (const command of ["", "start --snel", "./start", "map/start"]) assert.match(problem({ command }) ?? "", /één programma/, command);
  assert.throws(() => toChoice({ ...OPENCODE, model: "" }), /model ontbreekt/);
});

test("een sleutel die per ongeluk in pass-env staat, herhaalt loep niet (#787)", () => {
  assert.equal(choiceProblemNl({ ...OPENCODE, passEnv: ["MISTRAL_API_KEY", "_EIGEN2"] }), null);
  for (const pasted of ["sk-geheim-123", "SLEUTEL=geheim-123", "geheim123abc", ""]) {
    const problem = choiceProblemNl({ ...OPENCODE, passEnv: [pasted] }) ?? "";
    assert.match(problem, /alleen de naam/);
    assert.doesNotMatch(problem, /geheim/);
  }
});

test("een eigen startcommando heeft de agent zelf ook nodig (#787)", () => {
  const script: Choice = { ...OPENCODE, command: "start-agent" };
  assert.equal(programOf(OPENCODE), "opencode");
  assert.equal(programOf(script), "start-agent");
  assert.equal(notReadyNl(script, { PATH: pathWith("start-agent", "opencode", "rg") }), null);
  assert.equal(notReadyNl(script, { PATH: pathWith("start-agent", "claude") }), "opencode is niet gevonden; ook met een eigen command moet de agent zelf er zijn");
  assert.equal(notReadyNl(script, { PATH: pathWith("opencode") }), "het programma bij command is niet gevonden");
});

test("de regie, elke agent en de proef krijgen het model van de run mee (#787)", () => {
  for (const choice of [CLAUDE, OPENCODE]) {
    for (const args of [regieArgs(choice, "prompt", "/runs/voorbeeld"), agentArgs(choice, "prompt", "/runs/voorbeeld"), probeArgs(choice, "prompt")]) {
      assert.equal(args.filter((arg) => arg === "--model").length, 1, choice.agent);
      assert.equal(args[args.indexOf("--model") + 1], choice.model, choice.agent);
    }
  }
  // Dit script kiest zijn sleutel en het model van subagents op deze variabele, wat er ook op de commandoregel staat.
  assert.equal(regieEnvOf({ ...CLAUDE, command: "/opt/bin/vlam-claude" }, {})["VLAM_CLAUDE_MODEL"], "een-model");
  assert.equal(regieEnvOf(CLAUDE, { VLAM_CLAUDE_MODEL: "ander-model" })["VLAM_CLAUDE_MODEL"], undefined);
  // Deze geven een vastgelegde modelnaam zoals opus een andere betekenis.
  const routed = regieEnvOf(CLAUDE, { ANTHROPIC_MODEL: "x", ANTHROPIC_DEFAULT_OPUS_MODEL: "x", ANTHROPIC_API_KEY: "sleutel" });
  assert.deepEqual([routed["ANTHROPIC_MODEL"], routed["ANTHROPIC_DEFAULT_OPUS_MODEL"], routed["ANTHROPIC_API_KEY"]], [undefined, undefined, "sleutel"]);
});

test("een variabele die er niet is wordt met haar plaats genoemd, want de naam kan een sleutel zijn (#787)", () => {
  const choice: Choice = { ...CLAUDE, passEnv: ["EEN_SLEUTEL", "AB3DE5FG7HJ9KL1MN3PQ"] };
  const env = { PATH: pathWith("claude"), EEN_SLEUTEL: "x" };
  assert.equal(notReadyNl(choice, env), "de variabele op plaats 2 van pass-env staat niet in je omgeving");
  assert.equal(notReadyNl({ ...choice, passEnv: ["EEN_SLEUTEL"] }, env), null);
});

test("alleen de variabelen die de gebruiker noemt gaan mee, en de mappen van loep gaan voor (#787)", () => {
  const source = { PATH: "/usr/bin:/bin", MISTRAL_API_KEY: "sleutel", GITHUB_TOKEN: "token", CLAUDE_CONFIG_DIR: "/van-de-persoon" };
  const env = regieEnvOf({ ...CLAUDE, passEnv: ["MISTRAL_API_KEY", "CLAUDE_CONFIG_DIR", "BESTAAT_NIET"] }, source);
  assert.equal(env["MISTRAL_API_KEY"], "sleutel");
  assert.equal(env["GITHUB_TOKEN"], undefined);
  assert.notEqual(env["CLAUDE_CONFIG_DIR"], "/van-de-persoon");
  assert.equal("BESTAAT_NIET" in env, false);
  assert.equal(regieEnvOf(OPENCODE, source, DATA)["MISTRAL_API_KEY"], undefined);
});

test("Claude Code stuurt in een onderzoek geen gebruiksgegevens, ook niet als de gebruiker dat wil doorgeven (#194)", () => {
  const name = "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC";
  assert.equal(regieEnvOf(CLAUDE, {})[name], "1");
  assert.equal(regieEnvOf({ ...CLAUDE, passEnv: [name] }, { [name]: "" })[name], "1");
  assert.equal(regieEnvOf({ ...CLAUDE, command: "/opt/bin/vlam-claude" }, {})[name], "1");
  // De proef vooraf start dezelfde agent.
  assert.equal(probeEnvOf(CLAUDE, {})[name], "1");
  assert.equal(regieEnvOf(OPENCODE, {}, DATA)[name], undefined);
});

test("de commandoregel van de regie verschilt per agent, en de weigeringen zijn er bij allebei", () => {
  const claude = regieArgs(CLAUDE, "prompt", "/runs/voorbeeld");
  assert.equal(claude[0], "-p");
  assert.equal(claude[claude.indexOf("--output-format") + 1], "stream-json");
  assert.equal(claude[claude.indexOf("--add-dir") + 1], "/runs/voorbeeld");
  const denials = claude.slice(claude.indexOf("--disallowedTools") + 1);
  assert.ok(denials.includes("WebFetch"));

  const opencode = regieArgs(OPENCODE, "prompt", "/runs/voorbeeld");
  assert.deepEqual(opencode.slice(0, 3), ["run", "--format", "json"]);
  // Zonder deze vlag zou een vraag om toestemming de run laten hangen: er is niemand om te antwoorden.
  assert.ok(!opencode.includes("--auto"));
  // Het gesprek wordt samengevat, dus de opdracht staat er niet in.
  assert.match(opencode.at(-1) ?? "", /systeemopdracht/);
});

test("de omgeving van opencode is een laag over de configuratie van de gebruiker", () => {
  const home = tempDir("backend-home-");
  const before = process.env["LOEP_HOME"];
  process.env["LOEP_HOME"] = home;
  try {
    const env = regieEnvOf(OPENCODE, process.env, DATA);
    const path = String(env["OPENCODE_CONFIG"]);
    assert.match(path, new RegExp(`^${join(home, ".loep", "opencode")}/opencode-[0-9a-f]{12}\\.json$`));
    const read = (from: NodeJS.ProcessEnv) => JSON.parse(readFileSync(String(from["OPENCODE_CONFIG"]), "utf8")) as { skills?: unknown; instructions?: string[]; permission: Record<string, unknown> };
    const config = read(env);
    // Een skill van loep start een onderzoek, dus geen agent in een onderzoek ziet er een.
    assert.equal(config.skills, undefined);
    assert.equal(config.permission["skill"], "deny");
    // Alleen de regie krijgt een opdracht in haar systeemopdracht, en zij start geen agents buiten loep om.
    assert.equal(config.instructions, undefined);
    const leader = read(leaderEnvOf(OPENCODE, "/map/opdracht.md", process.env, DATA));
    assert.deepEqual(leader.instructions, ["/map/opdracht.md"]);
    assert.equal(leader.permission["task"], "deny");
    assert.equal(leader.permission["skill"], "deny");
    // De site blijft buiten: geen webfetch, geen websearch, en de gewone vormen van een eigen verzoek.
    assert.equal(config.permission["webfetch"], "deny");
    assert.equal(config.permission["websearch"], "deny");
    assert.deepEqual((config.permission["bash"] as Record<string, string>)["curl*"], "deny");
    // Een agent schrijft in de run, en die staat naast zijn werkmap en niet eronder.
    assert.equal(config.permission["external_directory"], "allow");
    // Er staat geen sleutel in het bestand: de provider en het model komen uit de configuratie van de gebruiker.
    assert.equal(JSON.stringify(config).includes("apiKey"), false);
    assert.equal(env["CLAUDE_CONFIG_DIR"], undefined);
  } finally {
    if (before === undefined) delete process.env["LOEP_HOME"];
    else process.env["LOEP_HOME"] = before;
  }
});

test("de stream van opencode leest dezelfde stappen als die van claude", () => {
  const bash = (command: string): string => JSON.stringify({ type: "tool_use", part: { tool: "bash", state: { input: { command } } } });
  assert.equal(stepOf("opencode", bash("node /x/toolbox/src/cli.ts audit check-gate --run /r")), "check-gate");
  assert.equal(stepOf("opencode", bash("ls /r")), null);
  assert.equal(stepOf("opencode", JSON.stringify({ type: "tool_use", part: { tool: "task", state: { input: {} } } })), "subagent");
  assert.equal(stepOf("opencode", '{"type":"step_start"}'), "gestart");
  assert.equal(stepOf("opencode", "geen json"), null);

  const text = JSON.stringify({ type: "text", part: { text: "De run is klaar." } });
  assert.equal(transcriptText("opencode", text), "De run is klaar.");
  assert.equal(transcriptText("opencode", JSON.stringify({ type: "tool_use", part: { tool: "bash", state: { input: {} } } })), "[bash]");
  // opencode sluit elke stap zelf af met een step_finish; die regel zegt een mens niets (#748).
  assert.equal(transcriptText("opencode", JSON.stringify({ type: "step_finish", part: { reason: "tool-calls" } })), "");
});

test("het antwoord van een agent komt uit de laatste tekst, niet uit het hele spoor", () => {
  const opencode = [
    JSON.stringify({ type: "step_start" }),
    JSON.stringify({ type: "text", part: { text: "Ik ga kijken." } }),
    JSON.stringify({ type: "tool_use", part: { tool: "bash", state: { input: { command: "ls" } } } }),
    JSON.stringify({ type: "step_start" }),
    JSON.stringify({ type: "text", part: { text: "{\"phase\":\"done\"}" } }),
  ].join("\n");
  assert.equal(finalTextOf("opencode", opencode), '{"phase":"done"}');

  const claude = [JSON.stringify({ type: "system", subtype: "init" }), JSON.stringify({ type: "result", result: "klaar" })].join("\n");
  assert.equal(finalTextOf("claude", claude), "klaar");
  assert.equal(finalTextOf("claude", JSON.stringify({ type: "system", subtype: "init" })), null);
  assert.equal(finalTextOf("opencode", ""), null);
});

test("een agent van de golven krijgt dezelfde rechten als de regie", () => {
  const claude = agentArgs(CLAUDE, "prompt", "/runs/voorbeeld");
  assert.equal(claude[claude.indexOf("--output-format") + 1], "json");
  assert.ok(claude.includes("--add-dir"));
  const opencode = agentArgs(OPENCODE, "prompt", "/runs/voorbeeld");
  assert.equal(opencode.at(-1), "prompt");
});

test("de overlay staat op een map die alleen de gebruiker leest", () => {
  const home = tempDir("backend-mode-");
  const before = process.env["LOEP_HOME"];
  process.env["LOEP_HOME"] = home;
  try {
    mkdirSync(join(home, ".loep"), { recursive: true });
    const env = regieEnvOf(OPENCODE, process.env, DATA);
    const dir = dirname(String(env["OPENCODE_CONFIG"]));
    assert.equal(dir, join(home, ".loep", "opencode"));
  } finally {
    if (before === undefined) delete process.env["LOEP_HOME"];
    else process.env["LOEP_HOME"] = before;
  }
});

test("een fout van het model is geen antwoord, bij beide agents", () => {
  // claude meldt een fout van het model als resultaat; de boodschap staat in `result`, en het is geen antwoord.
  assert.equal(finalTextOf("claude", JSON.stringify({ type: "result", is_error: true, result: "API Error: limiet bereikt" })), null);
  assert.equal(finalTextOf("opencode", JSON.stringify({ type: "error", error: "limiet bereikt" })), null);
});

test("een transcript leest ook als niemand zegt welke agent het schreef", () => {
  assert.equal(backendOfLine(JSON.stringify({ type: "tool_use", part: { tool: "bash" } })), "opencode");
  assert.equal(backendOfLine(JSON.stringify({ type: "assistant", message: { content: [] } })), "claude");
  assert.equal(backendOfLine("geen json"), "claude");
});

test("de regie krijgt wat ze nodig heeft en niet de rest van de omgeving (#741)", () => {
  const env = regieEnv({
    PATH: "/usr/bin:/bin",
    HOME: "/Users/voorbeeld",
    LANG: "nl_NL.UTF-8",
    LC_ALL: "nl_NL.UTF-8",
    HTTPS_PROXY: "http://proxy.intern:3128",
    SSH_AUTH_SOCK: "/tmp/agent.sock",
    PLAYWRIGHT_BROWSERS_PATH: "/opt/browsers",
    LOEP_HOME: "/tmp/onderzoeken",
    LOEP_IMAP_USER: "onderzoek",
    LOEP_IMAP_PASSWORD: "wachtwoord",
    LOEP_IMAP_ADDRESS: "onderzoek@voorbeeld.nl",
    LOEP_VOICEOVER: "off",
    LOEP_VOICEOVER_VM: "schermlezer",
    ANTHROPIC_AUTH_TOKEN: "sleutel",
    VLAM_KEY: "sleutel",
    // Wat niet mee mag: een token van de persoon, ook als hij in deze sessie staat.
    GITHUB_TOKEN: "ghp_voorbeeld",
    NPM_TOKEN: "npm_voorbeeld",
    AWS_SECRET_ACCESS_KEY: "aws_voorbeeld",
    CLAUDE_CODE_MESSAGING_TOKEN: "token-van-deze-sessie",
    "CUSTOM_SECRET": "geheim",
  });
  assert.equal(env["PATH"], "/usr/bin:/bin");
  assert.equal(env["HOME"], "/Users/voorbeeld");
  assert.equal(env["LC_ALL"], "nl_NL.UTF-8");
  assert.equal(env["HTTPS_PROXY"], "http://proxy.intern:3128");
  assert.equal(env["SSH_AUTH_SOCK"], "/tmp/agent.sock");
  assert.equal(env["PLAYWRIGHT_BROWSERS_PATH"], "/opt/browsers");
  // Waar de runs staan, en de mailbox die de regie zelf opent.
  assert.equal(env["LOEP_HOME"], "/tmp/onderzoeken");
  assert.equal(env["LOEP_IMAP_USER"], "onderzoek");
  assert.equal(env["LOEP_IMAP_PASSWORD"], "wachtwoord");
  assert.equal(env["LOEP_IMAP_ADDRESS"], "onderzoek@voorbeeld.nl");
  // De schermlezer is een meetinstrument als de rest: verzet de persoon hem, dan moet een run dat weten.
  assert.equal(env["LOEP_VOICEOVER"], "off");
  assert.equal(env["LOEP_VOICEOVER_VM"], "schermlezer");
  assert.equal(env["ANTHROPIC_AUTH_TOKEN"], "sleutel");
  assert.equal(env["VLAM_KEY"], "sleutel");
  for (const name of ["GITHUB_TOKEN", "NPM_TOKEN", "AWS_SECRET_ACCESS_KEY", "CLAUDE_CODE_MESSAGING_TOKEN", "CUSTOM_SECRET"]) {
    assert.equal(env[name], undefined, `${name} hoort niet in de omgeving van een regie`);
  }
});

test("regieEnvOf filtert de omgeving en zet daarna de eigen mappen (#741)", () => {
  const home = tempDir("backend-filter-");
  const before = process.env["LOEP_HOME"];
  process.env["LOEP_HOME"] = home;
  try {
    const source = { PATH: "/usr/bin:/bin", GITHUB_TOKEN: "ghp_voorbeeld", CLAUDE_CONFIG_DIR: "/van-de-persoon", OPENCODE_CONFIG: "/van-de-persoon" };
    const claude = regieEnvOf(CLAUDE, source);
    assert.equal(claude["PATH"], "/usr/bin:/bin");
    assert.equal(claude["GITHUB_TOKEN"], undefined, "een token van de persoon komt ook via regieEnvOf niet mee");
    assert.equal(claude["CLAUDE_CONFIG_DIR"], join(home, ".loep", "claude-home"));
    const opencode = regieEnvOf(OPENCODE, source, DATA);
    assert.equal(opencode["GITHUB_TOKEN"], undefined);
    assert.equal(dirname(String(opencode["OPENCODE_CONFIG"])), join(home, ".loep", "opencode"));
  } finally {
    if (before === undefined) delete process.env["LOEP_HOME"];
    else process.env["LOEP_HOME"] = before;
    rmSync(home, { recursive: true, force: true });
  }
});

test("loep zet afbeeldingen alleen aan voor het gekozen model, in zijn eigen laag (#799)", () => {
  const home = tempDir("backend-images-");
  const before = process.env["LOEP_HOME"];
  process.env["LOEP_HOME"] = home;
  try {
    // A person without an OpenCode configuration of their own, whatever this machine has.
    const source = { PATH: "/usr/bin:/bin", HOME: home, XDG_CONFIG_HOME: join(home, "xdg") };
    const read = (env: NodeJS.ProcessEnv): { provider?: unknown; permission: Record<string, unknown> } => JSON.parse(readFileSync(String(env["OPENCODE_CONFIG"]), "utf8")) as never;
    const choice: Choice = { ...OPENCODE, model: "vlam/groep/een-model", images: true };
    const models = { "groep/een-model": { attachment: true, modalities: { input: ["text", "image"], output: ["text"] } } };
    assert.deepEqual(read(regieEnvOf(choice, source, DATA)).provider, { vlam: { models } });
    assert.equal("provider" in read(regieEnvOf(OPENCODE, source, DATA)), false);
    // Twee sites met een andere keuze kunnen tegelijk draaien en overschrijven elkaars laag niet.
    assert.notEqual(regieEnvOf(choice, source, DATA)["OPENCODE_CONFIG"], regieEnvOf(OPENCODE, source, DATA)["OPENCODE_CONFIG"]);
    assert.equal(regieEnvOf(choice, source, DATA)["OPENCODE_CONFIG"], regieEnvOf(choice, source, DATA)["OPENCODE_CONFIG"]);
    // De vraag vooraf ziet het model net zo, en mag alleen een bestand openen.
    const asked = read(probeEnvOf(choice, source, DATA));
    assert.deepEqual(asked.provider, { vlam: { models } });
    // Als regels van een eigen agent: die komen na alle regels van de gebruiker, in welke volgorde die ook staan.
    const args = probeArgs(choice, "vraag");
    const name = args[args.indexOf("--agent") + 1]!;
    const rules = (asked as { agent?: Record<string, { mode: string; permission: Record<string, string> }> }).agent?.[name];
    assert.equal(rules?.mode, "primary");
    assert.deepEqual(Object.entries(rules?.permission ?? {}), [["*", "deny"], ["read", "allow"], ["external_directory", "allow"]]);
    assert.equal("agent" in read(regieEnvOf(choice, source, DATA)), false);
    assert.equal(regieArgs(choice, "prompt", "/runs/voorbeeld").includes("--agent"), false);
    // Een laag die iemand weggooit, komt terug.
    rmSync(join(home, ".loep"), { recursive: true });
    assert.deepEqual(read(regieEnvOf(choice, source, DATA)).provider, { vlam: { models } });
    assert.equal(read(regieEnvOf(choice, source, DATA)).permission["edit"], "allow");
    const claude = probeArgs(CLAUDE, "vraag");
    assert.equal(claude[claude.indexOf("--tools") + 1], "Read");
  } finally {
    if (before === undefined) delete process.env["LOEP_HOME"];
    else process.env["LOEP_HOME"] = before;
    rmSync(home, { recursive: true, force: true });
  }
  // Een run houdt haar instelling, want zonder beeld zijn haar oordelen andere oordelen.
  assert.equal(sameChoice(OPENCODE, { ...OPENCODE, images: false }), true);
  assert.equal(sameChoice(OPENCODE, { ...OPENCODE, images: true }), false);
  assert.equal(choiceProblemNl({ ...OPENCODE, images: true }), null);
  assert.equal(choiceProblemNl({ ...OPENCODE, images: null }), "images is true of false");
  assert.match(choiceProblemNl({ ...CLAUDE, images: true }) ?? "", /alleen voor opencode/);
  assert.deepEqual(toChoice({ ...OPENCODE, images: false }), OPENCODE);
});

test("een regie houdt de poort en de map van de verzoekpoort, zodat audit waves onder haar dezelfde poort gebruikt", () => {
  const kept = regieEnv({ LOEP_GATE_PORT: "47900", LOEP_GATE_DIR: "/srv/poort", GEHEIM: "x" });
  assert.deepEqual(kept, { LOEP_GATE_PORT: "47900", LOEP_GATE_DIR: "/srv/poort" });
});
