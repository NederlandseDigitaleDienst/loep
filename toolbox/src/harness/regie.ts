import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { writeAtomic } from "./atomic.ts";
import { NO_LOGIN, type Site } from "./backlog.ts";
import { BANS_FILE, banRules, bansInNote, bansNl, type Bans } from "../lib/bans.ts";
import { SEAL_INDEX } from "../lib/seal.ts";
import { cliCall, procedureFile, stateDir, toolboxCli, workflowFile } from "./paths.ts";

/*
 * The prompt of the regie: this site, what the person decided about it, and the rules of a session
 * without anybody beside it. How an audit goes is not here but in her procedure, `templates/regie.md`.
 * `writeBrief` puts the two in one file, and backend.ts puts that in the system prompt. There it is still
 * whole after the agent summarized the conversation, and no tool call is needed to read it. Everything
 * the procedure needs a person for becomes a stop with a vraag.md.
 *
 * The procedure comes from this checkout, so the procedure, the toolbox and the workflow of a run are
 * the same version as loep. The skill of the plugin is for the assistant of the person: it starts loep
 * and explains the outcome, and a regie never sees it.
 */

/**
 * Write what a regie works from: her procedure, and after it the prompt with this site and its rules. Both go into
 * the system prompt. In the conversation the prompt would be gone after the first summary, and with it what the
 * person allowed. Written again for every turn, because the prompt says how the last one ended.
 */
export function writeBrief(slug: string, prompt: string): string {
  const path = join(stateDir(), slug, "opdracht.md");
  writeFileSync(path, `${readFileSync(procedureFile, "utf8").trimEnd()}\n\n# Je opdracht\n\n${prompt}\n`, { mode: 0o600 });
  return path;
}

/** Where the regie finds a list with addresses of the person: a copy in her work folder. */
export const listFile = (slug: string, which: "urls" | "chosen"): string => join(stateDir(), slug, which === "urls" ? "adressen.txt" : "gekozen.txt");

/** What the person forbade on this site: the list, and every sentence of the note that forbids something. */
export const bansOf = (site: Site): Bans => ({ version: 1, forbidden: [...new Set([...site.forbidden, ...bansInNote(site.note)])], neverPress: site.neverPress });

/** Put the bans in the run, where every agent and every page loep opens gets them from. A sealed run stays as it is. */
export function placeBans(site: Site, run: string): void {
  const path = join(run, BANS_FILE);
  const bans = bansOf(site);
  if (existsSync(join(run, SEAL_INDEX)) || (!existsSync(path) && bans.forbidden.length + bans.neverPress.length === 0)) return;
  const text = `${JSON.stringify(bans, null, 2)}\n`;
  if (!existsSync(path) || readFileSync(path, "utf8") !== text) writeAtomic(path, text);
}

export interface RegieOptions {
  site: Site;
  run: string;
  /** Agents at the same time, as the phases of the workflow can have them. */
  atOnce: number;
  /** What a person did since the last stop; absent on a first start. */
  resumeNl?: string | null | undefined;
}

/** A site on this machine: sending there reaches nobody, so the toolbox allows it without a declaration. */
export function isLocalHost(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return false;
  }
  if (host === "localhost" || host === "::1" || host.endsWith(".localhost")) return true;
  if (/^127\./.test(host)) return true;
  if (/^10\./.test(host) || /^192\.168\./.test(host)) return true;
  return /^172\.(1[6-9]|2\d|3[01])\./.test(host);
}

const quip = (items: string[]): string => items.map((item) => `"${item}"`).join(", ");

