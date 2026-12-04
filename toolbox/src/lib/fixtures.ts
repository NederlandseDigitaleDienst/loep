/*
 * The test sites of loep, in one place: the harness puts them in the backlog of a measurement, and an
 * evaluation asks this list whether a run measured one of them, so that a key is only laid next to a
 * run that really was on a test site (#781). A site of a real owner that happens to carry the same
 * slug is not one of these, because its address is another.
 */

export interface Fixture {
  slug: string;
  url: string;
  name: string;
  /** What this site is for the measurement, in the words of the backlog and of the report. */
  noteNl: string;
}

export const FIXTURES: Fixture[] = [
  { slug: "lindewaard", url: "http://127.0.0.1:4710/", name: "Lindewaard", noteNl: "de testsite met de ingebouwde gebreken; de meting telt hoeveel ervan in het dossier staan" },
  { slug: "berkenveen", url: "http://127.0.0.1:4711/", name: "Berkenveen", noteNl: "de schone tweeling; deze hoort geen bevinding te krijgen" },
];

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
