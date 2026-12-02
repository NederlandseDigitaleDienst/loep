import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { appendRunLine, sha256 } from "../lib/canonical.ts";
import { refuseUnderSeal } from "../lib/seal.ts";
import { CODE_LENGTH, codeHash, newCode, normalCode, screenshotsToOpen, stampCode } from "../lib/view-code.ts";

/** What a task in the index says that `view` needs: its dossier, the screenshots its procedure asks to open, and its sessions. */
interface ViewTask {
  criterion: string;
  dossier: string;
  screenshotsToOpen?: string[];
  judge: { session: string };
  verify?: { session: string } | null;
  finish?: { session: string } | null;
}

/** One line of the log of `view`: a screenshot handed out with a code, or a code passed back. */
interface ViewLine {
  at: string;
  image: string;
  imageSha256: string;
  /** Handed out: the copy with the code, and the hash of the code. Absent on a line that passes a code back. */
  copy?: string;
  codeSha256?: string;
  /** Handed out, but not readable as a PNG: there is no code to read, so it counts as opened. */
  unreadable?: true;
  /** A code passed back that belongs to this image. */
  seen?: true;
}

export const viewLogPath = (session: string): string => join("observations", session, "views.jsonl");
const copyPath = (session: string, image: string): string => join("observations", session, "view", `${image.replace(/\.png$/i, "").replace(/[^A-Za-z0-9._-]+/g, "_")}.png`);

function viewLog(runDir: string, session: string): ViewLine[] {
  const path = join(runDir, viewLogPath(session));
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as ViewLine];
      } catch {
        return [];
      }
    });
}

const fileSha = (runDir: string, image: string): string => sha256(readFileSync(join(runDir, image)));

/** The screenshots of a task that its procedure asks to open and that are in the run. A file the sweep did not write is not asked for: the procedure says what to do then. */
export function requiredScreenshots(runDir: string, task: { dossier: string; screenshotsToOpen?: string[] }): string[] {
  if (!task.screenshotsToOpen || task.screenshotsToOpen.length === 0) return [];
  const dossier = JSON.parse(readFileSync(join(runDir, task.dossier), "utf8")) as { evidence?: Record<string, unknown> };
  return screenshotsToOpen(dossier.evidence ?? {}, task.screenshotsToOpen).filter((image) => !image.includes("..") && existsSync(join(runDir, image)));
}

/** Which of the screenshots a session has opened, as far as loep can tell: it passed back the code of this version of the file, or the file had no code to read. */
export function screenshotsSeen(runDir: string, session: string, images: string[]): { seen: string[]; unseen: string[] } {
  const log = viewLog(runDir, session);
  const seen: string[] = [];
  const unseen: string[] = [];
  for (const image of images) {
    const sha = fileSha(runDir, image);
    const done = log.some((line) => line.image === image && line.imageSha256 === sha && (line.seen === true || line.unreadable === true));
    (done ? seen : unseen).push(image);
  }
  return { seen, unseen };
}

/**
 * What check-verdict says when a judge hands in a verdict without having opened every screenshot
 * its procedure asks it to open. Empty when it opened them all, or when the procedure asks none.
 */
export function unseenScreenshotsProblems(runDir: string, task: { dossier: string; screenshotsToOpen?: string[] }, session: string): string[] {
  const required = requiredScreenshots(runDir, task);
  if (required.length === 0) return [];
  const { unseen } = screenshotsSeen(runDir, session, required);
  if (unseen.length === 0) return [];
  const shown = unseen.slice(0, 8).join(", ");
  return [
    `the procedure asks to open ${required.length} screenshots, and session "${session}" has not passed back the code of ${unseen.length} of them: ${shown}${unseen.length > 8 ? ` and ${unseen.length - 8} more` : ""}. Run loep view in session "${session}": it lists a copy of each screenshot with a code of ${CODE_LENGTH} digits in a grey band at the top. Open each copy, look at it as the procedure asks, and pass back the codes you read with loep view <code> <code> ... (all at once is fine). Then run this check again`,
  ];
}

/** The task a session belongs to, or the one of the criterion it names. */
function taskFor(runDir: string, session: string, criterion: string | undefined): ViewTask {
  const indexPath = join(runDir, "tasks", "index.json");
  const tasks = existsSync(indexPath) ? ((JSON.parse(readFileSync(indexPath, "utf8")) as { tasks?: ViewTask[] }).tasks ?? []) : [];
  const task = criterion !== undefined ? tasks.find((entry) => entry.criterion === criterion) : tasks.find((entry) => [entry.judge.session, entry.verify?.session, entry.finish?.session].includes(session));
  if (!task) throw new Error(criterion !== undefined ? `er is geen opdracht voor ${criterion} in deze run` : `sessie "${session}" hoort bij geen opdracht; geef het criterium op met --criterion <nummer>`);
  return task;
}

