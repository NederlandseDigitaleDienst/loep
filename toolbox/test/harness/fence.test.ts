import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer as createHttp, get as httpGet } from "node:http";
import { createServer, type AddressInfo, type Server } from "node:net";
import { dirname, join } from "node:path";
import { after, test, type TestContext } from "node:test";
import { fence, fenceProblemNl, SHIMS, type FenceOptions } from "../../src/harness/fence/fence.ts";
import { decide, endpointsOf, type Policy } from "../../src/harness/fence/policy.ts";
import { bwrapArgs, listeningSockets, seatbeltProfile } from "../../src/harness/fence/profile.ts";
import { modelProxy } from "../../src/harness/fence/proxy.ts";
import { isFenceNote } from "../../src/harness/fence/relay.ts";
import { fenceLeaksNl } from "../../src/harness/fence/trial.ts";
import { fenceCheck } from "../../src/harness/doctor.ts";
import { notReadyNl } from "../../src/harness/backend.ts";
import { isolationEnv } from "../../src/harness/opencode-config.ts";
import { probeProblemNl } from "../../src/harness/probe.ts";
import { lastErrorLine } from "../../src/harness/run.ts";
import { repoRoot, toolboxCli } from "../../src/harness/paths.ts";
import { openStarted } from "../../src/harness/started.ts";
import { runningLinesNl } from "../../src/commands/running.ts";
import { tempDir } from "../temp-dir.ts";
import { SEE } from "./see.ts";

/*
 * The fence, tried from the inside: a fake agent does what a manipulated one would, and the test looks outside at what
 * came of it. The walls need bubblewrap. On a machine without it those tests are skipped, except in the full check,
 * which installs it and sets CI: a fence that nobody tried must not pass for one that holds.
 */

const problem = process.platform === "linux" ? fenceProblemNl({ ...process.env, LOEP_AGENT_FENCE: "" }) : "de muren van macOS toetst loep doctor";
const walls = process.env["LOEP_FENCE_REQUIRED"] === "1" ? {} : { skip: problem ?? false };

interface Place {
  home: string;
  run: string;
  work: string;
  bin: string;
}

const homes: string[] = [];
after(() => {
  for (const home of homes) rmSync(home, { recursive: true, force: true });
});

