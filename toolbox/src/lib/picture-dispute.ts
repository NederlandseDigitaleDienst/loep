import type { ObservationRecordLike, UncheckedFinding, Verdict } from "./verdict.ts";

/** How a point about such a dispute begins. The check of the finishing round knows it by this. */
export const DISPUTED_PICTURE = "Twee agents zagen in hetzelfde beeld iets anders";

/** The part of an observation that says which picture it made: `ObservationRecordLike` with what the session wrote next to it. */
interface PictureRecord extends ObservationRecordLike {
  target?: { path?: string[] } | null;
  page?: { url?: string; scheme?: string; domSha256?: string; viewport?: { width?: number } } | null;
  images?: { sha256?: string }[];
}

/** The picture of one element, or null for every other observation. A picture of a whole window shows too much to say two agents judged the same thing in it. */
function pictureOf(records: ReadonlyMap<string, ObservationRecordLike>, ref: string): PictureRecord | null {
  const record = records.get(ref) as PictureRecord | undefined;
  return record?.command === "crop" && record.error === null && record.target?.path?.length && record.page?.url ? record : null;
}

/** The same picture: byte for byte, or the same element in the same content of the same page, also when one of the two enlarged a piece of it. */
function samePicture(one: PictureRecord, other: PictureRecord): boolean {
  const bytes = one.images?.[0]?.sha256;
  if (bytes !== undefined && bytes === other.images?.[0]?.sha256) return true;
  const place = ({ target, page }: PictureRecord): string => JSON.stringify([target!.path, page!.url, page!.scheme, page!.viewport?.width, page!.domSha256]);
  return one.page!.domSha256 !== undefined && place(one) === place(other);
}

/**
 * The points for a third reader when a verifier turned an approval around on nothing but another
 * reading of a picture the judge had looked at too. The two disagree about a fact that no
 * instrument measures and nobody checks after the verifier, so a third agent looks, enlarged, before
 * it reads what they saw. Empty when the failure also rests on anything else: then it stands anyway.
 *
 * The point names the place and never what either of them saw: who reads that first, sees it too.
 */
export function disputedPictures(judge: Verdict | null, final: Verdict | null, records: ReadonlyMap<string, ObservationRecordLike>): string[] {
  if (!judge || final?.outcome !== "failed" || final.findings.length === 0) return [];
  if (judge.outcome !== "passed" && judge.outcome !== "inapplicable") return [];
  // What the judge looked at and found in order.
  const cleared = [...judge.observations, ...(judge.candidates ?? [])]
    .filter((entry) => entry.ruling === undefined || entry.ruling === "noIssue")
    .flatMap((entry) => (entry.evidence ?? []).flatMap((ref) => pictureOf(records, ref) ?? []));
  const points: string[] = [];
  for (const finding of final.findings) {
    const added: UncheckedFinding | undefined = final.verification?.added?.find((entry) => entry?.key === finding.key);
    const first = (added?.first ?? []).map((ref) => pictureOf(records, ref));
    // The finding has to start from pictures alone: what an instrument or the code showed, is no matter of looking.
    if (first.length === 0 || first.some((picture) => picture === null)) return [];
    const same = first.find((picture) => cleared.some((earlier) => samePicture(earlier, picture!)));
    if (!same) return [];
    const point = `${DISPUTED_PICTURE}: het element \`${same.target!.path!.join(" >>> ")}\` op ${finding.locations[0]?.page ?? same.page!.url!}. Wat toont dat beeld, en wat betekent dat voor dit criterium?`;
    if (!points.includes(point)) points.push(point);
  }
  return points;
}
