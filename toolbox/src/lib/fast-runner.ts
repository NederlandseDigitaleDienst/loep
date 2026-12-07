import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { sha256 } from "./canonical.ts";

export interface AssessmentCall<T> {
  value: T;
  seconds: number;
  usage: unknown;
}

export interface DecisionAnswer {
  type: string;
  name: string;
  choice?: string;
  confidence?: number;
  reason?: string;
}

export interface DecisionQuestion {
  name: string;
  type: "choice";
  instructions: string;
  choices: { value: string; description: string }[];
  /** Request a short evidence-based explanation when the proposal is insufficient or contradicted. */
  explainRejection?: boolean;
}

export type EvidenceContent = { type: "inputText"; text: string } | { type: "inputImage"; imageUrl: string };

export interface DraftOptions {
  role?: "planning" | "screening" | "assessment" | "visual";
  images?: string[];
  effort?: "low" | "medium";
  evidence?: (request: unknown) => Promise<EvidenceContent[]>;
}

/** A caller-supplied adapter. Selecting execution tools and role profiles belongs to that adapter. */
export interface AuditRunner {
  readonly capabilities?: { images?: boolean; evidence?: boolean };
  /** Change this when the configured role choices or instructions change. Only a hash is saved. */
  readonly revision?: string;
  draft<T>(instructions: string, input: string, schema: object, options?: DraftOptions): Promise<AssessmentCall<T>>;
  decide(input: string, questions: DecisionQuestion[], images?: string[]): Promise<AssessmentCall<DecisionAnswer[]>>;
  close?(): Promise<void> | void;
}

export type AuditRunnerFactory = (context: { cwd: string }) => AuditRunner | Promise<AuditRunner>;

export class AssessmentTimeout extends Error {
  readonly code = "ASSESSMENT_TIMEOUT";

  constructor() {
    super("De beoordeling overschreed de ingestelde tijd.");
  }
}

export function isAssessmentTimeout(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ASSESSMENT_TIMEOUT";
}

export async function loadAuditRunner(module: string): Promise<{ runner: AuditRunner; checkpoint: string }> {
  const path = resolve(module);
  const source = await readFile(path);
  const factory: unknown = (await import(pathToFileURL(path).href)).default;
  if (typeof factory !== "function") throw new Error("De beoordelingsadapter moet een standaardfunctie exporteren.");
  const runner = await (factory as AuditRunnerFactory)({ cwd: process.cwd() });
  if (!runner || typeof runner.draft !== "function" || typeof runner.decide !== "function") {
    throw new Error("De beoordelingsadapter moet draft en decide aanbieden.");
  }
  return { runner, checkpoint: sha256(JSON.stringify([sha256(source), runner.revision ?? null, runner.capabilities ?? null])) };
}
