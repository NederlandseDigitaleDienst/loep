import { readFileSync } from "node:fs";
import { join } from "node:path";
import { OWN_CLASSES, type CompareInput, type FindingsSummary, type OwnClass } from "../commands/compare-findings.ts";
import { canonicalJson, sha256 } from "./canonical.ts";
import { TEMPLATES_DIR } from "./procedures.ts";
import { random } from "./random.ts";
import { criterionById, type WcagVersion } from "./wcag.ts";

/*
 * The package for an expert who judges findings without knowing where they come from
 * (validatie/deskundigen/protocol.md): findings of loep and findings of the other expert that loep
 * missed, in one shape and in random order, as one HTML file to fill in. Which finding came from
 * where goes into a key that stays with whoever leads the comparison.
 */

export const ORIGINS = ["loep", "deskundige"] as const;
export type Origin = (typeof ORIGINS)[number];

export const ANSWER_CLASSES = [...OWN_CLASSES, "niet-na-te-gaan"] as const;
export type AnswerClass = OwnClass | "niet-na-te-gaan";
export const GUESSES = ["programma", "mens", "geen-idee"] as const;
export type Guess = (typeof GUESSES)[number];

/** One finding as the expert sees it: nothing here may say who found it. */
export interface PackageItem {
  nr: string;
  criterion: string;
  url: string;
  whereNl: string;
  claimNl: string;
}

export interface ExpertPackage {
  schema: "loep/expert-package/1";
  label: string;
  wcagVersion: WcagVersion;
  items: PackageItem[];
}

export interface ExpertKey {
  schema: "loep/expert-key/1";
  label: string;
  /** Binds the answers to the findings they are about. */
  packageSha256: string;
  evaluationSha256: string;
  seed: number;
  /** Findings that could be chosen, and how many were. */
  population: Record<Origin, number>;
  chosen: Record<Origin, number>;
  /** `rewritten`: the text in the package was given by hand, because the original gave its origin away. */
  items: { nr: string; origin: Origin; id: string; rewritten: boolean }[];
}

export interface ExpertAnswers {
  schema: "loep/expert-answers/1";
  package: string;
  /** 1 or 2: never a name. */
  judge: number;
  /** False in a file saved halfway. */
  finished: boolean;
  items: { nr: string; class: AnswerClass; reasonNl: string }[];
  guesses: { nr: string; origin: Guess }[];
}

/** Texts written by hand for findings whose own text gives their origin away, by `loep:<id>` or `deskundige:<id>`; `url` when the page itself was not an address. */
export type Rewrites = Record<string, { claimNl: string; whereNl: string; url?: string }>;

export const DEFAULT_MAX = 40;

/**
 * Words that only loep writes: its own name and parts, the engines it runs, and its page labels.
 * Some are ordinary words on a site too ("dossier"); a text given by hand goes through as it is.
 */
const OWN_WORDS = /\b(?:loep|toolbox|veegronde|dossier|axe(?:-core)?|alfa|qualweb|ibm|sitemodel|beoordelaar|verifieerder|[PD]\d{2,})\b/i;

function shuffled<T>(items: T[], next: () => number): T[] {
  const result = [...items];
  for (let index = result.length - 1; index > 0; index--) {
    const other = Math.floor(next() * (index + 1));
    [result[index], result[other]] = [result[other]!, result[index]!];
  }
  return result;
}

interface Candidate {
  origin: Origin;
  id: string;
  criterion: string;
  /** Null when the reference names no address. */
  url: string | null;
  whereNl: string;
  claimNl: string;
}

