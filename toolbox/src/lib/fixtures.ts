/*
 * The test sites of loep, in one place: the harness puts them in the backlog of a measurement, and an
 * evaluation asks this list whether a run measured one of them, so that a key is only laid next to a
 * run that really was on a test site (#781). A site of a real owner that happens to carry the same
 * slug is not one of these, because its address is another.
 */

/**
 * Which measurement a test site is for. "defects": the sites with built-in defects and their clean twin, the
 * measurement before a release. "hard": the pages that look wrong and are not, next to the ones that really are.
 */
export const FIXTURE_SETS = ["defects", "hard"] as const;
export type FixtureSet = (typeof FIXTURE_SETS)[number];

export interface Fixture {
  set: FixtureSet;
  slug: string;
  url: string;
  name: string;
  /** What this site is for the measurement, in the words of the backlog and of the report. */
  noteNl: string;
}

export const FIXTURES: Fixture[] = [
  { set: "defects", slug: "lindewaard", url: "http://127.0.0.1:4710/", name: "Lindewaard", noteNl: "de testsite met de ingebouwde gebreken; de meting telt hoeveel ervan in het dossier staan" },
  { set: "defects", slug: "berkenveen", url: "http://127.0.0.1:4711/", name: "Berkenveen", noteNl: "de schone tweeling; deze hoort geen bevinding te krijgen" },
  { set: "hard", slug: "vennewaard", url: "http://127.0.0.1:4720/", name: "Vennewaard", noteNl: "de testsite met lastige goede pagina's; elke bevinding is hier onterecht" },
  { set: "hard", slug: "hollerwoude", url: "http://127.0.0.1:4721/", name: "Hollerwoude", noteNl: "dezelfde pagina's echt fout; de meting telt hoeveel ervan in het dossier staan" },
];

export const fixturesOf = (set: FixtureSet): Fixture[] => FIXTURES.filter((fixture) => fixture.set === set);

/** The test site a run measured, or null: both the slug of the run's folder and the address have to be that site's. */
export function fixtureOff(slug: string, baseUrl: string): Fixture | null {
  const fixture = FIXTURES.find((entry) => entry.slug === slug);
  if (fixture === undefined) return null;
  try {
    return new URL(baseUrl).host === new URL(fixture.url).host ? fixture : null;
  } catch {
    return null;
  }
}

/**
 * The test site at this address, or null. A test site serves on its own port of this machine, so the address alone
 * tells it, also for a run whose folder carries no slug, such as a copy of a measurement for a trial (#925).
 */
export function fixtureAt(baseUrl: string | undefined): Fixture | null {
  if (baseUrl === undefined || !URL.canParse(baseUrl)) return null;
  const host = new URL(baseUrl).host;
  return FIXTURES.find((entry) => new URL(entry.url).host === host) ?? null;
}
