import { NAMESPACES, type Namespace } from "../lib/commands.ts";
import { CLI_OPTIONS } from "../lib/options.ts";
import { NO_LOGIN, type Site } from "./backlog.ts";
import { toolboxCli } from "./paths.ts";

/*
 * The command in vraag.md is written by the regie, and the regie reads text of the site while it works.
 * A page that talks the regie into proposing something would so choose the command a person sees under
 * the name of loep. Before loep shows it, it checks that the command calls the toolbox of loep with
 * known steps and options, and it says in its own words when the command opens sending or names an
 * origin that is not in the run (#913).
 */

/** A command of the regie as loep shows it: as its own, with a warning, or not at all. */
export type CommandVerdict =
  | { kind: "loep"; command: string }
  | { kind: "regie"; command: string; warningsNl: string[] }
  | { kind: "withheld"; reasonNl: string };

/** The steps outside `audit` and `dev` that a regie may propose; `session` drives a browser and is no step for a person. */
const OWN_NAME = new Set(["quick", "statement", "contribute"]);

/** Options that let a run send to a site, raise what it may send, or say a person accepted that. */
const SENDING_OPTIONS = new Set(["allow-writes", "test-environment", "max-writes", "add-origin", "declared-by", "sending-accepted"]);

/** Options that choose the program loep starts for an agent, or hand it variables of this machine. */
const PROGRAM_OPTIONS = new Set(["command", "pass-env"]);

/** Options and steps that put something on another machine. */
const LEAVING_OPTIONS = new Set(["toon", "toon-host", "toon-url", "live"]);

/** Options whose value is an origin, also when it is written without a scheme. */
const ORIGIN_OPTIONS = new Set(["test-environment", "add-origin", "origin", "also-origin", "mail-link-origin", "url", "mailbox"]);

/**
 * Characters a terminal acts on instead of showing: a carriage return or an escape can paint other text over
 * the command, so a person reads something else than loep checked. Tab is the one that stays.
 */
