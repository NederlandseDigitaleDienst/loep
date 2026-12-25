/**
 * What an agent that did not write a change says about it, after using the page. It gets two versions of the site,
 * one with the change and one without, in an order that chance decides, and it does not hear which is which, who made
 * the change, or what the measurements said. So it has to see the defect in one of them by itself: an agent that sees
 * it in neither did not look well, or the finding was wrong, and then its word about the change is worth nothing.
 */
export const VERSIONS = ["versie-1", "versie-2"] as const;
export type Version = (typeof VERSIONS)[number];
const SEEN_NL = ["ja", "nee", "kan niet bepalen"] as const;

export interface VersionAnswer {
  versie: Version;
  /** Whether the problem of the finding is there, also when only a part of it is. */
  probleem: (typeof SEEN_NL)[number];
  waaromNl: string;
  /** The observations in the sessions on this version that show it. */
  waarneming: string[];
}

export interface JudgeAnswer {
  versies: VersionAnswer[];
  /** What works or reads worse in one version than in the other, apart from the problem itself. */
  verschillen: { slechterOp: Version; watNl: string; waarneming: string[] }[];
  /** What the agent could not find out. */
  nietNagegaanNl: string[];
}

export type JudgedOutcome = "opgelost" | "niet opgelost" | "opgelost, met nieuwe schade" | "gebrek niet teruggezien" | "kan niet bepalen";

export interface Judgement {
  outcome: JudgedOutcome;
  /** Which version had the change. */
  changed: Version;
  withoutNl: string;
  withNl: string;
  /** What is worse with the change, in the words of the agent. */
  worseNl: string[];
  uncheckedNl: string[];
  /** Why earlier agents gave no judgement that holds; whoever reads the proposal has to know there were more. */
  earlierNl: string[];
  /** The agent and the model loep started, or null when somebody else started the agent. */
  by: { agent: string; model: string } | null;
}

/** The observations of an agent on one version that worked, each with whether it was on a page of the trial. */
export type Made = ReadonlyMap<string, { onPage: boolean }>;

const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

/** What is wrong with an answer; empty when it holds. */
export function answerProblems(input: unknown, made: Record<Version, Made>): string[] {
  if (input === null || typeof input !== "object" || Array.isArray(input)) return ["het antwoord is geen object met versies, verschillen en nietNagegaanNl"];
  const answer = input as Partial<Record<keyof JudgeAnswer, unknown>>;
  const problems: string[] = [];
  const shows = (at: string, version: Version, ids: unknown): void => {
    if (!Array.isArray(ids) || ids.length === 0) return void problems.push(`${at}.waarneming noemt geen waarneming`);
    for (const id of ids) if (!made[version].has(String(id))) problems.push(`${at}.waarneming: ${String(id)} is geen geslaagde waarneming op de site in ${version}`);
  };
  const versions = Array.isArray(answer.versies) ? (answer.versies as (Partial<VersionAnswer> | null)[]) : [];
  for (const version of VERSIONS) {
    const own = versions.filter((entry) => entry?.versie === version);
    if (own.length !== 1) {
      problems.push(`${version} staat er ${own.length} keer in versies, en moet er één keer staan`);
      continue;
    }
    const entry = own[0]!;
    if (!(SEEN_NL as readonly unknown[]).includes(entry.probleem)) problems.push(`${version}.probleem moet zijn: ${SEEN_NL.join(", ")}`);
    if (!isText(entry.waaromNl)) problems.push(`${version}.waaromNl zegt niet wat je zag`);
    // What could not be found out may have no observation: the page did not open, for one.
    if (entry.probleem === "kan niet bepalen") continue;
    shows(version, version, entry.waarneming);
    // A click can lead to another page of the site, so not every observation has to be on one of these.
    if (Array.isArray(entry.waarneming) && !entry.waarneming.some((id) => made[version].get(String(id))?.onPage)) problems.push(`${version}.waarneming: geen ervan is op een pagina uit de opdracht`);
  }
  if (!Array.isArray(answer.verschillen)) problems.push("verschillen moet een lijst zijn; leeg mag");
  else
    (answer.verschillen as (Partial<JudgeAnswer["verschillen"][number]> | null)[]).forEach((entry, position) => {
      const at = `verschillen[${position}]`;
      if (!VERSIONS.includes(entry?.slechterOp as Version)) return void problems.push(`${at}.slechterOp moet zijn: ${VERSIONS.join(", ")}`);
      if (!isText(entry!.watNl)) problems.push(`${at}.watNl zegt niet wat er slechter is`);
      shows(at, entry!.slechterOp!, entry!.waarneming);
    });
  if (!Array.isArray(answer.nietNagegaanNl) || !answer.nietNagegaanNl.every(isText)) problems.push("nietNagegaanNl moet een lijst met teksten zijn; leeg mag");
  return problems;
}