/**
 * `view`: a copy of each screenshot the procedure asks this session to open, with a code at the top,
 * and how many of them the session has opened. `view <code> ...`: pass back the codes that were read.
 * Like `dossier`, it reads files of the run: no browser, no observation, nothing off the budget.
 */
export function viewAnswer(runDir: string, session: string, args: string[], criterion: string | undefined): { print: Record<string, unknown>; text: string } {
  const task = taskFor(runDir, session, criterion);
  const required = requiredScreenshots(runDir, task);
  if (required.length === 0) return { print: { criterion: task.criterion, screenshots: 0 }, text: "De procedure van dit criterium vraagt niet om vaste schermafbeeldingen uit het dossier te openen." };
  const logPath = join(runDir, viewLogPath(session));
  refuseUnderSeal(logPath);
  mkdirSync(dirname(logPath), { recursive: true });
  const log = viewLog(runDir, session);
  const append = (line: Omit<ViewLine, "at">): void => {
    const entry = { at: new Date().toISOString(), ...line };
    log.push(entry);
    appendRunLine(logPath, `${JSON.stringify(entry)}\n`);
  };

  // Hand out a copy with a code for each screenshot that has none yet for this version of the file.
  const handedOut = new Map<string, ViewLine>();
  for (const image of required) {
    const sha = fileSha(runDir, image);
    const earlier = log.filter((line) => line.image === image && line.imageSha256 === sha && (line.unreadable || (line.copy && existsSync(join(runDir, line.copy))))).at(-1);
    if (earlier) {
      handedOut.set(image, earlier);
      continue;
    }
    const code = newCode();
    const copy = copyPath(session, image);
    try {
      const stamped = stampCode(readFileSync(join(runDir, image)), code);
      mkdirSync(dirname(join(runDir, copy)), { recursive: true });
      writeFileSync(join(runDir, copy), stamped);
      append({ image, imageSha256: sha, copy, codeSha256: codeHash(session, image, code) });
    } catch {
      append({ image, imageSha256: sha, unreadable: true });
    }
    handedOut.set(image, log.at(-1)!);
  }

  // Codes passed back: each belongs to at most one screenshot.
  const wrong: string[] = [];
  for (const typed of args) {
    const code = normalCode(typed);
    const match = required.find((image) => handedOut.get(image)?.codeSha256 === codeHash(session, image, code));
    if (match) append({ image: match, imageSha256: handedOut.get(match)!.imageSha256, seen: true });
    else wrong.push(typed);
  }

  const { seen, unseen } = screenshotsSeen(runDir, session, required);
  const unreadable = required.filter((image) => handedOut.get(image)?.unreadable);
  const lines = [
    `De procedure van ${task.criterion} vraagt je ${required.length} schermafbeeldingen te openen. Hieronder staat van elk een kopie. Open elke kopie met het gereedschap waarmee je bestanden leest, en bekijk haar zoals de procedure vraagt. Bovenaan elke kopie staat in een grijze balk een code van ${CODE_LENGTH} cijfers; daaronder staat de schermafbeelding zelf, onveranderd. Geef de codes die je las door met: loep view <code> <code> ..., in één keer of in delen. De controle van je oordeel gaat na of je van elke schermafbeelding de code hebt doorgegeven.`,
    "",
    ...(wrong.length > 0 ? [`Deze codes horen bij geen schermafbeelding die nog openstaat: ${wrong.join(", ")}. Open de kopie opnieuw en lees de code bovenaan nog eens.`, ""] : []),
    `Nog te openen (${unseen.length}):`,
    ...(unseen.length > 0 ? unseen.map((image) => `  ${resolve(runDir, handedOut.get(image)!.copy!)} (kopie van ${image})`) : ["  (geen)"]),
    "",
    `Geopend (${seen.length}): ${seen.length > 0 ? seen.join(", ") : "nog geen"}`,
    ...(unreadable.length > 0 ? ["", `Niet als afbeelding te lezen; deze tellen als geopend: ${unreadable.join(", ")}`] : []),
  ];
  return { print: { criterion: task.criterion, screenshots: required.length, opened: seen.length, ...(wrong.length > 0 ? { wrongCodes: wrong } : {}) }, text: lines.join("\n") };
}