/** Code in a place, such as a selector: loep writes that, an expert describes the place. */
const CODE = /`|>>>| > |\[[\w-]+(?:[*^$~|]?=[^\]]*)?\]|#[a-z][\w-]*|\b[a-z][\w-]*\.[a-z_][\w-]*/i;

/** What in a text says who wrote it, or null. */
const givesAway = (claimNl: string, whereNl: string): string | null => OWN_WORDS.exec(`${claimNl} ${whereNl}`)?.[0] ?? CODE.exec(whereNl)?.[0] ?? null;

/** The address of a page as the reference names it: a full address, a path from the root, or "alle". Null for anything else. */
function pageUrl(page: string, baseUrl: string): string | null {
  if (page === "alle") return baseUrl;
  if (/\s/.test(page) || !/^(?:https?:\/\/|\/)/i.test(page) || !URL.canParse(page, baseUrl)) return null;
  return new URL(page, baseUrl).href;
}

/** The findings of loep under the criteria of the reference's version of WCAG, each at the first place it names: an expert finding names one place, so more would show the origin. */
function ofLoep(input: CompareInput): Candidate[] {
  return input.ours.filter((finding) => criterionById(finding.criterion)?.versions.includes(input.audit.wcagVersion)).map((finding) => {
    const place = finding.locations[0];
    const url = place ? (input.legend[place.page]?.url ?? input.documents.items[place.page]?.url) : undefined;
    return { origin: "loep", id: finding.id, criterion: finding.criterion, url: url ?? input.baseUrl, whereNl: place?.where ?? "", claimNl: finding.titleNl };
  });
}

/**
 * The findings of the expert that neither classification linked to one of loep. One that was linked
 * is in the package already, in the words of loep. One that is gone or out of reach according to
 * both classifications says nothing about what loep missed.
 */
function ofExpert(input: CompareInput, summary: FindingsSummary): Candidate[] {
  return input.reference
    .filter((finding) => {
      const merged = summary.findings.find((entry) => entry.id === finding.id)!;
      return merged.ours.a.length + merged.ours.b.length === 0 && merged.agreed !== "niet-meer-aanwezig" && merged.agreed !== "buiten-bereik";
    })
    .map((finding) => ({
      origin: "deskundige",
      id: finding.id,
      criterion: finding.criterion,
      url: pageUrl(finding.page, input.baseUrl),
      whereNl: [finding.where, finding.state].filter(Boolean).join(", "),
      claimNl: finding.descriptionNl,
    }));
}

export function makePackage(options: { label: string; input: CompareInput; summary: FindingsSummary; seed: number; max?: number; rewrites?: Rewrites }): { pack: ExpertPackage; key: ExpertKey } {
  const { label, input, summary, seed, max = DEFAULT_MAX, rewrites = {} } = options;
  if (!/^[A-Za-z0-9-]{1,20}$/.test(label)) throw new Error(`label "${label}": gebruik letters, cijfers en streepjes, zoals S1, en niet de naam van de site`);
  const next = random(seed);
  const all: Record<Origin, Candidate[]> = { loep: ofLoep(input), deskundige: ofExpert(input, summary) };
  const refs = new Set(ORIGINS.flatMap((origin) => all[origin].map((entry) => `${origin}:${entry.id}`)));
  const unknown = Object.keys(rewrites).filter((ref) => !refs.has(ref));
  if (unknown.length > 0) throw new Error(`teksten voor bevindingen die niet in het pakket kunnen komen: ${unknown.join(", ")}`);

  const chosen = shuffled(ORIGINS.flatMap((origin) => shuffled(all[origin], next).slice(0, max)), next);
  if (chosen.length === 0) throw new Error("er zijn geen bevindingen om te beoordelen");
  const width = Math.max(2, String(chosen.length).length);
  const problems: string[] = [];
  const items = chosen.map((entry, index) => {
    const ref = `${entry.origin}:${entry.id}`;
    const given = rewrites[ref];
    const text = given ?? entry;
    const url = given?.url ?? entry.url;
    const word = given ? null : givesAway(text.claimNl, text.whereNl);
    if (url === null || !URL.canParse(url)) problems.push(`- ${ref}: de pagina is geen adres`);
    if (word) problems.push(`- ${ref}: "${word}" in: ${text.claimNl} (${text.whereNl})`);
    if (!text.claimNl?.trim() || !text.whereNl?.trim()) problems.push(`- ${ref}: ${text.claimNl?.trim() ? "geen plek" : "geen omschrijving"}`);
    return { nr: `B${String(index + 1).padStart(width, "0")}`, ref: entry, given: given !== undefined, url: url!, claimNl: text.claimNl, whereNl: text.whereNl };
  });
  if (problems.length > 0) throw new Error(`Deze bevindingen verraden hun herkomst of zijn niet compleet. Geef met --texts per bevinding een eigen "claimNl" en "whereNl", en zo nodig "url":\n${problems.join("\n")}`);

  const pack: ExpertPackage = { schema: "loep/expert-package/1", label, wcagVersion: input.audit.wcagVersion, items: items.map(({ nr, ref, url, claimNl, whereNl }) => ({ nr, criterion: ref.criterion, url, whereNl, claimNl })) };
  const count = (list: Candidate[]): Record<Origin, number> => Object.fromEntries(ORIGINS.map((origin) => [origin, list.filter((entry) => entry.origin === origin).length])) as Record<Origin, number>;
  const key: ExpertKey = {
    schema: "loep/expert-key/1",
    label,
    packageSha256: sha256(canonicalJson(pack)),
    evaluationSha256: input.evaluationSha256,
    seed,
    population: count([...all.loep, ...all.deskundige]),
    chosen: count(chosen),
    items: items.map(({ nr, ref, given }) => ({ nr, origin: ref.origin, id: ref.id, rewritten: given })),
  };
  return { pack, key };
}

const escape = (text: string): string => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

const ANSWER_NL: Record<AnswerClass, string> = { terecht: "Terecht", discutabel: "Discutabel", onterecht: "Onterecht", "niet-na-te-gaan": "Niet na te gaan" };

function itemHtml(item: PackageItem): string {
  const page = /^https?:/i.test(item.url) ? `<a href="${escape(item.url)}" target="_blank" rel="noreferrer">${escape(item.url)} (nieuw tabblad)</a>` : escape(item.url);
  const radio = (value: AnswerClass): string => `<label><input type="radio" name="oordeel-${item.nr}" value="${value}"> ${ANSWER_NL[value]}</label>`;
  return `<section class="bevinding" id="${item.nr}" data-nr="${item.nr}" aria-labelledby="kop-${item.nr}">
