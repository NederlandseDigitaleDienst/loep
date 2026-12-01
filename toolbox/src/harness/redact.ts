/*
 * Text without the keys in it. Agents repeat the key they were refused with, and a person can paste a key
 * on the wrong line. This catches the values loep knows and the shapes that are common; a key in another
 * shape that loep does not know can still be in the text.
 */

/** Keys that cannot be taken for a name: what a provider puts in front of them says what they are. */
const PREFIXED = /\b(?:(?:sk|pk|rk|gsk)[-_][-_A-Za-z0-9]{8,}|xai-[A-Za-z0-9]{20,}|AIza[-_A-Za-z0-9]{8,}|gh[a-z]_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,}|eyJ[-_A-Za-z0-9.]{8,})/g;

/** Whether a value that should be a name is a key instead. */
export const looksLikeKey = (text: string): boolean => new RegExp(PREFIXED.source).test(text);

export function redact(text: string, secrets: string[] = []): string {
  let clean = text;
  for (const secret of [...secrets].sort((one, other) => other.length - one.length)) clean = clean.replaceAll(secret, "***");
  return clean
    .replace(/:\/\/[^/\s@]+@/g, "://***@")
    // A word is no credential: "Bearer token invalid" and "API key: missing" have to stay readable.
    .replace(/\b(Bearer|Basic)\s+(?=\S*[0-9.=+/])\S+/gi, "$1 ***")
    .replace(/\b(secret|password)(["']?\s*[=:]\s*["']?)[^\s"',;]{6,}/gi, "$1$2***")
    .replace(/\b((?:x-)?api[-_]?key|key|token)(["']?\s*[=:]\s*["']?)(?=[^\s"',;]*[0-9])[^\s"',;]{6,}/gi, "$1$2***")
    .replace(PREFIXED, "***")
    .replace(/\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/gi, "***")
    .replace(/\b(?=[A-Za-z0-9_]*[0-9])[A-Za-z0-9_]{24,}/g, "***");
}