/** What the person answered about sending, in the words the regie needs to run inventory the right way. */
function sendingNl(site: Site): string {
  if (!site.sending.allow) return "niet toegestaan: agents drukken wel op een verzendknop met de vaste testwaarden, maar inventory krijgt geen --allow-writes en geen --test-environment.";
  const { max } = site.sending;
  const local = isLocalHost(site.url);
  // What reaches somebody has to be declared by the person. On this machine nobody gets the message.
  const declared = (site.sending.to.length > 0 ? site.sending.to : [site.url]).filter((url) => !isLocalHost(url)).map((url) => new URL(url).origin);
  // Without a max the budget of loep holds, and inventory gets no --max-writes: a number loep made up would replace it.
  if (declared.length === 0) return `op deze machine toegestaan met --allow-writes, ${max === null ? "met het budget dat loep daar zelf zet" : `hooguit ${max} verzendingen voor de hele run (inventory --max-writes ${max})`}.`;
  const flags = `${local ? "--allow-writes " : ""}${declared.map((origin) => `--test-environment ${origin}`).join(" ")}`;
  return `alleen op een verklaarde testomgeving, ${max === null ? "met het standaardbudget van loep" : `hooguit ${max} verzendingen`}. De gebruiker verklaart die omgeving zelf en draait inventory daarom zelf in een terminal: stop daarvoor (zie de spelregels) en zet in vraag.md het hele inventory-commando met ${flags} --declared-by "<naam>, <functie>"${max === null ? "" : ` --max-writes ${max}`}.`;
}

function loginNl(site: Site, run: string): string {
  if (site.login === NO_LOGIN) return "geen: de site heeft geen inlog die erbij hoort.";
  // Nobody said anything, and that is no answer: read as one, a part behind a login is left out without anybody deciding it.
  if (site.login === null) return "de gebruiker gaf er geen op, en zei ook niet dat er geen is. Meldt inventory een wachtwoordveld, dan is dat dus nog niet beantwoord: stop en vraag het, zoals stap 2 zegt.";
  const role = site.login.role === "" ? "de rol van het testaccount" : `"${site.login.role}"`;
  return `de site staat achter een inlog op ${site.login.page}. De gebruiker logt zelf in, twee keer (de meting en de sessieproef), op een machine met een scherm: stop daarvoor en zet de commando's in vraag.md, eerst \`${cliCall(toolboxCli, "login", "--run", run, "--url", site.login.page, "--role", role)}\`, daarna hetzelfde met --idle. Vraag het testaccount en nooit een echt account, en geen wachtwoord. Zegt loep later dat de inlogsessie is verlopen, stop dan weer en zet alleen het eerste commando in vraag.md; draai na het inloggen waves opnieuw.`;
}

function mailboxNl(site: Site): string {
  if (!site.mailbox) return "geen: pagina's die alleen via een link in een e-mail te bereiken zijn, blijven open.";
  return `de run heeft een mailbox (${site.mailbox}). De gebruiker draait inventory zelf, in een terminal, met --mailbox ${site.mailbox} en bevestigt dat; stop daarvoor. De inloggegevens van de mailbox staan in de omgeving of de sleutelhanger, nooit in het gesprek of een bestand.`;
}

/**
 * The evaluation of the last round of this site before this one, or null. The regie cannot look for it: the
 * fence closes every run but her own, and `evaluate --previous` reads it outside.
 */
export function previousEvaluation(run: string): string | null {
  const site = dirname(run);
  if (!existsSync(site)) return null;
  const earlier = readdirSync(site).filter((name) => /^\d{4}-\d{2}-\d{2}/.test(name) && name < basename(run)).sort().reverse();
  return earlier.map((name) => join(site, name, "evaluation.json")).find((path) => existsSync(path)) ?? null;
}

/** The prompt the regie gets: the site, what the person decided, and the rules of a headless session. */
/**
 * What loep says when a regie ended its turn with the run half done. It happens: the agent reports
 * "the explorer is working on it" and stops, and nothing follows. The harness is the layer that can
 * start the next turn, so it does, and this is what it says.
 */
export function continueNl(run: string): string {
  return `De vorige beurt stopte zonder een vraag achter te laten en zonder de run te verzegelen, terwijl het onderzoek nog niet af was. Ga verder met je procedure: draai eerst \`${cliCall(toolboxCli, "pending", "--run", run, "--brief")}\` en werk door tot de run verzegeld is. Geef de beurt pas terug als dat zo is, of als er echt een mens nodig is.`;
}

