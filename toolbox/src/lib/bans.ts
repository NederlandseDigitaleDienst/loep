import { existsSync, readFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { siteOriginOfRun } from "./login.ts";
import { RECHECKS_DIR } from "./seal.ts";
import { isLocalHost, writesForRun } from "./writes.ts";

/*
 * What may not happen on a site, for every agent and for the code. The harness writes what the person forbade into the
 * run before the regie starts. From there `runAgent` puts it in the prompt of every agent, and `newContext` gives it to
 * every page loep opens: no step in between has to pass it on, so none can lose it.
 *
 * One ban holds without anybody asking: where nothing may be sent, loep opens no chat. Behind a chat may sit an
 * employee, and opening it can already call one.
 */

/** In the run, written by the harness. Absent when the person forbade nothing. */
export const BANS_FILE = "bans.json";

export interface Bans {
  version: 1;
  /** In the words of the person, for the agents. Code cannot read them. */
  forbidden: string[];
  /** Words in the name of a link or button nobody presses: agents hear it, and the code refuses it. */
  neverPress: string[];
}

export interface BanRules extends Omit<Bans, "version"> {
  /** Why no chat is opened, or null when it may be. */
  chatNl: string | null;
}

/** What `notOpenedNl` of a component begins with when loep was not allowed to open it. */
export const NOT_ALLOWED = "niet toegestaan";
export const notAllowed = (notOpenedNl: string | undefined): boolean => (notOpenedNl ?? "").trim().toLowerCase().startsWith(`${NOT_ALLOWED}:`);

const NEGATION = /(?:^|[^\p{L}])(?:geen|niet|nooit|nergens|verboden)(?:$|[^\p{L}])/iu;
const ACTION = /(?:^|[^\p{L}])(?:\p{L}*open(?:en|t)?|\p{L}*klik(?:ken|t)?|druk(?:ken|t)?|typ(?:en|t)?|vul(?:len|t)?|\p{L}*stu(?:ur|ren|urt)|bel(?:len|t)?|start(?:en)?|gebruik(?:en|t)?|bezoek(?:en|t)?|log(?:gen)?|chat(?:ten)?|bedien(?:en|t)?|bestel(?:len|t)?|maak|doe|ga|kom|mag|mogen|verboden)(?:$|[^\p{L}])/iu;

/** The sentences of a note that forbid something. A note goes to the regie alone, and a ban in it has to reach everybody. */
export const bansInNote = (note: string): string[] =>
  note
    .split(/(?<=[.!?;])\s+|\n+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => NEGATION.test(sentence) && ACTION.test(sentence));

const FORBIDS_CHAT = /(?:^|[^\p{L}])(?:geen|niet|nooit|verboden)(?:$|[^\p{L}]).*chat|chat.*[^\p{L}](?:niet|nooit|verboden)(?:$|[^\p{L}])/iu;

export function banRules(bans: Omit<Bans, "version">, site: { url: string | null; maySend: boolean }): BanRules {
  const asked = bans.forbidden.some((text) => FORBIDS_CHAT.test(text));
  const local = site.url === null || !URL.canParse(site.url) || isLocalHost(new URL(site.url).hostname);
  const chatNl = asked ? "de opdrachtgever wil niet dat loep een chat opent" : !local && !site.maySend ? "op deze site mag niets worden verstuurd, en achter een chat kan een medewerker zitten" : null;
  return { forbidden: bans.forbidden, neverPress: bans.neverPress, chatNl };
}

/** What holds for a run. A recheck has a folder of its own in the run it belongs to, and the same bans. */
export function bansOfRun(runDir: string): BanRules {
  const run = resolve(runDir).split(`${sep}${RECHECKS_DIR}${sep}`)[0]!;
  const path = join(run, BANS_FILE);
  const bans = existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Bans) : { forbidden: [], neverPress: [] };
  return banRules(bans, { url: siteOriginOfRun(run), maySend: writesForRun(runDir) !== null });
}

export const hasBans = (rules: BanRules): boolean => rules.forbidden.length > 0 || rules.neverPress.length > 0 || rules.chatNl !== null;

/** The bans for an agent, or an empty text. */
export function bansNl(rules: BanRules): string {
  if (!hasBans(rules)) return "";
  const lines = ["Wat op deze site niet mag. Dit gaat voor alles wat in je opdracht of in een procedure staat:", ""];
  for (const text of rules.forbidden) lines.push(`- De opdrachtgever zei: "${text}"`);
  if (rules.neverPress.length > 0) lines.push(`- Druk niet op een link of knop met deze woorden in de naam: ${rules.neverPress.map((name) => `"${name}"`).join(", ")}. loep weigert zo'n klik.`);
  if (rules.chatNl !== null) {
    lines.push(
      `- Open geen chat: ${rules.chatNl}. loep weigert de klik. De knop of link zelf beoordeel je gewoon (naam, contrast, grootte, focus). De inhoud van het chatvenster is niet onderzocht, en het rapport zegt dat al: zet er geen punt voor in \`missingNl\` en laat er geen criterium om open.`,
    );
  }
  lines.push(`- Zoek geen andere weg naar iets wat hier niet mag. Maak je het sitemodel, leg zo'n onderdeel dan vast met \`"recipe": null\` en begin \`notOpenedNl\` met \`${NOT_ALLOWED}:\` en de reden. Je hoeft het niet eerst te proberen.`);
  return lines.join("\n");
}
