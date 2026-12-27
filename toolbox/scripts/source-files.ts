/**
 * The source of loep as TypeScript reads it, for the checks in `just check` that look for a pattern in the code itself.
 */
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { API } from "typescript/unstable/sync";
import type { SourceFile } from "typescript/unstable/ast";

export const TOOLBOX = join(fileURLToPath(new URL(".", import.meta.url)), "..");

/** What `find` finds in every file of a project that stands below `dir`, in the order of their names. */
export function inSources<T>(find: (source: SourceFile, file: string) => T[], dir = join(TOOLBOX, "src"), config = join(TOOLBOX, "tsconfig.json"), root = TOOLBOX): T[] {
  const api = new API({ cwd: root });
  try {
    const program = api.updateSnapshot({ openProject: config }).getProjects()[0]!.program;
    return program
      .getSourceFileNames()
      .filter((name) => name.startsWith(`${dir}/`))
      .sort()
      .flatMap((name) => find(program.getSourceFile(name)!, relative(root, name)));
  } finally {
    api.close();
  }
}
