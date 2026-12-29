import { spawn } from "node:child_process";
import { join } from "node:path";
import { repoRoot } from "../harness/paths.ts";

/**
 * `just doctor` as a step of loep: which tools are on this machine. A regie cannot run the recipe itself. Behind the
 * fence the checkout, the browsers and the model of whisper are closed to her, and it would report them as missing.
 * As a command of loep it runs outside the fence.
 */
export async function checkTools(): Promise<number> {
  const child = spawn("just", ["--justfile", join(repoRoot, "justfile"), "--working-directory", repoRoot, "doctor"], { stdio: ["ignore", "inherit", "inherit"] });
  return new Promise((resolve, reject) => {
    child.on("error", (error: NodeJS.ErrnoException) => reject(error.code === "ENOENT" ? new Error("just staat niet op je PATH; installeer het, zie https://just.systems") : error));
    child.on("close", (code) => resolve(code ?? 1));
  });
}