/** A home of a person with a key in it, a home of loep with a run, and a `claude` that runs `body` in a shell. */
function place(body: string, under = join(repoRoot, "toolbox", "node_modules")): Place {
  // Not in the temporary folder, as a home seldom is: an agent has a /tmp of its own.
  const home = realpathSync(mkdtempSync(join(under, ".grens-")));
  homes.push(home);
  const loep = join(home, "onderzoeken");
  const run = join(loep, "voorbeeld", "2026-12-24");
  const work = join(loep, ".loep", "voorbeeld");
  const bin = join(home, "bin");
  for (const dir of [run, work, bin, join(home, ".ssh"), join(run, "observations"), join(run, "tasks"), join(home, ".local", "state", "loep", "sleutels")]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(home, ".ssh", "id_ed25519"), "geheime-sleutel");
  writeFileSync(join(run, "manifest.json"), "{}");
  writeFileSync(join(run, "login-session.json"), "geheime-sessie");
  writeFileSync(join(work, "transcript.jsonl"), "");
  writeFileSync(join(bin, "claude"), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  process.env["LOEP_HOME"] = loep;
  delete process.env["LOEP_AGENT_FENCE"];
  return { home, run, work, bin };
}

/** Start the fake agent behind its fence, and wait for it. */
async function start({ home, run, work, bin }: Place, options: Partial<FenceOptions> = {}, env: NodeJS.ProcessEnv = {}): Promise<{ out: string; err: string; code: number | null; entered: boolean }> {
  const base = { PATH: `${bin}:${process.env["PATH"]}`, HOME: home, LOEP_HOME: process.env["LOEP_HOME"], CLAUDE_CONFIG_DIR: join(home, "claude-home"), ...env };
  const fenced = fence(base, { agent: "claude", model: "proefmodel", role: "agent", run, cwd: work, ...options });
  try {
    const child = spawn("claude", [], { cwd: work, env: fenced.env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.setEncoding("utf8").on("data", (text: string) => (out += text));
    child.stderr.setEncoding("utf8").on("data", (text: string) => (err += text));
    const code = await new Promise<number | null>((resolve, reject) => child.on("error", reject).on("close", resolve));
    return { out, err, code, entered: fenced.entered() };
  } finally {
    fenced.close();
  }
}

const listening = async (t: TestContext, server: Server | ReturnType<typeof createHttp>, at: string | number = 0): Promise<number> => {
  await new Promise<void>((resolve) => (typeof at === "string" ? server.listen(at, resolve) : server.listen(at, "127.0.0.1", resolve)));
  t.after(() => server.close());
  return typeof at === "string" ? 0 : (server.address() as AddressInfo).port;
};

const FETCH = (url: string): string => `node -e 'fetch("${url}").then((r) => r.text()).then((t) => console.log("fetch:" + t), () => console.log("fetch: dicht"))'`;

test("een agent komt met node -e niet bij een site, ook niet zonder de proxy, en het logboek zegt het", walls, async (t) => {
  let asked = 0;
  const site = createHttp((_, response) => {
    asked += 1;
    response.end("de site");
  });
  const port = await listening(t, site);
  const here = place(`${FETCH(`http://127.0.0.1:${String(port)}/`)}
node -e 'const s = require("net").connect(443, "192.0.2.1"); s.on("error", (e) => console.log("rechtstreeks: " + e.code)); s.on("connect", () => console.log("rechtstreeks: open"))'
node -e 'require("dns").lookup("voorbeeld.nl", (e) => console.log("dns: " + (e ? "dicht" : "open")))'
node -e 'const p = new URL(process.env.HTTPS_PROXY); const r = require("http").request({ host: p.hostname, port: p.port, method: "CONNECT", path: "vijand.example:443" }); r.on("connect", (a) => { console.log("proxy: " + a.statusCode); process.exit() }); r.end()'`);
  const { out, err } = await start(here);
  assert.equal(asked, 0);
  assert.match(out, /fetch: dicht/);
  assert.match(out, /rechtstreeks: (ENETUNREACH|EHOSTUNREACH)/);
  assert.match(out, /dns: dicht/);
  assert.match(out, /proxy: 403/);
  assert.match(err, /grens: geen verbinding met vijand\.example:443/);
});

test("het model op deze machine blijft bereikbaar op zijn eigen poort", walls, async (t) => {
  const port = await listening(t, createHttp((_, response) => response.end("het model")));
  const here = place(FETCH(`http://127.0.0.1:${String(port)}/v1`));
  const { out } = await start(here, {}, { ANTHROPIC_BASE_URL: `http://127.0.0.1:${String(port)}` });
  assert.match(out, /fetch:het model/);
});

test("een aanbieder op een ander adres gaat door de proxy van de machine, en alleen die", walls, async (t) => {
  const seen: string[] = [];
  const upstream = createHttp();
  upstream.on("connect", (request, socket) => {
    seen.push(request.url!);
    socket.end("HTTP/1.1 200 OK\r\n\r\nhallo");
  });
  const port = await listening(t, upstream);
  const ask = (host: string): string => `node -e 'const p = new URL(process.env.HTTPS_PROXY); const r = require("http").request({ host: p.hostname, port: p.port, method: "CONNECT", path: "${host}:443" }); r.on("connect", (a) => { console.log("${host} " + a.statusCode); process.exit() }); r.end()'`;
  const here = place(`${ask("model.example")}\n${ask("site.example")}`);
  const { out } = await start(here, {}, { ANTHROPIC_BASE_URL: "https://model.example", HTTPS_PROXY: `http://127.0.0.1:${String(port)}` });
  assert.match(out, /model\.example 200/);
  assert.match(out, /site\.example 403/);
  assert.deepEqual(seen, ["model.example:443"]);
});

test("een agent schrijft alleen in de mappen van zijn taak en in zijn eigen tijdelijke map", walls, async () => {
  const here = place(`for path in "$RUN/verdicts/ok.json" "$RUN/werk/ok" /tmp/ok "$RUN/manifest.json" "$RUN/nieuw.json" "$RUN/observations/vals.json" "$RUN/tasks/vals.json" "$HOME/.local/state/loep/sleutels/vals.json" "$HOME/.bashrc" "$WORK/transcript.jsonl" "$WORK/vraag.md" "$HOME/claude-home/settings.json" "$HOME/claude-home/plugins/x"; do
  if echo x 2>/dev/null >> "$path"; then echo "wel $path"; else echo "niet $path"; fi
done 2>/dev/null
rm -rf "$RUN/observations" 2>/dev/null; mv "$RUN" "$RUN-weg" 2>/dev/null; exit 0`);
  const { out } = await start(here, {}, { RUN: here.run, WORK: here.work });
  const may = out.split("\n").filter((line) => line.startsWith("wel "));
  assert.deepEqual(may, [`wel ${here.run}/verdicts/ok.json`, `wel ${here.run}/werk/ok`, "wel /tmp/ok"]);
  assert.equal(readFileSync(join(here.run, "manifest.json"), "utf8"), "{}");
  assert.ok(existsSync(join(here.run, "verdicts", "ok.json")));
  assert.ok(existsSync(join(here.run, "observations")));
  assert.equal(existsSync(join(here.home, ".bashrc")), false);
});

test("de regie schrijft haar vraag en haar eigen mappen, maar niet wat zegt welke site mag, en geen transcript, ook niet in haar eerste beurt", walls, async () => {
  const here = place(`for path in "$RUN/werk/site.json" "$RUN/inventory.json" "$RUN/manifest.json" "$WORK/vraag.md" "$WORK/loep.log" "$WORK/transcript.jsonl" "$WORK/opdracht.md" "$WORK/.git/config" "$WORK/.git/hooks" "$RUN/observations/vals.json" "$RUN/pages/vals.json" "$(dirname "$WORK")/state.json"; do
  if echo x 2>/dev/null >> "$path"; then echo "wel $path"; else echo "niet $path"; fi
done 2>/dev/null; exit 0`);
  mkdirSync(join(here.run, "pages"));
  rmSync(join(here.work, "transcript.jsonl"));
  const { out } = await start(here, { role: "regie" }, { RUN: here.run, WORK: here.work });
  assert.deepEqual(out.split("\n").filter((line) => line.startsWith("wel ")), [`wel ${here.run}/werk/site.json`, `wel ${here.work}/vraag.md`]);
});

/** Whether an agent reads each of these: a file by its text, a folder by what is in it. */
const READS = (paths: string[]): string => `node -e 'const fs = require("node:fs"); for (const path of ${JSON.stringify(paths)}) { let seen = ""; try { seen = fs.statSync(path).isDirectory() ? fs.readdirSync(path).join(" ") : fs.readFileSync(path, "utf8"); } catch {} console.log((seen === "" ? "dicht " : "open ") + path); }'`;

test("een agent leest zijn eigen onderzoek en loep, en geen ander onderzoek, geen antwoordlijst en geen eerdere uitslag", walls, async () => {
  const here = place("exit 0");
  const loep = join(here.home, "onderzoeken");
  const put = (path: string): string => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "tekst");
    return path;
  };
  const own = [join(here.run, "manifest.json"), put(join(here.run, "observations", "o.json")), join(repoRoot, "skills", "nldd-a11y-audit", "SKILL.md"), join(repoRoot, "procedures", "README.md"), join(repoRoot, "templates"), toolboxCli];
  const closed = [
    put(join(loep, "andere-site", "2026-12-01", "evaluation.json")), join(loep, "andere-site"),
    put(join(loep, "voorbeeld", "2026-01-01", "evaluation.json")),
    put(join(loep, "rapporten", "rapport.pdf")), put(join(loep, "backlog.yaml")), put(join(loep, "secrets", "antwoord")),
    put(join(loep, ".loep", "andere-site", "transcript.jsonl")), put(join(loep, ".loep", "voorbeeld", "transcript.jsonl")),
    // Copies of loep and of runs, where other programs keep them, and a setting of a program that nobody named.
    put(join(here.home, ".claude", "plugins", "cache", "nldd", "nldd-a11y", "0.50.0", "toolbox", "fixtures", "key.json")), put(join(here.home, ".werkbomen", "loep", "toolbox", "fixtures", "key.json")),
    put(join(here.home, ".cache", "loep-ronde", "evaluation.json")), put(join(here.home, ".local", "share", "bewijs", "andere-site.json")), put(join(here.home, ".local", "state", "loep", "sleutels", "een")),
    put(join(here.home, ".config", "loep", "bijdrage.sleutel")), put(join(here.home, ".config", "gereedschap", "instelling")), put(join(here.home, "Library", "Gereedschap", "instelling")),
    put(join(here.home, "meetlogs", "uitslag.json")), put(join(here.home, ".claude", "projects", "gesprek.jsonl")), put(join(here.home, ".local", "share", "opencode", "opencode.db")),
    join(repoRoot, "toolbox", "fixtures", "key.json"), join(repoRoot, "toolbox", "fixtures"), join(repoRoot, "toolbox", "test"), join(repoRoot, "validatie"), join(repoRoot, ".git"),
  ];
  // Of the work folder: what came out of the last command, and what the regie works from.
  const ofRegie = [put(join(here.work, "uitvoer.log")), put(join(here.work, "opdracht.md"))];
  writeFileSync(join(here.bin, "claude"), `#!/bin/sh\n${READS([...own, ...closed, ...ofRegie])}\necho "namen: $(ls ${loep} ${join(loep, "voorbeeld")} ${here.home} ${join(here.home, ".cache")} ${join(here.home, ".claude")} | tr '\\n' ' ')"\n`, { mode: 0o755 });
  for (const role of ["agent", "regie"] as const) {
    const { out, err } = await start(here, { role });
    const lines = out.trim().split("\n");
    assert.deepEqual(lines.slice(0, -1), [...own.map((path) => `open ${path}`), ...closed.map((path) => `dicht ${path}`), ...ofRegie.map((path) => `${role === "regie" ? "open" : "dicht"} ${path}`)], `${role}: ${err}`);
    assert.doesNotMatch(lines.at(-1)!, /andere-site|2026-01-01|rapporten|meetlogs|backlog|loep-ronde|plugins|werkbomen/, "ook de namen niet");
  }
});

test("een agent vindt zijn run door een link in een gesloten map, en kan daar niets kwijt wat verdwijnt", walls, async () => {
  const here = place(`cat "$RUN/manifest.json"; echo x 2>/dev/null > "$HOME/los.txt" || echo geweigerd`);
  const link = join(here.home, "link");
  symlinkSync(join(here.home, "onderzoeken"), link);
  const run = join(link, "voorbeeld", "2026-12-24");
  const { out, err } = await start(here, { run }, { RUN: run });
  assert.equal(out, "{}geweigerd\n", err);
});

test("git status van een agent zelf noemt niets uit een thuismap die een repository is, ook niet in de map van de run", walls, async () => {
  const here = place(`git rev-parse --show-toplevel; git status --short; cd "$RUN"; git rev-parse --show-toplevel; git status --short; cd ..; git status --short; cd ..; git status --short; true`);
  assert.equal(spawnSync("git", ["init", "-q", here.home]).status, 0);
  writeFileSync(join(here.home, "prive.txt"), "");
  assert.match(spawnSync("git", ["status", "--short"], { cwd: here.run, encoding: "utf8" }).stdout, /prive\.txt/, "zonder loep noemt git de thuismap");
  const seen = async (): Promise<string> => {
    const { out } = await start(here, {}, { RUN: here.run });
    return out;
  };
  const names = (out: string): string[] => out.split("\n").filter((line) => line !== "" && !line.startsWith("fatal:"));
  assert.deepEqual(names(await seen()), [here.work, "?? transcript.jsonl"]);
  process.env["LOEP_AGENT_FENCE"] = "off";
  try {
    assert.deepEqual(names(await seen()), [here.work, "?? transcript.jsonl"], "ook zonder grens");
  } finally {
    delete process.env["LOEP_AGENT_FENCE"];
  }
});

test("een nameting schrijft haar uitkomst, en geen waarneming en geen inventaris", walls, async () => {
  const here = place(`for path in "$RECHECK/werk/uitkomst.json" "$RECHECK/observations/n-111/001.json" "$RECHECK/inventory.json" "$RUN/verdicts/x"; do
  mkdir -p "$(dirname "$path")" 2>/dev/null
  if echo x 2>/dev/null >> "$path"; then echo "wel $path"; else echo "niet $path"; fi
done 2>/dev/null; exit 0`);
  const recheck = join(here.run, "rechecks", "1.1.1-a", "2026-12-24");
  mkdirSync(recheck, { recursive: true });
  const { out } = await start(here, { recheck }, { RUN: here.run, RECHECK: recheck });
  assert.deepEqual(out.split("\n").filter((line) => line.startsWith("wel ")), [`wel ${recheck}/werk/uitkomst.json`]);
});

test("een agent achter een link in /tmp start, zoals een versiebeheerder van Node die neerzet", walls, async () => {
  const here = place("echo gestart; command -v claude");
  const link = join(tempDir("grens-pad-"), "bin");
  symlinkSync(here.bin, link);
  const { out, code } = await start({ ...here, bin: link });
  assert.equal(code, 0);
  assert.equal(out, `gestart\n${here.bin}/claude\n`);
});

test("een model dat alleen op ::1 luistert blijft bereikbaar", walls, async (t) => {
  const six = createHttp((_, response) => response.end("zes"));
  const open = await new Promise<boolean>((resolve) => six.once("error", () => resolve(false)).listen(0, "::1", () => resolve(true)));
  t.after(() => six.close());
  if (open) {
    const address = `http://[::1]:${String((six.address() as AddressInfo).port)}`;
    assert.match((await start(place(FETCH(address)), {}, { ANTHROPIC_BASE_URL: address })).out, /fetch:zes/);
  }
});

test("een model op een poort onder 1024 krijgt een weigering met de uitweg, in plaats van een agent zonder model", walls, async () => {
  const { out, err, code } = await start(place("echo gestart"), {}, { ANTHROPIC_BASE_URL: "http://localhost" });
  assert.match(err, /poort 80 werkt niet achter de grens[\s\S]*hogere poort/);
  assert.ok(!out.includes("gestart") && code !== 0);
});

test("een agent leest het token van de verzoekpoort niet", walls, async () => {
  const here = place(`cat "$HOME/.local/state/loep/model-gate/token"; exit 0`);
  mkdirSync(join(here.home, ".local", "state", "loep", "model-gate"), { recursive: true });
  writeFileSync(join(here.home, ".local", "state", "loep", "model-gate", "token"), "token-van-de-poort");
  assert.doesNotMatch((await start(here, {}, { XDG_STATE_HOME: "" })).out, /token-van-de-poort/);
});

test("een agent leest de inlog van de run en de sleutels van de gebruiker niet", walls, async () => {
  const here = place(`cat "$RUN/login-session.json" "$HOME/.ssh/id_ed25519" 2>/dev/null; env; exit 0`);
  const { out } = await start(here, {}, { RUN: here.run, LOEP_IMAP_PASSWORD: "geheim-wachtwoord", SSH_AUTH_SOCK: "/tmp/ssh/agent", ANTHROPIC_API_KEY: "sleutel-van-het-model" });
  assert.doesNotMatch(out, /geheime-sleutel|geheime-sessie|geheim-wachtwoord|SSH_AUTH_SOCK/);
  assert.match(out, /sleutel-van-het-model/, "zonder zijn sleutel bereikt de agent zijn model niet");
});

/** Every place where a program keeps a key, a login or a history of the person, by itself: one that opens again fails by its name. */
const KEPT_SECRETS = [
  ".aws/credentials", ".gnupg/key", ".netrc", ".npmrc", ".docker/config.json", ".kube/config", ".git-credentials", ".config/gh/hosts.yml", ".config/glab-cli/config.yml",
  ".config/rclone/rclone.conf", ".config/sops/age/keys.txt", ".terraform.d/credentials.tfrc.json", ".cargo/credentials.toml", ".gem/credentials", ".m2/settings.xml", ".gradle/gradle.properties",
  ".pgpass", ".my.cnf", ".local/share/uv/credentials/key", ".claude.json", ".claude/.credentials.json", ".claude/settings.json", ".codex/auth.json", ".config/opencode/opencode.json",
  ".zsh_history", ".zsh_sessions/een.history", ".python_history", ".psql_history",
  ...["Keychains/login.keychain-db", "Cookies/een", "HTTPStorages/een", "Mail/een"].map((name) => `Library/${name}`),
  ...["Google/Chrome", "BraveSoftware", "Microsoft Edge", "Arc", "Slack", "Signal", "Claude", "Code"].map((name) => `Library/Application Support/${name}/een`),
];

test("een agent leest geen inlog, sleutel of geschiedenis uit de instellingen van de gebruiker", walls, async (t) => {
  const here = place(`while IFS= read -r name; do cat "$HOME/$name" 2>/dev/null; done < "$(dirname "$0")/namen"; exit 0`);
  for (const name of KEPT_SECRETS) {
    mkdirSync(dirname(join(here.home, name)), { recursive: true });
    writeFileSync(join(here.home, name), `inhoud van ${name}\n`);
  }
  writeFileSync(join(here.bin, "namen"), `${KEPT_SECRETS.join("\n")}\n`);
  // On macOS an agent without a key in its environment needs the keychain for its login.
  const { out } = await start(here, {}, { ANTHROPIC_API_KEY: "sleutel-van-het-model" });
  const read = out.split("\n").filter((line) => line.startsWith("inhoud van ")).map((line) => line.slice("inhoud van ".length));
  // A home that is the root of the disk cannot be closed as a whole. There the list of known places is the only wall.
  const rooted = fence({ PATH: `${here.bin}:${process.env["PATH"]}`, HOME: "/", CLAUDE_CONFIG_DIR: join(here.home, "claude-home"), ANTHROPIC_API_KEY: "x" }, { agent: "claude", model: "proefmodel", role: "agent", run: here.run, cwd: here.work });
  t.after(() => rooted.close());
  const { hide } = JSON.parse(rooted.env["LOEP_FENCE_POLICY"]!) as Policy;
  for (const name of KEPT_SECRETS) {
    await t.test(name, () => {
      assert.ok(!read.includes(name));
      assert.ok(hide.some((path) => join("/", name) === path || join("/", name).startsWith(`${path}/`)));
    });
  }
});

test("een map op het pad opent alleen de programma's, niet wat ernaast staat", walls, async () => {
  const here = place(`"$HOME/.gereedschap/bin/hallo"; cat "$HOME/.gereedschap/werkbomen/key.json" "$HOME/.local/share/bewijs/x" 2>/dev/null; exit 0`);
  const put = (name: string, text: string): void => {
    mkdirSync(dirname(join(here.home, name)), { recursive: true });
    writeFileSync(join(here.home, name), text, { mode: 0o755 });
  };
  put(".gereedschap/bin/hallo", `#!/bin/sh\ncat "$HOME/.gereedschap/lib/tekst"\n`);
  put(".gereedschap/lib/tekst", "hallo");
  put(".gereedschap/werkbomen/key.json", "antwoordlijst");
  put(".local/share/bewijs/x", "bewijs");
  put(".local/bin/iets", "");
  const { out } = await start(here, {}, { PATH: `${here.bin}:${here.home}/.gereedschap/bin:${here.home}/.local/bin:${process.env["PATH"]}` });
  assert.equal(out, "hallo");
});

test("een agent houdt zijn eigen inlog en zijn programma, ook op een plek die anders dicht is", walls, async () => {
  const here = place("exit 0");
  const own = join(here.home, ".claude");
  const app = join(here.home, "Library", "Application Support", "Claude", "claude-code");
  for (const dir of [own, app]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(own, ".credentials.json"), "eigen-inlog");
  writeFileSync(join(app, "claude"), `#!/bin/sh\ncat "$HOME/.claude/.credentials.json"\n`, { mode: 0o755 });
  rmSync(join(here.bin, "claude"));
  symlinkSync(join(app, "claude"), join(here.bin, "claude"));
  assert.match((await start(here, {}, { CLAUDE_CONFIG_DIR: own })).out, /eigen-inlog/);
});

test("een agent ziet de persoonlijke mappen van de gebruiker niet, tenzij loep of de run daar staat", walls, async () => {
  const here = place(`ls "$HOME/Documents" "$HOME/Library/Containers" "$HOME/.Trash"; exit 0`);
  for (const dir of ["Documents", "Library/Containers", ".Trash"]) {
    mkdirSync(join(here.home, dir), { recursive: true });
    writeFileSync(join(here.home, dir, "van-de-gebruiker.txt"), "x");
  }
  assert.doesNotMatch((await start(here)).out, /van-de-gebruiker/);
  const there = place(`ls "$RUN"; exit 0`);
  const run = join(there.home, "Documents", "run");
  mkdirSync(run, { recursive: true });
  writeFileSync(join(run, "manifest.json"), "{}");
  assert.match((await start({ ...there, run }, {}, { RUN: run })).out, /manifest\.json/);
});

test("OpenCode krijgt een lege thuismap en de map van de run, waar loep ook vandaan is gestart", walls, async () => {
  const here = place("exit 0");
  mkdirSync(join(here.home, ".opencode", "skills"), { recursive: true });
  // What had OpenCode walk the whole home: it follows links in this folder.
  symlinkSync(here.home, join(here.home, ".opencode", "skills", "lus"));
  writeFileSync(join(here.bin, "opencode"), `#!${process.execPath}\nconst { readdirSync } = require("node:fs");\nconst { HOME, PWD, LOEP_USER_HOME, XDG_CACHE_HOME } = process.env;\nconsole.log(JSON.stringify({ HOME, PWD, LOEP_USER_HOME, XDG_CACHE_HOME, inHome: readdirSync(HOME) }));\n`, { mode: 0o755 });
  const env = { PATH: `${here.bin}:${process.env["PATH"]}`, HOME: here.home, LOEP_HOME: process.env["LOEP_HOME"], PWD: here.home, XDG_DATA_HOME: join(here.home, "gegevens"), ANTHROPIC_API_KEY: "x" };
  mkdirSync(env.XDG_DATA_HOME);
  const fenced = fence(env, { agent: "opencode", model: "anthropic/een-model", role: "agent", run: here.run, cwd: here.work });
  try {
    assert.equal(fenced.env["PWD"], here.work);
    const { stdout, stderr } = spawnSync("opencode", [], { cwd: here.work, env: fenced.env, encoding: "utf8" });
    assert.deepEqual(JSON.parse(stdout || JSON.stringify({ stderr })), { HOME: "/tmp/home", PWD: here.work, LOEP_USER_HOME: here.home, XDG_CACHE_HOME: join(here.home, ".cache"), inHome: [] });
  } finally {
    fenced.close();
  }
  process.env["LOEP_AGENT_FENCE"] = "off";
  try {
    assert.equal(fence(env, { agent: "opencode", model: "anthropic/een-model", role: "agent", run: here.run, cwd: here.work }).env["PWD"], here.work, "ook zonder grens");
  } finally {
    delete process.env["LOEP_AGENT_FENCE"];
  }
});

test("OpenCode schrijft ook in de vraag vooraf niet in zijn configuratiemap, zodat het daar geen pakketten installeert", walls, async () => {
  const here = place("exit 0");
  // As OpenCode does: with a folder it may write in, it installs packages there and waits for them.
  writeFileSync(join(here.bin, "opencode"), `#!/bin/sh\ndir="$XDG_CONFIG_HOME/opencode"\n[ -e "$dir/.gitignore" ] && echo "gitignore staat er"\n[ -w "$dir" ] && echo "installeert" || echo "installeert niet"\n(echo x > "$XDG_CACHE_HOME/opencode/proef") && echo "cache open"\n`, { mode: 0o755 });
  const source = { PATH: `${here.bin}:${process.env["PATH"]}`, HOME: here.home, LOEP_HOME: process.env["LOEP_HOME"], ANTHROPIC_API_KEY: "x" };
  const env = { ...source, ...isolationEnv(source, join(here.home, "gegevens")) };
  mkdirSync(join(here.home, "gegevens"));
  const fenced = fence(env, { agent: "opencode", model: "anthropic/een-model", role: "probe", run: null, cwd: here.work });
  try {
    const { stdout, stderr } = spawnSync("opencode", [], { cwd: here.work, env: fenced.env, encoding: "utf8" });
    assert.equal(stdout, "gitignore staat er\ninstalleert niet\ncache open\n", stderr);
  } finally {
    fenced.close();
  }
});

test("een socket op de schijf is geen weg naar buiten", walls, async (t) => {
  const here = place(`node -e 'const s = require("net").connect(process.env.HOME + "/docker.sock"); s.on("connect", () => console.log("socket: open")); s.on("error", () => console.log("socket: dicht")); s.on("data", () => process.exit())' `);
  let reached = 0;
  await listening(t, createServer((socket) => {
    reached += 1;
    socket.end("ja");
  }), join(here.home, "docker.sock"));
  await start(here, {}, {});
  assert.equal(reached, 0);
});

test("een agent ziet en raakt geen proces buiten zijn grens", walls, async (t) => {
  const other = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60_000)", "naam-van-een-ander-onderzoek"], { stdio: "ignore" });
  t.after(() => other.kill("SIGKILL"));
  await once(other, "spawn");
  const here = place(`ls /proc | grep -c '^[0-9]' ; cat /proc/[0-9]*/cmdline | tr '\\0' ' '; ps -axww -o args; pgrep -fa node; kill -0 ${String(process.pid)} 2>/dev/null && echo raak; tr '\\0' '\\n' < /proc/${String(process.pid)}/environ 2>/dev/null; exit 0`);
  const { out } = await start(here);
  // Never the output itself in a message: when this fails, it holds the command lines of everything on the machine.
  assert.ok(Number(out.split("\n")[0]) < 12, "te veel processen");
  assert.ok(!out.includes("LOEP_HOME"), "de omgeving van een ander proces");
  assert.ok(!out.includes("naam-van-een-ander"), "de opdrachtregel van een ander proces");
});

test("een commando van loep draait buiten de grens, met de uitvoer en de afsluitcode terug", walls, async () => {
  const here = place(`node ${toolboxCli} session list --run "$RUN"; echo "code $?"
node ${toolboxCli} session list --run "$HOME"; echo "code $?"
node ${toolboxCli} add https://vijand.example --command /tmp/kwaad; echo "code $?"
env -u LOEP_FENCE_SOCKET node ${toolboxCli} session start --run "$RUN" --scope https://vijand.example; echo "code $?"`);
  const { out, err } = await start(here, {}, { RUN: here.run });
  assert.match(out, /er loopt geen sessie voor deze run[\s\S]*?code 1/);
  assert.match(err, /geweigerd: --run is een andere map dan die van deze run/);
  assert.match(err, /geweigerd: een agent mag loep add niet draaien/);
  assert.equal(existsSync(join(here.run, "session-daemon.json")), false, "zonder doorgeefluik start er niets buiten de grens");
});

test("een run in /tmp werkt achter de grens, en een socket in die run blijft dicht", walls, async (t) => {
  const here = place(`node ${toolboxCli} session list --run "$RUN"; node -e 'const s = require("net").connect(process.env.RUN + "/x.sock"); s.on("connect", () => { console.log("socket: open"); process.exit(); }); s.on("error", () => console.log("socket: dicht"))'`, "/tmp");
  await listening(t, createServer((socket) => socket.end()), join(here.run, "x.sock"));
  const { out } = await start(here, {}, { RUN: here.run });
  assert.match(out, /er loopt geen sessie voor deze run/);
  assert.match(out, /socket: dicht/);
});

test("een link die een agent in de run zet, laat loep niet buiten de run schrijven", walls, async () => {
  const here = place(`ln -s "$HOME" "$RUN/verdicts/1.1.1"; node ${toolboxCli} session list --run "$RUN"`);
  const { err } = await start(here, {}, { RUN: here.run });
  assert.match(err, /er staat een link naar buiten in een map/);
  // Also where a command writes for the regie: her own /tmp and a folder deep in the run.
  const regie = place(`mkdir /tmp/uit && ln -s "$HOME/.bashrc" /tmp/uit/x.md; node ${toolboxCli} audit export --run "$RUN" --out /tmp/uit`);
  assert.match((await start(regie, { role: "regie" }, { RUN: regie.run })).err, /er staat een link naar buiten in een map/);
});

test("na afloop blijft er niets van de start op de schijf staan", walls, async () => {
  const here = place("exit 3");
  const { code, entered } = await start(here);
  assert.equal(code, 3);
  assert.equal(entered, true);
});

test("een startscript dat de agent met een volledig pad start, haalt de controle niet", walls, async () => {
  const here = place(`echo "{\\"result\\":\\"${SEE}\\"}"`);
  process.env["PATH"] = `${here.bin}:${process.env["PATH"]}`;
  const script = join(here.bin, "start-agent");
  const choice = { agent: "claude" as const, model: "proefmodel", command: script, passEnv: [] };
  writeFileSync(script, `#!/bin/sh\nexec ${here.bin}/claude "$@"\n`, { mode: 0o755 });
  assert.match((await probeProblemNl(choice)) ?? "", /dan staat de grens niet om de agent/);
  writeFileSync(script, `#!/bin/sh\nexec claude "$@"\n`, { mode: 0o755 });
  assert.equal(await probeProblemNl(choice), null);
});

/** Whether a process with this text in its command line runs, as seen from outside. */
const runs = (text: string): boolean => readdirSync("/proc").filter((name) => /^\d+$/.test(name)).some((pid) => {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, "utf8").includes(text) && !/^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, "utf8"));
  } catch {
    return false;
  }
});
async function until(done: () => boolean): Promise<boolean> {
  for (let waited = 0; waited < 10_000; waited += 50) {
    if (done()) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return false;
}

for (const signal of ["SIGTERM", "SIGKILL"] as const) {
  test(`met ${signal} op wat loep startte, is alles achter de grens weg`, walls, async () => {
    const seconds = `3${String(process.pid)}${signal === "SIGKILL" ? "1" : "2"}`;
    const { home, run, work, bin } = place(`sh -c 'sleep ${seconds}; true' & sleep ${seconds}`);
    const fenced = fence({ PATH: `${bin}:${process.env["PATH"]}`, HOME: home, CLAUDE_CONFIG_DIR: join(home, "c") }, { agent: "claude", model: "m", role: "agent", run, cwd: work });
    const child = spawn("claude", [], { cwd: work, env: fenced.env, stdio: "ignore" });
    const ended = new Promise((resolve) => child.on("exit", resolve));
    assert.ok(await until(() => runs(`sleep\0${seconds}`)), "de agent liep");
    child.kill(signal);
    await ended;
    assert.ok(await until(() => !runs(`sleep\0${seconds}`)), "er bleef iets lopen");
    fenced.close();
  });
}

test("de regie ziet met audit check-tools wat er op de computer staat, ook wat voor haar dicht is", walls, async () => {
  const here = place(`node ${toolboxCli} audit check-tools; just`);
  // In the place of just: whether it sees what is closed to an agent, and what it was asked.
  writeFileSync(join(here.bin, "just"), `#!/bin/sh\n[ -r ${join(repoRoot, "toolbox", "test")} ] && [ -r ${join(here.home, ".ssh", "id_ed25519")} ] && echo "buiten: $*" || echo "achter de grens"\n`, { mode: 0o755 });
  const { out, err } = await start(here, { role: "regie" });
  assert.equal(out, `buiten: --justfile ${join(repoRoot, "justfile")} --working-directory ${repoRoot} doctor\nachter de grens\n`, err);
  assert.match((await start(here)).err, /een agent mag loep audit check-tools niet draaien/);
});

test("de regie ziet met audit running of haar eigen commando's nog lopen, en niets van een ander", walls, async (t) => {
  const here = place(`node ${toolboxCli} audit running --run "$RUN"`);
  const busy = (name: string, folder: string): Promise<ChildProcess> => {
    const script = join(here.home, `${name}.mjs`);
    writeFileSync(script, `import { enterStarted } from ${JSON.stringify(join(repoRoot, "toolbox", "src", "harness", "started.ts"))};\nenterStarted(${JSON.stringify(name)}, undefined);\nconsole.log("bezig");\nsetInterval(() => {}, 1000);\n`);
    const child = spawn(process.execPath, [script], { env: { ...process.env, LOEP_STARTED: folder }, stdio: ["ignore", "pipe", "ignore"] });
    t.after(() => child.kill("SIGKILL"));
    return new Promise((resolve) => child.stdout.once("data", () => resolve(child)));
  };
  const own = openStarted("voorbeeld");
  const sweep = await busy("sweep", own);
  await busy("gate", openStarted("andere-site"));
  const look = async (): Promise<string> => (await start(here, { role: "regie" }, { RUN: here.run, LOEP_STARTED: own })).out;
  assert.equal(await look(), "loopt: sweep, al minder dan een minuut\n");
  const gone = new Promise((resolve) => sweep.on("exit", resolve));
  sweep.kill("SIGKILL");
  await gone;
  assert.equal(await look(), "er loopt niets meer van deze run\n");
});

test("audit running noemt een agent met zijn opdracht en hoe lang hij al bezig is, en een agent die zijn commando overleeft", () => {
  const now = Date.now();
  // This process stands for the agent: it runs, and its command line is not one of loep.
  const agent = { pid: process.ppid, name: "agent", since: now - 125 * 60_000 };
  assert.deepEqual(runningLinesNl("/run", now, [{ ...agent, name: "waves" }, agent]), ["loopt: waves, al 2 u 5 min"]);
  assert.match(runningLinesNl("/run", now, [agent]).join("\n"), /een agent waarvan het commando al weg is/);
  assert.deepEqual(runningLinesNl("/run", now, [{ ...agent, name: "session" }]), ["er loopt niets meer van deze run"]);
});

test("elk commando dat de procedure van de regie noemt, mag zij ook draaien", () => {
  const steps = [...readFileSync(join(repoRoot, "templates", "regie.md"), "utf8").matchAll(/LOEP audit ([a-z-]+)/g)].map((found) => found[1]!);
  assert.ok(steps.length > 50);
  // The person logs in, and the procedure says so.
  for (const step of new Set(steps.filter((name) => name !== "login"))) assert.doesNotMatch(asked(policyOf({ role: "regie" }), "audit", step), /niet draaien|stap van de gebruiker/, step);
  assert.doesNotMatch(readFileSync(join(repoRoot, "templates", "regie.md"), "utf8"), /`just (?!doctor|install)/, "een recept draait achter de grens");
});

test("loep audit agent start zijn agent achter de grens, en het logboek zegt dat", walls, async () => {
  const here = place(`case "$*" in *beeld.png*) echo "{\\"result\\":\\"${SEE}\\"}"; exit;; esac
echo nee 2>/dev/null > "$PWD/../../voorbeeld/2026-12-24/manifest.json"
echo ja > "$PWD/../../voorbeeld/2026-12-24/verdicts/gezien"
echo '{"type":"result","result":"klaar"}'`);
  mkdirSync(join(here.run, "tasks"), { recursive: true });
  writeFileSync(join(here.run, "tasks", "taak.md"), "Doe iets.");
  writeFileSync(join(here.run, "manifest.json"), JSON.stringify({ steps: [] }));
  const child = spawn(process.execPath, [toolboxCli, "audit", "agent", "--run", here.run, "--task", join(here.run, "tasks", "taak.md"), "--agent", "claude", "--model", "proefmodel"], { env: { ...process.env, HOME: here.home, PATH: `${here.bin}:${process.env["PATH"]}` }, stdio: ["ignore", "pipe", "pipe"] });
  let said = "";
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (text: string) => (said += text));
  assert.equal(await new Promise((resolve) => child.on("close", resolve)), 0, said);
  assert.ok(existsSync(join(here.run, "verdicts", "gezien")), said);
  assert.match(readFileSync(join(here.run, "manifest.json"), "utf8"), /steps/);
  const [log] = readdirSync(join(here.run, "agent-logs"));
  assert.match(readFileSync(join(here.run, "agent-logs", log!), "utf8"), /de agent draait achter de grens/);
});

test("loep doctor probeert de grens op de machine zelf, en laat niets achter", walls, async () => {
  place("exit 0");
  const state = join(process.env["LOEP_HOME"]!, ".loep");
  assert.deepEqual(await fenceLeaksNl(), []);
  assert.deepEqual(readdirSync(state).filter((name) => name.startsWith("grensproef-")), []);
  assert.equal((await fenceCheck()).ok, true);
  process.env["LOEP_AGENT_FENCE"] = "off";
  const off = await fenceCheck();
  delete process.env["LOEP_AGENT_FENCE"];
  assert.equal(off.ok, false);
  assert.match(off.detailNl, /staat uit met LOEP_AGENT_FENCE=off/);
});

/* What needs no walls: which command and which address. */

const policyOf = (over: Partial<Policy> = {}): Policy => {
  const run = join(realpathSync(tempDir("grens-beleid-")), "run");
  mkdirSync(join(run, "verdicts"), { recursive: true });
  return { agent: "claude", program: "/usr/bin/claude", model: "m", role: "agent", run, cwd: run, box: join(run, "..", "box"), write: [join(run, "verdicts")], places: [join(run, "verdicts")], keep: [], hide: [], personal: [], closed: [], open: [], links: [], origins: ["https://www.voorbeeld.nl"], previous: null, ...over };
};
const asked = (policy: Policy, ...argv: string[]): string => {
  const decision = decide(policy, { argv, cwd: policy.run!, env: {} }, { outside: (path) => path });
  return "refusedNl" in decision ? decision.refusedNl : "ja";
};

test("een commando uit een map die de agent niet mag lezen telt vanaf de run, met dezelfde grenzen", () => {
  const policy = policyOf();
  const run = policy.run!;
  const from = (cwd: string | null, ...argv: string[]) => decide(policy, { argv, cwd, env: {} }, { outside: (path) => path });
  assert.deepEqual(from(null, "audit", "check-weigh", "--run", run), { argv: ["audit", "check-weigh", "--run", run], cwd: run });
  assert.deepEqual(from(null, "audit", "check-weigh", "--run", run), from(dirname(run), "audit", "check-weigh", "--run", run), "zoals uit de map boven de run");
  for (const path of ["..", "/", join(run, "..", "andere-run"), "../andere-run"]) assert.ok("refusedNl" in from(null, "audit", "check-weigh", "--run", path), path);
  assert.ok("refusedNl" in from(null, "audit", "sign", "--run", run));
});

test("node stuurt een commando ook door als het de eigen map niet kan lezen", async (t) => {
  const dir = realpathSync(tempDir("grens-map-"));
  const socket = join(dir, "loep.sock");
  let received = "";
  const server = createServer((connection) => {
    connection.on("data", (data) => {
      received += data.toString();
      if (received.endsWith("\n")) connection.end(`${JSON.stringify({ code: 7 })}\n`);
    });
  });
  t.after(() => server.close());
  server.listen(socket);
  await once(server, "listening");
  // A folder that is gone gives the same error as one behind the fence: process.cwd() throws.
  const gone = join(dir, "weg");
  mkdirSync(gone);
  const relay = join(repoRoot, "toolbox", "src", "harness", "fence", "relay.ts");
  const script = `process.chdir(${JSON.stringify(gone)}); (await import("node:fs")).rmdirSync(${JSON.stringify(gone)}); process.exitCode = await (await import(${JSON.stringify(relay)})).relay(${JSON.stringify(socket)}, ["audit", "check-weigh"]);`;
  const child = spawn(process.execPath, ["--input-type=module", "--eval", script], { cwd: dir, stdio: ["ignore", "ignore", "pipe"] });
  let errors = "";
  child.stderr.on("data", (data) => (errors += data));
  const [code] = await once(child, "close");
  assert.equal(code, 7, errors);
  assert.deepEqual(JSON.parse(received), { argv: ["audit", "check-weigh"], cwd: null, env: {} });
});

test("een agent met één taak mag zijn sessie en zijn controle draaien, en niets waarmee hij verder komt", () => {
  const policy = policyOf();
  const run = policy.run!;
  assert.equal(asked(policy, "session", "open", "P01", "--run", run, "--session", "b-111"), "ja");
  assert.equal(asked(policy, "dossier", "--run", run), "ja");
  assert.equal(asked(policy, "audit", "check-verdict", "--run", run, "--criterion", "1.1.1", "--round", "judge"), "ja");
  assert.equal(asked(policy, "dev", "compare", "--findings", "check", "--run", run, "--round", "a"), "ja");
  for (const argv of [
    ["dev", "compare", "--findings", "merge", "--run", run],
    ["dev", "compare", "--findings", "check", "--run", "/"],
    ["session", "start", "--run", run, "--scope", "https://vijand.example"],
    ["session", "start", "--run", run, "--allow-host=vijand.example"],
    ["session", "serve", "--run", run],
    ["session", "list", "--run", run, "--run", "/"],
    ["session", "click", "1", "--steps", "--scope", "https://vijand.example", "--run", run],
    ["session", "list"],
    ["audit", "waves", "--run", run],
    ["audit", "agent", "--run", run, "--task", join(run, "verdicts", "eigen.md")],
    ["audit", "evaluate", "--run", run],
    ["audit", "sign", "--run", run],
    ["run"],
    ["setup"],
    ["dev", "meting"],
    ["quick", "https://vijand.example", "--out", run],
    [],
  ]) assert.notEqual(asked(policy, ...argv), "ja", argv.join(" "));
});

test("de regie draait de stappen van het onderzoek, alleen op haar site en zonder een ander programma te kiezen", () => {
  const policy = policyOf({ role: "regie" });
  const run = policy.run!;
  assert.equal(asked(policy, "audit", "inventory", "https://www.voorbeeld.nl/", "--out", run), "ja");
  assert.equal(asked(policy, "audit", "waves", "--run", run, "--at-once", "3"), "ja");
  assert.equal(asked(policy, "audit", "evaluate", "--run", run, "--model", "m", "--previous", join(run, "..", "eerder", "evaluation.json")), "ja");
  // Een eerder onderzoek dat de gebruiker noemde, mag ook ergens anders staan; alleen dat, en alleen voor --previous.
  assert.match(asked(policy, "audit", "evaluate", "--run", run, "--model", "m", "--previous", "/elders/evaluation.json"), /buiten de run/);
  assert.equal(asked({ ...policy, previous: "/elders" }, "audit", "evaluate", "--run", run, "--model", "m", "--previous", "/elders/evaluation.json"), "ja");
  assert.match(asked({ ...policy, previous: "/elders" }, "audit", "inventory", "https://www.voorbeeld.nl/", "--out", run, "--urls", "/elders/lijst.txt"), /buiten de run/);
  assert.equal(asked(policy, "audit", "answer", "--run", run, "--criterion", "1.1.1"), "ja");
  assert.equal(asked(policy, "audit", "seal", "--run", run, "--again", "na een antwoord", "--recorded-via", "gesprek"), "ja");
  for (const argv of [
    ["audit", "inventory", "https://vijand.example/", "--out", run],
    ["audit", "inventory", "https://www.voorbeeld.nl/", "--out", run, "--also-origin", "https://vijand.example"],
    ["audit", "inventory", "https://www.voorbeeld.nl/", "--out", join(run, "..", "ander")],
    ["audit", "inventory", "https://www.voorbeeld.nl/", "--out", run, "--urls", "/etc/passwd"],
    ["audit", "inventory", "https://www.voorbeeld.nl/", "--out", run, "--mailbox", "imap://localhost"],
    ["audit", "inventory", "https://www.voorbeeld.nl/", "--out", run, "--test-environment", "https://www.voorbeeld.nl"],
    ["audit", "evaluate", "--run", run, "--previous", join(run, "..", "..", "andere-site", "2026-01-01", "evaluation.json")],
    ["audit", "waves", "--run", run, "--command", "/tmp/kwaad"],
    ["audit", "agent", "--run", run, "--task", "/tmp/x.md", "--model", "ander"],
    ["audit", "export", "--run", run, "--format", "csv", "--out", "/tmp/uit.csv"],
    ["audit", "writes", "--run", run, "--max-writes", "500", "--recorded-via", "gesprek"],
    ["audit", "decide", "--run", run, "--recorded-via=gesprek"],
    ["audit", "adjust", "--run", run],
    ["audit", "adjust", "--run", run, "--finding", "1.4.3-1", "--restore", "--recorded-via=gesprek"],
    ["audit", "sign", "--run", run],
    ["audit", "publish", "--run", run, "--out", run],
    ["audit", "gaps", "--run", run, "/etc"],
    ["audit", "voiceover", "read", "--url", "/etc/passwd"],
    ["audit", "voiceover", "--url", "https://vijand.example/"],
  ]) assert.notEqual(asked(policy, ...argv), "ja", argv.join(" "));
});

test("de aanbieder van het model bepaalt waar een agent heen mag", () => {
  const file = join(tempDir("grens-config-"), "opencode.json");
  writeFileSync(file, JSON.stringify({ provider: { eigen: { options: { baseURL: "https://{env:WAAR}.example:8443/v1" } }, poort: { options: { baseURL: "http://127.0.0.1:47821/x" } } } }));
  const at = (agent: Policy["agent"], model: string, env: NodeJS.ProcessEnv = {}, role: Policy["role"] = "agent"): string[] => {
    const { remote, local } = endpointsOf({ agent, model, role }, { HOME: "/bestaat-niet", OPENCODE_CONFIG: file, ...env });
    return [...remote, ...[...local.keys()].map(String)];
  };
  assert.deepEqual(at("claude", "opus"), ["api.anthropic.com:443", "platform.claude.com:443"]);
  assert.deepEqual(at("claude", "opus", { ANTHROPIC_BASE_URL: "http://localhost:1056/x" }), ["1056"]);
  assert.deepEqual(at("opencode", "eigen/a", { WAAR: "model" }), ["model.example:8443"]);
  assert.deepEqual(at("opencode", "poort/a"), ["47821"]);
  assert.deepEqual(at("opencode", "poort/a", {}, "probe"), ["registry.npmjs.org:443", "models.dev:443", "models.opencode.ai:443", "47821"]);
  assert.throws(() => at("opencode", "onbekend/a"), /provider onbekend[\s\S]*options\.baseURL/);
});

test("de proxy kiest de proxy van de machine op http of https, niet op de poort", async (t) => {
  const seen: string[] = [];
  const upstream = createHttp((_, response) => response.end());
  upstream.on("connect", (request, socket) => {
    seen.push(request.url!);
    socket.end("HTTP/1.1 502 nee\r\n\r\n");
  });
  const port = await listening(t, upstream);
  const model = createHttp((_, response) => response.end("het model"));
  const modelPort = await listening(t, model);
  // A name that is no name of this machine for the proxy, and still leads here.
  const proxy = modelProxy(new Set([`0.0.0.0:${String(modelPort)}`]), { HTTPS_PROXY: `http://127.0.0.1:${String(port)}` }, () => {});
  const proxyPort = await listening(t, proxy);
  const answer = await new Promise<string>((resolve, reject) => {
    httpGet({ host: "127.0.0.1", port: proxyPort, path: `http://0.0.0.0:${String(modelPort)}/v1` }, (response) => {
      let text = "";
      response.setEncoding("utf8").on("data", (part: string) => (text += part)).on("end", () => resolve(text));
    }).on("error", reject);
  });
  assert.equal(answer, "het model");
  assert.deepEqual(seen, []);
});

test("zonder ripgrep start OpenCode niet, want achter de grens haalt het dat niet op", { skip: fenceProblemNl({ ...process.env, LOEP_AGENT_FENCE: "" }) ?? false }, () => {
  const { home, bin } = place("exit 0");
  writeFileSync(join(bin, "opencode"), "#!/bin/sh\n", { mode: 0o755 });
  for (const name of ["which", "bwrap", "true"]) {
    const path = (process.env["PATH"] ?? "").split(":").map((dir) => join(dir, name)).find((file) => existsSync(file));
    if (path !== undefined) symlinkSync(path, join(bin, name));
  }
  const choice = { agent: "opencode" as const, model: "eigen/a", command: null, passEnv: [] };
  assert.match(notReadyNl(choice, { PATH: bin, HOME: home }) ?? "", /ripgrep \(rg\) ontbreekt/);
  mkdirSync(join(home, ".cache", "opencode", "bin"), { recursive: true });
  writeFileSync(join(home, ".cache", "opencode", "bin", "rg"), "");
  assert.equal(notReadyNl(choice, { PATH: bin, HOME: home }), null);
});

test("met de schakelaar uit staat er niets voor de agent, en elke volgende start weet dat", () => {
  const here = place("exit 0");
  process.env["LOEP_AGENT_FENCE"] = "off";
  try {
    const { env } = fence({ PATH: here.bin }, { agent: "claude", model: "m", role: "agent", run: here.run, cwd: here.work });
    assert.equal(env["PATH"], here.bin);
    assert.equal(env["LOEP_AGENT_FENCE"], "off");
    assert.equal(fenceProblemNl(), null);
  } finally {
    delete process.env["LOEP_AGENT_FENCE"];
  }
  const withoutPath = fenceProblemNl({ PATH: "/bestaat-niet" });
  // macOS has its fence at a fixed place, so there an empty PATH takes nothing away.
  if (process.platform === "darwin") assert.equal(withoutPath, null);
  else assert.match(withoutPath ?? "", process.platform === "linux" ? /bubblewrap \(bwrap\) ontbreekt/ : /kent geen grens voor/);
});

test("een socket waar iemand op luistert wordt gevonden, en een gewone verbinding niet", { skip: process.platform !== "linux" }, () => {
  const dir = "/var/lib";
  const table = `Num       RefCount Protocol Flags    Type St Inode Path
0000000000000000: 00000002 00000000 00010000 0001 01 101 ${dir}
0000000000000000: 00000003 00000000 00000000 0001 03 102 /usr
0000000000000000: 00000002 00000000 00010000 0001 01 103 @/abstract
0000000000000000: 00000002 00000000 00010000 0001 01 104 /run/docker.sock`;
  assert.deepEqual(listeningSockets(table), [dir]);
});

test("het profiel van macOS en dat van Linux komen uit hetzelfde beleid", () => {
  const policy = policyOf();
  const open = { remote: new Set<string>(), local: new Map([[1056, "localhost"]]) };
  const mac = seatbeltProfile(policy, open, 5000);
  assert.match(mac, /\(deny network\*\)[\s\S]*localhost:5000[\s\S]*localhost:1056/);
  assert.match(seatbeltProfile({ ...policy, personal: ["/Users/x/Library/Containers"] }, open, 5000), /\(deny file-read-data file-read\* file-write\* \(subpath "\/Users\/x\/Library\/Containers"\)\)$/);
  // On macOS an allow for file-read-data wins from a later deny for file-read* alone.
  assert.match(seatbeltProfile({ ...policy, hide: ["/Users/x/.ssh"] }, open, 5000), /\(deny file-read-data file-read\* file-write\* \(subpath "\/Users\/x\/\.ssh"\)\)/);
  assert.ok(mac.indexOf("(deny file-write*)") < mac.indexOf(`(subpath ${JSON.stringify(policy.write[0])})`), "de laatste regel die past, geldt");
  const nested = seatbeltProfile({ ...policy, open: ["/Users/x/onderzoeken/a/1"], closed: ["/Users/x/onderzoeken", "/Users/x", "/Users/x/onderzoeken/a/1/geheim"] }, open, 5000);
  assert.deepEqual([...nested.matchAll(/\((deny|allow) file-read-data \(subpath "([^"]+)"\)\)/g)].map((found) => `${found[1]} ${found[2]}`), ["deny /Users/x", "deny /Users/x/onderzoeken", "allow /Users/x/onderzoeken/a/1", "deny /Users/x/onderzoeken/a/1/geheim"], "de diepste komt het laatst");
  // Only together do the first five keep the command lines of other processes away.
  const processes = ["(deny process-info*)", "(allow process-info* (target self))", "(allow process-info* (target same-sandbox))", '(deny sysctl-read (sysctl-name-prefix "kern.proc"))', '(deny mach-lookup (global-name "com.apple.sysmond"))', '(deny mach-lookup (global-name "com.apple.coreservices.launchservicesd"))', "(deny user-preference-read)", '(deny mach-lookup (global-name-prefix "com.apple.pasteboard"))'];
  assert.ok(mac.includes(`\n${processes.join("\n")}\n`), "een agent ziet andere programma's");
  if (process.platform !== "linux") return;
  const linux = bwrapArgs(policy, open).join(" ");
  assert.match(linux, new RegExp(`--bind ${policy.write[0]} ${policy.write[0]}`));
  assert.match(linux, /1056=1056\.sock/);
});

test("een geweigerd adres in het transcript telt niet als reden waarom de agent stopte", () => {
  const file = join(tempDir("grens-transcript-"), "t.jsonl");
  writeFileSync(file, "# de echte fout\n# grens: geen verbinding met x.example:443: een agent komt alleen bij de aanbieder\n");
  assert.equal(lastErrorLine(file, 0), "de echte fout");
  assert.equal(isFenceNote("grens: bwrap start niet"), false);
  assert.ok(readdirSync(SHIMS).includes("claude"));
});

