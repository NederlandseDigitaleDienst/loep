/**
 * Refuses a failure that is turned into an empty outcome (#180).
 *
 *   node scripts/empty-catch.ts [--write]
 *
 * `await read(page).catch(() => [])` tells the rest of loep that the page was read and nothing was there. A judge then
 * passes a criterion on a measurement that did not work. In `src` this check finds every `.catch(...)` and every second
 * handler of `.then(...)` whose value is used and that gives an empty list or object, `false`, `0`, `null` or `""`. What
 * to do instead: `orNotMeasured` (src/lib/not-measured.ts), or let it throw to a step that notes why it failed. Where
 * empty is the right answer, a comment says why, behind the handler or on the line above the statement:
 *
 *   const open = await isOpen().catch(() => null); // empty: escapeCloses then stays null, not established
 *
 * `scripts/empty-catch.json` counts per file what was there when the check came: a file may have fewer, never more.
 * --write lowers those counts to what there is now. Not counted: `undefined`, with which a caller ignores that
 * an action failed, `false` next to `.then(() => true)`, which says that it failed, and a `try` whose `catch` block returns something empty.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { API } from "typescript/unstable/sync";
import { SyntaxKind, type Node, type SourceFile } from "typescript/unstable/ast";
import { canonicalJson } from "../src/lib/canonical.ts";

const TOOLBOX = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const COUNTS_FILE = join(TOOLBOX, "scripts", "empty-catch.json");
const REASON = /(?:\/\/|\/\*)\s*empty: \S/;

export interface EmptyCatch {
  file: string;
  line: number;
  text: string;
}

type Parts = Node & { expression?: Node; arguments?: readonly Node[]; name?: Node; body?: Node; elements?: readonly Node[]; properties?: readonly (Node & { initializer?: Node })[]; statements?: readonly Node[] };

/** What is inside parentheses, `as` and `satisfies`. */
function bare(node: Node): Parts {
  let inner = node as Parts;
  while ([SyntaxKind.ParenthesizedExpression, SyntaxKind.AsExpression, SyntaxKind.SatisfiesExpression, SyntaxKind.NonNullExpression].includes(inner.kind)) inner = inner.expression as Parts;
  return inner;
}

/** Whether an expression says "nothing": an empty literal, an object of only such values, or a list filled with them. */
function isEmpty(node: Node, source: SourceFile): boolean {
  const value = bare(node);
  switch (value.kind) {
    case SyntaxKind.NullKeyword:
    case SyntaxKind.FalseKeyword:
      return true;
    case SyntaxKind.NumericLiteral:
      return Number(value.getText(source)) === 0;
    case SyntaxKind.StringLiteral:
    case SyntaxKind.NoSubstitutionTemplateLiteral:
      return value.getText(source).length === 2;
    case SyntaxKind.ArrayLiteralExpression:
      return value.elements!.length === 0;
    case SyntaxKind.ObjectLiteralExpression:
      return value.properties!.every((property) => property.initializer !== undefined && isEmpty(property.initializer, source));
    case SyntaxKind.CallExpression: {
      const called = value.expression as Parts;
      return called.kind === SyntaxKind.PropertyAccessExpression && called.name!.getText(source) === "map" && value.arguments!.length > 0 && givesEmpty(value.arguments![0]!, source);
    }
    default:
      return false;
  }
}

/** Whether a handler gives something empty, as its expression or as the one thing its block returns. */
function givesEmpty(node: Node, source: SourceFile): boolean {
  const handler = bare(node);
  if (handler.kind !== SyntaxKind.ArrowFunction && handler.kind !== SyntaxKind.FunctionExpression) return false;
  const body = handler.body as Parts;
  if (body.kind !== SyntaxKind.Block) return isEmpty(body, source);
  const last = body.statements!.at(-1) as Parts | undefined;
  return last?.kind === SyntaxKind.ReturnStatement && last.expression !== undefined && isEmpty(last.expression, source);
}

/** Whether the value only says that an action worked: `.then(() => true)` with `false` for when it did not. That is an answer, not an empty one. */
const saysWhetherItWorked = (call: Parts, method: string, source: SourceFile): boolean => {
  const then = method === "then" ? call : bare((call.expression as Parts).expression!);
  const called = then.expression as Parts | undefined;
  if (then.kind !== SyntaxKind.CallExpression || called?.kind !== SyntaxKind.PropertyAccessExpression || called.name!.getText(source) !== "then") return false;
  const body = then.arguments![0] && (bare(then.arguments![0]) as Parts).body;
  return body !== undefined && bare(body).kind === SyntaxKind.TrueKeyword;
};