export function regiePrompt(options: RegieOptions): string {
  const { site, run } = options;
  const lines: string[] = [];
  lines.push(`Je voert een toegankelijkheidsonderzoek uit volgens de procedure van de regie hierboven, precies zoals die het beschrijft. Site: ${site.url}. In die procedure is \`RUN\` deze map: ${run}. \`LOEP\` is \`node ${toolboxCli}\`.`);
  lines.push("");
  lines.push("De gebruiker maakte de keuzes hieronder vooraf. Stel ze niet opnieuw, en vraag niets wat de toolbox zelf vaststelt.");
  lines.push("");
  lines.push(`- Naam van de site in het rapport: ${site.name}`);
  lines.push(`- Organisatie van de site: ${site.organisation === "" ? "onbekend; vraag het alleen als het rapport het nodig heeft" : site.organisation}`);
  lines.push(`- Doel van het onderzoek: ${site.purpose === "verantwoorden" ? "verantwoorden hoe de site ervoor staat (purpose verantwoorden)" : "de site beter maken (purpose verbeteren)"}`);
  const scope = [`alles op de origin van ${site.url}`];
  if (site.alsoOrigins.length > 0) scope.push(`daarnaast ${quip(site.alsoOrigins)}, elk met een eigen --also-origin`);
  if (site.excludePaths.length > 0) scope.push(`zonder ${quip(site.excludePaths)}, elk met een eigen --exclude-path`);
  if (site.urls !== null) scope.push(`de steekproef komt uit de lijst van de gebruiker, --urls ${listFile(site.slug, "urls")}`);
  if (site.chosen !== null) scope.push(`deze pagina's horen er zeker in, --chosen ${listFile(site.slug, "chosen")}`);
  if (site.maxPages !== null) scope.push(`hooguit ${site.maxPages} pagina's zoeken, --max-pages ${site.maxPages}`);
  lines.push(`- Afbakening: ${scope.join("; ")}.${site.neverOpen.length > 0 ? ` Geen agent opent of bevraagt ${quip(site.neverOpen)}, op geen enkele manier.` : ""}`);
  // An origin nobody spoke about is a question and no answer: without this the scope above reads as if it were settled.
  const outside = site.outsideOrigins.length > 0 ? `${quip(site.outsideOrigins)} ${site.outsideOrigins.length === 1 ? "hoort" : "horen"} er niet bij: haalt een pagina daar inhoud op, ga dan door. ` : "";
  lines.push(`- Andere adressen: ${outside}Over ${outside === "" ? "adressen buiten de afbakening" : "elk ander adres buiten de afbakening"} zei de gebruiker niets. Meldt inventory dat een pagina daar inhoud ophaalt, dan is dat nog niet beantwoord: stop en vraag het, zoals stap 2 zegt.`);
  lines.push(`- Versturen: ${sendingNl(site)}`);
  lines.push(`- Inlog: ${loginNl(site, run)}`);
  lines.push(`- Mailbox: ${mailboxNl(site)}`);
  if (site.navigationDelay !== null) lines.push(`- Tempo: zet ${site.navigationDelay} seconde tussen twee navigaties naar de site, met --navigation-delay ${site.navigationDelay} bij inventory; dat geldt daarna voor de hele run, ook voor de veegronde en de sessies van de agents. De eigenaar vroeg om dat tempo.`);
  lines.push(`- Agents tegelijk: ${options.atOnce}. Geef dat aan estimate mee als --at-once ${options.atOnce} en aan de golven als --at-once ${options.atOnce}. Start je eigen sessie in stap 6 met --max-sessions ${options.atOnce + 1}.`);
  lines.push(`- Model: alle agents draaien op ${site.choice.model}, met ${site.choice.agent}. Geef bij evaluate --model ${site.choice.model} mee, en geef waves geen --agent, --model, --command, --pass-env of --models mee.`);
  if (site.vendorTags.length > 0) lines.push(`- Leverancier: de namen van de elementen beginnen met ${quip(site.vendorTags)}; geef ze aan inventory mee met --vendor-tags ${site.vendorTags.join(",")}.`);
  else lines.push("- Leverancier: onbekend; ga zonder door.");
  const previous = site.previous ?? previousEvaluation(run);
  if (previous !== null) lines.push(`- Eerder onderzoek van deze site: geef bij evaluate en bij merge --previous ${previous} mee, zodat een bevinding op dezelfde plek haar nummer houdt. Lezen kun je dat niet, en dat hoeft ook niet: loep leest het.`);
  if (site.note !== "") lines.push(`- Wat de gebruiker verder meegaf: ${site.note}`);
  const bans = bansNl(banRules(bansOf(site), { url: site.url, maySend: site.sending.allow }));
  if (bans !== "") lines.push("", bans, "", "loep geeft dit zelf door aan elke agent die je start.");
  if (options.resumeNl) {
    lines.push("");
    lines.push(`Deze run loopt al. ${options.resumeNl}`);
    lines.push("Draai eerst `pending --run <run> --brief` en ga verder waar de run staat; meet niets opnieuw wat al gemeten is.");
  }
  lines.push("");
  lines.push("Spelregels die boven de procedure gaan:");
  lines.push("");
  const neverOpenArgs = site.neverOpen.flatMap((host) => ["--never-open", host]);
  lines.push(`1. Start een agent nooit zelf. Stap 6 draai je met \`${cliCall(toolboxCli, "waves", "--run", run, "--at-once", String(options.atOnce), ...neverOpenArgs)}\`: dat ene commando zet de golven van ${workflowFile} in gang, start de agents en zegt zelf wanneer de run klaar is. Laat het uitvoeren en lees de laatste veertig regels; een golf met honderdvijftig agents over twintig ronden is hier de bedoeling. Een losse agent start je met \`${cliCall(toolboxCli, "agent", "--run", run, "--task", "<taakbestand>", ...neverOpenArgs)}\`. Een andere manier is er niet: je hebt geen gereedschap om zelf subagents te starten.`);
  lines.push("2. Kan een stap alleen met een mens, of wijst loep je naar een terminal, dan stop je. Schrijf in vraag.md in je werkmap, onder precies die naam en zonder datum erin: de vraag in gewone zinnen, het exacte commando tussen drie backticks, en wat er daarna moet bestaan. Verzin geen antwoord, ga niet verder, en teken nooit en verklaar nooit een testomgeving.");
  lines.push("3. Houd lange uitvoer uit je context: schrijf wat lang is naar uitvoer.log in je werkmap en lees daar de laatste veertig regels van.");
  lines.push("4. Meet de site nooit buiten loep om: geen eigen browsers, geen eigen verzoeken naar de site, geen WebFetch. Bash staat open voor gereedschap en voor de commando's uit de procedure, maar een verzoek aan de site gaat altijd via loep; curl en wget zijn geweigerd en een eigen scriptje met fetch mag niet. Je schrijft alleen in de run, in je werkmap en in /tmp. Weigert loep een commando, dan staat de reden erbij. Zoek er geen weg omheen: is het echt nodig, dan is het een vraag voor vraag.md.");
  lines.push("5. Schrijf je omgeving niet in de run en niet in je werkmap: geen `env`, geen lijst variabelen met hun waarde. Daar staat de sleutel van je agent in, en die hoort niet in het transcript of in het bewijs. Noem een variabele die je nodig hebt zonder de waarde.");
  lines.push(`6. Is je gesprek samengevat, of weet je niet zeker waar de run staat, draai dan eerst \`${cliCall(toolboxCli, "pending", "--run", run, "--brief")}\` en ga verder bij de stap die daar volgt. Draai geen eerdere stap opnieuw: explore, check-site en sweep vernieuwen het bewijs, en dan vervallen oordelen die al klaar zijn. Gebruik \`tasks --reopen\` en \`--reopen-all\` nooit uit jezelf.`);
  lines.push("");
  lines.push(`Je werkmap is ${join(stateDir(), site.slug)}; de run staat daar met --add-dir open. Alles wat je in de run schrijft, moet loep zelf geschreven hebben: het zegel dekt het bewijs in de run.`);
  return lines.join("\n");
}
