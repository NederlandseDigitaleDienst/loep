import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { Site } from "../../src/harness/backlog.ts";
import { regieArgs, regieEnvOf } from "../../src/harness/backend.ts";
import { maxAnswer, SHELL_OUTPUT_DEFAULT } from "../../src/lib/dossier-view.ts";
import { isLocalHost, regiePrompt } from "../../src/harness/regie.ts";
import { tempDir } from "../temp-dir.ts";

const site = (overrides: Partial<Site> = {}): Site => ({
  url: "https://www.voorbeeld.nl/",
  slug: "voorbeeld.nl",
  name: "Voorbeeld",
  organisation: "Ministerie van Voorbeeld",
  purpose: "verbeteren",
  sending: { allow: false, max: null },
  alsoOrigins: [],
  neverOpen: [],
  login: null,
  atOnce: 3,
  navigationDelay: null,
  mailbox: null,
  choice: { agent: "opencode", model: "provider/een-model", command: null, passEnv: [] },
  vendorTags: [],
  note: "",
  ...overrides,
});

const prompt = (overrides: Partial<Site> = {}, resumeNl: string | null = null): string => regiePrompt({ site: site(overrides), run: "/runs/voorbeeld", atOnce: overrides.atOnce ?? 3, resumeNl });

test("de prompt noemt de site, de run en de naam van de skill", () => {
  const text = prompt();
  assert.match(text, /nldd-a11y-audit/);
  assert.match(text, /Site: https:\/\/www\.voorbeeld\.nl\//);
  assert.match(text, /Run: \/runs\/voorbeeld/);
});

test("wat de skill vooraf vraagt staat in de prompt, in plaats van een vraag aan niemand", () => {
  const text = prompt({
    purpose: "verantwoorden",
    alsoOrigins: ["https://docs.voorbeeld.nl/"],
    neverOpen: ["archief.voorbeeld.nl"],
    login: { page: "https://www.voorbeeld.nl/inloggen", role: "testgebruiker" },
    mailbox: "imap://mail.voorbeeld.nl:993",
    vendorTags: ["nldd-"],
    note: "de eigenaar wil eerst de homepage",
  });
  assert.match(text, /verantwoorden hoe de site ervoor staat/);
  assert.match(text, /"https:\/\/docs\.voorbeeld\.nl\/"/);
  assert.match(text, /archief\.voorbeeld\.nl/);
  assert.match(text, /audit agent --run \/runs\/voorbeeld --task <taakbestand> --never-open archief\.voorbeeld\.nl/);
  assert.match(text, /login --run \/runs\/voorbeeld --url https:\/\/www\.voorbeeld\.nl\/inloggen --role "testgebruiker"/);
  assert.match(text, /--idle/);
  assert.match(text, /--mailbox imap:\/\/mail\.voorbeeld\.nl:993/);
  assert.match(text, /--vendor-tags nldd-/);
  assert.match(text, /de eigenaar wil eerst de homepage/);
  assert.match(text, /Agents tegelijk: 3/);
});

test("de prompt noemt de laatste ronde ervoor, want zoeken kan de regie die niet", () => {
  const dir = join(tempDir("regie-"), "voorbeeld.nl");
  const promptOf = (date: string): string => regiePrompt({ site: site(), run: join(dir, date), atOnce: 3 });
  assert.doesNotMatch(promptOf("2026-12-28"), /--previous/, "een eerste ronde");
  for (const date of ["2026-01-01", "2026-06-01", "2026-09-01", "2026-12-28", "2027-01-01"]) mkdirSync(join(dir, date), { recursive: true });
  // The one of September has no outcome.
  for (const date of ["2026-01-01", "2026-06-01", "2027-01-01"]) writeFileSync(join(dir, date, "evaluation.json"), "{}");
  assert.ok(promptOf("2026-12-28").includes(`--previous ${join(dir, "2026-06-01", "evaluation.json")} mee`));
});

test("versturen op een site op deze machine gaat met --allow-writes, elders vraagt het een verklaring", () => {
  const local = prompt({ url: "http://127.0.0.1:4710/", sending: { allow: true, max: 50 } });
  assert.match(local, /--allow-writes/);
  assert.match(local, /hooguit 50/);
  const real = prompt({ sending: { allow: true, max: 5 } });
  assert.match(real, /--test-environment/);
  assert.match(real, /--declared-by/);
  assert.match(real, /stop daarvoor/);
  const none = prompt();
  assert.match(none, /niet toegestaan/);
  // Zonder opgegeven aantal krijgt inventory geen --max-writes: dan geldt het budget van loep, niet een getal van de backlog.
  const standard = prompt({ sending: { allow: true, max: null } });
  assert.doesNotMatch(standard, /--max-writes/);
  assert.match(standard, /standaardbudget van loep/);
});

test("een hervatting zegt wat de mens deed en begint bij pending", () => {
  const text = prompt({}, "De mens logde in.");
  assert.match(text, /Deze run loopt al\. De mens logde in\./);
  assert.match(text, /pending --run/);
});

test("de spelregels noemen de werkstroom, de tool en de stop bij een mens", () => {
  const text = prompt();
  assert.match(text, /audit waves --run \/runs\/voorbeeld --at-once 3/);
  assert.match(text, /onderzoek\.workflow\.js/);
  assert.match(text, /subagent-tool/);
  assert.match(text, /audit agent --run \/runs\/voorbeeld --task <taakbestand>/);
  assert.match(text, /vraag\.md/);
  assert.match(text, /uitvoer\.log/);
  assert.match(text, /curl en wget zijn geweigerd/);
  // De omgeving van de regie houdt de sleutel van de agent; de enige
  // regel die die uit de run houdt staat hier (#741).
  assert.match(text, /Schrijf je omgeving niet in de run/);
});

test("de commandoregel heeft de plugin, de tools en de weigeringen die een run nodig heeft", () => {
  const args = regieArgs({ agent: "claude", model: "een-model", command: null, passEnv: [] }, "prompt", "/runs/voorbeeld");
  const value = (flag: string): string | undefined => {
    const index = args.indexOf(flag);
    return index < 0 ? undefined : args[index + 1];
  };
  assert.equal(args[0], "-p");
  assert.equal(args[1], "prompt");
  assert.equal(value("--plugin-dir"), join(import.meta.dirname, "..", "..", ".."));
  assert.match(value("--tools") ?? "", /Workflow/);
  assert.match(value("--tools") ?? "", /Task/);
  assert.ok(args.includes("--no-session-persistence"));
  assert.equal(value("--output-format"), "stream-json");
  assert.equal(value("--add-dir"), "/runs/voorbeeld");
  const denials = args.slice(args.indexOf("--disallowedTools") + 1);
  for (const denied of ["WebFetch", "WebSearch", "Bash(curl:*)", "Bash(wget:*)", "Bash(nc:*)", "Bash(ssh:*)"]) assert.ok(denials.includes(denied), denied);
});

test("een eigen configuratiemap houdt de instellingen van de gebruiker buiten de run", () => {
  const home = tempDir("backlog-regie-");
  process.env["LOEP_HOME"] = home;
  assert.equal(regieEnvOf({ agent: "claude", model: "een-model", command: null, passEnv: [] })["CLAUDE_CONFIG_DIR"], join(home, ".loep", "claude-home"));
  // Zonder dit stopt claude -p een subagent die nog loopt na tien minuten, en is de run half af.
  assert.equal(regieEnvOf({ agent: "claude", model: "een-model", command: null, passEnv: [] })["CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS"], "21600000");
  // Every agent loep starts says what its shell hands back, and an answer of dossier fills that and no more.
  const claude = regieEnvOf({ agent: "claude", model: "een-model", command: null, passEnv: [] });
  assert.ok(maxAnswer(claude) > SHELL_OUTPUT_DEFAULT);
  assert.ok(maxAnswer(claude) < Number(claude["BASH_MAX_OUTPUT_LENGTH"]));
});

test("een site op deze machine herkent loep", () => {
  assert.equal(isLocalHost("http://127.0.0.1:4710/"), true);
  assert.equal(isLocalHost("http://localhost:4712/"), true);
  assert.equal(isLocalHost("http://192.168.1.5/"), true);
  assert.equal(isLocalHost("https://www.voorbeeld.nl/"), false);
  assert.equal(isLocalHost("https://notlocalhost.example/"), false);
});