/** Whether nobody looks at the value: the call is a statement of its own, at most awaited. */
function unused(node: Node): boolean {
  let up = node.parent;
  while ([SyntaxKind.AwaitExpression, SyntaxKind.VoidExpression, SyntaxKind.ParenthesizedExpression].includes(up.kind)) up = up.parent;
  return up.kind === SyntaxKind.ExpressionStatement;
}

export function emptyCatches(source: SourceFile, file: string): EmptyCatch[] {
  const lines = source.text.split("\n");
  const starts = [0];
  for (const line of lines) starts.push(starts.at(-1)! + line.length + 1);
  const lineAt = (position: number): number => starts.findLastIndex((start) => start <= position);
  const found: EmptyCatch[] = [];
  const visit = (node: Node): void => {
    const call = node as Parts;
    const called = call.expression as Parts | undefined;
    if (call.kind === SyntaxKind.CallExpression && called?.kind === SyntaxKind.PropertyAccessExpression) {
      const method = called.name!.getText(source);
      const handler = method === "catch" ? call.arguments![0] : method === "then" ? call.arguments![1] : undefined;
      if (handler && givesEmpty(handler, source) && !unused(call) && !saysWhetherItWorked(call, method, source)) {
        const [from, to] = [lineAt(handler.getStart(source)), lineAt(handler.end)];
        let statement: Node = call;
        while (statement.parent && !/Statement$|^PropertyDeclaration$/.test(SyntaxKind[statement.parent.kind]!) && statement.parent.kind !== SyntaxKind.Block && statement.parent.kind !== SyntaxKind.SourceFile) statement = statement.parent;
        const above = lineAt(statement.getStart(source)) - 1;
        const said = [...lines.slice(from, to + 1), lines[above] ?? ""].some((line) => REASON.test(line));
        if (!said) found.push({ file, line: from + 1, text: lines[from]!.trim() });
      }
    }
    node.forEachChild(visit);
  };
  visit(source);
  return found;
}

/** Every such place in the files of a project that stand below `dir`. */
export function scan(dir: string, config = join(TOOLBOX, "tsconfig.json"), root = TOOLBOX): EmptyCatch[] {
  const api = new API({ cwd: root });
  try {
    const program = api.updateSnapshot({ openProject: config }).getProjects()[0]!.program;
    return program
      .getSourceFileNames()
      .filter((name) => name.startsWith(`${dir}/`))
      .sort()
      .flatMap((name) => emptyCatches(program.getSourceFile(name)!, relative(root, name)));
  } finally {
    api.close();
  }
}

const perFile = (found: EmptyCatch[]): Map<string, EmptyCatch[]> => {
  const files = new Map<string, EmptyCatch[]>();
  for (const entry of found) files.set(entry.file, [...(files.get(entry.file) ?? []), entry]);
  return files;
};

/** The files with more of them than their count allows, with every place in them: which one is new, the count does not say. */
export function tooMany(found: EmptyCatch[], counts: Record<string, number>): string[] {
  return [...perFile(found)]
    .filter(([file, places]) => places.length > (counts[file] ?? 0))
    .flatMap(([file, places]) => [`${file}: ${places.length}, at most ${counts[file] ?? 0}`, ...places.map((place) => `  ${place.file}:${place.line}  ${place.text.slice(0, 160)}`)]);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const found = scan(join(TOOLBOX, "src"));
  const counts = JSON.parse(readFileSync(COUNTS_FILE, "utf8")) as Record<string, number>;
  const now = Object.fromEntries([...perFile(found)].map(([file, places]) => [file, places.length]));
  if (process.argv.includes("--write")) {
    const lowered = Object.fromEntries(Object.entries(counts).flatMap(([file, count]) => (now[file] ? [[file, Math.min(count, now[file])]] : [])));
    writeFileSync(COUNTS_FILE, `${JSON.stringify(JSON.parse(canonicalJson(lowered)), null, 2)}\n`);
  }
  const problems = tooMany(found, counts);
  if (problems.length > 0) {
    process.stderr.write(`Een mislukte meting wordt hier een lege uitkomst. Gebruik orNotMeasured of laat de fout door, of zeg met "// empty: <reden>" waarom leeg hier klopt (zie scripts/empty-catch.ts).\n${problems.join("\n")}\n`);
    process.exitCode = 1;
  }
}