<h3 id="kop-${item.nr}" tabindex="-1">${item.nr}. ${escape(item.claimNl)}</h3>
<dl><dt>Criterium</dt><dd>${item.criterion} ${escape(criterionById(item.criterion)?.titleNl ?? "")}</dd><dt>Pagina</dt><dd>${page}</dd><dt>Plek</dt><dd>${escape(item.whereNl)}</dd></dl>
<fieldset><legend>Uw oordeel over ${item.nr}</legend>${ANSWER_CLASSES.map(radio).join("")}</fieldset>
<label class="veld" for="reden-${item.nr}">Toelichting bij ${item.nr} (verplicht, behalve bij Terecht)</label>
<textarea id="reden-${item.nr}" rows="2"></textarea>
</section>`;
}

const guessHtml = (item: PackageItem): string =>
  `<li><label for="gok-${item.nr}">${item.nr}. ${escape(item.claimNl)}</label> <select id="gok-${item.nr}" data-gok="${item.nr}"><option value="geen-idee">Geen idee</option><option value="programma">Een programma</option><option value="mens">Een mens</option></select></li>`;

/** The one file an expert gets: instructions, the findings and the fields. It works offline and sends nothing. */
export function formHtml(pack: ExpertPackage): string {
  const values: Record<string, string> = {
    label: escape(pack.label),
    count: String(pack.items.length),
    wcag: pack.wcagVersion,
    package: sha256(canonicalJson(pack)),
    items: pack.items.map(itemHtml).join("\n"),
    guesses: pack.items.map(guessHtml).join("\n"),
  };
  return readFileSync(join(TEMPLATES_DIR, "deskundige-formulier.html"), "utf8").replace(/\{\{(\w+)\}\}/g, (_, name: string) => values[name]!);
}

/** What is wrong with a filled-in form, against the key of its package. */
export function answerProblems(candidate: unknown, key: ExpertKey): string[] {
  if (candidate === null || typeof candidate !== "object") return ["het bestand is geen ingevuld formulier"];
  const answers = candidate as Partial<ExpertAnswers>;
  if (answers.schema !== "loep/expert-answers/1" || !Array.isArray(answers.items) || !Array.isArray(answers.guesses)) return ["het bestand is geen ingevuld formulier (schema loep/expert-answers/1)"];
  const problems: string[] = [];
  if (answers.package !== key.packageSha256) problems.push("het formulier hoort bij een ander pakket dan deze sleutel");
  if (answers.finished !== true) problems.push("dit is een tussenstand: de oordelen zijn nog niet afgerond");
  if (answers.judge !== 1 && answers.judge !== 2) problems.push("er staat niet in of dit beoordelaar 1 of 2 is");
  const known = new Set(key.items.map((item) => item.nr));
  for (const { nr } of key.items) {
    const given = answers.items.filter((entry) => entry?.nr === nr);
    if (given.length !== 1) problems.push(`${nr}: ${given.length === 0 ? "geen oordeel" : "meer dan één oordeel"}`);
    else if (!ANSWER_CLASSES.includes(given[0]!.class)) problems.push(`${nr}: "${String(given[0]!.class)}" is geen oordeel uit het formulier`);
    else if (given[0]!.class !== "terecht" && !given[0]!.reasonNl?.trim()) problems.push(`${nr}: ${ANSWER_NL[given[0]!.class].toLowerCase()} zonder toelichting`);
  }
  for (const list of [answers.items, answers.guesses]) for (const entry of list) if (!known.has(entry?.nr)) problems.push(`${String(entry?.nr)}: staat niet in het pakket`);
  for (const guess of answers.guesses) if (!GUESSES.includes(guess?.origin)) problems.push(`${String(guess?.nr)}: "${String(guess?.origin)}" is geen antwoord op de vraag naar de herkomst`);
  return problems;
}
