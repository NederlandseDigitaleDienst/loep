/**
 * The sealed sites: a second set that is for measuring only. One file holds two parts, each locked with its own password:
 * the sites, for whoever runs the measurement, and the key with the sources, for whoever reads the outcome afterwards.
 * The file itself is not in this repository; README.md names its SHA-256.
 */
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { readFileSync } from "node:fs";
import type { ReferenceAudit } from "../../src/lib/compare.ts";
import { compareCriterionIds } from "../../src/lib/wcag.ts";
import type { PracticeCase } from "./key.ts";

/** One address of a site, as it goes out. */
export interface PortalFile {
  type: string;
  body: Buffer;
}

export interface PortalSite {
  id: string;
  name: string;
  port: number;
  /** By path; "/404" is the answer to an unknown path. */
  files: Map<string, PortalFile>;
}

export type SealedPart = "sites" | "key";

interface Locked {
  salt: string;
  iv: string;
  tag: string;
  data: string;
}

export type SealedFile = Record<SealedPart, Locked>;

export const PASSWORD_VARIABLE = "LOEP_PRAKTIJK_WACHTWOORD";

const keyOf = (password: string, salt: Buffer): Buffer => scryptSync(password, salt, 32);

export function lock(part: SealedPart, text: string, password: string): Locked {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyOf(password, salt), iv).setAAD(Buffer.from(part));
  const data = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  return { salt: salt.toString("base64"), iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: data.toString("base64") };
}

export function openSealed(file: SealedFile, part: SealedPart, password: string): string {
  const { salt, iv, tag, data } = file[part];
  const bytes = (text: string): Buffer => Buffer.from(text, "base64");
  const decipher = createDecipheriv("aes-256-gcm", keyOf(password, bytes(salt)), bytes(iv)).setAAD(Buffer.from(part)).setAuthTag(bytes(tag));
  try {
    return Buffer.concat([decipher.update(bytes(data)), decipher.final()]).toString("utf8");
  } catch {
    throw new Error(part === "sites" ? "Dit wachtwoord opent de sites niet." : "Dit wachtwoord opent de sleutel niet.");
  }
}

export const readSealed = (path: string): SealedFile => JSON.parse(readFileSync(path, "utf8")) as SealedFile;

export const toJson = (sites: PortalSite[]): string => JSON.stringify(sites.map((site) => ({ ...site, files: [...site.files].map(([path, file]) => [path, file.type, file.body.toString("base64")]) })));

export const fromJson = (text: string): PortalSite[] =>
  (JSON.parse(text) as (Omit<PortalSite, "files"> & { files: [string, string, string][] })[]).map((site) => ({
    ...site,
    files: new Map(site.files.map(([path, type, body]) => [path, { type, body: Buffer.from(body, "base64") }])),
  }));

/** The key of one site in the form `loep dev compare` reads. A site where all is right has no cases. */
export function portalReference(name: string, cases: PracticeCase[]): ReferenceAudit {
  const counted = cases.filter((found) => !found.debatable);
  const doubt = cases.length > counted.length ? ` Over ${cases.filter((found) => found.debatable).map((found) => found.id).join(", ")} kunnen deskundigen verschillen: gevonden of niet, dat telt niet.` : "";
  return {
    kind: "answer-key",
    wcagVersion: "2.2",
    sampleNote: `De testsite ${name}.`,
    outcomeNote: cases.length > 0 ? `De sleutel bevat ${counted.length} ingebouwde gebreken. Wat de sleutel niet noemt, is niet met opzet fout gemaakt.${doubt}` : "Op deze site klopt alles. Geen enkel criterium hoort te worden afgekeurd.",
    failed: [...new Set(counted.map((found) => found.criterion))].sort(compareCriterionIds),
    failedOnlyInDocuments: [],
    problemCount: counted.length,
    findings: counted.map(({ id, criterion, alsoCriteria, page, wrongNl, stateNl, document }) => ({
      id,
      criterion,
      page: document ?? (page === "*" ? "alle" : page),
      descriptionNl: wrongNl,
      state: stateNl ?? "Direct na het laden.",
      medium: document ? ("document" as const) : ("web" as const),
      ...(alsoCriteria ? { alsoCriteria } : {}),
    })),
  };
}