const HIDDEN = /[\u0000-\u0008\u000a-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/;

/** The text of the regie without the characters a terminal acts on, for loep to print. */
export function visibleText(text: string): string {
  return text.replace(/\r\n/g, "\n").split("\n").map((line) => line.replace(new RegExp(HIDDEN.source, "g"), "")).join("\n");
}

/** The question of the regie as loep prints it: every line marked, so no line of it reads as a line of loep. */
export function quotedNl(text: string, indent = ""): string[] {
  return visibleText(text).split("\n").map((line) => `${indent}> ${line}`.trimEnd());
}

/**
 * The words of one command line as a shell would split them, or null when the line does more than call
 * a program: a pipe, a second command, a redirection or an expansion lets it run something else.
 */
export function shellWords(line: string): string[] | null {
  if (HIDDEN.test(line)) return null;
  const words: string[] = [];
  let word = "";
  let inWord = false;
  let quote: "'" | '"' | null = null;
  for (let index = 0; index < line.length; index++) {
    const char = line[index] as string;
    if (quote === "'") {
      if (char === "'") quote = null;
      else word += char;
      continue;
    }
    if (quote === '"') {
      if (char === '"') quote = null;
      // `!` expands the history of an interactive shell, also between double quotes.
      else if (char === "$" || char === "`" || char === "!") return null;
      else if (char === "\\" && index + 1 < line.length) word += line[++index];
      else word += char;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      inWord = true;
    } else if (char === "\\" && index + 1 < line.length) {
      word += line[++index];
      inWord = true;
    } else if (char === " " || char === "\t") {
      if (inWord) words.push(word);
      word = "";
      inWord = false;
    } else if (";&|<>$`()#{}*?![]~".includes(char) && !(char === "#" && inWord) && !(char === "~" && inWord)) {
      return null;
    } else {
      word += char;
      inWord = true;
    }
  }
  if (quote !== null) return null;
  if (inWord) words.push(word);
  return words;
}

/** The origin of an address or of a bare host, lower case; null for a word that is neither. */
function originOf(value: string, bare: boolean): string | null {
  // Parsed as the toolbox parses it: `new URL` also reads `https:elders.example`, `https:\\elders.example` and an address with spaces around it.
  const parsed = (address: string): string | null => {
    try {
      const url = new URL(address);
      return url.host === "" ? null : `${url.protocol}//${url.host}`.toLowerCase();
    } catch {
      return null;
    }
  };
  return parsed(value) ?? (bare && /^[^\s/:@]+\.[^\s/:@.]{2,}\.?(:\d+)?(\/.*)?$/u.test(value.trim()) ? parsed(`https://${value.trim()}`) : null);
}

/** The origins that belong to the run: the site, the origins the backlog adds, also those it may send to, the login page and the mailbox. */
function runOrigins(site: Pick<Site, "url" | "alsoOrigins" | "login" | "mailbox" | "sending">): Set<string> {
  const known = new Set<string>();
  for (const value of [site.url, ...site.alsoOrigins, ...site.sending.to, site.login === null || site.login === NO_LOGIN ? "" : site.login.page, site.mailbox ?? ""]) {
    const origin = originOf(value, true);
    if (origin !== null) known.add(origin);
  }
  return known;
}

interface Line {
  problemNl: string | null;
  origins: string[];
  sends: boolean;
  leaves: boolean;
}

/** One line of the command: does it call the toolbox of loep, and what does it name? */
function readLine(words: string[]): Line {
  const result: Line = { problemNl: null, origins: [], sends: false, leaves: false };
  const refuse = (problemNl: string): Line => ({ ...result, problemNl });
  let rest: string[];
  if (words[0] === "loep") rest = words.slice(1);
  else if (words[0] === "node" && words[1] === toolboxCli) rest = words.slice(2);
  // The words of the regie stay out of what loep says itself: a page could have chosen them.
  else return refuse(words[0] === "node" ? "het roept een ander script aan dan de toolbox van loep" : "het roept een ander programma aan dan loep");
  const first = rest[0];
  if (first === "audit" || first === "dev") {
    if (!(NAMESPACES[first as Namespace] as readonly string[]).includes(rest[1] ?? "")) return refuse(`het noemt een stap die loep ${first} niet kent`);
    rest = rest.slice(2);
  } else if (first !== undefined && (Object.values(NAMESPACES).some((steps) => (steps as readonly string[]).includes(first)) || OWN_NAME.has(first))) {
    if (first === "contribute") result.leaves = true;
    rest = rest.slice(1);
  } else {
    return refuse("het noemt een stap die loep niet kent");
  }
  for (let index = 0; index < rest.length; index++) {
    const word = rest[index] as string;
    if (word === "-h") continue;
    if (word.startsWith("-")) {
      const match = /^--([a-z][a-z0-9-]*)(?:=(.*))?$/.exec(word);
      const name = match?.[1];
      if (name === undefined || !(name in CLI_OPTIONS)) return refuse("het noemt een optie die loep niet kent");
      if (PROGRAM_OPTIONS.has(name)) return refuse("het kiest welk programma loep voor een agent start, of welke variabelen dat programma krijgt");
      if (SENDING_OPTIONS.has(name)) result.sends = true;
      if (LEAVING_OPTIONS.has(name)) result.leaves = true;
      const spec = CLI_OPTIONS[name as keyof typeof CLI_OPTIONS] as { type: string };
      const value = match?.[2] ?? (spec.type === "string" ? rest[++index] : undefined);
      if (value !== undefined) {
        const origin = originOf(value, ORIGIN_OPTIONS.has(name));
        if (origin !== null) result.origins.push(origin);
      }
      continue;
    }
    const origin = originOf(word, false);
    if (origin !== null) result.origins.push(origin);
  }
  return result;
}

const listNl = (items: string[]): string => (items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} en ${items.at(-1) ?? ""}`);

/** What loep makes of the command the regie left in vraag.md, for the site of the run. */
export function vetCommand(command: string, site: Pick<Site, "url" | "alsoOrigins" | "login" | "mailbox" | "sending">): CommandVerdict {
  const lines = command.replace(/\\\n/g, " ").split("\n").map((line) => line.trim()).filter((line) => line !== "");
  if (lines.length === 0) return { kind: "withheld", reasonNl: "het commando is leeg" };
  const known = runOrigins(site);
  const foreign = new Set<string>();
  let sends = false;
  let leaves = false;
  for (const line of lines) {
    const words = shellWords(line);
    if (words === null) return { kind: "withheld", reasonNl: "het doet meer dan een stap van loep aanroepen, zoals een tweede commando, een pijp of een variabele" };
    const read = readLine(words);
    if (read.problemNl !== null) return { kind: "withheld", reasonNl: read.problemNl };
    for (const origin of read.origins) if (!known.has(origin)) foreign.add(origin);
    sends ||= read.sends;
    leaves ||= read.leaves;
  }
  const others = listNl([...foreign]);
  if (sends && !site.sending.allow) return { kind: "withheld", reasonNl: "het opent het versturen, en volgens de backlog mag deze site niets versturen" };
  if (sends && foreign.size > 0) return { kind: "withheld", reasonNl: `het opent het versturen en noemt ${others}, en die hoort niet bij de run` };
  const warningsNl: string[] = [];
  if (sends) warningsNl.push("Dit commando opent het versturen naar de site. Typ het alleen als je die omgeving zelf als testomgeving verklaart.");
  if (leaves) warningsNl.push("Dit commando zet iets van de run op een andere machine.");
  if (foreign.size > 0) warningsNl.push(`Dit commando noemt ${others}, en ${foreign.size === 1 ? "die hoort" : "die horen"} niet bij de run.`);
  return warningsNl.length === 0 ? { kind: "loep", command: lines.join("\n") } : { kind: "regie", command: lines.join("\n"), warningsNl };
}

/** The lines `loep run` and `loep resume` print under the question; `path` is the vraag.md a person can read. */
export function commandNl(verdict: CommandVerdict, path: string): string {
  switch (verdict.kind) {
    case "loep":
      return `\nCommando:\n${verdict.command}\n`;
    case "regie":
      return `\nDe regie stelt dit commando voor, na het lezen van de site. loep heeft het niet gemaakt.\n${verdict.warningsNl.join("\n")}\n\n${verdict.command}\n`;
    case "withheld":
      return `\nIn ${path} staat een commando dat loep niet toont: ${verdict.reasonNl}. De regie schreef het na het lezen van de site. Typ het niet zonder het zelf na te gaan.\n`;
  }
}

/** The same in the short form of `loep status`, two spaces in. */
export function commandStatusNl(verdict: CommandVerdict, path: string): string[] {
  switch (verdict.kind) {
    case "loep":
      return [`  Daarna: ${verdict.command}`];
    case "regie":
      return [`  Daarna, voorgesteld door de regie en niet door loep: ${verdict.command}`, ...verdict.warningsNl.map((line) => `  ${line}`)];
    case "withheld":
      return [`  Het commando in ${path} toont loep niet: ${verdict.reasonNl}.`];
  }
}