/** Text of an agent or a site as one line of Markdown: it cannot pass for a part of the text around it, and a tag it names outside code stays readable. */
export const markdownLine = (text: string): string =>
  text
    .replace(/\s+/g, " ")
    .trim()
    .split(/(`[^`]+`)/)
    .map((part, at) => (at % 2 === 1 ? part : part.replace(/</g, "&lt;")))
    .join("");

/** What an answer means for the change, now that it may be known which version had it. */
export function judgementOf(answer: JudgeAnswer, changed: Version, by: Judgement["by"]): Judgement {
  // Whoever reads this does not know the versions by their number.
  const line = (text: string): string => markdownLine(text.replace(/\bversie-([12])\b/gi, (_match, number: string) => (`versie-${number}` === changed ? "de pagina met de wijziging" : "de pagina zonder de wijziging")));
  const of = (version: Version): VersionAnswer => answer.versies.find((entry) => entry.versie === version)!;
  const after = of(changed);
  const before = of(VERSIONS.find((version) => version !== changed)!);
  const worseNl = answer.verschillen.filter((entry) => entry.slechterOp === changed).map((entry) => line(entry.watNl));
  // A problem that is still there with the change is there, whatever the agent saw without it.
  const outcome: JudgedOutcome =
    after.probleem === "ja" ? "niet opgelost" : after.probleem !== "nee" || before.probleem === "kan niet bepalen" ? "kan niet bepalen" : before.probleem === "nee" ? "gebrek niet teruggezien" : worseNl.length > 0 ? "opgelost, met nieuwe schade" : "opgelost";
  return { outcome, changed, withoutNl: line(before.waaromNl), withNl: line(after.waaromNl), worseNl, uncheckedNl: answer.nietNagegaanNl.map(line), earlierNl: [], by };
}

/** The task of the agent. It names no change, and nothing in it depends on which version has one. */
export function judgeTask(options: { dir: string; cli: string; findingNl: string; urls: readonly string[]; neverOpen?: readonly string[] | undefined }): string {
  const { dir, cli, findingNl, urls, neverOpen = [] } = options;
  return `# Vergelijk twee versies van een site

Je krijgt een bevinding over een site en twee versies van die site. Ze verschillen op een of meer plekken; dat kan iets kleins zijn dat je niet ziet. Wat er verschilt en waarom, zeggen we niet. Het probleem uit de bevinding kan in allebei zitten, in één van de twee, of in geen van beide.

## De bevinding

${findingNl.trim()}

## De pagina's

${urls.map((url) => `- ${url}`).join("\n")}

De adressen zijn in beide versies gelijk. Welke versie je ziet, hangt af van de map die je bij \`--run\` geeft:

\`\`\`
${VERSIONS.map((version) => `node ${cli} session start --run ${dir}/${version} --model "<naam en versie van je model>"`).join("\n")}
\`\`\`

Daarna werk je per versie met \`node ${cli} session <opdracht> --run ${dir}/<versie>\`. \`node ${cli} session --help\` toont de opdrachten.

Werk alleen op deze site.${neverOpen.length > 0 ? ` Open nooit, op geen enkele manier: ${neverOpen.join(", ")}.` : ""}

## Wat je doet

1. Doe in elke versie wat de bezoeker uit de bevinding doet: met het toetsenbord, met de schermlezer (\`speak\`), op een smal scherm, of door iets in te vullen. Bekijk het resultaat ook als afbeelding.
2. Zeg per versie of het probleem uit de bevinding er is. Is het voor een deel weg, dan is het er nog. Staat er iets anders dan de bevinding noemt, maar heeft de bezoeker er nog steeds last van, dan is het er ook nog. Een attribuut dat er staat is geen bewijs: wat het zegt moet kloppen, en wat het belooft moet werken.
3. Zoek wat er in de ene versie slechter werkt of leest dan in de andere. Kijk naar het onderdeel zelf en naar wat eromheen staat: de volgorde met Tab, de zichtbare focus, namen, tekst die weg is, en het smalle scherm. Noem het probleem uit de bevinding hier niet opnieuw. Een gebrek dat in beide versies gelijk is, telt niet mee.
4. Zeg wat je niet kon nagaan.

Lees geen bestanden in \`${dir}\` behalve deze opdracht en de afbeeldingen van je eigen sessies, en geen andere mappen van dit onderzoek. Je oordeelt op wat je in de browser ziet.

## Je antwoord

Schrijf \`${dir}/werk/antwoord.json\`:

\`\`\`json
{
  "versies": [
    { "versie": "versie-1", "probleem": "ja, nee of kan niet bepalen", "waaromNl": "een of twee zinnen met wat je zag", "waarneming": ["main-0003"] },
    { "versie": "versie-2", "probleem": "ja, nee of kan niet bepalen", "waaromNl": "een of twee zinnen met wat je zag", "waarneming": ["main-0004"] }
  ],
  "verschillen": [{ "slechterOp": "versie-1 of versie-2", "watNl": "wat daar slechter is", "waarneming": ["main-0007"] }],
  "nietNagegaanNl": ["wat je niet kon nagaan"]
}
\`\`\`

Een waarneming is het \`id\` dat een sessie-opdracht teruggeeft, uit de sessie op die versie. \`verschillen\` en \`nietNagegaanNl\` mogen leeg zijn. Noem in je tekst geen versienummers: schrijf wat er op de pagina gebeurt. Een beheerder die deze opdracht niet kent leest je zinnen.

Stop aan het eind beide sessies met \`session stop --run ${dir}/<versie>\`.
`;
}
