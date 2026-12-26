/**
 * Refuses a page that is opened outside the one layer for it (#179).
 *
 *   node scripts/page-layer.ts
 *
 * A command opens a page with `openContext` and `openTab` in `withPages` (src/browser/open.ts): that gives the limit of
 * time, counted by Node, and closes what was opened, whatever happened. A `newContext`, `newPage` or `goto` of its own has
 * neither, and a page that keeps the browser busy then holds the command for good. This check finds every such call in
 * `src` outside the files of the layer. The few that have to be there are in `EXCEPTIONS`, each with its reason; one that
 * is no longer used is refused too, so the list stays short.
 */
import { fileURLToPath } from "node:url";
import { SyntaxKind, type Node, type SourceFile } from "typescript/unstable/ast";
import { inSources } from "./source-files.ts";

/** The layer itself: the work and its limits, the context every page gets, and the navigation. */
const LAYER = ["src/browser/open.ts", "src/browser/session.ts", "src/browser/onward.ts"];
const OPENS = ["newContext", "newPage", "goto"];

export interface Exception {
  file: string;
  call: string;
  /** How many of them the file has. */
  count: number;
  reason: string;
}

export const EXCEPTIONS: Exception[] = [
  { file: "src/browser/boundary.ts", call: "newContext", count: 1, reason: "the check of the boundary itself, before any page of a run opens; it visits only the address of the check" },
  { file: "src/browser/boundary.ts", call: "newPage", count: 2, reason: "as above" },
  { file: "src/browser/boundary.ts", call: "goto", count: 2, reason: "as above, each with a limit of its own" },
  { file: "src/commands/login.ts", call: "newContext", count: 1, reason: "the window in which a person logs in has no limits of an evaluation and stays open as long as the person needs" },
  { file: "src/commands/login.ts", call: "newPage", count: 3, reason: "as above" },
  { file: "src/commands/login.ts", call: "goto", count: 2, reason: "as above" },
  { file: "src/commands/states.ts", call: "goto", count: 1, reason: "an embedded window goes back to its own address, on a page the layer opened" },
  { file: "src/instruments/keys.ts", call: "goto", count: 1, reason: "an empty document of loep itself, on a page the layer opened" },
  { file: "src/instruments/paste.ts", call: "goto", count: 1, reason: "to an empty page, to end a page that no longer answers" },
  { file: "src/session/probe.ts", call: "goto", count: 1, reason: "the question whether the site is back wants the first answer, also a refusal, on a page the layer opened" },
  { file: "src/session/surface.ts", call: "newPage", count: 1, reason: "the page of a session stays open between two commands; the session process closes it" },
  { file: "src/session/surface.ts", call: "goto", count: 1, reason: "to an empty page, when a session leaves the page it was on" },
];

export interface Opening {
  file: string;
  line: number;
  call: string;
  text: string;
}

type Call = Node & { expression?: Node & { name?: Node } };

export function openings(source: SourceFile, file: string): Opening[] {
  if (LAYER.includes(file)) return [];
  const lines = source.text.split("\n");
  const found: Opening[] = [];
  const visit = (node: Node): void => {
    const called = (node as Call).expression;
    // The name of the call: `browser.newContext(...)` and the `newContext(...)` of session.ts alike.
    const call = node.kind !== SyntaxKind.CallExpression ? undefined : (called!.name ?? called!).getText(source);
    if (call !== undefined && OPENS.includes(call)) {
      const line = source.text.slice(0, node.getStart(source)).split("\n").length;
      found.push({ file, line, call, text: lines[line - 1]!.trim() });
    }
    node.forEachChild(visit);
  };
  visit(source);
  return found;
}

/** What is there and may not be, and the exceptions that are no longer needed as they stand. */
export function outsideTheLayer(found: Opening[], exceptions: Exception[]): string[] {
  const keyOf = (entry: { file: string; call: string }): string => `${entry.file} ${entry.call}`;
  const allowed = new Map(exceptions.map((entry) => [keyOf(entry), entry.count]));
  return [...new Set([...found.map(keyOf), ...allowed.keys()])].flatMap((key) => {
    const places = found.filter((entry) => keyOf(entry) === key);
    const count = allowed.get(key) ?? 0;
    if (places.length === count) return [];
    return [`${key}: ${places.length}, and the list of exceptions has ${count}`, ...places.map((place) => `  ${place.file}:${place.line}  ${place.text.slice(0, 160)}`)];
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const problems = outsideTheLayer(inSources(openings), EXCEPTIONS);
  if (problems.length > 0) {
    process.stderr.write(`Een pagina gaat hier open buiten de laag om, zonder grens en zonder dat ze zeker sluit. Gebruik openContext en openTab in withPages (src/browser/open.ts), of zet de plek met een reden in EXCEPTIONS (scripts/page-layer.ts).\n${problems.join("\n")}\n`);
    process.exitCode = 1;
  }
}
